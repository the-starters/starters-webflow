/**
 * Messages call request row (US-004).
 *
 * The Starter's "Send call request" row above the message box in /messages.
 * v3/messages.js loads this file (and v3/call-request-adapter.js, which it
 * needs) only for Starter (talent) members, and only when JP's switch says
 * call requests are on for them, then calls install() once the inbox is
 * mounted. Brands never get it. Wiring, data sources and the staging check:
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
 * - The text match suggests a time only when it knows whose clock it is on: a
 *   Brand's time needs the Brand's saved timezone (BRAND_TIMEZONE_URL, asked
 *   once per chat), and a message that names another clock ("5pm EST", "5pm
 *   your time") suggests nothing. The Starter picks the time then.
 * - The AI reads the chat only on the AI_HOSTS (staging). On the live site
 *   read-time is never called and the text match is the only source.
 * - A Starter who may not send (install's canSend: false) sees the row only for
 *   an open request, with Cancel and without Change, and for a booked call.
 * - Dismissing a suggestion (x) keeps that time hidden, across reloads, until
 *   a newer message brings a different time (mockup Q7).
 * - The picker (drawn over the chat) sends through
 *   window.StartersCallRequestAdapter and shows the adapter's reason inline.
 *   An open request from this Starter shows "Request sent", with Change
 *   (adapter.change) and Cancel (adapter.cancel). A booked card shows the
 *   booked call until it is over. A newer chat message that brings a
 *   different time turns the row back into a suggestion.
 * - The first-time tip (Q6) shows once per member.
 * - The look is Jerico's Figma file (see "the row's look" below), with the
 *   Figma icons from assets/call-request-row.
 *
 * It never sends a TalkJS message itself: the only write is the adapter's,
 * after the Starter presses Send.
 *
 * PostHog (US-007), through the adapter's trackAction, which keeps only the
 * allowed properties (role, call_types, status, source, hours_until_call):
 * call_request_suggestion_shown once per suggested time per conversation
 * when the row draws it, call_request_suggestion_dismissed on its x,
 * call_request_sent after the adapter reports a new request sent (not a
 * Change), and call_request_cancelled after it reports a cancel. Each goes
 * after the action's own work, and a missing or failing tracker changes
 * nothing.
 *
 * Diagnostics follow the shared staging-only console gate and name codes
 * only, never ids, times or message text.
 */
;(function (global) {
  'use strict'

  // Exact hosts, compared after lower-casing. window.STARTERS_DEBUG cannot
  // widen this: the row leads to a write as the member.
  const HOSTS = Object.freeze([
    'thestarters.com', 'www.thestarters.com', 'the-starters-3-0.webflow.io', 'localhost', '127.0.0.1',
  ])
  // Where the AI may read the chat. Not the live site: it starts with the text
  // match alone (JP, 2026-12-30), and the privacy text for AI is not written.
  const AI_HOSTS = Object.freeze(['the-starters-3-0.webflow.io', 'localhost', '127.0.0.1'])
  const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
  const READ_TIME_URL = XANO + '/api:2PphXxRT/talkjs/call-request/read-time/v3'
  // The timezone the Brand's browser last saved, for a Starter who can send, in
  // their own chat. { brand_tz: null } when there is none (JP, 2026-12-30).
  const BRAND_TIMEZONE_URL = XANO + '/api:tCpV3oqd/talkjs/call-request/brand-timezone/v3'
  // The Starter's own call settings (user_v3 auth). readiness.bookable says
  // whether that call type is offered right now.
  const SETTINGS_URLS = Object.freeze({
    free: XANO + '/api:tCpV3oqd/starter/free-call-settings/get/v3',
    paid: XANO + '/api:tCpV3oqd/starter/paid-call-settings/get/v3',
  })
  // Server mode: the Starter's own calendar grant, and the open slots the
  // booking calendar reads too. A Starter may read their own.
  const STARTER_URL = XANO + '/api:tCpV3oqd/starter/get_by_memberstack/v3'
  const AVAILABILITY_URL = XANO + '/api:tCpV3oqd/scheduler/get_availability/v3'
  // The most one availability read may span.
  const AVAILABILITY_SPAN_MS = 14 * 24 * 3600 * 1000
  // The Figma row (Starter states 11182:1774) is 64 px with a time in it.
  const PANEL_HEIGHT = 64
  // What the panel grows by while it holds the first-time tip: the 138 px tip
  // with 12 px above and below it.
  const TIP_ROOM = 162
  const TIP_TITLE = 'Send a call request'
  const TIP_TEXT = 'Agreed on a time in the chat? Send it here and the brand can book it from the chat.'
  const PANEL_FALLBACK_MS = 8000
  const READ_TIMEOUT_MS = 20000
  const SETTINGS_TIMEOUT_MS = 15000
  const BRAND_TIMEZONE_TIMEOUT_MS = 5000
  // A time this far back is over on every clock ("Thursday" can still move a
  // week), so nobody needs its timezone.
  const OVER_EVERYWHERE_MS = 9 * 24 * 3600 * 1000
  const FOLLOW_UPS = 3
  const TEXT_MATCH_MESSAGES = 6
  const DISMISSED_LIMIT = 20
  // read-time answers status none with one of these when the AI did not read
  // the chat. They mean "fall back to the text match", not "no time".
  const FALLBACK_CODES = Object.freeze(['cap_reached', 'ai_unavailable', 'switched_off', 'ai_error', 'ai_refused', 'ai_bad_answer'])
  // Call lengths are fixed per call type (v3/free-call-settings.js,
  // v3/paid-call-settings.js). A booked card without a known type counts as
  // the longer one, so the booked row never leaves before the call ends.
  const CALL_MINUTES = Object.freeze({ free: 30, paid: 60 })
  const CALL_TYPE_NAMES = Object.freeze({ free: 'Free Call', paid: 'Paid Call' })
  // Where a Starter connects a calendar: the Calendar section of the Starter
  // dashboard (v3/scheduling-availability-section.js). Same origin.
  const CALENDAR_PAGE = '/starter-dashboard'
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
  // US-007: the row's PostHog events (the adapter's ANALYTICS_EVENTS).
  const TRACK_EVENTS = Object.freeze({
    shown: 'call_request_suggestion_shown',
    dismissed: 'call_request_suggestion_dismissed',
    sent: 'call_request_sent',
    cancelled: 'call_request_cancelled',
  })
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
      // `weekday`: the day is today only because its weekday was named, so
      // spot() may still move it to next week.
      return Object.assign(addDays(today.y, today.mo, today.d, ahead), { weekday: ahead === 0 })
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
    const passed = clock.h * 60 + clock.mi <= today.h * 60 + today.mi
    let target = day
    if (!target) {
      target = { y: today.y, mo: today.mo, d: today.d }
      if (passed) target = addDays(today.y, today.mo, today.d, 1)
    } else if (day.weekday && passed) {
      // "Thursday at 5pm" sent on a Thursday after 5 PM means next Thursday,
      // as in read-time's own rule. "Today at 5pm" and a date stay where they are.
      target = addDays(today.y, today.mo, today.d, 7)
    }
    return zonedToUtc(target.y, target.mo, target.d, clock.h, clock.mi, tz)
  }

  // The clocks people name in a chat, each with one zone that keeps it. Daylight
  // names share a line with the standard ones: people write EST all year.
  const NAMED_CLOCKS = (() => {
    const lines = {
      'America/New_York': 'est edt et eastern',
      'America/Chicago': 'cst cdt ct central',
      'America/Denver': 'mst mdt mt mountain',
      'America/Los_Angeles': 'pst pdt pt pacific',
      'America/Sao_Paulo': 'brt',
      UTC: 'utc gmt',
      'Europe/London': 'bst uk british',
      'Europe/Berlin': 'cet cest',
      'Europe/Athens': 'eet eest',
      'Europe/Moscow': 'msk',
      'Africa/Johannesburg': 'sast',
      'Africa/Nairobi': 'eat',
      'Asia/Dubai': 'gst',
      'Asia/Karachi': 'pkt',
      'Asia/Kolkata': 'ist indian india',
      'Asia/Singapore': 'sgt',
      'Asia/Hong_Kong': 'hkt',
      'Asia/Manila': 'pht philippine philippines ph',
      'Asia/Tokyo': 'jst',
      'Asia/Seoul': 'kst',
      'Australia/Sydney': 'aest aedt',
      'Pacific/Auckland': 'nzst nzdt',
    }
    const clocks = new Map()
    for (const zone of Object.keys(lines)) for (const name of lines[zone].split(' ')) clocks.set(name, zone)
    return clocks
  })()
  // These are words too, so they count only right after a clock time ("5pm
  // eastern") or before "time" ("eastern time").
  const CLOCKS_THAT_ARE_WORDS = new Set(['eastern', 'central', 'mountain', 'pacific', 'uk', 'british', 'eat', 'indian', 'india', 'philippine', 'philippines', 'ph'])
  // "<word> time" that is no place: "any time", "my time", "a good time".
  const NOT_A_PLACE = new Set(('a an any some what which that this the same first next last new another other every no my our his her ' +
    'in on of at for is it and or if good great best better right perfect ideal free full part long more much enough spare extra ' +
    'call meeting start end lead real one little short works work ok okay fine then there here')
    .split(' '))

  function isClockWord(token) {
    return /^\d+$/.test(token) || ['am', 'pm', 'noon', 'midday'].includes(token)
  }

  // Does the message put its time on another clock than `tz`? "5pm EST" from a
  // Starter in New York does not; "5pm London time" from one in Dubai does, and
  // so does "your time". Zones are compared by their clock at that moment, so
  // any zone that shows the same time is the same.
  function namesOtherClock(message, at, tz) {
    // "p.m." is one word here, as "pm" is.
    const tokens = String(message || '').toLowerCase().replace(/\b([ap])\.\s?m\b\.?/g, '$1m').match(/[a-z]+|\d+/g) || []
    const other = (zone) => offsetMs(at, zone) !== offsetMs(at, tz)
    const home = city(tz).toLowerCase()
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]
      if (NAMED_CLOCKS.has(token) && (!CLOCKS_THAT_ARE_WORDS.has(token) || (i > 0 && isClockWord(tokens[i - 1])))) {
        if (other(NAMED_CLOCKS.get(token))) return true
        continue
      }
      if (token !== 'time' && token !== 'timezone') continue
      let last = i - 1
      while (last > 0 && ['local', 'standard', 'daylight', 'summer'].includes(tokens[last])) last -= 1
      if (last < 0) continue
      const word = tokens[last]
      if (word === 'your' || word === 'ur') {
        // "Thanks for your time" names no clock.
        if (!(last > 0 && ['for', 'of', 'take', 'taking', 'value', 'respect', 'appreciate', 'waste', 'worth'].includes(tokens[last - 1]))) return true
        continue
      }
      if (NAMED_CLOCKS.has(word)) {
        if (other(NAMED_CLOCKS.get(word))) return true
        continue
      }
      // A place: up to three words between the clock time and "time".
      const place = []
      for (let k = last; k >= 0 && place.length < 4 && !isClockWord(tokens[k]) && !NOT_A_PLACE.has(tokens[k]); k -= 1) place.unshift(tokens[k])
      const start = last - place.length
      if (!place.length || place.length > 3 || start < 0 || !(isClockWord(tokens[start]) || tokens[start] === 'in')) continue
      if (place.join(' ') !== home) return true
    }
    return false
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

  function aiAllowed(hostname) {
    return AI_HOSTS.includes(String(hostname || '').toLowerCase())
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
  // messages (newest first, no system messages, no call request cards),
  // this Starter's call request cards (newest first), and the ids of their
  // requests that are no longer open, whatever the status is called.
  function readMessages(list, myId, parseCard) {
    const chat = []
    const cards = []
    const ended = []
    for (const message of Array.isArray(list) ? list : []) {
      if (!message || typeof message !== 'object') continue
      const senderId = message.sender && typeof message.sender.id === 'string' ? message.sender.id : ''
      const createdAt = typeof message.createdAt === 'number' ? message.createdAt : 0
      const custom = message.custom && typeof message.custom === 'object' ? message.custom : null
      if (custom && custom.type === 'call_request') {
        if (!senderId || senderId !== myId) continue
        const card = typeof parseCard === 'function' ? parseCard(custom) : null
        if (card) cards.push(Object.assign({}, card, { messageId: String(message.id || ''), createdAt }))
        // TalkJS custom data holds strings only.
        const { requestId, status } = custom
        if (requestId && status && status !== 'open') ended.push(requestId)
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
    return { chat, cards, ended }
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

  // The newest of the last few chat messages that has a time in it. Whether a
  // message has one does not depend on the timezone.
  function newestTime(chat) {
    return chat.slice(0, TEXT_MATCH_MESSAGES).find((message) => spot(message.text, message.createdAt, 'UTC')) || null
  }

  // The staging test's text match: the newest date and time in the last few
  // chat messages, read in its sender's timezone. Null when that timezone is
  // unknown ('') or the message names another clock: a wrong time is worse
  // than no suggestion (JP and Kaeser, 2026-12-30). An older message's time is
  // no answer either, because the newer one replaced it.
  function textMatch(chat, starterTz, brandTz) {
    const message = newestTime(chat)
    const tz = message ? (message.mine ? starterTz : brandTz) : ''
    if (!tz) return null
    const at = spot(message.text, message.createdAt, tz)
    if (namesOtherClock(message.text, at, tz)) return null
    return { at, sourceAt: message.createdAt, status: 'match', timezone: '' }
  }

  // Would the Brand's timezone give the text match a time? Only for a time the
  // Brand wrote that can still be ahead.
  function needsBrandTimezone(chat, now) {
    const message = newestTime(chat)
    return Boolean(message) && !message.mine &&
      spot(message.text, message.createdAt, 'UTC').getTime() + OVER_EVERYWHERE_MS > now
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

  // The Starter's longest active call service, from the same two reads. JP's
  // backend refuses a start the longest one does not fit, so its open slots
  // are the times that can be sent. null when there is none.
  function longestService(reads) {
    let longest = null
    for (const type of ['free', 'paid']) {
      const data = reads && reads[type] && reads[type].ok ? reads[type].data : null
      for (const service of data && Array.isArray(data.services) ? data.services : []) {
        if (!service || service.active !== true || !service.config_id) continue
        const minutes = Number(service.duration_minutes || service.duration)
        if (minutes > 0 && (!longest || minutes > longest.minutes)) longest = { configId: String(service.config_id), minutes }
      }
    }
    return longest
  }

  // The Starter's open request: the newest card from them that is open and
  // still bookable, or the request this page just sent, until its card shows
  // up in the chat. `closed` holds the requests that have ended: here, or by
  // their card's status.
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

  // The Starter's booked call that has not ended yet: the newest card from
  // them with status booked whose start plus the call length is still ahead
  // (Figma G: the row keeps the call in view until it is over).
  function bookedCall(cards, now) {
    for (const card of cards || []) {
      if (card.status !== 'booked') continue
      const start = Date.parse(card.startUtc)
      const minutes = CALL_MINUTES[card.callType] || CALL_MINUTES.paid
      if (Number.isFinite(start) && start + minutes * 60000 > now) return card
    }
    return null
  }

  /**
   * What the row shows. `suggestion` is { at: Date, sourceAt, status } (the
   * AI's or the text match's time and when the message that settled it was
   * sent). A suggestion shows unless it is past, dismissed, or the open
   * request's (or booked call's) own time; with an open request or a booked
   * call it shows only when the message behind it is newer than that card.
   * Then the open request, then the booked call, then the plain button.
   */
  function rowView({ now, suggestion, dismissed, open, booked, starterTz }) {
    const anchor = open || booked || null
    const usable = suggestion && suggestion.at instanceof Date &&
      suggestion.at.getTime() > now &&
      !(dismissed && dismissed.has(suggestion.at.toISOString())) &&
      !(open && Date.parse(open.startUtc) === suggestion.at.getTime()) &&
      !(booked && Date.parse(booked.startUtc) === suggestion.at.getTime())
    if (usable && (!anchor || suggestion.sourceAt > anchor.createdAt)) {
      return {
        mode: 'suggest',
        label: format(suggestion.at, starterTz),
        startUtc: suggestion.at.toISOString(),
        proposed: suggestion.status === 'proposed',
      }
    }
    if (open) return { mode: 'sent', label: format(new Date(open.startUtc), starterTz), startUtc: new Date(open.startUtc).toISOString() }
    if (booked) {
      return {
        mode: 'booked',
        label: format(new Date(booked.startUtc), starterTz),
        startUtc: new Date(booked.startUtc).toISOString(),
        callType: CALL_TYPE_NAMES[booked.callType] ? booked.callType : '',
        pending: booked.bookingState === 'pending',
      }
    }
    return { mode: 'default' }
  }

  /* ------------------------------ the row's look ------------------------------ */
  // Jerico's Figma file QPZC8rJROId5dr19xKosjq: Starter states 11182:1774
  // (rows A, B, E, G), Desktop 11180:1592 (picker), Mobile 11181:1651 (row and
  // bottom sheet), First-time tip 11184:1818. The site's colours: black-olive
  // #1E211E, olive #434B43, silver #EEE, sunny-melon #EFFBA8, lime #81D187,
  // disabled #E4E4E4 / #CCCDCC.

  // The exact Figma icons, as exported (assets/call-request-row/*.svg). The
  // panel page and the overlay draw them as CSS backgrounds at their own size,
  // so no SVG markup is ever built in the DOM.
  const ICONS = Object.freeze({
    cal12: "<svg preserveAspectRatio=\"none\" overflow=\"visible\" style=\"display: block;\" width=\"12\" height=\"12\" viewBox=\"0 0 12 12\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n<g id=\"Icon/Cal\" clip-path=\"url(#clip0_0_23)\">\n<path id=\"Union\" d=\"M3.42857 1.71429H8.57143V0H10.2857V1.71429H12V12H0V1.71429H1.71429V0H3.42857V1.71429ZM1.99721 10.0028H10.0028V5.42578H1.99721V10.0028Z\" fill-rule=\"evenodd\" clip-rule=\"evenodd\" fill=\"#1E211E\"/>\n</g>\n<defs>\n<clipPath id=\"clip0_0_23\">\n<rect width=\"12\" height=\"12\" fill=\"white\"/>\n</clipPath>\n</defs>\n</svg>\n",
    cal20: "<svg preserveAspectRatio=\"none\" overflow=\"visible\" style=\"display: block;\" width=\"20\" height=\"20\" viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n<g id=\"Icon/cal\">\n<path id=\"Vector\" d=\"M4.58333 4.16667H15.4167C16.3371 4.16667 17.0833 4.91286 17.0833 5.83333V15.4167C17.0833 16.3371 16.3371 17.0833 15.4167 17.0833H4.58333C3.66286 17.0833 2.91667 16.3371 2.91667 15.4167V5.83333C2.91667 4.91286 3.66286 4.16667 4.58333 4.16667Z\" stroke-width=\"1.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"white\"/>\n<path id=\"Vector_2\" d=\"M2.91667 8.33333H17.0833M6.66667 2.5V5.83333M13.3333 2.5V5.83333\" stroke-width=\"1.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"white\"/>\n</g>\n</svg>\n",
    x20: "<svg preserveAspectRatio=\"none\" overflow=\"visible\" style=\"display: block;\" width=\"20\" height=\"20\" viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n<g id=\"Icon/x\">\n<path id=\"Vector\" d=\"M5.41667 5.41667L14.5833 14.5833M14.5833 5.41667L5.41667 14.5833\" stroke-width=\"1.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#434B43\"/>\n</g>\n</svg>\n",
    clock20: "<svg preserveAspectRatio=\"none\" overflow=\"visible\" style=\"display: block;\" width=\"20\" height=\"20\" viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n<g id=\"Icon/clock\">\n<path id=\"Vector\" d=\"M17.0833 10C17.0833 13.912 13.912 17.0833 10 17.0833C6.08798 17.0833 2.91667 13.912 2.91667 10C2.91667 6.08798 6.08798 2.91667 10 2.91667C13.912 2.91667 17.0833 6.08798 17.0833 10Z\" stroke-width=\"1.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#1E211E\"/>\n<path id=\"Vector_2\" d=\"M10 6.25V10L12.5 11.6667\" stroke-width=\"1.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#1E211E\"/>\n</g>\n</svg>\n",
    calok20: "<svg preserveAspectRatio=\"none\" overflow=\"visible\" style=\"display: block;\" width=\"20\" height=\"20\" viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n<g id=\"Icon/calok\">\n<path id=\"Vector\" d=\"M4.58333 4.16667H15.4167C16.3371 4.16667 17.0833 4.91286 17.0833 5.83333V15.4167C17.0833 16.3371 16.3371 17.0833 15.4167 17.0833H4.58333C3.66286 17.0833 2.91667 16.3371 2.91667 15.4167V5.83333C2.91667 4.91286 3.66286 4.16667 4.58333 4.16667Z\" stroke-width=\"1.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#1E211E\"/>\n<path id=\"Vector_2\" d=\"M2.91667 8.33333H17.0833M6.66667 2.5V5.83333M13.3333 2.5V5.83333M7.5 12.5L9.16667 14.1667L12.5 10.8333\" stroke-width=\"1.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#1E211E\"/>\n</g>\n</svg>\n",
    globe14: "<svg preserveAspectRatio=\"none\" overflow=\"visible\" style=\"display: block;\" width=\"14\" height=\"14\" viewBox=\"0 0 14 14\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n<g id=\"Icon/globe\">\n<path id=\"Vector\" d=\"M11.9583 7C11.9583 9.73841 9.73841 11.9583 7 11.9583C4.26159 11.9583 2.04167 9.73841 2.04167 7C2.04167 4.26159 4.26159 2.04167 7 2.04167C9.73841 2.04167 11.9583 4.26159 11.9583 7Z\" stroke-width=\"0.875\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#434B43\"/>\n<path id=\"Vector_2\" d=\"M2.04167 7H11.9583M7 2.04167C8.34167 3.44167 8.98333 5.075 8.98333 7C8.98333 8.925 8.34167 10.5583 7 11.9583C5.65833 10.5583 5.01667 8.925 5.01667 7C5.01667 5.075 5.65833 3.44167 7 2.04167Z\" stroke-width=\"0.875\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#434B43\"/>\n</g>\n</svg>\n",
    down16: "<svg preserveAspectRatio=\"none\" overflow=\"visible\" style=\"display: block;\" width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n<g id=\"Icon/down\">\n<path id=\"Vector\" d=\"M4.33333 6.33333L8 10L11.6667 6.33333\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#434B43\"/>\n</g>\n</svg>\n",
  })
  // Each icon's file and its own size in px.
  const ICON_FILES = Object.freeze({
    cal12: ['cal12.svg', 12], cal20: ['cal20-white.svg', 20], x20: ['x20.svg', 20], clock20: ['clock20.svg', 20],
    calok20: ['calok20.svg', 20], globe14: ['globe14.svg', 14], down16: ['down16.svg', 16],
  })

  function iconUrl(name) {
    return 'url("data:image/svg+xml,' + encodeURIComponent(ICONS[name]) + '")'
  }

  const FONT = 'font-family:Inter,-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif'
  // Elevated surfaces (the picker, the drawn-over row): the Figma picker's shadow.
  const SHADOW = 'box-shadow:0 2px 3px rgba(30,33,30,.06),0 16px 20px rgba(30,33,30,.14)'

  const ICON_CSS = '.ico{display:inline-block;flex:none;background-repeat:no-repeat;background-position:center}' +
    Object.keys(ICON_FILES).map((name) => {
      const size = ICON_FILES[name][1]
      return '.i-' + name + '{width:' + size + 'px;height:' + size + 'px;background-image:' + iconUrl(name) + '}'
    }).join('')

  // One stylesheet for the panel page and the drawn-over row.
  const ROW_CSS =
    '.crt-row{height:' + PANEL_HEIGHT + 'px;display:flex;align-items:center;gap:12px;padding:10px 16px;border-top:2px solid #EEE;background:#fff;' +
    FONT + ';font-size:14px;line-height:1.7;letter-spacing:0;color:#1E211E;box-sizing:border-box}' +
    '.crt-row *{box-sizing:border-box}' +
    // B: a time spotted in the chat turns the row sunny-melon.
    '.crt-row.sug{background:#EFFBA8}' +
    '.crt-row button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer}' +
    // A: "Agreed on a time?" and the small outline button. Figma's leading is
    // 1; 1.3 keeps the "g" from being cut by the ellipsis' overflow clip.
    '.crt-row .ask{flex:1 1 auto;min-width:0;font-size:16px;font-weight:500;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    // Figma's small button is 30 px with its 1.25 px border inside: fixed
    // height, and 12 px sides less the border.
    '.crt-row .btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 10.75px;border:1.25px solid #1E211E;border-radius:4px;font-size:13px;font-weight:500;line-height:.9;white-space:nowrap}' +
    '.crt-row .btn.primary{background:#1E211E;color:#fff}' +
    '.crt-row .btn.primary:hover{background:#404040;border-color:#404040}' +
    '.crt-row .btn.outline{background:transparent;color:#1E211E}' +
    '.crt-row .btn.outline:hover{background:#1E211E;color:#fff}' +
    '.crt-row .btn.outline:hover .i-cal12{filter:invert(1)}' +
    // B, E, G: the 36 px icon box and the two-line text.
    '.crt-row .wrap{flex:none;width:36px;height:36px;border-radius:4px;display:flex;align-items:center;justify-content:center;background:#EEE}' +
    '.crt-row.sug .wrap{background:#434B43}' +
    '.crt-row .wrap.ok{background:#81D187}' +
    '.crt-row .info{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;line-height:1.7;white-space:nowrap}' +
    '.crt-row .info .k,.crt-row .info b{display:block;overflow:hidden;text-overflow:ellipsis}' +
    '.crt-row .info .k{font-size:12px;font-weight:400;color:#434B43}' +
    '.crt-row .info b{font-size:14px;font-weight:600;color:#1E211E}' +
    '.crt-row .x{flex:none;width:32px;height:32px;border-radius:4px;display:flex;align-items:center;justify-content:center}' +
    '.crt-row .short{display:none}' +
    // Mobile (11181:1651): 12 px sides, the 32 px clock box, and "Send" to fit.
    // Request sent shows only Change, as Figma E does, so the time reads in
    // full; Cancel is in the Change sheet there.
    '@media (max-width:420px){.crt-row{padding:8px 12px}.crt-row .wrap.clock{width:32px;height:32px}.crt-row .full{display:none}.crt-row .short{display:inline}.crt-row .btn.cancel{display:none}}'

  // First-time tip 11184:1818, the same in the panel page and over the chat.
  // 11184:1850 is 138 px: 14 + title 28 + 6 + two 20 px lines + 6 + Got it 30 + 14.
  const TIP_CSS =
    '.scr-tip{background:#434B43;color:#fff;border-radius:4px;padding:14px 16px;display:flex;flex-direction:column;gap:6px;pointer-events:auto}' +
    '.scr-tip-title{display:flex;align-items:center;gap:8px;height:28px;font-size:14px;font-weight:600;line-height:24px}' +
    '.scr-tip-new{padding:4px 6px;border-radius:3px;background:#fff;color:#1E211E;font-size:12px;font-weight:700;line-height:20px}' +
    '.scr-tip-body{font-size:12px;line-height:20px;color:#fff}' +
    '.scr-tip-ok{width:100%;height:30px;padding:0 10.75px;border:1.25px solid #EFFBA8;border-radius:4px;background:#EFFBA8;color:#1E211E;font-size:13px;font-weight:500;line-height:.9;cursor:pointer}'
  // In the panel page the tip has its own room above the row, 12 px in on
  // every side. A panel that did not grow shows the row alone.
  const TIP_ROOM_CSS =
    '.tip-room{height:' + TIP_ROOM + 'px;padding:12px;background:#fff;' + FONT + ';font-size:14px;line-height:1.7;letter-spacing:0;box-sizing:border-box}' +
    '.tip-room[hidden]{display:none}' +
    '.tip-room *{box-sizing:border-box}' +
    '.tip-room button{font:inherit}' +
    TIP_CSS.replace(/(^|\})\./g, '$1.tip-room .') +
    '.tip-room .scr-tip{width:416px;max-width:100%}' +
    '@media (max-height:' + (PANEL_HEIGHT + TIP_ROOM - 1) + 'px){.tip-room{display:none}}'

  /**
   * The panel page's script. Serialized into the data: URL, so it must not
   * use anything outside its own body. It posts the Starter's clicks to the
   * top window and draws whatever view the top window sends back. The nonce
   * ties both directions to this one panel. Every value from the view goes
   * through esc(); the rest is fixed markup.
   */
  function panelMain(nonce, fromType, toType) {
    var row = document.getElementById('row')
    var tip = document.getElementById('tip')
    var KINDS = { free: 'Free Call', paid: 'Paid Call' }
    function esc(value) {
      return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
      })
    }
    function icon(name) {
      return '<span class="ico i-' + name + '" aria-hidden="true"></span>'
    }
    function info(key, label) {
      return '<span class="info"><span class="k">' + esc(key) + '</span><b>' + esc(label) + '</b></span>'
    }
    function post(message) {
      message.type = fromType
      message.nonce = nonce
      try {
        window.top.postMessage(message, '*')
      } catch (error) {}
    }
    // room: the panel is tall enough for the tip. withTip: show it there.
    // Room without the tip (the picker is open) keeps the row where it was.
    function render(view, room, withTip) {
      view = view || { mode: 'default' }
      tip.hidden = !room
      tip.style.visibility = withTip ? '' : 'hidden'
      row.className = 'crt-row' + (view.mode === 'suggest' ? ' sug' : '')
      if (view.mode === 'suggest') {
        row.innerHTML = '<span class="wrap">' + icon('cal20') + '</span>' +
          info(view.proposed ? 'From the chat · not agreed yet' : 'From the chat', view.label) +
          '<button type="button" class="btn primary" data-a="open-picker"><span class="full">Send call request</span><span class="short">Send</span></button>' +
          '<button type="button" class="x" data-a="dismiss" aria-label="Dismiss">' + icon('x20') + '</button>'
      } else if (view.mode === 'sent') {
        row.innerHTML = '<span class="wrap clock">' + icon('clock20') + '</span>' + info('Request sent', view.label) +
          // Without Change there is no sheet to cancel from, so Cancel stays
          // on the row at every width (.cancel hides it on a phone).
          (view.canChange === false
            ? '<button type="button" class="btn outline" data-a="cancel">Cancel</button>'
            : '<button type="button" class="btn outline" data-a="change">Change</button>' +
              '<button type="button" class="btn outline cancel" data-a="cancel">Cancel</button>')
      } else if (view.mode === 'booked' && view.pending) {
        // The Brand booked it and the Starter still has to say yes: the
        // card's own words, not "Call booked".
        row.innerHTML = '<span class="wrap clock">' + icon('clock20') + '</span>' + info('Waiting for you to confirm', view.label)
      } else if (view.mode === 'booked') {
        row.innerHTML = '<span class="wrap ok">' + icon('calok20') + '</span>' +
          info(KINDS[view.callType] ? 'Call booked · ' + KINDS[view.callType] : 'Call booked', view.label)
      } else {
        row.innerHTML = '<span class="ask">Agreed on a time?</span>' +
          '<button type="button" class="btn outline" data-a="open-picker">Send call request' + icon('cal12') + '</button>'
      }
      var mode = view.mode === 'suggest' || view.mode === 'sent' || view.mode === 'booked' ? view.mode : 'default'
      post({ action: 'rendered', mode: mode, text: row.textContent })
    }
    function onClick(event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-a]') : null
      if (button) post({ action: button.getAttribute('data-a') })
    }
    row.addEventListener('click', onClick)
    tip.addEventListener('click', onClick)
    // TalkJS can give the panel frame more width than it shows (the theme's
    // panel padding), which would hide the row's right end. Fit the row and
    // the tip to the part of the frame that is actually on screen.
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
        row.style.width = tip.style.width = entry.isIntersecting && seen > 120 && seen < full - 1 ? Math.floor(seen) + 'px' : ''
      }, { threshold: steps }).observe(probe)
    }
    window.addEventListener('message', function (event) {
      if (event.source !== window.top) return
      var data = event.data
      if (!data || data.type !== toType || data.nonce !== nonce) return
      render(data.view, data.room === true, data.tip === true)
    })
    render({ mode: 'default' }, false, false)
    post({ action: 'ready' })
  }

  function panelUrl(nonce) {
    const script = '(' + panelMain.toString() + ')(' +
      [nonce, FROM_PANEL, TO_PANEL].map((value) => JSON.stringify(value)).join(',') + ')'
    const html = '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta name="' + PANEL_MARKER + '" content="1">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>html,body{margin:0;padding:0;height:100%;overflow:hidden;background:#fff}' + ROW_CSS + ICON_CSS + TIP_ROOM_CSS + '</style></head>' +
      '<body><div class="tip-room" id="tip" hidden><div class="scr-tip" role="note" data-starters-call-request-tip>' +
      '<div class="scr-tip-title"><span class="scr-tip-new">New</span><span>' + TIP_TITLE + '</span></div>' +
      '<div class="scr-tip-body">' + TIP_TEXT + '</div>' +
      '<button type="button" class="scr-tip-ok" data-a="tip-got-it">Got it</button></div></div>' +
      '<div class="crt-row" id="row"></div><script>' + script.replace(/<\/script/gi, '<\\/script') + '<\/script></body></html>'
    return 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
  }

  // The drawn-over row, the picker and the tip, drawn by this page over the chat.
  const L = '[' + LAYER_ATTRIBUTE + ']'
  const LAYER_CSS =
    L + '{position:absolute;inset:0;pointer-events:none;z-index:5;' + FONT + ';font-size:14px;line-height:1.7;letter-spacing:0;color:#1E211E}' +
    L + ' *{box-sizing:border-box}' +
    L + ' button,' + L + ' input,' + L + ' a{font:inherit;color:inherit}' +
    ROW_CSS.replace(/\.crt-row/g, L + ' .crt-row') +
    ICON_CSS.replace(/(^|\})\./g, '$1' + L + ' .') +
    // Anchored to the right, where the chat column always is: the 3.0 inbox
    // shows the conversation list on the left from a 645 px wide frame up.
    // The chat column is about 62% of a two-column inbox; the row spans it,
    // 16 px in from each side, like the Figma row across the chat.
    L + ' .crt-row.scr-overlay-row{position:absolute;right:16px;bottom:96px;width:calc(62% - 32px);border:1px solid #EEE;border-radius:4px;' + SHADOW + ';pointer-events:auto}' +
    L + ' .scr-shade{position:absolute;inset:0;pointer-events:auto}' +
    // Desktop (11180:1592) has no dimming; the clear scrim still closes the picker.
    L + ' .scr-scrim{position:absolute;inset:0;background:transparent}' +
    // Desktop picker 11180:1825: 384 px, 16 px into the chat column, on top of the row.
    L + ' .scr-box{position:absolute;right:max(16px,calc(62% - 400px));bottom:160px;width:384px;max-width:calc(100% - 32px);background:#fff;border:1px solid #EEE;border-radius:4px;padding:20px;' + SHADOW + ';display:flex;flex-direction:column;gap:14px}' +
    L + ' .scr-grab{display:none;align-self:center;flex:none;width:40px;height:5px;border-radius:3px;background:#EEE}' +
    L + ' .scr-title{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:18px;font-weight:600;line-height:1}' +
    L + ' .scr-close{flex:none;width:32px;height:32px;padding:0;border:0;border-radius:4px;background:transparent;display:flex;align-items:center;justify-content:center;cursor:pointer}' +
    L + ' .scr-fields{display:flex;gap:8px}' +
    L + ' .scr-field{flex:1 1 0;min-width:0;display:flex;flex-direction:column;padding:8px 14px;background:#EEE;border:1.25px solid #EEE;border-radius:4px;cursor:pointer}' +
    L + ' .scr-field:focus-within{background:#fff;border-color:#1E211E}' +
    L + ' .scr-field span{font-size:12px;font-weight:400;line-height:1.7;color:#434B43;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    L + ' .scr-field input,' + L + ' .scr-field select{width:100%;min-width:0;margin:0;padding:0;border:0;outline:0;background:transparent;font-size:16px;font-weight:500;line-height:1;color:#1E211E}' +
    // The list of open times (server mode) looks like the time field.
    L + ' .scr-field select{height:19px;padding-right:20px;appearance:none;-webkit-appearance:none;font-family:inherit;cursor:pointer;background:' + iconUrl('down16') + ' right center no-repeat}' +
    // The field's own picker button wears the Figma chevron (Chrome, Edge).
    L + ' .scr-field input::-webkit-calendar-picker-indicator{width:16px;height:16px;margin:0 0 0 4px;padding:0;opacity:1;cursor:pointer;background:' + iconUrl('down16') + ' center no-repeat}' +
    L + ' .scr-tz{display:flex;align-items:center;gap:8px;font-size:13px;line-height:1.7;color:#434B43}' +
    L + ' .scr-tz b{font-size:12px;font-weight:700;color:#1E211E}' +
    L + ' .scr-strip{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:4px;background:#EEE;font-size:14px;line-height:1.7;color:#1E211E}' +
    L + ' .scr-link{display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 10.75px;border:1.25px solid #1E211E;border-radius:4px;background:#1E211E;color:#fff;font-size:13px;font-weight:500;line-height:.9;text-decoration:none;white-space:nowrap;cursor:pointer}' +
    L + ' .scr-note{padding:10px 12px;border-radius:4px;background:#EEE;font-size:13px;font-weight:500;line-height:1.7;color:#DD5555}' +
    L + ' .scr-note.info{padding:0;background:transparent;font-weight:400;color:#434B43}' +
    L + ' .scr-help,' + L + ' .scr-text{font-size:12px;line-height:1.7;color:#434B43}' +
    L + ' .scr-text{font-size:14px}' +
    L + ' .scr-tz[hidden],' + L + ' .scr-strip[hidden],' + L + ' .scr-note[hidden],' + L + ' .scr-help[hidden]{display:none}' +
    // Figma's default button: 46 px (42 on a phone) with the border inside.
    L + ' .scr-send{display:flex;align-items:center;justify-content:center;width:100%;height:46px;padding:0 18.75px;border:1.25px solid #1E211E;border-radius:4px;background:#1E211E;color:#fff;font-size:14px;font-weight:700;line-height:1;letter-spacing:.28px;text-transform:uppercase;cursor:pointer}' +
    L + ' .scr-send:hover{background:#404040;border-color:#404040}' +
    L + ' .scr-send:disabled{background:#E4E4E4;border-color:#E4E4E4;color:#CCCDCC;cursor:default}' +
    L + ' .scr-actions{display:flex;gap:8px}' +
    L + ' .scr-actions .scr-send.light{background:transparent;color:#1E211E;border-color:#1E211E}' +
    L + ' .scr-actions .scr-send.light:hover{background:#1E211E;color:#fff}' +
    // The tip when the panel cannot hold it: 12 px in from the chat column, above the row.
    TIP_CSS.replace(/(^|\})\./g, '$1' + L + ' .') +
    L + ' .scr-tip{position:absolute;right:max(12px,calc(62% - 428px));bottom:172px;width:416px;max-width:calc(100% - 24px)}' +
    // The Change sheet's way to Cancel (the only one on a phone, where the
    // row shows Change alone).
    L + ' .scr-sub{align-self:center;padding:4px 8px;border:0;background:transparent;color:#434B43;font-size:13px;font-weight:500;line-height:1.7;text-decoration:underline;cursor:pointer}' +
    // One column (mobile 11181:1651): full-width row, the picker as a bottom
    // sheet over a dark scrim, the tip at full width.
    L + '.scr-narrow .crt-row.scr-overlay-row{left:0;right:0;bottom:88px;width:auto;max-width:none;border-width:2px 0 0;border-radius:0;box-shadow:none}' +
    L + '.scr-narrow .scr-scrim{background:rgba(0,0,0,.45)}' +
    L + '.scr-narrow .scr-box{left:0;right:0;bottom:0;width:auto;max-width:none;border:0;border-radius:20px 20px 0 0;padding:10px 16px 24px;box-shadow:none}' +
    L + '.scr-narrow .scr-grab{display:block}' +
    L + '.scr-narrow .scr-send{height:42px;padding:0 14.75px}' +
    L + '.scr-narrow .scr-tip{left:12px;right:12px;width:auto;max-width:none}'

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
    const closeHours = (adapterApi && adapterApi.CLIENT_CLOSE_HOURS) || 0
    const parseCard = adapterApi && typeof adapterApi.parseCard === 'function' ? adapterApi.parseCard : null
    const nonce = env.nonce || randomNonce(win)
    const tipKey = TIP_KEY_PREFIX + myId
    // JP's switch may let a member act on their cards without sending new ones.
    const canSend = options.canSend !== false
    const usesAi = aiAllowed(win && win.location ? win.location.hostname : '')

    const conversations = new Map()
    const cleanups = []
    let current = null
    let subscription = null
    let layer = null
    let styleEl = null
    let overlayRow = null
    let dialog = null
    let tipEl = null
    let tipInPanel = false
    let destroyed = false
    let surface = 'none'
    let htmlPanel = null
    let panelWindow = null
    let panelTimer = null
    let panelHidden = false
    let panelHeight = PANEL_HEIGHT
    let panelReadies = 0
    let callTypesRead = null
    let callTypesState = null
    let service = null
    let grantId = ''
    // Availability read for the open picker: { from, to, starts } in ms.
    const openWindows = []
    const shown = { mode: '', text: '', at: 0 }
    const firstShownAt = { default: 0, suggest: 0, sent: 0, booked: 0 }
    const stats = { readTimeCalls: 0, readTimeFailures: 0, lastOutcome: '' }
    // Each conversation and suggested time the row has drawn (in memory
    // only), so call_request_suggestion_shown goes once per suggestion, not
    // per redraw or read.
    const suggestionsShown = new Set()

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

    // US-007. One PostHog event, after the action's own work. The adapter's
    // trackAction keeps only the allowed properties; a tracker that is
    // missing or throws changes nothing here.
    function track(name, details) {
      try {
        if (!adapterApi || typeof adapterApi.trackAction !== 'function') return
        adapterApi.trackAction(name, Object.assign({}, details, { role: 'starter' }), { window: win, now })
      } catch (error) {
        warn('tracking failed')
      }
    }

    // Where the suggestion came from: read-time, or the text match after
    // read-time did not read the chat (suggestionFor).
    function sourceOf(state) {
      return state.aiFailed ? 'text' : 'ai'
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
          // Without the AI every suggestion is the text match's.
          aiFailed: !usesAi,
          readNewestAt: 0,
          brandTz: '',
          // The Brand's saved timezone: '' until it is known, and for good when
          // there is none.
          savedBrandTz: '',
          askedBrandTz: false,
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
      if (state.aiFailed) return textMatch(state.chat, starterTz, state.savedBrandTz)
      if (!state.ai || state.ai.status === 'none' || !state.ai.at) return null
      return {
        at: state.ai.at,
        status: state.ai.status,
        timezone: state.ai.timezone,
        sourceAt: quoteSourceAt(state.chat, state.ai.quote) || state.readNewestAt,
      }
    }

    // The Brand's timezone for the picker: the saved one when the text match
    // asked for it, then the timezone read-time says the agreed time was meant
    // in, then the open card's; otherwise the Starter's own, which shows no
    // second time. Only the saved one may read a time out of the chat.
    function brandTzOf(state, open) {
      if (state.savedBrandTz) return state.savedBrandTz
      if (state.brandTz) return state.brandTz
      if (open && validTimeZone(open.brandTz)) return open.brandTz
      return starterTz
    }

    function viewFor(state) {
      const open = openRequest(state.cards, now(), state.sent, state.closed)
      const booked = bookedCall(state.cards, now())
      const suggestion = canSend ? suggestionFor(state) : null
      const view = rowView({ now: now(), suggestion, dismissed: state.dismissed, open, booked, starterTz })
      if (canSend) return view
      // Nothing to send with: only a request or a call that is already there.
      if (view.mode === 'default') return { mode: 'hidden' }
      return view.mode === 'sent' ? Object.assign(view, { canChange: false }) : view
    }

    function currentView() {
      if (!current) return { mode: 'hidden' }
      return viewFor(conversationState(current.conversationId))
    }

    /* ---------- read-time ---------- */

    // The page's shared helper is either the inline one,
    // getXanoAuthToken(forceRefresh = false), or scheduling-auth's
    // getXanoAuthToken(options). No argument reuses the saved token for both,
    // and { forceRefresh: true } refreshes for both. { forceRefresh: false }
    // is an object, so the inline helper would read it as "refresh" and trade
    // the Memberstack cookie for a new token on every read; it is never passed.
    const pageBearer = (opts) => win.getXanoAuthToken(opts && opts.forceRefresh === true ? { forceRefresh: true } : undefined)

    async function bearer(forceRefresh) {
      const get = env.getBearer || (win && typeof win.getXanoAuthToken === 'function' ? pageBearer : null)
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

    // Asked once per chat, and only when the text match has a Brand's time to
    // read. An error, a refusal, a slow answer and null all mean unknown.
    function maybeAskBrandTimezone(state) {
      if (!canSend || !state.aiFailed || state.askedBrandTz || !needsBrandTimezone(state.chat, now())) return
      state.askedBrandTz = true
      xano(BRAND_TIMEZONE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation_id: state.id }),
      }, BRAND_TIMEZONE_TIMEOUT_MS).then((response) => {
        if (destroyed) return
        const tz = response.status === 200 && response.data ? response.data.brand_tz : null
        if (!validTimeZone(tz)) return warn('the brand timezone is unknown')
        state.savedBrandTz = tz
        render()
      }).catch(() => warn('the brand timezone read failed'))
    }

    async function readTime(state) {
      state.busy = true
      state.readNewestAt = state.chat.length ? state.chat[0].createdAt : 0
      stats.readTimeCalls += 1
      const response = await xano(READ_TIME_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // brand_tz: the Starter's own. The saved one is asked for only when
        // the text match needs it (see the wiring guide).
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
        maybeAskBrandTimezone(state)
      }
      state.busy = false
      if (state.again) {
        state.again = false
        maybeRead(state)
      }
      render()
    }

    function maybeRead(state) {
      if (!usesAi || !canSend) return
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
        maybeAskBrandTimezone(state)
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
      // A request never opens again, so this also holds when the card closed
      // before the send that made it has answered.
      for (const requestId of read.ended) state.closed.add(requestId)
      if (current && current.conversationId === id) {
        maybeRead(state)
        maybeAskBrandTimezone(state)
      }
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
      // Without Send the row may have nothing to show here: render() makes the
      // panel once it does.
      if (canSend) ensurePanel()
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
        else render()
      }, () => useOverlay('panel-refused'))
    }

    // The tip sits in the panel, above the row, so TalkJS moves the messages
    // up and the tip covers none of them. True when the panel has the room.
    // The height stays while the picker is open, so the chat does not jump.
    function fitPanel(view) {
      if (surface !== 'panel' || !htmlPanel) return false
      const height = PANEL_HEIGHT + (tipDue(view) ? TIP_ROOM : 0)
      if (height !== panelHeight) {
        try {
          htmlPanel.setHeight(height)
          panelHeight = height
        } catch (error) {
          warn('the panel kept its height')
        }
      }
      return panelHeight > PANEL_HEIGHT
    }

    function drawPanel(view) {
      const room = fitPanel(view)
      tipInPanel = room && tipDue(view) && !dialog
      if (surface !== 'panel' || !panelWindow || view.mode === 'hidden') return
      try {
        panelWindow.postMessage({ type: TO_PANEL, nonce, view, room, tip: tipInPanel }, '*')
      } catch (error) {}
    }

    function destroyPanel() {
      const panel = htmlPanel
      htmlPanel = null
      panelWindow = null
      panelHeight = PANEL_HEIGHT
      if (panel && typeof panel.destroy === 'function') {
        try {
          Promise.resolve(panel.destroy()).catch(() => {})
        } catch (error) {}
      }
    }

    function applyPanelVisibility() {
      if (!htmlPanel) return
      const hide = currentView().mode === 'hidden'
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

    // Called when a surface has drawn the row: the panel's "rendered", or the
    // overlay after it is built.
    function recordShown(mode, shownText) {
      const kind = mode === 'suggest' || mode === 'sent' || mode === 'booked' ? mode : 'default'
      shown.mode = kind
      shown.text = shownText
      shown.at = clock()
      if (!firstShownAt[kind]) firstShownAt[kind] = shown.at
      if (kind === 'suggest') suggestionShown()
    }

    // call_request_suggestion_shown, once per conversation and suggested
    // time: a redraw, a poll or a panel reload of the same suggestion sends
    // nothing more.
    function suggestionShown() {
      if (!current) return
      const state = conversationState(current.conversationId)
      const view = viewFor(state)
      if (view.mode !== 'suggest') return
      const key = current.conversationId + ' ' + view.startUtc
      if (suggestionsShown.has(key)) return
      suggestionsShown.add(key)
      track(TRACK_EVENTS.shown, { source: sourceOf(state), startUtc: view.startUtc })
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

    // A Figma icon: an empty span the stylesheet paints.
    function ico(name) {
      return h('span', { class: 'ico i-' + name, 'aria-hidden': 'true' })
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
        onRowAction(action)
      } else if (action === 'close') {
        closeDialog()
      } else if (action === 'cancel-request') {
        // From the Change sheet: the same confirm-then-adapter.cancel as the
        // row's Cancel.
        onRowAction('cancel')
      } else if (action === 'connect-calendar' && dialog) {
        // The link opens the dashboard in a new tab; the picker keeps its
        // time and reads the call settings again when this tab is back.
        dialog.awaitingCalendar = true
      }
    }

    function info(key, label) {
      return h('span', { class: 'info' }, [h('span', { class: 'k', text: key }), h('b', { text: label })])
    }

    // The same rows as the panel page (panelMain), as DOM.
    function buildRow(view) {
      const row = h('div', { class: 'crt-row scr-overlay-row' + (view.mode === 'suggest' ? ' sug' : ''), 'data-starters-call-request-row': view.mode })
      if (view.mode === 'suggest') {
        row.appendChild(h('span', { class: 'wrap' }, [ico('cal20')]))
        row.appendChild(info(view.proposed ? 'From the chat · not agreed yet' : 'From the chat', view.label))
        row.appendChild(h('button', { type: 'button', class: 'btn primary', 'data-a': 'open-picker' }, [
          h('span', { class: 'full', text: 'Send call request' }),
          h('span', { class: 'short', text: 'Send' }),
        ]))
        row.appendChild(h('button', { type: 'button', class: 'x', 'data-a': 'dismiss', 'aria-label': 'Dismiss' }, [ico('x20')]))
      } else if (view.mode === 'sent') {
        row.appendChild(h('span', { class: 'wrap clock' }, [ico('clock20')]))
        row.appendChild(info('Request sent', view.label))
        if (view.canChange !== false) row.appendChild(h('button', { type: 'button', class: 'btn outline', 'data-a': 'change', text: 'Change' }))
        row.appendChild(h('button', { type: 'button', class: 'btn outline' + (view.canChange === false ? '' : ' cancel'), 'data-a': 'cancel', text: 'Cancel' }))
      } else if (view.mode === 'booked' && view.pending) {
        row.appendChild(h('span', { class: 'wrap clock' }, [ico('clock20')]))
        row.appendChild(info('Waiting for you to confirm', view.label))
      } else if (view.mode === 'booked') {
        row.appendChild(h('span', { class: 'wrap ok' }, [ico('calok20')]))
        row.appendChild(info(CALL_TYPE_NAMES[view.callType] ? 'Call booked · ' + CALL_TYPE_NAMES[view.callType] : 'Call booked', view.label))
      } else {
        row.appendChild(h('span', { class: 'ask', text: 'Agreed on a time?' }))
        row.appendChild(h('button', { type: 'button', class: 'btn outline', 'data-a': 'open-picker' }, ['Send call request', ico('cal12')]))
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

    // This member has not seen the tip yet, and the row is one it explains.
    function tipDue(view) {
      return canSend && Boolean(current) && (view.mode === 'default' || view.mode === 'suggest') &&
        storageGet(storage, tipKey) !== '1'
    }

    // Over the chat, for the overlay row and for a panel that cannot grow. A
    // panel page can say ready before TalkJS hands over the panel; the tip
    // waits for it, so it never shows over the chat first.
    function renderTip(view) {
      const show = tipDue(view) && !dialog && !tipInPanel && (surface === 'overlay' || (surface === 'panel' && Boolean(htmlPanel)))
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
        h('div', { class: 'scr-tip-title' }, [h('span', { class: 'scr-tip-new', text: 'New' }), h('span', { text: TIP_TITLE })]),
        h('div', { class: 'scr-tip-body', text: TIP_TEXT }),
        h('button', { type: 'button', class: 'scr-tip-ok', 'data-a': 'tip-got-it', text: 'Got it' }),
      ])
      layer.appendChild(tipEl)
    }

    function render() {
      if (destroyed) return
      const view = currentView()
      if (view.mode !== 'hidden') ensurePanel()
      applyPanelVisibility()
      drawPanel(view)
      measure()
      renderOverlay(view)
      renderTip(view)
    }

    /* ---------- the row's buttons ---------- */

    function onRowAction(action) {
      if (!live() || !current) return
      const state = conversationState(current.conversationId)
      const view = viewFor(state)
      if (!canSend && (action === 'open-picker' || action === 'change')) return render()
      if (action === 'open-picker') {
        const fromSuggestion = view.mode === 'suggest'
        openPicker('send', fromSuggestion ? new Date(view.startUtc) : null, null, fromSuggestion ? sourceOf(state) : '')
      } else if (action === 'tip-got-it') {
        storageSet(storage, tipKey, '1')
        render()
      } else if (action === 'dismiss') {
        if (view.mode !== 'suggest') return render()
        state.dismissed.add(view.startUtc)
        saveDismissed(state)
        render()
        track(TRACK_EVENTS.dismissed, { source: sourceOf(state), startUtc: view.startUtc })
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
          const reads = {
            free: { ok: free.status === 200, status: free.status, data: free.data },
            paid: { ok: paid.status === 200, status: paid.status, data: paid.data },
          }
          service = longestService(reads)
          callTypesState = callTypesFrom(reads)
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

    // Server mode: the start times (ms) JP's backend accepts on one date in
    // the Starter's timezone, oldest first. null when they cannot be read; the
    // plain time field stays then, and the backend still refuses a bad time.
    async function openTimes(dateValue) {
      const midnight = fromInputs(dateValue, '00:00', starterTz)
      if (!midnight || !service) return null
      const p = parts(new Date(midnight.getTime() + 12 * 3600000), starterTz)
      const next = addDays(p.y, p.mo, p.d, 1)
      const to = zonedToUtc(next.y, next.mo, next.d, 0, 0, starterTz).getTime()
      const from = Math.max(midnight.getTime(), now() + closeHours * 3600000)
      if (from >= to) return []
      let open = openWindows.find((read) => read.from <= from && read.to >= to)
      if (!open) {
        if (!grantId) {
          const starter = await xano(STARTER_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ member_id: myId }),
          }, SETTINGS_TIMEOUT_MS)
          grantId = starter.status === 200 && starter.data && starter.data.nylas_grant_id ? String(starter.data.nylas_grant_id) : ''
          if (!grantId) return null
        }
        const start = Math.ceil(from / 1000)
        const query = new URLSearchParams({
          grant_id: grantId,
          configuration_id: service.configId,
          start_time: String(start),
          end_time: String(start + AVAILABILITY_SPAN_MS / 1000),
          region: 'us',
        })
        const read = await xano(AVAILABILITY_URL + '?' + query.toString(), { method: 'GET', headers: {} }, READ_TIMEOUT_MS)
        if (read.status !== 200 || !read.data || !Array.isArray(read.data.time_slots)) {
          warn('open times could not be read')
          return null
        }
        open = {
          from,
          to: start * 1000 + AVAILABILITY_SPAN_MS,
          starts: read.data.time_slots.map((slot) => Number(slot && slot.start_time) * 1000).filter((at) => at > 0),
        }
        openWindows.push(open)
      }
      return open.starts.filter((at) => at >= from && at < to).sort((a, b) => a - b)
    }

    function openDialog(node, kind) {
      closeDialog()
      ensureLayer()
      if (!layer) return null
      const shade = h('div', { class: 'scr-shade', 'data-starters-call-request-dialog': kind }, [h('div', { class: 'scr-scrim', 'data-a': 'close' }), node])
      layer.appendChild(shade)
      dialog = { kind, node: shade }
      const view = currentView()
      if (tipInPanel) drawPanel(view)
      renderTip(view)
      return shade
    }

    // `source` ('ai' or 'text') when the picker opened from a suggestion, so
    // call_request_sent can say the request came from it.
    function openPicker(kind, initial, open, source) {
      if (!current) return
      const state = conversationState(current.conversationId)
      const values = initial ? inputValues(initial, starterTz) : { date: '', time: '' }
      const brandTz = brandTzOf(state, open)
      const dateInput = h('input', { type: 'date', value: values.date, 'data-starters-call-request-date': true, 'aria-label': 'Date' })
      const timeInput = h('input', { type: 'time', step: '900', value: values.time, 'data-starters-call-request-time': true, 'aria-label': 'Time' })
      dateInput.value = values.date
      timeInput.value = values.time
      // Server mode swaps in a list of the open times once they are read.
      let timeField = timeInput
      // "Maya sees 6:00 PM in Berlin" (11180:1844), only when the zones differ.
      const tzLine = h('div', { class: 'scr-tz', 'data-starters-call-request-tz': true, hidden: true })
      // C (11182:1874): no calendar, so a link to where the Starter connects one.
      const strip = h('div', { class: 'scr-strip', 'data-starters-call-request-calendar': true, hidden: true }, [
        h('span', { text: 'Connect a calendar to send call requests.' }),
        h('a', { class: 'scr-link', href: CALENDAR_PAGE, target: '_blank', rel: 'noopener noreferrer', 'data-a': 'connect-calendar', text: 'Connect calendar' }),
      ])
      const note = h('div', { class: 'scr-note', role: 'status', 'data-starters-call-request-note': true, hidden: true })
      const help = h('div', { class: 'scr-help', 'data-starters-call-request-help': true, hidden: true })
      const name = current.otherName || 'the brand'
      const shownName = current.otherName || 'The brand'
      const send = h('button', { type: 'button', class: 'scr-send', 'data-starters-call-request-send': kind, disabled: true, text: kind === 'change' ? 'Send new time' : 'Send to ' + name })
      const title = kind === 'change' ? 'Change the call time' : 'Send a call request'
      const box = h('div', { class: 'scr-box', role: 'dialog', 'aria-label': title }, [
        h('div', { class: 'scr-grab', 'aria-hidden': 'true' }),
        h('div', { class: 'scr-title' }, [title, h('button', { type: 'button', class: 'scr-close', 'data-a': 'close', 'aria-label': 'Close' }, [ico('x20')])]),
        h('div', { class: 'scr-fields' }, [
          h('label', { class: 'scr-field' }, [h('span', { text: 'Date' }), dateInput]),
          h('label', { class: 'scr-field' }, [h('span', { text: 'Time · ' + city(starterTz) }), timeInput]),
        ]),
        tzLine,
        strip,
        note,
        help,
        send,
        kind === 'change' ? h('button', { type: 'button', class: 'scr-sub', 'data-a': 'cancel-request', text: 'Cancel this request' }) : null,
      ])
      if (!openDialog(box, kind === 'change' ? 'change' : 'picker')) return
      const picker = dialog
      picker.sending = false
      picker.callTypes = null
      picker.source = source || ''
      picker.timesRead = 0
      // Read again each time: a slot may have been booked since.
      openWindows.length = 0
      picker.readingTimes = false

      function show(node, on) {
        if (on) node.removeAttribute('hidden')
        else node.setAttribute('hidden', '')
      }

      function setNote(message, isInfo) {
        note.textContent = message || ''
        note.className = 'scr-note' + (isInfo ? ' info' : '')
        show(note, Boolean(message))
      }

      // Who books what (11180:1854): from the Starter's call types, and the
      // closing rule only where this page sets it (client mode, from the
      // adapter's own number; JP's backend owns the rule otherwise).
      function setHelp(callTypes) {
        const types = (callTypes || []).filter((type) => CALL_TYPE_NAMES[type])
        let line = ''
        if (types.length > 1) line = shownName + ' picks Free Call or Paid Call when booking.'
        else if (types.length === 1) line = shownName + ' books a ' + CALL_TYPE_NAMES[types[0]] + '.'
        if (line && closeHours && adapter && adapter.mode === 'client') line += ' Booking closes ' + closeHours + ' hours before the call.'
        help.textContent = line
        show(help, Boolean(line))
      }

      function start() {
        return fromInputs(dateInput.value, timeField.value, starterTz)
      }

      function check() {
        const at = start()
        tzLine.textContent = ''
        if (at && brandTz !== starterTz) {
          const mine = parts(at, starterTz)
          const theirs = parts(at, brandTz)
          const sameDay = mine.y === theirs.y && mine.mo === theirs.mo && mine.d === theirs.d
          const full = format(at, brandTz)
          tzLine.appendChild(ico('globe14'))
          tzLine.appendChild(h('span', {}, [
            (current.otherName || 'The brand') + ' sees ',
            h('b', { text: sameDay ? full.split(' · ')[1] : full }),
            ' in ' + city(brandTz),
          ]))
        }
        show(tzLine, Boolean(at && brandTz !== starterTz))
        send.disabled = picker.sending || picker.readingTimes || !at || !picker.callTypes || !picker.callTypes.length
        picker.start = at
      }

      function applyCallTypes(result) {
        if (dialog !== picker) return
        picker.callTypes = result.callTypes
        const missing = !(result.callTypes && result.callTypes.length)
        const noCalendar = missing && result.reason === 'calendar_not_connected'
        show(strip, noCalendar)
        setNote(missing && !noCalendar ? reasonText(result.reason) : '')
        setHelp(missing ? [] : result.callTypes)
        check()
        offerTimes()
      }

      function useTimeField(field) {
        if (field === timeField) return
        timeField.replaceWith(field)
        timeField = field
      }

      // Server mode: the chosen date's open times as a list, with the time
      // already in the field kept when it is one of them.
      async function offerTimes() {
        if (!adapter || adapter.mode !== 'server' || !picker.callTypes || !picker.callTypes.length || !dateInput.value) return
        const own = ++picker.timesRead
        const wanted = timeField.value
        picker.readingTimes = true
        setNote('Checking your calendar…', true)
        check()
        const times = await openTimes(dateInput.value).catch(() => null)
        if (destroyed || dialog !== picker || own !== picker.timesRead) return
        picker.readingTimes = false
        setNote('')
        if (!times) {
          timeInput.value = wanted
          useTimeField(timeInput)
          return check()
        }
        const list = h('select', { 'data-starters-call-request-time': true, 'aria-label': 'Time' }, [h('option', { value: '', text: 'Pick a time' })])
        const offered = new Set()
        for (const at of times) {
          const value = inputValues(new Date(at), starterTz).time
          if (offered.has(value)) continue
          offered.add(value)
          list.appendChild(h('option', { value, text: format(new Date(at), starterTz).split(' · ')[1] }))
        }
        list.value = offered.has(wanted) ? wanted : ''
        list.addEventListener('change', () => {
          setNote('')
          check()
        })
        useTimeField(list)
        if (!offered.size) setNote('You have no open times that day. Pick another date.')
        else if (wanted && !offered.has(wanted)) setNote(reasonText('calendar_clash'))
        check()
      }

      function readCallTypes() {
        setNote('Checking your call settings…', true)
        loadCallTypes().then(applyCallTypes)
      }

      // Back from connecting a calendar in the other tab: read the settings
      // again, keeping the date and time.
      picker.recheck = () => {
        picker.awaitingCalendar = false
        callTypesState = null
        show(strip, false)
        readCallTypes()
      }

      dateInput.addEventListener('input', () => {
        setNote('')
        check()
        offerTimes()
      })
      timeInput.addEventListener('input', () => {
        setNote('')
        check()
      })
      check()
      readCallTypes()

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
        // A new request only: a Change replaces one and is not counted.
        if (kind !== 'change') {
          track(TRACK_EVENTS.sent, {
            callTypes: result.request.callTypes || input.callTypes,
            status: result.request.status,
            source: picker.source,
            startUtc: result.request.startUtc || input.startUtc,
          })
        }
      })
    }

    function openCancel(open) {
      const note = h('div', { class: 'scr-note', role: 'status', 'data-starters-call-request-note': true, hidden: true })
      const confirm = h('button', { type: 'button', class: 'scr-send', 'data-starters-call-request-cancel': true, text: 'Cancel request' })
      // Not drawn in Figma (it moves Cancel to the card); the picker's look.
      const box = h('div', { class: 'scr-box', role: 'dialog', 'aria-label': 'Cancel this call request' }, [
        h('div', { class: 'scr-grab', 'aria-hidden': 'true' }),
        h('div', { class: 'scr-title' }, ['Cancel this call request?', h('button', { type: 'button', class: 'scr-close', 'data-a': 'close', 'aria-label': 'Close' }, [ico('x20')])]),
        h('div', { class: 'scr-text', text: 'The card greys out for both people.' }),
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
        // The request's status when the Starter cancelled it (open).
        track(TRACK_EVENTS.cancelled, { callTypes: open.callTypes, status: open.status, startUtc: open.startUtc })
      })
    }

    function onKeydown(event) {
      if (event && event.key === 'Escape' && dialog) closeDialog()
    }

    function onResize() {
      if (!destroyed) measure()
    }

    function onFocus() {
      if (destroyed || !dialog || !dialog.awaitingCalendar || typeof dialog.recheck !== 'function') return
      dialog.recheck()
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
      tipInPanel = false
      dialog = null
    }

    function start() {
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('message', onWindowMessage)
        win.addEventListener('resize', onResize)
        win.addEventListener('focus', onFocus)
        cleanups.push(() => win.removeEventListener('message', onWindowMessage))
        cleanups.push(() => win.removeEventListener('resize', onResize))
        cleanups.push(() => win.removeEventListener('focus', onFocus))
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
      const stripNode = field('[data-starters-call-request-calendar]')
      const helpNode = field('[data-starters-call-request-help]')
      return {
        installed: !destroyed,
        surface,
        panelReadies,
        conversationSelected: Boolean(current),
        view: { mode: view.mode, label: view.label || '', proposed: Boolean(view.proposed) },
        shown: { mode: shown.mode, text: shown.text, at: shown.at },
        firstShownAt: Object.assign({}, firstShownAt),
        tip: tipInPanel || Boolean(tipEl),
        tipPlace: tipInPanel ? 'panel' : tipEl ? 'chat' : '',
        dialog: dialog ? dialog.kind : '',
        picker: picker ? {
          date: (field('[data-starters-call-request-date]') || {}).value || '',
          time: (field('[data-starters-call-request-time]') || {}).value || '',
          sendEnabled: Boolean(sendButton && !sendButton.disabled),
          note: noteNode && !noteNode.hasAttribute('hidden') ? String(noteNode.textContent || '') : '',
          calendarLink: Boolean(stripNode && !stripNode.hasAttribute('hidden')),
          help: helpNode && !helpNode.hasAttribute('hidden') ? String(helpNode.textContent || '') : '',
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
   * for whom JP's switch is on. A second call (the page re-mounted) replaces
   * the first. Refuses any host but HOSTS. canSend: false leaves out Send and
   * Change.
   * @param {{inbox, session, member, container, canSend?: boolean, selection?: function, isCurrent?: function}} options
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
    namesOtherClock,
    needsBrandTimezone,
    callTypesFrom,
    openRequest,
    bookedCall,
    rowView,
    panelUrl,
    ICONS,
    ICON_FILES,
    CALENDAR_PAGE,
    CALL_MINUTES,
    selectionOf,
    READ_TIME_URL,
    BRAND_TIMEZONE_URL,
    BRAND_TIMEZONE_TIMEOUT_MS,
    SETTINGS_URLS,
    PANEL_FALLBACK_MS,
    PANEL_HEIGHT,
    TIP_ROOM,
    FOLLOW_UPS,
    FALLBACK_CODES,
    TIP_KEY_PREFIX,
    DISMISSED_KEY_PREFIX,
    FROM_PANEL,
    TO_PANEL,
    PANEL_MARKER,
    LAYER_ATTRIBUTE,
    HOSTS,
    AI_HOSTS,
  })

  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else if (!global.StartersMessagesCallRequest) {
    global.StartersMessagesCallRequest = Object.freeze({ install, snapshot })
  }
})(typeof window !== 'undefined' ? window : globalThis)
