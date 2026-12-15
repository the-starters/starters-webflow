const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const api = require('./call-request-adapter')

const { create, parseCard, toCustomData, cardText, fromMessageAction, EVENTS, ENDPOINTS, REASONS } = api

const NOW = Date.parse('2026-12-15T12:00:00.000Z')
const START = '2026-12-18T09:00:00.000Z'
const CLOSES = '2026-12-18T07:00:00.000Z'
const CONVERSATION = 'conv_a1b2c3'
const STAGING = 'the-starters-3-0.webflow.io'
const BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd'
const SEND_INPUT = Object.freeze({
  conversationId: CONVERSATION,
  startUtc: START,
  starterTz: 'Asia/Manila',
  brandTz: 'America/New_York',
  callTypes: ['paid', 'free'],
})
const OPEN_CUSTOM = Object.freeze({
  type: 'call_request',
  requestId: 'req_123',
  status: 'open',
  startUtc: START,
  closesUtc: CLOSES,
  starterTz: 'Asia/Manila',
  brandTz: 'America/New_York',
  callTypes: 'free,paid',
})
const CLICK = Object.freeze({ conversationId: CONVERSATION, messageId: 'msg_card1', custom: OPEN_CUSTOM })

function fakeSession(options = {}) {
  const calls = { sends: [], legacy: [], subscribed: 0, unsubscribed: 0 }
  const session = {
    conversation(id) {
      return {
        async send(params) {
          calls.sends.push({ id, params })
          if (options.sendError) throw options.sendError
          return { id: 'msg_card1' }
        },
        subscribeMessages(callback) {
          calls.subscribed += 1
          const deliver = () => callback(options.snapshot === undefined ? [] : options.snapshot, false)
          if (options.syncSnapshot) deliver()
          else if (!options.neverDeliver) setTimeout(deliver, 0)
          return { unsubscribe() { calls.unsubscribed += 1 } }
        },
      }
    },
  }
  if (options.legacy) {
    delete session.conversation
    session.getOrCreateConversation = (id) => ({
      async sendMessage(text, sendOptions) {
        calls.legacy.push({ id, text, options: sendOptions })
      },
    })
  }
  return { session, calls }
}

function stubFetch(responses) {
  const calls = []
  async function fetch(url, init) {
    calls.push({ url, init, body: JSON.parse(init.body) })
    const next = responses.shift()
    if (!next) throw new Error('unexpected request')
    if (next instanceof Error) throw next
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      async json() {
        if (next.body === undefined) throw new SyntaxError('no body')
        return next.body
      },
    }
  }
  return { fetch, calls }
}

function serverRequest(overrides) {
  return Object.assign({
    request_id: 'req_123',
    conversation_id: CONVERSATION,
    message_id: 'msg_card1',
    status: 'open',
    start_utc: START,
    closes_utc: CLOSES,
    starter_tz: 'Asia/Manila',
    brand_tz: 'America/New_York',
    call_types: ['free', 'paid'],
    call_type: null,
  }, overrides)
}

function setup(options = {}) {
  const talk = options.talk || fakeSession()
  const http = stubFetch(options.responses ? options.responses.slice() : [])
  const window = options.window || new EventTarget()
  const bearerCalls = []
  const warnings = []
  const adapterOptions = {
    mode: options.mode === undefined ? 'client' : options.mode,
    role: options.role,
    getSession: options.getSession === undefined ? () => talk.session : options.getSession,
    getBearer: options.getBearer || (async (opts) => {
      bearerCalls.push(opts)
      return 'bearer-' + bearerCalls.length
    }),
  }
  if (options.getSession === null) delete adapterOptions.getSession
  const adapter = create(adapterOptions, {
    window,
    fetch: http.fetch,
    CustomEvent,
    now: () => NOW,
    randomId: () => 'uuid-0001',
    hostname: options.hostname === undefined ? STAGING : options.hostname,
    console: { warn: (...args) => warnings.push(args.join(' ')) },
  })
  return { adapter, talk, http, window, bearerCalls, warnings }
}

function listen(target, name, prevent) {
  const events = []
  target.addEventListener(name, (event) => {
    events.push(event)
    if (prevent) event.preventDefault()
  })
  return events
}

/* ------------------------------ the card ------------------------------ */

test('parseCard reads a well-formed card and returns callTypes as an array', () => {
  assert.deepEqual(parseCard(OPEN_CUSTOM), {
    type: 'call_request',
    requestId: 'req_123',
    status: 'open',
    startUtc: START,
    closesUtc: CLOSES,
    starterTz: 'Asia/Manila',
    brandTz: 'America/New_York',
    callTypes: ['free', 'paid'],
    callType: '',
  })
  assert.equal(parseCard({ ...OPEN_CUSTOM, status: 'booked', callType: 'paid' }).callType, 'paid')
})

test('parseCard rejects anything that is not a call_request card', () => {
  const bad = [
    null,
    'call_request',
    {},
    { ...OPEN_CUSTOM, type: 'call-request' },
    // The staging test wrote `kind`; the contract uses `type`.
    { ...OPEN_CUSTOM, type: undefined, kind: 'call_request' },
    { ...OPEN_CUSTOM, requestId: 'has space' },
    { ...OPEN_CUSTOM, status: 'pending' },
    { ...OPEN_CUSTOM, startUtc: '2026-12-18T09:00' },
    { ...OPEN_CUSTOM, closesUtc: 'tomorrow' },
    { ...OPEN_CUSTOM, starterTz: 'Mars/Olympus' },
    { ...OPEN_CUSTOM, brandTz: '' },
    { ...OPEN_CUSTOM, callTypes: '' },
    { ...OPEN_CUSTOM, callTypes: 'free,vip' },
    { ...OPEN_CUSTOM, callTypes: 'free,free' },
  ]
  for (const custom of bad) assert.equal(parseCard(custom), null, JSON.stringify(custom))
})

test('toCustomData writes string values only, in the contract fields', () => {
  const custom = toCustomData(parseCard(OPEN_CUSTOM))
  assert.deepEqual(custom, OPEN_CUSTOM)
  for (const value of Object.values(custom)) assert.equal(typeof value, 'string')
  assert.deepEqual(Object.keys(custom), api.CARD_FIELDS.filter((key) => key !== 'callType'))
  const booked = toCustomData({ ...parseCard(OPEN_CUSTOM), status: 'booked', callType: 'free' })
  assert.equal(booked.callType, 'free')
})

test('cardText shows the Brand time first, the Starter time when it differs, and no button markup', () => {
  const card = parseCard(OPEN_CUSTOM)
  assert.equal(cardText(card), 'Call request\nFri, 18 Dec · 4:00 AM (New York)\nFri, 18 Dec · 5:00 PM (Manila)')
  assert.equal(cardText({ ...card, starterTz: 'America/New_York' }), 'Call request\nFri, 18 Dec · 4:00 AM (New York)')
  assert.doesNotMatch(cardText(card), /actionbutton|<|>/)
})

test('fromMessageAction maps a TalkJS custom message action event', () => {
  const event = { action: 'book-call', conversation: { id: CONVERSATION }, message: { id: 'msg_card1', conversationId: 'other', custom: OPEN_CUSTOM } }
  assert.deepEqual(fromMessageAction(event), { conversationId: CONVERSATION, messageId: 'msg_card1', custom: OPEN_CUSTOM })
  assert.deepEqual(fromMessageAction({ message: { id: 'm', conversationId: 'c2' } }), { conversationId: 'c2', messageId: 'm', custom: null })
  assert.deepEqual(fromMessageAction(null), { conversationId: '', messageId: '', custom: null })
})

/* ------------------------------ config ------------------------------ */

test('the mode is one value in the source, client until JP connects the backend', () => {
  const source = fs.readFileSync(path.join(__dirname, 'call-request-adapter.js'), 'utf8')
  const assignments = source.match(/const CALL_REQUEST_MODE = '[a-z]+'/g)
  assert.deepEqual(assignments, ["const CALL_REQUEST_MODE = 'client'"])
  assert.equal(api.CALL_REQUEST_MODE, 'client')
  assert.equal(create({}, { window: null, hostname: STAGING }).mode, 'client')
})

test('create refuses an unknown mode, role or a non-https apiBase', () => {
  assert.throws(() => create({ mode: 'live' }), TypeError)
  assert.throws(() => create({ role: 'admin' }), TypeError)
  assert.throws(() => create({ apiBase: 'http://example.com' }), TypeError)
})

test('switching only the mode moves the same send from TalkJS to the send endpoint', async () => {
  const client = setup({ mode: 'client' })
  const server = setup({ mode: 'server', responses: [{ status: 200, body: { request: serverRequest() } }] })
  const fromClient = await client.adapter.send(SEND_INPUT)
  const fromServer = await server.adapter.send(SEND_INPUT)
  assert.equal(fromClient.ok, true)
  assert.equal(fromServer.ok, true)
  assert.equal(fromClient.mode, 'client')
  assert.equal(fromServer.mode, 'server')
  assert.equal(client.talk.calls.sends.length, 1)
  assert.equal(client.http.calls.length, 0)
  assert.equal(server.talk.calls.sends.length, 0)
  assert.equal(server.http.calls.length, 1)
})

/* ---------------------------- client mode ---------------------------- */

test('client mode posts the card as the Starter with call_request custom data and status open only', async () => {
  const { adapter, talk, http } = setup({ role: 'starter' })
  const result = await adapter.send(SEND_INPUT)
  assert.equal(talk.calls.sends.length, 1)
  const { id, params } = talk.calls.sends[0]
  assert.equal(id, CONVERSATION)
  assert.deepEqual(params.custom, {
    type: 'call_request',
    requestId: 'uuid-0001',
    status: 'open',
    startUtc: START,
    closesUtc: CLOSES,
    starterTz: 'Asia/Manila',
    brandTz: 'America/New_York',
    callTypes: 'free,paid',
  })
  for (const value of Object.values(params.custom)) assert.equal(typeof value, 'string')
  assert.equal(params.text, cardText(parseCard(params.custom)))
  assert.equal(http.calls.length, 0)
  assert.deepEqual(result, {
    ok: true,
    mode: 'client',
    request: { ...parseCard(params.custom), conversationId: CONVERSATION, messageId: 'msg_card1' },
  })
})

test('client mode falls back to ConversationBuilder.sendMessage on an older SDK', async () => {
  const talk = fakeSession({ legacy: true })
  const { adapter } = setup({ talk })
  const result = await adapter.send(SEND_INPUT)
  assert.equal(result.ok, true)
  assert.equal(result.request.messageId, '')
  assert.equal(talk.calls.legacy.length, 1)
  assert.equal(talk.calls.legacy[0].id, CONVERSATION)
  assert.equal(talk.calls.legacy[0].options.custom.type, 'call_request')
  assert.equal(talk.calls.legacy[0].options.custom.status, 'open')
})

test('client mode is refused off the staging site and localhost, even with STARTERS_DEBUG', async () => {
  for (const hostname of ['www.thestarters.com', 'thestarters.com', 'notthe-starters-3-0.webflow.io', 'other.webflow.io', '']) {
    const win = new EventTarget()
    win.STARTERS_DEBUG = true
    const { adapter, talk } = setup({ hostname, window: win })
    const result = await adapter.send(SEND_INPUT)
    assert.equal(result.reason, 'client_mode_not_allowed', hostname)
    assert.equal(talk.calls.sends.length, 0)
  }
  for (const hostname of [STAGING, 'localhost', '127.0.0.1', 'THE-STARTERS-3-0.WEBFLOW.IO']) {
    assert.equal(api.clientModeAllowed(hostname), true, hostname)
  }
})

test('client mode answers too_soon when booking would already be closed', async () => {
  const { adapter, talk } = setup()
  const inside = new Date(NOW + 119 * 60 * 1000).toISOString()
  const past = new Date(NOW - 1000).toISOString()
  assert.equal((await adapter.send({ ...SEND_INPUT, startUtc: inside })).reason, 'too_soon')
  assert.equal((await adapter.send({ ...SEND_INPUT, startUtc: past })).reason, 'too_soon')
  assert.equal(talk.calls.sends.length, 0)
  const justOutside = new Date(NOW + 121 * 60 * 1000).toISOString()
  assert.equal((await adapter.send({ ...SEND_INPUT, startUtc: justOutside })).ok, true)
})

test('client mode writes nothing for change and cancel', async () => {
  const { adapter, talk, http } = setup()
  const changed = await adapter.change({ ...SEND_INPUT, requestId: 'req_123' })
  const cancelled = await adapter.cancel({ conversationId: CONVERSATION, requestId: 'req_123' })
  for (const result of [changed, cancelled]) {
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'backend_not_connected')
    assert.equal(result.message, REASONS.backend_not_connected)
  }
  assert.equal(talk.calls.sends.length, 0)
  assert.equal(http.calls.length, 0)
})

test('client mode reports no_session and a TalkJS refusal without throwing', async () => {
  const none = setup({ getSession: () => null })
  assert.equal((await none.adapter.send(SEND_INPUT)).reason, 'no_session')
  const throwing = setup({ getSession: () => { throw new Error('not ready') } })
  assert.equal((await throwing.adapter.send(SEND_INPUT)).reason, 'no_session')
  const refused = setup({ talk: fakeSession({ sendError: new Error('403') }) })
  assert.equal((await refused.adapter.send(SEND_INPUT)).reason, 'unavailable')
})

test('the default session is the page’s active /messages session, never a new one', async () => {
  const opened = []
  const talk = fakeSession()
  const win = new EventTarget()
  let snapshot = { appId: 'tTest', environment: 'test', clientOwners: ['messages-v3'] }
  Object.assign(win, {
    Talk: {},
    $memberstackDom: { getCurrentMember: async () => ({ data: { id: 'mem_sb_starter1' } }) },
    StartersTalkJsSessionOwner: {
      debugSnapshot: () => snapshot,
      openSession: async (options) => {
        opened.push(options)
        return talk.session
      },
    },
  })
  const { adapter } = setup({ window: win, getSession: null, talk })
  assert.equal((await adapter.send(SEND_INPUT)).ok, true)
  assert.equal(opened.length, 1)
  assert.equal(opened[0].clientOwner, 'messages-v3')
  assert.equal(opened[0].member.id, 'mem_sb_starter1')
  assert.equal(opened[0].me.id, 'mem_sb_starter1')

  snapshot = null
  assert.equal((await adapter.send(SEND_INPUT)).reason, 'no_session')
  snapshot = { clientOwners: ['messages-profile-v3'] }
  assert.equal((await adapter.send(SEND_INPUT)).reason, 'no_session')
  assert.equal(opened.length, 1)
})

/* ---------------------------- server mode ---------------------------- */

test('e2e 2: server mode send calls the contract send endpoint with the documented body', async () => {
  const { adapter, http, talk, bearerCalls } = setup({
    mode: 'server',
    role: 'starter',
    responses: [{ status: 200, body: { request: serverRequest() } }],
  })
  const result = await adapter.send(SEND_INPUT)
  assert.equal(http.calls.length, 1)
  const [call] = http.calls
  assert.equal(call.url, BASE + '/talkjs/call-request/send/v3')
  assert.equal(call.init.method, 'POST')
  assert.equal(call.init.headers.Authorization, 'Bearer bearer-1')
  assert.equal(call.init.headers['Content-Type'], 'application/json')
  assert.deepEqual(call.body, {
    conversation_id: CONVERSATION,
    start_utc: START,
    starter_tz: 'Asia/Manila',
    brand_tz: 'America/New_York',
    call_types: ['free', 'paid'],
  })
  assert.deepEqual(bearerCalls, [{ forceRefresh: false }])
  assert.equal(talk.calls.sends.length, 0)
  assert.deepEqual(result, {
    ok: true,
    mode: 'server',
    request: { ...parseCard(OPEN_CUSTOM), conversationId: CONVERSATION, messageId: 'msg_card1' },
  })
})

test('server mode change, cancel and decline use their endpoints and bodies', async () => {
  const { adapter, http } = setup({
    mode: 'server',
    responses: [
      { status: 200, body: { request: serverRequest({ request_id: 'req_456' }) } },
      { status: 200, body: { request: serverRequest({ status: 'cancelled' }) } },
      { status: 200, body: { request: serverRequest({ status: 'declined' }) } },
    ],
  })
  const changed = await adapter.change({ ...SEND_INPUT, requestId: 'req_123' })
  const cancelled = await adapter.cancel({ conversationId: CONVERSATION, requestId: 'req_123' })
  const declined = await adapter.decline(CLICK)
  assert.deepEqual(http.calls.map((call) => call.url), [
    BASE + ENDPOINTS.change,
    BASE + ENDPOINTS.cancel,
    BASE + ENDPOINTS.decline,
  ])
  assert.deepEqual(http.calls[0].body, {
    request_id: 'req_123',
    conversation_id: CONVERSATION,
    start_utc: START,
    starter_tz: 'Asia/Manila',
    brand_tz: 'America/New_York',
    call_types: ['free', 'paid'],
  })
  assert.deepEqual(http.calls[1].body, { request_id: 'req_123', conversation_id: CONVERSATION })
  assert.deepEqual(http.calls[2].body, { request_id: 'req_123', conversation_id: CONVERSATION })
  assert.equal(changed.request.requestId, 'req_456')
  assert.equal(cancelled.request.status, 'cancelled')
  assert.equal(declined.request.status, 'declined')
  assert.equal(declined.handled, false)
})

test('server mode retries one 401 with a fresh bearer, then answers auth', async () => {
  const retried = setup({
    mode: 'server',
    responses: [{ status: 401, body: {} }, { status: 200, body: { request: serverRequest() } }],
  })
  assert.equal((await retried.adapter.send(SEND_INPUT)).ok, true)
  assert.deepEqual(retried.bearerCalls, [{ forceRefresh: false }, { forceRefresh: true }])
  assert.equal(retried.http.calls[1].init.headers.Authorization, 'Bearer bearer-2')

  const expired = setup({ mode: 'server', responses: [{ status: 401 }, { status: 401 }] })
  assert.equal((await expired.adapter.send(SEND_INPUT)).reason, 'auth')
  assert.equal(expired.http.calls.length, 2)

  const noBearer = setup({ mode: 'server', getBearer: async () => '' })
  assert.equal((await noBearer.adapter.send(SEND_INPUT)).reason, 'auth')
  assert.equal(noBearer.http.calls.length, 0)
})

test('server mode reads the error reasons the UI shows', async () => {
  const cases = [
    [{ status: 409, body: { reason: 'calendar_clash' } }, 'calendar_clash'],
    [{ status: 422, body: { reason: 'too_soon' } }, 'too_soon'],
    [{ status: 409, body: { reason: 'not_open' } }, 'not_open'],
    [{ status: 409, body: { reason: 'calendar_not_connected' } }, 'calendar_not_connected'],
    [{ status: 409, body: { reason: 'no_call_types' } }, 'no_call_types'],
    // A Xano precondition whose message is the reason.
    [{ status: 400, body: { code: 'ERROR_CODE_INPUT_ERROR', message: 'too_soon' } }, 'too_soon'],
    [{ status: 400, body: { payload: { reason: 'calendar_clash' } } }, 'calendar_clash'],
    // No known reason: the status decides.
    [{ status: 409, body: { reason: 'something_new' } }, 'not_open'],
    [{ status: 403 }, 'not_allowed'],
    [{ status: 404, body: {} }, 'not_found'],
    [{ status: 400, body: { message: 'Missing param' } }, 'invalid'],
    [{ status: 502 }, 'unavailable'],
    [{ status: 429 }, 'unavailable'],
    [new TypeError('Failed to fetch'), 'unavailable'],
    // A 200 without a valid request is not success.
    [{ status: 200, body: {} }, 'unavailable'],
    [{ status: 200, body: { request: serverRequest({ status: 'pending' }) } }, 'unavailable'],
  ]
  for (const [response, reason] of cases) {
    const { adapter } = setup({ mode: 'server', responses: [response] })
    const result = await adapter.send(SEND_INPUT)
    assert.equal(result.ok, false, JSON.stringify(response))
    assert.equal(result.reason, reason, JSON.stringify(response))
    assert.equal(result.message, REASONS[reason])
  }
})

test('server mode aborts a request that takes longer than 15 seconds', async () => {
  const timers = []
  let aborted = false
  const adapter = create({ mode: 'server', getBearer: async () => 'token' }, {
    window: null,
    hostname: STAGING,
    AbortController,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: () => {},
    now: () => NOW,
    fetch: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        aborted = true
        reject(new Error('aborted'))
      })
    }),
    console: { warn() {} },
  })
  const pending = adapter.send(SEND_INPUT)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(timers[0].ms, 15000)
  timers[0].fn()
  assert.equal((await pending).reason, 'unavailable')
  assert.equal(aborted, true)
})

/* ------------------------- book and decline ------------------------- */

for (const mode of ['client', 'server']) {
  test(`e2e 3 (${mode} mode): Book this call fires the book event with the requestId and start time`, async () => {
    const { adapter, window, http, talk } = setup({ mode, role: 'brand' })
    const events = listen(window, EVENTS.book, false)
    const result = await adapter.book(CLICK)
    assert.equal(events.length, 1)
    const [event] = events
    assert.equal(event.type, 'starters:call-request-book')
    assert.equal(event.cancelable, true)
    assert.deepEqual({ ...event.detail, callTypes: [...event.detail.callTypes] }, {
      requestId: 'req_123',
      conversationId: CONVERSATION,
      messageId: 'msg_card1',
      startUtc: START,
      closesUtc: CLOSES,
      starterTz: 'Asia/Manila',
      brandTz: 'America/New_York',
      callTypes: ['free', 'paid'],
      mode,
    })
    assert.ok(Object.isFrozen(event.detail))
    assert.ok(Object.isFrozen(event.detail.callTypes))
    assert.equal(result.ok, true)
    assert.equal(result.handled, false)
    assert.equal(result.request.requestId, 'req_123')
    // Booking is JP's flow: the adapter calls nothing.
    assert.equal(http.calls.length, 0)
    assert.equal(talk.calls.sends.length, 0)
  })
}

test('a book listener that calls preventDefault takes the booking over', async () => {
  const { adapter, window } = setup({ mode: 'server' })
  listen(window, EVENTS.book, true)
  const result = await adapter.book(CLICK)
  assert.equal(result.handled, true)
})

test('book and decline on a card that is not open answer not_open and raise no event', async () => {
  const { adapter, window, http } = setup({ mode: 'server' })
  const books = listen(window, EVENTS.book, false)
  const declines = listen(window, EVENTS.decline, false)
  const closedCards = [
    { ...OPEN_CUSTOM, status: 'expired' },
    { ...OPEN_CUSTOM, status: 'replaced' },
    { ...OPEN_CUSTOM, status: 'booked', callType: 'free' },
    // Still marked open, but booking closed before now.
    { ...OPEN_CUSTOM, closesUtc: new Date(NOW - 1000).toISOString() },
  ]
  for (const custom of closedCards) {
    for (const action of ['book', 'decline']) {
      const result = await adapter[action]({ ...CLICK, custom })
      assert.equal(result.reason, 'not_open', action + ' ' + custom.status)
      assert.equal(result.message, REASONS.not_open)
      assert.equal(result.request.requestId, 'req_123')
    }
  }
  assert.equal(books.length, 0)
  assert.equal(declines.length, 0)
  assert.equal(http.calls.length, 0)
})

test('decline raises its event; a listener can take it over, else the mode decides', async () => {
  const client = setup({ mode: 'client' })
  const clientEvents = listen(client.window, EVENTS.decline, false)
  const fromClient = await client.adapter.decline(CLICK)
  assert.equal(clientEvents.length, 1)
  assert.equal(clientEvents[0].detail.requestId, 'req_123')
  assert.equal(fromClient.reason, 'backend_not_connected')
  assert.equal(fromClient.handled, false)
  assert.equal(client.talk.calls.sends.length, 0)

  const taken = setup({ mode: 'server' })
  listen(taken.window, EVENTS.decline, true)
  const fromListener = await taken.adapter.decline(CLICK)
  assert.equal(fromListener.ok, true)
  assert.equal(fromListener.handled, true)
  assert.equal(taken.http.calls.length, 0)

  const server = setup({ mode: 'server', responses: [{ status: 409, body: { reason: 'not_open' } }] })
  const serverEvents = listen(server.window, EVENTS.decline, false)
  const fromServer = await server.adapter.decline(CLICK)
  assert.equal(serverEvents.length, 1)
  assert.equal(server.http.calls[0].url, BASE + ENDPOINTS.decline)
  assert.equal(fromServer.reason, 'not_open')
  assert.equal(fromServer.handled, false)
})

/* --------------------------- roles and input --------------------------- */

test('role refuses the other role’s actions before any event or request', async () => {
  const brand = setup({ mode: 'server', role: 'brand' })
  for (const result of [
    await brand.adapter.send(SEND_INPUT),
    await brand.adapter.change({ ...SEND_INPUT, requestId: 'req_123' }),
    await brand.adapter.cancel({ conversationId: CONVERSATION, requestId: 'req_123' }),
  ]) assert.equal(result.reason, 'not_allowed')
  assert.equal(brand.http.calls.length, 0)

  const starter = setup({ mode: 'server', role: 'starter' })
  const books = listen(starter.window, EVENTS.book, false)
  const declines = listen(starter.window, EVENTS.decline, false)
  assert.equal((await starter.adapter.book(CLICK)).reason, 'not_allowed')
  assert.equal((await starter.adapter.decline(CLICK)).reason, 'not_allowed')
  assert.equal(books.length, 0)
  assert.equal(declines.length, 0)
  assert.equal(starter.http.calls.length, 0)
})

test('input validation names the bad field and sends nothing', async () => {
  const cases = [
    [{ ...SEND_INPUT, conversationId: '' }, 'conversationId'],
    [{ ...SEND_INPUT, conversationId: 'bad id with spaces' }, 'conversationId'],
    [{ ...SEND_INPUT, startUtc: '2026-12-18T09:00' }, 'startUtc'],
    [{ ...SEND_INPUT, startUtc: 'Friday 5pm' }, 'startUtc'],
    [{ ...SEND_INPUT, starterTz: 'EST5EDT; drop' }, 'starterTz'],
    [{ ...SEND_INPUT, brandTz: undefined }, 'brandTz'],
    [{ ...SEND_INPUT, callTypes: [] }, 'callTypes'],
    [{ ...SEND_INPUT, callTypes: ['free', 'vip'] }, 'callTypes'],
    [{ ...SEND_INPUT, callTypes: 'free,free' }, 'callTypes'],
  ]
  for (const mode of ['client', 'server']) {
    const { adapter, http, talk } = setup({ mode })
    for (const [input, field] of cases) {
      const result = await adapter.send(input)
      assert.equal(result.reason, 'invalid', mode + ' ' + field)
      assert.equal(result.field, field, mode + ' ' + field)
    }
    assert.equal((await adapter.send(undefined)).field, 'conversationId')
    assert.equal((await adapter.change({ ...SEND_INPUT, requestId: 'no spaces allowed' })).field, 'requestId')
    assert.equal((await adapter.cancel({ conversationId: CONVERSATION })).field, 'requestId')
    assert.equal((await adapter.book({ ...CLICK, custom: { kind: 'call_request' } })).field, 'custom')
    assert.equal((await adapter.book({ ...CLICK, messageId: 'bad id' })).field, 'messageId')
    assert.equal((await adapter.decline({ custom: OPEN_CUSTOM })).field, 'conversationId')
    assert.equal(http.calls.length, 0)
    assert.equal(talk.calls.sends.length, 0)
  }
})

test('server mode leaves the notice rule to JP and only refuses a start time already past', async () => {
  const soon = new Date(NOW + 30 * 60 * 1000).toISOString()
  const { adapter, http } = setup({
    mode: 'server',
    responses: [{ status: 200, body: { request: serverRequest({ start_utc: soon, closes_utc: soon }) } }],
  })
  assert.equal((await adapter.send({ ...SEND_INPUT, startUtc: soon })).ok, true)
  assert.equal(http.calls[0].body.start_utc, soon)
  assert.equal((await adapter.send({ ...SEND_INPUT, startUtc: new Date(NOW).toISOString() })).reason, 'too_soon')
  assert.equal(http.calls.length, 1)
})

test('a Date start time and comma-separated call types are accepted', async () => {
  const { adapter, http } = setup({ mode: 'server', responses: [{ status: 200, body: { request: serverRequest() } }] })
  await adapter.send({ ...SEND_INPUT, startUtc: new Date(START), callTypes: 'paid,free' })
  assert.equal(http.calls[0].body.start_utc, START)
  assert.deepEqual(http.calls[0].body.call_types, ['free', 'paid'])
})

/* ------------------------------ reading ------------------------------ */

test('listCards returns the call request cards newest first and unsubscribes', async () => {
  const snapshot = [
    { id: 'msg_3', sender: { id: 'mem_sb_starter1' }, custom: { ...OPEN_CUSTOM, requestId: 'req_new' } },
    { id: 'msg_2', sender: { id: 'mem_sb_brand1' }, custom: {} },
    { id: 'msg_1', sender: { id: 'mem_sb_starter1' }, custom: { kind: 'call_request', requestId: 'old' } },
    { id: 'msg_0', sender: null, custom: { ...OPEN_CUSTOM, status: 'replaced' } },
  ]
  for (const syncSnapshot of [false, true]) {
    const talk = fakeSession({ snapshot, syncSnapshot })
    const { adapter } = setup({ talk, hostname: 'www.thestarters.com' })
    const result = await adapter.listCards({ conversationId: CONVERSATION })
    assert.equal(result.ok, true)
    assert.deepEqual(result.cards.map((card) => [card.messageId, card.requestId, card.status, card.senderId]), [
      ['msg_3', 'req_new', 'open', 'mem_sb_starter1'],
      ['msg_0', 'req_123', 'replaced', ''],
    ])
    assert.equal(talk.calls.unsubscribed, 1)
  }
})

test('listCards answers not_allowed outside the conversation and unavailable on a stall', async () => {
  const outside = setup({ talk: fakeSession({ snapshot: null }) })
  assert.equal((await outside.adapter.listCards({ conversationId: CONVERSATION })).reason, 'not_allowed')

  const timers = []
  const talk = fakeSession({ neverDeliver: true })
  const adapter = create({ getSession: () => talk.session }, {
    window: null,
    hostname: STAGING,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: () => {},
    console: { warn() {} },
  })
  const pending = adapter.listCards({ conversationId: CONVERSATION })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(timers[0].ms, 8000)
  timers[0].fn()
  assert.equal((await pending).reason, 'unavailable')
  assert.equal(talk.calls.unsubscribed, 1)
})

/* ---------------------------- diagnostics ---------------------------- */

test('diagnostics are staging-only and name a reason code, never ids, tokens or times', async () => {
  const staging = setup({ mode: 'server', responses: [{ status: 409, body: { reason: 'calendar_clash' } }] })
  await staging.adapter.send(SEND_INPUT)
  assert.deepEqual(staging.warnings, ['[call-request-adapter] send-calendar_clash'])
  for (const warning of staging.warnings) {
    for (const secret of [CONVERSATION, 'req_123', 'bearer-1', START, 'Asia/Manila']) {
      assert.equal(warning.includes(secret), false)
    }
  }

  const production = setup({ mode: 'server', hostname: 'www.thestarters.com', responses: [new Error('offline')] })
  await production.adapter.send(SEND_INPUT)
  assert.deepEqual(production.warnings, [])

  const debug = new EventTarget()
  debug.STARTERS_DEBUG = true
  const opted = setup({ mode: 'server', hostname: 'www.thestarters.com', window: debug, responses: [new Error('offline')] })
  await opted.adapter.send(SEND_INPUT)
  assert.deepEqual(opted.warnings, ['[call-request-adapter] send-network'])
})

/* ---------------------------- browser load ---------------------------- */

test('as a browser script it sets window.StartersCallRequestAdapter once', () => {
  const vm = require('node:vm')
  const source = fs.readFileSync(path.join(__dirname, 'call-request-adapter.js'), 'utf8')
  const window = { location: { hostname: STAGING } }
  window.window = window
  const context = vm.createContext(window)
  vm.runInContext(source, context)
  const loaded = window.StartersCallRequestAdapter
  assert.equal(typeof loaded.create, 'function')
  assert.equal(loaded.CALL_REQUEST_MODE, 'client')
  vm.runInContext(source, context)
  assert.equal(window.StartersCallRequestAdapter, loaded)
})

/* ------------------------------ contract ------------------------------ */

test('the contract names every endpoint, event, reason, status and card field the adapter uses', () => {
  const contract = fs.readFileSync(
    path.join(__dirname, '..', 'docs', 'wiring', 'MESSAGES-CALL-REQUEST-CONTRACT.md'),
    'utf8',
  )
  const names = [
    ...Object.values(ENDPOINTS).map((endpoint) => endpoint.slice(1)),
    'talkjs/call-request/booked/v3',
    'talkjs/call-request/expire/v3',
    ...Object.values(EVENTS),
    ...Object.keys(REASONS),
    ...Object.values(REASONS),
    ...api.STATUSES,
    ...api.CARD_FIELDS,
    api.XANO_API_BASE,
    'CALL_REQUEST_MODE',
  ]
  for (const name of names) assert.ok(contract.includes(name), `the contract does not mention ${name}`)
  for (const field of api.CARD_FIELDS) assert.ok(contract.includes('| `' + field + '` |'), `no table row for ${field}`)
})
