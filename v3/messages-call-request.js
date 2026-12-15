/**
 * Messages call request row (US-004). Staging only.
 *
 * The Starter's "Send call request" row above the message box in /messages.
 * v3/messages.js loads this file (and v3/call-request-adapter.js, which it
 * needs) only for Starter (talent) members and only on the staging site or
 * localhost, then calls install() once the inbox is mounted. Brands never get
 * it. Wiring, data sources and the staging check:
 * docs/wiring/MESSAGES-CALL-REQUEST-WIRING.md#starter-action-row-and-time-picker
 *
 * What it does, for the selected two-person conversation:
 * - The row is a TalkJS HTML panel above the message field (a self-contained
 *   data: page that talks to this window through postMessage). If the panel
 *   has not said it is ready 8 seconds after it was created, or TalkJS refuses
 *   it, the same row is drawn over the chat instead (the overlay).
 * - It reads the conversation through the page's TalkJS session. Each new
 *   chat message goes through a loose time-talk check (CallTime.mentionsTime
 *   and CallAi.gate from the staging test). Only a message that mentions a day
 *   or time, or one of the 3 messages after a found time, calls the Xano
 *   read-time endpoint (v3/call-request-ai-contract.md). Call request cards do
 *   not count as chat messages.
 * - An agreed or proposed time shows as the suggestion, in the Starter's
 *   timezone. When read-time fails or answers a "did not read" code
 *   (ai_unavailable, switched_off, cap_reached, ai_error, ai_refused,
 *   ai_bad_answer), the staging test's text match picks the newest date and
 *   time from the last 6 chat messages instead. Nothing here ever blocks the
 *   chat: every failure ends in the row's own inline note or in no suggestion.
 * - Dismissing a suggestion (x) keeps that time hidden, across reloads, until
 *   a newer message brings a different time (mockup Q7).
 * - The picker (drawn over the chat) sends through
 *   window.StartersCallRequestAdapter and shows the adapter's reason inline.
 *   An open request from this Starter shows "Request sent for", with Change
 *   (adapter.change) and Cancel (adapter.cancel). A newer chat message that
 *   brings a different time turns the row back into a suggestion.
 * - The first-time tip from the mockup (Q6) shows once per member.
 *
 * It never sends a TalkJS message itself: the only write is the adapter's,
 * after the Starter presses Send. It sends no analytics (US-007 adds them).
 * Diagnostics follow the shared staging-only console gate and name codes
 * only, never ids, times or message text.
 */
;(function (global) {
  'use strict'

  // Exact hosts, compared after lower-casing. window.STARTERS_DEBUG cannot
  // widen this: the row leads to a client-mode write as the member.
  const HOSTS = Object.freeze(['the-starters-3-0.webflow.io', 'localhost', '127.0.0.1'])
  const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
  const READ_TIME_URL = XANO + '/api:2PphXxRT/talkjs/call-request/read-time/v3'
  // The Starter's own call settings (user_v3 auth). readiness.bookable says
  // whether that call type is offered right now.
  const SETTINGS_URLS = Object.freeze({
    free: XANO + '/api:tCpV3oqd/starter/free-call-settings/get/v3',
    paid: XANO + '/api:tCpV3oqd/starter/paid-call-settings/get/v3',
  })
  const PANEL_HEIGHT = 56
  const PANEL_FALLBACK_MS = 8000
  const READ_TIMEOUT_MS = 20000
  const SETTINGS_TIMEOUT_MS = 15000
  const FOLLOW_UPS = 3
  const TEXT_MATCH_MESSAGES = 6
  const DISMISSED_LIMIT = 20
  // read-time answers status none with one of these when the AI did not read
  // the chat. They mean "fall back to the text match", not "no time".
  const FALLBACK_CODES = Object.freeze(['cap_reached', 'ai_unavailable', 'switched_off', 'ai_error', 'ai_refused', 'ai_bad_answer'])
  const TIP_KEY_PREFIX = 'starters:call-request:tip-seen:'
  const DISMISSED_KEY_PREFIX = 'starters:call-request:dismissed:'
  const MEMBER_ID_PATTERN = /^mem_(?:sb_)?[A-Za-z0-9]+$/
  const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9_:.|~-]{1,1024}$/
  const UTC_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/
  const PANEL_MARKER = 'starters-call-request-panel'
  const FROM_PANEL = 'starters-call-request-panel'
  const TO_PANEL = 'starters-call-request-view'
  const LAYER_ATTRIBUTE = 'data-starters-call-request-layer'
  const STYLE_ATTRIBUTE = 'data-starters-call-request-style'
  // The 3.0 theme shows the list and the chat side by side from a 645 px
  // wide frame up (talkjs-themes/the-starters-3-0/GlobalCSS.template).
  const TWO_COLUMN_MIN_WIDTH = 645
  const LOG_PREFIX = '[messages-call-request]'

  /* ------------------------------ time (CallTime) ------------------------------ */
  // Ported from the staging test (call-request-button/staging-test/site/time.js)
  // with its tests. One change: the "good morning" exclusion is a function, not
  // a lookbehind, so the file parses on older Safari.

  const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const formatters = new Map()

  function formatter(tz) {
    if (!formatters.has(tz)) {
      formatters.set(tz, new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
      }))
    }
    return formatters.get(tz)
  }

  function parts(date, tz) {
    const out = {}
    for (const p of formatter(tz).formatToParts(date)) out[p.type] = p.value
    return {
      y: Number(out.year), mo: Number(out.month), d: Number(out.day),
      h: Number(out.hour) % 24, mi: Number(out.minute), s: Number(out.second),
      wd: WEEKDAYS.indexOf(String(out.weekday).slice(0, 3).toLowerCase()),
    }
  }

  function offsetMs(date, tz) {
    const p = parts(date, tz)
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - (date.getTime() - date.getUTCMilliseconds())
  }

  // The instant when the wall clock in `tz` reads y-mo-d h:mi.
  function zonedToUtc(y, mo, d, h, mi, tz) {
    const guess = Date.UTC(y, mo - 1, d, h, mi)
    let t = guess - offsetMs(new Date(guess), tz)
    t = guess - offsetMs(new Date(t), tz)
    return new Date(t)
  }

  function addDays(y, mo, d, days) {
    const t = new Date(Date.UTC(y, mo - 1, d + days))
    return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() }
  }

  function pad(n) {
    return String(n).padStart(2, '0')
  }

  // "Thu, 17 Dec · 5:00 PM"
  function format(date, tz) {
    const p = parts(date, tz)
    const h12 = p.h % 12 === 0 ? 12 : p.h % 12
    return DAY_NAMES[p.wd] + ', ' + p.d + ' ' + MONTH_NAMES[p.mo - 1] + ' · ' + h12 + ':' + pad(p.mi) + ' ' + (p.h < 12 ? 'AM' : 'PM')
  }

  // Values for <input type="date"> and <input type="time">.
  function inputValues(date, tz) {
    const p = parts(date, tz)
    return { date: p.y + '-' + pad(p.mo) + '-' + pad(p.d), time: pad(p.h) + ':' + pad(p.mi) }
  }

  function fromInputs(dateValue, timeValue, tz) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateValue || ''))
    const tm = /^(\d{2}):(\d{2})/.exec(String(timeValue || ''))
    if (!dm || !tm) return null
    const h = Number(tm[1])
    const mi = Number(tm[2])
    if (h > 23 || mi > 59) return null
    return zonedToUtc(Number(dm[1]), Number(dm[2]), Number(dm[3]), h, mi, tz)
  }

  function city(tz) {
    const last = String(tz || '').split('/').pop() || tz
    return String(last).replace(/_/g, ' ')
  }

  function validTimeZone(tz) {
    if (typeof tz !== 'string' || !tz || tz.length > 64) return false
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz })
      return true
    } catch (error) {
      return false
    }
  }

  function findClock(text, hasDay) {
    let m = /\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/.exec(text)
    if (m) {
      let h = Number(m[1]) % 12
      if (Number(m[1]) > 12 || Number(m[1]) === 0) return null
      if (m[3].startsWith('p')) h += 12
      return { h, mi: Number(m[2] || 0) }
    }
    m = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text)
    if (m) return { h: Number(m[1]), mi: Number(m[2]) }
    if (/\bnoon\b|\bmidday\b/.test(text)) return { h: 12, mi: 0 }
    // A bare "at 6" only counts when a day was named too ("tomorrow at 6").
    m = /\bat (\d{1,2})(?![\d:%/.]|\s*(?:am|pm|a\.m|p\.m|th|st|nd|rd|k|x|years?|months?|weeks?|days?|hours?|hrs?|mins?|minutes?|people|percent)\b)/.exec(text)
    if (m && hasDay) {
      const n = Number(m[1])
      if (n < 1 || n > 12) return null
      const evening = /\b(tonight|evening|afternoon)\b/.test(text)
      const h = n === 12 ? 12 : n <= 7 || evening ? n + 12 : n
      return { h, mi: 0 }
    }
    return null
  }

  function findDay(text, today) {
    if (/\bday after tomorrow\b/.test(text)) return addDays(today.y, today.mo, today.d, 2)
    if (/\b(tomorrow|tmrw|tmr|tomorow)\b/.test(text)) return addDays(today.y, today.mo, today.d, 1)
    if (/\b(today|tonight|this (?:afternoon|evening|morning))\b/.test(text)) return { y: today.y, mo: today.mo, d: today.d }

    let m = /\b(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/.exec(text)
    let month
    let day
    if (m) {
      day = Number(m[1])
      month = MONTHS.indexOf(m[2].slice(0, 3)) + 1
    } else {
      m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(text)
      if (m) {
        month = MONTHS.indexOf(m[1].slice(0, 3)) + 1
        day = Number(m[2])
      }
    }
    if (month && day >= 1 && day <= 31) {
      let y = today.y
      if (month < today.mo || (month === today.mo && day < today.d)) y += 1
      return { y, mo: month, d: day }
    }

    m = /\b(?:(next|this|on)\s+)?(mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|saturday|sunday)\b/.exec(text)
    if (m) {
      const target = WEEKDAYS.indexOf(m[2].slice(0, 3))
      let ahead = (target - today.wd + 7) % 7
      if (ahead === 0 && m[1] === 'next') ahead = 7
      return addDays(today.y, today.mo, today.d, ahead)
    }
    return null
  }

  // First date and time mentioned in `text`, read in the sender's timezone
  // relative to when the message was sent. Returns a Date or null.
  function spot(text, sentAt, tz) {
    const lower = String(text || '').toLowerCase()
    if (!lower) return null
    const sent = new Date(sentAt || Date.now())
    const today = parts(sent, tz)
    const day = findDay(lower, today)
    const clock = findClock(lower, Boolean(day))
    if (!clock) return null
    let target = day
    if (!target) {
      target = { y: today.y, mo: today.mo, d: today.d }
      if (clock.h * 60 + clock.mi <= today.h * 60 + today.mi) target = addDays(today.y, today.mo, today.d, 1)
    }
    return zonedToUtc(target.y, target.mo, target.d, clock.h, clock.mi, tz)
  }

  // A loose check for "this message talks about when to meet". It does not
  // work out the time: a false yes costs one AI read, a false no misses a
  // suggestion, so it errs towards yes.
  const TIME_TALK = [
    /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)(?![a-z])/,
    /\b(?:[01]?\d|2[0-3])[:.][0-5]\d\b/,
    /\b(?:today|tonight|tomorrow|tmrw|tmr|tomorow|tmw|weekend|weekday)\b/,
    /\b(?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?s?\b/,
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/,
    /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)/,
    /\b(?:this|next|coming|following)\s+(?:week|month|morning|afternoon|evening|few days)\b/,
    /\b(?:noon|midday|midnight|o'?clock|eod|end of (?:the )?day|asap)\b/,
    /\b(?:at|by|around|about|after|before|say|until|till|from|between)\s+\d{1,2}\b/,
    /\b(?:in|within)\s+(?:an?|\d+|a few|a couple(?: of)?)\s+(?:min|mins|minutes?|hours?|hrs?|days?|weeks?)\b/,
    /\b(?:call|meet|meeting|zoom|google meet|teams|schedule|scheduled|reschedule|resched|available|availability|slot|calendar|catch up|hop on|jump on)\b/,
    /\b(?:free|around)\s+(?:on|at|for|to|this|next|today|tomorrow|later)\b/,
    /\b(?:that|this|it|which|what) works\b|\bworks (?:for|best|better)\b/,
    /\b(?:est|edt|et|pst|pdt|pt|cst|cdt|ct|gmt|utc|bst|cet|cest|pht|sgt|aest|aedt|ist)\b/,
  ]

  // "morning", "afternoon" or "evening", but not "good morning".
  function partOfDay(lower) {
    const pattern = /\b(?:morning|afternoon|evening)\b/g
    let m
    while ((m = pattern.exec(lower))) {
      if (lower.slice(Math.max(0, m.index - 5), m.index) !== 'good ') return true
    }
    return false
  }

  function mentionsTime(text) {
    const lower = String(text || '').toLowerCase()
    if (!lower.trim()) return false
    return TIME_TALK.some((re) => re.test(lower)) || partOfDay(lower)
  }

  // Should read-time run after these new chat messages? Yes when one talks
  // about a day or time, or when a time was found within the last few
  // messages (`watch` > 0), so "yes that works" is still read.
  function gate(fresh, watch) {
    if ((fresh || []).some((m) => mentionsTime(m && m.text))) return { read: true, why: 'time' }
    if (watch > 0) return { read: true, why: 'follow-up' }
    return { read: false, why: 'no-time' }
  }

  /* ------------------------------ pure pieces ------------------------------ */

  function hostAllowed(hostname) {
    return HOSTS.includes(String(hostname || '').toLowerCase())
  }

  function stagingHost(hostname) {
    const host = String(hostname || '')
    return /(\.|^)webflow\.io$/.test(host) || host === 'localhost' || host === '127.0.0.1' || /(\.|^)trycloudflare\.com$/.test(host)
  }

  function text(value) {
    return typeof value === 'string' ? value.trim() : ''
  }

  function messageText(message) {
    if (!message) return ''
    if (typeof message.plaintext === 'string') return message.plaintext.trim()
    if (typeof message.text === 'string') return message.text.trim()
    return ''
  }

  // A TalkJS message snapshot list (newest first) as the row sees it: chat
  // messages (newest first, no system messages, no call request cards) and
  // this Starter's call request cards (newest first).
  function readMessages(list, myId, parseCard) {
    const chat = []
    const cards = []
    for (const message of Array.isArray(list) ? list : []) {
      if (!message || typeof message !== 'object') continue
      const senderId = message.sender && typeof message.sender.id === 'string' ? message.sender.id : ''
      const createdAt = typeof message.createdAt === 'number' ? message.createdAt : 0
      const custom = message.custom && typeof message.custom === 'object' ? message.custom : null
      if (custom && custom.type === 'call_request') {
        const card = typeof parseCard === 'function' ? parseCard(custom) : null
        if (card && senderId && senderId === myId) {
          cards.push(Object.assign({}, card, { messageId: String(message.id || ''), createdAt }))
        }
        continue
      }
      if (message.type === 'SystemMessage' || !senderId) continue
      const body = messageText(message)
      if (!body) continue
      chat.push({ id: String(message.id || ''), text: body, senderId, mine: senderId === myId, createdAt })
    }
    const newestFirst = (a, b) => b.createdAt - a.createdAt
    chat.sort(newestFirst)
    cards.sort(newestFirst)
    return { chat, cards }
  }

  // read-time's JSON as { ok: true, status, at, timezone, quote } or
  // { ok: false, why } when the row should fall back to the text match.
  function readAnswer(httpStatus, body) {
    if (httpStatus !== 200) return { ok: false, why: 'http_' + (httpStatus || 0) }
    if (!body || typeof body !== 'object') return { ok: false, why: 'no_json' }
    const status = body.status
    if (status === 'none') {
      const reason = typeof body.reason === 'string' ? body.reason : ''
      if (/^[a-z_]+$/.test(reason) && FALLBACK_CODES.includes(reason)) return { ok: false, why: reason }
      return { ok: true, status: 'none', at: null, timezone: '', quote: '' }
    }
    if (status !== 'agreed' && status !== 'proposed') return { ok: false, why: 'bad_status' }
    const start = typeof body.start_utc === 'string' ? body.start_utc : ''
    const at = UTC_ISO_PATTERN.test(start) ? Date.parse(start) : NaN
    if (!Number.isFinite(at)) return { ok: false, why: 'bad_start' }
    const timezone = validTimeZone(body.timezone) ? body.timezone : ''
    return { ok: true, status, at: new Date(at), timezone, quote: typeof body.quote === 'string' ? body.quote : '' }
  }

  function squash(value) {
    return String(value || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()
  }

  // When the newest chat message holding the AI's quote was sent, or 0.
  function quoteSourceAt(chat, quote) {
    const needle = squash(quote).replace(/^["'“”]+|["'“”.!?]+$/g, '')
    if (needle.length < 2) return 0
    for (const message of chat) {
      if (squash(message.text).includes(needle)) return message.createdAt
    }
    return 0
  }

  // The staging test's text match: the newest date and time in the last few
  // chat messages, each read in its sender's timezone.
  function textMatch(chat, starterTz, brandTz) {
    for (const message of chat.slice(0, TEXT_MATCH_MESSAGES)) {
      const at = spot(message.text, message.createdAt, message.mine ? starterTz : brandTz)
      if (at) return { at, sourceAt: message.createdAt, status: 'match', timezone: '' }
    }
    return null
  }

  // Which call types the Starter offers right now, from the two settings
  // reads ({ ok, status, data } each). callTypes is null when unknown.
  function callTypesFrom(reads) {
    const offered = []
    let unknown = false
    let calendarConnected = false
    for (const type of ['free', 'paid']) {
      const read = reads && reads[type]
      if (read && read.ok && read.data && read.data.readiness && typeof read.data.readiness === 'object') {
        if (read.data.readiness.calendar_connected === true) calendarConnected = true
        if (read.data.readiness.bookable === true) offered.push(type)
      } else if (!(read && read.status === 404)) {
        unknown = true
      }
    }
    if (offered.length) return { callTypes: offered, reason: '' }
    if (unknown) return { callTypes: null, reason: 'unavailable' }
    return { callTypes: [], reason: calendarConnected ? 'no_call_types' : 'calendar_not_connected' }
  }

  // The Starter's open request: the newest card from them that is open and
  // still bookable, or the request this page just sent.
  function openRequest(cards, now, sent, closed) {
    let open = null
    for (const card of cards || []) {
      if (closed && closed.has(card.requestId)) continue
      if (card.status !== 'open' || !(Date.parse(card.closesUtc) > now)) continue
      open = card
      break
    }
    if (sent && !(closed && closed.has(sent.requestId)) && Date.parse(sent.closesUtc) > now &&
      (!open || sent.createdAt >= open.createdAt)) {
      const already = (cards || []).find((card) => card.requestId === sent.requestId)
      open = already || sent
    }
    return open
  }

  /**
   * What the row shows. `suggestion` is { at: Date, sourceAt, status } (the
   * AI's or the text match's time and when the message that settled it was
   * sent). A suggestion shows unless it is past, dismissed, or the open
   * request's own time; with an open request it shows only when the message
   * behind it is newer than the request.
   */
  function rowView({ now, suggestion, dismissed, open, starterTz }) {
    const usable = suggestion && suggestion.at instanceof Date &&
      suggestion.at.getTime() > now &&
      !(dismissed && dismissed.has(suggestion.at.toISOString())) &&
      !(open && Date.parse(open.startUtc) === suggestion.at.getTime())
    if (usable && (!open || suggestion.sourceAt > open.createdAt)) {
      return {
        mode: 'suggest',
        label: format(suggestion.at, starterTz),
        startUtc: suggestion.at.toISOString(),
        proposed: suggestion.status === 'proposed',
      }
    }
    if (open) return { mode: 'sent', label: format(new Date(open.startUtc), starterTz), startUtc: new Date(open.startUtc).toISOString() }
    return { mode: 'default' }
  }

  /* ------------------------------ the row's look ------------------------------ */
  // One stylesheet for the panel page and the overlay, from the staging test.

  const ROW_CSS =
    '.crt-row{height:56px;display:flex;align-items:center;gap:10px;padding:0 14px;border-top:1px solid #ECEBE9;background:#fff;' +
    'font-family:Inter,-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;font-size:14px;color:#17171A;box-sizing:border-box}' +
    '.crt-row *{box-sizing:border-box}' +
    '.crt-row.sug{background:#F4F1FF;border-top-color:#DED6FF}' +
    '.crt-row button{font:inherit;cursor:pointer;border:0;background:none;color:inherit;margin:0}' +
    '.crt-row .pill{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 13px;border:1px solid #E1DFDC;background:#fff;border-radius:999px;font-size:13px;font-weight:600;white-space:nowrap}' +
    '.crt-row .ic{width:15px;height:15px;flex:none;color:#6E56F7}' +
    '.crt-row .text{display:flex;align-items:center;gap:8px;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#3B3B40}' +
    '.crt-row .text b{font-weight:600;color:#17171A}' +
    '.crt-row .text .soft{color:#6B6B72;font-size:12.5px}' +
    '.crt-row .sent .ic{color:#A86A12}' +
    '.crt-row .go{margin-left:auto;height:32px;padding:0 13px;border-radius:9px;background:#6E56F7;color:#fff;font-size:13px;font-weight:600;white-space:nowrap}' +
    '.crt-row .x{width:28px;height:28px;border-radius:8px;color:#A3A3A9;font-size:18px;line-height:1;flex:none}' +
    '.crt-row .ghost{height:30px;padding:0 8px;color:#5A42E6;font-weight:600;font-size:13px;white-space:nowrap}' +
    '.crt-row .ghost.first{margin-left:auto}' +
    '@media (max-width:420px){.crt-row .text .long,.crt-row .text .soft{display:none}}'

  const ICON_PATHS = {
    cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  }

  /**
   * The panel page's script. Serialized into the data: URL, so it must not
   * use anything outside its own body. It posts the Starter's clicks to the
   * top window and draws whatever view the top window sends back. The nonce
   * ties both directions to this one panel.
   */
  function panelMain(nonce, fromType, toType, icons) {
    var row = document.getElementById('row')
    function esc(value) {
      return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
      })
    }
    function icon(name) {
      return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</g></svg>'
    }
    function post(message) {
      message.type = fromType
      message.nonce = nonce
      try {
        window.top.postMessage(message, '*')
      } catch (error) {}
    }
    function render(view) {
      view = view || { mode: 'default' }
      row.className = 'crt-row' + (view.mode === 'suggest' ? ' sug' : '')
      if (view.mode === 'suggest') {
        row.innerHTML = '<span class="text">' + icon('cal') + '<b>' + esc(view.label) + '</b>' +
          (view.proposed ? '<span class="soft">Not agreed yet</span>' : '') + '</span>' +
          '<button type="button" class="go" data-a="open-picker">Send call request</button>' +
          '<button type="button" class="x" data-a="dismiss" aria-label="Dismiss">×</button>'
      } else if (view.mode === 'sent') {
        row.innerHTML = '<span class="text sent">' + icon('clock') + '<span class="long">Request sent for</span> <b>' + esc(view.label) + '</b></span>' +
          '<button type="button" class="ghost first" data-a="change">Change</button>' +
          '<button type="button" class="ghost" data-a="cancel">Cancel</button>'
      } else {
        row.innerHTML = '<button type="button" class="pill" data-a="open-picker">' + icon('cal') + 'Send call request</button>'
      }
      post({ action: 'rendered', mode: view.mode === 'suggest' || view.mode === 'sent' ? view.mode : 'default', text: row.textContent })
    }
    row.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-a]') : null
      if (button) post({ action: button.getAttribute('data-a') })
    })
    // TalkJS can give the panel frame more width than it shows (the theme's
    // panel padding), which would hide the row's right end. Fit the row to
    // the part of the frame that is actually on screen.
    if (typeof window.IntersectionObserver === 'function' && document.body) {
      var probe = document.createElement('div')
      probe.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:1px;pointer-events:none;visibility:hidden'
      document.body.appendChild(probe)
      var steps = []
      for (var i = 0; i <= 100; i++) steps.push(i / 100)
      new window.IntersectionObserver(function (entries) {
        var entry = entries[entries.length - 1]
        var full = probe.getBoundingClientRect().width
        var seen = entry.intersectionRect.width
        row.style.width = entry.isIntersecting && seen > 120 && seen < full - 1 ? Math.floor(seen) + 'px' : ''
      }, { threshold: steps }).observe(probe)
    }
    window.addEventListener('message', function (event) {
      if (event.source !== window.top) return
      var data = event.data
      if (!data || data.type !== toType || data.nonce !== nonce) return
      render(data.view)
    })
    render({ mode: 'default' })
    post({ action: 'ready' })
  }

  function panelUrl(nonce) {
    const script = '(' + panelMain.toString() + ')(' +
      [nonce, FROM_PANEL, TO_PANEL].map((value) => JSON.stringify(value)).join(',') + ',' + JSON.stringify(ICON_PATHS) + ')'
    const html = '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta name="' + PANEL_MARKER + '" content="1">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>html,body{margin:0;padding:0;height:100%;overflow:hidden;background:#fff}' + ROW_CSS + '</style></head>' +
      '<body><div class="crt-row" id="row"></div><script>' + script.replace(/<\/script/gi, '<\\/script') + '<\/script></body></html>'
    return 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
  }

  // The overlay, picker and tip, drawn by this page over the chat.
  const LAYER_CSS =
    '[' + LAYER_ATTRIBUTE + ']{position:absolute;inset:0;pointer-events:none;z-index:5;font-family:Inter,-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;font-size:14px;line-height:1.45;color:#17171A}' +
    '[' + LAYER_ATTRIBUTE + '] *{box-sizing:border-box}' +
    '[' + LAYER_ATTRIBUTE + '] button,[' + LAYER_ATTRIBUTE + '] input{font:inherit;color:inherit}' +
    ROW_CSS.replace(/\.crt-row/g, '[' + LAYER_ATTRIBUTE + '] .crt-row') +
    // Anchored to the right, where the chat column always is: the 3.0 inbox
    // shows the conversation list on the left from a 645 px wide frame up.
    // The chat column is about 62% of a two-column inbox; the row stays in it.
    '[' + LAYER_ATTRIBUTE + '] .crt-row.scr-overlay-row{position:absolute;right:16px;bottom:96px;width:min(420px,calc(62% - 32px));border:1px solid #ECEBE9;border-radius:14px;box-shadow:0 1px 2px rgba(20,20,30,.04),0 8px 24px rgba(20,20,30,.06);pointer-events:auto}' +
    '[' + LAYER_ATTRIBUTE + '] .crt-row.scr-overlay-row.sug{border-color:#DED6FF}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-shade{position:absolute;inset:0;pointer-events:auto}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-scrim{position:absolute;inset:0;background:rgba(23,23,26,.18)}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-box{position:absolute;right:16px;bottom:160px;width:360px;max-width:calc(100% - 32px);background:#fff;border-radius:18px;padding:18px;box-shadow:0 2px 6px rgba(20,20,30,.07),0 20px 50px rgba(20,20,30,.16);display:flex;flex-direction:column;gap:11px}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-title{display:flex;align-items:center;justify-content:space-between;font-weight:700;font-size:16px}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-close{width:28px;height:28px;border-radius:8px;border:0;background:transparent;color:#A3A3A9;font-size:18px;line-height:1;cursor:pointer}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-fields{display:grid;grid-template-columns:1fr 1fr;gap:10px}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-field{border:1px solid #E1DFDC;border-radius:10px;padding:7px 11px;display:flex;flex-direction:column}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-field span{font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;color:#A3A3A9;font-weight:600}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-field input{border:0;outline:0;font-size:15px;font-weight:600;padding:2px 0;background:transparent;width:100%}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-field:focus-within{border-color:#6E56F7;box-shadow:0 0 0 3px rgba(110,86,247,.15)}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-tz{font-size:12.5px;color:#6B6B72}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-note{border-radius:10px;padding:9px 12px;font-size:13px;font-weight:500;background:#FDEFEB;color:#C0412E}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-note.info{background:#F4F1FF;color:#3B3B40;font-weight:400}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-note[hidden]{display:none}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-send{display:inline-flex;align-items:center;justify-content:center;height:44px;width:100%;padding:0 15px;border-radius:10px;font-weight:600;font-size:14px;border:0;background:#17171A;color:#fff;cursor:pointer}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-send:disabled{background:#E7E6E3;color:#A6A5A1;cursor:default}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-actions{display:flex;gap:10px}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-actions .scr-send.light{background:#fff;color:#17171A;border:1px solid #E1DFDC}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-tip{position:absolute;right:16px;bottom:160px;width:280px;max-width:calc(100% - 24px);background:#17171A;color:#fff;border-radius:12px;padding:13px 15px;display:flex;flex-direction:column;gap:4px;box-shadow:0 2px 6px rgba(20,20,30,.07),0 20px 50px rgba(20,20,30,.16);pointer-events:auto}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-tip b{font-size:14px}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-tip span{font-size:13px;color:#D4D4D8;line-height:1.4}' +
    '[' + LAYER_ATTRIBUTE + '] .scr-tip button{align-self:flex-end;margin-top:6px;font-size:13px;font-weight:600;color:#fff;background:rgba(255,255,255,.14);padding:5px 12px;border-radius:7px;border:0;cursor:pointer}' +
    '[' + LAYER_ATTRIBUTE + '].scr-narrow .crt-row.scr-overlay-row{left:0;right:0;bottom:88px;width:auto;max-width:none;border-width:1px 0 0;border-radius:0;box-shadow:none}' +
    '[' + LAYER_ATTRIBUTE + '].scr-narrow .scr-box{left:0;right:0;bottom:0;width:auto;max-width:none;border-radius:22px 22px 0 0;padding:14px 16px 26px}' +
    '[' + LAYER_ATTRIBUTE + '].scr-narrow .scr-tip{left:10px;right:10px;width:auto;max-width:none}'

  /* ------------------------------ the controller ------------------------------ */

  function randomNonce(win) {
    const crypto = win && win.crypto
    if (crypto && typeof crypto.getRandomValues === 'function') {
      return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
    }
    return String(Math.random()).slice(2) + String(Date.now())
  }

  function storageGet(storage, key) {
    try {
      return storage ? storage.getItem(key) : null
    } catch (error) {
      return null
    }
  }

  function storageSet(storage, key, value) {
    try {
      if (storage) storage.setItem(key, value)
    } catch (error) {}
  }

  // The other participant of a two-person conversation, or null.
  function selectionOf(event, myId) {
    const conversation = event && event.conversation
    const id = text(conversation && conversation.id)
    if (!id || !CONVERSATION_ID_PATTERN.test(id)) return null
    const users = Array.isArray(event.others) ? event.others : []
    const others = users.filter((user) => user && typeof user.id === 'string' && user.id !== myId)
    if (others.length !== 1 || !MEMBER_ID_PATTERN.test(others[0].id)) return null
    return { conversationId: id, otherName: text(others[0].name) }
  }

  /**
   * Build the row for one mounted inbox.
   * @param {object} options { inbox, session, member, container, selection?, isCurrent? }
   * @param {object} [env] test seams: window, document, adapter, fetch, now,
   *   setTimeout, clearTimeout, storage, timeZone, getBearer, nonce
   */
  function createController(options, env) {
    options = options || {}
    env = env || {}
    const win = env.window || global
    const doc = env.document || (win && win.document)
    const now = env.now || (() => Date.now())
    const later = env.setTimeout || ((fn, ms) => win.setTimeout(fn, ms))
    const cancelLater = env.clearTimeout || ((id) => win.clearTimeout(id))
    const doFetch = env.fetch || (win && typeof win.fetch === 'function' ? win.fetch.bind(win) : null)
    const storage = env.storage !== undefined ? env.storage : (function () {
      try {
        return win.localStorage
      } catch (error) {
        return null
      }
    })()
    const clock = () => (win && win.performance && typeof win.performance.now === 'function' ? win.performance.now() : now())
    const { inbox, session, member, container } = options
    const myId = member && typeof member.id === 'string' ? member.id : ''
    const isCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : () => true
    const adapterApi = env.adapter || (win && win.StartersCallRequestAdapter)
    const starterTz = (function () {
      const tz = env.timeZone !== undefined ? env.timeZone : (function () {
        try {
          return Intl.DateTimeFormat().resolvedOptions().timeZone
        } catch (error) {
          return ''
        }
      })()
      return validTimeZone(tz) ? tz : 'UTC'
    })()
    const adapter = adapterApi && typeof adapterApi.create === 'function' ? adapterApi.create({ role: 'starter' }) : null
    const reasons = (adapterApi && adapterApi.REASONS) || {}
    const parseCard = adapterApi && typeof adapterApi.parseCard === 'function' ? adapterApi.parseCard : null
    const nonce = env.nonce || randomNonce(win)
    const tipKey = TIP_KEY_PREFIX + myId

    const conversations = new Map()
    const cleanups = []
    let current = null
    let subscription = null
    let layer = null
    let styleEl = null
    let overlayRow = null
    let dialog = null
    let tipEl = null
    let destroyed = false
    let surface = 'none'
    let htmlPanel = null
    let panelWindow = null
    let panelTimer = null
    let panelHidden = false
    let panelReadies = 0
    let callTypesRead = null
    let callTypesState = null
    const shown = { mode: '', text: '', at: 0 }
    const firstShownAt = { default: 0, suggest: 0, sent: 0 }
    const stats = { readTimeCalls: 0, readTimeFailures: 0, lastOutcome: '' }

    function warn(code) {
      const debug = win && win.STARTERS_DEBUG === true
      const host = win && win.location ? win.location.hostname : ''
      if (!(debug || stagingHost(host)) || !win.console || typeof win.console.warn !== 'function') return
      win.console.warn(LOG_PREFIX + ' ' + code)
    }

    function live() {
      if (destroyed) return false
      if (!isCurrent()) {
        destroy()
        return false
      }
      return true
    }

    function conversationState(id) {
      if (!conversations.has(id)) {
        conversations.set(id, {
          id,
          chat: [],
          cards: [],
          seen: new Set(),
          watch: 0,
          busy: false,
          again: false,
          ai: null,
          aiFailed: false,
          readNewestAt: 0,
          brandTz: '',
          sent: null,
          closed: new Set(),
          dismissed: loadDismissed(id),
        })
      }
      return conversations.get(id)
    }

    function loadDismissed(id) {
      const raw = storageGet(storage, DISMISSED_KEY_PREFIX + id)
      try {
        const list = JSON.parse(raw || '[]')
        return new Set(Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [])
      } catch (error) {
        return new Set()
      }
    }

    function saveDismissed(state) {
      const list = Array.from(state.dismissed).slice(-DISMISSED_LIMIT)
      state.dismissed = new Set(list)
      storageSet(storage, DISMISSED_KEY_PREFIX + state.id, JSON.stringify(list))
    }

    /* ---------- suggestion ---------- */

    function suggestionFor(state) {
      if (state.aiFailed) return textMatch(state.chat, starterTz, brandTzOf(state))
      if (!state.ai || state.ai.status === 'none' || !state.ai.at) return null
      return {
        at: state.ai.at,
        status: state.ai.status,
        timezone: state.ai.timezone,
        sourceAt: quoteSourceAt(state.chat, state.ai.quote) || state.readNewestAt,
      }
    }

    // No source holds the Brand's timezone (see the wiring guide). The best
    // guess is the timezone read-time says the agreed time was meant in;
    // otherwise the Starter's own.
    function brandTzOf(state, open) {
      if (state.brandTz) return state.brandTz
      if (open && validTimeZone(open.brandTz)) return open.brandTz
      return starterTz
    }

    function viewFor(state) {
      const open = openRequest(state.cards, now(), state.sent, state.closed)
      const suggestion = suggestionFor(state)
      return rowView({ now: now(), suggestion, dismissed: state.dismissed, open, starterTz })
    }

    function currentView() {
      if (!current) return { mode: 'hidden' }
      return viewFor(conversationState(current.conversationId))
    }

    /* ---------- read-time ---------- */

    async function bearer(forceRefresh) {
      const get = env.getBearer || (win && typeof win.getXanoAuthToken === 'function' ? (opts) => win.getXanoAuthToken(opts) : null)
      if (!get) return ''
      try {
        const token = await get({ forceRefresh: Boolean(forceRefresh) })
        return typeof token === 'string' ? token : ''
      } catch (error) {
        return ''
      }
    }

    async function timedJson(url, init, timeoutMs) {
      const Controller = env.AbortController || (win && win.AbortController)
      const controller = typeof Controller === 'function' ? new Controller() : null
      let timer = null
      const timeout = new Promise((resolve) => {
        timer = later(() => {
          if (controller) {
            try {
              controller.abort()
            } catch (error) {}
          }
          resolve({ status: 0, data: null, timedOut: true })
        }, timeoutMs)
      })
      const exchange = (async () => {
        const response = await doFetch(url, controller ? Object.assign({}, init, { signal: controller.signal }) : init)
        let data = null
        try {
          data = await response.json()
        } catch (error) {
          data = null
        }
        return { status: response.status, ok: response.ok === true, data }
      })().catch(() => ({ status: 0, data: null }))
      try {
        return await Promise.race([exchange, timeout])
      } finally {
        cancelLater(timer)
      }
    }

    // One authenticated request; a 401 gets one retry with a fresh bearer.
    async function xano(url, init, timeoutMs) {
      if (typeof doFetch !== 'function') return { status: 0, data: null }
      let result = { status: 0, data: null }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const token = await bearer(attempt > 0)
        if (!token) return { status: 0, data: null, noBearer: true }
        result = await timedJson(url, Object.assign({}, init, {
          headers: Object.assign({ Accept: 'application/json' }, init.headers, { Authorization: 'Bearer ' + token }),
        }), timeoutMs)
        if (result.status !== 401) return result
      }
      return result
    }

    async function readTime(state) {
      state.busy = true
      state.readNewestAt = state.chat.length ? state.chat[0].createdAt : 0
      stats.readTimeCalls += 1
      const response = await xano(READ_TIME_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // brand_tz: no source holds the Brand's timezone, so the Starter's
        // is sent (see brandTzOf and the wiring guide).
        body: JSON.stringify({ conversation_id: state.id, starter_tz: starterTz, brand_tz: starterTz }),
      }, READ_TIMEOUT_MS)
      if (destroyed) return
      const answer = readAnswer(response.status, response.data)
      if (answer.ok) {
        state.ai = answer
        state.aiFailed = false
        if (answer.status !== 'none') {
          state.watch = FOLLOW_UPS
          state.brandTz = answer.timezone && answer.timezone !== starterTz ? answer.timezone : ''
        }
        stats.lastOutcome = answer.status
      } else {
        state.aiFailed = true
        stats.readTimeFailures += 1
        stats.lastOutcome = 'text-match'
        warn('read-time fell back to the text match (' + answer.why + ')')
      }
      state.busy = false
      if (state.again) {
        state.again = false
        maybeRead(state)
      }
      render()
    }

    function maybeRead(state) {
      if (state.busy) {
        state.again = true
        return
      }
      const fresh = state.chat.filter((message) => !state.seen.has(message.id))
      if (!fresh.length) return
      fresh.forEach((message) => state.seen.add(message.id))
      const decision = gate(fresh, state.watch)
      if (!decision.read) return
      state.watch = Math.max(0, state.watch - fresh.length)
      readTime(state).catch(() => {
        state.busy = false
        state.aiFailed = true
        render()
      })
    }

    function onSnapshot(id, list) {
      if (!live() || list === undefined) return
      if (list === null) {
        warn('conversation read refused')
        return
      }
      const state = conversationState(id)
      const read = readMessages(list, myId, parseCard)
      state.chat = read.chat
      state.cards = read.cards
      if (current && current.conversationId === id) maybeRead(state)
      render()
    }

    function subscribe(id) {
      unsubscribe()
      if (!session || typeof session.conversation !== 'function') return
      try {
        subscription = session.conversation(id).subscribeMessages((list) => onSnapshot(id, list))
      } catch (error) {
        subscription = null
        warn('conversation read failed')
      }
    }

    function unsubscribe() {
      if (subscription && typeof subscription.unsubscribe === 'function') {
        try {
          subscription.unsubscribe()
        } catch (error) {}
      }
      subscription = null
    }

    /* ---------- selection ---------- */

    function select(event) {
      if (!live()) return
      const next = selectionOf(event, myId)
      if (next && current && next.conversationId === current.conversationId) {
        current = next
        render()
        return
      }
      closeDialog()
      current = next
      if (!current) {
        unsubscribe()
        render()
        return
      }
      ensurePanel()
      subscribe(current.conversationId)
      render()
    }

    /* ---------- the panel and the overlay ---------- */

    function ensurePanel() {
      if (surface !== 'none') return
      if (!inbox || typeof inbox.createHtmlPanel !== 'function') {
        useOverlay('no-panel-api')
        return
      }
      surface = 'pending'
      panelTimer = later(() => {
        panelTimer = null
        if (surface === 'pending') useOverlay('panel-timeout')
      }, PANEL_FALLBACK_MS)
      let created
      try {
        created = inbox.createHtmlPanel({ url: panelUrl(nonce), height: PANEL_HEIGHT, show: true })
      } catch (error) {
        useOverlay('panel-refused')
        return
      }
      Promise.resolve(created).then((panel) => {
        htmlPanel = panel || null
        if (surface === 'overlay' || destroyed) destroyPanel()
        else applyPanelVisibility()
      }, () => useOverlay('panel-refused'))
    }

    function destroyPanel() {
      const panel = htmlPanel
      htmlPanel = null
      panelWindow = null
      if (panel && typeof panel.destroy === 'function') {
        try {
          Promise.resolve(panel.destroy()).catch(() => {})
        } catch (error) {}
      }
    }

    function applyPanelVisibility() {
      if (!htmlPanel) return
      const hide = !current
      if (hide === panelHidden) return
      panelHidden = hide
      try {
        if (hide && typeof htmlPanel.hide === 'function') htmlPanel.hide()
        if (!hide && typeof htmlPanel.show === 'function') htmlPanel.show()
      } catch (error) {}
    }

    function useOverlay(why) {
      if (destroyed || surface === 'overlay' || surface === 'panel') return
      if (panelTimer !== null) {
        cancelLater(panelTimer)
        panelTimer = null
      }
      surface = 'overlay'
      warn('the row is drawn over the chat (' + why + ')')
      destroyPanel()
      render()
    }

    function onWindowMessage(event) {
      const data = event && event.data
      if (!data || typeof data !== 'object' || data.type !== FROM_PANEL || data.nonce !== nonce) return
      if (destroyed) return
      // TalkJS may load the panel page again (a new frame) when the chat
      // redraws. Each load says ready; the newest one is the panel.
      if (data.action === 'ready') {
        if (surface === 'overlay' || !event.source) return
        panelWindow = event.source
        panelReadies += 1
        if (panelTimer !== null) {
          cancelLater(panelTimer)
          panelTimer = null
        }
        surface = 'panel'
        render()
        return
      }
      if (event.source !== panelWindow) return
      if (surface !== 'panel' || !panelWindow) return
      if (data.action === 'rendered') {
        recordShown(data.mode, typeof data.text === 'string' ? data.text.slice(0, 200) : '')
        return
      }
      onRowAction(data.action)
    }

    function recordShown(mode, shownText) {
      const kind = mode === 'suggest' || mode === 'sent' ? mode : 'default'
      shown.mode = kind
      shown.text = shownText
      shown.at = clock()
      if (!firstShownAt[kind]) firstShownAt[kind] = shown.at
    }

    /* ---------- DOM ---------- */

    function h(tag, attrs, children) {
      const node = doc.createElement(tag)
      for (const name of Object.keys(attrs || {})) {
        const value = attrs[name]
        if (value === false || value === null || value === undefined) continue
        if (name === 'text') node.textContent = value
        else node.setAttribute(name, value === true ? '' : String(value))
      }
      for (const child of children || []) {
        if (child === null || child === undefined || child === false) continue
        node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child)
      }
      return node
    }

    function icon(name) {
      const svgNs = 'http://www.w3.org/2000/svg'
      if (typeof doc.createElementNS !== 'function') return null
      const svg = doc.createElementNS(svgNs, 'svg')
      svg.setAttribute('class', 'ic')
      svg.setAttribute('viewBox', '0 0 24 24')
      svg.setAttribute('aria-hidden', 'true')
      svg.innerHTML = '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICON_PATHS[name] + '</g>'
      return svg
    }

    function ensureLayer() {
      if (layer || !doc || !container) return layer
      styleEl = h('style', { [STYLE_ATTRIBUTE]: true })
      styleEl.textContent = LAYER_CSS
      if (doc.head) doc.head.appendChild(styleEl)
      try {
        const view = doc.defaultView || win
        const position = view && typeof view.getComputedStyle === 'function' ? view.getComputedStyle(container).position : ''
        if (!position || position === 'static') container.style.position = 'relative'
      } catch (error) {}
      layer = h('div', { [LAYER_ATTRIBUTE]: true })
      container.appendChild(layer)
      layer.addEventListener('click', onLayerClick)
      measure()
      return layer
    }

    // Below the theme's two-column width the inbox shows one column: the
    // overlay row, the picker and the tip go full width (the picker as a
    // bottom sheet).
    function measure() {
      if (!layer) return
      const width = container && container.clientWidth ? container.clientWidth : 0
      if (layer.classList) layer.classList.toggle('scr-narrow', width > 0 && width < TWO_COLUMN_MIN_WIDTH)
    }

    function onLayerClick(event) {
      const target = event && event.target
      const button = target && typeof target.closest === 'function' ? target.closest('[data-a]') : null
      if (!button || !layer.contains(button)) return
      const action = button.getAttribute('data-a')
      if (overlayRow && overlayRow.contains(button)) {
        onRowAction(action)
        return
      }
      if (action === 'tip-got-it') {
        storageSet(storage, tipKey, '1')
        render()
      } else if (action === 'close') {
        closeDialog()
      }
    }

    function buildRow(view) {
      const row = h('div', { class: 'crt-row scr-overlay-row' + (view.mode === 'suggest' ? ' sug' : ''), 'data-starters-call-request-row': view.mode })
      if (view.mode === 'suggest') {
        row.appendChild(h('span', { class: 'text' }, [icon('cal'), h('b', { text: view.label }), view.proposed ? h('span', { class: 'soft', text: 'Not agreed yet' }) : null]))
        row.appendChild(h('button', { type: 'button', class: 'go', 'data-a': 'open-picker', text: 'Send call request' }))
        row.appendChild(h('button', { type: 'button', class: 'x', 'data-a': 'dismiss', 'aria-label': 'Dismiss', text: '×' }))
      } else if (view.mode === 'sent') {
        row.appendChild(h('span', { class: 'text sent' }, [icon('clock'), h('span', { class: 'long', text: 'Request sent for' }), ' ', h('b', { text: view.label })]))
        row.appendChild(h('button', { type: 'button', class: 'ghost first', 'data-a': 'change', text: 'Change' }))
        row.appendChild(h('button', { type: 'button', class: 'ghost', 'data-a': 'cancel', text: 'Cancel' }))
      } else {
        row.appendChild(h('button', { type: 'button', class: 'pill', 'data-a': 'open-picker' }, [icon('cal'), 'Send call request']))
      }
      return row
    }

    function renderOverlay(view) {
      const visible = surface === 'overlay' && view.mode !== 'hidden'
      if (!visible) {
        if (overlayRow) {
          overlayRow.remove()
          overlayRow = null
        }
        return
      }
      ensureLayer()
      if (!layer) return
      const row = buildRow(view)
      if (overlayRow) overlayRow.replaceWith(row)
      else layer.appendChild(row)
      overlayRow = row
      recordShown(view.mode, row.textContent)
    }

    function tipVisible(view) {
      return Boolean(current) && (surface === 'panel' || surface === 'overlay') && view.mode !== 'sent' &&
        !dialog && storageGet(storage, tipKey) !== '1'
    }

    function renderTip(view) {
      const show = tipVisible(view)
      if (!show) {
        if (tipEl) {
          tipEl.remove()
          tipEl = null
        }
        return
      }
      if (tipEl) return
      ensureLayer()
      if (!layer) return
      tipEl = h('div', { class: 'scr-tip', role: 'note', 'data-starters-call-request-tip': true }, [
        h('b', { text: 'New: send a call request' }),
        h('span', { text: 'Agreed on a time in chat? Send it here and the brand can book it in one click.' }),
        h('button', { type: 'button', 'data-a': 'tip-got-it', text: 'Got it' }),
      ])
      layer.appendChild(tipEl)
    }

    function render() {
      if (destroyed) return
      const view = currentView()
      applyPanelVisibility()
      if (surface === 'panel' && panelWindow && view.mode !== 'hidden') {
        try {
          panelWindow.postMessage({ type: TO_PANEL, nonce, view }, '*')
        } catch (error) {}
      }
      measure()
      renderOverlay(view)
      renderTip(view)
    }

    /* ---------- the row's buttons ---------- */

    function onRowAction(action) {
      if (!live() || !current) return
      const state = conversationState(current.conversationId)
      const view = viewFor(state)
      if (action === 'open-picker') {
        openPicker('send', view.mode === 'suggest' ? new Date(view.startUtc) : null)
      } else if (action === 'dismiss') {
        if (view.mode === 'suggest') {
          state.dismissed.add(view.startUtc)
          saveDismissed(state)
        }
        render()
      } else if (action === 'change') {
        const open = openRequest(state.cards, now(), state.sent, state.closed)
        if (!open) return render()
        openPicker('change', new Date(open.startUtc), open)
      } else if (action === 'cancel') {
        const open = openRequest(state.cards, now(), state.sent, state.closed)
        if (open) openCancel(open)
      }
    }

    /* ---------- the picker ---------- */

    function closeDialog() {
      if (!dialog) return
      const closing = dialog
      dialog = null
      closing.node.remove()
      render()
    }

    function reasonText(reason) {
      return reasons[reason] || reasons.unavailable || 'Something went wrong. Try again in a moment.'
    }

    function loadCallTypes() {
      if (callTypesState && callTypesState.callTypes) return Promise.resolve(callTypesState)
      if (callTypesRead) return callTypesRead
      callTypesRead = Promise.all(['free', 'paid'].map((type) => xano(SETTINGS_URLS[type], { method: 'GET', headers: {} }, SETTINGS_TIMEOUT_MS)))
        .then(([free, paid]) => {
          callTypesState = callTypesFrom({
            free: { ok: free.status === 200, status: free.status, data: free.data },
            paid: { ok: paid.status === 200, status: paid.status, data: paid.data },
          })
          return callTypesState
        })
        .catch(() => {
          callTypesState = { callTypes: null, reason: 'unavailable' }
          return callTypesState
        })
        .then((result) => {
          callTypesRead = null
          return result
        })
      return callTypesRead
    }

    function openDialog(node, kind) {
      closeDialog()
      ensureLayer()
      if (!layer) return null
      const shade = h('div', { class: 'scr-shade', 'data-starters-call-request-dialog': kind }, [h('div', { class: 'scr-scrim', 'data-a': 'close' }), node])
      layer.appendChild(shade)
      dialog = { kind, node: shade }
      renderTip(currentView())
      return shade
    }

    function openPicker(kind, initial, open) {
      if (!current) return
      const state = conversationState(current.conversationId)
      const values = initial ? inputValues(initial, starterTz) : { date: '', time: '' }
      const brandTz = brandTzOf(state, open)
      const dateInput = h('input', { type: 'date', value: values.date, 'data-starters-call-request-date': true, 'aria-label': 'Date' })
      const timeInput = h('input', { type: 'time', step: '900', value: values.time, 'data-starters-call-request-time': true, 'aria-label': 'Time' })
      dateInput.value = values.date
      timeInput.value = values.time
      const tzLine = h('div', { class: 'scr-tz' })
      const note = h('div', { class: 'scr-note', role: 'status', 'data-starters-call-request-note': true, hidden: true })
      const name = current.otherName || 'the brand'
      const send = h('button', { type: 'button', class: 'scr-send', 'data-starters-call-request-send': kind, disabled: true, text: kind === 'change' ? 'Send new time' : 'Send to ' + name })
      const box = h('div', { class: 'scr-box', role: 'dialog', 'aria-label': kind === 'change' ? 'Change the call time' : 'Send a call request' }, [
        h('div', { class: 'scr-title' }, [kind === 'change' ? 'Change the call time' : 'Send a call request', h('button', { type: 'button', class: 'scr-close', 'data-a': 'close', 'aria-label': 'Close', text: '×' })]),
        h('div', { class: 'scr-fields' }, [
          h('label', { class: 'scr-field' }, [h('span', { text: 'Date' }), dateInput]),
          h('label', { class: 'scr-field' }, [h('span', { text: 'Time · ' + city(starterTz) }), timeInput]),
        ]),
        tzLine,
        note,
        send,
      ])
      if (!openDialog(box, kind === 'change' ? 'change' : 'picker')) return
      const picker = dialog
      picker.sending = false
      picker.callTypes = null

      function setNote(message, info) {
        note.textContent = message || ''
        note.className = 'scr-note' + (info ? ' info' : '')
        if (message) note.removeAttribute('hidden')
        else note.setAttribute('hidden', '')
      }

      function start() {
        return fromInputs(dateInput.value, timeInput.value, starterTz)
      }

      function check() {
        const at = start()
        tzLine.textContent = at && brandTz !== starterTz ? (current.otherName || 'Brand') + ' sees ' + format(at, brandTz) + ' (' + city(brandTz) + ')' : ''
        send.disabled = picker.sending || !at || !picker.callTypes || !picker.callTypes.length
        picker.start = at
      }

      dateInput.addEventListener('input', () => {
        setNote('')
        check()
      })
      timeInput.addEventListener('input', () => {
        setNote('')
        check()
      })
      check()
      setNote('Checking your call settings…', true)
      loadCallTypes().then((result) => {
        if (dialog !== picker) return
        picker.callTypes = result.callTypes
        setNote(result.callTypes && result.callTypes.length ? '' : reasonText(result.reason))
        check()
      })

      send.addEventListener('click', async () => {
        const at = start()
        if (!at || picker.sending || !picker.callTypes || !picker.callTypes.length || !adapter) {
          if (!adapter) setNote(reasonText('unavailable'))
          return
        }
        picker.sending = true
        check()
        const conversationId = current.conversationId
        const input = { conversationId, startUtc: at.toISOString(), starterTz, brandTz, callTypes: picker.callTypes.slice() }
        let result
        try {
          result = kind === 'change' && open
            ? await adapter.change(Object.assign({ requestId: open.requestId }, input))
            : await adapter.send(input)
        } catch (error) {
          result = { ok: false, reason: 'unavailable' }
        }
        if (destroyed) return
        picker.sending = false
        picker.lastResult = result && result.ok ? 'ok' : (result && result.reason) || 'unavailable'
        if (!result || result.ok !== true || !result.request) {
          if (dialog === picker) {
            setNote((result && result.message) || reasonText(result && result.reason))
            check()
          }
          return
        }
        const state = conversationState(conversationId)
        if (kind === 'change' && open) state.closed.add(open.requestId)
        state.sent = Object.assign({}, result.request, { createdAt: now() })
        storageSet(storage, tipKey, '1')
        if (dialog === picker) closeDialog()
        else render()
      })
    }

    function openCancel(open) {
      const note = h('div', { class: 'scr-note', role: 'status', 'data-starters-call-request-note': true, hidden: true })
      const confirm = h('button', { type: 'button', class: 'scr-send', 'data-starters-call-request-cancel': true, text: 'Cancel request' })
      const box = h('div', { class: 'scr-box', role: 'dialog', 'aria-label': 'Cancel this call request' }, [
        h('div', { class: 'scr-title' }, ['Cancel this call request?', h('button', { type: 'button', class: 'scr-close', 'data-a': 'close', 'aria-label': 'Close', text: '×' })]),
        h('div', { class: 'scr-tz', text: 'The card greys out for both people.' }),
        note,
        h('div', { class: 'scr-actions' }, [h('button', { type: 'button', class: 'scr-send light', 'data-a': 'close', text: 'Keep it' }), confirm]),
      ])
      if (!openDialog(box, 'cancel')) return
      const own = dialog
      confirm.addEventListener('click', async () => {
        if (own.sending || !adapter || !current) return
        own.sending = true
        confirm.disabled = true
        const conversationId = current.conversationId
        let result
        try {
          result = await adapter.cancel({ conversationId, requestId: open.requestId })
        } catch (error) {
          result = { ok: false, reason: 'unavailable' }
        }
        if (destroyed) return
        own.sending = false
        confirm.disabled = false
        if (!result || result.ok !== true) {
          if (dialog === own) {
            note.textContent = (result && result.message) || reasonText(result && result.reason)
            note.removeAttribute('hidden')
          }
          return
        }
        conversationState(conversationId).closed.add(open.requestId)
        if (dialog === own) closeDialog()
        else render()
      })
    }

    function onKeydown(event) {
      if (event && event.key === 'Escape' && dialog) closeDialog()
    }

    function onResize() {
      if (!destroyed) measure()
    }

    /* ---------- lifecycle ---------- */

    function destroy() {
      if (destroyed) return
      destroyed = true
      unsubscribe()
      if (panelTimer !== null) {
        cancelLater(panelTimer)
        panelTimer = null
      }
      destroyPanel()
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup()
        } catch (error) {}
      }
      if (layer) layer.remove()
      if (styleEl) styleEl.remove()
      layer = null
      styleEl = null
      overlayRow = null
      tipEl = null
      dialog = null
    }

    function start() {
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('message', onWindowMessage)
        win.addEventListener('resize', onResize)
        cleanups.push(() => win.removeEventListener('message', onWindowMessage))
        cleanups.push(() => win.removeEventListener('resize', onResize))
      }
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('keydown', onKeydown)
        cleanups.push(() => doc.removeEventListener('keydown', onKeydown))
      }
      if (inbox && typeof inbox.onConversationSelected === 'function') {
        const subscriptionHandle = inbox.onConversationSelected((event) => select(event))
        if (subscriptionHandle && typeof subscriptionHandle.unsubscribe === 'function') {
          cleanups.push(() => subscriptionHandle.unsubscribe())
        }
      }
      const initial = typeof options.selection === 'function' ? options.selection() : null
      if (initial) select(initial)
    }

    function snapshot() {
      const view = currentView()
      const picker = dialog && (dialog.kind === 'picker' || dialog.kind === 'change') ? dialog : null
      const pickerNode = picker ? picker.node : null
      const field = (selector) => {
        const node = pickerNode && typeof pickerNode.querySelector === 'function' ? pickerNode.querySelector(selector) : null
        return node
      }
      const sendButton = field('[data-starters-call-request-send]')
      const noteNode = field('[data-starters-call-request-note]')
      return {
        installed: !destroyed,
        surface,
        panelReadies,
        conversationSelected: Boolean(current),
        view: { mode: view.mode, label: view.label || '', proposed: Boolean(view.proposed) },
        shown: { mode: shown.mode, text: shown.text, at: shown.at },
        firstShownAt: Object.assign({}, firstShownAt),
        tip: Boolean(tipEl),
        dialog: dialog ? dialog.kind : '',
        picker: picker ? {
          date: (field('[data-starters-call-request-date]') || {}).value || '',
          time: (field('[data-starters-call-request-time]') || {}).value || '',
          sendEnabled: Boolean(sendButton && !sendButton.disabled),
          note: noteNode && !noteNode.hasAttribute('hidden') ? String(noteNode.textContent || '') : '',
          lastResult: picker.lastResult || '',
        } : null,
        callTypes: callTypesState && callTypesState.callTypes ? callTypesState.callTypes.slice() : null,
        callTypesReason: callTypesState ? callTypesState.reason : '',
        readTime: Object.assign({}, stats),
        starterTz,
      }
    }

    start()
    return { destroy, snapshot, select, onRowAction, onWindowMessage, render }
  }

  /* ------------------------------ page entry ------------------------------ */

  let active = null

  /**
   * Called by v3/messages.js after the inbox is mounted, for Starter members
   * on the staging site or localhost. A second call (the page re-mounted)
   * replaces the first. Refuses any other host.
   * @param {{inbox, session, member, container, selection?: function, isCurrent?: function}} options
   */
  function install(options, env) {
    const win = (env && env.window) || global
    const host = win && win.location ? win.location.hostname : ''
    if (!hostAllowed(host)) return null
    if (active) active.destroy()
    active = null
    if (!options || !options.inbox || !options.member || !options.container) return null
    active = createController(options, env)
    return active
  }

  function snapshot() {
    return active ? active.snapshot() : null
  }

  const api = Object.freeze({
    install,
    snapshot,
    createController,
    hostAllowed,
    gate,
    mentionsTime,
    spot,
    format,
    inputValues,
    fromInputs,
    zonedToUtc,
    parts,
    city,
    readMessages,
    readAnswer,
    quoteSourceAt,
    textMatch,
    callTypesFrom,
    openRequest,
    rowView,
    panelUrl,
    selectionOf,
    READ_TIME_URL,
    SETTINGS_URLS,
    PANEL_FALLBACK_MS,
    PANEL_HEIGHT,
    FOLLOW_UPS,
    FALLBACK_CODES,
    TIP_KEY_PREFIX,
    DISMISSED_KEY_PREFIX,
    FROM_PANEL,
    TO_PANEL,
    PANEL_MARKER,
    LAYER_ATTRIBUTE,
    HOSTS,
  })

  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else if (!global.StartersMessagesCallRequest) {
    global.StartersMessagesCallRequest = Object.freeze({ install, snapshot })
  }
})(typeof window !== 'undefined' ? window : globalThis)
