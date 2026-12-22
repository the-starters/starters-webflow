const assert = require('node:assert/strict')
const test = require('node:test')
const { bootAllowed, to24h, toItems, createController } = require('./onboarding-calendar.js')

const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
const ENSURE = XANO + '/api:tCpV3oqd/onboarding/calendar/ensure-default/v3'
const STARTER = XANO + '/api:tCpV3oqd/starter/get_by_memberstack/v3'
const OAUTH = XANO + '/api:tCpV3oqd/grants/oauth/v3'
const GOOGLE_URL = 'https://api.us.nylas.com/v3/connect/auth?client_id=c&state=mem_onb03'
const shared = require('./calendar-google-connect.js')

function flush() { return new Promise((resolve) => setImmediate(resolve)) }
async function settle() { for (let i = 0; i < 20; i++) await flush() }
function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }
}

class Node {
  constructor(attrs = {}, children = []) {
    this.attrs = { ...attrs }
    this.children = []
    this.parent = null
    this.listeners = []
    this.textContent = ''
    children.forEach((c) => { c.parent = this; this.children.push(c) })
  }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null }
  setAttribute(n, v) { this.attrs[n] = String(v) }
  appendChild(c) { c.parent = this; this.children.push(c); return c }
  scrollIntoView(o) { (this.scrolls ||= []).push(o) }
  matches(sel) { return sel.split(',').some((compound) => this.matchesCompound(compound.trim())) }
  matchesCompound(compound) {
    const token = /^(?:([a-z]+)|\[([\w-]+)(?:="([^"]*)")?\]|:not\(\[([\w-]+)(?:="([^"]*)")?\]\))/
    const has = (n, v) => n in this.attrs && (v === undefined || this.attrs[n] === v)
    let rest = compound
    let ok = true
    while (rest) {
      const m = rest.match(token)
      if (!m) throw new Error('fake DOM cannot parse selector: ' + compound)
      if (m[1]) ok = ok && this.attrs.tag === m[1]
      else if (m[2]) ok = ok && has(m[2], m[3])
      else ok = ok && !has(m[4], m[5])
      rest = rest.slice(m[0].length)
    }
    return compound.length > 0 && ok
  }
  closest(sel) { for (let n = this; n; n = n.parent) if (n.matches(sel)) return n; return null }
  contains(o) { for (let n = o; n; n = n.parent) if (n === this) return true; return false }
  all() { return this.children.flatMap((c) => [c, ...c.all()]) }
  querySelectorAll(sel) { return this.all().filter((n) => n.matches(sel)) }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
  addEventListener(type, fn, capture) { this.listeners.push({ type, fn, capture }) }
  click() {
    const event = { target: this, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true }, stopImmediatePropagation() { this.stopped = true } }
    const chain = []
    for (let n = this; n; n = n.parent) chain.push(n)
    for (const n of chain.slice().reverse()) for (const l of n.listeners) if (l.type === 'click' && l.capture) { l.fn(event); if (event.stopped) return event }
    for (const n of chain) for (const l of n.listeners) if (l.type === 'click' && !l.capture) l.fn(event)
    return event
  }
}

function makePage({ calendar = false, hours, starter = { availability: { manager: 'platform', items: {} }, nylas_grant_id: 'v-1' }, ensureStatus = 200, oauthStatus = 200, popup = true, guard = true, origin = 'https://www.thestarters.com', path = '/starter-onboarding-v2' } = {}) {
  const calls = []
  const flowClicks = []
  const statuses = []
  const listeners = {}
  const storage = new Map()
  const intervals = new Set()
  const channels = []
  let nextInterval = 1
  const error = new Node({ 'data-calls-step-element': 'error' })
  const connect = new Node({ 'data-calls-step-action': 'connect-google', tag: 'button' })
  const calendarCard = calendar ? new Node({ 'data-calls-step-element': 'calendar' }, [connect]) : null
  const root = new Node({ 'data-calls-step': 'root', 'data-calls-step-context': 'onboarding' }, calendarCard ? [error, calendarCard] : [error, connect])
  const backBtn = new Node({ tag: 'button' })
  const nextBtn = new Node({ tag: 'button' })
  const back = new Node({ 'data-button-style': 'secondary' }, [backBtn])
  const next = new Node({ 'data-button-style': 'primary' }, [nextBtn])
  const group = new Node({ 'data-form-flow-button-group': 'step-5' }, [back, next])
  const step = new Node({ 'data-form-flow-element': 'step-5' }, [root, group])
  const body = new Node({}, [step])
  // the form flow's own bubbling listener stands in for lumos
  group.addEventListener('click', (e) => flowClicks.push(e.target === nextBtn ? 'next' : 'back'))
  const tab = { closed: false, opener: {}, url: null, requestAtNavigation: null,
    location: { replace(u) { tab.url = u; tab.requestAtNavigation = storage.get('starters-google-connect-intent') || null } },
    close() { tab.closed = true } }
  const editor = {
    validate: () => (hours === null ? 'Pick at least one day.' : ''),
    read: () => hours || { timezone: 'Asia/Manila', days: [1, 2], windows: [{ start: '9:00 AM', end: '12:00 PM' }], extra: null },
    setStatus: (s) => statuses.push(s),
  }
  const win = {
    location: { origin, pathname: path },
    $memberstackDom: {
      getMemberCookie: () => Promise.resolve('ms'),
      getCurrentMember: () => Promise.resolve({ data: { id: 'mem_onb03' } }),
    },
    setTimeout: (fn, ms) => (ms === 20000 ? 0 : setImmediate(fn)),
    clearTimeout() {},
    setInterval() { const id = nextInterval++; intervals.add(id); return id },
    clearInterval(id) { intervals.delete(id) },
    localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    BroadcastChannel: class {
      constructor(name) { this.name = name; this.onmessage = null; this.closed = false; channels.push(this) }
      close() { this.closed = true }
    },
    addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f) },
    removeEventListener(t, f) { listeners[t] = (listeners[t] || []).filter((x) => x !== f) },
    open: () => (popup ? tab : null),
    console: { warn() {} },
    fetch(url, options) {
      calls.push({ url, body: options && options.body ? JSON.parse(options.body) : null })
      if (url.startsWith(XANO + '/api:g1vmSLWh/auth/trade-token/v3')) return Promise.resolve(response(200, { authToken: 't' }))
      if (url === ENSURE) return Promise.resolve(response(ensureStatus, { steps_done: ['update_availability'] }))
      if (url === STARTER) return Promise.resolve(response(200, starter))
      if (url === OAUTH) {
        if (oauthStatus !== 200) return Promise.resolve(response(oauthStatus, { code: 'ERROR_CODE_INPUT_ERROR', message: 'oauth_start_failed' }))
        return Promise.resolve(response(200, { response: { status: 200, result: { data: { url: GOOGLE_URL } } } }))
      }
      return Promise.reject(new Error('unexpected ' + url))
    },
    document: {
      querySelector: (sel) => (guard && sel === 'script[src*="/v3/staff-preview-guard.js"]' ? {} : null),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      createElement: (tag) => new Node({ tag }),
    },
    StarterProfileCallsStep: { editorFor: () => editor },
    StartersCalendarGoogleConnect: { ...shared, pendingCallback: null },
  }
  return { win, body, calls, flowClicks, statuses, error, connect, calendarCard, nextBtn, backBtn, tab, listeners, storage, intervals, channels }
}

test('boot: onboarding v2 routes; production needs the staff guard script', () => {
  assert.equal(bootAllowed(makePage().win), true)
  assert.equal(bootAllowed(makePage({ path: '/starter-onboarding-v2-wip' }).win), true)
  assert.equal(bootAllowed(makePage({ guard: false }).win), false)
  assert.equal(bootAllowed(makePage({ guard: false, origin: 'https://the-starters-3-0.webflow.io' }).win), true)
  assert.equal(bootAllowed(makePage({ path: '/starter-onboarding' }).win), false)
  assert.equal(bootAllowed(makePage({ origin: 'https://www.thestarters.com.evil.example' }).win), false)
})

test('times convert to 24 h HH:MM', () => {
  assert.equal(to24h('9:00 AM'), '09:00')
  assert.equal(to24h('12:30 PM'), '12:30')
  assert.equal(to24h('12:00 AM'), '00:00')
  assert.equal(to24h('6:30 PM'), '18:30')
  assert.equal(to24h('13:00 PM'), '')
  assert.equal(to24h('9:00'), '')
})

test('several windows in one day: window 1 is general, the rest are same-day windows, extra days are an override', () => {
  const items = toItems({
    days: [3, 1, 2],
    windows: [{ start: '9:00 AM', end: '12:00 PM' }, { start: '1:00 PM', end: '5:00 PM' }, { start: '6:00 PM', end: '8:00 PM' }],
    extra: { days: [6], start: '10:00 AM', end: '2:00 PM' },
  })
  assert.deepEqual(items, {
    general: { days: [1, 2, 3], start: '09:00', end: '12:00', defaultDays: [1, 2, 3] },
    'window-2': { days: [1, 2, 3], start: '13:00', end: '17:00', defaultDays: [1, 2, 3], kind: 'window' },
    'window-3': { days: [1, 2, 3], start: '18:00', end: '20:00', defaultDays: [1, 2, 3], kind: 'window' },
    'override-onboarding': { days: [6], start: '10:00', end: '14:00' },
  })
})

test('Next saves through #12047, then lets the form flow advance', async () => {
  const page = makePage()
  createController(page.win).mount()
  await settle()
  page.nextBtn.click()
  await settle()
  const ensure = page.calls.find((c) => c.url === ENSURE)
  assert.deepEqual(ensure.body, {
    member_id: 'mem_onb03',
    availability: { items: { general: { days: [1, 2], start: '09:00', end: '12:00', defaultDays: [1, 2] } } },
    in_timezone: 'Asia/Manila',
    offer_intro_call: true,
  })
  assert.deepEqual(page.flowClicks, ['next'])
  assert.ok(page.statuses.some((s) => s.hoursSaved === true))
})

test('Next with invalid hours shows the error and does not save or advance', async () => {
  const page = makePage({ hours: null })
  createController(page.win).mount()
  await settle()
  page.nextBtn.click()
  await settle()
  assert.equal(page.error.textContent, 'Pick at least one day.')
  assert.equal(page.calls.some((c) => c.url === ENSURE), false)
  assert.deepEqual(page.flowClicks, [])
})

test('a failed save keeps the Starter on the step with a message', async () => {
  const page = makePage({ ensureStatus: 500 })
  createController(page.win).mount()
  await settle()
  page.nextBtn.click()
  await settle()
  assert.equal(page.error.textContent, 'We couldn’t save your availability. Please try again.')
  assert.deepEqual(page.flowClicks, [])
})

test('Back is never intercepted', async () => {
  const page = makePage()
  createController(page.win).mount()
  await settle()
  page.backBtn.click()
  await settle()
  assert.deepEqual(page.flowClicks, ['back'])
  assert.equal(page.calls.some((c) => c.url === ENSURE), false)
})

test('Connect Google saves first, then sends the reserved pop-up to Google with this page as the return', async () => {
  const page = makePage()
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  assert.ok(page.calls.some((c) => c.url === ENSURE))
  assert.equal(page.tab.opener, null)
  assert.equal(page.tab.url, GOOGLE_URL)
  const oauth = page.calls.find((c) => c.url === OAUTH)
  assert.deepEqual(oauth.body, { in_provider: 'google', in_redirect_uri: 'https://www.thestarters.com/starter-onboarding-v2' })
  assert.ok(page.calls.findIndex((c) => c.url === ENSURE) < page.calls.findIndex((c) => c.url === OAUTH))
  assert.ok(page.statuses.some((s) => s.calendar === 'connecting'))
})

test('Connect Google: hours saved but Google sign-in fails to start says so, not a save error', async () => {
  const page = makePage({ oauthStatus: 400 })
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  assert.ok(page.calls.some((c) => c.url === ENSURE))
  assert.ok(page.calls.some((c) => c.url === OAUTH))
  assert.equal(page.error.textContent, 'We couldn’t open Google sign-in. Please try again.')
  assert.equal(page.tab.closed, true)
  assert.deepEqual(page.statuses.at(-1), { calendar: 'disconnected' })
})

test('Connect Google when the hours save fails still says the hours did not save', async () => {
  const page = makePage({ ensureStatus: 500 })
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  assert.equal(page.calls.some((c) => c.url === OAUTH), false)
  assert.equal(page.error.textContent, 'We couldn’t save your availability. Please try again.')
})

test('Connect Google with a blocked pop-up asks to allow pop-ups and saves nothing', async () => {
  const page = makePage({ popup: false })
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  assert.equal(page.error.textContent, 'Allow pop-ups for this site, then try again.')
  assert.equal(page.calls.some((c) => c.url === ENSURE), false)
})

test('status shows Google connected only when the manager is calendar', async () => {
  const google = makePage({ starter: { availability: { manager: 'calendar', items: {} }, nylas_grant_id: 'g-1', nylas_grant_email: 'me@gmail.example' } })
  createController(google.win).mount()
  await settle()
  assert.deepEqual(google.statuses.at(-1), { calendar: 'connected', email: 'me@gmail.example' })
  const platform = makePage()
  createController(platform.win).mount()
  await settle()
  assert.deepEqual(platform.statuses.at(-1), { calendar: 'disconnected', email: '' })
})

test('Connect Google stores a one-time intent for this member and page before the pop-up reaches Google', async () => {
  const page = makePage()
  const before = Date.now()
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  const request = JSON.parse(page.tab.requestAtNavigation)
  assert.equal(request.memberId, 'mem_onb03')
  assert.equal(request.redirectUri, 'https://www.thestarters.com/starter-onboarding-v2')
  assert.ok(request.createdAt >= before && request.createdAt <= Date.now())
})

test('a second Connect Google click stops the previous watcher, so only one is active', async () => {
  const page = makePage()
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  page.connect.click()
  await settle()
  assert.equal((page.listeners.focus || []).length, 1)
  assert.equal(page.intervals.size, 1)
  const returnChannels = page.channels.filter((c) => c.name === 'starters-calendar-connect-return')
  assert.equal(returnChannels.length, 2)
  assert.equal(returnChannels[0].closed, true)
  assert.equal(returnChannels[1].closed, false)
})

test('the return signal is ignored unless it names this Starter', async () => {
  const page = makePage({ starter: { availability: { manager: 'calendar', items: {} }, nylas_grant_id: 'g-1', nylas_grant_email: 'me@gmail.example' } })
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  const channel = page.channels.find((c) => c.name === 'starters-calendar-connect-return')
  const reads = () => page.calls.filter((c) => c.url === STARTER).length
  const before = reads()
  channel.onmessage({ data: { type: 'calendar-connected', memberId: 'mem_other' } })
  await settle()
  assert.equal(reads(), before)
  assert.equal(channel.closed, false)
  channel.onmessage({ data: { type: 'calendar-connected', memberId: 'mem_onb03' } })
  await settle()
  assert.equal(reads(), before + 1)
  assert.equal(channel.closed, true)
})

test('a focus before the connected signal keeps the watcher, so a Paid call problem still shows', async () => {
  const page = makePage({ starter: { availability: { manager: 'calendar', items: {} }, nylas_grant_id: 'g-1', nylas_grant_email: 'me@gmail.example' } })
  let focus = null
  const add = page.win.addEventListener
  page.win.addEventListener = (type, fn) => { if (type === 'focus') focus = fn; return add && add.call(page.win, type, fn) }
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  const channel = page.channels.find((c) => c.name === 'starters-calendar-connect-return')
  focus()
  await settle()
  assert.equal(channel.closed, false)
  page.storage.set('starters-paid-call-keep:mem_onb03', JSON.stringify({ v: 1, at: Date.now() - 1000, intent: { title: 'Growth audit', price_cents: 25000, duration_minutes: 60 } }))
  channel.onmessage({ data: { type: 'calendar-connected', memberId: 'mem_onb03', reason: 'paid-not-restored' } })
  await settle()
  assert.equal(channel.closed, true)
  assert.match(page.error.textContent, /couldn’t turn your paid call back on/)
})

test('a failed-connection signal for this Starter shows the Google error and stops watching', async () => {
  const page = makePage()
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  const channel = page.channels.find((c) => c.name === 'starters-calendar-connect-return')
  channel.onmessage({ data: { type: 'calendar-connect-failed', memberId: 'mem_onb03' } })
  await settle()
  assert.equal(page.error.textContent, 'We couldn’t connect your Google Calendar. Please try again.')
  assert.equal(channel.closed, true)
})

test('a failed-connection signal with reason taken says the Google account belongs to another Starter', async () => {
  const page = makePage()
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  const channel = page.channels.find((c) => c.name === 'starters-calendar-connect-return')
  channel.onmessage({ data: { type: 'calendar-connect-failed', memberId: 'mem_onb03', reason: 'taken' } })
  await settle()
  assert.equal(page.error.textContent, 'This Google account is already connected to another Starter. Use a different Google account.')
  assert.equal(channel.closed, true)
})

test('a failed-connection signal with reason active-calls names the calls on the current calendar', async () => {
  const page = makePage()
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  const channel = page.channels.find((c) => c.name === 'starters-calendar-connect-return')
  channel.onmessage({ data: { type: 'calendar-connect-failed', memberId: 'mem_onb03', reason: 'active-calls' } })
  await settle()
  assert.equal(page.error.textContent, 'You have Requested or Confirmed calls on your current calendar. Decline or cancel them, or wait until they end, then connect Google again.')
  assert.equal(channel.closed, true)
})

const REFUSAL_TEXT = 'Your calendar was not switched because a call setting needs a check. Nothing was changed. Contact support to complete the calendar switch. (ref: provider_terms)'

async function refusedSignal(data) {
  const page = makePage()
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  const channel = page.channels.find((c) => c.name === 'starters-calendar-connect-return')
  channel.onmessage({ data: Object.assign({ type: 'calendar-connect-failed', memberId: 'mem_onb03', reason: 'switch-refused' }, data) })
  await settle()
  return { page, channel }
}

test('a refused switch shows the server text on the first tab, not the general Google error', async () => {
  const { page, channel } = await refusedSignal({ detail: REFUSAL_TEXT })
  assert.equal(page.error.textContent, REFUSAL_TEXT)
  assert.doesNotMatch(page.error.textContent, /didn.t finish|couldn.t connect/)
  assert.equal(channel.closed, true)
})

test('a refused switch without a usable server text shows the refused-switch copy', async () => {
  const fallback = 'Your calendar was not switched. Nothing was changed and your calls are safe. Connect Google again. If it still fails, contact support.'
  for (const detail of [undefined, '', '   ', 42, 'Something else went wrong', 'Nothing was changed. ' + 'x'.repeat(400)]) {
    const { page } = await refusedSignal(detail === undefined ? {} : { detail })
    assert.equal(page.error.textContent, fallback, String(detail).slice(0, 30))
  }
})

test('on the pop-up return the page finishes the connection and does not wire the step', async () => {
  const page = makePage()
  let completed = 0
  page.win.StartersCalendarGoogleConnect = {
    pendingCallback: { code: 'c', state: 'mem_onb03', hasError: false },
    createGoogleConnect: () => ({ returnPending: () => true, completeReturn: () => { completed++ }, start() {} }),
  }
  assert.equal(createController(page.win).mount(), 0)
  assert.equal(completed, 1)
  page.connect.click()
  await settle()
  assert.equal(page.calls.some((c) => c.url === ENSURE), false)
})

// Build Profile step 6 (Jai 2026-11-12): same save, multistep Next button.
function makeBuildPage({ offerIntroCall = true, path = '/build-profile/consult-test', hours, context = 'build-profile', freeDescription } = {}) {
  const page = makePage({ path, hours })
  const error = new Node({ 'data-calls-step-element': 'error' })
  const connect = new Node({ 'data-calls-step-action': 'connect-google', tag: 'button' })
  const rootAttrs = { 'data-calls-step': 'root' }
  if (context !== null) rootAttrs['data-calls-step-context'] = context
  const root = new Node(rootAttrs, [error, connect])
  const backBtn = new Node({ 'data-form': 'back-btn', tag: 'a' })
  const nextBtn = new Node({ 'data-form': 'next-btn', tag: 'a' })
  const step = new Node({ 'data-form': 'step', 'data-index': '6' }, [root, backBtn, nextBtn])
  const formChildren = [step]
  if (freeDescription !== undefined) {
    const field = new Node({ name: 'free-call-description', tag: 'input' })
    field.value = freeDescription
    formChildren.push(field)
  }
  const form = new Node({ 'data-form': 'multistep' }, formChildren)
  const formClicks = []
  // the multistep form's own bubbling listener
  form.addEventListener('click', (e) => formClicks.push(e.target === nextBtn ? 'next' : 'back'))
  const body = new Node({}, [form])
  page.win.document.querySelectorAll = (sel) => body.querySelectorAll(sel)
  page.win.StarterProfileCallsStep.editorFor().offerIntroCall = () => offerIntroCall
  return { ...page, error, connect, nextBtn, backBtn, formClicks }
}

test('boot: the four Build Profile paths; production still needs the staff guard script', () => {
  for (const path of ['/build-profile/consult-test', '/build-profile/full-profile-test', '/build-profile/consult', '/build-profile/full-profile']) {
    assert.equal(bootAllowed(makePage({ path }).win), true, path)
    assert.equal(bootAllowed(makePage({ path, guard: false }).win), false, path)
  }
  assert.equal(bootAllowed(makePage({ path: '/build-profile/select-profile' }).win), false)
})

test('Build Profile Next saves the hours with the Free call switch, then lets the multistep form advance', async () => {
  const page = makeBuildPage({ offerIntroCall: false })
  createController(page.win).mount()
  await settle()
  page.nextBtn.click()
  await settle()
  const ensure = page.calls.find((c) => c.url === ENSURE)
  assert.deepEqual(ensure.body, {
    member_id: 'mem_onb03',
    availability: { items: { general: { days: [1, 2], start: '09:00', end: '12:00', defaultDays: [1, 2] } } },
    in_timezone: 'Asia/Manila',
    offer_intro_call: false,
  })
  assert.deepEqual(page.formClicks, ['next'])
})

test('Build Profile Next with invalid hours saves nothing and does not advance', async () => {
  const page = makeBuildPage({ hours: null })
  createController(page.win).mount()
  await settle()
  page.nextBtn.click()
  await settle()
  assert.equal(page.error.textContent, 'Pick at least one day.')
  assert.equal(page.calls.some((c) => c.url === ENSURE), false)
  assert.deepEqual(page.formClicks, [])
})

test('Build Profile Back is never intercepted', async () => {
  const page = makeBuildPage()
  createController(page.win).mount()
  await settle()
  page.backBtn.click()
  await settle()
  assert.deepEqual(page.formClicks, ['back'])
  assert.equal(page.calls.some((c) => c.url === ENSURE), false)
})

test('Build Profile Connect Google returns to the Build Profile page and keeps the Free call choice', async () => {
  const page = makeBuildPage({ offerIntroCall: false })
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  const oauth = page.calls.find((c) => c.url === OAUTH)
  assert.equal(oauth.body.in_redirect_uri, 'https://www.thestarters.com/build-profile/consult-test')
  assert.equal(JSON.parse(page.tab.requestAtNavigation).offerIntroCall, false)
  assert.equal(page.calls.find((c) => c.url === ENSURE).body.offer_intro_call, false)
})

test('an unmarked root in a Build Profile step is wired: Next saves the hours and the form advances', async () => {
  const page = makeBuildPage({ context: null })
  assert.equal(createController(page.win).mount(), 1)
  await settle()
  page.nextBtn.click()
  await settle()
  assert.equal(page.calls.filter((c) => c.url === ENSURE).length, 1)
  assert.deepEqual(page.formClicks, ['next'])
})

test('a build-profile-marked root in a Build Profile step is wired', () => {
  assert.equal(createController(makeBuildPage().win).mount(), 1)
})

test('edit- and onboarding-marked roots in a Build Profile step are not wired', async () => {
  for (const context of ['edit', 'onboarding']) {
    const page = makeBuildPage({ context })
    assert.equal(createController(page.win).mount(), 0, context)
    page.nextBtn.click()
    await settle()
    assert.equal(page.calls.some((c) => c.url === ENSURE), false, context)
    assert.deepEqual(page.formClicks, ['next'], context)
  }
})

test('an onboarding-marked root on a Build Profile page is not wired', async () => {
  const page = makePage({ path: '/build-profile/consult-test' })
  assert.equal(createController(page.win).mount(), 0)
})

// Edit Profile v2 (JP 2026-11-12): saved items back to editor hours.
const { fromItems } = require('./onboarding-calendar.js')

test('fromItems is the reverse of toItems for every shape the editor writes', () => {
  const hours = {
    days: [1, 3, 5],
    windows: [{ start: '9:00 AM', end: '12:00 PM' }, { start: '1:00 PM', end: '5:30 PM' }, { start: '6:00 PM', end: '7:00 PM' }],
    extras: [{ days: [6], start: '10:00 AM', end: '2:00 PM' }, { days: [0], start: '8:00 AM', end: '9:00 AM' }],
  }
  const back = fromItems(toItems(hours))
  assert.deepEqual(back.rest, {})
  assert.deepEqual(back.hours, {
    days: [1, 3, 5],
    windows: [{ start: '09:00', end: '12:00' }, { start: '13:00', end: '17:30' }, { start: '18:00', end: '19:00' }],
    extras: [{ days: [6], start: '10:00', end: '14:00' }, { days: [0], start: '08:00', end: '09:00' }],
  })
})

test('fromItems orders window-10 after window-2 and keeps dashboard overrides in rest', () => {
  const items = {
    general: { days: [5], start: '09:00', end: '10:00', defaultDays: [1, 5] },
    'window-10': { days: [5], start: '15:00', end: '16:00', defaultDays: [1, 5], kind: 'window' },
    'window-2': { days: [5], start: '11:00', end: '12:00', defaultDays: [1, 5], kind: 'window' },
    'override-1700': { days: [1], start: '13:00', end: '14:00' },
    'override-a': { days: [0], start: '08:00', end: '09:00' },
    'override-onboarding': { days: [6], start: '10:00', end: '11:00' },
  }
  const { hours, rest } = fromItems(items)
  assert.deepEqual(hours.days, [1, 5])
  assert.deepEqual(hours.windows.map((w) => w.start), ['09:00', '11:00', '15:00'])
  assert.deepEqual(hours.extras, [{ days: [6], start: '10:00', end: '11:00' }])
  assert.deepEqual(Object.keys(rest).sort(), ['override-1700', 'override-a'])
})

const to12h = (value) => {
  const [hour, minute] = value.split(':').map(Number)
  return ((hour + 11) % 12 + 1) + ':' + String(minute).padStart(2, '0') + (hour < 12 ? ' AM' : ' PM')
}
const asEditor = (hours) => ({
  ...hours,
  windows: hours.windows.map((w) => ({ start: to12h(w.start), end: to12h(w.end) })),
  extras: hours.extras.map((block) => ({ ...block, start: to12h(block.start), end: to12h(block.end) })),
})
const DASHBOARD = {
  general: { days: [1, 2, 4, 5], start: '09:00', end: '17:00', defaultDays: [1, 2, 3, 4, 5] },
  '3f2a9c1e-uuid': { days: [3], start: '10:00', end: '12:00' },
}

test('a dashboard day override loads as the full weekly hours and round-trips unchanged', () => {
  const { hours, rest } = fromItems(structuredClone(DASHBOARD))
  assert.deepEqual(hours, { days: [1, 2, 3, 4, 5], windows: [{ start: '09:00', end: '17:00' }], extras: [] })
  assert.deepEqual(rest, { '3f2a9c1e-uuid': DASHBOARD['3f2a9c1e-uuid'] })
  assert.deepEqual(toItems(asEditor(hours), rest, hours.days), DASHBOARD)
})

test('changing hours keeps the dashboard override and keeps its day out of general and windows', () => {
  const { hours, rest } = fromItems(structuredClone(DASHBOARD))
  const edited = asEditor(hours)
  edited.days = [1, 2, 3, 4]
  edited.windows = [{ start: '8:00 AM', end: '12:00 PM' }, { start: '1:00 PM', end: '4:00 PM' }]
  assert.deepEqual(toItems(edited, rest, hours.days), {
    '3f2a9c1e-uuid': { days: [3], start: '10:00', end: '12:00' },
    general: { days: [1, 2, 4], start: '08:00', end: '12:00', defaultDays: [1, 2, 3, 4] },
    'window-2': { days: [1, 2, 4], start: '13:00', end: '16:00', defaultDays: [1, 2, 3, 4], kind: 'window' },
  })
})

test('unticking a weekly day drops a dashboard override on only that day, so the day is not bookable', () => {
  const { hours, rest } = fromItems(structuredClone(DASHBOARD))
  const edited = asEditor(hours)
  edited.days = [1, 2, 4, 5]
  const items = toItems(edited, rest, hours.days)
  assert.deepEqual(items, {
    general: { days: [1, 2, 4, 5], start: '09:00', end: '17:00', defaultDays: [1, 2, 4, 5] },
  })
  assert.ok(Object.values(items).every((item) => !item.days.includes(3)))
})

test('an override on Wed and Sat keeps only Wed when Sat is unticked; overrides off the weekly days stay', () => {
  const saved = {
    general: { days: [1, 2, 4, 5], start: '09:00', end: '17:00', defaultDays: [1, 2, 3, 4, 5, 6] },
    'override-1731': { days: [3, 6], start: '10:00', end: '12:00', note: 'kept' },
    'sunday-uuid': { days: [0], start: '11:00', end: '13:00' },
  }
  const { hours, rest } = fromItems(structuredClone(saved))
  assert.deepEqual(toItems(asEditor(hours), rest, hours.days), saved)
  const edited = asEditor(hours)
  edited.days = [1, 2, 3, 4, 5]
  assert.deepEqual(toItems(edited, rest, hours.days), {
    'override-1731': { days: [3], start: '10:00', end: '12:00', note: 'kept' },
    'sunday-uuid': { days: [0], start: '11:00', end: '13:00' },
    general: { days: [1, 2, 4, 5], start: '09:00', end: '17:00', defaultDays: [1, 2, 3, 4, 5] },
  })
})

test('a dashboard same-day window round-trips with its defaultDays', () => {
  const saved = {
    general: { days: [1, 2, 4, 5], start: '09:00', end: '12:00', defaultDays: [1, 2, 3, 4, 5] },
    'window-2': { days: [1, 2, 4, 5], start: '13:00', end: '17:00', defaultDays: [1, 2, 3, 4, 5], kind: 'window' },
    'override-1731': { days: [3], start: '10:00', end: '11:00' },
  }
  const { hours, rest } = fromItems(structuredClone(saved))
  assert.deepEqual(hours.extras, [])
  assert.deepEqual(toItems(asEditor(hours), rest, hours.days), {
    'override-1731': saved['override-1731'],
    general: saved.general,
    'window-2': saved['window-2'],
  })
})

test('toItems without preserved items is unchanged for onboarding and Build Profile', () => {
  const hours = { days: [5, 1], windows: [{ start: '9:00 AM', end: '12:00 PM' }, { start: '1:00 PM', end: '5:00 PM' }], extra: { days: [6], start: '10:00 AM', end: '2:00 PM' } }
  assert.equal(JSON.stringify(toItems(hours)), JSON.stringify({
    general: { days: [1, 5], start: '09:00', end: '12:00', defaultDays: [1, 5] },
    'window-2': { days: [1, 5], start: '13:00', end: '17:00', defaultDays: [1, 5], kind: 'window' },
    'override-onboarding': { days: [6], start: '10:00', end: '14:00' },
  }))
})

test('fromItems with no usable general returns no hours and keeps every item', () => {
  assert.deepEqual(fromItems(null), { hours: null, rest: {} })
  assert.deepEqual(fromItems({}), { hours: null, rest: {} })
  const odd = { general: { days: [], start: '09:00', end: '10:00' }, x: { days: [1] } }
  assert.deepEqual(fromItems(odd), { hours: null, rest: odd })
})

test('controller options: save keeps base items under the editor items and runs beforeSave first', async () => {
  const page = makePage()
  const order = []
  const controller = createController(page.win, {
    baseItems: () => ({ items: { 'override-1700': { days: [1], start: '13:00', end: '14:00' }, general: { stale: true } }, days: [1] }),
    beforeSave: () => order.push('beforeSave'),
  })
  await controller.save({ read: () => { order.push('read'); return { timezone: 'UTC', days: [1], windows: [{ start: '9:00 AM', end: '10:00 AM' }], extra: null } } })
  assert.deepEqual(order, ['beforeSave', 'read'])
  const body = page.calls.find((c) => c.url === ENSURE).body
  assert.deepEqual(body.availability.items, {
    'override-1700': { days: [1], start: '13:00', end: '14:00' },
    general: { days: [], start: '09:00', end: '10:00', defaultDays: [1] },
  })
})

test('controller options: onCalendarStatus hears each calendar read; get sends a bodyless GET', async () => {
  const page = makePage({ starter: { availability: { manager: 'calendar' }, nylas_grant_id: 'g1', nylas_grant_email: 'a@b.c' } })
  const heard = []
  const controller = createController(page.win, { onCalendarStatus: (google) => heard.push(google) })
  assert.equal(await controller.refreshStatus({ setStatus() {} }), true)
  assert.deepEqual(heard, [true])
  assert.equal(typeof controller.get, 'function')
  assert.equal(typeof controller.wireConnect, 'function')
  assert.equal(typeof controller.setupGoogle, 'function')
})

// Kaeser 2026-11-26 ("Connect calendar does nothing"): Google messages went to
// the hours error, far above the Connect button.
function calendarLine(page) {
  return page.calendarCard.querySelector('[data-calls-step-output="calendar-error"]')
}

test('invalid hours block Connect Google with a message next to the button and the hours error, and open no pop-up', async () => {
  const page = makePage({ calendar: true, hours: null })
  let opened = 0
  const open = page.win.open
  page.win.open = (...args) => { opened += 1; return open(...args) }
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  assert.equal(opened, 0)
  assert.equal(page.error.textContent, 'Pick at least one day.')
  const line = calendarLine(page)
  assert.equal(line.textContent, 'Fix your hours above first. Pick at least one day.')
  assert.equal(line.getAttribute('role'), 'alert')
  assert.equal(line.className, 'calls-step_error')
  assert.equal(line.scrolls.length, 1)
  assert.equal(page.calls.some((c) => c.url === ENSURE), false)
})

test('a blocked pop-up and a refused Google account show in the calendar card; a new click clears the old line', async () => {
  const blocked = makePage({ calendar: true, popup: false })
  createController(blocked.win).mount()
  await settle()
  blocked.connect.click()
  await settle()
  assert.equal(calendarLine(blocked).textContent, 'Allow pop-ups for this site, then try again.')
  assert.equal(blocked.error.textContent, '')

  const taken = makePage({ calendar: true })
  createController(taken.win).mount()
  await settle()
  taken.connect.click()
  await settle()
  const channel = taken.channels.find((c) => c.name === 'starters-calendar-connect-return')
  channel.onmessage({ data: { type: 'calendar-connect-failed', memberId: 'mem_onb03', reason: 'taken' } })
  await settle()
  assert.equal(calendarLine(taken).textContent, 'This Google account is already connected to another Starter. Use a different Google account.')
  assert.equal(taken.error.textContent, '')
  taken.connect.click()
  await settle()
  assert.equal(calendarLine(taken).textContent, '')
  assert.equal(taken.calendarCard.querySelectorAll('[data-calls-step-output="calendar-error"]').length, 1, 'the line is reused')
})

// Build Profile hours on reload (Kaeser round 4, BP1, 2026-11-30).
const DRAFT_KEY = 'starters-build-profile-hours:mem_onb03'
const SAVED_ITEMS = { general: { days: [1, 3], start: '10:00', end: '14:00', defaultDays: [1, 3] } }

function fire(node, type) {
  const event = { type, target: node, preventDefault() {}, stopImmediatePropagation() {} }
  const chain = []
  for (let n = node; n; n = n.parent) chain.push(n)
  for (const n of chain.slice().reverse()) for (const l of n.listeners) if (l.type === type && l.capture) l.fn(event)
  for (const n of chain) for (const l of n.listeners) if (l.type === type && !l.capture) l.fn(event)
}

function makeHoursPage({ path = '/build-profile/consult-test', starter, storage, ensureStatus } = {}) {
  const page = makeBuildPage({ path })
  const fetch = page.win.fetch
  page.win.fetch = (url, options) => {
    if (url === STARTER && starter) {
      page.calls.push({ url, body: JSON.parse(options.body) })
      return Promise.resolve(response(200, starter))
    }
    if (url === ENSURE && ensureStatus) {
      page.calls.push({ url, body: JSON.parse(options.body) })
      return Promise.resolve(response(ensureStatus, {}))
    }
    return fetch(url, options)
  }
  if (storage) page.win.localStorage = storage
  const day = new Node({ 'data-day': '5', tag: 'button' })
  const availability = new Node({ 'data-calls-step-element': 'availability' }, [day])
  page.connect.parent.appendChild(availability)
  const editor = page.win.StarterProfileCallsStep.editorFor()
  const loads = []
  let current = { timezone: 'Asia/Manila', days: [1, 2], windows: [{ start: '9:00 AM', end: '12:00 PM' }], extra: null }
  editor.read = () => current
  editor.load = (state) => { loads.push(state); current = { ...current, ...state } }
  editor.validate = () => ''
  return { ...page, day, loads, edit(next) { current = next; fire(day, 'click') } }
}

const EDITED = { timezone: 'Europe/London', days: [5], windows: [{ start: '1:00 PM', end: '3:00 PM' }], extra: null }
const savedStarter = () => ({ timezone: 'America/New_York', availability: { manager: 'platform', items: SAVED_ITEMS } })

test('Build Profile reload fills the editor with the saved hours and marks them saved', async () => {
  const page = makeHoursPage({ starter: savedStarter() })
  createController(page.win).mount()
  await settle()
  assert.equal(page.loads.length, 1)
  assert.deepEqual(page.loads[0].days, [1, 3])
  assert.deepEqual(page.loads[0].windows, [{ start: '10:00', end: '14:00' }])
  assert.equal(page.loads[0].timezone, 'America/New_York')
  assert.ok(page.statuses.some((s) => s.hoursSaved === true))
  assert.equal(page.calls.filter((c) => c.url === STARTER).length, 1, 'one starter read serves status and hours')
})

test('Build Profile with no saved hours keeps the authored defaults', async () => {
  const page = makeHoursPage({ starter: { availability: null } })
  createController(page.win).mount()
  await settle()
  assert.deepEqual(page.loads, [])
  assert.equal(page.statuses.some((s) => s.hoursSaved === true), false)
})

test('an hours edit is kept as a draft and a reload before Continue shows it, not the saved hours', async () => {
  const first = makeHoursPage({ starter: savedStarter() })
  createController(first.win).mount()
  await settle()
  first.edit(EDITED)
  await settle()
  assert.deepEqual(JSON.parse(first.storage.get(DRAFT_KEY)).hours, EDITED)
  assert.equal(first.calls.some((c) => c.url === ENSURE), false, 'a draft is not a save')

  const reload = makeHoursPage({ starter: savedStarter(), storage: first.win.localStorage })
  createController(reload.win).mount()
  await settle()
  assert.deepEqual(reload.loads, [EDITED])
  assert.equal(reload.statuses.some((s) => s.hoursSaved === true), false)
})

test('Continue saves the hours and removes the draft', async () => {
  const page = makeHoursPage({ starter: savedStarter() })
  createController(page.win).mount()
  await settle()
  page.edit(EDITED)
  await settle()
  assert.ok(page.storage.has(DRAFT_KEY))
  page.nextBtn.click()
  await settle()
  assert.equal(page.calls.filter((c) => c.url === ENSURE).length, 1)
  // the fake form logs every other click (the day button) as 'back'
  assert.deepEqual(page.formClicks.filter((c) => c === 'next'), ['next'])
  assert.equal(page.storage.has(DRAFT_KEY), false)
})

test('Connect Google saves the hours and removes the draft', async () => {
  const page = makeHoursPage({ starter: { availability: { manager: 'platform', items: {} } } })
  createController(page.win).mount()
  await settle()
  page.edit(EDITED)
  await settle()
  page.connect.click()
  await settle()
  assert.equal(page.calls.filter((c) => c.url === ENSURE).length, 1)
  assert.equal(page.storage.has(DRAFT_KEY), false)
})

test('a failed Continue keeps the draft', async () => {
  const page = makeHoursPage({ starter: { availability: { manager: 'platform', items: {} } }, ensureStatus: 500 })
  createController(page.win).mount()
  await settle()
  page.edit(EDITED)
  await settle()
  page.nextBtn.click()
  await settle()
  assert.equal(page.formClicks.includes('next'), false)
  assert.ok(page.storage.has(DRAFT_KEY))
})

test('an edit made before the saved hours arrive is not overwritten by the load', async () => {
  const page = makeHoursPage({ starter: savedStarter() })
  createController(page.win).mount()
  page.edit(EDITED)
  await settle()
  assert.deepEqual(page.loads, [])
  assert.deepEqual(JSON.parse(page.storage.get(DRAFT_KEY)).hours, EDITED)
})

function holdStarterRead(page) {
  const fetch = page.win.fetch
  let release
  const gate = new Promise((resolve) => { release = resolve })
  page.win.fetch = (url, options) => (url === STARTER ? gate.then(() => fetch(url, options)) : fetch(url, options))
  return release
}

test('a click that changes nothing before the saved hours arrive still lets them load and keeps no draft', async () => {
  const page = makeHoursPage({ starter: savedStarter() })
  const release = holdStarterRead(page)
  createController(page.win).mount()
  fire(page.day, 'click')
  await settle()
  assert.equal(page.storage.has(DRAFT_KEY), false)
  release()
  await settle()
  assert.equal(page.loads.length, 1)
  assert.deepEqual(page.loads[0].days, [1, 3])
  assert.ok(page.statuses.some((s) => s.hoursSaved === true))
  fire(page.day, 'click')
  await settle()
  assert.equal(page.storage.has(DRAFT_KEY), false, 'a no-op click after the load writes nothing')
})

test('a real edit still inside the draft delay when the saved hours arrive is kept', async () => {
  const page = makeHoursPage({ starter: savedStarter() })
  const setTimeout = page.win.setTimeout
  page.win.setTimeout = (fn, ms) => (ms === 300 ? 1 : setTimeout(fn, ms))
  createController(page.win).mount()
  page.edit(EDITED)
  await settle()
  assert.deepEqual(page.loads, [])
  assert.deepEqual(JSON.parse(page.storage.get(DRAFT_KEY)).hours, EDITED)
})

test('a broken or old draft is ignored and the saved hours load', async () => {
  const old = Date.now() - 31 * 24 * 60 * 60 * 1000
  for (const stored of ['not json', JSON.stringify({ v: 1, at: Date.now(), hours: { days: 'x' } }),
    JSON.stringify({ v: 1, at: old, hours: EDITED })]) {
    const page = makeHoursPage({ starter: savedStarter() })
    page.storage.set(DRAFT_KEY, stored)
    createController(page.win).mount()
    await settle()
    assert.equal(page.loads.length, 1, stored.slice(0, 20))
    assert.deepEqual(page.loads[0].days, [1, 3])
  }
})

test('a draft belongs to one member: another member on this browser gets their own saved hours', async () => {
  const page = makeHoursPage({ starter: savedStarter() })
  page.storage.set('starters-build-profile-hours:mem_other', JSON.stringify({ v: 1, at: Date.now(), hours: EDITED }))
  createController(page.win).mount()
  await settle()
  assert.deepEqual(page.loads[0].days, [1, 3])
})

test('onboarding v2 does not load hours or keep a Build Profile draft', async () => {
  const page = makePage({ starter: { ...savedStarter(), nylas_grant_id: 'v-1' } })
  const loads = []
  page.win.StarterProfileCallsStep.editorFor().load = (s) => loads.push(s)
  createController(page.win).mount()
  await settle()
  assert.deepEqual(loads, [])
  assert.equal([...page.storage.keys()].some((k) => k.startsWith('starters-build-profile-hours:')), false)
})

// Jai 2026-12-02: more than one Additional days block.
test('several Additional days blocks save as override-onboarding, override-onboarding-2, ... and load back in order', () => {
  const hours = {
    days: [1, 2],
    windows: [{ start: '9:00 AM', end: '5:00 PM' }],
    extras: [
      { days: [6], start: '10:00 AM', end: '2:00 PM' },
      { days: [0, 3], start: '8:00 AM', end: '9:00 AM' },
      { days: [], start: '9:00 AM', end: '1:00 PM' },
    ],
  }
  const items = toItems(hours)
  assert.deepEqual(Object.keys(items).filter((k) => k.startsWith('override')), ['override-onboarding', 'override-onboarding-2'])
  assert.deepEqual(items['override-onboarding-2'], { days: [0, 3], start: '08:00', end: '09:00' })
  const reordered = { general: items.general, 'override-onboarding-10': { days: [4], start: '07:00', end: '08:00' }, ...items }
  assert.deepEqual(fromItems(reordered).hours.extras.map((block) => block.days), [[6], [0, 3], [4]])
  assert.deepEqual(fromItems(reordered).rest, {})
})

test('a legacy single extra still saves to override-onboarding', () => {
  const items = toItems({ days: [1], windows: [{ start: '9:00 AM', end: '5:00 PM' }], extra: { days: [6], start: '10:00 AM', end: '2:00 PM' } })
  assert.deepEqual(items['override-onboarding'], { days: [6], start: '10:00', end: '14:00' })
})

test('a dashboard override key that only starts with override- stays in rest', () => {
  const { hours, rest } = fromItems({
    general: { days: [1], start: '09:00', end: '17:00', defaultDays: [1] },
    'override-onboarding-x': { days: [2], start: '09:00', end: '10:00' },
    'override-1733000000000-ab12': { days: [3], start: '09:00', end: '10:00' },
  })
  assert.deepEqual(hours.extras, [])
  assert.deepEqual(Object.keys(rest).sort(), ['override-1733000000000-ab12', 'override-onboarding-x'])
})

test('an hours draft with several Additional days blocks reloads as it was', async () => {
  const twoBlocks = { ...EDITED, extras: [{ days: [6], start: '10:00 AM', end: '2:00 PM' }, { days: [0], start: '8:00 AM', end: '9:00 AM' }] }
  const first = makeHoursPage({ starter: savedStarter() })
  createController(first.win).mount()
  await settle()
  first.edit(twoBlocks)
  await settle()
  const reload = makeHoursPage({ starter: savedStarter(), storage: first.win.localStorage })
  createController(reload.win).mount()
  await settle()
  assert.deepEqual(reload.loads, [twoBlocks])
})

test('an older hours draft with a single extra still reloads', async () => {
  const legacy = { ...EDITED, extra: { days: [6], start: '10:00 AM', end: '2:00 PM' } }
  const page = makeHoursPage({ starter: savedStarter() })
  page.storage.set(DRAFT_KEY, JSON.stringify({ v: 1, at: Date.now(), hours: legacy }))
  createController(page.win).mount()
  await settle()
  assert.deepEqual(page.loads, [legacy])
})

test('Build Profile Next sends the Free call description so #12047 can turn the Free call on', async () => {
  const page = makeBuildPage({ offerIntroCall: true, freeDescription: '  Intro to paid social audits  ' })
  createController(page.win).mount()
  await settle()
  page.nextBtn.click()
  await settle()
  const ensure = page.calls.find((c) => c.url === ENSURE)
  assert.equal(ensure.body.offer_intro_call, true)
  assert.equal(ensure.body.free_description, 'Intro to paid social audits')
  assert.deepEqual(page.formClicks, ['next'])
})

test('Build Profile Next omits the description when the Free call is off or the field is empty', async () => {
  for (const [offerIntroCall, freeDescription] of [[false, 'Not offered'], [true, '   '], [true, undefined]]) {
    const page = makeBuildPage({ offerIntroCall, freeDescription })
    createController(page.win).mount()
    await settle()
    page.nextBtn.click()
    await settle()
    const ensure = page.calls.find((c) => c.url === ENSURE)
    assert.equal('free_description' in ensure.body, false, String(offerIntroCall) + ':' + freeDescription)
    assert.equal(ensure.body.offer_intro_call, offerIntroCall)
  }
})

test('Build Profile Connect Google also sends the Free call description with its first save', async () => {
  const page = makeBuildPage({ offerIntroCall: true, freeDescription: 'Quick intro' })
  createController(page.win).mount()
  await settle()
  page.connect.click()
  await settle()
  assert.equal(page.calls.find((c) => c.url === ENSURE).body.free_description, 'Quick intro')
})

// Build Profile Switch calendar + Disconnect (Kaeser 2026-12-03: both buttons
// did nothing; their switch-google / disconnect-google attributes had no script).
const PAID_GET = XANO + '/api:tCpV3oqd/starter/paid-call-settings/get/v3'
const PAID_UPSERT = XANO + '/api:tCpV3oqd/starter/paid-call-settings/upsert/v3'
const DELETE = XANO + '/api:tCpV3oqd/grants/delete/v3'
const GOOGLE_STARTER = { availability: { manager: 'calendar', items: {} }, nylas_grant_id: 'g-google', nylas_grant_email: 'kaeservs@gmail.com' }

function makeCalendarCardPage({ confirm = true, deleteStatus = 200, deleteBody = { connected: false }, ensureFails = 0, starter = GOOGLE_STARTER, hours, freeDescription, paidServices = [], paidFails = false } = {}) {
  const page = makeBuildPage({ hours, freeDescription })
  const switchNative = new Node({ tag: 'button' })
  const disconnectNative = new Node({ tag: 'button' })
  const switchBtn = new Node({ 'data-calls-step-action': 'switch-google', 'data-opp-loading': 'false' }, [switchNative])
  const disconnectBtn = new Node({ 'data-calls-step-action': 'disconnect-google', 'data-opp-loading': 'false' }, [disconnectNative])
  const card = new Node({ 'data-calls-step-element': 'calendar' }, [new Node({ 'data-calls-step-element': 'calendar-connected' }, [switchBtn, disconnectBtn])])
  page.connect.parent.appendChild(card)
  let current = starter
  let ensureLeft = ensureFails
  const confirms = []
  const loading = []
  page.win.confirm = (text) => { confirms.push(text); return confirm }
  const base = page.win.fetch
  page.win.fetch = (url, options) => {
    if (url === STARTER) {
      page.calls.push({ url, body: JSON.parse(options.body) })
      return Promise.resolve(response(200, current))
    }
    if (url === DELETE) {
      page.calls.push({ url, body: JSON.parse(options.body) })
      loading.push(disconnectBtn.getAttribute('data-opp-loading'), String(disconnectNative.disabled))
      if (deleteStatus === 200) paidServices = []
      if (deleteStatus === 200) current = { availability: { manager: 'platform', items: {} }, nylas_grant_id: 'v-2' }
      return Promise.resolve(response(deleteStatus, deleteBody))
    }
    if (url === PAID_GET) {
      page.calls.push({ url })
      return Promise.resolve(response(200, { services: paidServices, readiness: {} }))
    }
    if (url === PAID_UPSERT) {
      const body = JSON.parse(options.body)
      page.calls.push({ url, body })
      if (paidFails) return Promise.resolve(response(500, { message: 'boom' }))
      paidServices = [{ title: body.title, price_cents: body.price_cents, duration: body.duration_minutes, active: true }]
      return Promise.resolve(response(200, {}))
    }
    if (url === ENSURE && ensureLeft > 0) {
      ensureLeft--
      page.calls.push({ url, body: JSON.parse(options.body) })
      return Promise.resolve(response(500, { message: 'boom' }))
    }
    return base(url, options)
  }
  return { ...page, switchBtn, disconnectBtn, disconnectNative, confirms, loading }
}

function calendarError(page) {
  const line = page.connect.parent.querySelector('[data-calls-step-output="calendar-error"]')
  return line ? line.textContent : ''
}

test('Build Profile Switch calendar opens the same Google connect as Connect Google', async () => {
  const page = makeCalendarCardPage()
  createController(page.win).mount()
  await settle()
  page.switchBtn.click()
  await settle()
  const oauth = page.calls.find((c) => c.url === OAUTH)
  assert.equal(oauth.body.in_redirect_uri, 'https://www.thestarters.com/build-profile/consult-test')
  assert.equal(page.tab.url, GOOGLE_URL)
  assert.equal(page.calls.some((c) => c.url === DELETE), false)
})

test('Build Profile Disconnect removes the Google grant, saves the platform calendar with the Free call, then shows Not connected', async () => {
  const page = makeCalendarCardPage({ freeDescription: 'Quick intro' })
  createController(page.win).mount()
  await settle()
  const before = page.calls.length
  page.disconnectBtn.click()
  await settle()
  const after = page.calls.slice(before).filter((c) => !c.url.includes('trade-token'))
  assert.deepEqual(after.map((c) => c.url), [STARTER, PAID_GET, DELETE, ENSURE, STARTER])
  assert.deepEqual(after[2].body, { in_grant_id: 'g-google' })
  assert.equal(after[3].body.offer_intro_call, true)
  assert.equal(after[3].body.free_description, 'Quick intro')
  assert.equal(page.confirms.length, 1)
  assert.deepEqual(page.loading, ['true', 'true'])
  assert.equal(page.disconnectBtn.getAttribute('data-opp-loading'), 'false')
  assert.equal(page.disconnectNative.disabled, false)
  assert.deepEqual(page.statuses.at(-1), { calendar: 'disconnected', email: '' })
  assert.equal(calendarError(page), '')
})

const PAID_CALL = { title: 'Growth audit', price_cents: 25000, duration: 60, active: true }

test('Build Profile Disconnect creates the Paid call again on the platform calendar', async () => {
  const page = makeCalendarCardPage({ paidServices: [PAID_CALL] })
  createController(page.win).mount()
  await settle()
  page.disconnectBtn.click()
  await settle()
  const upserts = page.calls.filter((c) => c.url === PAID_UPSERT)
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0].body.price_cents, 25000)
  assert.ok(page.calls.findIndex((c) => c.url === ENSURE) < page.calls.findIndex((c) => c.url === PAID_UPSERT))
  assert.equal(calendarError(page), '')
})

test('Build Profile Disconnect says so when the Paid call is not put back', async () => {
  for (const options of [{ paidFails: true }, { ensureFails: 2 }]) {
    const page = makeCalendarCardPage({ paidServices: [PAID_CALL], ...options })
    createController(page.win).mount()
    await settle()
    page.disconnectBtn.click()
    await settle()
    assert.match(calendarError(page), /couldn’t turn your paid call back on/)
    assert.equal(/availability/.test(calendarError(page)), Boolean(options.ensureFails))
    assert.equal(page.disconnectBtn.getAttribute('data-opp-loading'), 'false')
  }
})

test('Build Profile Disconnect does nothing when the Starter cancels the confirm', async () => {
  const page = makeCalendarCardPage({ confirm: false })
  createController(page.win).mount()
  await settle()
  const before = page.calls.length
  page.disconnectBtn.click()
  await settle()
  assert.equal(page.calls.slice(before).some((c) => c.url === DELETE || c.url === ENSURE), false)
})

test('Build Profile Disconnect with invalid hours asks to fix them and removes nothing', async () => {
  const page = makeCalendarCardPage({ hours: null })
  createController(page.win).mount()
  await settle()
  page.disconnectBtn.click()
  await settle()
  assert.equal(page.confirms.length, 0)
  assert.equal(page.calls.some((c) => c.url === DELETE), false)
  assert.equal(calendarError(page), 'Fix your hours above first. Pick at least one day.')
})

test('Build Profile Disconnect refused for active calls names the calls and keeps Google', async () => {
  const page = makeCalendarCardPage({ deleteStatus: 400, deleteBody: { message: 'Please resolve pending and upcoming calls first' } })
  createController(page.win).mount()
  await settle()
  page.disconnectBtn.click()
  await settle()
  assert.equal(page.calls.some((c) => c.url === ENSURE), false)
  assert.match(calendarError(page), /Requested or Confirmed calls on this calendar/)
  assert.deepEqual(page.statuses.at(-1), { calendar: 'connected', email: 'kaeservs@gmail.com' })
  assert.equal(page.disconnectBtn.getAttribute('data-opp-loading'), 'false')
})

test('Build Profile Disconnect retries the platform calendar save once after a failure', async () => {
  const page = makeCalendarCardPage({ ensureFails: 1 })
  createController(page.win).mount()
  await settle()
  page.disconnectBtn.click()
  await settle()
  assert.equal(page.calls.filter((c) => c.url === ENSURE).length, 2)
  assert.equal(calendarError(page), '')
  assert.deepEqual(page.statuses.at(-1), { calendar: 'disconnected', email: '' })
})

test('Build Profile Disconnect after the grant is gone but both saves fail says the hours did not save', async () => {
  const page = makeCalendarCardPage({ ensureFails: 2 })
  createController(page.win).mount()
  await settle()
  page.disconnectBtn.click()
  await settle()
  assert.equal(calendarError(page), 'We couldn’t save your availability. Please try again.')
})

test('Build Profile Disconnect on a platform calendar removes nothing and only saves the hours', async () => {
  const page = makeCalendarCardPage({ starter: { availability: { manager: 'platform', items: {} }, nylas_grant_id: 'v-1' } })
  createController(page.win).mount()
  await settle()
  page.disconnectBtn.click()
  await settle()
  assert.equal(page.calls.some((c) => c.url === DELETE), false)
  assert.equal(page.calls.filter((c) => c.url === ENSURE).length, 1)
})

test('a disconnectSelector of null leaves disconnect buttons to the page (Edit Profile)', async () => {
  const page = makeCalendarCardPage()
  createController(page.win, { disconnectSelector: null }).mount()
  await settle()
  const event = page.disconnectBtn.click()
  await settle()
  assert.equal(event.defaultPrevented, false)
  assert.equal(page.confirms.length, 0)
})

// Hours edited while a calendar switch is open. The live hours endpoint refuses
// them, and #12047 answers only "step_failed: update_availability".
const GRANT_DELETE = XANO + '/api:tCpV3oqd/grants/delete/v3'
function makeOpenSwitchPage({ dryRun = [400, 'Complete the calendar switch before disconnecting'], ...options } = {}) {
  const page = makeHoursPage({ starter: { ...savedStarter(), nylas_grant_id: 'v-1' }, ...options })
  const server = { open: true, hoursStatus: null, dryRun }
  const fetch = page.win.fetch
  page.win.fetch = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    if (url === GRANT_DELETE) {
      page.calls.push({ url, body })
      if (server.dryRun === 'lost') return Promise.reject(new Error('network'))
      return Promise.resolve(server.open ? response(server.dryRun[0], { message: server.dryRun[1] }) : response(200, {}))
    }
    if (url === ENSURE && (server.open || server.hoursStatus)) {
      page.calls.push({ url, body })
      return Promise.resolve(response(server.hoursStatus || 500, { message: 'step_failed: update_availability' }))
    }
    return fetch(url, init)
  }
  const signal = (data) => page.channels.filter((c) => c.name === 'starters-calendar-connect-return' && c.onmessage).at(-1).onmessage({ data: { memberId: 'mem_onb03', ...data } })
  const message = () => { const line = page.body.querySelector('[data-calls-step-output="calendar-error"]'); return (line && line.textContent) || page.error.textContent }
  const saves = () => page.calls.filter((c) => c.url === ENSURE)
  const realDeletes = () => page.calls.filter((c) => c.url === GRANT_DELETE && c.body.in_dry_run !== true)
  return { ...page, server, signal, message, saves, realDeletes }
}
async function editAndConnect(page) {
  createController(page.win).mount()
  await settle()
  page.edit(EDITED)
  await settle()
  page.connect.click()
  await settle()
}
const SWITCH_OPEN_TEXT = /Your calls are safe\. Connect the Google account you chose for the switch again/

test('open switch: edited hours do not stop Connect Google, and they are saved after the switch finishes', async () => {
  const page = makeOpenSwitchPage()
  await editAndConnect(page)
  assert.equal(page.tab.url, GOOGLE_URL)
  assert.equal(page.tab.closed, false)
  assert.equal(page.message(), '')
  assert.ok(page.storage.has(DRAFT_KEY), 'the edit is not saved yet, so its draft stays')
  page.error.textContent = 'We couldn’t save your availability. Please try again.'
  page.server.open = false
  page.signal({ type: 'calendar-connected' })
  await settle()
  assert.equal(page.error.textContent, '', 'the message of the refused save is gone')
  assert.equal(page.saves().length, 2)
  assert.deepEqual(page.saves()[1].body.availability.items.general, { days: [5], start: '13:00', end: '15:00', defaultDays: [5] })
  assert.equal(page.storage.has(DRAFT_KEY), false)
  assert.equal(page.message(), '')
  assert.deepEqual(page.realDeletes(), [])
})

test('open switch: hours that still fail after the switch finishes say so and keep the draft', async () => {
  const page = makeOpenSwitchPage()
  await editAndConnect(page)
  page.server.open = false
  page.server.hoursStatus = 500
  page.signal({ type: 'calendar-connected' })
  await settle()
  assert.equal(page.message(), 'We couldn’t save your availability. Please try again.')
  assert.ok(page.storage.has(DRAFT_KEY))
})

test('open switch: the pop-up ends with the switch still open, the hours stay a draft and the next try finishes', async () => {
  const page = makeOpenSwitchPage()
  await editAndConnect(page)
  page.signal({ type: 'calendar-connect-failed', reason: 'switch-open' })
  await settle()
  assert.match(page.message(), SWITCH_OPEN_TEXT)
  assert.ok(page.storage.has(DRAFT_KEY))
  page.tab.url = null
  page.connect.click()
  await settle()
  assert.equal(page.tab.url, GOOGLE_URL)
  page.server.open = false
  page.signal({ type: 'calendar-connected' })
  await settle()
  assert.equal(page.storage.has(DRAFT_KEY), false)
})

test('open switch: the pop-up closes without an answer, so the page says the switch is open', async () => {
  const page = makeOpenSwitchPage()
  const ticks = []
  page.win.setInterval = (fn) => ticks.push(fn)
  await editAndConnect(page)
  page.tab.closed = true
  ticks.at(-1)()
  await settle()
  assert.match(page.message(), SWITCH_OPEN_TEXT)
  assert.ok(page.storage.has(DRAFT_KEY))
})

for (const outcome of ['saved', 'refused']) {
  test(`open switch: the connected signal and the closed pop-up share one hours save (${outcome})`, async () => {
    const page = makeOpenSwitchPage()
    const ticks = []
    page.win.setInterval = (fn) => ticks.push(fn)
    await editAndConnect(page)
    page.server.open = false
    if (outcome === 'refused') page.server.hoursStatus = 500
    const before = page.saves().length
    // Hold the first save open; the server refuses any save that overlaps it.
    let release = null
    const fetch = page.win.fetch
    page.win.fetch = (url, init) => {
      if (url !== ENSURE) return fetch(url, init)
      const answer = fetch(url, init)
      if (release) return Promise.resolve(response(500, { message: 'step_failed: update_availability' }))
      return new Promise((resolve) => { release = () => resolve(answer) })
    }
    page.signal({ type: 'calendar-connected' })
    page.tab.closed = true
    ticks.at(-1)()
    await settle()
    assert.equal(page.saves().length - before, 1)
    assert.equal(page.message(), '')
    assert.ok(page.storage.has(DRAFT_KEY), 'the draft stays until the save is answered')
    release()
    await settle()
    assert.equal(page.saves().length - before, 1)
    assert.equal(page.message(), outcome === 'saved' ? '' : 'We couldn’t save your availability. Please try again.')
    assert.equal(page.storage.has(DRAFT_KEY), outcome === 'refused')
  })
}

for (const [name, dryRun] of [['clear', [400, 'Resolve pending and upcoming calls first']], ['unclear', [500, 'Internal error']], ['lost', 'lost']]) {
  test(`hours fail and the open-switch check is ${name}: Google does not open, as before`, async () => {
    const page = makeOpenSwitchPage({ dryRun })
    await editAndConnect(page)
    assert.equal(page.tab.url, null)
    assert.equal(page.tab.closed, true)
    assert.equal(page.message(), 'We couldn’t save your availability. Please try again.')
    assert.deepEqual(page.realDeletes(), [])
  })
}

test('open switch: Next with edited hours names the switch and does not advance', async () => {
  const page = makeOpenSwitchPage()
  createController(page.win).mount()
  await settle()
  page.edit(EDITED)
  await settle()
  page.nextBtn.click()
  await settle()
  assert.match(page.error.textContent, SWITCH_OPEN_TEXT)
  assert.equal(page.formClicks.includes('next'), false)
  assert.ok(page.storage.has(DRAFT_KEY))
})

test('no open switch: Connect Google saves the hours once and asks nothing more', async () => {
  const page = makeOpenSwitchPage()
  page.server.open = false
  await editAndConnect(page)
  page.signal({ type: 'calendar-connected' })
  await settle()
  assert.equal(page.saves().length, 1)
  assert.equal(page.calls.some((c) => c.url === GRANT_DELETE), false)
})
