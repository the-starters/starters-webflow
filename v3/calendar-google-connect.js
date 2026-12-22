/**
 * Shared Google Calendar connect for Starter pages other than the dashboard
 * (JP 2026-11-09: Google sign-in returns to the page that started it).
 *
 * Pages: Build Profile step 6 (/build-profile/{consult,full-profile}(-test),
 * Jai 2026-11-12), /starter-onboarding-v2 (rollback only), and the Edit
 * Profile v2 Calls tab on the staff-only /starter-edit-profile-test
 * (v3/edit-profile-calls.js, JP 2026-11-12; connect and switch calendar).
 * Each page path must be on the #1456/#1457 redirect allowlist. The dashboard keeps its own flow in scheduling-availability-section.js
 * and is not changed by this module.
 *
 *   start()   POST grants/oauth/v3 (#1456) with redirect_uri = this page
 *             (origin + path, no query). Stores a one-time intent for this
 *             member and page, then returns the Google URL. The caller opens
 *             it in a popup reserved in the click, so the first tab keeps its
 *             form state.
 *   return    Google sends the popup back to the same page with ?code&state,
 *             or (hosted auth) ?grant_id&success=true&state.
 *             The params are taken off the URL at load. completeReturn()
 *             checks state == member and the stored intent (same member, same
 *             redirect_uri, max 15 min), then:
 *               1. reads the Starter row (hours + current grant),
 *               2. grants/add/v3 (#1457) with the hosted grant_id as
 *                  in_grant_id and the same redirect_uri. If the Google
 *                  account belongs to another Starter (403) it stops here and
 *                  the current calendar stays. If #1457 refuses to bind over
 *                  the current grant, the same endpoint is asked to switch
 *                  with the calls kept (in_preserve_bookings, 2026-12-16): the
 *                  old grant, its calls and the Free and Paid offers stay, so
 *                  2 is the last step. This never runs before the "another
 *                  Starter" check: a refusal after the server starts a switch
 *                  leaves that switch open. If the switch is off for this
 *                  Starter, or is refused and a grants/delete/v3 dry run proves
 *                  that no switch is open, the older way runs:
 *                  grants/delete/v3 (#1660) removes that grant and
 *                  grants/add/v3 runs once more.
 *                  With an OAuth code (single-use) the order is delete, then
 *                  add, as before.
 *               4. onboarding/calendar/ensure-default/v3 (#12047) with the same
 *                  hours and timezone: manager "calendar" for a Google grant, Free config.
 *             A hosted return of the Starter's current grant skips 2, but first
 *             finishes a switch kept in this browser, or stops if the dry run
 *             says a switch is open.
 *             Paid call (2026-12-15): grants/delete/v3 also deletes the Paid
 *             call, and #12047 puts back only the Free call. So the active Paid
 *             call is read before the delete (a failed read stops here, nothing
 *             changed) and is created again after 4, as the dashboard did
 *             (scheduling-availability-section.js). If that fails twice the
 *             calendar still counts as connected, with reason 'paid-not-restored'.
 *             If the add fails after a delete, #12047 runs again to put the platform
 *             calendar back. If only 4 fails, it is tried once more and a
 *             success there counts as connected. A cancel at Google changes
 *             nothing.
 *             Result: BroadcastChannel 'starters-calendar-connect-return'
 *             {type: 'calendar-connected' | 'calendar-connect-failed',
 *             memberId, reason?: 'taken' | 'active-calls' | 'paid-not-restored' | 'switch-open' | 'switch-refused',
 *             detail?: server refusal text (switch-refused only)}, then the popup closes (or says it can be closed).
 */
;(function (global) {
  'use strict'

  const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
  const SCHEDULING = XANO + '/api:tCpV3oqd'
  const INTENT_KEY = 'starters-google-connect-intent'
  const RETURN_CHANNEL = 'starters-calendar-connect-return'
  const INTENT_MAX_AGE_MS = 15 * 60 * 1000
  const PAID_KEEP_KEY = 'starters-paid-call-keep:'
  const PAID_KEEP_MAX_AGE_MS = 60 * 60 * 1000
  const RESTORE_POLL_MS = 3000
  const SWITCH_KEY = 'starters-calendar-switch:'
  const SWITCH_TRIES = 6
  const CALLBACK_KEYS = ['code', 'state', 'grant_id', 'success', 'email', 'provider', 'error', 'error_code', 'error_description', 'error_uri']
  const OVERLAY_ID = 'starters-google-connect-return'
  const COPY = {
    working: 'Connecting your Google Calendar…',
    done: 'Google Calendar connected. You can close this tab.',
    'paid-not-restored': 'Google Calendar connected. Check that your paid call is on in Edit Profile, under Calls. You can close this tab.',
    failed: 'We couldn’t connect your Google Calendar. Close this tab and try again.',
    taken: 'This Google account is already connected to another Starter. Close this tab and use a different Google account.',
    'active-calls': 'You have Requested or Confirmed calls on your current calendar. Decline or cancel them, or wait until they end, then connect Google again. You can close this tab.',
  }
  COPY['switch-refused'] = 'Your calendar was not switched. Nothing was changed and your calls are safe. Close this tab and try again. If it still fails, contact support.'
  COPY['switch-open'] = 'Your calendar switch didn’t finish. Your calls are safe. Close this tab and connect the Google account you chose for the switch again. If it still fails, contact support.'
  // Checked before anything else on the server, so that request started nothing.
  const SWITCH_OFF = /preservation is not enabled/i
  const REPLACE_REFUSAL = /requires preservation mode/i
  // Scheduling/replace_default_calendar_v3 (fn 4946): the switch has started and
  // is still running, or it stopped part-way and needs the same request again.
  const SWITCH_OTHER = /resolve the previous calendar switch/i
  const SWITCH_RUNNING = /switch is already in progress/i
  // fn 4946 refused before any change and closed that switch. Every refusal text
  // has "Nothing was changed" (and also "complete the calendar switch", so check
  // this first). Do not ask again and do not say the switch is half done.
  const SWITCH_REFUSED = /nothing was changed/i
  const SWITCH_OPEN = /needs reconciliation|requires reconciliation|reconcile before retrying|resolve the previous calendar switch|complete the calendar switch/i
  // grants/delete/v3 (#1660) checks this before anything else, also in a dry run.
  const DELETE_SWITCH_OPEN = /complete the calendar switch before disconnecting/i
  const TAKEN_MESSAGE = 'Google calendar is already connected to another Starter'
  // grants/delete/v3 (#1660, fn 4066) refuses to remove the current calendar while it
  // has pending, rescheduled or upcoming confirmed calls (400). Older and current wording.
  const ACTIVE_CALLS_REFUSAL = /resolve (?:active bookings|pending and upcoming calls)/i

  function messageOf(error) {
    const message = error && error.data && (error.data.message || error.data.error)
    return typeof message === 'string' ? message : ''
  }

  function isSwitchOpen(error) {
    return Boolean(error && (error.switchOpen || SWITCH_OPEN.test(messageOf(error))))
  }

  function hasActiveCalls(error) {
    const message = error && error.data && (error.data.message || error.data.error)
    return Boolean(error && error.status === 400 && typeof message === 'string' && ACTIVE_CALLS_REFUSAL.test(message))
  }

  // grants/add/v3 (#1457) refuses a Google account that another Starter uses (403).
  function isTaken(error) {
    const message = error && error.data && (error.data.message || error.data.error)
    return Boolean(error && error.status === 403 && typeof message === 'string' && message.indexOf(TAKEN_MESSAGE) !== -1)
  }

  // Keeps the Paid call across a grants/delete/v3 (#1660). capture() before the
  // delete, restore() when the new calendar is ready; the dashboard does the same
  // (capturePaidCallIntent / restorePaidCallIntent). The terms also stay in this
  // browser for up to one hour, so a timeout, a failed step or a closed
  // pop-up can finish later: recover() on the first tab or the next page load,
  // capture() on the next calendar change.
  function createPaidCallKeeper(win, deps) {
    const PAID_GET = '/starter/paid-call-settings/get/v3'
    const PAID_UPSERT = '/starter/paid-call-settings/upsert/v3'
    const STRIPE_STATUS = XANO + '/api:KZf7nFnk/stripe_connect/status/v3'
    const wait = deps.wait || function (ms) { return new Promise(function (resolve) { win.setTimeout(resolve, ms) }) }

    function readKept(id) {
      try {
        const kept = JSON.parse(win.localStorage.getItem(PAID_KEEP_KEY + id) || 'null')
        if (kept && kept.v === 1 && valid(kept.intent) && Date.now() - kept.at >= 0 && Date.now() - kept.at <= PAID_KEEP_MAX_AGE_MS) return kept.intent
      } catch (_error) { /* unreadable: nothing kept */ }
      return null
    }

    function keep(id, intent) {
      win.localStorage.setItem(PAID_KEEP_KEY + id, JSON.stringify({ v: 1, at: Date.now(), intent }))
    }

    function update(id, intent) {
      if (!readKept(id)) return
      const entry = JSON.parse(win.localStorage.getItem(PAID_KEEP_KEY + id))
      const next = { title: intent.title, price_cents: intent.price_cents, duration_minutes: intent.duration_minutes }
      win.localStorage.setItem(PAID_KEEP_KEY + id, JSON.stringify({ v: 1, at: entry.at, intent: next }))
    }

    function forget(id) {
      try { win.localStorage.removeItem(PAID_KEEP_KEY + id) } catch (_error) { /* it expires */ }
    }

    async function readPaid() {
      let value
      try {
        value = await deps.get(PAID_GET)
      } catch (error) {
        // 404 = no Starter profile row yet (Build Profile), so no Paid call.
        if (error && error.status === 404) return { active: null, fresh: true }
        throw error
      }
      if (!value || !Array.isArray(value.services)) throw new Error('paid-call settings read returned an invalid response')
      const active = value.services.filter(function (service) { return service && service.active === true })
      if (active.length > 1) throw new Error('more than one active paid call')
      return { active: active[0] || null, fresh: !(value.readiness && value.readiness.stripe_readiness_fresh === false) }
    }

    function terms(service) {
      return {
        title: String(service.title || '').trim(),
        price_cents: Number(service.price_cents),
        duration_minutes: Number(service.duration),
      }
    }

    // #2925 refuses anything else, so it could not be put back.
    function valid(intent) {
      return Boolean(intent) && typeof intent.title === 'string' && intent.title.length >= 3 && intent.title.length <= 140 &&
        Number.isInteger(intent.price_cents) && intent.price_cents >= 100 && intent.price_cents <= 100000 && intent.price_cents % 100 === 0 &&
        [15, 30, 45, 60].indexOf(intent.duration_minutes) !== -1
    }

    let capturedActive = false

    async function capture(id) {
      const service = (await readPaid()).active
      capturedActive = Boolean(service)
      // No active call: an earlier calendar change may have left one to put back.
      if (!service) return readKept(id)
      const intent = terms(service)
      if (!valid(intent)) throw new Error('the paid call cannot be kept')
      keep(id, intent)
      return intent
    }

    function refused(id) {
      if (capturedActive) forget(id)
    }

    // true = a Paid call is on.
    async function isOn(intent) {
      const active = (await readPaid()).active
      if (!active) return false
      const now = terms(active)
      if (now.title === intent.title && now.price_cents === intent.price_cents && now.duration_minutes === intent.duration_minutes) return true
      // The Starter saved other terms in the meantime: theirs win.
      if (deps.warn) deps.warn('a different paid call is active; keeping it')
      return true
    }

    // true = a Paid call was already on, so nothing was saved.
    async function restoreOnce(id) {
      const before = await readPaid()
      if (before.active) return true
      if (!before.fresh) {
        // #2925 saves with a Stripe status older than 24 h, but then fn 280 takes
        // the Paid call off the public profile. Read Stripe again first.
        try { await deps.post(STRIPE_STATUS, {}) } catch (error) { if (deps.warn) deps.warn('stripe status read failed', error && error.message) }
      }
      const intent = readKept(id)
      if (!intent) return false
      await deps.post(PAID_UPSERT, {
        config_id: null,
        title: intent.title,
        price_cents: intent.price_cents,
        duration_minutes: intent.duration_minutes,
        expected_revision: 0,
        idempotency_key: 'paid-call-calendar-transition:' + newId(),
      })
      if (!(await isOn(intent))) throw new Error('the paid call did not read back')
      return false
    }

    // true = on again (or nothing to restore). After a failed save, #2925 refuses
    // a new one until the first command ends, so wait for it before a second try.
    async function restore(id, intent) {
      if (!intent) return true
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await restoreOnce(id)
          forget(id)
          return true
        } catch (error) {
          if (deps.warn) deps.warn('paid call restore failed', error && error.message)
        }
        for (let poll = 0; poll < 3; poll++) {
          await wait(RESTORE_POLL_MS)
          try {
            if (await isOn(intent)) { forget(id); return true }
          } catch (_error) { /* read again */ }
        }
      }
      return false
    }

    // One quick try. null = nothing was waiting; false = still off, kept for later.
    // A call that is already on can be the old one, with its delete still running:
    // the terms stay.
    async function recover(id) {
      if (!readKept(id)) return null
      try {
        if (!(await restoreOnce(id))) forget(id)
        return true
      } catch (error) {
        if (deps.warn) deps.warn('paid call recovery failed', error && error.message)
        return false
      }
    }

    return { capture, refused, restore, recover, update, forget, kept: readKept }
  }

  // true only when the server says this grant is no longer the Starter's calendar.
  async function grantIsGone(post, id, grant) {
    try {
      const now = await post('/starter/get_by_memberstack/v3', { member_id: id })
      return Boolean(now) && now.nylas_grant_id !== grant
    } catch (_error) {
      return false
    }
  }

  function newId() {
    const crypto = global.crypto
    if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  }

  // Safari's tracking protection gives a script from another domain an empty
  // location.search after a cross-site return. The page head keeps a copy:
  // <script>window.__startersReturnSearch = location.search</script>
  // The live value wins, so browsers without the protection work as before.
  function takeReturnSearch(win) {
    const saved = win.__startersReturnSearch
    try { delete win.__startersReturnSearch } catch (_error) { win.__startersReturnSearch = '' }
    return win.location.search || (typeof saved === 'string' ? saved : '')
  }

  // Taken once at load so the code never stays in the address bar or history.
  function captureCallback(win) {
    let params
    try { params = new URLSearchParams(takeReturnSearch(win)) } catch (_error) { return null }
    const code = params.get('code')
    // The live Nylas app uses hosted auth: Google comes back with grant_id +
    // success=true and no code (seen 2026-11-12). Accept both shapes, like the
    // dashboard (scheduling-availability-section.js).
    const grantId = params.get('grant_id')
    const hasError = Boolean(params.get('error') || params.get('error_code'))
    if (!code && !grantId && !hasError) return null
    const callback = {
      code: code || '',
      grantId: grantId || '',
      success: params.get('success') || '',
      state: params.get('state') || '',
      hasError,
    }
    CALLBACK_KEYS.forEach(function (key) { params.delete(key) })
    const rest = params.toString()
    try {
      win.history.replaceState(win.history.state, '', win.location.pathname + (rest ? '?' + rest : '') + (win.location.hash || ''))
    } catch (_error) { /* keep going: the code is single-use */ }
    return callback
  }

  function pageRedirectUri(win) {
    return win.location.origin + win.location.pathname.replace(/\/$/, '')
  }

  function createGoogleConnect(win, deps) {
    const post = deps.post
    const memberId = deps.memberId
    // An older onboarding-calendar.js passes no get: the Paid call is then not kept.
    const paidCall = typeof deps.get === 'function' ? createPaidCallKeeper(win, { get: deps.get, post, warn, wait: deps.wait }) : null
    const wait = deps.wait || function (ms) { return new Promise(function (resolve) { win.setTimeout(resolve, ms) }) }
    const callback = deps.callback === undefined ? captureCallback(win) : deps.callback

    function readIntent() {
      try {
        const raw = win.localStorage.getItem(INTENT_KEY)
        return raw ? JSON.parse(raw) : null
      } catch (_error) {
        return null
      }
    }

    function clearIntent() {
      try { win.localStorage.removeItem(INTENT_KEY) } catch (_error) { /* storage unavailable */ }
    }

    // The server finishes a half-done switch only for the same transition ID, so
    // every ID stays in this browser until a switch is complete or the server
    // proves that none is open. Last used is last. v1 held one entry.
    function readSwitches(id) {
      try {
        const kept = JSON.parse(win.localStorage.getItem(SWITCH_KEY + id) || 'null')
        const entries = kept && kept.v === 1 ? [kept] : kept && kept.v === 2 && Array.isArray(kept.switches) ? kept.switches : []
        return entries.filter(function (entry) { return entry && entry.transitionId && entry.from && entry.to })
      } catch (_error) { /* unreadable: nothing kept */ }
      return []
    }

    function forgetSwitches(id) {
      try { win.localStorage.removeItem(SWITCH_KEY + id) } catch (_error) { /* storage unavailable */ }
    }

    // The server closed this one switch: keep the IDs of any other open switch.
    function forgetSwitch(id, done) {
      const rest = readSwitches(id).filter(function (entry) { return entry.transitionId !== done.transitionId })
      if (!rest.length) return forgetSwitches(id)
      try { win.localStorage.setItem(SWITCH_KEY + id, JSON.stringify({ v: 2, switches: rest })) } catch (_error) { /* storage unavailable */ }
    }

    // starter/get_by_memberstack/v3 gives the owner the open switch of the Starter
    // (open_calendar_switch), so a browser that never held the ID can continue it.
    // to is null while the server has no new calendar for that switch yet. A
    // switch to the platform calendar (target) is not one that Google can finish.
    function serverSwitch(starter) {
      const open = starter && starter.open_calendar_switch
      const text = function (value) { return typeof value === 'string' && value.length > 0 }
      if (!open || typeof open !== 'object' || !text(open.transition_id) || !text(open.from)) return null
      if (text(open.target) && open.target !== 'calendar') return null
      return { transitionId: open.transition_id, from: open.from, to: text(open.to) ? open.to : null }
    }

    // Any switch the server reports, used or not, blocks the older delete-and-reconnect way.
    function serverHasSwitch(starter) {
      const open = starter && starter.open_calendar_switch
      return Boolean(open) && typeof open === 'object'
    }

    // 'open', 'clear' or 'unclear'. The dry run changes nothing.
    async function checkOpenSwitch(currentGrant) {
      try {
        await post('/grants/delete/v3', { in_grant_id: currentGrant, in_dry_run: true })
        return 'clear'
      } catch (error) {
        if (DELETE_SWITCH_OPEN.test(messageOf(error))) return 'open'
        return hasActiveCalls(error) ? 'clear' : 'unclear'
      }
    }

    // true only when the server says a calendar switch of this Starter is open.
    async function switchIsOpen() {
      try {
        const starter = await post('/starter/get_by_memberstack/v3', { member_id: await memberId() })
        return Boolean(starter && starter.nylas_grant_id) && await checkOpenSwitch(starter.nylas_grant_id) === 'open'
      } catch (_error) {
        return false
      }
    }

    // Switches with every call kept. true = done. false = no switch started and
    // none is open, so the older way can run. Anything less certain throws.
    // starter: the profile read. Only one switch can be open, so the server ID
    // is used before a kept ID for the same two calendars.
    async function switchKeepingCalls(id, from, currentGrant, payload, starter) {
      const to = payload.in_grant_id
      const server = serverSwitch(starter)
      const serverOpen = serverHasSwitch(starter)
      const earlier = readSwitches(id)
      const known = server && server.from === from && (server.to === to || server.to === null) ? { transitionId: server.transitionId, from, to } : null
      const current = known || earlier.find(function (entry) { return entry.from === from && entry.to === to }) || { transitionId: newId(), from, to }
      const switches = earlier.filter(function (entry) {
        return entry !== current && entry.transitionId !== current.transitionId && !(known && entry.from === from && entry.to === to)
      }).concat(current)
      win.localStorage.setItem(SWITCH_KEY + id, JSON.stringify({ v: 2, switches }))
      const body = Object.assign({}, payload, {
        in_preserve_bookings: true,
        in_replace_grant_id: from,
        in_transition_id: current.transitionId,
      })
      let unknown = false
      let retriedOpen = false
      for (let attempt = 0; attempt < SWITCH_TRIES; attempt++) {
        if (attempt) await wait(RESTORE_POLL_MS)
        try {
          const result = await post('/grants/add/v3', body)
          if (!result || result.transition_id !== current.transitionId || result.grant_id !== to ||
              result.previous_grant_retained !== true || result.default_selected !== true || result.services_ready !== true) {
            throw Object.assign(new Error('calendar switch returned no complete result'), { switchOpen: true })
          }
          forgetSwitches(id)
          return true
        } catch (error) {
          if (error.switchOpen) throw error
          const message = messageOf(error)
          if (SWITCH_REFUSED.test(message)) {
            warn('calendar switch refused, nothing changed', message)
            forgetSwitch(id, current)
            throw Object.assign(error, { switchRefused: true })
          }
          // A switch to another account is open: its ID is still kept.
          if (SWITCH_OTHER.test(message)) throw error
          // No answer (timeout, network) or still running: ask again, same ID.
          if (!message || SWITCH_RUNNING.test(message)) { unknown = true; continue }
          if (isSwitchOpen(error)) {
            unknown = true
            if (retriedOpen) break
            retriedOpen = true
            continue
          }
          const neverStarted = SWITCH_OFF.test(message) && !earlier.length
          if (!unknown && !serverOpen && (neverStarted || await checkOpenSwitch(currentGrant) === 'clear')) {
            warn('calendar switch with calls kept was refused', message)
            forgetSwitches(id)
            return false
          }
          throw Object.assign(error, { switchOpen: true })
        }
      }
      throw Object.assign(new Error('calendar switch did not finish'), { switchOpen: true })
    }

    // options.offerIntroCall: the Free call choice on the page that started the
    // connection (Build Profile has a switch; onboarding always offers it).
    async function start(options) {
      const id = await memberId()
      const redirectUri = pageRedirectUri(win)
      const offerIntroCall = !(options && options.offerIntroCall === false)
      const data = await post('/grants/oauth/v3', { in_provider: 'google', in_redirect_uri: redirectUri })
      const url = data && data.response && data.response.result && data.response.result.data && data.response.result.data.url
      if (!url || !/^https:\/\//.test(url)) throw new Error('grants/oauth returned no URL')
      win.localStorage.setItem(INTENT_KEY, JSON.stringify({ memberId: id, redirectUri, offerIntroCall, createdAt: Date.now() }))
      return url
    }

    function returnPending() {
      return Boolean(callback)
    }

    async function completeReturn() {
      if (!callback) return null
      showOverlay('working')
      let id = null
      let deleted = false
      let added = false
      let defaults = null
      let paidIntent = null
      const ensureDefaults = async function () {
        await post('/onboarding/calendar/ensure-default/v3', defaults)
      }
      // The calendar is connected: a Paid call that stays off is reported, not a failure.
      const finishConnected = async function () {
        return connected(id, paidCall ? await paidCall.restore(id, paidIntent) : true)
      }
      try {
        id = await memberId()
        const intent = readIntent()
        clearIntent()
        const age = intent ? Date.now() - intent.createdAt : -1
        if (!intent || intent.memberId !== id || intent.redirectUri !== pageRedirectUri(win) || !(age >= 0 && age <= INTENT_MAX_AGE_MS)) {
          throw new Error('return was not started on this page')
        }
        if (callback.state !== id) throw new Error('state does not match the member')
        if (callback.hasError || !(callback.code || callback.grantId)) throw new Error('cancelled at Google')
        if (!callback.code && callback.success !== 'true') throw new Error('hosted auth did not report success')

        const starter = await post('/starter/get_by_memberstack/v3', { member_id: id })
        defaults = {
          member_id: id,
          availability: { items: (starter && starter.availability && starter.availability.items) || {} },
          in_timezone: (starter && starter.timezone) || '',
          offer_intro_call: intent.offerIntroCall !== false,
        }
        const grantPayload = {
          member_id: id,
          in_redirect_uri: intent.redirectUri,
          in_state: callback.state,
        }
        if (callback.code) grantPayload.code = callback.code
        else grantPayload.in_grant_id = callback.grantId
        if (!callback.code && starter && starter.nylas_grant_id === callback.grantId) {
          // A switch can stop after the new calendar is selected: finish it first.
          const kept = readSwitches(id)
          const server = serverSwitch(starter)
          const open = server && server.to === callback.grantId ? server : kept.filter(function (entry) { return entry.to === callback.grantId }).pop()
          if (open) {
            if (await switchKeepingCalls(id, open.from, callback.grantId, grantPayload, starter)) return finishConnected()
          } else {
            const state = serverHasSwitch(starter) ? 'open' : await checkOpenSwitch(callback.grantId)
            if (state === 'open' || (kept.length && state !== 'clear')) {
              throw Object.assign(new Error('calendar switch is still open'), { switchOpen: true })
            }
            if (state === 'clear') forgetSwitches(id)
          }
          added = true
          // An earlier try may have connected this account but stopped before its Paid call.
          if (paidCall) paidIntent = paidCall.kept(id)
          await ensureDefaults()
          return finishConnected()
        }
        const removeCurrent = async function () {
          if (paidCall) paidIntent = await paidCall.capture(id)
          try {
            const removed = await post('/grants/delete/v3', { in_grant_id: starter.nylas_grant_id })
            if (!removed || removed.connected !== false) throw new Error('grants/delete returned no disconnected state')
          } catch (error) {
            // A timeout or a late server error can come after the delete: read the state.
            if (paidCall && hasActiveCalls(error)) paidCall.refused(id)
            deleted = !hasActiveCalls(error) && await grantIsGone(post, id, starter.nylas_grant_id)
            throw error
          }
          deleted = true
          forgetSwitches(id)
        }
        let grant = null
        if (starter && starter.nylas_grant_id && !callback.code) {
          // Hosted grant: try it first. #1457 checks "used by another Starter"
          // before it refuses to bind over the current grant, so a refused
          // Google account never removes the Starter's calendar (Kaeser
          // 2026-11-16: two refused connects removed the platform calendar and
          // its Free call). Only the "replace" refusal removes and retries.
          // Without an answer it is asked once more: it cannot bind over the
          // current grant, so a repeat is safe. Other errors change nothing.
          const tryAdd = function () { return post('/grants/add/v3', grantPayload) }
          try {
            grant = await tryAdd().catch(function (error) {
              if (messageOf(error)) throw error
              return tryAdd()
            })
          } catch (error) {
            if (!REPLACE_REFUSAL.test(messageOf(error))) throw error
            if (await switchKeepingCalls(id, starter.nylas_grant_id, starter.nylas_grant_id, grantPayload, starter)) return finishConnected()
            await removeCurrent()
            grant = await post('/grants/add/v3', grantPayload)
          }
        } else {
          // An OAuth code is single-use, so it gets one grants/add/v3 call.
          if (starter && starter.nylas_grant_id) await removeCurrent()
          grant = await post('/grants/add/v3', grantPayload)
        }
        if (!grant || !grant.grant_id) throw new Error('grants/add returned no grant')
        added = true
        await ensureDefaults()
        return finishConnected()
      } catch (error) {
        warn('google return failed', error && error.message)
        if (added) {
          try {
            await ensureDefaults()
            return finishConnected()
          } catch (retryError) {
            warn('google defaults retry failed', retryError && retryError.message)
          }
        } else if (deleted) {
          try {
            await ensureDefaults()
            if (paidCall) await paidCall.restore(id, paidIntent)
          } catch (restoreError) {
            warn('platform restore failed', restoreError && restoreError.message)
          }
        }
        const reason = error && error.switchRefused ? 'switch-refused' : isSwitchOpen(error) ? 'switch-open' : isTaken(error) ? 'taken' : hasActiveCalls(error) ? 'active-calls' : undefined
        const detail = reason === 'switch-refused' ? messageOf(error) : ''
        if (id) signal('calendar-connect-failed', id, reason, detail)
        showOverlay(reason || 'failed', detail)
        return false
      }
    }

    function connected(id, paidKept) {
      const reason = paidKept ? undefined : 'paid-not-restored'
      signal('calendar-connected', id, reason)
      showOverlay(reason || 'done')
      if (paidKept) closeSoon()
      return true
    }

    // detail: the server's refusal text for 'switch-refused', so the first tab shows it too.
    function signal(type, id, reason, detail) {
      if (typeof win.BroadcastChannel !== 'function') return
      try {
        const channel = new win.BroadcastChannel(RETURN_CHANNEL)
        const message = reason ? { type, memberId: id, reason } : { type, memberId: id }
        if (reason && detail) message.detail = detail
        channel.postMessage(message)
        channel.close()
      } catch (_error) { /* the first tab also re-reads on focus */ }
    }

    function closeSoon() {
      win.setTimeout(function () {
        try { win.close() } catch (_error) { /* the message tells the Starter to close it */ }
      }, 1200)
    }

    // detail: the server's own refusal text, shown in place of the general copy.
    function showOverlay(state, detail) {
      const doc = win.document
      if (!doc || !doc.body) return
      doc.documentElement.setAttribute('data-google-connect-return', state)
      let overlay = doc.getElementById(OVERLAY_ID)
      if (!overlay) {
        overlay = doc.createElement('div')
        overlay.id = OVERLAY_ID
        overlay.setAttribute('role', 'status')
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background:#fff;color:#111;font:500 18px/1.4 system-ui,sans-serif;text-align:center'
        doc.body.appendChild(overlay)
      }
      overlay.textContent = detail || COPY[state]
    }

    function warn() {
      if (win.console) win.console.warn.apply(win.console, ['[calendar-google-connect]'].concat(Array.prototype.slice.call(arguments)))
    }

    return { start, returnPending, completeReturn, switchIsOpen }
  }

  const exported = { captureCallback, pageRedirectUri, createGoogleConnect, createPaidCallKeeper, grantIsGone, RETURN_CHANNEL, INTENT_KEY }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported
    return
  }
  // Capture at load, before any other script can read or rewrite the URL.
  if (!global.StartersCalendarGoogleConnect) {
    exported.pendingCallback = captureCallback(global)
    global.StartersCalendarGoogleConnect = exported
  }
})(typeof window === 'undefined' ? globalThis : window)
