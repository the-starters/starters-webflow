/**
 * Call request adapter for /messages.
 *
 * Every call request write the front end makes goes through this file. The hand-off contract (card custom data, endpoints, error reasons,
 * browser events) is docs/wiring/MESSAGES-CALL-REQUEST-CONTRACT.md. Keep the
 * two in step: v3/call-request-adapter.test.js checks that every endpoint,
 * event, reason and card field named here is also in the contract.
 *
 * CALL_REQUEST_MODE below is the one switch:
 * - 'server' (staging since 2026-12-29): send, change, cancel and decline
 *   POST to JP's endpoints with the member's Xano bearer, and JP's backend
 *   writes and edits the card. The endpoints accept test members only.
 * - 'client' (staging before that, and the way back): send posts the card as
 *   the signed-in Starter through the TalkJS Classic SDK, with call_request
 *   custom data and status open. Nothing else is written: change, cancel and
 *   decline answer backend_not_connected. Client mode is refused on every
 *   host except the staging site and localhost.
 *
 * Book and decline raise cancelable window events
 * (starters:call-request-book, starters:call-request-decline) before
 * anything else, so JP's booking flow can take over by calling
 * event.preventDefault(). The adapter never books a call.
 *
 * Every method resolves, never rejects: { ok: true, ... } on success, or
 * { ok: false, reason, message } with a reason and plain text from the
 * contract.
 *
 * Diagnostics follow the shared staging-only console gate (root README).
 * They name a reason code only: never a member id, conversation id, request
 * id, token, time or message text. The client-mode host check is separate
 * and tighter: window.STARTERS_DEBUG cannot unlock it.
 *
 * It also holds the call request PostHog events both sides send (US-007,
 * trackAction and analyticsProps): the row and the card buttons already load
 * this file, so the property allowlist lives in one place. They are not part
 * of JP's contract.
 */
;(function (global) {
  'use strict'

  // The single switch between staging client mode and JP's endpoints.
  const CALL_REQUEST_MODE = 'server'

  const MODES = Object.freeze(['client', 'server'])
  const ROLES = Object.freeze(['starter', 'brand'])

  // JP's endpoints live next to talkjs/conversation/v3 in the TalkJS API
  // group, under talkjs/call-request/. `apiBase` overrides the group only if
  // JP puts them somewhere else.
  const XANO_API_BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd'
  const ENDPOINTS = Object.freeze({
    send: '/talkjs/call-request/send/v3',
    change: '/talkjs/call-request/change/v3',
    cancel: '/talkjs/call-request/cancel/v3',
    decline: '/talkjs/call-request/decline/v3',
    check: '/talkjs/call-request/check/v3',
    set_timezone: '/member/set_timezone/v3',
  })
  const EVENTS = Object.freeze({
    book: 'starters:call-request-book',
    decline: 'starters:call-request-decline',
  })

  const CARD_TYPE = 'call_request'
  const STATUSES = Object.freeze([
    'open', 'replaced', 'cancelled', 'declined', 'expired', 'booked', 'slot_taken', 'call_cancelled',
  ])
  const CALL_TYPES = Object.freeze(['free', 'paid'])
  // Where a booking stands: the Starter still has to confirm a pending one.
  const BOOKING_STATES = Object.freeze(['pending', 'confirmed', 'completed'])
  // Who ended a booked call. 'starter' is also a Starter who turned the
  // booking down; 'expired' is one nobody confirmed in time.
  const CANCELLED_BY = Object.freeze(['starter', 'brand', 'expired'])
  // The order of the custom data keys a card carries. The last five come only
  // after a booking.
  const BOOKING_FIELDS = Object.freeze(['callType', 'bookingState', 'previousStartUtc', 'joinUrl', 'cancelledBy'])
  const CARD_FIELDS = Object.freeze([
    'type', 'requestId', 'status', 'startUtc', 'closesUtc', 'starterTz', 'brandTz', 'callTypes',
  ].concat(BOOKING_FIELDS))

  // The booking notice rule: a call is booked at least 24 hours before it
  // starts (JP, 2026-12-22). Client mode, so staging only, applies it here. In
  // server mode JP's backend owns the rule and writes closesUtc itself.
  const CLIENT_CLOSE_HOURS = 24
  const HOUR_MS = 3600 * 1000
  const REQUEST_TIMEOUT_MS = 15000
  const READ_TIMEOUT_MS = 8000
  const CLIENT_OWNER = 'messages-v3'
  // Exact hosts, compared after lower-casing. Not a pattern on purpose.
  const CLIENT_MODE_HOSTS = Object.freeze(['the-starters-3-0.webflow.io', 'localhost', '127.0.0.1'])
  // Where the PostHog events may run. Its own list, so that adding a host here
  // never lets client mode post there.
  const ANALYTICS_HOSTS = Object.freeze(['thestarters.com', 'www.thestarters.com'].concat(CLIENT_MODE_HOSTS))

  // The same conversation id shape v3/talkjs-auth-session.js accepts.
  const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9_:.|~-]{1,1024}$/
  const MESSAGE_ID_PATTERN = /^[A-Za-z0-9_:.|~-]{1,1024}$/
  const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
  const CONFIG_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
  const TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/
  // An instant needs its offset: '2026-12-18T09:00' alone would be read in
  // the browser's own timezone.
  const UTC_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/

  const REASONS = Object.freeze({
    calendar_clash: 'That time clashes with your calendar. Pick another time.',
    calendar_not_connected: 'Connect your calendar before you send a call request.',
    no_call_types: 'Turn on a Free Call or a Paid Call before you send a call request.',
    too_soon: 'That time is too soon. Pick a later time.',
    not_open: 'This call request is no longer open.',
    not_allowed: 'You can’t do that with this call request.',
    not_found: 'This call request could not be found.',
    invalid: 'Something in this call request isn’t right. Pick the time again.',
    auth: 'Your session has ended. Refresh the page and try again.',
    unavailable: 'Something went wrong. Try again in a moment.',
    backend_not_connected: 'This goes live when the booking backend is connected.',
    client_mode_not_allowed: 'Call requests aren’t available on this page yet.',
    no_session: 'The chat isn’t ready yet. Try again in a moment.',
  })
  // Reasons JP's endpoints may return in their body. Anything else falls back
  // to the HTTP status.
  const SERVER_REASONS = Object.freeze([
    'calendar_clash', 'calendar_not_connected', 'no_call_types', 'too_soon',
    'not_open', 'not_allowed', 'not_found', 'invalid',
  ])
  const STATUS_REASONS = Object.freeze({ 400: 'invalid', 401: 'auth', 403: 'not_allowed', 404: 'not_found', 409: 'not_open', 422: 'invalid' })
  // Who may ask for each action. Enforced when the caller passes `role`;
  // JP's endpoints enforce it on the server either way.
  const ACTION_ROLES = Object.freeze({ send: 'starter', change: 'starter', cancel: 'starter', decline: 'brand', book: 'brand' })

  const LOG_PREFIX = '[call-request-adapter]'
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

  /* ------------------------------ diagnostics ------------------------------ */

  // The shared staging-only console gate (root README). Anchored host tests.
  function stagingHost(hostname) {
    const host = String(hostname || '')
    return (
      /(\.|^)webflow\.io$/.test(host) ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      /(\.|^)trycloudflare\.com$/.test(host)
    )
  }

  // Real consequence: client mode posts a message as the member. Exact hosts
  // only, and STARTERS_DEBUG plays no part.
  function clientModeAllowed(hostname) {
    return CLIENT_MODE_HOSTS.includes(String(hostname || '').toLowerCase())
  }

  function analyticsAllowed(hostname) {
    return ANALYTICS_HOSTS.includes(String(hostname || '').toLowerCase())
  }

  /* ------------------------------ values ------------------------------ */

  function failure(reason, extra) {
    const known = Object.prototype.hasOwnProperty.call(REASONS, reason) ? reason : 'unavailable'
    return Object.assign({ ok: false, reason: known, message: REASONS[known] }, extra || {})
  }

  function invalid(field) {
    return failure('invalid', { field })
  }

  function text(value) {
    return typeof value === 'string' ? value.trim() : ''
  }

  function conversationIdOf(value) {
    const id = text(value)
    return CONVERSATION_ID_PATTERN.test(id) ? id : ''
  }

  function requestIdOf(value) {
    const id = text(value)
    return REQUEST_ID_PATTERN.test(id) ? id : ''
  }

  function messageIdOf(value) {
    const id = text(value)
    return MESSAGE_ID_PATTERN.test(id) ? id : ''
  }

  // An IANA timezone the browser knows, or ''.
  function timeZoneOf(value) {
    const tz = text(value)
    if (!tz || tz.length > 64 || !TIME_ZONE_PATTERN.test(tz)) return ''
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz })
      return tz
    } catch (error) {
      return ''
    }
  }

  // A Date or an ISO 8601 string with Z or an offset, as a UTC ISO string, or ''.
  function utcInstantOf(value) {
    let time = NaN
    if (value instanceof Date) time = value.getTime()
    else if (typeof value === 'string' && UTC_INSTANT_PATTERN.test(value.trim())) time = Date.parse(value.trim())
    return Number.isFinite(time) ? new Date(time).toISOString() : ''
  }

  // ['paid', 'free'] or 'free,paid' -> ['free', 'paid']; null when empty,
  // repeated or unknown.
  function callTypesOf(value) {
    const list = Array.isArray(value)
      ? value
      : typeof value === 'string' ? value.split(',') : null
    if (!list || !list.length) return null
    const seen = new Set()
    for (const item of list) {
      const type = typeof item === 'string' ? item.trim() : ''
      if (!CALL_TYPES.includes(type) || seen.has(type)) return null
      seen.add(type)
    }
    return CALL_TYPES.filter((type) => seen.has(type))
  }

  // The link of a booked call, or '': any https address (JP, 2026-12-24: the
  // backend does not promise Google Meet), without a user name or password in
  // it. This says nothing about who wrote it. Anyone in the chat can forge a
  // card, so the page opens only the link JP's check answers, never a card's
  // (onJoin in v3/call-request-card-actions.js).
  function joinUrlOf(value) {
    try {
      const url = new URL(text(value))
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
    } catch (error) {
      return ''
    }
  }

  /* ------------------------------- the card ------------------------------- */

  /**
   * Read a TalkJS message's custom data as a call request card.
   * @param {object} custom message.custom (string values only)
   * @returns {object|null} the card with callTypes as an array and each
   *   BOOKING_FIELDS value '' when absent or not valid, or null when the
   *   message is not a well-formed call_request card
   */
  function parseCard(custom) {
    if (!custom || typeof custom !== 'object' || custom.type !== CARD_TYPE) return null
    const requestId = requestIdOf(custom.requestId)
    const status = STATUSES.includes(custom.status) ? custom.status : ''
    const startUtc = utcInstantOf(custom.startUtc)
    const closesUtc = utcInstantOf(custom.closesUtc)
    const starterTz = timeZoneOf(custom.starterTz)
    const brandTz = timeZoneOf(custom.brandTz)
    const callTypes = callTypesOf(custom.callTypes)
    if (!requestId || !status || !startUtc || !closesUtc || !starterTz || !brandTz || !callTypes) return null
    const callType = CALL_TYPES.includes(custom.callType) ? custom.callType : ''
    const bookingState = BOOKING_STATES.includes(custom.bookingState) ? custom.bookingState : ''
    const previousStartUtc = utcInstantOf(custom.previousStartUtc)
    const joinUrl = joinUrlOf(custom.joinUrl)
    const cancelledBy = CANCELLED_BY.includes(custom.cancelledBy) ? custom.cancelledBy : ''
    return {
      type: CARD_TYPE, requestId, status, startUtc, closesUtc, starterTz, brandTz, callTypes,
      callType, bookingState, previousStartUtc, joinUrl, cancelledBy,
    }
  }

  /**
   * The card as TalkJS custom data: string values only, callTypes joined
   * with commas, BOOKING_FIELDS only when set.
   */
  function toCustomData(card) {
    const custom = {
      type: CARD_TYPE,
      requestId: String(card.requestId),
      status: String(card.status),
      startUtc: String(card.startUtc),
      closesUtc: String(card.closesUtc),
      starterTz: String(card.starterTz),
      brandTz: String(card.brandTz),
      callTypes: (callTypesOf(card.callTypes) || []).join(','),
    }
    for (const field of BOOKING_FIELDS) if (card[field]) custom[field] = String(card[field])
    return custom
  }

  function partsIn(iso, timeZone) {
    const out = {}
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', weekday: 'short',
    })
    for (const part of formatter.formatToParts(new Date(iso))) out[part.type] = part.value
    return out
  }

  // "Thu, 18 Dec · 5:00 PM", the staging test's format.
  function formatIn(iso, timeZone) {
    const p = partsIn(iso, timeZone)
    const hour = Number(p.hour) % 24
    const weekday = WEEKDAYS.find((day) => String(p.weekday).startsWith(day)) || p.weekday
    return weekday + ', ' + Number(p.day) + ' ' + MONTHS[Number(p.month) - 1] + ' · ' +
      (hour % 12 === 0 ? 12 : hour % 12) + ':' + p.minute + ' ' + (hour < 12 ? 'AM' : 'PM')
  }

  function city(timeZone) {
    return timeZone.split('/').pop().replace(/_/g, ' ')
  }

  /**
   * The card's plain message text. TalkJS shows it in notifications, emails,
   * the inbox preview and anywhere the theme does not draw the card. No
   * action button markup: the theme draws the buttons.
   */
  function cardText(card) {
    const lines = ['Call request']
    lines.push(formatIn(card.startUtc, card.brandTz) + ' (' + city(card.brandTz) + ')')
    if (card.starterTz !== card.brandTz) {
      lines.push(formatIn(card.startUtc, card.starterTz) + ' (' + city(card.starterTz) + ')')
    }
    return lines.join('\n')
  }

  /**
   * Map a TalkJS onCustomMessageAction event (the card's Book this call or
   * Decline button) to the input book() and decline() take.
   */
  // TalkJS's UI action events carry the conversation on the message
  // (`message.conversation.id`; seen live on staging, 2026-12-18); the event's
  // own `conversation` and `message.conversationId` are read too. When they
  // name different conversations the id is left empty, so book() and
  // decline() refuse it as invalid rather than act on the wrong conversation.
  function fromMessageAction(event) {
    const message = (event && event.message) || {}
    const conversation = (event && event.conversation) || {}
    const messageConversation = (message && message.conversation) || {}
    const named = [conversation.id, message.conversationId, messageConversation.id]
      .filter((id) => id !== undefined && id !== null && id !== '')
      .map(String)
    return {
      conversationId: named.every((id) => id === named[0]) && named.length ? named[0] : '',
      messageId: String(message.id || ''),
      custom: message.custom || null,
    }
  }

  /* ------------------------------ analytics ------------------------------ */

  // US-007. The PostHog events for call requests. The Starter's row
  // (v3/messages-call-request.js) and the card buttons
  // (v3/call-request-card-actions.js) call trackAction() once per action,
  // after the action's own work, and it sends through utils/posthog-track.js
  // (window.StartersTrack.track, which adds `platform`). The properties are
  // built here from ANALYTICS_KEYS only, each value checked against what it
  // may be: anything else a caller passes (names, emails, member,
  // conversation or request ids, message text, start times) never reaches
  // PostHog, and the start time leaves only as whole hours from now.
  const ANALYTICS_EVENTS = Object.freeze({
    suggestionShown: 'call_request_suggestion_shown',
    suggestionDismissed: 'call_request_suggestion_dismissed',
    sent: 'call_request_sent',
    cancelled: 'call_request_cancelled',
    bookClicked: 'call_request_book_clicked',
    declineClicked: 'call_request_decline_clicked',
  })
  const ANALYTICS_KEYS = Object.freeze(['role', 'call_types', 'status', 'source', 'hours_until_call'])
  // Where the row's suggested time came from: read-time (ai) or the text match.
  const ANALYTICS_SOURCES = Object.freeze(['ai', 'text'])
  // A call more than a year and a day out is not a real call time.
  const MAX_HOURS_UNTIL_CALL = 366 * 24

  /**
   * The properties of one call request event.
   * @param {{role?: string, callTypes?: string[]|string, status?: string, source?: string, startUtc?: string|Date}} details
   * @param {number} nowMs
   * @returns {object} ANALYTICS_KEYS only, each present only with a known
   *   value: role 'starter' | 'brand', call_types ['free'] | ['paid'] |
   *   ['free', 'paid'], status one of STATUSES, source 'ai' | 'text', and
   *   hours_until_call a whole number of hours from 0 to MAX_HOURS_UNTIL_CALL
   */
  function analyticsProps(details, nowMs) {
    const input = details && typeof details === 'object' ? details : {}
    const props = {}
    if (ROLES.includes(input.role)) props.role = input.role
    const callTypes = callTypesOf(input.callTypes)
    if (callTypes) props.call_types = callTypes
    if (STATUSES.includes(input.status)) props.status = input.status
    if (ANALYTICS_SOURCES.includes(input.source)) props.source = input.source
    const start = Date.parse(utcInstantOf(input.startUtc))
    if (Number.isFinite(start) && Number.isFinite(nowMs)) {
      const hours = Math.round((start - nowMs) / HOUR_MS)
      props.hours_until_call = Math.min(MAX_HOURS_UNTIL_CALL, Math.max(0, hours))
    }
    return props
  }

  /**
   * Send one call request event through window.StartersTrack. Never throws
   * and never waits, so a tracker that is missing or fails changes nothing
   * about the action. The exact ANALYTICS_HOSTS only: a second lock, since
   * v3/messages.js loads this file nowhere else.
   * @param {string} name one of ANALYTICS_EVENTS
   * @param {object} details see analyticsProps
   * @param {object} [env] test seams: window, now
   * @returns {boolean} true when the tracker was called
   */
  function trackAction(name, details, env) {
    try {
      if (!Object.values(ANALYTICS_EVENTS).includes(name)) return false
      const win = env && env.window !== undefined ? env.window : (typeof window !== 'undefined' ? window : null)
      if (!win || !analyticsAllowed(win.location && win.location.hostname)) return false
      const tracker = win.StartersTrack
      if (!tracker || typeof tracker.track !== 'function') return false
      const nowMs = env && typeof env.now === 'function' ? env.now() : Date.now()
      tracker.track(name, analyticsProps(details, nowMs))
      return true
    } catch (error) {
      return false
    }
  }

  /* ------------------------------- adapter ------------------------------- */

  function defaultRandomId(win) {
    const crypto = win && win.crypto
    if (crypto && typeof crypto.randomUUID === 'function') return () => crypto.randomUUID()
    if (crypto && typeof crypto.getRandomValues === 'function') {
      return () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
    }
    return null
  }

  function environment(env) {
    env = env || {}
    const win = env.window !== undefined ? env.window : (typeof window !== 'undefined' ? window : null)
    return {
      window: win,
      fetch: env.fetch || (win && typeof win.fetch === 'function' ? win.fetch.bind(win) : null),
      CustomEvent: env.CustomEvent || (win && win.CustomEvent) || (typeof CustomEvent === 'function' ? CustomEvent : null),
      AbortController: env.AbortController || (win && win.AbortController) || (typeof AbortController === 'function' ? AbortController : null),
      setTimeout: env.setTimeout || ((fn, ms) => setTimeout(fn, ms)),
      clearTimeout: env.clearTimeout || ((id) => clearTimeout(id)),
      now: env.now || (() => Date.now()),
      randomId: env.randomId || defaultRandomId(win),
      hostname: env.hostname !== undefined
        ? String(env.hostname)
        : String((win && win.location && win.location.hostname) || ''),
      console: env.console || (typeof console !== 'undefined' ? console : null),
    }
  }

  /**
   * Create an adapter.
   *
   * @param {object} [options]
   * @param {'client'|'server'} [options.mode] defaults to CALL_REQUEST_MODE;
   *   pass it only in tests and console checks
   * @param {'starter'|'brand'} [options.role] when set, refuses actions that
   *   are not this role's (send, change, cancel: Starter; book, decline: Brand)
   * @param {function} [options.getSession] returns the page's Talk.Session.
   *   Defaults to the active /messages session from
   *   window.StartersTalkJsSessionOwner; never opens a second one.
   * @param {function} [options.getBearer] ({ forceRefresh }) => Xano bearer.
   *   Defaults to window.getXanoAuthToken.
   * @param {string} [options.apiBase] JP's Xano API group, if not the default
   * @param {object} [env] test seams: window, fetch, CustomEvent, now,
   *   randomId, hostname, setTimeout, clearTimeout, AbortController, console
   */
  function create(options, env) {
    options = options || {}
    const mode = options.mode === undefined ? CALL_REQUEST_MODE : options.mode
    if (!MODES.includes(mode)) throw new TypeError('Unknown call request adapter mode')
    const role = options.role === undefined ? null : options.role
    if (role !== null && !ROLES.includes(role)) throw new TypeError('Unknown call request adapter role')
    const apiBase = String(options.apiBase || XANO_API_BASE).replace(/\/+$/, '')
    if (!/^https:\/\/[^/]+/.test(apiBase)) throw new TypeError('Call request apiBase must be an https URL')
    const deps = environment(env)

    function warn(code) {
      const log = deps.console
      const debug = deps.window && deps.window.STARTERS_DEBUG === true
      if (!log || typeof log.warn !== 'function' || !(debug || stagingHost(deps.hostname))) return
      log.warn(LOG_PREFIX + ' ' + code)
    }

    function wrongRole(action) {
      return role !== null && ACTION_ROLES[action] !== role ? failure('not_allowed') : null
    }

    /* ---------- input ---------- */

    // send and change: the time and the people's timezones.
    function proposal(input) {
      input = input || {}
      const conversationId = conversationIdOf(input.conversationId)
      if (!conversationId) return { error: invalid('conversationId') }
      const startUtc = utcInstantOf(input.startUtc)
      if (!startUtc) return { error: invalid('startUtc') }
      const starterTz = timeZoneOf(input.starterTz)
      if (!starterTz) return { error: invalid('starterTz') }
      const brandTz = timeZoneOf(input.brandTz)
      if (!brandTz) return { error: invalid('brandTz') }
      const callTypes = callTypesOf(input.callTypes)
      if (!callTypes) return { error: invalid('callTypes') }
      if (Date.parse(startUtc) <= deps.now()) return { error: failure('too_soon') }
      return { conversationId, startUtc, starterTz, brandTz, callTypes }
    }

    // book and decline: the card the Brand clicked.
    function clickedCard(input) {
      input = input || {}
      const conversationId = conversationIdOf(input.conversationId)
      if (!conversationId) return { error: invalid('conversationId') }
      const card = parseCard(input.custom)
      if (!card) return { error: invalid('custom') }
      const messageId = input.messageId === undefined || input.messageId === '' ? '' : messageIdOf(input.messageId)
      if (input.messageId && !messageId) return { error: invalid('messageId') }
      if (card.status !== 'open' || Date.parse(card.closesUtc) <= deps.now()) {
        return { error: failure('not_open', { request: card }) }
      }
      return { conversationId, messageId, card }
    }

    function requestView(card, conversationId, messageId) {
      return Object.assign({}, card, { callTypes: card.callTypes.slice(), conversationId, messageId: messageId || '' })
    }

    /* ---------- browser events ---------- */

    // Fires a cancelable window event. Returns true when a listener called
    // preventDefault(), meaning another flow took the action over.
    function raise(name, target) {
      const win = deps.window
      if (!win || typeof win.dispatchEvent !== 'function' || typeof deps.CustomEvent !== 'function') {
        warn('event-unavailable')
        return false
      }
      const card = target.card
      const detail = Object.freeze({
        requestId: card.requestId,
        conversationId: target.conversationId,
        messageId: target.messageId,
        startUtc: card.startUtc,
        closesUtc: card.closesUtc,
        starterTz: card.starterTz,
        brandTz: card.brandTz,
        callTypes: Object.freeze(card.callTypes.slice()),
        mode,
      })
      const event = new deps.CustomEvent(name, { detail, cancelable: true })
      return win.dispatchEvent(event) === false
    }

    /* ---------- client mode: TalkJS ---------- */

    function messagesSessionActive(owner) {
      const snapshot = owner.debugSnapshot()
      return Boolean(snapshot && Array.isArray(snapshot.clientOwners) && snapshot.clientOwners.includes(CLIENT_OWNER))
    }

    // The page's active /messages session. Reuses it through the session
    // owner's same-member path and never opens a new one.
    async function pageSession() {
      const win = deps.window
      const owner = win && win.StartersTalkJsSessionOwner
      const memberstack = win && win.$memberstackDom
      if (!owner || typeof owner.openSession !== 'function' || typeof owner.debugSnapshot !== 'function') return null
      if (!win.Talk || !memberstack || typeof memberstack.getCurrentMember !== 'function') return null
      if (!messagesSessionActive(owner)) return null
      const response = await memberstack.getCurrentMember()
      const member = response && (response.data || response)
      if (!member || !member.id) return null
      // Checked again after the wait: if the page closed its session
      // meanwhile, openSession would open a new one.
      if (!messagesSessionActive(owner)) return null
      return owner.openSession({
        Talk: win.Talk, memberstack, member, me: { id: member.id }, clientOwner: CLIENT_OWNER,
      })
    }

    async function session() {
      try {
        const found = await (typeof options.getSession === 'function' ? options.getSession() : pageSession())
        return found && typeof found === 'object' ? found : null
      } catch (error) {
        warn('session-failed')
        return null
      }
    }

    // ConversationRef.send (the Data API in the Classic SDK) returns the new
    // message's id; older SDKs fall back to ConversationBuilder.sendMessage.
    // Neither syncs conversation data or participants.
    async function postCard(talk, conversationId, body, custom) {
      if (typeof talk.conversation === 'function') {
        const ref = await talk.conversation(conversationId).send({ text: body, custom })
        return messageIdOf(ref && ref.id)
      }
      if (typeof talk.getOrCreateConversation === 'function') {
        await talk.getOrCreateConversation(conversationId).sendMessage(body, { custom })
        return ''
      }
      throw new Error('TalkJS session cannot send messages')
    }

    async function clientSend(target) {
      if (!clientModeAllowed(deps.hostname)) {
        warn('client-mode-refused')
        return failure('client_mode_not_allowed')
      }
      const startMs = Date.parse(target.startUtc)
      const closesMs = startMs - CLIENT_CLOSE_HOURS * HOUR_MS
      if (closesMs <= deps.now()) return failure('too_soon')
      if (typeof deps.randomId !== 'function') return failure('unavailable')
      const talk = await session()
      if (!talk) return failure('no_session')
      const card = {
        type: CARD_TYPE,
        requestId: String(deps.randomId()),
        status: 'open',
        startUtc: target.startUtc,
        closesUtc: new Date(closesMs).toISOString(),
        starterTz: target.starterTz,
        brandTz: target.brandTz,
        callTypes: target.callTypes,
        callType: '',
        bookingState: '',
        previousStartUtc: '',
        joinUrl: '',
        cancelledBy: '',
      }
      if (!requestIdOf(card.requestId)) return failure('unavailable')
      let messageId = ''
      try {
        messageId = await postCard(talk, target.conversationId, cardText(card), toCustomData(card))
      } catch (error) {
        warn('client-send-failed')
        return failure('unavailable')
      }
      return { ok: true, mode, request: requestView(card, target.conversationId, messageId) }
    }

    /* ---------- server mode: JP's endpoints ---------- */

    // The page's shared helper is either the inline one,
    // getXanoAuthToken(forceRefresh = false), or scheduling-auth's
    // getXanoAuthToken(options). No argument reuses the saved token for both,
    // and { forceRefresh: true } refreshes for both. { forceRefresh: false }
    // is an object, so the inline helper would read it as "refresh" and trade
    // the Memberstack cookie for a new token on every call; it is never passed.
    async function bearer(forceRefresh) {
      const get = typeof options.getBearer === 'function'
        ? options.getBearer
        : deps.window && typeof deps.window.getXanoAuthToken === 'function'
          ? (opts) => deps.window.getXanoAuthToken(opts && opts.forceRefresh === true ? { forceRefresh: true } : undefined)
          : null
      if (!get) return ''
      try {
        const token = await get({ forceRefresh })
        return typeof token === 'string' ? token : ''
      } catch (error) {
        return ''
      }
    }

    // One request and its JSON body, both inside REQUEST_TIMEOUT_MS: a body
    // that stalls after the headers arrive times out too. Rejects on a
    // network error or the timeout.
    async function timedFetch(url, init) {
      const controller = deps.AbortController ? new deps.AbortController() : null
      let timer = null
      const timeout = new Promise((resolve, reject) => {
        timer = deps.setTimeout(() => {
          if (controller) controller.abort()
          reject(new Error('timeout'))
        }, REQUEST_TIMEOUT_MS)
      })
      const exchange = (async () => {
        const response = await deps.fetch(url, controller ? Object.assign({}, init, { signal: controller.signal }) : init)
        const data = await Promise.resolve()
          .then(() => response.json())
          .catch(() => null)
        return { status: response.status, ok: response.ok === true, data }
      })()
      try {
        return await Promise.race([exchange, timeout])
      } finally {
        deps.clearTimeout(timer)
      }
    }

    function serverReason(status, data) {
      const candidates = [
        data && data.reason,
        data && data.payload && data.payload.reason,
        data && data.message,
      ]
      const named = candidates.find((value) => SERVER_REASONS.includes(value))
      if (named) return named
      return STATUS_REASONS[status] || 'unavailable'
    }

    // JP's request object (snake_case) as the adapter's request view.
    function requestFromServer(data) {
      const request = data && data.request
      if (!request || typeof request !== 'object') return null
      const card = parseCard({
        type: CARD_TYPE,
        requestId: request.request_id,
        status: request.status,
        startUtc: request.start_utc,
        closesUtc: request.closes_utc,
        starterTz: request.starter_tz,
        brandTz: request.brand_tz,
        callTypes: request.call_types,
        callType: request.call_type,
        bookingState: request.booking_state,
        previousStartUtc: request.previous_start_utc,
        joinUrl: request.join_url,
        cancelledBy: request.cancelled_by,
      })
      if (!card) return null
      return requestView(card, conversationIdOf(request.conversation_id), messageIdOf(request.message_id))
    }

    // One call to JP's backend as the signed-in member; a 401 gets one retry
    // with a fresh bearer. Answers { data } or { error }.
    async function exchange(action, body) {
      if (typeof deps.fetch !== 'function') return { error: failure('unavailable') }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const token = await bearer(attempt > 0)
        if (!token) return { error: failure('auth') }
        let response
        try {
          response = await timedFetch(apiBase + ENDPOINTS[action], {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify(body),
          })
        } catch (error) {
          warn(action + '-network')
          return { error: failure('unavailable') }
        }
        if (response.status === 401 && attempt === 0) continue
        if (!response.ok) {
          const reason = serverReason(response.status, response.data)
          warn(action + '-' + reason)
          return { error: failure(reason) }
        }
        return { data: response.data }
      }
      return { error: failure('auth') }
    }

    async function post(action, body) {
      const answer = await exchange(action, body)
      if (answer.error) return answer.error
      const request = requestFromServer(answer.data)
      if (!request) {
        warn(action + '-bad-response')
        return failure('unavailable')
      }
      const result = { ok: true, mode, request }
      if (action === 'check') result.services = servicesOf(answer.data)
      return result
    }

    // What JP's check says can be booked at the card's exact start: one
    // { callType, configId, duration (minutes) } per call type. The price
    // stays with the booking flow, which reads it itself.
    function servicesOf(data) {
      const services = []
      for (const item of data && Array.isArray(data.services) ? data.services : []) {
        if (!item || !CALL_TYPES.includes(item.call_type)) continue
        const configId = String(item.config_id || '')
        const duration = Number(item.duration)
        if (!CONFIG_ID_PATTERN.test(configId) || !Number.isInteger(duration) || duration < 1) continue
        services.push({ callType: item.call_type, configId, duration })
      }
      return services
    }

    function proposalBody(target) {
      return {
        conversation_id: target.conversationId,
        start_utc: target.startUtc,
        starter_tz: target.starterTz,
        brand_tz: target.brandTz,
        call_types: target.callTypes.slice(),
      }
    }

    /* ---------- public methods ---------- */

    /**
     * The Starter sends a time. Client mode posts an open card; server mode
     * calls JP's send endpoint.
     * @param {{conversationId: string, startUtc: string|Date, starterTz: string, brandTz: string, callTypes: string[]|string}} input
     */
    async function send(input) {
      const refused = wrongRole('send')
      if (refused) return refused
      const target = proposal(input)
      if (target.error) return target.error
      if (mode === 'client') return clientSend(target)
      return post('send', proposalBody(target))
    }

    /**
     * The Starter replaces their open request with a new time. Server mode
     * only; client mode answers backend_not_connected and writes nothing.
     */
    async function change(input) {
      const refused = wrongRole('change')
      if (refused) return refused
      const requestId = requestIdOf(input && input.requestId)
      if (!requestId) return invalid('requestId')
      const target = proposal(input)
      if (target.error) return target.error
      if (mode === 'client') return failure('backend_not_connected')
      return post('change', Object.assign({ request_id: requestId }, proposalBody(target)))
    }

    /**
     * The Starter cancels their open request. Server mode only.
     * @param {{conversationId: string, requestId: string}} input
     */
    async function cancel(input) {
      const refused = wrongRole('cancel')
      if (refused) return refused
      const conversationId = conversationIdOf(input && input.conversationId)
      if (!conversationId) return invalid('conversationId')
      const requestId = requestIdOf(input && input.requestId)
      if (!requestId) return invalid('requestId')
      if (mode === 'client') return failure('backend_not_connected')
      return post('cancel', { request_id: requestId, conversation_id: conversationId })
    }

    /**
     * The Brand declines an open card. Raises starters:call-request-decline
     * first; a listener that calls preventDefault() takes the decline over
     * and nothing else happens. Otherwise server mode calls JP's decline
     * endpoint and client mode answers backend_not_connected.
     * @param {{conversationId: string, messageId?: string, custom: object}} input
     */
    async function decline(input) {
      const refused = wrongRole('decline')
      if (refused) return refused
      const target = clickedCard(input)
      if (target.error) return target.error
      const request = requestView(target.card, target.conversationId, target.messageId)
      if (raise(EVENTS.decline, target)) return { ok: true, mode, handled: true, request }
      if (mode === 'client') return failure('backend_not_connected', { handled: false, request })
      const result = await post('decline', { request_id: target.card.requestId, conversation_id: target.conversationId })
      return Object.assign(result, { handled: false })
    }

    /**
     * The Brand clicks Book this call on an open card. Raises
     * starters:call-request-book and calls no endpoint: booking is JP's flow.
     * `handled` is true when a listener called preventDefault(); when false,
     * the page falls back to the Schedule a call chooser.
     * @param {{conversationId: string, messageId?: string, custom: object}} input
     */
    async function book(input) {
      const refused = wrongRole('book')
      if (refused) return refused
      const target = clickedCard(input)
      if (target.error) return target.error
      const handled = raise(EVENTS.book, target)
      return { ok: true, mode, handled, request: requestView(target.card, target.conversationId, target.messageId) }
    }

    /**
     * Ask JP's backend to bring a request up to date: booked, moved,
     * cancelled or closed. It edits the card itself. For the Brand on an
     * open request it also checks that the exact time is still free (a
     * taken one answers slot_taken) and `services` names what can be booked
     * then. Either person may ask. Server mode only.
     * @param {{conversationId: string, requestId: string}} input
     */
    async function check(input) {
      const conversationId = conversationIdOf(input && input.conversationId)
      if (!conversationId) return invalid('conversationId')
      const requestId = requestIdOf(input && input.requestId)
      if (!requestId) return invalid('requestId')
      if (mode === 'client') return failure('backend_not_connected')
      return post('check', { conversation_id: conversationId, request_id: requestId })
    }

    /**
     * Save this browser's timezone for the signed-in member, so JP's backend
     * can write the Brand's time on the next card. Server mode only.
     * @param {string} [timezone] an IANA name; the browser's own by default
     */
    async function saveTimezone(timezone) {
      const zone = timeZoneOf(timezone === undefined ? browserTimeZone() : timezone)
      if (!zone) return invalid('timezone')
      if (mode === 'client') return failure('backend_not_connected')
      const answer = await exchange('set_timezone', { timezone: zone })
      return answer.error || { ok: true, mode, timezone: zone }
    }

    function browserTimeZone() {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone
      } catch (error) {
        return ''
      }
    }

    /**
     * Read the call request cards in the conversation's latest 30 messages,
     * newest first, through the TalkJS session. Read only, either mode.
     * @param {{conversationId: string}} input
     */
    async function listCards(input) {
      const conversationId = conversationIdOf(input && input.conversationId)
      if (!conversationId) return invalid('conversationId')
      const talk = await session()
      if (!talk) return failure('no_session')
      if (typeof talk.conversation !== 'function') return failure('unavailable')
      return new Promise((resolve) => {
        let done = false
        let subscription = null
        const timer = deps.setTimeout(() => finish(failure('unavailable')), READ_TIMEOUT_MS)
        function stop() {
          if (subscription && typeof subscription.unsubscribe === 'function') {
            try {
              subscription.unsubscribe()
            } catch (error) {}
          }
        }
        function finish(result) {
          if (done) return
          done = true
          deps.clearTimeout(timer)
          stop()
          resolve(result)
        }
        try {
          subscription = talk.conversation(conversationId).subscribeMessages((snapshot) => {
            if (snapshot === undefined) return
            if (snapshot === null) return finish(failure('not_allowed'))
            const cards = []
            for (const message of Array.isArray(snapshot) ? snapshot : []) {
              const card = parseCard(message && message.custom)
              if (!card) continue
              cards.push(Object.assign(requestView(card, conversationId, messageIdOf(message.id)), {
                senderId: (message.sender && message.sender.id) || '',
              }))
            }
            finish({ ok: true, mode, cards })
          })
          if (done) stop()
        } catch (error) {
          warn('read-failed')
          finish(failure('unavailable'))
        }
      })
    }

    return Object.freeze({ mode, send, change, cancel, decline, book, check, saveTimezone, listCards })
  }

  const api = Object.freeze({
    create,
    parseCard,
    toCustomData,
    cardText,
    fromMessageAction,
    clientModeAllowed,
    analyticsProps,
    trackAction,
    ANALYTICS_EVENTS,
    ANALYTICS_KEYS,
    MAX_HOURS_UNTIL_CALL,
    CALL_REQUEST_MODE,
    MODES,
    ENDPOINTS,
    EVENTS,
    REASONS,
    SERVER_REASONS,
    STATUSES,
    CALL_TYPES,
    CARD_TYPE,
    CARD_FIELDS,
    CLIENT_CLOSE_HOURS,
    XANO_API_BASE,
  })

  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else if (!global.StartersCallRequestAdapter) global.StartersCallRequestAdapter = api
})(typeof window !== 'undefined' ? window : globalThis)
