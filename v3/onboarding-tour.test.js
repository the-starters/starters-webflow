const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(require.resolve('./onboarding-tour.js'), 'utf8')

function fakeElement(attributes) {
  return {
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]
        : null
    },
  }
}

function fakeRoot(nodes) {
  return {
    querySelectorAll(selector) {
      assert.equal(selector, '[data-tour-step]')
      return nodes
    },
  }
}

function loadModule(options = {}) {
  const warnings = []
  const events = []
  let run
  const listeners = { 'modal-open': [], click: [] }
  const window = {
    setInterval: options.setInterval || setInterval,
    clearInterval: options.clearInterval || clearInterval,
    setTimeout: options.setTimeout || setTimeout,
    clearTimeout: options.clearTimeout || clearTimeout,
    $memberstackDom: options.memberstack,
    driver: options.driver,
    localStorage: options.localStorage || {
      getItem() {
        return null
      },
      setItem() {},
    },
    dispatchEvent(event) {
      events.push(event)
    },
    addEventListener(type, listener) {
      if (listeners[type]) listeners[type].push(listener)
    },
    location: { search: options.search || '' },
    URLSearchParams,
  }
  const head = {
    children: [],
    appendChild(element) {
      element.parentNode = head
      head.children.push(element)
      if (options.onAssetAppend) options.onAssetAppend(element, head)
    },
    removeChild(element) {
      const index = head.children.indexOf(element)
      if (index !== -1) head.children.splice(index, 1)
      element.parentNode = null
    },
  }
  const document = {
    // 'complete' so boot's hydration settle-delay takes the setTimeout path
    // instead of waiting for a window 'load' event the stub never fires.
    // Module load still registers run via DOMContentLoaded below because
    // addEventListener is only consulted when readyState is 'loading' at
    // eval time — so keep capturing the boot callback explicitly.
    readyState: 'loading',
    head,
    createElement(tagName) {
      return { tagName: tagName.toUpperCase(), parentNode: null }
    },
    addEventListener(type, listener) {
      if (type === 'click') listeners.click.push(listener)
      if (type === 'DOMContentLoaded') {
        run = () => {
          document.readyState = 'complete'
          return listener()
        }
      }
    },
    // Tests toggle __popover to simulate a running/dismissed driver popover.
    __popover: null,
    // Tests toggle __modal to simulate an open shared modal dialog.
    __modal: options.modalOpen ? {} : null,
    querySelector(selector) {
      if (selector === '.modal_dialog[open]') return document.__modal
      if (selector === '.driver-popover') return document.__popover
      if (selector.indexOf('[data-tour-step="') === 0) {
        return (options.nodes || [])[0] || null
      }
      if (options.invalidSelector === selector) {
        throw new Error(`Invalid selector: ${selector}`)
      }
      if (options.cssTargets) return options.cssTargets[selector] || null
      return null
    },
    querySelectorAll(selector) {
      if (selector === '[data-tour-step]') return options.nodes || []
      if (selector === '[data-tour-start]') return []
      if (selector === 'a, button, [role="button"]') {
        return options.interactiveTextElements || options.textElements || []
      }
      if (selector === 'span, div, p') {
        return options.nonInteractiveTextElements || []
      }
      throw new Error(`Unexpected selector: ${selector}`)
    },
    documentElement: {
      getAttribute() {
        return null
      },
    },
  }
  window.document = document
  const context = {
    window,
    document,
    console: {
      warn(...args) {
        warnings.push(args.join(' '))
      },
      error() {},
    },
    Date,
    JSON,
    Promise,
    Object,
    Array,
    Error,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type
        this.detail = init && init.detail
      }
    },
  }
  window.MouseEvent = class MouseEvent {
    constructor(type) {
      this.type = type
    }
  }
  vm.createContext(context)
  vm.runInContext(source, context)
  const modal = {
    open() {
      document.__modal = {}
      listeners['modal-open'].forEach((listener) => listener({}))
    },
    close() {
      document.__modal = null
    },
    clickSetupButton() {
      const target = {
        closest: (selector) =>
          selector === '.modal_dialog [data-setup-action]' ? target : null,
      }
      listeners.click.forEach((listener) => listener({ target }))
    },
  }
  return { api: window.StartersV3OnboardingTour, warnings, events, run, window, modal }
}

// Objects created inside the vm context have foreign prototypes, which
// deepStrictEqual rejects; normalize through JSON before comparing.
function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

function plan(planId) {
  return { active: true, planId, status: 'ACTIVE' }
}

test('parseTours groups, sorts, and reads step content', () => {
  const { api } = loadModule()
  const nodes = [
    fakeElement({
      'data-tour-step': 'starter-dashboard:2',
      'data-tour-title': 'Second',
      'data-tour-text': 'Second body',
    }),
    fakeElement({
      'data-tour-step': 'starter-dashboard:1',
      'data-tour-title': 'First',
      'data-tour-side': 'bottom',
      'data-tour-align': 'start',
    }),
    fakeElement({ 'data-tour-step': 'brand-feed:1', 'data-tour-title': 'Other' }),
  ]

  const tours = api.parseTours(fakeRoot(nodes))
  assert.equal(tours.length, 2)
  assert.equal(tours[0].id, 'starter-dashboard')
  assert.deepEqual(
    plain(tours[0].steps.map((step) => step.title)),
    ['First', 'Second'],
  )
  assert.equal(tours[0].steps[0].side, 'bottom')
  assert.equal(tours[0].steps[0].align, 'start')
  assert.equal(tours[1].id, 'brand-feed')
})

test('parseTours keeps DOM order for equal step orders', () => {
  const { api } = loadModule()
  const nodes = [
    fakeElement({ 'data-tour-step': 't:1', 'data-tour-title': 'a' }),
    fakeElement({ 'data-tour-step': 't:01', 'data-tour-title': 'b' }),
  ]
  const tours = api.parseTours(fakeRoot(nodes))
  assert.deepEqual(
    plain(tours[0].steps.map((step) => step.title)),
    ['a', 'b'],
  )
})

test('parseTours skips duplicate step values with a warning', () => {
  const { api, warnings } = loadModule()
  const nodes = [
    fakeElement({ 'data-tour-step': 't:1', 'data-tour-title': 'first' }),
    fakeElement({ 'data-tour-step': 't:1', 'data-tour-title': 'duplicate' }),
  ]
  const tours = api.parseTours(fakeRoot(nodes))
  assert.deepEqual(
    plain(tours[0].steps.map((step) => step.title)),
    ['first'],
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Ignoring duplicate data-tour-step: t:1/)
})

test('parseTours allows colons in the tour id', () => {
  const { api } = loadModule()
  const nodes = [fakeElement({ 'data-tour-step': 'brand:feed:3' })]
  const tours = api.parseTours(fakeRoot(nodes))
  assert.equal(tours[0].id, 'brand:feed')
  assert.equal(tours[0].steps[0].order, 3)
})

test('parseTours safely accepts object prototype property names as tour ids', () => {
  const { api } = loadModule()
  const nodes = [
    fakeElement({ 'data-tour-step': '__proto__:1' }),
    fakeElement({ 'data-tour-step': 'constructor:1' }),
  ]
  const tours = api.parseTours(fakeRoot(nodes))
  assert.deepEqual(
    plain(tours.map((tour) => tour.id)),
    ['__proto__', 'constructor'],
  )
  assert.equal(tours[0].steps.length, 1)
  assert.equal(tours[1].steps.length, 1)
})

test('parseTours skips malformed steps with a warning', () => {
  const { api, warnings } = loadModule()
  const nodes = [
    fakeElement({ 'data-tour-step': 'no-order' }),
    fakeElement({ 'data-tour-step': ':1' }),
    fakeElement({ 'data-tour-step': 'ok:x' }),
    fakeElement({ 'data-tour-step': 'ok:1' }),
  ]
  const tours = api.parseTours(fakeRoot(nodes))
  assert.equal(tours.length, 1)
  assert.equal(tours[0].steps.length, 1)
  assert.equal(warnings.length, 3)
})

test('parseTours merges roles across steps and honors data-tour-once', () => {
  const { api } = loadModule()
  const nodes = [
    fakeElement({ 'data-tour-step': 't:1', 'data-tour-roles': 'talent' }),
    fakeElement({
      'data-tour-step': 't:2',
      'data-tour-roles': ' talent, brand-paid ',
      'data-tour-once': 'false',
    }),
  ]
  const tours = api.parseTours(fakeRoot(nodes))
  assert.deepEqual(plain(tours[0].roles), ['talent', 'brand-paid'])
  assert.equal(tours[0].once, false)
})

test('buildDriverSteps omits empty popover fields and passes selectors', () => {
  const { api } = loadModule()
  const selector = '[data-tour-step="t:1"]'
  const tour = {
    steps: [
      { selector, order: 1, title: 'Hi', text: '', side: '', align: '' },
      { selector, order: 2, title: '', text: 'Body', side: 'top', align: 'end' },
    ],
  }
  const steps = api.buildDriverSteps(tour)
  assert.deepEqual(plain(steps[0].popover), { title: 'Hi' })
  assert.deepEqual(plain(steps[1].popover), {
    description: 'Body',
    side: 'top',
    align: 'end',
  })
  // A selector string, not a node: hydration on V3 pages can detach nodes
  // captured at parse time, and driver.js re-resolves selectors per step.
  assert.equal(steps[0].element, selector)
})

function textEl(text, descendants = 0) {
  return {
    textContent: text,
    getBoundingClientRect: () => ({ width: 100, height: 20 }),
    getElementsByTagName: () => ({ length: descendants }),
  }
}

test('resolveStepElement returns the step selector when no target is set', () => {
  const { api } = loadModule()
  assert.equal(api.resolveStepElement({ selector: 'S', target: '' }), 'S')
})

test('resolveStepElement returns a matching CSS-selector target', () => {
  const { api } = loadModule({ cssTargets: { '.post-btn': {} } })
  assert.equal(
    api.resolveStepElement({ selector: 'S', target: '.post-btn' }),
    '.post-btn',
  )
})

test('resolveStepElement falls back when a CSS-selector target has no match', () => {
  const { api } = loadModule()
  assert.equal(
    api.resolveStepElement({ selector: 'S', target: '.missing' }),
    'S',
  )
})

test('resolveStepElement falls back when a CSS-selector target is invalid', () => {
  const { api } = loadModule({ invalidSelector: '[' })
  assert.equal(api.resolveStepElement({ selector: 'S', target: '[' }), 'S')
})

test('resolveStepElement text: match prefers an interactive element over a nested leaf', () => {
  const anchor = textEl('Post Opportunity', 1)
  const span = textEl('Post Opportunity', 0)
  const { api } = loadModule({
    interactiveTextElements: [anchor],
    nonInteractiveTextElements: [span],
  })
  const resolved = api.resolveStepElement({
    selector: 'S',
    target: 'text:Post Opportunity',
  })
  assert.equal(resolved, anchor)
})

test('resolveStepElement text: match uses the smallest non-interactive fallback', () => {
  const wrapper = textEl('Post Opportunity', 5)
  const span = textEl('Post Opportunity', 0)
  const { api } = loadModule({
    nonInteractiveTextElements: [wrapper, span],
  })
  const resolved = api.resolveStepElement({
    selector: 'S',
    target: 'text:Post Opportunity',
  })
  assert.equal(resolved, span)
})

test('resolveStepElement falls back to the selector when text has no match', () => {
  const hidden = {
    textContent: 'Post Opportunity',
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    getElementsByTagName: () => ({ length: 0 }),
  }
  const { api } = loadModule({ textElements: [hidden] })
  assert.equal(
    api.resolveStepElement({ selector: 'S', target: 'text:Post Opportunity' }),
    'S',
  )
})

test('resolveStepElement skips text matches with one zero dimension', () => {
  const zeroWidth = {
    textContent: 'Post Opportunity',
    getBoundingClientRect: () => ({ width: 0, height: 20 }),
    getElementsByTagName: () => ({ length: 0 }),
  }
  const zeroHeight = {
    textContent: 'Post Opportunity',
    getBoundingClientRect: () => ({ width: 100, height: 0 }),
    getElementsByTagName: () => ({ length: 0 }),
  }
  const { api } = loadModule({
    interactiveTextElements: [zeroWidth, zeroHeight],
  })
  assert.equal(
    api.resolveStepElement({ selector: 'S', target: 'text:Post Opportunity' }),
    'S',
  )
})

test('parseTours builds an escaped selector per step', () => {
  const { api } = loadModule()
  const nodes = [
    fakeElement({ 'data-tour-step': 'my"tour:1' }),
    fakeElement({ 'data-tour-step': 'line\nbreak:2' }),
    fakeElement({ 'data-tour-step': 'form\fbreak:3' }),
    fakeElement({ 'data-tour-step': 'delete\u007fbreak:4' }),
  ]
  const tours = api.parseTours(fakeRoot(nodes))
  assert.equal(tours[0].steps[0].selector, '[data-tour-step="my\\"tour:1"]')
  assert.equal(
    tours[1].steps[0].selector,
    '[data-tour-step="line\\a break:2"]',
  )
  assert.equal(
    tours[2].steps[0].selector,
    '[data-tour-step="form\\c break:3"]',
  )
  assert.equal(
    tours[3].steps[0].selector,
    '[data-tour-step="delete\\7f break:4"]',
  )
})

test('autoStartTarget respects roles, seen state, and DOM order', () => {
  const { api } = loadModule()
  const step = { order: 1 }
  const talentTour = { id: 'talent-tour', steps: [step], roles: ['talent'], once: true }
  const openTour = { id: 'open-tour', steps: [step], roles: null, once: true }
  const emptyTour = { id: 'empty', steps: [], roles: null, once: true }
  const repeatTour = { id: 'repeat', steps: [step], roles: null, once: false }

  // Role mismatch skips to the next eligible tour.
  assert.equal(
    api.autoStartTarget([talentTour, openTour], 'brand-paid', []),
    openTour,
  )
  // Matching role wins in DOM order.
  assert.equal(api.autoStartTarget([talentTour, openTour], 'talent', []), talentTour)
  // Role-gated tours never auto-start for logged-out visitors.
  assert.equal(api.autoStartTarget([talentTour], null, []), null)
  // Seen tours are skipped when once=true...
  assert.equal(api.autoStartTarget([openTour], null, ['open-tour']), null)
  // ...but not when once=false.
  assert.equal(api.autoStartTarget([repeatTour], null, ['repeat']), repeatTour)
  // Tours without steps never start.
  assert.equal(api.autoStartTarget([emptyTour], null, []), null)
})

test('plan status controls paid Brand onboarding role regardless of the active flag', () => {
  const { api } = loadModule()
  for (const status of ['ACTIVE', 'TRIALING', 'CANCELED', 'REQUIRES_PAYMENT', 'PAST_DUE', 'PENDING', undefined]) {
    for (const active of [true, false, undefined]) {
      assert.equal(
        api.memberRole({ planConnections: [{ planId: 'pln_new-paid-plan-463h04ph', status, active }] }),
        status === 'ACTIVE' || status === 'TRIALING' ? 'brand-paid' : null,
        `${status}, active=${active}`,
      )
    }
  }
})

test('memberRole maps stable plan IDs and prefers the highest mapped role', () => {
  const { api } = loadModule()
  assert.equal(
    api.memberRole({ planConnections: [plan('pln_dorxata-test-free-plan-dvcg0k8o')] }),
    'talent',
  )
  assert.equal(
    api.memberRole({ planConnections: [plan('pln_free-plan-f6kn0dxz')] }),
    'brand-free',
  )
  assert.equal(
    api.memberRole({
      planConnections: [
        plan('pln_dorxata-test-free-plan-dvcg0k8o'),
        plan('pln_new-paid-plan-463h04ph'),
      ],
    }),
    'brand-paid',
  )
  // Inactive and unmapped plans do not grant a role.
  assert.equal(
    api.memberRole({
      planConnections: [
        { active: false, status: 'CANCELED', planId: 'pln_new-paid-plan-463h04ph' },
        plan('pln_dorxata-test-paid-plan-8kcm0edn'),
      ],
    }),
    null,
  )
  assert.equal(api.memberRole(null), null)
})

test('member seen state supports direct JSON and wrapped response shapes', async () => {
  for (const response of [
    { tours: { welcome: 'date' } },
    { data: { tours: { welcome: 'date' } } },
  ]) {
    let started = false
    const { run } = loadModule({
      memberstack: {
        getCurrentMember: async () => ({
          data: { id: 'member-1', planConnections: [] },
        }),
        getMemberJSON: async () => response,
      },
      driver: {
        js: {
          driver: () => ({
            drive() {
              started = true
            },
          }),
        },
      },
      nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
    })
    await run()
    assert.equal(started, false)
  }
})

test('memberMarkSeen merges shared JSON and safely persists special tour ids', async () => {
  let update
  const memberstack = {
    getCurrentMember: async () => ({
      data: { id: 'member-1', planConnections: [] },
    }),
    getMemberJSON: async () => ({
      starterQuiz: { result: 'talent' },
      tours: { existing: 'date' },
    }),
    updateMemberJSON: async (value) => {
      update = value
    },
  }
  const { run } = loadModule({
    memberstack,
    driver: {
      js: {
        driver: () => ({ drive() {} }),
      },
    },
    nodes: [fakeElement({ 'data-tour-step': '__proto__:1' })],
  })

  await run()

  assert.deepEqual(plain(update.json.starterQuiz), { result: 'talent' })
  assert.equal(update.json.tours.existing, 'date')
  assert.equal(Object.keys(update.json.tours).includes('__proto__'), true)
})

test('a member with null JSON saves only the new tour history without a data key', async () => {
  let update
  const { run } = loadModule({
    memberstack: {
      getCurrentMember: async () => ({ data: { id: 'member-1', planConnections: [] } }),
      getMemberJSON: async () => ({ data: null }),
      updateMemberJSON: async (value) => { update = value },
    },
    driver: { js: { driver: () => ({ drive() {} }) } },
    nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
  })
  await run()
  const shownAt = update.json.tours.welcome
  assert.equal(typeof shownAt, 'string')
  assert.equal(new Date(shownAt).toISOString(), shownAt)
  assert.deepEqual(plain(update.json), { tours: { welcome: shownAt } })
  assert.equal(Object.hasOwn(update.json, 'data'), false)
})

test('tour persistence waits for the shared member JSON writer and cannot resurrect a consumed call branch', async () => {
  let json = {
    keep: 'private',
    starter_call_settings_intent_v3: {
      version: 1,
      member_id: 'member-1',
      free: { enabled: false, description: '' },
      paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
    },
  }
  let reads = 0
  let writes = 0
  let releasePriorWriter
  const priorWriterGate = new Promise((resolve) => { releasePriorWriter = resolve })
  const memberstack = {
    getCurrentMember: async () => ({
      data: { id: 'member-1', planConnections: [] },
    }),
    getMemberJSON: async () => {
      reads += 1
      return JSON.parse(JSON.stringify(json))
    },
    updateMemberJSON: async (value) => {
      writes += 1
      json = value.json
    },
  }
  const { run, window } = loadModule({
    memberstack,
    setTimeout(callback) {
      Promise.resolve().then(callback)
      return 1
    },
    clearTimeout() {},
    driver: {
      js: {
        driver: () => ({ drive() {} }),
      },
    },
    nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
  })
  window.__tsMemberJsonWrite = priorWriterGate.then(() => {
    const next = JSON.parse(JSON.stringify(json))
    delete next.starter_call_settings_intent_v3.free
    json = next
  })

  const runPromise = run()
  for (let index = 0; index < 10; index += 1) await new Promise(setImmediate)
  assert.equal(reads, 1, 'the seen-state read may run, but the tour write must remain queued')
  assert.equal(writes, 0)

  releasePriorWriter()
  await runPromise

  assert.equal(json.starter_call_settings_intent_v3.free, undefined)
  assert.deepEqual(plain(json.starter_call_settings_intent_v3.paid), {
    enabled: true,
    title: 'Strategy call',
    price_dollars: 250,
  })
  assert.equal(typeof json.tours.welcome, 'string')
  assert.equal(json.keep, 'private')
})

test('boot marks a show-once tour only after driver starts successfully', async () => {
  const calls = []
  const memberstack = {
    getCurrentMember: async () => ({
      data: { id: 'member-1', planConnections: [] },
    }),
    getMemberJSON: async () => ({}),
    updateMemberJSON: async () => {
      calls.push('marked')
    },
  }
  const driver = {
    js: {
      driver() {
        return {
          drive() {
            calls.push('started')
          },
        }
      },
    },
  }
  const { run } = loadModule({
    memberstack,
    driver,
    nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
  })

  await run()

  assert.deepEqual(calls, ['started', 'marked'])
})

test('boot does not mark seen when driver startup fails', async () => {
  let marked = false
  const memberstack = {
    getCurrentMember: async () => ({
      data: { id: 'member-1', planConnections: [] },
    }),
    getMemberJSON: async () => ({}),
    updateMemberJSON: async () => {
      marked = true
    },
  }
  const driver = {
    js: {
      driver() {
        return {
          drive() {
            throw new Error('driver failed')
          },
        }
      },
    },
  }
  const { run } = loadModule({
    memberstack,
    driver,
    nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
  })

  await run()
  assert.equal(marked, false)
})

test('startTour prevents overlapping starts and unlocks after dismissal', async () => {
  const starts = []
  const { api, window } = loadModule({
    driver: {
      js: {
        driver() {
          return {
            drive() {
              starts.push('started')
              // Simulate driver rendering its popover, as in a real drive().
              window.document.__popover = {}
            },
          }
        },
      },
    },
  })
  const tour = {
    id: 'welcome',
    steps: [{ selector: '[data-tour-step="welcome:1"]' }],
  }

  const [first, overlapping] = await Promise.all([
    api.startTour(tour),
    api.startTour(tour),
  ])
  assert.ok(first)
  assert.equal(overlapping, null)
  assert.deepEqual(starts, ['started'])

  // Wait for the release poller to observe the rendered popover; the tour
  // is running, so a new start stays blocked by the DOM check.
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(await api.startTour(tour), null)
  assert.deepEqual(starts, ['started'])

  // Dismissal (X button, Done, Esc) removes the popover from the DOM —
  // driver 1.8 fires no reliable callback for this — and replay works again.
  window.document.__popover = null
  assert.ok(await api.startTour(tour))
  assert.deepEqual(starts, ['started', 'started'])
})

test('rejected overlapping start preserves active disclosure cleanup', async () => {
  const intervals = []
  const avatar = discEl({ w: 37, h: 37 })
  const edit = discEl({ w: 0, h: 0 })
  const { api, window } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': edit },
    driver: {
      js: {
        driver() {
          return {
            drive() {
              window.document.__popover = {}
            },
            refresh() {},
          }
        },
      },
    },
    setInterval(callback, delay) {
      const interval = { callback, delay, cleared: false }
      intervals.push(interval)
      return interval
    },
    clearInterval(interval) {
      interval.cleared = true
    },
  })
  const tour = {
    id: 'welcome',
    steps: [
      { selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' },
    ],
  }

  await api.startTour(tour)
  api.buildDriverSteps(tour)[0].onHighlightStarted()
  edit._w = 155
  edit._h = 36
  const endWatcher = intervals.find((interval) => interval.delay === 200)
  endWatcher.callback()

  assert.equal(await api.startTour(tour), null)
  assert.equal(endWatcher.cleared, false)
  assert.deepEqual(avatar.dispatched, ['mousedown', 'mouseup', 'click'])

  window.document.__popover = null
  endWatcher.callback()
  assert.deepEqual(avatar.dispatched, [
    'mousedown',
    'mouseup',
    'click',
    'mousedown',
    'mouseup',
    'click',
  ])
})

test('loadDriver waits for both script and stylesheet', async () => {
  const appended = []
  const { api } = loadModule({
    onAssetAppend(element) {
      appended.push(element)
    },
  })

  let resolved = false
  const loading = api.loadDriver().then(() => {
    resolved = true
  })
  const link = appended.find((element) => element.tagName === 'LINK')
  const script = appended.find((element) => element.tagName === 'SCRIPT')

  script.onload()
  await Promise.resolve()
  assert.equal(resolved, false)

  link.onload()
  await assert.rejects(loading, /factory missing/)
})

test('loadDriver rejects CSS failure and retries after a failed attempt', async () => {
  const appended = []
  const { api, window } = loadModule({
    onAssetAppend(element) {
      appended.push(element)
    },
  })

  const first = api.loadDriver()
  const firstLink = appended.find((element) => element.tagName === 'LINK')
  firstLink.onerror()
  await assert.rejects(first, /stylesheet failed/)

  const second = api.loadDriver()
  const secondAssets = appended.slice(2)
  const secondLink = secondAssets.find((element) => element.tagName === 'LINK')
  const secondScript = secondAssets.find((element) => element.tagName === 'SCRIPT')
  assert.ok(secondLink)
  assert.ok(secondScript)
  window.driver = { js: { driver() {} } }
  secondLink.onload()
  secondScript.onload()
  assert.equal(await second, window.driver.js.driver)
})

test('replayRequestFromQuery parses start, reset, and empty values', () => {
  const { api } = loadModule()
  assert.deepEqual(plain(api.replayRequestFromQuery('?tour=starter-dashboard')), {
    startTourId: 'starter-dashboard',
    reset: false,
  })
  assert.deepEqual(plain(api.replayRequestFromQuery('?tour=reset')), {
    startTourId: null,
    reset: true,
  })
  assert.deepEqual(plain(api.replayRequestFromQuery('?other=1')), {
    startTourId: null,
    reset: false,
  })
  assert.deepEqual(plain(api.replayRequestFromQuery('')), {
    startTourId: null,
    reset: false,
  })
})

test('?tour=<id> starts the tour without marking it seen, even when already seen', async () => {
  const calls = []
  const memberstack = {
    getCurrentMember: async () => ({
      data: { id: 'member-1', planConnections: [] },
    }),
    getMemberJSON: async () => ({ tours: { welcome: 'date' } }),
    updateMemberJSON: async () => {
      calls.push('marked')
    },
  }
  const driver = {
    js: {
      driver() {
        return {
          drive() {
            calls.push('started')
          },
        }
      },
    },
  }
  const { run } = loadModule({
    memberstack,
    driver,
    search: '?tour=welcome',
    nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
  })
  await run()
  assert.deepEqual(calls, ['started'])
})

test('?tour=reset clears seen state so auto-start runs again', async () => {
  const calls = []
  let json = { starterQuiz: { result: 'x' }, tours: { welcome: 'date' } }
  const memberstack = {
    getCurrentMember: async () => ({
      data: { id: 'member-1', planConnections: [] },
    }),
    getMemberJSON: async () => JSON.parse(JSON.stringify(json)),
    updateMemberJSON: async (value) => {
      json = value.json
      calls.push('update')
    },
  }
  const driver = {
    js: {
      driver() {
        return {
          drive() {
            calls.push('started')
          },
        }
      },
    },
  }
  const { run } = loadModule({
    memberstack,
    driver,
    search: '?tour=reset',
    localStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {
        calls.push('guest-cleared')
      },
    },
    nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
  })
  await run()
  // reset write, guest clear, tour start, then the normal mark-seen write
  assert.deepEqual(calls, ['update', 'guest-cleared', 'started', 'update'])
  assert.deepEqual(plain(json.starterQuiz), { result: 'x' })
  assert.equal(Object.keys(json.tours).length, 1)
})

test('unknown ?tour id warns and does not start anything', async () => {
  let started = false
  const { run, warnings } = loadModule({
    memberstack: {
      getCurrentMember: async () => ({
        data: { id: 'member-1', planConnections: [] },
      }),
      getMemberJSON: async () => ({}),
      updateMemberJSON: async () => {},
    },
    driver: {
      js: {
        driver: () => ({
          drive() {
            started = true
          },
        }),
      },
    },
    search: '?tour=nope',
    nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
  })
  await run()
  assert.equal(started, false)
  assert.equal(
    warnings.some((w) => w.includes('No steps found for requested tour')),
    true,
  )
})

test('startTour injects the typography theme style exactly once', async () => {
  const appended = []
  const { api, window } = loadModule({
    driver: {
      js: {
        driver: () => ({
          drive() {},
        }),
      },
    },
    onAssetAppend(element) {
      appended.push(element)
    },
  })
  const tour = {
    id: 'welcome',
    steps: [{ selector: '[data-tour-step="welcome:1"]' }],
  }
  await api.startTour(tour)
  window.document.__popover = null
  await api.startTour(tour)
  const styles = appended.filter((element) => element.tagName === 'STYLE')
  assert.equal(styles.length, 1)
  assert.match(
    styles[0].textContent,
    /\.driver-popover \.driver-popover-title\{/,
  )
  assert.match(styles[0].textContent, /serif/)
  assert.match(
    styles[0].textContent,
    /\.driver-popover \.driver-popover-description\{/,
  )
})

function discEl({ top = 0, left = 0, w = 100, h = 20, dispatched = [] } = {}) {
  return {
    _top: top,
    _left: left,
    _w: w,
    _h: h,
    dispatched,
    getBoundingClientRect() {
      return {
        top: this._top,
        left: this._left,
        width: this._w,
        height: this._h,
      }
    },
    getElementsByTagName() {
      return { length: 0 }
    },
    dispatchEvent(e) {
      this.dispatched.push(e.type)
      return true
    },
  }
}

test('parseTours reads data-tour-open onto the step', () => {
  const { api } = loadModule()
  const nodes = [
    fakeElement({ 'data-tour-step': 't:1', 'data-tour-open': '.avatar' }),
  ]
  const tours = api.parseTours(fakeRoot(nodes))
  assert.equal(tours[0].steps[0].open, '.avatar')
})

test('buildDriverSteps drops a disclosure step whose control is not visible', () => {
  const { api } = loadModule({
    cssTargets: { '.avatar': discEl({ w: 0, h: 0 }) }, // collapsed (mobile)
  })
  const tour = {
    steps: [{ selector: 'S1', target: '', open: '.avatar', title: 'Edit' }],
  }
  assert.equal(api.buildDriverSteps(tour).length, 0)
})

test('buildDriverSteps keeps a disclosure step when its control is visible and wires hooks', () => {
  const { api } = loadModule({
    cssTargets: { '.avatar': discEl({ w: 37, h: 37 }) },
  })
  const tour = {
    steps: [{ selector: 'S1', target: '', open: '.avatar', title: 'Edit' }],
  }
  const steps = api.buildDriverSteps(tour)
  assert.equal(steps.length, 1)
  assert.equal(typeof steps[0].onHighlightStarted, 'function')
})

test('entering a later step restores (closes) a disclosure a prior step opened', () => {
  const avatar = discEl({ w: 37, h: 37 })
  const editHidden = discEl({ w: 0, h: 0 })
  const { api } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': editHidden },
  })
  const tour = {
    steps: [
      { selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' },
      { selector: 'S2', target: '', open: '', title: 'Next' },
    ],
  }
  const steps = api.buildDriverSteps(tour)
  steps[0].onHighlightStarted() // opens the avatar menu
  assert.deepEqual(avatar.dispatched, ['mousedown', 'mouseup', 'click'])
  editHidden._w = 155
  editHidden._h = 36
  steps[1].onHighlightStarted() // moving on closes it again
  assert.deepEqual(avatar.dispatched, [
    'mousedown',
    'mouseup',
    'click',
    'mousedown',
    'mouseup',
    'click',
  ])
})

test('onHighlightStarted opens the disclosure when the target is hidden', () => {
  const avatar = discEl({ w: 37, h: 37 })
  const editHidden = discEl({ w: 0, h: 0 }) // menu closed -> target hidden
  const { api } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': editHidden },
  })
  const tour = {
    steps: [{ selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' }],
  }
  const step = api.buildDriverSteps(tour)[0]
  step.onHighlightStarted()
  // full mouse sequence dispatched on the avatar toggle
  assert.deepEqual(avatar.dispatched, ['mousedown', 'mouseup', 'click'])
})

test('disclosure refresh waits for a stable visible target rect', async () => {
  const intervals = []
  const avatar = discEl({ w: 37, h: 37 })
  const edit = discEl({ w: 0, h: 0 })
  let driverOptions
  let refreshes = 0
  const { api } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': edit },
    driver: {
      js: {
        driver(options) {
          driverOptions = options
          return {
            drive() {},
            refresh() {
              refreshes += 1
            },
          }
        },
      },
    },
    setInterval(callback, delay) {
      const interval = { callback, delay, cleared: false }
      intervals.push(interval)
      return interval
    },
    clearInterval(interval) {
      interval.cleared = true
    },
  })
  const tour = {
    id: 'welcome',
    steps: [
      { selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' },
    ],
  }

  await api.startTour(tour)
  driverOptions.steps[0].onHighlightStarted()
  const refreshPoll = intervals.find((interval) => interval.delay === 50)
  edit._w = 155
  edit._h = 36
  edit._top = 10
  edit._left = 20
  refreshPoll.callback()
  assert.equal(refreshes, 0)

  edit._top = 15
  refreshPoll.callback()
  assert.equal(refreshes, 0)

  refreshPoll.callback()
  assert.equal(refreshes, 1)
  assert.equal(refreshPoll.cleared, true)
})

test('superseded disclosure refresh poll cannot refresh its prior instance', async () => {
  const intervals = []
  const driverOptions = []
  const refreshes = []
  const avatar = discEl({ w: 37, h: 37 })
  const edit = discEl({ w: 0, h: 0 })
  const { api, window } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': edit },
    driver: {
      js: {
        driver(options) {
          const index = driverOptions.length
          driverOptions.push(options)
          refreshes.push(0)
          return {
            drive() {},
            refresh() {
              refreshes[index] += 1
            },
          }
        },
      },
    },
    setInterval(callback, delay) {
      const interval = { callback, delay, cleared: false }
      intervals.push(interval)
      return interval
    },
    clearInterval(interval) {
      interval.cleared = true
    },
  })
  const tour = {
    id: 'welcome',
    steps: [
      { selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' },
    ],
  }

  await api.startTour(tour)
  driverOptions[0].steps[0].onHighlightStarted()
  const stalePoll = intervals.find((interval) => interval.delay === 50)
  window.document.__popover = {}
  intervals.find((interval) => interval.delay === 100).callback()
  window.document.__popover = null
  await api.startTour(tour)

  edit._w = 155
  edit._h = 36
  stalePoll.callback()

  assert.equal(stalePoll.cleared, true)
  assert.deepEqual(refreshes, [0, 0])
})

test('leaving a disclosure step cancels its refresh poll', async () => {
  const intervals = []
  const avatar = discEl({ w: 37, h: 37 })
  const edit = discEl({ w: 0, h: 0 })
  let driverOptions
  const { api } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': edit },
    driver: {
      js: {
        driver(options) {
          driverOptions = options
          return { drive() {}, refresh() {} }
        },
      },
    },
    setInterval(callback, delay) {
      const interval = { callback, delay, cleared: false }
      intervals.push(interval)
      return interval
    },
    clearInterval(interval) {
      interval.cleared = true
    },
  })
  const tour = {
    id: 'welcome',
    steps: [
      { selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' },
      { selector: 'S2', target: '', open: '', title: 'Next' },
    ],
  }

  await api.startTour(tour)
  driverOptions.steps[0].onHighlightStarted()
  const refreshPoll = intervals.find((interval) => interval.delay === 50)
  driverOptions.steps[1].onHighlightStarted()

  assert.equal(refreshPoll.cleared, true)
})

test('onHighlightStarted checks a text target before its visible fallback', () => {
  const editHidden = {
    ...discEl({ w: 0, h: 0 }),
    textContent: 'Edit profile',
  }
  const fallbackVisible = discEl({ w: 100, h: 20 })
  const avatar = discEl({ w: 37, h: 37 })
  avatar.dispatchEvent = function (event) {
    this.dispatched.push(event.type)
    if (event.type === 'click') {
      editHidden._w = 100
      editHidden._h = 20
    }
    return true
  }
  const { api } = loadModule({
    cssTargets: { '.avatar': avatar, S1: fallbackVisible },
    textElements: [editHidden],
  })
  const tour = {
    steps: [
      {
        selector: 'S1',
        target: 'text:Edit profile',
        open: '.avatar',
        title: 'Edit',
      },
    ],
  }
  const step = api.buildDriverSteps(tour)[0]
  assert.equal(step.element, 'S1')
  step.onHighlightStarted()
  assert.deepEqual(avatar.dispatched, ['mousedown', 'mouseup', 'click'])
  assert.equal(step.element, editHidden)
})

test('disclosure step falls back when its CSS-selector target is invalid', () => {
  const avatar = discEl({ w: 37, h: 37 })
  const { api } = loadModule({
    cssTargets: { '.avatar': avatar },
    invalidSelector: '[',
  })
  const tour = {
    steps: [{ selector: 'S1', target: '[', open: '.avatar', title: 'Edit' }],
  }

  assert.equal(api.buildDriverSteps(tour)[0].element, 'S1')
})

test('invalid disclosure target does not open or leave a disclosure open', () => {
  const avatar = discEl({ w: 37, h: 37 })
  const carrier = discEl({ w: 100, h: 20 })
  const { api } = loadModule({
    nodes: [carrier],
    cssTargets: { '.avatar': avatar },
    invalidSelector: '[',
  })
  const steps = api.buildDriverSteps({
    steps: [
      {
        selector: '[data-tour-step="t:1"]',
        target: '[',
        open: '.avatar',
        title: 'Edit',
      },
      {
        selector: '[data-tour-step="t:2"]',
        target: '',
        open: '',
        title: 'Next',
      },
    ],
  })

  steps[0].onHighlightStarted()
  steps[1].onHighlightStarted()
  assert.deepEqual(avatar.dispatched, [])
})

test('unmatched disclosure target falls back and does not open', () => {
  const avatar = discEl({ w: 37, h: 37 })
  const carrier = discEl({ w: 100, h: 20 })
  const { api } = loadModule({
    nodes: [carrier],
    cssTargets: { '.avatar': avatar },
  })
  const step = api.buildDriverSteps({
    steps: [
      {
        selector: '[data-tour-step="t:1"]',
        target: '.missing',
        open: '.avatar',
        title: 'Edit',
      },
    ],
  })[0]

  assert.equal(step.element, '[data-tour-step="t:1"]')
  step.onHighlightStarted()
  assert.deepEqual(avatar.dispatched, [])
})

test('restoring a disclosure does not reopen it when its target is hidden', () => {
  const avatar = discEl({ w: 37, h: 37 })
  const edit = discEl({ w: 0, h: 0 })
  const { api } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': edit },
  })
  const steps = api.buildDriverSteps({
    steps: [
      { selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' },
      { selector: 'S2', target: '', open: '', title: 'Next' },
    ],
  })

  steps[0].onHighlightStarted()
  steps[1].onHighlightStarted()
  assert.deepEqual(avatar.dispatched, ['mousedown', 'mouseup', 'click'])
})

test('onHighlightStarted does not re-open when the target is already visible', () => {
  const avatar = discEl({ w: 37, h: 37 })
  const editVisible = discEl({ w: 155, h: 36 })
  const { api } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': editVisible },
  })
  const tour = {
    steps: [{ selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' }],
  }
  const step = api.buildDriverSteps(tour)[0]
  step.onHighlightStarted()
  assert.deepEqual(avatar.dispatched, [])
})

test('startTour returns null when responsive filtering removes every step', async () => {
  let factoryCalls = 0
  const driver = {
    js: {
      driver() {
        factoryCalls += 1
        return { drive() {} }
      },
    },
  }
  const { api } = loadModule({
    driver,
    cssTargets: { '.avatar': discEl({ w: 0, h: 0 }) },
  })
  const tour = {
    id: 'mobile-hidden',
    steps: [{ selector: 'S1', target: '', open: '.avatar' }],
  }
  assert.equal(await api.startTour(tour), null)
  assert.equal(factoryCalls, 0)
  assert.equal(await api.startTour(tour), null)
})

test('a stale end watcher does not close a newer tour disclosure', async () => {
  const intervals = []
  const avatar = discEl({ w: 37, h: 37 })
  const edit = discEl({ w: 0, h: 0 })
  const { api, window } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': edit },
    driver: {
      js: {
        driver() {
          return { drive() {}, refresh() {} }
        },
      },
    },
    setInterval(callback, delay) {
      const interval = { callback, delay, cleared: false }
      intervals.push(interval)
      return interval
    },
    clearInterval(interval) {
      interval.cleared = true
    },
  })
  const tour = {
    id: 'welcome',
    steps: [
      { selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' },
    ],
  }

  await api.startTour(tour)
  const staleWatcher = intervals.find((interval) => interval.delay === 200)
  window.document.__popover = {}
  intervals.find((interval) => interval.delay === 100).callback()
  window.document.__popover = null

  await api.startTour(tour)
  api.buildDriverSteps(tour)[0].onHighlightStarted()
  edit._w = 155
  edit._h = 36
  staleWatcher.callback()

  assert.equal(staleWatcher.cleared, true)
  assert.deepEqual(avatar.dispatched, ['mousedown', 'mouseup', 'click'])
})

test('starting a new tour restores a prior opened disclosure', async () => {
  const intervals = []
  const avatar = discEl({ w: 37, h: 37 })
  const edit = discEl({ w: 0, h: 0 })
  const { api, window } = loadModule({
    cssTargets: { '.avatar': avatar, '.edit': edit },
    driver: {
      js: {
        driver() {
          return { drive() {}, refresh() {} }
        },
      },
    },
    setInterval(callback, delay) {
      const interval = { callback, delay, cleared: false }
      intervals.push(interval)
      return interval
    },
    clearInterval(interval) {
      interval.cleared = true
    },
  })
  const tour = {
    id: 'welcome',
    steps: [
      { selector: 'S1', target: '.edit', open: '.avatar', title: 'Edit' },
    ],
  }

  await api.startTour(tour)
  api.buildDriverSteps(tour)[0].onHighlightStarted()
  edit._w = 155
  edit._h = 36
  window.document.__popover = {}
  intervals.find((interval) => interval.delay === 100).callback()
  window.document.__popover = null

  await api.startTour(tour)

  assert.deepEqual(avatar.dispatched, [
    'mousedown',
    'mouseup',
    'click',
    'mousedown',
    'mouseup',
    'click',
  ])
})

test('boot does not mark seen when disclosure filtering removes every step', async () => {
  const calls = []
  const { api, run } = loadModule({
    memberstack: {
      getCurrentMember: async () => ({ data: null }),
    },
    driver: {
      js: {
        driver() {
          calls.push('created')
          return {
            drive() {
              calls.push('started')
            },
          }
        },
      },
    },
    localStorage: {
      getItem() {
        return null
      },
      setItem() {
        calls.push('marked')
      },
    },
    nodes: [
      fakeElement({
        'data-tour-step': 'welcome:1',
        'data-tour-open': '.avatar',
      }),
    ],
    cssTargets: { '.avatar': discEl({ w: 0, h: 0 }) },
  })
  await run()
  assert.deepEqual(calls, [])
  assert.equal(
    await api.startTour({
      id: 'welcome',
      steps: [{ selector: 'S1', target: '', open: '.avatar' }],
    }),
    null,
  )
  assert.deepEqual(calls, [])
})

// A signed-in member on a page with one show-once tour. seen() is the stored
// member JSON; log records tour and popover transitions.
function modalHarness(options = {}) {
  let json = { points: 7 }
  const log = []
  let step = 0
  const harness = loadModule({
    ...options,
    memberstack: {
      getCurrentMember: async () => ({
        data: { id: 'member-1', planConnections: [] },
      }),
      getMemberJSON: async () => ({ data: JSON.parse(JSON.stringify(json)) }),
      updateMemberJSON: async (update) => {
        json = plain(update.json)
      },
    },
    driver: {
      js: {
        driver() {
          return {
            drive() {
              assert.equal(harness.window.document.__modal, null)
              log.push('start')
              step = 0
              harness.window.document.__popover = {}
            },
            destroy() {
              log.push('destroy')
              harness.window.document.__popover = null
            },
            isActive: () => Boolean(harness.window.document.__popover),
            isFirstStep: () => step === 0,
          }
        },
      },
    },
    nodes: [fakeElement({ 'data-tour-step': 'welcome:1' })],
  })
  return {
    ...harness,
    log,
    json: () => json,
    seen: () => Boolean(json.tours && json.tours.welcome),
    nextStep: () => (step += 1),
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('auto-start waits until an open modal closes', async () => {
  const h = modalHarness({ modalOpen: true })
  const booted = h.run()
  await wait(1400)
  assert.deepEqual(h.log, [])
  assert.equal(h.seen(), false)

  h.modal.close()
  await booted
  assert.deepEqual(h.log, ['start'])
  assert.equal(h.seen(), true)
})

test('the tour stays away for this visit after a setup button is used', async () => {
  const h = modalHarness({ modalOpen: true })
  const booted = h.run()
  await wait(1200)
  h.modal.clickSetupButton()
  h.modal.close()
  await booted
  assert.deepEqual(h.log, [])
  assert.equal(h.seen(), false)
})

test('a modal closes a tour on its first step and the tour restarts after it', async () => {
  const h = modalHarness()
  await h.run()
  assert.deepEqual(h.log, ['start'])
  assert.equal(h.seen(), true)

  h.modal.open()
  assert.deepEqual(h.log, ['start', 'destroy'])
  await wait(50)
  assert.equal(h.seen(), false)
  assert.equal(h.json().points, 7)

  h.modal.close()
  await wait(400)
  assert.deepEqual(h.log, ['start', 'destroy', 'start'])
  assert.equal(h.seen(), true)
})

test('a modal closes a tour past its first step without restarting it', async () => {
  const h = modalHarness()
  await h.run()
  h.nextStep()
  h.modal.open()
  h.modal.close()
  await wait(400)
  assert.deepEqual(h.log, ['start', 'destroy'])
  assert.equal(h.seen(), true)
})

test('a modal after a finished tour does not restart it', async () => {
  const h = modalHarness()
  await h.run()
  h.window.document.__popover = null
  h.modal.open()
  h.modal.close()
  await wait(400)
  assert.deepEqual(h.log, ['start'])
  assert.equal(h.seen(), true)
})

test('startTour does not start while a modal is open', async () => {
  const h = modalHarness({ modalOpen: true })
  const tour = h.api.parseTours(h.window.document)[0]
  assert.equal(await h.api.startTour(tour), null)
  assert.deepEqual(h.log, [])
  h.modal.close()
  assert.ok(await h.api.startTour(tour))
})

test('a modal that opens while driver.js loads holds the tour back', async () => {
  const h = modalHarness({
    onAssetAppend(element) {
      if (element.tagName === 'STYLE') return
      setTimeout(() => {
        if (element.tagName === 'SCRIPT') {
          h.modal.open()
          h.window.driver = driver
        }
        element.onload()
      }, 10)
    },
  })
  const driver = h.window.driver
  h.window.driver = undefined
  const booted = h.run()
  await wait(1300)
  assert.deepEqual(h.log, [])
  h.modal.close()
  await booted
  assert.deepEqual(h.log, ['start'])
})

test('a guest tour interrupted on its first step is stored as not seen', async () => {
  let stored = null
  const h = modalHarness({
    localStorage: {
      getItem: () => stored,
      setItem: (key, value) => {
        stored = value
      },
    },
  })
  h.window.$memberstackDom.getCurrentMember = async () => ({ data: null })
  await h.run()
  assert.equal(stored, '["welcome"]')
  h.modal.open()
  await wait(20)
  assert.equal(stored, '[]')
  h.modal.close()
  await wait(400)
  assert.equal(stored, '["welcome"]')
})
