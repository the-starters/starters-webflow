/**
 * Starter Dashboard 3.0 — Stripe Connect status and callback controller.
 *
 * Xano reconciles Stripe-authoritative state into freelancers_v3. Webflow owns
 * the state markup, source button component, and styling; this module selects
 * authored states, handles Connect and callback redirects, and requests
 * provider-verified Dashboard access. Connected accounts leave the Action
 * Items list. The Starters support team owns disconnect requests.
 * Every Xano call is Bearer-authenticated: the active
 * Memberstack session is traded for a Xano token and the server derives the
 * member identity from that token, so no client-supplied member id is trusted.
 *
 * Designer wiring:
 *   data-stripe-connect-element="root|loading|disconnected|incomplete|
 *   ready|review|error"
 *   data-stripe-connect-action="start|refresh|earnings|dashboard"
 *   data-stripe-connect-earnings-state="disconnected|ready"
 */
;(function (global) {
  'use strict'

  const isCommonJs =
    typeof module !== 'undefined' && typeof module.exports !== 'undefined'
  if (!isCommonJs) {
    if (global.__startersStripeConnectBooted) return
    global.__startersStripeConnectBooted = true
  }

  const XANO_BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:KZf7nFnk'
  const XANO_AUTH_BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:g1vmSLWh'
  const TRADE_TOKEN_PATH = '/auth/trade-token/v3'
  const STATUS_PATH = '/stripe_connect/status/v3'
  const START_PATH = '/stripe_connect/start/v3'
  const DASHBOARD_ACCESS_PATH = '/stripe_connect/dashboard/v3'
  const DISCONNECT_PATH = '/stripe_connect/disconnect/v3'
  const EXCHANGE_PATH = '/stripe_connect/oauth_exchange/v3'
  const RETURN_CHANNEL_NAME = 'starters-stripe-connect-return'
  const DASHBOARD_PATH = '/starter-dashboard'
  // The React app starts Connect with its own return address. Stripe still
  // redirects to this Webflow callback page, and oauth_exchange returns the
  // stored return address. Only these exact addresses are followed, and only
  // from the production callback page.
  const APP_DASHBOARD_RETURN_URL = 'https://app.thestarters.com/starter-dashboard'
  // The app opens Stripe in a new tab from these pages and keeps the first
  // tab open, so a completed callback tab closes itself and goes to the
  // address only if the browser keeps it open. Any other mode goes to the
  // address at once, because only its query tells the app about the refusal.
  const APP_NEW_TAB_RETURN_URLS = [
    'https://app.thestarters.com/build-profile/consult',
    'https://app.thestarters.com/build-profile/full-profile',
    'https://app.thestarters.com/starter-edit-profile',
  ]
  const APP_RETURN_URLS = [APP_DASHBOARD_RETURN_URL].concat(
    APP_NEW_TAB_RETURN_URLS,
  )
  const APP_RETURN_CALLBACK_ORIGINS = [
    'https://thestarters.com',
    'https://www.thestarters.com',
  ]
  // Kaeser 2026-11-18: written by v3/onboarding-v2-stripe.js when Build
  // Profile opens the Stripe tab. The callback then closes that tab so the
  // Starter is back on Build Profile, instead of landing on the dashboard.
  const ORIGIN_KEY = 'starters:stripe-connect-origin:v1'
  const ORIGIN_PATHS = new Set([
    '/build-profile/full-profile-test',
    '/build-profile/consult-test',
    '/build-profile/full-profile',
    '/build-profile/consult',
  ])

  function clearStripeOrigin() {
    try {
      global.localStorage.removeItem(ORIGIN_KEY)
    } catch (_error) {
      // Storage blocked: there is no marker to clear.
    }
  }

  /** Reads and clears the Build Profile origin marker; null when absent, expired or not allowed. */
  function takeStripeOrigin(now) {
    let raw = null
    try {
      raw = global.localStorage.getItem(ORIGIN_KEY)
      global.localStorage.removeItem(ORIGIN_KEY)
    } catch (_error) {
      return null
    }
    if (!raw) return null
    try {
      const marker = JSON.parse(raw)
      const at = typeof now === 'number' ? now : Date.now()
      if (!marker || !ORIGIN_PATHS.has(marker.path) || !(Number(marker.exp) > at)) return null
      return marker.path
    } catch (_error) {
      return null
    }
  }
  const CALLBACK_PATH = '/stripe-connect-callback'
  const CALLBACK_SEARCH_KEY = '__startersStripeCallbackSearch'
  const MEMBERSTACK_TIMEOUT_MS = 10000
  const OAUTH_STATE_MIN_LENGTH = 16
  const OAUTH_STATE_MAX_LENGTH = 128
  const IDEMPOTENCY_KEY_MAX_LENGTH = 128
  const RETURN_POLL_DELAYS_MS = [0, 750, 1500, 3000, 5000]
  const RETURN_REASON_STORAGE_KEY = 'starters.stripe-connect.return-reason.v1'
  const RETURN_REASON_TTL_MS = 5 * 60 * 1000
  const ELEMENT_ATTR = 'data-stripe-connect-element'
  const ACTION_ATTR = 'data-stripe-connect-action'
  const REASON_ATTR = 'data-stripe-connect-reason'
  const EARNINGS_STATE_ATTR = 'data-stripe-connect-earnings-state'
  const HERO_ACTION_ATTR = 'data-stripe-connect-hero-action'
  const PENDING_TABINDEX_ATTR = 'data-stripe-connect-pending-tabindex'
  const STATES = [
    'loading',
    'disconnected',
    'incomplete',
    'ready',
    'review',
    'error',
  ]
  const elementSelector = (name) =>
    '[' + ELEMENT_ATTR + '="' + name + '"]'
  const actionSelector = (name) => '[' + ACTION_ATTR + '="' + name + '"]'
  const canonicalConnectedByRoot = new WeakMap()
  const authoredErrorCopyByElement = new WeakMap()
  const ownershipReloadRequiredByRoot = new WeakSet()
  const dashboardAuthScopeByRoot = new WeakMap()
  const unresolvedConflictAuthScopes = new WeakSet()
  let conflictAuthGeneration = 0
  const MEMBER_SCOPE_CHANGED_CODE = 'member_scope_changed'
  const ACCOUNT_OWNER_CONFLICT_REASON = 'account_owner_conflict'
  const NO_RETURN_CONTEXT = Object.freeze({
    cleanReturnUrl: false,
    mode: '',
    pollForSettlement: false,
    reason: '',
    returnedFromStripe: false,
  })
  const RETAINED_ACCOUNT_OWNER_CONFLICT_CONTEXT = Object.freeze({
    cleanReturnUrl: false,
    mode: 'reconciliation_required',
    pollForSettlement: false,
    reason: ACCOUNT_OWNER_CONFLICT_REASON,
    returnedFromStripe: true,
  })
  const ACCOUNT_OWNER_CONFLICT_COPY = {
    button: 'Connect a different account',
    label: 'Stripe account already linked',
    message:
      'This Stripe account is already linked to another Starter profile. Use a different Stripe account or contact The Starters.',
  }

  function show(element, visible) {
    if (!element) return
    element.hidden = !visible
    element.style.display = visible ? '' : 'none'
  }

  function setView(root, view) {
    STATES.forEach(function (state) {
      show(root.querySelector(elementSelector(state)), state === view)
    })
    root.setAttribute('data-stripe-connect-status', view)
    root.setAttribute('data-stripe-connect-view', view)
  }

  function setErrorStateCopy(root, reason) {
    const errorState = root.querySelector(elementSelector('error'))
    if (!errorState) return
    const elements = {
      button: errorState.querySelector('.button_main-text'),
      label: errorState.querySelector('.label_text'),
      message: errorState.querySelector('.action-item_title'),
    }
    if (!authoredErrorCopyByElement.has(errorState)) {
      authoredErrorCopyByElement.set(errorState, {
        button: elements.button ? elements.button.textContent : '',
        label: elements.label ? elements.label.textContent : '',
        message: elements.message ? elements.message.textContent : '',
      })
    }
    const copy =
      reason === ACCOUNT_OWNER_CONFLICT_REASON
        ? ACCOUNT_OWNER_CONFLICT_COPY
        : authoredErrorCopyByElement.get(errorState)
    Object.keys(elements).forEach(function (key) {
      if (elements[key]) elements[key].textContent = copy[key]
    })
  }

  function renderRoots(roots, view, reason, canonicalConnected) {
    roots.forEach(function (root) {
      if (typeof canonicalConnected === 'boolean') {
        canonicalConnectedByRoot.set(root, canonicalConnected)
      }
      const publicReason =
        view === 'error' && reason === ACCOUNT_OWNER_CONFLICT_REASON
          ? ACCOUNT_OWNER_CONFLICT_REASON
          : ''
      if (publicReason) root.setAttribute(REASON_ATTR, publicReason)
      else root.removeAttribute(REASON_ATTR)
      setErrorStateCopy(root, publicReason)
      setView(root, view)
      show(root, canonicalConnectedByRoot.get(root) !== true)
    })
  }

  function ownershipReloadRequired(roots) {
    return roots.some(function (root) {
      return ownershipReloadRequiredByRoot.has(root)
    })
  }

  function dashboardAuthScopeForRoots(roots) {
    let scope = null
    for (const root of roots) {
      const candidate = dashboardAuthScopeByRoot.get(root)
      if (!candidate) return null
      if (scope && scope !== candidate) return null
      scope = candidate
    }
    return scope
  }

  function clearReturnReason(storage = returnReasonStorage()) {
    if (!storage) return false
    try {
      storage.removeItem(RETURN_REASON_STORAGE_KEY)
      return true
    } catch (_error) {
      return false
    }
  }

  function resetErrorRecoveryActions(roots) {
    roots.forEach(function (root) {
      const errorState = root.querySelector(elementSelector('error'))
      if (!errorState) return
      errorState
        .querySelectorAll(actionSelector('refresh'))
        .forEach(function (button) {
          setActionPending(button, false)
        })
    })
  }

  function failClosedOwnership(
    roots,
    earningsTiles = resolveEarningsTiles([]),
    action = 'session',
  ) {
    const alreadyRequired =
      roots.length > 0 &&
      roots.every(function (root) {
        return ownershipReloadRequiredByRoot.has(root)
      })
    roots.forEach(function (root) {
      ownershipReloadRequiredByRoot.add(root)
      canonicalConnectedByRoot.delete(root)
      const scope = dashboardAuthScopeByRoot.get(root)
      releaseConflictAuthScope(scope)
      dashboardAuthScopeByRoot.delete(root)
    })
    xanoTokenPromise = null
    clearReturnReason()
    cleanReturnMarker()
    resetErrorRecoveryActions(roots)
    if (!alreadyRequired) {
      renderRoots(roots, 'error')
      renderEarningsTiles(earningsTiles, 'error')
      emit('starterStripeConnectError', {
        action,
        message: 'Member session changed. Reload the page to continue.',
      })
    }
    return null
  }

  function reloadAfterOwnershipLoss(event, roots) {
    if (!ownershipReloadRequired(roots)) return false
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault()
    }
    if (global.location && typeof global.location.reload === 'function') {
      global.location.reload()
    }
    return true
  }

  function isAccountOwnerConflictRecovery(button, roots) {
    return roots.some(function (root) {
      if (root.getAttribute(REASON_ATTR) !== ACCOUNT_OWNER_CONFLICT_REASON) {
        return false
      }
      const errorState = root.querySelector(elementSelector('error'))
      return (
        errorState &&
        typeof errorState.contains === 'function' &&
        errorState.contains(button)
      )
    })
  }

  function isCanonicalStatus(status) {
    return Boolean(
      status &&
        typeof status === 'object' &&
        typeof status.connected === 'boolean' &&
        typeof status.charges_enabled === 'boolean' &&
        !(status.connected === false && status.charges_enabled === true),
    )
  }

  function isCanonicalDisconnectedStatus(status) {
    return isCanonicalStatus(status) && status.connected === false
  }

  function resolveDashboardView(status, returnContext = NO_RETURN_CONTEXT) {
    if (!isCanonicalStatus(status)) return 'error'
    if (isCanonicalDisconnectedStatus(status)) {
      if (returnContext.mode === 'reconciliation_required') return 'error'
      return 'disconnected'
    }
    if (status.requires_onboarding === true) return 'incomplete'
    if (status.charges_enabled === true) return 'ready'
    return status.requires_onboarding === false ? 'review' : 'incomplete'
  }

  function wait(ms) {
    return new Promise(function (resolve) {
      global.setTimeout(resolve, ms)
    })
  }

  async function waitForMemberstackDom(timeoutMs = MEMBERSTACK_TIMEOUT_MS) {
    if (
      global.$memberstackDom &&
      typeof global.$memberstackDom.getCurrentMember === 'function'
    ) {
      return global.$memberstackDom
    }

    return new Promise(function (resolve) {
      const startedAt = Date.now()
      const timer = global.setInterval(function () {
        if (
          global.$memberstackDom &&
          typeof global.$memberstackDom.getCurrentMember === 'function'
        ) {
          global.clearInterval(timer)
          resolve(global.$memberstackDom)
          return
        }
        if (Date.now() - startedAt >= timeoutMs) {
          global.clearInterval(timer)
          resolve(null)
        }
      }, 100)
    })
  }

  async function currentMemberId() {
    if (
      global.$memberstackDom &&
      typeof global.$memberstackDom.getCurrentMember === 'function'
    ) {
      const result = await global.$memberstackDom.getCurrentMember()
      const member = result && result.data
      if (member && member.id) return member.id
    }

    const memberstack = await waitForMemberstackDom()
    if (memberstack) {
      const result = await memberstack.getCurrentMember()
      const member = result && result.data
      if (member && member.id) return member.id
    }

    throw new Error('No logged-in Memberstack member')
  }

  async function initialMemberId() {
    if (global.memberReady && typeof global.memberReady.then === 'function') {
      const member = await global.memberReady
      if (member && member.id) return member.id
    }

    return currentMemberId()
  }

  function releaseConflictAuthScope(scope) {
    try {
      if (scope && typeof scope.release === 'function') scope.release()
    } catch (_error) {
      return
    }
  }

  function conflictAuthScopeIsCurrent(scope) {
    try {
      return Boolean(
        scope &&
          typeof scope.isActive === 'function' &&
          scope.isActive() &&
          scope.memberstack === global.$memberstackDom &&
          scope.expectedGeneration === conflictAuthGeneration,
      )
    } catch (_error) {
      return false
    }
  }

  function armConflictAuthScope(expectedMemberId, onInvalidated) {
    let memberstack = null
    const hasExpectedMember = expectedMemberId !== undefined
    try {
      memberstack = global.$memberstackDom
      if (
        (hasExpectedMember &&
          (typeof expectedMemberId !== 'string' || !expectedMemberId)) ||
        !memberstack ||
        typeof memberstack.getCurrentMember !== 'function' ||
        typeof memberstack.onAuthChange !== 'function'
      ) {
        return null
      }
    } catch (_error) {
      return null
    }

    const expectedGeneration = conflictAuthGeneration
    let active = true
    let subscription = null
    const scope = {
      expectedGeneration,
      expectedMemberId: hasExpectedMember ? expectedMemberId : '',
      isActive: function () {
        return active
      },
      memberstack,
      release: function () {
        unresolvedConflictAuthScopes.delete(scope)
        if (!active) return
        active = false
        if (!subscription) return
        const activeSubscription = subscription
        subscription = null
        try {
          activeSubscription.unsubscribe()
        } catch (_error) {
          return
        }
      },
    }

    try {
      const registered = memberstack.onAuthChange(function () {
        if (!active) return
        conflictAuthGeneration += 1
        xanoTokenPromise = null
        unresolvedConflictAuthScopes.delete(scope)
        if (typeof onInvalidated === 'function') onInvalidated()
      })
      if (
        !registered ||
        typeof registered !== 'object' ||
        typeof registered.unsubscribe !== 'function'
      ) {
        active = false
        return null
      }
      subscription = registered
    } catch (_error) {
      active = false
      return null
    }

    if (!conflictAuthScopeIsCurrent(scope)) {
      scope.release()
      return null
    }
    return scope
  }

  function retainedReturnContext(scope, fallback) {
    return conflictAuthScopeIsCurrent(scope) &&
      unresolvedConflictAuthScopes.has(scope)
      ? RETAINED_ACCOUNT_OWNER_CONFLICT_CONTEXT
      : fallback
  }

  async function conflictAuthScopeMemberId(scope) {
    try {
      if (!conflictAuthScopeIsCurrent(scope)) return ''
      const result = await scope.memberstack.getCurrentMember()
      const member = result && result.data
      if (!conflictAuthScopeIsCurrent(scope)) return ''
      return member && typeof member.id === 'string' ? member.id : ''
    } catch (_error) {
      return ''
    }
  }

  function memberScopeChangedError() {
    return Object.assign(new Error('Member session changed'), {
      code: MEMBER_SCOPE_CHANGED_CODE,
    })
  }

  async function requireCurrentMemberId(expectedMemberId) {
    let memberId = ''
    try {
      memberId = await currentMemberId()
    } catch (_error) {
      throw memberScopeChangedError()
    }
    if (!memberId || memberId !== expectedMemberId) {
      throw memberScopeChangedError()
    }
    return memberId
  }

  function requireConflictAuthScope(scope) {
    if (!conflictAuthScopeIsCurrent(scope)) throw memberScopeChangedError()
  }

  async function requireConflictAuthScopeMember(scope) {
    requireConflictAuthScope(scope)
    const memberId = await conflictAuthScopeMemberId(scope)
    requireConflictAuthScope(scope)
    if (!memberId || memberId !== scope.expectedMemberId) {
      throw memberScopeChangedError()
    }
    return memberId
  }

  let xanoTokenPromise = null

  async function tradeForXanoToken(forceRefresh) {
    if (typeof global.getXanoAuthToken === 'function') {
      const token = await global.getXanoAuthToken(
        forceRefresh ? { forceRefresh: true } : undefined,
      )
      if (!token) throw new Error('Shared Xano auth bridge returned no token')
      return token
    }
    let memberstack = global.$memberstackDom
    if (!memberstack || typeof memberstack.getMemberCookie !== 'function') {
      memberstack = await waitForMemberstackDom()
    }
    if (!memberstack || typeof memberstack.getMemberCookie !== 'function') {
      throw new Error('No logged-in Memberstack member')
    }
    const memberstackToken = await memberstack.getMemberCookie()
    if (!memberstackToken) throw new Error('No logged-in Memberstack member')

    const response = await global.fetch(
      XANO_AUTH_BASE +
        TRADE_TOKEN_PATH +
        '?token=' +
        encodeURIComponent(memberstackToken),
    )
    const data = await response.json().catch(function () {
      return null
    })
    if (!response.ok) throw new Error('Xano token trade failed')
    const token =
      typeof data === 'string'
        ? data
        : data && (data.authToken || data.token)
    if (!token) throw new Error('Xano token trade returned no token')
    return token
  }

  function xanoToken(forceRefresh) {
    if (forceRefresh) xanoTokenPromise = null
    if (!xanoTokenPromise) {
      xanoTokenPromise = tradeForXanoToken(forceRefresh).catch(function (error) {
        xanoTokenPromise = null
        throw error
      })
    }
    return xanoTokenPromise
  }

  async function post(
    path,
    payload,
    allowAuthRetry,
    forceAuthRefresh,
    authScope,
  ) {
    const retryOnAuthFailure = allowAuthRetry !== false
    if (authScope) {
      await requireConflictAuthScopeMember(authScope)
      requireConflictAuthScope(authScope)
    }
    const tokenPromise = xanoToken(forceAuthRefresh === true)
    const token = await tokenPromise
    if (authScope) {
      await requireConflictAuthScopeMember(authScope)
      requireConflictAuthScope(authScope)
    }
    const response = await global.fetch(XANO_BASE + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(payload),
    })
    if (authScope) {
      await requireConflictAuthScopeMember(authScope)
      requireConflictAuthScope(authScope)
    }
    if (response.status === 401 && retryOnAuthFailure) {
      if (xanoTokenPromise === tokenPromise) xanoTokenPromise = null
      return post(path, payload, false, true, authScope)
    }
    const data = await response.json().catch(function () {
      return null
    })
    if (authScope) {
      await requireConflictAuthScopeMember(authScope)
      requireConflictAuthScope(authScope)
    }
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

  function fetchStatus(authScope) {
    return post(STATUS_PATH, {}, true, false, authScope)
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
    if (!key || key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
      throw new Error('Unable to create a bounded idempotency key')
    }
    return key
  }

  function validOpaqueState(state) {
    return (
      typeof state === 'string' &&
      state.length >= OAUTH_STATE_MIN_LENGTH &&
      state.length <= OAUTH_STATE_MAX_LENGTH
    )
  }

  let connectStartAttemptKey = null
  let dashboardAttemptKey = null
  let disconnectAttemptKey = null

  function currentConnectStartAttemptKey() {
    if (!connectStartAttemptKey) {
      connectStartAttemptKey = createAttemptKey('connect-start')
    }
    return connectStartAttemptKey
  }

  function clearConnectStartAttemptKey() {
    connectStartAttemptKey = null
  }

  function currentDashboardAttemptKey() {
    if (!dashboardAttemptKey) {
      dashboardAttemptKey = createAttemptKey('connect-dashboard')
    }
    return dashboardAttemptKey
  }

  function clearDashboardAttemptKey() {
    dashboardAttemptKey = null
  }

  function currentDisconnectAttemptKey() {
    if (!disconnectAttemptKey) {
      disconnectAttemptKey = createAttemptKey('connect-disconnect')
    }
    return disconnectAttemptKey
  }

  function clearDisconnectAttemptKey() {
    disconnectAttemptKey = null
  }

  function shouldRetainConnectStartKey(error) {
    if (!error || typeof error.status !== 'number') return true
    return (
      error.status === 408 ||
      error.status === 409 ||
      error.status === 429 ||
      error.status >= 500
    )
  }

  function shouldRetainDisconnectKey(error) {
    return shouldRetainConnectStartKey(error)
  }

  function shouldRetainDashboardKey(error) {
    return shouldRetainConnectStartKey(error)
  }

  function startConnect(returnUrl, idempotencyKey, authScope) {
    const callbackUrl = new URL(CALLBACK_PATH, new URL(returnUrl).origin).toString()
    const payload = {
      return_url: returnUrl,
      callback_url: callbackUrl,
    }
    const attemptKey = idempotencyKey || createAttemptKey('connect-start')
    if (!attemptKey || attemptKey.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
      throw new Error('Stripe Connect idempotency key is invalid')
    }
    payload.idempotency_key = attemptKey
    return post(START_PATH, payload, true, false, authScope)
  }

  function dashboardAccess(idempotencyKey, authScope) {
    if (!idempotencyKey || idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
      throw new Error('Stripe Dashboard idempotency key is invalid')
    }
    return post(
      DASHBOARD_ACCESS_PATH,
      { idempotency_key: idempotencyKey },
      true,
      false,
      authScope,
    )
  }

  function disconnectConnect(idempotencyKey, authScope) {
    if (!idempotencyKey || idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
      throw new Error('Stripe disconnect idempotency key is invalid')
    }
    return post(
      DISCONNECT_PATH,
      { idempotency_key: idempotencyKey },
      true,
      false,
      authScope,
    )
  }

  function exchangeCode(code, state, authScope) {
    return post(EXCHANGE_PATH, { code, state }, false, false, authScope)
  }

  function resolveExchangeMode(result) {
    if (!result || typeof result !== 'object') {
      throw new Error('Stripe Connect exchange returned no result')
    }
    const mode = result.mode || (result.connected === true ? 'completed' : '')
    if (
      mode !== 'completed' &&
      mode !== 'reconciliation_required' &&
      mode !== 'restart_required'
    ) {
      throw new Error('Stripe Connect exchange returned an unknown mode')
    }
    if (mode === 'completed' && result.connected !== true) {
      throw new Error('Stripe Connect exchange did not connect the account')
    }
    return mode
  }

  function resolveExchangeOutcome(result) {
    const mode = resolveExchangeMode(result)
    return {
      mode,
      reason:
        mode === 'reconciliation_required' &&
        result.reason === ACCOUNT_OWNER_CONFLICT_REASON
          ? ACCOUNT_OWNER_CONFLICT_REASON
          : '',
    }
  }

  function resolveAppReturnUrl(result, callbackOrigin) {
    if (!result || typeof result !== 'object') return ''
    if (APP_RETURN_CALLBACK_ORIGINS.indexOf(callbackOrigin) === -1) return ''
    return APP_RETURN_URLS.indexOf(result.return_url) === -1
      ? ''
      : result.return_url
  }

  function isStripeUrl(value) {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' && url.hostname === 'connect.stripe.com'
    } catch (error) {
      return false
    }
  }

  function resolveDashboardDestination(result) {
    if (!result || typeof result !== 'object' || result.connected !== true) {
      throw new Error('Stripe Dashboard access did not confirm a connection')
    }
    if (result.mode !== 'full' && result.mode !== 'express') {
      throw new Error('Stripe Dashboard access returned an unknown mode')
    }
    if (
      typeof result.account_id !== 'string' ||
      !/^acct_[A-Za-z0-9]+$/.test(result.account_id)
    ) {
      throw new Error('Stripe Dashboard access returned an invalid account')
    }
    try {
      const url = new URL(result.url)
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        url.hash
      ) {
        throw new Error('Stripe Dashboard access returned an invalid URL')
      }
      if (result.mode === 'full') {
        if (
          url.hostname !== 'dashboard.stripe.com' ||
          url.pathname !== '/b/' + result.account_id ||
          url.search
        ) {
          throw new Error('Stripe Dashboard account URL did not match')
        }
      } else if (
        url.hostname !== 'connect.stripe.com' ||
        !url.pathname.startsWith('/express/' + result.account_id + '/') ||
        url.pathname === '/express/' + result.account_id + '/'
      ) {
        throw new Error('Stripe Express account URL did not match')
      }
      return url.toString()
    } catch (error) {
      if (error && /^Stripe /.test(error.message || '')) throw error
      throw new Error('Stripe Dashboard access returned an invalid URL')
    }
  }

  function isStripeDashboardUrl(value, mode, accountId) {
    try {
      resolveDashboardDestination({
        account_id: accountId,
        connected: true,
        mode,
        url: value,
      })
      return true
    } catch (_error) {
      return false
    }
  }

  function setActionPending(button, pending) {
    if (!button) return
    button.setAttribute('aria-busy', pending ? 'true' : 'false')
    button.style.pointerEvents = pending ? 'none' : ''
    if (button.classList) button.classList.toggle('is-disabled', pending)
    if ('disabled' in button) button.disabled = pending

    if (pending) {
      const tabindex = button.getAttribute('tabindex')
      button.setAttribute(
        PENDING_TABINDEX_ATTR,
        tabindex === null ? '' : tabindex,
      )
      button.setAttribute('aria-disabled', 'true')
      button.setAttribute('tabindex', '-1')
      return
    }

    const previousTabindex = button.getAttribute(PENDING_TABINDEX_ATTR)
    if (previousTabindex === '') button.removeAttribute('tabindex')
    else if (previousTabindex !== null) {
      button.setAttribute('tabindex', previousTabindex)
    }
    button.removeAttribute(PENDING_TABINDEX_ATTR)
    button.setAttribute('aria-disabled', 'false')
  }

  function setStartPending(button, connectTile, pending) {
    setActionPending(connectTile, pending)
    if (button !== connectTile) setActionPending(button, pending)
  }

  function createExclusiveRunner() {
    let actionPending = false
    function runExclusive(task, latchOnSuccess) {
      if (actionPending) return Promise.resolve(null)
      actionPending = true
      let result
      try {
        result = task()
      } catch (error) {
        actionPending = false
        return Promise.reject(error)
      }
      return Promise.resolve(result)
        .then(
          function (result) {
            if (!latchOnSuccess || result !== true) actionPending = false
            return result
          },
          function (error) {
            actionPending = false
            throw error
          },
        )
    }
    runExclusive.release = function () {
      actionPending = false
    }
    return runExclusive
  }

  function setEarningsAccess(elements, enabled) {
    elements.forEach(function (element) {
      element.setAttribute('aria-disabled', enabled ? 'false' : 'true')
      if (element.classList) element.classList.toggle('is-disabled', !enabled)

      if (enabled) {
        if (element.tagName === 'A') {
          element.setAttribute('href', '#')
          element.removeAttribute('target')
          element.removeAttribute('rel')
          element.removeAttribute('tabindex')
        } else {
          element.setAttribute('role', 'button')
          element.setAttribute('tabindex', '0')
        }
      } else {
        element.removeAttribute('href')
        element.removeAttribute('target')
        element.removeAttribute('rel')
        element.setAttribute('tabindex', '-1')
      }
    })
  }

  function setConnectAccess(element, enabled) {
    if (!element) return
    element.setAttribute('aria-disabled', enabled ? 'false' : 'true')
    if (element.classList) element.classList.toggle('is-disabled', !enabled)
    element.setAttribute('role', 'button')
    element.setAttribute('tabindex', enabled ? '0' : '-1')
  }

  function resolveEarningsTiles(elements) {
    const tiles = {
      all: elements,
      disconnected: elements.find(function (element) {
        return element.getAttribute(EARNINGS_STATE_ATTR) === 'disconnected'
      }),
      ready: elements.find(function (element) {
        return element.getAttribute(EARNINGS_STATE_ATTR) === 'ready'
      }),
    }

    // The live dashboard originally shipped two authored tiles with the same
    // action attribute. Preserve that markup contract while allowing explicit
    // state attributes on new installs.
    if (elements.length === 2) {
      if (!tiles.disconnected) {
        tiles.disconnected = elements.find(function (element) {
          return (
            !element.getAttribute(EARNINGS_STATE_ATTR) &&
            element !== tiles.ready
          )
        })
      }
      if (!tiles.ready) {
        tiles.ready = elements.find(function (element) {
          return (
            !element.getAttribute(EARNINGS_STATE_ATTR) &&
            element !== tiles.disconnected
          )
        })
      }
    } else if (
      elements.length === 1 &&
      !tiles.disconnected &&
      !tiles.ready
    ) {
      tiles.ready = elements[0]
    }

    tiles.primary = tiles.ready || tiles.disconnected

    return tiles
  }

  function setHeroTileCopy(tile, title, description) {
    if (!tile) return
    const titleElement = tile.querySelector('.dash-hero_button-title')
    const descriptionElement = tile.querySelector(
      '.dash-hero_button-description',
    )
    if (titleElement) titleElement.textContent = title
    if (descriptionElement) descriptionElement.textContent = description
    tile.setAttribute('aria-label', title + '. ' + description)
  }

  // A8 (2026-10-29): for a connected Starter the Action Item (with its Try Again) stays
  // hidden. A blocked pop-up sent no request, so the tile itself becomes the retry.
  // Request failures stay fail-closed, with copy that points to a reload.
  function heroTileState(view, reason, retry) {
    if (view === 'error' && retry && retry.popupBlocked && retry.action === 'dashboard') {
      return {
        action: 'dashboard',
        description: 'Allow pop-ups for this site, then click',
        enabled: true,
        title: 'Try Again',
      }
    }
    if (view === 'error' && retry && retry.reload) {
      return {
        action: 'none',
        description: 'Reload the page to try again',
        enabled: false,
        title: 'Stripe Unavailable',
      }
    }
    if (view === 'disconnected') {
      return {
        action: 'start',
        description: 'Connect Stripe',
        enabled: true,
        title: 'Get Paid',
      }
    }
    if (view === 'incomplete') {
      return {
        action: 'start',
        description: 'Finish Stripe onboarding',
        enabled: true,
        title: 'Complete Setup',
      }
    }
    if (view === 'review') {
      return {
        action: 'none',
        description: 'Stripe is reviewing your account',
        enabled: false,
        title: 'Under Review',
      }
    }
    if (view === 'ready') {
      return {
        action: 'dashboard',
        description: 'Payment history & payouts',
        enabled: true,
        title: 'Earnings',
      }
    }
    if (view === 'error') {
      return {
        action: 'none',
        description:
          reason === ACCOUNT_OWNER_CONFLICT_REASON
            ? 'Use Connect a different account above'
            : 'Use Try Again above',
        enabled: false,
        title: 'Stripe Unavailable',
      }
    }
    return {
      action: 'none',
      description: 'Loading account status',
      enabled: false,
      title: 'Checking Stripe',
    }
  }

  function renderEarningsTiles(tiles, view, reason, retry) {
    const primary = tiles.primary || tiles.ready || tiles.disconnected
    const state = heroTileState(view, reason, retry)
    tiles.popupRetry = Boolean(view === 'error' && retry && retry.popupBlocked)

    tiles.all.forEach(function (element) {
      show(element, false)
    })
    if (!primary) return

    primary.setAttribute(HERO_ACTION_ATTR, state.action)
    setHeroTileCopy(primary, state.title, state.description)
    setEarningsAccess([primary], state.enabled)
    show(primary, true)
  }

  function handleHeroTileActivation(element, event, keyboard, actions) {
    const action = element.getAttribute(HERO_ACTION_ATTR)
    if (action === 'start') {
      const handle = keyboard ? handleConnectKeydown : handleConnectClick
      return handle(element, event, actions.start)
    }
    if (action === 'dashboard') {
      const handle = keyboard ? handleEarningsKeydown : handleEarningsClick
      return handle(element, event, actions.dashboard)
    }
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault()
    }
    return false
  }

  function handleConnectClick(element, event, activate) {
    if (element.getAttribute('aria-disabled') === 'true') {
      event.preventDefault()
      return false
    }
    event.preventDefault()
    activate()
    return true
  }

  function handleConnectKeydown(element, event, activate) {
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') {
      return false
    }
    return handleConnectClick(element, event, activate)
  }

  function reserveStripeTab() {
    if (typeof global.open !== 'function') return null
    const stripeTab = global.open('about:blank', '_blank')
    if (!stripeTab) return null
    try {
      stripeTab.opener = null
      if (stripeTab.opener !== null) throw new Error('Unable to detach opener')
    } catch (_error) {
      closeStripeTab(stripeTab)
      return null
    }
    return stripeTab
  }

  function closeStripeTab(stripeTab) {
    if (!stripeTab || stripeTab.closed || typeof stripeTab.close !== 'function') {
      return
    }
    try {
      stripeTab.close()
    } catch (_error) {
      // A failed or already-detached popup needs no further recovery.
    }
  }

  function navigateStripeTab(stripeTab, url) {
    if (!stripeTab || stripeTab.closed) return false
    try {
      if (
        stripeTab.location &&
        typeof stripeTab.location.replace === 'function'
      ) {
        stripeTab.location.replace(url)
      } else {
        stripeTab.location = url
      }
      return true
    } catch (_error) {
      return false
    }
  }

  // type 'connected' (dashboard and Build Profile) or 'owner_conflict' (Build
  // Profile only, Kaeser 2026-11-26): the Build Profile tab cannot read this
  // tab's one-time conflict receipt, so it gets the public reason here.
  function signalStripeReturn(memberId, type) {
    if (
      !memberId ||
      typeof global.document === 'undefined' ||
      typeof global.BroadcastChannel !== 'function'
    ) {
      return false
    }
    let channel = null
    try {
      channel = new global.BroadcastChannel(RETURN_CHANNEL_NAME)
      channel.postMessage({ memberId: String(memberId), type: type || 'connected' })
      return true
    } catch (_error) {
      return false
    } finally {
      if (channel && typeof channel.close === 'function') channel.close()
    }
  }

  function watchStripeTabReturn(stripeTab, memberId, onReturn) {
    if (!stripeTab) return false
    const canWatchFocus =
      typeof global.addEventListener === 'function' &&
      typeof global.removeEventListener === 'function'
    const canWatchClosed =
      canWatchFocus &&
      typeof global.setInterval === 'function' &&
      typeof global.clearInterval === 'function'
    let returnChannel = null
    if (
      memberId &&
      typeof global.document !== 'undefined' &&
      typeof global.BroadcastChannel === 'function'
    ) {
      try {
        returnChannel = new global.BroadcastChannel(RETURN_CHANNEL_NAME)
      } catch (_error) {
        returnChannel = null
      }
    }
    if (!canWatchFocus && !canWatchClosed && !returnChannel) return false
    let settled = false
    let closedTimer = null
    let handleFocus = null
    const cleanup = function () {
      if (handleFocus) global.removeEventListener('focus', handleFocus)
      if (closedTimer !== null) {
        global.clearInterval(closedTimer)
        closedTimer = null
      }
      if (returnChannel) {
        returnChannel.onmessage = null
        if (typeof returnChannel.close === 'function') returnChannel.close()
        returnChannel = null
      }
    }
    const handleReturn = function (reason) {
      if (settled) return null
      settled = true
      cleanup()
      return Promise.resolve(reason).then(onReturn)
    }
    if (canWatchFocus) {
      handleFocus = function () {
        return handleReturn(stripeTab.closed ? 'closed' : 'focus')
      }
      global.addEventListener('focus', handleFocus)
    }
    if (returnChannel) {
      returnChannel.onmessage = function (event) {
        const message = event && event.data
        if (
          !message ||
          message.type !== 'connected' ||
          String(message.memberId || '') !== String(memberId)
        ) {
          return null
        }
        return handleReturn('callback')
      }
    }
    if (canWatchClosed) {
      closedTimer = global.setInterval(function () {
        if (stripeTab.closed) return handleReturn('closed')
        return null
      }, 500)
    }
    return {
      cancel: function () {
        if (settled) return
        settled = true
        cleanup()
      },
    }
  }

  function handleEarningsClick(element, event, activate) {
    if (element.getAttribute('aria-disabled') === 'true') {
      event.preventDefault()
      return false
    }
    // Always own the navigation. Webflow can attach a same-tab redirect to an
    // authored link even after target="_blank" is set, so relying on native
    // anchor behavior can replace the dashboard. Reserving the tab directly
    // keeps anchor and div tiles on the same proven path.
    event.preventDefault()
    activate()
    return true
  }

  function handleEarningsKeydown(element, event, activate) {
    if (element.tagName === 'A') return false
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') {
      return false
    }
    return handleEarningsClick(element, event, activate)
  }

  function openDashboardInNewTab(
    runExclusive,
    button,
    roots,
    memberId,
    earningsTiles = resolveEarningsTiles([]),
  ) {
    if (ownershipReloadRequired(roots)) return Promise.resolve(false)
    return runExclusive(async function () {
      if (ownershipReloadRequired(roots)) return false
      let failed = false
      const stripeTab = reserveStripeTab()
      if (!stripeTab) {
        renderRoots(roots, 'error')
        renderEarningsTiles(earningsTiles, 'error', '', { action: 'dashboard', popupBlocked: true })
        emit('starterStripeConnectError', {
          action: 'dashboard',
          message: 'Browser blocked the Stripe Dashboard tab',
        })
        return false
      }

      setActionPending(button, true)
      try {
        await requireCurrentMemberId(memberId)
        const authScope = dashboardAuthScopeForRoots(roots)
        if (ownershipReloadRequired(roots)) throw memberScopeChangedError()
        const result = await dashboardAccess(
          currentDashboardAttemptKey(),
          authScope,
        )
        if (authScope) requireConflictAuthScope(authScope)
        if (result.mode === 'disconnected' && result.connected === false) {
          clearDashboardAttemptKey()
          closeStripeTab(stripeTab)
          const refreshedStatus = await loadDashboardStatus(
            roots,
            NO_RETURN_CONTEXT,
            earningsTiles,
          )
          failed =
            !isCanonicalStatus(refreshedStatus) ||
            ownershipReloadRequired(roots)
          return false
        }
        const destination = resolveDashboardDestination(result)
        clearDashboardAttemptKey()
        if (authScope) requireConflictAuthScope(authScope)
        if (!navigateStripeTab(stripeTab, destination)) {
          throw new Error('Unable to open the connected Stripe account')
        }
        if (earningsTiles.popupRetry) renderEarningsTiles(earningsTiles, 'ready')
        emit('starterStripeConnectDashboard', { mode: result.mode || '' })
        return true
      } catch (error) {
        failed = true
        if (
          error.code === MEMBER_SCOPE_CHANGED_CODE ||
          ownershipReloadRequired(roots)
        ) {
          closeStripeTab(stripeTab)
          failClosedOwnership(roots, earningsTiles)
          return false
        }
        if (!shouldRetainDashboardKey(error)) clearDashboardAttemptKey()
        closeStripeTab(stripeTab)
        renderRoots(roots, 'error')
        renderEarningsTiles(earningsTiles, 'error', '', { reload: true })
        emit('starterStripeConnectError', {
          action: 'dashboard',
          message: error.message || 'Stripe Dashboard access failed',
        })
        global.console.error(
          '[starter-dashboard] Unable to open the connected Stripe account',
          error,
        )
        return false
      } finally {
        setActionPending(button, false)
        if (failed) renderEarningsTiles(earningsTiles, 'error', '', { reload: true })
      }
    })
  }

  function confirmDisconnect() {
    return (
      typeof global.confirm === 'function' &&
      global.confirm(
        'Disconnect Stripe from The Starters? Paid consulting calls will be disabled until you reconnect.',
      )
    )
  }

  function handleDisconnect(
    runExclusive,
    button,
    roots,
    earningsTiles,
    bootMemberId,
  ) {
    if (ownershipReloadRequired(roots)) return Promise.resolve(false)
    if (!confirmDisconnect()) return Promise.resolve(false)
    return runExclusive(async function () {
      if (ownershipReloadRequired(roots)) return false
      setActionPending(button, true)
      try {
        await requireCurrentMemberId(bootMemberId)
        const authScope = dashboardAuthScopeForRoots(roots)
        if (ownershipReloadRequired(roots)) throw memberScopeChangedError()
        const result = await disconnectConnect(
          currentDisconnectAttemptKey(),
          authScope,
        )
        if (authScope) requireConflictAuthScope(authScope)
        if (result.connected !== false) {
          throw new Error('Stripe disconnect returned an invalid result')
        }
        clearDisconnectAttemptKey()
        await loadDashboardStatus(roots, NO_RETURN_CONTEXT, earningsTiles)
        emit('starterStripeConnectDisconnected', {
          providerAction: result.provider_action || '',
          replayed: result.replayed === true,
        })
        return true
      } catch (error) {
        if (
          error.code === MEMBER_SCOPE_CHANGED_CODE ||
          ownershipReloadRequired(roots)
        ) {
          failClosedOwnership(roots, earningsTiles)
          return false
        }
        if (!shouldRetainDisconnectKey(error)) clearDisconnectAttemptKey()
        renderRoots(roots, 'error')
        renderEarningsTiles(earningsTiles, 'error')
        emit('starterStripeConnectError', {
          action: 'disconnect',
          message: error.message || 'Stripe disconnect failed',
        })
        global.console.error(
          '[starter-dashboard] Unable to disconnect Stripe',
          error,
        )
        return false
      } finally {
        setActionPending(button, false)
      }
    })
  }

  function returnReasonStorage() {
    try {
      const storage = global.sessionStorage
      return storage &&
        typeof storage.getItem === 'function' &&
        typeof storage.setItem === 'function' &&
        typeof storage.removeItem === 'function'
        ? storage
        : null
    } catch (_error) {
      return null
    }
  }

  function storeReturnReason(memberId, outcome) {
    const storage = returnReasonStorage()
    if (!storage) return false

    try {
      storage.removeItem(RETURN_REASON_STORAGE_KEY)
      if (
        typeof memberId !== 'string' ||
        !memberId ||
        !outcome ||
        outcome.mode !== 'reconciliation_required' ||
        outcome.reason !== ACCOUNT_OWNER_CONFLICT_REASON
      ) {
        return false
      }
      storage.setItem(
        RETURN_REASON_STORAGE_KEY,
        JSON.stringify({
          createdAt: Date.now(),
          memberId,
          mode: outcome.mode,
          reason: outcome.reason,
        }),
      )
      return true
    } catch (_error) {
      return false
    }
  }

  function consumeReturnReason(memberId, mode) {
    const storage = returnReasonStorage()
    if (!storage) return ''

    let raw = ''
    try {
      raw = storage.getItem(RETURN_REASON_STORAGE_KEY) || ''
      storage.removeItem(RETURN_REASON_STORAGE_KEY)
    } catch (_error) {
      return ''
    }
    if (!raw) return ''

    try {
      const receipt = JSON.parse(raw)
      const createdAt = Number(receipt.createdAt)
      const age = Date.now() - createdAt
      return receipt.memberId === memberId &&
        receipt.mode === mode &&
        receipt.reason === ACCOUNT_OWNER_CONFLICT_REASON &&
        Number.isFinite(createdAt) &&
        age >= 0 &&
        age <= RETURN_REASON_TTL_MS
        ? ACCOUNT_OWNER_CONFLICT_REASON
        : ''
    } catch (_error) {
      return ''
    }
  }

  function resolveReturnContext(search, trustedReason) {
    const params = new URLSearchParams(
      typeof search === 'string' ? search : global.location.search,
    )
    const requestedMode = params.get('stripe_connect') || ''
    const mode =
      requestedMode === 'connected' ||
      requestedMode === 'reconciliation_required'
        ? requestedMode
        : ''
    const reason =
      mode === 'reconciliation_required' &&
      trustedReason === ACCOUNT_OWNER_CONFLICT_REASON
        ? ACCOUNT_OWNER_CONFLICT_REASON
        : ''
    const returnedFromStripe =
      params.get('after_onboarding') === 'true' ||
      mode === 'connected' ||
      mode === 'reconciliation_required'

    return {
      cleanReturnUrl: returnedFromStripe,
      mode,
      pollForSettlement:
        returnedFromStripe && reason !== ACCOUNT_OWNER_CONFLICT_REASON,
      reason,
      returnedFromStripe,
    }
  }

  function cleanReturnMarker() {
    try {
      if (
        !global.location ||
        !global.location.href ||
        !global.history ||
        typeof global.history.replaceState !== 'function'
      ) {
        return false
      }
      const url = new URL(global.location.href)
      if (!resolveReturnContext(url.search).cleanReturnUrl) return false
      url.searchParams.delete('after_onboarding')
      url.searchParams.delete('stripe_connect')
      global.history.replaceState(
        {},
        global.document ? global.document.title : '',
        url.pathname + url.search + url.hash,
      )
      return true
    } catch (_error) {
      return false
    }
  }

  async function readSettledStatus(returnedFromStripe, authScope) {
    let status = null
    const delays = returnedFromStripe ? RETURN_POLL_DELAYS_MS : [0]

    for (const delay of delays) {
      if (authScope) requireConflictAuthScope(authScope)
      if (delay) await wait(delay)
      if (authScope) requireConflictAuthScope(authScope)
      status = await fetchStatus(authScope)
      if (authScope) requireConflictAuthScope(authScope)
      if (
        status.charges_enabled === true ||
        status.requires_onboarding === true
      ) {
        break
      }
    }
    return status
  }

  function emit(name, detail) {
    if (
      typeof global.CustomEvent !== 'function' ||
      typeof global.dispatchEvent !== 'function'
    ) {
      return
    }
    global.dispatchEvent(new global.CustomEvent(name, { detail }))
  }

  async function loadDashboardStatus(
    roots,
    returnContext = NO_RETURN_CONTEXT,
    earningsTiles = resolveEarningsTiles([]),
  ) {
    if (ownershipReloadRequired(roots)) {
      if (returnContext.cleanReturnUrl) cleanReturnMarker()
      return null
    }
    renderRoots(roots, 'loading')
    renderEarningsTiles(earningsTiles, 'loading')
    const authScope = dashboardAuthScopeForRoots(roots)
    const effectiveReturnContext = retainedReturnContext(
      authScope,
      returnContext,
    )
    const hasTrustedConflictReason =
      effectiveReturnContext.reason === ACCOUNT_OWNER_CONFLICT_REASON
    try {
      let status = null
      let reason = ''
      if (authScope) {
        await requireConflictAuthScopeMember(authScope)
        status = await readSettledStatus(
          hasTrustedConflictReason
            ? false
            : effectiveReturnContext.pollForSettlement,
          authScope,
        )
        await requireConflictAuthScopeMember(authScope)
        requireConflictAuthScope(authScope)
      } else if (hasTrustedConflictReason) {
        throw memberScopeChangedError()
      } else {
        status = await readSettledStatus(
          effectiveReturnContext.pollForSettlement,
        )
      }
      const canonicalStatus = isCanonicalStatus(status)
      const view = resolveDashboardView(status, effectiveReturnContext)
      if (canonicalStatus && authScope) {
        unresolvedConflictAuthScopes.delete(authScope)
      }
      if (
        hasTrustedConflictReason &&
        view === 'error' &&
        isCanonicalDisconnectedStatus(status)
      ) {
        reason = ACCOUNT_OWNER_CONFLICT_REASON
      }
      renderRoots(
        roots,
        view,
        reason,
        canonicalStatus ? status.connected : undefined,
      )
      renderEarningsTiles(earningsTiles, view, reason)
      emit('starterStripeConnectReady', { view, status })
      return status
    } catch (error) {
      if (
        (authScope || hasTrustedConflictReason) &&
        (error.code === MEMBER_SCOPE_CHANGED_CODE ||
          ownershipReloadRequired(roots) ||
          !conflictAuthScopeIsCurrent(authScope))
      ) {
        return failClosedOwnership(roots, earningsTiles)
      }
      if (hasTrustedConflictReason) xanoTokenPromise = null
      renderRoots(roots, 'error')
      renderEarningsTiles(earningsTiles, 'error')
      emit('starterStripeConnectError', {
        action: 'status',
        message: error.message || 'Stripe Connect status failed',
      })
      global.console.error(
        '[starter-dashboard] Unable to load Stripe Connect status',
        error,
      )
      return null
    } finally {
      if (returnContext.cleanReturnUrl) cleanReturnMarker()
    }
  }

  async function handleStart(
    button,
    connectTile,
    roots,
    bootMemberId,
    stripeTab,
  ) {
    if (ownershipReloadRequired(roots)) {
      closeStripeTab(stripeTab)
      return false
    }
    setStartPending(button, connectTile, true)
    try {
      if (!stripeTab || stripeTab.closed) {
        throw new Error('Browser blocked the Stripe Connect tab')
      }
      await requireCurrentMemberId(bootMemberId)
      const authScope = dashboardAuthScopeForRoots(roots)
      if (ownershipReloadRequired(roots)) throw memberScopeChangedError()
      const returnUrl = new URL(DASHBOARD_PATH, global.location.origin).toString()
      const attemptKey = currentConnectStartAttemptKey()
      const result = await startConnect(returnUrl, attemptKey, authScope)
      if (authScope) requireConflictAuthScope(authScope)
      if (
        (result.mode === 'connected' || result.mode === 'reconciliation_required')
      ) {
        clearConnectStartAttemptKey()
        closeStripeTab(stripeTab)
        setStartPending(button, connectTile, false)
        emit('starterStripeConnectRedirect', {
          mode: result.mode,
          replayed: result.replayed === true,
        })
        return result.mode
      }
      if (!isStripeUrl(result.url)) {
        clearConnectStartAttemptKey()
        throw new Error('Stripe Connect start returned an invalid URL')
      }
      if (authScope) requireConflictAuthScope(authScope)
      if (!navigateStripeTab(stripeTab, result.url)) {
        throw new Error('Unable to open the Stripe Connect tab')
      }
      emit('starterStripeConnectRedirect', { mode: result.mode || '' })
      clearConnectStartAttemptKey()
      return true
    } catch (error) {
      if (
        error.code === MEMBER_SCOPE_CHANGED_CODE ||
        ownershipReloadRequired(roots)
      ) {
        closeStripeTab(stripeTab)
        setStartPending(button, connectTile, false)
        failClosedOwnership(roots)
        return false
      }
      if (!shouldRetainConnectStartKey(error)) {
        clearConnectStartAttemptKey()
      }
      closeStripeTab(stripeTab)
      setStartPending(button, connectTile, false)
      renderRoots(roots, 'error')
      emit('starterStripeConnectError', {
        action: 'start',
        message: error.message || 'Stripe Connect start failed',
      })
      global.console.error(
        '[starter-dashboard] Unable to start Stripe Connect',
        error,
      )
      return false
    }
  }

  function startInNewTab(
    runExclusive,
    button,
    connectTile,
    roots,
    memberId,
    earningsTiles = resolveEarningsTiles([]),
  ) {
    if (ownershipReloadRequired(roots)) return Promise.resolve(false)
    return runExclusive(function () {
      if (ownershipReloadRequired(roots)) return false
      clearStripeOrigin()
      const stripeTab = reserveStripeTab()
      if (!stripeTab) {
        renderRoots(roots, 'error')
        renderEarningsTiles(earningsTiles, 'error')
        emit('starterStripeConnectError', {
          action: 'start',
          message: 'Browser blocked the Stripe Connect tab',
        })
        return false
      }

      const recover = function (returnReason) {
        const returnedFromStripe = returnReason === 'callback'
        setStartPending(button, connectTile, false)
        if (ownershipReloadRequired(roots)) {
          renderEarningsTiles(earningsTiles, 'error')
          runExclusive.release()
          return Promise.resolve(null)
        }
        return loadDashboardStatus(
          roots,
          {
            cleanReturnUrl: false,
            mode: returnedFromStripe ? 'connected' : '',
            pollForSettlement: true,
            reason: '',
            returnedFromStripe,
          },
          earningsTiles,
        ).finally(function () {
          runExclusive.release()
        })
      }
      let settleStart
      const startSettled = new Promise(function (resolve) {
        settleStart = resolve
      })
      const returnWatcher = watchStripeTabReturn(
        stripeTab,
        memberId,
        function (reason) {
          return startSettled.then(function (result) {
            if (result === true) return recover(reason)
            return null
          })
        },
      )

      return handleStart(
        button,
        connectTile,
        roots,
        memberId,
        stripeTab,
      ).then(
        function (result) {
          settleStart(result)
          if (
            result === 'connected' ||
            result === 'reconciliation_required'
          ) {
            if (returnWatcher) returnWatcher.cancel()
            return loadDashboardStatus(
              roots,
              {
                cleanReturnUrl: false,
                mode: result,
                pollForSettlement: true,
                reason: '',
                returnedFromStripe: result === 'reconciliation_required',
              },
              earningsTiles,
            ).then(function () {
              return false
            })
          }
          if (result !== true) {
            if (returnWatcher) returnWatcher.cancel()
            closeStripeTab(stripeTab)
            renderEarningsTiles(earningsTiles, 'error')
            return result
          }

          if (!returnWatcher) {
            setStartPending(button, connectTile, false)
            runExclusive.release()
          }
          return true
        },
        function (error) {
          settleStart(false)
          if (returnWatcher) returnWatcher.cancel()
          throw error
        },
      )
    }, true)
  }

  async function mountDashboard() {
    const roots = Array.prototype.slice.call(
      global.document.querySelectorAll(elementSelector('root')),
    )
    if (!roots.length) return null

    const earningsElements = Array.prototype.slice.call(
      global.document.querySelectorAll(actionSelector('earnings')),
    )
    const earningsTiles = resolveEarningsTiles(earningsElements)
    renderRoots(roots, 'loading')
    renderEarningsTiles(earningsTiles, 'loading')

    const runExclusive = createExclusiveRunner()

    try {
      const memberId = await initialMemberId()
      roots.forEach(function (root) {
        root
          .querySelectorAll(actionSelector('refresh'))
          .forEach(function (button) {
            button.addEventListener('click', function (event) {
              event.preventDefault()
              if (reloadAfterOwnershipLoss(event, roots)) return
              if (isAccountOwnerConflictRecovery(button, roots)) {
                startInNewTab(
                  runExclusive,
                  button,
                  earningsTiles.primary,
                  roots,
                  memberId,
                  earningsTiles,
                )
                return
              }
              runExclusive(function () {
                return loadDashboardStatus(
                  roots,
                  NO_RETURN_CONTEXT,
                  earningsTiles,
                )
              })
            })
          })
      })
      const dashboardAuthScope = armConflictAuthScope(
        memberId,
        function () {
          failClosedOwnership(roots, earningsTiles)
        },
      )
      if (!dashboardAuthScope) {
        failClosedOwnership(roots, earningsTiles)
        return null
      }
      roots.forEach(function (root) {
        dashboardAuthScopeByRoot.set(root, dashboardAuthScope)
      })
      if (earningsTiles.primary) {
        const heroTile = earningsTiles.primary
        const activateHeroTile = function (event, keyboard) {
          if (ownershipReloadRequired(roots)) {
            if (event && typeof event.preventDefault === 'function') {
              event.preventDefault()
            }
            return false
          }
          return handleHeroTileActivation(heroTile, event, keyboard, {
            start: function () {
              startInNewTab(
                runExclusive,
                heroTile,
                heroTile,
                roots,
                memberId,
                earningsTiles,
              )
            },
            dashboard: function () {
              openDashboardInNewTab(
                runExclusive,
                heroTile,
                roots,
                memberId,
                earningsTiles,
              )
            },
          })
        }
        heroTile.addEventListener('click', function (event) {
          activateHeroTile(event, false)
        })
        heroTile.addEventListener('keydown', function (event) {
          activateHeroTile(event, true)
        })
      }
      roots.forEach(function (root) {
        root
          .querySelectorAll(actionSelector('dashboard'))
          .forEach(function (button) {
            button.addEventListener('click', function (event) {
              event.preventDefault()
              if (ownershipReloadRequired(roots)) return
              openDashboardInNewTab(
                runExclusive,
                button,
                roots,
                memberId,
                earningsTiles,
              )
            })
          })
        root.querySelectorAll(actionSelector('start')).forEach(function (button) {
          button.addEventListener('click', function (event) {
            event.preventDefault()
            if (ownershipReloadRequired(roots)) return
            startInNewTab(
              runExclusive,
              button,
              earningsTiles.primary,
              roots,
              memberId,
              earningsTiles,
            )
          })
        })
      })

      const returnSearch = global.location.search
      const untrustedReturnContext = resolveReturnContext(returnSearch)
      const receiptReason = consumeReturnReason(
        memberId,
        untrustedReturnContext.mode,
      )
      const returnContext = resolveReturnContext(returnSearch, receiptReason)
      if (
        returnContext.mode === 'reconciliation_required' &&
        returnContext.reason === ACCOUNT_OWNER_CONFLICT_REASON &&
        conflictAuthScopeIsCurrent(dashboardAuthScope) &&
        dashboardAuthScopeForRoots(roots) === dashboardAuthScope
      ) {
        unresolvedConflictAuthScopes.add(dashboardAuthScope)
      }
      return runExclusive(function () {
        return loadDashboardStatus(roots, returnContext, earningsTiles)
      })
    } catch (error) {
      renderRoots(roots, 'error')
      renderEarningsTiles(earningsTiles, 'error')
      emit('starterStripeConnectError', {
        action: 'session',
        message: error.message || 'Member session unavailable',
      })
      global.console.error(
        '[starter-dashboard] Unable to resolve Stripe Connect member',
        error,
      )
      return null
    }
  }

  function callbackParams() {
    const url = new URL(global.location.href)
    // Safari's tracking protection hides the query from scripts on another
    // domain (this file is on jsDelivr) after the return from Stripe. Inline
    // page code can still read it, so the page head saves it for this read.
    const saved = global[CALLBACK_SEARCH_KEY]
    delete global[CALLBACK_SEARCH_KEY]
    const params = new URLSearchParams(
      typeof saved === 'string' && saved ? saved : url.search,
    )
    const result = {
      code: params.get('code') || '',
      state: params.get('state') || '',
      error: params.get('error') || '',
    }
    url.searchParams.delete('code')
    url.searchParams.delete('state')
    url.searchParams.delete('error')
    url.searchParams.delete('error_description')
    global.history.replaceState(
      {},
      global.document.title,
      url.pathname + url.search + url.hash,
    )
    return result
  }

  async function mountCallback() {
    const roots = Array.prototype.slice.call(
      global.document.querySelectorAll(elementSelector('root')),
    )
    clearReturnReason()
    roots.forEach(function (root) {
      root.querySelectorAll(actionSelector('refresh')).forEach(function (button) {
        button.addEventListener('click', function (event) {
          reloadAfterOwnershipLoss(event, roots)
        })
      })
    })
    renderRoots(roots, 'loading')
    const params = callbackParams()
    let callbackAuthScope = null

    try {
      if (params.error) throw new Error('Stripe Connect authorization was not completed')
      if (!params.code) throw new Error('Stripe Connect callback code is missing')
      if (!validOpaqueState(params.state)) {
        throw new Error('Stripe Connect state is missing or invalid')
      }

      callbackAuthScope = armConflictAuthScope(undefined, function () {
        failClosedOwnership(roots, undefined, 'callback')
      })
      if (!callbackAuthScope) throw memberScopeChangedError()
      const memberId = await conflictAuthScopeMemberId(callbackAuthScope)
      if (!memberId || !conflictAuthScopeIsCurrent(callbackAuthScope)) {
        throw memberScopeChangedError()
      }
      callbackAuthScope.expectedMemberId = memberId

      const result = await exchangeCode(
        params.code,
        params.state,
        callbackAuthScope,
      )
      await requireConflictAuthScopeMember(callbackAuthScope)
      requireConflictAuthScope(callbackAuthScope)
      const outcome = resolveExchangeOutcome(result)
      const mode = outcome.mode
      storeReturnReason(memberId, outcome)

      if (mode === 'completed') signalStripeReturn(memberId)
      const originPath = takeStripeOrigin()
      if (
        originPath &&
        mode === 'reconciliation_required' &&
        outcome.reason === ACCOUNT_OWNER_CONFLICT_REASON
      ) {
        signalStripeReturn(memberId, 'owner_conflict')
      }
      const appReturnUrl = resolveAppReturnUrl(result, global.location.origin)
      const dashboardUrl = appReturnUrl
        ? new URL(appReturnUrl)
        : new URL(originPath || DASHBOARD_PATH, global.location.origin)
      dashboardUrl.searchParams.set(
        'stripe_connect',
        mode === 'completed' ? 'connected' : mode,
      )
      const closesTab = appReturnUrl
        ? mode === 'completed' &&
          APP_NEW_TAB_RETURN_URLS.indexOf(appReturnUrl) !== -1
        : Boolean(originPath)
      if (closesTab && typeof global.close === 'function') {
        // The page that started Stripe is still open behind this tab and
        // re-reads Stripe when this tab closes. If the browser refuses to
        // close a tab, send this one back to that page instead.
        try {
          global.close()
        } catch (_error) {
          // fall through to the assign below
        }
        global.setTimeout(function () {
          global.location.assign(dashboardUrl.toString())
        }, 500)
        return result
      }
      global.location.assign(dashboardUrl.toString())
      return result
    } catch (error) {
      if (
        error.code === MEMBER_SCOPE_CHANGED_CODE ||
        ownershipReloadRequired(roots) ||
        (callbackAuthScope &&
          !conflictAuthScopeIsCurrent(callbackAuthScope))
      ) {
        failClosedOwnership(roots, undefined, 'callback')
      } else {
        renderRoots(roots, 'error')
        emit('starterStripeConnectError', {
          action: 'callback',
          message: error.message || 'Stripe Connect callback failed',
        })
      }
      clearStripeOrigin()
      global.console.error('[stripe-connect-callback] Exchange failed', error)
      return null
    } finally {
      releaseConflictAuthScope(callbackAuthScope)
    }
  }

  const testApi = {
    APP_RETURN_URLS,
    CALLBACK_PATH,
    DASHBOARD_ACCESS_PATH,
    DASHBOARD_PATH,
    DISCONNECT_PATH,
    EXCHANGE_PATH,
    START_PATH,
    STATUS_PATH,
    __resetXanoToken: function () {
      xanoTokenPromise = null
    },
    __resetConnectStartAttempt: clearConnectStartAttemptKey,
    __resetDashboardAttempt: clearDashboardAttemptKey,
    __resetDisconnectAttempt: clearDisconnectAttemptKey,
    armConflictAuthScope,
    callbackParams,
    confirmDisconnect,
    consumeReturnReason,
    createExclusiveRunner,
    createAttemptKey,
    currentConnectStartAttemptKey,
    currentDashboardAttemptKey,
    currentDisconnectAttemptKey,
    currentMemberId,
    dashboardAccess,
    disconnectConnect,
    exchangeCode,
    fetchStatus,
    handleConnectClick,
    handleConnectKeydown,
    handleDisconnect,
    handleEarningsClick,
    handleEarningsKeydown,
    handleHeroTileActivation,
    handleStart,
    heroTileState,
    navigateStripeTab,
    openDashboardInNewTab,
    reserveStripeTab,
    initialMemberId,
    isAccountOwnerConflictRecovery,
    isStripeDashboardUrl,
    isStripeUrl,
    loadDashboardStatus,
    mountCallback,
    resolveAppReturnUrl,
    mountDashboard,
    renderRoots,
    renderEarningsTiles,
    resolveExchangeOutcome,
    resolveExchangeMode,
    resolveReturnContext,
    resolveDashboardDestination,
    resolveEarningsTiles,
    resolveDashboardView,
    setActionPending,
    setEarningsAccess,
    setHeroTileCopy,
    setStartPending,
    setView,
    shouldRetainConnectStartKey,
    shouldRetainDashboardKey,
    shouldRetainDisconnectKey,
    signalStripeReturn,
    startInNewTab,
    startConnect,
    storeReturnReason,
    takeStripeOrigin,
    validOpaqueState,
    watchStripeTabReturn,
  }

  if (isCommonJs) {
    module.exports = testApi
    return
  }

  function mount() {
    if (global.location.pathname === CALLBACK_PATH) mountCallback()
    else if (global.location.pathname === DASHBOARD_PATH) mountDashboard()
  }

  if (global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', mount, { once: true })
  } else {
    mount()
  }
})(typeof window !== 'undefined' ? window : globalThis)
