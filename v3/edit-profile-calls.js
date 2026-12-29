/**
 * Edit Profile v2 — Calls tab controller (JP 2026-11-12, decisions 1a + 2a).
 *
 * Page: the staff-only draft /starter-edit-profile-test, and the live
 * /starter-edit-profile once it carries the release marker (go-live). Until
 * then the live page keeps its own controllers (free-call-settings.js,
 * paid-call-settings.js).
 *
 * Jerico's v3/profile-calls-step.js renders and validates the editor. This
 * module loads saved data into it and saves each change ("Changes to your
 * calls save as you make them"). It reuses the library modules; it has no
 * HTTP or OAuth code of its own:
 *
 *   load       starter/get_by_memberstack/v3 (hours, timezone, Google grant),
 *              GET starter/free-call-settings/get/v3 and
 *              GET starter/paid-call-settings/get/v3 -> editor.load().
 *              Saved items the editor cannot show (a dashboard day override)
 *              stay in memory and go back unchanged with every hours save.
 *              Nothing saves until the load succeeds.
 *   hours      any hours change, debounced, only when editor.validate() is ''
 *              -> onboarding/calendar/ensure-default/v3 (#12047) with
 *              offer_intro_call = the Free switch (onboarding-calendar.js save()).
 *   Free       switch on  -> free-call-settings/upsert/v3 {config_id,
 *                            description, expected_revision, idempotency_key};
 *                            with no calendar/hours yet, the hours save first.
 *              switch off -> free-call-settings/disable/v3.
 *              Description edits (debounced) upsert while the switch is on.
 *   Paid       switch on  -> paid-call-settings/upsert/v3 {config_id, title,
 *                            price_cents, duration_minutes: 60, ...} after the
 *                            title (3-80) and whole-dollar price ($1-$1,000)
 *                            check. With no active service the readiness must
 *                            allow it (calendar, hours, Stripe linked, charges,
 *                            fresh); otherwise the reason shows and the save
 *                            runs again when the calendar or Stripe changes.
 *              switch off -> paid-call-settings/disable/v3.
 *              Every write reads the settings back and checks them.
 *   Google     [data-calls-step-action="connect-google"|"switch-calendar"]:
 *              onboarding-calendar.js wireConnect() + calendar-google-connect.js
 *              (pop-up; this page is the OAuth return page).
 *   Save       [data-calls-step-action="save-calls"] (Kaeser 2026-12-03, JP: keep
 *              save-as-you-go and add a Save button). It cancels the queued
 *              autosaves, saves the hours when they changed or the last save
 *              failed, then runs the Free and Paid saves (each reads back and
 *              checks). One Save at a time; the button is disabled while it
 *              runs and until the load succeeds. The result shows in
 *              [data-calls-step-output="save-status"]. Leaving the page while a
 *              change is not saved yet asks the browser to confirm.
 *   Disconnect [data-calls-step-action="disconnect-calendar"] (Kaeser
 *              2026-12-03): onboarding-calendar.js wireDisconnect(), the same
 *              flow as Build Profile: hours check, confirm, grants/delete/v3
 *              (#1660), then #12047 makes the platform calendar from the hours
 *              and keeps the Free call; the Paid call is created again. The calendar status and the call
 *              settings are read again (load()).
 *   Stripe     onboarding-v2-stripe.js + onboarding-stripe-view.js own the card
 *              ([data-onboarding-stripe="root"]); this module listens to their
 *              'starters:stripe-connect-state' event, and reads Stripe itself
 *              only before a Paid save with an old status (refreshStripe()).
 *
 * One writer per action: each of hours, Free and Paid runs one request at a
 * time; a change made during a save runs once after it, and an unchanged
 * Free/Paid service is not written again.
 *
 * Boot: /starter-edit-profile-test or /starter-edit-profile on the staging
 * origin, or on thestarters.com / www.thestarters.com only when the page also
 * loads v3/staff-preview-guard.js or carries
 * <meta name="starters-calls-release" content="live">. Load order: profile-calls-step.js,
 * calendar-google-connect.js, onboarding-calendar.js, onboarding-stripe-view.js,
 * onboarding-v2-stripe.js, then this file.
 * Wiring: docs/wiring/EDIT-PROFILE-CALLS-WIRING.md
 */
;(function (global) {
  'use strict'

  // JP 2026-12-07: the staff draft and, after go-live, the live address.
  const ROUTE = '/starter-edit-profile-test'
  const ROUTES = new Set([ROUTE, '/starter-edit-profile'])
  const ROOT = '[data-calls-step="root"][data-calls-step-context="edit"]'
  const STARTER_PATH = '/starter/get_by_memberstack/v3'
  const FREE = '/starter/free-call-settings/'
  const PAID = '/starter/paid-call-settings/'
  // The dashboard's Stripe read (#1585): asks Stripe, then stores the result and the time.
  const STRIPE_READ = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:KZf7nFnk/stripe_connect/status/v3'
  const CONNECT = '[data-calls-step-action="connect-google"], [data-calls-step-action="switch-calendar"]'
  const DISCONNECT = '[data-calls-step-action="disconnect-calendar"]'
  const SAVE = '[data-calls-step-action="save-calls"]'
  const SAVE_STATUS = '[data-calls-step-output="save-status"]'
  const HOURS_ACTIONS = ['add-window', 'remove-window', 'add-extra', 'remove-extra']
  const STRIPE_EVENT = 'starters:stripe-connect-state'
  // The dashboard setup gate scrolls to its Stripe card on this hash (staff only).
  const DASHBOARD_STRIPE_URL = '/starter-dashboard#stripe'
  const HOURS_DELAY_MS = 800
  const TEXT_DELAY_MS = 1000
  const FREE_DURATION_MINUTES = 30
  const PAID_DURATION_MINUTES = 60
  // #5674 refuses more than 140 characters (B76); the markup limits input to 60.
  const FREE_DESCRIPTION_MAX = 140
  // Jai 2026-11-27: the paid title takes 140 characters too (Xano #2925).
  const PAID_TITLE_MAX = 140
  const COPY = {
    loadFailed: 'We couldn’t load your call settings. Reload the page to try again.',
    hoursFailed: 'We couldn’t save your availability. Please try again.',
    timezoneFailed: 'We couldn’t change your time zone. Please try again.',
    hoursFirst: 'Set your weekly hours first.',
    freeBlocked: 'Connect your calendar and set your hours to turn on free calls.',
    freeTooLong: 'Free call description must be 140 characters or fewer.',
    freeFailed: 'We couldn’t save your free call. Please try again.',
    paidFailed: 'We couldn’t save your paid call. Please try again.',
    title: 'Use a title between 3 and 140 characters.',
    price: 'Use a whole-dollar rate from $1 to $1,000.',
    calendar: 'To turn on paid calls, first connect your calendar and set your availability.',
    stripe: 'To turn on paid calls, connect Stripe on your dashboard first. Stripe sends call payments to you.',
    charges: 'To turn on paid calls, finish your Stripe setup on your dashboard first. Stripe must be able to accept payments.',
    fresh: 'Your Stripe status is updating. Try again in a minute.',
    stripeLink: 'Go to Stripe setup',
    saved: 'Saved.',
    freeOff: 'Free calls are off.',
    paidOff: 'Paid calls are off.',
    saving: 'Saving…',
    saveDone: 'All changes saved.',
    saveSome: 'Some changes were not saved. Check the messages above.',
    saveFailed: 'We couldn’t save your changes. Please try again.',
  }
  const STRIPE_STATUS = { none: 'disconnected', opened: 'opened', pending: 'pending', ready: 'ready' }

  function bootAllowed(win) {
    const location = win.location
    if (!ROUTES.has(location.pathname.replace(/\/$/, ''))) return false
    if (location.origin === 'https://the-starters-3-0.webflow.io') return true
    if (location.origin !== 'https://www.thestarters.com' && location.origin !== 'https://thestarters.com') return false
    // Go-live (JP 2026-12-07): the release marker opens the page to every Starter.
    return Boolean(win.document && (win.document.querySelector('script[src*="/v3/staff-preview-guard.js"]') ||
      win.document.querySelector('meta[name="starters-calls-release"][content="live"]')))
  }

  function activeService(value, label) {
    const services = value && Array.isArray(value.services) ? value.services : []
    const active = services.filter(function (service) { return service && service.active === true })
    if (active.length > 1) throw new Error('Multiple active ' + label + ' services require support')
    return active[0] || null
  }

  // Calendar connect creates a placeholder Free service: active, revision 1,
  // no sync_status. Brands cannot book it until a Free save activates it
  // (same rule as serviceAwaitingActivation in v3/free-call-settings.js). It
  // is not a Free call the Starter turned on, so the switch shows off.
  function awaitingActivation(service) {
    if (!service || !Object.prototype.hasOwnProperty.call(service, 'sync_status')) return false
    const status = service.sync_status
    return (status === null || status === '') && Number(service.revision) === 1
  }

  function minutesOf(service) {
    return Number(service.duration === undefined || service.duration === null ? service.duration_minutes : service.duration)
  }

  function freeValid(service) {
    const cents = service.price_cents
    return minutesOf(service) === FREE_DURATION_MINUTES && (cents === undefined || cents === null || cents === '' || Number(cents) === 0)
  }

  // ep 5674 (2026-12-04) keeps the stored description when a create or the
  // revision-1 placeholder activation sends none. Returns the text to accept
  // from the readback in that case, else null (the readback must match).
  function keptFreeDescription(sent, current, canonical) {
    const stored = String((canonical && canonical.public_description) || '')
    if (sent !== '' || stored === '') return null
    if (!current) return stored
    return awaitingActivation(current) ? stored : null
  }

  function freeReady(value) {
    const readiness = (value && value.readiness) || {}
    return readiness.calendar_connected === true && readiness.availability_configured === true
  }

  // Same order and copy as the dashboard card (paid-call-settings.js setupBlocker).
  function paidBlocker(value) {
    const readiness = (value && value.readiness) || {}
    if (readiness.calendar_connected !== true || readiness.availability_configured !== true) return COPY.calendar
    if (readiness.stripe_connect_linked !== true) return COPY.stripe
    if (readiness.stripe_charges_enabled !== true) return COPY.charges
    if (readiness.stripe_readiness_fresh !== true) return COPY.fresh
    return ''
  }

  // Paid title + price from the form, or {error}.
  function paidIntent(titleValue, priceValue) {
    const title = String(titleValue || '').trim()
    if (title.length < 3 || title.length > PAID_TITLE_MAX) return { error: COPY.title }
    const raw = String(priceValue || '').trim()
    const price = /^[0-9]+$/.test(raw) ? Number(raw) : NaN
    if (!Number.isSafeInteger(price) || price < 1 || price > 1000) return { error: COPY.price }
    return { title, price_cents: price * 100, duration_minutes: PAID_DURATION_MINUTES }
  }

  function wholeDollars(service) {
    const cents = Number(service && service.price_cents)
    return Number.isInteger(cents) && cents >= 100 && cents <= 100000 && cents % 100 === 0 ? cents / 100 : undefined
  }

  // deps: { calendar: the onboarding-calendar.js module, editorFor(root) }
  function createEditCalls(win, deps) {
    let root = null
    let editor = null
    let controller = null
    let loaded = false
    let saved = { items: {}, days: [] }
    // The zone stored on the server (availability_v3). A different zone on
    // save goes through starter/set_timezone/v3 (shared controller).
    let savedZone = ''
    let free = null
    let paid = null
    let hoursTimer = null
    let saveRun = null
    let saveButtons = []

    function remember(items) {
      const parsed = deps.calendar.fromItems(items)
      saved = { items: parsed.rest, days: parsed.hours ? parsed.hours.days : [] }
      return parsed
    }
    let hoursVersion = 0
    let hoursSavedVersion = 0
    let hoursSendingVersion = 0
    let changedDuringSave = false
    const textTimers = {}
    const lanes = {}

    const service = function (name) { return root.querySelector('[data-call-settings-service="' + name + '"]') }
    const field = function (name, key) {
      const row = service(name)
      return row ? row.querySelector('[data-call-settings-input="' + key + '"]') : null
    }

    function idempotencyKey(action) {
      const uuid = win.crypto && typeof win.crypto.randomUUID === 'function'
        ? win.crypto.randomUUID()
        : String(Date.now()) + '-' + Math.random().toString(16).slice(2)
      return action + ':' + uuid
    }

    // One request at a time per action. A call made while one runs queues a
    // single re-run (the latest task), which reads the form again when it
    // starts. Every caller gets the result of the last run.
    function serial(name, task) {
      const lane = lanes[name] || (lanes[name] = { running: null, again: false, task: null })
      lane.task = task
      if (lane.running) {
        lane.again = true
        return lane.running
      }
      lane.running = (async function () {
        let result
        try {
          do {
            lane.again = false
            result = await lane.task()
          } while (lane.again)
        } finally {
          lane.running = null
        }
        return result
      })()
      return lane.running
    }

    // A Stripe reason also gets a link to the dashboard Stripe card (JP 2026-11-17 1a).
    function setRow(name, state, message) {
      const row = service(name)
      if (!row) return
      row.setAttribute('data-edit-calls-state', state)
      const output = row.querySelector('[data-call-settings-output="status"]')
      if (!output) return
      if (typeof output.replaceChildren === 'function') output.replaceChildren()
      output.textContent = message || ''
      if (message !== COPY.stripe && message !== COPY.charges) return
      const doc = output.ownerDocument || root.ownerDocument
      if (!doc || typeof doc.createElement !== 'function') return
      const link = doc.createElement('a')
      link.setAttribute('href', DASHBOARD_STRIPE_URL)
      link.setAttribute('data-call-settings-output', 'stripe-link')
      link.textContent = COPY.stripeLink
      output.textContent = message + ' '
      output.appendChild(link)
    }

    function showError(message) {
      const error = root.querySelector('[data-calls-step-element="error"]')
      if (error) error.textContent = message
    }

    async function readFree() {
      const value = await controller.get(FREE + 'get/v3')
      if (!value || !Array.isArray(value.services) || !value.readiness) throw new Error('free-call settings read returned an invalid response')
      activeService(value, 'free-call')
      return value
    }

    async function readPaid() {
      const value = await controller.get(PAID + 'get/v3')
      if (!value || !Array.isArray(value.services) || !value.readiness) throw new Error('paid-call settings read returned an invalid response')
      activeService(value, 'paid-call')
      return value
    }

    // Only the dashboard kept the Stripe status fresh, so a Starter who came
    // straight here could not save a Paid call (Kaeser 2026-12-29). Reads Stripe
    // again when the status is older than 24 h. A failed read changes nothing.
    async function refreshStripe() {
      const readiness = paid.readiness
      if (readiness.calendar_connected !== true || readiness.availability_configured !== true ||
          readiness.stripe_connect_linked !== true || readiness.stripe_readiness_fresh === true) return
      setRow('paid', 'saving')
      try {
        await controller.post(STRIPE_READ, {})
      } catch (error) {
        warn('stripe status read failed', error && error.message)
        return
      }
      paid = await readPaid()
    }

    // An older onboarding-calendar.js has no kept Paid call: nothing to do then.
    async function keepPaidCall(method, intent) {
      if (typeof controller[method] === 'function') return controller[method](intent)
    }

    function paidState(current) {
      return { enabled: Boolean(current), title: current ? String(current.title || '') : undefined, price: wholeDollars(current) }
    }

    async function load() {
      root.setAttribute('data-edit-calls-state', 'loading')
      try {
        const id = await controller.memberId()
        // A calendar change that stopped halfway can have left the Paid call off.
        await keepPaidCall('recoverPaidCall').catch(function (error) { warn('paid call recovery failed', error && error.message) })
        const results = await Promise.all([controller.post(STARTER_PATH, { member_id: id }), readFree(), readPaid()])
        const starter = results[0] || {}
        free = results[1]
        paid = results[2]
        const availability = starter.availability || {}
        const parsed = remember(availability.items)
        const freeService = activeService(free, 'free-call')
        const paidService = activeService(paid, 'paid-call')
        const state = {
          free: { enabled: Boolean(freeService) && !awaitingActivation(freeService), description: String(free.public_description || '') },
          paid: paidState(paidService),
        }
        if (parsed.hours) Object.assign(state, parsed.hours)
        if (starter.timezone) state.timezone = starter.timezone
        savedZone = typeof starter.timezone === 'string' ? starter.timezone : ''
        editor.load(state)
        const google = availability.manager === 'calendar' && Boolean(starter.nylas_grant_id)
        editor.setStatus({
          calendar: google ? 'connected' : 'disconnected',
          email: google ? String(starter.nylas_grant_email || '') : '',
          hoursSaved: Boolean(parsed.hours),
        })
        loaded = true
        root.setAttribute('data-edit-calls-state', 'ready')
        return true
      } catch (error) {
        warn('load failed', error && error.message)
        root.setAttribute('data-edit-calls-state', 'error')
        showError(COPY.loadFailed)
        return false
      }
    }

    function scheduleHours() {
      if (!loaded) return
      hoursVersion++
      markChanged()
      if (hoursTimer !== null) win.clearTimeout(hoursTimer)
      hoursTimer = win.setTimeout(function () {
        hoursTimer = null
        saveHours()
      }, HOURS_DELAY_MS)
    }

    function cancelHoursTimer() {
      if (hoursTimer !== null) win.clearTimeout(hoursTimer)
      hoursTimer = null
    }

    // Saves the hours now (Free/Paid prerequisites, debounced autosave).
    // Resolves true when the hours on screen are saved.
    function saveHours() {
      return serial('hours', async function () {
        if (editor.validate()) return false
        const version = hoursVersion
        hoursSendingVersion = version
        root.setAttribute('data-edit-calls-hours', 'saving')
        try {
          await controller.save(editor)
          root.setAttribute('data-edit-calls-hours', 'saved')
          hoursSavedVersion = version
          if (version === hoursVersion) editor.setStatus({ hoursSaved: true })
          return true
        } catch (error) {
          warn('hours save failed', error && error.message)
          root.setAttribute('data-edit-calls-hours', 'error')
          if (error && error.timezoneRefused) {
            // Nothing changed on the server: put the select back to the saved
            // zone and show why (a 400 carries the server's own message, for
            // example "You have upcoming calls...").
            if (error.savedTimezone) editor.load({ timezone: error.savedTimezone })
            const message = error.status === 400 && error.data && typeof error.data.message === 'string' ? error.data.message : ''
            showError(message || COPY.timezoneFailed)
          } else {
            showError(COPY.hoursFailed)
          }
          return false
        }
      })
    }

    function syncFree() {
      if (!loaded) return Promise.resolve()
      return serial('free', async function () {
        const toggle = field('free', 'enabled')
        if (!toggle) return
        const want = Boolean(toggle.checked)
        try {
          free = await readFree()
          let current = activeService(free, 'free-call')
          if (!want) {
            // A placeholder is already off for Brands: nothing to disable.
            if (!current || awaitingActivation(current)) return setRow('free', 'saved', COPY.freeOff)
            setRow('free', 'saving')
            await controller.post(FREE + 'disable/v3', {
              config_id: current.config_id,
              expected_revision: Number(current.revision || 0),
              idempotency_key: idempotencyKey('free-call-disable'),
            })
            const canonical = await readFree()
            if (activeService(canonical, 'free-call')) throw new Error('free-call service stayed active after disable')
            free = canonical
            return setRow('free', 'saved', COPY.freeOff)
          }
          // Show progress at once: the first save can create the platform
          // calendar (2-3 s), and the old "Free calls are off." must not stay
          // next to a switch that is on (Kaeser 2026-11-16).
          setRow('free', 'saving')
          const input = field('free', 'description')
          const description = String((input && input.value) || '').trim()
          if (description.length > FREE_DESCRIPTION_MAX) return setRow('free', 'invalid', COPY.freeTooLong)
          if (!current && !freeReady(free)) {
            // The hours save also sets the platform calendar when no Google
            // calendar is connected, which is what the Free call needs.
            if (editor.validate()) return setRow('free', 'blocked', COPY.hoursFirst)
            cancelHoursTimer()
            if (!(await saveHours())) return setRow('free', 'error', COPY.freeFailed)
            free = await readFree()
            current = activeService(free, 'free-call')
            if (!current && !freeReady(free)) return setRow('free', 'blocked', COPY.freeBlocked)
          }
          // A placeholder always needs the save: the save is what turns it on.
          if (current && !awaitingActivation(current) && freeValid(current) && String(free.public_description || '') === description) {
            return setRow('free', 'saved', COPY.saved)
          }
          setRow('free', 'saving')
          await controller.post(FREE + 'upsert/v3', {
            config_id: current ? current.config_id : null,
            description,
            expected_revision: current ? Number(current.revision || 0) : 0,
            idempotency_key: idempotencyKey('free-call-upsert'),
          })
          const canonical = await readFree()
          const saved = activeService(canonical, 'free-call')
          if (!saved || !freeValid(saved) || awaitingActivation(saved)) throw new Error('free-call settings did not match the 30-minute/$0 readback')
          const kept = keptFreeDescription(description, current, canonical)
          if (kept !== null) {
            // Show the kept text so the next save sends it, not "" again.
            if (input) input.value = kept
          } else if (String(canonical.public_description || '') !== description) {
            throw new Error('free-call description did not match the readback')
          }
          free = canonical
          setRow('free', 'saved', COPY.saved)
        } catch (error) {
          warn('free call save failed', error && error.message)
          setRow('free', 'error', COPY.freeFailed)
        }
      })
    }

    function paidBlank() {
      return ['title', 'price'].every(function (key) {
        const input = field('paid', key)
        return !input || !String(input.value || '').trim()
      })
    }

    function showPaid(current) {
      editor.load({ paid: paidState(current) })
      setRow('paid', 'saved', COPY.saved)
    }

    function syncPaid() {
      if (!loaded) return Promise.resolve()
      return serial('paid', async function () {
        const toggle = field('paid', 'enabled')
        if (!toggle) return
        const want = Boolean(toggle.checked)
        try {
          const before = activeService(paid, 'paid-call')
          paid = await readPaid()
          const current = activeService(paid, 'paid-call')
          if (want && toggle.checked && current && !before && paidBlank()) return showPaid(current)
          if (!want) {
            if (!current) return setRow('paid', 'saved', COPY.paidOff)
            setRow('paid', 'saving')
            await controller.post(PAID + 'disable/v3', {
              config_id: current.config_id,
              expected_revision: Number(current.revision || 0),
              idempotency_key: idempotencyKey('paid-call-disable'),
            })
            const canonical = await readPaid()
            if (activeService(canonical, 'paid-call')) throw new Error('paid-call service stayed active after disable')
            paid = canonical
            await keepPaidCall('forgetPaidCall')
            return setRow('paid', 'saved', COPY.paidOff)
          }
          const titleInput = field('paid', 'title')
          const priceInput = field('paid', 'price')
          // Stripe and calendar come first: without them no title or price can
          // be saved, so their reason shows before any field error (Kaeser
          // 2026-11-16). Stripe is set up on the dashboard (Jai 2026-11-14 "A").
          if (!current) {
            await refreshStripe()
            const blocker = paidBlocker(paid)
            if (blocker) return setRow('paid', 'blocked', blocker)
          }
          const intent = paidIntent(titleInput && titleInput.value, priceInput && priceInput.value)
          if (intent.error) return setRow('paid', 'invalid', intent.error)
          if (current && current.title === intent.title && Number(current.price_cents) === intent.price_cents &&
              minutesOf(current) === intent.duration_minutes) {
            await keepPaidCall('updatePaidCall', intent)
            return setRow('paid', 'saved', COPY.saved)
          }
          // The server takes an edited Paid call off the public profile when the
          // Stripe status is old, so read Stripe before the edit too.
          if (current) {
            await refreshStripe()
            if (paid.readiness.stripe_connect_linked !== true || paid.readiness.stripe_charges_enabled !== true) {
              return setRow('paid', 'blocked', paidBlocker(paid))
            }
          }
          setRow('paid', 'saving')
          await controller.post(PAID + 'upsert/v3', {
            config_id: current ? current.config_id : null,
            title: intent.title,
            price_cents: intent.price_cents,
            duration_minutes: intent.duration_minutes,
            expected_revision: current ? Number(current.revision || 0) : 0,
            idempotency_key: idempotencyKey('paid-call-upsert'),
          })
          const canonical = await readPaid()
          const saved = activeService(canonical, 'paid-call')
          if (!saved || saved.title !== intent.title || Number(saved.price_cents) !== intent.price_cents ||
              minutesOf(saved) !== intent.duration_minutes) {
            throw new Error('paid-call settings did not match the readback')
          }
          paid = canonical
          await keepPaidCall('updatePaidCall', intent)
          setRow('paid', 'saved', COPY.saved)
        } catch (error) {
          warn('paid call save failed', error && error.message)
          setRow('paid', 'error', COPY.paidFailed)
        }
      })
    }

    // A calendar or Stripe change can unblock a switch that is on but not saved.
    function retryBlocked() {
      if (!loaded) return
      const freeToggle = field('free', 'enabled')
      const paidToggle = field('paid', 'enabled')
      const freeActive = (function () { try { const service = activeService(free, 'free-call'); return Boolean(service) && !awaitingActivation(service) } catch (_e) { return true } })()
      const paidActive = (function () { try { return Boolean(activeService(paid, 'paid-call')) } catch (_e) { return true } })()
      const retryFree = Boolean(freeToggle && freeToggle.checked && !freeActive)
      const retryPaid = Boolean(paidToggle && paidToggle.checked && !paidActive)
      if ((retryFree || retryPaid) && !saveRun) markChanged()
      if (retryFree) syncFree()
      if (retryPaid) syncPaid()
    }

    // After a Google pop-up: read the new services and show a Paid call that came
    // back, unless the switch is on with a title or price (they can be unsaved
    // edits). paidKept false = the Paid call could not be put back, so do not
    // save it again at once. Returns true when a Paid call is on.
    async function afterConnect(result) {
      if (!loaded) return
      const before = activeService(paid, 'paid-call')
      try {
        const results = await Promise.all([readFree(), readPaid()])
        free = results[0]
        paid = results[1]
      } catch (error) {
        warn('settings read after connect failed', error && error.message)
        return
      }
      const current = activeService(paid, 'paid-call')
      const toggle = field('paid', 'enabled')
      if (current && !before && toggle && (!toggle.checked || paidBlank())) showPaid(current)
      if (result && result.paidKept === false && !current) {
        setRow('paid', 'error', COPY.paidFailed)
        return false
      }
      retryBlocked()
      return Boolean(current)
    }

    function scheduleText(name, sync) {
      if (!loaded) return
      markChanged()
      if (textTimers[name] !== undefined) win.clearTimeout(textTimers[name])
      textTimers[name] = win.setTimeout(function () {
        delete textTimers[name]
        sync()
      }, TEXT_DELAY_MS)
    }

    function flushText(name, sync) {
      if (textTimers[name] !== undefined) {
        win.clearTimeout(textTimers[name])
        delete textTimers[name]
      }
      if (!loaded) return
      markChanged()
      sync()
    }

    // ---- Save button (Kaeser 2026-12-03) ----

    function inCallsArea(selector) {
      const found = Array.prototype.slice.call(root.querySelectorAll(selector))
      // The button can sit below the Calls block in the same Webflow tab pane.
      const pane = typeof root.closest === 'function' ? root.closest('[data-w-tab]') : null
      if (pane) pane.querySelectorAll(selector).forEach(function (el) { if (found.indexOf(el) === -1) found.push(el) })
      return found
    }

    function setSaveButtons(enabled, busy) {
      saveButtons.forEach(function (button) {
        button.setAttribute('aria-disabled', String(!enabled))
        if (busy) button.setAttribute('aria-busy', 'true')
        else button.removeAttribute('aria-busy')
        // A Webflow button component can wrap the native button.
        const natives = button.tagName === 'BUTTON' ? [button] : Array.prototype.slice.call(button.querySelectorAll('button'))
        natives.forEach(function (native) { native.disabled = !enabled })
      })
    }

    function setSave(state, message) {
      root.setAttribute('data-edit-calls-save', state)
      inCallsArea(SAVE_STATUS).forEach(function (output) { output.textContent = message || '' })
    }

    // A new change makes an earlier Save result out of date.
    function markChanged() {
      if (saveRun) {
        changedDuringSave = true
        return
      }
      if (!root.getAttribute('data-edit-calls-save')) return
      setSave('changed', '')
    }

    function pendingChanges() {
      if (!loaded) return false
      if (saveRun || hoursTimer !== null || Object.keys(textTimers).length) return true
      return Object.keys(lanes).some(function (name) { return Boolean(lanes[name].running) })
    }

    function rowSaved(name) {
      const row = service(name)
      if (!row || !field(name, 'enabled')) return true
      return row.getAttribute('data-edit-calls-state') === 'saved'
    }

    // The explicit Save: the same writers as the autosave, run now and checked.
    function saveAll() {
      if (!loaded) return Promise.resolve('not-loaded')
      if (saveRun) return saveRun
      saveRun = (async function () {
        setSave('saving', COPY.saving)
        setSaveButtons(false, true)
        changedDuringSave = false
        try {
          Object.keys(textTimers).forEach(function (name) {
            win.clearTimeout(textTimers[name])
            delete textTimers[name]
          })
          const hoursLane = lanes.hours
          const hoursCovered = Boolean(hoursLane && hoursLane.running &&
            (hoursLane.again || hoursSendingVersion === hoursVersion))
          const hoursPending = !hoursCovered && (hoursTimer !== null || hoursVersion !== hoursSavedVersion ||
            root.getAttribute('data-edit-calls-hours') === 'error')
          cancelHoursTimer()
          let hoursOk = true
          const hoursError = editor.validate()
          if (hoursError) {
            showError(hoursError)
            hoursOk = false
          } else if (hoursPending) {
            hoursOk = await saveHours()
          } else if (hoursCovered) {
            hoursOk = await hoursLane.running
          }
          await Promise.all([syncFree(), syncPaid()])
          const ok = hoursOk && root.getAttribute('data-edit-calls-hours') !== 'error' && rowSaved('free') && rowSaved('paid')
          if (ok && (changedDuringSave || hoursTimer !== null || Object.keys(textTimers).length)) {
            setSave('changed', '')
            return 'changed'
          }
          setSave(ok ? 'saved' : 'error', ok ? COPY.saveDone : COPY.saveSome)
          return ok ? 'saved' : 'error'
        } catch (error) {
          warn('save failed', error && error.message)
          setSave('error', COPY.saveFailed)
          return 'error'
        } finally {
          saveRun = null
          setSaveButtons(true)
        }
      })()
      return saveRun
    }

    function onSaveClick(event) {
      // The button may sit in a form or be a link: never submit or navigate.
      if (event && typeof event.preventDefault === 'function') event.preventDefault()
      if (!loaded || saveRun) return
      saveAll()
    }

    function onBeforeUnload(event) {
      if (!pendingChanges()) return undefined
      event.preventDefault()
      event.returnValue = ''
      return ''
    }

    function wireSave() {
      saveButtons = inCallsArea(SAVE)
      saveButtons.forEach(function (button) { button.addEventListener('click', onSaveClick) })
      setSaveButtons(false)
    }

    function rowName(target) {
      const row = target && typeof target.closest === 'function' ? target.closest('[data-call-settings-service]') : null
      return row && root.contains(row) ? row.getAttribute('data-call-settings-service') : null
    }

    function onClick(event) {
      const target = event.target
      if (!target || typeof target.closest !== 'function') return
      // Disconnect is handled by the shared module (wireDisconnect).
      if (target.closest(DISCONNECT)) return
      if (target.closest('[data-day]')) return scheduleHours()
      const action = target.closest('[data-calls-step-action]')
      if (action && HOURS_ACTIONS.indexOf(action.getAttribute('data-calls-step-action')) !== -1) scheduleHours()
    }

    function onChange(event) {
      const target = event.target
      if (!target || typeof target.getAttribute !== 'function') return
      const name = rowName(target)
      const key = target.getAttribute('data-call-settings-input')
      if (name === 'free') {
        if (key === 'enabled' || key === 'description') flushText('free', syncFree)
        return
      }
      if (name === 'paid') {
        if (loaded && key === 'enabled' && !target.checked) {
          keepPaidCall('forgetPaidCall').catch(function (error) { warn('paid call terms not cleared', error && error.message) })
        }
        if (key === 'enabled' || key === 'title' || key === 'price') flushText('paid', syncPaid)
        return
      }
      if (target.getAttribute('data-calls-step-input')) scheduleHours()
    }

    function onInput(event) {
      const target = event.target
      if (!target || typeof target.getAttribute !== 'function') return
      const name = rowName(target)
      const key = target.getAttribute('data-call-settings-input')
      if (name === 'free' && key === 'description') scheduleText('free', syncFree)
      if (name === 'paid' && (key === 'title' || key === 'price')) scheduleText('paid', syncPaid)
    }

    function onStripe(event) {
      const state = event && event.detail && event.detail.state
      if (!STRIPE_STATUS[state] || !editor) return
      editor.setStatus({ stripe: STRIPE_STATUS[state] })
      if (state === 'ready' || state === 'pending') retryBlocked()
    }

    // The dashboard setup gate links here with #calls. Webflow Tabs ignore the hash, so
    // select the tab that holds the Calls block: its pane and its link share data-w-tab.
    function openCallsTab() {
      if (!win.location || win.location.hash !== '#calls') return
      const pane = root.closest('[data-w-tab]')
      if (!pane) return
      const name = pane.getAttribute('data-w-tab')
      const link = Array.prototype.find.call(win.document.querySelectorAll('[data-w-tab]'), function (el) {
        return el !== pane && el.getAttribute('data-w-tab') === name && !el.contains(root)
      })
      if (!link || typeof link.click !== 'function') return
      if (link.getAttribute('aria-selected') === 'true') return
      // Webflow sets up its Tabs after the page has loaded (live canary 2026-11-16: a click
      // during mount was undone). Click after window load, queued behind Webflow when present.
      const select = function () {
        if (link.getAttribute('aria-selected') !== 'true') link.click()
      }
      const queue = function () {
        if (win.Webflow && typeof win.Webflow.push === 'function') win.Webflow.push(select)
        else select()
      }
      if (win.document.readyState === 'complete') queue()
      else if (typeof win.addEventListener === 'function') win.addEventListener('load', queue, { once: true })
    }

    async function mount() {
      controller = deps.calendar.createController(win, {
        baseItems: function () { return saved },
        onSaved: remember,
        beforeSave: cancelHoursTimer,
        savedTimezone: function () { return savedZone },
        onTimezoneSaved: function (zone) { savedZone = zone },
        onCalendarStatus: function () { retryBlocked() },
        connectSelector: CONNECT,
        disconnectSelector: DISCONNECT,
        // grants/delete/v3 can end services on the Google calendar: show what
        // the server has now (load() reads the hours, Free and Paid again).
        // A refused Disconnect changed nothing, so its message stays.
        // Returns true when a Paid call is on.
        afterDisconnect: async function (result) {
          if (result && result.removed) return (await load()) && Boolean(activeService(paid, 'paid-call'))
          try {
            return Boolean(activeService(await readPaid(), 'paid-call'))
          } catch (error) {
            warn('settings read after disconnect failed', error && error.message)
            return false
          }
        },
        // A Google pop-up ended: the new calendar has new services.
        afterConnect,
      })
      // This page is the Google pop-up return: the shared module finishes it.
      if (controller.setupGoogle()) return 'google-return'
      root = win.document.querySelector(ROOT)
      if (!root) return 'no-root'
      editor = deps.editorFor(root)
      if (!editor || typeof editor.load !== 'function') return 'no-editor'
      openCallsTab()
      root.addEventListener('click', onClick)
      root.addEventListener('change', onChange)
      root.addEventListener('input', onInput)
      wireSave()
      if (typeof win.addEventListener === 'function') win.addEventListener('beforeunload', onBeforeUnload)
      if (typeof win.document.addEventListener === 'function') win.document.addEventListener(STRIPE_EVENT, onStripe)
      if (!(await load())) return 'load-failed'
      controller.wireConnect(root, editor)
      controller.wireDisconnect(root, editor)
      setSaveButtons(true)
      return 'ready'
    }

    function warn() {
      if (win.console) win.console.warn.apply(win.console, ['[edit-profile-calls]'].concat(Array.prototype.slice.call(arguments)))
    }

    return { mount, load, saveHours, syncFree, syncPaid, saveAll }
  }

  const exported = { bootAllowed, paidBlocker, paidIntent, createEditCalls, ROUTE, ROUTES }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported
    return
  }
  if (global.__startersEditProfileCallsBooted || !bootAllowed(global)) return
  global.__startersEditProfileCallsBooted = true

  function boot() {
    const calendar = global.StartersOnboardingCalendar
    const steps = global.StarterProfileCallsStep
    if (!calendar || !steps) {
      if (global.console) global.console.warn('[edit-profile-calls] load profile-calls-step.js and onboarding-calendar.js first')
      return
    }
    createEditCalls(global, { calendar, editorFor: steps.editorFor }).mount()
  }
  if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', boot, { once: true })
  else boot()
})(typeof window === 'undefined' ? globalThis : window)
