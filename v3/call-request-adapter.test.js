const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const api = require('./call-request-adapter')

const { create, parseCard, toCustomData, cardText, fromMessageAction, EVENTS, ENDPOINTS, REASONS } = api

const NOW = Date.parse('2026-12-15T12:00:00.000Z')
const START = '2026-12-18T09:00:00.000Z'
const CLOSES = '2026-12-17T09:00:00.000Z'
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
  if (options.getBearer === null) delete adapterOptions.getBearer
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
    bookingState: '',
    previousStartUtc: '',
    joinUrl: '',
    cancelledBy: '',
  })
  assert.equal(parseCard({ ...OPEN_CUSTOM, status: 'booked', callType: 'paid' }).callType, 'paid')
})

test('parseCard reads what comes after a booking, and drops a value it cannot trust without losing the card', () => {
  const booked = { ...OPEN_CUSTOM, status: 'booked', callType: 'free' }
  for (const bookingState of ['pending', 'confirmed', 'completed']) assert.equal(parseCard({ ...booked, bookingState }).bookingState, bookingState)
  assert.equal(parseCard({ ...booked, previousStartUtc: '2026-12-17T09:00:00Z' }).previousStartUtc, '2026-12-17T09:00:00.000Z')
  for (const cancelledBy of ['starter', 'brand', 'expired']) {
    const card = parseCard({ ...booked, status: 'call_cancelled', cancelledBy })
    assert.deepEqual([card.status, card.cancelledBy], ['call_cancelled', cancelledBy])
  }
  assert.equal(parseCard({ ...OPEN_CUSTOM, status: 'slot_taken' }).status, 'slot_taken')
  const odd = parseCard({ ...booked, bookingState: 'maybe', previousStartUtc: 'yesterday', cancelledBy: 'someone' })
  assert.deepEqual([odd.status, odd.bookingState, odd.previousStartUtc, odd.cancelledBy], ['booked', '', '', ''])
})

test('a join link is any https address, on any call service, and nothing else', () => {
  const joinUrl = (value) => parseCard({ ...OPEN_CUSTOM, status: 'booked', joinUrl: value }).joinUrl
  for (const value of [
    'https://meet.google.com/abc-defg-hij', 'https://us02web.zoom.us/j/123456789?pwd=abc', 'https://rooms.example:8443/abc',
  ]) assert.equal(joinUrl(value), value)
  for (const value of [
    undefined, '', 'meet.google.com/abc', 'http://meet.google.com/abc', 'javascript:alert(1)', 'data:text/html,x',
    // A name before the @ makes another host look like the call service.
    'https://meet.google.com@evil.example/abc', 'https://user:pw@meet.google.com/abc',
  ]) assert.equal(joinUrl(value), '', String(value))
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
  const afterBooking = ['callType', 'bookingState', 'previousStartUtc', 'joinUrl', 'cancelledBy']
  assert.deepEqual(Object.keys(custom), api.CARD_FIELDS.filter((key) => !afterBooking.includes(key)))
  // A card with everything set goes out and comes back the same.
  const full = {
    ...OPEN_CUSTOM, status: 'booked', callType: 'free', bookingState: 'confirmed', previousStartUtc: '2026-12-17T09:00:00.000Z',
    joinUrl: 'https://meet.google.com/abc-defg-hij', cancelledBy: 'brand',
  }
  assert.deepEqual(toCustomData(parseCard(full)), full)
  assert.deepEqual(Object.keys(toCustomData(parseCard(full))), [...api.CARD_FIELDS])
})

test('cardText shows the Brand time first, the Starter time when it differs, and no button markup', () => {
  const card = parseCard(OPEN_CUSTOM)
  assert.equal(cardText(card), 'Call request\nFri, 18 Dec · 4:00 AM (New York)\nFri, 18 Dec · 5:00 PM (Manila)')
  assert.equal(cardText({ ...card, starterTz: 'America/New_York' }), 'Call request\nFri, 18 Dec · 4:00 AM (New York)')
  assert.doesNotMatch(cardText(card), /actionbutton|<|>/)
})

test('fromMessageAction maps a TalkJS custom message action event', () => {
  const event = { action: 'book-call', conversation: { id: CONVERSATION }, message: { id: 'msg_card1', conversationId: CONVERSATION, conversation: { id: CONVERSATION }, custom: OPEN_CUSTOM } }
  assert.deepEqual(fromMessageAction(event), { conversationId: CONVERSATION, messageId: 'msg_card1', custom: OPEN_CUSTOM })
  assert.deepEqual(fromMessageAction({ message: { id: 'm', conversationId: 'c2' } }), { conversationId: 'c2', messageId: 'm', custom: null })
  // As TalkJS's UI raises it: the conversation sits on the message.
  assert.deepEqual(
    fromMessageAction({ action: 'starters-call-request-book', params: {}, message: { id: 'msg_card1', conversation: { id: CONVERSATION }, custom: OPEN_CUSTOM } }),
    { conversationId: CONVERSATION, messageId: 'msg_card1', custom: OPEN_CUSTOM },
  )
  assert.deepEqual(fromMessageAction(null), { conversationId: '', messageId: '', custom: null })
})

test('a click whose event names two different conversations is refused, with no event', async () => {
  const mismatched = [
    { conversation: { id: CONVERSATION }, message: { id: 'msg_card1', conversationId: 'dm_other', custom: OPEN_CUSTOM } },
    { conversation: { id: 'dm_other' }, message: { id: 'msg_card1', conversation: { id: CONVERSATION }, custom: OPEN_CUSTOM } },
    { message: { id: 'msg_card1', conversationId: CONVERSATION, conversation: { id: 'dm_other' }, custom: OPEN_CUSTOM } },
  ]
  for (const mode of ['client', 'server']) {
    const { adapter, window, http } = setup({ mode, role: 'brand' })
    const books = listen(window, EVENTS.book, false)
    const declines = listen(window, EVENTS.decline, false)
    for (const event of mismatched) {
      const input = fromMessageAction({ action: 'starters-call-request-book', params: {}, ...event })
      assert.equal(input.conversationId, '')
      for (const action of ['book', 'decline']) {
        const result = await adapter[action](input)
        assert.equal(result.reason, 'invalid', mode + ' ' + action)
        assert.equal(result.field, 'conversationId', mode + ' ' + action)
      }
    }
    assert.equal(books.length, 0)
    assert.equal(declines.length, 0)
    assert.equal(http.calls.length, 0)
  }
})

/* ------------------------------ config ------------------------------ */

test('the mode is one value in the source: JP\'s backend', () => {
  const source = fs.readFileSync(path.join(__dirname, 'call-request-adapter.js'), 'utf8')
  const assignments = source.match(/const CALL_REQUEST_MODE = '[a-z]+'/g)
  assert.deepEqual(assignments, ["const CALL_REQUEST_MODE = 'server'"])
  assert.equal(api.CALL_REQUEST_MODE, 'server')
  assert.equal(create({}, { window: null, hostname: STAGING }).mode, 'server')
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
  const refused = [
    'www.thestarters.com',
    'thestarters.com',
    'notthe-starters-3-0.webflow.io',
    'other.webflow.io',
    'the-starters-3-0.webflow.io.example.com',
    'localhost.example.com',
    '127.0.0.1.example.com',
    '',
  ]
  for (const hostname of refused) {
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

test('client mode answers too_soon when booking would already be closed: under 24 hours\' notice', async () => {
  const { adapter, talk } = setup()
  assert.equal(api.CLIENT_CLOSE_HOURS, 24)
  const day = 24 * 60 * 60 * 1000
  const inside = new Date(NOW + day - 60 * 1000).toISOString()
  const exactly = new Date(NOW + day).toISOString()
  const past = new Date(NOW - 1000).toISOString()
  assert.equal((await adapter.send({ ...SEND_INPUT, startUtc: inside })).reason, 'too_soon')
  assert.equal((await adapter.send({ ...SEND_INPUT, startUtc: exactly })).reason, 'too_soon')
  assert.equal((await adapter.send({ ...SEND_INPUT, startUtc: past })).reason, 'too_soon')
  assert.equal(talk.calls.sends.length, 0)
  const justOutside = new Date(NOW + day + 60 * 1000).toISOString()
  const sent = await adapter.send({ ...SEND_INPUT, startUtc: justOutside })
  assert.equal(sent.ok, true)
  assert.equal(sent.request.closesUtc, new Date(NOW + 60 * 1000).toISOString())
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

  // The page closes its session while the adapter waits for Memberstack:
  // openSession would open a new one, so it is not called.
  snapshot = { clientOwners: ['messages-v3'] }
  win.$memberstackDom.getCurrentMember = async () => {
    snapshot = null
    return { data: { id: 'mem_sb_starter1' } }
  }
  assert.equal((await adapter.send(SEND_INPUT)).reason, 'no_session')
  assert.equal(opened.length, 1)
  assert.equal(talk.calls.sends.length, 1)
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

test('server mode reuses the page helper\'s saved Xano token and refreshes it only after a 401', async () => {
  for (const shape of ['inline', 'options']) {
    const helper = tokenHelper(shape)
    const window = new EventTarget()
    window.getXanoAuthToken = helper.getXanoAuthToken
    const first = setup({
      mode: 'server',
      getBearer: null,
      window,
      responses: [{ status: 401, body: {} }, { status: 200, body: { request: serverRequest() } }],
    })
    assert.equal((await first.adapter.send(SEND_INPUT)).ok, true, shape)
    assert.equal(first.http.calls[0].init.headers.Authorization, 'Bearer xano-1', shape)
    assert.equal(first.http.calls[1].init.headers.Authorization, 'Bearer xano-2', shape)
    // A later call on the same page reuses the saved token: no new trade.
    const later = setup({ mode: 'server', getBearer: null, window, responses: [{ status: 200, body: { request: serverRequest() } }] })
    assert.equal((await later.adapter.send(SEND_INPUT)).ok, true, shape)
    assert.equal(later.http.calls[0].init.headers.Authorization, 'Bearer xano-2', shape)
    // Never { forceRefresh: false }: the inline helper would read that object as "refresh".
    assert.deepEqual(helper.args, [undefined, { forceRefresh: true }, undefined], shape)
    assert.equal(helper.trades, 2, shape)
  }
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

// The test's own timeout turns a regression (a body read outside the
// request timeout never settles) into a failure instead of a hang.
test('server mode also times out a response body that stalls after the headers', { timeout: 5000 }, async () => {
  const timers = []
  const cleared = []
  const adapter = create({ mode: 'server', getBearer: async () => 'token' }, {
    window: null,
    hostname: STAGING,
    AbortController,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: (id) => { cleared.push(id) },
    now: () => NOW,
    fetch: async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }),
    console: { warn() {} },
  })
  const pending = adapter.send(SEND_INPUT)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 15000)
  timers[0].fn()
  assert.equal((await pending).reason, 'unavailable')
  assert.deepEqual(cleared, [1])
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
  assert.equal(loaded.CALL_REQUEST_MODE, 'server')
  vm.runInContext(source, context)
  assert.equal(window.StartersCallRequestAdapter, loaded)
})

/* ------------------------------ contract ------------------------------ */

const CONTRACT = fs.readFileSync(
  path.join(__dirname, '..', 'docs', 'wiring', 'MESSAGES-CALL-REQUEST-CONTRACT.md'),
  'utf8',
)

// The text under a heading, up to the next heading of the same or a higher
// level; null when the heading is missing.
function sectionOf(markdown, heading) {
  const lines = markdown.split('\n')
  const start = lines.indexOf(heading)
  if (start === -1) return null
  const level = /^#+/.exec(heading)[0].length
  const end = lines.findIndex((line, index) => index > start && /^#+ /.test(line) && /^#+/.exec(line)[0].length <= level)
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n')
}

// Table rows (separator rows dropped) as trimmed cells.
function tableRows(text) {
  return String(text || '').split('\n')
    .filter((line) => /^\|.*\|$/.test(line) && !/^\|\s*-/.test(line))
    .map((line) => line.slice(1, -1).split('|').map((cell) => cell.trim()))
}

// Rows whose first cell is one backticked name (header rows have none).
function namedRows(text) {
  return tableRows(text)
    .map((cells) => ({ match: /^`([^`]+)`$/.exec(cells[0]), cells }))
    .filter((row) => row.match)
    .map((row) => ({ name: row.match[1], cells: row.cells }))
}

const sorted = (list) => [...list].sort()
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Everything that differs between a contract text and the adapter, in both
// directions. Empty when they agree.
function contractMismatches(markdown) {
  const problems = []
  const section = (heading) => {
    const text = sectionOf(markdown, heading)
    if (text === null) problems.push(`no "${heading}" heading`)
    return text || ''
  }

  const fields = namedRows(section('### Custom data fields')).map((row) => row.name)
  if (!same(fields, [...api.CARD_FIELDS])) problems.push('card fields: ' + fields.join(','))
  const statuses = namedRows(section('### Statuses')).map((row) => row.name)
  if (!same(statuses, [...api.STATUSES])) problems.push('statuses: ' + statuses.join(','))

  const reasons = section('## Error reasons')
  const split = reasons.indexOf('Reasons only the adapter returns:')
  if (split === -1) problems.push('no adapter-only reasons table')
  const serverRows = namedRows(reasons.slice(0, split === -1 ? undefined : split))
  const adapterRows = split === -1 ? [] : namedRows(reasons.slice(split))
  if (!same(sorted(serverRows.map((row) => row.name)), sorted(api.SERVER_REASONS))) problems.push('server reasons')
  if (!same(sorted([...serverRows, ...adapterRows].map((row) => row.name)), sorted(Object.keys(REASONS)))) problems.push('reasons')
  for (const row of [...serverRows, ...adapterRows]) {
    if (row.cells[row.cells.length - 1] !== REASONS[row.name]) problems.push('UI text for ' + row.name)
  }

  const paths = {}
  for (const cells of tableRows(section('### Who may call each endpoint'))) {
    const match = /^`((?:talkjs|member)\/[^`]+)`$/.exec(cells[1] || '')
    if (match) paths[cells[0]] = match[1]
  }
  const expected = Object.fromEntries(Object.entries(ENDPOINTS).map(([name, endpoint]) => [name, endpoint.slice(1)]))
  if (!same(sorted(Object.entries(paths).map(String)), sorted(Object.entries(expected).map(String)))) problems.push('endpoints')
  for (const name of Object.keys(expected)) {
    if (!markdown.split('\n').includes('### ' + name)) problems.push(`no "### ${name}" section`)
  }

  const events = markdown.split('\n')
    .map((line) => /^### `(starters:[a-z-]+)`$/.exec(line))
    .filter(Boolean)
    .map((match) => match[1])
  if (!same(sorted(events), sorted(Object.values(EVENTS)))) problems.push('events')

  for (const name of [api.XANO_API_BASE, 'CALL_REQUEST_MODE', api.CARD_TYPE]) {
    if (!markdown.includes(name)) problems.push('does not mention ' + name)
  }
  return problems
}

test('the contract and the adapter name the same card fields, statuses, reasons, endpoints and events', () => {
  assert.deepEqual(contractMismatches(CONTRACT), [])
})

test('the contract sync check fails on drift in either direction', () => {
  const drifts = [
    // A card field renamed in the contract.
    ['| `closesUtc` |', '| `closesAt` |'],
    // A reason in the contract that the adapter does not know.
    ['| `calendar_clash` | 400 |', '| `calendar_full` | 400 | Made up | Made up. |\n| `calendar_clash` | 400 |'],
    // A reason the adapter knows, missing from the contract.
    ['| `no_session` |', '| `no_chat` |'],
    // Changed UI text.
    ['| This call request is no longer open. |', '| This request has closed. |'],
    // A status missing.
    ['| `expired` |', '| `lapsed` |'],
    // An endpoint path that differs.
    ['`talkjs/call-request/decline/v3` |', '`talkjs/call-request/refuse/v3` |'],
    // An event renamed.
    ['### `starters:call-request-decline`', '### `starters:call-request-refuse`'],
  ]
  for (const [from, to] of drifts) {
    assert.ok(CONTRACT.includes(from), 'fixture text is in the contract: ' + from)
    assert.notDeepEqual(contractMismatches(CONTRACT.replace(from, to)), [], 'drift not caught: ' + to)
  }
})

/* ------------------------------ analytics (US-007) ------------------------------ */

const vm = require('node:vm')
const { analyticsProps, trackAction, ANALYTICS_EVENTS, ANALYTICS_KEYS, MAX_HOURS_UNTIL_CALL } = api
const HOUR = 3600 * 1000

// A window on `hostname` whose StartersTrack records each call.
function trackingWindow(hostname = STAGING, track) {
  const calls = []
  const win = { location: { hostname } }
  win.StartersTrack = { track: track || ((name, props) => calls.push({ name, props: JSON.parse(JSON.stringify(props)) })) }
  return { win, calls }
}

test('US-007: the six call request events and the five properties they may carry', () => {
  assert.deepEqual(Object.values(ANALYTICS_EVENTS).sort(), [
    'call_request_book_clicked',
    'call_request_cancelled',
    'call_request_decline_clicked',
    'call_request_sent',
    'call_request_suggestion_dismissed',
    'call_request_suggestion_shown',
  ])
  assert.deepEqual([...ANALYTICS_KEYS], ['role', 'call_types', 'status', 'source', 'hours_until_call'])
  assert.ok(Object.isFrozen(ANALYTICS_EVENTS) && Object.isFrozen(ANALYTICS_KEYS))
})

test('US-007: analyticsProps keeps the five allowed keys only and rejects every other key', () => {
  const props = analyticsProps({
    role: 'starter',
    callTypes: ['paid', 'free'],
    status: 'open',
    source: 'ai',
    startUtc: START,
    // None of these may reach PostHog.
    name: 'Brandy',
    otherName: 'Brandy',
    email: 'brandy@example.com',
    memberId: 'mem_sb_brand00000000000000',
    conversationId: CONVERSATION,
    requestId: 'req_123',
    messageId: 'msg_card1',
    text: 'Yes, Thursday 5pm works for me',
    quote: 'Thursday 5pm',
    closesUtc: CLOSES,
    starterTz: 'Asia/Manila',
    brandTz: 'America/New_York',
    label: 'Fri, 18 Dec · 5:00 PM',
    platform: 'v9',
    // The output names, passed in, are not read either.
    call_types: ['free'],
    hours_until_call: 1,
  }, NOW)
  assert.deepEqual(props, { role: 'starter', call_types: ['free', 'paid'], status: 'open', source: 'ai', hours_until_call: 69 })
  assert.deepEqual(Object.keys(props).filter((key) => !ANALYTICS_KEYS.includes(key)), [])

  // Any single key outside the allowlist gives an empty object.
  for (const key of ['name', 'email', 'memberId', 'member_id', 'conversationId', 'conversation_id', 'requestId', 'request_id',
    'messageId', 'text', 'message', 'startUtc_local', 'start_utc', 'time', 'timeOfDay', 'date', 'platform', 'call_types', 'hours_until_call', '__proto__']) {
    const input = JSON.parse('{"' + key + '": "x"}')
    assert.deepEqual(analyticsProps(input, NOW), {}, key)
  }
  // No details at all: no properties.
  for (const input of [undefined, null, 'starter', 42, []]) assert.deepEqual(analyticsProps(input, NOW), {}, String(input))
})

test('US-007: each kept value must be one it may be', () => {
  // Unknown values are dropped, not passed on.
  assert.deepEqual(analyticsProps({ role: 'admin', callTypes: ['free', 'free'], status: 'pending', source: 'gpt' }, NOW), {})
  assert.deepEqual(analyticsProps({ role: 'brand', callTypes: 'paid,free', status: 'expired', source: 'text' }, NOW),
    { role: 'brand', call_types: ['free', 'paid'], status: 'expired', source: 'text' })
  assert.deepEqual(analyticsProps({ callTypes: ['free', 'unknown'] }, NOW), {})
  for (const status of api.STATUSES) assert.equal(analyticsProps({ status }, NOW).status, status)

  // Whole hours from now to the start, rounded; never a time or a date.
  const hoursFor = (startUtc, now = NOW) => analyticsProps({ startUtc }, now).hours_until_call
  assert.equal(hoursFor(new Date(NOW + 26.4 * HOUR).toISOString()), 26)
  assert.equal(hoursFor(new Date(NOW + 26.5 * HOUR).toISOString()), 27)
  assert.equal(hoursFor(new Date(NOW + 26.5 * HOUR)), 27)
  assert.equal(hoursFor('2026-12-15T14:00:00+01:00'), 1)
  // A start already past counts as 0; one beyond a year and a day is capped.
  assert.equal(hoursFor(new Date(NOW - 5 * HOUR).toISOString()), 0)
  assert.equal(hoursFor(new Date(NOW + 900 * 24 * HOUR).toISOString()), MAX_HOURS_UNTIL_CALL)
  assert.equal(MAX_HOURS_UNTIL_CALL, 366 * 24)
  // No offset, not a time, or no clock: no hours at all.
  for (const startUtc of ['2026-12-18T09:00', 'Thursday 5pm', '', null, 1734512400000]) {
    assert.equal('hours_until_call' in analyticsProps({ startUtc }, NOW), false, String(startUtc))
  }
  assert.equal('hours_until_call' in analyticsProps({ startUtc: START }, NaN), false)
  assert.equal(Number.isInteger(hoursFor(START)), true)
})

test('US-007: trackAction sends one event through window.StartersTrack with the allowed properties', () => {
  const { win, calls } = trackingWindow()
  assert.equal(trackAction(ANALYTICS_EVENTS.sent, {
    role: 'starter', callTypes: ['free'], status: 'open', source: 'ai', startUtc: START, conversationId: CONVERSATION, requestId: 'req_123',
  }, { window: win, now: () => NOW }), true)
  assert.deepEqual(calls, [{ name: 'call_request_sent', props: { role: 'starter', call_types: ['free'], status: 'open', source: 'ai', hours_until_call: 69 } }])
  // localhost QA and the live site too.
  for (const hostname of ['localhost', '127.0.0.1', 'The-Starters-3-0.Webflow.io', 'thestarters.com', 'www.thestarters.com']) {
    const local = trackingWindow(hostname)
    assert.equal(trackAction(ANALYTICS_EVENTS.bookClicked, { role: 'brand' }, { window: local.win, now: () => NOW }), true, hostname)
    assert.equal(local.calls.length, 1, hostname)
  }
})

test('US-007: trackAction refuses an unknown event name and every other host, even with STARTERS_DEBUG', () => {
  const { win, calls } = trackingWindow()
  for (const name of ['call_request_booked', 'form_submitted', '', undefined, 'CALL_REQUEST_SENT']) {
    assert.equal(trackAction(name, { role: 'starter' }, { window: win, now: () => NOW }), false, String(name))
  }
  assert.deepEqual(calls, [])
  for (const hostname of ['hirethestarters.com', 'app.thestarters.com', 'www.thestarters.com.evil.example', 'other-site.webflow.io',
    'the-starters-3-0.webflow.io.evil.example', 'abc.trycloudflare.com', '']) {
    const off = trackingWindow(hostname)
    off.win.STARTERS_DEBUG = true
    for (const name of Object.values(ANALYTICS_EVENTS)) {
      assert.equal(trackAction(name, { role: 'starter' }, { window: off.win, now: () => NOW }), false, hostname)
    }
    assert.deepEqual(off.calls, [], hostname)
  }
})

test('US-007: trackAction never throws: no window, no tracker, a tracker that throws, or a window that throws', () => {
  const noTracker = { location: { hostname: STAGING } }
  assert.equal(trackAction(ANALYTICS_EVENTS.sent, {}, { window: noTracker }), false)
  assert.equal(trackAction(ANALYTICS_EVENTS.sent, {}, { window: { location: { hostname: STAGING }, StartersTrack: { track: 'no' } } }), false)
  assert.equal(trackAction(ANALYTICS_EVENTS.sent, {}, { window: null }), false)
  const throwing = trackingWindow(STAGING, () => {
    throw new Error('posthog down')
  })
  assert.equal(trackAction(ANALYTICS_EVENTS.sent, { role: 'starter' }, { window: throwing.win, now: () => NOW }), false)
  const hostile = {}
  Object.defineProperty(hostile, 'location', { get() { throw new Error('blocked') } })
  assert.equal(trackAction(ANALYTICS_EVENTS.sent, {}, { window: hostile }), false)
  const badNow = trackingWindow()
  assert.equal(trackAction(ANALYTICS_EVENTS.sent, { startUtc: START }, { window: badNow.win, now: () => { throw new Error('clock') } }), false)
  assert.deepEqual(badNow.calls, [])
})

// utils/posthog-track.js in a sandbox on `hostname`, with a posthog whose
// capture records each call (or `capture`).
function posthogTrackPage(hostname, capture) {
  const captured = []
  const sandbox = {
    location: { host: hostname, hostname, pathname: '/messages' },
    document: { addEventListener() {} },
    addEventListener() {},
    MutationObserver: function () {},
    getComputedStyle: () => ({}),
    setTimeout() {},
    clearTimeout() {},
    Error,
    URL,
  }
  sandbox.window = sandbox
  if (capture !== null) {
    sandbox.posthog = { capture: capture || ((name, props) => captured.push({ name, props: JSON.parse(JSON.stringify(props)) })) }
  }
  vm.createContext(sandbox)
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'utils', 'posthog-track.js'), 'utf8'), sandbox)
  return { sandbox, captured }
}

test('US-007: through the real utils/posthog-track.js, posthog.capture gets the event once with the allowed keys and platform only', () => {
  const page = posthogTrackPage(STAGING)
  assert.equal(trackAction(ANALYTICS_EVENTS.declineClicked, {
    role: 'brand', callTypes: 'free,paid', status: 'open', startUtc: START, conversationId: CONVERSATION, messageId: 'msg_card1',
  }, { window: page.sandbox, now: () => NOW }), true)
  assert.equal(page.captured.length, 1)
  assert.equal(page.captured[0].name, 'call_request_decline_clicked')
  assert.deepEqual(page.captured[0].props, { platform: 'v3', role: 'brand', call_types: ['free', 'paid'], status: 'open', hours_until_call: 69 })
  assert.deepEqual(Object.keys(page.captured[0].props).filter((key) => ![...ANALYTICS_KEYS, 'platform'].includes(key)), [])
})

test('US-007: with PostHog missing or throwing, the real posthog-track.js swallows it and trackAction returns normally', () => {
  const missing = posthogTrackPage(STAGING, null)
  assert.doesNotThrow(() => trackAction(ANALYTICS_EVENTS.sent, { role: 'starter' }, { window: missing.sandbox, now: () => NOW }))
  const throwing = posthogTrackPage(STAGING, () => {
    throw new Error('capture failed')
  })
  assert.doesNotThrow(() => trackAction(ANALYTICS_EVENTS.sent, { role: 'starter' }, { window: throwing.sandbox, now: () => NOW }))
})

/* ---------------------------- check and timezone ---------------------------- */

test('server mode check brings the request up to date and names what can be booked at its time', async () => {
  const { adapter, http } = setup({
    mode: 'server',
    role: 'brand',
    responses: [{ status: 200, body: {
      request: serverRequest(),
      services: [
        { call_type: 'free', config_id: 'cfg-free', duration: 30, price_cents: 0, currency: 'USD' },
        { call_type: 'paid', config_id: 'cfg-paid', duration: 60, price_cents: 10000, currency: 'USD' },
        // Nothing the page could book.
        { call_type: 'group', config_id: 'cfg-x', duration: 30 },
        { call_type: 'free', config_id: '', duration: 30 },
        { call_type: 'free', config_id: 'cfg-y', duration: 0 },
        null,
      ],
    } }],
  })
  const result = await adapter.check({ conversationId: CONVERSATION, requestId: 'req_123' })
  assert.equal(http.calls.length, 1)
  assert.equal(http.calls[0].url, BASE + '/talkjs/call-request/check/v3')
  assert.deepEqual(http.calls[0].body, { conversation_id: CONVERSATION, request_id: 'req_123' })
  assert.equal(result.ok, true)
  assert.equal(result.request.status, 'open')
  assert.equal(result.request.startUtc, START)
  assert.deepEqual(result.services, [
    { callType: 'free', configId: 'cfg-free', duration: 30 },
    { callType: 'paid', configId: 'cfg-paid', duration: 60 },
  ])
})

test('either person may check a request, and a closed one comes back with no services', async () => {
  for (const role of ['starter', 'brand']) {
    const { adapter } = setup({ mode: 'server', role, responses: [{ status: 200, body: { request: serverRequest({ status: 'slot_taken' }) } }] })
    const result = await adapter.check({ conversationId: CONVERSATION, requestId: 'req_123' })
    assert.equal(result.request.status, 'slot_taken')
    assert.deepEqual(result.services, [])
  }
  const lost = setup({ mode: 'server', responses: [{ status: 404, body: { message: 'not_found' } }] })
  assert.equal((await lost.adapter.check({ conversationId: CONVERSATION, requestId: 'req_123' })).reason, 'not_found')
})

test('saveTimezone sends the browser\'s zone, or the one it is given, and never a made-up one', async () => {
  const { adapter, http } = setup({ mode: 'server', responses: [
    { status: 200, body: { timezone: 'x' } }, { status: 200, body: { timezone: 'America/New_York' } },
  ] })
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone
  assert.deepEqual(await adapter.saveTimezone(), { ok: true, mode: 'server', timezone: own })
  assert.equal((await adapter.saveTimezone('America/New_York')).ok, true)
  assert.deepEqual(http.calls.map((call) => call.url), [BASE + '/member/set_timezone/v3', BASE + '/member/set_timezone/v3'])
  assert.deepEqual(http.calls.map((call) => call.body), [{ timezone: own }, { timezone: 'America/New_York' }])
  for (const zone of ['Mars/Olympus', '', null, 5]) {
    const refused = await adapter.saveTimezone(zone)
    assert.equal(refused.reason, 'invalid')
    assert.equal(refused.field, 'timezone')
  }
  assert.equal(http.calls.length, 2)
})

test('saveTimezone and check retry one 401 with a fresh bearer', async () => {
  const zone = setup({ mode: 'server', responses: [{ status: 401 }, { status: 200, body: { timezone: 'Asia/Dubai' } }] })
  assert.equal((await zone.adapter.saveTimezone('Asia/Dubai')).ok, true)
  assert.deepEqual(zone.bearerCalls, [{ forceRefresh: false }, { forceRefresh: true }])
  const check = setup({ mode: 'server', responses: [{ status: 401 }, { status: 401 }] })
  assert.equal((await check.adapter.check({ conversationId: CONVERSATION, requestId: 'req_123' })).reason, 'auth')
})

test('client mode calls neither: the switch is off', async () => {
  const { adapter, http } = setup()
  assert.equal((await adapter.check({ conversationId: CONVERSATION, requestId: 'req_123' })).reason, 'backend_not_connected')
  assert.equal((await adapter.saveTimezone()).reason, 'backend_not_connected')
  assert.equal(http.calls.length, 0)
  assert.equal((await adapter.check({ conversationId: '', requestId: 'req_123' })).field, 'conversationId')
  assert.equal((await adapter.check({ conversationId: CONVERSATION, requestId: 'no spaces' })).field, 'requestId')
})
