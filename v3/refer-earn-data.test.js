const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(require.resolve('./refer-earn-data.js'), 'utf8')
const API = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
const STAGING_API = 'https://xtxhdrjmjxqhcljkflas.supabase.co/functions/v1/aff-api'
const PIN = '?forceFunctionRegion=ap-southeast-1'

/** Values made inside the script's sandbox have its own prototypes, so compare plain copies. */
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual ?? null)), expected, message)

/**
 * Runs the script with a fake fetch that answers by route and records each call. With no
 * window.ReferEarn it only exposes its functions; pass opts.R to run it as the page does.
 */
function load(answers = {}, opts = {}) {
    const calls = []
    const window = {
        location: { hostname: 'the-starters-3-0.webflow.io', pathname: '/refer-earn', search: '' },
        fetch: async (url, init) => {
            calls.push({ url, body: JSON.parse(init.body) })
            const route = url.split('?')[0].slice(url.split('?')[0].lastIndexOf('/') + 1)
            const answer = answers[route] || { status: 404, body: { ok: false, error: 'not_found' } }
            if (answer.throws) throw new Error('offline')
            return { status: answer.status, json: async () => answer.body }
        },
    }
    window.window = window
    if (opts.globalBase !== undefined) window.STARTERS_AFF_API_BASE = opts.globalBase
    if (opts.R) window.ReferEarn = opts.R
    if (opts.memberstack) window.$memberstackDom = opts.memberstack
    const document = {
        readyState: 'complete',
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
    }
    vm.runInNewContext(source, { window, document, console, setTimeout, Promise, Date, JSON, encodeURIComponent, Math, isNaN, isFinite })
    return { api: window.StartersReferEarnData, calls, window }
}

/** A stand-in for the page's window.ReferEarn after the Member data embed: records each flush. */
function pageR(D = 'live') {
    const R = { D, flushes: [] }
    R.flush = () => R.flushes.push({ D: R.D, CODE: R.CODE, LINK: R.LINK, DATA: R.DATA })
    return R
}

const signedIn = (token = 'ms-token') => ({
    getCurrentMember: async () => ({ data: { id: 'mem_sb_maya1' } }),
    getMemberCookie: async () => token,
})
const signedOut = { getCurrentMember: async () => ({ data: null }), getMemberCookie: async () => null }

const RULES = { rewardCents: 30000, holdDays: 30, payoutDay: 15, bonusTiers: [], tierWindow: 'lifetime' }
const JOIN_READY = {
    status: 200,
    body: {
        ok: true,
        status: 'ready',
        code: 'MAYA',
        link: 'https://www.thestarters.com/?via=maya',
        discount: { amountOffCents: 10000, percentOff: null, duration: 'once' },
        rules: RULES,
    },
}
const STATS_BODY = {
    ok: true,
    status: 'ready',
    referrals: [
        { name: 'Glow Skincare', status: 'in_trial', signedUpAt: '2026-12-07T12:00:00Z', countedAt: null, endedAt: null, dueAt: null, amountCents: null },
        { name: 'Northside Coffee', status: 'counted', signedUpAt: '2026-11-01T12:00:00Z', countedAt: '2026-11-28T12:00:00Z', endedAt: null, dueAt: '2026-12-28T12:00:00Z', amountCents: 30000 },
        { name: 'Atlas Running', status: 'paid', signedUpAt: '2026-10-01T12:00:00Z', countedAt: '2026-10-08T12:00:00Z', endedAt: null, dueAt: '2026-11-07T12:00:00Z', amountCents: 30000 },
        { name: 'Pixel Pet Co', status: 'didnt_continue', signedUpAt: '2026-11-20T12:00:00Z', countedAt: null, endedAt: '2026-11-24T12:00:00Z', dueAt: null, amountCents: null },
    ],
    totals: { earnedCents: 85000, paidCents: 30000, rewards: 2, bonuses: 1 },
    tiers: {
        window: 'lifetime',
        counted: 2,
        milestones: [
            { referrals: 1, bonusCents: 25000, prize: null, reached: true, remaining: 0, bonusStatus: 'counted' },
            { referrals: 5, bonusCents: 50000, prize: null, reached: false, remaining: 3, bonusStatus: null },
            { referrals: 20, bonusCents: 200000, prize: 'a MacBook Pro', reached: false, remaining: 18, bonusStatus: null },
        ],
    },
}
const STATS_READY = { status: 200, body: STATS_BODY }
/** Payouts as /stats sends them, newest first. STATS_BODY has none, like a backend from before them. */
const PAYOUTS = [
    { paidAt: '2026-12-22T12:00:00.000Z', amountCents: 30000, method: 'stripe', status: 'paid' },
    { paidAt: '2026-12-15T12:00:00.000Z', amountCents: 125050, method: 'paypal', status: 'paid' },
    { paidAt: '2025-11-15T12:00:00.000Z', amountCents: 60000, method: 'paypal', status: 'paid' },
]
const NOW = new Date('2026-12-09T12:00:00Z')

test('talks to the staging function when the site sets an https address, else production', () => {
    assert.equal(load().api.apiBase(), API)
    assert.equal(load({}, { globalBase: STAGING_API + '/' }).api.apiBase(), STAGING_API)
    assert.equal(load({}, { globalBase: 'http://evil.example/aff-api' }).api.apiBase(), API)
    assert.equal(load().api.endpoint(API, 'stats'), API + '/stats' + PIN)
    assert.equal(load().api.endpoint('http://localhost:54321/functions/v1/aff-api', 'stats'), 'http://localhost:54321/functions/v1/aff-api/stats')
})

test('each referred Brand gets the row the earnings list draws', () => {
    const { api } = load()
    const row = (over) => api.referralRow({ name: 'Glow Skincare', signedUpAt: '2026-12-07T12:00:00Z', countedAt: null, dueAt: null, amountCents: null, ...over }, RULES, NOW)

    same(row({ status: 'in_trial' }), { name: 'Glow Skincare', sub: 'Trial ends in 5 days', status: 'trial', date: 'Signed up 7 Dec', amt: '$300' })
    assert.equal(row({ status: 'in_trial', signedUpAt: '2026-12-03T12:00:00Z' }).sub, 'Trial ends tomorrow')
    assert.equal(row({ status: 'in_trial', signedUpAt: '2026-11-20T12:00:00Z' }).sub, 'Trial over, waiting for their first payment')

    same(row({ status: 'counted', countedAt: '2026-11-28T12:00:00Z', dueAt: '2026-12-28T12:00:00Z', amountCents: 30000 }), {
        name: 'Glow Skincare',
        sub: 'Stayed past the trial. Will be paid on 15 Jan.',
        status: 'counted',
        date: 'Counted 28 Nov',
        amt: '$300',
    })
    const imported = row({ status: 'counted', countedAt: '2026-11-28T12:00:00Z' })
    assert.deepEqual([imported.sub, imported.amt], ['Stayed past the trial.', '—'], 'no reward on record: no date or amount made up')

    same(row({ status: 'paid', countedAt: '2026-10-08T12:00:00Z', amountCents: 30000 }), { name: 'Glow Skincare', sub: 'Paid out', status: 'paid', date: 'Counted 8 Oct', amt: '$300' })
    same(row({ status: 'didnt_continue' }), { name: 'Glow Skincare', sub: 'Cancelled during the trial', status: 'out', date: 'Signed up 7 Dec', amt: '$0' })
    assert.equal(row({ status: 'didnt_continue', countedAt: '2026-11-28T12:00:00Z' }).sub, 'Cancelled after the trial')
    assert.equal(row({ status: 'didnt_continue', countedAt: '2026-11-28T12:00:00Z' }).date, 'Signed up 7 Dec', 'only counted and paid rows show the counted date')
    same(row({ status: 'not_counted' }), { name: 'Glow Skincare', sub: 'Already a member before your code', status: 'out', date: 'Signed up 7 Dec', amt: '$0' })
    assert.equal(row({ status: 'counted', name: null }).name, 'A Brand')
    assert.equal(row({ status: 'something_new' }).status, 'out', 'an unknown status never reaches the page as is')
})

test('counted Brands show upcoming payouts through the end of the local payout day', () => {
    const { api } = load()
    const row = { status: 'counted', dueAt: '2027-01-12T12:00:00', amountCents: 30000 }
    const sub = (day, over) => api.referralRow({ ...row, ...over }, RULES, new Date(2027, 0, day, 23, 59)).sub
    assert.equal(sub(14), 'Stayed past the trial. Will be paid on 15 Jan.')
    assert.equal(sub(15), 'Stayed past the trial. Will be paid on 15 Jan.')
    assert.equal(sub(16), 'Stayed past the trial.')
    assert.equal(sub(14, { dueAt: null }), 'Stayed past the trial.')
    assert.equal(sub(14, { amountCents: null }), 'Stayed past the trial.')
    assert.equal(sub(14, { status: 'paid' }), 'Paid out')
})

test('each payout gets the row the payout history draws: date, method, paid and amount', () => {
    const { api } = load()
    same(api.payoutRows(PAYOUTS), [
        { name: '22 Dec 2026', sub: 'Stripe', status: 'paid', amt: '$300' },
        { name: '15 Dec 2026', sub: 'PayPal', status: 'paid', amt: '$1,250.50' },
        { name: '15 Nov 2025', sub: 'PayPal', status: 'paid', amt: '$600' },
    ])
    same(api.payoutRows([{ paidAt: null, amountCents: null, method: 'something_new', status: 'paid' }]), [{ name: 'Payout', sub: '', status: 'paid', amt: '—' }], 'nothing made up')

    const odd = ['failed', 'voided', 'something_new', undefined].map((status) => ({ ...PAYOUTS[0], status }))
    same(api.payoutRows([...odd, null]), [], 'only paid payouts: the page shows a status it does not know as "Scheduled"')
})

test('the totals panel: earned, the next bonus, pending, paid and every tier', () => {
    const { api } = load()
    same(api.statsFor(STATS_BODY, RULES), {
        total: '$850',
        brands: 2,
        counted: 2,
        next: 5,
        bonus: '+$500',
        pending: '$550',
        inTrial: 1,
        paid: '$300',
        nextPay: '15 Jan',
        tiers: [
            [1, '+$250'],
            [5, '+$500'],
            [20, '+$2,000 and a MacBook Pro'],
        ],
    })

    const allReached = api.statsFor({ referrals: [], totals: { earnedCents: 25000, paidCents: 0, rewards: 0, bonuses: 1 }, tiers: { counted: 1, milestones: [{ referrals: 1, bonusCents: 25000, reached: true }] } }, RULES)
    assert.deepEqual([allReached.next, allReached.bonus, allReached.nextPay], [0, '', null], 'every tier reached: the bonus bar is left out')

    const nothing = api.statsFor(null, null)
    same(nothing, { total: '$0', brands: 0, counted: 0, next: 0, bonus: '', pending: '$0', inTrial: 0, paid: '$0', nextPay: null, tiers: [] })

    const prizeOnly = api.statsFor({ referrals: [], totals: {}, tiers: { counted: 0, milestones: [{ referrals: 3, bonusCents: 0, prize: 'a tote bag', reached: false }] } }, RULES)
    assert.deepEqual([prizeOnly.bonus, prizeOnly.tiers[0][1]], ['a tote bag', 'a tote bag'])
})

test('fills the reward, hold and payout timing into the page text, and leaves the blanks', () => {
    const { api } = load()
    assert.equal(
        api.fillText('You earn $[amount] once they stay past the 7-day trial. We send it to your payout account within [X] days.', RULES),
        'You earn $300 once they stay past the 7-day trial. We send it to your payout account after a 30-day hold.',
    )
    assert.equal(
        api.fillText('A Brand counts once it stays past the 7-day trial. Commissions are paid [payout timing from Program rules].', RULES),
        'A Brand counts once it stays past the 7-day trial. Commissions are paid on the 15th of each month, once the 30-day hold ends.',
    )
    assert.equal(api.fillText('Hi [name], hiring for [Brand name]?', RULES), 'Hi [name], hiring for [Brand name]?')
    assert.equal(api.fillText('You earn $[amount]', null), 'You earn $[amount]', 'no rules: the placeholder stays')
    assert.equal(api.payoutTiming({ payoutDay: 1, holdDays: 0 }), 'on the 1st of each month')
    assert.equal(api.payoutTiming({}), 'once a month')
})

test('maps each /join answer to a page state', () => {
    const { api } = load()
    const state = (status, body) => api.joinState({ status, reply: body })
    assert.equal(state(200, JOIN_READY.body), 'ready')
    assert.equal(state(200, { ok: true, status: 'ready', code: null }), 'no-code')
    assert.equal(state(200, { ok: true, status: 'none' }), 'not-joined')
    assert.equal(state(200, { ok: true, status: 'not_eligible' }), 'not-eligible')
    assert.equal(state(200, { ok: true, status: 'pending' }), 'pending')
    assert.equal(state(200, { ok: true, status: 'needs_review' }), 'pending')
    assert.equal(state(200, { ok: true, status: 'suspended' }), 'suspended')
    assert.equal(state(401, { ok: false, error: 'invalid_member' }), 'signed-out')
    assert.equal(state(502, { ok: false, error: 'code_unavailable' }), 'no-code')
    assert.equal(state(429, { ok: false, error: 'rate_limited' }), 'error')
    assert.equal(state(500, null), 'error')
    for (const name of ['not-joined', 'not-eligible', 'pending', 'suspended', 'no-code']) assert.ok(api.NOTES[name].title, name + ' has its own note')
})

test('loads the code with the member token, then the referrals', async () => {
    const { api, calls } = load({ join: JOIN_READY, stats: STATS_READY })
    const result = await api.load({ base: API, memberstack: signedIn('tok-1') })
    assert.equal(result.state, 'ready')
    assert.equal(result.join.code, 'MAYA')
    assert.equal(result.stats.referrals.length, 4)
    same(
        calls.map((c) => [c.url, c.body]),
        [
            [API + '/join' + PIN, { member_token: 'tok-1', auto: true, from: 'refer-earn' }],
            [API + '/stats' + PIN, { member_token: 'tok-1' }],
        ],
    )
})

test('asks nothing when signed out, and does not ask for referrals without a code', async () => {
    const out = load({ join: JOIN_READY })
    assert.equal((await out.api.load({ base: API, memberstack: signedOut })).state, 'signed-out')
    assert.equal((await out.api.load({ base: API, memberstack: null })).state, 'signed-out')
    assert.equal(out.calls.length, 0)

    const brand = load({ join: { status: 200, body: { ok: true, status: 'not_eligible' } } })
    assert.equal((await brand.api.load({ base: API, memberstack: signedIn() })).state, 'not-eligible')
    assert.deepEqual(brand.calls.map((c) => c.url), [API + '/join' + PIN])

    const offline = load({ join: { throws: true } })
    assert.equal((await offline.api.load({ base: API, memberstack: signedIn() })).state, 'error')

    const statsDown = load({ join: JOIN_READY, stats: { status: 429, body: { ok: false, error: 'rate_limited' } } })
    const partial = await statsDown.api.load({ base: API, memberstack: signedIn() })
    assert.deepEqual([partial.state, partial.stats], ['ready', null], 'the code still shows when /stats fails')
})

test('hands the page its code, link and data in the shape the section embeds read', () => {
    const { api } = load()
    const R = pageR()
    const todo = api.apply(R, { state: 'ready', join: JOIN_READY.body, stats: STATS_BODY }, NOW)
    assert.equal(R.CODE, 'MAYA')
    assert.equal(R.LINK, 'thestarters.com/?via=maya', 'the page adds https:// itself; thestarters.com redirects to www')
    assert.equal(R.D, 'live')
    same(Object.keys(R.DATA).sort(), ['payouts', 'referrals', 'stats'])
    same(R.DATA.payouts, [])
    same(Object.keys(R.DATA.referrals[0]).sort(), ['amt', 'date', 'name', 'status', 'sub'])
    same(Object.keys(R.DATA.stats).sort(), ['bonus', 'brands', 'counted', 'inTrial', 'next', 'nextPay', 'paid', 'pending', 'tiers', 'total'])
    same(
        R.DATA.referrals.map((r) => r.status),
        ['trial', 'counted', 'paid', 'out'],
    )
    same(todo, { note: null, earningsFailed: false, rules: RULES })

    const fresh = pageR()
    api.apply(fresh, { state: 'ready', join: JOIN_READY.body, stats: { ...STATS_BODY, referrals: [] } }, NOW)
    assert.equal(fresh.D, 'empty', 'no Brands yet: the page shows its empty state')

    const noStats = pageR()
    const partial = api.apply(noStats, { state: 'ready', join: JOIN_READY.body, stats: null }, NOW)
    assert.deepEqual([noStats.D, noStats.CODE, partial.earningsFailed], ['live', 'MAYA', true], 'code shows; earnings get their own note')

    const paused = pageR()
    same(api.apply(paused, { state: 'suspended', join: null, stats: null }, NOW), { note: 'suspended', earningsFailed: false, rules: null })
    assert.deepEqual([paused.D, paused.DATA, paused.CODE], ['error', null, undefined], 'no code: the design sample never shows as theirs')
})

test('the Page states embed gets the account note for its announcement, or falls back on a load error', () => {
    const { api } = load()
    for (const state of ['not-joined', 'not-eligible', 'pending', 'suspended', 'no-code', 'error']) {
        const R = pageR()
        api.apply(R, { state }, NOW)
        const note = api.NOTES[state]
        assert.equal(R.accountMessage, note ? note.title + ' ' + note.text : undefined, state)
    }
})

test('payout history: the payouts from /stats in their order, and an empty list when there are none', async () => {
    const { api } = load()
    const payouts = (stats) => {
        const R = pageR()
        api.apply(R, { state: 'ready', join: JOIN_READY.body, stats }, NOW)
        return R.DATA.payouts
    }
    same(
        payouts({ ...STATS_BODY, payouts: PAYOUTS }).map((p) => p.name),
        ['22 Dec 2026', '15 Dec 2026', '15 Nov 2025'],
    )
    // The page says "No payouts yet" for an empty list, and breaks on anything that is not a list.
    same(payouts({ ...STATS_BODY, payouts: [] }), [], 'not paid yet')
    same(payouts(STATS_BODY), [], 'a backend that does not send payouts')
    same(payouts({ ...STATS_BODY, payouts: null }), [])
    same(payouts({ ...STATS_BODY, payouts: 'none' }), [])
    same(payouts(null), [], '/stats failed')

    const R = pageR()
    load({ join: JOIN_READY, stats: { status: 200, body: { ...STATS_BODY, payouts: PAYOUTS.slice(0, 1) } } }, { R, memberstack: signedIn() })
    await new Promise((resolve) => setTimeout(resolve, 20))
    same(R.flushes[0].DATA.payouts, [{ name: '22 Dec 2026', sub: 'Stripe', status: 'paid', amt: '$300' }], 'on the page itself')
})

test('on the page: loads, fills window.ReferEarn, then lets the sections draw once', async () => {
    const R = pageR()
    const { calls } = load({ join: JOIN_READY, stats: STATS_READY }, { R, memberstack: signedIn('tok-9'), globalBase: STAGING_API })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(R.flushes.length, 1)
    assert.equal(R.flushes[0].CODE, 'MAYA')
    assert.equal(R.flushes[0].D, 'live')
    assert.equal(R.flushes[0].DATA.stats.total, '$850')
    same(calls.map((c) => c.url), [STAGING_API + '/join' + PIN, STAGING_API + '/stats' + PIN])
})

test('on the page: demo states draw straight away with no calls, and failures show the error state', async () => {
    const demo = pageR('demo')
    const quiet = load({ join: JOIN_READY }, { R: demo, memberstack: signedIn() })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual([demo.flushes.length, quiet.calls.length], [1, 0])

    const failing = pageR()
    load({ join: { status: 500, body: null } }, { R: failing, memberstack: signedIn() })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(failing.flushes.length, 1)
    assert.deepEqual([failing.flushes[0].D, failing.flushes[0].DATA], ['error', null])
})

/* ----------------------------- joining on the page ----------------------------- */

/** A small stand-in for the DOM the not-joined note uses: classes, children, before, replaceWith, cloneNode. */
class El {
    constructor(tag, className = '') {
        this.tagName = tag.toUpperCase()
        this.className = className
        this.children = []
        this.parentNode = null
        this.textContent = ''
        this.attrs = {}
        this.listeners = {}
        this.style = {
            setProperty(name, value, priority) {
                this[name] = { value, priority }
            },
        }
        this.disabled = false
        this.checked = false
        this.type = ''
        this.id = ''
        this.hidden = false
        this.value = ''
    }
    get classList() {
        return {
            contains: (name) => this.className.split(/\s+/).includes(name),
            remove: (name) => { this.className = this.className.split(/\s+/).filter((c) => c !== name).join(' ') },
        }
    }
    appendChild(child) {
        child.parentNode = this
        this.children.push(child)
        return child
    }
    before(node) {
        const siblings = this.parentNode.children
        node.parentNode = this.parentNode
        siblings.splice(siblings.indexOf(this), 0, node)
    }
    replaceWith(node) {
        const siblings = this.parentNode.children
        node.parentNode = this.parentNode
        siblings.splice(siblings.indexOf(this), 1, node)
        this.parentNode = null
    }
    remove() {
        if (!this.parentNode) return
        const siblings = this.parentNode.children
        siblings.splice(siblings.indexOf(this), 1)
        this.parentNode = null
    }
    cloneNode() {
        const copy = new El(this.tagName, this.className)
        copy.textContent = this.textContent
        copy.attrs = { ...this.attrs }
        this.children.forEach((child) => copy.appendChild(child.cloneNode(true)))
        return copy
    }
    setAttribute(name, value) {
        this.attrs[name] = String(value)
    }
    removeAttribute(name) {
        delete this.attrs[name]
    }
    getAttribute(name) {
        return name in this.attrs ? this.attrs[name] : null
    }
    hasAttribute(name) {
        return name in this.attrs
    }
    addEventListener(type, fn) {
        ;(this.listeners[type] = this.listeners[type] || []).push(fn)
    }
    async fire(type) {
        for (const fn of this.listeners[type] || []) await fn({ type, preventDefault() {} })
    }
    all() {
        return this.children.flatMap((child) => [child, ...child.all()])
    }
    matches(selector) {
        const attr = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/)
        if (attr) return this.hasAttribute(attr[1]) && (attr[2] === undefined || this.attrs[attr[1]] === attr[2])
        return selector.startsWith('.') ? this.classList.contains(selector.slice(1)) : this.tagName === selector.toUpperCase()
    }
    querySelector(selector) {
        return this.all().find((el) => el.matches(selector)) || null
    }
    text() {
        return [this.textContent, ...this.children.map((child) => child.text())].join(' ').replace(/\s+/g, ' ').trim()
    }
    /** The text a visitor sees: hidden elements and everything inside them are left out. */
    shown() {
        if (this.hidden) return ''
        return [this.textContent, ...this.children.map((child) => child.shown())].join(' ').replace(/\s+/g, ' ').trim()
    }
}

/** The code card with the note the page's state embed adds: title, text and a Try again that reloads. */
const SMALL_BUTTON = 'w-variant-27ed3d18-8cbb-ccab-ea95-dfb46e9fe071'

function codeCardNote(reloads) {
    const card = new El('div', 'refer-earn_code-card')
    const box = card.appendChild(new El('div', 'refer-earn_error'))
    box.appendChild(new El('b')).textContent = 'We couldn’t load your code.'
    box.appendChild(new El('p')).textContent = 'Try again in a moment.'
    const wrap = box.appendChild(new El('div', 'button_main-wrap'))
    wrap.setAttribute('data-button-style', 'secondary')
    const clickable = wrap.appendChild(new El('div', 'clickable_wrap'))
    clickable.appendChild(new El('button', 'clickable_btn')).addEventListener('click', () => reloads.push('page Try again'))
    const element = wrap.appendChild(new El('div', 'button_main-element ' + SMALL_BUTTON))
    element.appendChild(new El('div', 'button_main-text')).textContent = 'Try again'
    return { card, box }
}

/** Runs the script as the page does, with a not-joined first answer; returns the note box and every call. */
async function notJoinedPage(joinAnswers) {
    const reloads = []
    const { card, box } = codeCardNote(reloads)
    const answers = [{ status: 200, body: { ok: true, status: 'none', rules: RULES } }, ...joinAnswers]
    const calls = []
    const window = {
        location: { hostname: 'the-starters-3-0.webflow.io', pathname: '/refer-earn', search: '', reload: () => reloads.push('reload') },
        fetch: async (url, init) => {
            calls.push({ url, body: JSON.parse(init.body) })
            const answer = answers.shift() || { status: 500, body: null }
            if (answer.throws) throw new Error('offline')
            return { status: answer.status, json: async () => answer.body }
        },
        ReferEarn: pageR(),
        $memberstackDom: signedIn('tok-7'),
    }
    window.window = window
    const document = {
        readyState: 'complete',
        querySelector: () => null,
        querySelectorAll: (selector) => (selector === '.refer-earn_error' ? [box] : []),
        createElement: (tag) => new El(tag),
        addEventListener() {},
    }
    vm.runInNewContext(source, { window, document, console, setTimeout, Promise, Date, JSON, encodeURIComponent, Math, isNaN, isFinite })
    await new Promise((resolve) => setTimeout(resolve, 30))
    const button = () => box.querySelector('.clickable_btn')
    const checkbox = () => box.querySelector('input')
    return { box, card, calls, reloads, button, checkbox, R: window.ReferEarn }
}

test('the terms checkbox overrides the site’s important input reset', async () => {
    const page = await notJoinedPage([])
    const check = page.checkbox()
    assert.equal(check.type, 'checkbox')
    assert.deepEqual(check.style.appearance, { value: 'auto', priority: 'important' })
    assert.deepEqual(check.style.height, { value: '18px', priority: 'important' })
})

test('not joined: the note offers the terms box and Get my code, not a link to a page that does not exist', async () => {
    const { api } = load()
    assert.equal(api.NOTES['not-joined'].join, true)
    assert.equal(api.NOTES['not-joined'].link, undefined)
    assert.doesNotMatch(source, /['"]\/friends['"]/, 'no link to /friends (404 on staging and www)')

    const page = await notJoinedPage([])
    assert.match(page.box.text(), /You haven’t joined Refer & Earn yet/)
    assert.match(page.box.text(), /I agree to the Friends of The Starters terms/)
    assert.equal(page.box.querySelector('.button_main-text').textContent, 'Get my code')
    assert.equal(page.button().disabled, true, 'Get my code is off until the terms are ticked')
    await page.button().fire('click')
    assert.deepEqual(page.reloads, [], 'the page’s own Try again handler is gone, and nothing happens unticked')
    assert.equal(page.calls.length, 1, 'only the first /join')
})

test('not joined: ticking the terms and pressing Get my code joins with the terms accepted, then reloads', async () => {
    const page = await notJoinedPage([JOIN_READY])
    page.checkbox().checked = true
    await page.checkbox().fire('change')
    assert.equal(page.button().disabled, false)
    await page.button().fire('click')
    same(page.calls.map((c) => c.body), [
        { member_token: 'tok-7', auto: true, from: 'refer-earn' },
        { member_token: 'tok-7', accept_terms: true, from: 'refer-earn' },
    ])
    assert.deepEqual(page.reloads, ['reload'], 'the page loads again and draws the new code')
})

function assertSmallRetry(wrap) {
    assert.equal(wrap.querySelector('.button_main-text').textContent, 'Try again')
    assert.equal(wrap.getAttribute('data-button-style'), 'secondary')
    assert.ok(wrap.querySelector('.button_main-element').classList.contains(SMALL_BUTTON))
}

test('account errors keep the small outlined retry button', async () => {
    for (const join of [{ status: 500, body: null }, { status: 200, body: { ok: true, status: 'ready' } }]) {
        const { root } = await earningsPage({ join }, { phase: 'after' })
        assertSmallRetry(root.querySelector('.button_main-wrap'))
    }
})

test('not joined: a failed join says so and can be tried again; other answers show their own note', async () => {
    const failed = await notJoinedPage([{ status: 500, body: null }, JOIN_READY])
    const assertJoin = (disabled, label = 'Get my code') => {
        const wrap = failed.box.querySelector('.button_main-wrap')
        assert.equal(wrap.getAttribute('data-button-style'), 'primary')
        assert.equal(wrap.querySelector('.button_main-element').classList.contains(SMALL_BUTTON), false)
        assert.equal(wrap.querySelector('.button_main-text').textContent, label)
        assert.equal(failed.button().disabled, disabled)
        assert.equal(wrap.getAttribute('aria-disabled'), disabled ? 'true' : null)
        assert.equal(wrap.style.opacity, disabled ? '0.5' : '')
    }
    assertJoin(true)
    failed.checkbox().checked = true
    await failed.checkbox().fire('change')
    assertJoin(false)
    const pending = failed.button().fire('click')
    assertJoin(true, 'Creating your code…')
    await pending
    assertJoin(false)
    assert.match(failed.box.text(), /Something went wrong\. Try again in a minute\./)
    assert.deepEqual(failed.reloads, [])
    await failed.button().fire('click')
    assert.deepEqual(failed.reloads, ['reload'])

    const busy = await notJoinedPage([{ status: 429, body: { ok: false, error: 'rate_limited' } }])
    busy.checkbox().checked = true
    await busy.checkbox().fire('change')
    await busy.button().fire('click')
    assert.match(busy.box.text(), /Too many tries\. Wait a minute, then try again\./)

    const review = await notJoinedPage([{ status: 200, body: { ok: true, status: 'needs_review' } }])
    review.checkbox().checked = true
    await review.checkbox().fire('change')
    await review.button().fire('click')
    assert.match(review.box.text(), /We’re setting up your Refer & Earn account/)
    assert.equal(review.box.querySelector('input'), null, 'the terms box goes')
    assert.equal(review.button(), null, 'and so does the button')
})

test('join() posts the terms acceptance with the member token and maps the answer', async () => {
    const ok = load({ join: JOIN_READY })
    assert.equal(await ok.api.join({ base: API, memberstack: signedIn('tok-3') }), 'ready')
    same(ok.calls.map((c) => [c.url, c.body]), [[API + '/join' + PIN, { member_token: 'tok-3', accept_terms: true, from: 'refer-earn' }]])

    const out = load({ join: JOIN_READY })
    assert.equal(await out.api.join({ base: API, memberstack: signedOut }), 'signed-out')
    assert.equal(out.calls.length, 0)

    const offline = load({ join: { throws: true } })
    assert.equal(await offline.api.join({ base: API, memberstack: signedIn() }), 'error')
})

/* -------------------------------- Get paid card -------------------------------- */

const MAYA_PAYPAL = 'maya.reyes@example.com'
const payoutReply = (over = {}) => ({ status: 200, body: { ok: true, enrolled: true, payoutEmail: null, payoutEmailUpdatedAt: null, paidCents: 0, ...over } })
const ON_FILE = payoutReply({ payoutEmail: MAYA_PAYPAL, payoutEmailUpdatedAt: '2026-12-20T09:00:00.000Z', paidCents: 30000 })
const NO_EMAIL = payoutReply()

/**
 * Runs the script as the page does, with the earnings section's summary panel ([data-re-stats])
 * and columns. answers[route] is one answer or a list used in order; returns the page parts,
 * every call, and the card once drawn.
 */
async function earningsPage(answers, opts = {}) {
    const calls = []
    const queues = {}
    for (const [route, answer] of Object.entries(answers)) queues[route] = Array.isArray(answer) ? [...answer] : [answer]
    const root = new El('main', 'main-wrapper')
    const layout = root.appendChild(new El('div', 'refer-earn_earnings-layout'))
    layout.appendChild(new El('h2')).textContent = 'Your earnings'
    const columns = layout.appendChild(new El('div', 'refer-earn_columns'))
    const panel = columns.appendChild(new El('aside', 'refer-earn_stats'))
    panel.setAttribute('data-re-stats', '')
    panel.appendChild(new El('div', 'refer-earn_stats-total')).textContent = 'Total earned'
    columns.appendChild(new El('div', 'refer-earn_lists'))
    let slot = null
    if (opts.slot) {
        slot = root.appendChild(new El('div'))
        slot.setAttribute('data-re-payout-slot', '')
    }
    const head = new El('head')
    const window = {
        location: { hostname: 'the-starters-3-0.webflow.io', pathname: '/refer-earn', search: '', reload() {} },
        fetch: async (url, init) => {
            calls.push({ url, body: JSON.parse(init.body) })
            const route = url.split('?')[0].slice(url.split('?')[0].lastIndexOf('/') + 1)
            const queue = queues[route] || []
            const answer = (queue.length > 1 ? queue.shift() : queue[0]) || { status: 404, body: { ok: false, error: 'not_found' } }
            if (answer.throws) throw new Error('offline')
            return { status: answer.status, json: async () => answer.body }
        },
        ReferEarn: pageR(),
        $memberstackDom: signedIn('tok-5'),
    }
    window.window = window
    const document = {
        readyState: 'complete',
        head,
        querySelector: (selector) => root.matches(selector) ? root : root.querySelector(selector),
        querySelectorAll: (selector) => root.all().filter((el) => el.matches(selector)),
        getElementById: (id) => [...head.all(), ...root.all()].find((el) => el.id === id) || null,
        createElement: (tag) => new El(tag),
        addEventListener() {},
    }
    const lifecycle = opts.phase && pageStates(window, document, root, opts)
    vm.runInNewContext(source, { window, document, console, setTimeout, Promise, Date, JSON, encodeURIComponent, Math, isNaN, isFinite })
    await new Promise((resolve) => setTimeout(resolve, 30))
    if (lifecycle) await lifecycle()
    const card = root.querySelector('[data-re-payout]')
    const part = (selector) => (card ? card.querySelector(selector) : null)
    const buttonOf = (id) => {
        const text = card && card.all().find((el) => el.id === id)
        return text ? text.parentNode.parentNode.querySelector('.clickable_btn') : null
    }
    const wrapOf = (id) => {
        const text = card && card.all().find((el) => el.id === id)
        return text ? text.parentNode.parentNode : null
    }
    const type = async (value) => {
        const input = part('[data-re-payout-input]')
        input.value = value
        await input.fire('input')
    }
    return { root, layout, columns, panel, slot, head, card, calls, part, buttonOf, wrapOf, type, payoutCalls: () => calls.filter((c) => c.url.includes('/payout-email')) }
}

// Member data drains R.when synchronously. Page states registers first and
// creates the default error boxes only when BOTH the DOM and data are ready.
function pageStates(window, document, root, { phase, timing }) {
    const R = window.ReferEarn
    const queue = []
    const listeners = []
    const flush = R.flush
    R.when = (fn) => R.flushes.length ? fn() : queue.push(fn)
    R.flush = () => {
        flush()
        queue.splice(0).forEach((fn) => fn())
    }
    window.performance = { getEntriesByType: () => timing === undefined ? [] : [{ domContentLoadedEventStart: timing }] }
    document.readyState = phase === 'loading' ? 'loading' : 'interactive'
    document.addEventListener = (name, fn) => {
        if (name === 'DOMContentLoaded') listeners.push(fn)
    }
    root.setAttribute('data-re-state', 'loading')
    document.addEventListener('DOMContentLoaded', () => {
        R.when(() => {
            if (R.D === 'error') root.appendChild(codeCardNote([]).card)
            root.setAttribute('data-re-state', R.D === 'error' ? 'error' : 'ready')
        })
    })
    const fire = () => {
        document.readyState = 'interactive'
        listeners.splice(0).forEach((fn) => fn())
    }
    const early = phase === 'loading' || phase === 'before'
    if (phase === 'during request') queueMicrotask(fire)
    else if (!early) fire()
    if (phase === 'complete') document.readyState = 'complete'

    let draws = 0
    let noteReads = 0
    const queryAll = document.querySelectorAll
    document.querySelectorAll = (selector) => {
        if (selector === '.refer-earn_error') noteReads++
        return queryAll(selector)
    }
    const text = { nodeValue: 'You earn $[amount]' }
    document.body = root
    document.createTreeWalker = () => {
        draws++
        const nodes = [text]
        return { nextNode: () => nodes.shift() }
    }
    return async () => {
        assert.equal(R.flushes.length, 1)
        if (early) {
            const before = [draws, !!root.querySelector('.refer-earn_error'), !!root.querySelector('[data-re-payout]')]
            fire()
            await new Promise((resolve) => setTimeout(resolve, 30))
            assert.deepEqual(before, [0, false, false])
        }
        if (R.D === 'error') assert.equal(noteReads, R.accountMessage ? 1 : 0)
        else {
            assert.equal(draws, 1)
            assert.equal(text.nodeValue, 'You earn $300')
        }
    }
}

for (const [phase, timing] of [['loading'], ['before'], ['during request'], ['after', 12], ['after'], ['after', 0], ['complete']]) {
    test(`not joined, DOMContentLoaded phase ${phase} (timing ${timing ?? 'missing'}): show terms once`, async () => {
        const join = { status: 200, body: { ok: true, status: 'none', rules: RULES } }
        const { root } = await earningsPage({ join }, { phase, timing })
        assert.equal(root.querySelector('.button_main-text').textContent, 'Get my code')
        assert.equal(root.all().filter((el) => el.tagName === 'INPUT').length, 1)
    })
}

for (const checking of [false, true]) {
    test(`early answer with ${checking ? 'account being checked' : 'failed earnings'} draws once after Page states`, async () => {
        const stats = checking ? { status: 200, body: { ok: true, status: 'unconfirmed' } } : { status: 500, body: null }
        const page = await earningsPage({ join: JOIN_READY, stats, 'payout-email': NO_EMAIL }, { phase: 'before' })
        assert.match(page.layout.querySelector('.refer-earn_error').shown(), checking ? /^We’re checking/ : /^We couldn’t load/)
        assert.equal(page.columns.style.display, 'none')
        assert.equal(page.payoutCalls().length, checking ? 0 : 1)
        assert.equal(!!page.card, !checking)
    })
}

test('Get paid: only email-shaped input counts, the paid line has cents, and attention needs money on its way and no email', () => {
    const { api } = load()
    for (const good of [MAYA_PAYPAL, '  ' + MAYA_PAYPAL + '  ', 'm@x.io']) assert.equal(api.isEmail(good), true, good)
    for (const bad of ['', 'maya', 'maya@', 'maya@example', '@example.com', 'maya reyes@example.com', 'a@b.c'.padStart(255, 'x'), null, undefined]) {
        assert.equal(api.isEmail(bad), false, String(bad))
    }

    assert.equal(api.paidText(30000), 'Paid so far: $300.00')
    assert.equal(api.paidText(125050), 'Paid so far: $1,250.50')
    assert.equal(api.paidText(0), null)
    assert.equal(api.paidText(undefined), null)

    assert.equal(api.owedCents(STATS_BODY), 55000, 'earned $850, paid $300')
    assert.equal(api.owedCents(null), 0)
    assert.equal(api.needsAttention(null, STATS_BODY), true)
    assert.equal(api.needsAttention(MAYA_PAYPAL, STATS_BODY), false, 'an email on file: nothing to ask')
    assert.equal(api.needsAttention(null, { totals: { earnedCents: 30000, paidCents: 30000 } }), false, 'everything already paid')
    assert.equal(api.needsAttention(null, { totals: { earnedCents: 0, paidCents: 0 } }), false, 'nothing earned yet')
    assert.equal(api.needsAttention(null, null), false, 'no /stats: no totals to go on')
})

test('Get paid: reading and saving post the member token (and the trimmed email) to /payout-email, and map each answer', async () => {
    const read = load({ 'payout-email': ON_FILE })
    same(await read.api.readPayout({ base: API, memberstack: signedIn('tok-4') }), { state: 'ready', email: MAYA_PAYPAL, paidCents: 30000, stripeReady: false })
    same(read.calls.map((c) => [c.url, c.body]), [[API + '/payout-email' + PIN, { member_token: 'tok-4' }]])

    const saved = load({ 'payout-email': payoutReply({ payoutEmail: MAYA_PAYPAL }) })
    same(await saved.api.savePayout({ base: API, memberstack: signedIn('tok-4') }, '  Maya.Reyes@example.com '), { state: 'saved', email: MAYA_PAYPAL, paidCents: 0 })
    same(saved.calls.map((c) => c.body), [{ member_token: 'tok-4', email: 'Maya.Reyes@example.com' }])

    const readAs = async (answer) => (await load({ 'payout-email': answer }).api.readPayout({ base: API, memberstack: signedIn() })).state
    assert.equal(await readAs({ status: 200, body: { ok: true, enrolled: false } }), 'not-enrolled')
    assert.equal(await readAs({ status: 404, body: { ok: false, error: 'not_found' } }), 'off')
    assert.equal(await readAs({ status: 401, body: { ok: false, error: 'invalid_member' } }), 'signed-out')
    assert.equal(await readAs({ status: 429, body: { ok: false, error: 'rate_limited' } }), 'rate-limited')
    assert.equal(await readAs({ status: 500, body: null }), 'error')
    assert.equal(await readAs({ throws: true }), 'error')

    const saveAs = async (answer) => (await load({ 'payout-email': answer }).api.savePayout({ base: API, memberstack: signedIn() }, MAYA_PAYPAL)).state
    assert.equal(await saveAs({ status: 400, body: { ok: false, error: 'invalid_email' } }), 'invalid-email')
    assert.equal(await saveAs({ status: 400, body: { ok: false, error: 'bad_request' } }), 'error')
    assert.equal(await saveAs({ status: 400, body: { ok: false, error: 'not_saved' } }), 'error')
    assert.equal(await saveAs({ status: 401, body: { ok: false, error: 'invalid_member' } }), 'signed-out')
    assert.equal(await saveAs({ status: 429, body: { ok: false, error: 'rate_limited' } }), 'rate-limited')
    assert.equal(await saveAs({ status: 404, body: { ok: false, error: 'not_found' } }), 'error')
    assert.equal(await saveAs({ status: 200, body: { ok: true, enrolled: false } }), 'error', 'not in the program: nothing was saved')
    assert.equal(await saveAs({ throws: true }), 'error')

    const out = load({ 'payout-email': ON_FILE })
    assert.equal((await out.api.readPayout({ base: API, memberstack: signedOut })).state, 'signed-out')
    assert.equal((await out.api.savePayout({ base: API, memberstack: signedOut }, MAYA_PAYPAL)).state, 'signed-out')
    assert.equal(out.calls.length, 0)
})

test('Get paid: with an email on file, the earnings summary ends with the card, the email, Change and the paid line', async () => {
    const page = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': ON_FILE })
    assert.ok(page.card, 'the card is drawn')
    assert.equal(page.panel.children[page.panel.children.length - 1], page.card, 'last block of the earnings summary')
    same(page.payoutCalls().map((c) => [c.url, c.body]), [[API + '/payout-email' + PIN, { member_token: 'tok-5' }]])

    const shown = page.card.shown()
    assert.match(shown, /^Get paid We pay rewards by PayPal\. Add the email of your PayPal account\. /)
    assert.match(shown, new RegExp(MAYA_PAYPAL.replace(/\./g, '\\.') + ' Change'))
    assert.match(shown, /Paid so far: \$300\.00/)
    assert.doesNotMatch(shown, /Save|Cancel|Try again/)
    assert.equal(page.part('[data-re-payout-row="form"]').hidden, true, 'no field until Change')
    assert.equal(page.part('[role="heading"]').className, 'refer-earn_stats-label', 'the summary panel’s own label style')
    assert.equal(page.card.hasAttribute('data-re-payout-attention'), false, 'money on its way, but an email to send it to')
    assert.equal(page.wrapOf('re-payout-change').getAttribute('data-button-style'), 'secondary')
    assert.ok(page.head.querySelector('style'), 'the card’s layout style is added once')
})

test('Get paid: no email and money on its way: the card asks for attention, and Save stays off until the field holds an email', async () => {
    const page = await earningsPage({
        join: JOIN_READY,
        stats: STATS_READY,
        'payout-email': [NO_EMAIL, payoutReply({ payoutEmail: MAYA_PAYPAL })],
    })
    assert.equal(page.card.getAttribute('data-re-payout-attention'), 'true')
    assert.equal(page.part('[data-re-payout-row="view"]').hidden, true)
    assert.equal(page.part('[data-re-payout-row="form"]').hidden, false)
    assert.equal(page.wrapOf('re-payout-cancel').hidden, true, 'nothing on file to go back to')
    assert.equal(page.part('[data-re-payout-paid]').hidden, true, 'nothing paid yet: no paid line')
    assert.equal(page.part('[data-re-payout-input]').type, 'email')
    assert.equal(page.wrapOf('re-payout-save').getAttribute('data-button-style'), 'primary')

    const save = page.buttonOf('re-payout-save')
    assert.equal(save.disabled, true, 'empty field: Save is off')
    for (const typed of ['maya', 'maya@example', 'maya reyes@example.com']) {
        await page.type(typed)
        assert.equal(save.disabled, true, typed)
    }
    await page.part('[data-re-payout-row="form"]').fire('submit')
    assert.equal(page.payoutCalls().length, 1, 'an email that isn’t one is never sent')

    await page.type(' ' + MAYA_PAYPAL + ' ')
    assert.equal(save.disabled, false)
    await page.part('[data-re-payout-row="form"]').fire('submit')
    same(page.payoutCalls()[1].body, { member_token: 'tok-5', email: MAYA_PAYPAL })
    assert.match(page.card.shown(), /Saved\./)
    assert.match(page.card.shown(), new RegExp(MAYA_PAYPAL.replace(/\./g, '\\.') + ' Change'))
    assert.equal(page.part('[data-re-payout-row="form"]').hidden, true)
    assert.equal(page.card.hasAttribute('data-re-payout-attention'), false, 'an email on file now')
})

test('Get paid: a failed save says what to do and keeps what was typed', async () => {
    const page = await earningsPage({
        join: JOIN_READY,
        stats: STATS_READY,
        'payout-email': [
            NO_EMAIL,
            { status: 400, body: { ok: false, error: 'invalid_email' } },
            { status: 429, body: { ok: false, error: 'rate_limited' } },
            { status: 401, body: { ok: false, error: 'invalid_member' } },
            { status: 500, body: null },
            { throws: true },
            payoutReply({ payoutEmail: MAYA_PAYPAL }),
        ],
    })
    const form = page.part('[data-re-payout-row="form"]')
    const status = page.part('[data-re-payout-status]')
    await page.type(MAYA_PAYPAL)
    const expected = [
        'That doesn’t look like an email address.',
        'Too many tries. Wait a minute, then try again.',
        'You’re signed out. Sign in again, then save your email.',
        'Couldn’t save. Try again in a minute.',
        'Couldn’t save. Try again in a minute.',
    ]
    for (const message of expected) {
        await form.fire('submit')
        assert.equal(status.textContent, message)
        assert.equal(status.getAttribute('role'), 'status')
        assert.equal(form.hidden, false, 'the field stays')
        assert.equal(page.part('[data-re-payout-input]').value, MAYA_PAYPAL, 'with what they typed')
        assert.equal(page.buttonOf('re-payout-save').disabled, false, 'and Save works again')
        assert.equal(page.card.all().find((el) => el.id === 're-payout-save').textContent, 'Save', 'its label is back')
    }
    await form.fire('submit')
    assert.equal(status.textContent, 'Saved.')
    assert.equal(page.payoutCalls().length, 7)
})

test('Get paid: Change opens the field with the email on file, Cancel goes back, and a new email replaces it', async () => {
    const page = await earningsPage({
        join: JOIN_READY,
        stats: STATS_READY,
        'payout-email': [ON_FILE, payoutReply({ payoutEmail: 'maya.paypal@example.org', paidCents: 30000 })],
    })
    await page.buttonOf('re-payout-change').fire('click')
    assert.equal(page.part('[data-re-payout-row="form"]').hidden, false)
    assert.equal(page.part('[data-re-payout-row="view"]').hidden, true)
    assert.equal(page.part('[data-re-payout-input]').value, MAYA_PAYPAL)
    assert.equal(page.wrapOf('re-payout-cancel').hidden, false)
    assert.equal(page.buttonOf('re-payout-save').disabled, false)

    await page.buttonOf('re-payout-cancel').fire('click')
    assert.equal(page.part('[data-re-payout-row="form"]').hidden, true)
    assert.match(page.card.shown(), new RegExp(MAYA_PAYPAL.replace(/\./g, '\\.')))
    assert.equal(page.payoutCalls().length, 1, 'Cancel sends nothing')

    await page.buttonOf('re-payout-change').fire('click')
    await page.type('maya.paypal@example.org')
    await page.part('[data-re-payout-row="form"]').fire('submit')
    assert.match(page.card.shown(), /maya\.paypal@example\.org Change/)
    assert.match(page.card.shown(), /Saved\./)
    assert.match(page.card.shown(), /Paid so far: \$300\.00/)
})

test('Get paid: no attention when nothing is owed, and no paid line before the first payout', async () => {
    const settled = { status: 200, body: { ...STATS_BODY, totals: { earnedCents: 30000, paidCents: 30000, rewards: 1, bonuses: 0 } } }
    const page = await earningsPage({ join: JOIN_READY, stats: settled, 'payout-email': NO_EMAIL })
    assert.ok(page.card)
    assert.equal(page.card.hasAttribute('data-re-payout-attention'), false, 'everything earned is paid')
    assert.equal(page.part('[data-re-payout-row="form"]').hidden, false, 'the field still shows')

    const fresh = await earningsPage({ join: JOIN_READY, stats: { status: 200, body: { ...STATS_BODY, referrals: [], totals: { earnedCents: 0, paidCents: 0, rewards: 0, bonuses: 0 } } }, 'payout-email': NO_EMAIL })
    assert.ok(fresh.card, 'a new affiliate with no Brands yet can add an email too')
    assert.equal(fresh.card.hasAttribute('data-re-payout-attention'), false)
    assert.doesNotMatch(fresh.card.shown(), /Paid so far/)
})

test('Get paid: no card when not enrolled, the route is not deployed, or signed out; no read without a code', async () => {
    for (const answer of [
        { status: 200, body: { ok: true, enrolled: false } },
        { status: 404, body: { ok: false, error: 'not_found' } },
        { status: 401, body: { ok: false, error: 'invalid_member' } },
    ]) {
        const page = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': answer })
        assert.equal(page.card, null, JSON.stringify(answer.body))
        assert.equal(page.payoutCalls().length, 1)
    }
    const notJoined = await earningsPage({ join: { status: 200, body: { ok: true, status: 'none', rules: RULES } }, 'payout-email': ON_FILE })
    assert.equal(notJoined.card, null)
    assert.equal(notJoined.payoutCalls().length, 0, 'no code: the card isn’t asked for')
})

test('Get paid: when earnings didn’t load the card sits above the columns on its own; an authored slot holds it instead', async () => {
    const page = await earningsPage({ join: JOIN_READY, stats: { status: 500, body: null }, 'payout-email': NO_EMAIL })
    assert.ok(page.card)
    assert.equal(page.card.parentNode, page.layout)
    assert.equal(page.layout.children.indexOf(page.card), page.layout.children.indexOf(page.columns) - 1, 'right above the (hidden) columns')
    assert.ok(page.card.hasAttribute('data-re-payout-card'), 'drawn as a card of its own')
    assert.equal(page.card.hasAttribute('data-re-payout-attention'), false, 'no totals to go on')

    const slotted = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': ON_FILE }, { slot: true })
    assert.equal(slotted.card.parentNode, slotted.slot)
    assert.equal(slotted.panel.querySelector('[data-re-payout]'), null)
})

test('waiting for staff: the code shows, a note takes the place of the earnings, and there is no Get paid card', async () => {
    const waiting = { status: 200, body: { ok: true, status: 'unconfirmed' } }
    const { api } = load({ join: JOIN_READY, stats: waiting })
    const result = await api.load({ base: API, memberstack: signedIn() })
    assert.deepEqual([result.state, result.join.code, result.stats, result.unconfirmed], ['ready', 'MAYA', null, true])

    const page = await earningsPage({ join: JOIN_READY, stats: waiting, 'payout-email': ON_FILE })
    const note = page.layout.querySelector('.refer-earn_error')
    assert.match(note.shown(), /^We’re checking your account\. Your code works, so you can share it now\./)
    assert.equal(page.columns.style.display, 'none')
    assert.equal(page.card, null)
    assert.equal(page.payoutCalls().length, 0, 'the PayPal email isn’t even asked for')

    const failed = await earningsPage({ join: JOIN_READY, stats: { status: 500, body: null }, 'payout-email': ON_FILE })
    assert.match(failed.layout.querySelector('.refer-earn_error').shown(), /^We couldn’t load your earnings\./)
})

test('Get paid: a failed read shows a note and Try again, which reads again', async () => {
    const page = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': [{ status: 500, body: null }, NO_EMAIL] })
    assert.ok(page.card)
    assert.match(page.card.shown(), /We couldn’t load your PayPal email\. Try again in a moment\. Try again$/)
    assert.equal(page.part('[data-re-payout-row="form"]').hidden, true, 'no field while we don’t know what is on file')
    assert.equal(page.card.hasAttribute('data-re-payout-attention'), false)

    assertSmallRetry(page.wrapOf('re-payout-retry'))
    await page.buttonOf('re-payout-retry').fire('click')
    assert.equal(page.payoutCalls().length, 2)
    assert.equal(page.part('[data-re-payout-row="form"]').hidden, false)
    assert.equal(page.wrapOf('re-payout-retry').hidden, true)
    assert.equal(page.card.getAttribute('data-re-payout-attention'), 'true')
})

/* --------------------------- Get paid card: Stripe --------------------------- */

const STRIPE_CARD = 'Get paid We pay your rewards straight to the Stripe account you connected. There’s nothing to set up.'

/** No PayPal field, no Change, Save, Cancel or Try again anywhere in the card, hidden or not. */
function assertNoPayPalForm(page, label) {
    for (const selector of ['[data-re-payout-input]', '[data-re-payout-row="form"]', '[data-re-payout-row="view"]', '[data-re-payout-email]', 'form', 'input']) {
        assert.equal(page.part(selector), null, label + ': no ' + selector)
    }
    for (const id of ['re-payout-change', 're-payout-save', 're-payout-cancel', 're-payout-retry']) assert.equal(page.buttonOf(id), null, label + ': no ' + id)
    assert.doesNotMatch(page.card.text(), /PayPal|Change|Save|Cancel|Try again/, label)
}

test('Get paid, Stripe: a Starter paid by Stripe is told so, with the paid line, no PayPal field or Change, and no attention', async () => {
    const page = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': payoutReply({ stripeReady: true, paidCents: 30000 }) })
    assert.ok(page.card, 'the card is drawn')
    assert.equal(page.panel.children[page.panel.children.length - 1], page.card, 'still the last block of the earnings summary')
    assert.equal(page.card.shown(), STRIPE_CARD + ' Paid so far: $300.00')
    assert.equal(page.part('[role="heading"]').textContent, 'Get paid')
    assertNoPayPalForm(page, 'Stripe')
    assert.equal(page.card.hasAttribute('data-re-payout-attention'), false, '$550 on its way and no PayPal email, but Stripe pays it')
    assert.equal(page.payoutCalls().length, 1, 'read once, nothing saved')

    const withFallback = await earningsPage({
        join: JOIN_READY,
        stats: STATS_READY,
        'payout-email': payoutReply({ stripeReady: true, payoutEmail: MAYA_PAYPAL, payoutEmailUpdatedAt: '2026-12-20T09:00:00.000Z', paidCents: 125050 }),
    })
    assert.equal(withFallback.card.shown(), STRIPE_CARD + ' Paid so far: $1,250.50')
    assert.doesNotMatch(withFallback.card.text(), /maya\.reyes/, 'a PayPal email on file is not shown')
    assertNoPayPalForm(withFallback, 'Stripe with a PayPal email on file')
    assert.equal(withFallback.card.hasAttribute('data-re-payout-attention'), false)
})

test('Get paid, Stripe: no paid line before the first payout, and still no attention with money on its way', async () => {
    const page = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': payoutReply({ stripeReady: true }) })
    assert.equal(page.card.shown(), STRIPE_CARD)
    assert.equal(page.part('[data-re-payout-paid]').hidden, true)
    assert.equal(page.card.hasAttribute('data-re-payout-attention'), false)
    assertNoPayPalForm(page, 'Stripe, nothing paid')

    const noEarnings = await earningsPage({ join: JOIN_READY, stats: { status: 500, body: null }, 'payout-email': payoutReply({ stripeReady: true, paidCents: 30000 }) })
    assert.ok(noEarnings.card.hasAttribute('data-re-payout-card'), 'earnings didn’t load: a card of its own above the columns')
    assert.equal(noEarnings.card.shown(), STRIPE_CARD + ' Paid so far: $300.00')
    assert.equal(noEarnings.card.hasAttribute('data-re-payout-attention'), false)
})

test('Get paid, Stripe: a failed read, then Try again finding a ready Stripe account, shows the Stripe card', async () => {
    const page = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': [{ status: 500, body: null }, payoutReply({ stripeReady: true, paidCents: 30000 })] })
    assert.match(page.card.shown(), /Try again$/)
    await page.buttonOf('re-payout-retry').fire('click')
    assert.equal(page.payoutCalls().length, 2)
    assert.equal(page.card.shown(), STRIPE_CARD + ' Paid so far: $300.00')
    assertNoPayPalForm(page, 'Stripe after Try again')
    assert.equal(page.card.hasAttribute('data-re-payout-attention'), false)
})

test('Get paid: a /payout-email answer without stripeReady is the PayPal card, exactly as with stripeReady false', async () => {
    const readWith = async (answer) => load({ 'payout-email': answer }).api.readPayout({ base: API, memberstack: signedIn() })
    same(await readWith(NO_EMAIL), { state: 'ready', email: null, paidCents: 0, stripeReady: false }, 'missing')
    same(await readWith(payoutReply({ stripeReady: false })), { state: 'ready', email: null, paidCents: 0, stripeReady: false }, 'false')
    for (const odd of ['true', 1, null]) assert.equal((await readWith(payoutReply({ stripeReady: odd }))).stripeReady, false, 'only true means Stripe: ' + JSON.stringify(odd))
    assert.ok(!('stripeReady' in NO_EMAIL.body), 'the fixture really leaves it out')

    const look = (page) => ({
        shown: page.card.shown(),
        attention: page.card.getAttribute('data-re-payout-attention'),
        form: page.part('[data-re-payout-row="form"]').hidden,
        view: page.part('[data-re-payout-row="view"]').hidden,
        cancel: page.wrapOf('re-payout-cancel').hidden,
        paid: page.part('[data-re-payout-paid]').hidden,
    })
    for (const [missing, explicit] of [
        [NO_EMAIL, payoutReply({ stripeReady: false })],
        [ON_FILE, { status: 200, body: { ...ON_FILE.body, stripeReady: false } }],
    ]) {
        const a = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': missing })
        const b = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': explicit })
        assert.deepEqual(look(a), look(b))
        assert.match(a.card.shown(), /^Get paid We pay rewards by PayPal\. Add the email of your PayPal account\./)
        assert.ok(a.part('[data-re-payout-input]'), 'the PayPal field is there')
    }
    const noEmail = await earningsPage({ join: JOIN_READY, stats: STATS_READY, 'payout-email': NO_EMAIL })
    assert.equal(noEmail.card.getAttribute('data-re-payout-attention'), 'true', 'missing stripeReady, no email and money on its way: still asks')
})
