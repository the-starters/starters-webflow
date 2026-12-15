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
 *                  the current grant, grants/delete/v3 (#1660) removes that
 *                  grant and grants/add/v3 runs once more.
 *                  With an OAuth code (single-use) the order is delete, then
 *                  add, as before.
 *               4. onboarding/calendar/ensure-default/v3 (#12047) with the same
 *                  hours and timezone: manager "calendar" for a Google grant, Free config.
 *             A hosted return of the Starter's current grant skips 2.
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
 *             memberId, reason?: 'taken' | 'active-calls' | 'paid-not-restored'}, then the popup closes (or says it can be closed).
 */
;(function (global) {
  'use strict'

  const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
  const SCHEDULING = XANO + '/api:tCpV3oqd'
  const INTENT_KEY = 'starters-google-connect-intent'
  const RETURN_CHANNEL = 'starters-calendar-connect-return'
  const INTENT_MAX_AGE_MS = 15 * 60 * 1000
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
  const TAKEN_MESSAGE = 'Google calendar is already connected to another Starter'
  // grants/delete/v3 (#1660, fn 4066) refuses to remove the current calendar while it
  // has pending, rescheduled or upcoming confirmed calls (400). Older and current wording.
  const ACTIVE_CALLS_REFUSAL = /resolve (?:active bookings|pending and upcoming calls)/i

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
  // delete, restore() when the new calendar is ready. The same contract as the
  // dashboard's capturePaidCallIntent / restorePaidCallIntent.
  function createPaidCallKeeper(deps) {
    const PAID_GET = '/starter/paid-call-settings/get/v3'
    const PAID_UPSERT = '/starter/paid-call-settings/upsert/v3'

    async function activePaidCall() {
      let value
      try {
        value = await deps.get(PAID_GET)
      } catch (error) {
        // 404 = no Starter profile row yet (Build Profile), so no Paid call.
        if (error && error.status === 404) return null
        throw error
      }
      if (!value || !Array.isArray(value.services)) throw new Error('paid-call settings read returned an invalid response')
      const active = value.services.filter(function (service) { return service && service.active === true })
      if (active.length > 1) throw new Error('more than one active paid call')
      return active[0] || null
    }

    function terms(service) {
      return {
        title: String(service.title || '').trim(),
        price_cents: Number(service.price_cents),
        duration_minutes: Number(service.duration),
      }
    }

    function same(service, intent) {
      const now = terms(service)
      return now.title === intent.title && now.price_cents === intent.price_cents && now.duration_minutes === intent.duration_minutes
    }

    async function capture() {
      const service = await activePaidCall()
      if (!service) return null
      const intent = terms(service)
      // #2925 refuses anything else, so it could not be put back.
      if (
        intent.title.length < 3 || intent.title.length > 140 ||
        !Number.isInteger(intent.price_cents) || intent.price_cents < 100 || intent.price_cents > 100000 || intent.price_cents % 100 !== 0 ||
        [15, 30, 45, 60].indexOf(intent.duration_minutes) === -1
      ) throw new Error('the paid call cannot be kept')
      return intent
    }

    async function restoreOnce(intent) {
      const existing = await activePaidCall()
      if (existing) {
        if (same(existing, intent)) return
        throw new Error('another paid call is active')
      }
      await deps.post(PAID_UPSERT, {
        config_id: null,
        title: intent.title,
        price_cents: intent.price_cents,
        duration_minutes: intent.duration_minutes,
        expected_revision: 0,
        idempotency_key: 'paid-call-calendar-transition:' + newId(),
      })
      const saved = await activePaidCall()
      if (!saved || !same(saved, intent)) throw new Error('the paid call did not match the readback')
    }

    // true = on again (or nothing to restore). The second try reads first, so a
    // write that worked without an answer is not repeated.
    async function restore(intent) {
      if (!intent) return true
      try {
        await restoreOnce(intent)
        return true
      } catch (error) {
        if (deps.warn) deps.warn('paid call restore failed, trying again', error && error.message)
      }
      try {
        await restoreOnce(intent)
        return true
      } catch (error) {
        if (deps.warn) deps.warn('paid call restore failed', error && error.message)
        return false
      }
    }

    return { capture, restore }
  }

  function newId() {
    const crypto = global.crypto
    if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  }

  // Taken once at load so the code never stays in the address bar or history.
  function captureCallback(win) {
    let params
    try { params = new URLSearchParams(win.location.search) } catch (_error) { return null }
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
    const paidCall = typeof deps.get === 'function' ? createPaidCallKeeper({ get: deps.get, post, warn }) : null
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
        return connected(id, paidCall ? await paidCall.restore(paidIntent) : true)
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
        if (!callback.code && starter && starter.nylas_grant_id === callback.grantId) {
          added = true
          await ensureDefaults()
          return finishConnected()
        }
        const grantPayload = {
          member_id: id,
          in_redirect_uri: intent.redirectUri,
          in_state: callback.state,
        }
        if (callback.code) grantPayload.code = callback.code
        else grantPayload.in_grant_id = callback.grantId
        const removeCurrent = async function () {
          if (paidCall) paidIntent = await paidCall.capture()
          const removed = await post('/grants/delete/v3', { in_grant_id: starter.nylas_grant_id })
          if (!removed || removed.connected !== false) throw new Error('grants/delete returned no disconnected state')
          deleted = true
        }
        let grant = null
        if (starter && starter.nylas_grant_id && !callback.code) {
          // Hosted grant: try it first. #1457 checks "used by another Starter"
          // before it refuses to bind over the current grant, so a refused
          // Google account never removes the Starter's calendar (Kaeser
          // 2026-11-16: two refused connects removed the platform calendar and
          // its Free call). Only the "replace" refusal removes and retries.
          try {
            grant = await post('/grants/add/v3', grantPayload)
          } catch (error) {
            if (isTaken(error)) throw error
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
            if (paidCall) await paidCall.restore(paidIntent)
          } catch (restoreError) {
            warn('platform restore failed', restoreError && restoreError.message)
          }
        }
        const reason = isTaken(error) ? 'taken' : hasActiveCalls(error) ? 'active-calls' : undefined
        if (id) signal('calendar-connect-failed', id, reason)
        showOverlay(reason || 'failed')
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

    function signal(type, id, reason) {
      if (typeof win.BroadcastChannel !== 'function') return
      try {
        const channel = new win.BroadcastChannel(RETURN_CHANNEL)
        channel.postMessage(reason ? { type, memberId: id, reason } : { type, memberId: id })
        channel.close()
      } catch (_error) { /* the first tab also re-reads on focus */ }
    }

    function closeSoon() {
      win.setTimeout(function () {
        try { win.close() } catch (_error) { /* the message tells the Starter to close it */ }
      }, 1200)
    }

    function showOverlay(state) {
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
      overlay.textContent = COPY[state]
    }

    function warn() {
      if (win.console) win.console.warn.apply(win.console, ['[calendar-google-connect]'].concat(Array.prototype.slice.call(arguments)))
    }

    return { start, returnPending, completeReturn }
  }

  const exported = { captureCallback, pageRedirectUri, createGoogleConnect, createPaidCallKeeper, RETURN_CHANNEL, INTENT_KEY }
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
