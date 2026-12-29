/**
 * V3 paid-call Brand payment client.
 *
 * @release v1.59.449
 *
 * Xano derives the Brand and payment environment from the authenticated
 * session. A selection attempt owns one bounded idempotency key: retries reuse
 * that key, while every later intentional selection creates a new attempt.
 */
;(function (global) {
  'use strict'

  const isCommonJs =
    typeof module !== 'undefined' && typeof module.exports !== 'undefined'
  const XANO_BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd'
  const SETUP_PATH = '/brand/payment-method/setup/v3'
  const SET_DEFAULT_PATH = '/brand/payment-method/set-default/v3'
  const READINESS_PATH = '/brand/payment-readiness/v3'
  const PAYMENT_METHODS_PATH = '/brand/payment-methods/v3'
  const AVAILABILITY_PATH = '/scheduler/get_availability/v3'
  const BOOKING_PATH = '/brand/booking/request/v3'
  // The request route (`brand/booking/request/v3`) admits a Paid request only
  // when the Brand's card was saved through an off-session SetupIntent bound to
  // this exact consent version. Both card paths below therefore collect the
  // Brand's explicit consent, run the SetupIntent, and hand its ID to the
  // set-default route, which verifies the succeeded SetupIntent and records the
  // receipt the request route later requires.
  const CONSENT_VERSION = 'paid-call-off-session-v1'
  const CONSENT_TEXT = 'I authorize The Starters to save this card and charge it for this call and any applicable cancellation fee under the booking terms.'
  const MAX_SETUP_INTENT_LENGTH = 128
  const STRIPE_PUBLIC_KEY_TEST =
    'pk_test_51MMhu4AW8v1kanawI48Is1kTMhsz4XbB1XVOjw5xxLiFlKXuehHSFWhApJiUKquc8bmwjtuSTlTMitYjjShjB6aQ00Dhe2oFlX'
  const STRIPE_PUBLIC_KEY_LIVE =
    'pk_live_51MMhu4AW8v1kanawUQQjQTpTWBAsdVusIXoXSA26AcTHtZPYbJt6sr98ishd7cs5DXx4QeSMHw45QqrTuzftXaJm005MjZL3sz'
  const STAGING_HOST = 'the-starters-3-0.webflow.io'
  const PRODUCTION_MIN_BOOKING_NOTICE_MINUTES = 24 * 60 // JP 2026-10-03 (Jai #10): 24 h notice, one rule with Xano
  // JP group A item 4 (2026-10-22): a reschedule has no 24 h floor. The counterpart
  // must answer by new start - 8 h (#5759), so the picker starts 8 h out.
  const PRODUCTION_MIN_RESCHEDULE_NOTICE_MINUTES = 8 * 60
  const STAGING_MIN_BOOKING_NOTICE_MINUTES = 5
  const STALE_SLOT_ERROR = 'This time is no longer available. Please choose another time.'
  /* Stability F2 (2026-10-22): a booking refused by a Xano input check (HTTP
     4xx, code ERROR_CODE_INPUT_ERROR) shows the server's own sentence, for
     example "Select a call more than 24 hours from now". Every other failure
     keeps the generic copy so internal errors never reach the Brand. */
  function bookingInputErrorMessage(error) {
    const status = Number(error && error.status)
    const data = error && error.data
    if (!(status >= 400 && status < 500) || !data || data.code !== 'ERROR_CODE_INPUT_ERROR') return ''
    const message = typeof data.message === 'string' ? data.message.trim() : ''
    if (!message || message.length > 200 || /[{}<>$`]/.test(message)) return ''
    return message
  }
  const MAX_KEY_LENGTH = 128
  const MAX_PAYMENT_METHOD_LENGTH = 128
  const MAX_GUEST_EMAILS = 5
  const AUTHORED_GUEST_SELECTORS = [
    '[data-call-guest-fields]',
    '[data-call-guest-list]',
    '[data-call-guest-error]',
    '[data-call-guest-add]',
    '[data-call-guest-row]',
    '[data-call-guest-email]',
    '[data-call-guest-remove]',
  ]
  const bookingErrorSurfaces = new WeakMap()
  const GUEST_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  // The back arrow carries a close marker too, because closing the booking
  // dialog is half of its hand-off back to the chooser. A synthesized close
  // must never land on it: that would reopen the chooser instead of finishing.
  // Today the backdrop happens to match first and this is moot, but "happens to
  // be first in the DOM" is one Designer reorder away from being wrong.
  const BOOKING_CLOSE_SELECTOR =
    '[data-modal-close]:not([data-booking-back]), ' +
    '[booking-popup-close]:not([data-booking-back]), ' +
    '[popup-booking-close]:not([data-booking-back])'
  const bookingSurfaceOwnership = getBookingSurfaceOwnership()
  const bookingSurfaceLifecycle = getBookingSurfaceLifecycle()
  const guardedGuestSubmitTargets = new WeakSet()
  const paidBookingInstallations = new WeakMap()

  function getBookingSurfaceOwnership() {
    const existing = global.StartersBookingSurfaceOwnership
    if (
      existing &&
      typeof existing.claim === 'function' &&
      typeof existing.owns === 'function'
    ) return existing
    const generations = new WeakMap()
    const ownership = {
      claim: function (container) {
        const generation = (generations.get(container) || 0) + 1
        generations.set(container, generation)
        return generation
      },
      owns: function (container, generation) {
        return generations.get(container) === generation
      },
    }
    global.StartersBookingSurfaceOwnership = ownership
    return ownership
  }

  /**
   * Does this `modal-open` / `modal-close` event belong to our booking dialog?
   *
   * The modal embed puts the dialog element on `detail.modal`, and on the
   * authored page that dialog is itself the `[popup-booking]` element. The
   * wrapper check covers a page where the marker sits on a child of the
   * dialog instead, so a Designer re-nest cannot silently stop the reset. The
   * sibling `[popup-stripe-card]` dialog deliberately does not match — its own
   * close is a different concern, and matching it here would wipe the booking
   * surface out from under an in-progress payment.
   */
  function isOwnBookingModal(popup, event) {
    const modal = event && event.detail && event.detail.modal
    if (!modal) return false
    if (modal === popup || modal === 'popup-booking') return true
    if (typeof modal.hasAttribute === 'function' && modal.hasAttribute('popup-booking')) return true
    return typeof modal.querySelector === 'function' &&
      modal.querySelector('[popup-booking]') === popup
  }

  function getBookingSurfaceLifecycle() {
    const existing = global.StartersBookingSurfaceLifecycle
    if (
      existing &&
      typeof existing.register === 'function' &&
      typeof existing.reset === 'function' &&
      typeof existing.runBooking === 'function' &&
      typeof existing.getBookingRecovery === 'function' &&
      typeof existing.acknowledgeBooking === 'function'
    ) return existing
    const previousRun = existing && typeof existing.runBooking === 'function' ? existing.runBooking.bind(existing) : null
    const bindings = new WeakMap()
    const bookingStates = new WeakMap()
    const lifecycle = {
      /**
       * Capability mark for the mixed-generation case.
       *
       * This object is a first-installer-wins window singleton shared by the
       * Free and Paid controllers, so a page can serve one controller from
       * this generation and one from an older one. `close-complete` means the
       * surface reset is bound to the embed's close-complete event and nothing
       * else — an adopting controller must therefore add no close wiring of
       * its own. An older singleton carries no mark, still resets on the close
       * click, and is likewise adopted untouched: adding wiring to either one
       * is what would reset twice, and neither one can miss a close.
       */
      resetTiming: 'close-complete',
      register: function (popup, container, onReset, owner) {
        let binding = bindings.get(popup)
        if (!binding) {
          // `closePending` makes the reset idempotent per close cycle: one
          // reset per close no matter how many close-complete events the embed
          // emits, re-armed whenever the dialog is opened again or a call type
          // claims the surface.
          binding = { container, resets: new Map(), closePending: true }
          bindings.set(popup, binding)
          if (typeof global.addEventListener === 'function') {
            global.addEventListener('modal-open', function (event) {
              if (isOwnBookingModal(popup, event)) binding.closePending = true
            })
            // The reset runs on close-complete, never on the close click: the
            // embed keeps the dialog on screen for its 300ms fade-out, and
            // clearing the calendar mount or switching back to the default
            // step before that fade ends repaints a dialog the visitor can
            // still see.
            global.addEventListener('modal-close', function (event) {
              if (!isOwnBookingModal(popup, event) || !binding.closePending) return
              binding.closePending = false
              lifecycle.reset(popup)
            })
          }
        }
        if (binding.container !== container) return false
        binding.resets.set(owner || onReset, onReset)
        return true
      },
      reset: function (popup, nextType) {
        const binding = bindings.get(popup)
        if (!binding) return 0
        if (nextType) binding.closePending = true
        const generation = bookingSurfaceOwnership.claim(binding.container)
        binding.resets.forEach(function (reset) { reset(generation, nextType || '') })
        return generation
      },
      getBookingRecovery: function (container) {
        const state = bookingStates.get(container)
        const entry = state && state.recovery
        if (!entry || (!entry.uncertain && !entry.result)) return null
        return { fingerprint: entry.fingerprint, review: JSON.parse(JSON.stringify(entry.attempt.review)) }
      },
      acknowledgeBooking: function (container, fingerprint) {
        const state = bookingStates.get(container)
        if (!state || !state.recovery || state.recovery.fingerprint !== fingerprint) return
        state.attempts.delete(fingerprint)
        state.recovery = null
      },
      runBooking: function (container, fingerprint, createAttempt, validateResult) {
        let state = bookingStates.get(container)
        if (!state) {
          state = { active: null, recovery: null, attempts: new Map() }
          bookingStates.set(container, state)
        }
        let entry = state.active
        if (entry && entry.fingerprint !== fingerprint) {
          throw Object.assign(new Error('Another booking request is still being processed'), { retrySameBooking: false, bookingNotSubmitted: true })
        }
        if (!entry) {
          entry = state.attempts.get(fingerprint)
          if (!entry) {
            const attempt = createAttempt()
            if (attempt.review && state.recovery) {
              throw Object.assign(new Error('Check your previous Paid Call request before requesting another.'), {
                retrySameBooking: false, bookingNotSubmitted: true,
              })
            }
            entry = { attempt, fingerprint, inFlight: null, uncertain: false, result: null }
            state.attempts.set(fingerprint, entry)
            if (attempt.review) state.recovery = entry
          }
          if (entry.result) return Promise.resolve(entry.result)
          state.active = entry
        }
        if (!entry.inFlight) {
          const runAttempt = function () {
            if (!previousRun) {
              /* A refusal thrown before the command starts (the booking
                 notice recheck) must still reach the cleanup below. Thrown
                 straight out of runBooking, it left state.active set and
                 every later request on the page failed until a refresh. */
              try {
                return entry.attempt.run()
              } catch (error) {
                return Promise.reject(error)
              }
            }
            try {
              return previousRun(container, fingerprint, function () {
                return { run: function () { return state.attempts.get(fingerprint).attempt.run() } }
              }, validateResult)
            } catch (error) {
              return Promise.reject(Object.assign(error, { bookingNotSubmitted: true, retrySameBooking: false }))
            }
          }
          entry.inFlight = runAttempt().then(function (result) {
            if (validateResult) validateResult(result)
            if (entry.attempt.review) entry.result = result
            else if (state.attempts.get(fingerprint) === entry) state.attempts.delete(fingerprint)
            entry.uncertain = false
            return result
          }).catch(function (error) {
            if (error.bookingNotSubmitted) {
              if (!entry.uncertain) {
                state.attempts.delete(fingerprint)
                if (state.recovery === entry) state.recovery = null
              }
            } else if (typeof entry.attempt.isDefinitiveRejection === 'function') {
              entry.uncertain = !entry.attempt.isDefinitiveRejection(error, entry.uncertain)
              error.retrySameBooking = entry.uncertain
              if (!entry.uncertain) {
                state.attempts.delete(fingerprint)
                if (state.recovery === entry) state.recovery = null
              }
            }
            throw error
          }).finally(function () {
            if (state.active === entry) state.active = null
            entry.inFlight = null
          })
        }
        return entry.inFlight
      },
    }
    if (previousRun && typeof existing.register === 'function' && typeof existing.reset === 'function') {
      existing.runBooking = lifecycle.runBooking
      existing.getBookingRecovery = lifecycle.getBookingRecovery
      existing.acknowledgeBooking = lifecycle.acknowledgeBooking
      return existing
    }
    global.StartersBookingSurfaceLifecycle = lifecycle
    return lifecycle
  }

  function isStagingHost() {
    return String((global.location && global.location.hostname) || '')
      .trim()
      .toLowerCase() === STAGING_HOST
  }

  function minimumBookingNoticeMinutes(config) {
    if (!isCommonJs && isStagingHost()) return STAGING_MIN_BOOKING_NOTICE_MINUTES
    return String((config && config.booking_id) || '').trim()
      ? PRODUCTION_MIN_RESCHEDULE_NOTICE_MINUTES
      : PRODUCTION_MIN_BOOKING_NOTICE_MINUTES
  }

  function slotMeetsBookingNotice(slot, nowMs) {
    const start = Number(slot && slot.start)
    const minimumStartMs = Number(nowMs === undefined ? Date.now() : nowMs) +
      minimumBookingNoticeMinutes() * 60 * 1000
    return Number.isFinite(start) && start >= minimumStartMs
  }

  // The earliest start a loaded calendar may offer for this config.
  function calendarNoticeFloorMs(config, nowMs) {
    const resolvedNowMs = Number(nowMs === undefined ? Date.now() : nowMs)
    return (
      String((config && config.booking_id) || '').trim()
        ? Math.floor(resolvedNowMs / 1000) * 1000
        : resolvedNowMs
    ) + minimumBookingNoticeMinutes(config) * 60 * 1000
  }

  /* The load-time floor, measured again now. A calendar left open drifts: a
     time that met the notice at load can fall inside it before the visitor
     confirms. */
  function slotStillMeetsCalendarNotice(slot, config, nowMs) {
    const start = Number(slot && slot.start)
    return Number.isFinite(start) && start >= calendarNoticeFloorMs(config, nowMs)
  }

  function isValidGuestEmail(email) {
    if (!GUEST_EMAIL_PATTERN.test(email) || email.length > 254) return false
    const at = email.lastIndexOf('@')
    const local = email.slice(0, at)
    const domain = email.slice(at + 1)
    if (
      !local ||
      local.length > 64 ||
      local.startsWith('.') ||
      local.endsWith('.') ||
      local.includes('..')
    ) return false
    return domain.split('.').every(function (label) {
      return label.length > 0 &&
        label.length <= 63 &&
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
    })
  }

  function createAttemptKey(prefix) {
    const safePrefix = String(prefix || 'attempt').replace(/[^a-z0-9_-]/gi, '-')
    let entropy = ''
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      entropy = global.crypto.randomUUID()
    } else {
      entropy =
        Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14)
    }
    const key = safePrefix + '-' + entropy
    if (!key || key.length > MAX_KEY_LENGTH) {
      throw new Error('Unable to create a bounded idempotency key')
    }
    return key
  }

  function validateKey(value) {
    if (typeof value !== 'string' || !value || value.length > MAX_KEY_LENGTH) {
      throw new Error('A bounded idempotency key is required')
    }
    return value
  }

  function validatePaymentMethodId(value) {
    if (
      typeof value !== 'string' ||
      !value.startsWith('pm_') ||
      value.length > MAX_PAYMENT_METHOD_LENGTH
    ) {
      throw new Error('A valid Stripe PaymentMethod ID is required')
    }
    return value
  }

  function validateSetupIntentId(value) {
    if (
      typeof value !== 'string' ||
      !/^seti_[A-Za-z0-9]+$/.test(value) ||
      value.length > MAX_SETUP_INTENT_LENGTH
    ) {
      throw new Error('A valid Stripe SetupIntent ID is required')
    }
    return value
  }

  function requireConsent(value) {
    if (value !== true) throw new Error('Please confirm the payment authorization to continue')
    return true
  }

  function normalizeGuestEmails(values, excludedEmails) {
    const excluded = new Set((excludedEmails || []).map(function (value) {
      return String(value || '').trim().toLowerCase()
    }).filter(Boolean))
    const normalized = []
    const seen = new Set()
    ;(Array.isArray(values) ? values : []).forEach(function (value) {
      const email = String(value || '').trim().toLowerCase()
      if (!email) return
      if (!isValidGuestEmail(email)) {
        throw new Error('Enter a valid guest email address')
      }
      if (excluded.has(email) || seen.has(email)) return
      if (normalized.length >= MAX_GUEST_EMAILS) {
        throw new Error('You can add up to five guest email addresses')
      }
      seen.add(email)
      normalized.push(email)
    })
    return normalized.sort()
  }

  function readGuestEmails(popup, excludedEmails) {
    if (!popup || typeof popup.querySelectorAll !== 'function') {
      throw new Error('The authored guest email form is unavailable')
    }
    const fields = Array.from(popup.querySelectorAll('[data-call-guest-email]'))
    if (fields.length !== MAX_GUEST_EMAILS) {
      throw new Error('The authored guest email form is incomplete')
    }
    const values = fields.map(function (field) {
      if (
        field &&
        String(field.value || '').trim() &&
        typeof field.checkValidity === 'function' &&
        !field.checkValidity()
      ) throw new Error('Enter a valid guest email address')
      return field && field.value
    })
    return normalizeGuestEmails(values, excludedEmails)
  }

  function bookingRequestFingerprint(input) {
    const payload = bookingPayload(input, 'fingerprint')
    delete payload.idempotency_key
    return JSON.stringify(payload)
  }

  async function authenticatedRequest(path, method, payload) {
    const url = XANO_BASE + path
    const options = {
      method,
      headers: { 'Content-Type': 'application/json' },
    }
    if (payload !== undefined) options.body = JSON.stringify(payload)
    let response
    if (typeof global.xanoAuthFetch === 'function') {
      response = await global.xanoAuthFetch(url, options)
    } else if (typeof global.getXanoAuthToken === 'function') {
      const token = await global.getXanoAuthToken()
      if (!token) throw new Error('Xano authentication returned no token')
      options.headers.Authorization = 'Bearer ' + token
      response = await global.fetch(url, options)
    } else {
      throw new Error('The authenticated Xano bridge is unavailable')
    }
    const data = await response.json().catch(function () {
      return null
    })
    if (!response.ok) {
      throw Object.assign(new Error(path + ' failed (' + response.status + ')'), {
        status: response.status,
        data,
      })
    }
    if (!data || typeof data !== 'object') {
      throw new Error(path + ' returned no data')
    }
    return data
  }

  function authenticatedPost(path, payload) {
    return authenticatedRequest(path, 'POST', payload)
  }

  function getReadiness() {
    return authenticatedRequest(READINESS_PATH, 'GET')
  }

  // Called only by an explicit payment-screen owner after readiness resolves.
  // Never accept a caller-supplied Stripe customer or silently truncate pages.
  async function getSavedPaymentMethods(environment) {
    if (!['test', 'live'].includes(environment)) throw new Error('Payment environment is invalid')
    const items = []
    const seen = new Set()
    let cursor = ''
    let defaults = 0
    for (let page = 0; page < 100; page += 1) {
      const result = await authenticatedRequest(PAYMENT_METHODS_PATH +
        (cursor ? '?starting_after=' + encodeURIComponent(cursor) : ''), 'GET')
      if (result.environment !== environment || !Array.isArray(result.items) ||
          typeof result.has_more !== 'boolean' || typeof result.next_cursor !== 'string') {
        throw new Error('Payment methods response is invalid')
      }
      result.items.forEach(function (card) {
        if (!card || typeof card.id !== 'string' || validatePaymentMethodId(card.id) !== card.id ||
            seen.has(card.id) || typeof card.brand !== 'string' || !card.brand.trim() ||
            !/^\d{4}$/.test(card.last4) || typeof card.last4 !== 'string' ||
            !Number.isInteger(card.exp_month) || card.exp_month < 1 || card.exp_month > 12 ||
            !Number.isInteger(card.exp_year) || card.exp_year < 2000 ||
            typeof card.is_default !== 'boolean') {
          throw new Error('Payment card response is invalid')
        }
        seen.add(card.id)
        if (card.is_default) defaults += 1
        if (defaults > 1) throw new Error('Payment default changed while loading cards')
        items.push({ id: card.id, brand: card.brand, last4: card.last4,
          exp_month: card.exp_month, exp_year: card.exp_year, is_default: card.is_default })
      })
      if (!result.has_more) {
        if (result.next_cursor !== '') throw new Error('Payment methods pagination is invalid')
        return { environment, items }
      }
      const last = result.items[result.items.length - 1]
      if (!last || result.next_cursor !== last.id || result.next_cursor === cursor) {
        throw new Error('Payment methods pagination is invalid')
      }
      cursor = result.next_cursor
    }
    throw new Error('Payment methods pagination exceeded its limit')
  }

  function availabilityQuery(config, nowMs) {
    const configId = String((config && config.config_id) || '').trim()
    const grantId = String((config && config.grant_id) || '').trim()
    const duration = Number(config && config.duration)
    if (!configId || !grantId || !Number.isInteger(duration) || duration <= 0) {
      throw new Error('A valid paid-call service is required')
    }
    const start =
      Math.floor(Number(nowMs === undefined ? Date.now() : nowMs) / 1000) +
      minimumBookingNoticeMinutes(config) * 60
    const end = start + 14 * 24 * 60 * 60
    const query = new URLSearchParams({
      grant_id: grantId,
      configuration_id: configId,
      start_time: String(start),
      end_time: String(end),
      region: 'us',
    })
    const bookingId = String((config && config.booking_id) || '').trim()
    if (bookingId) query.set('booking_id', bookingId)
    return AVAILABILITY_PATH + '?' + query.toString()
  }

  function normalizeAvailabilitySlots(result, config, nowMs) {
    const durationMs = Number(config && config.duration) * 60 * 1000
    const minimumStartMs = calendarNoticeFloorMs(config, nowMs)
    const rows = Array.isArray(result && result.time_slots) ? result.time_slots : []
    return rows.map(function (slot) {
      const startSeconds = Number(slot && slot.start_time)
      const endSeconds = Number(slot && slot.end_time)
      const start = startSeconds * 1000
      const end = Number.isFinite(endSeconds) && endSeconds > startSeconds
        ? endSeconds * 1000
        : start + durationMs
      return { start, end }
    }).filter(function (slot) {
      return Number.isFinite(slot.start) &&
        Number.isFinite(slot.end) &&
        slot.end > slot.start &&
        slot.start >= minimumStartMs
    }).sort(function (a, b) {
      return a.start - b.start
    })
  }

  async function getPaidAvailability(config, nowMs) {
    const resolvedNowMs = Number(nowMs === undefined ? Date.now() : nowMs)
    const result = await authenticatedRequest(availabilityQuery(config, resolvedNowMs), 'GET')
    return normalizeAvailabilitySlots(result, config, resolvedNowMs)
  }

  function createSetupAttempt(idempotencyKey, options) {
    const settings = options || {}
    requireConsent(settings.consent)
    const key = validateKey(
      idempotencyKey || createAttemptKey('brand-payment-setup'),
    )
    return {
      idempotencyKey: key,
      consentVersion: CONSENT_VERSION,
      run: async function () {
        const result = await authenticatedPost(SETUP_PATH, {
          idempotency_key: key,
          off_session_consent: true,
          consent_version: CONSENT_VERSION,
        })
        if (!result || typeof result.client_secret !== 'string' || !result.client_secret) {
          throw new Error('Card setup could not be started')
        }
        if (result.setup_intent_id !== undefined && result.setup_intent_id !== null && result.setup_intent_id !== '') {
          validateSetupIntentId(result.setup_intent_id)
        }
        return result
      },
    }
  }

  /**
   * The SetupIntent ID the set-default route must verify: Stripe's confirmed
   * object is authoritative, the setup route's echo is the fallback for an
   * older route, and a disagreement between the two is a stop.
   */
  function resolveSetupIntentId(setup, confirmed) {
    const fromStripe = confirmed && confirmed.setupIntent && confirmed.setupIntent.id
    const fromRoute = setup && setup.setup_intent_id
    const chosen = fromStripe || fromRoute
    if (!chosen) throw new Error('The card setup did not return a SetupIntent')
    validateSetupIntentId(chosen)
    if (fromStripe && fromRoute && fromStripe !== fromRoute) throw new Error('The card setup changed during confirmation')
    return chosen
  }

  function createDefaultSelectionAttempt(paymentMethodId, idempotencyKey, setupIntentId) {
    const methodId = validatePaymentMethodId(paymentMethodId)
    const setupId = validateSetupIntentId(setupIntentId)
    const key = validateKey(
      idempotencyKey || createAttemptKey('brand-default-card'),
    )
    return {
      paymentMethodId: methodId,
      setupIntentId: setupId,
      idempotencyKey: key,
      run: function () {
        return authenticatedPost(SET_DEFAULT_PATH, {
          setup_intent_id: setupId,
          payment_method_id: methodId,
          idempotency_key: key,
        })
      },
    }
  }

  function createSavedCardSelection(environment, options) {
    const settings = options || {}
    let cards = []
    let selectedId = ''
    let attempt = null
    let pending = null
    let pendingKind = ''
    function snapshot() {
      return { cards: cards.map(card => Object.assign({}, card)), selectedId, busy: Boolean(pending) }
    }
    function exclusive(kind, operation) {
      if (pending) return pendingKind === kind ? pending : Promise.reject(new Error('Payment selection is busy'))
      pendingKind = kind
      pending = Promise.resolve().then(operation).finally(function () {
        pending = null
        pendingKind = ''
      }).then(snapshot)
      return pending
    }
    return {
      snapshot,
      load: function (options) {
        return exclusive('load', async function () {
          const result = await getSavedPaymentMethods(environment)
          cards = result.items
          if ((options && options.selectDefault) || !cards.some(card => card.id === selectedId)) {
            selectedId = (cards.find(card => card.is_default) || {}).id || ''
            attempt = null
          }
          return snapshot()
        })
      },
      select: function (id) {
        if (pending || !cards.some(card => card.id === id)) return false
        if (selectedId !== id) attempt = null
        selectedId = id
        return true
      },
      save: function (saveOptions) {
        const request = saveOptions || {}
        return exclusive('save', async function () {
          if (!cards.some(card => card.id === selectedId)) throw new Error('Select a saved card')
          requireConsent(request.consent)
          const stripeProvider = request.stripe || settings.stripe
          // Retain every command identity after an ambiguous response or failed
          // readback. A retry must not become a second setup or default intent.
          if (!attempt) attempt = { paymentMethodId: selectedId, setup: createSetupAttempt(undefined, { consent: true }) }
          if (!attempt.setupIntentId) {
            const setup = await attempt.setup.run()
            const stripe = typeof stripeProvider === 'function' ? await stripeProvider() : stripeProvider
            if (!stripe || typeof stripe.confirmCardSetup !== 'function') throw new Error('Stripe is unavailable for the saved card')
            // Stability B58 (2026-10-23): a Stripe confirm that never settles left the
            // Brand on "Updating your default card…". Bound the wait; the bound must
            // exceed a 3D Secure challenge (bank SMS/OTP), which this call also covers.
            // The attempt keeps its command identity, so a retry reuses the same SetupIntent.
            let confirmed = await withSavedCardConfirmTimeout(
              stripe.confirmCardSetup(setup.client_secret, { payment_method: selectedId }),
            )
            // A retry after a timed-out wait can meet a SetupIntent that Stripe already
            // confirmed; Stripe then returns it with setup_intent_unexpected_state.
            if (
              confirmed.error &&
              confirmed.error.code === 'setup_intent_unexpected_state' &&
              confirmed.error.setup_intent &&
              confirmed.error.setup_intent.status === 'succeeded'
            ) confirmed = { setupIntent: confirmed.error.setup_intent }
            if (confirmed.error) throw new Error(confirmed.error.message || 'The saved card could not be confirmed')
            const confirmedMethod = confirmed.setupIntent && confirmed.setupIntent.payment_method
            const confirmedMethodId = confirmedMethod && typeof confirmedMethod === 'object' ? confirmedMethod.id : confirmedMethod
            if (confirmedMethodId && confirmedMethodId !== selectedId) throw new Error('The confirmed card does not match the selected card')
            attempt.setupIntentId = resolveSetupIntentId(setup, confirmed)
          }
          if (!attempt.default) attempt.default = createDefaultSelectionAttempt(selectedId, undefined, attempt.setupIntentId)
          await attempt.default.run()
          const result = await getSavedPaymentMethods(environment)
          if (!result.items.some(card => card.id === selectedId && card.is_default)) {
            throw new Error('The selected default card could not be verified')
          }
          cards = result.items
          attempt = null
          return snapshot()
        })
      },
    }
  }

  async function completeCardSetupAttempt(paymentAttempt, options) {
    const settings = options || {}
    const isCurrent = settings.isCurrent
    if (!paymentAttempt || typeof isCurrent !== 'function') throw new Error('Card setup ownership is required')
    if (!['test', 'live'].includes(settings.environment)) throw new Error('Card setup environment is invalid')
    if (!isCurrent()) return false
    if (paymentAttempt.ready) return true
    requireConsent(settings.consent)
    if (!paymentAttempt.setupAttempt) paymentAttempt.setupAttempt = createSetupAttempt(undefined, { consent: true })
    const setup = await paymentAttempt.setupAttempt.run()
    if (!isCurrent()) return false
    const confirmed = await settings.stripe.confirmCardSetup(setup.client_secret, {
      payment_method: {
        card: settings.card,
        billing_details: { name: settings.brandName || '', email: settings.brandEmail || '' },
      },
    })
    if (!isCurrent()) return false
    if (confirmed.error) throw new Error(confirmed.error.message || 'Card setup failed')
    const confirmedMethod = confirmed.setupIntent && confirmed.setupIntent.payment_method
    const paymentMethod = confirmedMethod && typeof confirmedMethod === 'object' ? confirmedMethod.id : confirmedMethod
    const setupIntentId = resolveSetupIntentId(setup, confirmed)
    if (!paymentAttempt.defaultAttempt || paymentAttempt.defaultPaymentMethod !== paymentMethod || paymentAttempt.defaultSetupIntent !== setupIntentId) {
      paymentAttempt.defaultPaymentMethod = paymentMethod
      paymentAttempt.defaultSetupIntent = setupIntentId
      paymentAttempt.defaultAttempt = createDefaultSelectionAttempt(paymentMethod, undefined, setupIntentId)
    }
    await paymentAttempt.defaultAttempt.run()
    if (!isCurrent()) return false
    const readiness = await getReadiness()
    if (!isCurrent()) return false
    if (readiness.environment !== settings.environment) throw new Error('Card setup environment changed')
    if (!readiness.bookable) throw new Error('The payment method is not ready')
    paymentAttempt.paymentMethodId = paymentMethod
    paymentAttempt.setupAttempt = null
    paymentAttempt.defaultAttempt = null
    paymentAttempt.defaultPaymentMethod = ''
    paymentAttempt.defaultSetupIntent = ''
    paymentAttempt.ready = true
    return true
  }

  const savedCardPickerInstallations = new WeakMap()
  const cardSetupFormInstallations = new WeakMap()

  /**
   * The Brand's explicit off-session consent, rendered by the client next to
   * the authored card controls. It is a required step of both card paths, so
   * the client owns it rather than depending on an authored checkbox that a
   * page may not carry. An authored `[payment-consent]` control is adopted
   * when present so a designed checkbox wins over the generated one.
   */
  function placeBefore(node, anchor, fallbackParent) {
    const parent = anchor && anchor.parentNode
    if (parent && typeof parent.insertBefore === 'function') { parent.insertBefore(node, anchor); return }
    if (fallbackParent && typeof fallbackParent.appendChild === 'function') fallbackParent.appendChild(node)
  }

  function buildConsentControl(document, modal, marker) {
    const authored = modal && typeof modal.querySelector === 'function' ? modal.querySelector('[payment-consent]') : null
    if (authored) {
      const authoredInput = authored.tagName && String(authored.tagName).toLowerCase() === 'input'
        ? authored
        : (typeof authored.querySelector === 'function' ? authored.querySelector('input') : null)
      if (authoredInput) return { wrap: authored, input: authoredInput, generated: false }
    }
    const wrap = document.createElement('label')
    wrap.setAttribute('data-payment-consent', marker)
    wrap.setAttribute('class', 'payment-consent')
    // One clickable row. The site's input reset uses !important, so each
    // visibility property is set with important priority.
    function forceStyles(node, entries) {
      if (!node || !node.style) return
      entries.forEach(function (entry) {
        if (typeof node.style.setProperty === 'function') node.style.setProperty(entry[0], entry[1], 'important')
        else node.style[entry[0].replace(/^-/, '').replace(/-([a-z])/g, function (m, c) { return c.toUpperCase() })] = entry[1]
      })
    }
    forceStyles(wrap, [['display', 'flex'], ['align-items', 'flex-start'], ['gap', '0.5rem'], ['cursor', 'pointer']])
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.setAttribute('type', 'checkbox')
    input.setAttribute('data-payment-consent-input', '')
    input.setAttribute('aria-label', 'Payment authorization')
    input.checked = false
    // Webflow's reset sets appearance:none and a zero size on inputs, which hides an unstyled checkbox.
    forceStyles(input, [['appearance', 'auto'], ['-webkit-appearance', 'checkbox'], ['width', '16px'], ['height', '16px'],
      ['min-width', '16px'], ['min-height', '16px'], ['margin', '0.2rem 0 0'], ['opacity', '1'], ['visibility', 'visible'],
      ['display', 'inline-block'], ['position', 'static'], ['flex', '0 0 auto']])
    const text = document.createElement('span')
    text.setAttribute('data-payment-consent-text', '')
    text.textContent = CONSENT_TEXT
    wrap.appendChild(input)
    wrap.appendChild(text)
    return { wrap, input, generated: true }
  }

  function installCardSetupForm(modal, options) {
    const settings = options || {}
    if (!['test', 'live'].includes(settings.environment)) throw new Error('Card setup environment is invalid')
    const host = modal && modal.querySelector('[card-element]')
    const save = modal && modal.querySelector('[save-card-btn]')
    const error = modal && modal.querySelector('[card-error]')
    const status = modal && modal.querySelector('[save-card-status]')
    if (!host || !save || !error || !status) throw new Error('The authored payment form is incomplete')
    const previous = cardSetupFormInstallations.get(modal)
    if (previous) previous.dispose()
    const document = modal.ownerDocument
    let generation = 0
    let disposed = false
    let complete = false
    let busy = false
    let attempt = {}
    const ownsContext = () => typeof settings.isCurrent !== 'function' || settings.isCurrent()
    const back = buildSiteButton(document, 'Back', 'secondary')
    back.wrap.setAttribute('data-payment-card-back', '')
    save.parentNode.insertBefore(back.wrap, save)
    host.parentNode.insertBefore(error, host)
    const consent = buildConsentControl(document, modal, 'card-setup')
    if (consent.generated) placeBefore(consent.wrap, back.wrap, modal)
    error.setAttribute('role', 'alert')
    status.setAttribute('role', 'status')
    const title = modal.querySelector('[booking-popup-title]')
    if (title) title.textContent = 'Your Cards'
    modal.querySelectorAll('[pm-use-this]').forEach(control => { control.hidden = true; control.style.display = 'none' })
    labelCardSaveControl(save)
    function paint() {
      if (disposed) return
      const disabled = busy || !ownsContext() || (!complete && !attempt.ready) || (!attempt.ready && consent.input.checked !== true)
      save.disabled = disabled
      save.setAttribute('aria-disabled', String(disabled))
      save.querySelectorAll('button').forEach(button => { button.disabled = disabled })
      modal.setAttribute('aria-busy', String(busy))
    }
    let fields
    try { fields = mountSecureCardFields(settings.stripe, secureCardMounts(document, host), function (event) {
      if (disposed) return
      complete = event.complete
      paintCardError(error, event.error ? event.error.message : '')
      paint()
    }) } catch (failure) {
      back.wrap.remove()
      if (consent.generated && typeof consent.wrap.remove === 'function') consent.wrap.remove()
      throw failure
    }
    function reset() {
      if (disposed) return
      generation += 1
      attempt = {}
      busy = false
      complete = false
      fields.clear()
      consent.input.checked = false
      paintCardError(error, '')
      status.textContent = ''
      paint()
    }
    function consentChanged() {
      if (disposed) return
      paintCardError(error, '')
      paint()
    }
    function goBack(event) {
      event.preventDefault()
      reset()
      if (typeof settings.onBack === 'function') settings.onBack()
    }
    async function submit(event) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (disposed || save.disabled || busy || !ownsContext()) return
      const ownedGeneration = generation
      const isCurrent = () => !disposed && generation === ownedGeneration && ownsContext()
      busy = true
      paint()
      paintCardError(error, '')
      status.textContent = 'Saving card…'
      try {
        const done = await completeCardSetupAttempt(attempt, {
          stripe: settings.stripe, card: fields.card, environment: settings.environment,
          brandName: settings.brandName, brandEmail: settings.brandEmail, isCurrent,
          consent: consent.input.checked === true,
        })
        if (!done || !isCurrent()) return
        status.textContent = 'Card saved.'
        if (typeof settings.onSaved === 'function') await settings.onSaved(attempt.paymentMethodId)
      } catch (failure) {
        if (!isCurrent()) return
        paintCardError(error, failure.message || 'Card setup failed')
        status.textContent = ''
      } finally {
        if (!disposed && generation === ownedGeneration) {
          busy = false
          if (!ownsContext()) status.textContent = ''
          paint()
        }
      }
    }
    save.addEventListener('click', submit, true)
    back.button.addEventListener('click', goBack)
    consent.input.addEventListener('change', consentChanged)
    const closeControls = Array.from(modal.querySelectorAll('[data-modal-close], [popup-stripe-card-close]'))
    closeControls.forEach(control => control.addEventListener('click', reset))
    modal.addEventListener('cancel', reset)
    modal.addEventListener('close', reset)
    reset()
    const controller = {
      reset,
      dispose: function () {
        if (disposed) return
        disposed = true
        generation += 1
        fields.destroy()
        save.removeEventListener('click', submit, true)
        back.button.removeEventListener('click', goBack)
        if (typeof consent.input.removeEventListener === 'function') consent.input.removeEventListener('change', consentChanged)
        closeControls.forEach(control => control.removeEventListener('click', reset))
        modal.removeEventListener('cancel', reset)
        modal.removeEventListener('close', reset)
        back.wrap.remove()
        if (consent.generated && typeof consent.wrap.remove === 'function') consent.wrap.remove()
        if (cardSetupFormInstallations.get(modal) === controller) cardSetupFormInstallations.delete(modal)
      },
    }
    cardSetupFormInstallations.set(modal, controller)
    return controller
  }

  function installSavedCardPicker(panel, options) {
    const settings = options || {}
    const ownsContext = () => typeof settings.isCurrent !== 'function' || settings.isCurrent()
    const template = panel && panel.querySelector('[pm-card-template]')
    const list = panel && panel.querySelector('[customer-cards-list]')
    const use = panel && panel.querySelector('[pm-use-this]')
    if (!template || !list || !use) throw new Error('Saved card controls are unavailable')
    const previous = savedCardPickerInstallations.get(panel)
    if (previous) previous.dispose()
    use.querySelectorAll('button').forEach(button => button.setAttribute('aria-label', 'Use this card'))
    panel.querySelectorAll('[popup-stripe-card-open] button').forEach(button => button.setAttribute('aria-label', 'Add payment method'))
    const document = panel.ownerDocument
    const stripeProvider = () => {
      if (typeof settings.stripe === 'function') return settings.stripe()
      if (settings.stripe) return settings.stripe
      return stripeForPaymentEnvironment(settings.environment)
    }
    const selection = createSavedCardSelection(settings.environment, { stripe: stripeProvider })
    const status = document.createElement('p')
    status.setAttribute('data-payment-selection-status', '')
    status.setAttribute('role', 'status')
    status.setAttribute('aria-live', 'polite')
    list.parentNode.insertBefore(status, list)
    const consent = buildConsentControl(document, panel, 'saved-card')
    if (consent.generated) placeBefore(consent.wrap, use, panel)
    template.hidden = true
    template.style.display = 'none'
    list.setAttribute('role', 'radiogroup')
    list.setAttribute('aria-label', 'Saved cards')
    let disposed = false
    let loading = false
    let loaded = false
    let saving = false
    let verifiedDefaultId = ''
    let rows = []
    function paint() {
      if (disposed) return
      const state = selection.snapshot()
      const busy = loading || saving || state.busy || !loaded || !ownsContext()
      const unconsented = verifiedDefaultId !== state.selectedId && consent.input.checked !== true
      panel.setAttribute('aria-busy', String(loading || saving || state.busy))
      use.setAttribute('aria-disabled', String(busy || !state.selectedId || unconsented))
      use.querySelectorAll('button').forEach(button => { button.disabled = busy || !state.selectedId || unconsented })
      rows.forEach(function (row) {
        const selected = row.getAttribute('data-id') === state.selectedId
        row.setAttribute('aria-checked', String(selected))
        row.setAttribute('aria-disabled', String(busy))
        row.setAttribute('tabindex', selected || (!state.selectedId && row === rows[0]) ? '0' : '-1')
        row.style.outline = selected ? '2px solid currentColor' : ''
      })
    }
    function render() {
      if (disposed) return
      const state = selection.snapshot()
      list.replaceChildren()
      rows = state.cards.map(function (card) {
        const row = template.cloneNode(true)
        row.removeAttribute('pm-card-template')
        row.removeAttribute('id')
        row.hidden = false
        row.style.display = ''
        row.setAttribute('data-id', card.id)
        row.setAttribute('role', 'radio')
        row.setAttribute('tabindex', '0')
        row.setAttribute('aria-label', card.brand + ' ending in ' + card.last4 +
          ', expires ' + card.exp_month + '/' + card.exp_year + (card.is_default ? ', default' : ''))
        const brand = row.querySelector('[data-payment-card-brand]')
        if (brand) brand.textContent = card.brand
        const expiry = row.querySelector('[data-payment-card-expiry]')
        if (expiry) expiry.textContent = ' · Expires ' + card.exp_month + '/' + card.exp_year
        const last4 = row.querySelector('[last-numbers]')
        if (last4) last4.textContent = card.last4
        const badge = row.querySelector('[tag-default]')
        if (badge) { badge.hidden = !card.is_default; badge.style.display = card.is_default ? '' : 'none' }
        function select(event) {
          if (disposed || loading || saving || !loaded || selection.snapshot().busy || !ownsContext()) return
          if (event.type === 'keydown' && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) {
            event.preventDefault()
            const offset = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1
            const next = rows[(rows.indexOf(row) + offset + rows.length) % rows.length]
            if (next && selection.select(next.getAttribute('data-id'))) { verifiedDefaultId = ''; paint(); next.focus() }
            return
          }
          if (event.type === 'keydown' && ![' ', 'Enter'].includes(event.key)) return
          event.preventDefault()
          if (selection.select(card.id)) { verifiedDefaultId = ''; status.textContent = ''; paint() }
        }
        row.addEventListener('click', select)
        row.addEventListener('keydown', select)
        list.appendChild(row)
        return row
      })
      status.textContent = state.cards.length ? '' : 'No saved cards. Add a payment method to continue.'
      paint()
    }
    async function load(options) {
      if (disposed || loading || saving || selection.snapshot().busy || !ownsContext()) return false
      loading = true
      loaded = false
      status.textContent = 'Loading cards…'
      paint()
      try {
        await selection.load(options)
        if (disposed || !ownsContext()) return false
        loaded = true
        verifiedDefaultId = ''
        render()
        return true
      } catch (error) {
        if (!disposed && ownsContext()) status.textContent = 'Cards could not be loaded. Please try again.'
        return false
      } finally { loading = false; paint() }
    }
    async function save(event) {
      event.preventDefault()
      if (disposed || loading || saving || !loaded || selection.snapshot().busy || !selection.snapshot().selectedId || !ownsContext()) return
      const snapshot = selection.snapshot()
      if (verifiedDefaultId !== snapshot.selectedId && consent.input.checked !== true) {
        status.textContent = 'Please confirm the payment authorization to continue.'
        paint()
        return
      }
      if (typeof settings.acquire === 'function' && !settings.acquire()) return
      saving = true
      const request = verifiedDefaultId === snapshot.selectedId ? Promise.resolve(snapshot) : selection.save({ consent: consent.input.checked === true, stripe: stripeProvider })
      status.textContent = 'Updating your default card…'
      paint()
      try {
        const state = await request
        if (disposed || !ownsContext()) return
        verifiedDefaultId = state.selectedId
        render()
        status.textContent = 'Default card updated.'
        if (typeof settings.onSaved === 'function') await settings.onSaved(state.selectedId, state)
        verifiedDefaultId = ''
      } catch (error) {
        if (!disposed && ownsContext()) status.textContent = verifiedDefaultId
          ? 'Your default card changed, but the booking update failed. Please try again.'
          : 'The default card could not be verified. Please try again.'
      } finally {
        saving = false
        if (typeof settings.release === 'function') settings.release()
        paint()
      }
    }
    function consentChanged() { if (!disposed) { if (consent.input.checked) status.textContent = ''; paint() } }
    use.addEventListener('click', save)
    consent.input.addEventListener('change', consentChanged)
    paint()
    const controller = {
      load,
      dispose: function () {
        if (disposed) return
        disposed = true
        use.removeEventListener('click', save)
        if (typeof consent.input.removeEventListener === 'function') consent.input.removeEventListener('change', consentChanged)
        rows = []
        list.replaceChildren()
        status.remove()
        if (consent.generated && typeof consent.wrap.remove === 'function') consent.wrap.remove()
        if (savedCardPickerInstallations.get(panel) === controller) savedCardPickerInstallations.delete(panel)
      },
    }
    savedCardPickerInstallations.set(panel, controller)
    return controller
  }

  function bookingPayload(input, idempotencyKey) {
    const source = input || {}
    const start = Number(source.start)
    const end = Number(source.end)
    const starterSlug = String(source.starter_slug || '').trim()
    const configId = String(source.config_id || '').trim()
    const timezone = String(source.timezone || '').trim()
    if (!starterSlug || !configId || !timezone || !Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
      throw new Error('A valid paid-call slot is required')
    }
    const payload = {
      starter_slug: starterSlug,
      config_id: configId,
      start,
      end,
      timezone,
      idempotency_key: validateKey(idempotencyKey),
    }
    if (source.expected_payment_method_id !== undefined) payload.expected_payment_method_id = validatePaymentMethodId(source.expected_payment_method_id)
    const topic = String(source.topic || '').trim()
    const context = String(source.context || '').trim()
    if (topic) payload.topic = topic
    if (context) payload.context = context
    const guestEmails = normalizeGuestEmails(source.guest_emails, [
      source.brand_email,
      source.starter_email,
    ])
    if (guestEmails.length) payload.guest_emails = guestEmails
    return payload
  }

  function createBookingAttempt(input, idempotencyKey) {
    const key = validateKey(
      idempotencyKey || createAttemptKey('brand-paid-call-booking'),
    )
    const payload = bookingPayload(input, key)
    return {
      idempotencyKey: key,
      payload,
      isDefinitiveRejection: payload.expected_payment_method_id ? function (error, uncertain) {
        const message = String(error.data && error.data.message)
        if (error.status === 400 && message === 'This booking request previously failed; use a new idempotency key') return true
        if (uncertain || /reconcil|unresolved/i.test(message)) return false
        return [400, 401, 403, 404, 422].includes(error.status) ||
          (error.status === 409 && /payment_method_changed/i.test(String(error.data && error.data.code)))
      } : null,
      run: async function () {
        const result = await authenticatedPost(BOOKING_PATH, payload)
        return requireCanonicalBookingProof(result)
      },
    }
  }

  function requireCanonicalBookingProof(result) {
    const booking = result && result.booking
    const rowId = String((booking && booking.row_id) || '').trim()
    const bookingId = String((booking && booking.booking_id) || '').trim()
    if (!rowId || !bookingId) {
      throw new Error('The canonical booking response is incomplete')
    }
    return result
  }

  async function stripeForPaymentEnvironment(environment) {
    if (!['test', 'live'].includes(environment)) throw new Error('Payment environment is invalid')
    const Stripe = await loadStripe()
    return Stripe(environment === 'test' ? STRIPE_PUBLIC_KEY_TEST : STRIPE_PUBLIC_KEY_LIVE)
  }

  // Stripe.js is one page-wide tag. A browser fires its `load` or `error` once,
  // so a tag that was blocked (extension, CSP, network) or that loaded without
  // defining `Stripe` before a listener here was attached never settles a
  // listener attached later. Every tag this file inserts or watches records its
  // outcome in STRIPE_JS_STATE; a dead tag is replaced at most once per load;
  // and the whole load is bounded, so the card step always reaches its error
  // state. Concurrent calls share one load, and a failed load is not kept, so a
  // later retry starts a new one. Removing a script does not cancel its fetch or
  // its execution, so a tag this file inserted keeps 'loading' after a timeout
  // and a retry watches that same fetch instead of starting a second copy.
  const STRIPE_JS_SRC = 'https://js.stripe.com/v3/'
  const STRIPE_JS_STATE = 'data-stripe-js-state'
  const STRIPE_LOAD_TIMEOUT_MS = 15000
  const SAVED_CARD_CONFIRM_TIMEOUT_MS = 300000

  function withSavedCardConfirmTimeout(promise) {
    let timer = null
    const timeout = new Promise(function (resolve, reject) {
      timer = setTimeout(function () {
        reject(new Error('The saved card confirmation timed out'))
      }, SAVED_CARD_CONFIRM_TIMEOUT_MS)
    })
    return Promise.race([promise, timeout]).finally(function () { clearTimeout(timer) })
  }
  let stripeLoad = null

  function stripeReady() {
    return typeof global.Stripe === 'function'
  }

  function loadStripe() {
    if (stripeReady()) return Promise.resolve(global.Stripe)
    if (!global.document) return Promise.reject(new Error('Stripe.js is unavailable'))
    if (stripeLoad) return stripeLoad
    const load = startStripeLoad(global.document)
    stripeLoad = load
    function release() { if (stripeLoad === load) stripeLoad = null }
    load.then(release, release)
    return load
  }

  // 'loading' marks a tag tracked before it could fire, so the state proves that
  // no event fired yet. 'watching' marks a tag other code placed: its only event
  // may already have fired, so a load that times out marks it dead.
  function trackStripeTag(tag, state) {
    if (tag.getAttribute(STRIPE_JS_STATE)) return
    tag.setAttribute(STRIPE_JS_STATE, state)
    tag.addEventListener('load', function () { tag.setAttribute(STRIPE_JS_STATE, 'loaded') }, { once: true })
    tag.addEventListener('error', function () { tag.setAttribute(STRIPE_JS_STATE, 'failed') }, { once: true })
  }

  function stripeTagMayStillLoad(tag, document) {
    const state = tag.getAttribute(STRIPE_JS_STATE)
    if (state) return state === 'loading'
    // An unmarked tag was placed by other code. After the document is complete,
    // that tag has already fired its only `load` or `error`.
    return document.readyState !== 'complete'
  }

  function startStripeLoad(document) {
    return new Promise(function (resolve, reject) {
      let tag = null
      let inserted = false
      let settled = false
      const timer = setTimeout(function () {
        // A watched foreign tag that has not settled in the bounded wait is dead
        // for a retry. A tag this file inserted is still fetching, so it stays
        // 'loading' and the next attempt watches the same fetch.
        if (tag && !stripeReady() && tag.getAttribute(STRIPE_JS_STATE) === 'watching') {
          tag.setAttribute(STRIPE_JS_STATE, 'failed')
        }
        finish(new Error('Stripe.js failed to load'))
      }, STRIPE_LOAD_TIMEOUT_MS)
      function unwatch() {
        if (!tag) return
        tag.removeEventListener('load', loaded)
        tag.removeEventListener('error', dead)
      }
      function watch(next) {
        unwatch()
        tag = next
        tag.addEventListener('load', loaded, { once: true })
        tag.addEventListener('error', dead, { once: true })
      }
      // Stripe.js can arrive from a source this load does not watch (a replaced
      // tag that still ran, or another loader), so a ready Stripe always wins
      // over a stalled or failed watched tag.
      function finish(error) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        unwatch()
        if (stripeReady()) resolve(global.Stripe)
        else reject(error)
      }
      function loaded() {
        if (stripeReady()) finish(null)
        else dead()
      }
      function dead() {
        if (settled) return
        if (inserted || stripeReady()) finish(new Error('Stripe.js failed to load'))
        else insertFreshTag()
      }
      function insertFreshTag() {
        const previous = tag
        const script = document.createElement('script')
        script.src = STRIPE_JS_SRC
        trackStripeTag(script, 'loading')
        watch(script)
        inserted = true
        if (previous && typeof previous.remove === 'function') previous.remove()
        document.head.appendChild(script)
      }
      try {
        const existing = document.querySelector('script[src="' + STRIPE_JS_SRC + '"]')
        if (existing && stripeTagMayStillLoad(existing, document)) {
          trackStripeTag(existing, 'watching')
          watch(existing)
        } else {
          tag = existing
          insertFreshTag()
        }
      } catch (error) {
        finish(error)
      }
    })
  }

  function switchStep(popup, target) {
    if (!popup) return
    popup.querySelectorAll('[schedule-step]').forEach(function (step) {
      step.style.display = step.getAttribute('schedule-step') === target ? 'flex' : 'none'
    })
  }

  function canonicalPaidPrice(config) {
    const cents = Number(config && config.price_cents)
    const currency = String((config && config.currency) || '').toUpperCase()
    if (!Number.isInteger(cents) || cents < 100 || cents > 100000 || cents % 100 !== 0 || currency !== 'USD') return ''
    return '$' + String(cents / 100)
  }

  function applyStyles(node, styles) {
    Object.keys(styles).forEach(function (name) {
      node.style[name] = styles[name]
    })
    return node
  }

  /* ---- the calendar footer's class contract ----
     The calendar mount is wiped on every lifecycle reset, so nothing authored
     can live inside it and the footer's two controls have to be built here.

     ON THE BOOKING SURFACE the two controls are now rendered as the site's own
     button component — the same wrapper/overlay/label markup the Designer
     produces — so they inherit the real design system through the global
     `[data-button-theme]` / `[data-button-style]` attribute rules and
     `.button_main-element`'s typography. Because the component supersedes them,
     `data-booking-confirm-class` and `data-booking-back-class` are IGNORED
     there. Both are harmless if left authored: nothing reads them on that
     surface, and no warning is raised.

     `data-booking-footer-class` still applies its class verbatim and the row
     is still stamped `data-paid-calendar-footer`, but it no longer opts the
     row out of the frame. On the booking surface appearance keys on
     `[data-paid-calendar-element="footer"][data-paid-calendar-footer]` at
     (0,3,0), which outranks the authored (0,1,0) class without `!important`;
     placement (`grid-area`, `order`) still keys on the role attribute alone.
     Those rules declare their own `display:flex`, since only the fallback row
     carries an inline one.

     OFF the booking surface, the dashboard's reschedule calendar still has no
     footer or back control. Its plain single-element confirm still reads
     `data-booking-confirm-class`. The dashboard layout sheet only places that
     control; it does not change this footer or appearance contract.

     Read order is container first, then the dialog the container sits in, so a
     page with several booking surfaces can style one of them differently
     without affecting the rest. */
  const FOOTER_CLASS_ATTRIBUTE = 'data-booking-footer-class'
  const CONFIRM_CLASS_ATTRIBUTE = 'data-booking-confirm-class'

  /**
   * The booking dialog this calendar is mounted inside, or null.
   *
   * Null is a real answer, not a failure: the same engine mounts the
   * dashboard's reschedule calendar (`dashboard-call-actions.js`), which lives
   * in a different dialog entirely.
   *
   * This is deliberately the SAME selector `hire-profile.js` keys its guard
   * stylesheet rule and its `bookingDialogs()` lookup on, and nothing wider.
   * A back control rendered on a surface those two cannot reach is a control
   * nothing ever hides on a direct entry — so anything but an exact match
   * fails closed and renders no control at all. On the published page the
   * dialog carries `data-modal-target="popup-booking"` and `popup-booking`
   * together, so the narrower selector loses nothing.
   */
  const BOOKING_SURFACE_SELECTOR = '[data-modal-target="popup-booking"]'

  function bookingSurfaceFor(container) {
    if (!container || typeof container.closest !== 'function') return null
    return container.closest(BOOKING_SURFACE_SELECTOR)
  }

  /* ---- the calendar's layout, in one injected stylesheet ----
     Four things live here that inline styles cannot express: two media
     queries, a descendant override of the page's own datepicker CSS, and
     bottom spacing that has to apply to the empty-state path as well as the
     calendar. It follows the same shape as the profile script's guard rule:
     one id-guarded <style> in the head, injected once per document.

     EVERY rule is scoped under the booking dialog. That is the whole
     containment story: the dashboard's reschedule calendar mounts this same
     engine into a different dialog, and the page has other jQuery-UI
     datepickers (the contract form's start and end dates) wearing the exact
     same `.ui-datepicker` class. Scoping keeps their painted details
     untouched; the dashboard gets only its separate, dialog-scoped grid.

     No `!important` anywhere. The page's datepicker rules are plain class
     selectors, so a descendant selector under the dialog attribute outranks
     them on specificity alone — verified against computed styles in the
     fixture, not assumed.

     Layout summary:
     - Below 768px: one column, and the two footer buttons stack full width
       with the primary on top. That matches the profile's own vertical CTA
       rail (Hire above Book Call above Message) and stops the longer label
       wrapping to two lines in a half-width button.
     - From 768px up: two columns. The month sets the column height on the
       left; the times, the buttons and the status line stack on the right,
       with the times taking the leftover height and scrolling inside itself
       so a day with many slots cannot grow the modal. */
  const CALENDAR_LAYOUT_STYLE_ID = 'starters-booking-calendar-layout'
  /* The interior frame Jerico tuned in the browser, and the ONLY inset between
     the modal's edges and the calendar's contents at any width — the authored
     step's own padding is zeroed above so these two do not stack. Rem, so it
     tracks the site's responsive root font size (25.85px at 1280, 19.25px at
     375).

     Which edges carry it differs by breakpoint, because the layout does. In
     two columns it goes on the edges that actually touch the panel's margins:
     the month's left, both columns' top and bottom, the times' right, and the
     footer all round. Stacked, every element repeats the horizontal frame and
     only the month opens the top — Jerico specced those values element by
     element at 400px.

     It also replaces the mount's bottom padding from an earlier round: that
     rule is gone at both widths, and the footer's own bottom padding does that
     job — including on the empty-availability path, where the footer is the
     last thing in the mount. */
  const CALENDAR_FRAME = '1.25rem'
  /* The slot chips' two states. Resting is `#eee` — the same grey as the month
     picker's fill and the timezone select's hairline, so the three read as one
     surface.
     It is written from JavaScript rather than the sheet because the chips are
     built here and their state flips on click; every place that writes the
     resting colour must use this constant, including the deselect reset, or a
     select-then-deselect leaves one chip a different grey from its neighbours. */
  const BOOKING_SLOT_RESTING_BACKGROUND = '#eee'
  const SLOT_SELECTED_BACKGROUND = '#1f211d'
  /* The engine's muted text grey — the timezone caption and the status line. */
  const ENGINE_MUTED_INK = '#6f746d'
  /* The footer band draws no rule any more. The timezone select's closed face
     is the one thing left wearing this hairline. */
  const CALENDAR_FOOTER_RULE = '1px solid #eee'
  /* Row gap for the stacked mobile footer: the engine's inline `column-gap`
     places nothing in a column. Same 0.5rem as the fallback row's inline
     `gap`, which outranks this rule. */
  const FOOTER_STACK_GAP = '0.5rem'
  /* ---- the status banner ----
     Jerico's round-3 tuning, and a change of kind rather than degree: the
     status stops being a line of text under the buttons and becomes a band
     across the top of the modal's body, overlaying the calendar. His capture
     is `color:white; padding:1rem; width:100%; background:#DD5555`, taken on
     the booking-failed state.

     Only that state is red. The element carries three strings and the other
     two — "no times in the next 14 days" and "Sending your request..." — are
     not failures, so they take a dark olive notification fill instead of an
     alarm colour. The engine tags each write with a tone and these rules
     colour by it.

     The neutral pair is Jerico's round-4 pick. It was `#eee` on `#1f211d`
     first, matching the picker fill and the chips' resting grey; at banner size
     that read as a panel rather than a notice, so both neutral messages now
     wear the same weight as the failure and differ only in hue. */
  const STATUS_ERROR_BACKGROUND = '#DD5555'
  const STATUS_ERROR_COLOR = '#fff'
  const STATUS_NEUTRAL_BACKGROUND = '#434B43'
  const STATUS_NEUTRAL_COLOR = '#fff'
  const STATUS_BANNER_PADDING = '1rem'
  const STATUS_FONT_SIZE = '0.8125rem'
  /* The gap between the timezone selector and the first row of chips. A full frame would
     read as a row of its own; this is Jerico's round-8 value, up from the
     0.5rem the placement round shipped. */
  const TIMEZONE_GAP = '1rem'
  /* ---- the timezone control's closed face ----
     A native select renders as an OS control, which is what Jerico objected
     to. `appearance:none` drops that chrome and the rest of these rebuild it
     in the modal's own language. Only the CLOSED face: the open list is drawn
     by the operating system and cannot be styled, which is the constraint he
     accepted rather than a custom dropdown being built.

     WHITE with a hairline, not the chips' `#eee` fill. The control sits
     directly above the slot chips at both widths, and a grey box on top of a
     field of grey boxes reads as the first chip — an option to pick rather
     than a control to open. White separates the two while the `#eee` border
     keeps it in the family: it is the same grey as the picker's ring and the
     chips' resting fill. Their original was white too; what changes
     is the off-palette `#d7d9d2` border for the modal's own `#eee`. */
  const TIMEZONE_SELECT_BACKGROUND = '#fff'
  const TIMEZONE_SELECT_BORDER = CALENDAR_FOOTER_RULE
  const TIMEZONE_SELECT_RADIUS = '0.375rem'
  /* The floor the suppressed inline styles used to carry (42px). Padding and
     line-height alone leave the control shorter than the chips beside it, and
     nothing else in this rule holds it open — so the height came across with
     the rest of the closed face rather than being dropped with the inline
     writes. Rem, like every other length in this sheet. */
  const TIMEZONE_SELECT_MIN_HEIGHT = '2.625rem'
  const TIMEZONE_CAPTION_SIZE = '0.75rem'
  /* The chevron, drawn to match the month picker's own nav arrows: the same
     2px stroke in the same `#1e211e`. It has to be a background image rather
     than a pseudo-element — a select is a replaced element and does not render
     `::after` reliably across engines. The `#` is percent-encoded because a
     raw one would start the URL's fragment.

     `stroke-linejoin='round'` is not cosmetic here. The default join is a
     miter, and a 2-unit stroke on this 90-degree vertex projects the point to
     y≈6.41 — past the bottom of a 6-unit viewBox, so the tip of the chevron
     was being clipped off. Rounding the join keeps the whole mark inside the
     box without widening it or changing the stroke. */
  const TIMEZONE_SELECT_CHEVRON =
    "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%231e211e' stroke-width='2' stroke-linejoin='round'/%3E%3C/svg%3E\")"
  /* The site's own select-focus treatment, lifted from the timepicker embed
     (`.ui-timepicker-div select:focus`) rather than invented here. */
  const TIMEZONE_FOCUS_BORDER = '#20221f'
  const TIMEZONE_FOCUS_RING = '0 0 0 0.1875rem rgba(32, 34, 31, 0.1)'
  /* ---- lengths are rem; borders and the forced-colors outline are px ----
     Jerico's round-5 call: every length in this sheet is a rem so it tracks the
     site's responsive root font size, the way the frame and the banner's
     padding already did.

     Borders are the usual exception, and it is deliberate rather than an
     oversight. A hairline is a device-pixel affordance, not part of the type
     scale: this site's root is 12.93px at 1280, so `0.0625rem` computes to
     0.81px and renders as an inconsistent, sometimes invisible line. The one
     other exception is the transparent 2px outline used only as a
     forced-colors/High-Contrast focus hook. The same border rule is applied to
     the datepicker sheet's own 1px and 2px borders, so "lengths in rem,
     borders in px, plus the forced-colors outline" holds across both files.

     Note what a rem IS on this site before reading these as no-ops: the root
     font size is responsive — 12.93px at 1280, 16.34px at 400 — so these
     values are about 19% SMALLER than the pixels they replace on desktop and
     about 2% larger at 400. That scaling is the point of the change, but it is
     a visible change, not a unit-only one. */
  const RING = '0.1875rem'
  const CELL_INSET = '0.25rem'
  const SCROLLBAR_WIDTH = '0.1875rem'
  /* Jerico's value and Jerico's reason: "I also added min-height so the
     absolute error wouldn't be weird looking". With the banner out of flow
     there is nothing holding the panel open on the empty-availability path —
     the mount would collapse to the height of one button and the banner would
     cover it. Rem, so it tracks the site's responsive root font size; the
     calendar state is taller than that at both widths, so this only ever shows
     on the empty path. */
  const CALENDAR_MIN_HEIGHT = '20rem'

  /* ---- the dashboard reschedule calendar's two-column layout ----
     The booking sheet above is scoped entirely under the profile's booking
     dialog, deliberately: the dashboard mounts this same engine into the call
     details dialog, and that containment is what keeps calendar CSS off the
     page's other jQuery-UI datepickers. So the dashboard cannot simply borrow
     it, and re-scoping that sheet would put every one of its rules — footer
     band, status banner, component buttons — onto a surface that was built
     without them.

     This is the one thing the dashboard does want from it: the wide
     arrangement, so the timezone select sits at the top of the right column
     with the times directly beneath it instead of flowing under the month.
     Only the grid lives here. Every painted detail stays authored, and the
     narrow width keeps the engine's own stacked order. */
  const DASHBOARD_SURFACE_SELECTOR = '[data-modal-target="popup-booking-info"]'
  const DASHBOARD_LAYOUT_STYLE_ID = 'starters-dashboard-calendar-layout'

  function ensureDashboardCalendarLayout(document) {
    if (
      !document ||
      typeof document.getElementById !== 'function' ||
      typeof document.createElement !== 'function'
    ) return
    if (document.getElementById(DASHBOARD_LAYOUT_STYLE_ID)) return
    const role = DASHBOARD_SURFACE_SELECTOR + ' [data-paid-calendar-element='
    const style = document.createElement('style')
    style.setAttribute('id', DASHBOARD_LAYOUT_STYLE_ID)
    style.textContent = [
      '@media (min-width:768px){',
      role + '"shell"]{',
      // The engine leaves the shell a block off the booking surface, so the
      // grid has to be declared here rather than only its template.
      'display:grid;',
      'column-gap:2rem;',
      'grid-template-columns:minmax(0,1fr) minmax(0,1fr);',
      /* The month spans rows 1 and 2 so the panel's height stays the month's
         own. The timezone takes its share from inside the right column, which
         means the caption costs the times list height rather than growing the
         modal. The confirm control spans both columns on its own row. */
      'grid-template-areas:"month timezone" "month times" "confirm confirm";',
      'grid-template-rows:min-content minmax(0,1fr) min-content;',
      'align-content:start}',
      role + '"month"]{grid-area:month;align-self:start}',
      role + '"timezone-control"]{grid-area:timezone}',
      // Scrolls within its own row instead of stretching the dialog when a day
      // carries more slots than the month is tall.
      role + '"times"]{grid-area:times;align-content:start;overflow-y:auto;overscroll-behavior:contain}',
      role + '"confirm"]{grid-area:confirm}',
      '}',
    ].join('')
    ;(document.head || document.documentElement).appendChild(style)
  }

  function ensureBookingCalendarLayout(document) {
    if (
      !document ||
      typeof document.getElementById !== 'function' ||
      typeof document.createElement !== 'function'
    ) return
    if (document.getElementById(CALENDAR_LAYOUT_STYLE_ID)) return
    const dialog = BOOKING_SURFACE_SELECTOR
    const role = dialog + ' [data-paid-calendar-element='
    /* Every footer row, authored or not. The attribute is doubled for
       specificity, not selection: (0,3,0) beats the authored
       `.call-sched_button-group` (0,1,0) without `!important`. */
    const footerRow = role + '"footer"][data-paid-calendar-footer]'
    const style = document.createElement('style')
    style.setAttribute('id', CALENDAR_LAYOUT_STYLE_ID)
    style.textContent = [
      // ---- every width ----
      /* The month picker's card, as Jerico tuned it in the browser: the 3px
         `#eee` ring and the `#eee` fill, and nothing else. Earlier rounds tried
         a flat picker and then a 1px `#d8d8d8` outline; this ring is what he
         meant by an outline all along, so both of those are gone. The original
         page styling also carried a `0 4px 8px` drop shadow — deliberately NOT
         restored, his capture has the ring alone.

         No `border` and no `padding` here on purpose. Without a `border`
         declaration the page's own `.ui-widget.ui-widget-content{border:0}`
         applies and the picker has no border, which is what he tuned against;
         and with no container padding the header band sits flush again, so the
         pull-back rule that used to compensate for it is gone too.

         `.ui-widget-content` still doubles the specificity. It is not needed
         for these two properties, but the moment anyone adds `border` back to
         this rule it becomes load-bearing again — the page sets that border to
         0 from a <style> in the BODY, which beats this head-injected sheet at
         equal specificity. */
      dialog + ' .ui-datepicker.ui-widget-content{box-shadow:0 0 0 ' + RING + ' var(--Fill-Primary, #eee);background:#eee}',
      /* The weekday header row is LEFT-aligned below the site's tablet
         breakpoint while the date cells are centred, so every label sits at
         its column's left edge and the header reads as ragged and misaligned
         against the dates. Measured at 375px: the labels drift 9.6-14.3px
         left of their own columns, unevenly, because the offset tracks each
         label's width. Verified identical on the published scripts, so this
         is a pre-existing page-CSS bug rather than anything the layout above
         introduced — it is repaired here because this is the surface Jerico
         reported it on, and repaired ONLY here so the contract form's
         datepickers keep the look they have today.
         Centring is the whole fix; the two padding rules give the first and
         last columns the same 4px inset the body cells already have. */
      /* The day chips fill their cell instead of being a fixed 2.75rem box
         centred in it. Jerico's edit, and he made it on the page's GLOBAL
         datepicker sheet — re-scoped here so the contract form's date fields
         keep the size they have today. The page's own rule is
         `.ui-datepicker td a, .ui-datepicker td span` (0,1,2) and its mobile
         override is the same selector at 2.5rem; scoping under the dialog
         attribute makes this (0,2,2), so it wins at both widths without
         `!important`. Height is left to the page. */
      dialog + ' .ui-datepicker td a,' + dialog + ' .ui-datepicker td span{width:100%}',
      /* ---- the status banner ----
         The modal's body is the containing block, so the banner lands directly
         under the "Book a Call" header bar and runs the full width of the
         panel rather than being inset by the authored step's own 2.5rem. It is
         the one element in this sheet that needs a positioned ancestor, and
         `.modal_content-layout` is it: exactly one of them sits in this dialog,
         it starts at the header's bottom edge, and it already holds the mount.

         Anchoring to `.modal_content` instead would put the band OVER the
         header, and anchoring to the mount would inset it by 32px on every
         side — neither is the full-width band under the header that Jerico's
         screenshot shows. */
      dialog + ' .modal_content-layout{position:relative}',
      /* Out of flow, so a message overlays the panel instead of adding a row
         under the buttons and growing the modal. Replaying his exact state
         proves the geometry: `position:absolute` with no offsets already
         lands at the top of the panel, because the static position of an
         absolutely-positioned grid child is the grid container's content
         origin. The offsets here only straighten what that leaves ragged —
         his band starts 32px in from the left and overhangs the right edge by
         the same amount, being 100% of a container it is not aligned to. */
      role + '"status"]{position:absolute;top:0;left:0;right:0;z-index:2;'
        + 'margin:0;padding:' + STATUS_BANNER_PADDING + ';font-size:' + STATUS_FONT_SIZE + ';'
        + 'background:' + STATUS_NEUTRAL_BACKGROUND + ';color:' + STATUS_NEUTRAL_COLOR + '}',
      // The failure, and only the failure, wears his red.
      role + '"status"][data-paid-calendar-status="error"]{background:' + STATUS_ERROR_BACKGROUND + ';color:' + STATUS_ERROR_COLOR + '}',
      /* The status line reserves space even with nothing to say, which as a
         banner means an empty red band across the calendar. Jerico set a
         blanket `display:none` inline; encoded as `:empty` instead, because the
         same element carries "No available times were found in the next 14
         days.", the sending state and every booking error — hiding it outright
         would silence all of them. Empty is exactly the case he was looking at.
         It has to outrank the base rule above, and `:empty` gives it the extra
         specificity to do that without `!important`. */
      role + '"status"]:empty{display:none}',
      /* The back control while a booking is in flight. Disabling the inner
         button is not enough on its own: the wrap carries `data-modal-close`,
         and the modal embed resolves it with `closest()` from whatever was
         clicked — so the 1px of wrap around the disabled button still closed
         the dialog with the POST open, losing the surface the confirmation was
         about to land on. The engine stamps this while it waits. */
      role + '"back"][data-paid-calendar-busy]{pointer-events:none}',
      role + '"timezone-control"]{display:grid;gap:0.375rem}',
      /* The caption above the control, at the size the static caption it
         replaced used to carry. Its colour stays the engine's muted grey.

         Keyed on the caption's own role rather than on `… "timezone-control"]
         span`, so the rule names the element it means. The descendant-of-a-tag
         version reached ANY span the control ever wraps — a future icon or a
         screen-reader hint would have inherited the caption's type. */
      role + '"timezone-caption"]{font-size:' + TIMEZONE_CAPTION_SIZE + ';color:' + ENGINE_MUTED_INK + '}',
      /* The closed face. `appearance` twice because Safari still wants the
         prefixed one; `font:inherit` first so the site's face and the sheet's
         own size are not fighting the UA stylesheet's. */
      role + '"timezone"]{'
        + 'appearance:none;-webkit-appearance:none;'
        + 'font:inherit;font-size:0.9375rem;font-weight:400;'
        + 'width:100%;min-height:' + TIMEZONE_SELECT_MIN_HEIGHT + ';cursor:pointer;'
        + 'color:' + SLOT_SELECTED_BACKGROUND + ';'
        + 'background-color:' + TIMEZONE_SELECT_BACKGROUND + ';'
        + 'background-image:' + TIMEZONE_SELECT_CHEVRON + ';'
        + 'background-repeat:no-repeat;'
        + 'background-position:right 0.75rem center;'
        + 'border:' + TIMEZONE_SELECT_BORDER + ';'
        + 'border-radius:' + TIMEZONE_SELECT_RADIUS + ';'
        + 'padding:0.625rem 2.25rem 0.625rem 0.75rem}',
      /* Focus-visible rather than focus, so a mouse click does not paint a
         ring the visitor did not ask for while a keyboard tab still does.

         A TRANSPARENT outline, not `outline:0`. In forced-colors mode the OS
         palette replaces the border colour and strips the box-shadow outright,
         so `outline:0` left a keyboard user with no focus indicator at all;
         a transparent outline is repainted as a visible one there while
         staying invisible everywhere else. Same trick the password-toggle
         embed uses. */
      role + '"timezone"]:focus-visible{'
        + 'outline:2px solid transparent;border-color:' + TIMEZONE_FOCUS_BORDER + ';'
        + 'box-shadow:' + TIMEZONE_FOCUS_RING + '}',
      /* The shell's own display, which the engine used to write inline. It is
         a grid at every width by default and the mobile block swaps it for a
         flex column; see the sticky footer rule there. */
      role + '"shell"]{display:grid}',
      /* The engine's `layout`, `calendar-panel` and `time-panel` wrappers, taken
         back out of the box tree. This sheet places the month, the timezone
         caption, the times and the footer itself — in the shell's grid areas on
         desktop and its flex column on a phone — and those rules only reach them
         while they are the shell's own children. `display:contents` restores
         that without changing the booking-surface DOM. The dashboard omits
         these wrappers so its month, timezone, times, and confirm controls are
         direct grid items. The engine writes no inline display on any of the
         three wrappers here, so this rule is unopposed. */
      role + '"layout"],' + role + '"calendar-panel"],' + role + '"time-panel"]{display:contents}',
      /* Jerico's inline min-height, moved to the sheet. See CALENDAR_MIN_HEIGHT
         — with the banner out of flow, the empty-availability panel has only a
         button left in it to set its height. */
      /* All four states, including the two pre-mount ones: the step wrapper's
         padding is zeroed further down, so scoped to `ready`/`empty` this left
         `loading`/`error` with no height source and the dialog opened as a
         ~72px strip. The rule below centres their one sentence in it. */
      dialog + ' [nylas-container][data-paid-calendar-state="ready"],'
        + dialog + ' [nylas-container][data-paid-calendar-state="empty"],'
        + dialog + ' [nylas-container][data-paid-calendar-state="loading"],'
        + dialog + ' [nylas-container][data-paid-calendar-state="error"]'
        + '{min-height:' + CALENDAR_MIN_HEIGHT + '}',
      /* These two states have no shell and no footer to carry the interior
         frame, so the mount pads itself. Their message is written with
         `textContent`, so it centres as one anonymous flex item — `text-align`
         is what keeps a wrapped message centred line by line. */
      dialog + ' [nylas-container][data-paid-calendar-state="loading"],'
        + dialog + ' [nylas-container][data-paid-calendar-state="error"]'
        + '{padding:' + CALENDAR_FRAME + ';display:flex;flex-direction:column;'
        + 'justify-content:center;align-items:center;text-align:center}',
      /* And the other half of that: something has to fill the height the
         min-height opens up. On the empty path the mount's only in-flow child
         is the footer, and left at the top it sits UNDER the banner. Pushed to
         the bottom it reads as the same band the calendar state ends with, and
         it cannot collide with the banner at any width or message length. */
      dialog + ' [nylas-container][data-paid-calendar-state="empty"]{display:flex;flex-direction:column;justify-content:flex-end}',
      dialog + ' .ui-datepicker thead th{text-align:center}',
      dialog + ' .ui-datepicker thead th:first-child{padding-left:' + CELL_INSET + '}',
      dialog + ' .ui-datepicker thead th:last-child{padding-right:' + CELL_INSET + '}',

      /* The authored step stops padding the calendar. `.call-details_layout` is
         the wrapper the mount sits in and the site pads it by
         `--_spacing---spacer--spacing-14` (32.3px measured at 1280, 15.4px at
         375). With the interior frame below doing that job on the elements
         themselves at every width, this was a second frame outside the first:
         the status banner could not run the panel's full width, and on a phone
         the two insets stacked.

         Specificity, not `!important` (which this sheet forbids): the site's
         two declarations are the flat `.call-details_layout` and a
         narrower-breakpoint `.call-form_layout,.call-details_layout`, both
         (0,1,0). Under the dialog attribute this is (0,2,0) and outranks both
         — verified against the computed style, not assumed. */
      /* `overflow:visible` is not cosmetic — it is what lets the stacked
         footer stick. The authored step is `overflow-y:auto`, which makes it a
         SCROLLPORT even though it never actually scrolls (measured: 1245 of
         content in a 1245 box). Sticky positions against the nearest
         scrollport, so the footer was sticking to a box that does not move and
         did nothing at all: measured at 400 on a busy day, the footer sat
         519px below the visible area at the top of the scroll and only
         appeared at the end, exactly as if it were static.

         Releasing it hands the job to `.modal_content-layout`, the modal's
         body and the only box here that really scrolls. Inert everywhere else:
         nothing overflows this wrapper at either width, on desktop because the
         times scroll inside their own cell.

         KEYED ON THE STEP THE CALENDAR MOUNTS INTO, never on the class. The
         dialog has FOUR `.call-details_layout` wrappers — the calendar step,
         the success step, the confirmed step and payment-methods — and a rule
         on the bare class stripped the authored padding from all of them,
         which is how the success step ended up flush against the modal's
         edges. The engine stamps the one ancestor it actually mounts into. */
      dialog + ' [data-paid-calendar-step]{padding:0;overflow:visible}',

      /* No row gap rule here any more. It used to be `row-gap:16px`, and by the
         time round 4 gave every stacked element its own frame padding the only
         width it still reached was mobile — desktop has overridden it to 0
         since the footer became a band. Jerico struck it out in the browser,
         and with the frame carrying the rhythm the elements do not touch:
         the month's bottom padding is what separates it from the times, and
         the times' bottom padding separates them from the buttons, one
         `1.25rem` each rather than a padding plus a gap.

         The shell writes no inline gap on this surface, so removing the rule
         leaves row-gap at its initial value. The dashboard uses a separate
         wide-grid sheet, so this booking-only rule cannot affect it. */

      // ---- below the site's mobile breakpoint ----
      '@media (max-width:767.98px){',
      /* The interior frame, mapped onto the single stacked column. Jerico
         specced these values as inline edits at 400px: the month framed on all
         four sides, and the times repeating the horizontal frame while opening
         their top edge, so their top spacing is the caption above rather than
         a doubled pair. The footer is framed on all four sides too, since it
         floats — its top edge is where the chips pass behind, not something
         the element above it can space.

         The desktop asymmetry does not transfer — there the month drops its
         right padding and the times their left, because the 2rem column gap
         between them is doing that job. Stacked, there is no column gap to
         hand it to.

         The footer's bottom padding here is what keeps the empty-availability
         state off the modal's bottom edge on a phone; an earlier round put
         that on the MOUNT, which now would double against this. The footer's
         own rule sits further down, with the sticky. */
      /* A FLEX column, and it really is emitted here — an earlier round wrote
         only `flex-direction` and left the base `display:grid` standing, so
         the comments and tests described a column the sheet never produced.

         The choice is deliberate rather than cosmetic. The footer below is
         sticky, and a grid item's containing block is its own grid area, which
         for a footer on the last row leaves it nothing to travel through. The
         spec is explicit about that; Chromium and WebKit are more forgiving
         and pin it anyway, which is why the grid version measured as working,
         but Gecko is unverified and the flex column is what the mechanism is
         actually supposed to rest on. A flex item's containing block is the
         whole shell — 1245px inside a 726px scrollport at 400 on a busy day.

         `order` pins the stacked sequence: month, timezone caption, chips,
         footer. The engine's own appends now read the same way — the caption
         sits above the times inside its panel — so reading order and visual
         order finally agree, and these declarations hold that arrangement
         steady rather than correcting it. */
      role + '"shell"]{display:flex;flex-direction:column}',
      role + '"month"]{order:1;padding:' + CALENDAR_FRAME + '}',
      /* The frame, which it would otherwise run full-bleed past while every
         neighbour is inset. Its top spacing is the month's bottom padding; the
         `1rem` is the gap down to the first chip, which has to come from this
         padding because the control has no margin of its own. */
      role + '"timezone-control"]{order:2;padding:0 ' + CALENDAR_FRAME + ' ' + TIMEZONE_GAP + '}',
      role + '"times"]{order:3;padding:0 ' + CALENDAR_FRAME + ' ' + CALENDAR_FRAME + '}',
      /* The floating footer. On a phone the whole panel scrolls — calendar,
         caption and chips together — inside `.modal_content-layout`, which is
         the modal's body and the only thing on the page that scrolls here
         (measured: 726 visible against 1245 of content on a busy day; the
         document itself and every box between are not scrollers). Pinned to
         the bottom of that scrollport, the buttons stay reachable without
         scrolling to the end.

         `sticky` rather than `fixed` on purpose: it keeps the footer IN FLOW,
         so its slot at the end of the content is still reserved and the last
         row of chips ends above the buttons instead of under them. That is the
         "space needed at the bottom" in Jerico's note, and it is structural
         rather than a guessed offset.

         The white fill is the only divider, and what makes the bar read as a
         surface rather than as floating text: chips scroll underneath and
         would otherwise show through the gap between the two buttons. */
      /* Placement and appearance both reach every footer, authored or not.
         See the footer class contract at the top of this file. */
      role + '"footer"]{order:4}',
      footerRow + '{position:sticky;bottom:0;background:#fff;padding:' + CALENDAR_FRAME + '}',
      // Stacked, full width, primary first. `order` rather than
      // `column-reverse` so the empty state — which has only the back
      // control — is unaffected either way.
      // `flex-direction` also overrides the authored class's `flex-flow:wrap`.
      // `display:flex` because the rest of this rule is flex-container-only and
      // only the fallback row carries an inline `display`.
      footerRow + '{display:flex;flex-direction:column;align-items:stretch;row-gap:'
        + FOOTER_STACK_GAP + '}',
      footerRow + ' [data-paid-calendar-element="confirm"]{order:-1}',
      '}',

      // ---- from the site's tablet breakpoint up ----
      '@media (min-width:768px){',
      role + '"shell"]{',
      // The fallback date list can be shorter than the timezone control.
      // Size the grid itself so its times row gets the mount's minimum space.
      'min-height:' + CALENDAR_MIN_HEIGHT + ';',
      // More air between the month and the times than between the stacked
      // rows on the right. Rem, so it tracks the site's responsive root font
      // size rather than pinning a pixel width.
      'column-gap:2rem;',
      // Zero, not small: the footer band's own padding does the separating now.
      'row-gap:0;',
      'grid-template-columns:minmax(0,1fr) minmax(0,1fr);',
      /* The footer spans BOTH columns on its own row at the bottom, so the
         buttons anchor to the bottom of the whole panel rather than to the
         bottom of the right-hand column. That is the arrangement Jerico was
         reaching for with a `position:absolute; bottom:0` footer in the
         browser — replayed verbatim, that version pulls the footer out of flow
         and it OVERLAPS the times list by 78px and the month by 110px, and on
         mobile it covers the slots so completely that a slot cannot be clicked
         at all. A spanning grid row gets the same anchoring with the footer
         still in flow. */
      /* Three rows, and the month spans the first two. The timezone note —
         the shared engine's caption naming the clock the times are shown in —
         sits at the TOP of the right column, directly above the first row of
         chips, which is where Jerico placed it. The status has no area of its
         own: it is a banner now, out of flow and anchored to the modal's body.

         The month spanning rows 1 and 2 is what keeps the modal the same
         height. Its own height still decides the whole column, and the note
         takes its share from INSIDE that, so the panel does not grow by the
         caption — the times area gives up the note's height instead. */
      'grid-template-areas:"month timezone" "month times" "footer footer";',
      /* Row 1 is the caption at its own height, row 2 is what the times get,
         row 3 the footer band. The month spans 1 and 2, so the two together
         still measure exactly the month. */
      'grid-template-rows:min-content minmax(0,1fr) min-content;',
      'align-content:start}',
      // The month keeps its natural height rather than stretching down its row.
      // It now carries the frame on its bottom edge as well: with the row gap
      // gone, this padding is what holds the calendar off the footer's rule.
      role + '"month"]{grid-area:month;align-self:start;padding:' + CALENDAR_FRAME + ' 0 ' + CALENDAR_FRAME + ' ' + CALENDAR_FRAME + '}',
      /* `height:0;min-height:100%` is the containment, and it is not
         decoration. A flexible grid track in an AUTO-height grid is sized to
         its items' max-content, so `minmax(0,1fr)` plus `min-height:0` alone
         still let a long slot list grow the modal — measured: the times row
         went to 397px against the month's 305px and the modal from 438px to
         601px. Giving the times a definite `height:0` removes it from the
         track's sizing entirely, so the month alone decides the row height,
         and `min-height:100%` then fills the area the month left. Do not
         "simplify" this to `min-height:0`.

         `align-content:start` keeps the slot chips at their natural height: the
         box has a definite height now and a grid's default `align-content` is
         `stretch`, which inflated four chips to 113px against 42.7px on a busy
         day.

         The frame padding skips the left edge, which belongs to the column
         gap, and it no longer pads the TOP: the timezone note above now owns
         that edge of the frame, and a top inset here as well would push the
         first chip a whole frame below the caption. The bottom edge stays
         padded like the month's so both columns end level above the footer's
         rule. Padding is INSIDE the scroll container, so the bottom inset
         scrolls with the content. */
      role + '"times"]{grid-area:times;height:0;min-height:100%;align-content:start;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:0 ' + CALENDAR_FRAME + ' ' + CALENDAR_FRAME + ' 0}',
      /* The timezone control's own area. The engine writes no inline styles on
         its wrapper on this surface — inline beats any rule here — so the box
         rule above and this padding are the whole of its layout; the caption
         and select inside it are styled by the sheet's booking-only closed-face
         rules above.

         It carries the frame's top and right edges, so it lines up with the
         times below it and with the month's top opposite. The bottom `1rem`
         is the gap down to the first chip: the control has no margin of its
         own, so the space has to come from its padding, and half a
         frame reads as a caption attached to the list rather than a row of its
         own.

         It sits OUTSIDE the scroll container — a sibling of the times, not a
         child — so it stays put while the chips scroll under it. That is the
         behaviour a caption for the whole list wants. */
      role + '"timezone-control"]{grid-area:timezone;padding:' + CALENDAR_FRAME + ' ' + CALENDAR_FRAME + ' ' + TIMEZONE_GAP + ' 0}',
      /* The page hides every inner scrollbar globally
         (`*:not(html):not(body)::-webkit-scrollbar{display:none}`), which would
         leave this list scrollable with no affordance that there is more below.
         Re-enabled here at the same 3px the page already uses for the Nylas
         scheduler's own timeslot list. */
      role + '"times"]::-webkit-scrollbar{width:' + SCROLLBAR_WIDTH + ';display:block;background:transparent}',
      role + '"times"]::-webkit-scrollbar-thumb{background-color:var(--colors--black-olive-40);border-radius:' + SCROLLBAR_WIDTH + '}',
      role + '"times"]::-webkit-scrollbar-track{background-color:var(--colors--silver)}',
      /* The footer as its own band: the full width, its own padding inside it,
         and the buttons pushed to the right at their natural width.

         Right-aligned rather than sharing the row: that is what Jerico's
         screenshot shows, it is what his note "the button group flex" asks
         for, and it is how the modal's own authored `.call-sched_button-group`
         lays buttons out (`justify-content:flex-end`), so the calendar step now
         matches the steps either side of it. The buttons keep the component's
         own padding, which is what makes "natural width" a real size rather
         than a shrink-to-label.

         `align-items:center` rather than `stretch`, because with no flex-grow
         the two buttons are sized by their own content and a stretch would only
         matter if their heights differed. */
      // Placement and the band's own look, both for every footer. See the
      // note on the mobile rules above.
      role + '"footer"]{grid-area:footer}',
      // `display:flex` for the same reason as the mobile rule above.
      footerRow + '{display:flex;padding:' + CALENDAR_FRAME + ';justify-content:flex-end;align-items:center}',
      '}',
    ].join('')
    const host = document.head || document.documentElement
    if (host && typeof host.appendChild === 'function') host.appendChild(style)
  }

  function authoredClassSurfaces(container) {
    const surfaces = [container]
    const root = bookingSurfaceFor(container)
    if (root && root !== container) surfaces.push(root)
    return surfaces
  }

  /** The authored class names for one control, or [] when none are authored. */
  function authoredClassList(container, attribute) {
    const surfaces = authoredClassSurfaces(container)
    for (let index = 0; index < surfaces.length; index += 1) {
      const surface = surfaces[index]
      if (!surface || typeof surface.getAttribute !== 'function') continue
      const authored = String(surface.getAttribute(attribute) || '').trim()
      if (authored) return authored.split(/\s+/)
    }
    return []
  }

  /**
   * Applies authored classes and reports whether any were applied, so the
   * caller can skip its inline fallback. An authored control must carry NO
   * inline styles: a hardcoded declaration here would outrank the Designer's
   * own stylesheet and quietly win the parts of the look it names.
   */
  function applyAuthoredClasses(node, classes) {
    if (!classes.length) return false
    node.setAttribute('class', classes.join(' '))
    return true
  }

  /* ---- the site's button component ----
     Copied structurally from the published page, where every button is this
     shape. The look is not ours to write: the theme fill, text colour and
     border come from the global `[data-button-theme][data-button-style]` rules,
     and the padding, uppercase, size and weight come from
     `.button_main-element`. Reproducing the markup is therefore the whole job —
     an inline style here would be the old hardcoded look wearing a new class
     name, and a missing wrapper is a button with the wrong typography.

     Two structural details are load-bearing:

     - The real interactive element is the `.clickable_btn` overlaid INSIDE the
       wrap, not the wrap itself. `.button_main-element` is `pointer-events:
       none`, so the label never receives the click. Handlers and `disabled`
       belong on the inner button; markers and modal attributes belong on the
       wrap, which is what `closest()` finds from the click target.
     - No size variant class is applied. The Designer's default size is the
       absence of a `w-variant-*` / `.small` / `.large-*` class on
       `.button_main-element`, so adding nothing IS asking for the default. */
  function buildSiteButton(document, label, style) {
    const wrap = document.createElement('div')
    wrap.setAttribute('data-button-theme', 'black')
    wrap.setAttribute('data-button-style', style)
    wrap.setAttribute('class', 'button_main-wrap')

    const clickableWrap = document.createElement('div')
    clickableWrap.setAttribute('class', 'clickable_wrap')
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('class', 'clickable_btn')
    button.setAttribute('aria-label', String(label))
    clickableWrap.appendChild(button)

    const element = document.createElement('div')
    element.setAttribute('class', 'button_main-element')
    const text = document.createElement('div')
    text.setAttribute('class', 'button_main-text')
    text.textContent = String(label)
    const line = document.createElement('div')
    line.setAttribute('class', 'button_main-line')
    element.appendChild(text)
    element.appendChild(line)

    wrap.appendChild(clickableWrap)
    wrap.appendChild(element)
    return { wrap, button, text }
  }

  /**
   * The theme half of a component button's enabled/disabled state.
   *
   * `disabled` on the inner button stops the click; the theme swap is what the
   * visitor sees, and it is how every authored disabled button on the site is
   * expressed. Doing only one of the two leaves a dead-looking live button or a
   * live-looking dead one.
   */
  function setSiteButtonDisabled(control, disabled) {
    if (!control) return
    control.button.disabled = Boolean(disabled)
    control.wrap.setAttribute('data-button-theme', disabled ? 'disabled' : 'black')
  }

  /**
   * The back control: the site's secondary button, carrying the markers and
   * modal attributes on its WRAP.
   *
   * The wrap is the marked node because that is what the modal embed resolves —
   * it reads `event.target.closest('[data-modal-close]')` and
   * `closest("[data-modal-trigger='…']")`, both of which walk up from the inner
   * `.clickable_btn` the visitor actually presses. It is also the node the
   * profile script's guard stylesheet hides and writes `aria-hidden` on, so the
   * whole component disappears together rather than leaving an empty wrapper.
   *
   * The label is plain "Back". The arrow was a hand-drawn affordance from when
   * this was an unstyled text button; the component carries its own affordance.
   */
  function buildBackControl(document, settings) {
    const control = buildSiteButton(
      document,
      (settings && settings.backText) || 'Back',
      'secondary',
    )
    control.wrap.setAttribute('data-booking-back', '')
    control.wrap.setAttribute('data-modal-close', '')
    control.wrap.setAttribute('data-modal-trigger', 'popup-booking-main')
    control.wrap.setAttribute('data-paid-calendar-element', 'back')
    return control
  }

  /**
   * Human label for the calendar's timezone, e.g. "Asia/Manila (GMT+8)". The
   * calendar starts in the visitor's detected zone; the picker and details
   * summary use this label to identify the clock used for the displayed times.
   * The reference timestamp keeps the offset DST-correct for the shown dates.
   */
  function timezoneLabel(timezone, referenceMsInput) {
    const zone = String(timezone || '').trim()
    if (!zone) return ''
    const referenceMs = Number.isFinite(Number(referenceMsInput))
      ? Number(referenceMsInput)
      : Date.now()
    let offset = ''
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        timeZoneName: 'short',
      }).formatToParts(new Date(referenceMs))
      const name = parts.find(function (part) {
        return part.type === 'timeZoneName'
      })
      offset = String((name && name.value) || '').trim()
    } catch (_error) {
      offset = ''
    }
    return offset && offset !== zone ? zone + ' (' + offset + ')' : zone
  }

  function calendarDateKey(timestamp, timezone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: timezone,
    }).formatToParts(new Date(timestamp))
    const values = {}
    parts.forEach(function (part) { values[part.type] = part.value })
    return [values.year, values.month, values.day].join('-')
  }

  function localDateFromKey(key) {
    const parts = String(key || '').split('-').map(Number)
    return new Date(parts[0], parts[1] - 1, parts[2])
  }

  function localDateKey(date) {
    return [
      String(date.getFullYear()),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('-')
  }

  function supportedTimezones(initialTimezone, preferredTimezones) {
    let values = []
    if (Array.isArray(preferredTimezones)) {
      values = preferredTimezones
    } else if (typeof Intl.supportedValuesOf === 'function') {
      try {
        values = Intl.supportedValuesOf('timeZone')
      } catch (_) {}
    }
    if (!values.length) {
      values = [
        'UTC',
        'Pacific/Honolulu',
        'America/Anchorage',
        'America/Los_Angeles',
        'America/Denver',
        'America/Chicago',
        'America/New_York',
        'America/Sao_Paulo',
        'Europe/London',
        'Europe/Paris',
        'Europe/Berlin',
        'Africa/Johannesburg',
        'Asia/Dubai',
        'Asia/Kolkata',
        'Asia/Bangkok',
        'Asia/Manila',
        'Asia/Singapore',
        'Asia/Hong_Kong',
        'Asia/Tokyo',
        'Australia/Perth',
        'Australia/Sydney',
        'Pacific/Auckland',
      ]
    }
    const unique = Array.from(new Set(values.map(function (value) {
      return String(value || '').trim()
    }).filter(Boolean)))
    if (initialTimezone && !unique.includes(initialTimezone)) unique.unshift(initialTimezone)
    if (!unique.includes('UTC')) unique.unshift('UTC')
    return unique
  }

  function createTimezoneControl(settings, initialTimezone, timestamp, onBookingSurface) {
    const wrapper = global.document.createElement('label')
    if (!onBookingSurface) {
      applyStyles(wrapper, {
        display: 'grid',
        gap: '6px',
        justifySelf: 'start',
        width: 'min(100%, 320px)',
      })
    }
    wrapper.setAttribute('data-paid-calendar-element', 'timezone-control')

    /* The caption and the control itself follow the wrapper's lead: on the
       booking surface the injected sheet owns their look, because an inline
       declaration outranks every rule in it and the OS-default select Jerico
       objected to is exactly what those inline pixels produce. Every other
       surface keeps them untouched. The dashboard's small layout sheet places
       the wrapper but does not take over the control's appearance. */
    const label = global.document.createElement('span')
    if (!onBookingSurface) {
      applyStyles(label, { color: ENGINE_MUTED_INK, fontSize: '13px' })
    }
    label.setAttribute('data-paid-calendar-element', 'timezone-caption')
    label.textContent = 'Timezone'

    const select = global.document.createElement('select')
    if (!onBookingSurface) {
      applyStyles(select, {
        width: '100%',
        minHeight: '42px',
        padding: '8px 36px 8px 12px',
        border: '1px solid #d7d9d2',
        borderRadius: '6px',
        background: '#ffffff',
        color: '#1f211d',
        fontSize: '14px',
        cursor: 'pointer',
      })
    }
    select.setAttribute('data-paid-calendar-element', 'timezone')
    select.setAttribute('aria-label', 'Timezone')
    supportedTimezones(initialTimezone, settings.timezones).forEach(function (timezone) {
      const option = global.document.createElement('option')
      option.value = timezone
      option.textContent = timezoneLabel(timezone, timestamp)
      select.appendChild(option)
    })
    select.value = initialTimezone
    wrapper.appendChild(label)
    wrapper.appendChild(select)
    return { wrapper, select }
  }

  function createBookingDetails(settings) {
    const document = global.document
    function element(tag, role, styles) {
      const node = document.createElement(tag)
      node.setAttribute('data-paid-calendar-element', role)
      if (styles) applyStyles(node, styles)
      return node
    }
    const root = element('div', 'details', {
      display: 'none', gridColumn: '1 / -1', padding: CALENDAR_FRAME,
      gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 20rem), 1fr))',
      gap: '2rem', minWidth: '0',
    })
    root.setAttribute('role', 'group')
    root.setAttribute('aria-label', 'Booking details')
    const summary = element('div', 'selected-event', {
      display: 'flex', flexDirection: 'column', justifyContent: 'center',
      alignItems: 'center', textAlign: 'center', background: '#f3f4ef',
      borderRadius: '0.25rem', padding: '2rem', minHeight: '12rem', gap: '0.75rem',
    })
    const date = element('p', 'selected-date', { margin: '0', fontSize: '1.25rem', fontWeight: '600' })
    const time = element('p', 'selected-time', { margin: '0' })
    const zone = element('p', 'selected-timezone', { margin: '0', overflowWrap: 'anywhere' })
    summary.appendChild(date)
    summary.appendChild(time)
    summary.appendChild(zone)
    root.appendChild(summary)
    const fields = element('div', 'details-fields', { display: 'grid', gap: '1.25rem', minWidth: '0' })
    root.appendChild(fields)
    function field(labelText, role, tag, parent) {
      const label = document.createElement('label')
      applyStyles(label, { display: 'grid', gap: '0.5rem', margin: '0', fontWeight: '400' })
      const caption = document.createElement('span')
      caption.textContent = labelText
      const input = element(tag || 'input', role, {
        boxSizing: 'border-box', width: '100%', minWidth: '0', padding: '0.75rem',
        border: '1px solid #dededb', borderRadius: '0.25rem', background: '#fff',
        color: '#1f211d', font: 'inherit',
      })
      label.appendChild(caption)
      label.appendChild(input)
      ;(parent || fields).appendChild(label)
      return input
    }
    const name = field('Name', 'participant-name')
    name.value = String(settings.name || '')
    name.readOnly = true
    const email = field('Email', 'participant-email')
    email.value = String(settings.email || '')
    email.readOnly = true
    email.type = 'email'
    const guestInputs = []
    const guestControls = []
    let guestAddControl = null
    if (settings.generateGuests) {
      const guestGroup = element('div', 'guests', { display: 'grid', gap: '0.75rem' })
      fields.appendChild(guestGroup)
      const addControl = buildSiteButton(document, 'Add another guest +', 'secondary')
      guestAddControl = addControl
      const add = addControl.button
      add.setAttribute('data-paid-calendar-element', 'guest-add')
      function updateGuests() {
        setSiteButtonDisabled(addControl, guestInputs.every(function (input) { return !input.disabled }))
      }
      for (let index = 0; index < MAX_GUEST_EMAILS; index += 1) {
        const row = element('div', 'guest-row', { display: index ? 'none' : 'flex', position: 'relative' })
        const input = field(index ? 'Guest email ' + (index + 1) : 'Guest email (optional)', 'guest-email', 'input', row)
        input.type = 'email'
        input.disabled = index !== 0
        input.parentElement.style.flex = '1'
        input.style.paddingRight = '3rem'
        input.style.lineHeight = '1.5'
        const remove = element('button', 'guest-remove', {
          position: 'absolute', right: '7px', bottom: 'calc((1.5em + 1.5rem + 2px - 36px) / 2)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: '36px', height: '36px', padding: '12px',
          color: STATUS_ERROR_BACKGROUND, background: 'rgba(221, 85, 85, 0.1)', font: 'inherit',
          border: '0', borderRadius: '2px', cursor: 'pointer',
        })
        remove.type = 'button'
        const removeIcon = element('span', 'guest-remove-icon', { width: '12px', height: '12px', flexShrink: '0' })
        removeIcon.setAttribute('aria-hidden', 'true')
        removeIcon.innerHTML = '<svg preserveAspectRatio="none" overflow="visible" style="display: block;" width="12.1641" height="12" viewBox="0 0 12.1641 12" fill="none" xmlns="http://www.w3.org/2000/svg"><g><path d="M1.49172 12L0.164062 10.6723L4.83641 6L0.164062 1.32766L1.49172 0L6.16406 4.67234L10.8364 0L12.1641 1.32766L7.49172 6L12.1641 10.6723L10.8364 12L6.16406 7.32765L1.49172 12Z" fill="#DD5555"/></g></svg>'
        remove.appendChild(removeIcon)
        remove.setAttribute('aria-label', 'Remove guest ' + (index + 1))
        remove.addEventListener('click', function () {
          input.value = ''
          input.disabled = index !== 0
          row.style.display = index ? 'none' : 'flex'
          updateGuests()
        })
        row.appendChild(remove)
        guestGroup.appendChild(row)
        guestInputs.push(input)
        guestControls.push(remove)
      }
      add.addEventListener('click', function () {
        const input = guestInputs.find(function (candidate) { return candidate.disabled })
        if (!input) return
        input.disabled = false
        input.parentElement.parentElement.style.display = 'flex'
        updateGuests()
        if (typeof input.focus === 'function') input.focus()
      })
      guestGroup.appendChild(addControl.wrap)
      guestControls.push(add)
    }
    const context = settings.generateContext ? field('Call Context (optional)', 'context', 'textarea') : null
    if (context) {
      context.rows = 4
      context.style.resize = 'vertical'
    }
    const error = element('p', 'details-error', { display: 'none', margin: '0', color: '#b42318' })
    error.setAttribute('role', 'alert')
    fields.appendChild(error)
    fields.addEventListener('input', function () {
      error.textContent = ''
      error.style.display = 'none'
    })
    return {
      root,
      show: function (slot, timezone) {
        date.textContent = new Intl.DateTimeFormat('en-US', {
          weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: timezone,
        }).format(new Date(slot.start))
        const formatter = new Intl.DateTimeFormat('en-US', {
          hour: 'numeric', minute: '2-digit', hour12: true, timeZone: timezone,
        })
        time.textContent = formatter.format(new Date(slot.start)) + ' – ' + formatter.format(new Date(slot.end))
        zone.textContent = timezoneLabel(timezone, slot.start)
        root.style.display = 'grid'
        if (typeof name.focus === 'function') name.focus()
      },
      read: function () {
        error.textContent = ''
        error.style.display = 'none'
        const result = {}
        if (settings.generateGuests) {
          try {
            result.guest_emails = normalizeGuestEmails(guestInputs.map(function (input) {
              if (!input.disabled && input.value && typeof input.checkValidity === 'function' && !input.checkValidity()) {
                throw new Error('Enter a valid guest email address')
              }
              return input.disabled ? '' : input.value
            }), [settings.email, settings.starterEmail])
          } catch (failure) {
            error.textContent = failure.message
            error.style.display = 'block'
            const invalid = guestInputs.find(function (input) {
              return !input.disabled && input.value && !isValidGuestEmail(String(input.value).trim())
            })
            if (invalid && typeof invalid.focus === 'function') invalid.focus()
            throw failure
          }
        }
        if (context) result.context = String(context.value || '').trim()
        return result
      },
      setBusy: function (busy) {
        guestInputs.forEach(function (input) { input.readOnly = busy })
        guestControls.forEach(function (control) { control.disabled = busy })
        if (guestAddControl) setSiteButtonDisabled(guestAddControl, busy || guestInputs.every(function (input) { return !input.disabled }))
        if (context) context.readOnly = busy
      },
      reset: function () {
        guestInputs.forEach(function (input, index) {
          input.value = ''
          input.disabled = index !== 0
          input.parentElement.parentElement.style.display = index ? 'none' : 'flex'
        })
        if (context) context.value = ''
        error.textContent = ''
        error.style.display = 'none'
      },
    }
  }

  async function mountPaidCalendar(options) {
    const settings = options || {}
    const container = settings.container
    const config = settings.config
    const onConfirm = settings.onConfirm
    const onSelectionChange = typeof settings.onSelectionChange === 'function'
      ? settings.onSelectionChange
      : function () {}
    const isCurrent = typeof settings.isCurrent === 'function'
      ? settings.isCurrent
      : function () { return true }
    if (!container || !global.document || typeof onConfirm !== 'function') {
      throw new Error('The authored paid-call calendar is unavailable')
    }
    let timezone = String(
      settings.initialTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    ).trim() || 'UTC'
    const bookingError = String(settings.bookingError || '').trim()
    /* A caller may supply its own candidate slots (F08 pending offers are not
       limited to posted availability). They pass the same shape filter as
       server slots; the caller's server stays the authority for free/busy. */
    const slots = bookingError
      ? []
      : Array.isArray(settings.slots)
        ? settings.slots.map(function (slot) {
          return { start: Number(slot && slot.start), end: Number(slot && slot.end) }
        }).filter(function (slot) {
          return Number.isFinite(slot.start) && Number.isFinite(slot.end) && slot.end > slot.start
        }).sort(function (a, b) { return a.start - b.start })
        : await getPaidAvailability(config)
    if (!isCurrent()) return { slots: [], stale: true }
    container.textContent = ''
    container.setAttribute('data-paid-calendar-state', bookingError ? 'error' : slots.length ? 'ready' : 'empty')

    /* Whether this mount is the profile's booking dialog. Everything the
       booking surface adds — the injected stylesheet, the component buttons,
       the back control and the status banner — hangs off this, and the
       dashboard's reschedule calendar takes none of it. */
    const bookingSurface = bookingSurfaceFor(container)
    const onBookingSurface = Boolean(bookingSurface)
    if (!onBookingSurface) ensureDashboardCalendarLayout(global.document)
    if (onBookingSurface) {
      ensureBookingCalendarLayout(global.document)
      // The authored step aligns children to the start and the mount has auto
      // margins. Give the details grid the panel width instead of letting its
      // fields shrink the entire calendar container to their minimum width.
      if (settings.bookingDetails) applyStyles(container, { width: '100%', minWidth: '0', boxSizing: 'border-box' })
      /* The authored step this calendar lives in, marked so the sheet can
         reset ITS padding without touching the dialog's other steps. There are
         four `.call-details_layout` wrappers in the booking dialog — calendar,
         success, confirmed and payment-methods — and keying on the class alone
         stripped the authored padding from all of them. */
      const step = typeof container.closest === 'function'
        ? container.closest('.call-details_layout')
        : null
      if (step && typeof step.setAttribute === 'function') {
        step.setAttribute('data-paid-calendar-step', '')
      }
    }

    const status = global.document.createElement('p')
    status.setAttribute('data-paid-calendar-element', 'status')
    /* Off the booking surface there is no injected sheet, so the status keeps
       the plain grey line it has always been and these inline declarations are
       the only thing giving it one. ON the booking surface the sheet paints it
       as a banner, and an inline declaration written here would outrank every
       rule in that sheet — including the colour that tells a failed booking
       apart from a progress notice. */
    if (!onBookingSurface) {
      applyStyles(status, { color: ENGINE_MUTED_INK, fontSize: '13px', margin: '0' })
    }

    /**
     * The one place the status line is written, so the sheet always has a tone
     * to colour it by. Availability and in-flight notices use a different tone
     * from booking failures and rejected-form errors.
     *
     * The tone is a booking-surface concern (it is what the injected sheet
     * keys on), so it is not written on the dashboard's reschedule calendar:
     * that surface's layout-only sheet has no tone rules to read it.
     */
    function setStatus(text, tone) {
      status.textContent = text || ''
      if (!onBookingSurface) return
      if (text && tone) status.setAttribute('data-paid-calendar-status', tone)
      else status.removeAttribute('data-paid-calendar-status')
      if (text) revealStatus()
    }

    /**
     * Bring the banner into view.
     *
     * The banner is absolutely positioned against the modal's body, which is
     * also what scrolls on a phone — so it is painted at the TOP of the
     * scrollable content, not at the top of what the visitor can see. Measured
     * from the bottom of a busy day's scroll: a failure message rendered 487px
     * above the viewport and nothing at all changed on screen. A message the
     * visitor cannot see is not a message.
     *
     * Scrolling the scrollport back to the top is the smallest fix that keeps
     * the overlay design intact at both widths. It only ever runs when there
     * is something to say, so it cannot fight a visitor who is browsing slots.
     *
     * The search for that scrollport stops at the booking dialog. Nothing
     * between the banner and the dialog is guaranteed to overflow — on desktop
     * the times list scrolls inside its own grid cell precisely so the panel
     * never grows, and then no box in the dialog scrolls at all — so an
     * unbounded walk would climb past it and find the document, which does
     * scroll on a hire profile page. Yanking the page behind an open modal to
     * the top is not bringing a banner into view; when the dialog holds no
     * scrollport, the banner is already on screen and nothing should move.
     */
    function revealStatus() {
      let node = status.parentElement
      while (node) {
        const scrollable = Number(node.scrollHeight) > Number(node.clientHeight) + 1
        if (scrollable && typeof node.scrollTop === 'number') {
          node.scrollTop = 0
          return
        }
        if (node === bookingSurface) return
        node = node.parentElement
      }
    }
    const timezoneControl = createTimezoneControl(
      settings,
      timezone,
      slots.length ? slots[0].start : Date.now(),
      onBookingSurface,
    )

    /* The back control is a hand-off, not a behaviour of its own: the two modal
       attributes close this dialog and open the Free/Paid chooser, exactly as
       an authored control would, and `data-booking-back` is the marker the
       profile script keys its entry-aware visibility on. Nothing here decides
       when it is on screen — the guard stylesheet owns display and the profile
       script owns the accessible state, so this must not write either.

       It is built only on the booking surface. This engine also mounts the
       dashboard's reschedule calendar, where there is no Free/Paid chooser to
       go back to and no guard stylesheet to hide the control: a back rendered
       there would be an always-visible button that closes the reschedule
       dialog and lands the visitor nowhere. */
    const backControl = onBookingSurface
      ? buildBackControl(global.document, settings)
      : null
    const back = backControl ? backControl.wrap : null

    /* No back control means no row to put it in, and the confirm button goes
       straight into the grid shell. That preserves the dashboard reschedule
       calendar's full-width confirm control: it cannot author classes and has
       no back, while a footer would turn its confirm from a full-width grid
       item into a shrink-to-fit flex child. */
    let footer = null
    let footerIsAuthored = false
    if (back) {
      footer = global.document.createElement('div')
      footer.setAttribute('data-paid-calendar-element', 'footer')
      footerIsAuthored = applyAuthoredClasses(
        footer,
        authoredClassList(container, FOOTER_CLASS_ATTRIBUTE),
      )
      // The column gap for every row. Inline, so it outranks an authored
      // class's; the fallback row's own `gap` below supersedes it there.
      footer.style.columnGap = '0.5rem'
      // Still stamped for both flavours, but the sheet's appearance rules key
      // on the bare attribute and reach either row.
      footer.setAttribute(
        'data-paid-calendar-footer',
        footerIsAuthored ? 'authored' : 'fallback',
      )
      if (!footerIsAuthored) {
        // `data-booking-footer-class` is optional, so this fallback row is the
        // likely production shape and it has to look finished on its own.
        //
        // Flex rather than fixed columns is what survives the back control
        // being hidden on a direct entry: `display:none` takes it out of the
        // layout entirely and the confirm fills the row, instead of being
        // stranded in a second column beside an empty first.
        /* Only what does not vary by breakpoint. Alignment and the buttons'
           own sizing are breakpoint-dependent — a right-aligned row of
           natural-width buttons on desktop, a full-width stack on mobile — and
           an inline declaration outranks any stylesheet rule, so writing them
           here would pin them at both sizes. The sheet owns them. */
        applyStyles(footer, {
          display: 'flex',
          gap: '0.5rem',
          width: '100%',
        })
      }
      footer.appendChild(back)
    }

    if (!slots.length) {
      container.appendChild(status)
      if (bookingError) status.setAttribute('role', 'alert')
      setStatus(bookingError || 'No available times were found in the next 14 days.', bookingError ? 'error' : 'empty')
      // An empty calendar is exactly when a visitor most wants the other kind
      // of call, so the way back out has to survive the early return.
      if (footer) container.appendChild(footer)
      return { slots: [], timezone }
    }

    let groups = {}
    let dateKeys = []
    let selectedDate = ''
    let selectedSlot = null
    let confirmationPending = false
    /* Caller-supplied candidates (F08 pending offers) keep their caller's
       rules. Server availability is rechecked against the notice window each
       time the times are drawn and again on confirm. */
    const recheckNotice = !Array.isArray(settings.slots)
    // Set while an uncertain request waits for its same-key retry. That retry
    // must reach the server even after the slot ages out: the server decides.
    let awaitingSameRetry = false
    function slotStillOffered(slot) {
      return !recheckNotice || slotStillMeetsCalendarNotice(slot, config)
    }
    // Stale times stay in place, deselected and disabled, so the list does not
    // jump under the visitor's pointer. The next redraw leaves them out.
    const staleTimeButtons = new WeakSet()
    function disableStaleTimes() {
      Array.from(times.querySelectorAll('[data-paid-calendar-slot]')).forEach(function (button) {
        if (slotStillOffered({ start: Number(button.getAttribute('data-paid-calendar-slot')) })) return
        button.disabled = true
        staleTimeButtons.add(button)
      })
    }

    function groupSlots() {
      groups = {}
      dateKeys = []
      slots.forEach(function (slot) {
        const key = calendarDateKey(slot.start, timezone)
        if (!groups[key]) {
          groups[key] = []
          dateKeys.push(key)
        }
        groups[key].push(slot)
      })
      selectedDate = dateKeys[0]
    }

    groupSlots()

    /* The booking surface hands its gaps to the injected sheet; the dashboard
       keeps writing them inline exactly as it always did.

       This split is not tidiness. An inline declaration outranks a stylesheet
       rule whatever its specificity, so an inline `gap` shorthand would pin
       `column-gap` too and the sheet could not widen the space between the
       month and the times without `!important` — which nothing else here
       needs. Withholding the shorthand on this one surface is what keeps the
       sheet authoritative and the no-`!important` rule intact. The sheet does
       not restate the 16px row gap: on this surface there is no row gap at
       all, and the frame padding each stacked element carries is the whole
       vertical rhythm. */
    /* On the booking surface the sheet owns `display` as well as both gaps.
       An inline declaration outranks every rule in it, and the two breakpoints
       need DIFFERENT formatting contexts: a grid on desktop, a flex column on
       a phone so the footer can stick. See the sticky footer rule for why a
       grid cannot do it — a grid item's containing block is its own grid area,
       which for a footer on its own row leaves sticky nowhere to travel.
       Off that surface the inline shorthand stays exactly where it was. */
    const shell = applyStyles(global.document.createElement('div'), onBookingSurface
      ? { width: '100%' }
      : { display: 'grid', gap: '16px', width: '100%' })
    shell.setAttribute('data-paid-calendar-element', 'shell')
    /* The shared engine's three responsive wrappers. Off the booking surface
       they carry the inline grid that gives the dashboard its columns — the
       month with the timezone caption under it on the left, the times on the
       right — exactly as they shipped. ON it they are left unstyled and the
       sheet collapses them with `display:contents` — see that rule for why.
       Writing the inline grid here instead would nest this file's whole
       arrangement inside a second grid whose declarations no rule in the sheet
       can outrank without `!important`, which the containment test forbids. */
    const layout = applyStyles(global.document.createElement('div'), onBookingSurface
      ? {}
      : {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))',
        alignItems: 'start',
        gap: '16px',
        width: '100%',
      })
    layout.setAttribute('data-paid-calendar-element', 'layout')
    const calendarPanel = applyStyles(global.document.createElement('div'), onBookingSurface
      ? {}
      : {
        display: 'grid',
        alignContent: 'start',
        gap: '16px',
        minWidth: '0',
      })
    calendarPanel.setAttribute('data-paid-calendar-element', 'calendar-panel')
    const calendarHost = global.document.createElement('div')
    calendarHost.setAttribute('data-paid-calendar-element', onBookingSurface ? 'month-dates' : 'month')
    const timePanel = applyStyles(global.document.createElement('div'), onBookingSurface
      ? {}
      : {
        display: 'grid',
        alignContent: 'start',
        gap: '16px',
        minWidth: '0',
      })
    timePanel.setAttribute('data-paid-calendar-element', 'time-panel')
    const times = applyStyles(global.document.createElement('div'), {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(104px, 1fr))',
      gap: '8px',
    })
    times.setAttribute('data-paid-calendar-element', 'times')
    const details = settings.bookingDetails ? createBookingDetails(settings.bookingDetails) : null
    let showingDetails = false
    const confirmLabel = details ? 'Continue' : String(settings.confirmText || 'Request paid call')
    const slotRestingBackground = onBookingSurface
      ? BOOKING_SLOT_RESTING_BACKGROUND
      : '#f3f4ef'
    /* On the booking surface the confirm is the site's primary button. Off it,
       the dashboard's reschedule calendar keeps the plain element and the
       authored-class contract it shipped with, unchanged. */
    const confirmControl = onBookingSurface
      ? buildSiteButton(global.document, confirmLabel, 'primary')
      : null
    let confirm
    let confirmButton
    if (confirmControl) {
      confirm = confirmControl.wrap
      confirmButton = confirmControl.button
    } else {
      confirm = global.document.createElement('button')
      confirm.type = 'button'
      confirm.textContent = confirmLabel
      confirmButton = confirm
      if (!applyAuthoredClasses(confirm, authoredClassList(container, CONFIRM_CLASS_ATTRIBUTE))) {
        applyStyles(confirm, {
          padding: '12px 16px',
          border: '1px solid #1f211d',
          borderRadius: '6px',
          background: '#1f211d',
          color: '#ffffff',
          cursor: 'pointer',
        })
      }
    }
    confirm.setAttribute('data-paid-calendar-element', 'confirm')

    /**
     * The confirm's enabled state, in the one place that owns both halves of
     * it. On the component the visitor reads the theme, not the `disabled`
     * property; off the booking surface there is no theme to swap and this is
     * exactly the `confirm.disabled = …` line it replaced.
     */
    function setConfirmDisabled(disabled) {
      if (confirmControl) setSiteButtonDisabled(confirmControl, disabled)
      else confirmButton.disabled = Boolean(disabled)
    }
    setConfirmDisabled(true)

    if (footer && !details) {
      footer.appendChild(confirm)
    }

    const detailsBack = details ? buildSiteButton(global.document, 'Back', 'secondary') : null
    if (detailsBack) {
      detailsBack.wrap.setAttribute('data-paid-calendar-element', 'details-back')
      detailsBack.wrap.style.display = 'none'
      if (footer) {
        footer.appendChild(detailsBack.wrap)
        footer.appendChild(confirm)
      }
      else shell.appendChild(detailsBack.wrap)
      detailsBack.button.addEventListener('click', function () {
        if (!isCurrent() || confirmationPending) return
        setDetailsVisible(false)
        if (typeof confirmButton.focus === 'function') confirmButton.focus()
      })
      details.root.addEventListener('keydown', function (event) {
        if (event.key !== 'Enter' || String(event.target && event.target.tagName).toLowerCase() !== 'input') return
        event.preventDefault()
        event.stopPropagation()
        confirmButton.click()
      })
    }
    const backDisplay = back ? back.style.display : ''
    function setDetailsVisible(visible) {
      if (!details) return
      showingDetails = visible
      if (visible) details.show(selectedSlot, timezone)
      else details.root.style.display = 'none'
      if (onBookingSurface) {
        layout.style.display = visible ? 'none' : ''
        shell.style.gridTemplateAreas = visible ? '"details" "footer"' : ''
        shell.style.gridTemplateColumns = visible ? 'minmax(0, 1fr)' : ''
        shell.style.gridTemplateRows = visible ? 'auto auto' : ''
        details.root.style.gridArea = visible ? 'details' : ''
      } else {
        calendarHost.style.display = visible ? 'none' : 'grid'
        timezoneControl.wrapper.style.display = visible ? 'none' : ''
        times.style.display = visible ? 'none' : 'grid'
      }
      if (back) back.style.display = visible ? 'none' : backDisplay
      detailsBack.wrap.style.display = visible ? '' : 'none'
      const label = visible ? 'Request Call' : 'Continue'
      if (confirmControl) {
        confirmControl.text.textContent = label
        confirmButton.setAttribute('aria-label', label)
      } else confirmButton.textContent = label
      setStatus('')
      if (typeof settings.onDetailsChange === 'function') settings.onDetailsChange(visible)
    }

    function clearSelection() {
      setDetailsVisible(false)
      selectedSlot = null
      onSelectionChange(null)
      setConfirmDisabled(true)
      setStatus('')
      Array.from(times.querySelectorAll('[data-paid-calendar-slot]')).forEach(function (candidate) {
        candidate.setAttribute('aria-pressed', 'false')
        candidate.style.background = slotRestingBackground
        candidate.style.color = '#1f211d'
      })
    }

    function renderTimes() {
      clearSelection()
      times.textContent = ''
      const offered = (groups[selectedDate] || []).filter(slotStillOffered)
      if (!offered.length) {
        setStatus('No times are left on this day. Please choose another date.', 'empty')
        return
      }
      offered.forEach(function (slot) {
        const button = global.document.createElement('button')
        button.type = 'button'
        button.textContent = new Intl.DateTimeFormat('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
          timeZone: timezone,
        }).format(new Date(slot.start))
        button.setAttribute('data-paid-calendar-slot', String(slot.start))
        button.setAttribute('aria-pressed', 'false')
        applyStyles(button, {
          padding: '10px 11px',
          border: '1px solid transparent',
          borderRadius: '6px',
          background: slotRestingBackground,
          color: '#1f211d',
          cursor: 'pointer',
        })
        button.addEventListener('click', function () {
          if (!isCurrent() || confirmationPending) return
          Array.from(times.querySelectorAll('[data-paid-calendar-slot]')).forEach(function (candidate) {
            candidate.setAttribute('aria-pressed', candidate === button ? 'true' : 'false')
            candidate.style.background = candidate === button
              ? SLOT_SELECTED_BACKGROUND
              : slotRestingBackground
            candidate.style.color = candidate === button ? '#ffffff' : '#1f211d'
          })
          selectedSlot = slot
          onSelectionChange(slot)
          setConfirmDisabled(false)
          setStatus('')
        })
        times.appendChild(button)
      })
    }

    const $ = global.jQuery
    let datepickerMounted = false

    function renderCalendar() {
      if ($ && $.fn && $.fn.datepicker) {
        if (datepickerMounted) $(calendarHost).datepicker('destroy')
        calendarHost.textContent = ''
        $(calendarHost).datepicker({
          dateFormat: 'yy-mm-dd',
          defaultDate: localDateFromKey(selectedDate),
          minDate: localDateFromKey(dateKeys[0]),
          maxDate: localDateFromKey(dateKeys[dateKeys.length - 1]),
          showOtherMonths: true,
          selectOtherMonths: false,
          beforeShowDay: function (date) {
            const available = Boolean(groups[localDateKey(date)])
            return [available, available ? 'scheduling-preview-available-date' : '', available ? 'Available' : 'Unavailable']
          },
          onSelect: function (dateText) {
            if (confirmationPending) return
            selectedDate = dateText
            renderTimes()
          },
        })
        datepickerMounted = true
      } else {
        calendarHost.textContent = ''
        applyStyles(calendarHost, {
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(112px, 1fr))',
          gap: '8px',
        })
        dateKeys.forEach(function (key) {
          const button = global.document.createElement('button')
          button.type = 'button'
          button.setAttribute('data-paid-calendar-date', key)
          button.textContent = new Intl.DateTimeFormat('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            timeZone: timezone,
          }).format(new Date(groups[key][0].start))
          button.addEventListener('click', function () {
            if (confirmationPending) return
            selectedDate = key
            renderTimes()
          })
          calendarHost.appendChild(button)
        })
      }
      renderTimes()
    }

    timezoneControl.select.addEventListener('change', function () {
      if (confirmationPending) return
      timezone = String(timezoneControl.select.value || '').trim() || 'UTC'
      groupSlots()
      renderCalendar()
    })

    confirmButton.addEventListener('click', async function (event) {
      if (event) event.preventDefault()
      if (!isCurrent() || !selectedSlot || confirmButton.disabled || confirmationPending) {
        // Diagnostics only: a silently ignored confirm read as a dead button.
        console.warn('[paid-call] confirm ignored', !isCurrent()
          ? 'stale-surface'
          : !selectedSlot
            ? 'no-slot'
            : confirmationPending ? 'pending' : 'disabled')
        return
      }
      if (!awaitingSameRetry && !slotStillOffered(selectedSlot)) {
        clearSelection()
        disableStaleTimes()
        setStatus(STALE_SLOT_ERROR, 'error')
        return
      }
      if (details && !showingDetails) {
        setDetailsVisible(true)
        return
      }
      if (details) {
        try {
          details.read()
        } catch (_error) {
          console.warn('[paid-call] confirm ignored', 'details-invalid')
          return
        }
        details.setBusy(true)
        setSiteButtonDisabled(detailsBack, true)
      }
      confirmationPending = true
      setConfirmDisabled(true)
      timezoneControl.select.disabled = true
      // Back sits in the same row as the button that was just pressed, and it
      // closes the dialog. Left live, one stray click mid-request wipes the
      // surface the confirmation was about to appear on, while the booking
      // still goes through server-side — a call the visitor never sees.
      /* Both halves matter. `setSiteButtonDisabled` swaps the component's
         theme as well as disabling the inner button, so the control reads
         disabled instead of just refusing clicks. The marker then takes the
         WRAP out of the pointer path: it carries `data-modal-close`, and the
         modal embed resolves that with `closest()` from the click target, so
         the border around a disabled button still closed the dialog with the
         request open. */
      if (backControl) {
        setSiteButtonDisabled(backControl, true)
        backControl.wrap.setAttribute('data-paid-calendar-busy', '')
      }
      Array.from(calendarHost.querySelectorAll('[data-paid-calendar-date]')).forEach(function (button) {
        button.disabled = true
      })
      if ($ && $.fn && $.fn.datepicker) {
        $(calendarHost).datepicker('option', 'disabled', true)
      }
      Array.from(times.querySelectorAll('[data-paid-calendar-slot]')).forEach(function (button) {
        button.disabled = true
      })
      setStatus('Sending your request...', 'progress')
      let retrySameBooking = false
      try {
        await onConfirm({
          start: selectedSlot.start,
          end: selectedSlot.end,
          timezone,
        })
        if (isCurrent()) setStatus('')
      } catch (error) {
        console.error('[paid-call] booking failed', error)
        retrySameBooking = error.retrySameBooking === true
        setStatus(
          error.staleSlot === true
            ? STALE_SLOT_ERROR
            : retrySameBooking
              ? 'Your request may have been received. Retry to check the same request.'
              : bookingInputErrorMessage(error) || 'We could not book this call. Please try again.',
          'error',
        )
      } finally {
        confirmationPending = false
        awaitingSameRetry = retrySameBooking
        if (isCurrent()) {
          if (details) {
            details.setBusy(retrySameBooking)
            setSiteButtonDisabled(detailsBack, retrySameBooking)
          }
          Array.from(calendarHost.querySelectorAll('[data-paid-calendar-date]')).forEach(function (button) {
            button.disabled = retrySameBooking
          })
          if ($ && $.fn && $.fn.datepicker) {
            $(calendarHost).datepicker('option', 'disabled', retrySameBooking)
          }
          Array.from(times.querySelectorAll('[data-paid-calendar-slot]')).forEach(function (button) {
            button.disabled = retrySameBooking || staleTimeButtons.has(button)
          })
          setConfirmDisabled(!selectedSlot)
          timezoneControl.select.disabled = retrySameBooking
          if (backControl) {
            setSiteButtonDisabled(backControl, retrySameBooking)
            if (!retrySameBooking) backControl.wrap.removeAttribute('data-paid-calendar-busy')
          }
        }
      }
    })

    if (onBookingSurface) {
      const month = global.document.createElement('div')
      month.setAttribute('data-paid-calendar-element', 'month')
      month.appendChild(calendarHost)
      calendarPanel.appendChild(month)
      calendarPanel.appendChild(timezoneControl.wrapper)
      layout.appendChild(calendarPanel)
      timePanel.appendChild(times)
      layout.appendChild(timePanel)
      shell.appendChild(layout)
    } else {
      shell.appendChild(calendarHost)
      shell.appendChild(timezoneControl.wrapper)
      shell.appendChild(times)
    }
    if (details) shell.appendChild(details.root)
    shell.appendChild(footer || confirm)
    shell.appendChild(status)
    container.appendChild(shell)
    renderCalendar()
    const result = { slots, clearSelection }
    if (details) {
      result.readDetails = details.read
      result.resetDetails = details.reset
    }
    Object.defineProperty(result, 'timezone', {
      enumerable: true,
      get: function () { return timezone },
    })
    return result
  }

  function labelCardSaveControl(control) {
    if (!control) return
    function visit(node) {
      const children = Array.from(node.children || [])
      if (children.length) children.forEach(visit)
      else if (String(node.textContent || '').trim() === 'Save card') {
        node.textContent = 'Add card'
      }
      if (String(node.tagName || '').toLowerCase() === 'button' && node.setAttribute) {
        node.setAttribute('aria-label', 'Add card')
      }
    }
    visit(control)
  }

  function paintCardError(node, message) {
    if (!node) return
    node.textContent = message || ''
    node.hidden = !message
    if (node.style) {
      node.style.display = message ? 'block' : 'none'
      node.style.background = '#d97870'
      node.style.color = '#fff'
      node.style.padding = '12px'
    }
  }

  function installPaymentModalStyles(document) {
    if (!document || !document.head || !document.querySelector ||
        document.querySelector('[data-payment-modal-styles]')) return
    const style = document.createElement('style')
    style.setAttribute('data-payment-modal-styles', '')
    style.textContent = `
      [popup-stripe-card] { font-family: "Inter Variable", Inter, sans-serif; }
      [popup-stripe-card] [data-payment-card-label],
      [popup-stripe-card] [booking-popup-title] { font-size: 1.125rem; font-weight: 500; line-height: 1; }
      [popup-stripe-card] [data-payment-entry-heading] { margin: 0; font-size: 1.25rem; font-weight: 500; line-height: 1.7; }
      [popup-stripe-card] [data-payment-field-label] { font-size: 1rem; font-weight: 500; line-height: 1.5; }
      [popup-stripe-card] .button_main-text { font-family: "Inter Variable", Inter, sans-serif; font-size: .875rem; font-weight: 700; line-height: 1; letter-spacing: .02em; }
      [popup-stripe-card] [save-card-btn][aria-disabled="true"] .button_main-element,
      [popup-stripe-card] [pm-use-this][aria-disabled="true"] .button_main-element { background: #e5e5e5; border-color: #e5e5e5; color: #a3a3a3; }
      [popup-stripe-card] [aria-disabled="true"] { cursor: not-allowed; }
      [data-booking-payment-picker] .pm-card__heading { flex-wrap: wrap; min-width: 0; }
      [data-booking-payment-picker] .pm-card__circle { flex-shrink: 0; }
      [data-booking-payment-picker] .pm-card[aria-checked="true"] .pm-card__circle-inner { opacity: 1; }
      [data-booking-payment-picker] .pm-card[aria-checked="false"] .pm-card__circle-inner { opacity: 0; }
    `
    document.head.appendChild(style)
  }

  function secureCardMounts(document, host) {
    installPaymentModalStyles(document)
    const mounts = {}
    host.textContent = ''
    host.style.display = 'grid'
    host.style.gridTemplateColumns = 'minmax(0, 1fr) minmax(0, 1fr)'
    host.style.gap = '1.5rem 1.25rem'
    const heading = document.createElement('h3')
    heading.setAttribute('data-payment-entry-heading', '')
    heading.textContent = 'Add payment method'
    heading.style.gridColumn = '1 / -1'
    host.appendChild(heading)
    ;[['cardNumber', 'Card number'], ['cardExpiry', 'Expiry date'], ['cardCvc', 'CVC']].forEach(function (item) {
      const group = document.createElement('div')
      group.setAttribute('data-payment-field', item[0])
      group.style.minWidth = '0'
      if (item[0] === 'cardNumber') group.style.gridColumn = '1 / -1'
      const label = document.createElement('div')
      label.setAttribute('data-payment-field-label', '')
      label.textContent = item[1]
      label.style.marginBottom = '.75rem'
      const mount = document.createElement('div')
      mount.setAttribute('data-stripe-field', item[0])
      mount.style.border = '1px solid #eee'
      mount.style.borderRadius = '.25rem'
      mount.style.padding = '.75rem'
      group.appendChild(label)
      group.appendChild(mount)
      host.appendChild(group)
      mounts[item[0]] = mount
    })
    return mounts
  }

  function mountSecureCardFields(stripe, mounts, onChange) {
    const names = ['cardNumber', 'cardExpiry', 'cardCvc']
    if (!stripe || typeof stripe.elements !== 'function' ||
        names.some(function (name) { return !mounts || !mounts[name] })) {
      throw new Error('The secure payment field mounts are incomplete')
    }
    const elements = stripe.elements({ fonts: [{
      family: 'Inter Variable',
      src: 'url(https://cdn.prod.website-files.com/69c573f20f82bd0f3384032c/6a9be2f67d467a1616bfaccd_InterVariablelatin.woff2)',
      weight: '100 900', style: 'normal', display: 'swap',
    }] })
    const fields = {}
    const states = {}
    let disposed = false
    const document = mounts.cardNumber.ownerDocument
    const view = document && document.defaultView
    let fontSize
    let sizeObserver
    let sizeProbe
    function pageRemPixels() {
      const value = view && typeof view.getComputedStyle === 'function' && document.documentElement
        ? parseFloat(view.getComputedStyle(document.documentElement).fontSize) : 16
      return Number.isFinite(value) && value > 0 ? value : 16
    }
    function inputStyle(size) {
      return {
        base: { color: '#1e211e', fontFamily: '"Inter Variable", Inter, sans-serif',
          fontWeight: '400', fontSize: size + 'px', lineHeight: (Math.round(size * 1.6 * 1000) / 1000) + 'px',
          letterSpacing: '-0.02em', '::placeholder': { color: 'rgba(30,33,30,.4)' } },
        invalid: { color: '#b42318' },
      }
    }
    function syncTypography() {
      if (disposed) return
      const nextSize = pageRemPixels()
      if (nextSize === fontSize) return
      fontSize = nextSize
      names.forEach(function (name) {
        if (fields[name] && typeof fields[name].update === 'function') fields[name].update({ style: inputStyle(fontSize) })
      })
    }
    function stopTypography() {
      if (sizeObserver) sizeObserver.disconnect()
      if (sizeProbe) sizeProbe.remove()
      if (view && typeof view.removeEventListener === 'function') view.removeEventListener('resize', syncTypography)
    }
    fontSize = pageRemPixels()
    const publish = function () {
      if (disposed || typeof onChange !== 'function') return
      const failed = names.find(function (name) { return states[name].error })
      onChange({
        complete: names.every(function (name) { return states[name].complete && !states[name].error }),
        error: failed ? states[failed].error : null,
      })
    }
    names.forEach(function (name) { states[name] = { complete: false, error: null } })
    try {
      names.forEach(function (name) {
        const field = elements.create(name, {
          style: inputStyle(fontSize),
        })
        fields[name] = field
        field.on('change', function (event) {
          if (disposed) return
          states[name] = { complete: Boolean(event && event.complete), error: event && event.error || null }
          publish()
        })
        field.mount(mounts[name])
      })
      if (view && typeof view.ResizeObserver === 'function' && document.body) {
        // Measuring one page rem also catches stylesheet changes without a window resize.
        sizeProbe = document.createElement('span')
        sizeProbe.setAttribute('aria-hidden', 'true')
        sizeProbe.style.cssText = 'position:absolute;width:1rem;height:0;overflow:hidden;visibility:hidden;pointer-events:none;'
        document.body.appendChild(sizeProbe)
        sizeObserver = new view.ResizeObserver(syncTypography)
        sizeObserver.observe(sizeProbe)
      }
      if (view && typeof view.addEventListener === 'function') view.addEventListener('resize', syncTypography)
    } catch (error) {
      disposed = true
      stopTypography()
      Object.keys(fields).forEach(function (name) { fields[name].destroy() })
      throw error
    }
    return {
      card: fields.cardNumber,
      clear: function () {
        if (disposed) return
        names.forEach(function (name) {
          states[name] = { complete: false, error: null }
          fields[name].clear()
        })
        publish()
      },
      destroy: function () {
        if (disposed) return
        disposed = true
        stopTypography()
        names.forEach(function (name) { fields[name].destroy() })
      },
    }
  }

  function inspectAuthoredGuests(popup, container) {
    const guestHooks = AUTHORED_GUEST_SELECTORS.reduce(function (hooks, selector) {
      hooks[selector] = Array.from(popup.querySelectorAll(selector))
      return hooks
    }, {})
    const guestWrapper = guestHooks['[data-call-guest-fields]'][0] || null
    const guestList = guestWrapper && guestWrapper.querySelector('[data-call-guest-list]')
    const guestError = guestWrapper && guestWrapper.querySelector('[data-call-guest-error]')
    const guestAdd = guestWrapper && guestWrapper.querySelector('[data-call-guest-add]')
    const guestRows = guestList
      ? Array.from(guestList.querySelectorAll('[data-call-guest-row]'))
      : []
    const guestBindings = guestRows.map(function (row) {
      return {
        row,
        field: row.querySelector('[data-call-guest-email]'),
        remove: row.querySelector('[data-call-guest-remove]'),
      }
    })
    const authoredGuestFields = guestHooks['[data-call-guest-email]']
    const authoredGuestRemoves = guestHooks['[data-call-guest-remove]']
    const hasGuestMarkup = AUTHORED_GUEST_SELECTORS.some(function (selector) {
      return guestHooks[selector].length > 0
    })
    const hasCompleteGuestMarkup = Boolean(
      guestHooks['[data-call-guest-fields]'].length === 1 &&
      guestHooks['[data-call-guest-list]'].length === 1 &&
      guestHooks['[data-call-guest-error]'].length === 1 &&
      guestHooks['[data-call-guest-add]'].length === 1 &&
      guestHooks['[data-call-guest-row]'].length === MAX_GUEST_EMAILS &&
      authoredGuestFields.length === MAX_GUEST_EMAILS &&
      authoredGuestRemoves.length === MAX_GUEST_EMAILS &&
      guestWrapper &&
      guestList === guestHooks['[data-call-guest-list]'][0] &&
      guestError === guestHooks['[data-call-guest-error]'][0] &&
      guestAdd === guestHooks['[data-call-guest-add]'][0] &&
      guestRows.length === MAX_GUEST_EMAILS &&
      guestRows.every(function (row) { return guestHooks['[data-call-guest-row]'].includes(row) }) &&
      !guestBindings.some(function (binding) { return !binding.field || !binding.remove }) &&
      !guestBindings.some(function (binding) { return !authoredGuestFields.includes(binding.field) }) &&
      !guestBindings.some(function (binding) { return !authoredGuestRemoves.includes(binding.remove) }) &&
      !(typeof container.contains === 'function' && container.contains(guestWrapper)),
    )
    return { hasGuestMarkup, hasCompleteGuestMarkup, guestWrapper, guestError, guestAdd, guestBindings }
  }

  function installBookingErrorController(options) {
    const { popup, container, ctas, config } = options
    const type = config.is_paid ? 'paid' : 'free'
    let surface = bookingErrorSurfaces.get(container)
    if (!surface) {
      surface = { mount: null, hiddenGuests: new Map() }
      bookingErrorSurfaces.set(container, surface)
    }
    function protectedPaths() {
      const protectedNodes = [container, popup].concat(Array.from(popup.querySelectorAll(
        BOOKING_CLOSE_SELECTOR + ', [data-booking-back]',
      )))
      return function (element) {
        return protectedNodes.some(function (node) {
          return element === node || element.contains(node)
        })
      }
    }
    function reset() {
      if (surface.mount) surface.mount.remove()
      surface.mount = null
      container.removeAttribute('data-paid-calendar-state')
      const isProtected = protectedPaths()
      popup.querySelectorAll('[schedule-step]').forEach(function (step) {
        if (step.getAttribute('schedule-step') === 'default') step.style.display = 'flex'
        else if (!isProtected(step)) step.style.display = 'none'
      })
      surface.hiddenGuests.forEach(function (display, element) {
        if (display.value) element.style.setProperty('display', display.value, display.priority)
        else element.style.removeProperty('display')
      })
      surface.hiddenGuests.clear()
    }
    if (!bookingSurfaceLifecycle.register(popup, container, reset, type)) return false
    installGuestFormSubmitGuard(popup)
    bookingSurfaceLifecycle.reset(popup)
    ctas.forEach(function (cta) {
      cta.setAttribute('data-config', config.config_id)
      cta.setAttribute('data-' + type + '-call-v3', 'ready')
      const item = cta.closest('[call-type-item]')
      if (item) {
        item.style.display = 'block'
        const price = item.querySelector('[call-type-price]')
        if (price && type === 'paid') price.textContent = canonicalPaidPrice(config)
      }
      cta.onclick = function (event) {
        event.preventDefault()
        const generation = bookingSurfaceLifecycle.reset(popup, type)
        const isProtected = protectedPaths()
        const guestElements = new Set(Array.from(popup.querySelectorAll(AUTHORED_GUEST_SELECTORS.join(', ')))
          .filter(function (element) { return !isProtected(element) }))
        guestElements.forEach(function (element) {
          let parent = element.parentElement
          while (parent && parent !== popup) {
            if (guestElements.has(parent)) return
            parent = parent.parentElement
          }
          surface.hiddenGuests.set(element, {
            value: element.style.getPropertyValue('display'),
            priority: element.style.getPropertyPriority('display'),
          })
          element.style.display = 'none'
        })
        const mount = global.document.createElement('div')
        mount.setAttribute('data-booking-error-mount', '')
        mount.style.width = '100%'
        container.appendChild(mount)
        container.setAttribute('data-paid-calendar-state', 'error')
        surface.mount = mount
        return mountPaidCalendar({
          container: mount,
          config,
          bookingError: 'We could not load the booking form. Please contact support.',
          onConfirm: function () {},
          isCurrent: function () { return bookingSurfaceOwnership.owns(container, generation) },
        })
      }
    })
    return true
  }

  // One owner spans the picker, secure entry and booking review. Closing a
  // payment step never clears the calendar's draft or submits a booking.
  function createBookingPaymentChoice(settings) {
    const document = global.document
    const marker = document.querySelector('[popup-stripe-card]')
    const modal = marker && (marker.closest('[data-modal-target]') || marker)
    const host = modal && modal.querySelector('[card-element]')
    const use = modal && modal.querySelector('[pm-use-this]')
    const save = modal && modal.querySelector('[save-card-btn]')
    if (!host || !use || !save) throw new Error('The authored payment form is incomplete')
    installPaymentModalStyles(document)
    let generation = 0
    let disposed = false
    let mode = 'closed'
    let bookingPending = false
    let environment = ''
    let selected = null
    let picker = null
    let form = null
    let busy = false
    const generated = []
    const displays = new Map()
    function display(node, value) {
      if (!node) return
      if (!displays.has(node)) displays.set(node, node.getAttribute('style'))
      node.style.setProperty('display', value, 'important')
    }
    const panel = document.createElement('div')
    panel.setAttribute('data-booking-payment-picker', '')
    const disclosure = document.createElement('p')
    disclosure.setAttribute('data-booking-payment-disclosure', '')
    disclosure.textContent = 'The card you confirm becomes your default for future payments.'
    const list = document.createElement('div')
    list.setAttribute('customer-cards-list', '')
    list.className = 'pm-list'
    const authoredTemplate = document.querySelector('.pm-card[pm-card-template]')
    const template = authoredTemplate ? authoredTemplate.cloneNode(true) : document.createElement('div')
    template.removeAttribute('id')
    template.setAttribute('pm-card-template', '')
    if (!authoredTemplate) {
      template.className = 'pm-card'
      template.innerHTML = '<div class="pm-card__heading"><div class="pm-card__dots w-embed"><svg fill="none" height="8" viewBox="0 0 50 8" width="50" xmlns="http://www.w3.org/2000/svg"><circle cx="4" cy="4" fill="#D9D9D9" r="4"></circle><circle cx="18" cy="4" fill="#D9D9D9" r="4"></circle><circle cx="32" cy="4" fill="#D9D9D9" r="4"></circle><circle cx="46" cy="4" fill="#D9D9D9" r="4"></circle></svg></div><div last-numbers></div><div class="pm-card__default" tag-default><div>Default</div></div></div><div class="pm-card__circle"><div class="pm-card__circle-inner"></div></div>'
    }
    const heading = template.querySelector('.pm-card__heading')
    if (!template.querySelector('[data-payment-card-brand]')) {
      const brand = document.createElement('span')
      brand.setAttribute('data-payment-card-brand', '')
      heading.prepend(brand)
    }
    if (!template.querySelector('[data-payment-card-expiry]')) {
      const expiry = document.createElement('span')
      expiry.setAttribute('data-payment-card-expiry', '')
      heading.insertBefore(expiry, heading.querySelector('[tag-default]'))
    }
    host.parentNode.insertBefore(disclosure, host)
    generated.push(disclosure)
    panel.append(template, list)
    const add = buildSiteButton(document, 'Add payment method', 'secondary')
    const retry = buildSiteButton(document, 'Retry loading cards', 'secondary')
    panel.append(add.wrap, retry.wrap)
    host.parentNode.insertBefore(panel, host)
    generated.push(panel)
    const back = buildSiteButton(document, 'Back', 'secondary')
    back.wrap.setAttribute('data-booking-payment-back', '')
    use.parentNode.insertBefore(back.wrap, use)
    generated.push(back.wrap)
    const review = document.createElement('div')
    review.setAttribute('data-booking-payment-review', '')
    const summary = document.createElement('p')
    summary.setAttribute('role', 'status')
    const change = buildSiteButton(document, 'Change card', 'secondary')
    change.wrap.setAttribute('data-booking-payment-change', '')
    review.append(summary, change.wrap)
    const details = settings.popup.querySelector('[data-paid-calendar-element="details-fields"]')
    ;(details || settings.popup.querySelector('[nylas-container]')).appendChild(review)
    generated.push(review)
    display(review, 'none')
    const current = token => !disposed && generation === token && settings.isCurrent()
    function showDialog() {
      const owner = global.lumos && global.lumos.modal && global.lumos.modal.list && global.lumos.modal.list['popup-stripe-card']
      if (owner && typeof owner.open === 'function') owner.open()
      else if (typeof modal.showModal === 'function') { if (!modal.open) modal.showModal() }
      else throw new Error('The payment dialog is unavailable')
    }
    function returnToReview() {
      mode = 'closed'
      generation += 1
      if (picker) { picker.dispose(); picker = null }
      if (form) { form.dispose(); form = null }
      busy = false
      const owner = global.lumos && global.lumos.modal && global.lumos.modal.list && global.lumos.modal.list['popup-stripe-card']
      if (owner && typeof owner.close === 'function') owner.close()
      else if (typeof modal.close === 'function') modal.close()
      if (selected) {
        summary.textContent = selected.brand + ' ending in ' + selected.last4 + ' will be used for this call.'
        display(review, '')
      }
      const focus = selected ? change.button : settings.popup.querySelector('[data-paid-calendar-element="confirm"] button')
      if (focus) focus.focus()
    }
    function paintMode() {
      const adding = mode === 'entry'
      display(panel, adding ? 'none' : 'block')
      display(host, adding ? 'grid' : 'none')
      display(save, adding ? '' : 'none')
      for (const [control, active, backMarker] of [[save, adding, 'data-payment-card-back'], [use, !adding, 'data-booking-payment-back']]) {
        const group = control.parentNode
        if (group.matches && group.matches('.call-sched_button-group') &&
            Array.from(group.children).every(child => child === control || child.hasAttribute(backMarker))) {
          display(group, active ? 'flex' : 'none')
        }
      }
      display(use, adding ? 'none' : '')
      use.hidden = adding
      display(back.wrap, adding ? 'none' : '')
      // Entry starts with no secure fields, so Save stays closed until the card form mounts and repaints it.
      if (adding) {
        save.disabled = true
        save.setAttribute('aria-disabled', 'true')
        save.querySelectorAll('button').forEach(button => { button.disabled = true })
      }
      for (const marker of ['[card-error]', '[save-card-status]']) {
        const node = modal.querySelector(marker)
        if (node) { node.textContent = ''; display(node, adding ? '' : 'none') }
      }
      modal.setAttribute('data-booking-payment-mode', mode)
    }
    async function showPicker() {
      const token = ++generation
      mode = 'picker'
      busy = false
      if (form) { form.dispose(); form = null }
      if (picker) picker.dispose()
      paintMode()
      picker = installSavedCardPicker(modal, {
        environment, isCurrent: () => current(token) && mode === 'picker',
        stripe: () => stripeForPaymentEnvironment(environment),
        acquire: () => { if (busy) return false; busy = true; add.button.disabled = true; return true },
        release: () => { busy = false; add.button.disabled = false },
        onSaved: async (id, state) => {
          const readiness = await getReadiness()
          if (!current(token)) return
          if (readiness.environment !== environment || !readiness.bookable) throw new Error('The selected card is not ready')
          selected = state.cards.find(card => card.id === id && card.is_default)
          if (!selected) throw new Error('The selected card could not be verified')
          returnToReview()
        },
      })
      display(retry.wrap, 'none')
      const loaded = await picker.load()
      if (!current(token)) return
      display(retry.wrap, loaded ? 'none' : '')
      add.button.disabled = false
      const first = list.querySelector('[aria-checked="true"]') || list.querySelector('[role="radio"]')
      ;(first || add.button).focus()
    }
    async function addCard(event) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (busy || mode !== 'picker' || !settings.isCurrent()) return
      const token = ++generation
      mode = 'entry'
      if (picker) { picker.dispose(); picker = null }
      paintMode()
      try {
        const stripe = await stripeForPaymentEnvironment(environment)
        if (!current(token)) return
        form = installCardSetupForm(modal, {
          stripe, environment, brandName: settings.brandName, brandEmail: settings.brandEmail,
          isCurrent: () => current(token) && mode === 'entry',
          onBack: showPicker,
          onSaved: async methodId => {
            const result = await getSavedPaymentMethods(environment)
            if (!current(token)) return
            const card = result.items.find(card => card.id === methodId && card.is_default)
            if (!card) throw new Error('The added card could not be verified. Please try again.')
            selected = card
            returnToReview()
          },
        })
      } catch (error) {
        if (!current(token)) return
        // No card form is mounted. The picker's Add payment method retries the load and its Back returns to review.
        showPicker()
        paintCardError(modal.querySelector('[card-error]'), error.message)
      }
    }
    function dismiss(event) {
      if (mode === 'closed' || disposed) return
      if (event.type === 'click' && !event.target.closest('[data-modal-close], [popup-stripe-card-close]')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (mode === 'entry') showPicker()
      else returnToReview()
    }
    add.button.addEventListener('click', addCard)
    retry.button.addEventListener('click', showPicker)
    back.button.addEventListener('click', returnToReview)
    change.button.addEventListener('click', () => open(environment))
    modal.addEventListener('click', dismiss, true)
    modal.addEventListener('cancel', dismiss, true)
    function closed() {
      // Native close events are queued; an earlier close can arrive after reopening.
      if (!modal.open && mode !== 'closed') returnToReview()
    }
    modal.addEventListener('close', closed)
    async function open(nextEnvironment) {
      if (disposed || bookingPending || !settings.isCurrent()) return
      if (!['test', 'live'].includes(nextEnvironment)) throw new Error('Payment environment is invalid')
      if (environment && environment !== nextEnvironment) selected = null
      environment = nextEnvironment
      showDialog()
      await showPicker()
    }
    return {
      open,
      setPending: value => {
        bookingPending = value
        setSiteButtonDisabled(change, value)
        if (value) summary.textContent = 'Your request may have been received. Retry to check the same request before changing your card or details.'
        else if (selected) summary.textContent = selected.brand + ' ending in ' + selected.last4 + ' will be used for this call.'
      },
      selected: () => selected && Object.assign({ environment }, selected),
      invalidate: () => { selected = null; summary.textContent = 'Your payment method changed. Please choose a card again.'; display(review, '') },
      dispose: () => {
        if (disposed) return
        returnToReview()
        disposed = true
        modal.removeEventListener('click', dismiss, true)
        modal.removeEventListener('cancel', dismiss, true)
        modal.removeEventListener('close', closed)
        modal.removeAttribute('data-booking-payment-mode')
        generated.forEach(node => node.remove())
        displays.forEach((style, node) => { if (style === null) node.removeAttribute('style'); else node.setAttribute('style', style) })
      },
    }
  }

  function installPaidBookingController(options) {
    const settings = options || {}
    const config = settings.config
    const grantId = String(settings.grantId || (config && config.grant_id) || '').trim()
    const duration = Number(config && config.duration)
    const document = global.document
    const priceText = canonicalPaidPrice(config)
    if (!document || !config || config.is_paid !== true || !config.config_id || !grantId || duration !== 60 || !priceText) {
      return false
    }
    const availabilityConfig = Object.assign({}, config, {
      grant_id: grantId,
      duration,
    })
    const ctas = Array.from(document.querySelectorAll(
      '[call-type-item] [booking-popup-open][data-type="paid"][data-config]',
    )).filter(function (cta) {
      return cta.getAttribute('data-config') === config.config_id
    })
    const popup = document.querySelector('[popup-booking]')
    const container = popup && popup.querySelector('[nylas-container]')
    if (!ctas.length || !popup || !container) return false
    const previousInstall = paidBookingInstallations.get(popup)
    if (previousInstall) previousInstall()
    const listeners = []
    let disposed = false
    function listen(target, name, handler, capture) {
      if (disposed || !target || typeof target.addEventListener !== 'function') return
      target.addEventListener(name, handler, capture)
      listeners.push(() => target.removeEventListener && target.removeEventListener(name, handler, capture))
    }
    const paidCallMessage = popup.querySelector('[paid-call-text]')
    const authoredPaidCallText = paidCallMessage
      ? String(paidCallMessage.textContent || '')
      : ''
    const {
      hasGuestMarkup, hasCompleteGuestMarkup, guestWrapper, guestError, guestAdd, guestBindings,
    } = inspectAuthoredGuests(popup, container)
    if (hasGuestMarkup && !hasCompleteGuestMarkup) {
      return installBookingErrorController({ popup, container, ctas, config: availabilityConfig })
    }
    const guestUiEnabled = hasCompleteGuestMarkup
    const bindings = ctas.map(function (cta) {
      const item = cta.closest('[call-type-item]')
      const price = item && item.querySelector('[call-type-price]')
      return { cta, item, price }
    })
    if (bindings.some(function (binding) { return !binding.item || !binding.price })) return false
    if (guestUiEnabled) installGuestFormSubmitGuard(guestWrapper)

    let paymentChoice = null
    let pendingBookingInput = null
    let clearPaidCalendarSelection = null
    let calendarDetails = null
    let paidClickLock = false
    const bookingLocks = new Set()
    let paidConfirmationSequence = 0
    let activePaidGeneration = 0
    let queuedPaidGeneration = 0
    let activeSurfaceType = ''
    const receiptFields = new Map()
    const receiptGroups = new Map()

    function ownsSurface(generation) {
      return bookingSurfaceOwnership.owns(container, generation)
    }

    function clearField(selector) {
      const field = popup.querySelector(selector)
      if (field && 'value' in Object(field)) field.value = ''
    }

    function paymentNodes() {
      return {
        mount: document.querySelector('[popup-stripe-card] [card-element], [card-element]'),
        save: document.querySelector('[popup-stripe-card] [save-card-btn], [save-card-btn]'),
        error: document.querySelector('[popup-stripe-card] [card-error], [card-error]'),
        status: document.querySelector('[popup-stripe-card] [save-card-status], [save-card-status]'),
      }
    }

    function installPaymentAccessibility() {
      const paymentModal = document.querySelector('[popup-stripe-card]')
      const nodes = paymentNodes()
      if (!paymentModal) return
      labelCardSaveControl(nodes.save)

      let label = null
      if (typeof paymentModal.querySelector === 'function') {
        label = paymentModal.querySelector('[data-payment-card-label]')
      }
      if (!label && typeof paymentModal.querySelectorAll === 'function') {
        label = Array.from(paymentModal.querySelectorAll('h1, h2, h3, h4, h5, h6, p, div')).find(function (node) {
          const text = String(node && node.textContent || '').trim()
          return text === 'Card details' || text === 'Payment Methods'
        }) || null
      }

      if (label) {
        label.textContent = 'Your Cards'
        if (label.setAttribute) label.setAttribute('data-payment-card-label', '')
        const labelId = label.id || 'paid-card-details-label'
        if (!label.id && typeof label.setAttribute === 'function') label.setAttribute('id', labelId)
        if (nodes.mount && typeof nodes.mount.setAttribute === 'function') {
          nodes.mount.setAttribute('aria-labelledby', labelId)
        }
        if (typeof paymentModal.setAttribute === 'function') {
          paymentModal.setAttribute('role', 'dialog')
          paymentModal.setAttribute('aria-modal', 'true')
          paymentModal.setAttribute('aria-labelledby', labelId)
        }
      }

      if (nodes.mount && nodes.mount.parentNode && nodes.error) {
        nodes.mount.parentNode.insertBefore(nodes.error, nodes.mount)
      }
      if (nodes.error && typeof nodes.error.setAttribute === 'function') {
        nodes.error.setAttribute('role', 'alert')
        nodes.error.setAttribute('aria-live', 'assertive')
      }
      if (nodes.status && typeof nodes.status.setAttribute === 'function') {
        nodes.status.setAttribute('role', 'status')
        nodes.status.setAttribute('aria-live', 'polite')
      }

      const staleAction = typeof paymentModal.querySelector === 'function'
        ? paymentModal.querySelector('[pm-use-this]')
        : null
      if (staleAction && staleAction.style) staleAction.style.display = 'none'
    }

    function lockAuthoredDetails(locked) {
      guestBindings.forEach(binding => { if (binding.field) binding.field.readOnly = locked })
      for (const selector of ['[name="context"], [booking-context]', '[name="topic"], [booking-topic]']) {
        const field = popup.querySelector(selector)
        if (field) field.readOnly = locked
      }
    }

    function resetPaymentUi() {
      lockAuthoredDetails(false)
      pendingBookingInput = null
      if (paymentChoice) { paymentChoice.dispose(); paymentChoice = null }
    }

    function clearPendingPaidSelection() {
      if (clearPaidCalendarSelection) clearPaidCalendarSelection()
      resetGuestUi()
      setGuestUiVisible(false)
    }

    function restoreReceipt() {
      receiptFields.forEach(function (content, field) { field.innerHTML = content })
      receiptFields.clear()
      receiptGroups.forEach(function (state, group) {
        group.style.display = state.display
        if (state.ariaHidden == null) group.removeAttribute('aria-hidden')
        else group.setAttribute('aria-hidden', state.ariaHidden)
      })
      receiptGroups.clear()
    }

    function resetBookingUi(generation, nextType) {
      restoreReceipt()
      activePaidGeneration = generation
      activeSurfaceType = nextType || ''
      queuedPaidGeneration = 0
      paidConfirmationSequence += 1
      resetGuestUi()
      setGuestUiVisible(false)
      clearPendingPaidSelection()
      clearPaidCalendarSelection = null
      calendarDetails = null
      clearField('[name="topic"], [booking-topic]')
      clearField('[name="context"], [booking-context]')
      container.textContent = ''
      if (typeof container.removeAttribute === 'function') {
        container.removeAttribute('data-paid-calendar-state')
      }
      if (paidCallMessage) paidCallMessage.textContent = authoredPaidCallText
      resetPaymentUi()
      switchStep(popup, 'default')
    }

    function claimPaidSurface() {
      const generation = bookingSurfaceLifecycle.reset(popup, 'paid')
      container.textContent = 'Loading available times...'
      container.setAttribute('data-paid-calendar-state', 'loading')
      return generation
    }

    function fieldValue(selector) {
      const field = popup.querySelector(selector)
      return field ? String(field.value || '').trim() : ''
    }

    function setGuestError(message) {
      if (!guestUiEnabled) return
      guestError.textContent = String(message || '')
      guestError.style.display = message ? 'block' : 'none'
    }

    function setGuestUiVisible(visible) {
      if (!guestUiEnabled) return
      guestWrapper.style.display = visible ? 'flex' : 'none'
      guestWrapper.setAttribute('aria-hidden', visible ? 'false' : 'true')
    }

    function updateGuestControls() {
      if (!guestUiEnabled) return
      const visibleCount = guestBindings.filter(function (binding) {
        return binding.row.getAttribute('aria-hidden') !== 'true'
      }).length
      guestAdd.disabled = visibleCount >= MAX_GUEST_EMAILS
      guestAdd.style.display = guestAdd.disabled ? 'none' : ''
    }

    function resetGuestUi() {
      if (!guestUiEnabled) return
      guestBindings.forEach(function (binding, index) {
        binding.field.value = ''
        binding.field.disabled = index !== 0
        binding.row.style.display = index === 0 ? 'flex' : 'none'
        binding.row.setAttribute('aria-hidden', index === 0 ? 'false' : 'true')
        binding.remove.style.display = index === 0 ? 'none' : ''
      })
      setGuestError('')
      updateGuestControls()
    }

    function showBookingError(error) {
      console.error('[paid-call] booking failed', error)
      container.setAttribute('data-paid-calendar-state', 'error')
      container.textContent = 'We could not load the calendar. Please try again.'
      if (paidCallMessage) paidCallMessage.textContent = 'We could not book this call. Please try again.'
    }

    function showPaidSuccess(input, result, review) {
      const receiptStarterName = review ? review.starterName : settings.starterName
      const timezone = input.timezone || 'UTC'
      const date = new Date(input.start)
      const fields = {
        'start-date': new Intl.DateTimeFormat('en-US', {
          month: 'long', day: 'numeric', year: 'numeric', timeZone: timezone,
        }).format(date),
        'start-time': new Intl.DateTimeFormat('en-US', {
          hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short', timeZone: timezone,
        }).format(date),
        'starter-name': String(receiptStarterName || '').trim().split(/\s+/)[0] || 'the Starter',
        context: String(input.context || '').trim() || 'No message provided.',
        price: review ? review.priceText : priceText,
      }
      Object.keys(fields).forEach(function (name) {
        popup.querySelectorAll('[schedule-step="success"] [booking-element="' + name + '"]').forEach(function (field) {
          if (!receiptFields.has(field)) receiptFields.set(field, field.innerHTML)
          field.textContent = fields[name]
          if (name === 'starter-name') return
          const group = field.closest('[booking-element-wrap]')
          if (!group) return
          if (!receiptGroups.has(group)) receiptGroups.set(group, { display: group.style.display, ariaHidden: group.getAttribute('aria-hidden') })
          group.style.display = fields[name] ? (group.hasAttribute('display-flex') ? 'flex' : 'block') : 'none'
          group.setAttribute('aria-hidden', fields[name] ? 'false' : 'true')
        })
      })
      popup.querySelectorAll('[success-call-buttons]').forEach(function (element) {
        element.style.display = element.getAttribute('data-type') === 'paid' ? 'flex' : 'none'
      })

      // The canonical V3 booking command has already checked the Brand's
      // payment readiness and created the call request. The old Paid success
      // buttons belonged to the retired two-phase flow. Its Confirm handler
      // expects a legacy unique ID, then hides every step when that ID is not
      // present. Keep the native button, but make it a safe Close action and
      // hide the obsolete payment-method add/change actions.
      popup.querySelectorAll(
        '[success-call-buttons][data-type="paid"] [booking-pm-action], [success-call-buttons][data-type="paid"] [data-btn-payment="no-cards"]',
      ).forEach(function (control) {
        const action = control.getAttribute('booking-pm-action')
        if (action === 'change' || control.getAttribute('data-btn-payment') === 'no-cards') {
          control.style.display = 'none'
          control.setAttribute('aria-hidden', 'true')
          return
        }
        if (action !== 'confirm') return
        const label = control.querySelector && control.querySelector('.button_main-text')
        if (label) label.textContent = 'Close'
        else control.textContent = 'Close'
        control.style.display = ''
        control.setAttribute('aria-hidden', 'false')
        control.setAttribute('data-paid-call-success-action', 'close')
        if (typeof control.removeAttribute === 'function') {
          control.removeAttribute('data-unique-id')
        }
        if (control.classList && typeof control.classList.remove === 'function') {
          control.classList.remove('disabled')
        }
        if (!control.__startersPaidSuccessCloseBound && typeof control.addEventListener === 'function') {
          control.__startersPaidSuccessCloseBound = true
          control.addEventListener('click', function (event) {
            event.preventDefault()
            event.stopImmediatePropagation()
            const close = popup.querySelector(BOOKING_CLOSE_SELECTOR)
            if (close && typeof close.click === 'function') {
              close.click()
              return
            }
            bookingSurfaceLifecycle.reset(popup)
          }, true)
        }
      })
      popup.querySelectorAll('[schedule-step="success"] [booking-element="paid-meeting"]').forEach(function (element) {
        element.textContent = 'Paid'
      })
      // Only the canonical booking snapshot can identify the receipt's card.
      const booking = result && result.booking
      const card = booking && booking.payment_method
      const last4 = card && typeof booking.payment_method_id === 'string' &&
        /^pm_[a-zA-Z0-9]+$/.test(booking.payment_method_id) && card.id === booking.payment_method_id &&
        typeof card.last4 === 'string' && /^\d{4}$/.test(card.last4) ? card.last4 : ''
      if (paidCallMessage) {
        paidCallMessage.textContent = last4
          ? 'Your card ending in ' + last4 + ' will be used for this call.'
          : 'Your saved payment method will be used for this call.'
        if (paidCallMessage.style) paidCallMessage.style.display = ''
        if (typeof paidCallMessage.setAttribute === 'function') {
          paidCallMessage.setAttribute('aria-hidden', 'false')
        }
      }
      const successText = popup.querySelector('[booking-success-text]')
      if (successText) {
        successText.textContent = "We'll share your call request with " + (String(receiptStarterName || '').trim() || 'the Starter') + " and reach out when it's been confirmed, typically within 48 hours"
      }
      switchStep(popup, 'success')
    }

    function readBookingDetails() {
      const details = calendarDetails ? calendarDetails.readDetails() : {}
      try {
        if (details.guest_emails === undefined) details.guest_emails = guestUiEnabled
          ? readGuestEmails(popup, [settings.brandEmail, settings.starterEmail]) : []
        setGuestError('')
      } catch (error) {
        setGuestError(error && error.message)
        throw error
      }
      if (details.context === undefined) details.context = fieldValue('[name="context"], [booking-context]')
      return details
    }

    async function submitBooking(slot, generation, confirmation) {
      if (
        !ownsSurface(generation) ||
        confirmation !== paidConfirmationSequence ||
        bookingLocks.has(generation)
      ) return
      const details = pendingBookingInput || readBookingDetails()
      const bookingInput = pendingBookingInput || {
        expected_payment_method_id: paymentChoice.selected().id,
        starter_slug: settings.starterSlug,
        config_id: config.config_id,
        start: slot.start,
        end: slot.end,
        timezone: slot.timezone,
        topic: fieldValue('[name="topic"], [booking-topic]'),
        context: details.context,
        guest_emails: details.guest_emails,
        brand_email: settings.brandEmail,
        starter_email: settings.starterEmail,
      }
      const fingerprint = bookingRequestFingerprint(bookingInput)
      bookingLocks.add(generation)
      pendingBookingInput = bookingInput
      paymentChoice.setPending(true)
      lockAuthoredDetails(true)
      try {
        const result = await bookingSurfaceLifecycle.runBooking(
          container,
          fingerprint,
          function () {
            const attempt = createBookingAttempt(bookingInput)
            attempt.review = JSON.parse(JSON.stringify({ input: bookingInput, card: paymentChoice.selected(),
              priceText, starterName: settings.starterName || '' }))
            const run = attempt.run
            let commandStarted = false
            attempt.run = function () {
              if (!commandStarted && !slotMeetsBookingNotice(slot)) {
                if (clearPaidCalendarSelection) clearPaidCalendarSelection()
                throw Object.assign(new Error(STALE_SLOT_ERROR), {
                  bookingNotSubmitted: true,
                  retrySameBooking: false,
                  staleSlot: true,
                })
              }
              commandStarted = true
              return run()
            }
            return attempt
          },
        )
        if (!ownsSurface(generation) || confirmation !== paidConfirmationSequence) return result
        pendingBookingInput = null
        paymentChoice.setPending(false)
        lockAuthoredDetails(false)
        resetGuestUi()
        setGuestUiVisible(false)
        if (calendarDetails) calendarDetails.resetDetails()
        showPaidSuccess(bookingInput, result)
        if (bookingSurfaceLifecycle.acknowledgeBooking) bookingSurfaceLifecycle.acknowledgeBooking(container, fingerprint)
        return result
      } catch (error) {
        if (ownsSurface(generation)) {
          if (error.bookingNotSubmitted || error.retrySameBooking === false) {
            pendingBookingInput = null
            paymentChoice.setPending(false)
            lockAuthoredDetails(false)
          } else {
            error.retrySameBooking = true
          }
        }
        throw error
      } finally {
        bookingLocks.delete(generation)
      }
    }

    function bookingRecovery() {
      return typeof bookingSurfaceLifecycle.getBookingRecovery === 'function'
        ? bookingSurfaceLifecycle.getBookingRecovery(container) : null
    }

    function showBookingRecovery(generation, recovery) {
      if (!ownsSurface(generation) || disposed) return
      resetPaymentUi()
      clearPendingPaidSelection()
      calendarDetails = null
      clearPaidCalendarSelection = null
      container.textContent = ''
      container.setAttribute('data-paid-calendar-state', 'recovery')
      const panel = document.createElement('div')
      panel.setAttribute('data-booking-recovery', '')
      panel.className = 'call-details_layout height-auto'
      const heading = document.createElement('h2')
      heading.textContent = 'Check your previous Paid Call request'
      const details = document.createElement('p')
      const review = recovery.review
      const input = review.input
      const when = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeStyle: 'short', timeZone: input.timezone }).format(new Date(input.start))
      details.textContent = (review.starterName || 'The Starter') + ' · ' + when + ' (' + input.timezone + ') · ' + review.priceText +
        ' · ' + review.card.brand + ' ending in ' + review.card.last4
      const message = document.createElement('p')
      message.textContent = 'Message: ' + (input.context || 'No message provided.')
      const guests = document.createElement('p')
      guests.textContent = 'Guests: ' + ((input.guest_emails || []).join(', ') || 'None')
      const status = document.createElement('p')
      status.setAttribute('role', 'status')
      status.textContent = 'This request may have been received. Check it before requesting another Paid Call.'
      const check = buildSiteButton(document, 'Check original request', 'primary')
      check.wrap.setAttribute('data-booking-recovery-check', '')
      panel.append(heading, details, message, guests, status, check.wrap)
      container.appendChild(panel)
      let busy = false
      let finished = false
      check.button.addEventListener('click', async function (event) {
        event.preventDefault()
        if (busy || disposed || !ownsSurface(generation)) return
        if (finished) { await runPaidSelection(generation); return }
        busy = true
        setSiteButtonDisabled(check, true)
        status.textContent = 'Checking your original request…'
        try {
          const result = await bookingSurfaceLifecycle.runBooking(container, recovery.fingerprint, function () {
            throw new Error('The original request is no longer available.')
          })
          if (disposed || !ownsSurface(generation)) return
          showPaidSuccess(input, result, review)
          bookingSurfaceLifecycle.acknowledgeBooking(container, recovery.fingerprint)
        } catch (error) {
          if (disposed || !ownsSurface(generation)) return
          status.textContent = error.retrySameBooking === false && !error.bookingNotSubmitted
            ? 'Your previous request was not booked. You can choose a new time.'
            : 'We could not confirm your original request. Check it again to keep the same request and card.'
          finished = !bookingRecovery()
          if (finished) {
            check.text.textContent = 'Choose a new time'
            check.button.setAttribute('aria-label', 'Choose a new time')
          }
        } finally {
          busy = false
          if (!disposed && ownsSurface(generation)) setSiteButtonDisabled(check, false)
        }
      })
      check.button.focus()
    }

    async function mountCalendar(generation) {
      if (!ownsSurface(generation)) return
      const mount = typeof settings.mountCalendar === 'function'
        ? settings.mountCalendar
        : mountPaidCalendar
      const result = await mount({
        container,
        config: availabilityConfig,
        bookingDetails: {
          name: settings.brandName,
          email: settings.brandEmail,
          starterEmail: settings.starterEmail,
          generateGuests: !guestUiEnabled,
          generateContext: !popup.querySelector('[name="context"], [booking-context]'),
        },
        onDetailsChange: function (visible) {
          if (ownsSurface(generation)) setGuestUiVisible(visible)
        },
        onConfirm: function (slot) { return confirmPaidSlot(slot, generation) },
        onSelectionChange: function (slot) {
          if (!ownsSurface(generation)) return
          paidConfirmationSequence += 1
          if (!slot) {
            setGuestUiVisible(false)
            return
          }
        },
        isCurrent: function () { return ownsSurface(generation) },
      })
      if (ownsSurface(generation)) {
        calendarDetails = result && typeof result.readDetails === 'function' ? result : null
        clearPaidCalendarSelection = result && typeof result.clearSelection === 'function'
          ? result.clearSelection
          : null
      }
      return ownsSurface(generation) ? result : undefined
    }

    async function confirmPaidSlot(slot, generation) {
      if (!slot || !ownsSurface(generation)) return
      const confirmation = ++paidConfirmationSequence
      if (pendingBookingInput) return submitBooking(slot, generation, confirmation)
      const recovery = bookingRecovery()
      if (recovery) { showBookingRecovery(generation, recovery); return }
      readBookingDetails()
      const readiness = await getReadiness()
      if (!ownsSurface(generation) || confirmation !== paidConfirmationSequence) return
      if (!paymentChoice) paymentChoice = createBookingPaymentChoice({
        popup, brandName: settings.brandName, brandEmail: settings.brandEmail,
        isCurrent: () => !disposed && ownsSurface(generation),
      })
      const selected = paymentChoice.selected()
      if (!selected || selected.environment !== readiness.environment || !readiness.bookable) {
        await paymentChoice.open(readiness.environment)
        return
      }
      try {
        await submitBooking(slot, generation, confirmation)
      } catch (error) {
        if (ownsSurface(generation) && !pendingBookingInput && /payment_method|payment method|selected card|SetupIntent|consent receipt/i.test(String(error.data && error.data.code) + ' ' + String(error.data && error.data.message) + ' ' + (error.message || ''))) paymentChoice.invalidate()
        throw error
      }
    }

    async function runPaidSelection(generation) {
      const recovery = bookingRecovery()
      if (recovery) { showBookingRecovery(generation, recovery); return }
      try {
        await mountCalendar(generation)
      } catch (error) {
        if (ownsSurface(generation)) showBookingError(error)
      }
    }

    async function paidClick(event) {
      event.preventDefault()
      if (paidClickLock && activeSurfaceType === 'paid' && ownsSurface(activePaidGeneration)) return
      queuedPaidGeneration = claimPaidSurface()
      if (paidClickLock) return
      paidClickLock = true
      try {
        while (queuedPaidGeneration) {
          const generation = queuedPaidGeneration
          queuedPaidGeneration = 0
          await runPaidSelection(generation)
        }
      } finally {
        paidClickLock = false
      }
    }

    Array.from(document.querySelectorAll(
      '[call-type-item] [booking-popup-open][data-type="free"][data-config]',
    )).forEach(function (cta) {
      if (typeof cta.addEventListener === 'function') {
        listen(cta, 'click', function () {
          bookingSurfaceLifecycle.reset(popup, 'free')
        }, true)
      }
    })

    if (guestUiEnabled && !guestAdd.__startersGuestUiBound) {
      guestAdd.__startersGuestUiBound = true
      guestAdd.addEventListener('click', function (event) {
        event.preventDefault()
        const next = guestBindings.find(function (binding) {
          return binding.row.getAttribute('aria-hidden') === 'true'
        })
        if (!next) return
        next.row.style.display = 'flex'
        next.row.setAttribute('aria-hidden', 'false')
        next.field.disabled = false
        if (typeof next.field.focus === 'function') next.field.focus()
        updateGuestControls()
      })

      guestBindings.forEach(function (binding, index) {
        binding.remove.__startersGuestUiBound = true
        binding.remove.addEventListener('click', function (event) {
          event.preventDefault()
          binding.field.value = ''
          if (index !== 0) {
            binding.field.disabled = true
            binding.row.style.display = 'none'
            binding.row.setAttribute('aria-hidden', 'true')
          }
          setGuestError('')
          updateGuestControls()
        })
      })
    }

    if (!bookingSurfaceLifecycle.register(popup, container, resetBookingUi, 'paid')) return false
    paidBookingInstallations.set(popup, function () {
      restoreReceipt()
      if (paidCallMessage) paidCallMessage.textContent = authoredPaidCallText
      disposed = true
      resetPaymentUi()
      listeners.forEach(remove => remove())

    })
    installPaymentAccessibility()
    bookingSurfaceLifecycle.reset(popup)

    bindings.forEach(function (binding) {
      const cta = binding.cta
      cta.onclick = paidClick
      cta.setAttribute('data-paid-call-v3', 'ready')
      binding.price.textContent = priceText
      binding.item.style.display = 'block'
    })
    return true
  }

  function installGuestFormSubmitGuard(guestWrapper) {
    if (!guestWrapper || typeof guestWrapper.addEventListener !== 'function') return false

    function guard(target) {
      if (guardedGuestSubmitTargets.has(target)) return
      target.addEventListener('submit', blockNativeGuestSubmit, true)
      guardedGuestSubmitTargets.add(target)
    }

    guard(guestWrapper)
    if (typeof guestWrapper.querySelectorAll === 'function') {
      Array.from(guestWrapper.querySelectorAll('form')).forEach(function (form) {
        if (form !== guestWrapper && typeof form.addEventListener === 'function') {
          guard(form)
        }
      })
    }
    return true
  }

  function blockNativeGuestSubmit(event) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  const api = {
    paintCardError,
    labelCardSaveControl,
    installPaymentModalStyles,
    secureCardMounts,
    mountSecureCardFields,
    SETUP_PATH,
    SET_DEFAULT_PATH,
    READINESS_PATH,
    PAYMENT_METHODS_PATH,
    AVAILABILITY_PATH,
    BOOKING_PATH,
    XANO_BASE,
    authenticatedRequest,
    authenticatedPost,
    authoredClassList,
    ensureBookingCalendarLayout,
    ensureDashboardCalendarLayout,
    bookingPayload,
    bookingRequestFingerprint,
    canonicalPaidPrice,
    createBookingAttempt,
    createAttemptKey,
    createDefaultSelectionAttempt,
    createSavedCardSelection,
    completeCardSetupAttempt,
    installCardSetupForm,
    stripeForPaymentEnvironment,
    installSavedCardPicker,
    createSetupAttempt,
    buildConsentControl,
    CONSENT_VERSION,
    CONSENT_TEXT,
    resolveSetupIntentId,
    validateSetupIntentId,
    availabilityQuery,
    getReadiness,
    getSavedPaymentMethods,
    getPaidAvailability,
    timezoneLabel,
    inspectAuthoredGuests,
    installGuestFormSubmitGuard,
    installBookingErrorController,
    installPaidBookingController,
    mountPaidCalendar,
    minimumBookingNoticeMinutes,
    normalizeGuestEmails,
    normalizeAvailabilitySlots,
    readGuestEmails,
    requireCanonicalBookingProof,
    slotMeetsBookingNotice,
    supportedTimezones,
    timezoneLabel,
    validateKey,
    validatePaymentMethodId,
  }

  if (isCommonJs) {
    module.exports = api
    return
  }
  global.StartersPaidCallBrandPayment = api
})(typeof window !== 'undefined' ? window : globalThis)
