const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, 'signup-google-recovery.js'), 'utf8')
const HINT = 'In the Facebook app, sign-up works best with the email form.'
const FACEBOOK_IOS = 'Mobile/22G86 [FBAN/FBIOS;FBAV/530.0]'
const COPY = 'Google sign-up did not finish. Try again or use the email form.'

class Node {
  constructor(attributes = {}) {
    this.attributes = attributes
    this.children = []
    this.parentNode = null
    this.style = {}
    this.textContent = ''
  }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  hasAttribute(name) { return name in this.attributes }
  get previousElementSibling() {
    const siblings = this.parentNode.children
    return siblings[siblings.indexOf(this) - 1] || null
  }
  get nextSibling() {
    const siblings = this.parentNode.children
    return siblings[siblings.indexOf(this) + 1] || null
  }
  insertBefore(node, before) {
    const index = before ? this.children.indexOf(before) : this.children.length
    this.children.splice(index, 0, node)
    node.parentNode = this
  }
  removeChild(node) {
    this.children.splice(this.children.indexOf(node), 1)
    node.parentNode = null
  }
  closest(selector) {
    if (selector !== '[data-ms-auth-provider="google"]') throw new Error(`unexpected ${selector}`)
    for (let node = this; node; node = node.parentNode) {
      if (node.attributes['data-ms-auth-provider'] === 'google') return node
    }
    return null
  }
  scrollIntoView() { this.scrolled = true }
}

function page({ userAgent = 'Safari', tracker = true, formType = 'signup' } = {}) {
  const listeners = {}
  const events = []
  const form = new Node()
  const email = new Node()
  const button = new Node({ 'data-ms-auth-provider': 'google' })
  const label = new Node()
  const footer = new Node()
  for (const node of [email, button, footer]) form.insertBefore(node, null)
  button.insertBefore(label, null)
  const window = {
    navigator: { userAgent },
    addEventListener(type, listener) { (listeners[type] ||= []).push(listener) },
  }
  if (tracker) window.StartersTrack = { track: (name, props) => events.push([name, { ...props }]) }
  const context = vm.createContext({ window, document: {
    createElement: () => new Node(),
    querySelectorAll(selector) {
      const match = selector.match(/^form\[data-ms-form="(\w+)"\] \[data-ms-auth-provider="google"\]$/)
      if (!match) throw new Error(`unexpected ${selector}`)
      return match[1] === formType ? [button] : []
    },
  } })
  const boot = () => vm.runInContext(source, context)
  boot()
  const fire = (type, event = {}) => (listeners[type] || []).forEach((listener) => listener(event))
  return {
    boot, button, email, events, footer, form,
    click: (target) => fire('click', { target }),
    clickGoogle: () => fire('click', { target: label }),
    submit: () => fire('submit'),
    popup: (detail) => fire('memberstack:popup', {
      detail: { status: 'closed', action: 'signup', provider: 'google', ...detail },
    }),
    hints: () => form.children.filter((node) => node.textContent === HINT),
    messages: () => form.children.filter((node) => node.textContent === COPY),
  }
}

test('a closed Google window shows one line directly under the button', () => {
  const view = page()
  view.clickGoogle()
  assert.equal(view.messages().length, 0)
  view.popup()
  const [line] = view.messages()
  assert.deepEqual(view.form.children, [view.email, view.button, line, view.footer])
  assert.equal(line.attributes.role, 'alert')
  assert.equal(line.scrolled, true)
})

test('a blocked window gets the same next step and its own status', () => {
  const view = page()
  view.clickGoogle()
  view.popup({ status: 'blocked' })
  assert.equal(view.messages().length, 1)
  assert.equal(view.events[0][1].popup_status, 'blocked')
})

test('a second try and an email submit both remove the line', () => {
  const view = page()
  view.clickGoogle()
  view.popup()
  view.clickGoogle()
  assert.equal(view.messages().length, 0)
  view.popup()
  assert.equal(view.messages().length, 1)
  view.submit()
  assert.equal(view.messages().length, 0)
})

test('a click elsewhere keeps the line', () => {
  const view = page()
  view.clickGoogle()
  view.popup()
  view.click(view.email)
  assert.equal(view.messages().length, 1)
})

test('repeated events and a second script copy never stack lines', () => {
  const view = page()
  view.boot()
  view.clickGoogle()
  view.popup()
  view.popup()
  assert.equal(view.messages().length, 1)
  assert.equal(view.events.length, 2)
})

test('login, connect, other providers and other statuses are ignored', () => {
  const view = page()
  view.clickGoogle()
  view.popup({ action: 'login' })
  view.popup({ action: 'connect' })
  view.popup({ provider: 'facebook' })
  view.popup({ status: 'opened' })
  assert.equal(view.messages().length, 0)
  assert.deepEqual(view.events, [])
})

test('the event carries only the provider, status and in-app browser name', () => {
  const cases = {
    'Mobile/22G86 [FBAN/FBIOS;FBAV/530.0]': 'facebook',
    'Chrome/156 Mobile Safari/537.36 [FB_IAB/FB4A;]': 'facebook',
    'Mobile/22G86 Instagram 390.0.0.0': 'instagram',
    'Version/18.6 Mobile/15E148 Safari/604.1': 'none',
  }
  for (const [userAgent, name] of Object.entries(cases)) {
    const view = page({ userAgent })
    view.clickGoogle()
    view.popup()
    assert.deepEqual(view.events, [['signup_provider_unfinished', {
      provider: 'google', popup_status: 'closed', in_app_browser: name,
    }]])
  }
})

test('the line still shows when analytics is not on the page', () => {
  const view = page({ tracker: false })
  view.clickGoogle()
  view.popup()
  assert.equal(view.messages().length, 1)
})

test('the Facebook app gets one hint directly above the Google button, before any tap', () => {
  for (const userAgent of [FACEBOOK_IOS, 'Chrome/156 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/530.0]']) {
    const view = page({ userAgent })
    view.boot()
    const [hint] = view.hints()
    assert.deepEqual(view.form.children, [view.email, hint, view.button, view.footer])
    assert.deepEqual(view.events, [])
  }
})

test('browsers other than the Facebook app get no hint', () => {
  for (const userAgent of [
    'Version/18.6 Mobile/15E148 Safari/604.1',
    'Chrome/156 Mobile Safari/537.36',
    'Mobile/22G86 Instagram 390.0.0.0',
    'Mobile/22G86 [FBAN/MessengerForiOS;FBAV/530.0]',
    'Chrome/156 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/530.0]',
  ]) assert.equal(page({ userAgent }).hints().length, 0, userAgent)
})

test('a login form gets no hint in the Facebook app', () => {
  assert.equal(page({ userAgent: FACEBOOK_IOS, formType: 'login' }).hints().length, 0)
})

test('the hint stays when the closed-window line shows and is removed', () => {
  const view = page({ userAgent: FACEBOOK_IOS })
  view.clickGoogle()
  view.popup()
  assert.equal(view.hints().length, 1)
  assert.equal(view.messages().length, 1)
  view.submit()
  assert.equal(view.hints().length, 1)
  assert.equal(view.messages().length, 0)
})
