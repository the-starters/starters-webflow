const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(require.resolve('./refer-earn-page.js'), 'utf8')
const API = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
const STAGING_API = 'https://xtxhdrjmjxqhcljkflas.supabase.co/functions/v1/aff-api'
const PIN = '?forceFunctionRegion=ap-southeast-1'

/** Values made inside the script's sandbox have its own prototypes, so compare plain copies. */
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual ?? null)), expected, message)

/** Just enough of a DOM element for the script's el() helper, to check what a view draws. */
class FakeNode {
    constructor(tag, text = '') {
        this.tagName = tag
        this.text = String(text)
        this.children = []
        this.attrs = {}
        this.className = ''
    }
    setAttribute(name, value) {
        this.attrs[name] = String(value)
    }
    getAttribute(name) {
        return name in this.attrs ? this.attrs[name] : null
    }
    addEventListener() {}
    appendChild(child) {
        this.children.push(child)
        return child
    }
    get textContent() {
        return this.tagName === '#text' ? this.text : this.children.map((c) => c.textContent).join('')
    }
}

/**
 * Runs the script on a page with no [data-refer-card], so it only exposes its functions,
 * with a fake fetch that answers by route and records each call.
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
    const document = {
        readyState: 'complete',
        querySelector: () => null,
        addEventListener() {},
        createElement: (tag) => new FakeNode(tag),
        createTextNode: (text) => new FakeNode('#text', text),
    }
    vm.runInNewContext(source, { window, document, console, setTimeout, Promise, Date, JSON, encodeURIComponent, Math, isNaN, isFinite })
    return { api: window.StartersReferEarn, calls, window }
}

const byClass = (node, name) => {
    const found = (node.className || '').split(/\s+/).includes(name) ? [node] : []
    return found.concat(...node.children.map((c) => byClass(c, name)))
}
const texts = (nodes, name) => [].concat(...nodes.map((n) => byClass(n, name))).map((n) => n.textContent)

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
        firstName: 'Maya',
        code: 'MAYA',
        link: 'https://www.thestarters.com/?via=maya',
        discount: { amountOffCents: 10000, percentOff: null, duration: 'once' },
        rules: RULES,
    },
}
const STATS_READY = {
    status: 200,
    body: {
        ok: true,
        status: 'ready',
        referrals: [{ name: 'Glow Skincare', status: 'counted', signedUpAt: '2026-11-01T12:00:00Z', countedAt: '2026-11-08T12:00:00Z', endedAt: null, dueAt: '2026-12-08T12:00:00Z', amountCents: 30000 }],
        totals: { earnedCents: 30000, paidCents: 0, rewards: 1, bonuses: 0 },
        tiers: { window: 'lifetime', counted: 1, milestones: [] },
    },
}

test('talks to the staging function when the site sets an https address, else production', () => {
    assert.equal(load().api.apiBase(null), API)
    assert.equal(load({}, { globalBase: STAGING_API + '/' }).api.apiBase(null), STAGING_API)
    assert.equal(load({}, { globalBase: 'http://evil.example/aff-api' }).api.apiBase(null), API)
    assert.equal(load().api.endpoint(API, 'stats'), API + '/stats' + PIN)
    assert.equal(load().api.endpoint('http://localhost:54321/functions/v1/aff-api', 'stats'), 'http://localhost:54321/functions/v1/aff-api/stats')
})

test('fills the reward, the hold and the discount into the page text, and leaves the blanks', () => {
    const { api } = load()
    const values = { reward: '$300', holdDays: 30, discount: '$100' }
    assert.equal(
        api.fillText('You earn $[amount] once they stay past the 7-day trial. We send it to your payout account within [X] days, and you can track every referral.', values),
        'You earn $300 once they stay past the 7-day trial. We send it to your payout account after a 30-day hold, and you can track every referral.',
    )
    assert.equal(api.fillText('Hi [name], hiring for [Brand name]?', values), 'Hi [name], hiring for [Brand name]?')
    assert.equal(api.fillText('Brands get $100 off their first month', { discount: '$150' }), 'Brands get $150 off their first month')
    assert.equal(api.fillText('You earn $[amount]', {}), 'You earn $[amount]', 'no rules: the placeholder stays')
})

test('writes the email and DM with the code, the link and the discount', () => {
    const { api } = load()
    const body = api.emailBody('MAYA', 'https://www.thestarters.com/?via=maya', '$100')
    assert.equal(
        body,
        'Hi [name], I work with The Starters, a membership for Brands hiring creative and marketing talent. If you sign up with my code MAYA you get $100 off your first month. https://www.thestarters.com/?via=maya',
    )
    assert.equal(api.emailSubject('$100'), '$100 off hiring help for [Brand name]')
    assert.equal(api.dmText('MAYA', '$100'), "Hey! If you're hiring for [Brand name], The Starters is worth a look. Use my code MAYA for $100 off your first month.")
    const mailto = api.mailtoHref(api.emailSubject('$100'), body)
    assert.match(mailto, /^mailto:\?subject=%24100%20off%20hiring%20help%20for%20%5BBrand%20name%5D&body=Hi%20%5Bname%5D/)
    assert.ok(mailto.includes('MAYA') && mailto.includes('%3Fvia%3Dmaya'))
    assert.equal(api.displayLink('https://www.thestarters.com/?via=maya'), 'thestarters.com/?via=maya')
    assert.equal(api.discountText({ amountOffCents: 10000 }), '$100')
    assert.equal(api.discountText({ percentOff: 20 }), '20%')
    assert.equal(api.discountText(null), '$100')
})

test('a reward is paid on the next payout day on or after it is due', () => {
    const { api } = load()
    const day = (d) => [d.getDate(), d.getMonth() + 1]
    same(day(api.payoutDate('2026-12-08T12:00:00Z', 15)), [15, 12])
    same(day(api.payoutDate('2026-12-15T12:00:00Z', 15)), [15, 12])
    same(day(api.payoutDate('2026-12-20T12:00:00Z', 15)), [15, 1])
    same(day(api.payoutDate('2027-02-10T12:00:00Z', 31)), [28, 2], 'a payout day past the month end means the last day')
    same(day(api.payoutDate('2026-12-20T12:00:00Z', null)), [20, 12], 'no payout day: the due date')
    assert.equal(api.payoutDate(null, 15), null)
})

test('each referral row says where the Brand stands', () => {
    const { api } = load()
    const now = new Date('2026-12-09T12:00:00Z')
    const row = (over) => api.rowCopy({ name: 'Glow Skincare', signedUpAt: '2026-12-07T12:00:00Z', countedAt: null, dueAt: null, amountCents: null, ...over }, RULES, now)

    same(row({ status: 'in_trial' }), {
        name: 'Glow Skincare',
        status: 'in_trial',
        label: 'In trial',
        detail: 'Trial ends in 5 days',
        date: 'Signed up 7 Dec',
        amount: null,
    })
    assert.equal(row({ status: 'in_trial', signedUpAt: '2026-12-03T12:00:00Z' }).detail, 'Trial ends tomorrow')
    assert.equal(row({ status: 'in_trial', signedUpAt: '2026-11-20T12:00:00Z' }).detail, 'Trial over, waiting for their first payment')

    const counted = row({ status: 'counted', countedAt: '2026-11-28T12:00:00Z', dueAt: '2026-12-28T12:00:00Z', amountCents: 30000 })
    same([counted.label, counted.detail, counted.date, counted.amount], ['Counted', 'Stayed past the trial. Paid on 15 Jan.', 'Counted 28 Nov', '+$300'])
    assert.equal(row({ status: 'counted', countedAt: '2026-11-28T12:00:00Z' }).detail, 'Stayed past the trial.', 'imported, no reward on record')
    assert.equal(row({ status: 'counted', countedAt: '2026-11-28T12:00:00Z' }).amount, null)

    same([row({ status: 'paid', amountCents: 30000 }).label, row({ status: 'paid', amountCents: 30000 }).amount], ['Paid', '+$300'])
    assert.equal(row({ status: 'didnt_continue' }).detail, 'Cancelled during the trial')
    assert.equal(row({ status: 'didnt_continue', countedAt: '2026-11-28T12:00:00Z' }).detail, 'Cancelled after the trial')
    assert.equal(row({ status: 'didnt_continue', amountCents: 30000 }).amount, null, "a Brand that didn't continue shows no money")
    same([row({ status: 'not_counted' }).label, row({ status: 'not_counted' }).detail], ['Not counted', 'Already a member before your code'])
    assert.equal(row({ status: 'counted', name: null }).name, 'A Brand')
})

test('the list filters by status and says when there is nothing to show', () => {
    const { api } = load()
    const now = new Date('2026-12-09T12:00:00Z')
    const rows = [
        { name: 'Glow', status: 'counted', countedAt: '2026-11-28T12:00:00Z', amountCents: 30000 },
        { name: 'Bloom', status: 'in_trial', signedUpAt: '2026-12-07T12:00:00Z' },
        { name: 'Fern', status: 'paid', amountCents: 30000 },
    ]
    same(texts(api.rowsView(rows, 'all', RULES, now), 're-row-name'), ['Glow', 'Bloom', 'Fern'])
    same(texts(api.rowsView(rows, 'in_trial', RULES, now), 're-row-name'), ['Bloom'])
    same(texts(api.rowsView(rows, 'didnt_continue', RULES, now), 're-empty'), ['No Brands here yet.'])
    same(texts(api.rowsView([], 'all', RULES, now), 're-empty'), ['No referred Brands yet. Share your code to get started.'])
    same(
        api.FILTERS.map((f) => f.label),
        ['All', 'In Trial', 'Counted', 'Paid', "Didn't Continue"],
    )
})

test('the earnings panel shows the total, the next bonus and each milestone', () => {
    const { api } = load()
    const model = api.statsModel({
        totals: { earnedCents: 370000, paidCents: 60000, rewards: 9, bonuses: 2 },
        tiers: {
            window: 'lifetime',
            counted: 9,
            milestones: [
                { referrals: 3, bonusCents: 25000, prize: null, reached: true, remaining: 0, bonusStatus: 'paid' },
                { referrals: 5, bonusCents: 50000, prize: null, reached: true, remaining: 0, bonusStatus: 'counted' },
                { referrals: 10, bonusCents: 100000, prize: null, reached: false, remaining: 1, bonusStatus: null },
                { referrals: 20, bonusCents: 200000, prize: 'a MacBook Pro', reached: false, remaining: 11, bonusStatus: null },
            ],
        },
    })
    assert.equal(model.total, '$3,700')
    assert.equal(model.from, 'From 9 Brands + 2 bonuses')
    same(model.next, { title: 'Next bonus at 10 Brands', reward: '+$1,000', counted: 9, target: 10, progress: '9 of 10 counted', percent: 90 })
    same(
        model.milestones.map((m) => [m.title, m.reward, m.state]),
        [
            ['3 Brands', '+$250', 'Paid'],
            ['5 Brands', '+$500', 'Earned'],
            ['10 Brands', '+$1,000', '1 more to go'],
            ['20 Brands', '+$2,000 and a MacBook Pro', '11 more'],
        ],
    )
    assert.equal(model.windowNote, null)

    const fresh = api.statsModel({ totals: { earnedCents: 0, rewards: 0, bonuses: 0 }, tiers: { window: 'calendar_year', counted: 0, milestones: [{ referrals: 1, bonusCents: 0, prize: 'a tote bag', reached: false, remaining: 1 }] } })
    assert.equal(fresh.total, '$0')
    assert.equal(fresh.from, 'From 0 Brands')
    assert.equal(fresh.next.title, 'Next bonus at 1 Brand')
    assert.equal(fresh.next.reward, 'a tote bag')
    assert.equal(fresh.windowNote, 'Brands count toward bonuses from 1 January each year.')

    const done = api.statsModel({ totals: { earnedCents: 30000, rewards: 1, bonuses: 1 }, tiers: { counted: 3, milestones: [{ referrals: 3, bonusCents: 25000, reached: true, remaining: 0 }] } })
    assert.equal(done.next, null, 'every tier reached: no next bonus')
    assert.equal(done.from, 'From 1 Brand + 1 bonus')

    const view = api.statsView(model)
    const bar = byClass(view, 're-bar')[0]
    same([bar.attrs.role, bar.attrs['aria-valuenow'], bar.attrs['aria-valuemax']], ['progressbar', '9', '10'])
    assert.equal(byClass(view, 're-bar-fill')[0].attrs.style, 'width:90%')
    same(texts([view], 're-mile-state'), ['Paid', 'Earned', '1 more to go', '11 more'])
})

test('the payout note gives the total paid and the payout day', () => {
    const { api } = load()
    assert.equal(api.payoutCopy({ paidCents: 60000 }, { payoutDay: 15 }), 'Paid to you so far: $600. We pay out on the 15th of each month.')
    assert.equal(api.payoutCopy({ paidCents: 0 }, { payoutDay: 1 }), 'No payouts yet. We pay out on the 1st of each month.')
    assert.equal(api.payoutCopy({}, {}), 'No payouts yet. We pay out once a month.')
})

test('maps each /join answer to a page state', () => {
    const { api } = load()
    const view = (status, body) => api.viewFromJoin({ status, reply: body }).name
    assert.equal(view(200, JOIN_READY.body), 'ready')
    assert.equal(view(200, { ok: true, status: 'ready', code: null }), 'no-code')
    assert.equal(view(200, { ok: true, status: 'none', rules: RULES }), 'not-joined')
    assert.equal(view(200, { ok: true, status: 'not_eligible' }), 'not-eligible')
    assert.equal(view(200, { ok: true, status: 'pending' }), 'pending')
    assert.equal(view(200, { ok: true, status: 'needs_review' }), 'pending')
    assert.equal(view(200, { ok: true, status: 'suspended' }), 'suspended')
    assert.equal(view(401, { ok: false, error: 'invalid_member' }), 'signed-out')
    assert.equal(view(502, { ok: false, error: 'code_unavailable' }), 'no-code')
    assert.equal(view(429, { ok: false, error: 'rate_limited' }), 'error')
    assert.equal(view(500, null), 'error')
})

test('loads the code with the member token, then the referrals', async () => {
    const { api, calls } = load({ join: JOIN_READY, stats: STATS_READY })
    const view = await api.load({ base: API, memberstack: signedIn('tok-1') })
    assert.equal(view.name, 'ready')
    assert.equal(view.code, 'MAYA')
    assert.equal(view.stats.referrals[0].name, 'Glow Skincare')
    same(
        calls.map((c) => [c.url, c.body]),
        [
            [API + '/join' + PIN, { member_token: 'tok-1', auto: true, from: 'refer-earn' }],
            [API + '/stats' + PIN, { member_token: 'tok-1' }],
        ],
    )
})

test('shows the code even when the referrals fail to load', async () => {
    const { api } = load({ join: JOIN_READY, stats: { status: 500, body: { ok: false, error: 'server_error' } } })
    const view = await api.load({ base: API, memberstack: signedIn() })
    assert.equal(view.name, 'ready')
    assert.equal(view.stats, null)
})

test('asks nothing when signed out, and does not ask for referrals without a code', async () => {
    const out = load({ join: JOIN_READY })
    assert.equal((await out.api.load({ base: API, memberstack: signedOut })).name, 'signed-out')
    assert.equal((await out.api.load({ base: API, memberstack: null })).name, 'signed-out')
    assert.equal(out.calls.length, 0)

    const brand = load({ join: { status: 200, body: { ok: true, status: 'not_eligible' } } })
    assert.equal((await brand.api.load({ base: API, memberstack: signedIn() })).name, 'not-eligible')
    same(brand.calls.map((c) => c.url), [API + '/join' + PIN])

    const offline = load({ join: { throws: true } })
    same(await offline.api.load({ base: API, memberstack: signedIn() }), { name: 'error', reason: 'network' })
})

test('the note for each state, with a way forward where there is one', () => {
    const { api } = load()
    const note = (name) => api.noteNode(name)
    assert.equal(note('signed-out').textContent, 'Log in to see your code and referrals. Log in')
    const link = (node) => node.children.find((c) => c.tagName === 'a')
    assert.equal(link(note('signed-out')).attrs.href, '/login?next=%2Frefer-earn')
    assert.equal(link(note('not-joined')).attrs.href, '/friends?from=refer-earn')
    assert.equal(link(note('suspended')), undefined)
    assert.equal(note('anything-else').textContent, 'We could not load your referral details. Refresh the page to try again.')
    assert.equal(note('pending').attrs.role, 'status')
})
