const assert = require('node:assert/strict')
const test = require('node:test')
const { bootAllowed, missingFrom, createGate, EDIT_PROFILE_CALLS, EDIT_PROFILE_CALLS_LIVE, MODAL_ID } = require('./starter-setup-gate.js')

const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
const READINESS = XANO + '/api:tCpV3oqd/starter/paid-call-settings/get/v3'

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }
}

function readiness(over = {}) {
  return { readiness: { availability_configured: true, calendar_connected: true, stripe_connect_linked: true, ...over } }
}

// Minimal DOM stand-in: attribute selectors (comma lists allowed), a subtree
// walk, closest(), and click delegation through addEventListener.
class El {
  constructor(attrs = {}, tag = 'DIV', children = []) {
    this.attrs = { ...attrs }; this.tagName = tag; this.hidden = false; this.style = {}; this.children = children; this.parent = null
    this.listeners = {}; this.focused = false; this.scrolled = null; this.scrolls = 0
    for (const c of children) c.parent = this
  }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null }
  setAttribute(n, v) { this.attrs[n] = String(v) }
  matches(sel) {
    return sel.split(',').some((one) => {
      const cls = /^\s*\.([\w-]+)\s*$/.exec(one)
      if (cls) return String(this.attrs.class || '').split(/\s+/).includes(cls[1])
      const m = /^\s*\[([\w-]+)(?:="([^"]*)")?\]\s*$/.exec(one)
      return Boolean(m) && m[1] in this.attrs && (m[2] === undefined || this.attrs[m[1]] === m[2])
    })
  }
  all() { return this.children.flatMap((c) => [c, ...c.all()]) }
  querySelectorAll(sel) { return this.all().filter((c) => c.matches(sel)) }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
  closest(sel) { for (let el = this; el; el = el.parent) if (el.matches(sel)) return el; return null }
  contains(other) { for (let el = other; el; el = el.parent) if (el === this) return true; return false }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn) }
  click() {
    const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    for (let el = this; el; el = el.parent) for (const fn of el.listeners.click || []) fn(event)
    return event
  }
  focus() { this.focused = true }
  scrollIntoView(options) { this.scrolled = options; this.scrolls++ }
  getClientRects() { return this.hidden ? [] : [{}] }
}

function makePage({ staff = true, flag = true, dialog = true, ready = readiness(), readyStatus = 200, modal = true, path = '/starter-dashboard', hash = '', released = false } = {}) {
  const opened = []
  const closed = []
  const calls = []
  const timers = []
  const avail = new El({ 'data-setup-missing': 'availability' })
  const stripe = new El({ 'data-setup-missing': 'stripe' })
  const go = new El({ 'data-setup-action': 'go', href: '#' }, 'A')
  const dlg = new El({ 'data-setup-gate': '', 'data-modal-target': MODAL_ID }, 'DIALOG', [avail, stripe, go])
  const startHidden = new El({ 'data-stripe-connect-action': 'start', 'data-stripe-connect-element': 'incomplete' })
  startHidden.hidden = true
  const startVisible = new El({ 'data-stripe-connect-action': 'start', 'data-stripe-connect-element': 'disconnected' })
  startVisible.tabIndex = 0 // a focusable control (button, link or tabindex 0)
  const stripeCard = new El({ 'data-stripe-connect-element': 'root' }, 'DIV', [startHidden, startVisible])
  const body = new El({}, 'BODY', [stripeCard])
  const windowListeners = {}
  const win = {
    addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn) },
    removeEventListener(type, fn) { windowListeners[type] = (windowListeners[type] || []).filter((f) => f !== fn) },
    location: { origin: 'https://www.thestarters.com', pathname: path, search: '', hash },
    history: { state: null, replaced: [], replaceState(state, title, url) { this.replaced.push(url); win.location.hash = '' } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout() {},
    setInterval(fn) {
      const id = { live: true }
      const loop = () => { if (id.live) { fn(); setImmediate(loop) } }
      setImmediate(loop)
      return id
    },
    clearInterval(id) { if (id) id.live = false },
    console: { warn() {} },
    $memberstackDom: { getMemberCookie: () => Promise.resolve('ms') },
    fetch(url, options) {
      calls.push({ url, options })
      if (url.startsWith(XANO + '/api:g1vmSLWh/auth/trade-token/v3')) return Promise.resolve(response(200, { authToken: 'x-token' }))
      if (url === READINESS) return Promise.resolve(response(readyStatus, ready))
      return Promise.reject(new Error('unexpected ' + url))
    },
    document: {
      querySelector: (sel) => {
        if (sel === 'meta[name="starters-calls-release"][content="live"]') return released ? { content: 'live' } : null
        return sel.startsWith('dialog') ? (dialog ? dlg : null) : body.querySelector(sel)
      },
      querySelectorAll: (sel) => body.querySelectorAll(sel),
    },
    lumos: modal ? { modal: { list: { [MODAL_ID]: { close: () => closed.push(MODAL_ID) } }, open: (id) => opened.push(id) } } : undefined,
  }
  if (flag) win.StartersStaffPreview = Promise.resolve(staff)
  // What global-embeds/modal/modal.js fires once a dialog has finished closing.
  const modalClosed = (modalEl) => { for (const fn of [...(windowListeners['modal-close'] || [])]) fn({ detail: { modal: modalEl } }) }
  return { win, body, opened, closed, calls, timers, dlg, avail, stripe, go, stripeCard, startVisible, startHidden, modalClosed, windowListeners }
}

// The dashboard dialog built from the All Modals design: one screen per item.
function withScreens(page) {
  const goCalendar = new El({ 'data-setup-action': 'go-calendar', href: '#' }, 'A')
  const skipA = new El({ 'data-setup-action': 'skip' }, 'BUTTON')
  const goStripe = new El({ 'data-setup-action': 'go-stripe' }, 'BUTTON')
  const skipS = new El({ 'data-setup-action': 'skip' }, 'BUTTON')
  const availability = new El({ 'data-setup-step': 'availability' }, 'DIV', [goCalendar, skipA])
  const stripe = new El({ 'data-setup-step': 'stripe' }, 'DIV', [goStripe, skipS])
  const calendar = new El({ 'data-setup-step': 'calendar' })
  const done = new El({ 'data-setup-step': 'done' })
  const close = new El({ 'data-modal-close': '' }, 'BUTTON')
  page.dlg.children = [close, availability, calendar, stripe, done]
  for (const c of page.dlg.children) c.parent = page.dlg
  return { ...page, screens: { availability, stripe, calendar, done }, goCalendar, skipA, goStripe, skipS }
}

test('boot: only /starter-dashboard on the live and staging hosts', () => {
  assert.equal(bootAllowed(makePage().win), true)
  assert.equal(bootAllowed({ location: { origin: 'https://the-starters-3-0.webflow.io', pathname: '/starter-dashboard/' } }), true)
  assert.equal(bootAllowed(makePage({ path: '/brand-dashboard' }).win), false)
  assert.equal(bootAllowed({ location: { origin: 'https://www.thestarters.com.evil.example', pathname: '/starter-dashboard' } }), false)
})

test('missing items: availability needs hours AND a calendar; Stripe needs a linked account; Google is never required', () => {
  assert.deepEqual(missingFrom(readiness()), [])
  assert.deepEqual(missingFrom(readiness({ availability_configured: false })), ['availability'])
  assert.deepEqual(missingFrom(readiness({ calendar_connected: false })), ['availability'])
  assert.deepEqual(missingFrom(readiness({ stripe_connect_linked: false })), ['stripe'])
  assert.deepEqual(missingFrom(readiness({ availability_configured: false, stripe_connect_linked: false })), ['availability', 'stripe'])
  assert.equal(missingFrom({}), null)
})

test('staff missing both: the dialog lists both, the CTA goes to Edit Profile v2 Calls, and the modal opens', async () => {
  const page = makePage({ ready: readiness({ availability_configured: false, stripe_connect_linked: false }) })
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.deepEqual(page.opened, [MODAL_ID])
  assert.equal(page.avail.hidden, false)
  assert.equal(page.stripe.hidden, false)
  assert.equal(page.go.attrs.href, EDIT_PROFILE_CALLS)
  assert.equal(page.calls.find((c) => c.url === READINESS).options.headers.Authorization, 'Bearer x-token')
})

test('staff missing only Stripe: only the Stripe item shows', async () => {
  const page = makePage({ ready: readiness({ stripe_connect_linked: false }) })
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.equal(page.avail.hidden, true)
  assert.equal(page.stripe.hidden, false)
})

test('staff with everything set up: no modal', async () => {
  const page = makePage()
  assert.equal(await createGate(page.win).run(), 'complete')
  assert.deepEqual(page.opened, [])
})

test('non-staff: no status read and no modal (real Starters see nothing)', async () => {
  const page = makePage({ staff: false, ready: readiness({ stripe_connect_linked: false }) })
  assert.equal(await createGate(page.win).run(), 'skipped:not-staff')
  assert.deepEqual(page.calls, [])
  assert.deepEqual(page.opened, [])
})

test('no flag-mode guard on the page: does nothing', async () => {
  const page = makePage({ flag: false, ready: readiness({ stripe_connect_linked: false }) })
  assert.equal(await createGate(page.win).run(), 'skipped:no-staff-flag')
  assert.deepEqual(page.calls, [])
})

test('readiness read fails: fail quiet, no modal', async () => {
  const page = makePage({ readyStatus: 500, ready: {} })
  assert.equal(await createGate(page.win).run(), 'skipped:no-readiness')
  assert.deepEqual(page.opened, [])
})

test('dialog or modal system missing: no modal and no error', async () => {
  assert.equal(await createGate(makePage({ dialog: false }).win).run(), 'skipped:no-dialog')
  const page = makePage({ modal: false, ready: readiness({ stripe_connect_linked: false }) })
  assert.equal(await createGate(page.win).run(), 'skipped:no-modal-system')
})

test('screens: staff missing both sees the availability screen first, and its button goes to Edit Profile v2 Calls', async () => {
  const page = withScreens(makePage({ ready: readiness({ calendar_connected: false, stripe_connect_linked: false }) }))
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.equal(page.screens.availability.hidden, false)
  assert.equal(page.screens.stripe.hidden, true)
  assert.equal(page.screens.calendar.hidden, true)
  assert.equal(page.screens.done.hidden, true)
  assert.equal(page.goCalendar.attrs.href, EDIT_PROFILE_CALLS)
})

test('screens: no Skip on the forced modal (Kaeser 2026-12-01): Skip controls are hidden and a click changes nothing', async () => {
  const page = withScreens(makePage({ ready: readiness({ availability_configured: false, stripe_connect_linked: false }) }))
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.equal(page.skipA.hidden, true)
  assert.equal(page.skipS.hidden, true)
  assert.equal(page.skipA.click().defaultPrevented, true)
  assert.equal(page.screens.availability.hidden, false)
  assert.equal(page.screens.stripe.hidden, true)
  page.skipS.click()
  assert.deepEqual(page.closed, [])
})

test('screens: on the dashboard button component the whole Skip button is hidden, including its visible label (2026-12-02)', async () => {
  const page = makePage({ ready: readiness({ stripe_connect_linked: false }) })
  // Live dashboard markup: [data-button-style] wrapper > clickable layer [data-setup-action=skip] + visible label.
  const clickLayer = new El({ 'data-setup-action': 'skip' }, 'BUTTON')
  const label = new El({}, 'DIV')
  const skipWrap = new El({ 'data-button-style': 'secondary' }, 'DIV', [new El({}, 'DIV', [clickLayer]), label])
  const goLayer = new El({ 'data-setup-action': 'go-stripe' }, 'BUTTON')
  const goWrap = new El({ 'data-button-style': 'primary' }, 'DIV', [goLayer])
  const group = new El({}, 'DIV', [skipWrap, goWrap])
  const stripe = new El({ 'data-setup-step': 'stripe' }, 'DIV', [group])
  page.dlg.children = [stripe]
  stripe.parent = page.dlg
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.equal(skipWrap.hidden, true, 'the visible Skip button wrapper is hidden')
  assert.equal(label.getClientRects().length > 0 && !skipWrap.hidden, false)
  assert.equal(goWrap.hidden, false, 'the Connect Stripe button stays')
  assert.equal(clickLayer.hidden, true)
})

test('screens: only Stripe missing opens on the Stripe screen; with no visible start control its button closes and scrolls to the Stripe card once the modal has closed', async () => {
  const page = withScreens(makePage({ ready: readiness({ stripe_connect_linked: false }) }))
  page.startVisible.hidden = true // card still loading, in review or in error: no visible start control
  await createGate(page.win).run()
  assert.equal(page.screens.availability.hidden, true)
  assert.equal(page.screens.stripe.hidden, false)
  assert.equal(page.goStripe.click().defaultPrevented, true)
  assert.deepEqual(page.closed, [MODAL_ID])
  for (const t of page.timers.filter((t) => t.ms < 1000)) t.fn()
  assert.equal(page.stripeCard.scrolled, null, 'no scroll while the modal still holds the page')
  page.modalClosed(new El())
  assert.equal(page.stripeCard.scrolled, null, 'another dialog closing does not trigger the scroll')
  page.modalClosed(page.dlg)
  assert.deepEqual(page.stripeCard.scrolled, { behavior: 'smooth', block: 'center' })
  assert.equal(page.stripeCard.focused, true)
  for (const t of page.timers) t.fn()
  page.modalClosed(page.dlg)
  assert.equal(page.stripeCard.scrolls, 1, 'never scrolls twice')
})

test('screens: with no visible start control, go-stripe still scrolls after a fallback wait when the modal-close event never fires', async () => {
  const page = withScreens(makePage({ ready: readiness({ stripe_connect_linked: false }) }))
  page.startVisible.hidden = true // card still loading, in review or in error: no visible start control
  await createGate(page.win).run()
  const before = page.timers.length
  page.goStripe.click()
  const queued = page.timers.slice(before)
  assert.equal(queued.length, 1, 'a fallback timer is queued')
  assert.ok(queued[0].ms >= 1000, 'the fallback leaves the 300 ms fade-out plenty of room')
  queued[0].fn()
  assert.equal(page.stripeCard.scrolls, 1)
  assert.equal(page.stripeCard.focused, true)
  page.modalClosed(page.dlg)
  assert.equal(page.stripeCard.scrolls, 1, 'a late modal-close does not scroll again')
})

test('screens: with no visible start control, a modal that closes at once (no fade) still scrolls once', async () => {
  const page = withScreens(makePage({ ready: readiness({ stripe_connect_linked: false }) }))
  page.startVisible.hidden = true // card still loading, in review or in error: no visible start control
  page.win.lumos.modal.list[MODAL_ID].close = () => { page.closed.push(MODAL_ID); page.modalClosed(page.dlg) }
  await createGate(page.win).run()
  page.goStripe.click()
  assert.equal(page.stripeCard.scrolls, 1)
  for (const t of page.timers) t.fn()
  assert.equal(page.stripeCard.scrolls, 1)
})

test('screens: with no visible start control, go-stripe scrolls to the first visible Stripe card, skipping a hidden one', async () => {
  const page = withScreens(makePage({ ready: readiness({ stripe_connect_linked: false }) }))
  page.startVisible.hidden = true // card still loading, in review or in error: no visible start control
  const hiddenStart = new El({ 'data-stripe-connect-action': 'start' })
  const hiddenCard = new El({ 'data-stripe-connect-element': 'root' }, 'DIV', [hiddenStart])
  hiddenCard.hidden = true
  page.body.children.unshift(hiddenCard)
  hiddenCard.parent = page.body
  await createGate(page.win).run()
  page.goStripe.click()
  page.modalClosed(page.dlg)
  assert.equal(hiddenCard.scrolled, null)
  assert.equal(hiddenStart.focused, false)
  assert.deepEqual(page.stripeCard.scrolled, { behavior: 'smooth', block: 'center' })
  assert.equal(page.stripeCard.focused, true)
})

test('screens: go-stripe starts Stripe from the visible start control in the same click and closes (Kaeser 2026-11-18)', async () => {
  const page = withScreens(makePage({ ready: readiness({ stripe_connect_linked: false }) }))
  const started = []
  page.startVisible.addEventListener('click', (event) => started.push(event.target))
  page.startHidden.addEventListener('click', (event) => started.push(event.target))
  await createGate(page.win).run()
  assert.equal(page.goStripe.click().defaultPrevented, true)
  assert.deepEqual(started, [page.startVisible], 'only the visible start control is clicked')
  assert.deepEqual(page.closed, [MODAL_ID])
  page.modalClosed(page.dlg)
  for (const t of page.timers) t.fn()
  assert.equal(page.stripeCard.scrolls, 0, 'no scroll fallback when Stripe was started')
})

test('screens: the Edit Profile link is a real navigation (not prevented) and does not close through the gate', async () => {
  const page = withScreens(makePage({ ready: readiness({ availability_configured: false }) }))
  await createGate(page.win).run()
  assert.equal(page.goCalendar.click().defaultPrevented, false)
  assert.deepEqual(page.closed, [])
})

test('screens: a dashboard without the Stripe card closes cleanly with no error', async () => {
  const page = withScreens(makePage({ ready: readiness({ stripe_connect_linked: false }) }))
  page.body.children = []
  await createGate(page.win).run()
  page.goStripe.click()
  assert.doesNotThrow(() => page.modalClosed(page.dlg))
  assert.doesNotThrow(() => { for (const t of page.timers) t.fn() })
  assert.deepEqual(page.closed, [MODAL_ID])
  assert.deepEqual(page.windowListeners['modal-close'], [])
})

test('screens: when the Stripe start control cannot take focus, the Stripe card is focused instead (script-only tabindex)', async () => {
  const page = withScreens(makePage({ ready: readiness({ stripe_connect_linked: false }) }))
  page.startVisible.hidden = true // card still loading, in review or in error: no visible start control
  page.startVisible.tabIndex = -1 // authored div on the live dashboard
  await createGate(page.win).run()
  page.goStripe.click()
  page.modalClosed(page.dlg)
  assert.equal(page.startVisible.focused, false)
  assert.equal(page.stripeCard.focused, true)
  assert.equal(page.stripeCard.getAttribute('tabindex'), '-1')
})

test('screens: an authored tabindex on the Stripe card is kept', async () => {
  const page = withScreens(makePage({ ready: readiness({ stripe_connect_linked: false }) }))
  page.startVisible.hidden = true // card still loading, in review or in error: no visible start control
  page.startVisible.tabIndex = -1
  page.stripeCard.setAttribute('tabindex', '0')
  await createGate(page.win).run()
  page.goStripe.click()
  page.modalClosed(page.dlg)
  assert.equal(page.stripeCard.focused, true)
  assert.equal(page.stripeCard.getAttribute('tabindex'), '0')
})

test('#stripe (Edit Profile paid link): staff land on the Stripe card, the dialog stays closed and the hash is removed', async () => {
  const page = withScreens(makePage({ hash: '#stripe', ready: readiness({ availability_configured: false, stripe_connect_linked: false }) }))
  const result = await createGate(page.win).run()
  assert.equal(result, 'stripe-link')
  assert.deepEqual(page.opened, [], 'no setup dialog on this visit')
  assert.equal(page.calls.filter((c) => c.url === READINESS).length, 1, 'one readiness read, for the Calendar action item only')
  assert.deepEqual(page.stripeCard.scrolled, { behavior: 'smooth', block: 'center' })
  assert.equal(page.startVisible.focused, true)
  assert.deepEqual(page.win.history.replaced, ['/starter-dashboard'])
})

test('#stripe: waits for the Stripe card to finish loading before it scrolls', async () => {
  const page = makePage({ hash: '#stripe' })
  const loading = new El({ 'data-stripe-connect-element': 'loading' })
  page.stripeCard.children.push(loading)
  loading.parent = page.stripeCard
  const running = createGate(page.win).run()
  await new Promise((r) => setImmediate(r))
  await new Promise((r) => setImmediate(r))
  assert.equal(page.stripeCard.scrolls, 0, 'no scroll while the card is loading')
  loading.hidden = true
  assert.equal(await running, 'stripe-link')
  assert.equal(page.stripeCard.scrolls, 1)
})

test('#stripe for a non-staff visitor does nothing', async () => {
  const page = makePage({ hash: '#stripe', staff: false })
  assert.equal(await createGate(page.win).run(), 'skipped:not-staff')
  assert.equal(page.stripeCard.scrolls, 0)
  assert.deepEqual(page.win.history.replaced, [])
})

test('another hash still opens the setup dialog as usual', async () => {
  const page = withScreens(makePage({ hash: '#calls', ready: readiness({ stripe_connect_linked: false }) }))
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.deepEqual(page.opened, [MODAL_ID])
  assert.equal(page.stripeCard.scrolls, 0)
})

// Go-live (JP 2026-12-07): the release marker on the dashboard opens the gate to
// every Starter who is missing an item, and the CTA goes to the live Edit Profile.
test('release marker: a non-staff Starter missing an item sees the modal, and the CTA goes to the live Edit Profile Calls', async () => {
  const page = withScreens(makePage({ released: true, staff: false, ready: readiness({ availability_configured: false }) }))
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.deepEqual(page.opened, [MODAL_ID])
  assert.equal(page.goCalendar.attrs.href, EDIT_PROFILE_CALLS_LIVE)
  assert.equal(EDIT_PROFILE_CALLS_LIVE, '/starter-edit-profile#calls')
})

test('release marker: works with no staff flag on the page at all', async () => {
  const page = makePage({ released: true, flag: false, ready: readiness({ stripe_connect_linked: false }) })
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.equal(page.go.attrs.href, EDIT_PROFILE_CALLS_LIVE)
})

test('release marker: a Starter with everything set up sees no modal', async () => {
  const page = makePage({ released: true, flag: false })
  assert.equal(await createGate(page.win).run(), 'complete')
  assert.deepEqual(page.opened, [])
})

test('release marker: #stripe lands a non-staff Starter on the Stripe card', async () => {
  const page = makePage({ released: true, flag: false, hash: '#stripe' })
  assert.equal(await createGate(page.win).run(), 'stripe-link')
  assert.equal(page.stripeCard.scrolls, 1)
})

test('no release marker: staff still get the -test Edit Profile link (staff preview unchanged)', async () => {
  const page = makePage({ ready: readiness({ availability_configured: false }) })
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.equal(page.go.attrs.href, EDIT_PROFILE_CALLS)
})

// PostHog events (2026-12-16).
function withEvents(page) {
  const events = []
  page.win.posthog = { capture: (name, properties, options) => events.push({ name, properties, options }) }
  return { ...page, events }
}

const stripeOnly = () => readiness({ stripe_connect_linked: false })

test('events: opened, then clicked with scroll_only false when the click starts Stripe, then one closed', async () => {
  const page = withEvents(withScreens(makePage({ ready: stripeOnly() })))
  await createGate(page.win).run()
  page.goStripe.click()
  page.modalClosed(page.dlg)
  page.modalClosed(page.dlg)
  assert.deepEqual(page.events.map((e) => e.name), ['v3_setup_popup_opened', 'v3_setup_popup_clicked', 'v3_setup_popup_closed'])
  assert.deepEqual(page.events[0].properties, { platform: 'v3', step: 'stripe' })
  assert.deepEqual(page.events[1].properties, { platform: 'v3', step: 'stripe', action: 'go-stripe', scroll_only: false, stripe_card_state: 'start' })
  assert.deepEqual(page.events[2].properties, { platform: 'v3', step: 'stripe', close_reason: 'button' })
})

test('events: a scroll-only click says so and gives the card state', async () => {
  for (const state of ['loading', 'no_start', 'no_card']) {
    const page = withEvents(withScreens(makePage({ ready: stripeOnly() })))
    page.startVisible.hidden = true
    if (state === 'loading') {
      const loading = new El({ 'data-stripe-connect-element': 'loading' })
      loading.parent = page.stripeCard
      page.stripeCard.children.push(loading)
    }
    if (state === 'no_card') page.body.children = []
    await createGate(page.win).run()
    page.goStripe.click()
    assert.deepEqual(page.events[1].properties, { platform: 'v3', step: 'stripe', action: 'go-stripe', scroll_only: true, stripe_card_state: state })
    page.modalClosed(page.dlg)
    assert.equal(page.events.filter((e) => e.name === 'v3_setup_popup_closed').length, 1)
  }
})

test('events: closing without a click is dismissed, and another modal closing is ignored', async () => {
  const page = withEvents(withScreens(makePage({ ready: readiness({ availability_configured: false, stripe_connect_linked: false }) })))
  await createGate(page.win).run()
  page.modalClosed(new El())
  assert.equal(page.events.length, 1)
  page.modalClosed(page.dlg)
  assert.deepEqual(page.events[0].properties, { platform: 'v3', step: 'availability' })
  assert.equal(page.events[1].properties.close_reason, 'dismissed')
})

test('events: the Calls link sends clicked at once and still navigates', async () => {
  const page = withEvents(withScreens(makePage({ ready: readiness({ availability_configured: false }) })))
  await createGate(page.win).run()
  assert.equal(page.goCalendar.click().defaultPrevented, false)
  assert.deepEqual(page.events[1].properties, { platform: 'v3', step: 'availability', action: 'go-calendar' })
  assert.deepEqual(page.events[1].options, { send_instantly: true, transport: 'sendBeacon' })
})

test('events: nothing is sent when the dialog does not open', async () => {
  for (const options of [{ ready: readiness() }, { staff: false, ready: stripeOnly() }, { modal: false, ready: stripeOnly() }]) {
    const page = withEvents(withScreens(makePage(options)))
    await createGate(page.win).run()
    assert.deepEqual(page.events, [])
  }
})

test('events: a PostHog that throws never stops Stripe from starting or the dialog from closing', async () => {
  const page = withScreens(makePage({ ready: stripeOnly() }))
  page.win.posthog = { capture() { throw new Error('blocked') } }
  let started = 0
  page.startVisible.addEventListener('click', () => started++)
  assert.equal(await createGate(page.win).run(), 'opened')
  page.goStripe.click()
  assert.equal(started, 1)
  assert.deepEqual(page.closed, [MODAL_ID])
})

test('events: Connect Stripe sends closed at once, not when the paused fade-out ends, and later clicks send nothing', async () => {
  const page = withEvents(withScreens(makePage({ ready: stripeOnly() })))
  await createGate(page.win).run()
  page.goStripe.click()
  assert.deepEqual(page.events.map((e) => e.name), ['v3_setup_popup_opened', 'v3_setup_popup_clicked', 'v3_setup_popup_closed'])
  page.goStripe.click()
  page.modalClosed(page.dlg)
  assert.equal(page.events.length, 3)
})

test('events: a Calls link opened in a new tab, then Escape, is dismissed', async () => {
  const page = withEvents(withScreens(makePage({ ready: readiness({ availability_configured: false }) })))
  await createGate(page.win).run()
  page.goCalendar.click()
  page.modalClosed(page.dlg)
  assert.equal(page.events[2].properties.close_reason, 'dismissed')
})

test('events: the card state is read before the Stripe start, which can change the card (blocked tab)', async () => {
  const page = withEvents(withScreens(makePage({ ready: stripeOnly() })))
  page.startVisible.addEventListener('click', () => { page.startVisible.hidden = true })
  await createGate(page.win).run()
  page.goStripe.click()
  assert.equal(page.events[1].properties.stripe_card_state, 'start')
  assert.equal(page.events[1].properties.scroll_only, false)
  assert.deepEqual(page.events[2].options, { send_instantly: true, transport: 'sendBeacon' })
})

// Pop-ups take turns (Kaeser 2026-12-24): a pop-up that global-embeds/modal/modal-loader.js added
// to the page, such as Refer & Earn.
function withSitePopup(page, open) {
  const popup = new El({ 'data-popup-loaded': 'friends-invite' }, 'DIALOG')
  popup.open = open
  popup.parent = page.body
  page.body.children.push(popup)
  return { ...page, popup, closePopup() { popup.open = false; page.modalClosed(popup) } }
}

const settled = () => new Promise((resolve) => setImmediate(resolve))

test('take turns: with Refer & Earn open first the setup dialog waits, then opens once after it has closed', async () => {
  const page = withSitePopup(withEvents(withScreens(makePage({ ready: stripeOnly() }))), true)
  const running = createGate(page.win).run()
  await settled()
  page.modalClosed(new El())
  await settled()
  assert.deepEqual(page.opened, [], 'another dialog closing does not end the wait')
  assert.deepEqual(page.events, [], 'nothing is tracked while it waits')
  page.closePopup()
  assert.equal(await running, 'opened')
  assert.deepEqual(page.opened, [MODAL_ID])
  assert.equal(page.screens.stripe.hidden, false)
  page.modalClosed(page.dlg)
  page.modalClosed(page.popup)
  await settled()
  assert.deepEqual(page.opened, [MODAL_ID], 'no second opening')
  assert.deepEqual(page.events.map((e) => e.name), ['v3_setup_popup_opened', 'v3_setup_popup_closed'])
})

test('take turns: when the page changed while the setup dialog waited, it stays closed', async () => {
  const page = withSitePopup(withEvents(withScreens(makePage({ ready: stripeOnly() }))), true)
  const running = createGate(page.win).run()
  await settled()
  page.win.location.pathname = '/starter-edit-profile'
  page.closePopup()
  assert.equal(await running, 'skipped:page-changed')
  assert.deepEqual(page.opened, [])
  assert.deepEqual(page.events, [])
})

test('take turns: with no site pop-up open the setup dialog opens at once, and a later one does not reopen it', async () => {
  assert.equal(await createGate(makePage({ ready: stripeOnly() }).win).run(), 'opened')
  const page = withSitePopup(makePage({ ready: stripeOnly() }), false)
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.deepEqual(page.opened, [MODAL_ID])
  page.modalClosed(page.dlg)
  page.popup.open = true
  page.closePopup()
  await settled()
  assert.deepEqual(page.opened, [MODAL_ID])
})

test('take turns: a Starter with everything set up does not wait for the site pop-up', async () => {
  const page = withSitePopup(makePage(), true)
  assert.equal(await createGate(page.win).run(), 'complete')
  assert.equal(page.windowListeners['modal-close'], undefined)
})

// Kaeser 2026-12-29: "Connect Calendar" stayed in the dashboard action items
// after the calendar and hours were set. The authored item has no marker; its
// button links to Edit Profile > Calls (live page 2026-12-29).
function withCalendarItem(page, { href = EDIT_PROFILE_CALLS_LIVE, marker = false, legacy = true } = {}) {
  const link = new El(marker ? { 'calendar-connection-action': '' } : { href }, 'A')
  const item = new El(legacy ? { class: 'dash-hero_action-item' } : { 'data-action-element': 'item' }, 'DIV', [link])
  const stripeItem = new El({ class: 'dash-hero_action-item' }, 'DIV', [new El({ href: '#Stripe' }, 'A')])
  for (const node of [item, stripeItem]) { node.parent = page.body; page.body.children.push(node) }
  return { ...page, calendarItem: item, stripeItem }
}

test('Calendar action item: hidden once hours and a calendar are set, and the Stripe item is not touched', async () => {
  const page = withCalendarItem(makePage({ released: true, flag: false, ready: readiness({ stripe_connect_linked: false }) }))
  assert.equal(await createGate(page.win).run(), 'opened')
  assert.equal(page.calendarItem.hidden, true)
  assert.equal(page.calendarItem.style.display, 'none')
  assert.equal(page.stripeItem.hidden, false)
  assert.equal(page.stripeItem.style.display, undefined)
})

test('Calendar action item: hidden for a Starter with everything set up (no dialog opens)', async () => {
  const page = withCalendarItem(makePage({ released: true, flag: false }))
  assert.equal(await createGate(page.win).run(), 'complete')
  assert.equal(page.calendarItem.hidden, true)
})

test('Calendar action item: stays while hours or the calendar are missing', async () => {
  for (const over of [{ availability_configured: false }, { calendar_connected: false }]) {
    const page = withCalendarItem(makePage({ released: true, flag: false, ready: readiness(over) }))
    assert.equal(await createGate(page.win).run(), 'opened')
    assert.equal(page.calendarItem.hidden, false, JSON.stringify(over))
    assert.equal(page.calendarItem.style.display, '', JSON.stringify(over))
  }
})

test('Calendar action item: a failed readiness read leaves it as authored', async () => {
  const page = withCalendarItem(makePage({ released: true, flag: false, readyStatus: 500 }))
  assert.equal(await createGate(page.win).run(), 'skipped:no-readiness')
  assert.equal(page.calendarItem.hidden, false)
  assert.equal(page.calendarItem.style.display, undefined)
})

test('Calendar action item: the marker attribute, the item attribute and the staff test link all work', async () => {
  for (const options of [{ marker: true }, { legacy: false }, { href: EDIT_PROFILE_CALLS }]) {
    const page = withCalendarItem(makePage({ released: true, flag: false }), options)
    await createGate(page.win).run()
    assert.equal(page.calendarItem.hidden, true, JSON.stringify(options))
  }
})

test('Calendar action item: also updated on a #stripe visit, where no dialog opens', async () => {
  const page = withCalendarItem(makePage({ released: true, flag: false, hash: '#stripe' }))
  assert.equal(await createGate(page.win).run(), 'stripe-link')
  assert.equal(page.calendarItem.hidden, true)
  assert.deepEqual(page.opened, [])
})

test('Calendar action item: the setup dialog link to Edit Profile is not an action item and stays', async () => {
  const page = withScreens(withCalendarItem(makePage({ released: true, flag: false, ready: readiness({ stripe_connect_linked: false }) })))
  page.goCalendar.attrs.href = EDIT_PROFILE_CALLS_LIVE
  page.body.children.push(page.dlg); page.dlg.parent = page.body
  await createGate(page.win).run()
  assert.equal(page.dlg.hidden, false)
  assert.equal(page.goCalendar.hidden, false)
  assert.equal(page.calendarItem.hidden, true)
})

test('Calendar action item: a non-staff visitor on a page without the release marker changes nothing', async () => {
  const page = withCalendarItem(makePage({ staff: false }))
  assert.equal(await createGate(page.win).run(), 'skipped:not-staff')
  assert.equal(page.calendarItem.hidden, false)
})
