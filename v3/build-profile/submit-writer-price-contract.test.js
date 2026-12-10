const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(require.resolve('./submit-writer.js'), 'utf8')

class Element {
  constructor(value = '') {
    this.value = value
    this.style = {}
    this.attrs = new Map()
    this.listeners = new Map()
    this.textContent = ''
    this.validationMessage = ''
    this.focusCount = 0
    this.reportValidityCount = 0
    this.children = []
  }
  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  querySelector() { return this.children.length ? this.children[0] : null }
  getAttribute(name) { return this.attrs.get(name) ?? null }
  setCustomValidity(message) { this.validationMessage = String(message || '') }
  focus() { this.focusCount += 1 }
  reportValidity() { this.reportValidityCount += 1; return this.validationMessage === '' }
  addEventListener(name, callback) { this.listeners.set(name, callback) }
  closest() { return new Element() }
  async click() { return this.listeners.get('click')?.({ preventDefault() {} }) }
}

function load(overrides = {}, pathname = '/build-profile/full', {
  respond = null,
  errorPanelHoldsMarkup = false,
  memberJSON: initialMemberJSON = null,
  calendarApi = null,
  timers = { setTimeout, clearTimeout },
} = {}) {
  const values = {
    email: 'starter@example.test',
    'first-name': 'Test',
    'last-name': 'Starter',
    phone: '+15555550100',
    rate: '100',
    'offer-monthly-retainers': 'no',
    'rate-retainer': '',
    'paid-consulting-calls': 'no',
    'paid-call-rate': '',
    service: '',
    'service-2': '',
    'service-3': '',
    ...overrides,
  }
  const form = new Element()
  form.values = values
  const submit = new Element()
  const step = new Element()
  submit.closest = () => step
  const success = new Element()
  const successCTA = new Element()
  successCTA.href = '/starter-onboarding'
  const error = new Element()
  // Mirrors the authored Webflow error state: a `.w-form-fail` wrapper whose
  // single child div carries the copy the member reads.
  const errorMessage = new Element()
  errorMessage.textContent = 'Something went wrong. Please try again.'
  // The authored panel is not guaranteed to be `.w-form-fail > div(text)`. When its
  // first p/div is a wrapper holding an icon beside the copy, nothing may write
  // through it: assigning textContent would delete the icon for the session.
  const errorPanelIcon = new Element()
  if (errorPanelHoldsMarkup) errorMessage.children.push(errorPanelIcon)
  const inputs = Object.fromEntries([
    ['[name="rate"]', new Element(values.rate)],
    ['[name="rate-retainer"]', new Element(values['rate-retainer'])],
    ['[name="free-call-description"]', new Element(values['free-call-description'])],
    ['[name="paid-call-description"]', new Element(values['paid-call-description'])],
    ['[name="paid-call-rate"]', new Element(values['paid-call-rate'])],
    ['#service', new Element(values.service)],
    ['#service-2', new Element(values['service-2'])],
    ['#service-3', new Element(values['service-3'])],
  ])
  const requests = []
  const memberJsonWrites = []
  let memberJSON = { keep: 'member-json', ...(initialMemberJSON || {}) }
  const loaderStates = []
  const MEMBER = {
    id: 'mem_test',
    auth: { email: values.email },
    customFields: {
      'free-user': values['first-name'],
      'last-name': values['last-name'],
      phone: values.phone,
      'freelancer-dashboard-url': '/starter-dashboard',
      'freelancer-profile-url': '/starter/test-starter',
    },
  }
  const qs = (selector, scope) => {
    if (!scope) {
      if (selector === '[build-profile-form]') return form
      if (selector === '[build-profile-success]') return success
      if (selector === '[build-profile-error]') return error
      if (selector === 'input[name="phone"]') return new Element(values.phone)
      return null
    }
    if (scope === form && selector === '[form-submit]') return submit
    if (scope === form && inputs[selector]) return inputs[selector]
    if (scope === success && selector === '[dashboard-button-wrap] .button') return successCTA
    if (scope === error && selector === 'p, div') return errorMessage
    return null
  }
  class FormData {
    constructor(owner) { this.values = Object.entries(owner.values) }
    [Symbol.iterator]() { return this.values[Symbol.iterator]() }
  }
  const window = {
    __tsProfileFormControllers: {},
    location: { pathname },
    intlTelInput: { getInstance: () => ({ getNumber: () => values.phone }) },
    $memberstackDom: {
      updateMember: async () => {},
      updateMemberAuth: async () => {},
      getMemberJSON: async () => ({ data: memberJSON }),
      updateMemberJSON: async (value) => {
        memberJSON = value.json
        memberJsonWrites.push(value)
      },
    },
  }
  // v3/onboarding-calendar.js exposes this; today only the -test Build Profile
  // pages load it. The fake records the scheduling calls the Paid activation makes.
  if (calendarApi) {
    window.StartersOnboardingCalendar = {
      createController: () => ({
        get: async (path) => {
          calendarApi.calls.push({ method: 'GET', path, memberJSON: JSON.parse(JSON.stringify(memberJSON)) })
          return calendarApi.get(path)
        },
        post: async (path, body) => {
          calendarApi.calls.push({ method: 'POST', path, body })
          return calendarApi.post(path, body)
        },
      }),
    }
  }
  const domReady = []
  const context = {
    window,
    document: { addEventListener: (name, callback) => { if (name === 'DOMContentLoaded') domReady.push(callback) } },
    MEMBER,
    activeProfile: { type: /\/consult(-test)?$/.test(pathname) ? 'consult' : 'full', type_id: 1 },
    waitForMember: (callback) => callback(MEMBER),
    qs,
    FormData,
    setLoader(state, wrapper) { loaderStates.push({ state, wrapper }) },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    xanoAuthFetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) })
      if (respond) return respond(url, init)
      return { ok: true, status: 200, json: async () => ({ saved: true }) }
    },
    console: { log() {}, warn() {}, error() {} },
    Date,
    Math,
    Number,
    Object,
    String,
  }
  vm.runInNewContext(SOURCE, context, { filename: 'submit-writer.js' })
  domReady.forEach((callback) => callback())
  return {
    form,
    submit,
    step,
    success,
    successCTA,
    error,
    errorMessage,
    errorPanelIcon,
    inputs,
    requests,
    loaderStates,
    memberJsonWrites,
    window,
    memberJSON: () => memberJSON,
  }
}

test('retries one rejected canonical request with the identical payload', async () => {
  let attempt = 0
  const result = load({}, '/build-profile/full-profile', {
    respond: async () => {
      attempt += 1
      if (attempt === 1) throw new TypeError('Failed to fetch')
      return { ok: true, status: 200, json: async () => ({ saved: true }) }
    },
  })

  await result.submit.click()

  assert.equal(result.requests.length, 2)
  assert.deepEqual(result.requests[0].body, result.requests[1].body)
  assert.equal(result.error.style.display, 'none')
  assert.equal(result.success.style.display, 'block')
})

test('shows an ambiguous-save recovery message after two rejected requests', async () => {
  const result = load({}, '/build-profile/full-profile', {
    respond: async () => { throw new TypeError('Failed to fetch') },
  })

  await result.submit.click()

  assert.equal(result.requests.length, 2)
  assert.equal(result.error.style.display, 'block')
  assert.equal(
    result.errorMessage.textContent,
    'We could not confirm your profile was saved. Please wait a moment, then submit again.',
  )
})

// WebKit raises these once the connection drops with the POST already out, which is
// the ambiguous case the recovery copy exists for. Treating them as deterministic
// would tell a member on a flaky phone that the submit simply failed.
test('retries and reports an unconfirmed save for each WebKit transport message', async () => {
  for (const message of ['The network connection was lost.', 'cancelled', 'Load failed']) {
    const result = load({}, '/build-profile/full-profile', {
      respond: () => { throw new TypeError(message) },
    })

    await result.submit.click()

    assert.equal(result.requests.length, 2, message)
    assert.equal(
      result.errorMessage.textContent,
      'We could not confirm your profile was saved. Please wait a moment, then submit again.',
      message,
    )
  }
})

test('preserves the authored onboarding CTA after a successful save', async () => {
  const result = load()

  await result.submit.click()

  assert.equal(result.success.style.display, 'block')
  assert.equal(result.successCTA.href, '/starter-onboarding')
})

test('sets native whole-dollar constraints on profile-owned direct price inputs', () => {
  const result = load()
  assert.deepEqual(
    ['[name="rate"]', '[name="rate-retainer"]'].map((selector) => ({
      type: result.inputs[selector].getAttribute('type'),
      inputmode: result.inputs[selector].getAttribute('inputmode'),
      step: result.inputs[selector].getAttribute('step'),
      min: result.inputs[selector].getAttribute('min'),
      max: result.inputs[selector].getAttribute('max'),
    })),
    [
      { type: 'number', inputmode: 'numeric', step: '1', min: '1', max: null },
      { type: 'number', inputmode: 'numeric', step: '1', min: '1', max: null },
    ],
  )
})

test('rejects malformed and out-of-range authored prices before the canonical request', async () => {
  const cases = [
    { rate: '0' },
    { rate: '1.5' },
    { rate: '1e2' },
    { 'offer-monthly-retainers': 'yes', 'rate-retainer': '0' },
    { service: JSON.stringify({ name: 'Audit', price: '0' }) },
  ]
  for (const values of cases) {
    const result = load(values)
    await result.submit.click()
    assert.equal(result.requests.length, 0, JSON.stringify(values))
    assert.equal(result.error.style.display, 'block')
  }
})

// JP group A item 8 (2026-10-22): profile rates have no upper cap. Agencies keep
// retainer figures in the hourly field (Jai 2026-08-28).
test('persists rates above the old caps and converts service values once without rounding', async () => {
  const result = load({
    rate: '7500',
    'offer-monthly-retainers': 'yes',
    'rate-retainer': '30000',
    service: JSON.stringify({ name: 'Audit', price: '60000' }),
  })
  await result.submit.click()
  assert.equal(result.requests.length, 1)
  const payload = result.requests[0].body
  assert.equal(payload.hourly_rate, 7500)
  assert.equal(payload.retainer_rate, 30000)
  assert.equal(payload.services['service-1'].price, 60000)
})

for (const value of ['1,000', '$100', '1e2', '   ', '-1']) {
  test(`Full enabled Retainer rejects lexical ${JSON.stringify(value)} before request`, async () => {
    const result = load({ 'offer-monthly-retainers': 'yes', 'rate-retainer': value }, '/build-profile/full-profile')
    await result.submit.click()
    assert.equal(result.requests.length, 0)
    assert.match(result.inputs['[name="rate-retainer"]'].validationMessage, value.trim() === ''
      ? /rate is required\./
      : /of \$1 or more\./)
    assert.equal(result.inputs['[name="rate-retainer"]'].reportValidityCount, 1)
  })
}

test('Full enabled Retainer trims padded digits without changing whole-dollar value', async () => {
  const result = load({ 'offer-monthly-retainers': 'yes', 'rate-retainer': ' 100 ' }, '/build-profile/full-profile')
  await result.submit.click()
  assert.equal(result.requests.length, 1)
  assert.equal(result.requests[0].body.retainer_rate, 100)
})

test('a collapsed retainer section keeps its compatibility value instead of blocking the submit', async () => {
  const retainer = load({ 'offer-monthly-retainers': 'no', 'rate-retainer': '30000' })
  await retainer.submit.click()
  assert.equal(retainer.requests.length, 1, retainer.inputs['[name="rate-retainer"]'].validationMessage)
  assert.equal(retainer.requests[0].body.retainer, false)
  assert.equal(retainer.requests[0].body.retainer_rate, 0)
  assert.equal(retainer.error.style.display, 'none')
})

test('disabled and non-owned blank rates preserve compatibility zero without accepting authored zero', async () => {
  const consult = load({ rate: '' }, '/build-profile/consult')
  await consult.submit.click()
  assert.equal(consult.requests.length, 1)
  assert.equal(consult.requests[0].body.hourly_rate, 0)
  assert.equal(consult.requests[0].body.retainer_rate, 0)
})

test('the staff-only Consult draft page saves with Consult rules, and its Full twin with Full rules', async () => {
  const consultDraft = load({ rate: '' }, '/build-profile/consult-test')
  await consultDraft.submit.click()
  assert.equal(consultDraft.requests.length, 1)
  assert.equal(consultDraft.requests[0].body.hourly_rate, 0)

  const fullDraft = load({ rate: '' }, '/build-profile/full-profile-test')
  await fullDraft.submit.click()
  assert.equal(fullDraft.requests.length, 0)
})

test('Build Profile keeps provider call fields out of the profile payload and saves private pending intent', async () => {
  const callFields = ['free_call', 'free_call_desc', 'paid_call', 'paid_call_desc', 'paid_call_rate']
  for (const pathname of ['/build-profile/consult', '/build-profile/full']) {
    const result = load({
      'free-consulting-calls': 'yes',
      'free-call-description': 'Free intro',
      'paid-consulting-calls': 'yes',
      'paid-call-description': 'Strategy call',
      'paid-call-rate': '250',
    }, pathname)
    await result.submit.click()
    assert.equal(result.requests.length, 1, pathname)
    for (const field of callFields) assert.equal(Object.hasOwn(result.requests[0].body, field), false, field)
    assert.equal(result.memberJsonWrites.length, 1, pathname)
    assert.deepEqual(
      JSON.parse(JSON.stringify(result.memberJsonWrites[0].json.starter_call_settings_intent_v3)),
      {
        version: 1,
        member_id: 'mem_test',
        free: { enabled: true, description: 'Free intro' },
        paid: { enabled: true, title: 'Strategy call', price_dollars: 250 },
      },
    )
    assert.equal(result.memberJsonWrites[0].json.keep, 'member-json')
  }
})

const READY = {
  calendar_connected: true,
  availability_configured: true,
  stripe_connect_linked: true,
  stripe_charges_enabled: true,
  stripe_readiness_fresh: true,
}

function paidApi({ services = [], readiness = READY, getError = null, postError = null } = {}) {
  return {
    calls: [],
    async get() {
      if (getError) throw getError
      return { readiness, services }
    },
    async post() {
      if (postError) throw postError
      return { ok: true }
    },
  }
}

const PAID_YES = {
  'paid-consulting-calls': 'yes',
  'paid-call-description': 'Strategy call',
  'paid-call-rate': '150',
}

test('final submit creates the chosen Paid service when every prerequisite is ready (Kaeser onb06)', async () => {
  for (const pathname of ['/build-profile/consult', '/build-profile/full-profile']) {
    const calendarApi = paidApi()
    const result = load(PAID_YES, pathname, { calendarApi })
    await result.submit.click()
    assert.deepEqual(calendarApi.calls.map((c) => c.method + ' ' + c.path), [
      'GET /starter/paid-call-settings/get/v3',
      'POST /starter/paid-call-settings/upsert/v3',
    ], pathname)
    const body = calendarApi.calls[1].body
    assert.deepEqual(
      { ...body, idempotency_key: undefined },
      { config_id: null, title: 'Strategy call', price_cents: 15000, duration_minutes: 60, expected_revision: 0, idempotency_key: undefined },
    )
    assert.match(body.idempotency_key, /^build-profile-paid:.+/)
    // The receipt is saved before the create, so a failed create leaves it pending.
    assert.equal(calendarApi.calls[0].memberJSON.starter_call_settings_intent_v3.paid.price_dollars, 150)
    assert.equal(result.success.style.display, 'block', pathname)
  }
})

test('a second submit after a create sees the active service and creates nothing more', async () => {
  const calendarApi = paidApi()
  let created = false
  calendarApi.get = async () => ({ readiness: READY, services: created ? [{ config_id: 'cfg-new', active: true }] : [] })
  calendarApi.post = async () => { created = true; return { ok: true } }
  const result = load(PAID_YES, '/build-profile/full-profile', { calendarApi })
  await result.submit.click()
  await result.submit.click()
  assert.deepEqual(calendarApi.calls.map((c) => c.method), ['GET', 'POST', 'GET'])
  assert.equal(result.success.style.display, 'block')
})

test('a Paid activation that never answers stops at the deadline and the profile success still shows', async () => {
  const calendarApi = paidApi()
  calendarApi.get = () => new Promise(() => {})
  const fired = []
  const timers = {
    setTimeout: (callback, ms) => { fired.push(ms); callback(); return fired.length },
    clearTimeout: () => {},
  }
  const result = load(PAID_YES, '/build-profile/full-profile', { calendarApi, timers })
  await result.submit.click()
  assert.ok(fired.includes(15000))
  assert.equal(result.success.style.display, 'block')
  assert.equal(result.error.style.display, 'none')
  assert.equal(result.memberJSON().starter_call_settings_intent_v3.paid.price_dollars, 150)
})

test('final submit leaves an active Paid service untouched and never creates a second one', async () => {
  const calendarApi = paidApi({ services: [{ config_id: 'cfg-1', price_cents: 9900, active: true }] })
  const result = load(PAID_YES, '/build-profile/full-profile', { calendarApi })
  await result.submit.click()
  assert.deepEqual(calendarApi.calls.map((c) => c.method), ['GET'])
  assert.equal(result.success.style.display, 'block')
})

test('final submit creates the Paid service when the only service returned is inactive', async () => {
  const calendarApi = paidApi({ services: [{ config_id: 'cfg-off', price_cents: 9900, active: false }] })
  const result = load(PAID_YES, '/build-profile/full-profile', { calendarApi })
  await result.submit.click()
  assert.deepEqual(calendarApi.calls.map((c) => c.method), ['GET', 'POST'])
  assert.equal(calendarApi.calls[1].body.config_id, null)
  assert.equal(result.success.style.display, 'block')
})

test('final submit keeps the Paid receipt pending when any prerequisite is not ready', async () => {
  for (const missing of Object.keys(READY)) {
    const calendarApi = paidApi({ readiness: { ...READY, [missing]: false } })
    const result = load(PAID_YES, '/build-profile/full-profile', { calendarApi })
    await result.submit.click()
    assert.deepEqual(calendarApi.calls.map((c) => c.method), ['GET'], missing)
    assert.equal(result.memberJSON().starter_call_settings_intent_v3.paid.enabled, true, missing)
    assert.equal(result.success.style.display, 'block', missing)
  }
})

test('a failed Paid read or create never blocks the profile success and keeps the receipt', async () => {
  for (const options of [{ getError: new Error('403') }, { postError: Object.assign(new Error('400'), { status: 400 }) }]) {
    const calendarApi = paidApi(options)
    const result = load(PAID_YES, '/build-profile/full-profile', { calendarApi })
    await result.submit.click()
    assert.equal(result.success.style.display, 'block')
    assert.equal(result.error.style.display, 'none')
    assert.equal(result.memberJSON().starter_call_settings_intent_v3.paid.price_dollars, 150)
  }
})

test('final submit makes no Paid call when Paid is No, and still saves when the scheduling module is absent', async () => {
  const calendarApi = paidApi()
  const declined = load({ 'paid-consulting-calls': 'no' }, '/build-profile/full-profile', { calendarApi })
  await declined.submit.click()
  assert.equal(calendarApi.calls.length, 0)
  const noModule = load(PAID_YES, '/build-profile/full-profile')
  await noModule.submit.click()
  assert.equal(noModule.success.style.display, 'block')
})

test('a submit that declines both branches stores no receipt at all', async () => {
  const result = load({
    'free-consulting-calls': 'no',
    'paid-consulting-calls': 'no',
    'paid-call-description': 'Strategy call',
    'paid-call-rate': '250',
  })
  await result.submit.click()

  assert.equal(result.success.style.display, 'block')
  assert.equal(result.memberJsonWrites.length, 0, 'a decline carries no pending create to store')
  assert.equal(Object.hasOwn(result.memberJSON(), 'starter_call_settings_intent_v3'), false)
})

test('a resubmit that turns a branch off removes the part the earlier attempt stored', async () => {
  const result = load({
    'free-consulting-calls': 'yes',
    'free-call-description': 'Free intro',
    'paid-consulting-calls': 'no',
  })
  await result.submit.click()

  assert.deepEqual(
    JSON.parse(JSON.stringify(result.memberJSON().starter_call_settings_intent_v3)),
    { version: 1, member_id: 'mem_test', free: { enabled: true, description: 'Free intro' } },
  )

  result.form.values['free-consulting-calls'] = 'no'
  await result.submit.click()

  assert.equal(
    Object.hasOwn(result.memberJSON(), 'starter_call_settings_intent_v3'),
    false,
    'the superseded Yes must not stay pending for Dashboard to replay',
  )
  assert.equal(result.memberJSON().keep, 'member-json')
})

test('the pending intent write yields to a prior holder of the shared member JSON writer', async () => {
  const result = load({
    'free-consulting-calls': 'yes',
    'free-call-description': 'Free intro',
    'paid-consulting-calls': 'no',
  }, '/build-profile/full', {
    memberJSON: { build_profile: { step: 7 } },
  })

  const submitPromise = result.submit.click()
  const previous = result.window.__tsMemberJsonWrite || Promise.resolve()
  const draftWrite = previous.then(async () => {
    const current = (await result.window.$memberstackDom.getMemberJSON()).data
    await result.window.$memberstackDom.updateMemberJSON({
      json: { ...current, build_profile: { step: 8, saved: true } },
    })
  })
  result.window.__tsMemberJsonWrite = draftWrite.then(() => {}, () => {})

  await Promise.all([submitPromise, draftWrite])

  assert.deepEqual(JSON.parse(JSON.stringify(result.memberJSON().build_profile)), { step: 8, saved: true })
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.memberJSON().starter_call_settings_intent_v3.free)),
    { enabled: true, description: 'Free intro' },
  )
})

test('a hidden long free-call description never blocks a Free off choice', async () => {
  const result = load({
    'free-consulting-calls': 'no',
    'free-call-description': 'x'.repeat(120),
  })
  await result.submit.click()
  assert.equal(result.error.style.display, 'none')
  assert.equal(result.success.style.display, 'block')
  assert.equal(result.memberJsonWrites.length, 0)
  assert.equal(Object.hasOwn(result.memberJSON(), 'starter_call_settings_intent_v3'), false)
})

// B76 (JP 2a, 2026-11-03): #5674 refuses more than 140 characters, and a refused
// Build intent would leave Free calls off with no message.
test('Build Profile refuses an enabled free-call description over 140 characters', async () => {
  const result = load({
    'free-consulting-calls': 'yes',
    'free-call-description': 'x'.repeat(141),
  })
  await result.submit.click()
  assert.equal(result.requests.length, 0)
  assert.equal(result.memberJsonWrites.length, 0)
  assert.equal(result.success.style.display, 'none')
  assert.match(result.inputs['[name="free-call-description"]'].validationMessage, /140 characters or fewer/)
  assert.equal(result.inputs['[name="free-call-description"]'].reportValidityCount, 1)
})

test('Build Profile accepts a 140-character free-call description and sets maxlength', async () => {
  const result = load({
    'free-consulting-calls': 'yes',
    'free-call-description': 'x'.repeat(140),
  })
  assert.equal(result.inputs['[name="free-call-description"]'].attrs.get('maxlength'), '140')
  await result.submit.click()
  assert.equal(result.requests.length, 1)
})

test('Build Profile blocks combined success when enabled Paid intent is invalid', async () => {
  const result = load({
    'paid-consulting-calls': 'yes',
    'paid-call-description': 'Strategy call',
    'paid-call-rate': 'not-a-price',
  })
  await result.submit.click()
  assert.equal(result.requests.length, 0, 'member-repairable receipt input fails before the profile save')
  assert.equal(result.memberJsonWrites.length, 0)
  assert.equal(result.success.style.display, 'none')
  assert.equal(result.error.style.display, 'block')
  assert.equal(result.inputs['[name="paid-call-rate"]'].validationMessage, 'Use a whole-dollar paid-call rate from $1 to $1,000.')
  assert.equal(result.inputs['[name="paid-call-rate"]'].focusCount, 1)
  assert.equal(result.inputs['[name="paid-call-rate"]'].reportValidityCount, 1)
  // Jai 2026-12-09: the panel names the problem; the Calls step is hidden at submit.
  assert.equal(result.errorMessage.textContent, 'Use a whole-dollar paid-call rate from $1 to $1,000.')
})

test('Build Profile points invalid Call Settings copy at the exact authored field', async () => {
  // JP group A item 9 (2026-10-22): the Free call description has no 60-character limit.
  const free = load({
    'free-consulting-calls': 'yes',
    'free-call-description': 'x'.repeat(61),
  })
  await free.submit.click()
  assert.equal(free.requests.length, 1)
  assert.equal(free.inputs['[name="free-call-description"]'].reportValidityCount, 0)

  const paid = load({
    'paid-consulting-calls': 'yes',
    'paid-call-description': 'x',
    'paid-call-rate': '250',
  })
  await paid.submit.click()
  assert.equal(paid.requests.length, 0)
  assert.equal(paid.inputs['[name="paid-call-description"]'].focusCount, 1)
  assert.equal(paid.inputs['[name="paid-call-description"]'].reportValidityCount, 1)
  assert.match(paid.inputs['[name="paid-call-description"]'].validationMessage, /between 3 and 140/)
  assert.equal(paid.errorMessage.textContent, 'Use a paid-call title between 3 and 140 characters.')

  // Jai 2026-11-27: a 140-character paid title passes, 141 is refused.
  const longest = load({ 'paid-consulting-calls': 'yes', 'paid-call-description': 'x'.repeat(140), 'paid-call-rate': '250' })
  await longest.submit.click()
  assert.equal(longest.inputs['[name="paid-call-description"]'].reportValidityCount, 0)
  const tooLong = load({ 'paid-consulting-calls': 'yes', 'paid-call-description': 'x'.repeat(141), 'paid-call-rate': '250' })
  await tooLong.submit.click()
  assert.equal(tooLong.requests.length, 0)
  assert.equal(tooLong.inputs['[name="paid-call-description"]'].reportValidityCount, 1)
})

// A consult save persists Hourly_Rate 0 for the profile-inapplicable control, and
// hydration writes that 0 straight back into the field. Reading it back as an
// authored price would block every later submit on a value the member cannot repair.
test('a consult profile round-trips the canonical zero hourly rate it persists', async () => {
  for (const sentinel of ['0', '00', ' 0 ']) {
    const result = load({ rate: sentinel }, '/build-profile/consult')
    await result.submit.click()
    assert.equal(result.requests.length, 1, `${sentinel}: ${result.inputs['[name="rate"]'].validationMessage}`)
    assert.equal(result.requests[0].body.hourly_rate, 0)
    assert.equal(result.error.style.display, 'none')
  }

})

// The Consult flow authors no hourly-rate control, but hydration writes the
// canonical Hourly_Rate into the hidden field for both routes. A legacy outlier
// behind that hidden control must keep the zero compatibility state instead of
// blocking a submit on a price the member can neither see nor repair.
test('a consult profile never blocks on hidden hourly-rate data the contract rejects', async () => {
  for (const stale of ['1.50', '1,000', '$50', '1e2', '-5', '9007199254740993']) {
    const result = load({ rate: stale }, '/build-profile/consult')
    await result.submit.click()
    assert.equal(
      result.requests.length, 1,
      `${stale}: ${result.inputs['[name="rate"]'].validationMessage}`,
    )
    assert.equal(result.requests[0].body.hourly_rate, 0)
    assert.equal(result.error.style.display, 'none')
    assert.equal(result.inputs['[name="rate"]'].reportValidityCount, 0)
  }

  const inContract = load({ rate: '750' }, '/build-profile/consult')
  await inContract.submit.click()
  assert.equal(inContract.requests.length, 1)
  assert.equal(inContract.requests[0].body.hourly_rate, 750)
})

test('Full Profile still rejects a malformed hourly rate on its own visible control', async () => {
  const fullProfile = load({ rate: '15.50' }, '/build-profile/full')
  await fullProfile.submit.click()
  assert.equal(fullProfile.requests.length, 0)
  assert.equal(fullProfile.error.style.display, 'block')
  assert.match(fullProfile.inputs['[name="rate"]'].validationMessage, /hourly rate of \$1 or more\./)
  assert.equal(fullProfile.inputs['[name="rate"]'].reportValidityCount, 1)
})

test('Full Profile rejects a required hourly rate of zero', async () => {
  const fullProfile = load({ rate: '0' }, '/build-profile/full')
  await fullProfile.submit.click()
  assert.equal(fullProfile.requests.length, 0)
  assert.equal(fullProfile.error.style.display, 'block')
  assert.match(fullProfile.inputs['[name="rate"]'].validationMessage, /hourly rate of \$1 or more\./)
})

// A service price and name live in hidden JSON capture inputs, so focus() and
// reportValidity() on them paint nothing. The blocked submit must still tell the
// member which value stopped it through the authored error panel.
test('a service price failure names itself in the authored error panel', async () => {
  const price = load({ service: JSON.stringify({ name: 'Audit', price: '500.50' }) })
  await price.submit.click()
  assert.equal(price.requests.length, 0)
  assert.equal(price.error.style.display, 'block')
  assert.equal(
    price.errorMessage.textContent,
    'Use a whole-dollar service price of $1 or more.',
  )
  assert.equal(price.inputs['#service'].reportValidityCount, 0)

  const range = load({ service: JSON.stringify({ name: 'Audit', price: '0' }) })
  await range.submit.click()
  assert.equal(range.requests.length, 0)
  assert.equal(range.errorMessage.textContent, 'Use a whole-dollar service price of $1 or more.')

  const unnamed = load({ service: JSON.stringify({ name: '', price: '500' }) })
  await unnamed.submit.click()
  assert.equal(unnamed.requests.length, 0)
  assert.equal(
    unnamed.errorMessage.textContent,
    'A service name is required when a service price is set.',
  )
})

test('a corrected retry clears the previous price message and custom validity', async () => {
  const result = load({ service: JSON.stringify({ name: 'Audit', price: '500.50' }) })
  await result.submit.click()
  assert.equal(result.requests.length, 0)
  assert.match(result.errorMessage.textContent, /whole-dollar service price/)

  result.form.values.service = JSON.stringify({ name: 'Audit', price: '500' })
  await result.submit.click()
  assert.equal(result.requests.length, 1, result.errorMessage.textContent)
  assert.equal(result.requests[0].body.services['service-1'].price, 500)
  assert.equal(result.errorMessage.textContent, 'Something went wrong. Please try again.')
  assert.equal(result.inputs['[name="rate"]'].validationMessage, '')
})

// A price message must never outlive the attempt that produced it: the next
// failure has its own cause and the authored copy owns the generic case.
test('a later non-price failure restores the authored error copy', async () => {
  const result = load(
    { service: JSON.stringify({ name: 'Audit', price: '500.50' }) },
    '/build-profile/full',
    {
      respond: () => {
        throw Object.assign(new Error('Member session changed during request'), { code: 'MEMBER_SCOPE_CHANGED' })
      },
    },
  )
  await result.submit.click()
  assert.match(result.errorMessage.textContent, /whole-dollar service price/)

  result.form.values.service = JSON.stringify({ name: 'Audit', price: '500' })
  await result.submit.click()
  assert.equal(result.requests.length, 1)
  assert.equal(result.error.style.display, 'block')
  assert.equal(result.errorMessage.textContent, 'Something went wrong. Please try again.')
})

// Clearing a custom-service price is the only remove gesture these forms author.
// It must empty the slot, not block the whole submit on the service being deleted.
test('all custom service slots reject non-scalar prices before coercion and retain scalar/removal semantics', async () => {
  for (const slot of ['service', 'service-2', 'service-3']) {
    for (const price of [[100], [], [null], [[100]], [1, 2], true, false, {}, { value: 100 }, 1.5]) {
      const result = load({ [slot]: JSON.stringify({ name: 'Audit', price }) })
      await result.submit.click()
      assert.equal(result.requests.length, 0, `${slot} price ${JSON.stringify(price)} must not reach Xano`)
      assert.equal(result.error.style.display, 'block')
      assert.match(result.errorMessage.textContent, /whole-dollar service price/)
    }
    for (const price of [1, 50000, '1', '50000', null, '', '   ']) {
      const result = load({ [slot]: JSON.stringify({ name: 'Audit', price }) })
      await result.submit.click()
      assert.equal(result.requests.length, 1, `${slot} price ${JSON.stringify(price)} should save`)
      const service = result.requests[0].body.services[slot === 'service' ? 'service-1' : slot]
      if (price == null || String(price).trim() === '') assert.equal(service, null)
      else assert.equal(service.price, Number(price))
    }
  }
})

test('clearing a service price removes that service instead of blocking the submit', async () => {
  const cleared = load({
    service: JSON.stringify({ name: 'Audit', price: '' }),
    'service-2': JSON.stringify({ name: 'Workshop', price: '750' }),
  })
  await cleared.submit.click()
  assert.equal(cleared.requests.length, 1, cleared.errorMessage.textContent)
  assert.equal(cleared.requests[0].body.services['service-1'], null)
  assert.deepEqual(cleared.requests[0].body.services['service-2'], { name: 'Workshop', price: 750 })
  assert.equal(cleared.error.style.display, 'none')

  for (const price of ['   ', null, undefined]) {
    const blank = load({ service: JSON.stringify({ name: 'Audit', price }) })
    await blank.submit.click()
    assert.equal(blank.requests.length, 1, `${price}: ${blank.errorMessage.textContent}`)
    assert.equal(blank.requests[0].body.services['service-1'], null)
  }
})

test('a non-blank malformed service price still blocks before any request', async () => {
  for (const price of ['0', '500.50', '1,000', '$50', '1e2', '-5']) {
    const result = load({ service: JSON.stringify({ name: 'Audit', price }) })
    await result.submit.click()
    assert.equal(result.requests.length, 0, `${price} must not reach Xano`)
    assert.equal(result.error.style.display, 'block')
    assert.match(result.errorMessage.textContent, /whole-dollar service price/)
  }

  const unnamed = load({ service: JSON.stringify({ name: '', price: '500' }) })
  await unnamed.submit.click()
  assert.equal(unnamed.requests.length, 0)
  assert.match(unnamed.errorMessage.textContent, /service name is required/i)
})

// The consult flow authors no monthly-retainer section, so its hidden radio is not
// an answer and its hidden text is neither visible nor editable.
test('a consult profile ignores the hidden retainer radio over data the contract rejects', async () => {
  for (const stale of ['30000', '0', '1.50', '1,000', '$50', '1e2', '-5', '   ', '9007199254740993']) {
    for (const radio of ['yes', 'no']) {
      const result = load(
        { 'offer-monthly-retainers': radio, 'rate-retainer': stale },
        '/build-profile/consult',
      )
      await result.submit.click()
      assert.equal(
        result.requests.length, 1,
        `${radio}/${stale}: ${result.inputs['[name="rate-retainer"]'].validationMessage}`,
      )
      assert.equal(result.requests[0].body.retainer, false)
      assert.equal(result.requests[0].body.retainer_rate, 0)
      assert.equal(result.error.style.display, 'none')
      assert.equal(result.inputs['[name="rate-retainer"]'].reportValidityCount, 0)
    }
  }

  const inContract = load(
    { 'offer-monthly-retainers': 'no', 'rate-retainer': '5000' },
    '/build-profile/consult',
  )
  await inContract.submit.click()
  assert.equal(inContract.requests.length, 1)
  assert.equal(inContract.requests[0].body.retainer, false)
  assert.equal(inContract.requests[0].body.retainer_rate, 0)
})

test('Full Profile still rejects an enabled monthly retainer below $1', async () => {
  const result = load({ 'offer-monthly-retainers': 'yes', 'rate-retainer': '0' })
  await result.submit.click()
  assert.equal(result.requests.length, 0)
  assert.equal(result.error.style.display, 'block')
  assert.match(result.inputs['[name="rate-retainer"]'].validationMessage, /retainer rate of \$1 or more\./)
  assert.equal(result.inputs['[name="rate-retainer"]'].reportValidityCount, 1)
})

// A panel whose copy sits beside an icon must be revealed exactly as authored:
// writing textContent through the wrapper would delete the icon for the session.
test('an error panel holding nested markup is revealed without being flattened', async () => {
  const result = load(
    { service: JSON.stringify({ name: 'Audit', price: '500.50' }) },
    '/build-profile/full',
    { errorPanelHoldsMarkup: true },
  )
  const authored = result.errorMessage.textContent

  await result.submit.click()
  assert.equal(result.requests.length, 0)
  assert.equal(result.error.style.display, 'block', 'the authored panel is still revealed')
  assert.equal(result.errorMessage.textContent, authored)
  assert.deepEqual(result.errorMessage.children, [result.errorPanelIcon])

  result.form.values.service = JSON.stringify({ name: 'Audit', price: '500' })
  await result.submit.click()
  assert.equal(result.requests.length, 1)
  assert.equal(result.errorMessage.textContent, authored)
  assert.deepEqual(result.errorMessage.children, [result.errorPanelIcon])
})

test('a rejected canonical request clears the loader behind the authored error state', async () => {
  const result = load({}, '/build-profile/full', {
    respond: () => { throw new TypeError('Failed to fetch') },
  })
  await result.submit.click()
  assert.equal(result.requests.length, 2)
  assert.equal(result.error.style.display, 'block')
  assert.equal(result.success.style.display, 'none')
  assert.deepEqual(result.loaderStates, [
    { state: true, wrapper: result.step },
    { state: false, wrapper: result.step },
  ])
})

test('does not retry a non-transport client error', async () => {
  const result = load({}, '/build-profile/full', {
    respond: () => { throw Object.assign(new Error('Member scope changed'), { code: 'MEMBER_SCOPE_CHANGED' }) },
  })

  await result.submit.click()

  assert.equal(result.requests.length, 1)
  assert.equal(result.error.style.display, 'block')
  assert.equal(result.errorMessage.textContent, 'Something went wrong. Please try again.')
})

// A TypeError thrown before the request reaches the network - a replaced
// xanoAuthFetch bridge - is deterministic: issuing it twice and reporting it as an
// unconfirmed save would tell the member to resubmit a save that never happened.
test('does not retry a TypeError raised before the request reaches the network', async () => {
  const result = load({}, '/build-profile/full', {
    respond: () => { throw new TypeError('xanoAuthFetch is not a function') },
  })

  await result.submit.click()

  assert.equal(result.requests.length, 1)
  assert.equal(result.error.style.display, 'block')
  assert.equal(result.errorMessage.textContent, 'Something went wrong. Please try again.')
})

// The second attempt has its own cause. Relabelling it as an unconfirmed save
// would erase a live auth failure and send the member back into a doomed retry.
test('a non-transport failure during the retry keeps its own cause', async () => {
  let attempt = 0
  const result = load({}, '/build-profile/full', {
    respond: () => {
      attempt += 1
      if (attempt === 1) throw new TypeError('Failed to fetch')
      throw Object.assign(new Error('Member session changed during request'), { code: 'MEMBER_SCOPE_CHANGED' })
    },
  })

  await result.submit.click()

  assert.equal(result.requests.length, 2)
  assert.equal(result.error.style.display, 'block')
  assert.equal(result.errorMessage.textContent, 'Something went wrong. Please try again.')
})

test('a malformed success body clears the loader behind the authored error state', async () => {
  const result = load({}, '/build-profile/full', {
    respond: () => ({ ok: true, status: 200, json: async () => { throw new Error('bad body') } }),
  })
  await result.submit.click()
  assert.equal(result.requests.length, 1)
  assert.equal(result.error.style.display, 'block')
  assert.equal(result.success.style.display, 'none')
  assert.deepEqual(result.loaderStates, [
    { state: true, wrapper: result.step },
    { state: false, wrapper: result.step },
  ])
})

test('a non-ok canonical response clears the loader behind the authored error state', async () => {
  const result = load({}, '/build-profile/full', {
    respond: () => ({ ok: false, status: 500, text: async () => 'server error' }),
  })
  await result.submit.click()
  assert.equal(result.requests.length, 1)
  assert.equal(result.error.style.display, 'block')
  assert.deepEqual(result.loaderStates, [
    { state: true, wrapper: result.step },
    { state: false, wrapper: result.step },
  ])
})
