/**
 * /starter-onboarding-v2 — calendar step controller (gaps G3 + G4, JP 2026-11-09).
 *
 * Jerico's v3/profile-calls-step.js renders and validates the hours editor
 * (onboarding context: hours + Google only). This module owns what it saves:
 *
 *   Next      Validates the hours, then POST api:tCpV3oqd/onboarding/calendar/
 *             ensure-default/v3 (#12047): platform calendar when no Google
 *             calendar is connected, the hours, and the Free scheduler config
 *             (same as the dashboard's own connect paths). Then the click goes
 *             through to the form flow.
 *   Google    "Connect Google" saves first, then sends a pop-up reserved in
 *             the click to Google through v3/calendar-google-connect.js. Google
 *             returns the pop-up to THIS page (JP 2026-11-09: sign-in returns
 *             where it started); the shared module finishes the connection
 *             there and posts on the BroadcastChannel below. This tab re-reads
 *             the calendar (also on focus and when the pop-up closes, one
 *             watcher per step). Load calendar-google-connect.js before this
 *             file. "Switch calendar" (switch-google) does the same.
 *   Disconnect (Build Profile, disconnect-google) asks to confirm, removes the
 *             Google grant (grants/delete/v3 #1660), then saves the hours with
 *             #12047 so the platform calendar and Free call come back, and
 *             creates the Paid call again.
 *
 * Hours format (Jai 2026-11-09: several windows in one day):
 *   window 1        -> items.general {days, start, end, defaultDays}
 *   window 2..n     -> items['window-<n>'] {days, start, end, defaultDays, kind: 'window'}
 *   additional days -> items['override-onboarding'] {days, start, end}, then
 *                      'override-onboarding-2'..n for more blocks (Jai 2026-12-02)
 * #1463 accepts separated windows on one weekday; the dashboard treats
 * kind 'window' items as added hours, not day overrides; a later dashboard day
 * override takes its days from them like from general.
 *
 * Contexts (one module, root marker decides):
 *   onboarding     /starter-onboarding-v2(-wip), Lumos form flow, Free call on.
 *   build-profile  /build-profile/{consult,full-profile}(-test) step with
 *                  [data-calls-step-context="build-profile"] (Jai 2026-11-12:
 *                  availability belongs in Build Profile). Next is the
 *                  multistep [data-form="next-btn"]; the Free call follows
 *                  its switch (editor.offerIntroCall()).
 *
 * Boot: staging origin, or thestarters.com / www.thestarters.com only when the
 * page also loads v3/staff-preview-guard.js or carries the release marker
 * <meta name="starters-calls-release" content="live">. Load profile-calls-step.js first.
 */
;(function (global) {
  'use strict'

  const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
  const TRADE_TOKEN_URL = XANO + '/api:g1vmSLWh/auth/trade-token/v3'
  const SCHEDULING = XANO + '/api:tCpV3oqd'
  const ENSURE_PATH = '/onboarding/calendar/ensure-default/v3'
  const STARTER_PATH = '/starter/get_by_memberstack/v3'
  const TIMEZONE_PATH = '/starter/set_timezone/v3'
  const RETURN_CHANNEL = 'starters-calendar-connect-return'
  const ONBOARDING_ROUTES = new Set(['/starter-onboarding-v2', '/starter-onboarding-v2-wip'])
  // Build Profile calls step (Jai 2026-11-12: availability belongs in Build Profile).
  const BUILD_PROFILE_ROUTES = new Set(['/build-profile/consult-test', '/build-profile/full-profile-test', '/build-profile/consult', '/build-profile/full-profile'])
  const ROUTES = new Set([...ONBOARDING_ROUTES, ...BUILD_PROFILE_ROUTES])
  // Build Profile roots need no marker (a new Data API attribute does not
  // publish; full-profile uses the shared component): any calls root with no
  // context or context "build-profile". profile-calls-step.js decides whether
  // it is really the Build Profile step (inside [data-form="step"]).
  const ROOT_BY_ROUTE = function (path) {
    return BUILD_PROFILE_ROUTES.has(path)
      ? '[data-calls-step="root"]:not([data-calls-step-context]), [data-calls-step="root"][data-calls-step-context="build-profile"]'
      : '[data-calls-step="root"][data-calls-step-context="onboarding"]'
  }
  // Build Profile also has "Switch calendar" and "Disconnect" in the connected
  // card (Kaeser 2026-12-03: both did nothing; no script read these attributes).
  // Switch is the same Google connect. Edit Profile passes its own selectors.
  const CONNECT = '[data-calls-step-action="connect-google"], [data-calls-step-action="switch-google"]'
  const DISCONNECT = '[data-calls-step-action="disconnect-google"]'
  const AVAILABILITY = '[data-calls-step-element="availability"]'
  const HOURS_DRAFT_KEY = 'starters-build-profile-hours:'
  const HOURS_DRAFT_DELAY_MS = 300
  const HOURS_DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
  const REQUEST_TIMEOUT_MS = 20000
  const SAVE_ERROR = 'We couldn’t save your availability. Please try again.'
  const GOOGLE_ERROR = 'We couldn’t connect your Google Calendar. Please try again.'
  // Hours saved, but Google sign-in could not start (grants/oauth/v3 #1456 failed).
  const GOOGLE_START_ERROR = 'We couldn’t open Google sign-in. Please try again.'
  const HOURS_FIRST = 'Fix your hours above first.'
  const GOOGLE_TAKEN = 'This Google account is already connected to another Starter. Use a different Google account.'
  const GOOGLE_ACTIVE_CALLS =
    'You have Requested or Confirmed calls on your current calendar. Decline or cancel them, or wait until they end, then connect Google again.'
  const GOOGLE_SWITCH_OPEN =
    'Your calendar switch didn’t finish. Your calls are safe. Connect the Google account you chose for the switch again. If it still fails, contact support.'
  // The server refused a switch before any change (fn 4946). The pop-up sends the
  // server's own text as detail; this is only used if that text is missing.
  const GOOGLE_SWITCH_REFUSED =
    'Your calendar was not switched. Nothing was changed and your calls are safe. Connect Google again. If it still fails, contact support.'
  // Only a refusal text from fn 4946 is shown as is: it always says nothing changed.
  const SWITCH_REFUSED_TEXT = /nothing was changed/i
  const DISCONNECT_CONFIRM = 'Disconnect your Google Calendar? Brands will book from the hours above instead.'
  const PAID_NOT_RESTORED = 'Your calendar changed, but we couldn’t turn your paid call back on. Turn it on again in Edit Profile, under Calls. If it stays off, contact support.'
  const DISCONNECT_ERROR = 'We couldn’t disconnect your Google Calendar. Please try again.'
  const DISCONNECT_ACTIVE_CALLS =
    'You have Requested or Confirmed calls on this calendar. Decline or cancel them, or wait until they end, then disconnect again.'
  // grants/delete/v3 (#1660, fn 4066) refuses while the calendar has pending,
  // rescheduled or upcoming confirmed calls (400). Same rule as calendar-google-connect.js.
  const ACTIVE_CALLS_REFUSAL = /resolve (?:active bookings|pending and upcoming calls)/i

  function bootAllowed(win) {
    const location = win.location
    if (!ROUTES.has(location.pathname.replace(/\/$/, ''))) return false
    if (location.origin === 'https://the-starters-3-0.webflow.io') return true
    if (location.origin !== 'https://www.thestarters.com' && location.origin !== 'https://thestarters.com') return false
    // Go-live (JP 2026-12-07): the release marker opens the page to every Starter.
    return Boolean(win.document && (win.document.querySelector('script[src*="/v3/staff-preview-guard.js"]') ||
      win.document.querySelector('meta[name="starters-calls-release"][content="live"]')))
  }

  // A stored hours draft must have the editor's read() shape before it is loaded.
  function validDraftHours(hours) {
    const time = function (value) { return typeof value === 'string' && value.length > 0 && value.length < 16 }
    const dayList = function (list) {
      return Array.isArray(list) && list.length <= 7 && list.every(function (day) { return Number.isInteger(Number(day)) && Number(day) >= 0 && Number(day) <= 6 })
    }
    if (!hours || typeof hours !== 'object') return false
    if (typeof hours.timezone !== 'string' || !dayList(hours.days)) return false
    if (!Array.isArray(hours.windows) || hours.windows.length > 24) return false
    if (!hours.windows.every(function (window) { return window && time(window.start) && time(window.end) })) return false
    const block = function (item) { return Boolean(item && dayList(item.days) && time(item.start) && time(item.end)) }
    if (Array.isArray(hours.extras)) return hours.extras.length <= 7 && hours.extras.every(block)
    if (hours.extra === null || hours.extra === undefined) return true
    return block(hours.extra)
  }

  // Additional days blocks from editor hours: `extras`, or a legacy single `extra`.
  function extrasOf(hours) {
    if (Array.isArray(hours.extras)) return hours.extras
    return hours.extra ? [hours.extra] : []
  }

  // Block 1 keeps the original key, so hours saved before 2026-12-02 still map.
  function extraKey(index) {
    return index === 0 ? 'override-onboarding' : 'override-onboarding-' + (index + 1)
  }
  const EXTRA_KEY = /^override-onboarding(?:-(\d+))?$/

  // "9:00 AM" -> "09:00". Returns '' for anything else.
  function to24h(value) {
    const match = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(String(value || '').trim())
    if (!match || +match[1] < 1 || +match[1] > 12 || +match[2] > 59) return ''
    const hour = (+match[1] % 12) + (match[3] === 'PM' ? 12 : 0)
    return String(hour).padStart(2, '0') + ':' + match[2]
  }

  // preserved: saved dashboard overrides the editor does not show (Edit
  // Profile v2), with savedDays the weekly days they were loaded with. An
  // override loses the weekly days the Starter removed and is dropped when none
  // remain; otherwise it is sent back unchanged. Like the dashboard's
  // reconcileBaseDays(), the remaining overrides take their days out of general
  // and the windows, whose defaultDays keep the full weekly days. A window left
  // with no days is not sent (#1463 rejects an empty non-general window).
  function toItems(hours, preserved, savedDays) {
    const weekly = hours.days.map(Number)
    const removed = (savedDays || []).map(Number).filter(function (day) { return weekly.indexOf(day) === -1 })
    const kept = {}
    const claimed = new Set()
    Object.keys(preserved || {}).forEach(function (key) {
      const item = preserved[key]
      if (key === 'general' || !item || item.kind === 'window' || !Array.isArray(item.days)) {
        kept[key] = item
        return
      }
      const left = item.days.filter(function (day) { return removed.indexOf(Number(day)) === -1 })
      if (!left.length) return
      kept[key] = left.length === item.days.length ? item : Object.assign({}, item, { days: left })
      left.forEach(function (day) { claimed.add(Number(day)) })
    })
    const days = hours.days.slice().sort(function (a, b) { return a - b })
    const open = days.filter(function (day) { return !claimed.has(day) })
    const items = Object.assign({}, kept)
    hours.windows.forEach(function (window, index) {
      const item = { days: open.slice(), start: to24h(window.start), end: to24h(window.end), defaultDays: days.slice() }
      if (index === 0) {
        items.general = item
      } else if (open.length) {
        item.kind = 'window'
        items['window-' + (index + 1)] = item
      }
    })
    extrasOf(hours).filter(function (block) { return block && block.days.length }).forEach(function (block, index) {
      items[extraKey(index)] = {
        days: block.days.slice().sort(function (a, b) { return a - b }),
        start: to24h(block.start),
        end: to24h(block.end),
      }
    })
    return items
  }

  // Saved items -> editor hours (the reverse of toItems, Edit Profile v2).
  //   general                    -> weekly days (defaultDays, else days) + window 1
  //   kind 'window' items        -> windows 2..n (key order)
  //   override-onboarding(-n)    -> extras, in n order
  // Every other item (a dashboard day override under a uuid or override-<ts>
  // key) goes to `rest`; save() sends it back unchanged via toItems.
  // With no usable general item, hours is null and every item is in rest.
  function fromItems(items) {
    const source = items && typeof items === 'object' && !Array.isArray(items) ? items : {}
    const keys = Object.keys(source)
    const general = source.general
    const numbers = function (list) {
      return Array.isArray(list) ? list.map(Number).filter(function (day) { return day >= 0 && day <= 6 }).sort(function (a, b) { return a - b }) : []
    }
    const weekly = numbers(general && general.defaultDays)
    const days = weekly.length ? weekly : numbers(general && general.days)
    if (!general || !days.length || !general.start || !general.end) {
      return { hours: null, rest: Object.assign({}, source) }
    }
    const order = function (a, b) { return a.localeCompare(b, 'en', { numeric: true }) }
    const used = new Set(['general'])
    const windows = [{ start: general.start, end: general.end }]
    keys.filter(function (key) {
      const item = source[key]
      return key !== 'general' && item && item.kind === 'window' && item.start && item.end
    }).sort(order).forEach(function (key) {
      used.add(key)
      windows.push({ start: source[key].start, end: source[key].end })
    })
    const extras = []
    const extraNumber = function (key) { const match = EXTRA_KEY.exec(key); return match[1] ? Number(match[1]) : 1 }
    keys.filter(function (key) { return EXTRA_KEY.test(key) }).sort(function (a, b) { return extraNumber(a) - extraNumber(b) }).forEach(function (key) {
      const item = source[key]
      const extraDays = numbers(item && item.days)
      if (!item || !item.start || !item.end || !extraDays.length) return
      used.add(key)
      extras.push({ days: extraDays, start: item.start, end: item.end })
    })
    const rest = {}
    keys.forEach(function (key) { if (!used.has(key)) rest[key] = source[key] })
    return { hours: { days, windows, extras }, rest }
  }

  // options (all optional; Edit Profile v2 uses them, onboarding and Build
  // Profile pass none):
  //   baseItems()          {items, days}: saved items the editor cannot show
  //                        (dashboard day overrides) and the weekly days they
  //                        were loaded with; save() sends them via toItems.
  //   beforeSave()         runs at the start of every save (cancel a queued autosave).
  //   onSaved(items)       runs after a successful save with the items it sent.
  //   onCalendarStatus(g)  runs after each calendar status read (true/false).
  //   connectSelector      the connect buttons (default connect-google and
  //                        Build Profile's switch-google).
  //   disconnectSelector   the disconnect buttons (default Build Profile's
  //                        disconnect-google; Edit Profile passes its
  //                        disconnect-calendar and calls wireDisconnect).
  //   afterDisconnect(r)   runs after each Disconnect attempt; r.removed is
  //                        true when the Google grant was removed (Edit
  //                        Profile then reads its call settings again).
  function createController(win, options) {
    const settings = options || {}
    let tokenPromise = null
    let googleConnect = null
    const stepState = new WeakMap()

    function withTimeout(promise) {
      return new Promise(function (resolve, reject) {
        const timer = win.setTimeout(function () { reject(new Error('timeout')) }, REQUEST_TIMEOUT_MS)
        promise.then(
          function (value) { win.clearTimeout(timer); resolve(value) },
          function (error) { win.clearTimeout(timer); reject(error) },
        )
      })
    }

    async function memberId() {
      const member = await win.$memberstackDom.getCurrentMember()
      const id = member && member.data && member.data.id
      if (!id) throw new Error('logged-out')
      return id
    }

    async function trade() {
      const memberToken = await win.$memberstackDom.getMemberCookie()
      if (!memberToken) throw new Error('logged-out')
      const response = await withTimeout(win.fetch(TRADE_TOKEN_URL + '?token=' + encodeURIComponent(memberToken)))
      const data = await response.json().catch(function () { return null })
      const token = typeof data === 'string' ? data : data && (data.authToken || data.token)
      if (!response.ok || !token) throw new Error('trade-failed')
      return token
    }

    async function request(method, path, body) {
      if (!tokenPromise) tokenPromise = trade().catch(function (error) { tokenPromise = null; throw error })
      const init = {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await tokenPromise) },
      }
      if (body !== undefined) init.body = JSON.stringify(body)
      const response = await withTimeout(win.fetch(/^https:/.test(path) ? path : SCHEDULING + path, init))
      if (response.status === 401) tokenPromise = null
      const data = await response.json().catch(function () { return null })
      if (!response.ok) throw Object.assign(new Error(path + ' failed (' + response.status + ')'), { status: response.status, data })
      return data
    }

    function post(path, body) { return request('POST', path, body) }
    function get(path) { return request('GET', path) }

    function offerIntroCall(editor) {
      return typeof editor.offerIntroCall === 'function' ? editor.offerIntroCall() !== false : true
    }

    // Build Profile keeps the Free call description in the same multistep form.
    // #12047 turns the Free call on during this save (JP 2026-12-03, 1a), so it
    // needs the description now; the dashboard will not replace an active
    // service with the later Build receipt.
    function freeDescription(root) {
      if (!root || typeof root.closest !== 'function') return ''
      const form = root.closest('[data-form="multistep"]') || root.closest('form')
      const field = form && form.querySelector('[name="free-call-description"]')
      return field && typeof field.value === 'string' ? field.value.trim() : ''
    }

    async function save(editor, root) {
      if (typeof settings.beforeSave === 'function') settings.beforeSave()
      const hours = editor.read()
      const base = (typeof settings.baseItems === 'function' && settings.baseItems()) || {}
      const items = toItems(hours, base.items, base.days)
      const offer = offerIntroCall(editor)
      const body = {
        member_id: await memberId(),
        availability: { items },
        in_timezone: hours.timezone || '',
        offer_intro_call: offer,
      }
      const description = offer ? freeDescription(root) : ''
      if (description) body.free_description = description
      // Time zone change (Kaeser 2026-12-03, JP "2a Xano change"). #12047 sets
      // the zone only when none is saved, so a change of a saved zone goes to
      // starter/set_timezone/v3 first. That endpoint also moves each active
      // Nylas config to the new zone, or refuses (for example upcoming calls)
      // and changes nothing. Opt-in: only a page that passes savedTimezone.
      const savedZone = typeof settings.savedTimezone === 'function' ? (settings.savedTimezone() || '') : ''
      if (savedZone && hours.timezone && hours.timezone !== savedZone) {
        try {
          await post(TIMEZONE_PATH, { member_id: body.member_id, timezone: hours.timezone })
        } catch (error) {
          error.timezoneRefused = true
          error.savedTimezone = savedZone
          throw error
        }
        if (typeof settings.onTimezoneSaved === 'function') settings.onTimezoneSaved(hours.timezone)
      }
      const result = await post(ENSURE_PATH, body)
      if (!savedZone && hours.timezone && typeof settings.onTimezoneSaved === 'function') settings.onTimezoneSaved(hours.timezone)
      if (typeof settings.onSaved === 'function') settings.onSaved(items)
      return result
    }

    function applyCalendarStatus(editor, starter) {
      const google = Boolean(starter && starter.availability && starter.availability.manager === 'calendar' && starter.nylas_grant_id)
      editor.setStatus({ calendar: google ? 'connected' : 'disconnected', email: google ? (starter.nylas_grant_email || '') : '' })
      if (typeof settings.onCalendarStatus === 'function') settings.onCalendarStatus(google)
      return google
    }

    async function refreshStatus(editor) {
      try {
        const starter = await post(STARTER_PATH, { member_id: await memberId() })
        return applyCalendarStatus(editor, starter)
      } catch (error) {
        warn('calendar status read failed', error && error.message)
        return null
      }
    }

    // Build Profile hours on reload (Kaeser round 4, BP1, 2026-11-30). The
    // step saved the hours only on Continue or Connect Google and never read
    // them back, so a reload showed the authored defaults. Now:
    //   - each hours edit is kept in this browser as a draft for this member
    //     (localStorage, hours fields only) until a save succeeds;
    //   - on load the draft fills the editor; with no draft, the saved hours
    //     from starter/get_by_memberstack/v3 do (as Edit Profile v2 does).
    // An edit made before the load finishes wins: the load then changes nothing.
    function storage() {
      try { return win.localStorage || null } catch (_error) { return null }
    }

    function readHoursDraft(id) {
      const store = storage()
      if (!store) return null
      try {
        const draft = JSON.parse(store.getItem(HOURS_DRAFT_KEY + id) || 'null')
        if (!draft || draft.v !== 1 || !(Date.now() - draft.at < HOURS_DRAFT_MAX_AGE_MS)) return null
        return validDraftHours(draft.hours) ? draft.hours : null
      } catch (_error) {
        return null
      }
    }

    function writeHoursDraft(id, hours) {
      const store = storage()
      if (!store || !validDraftHours(hours)) return
      try {
        store.setItem(HOURS_DRAFT_KEY + id, JSON.stringify({ v: 1, at: Date.now(), hours }))
      } catch (_error) { /* storage full or blocked: the reload shows saved hours */ }
    }

    function clearHoursDraft(root) {
      const state = rootState(root)
      if (state.draftTimer !== null) { win.clearTimeout(state.draftTimer); state.draftTimer = null }
      if (!state.draftId) return
      const store = storage()
      try { if (store) store.removeItem(HOURS_DRAFT_KEY + state.draftId) } catch (_error) { /* ignore */ }
    }

    function keepHoursDraft(state, editor, idPromise) {
      const hours = editor.read()
      if (!state.touched && JSON.stringify(hours) === state.baseline) return false
      state.touched = true
      idPromise.then(function (id) { if (id) writeHoursDraft(id, hours) })
      return true
    }

    function watchHoursDraft(root, editor, idPromise) {
      const state = rootState(root)
      const area = root.querySelector(AVAILABILITY) || root
      state.baseline = JSON.stringify(editor.read())
      const onEdit = function (event) {
        if (!area.contains(event.target)) return
        if (state.draftTimer !== null) win.clearTimeout(state.draftTimer)
        state.draftTimer = win.setTimeout(function () {
          state.draftTimer = null
          keepHoursDraft(state, editor, idPromise)
        }, HOURS_DRAFT_DELAY_MS)
      }
      // Capture phase: a Remove click detaches its row before bubbling ends, so
      // the target is checked before the editor handles the click.
      ;['click', 'input', 'change'].forEach(function (type) { root.addEventListener(type, onEdit, true) })
    }

    async function restoreBuildProfileHours(root, editor) {
      const state = rootState(root)
      const idPromise = memberId().catch(function () { return null })
      watchHoursDraft(root, editor, idPromise)
      const id = await idPromise
      if (!id) return
      state.draftId = id
      let starter = null
      try {
        starter = await post(STARTER_PATH, { member_id: id })
        applyCalendarStatus(editor, starter)
      } catch (error) {
        warn('calendar status read failed', error && error.message)
      }
      if (keepHoursDraft(state, editor, idPromise) || typeof editor.load !== 'function') return
      const draft = readHoursDraft(id)
      const parsed = !draft && starter && starter.availability ? fromItems(starter.availability.items) : null
      const hours = draft || (parsed && parsed.hours)
      if (!hours) return
      const next = Object.assign({}, hours)
      if (!draft && starter && starter.timezone) next.timezone = starter.timezone
      editor.load(next)
      state.baseline = JSON.stringify(editor.read())
      if (!draft) editor.setStatus({ hoursSaved: true })
    }

    // Kaeser 2026-11-26 ("Connect calendar does nothing"): Google messages
    // went to the hours error, about 230 px above the Connect button, so a
    // click looked dead. They show in the calendar card, next to the button.
    // The line is made here (role alert, same class as the hours error) and
    // reused; an authored [data-calls-step-output="calendar-error"] wins.
    function showCalendarError(root, message) {
      const calendar = root.querySelector('[data-calls-step-element="calendar"]')
      let line = root.querySelector('[data-calls-step-output="calendar-error"]')
      if (!line && !message) return
      if (!line) {
        if (!calendar || !win.document || typeof win.document.createElement !== 'function') return showError(root, message)
        line = win.document.createElement('p')
        line.setAttribute('role', 'alert')
        line.setAttribute('data-calls-step-output', 'calendar-error')
        line.className = 'calls-step_error'
        calendar.appendChild(line)
      }
      line.textContent = message
      if (message && typeof line.scrollIntoView === 'function') line.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }

    function showError(root, message) {
      const error = root.querySelector('[data-calls-step-element="error"]')
      if (!error) return
      error.textContent = message
      // Kaeser 2026-11-18: step 6 scrolls inside a card with no visible
      // scrollbar, so an error above the fold looked like a dead Continue.
      if (message && typeof error.scrollIntoView === 'function') {
        error.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }
    }

    function isNextClick(event, stepEl) {
      const target = event.target
      if (!target || typeof target.closest !== 'function') return null
      // Build Profile multistep form: Next is [data-form="next-btn"] in the step.
      if (stepEl.getAttribute('data-form') === 'step') {
        const buildNext = target.closest('[data-form="next-btn"]')
        return buildNext && stepEl.contains(buildNext) ? buildNext : null
      }
      const group = target.closest('[data-form-flow-button-group]')
      if (!group || !stepEl.contains(group)) return null
      const explicit = target.closest('[data-form-flow-action]')
      if (explicit) return explicit.getAttribute('data-form-flow-action') === 'next' ? explicit : null
      const styled = target.closest('[data-button-style]')
      if (styled && styled.getAttribute('data-button-style') !== 'primary') return null
      return target.closest('button, a') || target
    }

    function wireStep(root, editor) {
      const stepEl = root.closest('[data-form-flow-element]') || root.closest('[data-form="step"]')
      if (!stepEl) return false
      let passThrough = false
      const state = rootState(root)

      stepEl.addEventListener('click', async function (event) {
        if (passThrough) return
        const nextEl = isNextClick(event, stepEl)
        if (!nextEl) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (state.busy) return
        const problem = editor.validate()
        if (problem) return showError(root, problem)
        state.busy = true
        try {
          await saveHours(editor, root)
          passThrough = true
          try { nextEl.click() } finally { passThrough = false }
        } catch (error) {
          warn('save failed', error && error.message)
          showError(root, await switchIsOpen(error) ? GOOGLE_SWITCH_OPEN : SAVE_ERROR)
        } finally {
          state.busy = false
        }
      }, true)

      wireConnect(root, editor)
      wireDisconnect(root, editor)
      return true
    }

    function rootState(root) {
      if (!stepState.has(root)) stepState.set(root, { busy: false, stopWatching: null, connectWired: false, disconnectWired: false, touched: false, baseline: '', draftTimer: null, draftId: '', hoursPending: false, pendingSave: null })
      return stepState.get(root)
    }

    async function saveHours(editor, root) {
      await save(editor, root)
      rootState(root).hoursPending = false
      editor.setStatus({ hoursSaved: true })
      clearHoursDraft(root)
    }

    // While a calendar switch is open the server refuses changed hours, and
    // #12047 does not say why. So after a refused save, ask for the switch itself.
    async function switchIsOpen(error) {
      if (!error || !error.status || !googleConnect || typeof googleConnect.switchIsOpen !== 'function') return false
      return googleConnect.switchIsOpen()
    }

    // Hours that waited for an open switch. Returns the message to show, or ''.
    // The connected signal and the closed pop-up can both ask: they share one save.
    function savePendingHours(editor, root) {
      const state = rootState(root)
      if (!state.pendingSave) {
        state.pendingSave = runPendingSave(editor, root).finally(function () { state.pendingSave = null })
      }
      return state.pendingSave
    }

    async function runPendingSave(editor, root) {
      if (!rootState(root).hoursPending) return ''
      const problem = editor.validate()
      let message = problem ? HOURS_FIRST + ' ' + problem : ''
      if (!problem) {
        try {
          await saveHours(editor, root)
          showError(root, '') // an earlier refused save (Next, Edit Profile autosave) left its message
        } catch (error) {
          warn('hours save after the calendar switch failed', error && error.message)
          message = await switchIsOpen(error) ? GOOGLE_SWITCH_OPEN : SAVE_ERROR
        }
      }
      if (message) showCalendarError(root, message)
      return message
    }

    // Connect Google (also "switch calendar" on Edit Profile): save the hours,
    // then send a pop-up reserved in the click to Google. While a switch is open
    // the hours wait, because only Google can finish it. One handler per root.
    function wireConnect(root, editor) {
      const state = rootState(root)
      if (state.connectWired) return
      state.connectWired = true
      root.querySelectorAll(settings.connectSelector || CONNECT).forEach(function (connect) {
        connect.addEventListener('click', async function (event) {
          event.preventDefault()
          if (state.busy) return
          const problem = editor.validate()
          if (problem) {
            // The hours are saved before Google opens, so they must be valid.
            showError(root, problem)
            return showCalendarError(root, HOURS_FIRST + ' ' + problem)
          }
          showCalendarError(root, '')
          if (state.stopWatching) { state.stopWatching(); state.stopWatching = null }
          if (!googleConnect) return showCalendarError(root, SAVE_ERROR)
          const tab = typeof win.open === 'function' ? win.open('about:blank', 'starters-google-connect', 'popup,width=520,height=720') : null
          if (!tab) return showCalendarError(root, 'Allow pop-ups for this site, then try again.')
          try { tab.opener = null } catch (_error) { /* ignore */ }
          state.busy = true
          editor.setStatus({ calendar: 'connecting' })
          let hoursDone = false
          try {
            try {
              await saveHours(editor, root)
            } catch (error) {
              if (!(await switchIsOpen(error))) throw error
              state.hoursPending = true
            }
            hoursDone = true
            const id = await memberId()
            const url = await googleConnect.start({ offerIntroCall: offerIntroCall(editor) })
            tab.location.replace(url)
            state.stopWatching = watchReturn(tab, id, editor, root)
          } catch (error) {
            tab.close()
            editor.setStatus({ calendar: 'disconnected' })
            warn('connect google failed', error && error.message)
            showCalendarError(root, hoursDone ? GOOGLE_START_ERROR : SAVE_ERROR)
          } finally {
            state.busy = false
          }
        })
      })
    }

    // Disconnect Google (Build Profile and Edit Profile, Kaeser 2026-12-03). The
    // Starter may not reach the dashboard yet, so the page does it with the
    // dashboard's endpoints:
    //   1. starter/get_by_memberstack/v3 reads the current grant;
    //   2. grants/delete/v3 (#1660) removes it (refused while the calendar has
    //      Requested or Confirmed calls);
    //   3. ensure-default/v3 (#12047, save()) makes the platform calendar from
    //      the hours above and keeps the Free call when its switch is on.
    //   4. the Paid call, which step 2 also deletes, is read before step 2 and
    //      created again after step 3 (2026-12-15). A failed read stops before
    //      step 2, so nothing changed.
    // If step 3 fails it runs once more; the status is read again at the end.
    function wireDisconnect(root, editor) {
      const state = rootState(root)
      if (state.disconnectWired) return
      state.disconnectWired = true
      const selector = settings.disconnectSelector === undefined ? DISCONNECT : settings.disconnectSelector
      if (!selector) return
      root.querySelectorAll(selector).forEach(function (button) {
        button.addEventListener('click', async function (event) {
          event.preventDefault()
          if (state.busy) return
          const problem = editor.validate()
          if (problem) {
            // The platform calendar is made from the hours, so they must be valid.
            showError(root, problem)
            return showCalendarError(root, HOURS_FIRST + ' ' + problem)
          }
          if (typeof win.confirm === 'function' && !win.confirm(DISCONNECT_CONFIRM)) return
          showCalendarError(root, '')
          if (state.stopWatching) { state.stopWatching(); state.stopWatching = null }
          state.busy = true
          setLoading(button, true)
          const shared = win.StartersCalendarGoogleConnect
          const paidCall = paidKeeper()
          let id = ''
          let removed = false
          let paidIntent = null
          let googleGone = false
          let resumed = false
          let saveFailed = false
          try {
            id = await memberId()
            const starter = await post(STARTER_PATH, { member_id: id })
            const grant = starter && starter.availability && starter.availability.manager === 'calendar' ? starter.nylas_grant_id : ''
            if (grant) {
              if (paidCall) paidIntent = await paidCall.capture(id)
              try {
                const result = await post('/grants/delete/v3', { in_grant_id: grant })
                if (!result || result.connected !== false) throw new Error('grants/delete returned no disconnected state')
              } catch (error) {
                if (paidCall && isActiveCalls(error)) paidCall.refused(id)
                // A timeout or a late server error can come after the delete: read the state.
                if (isActiveCalls(error) || !shared || typeof shared.grantIsGone !== 'function' || !(await shared.grantIsGone(post, id, grant))) throw error
                warn('the grant is gone although the delete failed', error && error.message)
              }
              removed = true
            } else if (paidCall) {
              // An earlier try may have removed Google but stopped before the Paid call.
              paidIntent = paidCall.kept(id)
            }
            googleGone = true
            try {
              await save(editor, root)
            } catch (error) {
              warn('platform calendar save failed, trying again', error && error.message)
              await save(editor, root)
            }
            editor.setStatus({ hoursSaved: true })
            clearHoursDraft(root)
            if (paidIntent) resumed = await paidCall.restore(id, paidIntent)
          } catch (error) {
            warn('disconnect google failed', error && error.message)
            showCalendarError(root, isActiveCalls(error) ? DISCONNECT_ACTIVE_CALLS : removed ? SAVE_ERROR : DISCONNECT_ERROR)
            saveFailed = removed
          } finally {
            await refreshStatus(editor)
            setLoading(button, false)
            state.busy = false
            const paidOn = typeof settings.afterDisconnect === 'function' && await settings.afterDisconnect({ removed: removed || resumed })
            // Last: the page reload above can clear the message line or turn the Paid call on.
            if (googleGone && !paidOn && paidCall && paidCall.kept(id)) showCalendarError(root, saveFailed ? SAVE_ERROR + ' ' + PAID_NOT_RESTORED : PAID_NOT_RESTORED)
          }
        })
      })
    }

    // The site button component shows its spinner with data-opp-loading.
    function setLoading(button, on) {
      button.setAttribute('aria-busy', String(on))
      if (button.getAttribute('data-opp-loading') !== null) button.setAttribute('data-opp-loading', String(on))
      const natives = button.tagName === 'BUTTON' ? [button] : Array.prototype.slice.call(button.querySelectorAll('button'))
      natives.forEach(function (native) { native.disabled = on })
    }

    function isActiveCalls(error) {
      const message = error && error.data && (error.data.message || error.data.error)
      return Boolean(error && error.status === 400 && typeof message === 'string' && ACTIVE_CALLS_REFUSAL.test(message))
    }

    function paidKeeper() {
      const shared = win.StartersCalendarGoogleConnect
      if (shared && typeof shared.createPaidCallKeeper === 'function') return shared.createPaidCallKeeper(win, { get, post, warn, wait: settings.wait })
      warn('calendar-google-connect.js is missing or older: a calendar change does not keep the Paid call')
      return null
    }

    // Puts back a Paid call that a calendar change left off. null = none waiting.
    async function recoverPaidCall() {
      const paidCall = paidKeeper()
      return paidCall ? paidCall.recover(await memberId()) : null
    }

    // The Starter saved the Paid call: terms that wait to be put back follow it.
    async function updatePaidCall(intent) {
      const paidCall = paidKeeper()
      if (paidCall) paidCall.update(await memberId(), intent)
    }

    // The Starter turned off the Paid call: there is nothing to put back.
    async function forgetPaidCall() {
      const paidCall = paidKeeper()
      if (paidCall) paidCall.forget(await memberId())
    }

    // The pop-up ended (connected, failed or closed): finish a Paid call it left
    // off, let the page read the settings again, then say what is still wrong.
    async function afterReturn(root, message) {
      let kept = null
      try { kept = await recoverPaidCall() } catch (error) { warn('paid call recovery failed', error && error.message) }
      const paidOn = typeof settings.afterConnect === 'function' && await settings.afterConnect({ paidKept: kept !== false })
      if (kept === false && !paidOn && paidKeeper().kept(await memberId())) showCalendarError(root, message ? message + ' ' + PAID_NOT_RESTORED : PAID_NOT_RESTORED)
    }

    // The server's own refusal text (it names what to do next), or a general one.
    function switchRefusedText(detail) {
      const text = typeof detail === 'string' ? detail.trim() : ''
      return text && text.length <= 400 && SWITCH_REFUSED_TEXT.test(text) ? text : GOOGLE_SWITCH_REFUSED
    }

    function watchReturn(tab, id, editor, root) {
      let channel = null
      let timer = null
      const stop = function () {
        win.removeEventListener('focus', onFocus)
        if (timer !== null) win.clearInterval(timer)
        if (channel) { channel.onmessage = null; channel.close(); channel = null }
      }
      const finish = async function () {
        const google = await refreshStatus(editor)
        if (google) stop()
        return google
      }
      const hoursThenReturn = async function () { return afterReturn(root, await savePendingHours(editor, root)) }
      // The pop-up still restores the Paid call after the grant is saved, so a
      // focus before its signal must not stop the watcher. The signal or the
      // closed pop-up does.
      const onFocus = function () { if (channel || rootState(root).hoursPending) refreshStatus(editor); else finish() }
      win.addEventListener('focus', onFocus)
      timer = win.setInterval(function () {
        if (tab.closed) {
          stop()
          refreshStatus(editor).then(hoursThenReturn)
        }
      }, 1000)
      if (typeof win.BroadcastChannel === 'function') {
        try {
          channel = new win.BroadcastChannel(RETURN_CHANNEL)
          channel.onmessage = function (event) {
            const data = event && event.data
            if (!data || data.memberId !== id) return
            if (data.type === 'calendar-connected') finish().then(hoursThenReturn)
            if (data.type === 'calendar-connect-failed') {
              const message = data.reason === 'taken' ? GOOGLE_TAKEN : data.reason === 'active-calls' ? GOOGLE_ACTIVE_CALLS
                : data.reason === 'switch-open' ? GOOGLE_SWITCH_OPEN
                : data.reason === 'switch-refused' ? switchRefusedText(data.detail) : GOOGLE_ERROR
              stop()
              showCalendarError(root, message)
              refreshStatus(editor).then(function () { return afterReturn(root, message) })
            }
          }
        } catch (_error) {
          channel = null
        }
      }
      return stop
    }

    function warn() {
      if (win.console) win.console.warn.apply(win.console, ['[onboarding-calendar]'].concat(Array.prototype.slice.call(arguments)))
    }

    // Create the shared Google connect. Returns true when this page is the
    // pop-up Google sent back; the connection is then finished here.
    function setupGoogle() {
      const shared = win.StartersCalendarGoogleConnect
      if (!shared || googleConnect) return false
      googleConnect = shared.createGoogleConnect(win, { get, post, memberId, callback: shared.pendingCallback || null })
      if (!googleConnect.returnPending()) return false
      googleConnect.completeReturn()
      return true
    }

    function mount() {
      if (setupGoogle()) return 0
      const api = win.StarterProfileCallsStep
      if (!api) return 0
      let count = 0
      win.document.querySelectorAll(ROOT_BY_ROUTE(win.location.pathname.replace(/\/$/, ''))).forEach(function (root) {
        const editor = api.editorFor(root)
        if (!editor) return
        if (wireStep(root, editor)) {
          count++
          if (BUILD_PROFILE_ROUTES.has(win.location.pathname.replace(/\/$/, ''))) restoreBuildProfileHours(root, editor)
          else refreshStatus(editor)
        }
      })
      return count
    }

    return { mount, save, refreshStatus, wireStep, wireConnect, wireDisconnect, setupGoogle, recoverPaidCall, updatePaidCall, forgetPaidCall, request, post, get, memberId }
  }

  const exported = { bootAllowed, to24h, toItems, fromItems, createController }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported
    return
  }
  // Shared with v3/edit-profile-calls.js (Edit Profile v2), which loads this
  // file but boots on its own route. Exposing it starts nothing.
  if (!global.StartersOnboardingCalendar) global.StartersOnboardingCalendar = exported
  if (global.__startersOnboardingCalendarBooted || !bootAllowed(global)) return
  global.__startersOnboardingCalendarBooted = true

  function boot() { createController(global).mount() }
  if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', boot, { once: true })
  else boot()
})(typeof window === 'undefined' ? globalThis : window)
