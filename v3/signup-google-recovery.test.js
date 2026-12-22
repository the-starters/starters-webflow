const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, 'signup-google-recovery.js'), 'utf8')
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

function page({ userAgent = 'Safari', tracker = true } = {}) {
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
  const context = vm.createContext({ window, document: { createElement: () => new Node() } })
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
