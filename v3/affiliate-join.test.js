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
    if (opts.dom) {
        document.createElement = (tag) => new FakeNode(tag)
        document.createTextNode = (text) => new FakeNode('#text', text)
        document.getElementById = () => null
        document.head = new FakeNode('head')
        document.body = opts.body
    }
    if (opts.globalBase) window.STARTERS_AFF_API_BASE = opts.globalBase
    vm.runInNewContext(source, { window, document, console, setTimeout, Promise, Date, JSON, encodeURIComponent, URLSearchParams })
    return { api: window.StartersAffiliateJoin, calls, window, storage, document }
}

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
    addEventListener(name, handler) {
        this['on' + name] = handler
    }
    appendChild(child) {
        this.children.push(child)
        return child
    }
    get textContent() {
        return this.tagName === '#text' ? this.text : this.children.map((c) => c.textContent).join('')
    }
    set textContent(value) {
        this.children = value === '' ? [] : [new FakeNode('#text', value)]
    }
}

/** Every element under `node` (itself included) whose class list has `name`. */
const byClass = (node, name) => {
    const found = (node.className || '').split(/\s+/).includes(name) ? [node] : []
    return found.concat(...node.children.map((c) => byClass(c, name)))
}
const byTag = (node, tag) => (node.tagName === tag ? [node] : []).concat(...node.children.map((c) => byTag(c, tag)))
const texts = (node, name) => byClass(node, name).map((n) => n.textContent)

const signedIn = (token = 'ms-token') => ({
    getCurrentMember: async () => ({ data: { id: 'mem_sb_maya1' } }),
    getMemberCookie: async () => token,
})
const signedOut = { getCurrentMember: async () => ({ data: null }), getMemberCookie: async () => null }
const mount = (attrs) => ({ getAttribute: (name) => (name in attrs ? attrs[name] : null) })

const RULES = { rewardCents: 30000, bonusTiers: [{ referrals: 3, bonus_cents: 25000 }, { referrals: 10, bonus_cents: 100000 }], holdDays: 30 }
const V2_RULES = {
    rewardCents: 30000,
    tierWindow: 'lifetime',
    holdDays: 30,
    bonusTiers: [
        { referrals: 3, bonus_cents: 25000 },
        { referrals: 5, bonus_cents: 50000 },
        { referrals: 10, bonus_cents: 100000 },
        { referrals: 20, bonus_cents: 200000, prize: 'a MacBook Pro' },
        { referrals: 50, bonus_cents: 1000000, prize: 'an all-inclusive trip' },
    ],
}
const READY = { ok: true, status: 'ready', code: 'MAYA', link: 'https://www.thestarters.com/?via=maya', rules: V2_RULES }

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
    assert.equal(api.kitUrl(mount({ 'data-aff-kit-url': '/refer-earn' })), '/refer-earn')
    assert.equal(api.kitUrl(mount({ 'data-aff-kit-url': 'javascript:alert(1)' })), null)
    assert.equal(api.kitUrl(mount({})), null)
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

test('the page says the Starter is in', () => {
    const { api } = load()
    assert.deepEqual({ ...api.readyCopy({ rules: RULES, firstName: 'Maya' }) }, {
        heading: 'You’re in, Maya',
        text: 'Ask the Brand to enter your code at checkout. That is how the $300 is credited to you.',
    })
})

test('the pop-up offer comes from the rules: reward, each tier, and its prize', () => {
    const { api } = load()
    assert.deepEqual(api.tierRows(V2_RULES).map((r) => ({ ...r })), [
        { brands: '3 Brands', amount: '$250', prize: null },
        { brands: '5 Brands', amount: '$500', prize: null },
        { brands: '10 Brands', amount: '$1,000', prize: null },
        { brands: '20 Brands', amount: '$2,000', prize: 'a MacBook Pro' },
        { brands: '50 Brands', amount: '$10,000', prize: 'an all-inclusive trip' },
    ])
    assert.deepEqual({ ...api.offerCopy(V2_RULES) }, {
        headline: 'Earn $300 Per Brand You Refer',
        intro: 'Earn $300 per referred Brand, plus the following bonuses:',
    })
    assert.equal(api.detailText(V2_RULES), 'The more Brands you refer, the more you earn. Refer businesses and earn big bonuses like $10,000 cash and an all-inclusive trip.')
    assert.equal(api.bonusText(V2_RULES).split(', ')[3], '$2,000 extra plus a MacBook Pro at 20 Brands')
})

test('the pop-up offer follows rule changes: other amounts, a tier window, a prize only, no tiers', () => {
    const { api } = load()
    const changed = { rewardCents: 45000, tierWindow: 'calendar_year', bonusTiers: [{ referrals: 1, bonus_cents: 0, prize: 'a team dinner' }, { referrals: 4, bonus_cents: 0 }] }
    assert.deepEqual(api.tierRows(changed).map((r) => ({ ...r })), [{ brands: '1 Brand', amount: null, prize: 'a team dinner' }])
    assert.deepEqual({ ...api.offerCopy(changed) }, {
        headline: 'Earn $450 Per Brand You Refer',
        intro: 'Earn $450 per referred Brand, plus the following bonuses for Brands referred in the same calendar year:',
    })
    assert.equal(api.detailText(changed), 'The more Brands you refer, the more you earn. Refer businesses and earn big bonuses like a team dinner.')
    const flat = { rewardCents: 30000, bonusTiers: [] }
    assert.equal(api.offerCopy(flat).intro, 'Earn $300 for every Brand that signs up with your code and pays.')
    assert.equal(api.detailText(flat), 'Share your code with Brands that hire freelancers. When a Brand signs up with it and pays, you earn $300.')
    assert.equal(api.offerCopy(null), null)
})

test('the pop-up draws the V2 design: code and link with Copy, the offer beside them', () => {
    const { api } = load({}, { dom: true })
    const view = api.viewFromReply({ status: 200, reply: READY })
    const [root] = api.buildView(view, { mode: 'popup', termsUrl: '/friends-terms', kitUrl: null })
    assert.equal(root.className, 'aj-v2')
    const [body, offer] = root.children
    assert.equal(body.className, 'aj-body')
    assert.deepEqual(texts(body, 'aj-tag'), ['Refer & Earn'])
    assert.equal(byTag(body, 'h2')[0].textContent, 'Share The Starters with Brands you know')
    assert.deepEqual(texts(body, 'aj-label'), ['Your code', 'Your link'])
    assert.deepEqual(texts(body, 'aj-value'), ['MAYA', 'thestarters.com/?via=maya'])
    assert.deepEqual(byTag(body, 'button').map((b) => [b.textContent, b.getAttribute('aria-label')]), [['Copy', 'Copy code'], ['Copy', 'Copy link']])
    assert.equal(byClass(body, 'aj-primary').length, 0, 'no share kit button without data-aff-kit-url')
    assert.deepEqual(texts(offer, 'aj-offer-title'), ['Earn $300 Per Brand You Refer'])
    assert.deepEqual(texts(offer, 'aj-tier'), [
        'Refer 3 Brands, and get$250',
        'Refer 5 Brands, and get$500',
        'Refer 10 Brands, and get$1,000',
        'Refer 20 Brands, and get$2,000plus a MacBook Pro',
        'Refer 50 Brands, and get$10,000plus an all-inclusive trip',
    ])
    assert.equal(byTag(offer, 'a').length, 0, 'no terms line or link in the pop-up')
    assert.equal(byTag(offer, 'p').map((p) => p.textContent).join(' ').includes('terms'), false)
})

test('the pop-up links the share kit when set, and drops the offer when the rules are missing', () => {
    const { api } = load({}, { dom: true })
    const view = api.viewFromReply({ status: 200, reply: { ...READY, rules: undefined } })
    const [root] = api.buildView(view, { mode: 'popup', termsUrl: null, kitUrl: '/refer-earn' })
    assert.equal(root.className, 'aj-v2 aj-v2--single')
    assert.equal(root.children.length, 1)
    const kit = byClass(root, 'aj-primary')[0]
    assert.equal(kit.getAttribute('href'), '/refer-earn')
    assert.equal(kit.textContent, 'Open your share kit→')
    assert.equal(byTag(root, 'p')[0].textContent, 'Share your code with Brands that hire freelancers. When a Brand signs up with it and pays, you earn a reward.')
})

for (const [name, label, pageClass, popupClass] of [
    ['signedOut', 'Log in', 'aj-btn', 'aj-btn aj-primary'],
    ['noCode', 'Try again', 'aj-btn', 'aj-btn aj-outline'],
    ['error', 'Try again', 'aj-btn aj-secondary', 'aj-btn aj-outline'],
]) {
    test(name + ' keeps the page button and uses the pop-up style', () => {
        const { api } = load({}, { dom: true })
        for (const [mode, expected] of [['page', pageClass], ['popup', popupClass]]) {
            const nodes = api.buildView({ name }, { mode, onRetry() {} })
            const button = nodes.flatMap((node) => byClass(node, 'aj-btn')).find((node) => node.textContent === label)
            assert.equal(button.className, expected)
        }
    })
}

test('invite keeps its button style through acceptance and code creation on the page and in the pop-up', () => {
    const { api } = load({}, { dom: true })
    for (const [mode, expected] of [['page', 'aj-btn'], ['popup', 'aj-btn aj-primary']]) {
        const nodes = api.buildView({ name: 'invite', rules: RULES }, { mode, onJoin() {} })
        const [box] = nodes.flatMap((node) => byTag(node, 'input'))
        const [button] = nodes.flatMap((node) => byTag(node, 'button'))
        assert.equal(button.textContent, 'Get my code')
        assert.equal(button.getAttribute('disabled'), '')
        assert.equal(button.className, expected)
        box.checked = true
        box.onchange()
        assert.equal(button.disabled, false)
        assert.equal(button.className, expected)
        button.onclick()
        assert.equal(button.textContent, 'Creating your code…')
        assert.equal(button.disabled, true)
        assert.equal(button.className, expected)
    }
})

test('the injected terms checkbox rule overrides the site input reset', () => {
    const body = new FakeNode('div')
    body.nodeType = 1
    body.matches = (selector) => selector === '[data-aff-join]'
    body.setAttribute('data-aff-join', 'popup')
    const dialog = new FakeNode('dialog')
    dialog.hasAttribute = (name) => dialog.getAttribute(name) !== null
    body.closest = () => dialog
    const { document } = load({}, { dom: true, body })
    const css = document.head.children[0].textContent
    const rule = css.match(/\.aff-join \.aj-terms input\{([^}]+)\}/)[1]
    assert.match(rule, /(?:^|;)appearance:auto\s*!important/)
    assert.match(rule, /-webkit-appearance:auto\s*!important/)
    assert.match(rule, /height:18px\s*!important/)
    assert.match(css, /\.aff-join--popup \.aj-terms input\{accent-color:var\(--aj-ink\)/)
})

test('the page keeps its own layout, and other pop-up states sit in the same columns', () => {
    const { api } = load({}, { dom: true })
    const page = api.buildView(api.viewFromReply({ status: 200, reply: { ...READY, firstName: 'Maya' } }), { mode: 'page', termsUrl: null })
    assert.equal(page[0].tagName, 'h2')
    assert.equal(page[0].textContent, 'You’re in, Maya')
    const [pending] = api.buildView({ name: 'pending' }, { mode: 'popup', termsUrl: null })
    assert.equal(pending.className, 'aj-v2 aj-v2--single')
    assert.equal(byTag(pending, 'h2')[0].textContent, 'Thanks for joining')
})
