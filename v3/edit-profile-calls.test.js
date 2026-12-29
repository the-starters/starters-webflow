const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')
const { bootAllowed, paidBlocker, paidIntent, createEditCalls } = require('./edit-profile-calls.js')
const calendar = require('./onboarding-calendar.js')
const shared = require('./calendar-google-connect.js')
const { mount: mountEditor } = require('./profile-calls-step.js')

const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
const S = XANO + '/api:tCpV3oqd'
const ENSURE = S + '/onboarding/calendar/ensure-default/v3'
const STARTER = S + '/starter/get_by_memberstack/v3'
const OAUTH = S + '/grants/oauth/v3'
const DELETE = S + '/grants/delete/v3'
const SET_TZ = S + '/starter/set_timezone/v3'
const FREE_GET = S + '/starter/free-call-settings/get/v3'
const FREE_UPSERT = S + '/starter/free-call-settings/upsert/v3'
const FREE_DISABLE = S + '/starter/free-call-settings/disable/v3'
const PAID_GET = S + '/starter/paid-call-settings/get/v3'
const PAID_UPSERT = S + '/starter/paid-call-settings/upsert/v3'
const PAID_DISABLE = S + '/starter/paid-call-settings/disable/v3'
const STRIPE_STATUS = XANO + '/api:KZf7nFnk/stripe_connect/status/v3'
const GOOGLE_URL = 'https://api.us.nylas.com/v3/connect/auth?client_id=c&state=mem_edit1'

function flush() { return new Promise((resolve) => setImmediate(resolve)) }
async function settle() { for (let i = 0; i < 30; i++) await flush() }
function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }
}

// Fake DOM: compound attribute selectors, tag names and comma lists.
function matchesOne(el, selector) {
  const tag = /^([a-z]+)/.exec(selector)
  if (tag && el.tagName !== tag[1].toUpperCase()) return false
  const parts = [...selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)]
  if (!tag && !parts.length) return false
  return parts.every(([, name, expected]) => {
    const actual = el.getAttribute(name)
    return actual !== null && (expected === undefined || actual === expected)
  })
}

class El {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase()
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.parentElement = null
    this.listeners = []
    this.textContent = ''
    this.hidden = false
    this.disabled = false
    this.checked = false
    this.style = {}
    this.value = attrs.value || ''
    children.forEach((child) => this.appendChild(child))
  }
  get dataset() {
    const out = {}
    for (const [name, value] of this.attrs) if (name.startsWith('data-')) out[name.slice(5)] = value
    return out
  }
  get options() { return this.children }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null }
  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  removeAttribute(name) { this.attrs.delete(name) }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child }
  replaceChildren() { this.children = [] }
  remove() { this.parentElement.children = this.parentElement.children.filter((c) => c !== this); this.parentElement = null }
  descendants() { return this.children.flatMap((c) => [c, ...c.descendants()]) }
  matches(selector) { return selector.split(',').some((part) => matchesOne(this, part.trim())) }
  querySelectorAll(selector) { return this.descendants().filter((el) => el.matches(selector)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  contains(other) {
    for (let node = other; node; node = node.parentElement) if (node === this) return true
    return false
  }
  cloneNode() {
    const copy = new El(this.tagName, Object.fromEntries(this.attrs), this.children.map((c) => c.cloneNode()))
    copy.value = this.value
    copy.textContent = this.textContent
    copy.hidden = this.hidden
    return copy
  }
  addEventListener(type, fn, capture) { this.listeners.push({ type, fn, capture: capture === true }) }
  dispatch(type) {
    const event = { type, target: this, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true }, stopImmediatePropagation() { this.stopped = true } }
    const chain = []
    for (let n = this; n; n = n.parentElement) chain.push(n)
    for (const n of chain.slice().reverse()) for (const l of n.listeners) if (l.type === type && l.capture) { l.fn(event); if (event.stopped) return event }
    for (const n of chain) for (const l of n.listeners) if (l.type === type && !l.capture) l.fn(event)
    return event
  }
  click() { return this.disabled ? null : this.dispatch('click') }
}

function freeService(overrides = {}) {
  return { config_id: 11, revision: 3, active: true, duration: 30, price_cents: 0, ...overrides }
}
function paidService(overrides = {}) {
  return { config_id: 22, revision: 5, active: true, duration: 60, price_cents: 15000, currency: 'usd', title: 'Strategy call', ...overrides }
}
const READY = { calendar_connected: true, availability_configured: true, stripe_connect_linked: true, stripe_charges_enabled: true, stripe_readiness_fresh: true }

function makePage(options = {}) {
  const {
    path = '/starter-edit-profile-test',
    origin = 'https://www.thestarters.com',
    guard = true,
    marker = false,
    hash = '',
    tabs = false,
    webflow = null,
    readyState = 'complete',
    starter = {
      timezone: 'Asia/Manila',
      availability: {
        manager: 'platform',
        items: {
          general: { days: [1, 3], start: '09:00', end: '12:00', defaultDays: [1, 2, 3] },
          'window-2': { days: [1, 3], start: '13:00', end: '17:00', defaultDays: [1, 2, 3], kind: 'window' },
          'override-1700': { days: [2], start: '10:00', end: '11:00' },
        },
      },
      nylas_grant_id: '',
    },
    free = { services: [], readiness: { calendar_connected: true, availability_configured: true }, public_description: '' },
    paid = { services: [], readiness: { ...READY } },
    fail = {},
    callback = null,
    save = false,
    confirmAnswer = true,
    calendarModule = calendar,
  } = options
  const server = { starter, free: structuredClone(free), paid: structuredClone(paid), fail }
  const calls = []
  const warnings = []
  const confirms = []
  const timers = new Map()
  let nextTimer = 1
  const docListeners = {}
  const assigned = []
  const el = (tag, attrs, children) => new El(tag, attrs, children)
  const select = (kind, value) => el('select', { 'data-calls-step-input': kind, value })
  const toggle = (id) => el('input', { id, 'data-call-settings-input': 'enabled', value: 'yes' })
  const freeToggle = toggle('free-consulting-calls')
  const description = el('input', { id: 'free-call-description', 'data-call-settings-input': 'description' })
  const paidToggle = toggle('paid-consulting-calls')
  const title = el('input', { id: 'paid-call-description', 'data-call-settings-input': 'title' })
  const price = el('input', { id: 'paid-call-rate', 'data-call-settings-input': 'price' })
  const freeStatus = el('p', { 'data-call-settings-output': 'status' })
  const paidStatus = el('p', { 'data-call-settings-output': 'status' })
  const freeRow = el('div', { 'data-call-settings-service': 'free' }, [freeToggle, el('div', { 'data-call-settings-element': 'panel' }, [description]), freeStatus])
  const paidRow = el('div', { 'data-call-settings-service': 'paid' }, [paidToggle, el('div', { 'data-call-settings-element': 'panel' }, [title, price]), paidStatus])
  const day = (n) => el('button', { 'data-day': String(n), 'aria-pressed': 'false' })
  const days = el('div', { 'data-calls-step-element': 'days' }, [1, 2, 3, 4, 5, 6, 0].map(day))
  const windows = el('div', { 'data-calls-step-element': 'windows' }, [el('div', { 'data-calls-step-element': 'window' }, [
    select('window-start', '9:00 AM'), select('window-end', '6:00 PM'), el('button', { 'data-calls-step-action': 'remove-window' }),
  ])])
  const extra = el('div', { 'data-calls-step-element': 'extra' }, [select('extra-start', ''), select('extra-end', ''), el('button', { 'data-calls-step-action': 'remove-extra' })])
  const error = el('p', { 'data-calls-step-element': 'error' })
  const connect = el('button', { 'data-calls-step-action': 'connect-google' })
  const switchCalendar = el('button', { 'data-calls-step-action': 'switch-calendar' })
  const disconnect = el('button', { 'data-calls-step-action': 'disconnect-calendar' })
  const addWindow = el('button', { 'data-calls-step-action': 'add-window' })
  const addExtra = el('button', { 'data-calls-step-action': 'add-extra' })
  const availability = el('div', { 'data-calls-step-element': 'availability' }, [
    days, el('div', { 'data-calls-step-element': 'extra-days' }), windows, addWindow, addExtra, extra, select('timezone', ''),
    el('span', { 'data-calls-step-output': 'timezone-now' }),
  ])
  const calendarEl = el('div', { 'data-calls-step-element': 'calendar' }, [
    el('span', { 'data-calls-step-output': 'calendar-tag' }), connect,
    el('div', { 'data-calls-step-element': 'calendar-connected' }, [switchCalendar, disconnect]),
  ])
  // Save button (Kaeser 2026-12-03): in the calls root, or below it in the same Webflow tab pane.
  const saveButton = el('button', { 'data-calls-step-action': 'save-calls' })
  const saveStatus = el('p', { 'data-calls-step-output': 'save-status' })
  const root = el('div', { 'data-calls-step': 'root', 'data-calls-step-context': 'edit' },
    [freeRow, paidRow, availability, calendarEl, error, ...(save === 'root' ? [saveButton, saveStatus] : [])])
  // Webflow Tabs: links and panes share data-w-tab; the Calls block sits in its pane.
  const tabLinks = tabs ? ['Personal Details', 'Calls'].map((name) => el('a', { 'data-w-tab': name, 'aria-selected': name === 'Personal Details' ? 'true' : 'false' })) : []
  const tabClicks = []
  const winListeners = {}
  tabLinks.forEach((link) => link.addEventListener('click', () => tabClicks.push(link.getAttribute('data-w-tab'))))
  const body = tabs
    ? el('body', {}, [el('div', {}, tabLinks), el('div', { 'data-w-tab': 'Personal Details' }),
      el('div', { 'data-w-tab': 'Calls' }, [root, ...(save === 'pane' ? [el('form', {}, [saveButton]), saveStatus] : [])])])
    : el('body', {}, [root])
  extra.hidden = true
  const storage = new Map()
  const tab = { closed: false, opener: {}, url: null, location: { replace(u) { tab.url = u } }, close() { tab.closed = true } }

  function route(url, method, payload) {
    if (url.startsWith(XANO + '/api:g1vmSLWh/auth/trade-token/v3')) return response(200, { authToken: 'xano-jwt' })
    const failure = server.fail[url]
    if (failure) return response(failure, { message: server.fail.message || 'nope' })
    if (url === STARTER) return response(200, server.starter)
    if (url === SET_TZ) { server.starter = { ...server.starter, timezone: payload.timezone }; return response(200, { timezone: payload.timezone, configs_updated: 1 }) }
    if (url === ENSURE) {
      server.starter = { ...server.starter, availability: { ...server.starter.availability, items: payload.availability.items } }
      if (!server.starter.timezone && payload.in_timezone) server.starter.timezone = payload.in_timezone
      server.free.readiness = { calendar_connected: true, availability_configured: true }
      return response(200, { steps_done: ['update_availability'] })
    }
    if (url === FREE_GET) return response(200, structuredClone(server.free))
    if (url === PAID_GET) return response(200, structuredClone(server.paid))
    if (url === FREE_UPSERT) {
      const current = server.free.services.find((s) => s.active)
      // Same rule as ep 5674 (2026-12-04): an empty description on a create or
      // on the revision-1 placeholder activation keeps the stored text.
      const placeholder = current && (current.sync_status === null || current.sync_status === '') && current.revision === 1
      const keep = payload.description === '' && (!payload.config_id || placeholder)
      server.free.services = [freeService({ config_id: payload.config_id || 11, revision: (current ? current.revision : 0) + 1 })]
      if (server.fail.freeDescriptionDrift) server.free.public_description = 'other'
      else if (!keep) server.free.public_description = payload.description
      return response(200, { ok: true })
    }
    if (url === FREE_DISABLE) { server.free.services = server.free.services.map((s) => ({ ...s, active: false })); return response(200, { ok: true }) }
    if (url === PAID_UPSERT) {
      server.paid.services = [paidService({ config_id: payload.config_id || 22, title: payload.title, price_cents: payload.price_cents, duration: payload.duration_minutes })]
      return response(200, { ok: true })
    }
    if (url === PAID_DISABLE) { server.paid.services = server.paid.services.map((s) => ({ ...s, active: false })); return response(200, { ok: true }) }
    // ep 1585: Stripe answers, the server stores charges + sync time.
    if (url === STRIPE_STATUS) {
      Object.assign(server.paid.readiness, { stripe_readiness_fresh: true }, server.stripeNow)
      return response(200, { connected: server.paid.readiness.stripe_connect_linked, charges_enabled: server.paid.readiness.stripe_charges_enabled })
    }
    if (url === OAUTH) return response(200, { response: { result: { data: { url: GOOGLE_URL } } } })
    if (url === DELETE) {
      server.starter = { ...server.starter, nylas_grant_id: '', nylas_grant_email: '', availability: { ...server.starter.availability, manager: 'platform' } }
      server.paid.services = server.paid.services.map((s) => ({ ...s, active: false }))
      return response(200, { connected: false })
    }
    throw new Error('unexpected ' + method + ' ' + url)
  }

  const win = {
    location: { origin, pathname: path, hash, assign: (u) => assigned.push(u) },
    Webflow: webflow,
    $memberstackDom: {
      getMemberCookie: () => Promise.resolve('ms'),
      getCurrentMember: () => Promise.resolve({ data: { id: 'mem_edit1' } }),
    },
    crypto: { randomUUID: () => 'uuid-' + calls.length },
    setTimeout(fn, ms) {
      if (ms === 20000) return 0
      const id = nextTimer++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    setInterval() { return 0 },
    clearInterval() {},
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn) },
    removeEventListener() {},
    localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    open: () => tab,
    confirm: (message) => { confirms.push(message); return confirmAnswer },
    console: { warn: (...args) => warnings.push(args.join(' ')) },
    fetch(url, init = {}) {
      const payload = init && init.body ? JSON.parse(init.body) : undefined
      calls.push({ url, method: init.method, body: payload, auth: init.headers && init.headers.Authorization })
      try { return Promise.resolve(route(url, init.method, payload)) } catch (e) { return Promise.reject(e) }
    },
    document: {
      querySelector: (sel) => {
        if (sel === 'script[src*="/v3/staff-preview-guard.js"]') return guard ? {} : null
        if (sel === 'meta[name="starters-calls-release"][content="live"]') return marker ? {} : null
        return body.querySelector(sel)
      },
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn) },
      readyState,
    },
    StartersCalendarGoogleConnect: { ...shared, pendingCallback: callback },
  }
  root.ownerDocument = { defaultView: win, createElement: (tag) => el(tag) }
  const editors = new Map()
  const editorFor = (r) => { if (!editors.has(r)) editors.set(r, mountEditor(r)); return editors.get(r) }
  const controller = createEditCalls(win, { calendar: calendarModule, editorFor })

  async function tick() {
    await settle()
    for (let round = 0; round < 5 && timers.size; round++) {
      const due = [...timers.values()]
      timers.clear()
      due.forEach((t) => t.fn())
      await settle()
    }
  }
  const writes = () => calls.filter((c) => c.method === 'POST' && !c.url.endsWith('/get_by_memberstack/v3'))
  const writesTo = (url) => calls.filter((c) => c.url === url)
  const stripe = (state) => (docListeners['starters:stripe-connect-state'] || []).forEach((fn) => fn({ detail: { state } }))
  return {
    win, server, calls, warnings, root, error, freeToggle, description, paidToggle, title, price, freeRow, paidRow, freeStatus, paidStatus,
    days, windows, addWindow, addExtra, connect, switchCalendar, disconnect, tab, assigned, timers, storage, tabClicks,
    fireLoad: () => (winListeners.load || []).forEach((fn) => fn()),
    fireUnload: () => {
      const event = { returnValue: undefined, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
      ;(winListeners.beforeunload || []).forEach((fn) => fn(event))
      return event
    },
    saveButton, saveStatus, confirms,
    controller, editor: () => editorFor(root), tick, writes, writesTo, stripe,
  }
}

async function ready(options) {
  const page = makePage(options)
  assert.equal(await page.controller.mount(), 'ready', page.warnings.join('\n'))
  return page
}

const pressed = (page) => page.days.querySelectorAll('[data-day][aria-pressed="true"]').map((d) => Number(d.getAttribute('data-day')))

// ---- boot gating ----

test('boot: the Edit Profile draft and live page, on staging, or on production with the staff guard or the release marker', () => {
  const win = (o) => makePage(o).win
  assert.equal(bootAllowed(win({})), true)
  assert.equal(bootAllowed(win({ path: '/starter-edit-profile-test/' })), true)
  assert.equal(bootAllowed(win({ origin: 'https://thestarters.com' })), true)
  assert.equal(bootAllowed(win({ origin: 'https://the-starters-3-0.webflow.io', guard: false })), true)
  assert.equal(bootAllowed(win({ guard: false })), false)
  assert.equal(bootAllowed(win({ origin: 'https://www.thestarters.com.evil.example' })), false)
  assert.equal(bootAllowed(win({ origin: 'http://www.thestarters.com' })), false)
  // Go-live (JP 2026-12-07): the live page boots only with the guard or the release marker.
  assert.equal(bootAllowed(win({ path: '/starter-edit-profile', guard: false })), false)
  assert.equal(bootAllowed(win({ path: '/starter-edit-profile', guard: false, marker: true })), true)
  assert.equal(bootAllowed(win({ path: '/starter-edit-profile-test', guard: false, marker: true })), true)
  assert.equal(bootAllowed(win({ origin: 'https://www.thestarters.com.evil.example', guard: false, marker: true })), false)
  for (const path of ['/starter-edit-profile-x', '/starter-dashboard', '/starter-onboarding-v2', '/build-profile/consult-test', '/']) {
    assert.equal(bootAllowed(win({ path })), false, path)
  }
})

test('browser boot: nothing starts and no request is made on another path', () => {
  const source = fs.readFileSync(require.resolve('./edit-profile-calls.js'), 'utf8')
  for (const pathname of ['/starter-edit-profile-old', '/starter-dashboard']) {
    let fetched = 0
    const window = {
      location: { origin: 'https://the-starters-3-0.webflow.io', pathname },
      document: { readyState: 'complete', querySelector: () => null, addEventListener() {} },
      fetch() { fetched++ },
      StartersOnboardingCalendar: calendar,
      StarterProfileCallsStep: { editorFor() { throw new Error('should not mount') } },
    }
    vm.runInNewContext(source, { window })
    assert.equal(window.__startersEditProfileCallsBooted, undefined, pathname)
    assert.equal(fetched, 0, pathname)
  }
})

test('browser boot: the staging draft boots once and asks for the editor', () => {
  const source = fs.readFileSync(require.resolve('./edit-profile-calls.js'), 'utf8')
  let asked = 0
  const window = {
    location: { origin: 'https://the-starters-3-0.webflow.io', pathname: '/starter-edit-profile-test' },
    document: { readyState: 'complete', querySelector: () => ({}), addEventListener() {} },
    console: { warn() {} },
    StartersOnboardingCalendar: { ...calendar, createController: () => ({ setupGoogle: () => false }) },
    StarterProfileCallsStep: { editorFor() { asked++; return null } },
  }
  vm.runInNewContext(source, { window })
  vm.runInNewContext(source, { window })
  assert.equal(window.__startersEditProfileCallsBooted, true)
  assert.equal(asked, 1)
})

// ---- load ----

test('load fills the editor from the Starter row and both settings readers, with Bearer auth', async () => {
  const page = await ready({
    free: { services: [freeService()], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'Say hi' },
    paid: { services: [paidService()], readiness: { ...READY } },
  })
  const editor = page.editor()
  assert.deepEqual(editor.read(), {
    timezone: 'Asia/Manila',
    days: [1, 2, 3],
    windows: [{ start: '9:00 AM', end: '12:00 PM' }, { start: '1:00 PM', end: '5:00 PM' }],
    extras: [],
  })
  assert.equal(page.freeToggle.checked, true)
  assert.equal(page.description.value, 'Say hi')
  assert.equal(page.paidToggle.checked, true)
  assert.equal(page.title.value, 'Strategy call')
  assert.equal(page.price.value, '150')
  assert.equal(page.root.getAttribute('data-edit-calls-state'), 'ready')
  assert.deepEqual(page.calls.filter((c) => c.method === 'GET').map((c) => c.url).sort(), [FREE_GET, PAID_GET])
  assert.ok(page.calls.filter((c) => !c.url.includes('trade-token')).every((c) => c.auth === 'Bearer xano-jwt'))
  assert.equal(page.writes().length, 0, 'loading writes nothing')
})

test('load shows a Google calendar as connected only for manager calendar with a grant', async () => {
  const page = await ready({ starter: { timezone: 'UTC', availability: { manager: 'calendar', items: {} }, nylas_grant_id: 'g-1', nylas_grant_email: 'a@b.co' } })
  assert.equal(page.root.querySelector('[data-calls-step-output="calendar-tag"]').textContent, 'Connected')
  const other = await ready({ starter: { timezone: 'UTC', availability: { manager: 'platform', items: {} }, nylas_grant_id: 'g-1' } })
  assert.equal(other.root.querySelector('[data-calls-step-output="calendar-tag"]').textContent, 'Not connected')
})

test('a failed load shows the error, wires no connect button and never saves', async () => {
  const page = makePage({ fail: { [FREE_GET]: 500 } })
  assert.equal(await page.controller.mount(), 'load-failed')
  assert.equal(page.root.getAttribute('data-edit-calls-state'), 'error')
  assert.match(page.error.textContent, /couldn’t load/)
  page.days.querySelector('[data-day="5"]').click()
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  page.connect.click()
  await page.tick()
  assert.equal(page.writes().length, 0)
  assert.equal(page.tab.url, null)
})

// ---- hours autosave ----

test('hours autosave: one debounced #12047 save for several quick changes, keeping the unshown override', async () => {
  const page = await ready({ free: { services: [freeService()], readiness: { calendar_connected: true, availability_configured: true }, public_description: '' } })
  page.days.querySelector('[data-day="4"]').click()
  page.days.querySelector('[data-day="5"]').click()
  assert.equal(page.writesTo(ENSURE).length, 0, 'nothing before the debounce')
  await page.tick()
  const saves = page.writesTo(ENSURE)
  assert.equal(saves.length, 1)
  const body = saves[0].body
  assert.equal(body.member_id, 'mem_edit1')
  assert.equal(body.in_timezone, 'Asia/Manila')
  assert.equal(body.offer_intro_call, true)
  assert.deepEqual(body.availability.items.general, { days: [1, 3, 4, 5], start: '09:00', end: '12:00', defaultDays: [1, 2, 3, 4, 5] })
  assert.deepEqual(body.availability.items['window-2'], { days: [1, 3, 4, 5], start: '13:00', end: '17:00', defaultDays: [1, 2, 3, 4, 5], kind: 'window' })
  assert.deepEqual(body.availability.items['override-1700'], { days: [2], start: '10:00', end: '11:00' })
  assert.equal(page.root.getAttribute('data-edit-calls-hours'), 'saved')
})

test('hours autosave: unticking the overridden weekday drops the dashboard override', async () => {
  const page = await ready()
  page.days.querySelector('[data-day="2"]').click()
  await page.tick()
  const items = page.writesTo(ENSURE)[0].body.availability.items
  assert.equal(items['override-1700'], undefined)
  assert.deepEqual(items.general, { days: [1, 3], start: '09:00', end: '12:00', defaultDays: [1, 3] })
  assert.deepEqual(items['window-2'], { days: [1, 3], start: '13:00', end: '17:00', defaultDays: [1, 3], kind: 'window' })
})

test('hours autosave: re-ticking a day whose override was dropped does not send the override again', async () => {
  const page = await ready()
  page.days.querySelector('[data-day="2"]').click()
  await page.tick()
  page.days.querySelector('[data-day="2"]').click()
  await page.tick()
  const saves = page.writesTo(ENSURE)
  assert.equal(saves.length, 2)
  const items = saves[1].body.availability.items
  assert.equal(items['override-1700'], undefined)
  assert.deepEqual(items.general, { days: [1, 2, 3], start: '09:00', end: '12:00', defaultDays: [1, 2, 3] })
})

test('hours autosave: a failed save keeps the loaded overrides for the next save', async () => {
  const page = await ready({ fail: { [ENSURE]: 500 } })
  page.days.querySelector('[data-day="4"]').click()
  await page.tick()
  assert.equal(page.root.getAttribute('data-edit-calls-hours'), 'error')
  delete page.server.fail[ENSURE]
  page.days.querySelector('[data-day="5"]').click()
  await page.tick()
  const saves = page.writesTo(ENSURE)
  assert.deepEqual(saves[saves.length - 1].body.availability.items['override-1700'], { days: [2], start: '10:00', end: '11:00' })
})

test('hours autosave: invalid hours do not save; offer_intro_call follows the Free switch', async () => {
  const page = await ready()
  for (const d of [1, 2, 3]) page.days.querySelector('[data-day="' + d + '"]').click()
  await page.tick()
  assert.deepEqual(pressed(page), [])
  assert.equal(page.writesTo(ENSURE).length, 0)
  page.days.querySelector('[data-day="1"]').click()
  await page.tick()
  assert.equal(page.writesTo(ENSURE).length, 1)
  assert.equal(page.writesTo(ENSURE)[0].body.offer_intro_call, false)
})

test('hours autosave: a timezone change and window actions save; a failure shows the save error', async () => {
  const page = await ready({ fail: { [ENSURE]: 500 } })
  const tz = page.root.querySelector('[data-calls-step-input="timezone"]')
  tz.value = 'UTC'
  tz.dispatch('change')
  page.addWindow.click()
  await page.tick()
  assert.equal(page.writesTo(ENSURE).length, 1)
  assert.equal(page.root.getAttribute('data-edit-calls-hours'), 'error')
  assert.match(page.error.textContent, /couldn’t save your availability/)
})

test('time zone change: a new zone goes to set_timezone/v3 before #12047; the same zone later does not', async () => {
  const page = await ready()
  const tz = page.root.querySelector('[data-calls-step-input="timezone"]')
  tz.value = 'UTC'
  tz.dispatch('change')
  await page.tick()
  const order = page.writes().map((c) => c.url)
  assert.deepEqual(order.slice(0, 2), [SET_TZ, ENSURE])
  assert.deepEqual(page.writesTo(SET_TZ)[0].body, { member_id: 'mem_edit1', timezone: 'UTC' })
  assert.equal(page.server.starter.timezone, 'UTC')
  assert.equal(page.root.getAttribute('data-edit-calls-hours'), 'saved')
  page.addWindow.click()
  await page.tick()
  assert.equal(page.writesTo(SET_TZ).length, 1)
  assert.equal(page.writesTo(ENSURE).length, 2)
})

test('time zone change refused (upcoming calls): the select goes back, the server reason shows, #12047 is not called', async () => {
  const reason = 'You have upcoming calls. You can change your time zone after they end.'
  const page = await ready({ fail: { [SET_TZ]: 400, message: reason } })
  const tz = page.root.querySelector('[data-calls-step-input="timezone"]')
  tz.value = 'UTC'
  tz.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(SET_TZ).length, 1)
  assert.equal(page.writesTo(ENSURE).length, 0)
  assert.equal(tz.value, 'Asia/Manila')
  assert.equal(page.error.textContent, reason)
  assert.equal(page.root.getAttribute('data-edit-calls-hours'), 'error')
  assert.equal(page.server.starter.timezone, 'Asia/Manila')
})

test('time zone change: a server error (not 400) shows the generic time zone message', async () => {
  const page = await ready({ fail: { [SET_TZ]: 500 } })
  const tz = page.root.querySelector('[data-calls-step-input="timezone"]')
  tz.value = 'UTC'
  tz.dispatch('change')
  await page.tick()
  assert.equal(tz.value, 'Asia/Manila')
  assert.match(page.error.textContent, /couldn’t change your time zone/)
})

test('time zone: a Starter with no saved zone never calls set_timezone/v3 (#12047 sets the first zone)', async () => {
  const page = await ready({
    starter: {
      timezone: '',
      availability: { manager: 'platform', items: { general: { days: [1, 3], start: '09:00', end: '12:00', defaultDays: [1, 2, 3] } } },
      nylas_grant_id: '',
    },
  })
  const tz = page.root.querySelector('[data-calls-step-input="timezone"]')
  tz.value = 'UTC'
  tz.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(SET_TZ).length, 0)
  assert.equal(page.writesTo(ENSURE).length, 1)
})

test('time zone: after #12047 sets the first zone, a second change in the same session goes to set_timezone/v3', async () => {
  const page = await ready({
    starter: {
      timezone: '',
      availability: { manager: 'platform', items: { general: { days: [1, 3], start: '09:00', end: '12:00', defaultDays: [1, 2, 3] } } },
      nylas_grant_id: '',
    },
  })
  const tz = page.root.querySelector('[data-calls-step-input="timezone"]')
  tz.value = 'UTC'
  tz.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(SET_TZ).length, 0)
  assert.equal(page.writesTo(ENSURE).length, 1)
  assert.equal(page.server.starter.timezone, 'UTC')
  tz.value = 'Asia/Manila'
  tz.dispatch('change')
  await page.tick()
  const order = page.writes().map((c) => c.url)
  assert.deepEqual(order.slice(-2), [SET_TZ, ENSURE])
  assert.deepEqual(page.writesTo(SET_TZ)[0].body, { member_id: 'mem_edit1', timezone: 'Asia/Manila' })
  assert.equal(page.server.starter.timezone, 'Asia/Manila')
})

test('hours autosave: a change made during a save runs exactly one more save afterwards', async () => {
  const page = await ready()
  page.days.querySelector('[data-day="4"]').click()
  for (const [id, t] of page.timers) { page.timers.delete(id); t.fn() }
  page.days.querySelector('[data-day="5"]').click()
  for (const [id, t] of page.timers) { page.timers.delete(id); t.fn() }
  page.days.querySelector('[data-day="6"]').click()
  for (const [id, t] of page.timers) { page.timers.delete(id); t.fn() }
  await page.tick()
  const saves = page.writesTo(ENSURE)
  assert.equal(saves.length, 2)
  assert.deepEqual(saves[1].body.availability.items.general.defaultDays, [1, 2, 3, 4, 5, 6])
})

// ---- Free call ----

test('Free on: upserts with the description, reads back, and does not write again when unchanged', async () => {
  const page = await ready()
  page.description.value = 'Quick intro'
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  await page.tick()
  const upserts = page.writesTo(FREE_UPSERT)
  assert.equal(upserts.length, 1)
  assert.deepEqual({ ...upserts[0].body, idempotency_key: undefined }, { config_id: null, description: 'Quick intro', expected_revision: 0, idempotency_key: undefined })
  assert.match(upserts[0].body.idempotency_key, /^free-call-upsert:/)
  assert.equal(page.freeRow.getAttribute('data-edit-calls-state'), 'saved')
  page.description.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(FREE_UPSERT).length, 1, 'unchanged service is not written again')
})

test('Free description typing saves once after the pause with the current revision', async () => {
  const page = await ready({ free: { services: [freeService()], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'Old' } })
  page.description.value = 'New'
  page.description.dispatch('input')
  page.description.value = 'New text'
  page.description.dispatch('input')
  await page.tick()
  const upserts = page.writesTo(FREE_UPSERT)
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0].body.description, 'New text')
  assert.equal(upserts[0].body.config_id, 11)
  assert.equal(upserts[0].body.expected_revision, 3)
})

test('Free on with no calendar yet saves the hours first, then upserts', async () => {
  const page = await ready({ free: { services: [], readiness: { calendar_connected: false, availability_configured: false }, public_description: '' } })
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  await page.tick()
  const order = page.writes().map((c) => c.url)
  assert.deepEqual(order, [ENSURE, FREE_UPSERT])
  assert.equal(page.writesTo(ENSURE)[0].body.offer_intro_call, true)
})

test('Free on while the first hours save runs: the row shows saving, not the old "off" text (Kaeser 2026-11-16)', async () => {
  const page = await ready({ free: { services: [], readiness: { calendar_connected: false, availability_configured: false }, public_description: '' } })
  page.freeToggle.checked = false
  page.freeToggle.dispatch('change')
  await page.tick()
  assert.equal(page.freeStatus.textContent, 'Free calls are off.')
  const fetch = page.win.fetch
  let release
  const held = new Promise((resolve) => { release = resolve })
  page.win.fetch = (url, init) => (url === ENSURE ? held.then(() => fetch(url, init)) : fetch(url, init))
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(ENSURE).length, 0, 'the hours save is still in flight')
  assert.equal(page.freeRow.getAttribute('data-edit-calls-state'), 'saving')
  assert.equal(page.freeStatus.textContent, '')
  release()
  await page.tick()
  assert.equal(page.writesTo(FREE_UPSERT).length, 1)
  assert.equal(page.freeStatus.textContent, 'Saved.')
})

test('Free on with invalid hours and no calendar shows the reason and writes nothing', async () => {
  const page = await ready({ free: { services: [], readiness: { calendar_connected: false, availability_configured: false }, public_description: '' } })
  for (const d of [1, 2, 3]) page.days.querySelector('[data-day="' + d + '"]').click()
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  await page.tick()
  assert.equal(page.writes().length, 0)
  assert.equal(page.freeRow.getAttribute('data-edit-calls-state'), 'blocked')
  assert.equal(page.freeStatus.textContent, 'Set your weekly hours first.')
})

test('Free off: disables the active service and checks the readback', async () => {
  const page = await ready({ free: { services: [freeService()], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'x' } })
  page.freeToggle.checked = false
  page.freeToggle.dispatch('change')
  await page.tick()
  const disables = page.writesTo(FREE_DISABLE)
  assert.equal(disables.length, 1)
  assert.equal(disables[0].body.config_id, 11)
  assert.equal(disables[0].body.expected_revision, 3)
  assert.match(disables[0].body.idempotency_key, /^free-call-disable:/)
  assert.equal(page.freeStatus.textContent, 'Free calls are off.')
})

test('Free failures: a server error or a description that does not read back shows the error', async () => {
  const failed = await ready({ fail: { [FREE_UPSERT]: 500 } })
  failed.freeToggle.checked = true
  failed.freeToggle.dispatch('change')
  await failed.tick()
  assert.equal(failed.freeRow.getAttribute('data-edit-calls-state'), 'error')
  assert.match(failed.freeStatus.textContent, /couldn’t save your free call/)

  const drift = await ready({ fail: { freeDescriptionDrift: true } })
  drift.description.value = 'Mine'
  drift.freeToggle.checked = true
  drift.freeToggle.dispatch('change')
  await drift.tick()
  assert.equal(drift.freeRow.getAttribute('data-edit-calls-state'), 'error')
})

test('Free off and on with an empty field keeps the stored description and shows it (kaeser+onb02, 2026-12-03)', async () => {
  const page = await ready({ free: { services: [freeService()], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'test build consult' } })
  page.freeToggle.checked = false
  page.freeToggle.dispatch('change')
  await page.tick()
  page.description.value = ''
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  await page.tick()
  const upserts = page.writesTo(FREE_UPSERT)
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0].body.config_id, null)
  assert.equal(upserts[0].body.description, '')
  assert.equal(page.freeRow.getAttribute('data-edit-calls-state'), 'saved', 'no false error')
  assert.equal(page.description.value, 'test build consult', 'the field shows the kept text')
  page.description.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(FREE_UPSERT).length, 1, 'the next save does not send "" and clear it')
})

test('Free placeholder activation with an empty field keeps the stored description', async () => {
  const placeholder = freeService({ revision: 1, sync_status: null })
  const page = await ready({ free: { services: [placeholder], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'Hello' } })
  page.description.value = ''
  // The placeholder loads with the switch off; the Starter turns it on.
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  await page.tick()
  const upserts = page.writesTo(FREE_UPSERT)
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0].body.expected_revision, 1)
  assert.equal(page.freeRow.getAttribute('data-edit-calls-state'), 'saved')
  assert.equal(page.description.value, 'Hello')
})

test('Free placeholder: the switch loads off, because Brands cannot book it yet', async () => {
  const placeholder = freeService({ revision: 1, sync_status: null })
  const page = await ready({ free: { services: [placeholder], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'Hello' } })
  assert.equal(page.freeToggle.checked, false)
  const synced = await ready({ free: { services: [freeService({ sync_status: 'ready' })], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'Hello' } })
  assert.equal(synced.freeToggle.checked, true)
})

test('Free placeholder: turning the switch on with the same description still saves, which activates it', async () => {
  const placeholder = freeService({ revision: 1, sync_status: null })
  const page = await ready({ free: { services: [placeholder], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'Hello' } })
  page.description.value = 'Hello'
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  await page.tick()
  const upserts = page.writesTo(FREE_UPSERT)
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0].body.config_id, 11)
  assert.equal(upserts[0].body.expected_revision, 1)
  assert.equal(page.freeRow.getAttribute('data-edit-calls-state'), 'saved')
})

test('Free placeholder: with the switch off, a description change writes nothing', async () => {
  const placeholder = freeService({ revision: 1, sync_status: '' })
  const page = await ready({ free: { services: [placeholder], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'Hello' } })
  page.description.value = 'New text'
  page.description.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(FREE_UPSERT).length, 0)
  assert.equal(page.writesTo(FREE_DISABLE).length, 0)
})

test('Free edit of a ready service with an empty field still clears the description', async () => {
  const page = await ready({ free: { services: [freeService({ sync_status: 'ready' })], readiness: { calendar_connected: true, availability_configured: true }, public_description: 'Old' } })
  page.description.value = ''
  page.description.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(FREE_UPSERT).length, 1)
  assert.equal(page.freeRow.getAttribute('data-edit-calls-state'), 'saved')
  assert.equal(page.description.value, '')
})

test('Free description over 140 characters is refused before any write', async () => {
  const page = await ready()
  page.description.value = 'x'.repeat(141)
  page.freeToggle.checked = true
  page.freeToggle.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(FREE_UPSERT).length, 0)
  assert.equal(page.freeRow.getAttribute('data-edit-calls-state'), 'invalid')
})

// ---- Paid call ----

test('Paid on: validates title and price, then upserts 60 minutes and checks the readback', async () => {
  const page = await ready()
  page.title.value = 'Strategy session'
  page.price.value = '200'
  page.paidToggle.checked = true
  page.paidToggle.dispatch('change')
  await page.tick()
  const upserts = page.writesTo(PAID_UPSERT)
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0].body.title, 'Strategy session')
  assert.equal(upserts[0].body.price_cents, 20000)
  assert.equal(upserts[0].body.duration_minutes, 60)
  assert.equal(upserts[0].body.config_id, null)
  assert.match(upserts[0].body.idempotency_key, /^paid-call-upsert:/)
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'saved')
})

test('Paid on with a bad title or price shows the reason and writes nothing', async () => {
  const page = await ready()
  page.title.value = 'ab'
  page.price.value = '200'
  page.paidToggle.checked = true
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(page.paidStatus.textContent, 'Use a title between 3 and 140 characters.')
  page.title.value = 'Good title'
  page.price.value = '12.50'
  page.price.dispatch('change')
  await page.tick()
  assert.equal(page.paidStatus.textContent, 'Use a whole-dollar rate from $1 to $1,000.')
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
})

test('Paid on without Stripe shows the reason, then saves when Stripe reports ready', async () => {
  const page = await ready({ paid: { services: [], readiness: { ...READY, stripe_connect_linked: false, stripe_charges_enabled: false } } })
  page.title.value = 'Strategy session'
  page.price.value = '200'
  page.paidToggle.checked = true
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'blocked')
  assert.equal(page.paidStatus.textContent, 'To turn on paid calls, connect Stripe on your dashboard first. Stripe sends call payments to you. ')
  assertStripeLink(page)
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  page.stripe('opened')
  await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 0, 'an opened Stripe tab is not a reason to retry')
  page.server.paid.readiness = { ...READY }
  page.stripe('ready')
  await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 1)
  assert.equal(page.root.querySelector('[data-calls-step-output="stripe-tag"]'), null)
})

test('Paid on without Stripe shows the Stripe reason before any title or price error (Kaeser 2026-11-16)', async () => {
  const page = await ready({ paid: { services: [], readiness: { ...READY, stripe_connect_linked: false, stripe_charges_enabled: false } } })
  page.title.value = ''
  page.price.value = ''
  page.paidToggle.checked = true
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'blocked')
  assert.equal(page.paidStatus.textContent, 'To turn on paid calls, connect Stripe on your dashboard first. Stripe sends call payments to you. ')
  assertStripeLink(page)
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
})

function stripeLinks(page) {
  return page.paidStatus.children.filter((c) => c.getAttribute('data-call-settings-output') === 'stripe-link')
}

function assertStripeLink(page) {
  const links = stripeLinks(page)
  assert.equal(links.length, 1, 'one link to the dashboard Stripe card')
  assert.equal(links[0].tagName, 'A')
  assert.equal(links[0].getAttribute('href'), '/starter-dashboard#stripe')
  assert.equal(links[0].textContent, 'Go to Stripe setup')
}

test('Paid on with Stripe linked but charges off links to the dashboard Stripe card (JP 2026-11-17)', async () => {
  const page = await ready({ paid: { services: [], readiness: { ...READY, stripe_charges_enabled: false } } })
  page.title.value = 'Strategy session'
  page.price.value = '200'
  page.paidToggle.checked = true
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(page.paidStatus.textContent, 'To turn on paid calls, finish your Stripe setup on your dashboard first. Stripe must be able to accept payments. ')
  assertStripeLink(page)
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
})

test('the Stripe link goes away with the Stripe reason; other reasons have no link', async () => {
  const page = await ready({ paid: { services: [], readiness: { ...READY, stripe_connect_linked: false, stripe_charges_enabled: false } } })
  page.title.value = 'Strategy session'
  page.price.value = '200'
  page.paidToggle.checked = true
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(stripeLinks(page).length, 1)
  page.paidToggle.checked = false
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(page.paidStatus.textContent, 'Paid calls are off.')
  assert.equal(stripeLinks(page).length, 0)
  const calendar = await ready({ paid: { services: [], readiness: { ...READY, calendar_connected: false } } })
  calendar.paidToggle.checked = true
  calendar.paidToggle.dispatch('change')
  await calendar.tick()
  assert.equal(calendar.paidStatus.textContent, 'To turn on paid calls, first connect your calendar and set your availability.')
  assert.equal(stripeLinks(calendar).length, 0)
})

const STALE = { ...READY, stripe_readiness_fresh: false }

async function turnPaidOn(page, title = 'Strategy session', price = '200') {
  page.title.value = title
  page.price.value = price
  page.paidToggle.checked = true
  page.paidToggle.dispatch('change')
  await page.tick()
}

test('first Paid save with a Stripe status older than 24 h reads Stripe again, then saves (Kaeser 2026-12-29)', async () => {
  const page = await ready({ paid: { services: [], readiness: STALE } })
  assert.equal(page.writesTo(STRIPE_STATUS).length, 0, 'opening the page does not read Stripe')
  await turnPaidOn(page)
  assert.equal(page.writesTo(STRIPE_STATUS).length, 1)
  assert.deepEqual(page.writesTo(STRIPE_STATUS)[0].body, {})
  assert.equal(page.writesTo(STRIPE_STATUS)[0].auth, 'Bearer xano-jwt')
  assert.equal(page.writesTo(PAID_UPSERT).length, 1)
  assert.ok(page.calls.findIndex((c) => c.url === STRIPE_STATUS) < page.calls.findIndex((c) => c.url === PAID_UPSERT))
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'saved')
})

test('an old Stripe status that is now ready clears an old "charges off"', async () => {
  const page = await ready({ paid: { services: [], readiness: { ...STALE, stripe_charges_enabled: false } } })
  page.server.stripeNow = { stripe_charges_enabled: true }
  await turnPaidOn(page)
  assert.equal(page.writesTo(PAID_UPSERT).length, 1)
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'saved')
})

test('Stripe not ready after the new read: the Stripe reason shows and nothing is saved', async () => {
  const off = await ready({ paid: { services: [], readiness: STALE } })
  off.server.stripeNow = { stripe_charges_enabled: false }
  await turnPaidOn(off)
  assert.equal(off.writesTo(PAID_UPSERT).length, 0)
  assert.equal(off.paidRow.getAttribute('data-edit-calls-state'), 'blocked')
  assert.match(off.paidStatus.textContent, /finish your Stripe setup/)
  const gone = await ready({ paid: { services: [], readiness: STALE } })
  gone.server.stripeNow = { stripe_connect_linked: false, stripe_charges_enabled: false }
  await turnPaidOn(gone)
  assert.equal(gone.writesTo(PAID_UPSERT).length, 0)
  assert.match(gone.paidStatus.textContent, /connect Stripe on your dashboard/)
})

test('a failed Stripe read keeps the "updating" message and saves nothing; the next try can save', async () => {
  const page = await ready({ paid: { services: [], readiness: STALE }, fail: { [STRIPE_STATUS]: 500 } })
  await turnPaidOn(page)
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'blocked')
  assert.equal(page.paidStatus.textContent, 'Your Stripe status is updating. Try again in a minute.')
  delete page.server.fail[STRIPE_STATUS]
  page.title.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 1)
})

test('Stripe is not read again when the status is fresh, not linked, or the calendar is missing', async () => {
  for (const readiness of [READY, { ...STALE, stripe_connect_linked: false }, { ...STALE, calendar_connected: false }]) {
    const page = await ready({ paid: { services: [], readiness } })
    await turnPaidOn(page)
    assert.equal(page.writesTo(STRIPE_STATUS).length, 0)
  }
})

test('an edit of an active Paid call reads an old Stripe status again first, so the server keeps it public', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: STALE } })
  page.title.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(STRIPE_STATUS).length, 0, 'an unchanged call reads nothing')
  await turnPaidOn(page, 'New title', '250')
  assert.deepEqual(page.writes().map((c) => c.url), [STRIPE_STATUS, PAID_UPSERT])
  assert.equal(page.writesTo(PAID_UPSERT)[0].body.config_id, 22)
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'saved')
})

test('an edit of an active Paid call shows the Stripe reason when the new read says charges are off', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: STALE } })
  page.server.stripeNow = { stripe_charges_enabled: false }
  await turnPaidOn(page, 'New title', '250')
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  assert.match(page.paidStatus.textContent, /finish your Stripe setup/)
})

test('a second edit after the charges-off block still shows the Stripe reason and saves nothing', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: STALE } })
  page.server.stripeNow = { stripe_charges_enabled: false }
  await turnPaidOn(page, 'New title', '250')
  await turnPaidOn(page, 'Newer title', '300')
  assert.equal(page.writesTo(STRIPE_STATUS).length, 1, 'the status is fresh after the first read')
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'blocked')
  assert.match(page.paidStatus.textContent, /finish your Stripe setup/)
})

test('an edit of an active Paid call still saves when the Stripe read fails (as before)', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: STALE }, fail: { [STRIPE_STATUS]: 500 } })
  await turnPaidOn(page, 'New title', '250')
  assert.equal(page.writesTo(PAID_UPSERT).length, 1)
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'saved')
})

test('Paid off disables the active service; an unchanged service is not written again', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: { ...READY } } })
  page.title.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  page.paidToggle.checked = false
  page.paidToggle.dispatch('change')
  await page.tick()
  const disables = page.writesTo(PAID_DISABLE)
  assert.equal(disables.length, 1)
  assert.equal(disables[0].body.config_id, 22)
  assert.equal(disables[0].body.expected_revision, 5)
  assert.equal(page.paidStatus.textContent, 'Paid calls are off.')
})

test('Paid failure: a server error shows the paid error', async () => {
  const page = await ready({ fail: { [PAID_DISABLE]: 409 }, paid: { services: [paidService()], readiness: { ...READY } } })
  page.paidToggle.checked = false
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'error')
})

test('paidBlocker and paidIntent follow the dashboard card rules', () => {
  assert.match(paidBlocker({ readiness: {} }), /connect your calendar/)
  assert.match(paidBlocker({ readiness: { ...READY, stripe_charges_enabled: false } }), /finish your Stripe setup/)
  assert.match(paidBlocker({ readiness: { ...READY, stripe_readiness_fresh: false } }), /updating/)
  assert.equal(paidBlocker({ readiness: READY }), '')
  assert.deepEqual(paidIntent(' Call ', '1000'), { title: 'Call', price_cents: 100000, duration_minutes: 60 })
  assert.ok(paidIntent('Call', '0').error)
  assert.ok(paidIntent('Call', '1001').error)
  // Jai 2026-11-27: the paid title takes up to 140 characters.
  assert.equal(paidIntent('x'.repeat(140), '5').title.length, 140)
  assert.ok(paidIntent('x'.repeat(141), '5').error)
})

// ---- calendar ----

test('Connect Google saves the hours (keeping the override), then opens Google with this page as the return', async () => {
  const page = await ready()
  page.connect.click()
  await page.tick()
  assert.equal(page.writesTo(ENSURE).length, 1)
  assert.ok(page.writesTo(ENSURE)[0].body.availability.items['override-1700'])
  assert.equal(page.writesTo(OAUTH)[0].body.in_redirect_uri, 'https://www.thestarters.com/starter-edit-profile-test')
  assert.equal(page.tab.url, GOOGLE_URL)
})

test('Switch calendar uses the same connect flow; a queued autosave is folded into it', async () => {
  const page = await ready()
  page.days.querySelector('[data-day="4"]').click()
  page.switchCalendar.click()
  await page.tick()
  assert.equal(page.writesTo(ENSURE).length, 1, 'the connect save replaces the queued autosave')
  assert.equal(page.writesTo(OAUTH).length, 1)
})

function googleStarter() {
  return {
    timezone: 'Asia/Manila',
    nylas_grant_id: 'grant-g1',
    nylas_grant_email: 'starter@gmail.com',
    availability: { manager: 'calendar', items: { general: { days: [1, 3], start: '09:00', end: '12:00', defaultDays: [1, 3] } } },
  }
}

test('Disconnect asks to confirm, removes the Google grant, makes the platform calendar, keeps the Paid call and reads the settings again', async () => {
  const page = await ready({ starter: googleStarter(), paid: { services: [paidService()], readiness: { ...READY } } })
  assert.equal(page.paidToggle.checked, true)
  const before = page.calls.length
  const event = page.disconnect.click()
  assert.equal(event.defaultPrevented, true)
  await page.tick()
  assert.equal(page.confirms.length, 1)
  assert.deepEqual(page.assigned, [], 'no redirect to the dashboard')
  const urls = page.calls.slice(before).map((c) => c.url).filter((u) => !u.includes('/auth/trade-token/'))
  assert.deepEqual(urls.slice(0, 8), [STARTER, PAID_GET, DELETE, ENSURE, PAID_GET, PAID_UPSERT, PAID_GET, STARTER])
  assert.deepEqual(page.writesTo(DELETE)[0].body, { in_grant_id: 'grant-g1' })
  const ensure = page.writesTo(ENSURE)[0].body
  assert.equal(ensure.in_timezone, 'Asia/Manila')
  assert.ok(ensure.availability.items.general, 'the hours on screen are sent')
  assert.ok(urls.includes(FREE_GET) && urls.includes(PAID_GET), 'call settings are read again')
  assert.equal(page.paidToggle.checked, true, 'the paid call is on again on the platform calendar')
  assert.equal(page.server.paid.services.filter((s) => s.active).length, 1)
  assert.equal(page.root.querySelector('[data-calls-step-element="calendar-connected"]').hidden, true)
})

test('Disconnect: a Paid call that cannot be put back shows off and says so', async () => {
  const page = await ready({ starter: googleStarter(), paid: { services: [paidService()], readiness: { ...READY } }, fail: { [PAID_UPSERT]: 500 } })
  page.disconnect.click()
  for (let i = 0; i < 4; i++) await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 3, 'two tries, then one when the settings are read again')
  assert.equal(page.paidToggle.checked, false)
  const line = page.root.querySelector('[data-calls-step-output="calendar-error"]') || page.error
  assert.match(line.textContent, /couldn’t turn your paid call back on/)
})

test('Disconnect: if the Paid call cannot be read, Google stays', async () => {
  const page = await ready({ starter: googleStarter() })
  page.server.fail[PAID_GET] = 500
  page.disconnect.click()
  await page.tick()
  assert.equal(page.writesTo(DELETE).length, 0)
  assert.equal(page.server.starter.nylas_grant_id, 'grant-g1')
})

const KEEP = 'starters-paid-call-keep:mem_edit1'
const kept = (duration = 60) => JSON.stringify({ v: 1, at: Date.now() - 1000, intent: { title: 'Growth audit', price_cents: 25000, duration_minutes: duration } })

test('a Google pop-up closed halfway: the page puts the Paid call back without a signal', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: { ...READY } } })
  let poll = null
  page.win.setInterval = (fn) => { poll = fn; return 1 }
  page.connect.click()
  await page.tick()
  page.server.starter = googleStarter()
  page.server.paid.services = []
  page.storage.set(KEEP, kept(30))
  page.tab.closed = true
  poll()
  await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 1)
  assert.equal(page.server.paid.services[0].duration, 30)
})

test('a Paid call left off by an earlier calendar change comes back when the page loads', async () => {
  const page = makePage({ starter: googleStarter() })
  page.storage.set(KEEP, kept(30))
  assert.equal(await page.controller.mount(), 'ready')
  assert.equal(page.server.paid.services[0].duration, 30)
  assert.equal(page.paidToggle.checked, true)
  assert.equal(page.storage.has(KEEP), false)
})

test('a failed recovery does not stop the page, and turning Paid off forgets the kept terms', async () => {
  const page = makePage({ starter: googleStarter(), fail: { [PAID_UPSERT]: 500 } })
  page.storage.set(KEEP, kept())
  assert.equal(await page.controller.mount(), 'ready')
  assert.equal(page.storage.has(KEEP), true)
  page.server.paid.services = [paidService()]
  page.paidToggle.checked = false
  await page.controller.syncPaid()
  assert.equal(page.storage.has(KEEP), false)
})

test('with an older onboarding-calendar.js the page loads and Paid on, save, unchanged save and off all work', async () => {
  // Releases before the kept Paid call have no such controller methods.
  const calendarModule = {
    ...calendar,
    createController(win, settings) {
      const { recoverPaidCall, updatePaidCall, forgetPaidCall, ...older } = calendar.createController(win, settings)
      return older
    },
  }
  const page = await ready({ calendarModule })
  const rowState = () => page.paidRow.getAttribute('data-edit-calls-state')
  page.title.value = 'Strategy session'
  page.price.value = '200'
  page.paidToggle.checked = true
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(rowState(), 'saved')
  page.price.value = '250'
  page.price.dispatch('change')
  await page.tick()
  assert.equal(page.server.paid.services[0].price_cents, 25000)
  assert.equal(rowState(), 'saved')
  await page.controller.syncPaid()
  assert.equal(page.writesTo(PAID_UPSERT).length, 2, 'an unchanged Paid call is not written again')
  assert.equal(rowState(), 'saved')
  page.paidToggle.checked = false
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(page.server.paid.services.some((s) => s.active), false)
  assert.equal(rowState(), 'saved')
  assert.deepEqual(page.warnings, [])
})

async function connectReturn(page, reason) {
  const channels = []
  page.win.BroadcastChannel = class { constructor() { channels.push(this) } close() { this.closed = true } }
  page.connect.click()
  await page.tick()
  page.server.starter = { ...googleStarter() }
  return async () => {
    channels[0].onmessage({ data: { type: 'calendar-connected', memberId: 'mem_edit1', ...(reason ? { reason } : {}) } })
    await page.tick()
  }
}

test('Google connected: the settings are read again and a kept Paid call is not written again', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: { ...READY } } })
  const signal = await connectReturn(page)
  const before = page.writesTo(PAID_GET).length
  await signal()
  assert.equal(page.writesTo(PAID_GET).length, before + 1)
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
})

test('Google connected but the Paid call was not put back: the page puts it back with its own length', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: { ...READY } } })
  const signal = await connectReturn(page, 'paid-not-restored')
  page.server.paid.services = []
  page.storage.set(KEEP, kept(30))
  await signal()
  assert.equal(page.writesTo(PAID_UPSERT).length, 1)
  assert.equal(page.server.paid.services[0].duration, 30)
  assert.equal(page.storage.has(KEEP), false)
  assert.equal(page.paidToggle.checked, true)
})

test('turning Paid off forgets the kept terms when the server already has no Paid call', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: { ...READY } } })
  page.server.paid.services = []
  page.storage.set(KEEP, kept())
  page.paidToggle.checked = false
  page.paidToggle.dispatch('change')
  await page.tick()
  assert.equal(page.writesTo(PAID_DISABLE).length, 0)
  assert.equal(page.storage.has(KEEP), false)
  await page.controller.load()
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  assert.equal(page.paidToggle.checked, false)
})

test('Save after a failed recovery keeps the terms: the Starter did not turn Paid off', async () => {
  const page = makePage({ starter: googleStarter(), fail: { [PAID_UPSERT]: 500 } })
  page.storage.set(KEEP, kept())
  assert.equal(await page.controller.mount(), 'ready')
  await page.controller.saveAll()
  assert.equal(page.storage.has(KEEP), true)
})

test('a Paid call restored by the pop-up shows on, keeps other unsaved edits, and Save does not turn it off', async () => {
  const page = makePage({ fail: { [PAID_UPSERT]: 500 } })
  page.storage.set(KEEP, kept())
  assert.equal(await page.controller.mount(), 'ready')
  assert.equal(page.paidToggle.checked, false)
  const signal = await connectReturn(page)
  delete page.server.fail[PAID_UPSERT]
  page.server.paid.services = [paidService({ title: 'Growth audit', price_cents: 25000 })]
  page.storage.delete(KEEP)
  page.description.value = 'not saved yet'
  await signal()
  assert.equal(page.paidToggle.checked, true)
  assert.equal(page.title.value, 'Growth audit')
  assert.equal(page.price.value, '250')
  assert.equal(page.description.value, 'not saved yet')
  await page.controller.saveAll()
  assert.equal(page.writesTo(PAID_DISABLE).length, 0)
  assert.equal(page.server.paid.services[0].active, true)
})

test('a Paid call restored by the pop-up does not replace terms the Starter is editing with the switch on', async () => {
  const page = await ready({ paid: { services: [], readiness: { ...READY, stripe_connect_linked: false } } })
  const signal = await connectReturn(page)
  page.paidToggle.checked = true
  page.title.value = 'New title'
  page.price.value = '300'
  page.server.paid.services = [paidService()]
  await signal()
  assert.equal(page.title.value, 'New title')
  assert.equal(page.price.value, '300')
})

async function consultRestore(typed) {
  const page = makePage({ fail: { [PAID_UPSERT]: 500 } })
  page.win.activeProfile = { type: 'consult', last_update: 1 }
  page.storage.set(KEEP, kept())
  assert.equal(await page.controller.mount(), 'ready')
  assert.equal(page.paidToggle.checked, true)
  assert.equal(page.title.value, '')
  assert.equal(page.price.value, '')
  const signal = await connectReturn(page)
  Object.entries(typed).forEach(([key, value]) => { page[key].value = value })
  delete page.server.fail[PAID_UPSERT]
  page.server.paid.services = [paidService({ title: 'Growth audit', price_cents: 25000 })]
  page.storage.delete(KEEP)
  await signal()
  return page
}

test('Consult: a Paid call restored by the pop-up fills the blank title and price while the switch is forced on', async () => {
  const page = await consultRestore({})
  assert.equal(page.paidToggle.checked, true)
  assert.equal(page.title.value, 'Growth audit')
  assert.equal(page.price.value, '250')
  await page.controller.saveAll()
  assert.equal(page.root.getAttribute('data-edit-calls-save'), 'saved')
  assert.equal(page.server.paid.services[0].title, 'Growth audit')
  assert.equal(page.server.paid.services[0].price_cents, 25000)
})

test('Consult: a Paid call restored by the pop-up does not replace a title or a price the Starter typed', async () => {
  const titled = await consultRestore({ title: 'New title' })
  assert.equal(titled.title.value, 'New title')
  assert.equal(titled.price.value, '')
  const priced = await consultRestore({ price: '300' })
  assert.equal(priced.title.value, '')
  assert.equal(priced.price.value, '300')
})

// Every Paid save answers with an error; from the given try on, the server did save it.
function lateUpsert(page, savedFrom) {
  const real = page.win.fetch
  let tries = 0
  page.win.fetch = (url, init) => {
    if (url !== PAID_UPSERT) return real(url, init)
    tries++
    if (tries < savedFrom) return Promise.resolve(response(500, { message: 'boom' }))
    return real(url, init).then(() => response(500, { message: 'late' }))
  }
}

const calendarMessage = (page) => (page.root.querySelector('[data-calls-step-output="calendar-error"]') || page.error).textContent

test('Disconnect: a Paid call that comes back while the settings reload shows no "not restored" message', async () => {
  for (const late of [false, true]) {
    const page = await ready({ starter: googleStarter(), paid: { services: [paidService()], readiness: { ...READY } } })
    if (late) lateUpsert(page, 3)
    else page.server.fail[ENSURE] = 500
    page.disconnect.click()
    for (let i = 0; i < 4; i++) await page.tick()
    assert.equal(page.server.paid.services.filter((s) => s.active).length, 1)
    assert.equal(page.paidToggle.checked, true)
    assert.equal(/paid call back on/.test(calendarMessage(page)), false)
    assert.equal(page.storage.has(KEEP), late)
  }
})

test('a pop-up recovery that saved but answered with an error shows the Paid call on and no message', async () => {
  const page = await ready({ paid: { services: [], readiness: { ...READY } } })
  const signal = await connectReturn(page, 'paid-not-restored')
  page.storage.set(KEEP, kept())
  lateUpsert(page, 1)
  await signal()
  assert.equal(page.paidToggle.checked, true)
  assert.equal(/paid call back on/.test(calendarMessage(page)), false)
  assert.equal(page.storage.has(KEEP), true)
})

test('a refused or failed Disconnect with a Paid call keeps unsaved edits and its message', async () => {
  const refusal = 'Please resolve pending and upcoming calls before disconnecting'
  for (const [status, message, shown] of [[400, refusal, /Requested or Confirmed calls/], [500, 'boom', /couldn’t disconnect/]]) {
    const page = await ready({ starter: googleStarter(), paid: { services: [paidService()], readiness: { ...READY } }, fail: { [DELETE]: status, message } })
    page.description.value = 'not saved yet'
    page.title.value = 'New title'
    page.disconnect.click()
    await page.tick()
    assert.equal(page.description.value, 'not saved yet')
    assert.equal(page.title.value, 'New title')
    assert.match(calendarMessage(page), shown)
    assert.equal(/paid call back on/.test(calendarMessage(page)), false)
  }
})

test('Disconnect: Paid turned off while the platform calendar is made stays off, with no message', async () => {
  const page = await ready({ starter: googleStarter(), paid: { services: [paidService()], readiness: { ...READY } } })
  const real = page.win.fetch
  page.win.fetch = async (url, init) => {
    if (url === ENSURE) {
      page.paidToggle.checked = false
      page.paidToggle.dispatch('change')
      await settle()
    }
    return real(url, init)
  }
  page.disconnect.click()
  for (let i = 0; i < 4; i++) await page.tick()
  assert.equal(page.writesTo(DELETE).length, 1)
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  assert.equal(page.paidToggle.checked, false)
  assert.equal(/paid call back on/.test(calendarMessage(page)), false)
})

test('a refused Disconnect keeps the terms that an earlier calendar change left', async () => {
  const page = makePage({ starter: googleStarter(), fail: { [PAID_UPSERT]: 500 } })
  page.storage.set(KEEP, kept())
  assert.equal(await page.controller.mount(), 'ready')
  Object.assign(page.server.fail, { [DELETE]: 400, message: 'Please resolve pending and upcoming calls before disconnecting' })
  page.disconnect.click()
  await page.tick()
  assert.match(calendarMessage(page), /Requested or Confirmed calls/)
  assert.equal(page.storage.has(KEEP), true)
})

test('a Paid save that ends during the Disconnect delete: the Paid call comes back with the saved price', async () => {
  const page = await ready({ starter: googleStarter(), paid: { services: [paidService()], readiness: { ...READY } } })
  const real = page.win.fetch
  page.win.fetch = async (url, init) => {
    if (url === DELETE) {
      page.price.value = '300'
      page.price.dispatch('change')
      await settle()
    }
    return real(url, init)
  }
  page.disconnect.click()
  for (let i = 0; i < 4; i++) await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 2)
  assert.deepEqual(page.server.paid.services.filter((s) => s.active).map((s) => s.price_cents), [30000])
  assert.equal(page.paidToggle.checked, true)
  assert.equal(page.storage.has(KEEP), false)
})

test('a Paid save replaces kept terms with the same expiry, and keeps nothing when nothing was kept', async () => {
  const page = await ready({ paid: { services: [paidService()], readiness: { ...READY } } })
  page.price.value = '300'
  await page.controller.syncPaid()
  assert.equal(page.storage.has(KEEP), false)
  const entry = JSON.parse(kept(30))
  page.storage.set(KEEP, JSON.stringify(entry))
  page.price.value = '400'
  await page.controller.syncPaid()
  assert.deepEqual(JSON.parse(page.storage.get(KEEP)), { v: 1, at: entry.at, intent: { title: 'Strategy call', price_cents: 40000, duration_minutes: 60 } })
})

test('a Paid call still on at page load or after a closed pop-up keeps its terms, so a late delete is repaired', async () => {
  const page = makePage({ paid: { services: [paidService()], readiness: { ...READY } } })
  page.storage.set(KEEP, kept())
  assert.equal(await page.controller.mount(), 'ready')
  assert.equal(page.storage.has(KEEP), true)
  let poll = null
  page.win.setInterval = (fn) => { poll = fn; return 1 }
  page.connect.click()
  await page.tick()
  page.tab.closed = true
  poll()
  await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  assert.equal(page.storage.has(KEEP), true)
  assert.equal(/paid call back on/.test(calendarMessage(page)), false)
  page.server.paid.services = []
  await page.controller.load()
  assert.equal(page.server.paid.services[0].title, 'Growth audit')
  assert.equal(page.paidToggle.checked, true)
  assert.equal(page.storage.has(KEEP), false)
})

test('Disconnect again after a late delete: a Paid call that cannot be put back says so and keeps unsaved edits', async () => {
  for (const readFails of [false, true]) {
    const page = await ready({ starter: googleStarter(), paid: { services: [paidService()], readiness: { ...READY } }, fail: { [DELETE]: 500 } })
    page.disconnect.click()
    await page.tick()
    assert.equal(page.storage.has(KEEP), true)
    page.server.starter = { ...page.server.starter, nylas_grant_id: '', availability: { ...page.server.starter.availability, manager: 'platform' } }
    page.server.paid.services = []
    page.server.fail[PAID_UPSERT] = 500
    if (readFails) page.server.fail[PAID_GET] = 500
    page.description.value = 'not saved yet'
    page.disconnect.click()
    for (let i = 0; i < 4; i++) await page.tick()
    assert.match(calendarMessage(page), /couldn’t turn your paid call back on/)
    assert.equal(page.description.value, 'not saved yet')
  }
})

test('Disconnect that finishes an earlier interrupted change reads the settings again', async () => {
  const page = makePage({ fail: { [PAID_UPSERT]: 500 } })
  page.storage.set(KEEP, kept())
  assert.equal(await page.controller.mount(), 'ready')
  delete page.server.fail[PAID_UPSERT]
  page.disconnect.click()
  await page.tick()
  assert.equal(page.writesTo(DELETE).length, 0)
  assert.equal(page.paidToggle.checked, true)
  assert.equal(page.title.value, 'Growth audit')
})

test('Disconnect cancelled at the confirm writes nothing', async () => {
  const page = await ready({ starter: googleStarter(), confirmAnswer: false })
  page.disconnect.click()
  await page.tick()
  assert.equal(page.confirms.length, 1)
  assert.equal(page.writes().length, 0)
})

test('Disconnect is refused while the calendar has active calls: Google stays and the reason shows', async () => {
  const page = await ready({ starter: googleStarter(), fail: { [DELETE]: 400, message: 'Please resolve pending and upcoming calls before disconnecting' } })
  page.disconnect.click()
  await page.tick()
  assert.equal(page.writesTo(ENSURE).length, 0)
  // The fake document has no createElement, so the message uses the step error line.
  const line = page.root.querySelector('[data-calls-step-output="calendar-error"]') || page.error
  assert.match(line.textContent, /Requested or Confirmed calls/)
  assert.equal(page.server.starter.nylas_grant_id, 'grant-g1')
})

test('on the Google return pop-up the shared module finishes the connection and the editor is not loaded', async () => {
  const page = makePage({ callback: { code: 'c', grantId: '', success: '', state: 'mem_edit1', hasError: false } })
  assert.equal(await page.controller.mount(), 'google-return')
  assert.equal(page.calls.some((c) => c.url === FREE_GET || c.url === PAID_GET), false)
})

test('Stripe state events update the editor status', async () => {
  const page = await ready()
  const statuses = []
  const editor = page.editor()
  const original = editor.setStatus
  editor.setStatus = (s) => { statuses.push(s); original(s) }
  page.stripe('pending')
  page.stripe('bogus')
  assert.deepEqual(statuses, [{ stripe: 'pending' }])
})

// ---- #calls deep link (dashboard setup gate) ----

test('#calls selects the Webflow tab that holds the Calls block', async () => {
  const page = await ready({ hash: '#calls', tabs: true })
  assert.deepEqual(page.tabClicks, ['Calls'])
})

test('#calls waits for Webflow ready when Webflow is on the page', async () => {
  const queued = []
  const page = await ready({ hash: '#calls', tabs: true, webflow: { push: (fn) => queued.push(fn) } })
  assert.deepEqual(page.tabClicks, [])
  queued.forEach((fn) => fn())
  assert.deepEqual(page.tabClicks, ['Calls'])
})

test('no hash, another hash, or no tabs: no tab is clicked and the page still mounts', async () => {
  assert.deepEqual((await ready({ tabs: true })).tabClicks, [])
  assert.deepEqual((await ready({ hash: '#services', tabs: true })).tabClicks, [])
  assert.deepEqual((await ready({ hash: '#CALLS', tabs: true })).tabClicks, [])
  assert.deepEqual((await ready({ hash: '#calls' })).tabClicks, [])
})

test('#calls while the page is still loading: the tab is selected only after window load', async () => {
  const page = await ready({ hash: '#calls', tabs: true, readyState: 'interactive' })
  assert.deepEqual(page.tabClicks, [])
  page.fireLoad()
  assert.deepEqual(page.tabClicks, ['Calls'])
})

// ---- Save button (Kaeser 2026-12-03: keep save-as-you-go, add a Save button) ----

const HOURS_READY = { calendar_connected: true, availability_configured: true }

test('Save: disabled until the load succeeds; a failed load keeps it disabled and writes nothing', async () => {
  const page = makePage({ save: 'root' })
  const mounting = page.controller.mount()
  assert.equal(page.saveButton.disabled, true, 'disabled while loading')
  assert.equal(page.saveButton.getAttribute('aria-disabled'), 'true')
  assert.equal(await mounting, 'ready')
  assert.equal(page.saveButton.disabled, false)
  assert.equal(page.saveButton.getAttribute('aria-disabled'), 'false')

  const failed = makePage({ save: 'root', fail: { [FREE_GET]: 500 } })
  assert.equal(await failed.controller.mount(), 'load-failed')
  assert.equal(failed.saveButton.disabled, true)
  failed.saveButton.disabled = false
  failed.saveButton.click()
  await failed.tick()
  assert.equal(failed.writes().length, 0)
  assert.equal(failed.saveStatus.textContent, '')
})

test('Save: runs the queued hours and description autosaves at once, reads back, and shows the result', async () => {
  const page = await ready({ save: 'root', free: { services: [freeService()], readiness: HOURS_READY, public_description: 'Old' } })
  page.days.querySelector('[data-day="4"]').click()
  page.description.value = 'New intro'
  page.description.dispatch('input')
  assert.equal(page.writes().length, 0, 'autosaves are still queued')
  page.saveButton.click()
  assert.equal(page.saveButton.disabled, true, 'disabled while saving')
  assert.equal(page.saveButton.getAttribute('aria-busy'), 'true')
  assert.equal(page.saveStatus.textContent, 'Saving…')
  await settle()
  assert.equal(page.writesTo(ENSURE).length, 1)
  assert.deepEqual(page.writesTo(ENSURE)[0].body.availability.items.general.defaultDays, [1, 2, 3, 4])
  assert.equal(page.writesTo(FREE_UPSERT).length, 1)
  assert.equal(page.writesTo(FREE_UPSERT)[0].body.description, 'New intro')
  assert.equal(page.saveStatus.textContent, 'All changes saved.')
  assert.equal(page.root.getAttribute('data-edit-calls-save'), 'saved')
  assert.equal(page.saveButton.disabled, false)
  assert.equal(page.saveButton.getAttribute('aria-busy'), null)
  await page.tick()
  assert.equal(page.writesTo(ENSURE).length, 1, 'the cancelled autosave timers do not write again')
  assert.equal(page.writesTo(FREE_UPSERT).length, 1)
})

test('Save with nothing changed only reads back: no write', async () => {
  const page = await ready({
    save: 'root',
    free: { services: [freeService()], readiness: HOURS_READY, public_description: 'Hi' },
    paid: { services: [paidService()], readiness: { ...READY } },
  })
  const reads = page.calls.length
  assert.equal(await page.controller.saveAll(), 'saved')
  assert.equal(page.writes().length, 0)
  assert.deepEqual(page.calls.slice(reads).map((c) => c.url).sort(), [FREE_GET, PAID_GET])
  assert.equal(page.saveStatus.textContent, 'All changes saved.')
})

test('Save: a second click while a Save runs starts nothing new', async () => {
  const page = await ready({ save: 'root' })
  page.days.querySelector('[data-day="5"]').click()
  const fetch = page.win.fetch
  let release
  const held = new Promise((resolve) => { release = resolve })
  page.win.fetch = (url, init) => (url === ENSURE ? held.then(() => fetch(url, init)) : fetch(url, init))
  const first = page.controller.saveAll()
  assert.equal(page.controller.saveAll(), first, 'the same run is returned')
  page.saveButton.disabled = false
  page.saveButton.click()
  release()
  assert.equal(await first, 'saved')
  await settle()
  assert.equal(page.writesTo(ENSURE).length, 1)
})

test('Save: a blocked Paid call is reported as not saved', async () => {
  const page = await ready({ save: 'root', paid: { services: [], readiness: { ...READY, stripe_connect_linked: false } } })
  page.paidToggle.checked = true
  page.title.value = 'Strategy call'
  page.price.value = '150'
  assert.equal(await page.controller.saveAll(), 'error')
  assert.equal(page.writesTo(PAID_UPSERT).length, 0)
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'blocked')
  assert.equal(page.saveStatus.textContent, 'Some changes were not saved. Check the messages above.')
  assert.equal(page.root.getAttribute('data-edit-calls-save'), 'error')
})

test('Save: invalid hours are not sent and the reason shows', async () => {
  const page = await ready({ save: 'root' })
  for (const d of [1, 2, 3]) page.days.querySelector('[data-day="' + d + '"]').click()
  assert.equal(await page.controller.saveAll(), 'error')
  assert.equal(page.writesTo(ENSURE).length, 0)
  assert.notEqual(page.error.textContent, '')
  assert.equal(page.saveStatus.textContent, 'Some changes were not saved. Check the messages above.')
})

test('Save: a failed hours autosave is sent again by Save', async () => {
  const page = await ready({ save: 'root', fail: { [ENSURE]: 500 } })
  page.days.querySelector('[data-day="4"]').click()
  await page.tick()
  assert.equal(page.root.getAttribute('data-edit-calls-hours'), 'error')
  delete page.server.fail[ENSURE]
  assert.equal(await page.controller.saveAll(), 'saved')
  assert.equal(page.root.getAttribute('data-edit-calls-hours'), 'saved')
  assert.equal(page.calls.filter((c) => c.url === ENSURE).length, 2)
})

test('Save: a button below the Calls block in the tab pane works and never submits its form', async () => {
  const page = await ready({ save: 'pane', tabs: true })
  page.days.querySelector('[data-day="4"]').click()
  const event = page.saveButton.click()
  assert.equal(event.defaultPrevented, true)
  await settle()
  assert.equal(page.writesTo(ENSURE).length, 1)
  assert.equal(page.saveStatus.textContent, 'All changes saved.')
})

test('Save: a new change clears the earlier Save result', async () => {
  const page = await ready({ save: 'root' })
  assert.equal(await page.controller.saveAll(), 'saved')
  page.days.querySelector('[data-day="6"]').click()
  assert.equal(page.root.getAttribute('data-edit-calls-save'), 'changed')
  assert.equal(page.saveStatus.textContent, '')
})

test('Leaving the page with a change not saved yet asks the browser to confirm', async () => {
  const page = await ready({ save: 'root' })
  assert.equal(page.fireUnload().defaultPrevented, false, 'nothing pending')
  page.days.querySelector('[data-day="4"]').click()
  const pending = page.fireUnload()
  assert.equal(pending.defaultPrevented, true)
  assert.equal(pending.returnValue, '')
  await page.tick()
  assert.equal(page.fireUnload().defaultPrevented, false, 'the autosave finished')
})

function holdEnsure(page) {
  const fetch = page.win.fetch
  let release
  const held = new Promise((resolve) => { release = resolve })
  page.win.fetch = (url, init) => (url === ENSURE ? held.then(() => fetch(url, init)) : fetch(url, init))
  return () => release()
}

function fireTimers(page) {
  const due = [...page.timers.values()]
  page.timers.clear()
  due.forEach((t) => t.fn())
}

test('Save clicked while the hours autosave is in flight sends #12047 once', async () => {
  const page = await ready({ save: 'root' })
  page.days.querySelector('[data-day="4"]').click()
  const release = holdEnsure(page)
  fireTimers(page)
  await settle()
  assert.equal(page.root.getAttribute('data-edit-calls-hours'), 'saving')
  const saving = page.controller.saveAll()
  release()
  assert.equal(await saving, 'saved')
  await page.tick()
  assert.equal(page.calls.filter((c) => c.url === ENSURE).length, 1)
  assert.equal(page.saveStatus.textContent, 'All changes saved.')
})

test('Save: a change made while Save runs leaves the result as changed, not saved', async () => {
  const page = await ready({ save: 'root' })
  page.days.querySelector('[data-day="4"]').click()
  const release = holdEnsure(page)
  const saving = page.controller.saveAll()
  await settle()
  page.days.querySelector('[data-day="5"]').click()
  release()
  assert.equal(await saving, 'changed')
  assert.equal(page.root.getAttribute('data-edit-calls-save'), 'changed')
  assert.equal(page.saveStatus.textContent, '')
  await page.tick()
  assert.equal(page.calls.filter((c) => c.url === ENSURE).length, 2, 'the queued autosave still sends the later change')
})

test('Save: a Stripe retry after a not-saved result clears the old result', async () => {
  const page = await ready({ save: 'root', paid: { services: [], readiness: { ...READY, stripe_connect_linked: false, stripe_charges_enabled: false } } })
  page.paidToggle.checked = true
  page.title.value = 'Strategy call'
  page.price.value = '150'
  assert.equal(await page.controller.saveAll(), 'error')
  assert.equal(page.saveStatus.textContent, 'Some changes were not saved. Check the messages above.')
  page.server.paid.readiness = { ...READY }
  page.stripe('ready')
  assert.equal(page.root.getAttribute('data-edit-calls-save'), 'changed')
  assert.equal(page.saveStatus.textContent, '')
  await page.tick()
  assert.equal(page.writesTo(PAID_UPSERT).length, 1)
  assert.equal(page.paidRow.getAttribute('data-edit-calls-state'), 'saved')
})
