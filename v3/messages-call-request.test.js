const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const row = require('./messages-call-request')
const adapterApi = require('./call-request-adapter')

const {
  createController, install, hostAllowed, gate, mentionsTime, spot, format, inputValues, fromInputs,
  city, readMessages, readAnswer, quoteSourceAt, textMatch, callTypesFrom, openRequest, bookedCall, rowView,
  panelUrl, selectionOf, READ_TIME_URL, BRAND_TIMEZONE_URL, BRAND_TIMEZONE_TIMEOUT_MS, namesOtherClock, needsBrandTimezone, SETTINGS_URLS, PANEL_FALLBACK_MS, PANEL_HEIGHT, TIP_ROOM, FROM_PANEL, TO_PANEL,
  TIP_KEY_PREFIX, DISMISSED_KEY_PREFIX, LAYER_ATTRIBUTE, PANEL_MARKER, ICONS, ICON_FILES, CALENDAR_PAGE, CALL_MINUTES,
} = row

const STAGING = 'the-starters-3-0.webflow.io'
const TZ = 'Europe/Berlin'
// Tuesday 15 Dec 2026, 22:45 in Berlin.
const NOW = Date.parse('2026-12-15T21:45:00.000Z')
// The coming Thursday 17:00 in Berlin.
const THURSDAY_5PM = '2026-12-17T16:00:00.000Z'
const THURSDAY_LABEL = 'Thu, 17 Dec · 5:00 PM'
const ME = 'mem_sb_starter0000000000000'
const BRAND = 'mem_sb_brand00000000000000'
const CONVERSATION = 'dm_v1_shared_pair'
const OTHER_CONVERSATION = 'dm_v1_other_pair'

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
    this.value = ''
    this.clientWidth = 0
    const styles = new Map()
    this.style = {
      position: '',
      setProperty(name, value) {
        styles.set(name, value)
      },
      getPropertyValue(name) {
        return styles.get(name) || ''
      },
    }
    const node = this
    this.classList = {
      add(name) {
        const list = node.classNames()
        if (!list.includes(name)) node.setAttribute('class', list.concat(name).join(' '))
      },
      remove(name) {
        node.setAttribute('class', node.classNames().filter((item) => item !== name).join(' '))
      },
      toggle(name, force) {
        const on = force === undefined ? !this.contains(name) : Boolean(force)
        if (on) this.add(name)
        else this.remove(name)
        return on
      },
      contains(name) {
        return node.classNames().includes(name)
      },
    }
  }

  classNames() {
    return (this.getAttribute('class') || '').split(/\s+/).filter(Boolean)
  }

  get className() {
    return this.getAttribute('class') || ''
  }

  set className(value) {
    this.setAttribute('class', value)
  }

  get disabled() {
    return this.hasAttribute('disabled')
  }

  set disabled(value) {
    if (value) this.setAttribute('disabled', '')
    else this.removeAttribute('disabled')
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

  removeAttribute(name) {
    this.attributes.delete(name)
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

  replaceWith(next) {
    const parent = this.parentNode
    if (!parent) return
    if (next.parentNode) next.remove()
    parent.children.splice(parent.children.indexOf(this), 1, next)
    next.parentNode = parent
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
    this.children.forEach((child) => {
      child.parentNode = null
    })
    this.children = []
    this.ownText = String(value)
  }

  matches(selector) {
    const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector)
    if (attr) return this.hasAttribute(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2])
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

  dispatch(type, extra) {
    const event = Object.assign({ type, target: this }, extra)
    for (let node = this; node; node = node.parentNode) {
      for (const handler of (node.listeners.get(type) || []).slice()) handler(event)
    }
  }

  click() {
    if (this.disabled) return
    this.dispatch('click')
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

/* ------------------------------ the page ------------------------------ */

function chatMessage(id, senderId, text, createdAt, extra) {
  return Object.assign({ id, type: 'UserMessage', sender: { id: senderId }, plaintext: text, createdAt, custom: {} }, extra)
}

function cardMessage(id, startUtc, createdAt, extra) {
  const card = {
    type: 'call_request',
    requestId: 'req_' + id,
    status: 'open',
    startUtc,
    closesUtc: new Date(Date.parse(startUtc) - 24 * 3600 * 1000).toISOString(),
    starterTz: TZ,
    brandTz: TZ,
    callTypes: 'free',
  }
  return Object.assign({ id, type: 'UserMessage', sender: { id: ME }, plaintext: 'Call request', createdAt, custom: Object.assign(card, extra) })
}

const SEED = [
  chatMessage('m2', BRAND, 'Yes, Thursday 5pm works for me.', NOW - 5 * 60000),
  chatMessage('m1', ME, 'Does Thursday at 5pm work for a call?', NOW - 10 * 60000),
]

function settle(turns = 30) {
  let chain = Promise.resolve()
  for (let index = 0; index < turns; index += 1) chain = chain.then(() => new Promise((resolve) => setImmediate(resolve)))
  return chain
}

function json(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body }
}

const AGREED = { status: 'agreed', start_utc: THURSDAY_5PM, timezone: TZ, quote: 'Yes, Thursday 5pm works for me', reason: 'The Brand accepted.', cached: false }
const BOOKABLE = (bookable) => ({ readiness: { calendar_connected: true, availability_configured: true, bookable } })

/**
 * One Starter page: the inbox, its TalkJS session, the window, storage,
 * timers, and the network. `readTime` answers each read-time POST (a
 * function of the call index, or a fixed response).
 */
function page(options = {}) {
  const doc = fakeDocument()
  const container = new Node(doc, 'div')
  container.setAttribute('id', 'talkjs-container')
  container.clientWidth = options.width || 1000
  const timers = new Map()
  let timerId = 0
  const calls = { readTime: [], brandTimezone: [], settings: [], bearers: [], panels: [], selectedHandlers: [], subscriptions: [], sends: [], unsubscribed: 0, warnings: [] }
  const storageMap = new Map(Object.entries(options.storage || {}))
  const storage = {
    getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, String(value)),
  }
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
    getComputedStyle: () => ({ position: 'static' }),
  }
  // utils/posthog-track.js's window.StartersTrack (US-007), when given.
  if (options.tracker !== undefined) win.StartersTrack = options.tracker
  const panel = {
    shown: true, destroyed: false, heights: [],
    hide() { this.shown = false }, show() { this.shown = true }, destroy() { this.destroyed = true },
    setHeight(height) {
      if (options.panelResize === 'throws') throw new Error('no resize')
      this.heights.push(height)
    },
  }
  if (options.panelResize === false) delete panel.setHeight
  const panelWindow = { messages: [], postMessage(message, target) { this.messages.push({ message, target }) } }
  const inbox = {
    onConversationSelected(handler) {
      calls.selectedHandlers.push(handler)
    },
    createHtmlPanel(panelOptions) {
      calls.panels.push(panelOptions)
      if (options.panel === 'throws') throw new Error('refused')
      if (options.panel === 'rejects') return Promise.reject(new Error('refused'))
      return Promise.resolve(panel)
    },
  }
  if (options.noPanelApi) delete inbox.createHtmlPanel
  const subscribers = new Map()
  const session = {
    conversation(id) {
      return {
        subscribeMessages(callback) {
          calls.subscriptions.push(id)
          subscribers.set(id, callback)
          return { unsubscribe() { calls.unsubscribed += 1; if (subscribers.get(id) === callback) subscribers.delete(id) } }
        },
        async send(params) {
          calls.sends.push({ id, params })
          return { id: 'msg_card_new' }
        },
      }
    },
  }
  let readIndex = 0
  async function fetch(url, init) {
    if (url === READ_TIME_URL) {
      calls.readTime.push({ body: JSON.parse(init.body), authorization: init.headers.Authorization })
      const answer = typeof options.readTime === 'function' ? options.readTime(readIndex++) : (options.readTime || json(200, AGREED))
      if (answer instanceof Error) throw answer
      return answer
    }
    // The Brand's saved timezone: the Starter's own unless a test says otherwise.
    if (url === BRAND_TIMEZONE_URL) {
      calls.brandTimezone.push({ method: init.method, body: JSON.parse(init.body), authorization: init.headers.Authorization })
      const answer = typeof options.brandTimezone === 'function' ? options.brandTimezone() : json(200, { brand_tz: options.brandTimezone === undefined ? TZ : options.brandTimezone })
      if (answer instanceof Error) throw answer
      return answer
    }
    if (url === SETTINGS_URLS.free || url === SETTINGS_URLS.paid) {
      const type = url === SETTINGS_URLS.free ? 'free' : 'paid'
      calls.settings.push({ type, method: init.method, authorization: init.headers.Authorization })
      const settings = options.settings || { free: json(200, BOOKABLE(true)), paid: json(200, BOOKABLE(false)) }
      return settings[type]
    }
    if (options.serverFetch) return options.serverFetch(url, init)
    throw new Error('unexpected request ' + url)
  }
  const member = { id: options.memberId || ME }
  let selectionEvent = options.selection === undefined
    ? { conversation: { id: CONVERSATION }, others: [{ id: BRAND, name: 'Brandy' }] }
    : options.selection
  const adapterEnv = { hostname: options.hostname || STAGING, now: () => options.now || NOW, randomId: () => 'req-new-1', setTimeout, clearTimeout }
  const adapter = options.adapter || Object.assign({
    // Client mode unless a test asks for another: it needs no backend. The
    // mode the page ships with has its own test ("as shipped").
    create: (createOptions) => adapterApi.create(Object.assign({}, createOptions, { mode: 'client' }, options.adapterOptions || {}, { getSession: () => session, getBearer: async () => 'bearer-1' }),
      Object.assign({}, adapterEnv, options.serverFetch ? { fetch: options.serverFetch } : {})),
    parseCard: adapterApi.parseCard,
    REASONS: adapterApi.REASONS,
    CLIENT_CLOSE_HOURS: adapterApi.CLIENT_CLOSE_HOURS,
  }, options.trackAction === null ? {} : { trackAction: options.trackAction || adapterApi.trackAction })
  const env = {
    window: win,
    document: doc,
    adapter,
    fetch,
    now: () => options.now || NOW,
    storage,
    timeZone: options.timeZone || TZ,
    nonce: 'nonce-1',
    getBearer: async ({ forceRefresh }) => {
      calls.bearers.push(forceRefresh)
      return 'bearer-' + calls.bearers.length
    },
    setTimeout(fn, ms) {
      timerId += 1
      timers.set(timerId, { fn, ms })
      return timerId
    },
    clearTimeout(id) {
      timers.delete(id)
    },
  }
  const isCurrent = { value: true }
  const controller = (options.install ? install : createController)({
    inbox, session, member, container,
    selection: () => selectionEvent,
    isCurrent: () => isCurrent.value,
    ...(options.canSend === undefined ? {} : { canSend: options.canSend }),
  }, env)

  return {
    controller, calls, container, doc, win, panel, panelWindow, storageMap, env, isCurrent,
    layer: () => container.querySelector('[' + LAYER_ATTRIBUTE + ']'),
    deliver(id, list) {
      const callback = subscribers.get(id)
      assert.ok(callback, 'no subscription for that conversation')
      callback(list)
    },
    select(event) {
      selectionEvent = event
      for (const handler of calls.selectedHandlers) handler(event)
    },
    fireWindow(type, event = {}) {
      for (const handler of windowListeners.get(type) || []) handler(Object.assign({ type }, event))
    },
    postFromPanel(data, source = panelWindow) {
      for (const handler of windowListeners.get('message') || []) handler({ data: Object.assign({ type: FROM_PANEL, nonce: 'nonce-1' }, data), source })
    },
    ready() {
      this.postFromPanel({ action: 'ready' })
    },
    lastPanelTip() {
      const sent = panelWindow.messages.filter((entry) => entry.message.type === TO_PANEL)
      return sent.length ? sent[sent.length - 1].message.tip : null
    },
    lastPanelRoom() {
      const sent = panelWindow.messages.filter((entry) => entry.message.type === TO_PANEL)
      return sent.length ? sent[sent.length - 1].message.room : null
    },
    lastPanelView() {
      const sent = panelWindow.messages.filter((entry) => entry.message.type === TO_PANEL)
      return sent.length ? sent[sent.length - 1].message.view : null
    },
    fireTimers(ms) {
      for (const [id, timer] of [...timers]) {
        if (timer.ms === ms) {
          timers.delete(id)
          timer.fn()
        }
      }
    },
    timers,
  }
}

/* ------------------------------ time (ported) ------------------------------ */

// Wed 25 Nov 2026, 14:00 in Berlin (13:00 UTC): the staging test's fixtures.
const SENT = Date.UTC(2026, 10, 25, 13, 0)

test('text match: tomorrow at 6 pm is read in the sender timezone and shown in the Starter\'s', () => {
  const t = spot('Hey, are you available tomorrow at 6 pm for a quick call?', SENT, 'Europe/Berlin')
  assert.equal(t.toISOString(), '2026-11-26T17:00:00.000Z')
  assert.equal(format(t, 'Europe/London'), 'Thu, 26 Nov · 5:00 PM')
  assert.equal(format(t, 'Europe/Berlin'), 'Thu, 26 Nov · 6:00 PM')
})

test('text match: weekdays, 24 hour clocks, bare "at 3", day and month names', () => {
  assert.equal(spot('Could we do Friday at 15:30 instead?', SENT, 'Europe/Berlin').toISOString(), '2026-11-27T14:30:00.000Z')
  assert.equal(spot('I will be there at 3', SENT, 'Europe/Berlin'), null)
  assert.equal(format(spot('friday at 3?', SENT, 'Europe/Berlin'), 'Europe/Berlin'), 'Fri, 27 Nov · 3:00 PM')
  assert.equal(format(spot('What about 3 Dec, 10am?', SENT, 'America/New_York'), 'America/New_York'), 'Thu, 3 Dec · 10:00 AM')
  assert.equal(spot('Dec 3rd at 9:15 pm works', SENT, 'UTC').toISOString(), '2026-12-03T21:15:00.000Z')
  assert.equal(format(spot('free at 5pm?', SENT, 'Europe/Berlin'), 'Europe/Berlin'), 'Wed, 25 Nov · 5:00 PM')
  assert.equal(format(spot('free at 9am?', SENT, 'Europe/Berlin'), 'Europe/Berlin'), 'Thu, 26 Nov · 9:00 AM')
  for (const text of ['Yes, I am!', 'Let us talk tomorrow', 'I have 2 amazing ideas', 'We had 60 people at 3 events']) {
    assert.equal(spot(text, SENT, 'Europe/Berlin'), null, text)
  }
})

test('text match: a weekday named on that same weekday means today until its hour has passed, then the same weekday next week', () => {
  // Sent Wed 25 Nov 2026, 14:00 in Berlin.
  const read = (text, sentAt = SENT, tz = 'Europe/Berlin') => format(spot(text, sentAt, tz), tz)
  assert.equal(read('Wednesday at 5pm?'), 'Wed, 25 Nov · 5:00 PM')
  assert.equal(read('Wednesday at 2:01pm?'), 'Wed, 25 Nov · 2:01 PM')
  assert.equal(read('Wednesday at 2pm?'), 'Wed, 2 Dec · 2:00 PM')
  assert.equal(read('Wednesday at 10am?'), 'Wed, 2 Dec · 10:00 AM')
  assert.equal(read('can you do this Wed at 11?'), 'Wed, 2 Dec · 11:00 AM')
  // "next Wednesday" is already next week: it never moves a second week.
  assert.equal(read('next Wednesday at 5pm?'), 'Wed, 2 Dec · 5:00 PM')
  assert.equal(read('next Wednesday at 10am?'), 'Wed, 2 Dec · 10:00 AM')
  // Another weekday, "today" and a date say which day: they never move.
  assert.equal(read('Thursday at 10am?'), 'Thu, 26 Nov · 10:00 AM')
  assert.equal(read('Tuesday at 10am?'), 'Tue, 1 Dec · 10:00 AM')
  assert.equal(read('today at 10am'), 'Wed, 25 Nov · 10:00 AM')
  assert.equal(read('Wednesday 25 Nov at 10am'), 'Wed, 25 Nov · 10:00 AM')
  // The sender's own day and hour decide: 14:00 in Berlin is 08:00 in New York.
  assert.equal(read('Wednesday at 10am?', SENT, 'America/New_York'), 'Wed, 25 Nov · 10:00 AM')
  // Over a year end.
  assert.equal(read('Thursday at 9am works', Date.UTC(2026, 11, 31, 16, 0), 'UTC'), 'Thu, 7 Jan · 9:00 AM')
})

test('picker inputs round trip across a DST change, and reject impossible times', () => {
  const t = fromInputs('2027-03-28', '09:00', 'Europe/London')
  assert.equal(t.toISOString(), '2027-03-28T08:00:00.000Z')
  assert.deepEqual(inputValues(t, 'Europe/London'), { date: '2027-03-28', time: '09:00' })
  assert.equal(fromInputs('2027-03-28', '25:00', 'Europe/London'), null)
  assert.equal(fromInputs('', '09:00', 'Europe/London'), null)
  assert.equal(city('America/New_York'), 'New York')
})

test('time-talk check: yes to scheduling messages', () => {
  for (const text of [
    'Can we do Thursday at 3pm?', '3 is tight, how about 5?', 'tmrw?', 'Are you free next week?', 'Does Dec 3rd work?',
    'what about the 4th of January', 'sometime this afternoon', '15:30 my time', '9am EST', 'Let me check my calendar',
    'Can we hop on a call?', 'Sat morning works for me', 'that works', 'I can do in an hour', 'any time after 2',
    'Morning works best', 'how about tomorrow evening',
  ]) assert.equal(mentionsTime(text), true, text)
})

test('time-talk check: no to plain chat, including "good morning"', () => {
  for (const text of [
    'Thanks for applying, loved your portfolio.', 'Good morning!', 'Sure, I will bring two case studies.',
    'Great, sounds good', 'What is your rate for this project?', 'I sent the brief over email', '', 'good evening to you',
  ]) assert.equal(mentionsTime(text), false, text)
})

test('the gate reads on time talk, or within the follow-ups after a found time', () => {
  const msg = (text) => ({ text })
  assert.equal(gate([msg('Thanks, loved your work')], 0).read, false)
  assert.equal(gate([msg('ok'), msg('cool')], 0).read, false)
  assert.equal(gate([msg('How about Thursday?')], 0).read, true)
  assert.equal(gate([msg('yes, perfect')], 2).read, true)
  assert.equal(gate([msg('Thanks'), msg('3pm?')], 0).read, true)
  assert.equal(gate([], 0).read, false)
})

/* ------------------------------ pure pieces ------------------------------ */

test('only the live site, the exact staging host and localhost may install the row', () => {
  for (const host of [STAGING, 'THE-STARTERS-3-0.WEBFLOW.IO', 'thestarters.com', 'www.thestarters.com', 'localhost', '127.0.0.1']) assert.equal(hostAllowed(host), true, host)
  for (const host of ['hirethestarters.com', 'app.thestarters.com', 'www.thestarters.com.evil.example', 'other.webflow.io', 'the-starters-3-0.webflow.io.evil.example', 'x.trycloudflare.com', '']) {
    assert.equal(hostAllowed(host), false, host)
  }
})

test('read-time answers: agreed and proposed carry a time; none is no time; reason codes and errors fall back', () => {
  const agreed = readAnswer(200, AGREED)
  assert.equal(agreed.ok, true)
  assert.equal(agreed.status, 'agreed')
  assert.equal(agreed.at.toISOString(), THURSDAY_5PM)
  assert.equal(agreed.timezone, TZ)
  assert.equal(readAnswer(200, { ...AGREED, status: 'proposed' }).status, 'proposed')
  assert.deepEqual(readAnswer(200, { status: 'none', start_utc: null, reason: 'They never named a time.' }), { ok: true, status: 'none', at: null, timezone: '', quote: '' })
  for (const code of ['cap_reached', 'ai_unavailable', 'switched_off', 'ai_error', 'ai_refused', 'ai_bad_answer']) {
    assert.deepEqual(readAnswer(200, { status: 'none', start_utc: null, reason: code }), { ok: false, why: code }, code)
  }
  for (const status of [0, 400, 401, 403, 500]) assert.equal(readAnswer(status, AGREED).ok, false, String(status))
  assert.equal(readAnswer(200, null).ok, false)
  assert.equal(readAnswer(200, { ...AGREED, start_utc: '2026-12-17T16:00' }).ok, false)
  assert.equal(readAnswer(200, { ...AGREED, status: 'maybe' }).ok, false)
  assert.equal(readAnswer(200, { ...AGREED, timezone: 'Mars/Base' }).timezone, '')
})

test('the snapshot splits chat messages from this Starter\'s call request cards', () => {
  const list = [
    cardMessage('c2', THURSDAY_5PM, NOW - 1000),
    chatMessage('s1', BRAND, 'Hi', NOW - 2000, { type: 'SystemMessage' }),
    chatMessage('b1', BRAND, 'Yes, Thursday 5pm works for me.', NOW - 3000),
    Object.assign(cardMessage('c1', THURSDAY_5PM, NOW - 4000), { sender: { id: BRAND } }),
    chatMessage('e1', ME, '   ', NOW - 5000),
    chatMessage('m1', ME, 'Does Thursday at 5pm work for a call?', NOW - 6000),
    { id: 'n1', type: 'UserMessage', sender: null, plaintext: 'no sender', createdAt: NOW },
  ]
  const read = readMessages(list, ME, adapterApi.parseCard)
  assert.deepEqual(read.chat.map((message) => message.id), ['b1', 'm1'])
  assert.deepEqual(read.chat.map((message) => message.mine), [false, true])
  assert.deepEqual(read.cards.map((card) => card.messageId), ['c2'])
  assert.equal(read.cards[0].requestId, 'req_c2')
})

test('the snapshot names this Starter\'s requests that are no longer open, in any status, and never one from the Brand', () => {
  const read = readMessages([
    cardMessage('c1', THURSDAY_5PM, NOW - 1000),
    cardMessage('c2', THURSDAY_5PM, NOW - 2000, { status: 'declined' }),
    cardMessage('c3', THURSDAY_5PM, NOW - 3000, { status: 'booked', callType: 'free' }),
    // A status this page cannot read is not a card for the row, but it is not open either.
    cardMessage('c4', THURSDAY_5PM, NOW - 4000, { status: 'something_new' }),
    Object.assign(cardMessage('c5', THURSDAY_5PM, NOW - 5000, { status: 'declined' }), { sender: { id: BRAND } }),
    cardMessage('c6', THURSDAY_5PM, NOW - 6000, { status: 'declined', requestId: '' }),
    cardMessage('c7', THURSDAY_5PM, NOW - 7000, { status: undefined }),
  ], ME, adapterApi.parseCard)
  assert.deepEqual(read.ended, ['req_c2', 'req_c3', 'req_c4'])
  assert.deepEqual(read.cards.map((card) => card.requestId), ['req_c1', 'req_c2', 'req_c3'])
})

test('the AI quote finds the message that settled the time', () => {
  const chat = readMessages(SEED, ME, adapterApi.parseCard).chat
  assert.equal(quoteSourceAt(chat, 'Yes, Thursday 5pm works for me'), NOW - 5 * 60000)
  assert.equal(quoteSourceAt(chat, '"thursday at 5pm"'), NOW - 10 * 60000)
  assert.equal(quoteSourceAt(chat, 'never said'), 0)
  assert.equal(quoteSourceAt(chat, ''), 0)
})

test('the text match picks the newest time in the last six chat messages, in each sender\'s timezone', () => {
  const chat = readMessages([
    chatMessage('b2', BRAND, 'great', NOW - 1000),
    chatMessage('b1', BRAND, 'are you free tomorrow at 6 pm?', NOW - 2000),
    chatMessage('m1', ME, 'Friday at 10am?', NOW - 3000),
  ], ME, adapterApi.parseCard).chat
  const match = textMatch(chat, TZ, 'America/New_York')
  assert.equal(format(match.at, 'America/New_York'), 'Wed, 16 Dec · 6:00 PM')
  assert.equal(match.sourceAt, NOW - 2000)
  assert.equal(textMatch(chat.slice(0, 1), TZ, TZ), null)
  // The Brand's timezone is unknown: no time, and not the Starter's older one.
  assert.equal(textMatch(chat, TZ, ''), null)
  // The Starter's own time never needs it.
  assert.equal(format(textMatch(chat.slice(2), TZ, '').at, TZ), 'Fri, 18 Dec · 10:00 AM')
})

test('a message that names another clock than its sender\'s is not read', () => {
  const winter = new Date('2027-01-05T13:00:00.000Z')
  const summer = new Date('2027-07-06T13:00:00.000Z')
  const other = [
    ['Tomorrow 5pm EST works', 'Asia/Dubai'],
    ['tomorrow at 5pm ET', 'America/Los_Angeles'],
    ['5pm tomorrow PT?', 'America/New_York'],
    ['How about 5 p.m. PST?', 'America/New_York'],
    ['5pm eastern tomorrow', 'America/Chicago'],
    ['5 p.m. eastern tomorrow', 'America/Chicago'],
    ['Thursday 5pm Eastern Standard Time', 'Europe/Berlin'],
    ['Thursday 17:00 GMT', 'Asia/Manila'],
    ['5pm London time tomorrow?', 'Asia/Dubai'],
    ['17:00 Cebu time', 'Asia/Dubai'],
    ['5pm San Francisco time', 'Asia/Dubai'],
    ['5pm in Berlin local time', 'Asia/Dubai'],
    ['tomorrow at 5pm your time', 'Asia/Manila'],
    ['5pm tomorrow, your local time', 'Asia/Manila'],
    ['5pm in your timezone?', 'Asia/Manila'],
    ['Your time, 5pm tomorrow?', 'Asia/Manila'],
    ['5pm EST / 2pm PST', 'America/New_York'],
    ['5pm uk time', 'Asia/Dubai'],
  ]
  for (const [text, tz] of other) assert.equal(namesOtherClock(text, winter, tz), true, text)
  const own = [
    ['Tomorrow at 5pm works', 'Asia/Dubai'],
    ['tomorrow 5pm EST', 'America/New_York'],
    ['tomorrow 5pm eastern time', 'America/Toronto'],
    ['5pm PHT', 'Asia/Manila'],
    ['5pm Manila time', 'Asia/Manila'],
    ['5pm New York time', 'America/New_York'],
    ['5pm GMT', 'Europe/London'],
    ['5pm my time', 'Asia/Dubai'],
    ['5pm works, thanks for your time', 'Asia/Dubai'],
    ['5pm is a good time', 'Asia/Dubai'],
    ['5pm, or any other time', 'Asia/Dubai'],
    ['same time, 5pm?', 'Asia/Dubai'],
    ['5pm works for me, let us eat after', 'Asia/Dubai'],
    ['at 5 for a central topic', 'Asia/Dubai'],
    ['', 'Asia/Dubai'],
  ]
  for (const [text, tz] of own) assert.equal(namesOtherClock(text, winter, tz), false, text)
  // People write EST all year; the clock at that moment decides.
  assert.equal(namesOtherClock('5pm EST', summer, 'America/New_York'), false)
  assert.equal(namesOtherClock('5pm GMT', summer, 'Europe/London'), true)
})

test('the text match drops a time on another clock, and does not go back to an older one', () => {
  const read = (...messages) => readMessages(messages, ME, adapterApi.parseCard).chat
  const mine = chatMessage('m1', ME, 'Thursday 5pm?', NOW - 3000)
  assert.equal(format(textMatch(read(mine), TZ, '').at, TZ), THURSDAY_LABEL)
  assert.equal(textMatch(read(chatMessage('m2', ME, 'Thursday 5pm your time?', NOW - 2000), mine), TZ, TZ), null)
  assert.equal(textMatch(read(chatMessage('b1', BRAND, 'Make it 6pm EST', NOW - 1000), mine), TZ, TZ), null)
  assert.equal(format(textMatch(read(chatMessage('b1', BRAND, 'Thursday 11am EST', NOW - 1000), mine), TZ, 'America/New_York').at, TZ), THURSDAY_LABEL)
  // "Works for me" has no time of its own: the Starter's stands.
  assert.equal(format(textMatch(read(chatMessage('b1', BRAND, 'Works for me!', NOW - 1000), mine), TZ, '').at, TZ), THURSDAY_LABEL)
})

test('the Brand\'s timezone is needed only for a time the Brand wrote that can still be ahead', () => {
  const chat = (sender, text, at) => readMessages([chatMessage('x', sender, text, at)], ME, adapterApi.parseCard).chat
  assert.equal(needsBrandTimezone(chat(BRAND, 'tomorrow at 5pm?', NOW - 1000), NOW), true)
  assert.equal(needsBrandTimezone(chat(ME, 'tomorrow at 5pm?', NOW - 1000), NOW), false)
  assert.equal(needsBrandTimezone(chat(BRAND, 'Thanks!', NOW - 1000), NOW), false)
  assert.equal(needsBrandTimezone(chat(BRAND, 'tomorrow at 5pm?', NOW - 30 * 86400000), NOW), false)
  assert.equal(needsBrandTimezone([], NOW), false)
})

test('call types come from the Starter\'s own settings: bookable means offered', () => {
  const ok = (bookable, calendar = true) => ({ ok: true, status: 200, data: { readiness: { calendar_connected: calendar, bookable } } })
  assert.deepEqual(callTypesFrom({ free: ok(true), paid: ok(true) }), { callTypes: ['free', 'paid'], reason: '' })
  assert.deepEqual(callTypesFrom({ free: ok(false), paid: ok(true) }), { callTypes: ['paid'], reason: '' })
  assert.deepEqual(callTypesFrom({ free: { ok: false, status: 404 }, paid: ok(true) }), { callTypes: ['paid'], reason: '' })
  assert.deepEqual(callTypesFrom({ free: ok(true), paid: { ok: false, status: 500 } }), { callTypes: ['free'], reason: '' })
  assert.deepEqual(callTypesFrom({ free: ok(false), paid: ok(false) }), { callTypes: [], reason: 'no_call_types' })
  assert.deepEqual(callTypesFrom({ free: ok(false, false), paid: ok(false, false) }), { callTypes: [], reason: 'calendar_not_connected' })
  assert.deepEqual(callTypesFrom({ free: ok(false), paid: { ok: false, status: 0 } }), { callTypes: null, reason: 'unavailable' })
})

test('the open request is the newest open, still bookable card, or the one just sent', () => {
  const read = readMessages([
    cardMessage('c3', '2026-12-16T21:30:00.000Z', NOW - 1000),
    cardMessage('c2', THURSDAY_5PM, NOW - 2000, { status: 'declined' }),
    cardMessage('c1', '2026-12-18T09:00:00.000Z', NOW - 3000),
  ], ME, adapterApi.parseCard)
  // c3 closed 24 hours before its start, 15 minutes ago; c2 is declined.
  assert.equal(openRequest(read.cards, NOW, null, new Set()).requestId, 'req_c1')
  assert.equal(openRequest(read.cards, NOW, null, new Set(['req_c1'])), null)
  const sent = { requestId: 'req-new', startUtc: THURSDAY_5PM, closesUtc: '2026-12-16T16:00:00.000Z', createdAt: NOW }
  assert.equal(openRequest(read.cards, NOW, sent, new Set()).requestId, 'req-new')
})

test('the row: a suggestion, a dismissed one, a past one, and an open request', () => {
  const suggestion = { at: new Date(THURSDAY_5PM), sourceAt: NOW - 1000, status: 'agreed' }
  const base = { now: NOW, dismissed: new Set(), open: null, starterTz: TZ }
  assert.deepEqual(rowView({ ...base, suggestion }), { mode: 'suggest', label: THURSDAY_LABEL, startUtc: THURSDAY_5PM, proposed: false })
  assert.equal(rowView({ ...base, suggestion: { ...suggestion, status: 'proposed' } }).proposed, true)
  assert.deepEqual(rowView({ ...base, suggestion, dismissed: new Set([THURSDAY_5PM]) }), { mode: 'default' })
  assert.deepEqual(rowView({ ...base, suggestion: { ...suggestion, at: new Date(NOW - 1) } }), { mode: 'default' })
  assert.deepEqual(rowView({ ...base, suggestion: null }), { mode: 'default' })

  const open = { startUtc: '2026-12-18T09:00:00.000Z', createdAt: NOW - 5000 }
  // A newer message brought a different time: suggest it.
  assert.equal(rowView({ ...base, suggestion, open }).mode, 'suggest')
  // The time behind the suggestion is older than the request: the request stands.
  assert.deepEqual(rowView({ ...base, suggestion: { ...suggestion, sourceAt: NOW - 9000 }, open }), {
    mode: 'sent', label: 'Fri, 18 Dec · 10:00 AM', startUtc: '2026-12-18T09:00:00.000Z',
  })
  // The suggestion is the request's own time: Request sent for.
  assert.equal(rowView({ ...base, suggestion, open: { startUtc: THURSDAY_5PM, createdAt: NOW - 5000 } }).mode, 'sent')
})

test('a conversation counts only with exactly one other member', () => {
  assert.deepEqual(selectionOf({ conversation: { id: CONVERSATION }, others: [{ id: BRAND, name: ' Brandy ' }] }, ME), { conversationId: CONVERSATION, otherName: 'Brandy' })
  assert.equal(selectionOf({ conversation: { id: CONVERSATION }, others: [{ id: BRAND }, { id: 'mem_sb_third0000' }] }, ME), null)
  assert.equal(selectionOf({ conversation: { id: CONVERSATION }, others: [{ id: 'system' }] }, ME), null)
  assert.equal(selectionOf({ conversation: null, others: [] }, ME), null)
  assert.equal(selectionOf(null, ME), null)
  assert.equal(selectionOf({ conversation: { id: 'bad id with spaces' }, others: [{ id: BRAND }] }, ME), null)
})

/* ------------------------------ the panel page ------------------------------ */

function runPanel(url) {
  const html = decodeURIComponent(url.slice('data:text/html;charset=utf-8,'.length))
  const script = /<script>([\s\S]*)<\/script>/.exec(html)[1]
  const posted = []
  const top = { postMessage: (message, target) => posted.push({ message, target }) }
  const listeners = { message: [] }
  const tip = {
    hidden: / id="tip" hidden>/.test(html),
    style: {},
    listeners: [],
    addEventListener(type, handler) {
      this.listeners.push(handler)
    },
  }
  const row = {
    className: '',
    style: {},
    listeners: [],
    _html: '',
    set innerHTML(value) {
      this._html = value
      this.textContent = value.replace(/<[^>]+>/g, '').replace(/&times;|×/g, '×')
    },
    get innerHTML() {
      return this._html
    },
    addEventListener(type, handler) {
      this.listeners.push(handler)
    },
  }
  const sandbox = {
    document: { getElementById: (id) => ({ row, tip }[id] || null) },
    window: { top, addEventListener: (type, handler) => listeners[type].push(handler) },
  }
  vm.runInNewContext(script, sandbox)
  return {
    html,
    posted,
    row,
    tip,
    clickTip: (action) => tip.listeners.forEach((handler) => handler({ target: { closest: () => ({ getAttribute: () => action }) } })),
    send: (data, source = top) => listeners.message.forEach((handler) => handler({ data, source })),
    click: (action) => row.listeners.forEach((handler) => handler({ target: { closest: () => ({ getAttribute: () => action }) } })),
  }
}

test('the panel page is one data: URL with the marker, and its script cannot be closed early', () => {
  const url = panelUrl('nonce-x')
  assert.ok(url.startsWith('data:text/html;charset=utf-8,'))
  const html = decodeURIComponent(url.slice('data:text/html;charset=utf-8,'.length))
  assert.ok(html.includes('<meta name="' + PANEL_MARKER + '"'))
  assert.equal(html.match(/<\/script>/g).length, 1)
})

test('the panel says ready, draws each view the top window sends with its nonce, and posts clicks back', () => {
  const panel = runPanel(panelUrl('nonce-x'))
  const actions = () => panel.posted.map((entry) => entry.message.action)
  assert.deepEqual(actions(), ['rendered', 'ready'])
  assert.ok(panel.posted.every((entry) => entry.message.type === FROM_PANEL && entry.message.nonce === 'nonce-x' && entry.target === '*'))

  // A: the Figma idle row.
  assert.equal(panel.row.textContent, 'Agreed on a time?Send call request')
  assert.match(panel.row.innerHTML, /class="btn outline" data-a="open-picker">Send call request<span class="ico i-cal12"/)

  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'suggest', label: THURSDAY_LABEL, proposed: true } })
  assert.match(panel.row.innerHTML, /<span class="full">Send call request<\/span><span class="short">Send<\/span>/)
  assert.match(panel.row.innerHTML, /From the chat · not agreed yet/)
  assert.match(panel.row.innerHTML, /data-a="dismiss" aria-label="Dismiss"><span class="ico i-x20"/)
  assert.equal(panel.row.className, 'crt-row sug')
  const rendered = panel.posted[panel.posted.length - 1].message
  assert.equal(rendered.action, 'rendered')
  assert.equal(rendered.mode, 'suggest')
  assert.ok(rendered.text.includes(THURSDAY_LABEL))
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'suggest', label: THURSDAY_LABEL, proposed: false } })
  assert.match(panel.row.innerHTML, /<span class="k">From the chat<\/span><b>Thu, 17 Dec · 5:00 PM<\/b>/)

  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'sent', label: '<b>x</b>' } })
  assert.match(panel.row.innerHTML, /<span class="k">Request sent<\/span>/)
  assert.match(panel.row.innerHTML, /data-a="change"/)
  assert.match(panel.row.innerHTML, /data-a="cancel"/)
  assert.ok(panel.row.innerHTML.includes('&lt;b&gt;x&lt;/b&gt;'))
  assert.equal(panel.row.className, 'crt-row')

  // G: the booked call, with its type, and no buttons (no Join yet).
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'booked', label: THURSDAY_LABEL, callType: 'free' } })
  assert.equal(panel.row.textContent, 'Call booked · Free Call' + THURSDAY_LABEL)
  assert.doesNotMatch(panel.row.innerHTML, /data-a=/)
  assert.equal(panel.posted[panel.posted.length - 1].message.mode, 'booked')
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'booked', label: THURSDAY_LABEL, callType: '<i>' } })
  assert.equal(panel.row.textContent, 'Call booked' + THURSDAY_LABEL)
  // Until the Starter confirms it, the card's words, on the plain clock box.
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'booked', label: THURSDAY_LABEL, callType: 'free', pending: true } })
  assert.equal(panel.row.textContent, 'Waiting for you to confirm' + THURSDAY_LABEL)
  assert.match(panel.row.innerHTML, /<span class="wrap clock"><span class="ico i-clock20"/)
  assert.doesNotMatch(panel.row.innerHTML, /data-a=/)
  assert.equal(panel.posted[panel.posted.length - 1].message.mode, 'booked')

  // Wrong nonce, wrong type, or not from the top window: ignored.
  const before = panel.posted.length
  panel.send({ type: TO_PANEL, nonce: 'other', view: { mode: 'default' } })
  panel.send({ type: 'something', nonce: 'nonce-x', view: { mode: 'default' } })
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'default' } }, {})
  assert.equal(panel.posted.length, before)

  panel.click('open-picker')
  assert.equal(panel.posted[panel.posted.length - 1].message.action, 'open-picker')
})

/* ------------------------------ the controller ------------------------------ */

test('install refuses every other host, and touches nothing', () => {
  const p = page({ hostname: 'hirethestarters.com', install: true })
  assert.equal(p.controller, null)
  assert.equal(p.calls.panels.length, 0)
  assert.equal(p.calls.subscriptions.length, 0)
  assert.equal(p.layer(), null)
})

test('e2e 1: the Brand\'s "yes" to Thursday 5pm shows as the suggestion in the panel, after one read-time call', async () => {
  const p = page()
  assert.equal(p.calls.panels.length, 1)
  assert.equal(p.calls.panels[0].height, 64)
  assert.equal(p.calls.panels[0].show, true)
  assert.ok(p.calls.panels[0].url.startsWith('data:text/html'))
  assert.deepEqual(p.calls.subscriptions, [CONVERSATION])

  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()

  assert.equal(p.calls.readTime.length, 1)
  assert.deepEqual(p.calls.readTime[0].body, { conversation_id: CONVERSATION, starter_tz: TZ, brand_tz: TZ })
  assert.equal(p.calls.readTime[0].authorization, 'Bearer bearer-1')
  assert.deepEqual(p.lastPanelView(), { mode: 'suggest', label: THURSDAY_LABEL, startUtc: THURSDAY_5PM, proposed: false })
  assert.equal(p.panelWindow.messages[0].target, '*')

  p.postFromPanel({ action: 'rendered', mode: 'suggest', text: THURSDAY_LABEL + 'Send call request×' })
  const state = p.controller.snapshot()
  assert.equal(state.surface, 'panel')
  assert.deepEqual(state.view, { mode: 'suggest', label: THURSDAY_LABEL, proposed: false })
  assert.equal(state.shown.mode, 'suggest')
  assert.ok(state.firstShownAt.suggest > 0)
  assert.equal(state.readTime.readTimeCalls, 1)
  // No overlay while the panel works, and no message was sent.
  assert.equal(p.container.querySelector('[data-starters-call-request-row]'), null)
  assert.equal(p.calls.sends.length, 0)
})

test('e2e 2: a new message with no day or time makes no read-time call; a time, or a follow-up, does', async () => {
  const p = page({ readTime: () => json(200, { status: 'none', start_utc: null, timezone: '', quote: '', reason: 'No time yet.' }) })
  p.ready()
  p.deliver(CONVERSATION, [chatMessage('a1', BRAND, 'Can we hop on a call sometime?', NOW - 9000)])
  await settle()
  assert.equal(p.calls.readTime.length, 1)

  const more = [chatMessage('a2', BRAND, 'Great, sounds good', NOW - 8000), chatMessage('a1', BRAND, 'Can we hop on a call sometime?', NOW - 9000)]
  p.deliver(CONVERSATION, more)
  await settle()
  assert.equal(p.calls.readTime.length, 1, 'no day or time: no read')

  // The same snapshot again (a read receipt, say) reads nothing either.
  p.deliver(CONVERSATION, more)
  await settle()
  assert.equal(p.calls.readTime.length, 1)

  p.deliver(CONVERSATION, [chatMessage('a3', ME, 'Friday at 10am?', NOW - 7000)].concat(more))
  await settle()
  assert.equal(p.calls.readTime.length, 2, 'a time: read')
})

test('after a found time the next three messages are read even without time talk', async () => {
  const p = page()
  p.ready()
  let list = SEED.slice()
  p.deliver(CONVERSATION, list)
  await settle()
  assert.equal(p.calls.readTime.length, 1)
  for (let index = 1; index <= 4; index += 1) {
    list = [chatMessage('f' + index, BRAND, 'ok thanks', NOW - 4000 + index)].concat(list)
    p.deliver(CONVERSATION, list)
    await settle()
  }
  // Each agreed answer starts the three follow-ups again, so all four are read.
  assert.equal(p.calls.readTime.length, 5)
})

test('follow-ups stop after three messages once the AI finds no time', async () => {
  const answers = [json(200, AGREED)]
  const none = json(200, { status: 'none', start_utc: null, reason: 'They cancelled.' })
  const p = page({ readTime: (index) => answers[index] || none })
  p.ready()
  let list = SEED.slice()
  p.deliver(CONVERSATION, list)
  await settle()
  for (let index = 1; index <= 5; index += 1) {
    list = [chatMessage('g' + index, BRAND, 'ok thanks', NOW - 4000 + index)].concat(list)
    p.deliver(CONVERSATION, list)
    await settle()
  }
  assert.equal(p.calls.readTime.length, 4)
})

test('call request cards do not count as chat messages for the gate', async () => {
  const p = page()
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  const reads = p.calls.readTime.length
  p.deliver(CONVERSATION, [cardMessage('c9', THURSDAY_5PM, NOW - 100)].concat(SEED))
  await settle()
  assert.equal(p.calls.readTime.length, reads)
})

test('a failed read-time call falls back to the text match without blocking anything', async () => {
  for (const readTime of [json(500, { message: 'down' }), json(403, {}), new TypeError('network'), json(200, { status: 'none', start_utc: null, reason: 'cap_reached' }), json(200, { status: 'none', start_utc: null, reason: 'switched_off' }), json(200, { status: 'none', start_utc: null, reason: 'ai_unavailable' })]) {
    const p = page({ readTime })
    p.ready()
    p.deliver(CONVERSATION, [chatMessage('t1', BRAND, 'are you free tomorrow at 6 pm?', NOW - 1000)])
    await settle()
    const view = p.lastPanelView()
    assert.equal(view.mode, 'suggest', String(readTime.status || readTime.message))
    assert.equal(view.label, 'Wed, 16 Dec · 6:00 PM')
    assert.equal(view.proposed, false)
    assert.equal(p.controller.snapshot().readTime.lastOutcome, 'text-match')
  }
})

test('a 401 from read-time gets one retry with a fresh bearer', async () => {
  const p = page({ readTime: (index) => (index === 0 ? json(401, {}) : json(200, AGREED)) })
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.deepEqual(p.calls.bearers, [false, true])
  assert.equal(p.lastPanelView().mode, 'suggest')
})

// The two shapes of window.getXanoAuthToken a Messages page can carry. Each
// keeps one saved token and trades the Memberstack cookie for a new one only
// when it has none or is told to refresh. The inline helper on the page reads
// one value, getXanoAuthToken(forceRefresh = false), so any object counts as
// "refresh"; scheduling-auth.js and scheduling-bridge.js read
// getXanoAuthToken(options) and look at options.forceRefresh.
function tokenHelper(shape) {
  const helper = { trades: 0, args: [] }
  let saved = null
  helper.getXanoAuthToken = async function (value) {
    helper.args.push(value)
    const refresh = shape === 'inline' ? Boolean(value) : Boolean(value && value.forceRefresh)
    if (refresh) saved = null
    if (saved) return saved
    helper.trades += 1
    saved = 'xano-' + helper.trades
    return saved
  }
  return helper
}

test('read-time reuses the page helper\'s saved Xano token and refreshes it only after a 401', async () => {
  for (const shape of ['inline', 'options']) {
    const helper = tokenHelper(shape)
    const p = page({ readTime: (index) => (index === 1 ? json(401, {}) : json(200, AGREED)) })
    delete p.env.getBearer
    p.win.getXanoAuthToken = helper.getXanoAuthToken
    p.ready()
    p.deliver(CONVERSATION, SEED)
    await settle()
    // A second conversation with an agreed time: a second read, the same token.
    // Its first answer is a 401, so the row asks once for a fresh token.
    p.select({ conversation: { id: OTHER_CONVERSATION }, others: [{ id: BRAND }] })
    p.deliver(OTHER_CONVERSATION, SEED)
    await settle()
    assert.equal(p.calls.readTime.length, 3, shape)
    // Never { forceRefresh: false }: the inline helper would read that object as "refresh".
    assert.deepEqual(helper.args, [undefined, undefined, { forceRefresh: true }], shape)
    assert.equal(helper.trades, 2, shape)
  }
})

test('read-time with no Xano bearer falls back to the text match', async () => {
  const p = page()
  p.env.getBearer = async () => ''
  p.ready()
  p.deliver(CONVERSATION, SEED.slice(1))
  await settle()
  assert.equal(p.lastPanelView().label, THURSDAY_LABEL)
  assert.equal(p.controller.snapshot().readTime.lastOutcome, 'text-match')
  // The Brand's own "Thursday 5pm" needs the Brand's timezone, which cannot be
  // asked for without a bearer.
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.equal(p.lastPanelView().mode, 'default')
  assert.equal(p.calls.brandTimezone.length, 0)
})

test('a panel that is not ready within 8 seconds gives way to the same row over the chat', async () => {
  const p = page()
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.equal(p.controller.snapshot().surface, 'pending')
  assert.ok([...p.timers.values()].some((timer) => timer.ms === PANEL_FALLBACK_MS))
  p.fireTimers(PANEL_FALLBACK_MS)
  await settle()

  const snapshot = p.controller.snapshot()
  assert.equal(snapshot.surface, 'overlay')
  assert.equal(p.panel.destroyed, true)
  const overlay = p.container.querySelector('[data-starters-call-request-row]')
  assert.equal(overlay.getAttribute('data-starters-call-request-row'), 'suggest')
  assert.ok(overlay.textContent.includes(THURSDAY_LABEL))
  assert.ok(overlay.textContent.includes('Send call request'))
  assert.equal(snapshot.shown.mode, 'suggest')
  // The container became the overlay's positioning box; a wide inbox keeps the
  // two-column layout.
  assert.equal(p.container.style.position, 'relative')
  assert.equal(p.layer().classList.contains('scr-narrow'), false)

  // A panel that says ready too late is ignored.
  p.ready()
  assert.equal(p.controller.snapshot().surface, 'overlay')
})

test('a one-column inbox (under 645 px) gets the full-width overlay and the bottom-sheet picker', async () => {
  const p = page({ panel: 'rejects', width: 400 })
  await settle()
  assert.equal(p.layer().classList.contains('scr-narrow'), true)
  // The page widens: the next draw measures again.
  p.container.clientWidth = 900
  p.controller.render()
  assert.equal(p.layer().classList.contains('scr-narrow'), false)
})

test('a panel TalkJS refuses, or no panel API at all, draws the overlay at once', async () => {
  for (const options of [{ panel: 'rejects' }, { panel: 'throws' }, { noPanelApi: true }]) {
    const p = page(options)
    await settle()
    assert.equal(p.controller.snapshot().surface, 'overlay', JSON.stringify(options))
    assert.equal(p.container.querySelector('[data-starters-call-request-row]').getAttribute('data-starters-call-request-row'), 'default')
  }
})

test('panel messages with another nonce, or from another window after ready, are ignored', async () => {
  const p = page()
  p.postFromPanel({ action: 'ready', nonce: 'guess' })
  assert.equal(p.controller.snapshot().surface, 'pending')
  p.ready()
  assert.equal(p.controller.snapshot().surface, 'panel')
  p.postFromPanel({ action: 'open-picker' }, { postMessage() {} })
  assert.equal(p.controller.snapshot().dialog, '')
  p.postFromPanel({ action: 'open-picker' })
  assert.equal(p.controller.snapshot().dialog, 'picker')
})

test('a panel page TalkJS loads again takes over: the newest ready frame gets the view', async () => {
  const p = page()
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  const reloaded = { messages: [], postMessage(message) { this.messages.push(message) } }
  p.postFromPanel({ action: 'ready' }, reloaded)
  assert.equal(reloaded.messages.length, 1)
  assert.equal(reloaded.messages[0].view.mode, 'suggest')
  assert.equal(p.controller.snapshot().panelReadies, 2)
  // The old frame is no longer the panel.
  p.postFromPanel({ action: 'open-picker' })
  assert.equal(p.controller.snapshot().dialog, '')
  p.postFromPanel({ action: 'open-picker' }, reloaded)
  assert.equal(p.controller.snapshot().dialog, 'picker')
})

test('Q7: a dismissed time stays hidden after a reload until a newer message brings a different time', async () => {
  const p = page()
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  p.postFromPanel({ action: 'dismiss' })
  assert.deepEqual(p.lastPanelView(), { mode: 'default' })
  assert.deepEqual(JSON.parse(p.storageMap.get(DISMISSED_KEY_PREFIX + CONVERSATION)), [THURSDAY_5PM])

  // A reload: a new page with the same storage.
  const again = page({ storage: Object.fromEntries(p.storageMap) })
  again.ready()
  again.deliver(CONVERSATION, SEED)
  await settle()
  assert.deepEqual(again.lastPanelView(), { mode: 'default' })

  // A newer message with the same time keeps it hidden; a different time shows.
  const friday = '2026-12-18T09:00:00.000Z'
  const sameTime = [chatMessage('x1', BRAND, 'so Thursday 5pm then', NOW - 1000)].concat(SEED)
  again.deliver(CONVERSATION, sameTime)
  await settle()
  assert.deepEqual(again.lastPanelView(), { mode: 'default' })
})

test('Q7: a newer message with a different time brings a new suggestion after a dismissal', async () => {
  const friday = '2026-12-18T09:00:00.000Z'
  const p = page({ readTime: (index) => json(200, index === 0 ? AGREED : { ...AGREED, start_utc: friday, quote: 'Friday 10am instead?' }) })
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  p.postFromPanel({ action: 'dismiss' })
  p.deliver(CONVERSATION, [chatMessage('y1', BRAND, 'Actually, Friday 10am instead?', NOW - 1000)].concat(SEED))
  await settle()
  assert.deepEqual(p.lastPanelView(), { mode: 'suggest', label: 'Fri, 18 Dec · 10:00 AM', startUtc: friday, proposed: false })
})

/* ---------- picker and adapter ---------- */

async function overlayPage(options = {}) {
  const p = page(Object.assign({ panel: 'rejects' }, options))
  p.deliver(CONVERSATION, options.messages || SEED)
  await settle()
  return p
}

function rowButton(p, action) {
  return p.container.querySelector('[data-starters-call-request-row]').querySelector('[data-a="' + action + '"]')
}

test('e2e 3: the picker opens with the suggested time and sends it through the adapter; the row then shows Request sent', async () => {
  const p = await overlayPage()
  rowButton(p, 'open-picker').click()
  await settle()

  let snapshot = p.controller.snapshot()
  assert.equal(snapshot.dialog, 'picker')
  assert.deepEqual({ date: snapshot.picker.date, time: snapshot.picker.time }, { date: '2026-12-17', time: '17:00' })
  assert.equal(snapshot.picker.sendEnabled, true)
  assert.deepEqual(snapshot.callTypes, ['free'])
  // Who books what, from the Starter's call types; client mode closes booking 24 hours before.
  assert.equal(snapshot.picker.help, 'Brandy books a Free Call. Booking closes 24 hours before the call.')
  assert.equal(snapshot.picker.calendarLink, false)
  // Same timezone for both: no "sees" line.
  assert.equal(p.container.querySelector('[data-starters-call-request-tz]').hasAttribute('hidden'), true)
  assert.deepEqual(p.calls.settings.map((call) => [call.type, call.method, /^Bearer bearer-\d+$/.test(call.authorization)]), [['free', 'GET', true], ['paid', 'GET', true]])
  const send = p.container.querySelector('[data-starters-call-request-send]')
  assert.equal(send.textContent, 'Send to Brandy')

  send.click()
  await settle()

  // Exactly one card, posted by the adapter in client mode, as an open call request.
  assert.equal(p.calls.sends.length, 1)
  const custom = p.calls.sends[0].params.custom
  assert.equal(p.calls.sends[0].id, CONVERSATION)
  assert.equal(custom.type, 'call_request')
  assert.equal(custom.status, 'open')
  assert.equal(custom.startUtc, THURSDAY_5PM)
  assert.equal(custom.starterTz, TZ)
  assert.equal(custom.brandTz, TZ)
  assert.equal(custom.callTypes, 'free')

  snapshot = p.controller.snapshot()
  assert.equal(snapshot.dialog, '')
  assert.deepEqual(snapshot.view, { mode: 'sent', label: THURSDAY_LABEL, proposed: false })
  const overlay = p.container.querySelector('[data-starters-call-request-row]')
  assert.equal(overlay.textContent, 'Request sent' + THURSDAY_LABEL + 'ChangeCancel')
  assert.ok(rowButton(p, 'change'))
  assert.ok(rowButton(p, 'cancel'))
  // Sending closes the first-time tip for good.
  assert.equal(p.storageMap.get(TIP_KEY_PREFIX + ME), '1')

  // The card arriving in the conversation keeps the row on Request sent,
  // and is not a chat message for the gate.
  const reads = p.calls.readTime.length
  p.deliver(CONVERSATION, [cardMessage('msg_card_new', THURSDAY_5PM, NOW + 10, { requestId: 'req-new-1' })].concat(SEED))
  await settle()
  assert.equal(p.controller.snapshot().view.mode, 'sent')
  assert.equal(p.calls.readTime.length, reads)
})

// The page that sent a request keeps its own copy until the chat shows the
// card. Once the card is there, the card decides, as after a reload.
test('after sending, the row follows the card: it leaves Request sent when the card is no longer open, without a reload', async () => {
  const cardIn = (status) => [cardMessage('msg_card_new', THURSDAY_5PM, NOW + 10, Object.assign({ requestId: 'req-new-1', status }, status === 'booked' ? { callType: 'free' } : {}))].concat(SEED)
  // The last one is a status this page does not know.
  for (const status of ['booked', 'declined', 'expired', 'cancelled', 'replaced', 'slot_taken', 'call_cancelled', 'something_new']) {
    const p = await overlayPage()
    rowButton(p, 'open-picker').click()
    await settle()
    p.container.querySelector('[data-starters-call-request-send]').click()
    await settle()
    p.deliver(CONVERSATION, cardIn('open'))
    await settle()
    assert.equal(p.controller.snapshot().view.mode, 'sent', status)

    p.deliver(CONVERSATION, cardIn(status))
    await settle()
    const { view } = p.controller.snapshot()
    assert.notEqual(view.mode, 'sent', status)
    if (status === 'booked') assert.equal(view.mode, 'booked')
    assert.equal(rowButton(p, 'change'), null, status)
    assert.equal(rowButton(p, 'cancel'), null, status)
    const reloaded = await overlayPage({ messages: cardIn(status) })
    assert.deepEqual(view, reloaded.controller.snapshot().view, status)
  }
})

test('a card that closed before the send answered does not come back as Request sent', async () => {
  let answer
  const p = await overlayPage({ adapterOptions: { mode: 'server' }, serverFetch: () => new Promise((resolve) => { answer = resolve }) })
  rowButton(p, 'open-picker').click()
  await settle()
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  p.deliver(CONVERSATION, [cardMessage('msg_card_new', THURSDAY_5PM, NOW + 10, { requestId: 'req-s1', status: 'declined' })].concat(SEED))
  await settle()
  answer(json(200, { request: { request_id: 'req-s1', status: 'open', start_utc: THURSDAY_5PM, closes_utc: '2026-12-17T14:00:00.000Z', starter_tz: TZ, brand_tz: TZ, call_types: ['free'] } }))
  await settle()
  assert.equal(p.controller.snapshot().dialog, '')
  assert.notEqual(p.controller.snapshot().view.mode, 'sent')
})

test('as shipped, the row sends through JP\'s backend and posts no card of its own', async () => {
  const posts = []
  const p = await overlayPage({
    adapterOptions: { mode: undefined },
    serverFetch: async (url, init) => {
      if (!url.endsWith('/talkjs/call-request/send/v3')) return json(500, {})
      posts.push(JSON.parse(init.body))
      return json(200, { request: { request_id: 'req-s1', status: 'open', start_utc: THURSDAY_5PM, closes_utc: '2026-12-16T16:00:00.000Z', starter_tz: TZ, brand_tz: TZ, call_types: ['free'] } })
    },
  })
  rowButton(p, 'open-picker').click()
  await settle()
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  assert.deepEqual(posts, [{ conversation_id: CONVERSATION, start_utc: THURSDAY_5PM, starter_tz: TZ, brand_tz: TZ, call_types: ['free'] }])
  assert.equal(p.calls.sends.length, 0)
  assert.deepEqual(p.controller.snapshot().view, { mode: 'sent', label: THURSDAY_LABEL, proposed: false })
})

test('a card from the Brand with the same request id does not end the Starter\'s request', async () => {
  const p = await overlayPage()
  rowButton(p, 'open-picker').click()
  await settle()
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  const forged = Object.assign(cardMessage('forged', THURSDAY_5PM, NOW + 10, { requestId: 'req-new-1', status: 'declined' }), { sender: { id: BRAND } })
  p.deliver(CONVERSATION, [forged].concat(SEED))
  await settle()
  assert.equal(p.controller.snapshot().view.mode, 'sent')
})

test('an error reason from the adapter (calendar clash, too soon) shows in the picker, and nothing is marked sent', async () => {
  for (const [status, reason] of [[409, 'calendar_clash'], [422, 'too_soon']]) {
    const posts = []
    const p = await overlayPage({
      adapterOptions: { mode: 'server' },
      serverFetch: async (url, init) => {
        posts.push({ url, body: JSON.parse(init.body) })
        return json(status, { reason })
      },
    })
    rowButton(p, 'open-picker').click()
    await settle()
    p.container.querySelector('[data-starters-call-request-send]').click()
    await settle()
    assert.equal(posts.length, 1)
    assert.ok(posts[0].url.endsWith('/talkjs/call-request/send/v3'))
    assert.deepEqual(posts[0].body.call_types, ['free'])
    const snapshot = p.controller.snapshot()
    assert.equal(snapshot.dialog, 'picker')
    assert.equal(snapshot.picker.note, adapterApi.REASONS[reason])
    assert.equal(snapshot.picker.lastResult, reason)
    assert.equal(snapshot.picker.sendEnabled, true)
    assert.equal(snapshot.view.mode, 'suggest')
  }
})

test('the client-mode too-soon rule shows inline for a time under 24 hours away', async () => {
  const p = await overlayPage()
  rowButton(p, 'open-picker').click()
  await settle()
  const date = p.container.querySelector('[data-starters-call-request-date]')
  const time = p.container.querySelector('[data-starters-call-request-time]')
  // The page's clock is Tue, 15 Dec 10:45 PM: 10:30 PM the next day is 15 minutes short.
  date.value = '2026-12-16'
  time.value = '22:30'
  time.dispatch('input')
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  assert.equal(p.controller.snapshot().picker.note, adapterApi.REASONS.too_soon)
  assert.equal(p.calls.sends.length, 0)
  time.value = '23:00'
  time.dispatch('input')
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  assert.equal(p.calls.sends.length, 1)
})

test('the picker explains, and will not send, when the Starter offers no call type or the settings cannot be read', async () => {
  const cases = [
    [{ free: json(200, BOOKABLE(false)), paid: json(200, BOOKABLE(false)) }, 'no_call_types'],
    [{ free: json(500, {}), paid: json(200, BOOKABLE(false)) }, 'unavailable'],
  ]
  for (const [settings, reason] of cases) {
    const p = await overlayPage({ settings })
    rowButton(p, 'open-picker').click()
    await settle()
    const snapshot = p.controller.snapshot()
    assert.equal(snapshot.picker.note, adapterApi.REASONS[reason], reason)
    assert.equal(snapshot.picker.calendarLink, false)
    assert.equal(snapshot.picker.help, '')
    assert.equal(snapshot.picker.sendEnabled, false)
    p.container.querySelector('[data-starters-call-request-send]').click()
    await settle()
    assert.equal(p.calls.sends.length, 0)
  }
})

test('C: with no calendar the picker links to the dashboard calendar, keeps the time, and reads the settings again when the tab is back', async () => {
  let connected = false
  const p = await overlayPage({
    settings: {
      get free() { return json(200, connected ? BOOKABLE(true) : { readiness: { calendar_connected: false, bookable: false } }) },
      get paid() { return json(404, {}) },
    },
  })
  rowButton(p, 'open-picker').click()
  await settle()
  let snapshot = p.controller.snapshot()
  assert.equal(snapshot.picker.calendarLink, true)
  assert.equal(snapshot.picker.note, '')
  assert.equal(snapshot.picker.sendEnabled, false)
  const link = p.container.querySelector('[data-a="connect-calendar"]')
  assert.equal(link.tagName, 'A')
  // A fixed same-site path (the Starter dashboard's Calendar section), never
  // another origin and never built from data.
  assert.equal(CALENDAR_PAGE, '/starter-dashboard')
  assert.equal(link.getAttribute('href'), '/starter-dashboard')
  assert.equal(link.getAttribute('target'), '_blank')
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer')
  assert.equal(link.textContent, 'Connect calendar')
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  assert.equal(p.calls.sends.length, 0)

  // A focus without the link pressed reads nothing.
  const reads = p.calls.settings.length
  p.fireWindow('focus')
  await settle()
  assert.equal(p.calls.settings.length, reads)

  // The Starter connects a calendar in the other tab and comes back.
  link.click()
  connected = true
  p.fireWindow('focus')
  await settle()
  snapshot = p.controller.snapshot()
  assert.equal(p.calls.settings.length, reads + 2)
  assert.equal(snapshot.picker.calendarLink, false)
  assert.deepEqual({ date: snapshot.picker.date, time: snapshot.picker.time }, { date: '2026-12-17', time: '17:00' })
  assert.equal(snapshot.picker.sendEnabled, true)
  // Only once per press.
  p.fireWindow('focus')
  await settle()
  assert.equal(p.calls.settings.length, reads + 2)
})

test('the picker shows the Brand\'s time when read-time says the time was meant in another timezone', async () => {
  const p = await overlayPage({ readTime: json(200, { ...AGREED, start_utc: '2026-12-17T14:00:00.000Z', timezone: 'America/New_York', quote: '9am EST' }) })
  rowButton(p, 'open-picker').click()
  await settle()
  const tz = p.container.querySelector('[data-starters-call-request-tz]')
  assert.equal(tz.hasAttribute('hidden'), false)
  // Same day for both: the Brand's time only, in bold (11180:1844).
  assert.equal(tz.textContent, 'Brandy sees 9:00 AM in New York')
  assert.equal(tz.querySelector('b').textContent, '9:00 AM')
  // Another day for the Brand: the date too.
  const time = p.container.querySelector('[data-starters-call-request-time]')
  time.value = '02:00'
  time.dispatch('input')
  assert.equal(tz.textContent, 'Brandy sees Wed, 16 Dec · 8:00 PM in New York')
  time.value = '15:00'
  time.dispatch('input')
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  assert.equal(p.calls.sends[0].params.custom.brandTz, 'America/New_York')
})

test('the default pill opens an empty picker; Escape and the scrim close it', async () => {
  const p = await overlayPage({ messages: [chatMessage('h1', BRAND, 'Thanks for the portfolio!', NOW - 1000)] })
  assert.equal(p.calls.readTime.length, 0)
  rowButton(p, 'open-picker').click()
  await settle()
  let snapshot = p.controller.snapshot()
  assert.deepEqual({ date: snapshot.picker.date, time: snapshot.picker.time }, { date: '', time: '' })
  assert.equal(snapshot.picker.sendEnabled, false)
  p.doc.key('Escape')
  assert.equal(p.controller.snapshot().dialog, '')
  rowButton(p, 'open-picker').click()
  p.container.querySelector('.scr-scrim') // no class selector support: use the attribute
  p.container.querySelector('[data-a="close"]').click()
  assert.equal(p.controller.snapshot().dialog, '')
})

test('an open request shows Request sent for; Change and Cancel go through the adapter and show its reason inline', async () => {
  const friday = '2026-12-18T09:00:00.000Z'
  const p = await overlayPage({ messages: [cardMessage('c1', friday, NOW - 1000)].concat(SEED.map((message) => ({ ...message, createdAt: message.createdAt - 3600000 }))) })
  // The agreed time is older than the open card, so the card stands.
  assert.deepEqual(p.controller.snapshot().view, { mode: 'sent', label: 'Fri, 18 Dec · 10:00 AM', proposed: false })

  rowButton(p, 'change').click()
  await settle()
  let snapshot = p.controller.snapshot()
  assert.equal(snapshot.dialog, 'change')
  assert.deepEqual({ date: snapshot.picker.date, time: snapshot.picker.time }, { date: '2026-12-18', time: '10:00' })
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  snapshot = p.controller.snapshot()
  assert.equal(snapshot.picker.note, adapterApi.REASONS.backend_not_connected)
  assert.equal(p.calls.sends.length, 0)

  p.doc.key('Escape')
  rowButton(p, 'cancel').click()
  assert.equal(p.controller.snapshot().dialog, 'cancel')
  p.container.querySelector('[data-starters-call-request-cancel]').click()
  await settle()
  assert.ok(p.container.textContent.includes(adapterApi.REASONS.backend_not_connected))
  assert.equal(p.calls.sends.length, 0)
  assert.equal(p.controller.snapshot().view.mode, 'sent')
})

test('in server mode a successful cancel puts the row back to the plain button', async () => {
  const friday = '2026-12-18T09:00:00.000Z'
  const p = await overlayPage({
    messages: [cardMessage('c1', friday, NOW - 1000)],
    adapterOptions: { mode: 'server' },
    serverFetch: async () => json(200, { request: { request_id: 'req_c1', status: 'cancelled', start_utc: friday, closes_utc: '2026-12-18T07:00:00.000Z', starter_tz: TZ, brand_tz: TZ, call_types: ['free'] } }),
  })
  rowButton(p, 'cancel').click()
  p.container.querySelector('[data-starters-call-request-cancel]').click()
  await settle()
  assert.equal(p.controller.snapshot().dialog, '')
  assert.deepEqual(p.controller.snapshot().view, { mode: 'default', label: '', proposed: false })
})

test('a newer agreed time than the open request turns the row back into a suggestion, sent as a new request', async () => {
  const friday = '2026-12-18T09:00:00.000Z'
  const p = await overlayPage({ messages: [cardMessage('c1', friday, NOW - 3600000)].concat(SEED) })
  // The agreed Thursday came after the Friday card: the row suggests it.
  assert.deepEqual(p.controller.snapshot().view, { mode: 'suggest', label: THURSDAY_LABEL, proposed: false })
  rowButton(p, 'open-picker').click()
  await settle()
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  assert.equal(p.calls.sends.length, 1)
  assert.equal(p.calls.sends[0].params.custom.startUtc, THURSDAY_5PM)
  assert.deepEqual(p.controller.snapshot().view, { mode: 'sent', label: THURSDAY_LABEL, proposed: false })
})

test('Q6: the first-time tip shows once per member', async () => {
  const p = await overlayPage()
  assert.equal(p.controller.snapshot().tip, true)
  const tip = p.container.querySelector('[data-starters-call-request-tip]')
  assert.equal(tip.textContent, 'NewSend a call requestAgreed on a time in the chat? Send it here and the brand can book it from the chat.Got it')
  tip.querySelector('[data-a="tip-got-it"]').click()
  assert.equal(p.controller.snapshot().tip, false)
  assert.equal(p.storageMap.get(TIP_KEY_PREFIX + ME), '1')

  const reload = await overlayPage({ storage: Object.fromEntries(p.storageMap) })
  assert.equal(reload.controller.snapshot().tip, false)
  const otherMember = await overlayPage({ storage: Object.fromEntries(p.storageMap), memberId: 'mem_sb_otherstarter000' })
  assert.equal(otherMember.controller.snapshot().tip, true)
})

test('the tip waits for the row, and steps aside for the picker', async () => {
  const p = page()
  await settle()
  assert.equal(p.controller.snapshot().tip, false, 'no tip before the row shows')
  p.ready()
  assert.equal(p.controller.snapshot().tip, true)
  p.postFromPanel({ action: 'open-picker' })
  assert.equal(p.controller.snapshot().tip, false)
  p.doc.key('Escape')
  assert.equal(p.controller.snapshot().tip, true)
})

test('the tip sits in the panel, which grows for it, so it covers no message', async () => {
  const p = page()
  await settle()
  assert.equal(p.calls.panels[0].height, PANEL_HEIGHT)
  assert.deepEqual(p.panel.heights, [], 'the panel keeps its height until the row shows')
  p.ready()
  assert.deepEqual(p.panel.heights, [PANEL_HEIGHT + TIP_ROOM])
  assert.equal(p.lastPanelTip(), true)
  assert.equal(p.controller.snapshot().tipPlace, 'panel')
  assert.equal(p.container.querySelector('[data-starters-call-request-tip]'), null, 'nothing is drawn over the chat')

  // A redraw or a new suggestion asks TalkJS for nothing more.
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.equal(p.controller.snapshot().view.mode, 'suggest')
  assert.equal(p.lastPanelTip(), true)
  assert.deepEqual(p.panel.heights, [PANEL_HEIGHT + TIP_ROOM])

  // The picker hides the tip but keeps its room, so the chat does not jump.
  p.postFromPanel({ action: 'open-picker' })
  assert.equal(p.lastPanelTip(), false)
  assert.equal(p.lastPanelRoom(), true)
  assert.deepEqual(p.panel.heights, [PANEL_HEIGHT + TIP_ROOM])
  p.doc.key('Escape')
  assert.equal(p.lastPanelTip(), true)

  p.postFromPanel({ action: 'tip-got-it' })
  assert.equal(p.storageMap.get(TIP_KEY_PREFIX + ME), '1')
  assert.equal(p.lastPanelTip(), false)
  assert.equal(p.lastPanelRoom(), false)
  assert.equal(p.controller.snapshot().tip, false)
  assert.equal(p.controller.snapshot().tipPlace, '')
  assert.deepEqual(p.panel.heights, [PANEL_HEIGHT + TIP_ROOM, PANEL_HEIGHT])
})

test('a member who has seen the tip gets a panel that never grows', async () => {
  const p = page({ storage: { [TIP_KEY_PREFIX + ME]: '1' } })
  await settle()
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.deepEqual(p.panel.heights, [])
  assert.equal(p.lastPanelTip(), false)
  assert.equal(p.controller.snapshot().tip, false)
})

test('an open request has no tip and gives the room back; without Send the panel never grows', async () => {
  const p = page()
  await settle()
  p.ready()
  p.deliver(CONVERSATION, [cardMessage('c1', '2026-12-18T09:00:00.000Z', NOW - 1000)])
  await settle()
  assert.equal(p.controller.snapshot().view.mode, 'sent')
  assert.equal(p.lastPanelTip(), false)
  assert.deepEqual(p.panel.heights, [PANEL_HEIGHT + TIP_ROOM, PANEL_HEIGHT])

  const quiet = page({ canSend: false })
  await settle()
  quiet.deliver(CONVERSATION, [cardMessage('c1', '2026-12-18T09:00:00.000Z', NOW - 1000)])
  await settle()
  quiet.ready()
  assert.equal(quiet.controller.snapshot().surface, 'panel')
  assert.deepEqual(quiet.panel.heights, [])
  assert.equal(quiet.lastPanelTip(), false)
})

test('a panel page that is ready before TalkJS hands over the panel gets the tip once it does', async () => {
  const p = page()
  p.ready()
  assert.equal(p.controller.snapshot().surface, 'panel')
  assert.equal(p.controller.snapshot().tip, false)
  assert.equal(p.container.querySelector('[data-starters-call-request-tip]'), null)
  await settle()
  assert.equal(p.controller.snapshot().tipPlace, 'panel')
  assert.deepEqual(p.panel.heights, [PANEL_HEIGHT + TIP_ROOM])
})

test('a panel that cannot grow keeps the row, and the tip goes over the chat as before', async () => {
  for (const panelResize of [false, 'throws']) {
    const p = page({ panelResize })
    await settle()
    p.ready()
    assert.equal(p.controller.snapshot().tipPlace, 'chat', String(panelResize))
    assert.equal(p.lastPanelTip(), false)
    const tip = p.container.querySelector('[data-starters-call-request-tip]')
    tip.querySelector('[data-a="tip-got-it"]').click()
    assert.equal(p.controller.snapshot().tip, false)
    assert.equal(p.storageMap.get(TIP_KEY_PREFIX + ME), '1')
  }
})

test('the panel page draws the tip above the row only when told to, and posts its Got it', () => {
  const panel = runPanel(panelUrl('nonce-x'))
  assert.equal(panel.tip.hidden, true)
  assert.ok(panel.html.indexOf('id="tip"') < panel.html.indexOf('id="row"'))
  const markup = /<div class="tip-room" id="tip" hidden>([\s\S]*)<div class="crt-row"/.exec(panel.html)[1]
  assert.equal(markup.replace(/<[^>]+>/g, ''), 'NewSend a call requestAgreed on a time in the chat? Send it here and the brand can book it from the chat.Got it')
  assert.match(markup, /<button type="button" class="scr-tip-ok" data-a="tip-got-it">Got it<\/button>/)

  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'default' }, room: true, tip: true })
  assert.equal(panel.tip.hidden, false)
  assert.equal(panel.tip.style.visibility, '')
  // The row says what it said before: the tip is no part of it.
  assert.equal(panel.posted[panel.posted.length - 1].message.text, 'Agreed on a time?Send call request')
  panel.clickTip('tip-got-it')
  const last = panel.posted[panel.posted.length - 1].message
  assert.deepEqual([last.action, last.type, last.nonce], ['tip-got-it', FROM_PANEL, 'nonce-x'])
  // The picker is open: the tip is gone but keeps its room, so the row stays put.
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'default' }, room: true, tip: false })
  assert.equal(panel.tip.hidden, false)
  assert.equal(panel.tip.style.visibility, 'hidden')
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'default' }, room: false, tip: false })
  assert.equal(panel.tip.hidden, true)
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'default' }, room: 'yes', tip: 'yes' })
  assert.equal(panel.tip.hidden, true)
  assert.equal(panel.tip.style.visibility, 'hidden')

  // 12 px around the 138 px tip, and no tip in a panel that did not grow.
  const style = panelStyle()
  assert.equal(TIP_ROOM, 162)
  assert.ok(style.includes('.tip-room{height:162px;padding:12px;'))
  assert.ok(style.includes('.tip-room[hidden]{display:none}'))
  assert.ok(style.includes('.tip-room .scr-tip{width:416px;max-width:100%}'))
  assert.ok(style.includes('@media (max-height:225px){.tip-room{display:none}}'))
  assert.ok(style.includes('.tip-room .scr-tip-ok{width:100%;height:30px;padding:0 10.75px;border:1.25px solid #EFFBA8;'))
})

test('a group chat, or no selection, hides the row and reads nothing', async () => {
  const p = page({ selection: { conversation: { id: CONVERSATION }, others: [{ id: BRAND }, { id: 'mem_sb_third00000000' }] } })
  assert.equal(p.calls.panels.length, 0)
  assert.equal(p.calls.subscriptions.length, 0)
  p.select({ conversation: { id: CONVERSATION }, others: [{ id: BRAND, name: 'Brandy' }] })
  p.ready()
  await settle()
  assert.equal(p.calls.panels.length, 1)
  assert.equal(p.panel.shown, true)
  p.select({ conversation: null, others: [] })
  assert.equal(p.panel.shown, false)
  assert.equal(p.calls.unsubscribed, 1)
  assert.equal(p.controller.snapshot().view.mode, 'hidden')
})

test('switching conversations reads only the new one, and coming back reads only what is new', async () => {
  const p = page()
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  p.select({ conversation: { id: OTHER_CONVERSATION }, others: [{ id: BRAND }] })
  p.deliver(OTHER_CONVERSATION, [chatMessage('o1', BRAND, 'Thanks!', NOW - 100)])
  await settle()
  assert.equal(p.calls.readTime.length, 1)
  assert.deepEqual(p.lastPanelView(), { mode: 'default' })
  p.select({ conversation: { id: CONVERSATION }, others: [{ id: BRAND }] })
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.equal(p.calls.readTime.length, 1)
  assert.equal(p.lastPanelView().label, THURSDAY_LABEL)
  assert.deepEqual(p.calls.subscriptions, [CONVERSATION, OTHER_CONVERSATION, CONVERSATION])
})

test('a page that re-mounted tears the old row down, and a second install replaces the first', async () => {
  const p = page({ install: true })
  p.ready()
  p.isCurrent.value = false
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.equal(p.calls.readTime.length, 0)
  assert.equal(p.panel.destroyed, true)
  assert.equal(p.controller.snapshot().installed, false)

  const first = page({ install: true })
  const second = page({ install: true })
  assert.equal(first.controller.snapshot().installed, false)
  assert.equal(second.controller.snapshot().installed, true)
  assert.equal(row.snapshot().installed, true)
})

test('nothing is ever sent without the Starter pressing Send', async () => {
  const p = await overlayPage()
  rowButton(p, 'open-picker').click()
  await settle()
  p.doc.key('Escape')
  rowButton(p, 'dismiss').click()
  await settle()
  assert.equal(p.calls.sends.length, 0)
})

test('a double press on Send sends one card: the second press is ignored while the first is in flight', async () => {
  const p = await overlayPage()
  rowButton(p, 'open-picker').click()
  await settle()
  const send = p.container.querySelector('[data-starters-call-request-send]')
  // Raw events, so the fake button's disabled state cannot hide a missing guard.
  send.dispatch('click')
  send.dispatch('click')
  await settle()
  assert.equal(p.calls.sends.length, 1)
  assert.equal(p.controller.snapshot().view.mode, 'sent')
})

test('a read-time call that hangs gives up after 20 s, and a second 401 is not retried: both fall back to the text match', async () => {
  const hanging = page({ readTime: () => new Promise(() => {}) })
  hanging.ready()
  hanging.deliver(CONVERSATION, SEED)
  await settle()
  assert.equal(hanging.controller.snapshot().readTime.lastOutcome, '')
  assert.ok([...hanging.timers.values()].some((timer) => timer.ms === 20000))
  hanging.fireTimers(20000)
  await settle()
  assert.equal(hanging.controller.snapshot().readTime.lastOutcome, 'text-match')
  assert.equal(hanging.lastPanelView().label, THURSDAY_LABEL)

  const refused = page({ readTime: () => json(401, {}) })
  refused.ready()
  // The Starter's own time, which needs no other request.
  refused.deliver(CONVERSATION, SEED.slice(1))
  await settle()
  assert.equal(refused.lastPanelView().label, THURSDAY_LABEL)
  assert.equal(refused.calls.readTime.length, 2)
  assert.deepEqual(refused.calls.bearers, [false, true])
  assert.equal(refused.controller.snapshot().readTime.lastOutcome, 'text-match')
})

test('the AI quote and reason and the Brand\'s name never reach the row as markup', async () => {
  const markup = '<img src=x onerror=alert(1)>'
  const answer = json(200, { ...AGREED, quote: markup + 'Yes, Thursday 5pm works for me', reason: '<script>alert(2)</script>' })
  const selection = { conversation: { id: CONVERSATION }, others: [{ id: BRAND, name: markup }] }

  // The panel page gets the view only: a mode, the time label, a flag.
  const panelled = page({ readTime: answer, selection })
  panelled.ready()
  panelled.deliver(CONVERSATION, SEED)
  await settle()
  const posted = JSON.stringify(panelled.panelWindow.messages)
  assert.ok(!posted.includes('<img') && !posted.includes('<script') && !posted.includes('alert('))
  assert.deepEqual(Object.keys(panelled.lastPanelView()).sort(), ['label', 'mode', 'proposed', 'startUtc'])
  assert.ok(!JSON.stringify(panelled.controller.snapshot()).includes('alert('))

  // The overlay and the picker set text, never HTML: the name stays text.
  const drawn = await overlayPage({ readTime: answer, selection })
  rowButton(drawn, 'open-picker').click()
  await settle()
  assert.equal(drawn.container.querySelector('[data-starters-call-request-send]').textContent, 'Send to ' + markup)
  assert.equal(drawn.container.querySelectorAll('img').length, 0)
  assert.equal(drawn.container.querySelectorAll('script').length, 0)
  assert.ok(!drawn.container.textContent.includes('alert(2)'))
})

test('the snapshot never carries member or conversation ids', async () => {
  const p = page()
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  const text = JSON.stringify(p.controller.snapshot())
  assert.ok(!text.includes(ME))
  assert.ok(!text.includes(BRAND))
  assert.ok(!text.includes(CONVERSATION))
})

/* ---------- the Figma design (US-004 restyle) ---------- */

const fs = require('node:fs')
const path = require('node:path')
const ASSETS = path.join(__dirname, '..', 'assets', 'call-request-row')

function panelStyle() {
  const html = decodeURIComponent(panelUrl('n').slice('data:text/html;charset=utf-8,'.length))
  return /<style>([\s\S]*?)<\/style>/.exec(html)[1]
}

test('each row icon is the exact Figma SVG file, drawn at its own size as a data URL', () => {
  assert.deepEqual(fs.readdirSync(ASSETS).sort(), Object.values(ICON_FILES).map(([file]) => file).sort())
  const style = panelStyle()
  for (const [name, [file, size]] of Object.entries(ICON_FILES)) {
    const svg = fs.readFileSync(path.join(ASSETS, file), 'utf8')
    assert.equal(ICONS[name], svg, file + ' differs from the module')
    assert.match(svg, new RegExp('width="' + size + '" height="' + size + '"'), file + ' size')
    if (name === 'down16') continue
    const rule = new RegExp('\\.i-' + name + '\\{width:' + size + 'px;height:' + size + 'px;background-image:url\\("data:image/svg\\+xml,([^"]+)"\\)\\}').exec(style)
    assert.ok(rule, name + ' has no rule in the panel page')
    assert.equal(decodeURIComponent(rule[1]), svg)
  }
  assert.doesNotMatch(style, /background-size/)
  // No raw markup inside the panel page's stylesheet.
  assert.equal(style.includes('<'), false)
})

test('the panel page wears the Figma tokens: 64 px row, silver top line, sunny-melon spotted time, 36 px icon boxes', () => {
  const style = panelStyle()
  assert.equal(PANEL_HEIGHT, 64)
  assert.ok(style.includes('.crt-row{height:64px;display:flex;align-items:center;gap:12px;padding:10px 16px;border-top:2px solid #EEE;background:#fff;'))
  assert.ok(style.includes('.crt-row.sug{background:#EFFBA8}'))
  assert.ok(style.includes('.crt-row.sug .wrap{background:#434B43}'))
  assert.ok(style.includes('.crt-row .wrap.ok{background:#81D187}'))
  assert.ok(style.includes('.crt-row .btn.primary{background:#1E211E;color:#fff}'))
  // A phone shows E with Change alone (Figma E), so the time reads in full.
  assert.ok(style.includes('@media (max-width:420px){.crt-row{padding:8px 12px}.crt-row .wrap.clock{width:32px;height:32px}.crt-row .full{display:none}.crt-row .short{display:inline}.crt-row .btn.cancel{display:none}}'))
  // Small buttons are Figma's 30 px with the 1.25 px border inside.
  assert.ok(style.includes('.crt-row .btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 10.75px;border:1.25px solid #1E211E;'))
  const panel = runPanel(panelUrl('nonce-x'))
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'sent', label: THURSDAY_LABEL } })
  assert.match(panel.row.innerHTML, /<button type="button" class="btn outline cancel" data-a="cancel">Cancel<\/button>/)
})

test('QA: Figma button and tip sizes (30 px small buttons, 46 / 42 px Send, a 138 px tip)', async () => {
  const p = await overlayPage()
  const css = p.doc.head.children[0].textContent
  const L = '[' + LAYER_ATTRIBUTE + ']'
  assert.ok(css.includes(L + ' .scr-link{display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 10.75px;border:1.25px solid #1E211E;'))
  assert.ok(css.includes(L + ' .scr-tip-ok{width:100%;height:30px;padding:0 10.75px;border:1.25px solid #EFFBA8;'))
  assert.ok(css.includes(L + ' .scr-send{display:flex;align-items:center;justify-content:center;width:100%;height:46px;padding:0 18.75px;'))
  assert.ok(css.includes(L + '.scr-narrow .scr-send{height:42px;padding:0 14.75px}'))
  // Tip 11184:1850: 14 + 28 + 6 + 40 + 6 + 30 + 14 = 138, with no extra margin on Got it.
  assert.ok(css.includes('padding:14px 16px;display:flex;flex-direction:column;gap:6px;'))
  assert.ok(css.includes(L + ' .scr-tip-title{display:flex;align-items:center;gap:8px;height:28px;font-size:14px;font-weight:600;line-height:24px}'))
  assert.ok(css.includes(L + ' .scr-tip-new{padding:4px 6px;border-radius:3px;background:#fff;color:#1E211E;font-size:12px;font-weight:700;line-height:20px}'))
  assert.ok(css.includes(L + ' .scr-tip-body{font-size:12px;line-height:20px;color:#fff}'))
  assert.doesNotMatch(css, /scr-tip-ok\{[^}]*margin/)
})

test('QA: on a phone Cancel lives in the Change sheet; it confirms, then cancels through the adapter', async () => {
  const friday = '2026-12-18T09:00:00.000Z'
  const p = await overlayPage({
    messages: [cardMessage('c1', friday, NOW - 1000)],
    adapterOptions: { mode: 'server' },
    serverFetch: async () => json(200, { request: { request_id: 'req_c1', status: 'cancelled', start_utc: friday, closes_utc: '2026-12-18T07:00:00.000Z', starter_tz: TZ, brand_tz: TZ, call_types: ['free'] } }),
  })
  // The row's own Cancel is the one a phone hides.
  assert.equal(rowButton(p, 'cancel').getAttribute('class'), 'btn outline cancel')
  rowButton(p, 'change').click()
  await settle()
  assert.equal(p.controller.snapshot().dialog, 'change')
  const link = p.container.querySelector('[data-a="cancel-request"]')
  assert.equal(link.textContent, 'Cancel this request')
  link.click()
  // The same confirm step as the row's Cancel.
  assert.equal(p.controller.snapshot().dialog, 'cancel')
  p.container.querySelector('[data-starters-call-request-cancel]').click()
  await settle()
  assert.equal(p.controller.snapshot().dialog, '')
  assert.equal(p.controller.snapshot().view.mode, 'default')
  assert.equal(p.calls.sends.length, 0)

  // A new request's sheet has no Cancel.
  const fresh = await overlayPage()
  rowButton(fresh, 'open-picker').click()
  await settle()
  assert.equal(fresh.container.querySelector('[data-a="cancel-request"]'), null)
})

test('QA: in client mode the Change sheet\'s Cancel shows the adapter\'s reason, and nothing is sent', async () => {
  const friday = '2026-12-18T09:00:00.000Z'
  const p = await overlayPage({ messages: [cardMessage('c1', friday, NOW - 1000)] })
  rowButton(p, 'change').click()
  await settle()
  p.container.querySelector('[data-a="cancel-request"]').click()
  p.container.querySelector('[data-starters-call-request-cancel]').click()
  await settle()
  assert.ok(p.container.textContent.includes(adapterApi.REASONS.backend_not_connected))
  assert.equal(p.controller.snapshot().view.mode, 'sent')
  assert.equal(p.calls.sends.length, 0)
})

test('G: a booked call keeps its row until the call is over, by call type', () => {
  const start = '2026-12-16T09:00:00.000Z'
  const at = Date.parse(start)
  const booked = (extra) => readMessages([cardMessage('b1', start, NOW - 1000, Object.assign({ status: 'booked', callType: 'free' }, extra))], ME, adapterApi.parseCard).cards
  assert.equal(bookedCall(booked(), at + 29 * 60000).requestId, 'req_b1')
  assert.equal(bookedCall(booked(), at + CALL_MINUTES.free * 60000), null)
  assert.equal(bookedCall(booked({ callType: 'paid' }), at + 59 * 60000).requestId, 'req_b1')
  assert.equal(bookedCall(booked({ callType: 'paid' }), at + 60 * 60000), null)
  // No known type: the longer call.
  assert.equal(bookedCall(booked({ callType: undefined }), at + 59 * 60000).requestId, 'req_b1')
  assert.equal(bookedCall(booked({ status: 'open' }), NOW), null)
  assert.equal(bookedCall([], NOW), null)
})

test('G: the row view puts an open request first, then a booked call, and a newer different time above both', () => {
  const base = { now: NOW, dismissed: new Set(), open: null, starterTz: TZ }
  const booked = { startUtc: THURSDAY_5PM, createdAt: NOW - 5000, callType: 'paid' }
  assert.deepEqual(rowView({ ...base, suggestion: null, booked }), { mode: 'booked', label: THURSDAY_LABEL, startUtc: THURSDAY_5PM, callType: 'paid', pending: false })
  for (const [bookingState, pending] of [['pending', true], ['confirmed', false], ['completed', false], ['', false]]) {
    assert.equal(rowView({ ...base, suggestion: null, booked: { ...booked, bookingState } }).pending, pending, bookingState)
  }
  assert.equal(rowView({ ...base, suggestion: null, booked: { ...booked, callType: 'other' } }).callType, '')
  const open = { startUtc: '2026-12-18T09:00:00.000Z', createdAt: NOW - 4000 }
  assert.equal(rowView({ ...base, suggestion: null, booked, open }).mode, 'sent')
  // The booked call's own time never comes back as a suggestion.
  const same = { at: new Date(THURSDAY_5PM), sourceAt: NOW - 1000, status: 'agreed' }
  assert.equal(rowView({ ...base, suggestion: same, booked }).mode, 'booked')
  // A newer message with another time does.
  const other = { at: new Date('2026-12-18T09:00:00.000Z'), sourceAt: NOW - 1000, status: 'agreed' }
  assert.equal(rowView({ ...base, suggestion: other, booked }).mode, 'suggest')
  assert.equal(rowView({ ...base, suggestion: { ...other, sourceAt: NOW - 9000 }, booked }).mode, 'booked')
})

test('G: a booked card in the chat shows the booked row with its call type, no buttons, and no tip', async () => {
  const p = await overlayPage({ messages: [cardMessage('b1', THURSDAY_5PM, NOW - 1000, { status: 'booked', callType: 'free' })] })
  const overlay = p.container.querySelector('[data-starters-call-request-row]')
  assert.equal(overlay.getAttribute('data-starters-call-request-row'), 'booked')
  assert.equal(overlay.textContent, 'Call booked · Free Call' + THURSDAY_LABEL)
  assert.equal(overlay.querySelectorAll('[data-a]').length, 0)
  const snapshot = p.controller.snapshot()
  assert.equal(snapshot.view.mode, 'booked')
  assert.equal(snapshot.shown.mode, 'booked')
  assert.ok(snapshot.firstShownAt.booked > 0)
  assert.equal(snapshot.tip, false)
})

test('G: a booking the Starter has not confirmed says so, as its card does, and becomes Call booked once it is', async () => {
  const cardIn = (bookingState) => [cardMessage('b1', THURSDAY_5PM, NOW - 1000, { status: 'booked', callType: 'free', bookingState })]
  const p = await overlayPage({ messages: cardIn('pending') })
  const row = () => p.container.querySelector('[data-starters-call-request-row]')
  assert.equal(row().getAttribute('data-starters-call-request-row'), 'booked')
  assert.equal(row().textContent, 'Waiting for you to confirm' + THURSDAY_LABEL)
  assert.equal(row().querySelectorAll('[data-a]').length, 0)
  assert.equal(p.controller.snapshot().tip, false)
  p.deliver(CONVERSATION, cardIn('confirmed'))
  await settle()
  assert.equal(row().textContent, 'Call booked · Free Call' + THURSDAY_LABEL)
})

test('the drawn-over rows match the panel page: A, B with the short mobile label, and E keeps Change and Cancel', async () => {
  const idle = await overlayPage({ messages: [chatMessage('h1', BRAND, 'Thanks for the portfolio!', NOW - 1000)] })
  const a = idle.container.querySelector('[data-starters-call-request-row]')
  assert.equal(a.textContent, 'Agreed on a time?Send call request')
  assert.equal(rowButton(idle, 'open-picker').getAttribute('class'), 'btn outline')

  const spotted = await overlayPage()
  const b = spotted.container.querySelector('[data-starters-call-request-row]')
  assert.equal(b.getAttribute('class'), 'crt-row scr-overlay-row sug')
  assert.equal(b.textContent, 'From the chat' + THURSDAY_LABEL + 'Send call requestSend')
  assert.equal(rowButton(spotted, 'dismiss').getAttribute('aria-label'), 'Dismiss')

  const friday = '2026-12-18T09:00:00.000Z'
  const sent = await overlayPage({ messages: [cardMessage('c1', friday, NOW - 1000)] })
  assert.ok(rowButton(sent, 'change'))
  assert.ok(rowButton(sent, 'cancel'))
})

test('the first-time tip, the picker and its sheet carry the Figma pieces', async () => {
  const p = await overlayPage()
  const tip = p.container.querySelector('[data-starters-call-request-tip]')
  assert.equal(tip.querySelector('[data-a="tip-got-it"]').getAttribute('class'), 'scr-tip-ok')
  rowButton(p, 'open-picker').click()
  await settle()
  const send = p.container.querySelector('[data-starters-call-request-send]')
  const box = send.parentNode
  assert.equal(box.getAttribute('class'), 'scr-box')
  // The grabber (shown on a phone), the title with the x icon, the two fields.
  assert.equal(box.children[0].getAttribute('class'), 'scr-grab')
  assert.equal(box.children[1].textContent, 'Send a call request')
  assert.ok(box.querySelector('[data-a="close"]'))
  assert.equal(box.children[2].getAttribute('class'), 'scr-fields')
  const css = p.doc.head.children[0].textContent
  assert.ok(css.includes('.scr-box{position:absolute;right:max(16px,calc(62% - 400px));bottom:160px;width:384px;'))
  assert.ok(css.includes('.scr-send:disabled{background:#E4E4E4;border-color:#E4E4E4;color:#CCCDCC;cursor:default}'))
  assert.ok(css.includes('.scr-narrow .scr-box{left:0;right:0;bottom:0;width:auto;max-width:none;border:0;border-radius:20px 20px 0 0;padding:10px 16px 24px;box-shadow:none}'))
  assert.ok(css.includes('.scr-narrow .scr-scrim{background:rgba(0,0,0,.45)}'))
  assert.ok(css.includes('.scr-tip{position:absolute;right:max(12px,calc(62% - 428px));bottom:172px;width:416px;'))
})

test('server mode leaves the closing rule out of the picker\'s help line, and two call types read as a choice', async () => {
  const p = await overlayPage({
    adapterOptions: { mode: 'server' },
    settings: { free: json(200, BOOKABLE(true)), paid: json(200, BOOKABLE(true)) },
    serverFetch: async () => json(500, {}),
  })
  rowButton(p, 'open-picker').click()
  await settle()
  assert.equal(p.controller.snapshot().picker.help, 'Brandy picks Free Call or Paid Call when booking.')
})

/* ------------------------------ PostHog (US-007) ------------------------------ */

const ALLOWED_KEYS = adapterApi.ANALYTICS_KEYS
const FRIDAY_10AM = '2026-12-18T09:00:00.000Z'

// utils/posthog-track.js's StartersTrack, recording each event.
function tracker() {
  const events = []
  return { events, track(name, props) { events.push({ name, props: JSON.parse(JSON.stringify(props)) }) } }
}

const names = (t) => t.events.map((event) => event.name)

async function sendFromPicker(p) {
  rowButton(p, 'open-picker').click()
  await settle()
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
}

test('US-007: the panel\'s suggestion sends call_request_suggestion_shown once it is drawn, not on a redraw, a new read or a panel reload', async () => {
  const t = tracker()
  const p = page({ tracker: t })
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  // Posted to the panel, not drawn yet.
  assert.deepEqual(t.events, [])
  p.postFromPanel({ action: 'rendered', mode: 'suggest', text: THURSDAY_LABEL })
  // Thursday 17:00 Berlin is 42 h 15 min after Tuesday 22:45.
  assert.deepEqual(t.events, [{ name: 'call_request_suggestion_shown', props: { role: 'starter', source: 'ai', hours_until_call: 42 } }])

  // A redraw, the same messages again, a follow-up that keeps the time, and
  // the panel page loading again (TalkJS redrew the chat).
  p.postFromPanel({ action: 'rendered', mode: 'suggest', text: THURSDAY_LABEL })
  p.deliver(CONVERSATION, SEED)
  p.deliver(CONVERSATION, [chatMessage('m3', ME, 'Great, see you then', NOW - 1000)].concat(SEED))
  await settle()
  assert.equal(p.calls.readTime.length, 2)
  p.ready()
  p.postFromPanel({ action: 'rendered', mode: 'suggest', text: THURSDAY_LABEL })
  assert.deepEqual(names(t), ['call_request_suggestion_shown'])
})

test('US-007: a suggestion in another conversation, or a new time, counts again; coming back to one already shown does not', async () => {
  const t = tracker()
  const p = page({ tracker: t, readTime: (index) => json(200, index < 2 ? AGREED : { ...AGREED, start_utc: FRIDAY_10AM, quote: 'Friday 10am instead?' }) })
  const drawn = () => p.postFromPanel({ action: 'rendered', mode: 'suggest', text: '' })
  p.ready()
  p.deliver(CONVERSATION, SEED)
  await settle()
  drawn()
  p.select({ conversation: { id: OTHER_CONVERSATION }, others: [{ id: BRAND, name: 'Brandy' }] })
  p.deliver(OTHER_CONVERSATION, SEED)
  await settle()
  drawn()
  assert.equal(t.events.length, 2)
  // Back to the first conversation: the same suggestion, drawn again.
  p.select({ conversation: { id: CONVERSATION }, others: [{ id: BRAND, name: 'Brandy' }] })
  drawn()
  assert.equal(t.events.length, 2)
  // A newer message brings Friday 10am instead.
  p.deliver(CONVERSATION, [chatMessage('f1', BRAND, 'Actually, Friday 10am instead?', NOW - 1000)].concat(SEED))
  await settle()
  drawn()
  assert.deepEqual(names(t), ['call_request_suggestion_shown', 'call_request_suggestion_shown', 'call_request_suggestion_shown'])
  assert.deepEqual(t.events.map((event) => event.props.hours_until_call), [42, 42, 59])
})

test('US-007: a text-match suggestion (read-time did not read the chat) says source text', async () => {
  const t = tracker()
  const p = page({ tracker: t, readTime: json(500, {}) })
  p.ready()
  p.deliver(CONVERSATION, [chatMessage('t1', BRAND, 'are you free tomorrow at 6 pm?', NOW - 1000)])
  await settle()
  p.postFromPanel({ action: 'rendered', mode: 'suggest', text: '' })
  // Wednesday 18:00 Berlin, 19 h 15 min away.
  assert.deepEqual(t.events, [{ name: 'call_request_suggestion_shown', props: { role: 'starter', source: 'text', hours_until_call: 19 } }])
})

test('US-007: the overlay counts its suggestion once when it draws it; opening and closing the picker sends nothing more', async () => {
  const t = tracker()
  const p = await overlayPage({ tracker: t })
  assert.deepEqual(names(t), ['call_request_suggestion_shown'])
  rowButton(p, 'open-picker').click()
  await settle()
  p.doc.key('Escape')
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.deepEqual(names(t), ['call_request_suggestion_shown'])
})

test('US-007: the x sends call_request_suggestion_dismissed once; with no suggestion on the row it sends nothing', async () => {
  const t = tracker()
  const p = page({ tracker: t })
  p.ready()
  // A dismiss with nothing suggested yet.
  p.postFromPanel({ action: 'dismiss' })
  p.deliver(CONVERSATION, SEED)
  await settle()
  p.postFromPanel({ action: 'rendered', mode: 'suggest', text: '' })
  p.postFromPanel({ action: 'dismiss' })
  p.postFromPanel({ action: 'dismiss' })
  assert.deepEqual(p.lastPanelView(), { mode: 'default' })
  assert.deepEqual(names(t), ['call_request_suggestion_shown', 'call_request_suggestion_dismissed'])
  assert.deepEqual(t.events[1].props, { role: 'starter', source: 'ai', hours_until_call: 42 })
})

test('US-007 e2e 1: a request sent from the suggestion records exactly one call_request_sent with the allowed properties', async () => {
  const t = tracker()
  const p = await overlayPage({ tracker: t })
  await sendFromPicker(p)
  assert.equal(p.calls.sends.length, 1)
  const sent = t.events.filter((event) => event.name === 'call_request_sent')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].props, { role: 'starter', call_types: ['free'], status: 'open', source: 'ai', hours_until_call: 42 })
  // The card arriving and the row redrawing Request sent add nothing.
  p.deliver(CONVERSATION, [cardMessage('msg_card_new', THURSDAY_5PM, NOW + 10, { requestId: 'req-new-1' })].concat(SEED))
  await settle()
  assert.equal(p.controller.snapshot().view.mode, 'sent')
  assert.deepEqual(names(t), ['call_request_suggestion_shown', 'call_request_sent'])
  for (const event of t.events) assert.deepEqual(Object.keys(event.props).filter((key) => !ALLOWED_KEYS.includes(key)), [], event.name)
})

test('US-007: a request sent from the plain button has no source; a send the adapter refuses records nothing', async () => {
  const t = tracker()
  const p = await overlayPage({ tracker: t, messages: [chatMessage('h1', BRAND, 'Thanks for the portfolio!', NOW - 1000)] })
  rowButton(p, 'open-picker').click()
  await settle()
  p.container.querySelector('[data-starters-call-request-date]').value = '2026-12-18'
  const time = p.container.querySelector('[data-starters-call-request-time]')
  time.value = '10:00'
  time.dispatch('input')
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  assert.equal(p.calls.sends.length, 1)
  assert.deepEqual(t.events, [{ name: 'call_request_sent', props: { role: 'starter', call_types: ['free'], status: 'open', hours_until_call: 59 } }])

  for (const [status, reason] of [[409, 'calendar_clash'], [422, 'too_soon'], [500, '']]) {
    const refused = tracker()
    const q = await overlayPage({ tracker: refused, adapterOptions: { mode: 'server' }, serverFetch: async () => json(status, reason ? { reason } : {}) })
    await sendFromPicker(q)
    assert.equal(q.controller.snapshot().dialog, 'picker', reason)
    assert.deepEqual(names(refused), ['call_request_suggestion_shown'], reason)
  }
})

test('US-007: a cancel the adapter confirms sends call_request_cancelled once; a Change, or a cancel it refuses, sends nothing', async () => {
  // Client mode answers backend_not_connected to both.
  const t = tracker()
  const p = await overlayPage({ tracker: t, messages: [cardMessage('c1', FRIDAY_10AM, NOW - 1000)] })
  rowButton(p, 'change').click()
  await settle()
  p.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  p.doc.key('Escape')
  rowButton(p, 'cancel').click()
  p.container.querySelector('[data-starters-call-request-cancel]').click()
  await settle()
  assert.deepEqual(t.events, [])

  // Server mode: a Change goes through, then the Cancel.
  const server = tracker()
  const posts = []
  const request = (status, startUtc) => ({ request_id: 'req_c2', status, start_utc: startUtc, closes_utc: '2026-12-19T07:00:00.000Z', starter_tz: TZ, brand_tz: TZ, call_types: ['free'] })
  const q = await overlayPage({
    tracker: server,
    messages: [cardMessage('c1', FRIDAY_10AM, NOW - 1000)],
    adapterOptions: { mode: 'server' },
    serverFetch: async (url) => {
      posts.push(url.split('/').slice(-2)[0])
      return json(200, { request: url.includes('/change/') ? request('open', '2026-12-19T09:00:00.000Z') : request('cancelled', '2026-12-19T09:00:00.000Z') })
    },
  })
  rowButton(q, 'change').click()
  await settle()
  q.container.querySelector('[data-starters-call-request-date]').value = '2026-12-19'
  const time = q.container.querySelector('[data-starters-call-request-time]')
  time.value = '10:00'
  time.dispatch('input')
  q.container.querySelector('[data-starters-call-request-send]').click()
  await settle()
  assert.equal(q.controller.snapshot().view.mode, 'sent')
  assert.deepEqual(server.events, [])
  rowButton(q, 'cancel').click()
  q.container.querySelector('[data-starters-call-request-cancel]').click()
  await settle()
  assert.deepEqual(posts, ['change', 'cancel'])
  assert.equal(q.controller.snapshot().view.mode, 'default')
  // The request as the Starter cancelled it: open, Saturday 10:00 Berlin, 83 h away.
  assert.deepEqual(server.events, [{ name: 'call_request_cancelled', props: { role: 'starter', call_types: ['free'], status: 'open', hours_until_call: 83 } }])
})

test('US-007 e2e 2: with the tracker missing or throwing, the suggestion, the dismiss and the send all still work', async () => {
  const variants = [
    ['no StartersTrack', {}],
    ['StartersTrack.track throws', { tracker: { track() { throw new Error('posthog down') } } }],
    ['StartersTrack is not usable', { tracker: { track: 'nope' } }],
    ['the adapter has no trackAction', { tracker: tracker(), trackAction: null }],
    ['the adapter\'s trackAction throws', { tracker: tracker(), trackAction() { throw new Error('boom') } }],
  ]
  for (const [label, options] of variants) {
    const p = await overlayPage(options)
    // The suggestion drew despite the failing tracker.
    assert.equal(p.container.querySelector('[data-starters-call-request-row]').getAttribute('data-starters-call-request-row'), 'suggest', label)
    await sendFromPicker(p)
    assert.equal(p.calls.sends.length, 1, label)
    assert.equal(p.calls.sends[0].params.custom.startUtc, THURSDAY_5PM, label)
    assert.deepEqual(p.controller.snapshot().view, { mode: 'sent', label: THURSDAY_LABEL, proposed: false }, label)
    assert.equal(p.container.querySelector('[data-starters-call-request-row]').textContent, 'Request sent' + THURSDAY_LABEL + 'ChangeCancel', label)
    assert.equal(p.controller.snapshot().dialog, '', label)
    if (options.tracker && options.tracker.events) assert.deepEqual(options.tracker.events, [], label)
    // Only a throwing trackAction reaches the row's own catch, which names a
    // code on the staging console.
    assert.equal(p.calls.warnings.includes('[messages-call-request] tracking failed'), typeof options.trackAction === 'function', label)

    const q = await overlayPage(options)
    rowButton(q, 'dismiss').click()
    assert.equal(q.controller.snapshot().view.mode, 'default', label)
    assert.deepEqual(JSON.parse(q.storageMap.get(DISMISSED_KEY_PREFIX + CONVERSATION)), [THURSDAY_5PM], label)
  }
})

test('US-007: no event carries an id, a name, a timezone, a time or message text', async () => {
  const t = tracker()
  const p = await overlayPage({ tracker: t })
  await sendFromPicker(p)
  const q = await overlayPage({ tracker: t })
  rowButton(q, 'dismiss').click()
  assert.deepEqual(names(t), ['call_request_suggestion_shown', 'call_request_sent', 'call_request_suggestion_shown', 'call_request_suggestion_dismissed'])
  const text = JSON.stringify(t.events)
  for (const secret of [CONVERSATION, ME, BRAND, 'Brandy', 'req-new-1', 'msg_card_new', THURSDAY_5PM, '2026-12-17', '17:00', '16:00', 'Thursday', 'Thu', TZ, 'Berlin', 'works for me']) {
    assert.equal(text.includes(secret), false, secret)
  }
  for (const event of t.events) assert.deepEqual(Object.keys(event.props).filter((key) => !ALLOWED_KEYS.includes(key)), [], event.name)
})

test('US-007: on any other host the row sends no event, even when its controller is created directly', async () => {
  const t = tracker()
  const p = await overlayPage({ tracker: t, hostname: 'hirethestarters.com' })
  assert.equal(p.controller.snapshot().view.mode, 'suggest')
  rowButton(p, 'dismiss').click()
  assert.deepEqual(t.events, [])
})

test('US-007: on the live site the row\'s events run, and say the time came from the text match', async () => {
  const t = tracker()
  const p = await overlayPage({ tracker: t, hostname: 'www.thestarters.com' })
  rowButton(p, 'dismiss').click()
  assert.deepEqual(names(t), ['call_request_suggestion_shown', 'call_request_suggestion_dismissed'])
  assert.deepEqual(t.events.map((event) => event.props.source), ['text', 'text'])
})

/* ------------------------------ the live site ------------------------------ */

test('on the live site the AI is never asked: the text match alone makes the suggestion', async () => {
  for (const hostname of ['thestarters.com', 'www.thestarters.com']) {
    const p = await overlayPage({ hostname })
    assert.equal(p.calls.readTime.length, 0, hostname)
    assert.deepEqual(p.controller.snapshot().view, { mode: 'suggest', label: THURSDAY_LABEL, proposed: false }, hostname)

    // A newer time in the chat takes over, still without the AI.
    p.deliver(CONVERSATION, [chatMessage('n1', BRAND, 'Actually, Friday 10am instead?', NOW - 1000)].concat(SEED))
    await settle()
    assert.equal(p.controller.snapshot().view.label, 'Fri, 18 Dec · 10:00 AM', hostname)

    // A chat with no time in it: just the plain button.
    p.deliver(CONVERSATION, [chatMessage('n2', BRAND, 'Thanks!', NOW - 1000)])
    await settle()
    assert.equal(p.controller.snapshot().view.mode, 'default', hostname)
    assert.equal(p.calls.readTime.length, 0, hostname)
    assert.equal(p.controller.snapshot().readTime.readTimeCalls, 0, hostname)
  }
})

/* ------------------------------ a Starter who may not send ------------------------------ */

const OWN_OPEN = () => [cardMessage('c1', '2026-12-18T09:00:00.000Z', NOW - 3600000)]

test('without Send, a chat with nothing to act on shows no row, no tip and no panel, and asks nothing', async () => {
  for (const panel of ['rejects', undefined]) {
    const p = page({ canSend: false, ...(panel ? { panel } : {}) })
    p.deliver(CONVERSATION, SEED)
    await settle()
    assert.equal(p.controller.snapshot().view.mode, 'hidden')
    assert.equal(p.calls.panels.length, 0)
    assert.equal(p.layer(), null)
    assert.equal(p.controller.snapshot().tip, false)
    assert.equal(p.calls.readTime.length, 0)
    assert.equal(p.calls.settings.length, 0)
    // The row's own actions do nothing either.
    for (const action of ['open-picker', 'change', 'dismiss', 'cancel']) p.controller.onRowAction(action)
    await settle()
    assert.equal(p.controller.snapshot().dialog, '')
  }
})

test('without Send, an open request keeps Cancel and loses Change, even after a newer time in the chat', async () => {
  const p = await overlayPage({ canSend: false, messages: SEED.concat(OWN_OPEN()) })
  assert.equal(p.controller.snapshot().view.mode, 'sent')
  assert.equal(rowButton(p, 'change'), null)
  // On a phone Cancel normally sits in the Change sheet; here it must stay.
  assert.equal(rowButton(p, 'cancel').getAttribute('class'), 'btn outline')
  p.controller.onRowAction('change')
  assert.equal(p.controller.snapshot().dialog, '')
  rowButton(p, 'cancel').click()
  await settle()
  assert.equal(p.controller.snapshot().dialog, 'cancel')
})

test('the Brand\'s time is read on the Brand\'s saved clock, asked for once per chat', async () => {
  const p = await overlayPage({ hostname: 'www.thestarters.com', brandTimezone: 'America/New_York', messages: [chatMessage('b1', BRAND, 'Thursday at 11am?', NOW - 1000)] })
  assert.deepEqual(p.calls.brandTimezone, [{ method: 'POST', body: { conversation_id: CONVERSATION }, authorization: 'Bearer bearer-1' }])
  // 11 AM in New York is 5 PM in Berlin.
  assert.deepEqual(p.controller.snapshot().view, { mode: 'suggest', label: THURSDAY_LABEL, proposed: false })

  p.deliver(CONVERSATION, [chatMessage('b2', BRAND, 'Or Friday 4am?', NOW - 500), chatMessage('b1', BRAND, 'Thursday at 11am?', NOW - 1000)])
  await settle()
  assert.equal(p.controller.snapshot().view.label, 'Fri, 18 Dec · 10:00 AM')
  // Another chat has another Brand, and coming back asks nothing again.
  p.select({ conversation: { id: OTHER_CONVERSATION }, others: [{ id: 'mem_sb_brandtwo000000000' }] })
  p.deliver(OTHER_CONVERSATION, [chatMessage('c1', 'mem_sb_brandtwo000000000', 'Friday 4am?', NOW - 400)])
  await settle()
  assert.deepEqual(p.calls.brandTimezone.map((call) => call.body.conversation_id), [CONVERSATION, OTHER_CONVERSATION])
  p.select({ conversation: { id: CONVERSATION }, others: [{ id: BRAND, name: 'Brandy' }] })
  p.deliver(CONVERSATION, [chatMessage('b1', BRAND, 'Thursday at 11am?', NOW - 1000)])
  await settle()
  assert.equal(p.calls.brandTimezone.length, 2)
  assert.equal(p.controller.snapshot().view.label, THURSDAY_LABEL)

  // The picker shows the same moment on the Brand's clock.
  rowButton(p, 'open-picker').click()
  await settle()
  assert.equal(p.container.querySelector('[data-starters-call-request-tz]').textContent, 'Brandy sees 11:00 AM in New York')
})

test('an unknown Brand timezone suggests nothing: null, an error, a refusal, junk or no answer', async () => {
  const messages = [chatMessage('b1', BRAND, 'Thursday at 5pm?', NOW - 1000)]
  const answers = [null, () => json(500, {}), () => json(403, { message: 'not_allowed' }), () => json(400, { message: 'invalid' }), () => new TypeError('network'), 'Not/AZone', 7, () => json(200, null), () => json(500, { brand_tz: TZ })]
  for (const brandTimezone of answers) {
    const p = await overlayPage({ hostname: 'www.thestarters.com', brandTimezone, messages })
    assert.equal(p.controller.snapshot().view.mode, 'default', String(brandTimezone))
    assert.equal(p.calls.brandTimezone.length, 1)
    // The Starter still sends: an empty picker, and no guess at the Brand's clock.
    rowButton(p, 'open-picker').click()
    await settle()
    assert.equal(p.controller.snapshot().picker.time, '')
    assert.equal(p.container.querySelector('[data-starters-call-request-tz]').hasAttribute('hidden'), true)
    // Nothing asks again in this chat.
    p.doc.key('Escape')
    p.deliver(CONVERSATION, [chatMessage('b2', BRAND, 'Or Friday at 5pm?', NOW - 500)].concat(messages))
    await settle()
    assert.equal(p.calls.brandTimezone.length, 1)
  }

  const slow = page({ hostname: 'www.thestarters.com', brandTimezone: () => new Promise(() => {}) })
  slow.ready()
  slow.deliver(CONVERSATION, messages)
  await settle()
  assert.equal(slow.lastPanelView().mode, 'default', 'no guess while it waits')
  assert.equal(BRAND_TIMEZONE_TIMEOUT_MS, 5000)
  assert.ok([...slow.timers.values()].some((timer) => timer.ms === 5000))
  slow.fireTimers(BRAND_TIMEZONE_TIMEOUT_MS)
  await settle()
  assert.equal(slow.lastPanelView().mode, 'default')
})

test('the Brand\'s timezone is not asked for when no suggestion needs it', async () => {
  const live = { hostname: 'www.thestarters.com' }
  const mine = await overlayPage({ ...live, messages: [chatMessage('m1', ME, 'Thursday at 5pm?', NOW - 1000)] })
  assert.equal(mine.controller.snapshot().view.label, THURSDAY_LABEL)
  const plain = await overlayPage({ ...live, messages: [chatMessage('b1', BRAND, 'Thanks!', NOW - 1000)] })
  const old = await overlayPage({ ...live, messages: [chatMessage('b1', BRAND, 'tomorrow at 5pm?', NOW - 30 * 86400000)] })
  const noSend = await overlayPage({ ...live, canSend: false, messages: [chatMessage('b1', BRAND, 'Thursday at 5pm?', NOW - 1000)] })
  // Staging: the AI read the chat, so the text match has nothing to do.
  const ai = await overlayPage()
  for (const p of [mine, plain, old, noSend, ai]) assert.equal(p.calls.brandTimezone.length, 0)
  // Staging, when the AI could not: the text match needs it there too.
  const fallback = await overlayPage({ readTime: json(500, {}) })
  assert.equal(fallback.calls.brandTimezone.length, 1)
  assert.equal(fallback.controller.snapshot().view.label, THURSDAY_LABEL)
})

test('without Send, the live site\'s text match suggests nothing either', async () => {
  const p = await overlayPage({ canSend: false, hostname: 'www.thestarters.com' })
  assert.equal(p.controller.snapshot().view.mode, 'hidden')
  // Nor over an open request, when a newer message names another time.
  p.deliver(CONVERSATION, SEED.concat(OWN_OPEN()))
  await settle()
  assert.deepEqual(p.controller.snapshot().view, { mode: 'sent', label: 'Fri, 18 Dec · 10:00 AM', proposed: false })
})

test('without Send, once the open request closes the row goes away and no first-time tip takes its place', async () => {
  const p = await overlayPage({ canSend: false, messages: OWN_OPEN() })
  assert.ok(rowButton(p, 'cancel'))
  p.deliver(CONVERSATION, [cardMessage('c1', '2026-12-18T09:00:00.000Z', NOW - 3600000, { status: 'cancelled' })])
  await settle()
  assert.equal(p.controller.snapshot().view.mode, 'hidden')
  assert.equal(p.container.querySelector('[data-starters-call-request-row]'), null)
  assert.equal(p.controller.snapshot().tip, false)
})

test('without Send, a booked call still shows, and the panel is made when there is something to show and hidden when there is not', async () => {
  const booked = [cardMessage('b1', THURSDAY_5PM, NOW - 1000, { status: 'booked', callType: 'free', bookingState: 'confirmed' })]
  const p = page({ canSend: false })
  p.deliver(CONVERSATION, SEED)
  await settle()
  assert.equal(p.calls.panels.length, 0)
  p.deliver(CONVERSATION, booked.concat(SEED))
  await settle()
  assert.equal(p.calls.panels.length, 1)
  p.ready()
  await settle()
  assert.equal(p.lastPanelView().mode, 'booked')

  const open = page({ canSend: false })
  open.deliver(CONVERSATION, OWN_OPEN())
  await settle()
  open.ready()
  await settle()
  assert.deepEqual([open.lastPanelView().mode, open.lastPanelView().canChange], ['sent', false])
})

test('the panel page draws Request sent without Change when the view says so', () => {
  const panel = runPanel(panelUrl('nonce-x'))
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'sent', label: THURSDAY_LABEL } })
  assert.match(panel.row.innerHTML, /data-a="change"/)
  assert.match(panel.row.innerHTML, /class="btn outline cancel" data-a="cancel"/)
  panel.send({ type: TO_PANEL, nonce: 'nonce-x', view: { mode: 'sent', label: THURSDAY_LABEL, canChange: false } })
  assert.doesNotMatch(panel.row.innerHTML, /data-a="change"/)
  assert.match(panel.row.innerHTML, /class="btn outline" data-a="cancel"/)
})

/* ------------------------------ the picker's open times (server mode) ------------------------------ */

const OWNER_PATH = '/starter/get_by_memberstack/v3'
const SLOTS_PATH = '/scheduler/get_availability/v3'
const seconds = (iso) => Date.parse(iso) / 1000
// Thursday 4, 5 and 6 PM in Berlin, and Friday 9 AM.
const OPEN = ['2026-12-17T15:00:00.000Z', THURSDAY_5PM, '2026-12-17T17:00:00.000Z', '2026-12-18T08:00:00.000Z']
const withServices = (free, paid) => ({
  free: json(200, Object.assign({}, BOOKABLE(true), { services: free })),
  paid: json(200, Object.assign({}, BOOKABLE(Boolean(paid)), { services: paid || [] })),
})
const FREE_SERVICE = { config_id: 'cfg-free', duration_minutes: 30, active: true, sync_status: 'ready' }
const PAID_SERVICE = { config_id: 'cfg-paid', duration: 60, active: true, sync_status: 'ready' }

async function serverPicker(options = {}) {
  const requests = []
  const p = await overlayPage(Object.assign({
    adapterOptions: { mode: 'server' },
    settings: withServices([FREE_SERVICE]),
    serverFetch: async (url, init) => {
      requests.push({ url, init })
      if (url.includes(OWNER_PATH)) return options.owner || json(200, { id: 7, nylas_grant_id: 'grant-1' })
      if (url.includes(SLOTS_PATH)) return typeof options.slots === 'function' ? options.slots() : options.slots || json(200, { time_slots: OPEN.map((iso) => ({ start_time: seconds(iso), end_time: seconds(iso) + 1800 })) })
      return json(500, {})
    },
  }, options.page))
  rowButton(p, 'open-picker').click()
  await settle()
  const field = () => p.container.querySelector('[data-starters-call-request-time]')
  return {
    p, requests, field,
    picker: () => p.controller.snapshot().picker,
    slotReads: () => requests.filter((entry) => entry.url.includes(SLOTS_PATH)).map((entry) => new URL(entry.url).searchParams),
    options: () => field().children.map((option) => [option.getAttribute('value'), option.textContent]),
    async pick(date) {
      const input = p.container.querySelector('[data-starters-call-request-date]')
      input.value = date
      input.dispatch('input')
      await settle()
    },
  }
}

test('server mode: the picker lists the Starter\'s open times on that date, with the suggested one picked', async () => {
  const s = await serverPicker()
  assert.equal(s.field().tagName, 'SELECT')
  assert.deepEqual(s.options(), [['', 'Pick a time'], ['16:00', '4:00 PM'], ['17:00', '5:00 PM'], ['18:00', '6:00 PM']])
  assert.deepEqual([s.picker().date, s.picker().time, s.picker().sendEnabled, s.picker().note], ['2026-12-17', '17:00', true, ''])
  // The Starter's own calendar, read as the Starter, inside one read's limit.
  const owner = s.requests.find((entry) => entry.url.includes(OWNER_PATH))
  assert.deepEqual(JSON.parse(owner.init.body), { member_id: ME })
  assert.match(owner.init.headers.Authorization, /^Bearer /)
  const [query] = s.slotReads()
  assert.deepEqual([query.get('grant_id'), query.get('configuration_id')], ['grant-1', 'cfg-free'])
  assert.equal(Number(query.get('end_time')) - Number(query.get('start_time')), 14 * 86400)
  // Friday is in the same read.
  await s.pick('2026-12-18')
  assert.deepEqual(s.options(), [['', 'Pick a time'], ['09:00', '9:00 AM']])
  assert.equal(s.slotReads().length, 1)
})

test('server mode: a time that is not open cannot be sent, and the picker says so', async () => {
  const s = await serverPicker()
  await s.pick('2026-12-18')
  // 5 PM is not open on Friday.
  assert.deepEqual([s.picker().time, s.picker().sendEnabled, s.picker().note], ['', false, adapterApi.REASONS.calendar_clash])
  s.field().value = '09:00'
  s.field().dispatch('change')
  assert.deepEqual([s.picker().sendEnabled, s.picker().note], [true, ''])
  await s.pick('2026-12-19')
  assert.deepEqual([s.options(), s.picker().sendEnabled, s.picker().note], [[['', 'Pick a time']], false, 'You have no open times that day. Pick another date.'])
})

test('server mode: with a Free Call and a Paid Call, the longer one decides the open times', async () => {
  const s = await serverPicker({ page: { settings: withServices([FREE_SERVICE], [PAID_SERVICE]) } })
  assert.equal(s.slotReads()[0].get('configuration_id'), 'cfg-paid')
})

test('server mode: today and other times inside the notice are never offered, and need no read', async () => {
  const s = await serverPicker()
  await s.pick('2026-12-16')
  // The page's clock is Tue 15 Dec 10:45 PM: only the last hours of Wednesday
  // are far enough away, and none of them is open.
  assert.deepEqual(s.options(), [['', 'Pick a time']])
  const reads = s.slotReads().length
  await s.pick('2026-12-15')
  assert.deepEqual(s.options(), [['', 'Pick a time']])
  assert.equal(s.slotReads().length, reads)
})

test('server mode: opening the picker again reads the calendar again, but the call settings only once', async () => {
  const s = await serverPicker()
  s.p.container.querySelector('[data-starters-call-request-dialog]').querySelector('[data-a="close"]').click()
  await settle()
  assert.equal(s.p.controller.snapshot().dialog, '')
  rowButton(s.p, 'open-picker').click()
  await settle()
  assert.equal(s.slotReads().length, 2)
  assert.equal(s.requests.filter((entry) => entry.url.includes(OWNER_PATH)).length, 1)
  assert.equal(s.picker().time, '17:00')
})

test('server mode: a date past the first two weeks reads its own', async () => {
  const s = await serverPicker()
  await s.pick('2027-01-20')
  assert.equal(s.slotReads().length, 2)
  // Midnight in Berlin on the chosen date.
  assert.equal(Number(s.slotReads()[1].get('start_time')), seconds('2027-01-19T23:00:00.000Z'))
})

test('server mode: when the calendar cannot be read, the plain time field stays and the backend decides', async () => {
  for (const options of [
    { slots: json(500, {}) },
    { owner: json(404, {}) },
    { page: { settings: withServices([]) } },
  ]) {
    const s = await serverPicker(options)
    assert.equal(s.field().tagName, 'INPUT')
    assert.deepEqual([s.picker().time, s.picker().sendEnabled, s.picker().note], ['17:00', true, ''])
  }
})

test('server mode: only the newest date\'s answer counts, and Send waits for it', async () => {
  const answers = []
  const slotsOn = (iso) => json(200, { time_slots: [{ start_time: seconds(iso), end_time: seconds(iso) + 1800 }] })
  const s = await serverPicker({ slots: () => new Promise((resolve) => answers.push(resolve)) })
  // Still reading: nothing can be sent yet.
  assert.deepEqual([s.picker().sendEnabled, s.picker().note], [false, 'Checking your calendar…'])
  await s.pick('2027-01-20')
  await s.pick('2027-02-20')
  assert.equal(answers.length, 3)
  answers[2](slotsOn('2027-02-20T09:00:00.000Z'))
  await settle()
  assert.deepEqual(s.options(), [['', 'Pick a time'], ['10:00', '10:00 AM']])
  // Late answers for dates the Starter has left change nothing.
  answers[0](slotsOn(THURSDAY_5PM))
  answers[1](slotsOn('2027-01-20T12:00:00.000Z'))
  await settle()
  assert.deepEqual(s.options(), [['', 'Pick a time'], ['10:00', '10:00 AM']])
  assert.equal(s.picker().date, '2027-02-20')
})

test('client mode never reads the calendar: the picker keeps its free time field', async () => {
  const p = await overlayPage({ settings: withServices([FREE_SERVICE]) })
  rowButton(p, 'open-picker').click()
  await settle()
  assert.equal(p.container.querySelector('[data-starters-call-request-time]').tagName, 'INPUT')
  assert.equal(p.controller.snapshot().picker.sendEnabled, true)
})
