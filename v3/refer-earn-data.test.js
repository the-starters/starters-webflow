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
        sub: 'Stayed past the trial. Paid on 15 Jan.',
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
        this.style = {}
        this.disabled = false
        this.checked = false
        this.type = ''
        this.id = ''
    }
    get classList() {
        return { contains: (name) => this.className.split(/\s+/).includes(name) }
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
        return selector.startsWith('.') ? this.classList.contains(selector.slice(1)) : this.tagName === selector.toUpperCase()
    }
    querySelector(selector) {
        return this.all().find((el) => el.matches(selector)) || null
    }
    text() {
        return [this.textContent, ...this.children.map((child) => child.text())].join(' ').replace(/\s+/g, ' ').trim()
    }
}

/** The code card with the note the page's state embed adds: title, text and a Try again that reloads. */
function codeCardNote(reloads) {
    const card = new El('div', 'refer-earn_code-card')
    const box = card.appendChild(new El('div', 'refer-earn_error'))
    box.appendChild(new El('b')).textContent = 'We couldn’t load your code.'
    box.appendChild(new El('p')).textContent = 'Try again in a moment.'
    const wrap = box.appendChild(new El('div', 'button_main-wrap'))
    const clickable = wrap.appendChild(new El('div', 'clickable_wrap'))
    clickable.appendChild(new El('button', 'clickable_btn')).addEventListener('click', () => reloads.push('page Try again'))
    const element = wrap.appendChild(new El('div', 'button_main-element'))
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

test('not joined: a failed join says so and can be tried again; other answers show their own note', async () => {
    const failed = await notJoinedPage([{ status: 500, body: null }, JOIN_READY])
    failed.checkbox().checked = true
    await failed.checkbox().fire('change')
    await failed.button().fire('click')
    assert.match(failed.box.text(), /Something went wrong\. Try again in a minute\./)
    assert.deepEqual(failed.reloads, [])
    assert.equal(failed.button().disabled, false, 'Get my code works again')
    assert.equal(failed.box.querySelector('.button_main-text').textContent, 'Get my code')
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
