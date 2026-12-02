const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(require.resolve('./affiliate-join.js'), 'utf8')
const API = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
const PIN = '?forceFunctionRegion=ap-southeast-1'

/**
 * Runs the script with no [data-aff-join] element, so it only exposes its
 * functions, and returns them with a fake fetch that records each call.
 */
function load(answers = {}, opts = {}) {
    const calls = []
    const storage = new Map()
    const window = {
        location: { hostname: 'www.thestarters.com', pathname: '/friends', search: opts.search ?? '?from=popup' },
        localStorage: {
            getItem: (k) => (storage.has(k) ? storage.get(k) : null),
            setItem: (k, v) => storage.set(k, String(v)),
        },
        fetch: async (url, init) => {
            calls.push({ url, init, body: JSON.parse(init.body) })
            const route = url.split('?')[0].slice(url.split('?')[0].lastIndexOf('/') + 1)
            const answer = answers[route] || { status: 404, body: { ok: false, error: 'not_found' } }
            return { status: answer.status, json: async () => answer.body }
        },
    }
    window.window = window
    const document = { readyState: 'complete', querySelector: () => null, addEventListener() {} }
    if (opts.globalBase) window.STARTERS_AFF_API_BASE = opts.globalBase
    vm.runInNewContext(source, { window, document, console, setTimeout, Promise, Date, JSON, encodeURIComponent, URLSearchParams })
    return { api: window.StartersAffiliateJoin, calls, window, storage }
}

const signedIn = (token = 'ms-token') => ({
    getCurrentMember: async () => ({ data: { id: 'mem_sb_maya1' } }),
    getMemberCookie: async () => token,
})
const signedOut = { getCurrentMember: async () => ({ data: null }), getMemberCookie: async () => null }
const mount = (attrs) => ({ getAttribute: (name) => (name in attrs ? attrs[name] : null) })

const RULES = { rewardCents: 30000, bonusTiers: [{ referrals: 3, bonus_cents: 25000 }, { referrals: 10, bonus_cents: 100000 }], holdDays: 30 }

test('shows a signed-out visitor the log-in step without calling the server', async () => {
    const { api, calls } = load()
    const view = await api.load({ base: API, memberstack: signedOut })
    assert.equal(view.name, 'signedOut')
    assert.equal(calls.length, 0)
    assert.equal(api.loginHref(), '/login?next=%2Ffriends%3Ffrom%3Dpopup')
})

test('asks /me with the member token only, and shows the invite with the rules', async () => {
    const { api, calls } = load({ me: { status: 200, body: { ok: true, status: 'none', rules: RULES } } })
    const view = await api.load({ base: API, memberstack: signedIn() })
    assert.equal(view.name, 'invite')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, API + '/me' + PIN)
    assert.deepEqual(calls[0].body, { member_token: 'ms-token' })
    assert.equal(calls[0].init.credentials, 'omit')
    assert.equal(calls[0].init.headers['content-type'], 'text/plain;charset=UTF-8')
    assert.equal(api.rewardText(view.rules), '$300')
    assert.equal(api.bonusText(view.rules), '$250 extra at 3 Brands, $1,000 extra at 10 Brands')
    assert.equal(api.payoutText(view.rules), 'Rewards are paid monthly, once 30 days have passed since the Brand paid.')
})

test('joins with the terms accepted and shows the code and link', async () => {
    const ready = {
        ok: true,
        status: 'ready',
        firstName: 'Maya',
        code: 'MAYA',
        link: 'https://www.thestarters.com/?via=maya',
        discount: { amountOffCents: 10000, percentOff: null, duration: 'once' },
        rules: RULES,
    }
    const { api, calls, storage } = load({ join: { status: 200, body: ready } })
    const view = await api.join({ base: API, memberstack: signedIn() })
    assert.deepEqual(calls[0].body, { member_token: 'ms-token', accept_terms: true, from: 'popup' })
    assert.equal(storage.get('thestarters:aff-joined:mem_sb_maya1'), '1')
    assert.equal(view.name, 'ready')
    assert.equal(view.code, 'MAYA')
    assert.equal(view.link, 'https://www.thestarters.com/?via=maya')
    assert.equal(api.discountText(view.discount), "$100 off a Brand's first month")
})

test('maps every other server answer to a page state', () => {
    const { api } = load()
    const v = (status, body) => api.viewFromReply({ status, reply: body }).name
    assert.equal(v(200, { ok: true, status: 'ready', code: null }), 'noCode')
    assert.equal(v(502, { ok: false, error: 'code_unavailable' }), 'noCode')
    assert.equal(v(200, { ok: true, status: 'pending' }), 'pending')
    assert.equal(v(200, { ok: true, status: 'suspended' }), 'suspended')
    assert.equal(v(200, { ok: true, status: 'not_eligible' }), 'notEligible')
    assert.equal(v(200, { ok: true, status: 'needs_review' }), 'needsReview')
    assert.equal(v(401, { ok: false, error: 'invalid_member' }), 'signedOut')
    assert.equal(v(429, { ok: false, error: 'rate_limited' }), 'error')
    assert.equal(v(404, { ok: false, error: 'not_found' }), 'error')
    assert.equal(v(500, null), 'error')
})

test('turns a network failure into the error state instead of throwing', async () => {
    const { api, window } = load()
    window.fetch = async () => {
        throw new Error('offline')
    }
    assert.deepEqual({ ...(await api.load({ base: API, memberstack: signedIn() })) }, { name: 'error', reason: 'network' })
})

test('takes the API base only from https or a local preview, and terms links only from safe values', () => {
    const { api } = load()
    assert.equal(api.apiBase(mount({})), API)
    assert.equal(api.apiBase(mount({ 'data-aff-api': 'https://abc.supabase.co/functions/v1/aff-api/' })), 'https://abc.supabase.co/functions/v1/aff-api')
    assert.equal(api.apiBase(mount({ 'data-aff-api': 'http://localhost:8787/aff-api' })), 'http://localhost:8787/aff-api')
    assert.equal(api.apiBase(mount({ 'data-aff-api': 'http://evil.example/aff-api' })), API)
    assert.equal(api.apiBase(mount({ 'data-aff-api': 'javascript:alert(1)' })), API)
    assert.equal(api.termsUrl(mount({ 'data-aff-terms-url': '/friends-terms' })), '/friends-terms')
    assert.equal(api.termsUrl(mount({ 'data-aff-terms-url': 'javascript:alert(1)' })), null)
})

test('writes money and discounts plainly', () => {
    const { api } = load()
    assert.equal(api.rewardText(null), null)
    assert.equal(api.bonusText({ bonusTiers: [] }), null)
    assert.equal(api.discountText({ amountOffCents: 2550, duration: 'forever' }), '$25.50 off every month for Brands')
    assert.equal(api.discountText({ percentOff: 20, duration: 'repeating' }), '20% off for Brands')
    assert.equal(api.discountText(null), null)
    assert.equal(api.payoutText(null), 'Rewards are paid monthly.')
})

test('sends ?from= only when it is a short lowercase name', async () => {
    const ready = { ok: true, status: 'ready', code: 'MAYA', link: 'https://www.thestarters.com/?via=maya' }
    for (const [search, expected] of [['', undefined], ['?from=Popup', undefined], ['?from=%3Cscript%3E', undefined], ['?from=email-june', 'email-june']]) {
        const { api, calls } = load({ join: { status: 200, body: ready } }, { search })
        await api.join({ base: API, memberstack: signedIn() })
        assert.equal(calls[0].body.from, expected, search)
    }
})

test('remembers a joined member for the pop-up, and nobody who has not joined', async () => {
    const none = load({ me: { status: 200, body: { ok: true, status: 'none', rules: RULES } } })
    await none.api.load({ base: API, memberstack: signedIn() })
    assert.equal(none.storage.size, 0)
    const pending = load({ me: { status: 200, body: { ok: true, status: 'pending' } } })
    await pending.api.load({ base: API, memberstack: signedIn() })
    assert.equal(pending.storage.get('thestarters:aff-joined:mem_sb_maya1'), '1')
})

test('runs the Supabase function next to the database, but leaves a local preview alone', () => {
    const { api } = load()
    assert.equal(api.endpoint(API, 'join'), API + '/join?forceFunctionRegion=ap-southeast-1')
    assert.equal(api.endpoint('https://branch.supabase.co/functions/v1/aff-api', 'me'), 'https://branch.supabase.co/functions/v1/aff-api/me?forceFunctionRegion=ap-southeast-1')
    assert.equal(api.endpoint('http://localhost:8787/aff-api', 'me'), 'http://localhost:8787/aff-api/me')
})

test('uses window.STARTERS_AFF_API_BASE when the element has no data-aff-api', () => {
    const { api } = load({}, { globalBase: 'https://branch.supabase.co/functions/v1/aff-api' })
    assert.equal(api.apiBase(mount({})), 'https://branch.supabase.co/functions/v1/aff-api')
    assert.equal(api.apiBase(mount({ 'data-aff-api': 'https://other.supabase.co/functions/v1/aff-api' })), 'https://other.supabase.co/functions/v1/aff-api')
    const bad = load({}, { globalBase: 'http://evil.example/aff-api' })
    assert.equal(bad.api.apiBase(mount({})), API)
})

test('in the pop-up it asks for the code with no form, as coming from the pop-up', async () => {
    const ready = { ok: true, status: 'ready', code: 'MAYA', link: 'https://www.thestarters.com/?via=maya', rules: RULES }
    const { api, calls, storage } = load({ join: { status: 200, body: ready } }, { search: '' })
    const view = await api.load({ base: API, memberstack: signedIn(), mode: 'popup', from: 'popup' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, API + '/join' + PIN)
    assert.deepEqual(calls[0].body, { member_token: 'ms-token', auto: true, from: 'popup' })
    assert.equal(view.name, 'ready')
    assert.equal(storage.get('thestarters:aff-joined:mem_sb_maya1'), '1')
})

test('in the pop-up, with automatic enrolment off, a new Starter gets the terms box', async () => {
    const { api } = load({ join: { status: 200, body: { ok: true, status: 'none', rules: RULES } } }, { search: '' })
    const view = await api.load({ base: API, memberstack: signedIn(), mode: 'popup', from: 'popup' })
    assert.equal(view.name, 'invite')
})

test('the page still only looks first, and its form still sends the terms', async () => {
    const { api, calls } = load({
        me: { status: 200, body: { ok: true, status: 'none', rules: RULES } },
        join: { status: 200, body: { ok: true, status: 'ready', code: 'MAYA' } },
    }, { search: '' })
    await api.load({ base: API, memberstack: signedIn(), mode: 'page' })
    await api.join({ base: API, memberstack: signedIn(), mode: 'page' })
    assert.equal(calls[0].url, API + '/me' + PIN)
    assert.deepEqual(calls[1].body, { member_token: 'ms-token', accept_terms: true })
})

test('tells the pop-up from the page, and where a sign-up came from', () => {
    const { api } = load({}, { search: '?from=email' })
    assert.equal(api.modeOf(mount({ 'data-aff-join': 'popup' })), 'popup')
    assert.equal(api.modeOf(mount({ 'data-aff-join': '' })), 'page')
    assert.equal(api.fromFor(mount({ 'data-aff-join': 'popup' })), 'popup')
    assert.equal(api.fromFor(mount({ 'data-aff-join': 'popup', 'data-aff-from': 'dashboard-cta' })), 'dashboard-cta')
    assert.equal(api.fromFor(mount({ 'data-aff-join': '' })), 'email')
    assert.equal(api.fromFor(mount({ 'data-aff-join': '', 'data-aff-from': 'Bad Value' })), 'email')
})

test('the pop-up says what the code is for; the page says the Starter is in', () => {
    const { api } = load()
    assert.deepEqual({ ...api.readyCopy({ rules: RULES, firstName: 'Maya' }, 'popup') }, {
        heading: 'Earn $300 for every Brand you bring',
        text: 'Share your code with Brands that hire freelancers. When a Brand enters it at checkout and pays, you get $300.',
    })
    assert.deepEqual({ ...api.readyCopy({ rules: RULES, firstName: 'Maya' }, 'page') }, {
        heading: 'You’re in, Maya',
        text: 'Ask the Brand to enter your code at checkout. That is how the $300 is credited to you.',
    })
})
