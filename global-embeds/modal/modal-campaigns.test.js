'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const { h } = require('../../step-flow-test-dom')
const { createGate, MODAL_ID: SETUP_MODAL } = require('../../v3/starter-setup-gate.js')

const file = path.join(__dirname, 'modal-campaigns.js')
const today = new Date(2026, 10, 7, 12).getTime()

function campaign(key, values = {}) {
  const rules = {
    campaign: key, active: 'true', priority: '1', start: '', end: '', destinations: '/',
    'aud-signed-out': 'true', 'aud-brand-free': 'false', 'aud-brand-paid': 'false', 'aud-starter': 'false',
    ...values,
  }
  return h('div', { class: 'w-dyn-item', ...Object.fromEntries(Object.entries(rules).map(([name, value]) => ['data-popup-' + name, value])) })
}

function environment({ hostname = 'the-starters-3-0.webflow.io', pathname = '/', rows = [campaign('one')], audience = 'signed-out', seen = {}, now = today, open = false, sourceFn, audienceFn, loadFn, shownFn, recordFn, openFn, readyState = 'complete', modalReady = true, dataLayer, signals = {}, signalsFn, storage = new Map(), realMember, memberstack, fetchFn, affBase } = {}) {
  const body = h('body')
  const sourceRoot = h('html', {}, rows)
  const signalCalls = []
  const loads = []
  const records = []
  const checks = []
  const listeners = new Map()
  const domListeners = new Map()
  const logs = []
  const events = []
  let sourceCalls = 0
  let audienceCalls = 0
  let opens = 0
  const location = new URL(`https://${hostname}${pathname}`)
  const window = { location,
    localStorage: { removeItem(key) { storage.delete(key) }, getItem(key) { return storage.has(key) ? storage.get(key) : null }, setItem(key, value) { storage.set(key, String(value)) } },
    addEventListener(type, fn) { const list = listeners.get(type) || []; list.push(fn); listeners.set(type, list) },
    dispatchEvent(event) { events.push(event); for (const fn of listeners.get(event.type) || []) fn(event); return true },
  }
  if (dataLayer !== undefined) window.dataLayer = dataLayer
  if (memberstack) window.$memberstackDom = memberstack
  if (fetchFn) window.fetch = fetchFn
  if (affBase !== undefined) window.STARTERS_AFF_API_BASE = affBase
  const document = { body, readyState,
    querySelector: selector => body.querySelector(selector),
    querySelectorAll: selector => body.querySelectorAll(selector),
    addEventListener(type, fn) { domListeners.set(type, fn) },
  }
  const modal = { init() {},
    async signals(...args) { signalCalls.push(args); return signalsFn ? signalsFn(...args) : signals },
    async source(url) { sourceCalls += 1; return sourceFn ? sourceFn(url) : sourceRoot },
    async audience() { audienceCalls += 1; return audienceFn ? audienceFn() : audience },
    history: {
      async hasShown(key) { checks.push(key); return shownFn ? shownFn(key) : (Object.hasOwn(seen, key) ? seen[key] : false) },
      async record(key, event) { records.push([key, event]); return recordFn ? recordFn(key, event) : true },
    },
    async load(url, key, options) {
      loads.push({ url, key, open: options.open })
      if (loadFn) return loadFn(url, key, options)
      const el = h('dialog', { 'data-popup-loaded': key }, [h('a', { href: '/go' }, [h('span')]), h('button'), h('p')])
      el.open = false
      body.append(el)
      return { el, open() {
        opens += 1
        if (openFn) return openFn(el)
        el.open = true
        el.setAttribute('open', '')
      } }
    },
  }
  if (modalReady) window.lumos = { modal }
  if (open) body.append(h('dialog', { open: '' }))
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }
  const context = vm.createContext({ window, document, Date: ClockDate, setTimeout, clearTimeout, URL, URLSearchParams,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail } },
    console: { warn: (...args) => logs.push(args), error: (...args) => logs.push(args), log: (...args) => logs.push(args) },
  })
  const memberReads = []
  if (realMember !== undefined) {
    window.$memberstackDom = { async getCurrentMember() { memberReads.push(true); return { data: realMember } } }
    for (const dependency of ['v3/route-guard.js', 'account-settings/plan-dates.js', 'global-embeds/modal/modal-audience.js']) {
      vm.runInContext(fs.readFileSync(path.join(__dirname, '../..', dependency), 'utf8'), context)
    }
  }
  let source = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  vm.runInContext(source, context)
  return { window, body, modal, loads, records, checks, logs, events, signalCalls, storage, memberReads,
    get run() { return window.lumos?.modal?.campaigns?.run },
    get counts() { return { source: sourceCalls, audience: audienceCalls, opens } },
    emit(type, detail) { for (const fn of listeners.get(type) || []) fn({ type, detail }) },
    click(el, target) { for (const fn of el._listeners.get('click') || []) fn({ target }) },
    domReady() { document.readyState = 'interactive'; domListeners.get('DOMContentLoaded')?.() },
    switchTab() { domListeners.get('visibilitychange')?.() },
    reload() { vm.runInContext(source, context) },
    advance(ms) { now += ms },
  }
}

test('highest-priority unseen campaign opens once and records displayed history', async () => {
  const env = environment({ rows: [campaign('low'), campaign('high', { priority: '10' }), campaign('seen', { priority: '20' })], seen: { seen: true } })
  const entry = await env.run()
  assert.deepEqual(env.loads, [{ url: '/modals', key: 'high', open: false }])
  assert.equal(entry.el.open, true)
  assert.deepEqual(env.records, [['high', 'shown']])
  await env.run('/another-source')
  assert.equal(env.loads.length, 1)
  assert.deepEqual(env.counts, { source: 1, audience: 1, opens: 1 })
})

test('a priority tie chooses the newest Start, with a missing Start oldest', async () => {
  const env = environment({ rows: [campaign('missing'), campaign('old', { start: 'November 1, 2026' }), campaign('new', { start: 'November 7, 2026' })] })
  await env.run()
  assert.equal(env.loads[0].key, 'new')
})

test('Start begins at local midnight and End includes the last millisecond of today', async () => {
  const end = environment({ now: new Date(2026, 10, 7, 23, 59, 59, 999).getTime(), rows: [campaign('today', { start: 'November 7, 2026', end: 'November 7, 2026' })] })
  await end.run()
  assert.equal(end.loads[0].key, 'today')
  const start = environment({ now: new Date(2026, 10, 7).getTime(), rows: [campaign('today', { start: 'November 7, 2026' })] })
  await start.run()
  assert.equal(start.loads.length, 1)
  const nextDay = environment({ now: new Date(2026, 10, 8).getTime(), rows: [campaign('expired', { end: 'November 7, 2026' })] })
  await nextDay.run()
  assert.equal(nextDay.loads.length, 0)
})

test('inactive, future, expired, malformed date and malformed priority rules are skipped', async () => {
  for (const values of [
    { active: 'false' }, { start: 'November 8, 2026' }, { end: 'November 6, 2026' },
    { start: '2026-11-07' }, { end: 'February 30, 2026' }, { priority: 'NaN' }, { priority: '1.5' },
  ]) {
    const env = environment({ rows: [campaign('ineligible', values)] })
    await env.run()
    assert.equal(env.loads.length, 0, JSON.stringify(values))
  }
})

test('destinations support comma lists, exact paths, single wildcard segments and trailing slashes', async () => {
  for (const pathname of ['/hire/jane', '/hire/jane/', '/about/']) {
    const env = environment({ pathname, rows: [campaign('match', { destinations: '/about, /hire/*' })] })
    await env.run()
    assert.equal(env.loads[0].key, 'match', pathname)
  }
  for (const pathname of ['/hiring', '/hire', '/hire/jane/more', '/about-us']) {
    const env = environment({ pathname, rows: [campaign('miss', { destinations: '/about, /hire/*' })] })
    await env.run()
    assert.equal(env.loads.length, 0, pathname)
  }
})

test('each resolved audience matches only its own literal true switch', async () => {
  for (const [audience, attribute] of Object.entries({ 'signed-out': 'aud-signed-out', 'brand-free': 'aud-brand-free', 'brand-paid': 'aud-brand-paid', talent: 'aud-starter' })) {
    const env = environment({ audience, rows: [campaign('wrong', { 'aud-signed-out': 'false' }), campaign('right', { 'aud-signed-out': 'false', [attribute]: 'true' })] })
    await env.run()
    assert.equal(env.loads[0].key, 'right', audience)
  }
  for (const audience of [null, 'unknown-role']) {
    const env = environment({ audience })
    await env.run()
    assert.equal(env.loads.length, 0)
    assert.equal(env.counts.source, 0)
  }
})

test('seen true, unknown null and other non-false history results are skipped', async () => {
  const env = environment({ rows: [campaign('seen', { priority: '99' }), campaign('unknown', { priority: '50' }), campaign('missing', { priority: '30' }), campaign('new')], seen: { seen: true, unknown: null, missing: undefined } })
  await env.run()
  assert.equal(env.loads[0].key, 'new')
})

test('an initially open dialog prevents all audience and source work', async () => {
  const env = environment({ open: true })
  assert.equal(await env.run(), null)
  assert.deepEqual(env.counts, { source: 0, audience: 0, opens: 0 })
  assert.equal(env.loads.length, 0)
})

test('all skip paths and descendants stop before fetching, without matching similar names', async () => {
  const skip = ['/login', '/starter-login', '/sign-up', '/build-profile', '/starter-onboarding', '/stripe-connect-callback', '/checkout', '/cancel', '/modals']
  for (const base of skip) {
    for (const pathname of [base, base + '/', base + '/next']) {
      const env = environment({ pathname })
      assert.equal(await env.run(), null, pathname)
      assert.equal(env.counts.source, 0)
      assert.equal(env.counts.audience, 0)
    }
  }
  const env = environment({ pathname: '/cancelled', rows: [campaign('allowed', { destinations: '/cancelled' })] })
  await env.run()
  assert.equal(env.loads[0].key, 'allowed')
})

test('a null load or an open method that does not display records nothing', async () => {
  for (const options of [{ loadFn: async () => null }, { openFn() {} }]) {
    const env = environment(options)
    await env.run()
    assert.deepEqual(env.records, [])
  }
})

test('a dialog opening while the campaign stylesheet loads keeps the campaign closed', async () => {
  let finish
  let started
  const loading = new Promise(resolve => { started = resolve })
  const el = h('dialog'); el.open = false
  let opens = 0
  const entry = { el, open() { opens += 1; el.open = true } }
  const env = environment({ loadFn: () => { started(); return new Promise(resolve => { finish = resolve }) } })
  const run = env.run()
  await loading
  env.body.append(h('dialog', { open: '' }))
  finish(entry)
  assert.equal(await run, null)
  assert.equal(opens, 0)
  assert.equal(el.open, false)
  assert.deepEqual(env.records, [])
})

test('path changes during loading are checked again before opening', async () => {
  const el = h('dialog'); el.open = false
  let opens = 0
  const env = environment({ loadFn: async () => {
    env.window.location.pathname = '/checkout'
    return { el, open() { opens += 1; el.open = true } }
  } })
  await env.run()
  assert.equal(opens, 0)
  assert.deepEqual(env.records, [])
})

// The setup pop-up (v3/starter-setup-gate.js), closed the way the shared modal closes a dialog.
function openSetup(env) {
  const el = env.body.append(h('dialog', { 'data-setup-gate': '', open: '' }))
  return { el, close() { el.removeAttribute('open'); env.emit('modal-close', { modal: el }) } }
}
const settled = () => new Promise(setImmediate)

test('setup pop-up open first: the campaign gets ready closed and opens once after it has closed', async () => {
  const env = environment()
  const setup = openSetup(env)
  const run = env.run()
  await settled()
  assert.deepEqual(env.loads, [{ url: '/modals', key: 'one', open: false }])
  assert.equal(env.counts.opens, 0)
  assert.deepEqual(env.records, [])
  setup.close()
  const entry = await run
  assert.equal(entry.el.open, true)
  assert.deepEqual(env.records, [['one', 'shown']])
  env.emit('modal-close', { modal: setup.el })
  assert.equal(await env.run(), entry)
  assert.equal(env.counts.opens, 1)
  assert.deepEqual(env.checks, ['one'])
})

test('the setup pop-up opening at any step before the campaign opens makes the campaign wait', async () => {
  for (const step of ['audience', 'source', 'hasShown', 'load']) {
    const env = environment()
    const owner = step === 'hasShown' ? env.modal.history : env.modal
    const original = owner[step]
    let setup
    owner[step] = async (...args) => {
      const value = await original(...args)
      setup ||= openSetup(env)
      return value
    }
    const run = env.run()
    await settled()
    assert.equal(env.loads.length, 1, step)
    assert.equal(env.counts.opens, 0, step)
    setup.close()
    assert.equal((await run).el.open, true, step)
    assert.equal(env.counts.opens, 1, step)
  }
})

test('campaign open first, or a setup pop-up that stays closed: the campaign opens at once and only once', async () => {
  const env = environment()
  env.body.append(h('dialog', { 'data-setup-gate': '' }))
  const entry = await env.run()
  assert.equal(entry.el.open, true)
  entry.el.removeAttribute('open')
  env.emit('modal-close', { modal: entry.el })
  openSetup(env).close()
  await settled()
  assert.equal(env.counts.opens, 1)
  assert.deepEqual(env.records, [['one', 'shown'], ['one', 'dismissed']])
})

test('the page, dates, audience and date rules are checked again after waiting for the setup pop-up', async () => {
  const twelveHours = 12 * 60 * 60 * 1000
  const signedOut = { destinations: '/starter-dashboard' }
  const talent = { ...signedOut, 'aud-signed-out': 'false', 'aud-starter': 'true' }
  for (const [name, options, change, opens] of [
    ['nothing changed', { rows: [campaign('one', signedOut)] }, () => {}, 1],
    ['another page', { rows: [campaign('one', signedOut)] }, env => { env.window.location.pathname = '/account-settings' }, 0],
    ['a skipped page', { rows: [campaign('one', signedOut)] }, env => { env.window.location.pathname = '/checkout' }, 0],
    ['past the End date', { rows: [campaign('one', { ...signedOut, end: 'November 7, 2026' })] }, env => env.advance(twelveHours), 0],
    ['another audience', { rows: [campaign('one', signedOut)] }, env => { env.modal.audience = async () => 'talent' }, 0],
    ['past the new-member days', { audience: 'talent', rows: [campaign('one', { ...talent, 'new-days': '1' })], signals: { createdAt: today - twelveHours } }, env => env.advance(twelveHours + 1), 0],
  ]) {
    const env = environment({ pathname: '/starter-dashboard', ...options })
    const setup = openSetup(env)
    const run = env.run()
    await settled()
    assert.equal(env.loads.length, 1, name)
    change(env)
    setup.close()
    assert.equal(Boolean(await run), opens === 1, name)
    assert.equal(env.counts.opens, opens, name)
    assert.equal(env.records.length, opens, name)
  }
})

test('only the setup pop-up is waited for: another dialog neither ends the wait nor may stay open', async () => {
  const env = environment()
  const setup = openSetup(env)
  const run = env.run()
  await settled()
  const other = env.body.append(h('dialog', { open: '' }))
  other.removeAttribute('open')
  env.emit('modal-close', { modal: other })
  await settled()
  assert.equal(env.counts.opens, 0)
  other.setAttribute('open', '')
  setup.close()
  assert.equal(await run, null)
  assert.equal(env.counts.opens, 0)
  assert.deepEqual(env.records, [])
})

test('skip paths stop at once while the setup pop-up is open', async () => {
  const env = environment({ pathname: '/checkout', rows: [campaign('one', { destinations: '/checkout' })] })
  openSetup(env)
  assert.equal(await env.run(), null)
  assert.deepEqual(env.counts, { source: 0, audience: 0, opens: 0 })
})

test('history is asked again when the tab was hidden during the wait, so a second tab does not repeat the campaign', async () => {
  for (const [answer, opens] of [[true, 0], [null, 0], [false, 1]]) {
    const answers = [false, answer]
    const env = environment({ shownFn: () => answers.shift() })
    const setup = openSetup(env)
    const run = env.run()
    await settled()
    env.switchTab()
    setup.close()
    await run
    assert.deepEqual(env.checks, ['one', 'one'], String(answer))
    assert.equal(env.counts.opens, opens, String(answer))
    assert.equal(env.records.length, opens, String(answer))
  }
})

test('with the real setup gate on the page the two pop-ups take turns in both orders', async () => {
  for (const [first, second] of [['setup', 'campaign'], ['campaign', 'setup']]) {
    const env = environment({ hostname: 'www.thestarters.com', pathname: '/starter-dashboard', audience: 'talent',
      rows: [campaign('friends-invite', { destinations: '/starter-dashboard', 'aud-signed-out': 'false', 'aud-starter': 'true' })] })
    const { window, body, modal } = env
    const setup = body.append(h('dialog', { 'data-setup-gate': '', 'data-modal-target': SETUP_MODAL }))
    body.append(h('meta', { name: 'starters-calls-release', content: 'live' }))
    let setupOpens = 0
    modal.list = { [SETUP_MODAL]: { el: setup } }
    modal.open = () => { setupOpens += 1; setup.open = true; setup.setAttribute('open', '') }
    window.document = { querySelector: selector => body.querySelector(selector), querySelectorAll: selector => body.querySelectorAll(selector) }
    window.$memberstackDom = { getMemberCookie: async () => 'fixture-token' }
    window.fetch = async url => ({ ok: true, json: async () => url.includes('trade-token') ? 'fixture-token' : { readiness: {} } })
    Object.assign(window, { setTimeout, clearTimeout, removeEventListener() {} })

    const start = { setup: () => createGate(window).run(), campaign: () => env.run() }
    const openNow = () => body.querySelectorAll('dialog[open]').map(el => el === setup ? 'setup' : 'campaign')
    const closeOpen = async () => {
      const el = body.querySelector('dialog[open]')
      el.open = false
      el.removeAttribute('open')
      env.emit('modal-close', { modal: el })
      await settled()
    }
    start[first]()
    await settled()
    start[second]()
    await settled()
    assert.deepEqual(openNow(), [first])
    await closeOpen()
    assert.deepEqual(openNow(), [second])
    await closeOpen()
    assert.deepEqual(openNow(), [])
    assert.deepEqual([setupOpens, env.counts.opens], [1, 1])
  }
})

test('close and nested link/button clicks record events only for the chosen dialog', async () => {
  const env = environment()
  const { el } = await env.run()
  env.emit('modal-close', { modal: h('dialog') })
  env.emit('modal-close', { modal: el })
  env.click(el, el.querySelector('span'))
  env.click(el, el.querySelector('button'))
  env.click(el, el.querySelector('p'))
  assert.deepEqual(env.records, [['one', 'shown'], ['one', 'dismissed'], ['one', 'cta'], ['one', 'cta']])
})

test('failures are silent and concurrent runs still select at most one campaign', async () => {
  for (const options of [
    { sourceFn: async () => { throw new Error('Source failed') } },
    { audienceFn: async () => { throw new Error('Member failed') } },
    { shownFn: async () => { throw new Error('History failed') } },
    { loadFn: async () => { throw new Error('Load failed') } },
    { openFn: () => { throw new Error('Open failed') } },
    { recordFn: async () => { throw new Error('Write failed') } },
  ]) {
    const env = environment(options)
    await env.run()
    assert.deepEqual(env.logs, [])
  }
  const env = environment()
  const [a, b] = await Promise.all([env.run(), env.run()])
  assert.equal(a, b)
  assert.equal(env.loads.length, 1)
  assert.deepEqual(env.records, [['one', 'shown']])
})

test('both production hosts open the chosen campaign and record it as shown', async () => {
  for (const hostname of ['www.thestarters.com', 'thestarters.com']) {
    const env = environment({ hostname, rows: [campaign('low'), campaign('high', { priority: '10' })] })
    const entry = await env.run()
    assert.deepEqual(env.loads, [{ url: '/modals', key: 'high', open: false }])
    assert.equal(entry.el.open, true)
    assert.deepEqual(env.records, [['high', 'shown']])
  }
})

test('other hosts install nothing; installation waits for the existing modal owner', () => {
  for (const hostname of ['localhost', 'other.webflow.io', 'the-starters-3-0.webflow.io.evil.test']) {
    const env = environment({ hostname })
    assert.equal(env.run, undefined)
    assert.deepEqual(env.counts, { source: 0, audience: 0, opens: 0 })
  }
  const env = environment({ readyState: 'loading', modalReady: false })
  assert.equal(env.window.lumos, undefined)
  env.window.lumos = { modal: env.modal }
  env.domReady()
  assert.equal(typeof env.run, 'function')
  const run = env.run
  env.reload()
  assert.equal(env.run, run)
})

test('shown, dismissed and CTA dispatch exact reporting details once per state', async () => {
  const env = environment({ pathname: '/offers', audience: 'brand-paid', rows: [campaign('launch', {
    destinations: '/offers', 'aud-brand-paid': 'true',
  })] })
  const received = []
  env.window.addEventListener('modal-campaign', event => received.push(event.detail))
  const { el } = await env.run()
  env.advance(1000)
  env.emit('modal-close', { modal: el })
  env.advance(1000)
  env.click(el, el.querySelector('span'))
  env.advance(1000)
  env.emit('modal-close', { modal: el })
  env.click(el, el.querySelector('button'))
  env.reload()
  await env.run()
  assert.deepEqual(JSON.parse(JSON.stringify(received)), ['shown', 'dismissed', 'cta'].map((event, index) => ({
    key: 'launch', event, audience: 'brand-paid', path: '/offers', at: new Date(today + index * 1000).toISOString(),
  })))
  assert.deepEqual(env.events.map(event => event.type), ['modal-campaign', 'modal-campaign', 'modal-campaign'])
  assert.equal(env.window.dataLayer, undefined)
  assert.equal(Object.hasOwn(env.window, 'dataLayer'), false)
})

test('an existing dataLayer receives exact reporting objects without duplicates', async () => {
  const dataLayer = [{ event: 'existing' }]
  const env = environment({ dataLayer })
  const { el } = await env.run()
  env.emit('modal-close', { modal: el })
  env.emit('modal-close', { modal: el })
  env.click(el, el.querySelector('button'))
  env.click(el, el.querySelector('span'))
  assert.equal(env.window.dataLayer, dataLayer)
  assert.deepEqual(JSON.parse(JSON.stringify(dataLayer)), [{ event: 'existing' },
    ...['shown', 'dismissed', 'cta'].map(modal_event => ({
      event: 'modal_campaign', modal_key: 'one', modal_event, audience: 'signed-out',
    })),
  ])
})

test('close controls and their descendants never record or report CTA', async () => {
  for (const tag of ['a', 'button', 'div']) {
    const env = environment({ dataLayer: [] })
    const { el } = await env.run()
    const label = h('span')
    const closer = tag === 'div'
      ? h('div', { 'data-modal-close': '' }, [h('button', {}, [label])])
      : h(tag, { 'data-modal-close': '' }, [label])
    el.append(closer)
    env.click(el, closer)
    env.click(el, label)
    assert.deepEqual(env.records, [['one', 'shown']], tag)
    assert.deepEqual(env.events.map(event => event.detail.event), ['shown'], tag)
    assert.deepEqual(env.window.dataLayer.map(event => event.modal_event), ['shown'], tag)
    env.click(el, el.querySelector('a'))
    assert.deepEqual(env.records, [['one', 'shown'], ['one', 'cta']], tag)
    assert.deepEqual(env.events.map(event => event.detail.event), ['shown', 'cta'], tag)
  }
})

test('reporting survives history failures without creating or replacing non-array dataLayer values', async () => {
  for (const dataLayer of [undefined, null, { push() { throw new Error('Not an array') } }]) {
    const env = environment({ dataLayer, recordFn: async () => { throw new Error('History unavailable') } })
    const { el } = await env.run()
    env.emit('modal-close', { modal: el })
    env.click(el, el.querySelector('button'))
    assert.deepEqual(env.events.map(event => event.detail.event), ['shown', 'dismissed', 'cta'])
    assert.equal(env.window.dataLayer, dataLayer)
    assert.deepEqual(env.logs, [])
  }
})

test('reporting failures cannot block history or the other reporting channel', async () => {
  for (const broken of ['dataLayer', 'dispatch']) {
    const dataLayer = broken === 'dataLayer' ? Object.freeze([]) : []
    const env = environment({ dataLayer })
    if (broken === 'dispatch') env.window.dispatchEvent = () => { throw new Error('Listener failed') }
    const { el } = await env.run()
    assert.equal(el.open, true)
    env.emit('modal-close', { modal: el })
    env.click(el, el.querySelector('button'))
    assert.deepEqual(env.records, [['one', 'shown'], ['one', 'dismissed'], ['one', 'cta']])
    assert.equal(broken === 'dataLayer' ? env.events.length : dataLayer.length, 3)
    assert.deepEqual(env.logs, [])
  }
})

const day = 86400000
const brandRules = { 'aud-signed-out': 'false', 'aud-brand-paid': 'true' }
const talentRules = { 'aud-signed-out': 'false', 'aud-starter': 'true' }

test('Destinations accept two lines, commas, mixed lists and published br separators', async () => {
  for (const destinations of ['/other\n/', '/other,/', ' , /other\r\n /, ', '/other<br>/', '/other<BR />/']) {
    const env = environment({ rows: [campaign('paths', { destinations })] })
    assert.equal((await env.run()).el.getAttribute('data-popup-loaded'), 'paths', destinations)
  }
})

test('new-member day boundaries are inclusive and reject old, future or unknown signup', async () => {
  for (const [createdAt, matches] of [[today, true], [today - 14 * day, true], [today - 14 * day - 1, false], [today + 1, false], [null, false]]) {
    const env = environment({ audience: 'brand-paid', rows: [campaign('new', { ...brandRules, 'new-days': '14' })], signals: { createdAt } })
    assert.equal(!!await env.run(), matches, String(createdAt))
    assert.equal(env.records.length, matches ? 1 : 0)
  }
})

test('renewal day boundaries require paid brand, a known date and empty cancellation', async () => {
  for (const [nextBillingDate, cancelAt, matches] of [
    [today, null, true], [today + 7 * day, null, true], [today + 7 * day + 1, null, false],
    [today - 1, null, false], [today, today + day, false], [null, null, false], [today, undefined, false],
  ]) {
    const env = environment({ audience: 'brand-paid', rows: [campaign('renew', { ...brandRules, 'renew-days': '7' })], signals: { nextBillingDate, cancelAt } })
    assert.equal(!!await env.run(), matches)
    assert.equal(env.records.length, matches ? 1 : 0)
  }
})

test('both date rules combine with AND and preserve the highest-priority fallback on unknown', async () => {
  const rows = [campaign('plain', { ...brandRules, priority: '1' }), campaign('both', { ...brandRules, priority: '20', 'new-days': '14', 'renew-days': '7' })]
  const env = environment({ audience: 'brand-paid', rows, signals: { createdAt: today - day, nextBillingDate: null, cancelAt: null } })
  assert.equal((await env.run()).el.getAttribute('data-popup-loaded'), 'plain')
  assert.deepEqual(env.records, [['plain', 'shown']])
  assert.deepEqual(env.signalCalls, [[]])
})

test('empty fields and ineligible or already-seen behavior rows never request signals', async () => {
  const rows = [
    campaign('plain', { ...brandRules, 'new-days': '', 'renew-days': '' }),
    campaign('other-page', { ...brandRules, 'new-days': '14', destinations: '/elsewhere' }),
    campaign('seen', { ...brandRules, 'renew-days': '7' }),
  ]
  const env = environment({ rows, audience: 'brand-paid', seen: { seen: true } })
  assert.ok(await env.run())
  assert.equal(env.signalCalls.length, 0)
})

test('behavior overrides never bypass audiences or existing destinations, dates and history', async () => {
  const params = '/?popup-as=new,renewing'
  for (const [audience, rules] of [
    ['signed-out', { 'new-days': '14' }],
    ['talent', { ...talentRules, 'renew-days': '7' }],
    ['talent', { ...talentRules, 'new-days': '14', destinations: '/elsewhere' }],
    ['talent', { ...talentRules, 'new-days': '14', end: 'November 1, 2026' }],
  ]) {
    const env = environment({ pathname: params, audience, rows: [campaign('no', rules)] })
    assert.equal(await env.run(), null)
    assert.equal(env.signalCalls.length, 0)
  }
  const seen = environment({ pathname: params, audience: 'talent', rows: [campaign('seen', { ...talentRules, 'new-days': '14' })], seen: { seen: true } })
  assert.equal(await seen.run(), null)
})

test('listed staging behavior overrides match and unlisted ones fail without requests', async () => {
  for (const [list, matches] of [['new,renewing', true], ['new', false], ['renewing', false], ['', false]]) {
    const env = environment({ pathname: '/?popup-as=' + list, audience: 'brand-paid', rows: [campaign('both', { ...brandRules, 'new-days': '14', 'renew-days': '7' })] })
    assert.equal(!!await env.run(), matches)
    assert.equal(env.signalCalls.length, 0)
  }
  for (const [audience, rules, list] of [['brand-paid', { ...brandRules, 'new-days': '14' }, 'new'], ['brand-paid', { ...brandRules, 'renew-days': '7' }, 'renewing']]) {
    assert.ok(await environment({ pathname: '/?popup-as=' + list, audience, rows: [campaign('yes', rules)] }).run())
  }
})

test('reset also asks history to clear signed-in popup history before choosing', async () => {
  let resets = 0
  const env = environment({ pathname: '/?popup-reset=1' })
  env.window.lumos.modal.history.reset = async () => { resets += 1; return true }
  assert.ok(await env.run())
  assert.equal(resets, 1)
  const plain = environment({ pathname: '/' })
  let plainResets = 0
  plain.window.lumos.modal.history.reset = async () => { plainResets += 1; return true }
  await plain.run()
  assert.equal(plainResets, 0)
})

test('reset clears only guest popup history and normal selection still runs', async () => {
  const storage = new Map([['thestarters:modal-popups', 'fixture'], ['keep', 'untouched']])
  const env = environment({ pathname: '/?popup-reset=1', storage })
  assert.equal(storage.has('thestarters:modal-popups'), false)
  assert.equal(storage.get('keep'), 'untouched')
  assert.ok(await env.run())
})

test('debug reports one matched/skipped reason per row', async () => {
  const env = environment({ pathname: '/?popup-debug=1', rows: [campaign('yes'), campaign('seen'), campaign('away', { destinations: '/elsewhere' }), campaign('wrong', { 'aud-signed-out': 'false' }), campaign('old', { end: 'November 1, 2026' }), campaign('signal', { ...brandRules, 'new-days': '14', 'aud-signed-out': 'true' })], seen: { seen: true } })
  await env.run()
  const logs = env.logs.map(args => args[0])
  assert.equal(logs.length, 6)
  for (const line of ['[popups] yes → matched', '[popups] seen → skipped: seen', '[popups] away → skipped: destination', '[popups] wrong → skipped: audience', '[popups] old → skipped: dates', '[popups] signal → skipped: audience']) assert.ok(logs.includes(line), line)
})

test('all QA helpers are inert on production and lookalike hosts', async () => {
  const pathname = '/?popup-reset=1&popup-debug=1&popup-as=new,renewing'
  for (const hostname of ['www.thestarters.com', 'thestarters.com']) {
    const storage = new Map([['thestarters:modal-popups', 'keep']])
    const env = environment({ hostname, pathname, storage })
    const entry = await env.run()
    assert.equal(entry.el.getAttribute('data-popup-loaded'), 'one')
    assert.equal(storage.get('thestarters:modal-popups'), 'keep')
    assert.deepEqual(env.logs, [])
    assert.equal(env.signalCalls.length, 0)
  }
  const storage = new Map([['thestarters:modal-popups', 'keep']])
  const lookalike = environment({ hostname: 'the-starters-3-0.webflow.io.evil.test', pathname, storage })
  assert.equal(lookalike.run, undefined)
  assert.equal(storage.get('thestarters:modal-popups'), 'keep')
  assert.deepEqual(lookalike.logs, [])
  assert.equal(lookalike.signalCalls.length, 0)
})


test('impossible behavior combinations do not read date signals', async () => {
  for (const extra of [{ 'renew-days': '7' }, { 'new-days': '-1' }, { 'new-days': '1.5' }]) {
    const env = environment({ audience: 'talent', rows: [campaign('impossible', { ...talentRules, ...extra })] })
    assert.equal(await env.run(), null)
    assert.equal(env.signalCalls.length, 0)
  }
})

test('a signup aging beyond the boundary during loading does not open or record history', async () => {
  let env
  env = environment({ audience: 'brand-paid', rows: [campaign('edge', { ...brandRules, 'new-days': '14' })],
    signals: { createdAt: today - 14 * day }, loadFn() { env.advance(1); return { el: h('dialog'), open() { throw new Error('Must stay closed') } } } })
  assert.equal(await env.run(), null)
  assert.equal(env.records.length, 0)
})


test('the real audience, plan-date and picker modules share one member lookup', async () => {
  const matrix = fs.readFileSync(path.join(__dirname, '../../v3/ACCESS-MATRIX.md'), 'utf8')
  const planId = matrix.match(/^\| `(pln_[^`]+)` \| `brand-paid` \|/m)[1]
  const realMember = { id: 'member-fixture', createdAt: new Date(today - day).toISOString(),
    planConnections: [{ active: true, status: 'ACTIVE', planId, payment: { nextBillingDate: (today + 7 * day) / 1000 } }] }
  const env = environment({ realMember, rows: [campaign('real', { ...brandRules, 'new-days': '14', 'renew-days': '7' })] })
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
  const before = env.memberReads.length
  const entry = await env.run()
  assert.equal(entry.el.getAttribute('data-popup-loaded'), 'real')
  assert.equal(env.memberReads.length, before + 1)
  assert.deepEqual(env.records, [['real', 'shown']])
  const values = await env.modal.signals()
  assert.equal(values.createdAt, today - day)
  assert.equal(values.nextBillingDate, today + 7 * day)
  assert.equal(values.cancelAt, null)
  assert.equal(env.memberReads.length, before + 1)
})


test('popup-as cannot override date rules on production', async () => {
  const storage = new Map([['thestarters:modal-popups', 'keep']])
  const env = environment({ hostname: 'www.thestarters.com',
    pathname: '/?popup-reset=1&popup-debug=1&popup-as=new', storage,
    audience: 'brand-paid', rows: [campaign('old-member', { ...brandRules, 'new-days': '14' })], signals: { createdAt: today - 100 * day } })
  assert.equal(await env.run(), null)
  assert.equal(storage.get('thestarters:modal-popups'), 'keep')
  assert.equal(env.logs.length, 0)
  assert.equal(env.signalCalls.length, 1)
})

test('min-age day boundary is inclusive and rejects young, future or unknown signup', async () => {
  for (const [createdAt, matches] of [[today - 14 * day, true], [today - 14 * day + 1, false], [today, false], [today + 1, false], [null, false]]) {
    const env = environment({ audience: 'brand-free', rows: [campaign('established', { 'aud-signed-out': 'false', 'aud-brand-free': 'true', 'min-age-days': '14' })], signals: { createdAt } })
    assert.equal(!!await env.run(), matches, String(createdAt))
    assert.equal(env.records.length, matches ? 1 : 0)
    assert.equal(env.signalCalls.length, 1)
  }
})

test('new-days with min-age-days shows only inside the account-age range', async () => {
  for (const [age, matches] of [[10, true], [3, false], [40, false]]) {
    const env = environment({ audience: 'brand-paid', rows: [campaign('range', { ...brandRules, 'new-days': '30', 'min-age-days': '7' })], signals: { createdAt: today - age * day } })
    assert.equal(!!await env.run(), matches, String(age))
    assert.deepEqual(env.records, matches ? [['range', 'shown']] : [])
  }
})

test('invalid or signed-out min-age-days rows are skipped without reading signals', async () => {
  for (const [audience, rules] of [
    ['brand-paid', { ...brandRules, 'min-age-days': '-1' }],
    ['brand-paid', { ...brandRules, 'min-age-days': '1.5' }],
    ['signed-out', { 'min-age-days': '7' }],
  ]) {
    const env = environment({ audience, rows: [campaign('no', rules)], signals: { createdAt: today - 100 * day } })
    assert.equal(await env.run(), null)
    assert.equal(env.records.length, 0)
    assert.equal(env.signalCalls.length, 0)
  }
  const debug = environment({ pathname: '/?popup-debug=1', audience: 'brand-paid', rows: [campaign('bad', { ...brandRules, 'min-age-days': '1.5' }), campaign('old', { ...brandRules, 'min-age-days': '7' })], signals: { createdAt: today - 7 * day } })
  await debug.run()
  assert.deepEqual(debug.logs.map(args => args[0]).sort(), ['[popups] bad → skipped: min-age-days', '[popups] old → matched'])
})

test('staging popup-as=established matches min-age rows without signals and new alone does not', async () => {
  for (const [list, matches] of [['established', true], ['new', false], ['new,renewing', false]]) {
    const env = environment({ pathname: '/?popup-as=' + list, audience: 'brand-paid', rows: [campaign('established', { ...brandRules, 'min-age-days': '7' })] })
    assert.equal(!!await env.run(), matches, list)
    assert.equal(env.records.length, matches ? 1 : 0)
    assert.equal(env.signalCalls.length, 0)
  }
})

test('popup-as=established cannot override min-age on production', async () => {
  const env = environment({ hostname: 'www.thestarters.com', pathname: '/?popup-as=established',
    audience: 'brand-paid', rows: [campaign('established', { ...brandRules, 'min-age-days': '7' })], signals: { createdAt: today - day } })
  assert.equal(await env.run(), null)
  assert.equal(env.records.length, 0)
  assert.equal(env.signalCalls.length, 1)
})

test('pop-up links to other sites open in a new tab and site links stay in place', async () => {
  const links = {
    calendly: h('a', { href: 'https://calendly.com/jai-dolwani/30-minute-chat' }),
    noReferrer: h('a', { href: 'https://example.com/', rel: 'noreferrer' }),
    alreadyProtected: h('a', { href: 'https://example.org/', rel: 'nofollow noopener' }),
    relative: h('a', { href: '/hire/hudson' }),
    absolute: h('a', { href: 'https://www.thestarters.com/bfcm-pitcrew' }),
    apex: h('a', { href: 'https://thestarters.com/why-us' }),
    anchor: h('a', { href: '#join' }),
    email: h('a', { href: 'mailto:hello@example.com' }),
  }
  const env = environment({
    loadFn() {
      const el = h('dialog', {}, Object.values(links))
      return { el, open() { el.open = true } }
    },
  })
  await env.run()
  const targets = Object.fromEntries(Object.entries(links).map(([name, link]) =>
    [name, [link.getAttribute('target'), link.getAttribute('rel')]]))
  assert.deepEqual(targets, {
    calendly: ['_blank', 'noopener'],
    noReferrer: ['_blank', 'noreferrer noopener'],
    alreadyProtected: ['_blank', 'nofollow noopener'],
    relative: [null, null],
    absolute: [null, null],
    apex: [null, null],
    anchor: [null, null],
    email: [null, null],
  })
})

// Friends of The Starters invite: rows with data-popup-skip-affiliates="true" skip members who
// already joined, as aff-api /me (our own affiliate server) reports.
const AFF_API = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
function affiliateEnv({ status = 'none', ok = true, fail = false, rows, seen, ...rest } = {}) {
  const calls = []
  const memberstack = {
    async getCurrentMember() { return { data: { id: 'mem_sb_maya1' } } },
    async getMemberCookie() { return 'ms-token' },
  }
  const fetchFn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    if (fail) throw new Error('offline')
    return { ok, json: async () => ({ ok: true, status }) }
  }
  const env = environment({
    audience: 'talent',
    rows: rows || [
      campaign('friends-invite', { 'aud-starter': 'true', priority: '10', 'skip-affiliates': 'true' }),
      campaign('other', { 'aud-starter': 'true', priority: '1' }),
    ],
    seen, memberstack, fetchFn, ...rest,
  })
  return { env, calls }
}

test('a Starter who has not joined sees the invite; the server is asked once with the member token', async () => {
  const { env, calls } = affiliateEnv({ status: 'none' })
  await env.run()
  assert.equal(env.loads[0].key, 'friends-invite')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, AFF_API + '/me?forceFunctionRegion=ap-southeast-1')
  assert.deepEqual(calls[0].body, { member_token: 'ms-token' })
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.credentials, 'omit')
  assert.equal(calls[0].init.headers['content-type'], 'text/plain;charset=UTF-8')
  assert.equal(env.storage.size, 0)
})

test('a Starter who already joined gets the next row instead, and is remembered in this browser', async () => {
  for (const status of ['ready', 'pending', 'suspended', 'needs_review']) {
    const { env, calls } = affiliateEnv({ status })
    await env.run()
    assert.equal(env.loads[0].key, 'other', status)
    assert.equal(env.storage.get('thestarters:aff-joined:mem_sb_maya1'), '1', status)
    assert.equal(calls.length, 1)
  }
})

test('a remembered member is not asked again', async () => {
  const { env, calls } = affiliateEnv({ status: 'none', storage: new Map([['thestarters:aff-joined:mem_sb_maya1', '1']]) })
  await env.run()
  assert.equal(env.loads[0].key, 'other')
  assert.equal(calls.length, 0)
})

test('a failed, refused or unexpected answer skips the invite for this page view only', async () => {
  for (const options of [{ fail: true }, { ok: false }, { status: 'something-new' }, { status: 'not_eligible' }]) {
    const { env } = affiliateEnv(options)
    await env.run()
    assert.equal(env.loads[0].key, 'other', JSON.stringify(options))
    assert.equal(env.storage.size, 0, JSON.stringify(options))
  }
})

test('rows without the flag, signed-out visitors and seen invites never ask the server', async () => {
  const plain = affiliateEnv({ rows: [campaign('other', { 'aud-starter': 'true' })] })
  await plain.env.run()
  assert.equal(plain.env.loads[0].key, 'other')
  assert.equal(plain.calls.length, 0)

  const signedOut = affiliateEnv({ audience: 'signed-out', rows: [campaign('friends-invite', { 'skip-affiliates': 'true' })] })
  await signedOut.env.run()
  assert.equal(signedOut.env.loads[0].key, 'friends-invite')
  assert.equal(signedOut.calls.length, 0)

  const seen = affiliateEnv({ seen: { 'friends-invite': true } })
  await seen.env.run()
  assert.equal(seen.env.loads[0].key, 'other')
  assert.equal(seen.calls.length, 0)
})

test('the server address can be pointed at staging with an https STARTERS_AFF_API_BASE only', async () => {
  const staging = affiliateEnv({ affBase: 'https://branch.supabase.co/functions/v1/aff-api/' })
  await staging.env.run()
  assert.equal(staging.calls[0].url, 'https://branch.supabase.co/functions/v1/aff-api/me?forceFunctionRegion=ap-southeast-1')
  const bad = affiliateEnv({ affBase: 'http://evil.example/aff-api' })
  await bad.env.run()
  assert.equal(bad.calls[0].url, AFF_API + '/me?forceFunctionRegion=ap-southeast-1')
})

test('?popup-as= decides the affiliate rule on staging without asking the server', async () => {
  const joined = affiliateEnv({ pathname: '/?popup-as=affiliate' })
  await joined.env.run()
  assert.equal(joined.env.loads[0].key, 'other')
  assert.equal(joined.calls.length, 0)

  const notJoined = affiliateEnv({ pathname: '/?popup-as=new' })
  await notJoined.env.run()
  assert.equal(notJoined.env.loads[0].key, 'friends-invite')
  assert.equal(notJoined.calls.length, 0)

  const production = affiliateEnv({ hostname: 'www.thestarters.com', pathname: '/?popup-as=affiliate', status: 'none' })
  await production.env.run()
  assert.equal(production.env.loads[0].key, 'friends-invite')
  assert.equal(production.calls.length, 1)
})
