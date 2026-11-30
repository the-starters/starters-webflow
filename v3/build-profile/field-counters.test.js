const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, 'field-counters.js'), 'utf8')

// Small fake DOM: the authored counter group is
// <div class="form_input-wr"><textarea class="with-count" maxlength="60">
// <div class="form_input_count"><span class="count-input">00</span>/60</div></div>
class TextNode {
  constructor(value) { this.nodeType = 3; this.nodeValue = value }
}

class FakeElement {
  constructor(tag, attrs = {}) {
    this.nodeType = 1
    this.tagName = tag.toUpperCase()
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.parentElement = null
    this.nextSibling = null
    this.listeners = {}
    this.textContent = ''
    this.value = ''
    this.dataset = {}
    this.selectionStart = 0
    this.selectionEnd = 0
    this.observers = []
  }
  get classList() {
    const names = () => String(this.getAttribute('class') || '').split(/\s+/).filter(Boolean)
    return {
      contains: (name) => names().includes(name),
      add: (name) => { if (!names().includes(name)) this.setAttribute('class', [...names(), name].join(' ')) },
    }
  }
  get maxLength() {
    const value = this.getAttribute('maxlength')
    return value === null ? -1 : Number(value)
  }
  set maxLength(value) { this.setAttribute('maxlength', value) }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null }
  hasAttribute(name) { return this.attrs.has(name) }
  setAttribute(name, value) {
    this.attrs.set(name, String(value))
    for (const { callback, filter } of this.observers) {
      if (!filter || filter.includes(name)) callback([{ type: 'attributes', attributeName: name }])
    }
  }
  append(...nodes) {
    let previous = this.children[this.children.length - 1] || null
    for (const node of nodes) {
      if (previous) previous.nextSibling = node
      node.parentElement = this
      this.children.push(node)
      previous = node
    }
  }
  descendants() {
    return this.children.filter((c) => c.nodeType === 1).flatMap((c) => [c, ...c.descendants()])
  }
  matches(selector) {
    return selector.split(',').some((part) => {
      const s = part.trim()
      const tag = s.match(/^[a-z]+/)
      const cls = [...s.matchAll(/\.([\w-]+)/g)].map((m) => m[1])
      const nots = [...s.matchAll(/:not\(\.([\w-]+)\)/g)].map((m) => m[1])
      const attrs = [...s.matchAll(/\[([\w-]+)\]/g)].map((m) => m[1])
      const positive = cls.filter((c) => !nots.includes(c))
      return (!tag || this.tagName === tag[0].toUpperCase())
        && positive.every((c) => this.classList.contains(c))
        && nots.every((c) => !this.classList.contains(c))
        && attrs.every((a) => this.hasAttribute(a))
    })
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) }
  dispatchEvent(event) { (this.listeners[event.type] || []).forEach((l) => l(event)) }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end }
}

function group(maxlength, labelText = '/' + maxlength) {
  const wrapper = new FakeElement('div', { class: 'form_input-wr' })
  const input = new FakeElement('textarea', { class: 'form_input with-count', maxlength: String(maxlength) })
  const count = new FakeElement('div', { class: 'form_input_count' })
  const span = new FakeElement('span', { class: 'count-input' })
  span.textContent = '00'
  const label = new TextNode(labelText)
  count.append(span, label)
  wrapper.append(input, count)
  return { wrapper, input, span, label }
}

function boot(groups) {
  const body = new FakeElement('body')
  body.append(...groups.map((g) => g.wrapper))
  const all = (root) => (root || body).descendants()
  const context = {
    qs: (selector, root) => all(root).find((el) => el.matches(selector)) || null,
    qsa: (selector, root) => all(root).filter((el) => el.matches(selector)),
    Event: class { constructor(type) { this.type = type } },
    MutationObserver: class {
      constructor(callback) { this.callback = callback }
      observe(target, options) { target.observers.push({ callback: this.callback, filter: options.attributeFilter }) }
    },
  }
  vm.runInNewContext(source, context)
  return context
}

function typeChar(input, char) {
  const event = { type: 'beforeinput', inputType: 'insertText', data: char, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
  input.selectionStart = input.selectionEnd = input.value.length
  input.dispatchEvent(event)
  if (!event.defaultPrevented) {
    input.value += char
    input.dispatchEvent({ type: 'input' })
  }
  return !event.defaultPrevented
}

test('the max label follows a maxlength set after the counter started', () => {
  const free = group(60)
  boot([free])
  assert.equal(free.label.nodeValue, '/60')

  free.input.setAttribute('maxlength', '140')
  assert.equal(free.label.nodeValue, '/140')
})

test('typing is limited by the current maxlength, not the one at start', () => {
  const free = group(60)
  boot([free])
  free.input.maxLength = 140
  free.input.value = 'a'.repeat(139)
  assert.equal(typeChar(free.input, 'b'), true)
  assert.equal(free.input.value.length, 140)
  assert.equal(typeChar(free.input, 'c'), false)
  assert.equal(free.span.textContent, '140')
})

test('paste is trimmed to the current maxlength', () => {
  const paid = group(80)
  boot([paid])
  paid.input.maxLength = 140
  const event = {
    type: 'paste',
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    clipboardData: { getData: () => 'x'.repeat(200) },
  }
  paid.input.dispatchEvent(event)
  assert.equal(paid.input.value.length, 140)
  assert.equal(paid.span.textContent, '140')
})

test('a word counter keeps its authored label', () => {
  const words = group(5000, '/200')
  words.input.setAttribute('count-by-words', '')
  boot([words])
  words.input.value = 'one two three'
  words.input.dispatchEvent({ type: 'input' })
  assert.equal(words.span.textContent, '03')
  assert.equal(words.label.nodeValue, '/200')
})

test('a label that is not a "/number" text is left alone', () => {
  const custom = group(60, ' characters')
  boot([custom])
  custom.input.maxLength = 140
  custom.input.dispatchEvent({ type: 'input' })
  assert.equal(custom.label.nodeValue, ' characters')
})
