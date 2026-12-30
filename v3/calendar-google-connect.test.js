const assert = require('node:assert/strict')
const test = require('node:test')
const { captureCallback, pageRedirectUri, createGoogleConnect, createPaidCallKeeper, INTENT_KEY } = require('./calendar-google-connect.js')

const MEMBER = 'mem_onb03'
const PAGE = 'https://www.thestarters.com/starter-onboarding-v2'

function makeWin({ search = '', path = '/starter-onboarding-v2', intent, now = Date.now() } = {}) {
  const storage = new Map()
  if (intent !== undefined) storage.set(INTENT_KEY, JSON.stringify(intent))
  const messages = []
  const replaced = []
  const body = { children: [], appendChild(el) { this.children.push(el) } }
  const win = {
    location: { origin: 'https://www.thestarters.com', pathname: path, search, hash: '' },
    history: { state: null, replaceState(_s, _t, url) { replaced.push(url) } },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    BroadcastChannel: class {
      constructor(name) { this.name = name }
      postMessage(m) { messages.push({ channel: this.name, ...m }) }
      close() {}
    },
    setTimeout: (fn) => { win.timers.push(fn) },
    timers: [],
    closed: false,
    close() { win.closed = true },
    console: { warn() {} },
    document: {
      body,
      documentElement: { attrs: {}, setAttribute(n, v) { this.attrs[n] = v } },
      getElementById: (id) => body.children.find((c) => c.id === id) || null,
      createElement: () => ({ style: {}, setAttribute() {}, textContent: '' }),
    },
  }
  return { win, storage, messages, replaced, body, now }
}

// Like the onboarding-calendar request helper: a non-2xx answer throws with status + data.
function xanoError(path, status, message) {
  return Object.assign(new Error(path + ' failed (' + status + ')'), { status, data: { code: 'ERROR', message } })
}

// grants/add/v3 (#1457) refuses a Google account used by another Starter (403) before
// it refuses to bind over the Starter's current grant (500), as on the live endpoint.
function makeBackend({ starter = { nylas_grant_id: 'v-1', nylas_grant_email: MEMBER, timezone: 'Europe/Amsterdam', availability: { manager: 'platform', items: { general: { days: [1], start: '09:00', end: '12:00' } } } }, fail = {}, taken = false, activeCalls = '', check = null } = {}) {
  const calls = []
  let currentGrant = starter && starter.nylas_grant_id
  async function post(path, body) {
    // fn 4946 checks its setting first. Off here: the tests below cover the older way.
    if (path === '/grants/add/v3' && body.in_preserve_bookings) throw xanoError(path, 500, 'Calendar preservation is not enabled for this account')
    // The dry run changes nothing. check: 'lost', or [status, message].
    if (path === '/grants/delete/v3' && body.in_dry_run) {
      calls.push({ path: path + '#check', body })
      if (check === 'lost') throw new Error('timeout')
      if (check) throw xanoError(path, check[0], check[1])
      if (activeCalls) throw xanoError(path, 400, activeCalls)
      return { dry_run: true }
    }
    calls.push({ path, body })
    if (fail[path] === true || fail[path] > 0) {
      if (fail[path] !== true) fail[path] -= 1
      throw new Error(path + ' failed')
    }
    if (path === '/grants/oauth/v3') return { response: { result: { data: { url: 'https://api.us.nylas.com/v3/connect/auth?x=1' } } } }
    if (path === '/starter/get_by_memberstack/v3') return starter
    if (path === '/grants/delete/v3') {
      // grants/delete/v3 (#1660, fn 4066) refuses while the current calendar has active calls.
      if (activeCalls) throw xanoError(path, 400, activeCalls)
      currentGrant = null
      return { connected: false }
    }
    if (path === '/grants/add/v3') {
      if (taken) throw xanoError(path, 403, 'Google calendar is already connected to another Starter')
      if (currentGrant && body.in_grant_id && currentGrant !== body.in_grant_id) throw xanoError(path, 500, 'Calendar replacement requires preservation mode')
      currentGrant = 'g-google'
      return { grant_id: 'g-google' }
    }
    if (path === '/onboarding/calendar/ensure-default/v3') return { manager: 'calendar' }
    throw new Error('unexpected ' + path)
  }
  return { post, calls, paths: () => calls.map((c) => c.path) }
}

const memberId = () => Promise.resolve(MEMBER)
const goodIntent = () => ({ memberId: MEMBER, redirectUri: PAGE, createdAt: Date.now() - 1000 })

test('the return params are taken off the URL at load; other params stay', () => {
  const { win, replaced } = makeWin({ search: '?code=abc&state=' + MEMBER + '&ref=x' })
  const callback = captureCallback(win)
  assert.deepEqual(callback, { code: 'abc', grantId: '', success: '', state: MEMBER, hasError: false })
  assert.deepEqual(replaced, ['/starter-onboarding-v2?ref=x'])
})

// Safari's tracking protection: location.search is empty for this file, and the
// page head kept a copy in __startersReturnSearch.
test('Safari protection: the return is read from the copy of the page head, once, and the URL is cleaned', () => {
  const { win, replaced } = makeWin()
  win.__startersReturnSearch = '?success=true&grant_id=g-google&state=' + MEMBER + '&ref=x'
  assert.deepEqual(captureCallback(win), { code: '', grantId: 'g-google', success: 'true', state: MEMBER, hasError: false })
  assert.deepEqual(replaced, ['/starter-onboarding-v2?ref=x'])
  assert.equal('__startersReturnSearch' in win, false)
  assert.equal(captureCallback(win), null)
})

test('a readable address wins over the copy, and the copy is dropped', () => {
  const { win } = makeWin({ search: '?success=true&grant_id=g-new&state=' + MEMBER })
  win.__startersReturnSearch = '?success=true&grant_id=g-old&state=' + MEMBER
  assert.equal(captureCallback(win).grantId, 'g-new')
  assert.equal('__startersReturnSearch' in win, false)

  const plain = makeWin({ search: '?ref=x' })
  plain.win.__startersReturnSearch = '?success=true&grant_id=g-old&state=' + MEMBER
  assert.equal(captureCallback(plain.win), null)
})

test('no copy, an empty copy or a copy that is not text: nothing to finish', () => {
  for (const copy of [undefined, '', null, { grant_id: 'g' }]) {
    const { win, replaced } = makeWin()
    if (copy !== undefined) win.__startersReturnSearch = copy
    assert.equal(captureCallback(win), null)
    assert.deepEqual(replaced, [])
  }
})

test('Safari protection: the calendar connects from the copy', async () => {
  const { win, messages } = makeWin({ intent: goodIntent() })
  win.__startersReturnSearch = '?success=true&grant_id=g-google&state=' + MEMBER
  const backend = makeBackend({ starter: { nylas_grant_id: '', timezone: 'Europe/Amsterdam', availability: {} } })
  assert.equal(await createGoogleConnect(win, { post: backend.post, memberId }).completeReturn(), true)
  assert.equal(backend.calls.find((c) => c.path === '/grants/add/v3').body.in_grant_id, 'g-google')
  assert.equal(messages[0].type, 'calendar-connected')
})

test('a page without return params has nothing to finish and the URL is untouched', () => {
  const { win, replaced } = makeWin({ search: '?ref=x' })
  assert.equal(captureCallback(win), null)
  assert.deepEqual(replaced, [])
})

test('the return address is this page: origin + path, no query, no trailing slash', () => {
  assert.equal(pageRedirectUri(makeWin({ path: '/starter-onboarding-v2/' }).win), PAGE)
  assert.equal(pageRedirectUri(makeWin({ path: '/starter-edit-profile' }).win), 'https://www.thestarters.com/starter-edit-profile')
})

test('start asks Xano for Google with this page as redirect and stores a one-time intent', async () => {
  const { win, storage } = makeWin()
  const backend = makeBackend()
  const url = await createGoogleConnect(win, { post: backend.post, memberId, callback: null }).start()
  assert.equal(url, 'https://api.us.nylas.com/v3/connect/auth?x=1')
  assert.deepEqual(backend.calls[0], { path: '/grants/oauth/v3', body: { in_provider: 'google', in_redirect_uri: PAGE } })
  const intent = JSON.parse(storage.get(INTENT_KEY))
  assert.equal(intent.memberId, MEMBER)
  assert.equal(intent.redirectUri, PAGE)
})

test('start fails without a Google URL and stores nothing', async () => {
  const { win, storage } = makeWin()
  const post = async () => ({ response: { result: { data: {} } } })
  await assert.rejects(createGoogleConnect(win, { post, memberId, callback: null }).start())
  assert.equal(storage.has(INTENT_KEY), false)
})

test('return: delete the platform grant, add the Google grant, then re-save hours with the same items', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend()
  const connect = createGoogleConnect(page.win, { post: backend.post, memberId, callback: { code: 'abc', state: MEMBER, hasError: false } })
  assert.equal(connect.returnPending(), true)
  assert.equal(await connect.completeReturn(), true)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/delete/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3'])
  assert.deepEqual(backend.calls[1].body, { in_grant_id: 'v-1' })
  assert.deepEqual(backend.calls[2].body, { code: 'abc', member_id: MEMBER, in_redirect_uri: PAGE, in_state: MEMBER })
  assert.deepEqual(backend.calls[3].body, {
    member_id: MEMBER,
    availability: { items: { general: { days: [1], start: '09:00', end: '12:00' } } },
    in_timezone: 'Europe/Amsterdam',
    offer_intro_call: true,
  })
  assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connected', memberId: MEMBER }])
  assert.equal(page.storage.has(INTENT_KEY), false)
  assert.equal(page.win.document.documentElement.attrs['data-google-connect-return'], 'done')
  page.win.timers.forEach((fn) => fn())
  assert.equal(page.win.closed, true)
})

test('return with no grant yet skips the delete', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ starter: { nylas_grant_id: null, availability: { items: {} } } })
  await createGoogleConnect(page.win, { post: backend.post, memberId, callback: { code: 'abc', state: MEMBER, hasError: false } }).completeReturn()
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3'])
})

for (const [name, intent, callback] of [
  ['no intent (not started here)', undefined, { code: 'abc', state: MEMBER, hasError: false }],
  ['intent from another page', { memberId: MEMBER, redirectUri: 'https://www.thestarters.com/starter-dashboard', createdAt: Date.now() }, { code: 'abc', state: MEMBER, hasError: false }],
  ['intent for another member', { memberId: 'mem_other', redirectUri: PAGE, createdAt: Date.now() }, { code: 'abc', state: MEMBER, hasError: false }],
  ['expired intent', { memberId: MEMBER, redirectUri: PAGE, createdAt: Date.now() - 16 * 60 * 1000 }, { code: 'abc', state: MEMBER, hasError: false }],
  ['state for another member', goodIntent(), { code: 'abc', state: 'mem_other', hasError: false }],
  ['cancelled at Google', goodIntent(), { code: '', state: MEMBER, hasError: true }],
]) {
  test('return is refused and nothing is written: ' + name, async () => {
    const page = makeWin({ intent })
    const backend = makeBackend()
    const ok = await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn()
    assert.equal(ok, false)
    assert.deepEqual(backend.paths(), [])
    assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connect-failed', memberId: MEMBER }])
    assert.equal(page.storage.has(INTENT_KEY), false)
    assert.equal(page.win.document.documentElement.attrs['data-google-connect-return'], 'failed')
  })
}

test('if the Google grant cannot be added after the delete, the platform calendar is put back', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ fail: { '/grants/add/v3': true } })
  const ok = await createGoogleConnect(page.win, { post: backend.post, memberId, callback: { code: 'abc', state: MEMBER, hasError: false } }).completeReturn()
  assert.equal(ok, false)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/delete/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3'])
  assert.deepEqual(backend.calls[3].body.availability.items.general, { days: [1], start: '09:00', end: '12:00' })
  assert.equal(backend.calls[3].body.in_timezone, 'Europe/Amsterdam')
  assert.equal(page.messages[0].type, 'calendar-connect-failed')
})

test('a starter without a stored timezone sends an empty one', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ starter: { nylas_grant_id: null, availability: { items: {} } } })
  await createGoogleConnect(page.win, { post: backend.post, memberId, callback: { code: 'abc', state: MEMBER, hasError: false } }).completeReturn()
  assert.equal(backend.calls[2].body.in_timezone, '')
})

test('if only the defaults fail after the Google grant is added, a successful retry counts as connected', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ fail: { '/onboarding/calendar/ensure-default/v3': 1 } })
  const ok = await createGoogleConnect(page.win, { post: backend.post, memberId, callback: { code: 'abc', state: MEMBER, hasError: false } }).completeReturn()
  assert.equal(ok, true)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/delete/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3', '/onboarding/calendar/ensure-default/v3'])
  assert.deepEqual(backend.calls[4].body, backend.calls[3].body)
  assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connected', memberId: MEMBER }])
  assert.equal(page.win.document.documentElement.attrs['data-google-connect-return'], 'done')
  page.win.timers.forEach((fn) => fn())
  assert.equal(page.win.closed, true)
})

test('if the defaults retry also fails after the Google grant is added, it fails without a platform restore', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ fail: { '/onboarding/calendar/ensure-default/v3': true } })
  const ok = await createGoogleConnect(page.win, { post: backend.post, memberId, callback: { code: 'abc', state: MEMBER, hasError: false } }).completeReturn()
  assert.equal(ok, false)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/delete/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3', '/onboarding/calendar/ensure-default/v3'])
  assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connect-failed', memberId: MEMBER }])
  assert.equal(page.win.document.documentElement.attrs['data-google-connect-return'], 'failed')
  assert.equal(page.win.closed, false)
})

test('a failed delete does not add the Google grant or restore anything', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ fail: { '/grants/delete/v3': true } })
  await createGoogleConnect(page.win, { post: backend.post, memberId, callback: { code: 'abc', state: MEMBER, hasError: false } }).completeReturn()
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/delete/v3', '/starter/get_by_memberstack/v3'])
})

test('the intent is one-time: a second return with the same code is refused', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend()
  const callback = { code: 'abc', state: MEMBER, hasError: false }
  await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn()
  const second = makeBackend()
  assert.equal(await createGoogleConnect(page.win, { post: second.post, memberId, callback }).completeReturn(), false)
  assert.deepEqual(second.paths(), [])
})

test('Build Profile with the Free call off: the intent keeps the choice and the return does not offer the Free call', async () => {
  const bp = 'https://www.thestarters.com/build-profile/consult-test'
  const start = makeWin({ path: '/build-profile/consult-test' })
  await createGoogleConnect(start.win, { post: makeBackend().post, memberId, callback: null }).start({ offerIntroCall: false })
  const intent = JSON.parse(start.storage.get(INTENT_KEY))
  assert.equal(intent.redirectUri, bp)
  assert.equal(intent.offerIntroCall, false)

  const page = makeWin({ path: '/build-profile/consult-test', intent })
  const backend = makeBackend()
  assert.equal(await createGoogleConnect(page.win, { post: backend.post, memberId, callback: { code: 'abc', state: MEMBER, hasError: false } }).completeReturn(), true)
  const ensure = backend.calls.find((c) => c.path === '/onboarding/calendar/ensure-default/v3')
  assert.equal(ensure.body.offer_intro_call, false)
  assert.equal(backend.calls.find((c) => c.path === '/grants/add/v3').body.in_redirect_uri, bp)
})

test('start without options keeps offering the Free call (onboarding behaviour)', async () => {
  const { win, storage } = makeWin()
  await createGoogleConnect(win, { post: makeBackend().post, memberId, callback: null }).start()
  assert.equal(JSON.parse(storage.get(INTENT_KEY)).offerIntroCall, true)
})

// Regression 2026-11-12: the live Nylas app uses hosted auth. Google came back to
// /build-profile/consult-test with grant_id + success=true and no code, and the
// return never ran (jp+onb04 stayed on the platform calendar).
test('a hosted-auth return (grant_id + success, no code) is captured and the URL is cleaned', () => {
  const { win, replaced } = makeWin({ search: '?email=x%40gmail.com&grant_id=g-hosted&provider=google&state=' + MEMBER + '&success=true&ref=x' })
  const callback = captureCallback(win)
  assert.deepEqual(callback, { code: '', grantId: 'g-hosted', success: 'true', state: MEMBER, hasError: false })
  assert.deepEqual(replaced, ['/starter-onboarding-v2?ref=x'])
})

test('a hosted-auth return connects through grants/add with in_grant_id', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend()
  const callback = { code: '', grantId: 'g-hosted', success: 'true', state: MEMBER, hasError: false }
  assert.equal(await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn(), true)
  // The add runs first; the "replace" refusal removes the platform grant and retries once.
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/add/v3', '/grants/delete/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3'])
  assert.deepEqual(backend.calls[3].body, { member_id: MEMBER, in_redirect_uri: PAGE, in_state: MEMBER, in_grant_id: 'g-hosted' })
  assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connected', memberId: MEMBER }])
})

test('a hosted Google account used by another Starter keeps the current calendar and says why (Kaeser 2026-11-16)', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ taken: true })
  const callback = { code: '', grantId: 'g-hosted', success: 'true', state: MEMBER, hasError: false }
  assert.equal(await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn(), false)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/add/v3'], 'no delete and no platform rebuild')
  assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connect-failed', memberId: MEMBER, reason: 'taken' }])
  assert.equal(page.body.children[0].textContent, 'This Google account is already connected to another Starter. Close this tab and use a different Google account.')
})

test('a hosted Google account used by another Starter, with no calendar yet, also says why', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ taken: true, starter: { nylas_grant_id: '', timezone: 'Europe/Amsterdam', availability: { items: {} } } })
  const callback = { code: '', grantId: 'g-hosted', success: 'true', state: MEMBER, hasError: false }
  assert.equal(await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn(), false)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/add/v3'])
  assert.equal(page.messages[0].reason, 'taken')
})

const ACTIVE_CALLS_CURRENT = 'Resolve pending and upcoming calls before disconnecting the calendar. You can still edit settings or switch calendars.'
const ACTIVE_CALLS_TAB_COPY = 'You have Requested or Confirmed calls on your current calendar. Decline or cancel them, or wait until they end, then connect Google again. You can close this tab.'

test('a hosted return refused because the current calendar has active calls keeps it and names the calls', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ activeCalls: ACTIVE_CALLS_CURRENT })
  const callback = { code: '', grantId: 'g-hosted', success: 'true', state: MEMBER, hasError: false }
  assert.equal(await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn(), false)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/add/v3', '/grants/delete/v3'], 'no second add and no platform rebuild')
  assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connect-failed', memberId: MEMBER, reason: 'active-calls' }])
  assert.equal(page.body.children[0].textContent, ACTIVE_CALLS_TAB_COPY)
})

test('a code return refused for active calls (older wording) also names the calls', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ activeCalls: 'Resolve active bookings before disconnecting the calendar' })
  const callback = { code: 'c-1', grantId: '', success: '', state: MEMBER, hasError: false }
  assert.equal(await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn(), false)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/delete/v3'], 'the single-use code is not spent')
  assert.equal(page.messages[0].reason, 'active-calls')
  assert.equal(page.body.children[0].textContent, ACTIVE_CALLS_TAB_COPY)
})

test('a 400 with other wording, or the active-calls wording on another status, keeps the generic failure', async () => {
  for (const [status, message] of [[400, 'Calendar provider grant deletion failed'], [500, ACTIVE_CALLS_CURRENT]]) {
    const page = makeWin({ intent: goodIntent() })
    const backend = makeBackend()
    const post = async (path, body) => {
      if (path === '/grants/delete/v3') throw xanoError(path, status, message)
      return backend.post(path, body)
    }
    const callback = { code: 'c-1', grantId: '', success: '', state: MEMBER, hasError: false }
    assert.equal(await createGoogleConnect(page.win, { post, memberId, callback }).completeReturn(), false)
    assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connect-failed', memberId: MEMBER }], status + ' ' + message)
    assert.equal(page.body.children[0].textContent, 'We couldn’t connect your Google Calendar. Close this tab and try again.')
  }
})

test('a hosted-auth return without success=true writes nothing', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend()
  const callback = { code: '', grantId: 'g-hosted', success: '', state: MEMBER, hasError: false }
  assert.equal(await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn(), false)
  assert.deepEqual(backend.paths(), [])
  assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connect-failed', memberId: MEMBER }])
})

test('a hosted-auth return of the grant already stored (same Google account) keeps it and only re-saves hours', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = makeBackend({ starter: { nylas_grant_id: 'g-hosted', timezone: 'Europe/Amsterdam', availability: { items: {} } } })
  const callback = { code: '', grantId: 'g-hosted', success: 'true', state: MEMBER, hasError: false }
  assert.equal(await createGoogleConnect(page.win, { post: backend.post, memberId, callback }).completeReturn(), true)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/delete/v3#check', '/onboarding/calendar/ensure-default/v3'])
  assert.deepEqual(backend.calls[1].body, { in_grant_id: 'g-hosted', in_dry_run: true })
  assert.deepEqual(backend.calls[2].body, { member_id: MEMBER, availability: { items: {} }, in_timezone: 'Europe/Amsterdam', offer_intro_call: true })
  assert.deepEqual(page.messages, [{ channel: 'starters-calendar-connect-return', type: 'calendar-connected', memberId: MEMBER }])
})

// ---- Paid call across the calendar change (2026-12-15) ----

const PAID_GET = '/starter/paid-call-settings/get/v3'
const PAID_UPSERT = '/starter/paid-call-settings/upsert/v3'
const PAID_CALL = { config_id: 'p-1', title: 'Growth audit', price_cents: 25000, duration: 60, active: true, revision: 4 }

// grants/delete/v3 deletes every call on the grant; #12047 makes only the Free call again.
function withPaid(options = {}) {
  // upsertFails: each failed save also blocks the next one until a wait, as #2925 does
  // with an unfinished command. lateDelete: the delete works but answers with an error.
  const { service = PAID_CALL, upsertFails = 0, getError = null, loseAnswer = false, lateDelete = false, fresh = true } = options
  const backend = makeBackend(options)
  let services = service ? [{ ...service }] : []
  let failures = upsertFails
  let blocked = false
  let isFresh = fresh
  let gone = false
  const waits = []
  const wait = async (ms) => { waits.push(ms); if (waits.length % 3 === 0) blocked = false }
  const post = async (path, body) => {
    if (path === PAID_UPSERT) {
      backend.calls.push({ path, body })
      if (blocked) throw xanoError(path, 400, 'A call action or settings save is running. Try again when it finishes.')
      if (failures > 0 && !loseAnswer) { failures -= 1; blocked = true; throw xanoError(path, 500, 'boom') }
      services = [{ config_id: 'p-2', title: body.title, price_cents: body.price_cents, duration: body.duration_minutes, active: true, revision: 2 }]
      if (loseAnswer) throw new Error('timeout')
      return { ok: true }
    }
    if (path.endsWith('/stripe_connect/status/v3')) { backend.calls.push({ path }); isFresh = true; return {} }
    const result = await backend.post(path, body)
    if (path === '/starter/get_by_memberstack/v3' && gone) return { ...result, nylas_grant_id: '' }
    if (path === '/grants/delete/v3' && !body.in_dry_run) {
      services = []
      gone = true
      if (lateDelete) throw xanoError(path, 500, 'Calendar connection projection cleanup failed')
    }
    return result
  }
  const get = async (path) => {
    backend.calls.push({ path })
    if (getError) throw getError
    return { services: services.map((s) => ({ ...s })), readiness: { stripe_readiness_fresh: isFresh } }
  }
  return { ...backend, post, get, wait, waits, active: () => services.filter((s) => s.active), upserts: () => backend.calls.filter((c) => c.path === PAID_UPSERT) }
}

const HOSTED = () => ({ code: '', grantId: 'g-google', success: 'true', state: MEMBER, hasError: false })
const run = (page, backend, callback = HOSTED()) =>
  createGoogleConnect(page.win, { post: backend.post, get: backend.get, wait: backend.wait, memberId, callback }).completeReturn()

test('a Google connect that removes the old calendar creates the Paid call again after the defaults', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid()
  assert.equal(await run(page, backend), true)
  assert.deepEqual(backend.paths(), [
    '/starter/get_by_memberstack/v3', '/grants/add/v3', PAID_GET, '/grants/delete/v3', '/grants/add/v3',
    '/onboarding/calendar/ensure-default/v3', PAID_GET, PAID_UPSERT, PAID_GET,
  ])
  const body = backend.upserts()[0].body
  assert.match(body.idempotency_key, /^paid-call-calendar-transition:.{16,}/)
  delete body.idempotency_key
  assert.deepEqual(body, { config_id: null, title: 'Growth audit', price_cents: 25000, duration_minutes: 60, expected_revision: 0 })
  assert.equal(page.messages[0].type, 'calendar-connected')
  assert.equal(page.messages[0].reason, undefined)
})

test('no Paid call, or no Starter profile yet (404): nothing is created', async () => {
  for (const options of [{ service: null }, { service: { ...PAID_CALL, active: false } }, { getError: xanoError(PAID_GET, 404, 'Starter profile was not found') }]) {
    const backend = withPaid(options)
    assert.equal(await run(makeWin({ intent: goodIntent() }), backend), true)
    assert.equal(backend.upserts().length, 0)
  }
})

test('if the Paid call cannot be read or kept, the calendar is not removed', async () => {
  for (const options of [{ getError: xanoError(PAID_GET, 500, 'boom') }, { service: { ...PAID_CALL, price_cents: 25050 } }]) {
    const page = makeWin({ intent: goodIntent() })
    const backend = withPaid(options)
    assert.equal(await run(page, backend), false)
    assert.equal(backend.paths().includes('/grants/delete/v3'), false)
    assert.equal(page.messages[0].type, 'calendar-connect-failed')
  }
})

test('a Paid restore that fails once waits for that save to end, then is tried again', async () => {
  const backend = withPaid({ upsertFails: 1 })
  const page = makeWin({ intent: goodIntent() })
  assert.equal(await run(page, backend), true)
  assert.equal(backend.upserts().length, 2)
  assert.deepEqual(backend.waits, [3000, 3000, 3000])
  assert.notEqual(backend.upserts()[0].body.idempotency_key, backend.upserts()[1].body.idempotency_key)
  assert.equal(page.messages[0].reason, undefined)
})

test('a Paid save that worked but lost its answer is not sent twice', async () => {
  const backend = withPaid({ loseAnswer: true })
  assert.equal(await run(makeWin({ intent: goodIntent() }), backend), true)
  assert.equal(backend.upserts().length, 1)
  assert.equal(backend.active().length, 1)
})

test('a Paid call that stays off still counts as connected, with its reason, and the tab stays open', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid({ upsertFails: 2 })
  assert.equal(await run(page, backend), true)
  assert.equal(page.messages[0].type, 'calendar-connected')
  assert.equal(page.messages[0].reason, 'paid-not-restored')
  assert.match(page.body.children[0].textContent, /paid call is on/)
  assert.equal(page.win.timers.length, 0)
})

test('when Google cannot be added after the delete, the platform calendar gets the Paid call back', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid({ fail: { '/grants/add/v3': true } })
  assert.equal(await run(page, backend, { code: 'abc', grantId: '', success: '', state: MEMBER, hasError: false }), false)
  assert.equal(backend.active()[0].price_cents, 25000)
  assert.equal(page.messages[0].type, 'calendar-connect-failed')
})

test('the same Google account again, or a refused account, does not touch the Paid call', async () => {
  const same = withPaid({ starter: { nylas_grant_id: 'g-google', availability: { manager: 'calendar', items: {} } } })
  assert.equal(await run(makeWin({ intent: goodIntent() }), same), true)
  const taken = withPaid({ taken: true })
  assert.equal(await run(makeWin({ intent: goodIntent() }), taken), false)
  for (const backend of [same, taken]) assert.equal(backend.paths().some((p) => p === PAID_GET || p === PAID_UPSERT), false)
})

const KEEP = 'starters-paid-call-keep:' + MEMBER
const CODE = () => ({ code: 'abc', grantId: '', success: '', state: MEMBER, hasError: false })

test('a delete that worked but answered with an error puts the platform calendar and the Paid call back', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid({ lateDelete: true })
  assert.equal(await run(page, backend, CODE()), false)
  assert.equal(backend.active()[0].price_cents, 25000)
  assert.equal(page.messages[0].type, 'calendar-connect-failed')
  assert.equal(page.storage.has(KEEP), false)
})

test('a failed connect that leaves the Paid call off keeps its terms', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid({ fail: { '/grants/add/v3': true }, upsertFails: 2 })
  assert.equal(await run(page, backend, CODE()), false)
  assert.equal(page.messages[0].type, 'calendar-connect-failed')
  assert.deepEqual(JSON.parse(page.storage.get(KEEP)).intent, { title: 'Growth audit', price_cents: 25000, duration_minutes: 60 })
})

test('defaults that fail twice keep the Paid terms; the next connect of the same account puts the call back', async () => {
  const page = makeWin({ intent: goodIntent() })
  const first = withPaid({ fail: { '/onboarding/calendar/ensure-default/v3': true } })
  assert.equal(await run(page, first), false)
  assert.equal(page.messages[0].type, 'calendar-connect-failed')
  page.storage.set(INTENT_KEY, JSON.stringify(goodIntent()))
  const second = withPaid({ service: null, starter: { nylas_grant_id: 'g-google', availability: { manager: 'calendar', items: {} } } })
  assert.equal(await run(page, second), true)
  assert.equal(second.active()[0].title, 'Growth audit')
  assert.equal(page.storage.has(KEEP), false)
})

test('a Stripe status older than a day is read again before the Paid call is saved; a fresh one is not', async () => {
  const stale = withPaid({ fresh: false })
  assert.equal(await run(makeWin({ intent: goodIntent() }), stale), true)
  const paths = stale.paths()
  const status = paths.findIndex((p) => p.endsWith('/api:KZf7nFnk/stripe_connect/status/v3'))
  assert.ok(status > -1 && status < paths.indexOf(PAID_UPSERT))
  const fresh = withPaid()
  await run(makeWin({ intent: goodIntent() }), fresh)
  assert.equal(fresh.paths().some((p) => p.includes('stripe_connect')), false)
})

test('the length is kept: a 30-minute Paid call comes back as 30 minutes', async () => {
  const backend = withPaid({ service: { ...PAID_CALL, duration: 30 } })
  assert.equal(await run(makeWin({ intent: goodIntent() }), backend), true)
  assert.equal(backend.active()[0].duration, 30)
})

test('a refusal for active calls keeps nothing for later', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid({ activeCalls: 'Resolve pending and upcoming calls before disconnecting' })
  assert.equal(await run(page, backend), false)
  assert.equal(page.storage.has(KEEP), false)
})

test('a refusal for active calls keeps the terms that an earlier calendar change left', async () => {
  const page = makeWin({ intent: goodIntent() })
  const entry = JSON.stringify({ v: 1, at: Date.now() - 1000, intent: { title: 'Growth audit', price_cents: 25000, duration_minutes: 60 } })
  page.storage.set(KEEP, entry)
  const backend = withPaid({ service: null, activeCalls: 'Resolve pending and upcoming calls before disconnecting' })
  assert.equal(await run(page, backend), false)
  assert.equal(page.storage.get(KEEP), entry)
})

test('terms cleared while the calendar changes: the Paid call is not saved and nothing is reported', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid()
  const post = backend.post
  backend.post = async (path, body) => {
    if (path === '/onboarding/calendar/ensure-default/v3') page.storage.delete(KEEP)
    return post(path, body)
  }
  assert.equal(await run(page, backend), true)
  assert.equal(backend.upserts().length, 0)
  assert.equal(page.messages[0].type, 'calendar-connected')
  assert.equal(page.messages[0].reason, undefined)
})

test('terms cleared between two restore tries: there is no second save', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid({ upsertFails: 1 })
  const wait = backend.wait
  backend.wait = async (ms) => { page.storage.delete(KEEP); return wait(ms) }
  assert.equal(await run(page, backend), true)
  assert.equal(backend.upserts().length, 1)
  assert.equal(page.messages[0].reason, undefined)
})

test('recover: a Paid call that is still on is not saved again and its terms stay', async () => {
  const page = makeWin()
  const entry = JSON.stringify({ v: 1, at: Date.now() - 1000, intent: { title: 'Growth audit', price_cents: 25000, duration_minutes: 60 } })
  page.storage.set(KEEP, entry)
  const backend = withPaid()
  const keeper = createPaidCallKeeper(page.win, { get: backend.get, post: backend.post, wait: backend.wait })
  assert.notEqual(await keeper.recover(MEMBER), false)
  assert.equal(backend.upserts().length, 0)
  assert.equal(page.storage.get(KEEP), entry)
})

test('a page load while the pop-up deletes the old calendar does not stop the restore', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = withPaid()
  const post = backend.post
  backend.post = async (path, body) => {
    if (path === '/grants/delete/v3') await createPaidCallKeeper(page.win, { get: backend.get, post, wait: backend.wait }).recover(MEMBER)
    return post(path, body)
  }
  assert.equal(await run(page, backend), true)
  assert.equal(backend.active()[0].price_cents, 25000)
  assert.equal(page.storage.has(KEEP), false)
})

test('recover: one try from the kept terms; nothing kept, an old or a broken entry does nothing', async () => {
  const intent = { title: 'Growth audit', price_cents: 25000, duration_minutes: 30 }
  const entry = (value) => {
    const page = makeWin()
    if (value) page.storage.set(KEEP, value)
    const backend = withPaid({ service: null })
    return { page, backend, keeper: createPaidCallKeeper(page.win, { get: backend.get, post: backend.post, wait: backend.wait }) }
  }
  const good = entry(JSON.stringify({ v: 1, at: Date.now() - 1000, intent }))
  assert.equal(await good.keeper.recover(MEMBER), true)
  assert.equal(good.backend.active()[0].duration, 30)
  assert.equal(await good.keeper.recover(MEMBER), null)
  for (const value of [null, 'nope', JSON.stringify({ v: 1, at: Date.now() - 2 * 3600e3, intent }), JSON.stringify({ v: 1, at: Date.now(), intent: { ...intent, price_cents: 5 } })]) {
    const none = entry(value)
    assert.equal(await none.keeper.recover(MEMBER), null)
    assert.equal(none.backend.calls.length, 0)
  }
})

// Switch with the calls kept (fn 4946 through #1457 in_preserve_bookings).
const NOT_ENABLED = 'Calendar preservation is not enabled for this account'
const NEEDS_RECONCILE = 'Calendar switch needs reconciliation. Existing calls and connections have been retained.'
const SWITCH_STORE = 'starters-calendar-switch:' + MEMBER

// answers: one entry per preserve call: 'ok', 'lost' (no answer), or [status, message].
function switchBackend(answers, options = {}) {
  const base = makeBackend(options)
  const preserve = []
  const post = async (path, body) => {
    if (path !== '/grants/add/v3' || !body.in_preserve_bookings) return base.post(path, body)
    base.calls.push({ path: path + '#keep', body })
    preserve.push(body)
    const answer = answers[Math.min(preserve.length - 1, answers.length - 1)]
    if (answer === 'lost') throw new Error('timeout')
    if (Array.isArray(answer)) throw xanoError(path, answer[0], answer[1])
    return {
      transition_id: body.in_transition_id, grant_id: body.in_grant_id, replaced_grant_id: body.in_replace_grant_id,
      previous_grant_retained: true, default_selected: true, services_ready: true, ...(answer === 'ok' ? {} : answer),
    }
  }
  return { ...base, post, preserve }
}

function hostedReturn(page, backend) {
  return createGoogleConnect(page.win, {
    post: backend.post, memberId, wait: async () => {},
    callback: { code: '', grantId: 'g-google', success: 'true', state: MEMBER, hasError: false },
  }).completeReturn()
}
const keptIds = (page) => JSON.parse(page.storage.get(SWITCH_STORE)).switches.map((entry) => entry.transitionId)
const SWITCH_IS_OPEN = [400, 'Complete the calendar switch before disconnecting']
const ON_GOOGLE = { nylas_grant_id: 'g-google', timezone: 'UTC', availability: { items: {} } }
const keepV1 = (page, to = 'g-google') => page.storage.set(SWITCH_STORE, JSON.stringify({ v: 1, transitionId: 't-1', from: 'v-1', to }))
const realDeletes = (backend) => backend.paths().filter((path) => path === '/grants/delete/v3').length
const refusal = 'Resolve pending and upcoming calls before disconnecting or switching the calendar.'

test('switch: a Starter with open calls connects Google; nothing is deleted or saved again', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'], { activeCalls: refusal })
  assert.equal(await hostedReturn(page, backend), true)
  assert.deepEqual(backend.paths(), ['/starter/get_by_memberstack/v3', '/grants/add/v3', '/grants/add/v3#keep'])
  const body = backend.preserve[0]
  assert.equal(body.in_replace_grant_id, 'v-1')
  assert.equal(body.in_grant_id, 'g-google')
  assert.match(body.in_transition_id, /^[A-Za-z0-9_-]{1,128}$/)
  assert.equal(page.messages[0].type, 'calendar-connected')
  assert.equal(page.storage.has(SWITCH_STORE), false)
})

test('switch: an account of another Starter is refused before a switch starts', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'], { taken: true })
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(backend.preserve.length, 0)
  assert.equal(page.messages[0].reason, 'taken')
})

test('switch: while the server setting is off, the older way runs, and open calls still block it', async () => {
  const free = makeWin({ intent: goodIntent() })
  const old = switchBackend([[500, NOT_ENABLED]])
  assert.equal(await hostedReturn(free, old), true)
  assert.deepEqual(old.paths().slice(2), ['/grants/add/v3#keep', '/grants/delete/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3'])
  assert.equal(free.storage.has(SWITCH_STORE), false)

  const busy = makeWin({ intent: goodIntent() })
  assert.equal(await hostedReturn(busy, switchBackend([[500, NOT_ENABLED]], { activeCalls: refusal })), false)
  assert.equal(busy.messages[0].reason, 'active-calls')
})

test('switch: a lost answer or a running switch is asked again with the same ID', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['lost', [400, 'Calendar switch is already in progress'], 'ok'])
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(new Set(backend.preserve.map((b) => b.in_transition_id)).size, 1)
  assert.equal(backend.preserve.length, 3)
  assert.equal(backend.paths().includes('/grants/delete/v3'), false)
})

test('switch: a switch that stops part-way never deletes the old calendar and keeps its ID for the next try', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend([[500, NEEDS_RECONCILE]])
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(backend.preserve.length, 2)
  assert.equal(backend.paths().includes('/grants/delete/v3'), false)
  assert.equal(page.messages[0].reason, 'switch-open')
  const id = keptIds(page)[0]

  page.storage.set(INTENT_KEY, JSON.stringify(goodIntent()))
  const next = switchBackend(['ok'])
  assert.equal(await hostedReturn(page, next), true)
  assert.equal(next.preserve[0].in_transition_id, id)
})

test('switch: no answer, then a clear refusal, is not treated as "nothing started"', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['lost', [400, 'Calendar changed in another session']])
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(backend.paths().includes('/grants/delete/v3'), false)
  assert.equal(page.messages[0].reason, 'switch-open')
})

test('switch: an answer without every proof field is not a success', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend([{ services_ready: false }])
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(page.messages[0].reason, 'switch-open')
  assert.equal(backend.paths().includes('/grants/delete/v3'), false)
})

test('switch: stopped after the new calendar was selected, the same account finishes it', async () => {
  const page = makeWin({ intent: goodIntent() })
  page.storage.set(SWITCH_STORE, JSON.stringify({ v: 1, transitionId: 't-1', from: 'v-1', to: 'g-google' }))
  const backend = switchBackend(['ok'], { starter: { nylas_grant_id: 'g-google', timezone: 'UTC', availability: { items: {} } } })
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(backend.preserve[0].in_transition_id, 't-1')
  assert.equal(backend.preserve[0].in_replace_grant_id, 'v-1')
  assert.equal(page.storage.has(SWITCH_STORE), false)
})

test('switch: an open switch whose server setting was turned off keeps its ID and reports the open switch', async () => {
  const page = makeWin({ intent: goodIntent() })
  page.storage.set(SWITCH_STORE, JSON.stringify({ v: 1, transitionId: 't-1', from: 'v-1', to: 'g-google' }))
  const backend = switchBackend([[500, NOT_ENABLED]], { activeCalls: 'Complete the calendar switch before disconnecting' })
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(page.messages[0].reason, 'switch-open')
  assert.equal(page.storage.has(SWITCH_STORE), true)
})

test('switch: another account during an open switch keeps the first ID, so the first account can finish it', async () => {
  const page = makeWin({ intent: goodIntent() })
  page.storage.set(SWITCH_STORE, JSON.stringify({ v: 1, transitionId: 't-1', from: 'v-1', to: 'g-first' }))
  const backend = switchBackend([[400, 'Resolve the previous calendar switch first']])
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(page.messages[0].reason, 'switch-open')
  assert.ok(keptIds(page).includes('t-1'))
  assert.equal(backend.paths().includes('/grants/delete/v3'), false)
})

test('switch: the new calendar is selected but the setting is off: the open switch is reported, not "connected"', async () => {
  const page = makeWin({ intent: goodIntent() })
  page.storage.set(SWITCH_STORE, JSON.stringify({ v: 1, transitionId: 't-1', from: 'v-1', to: 'g-google' }))
  const backend = switchBackend([[500, NOT_ENABLED]], { check: SWITCH_IS_OPEN, starter: { nylas_grant_id: 'g-google', timezone: 'UTC', availability: { items: {} } } })
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(page.messages[0].reason, 'switch-open')
})

test('switch: an ID whose switch never started does not block the same account later', async () => {
  const page = makeWin({ intent: goodIntent() })
  page.storage.set(SWITCH_STORE, JSON.stringify({ v: 1, transitionId: 't-1', from: 'v-1', to: 'g-google' }))
  const backend = switchBackend([[400, 'Calendar changed in another session']], { starter: { nylas_grant_id: 'g-google', timezone: 'UTC', availability: { items: {} } } })
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(page.storage.has(SWITCH_STORE), false)
})

test('a first add without an answer is asked again; it never deletes the current calendar', async () => {
  const once = makeWin({ intent: goodIntent() })
  const recovers = switchBackend(['ok'], { fail: { '/grants/add/v3': 1 } })
  assert.equal(await hostedReturn(once, recovers), true)
  assert.equal(recovers.preserve.length, 1)

  const down = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'], { fail: { '/grants/add/v3': true } })
  assert.equal(await hostedReturn(down, backend), false)
  assert.equal(backend.paths().includes('/grants/delete/v3'), false)
})

for (const [status, message] of [[500, 'Internal error'], [429, 'Too many requests'], [401, 'Unauthorized'], [400, 'Calendar changed in another session']]) {
  for (const [name, check] of [['open', SWITCH_IS_OPEN], ['lost', 'lost'], ['a server error', [500, 'Internal error']], ['the active-calls wording on another status', [500, refusal]]]) {
    test(`switch: refused with ${status} "${message}" and the dry run is ${name}: nothing is deleted and the ID stays`, async () => {
      const page = makeWin({ intent: goodIntent() })
      const backend = switchBackend([[status, message]], { check })
      assert.equal(await hostedReturn(page, backend), false)
      assert.equal(realDeletes(backend), 0)
      assert.equal(page.messages[0].reason, 'switch-open')
      assert.deepEqual(keptIds(page), [backend.preserve[0].in_transition_id])
    })

    test(`switch: the new calendar is selected, the resume gets ${status} "${message}" and the dry run is ${name}: not "connected"`, async () => {
      const page = makeWin({ intent: goodIntent() })
      keepV1(page)
      const backend = switchBackend([[status, message]], { starter: ON_GOOGLE, check })
      assert.equal(await hostedReturn(page, backend), false)
      assert.equal(page.messages[0].type, 'calendar-connect-failed')
      assert.equal(page.messages[0].reason, 'switch-open')
      assert.deepEqual(keptIds(page), ['t-1'])
      assert.equal(realDeletes(backend), 0)
      assert.equal(backend.paths().includes('/onboarding/calendar/ensure-default/v3'), false)
    })
  }
}

test('switch: refused and the dry run proves no switch is open: the older way runs', async () => {
  const free = makeWin({ intent: goodIntent() })
  const backend = switchBackend([[500, 'Internal error']])
  assert.equal(await hostedReturn(free, backend), true)
  assert.deepEqual(backend.paths().slice(2), ['/grants/add/v3#keep', '/grants/delete/v3#check', '/grants/delete/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3'])
  assert.deepEqual(backend.calls[3].body, { in_grant_id: 'v-1', in_dry_run: true })

  const busy = makeWin({ intent: goodIntent() })
  assert.equal(await hostedReturn(busy, switchBackend([[500, 'Internal error']], { activeCalls: refusal })), false)
  assert.equal(busy.messages[0].reason, 'active-calls')
  assert.equal(busy.storage.has(SWITCH_STORE), false)
})

test('switch: lost answers in one pop-up, then a refusal in the next, delete nothing without proof', async () => {
  const page = makeWin({ intent: goodIntent() })
  const lost = switchBackend(['lost'])
  assert.equal(await hostedReturn(page, lost), false)
  assert.equal(realDeletes(lost), 0)
  for (const message of ['Internal error', NOT_ENABLED]) {
    page.storage.set(INTENT_KEY, JSON.stringify(goodIntent()))
    const next = switchBackend([[500, message]], { check: 'lost' })
    assert.equal(await hostedReturn(page, next), false)
    assert.equal(next.preserve[0].in_transition_id, lost.preserve[0].in_transition_id)
    assert.equal(realDeletes(next), 0)
    assert.equal(page.messages.at(-1).reason, 'switch-open')
  }
})

test('switch: a lost answer, then the setting is off: nothing is deleted', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['lost', [500, NOT_ENABLED]])
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(realDeletes(backend), 0)
  assert.equal(page.messages[0].reason, 'switch-open')
})

for (const [name, answer] of [['lost answers', 'lost'], ['the setting off', [500, NOT_ENABLED]], ['an unrecognised refusal', [500, 'Internal error']], ['the open-switch refusal', [400, 'Resolve the previous calendar switch first']]]) {
  test('switch: the first account resumes with its own ID after another account ended with ' + name, async () => {
    const page = makeWin({ intent: goodIntent() })
    keepV1(page)
    const other = switchBackend([answer], { check: SWITCH_IS_OPEN })
    const callback = { ...HOSTED(), grantId: 'g-other' }
    assert.equal(await run(page, { ...other, wait: async () => {} }, callback), false)
    assert.equal(realDeletes(other), 0)
    assert.equal(page.messages[0].reason, 'switch-open')

    page.storage.set(INTENT_KEY, JSON.stringify(goodIntent()))
    const first = switchBackend(['ok'])
    assert.equal(await hostedReturn(page, first), true)
    assert.equal(first.preserve[0].in_transition_id, 't-1')
    assert.equal(page.storage.has(SWITCH_STORE), false)
  })
}

test('switch: a pop-up closed while another account is sent keeps the first ID', async () => {
  const page = makeWin({ intent: goodIntent() })
  keepV1(page)
  const other = switchBackend(['ok'])
  let sent
  const started = new Promise((resolve) => { sent = resolve })
  const post = (path, body) => {
    if (!body.in_preserve_bookings) return other.post(path, body)
    sent()
    return new Promise(() => {})
  }
  run(page, { post, wait: async () => {} }, { ...HOSTED(), grantId: 'g-other' })
  await started

  page.storage.set(INTENT_KEY, JSON.stringify(goodIntent()))
  const first = switchBackend(['ok'])
  assert.equal(await hostedReturn(page, first), true)
  assert.equal(first.preserve[0].in_transition_id, 't-1')
})

test('switch in a second browser: the dry run decides, and an unclear answer stays a normal reconnect', async () => {
  const open = makeWin({ intent: goodIntent() })
  const blocked = switchBackend(['ok'], { starter: ON_GOOGLE, check: SWITCH_IS_OPEN })
  assert.equal(await hostedReturn(open, blocked), false)
  assert.equal(open.messages[0].reason, 'switch-open')
  assert.deepEqual(blocked.paths(), ['/starter/get_by_memberstack/v3', '/grants/delete/v3#check'])

  for (const options of [{}, { activeCalls: refusal }, { check: 'lost' }, { check: [500, 'Internal error'] }]) {
    const page = makeWin({ intent: goodIntent() })
    const backend = switchBackend(['ok'], { starter: ON_GOOGLE, ...options })
    assert.equal(await hostedReturn(page, backend), true)
    assert.equal(page.messages[0].type, 'calendar-connected')
    assert.equal(realDeletes(backend), 0)
  }
})

test('switch: the current account again while an ID for another account is kept needs proof', async () => {
  const unclear = makeWin({ intent: goodIntent() })
  keepV1(unclear, 'g-first')
  assert.equal(await hostedReturn(unclear, switchBackend(['ok'], { starter: ON_GOOGLE, check: 'lost' })), false)
  assert.equal(unclear.messages[0].reason, 'switch-open')
  assert.equal(unclear.storage.has(SWITCH_STORE), true)

  const clear = makeWin({ intent: goodIntent() })
  keepV1(clear, 'g-first')
  assert.equal(await hostedReturn(clear, switchBackend(['ok'], { starter: ON_GOOGLE })), true)
  assert.equal(clear.storage.has(SWITCH_STORE), false)
})

test('switch: a broken kept entry is ignored and does not stop a new switch', async () => {
  for (const value of ['nope', 'null', JSON.stringify({ v: 1, from: 'v-1', to: 'g-google' }), JSON.stringify({ v: 2, switches: [null, {}] }), JSON.stringify({ v: 2 })]) {
    const page = makeWin({ intent: goodIntent() })
    page.storage.set(SWITCH_STORE, value)
    const backend = switchBackend(['ok'])
    assert.equal(await hostedReturn(page, backend), true)
    assert.ok(backend.preserve[0].in_transition_id)
  }
})

// fn 4946 refusal texts (live 2026-12-18): the switch was refused before any change.
const REFUSALS = [
  'Your calendar was not switched. Nothing was changed. Connect your Google account again to complete the calendar switch.',
  'You already use this calendar account. Nothing was changed. Choose a different account to complete the calendar switch.',
  'This calendar account is connected to another profile. Nothing was changed. Choose a different account to complete the calendar switch.',
  'Your calendar was not switched because a call setting needs a check. Nothing was changed. Contact support to complete the calendar switch. (ref: provider_terms)',
]

test('switch refused (nothing changed): one try, no retry, no delete, refusal text shown, not "did not finish"', async () => {
  for (const text of REFUSALS) {
    const page = makeWin({ intent: goodIntent() })
    const backend = switchBackend([[400, text], 'ok'])
    assert.equal(await hostedReturn(page, backend), false)
    assert.equal(backend.preserve.length, 1, text)
    assert.equal(realDeletes(backend), 0)
    assert.equal(page.messages[0].type, 'calendar-connect-failed')
    assert.equal(page.messages[0].reason, 'switch-refused')
    assert.equal(page.messages[0].detail, text)
    assert.equal(page.body.children[0].textContent, text)
    assert.doesNotMatch(page.body.children[0].textContent, /didn.t finish/)
    assert.equal(page.storage.has(SWITCH_STORE), false)
  }
})

test('switch refused: only that switch ID is dropped; another open switch keeps its ID', async () => {
  const page = makeWin({ intent: goodIntent() })
  page.storage.set(SWITCH_STORE, JSON.stringify({ v: 2, switches: [{ transitionId: 't-other', from: 'v-1', to: 'g-other' }] }))
  const backend = switchBackend([[400, REFUSALS[3]]])
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(backend.preserve.length, 1)
  assert.deepEqual(keptIds(page), ['t-other'])
})

test('switch refused with a short server text shows that text', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend([[400, 'NOTHING WAS CHANGED']])
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(page.messages[0].reason, 'switch-refused')
  assert.equal(page.body.children[0].textContent, 'NOTHING WAS CHANGED')
})

test('switch that really stopped part-way still asks once more with the same ID and says it did not finish', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend([[500, NEEDS_RECONCILE]])
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(backend.preserve.length, 2)
  assert.equal(backend.preserve[0].in_transition_id, backend.preserve[1].in_transition_id)
  assert.equal(realDeletes(backend), 0)
  assert.equal(page.messages[0].reason, 'switch-open')
  assert.match(page.body.children[0].textContent, /didn.t finish/)
  assert.equal(keptIds(page).length, 1)
})

test('switch success after the refusal fix: one call, connected, nothing kept', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'])
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(backend.preserve.length, 1)
  assert.equal(realDeletes(backend), 0)
  assert.equal(page.messages[0].type, 'calendar-connected')
  assert.equal(page.storage.has(SWITCH_STORE), false)
})

// The server gives the owner the open switch (open_calendar_switch), so a browser
// that never held the switch ID can continue the switch.
const V1 = { nylas_grant_id: 'v-1', timezone: 'UTC', availability: { items: {} } }
const serverOpen = (to = 'g-google', extra = {}) => ({ transition_id: 't-server', status: 'reconciliation_required', phase: 'preparing', from: 'v-1', to, updated_at: 1, ...extra })

test('switch in a second browser: before the new calendar is selected, the server ID continues the switch', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'], { starter: { ...V1, open_calendar_switch: serverOpen() } })
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(backend.preserve.length, 1)
  assert.equal(backend.preserve[0].in_transition_id, 't-server')
  assert.equal(backend.preserve[0].in_replace_grant_id, 'v-1')
  assert.equal(backend.preserve[0].in_grant_id, 'g-google')
  assert.equal(page.messages[0].type, 'calendar-connected')
  assert.equal(page.storage.has(SWITCH_STORE), false)
  assert.equal(realDeletes(backend), 0)
})

test('switch in a second browser: after the new calendar is selected, the server ID finishes the switch', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'], { starter: { ...ON_GOOGLE, open_calendar_switch: serverOpen() }, check: SWITCH_IS_OPEN })
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(backend.preserve[0].in_transition_id, 't-server')
  assert.equal(backend.preserve[0].in_replace_grant_id, 'v-1')
  assert.equal(page.messages[0].type, 'calendar-connected')
  assert.equal(realDeletes(backend), 0)
})

test('switch in a second browser: a server switch with no new calendar yet takes the returned account', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'], { starter: { ...V1, open_calendar_switch: serverOpen(null, { phase: 'claimed' }) } })
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(backend.preserve[0].in_transition_id, 't-server')
  assert.equal(backend.preserve[0].in_grant_id, 'g-google')
})

test('switch: the server ID wins over a kept ID for the same calendars, and a stopped try keeps only the server ID', async () => {
  const page = makeWin({ intent: goodIntent() })
  keepV1(page)
  const backend = switchBackend([[400, 'Calendar transition requires reconciliation']], { starter: { ...V1, open_calendar_switch: serverOpen() } })
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(backend.preserve[0].in_transition_id, 't-server')
  assert.equal(page.messages[0].reason, 'switch-open')
  assert.deepEqual(keptIds(page), ['t-server'])
  assert.equal(realDeletes(backend), 0)
})

test('switch: a server switch to another account is not used for the returned account', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend([[400, 'Resolve the previous calendar switch first']], { starter: { ...V1, open_calendar_switch: serverOpen('g-other') } })
  assert.equal(await hostedReturn(page, backend), false)
  assert.notEqual(backend.preserve[0].in_transition_id, 't-server')
  assert.equal(page.messages[0].reason, 'switch-open')
  assert.equal(realDeletes(backend), 0)
})

for (const [name, value] of [['no ID', serverOpen('g-google', { transition_id: null, status: 'invalid', from: null, to: null })], ['an empty ID', serverOpen('g-google', { transition_id: '' })],
  ['no old calendar', serverOpen('g-google', { from: '' })], ['another old calendar', serverOpen('g-google', { from: 'v-other' })], ['a non-object', 'open'], ['null', null]]) {
  test('switch: a server switch field with ' + name + ' changes nothing: a new ID starts as before', async () => {
    const page = makeWin({ intent: goodIntent() })
    const backend = switchBackend(['ok'], { starter: { ...V1, open_calendar_switch: value }, activeCalls: refusal })
    assert.equal(await hostedReturn(page, backend), true)
    assert.match(backend.preserve[0].in_transition_id, /^[A-Za-z0-9_-]{1,128}$/)
    assert.notEqual(backend.preserve[0].in_transition_id, 't-server')
    assert.equal(backend.preserve[0].in_replace_grant_id, 'v-1')
  })
}

test('switch: a server switch to the platform calendar is not used for a Google return', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend([[400, 'Resolve the previous calendar switch first']], { starter: { ...V1, open_calendar_switch: serverOpen(null, { target: 'platform' }) } })
  assert.equal(await hostedReturn(page, backend), false)
  assert.notEqual(backend.preserve[0].in_transition_id, 't-server')
  assert.equal(page.messages[0].reason, 'switch-open')
  assert.equal(realDeletes(backend), 0)
})

test('switch: a server switch with target calendar is used', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'], { starter: { ...V1, open_calendar_switch: serverOpen('g-google', { target: 'calendar' }) } })
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(backend.preserve[0].in_transition_id, 't-server')
})

test('switch in a second browser: the setting is off while the server reports its switch: nothing is deleted', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend([[500, NOT_ENABLED]], { starter: { ...V1, open_calendar_switch: serverOpen() }, check: SWITCH_IS_OPEN })
  assert.equal(await hostedReturn(page, backend), false)
  assert.equal(backend.preserve[0].in_transition_id, 't-server')
  assert.equal(page.messages[0].reason, 'switch-open')
  assert.equal(realDeletes(backend), 0)
  assert.deepEqual(keptIds(page), ['t-server'])
})

test('switch: the current account returns while the server switch has no new calendar, or starts from that account: the open switch is reported', async () => {
  for (const open of [serverOpen(null), serverOpen('g-other', { from: 'g-google' })]) {
    const page = makeWin({ intent: goodIntent() })
    const backend = switchBackend(['ok'], { starter: { ...ON_GOOGLE, open_calendar_switch: open }, check: SWITCH_IS_OPEN })
    assert.equal(await hostedReturn(page, backend), false)
    assert.equal(page.messages[0].reason, 'switch-open')
    assert.equal(backend.preserve.length, 0)
    assert.equal(realDeletes(backend), 0)
  }
})

const unusedServerSwitches = [
  ['to another account', serverOpen('g-other')],
  ['to the platform calendar', serverOpen(null, { target: 'platform' })],
  ['with status invalid and no ID', serverOpen('g-google', { transition_id: null, status: 'invalid', from: null, to: null })],
]

for (const [name, open] of unusedServerSwitches) {
  test('switch: the setting is off while the server reports a switch ' + name + ': nothing is deleted', async () => {
    const page = makeWin({ intent: goodIntent() })
    const backend = switchBackend([[500, NOT_ENABLED]], { starter: { ...V1, open_calendar_switch: open } })
    assert.equal(await hostedReturn(page, backend), false)
    assert.equal(backend.preserve.length, 1)
    assert.notEqual(backend.preserve[0].in_transition_id, 't-server')
    assert.equal(page.messages[0].reason, 'switch-open')
    assert.equal(realDeletes(backend), 0)
  })
}

test('switch: the setting is off and the server field is null: the older way runs as before', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend([[500, NOT_ENABLED]], { starter: { ...V1, open_calendar_switch: null } })
  assert.equal(await hostedReturn(page, backend), true)
  assert.deepEqual(backend.paths().slice(2), ['/grants/add/v3#keep', '/grants/delete/v3', '/grants/add/v3', '/onboarding/calendar/ensure-default/v3'])
})

for (const [name, open] of [['with no new calendar', serverOpen(null)], ['from the returned account', serverOpen('g-other', { from: 'g-google' })], ...unusedServerSwitches]) {
  test('switch: the current account returns with an unclear dry run while the server reports a switch ' + name + ': the open switch is reported', async () => {
    const page = makeWin({ intent: goodIntent() })
    const backend = switchBackend(['ok'], { starter: { ...ON_GOOGLE, open_calendar_switch: open }, check: 'lost' })
    assert.equal(await hostedReturn(page, backend), false)
    assert.equal(page.messages[0].reason, 'switch-open')
    assert.equal(backend.preserve.length, 0)
    assert.equal(realDeletes(backend), 0)
    assert.equal(backend.paths().includes('/onboarding/calendar/ensure-default/v3'), false)
  })
}

test('switch: the current account returns with an unclear dry run and the server field is null: connected as before', async () => {
  const page = makeWin({ intent: goodIntent() })
  const backend = switchBackend(['ok'], { starter: { ...ON_GOOGLE, open_calendar_switch: null }, check: 'lost' })
  assert.equal(await hostedReturn(page, backend), true)
  assert.equal(page.messages[0].type, 'calendar-connected')
  assert.equal(backend.preserve.length, 0)
  assert.equal(realDeletes(backend), 0)
})
