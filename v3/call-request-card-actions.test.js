const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const actions = require('./call-request-card-actions')
const adapterApi = require('./call-request-adapter')
const { createController: createScheduleController } = require('./messages-calls')

const { createController, install, hostAllowed, ACTIONS, TEXT, X_ICON, NOTE_ATTRIBUTE, DIALOG_ATTRIBUTE, CONFIRM_ATTRIBUTE, LAYER_ATTRIBUTE, NOTE_MS, CHECKING_MS, JOIN_EARLY_MS, NOTE_TOP_PX } = actions

const STAGING = 'the-starters-3-0.webflow.io'
const NOW = Date.parse('2026-12-15T21:45:00.000Z')
const START = '2026-12-17T16:00:00.000Z'
const CONVERSATION = 'dm_v1_shared_pair'

/* ------------------------------ a tiny DOM ------------------------------ */

class Node {
  constructor(doc, tagName, text) {
    this.ownerDocument = doc
    this.tagName = tagName ? String(tagName).toUpperCase() : '#text'
    this.attributes = new Map()
    this.children = []
    this.parentNode = null
    this.listeners = new Map()
    this.ownText = text === undefined ? '' : String(text)
    this.clientWidth = 0
    this.style = { position: '' }
    const node = this
    this.classList = {
      toggle(name, force) {
        const list = node.classNames().filter((item) => item !== name)
        if (force) list.push(name)
        node.setAttribute('class', list.join(' '))
        return Boolean(force)
      },
      contains: (name) => node.classNames().includes(name),
    }
  }

  classNames() {
    return (this.getAttribute('class') || '').split(/\s+/).filter(Boolean)
  }

  get disabled() {
    return this.hasAttribute('disabled')
  }

  set disabled(value) {
    if (value) this.setAttribute('disabled', '')
    else this.attributes.delete('disabled')
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value))
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null
  }

  hasAttribute(name) {
    return this.attributes.has(name)
  }

  appendChild(child) {
    if (child.parentNode) child.remove()
    child.parentNode = this
    this.children.push(child)
    return child
  }

  remove() {
    if (!this.parentNode) return
    const siblings = this.parentNode.children
    siblings.splice(siblings.indexOf(this), 1)
    this.parentNode = null
  }

  contains(other) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true
    return false
  }

  get textContent() {
    if (this.tagName === '#text') return this.ownText
    return this.ownText + this.children.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    this.children = []
    this.ownText = String(value)
  }

  matches(selector) {
    const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector)
    if (attr) return this.hasAttribute(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2])
    if (selector.startsWith('.')) return this.classNames().includes(selector.slice(1))
    return this.tagName === selector.toUpperCase()
  }

  closest(selector) {
    for (let node = this; node && node.tagName !== '#text'; node = node.parentNode) if (node.matches(selector)) return node
    return null
  }

  querySelectorAll(selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (child.tagName !== '#text' && child.matches(selector)) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(handler)
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) || []
    if (list.includes(handler)) list.splice(list.indexOf(handler), 1)
  }

  focus() {
    this.ownerDocument.activeElement = this
  }

  click() {
    if (this.disabled) return
    const event = { type: 'click', target: this }
    for (let node = this; node; node = node.parentNode) {
      for (const handler of (node.listeners.get('click') || []).slice()) handler(event)
    }
  }
}

function fakeDocument() {
  const doc = {
    listeners: new Map(),
    createElement: (tag) => new Node(doc, tag),
    createTextNode: (value) => new Node(doc, null, value),
    addEventListener(type, handler) {
      doc.listeners.set(type, (doc.listeners.get(type) || []).concat(handler))
    },
    removeEventListener(type, handler) {
      doc.listeners.set(type, (doc.listeners.get(type) || []).filter((item) => item !== handler))
    },
    key(key) {
      for (const handler of doc.listeners.get('keydown') || []) handler({ key })
    },
  }
  doc.head = new Node(doc, 'head')
  doc.body = new Node(doc, 'body')
  return doc
}

class FakeCustomEvent {
  constructor(type, init) {
    this.type = type
    this.detail = init && init.detail
    this.cancelable = Boolean(init && init.cancelable)
    this.defaultPrevented = false
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true
  }
}

/* ------------------------------ the page ------------------------------ */

function card(extra) {
  return Object.assign({
    type: 'call_request',
    requestId: 'req_c1',
    status: 'open',
    startUtc: START,
    closesUtc: new Date(Date.parse(START) - 24 * 3600 * 1000).toISOString(),
    starterTz: 'Europe/Berlin',
    brandTz: 'America/New_York',
    callTypes: 'free,paid',
  }, extra)
}

// The event TalkJS passes to onCustomMessageAction for a card button.
// Shaped as TalkJS's UI raises it on staging: the conversation sits on the
// message (message.conversation.id); there is no top-level conversation.
function actionEvent(action, custom) {
  return { action, params: {}, message: { id: 'msg_card_1', conversation: { id: CONVERSATION }, custom } }
}

/**
 * One page: the inbox, the window (with window events), the chooser
 * controller from messages-calls.js, and the adapter in the given mode.
 */
function page(options = {}) {
  const doc = fakeDocument()
  const container = new Node(doc, 'div')
  container.clientWidth = options.width || 1000
  const calls = { actions: new Map(), events: [], chooserOpens: 0, chooserChats: [], chooserArgs: [], sessions: 0, fetches: [], warnings: [], timers: [], cleared: [], tabs: [] }
  const windowListeners = new Map()
  const win = {
    location: { hostname: options.hostname || STAGING },
    document: doc,
    console: { warn: (line) => calls.warnings.push(line) },
    addEventListener(type, handler) {
      windowListeners.set(type, (windowListeners.get(type) || []).concat(handler))
    },
    removeEventListener(type, handler) {
      windowListeners.set(type, (windowListeners.get(type) || []).filter((item) => item !== handler))
    },
    dispatchEvent(event) {
      calls.events.push({ type: event.type, detail: event.detail })
      for (const handler of windowListeners.get(event.type) || []) handler(event)
      return !event.defaultPrevented
    },
    getComputedStyle: () => ({ position: 'static' }),
    // An empty tab: `url` is what it was opened with, then where it was sent.
    open(url, target) {
      if (options.popupBlocked) return null
      const tab = {
        url, target, opener: win, closed: false, document: { title: '', body: { textContent: '' } },
        location: { replace(next) { tab.url = next } },
        close() { tab.closed = true },
      }
      calls.tabs.push(tab)
      return tab
    },
  }
  // utils/posthog-track.js's window.StartersTrack (US-007), when given.
  if (options.tracker !== undefined) win.StartersTrack = options.tracker
  const inbox = {
    onCustomMessageAction(action, handler) {
      calls.actions.set(action, handler)
      return { unsubscribe() { calls.actions.delete(action) } }
    },
  }
  const chooser = options.calls ? options.calls : options.chooser === null ? null : {
    async openFor(...given) {
      calls.chooserOpens += 1
      calls.chooserChats.push(given[0])
      calls.chooserArgs.push(given)
      if (options.chooserGate) await options.chooserGate
      if (options.chooser === false) return 'unavailable'
      return options.chooser === undefined ? 'opened' : options.chooser
    },
  }
  const adapter = {
    ...adapterApi,
    // Client mode unless a test asks for another: it needs no backend. The
    // mode the page ships with has its own test ("as shipped").
    create: (createOptions) => adapterApi.create(Object.assign({}, createOptions, { mode: 'client' }, options.adapterOptions || {}, {
      getSession: async () => {
        calls.sessions += 1
        return null
      },
      getBearer: async () => 'bearer-1',
    }), {
      window: win,
      CustomEvent: FakeCustomEvent,
      now: () => NOW,
      hostname: options.hostname || STAGING,
      fetch: async (url, init) => {
        calls.fetches.push({ url, body: JSON.parse(init.body) })
        return options.serverFetch ? options.serverFetch(url, init) : { status: 500, ok: false, json: async () => ({}) }
      },
    }),
  }
  // US-007: the adapter's trackAction swapped (null: none at all).
  if (Object.prototype.hasOwnProperty.call(options, 'trackAction')) adapter.trackAction = options.trackAction
  const isCurrent = { value: true }
  const controller = (options.install ? install : createController)({
    inbox, role: options.role || 'brand', container, calls: chooser, isCurrent: () => isCurrent.value,
    ...(options.saveTimezone === undefined ? {} : { saveTimezone: options.saveTimezone }),
  }, {
    window: win,
    document: doc,
    adapter: options.adapter || adapter,
    now: () => NOW,
    setTimeout(fn, ms) {
      calls.timers.push({ fn, ms })
      return calls.timers.length
    },
    clearTimeout(id) {
      calls.cleared.push(id)
    },
  })
  return {
    controller, calls, container, doc, win, isCurrent,
    on(type, handler) {
      win.addEventListener(type, handler)
    },
    async press(action, custom) {
      const handler = calls.actions.get(action === 'book' ? ACTIONS.book : ACTIONS.decline)
      assert.ok(handler, 'no handler for ' + action)
      await handler(actionEvent(action === 'book' ? ACTIONS.book : ACTIONS.decline, custom))
      await settle()
    },
    note() {
      const node = container.querySelector('[' + NOTE_ATTRIBUTE + ']')
      return node ? node.querySelector('.cra-note-text').textContent : ''
    },
    dialog() {
      return container.querySelector('[' + DIALOG_ATTRIBUTE + ']')
    },
    // Runs the newest "Checking availability" timer, unless it was cancelled.
    waitedLong() {
      const index = calls.timers.map((entry) => entry.ms).lastIndexOf(CHECKING_MS)
      assert.ok(index >= 0, 'no checking timer')
      if (!calls.cleared.includes(index + 1)) calls.timers[index].fn()
    },
  }
}

async function settle() {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

/* ------------------------------ Book this call ------------------------------ */

test('e2e 1: Book this call raises the book event with the requestId, start and call types, then opens the Schedule a call chooser', async () => {
  const p = page()
  await p.press('book', card())
  assert.equal(p.calls.events.length, 1)
  const { type, detail } = p.calls.events[0]
  assert.equal(type, 'starters:call-request-book')
  assert.equal(detail.requestId, 'req_c1')
  assert.equal(detail.startUtc, START)
  assert.deepEqual([...detail.callTypes], ['free', 'paid'])
  assert.equal(detail.conversationId, CONVERSATION)
  assert.equal(detail.messageId, 'msg_card_1')
  assert.equal(detail.mode, 'client')
  assert.equal(p.calls.chooserOpens, 1)
  assert.equal(p.note(), '')
  assert.deepEqual(p.controller.snapshot().last, { action: 'book', result: 'ok', handled: false, chooser: 'opened' })
  // Nothing written: no TalkJS session, no endpoint.
  assert.equal(p.calls.sessions, 0)
  assert.equal(p.calls.fetches.length, 0)
})

test('a booking flow that takes the event (preventDefault) keeps the chooser shut', async () => {
  const p = page()
  p.on('starters:call-request-book', (event) => event.preventDefault())
  await p.press('book', card())
  assert.equal(p.calls.events.length, 1)
  assert.equal(p.calls.chooserOpens, 0)
  assert.deepEqual(p.controller.snapshot().last, { action: 'book', result: 'ok', handled: true, chooser: 'not-needed' })
  assert.equal(p.note(), '')
})

test('when the chooser cannot open (no bookable calls, or no Schedule a call on the page) a plain note says so', async () => {
  for (const chooser of [false, null]) {
    const p = page({ chooser })
    await p.press('book', card())
    assert.equal(p.calls.events.length, 1)
    assert.equal(p.note(), TEXT.chooserUnavailable)
    assert.equal(p.controller.snapshot().last.chooser, 'unavailable')
  }
})

test('e2e 3: Book this call on an expired card, or an open one past its close time, shows the not-open note and nothing else', async () => {
  for (const custom of [card({ status: 'expired' }), card({ status: 'declined' }), card({ closesUtc: new Date(NOW - 60000).toISOString() })]) {
    const p = page()
    await p.press('book', custom)
    assert.equal(p.note(), adapterApi.REASONS.not_open, custom.status)
    assert.equal(p.calls.events.length, 0)
    assert.equal(p.calls.chooserOpens, 0)
    assert.equal(p.dialog(), null)
    assert.equal(p.controller.snapshot().last.result, 'not_open')
  }
})

test('Book hands the chooser the card\'s own conversation', async () => {
  const p = page()
  await p.press('book', card())
  assert.deepEqual(p.calls.chooserChats, [CONVERSATION])
})

test('Book opens nothing on a card whose chat is no longer selected (no note), or while the chooser is already opening (a note says so)', async () => {
  for (const [chooser, note] of [['other_chat', ''], ['busy', TEXT.chooserBusy]]) {
    const p = page({ chooser })
    await p.press('book', card())
    assert.equal(p.calls.events.length, 1)
    assert.equal(p.note(), note, chooser)
    assert.equal(p.controller.snapshot().last.chooser, chooser)
    assert.ok(p.calls.warnings.some((line) => line.includes('chooser not opened (' + chooser + ')')))
  }
})

test('an answer the card buttons do not know counts as unavailable', async () => {
  for (const chooser of [true, null, 'something else']) {
    const p = page({ calls: { openFor: async () => chooser } })
    await p.press('book', card())
    assert.equal(p.note(), TEXT.chooserUnavailable)
    assert.equal(p.controller.snapshot().last.chooser, 'unavailable')
  }
})

// The real Schedule a call controller, with the availability read held open.
function scheduleCalls() {
  const reads = []
  const opened = []
  const calls = createScheduleController({
    member: { id: 'mem_brand', planConnections: [{ planId: 'pln_new-paid-plan-463h04ph', status: 'ACTIVE' }] },
    clear() {},
    show() {},
    unavailable() {},
    discover: (target) => new Promise((resolve) => reads.push({ target, resolve })),
    open: async (target) => {
      opened.push(target.conversationId)
      return true
    },
  })
  return { calls, reads, opened }
}

const opensChat = (id, memberId) => ({ conversation: { id }, others: [{ id: memberId }] })
const BOOKABLE = { configs: [{ is_paid: false }] }

test('Book pressed right after the chat opens waits for the Starter\'s availability, then opens the chooser, with no false note', async () => {
  const schedule = scheduleCalls()
  const p = page({ calls: schedule.calls })
  schedule.calls.select(opensChat(CONVERSATION, 'mem_starter'))
  const pressed = p.calls.actions.get(ACTIONS.book)(actionEvent(ACTIONS.book, card()))
  await settle()
  assert.equal(p.note(), '')
  assert.deepEqual(schedule.opened, [])
  schedule.reads[0].resolve(BOOKABLE)
  await settle()
  schedule.reads[1].resolve(BOOKABLE)
  await pressed
  assert.deepEqual(schedule.opened, [CONVERSATION])
  assert.equal(p.note(), '')
  assert.equal(p.controller.snapshot().last.chooser, 'opened')
})

test('Book never opens the chooser for another chat: the Brand switched chats while it was waiting', async () => {
  const schedule = scheduleCalls()
  const p = page({ calls: schedule.calls })
  schedule.calls.select(opensChat(CONVERSATION, 'mem_starter'))
  const pressed = p.calls.actions.get(ACTIONS.book)(actionEvent(ACTIONS.book, card()))
  await settle()
  schedule.calls.select(opensChat('dm_other', 'mem_other'))
  await pressed
  for (const read of schedule.reads) read.resolve(BOOKABLE)
  await settle()
  assert.deepEqual(schedule.opened, [])
  assert.equal(p.note(), '')
  assert.equal(p.controller.snapshot().last.chooser, 'other_chat')
})

// JP's review of #1236 (2026-12-23): a press must never look dead.
test('a Book press that takes a moment says it is checking, without an OK, until the chooser opens', async () => {
  const schedule = scheduleCalls()
  const p = page({ calls: schedule.calls })
  schedule.calls.select(opensChat(CONVERSATION, 'mem_starter'))
  const pressed = p.calls.actions.get(ACTIONS.book)(actionEvent(ACTIONS.book, card()))
  await settle()
  assert.equal(p.note(), '')
  assert.equal(p.controller.snapshot().checking, false)
  p.waitedLong()
  assert.equal(p.note(), TEXT.checking)
  assert.equal(p.container.querySelectorAll('.cra-small').length, 0)
  // The checker tells it apart from a note with a result.
  assert.equal(p.controller.snapshot().checking, true)
  assert.equal(p.controller.snapshot().note, '')
  // It waits as long as the press does: no 12 s timer.
  assert.equal(p.calls.timers.some((entry) => entry.ms === NOTE_MS), false)
  schedule.reads[0].resolve(BOOKABLE)
  await settle()
  assert.equal(p.note(), TEXT.checking)
  schedule.reads[1].resolve(BOOKABLE)
  await pressed
  assert.equal(p.note(), '')
  assert.equal(p.controller.snapshot().checking, false)
  assert.deepEqual(schedule.opened, [CONVERSATION])
})

test('a quick Book press never flashes the checking note', async () => {
  const p = page()
  await p.press('book', card())
  p.waitedLong()
  assert.equal(p.note(), '')
})

test('a recheck that hangs ends in the couldn\'t-open note, and Book works again on the next press', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const schedule = scheduleCalls()
  const p = page({ calls: schedule.calls })
  schedule.calls.select(opensChat(CONVERSATION, 'mem_starter'))
  schedule.reads[0].resolve(BOOKABLE)
  await settle()
  const pressed = p.calls.actions.get(ACTIONS.book)(actionEvent(ACTIONS.book, card()))
  await settle()
  p.waitedLong()
  assert.equal(p.note(), TEXT.checking)
  t.mock.timers.tick(10000)
  await pressed
  assert.equal(p.note(), TEXT.chooserUnavailable)
  assert.equal(p.controller.snapshot().last.chooser, 'unavailable')
  const again = p.calls.actions.get(ACTIONS.book)(actionEvent(ACTIONS.book, card()))
  await settle()
  schedule.reads[2].resolve(BOOKABLE)
  await again
  assert.deepEqual(schedule.opened, [CONVERSATION])
  assert.equal(p.note(), '')
})

test('switching chats during a hung recheck takes the checking note away and frees Book', async () => {
  const schedule = scheduleCalls()
  const p = page({ calls: schedule.calls })
  schedule.calls.select(opensChat(CONVERSATION, 'mem_starter'))
  schedule.reads[0].resolve(BOOKABLE)
  await settle()
  const pressed = p.calls.actions.get(ACTIONS.book)(actionEvent(ACTIONS.book, card()))
  await settle()
  p.waitedLong()
  schedule.calls.select(opensChat('dm_other', 'mem_other'))
  await pressed
  assert.equal(p.note(), '')
  assert.equal(p.controller.snapshot().last.chooser, 'other_chat')
  // The next press goes through instead of being swallowed.
  await p.press('book', card())
  assert.equal(p.calls.events.length, 2)
})

test('the checking note stays out of the way of the decline dialog and of a page that was torn down', async () => {
  let release
  const p = page({ chooserGate: new Promise((resolve) => { release = resolve }) })
  const pressed = p.calls.actions.get(ACTIONS.book)(actionEvent(ACTIONS.book, card()))
  await settle()
  await p.press('decline', card())
  p.waitedLong()
  assert.ok(p.dialog())
  assert.equal(p.note(), '')
  p.controller.destroy()
  p.waitedLong()
  assert.equal(p.container.querySelector('[' + LAYER_ATTRIBUTE + ']'), null)
  release()
  await pressed
  assert.equal(p.note(), '')
})

test('a second Book press while the chooser is still opening does nothing', async () => {
  let release
  const p = page({ chooserGate: new Promise((resolve) => { release = resolve }) })
  const handler = p.calls.actions.get(ACTIONS.book)
  const first = handler(actionEvent(ACTIONS.book, card()))
  await settle()
  await handler(actionEvent(ACTIONS.book, card()))
  release()
  await first
  await settle()
  assert.equal(p.calls.chooserOpens, 1)
  assert.equal(p.calls.events.length, 1)
})

/* ------------------------------ Decline ------------------------------ */

test('e2e 2: Decline asks first; confirming calls adapter.decline, which raises the decline event; client mode shows the goes-live note and writes nothing', async () => {
  const p = page()
  await p.press('decline', card())
  // Asked first: nothing raised yet.
  assert.equal(p.calls.events.length, 0)
  const dialog = p.dialog()
  assert.ok(dialog)
  assert.equal(p.controller.snapshot().dialog, 'decline')
  assert.ok(dialog.textContent.includes(TEXT.declineTitle))
  assert.ok(dialog.textContent.includes(TEXT.declineBody))
  dialog.querySelector('[' + CONFIRM_ATTRIBUTE + ']').click()
  await settle()
  assert.equal(p.calls.events.length, 1)
  assert.equal(p.calls.events[0].type, 'starters:call-request-decline')
  assert.equal(p.calls.events[0].detail.requestId, 'req_c1')
  assert.equal(p.dialog(), null)
  assert.equal(p.note(), adapterApi.REASONS.backend_not_connected)
  assert.deepEqual(p.controller.snapshot().last, { action: 'decline', result: 'backend_not_connected', handled: false })
  assert.equal(p.calls.sessions, 0)
  assert.equal(p.calls.fetches.length, 0)
})

test('Keep it, the x, the scrim and Escape close the decline dialog without declining', async () => {
  for (const close of ['keep', 'x', 'scrim', 'escape']) {
    const p = page()
    await p.press('decline', card())
    const dialog = p.dialog()
    if (close === 'escape') p.doc.key('Escape')
    else {
      const targets = dialog.querySelectorAll('[data-a="close"]')
      const pick = { scrim: targets[0], x: targets[1], keep: targets[2] }[close]
      pick.click()
    }
    assert.equal(p.dialog(), null, close)
    assert.equal(p.calls.events.length, 0, close)
    assert.equal(p.controller.snapshot().last, null, close)
  }
})

test('the decline dialog takes the focus on Keep it, so Escape reaches it, and gives it back to the chat when it closes', async () => {
  for (const close of ['escape', 'keep', 'confirm', 'moved away']) {
    const p = page()
    // The press comes from the TalkJS frame, which holds the focus.
    const frame = new Node(p.doc, 'iframe')
    p.container.appendChild(frame)
    p.doc.activeElement = frame
    await p.press('decline', card())
    const dialog = p.dialog()
    const keep = dialog.querySelectorAll('[data-a="close"]')[2]
    assert.equal(keep.textContent, TEXT.keep)
    assert.equal(p.doc.activeElement, keep, close)
    assert.equal(dialog.querySelector('[role]').getAttribute('aria-modal'), 'true')
    const elsewhere = new Node(p.doc, 'input')
    if (close === 'escape') p.doc.key('Escape')
    else if (close === 'keep') keep.click()
    else if (close === 'confirm') {
      dialog.querySelector('[' + CONFIRM_ATTRIBUTE + ']').click()
      await settle()
    } else {
      // The person moved on to something else: the focus stays there.
      elsewhere.focus()
      p.doc.key('Escape')
    }
    assert.equal(p.dialog(), null, close)
    assert.equal(p.doc.activeElement, close === 'moved away' ? elsewhere : frame, close)
  }
})

test('a listener that takes the decline over gets the event, and nothing else shows', async () => {
  const p = page()
  p.on('starters:call-request-decline', (event) => event.preventDefault())
  await p.press('decline', card())
  p.dialog().querySelector('[' + CONFIRM_ATTRIBUTE + ']').click()
  await settle()
  assert.equal(p.calls.events.length, 1)
  assert.equal(p.note(), '')
  assert.deepEqual(p.controller.snapshot().last, { action: 'decline', result: 'ok', handled: true })
})

test('in server mode a confirmed decline goes to JP\'s endpoint once, and a double press sends one', async () => {
  const p = page({
    adapterOptions: { mode: 'server' },
    serverFetch: async () => ({ status: 200, ok: true, json: async () => ({ request: { request_id: 'req_c1', status: 'declined', start_utc: START, closes_utc: card().closesUtc, starter_tz: 'Europe/Berlin', brand_tz: 'America/New_York', call_types: ['free', 'paid'] } }) }),
  })
  await p.press('decline', card())
  const confirm = p.dialog().querySelector('[' + CONFIRM_ATTRIBUTE + ']')
  // Raw listeners, so the disabled state cannot hide a missing guard.
  for (const handler of confirm.listeners.get('click')) handler({})
  for (const handler of confirm.listeners.get('click')) handler({})
  await settle()
  // The timezone saved when Messages opened, then the one decline.
  assert.deepEqual(p.calls.fetches.map((call) => call.url.split('/api:tCpV3oqd')[1]), ['/member/set_timezone/v3', '/talkjs/call-request/decline/v3'])
  assert.deepEqual(p.calls.fetches[1].body, { request_id: 'req_c1', conversation_id: CONVERSATION })
  assert.equal(p.note(), '')
  assert.equal(p.controller.snapshot().last.result, 'ok')
})

test('Decline on a card that is no longer open shows the not-open note, with no dialog and no event', async () => {
  for (const custom of [card({ status: 'expired' }), card({ closesUtc: new Date(NOW - 1).toISOString() })]) {
    const p = page()
    await p.press('decline', custom)
    assert.equal(p.dialog(), null)
    assert.equal(p.note(), adapterApi.REASONS.not_open)
    assert.equal(p.calls.events.length, 0)
  }
})

/* ------------------------------ role ------------------------------ */

test('a Starter pressing a button on a card a Brand forged gets not_allowed: no event, no chooser, no dialog, no note', async () => {
  const p = page({ role: 'starter' })
  await p.press('book', card())
  await p.press('decline', card())
  assert.equal(p.calls.events.length, 0)
  assert.equal(p.calls.chooserOpens, 0)
  assert.equal(p.dialog(), null)
  assert.equal(p.note(), '')
  assert.equal(p.container.querySelector('[' + LAYER_ATTRIBUTE + ']'), null)
  assert.deepEqual(p.controller.snapshot().last, { action: 'decline', result: 'not_allowed', handled: false })
  assert.equal(p.controller.snapshot().counts.book, 1)
})

test('a malformed card (the theme would draw it as a bubble) shows nothing', async () => {
  const p = page()
  await p.press('book', { type: 'call_request', status: 'open' })
  // The snapshot names the refused field and whether card data came at all,
  // never the data.
  assert.deepEqual(p.controller.snapshot().last, { action: 'book', result: 'invalid', handled: false, field: 'custom', custom: 'present' })
  await p.press('decline', { type: 'call_request', status: 'open' })
  assert.deepEqual(p.controller.snapshot().last, { action: 'decline', result: 'invalid', handled: false, field: 'custom', custom: 'present' })
  await p.press('book', null)
  assert.deepEqual(p.controller.snapshot().last, { action: 'book', result: 'invalid', handled: false, field: 'custom', custom: 'missing' })
  // Any other refused field is named without card data.
  await p.calls.actions.get(ACTIONS.book)({ action: ACTIONS.book, params: {}, message: { id: 'msg_x', custom: card() } })
  await settle()
  assert.deepEqual(p.controller.snapshot().last, { action: 'book', result: 'invalid', handled: false, field: 'conversationId' })
  // An event that names two different conversations acts on neither.
  await p.calls.actions.get(ACTIONS.decline)({ action: ACTIONS.decline, params: {}, conversation: { id: 'dm_other' }, message: { id: 'msg_x', conversation: { id: CONVERSATION }, custom: card() } })
  await settle()
  assert.deepEqual(p.controller.snapshot().last, { action: 'decline', result: 'invalid', handled: false, field: 'conversationId' })
  assert.equal(p.note(), '')
  assert.equal(p.dialog(), null)
  assert.equal(p.calls.events.length, 0)
})

/* ------------------------------ Join ------------------------------ */

const LINK = 'https://meet.google.com/abc-defg-hij'
const startsIn = (ms) => new Date(NOW + ms).toISOString()
const confirmed = (extra) => card(Object.assign({ status: 'booked', callType: 'free', bookingState: 'confirmed', joinUrl: LINK, startUtc: startsIn(5 * 60000) }, extra))
const CHECK_PATH = '/talkjs/call-request/check/v3'

// JP's answer to check, for the confirmed call unless `request` says otherwise.
function checkAnswer(request) {
  return {
    status: 200, ok: true, json: async () => ({
      request: Object.assign({
        request_id: 'req_c1', conversation_id: CONVERSATION, status: 'booked', start_utc: startsIn(5 * 60000), closes_utc: startsIn(5 * 60000 - 24 * 3600000),
        starter_tz: 'Europe/Berlin', brand_tz: 'America/New_York', call_types: ['free'], call_type: 'free', booking_state: 'confirmed', join_url: LINK,
      }, request),
    }),
  }
}

// A page in server mode. `answer` is check's response, or a function giving it.
function joinPage(answer, options) {
  return page(Object.assign({
    adapterOptions: { mode: 'server' },
    serverFetch: async (url) => (url.endsWith(CHECK_PATH) ? (typeof answer === 'function' ? answer() : answer) : { status: 200, ok: true, json: async () => ({}) }),
  }, options))
}

async function joinPress(p, custom) {
  await p.calls.actions.get(ACTIONS.join)(actionEvent(ACTIONS.join, custom))
  await settle()
}

const checksOf = (p) => p.calls.fetches.filter((call) => call.url.endsWith(CHECK_PATH)).map((call) => call.body)
const tabOf = (p) => p.calls.tabs.map(({ url, target, opener, closed }) => ({ url, target, opener, closed }))

test('Join opens the backend\'s link in a new tab for either person, from 10 minutes before', async () => {
  assert.equal(JOIN_EARLY_MS, 10 * 60 * 1000)
  for (const role of ['brand', 'starter']) {
    for (const startUtc of [startsIn(JOIN_EARLY_MS), startsIn(0), startsIn(-30 * 60000)]) {
      const p = joinPage(checkAnswer({ start_utc: startUtc }), { role })
      await joinPress(p, confirmed({ startUtc }))
      assert.deepEqual(tabOf(p), [{ url: LINK, target: '_blank', opener: null, closed: false }], startUtc)
      assert.deepEqual(checksOf(p), [{ conversation_id: CONVERSATION, request_id: 'req_c1' }])
      assert.equal(p.note(), '')
      assert.deepEqual(p.controller.snapshot().last, { action: 'join', result: 'ok', handled: false })
    }
  }
})

test('Join opens any https link the backend gives, whatever the call service', async () => {
  for (const url of ['https://us02web.zoom.us/j/123456789?pwd=abc', 'https://rooms.example/r/42']) {
    const p = joinPage(checkAnswer({ join_url: url }))
    await joinPress(p, confirmed({ joinUrl: url }))
    assert.deepEqual(p.calls.tabs.map((tab) => tab.url), [url])
    assert.equal(p.note(), '')
  }
})

test('Join never opens the card\'s own link: a forged one changes nothing, and its host is never logged', async () => {
  // A copy of the real card with another link: the real call opens.
  const p = joinPage(checkAnswer())
  await joinPress(p, confirmed({ joinUrl: 'https://evil.example/login' }))
  assert.deepEqual(p.calls.tabs.map((tab) => tab.url), [LINK])
  // A made-up request: the backend does not know it, so nothing opens.
  const made = joinPage({ status: 404, ok: false, json: async () => ({ message: 'not_found' }) })
  await joinPress(made, confirmed({ requestId: 'req_made_up', joinUrl: 'https://evil.example/login' }))
  assert.deepEqual(tabOf(made), [{ url: '', target: '_blank', opener: null, closed: true }])
  assert.equal(made.note(), adapterApi.REASONS.not_found)
  for (const each of [p, made]) assert.equal(JSON.stringify([each.calls.warnings, each.controller.snapshot(), checksOf(each)]).includes('evil'), false)
})

test('the tab opens on the press itself, before the backend answers, and says what it waits for', async () => {
  let answer
  const p = joinPage(() => new Promise((resolve) => { answer = resolve }))
  const pressed = p.calls.actions.get(ACTIONS.join)(actionEvent(ACTIONS.join, confirmed()))
  // Synchronous: a later open would be blocked as a pop-up.
  assert.deepEqual(tabOf(p), [{ url: '', target: '_blank', opener: null, closed: false }])
  assert.equal(p.calls.tabs[0].document.title, TEXT.joinOpening)
  assert.equal(p.calls.tabs[0].document.body.textContent, TEXT.joinOpening)
  await settle()
  // A second press while it waits opens nothing more.
  await joinPress(p, confirmed())
  assert.equal(p.calls.tabs.length, 1)
  answer(checkAnswer())
  await pressed
  assert.deepEqual(p.calls.tabs.map((tab) => tab.url), [LINK])
  // And the next one works again.
  const again = p.calls.actions.get(ACTIONS.join)(actionEvent(ACTIONS.join, confirmed()))
  await settle()
  answer(checkAnswer())
  await again
  assert.equal(p.calls.tabs.length, 2)
})

test('Join before that says when it opens, asks nothing and opens nothing', async () => {
  for (const startUtc of [startsIn(JOIN_EARLY_MS + 1000), startsIn(3 * 24 * 3600 * 1000)]) {
    const p = joinPage(checkAnswer())
    await joinPress(p, confirmed({ startUtc }))
    assert.equal(p.note(), TEXT.joinEarly)
    assert.equal(p.calls.tabs.length, 0)
    assert.equal(checksOf(p).length, 0)
    assert.equal(p.controller.snapshot().last.result, 'early')
  }
})

test('Join on a card that is not a confirmed call opens nothing and asks nothing', async () => {
  for (const custom of [
    confirmed({ bookingState: 'pending' }), confirmed({ bookingState: 'completed' }), confirmed({ status: 'call_cancelled' }),
    confirmed({ status: 'open' }), confirmed({ type: 'other' }), null,
  ]) {
    const p = joinPage(checkAnswer())
    await joinPress(p, custom)
    assert.equal(p.calls.tabs.length, 0, JSON.stringify(custom))
    assert.equal(checksOf(p).length, 0)
    assert.equal(p.note(), TEXT.joinUnavailable)
  }
})

test('the backend\'s answer decides: a call moved, cancelled, unconfirmed or without a usable link closes the tab with a note', async () => {
  for (const [request, note, result] of [
    [{ start_utc: startsIn(3 * 3600000) }, TEXT.joinEarly, 'early'],
    [{ status: 'call_cancelled', cancelled_by: 'brand' }, TEXT.joinUnavailable, 'unavailable'],
    [{ booking_state: 'pending' }, TEXT.joinUnavailable, 'unavailable'],
    [{ join_url: null }, TEXT.joinUnavailable, 'unavailable'],
    [{ join_url: 'http://meet.google.com/abc' }, TEXT.joinUnavailable, 'unavailable'],
    [{ join_url: 'javascript:alert(1)' }, TEXT.joinUnavailable, 'unavailable'],
  ]) {
    const p = joinPage(checkAnswer(request))
    await joinPress(p, confirmed())
    assert.deepEqual(tabOf(p), [{ url: '', target: '_blank', opener: null, closed: true }], JSON.stringify(request))
    assert.equal(p.note(), note)
    assert.equal(p.controller.snapshot().last.result, result)
  }
})

test('Join closes the tab and says why when the backend refuses or does not answer', async () => {
  const refused = (status, message) => ({ status, ok: false, json: async () => ({ message }) })
  for (const [answer, note] of [
    [refused(403, 'not_allowed'), TEXT.joinUnavailable],
    [refused(400, 'invalid'), TEXT.joinUnavailable],
    [refused(401, ''), adapterApi.REASONS.auth],
    [refused(500, ''), adapterApi.REASONS.unavailable],
    [() => { throw new Error('offline') }, adapterApi.REASONS.unavailable],
  ]) {
    const p = joinPage(answer)
    await joinPress(p, confirmed())
    assert.deepEqual(p.calls.tabs.map((tab) => [tab.url, tab.closed]), [['', true]], note)
    assert.equal(p.note(), note)
  }
})

test('Join says so when the browser blocks the new tab, and asks nothing', async () => {
  const p = joinPage(checkAnswer(), { popupBlocked: true })
  await joinPress(p, confirmed())
  assert.equal(p.note(), TEXT.joinBlocked)
  assert.equal(checksOf(p).length, 0)
  assert.equal(p.controller.snapshot().last.result, 'blocked')
})

test('in client mode Join has no backend to ask: a note, no tab and no call', async () => {
  const p = page()
  await joinPress(p, confirmed())
  assert.equal(p.note(), adapterApi.REASONS.backend_not_connected)
  assert.equal(p.calls.tabs.length, 0)
  assert.equal(p.calls.fetches.length, 0)
})

test('Join raises no event and opens no chooser; a page closed while it waits draws nothing, and a stale mount does nothing', async () => {
  let answer
  const p = joinPage(() => new Promise((resolve) => { answer = resolve }))
  const pressed = p.calls.actions.get(ACTIONS.join)(actionEvent(ACTIONS.join, confirmed()))
  await settle()
  p.controller.destroy()
  answer(checkAnswer({ status: 'call_cancelled' }))
  await pressed
  assert.equal(p.calls.tabs[0].closed, true)
  assert.equal(p.container.querySelector('[' + LAYER_ATTRIBUTE + ']'), null)
  assert.deepEqual([p.calls.events.length, p.calls.sessions, p.calls.chooserOpens], [0, 0, 0])

  const stale = joinPage(checkAnswer())
  const handler = stale.calls.actions.get(ACTIONS.join)
  stale.isCurrent.value = false
  await handler(actionEvent(ACTIONS.join, confirmed()))
  assert.equal(stale.calls.tabs.length, 0)
})

/* ------------------------------ text and look ------------------------------ */

test('notes are text, never markup, and go after a while', async () => {
  const markup = '<img src=x onerror=alert(1)>'
  const stub = {
    ...adapterApi,
    create: () => ({ mode: 'client', book: async () => ({ ok: false, reason: 'not_open', message: markup }), decline: async () => ({ ok: false, reason: 'not_allowed' }) }),
  }
  const p = page({ adapter: stub })
  await p.press('book', card())
  assert.equal(p.note(), markup)
  assert.equal(p.container.querySelectorAll('img').length, 0)
  const timer = p.calls.timers.find((entry) => entry.ms === NOTE_MS)
  assert.ok(timer)
  timer.fn()
  assert.equal(p.note(), '')
})

test('the look uses the Figma tokens: 30 px OK, 46 px Decline (42 on a phone), the Figma x, a bottom sheet in one column', async () => {
  const p = page({ width: 400 })
  await p.press('decline', card())
  const layer = p.container.querySelector('[' + LAYER_ATTRIBUTE + ']')
  assert.equal(layer.classList.contains('cra-narrow'), true)
  const css = p.doc.head.children[0].textContent
  const L = '[' + LAYER_ATTRIBUTE + ']'
  assert.ok(css.includes(L + ' .cra-small{flex:none;display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 10.75px;border:1.25px solid #1E211E;'))
  assert.ok(css.includes(L + ' .cra-button{flex:1 1 0;display:flex;align-items:center;justify-content:center;height:46px;padding:0 18.75px;border:1.25px solid #1E211E;border-radius:4px;background:#1E211E;color:#fff;'))
  assert.ok(css.includes(L + '.cra-narrow .cra-button{height:42px;padding:0 14.75px}'))
  assert.ok(css.includes(L + '.cra-narrow .cra-box{top:auto;left:0;right:0;bottom:0;transform:none;width:auto;max-width:none;border:0;border-radius:20px 20px 0 0;padding:10px 16px 24px;box-shadow:none}'))
  assert.ok(css.includes('url("data:image/svg+xml,' + encodeURIComponent(X_ICON) + '")'))
  assert.equal(X_ICON, fs.readFileSync(path.join(__dirname, '..', 'assets', 'call-request-row', 'x20.svg'), 'utf8'))
  assert.equal(css.includes('<'), false)
})

// The body of one CSS rule, by its exact selector.
function cssRule(css, selector) {
  const start = css.indexOf(selector + '{')
  assert.ok(start >= 0, 'no rule for ' + selector)
  return css.slice(start + selector.length + 1, css.indexOf('}', start))
}

test('a note sits at the top of the chat, under the TalkJS header and centred in the chat column, never at the bottom over the newest card', async () => {
  const L = '[' + LAYER_ATTRIBUTE + ']'
  // The staging chat header is 84 px tall; the note goes 16 px under it.
  assert.equal(NOTE_TOP_PX, 84 + 16)
  for (const width of [1128, 645, 400]) {
    const p = page({ width })
    await p.press('book', card({ status: 'expired' }))
    assert.equal(p.note(), adapterApi.REASONS.not_open, String(width))
    const node = p.container.querySelector('[' + NOTE_ATTRIBUTE + ']')
    assert.equal(node.getAttribute('role'), 'status')
    assert.equal(node.getAttribute('aria-live'), 'polite')
    assert.equal(p.container.querySelector('[' + LAYER_ATTRIBUTE + ']').classList.contains('cra-narrow'), width < 645, String(width))
    const css = p.doc.head.children[0].textContent
    const note = cssRule(css, L + ' .cra-note')
    // Anchored to the top, never to the bottom where the newest card's
    // Book this call and Decline buttons are.
    assert.ok(note.startsWith('position:absolute;top:' + NOTE_TOP_PX + 'px;'), note)
    assert.equal(/(^|;)bottom:/.test(note), false)
    // Centred in the chat column (the theme's right 70% from 645 px up):
    // 35% from the right, less half of the 384 px box.
    assert.ok(note.includes(';right:max(16px,calc(35% - 192px));width:384px;max-width:calc(100% - 32px);'))
    // The look is unchanged.
    assert.ok(note.includes('display:flex;align-items:center;gap:12px;padding:14px 16px;background:#fff;border:1px solid #EEE;border-radius:4px;box-shadow:0 2px 3px rgba(30,33,30,.06),0 16px 20px rgba(30,33,30,.14);pointer-events:auto'))
    assert.equal(cssRule(css, L + ' .cra-note-text'), 'flex:1 1 auto;min-width:0;font-size:14px;line-height:1.7;color:#1E211E')
    // One column keeps the top and spans the pane with 12 px sides; the
    // text shrinks and wraps (min-width:0), so nothing overflows.
    assert.equal(cssRule(css, L + '.cra-narrow .cra-note'), 'left:12px;right:12px;width:auto;max-width:none')
  }
})

/* ------------------------------ lifecycle and hosts ------------------------------ */

test('install refuses every host but the live site, the staging site and localhost, and registers nothing', () => {
  for (const hostname of ['hirethestarters.com', 'app.thestarters.com', 'other.webflow.io', 'the-starters-3-0.webflow.io.evil.example']) {
    const p = page({ install: true, hostname })
    assert.equal(p.controller, null, hostname)
    assert.equal(p.calls.actions.size, 0, hostname)
  }
  for (const hostname of ['The-Starters-3-0.Webflow.io', 'localhost', 'thestarters.com', 'www.thestarters.com']) {
    assert.equal(hostAllowed(hostname), true, hostname)
  }
})

test('install needs a known role, and a re-mount replaces the old handlers', () => {
  assert.equal(page({ install: true, role: 'admin' }).controller, null)
  const first = page({ install: true })
  assert.equal(first.calls.actions.size, 3)
  const second = page({ install: true })
  assert.equal(first.controller.snapshot().installed, false)
  assert.equal(first.calls.actions.size, 0)
  assert.equal(second.controller.snapshot().installed, true)
  assert.equal(actions.snapshot().installed, true)
})

test('a stale mount does nothing on a press, and tears its handlers down', async () => {
  const p = page()
  const handler = p.calls.actions.get(ACTIONS.book)
  p.isCurrent.value = false
  await handler(actionEvent(ACTIONS.book, card()))
  assert.equal(p.calls.events.length, 0)
  assert.equal(p.calls.chooserOpens, 0)
  assert.equal(p.controller.snapshot().installed, false)
  assert.equal(p.calls.actions.size, 0)
})

test('the snapshot carries no ids, times or card text', async () => {
  const p = page()
  await p.press('book', card())
  await p.press('decline', card())
  const text = JSON.stringify(p.controller.snapshot())
  for (const value of ['req_c1', CONVERSATION, 'msg_card_1', START, 'Europe/Berlin']) assert.ok(!text.includes(value), value)
})

/* ------------------------------ PostHog (US-007) ------------------------------ */

// utils/posthog-track.js's StartersTrack, recording each event.
function tracker() {
  const events = []
  return { events, track(name, props) { events.push({ name, props: JSON.parse(JSON.stringify(props)) }) } }
}

// Thursday 17:00 Berlin is 42 h 15 min after Tuesday 22:45 Berlin.
const OPEN_PROPS = Object.freeze({ role: 'brand', call_types: ['free', 'paid'], status: 'open', hours_until_call: 42 })

test('US-007: Book this call sends call_request_book_clicked once per press, with the card\'s call types, status and hours', async () => {
  const t = tracker()
  const p = page({ tracker: t })
  await p.press('book', card())
  assert.equal(p.calls.chooserOpens, 1)
  assert.deepEqual(t.events, [{ name: 'call_request_book_clicked', props: { ...OPEN_PROPS } }])
  // Each press counts, whatever the chooser does.
  const q = page({ tracker: t, chooser: false })
  await q.press('book', card({ callTypes: 'paid' }))
  assert.equal(q.note(), TEXT.chooserUnavailable)
  assert.deepEqual(t.events[1], { name: 'call_request_book_clicked', props: { ...OPEN_PROPS, call_types: ['paid'] } })
  // A booking flow that takes the event over still counts the press.
  const r = page({ tracker: t })
  r.on('starters:call-request-book', (event) => event.preventDefault())
  await r.press('book', card())
  assert.equal(t.events.length, 3)
  for (const event of t.events) assert.deepEqual(Object.keys(event.props).filter((key) => !adapterApi.ANALYTICS_KEYS.includes(key)), [])
})

test('US-007: Decline sends call_request_decline_clicked on the press, before the confirm; the confirm and Keep it send nothing more', async () => {
  const t = tracker()
  const p = page({ tracker: t })
  await p.press('decline', card())
  assert.ok(p.dialog())
  assert.deepEqual(t.events, [{ name: 'call_request_decline_clicked', props: { ...OPEN_PROPS } }])
  p.dialog().querySelector('[' + CONFIRM_ATTRIBUTE + ']').click()
  await settle()
  assert.equal(p.note(), adapterApi.REASONS.backend_not_connected)
  assert.equal(t.events.length, 1)
  // Pressed again, then kept: one more event, for the press.
  await p.press('decline', card())
  p.dialog().querySelector('[data-a="close"]').click()
  assert.equal(p.dialog(), null)
  assert.deepEqual(t.events.map((event) => event.name), ['call_request_decline_clicked', 'call_request_decline_clicked'])
  // A press while the dialog is already open is ignored, so it sends nothing.
  await p.press('decline', card())
  await p.press('decline', card())
  assert.equal(t.events.length, 3)
})

test('US-007: presses on a card that is no longer open count with its status, expired once booking has closed', async () => {
  const soon = new Date(NOW + 60 * 60000).toISOString()
  const cases = [
    [card({ status: 'declined' }), 'declined', 42],
    [card({ status: 'booked', callType: 'free' }), 'booked', 42],
    [card({ startUtc: soon, closesUtc: new Date(NOW - 60000).toISOString() }), 'expired', 1],
    [card({ status: 'expired' }), 'expired', 42],
  ]
  for (const [custom, status, hours] of cases) {
    const t = tracker()
    const p = page({ tracker: t })
    await p.press('book', custom)
    await p.press('decline', custom)
    assert.equal(p.note(), adapterApi.REASONS.not_open, status)
    assert.equal(p.dialog(), null, status)
    const props = { role: 'brand', call_types: ['free', 'paid'], status, hours_until_call: hours }
    assert.deepEqual(t.events, [{ name: 'call_request_book_clicked', props }, { name: 'call_request_decline_clicked', props }], status)
  }
})

test('US-007: a second Book press in flight, a Starter\'s press, a malformed card or an event with no conversation sends nothing', async () => {
  let release
  const t = tracker()
  const p = page({ tracker: t, chooserGate: new Promise((resolve) => { release = resolve }) })
  const handler = p.calls.actions.get(ACTIONS.book)
  const first = handler(actionEvent(ACTIONS.book, card()))
  await settle()
  await handler(actionEvent(ACTIONS.book, card()))
  assert.deepEqual(t.events, [])
  release()
  await first
  await settle()
  assert.deepEqual(t.events.map((event) => event.name), ['call_request_book_clicked'])

  const starter = tracker()
  const s = page({ tracker: starter, role: 'starter' })
  await s.press('book', card())
  await s.press('decline', card())
  assert.deepEqual(starter.events, [])

  const odd = tracker()
  const o = page({ tracker: odd })
  await o.press('book', { type: 'call_request', status: 'open' })
  await o.press('decline', { type: 'call_request', status: 'open' })
  await o.press('book', null)
  await o.calls.actions.get(ACTIONS.book)({ action: ACTIONS.book, params: {}, message: { id: 'msg_x', custom: card() } })
  await o.calls.actions.get(ACTIONS.decline)({ action: ACTIONS.decline, params: {}, conversation: { id: 'dm_other' }, message: { id: 'msg_x', conversation: { id: CONVERSATION }, custom: card() } })
  await settle()
  assert.deepEqual(odd.events, [])
})

test('US-007: a missing or throwing tracker changes nothing: Book opens the chooser, Decline asks and then shows its note', async () => {
  const variants = [
    ['no StartersTrack', {}],
    ['StartersTrack.track throws', { tracker: { track() { throw new Error('posthog down') } } }],
    ['the adapter has no trackAction', { tracker: tracker(), trackAction: null }],
    ['the adapter\'s trackAction throws', { tracker: tracker(), trackAction() { throw new Error('boom') } }],
  ]
  for (const [label, options] of variants) {
    const p = page(options)
    await p.press('book', card())
    assert.equal(p.calls.chooserOpens, 1, label)
    assert.deepEqual(p.controller.snapshot().last, { action: 'book', result: 'ok', handled: false, chooser: 'opened' }, label)
    await p.press('decline', card())
    assert.ok(p.dialog(), label)
    p.dialog().querySelector('[' + CONFIRM_ATTRIBUTE + ']').click()
    await settle()
    assert.equal(p.dialog(), null, label)
    assert.equal(p.note(), adapterApi.REASONS.backend_not_connected, label)
    assert.deepEqual(p.controller.snapshot().counts, { book: 1, decline: 1, join: 0 }, label)
    if (options.tracker && options.tracker.events) assert.deepEqual(options.tracker.events, [], label)
    // Only a throwing trackAction reaches the buttons' own catch, which names
    // a code on the staging console.
    assert.equal(p.calls.warnings.includes('[call-request-card-actions] tracking failed'), typeof options.trackAction === 'function', label)
  }
})

test('US-007: on any other host the buttons send no event, even when the controller is created directly', async () => {
  const t = tracker()
  const p = page({ tracker: t, hostname: 'hirethestarters.com' })
  await p.press('book', card())
  await p.press('decline', card())
  assert.equal(p.calls.chooserOpens, 1)
  assert.deepEqual(t.events, [])
})

test('US-007: on the live site the buttons\' events run', async () => {
  const t = tracker()
  const p = page({ tracker: t, hostname: 'www.thestarters.com' })
  await p.press('book', card())
  await p.press('decline', card())
  assert.deepEqual(t.events.map((event) => event.name), ['call_request_book_clicked', 'call_request_decline_clicked'])
})

test('US-007: the events carry no ids, times, timezones or card text', async () => {
  const t = tracker()
  const p = page({ tracker: t })
  await p.press('book', card())
  await p.press('decline', card())
  assert.equal(t.events.length, 2)
  const text = JSON.stringify(t.events)
  for (const value of ['req_c1', CONVERSATION, 'msg_card_1', START, '2026-12-17', '16:00', 'Europe/Berlin', 'America/New_York', 'Berlin']) {
    assert.ok(!text.includes(value), value)
  }
})

/* ------------------------------ server mode: JP's backend ------------------------------ */

const CHECK = '/talkjs/call-request/check/v3'
const SERVICES = [
  { call_type: 'free', config_id: 'cfg-free', duration: 30, price_cents: 0, currency: 'USD' },
  { call_type: 'paid', config_id: 'cfg-paid', duration: 60, price_cents: 10000, currency: 'USD' },
]

// JP's backend, answering `check` with each given request in turn (the last
// one again after that). `null` fails the check.
function backend(...requests) {
  const answers = requests.slice()
  return async (url) => {
    if (!url.endsWith(CHECK)) return { status: 200, ok: true, json: async () => ({ timezone: 'UTC' }) }
    const next = answers.length > 1 ? answers.shift() : answers[0]
    if (!next) return { status: 500, ok: false, json: async () => ({}) }
    const { services, ...request } = next
    return { status: 200, ok: true, json: async () => ({
      request: Object.assign({ request_id: 'req_c1', status: 'open', start_utc: START, closes_utc: card().closesUtc, starter_tz: 'Europe/Berlin', brand_tz: 'America/New_York', call_types: ['free', 'paid'] }, request),
      services: services || [],
    }) }
  }
}
const server = (serverFetch, more) => page(Object.assign({ adapterOptions: { mode: 'server' }, serverFetch }, more))
const checks = (p) => p.calls.fetches.filter((call) => call.url.endsWith(CHECK))

test('server mode: opening Messages saves the browser\'s timezone once, for either person; client mode sends nothing', async () => {
  for (const role of ['brand', 'starter']) {
    const p = server(backend({}), { role })
    await settle()
    assert.deepEqual(p.calls.fetches.map((call) => call.url.split('/api:tCpV3oqd')[1]), ['/member/set_timezone/v3'])
    assert.deepEqual(p.calls.fetches[0].body, { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  }
  const failed = server(async () => { throw new Error('offline') })
  await settle()
  assert.equal(failed.note(), '')
  assert.ok(failed.calls.warnings.some((line) => /timezone not saved/.test(line)))
  const client = page()
  await client.press('book', card())
  assert.equal(client.calls.fetches.length, 0)
  // The switch is off: the chooser is asked for the chat alone, as before.
  assert.deepEqual(client.calls.chooserArgs, [[CONVERSATION]])
})

test('server mode: the timezone is not saved when JP\'s switch says so, and the buttons still work', async () => {
  const p = server(backend({ services: SERVICES }), { saveTimezone: false })
  await settle()
  assert.deepEqual(p.calls.fetches, [])
  await p.press('book', card())
  assert.equal(p.calls.chooserOpens, 1)
  assert.deepEqual(p.calls.fetches.map((call) => call.url.split('/api:tCpV3oqd')[1]), [CHECK])
})

test('as shipped, the buttons ask JP\'s backend', async () => {
  const p = page({ adapterOptions: { mode: undefined }, serverFetch: backend({ services: SERVICES }) })
  await settle()
  assert.deepEqual(p.calls.fetches.map((call) => call.url.split('/api:tCpV3oqd')[1]), ['/member/set_timezone/v3'])
  await p.press('book', card())
  assert.equal(p.calls.events[0].detail.mode, 'server')
  assert.deepEqual(checks(p).map((call) => call.body), [{ conversation_id: CONVERSATION, request_id: 'req_c1' }])
  assert.equal(p.calls.chooserArgs[0][1].startUtc, START)
})

test('server mode: Book asks the backend first, then opens booking for the backend\'s exact time only', async () => {
  // A forged card: its time is not the one the backend holds.
  const p = server(backend({ services: SERVICES }))
  await p.press('book', card({ startUtc: '2026-12-18T09:00:00.000Z' }))
  assert.deepEqual(checks(p).map((call) => call.body), [{ conversation_id: CONVERSATION, request_id: 'req_c1' }])
  assert.equal(p.calls.chooserOpens, 1)
  const [conversationId, exact] = p.calls.chooserArgs[0]
  assert.equal(conversationId, CONVERSATION)
  assert.equal(exact.startUtc, START)
  assert.deepEqual(exact.services, [
    { callType: 'free', configId: 'cfg-free', duration: 30 },
    { callType: 'paid', configId: 'cfg-paid', duration: 60 },
  ])
  assert.equal(p.note(), '')
  assert.deepEqual(p.controller.snapshot().last, { action: 'book', result: 'ok', handled: false, chooser: 'opened' })
})

test('server mode: once the call is booked the backend is asked one more time, so the card shows Booked at once', async () => {
  const p = server(backend({ services: SERVICES }, { status: 'booked', call_type: 'free', booking_state: 'pending' }))
  await p.press('book', card())
  assert.equal(checks(p).length, 1)
  const { onBooked } = p.calls.chooserArgs[0][1]
  onBooked()
  onBooked()
  await settle()
  assert.equal(checks(p).length, 2)
  assert.equal(p.note(), '')
})

test('server mode: when the time cannot be booked any more, Book says why and opens nothing', async () => {
  for (const [answer, note] of [
    [{ status: 'slot_taken' }, 'This time is no longer free.'],
    [{ status: 'booked', call_type: 'free' }, 'This call is already booked.'],
    [{ status: 'expired' }, adapterApi.REASONS.not_open],
    [{ status: 'cancelled' }, adapterApi.REASONS.not_open],
    // Open, but the calendar did not answer.
    [{ services: [] }, TEXT.chooserUnavailable],
    [null, adapterApi.REASONS.unavailable],
  ]) {
    const p = server(backend(answer))
    await p.press('book', card())
    assert.equal(p.calls.chooserOpens, 0, note)
    assert.equal(p.note(), note)
    // Book works again.
    await p.press('book', card())
    assert.equal(checks(p).length, 2)
  }
})

test('server mode: a note about this card never shows in another chat', async () => {
  const opened = []
  const calls = { openFor: async (id) => { opened.push(id); return 'opened' }, isSelected: (id) => id === 'another-chat' }
  const p = server(backend({ status: 'slot_taken' }), { calls })
  await p.press('book', card())
  assert.deepEqual(opened, [])
  assert.equal(p.note(), '')
  assert.equal(p.controller.snapshot().last.chooser, 'other_chat')
})

test('server mode: a listener that takes the booking gets it before the backend is asked', async () => {
  const p = server(backend({ services: SERVICES }))
  p.on(adapterApi.EVENTS.book, (event) => event.preventDefault())
  await p.press('book', card())
  assert.equal(checks(p).length, 0)
  assert.equal(p.calls.chooserOpens, 0)
})
