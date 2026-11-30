const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(require.resolve('./paid-call-settings.js'), 'utf8')
const API_BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd'

test('the Paid error visibility rule outranks Webflow hide utilities', async () => {
  const result = load({
    cardMode: true,
    routes: {
      '/starter/paid-call-settings/get/v3': () => ({
        ok: false,
        status: 500,
        json: async () => ({ message: 'Paid settings unavailable' }),
      }),
    },
  })
  await settle()

  result.dom.nativeError.style.display = 'none'
  assert.equal(computedStyle(result.document, result.dom.nativeError).display, 'block')
})

test('names every Paid card control and exposes status updates to assistive technology', async () => {
  const result = load({ cardMode: true, initial: canonical({ services: [] }) })
  await settle()

  assert.equal(result.dom.open.getAttribute('aria-label'), 'Edit paid call settings')
  assert.equal(result.dom.close.getAttribute('aria-label'), 'Cancel paid call settings')
  assert.equal(result.dom.save.getAttribute('aria-label'), 'Update paid call settings')
  assert.equal(result.dom.enabled.getAttribute('aria-label'), 'Yes, enable paid calls')
  assert.equal(result.dom.disabled.getAttribute('aria-label'), 'No, keep paid calls off')
  assert.equal(result.dom.title.getAttribute('aria-label'), 'Paid call description')
  assert.equal(result.dom.price.getAttribute('aria-label'), 'Paid call rate per hour')
  assert.equal(result.dom.price.getAttribute('type'), 'number')
  assert.equal(result.dom.price.getAttribute('inputmode'), 'numeric')
  assert.equal(result.dom.price.getAttribute('step'), '1')
  assert.equal(result.dom.price.getAttribute('min'), '1')
  assert.equal(result.dom.price.getAttribute('max'), '1000')
  assert.equal(result.dom.statusOutput.getAttribute('role'), 'status')
  assert.equal(result.dom.statusOutput.getAttribute('aria-live'), 'polite')
})

test('preserves authored accessible names', async () => {
  const result = load({ cardMode: true, initial: canonical({ services: [] }), beforeLoad(dom) {
    dom.open.setAttribute('aria-labelledby', 'paid-call-edit-label')
    dom.price.setAttribute('aria-label', 'Authored price label')
    dom.enabled.parentElement.textContent = 'Authored enable label'
  } })
  await settle()

  assert.equal(result.dom.open.getAttribute('aria-labelledby'), 'paid-call-edit-label')
  assert.equal(result.dom.open.getAttribute('aria-label'), null)
  assert.equal(result.dom.price.getAttribute('aria-label'), 'Authored price label')
  assert.equal(result.dom.enabled.getAttribute('aria-label'), null)
})

test('preserves authored Webflow action text', async () => {
  const result = load({ cardMode: true, initial: canonical({ services: [] }), beforeLoad(dom) {
    dom.open.textContent = 'Edit'
    dom.close.textContent = 'Cancel'
    dom.save.textContent = 'Update'
  } })
  await settle()

  assert.equal(result.dom.open.getAttribute('aria-label'), null)
  assert.equal(result.dom.close.getAttribute('aria-label'), null)
  assert.equal(result.dom.save.getAttribute('aria-label'), null)
})

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

class El {
  constructor(tag = 'div', attrs = {}) {
    this.tagName = tag.toUpperCase()
    this.attributes = {}
    this.style = {}
    this.value = ''
    this.checked = false
    this.disabled = false
    this.validationMessage = ''
    this.reportValidityCalls = 0
    this.textContent = ''
    this.listeners = new Map()
    this.children = []
    this.parentElement = null
    Object.entries(attrs).forEach(([name, value]) => this.setAttribute(name, value))
  }

  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return this.attributes[name] ?? null }
  matches(selector) {
    return selector.split(',').some((part) => {
      const candidate = part.trim()
      if (candidate.startsWith('.')) {
        return String(this.getAttribute('class') || '').split(/\s+/).includes(candidate.slice(1))
      }
      const attr = candidate.match(/^\[([^=\]]+)(?:="([^"]+)")?\]$/)
      if (attr) {
        return this.getAttribute(attr[1]) !== null && (!attr[2] || this.getAttribute(attr[1]) === attr[2])
      }
      return candidate.toUpperCase() === this.tagName
    })
  }
  append(...children) {
    children.forEach((child) => {
      child.parentElement = this
      this.children.push(child)
    })
  }
  appendChild(child) { this.append(child); return child }
  addEventListener(name, listener) {
    const listeners = this.listeners.get(name) || []
    listeners.push(listener)
    this.listeners.set(name, listeners)
  }
  setCustomValidity(message) { this.validationMessage = String(message || '') }
  descendants() {
    return this.children.reduce((found, child) => found.concat(child, child.descendants()), [])
  }
  // A real <form> aggregates the validity of its submittable descendants; an
  // input reports only its own.
  reportValidity() {
    this.reportValidityCalls += 1
    if (this.tagName === 'FORM') {
      return this.descendants().every((node) => node.validationMessage === '')
    }
    return this.validationMessage === ''
  }
  async dispatch(name) {
    const event = { type: name, preventDefault() {} }
    await Promise.all((this.listeners.get(name) || []).map((listener) => listener(event)))
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  querySelectorAll(selector) {
    const matches = []
    this.children.forEach((child) => {
      if (child.matches(selector)) matches.push(child)
      matches.push(...child.querySelectorAll(selector))
    })
    return matches
  }
}

function matchesCompound(element, selector) {
  const tokens = selector.match(/\[[^\]]+\]|\.[\w-]+|[\w-]+/g) || []
  return tokens.length > 0 && tokens.every((token) => element.matches(token))
}

function matchesSelector(element, selector) {
  const parts = selector.trim().split(/\s+/)
  let candidate = element
  if (!matchesCompound(candidate, parts.pop())) return false
  while (parts.length) {
    const part = parts.pop()
    candidate = candidate.parentElement
    while (candidate && !matchesCompound(candidate, part)) candidate = candidate.parentElement
    if (!candidate) return false
  }
  return true
}

function computedStyle(document, element) {
  const declarations = {}
  const apply = (name, value, important, order) => {
    const current = declarations[name]
    if (!current || (important && !current.important) || important === current.important && order >= current.order) {
      declarations[name] = { value, important, order }
    }
  }
  Object.entries(element.style).forEach(([name, value]) => apply(name, value, false, 1000000))
  let order = 0
  document.head.children.forEach((sheet) => {
    const rules = String(sheet.textContent || '').matchAll(/([^{}]+)\{([^{}]+)\}/g)
    for (const rule of rules) {
      rule[1].split(',').forEach((selector) => {
        if (!matchesSelector(element, selector)) return
        rule[2].split(';').forEach((entry) => {
          const separator = entry.indexOf(':')
          if (separator < 0) return
          const name = entry.slice(0, separator).trim()
          const raw = entry.slice(separator + 1).trim()
          const important = /!important\s*$/.test(raw)
          apply(name, raw.replace(/!important\s*$/, ''), important, order)
        })
      })
      order += 1
    }
  })
  return Object.fromEntries(Object.entries(declarations).map(([name, entry]) => [name, entry.value]))
}

function effectiveContrastRatio(foreground, background, opacity = 1) {
  const parse = (hex) => {
    const value = hex.replace('#', '')
    return [0, 2, 4].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16))
  }
  const composite = (channel) => channel * opacity + 255 * (1 - opacity)
  const luminance = (rgb) => {
    const channels = rgb.map((channel) => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  }
  const foregroundLuminance = luminance(parse(foreground).map(composite))
  const backgroundLuminance = luminance(parse(background).map(composite))
  const lighter = Math.max(foregroundLuminance, backgroundLuminance)
  const darker = Math.min(foregroundLuminance, backgroundLuminance)
  return (lighter + 0.05) / (darker + 0.05)
}

function canonical(overrides = {}) {
  return {
    stripe_environment: 'live',
    readiness: {
      calendar_connected: true,
      availability_configured: true,
      stripe_connect_linked: true,
      stripe_charges_enabled: true,
      stripe_readiness_fresh: true,
      paid_call_enabled: false,
      bookable: false,
      ...(overrides.readiness || {}),
    },
    services: overrides.services || [],
    suggestion: overrides.suggestion || null,
  }
}

function importedSuggestion(priceCents = 35000) {
  return {
    price_cents: priceCents,
    currency: 'usd',
    source: 'legacy_v2',
    requires_confirmation: true,
  }
}

function service(overrides = {}) {
  return {
    config_id: 'cfg-paid-1',
    title: 'Paid Consultation Call',
    price_cents: 35000,
    currency: 'usd',
    duration: 60,
    active: true,
    revision: 4,
    payment_environment: 'live',
    ...overrides,
  }
}

function buildDom(withRoot = true, cardMode = false, shared = false, priceTile = {}, authoredPills = false, pillLabels = {}) {
  if (withRoot && cardMode) {
    const card = new El('section', { 'data-id': '' })
    const open = new El('div', { 'data-availability-action': 'item-form-open' })
    const formWrapper = new El('div', { 'data-availability-element': 'call-form-wrapper' })
    const editInner = new El('div')
    const root = new El('div', { 'data-availability-element': 'call-paid-form' })
    const form = new El('form', { 'data-availability-element': 'availability-form' })
    const disabled = new El('input', { name: 'consulting-calls', value: 'no' })
    const enabled = new El('input', { name: 'paid-consulting-calls', value: 'yes' })
    const disabledLabel = new El('label')
    const enabledLabel = new El('label')
    const disabledVisual = new El('div', { class: 'radio-filter_check w-radio-input w--redirected-checked' })
    const enabledVisual = new El('div', { class: 'radio-filter_check w-radio-input' })
    const title = new El('input', { name: 'call-description' })
    const price = new El('input', { name: 'call-rate' })
    const buttonRow = new El('div')
    const close = new El('div', { 'data-availability-action': 'item-form-close' })
    const save = new El('div', { 'data-availability-action': 'item-form-submit' })
    const saveIcon = new El('div', { 'data-opp-element': 'loading-hide' })
    const saveSpinner = new El('svg', { 'data-button-spinner': '', 'aria-hidden': 'true' })
    saveSpinner.style.display = 'none'
    save.append(saveIcon, saveSpinner)
    const statusOutput = new El('p', { 'data-call-settings-output': 'status' })
    const nativeError = new El('div', { class: 'w-form-fail', 'aria-hidden': 'true' })
    const nativeErrorMessage = new El('div')
    nativeErrorMessage.textContent = 'Oops! Something went wrong while submitting the form.'
    nativeError.append(nativeErrorMessage)
    nativeError.style.display = 'none'
    const priceOutput = priceTile.canonical === false
      ? null
      : new El('p', { 'data-call-settings-output': 'price' })
    const authored = priceTile.authored === true || priceTile.foreign === true
    const authoredPriceCard = authored
      ? new El('div', { 'data-service-card-element': 'price-card' })
      : null
    const authoredPriceCaption = authored && priceTile.caption === true ? new El('p') : null
    const authoredPriceText = authored ? new El('p') : null
    const authoredPriceSymbol = authored && priceTile.split === true ? new El('span') : null
    const authoredPriceNumber = authored && priceTile.split === true ? new El('span') : null
    const authoredPriceCents = authored && priceTile.cents === true ? new El('span') : null
    if (authoredPriceCard) {
      if (authoredPriceCaption) {
        authoredPriceCaption.textContent = 'Rate'
        authoredPriceCard.append(authoredPriceCaption)
      }
      if (authoredPriceSymbol && authoredPriceNumber) {
        authoredPriceSymbol.textContent = '$'
        authoredPriceNumber.textContent = priceTile.authoredNumber ?? '150'
        authoredPriceText.append(authoredPriceSymbol, authoredPriceNumber)
        if (authoredPriceCents) {
          authoredPriceCents.textContent = '.00'
          authoredPriceText.append(authoredPriceCents)
        }
      } else {
        authoredPriceText.textContent = priceTile.authoredText ?? '$150'
      }
      authoredPriceCard.append(authoredPriceText)
      if (authoredPriceCents && !authoredPriceNumber) {
        authoredPriceCents.textContent = '.00'
        authoredPriceCard.append(authoredPriceCents)
      }
    }
    const pillAttrs = authoredPills ? { 'data-availability-element': 'call-pill-on' } : null
    const onOutput = new El('div', pillAttrs || { 'data-call-settings-output': 'on' })
    const offOutput = new El('div', pillAttrs || { 'data-call-settings-output': 'off' })
    onOutput.textContent = pillLabels.on || 'ON'
    offOutput.textContent = pillLabels.off || 'OFF'
    const prerequisites = ['calendar', 'availability', 'stripe', 'charges', 'fresh', 'bookable']
      .map((name) => new El('div', { 'data-paid-call-prerequisite': name }))
    buttonRow.append(close, save)
    disabledLabel.append(disabledVisual, disabled)
    enabledLabel.append(enabledVisual, enabled)
    form.append(disabledLabel, enabledLabel, title, price, buttonRow)
    root.append(form, nativeError)
    editInner.append(root)
    formWrapper.append(editInner)
    const freeWrapper = new El('div', { 'data-availability-element': 'call-form-wrapper' })
    const freeOpen = new El('div', { 'data-availability-action': 'item-form-open' })
    const freeForm = new El('form', { 'data-availability-element': 'availability-form' })
    const freeClose = new El('div', { 'data-availability-action': 'item-form-close' })
    const freeSave = new El('div', { 'data-availability-action': 'item-form-submit' })
    const freeEnabled = new El('input', { name: 'free-consulting-calls', value: 'yes' })
    freeForm.append(freeEnabled, freeClose, freeSave)
    freeWrapper.append(freeForm)
    if (priceTile.foreign === true) freeWrapper.append(authoredPriceCard)
    const header = shared ? [freeOpen, freeWrapper] : [open]
    card.append(
      ...header,
      statusOutput,
      ...(priceOutput ? [priceOutput] : []),
      ...(authoredPriceCard && priceTile.foreign !== true ? [authoredPriceCard] : []),
      onOutput,
      offOutput,
      ...prerequisites,
      formWrapper,
    )
    return {
      card,
      root,
      form,
      disabled,
      enabled,
      disabledVisual,
      enabledVisual,
      title,
      price,
      duration: null,
      open: shared ? null : open,
      close,
      save,
      status: null,
      statusOutput,
      nativeError,
      nativeErrorMessage,
      priceOutput,
      authoredPriceCard,
      authoredPriceCaption,
      authoredPriceText,
      authoredPriceSymbol,
      authoredPriceNumber,
      authoredPriceCents,
      onOutput,
      offOutput,
      formWrapper,
      freeOpen,
      freeWrapper,
      freeClose,
      freeSave,
      prerequisites,
    }
  }
  const root = withRoot ? new El('section', { 'data-paid-call-element': 'settings' }) : null
  if (!root) return { root: null }
  const form = new El('form', { 'data-paid-call-element': 'form' })
  const enabled = new El('input', { 'data-paid-call-input': 'enabled' })
  const title = new El('input', { 'data-paid-call-input': 'title' })
  const price = new El('input', { 'data-paid-call-input': 'price' })
  const duration = new El('select', { 'data-paid-call-input': 'duration' })
  const save = new El('button', { 'data-paid-call-action': 'save' })
  const disable = new El('button', { 'data-paid-call-action': 'disable' })
  const status = new El('p', { 'data-paid-call-element': 'status' })
  const prerequisites = ['calendar', 'availability', 'stripe', 'charges', 'fresh', 'bookable']
    .map((name) => new El('div', { 'data-paid-call-prerequisite': name }))
  root.append(form, enabled, title, price, duration, save, disable, status, ...prerequisites)
  return { root, form, enabled, title, price, duration, save, disable, status, prerequisites }
}

function load(options = {}) {
  if (options.editProfile === true) options = { ...options, cardMode: true }
  if (options.sharedCallItem === true) options = { ...options, cardMode: true }
  const dom = buildDom(
    options.withRoot !== false,
    options.cardMode === true || options.stableCardMode === true,
    options.sharedCallItem === true,
    options.priceTile || {},
    options.authoredPills === true,
    options.pillLabels || {},
  )
  if (typeof options.beforeLoad === 'function') options.beforeLoad(dom)
  const delayedSiblings = options.rootFirst === true && dom.card
    ? dom.card.children.filter((item) => item !== dom.formWrapper)
    : []
  if (delayedSiblings.length) dom.card.children = [dom.formWrapper]
  if (options.cardRadioValues && dom.root) {
    Object.keys(options.cardRadioValues).forEach((key) => {
      if (dom[key]) dom[key].setAttribute('value', options.cardRadioValues[key])
    })
  }
  if (options.cardRadioNames && dom.root) {
    Object.keys(options.cardRadioNames).forEach((key) => {
      if (dom[key]) dom[key].setAttribute('name', options.cardRadioNames[key])
    })
  }
  if (options.stableCardMode === true && dom.root) {
    dom.root.setAttribute('data-call-settings-service', 'paid')
    dom.form.setAttribute('data-call-settings-element', 'form')
    dom.formWrapper.setAttribute('data-call-settings-element', 'panel')
    dom.enabled.setAttribute('data-call-settings-input', 'enabled')
    dom.disabled.setAttribute('data-call-settings-input', 'disabled')
    dom.title.setAttribute('data-call-settings-input', 'title')
    dom.price.setAttribute('data-call-settings-input', 'price')
    dom.open.setAttribute('data-call-settings-action', 'open')
    dom.close.setAttribute('data-call-settings-action', 'close')
    dom.save.setAttribute('data-call-settings-action', 'submit')
  }
  if (options.editProfile === true && dom.root) {
    delete dom.root.attributes['data-availability-element']
    dom.root.setAttribute('data-form', 'step')
    dom.root.setAttribute('data-index', '6')
    dom.disabled.setAttribute('name', 'paid-consulting-calls')
    dom.enabled.setAttribute('name', 'paid-consulting-calls')
    dom.title.setAttribute('name', 'paid-call-description')
    dom.price.setAttribute('name', 'paid-call-rate')
  }
  const html = new El('html')
  const calls = []
  const events = []
  const windowListeners = new Map()
  const timers = []
  const observers = []
  const warnings = []
  let rootAvailable = options.withRoot !== false && options.rootDelayed !== true
  let state = options.initial || canonical()
  let activeMember = { id: options.memberId || 'member-a' }
  let authSessionActive = true
  let authScope = {}
  let authScopeUnavailable = false
  let authScopeGate = null
  let currentMemberReader = () => activeMember
  let authChange = null
  let memberJSON = options.memberJSON || {}
  const memberJsonWrites = []
  const routes = options.routes || {}

  const document = {
    readyState: 'complete',
    documentElement: html,
    head: new El('head'),
    createElement(tag) { return new El(tag) },
    getElementById(id) {
      return this.head.children.find((child) => child.id === id) || null
    },
    querySelector(selector) {
      if (selector === '[data-call-settings-service="paid"]') {
        return rootAvailable && options.stableCardMode === true ? dom.root : null
      }
      if (selector === '[data-paid-call-element="settings"]') {
        return rootAvailable && options.cardMode !== true && options.stableCardMode !== true
          ? dom.root
          : null
      }
      if (selector === '[data-availability-element="call-paid-form"]') {
        return rootAvailable && options.editProfile !== true && (options.cardMode === true || options.stableCardMode === true)
          ? dom.root
          : null
      }
      if (selector === '[data-form="step"][data-index="6"]') {
        return rootAvailable && options.editProfile === true ? dom.root : null
      }
      return null
    },
    querySelectorAll(selector) {
      return typeof options.querySelectorAll === 'function' ? options.querySelectorAll(selector) : []
    },
    addEventListener() {},
  }

  const memberstack = {
    getCurrentMember: async () => ({ data: await currentMemberReader() }),
    // Memberstack serves a read from the state it held when the request was
    // made, so the snapshot is captured before any optional test hold.
    getMemberJSON: async () => {
      const snapshot = memberJSON
      const hold = options.memberJsonReadGate ? options.memberJsonReadGate() : null
      if (hold) await hold
      return { data: snapshot }
    },
    updateMemberJSON: async ({ json }) => {
      const updateHold = typeof options.memberJsonUpdateGate === 'function'
        ? options.memberJsonUpdateGate()
        : options.memberJsonUpdateGate
      if (updateHold) await updateHold
      const updateError = typeof options.memberJsonUpdateError === 'function'
        ? options.memberJsonUpdateError()
        : options.memberJsonUpdateError
      if (updateError) throw updateError
      memberJSON = json
      memberJsonWrites.push(json)
    },
    onAuthChange(listener) { authChange = listener },
  }
  const schedulingAuthFetch = async (url, init) => {
    if (!authSessionActive) throw new Error('No Memberstack session')
    const path = url.replace(API_BASE, '')
    const method = init.method
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ path, method, body })
    if (routes[path]) {
      return routes[path]({
        method,
        body,
        member: activeMember,
        state,
        setState: (next) => { state = next },
      })
    }
    if (path === '/starter/paid-call-settings/get/v3') {
      return { ok: true, status: 200, json: async () => state }
    }
    throw new Error('unrouted request ' + path)
  }
  const window = {
    location: {
      hostname: options.hostname || 'thestarters.com',
      pathname: options.editProfile === true ? '/starter-edit-profile' : '',
    },
    crypto: { randomUUID: () => 'uuid-fixed' },
    memberReady: options.memberReady,
    setTimeout(callback, delay) {
      const timer = { callback, delay, cancelled: false }
      timers.push(timer)
      return timer
    },
    clearTimeout(timer) { timer.cancelled = true },
    addEventListener(name, listener) {
      const listeners = windowListeners.get(name) || []
      listeners.push(listener)
      windowListeners.set(name, listeners)
    },
    dispatchEvent(event) { events.push(event) },
    __tsSchedulingAuthFetch: schedulingAuthFetch,
    __tsSchedulingAuthGetScope: async () => {
      if (!authSessionActive) throw new Error('No Memberstack session')
      if (authScopeUnavailable) throw new Error('Xano token trade failed')
      if (authScopeGate) await authScopeGate.promise
      return authScope
    },
    xanoAuthFetch: schedulingAuthFetch,
  }
  if (options.profileDirtyState) window.__tsProfileDirtyState = options.profileDirtyState
  if (!options.withoutMemberstackAtLoad) window.$memberstackDom = memberstack

  class CustomEvent {
    constructor(type, init) { this.type = type; this.detail = init && init.detail }
  }

  class MutationObserver {
    constructor(callback) {
      this.callback = callback
      this.active = false
      observers.push(this)
    }
    observe() { this.active = true }
    disconnect() { this.active = false }
  }

  vm.runInNewContext(SOURCE, {
    CustomEvent,
    Date,
    Math,
    MutationObserver,
    console: { warn: (...args) => warnings.push(args.join(' ')) },
    document,
    window,
  })

  return {
    dom,
    calls,
    memberJsonWrites,
    events,
    timers,
    warnings,
    window,
    document,
    changeMember: async (nextMember) => {
      if (!activeMember || !nextMember || activeMember.id !== nextMember.id) authScope = {}
      activeMember = nextMember
      authSessionActive = Boolean(nextMember && nextMember.id)
      if (authChange) return authChange(nextMember)
      return null
    },
    rotateAuthScope: async () => {
      authScope = {}
      return authChange ? authChange(activeMember) : null
    },
    beginFailedAuthScopeRotation: () => {
      authScope = {}
      authScopeUnavailable = true
      return authChange ? authChange(activeMember) : Promise.resolve(null)
    },
    beginPendingAuthScopeRotation: () => {
      authScope = {}
      authScopeGate = deferred()
      return authChange ? authChange(activeMember) : Promise.resolve(null)
    },
    resolvePendingAuthScope: () => {
      if (authScopeGate) authScopeGate.resolve()
      authScopeGate = null
    },
    recoverAuthScope: () => { authScopeUnavailable = false },
    switchAuthScopeWithNullNotice: async (nextMember) => {
      activeMember = nextMember
      authSessionActive = Boolean(nextMember && nextMember.id)
      authScope = {}
      return authChange ? authChange(null) : null
    },
    setCurrentMemberReader: (reader) => { currentMemberReader = reader },
    notifyAuthChange: async (nextMember) => (authChange ? authChange(nextMember) : null),
    expireMemberSilently: () => { activeMember = null; authSessionActive = false; authScope = {} },
    installMemberstack: () => { window.$memberstackDom = memberstack },
    flushTimers: () => {
      const pending = timers.splice(0)
      pending.forEach((timer) => { if (!timer.cancelled) timer.callback() })
    },
    revealRoot: () => {
      rootAvailable = true
      observers.filter((observer) => observer.active).forEach((observer) => observer.callback())
    },
    revealSiblings: () => {
      dom.card.append(...delayedSiblings)
      observers.filter((observer) => observer.active).forEach((observer) => observer.callback())
    },
    notifyMutation: () => {
      observers.filter((observer) => observer.active).forEach((observer) => observer.callback())
    },
    getState: () => state,
    dispatchWindow: async (name, detail) => {
      const event = { type: name, detail }
      await Promise.all((windowListeners.get(name) || []).map((listener) => listener(event)))
    },
  }
}

async function settle(iterations = 20) {
  for (let index = 0; index < iterations; index += 1) await new Promise(setImmediate)
}

test('is inert when the native Webflow settings form is absent', async () => {
  const result = load({ withRoot: false })
  await settle()
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'waiting-for-ui')
  result.flushTimers()
  await settle()
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'not-applicable')
  assert.equal(result.calls.length, 0)
})

test('boots when the native Paid card is inserted after the controller starts', async () => {
  const active = service({ duration: 15, price_cents: 500, revision: 1 })
  const result = load({
    cardMode: true,
    rootDelayed: true,
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'waiting-for-ui')
  assert.equal(result.calls.length, 0)

  result.revealRoot()
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
  assert.equal(result.calls.length, 1)
  assert.equal(result.dom.price.value, 5)
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-current'), '15')
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-required'), '60')

  result.notifyMutation()
  await settle()
  assert.equal(result.calls.length, 1)
})

test('collapses concurrent initialize calls into one canonical read', async () => {
  const active = service({ duration: 15, price_cents: 500, revision: 1 })
  const result = load({
    cardMode: true,
    rootDelayed: true,
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()
  result.revealRoot()
  await settle()
  assert.equal(result.calls.length, 1)

  const manualInitializeA = result.window.StarterPaidCallSettings.initialize()
  const manualInitializeB = result.window.StarterPaidCallSettings.initialize()
  await Promise.all([manualInitializeA, manualInitializeB])
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
  assert.equal(result.calls.length, 2)
})

test('keeps waiting for the native Paid card after the root deadline expires', async () => {
  const active = service({ duration: 15, price_cents: 500, revision: 1 })
  const result = load({
    cardMode: true,
    rootDelayed: true,
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'waiting-for-ui')

  result.flushTimers()
  await settle()
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'not-applicable')
  assert.equal(result.calls.length, 0)

  result.revealRoot()
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
  assert.equal(result.calls.length, 1)
  assert.equal(result.dom.price.value, 5)
})

test('hydrates pending Build Profile Paid intent and consumes it after canonical save', async () => {
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJSON: {
      keep: 'private',
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        free: { enabled: true, description: 'Saved intro' },
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical(),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 1,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)
  assert.equal(result.dom.title.value, 'Strategy call')
  assert.equal(result.dom.price.value, '250')
  assert.match(result.dom.statusOutput.textContent, /Build Profile choice is ready/)

  await result.window.StarterPaidCallSettings.submit()
  await settle()

  const upsert = result.calls.find((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.deepEqual(
    JSON.parse(JSON.stringify({
      title: upsert.body.title,
      price_cents: upsert.body.price_cents,
      duration_minutes: upsert.body.duration_minutes,
    })),
    { title: 'Strategy call', price_cents: 25000, duration_minutes: 60 },
  )
  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].keep, 'private')
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3.paid, undefined)
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.memberJsonWrites[0].starter_call_settings_intent_v3.free)),
    { enabled: true, description: 'Saved intro' },
  )
})

test('a pending receipt cleanup failure never turns a verified Paid save into an error', async () => {
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJsonUpdateError: new Error('Memberstack timeout'),
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical(),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 1,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  const canonicalResult = await result.window.StarterPaidCallSettings.submit()
  await settle()

  assert.ok(canonicalResult.services.length)
  assert.equal(result.events.some((event) => event.type === 'starterPaidCallWriteError'), false)
  assert.equal(result.events.some((event) => event.type === 'starterPaidCallWriteSuccess'), true)
  assert.match(result.warnings.join('\n'), /pending Build Profile receipt could not be cleared/)
})

test('a prerequisite refresh after a superseding Paid disable retries the removal instead of re-offering it', async () => {
  let failUpdates = true
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJsonUpdateError: () => (failUpdates ? new Error('Memberstack timeout') : null),
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 25000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  })
  await settle()

  assert.ok(await result.window.StarterPaidCallSettings.disable())
  await settle()

  assert.equal(result.memberJsonWrites.length, 0, 'the superseding disable could not clear the receipt')
  assert.equal(result.dom.disabled.checked, true)

  failUpdates = false
  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()

  assert.equal(result.dom.disabled.checked, true, 'the refresh read cannot re-offer the superseded choice')
  assert.equal(result.dom.enabled.checked, false)
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
  assert.equal(
    /Build Profile choice/.test(result.dom.statusOutput.textContent),
    false,
    'the superseded receipt is never announced again',
  )
  assert.equal(result.memberJsonWrites.length, 1, 'the refresh retries the removal the disable still owed')
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
})

test('a Paid cleanup by one member cannot discharge the removal another member owes', async () => {
  const receiptFor = (id, title, rate) => ({
    starter_call_settings_intent_v3: {
      version: 1,
      member_id: id,
      paid: { enabled: true, title: title, price_dollars: rate },
    },
  })
  const readyReadiness = {
    calendar_connected: true,
    availability_configured: true,
    stripe_connect_linked: true,
    stripe_charges_enabled: true,
    stripe_readiness_fresh: true,
  }
  let failUpdates = true
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJSON: receiptFor('member-a', 'Strategy call', 250),
    memberJsonUpdateError: () => (failUpdates ? new Error('Memberstack timeout') : null),
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 25000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical({ readiness: readyReadiness }))
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  })
  await settle()

  assert.ok(await result.window.StarterPaidCallSettings.disable())
  await settle()
  assert.equal(result.memberJsonWrites.length, 0, 'member A still owes the removal')

  failUpdates = false
  await result.window.$memberstackDom.updateMemberJSON({
    json: receiptFor('member-b', 'Second member call', 300),
  })
  await result.changeMember({ id: 'member-b' })
  await settle()

  assert.equal(result.dom.enabled.checked, true, 'member B sees their own pending create')
  assert.equal(result.dom.title.value, 'Second member call')

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.ok(await result.window.StarterPaidCallSettings.submit())
  await settle()

  await result.window.$memberstackDom.updateMemberJSON({
    json: receiptFor('member-a', 'Strategy call', 250),
  })
  const writesBefore = result.memberJsonWrites.length
  await result.changeMember({ id: 'member-a' })
  await settle()

  assert.equal(result.dom.disabled.checked, true, 'A superseded their own choice, so it is not re-offered')
  assert.equal(result.dom.enabled.checked, false)
  const writes = result.memberJsonWrites.slice(writesBefore)
  assert.equal(writes.length, 1, 'A signing back in retries the removal A still owed')
  assert.equal(writes[0].starter_call_settings_intent_v3, undefined)
})

test('an account switch during a failed Paid cleanup never touches the next member receipt', async () => {
  const gate = deferred()
  let updateCalls = 0
  let failUpdates = true
  const memberJSON = {
    starter_call_settings_intent_v3: {
      version: 1,
      member_id: 'member-a',
      paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
    },
  }
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJSON,
    // The load-time passive cleanup fails outright; only the disable's cleanup is held open.
    memberJsonUpdateGate: () => (updateCalls++ === 1 ? gate.promise : null),
    memberJsonUpdateError: () => (failUpdates ? new Error('Memberstack timeout') : null),
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 25000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical({
          readiness: {
            calendar_connected: true,
            availability_configured: true,
            stripe_connect_linked: true,
            stripe_charges_enabled: true,
            stripe_readiness_fresh: true,
          },
        }))
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  })
  await settle()

  const turnedOff = result.window.StarterPaidCallSettings.disable()
  await settle()

  memberJSON.starter_call_settings_intent_v3 = {
    version: 1,
    member_id: 'member-b',
    paid: { enabled: true, title: 'Second member call', price_dollars: 300 },
  }
  const switched = result.changeMember({ id: 'member-b' })
  gate.resolve()
  await turnedOff
  failUpdates = false
  await switched
  await settle()

  assert.equal(result.dom.enabled.checked, true, 'the incoming member keeps their own pending create')
  assert.equal(result.dom.title.value, 'Second member call')
  assert.equal(String(result.dom.price.value), '300')
  assert.equal(
    result.memberJsonWrites.length,
    0,
    'the obligation the previous member owed cannot delete this member receipt',
  )
})

test('a sign-in recovery keeps the Paid removal the same member still owes', async () => {
  let failUpdates = true
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJsonUpdateError: () => (failUpdates ? new Error('Memberstack timeout') : null),
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 25000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  })
  await settle()

  assert.ok(await result.window.StarterPaidCallSettings.disable())
  await settle()

  assert.equal(result.memberJsonWrites.length, 0, 'the superseding disable could not clear the receipt')
  assert.equal(result.dom.disabled.checked, true)

  result.expireMemberSilently()
  await result.notifyAuthChange(null)
  await settle()

  failUpdates = false
  await result.changeMember({ id: 'member-a' })
  await settle()

  assert.equal(result.dom.disabled.checked, true, 'the same member keeps the supersession across the reload')
  assert.equal(result.dom.enabled.checked, false)
  assert.equal(
    /Build Profile choice/.test(result.dom.statusOutput.textContent),
    false,
    'the superseded receipt is never re-offered to the member who superseded it',
  )
  assert.equal(result.memberJsonWrites.length, 1, 'the reload retries the removal it still owed')
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
})

test('a Paid disable whose own cleanup also fails never repaints the Build Profile Yes', async () => {
  const active = service({ title: 'Strategy call', price_cents: 25000 })
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJsonUpdateError: new Error('Memberstack outage'),
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.enabled.checked, true, 'the active canonical service renders first')

  assert.ok(await result.window.StarterPaidCallSettings.disable())
  await settle()

  assert.equal(result.memberJsonWrites.length, 0, 'both cleanup writes failed')
  assert.equal(result.dom.disabled.checked, true, 'the verified disable owns the card')
  assert.equal(result.dom.enabled.checked, false)
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are off.')
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
})

test('a later Paid disable retires the receipt an earlier best-effort cleanup could not clear', async () => {
  let failNextUpdate = true
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJsonUpdateError: () => {
      if (!failNextUpdate) return null
      failNextUpdate = false
      return new Error('Memberstack timeout')
    },
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical(),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 1,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  })
  await settle()

  assert.ok(await result.window.StarterPaidCallSettings.submit())
  await settle()

  assert.equal(result.memberJsonWrites.length, 0, 'the best-effort cleanup write failed')
  assert.match(result.warnings.join('\n'), /pending Build Profile receipt could not be cleared/)

  assert.ok(await result.window.StarterPaidCallSettings.disable())
  await settle()

  assert.equal(result.memberJsonWrites.length, 1, 'the disable retries the cleanup the save could not finish')
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(result.dom.disabled.checked, true)
  assert.equal(result.dom.enabled.checked, false)
})

test('a stale Build Profile Paid change is retired when a canonical service exists', async () => {
  const active = service({ title: 'Old call', price_cents: 10000 })
  const result = load({
    cardMode: true,
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'New strategy call', price_dollars: 300 },
      },
    },
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.title.value, 'Old call')
  assert.equal(result.dom.price.value, 100)
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.memberJsonWrites.at(-1).starter_call_settings_intent_v3, undefined)
})

test('renders the active service and prerequisite state from canonical GET', async () => {
  const active = service()
  const result = load({ initial: canonical({
    services: [active],
    readiness: { paid_call_enabled: true, bookable: true },
  }) })
  await settle()

  assert.deepEqual(result.calls.map(({ path, method }) => ({ path, method })), [
    { path: '/starter/paid-call-settings/get/v3', method: 'GET' },
  ])
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.title.value, active.title)
  assert.equal(result.dom.price.value, 350)
  assert.equal(result.dom.duration.value, '60')
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'true')
  assert.ok(result.dom.prerequisites.every((item) => item.getAttribute('data-ready') === 'true'))
})

// A rate stored before the whole-dollar contract narrowed is real member data this
// browser must not repair. It is also not bookable, so the card must say exactly
// that and name the stored amount rather than reporting "on and bookable" or
// leaving an apparently enabled card reading "Not set".
for (const [label, priceCents, formatted] of [
  ['above the $1,000 maximum', 250000, '$2,500.00'],
  ['carrying cents', 42550, '$425.50'],
]) {
  test(`an active canonical rate ${label} renders a non-bookable correction-required card`, async () => {
    const stale = service({ price_cents: priceCents })
    const result = load({ cardMode: true, initial: canonical({
      services: [stale],
      readiness: { paid_call_enabled: true, bookable: true },
    }) })
    await settle()

    assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'false')
    assert.equal(result.dom.root.getAttribute('data-paid-call-rate-state'), 'correction-required')
    assert.equal(
      result.dom.statusOutput.textContent,
      'Paid calls are not bookable: update this service to a whole-dollar rate from $1 to $1,000.',
    )
    assert.equal(result.dom.priceOutput.textContent, formatted)
    assert.deepEqual(
      result.calls.map(({ path, method }) => ({ path, method })),
      [{ path: '/starter/paid-call-settings/get/v3', method: 'GET' }],
      'the canonical value is preserved until the member submits a valid replacement',
    )
    assert.ok(
      result.events.some(
        (event) => event.type === 'starterPaidCallSettingsChanged' && event.detail.bookable === false,
      ),
    )
  })
}

test('an in-contract active canonical rate still reports on and bookable', async () => {
  const active = service({ price_cents: 35000 })
  const result = load({ cardMode: true, initial: canonical({
    services: [active],
    readiness: { paid_call_enabled: true, bookable: true },
  }) })
  await settle()

  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'true')
  assert.equal(result.dom.root.getAttribute('data-paid-call-rate-state'), '')
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are on and bookable.')
  assert.equal(result.dom.priceOutput.textContent, '$350.00')
})

test('the native Paid card binds without generated IDs and upgrades a legacy duration to fixed 60', async () => {
  const legacy = service({ duration: 15, price_cents: 500, revision: 1 })
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [legacy],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          duration: body.duration_minutes,
          price_cents: body.price_cents,
          title: body.title,
          revision: 2,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-current'), '15')
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-required'), '60')
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'false')
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)
  assert.equal(result.dom.disabled.getAttribute('name'), 'paid-consulting-calls')
  assert.equal(result.dom.title.value, 'Paid Consultation Call')
  assert.equal(result.dom.price.value, 5)
  assert.equal(result.dom.formWrapper.style.display, 'none')

  await result.dom.open.dispatch('click')
  assert.equal(result.dom.formWrapper.style.display, 'flex')
  await result.dom.save.dispatch('click')
  await settle()

  const upsert = result.calls.find((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.deepEqual(upsert.body, {
    config_id: 'cfg-paid-1',
    title: 'Paid Consultation Call',
    price_cents: 500,
    duration_minutes: 60,
    expected_revision: 1,
    idempotency_key: 'paid-call-upsert:uuid-fixed',
  })
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-current'), '60')
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'true')
  assert.equal(result.dom.formWrapper.style.display, 'none')
})

test('declining a pending Paid enable consumes the receipt when canonical has no service', async () => {
  const result = load({
    cardMode: true,
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical(),
  })
  await settle()

  assert.equal(result.dom.enabled.checked, true)

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.ok(await result.window.StarterPaidCallSettings.submit())
  await settle()

  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(result.dom.disabled.checked, true)
  assert.equal(result.dom.enabled.checked, false)
})

test('a legacy Paid off envelope is not a pending create and drives nothing', async () => {
  const active = service()
  const result = load({
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: false },
      },
    },
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.enabled.checked, true, 'the canonical active service wins')
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 0)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 0)
  assert.equal(result.memberJsonWrites.length, 0, 'a declined branch carries no pending create to retire')
})

test('an unretired Paid receipt cannot disable an active service from an uncheck', async () => {
  const active = service({ title: 'Strategy call', price_cents: 20000, revision: 2 })
  const result = load({
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Deep-dive session', price_dollars: 350 },
      },
    },
    memberJsonUpdateError: new Error('Memberstack timeout'),
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.memberJsonWrites.length, 0, 'the passive cleanup write failed, so the receipt is still held')
  assert.equal(result.dom.enabled.checked, true, 'the canonical active service still wins the render')

  result.dom.enabled.checked = false
  await result.dom.enabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length,
    0,
    'an active service is only turned off through the authored Turn off action',
  )
  assert.equal(
    result.dom.status.textContent,
    'Use Turn off paid calls to disable the active service safely.',
  )
})

const GATED_PAID_READINESS = {
  calendar_connected: false,
  availability_configured: false,
  stripe_connect_linked: false,
  stripe_charges_enabled: false,
  stripe_readiness_fresh: false,
}

const PENDING_PAID_ENABLE = {
  starter_call_settings_intent_v3: {
    version: 1,
    member_id: 'member-a',
    paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
  },
}

test('waits for site Memberstack readiness before reading the initial Paid Build intent', async () => {
  const memberReady = deferred()
  const memberJSON = {}
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJSON,
    memberReady: memberReady.promise,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  Object.assign(memberJSON, PENDING_PAID_ENABLE)
  memberReady.resolve({})
  await settle()

  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)
  assert.equal(result.dom.title.value, 'Strategy call')
  assert.equal(result.dom.price.value, '250')
  assert.match(result.dom.statusOutput.textContent, /Build Profile choice is saved/)
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.memberJsonWrites.length, 0)
})

test('continues Paid settings hydration when site Memberstack readiness never settles', async () => {
  const result = load({
    cardMode: true,
    memberJSON: PENDING_PAID_ENABLE,
    memberReady: new Promise(() => {}),
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  assert.equal(result.calls.length, 0)

  result.flushTimers()
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
  assert.deepEqual(result.calls.map(({ path, method }) => ({ path, method })), [
    { path: '/starter/paid-call-settings/get/v3', method: 'GET' },
  ])
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.title.value, 'Strategy call')
  assert.equal(result.dom.price.value, '250')
  assert.match(result.dom.statusOutput.textContent, /Build Profile choice is saved/)
  assert.equal(result.memberJsonWrites.length, 0)
})

test('reconciles the Paid Build intent when site Memberstack readiness settles after timeout', async () => {
  const memberReady = deferred()
  const memberJSON = {}
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJSON,
    memberReady: memberReady.promise,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  result.flushTimers()
  await settle()

  assert.equal(result.dom.disabled.checked, true)
  assert.equal(result.dom.title.value, 'Paid Consultation Call')
  assert.equal(result.dom.price.value, '')

  Object.assign(memberJSON, PENDING_PAID_ENABLE)
  memberReady.resolve({ id: 'stale-shared-member' })
  await settle()

  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)
  assert.equal(result.dom.title.value, 'Strategy call')
  assert.equal(result.dom.price.value, '250')
  assert.match(result.dom.statusOutput.textContent, /Build Profile choice is saved/)
  assert.equal(result.calls.filter((call) => call.method === 'GET').length, 2)
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.memberJsonWrites.length, 0)
})

test('rehydrates a pending Paid Build Profile choice after the same member becomes ready', async () => {
  const memberJSON = {}
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJSON,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  assert.equal(result.dom.disabled.checked, true, 'the first empty member JSON read keeps Paid off')
  assert.equal(result.dom.title.value, 'Paid Consultation Call')
  assert.equal(result.dom.price.value, '')

  Object.assign(memberJSON, PENDING_PAID_ENABLE)
  await result.notifyAuthChange({ id: 'member-a' })
  await settle()

  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)
  assert.equal(result.dom.title.value, 'Strategy call')
  assert.equal(result.dom.price.value, '250')
  assert.match(result.dom.statusOutput.textContent, /Build Profile choice is saved/)
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.memberJsonWrites.length, 0)
})

test('Dashboard keeps a gated pending Paid receipt declinable so the member can decline it', async () => {
  const result = load({
    cardMode: true,
    memberJSON: PENDING_PAID_ENABLE,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  assert.equal(
    result.dom.save.getAttribute('aria-disabled'),
    'true',
    'a gated pending Yes offers no Update that could succeed',
  )
  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(result.dom.save.disabled, false, 'choosing Off makes the decline submittable')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
  await result.rotateAuthScope()
  await settle()
  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(result.dom.save.disabled, false, 'same-member auth refresh keeps the decline path actionable')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(result.dom.disabled.checked, true)
})

test('the legacy non-card Paid surface declines a gated pending enable by unchecking Enabled', async () => {
  const result = load({
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        free: { enabled: true, description: 'Quick intro' },
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  assert.equal(result.dom.enabled.checked, true, 'the pending Yes is hydrated')
  assert.equal(
    result.dom.save.getAttribute('aria-disabled'),
    'true',
    'a gated pending Yes offers no Update that could succeed',
  )
  assert.equal(result.dom.disable.getAttribute('aria-disabled'), 'true', 'there is no active service to turn off')

  result.dom.enabled.checked = false
  await result.dom.enabled.dispatch('change')
  assert.equal(result.dom.save.disabled, false, 'unchecking the authored Enabled box makes the decline submittable')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')

  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.some((call) => call.method === 'POST'), false, 'declining writes nothing canonical')
  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3.paid, undefined)
  assert.deepEqual(
    result.memberJsonWrites[0].starter_call_settings_intent_v3.free,
    { enabled: true, description: 'Quick intro' },
    'the Free branch of the receipt is left for the Free controller',
  )
  assert.equal(result.dom.enabled.checked, false, 'the declined choice stays off after the re-render')
})

test('an unchecked non-card Enabled box never writes a stale receipt behind Update', async () => {
  const active = service({ title: 'Strategy call', price_cents: 20000, revision: 2 })
  const result = load({
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Deep-dive session', price_dollars: 350 },
      },
    },
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 5,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.price.value, 200, 'the canonical rate fills the authored control')
  assert.equal(result.memberJsonWrites.length, 1, 'the stale receipt is retired on load')

  result.dom.enabled.checked = false
  await result.dom.enabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length,
    0,
    'an off-shaped gesture never saves the stale receipt title and rate',
  )
  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length,
    0,
    'an active service is only turned off through the authored Turn off action',
  )
  assert.equal(result.memberJsonWrites.length, 1, 'the off-shaped gesture adds no receipt write')
  assert.equal(
    result.dom.status.textContent,
    'Use Turn off paid calls to disable the active service safely.',
  )

  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length,
    1,
    're-checking Enabled restores the confirmed update path',
  )
})

test('a queued Paid receipt consume cannot corrupt the next member cleanup', async () => {
  const gate = deferred()
  const receipt = {
    version: 1,
    member_id: 'member-a',
    paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
  }
  const result = load({
    memberId: 'member-a',
    memberJSON: { starter_call_settings_intent_v3: receipt },
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 25000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  result.window.__tsMemberJsonWrite = gate.promise
  await settle()

  assert.equal(result.memberJsonWrites.length, 0, 'the satisfied consume is still queued behind the shared writer')

  receipt.member_id = 'member-b'
  receipt.paid = { enabled: true, title: 'Deep-dive session', price_dollars: 350 }
  const switched = result.changeMember({ id: 'member-b' })
  await settle()

  gate.resolve()
  await switched
  await settle()

  assert.equal(result.memberJsonWrites.length, 1, "only the next member's stale receipt is retired")
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(result.dom.title.value, 'Strategy call', 'the next member sees the active canonical service')
  assert.equal(result.dom.price.value, 250)
})

test('a gated pending Paid Yes re-enables Update only while Off stays selected', async () => {
  const result = load({
    cardMode: true,
    memberJSON: PENDING_PAID_ENABLE,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')

  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  assert.equal(
    result.dom.save.getAttribute('aria-disabled'),
    'true',
    'switching back to Yes re-gates Update on the unmet prerequisites',
  )
  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.memberJsonWrites.length, 0)
})

test('a fail-closed Paid session clears the pending Build Profile receipt it painted', async () => {
  let reads = 0
  const gated = canonical({ readiness: GATED_PAID_READINESS })
  const result = load({
    cardMode: true,
    memberJSON: PENDING_PAID_ENABLE,
    initial: gated,
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        return reads === 1
          ? { ok: true, status: 200, json: async () => gated }
          : { ok: false, status: 401, json: async () => ({ message: 'Unauthorized' }) }
      },
    },
  })
  await settle()

  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()

  assert.equal(result.dom.statusOutput.textContent, 'Sign in to manage paid calls.')
  assert.equal(result.dom.disabled.checked, true, 'the fail-closed card resets to Off')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
})

test('a fail-closed refresh during a Paid decline cleanup is never repainted by the stale continuation', async () => {
  const cleanupGate = deferred()
  let reads = 0
  const gated = canonical({ readiness: GATED_PAID_READINESS })
  const result = load({
    cardMode: true,
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: PENDING_PAID_ENABLE,
    initial: gated,
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        return reads === 1
          ? { ok: true, status: 200, json: async () => gated }
          : { ok: false, status: 401, json: async () => ({ message: 'Unauthorized' }) }
      },
    },
  })
  await settle()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  const declined = result.window.StarterPaidCallSettings.submit()
  await settle()

  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()
  assert.equal(reads, 1, 'the expiring refresh is queued behind the cleanup, not raced against it')

  cleanupGate.resolve()
  await declined
  await settle()

  assert.equal(reads, 2, 'the queued refresh runs once cleanup has finished')
  assert.equal(
    result.dom.statusOutput.textContent,
    'Sign in to manage paid calls.',
    'the signed-out card is never repainted',
  )
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  assert.equal(result.dom.title.value, '', 'the decline continuation never repaints the blanked card')
})

test('an empty-state uncheck on the legacy Paid surface still asks the member to turn calls on', async () => {
  const result = load({
    initial: canonical(),
  })
  await settle()

  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  result.dom.enabled.checked = false
  await result.dom.enabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.dom.status.textContent, 'Turn on paid calls before you save these settings.')
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.memberJsonWrites.length, 0)
})

test('a superseded Paid refresh never resurrects the receipt a decline just consumed', async () => {
  const readGate = deferred()
  let holdNextRead = null
  const result = load({
    cardMode: true,
    memberJsonReadGate: () => holdNextRead,
    memberJSON: PENDING_PAID_ENABLE,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()
  assert.equal(result.dom.enabled.checked, true, 'the pending enable is hydrated')

  holdNextRead = readGate.promise
  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()
  holdNextRead = null

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  const declined = result.window.StarterPaidCallSettings.submit()
  await settle()

  readGate.resolve()
  assert.ok(await declined)
  await settle()
  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)

  await result.rotateAuthScope()
  await settle()

  assert.equal(result.dom.disabled.checked, true, 'a render that does not re-read the receipt keeps the decline')
  assert.equal(result.dom.enabled.checked, false, 'the consumed receipt is never resurrected in module state')
  assert.equal(result.dom.price.value, '', 'the declined rate is not repainted')
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
})

test('a Paid receipt decline publishes the disabling status for its whole write window', async () => {
  const cleanupGate = deferred()
  const result = load({
    cardMode: true,
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: PENDING_PAID_ENABLE,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  const declined = result.window.StarterPaidCallSettings.submit()
  await settle()

  assert.equal(
    result.document.documentElement.getAttribute('data-paid-call-settings'),
    'disabling',
    'the published status reports the in-flight receipt cleanup',
  )

  cleanupGate.resolve()
  assert.ok(await declined)
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
})

test('a failed Paid receipt decline leaves the published status in error', async () => {
  const result = load({
    cardMode: true,
    memberJsonUpdateError: new Error('member JSON unavailable'),
    memberJSON: PENDING_PAID_ENABLE,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(await result.window.StarterPaidCallSettings.submit(), null)
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.match(result.dom.statusOutput.textContent, /could not be cleared/)
})

test('a prerequisite refresh waits for a Paid decline cleanup instead of re-asserting the receipt', async () => {
  const cleanupGate = deferred()
  const result = load({
    cardMode: true,
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: PENDING_PAID_ENABLE,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  const reads = () => result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length
  const readsAfterLoad = reads()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  const declined = result.window.StarterPaidCallSettings.submit()
  await settle()

  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()

  assert.equal(reads(), readsAfterLoad, 'the prerequisite refresh is held until the receipt cleanup finishes')
  assert.equal(result.dom.enabled.checked, false, 'the declined receipt is never re-asserted mid-cleanup')

  cleanupGate.resolve()
  assert.ok(await declined)
  await settle()

  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(reads(), readsAfterLoad + 1, 'the queued refresh runs once, after cleanup')
  assert.equal(result.dom.disabled.checked, true, 'the card keeps the decline the member submitted')
  assert.equal(result.dom.enabled.checked, false)
  assert.equal(result.calls.some((call) => call.method === 'POST'), false, 'declining makes no canonical write')
})

test('a queued prerequisite refresh never erases a failed Paid decline cleanup', async () => {
  const result = load({
    cardMode: true,
    memberJsonUpdateError: new Error('member JSON unavailable'),
    memberJSON: PENDING_PAID_ENABLE,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()

  const reads = () => result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length
  const readsAfterLoad = reads()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  const declined = result.window.StarterPaidCallSettings.submit()
  const refreshed = result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  assert.equal(await declined, null)
  await refreshed
  await settle()

  assert.equal(reads(), readsAfterLoad, 'a failed cleanup does not release the queued refresh')
  assert.match(result.dom.statusOutput.textContent, /could not be cleared/)
  assert.equal(result.memberJsonWrites.length, 0, 'the pending receipt survives the failure')
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
})

test('a failed no-service Paid decline keeps the pending receipt and reports failure', async () => {
  const result = load({
    cardMode: true,
    memberJsonUpdateError: new Error('member JSON unavailable'),
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical(),
  })
  await settle()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(await result.window.StarterPaidCallSettings.submit(), null)

  assert.match(result.dom.statusOutput.textContent, /could not be cleared/)
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
})

test('a Paid decline never consumes its receipt when canonical state is unavailable', async () => {
  let reads = 0
  const result = load({
    editProfile: true,
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-b',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        if (reads === 1) return { ok: true, status: 200, json: async () => canonical() }
        return { ok: false, status: 503, json: async () => ({ message: 'unavailable' }) }
      },
    },
  })
  await settle()
  await result.changeMember({ id: 'member-b' })
  await settle()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(await result.window.StarterPaidCallSettings.submit(), null)

  assert.equal(result.memberJsonWrites.length, 0)
  assert.equal(result.dom.nativeErrorMessage.textContent, 'Paid-call settings are unavailable. Your account was not changed.')
  assert.equal(result.dom.nativeError.getAttribute('data-call-settings-error-visible'), 'true')
})

test('a gated pending Paid enable never blocks the Edit Profile step save', async () => {
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      readiness: { stripe_charges_enabled: false, stripe_readiness_fresh: false },
    }),
  })
  await settle()

  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
  assert.ok(await result.window.StarterPaidCallSettings.submit())
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.memberJsonWrites.length, 0)
})

test('auto-consuming a satisfied Paid off receipt leaves step 6 clean without repainting it', async () => {
  let hydrationRuns = 0
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    profileDirtyState: {
      isHydrating: () => false,
      runHydrationSync(callback) {
        hydrationRuns += 1
        return callback()
      },
    },
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 25000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(hydrationRuns, 0, 'retiring the receipt needs no synthetic re-render to stay clean')
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
  assert.equal(result.dom.enabled.checked, true, 'the canonical state the first render painted still stands')
})

const SATISFIED_PAID_RECEIPT = {
  starter_call_settings_intent_v3: {
    version: 1,
    member_id: 'member-a',
    paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
  },
}

const satisfiedPaidCanonical = () => canonical({
  services: [service({ title: 'Strategy call', price_cents: 25000 })],
  readiness: { paid_call_enabled: true, bookable: true },
})

test('a Paid refresh released by the same cleanup never invalidates the save that resumed first', async () => {
  const cleanupGate = deferred()
  const result = load({
    cardMode: true,
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: satisfiedPaidCanonical(),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 1,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  const reads = () => result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length
  const readsBefore = reads()

  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  result.dom.title.value = 'Strategy call'
  result.dom.price.value = '250'
  const saved = result.window.StarterPaidCallSettings.submit()
  await settle()

  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()

  cleanupGate.resolve()
  assert.ok(await saved, 'the save is not invalidated by the refresh released from the same cleanup')
  await settle()

  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length,
    1,
    'the canonical write lands exactly once',
  )
  assert.equal(
    result.document.documentElement.getAttribute('data-paid-call-settings'),
    'ready',
    'the controller never stays stuck in its saving state',
  )
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false', 'Update is usable again')
  assert.ok(reads() > readsBefore, 'the refresh queued behind the write still runs afterwards')
})

test('a settling Paid receipt cleanup never repaints its snapshot over a newer canonical render', async () => {
  const cleanupGate = deferred()
  let reads = 0
  const bookable = satisfiedPaidCanonical()
  const unbookable = canonical({
    services: [service({ title: 'Strategy call', price_cents: 25000 })],
    readiness: { calendar_connected: false, paid_call_enabled: true, bookable: false },
  })
  const result = load({
    cardMode: true,
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: bookable,
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        return { ok: true, status: 200, json: async () => (reads === 1 ? bookable : unbookable) }
      },
    },
  })
  await settle()
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are on and bookable.')

  await result.rotateAuthScope()
  await settle()

  assert.equal(
    result.dom.statusOutput.textContent,
    'Paid calls are saved, but a prerequisite needs attention.',
    'the same-member reconcile paints the newest canonical readiness',
  )

  cleanupGate.resolve()
  await settle()

  assert.equal(
    result.dom.statusOutput.textContent,
    'Paid calls are saved, but a prerequisite needs attention.',
    'the settled cleanup never reverts the card to its captured snapshot',
  )
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'false')
  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
})

test('a satisfied Paid receipt announces the canonical state, never an unsaved choice', async () => {
  const cleanupGate = deferred()
  const result = load({
    cardMode: true,
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: satisfiedPaidCanonical(),
  })
  await settle()

  assert.equal(
    result.dom.statusOutput.textContent,
    'Paid calls are on and bookable.',
    'the card reports the saved canonical state while the receipt is still being retired',
  )

  cleanupGate.resolve()
  await settle()

  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are on and bookable.')
  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
})

test('a satisfied Paid receipt never masks a canonical service that breaks the contract', async () => {
  const cleanupGate = deferred()
  const result = load({
    cardMode: true,
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 25000, duration: 45 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(
    result.dom.statusOutput.textContent,
    'Update this service to the required 60-minute Paid Call duration.',
    'the real canonical warning outranks any Build Profile copy',
  )
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'false')
})

test('a Paid save during a satisfied auto-consume waits for cleanup instead of failing', async () => {
  const cleanupGate = deferred()
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: satisfiedPaidCanonical(),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 5,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  result.dom.price.value = '400'
  await result.dom.price.dispatch('input')
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), true, 'the member edit is dirty')

  const submitted = result.window.StarterPaidCallSettings.submit()
  await settle()
  cleanupGate.resolve()

  assert.ok(await submitted, 'the member edit is saved rather than rejected by the passive cleanup')
  await settle()

  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length,
    1,
    'the edit made during cleanup reaches canonical exactly once',
  )
})

test('a step-6 save during a satisfied Paid auto-consume succeeds without a canonical write', async () => {
  const cleanupGate = deferred()
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: satisfiedPaidCanonical(),
  })
  await settle()

  assert.equal(
    result.window.StarterPaidCallSettings.hasChanges(), false,
    'a receipt canonical already satisfies is never an unsaved step-6 edit',
  )
  assert.ok(
    await result.window.StarterPaidCallSettings.submit(),
    'a step-6 save landing inside the cleanup window still reports success',
  )
  assert.equal(result.calls.some((call) => call.method === 'POST'), false, 'the background repair makes no canonical write')

  cleanupGate.resolve()
  await settle()

  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(result.dom.title.value, 'Strategy call', 'the canonical service is what the card shows throughout')
  assert.equal(Number(result.dom.price.value), 250)
})

test('a transient Paid receipt read failure keeps the pending choice visible and declinable', async () => {
  let failNextRead = false
  const result = load({
    cardMode: true,
    memberJsonReadGate: () => (failNextRead ? Promise.reject(new Error('Memberstack unavailable')) : null),
    memberJSON: PENDING_PAID_ENABLE,
    initial: canonical({ readiness: GATED_PAID_READINESS }),
  })
  await settle()
  assert.equal(result.dom.enabled.checked, true, 'the pending enable is hydrated')

  failNextRead = true
  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()

  assert.equal(result.dom.enabled.checked, true, 'a transient read failure never erases the pending choice')
  assert.equal(result.dom.title.value, 'Strategy call')
  assert.equal(Number(result.dom.price.value), 250)
  assert.equal(result.memberJsonWrites.length, 0, 'a failed read consumes nothing')
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false', 'the pending choice stays declinable')

  failNextRead = false
  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()

  assert.equal(result.dom.enabled.checked, true, 'a later successful refresh reconciles the same choice')
  assert.equal(result.memberJsonWrites.length, 0)
})

test('a prerequisite refresh during a satisfied Paid auto-consume never resurrects the receipt', async () => {
  const cleanupGate = deferred()
  let reads = 0
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: satisfiedPaidCanonical(),
    routes: {
      // The canonical rate moves on while the repair is in flight, so a refresh
      // that re-reads the receipt can no longer self-heal by consuming it.
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        return {
          ok: true,
          status: 200,
          json: async () => (reads === 1 ? satisfiedPaidCanonical() : canonical({
            services: [service({ title: 'Strategy call', price_cents: 40000 })],
            readiness: { paid_call_enabled: true, bookable: true },
          })),
        }
      },
    },
  })
  await settle()

  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()

  cleanupGate.resolve()
  await settle()

  assert.equal(result.memberJsonWrites.length, 1, 'the satisfied receipt is consumed exactly once')
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(
    result.window.StarterPaidCallSettings.hasChanges(), false,
    'the concurrent refresh never repaints the consumed receipt as an unsaved step-6 edit',
  )
  assert.equal(result.dom.title.value, 'Strategy call', 'the card keeps the canonical service')
  assert.equal(Number(result.dom.price.value), 400, 'the newest canonical rate wins over the consumed receipt')
  assert.equal(result.calls.some((call) => call.method === 'POST'), false, 'a repair makes no canonical write')
})

test('a satisfied Paid auto-consume and another queued member-JSON writer both keep their own keys', async () => {
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: satisfiedPaidCanonical(),
  })
  const memberstack = result.window.$memberstackDom
  const unrelatedWrite = (result.window.__tsMemberJsonWrite || Promise.resolve()).then(async () => {
    const current = (await memberstack.getMemberJSON()).data
    await memberstack.updateMemberJSON({ json: { ...current, tours: { 'starter-dashboard': 'seen' } } })
  })
  result.window.__tsMemberJsonWrite = unrelatedWrite.then(() => {}, () => {})
  await unrelatedWrite
  await settle()

  const stored = result.memberJsonWrites.at(-1)
  assert.equal(stored.starter_call_settings_intent_v3, undefined, 'the consumed branch is not resurrected by the other writer')
  assert.deepEqual(stored.tours, { 'starter-dashboard': 'seen' }, "the other writer's key survives the consume")
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
})

test('a Paid enable receipt canonical already satisfies is consumed on load, not re-asserted', async () => {
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 25000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(result.dom.title.value, 'Strategy call')
  assert.equal(Number(result.dom.price.value), 250)
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
})

test('a stale Paid enable receipt cannot replace a newer canonical rate', async () => {
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      services: [service({ title: 'Strategy call', price_cents: 40000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
  assert.equal(result.dom.price.value, 400)
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
})

test('a member edit made while a satisfied Paid receipt is being consumed is never repainted away', async () => {
  const cleanupGate = deferred()
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJsonUpdateGate: cleanupGate.promise,
    memberJSON: SATISFIED_PAID_RECEIPT,
    initial: satisfiedPaidCanonical(),
  })
  await settle()

  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  result.dom.title.value = 'New strategy choice'
  await result.dom.title.dispatch('input')
  result.dom.price.value = '275'
  await result.dom.price.dispatch('input')
  cleanupGate.resolve()
  await settle()

  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)
  assert.equal(result.dom.title.value, 'New strategy choice')
  assert.equal(result.dom.price.value, '275')
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), true)
})

test('a pending Paid create never commits itself through an unrelated Edit Profile save', async () => {
  const result = load({
    editProfile: true,
    memberId: 'member-a',
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      readiness: {
        calendar_connected: true,
        availability_configured: true,
        stripe_connect_linked: true,
        stripe_charges_enabled: true,
        stripe_readiness_fresh: true,
      },
    }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 1,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.enabled.checked, true, 'the pending create stays visible')
  assert.equal(result.dom.title.value, 'Strategy call')
  assert.equal(
    result.window.StarterPaidCallSettings.hasChanges(),
    false,
    'a prefilled pending create is not unsaved step-6 work',
  )

  assert.ok(await result.window.StarterPaidCallSettings.submit())
  await settle()

  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length,
    0,
    'an unrelated step-6 save cannot create the service',
  )

  // The overlay already checked Yes, so a browser emits only click here.
  await result.dom.enabled.dispatch('click')
  assert.equal(
    result.window.StarterPaidCallSettings.hasChanges(),
    true,
    're-answering the prefilled Yes is the gesture that accepts it',
  )

  assert.ok(await result.window.StarterPaidCallSettings.submit())
  await settle()

  const upsert = result.calls.find((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.equal(upsert.body.title, 'Strategy call', 'the accepted pending create reaches canonical')
  assert.equal(upsert.body.price_cents, 25000)
})

test('Edit Profile hydrates and saves Paid Call settings through the canonical controller', async () => {
  const active = service()
  const result = load({
    editProfile: true,
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 5,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.window.StarterPaidCallSettings.isReady(), true)
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.price.value, 350)

  result.dom.title.value = 'Paid strategy session'
  result.dom.price.value = '425'
  await result.dom.title.dispatch('input')
  await result.dom.price.dispatch('input')
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), true)
  await result.window.StarterPaidCallSettings.submit()
  await settle()

  const upsert = result.calls.find((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.equal(upsert.body.title, 'Paid strategy session')
  assert.equal(upsert.body.price_cents, 42500)
  assert.equal(upsert.body.duration_minutes, 60)
  assert.equal(result.window.StarterPaidCallSettings.hasChanges(), false)
})

test('the published consulting-calls-paid group binds without runtime renaming', async () => {
  const result = load({
    cardMode: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical({
      services: [service({ duration: 15, price_cents: 500, revision: 1 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.disabled.getAttribute('name'), 'consulting-calls-paid')
  assert.equal(result.dom.enabled.getAttribute('name'), 'consulting-calls-paid')
  assert.equal(result.dom.disabled.checked, false)
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.enabled.getAttribute('data-call-settings-input'), 'enabled')
  assert.equal(result.dom.disabled.getAttribute('data-call-settings-input'), 'disabled')
  assert.equal(result.dom.disabledVisual.getAttribute('class').includes('w--redirected-checked'), false)
  assert.equal(result.dom.enabledVisual.getAttribute('class').includes('w--redirected-checked'), true)
})

test('production-shaped pills show only canonical Paid status', async () => {
  const active = load({
    cardMode: true,
    authoredPills: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()
  assert.equal(active.dom.onOutput.hidden, false)
  assert.equal(active.dom.offOutput.hidden, true)
  assert.equal(active.dom.onOutput.getAttribute('data-call-settings-output'), 'on')
  assert.equal(active.dom.offOutput.getAttribute('data-call-settings-output'), 'off')

  const inactive = load({
    cardMode: true,
    authoredPills: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical(),
  })
  await settle()
  assert.equal(inactive.dom.onOutput.hidden, true)
  assert.equal(inactive.dom.offOutput.hidden, false)
})

test('a sub-dollar published Paid rate uses native validation instead of failing silently', async () => {
  const result = load({
    cardMode: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical(),
  })
  await settle()
  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  result.dom.title.value = 'Paid Consultation Call'
  result.dom.price.value = '0.5'
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.dom.price.validationMessage, 'Use a whole-dollar rate from $1 to $1,000.')
  assert.equal(result.dom.price.reportValidityCalls, 1)
  assert.equal(result.dom.price.getAttribute('aria-invalid'), 'true')
  assert.equal(result.dom.statusOutput.textContent, 'Use a whole-dollar rate from $1 to $1,000.')

  result.dom.price.value = '1'
  await result.dom.price.dispatch('input')
  assert.equal(result.dom.price.validationMessage, '')
  assert.equal(result.dom.price.getAttribute('aria-invalid'), 'false')
})

test('the paid title takes up to 140 characters (Jai 2026-11-27)', async () => {
  const result = load({
    cardMode: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical(),
  })
  await settle()
  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  result.dom.price.value = '150'
  result.dom.title.value = 'x'.repeat(141)
  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.dom.title.validationMessage, 'Use a title between 3 and 140 characters.')

  result.dom.title.value = 'x'.repeat(140)
  await result.dom.title.dispatch('input')
  await result.dom.save.dispatch('click')
  await settle()
  const upserts = result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0].body.title.length, 140)
})

test('a rejected rate never blocks turning published Paid calls off', async () => {
  const result = load({
    cardMode: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  result.dom.price.value = '0.5'
  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(result.dom.price.validationMessage, 'Use a whole-dollar rate from $1 to $1,000.')
  assert.equal(result.dom.form.reportValidity(), false)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 0)

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 1)
  assert.equal(result.dom.price.validationMessage, '')
  assert.equal(result.dom.price.getAttribute('aria-invalid'), 'false')
  assert.equal(result.dom.form.reportValidity(), true)
  assert.equal(result.dom.offOutput.hidden, false)
})

test('a canonical readback clears a stale field validation state', async () => {
  const result = load({
    cardMode: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  result.dom.title.value = 'no'
  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(result.dom.title.getAttribute('aria-invalid'), 'true')

  await result.dispatchWindow('starterSchedulingConnectionStateChanged', {})
  await settle()

  assert.equal(result.dom.title.value, 'Paid Consultation Call')
  assert.equal(result.dom.title.validationMessage, '')
  assert.equal(result.dom.title.getAttribute('aria-invalid'), 'false')
})

test('drifted authored pill copy is reported on staging instead of failing silently', async () => {
  const result = load({
    cardMode: true,
    authoredPills: true,
    pillLabels: { on: 'Live', off: 'Paused' },
    hostname: 'the-starters-3-0.webflow.io',
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.onOutput.getAttribute('data-call-settings-output'), null)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /no authored status pill reads "on"/)
  assert.match(result.warnings[0], /live \| paused/)
})

test('authored pill copy padded with a non-breaking space still resolves', async () => {
  const result = load({
    cardMode: true,
    authoredPills: true,
    pillLabels: { on: '\u00a0On\u00a0', off: 'Off' },
    hostname: 'the-starters-3-0.webflow.io',
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.onOutput.hidden, false)
  assert.equal(result.dom.offOutput.hidden, true)
  assert.equal(result.warnings.length, 0)
})

test('Paid re-resolves the card when status pills and Edit arrive after the root', async () => {
  const result = load({
    cardMode: true,
    authoredPills: true,
    rootFirst: true,
    initial: canonical(),
  })
  await settle()

  result.revealSiblings()
  await settle()

  assert.equal(result.dom.onOutput.hidden, true)
  assert.equal(result.dom.onOutput.style.display, 'none')
  assert.equal(result.dom.offOutput.hidden, false)
  assert.equal(result.dom.offOutput.style.display, '')
  assert.equal(result.dom.onOutput.getAttribute('data-call-settings-output'), 'on')
  assert.equal(result.dom.offOutput.getAttribute('data-call-settings-output'), 'off')
  assert.equal(result.dom.open.getAttribute('aria-label'), 'Edit paid call settings')
  assert.equal(result.dom.statusOutput.getAttribute('role'), 'status')
  assert.equal(result.dom.statusOutput.getAttribute('aria-live'), 'polite')

  await result.dom.open.dispatch('click')
  assert.equal(result.dom.formWrapper.style.display, 'flex')
})

test('an active legacy service can update to 60 minutes while readiness is stale', async () => {
  const legacy = service({ duration: 15, price_cents: 500, revision: 1 })
  const staleReadiness = {
    stripe_readiness_fresh: false,
    paid_call_enabled: true,
    bookable: false,
  }
  const result = load({
    cardMode: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    initial: canonical({ services: [legacy], readiness: staleReadiness }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          duration: body.duration_minutes,
          price_cents: body.price_cents,
          title: body.title,
          revision: 2,
        })
        setState(canonical({ services: [saved], readiness: staleReadiness }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
  await result.dom.save.dispatch('click')
  await settle()

  const upserts = result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.equal(upserts.length, 1)
  assert.deepEqual(upserts[0].body, {
    config_id: 'cfg-paid-1',
    title: 'Paid Consultation Call',
    price_cents: 500,
    duration_minutes: 60,
    expected_revision: 1,
    idempotency_key: 'paid-call-upsert:uuid-fixed',
  })
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length, 2)
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-current'), '60')
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'false')
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are saved, but a prerequisite needs attention.')
})

test('one published group with two non-canonical values still binds Yes and No apart', async () => {
  const result = load({
    cardMode: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    cardRadioValues: { disabled: 'No thanks', enabled: 'Yes please' },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.enabled.getAttribute('data-call-settings-input'), 'enabled')
  assert.equal(result.dom.disabled.getAttribute('data-call-settings-input'), 'disabled')
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(result.dom.enabled.checked, false)
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 1)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 0)
})

test('one published group of unreadable answers binds neither radio instead of guessing', async () => {
  const result = load({
    cardMode: true,
    cardRadioNames: {
      disabled: 'consulting-calls-paid',
      enabled: 'consulting-calls-paid',
    },
    cardRadioValues: { disabled: '0', enabled: '1' },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ setState }) => {
        const saved = service({ revision: 5 })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.enabled.getAttribute('data-call-settings-input'), null)
  assert.equal(result.dom.disabled.getAttribute('data-call-settings-input'), null)
  assert.equal(result.dom.enabled.checked, false)
  assert.equal(result.dom.disabled.checked, false)

  result.dom.enabled.checked = true
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 1)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 0)
})

test('the native Paid card treats No plus Update as the guarded disable action', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(result.dom.enabled.checked, false)
  await result.dom.open.dispatch('click')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 1)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 0)
  assert.equal(result.dom.formWrapper.style.display, 'none')
})

test('a stale checked No state cannot disable an active Paid service without a change event', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service({ price_cents: 100 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ setState }) => {
        const saved = service({ price_cents: 100, revision: 5 })
        setState(canonical({ services: [saved], readiness: { paid_call_enabled: true, bookable: true } }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  // Reproduce the published Webflow hydration race without a user change.
  result.dom.disabled.checked = true
  result.dom.enabled.checked = false
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 0)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 1)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
})

test('No plus Update still disables when the Yes radio carries a non-yes value', async () => {
  const result = load({
    cardMode: true,
    cardRadioValues: { enabled: 'on' },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  assert.notEqual(
    result.dom.enabled.getAttribute('data-call-settings-input'),
    result.dom.disabled.getAttribute('data-call-settings-input'),
  )
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(result.dom.enabled.checked, false)
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 1)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 0)
})

test('a legacy No radio spelled other than no still joins the Paid group and disables', async () => {
  const result = load({
    cardMode: true,
    cardRadioValues: { disabled: 'No thanks' },
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.disabled.getAttribute('name'), 'paid-consulting-calls')
  assert.equal(result.dom.enabled.getAttribute('name'), 'paid-consulting-calls')
  assert.equal(result.dom.disabled.checked, false)

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  assert.equal(result.dom.enabled.checked, false)
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 1)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 0)
})

test('the native Paid card can disable an active service when prerequisites are stale', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service()],
      readiness: { stripe_readiness_fresh: false, paid_call_enabled: true, bookable: false },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical({ readiness: { stripe_readiness_fresh: false } }))
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
  assert.equal(result.dom.save.style.pointerEvents, '')
  assert.equal(result.dom.save.style.opacity, '')
  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 1)
})

test('the native Paid card makes No while already off a zero-write close', async () => {
  const result = load({ cardMode: true, initial: canonical() })
  await settle()

  await result.dom.open.dispatch('click')
  assert.equal(result.dom.formWrapper.style.display, 'flex')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.dom.formWrapper.style.display, 'none')
})

test('a Call Item shared with the Free card never binds the Free controls', async () => {
  const result = load({
    sharedCallItem: true,
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.formWrapper.style.display, 'none')
  assert.equal(result.dom.freeWrapper.style.display, undefined)

  await result.dom.freeOpen.dispatch('click')
  await result.dom.freeSave.dispatch('click')
  await settle()

  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.dom.formWrapper.style.display, 'none')
  assert.equal(result.dom.freeWrapper.style.display, undefined)

  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/disable/v3').length, 1)
  assert.equal(result.dom.enabled.checked, false)
})

test('an auth change during an in-flight Paid write leaves the card controls usable', async () => {
  const pending = deferred()
  const result = load({
    cardMode: true,
    initial: canonical(),
    routes: {
      '/starter/paid-call-settings/upsert/v3': () => pending.promise,
    },
  })
  await settle()

  await result.dom.open.dispatch('click')
  result.dom.enabled.checked = true
  result.dom.disabled.checked = false
  result.dom.title.value = 'Paid Consultation Call'
  result.dom.price.value = '150'
  await result.dom.save.dispatch('click')
  await settle(2)

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 1)
  assert.equal(result.dom.open.style.pointerEvents, 'none')
  assert.equal(result.dom.open.style.opacity, '0.6')

  await result.changeMember({ id: 'member-b' })
  await settle()

  assert.equal(result.dom.open.style.pointerEvents, '')
  assert.equal(result.dom.open.style.opacity, '')
  assert.equal(result.dom.close.style.pointerEvents, '')
  assert.equal(result.dom.close.style.opacity, '')

  assert.equal(result.dom.formWrapper.style.display, 'flex')
  await result.dom.open.dispatch('click')
  assert.equal(result.dom.formWrapper.style.display, 'none')
  await result.dom.open.dispatch('click')
  assert.equal(result.dom.formWrapper.style.display, 'flex')

  pending.resolve({ ok: true, status: 200, json: async () => ({ service: service() }) })
  await settle()
})

test('a transient null DOM member still updates Paid through the scheduling auth bridge', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service({ price_cents: 100 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 3,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()
  result.setCurrentMemberReader(() => null)
  result.window.xanoAuthFetch = async () => { throw new Error('mutable auth bridge must not run') }

  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.filter((call) => call.method === 'POST').length, 1)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
})

test('an expired session fails a Paid update closed before any POST', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()
  result.expireMemberSilently()

  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'false')
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'false')
  assert.equal(result.dom.title.value, '')
  assert.equal(result.dom.price.value, '')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  assert.equal(result.dom.statusOutput.textContent, 'Sign in to manage paid calls.')
})

test('a guarded Paid update mirrors the error to both outputs and clears the native block on retry', async () => {
  let attempts = 0
  const active = canonical({
    services: [service({ price_cents: 100 })],
    readiness: { paid_call_enabled: true, bookable: true },
  })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ setState }) => {
        attempts += 1
        if (attempts === 1) {
          return {
            ok: false,
            status: 400,
            json: async () => ({ message: 'Resolve in-flight bookings before updating this service' }),
          }
        }
        setState(active)
        return {
          ok: true,
          status: 200,
          json: async () => ({ service: service({ price_cents: 100 }) }),
        }
      },
    },
  })
  await settle()
  await result.dom.open.dispatch('click')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.equal(
    result.dom.statusOutput.textContent,
    'Resolve in-flight bookings before updating this service',
  )
  assert.equal(
    result.dom.nativeErrorMessage.textContent,
    'Resolve in-flight bookings before updating this service',
  )
  assert.equal(result.dom.nativeError.style.display, 'block')
  assert.equal(result.dom.nativeError.getAttribute('data-call-settings-error-visible'), 'true')
  assert.equal(result.dom.nativeError.getAttribute('aria-hidden'), 'false')
  assert.equal(result.dom.nativeError.getAttribute('role'), 'alert')
  assert.equal(result.dom.formWrapper.style.display, 'flex')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')

  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are on and bookable.')
  assert.equal(result.dom.nativeErrorMessage.textContent, '')
  assert.equal(result.dom.nativeError.style.display, 'none')
  assert.equal(result.dom.nativeError.getAttribute('data-call-settings-error-visible'), 'false')
  assert.equal(result.dom.nativeError.getAttribute('aria-hidden'), 'true')
})

test('an invalid Paid retry clears the request error without a second write', async () => {
  const active = canonical({
    services: [service({ price_cents: 100 })],
    readiness: { paid_call_enabled: true, bookable: true },
  })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/upsert/v3': () => ({
        ok: false,
        status: 400,
        json: async () => ({ message: 'Resolve in-flight bookings before updating this service' }),
      }),
    },
  })
  await settle()
  await result.dom.open.dispatch('click')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.dom.nativeError.style.display, 'block')
  assert.equal(result.dom.nativeError.getAttribute('data-call-settings-error-visible'), 'true')

  const terms = new El('input', { name: 'call-terms', required: '' })
  result.dom.form.append(terms)
  const reports = withNativeConstraintValidation(result.dom.form)
  await result.dom.save.dispatch('click')
  await settle()

  assert.deepEqual(reports, [['call-terms']])
  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length,
    1,
  )
  assert.equal(result.dom.nativeErrorMessage.textContent, '')
  assert.equal(result.dom.nativeError.style.display, 'none')
  assert.equal(result.dom.nativeError.getAttribute('aria-hidden'), 'true')
})

test('a Paid prerequisite refresh clears an update error while pending and replaces it only on failure', async () => {
  const successfulRefresh = deferred()
  const failedRefresh = deferred()
  let reads = 0
  const active = canonical({
    services: [service({ price_cents: 100 })],
    readiness: { paid_call_enabled: true, bookable: true },
  })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        if (reads === 1) return { ok: true, status: 200, json: async () => active }
        return reads === 2 ? successfulRefresh.promise : failedRefresh.promise
      },
      '/starter/paid-call-settings/upsert/v3': () => ({
        ok: false,
        status: 400,
        json: async () => ({ message: 'Resolve in-flight bookings before updating this service' }),
      }),
    },
  })
  await settle()
  await result.dom.open.dispatch('click')
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.dom.nativeError.style.display, 'block')
  assert.equal(
    result.dom.nativeErrorMessage.textContent,
    'Resolve in-flight bookings before updating this service',
  )

  await result.dispatchWindow('starterStripeConnectReady', {})
  await settle(2)

  assert.equal(result.dom.nativeErrorMessage.textContent, '')
  assert.equal(result.dom.nativeError.style.display, 'none')
  assert.equal(result.dom.nativeError.getAttribute('aria-hidden'), 'true')

  successfulRefresh.resolve({ ok: true, status: 200, json: async () => active })
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
  assert.equal(result.dom.nativeErrorMessage.textContent, '')
  assert.equal(result.dom.nativeError.style.display, 'none')

  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(result.dom.nativeError.style.display, 'block')

  await result.dispatchWindow('starterStripeConnectReady', {})
  await settle(2)

  assert.equal(result.dom.nativeErrorMessage.textContent, '')
  assert.equal(result.dom.nativeError.style.display, 'none')

  failedRefresh.resolve({
    ok: false,
    status: 503,
    json: async () => ({ message: 'temporarily unavailable' }),
  })
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.equal(
    result.dom.nativeErrorMessage.textContent,
    'Paid-call settings could not be refreshed. Reload the page to check their current state.',
  )
  assert.equal(result.dom.nativeError.style.display, 'block')
  assert.equal(result.dom.nativeError.getAttribute('aria-hidden'), 'false')
  assert.equal(result.dom.nativeError.getAttribute('data-call-settings-error-box'), '')
  if (result.dom.nativeError.parentElement) {
    assert.equal(result.dom.nativeError.parentElement.getAttribute('data-call-settings-error-container'), 'true')
  }
})

test('an expired session fails a Paid disable closed before any POST', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()
  result.dom.disabled.checked = true
  await result.dom.disabled.dispatch('change')
  result.expireMemberSilently()

  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'false')
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'false')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  assert.equal(result.dom.statusOutput.textContent, 'Sign in to manage paid calls.')
})

test('a fail-closed Paid reset leaves exactly one OFF status pill', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.onOutput.style.display, '')
  assert.equal(result.dom.offOutput.style.display, 'none')

  result.expireMemberSilently()
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.dom.onOutput.hidden, true)
  assert.equal(result.dom.onOutput.style.display, 'none')
  assert.equal(result.dom.offOutput.hidden, false)
  assert.equal(result.dom.offOutput.style.display, '')
  assert.equal(result.dom.priceOutput.textContent, 'Not set')
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-current'), '')
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-required'), '60')
})

test('the Paid card shows only the OFF pill while canonical settings load', async () => {
  const initialRead = deferred()
  const result = load({
    cardMode: true,
    routes: {
      '/starter/paid-call-settings/get/v3': () =>
        initialRead.promise.then((value) => ({ ok: true, status: 200, json: async () => value })),
    },
  })
  await settle(2)

  assert.equal(result.dom.statusOutput.textContent, 'Loading paid-call settings…')
  assert.equal(result.dom.onOutput.hidden, true)
  assert.equal(result.dom.onOutput.style.display, 'none')
  assert.equal(result.dom.offOutput.hidden, false)
  assert.equal(result.dom.offOutput.style.display, '')

  initialRead.resolve(
    canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  )
  await settle(2)

  assert.equal(result.dom.onOutput.style.display, '')
  assert.equal(result.dom.offOutput.style.display, 'none')
})

test('the Paid card price output renders the grouped maximum and rejects out-of-contract values', async () => {
  const grouped = load({
    cardMode: true,
    initial: canonical({
      services: [service({ price_cents: 100000 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()
  assert.equal(grouped.dom.priceOutput.textContent, '$1,000.00')
  assert.equal(grouped.dom.onOutput.style.display, '')
  assert.equal(grouped.dom.offOutput.style.display, 'none')

  // A stored rate the contract rejects is still the member's real value: the card
  // names it beside the correction-required state instead of reading as unset.
  const legacyCents = load({
    cardMode: true,
    initial: canonical({
      services: [service({ price_cents: 1050 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()
  assert.equal(legacyCents.dom.priceOutput.textContent, '$10.50')
  assert.equal(legacyCents.dom.root.getAttribute('data-paid-call-rate-state'), 'correction-required')
  assert.equal(legacyCents.dom.root.getAttribute('data-paid-call-bookable'), 'false')

  const off = load({ cardMode: true, initial: canonical() })
  await settle()
  assert.equal(off.dom.priceOutput.textContent, 'Not set')
  assert.equal(off.dom.onOutput.style.display, 'none')
  assert.equal(off.dom.offOutput.style.display, '')
})

test('Paid input rejects maximum plus one and non-ASCII-digit number syntax before POST', async () => {
  for (const value of ['1001', '-1', '1.5', '1,000', '$50', '1e2']) {
    const result = load({
      cardMode: true,
      initial: canonical(),
    })
    await settle()
    result.dom.enabled.checked = true
    await result.dom.enabled.dispatch('change')
    result.dom.title.value = 'Paid Consultation Call'
    result.dom.price.value = value
    await result.dom.save.dispatch('click')
    await settle()
    assert.equal(result.calls.some((call) => call.method === 'POST'), false, `${value} must not POST`)
    assert.equal(result.dom.price.validationMessage, 'Use a whole-dollar rate from $1 to $1,000.')
  }
})

test('the current native Paid card price marker renders canonical USD without a new Webflow hook', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.priceOutput, null)
  assert.equal(result.dom.authoredPriceText.textContent, '$5.00')
})

test('the published split-span Paid price tile renders and clears the canonical amount', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true, split: true },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.authoredPriceSymbol.textContent, '$')
  assert.equal(result.dom.authoredPriceNumber.textContent, '5.00')

  result.expireMemberSilently()
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.dom.authoredPriceSymbol.style.display, 'none')
  assert.equal(result.dom.authoredPriceNumber.textContent, 'Not set')
})

test('a split-span Paid price tile continued by a cents span stays Designer-owned', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true, split: true, cents: true },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.authoredPriceSymbol.textContent, '$')
  assert.equal(result.dom.authoredPriceNumber.textContent, '150')
  assert.equal(result.dom.authoredPriceCents.textContent, '.00')
})

test('an authored Paid amount continued by a cents sibling stays Designer-owned', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true, cents: true },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.authoredPriceText.textContent, '$150')
  assert.equal(result.dom.authoredPriceCents.textContent, '.00')
})

test('the authored Paid price tile replaces the placeholder with Not set while calls are off', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true },
    initial: canonical(),
    beforeLoad(dom) {
      dom.authoredPriceCard.style.color = '#123456'
      dom.authoredPriceCard.style['background-color'] = '#fefefe'
    },
  })
  await settle()

  assert.equal(result.dom.authoredPriceText.textContent, 'Not set')
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are off. Add a rate to turn them on.')
  assert.equal(result.dom.card.getAttribute('data-paid-call-card-state'), 'off')
  assert.equal(computedStyle(result.document, result.dom.authoredPriceCard).opacity || '', '')
  assert.equal(computedStyle(result.document, result.dom.authoredPriceCard).outline || '', '')
  assert.equal(computedStyle(result.document, result.dom.authoredPriceCard)['outline-offset'] || '', '')
  assert.equal(computedStyle(result.document, result.dom.authoredPriceCard)['box-shadow'] || '', '')
  assert.equal(computedStyle(result.document, result.dom.authoredPriceCard).color, '#123456')
  assert.equal(computedStyle(result.document, result.dom.authoredPriceCard)['background-color'], '#fefefe')
  assert.equal(computedStyle(result.document, result.dom.authoredPriceCard).filter || '', '')
  assert.ok(effectiveContrastRatio(
    computedStyle(result.document, result.dom.authoredPriceCard).color,
    computedStyle(result.document, result.dom.authoredPriceCard)['background-color'],
    1,
  ) >= 4.5)
  assert.equal(computedStyle(result.document, result.dom.card).opacity || '', '')
  assert.equal(computedStyle(result.document, result.dom.offOutput).opacity || '', '')
  assert.equal(computedStyle(result.document, result.dom.statusOutput).opacity || '', '')
  assert.equal(computedStyle(result.document, result.dom.open).opacity || '', '')
})

test('an imported V2 suggestion replaces the placeholder but stays off until confirmation', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true },
    initial: canonical({ suggestion: importedSuggestion(35000) }),
  })
  await settle()

  assert.equal(result.dom.authoredPriceText.textContent, '$350.00')
  assert.equal(result.dom.price.value, 350)
  assert.equal(result.dom.disabled.checked, true)
  assert.equal(result.dom.enabled.checked, false)
  assert.equal(result.dom.root.getAttribute('data-paid-call-rate-source'), 'legacy_v2')
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are off. Confirm the imported V2 rate to turn them on.')
})

test('a stale Paid intent is retired without displacing confirmed canonical values', async () => {
  const active = service({ title: 'Old call', price_cents: 35000 })
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'New strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({
      services: [active],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.priceOutput.textContent, '$350.00')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'true')
  assert.equal(result.dom.title.value, 'Old call')
  assert.equal(result.dom.price.value, 350)
  assert.equal(result.memberJsonWrites.length, 1)
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
})

test('an active non-USD Paid service never falls through to a pending USD receipt rate', async () => {
  const active = service({ currency: 'eur', price_cents: 30000 })
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'New strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({ services: [active] }),
  })
  await settle()

  assert.equal(result.dom.priceOutput.textContent, 'Not set')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.price.value, '', 'the invalid canonical rate stays blank for correction')
  assert.equal(result.memberJsonWrites.length, 1, 'the stale receipt is retired')
  assert.equal(result.memberJsonWrites[0].starter_call_settings_intent_v3, undefined)
})

test('a pending Paid intent outranks an imported V2 rate suggestion', async () => {
  const result = load({
    cardMode: true,
    memberId: 'member-a',
    priceTile: { canonical: false, authored: true },
    memberJSON: {
      starter_call_settings_intent_v3: {
        version: 1,
        member_id: 'member-a',
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    },
    initial: canonical({ suggestion: importedSuggestion(15000) }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 1,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.price.value, '250')
  assert.equal(result.dom.authoredPriceText.textContent, '$250.00')
  assert.equal(result.dom.root.getAttribute('data-paid-call-rate-source'), '')

  await result.window.StarterPaidCallSettings.submit()
  await settle()

  const upsert = result.calls.find((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.equal(upsert.body.price_cents, 25000)
  assert.equal(upsert.body.title, 'Strategy call')
  assert.equal(result.memberJsonWrites.at(-1).starter_call_settings_intent_v3, undefined)
})

test('an imported V2 suggestion writes only after the Starter explicitly turns it on', async () => {
  const confirmed = service({ price_cents: 35000, revision: 1 })
  const result = load({
    cardMode: true,
    initial: canonical({ suggestion: importedSuggestion(35000) }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        setState(canonical({
          services: [confirmed],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: confirmed }) }
      },
    },
  })
  await settle()

  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'false')

  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await settle()

  const upserts = result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.equal(upserts.length, 1)
  assert.deepEqual(upserts[0].body, {
    config_id: null,
    title: 'Paid Consultation Call',
    price_cents: 35000,
    duration_minutes: 60,
    expected_revision: 0,
    idempotency_key: 'paid-call-upsert:uuid-fixed',
  })
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.onOutput.style.display, '')
  assert.equal(result.dom.offOutput.style.display, 'none')
})

test('an active canonical V3 service remains authoritative over a legacy suggestion', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service({ price_cents: 27500 })],
      suggestion: importedSuggestion(35000),
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.priceOutput.textContent, '$275.00')
  assert.equal(result.dom.price.value, 275)
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.disabled.checked, false)
  assert.equal(result.dom.root.getAttribute('data-paid-call-rate-source'), '')
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are on and bookable.')
})

test('a staff prebuilt rate suggestion prefills the form but stays off until confirmation', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true },
    initial: canonical({ suggestion: { ...importedSuggestion(50000), source: 'admin_prebuilt' } }),
  })
  await settle()

  assert.equal(result.dom.authoredPriceText.textContent, '$500.00')
  assert.equal(result.dom.price.value, 500)
  assert.equal(result.dom.disabled.checked, true)
  assert.equal(result.dom.enabled.checked, false)
  assert.equal(result.dom.root.getAttribute('data-paid-call-rate-source'), 'admin_prebuilt')
  assert.equal(result.dom.statusOutput.textContent, 'Paid calls are off. Confirm the suggested rate to turn them on.')
})

test('an unknown suggestion source renders Not set and never prefills the form', async () => {
  for (const extra of [{ source: 'unknown' }, { source: 'admin_prebuilt', requires_confirmation: false }]) {
    const result = load({
      cardMode: true,
      initial: canonical({ suggestion: { ...importedSuggestion(50000), ...extra } }),
    })
    await settle()

    assert.equal(result.dom.priceOutput.textContent, 'Not set')
    assert.equal(result.dom.price.value, '')
    assert.equal(result.dom.disabled.checked, true)
    assert.equal(result.dom.root.getAttribute('data-paid-call-rate-source'), '')
  }
})

test('invalid imported V2 suggestions render Not set and never prefill the form', async () => {
  for (const priceCents of [null, '', 0, '/bin/zsh', 500.5]) {
    const result = load({
      cardMode: true,
      initial: canonical({ suggestion: importedSuggestion(priceCents) }),
    })
    await settle()

    assert.equal(result.dom.priceOutput.textContent, 'Not set')
    assert.equal(result.dom.price.value, '')
    assert.equal(result.dom.disabled.checked, true)
    assert.equal(result.dom.root.getAttribute('data-paid-call-rate-source'), '')
  }
})

test('a split-span placeholder hides its dollar sign when no rate exists', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true, split: true },
    initial: canonical(),
  })
  await settle()

  assert.equal(result.dom.authoredPriceSymbol.style.display, 'none')
  assert.equal(result.dom.authoredPriceNumber.textContent, 'Not set')
})

test('the authored Paid price tile shows Not set when the session ends', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()
  assert.equal(result.dom.authoredPriceText.textContent, '$5.00')

  result.expireMemberSilently()
  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(result.dom.statusOutput.textContent, 'Sign in to manage paid calls.')
  assert.equal(result.dom.authoredPriceText.textContent, 'Not set')
})

test('invalid active Paid rates never render or prefill a fallback', async () => {
  for (const priceCents of [null, '', 0, '/bin/zsh', 500.5]) {
    const result = load({
      cardMode: true,
      initial: canonical({
        services: [service({ price_cents: priceCents })],
        readiness: { paid_call_enabled: true, bookable: true },
      }),
    })
    await settle()

    assert.equal(result.dom.priceOutput.textContent, 'Not set')
    assert.equal(result.dom.price.value, '')
    assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  }
})

test('the authored Paid price tile paints its amount and never a caption', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true, caption: true },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.authoredPriceCaption.textContent, 'Rate')
  assert.equal(result.dom.authoredPriceText.textContent, '$5.00')
})

test('an authored Paid price tile with no currency amount is left to Designer', async () => {
  const result = load({
    cardMode: true,
    priceTile: { canonical: false, authored: true, authoredText: 'Set your rate' },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.authoredPriceText.textContent, 'Set your rate')
})

test('the canonical price output wins over an authored Paid price tile', async () => {
  const result = load({
    cardMode: true,
    priceTile: { authored: true },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.priceOutput.textContent, '$5.00')
  assert.equal(result.dom.authoredPriceText.textContent, '$150')
})

test('a price tile authored on the Free sibling card is never painted by Paid', async () => {
  const result = load({
    sharedCallItem: true,
    priceTile: { canonical: false, foreign: true },
    initial: canonical({
      services: [service({ price_cents: 500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  assert.equal(result.dom.authoredPriceText.parentElement, result.dom.authoredPriceCard)
  assert.equal(result.dom.authoredPriceCard.parentElement, result.dom.freeWrapper)
  assert.equal(result.dom.authoredPriceText.textContent, '$150')
})

test('optional prerequisite rows authored in the Paid Call Item header are painted', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({ readiness: { stripe_charges_enabled: false } }),
  })
  await settle()

  const ready = {}
  result.dom.prerequisites.forEach((item) => {
    ready[item.getAttribute('data-paid-call-prerequisite')] = item.getAttribute('data-ready')
  })
  assert.equal(ready.calendar, 'true')
  assert.equal(ready.availability, 'true')
  assert.equal(ready.stripe, 'true')
  assert.equal(ready.charges, 'false')
  assert.equal(ready.fresh, 'true')
  assert.equal(ready.bookable, 'false')
})

test('the stable call-settings attribute grammar binds the native Paid card', async () => {
  const result = load({
    stableCardMode: true,
    initial: canonical({ services: [service()], readiness: { bookable: true } }),
  })
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length, 1)
})

test('Cancel restores canonical Paid values and makes no write', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({ services: [service({ price_cents: 15000 })] }),
  })
  await settle()

  await result.dom.open.dispatch('click')
  result.dom.title.value = 'Unsaved draft'
  result.dom.price.value = '999'
  await result.dom.close.dispatch('click')

  assert.equal(result.dom.title.value, 'Paid Consultation Call')
  assert.equal(result.dom.price.value, 150)
  assert.equal(result.dom.formWrapper.style.display, 'none')
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)
})

// Models browser constraint validation for the authored native Webflow form: a
// required radio group is satisfied only when one member of the group is checked,
// and any other required control is satisfied only when it holds a value.
function withNativeConstraintValidation(form) {
  const reports = []
  form.reportValidity = () => {
    const inputs = form.querySelectorAll('input')
    const invalid = inputs.filter((input) => {
      if (input.getAttribute('required') === null) return false
      if (input.getAttribute('type') === 'radio') {
        const group = input.getAttribute('name')
        return !inputs.some((peer) => peer.getAttribute('name') === group && peer.checked)
      }
      return !String(input.value || '').trim()
    })
    reports.push(invalid.map((input) => input.getAttribute('name')))
    return invalid.length === 0
  }
  return reports
}

test('an Update click is still gated by native form validation before any write', async () => {
  const savedService = service({ price_cents: 35000, revision: 1 })
  const result = load({
    cardMode: true,
    initial: canonical(),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ setState }) => {
        setState(canonical({
          services: [savedService],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: savedService }) }
      },
    },
  })
  await settle()

  // The authored Paid card renders Yes/No as required radios, and the native form
  // may carry other required controls this controller never reads.
  result.dom.enabled.setAttribute('type', 'radio')
  result.dom.enabled.setAttribute('required', '')
  result.dom.disabled.setAttribute('type', 'radio')
  result.dom.disabled.setAttribute('required', '')
  const terms = new El('input', { name: 'call-terms', required: '' })
  result.dom.form.append(terms)
  const reports = withNativeConstraintValidation(result.dom.form)

  result.dom.enabled.checked = true
  result.dom.disabled.checked = false
  result.dom.title.value = 'Paid Consultation Call'
  result.dom.price.value = '350'

  const upserts = () =>
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3')

  await result.dom.save.dispatch('click')
  await settle(2)
  assert.deepEqual(reports, [['call-terms']])
  assert.equal(upserts().length, 0)

  terms.value = 'agreed'
  await result.dom.save.dispatch('click')
  await settle(2)
  assert.deepEqual(reports[1], [])
  assert.equal(upserts().length, 1)
})

test('native submit and Update click share one in-flight write lock', async () => {
  const pending = deferred()
  const result = load({
    cardMode: true,
    initial: canonical(),
    routes: {
      '/starter/paid-call-settings/upsert/v3': () => pending.promise,
    },
  })
  await settle()
  result.dom.enabled.checked = true
  result.dom.disabled.checked = false
  result.dom.title.value = 'Paid Consultation Call'
  result.dom.price.value = '150'

  await result.dom.save.dispatch('click')
  await result.dom.form.dispatch('submit')
  await settle(2)
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3').length, 1)
  assert.equal(result.dom.save.getAttribute('data-call-settings-busy'), 'true')
  assert.equal(result.dom.save.getAttribute('aria-busy'), 'true')
  assert.equal(result.dom.save.getAttribute('data-opp-loading'), 'true')
  assert.equal(result.dom.save.querySelector('[data-button-spinner]').style.display, 'flex')
  assert.equal(result.dom.save.querySelector('[data-button-spinner]').getAttribute('aria-hidden'), 'false')
  assert.equal(result.dom.save.querySelector('[data-opp-element="loading-hide"]').style.display, 'none')

  const saved = service({ price_cents: 15000, revision: 1 })
  pending.resolve({ ok: true, status: 200, json: async () => ({ service: saved }) })
  await settle()
  assert.equal(result.dom.save.getAttribute('data-call-settings-busy'), 'false')
  assert.equal(result.dom.save.getAttribute('aria-busy'), 'false')
  assert.equal(result.dom.save.getAttribute('data-opp-loading'), 'false')
  assert.equal(result.dom.save.querySelector('[data-button-spinner]').style.display, 'none')
  assert.equal(result.dom.save.querySelector('[data-button-spinner]').getAttribute('aria-hidden'), 'true')
  assert.equal(result.dom.save.querySelector('[data-opp-element="loading-hide"]').style.display, '')
})

test('upsert sends product intent and revision, then trusts canonical readback', async () => {
  const initial = canonical()
  const savedService = service({ price_cents: 50000, revision: 1 })
  const result = load({
    initial,
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        setState(canonical({
          services: [savedService],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: savedService }) }
      },
    },
  })
  await settle()
  result.dom.enabled.checked = true
  result.dom.title.value = 'Paid Consultation Call'
  result.dom.price.value = '500'
  result.dom.duration.value = '60'

  await result.window.StarterPaidCallSettings.save()

  const upsert = result.calls.find((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.deepEqual(upsert.body, {
    config_id: null,
    title: 'Paid Consultation Call',
    price_cents: 50000,
    duration_minutes: 60,
    expected_revision: 0,
    idempotency_key: 'paid-call-upsert:uuid-fixed',
  })
  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length, 2)
  assert.equal(result.dom.price.value, 500)
  assert.equal(result.dom.status.textContent, 'Paid calls are on and bookable.')
})

test('canonical readback does not report bookable when readiness changed during save', async () => {
  const savedService = service({ price_cents: 50000, revision: 1 })
  const result = load({
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ setState }) => {
        setState(canonical({
          services: [savedService],
          readiness: { paid_call_enabled: true, bookable: false },
        }))
        return { ok: true, status: 200, json: async () => ({ service: savedService }) }
      },
    },
  })
  await settle()
  result.dom.enabled.checked = true
  result.dom.title.value = 'Paid Consultation Call'
  result.dom.price.value = '500'
  result.dom.duration.value = '60'

  await result.window.StarterPaidCallSettings.save()

  assert.equal(result.dom.root.getAttribute('data-paid-call-bookable'), 'false')
  assert.equal(result.dom.status.textContent, 'Paid calls are saved, but a prerequisite needs attention.')
})

test('readiness events refresh canonical settings without a reload', async () => {
  const result = load({ initial: canonical({ readiness: { calendar_connected: false } }) })
  await settle()
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')

  result.getState().readiness.calendar_connected = true
  await result.dispatchWindow('starterSchedulingConnectionStateChanged', { state: 'connected' })
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length, 2)
  assert.equal(result.dom.save.disabled, false)
})

test('a loading calendar state does not start a Paid settings read', async () => {
  const result = load({ initial: canonical({ readiness: { calendar_connected: false } }) })
  await settle()
  const reads = () => result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length
  assert.equal(reads(), 1)

  await result.dispatchWindow('starterSchedulingConnectionStateChanged', { state: 'loading' })
  await settle()
  assert.equal(reads(), 1)

  result.getState().readiness.calendar_connected = true
  await result.dispatchWindow('starterSchedulingConnectionStateChanged', { state: 'connected' })
  await settle()
  assert.equal(reads(), 2)
  assert.equal(result.dom.save.disabled, false)
})

test('a newer readiness read cannot be overwritten by initial canonical state', async () => {
  const initialRead = deferred()
  const readinessRead = deferred()
  let reads = 0
  const result = load({
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        const pending = reads === 1 ? initialRead : readinessRead
        return pending.promise.then((value) => ({ ok: true, status: 200, json: async () => value }))
      },
    },
  })
  await settle(2)

  const refresh = result.dispatchWindow('starterSchedulingConnectionStateChanged', { state: 'connected' })
  await settle(2)
  readinessRead.resolve(canonical())
  await refresh
  initialRead.resolve(canonical({ readiness: { calendar_connected: false } }))
  await settle()

  assert.equal(result.dom.save.disabled, false)
  assert.equal(result.dom.status.textContent, 'Paid calls are off. Add a rate to turn them on.')
})

test('auth changes clear prior settings and load the next member canonically', async () => {
  const memberBRead = deferred()
  const result = load({
    routes: {
      '/starter/paid-call-settings/get/v3': ({ member }) => {
        const value = member && member.id === 'member-a'
          ? canonical({ services: [service({ title: 'Member A Call', price_cents: 12500 })] })
          : memberBRead.promise
        return Promise.resolve(value).then((canonicalValue) => ({
          ok: true,
          status: 200,
          json: async () => canonicalValue,
        }))
      },
    },
  })
  await settle()
  assert.equal(result.dom.title.value, 'Member A Call')
  assert.equal(result.dom.price.value, 125)

  const memberBLoad = result.changeMember({ id: 'member-b' })
  assert.equal(result.dom.title.value, '')
  assert.equal(result.dom.price.value, '')
  assert.equal(result.dom.save.disabled, true)

  memberBRead.resolve(canonical({
    services: [service({ config_id: 'cfg-paid-b', title: 'Member B Call', price_cents: 45000 })],
  }))
  await memberBLoad
  assert.equal(result.dom.title.value, 'Member B Call')
  assert.equal(result.dom.price.value, 450)

  await result.changeMember(null)
  assert.equal(result.dom.title.value, '')
  assert.equal(result.dom.price.value, '')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'false')
  assert.equal(result.dom.status.textContent, 'Sign in to manage paid calls.')
})

test('a transient empty auth notification preserves and refreshes the Paid canonical paint', async () => {
  const result = load({
    initial: canonical({
      services: [service({ title: 'Paid Consultation Call', price_cents: 100, revision: 8 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  const readsBefore = result.calls.filter(
    (call) => call.path === '/starter/paid-call-settings/get/v3',
  ).length
  const transition = result.notifyAuthChange(null)
  assert.equal(result.dom.title.value, 'Paid Consultation Call')
  assert.equal(result.dom.price.value, 1)

  await transition
  await settle()

  assert.equal(result.dom.title.value, 'Paid Consultation Call')
  assert.equal(result.dom.price.value, 1)
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(
    result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length,
    readsBefore + 1,
  )
})

test('same-member cookie rotation reloads Paid and keeps Update usable', async () => {
  let reads = 0
  let writes = 0
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service({ title: 'Original Paid Call', price_cents: 100 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/get/v3': ({ state }) => {
        reads += 1
        return { ok: true, status: 200, json: async () => state }
      },
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        writes += 1
        const saved = service({
          title: body.title,
          price_cents: body.price_cents,
          duration: body.duration_minutes,
          revision: 3,
        })
        setState(canonical({
          services: [saved],
          readiness: { paid_call_enabled: true, bookable: true },
        }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  await result.rotateAuthScope()
  await settle()

  assert.equal(reads, 2)
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')

  await result.dom.save.dispatch('click')
  await settle()

  assert.equal(writes, 1)
  assert.equal(result.dom.save.getAttribute('data-call-settings-busy'), 'false')
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
})

test('Paid shows reconnecting immediately while same-member scope is pending', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service({ price_cents: 100 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  const transition = result.beginPendingAuthScopeRotation()

  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  assert.equal(result.dom.statusOutput.textContent, 'Paid-call settings are reconnecting. Update will resume automatically.')

  result.resolvePendingAuthScope()
  await transition
  await settle()

  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
})

test('a null same-member rotation reloads Paid without clearing canonical paint', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service({ title: 'Member A Call', price_cents: 100 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
  })
  await settle()

  const transition = result.switchAuthScopeWithNullNotice({ id: 'member-a' })
  assert.equal(result.dom.title.value, 'Member A Call')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  await transition
  await settle()

  assert.equal(result.dom.title.value, 'Member A Call')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
})

test('Paid recovers automatically after a transient same-member token failure', async () => {
  let reads = 0
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service({ price_cents: 100 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/get/v3': ({ state }) => {
        reads += 1
        return { ok: true, status: 200, json: async () => state }
      },
    },
  })
  await settle()

  const transition = result.beginFailedAuthScopeRotation()
  await settle()

  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  assert.equal(result.dom.statusOutput.textContent, 'Paid-call settings are reconnecting. Update will resume automatically.')

  result.recoverAuthScope()
  result.flushTimers()
  await transition
  await settle()

  assert.equal(reads, 2)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'ready')
})

test('Paid preserves canonical paint and retries a transient rotated-scope GET', async () => {
  let reads = 0
  const active = canonical({
    services: [service({ title: 'Original Paid Call', price_cents: 100 })],
    readiness: { paid_call_enabled: true, bookable: true },
  })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        return reads === 2
          ? { ok: false, status: 503, json: async () => ({ message: 'temporarily unavailable' }) }
          : { ok: true, status: 200, json: async () => active }
      },
    },
  })
  await settle()

  const transition = result.rotateAuthScope()
  await settle()

  assert.equal(result.dom.title.value, 'Original Paid Call')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')

  result.flushTimers()
  await transition
  await settle()

  assert.equal(reads, 3)
  assert.equal(result.dom.title.value, 'Original Paid Call')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
})

test('account switch supersedes a retrying Paid rotated-scope GET', async () => {
  let memberAReads = 0
  const result = load({
    initial: canonical({ services: [service({ title: 'Member A Call', price_cents: 100 })] }),
    routes: {
      '/starter/paid-call-settings/get/v3': ({ member }) => {
        if (member.id === 'member-b') {
          return {
            ok: true,
            status: 200,
            json: async () => canonical({
              services: [service({ config_id: 'cfg-b', title: 'Member B Call', price_cents: 45000 })],
            }),
          }
        }
        memberAReads += 1
        return memberAReads === 1
          ? { ok: true, status: 200, json: async () => canonical({ services: [service({ title: 'Member A Call', price_cents: 100 })] }) }
          : { ok: false, status: 503, json: async () => ({ message: 'temporarily unavailable' }) }
      },
    },
  })
  await settle()

  const staleTransition = result.rotateAuthScope()
  await settle()
  await result.changeMember({ id: 'member-b' })
  result.flushTimers()
  await staleTransition
  await settle()

  assert.equal(result.dom.title.value, 'Member B Call')
  assert.equal(result.dom.price.value, 450)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
})

test('Paid Update is blocked while a null-auth canonical read is unresolved', async () => {
  const refresh = deferred()
  let reads = 0
  const active = canonical({
    services: [service({ price_cents: 100 })],
    readiness: { paid_call_enabled: true, bookable: true },
  })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        if (reads === 1) return { ok: true, status: 200, json: async () => active }
        return refresh.promise
      },
    },
  })
  await settle()

  const transition = result.notifyAuthChange(null)
  await settle()
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  await result.dom.save.dispatch('click')
  assert.equal(result.calls.some((call) => call.method === 'POST'), false)

  refresh.resolve({ ok: true, status: 200, json: async () => active })
  await transition
  await settle()
  assert.notEqual(result.dom.save.getAttribute('aria-disabled'), 'true')
})

test('a final Paid 401 clears stale account settings', async () => {
  let reads = 0
  const active = canonical({ services: [service({ price_cents: 100 })], readiness: { paid_call_enabled: true, bookable: true } })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        return reads === 1
          ? { ok: true, status: 200, json: async () => active }
          : { ok: false, status: 401, json: async () => ({ message: 'Unauthorized' }) }
      },
    },
  })
  await settle()
  await result.notifyAuthChange(null)
  await settle()
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'false')
  assert.equal(result.dom.title.value, '')
  assert.equal(result.dom.statusOutput.textContent, 'Sign in to manage paid calls.')
})

test('Paid rejects an unowned mutable auth fallback and accepts the verified scheduling fallback', async () => {
  let writes = 0
  const active = canonical({ services: [service({ price_cents: 100 })], readiness: { paid_call_enabled: true, bookable: true } })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/upsert/v3': () => {
        writes += 1
        return { ok: true, status: 200, json: async () => ({ service: service({ price_cents: 100 }) }) }
      },
    },
  })
  await settle()
  delete result.window.__tsSchedulingAuthFetch
  result.window.__tsSchedulingAuthBridgeOwner = 'other-bundle'
  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(writes, 0)

  result.window.__tsSchedulingAuthBridgeOwner = 'scheduling-auth'
  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(writes, 1)
})

test('an owner-changing null auth notification loads only the live Paid owner', async () => {
  const result = load({
    initial: canonical({
      services: [service({ title: 'Member A Call', price_cents: 12500 })],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/get/v3': ({ member }) => ({
        ok: true,
        status: 200,
        json: async () => canonical({
          services: [service({
            config_id: member.id === 'member-b' ? 'cfg-paid-b' : 'cfg-paid-a',
            title: member.id === 'member-b' ? 'Member B Call' : 'Member A Call',
            price_cents: member.id === 'member-b' ? 45000 : 12500,
          })],
          readiness: { paid_call_enabled: true, bookable: true },
        }),
      }),
    },
  })
  await settle()

  await result.switchAuthScopeWithNullNotice({ id: 'member-b' })
  await settle()

  assert.equal(result.dom.title.value, 'Member B Call')
  assert.equal(result.dom.price.value, 450)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.calls.filter(
    (call) => call.path === '/starter/paid-call-settings/get/v3',
  ).length, 2)
})

test('a failed post-write auth read falls back to the verified Paid update', async () => {
  const postStarted = deferred()
  const finishPost = deferred()
  let reads = 0
  let postFinished = false
  const result = load({
    initial: canonical(),
    routes: {
      '/starter/paid-call-settings/get/v3': ({ state }) => {
        reads += 1
        if (reads > 1 && !postFinished) {
          return { ok: false, status: 503, json: async () => ({ message: 'temporarily unavailable' }) }
        }
        if (reads === 3) {
          return { ok: false, status: 503, json: async () => ({ message: 'temporarily unavailable' }) }
        }
        return { ok: true, status: 200, json: async () => state }
      },
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        postStarted.resolve()
        return finishPost.promise.then(() => {
          const saved = service({
            title: body.title,
            price_cents: body.price_cents,
            duration: body.duration_minutes,
            revision: 5,
          })
          setState(canonical({
            services: [saved],
            readiness: { paid_call_enabled: true, bookable: true },
          }))
          postFinished = true
          return { ok: true, status: 200, json: async () => ({ service: saved }) }
        })
      },
    },
  })
  await settle()

  result.dom.title.value = 'Updated Paid Call'
  result.dom.price.value = '475'
  result.dom.enabled.checked = true
  await result.dom.enabled.dispatch('change')
  await result.dom.save.dispatch('click')
  await postStarted.promise
  const authTransition = result.notifyAuthChange(null)
  await settle()
  assert.equal(result.dom.title.value, 'Updated Paid Call')
  assert.equal(result.dom.price.value, '475')

  finishPost.resolve()
  await authTransition
  await settle()

  assert.equal(result.dom.title.value, 'Updated Paid Call')
  assert.equal(result.dom.price.value, 475)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(result.dom.enabled.checked, true)
  assert.equal(result.dom.save.getAttribute('data-call-settings-busy'), 'false')
  assert.equal(reads, 3)

  await result.dom.save.dispatch('click')
  await settle()
  assert.equal(result.calls.filter(
    (call) => call.path === '/starter/paid-call-settings/upsert/v3',
  ).length, 2)
})

test('prerequisite events coalesce behind Paid write auth recovery', async () => {
  const postStarted = deferred()
  const finishPost = deferred()
  let reads = 0
  const result = load({
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/get/v3': ({ state }) => {
        reads += 1
        return { ok: true, status: 200, json: async () => state }
      },
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        postStarted.resolve()
        return finishPost.promise.then(() => {
          const saved = service({
            title: body.title,
            price_cents: body.price_cents,
            duration: body.duration_minutes,
            revision: 5,
          })
          setState(canonical({
            services: [saved],
            readiness: { paid_call_enabled: true, bookable: true },
          }))
          return { ok: true, status: 200, json: async () => ({ service: saved }) }
        })
      },
    },
  })
  await settle()

  result.dom.title.value = 'Updated Paid Call'
  result.dom.price.value = '475'
  await result.dom.save.dispatch('click')
  await postStarted.promise
  const authTransition = result.notifyAuthChange(null)
  await settle()
  await result.dispatchWindow('starterSchedulingConnectionStateChanged')
  await result.dispatchWindow('starterStripeConnectReady')
  assert.equal(reads, 1)

  finishPost.resolve()
  await authTransition
  await settle()

  assert.equal(result.dom.title.value, 'Updated Paid Call')
  assert.equal(result.dom.price.value, 475)
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'true')
  assert.equal(reads, 3)
})

test('queued prerequisite events do not erase a failed Paid write error', async () => {
  const postStarted = deferred()
  const finishPost = deferred()
  let reads = 0
  const active = canonical({
    services: [service({ price_cents: 100 })],
    readiness: { paid_call_enabled: true, bookable: true },
  })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/get/v3': () => {
        reads += 1
        return { ok: true, status: 200, json: async () => active }
      },
      '/starter/paid-call-settings/upsert/v3': () => {
        postStarted.resolve()
        return finishPost.promise
      },
    },
  })
  await settle()

  await result.dom.open.dispatch('click')
  await result.dom.save.dispatch('click')
  await postStarted.promise
  await result.dispatchWindow('starterSchedulingConnectionStateChanged')
  await result.dispatchWindow('starterStripeConnectReady')
  assert.equal(reads, 1)

  finishPost.resolve({
    ok: false,
    status: 400,
    json: async () => ({ message: 'Resolve in-flight bookings before updating this service' }),
  })
  await settle()

  assert.equal(reads, 1)
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.equal(result.dom.nativeError.style.display, 'block')
  assert.equal(result.dom.nativeError.getAttribute('data-call-settings-error-visible'), 'true')
  assert.equal(
    result.dom.nativeErrorMessage.textContent,
    'Resolve in-flight bookings before updating this service',
  )
})

test('a null auth notice does not leave a failed Paid write busy or erase its error', async () => {
  const postStarted = deferred()
  const finishPost = deferred()
  const active = canonical({
    services: [service({ price_cents: 100 })],
    readiness: { paid_call_enabled: true, bookable: true },
  })
  const result = load({
    cardMode: true,
    initial: active,
    routes: {
      '/starter/paid-call-settings/get/v3': () => ({
        ok: true,
        status: 200,
        json: async () => active,
      }),
      '/starter/paid-call-settings/upsert/v3': () => {
        postStarted.resolve()
        return finishPost.promise
      },
    },
  })
  await settle()

  await result.dom.open.dispatch('click')
  await result.dom.save.dispatch('click')
  await postStarted.promise
  const authTransition = result.notifyAuthChange(null)
  finishPost.resolve({
    ok: false,
    status: 400,
    json: async () => ({ message: 'Resolve in-flight bookings before updating this service' }),
  })
  await authTransition
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.equal(result.dom.save.getAttribute('data-call-settings-busy'), 'false')
  assert.equal(result.dom.save.querySelector('[data-button-spinner]').style.display, 'none')
  assert.equal(
    result.dom.nativeErrorMessage.textContent,
    'Resolve in-flight bookings before updating this service',
  )
})

test('logout supersedes pending Paid write revalidation', async () => {
  const postStarted = deferred()
  const finishPost = deferred()
  const transitionStarted = deferred()
  const failTransition = deferred()
  let reads = 0
  const result = load({
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/get/v3': ({ state }) => {
        reads += 1
        if (reads === 3) {
          transitionStarted.resolve()
          return failTransition.promise
        }
        return { ok: true, status: 200, json: async () => state }
      },
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        postStarted.resolve()
        return finishPost.promise.then(() => {
          const saved = service({
            title: body.title,
            price_cents: body.price_cents,
            duration: body.duration_minutes,
            revision: 5,
          })
          setState(canonical({
            services: [saved],
            readiness: { paid_call_enabled: true, bookable: true },
          }))
          return { ok: true, status: 200, json: async () => ({ service: saved }) }
        })
      },
    },
  })
  await settle()

  result.dom.title.value = 'Updated Paid Call'
  result.dom.price.value = '475'
  await result.dom.save.dispatch('click')
  await postStarted.promise
  const staleTransition = result.notifyAuthChange(null)
  await settle()
  finishPost.resolve()
  await transitionStarted.promise
  result.expireMemberSilently()
  await result.notifyAuthChange(null)
  failTransition.resolve({
    ok: false,
    status: 503,
    json: async () => ({ message: 'temporarily unavailable' }),
  })
  await staleTransition
  await settle()

  assert.equal(result.dom.title.value, '')
  assert.equal(result.dom.price.value, '')
  assert.equal(result.dom.status.textContent, 'Sign in to manage paid calls.')
})

test('account switch supersedes pending Paid write revalidation', async () => {
  const postStarted = deferred()
  const finishPost = deferred()
  const transitionStarted = deferred()
  const failTransition = deferred()
  let memberAReads = 0
  const result = load({
    initial: canonical({
      services: [service()],
      readiness: { paid_call_enabled: true, bookable: true },
    }),
    routes: {
      '/starter/paid-call-settings/get/v3': ({ member, state }) => {
        if (member.id === 'member-b') {
          return {
            ok: true,
            status: 200,
            json: async () => canonical({
              services: [service({
                config_id: 'cfg-paid-b',
                title: 'Member B Call',
                price_cents: 45000,
              })],
            }),
          }
        }
        memberAReads += 1
        if (memberAReads === 3) {
          transitionStarted.resolve()
          return failTransition.promise
        }
        return { ok: true, status: 200, json: async () => state }
      },
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        postStarted.resolve()
        return finishPost.promise.then(() => {
          const saved = service({
            title: body.title,
            price_cents: body.price_cents,
            duration: body.duration_minutes,
            revision: 5,
          })
          setState(canonical({
            services: [saved],
            readiness: { paid_call_enabled: true, bookable: true },
          }))
          return { ok: true, status: 200, json: async () => ({ service: saved }) }
        })
      },
    },
  })
  await settle()

  result.dom.title.value = 'Updated Paid Call'
  result.dom.price.value = '475'
  await result.dom.save.dispatch('click')
  await postStarted.promise
  const staleTransition = result.notifyAuthChange(null)
  await settle()
  finishPost.resolve()
  await transitionStarted.promise
  await result.changeMember({ id: 'member-b' })
  failTransition.resolve({
    ok: false,
    status: 503,
    json: async () => ({ message: 'temporarily unavailable' }),
  })
  await staleTransition
  await settle()

  assert.equal(result.dom.title.value, 'Member B Call')
  assert.equal(result.dom.price.value, 450)
})

test('a stale Paid same-member revalidation cannot repaint after logout', async () => {
  const staleMember = deferred()
  const result = load({
    initial: canonical({
      services: [service({ title: 'Paid Consultation Call', price_cents: 100 })],
    }),
  })
  await settle()

  result.setCurrentMemberReader(() => staleMember.promise)
  const staleTransition = result.notifyAuthChange(null)
  assert.equal(result.dom.title.value, 'Paid Consultation Call')

  result.expireMemberSilently()
  result.setCurrentMemberReader(() => null)
  await result.notifyAuthChange(null)
  staleMember.resolve({ id: 'member-a' })
  await staleTransition
  await settle()

  assert.equal(result.dom.title.value, '')
  assert.equal(result.dom.price.value, '')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  assert.equal(result.dom.status.textContent, 'Sign in to manage paid calls.')
})

test('a newer Paid account switch supersedes pending empty-auth revalidation', async () => {
  const staleMember = deferred()
  const result = load({
    routes: {
      '/starter/paid-call-settings/get/v3': ({ member }) => ({
        ok: true,
        status: 200,
        json: async () => canonical({
          services: [service({
            config_id: member.id === 'member-b' ? 'cfg-paid-b' : 'cfg-paid-a',
            title: member.id === 'member-b' ? 'Member B Call' : 'Member A Call',
            price_cents: member.id === 'member-b' ? 45000 : 12500,
          })],
        }),
      }),
    },
  })
  await settle()

  result.setCurrentMemberReader(() => staleMember.promise)
  const staleTransition = result.notifyAuthChange(null)
  result.setCurrentMemberReader(() => ({ id: 'member-b' }))
  await result.changeMember({ id: 'member-b' })
  staleMember.resolve({ id: 'member-a' })
  await staleTransition
  await settle()

  assert.equal(result.dom.title.value, 'Member B Call')
  assert.equal(result.dom.price.value, 450)
  assert.equal(result.dom.enabled.checked, true)
})

test('late Memberstack arrival still wires auth changes', async () => {
  const memberReady = deferred()
  const result = load({
    initial: canonical({ services: [service({ title: 'Member A Call' })] }),
    memberReady: memberReady.promise,
    withoutMemberstackAtLoad: true,
  })
  await settle(2)
  assert.equal(result.timers.length, 1)

  result.installMemberstack()
  result.flushTimers()
  memberReady.resolve({ id: 'member-a' })
  await settle()
  assert.equal(result.dom.title.value, 'Member A Call')

  await result.changeMember(null)
  assert.equal(result.dom.title.value, '')
  assert.equal(result.dom.price.value, '')
  assert.equal(result.dom.root.getAttribute('data-paid-call-enabled'), 'false')
  assert.equal(result.dom.status.textContent, 'Sign in to manage paid calls.')
})

test('late Memberstack arrival starts the initial canonical read when memberReady resolved first', async () => {
  const memberReady = deferred()
  const result = load({
    initial: canonical({ services: [service({ title: 'Member A Call' })] }),
    memberReady: memberReady.promise,
    withoutMemberstackAtLoad: true,
  })
  memberReady.resolve({ id: 'member-a' })
  await settle()

  assert.equal(result.calls.length, 0)
  assert.equal(result.timers.length, 1)

  result.installMemberstack()
  result.flushTimers()
  await settle()

  assert.equal(result.calls.filter((call) => call.path === '/starter/paid-call-settings/get/v3').length, 1)
  assert.equal(result.dom.title.value, 'Member A Call')
})

test('late bootstrap keeps a live account switch over stale memberReady identity', async () => {
  const memberReady = deferred()
  const result = load({
    memberReady: memberReady.promise,
    withoutMemberstackAtLoad: true,
    routes: {
      '/starter/paid-call-settings/get/v3': ({ member }) => ({
        ok: true,
        status: 200,
        json: async () => canonical({
          services: [service({
            config_id: member.id === 'member-b' ? 'cfg-paid-b' : 'cfg-paid-a',
            title: member.id === 'member-b' ? 'Member B Call' : 'Member A Call',
          })],
        }),
      }),
    },
  })
  await settle(2)

  result.installMemberstack()
  result.flushTimers()
  const memberBLoad = result.changeMember({ id: 'member-b' })
  memberReady.resolve({ id: 'member-a' })
  await memberBLoad
  await settle()

  assert.equal(result.dom.title.value, 'Member B Call')
  assert.equal(result.warnings.length, 0)
  assert.ok(result.calls.length >= 1)
})

test('disable sends the canonical revision and verifies the service is inactive', async () => {
  const active = service({ revision: 7 })
  const result = load({
    initial: canonical({ services: [active], readiness: { paid_call_enabled: true, bookable: true } }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical())
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  await result.window.StarterPaidCallSettings.disable()

  const disable = result.calls.find((call) => call.path === '/starter/paid-call-settings/disable/v3')
  assert.deepEqual(disable.body, {
    config_id: 'cfg-paid-1',
    expected_revision: 7,
    idempotency_key: 'paid-call-disable:uuid-fixed',
  })
  assert.equal(result.dom.enabled.checked, false)
  assert.equal(result.dom.status.textContent, 'Paid calls are off.')
})

test('blocks enable when a canonical prerequisite is missing', async () => {
  const result = load({ initial: canonical({ readiness: { stripe_charges_enabled: false } }) })
  await settle()
  result.dom.enabled.checked = true
  result.dom.title.value = 'Paid Consultation Call'
  result.dom.price.value = '500'
  result.dom.duration.value = '60'

  const saved = await result.window.StarterPaidCallSettings.save()

  assert.equal(saved, null)
  assert.equal(result.calls.some((call) => call.path.includes('/upsert/')), false)
  assert.equal(result.dom.save.disabled, true)
})

test('the panel wiring offers Save for an active service while readiness is stale', async () => {
  const staleReadiness = {
    stripe_readiness_fresh: false,
    paid_call_enabled: true,
    bookable: false,
  }
  const result = load({
    initial: canonical({
      services: [service({ duration: 15, revision: 1 })],
      readiness: staleReadiness,
    }),
    routes: {
      '/starter/paid-call-settings/upsert/v3': ({ body, setState }) => {
        const saved = service({
          duration: body.duration_minutes,
          price_cents: body.price_cents,
          title: body.title,
          revision: 2,
        })
        setState(canonical({ services: [saved], readiness: staleReadiness }))
        return { ok: true, status: 200, json: async () => ({ service: saved }) }
      },
    },
  })
  await settle()

  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
  assert.equal(result.dom.save.disabled, false)

  const saved = await result.window.StarterPaidCallSettings.save()
  await settle()

  assert.ok(saved)
  const upserts = result.calls.filter((call) => call.path === '/starter/paid-call-settings/upsert/v3')
  assert.equal(upserts.length, 1)
  assert.equal(upserts[0].body.duration_minutes, 60)
  assert.equal(upserts[0].body.expected_revision, 1)
  assert.equal(result.dom.root.getAttribute('data-paid-call-duration-current'), '60')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
})

test('fails closed when canonical state has duplicate active paid services', async () => {
  const result = load({ initial: canonical({ services: [service(), service({ config_id: 'cfg-paid-2' })] }) })
  await settle()
  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.match(result.dom.status.textContent, /unavailable/i)
})

function stripeNotLinked(overrides = {}) {
  return canonical({
    readiness: { stripe_connect_linked: false, stripe_charges_enabled: false, ...overrides },
  })
}

function blockerLink(dom) {
  return dom.nativeErrorMessage.children.find((child) => child.getAttribute('data-paid-call-blocker-action') === 'stripe') || null
}

function stripeControl(attrs = {}) {
  const control = new El('div', { 'data-stripe-connect-action': 'start', ...attrs })
  control.clicks = 0
  control.click = () => { control.clicks += 1 }
  return control
}

test('shows why Update is blocked when Stripe is not connected', async () => {
  const result = load({ cardMode: true, initial: stripeNotLinked() })
  await settle()

  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  assert.equal(result.dom.nativeError.style.display, 'block')
  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), 'stripe')
  assert.equal(result.dom.nativeError.getAttribute('data-call-settings-error-visible'), 'true')
  assert.equal(result.dom.nativeError.getAttribute('aria-hidden'), 'false')
  assert.equal(result.dom.nativeError.getAttribute('role'), 'status')
  assert.match(result.dom.nativeErrorMessage.textContent, /connect Stripe first/)
  const link = blockerLink(result.dom)
  assert.ok(link, 'Connect Stripe link is painted')
  assert.equal(link.textContent, 'Connect Stripe')
  assert.equal(link.getAttribute('href'), '/starter-dashboard')
  assert.equal(result.calls.filter((call) => call.method === 'POST').length, 0)
})

test('the Connect Stripe link reuses the visible dashboard Stripe control', async () => {
  const hiddenState = new El('div', { 'data-stripe-connect-element': 'incomplete' })
  hiddenState.hidden = true
  const hiddenStart = stripeControl()
  hiddenState.append(hiddenStart)
  const visibleStart = stripeControl()
  const result = load({
    cardMode: true,
    initial: stripeNotLinked(),
    querySelectorAll: (selector) =>
      selector === '[data-stripe-connect-action="start"]' ? [hiddenStart, visibleStart] : [],
  })
  await settle()

  let prevented = false
  blockerLink(result.dom).listeners.get('click')[0]({ preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(hiddenStart.clicks, 0)
  assert.equal(visibleStart.clicks, 1)
})

test('the Connect Stripe link falls back to the dashboard URL with no Stripe control', async () => {
  const result = load({ cardMode: true, initial: stripeNotLinked() })
  await settle()

  let prevented = false
  blockerLink(result.dom).listeners.get('click')[0]({ preventDefault: () => { prevented = true } })
  assert.equal(prevented, false)
})

test('names the unfinished Stripe setup when charges are not enabled', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({ readiness: { stripe_charges_enabled: false } }),
  })
  await settle()

  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), 'charges')
  assert.equal(blockerLink(result.dom).textContent, 'Finish Stripe setup')
})

test('names the calendar step first and offers no Stripe link', async () => {
  const result = load({
    cardMode: true,
    initial: stripeNotLinked({ calendar_connected: false }),
  })
  await settle()

  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), 'calendar')
  assert.match(result.dom.nativeErrorMessage.textContent, /connect your calendar/)
  assert.equal(blockerLink(result.dom), null)
})

test('paints no blocker when every prerequisite is ready', async () => {
  const result = load({ cardMode: true, initial: canonical() })
  await settle()

  assert.equal(result.dom.nativeError.style.display, 'none')
  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), null)
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
})

test('paints no blocker on Edit Profile', async () => {
  const result = load({ editProfile: true, initial: stripeNotLinked() })
  await settle()

  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), null)
  assert.equal(blockerLink(result.dom), null)
})

test('clears the blocker after Stripe becomes ready', async () => {
  let current = stripeNotLinked()
  const result = load({
    cardMode: true,
    initial: current,
    routes: {
      '/starter/paid-call-settings/get/v3': () => ({ ok: true, status: 200, json: async () => current }),
    },
  })
  await settle()
  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), 'stripe')

  current = canonical()
  await result.dispatchWindow('starterStripeConnectReady', {})
  await settle()

  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), '')
  assert.equal(result.dom.nativeError.style.display, 'none')
  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'false')
})

test('paints the blocker after turning paid calls off leaves a prerequisite missing', async () => {
  const result = load({
    cardMode: true,
    initial: canonical({
      services: [service()],
      readiness: { stripe_charges_enabled: false, paid_call_enabled: true },
    }),
    routes: {
      '/starter/paid-call-settings/disable/v3': ({ setState }) => {
        setState(canonical({ readiness: { stripe_charges_enabled: false } }))
        return { ok: true, status: 200, json: async () => ({ service: { active: false } }) }
      },
    },
  })
  await settle()

  assert.ok(await result.window.StarterPaidCallSettings.disable())
  await settle()

  assert.equal(result.dom.save.getAttribute('aria-disabled'), 'true')
  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), 'charges')
  assert.equal(result.dom.nativeError.style.display, 'block')
  assert.equal(blockerLink(result.dom).textContent, 'Finish Stripe setup')
})

test('a failed canonical read replaces the painted blocker with the error', async () => {
  let fail = false
  const result = load({
    cardMode: true,
    initial: stripeNotLinked(),
    routes: {
      '/starter/paid-call-settings/get/v3': () => fail
        ? { ok: false, status: 500, json: async () => ({ message: 'boom' }) }
        : { ok: true, status: 200, json: async () => stripeNotLinked() },
    },
  })
  await settle()
  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), 'stripe')

  fail = true
  await result.dispatchWindow('starterStripeConnectReady', {})
  await settle()

  assert.equal(result.document.documentElement.getAttribute('data-paid-call-settings'), 'error')
  assert.equal(result.dom.nativeError.getAttribute('data-paid-call-blocker'), '')
  assert.equal(result.dom.nativeError.getAttribute('role'), 'alert')
  assert.doesNotMatch(result.dom.nativeErrorMessage.textContent, /connect Stripe first/)
})
