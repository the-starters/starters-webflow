const assert = require('node:assert/strict')
const test = require('node:test')
const { validateHours } = require('./profile-calls-step')

const hours = {
  days: [1, 2, 3, 4, 5],
  windows: [{ start: '9:00 AM', end: '6:00 PM' }],
  extra: null,
}

test('weekly hours require a day and reject a reversed or invalid window', () => {
  assert.equal(validateHours({ ...hours, days: [] }), 'Pick at least one day.')
  assert.equal(validateHours({ ...hours, windows: [{ start: '1:00 PM', end: '12:00 PM' }] }),
    'A window has to end after it starts.')
  assert.equal(validateHours({ ...hours, windows: [{ start: '', end: '1:00 PM' }] }),
    'A window has to end after it starts.')
})

test('weekly hours reject overlap regardless of row order and allow adjacent windows', () => {
  assert.equal(validateHours({ ...hours, windows: [
    { start: '12:30 PM', end: '1:00 PM' },
    { start: '9:00 AM', end: '1:30 PM' },
  ] }), 'These windows overlap. Adjust one so they don’t.')
  assert.equal(validateHours({ ...hours, windows: [
    { start: '12:00 PM', end: '6:00 PM' },
    { start: '9:00 AM', end: '12:00 PM' },
  ] }), '')
})

test('additional hours require days and validate their own window', () => {
  assert.equal(validateHours({ ...hours, extra: { days: [], start: '9:00 AM', end: '1:00 PM' } }),
    'Pick at least one day.')
  assert.equal(validateHours({ ...hours, extra: { days: [6], start: '9:00 AM', end: '8:00 AM' } }),
    'A window has to end after it starts.')
  assert.equal(validateHours({ ...hours, extra: { days: [6], start: '9:00 AM', end: '1:00 PM' } }), '')
})

// Minimal fake DOM: just the surface mount() touches.
const { mount } = require('./profile-calls-step')

function matchesSelector(el, selector) {
  if (/^[a-z]+$/.test(selector)) return el.tagName === selector.toUpperCase()
  if (/^\.[\w-]+$/.test(selector)) return el.classList.contains(selector.slice(1))
  const parts = [...selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)]
  return parts.length > 0 && parts.every(([, name, expected]) => {
    const actual = el.getAttribute(name)
    return actual !== null && (expected === undefined || actual === expected)
  })
}

class FakeElement {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase()
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.parentElement = null
    this.listeners = {}
    this.textContent = ''
    this.hidden = false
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
  get classList() {
    const names = () => String(this.getAttribute('class') || '').split(/\s+/).filter(Boolean)
    return {
      contains: (name) => names().includes(name),
      toggle: (name, on) => {
        const rest = names().filter((n) => n !== name)
        this.setAttribute('class', (on ? [...rest, name] : rest).join(' '))
        return on
      },
    }
  }
  scrollIntoView(options) { (this.scrolls ||= []).push(options) }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null }
  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  removeAttribute(name) { this.attrs.delete(name) }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child }
  replaceChildren() { this.children = [] }
  remove() { this.parentElement.children = this.parentElement.children.filter((c) => c !== this) }
  descendants() { return this.children.flatMap((c) => [c, ...c.descendants()]) }
  querySelectorAll(selector) { return this.descendants().filter((el) => matchesSelector(el, selector)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  matches(selector) { return matchesSelector(this, selector) }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  contains(other) {
    for (let node = other; node; node = node.parentElement) if (node === this) return true
    return false
  }
  cloneNode() {
    const copy = new FakeElement(this.tagName, Object.fromEntries(this.attrs), this.children.map((c) => c.cloneNode()))
    copy.value = this.value
    copy.textContent = this.textContent
    copy.hidden = this.hidden
    return copy
  }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) }
  click() {
    if (this.disabled) return
    const event = { target: this, preventDefault() {}, stopImmediatePropagation() {} }
    for (let node = this; node; node = node.parentElement) (node.listeners.click || []).forEach((l) => l(event))
  }
}

function build(pathname = '/starter-edit-profile-test', context = 'edit', authoredZone = '') {
  const el = (tag, attrs, children) => new FakeElement(tag, attrs, children)
  const select = (kind, value) => el('select', { 'data-calls-step-input': kind, value })
  const row = (start, end) => el('div', { 'data-calls-step-element': 'window' }, [
    select('window-start', start), select('window-end', end),
    el('button', { 'data-calls-step-action': 'remove-window' }),
  ])
  const day = (n) => el('button', { 'data-day': String(n), 'aria-pressed': n === 1 ? 'true' : 'false' })
  const title = el('input', { 'data-call-settings-input': 'title' })
  const windows = el('div', { 'data-calls-step-element': 'windows' }, [row('9:00 AM', '6:00 PM')])
  const error = el('p', { 'data-calls-step-element': 'error' })
  const addButton = el('button', { 'data-calls-step-action': 'add-window' })
  const root = el('div', { 'data-calls-step': 'root', 'data-calls-step-context': context }, [
    el('div', { 'data-calls-step-element': 'days' }, [day(1), day(2)]),
    el('div', { 'data-calls-step-element': 'extra-days' }),
    windows, addButton, error,
    el('div', { 'data-calls-step-element': 'extra', hidden: '' }, [select('extra-start', ''), select('extra-end', '')]),
    authoredZone
      ? el('select', { 'data-calls-step-input': 'timezone', value: authoredZone }, [el('option', { value: authoredZone })])
      : select('timezone', ''),
    el('span', { 'data-calls-step-output': 'timezone-now' }),
    el('div', { 'data-call-settings-service': 'paid' }, [title]),
  ])
  const form = pathname === '/build-profile-form-test' ? el('form', {}, [root]) : null
  root.ownerDocument = {
    defaultView: { location: { pathname } },
    createElement: (tag) => el(tag),
  }
  root.querySelector('[data-calls-step-element="extra"]').hidden = true
  return { root, form, windows, error, addButton, title, api: mount(root) }
}

const windowTimes = (windows) => windows.children.map((row) => [
  row.querySelector('[data-calls-step-input="window-start"]').value,
  row.querySelector('[data-calls-step-input="window-end"]').value,
])

test('added window starts in a free slot after the existing one', () => {
  const { windows, addButton, api } = build()
  addButton.click()
  assert.deepEqual(windowTimes(windows), [['9:00 AM', '6:00 PM'], ['6:00 PM', '6:30 PM']])
  assert.equal(api.validate(), '')
  addButton.click()
  assert.equal(api.validate(), '')
  assert.equal(windows.children.length, 3)
})

test('remove buttons stay visible and only disable when one window remains', () => {
  const { windows, addButton } = build()
  const buttons = () => windows.querySelectorAll('[data-calls-step-action="remove-window"]')
  const [first] = buttons()
  assert.equal(first.hidden, false)
  assert.equal(first.disabled, true)
  assert.equal(first.style.cursor, 'not-allowed')
  first.click()
  assert.equal(buttons().length, 1)

  addButton.click()
  const [original, added] = buttons()
  assert.equal(original.disabled, false)
  assert.equal(original.style.cursor, '')
  assert.equal(added.disabled, false)
  original.click()
  assert.deepEqual(buttons(), [added])
  assert.equal(added.hidden, false)
  assert.equal(added.disabled, true)
  assert.equal(added.style.cursor, 'not-allowed')
})

test('added window reports an error when no room remains', () => {
  const { windows, addButton, error, api } = build()
  const first = windows.children[0]
  first.querySelector('[data-calls-step-input="window-start"]').value = '12:00 AM'
  first.querySelector('[data-calls-step-input="window-end"]').value = '11:30 PM'
  addButton.click()
  assert.equal(windows.children.length, 1)
  assert.match(error.textContent, /No room for another window/)
})

test('paid call description allows 140 characters on Edit (Jai 2026-11-27)', () => {
  assert.equal(build().title.maxLength, 140)
  assert.equal(build('/build-profile/consult-test').api, null)
})

test('Build Profile sets 140 on the free and paid call descriptions (Jai 2026-11-27)', () => {
  for (const path of ['/build-profile/full-profile-test', '/build-profile/consult-test']) {
    const page = buildProfileStep(path)
    assert.ok(page.api)
    assert.equal(page.free.row.querySelector('[data-call-settings-input="description"]').maxLength, 140)
    assert.equal(page.paid.row.querySelector('[data-call-settings-input="title"]').maxLength, 140)
  }
})

test('standalone staging markup mounts without a step wrapper and blocks submit', () => {
  const { form, api } = build('/build-profile-form-test')
  assert.ok(api)
  const calls = []
  const event = { preventDefault: () => calls.push('prevent'), stopImmediatePropagation: () => calls.push('stop') }
  form.listeners.submit.forEach((listener) => listener(event))
  assert.deepEqual(calls, ['prevent', 'stop'])
})

test('onboarding context mounts on the onboarding v2 pages and hides call choices', () => {
  for (const path of ['/starter-onboarding-v2', '/starter-onboarding-v2-wip']) {
    const { root, api } = build(path, 'onboarding')
    assert.ok(api, path)
    assert.equal(root.querySelector('[data-call-settings-service="paid"]').hidden, true)
    assert.equal(api.validate(), '')
  }
})

test('onboarding context needs both the onboarding path and the onboarding marker', () => {
  assert.equal(build('/starter-onboarding-v2', 'edit').api, null)
  assert.equal(build('/starter-onboarding', 'onboarding').api, null)
  assert.equal(build('/starter-dashboard', 'onboarding').api, null)
})

// Build Profile step (Jai 2026-11-12; JP 2026-11-16: Stripe moved here and is required for everyone).
function buildProfileStep(pathname, { freeOn = true, paidOn = false, wrapped = true, context = 'build-profile', paidSwitch = true } = {}) {
  const el = (tag, attrs, children) => new FakeElement(tag, attrs, children)
  const select = (kind, value) => el('select', { 'data-calls-step-input': kind, value })
  const service = (name, withSwitch = true) => {
    const toggle = el('input', { 'data-call-settings-input': 'enabled' })
    const panel = el('div', { 'data-call-settings-element': 'panel' })
    return { toggle, row: el('div', { 'data-call-settings-service': name }, withSwitch ? [toggle, panel] : [panel]) }
  }
  const free = service('free')
  const paid = service('paid', paidSwitch)
  free.row.appendChild(el('input', { 'data-call-settings-input': 'description', maxlength: '60' }))
  paid.row.appendChild(el('input', { 'data-call-settings-input': 'title', maxlength: '80' }))
  paid.row.appendChild(el('input', { 'data-call-settings-input': 'price' }))
  paid.row.appendChild(el('select', { name: 'paid-call-duration' }))
  paid.row.appendChild(el('textarea', { name: 'paid-call-notes' }))
  free.toggle.checked = freeOn
  paid.toggle.checked = paidOn
  const availability = el('div', { 'data-calls-step-element': 'availability' })
  const calendar = el('div', { 'data-calls-step-element': 'calendar' })
  const stripe = el('div', { 'data-stripe-connect-element': 'root' })
  const root = el('div', { 'data-calls-step': 'root', ...(context === null ? {} : { 'data-calls-step-context': context }) }, [
    el('div', {}, [free.row, paid.row]), availability, calendar, stripe,
    el('div', { 'data-calls-step-element': 'days' }, [el('button', { 'data-day': '1', 'aria-pressed': 'true' })]),
    el('div', { 'data-calls-step-element': 'extra-days' }),
    el('div', { 'data-calls-step-element': 'windows' }, [el('div', { 'data-calls-step-element': 'window' }, [
      select('window-start', '9:00 AM'), select('window-end', '6:00 PM'), el('button', { 'data-calls-step-action': 'remove-window' }),
    ])]),
    el('p', { 'data-calls-step-element': 'error' }),
    el('div', { 'data-calls-step-element': 'extra', hidden: '' }, [select('extra-start', ''), select('extra-end', '')]),
    select('timezone', ''),
    el('span', { 'data-calls-step-output': 'timezone-now' }),
  ])
  if (wrapped) el('div', { 'data-form': 'step', 'data-index': '6' }, [root])
  root.ownerDocument = { defaultView: { location: { pathname } }, createElement: (tag) => el(tag) }
  root.querySelector('[data-calls-step-element="extra"]').hidden = true
  const priceInput = paid.row.querySelector('[data-call-settings-input="price"]')
  return { root, free, paid, priceInput, availability, calendar, stripe, api: mount(root) }
}


function pressNext(page) {
  const step = page.root.parentElement
  let blocked = false
  const next = new FakeElement('a', { 'data-form': 'next-btn' })
  step.appendChild(next)
  step.listeners.click.forEach((listener) => listener({ target: next, preventDefault() { blocked = true }, stopImmediatePropagation() {} }))
  const alert = page.root.querySelectorAll('p').find((node) => node.getAttribute('role') === 'alert')
  return { blocked, message: alert ? alert.textContent : '' }
}

test('Build Profile context mounts on the four Build Profile pages and shows Paid, Stripe, hours and calendar', () => {
  for (const path of ['/build-profile/consult-test', '/build-profile/full-profile-test', '/build-profile/consult', '/build-profile/full-profile']) {
    const page = buildProfileStep(path, { freeOn: false })
    assert.ok(page.api, path)
    assert.equal(page.paid.row.hidden, false, path)
    assert.equal(page.stripe.hidden, false, path)
    assert.equal(page.free.row.hidden, false, path)
    assert.equal(page.availability.hidden, false, path)
    assert.equal(page.calendar.hidden, false, path)
  }
})

test('Build Profile keeps a checked Paid switch on and its fields enabled so the paid call is submitted', () => {
  for (const path of ['/build-profile/consult-test', '/build-profile/full-profile-test']) {
    const page = buildProfileStep(path, { paidOn: true })
    assert.equal(page.paid.toggle.checked, true, path)
    assert.notEqual(page.paid.toggle.disabled, true, path)
    const fields = ['input', 'select', 'textarea'].flatMap((tag) => page.paid.row.querySelectorAll(tag))
    for (const field of fields) assert.notEqual(field.disabled, true, path)
  }
})

test('Build Profile Next is blocked until Stripe is submitted, for every Starter', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { freeOn: true, paidOn: false })
  assert.deepEqual(pressNext(page), { blocked: true, message: 'Connect Stripe to continue.' })
  page.api.setStatus({ stripe: 'opened' })
  assert.deepEqual(pressNext(page), { blocked: true, message: 'Finish setting up Stripe to continue.' })
  page.api.setStatus({ stripe: 'pending' })
  assert.equal(pressNext(page).blocked, false)
  page.api.setStatus({ stripe: 'ready' })
  assert.equal(pressNext(page).blocked, false)
  page.api.setStatus({ stripe: 'disconnected' })
  assert.equal(pressNext(page).blocked, true)
})

test('Build Profile Stripe becoming ready clears the Stripe message', () => {
  const page = buildProfileStep('/build-profile/consult-test')
  assert.equal(pressNext(page).message, 'Connect Stripe to continue.')
  page.api.setStatus({ stripe: 'ready' })
  const alert = page.root.querySelectorAll('p').find((node) => node.getAttribute('role') === 'alert')
  assert.equal(alert.textContent, '')
})

test('Build Profile Stripe status change keeps a price or hours message', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  page.api.setStatus({ stripe: 'opened' })
  page.priceInput.value = ''
  assert.equal(pressNext(page).message, 'Add a price for the consulting call.')
  page.api.setStatus({ stripe: 'pending' })
  const alert = page.root.querySelectorAll('p').find((node) => node.getAttribute('role') === 'alert')
  assert.equal(alert.textContent, 'Add a price for the consulting call.')
  page.priceInput.value = '150'
  page.root.querySelector('[data-day="1"]').setAttribute('aria-pressed', 'false')
  assert.equal(pressNext(page).message, 'Pick at least one day.')
  page.api.setStatus({ stripe: 'ready' })
  assert.equal(alert.textContent, 'Pick at least one day.')
})

test('Build Profile Next checks hours first, then the paid price, then Stripe', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  page.api.setStatus({ stripe: 'ready' })
  page.priceInput.value = ''
  assert.equal(pressNext(page).message, 'Add a price for the consulting call.')
  page.priceInput.value = '150'
  assert.equal(pressNext(page).blocked, false)
  page.api.setStatus({ stripe: 'disconnected' })
  page.priceInput.value = 'abc'
  assert.equal(pressNext(page).message, 'Use numbers only for the price (for example 100).')
  page.root.querySelector('[data-day="1"]').setAttribute('aria-pressed', 'false')
  assert.equal(pressNext(page).message, 'Pick at least one day.')
})

// Figma "Calls step · FINAL" F5 (30 Oct) + JP 2026-11-23 "Yes, block it": Build
// Profile Continue stays blocked until at least one call type is on.
test('Build Profile blocks Continue when both call types are off', () => {
  for (const path of ['/build-profile/full-profile-test', '/build-profile/full-profile']) {
    const page = buildProfileStep(path, { freeOn: false, paidOn: false })
    page.api.setStatus({ stripe: 'ready' })
    assert.deepEqual(pressNext(page), { blocked: true, message: 'Turn on at least one call type to continue.' }, path)
    // validate() stays hours-only: the save writers call it to decide whether hours can be saved.
    assert.equal(page.api.validate(), '', path)
  }
})

test('Build Profile call type message shows in the call types section', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { freeOn: false, paidOn: false })
  page.api.setStatus({ stripe: 'ready' })
  pressNext(page)
  const alert = page.root.querySelectorAll('p').find((node) => node.getAttribute('role') === 'alert')
  assert.equal(alert.parentElement, page.free.row.parentElement)
})

test('non-Build-Profile step 6 keeps the call type message under the hours error', () => {
  const page = buildProfileStep('/starter-profile-steps-test', { freeOn: false, paidOn: false, context: null })
  assert.deepEqual(pressNext(page), { blocked: true, message: 'Turn on at least one call type to continue.' })
  const alert = page.root.querySelectorAll('p').find((node) => node.getAttribute('role') === 'alert')
  const hoursError = page.root.querySelector('[data-calls-step-element="error"]')
  assert.equal(alert.parentElement, hoursError.parentElement)
  assert.notEqual(alert.parentElement, page.free.row.parentElement)
})

test('Build Profile Free alone or Paid alone is enough to continue', () => {
  const freeOnly = buildProfileStep('/build-profile/full-profile-test', { freeOn: true, paidOn: false })
  freeOnly.api.setStatus({ stripe: 'ready' })
  assert.equal(pressNext(freeOnly).blocked, false)
  const paidOnly = buildProfileStep('/build-profile/full-profile-test', { freeOn: false, paidOn: true })
  paidOnly.api.setStatus({ stripe: 'ready' })
  paidOnly.priceInput.value = '150'
  assert.equal(pressNext(paidOnly).blocked, false)
})

test('Build Profile turning a call type back on clears the block', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { freeOn: false, paidOn: false })
  page.api.setStatus({ stripe: 'ready' })
  assert.equal(pressNext(page).blocked, true)
  page.free.toggle.checked = true
  assert.equal(pressNext(page).blocked, false)
})

test('Build Profile Consult with the required paid row needs no other call type', () => {
  const page = buildProfileStep('/build-profile/consult-test', { freeOn: false, paidSwitch: false })
  page.api.setStatus({ stripe: 'ready' })
  page.priceInput.value = '150'
  assert.equal(pressNext(page).blocked, false)
})

test('Build Profile checks hours, then call type, then price, then Stripe', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { freeOn: false, paidOn: false })
  page.root.querySelector('[data-day="1"]').setAttribute('aria-pressed', 'false')
  assert.equal(pressNext(page).message, 'Pick at least one day.')
  page.root.querySelector('[data-day="1"]').setAttribute('aria-pressed', 'true')
  assert.equal(pressNext(page).message, 'Turn on at least one call type to continue.')
  page.paid.toggle.checked = true
  page.priceInput.value = ''
  assert.equal(pressNext(page).message, 'Add a price for the consulting call.')
  page.priceInput.value = '150'
  assert.equal(pressNext(page).message, 'Connect Stripe to continue.')
})

test('Build Profile Free call choice follows its switch', () => {
  assert.equal(buildProfileStep('/build-profile/full-profile-test', { freeOn: true }).api.offerIntroCall(), true)
  assert.equal(buildProfileStep('/build-profile/full-profile-test', { freeOn: false }).api.offerIntroCall(), false)
})

test('Build Profile context needs a Build Profile path, the marker and a form step', () => {
  assert.equal(buildProfileStep('/starter-dashboard').api, null)
  assert.equal(buildProfileStep('/build-profile/select-profile').api, null)
  assert.equal(buildProfileStep('/build-profile/consult-test', { wrapped: false }).api, null)
})

// 2026-11-12: a new attribute written through the Webflow Data API is not published, and full-profile
// uses the shared Calls Form component, so Build Profile mode must work without the marker.
test('an unmarked calls root inside a Build Profile step runs Build Profile mode', () => {
  for (const path of ['/build-profile/consult-test', '/build-profile/full-profile-test', '/build-profile/consult', '/build-profile/full-profile']) {
    const page = buildProfileStep(path, { context: null, freeOn: false, paidOn: true })
    assert.ok(page.api, path)
    assert.equal(page.paid.row.hidden, false, path)
    assert.equal(page.paid.toggle.checked, true, path)
    assert.equal(page.stripe.hidden, false, path)
    assert.equal(page.availability.hidden, false, path)
    assert.equal(page.api.validate(), '', path)
    assert.equal(page.api.offerIntroCall(), false, path)
  }
})

test('an unmarked root outside a Build Profile step, or on another page, does not run Build Profile mode', () => {
  assert.equal(buildProfileStep('/build-profile/consult-test', { context: null, wrapped: false }).api, null)
  // Another page keeps the previous step-6 behaviour (boot is gated by route): Paid stays visible.
  assert.equal(buildProfileStep('/build-profile/select-profile', { context: null }).paid.row.hidden, false)
  const edit = buildProfileStep('/build-profile/consult-test', { context: 'edit' })
  assert.equal(edit.paid.row.hidden, false)
})

// load(state): fill the editor from saved data (Edit Profile v2, JP 2026-11-12).
const { to12h } = require('./profile-calls-step')

function editPage(pathname = '/starter-edit-profile-test', context = 'edit', viewExtras = {}) {
  const el = (tag, attrs, children) => new FakeElement(tag, attrs, children)
  const select = (kind, value) => el('select', { 'data-calls-step-input': kind, value })
  const service = (name, fields) => {
    const toggle = el('input', { 'data-call-settings-input': 'enabled' })
    const panel = el('div', { 'data-call-settings-element': 'panel' }, fields)
    return { toggle, panel, row: el('div', { 'data-call-settings-service': name }, [toggle, panel]) }
  }
  const description = el('input', { 'data-call-settings-input': 'description' })
  const title = el('input', { 'data-call-settings-input': 'title' })
  const price = el('input', { 'data-call-settings-input': 'price' })
  const free = service('free', [description])
  const paid = service('paid', [title, price])
  // Authored hidden on Edit Profile (live page 2026-12-29).
  const requiredTag = paid.row.appendChild(el('div', { 'data-calls-step-element': 'required-tag' }))
  requiredTag.hidden = true
  const day = (n) => el('button', { 'data-day': String(n), 'aria-pressed': n === 1 ? 'true' : 'false' })
  const windows = el('div', { 'data-calls-step-element': 'windows' }, [el('div', { 'data-calls-step-element': 'window' }, [
    select('window-start', '9:00 AM'), select('window-end', '6:00 PM'), el('button', { 'data-calls-step-action': 'remove-window' }),
  ])])
  const extra = el('div', { 'data-calls-step-element': 'extra' }, [select('extra-start', ''), select('extra-end', '')])
  const timezone = select('timezone', '')
  const root = el('div', { 'data-calls-step': 'root', 'data-calls-step-context': context }, [
    free.row, paid.row,
    el('div', { 'data-calls-step-element': 'days' }, [1, 2, 3, 4, 5, 6, 0].map(day)),
    el('div', { 'data-calls-step-element': 'extra-days' }),
    windows, extra, timezone,
    el('p', { 'data-calls-step-element': 'error' }),
    el('span', { 'data-calls-step-output': 'timezone-now' }),
  ])
  root.ownerDocument = { defaultView: { location: { pathname }, ...viewExtras }, createElement: (tag) => el(tag) }
  extra.hidden = true
  return { root, free, paid, description, title, price, requiredTag, windows, extra, timezone, api: mount(root) }
}

test('to12h turns saved 24 h times into editor times and passes editor times through', () => {
  assert.equal(to12h('09:00'), '9:00 AM')
  assert.equal(to12h('00:30'), '12:30 AM')
  assert.equal(to12h('12:00'), '12:00 PM')
  assert.equal(to12h('18:30'), '6:30 PM')
  assert.equal(to12h('9:00 AM'), '9:00 AM')
  assert.equal(to12h('24:00'), '')
  assert.equal(to12h(''), '')
  assert.equal(to12h(null), '')
})

test('load fills timezone, days, every window, extra days and both call rows, then reads back the same hours', () => {
  const page = editPage()
  page.api.load({
    timezone: 'Asia/Manila',
    days: [1, 3, 5],
    windows: [{ start: '09:00', end: '12:00' }, { start: '13:00', end: '17:30' }],
    extras: [{ days: [6], start: '10:00', end: '14:00' }],
    free: { enabled: true, description: 'Intro chat' },
    paid: { enabled: true, title: 'Strategy call', price: 150 },
  })
  assert.deepEqual(page.api.read(), {
    timezone: 'Asia/Manila',
    days: [1, 3, 5],
    windows: [{ start: '9:00 AM', end: '12:00 PM' }, { start: '1:00 PM', end: '5:30 PM' }],
    extras: [{ days: [6], start: '10:00 AM', end: '2:00 PM' }],
  })
  assert.equal(page.api.validate(), '')
  assert.equal(page.free.toggle.checked, true)
  assert.equal(page.description.value, 'Intro chat')
  assert.equal(page.free.panel.hidden, false)
  assert.equal(page.paid.toggle.checked, true)
  assert.equal(page.title.value, 'Strategy call')
  assert.equal(page.price.value, '150')
  assert.equal(page.paid.panel.hidden, false)
  // Loaded rows keep the editor behaviour: a second remove button is enabled.
  const removes = page.windows.querySelectorAll('[data-calls-step-action="remove-window"]')
  assert.equal(removes.length, 2)
  assert.equal(removes[0].disabled, false)
})

test('load keeps authored hours when the state has none and hides extra hours when there are none', () => {
  const page = editPage()
  page.api.load({ extra: null, free: { enabled: false }, paid: { enabled: false } })
  assert.deepEqual(page.api.read().windows, [{ start: '9:00 AM', end: '6:00 PM' }])
  assert.deepEqual(page.api.read().days, [1])
  assert.equal(page.extra.hidden, true)
  assert.deepEqual(page.api.read().extras, [])
  assert.equal(page.free.panel.hidden, true)
  assert.equal(page.paid.panel.hidden, true)
  assert.equal(page.api.offerIntroCall(), false)
})

test('load adds an off-grid saved time and an unknown timezone as options instead of dropping them', () => {
  const page = editPage()
  page.api.load({ timezone: 'Etc/GMT+12', days: [2], windows: [{ start: '09:15', end: '17:45' }] })
  assert.equal(page.timezone.value, 'Etc/GMT+12')
  assert.deepEqual(page.api.read().windows, [{ start: '9:15 AM', end: '5:45 PM' }])
})

test('load fills the Paid row in Build Profile', () => {
  const page = buildProfileStep('/build-profile/consult-test')
  page.api.load({ paid: { enabled: true, title: 'x', price: 5 }, free: { enabled: false } })
  assert.equal(page.paid.toggle.checked, true)
  assert.equal(page.priceInput.value, '5')
  assert.equal(page.free.toggle.checked, false)
})

// Consult (Figma 30 Oct, JP 2026-11-16): the Consult Calls Form has a Required paid row and no switch.
test('Build Profile Consult without a paid switch sends paid-consulting-calls=yes and requires a price', () => {
  for (const path of ['/build-profile/consult-test', '/build-profile/consult']) {
    const page = buildProfileStep(path, { paidSwitch: false })
    const choices = page.paid.row.querySelectorAll('[name="paid-consulting-calls"]')
    assert.equal(choices.length, 1, path)
    assert.equal(choices[0].getAttribute('type'), 'hidden', path)
    assert.equal(choices[0].value, 'yes', path)
    page.api.setStatus({ stripe: 'ready' })
    page.priceInput.value = ''
    assert.equal(pressNext(page).message, 'Add a price for the consulting call.', path)
    page.priceInput.value = '0'
    assert.equal(pressNext(page).message, 'Use a price from $1 to $1,000.', path)
    page.priceInput.value = '150'
    assert.equal(pressNext(page).blocked, false, path)
  }
})

test('Build Profile Consult without a paid switch still needs Stripe after the price', () => {
  const page = buildProfileStep('/build-profile/consult-test', { paidSwitch: false })
  page.priceInput.value = '150'
  assert.equal(pressNext(page).message, 'Connect Stripe to continue.')
})

test('Full Profile without a paid switch does not require a price or add a paid choice', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidSwitch: false })
  assert.equal(page.paid.row.querySelectorAll('[name="paid-consulting-calls"]').length, 0)
  page.api.setStatus({ stripe: 'ready' })
  page.priceInput.value = ''
  assert.equal(pressNext(page).blocked, false)
})

test('Consult with a paid switch keeps the switch and adds no hidden choice', () => {
  const page = buildProfileStep('/build-profile/consult-test', { paidOn: false })
  assert.equal(page.paid.row.querySelectorAll('[name="paid-consulting-calls"]').length, 0)
  page.api.setStatus({ stripe: 'ready' })
  page.priceInput.value = ''
  assert.equal(pressNext(page).blocked, false)
})

test('a second mount on the same Consult root adds only one paid choice', () => {
  const page = buildProfileStep('/build-profile/consult-test', { paidSwitch: false })
  mount(page.root)
  assert.equal(page.paid.row.querySelectorAll('[name="paid-consulting-calls"]').length, 1)
})

// Kaeser 2026-11-18: Webflow draws a custom switch from `w--redirected-checked`
// on the sibling `.w-checkbox-input` and flips that class on each change event
// without reading `checked`. Before the fix, load() set only `checked`, so a
// saved-off free call drew as on (the authored default) and the next click
// turned it off while it looked on.
function webflowSwitch(toggle) {
  const row = toggle.parentElement
  const visual = new FakeElement('div', { class: 'w-checkbox-input calls-step_switch-track w--redirected-checked' })
  const label = new FakeElement('label', { class: 'w-checkbox' }, [visual])
  row.children = row.children.filter((child) => child !== toggle)
  label.appendChild(toggle)
  row.children.unshift(label)
  label.parentElement = row
  // What Webflow's form script does on a change event.
  toggle.flip = () => {
    toggle.checked = !toggle.checked
    visual.classList.toggle('w--redirected-checked', !visual.classList.contains('w--redirected-checked'))
  }
  return visual
}

test('load draws each Webflow switch to match the saved state, so the next click flips both together', () => {
  const page = editPage()
  const freeVisual = webflowSwitch(page.free.toggle)
  const paidVisual = webflowSwitch(page.paid.toggle)
  page.api.load({ free: { enabled: false }, paid: { enabled: false } })
  assert.equal(page.free.toggle.checked, false)
  assert.equal(freeVisual.classList.contains('w--redirected-checked'), false, 'a saved-off free call draws as off')
  assert.equal(paidVisual.classList.contains('w--redirected-checked'), false)
  page.free.toggle.flip()
  assert.equal(page.free.toggle.checked, true)
  assert.equal(freeVisual.classList.contains('w--redirected-checked'), true, 'after a click the look and the state agree')
  page.api.load({ free: { enabled: true }, paid: { enabled: true } })
  assert.equal(freeVisual.classList.contains('w--redirected-checked'), true)
  assert.equal(paidVisual.classList.contains('w--redirected-checked'), true)
})

test('a blocked Build Profile Next puts the message in the section that blocks and scrolls it into view', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { freeOn: true, paidOn: false })
  assert.equal(pressNext(page).message, 'Connect Stripe to continue.')
  const alert = page.root.querySelectorAll('p').find((node) => node.getAttribute('role') === 'alert')
  assert.equal(alert.parentElement, page.stripe, 'the Stripe message sits in the Stripe card')
  assert.equal(alert.scrolls.length, 1, 'and is scrolled into view')
  page.paid.toggle.checked = true
  page.api.setStatus({ stripe: 'ready' })
  assert.equal(pressNext(page).message, 'Add a price for the consulting call.')
  assert.equal(alert.parentElement, page.priceInput.parentElement, 'the price message moves next to the price')
  assert.equal(alert.scrolls.length, 2)
})

test('turning the paid call on scrolls its new fields into view', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: false })
  const panel = page.paid.row.querySelector('[data-call-settings-element="panel"]')
  page.paid.toggle.checked = true
  page.root.listeners.change.forEach((listener) => listener({ target: page.paid.toggle }))
  assert.equal(panel.hidden, false)
  assert.equal((panel.scrolls || []).length, 1)
  page.paid.toggle.checked = false
  page.root.listeners.change.forEach((listener) => listener({ target: page.paid.toggle }))
  assert.equal((panel.scrolls || []).length, 1, 'turning it off does not scroll')
})

// Kaeser 2026-11-26 ("the free call stays on but I can't open it"): an older
// page script hides [free-call-group] / [paid-call-group] wrappers with an
// inline display none and only shows them again on a change event.
function legacyGroup(page, service, name) {
  const group = new FakeElement('div', { [name]: '' })
  group.style.display = 'none'
  page[service].panel.appendChild(group)
  return group
}

test('loading a saved call on shows the fields an older script hid inside its panel', () => {
  const page = editPage()
  const freeGroup = legacyGroup(page, 'free', 'free-call-group')
  const paidGroup = legacyGroup(page, 'paid', 'paid-call-group')
  page.api.load({ free: { enabled: true }, paid: { enabled: false } })
  assert.equal(page.free.panel.hidden, false)
  assert.equal(freeGroup.style.display, '', 'the open Free panel shows its fields')
  assert.equal(page.paid.panel.hidden, true)
  assert.equal(paidGroup.style.display, 'none', 'a closed panel is left as it is')
})

test('an older script hiding fields inside an open panel later is undone; inside a closed panel it is kept', () => {
  let observed = null
  let options = null
  class FakeObserver {
    constructor(callback) { observed = callback }
    observe(target, opts) { options = { target, ...opts } }
  }
  const page = editPage('/starter-edit-profile-test', 'edit', { MutationObserver: FakeObserver })
  assert.equal(options.target, page.root)
  assert.equal(options.subtree, true)
  assert.deepEqual(options.attributeFilter, ['style'])
  page.api.load({ free: { enabled: true }, paid: { enabled: false } })
  const freeGroup = legacyGroup(page, 'free', 'free-call-group')
  const paidGroup = legacyGroup(page, 'paid', 'paid-call-group')
  observed([{ target: freeGroup }, { target: paidGroup }])
  assert.equal(freeGroup.style.display, '')
  assert.equal(paidGroup.style.display, 'none')
})

test('a Stripe account linked to another Starter shows the refusal in the Stripe card at once and blocks Next', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { freeOn: true })
  const conflict = 'This Stripe account is already linked to another Starter profile. Use a different Stripe account or contact The Starters.'
  page.api.setStatus({ stripeReason: 'account_owner_conflict' })
  const alert = page.root.querySelectorAll('p').find((node) => node.getAttribute('role') === 'alert')
  assert.equal(alert.textContent, conflict)
  assert.equal(alert.parentElement, page.stripe)
  assert.equal(alert.scrolls.length, 1)
  page.api.setStatus({ stripe: 'disconnected' })
  assert.equal(pressNext(page).message, conflict, 'a disconnected re-read keeps the reason')
  page.api.setStatus({ stripeReason: '' })
  assert.equal(alert.textContent, '', 'a new Stripe start clears it')
  assert.equal(pressNext(page).message, 'Connect Stripe to continue.')
  page.api.setStatus({ stripeReason: 'account_owner_conflict' })
  page.api.setStatus({ stripe: 'ready' })
  assert.equal(pressNext(page).blocked, false, 'a connected account wins over an old refusal')
})

test('the Stripe refusal is not shown on Edit Profile, where Stripe stays on the dashboard', () => {
  const page = editPage()
  page.api.setStatus({ stripeReason: 'account_owner_conflict' })
  assert.equal(page.root.querySelectorAll('p').some((node) => node.getAttribute('role') === 'alert'), false)
})

// Kaeser 2026-12-01: all 7 days in the main hours leave nothing for Additional days.
function allDaysPage() {
  const page = build()
  const days = page.root.querySelector('[data-calls-step-element="days"]')
  for (const n of [0, 3, 4, 5, 6]) days.appendChild(new FakeElement('button', { 'data-day': String(n), 'aria-pressed': 'false' }))
  const addExtra = new FakeElement('button', { 'data-calls-step-action': 'add-extra' })
  page.root.appendChild(addExtra)
  const note = () => page.root.querySelector('[data-calls-step-output="extra-note"]')
  const extra = () => page.root.querySelector('[data-calls-step-element="extra"]')
  return { ...page, addExtra, note, extra }
}

test('with all 7 days the visible Additional days button looks disabled, not only its display:contents wrapper (2026-12-02)', () => {
  const page = build()
  const days = page.root.querySelector('[data-calls-step-element="days"]')
  for (const n of [0, 3, 4, 5, 6]) days.appendChild(new FakeElement('button', { 'data-day': String(n), 'aria-pressed': 'false' }))
  const native = new FakeElement('button', {})
  const look = new FakeElement('div', { 'data-button-style': 'secondary' }, [new FakeElement('div', {}, [native])])
  const control = new FakeElement('div', { 'data-calls-step-action': 'add-extra' }, [look])
  page.root.appendChild(control)
  page.api.load({ days: [0, 1, 2, 3, 4, 5, 6] })
  assert.equal(look.style.opacity, '0.5')
  assert.equal(look.style.cursor, 'not-allowed')
  assert.equal(native.disabled, true)
  page.api.load({ days: [0, 1, 2, 3, 4, 5] })
  assert.equal(look.style.opacity, '')
  assert.equal(native.disabled, false)
})

test('with fewer than 7 days the all-days note is hidden and Additional days opens', () => {
  const page = allDaysPage()
  page.api.load({ days: [1, 2] })
  assert.equal(page.note().hidden, true)
  assert.equal(page.addExtra.disabled, false)
  page.addExtra.click()
  assert.equal(page.extra().hidden, false)
})

test('with all 7 days the note says why, and Additional days does not open', () => {
  const page = allDaysPage()
  page.api.load({ days: [0, 1, 2, 3, 4, 5, 6] })
  assert.equal(page.note().hidden, false)
  assert.equal(page.note().getAttribute('role'), 'status')
  assert.match(page.note().textContent, /All 7 days are in your hours above/)
  assert.equal(page.addExtra.disabled, true)
  assert.equal(page.addExtra.getAttribute('aria-disabled'), 'true')
  assert.equal(page.note().style.display, '')
  // a non-button control ignores `disabled`; the click guard still keeps it closed
  page.addExtra.disabled = false
  page.addExtra.click()
  assert.equal(page.extra().hidden, true)
})

test('the all-days note is hidden by inline display too, so a copied class cannot show it', () => {
  const page = allDaysPage()
  page.api.load({ days: [1, 2] })
  assert.equal(page.note().style.display, 'none')
})

test('with Additional days already open, picking all 7 days says to remove a day or Additional days', () => {
  const page = allDaysPage()
  page.api.load({ days: [1, 2], extra: { days: [3], start: '9:00 AM', end: '1:00 PM' } })
  assert.equal(page.extra().hidden, false)
  page.api.load({ days: [0, 1, 2, 3, 4, 5, 6] })
  assert.equal(page.note().hidden, false)
  assert.match(page.note().textContent, /Remove a day above, or remove Additional days/)
})

test('removing a day from the main hours hides the note and lets Additional days open', () => {
  const page = allDaysPage()
  page.api.load({ days: [0, 1, 2, 3, 4, 5, 6] })
  page.api.load({ days: [0, 1, 2, 3, 4, 5] })
  assert.equal(page.note().hidden, true)
  assert.equal(page.addExtra.disabled, false)
  page.addExtra.click()
  assert.equal(page.extra().hidden, false)
})

// JP 2026-12-01 (Kaeser): new Starters start in their own time zone, not the authored Manila placeholder.
function inBrowserZone(zone, run) {
  const Original = Intl.DateTimeFormat
  Intl.DateTimeFormat = function (...args) {
    const real = new Original(...args)
    return {
      resolvedOptions: () => ({ ...real.resolvedOptions(), timeZone: zone }),
      format: (date) => real.format(date),
      formatToParts: (date) => real.formatToParts(date),
    }
  }
  try { return run() } finally { Intl.DateTimeFormat = Original }
}

test('with no saved time zone the editor starts in the browser time zone, not the authored Manila option', () => {
  inBrowserZone('Asia/Dubai', () => {
    const page = build('/starter-edit-profile-test', 'edit', 'Asia/Manila')
    assert.equal(page.api.read().timezone, 'Asia/Dubai')
  })
})

// Jai 2026-12-02 ("to make it consistent, ideally, yes"): more than one
// Additional days block. The fixture matches the published pages: the day group
// and the remove button sit inside the block.
function blocksPage() {
  const el = (tag, attrs, children) => new FakeElement(tag, attrs, children)
  const select = (kind, value) => el('select', { 'data-calls-step-input': kind, value })
  const day = (n) => el('button', { 'data-day': String(n), 'aria-pressed': n === 1 ? 'true' : 'false' })
  const extra = el('div', { 'data-calls-step-element': 'extra', id: 'calls-extra' }, [
    el('div', { 'data-calls-step-action': 'remove-extra' }, [el('div', { 'data-button-style': 'link' })]),
    el('div', { 'data-calls-step-element': 'extra-days' }),
    select('extra-start', ''), select('extra-end', ''),
  ])
  const addExtra = el('button', { 'data-calls-step-action': 'add-extra' })
  const root = el('div', { 'data-calls-step': 'root', 'data-calls-step-context': 'edit' }, [
    el('div', { 'data-calls-step-element': 'days' }, [1, 2, 3, 4, 5, 6, 0].map(day)),
    el('div', { 'data-calls-step-element': 'windows' }, [el('div', { 'data-calls-step-element': 'window' }, [
      select('window-start', '9:00 AM'), select('window-end', '6:00 PM'), el('button', { 'data-calls-step-action': 'remove-window' }),
    ])]),
    el('div', {}, [addExtra]),
    extra,
    el('p', { 'data-calls-step-element': 'error' }),
    select('timezone', ''),
    el('span', { 'data-calls-step-output': 'timezone-now' }),
  ])
  root.ownerDocument = { defaultView: { location: { pathname: '/starter-edit-profile-test' } }, createElement: (tag) => el(tag) }
  extra.hidden = true
  const api = mount(root)
  const blocks = () => root.querySelectorAll('[data-calls-step-element="extra"]').filter((block) => !block.hidden)
  const dayIn = (block, n) => block.querySelector('[data-calls-step-element="extra-days"]').querySelector('[data-day="' + n + '"]')
  const note = () => root.querySelector('[data-calls-step-output="extra-note"]')
  return { root, api, extra, addExtra, blocks, dayIn, note }
}

test('Add additional days adds a second block and stays visible, like Add window', () => {
  const page = blocksPage()
  page.addExtra.click()
  assert.equal(page.blocks().length, 1)
  assert.equal(page.addExtra.hidden, false)
  page.dayIn(page.blocks()[0], 6).click()
  page.addExtra.click()
  assert.equal(page.blocks().length, 2)
  page.dayIn(page.blocks()[1], 0).click()
  assert.deepEqual(page.api.read().extras, [
    { days: [6], start: '9:00 AM', end: '1:00 PM' },
    { days: [0], start: '9:00 AM', end: '1:00 PM' },
  ])
  assert.equal(page.api.validate(), '')
  assert.equal(page.blocks()[1].getAttribute('id'), null, 'a copy has no duplicate id')
})

test('a day is in one place only: main hours or one block', () => {
  const page = blocksPage()
  page.api.load({ days: [1, 2], extras: [{ days: [6], start: '10:00', end: '14:00' }, { days: [0], start: '08:00', end: '09:00' }] })
  const [first, second] = page.blocks()
  assert.equal(page.dayIn(first, 1).disabled, true, 'main day')
  assert.equal(page.dayIn(first, 0).disabled, true, 'taken by block 2')
  assert.equal(page.dayIn(second, 6).disabled, true, 'taken by block 1')
  assert.equal(page.dayIn(second, 3).disabled, false)
  page.dayIn(second, 6).click()
  assert.deepEqual(page.api.read().extras[1].days, [0], 'a disabled day does not toggle')
})

test('load shows every saved block and reads them back; an empty list removes them', () => {
  const page = blocksPage()
  const extras = [
    { days: [3], start: '10:00', end: '14:00' },
    { days: [4, 5], start: '08:00', end: '09:30' },
    { days: [0], start: '13:00', end: '15:00' },
  ]
  page.api.load({ days: [1, 2], extras })
  assert.equal(page.blocks().length, 3)
  assert.deepEqual(page.api.read().extras, [
    { days: [3], start: '10:00 AM', end: '2:00 PM' },
    { days: [4, 5], start: '8:00 AM', end: '9:30 AM' },
    { days: [0], start: '1:00 PM', end: '3:00 PM' },
  ])
  page.api.load({ extras: [] })
  assert.equal(page.blocks().length, 0)
  assert.equal(page.extra.hidden, true)
  assert.deepEqual(page.api.read().extras, [])
})

test('removing block 1 keeps block 2 as the only block; removing that one closes Additional days', () => {
  const page = blocksPage()
  page.api.load({ days: [1], extras: [{ days: [6], start: '10:00', end: '14:00' }, { days: [0], start: '08:00', end: '09:00' }] })
  page.blocks()[0].querySelector('[data-button-style]').click()
  assert.deepEqual(page.api.read().extras, [{ days: [0], start: '8:00 AM', end: '9:00 AM' }])
  assert.equal(page.blocks().length, 1)
  page.blocks()[0].querySelector('[data-calls-step-action="remove-extra"]').click()
  assert.deepEqual(page.api.read().extras, [])
  assert.equal(page.extra.hidden, true)
})

test('removing a copied block removes only that block', () => {
  const page = blocksPage()
  page.api.load({ days: [1], extras: [{ days: [6], start: '10:00', end: '14:00' }, { days: [0], start: '08:00', end: '09:00' }, { days: [3], start: '08:00', end: '09:00' }] })
  page.blocks()[1].querySelector('[data-calls-step-action="remove-extra"]').click()
  assert.deepEqual(page.api.read().extras.map((block) => block.days), [[6], [3]])
})

test('when the main hours and the blocks use every day, Add additional days is off and the note says why', () => {
  const page = blocksPage()
  page.api.load({ days: [1, 2, 3, 4, 5], extras: [{ days: [6], start: '10:00', end: '14:00' }, { days: [0], start: '08:00', end: '09:00' }] })
  assert.equal(page.addExtra.disabled, true)
  assert.equal(page.note().hidden, false)
  assert.match(page.note().textContent, /Every day already has hours/)
  page.addExtra.disabled = false
  page.addExtra.click()
  assert.equal(page.blocks().length, 2, 'the click guard adds no block')
  page.blocks()[1].querySelector('[data-calls-step-action="remove-extra"]').click()
  assert.equal(page.addExtra.disabled, false)
  assert.equal(page.note().hidden, true)
})

test('a second block with no day picked blocks the save message like the first', () => {
  const page = blocksPage()
  page.api.load({ days: [1], extras: [{ days: [6], start: '10:00', end: '14:00' }] })
  page.addExtra.click()
  assert.equal(page.api.validate(), 'Pick at least one day.')
  assert.equal(validateHours({ days: [1], windows: [{ start: '9:00 AM', end: '5:00 PM' }], extras: [{ days: [6], start: '2:00 PM', end: '1:00 PM' }] }),
    'A window has to end after it starts.')
})

test('a legacy single extra still loads into block 1', () => {
  const page = blocksPage()
  page.api.load({ days: [1], extra: { days: [6], start: '10:00', end: '14:00' } })
  assert.deepEqual(page.api.read().extras, [{ days: [6], start: '10:00 AM', end: '2:00 PM' }])
})

test('a saved time zone still wins over the browser time zone', () => {
  inBrowserZone('Asia/Dubai', () => {
    const page = build('/starter-edit-profile-test', 'edit', 'Asia/Manila')
    page.api.load({ timezone: 'Asia/Manila' })
    assert.equal(page.api.read().timezone, 'Asia/Manila')
  })
})

// Jai 2026-12-09: a bad paid title or price must show at the field, not as a
// general error at the final submit.
const { priceMessage, titleMessage } = require('./profile-calls-step')

function fire(page, type, target) {
  for (let node = target; node; node = node.parentElement) {
    (node.listeners[type] || []).forEach((listener) => listener({ target, preventDefault() {}, stopImmediatePropagation() {} }))
  }
}
const titleInput = (page) => page.paid.row.querySelector('[data-call-settings-input="title"]')
const fieldNote = (page, name) => page.root.querySelectorAll('p')
  .find((node) => node.getAttribute('data-calls-step-field') === name)

test('paid price and title rules match the submit writer', () => {
  assert.equal(priceMessage(''), 'Add a price for the consulting call.')
  assert.equal(priceMessage('100.00'), 'Use whole dollars, with no cents (for example 100).')
  assert.equal(priceMessage('100.'), 'Use whole dollars, with no cents (for example 100).')
  assert.equal(priceMessage('$100'), 'Use numbers only for the price (for example 100).')
  assert.equal(priceMessage('0'), 'Use a price from $1 to $1,000.')
  assert.equal(priceMessage('1001'), 'Use a price from $1 to $1,000.')
  assert.equal(priceMessage(' 1000 '), '')
  assert.equal(priceMessage('1'), '')
  assert.equal(titleMessage(''), '')
  assert.equal(titleMessage('  '), '')
  assert.equal(titleMessage('ab'), 'Use a call title of 3 to 140 characters.')
  assert.equal(titleMessage('abc'), '')
  assert.equal(titleMessage('x'.repeat(140)), '')
  assert.equal(titleMessage('x'.repeat(141)), 'Use a call title of 3 to 140 characters.')
})

test('Build Profile shows a price message under the field when the Starter leaves it', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  assert.equal(page.priceInput.getAttribute('inputmode'), 'numeric')
  page.priceInput.value = '100.00'
  fire(page, 'focusout', page.priceInput)
  const note = fieldNote(page, 'price')
  assert.equal(note.textContent, 'Use whole dollars, with no cents (for example 100).')
  assert.equal(note.hidden, false)
  assert.equal(page.priceInput.getAttribute('aria-invalid'), 'true')
  page.priceInput.value = '100'
  fire(page, 'input', page.priceInput)
  assert.equal(note.hidden, true)
  assert.equal(page.priceInput.getAttribute('aria-invalid'), 'false')
})

test('Build Profile keeps the price marked invalid after wf-validate handles the same focusout, and links its message', async () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  page.priceInput.setAttribute('aria-describedby', 'price-help')
  // The page's wf-validate.js listens on the form, above the step, and paints
  // aria-invalid from its own rules after the step's focusout handler.
  let top = page.root
  while (top.parentElement) top = top.parentElement
  top.addEventListener('focusout', (event) => event.target.setAttribute('aria-invalid', 'false'))
  page.priceInput.value = '100.00'
  fire(page, 'focusout', page.priceInput)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.priceInput.getAttribute('aria-invalid'), 'true')
  const note = fieldNote(page, 'price')
  assert.deepEqual(page.priceInput.getAttribute('aria-describedby').split(' '), ['price-help', note.getAttribute('id')])
  page.priceInput.value = '100'
  fire(page, 'focusout', page.priceInput)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.priceInput.getAttribute('aria-invalid'), 'false')
})

test('Build Profile links the price to its message again after wf-validate replaces aria-describedby', async () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  page.priceInput.setAttribute('aria-describedby', 'price-help')
  // wf-validate.js (adoptError) points an empty required field at its own
  // message, replacing aria-describedby, after the step's focusout handler.
  let top = page.root
  while (top.parentElement) top = top.parentElement
  top.addEventListener('focusout', (event) => {
    event.target.setAttribute('aria-invalid', String(!event.target.value))
    if (!event.target.value) event.target.setAttribute('aria-describedby', 'wf-validate-error-2')
  })
  page.priceInput.value = ''
  fire(page, 'focusout', page.priceInput)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const note = fieldNote(page, 'price')
  assert.deepEqual(page.priceInput.getAttribute('aria-describedby').split(' '), ['wf-validate-error-2', note.getAttribute('id')])
  // wf-validate replaces it again; then the Starter types 100.00.
  page.priceInput.setAttribute('aria-describedby', 'wf-validate-error-2')
  page.priceInput.value = '100.00'
  fire(page, 'input', page.priceInput)
  assert.equal(note.hidden, false)
  assert.deepEqual(page.priceInput.getAttribute('aria-describedby').split(' '), ['wf-validate-error-2', note.getAttribute('id')])
  fire(page, 'focusout', page.priceInput)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.priceInput.getAttribute('aria-invalid'), 'true')
  assert.deepEqual(page.priceInput.getAttribute('aria-describedby').split(' '), ['wf-validate-error-2', note.getAttribute('id')])
})

test('Build Profile keeps the price marked invalid while typing after wf-validate repaints on input', async () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  // wf-validate.js listens for input on the form, above the step, and sets
  // aria-invalid from native validity (150.00 is valid for step=1) after the
  // step's input handler.
  let top = page.root
  while (top.parentElement) top = top.parentElement
  const repaint = (event) => event.target.setAttribute('aria-invalid', 'false')
  top.addEventListener('focusout', repaint)
  top.addEventListener('input', repaint)
  page.priceInput.value = '150'
  fire(page, 'focusout', page.priceInput)
  await new Promise((resolve) => setTimeout(resolve, 0))
  page.priceInput.value = '150.00'
  fire(page, 'input', page.priceInput)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const note = fieldNote(page, 'price')
  assert.equal(note.hidden, false)
  assert.equal(page.priceInput.getAttribute('aria-invalid'), 'true')
  assert.ok(page.priceInput.getAttribute('aria-describedby').split(' ').includes(note.getAttribute('id')))
  page.priceInput.value = '150'
  fire(page, 'input', page.priceInput)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(note.hidden, true)
  assert.equal(page.priceInput.getAttribute('aria-invalid'), 'false')
})

test('Build Profile shows no field message before the Starter leaves the field', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  page.priceInput.value = '1'
  fire(page, 'input', page.priceInput)
  page.priceInput.value = '1.'
  fire(page, 'input', page.priceInput)
  assert.equal(fieldNote(page, 'price'), undefined)
})

test('Build Profile shows a title message under the field and Continue blocks a short title', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  page.api.setStatus({ stripe: 'ready' })
  page.priceInput.value = '100'
  titleInput(page).value = 'ab'
  fire(page, 'focusout', titleInput(page))
  assert.equal(fieldNote(page, 'title').textContent, 'Use a call title of 3 to 140 characters.')
  const result = pressNext(page)
  assert.deepEqual(result, { blocked: true, message: 'Use a call title of 3 to 140 characters.' })
  // The Continue message replaces the field note, so the text shows once.
  assert.equal(fieldNote(page, 'title').hidden, true)
  titleInput(page).value = 'Strategy call'
  fire(page, 'input', titleInput(page))
  assert.equal(pressNext(page).blocked, false)
})

test('Build Profile checks the title only when the paid call is on', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { freeOn: true, paidOn: false })
  page.api.setStatus({ stripe: 'ready' })
  titleInput(page).value = 'ab'
  fire(page, 'focusout', titleInput(page))
  assert.equal(pressNext(page).blocked, false)
  assert.equal(fieldNote(page, 'title'), undefined)
})

test('Build Profile Continue checks the price before the title', () => {
  const page = buildProfileStep('/build-profile/full-profile-test', { paidOn: true })
  page.api.setStatus({ stripe: 'ready' })
  page.priceInput.value = '100.00'
  titleInput(page).value = 'ab'
  assert.equal(pressNext(page).message, 'Use whole dollars, with no cents (for example 100).')
  page.priceInput.value = '100'
  assert.equal(pressNext(page).message, 'Use a call title of 3 to 140 characters.')
})

test('Edit Profile gets no inline paid field messages from the calls step', () => {
  const { root, title } = build('/starter-edit-profile-test', 'edit')
  title.value = 'ab'
  ;(root.listeners.focusout || []).forEach((listener) => listener({ target: title }))
  assert.equal(root.querySelectorAll('p').some((node) => node.getAttribute('data-calls-step-output') === 'field-error'), false)
})

// Kaeser 2026-12-29: a Consult Starter could not turn on the paid call in Edit
// Profile. The page hides the Consult switch, and nothing turned the call on.
const savedProfile = (type) => ({ type, last_update: 1798483937, data: {} })

test('Edit Profile, Consult profile with no paid call: the paid call is on, its fields show and the Required tag shows', () => {
  const page = editPage('/starter-edit-profile', 'edit', { activeProfile: savedProfile('consult') })
  // What an older page script leaves while the switch is off.
  page.price.disabled = true
  page.title.disabled = true
  page.api.load({ free: { enabled: false, description: '' }, paid: { enabled: false } })
  assert.equal(page.paid.toggle.checked, true, 'the hidden switch is on, so the save writer creates the paid call')
  assert.equal(page.paid.toggle.disabled, true, 'Consult cannot turn the required call off')
  assert.equal(page.paid.panel.hidden, false, 'title and price are visible')
  assert.equal(page.price.disabled, false)
  assert.equal(page.title.disabled, false)
  assert.equal(page.requiredTag.hidden, false)
})

test('Edit Profile, Consult profile with a paid call: the saved title and price stay', () => {
  const page = editPage('/starter-edit-profile', 'edit', { activeProfile: savedProfile('consult') })
  page.api.load({ paid: { enabled: true, title: 'Strategy call', price: 150 } })
  assert.equal(page.paid.toggle.checked, true)
  assert.equal(page.title.value, 'Strategy call')
  assert.equal(page.price.value, '150')
  assert.equal(page.paid.panel.hidden, false)
})

test('Edit Profile, Full profile: the paid switch keeps the saved state and the Required tag stays hidden', () => {
  const page = editPage('/starter-edit-profile', 'edit', { activeProfile: savedProfile('full') })
  page.api.load({ paid: { enabled: false } })
  assert.equal(page.paid.toggle.checked, false)
  assert.notEqual(page.paid.toggle.disabled, true)
  assert.equal(page.paid.panel.hidden, true)
  assert.equal(page.requiredTag.hidden, true)
})

test('Edit Profile: the Consult rule waits for the saved profile, not the empty placeholder', () => {
  const timers = []
  const view = { activeProfile: { type: 'consult', last_update: null, data: {} }, setTimeout: (fn) => { timers.push(fn); return timers.length } }
  const page = editPage('/starter-edit-profile', 'edit', view)
  page.api.load({ paid: { enabled: false } })
  assert.equal(page.paid.toggle.checked, false, 'the placeholder type is not the saved type')
  assert.equal(page.requiredTag.hidden, true)
  assert.ok(timers.length > 0, 'the editor waits for the saved profile')
  // The profile loader replaces the placeholder (canonical-profile-loader.js).
  page.root.ownerDocument.defaultView.activeProfile = savedProfile('consult')
  timers.shift()()
  assert.equal(page.paid.toggle.checked, true)
  assert.equal(page.paid.panel.hidden, false)
  assert.equal(page.requiredTag.hidden, false)
})

test('Build Profile and onboarding do not read the Edit Profile type', () => {
  const page = editPage('/starter-onboarding-v2', 'onboarding', { activeProfile: savedProfile('consult') })
  page.api.load({ paid: { enabled: false } })
  assert.notEqual(page.paid.toggle.checked, true)
  assert.equal(page.requiredTag.hidden, true)
})
