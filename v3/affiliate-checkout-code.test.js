const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(require.resolve('./affiliate-checkout-code.js'), 'utf8')
const API = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
const STAGING_API = 'https://xtxhdrjmjxqhcljkflas.supabase.co/functions/v1/aff-api'
const PIN = '?forceFunctionRegion=ap-southeast-1'
const DAY_MS = 86400000
const NOW = Date.UTC(2026, 11, 17, 12)

const READY = {
    status: 200,
    body: {
        ok: true,
        status: 'ready',
        code: 'MAYA',
        promotionCodeId: 'promo_1MayaTest',
        discount: { amountOffCents: 10000, percentOff: null, duration: 'repeating' },
    },
}
const NONE = { status: 200, body: { ok: true, status: 'none' } }

/** A small stand-in for a DOM element: attributes, closest() and nothing else. */
class El {
    constructor(attrs = {}, parent = null) {
        this.attrs = { ...attrs }
        this.parentNode = parent
    }
    getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null
    }
    hasAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attrs, name)
    }
    setAttribute(name, value) {
        this.attrs[name] = String(value)
    }
    removeAttribute(name) {
        delete this.attrs[name]
    }
    matches(selector) {
        return selector === '[data-ms-price\\:add]' && this.hasAttribute('data-ms-price:add')
    }
    closest(selector) {
        for (let node = this; node; node = node.parentNode) if (node.matches(selector)) return node
        return null
    }
}

/** A page with a monthly and an annual price button, a button with its own coupon, and a plain link. */
function pricingPage() {
    return {
        monthly: new El({ 'data-ms-price:add': 'prc_3-0-premium-monthly-ge4a00iw' }),
        annual: new El({ 'data-ms-price:add': 'prc_3-0-premium-annual-nt3d0pjh' }),
        own: new El({ 'data-ms-price:add': 'prc_3-0-premium-monthly-ge4a00iw', 'data-ms-coupon': 'STAFFPICK' }),
        plain: new El({ href: '/contact' }),
    }
}

function storage(initial = {}, opts = {}) {
    const data = { ...initial }
    return {
        data,
        getItem(key) {
            if (opts.blocked) throw new Error('blocked')
            return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null
        },
        setItem(key, value) {
            if (opts.blocked) throw new Error('blocked')
            data[key] = String(value)
        },
        removeItem(key) {
            if (opts.blocked) throw new Error('blocked')
            delete data[key]
        },
    }
}

/**
 * Runs the script on a fake page. Returns the elements, the recorded fetch calls, the click
 * listeners it added and both storages, after the run has finished.
 */
async function load(opts = {}) {
    const calls = []
    const listeners = []
    const els = opts.els || pricingPage()
    let extra = []
    const window = {
        location: {
            hostname: opts.hostname || 'the-starters-3-0.webflow.io',
            pathname: '/pricing',
            search: opts.search || '',
        },
        fetch: async (url, init) => {
            calls.push({ url, body: JSON.parse(init.body), headers: init.headers })
            const answer = opts.answer || READY
            if (answer.throws) throw new Error('offline')
            return { status: answer.status, json: async () => answer.body }
        },
        localStorage: opts.local || storage(),
        sessionStorage: opts.session || storage(),
        addEventListener(type, fn, capture) {
            listeners.push({ type, fn, capture })
        },
    }
    window.window = window
    window.STARTERS_AFF_API_BASE = opts.globalBase === undefined ? STAGING_API : opts.globalBase
    const cookiesSet = []
    const document = {
        readyState: 'complete',
        get cookie() {
            return opts.cookie || ''
        },
        set cookie(value) {
            if (opts.cookiesBlocked) throw new Error('blocked')
            cookiesSet.push(value)
        },
        querySelectorAll(selector) {
            assert.equal(selector, '[data-ms-price\\:add]')
            return Object.values(els).concat(extra).filter((el) => el.matches(selector))
        },
        addEventListener() {},
    }
    const FixedDate = class extends Date {
        static now() {
            return NOW
        }
    }
    vm.runInNewContext(source, {
        window,
        document,
        console,
        setTimeout,
        Promise,
        Date: FixedDate,
        JSON,
        URLSearchParams,
        encodeURIComponent,
        decodeURIComponent,
    })
    const api = window.StartersAffiliateCheckoutCode
    if (api && api.ready) await api.ready
    return {
        api,
        els,
        calls,
        cookiesSet,
        listeners,
        local: window.localStorage,
        session: window.sessionStorage,
        addButton(el) {
            extra = extra.concat(el)
        },
    }
}

const coupon = (el) => el.getAttribute('data-ms-coupon')
const tsAff = (value) => 'other=1; ts_aff=' + encodeURIComponent(JSON.stringify(value)) + '; last=2'

test('a ?via= link looks up the code and sets it on the price buttons', async () => {
    const page = await load({ search: '?via=Maya&utm_source=ig' })
    assert.equal(page.calls.length, 1)
    assert.equal(page.calls[0].url, STAGING_API + '/code' + PIN)
    assert.deepEqual(page.calls[0].body, { via: 'maya' })
    assert.equal(page.calls[0].headers['content-type'], 'text/plain;charset=UTF-8')
    assert.equal(coupon(page.els.monthly), 'promo_1MayaTest')
    assert.equal(coupon(page.els.annual), 'promo_1MayaTest')
    assert.equal(coupon(page.els.own), 'STAFFPICK', 'a coupon set in Webflow stays')
    assert.equal(coupon(page.els.plain), null)
    assert.equal(page.els.monthly.getAttribute('data-aff-coupon'), 'maya')
    assert.deepEqual(JSON.parse(page.local.data['ts:aff:via']), { t: 'maya', at: NOW })
    assert.deepEqual(JSON.parse(page.session.data['ts:aff:code']), { t: 'maya', status: 'ready', promo: 'promo_1MayaTest', code: 'MAYA' })
})

test('?ref= works the same way as ?via=', async () => {
    const page = await load({ search: '?ref=maya' })
    assert.deepEqual(page.calls[0].body, { via: 'maya' })
    assert.equal(coupon(page.els.monthly), 'promo_1MayaTest')
})

test('no link token: no lookup and no change', async () => {
    const page = await load({ search: '?utm_source=ig' })
    assert.equal(page.calls.length, 0)
    assert.equal(coupon(page.els.monthly), null)
    assert.deepEqual(page.local.data, {})
})

test('the next page in the same session uses the saved answer without a call', async () => {
    const page = await load({
        local: storage({ 'ts:aff:via': JSON.stringify({ t: 'maya', at: NOW - DAY_MS }) }),
        session: storage({ 'ts:aff:code': JSON.stringify({ t: 'maya', status: 'ready', promo: 'promo_1MayaTest', code: 'MAYA' }) }),
    })
    assert.equal(page.calls.length, 0)
    assert.equal(coupon(page.els.monthly), 'promo_1MayaTest')
})

test('a new session looks the code up again, so a retired code is not reused', async () => {
    const page = await load({
        local: storage({ 'ts:aff:via': JSON.stringify({ t: 'maya', at: NOW - 3 * DAY_MS }) }),
        answer: NONE,
    })
    assert.equal(page.calls.length, 1)
    assert.equal(coupon(page.els.monthly), null)
    assert.equal(JSON.parse(page.session.data['ts:aff:code']).status, 'none')
})

test('the ts_aff cookie from the link tracker decides the affiliate', async () => {
    const page = await load({
        search: '?via=jane',
        cookie: tsAff({ t: 'maya', v: 'visitor-1234', at: NOW - DAY_MS, d: 60 }),
        local: storage({ 'ts:aff:via': JSON.stringify({ t: 'noel', at: NOW - DAY_MS }) }),
    })
    assert.deepEqual(page.calls[0].body, { via: 'maya' })
})

test('first link wins for 60 days, then a new link replaces it', async () => {
    const kept = await load({ search: '?via=jane', local: storage({ 'ts:aff:via': JSON.stringify({ t: 'maya', at: NOW - 59 * DAY_MS }) }) })
    assert.deepEqual(kept.calls[0].body, { via: 'maya' })
    assert.equal(JSON.parse(kept.local.data['ts:aff:via']).t, 'maya')

    const replaced = await load({ search: '?via=jane', local: storage({ 'ts:aff:via': JSON.stringify({ t: 'maya', at: NOW - 61 * DAY_MS }) }) })
    assert.deepEqual(replaced.calls[0].body, { via: 'jane' })
    assert.deepEqual(JSON.parse(replaced.local.data['ts:aff:via']), { t: 'jane', at: NOW })
})

test('a saved answer for another token is not used', async () => {
    const page = await load({
        search: '?via=maya',
        session: storage({ 'ts:aff:code': JSON.stringify({ t: 'jane', status: 'ready', promo: 'promo_1JaneTest', code: 'JANE' }) }),
    })
    assert.equal(page.calls.length, 1)
    assert.equal(coupon(page.els.monthly), 'promo_1MayaTest')
})

test('"none" changes nothing and is remembered for the session', async () => {
    const page = await load({ search: '?via=nobody', answer: NONE })
    assert.equal(coupon(page.els.monthly), null)
    assert.deepEqual(JSON.parse(page.session.data['ts:aff:code']), { t: 'nobody', status: 'none' })
})

test('a failed lookup changes nothing and is tried again on the next page', async () => {
    for (const answer of [{ status: 500, body: { ok: false, error: 'server_error' } }, { status: 429, body: { ok: false, error: 'rate_limited' } }, { throws: true }]) {
        const page = await load({ search: '?via=maya', answer })
        assert.equal(coupon(page.els.monthly), null)
        assert.equal(page.session.data['ts:aff:code'], undefined)
        assert.equal(JSON.parse(page.local.data['ts:aff:via']).t, 'maya', 'the token is still kept')
    }
})

test('only a Stripe promotion code ID is ever set on a button', async () => {
    for (const promo of ['OPsSsZUz', 'promo_<x>', 'promo_', '', null, 42, 'promo_' + 'a'.repeat(80)]) {
        const page = await load({ search: '?via=maya', answer: { status: 200, body: { ok: true, status: 'ready', code: 'MAYA', promotionCodeId: promo } } })
        assert.equal(coupon(page.els.monthly), null, String(promo))
        assert.equal(page.session.data['ts:aff:code'], undefined)
    }
})

test('malformed tokens are ignored', async () => {
    for (const search of ['?via=a%20b', '?via=../x', '?via=' + 'a'.repeat(65), '?via=', '?via=%3Cb%3E']) {
        const page = await load({ search })
        assert.equal(page.calls.length, 0, search)
    }
    const badCookie = await load({ cookie: 'ts_aff=%7Bbroken' })
    assert.equal(badCookie.calls.length, 0)
    const badSaved = await load({ local: storage({ 'ts:aff:via': '{"t":"a b","at":1}' }) })
    assert.equal(badSaved.calls.length, 0)
})

test('the live site looks the code up on the production aff-api', async () => {
    for (const hostname of ['www.thestarters.com', 'thestarters.com', 'WWW.THESTARTERS.COM']) {
        const page = await load({ hostname, search: '?via=maya', globalBase: null })
        assert.equal(page.calls.length, 1, hostname)
        assert.equal(page.calls[0].url, API + '/code' + PIN, hostname)
        assert.equal(coupon(page.els.monthly), 'promo_1MayaTest', hostname)
        assert.equal(coupon(page.els.own), 'STAFFPICK', hostname)
    }
})

test('on the live site a visit without a link token makes no call', async () => {
    const page = await load({ hostname: 'www.thestarters.com', globalBase: null })
    assert.equal(page.calls.length, 0)
    assert.equal(coupon(page.els.monthly), null)
})

test('on the live site a failed lookup leaves checkout as it was', async () => {
    for (const answer of [{ status: 404, body: { ok: false } }, { throws: true }]) {
        const page = await load({ hostname: 'www.thestarters.com', search: '?via=maya', globalBase: null, answer })
        assert.equal(coupon(page.els.monthly), null)
        assert.equal(coupon(page.els.own), 'STAFFPICK')
    }
})

/** The one cookie a page set, as {name, value, attributes}. */
function onlyCookie(page) {
    assert.equal(page.cookiesSet.length, 1)
    const [pair, ...attributes] = page.cookiesSet[0].split('; ')
    const eq = pair.indexOf('=')
    return { name: pair.slice(0, eq), value: JSON.parse(decodeURIComponent(pair.slice(eq + 1))), attributes }
}

test('on the live site the link is shared with the app in the ts_aff cookie', async () => {
    for (const hostname of ['www.thestarters.com', 'thestarters.com']) {
        const cookie = onlyCookie(await load({ hostname, search: '?via=Maya', globalBase: null }))
        assert.equal(cookie.name, 'ts_aff')
        assert.deepEqual(cookie.value, { t: 'maya', at: NOW, d: 60 })
        assert.deepEqual(cookie.attributes, ['max-age=' + 60 * 86400, 'path=/', 'domain=.thestarters.com', 'SameSite=Lax', 'Secure'], hostname)
    }
})

test('a link saved earlier is shared for the rest of its 60 days', async () => {
    const at = NOW - 59 * DAY_MS
    const page = await load({
        hostname: 'www.thestarters.com',
        search: '?via=jane',
        globalBase: null,
        local: storage({ 'ts:aff:via': JSON.stringify({ t: 'maya', at }) }),
    })
    const cookie = onlyCookie(page)
    assert.deepEqual(cookie.value, { t: 'maya', at, d: 60 })
    assert.equal(cookie.attributes[0], 'max-age=86400')
})

test('the shared cookie is read back, and one that names an affiliate is never replaced', async () => {
    const live = { hostname: 'www.thestarters.com', globalBase: null }
    const first = await load({ ...live, search: '?via=maya' })
    const next = await load({ ...live, search: '?via=jane', cookie: first.cookiesSet[0].split('; ')[0] })
    assert.deepEqual(next.calls[0].body, { via: 'maya' })
    assert.deepEqual(next.cookiesSet, [])
    const tracker = await load({ ...live, search: '?via=jane', cookie: tsAff({ t: 'noel', v: 'visitor-1234', at: NOW, d: 60 }) })
    assert.deepEqual(tracker.cookiesSet, [])
})

test('no cookie without a link, or on staging, where the app could not read it', async () => {
    assert.deepEqual((await load({ hostname: 'www.thestarters.com', globalBase: null })).cookiesSet, [])
    assert.deepEqual((await load({ search: '?via=maya' })).cookiesSet, [])
    assert.deepEqual((await load({ hostname: 'localhost', search: '?via=maya' })).cookiesSet, [])
})

test('blocked cookies do not stop the code at checkout', async () => {
    const page = await load({ hostname: 'www.thestarters.com', search: '?via=maya', globalBase: null, cookiesBlocked: true })
    assert.equal(coupon(page.els.monthly), 'promo_1MayaTest')
})

test('other hosts do nothing', async () => {
    for (const hostname of ['example.webflow.io', 'app.thestarters.com', 'thestarters.com.example', 'evilthestarters.com']) {
        const page = await load({ hostname, search: '?via=maya' })
        assert.equal(page.api, undefined, hostname)
        assert.equal(page.calls.length, 0, hostname)
        assert.equal(page.listeners.length, 0, hostname)
        assert.equal(coupon(page.els.monthly), null, hostname)
    }
})

test('a price button added after the lookup gets the code when it is clicked', async () => {
    const page = await load({ search: '?via=maya' })
    const click = page.listeners.find((l) => l.type === 'click')
    assert.ok(click && click.capture === true, 'listens in the capture phase, before Memberstack')
    const late = new El({ 'data-ms-price:add': 'prc_3-0-premium-annual-nt3d0pjh' })
    const label = new El({}, late)
    click.fn({ target: label })
    assert.equal(coupon(late), 'promo_1MayaTest')
    click.fn({ target: page.els.plain })
    assert.equal(coupon(page.els.plain), null)
    click.fn({ target: null })
})

test('blocked storage still applies the code from the link', async () => {
    const page = await load({ search: '?via=maya', local: storage({}, { blocked: true }), session: storage({}, { blocked: true }) })
    assert.equal(coupon(page.els.monthly), 'promo_1MayaTest')
})

test('the aff-api address comes from window.STARTERS_AFF_API_BASE when it is https', async () => {
    const fallback = await load({ search: '?via=maya', globalBase: 'http://evil.example' })
    assert.equal(fallback.calls[0].url, API + '/code' + PIN)
    const local = await load({ search: '?via=maya', hostname: 'localhost', globalBase: 'http://127.0.0.1:54321/functions/v1/aff-api/' })
    assert.equal(local.calls[0].url, 'http://127.0.0.1:54321/functions/v1/aff-api/code')
})
