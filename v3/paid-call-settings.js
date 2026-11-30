;(function () {
  'use strict'

  // Native Webflow form controller for Starter-owned paid consultation calls.
  // Xano is the only service authority. The DOM holds editable intent only;
  // every terminal state comes from starter/paid-call-settings/get/v3.
  const STAGING_HOST = 'the-starters-3-0.webflow.io'
  // Jai 2026-11-27: the paid title takes 140 characters (Xano #2925 must allow it).
  const PAID_TITLE_MAX = 140
  const PRODUCTION_HOSTS = new Set(['thestarters.com', 'www.thestarters.com'])
  const API_BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd'
  const CALL_SETTINGS_ROOT_SELECTOR = '[data-call-settings-service="paid"]'
  const ROOT_SELECTOR = '[data-paid-call-element="settings"]'
  const CARD_ROOT_SELECTOR = '[data-availability-element="call-paid-form"]'
  const AUTHORED_PRICE_CARD_SELECTOR = '[data-service-card-element="price-card"]'
  const AUTHORED_PRICE_AMOUNT = /^\$\s*[\d.,]+$/
  const AUTHORED_PRICE_NUMBER = /^[\d.,]+$/
  const STATUS_ATTRIBUTE = 'data-paid-call-settings'
  const BLOCKER_ATTRIBUTE = 'data-paid-call-blocker'
  const BLOCKER_ACTION_ATTRIBUTE = 'data-paid-call-blocker-action'
  const STRIPE_CONNECT_FALLBACK_URL = '/starter-dashboard'
  const PANEL_SELECTOR =
    '[data-call-settings-element="panel"], [data-availability-element="call-form-wrapper"]'
  const OPEN_ACTION_SELECTOR =
    '[data-call-settings-action="open"], [data-availability-action="item-form-open"]'
  const AUTHORED_STATUS_PILL_SELECTOR = '[data-availability-element="call-pill-on"]'
  const FOREIGN_CARD_SELECTOR =
    '[data-call-settings-element="panel"], [data-availability-element="call-form-wrapper"], [data-call-settings-service], [data-availability-element="call-paid-form"]'
  const FIXED_DURATION_MINUTES = 60
  const VALIDATED_FIELD_NAMES = ['title', 'price']
  const ROOT_WAIT_TIMEOUT_MS = 10000
  const SITE_MEMBER_READY_WAIT_MS = 2000
  const AUTH_BRIDGE_WAIT_INTERVAL_MS = 100
  const AUTH_BRIDGE_WAIT_ATTEMPTS = 100
  const BUSY_STYLE_ID = 'ts-call-settings-busy-style'
  const PAID_RADIO_GROUP_NAMES = [
    'consulting-calls-paid',
    'paid-consulting-calls',
    'consulting-calls',
  ]
  const SHARED_RADIO_HOOK = 'data-call-settings-input'
  const PAID_RADIO_HOOK = 'data-paid-call-settings-input'

  const hostname = window.location.hostname
  if (hostname !== STAGING_HOST && !PRODUCTION_HOSTS.has(hostname)) return
  if (window.__tsPaidCallSettings) return
  window.__tsPaidCallSettings = true

  let root = null
  let uiScope = null
  let cardMode = false
  let editProfileMode = false
  let sessionMemberId = null
  let sessionAuthScope = null
  let settings = null
  let busy = false
  // Disable is destructive, so only a real user radio change may request it.
  // The native Webflow radio DOM can expose a stale checked state during load.
  let explicitIntent = null
  let refreshVersion = 0
  let bound = false
  let wiredMemberstack = null
  let memberstackReadyResolvers = []
  let rootObserver = null
  let uiObserver = null
  let rootWaitTimer = null
  let initializationPromise = null
  let authoredPrice = null
  let statusPillWarned = false
  let activeWrite = null
  let authTransitionPending = null
  let prerequisiteRefreshQueued = false
  let editProfileDirty = false
  let editProfileReady = false
  let applyingCanonicalRender = false
  let pendingBuildIntent = null
  // Storage may still hold this branch after a swallowed cleanup write. That is a
  // retry obligation, not a pending create: a verified canonical write supersedes
  // the member's Build Profile choice whatever the resulting canonical shape is.
  // Each obligation is keyed by the member whose write created it, so recording,
  // discharging, and reading one always name a member and no session can record,
  // discharge, or inherit another member's.
  const receiptCleanupOwedBy = new Set()

  function receiptCleanupOwed() {
    return Boolean(sessionMemberId) && receiptCleanupOwedBy.has(sessionMemberId)
  }
  // Retiring a receipt canonical already satisfies is passive: it must never
  // disable a control or reject a member action, only delay one.
  let receiptCleanup = null

  function memberJsonValue(response) {
    const value = response && Object.prototype.hasOwnProperty.call(response, 'data')
      ? response.data
      : response
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  }

  async function readPendingBuildIntent() {
    const memberstack = window.$memberstackDom
    if (!memberstack || typeof memberstack.getMemberJSON !== 'function') return null
    const json = memberJsonValue(await queueMemberJsonWrite(function () {
      return memberstack.getMemberJSON()
    }))
    const envelope = json.starter_call_settings_intent_v3
    const paid = envelope && envelope.paid
    const price = Number(paid && paid.price_dollars)
    if (
      !envelope ||
      Number(envelope.version) !== 1 ||
      envelope.member_id !== sessionMemberId ||
      !paid ||
      paid.enabled !== true
    ) return null
    if (!Number.isSafeInteger(price) || price < 1 || price > 1000) return null
    const title = String(paid.title || '').trim()
    if (title.length < 3 || title.length > PAID_TITLE_MAX) return null
    return { enabled: true, title: title, price_dollars: price }
  }

  // Memberstack replaces the whole member JSON on every write. Build Profile draft,
  // submit, Free, and Paid read-modify-write passes must share one writer or a later
  // write can erase the receipt or resurrect a branch another controller consumed.
  function queueMemberJsonWrite(task) {
    const previous = window.__tsMemberJsonWrite || Promise.resolve()
    const next = previous.then(task, task)
    window.__tsMemberJsonWrite = next.then(function () {}, function () {})
    return next
  }

  async function consumePendingBuildIntentBestEffort(ownerId) {
    try {
      await consumePendingBuildIntent()
    } catch (error) {
      if (ownerId) receiptCleanupOwedBy.add(ownerId)
      if (sessionMemberId === ownerId) pendingBuildIntent = null
      console.warn('Canonical Paid Call Settings were saved, but the pending Build Profile receipt could not be cleared.', error)
    }
  }

  async function consumePendingBuildIntent() {
    if (!pendingBuildIntent && !receiptCleanupOwed()) return
    const memberstack = window.$memberstackDom
    if (
      !memberstack ||
      typeof memberstack.getMemberJSON !== 'function' ||
      typeof memberstack.updateMemberJSON !== 'function'
    ) throw new Error('Pending Build Profile Call Settings could not be cleared')
    const consumeMemberId = sessionMemberId
    await queueMemberJsonWrite(async function () {
      if ((!pendingBuildIntent && !receiptCleanupOwed()) || sessionMemberId !== consumeMemberId) return
      const json = memberJsonValue(await memberstack.getMemberJSON())
      const envelope = json.starter_call_settings_intent_v3
      if (sessionMemberId !== consumeMemberId) return
      if (!envelope || envelope.member_id !== consumeMemberId) {
        pendingBuildIntent = null
        receiptCleanupOwedBy.delete(consumeMemberId)
        return
      }
      const nextEnvelope = Object.assign({}, envelope)
      delete nextEnvelope.paid
      const nextJson = Object.assign({}, json)
      if (nextEnvelope.free) nextJson.starter_call_settings_intent_v3 = nextEnvelope
      else delete nextJson.starter_call_settings_intent_v3
      await memberstack.updateMemberJSON({ json: nextJson })
      pendingBuildIntent = null
      receiptCleanupOwedBy.delete(consumeMemberId)
    })
  }

  function qs(selector, scope) {
    return (scope || document).querySelector(selector)
  }

  function locateRoot() {
    root = qs(CALL_SETTINGS_ROOT_SELECTOR)
    cardMode = Boolean(root)
    editProfileMode = false
    if (!root) {
      root = qs(ROOT_SELECTOR)
      cardMode = false
    }
    if (!root) {
      root = qs(CARD_ROOT_SELECTOR)
      cardMode = Boolean(root)
    }
    if (!root && String(window.location.pathname || '').replace(/\/+$/, '') === '/starter-edit-profile') {
      root = qs('[data-form="step"][data-index="6"]')
      cardMode = false
      editProfileMode = Boolean(root)
    }
    return root
  }

  function clearRootWaitTimer() {
    if (rootWaitTimer && typeof window.clearTimeout === 'function') {
      window.clearTimeout(rootWaitTimer)
    }
    rootWaitTimer = null
  }

  function stopRootWait() {
    if (rootObserver) rootObserver.disconnect()
    rootObserver = null
    clearRootWaitTimer()
  }

  // Webflow and Memberstack can insert the Paid card after this deferred script has
  // already run, so a missing root at boot is not proof the card will never exist.
  // The deadline below only downgrades the published status to `not-applicable`; it
  // deliberately leaves the observer connected so an even later insert still boots.
  function waitForRoot() {
    if (rootObserver) return
    setStatus('waiting-for-ui')
    if (typeof MutationObserver !== 'function') {
      setStatus('not-applicable')
      return
    }
    const resume = function () {
      if (!locateRoot()) return
      stopRootWait()
      initialize().catch(function () {})
    }
    rootObserver = new MutationObserver(resume)
    rootObserver.observe(document.documentElement, { childList: true, subtree: true })
    rootWaitTimer = window.setTimeout(function () {
      clearRootWaitTimer()
      if (!locateRoot()) {
        setStatus('not-applicable')
        return
      }
      stopRootWait()
      initialize().catch(function () {})
    }, ROOT_WAIT_TIMEOUT_MS)
  }

  function qsa(selector, scope) {
    return (scope || document).querySelectorAll(selector)
  }

  function containsElement(ancestor, node) {
    let current = node
    while (current) {
      if (current === ancestor) return true
      current = current.parentElement
    }
    return false
  }

  function closestMatch(element, selector) {
    let candidate = element
    while (candidate && candidate !== document) {
      if (candidate.matches && candidate.matches(selector)) return candidate
      candidate = candidate.parentElement
    }
    return null
  }

  function ownsElement(item, panel) {
    if (item === root || item === panel) return true
    if (panel && (containsElement(panel, item) || containsElement(item, panel))) return true
    return containsElement(root, item) || containsElement(item, root)
  }

  function hasForeignCard(candidate, panel) {
    return Array.prototype.some.call(qsa(FOREIGN_CARD_SELECTOR, candidate), function (item) {
      return !ownsElement(item, panel)
    })
  }

  function cardPanel() {
    return (
      closestMatch(root, PANEL_SELECTOR) ||
      qs('[data-call-settings-element="panel"]', uiScope || root) ||
      qs('[data-availability-element="call-form-wrapper"]', uiScope || root)
    )
  }

  function findCallCardScope(element) {
    const panel = closestMatch(element, PANEL_SELECTOR)
    const anchor = panel || element
    let candidate = anchor
    while (candidate && candidate !== document) {
      if (hasForeignCard(candidate, panel)) return anchor
      if (qs(OPEN_ACTION_SELECTOR, candidate)) return candidate
      candidate = candidate.parentElement
    }
    return anchor
  }

  function paintStatusPills() {
    const active = Boolean(settings && canonicalService(settings))
    show(output('on'), active)
    show(output('off'), !active)
  }

  function bindOpenAction() {
    const openButton = action('open')
    if (!openButton || openButton.__tsPaidCallOpenBound) return
    openButton.__tsPaidCallOpenBound = true
    openButton.addEventListener('click', function (event) {
      event.preventDefault()
      setCardEditorOpen(root.getAttribute('data-paid-call-editor-open') !== 'true')
    })
  }

  function refreshUiScope() {
    if (!root || !cardMode) return
    uiScope = findCallCardScope(root)
    ensureAccessibilityLabels()
    bindOpenAction()
    paintStatusPills()
  }

  function watchUiScope() {
    if (!cardMode || uiObserver || typeof MutationObserver !== 'function') return
    uiObserver = new MutationObserver(refreshUiScope)
    uiObserver.observe(document.documentElement, { childList: true, subtree: true })
  }

  function setStatus(value) {
    document.documentElement.setAttribute(STATUS_ATTRIBUTE, value)
    if (root) root.setAttribute('data-paid-call-state', value)
    if (value !== 'error') hideNativeError()
  }

  function emit(name, detail) {
    window.dispatchEvent(new CustomEvent(name, { detail: detail }))
  }

  async function currentMember(requireLive) {
    if (!requireLive && window.memberReady && typeof window.memberReady.then === 'function') {
      const readyMember = await window.memberReady
      if (readyMember && readyMember.id) return readyMember
    }
    const memberstack = window.$memberstackDom
    if (!memberstack || typeof memberstack.getCurrentMember !== 'function') {
      throw new Error('Memberstack is unavailable')
    }
    const result = await memberstack.getCurrentMember()
    const member = result && result.data
    if (!member || !member.id) {
      throw Object.assign(new Error('No logged-in member'), {
        code: 'MEMBER_SESSION_MISSING',
      })
    }
    return member
  }

  async function xanoRequest(path, method, payload, expectedScope) {
    const authFetch = typeof window.__tsSchedulingAuthFetch === 'function'
      ? window.__tsSchedulingAuthFetch
      : window.__tsSchedulingAuthBridgeOwner === 'scheduling-auth' &&
          typeof window.xanoAuthFetch === 'function'
        ? window.xanoAuthFetch
        : null
    if (typeof authFetch !== 'function') {
      throw new Error('xanoAuthFetch is unavailable')
    }
    const requestScope = expectedScope || sessionAuthScope
    assertAuthScope(await currentAuthScope(), requestScope)
    const response = await authFetch(API_BASE + path, {
      method: method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    }, requestScope)
    const data = await response.json().catch(function () {
      return null
    })
    assertAuthScope(await currentAuthScope(), requestScope)
    if (!response.ok) {
      const serverMessage = data && (data.message || data.error)
      throw Object.assign(new Error(serverMessage || path + ' failed (' + response.status + ')'), {
        status: response.status,
        data: data,
      })
    }
    return data
  }

  async function currentAuthScope() {
    if (typeof window.__tsSchedulingAuthGetScope !== 'function') {
      throw new Error('Scheduling auth scope is unavailable')
    }
    return window.__tsSchedulingAuthGetScope()
  }

  function assertAuthScope(scope, expectedScope) {
    const requestScope = expectedScope || sessionAuthScope
    if (!requestScope || scope !== requestScope) {
      throw Object.assign(new Error('Member session changed during paid-call request'), {
        code: 'MEMBER_SCOPE_CHANGED',
      })
    }
  }

  function canonicalService(value) {
    const services = value && Array.isArray(value.services) ? value.services : []
    const active = services.filter(function (service) {
      return service && service.active === true
    })
    if (active.length > 1) throw new Error('Multiple active paid-call services require support')
    return active[0] || null
  }

  function displayableRate(value) {
    if (!value || String(value.currency || '').toLowerCase() !== 'usd') return null
    const cents = Number(value.price_cents)
    return Number.isInteger(cents) && cents >= 100 && cents <= 100000 && cents % 100 === 0
      ? value
      : null
  }

  // An active canonical service whose stored rate the whole-dollar contract rejects
  // is real member data this browser must not repair, but it is not bookable and the
  // card must never present it as if it were. Naming the stored amount is what makes
  // the correction actionable, so it is rendered as stored beside the explicit
  // correction-required state instead of reading as an unset rate on an "on" card.
  function correctionRequiredRate(service) {
    if (!service || displayableRate(service)) return null
    if (String(service.currency || '').toLowerCase() !== 'usd') return null
    const cents = Number(service.price_cents)
    return Number.isInteger(cents) && cents > 0 ? service : null
  }

  // `legacy_v2` is a rate imported from V2. `admin_prebuilt` is the rate staff
  // set on a profile they built before the Starter claimed it. Both stay off
  // until the Starter confirms them.
  const RATE_SUGGESTION_SOURCES = ['legacy_v2', 'admin_prebuilt']

  function importedRateSuggestion(value) {
    const suggestion = value && value.suggestion
    if (
      !displayableRate(suggestion) ||
      !RATE_SUGGESTION_SOURCES.includes(suggestion.source) ||
      suggestion.requires_confirmation !== true
    ) return null
    return suggestion
  }

  function readinessState(value) {
    const readiness = (value && value.readiness) || {}
    return {
      calendar: readiness.calendar_connected === true,
      availability: readiness.availability_configured === true,
      stripe: readiness.stripe_connect_linked === true,
      charges: readiness.stripe_charges_enabled === true,
      fresh: readiness.stripe_readiness_fresh === true,
      enabled: readiness.paid_call_enabled === true,
      bookable: readiness.bookable === true,
    }
  }

  function prerequisitesReady(value) {
    const readiness = readinessState(value)
    return (
      readiness.calendar &&
      readiness.availability &&
      readiness.stripe &&
      readiness.charges &&
      readiness.fresh
    )
  }

  function canSaveSettings(value) {
    return Boolean(canonicalService(value)) || prerequisitesReady(value)
  }

  function canSubmitSettings(value) {
    return canSaveSettings(value) || (Boolean(pendingBuildIntent) && explicitIntent === 'disabled')
  }

  function pendingCreateOverlay(value) {
    if (!value || !pendingBuildIntent) return null
    return canonicalSatisfiesPendingIntent(value) ? null : pendingBuildIntent
  }

  function canonicalSatisfiesPendingIntent(value) {
    if (!pendingBuildIntent) return false
    // Build Profile is a pre-onboarding handoff. Once a canonical service
    // exists, post-onboarding changes belong to Edit Profile or Dashboard and
    // a leftover Build receipt must never replace that service's newer state.
    return Boolean(canonicalService(value))
  }

  // Edit Profile gives the Free and Paid controllers one shared step-6 root, so the
  // canonical hook cannot say which service a stamped radio belongs to there.
  function radioHook() {
    return editProfileMode ? PAID_RADIO_HOOK : SHARED_RADIO_HOOK
  }

  function field(name) {
    const canonical = editProfileMode
      ? null
      : (
        qs('[data-call-settings-input="' + name + '"]', root) ||
        qs('[data-paid-call-input="' + name + '"]', root)
      )
    if (canonical || (!cardMode && !editProfileMode)) return canonical
    const selectors = {
      title: editProfileMode ? '[name="paid-call-description"]' : '[name="call-description"]',
      price: editProfileMode ? '[name="paid-call-rate"]' : '[name="call-rate"]',
    }
    if (name === 'enabled') return cardRadioPair().enabled
    return selectors[name] ? qs(selectors[name], root) : null
  }

  function radioValue(item) {
    return String(item.value || item.getAttribute('value') || '').toLowerCase()
  }

  function findRadio(name, predicate) {
    return Array.prototype.find.call(qsa('[name="' + name + '"]', root), predicate) || null
  }

  function namedRadio(name, value) {
    return findRadio(name, function (item) {
      return radioValue(item) === value
    })
  }

  // Webflow labels a radio's value from its authored copy, so a Yes or No answer
  // often reads as "Yes please" or "No thanks". Treat a leading yes or no word as
  // that answer, but never a longer word that merely starts with those letters.
  function namedRadioAnswering(name, word, exclude) {
    return findRadio(name, function (item) {
      if (item === exclude) return false
      const value = radioValue(item)
      if (value.indexOf(word) !== 0) return false
      const next = value.charAt(word.length)
      return next === '' || /[^a-z0-9]/.test(next)
    })
  }

  function namedRadioOther(name, exclude) {
    if (!exclude) return null
    return findRadio(name, function (item) {
      return item !== exclude
    })
  }

  // Yes and No resolve as one pair, never independently. Every step either
  // matches a distinct value or is anchored to the already-identified sibling, so
  // one radio can never bind as both answers even when both values are
  // non-canonical and both live in the same field name. With neither answer
  // identifiable the pair stays unresolved: the card takes no radio-driven action
  // rather than guessing an answer from DOM order.
  function cardRadioPair() {
    const hook = radioHook()
    let enabledInput = qs('[' + hook + '="enabled"]', root)
    let disabledInput = qs('[' + hook + '="disabled"]', root)
    for (const groupName of PAID_RADIO_GROUP_NAMES) {
      if (!enabledInput) enabledInput = namedRadio(groupName, 'yes')
      if (!disabledInput) disabledInput = namedRadio(groupName, 'no')
    }
    for (const groupName of PAID_RADIO_GROUP_NAMES) {
      if (!enabledInput) enabledInput = namedRadioAnswering(groupName, 'yes', disabledInput)
      if (!disabledInput) disabledInput = namedRadioAnswering(groupName, 'no', enabledInput)
    }
    for (const groupName of PAID_RADIO_GROUP_NAMES) {
      if (!enabledInput) enabledInput = namedRadioOther(groupName, disabledInput)
      if (!disabledInput) disabledInput = namedRadioOther(groupName, enabledInput)
    }
    if (enabledInput && enabledInput === disabledInput) return { enabled: null, disabled: null }
    return { enabled: enabledInput || null, disabled: disabledInput || null }
  }

  function disabledField() {
    if (!cardMode && !editProfileMode) return null
    const canonical = qs('[' + radioHook() + '="disabled"]', root)
    if (canonical) return canonical
    return cardRadioPair().disabled
  }

  // The first native Paid card shipped with Yes and No under different Webflow
  // field names. Because both radios are required, the unchecked standalone No
  // field makes the otherwise valid native form fail browser validation before
  // its submit event can reach this controller. Join that legacy No field to the
  // Paid radio group at runtime; the authored form remains native Webflow HTML.
  // Stamp the canonical input hooks first: once both radios share one field name,
  // name-and-value lookups can no longer tell them apart, so every later
  // field('enabled')/disabledField() call must resolve by that stable hook.
  function normalizeCardRadioGroup() {
    if (!cardMode && !editProfileMode) return
    const enabledInput = field('enabled')
    const disabledInput = disabledField()
    if (enabledInput === disabledInput) return
    const hook = radioHook()
    if (enabledInput) enabledInput.setAttribute(hook, 'enabled')
    if (disabledInput) disabledInput.setAttribute(hook, 'disabled')
    if (!enabledInput || !disabledInput) return
    const enabledName = enabledInput.getAttribute('name')
    const disabledName = disabledInput.getAttribute('name')
    if (enabledName && disabledName && enabledName !== disabledName) {
      disabledInput.setAttribute('name', enabledName)
    }
  }

  function action(name) {
    const stableName = name === 'save' ? 'submit' : name
    const canonical =
      qs('[data-call-settings-action="' + stableName + '"]', uiScope || root) ||
      qs('[data-paid-call-action="' + name + '"]', root)
    if (canonical || !cardMode) return canonical
    const selectors = {
      open: '[data-availability-action="item-form-open"]',
      close: '[data-availability-action="item-form-close"]',
      save: '[data-availability-action="item-form-submit"]',
    }
    return selectors[name] ? qs(selectors[name], uiScope || root) : null
  }

  function setAccessibleName(target, label) {
    if (!target) return
    const nativeControl = target.matches && target.matches('button, input, select, textarea, a')
      ? target
      : qs('button, input, select, textarea, a', target)
    const control = nativeControl || target
    const labelledBy = String(control.getAttribute('aria-labelledby') || '').trim()
    const ariaLabel = String(control.getAttribute('aria-label') || '').trim()
    const title = String(control.getAttribute('title') || '').trim()
    if (labelledBy || ariaLabel || title) return

    const labels = control.labels ? Array.prototype.slice.call(control.labels) : []
    let ancestor = control.parentElement
    while (ancestor) {
      if (ancestor.matches && ancestor.matches('label')) {
        labels.push(ancestor)
        break
      }
      ancestor = ancestor.parentElement
    }
    const id = String(control.getAttribute('id') || '').trim()
    if (id) {
      Array.prototype.forEach.call(qsa('label[for]', document), function (item) {
        if (item.getAttribute('for') === id) labels.push(item)
      })
    }
    if (labels.some(function (item) { return String(item.textContent || '').trim() })) return

    if (String(control.textContent || '').trim()) return
    const tagName = String(control.tagName || '').toLowerCase()
    if (tagName === 'input') {
      const type = String(control.getAttribute('type') || '').toLowerCase()
      if (
        ['button', 'submit', 'reset'].indexOf(type) !== -1 &&
        String(control.value || control.getAttribute('value') || '').trim()
      ) return
      if (type === 'image' && String(control.getAttribute('alt') || '').trim()) return
    }
    control.setAttribute('aria-label', label)
  }

  function ensureAccessibilityLabels() {
    setAccessibleName(action('open'), 'Edit paid call settings')
    setAccessibleName(action('close'), 'Cancel paid call settings')
    setAccessibleName(action('save'), 'Update paid call settings')
    setAccessibleName(action('disable'), 'Turn off paid calls')
    setAccessibleName(field('enabled'), 'Yes, enable paid calls')
    setAccessibleName(disabledField(), 'No, keep paid calls off')
    setAccessibleName(field('title'), 'Paid call description')
    setAccessibleName(field('price'), 'Paid call rate per hour')
    setAccessibleName(field('duration'), 'Paid call duration')

    const priceInput = field('price')
    if (priceInput) {
      priceInput.setAttribute('type', 'number')
      priceInput.setAttribute('inputmode', 'numeric')
      priceInput.setAttribute('step', '1')
      priceInput.setAttribute('min', '1')
      priceInput.setAttribute('max', '1000')
    }

    const status =
      qs('[data-call-settings-output="status"]', uiScope || root) ||
      qs('[data-paid-call-element="status"]', root)
    if (status) {
      if (!String(status.getAttribute('role') || '').trim()) status.setAttribute('role', 'status')
      if (!String(status.getAttribute('aria-live') || '').trim()) status.setAttribute('aria-live', 'polite')
    }
  }

  function setMessage(message) {
    const target =
      qs('[data-call-settings-output="status"]', uiScope || root) ||
      qs('[data-paid-call-element="status"]', root)
    if (target) target.textContent = message || ''
    const nativeError = findNativeError()
    if (!nativeError) return
    const text = document.documentElement.getAttribute(STATUS_ATTRIBUTE) === 'error'
      ? String(message || '')
      : ''
    const content = nativeErrorContent(nativeError)
    content.textContent = text
    clearSetupBlocker(nativeError)
    if (text) ensureBusyStyles()
    nativeError.setAttribute('data-call-settings-error-box', '')
    if (nativeError.parentElement) {
      nativeError.parentElement.setAttribute('data-call-settings-error-container', text ? 'true' : 'false')
    }
    nativeError.setAttribute('data-call-settings-error-visible', text ? 'true' : 'false')
    nativeError.style.display = text ? 'block' : 'none'
    nativeError.setAttribute('aria-hidden', text ? 'false' : 'true')
    if (text) nativeError.setAttribute('role', 'alert')
  }

  function findNativeError() {
    const scope = uiScope || root
    return (
      (scope && qs('.w-form-fail', scope)) ||
      (root && scope !== root ? qs('.w-form-fail', root) : null)
    )
  }

  function nativeErrorContent(nativeError) {
    return (
      qs('[data-call-settings-error-message]', nativeError) ||
      qs('div', nativeError) ||
      nativeError
    )
  }

  function hideNativeError() {
    const nativeError = findNativeError()
    if (!nativeError) return
    nativeErrorContent(nativeError).textContent = ''
    clearSetupBlocker(nativeError)
    if (nativeError.parentElement) {
      nativeError.parentElement.setAttribute('data-call-settings-error-container', 'false')
    }
    nativeError.setAttribute('data-call-settings-error-visible', 'false')
    nativeError.style.display = 'none'
    nativeError.setAttribute('aria-hidden', 'true')
  }

  // With no active service, Update stays disabled until every prerequisite is
  // ready, so the save-time message never runs and the Starter sees a grey
  // button with no reason. Paint the blocker into the authored native message
  // box instead. The Stripe link reuses the dashboard's own Stripe Connect
  // control, so this controller never starts OAuth itself.
  function setupBlocker(value) {
    if (!cardMode || editProfileMode || !value || canSubmitSettings(value)) return null
    const readiness = readinessState(value)
    if (!readiness.calendar || !readiness.availability) {
      return {
        reason: 'calendar',
        message: 'To turn on paid calls, first connect your calendar and set your availability.',
      }
    }
    if (!readiness.stripe) {
      return {
        reason: 'stripe',
        message: 'To turn on paid calls, connect Stripe first. Stripe sends call payments to you.',
        label: 'Connect Stripe',
      }
    }
    if (!readiness.charges) {
      return {
        reason: 'charges',
        message: 'To turn on paid calls, finish your Stripe setup first. Stripe must be able to accept payments.',
        label: 'Finish Stripe setup',
      }
    }
    return {
      reason: 'fresh',
      message: 'Your Stripe status is updating. Try again in a minute.',
    }
  }

  function clearSetupBlocker(nativeError) {
    if (nativeError.getAttribute(BLOCKER_ATTRIBUTE)) nativeError.setAttribute(BLOCKER_ATTRIBUTE, '')
  }

  function paintSetupBlocker() {
    const nativeError = findNativeError()
    if (!nativeError) return
    const blocker = busy ? null : setupBlocker(settings)
    if (!blocker) {
      if (nativeError.getAttribute(BLOCKER_ATTRIBUTE)) hideNativeError()
      return
    }
    const content = nativeErrorContent(nativeError)
    content.textContent = blocker.label ? blocker.message + ' ' : blocker.message
    if (blocker.label && typeof document.createElement === 'function') {
      const link = document.createElement('a')
      link.setAttribute('href', STRIPE_CONNECT_FALLBACK_URL)
      link.setAttribute(BLOCKER_ACTION_ATTRIBUTE, 'stripe')
      link.textContent = blocker.label
      link.addEventListener('click', openStripeConnect)
      content.appendChild(link)
    }
    ensureBusyStyles()
    nativeError.setAttribute(BLOCKER_ATTRIBUTE, blocker.reason)
    nativeError.setAttribute('data-call-settings-error-box', '')
    if (nativeError.parentElement) {
      nativeError.parentElement.setAttribute('data-call-settings-error-container', 'true')
    }
    nativeError.setAttribute('data-call-settings-error-visible', 'true')
    nativeError.style.display = 'block'
    nativeError.setAttribute('aria-hidden', 'false')
    nativeError.setAttribute('role', 'status')
  }

  function renderedControl(element) {
    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      if (node.hidden === true || (node.style && node.style.display === 'none')) return false
    }
    return true
  }

  function stripeConnectControl() {
    const starts = Array.prototype.slice.call(qsa('[data-stripe-connect-action="start"]', document))
    const tiles = Array.prototype.slice.call(qsa('[data-stripe-connect-action="earnings"]', document))
    return starts.concat(tiles).filter(renderedControl)[0] || null
  }

  function openStripeConnect(event) {
    const control = stripeConnectControl()
    // Without a Stripe control on this page, the link's own href opens the
    // dashboard, where the Stripe card lives.
    if (!control || typeof control.click !== 'function') return
    if (event && typeof event.preventDefault === 'function') event.preventDefault()
    // The click stays inside this user gesture, so the Stripe tab can open.
    control.click()
  }

  function setFieldValidity(input, message) {
    if (!input) return
    if (typeof input.setCustomValidity === 'function') input.setCustomValidity(message || '')
    input.setAttribute('aria-invalid', message ? 'true' : 'false')
  }

  function reportFieldInvalid(input, message) {
    if (!input) return
    setFieldValidity(input, message)
    if (typeof input.reportValidity === 'function') input.reportValidity()
  }

  function clearFieldValidity() {
    VALIDATED_FIELD_NAMES.forEach(function (name) {
      setFieldValidity(field(name), '')
    })
  }

  function setRadioChecked(item, checked) {
    if (!item) return
    item.checked = Boolean(checked)
    const label = closestMatch(item, 'label')
    if (!label) return
    const visual = Array.prototype.find.call(qsa('[class]', label), function (candidate) {
      return String(candidate.getAttribute('class') || '').split(/\s+/).includes('w-radio-input')
    })
    if (!visual) return
    const classes = String(visual.getAttribute('class') || '').split(/\s+/).filter(Boolean)
    const next = classes.filter(function (name) { return name !== 'w--redirected-checked' })
    if (checked) next.push('w--redirected-checked')
    visual.setAttribute('class', next.join(' '))
  }

  // canonical-profile-loader.js dispatches native input and change events on every step 6
  // control it restores. Those are not member gestures, so the shared hydration window - the
  // same one the page dirty state answers with - decides what counts as an Edit Profile change.
  // Without it a freshly hydrated page reports unsaved call settings, and a failed canonical
  // read then wedges every other step 6 field.
  function markEditProfileDirty() {
    if (!editProfileMode) return
    const dirtyState = window.__tsProfileDirtyState
    if (dirtyState && typeof dirtyState.isHydrating === 'function' && dirtyState.isHydrating()) return
    editProfileDirty = true
  }

  // Edit Profile derives the dependent field's enabled and visible state from a radio
  // change, so a canonical write has to announce itself the same way a member click does.
  function notifyRadioChange(item) {
    if (!editProfileMode || !item || typeof item.dispatchEvent !== 'function') return
    const dirtyState = window.__tsProfileDirtyState
    const announce = function () {
      item.dispatchEvent(new CustomEvent('change', { bubbles: true }))
    }
    applyingCanonicalRender = true
    try {
      // Canonical settings may arrive after profile hydration has finished.
      // Suppress the shared capture listener as well as our own change listener.
      if (dirtyState && typeof dirtyState.runHydrationSync === 'function') {
        dirtyState.runHydrationSync(announce)
      } else {
        announce()
      }
    } finally {
      applyingCanonicalRender = false
    }
  }

  function pillLabel(item) {
    return String(item.textContent || '')
      .replace(/\u00a0/g, ' ')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase()
  }

  function warnUnresolvedStatusPill(name, candidates) {
    if (!candidates.length || statusPillWarned) return
    if (hostname !== STAGING_HOST && window.STARTERS_DEBUG !== true) return
    statusPillWarned = true
    console.warn(
      '[paid-call-settings] no authored status pill reads "' + name + '", so the canonical ' + name +
        ' state cannot be shown. Authored pill copy: ' +
        (Array.prototype.map.call(candidates, pillLabel).join(' | ') || '(empty)'),
    )
  }

  function output(name) {
    const canonical = qs('[data-call-settings-output="' + name + '"]', uiScope || root)
    if (canonical || (name !== 'on' && name !== 'off')) return canonical
    const candidates = qsa(AUTHORED_STATUS_PILL_SELECTOR, uiScope || root)
    const authored = Array.prototype.find.call(candidates, function (item) {
      return pillLabel(item) === name
    }) || null
    if (authored) authored.setAttribute('data-call-settings-output', name)
    else warnUnresolvedStatusPill(name, candidates)
    return authored
  }

  function leafElements(element) {
    if (!element) return []
    const children = element.children ? Array.prototype.slice.call(element.children) : []
    if (!children.length) return [element]
    return children.reduce(function (found, child) {
      return found.concat(leafElements(child))
    }, [])
  }

  // An amount only owns the whole price when no sibling continues it, so a
  // trailing cents or digit fragment leaves the tile Designer-owned instead of
  // being painted over into a doubled amount.
  function endsAuthoredAmount(leaves, index) {
    const leaf = leaves[index]
    const next = leaves[index + 1]
    if (!leaf || !next) return true
    if (leaf.parentElement !== next.parentElement) return true
    return !AUTHORED_PRICE_NUMBER.test(String(next.textContent || '').trim())
  }

  // The current native Webflow Paid card predates the canonical price output, so
  // the canonical hook always wins and this resolves the existing tile only as a
  // fallback. Prefer the leaf that already displays a complete currency amount.
  // The published Webflow component splits "$" and "150" into adjacent sibling
  // spans, so that exact shape is also safe: paint only the numeric sibling and
  // preserve the authored currency span. With no unique amount the tile stays
  // Designer-owned and nothing is painted.
  function authoredPriceTarget() {
    if (!cardMode) return null
    const card = qs(AUTHORED_PRICE_CARD_SELECTOR, uiScope || root)
    if (!card) return null
    const leaves = leafElements(card)
    const complete = leaves.filter(function (leaf) {
      return AUTHORED_PRICE_AMOUNT.test(String(leaf.textContent || '').trim())
    })
    if (complete.length > 1) return null
    if (complete.length === 1) {
      const index = leaves.indexOf(complete[0])
      return endsAuthoredAmount(leaves, index)
        ? { target: complete[0], mode: 'currency', prefix: null }
        : null
    }

    const split = []
    leaves.forEach(function (leaf, index) {
      const number = leaves[index + 1]
      if (
        String(leaf.textContent || '').trim() === '$' &&
        number &&
        leaf.parentElement === number.parentElement &&
        AUTHORED_PRICE_NUMBER.test(String(number.textContent || '').trim()) &&
        endsAuthoredAmount(leaves, index + 1)
      ) {
        split.push({ target: number, mode: 'number', prefix: leaf })
      }
    })
    return split.length === 1 ? split[0] : null
  }

  function paintAuthoredPrice(rate, emptyText) {
    const resolved = authoredPriceTarget() || authoredPrice
    if (!resolved) return
    const target = resolved.target
    if (!authoredPrice || authoredPrice.target !== target || authoredPrice.mode !== resolved.mode) {
      authoredPrice = {
        target: target,
        text: String(target.textContent || ''),
        mode: resolved.mode,
        prefix: resolved.prefix,
        prefixDisplay: resolved.prefix ? resolved.prefix.style.display : '',
      }
    }
    const formatted = rate ? formatUsd(rate.price_cents) : String(emptyText || authoredPrice.text)
    if (authoredPrice.prefix) authoredPrice.prefix.style.display = rate ? authoredPrice.prefixDisplay : 'none'
    target.textContent = rate && resolved.mode === 'number'
      ? formatted.replace(/^\$\s*/, '')
      : formatted
  }

  function formatUsd(cents) {
    const amount = Number(cents || 0) / 100
    const safeAmount = Number.isFinite(amount) ? amount : 0
    if (typeof Intl !== 'undefined' && Intl && typeof Intl.NumberFormat === 'function') {
      try {
        return new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: 'USD',
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(safeAmount)
      } catch (error) {
        return '$' + safeAmount.toFixed(2)
      }
    }
    return '$' + safeAmount.toFixed(2)
  }

  function show(element, visible) {
    if (!element) return
    element.hidden = !visible
    element.style.display = visible ? '' : 'none'
  }

  function setBusy(nextBusy) {
    busy = nextBusy
    paintSaveBusy(nextBusy)
    const buttons = ['open', 'close', 'save', 'disable'].map(action).filter(Boolean)
    buttons.forEach(function (button) {
      button.style.pointerEvents = nextBusy ? 'none' : ''
      button.style.opacity = nextBusy ? '0.6' : ''
      const nativeButton = button.matches && button.matches('button, input')
        ? button
        : qs('button, input', button)
      if (nativeButton) nativeButton.disabled = nextBusy
    })
    if (!nextBusy && settings) {
      const service = canonicalService(settings)
      setActionEnabled(action('save'), canSubmitSettings(settings))
      setActionEnabled(action('disable'), Boolean(service))
      if (document.documentElement.getAttribute(STATUS_ATTRIBUTE) !== 'error') paintSetupBlocker()
    }
  }

  function refreshSubmitEnabled() {
    if (busy || !settings) return
    setActionEnabled(action('save'), canSubmitSettings(settings))
    paintSetupBlocker()
  }

  function setActionEnabled(button, enabled) {
    if (!button) return
    button.setAttribute('aria-disabled', enabled ? 'false' : 'true')
    button.style.pointerEvents = enabled ? '' : 'none'
    button.style.opacity = enabled ? '' : '0.5'
    const nativeButton = button.matches && button.matches('button, input')
      ? button
      : qs('button, input', button)
    if (nativeButton) nativeButton.disabled = !enabled
  }

  function ensureBusyStyles() {
    if (!document.head || typeof document.createElement !== 'function') return
    if (document.getElementById && document.getElementById(BUSY_STYLE_ID)) return
    const style = document.createElement('style')
    style.id = BUSY_STYLE_ID
    style.textContent =
      '@keyframes ts-call-settings-spin{to{transform:rotate(360deg)}}' +
      '[data-call-settings-busy="true"]:not([data-call-settings-native-spinner="true"])::after{' +
      'content:"";display:inline-block;width:.85em;height:.85em;margin-left:.5em;' +
      'border:2px solid currentColor;border-right-color:transparent;border-radius:50%;' +
      'vertical-align:-.1em;animation:ts-call-settings-spin .7s linear infinite}' +
      '[data-call-settings-busy="true"] [data-call-settings-icon="success"],' +
      '[data-call-settings-busy="true"] [data-opp-element="loading-hide"],' +
      '[data-call-settings-busy="true"] [loading-hide]{' +
      'display:none!important}' +
      '[data-call-settings-error-visible="true"].w-form-fail{display:block!important}' +
      '[data-call-settings-error-container="true"]{flex-wrap:wrap!important}' +
      // The authored error box also carries the site's .hide class (width:0;
      // height:0;overflow:hidden), so restore all three, not only the width.
      // Free and Paid share this style element, so both must inject the same rules.
      '[data-call-settings-error-box][data-call-settings-error-visible="true"]{' +
      'flex:0 0 100%;width:100%;max-width:100%;min-width:0;box-sizing:border-box;' +
      'height:auto;overflow:visible}'
    document.head.appendChild(style)
  }

  function paintSaveBusy(nextBusy) {
    const saveButton = action('save')
    if (!saveButton) return
    ensureBusyStyles()
    const spinner = qs('[data-button-spinner], [loading-spinner]', saveButton)
    const successIcon = qs(
      '[data-call-settings-icon="success"], [data-opp-element="loading-hide"], [loading-hide]',
      saveButton
    )
    saveButton.setAttribute('data-call-settings-native-spinner', spinner ? 'true' : 'false')
    saveButton.setAttribute('data-opp-loading', nextBusy ? 'true' : 'false')
    saveButton.setAttribute('data-call-settings-busy', nextBusy ? 'true' : 'false')
    saveButton.setAttribute('aria-busy', nextBusy ? 'true' : 'false')
    if (spinner) {
      spinner.hidden = !nextBusy
      spinner.setAttribute('aria-hidden', nextBusy ? 'false' : 'true')
      spinner.style.display = nextBusy ? 'flex' : 'none'
    }
    if (successIcon) {
      successIcon.hidden = nextBusy
      successIcon.style.display = nextBusy ? 'none' : ''
    }
  }

  function clearRenderedState(message) {
    settings = null
    pendingBuildIntent = null
    setBusy(false)
    sessionMemberId = null
    sessionAuthScope = null
    // Edit Profile shows these controls while the canonical GET is still in flight, so a
    // pre-load reset would wipe hydrated or typed answers the member can see.
    if (!editProfileMode) {
      const enabledInput = field('enabled')
      const titleInput = field('title')
      const priceInput = field('price')
      const durationInput = field('duration')
      setRadioChecked(enabledInput, false)
      if (titleInput) titleInput.value = ''
      if (priceInput) priceInput.value = ''
      if (durationInput) durationInput.value = String(FIXED_DURATION_MINUTES)
      const disabledInput = disabledField()
      setRadioChecked(disabledInput, true)
    }
    clearFieldValidity()
    qsa('[data-paid-call-prerequisite]', uiScope || root).forEach(function (item) {
      item.setAttribute('data-ready', 'false')
    })
    root.setAttribute('data-paid-call-duration-current', '')
    root.setAttribute('data-paid-call-duration-required', String(FIXED_DURATION_MINUTES))
    root.setAttribute('data-paid-call-enabled', 'false')
    root.setAttribute('data-paid-call-bookable', 'false')
    root.setAttribute('data-paid-call-rate-state', '')
    setActionEnabled(action('save'), false)
    setActionEnabled(action('disable'), false)
    const priceOutput = output('price')
    if (priceOutput) priceOutput.textContent = 'Not set'
    else paintAuthoredPrice(null, 'Not set')
    paintStatusPills()
    setMessage(message)
  }

  function failClosedSession(error) {
    const code = error && error.code
    const message = String((error && error.message) || '')
    if (
      code !== 'MEMBER_SESSION_MISSING' &&
      code !== 'MEMBER_SCOPE_CHANGED' &&
      Number(error && error.status) !== 401 &&
      message !== 'No Memberstack session'
    ) return false
    refreshVersion += 1
    setStatus('error')
    clearRenderedState('Sign in to manage paid calls.')
    setBusy(false)
    return true
  }

  function currentRender(version, memberId) {
    return version === refreshVersion && memberId === sessionMemberId
  }

  function beginWrite(memberId) {
    let resolve
    const done = new Promise(function (finish) { resolve = finish })
    const write = { memberId: memberId, done: done, resolve: resolve }
    activeWrite = write
    return write
  }

  function finishWrite(write) {
    if (activeWrite === write) activeWrite = null
    write.resolve()
    if (write.failed) {
      prerequisiteRefreshQueued = false
      return
    }
    flushQueuedPrerequisiteRefresh()
  }

  function startReceiptCleanup() {
    const cleanup = consumePendingBuildIntent()
      .catch(function () {})
      .then(function () { if (receiptCleanup === cleanup) receiptCleanup = null })
    receiptCleanup = cleanup
    return cleanup
  }

  async function settleReceiptCleanup() {
    while (receiptCleanup) {
      const pending = receiptCleanup
      await pending
      if (receiptCleanup === pending) receiptCleanup = null
    }
  }

  function beginAuthTransition() {
    const transition = {}
    authTransitionPending = transition
    return transition
  }

  function finishAuthTransition(transition) {
    if (authTransitionPending !== transition) return
    authTransitionPending = null
    flushQueuedPrerequisiteRefresh()
  }

  function flushQueuedPrerequisiteRefresh() {
    if (!prerequisiteRefreshQueued || activeWrite || authTransitionPending) return
    prerequisiteRefreshQueued = false
    refreshFromPrerequisite().catch(function () {})
  }

  function render(value) {
    settings = value
    const service = canonicalService(value)
    explicitIntent = null
    editProfileDirty = false
    editProfileReady = true
    const readiness = readinessState(value)
    const durationMatches = !service || Number(service.duration) === FIXED_DURATION_MINUTES
    const enabledInput = field('enabled')
    const titleInput = field('title')
    const priceInput = field('price')
    const durationInput = field('duration')
    const confirmedRate = displayableRate(service)
    const rateNeedsCorrection = Boolean(service) && !confirmedRate
    const bookable = readiness.bookable && durationMatches && !rateNeedsCorrection

    setRadioChecked(enabledInput, Boolean(service))
    const disabledInput = disabledField()
    setRadioChecked(disabledInput, !service)
    notifyRadioChange(service ? enabledInput : disabledInput)
    if (titleInput) titleInput.value = service ? service.title || '' : 'Paid Consultation Call'
    if (priceInput) priceInput.value = confirmedRate ? Number(confirmedRate.price_cents) / 100 : ''
    if (durationInput) durationInput.value = String(FIXED_DURATION_MINUTES)
    // A receipt canonical already satisfies would repaint the values canonical
    // just painted, so it is retired in the background rather than announced.
    const unsavedIntent = pendingCreateOverlay(value)
    if (unsavedIntent) {
      setRadioChecked(enabledInput, true)
      setRadioChecked(disabledInput, false)
      notifyRadioChange(enabledInput)
      if (titleInput) titleInput.value = unsavedIntent.title
      if (priceInput) priceInput.value = String(unsavedIntent.price_dollars)
      explicitIntent = 'enabled'
    }
    clearFieldValidity()
    root.setAttribute(
      'data-paid-call-duration-current',
      service ? String(Number(service.duration || 0)) : '',
    )
    root.setAttribute('data-paid-call-duration-required', String(FIXED_DURATION_MINUTES))

    Object.keys(readiness).forEach(function (name) {
      qsa('[data-paid-call-prerequisite="' + name + '"]', uiScope || root).forEach(function (item) {
        item.setAttribute('data-ready', readiness[name] ? 'true' : 'false')
      })
    })

    root.setAttribute('data-paid-call-enabled', service ? 'true' : 'false')
    root.setAttribute('data-paid-call-bookable', bookable ? 'true' : 'false')
    const pendingRate = unsavedIntent ? { price_cents: unsavedIntent.price_dollars * 100 } : null
    const suggestion = service || pendingRate ? null : importedRateSuggestion(value)
    const cardStateTarget = uiScope || root
    cardStateTarget.setAttribute('data-paid-call-card-state', service ? 'on' : 'off')
    root.setAttribute('data-paid-call-rate-source', suggestion ? suggestion.source : '')
    root.setAttribute('data-paid-call-rate-state', rateNeedsCorrection ? 'correction-required' : '')
    // A pending Build Profile receipt must stay declinable even before scheduling
    // and Stripe are ready, so Save is live whenever Off is the current choice.
    // An enable still needs those prerequisites before Save can run.
    setActionEnabled(action('save'), canSubmitSettings(value))
    setActionEnabled(action('disable'), Boolean(service))
    const priceOutput = output('price')
    const displayedRate = service
      ? (confirmedRate || correctionRequiredRate(service))
      : (pendingRate || suggestion)
    if (priceOutput) {
      priceOutput.textContent = displayedRate ? formatUsd(displayedRate.price_cents) : 'Not set'
    } else {
      paintAuthoredPrice(displayedRate, 'Not set')
    }
    if (!service && suggestion && priceInput) priceInput.value = Number(suggestion.price_cents) / 100
    paintStatusPills()
    setMessage(
      unsavedIntent
        ? prerequisitesReady(value)
          ? 'Your Build Profile choice is ready. Select Update to save paid calls.'
          : 'Your Build Profile choice is saved. Complete Calendar, Availability, and Stripe setup to turn on paid calls.'
        : service
        ? rateNeedsCorrection
          ? 'Paid calls are not bookable: update this service to a whole-dollar rate from $1 to $1,000.'
          : Number(service.duration) !== FIXED_DURATION_MINUTES
          ? 'Update this service to the required 60-minute Paid Call duration.'
          : readiness.bookable
          ? 'Paid calls are on and bookable.'
          : 'Paid calls are saved, but a prerequisite needs attention.'
        : suggestion
          ? suggestion.source === 'admin_prebuilt'
            ? 'Paid calls are off. Confirm the suggested rate to turn them on.'
            : 'Paid calls are off. Confirm the imported V2 rate to turn them on.'
          : prerequisitesReady(value)
          ? 'Paid calls are off. Add a rate to turn them on.'
          : 'Complete the required setup before you turn on paid calls.',
    )
    setStatus('ready')
    paintSetupBlocker()
    emit('starterPaidCallSettingsChanged', {
      active: Boolean(service),
      bookable: bookable,
      readiness: readiness,
    })
    return value
  }

  async function readCanonicalSettings(expectedScope) {
    const value = await xanoRequest('/starter/paid-call-settings/get/v3', 'GET', undefined, expectedScope)
    if (!value || !Array.isArray(value.services) || !value.readiness) {
      throw new Error('Paid-call settings reader returned an invalid response')
    }
    canonicalService(value)
    return value
  }

  function idempotencyKey(actionName) {
    const uuid = window.crypto && typeof window.crypto.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : String(Date.now()) + '-' + Math.random().toString(16).slice(2)
    return 'paid-call-' + actionName + ':' + uuid
  }

  function readIntent() {
    const titleInput = field('title')
    const priceInput = field('price')
    const title = String((titleInput && titleInput.value) || '').trim()
    const rawPrice = String((priceInput && priceInput.value) || '').trim()
    const price = /^[0-9]+$/.test(rawPrice) ? Number(rawPrice) : NaN
    const duration = FIXED_DURATION_MINUTES
    clearFieldValidity()
    if (title.length < 3 || title.length > PAID_TITLE_MAX) {
      const message = 'Use a title between 3 and 140 characters.'
      reportFieldInvalid(titleInput, message)
      throw new Error(message)
    }
    if (!Number.isSafeInteger(price) || price < 1 || price > 1000) {
      const message = 'Use a whole-dollar rate from $1 to $1,000.'
      reportFieldInvalid(priceInput, message)
      throw new Error(message)
    }
    return { title: title, price_cents: price * 100, duration_minutes: duration }
  }

  function setCardEditorOpen(open) {
    if (!cardMode || editProfileMode) return
    const wrapper = cardPanel()
    if (wrapper) wrapper.style.display = open ? 'flex' : 'none'
    root.setAttribute('data-paid-call-editor-open', open ? 'true' : 'false')
  }

  async function submitIntent() {
    if (editProfileMode && !editProfileDirty) return settings
    if (explicitIntent === 'disabled') {
      // Where the surface has no Off control of its own, only the authored
      // Disable action may turn an active service off.
      if (canonicalService(settings) && !disabledField()) {
        setMessage('Use Turn off paid calls to disable the active service safely.')
        return settings
      }
      const result = await disable()
      if (result && !editProfileMode) setCardEditorOpen(false)
      return result
    }
    if (cardMode || editProfileMode) {
      const enabledInput = field('enabled')
      const disabledInput = disabledField()
      const service = canonicalService(settings)
      if (!service && explicitIntent !== 'enabled') {
        if (!enabledInput || !enabledInput.checked || (disabledInput && disabledInput.checked)) {
          if (!editProfileMode) setCardEditorOpen(false)
          return settings
        }
      }
    }
    const result = await save()
    if (result && !editProfileMode) setCardEditorOpen(false)
    return result
  }

  async function save() {
    if (receiptCleanup) await settleReceiptCleanup()
    if (busy || activeWrite || authTransitionPending) return null
    const enabledInput = field('enabled')
    if (!canonicalService(settings) && enabledInput && !enabledInput.checked) {
      setMessage('Turn on paid calls before you save these settings.')
      return null
    }
    if (!canSaveSettings(settings)) {
      setMessage('Complete the calendar and Stripe setup before you turn on paid calls.')
      return null
    }
    const version = ++refreshVersion
    const memberId = sessionMemberId
    const write = beginWrite(memberId)
    setBusy(true)
    setStatus('saving')
    try {
      const service = canonicalService(settings)
      const intent = readIntent()
      await xanoRequest('/starter/paid-call-settings/upsert/v3', 'POST', {
        config_id: service ? service.config_id : null,
        title: intent.title,
        price_cents: intent.price_cents,
        duration_minutes: intent.duration_minutes,
        expected_revision: service ? Number(service.revision || 0) : 0,
        idempotency_key: idempotencyKey('upsert'),
      })
      const canonical = await readCanonicalSettings()
      const saved = canonicalService(canonical)
      if (
        !saved ||
        saved.title !== intent.title ||
        Number(saved.price_cents) !== intent.price_cents ||
        Number(saved.duration) !== intent.duration_minutes
      ) {
        throw new Error('Paid-call settings did not match canonical readback')
      }
      await consumePendingBuildIntentBestEffort(memberId)
      write.canonical = canonical
      if (!currentRender(version, memberId)) return null
      render(canonical)
      emit('starterPaidCallWriteSuccess', { action: 'upsert', configId: saved.config_id })
      return canonical
    } catch (error) {
      write.failed = true
      if (currentRender(version, memberId)) {
        if (!failClosedSession(error)) {
          setStatus('error')
          setMessage(error && error.message ? error.message : 'Paid-call settings could not be saved.')
          emit('starterPaidCallWriteError', { action: 'upsert', message: error && error.message })
        }
      }
      throw error
    } finally {
      if (currentRender(version, memberId)) setBusy(false)
      finishWrite(write)
    }
  }

  async function refreshFromPrerequisite() {
    if (!root || !sessionMemberId) return settings
    if (receiptCleanup) await settleReceiptCleanup()
    if (!root || !sessionMemberId) return settings
    // A write may have claimed the controller while the passive cleanup settled.
    if (busy || activeWrite || authTransitionPending) {
      prerequisiteRefreshQueued = true
      return settings
    }
    hideNativeError()
    const version = ++refreshVersion
    const memberId = sessionMemberId
    try {
      const canonical = await readCanonicalSettings()
      const pending = await readPendingBuildIntent().catch(function () { return undefined })
      if (!currentRender(version, memberId) || busy) return canonical
      // A failed receipt read is not a confirmed absence: keep the pending
      // choice on the card and let a later refresh reconcile it.
      if (pending !== undefined) pendingBuildIntent = receiptCleanupOwed() ? null : pending
      render(canonical)
      if (pending !== undefined && (receiptCleanupOwed() || canonicalSatisfiesPendingIntent(canonical))) {
        startReceiptCleanup()
      }
      return canonical
    } catch (error) {
      if (currentRender(version, memberId) && !busy) {
        if (!failClosedSession(error)) {
          setStatus('error')
          setMessage('Paid-call settings could not be refreshed. Reload the page to check their current state.')
        }
      }
      throw error
    }
  }

  async function disable() {
    if (receiptCleanup) await settleReceiptCleanup()
    if (busy || activeWrite || authTransitionPending) return null
    const service = canonicalService(settings)
    if (!service) {
      if (pendingBuildIntent) {
        if (!settings) {
          setStatus('error')
          setMessage('Paid-call settings could not be confirmed. Reload and try again.')
          return null
        }
        const version = ++refreshVersion
        const memberId = sessionMemberId
        const write = beginWrite(memberId)
        setBusy(true)
        setStatus('disabling')
        try {
          await consumePendingBuildIntent()
        } catch (error) {
          write.failed = true
          if (!currentRender(version, memberId)) return null
          setStatus('error')
          setMessage('Your Build Profile choice could not be cleared. Your selection was not saved.')
          return null
        } finally {
          if (currentRender(version, memberId)) setBusy(false)
          finishWrite(write)
        }
        if (memberId !== sessionMemberId || !settings) return null
        if (currentRender(version, memberId)) render(settings)
        else setStatus('ready')
      }
      return settings
    }
    const version = ++refreshVersion
    const memberId = sessionMemberId
    const write = beginWrite(memberId)
    setBusy(true)
    setStatus('disabling')
    try {
      await xanoRequest('/starter/paid-call-settings/disable/v3', 'POST', {
        config_id: service.config_id,
        expected_revision: Number(service.revision || 0),
        idempotency_key: idempotencyKey('disable'),
      })
      const canonical = await readCanonicalSettings()
      if (canonicalService(canonical)) {
        throw new Error('Paid-call service remained active after canonical readback')
      }
      await consumePendingBuildIntentBestEffort(memberId)
      write.canonical = canonical
      if (!currentRender(version, memberId)) return null
      render(canonical)
      setMessage('Paid calls are off.')
      emit('starterPaidCallWriteSuccess', { action: 'disable', configId: service.config_id })
      return canonical
    } catch (error) {
      write.failed = true
      if (currentRender(version, memberId)) {
        if (!failClosedSession(error)) {
          setStatus('error')
          setMessage(error && error.message ? error.message : 'Paid calls could not be turned off.')
          emit('starterPaidCallWriteError', { action: 'disable', message: error && error.message })
        }
      }
      throw error
    } finally {
      if (currentRender(version, memberId)) setBusy(false)
      finishWrite(write)
    }
  }

  function authMember(value) {
    return value && Object.prototype.hasOwnProperty.call(value, 'data') ? value.data : value
  }

  function waitForAuthRetry() {
    return new Promise(function (resolve) { window.setTimeout(resolve, 250) })
  }

  function showAuthRecovery() {
    setStatus('error')
    setMessage('Paid-call settings are reconnecting. Update will resume automatically.')
    setActionEnabled(action('save'), false)
    setActionEnabled(action('disable'), false)
  }

  async function reconcileSameMemberScope(transition, notifiedMember, fallbackCanonical) {
    showAuthRecovery()
    while (
      authTransitionPending === transition &&
      notifiedMember.id === sessionMemberId &&
      settings
    ) {
      let scope = null
      try {
        scope = await currentAuthScope()
        if (authTransitionPending !== transition) return null
        const canonical = await readCanonicalSettings(scope)
        // Do not queue a read behind a receipt cleanup already in flight. Its
        // canonical owner is settled independently, and auth recovery must not
        // delay that newer canonical render.
        const cleanupPending = Boolean(receiptCleanup)
        const pending = cleanupPending
          ? undefined
          : await readPendingBuildIntent().catch(function () { return undefined })
        if (
          authTransitionPending !== transition ||
          notifiedMember.id !== sessionMemberId ||
          !settings
        ) return null
        // Memberstack can identify the signed-in member before its custom JSON is
        // ready. Re-read the private Build receipt on same-member auth recovery so
        // a missed first read does not turn a saved Paid choice into No/blank.
        if (pending !== undefined) pendingBuildIntent = receiptCleanupOwed() ? null : pending
        sessionAuthScope = scope
        prerequisiteRefreshQueued = false
        const rendered = render(canonical)
        if (!cleanupPending && (receiptCleanupOwed() || canonicalSatisfiesPendingIntent(canonical))) {
          startReceiptCleanup()
        }
        return rendered
      } catch (error) {
        if (authTransitionPending !== transition) return null
        if (error && error.code !== 'MEMBER_SCOPE_CHANGED' && failClosedSession(error)) return null
        if (fallbackCanonical && scope === sessionAuthScope) return render(fallbackCanonical)
        showAuthRecovery()
        await waitForAuthRetry()
      }
    }
    return null
  }

  async function handleAuthChange(nextMemberValue) {
    const notifiedMember = authMember(nextMemberValue)
    if (notifiedMember && notifiedMember.id) {
      const transition = beginAuthTransition()
      try {
        if (notifiedMember.id === sessionMemberId && settings) {
          return await reconcileSameMemberScope(transition, notifiedMember)
        }
        return await loadSession(notifiedMember, false)
      } finally {
        finishAuthTransition(transition)
      }
    }
    const transition = beginAuthTransition()
    try {
      const memberId = sessionMemberId
      if (!memberId || !settings) return loadSession(undefined, false)
      const pendingWrite = activeWrite && activeWrite.memberId === memberId ? activeWrite : null
      showAuthRecovery()
      if (pendingWrite) {
        await pendingWrite.done
        if (authTransitionPending !== transition) return null
        if (pendingWrite.failed) return null
      }
      if (memberId !== sessionMemberId || !settings) return null
      let liveMember = null
      while (authTransitionPending === transition && memberId === sessionMemberId && settings) {
        try {
          liveMember = await currentMember(true)
          break
        } catch (error) {
          if (authTransitionPending !== transition) return null
          if (failClosedSession(error)) return null
          showAuthRecovery()
          await waitForAuthRetry()
        }
      }
      if (!liveMember || authTransitionPending !== transition) return null
      if (liveMember.id !== memberId) return await loadSession(liveMember, false)
      return await reconcileSameMemberScope(
        transition,
        liveMember,
        pendingWrite && pendingWrite.canonical,
      )
    } finally {
      if (authTransitionPending === transition && settings && sessionMemberId) {
        setActionEnabled(action('save'), canSubmitSettings(settings))
        setActionEnabled(action('disable'), Boolean(canonicalService(settings)))
      }
      finishAuthTransition(transition)
    }
  }

  async function loadSession(memberValue, useSharedMember) {
    const version = ++refreshVersion
    clearRenderedState('Loading paid-call settings…')
    setStatus('loading')
    try {
      const member = memberValue === undefined
        ? await currentMember(!useSharedMember)
        : authMember(memberValue)
      if (version !== refreshVersion) return null
      if (!member || !member.id) {
        setStatus('error')
        setMessage('Sign in to manage paid calls.')
        return null
      }
      sessionMemberId = member.id
      const pending = await readPendingBuildIntent().catch(function () { return null })
      if (version !== refreshVersion) return null
      pendingBuildIntent = receiptCleanupOwed() ? null : pending
      await waitForSchedulingAuth()
      if (version !== refreshVersion) return null
      sessionAuthScope = await currentAuthScope()
      if (!currentRender(version, member.id)) return null
      const pendingWrite = activeWrite && activeWrite.memberId === member.id ? activeWrite : null
      if (pendingWrite) {
        await pendingWrite.done
        if (!currentRender(version, member.id)) return null
        let liveMember = null
        try {
          liveMember = await currentMember(true)
        } catch (error) {
          liveMember = null
        }
        if (!currentRender(version, member.id)) return null
        if (!liveMember || !liveMember.id) {
          setStatus('error')
          clearRenderedState('Sign in to manage paid calls.')
          return null
        }
        if (liveMember.id !== member.id) return loadSession(liveMember, false)
      }
      let canonical
      try {
        canonical = await readCanonicalSettings()
      } catch (error) {
        if (!pendingWrite || !pendingWrite.canonical) throw error
        let fallbackMember = null
        try {
          fallbackMember = await currentMember(true)
        } catch (memberError) {
          fallbackMember = null
        }
        if (!currentRender(version, member.id)) return null
        if (!fallbackMember || !fallbackMember.id) {
          setStatus('error')
          clearRenderedState('Sign in to manage paid calls.')
          return null
        }
        if (fallbackMember.id !== member.id) return loadSession(fallbackMember, false)
        return render(pendingWrite.canonical)
      }
      if (!currentRender(version, member.id)) return null
      const rendered = render(canonical)
      if (receiptCleanupOwed() || canonicalSatisfiesPendingIntent(canonical)) {
        startReceiptCleanup()
      }
      return rendered
    } catch (error) {
      if (version === refreshVersion) {
        setStatus('error')
        clearRenderedState('Paid-call settings are unavailable. Your account was not changed.')
        console.warn('[paid-call-settings] initialization failed:', error && error.message)
      }
      return null
    }
  }

  function wireAuthChanges() {
    const memberstack = window.$memberstackDom
    if (
      !memberstack ||
      typeof memberstack.getCurrentMember !== 'function' ||
      typeof memberstack.onAuthChange !== 'function'
    ) {
      window.setTimeout(wireAuthChanges, 100)
      return
    }
    if (memberstack === wiredMemberstack) return
    wiredMemberstack = memberstack
    const resolvers = memberstackReadyResolvers
    memberstackReadyResolvers = []
    resolvers.forEach(function (resolve) {
      resolve(memberstack)
    })
    memberstack.onAuthChange(handleAuthChange)
  }

  function waitForMemberstack() {
    const memberstack = window.$memberstackDom
    if (memberstack && typeof memberstack.getCurrentMember === 'function') {
      return Promise.resolve(memberstack)
    }
    return new Promise(function (resolve) {
      memberstackReadyResolvers.push(resolve)
    })
  }

  function waitForSiteMemberReady() {
    const memberReady = window.memberReady
    if (!memberReady || typeof memberReady.then !== 'function') return Promise.resolve()
    // This site signal marks Memberstack bootstrap completion, but it resolves
    // an empty object for every visitor. Use it only as a barrier; loadSession
    // still takes a fresh live Memberstack identity snapshot after it settles.
    // A missing site-level signal must not leave settings in Loading forever.
    return new Promise(function (resolve) {
      let readyTimer = null
      let settled = false
      let timedOut = false
      function finish() {
        if (settled) return
        settled = true
        if (readyTimer !== null && typeof window.clearTimeout === 'function') {
          window.clearTimeout(readyTimer)
        }
        resolve()
      }
      function settleReady() {
        if (!timedOut) {
          finish()
          return
        }
        currentMember(true)
          .then(function (member) { return handleAuthChange(member) })
          .catch(function () {})
      }
      readyTimer = window.setTimeout(function () {
        timedOut = true
        finish()
      }, SITE_MEMBER_READY_WAIT_MS)
      Promise.resolve(memberReady).then(settleReady, settleReady)
    })
  }

  let schedulingAuthWait = null

  function schedulingAuthReady() {
    return (
      typeof window.__tsSchedulingAuthGetScope === 'function' &&
      typeof window.__tsSchedulingAuthFetch === 'function'
    )
  }

  function waitForSchedulingAuth() {
    if (schedulingAuthReady()) return Promise.resolve()
    if (schedulingAuthWait) return schedulingAuthWait
    schedulingAuthWait = new Promise(function (resolve) {
      let attempts = 0
      function check() {
        if (schedulingAuthReady()) {
          resolve()
          return
        }
        attempts += 1
        if (attempts >= AUTH_BRIDGE_WAIT_ATTEMPTS) {
          console.warn(
            '[paid-call-settings] scheduling-auth bridge never installed on ' +
              window.location.pathname +
              '; canonical paid-call reads and writes cannot be authenticated',
          )
          resolve()
          return
        }
        window.setTimeout(check, AUTH_BRIDGE_WAIT_INTERVAL_MS)
      }
      check()
    })
    return schedulingAuthWait
  }

  function bind() {
    if (bound) return
    bound = true
    normalizeCardRadioGroup()
    ensureAccessibilityLabels()
    const form =
      qs('[data-call-settings-element="form"]', root) ||
      qs('[data-paid-call-element="form"]', root) ||
      (cardMode ? qs('[data-availability-element="availability-form"]', root) : null)
    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault()
        submitIntent().catch(function () {})
      })
    }
    const saveButton = action('save')
    if (saveButton) {
      saveButton.addEventListener('click', function (event) {
        event.preventDefault()
        hideNativeError()
        // The authored Update control is wired either as a plain element this
        // controller intercepts or as the native form's own submit control. The
        // native shape is gated by browser constraint validation, so gate the
        // intercepted shape the same way: the native Webflow form still owns
        // which fields are required and still shows its own validation UI.
        clearFieldValidity()
        if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) return
        submitIntent().catch(function () {})
      })
    }
    const disableButton = action('disable')
    if (disableButton) {
      disableButton.addEventListener('click', function (event) {
        event.preventDefault()
        disable().catch(function () {})
      })
    }
    const enabledInput = field('enabled')
    if (enabledInput) {
      // The overlay already checks Yes, so re-answering it emits no change event.
      enabledInput.addEventListener('click', function () {
        if (applyingCanonicalRender) return
        if (!pendingCreateOverlay(settings) || !canSaveSettings(settings)) return
        explicitIntent = 'enabled'
        markEditProfileDirty()
        refreshSubmitEnabled()
      })
      enabledInput.addEventListener('change', function () {
        if (applyingCanonicalRender) return
        const disabledInput = disabledField()
        if (enabledInput.checked) explicitIntent = 'enabled'
        // The legacy Paid surface authors no Off control, so a member's uncheck
        // is the off choice there for a pending receipt or an active service.
        else if (!disabledInput && (pendingBuildIntent || canonicalService(settings))) {
          explicitIntent = 'disabled'
        }
        markEditProfileDirty()
        setRadioChecked(enabledInput, enabledInput.checked)
        if ((cardMode || editProfileMode) && enabledInput.checked) setRadioChecked(disabledInput, false)
        clearFieldValidity()
        refreshSubmitEnabled()
        if (!enabledInput.checked && canonicalService(settings)) {
          setMessage('Use Turn off paid calls to disable the active service safely.')
        }
      })
    }
    const disabledInput = disabledField()
    if (disabledInput) {
      disabledInput.addEventListener('change', function () {
        if (applyingCanonicalRender) return
        if (disabledInput.checked) explicitIntent = 'disabled'
        markEditProfileDirty()
        setRadioChecked(disabledInput, disabledInput.checked)
        if (disabledInput.checked) setRadioChecked(enabledInput, false)
        clearFieldValidity()
        refreshSubmitEnabled()
      })
    }
    VALIDATED_FIELD_NAMES.forEach(function (name) {
      const input = field(name)
      if (!input) return
      input.addEventListener('input', function () {
        if (applyingCanonicalRender) return
        markEditProfileDirty()
        setFieldValidity(input, '')
      })
    })
    bindOpenAction()
    const closeButton = action('close')
    if (closeButton) {
      closeButton.addEventListener('click', function (event) {
        event.preventDefault()
        if (settings) render(settings)
        setCardEditorOpen(false)
      })
    }
    ;['starterSchedulingConnectionStateChanged', 'starterStripeConnectReady'].forEach(function (name) {
      window.addEventListener(name, function (event) {
        if (name === 'starterSchedulingConnectionStateChanged' && event && event.detail && event.detail.state === 'loading') return
        refreshFromPrerequisite().catch(function () {})
      })
    })
    wireAuthChanges()
  }

  async function initialize() {
    if (initializationPromise) return initializationPromise
    locateRoot()
    if (!root) {
      waitForRoot()
      return null
    }
    initializationPromise = (async function () {
      stopRootWait()
      uiScope = cardMode ? findCallCardScope(root) : root
      watchUiScope()
      if (cardMode && !editProfileMode) setCardEditorOpen(false)
      bind()
      await waitForMemberstack()
      await waitForSiteMemberReady()
      return loadSession(undefined, false)
    })()
    try {
      return await initializationPromise
    } finally {
      initializationPromise = null
    }
  }

  window.StarterPaidCallSettings = {
    initialize: initialize,
    read: readCanonicalSettings,
    save: save,
    disable: disable,
    submit: submitIntent,
    hasChanges: function () { return editProfileMode && editProfileDirty },
    isReady: function () { return !editProfileMode || editProfileReady },
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true })
  } else {
    initialize()
  }
})()
