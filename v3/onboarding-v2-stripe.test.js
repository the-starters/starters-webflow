const assert = require('node:assert/strict')
const test = require('node:test')
const { bootAllowed, viewState, isStripeUrl, createController } = require('./onboarding-v2-stripe.js')

const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
const STATUS = XANO + '/api:KZf7nFnk/stripe_connect/status/v3'
const START = XANO + '/api:KZf7nFnk/stripe_connect/start/v3'
const TRADE = XANO + '/api:g1vmSLWh/auth/trade-token/v3?token=ms-token'

function flush() {
  return new Promise((resolve) => setImmediate(resolve))
}
async function settle() {
  for (let i = 0; i < 15; i++) await flush()
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }
}

function makeEnv({ statuses = [{ connected: false, charges_enabled: false }], startResult, startStatus = 200, popup = true, guard = true, marker = false, origin = 'https://www.thestarters.com', path = '/starter-onboarding-v2' } = {}) {
  const calls = []
  const rendered = []
  const listeners = {}
  const docListeners = []
  const startButtons = [{ handlers: [], addEventListener(type, fn) { this.handlers.push(fn) } }]
  const finish = { hidden: true }
  const primaryStart = { hidden: false, closest: () => null }
  const retryStart = { hidden: false, closest: (sel) => (sel === '[data-onboarding-stripe-element="card"]' ? {} : null) }
  const root = {
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v },
    removeAttribute(k) { delete this.attrs[k] },
    querySelector: (sel) => (sel === '[data-onboarding-stripe-action="start"]' ? startButtons[0] : null),
    querySelectorAll: (sel) => (sel === '[data-onboarding-stripe-element="finish"]' ? [finish] : sel === '[data-onboarding-stripe-action="start"]' ? [retryStart, primaryStart] : []),
  }
  const tab = { closed: false, opener: {}, url: null, location: { replace(url) { tab.url = url } }, close() { tab.closed = true } }
  let statusIndex = 0
  const intervals = []
  const channels = []
  const warnings = []
  class FakeChannel {
    constructor(name) { this.name = name; this.closed = false; this.onmessage = null; channels.push(this) }
    close() { this.closed = true }
  }
  const win = {
    location: { origin, pathname: path, hostname: new URL(origin).hostname },
    $memberstackDom: { getMemberCookie: () => Promise.resolve('ms-token') },
    crypto: { randomUUID: () => 'uuid-1' },
    setTimeout: (fn, ms) => (ms === 15000 ? 0 : setImmediate(fn)),
    clearTimeout() {},
    setInterval: (fn) => { intervals.push({ fn, cleared: false }); return intervals.length - 1 },
    clearInterval(id) { if (intervals[id]) intervals[id].cleared = true },
    BroadcastChannel: FakeChannel,
    console: { log() {}, warn: (...args) => warnings.push(args) },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn) },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn) },
    open: () => (popup ? tab : null),
    fetch(url, options) {
      calls.push({ url, options })
      if (url === TRADE) return Promise.resolve(response(200, { authToken: 'xano-token' }))
      if (url === STATUS) {
        const body = statuses[Math.min(statusIndex, statuses.length - 1)]
        statusIndex++
        return Promise.resolve(response(200, body))
      }
      if (url === START) return Promise.resolve(response(startStatus, startResult))
      return Promise.reject(new Error('unexpected ' + url))
    },
    document: {
      querySelector: (sel) => ((guard && sel === 'script[src*="/v3/staff-preview-guard.js"]') || (marker && sel === 'meta[name="starters-calls-release"][content="live"]') ? {} : null),
      querySelectorAll: (sel) => (sel === '[data-onboarding-stripe="root"]' ? [root] : sel === '[data-onboarding-stripe-action="start"]' ? startButtons : []),
      addEventListener: (type, fn, capture) => docListeners.push({ type, fn, capture }),
    },
  }
  let canContinue = false
  const view = {
    render: (r, state) => { rendered.push(state); return true },
    canContinue: () => canContinue,
  }
  return {
    win, view, calls, rendered, listeners, docListeners, root, tab, startButtons, intervals, channels, warnings, finish, primaryStart, retryStart,
    statusReads: () => statusIndex,
    setCanContinue(value) { canContinue = value },
  }
}

test('boot: staging route, or production only with the staff guard script', () => {
  const env = (o) => makeEnv(o).win
  assert.equal(bootAllowed(env({ origin: 'https://the-starters-3-0.webflow.io', guard: false })), true)
  assert.equal(bootAllowed(env({})), true)
  assert.equal(bootAllowed(env({ origin: 'https://thestarters.com' })), true)
  assert.equal(bootAllowed(env({ guard: false })), false)
  assert.equal(bootAllowed(env({ path: '/starter-onboarding' })), false)
  assert.equal(bootAllowed(env({ origin: 'https://www.thestarters.com.example.org' })), false)
  assert.equal(bootAllowed(env({ origin: 'http://www.thestarters.com' })), false)
})

test('status maps to the view states', () => {
  assert.equal(viewState({ connected: false, charges_enabled: false }), 'none')
  assert.equal(viewState({ connected: true, charges_enabled: false, requires_onboarding: true }), 'opened')
  assert.equal(viewState({ connected: true, charges_enabled: false, requires_onboarding: false }), 'pending')
  assert.equal(viewState({ connected: true, charges_enabled: true, requires_onboarding: false }), 'ready')
  assert.equal(viewState(null), null)
  assert.equal(viewState({ charges_enabled: true }), null)
})

test('only https connect.stripe.com URLs are accepted', () => {
  assert.equal(isStripeUrl('https://connect.stripe.com/setup/e/acct_1/abc'), true)
  assert.equal(isStripeUrl('http://connect.stripe.com/x'), false)
  assert.equal(isStripeUrl('https://connect.stripe.com.evil.com/x'), false)
  assert.equal(isStripeUrl('javascript:alert(1)'), false)
})

test('mount reads status with a Bearer token and renders it', async () => {
  const env = makeEnv({ statuses: [{ connected: true, charges_enabled: false, requires_onboarding: false }] })
  await createController(env.win, env.view).mount()
  const status = env.calls.find((c) => c.url === STATUS)
  assert.equal(status.options.method, 'POST')
  assert.equal(status.options.headers.Authorization, 'Bearer xano-token')
  assert.deepEqual(env.rendered, ['pending'])
  assert.ok(env.docListeners.some((l) => l.type === 'submit' && l.capture === true))
})

test('start: sends dashboard return_url, opens Stripe in the reserved tab, re-reads status on return', async () => {
  const env = makeEnv({
    statuses: [{ connected: false, charges_enabled: false }, { connected: true, charges_enabled: true, requires_onboarding: false }],
    startResult: { mode: 'onboarding', url: 'https://connect.stripe.com/setup/e/acct_1/x' },
  })
  const controller = createController(env.win, env.view)
  await controller.mount()
  let prevented = false
  await controller.start({ preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  const start = env.calls.find((c) => c.url === START)
  const body = JSON.parse(start.options.body)
  assert.equal(body.return_url, 'https://www.thestarters.com/starter-dashboard')
  assert.equal(body.callback_url, 'https://www.thestarters.com/stripe-connect-callback')
  assert.match(body.idempotency_key, /^onboarding-v2-start-/)
  assert.equal(env.tab.opener, null)
  assert.equal(env.tab.url, 'https://connect.stripe.com/setup/e/acct_1/x')
  assert.deepEqual(env.rendered, ['none', 'opened'])
  env.listeners.focus.forEach((fn) => fn())
  await settle()
  assert.equal(env.rendered.at(-1), 'ready')
})

test('start: a non-Stripe URL closes the tab and changes nothing', async () => {
  const env = makeEnv({ startResult: { mode: 'onboarding', url: 'https://evil.example/x' } })
  const controller = createController(env.win, env.view)
  await controller.mount()
  assert.equal(await controller.start({ preventDefault() {} }), false)
  assert.equal(env.tab.closed, true)
  assert.equal(env.tab.url, null)
  assert.deepEqual(env.rendered, ['none'])
})

test('start: blocked popup makes no start call', async () => {
  const env = makeEnv({ popup: false })
  const controller = createController(env.win, env.view)
  assert.equal(await controller.start({ preventDefault() {} }), false)
  assert.equal(env.calls.some((c) => c.url === START), false)
})

test('start: already connected closes the tab and refreshes', async () => {
  const env = makeEnv({
    statuses: [{ connected: true, charges_enabled: true, requires_onboarding: false }],
    startResult: { mode: 'connected' },
  })
  const controller = createController(env.win, env.view)
  assert.equal(await controller.start({ preventDefault() {} }), true)
  assert.equal(env.tab.closed, true)
  assert.deepEqual(env.rendered, ['ready'])
})

test('start: server error closes the tab', async () => {
  const env = makeEnv({ startStatus: 500, startResult: { message: 'x' } })
  const controller = createController(env.win, env.view)
  assert.equal(await controller.start({ preventDefault() {} }), false)
  assert.equal(env.tab.closed, true)
})

test('submit gate blocks until the view says the Stripe step can continue', () => {
  const env = makeEnv()
  const controller = createController(env.win, env.view)
  const form = { querySelector: (sel) => (sel === '[data-onboarding-stripe="root"]' ? env.root : null) }
  let prevented = 0
  let stopped = 0
  const event = { target: form, preventDefault() { prevented++ }, stopImmediatePropagation() { stopped++ } }
  controller.gateSubmit(event)
  assert.equal(prevented, 1)
  assert.equal(stopped, 1)
  assert.equal(env.root.attrs['data-onboarding-stripe-required'], 'true')
  env.setCanContinue(true)
  controller.gateSubmit(event)
  assert.equal(prevented, 1)
  const otherForm = { target: { querySelector: () => null }, preventDefault() { prevented++ }, stopImmediatePropagation() {} }
  controller.gateSubmit(otherForm)
  assert.equal(prevented, 1)
})

test('unreadable status leaves the card as authored', async () => {
  const env = makeEnv({ statuses: [{ unexpected: true }] })
  await createController(env.win, env.view).mount()
  assert.deepEqual(env.rendered, [])
})

const NONE = { connected: false, charges_enabled: false }
const OPENED = { connected: true, charges_enabled: false, requires_onboarding: true }
const READY = { connected: true, charges_enabled: true, requires_onboarding: false }
const ONBOARDING = { mode: 'onboarding', url: 'https://connect.stripe.com/setup/e/acct_1/x' }

async function startedEnv(statuses) {
  const env = makeEnv({ statuses, startResult: ONBOARDING })
  const controller = createController(env.win, env.view)
  await controller.mount()
  await controller.start({ preventDefault() {} })
  return { env, controller }
}

test('return watch: focus re-reads once, keeps watching, and a none read keeps opened', async () => {
  const { env } = await startedEnv([NONE, NONE, NONE, READY])
  const before = env.statusReads()
  env.listeners.focus.forEach((fn) => fn())
  await settle()
  assert.equal(env.statusReads(), before + 1)
  assert.deepEqual(env.rendered, ['none', 'opened'])
  assert.equal(env.listeners.focus.length, 1)
  assert.equal(env.channels[0].closed, false)
  assert.equal(env.intervals[0].cleared, false)

  env.channels[0].onmessage({ data: { type: 'connected' } })
  await settle()
  assert.equal(env.rendered.at(-1), 'ready')
  assert.equal(env.channels[0].closed, true)
  assert.equal(env.intervals[0].cleared, true)
  assert.equal(env.listeners.focus.length, 0)
})

test('return watch: non-connected channel messages do not end the watch', async () => {
  const { env } = await startedEnv([NONE])
  env.channels[0].onmessage({ data: { type: 'other' } })
  await settle()
  assert.equal(env.channels[0].closed, false)
  assert.equal(env.intervals[0].cleared, false)
})

test('return watch: tab close ends the watch, then a none read is shown', async () => {
  const { env } = await startedEnv([NONE])
  env.intervals[0].fn()
  assert.equal(env.intervals[0].cleared, false)
  env.tab.closed = true
  env.intervals[0].fn()
  await settle()
  assert.equal(env.intervals[0].cleared, true)
  assert.equal(env.channels[0].closed, true)
  assert.equal(env.rendered.at(-1), 'none')
})

test('return watch: a second start replaces the first watch', async () => {
  const { env, controller } = await startedEnv([NONE])
  await controller.start({ preventDefault() {} })
  assert.equal(env.channels.length, 2)
  assert.equal(env.channels[0].closed, true)
  assert.equal(env.channels[1].closed, false)
  assert.equal(env.listeners.focus.length, 1)
})

test('start error: failures mark every root and always warn', async () => {
  const blocked = makeEnv({ popup: false, origin: 'https://www.thestarters.com' })
  assert.equal(await createController(blocked.win, blocked.view).start({ preventDefault() {} }), false)
  assert.equal(blocked.root.attrs['data-onboarding-stripe-error'], 'start')
  assert.equal(blocked.warnings.length, 1)

  const server = makeEnv({ startStatus: 500, startResult: { message: 'x' } })
  await createController(server.win, server.view).start({ preventDefault() {} })
  assert.equal(server.root.attrs['data-onboarding-stripe-error'], 'start')
  assert.equal(server.warnings.length, 1)

  const bad = makeEnv({ startResult: { mode: 'onboarding', url: 'https://evil.example/x' } })
  await createController(bad.win, bad.view).start({ preventDefault() {} })
  assert.equal(bad.root.attrs['data-onboarding-stripe-error'], 'start')
})

test('start error: cleared by a successful start', async () => {
  const env = makeEnv({ statuses: [NONE], startResult: ONBOARDING })
  const controller = createController(env.win, env.view)
  env.root.attrs['data-onboarding-stripe-error'] = 'start'
  await controller.start({ preventDefault() {} })
  assert.equal('data-onboarding-stripe-error' in env.root.attrs, false)
})

test('start error: cleared by a status read other than none, kept by none', async () => {
  const none = makeEnv({ statuses: [NONE] })
  none.root.attrs['data-onboarding-stripe-error'] = 'start'
  await createController(none.win, none.view).refresh()
  assert.equal(none.root.attrs['data-onboarding-stripe-error'], 'start')

  const opened = makeEnv({ statuses: [OPENED] })
  opened.root.attrs['data-onboarding-stripe-error'] = 'start'
  await createController(opened.win, opened.view).refresh()
  assert.equal('data-onboarding-stripe-error' in opened.root.attrs, false)
})

test('footer: Finish shows and primary start hides once Stripe is started; retry is untouched', async () => {
  const env = makeEnv({
    statuses: [{ connected: false, charges_enabled: false }],
    startResult: { mode: 'onboarding', url: 'https://connect.stripe.com/oauth/v2/authorize?x=1' },
  })
  const controller = createController(env.win, env.view)
  await controller.mount()
  assert.equal(env.finish.hidden, true)
  assert.equal(env.primaryStart.hidden, false)
  await controller.start({ preventDefault() {} })
  assert.equal(env.rendered.at(-1), 'opened')
  assert.equal(env.finish.hidden, false)
  assert.equal(env.primaryStart.hidden, true)
  assert.equal(env.retryStart.hidden, false)
})

test('footer: a ready account on load shows Finish', async () => {
  const env = makeEnv({ statuses: [{ connected: true, charges_enabled: true, requires_onboarding: false }] })
  await createController(env.win, env.view).mount()
  assert.equal(env.finish.hidden, false)
  assert.equal(env.primaryStart.hidden, true)
})

test('footer: tab closed with nothing connected goes back to Connect Stripe', async () => {
  const env = makeEnv({
    statuses: [{ connected: false, charges_enabled: false }],
    startResult: { mode: 'onboarding', url: 'https://connect.stripe.com/oauth/v2/authorize?x=1' },
  })
  const controller = createController(env.win, env.view)
  await controller.mount()
  await controller.start({ preventDefault() {} })
  assert.equal(env.finish.hidden, false)
  env.tab.closed = true
  env.intervals[0].fn()
  await settle()
  assert.equal(env.rendered.at(-1), 'none')
  assert.equal(env.finish.hidden, true)
  assert.equal(env.primaryStart.hidden, false)
})

// Edit Profile v2 (JP 2026-11-12): the Calls tab Stripe card on /starter-edit-profile-test.
const EDIT = '/starter-edit-profile-test'

function withEvents(env) {
  const events = []
  env.win.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init.detail } }
  env.win.document.dispatchEvent = (event) => events.push(event)
  return events
}

test('edit route: boots on staging, and on production only with the staff guard or the release marker (draft and live page)', () => {
  const env = (o) => makeEnv({ path: EDIT, ...o }).win
  assert.equal(bootAllowed(env({ origin: 'https://the-starters-3-0.webflow.io', guard: false })), true)
  assert.equal(bootAllowed(env({})), true)
  assert.equal(bootAllowed(env({ guard: false })), false)
  // Go-live (JP 2026-12-07): the live Edit Profile is an edit route too.
  assert.equal(bootAllowed(env({ path: '/starter-edit-profile' })), true)
  assert.equal(bootAllowed(env({ path: '/starter-edit-profile', guard: false })), false)
  assert.equal(bootAllowed(env({ path: '/starter-edit-profile', guard: false, marker: true })), true)
  assert.equal(bootAllowed(env({ guard: false, marker: true })), true)
})

test('edit route: no submit gate, start keeps the dashboard return_url and uses the edit idempotency prefix', async () => {
  const env = makeEnv({ path: EDIT, startResult: { mode: 'onboarding', url: 'https://connect.stripe.com/setup/e/acct_1/x' } })
  const controller = createController(env.win, env.view)
  await controller.mount()
  assert.equal(env.docListeners.some((l) => l.type === 'submit'), false)
  await controller.start({ preventDefault() {} })
  const body = JSON.parse(env.calls.find((c) => c.url === START).options.body)
  assert.equal(body.return_url, 'https://www.thestarters.com/starter-dashboard')
  assert.match(body.idempotency_key, /^edit-profile-start-/)
})

test('every render announces the state on document for the Calls tab', async () => {
  const env = makeEnv({ path: EDIT, statuses: [{ connected: true, charges_enabled: true, requires_onboarding: false }] })
  const events = withEvents(env)
  await createController(env.win, env.view).mount()
  assert.deepEqual(events.map((e) => [e.type, e.detail.state]), [['starters:stripe-connect-state', 'ready']])
})

test('the announcement is skipped safely where the document cannot dispatch', async () => {
  const env = makeEnv({ statuses: [{ connected: true, charges_enabled: true, requires_onboarding: false }] })
  await createController(env.win, env.view).mount()
  assert.deepEqual(env.rendered, ['ready'])
})

// Build Profile (JP 2026-11-16): Stripe moved from onboarding to the Build Profile Calls step.
const BUILD = '/build-profile/full-profile-test'

function buildEnv(o = {}) {
  const env = makeEnv({ path: BUILD, ...o })
  const statuses = []
  const callsRoot = { name: 'calls-root' }
  const card = { attrs: {}, closest: (sel) => (sel === '[data-calls-step="root"]' ? callsRoot : null),
    setAttribute(k, v) { this.attrs[k] = v }, removeAttribute(k) { delete this.attrs[k] } }
  const button = { handlers: [], addEventListener(type, fn) { this.handlers.push(fn) } }
  env.win.document.querySelectorAll = (sel) => (
    sel === '[data-calls-step="root"] [data-stripe-connect-element="root"]' ? [card]
      : sel === '[data-calls-step="root"] [data-stripe-connect-action="start"]' ? [button] : [])
  env.win.StarterProfileCallsStep = { editorFor: (root) => (root === callsRoot ? { setStatus: (s) => statuses.push(s) } : null) }
  return { env, card, button, statuses }
}

test('build route: boots on the Build Profile test pages on staging, and on production only with the staff guard', () => {
  for (const path of ['/build-profile/full-profile-test', '/build-profile/consult-test']) {
    assert.equal(bootAllowed(makeEnv({ path, origin: 'https://the-starters-3-0.webflow.io', guard: false }).win), true, path)
    assert.equal(bootAllowed(makeEnv({ path }).win), true, path)
    assert.equal(bootAllowed(makeEnv({ path, guard: false }).win), false, path)
  }
  assert.equal(bootAllowed(makeEnv({ path: '/build-profile/select-profile' }).win), false)
})

test('build route: status goes to the Calls step, with none sent as disconnected; no view, footer or submit gate', async () => {
  const none = buildEnv({ statuses: [NONE] })
  await createController(none.env.win, null).mount()
  assert.deepEqual(none.statuses, [{ stripe: 'disconnected' }])
  assert.equal(none.env.docListeners.some((l) => l.type === 'submit'), false)
  assert.equal(none.button.handlers.length, 1)

  const pending = buildEnv({ statuses: [{ connected: true, charges_enabled: false, requires_onboarding: false }] })
  await createController(pending.env.win, null).mount()
  assert.deepEqual(pending.statuses, [{ stripe: 'pending', stripeReason: '' }])
})

test('build route: start opens Stripe in a new tab with the dashboard return_url and the Build Profile prefix', async () => {
  const { env, button, statuses } = buildEnv({ statuses: [NONE, READY], startResult: ONBOARDING })
  await createController(env.win, null).mount()
  let prevented = false
  await button.handlers[0]({ preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  const body = JSON.parse(env.calls.find((c) => c.url === START).options.body)
  assert.equal(body.return_url, 'https://www.thestarters.com/starter-dashboard')
  assert.match(body.idempotency_key, /^build-profile-start-/)
  assert.equal(env.tab.url, ONBOARDING.url)
  assert.deepEqual(statuses.at(-1), { stripe: 'opened', stripeReason: '' })
  env.channels[0].onmessage({ data: { type: 'connected' } })
  await settle()
  assert.deepEqual(statuses.at(-1), { stripe: 'ready', stripeReason: '' })
})

// Kaeser 2026-11-26: a Stripe account already linked to another Starter.
test('build route: an owner_conflict return tells the Calls step the reason, then re-reads status', async () => {
  const { env, button, statuses } = buildEnv({ statuses: [NONE, NONE, NONE, NONE, NONE], startResult: ONBOARDING })
  await createController(env.win, null).mount()
  await button.handlers[0]({ preventDefault() {} })
  assert.ok(statuses.some((s) => s.stripeReason === '' && !('stripe' in s)), 'a new start clears an old refusal')
  env.channels[0].onmessage({ data: { type: 'owner_conflict', memberId: 'mem_1' } })
  await settle()
  const reasonAt = statuses.findIndex((s) => s.stripeReason === 'account_owner_conflict')
  assert.notEqual(reasonAt, -1)
  assert.deepEqual(statuses[reasonAt], { stripeReason: 'account_owner_conflict' })
  assert.deepEqual(statuses.at(-1), { stripe: 'disconnected' })
  assert.equal(statuses.slice(reasonAt + 1).some((s) => 'stripeReason' in s), false, 'a disconnected re-read keeps the reason')
})

test('build route: other channel messages do not end the watch', async () => {
  const { env, button, statuses } = buildEnv({ statuses: [NONE, READY], startResult: ONBOARDING })
  await createController(env.win, null).mount()
  await button.handlers[0]({ preventDefault() {} })
  const before = statuses.length
  env.channels[0].onmessage({ data: { type: 'something-else' } })
  await settle()
  assert.equal(statuses.length, before)
})

test('build route: a failed start marks the card and leaves the Calls step status unchanged', async () => {
  const { env, card, statuses } = buildEnv({ statuses: [NONE], startStatus: 500, startResult: { message: 'x' } })
  const controller = createController(env.win, null)
  await controller.mount()
  assert.equal(await controller.start({ preventDefault() {} }), false)
  assert.equal(card.attrs['data-onboarding-stripe-error'], 'start')
  assert.deepEqual(statuses, [{ stripe: 'disconnected' }])
})

test('build route: no Calls step script on the page is safe', async () => {
  const { env } = buildEnv({ statuses: [READY] })
  delete env.win.StarterProfileCallsStep
  await createController(env.win, null).mount()
})

// Kaeser 2026-11-18: the Stripe tab ended on the Starter Dashboard. Build
// Profile now leaves a short-lived origin marker that the callback page reads.
function memoryStorage() {
  const items = new Map()
  return {
    items,
    getItem: (k) => (items.has(k) ? items.get(k) : null),
    setItem: (k, v) => items.set(k, String(v)),
    removeItem: (k) => items.delete(k),
  }
}

test('build route: starting Stripe leaves a short-lived Build Profile origin marker for the callback page', async () => {
  const { env } = buildEnv({ statuses: [NONE], startResult: { mode: 'onboarding', url: 'https://connect.stripe.com/setup/e/acct_1/x' } })
  env.win.localStorage = memoryStorage()
  const controller = createController(env.win, null)
  await controller.mount()
  const before = Date.now()
  assert.equal(await controller.start({ preventDefault() {} }), true)
  const marker = JSON.parse(env.win.localStorage.getItem('starters:stripe-connect-origin:v1'))
  assert.equal(marker.path, BUILD)
  assert.ok(marker.exp > before && marker.exp <= Date.now() + 30 * 60 * 1000)
})

test('onboarding route: starting Stripe leaves no origin marker, so the callback keeps its dashboard redirect', async () => {
  const env = makeEnv({ startResult: { mode: 'onboarding', url: 'https://connect.stripe.com/setup/e/acct_1/x' } })
  env.win.localStorage = memoryStorage()
  const controller = createController(env.win, env.view)
  await controller.mount()
  assert.equal(await controller.start({ preventDefault() {} }), true)
  assert.equal(env.win.localStorage.items.size, 0)
})

test('onboarding route: starting Stripe after an abandoned Build Profile start clears the leftover origin marker', async () => {
  const env = makeEnv({ startResult: { mode: 'onboarding', url: 'https://connect.stripe.com/setup/e/acct_1/x' } })
  env.win.localStorage = memoryStorage()
  env.win.localStorage.setItem('starters:stripe-connect-origin:v1', JSON.stringify({ path: BUILD, exp: Date.now() + 60000 }))
  const controller = createController(env.win, env.view)
  await controller.mount()
  assert.equal(await controller.start({ preventDefault() {} }), true)
  assert.equal(env.win.localStorage.getItem('starters:stripe-connect-origin:v1'), null)
})
