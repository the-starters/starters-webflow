/**
 * Canonical Paid Call dashboard recovery commands.
 *
 * Booking recovery stays behind Xano ownership and idempotency checks. Card
 * setup is delegated to the shared payment client; modal ownership must remain
 * current before a verified default can trigger booking recovery.
 */
;(function (global) {
  'use strict'

  const isCommonJs =
    typeof module !== 'undefined' && typeof module.exports !== 'undefined'
  const XANO_SCHEDULING_BASE =
    'https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd'
  const PAYMENT_ACTION_PATH = '/brand/booking/payment-action/v3'
  const PAYMENT_METHOD_REPLACE_PATH =
    '/brand/booking/payment-method-replace/v3'

  function clean(value) {
    return String(value == null ? '' : value).trim()
  }

  /* P9 (W5) 3DS approve opening. Lockstep with the #2916 server gate and the
     other Paid parity switches in dashboard-call-actions.js: the control and
     the payment-action/v3 call are offered only for `data_environment` values
     listed here. Opened 2026-10-13, JP 1a, after #1462 Test journey proof. */
  const PAYMENT_ACTION_OPEN_ENVIRONMENTS = ['test', 'production']

  function paymentActionEnvironmentOpen(booking) {
    const environment = clean(booking && booking.data_environment).toLowerCase()
    return PAYMENT_ACTION_OPEN_ENVIRONMENTS.includes(environment) &&
      clean(booking && booking.payment_environment).toLowerCase() ===
        (environment === 'test' ? 'test' : 'live')
  }

  function paidBooking(booking) {
    const value = booking && (
      booking.is_paid != null ? booking.is_paid : booking.paid_meeting
    )
    return value === true || value === 1 || clean(value).toLowerCase() === 'true'
  }

  function paymentActionNow(booking) {
    const actions = global.StartersDashboardCallActions
    try {
      const reference = actions && typeof actions.canonicalNow === 'function'
        ? actions.canonicalNow(booking) : null
      return Number.isFinite(reference) && reference > 0 ? reference : null
    } catch (_error) { return null }
  }

  function normalizeTimestamp(value) {
    const timestamp = Number(value)
    if (Number.isFinite(timestamp)) {
      if (timestamp === 0) return timestamp
      return Math.abs(timestamp) < 1e12 ? timestamp * 1000 : timestamp
    }
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : Number.NaN
  }

  function paymentActionStart(booking) {
    const status = clean(booking && booking.status).toLowerCase()
    return normalizeTimestamp(booking && booking[status === 'rescheduled' ? 'start_old' : 'start'])
  }

  // P9 review 2026-10-06: approve only on a live call before start (JP A=1a:
  // after start the call runs with no charge, so no new hold is placed).
  function canRequestPaymentAction(role, booking) {
    const start = paymentActionStart(booking)
    const now = paymentActionNow(booking)
    return (
      role === 'brand' &&
      paymentActionEnvironmentOpen(booking) &&
      ['confirmed', 'rescheduled'].includes(clean(booking && booking.status).toLowerCase()) &&
      now != null && Number.isFinite(start) && start > now &&
      paidBooking(booking) &&
      clean(booking && booking.booking_id) !== '' &&
      clean(booking && booking.payment_status).toLowerCase() ===
        'auth_required' &&
      ['test', 'live'].includes(
        clean(booking && booking.payment_environment).toLowerCase(),
      )
    )
  }

  // The declined payment was released, but the card change did not finish. Only a
  // call that is still open qualifies: a cancelled call also ends in this state.
  function releasedPaymentOpen(booking) {
    const start = normalizeTimestamp(booking && booking.start)
    const now = paymentActionNow(booking)
    return (
      clean(booking && booking.payment_status).toLowerCase() === 'intent_cancelled' &&
      ['confirmed', 'rescheduled'].includes(clean(booking && booking.status).toLowerCase()) &&
      now != null && Number.isFinite(start) && start > now
    )
  }

  function canReplacePaymentMethod(role, booking) {
    return (
      role === 'brand' &&
      Boolean(booking && booking.paid_meeting) &&
      clean(booking && booking.booking_id) !== '' &&
      (releasedPaymentOpen(booking) ||
        [
          'card_or_payment_declined',
          'insufficient_funds',
          'lost_or_stolen_card',
          'expired_card',
          'payment_intent_confirm_expired',
        ].includes(clean(booking && booking.payment_status).toLowerCase())) &&
      ['test', 'live'].includes(
        clean(booking && booking.payment_environment).toLowerCase(),
      )
    )
  }

  function validPaymentMethodId(value) {
    return /^pm_[A-Za-z0-9_]{1,125}$/.test(clean(value))
  }

  function validReplacementKey(value) {
    const key = clean(value)
    return (
      key.length <= 128 &&
      /^dashboard-payment-replace:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        key,
      )
    )
  }

  function createReplacementKey() {
    const randomUUID = global.crypto && global.crypto.randomUUID
    if (typeof randomUUID !== 'function') return ''
    const key =
      'dashboard-payment-replace:' + randomUUID.call(global.crypto)
    return validReplacementKey(key) ? key : ''
  }

  const CHANGE_CARD_ERROR = 'Your payment methods could not be opened. Please try again.'
  const APPROVE_PAYMENT_ERROR = 'Your payment could not be approved. Please try again.'

  async function canonicalPost(path, payload) {
    if (typeof global.xanoAuthFetch !== 'function') {
      throw new Error('Scheduling authentication bridge unavailable')
    }
    const response = await global.xanoAuthFetch(
      XANO_SCHEDULING_BASE + path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    )
    const body = await response.json().catch(function () {
      return null
    })
    if (!response.ok || !body) {
      throw Object.assign(new Error('The payment request failed'), { path, status: response.status })
    }
    return body
  }

  async function getPaymentAction(role, booking) {
    if (!canRequestPaymentAction(role, booking)) return null
    const bookingId = clean(booking.booking_id)
    const result = await canonicalPost(PAYMENT_ACTION_PATH, {
      booking_id: bookingId,
    })
    if (clean(booking.booking_id) !== bookingId) return null
    if (
      clean(result.booking_id) !== bookingId ||
      clean(result.payment_status).toLowerCase() !== 'auth_required' ||
      clean(result.client_secret) === ''
    ) {
      throw new Error('Canonical payment action response is invalid')
    }
    return result
  }

  // P9: Stripe asked the Brand to confirm the hold (3DS). The canonical route
  // returns the client secret only for the owning Brand while the
  // PaymentIntent still requires action; Stripe.js shows the bank step. The
  // booking state moves only through the Stripe webhook, never from here.
  async function approvePayment(role, booking, stripe, isCurrent) {
    if (
      !stripe ||
      (typeof stripe.handleNextAction !== 'function' &&
        typeof stripe.confirmCardPayment !== 'function')
    ) {
      throw new Error('Payment approval client unavailable')
    }
    const bookingId = clean(booking && booking.booking_id)
    const action = await getPaymentAction(role, booking)
    if (!action) return null
    // The route may answer after start or after the modal changes. Keep the
    // bound row and captured identity, then recheck before either bank step.
    if (clean(booking.booking_id) !== bookingId ||
      !canRequestPaymentAction(role, booking) ||
      (typeof isCurrent === 'function' && !isCurrent())) return null
    // #2916 (P9 A, 2026-10-09): #69 confirms off-session, so 3DS usually ends in
    // requires_payment_method + authentication_required. That PaymentIntent is
    // confirmed on-session with the same saved card; requires_action uses the
    // bank step directly.
    const providerStatus = clean(action.provider_status).toLowerCase()
    const paymentMethod = clean(action.payment_method)
    let result
    if (providerStatus === 'requires_payment_method') {
      if (!paymentMethod || typeof stripe.confirmCardPayment !== 'function') {
        throw new Error('Payment approval client unavailable')
      }
      result = await stripe.confirmCardPayment(action.client_secret, { payment_method: paymentMethod })
    } else if (providerStatus === 'requires_action') {
      if (typeof stripe.handleNextAction !== 'function') {
        throw new Error('Payment approval client unavailable')
      }
      result = await stripe.handleNextAction({ clientSecret: action.client_secret })
    } else {
      throw new Error('Canonical payment action response is invalid')
    }
    if (!result || result.error) {
      throw new Error('Payment approval did not complete')
    }
    const status = clean(result.paymentIntent && result.paymentIntent.status)
    if (!['requires_capture', 'processing'].includes(status)) {
      throw new Error('Payment approval ended in an unexpected state')
    }
    return status
  }

  async function replacePaymentMethod(
    role,
    booking,
    paymentMethodId,
    idempotencyKey,
  ) {
    const key = clean(idempotencyKey)
    if (
      !canReplacePaymentMethod(role, booking) ||
      !validPaymentMethodId(paymentMethodId) ||
      !validReplacementKey(key)
    ) return null
    return postPaymentMethodReplacement(clean(booking.booking_id), clean(paymentMethodId), key)
  }

  async function postPaymentMethodReplacement(bookingId, methodId, key) {
    const result = await canonicalPost(PAYMENT_METHOD_REPLACE_PATH, {
      booking_id: bookingId,
      payment_method_id: methodId,
      idempotency_key: key,
    })
    const recovery = result && result.payment_recovery
    if (
      !recovery ||
      clean(recovery.booking_id) !== bookingId ||
      clean(recovery.payment_status) === ''
    ) {
      throw new Error('Canonical payment replacement response is invalid')
    }
    return result
  }

  function createCardReplacementAttempt(role, booking, paymentMethodId, isCurrent) {
    if (!canReplacePaymentMethod(role, booking) || !validPaymentMethodId(paymentMethodId) ||
        typeof isCurrent !== 'function') throw new Error('A current Brand payment recovery context is required')
    const bookingId = clean(booking.booking_id)
    const methodId = clean(paymentMethodId)
    const key = createReplacementKey()
    if (!key) throw new Error('Payment replacement identity is unavailable')
    let pending = null
    let result = null
    return {
      run: function () {
        if (!isCurrent()) return Promise.reject(new Error('Payment recovery context changed'))
        if (result) return Promise.resolve(result)
        if (pending) return pending
        pending = postPaymentMethodReplacement(bookingId, methodId, key).then(function (response) {
          result = response
          if (!isCurrent()) throw new Error('Payment recovery context changed')
          return response
        }).finally(function () { pending = null })
        return pending
      },
    }
  }

  const wiredDocuments = new WeakSet()
  const paymentOwners = new WeakMap()
  const approvedPaymentSnapshots = new Map()
  function invalidateModal(modal) { paymentOwners.get(modal)?.() }

  function paymentApprovalSnapshot(booking) {
    return JSON.stringify([booking.booking_id, booking.payment_intent,
      booking.payment_revision, booking.lifecycle_revision,
      booking.data_environment, booking.payment_environment])
  }
  function approvalAwaitingProjection(booking) {
    const bookingId = clean(booking && booking.booking_id)
    const snapshot = approvedPaymentSnapshots.get(bookingId)
    if (!snapshot) return false
    if (snapshot !== paymentApprovalSnapshot(booking) ||
        (clean(booking.payment_status).toLowerCase() !== 'auth_required' &&
         clean(booking.payment_reconciliation_status).toLowerCase() === 'reconciled')) {
      approvedPaymentSnapshots.delete(bookingId)
      return false
    }
    return true
  }

  // Stripe success precedes the authoritative webhook projection. Retry only
  // canonical reads, at most eight times over a 100-second delay schedule.
  // The saved normal receipt-worker cadence can take up to 80 seconds.
  // Each read retains the dashboard's existing request timeout.
  const APPROVAL_REFRESH_DELAYS_MS = [0, 1000, 3000, 6000, 10000, 20000, 30000, 30000]
  async function refreshApprovedPayment(settings, modal, isCurrent, waitForRefresh) {
    for (const delay of APPROVAL_REFRESH_DELAYS_MS) {
      if (!isCurrent()) return false
      if (delay) await waitForRefresh(delay)
      if (!isCurrent()) return false
      try {
        const refreshed = await settings.restart()
        if (!isCurrent()) return false
        const booking = settings.getBooking(modal)
        if (refreshed === true &&
            clean(booking.payment_status).toLowerCase() !== 'auth_required' &&
            clean(booking.payment_reconciliation_status).toLowerCase() === 'reconciled') return true
      } catch (error) {
        // The bank step already succeeded. A read failure must not ask the
        // Brand to repeat it or invoke another payment command.
        if (typeof console !== 'undefined') console.warn('Payment approval refresh failed:', error?.message || error)
      }
    }
    return false
  }
  let managementReady = false
  function canManageCards(role, booking) {
    return managementReady && canReplacePaymentMethod(role, booking)
  }
  function canApprovePayment(role, booking) {
    return managementReady && canRequestPaymentAction(role, booking) && !approvalAwaitingProjection(booking)
  }

  async function loadPaymentClient(document) {
    const valid = client => client && ['getReadiness', 'installSavedCardPicker', 'installCardSetupForm', 'stripeForPaymentEnvironment']
      .every(name => typeof client[name] === 'function')
    if (valid(global.StartersPaidCallBrandPayment)) return global.StartersPaidCallBrandPayment
    return new Promise(function (resolve, reject) {
      let script = document.querySelector('script[data-dashboard-payment-client]')
      if (!script) {
        script = document.createElement('script')
        script.src = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/paid-call-brand-payment.js'
        script.setAttribute('data-dashboard-payment-client', '')
        script.defer = true
        document.head.appendChild(script)
      }
      function finish() {
        const client = global.StartersPaidCallBrandPayment
        if (valid(client)) resolve(client)
        else reject(new Error('Payment form client unavailable'))
      }
      script.addEventListener('load', finish, { once: true })
      script.addEventListener('error', finish, { once: true })
      global.setTimeout(finish, 10000)
    })
  }

  async function wire(options) {
    const settings = options || {}
    const document = settings.document || global.document
    if (settings.role !== 'brand' || !document || typeof settings.getBooking !== 'function') return false
    if (wiredDocuments.has(document)) return true
    let client
    try { client = await loadPaymentClient(document) } catch (error) { return false }
    if (wiredDocuments.has(document)) return true
    wiredDocuments.add(document)
    managementReady = true
    let active = null
    let opening = false
    let selecting = false
    let approving = false
    function paintAdd(context) {
      context.modal.querySelectorAll?.('[popup-stripe-card-open], [payment-action-btn="add-card"]').forEach(control => {
        control.setAttribute('aria-disabled', String(selecting || context.adding))
        control.querySelectorAll('button').forEach(button => { button.disabled = selecting || context.adding })
      })
    }
    document.addEventListener('close', event => {
      invalidateModal(event.target)
      // The authored booking root can be a DIV inside the native dialog.
      event.target?.querySelectorAll?.('[popup-booking-info]').forEach(invalidateModal)
    }, true)
    document.addEventListener('click', async function (event) {
      const close = event.target?.closest?.('[data-modal-close], [booking-popup-info-close], [booking-action-btn="switch-close"], [booking-card-action-btn="switch-close"]')
      if (close) invalidateModal(close.closest('[popup-booking-info]'))
      const target = event.target && event.target.closest
        ? event.target.closest('[payment-action-btn], [popup-stripe-card-open]') : null
      if (!target) return
      const action = target.getAttribute('payment-action-btn')
      if (action === 'approve-payment') {
        const modal = target.closest('[popup-booking-info]')
        const booking = modal && settings.getBooking(modal)
        if (!modal || !canApprovePayment(settings.role, booking)) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (approving) return
        approving = true
        target.setAttribute('aria-disabled', 'true')
        const bookingId = clean(booking.booking_id)
        const approvalSnapshot = paymentApprovalSnapshot(booking)
        invalidateModal(modal)
        let valid = true
        let cancelRefreshWait = null
        const invalidate = () => {
          valid = false
          cancelRefreshWait?.()
        }
        paymentOwners.set(modal, invalidate)
        const isCurrent = () => {
          const dialog = modal.closest?.('dialog')
          return valid && paymentOwners.get(modal) === invalidate &&
            (!('open' in modal) || modal.open) && (!dialog || dialog.open === true) &&
            settings.getBooking(modal) === booking && clean(booking.booking_id) === bookingId
        }
        // Canonical reads replace row objects. After the bank step, retain
        // modal and booking identity without requiring the old row object.
        const isRefreshCurrent = () => {
          const current = settings.getBooking(modal)
          const dialog = modal.closest?.('dialog')
          return valid && paymentOwners.get(modal) === invalidate &&
            (!('open' in modal) || modal.open) && (!dialog || dialog.open === true) &&
            clean(current && current.booking_id) === bookingId && paidBooking(current) &&
            paymentActionEnvironmentOpen(current) &&
            paymentApprovalSnapshot(current) === approvalSnapshot
        }
        // Only the post-bank read delay can be cancelled. An unresolved bank
        // action keeps document-wide singleflight until its own settlement.
        const waitForRefresh = delay => new Promise(resolve => {
          let settled = false
          let timer
          const finish = () => {
            if (settled) return
            settled = true
            global.clearTimeout(timer)
            if (cancelRefreshWait === finish) cancelRefreshWait = null
            resolve()
          }
          cancelRefreshWait = finish
          timer = global.setTimeout(finish, delay)
          if (!isRefreshCurrent()) finish()
        })
        try {
          if (!isCurrent()) return
          const stripe = await client.stripeForPaymentEnvironment(booking.payment_environment)
          if (!isCurrent() || !canRequestPaymentAction(settings.role, booking)) return
          const approved = await approvePayment(settings.role, booking, stripe, isCurrent)
          if (approved) {
            // Keep this exact successful bank action suppressed even if its
            // modal closes or its finite read budget expires. A new payment
            // identity/revision clears the latch; no canonical state is faked.
            approvedPaymentSnapshots.set(bookingId, approvalSnapshot)
            if (isRefreshCurrent()) {
              target.hidden = true
              if (target.style) target.style.display = 'none'
              if (typeof settings.restart === 'function') await refreshApprovedPayment(settings, modal, isRefreshCurrent, waitForRefresh)
            }
          }
        } catch (error) {
          // Internal errors can carry route paths; keep them for support only.
          if (typeof console !== 'undefined') console.warn('Approve payment failed:', error?.message || error)
          const actions = global.StartersDashboardCallActions
          if (isCurrent() && actions && typeof actions.showActionError === 'function') {
            const content = modal.querySelector('[booking-popup-content="base"]') || modal
            actions.showActionError(content, APPROVE_PAYMENT_ERROR)
          }
        } finally {
          valid = false
          approving = false
          if (paymentOwners.get(modal) === invalidate) {
            paymentOwners.delete(modal)
            target.setAttribute('aria-disabled', String(approvalAwaitingProjection(settings.getBooking(modal))))
          }
        }
        return
      }
      const add = action === 'add-card' || target.hasAttribute('popup-stripe-card-open')
      if (!add && !['change-card', 'change-card-v2'].includes(action)) return
      const modal = target.closest('[popup-booking-info]')
      const booking = modal && settings.getBooking(modal)
      if (!modal || !canManageCards(settings.role, booking)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (opening || selecting || (active?.isCurrent() && active.adding)) return
      const actions = global.StartersDashboardCallActions
      if (!actions || typeof actions.switchPopupContent !== 'function') return
      opening = true
      try {
        if (!active || !active.picker || !active.isCurrent() || active.bookingId !== booking.booking_id) {
          if (active) active.invalidate()
          const context = { modal, bookingId: booking.booking_id, attempts: new Map(), adding: false }
          let valid = true
          let observer
          context.invalidate = () => {
            valid = false
            observer?.disconnect()
            context.picker?.dispose()
            context.form?.dispose()
            context.adding = false
            paintAdd(context)
          }
          paymentOwners.set(modal, context.invalidate)
          if (typeof global.MutationObserver === 'function') {
            observer = new global.MutationObserver(records => {
              if (records.some(record => record.attributeName === 'open' ||
                  (record.attributeName === 'data-booking-id' && record.oldValue !== modal.getAttribute('data-booking-id')))) context.invalidate()
            })
            observer.observe(modal, { attributes: true, attributeOldValue: true, attributeFilter: ['open', 'data-booking-id'] })
          }
          context.isCurrent = () => valid && active === context &&
            (!('open' in modal) || modal.open) &&
            clean(settings.getBooking(modal)?.booking_id) === clean(context.bookingId) &&
            canReplacePaymentMethod(settings.role, settings.getBooking(modal))
          active = context
          const readiness = await client.getReadiness()
          if (!context.isCurrent()) return
          if (readiness.environment !== booking.payment_environment) throw new Error('Payment environment changed')
          const panel = modal.querySelector('[booking-popup-content="payment-methods"]')
          context.picker = client.installSavedCardPicker(panel, {
            environment: readiness.environment, isCurrent: () => context.isCurrent() && !context.adding,
            acquire: () => {
              if (selecting || opening || context.adding || !context.isCurrent()) return false
              selecting = true
              paintAdd(context)
              return true
            },
            release: () => { selecting = false; if (active) paintAdd(active) },
            onSaved: async function (methodId) {
              if (!context.attempts.has(methodId)) context.attempts.set(methodId,
                createCardReplacementAttempt(settings.role, settings.getBooking(modal), methodId, context.isCurrent))
              await context.attempts.get(methodId).run()
              if (!context.isCurrent()) return
              actions.switchPopupContent(modal, 'base')
              if (typeof settings.restart === 'function') await settings.restart()
            },
          })
        }
        const context = active
        actions.switchPopupContent(modal, 'payment-methods')
        if (!add) { await context.picker.load(); return }
        const cardModal = document.querySelector('[popup-stripe-card]')
        context.adding = true
        paintAdd(context)
        const stripe = await client.stripeForPaymentEnvironment(booking.payment_environment)
        if (!context.isCurrent()) return
        context.form?.dispose()
        const finishAdd = () => { context.adding = false; paintAdd(context) }
        cardModal.addEventListener('close', finishAdd, { once: true })
        context.form = client.installCardSetupForm(cardModal, {
          stripe, environment: booking.payment_environment, isCurrent: context.isCurrent,
          onBack: () => { finishAdd(); cardModal.close(); context.picker.load() },
          onSaved: async () => { finishAdd(); cardModal.close(); await context.picker.load({ selectDefault: true }) },
        })
        cardModal.showModal()
      } catch (error) {
        if (active) { active.adding = false; paintAdd(active) }
        // Internal errors can carry route paths; keep them for support only.
        if (typeof console !== 'undefined') console.warn('Change card failed:', error?.message || error)
        if (active && active.isCurrent() && typeof actions.showActionError === 'function') {
          const content = modal.querySelector('[booking-popup-content="base"]') || modal
          actions.showActionError(content, CHANGE_CARD_ERROR)
        }
      } finally { opening = false }
    }, true)
    if (typeof settings.onAvailable === 'function') settings.onAvailable()
    return true
  }

  const api = {
    invalidateModal,
    approvePayment,
    canApprovePayment,
    PAYMENT_ACTION_OPEN_ENVIRONMENTS,
    canReplacePaymentMethod,
    canRequestPaymentAction,
    canManageCards,
    createReplacementKey,
    createCardReplacementAttempt,
    getPaymentAction,
    replacePaymentMethod,
    validPaymentMethodId,
    validReplacementKey,
    wire,
  }
  if (isCommonJs) module.exports = api
  else global.StartersDashboardCallPayment = api
})(typeof window === 'undefined' ? globalThis : window)
