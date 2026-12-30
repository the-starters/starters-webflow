/**
 * Affiliate code at checkout: a Brand who came through an affiliate link gets that
 * affiliate's promo code at Stripe checkout without typing it.
 *
 *   1. Picks the link token. In order: the ts_aff cookie that affiliate-ref.js keeps (so the
 *      code always matches the affiliate the visit is credited to), then the token this
 *      script saved earlier (first link wins, for 60 days, like the cookie), then ?via= or
 *      ?ref= in this page's address.
 *   2. Asks aff-api POST /code {via} for the affiliate's current code, once per browser
 *      session (a new session asks again, so a retired code is not reused).
 *   3. Sets data-ms-coupon="promo_..." on the page's Memberstack price buttons
 *      ([data-ms-price:add]). Memberstack reads that attribute when the button is clicked and
 *      sends it to Stripe checkout as couponId; v3/membership-checkout-authority.js replays the
 *      same click, so its gate is unchanged. A button that already has a data-ms-coupon set in
 *      Webflow is left alone. Buttons added later get the code when clicked.
 *
 * On thestarters.com the token is also kept in the ts_aff cookie on .thestarters.com, because a
 * Brand can join and pay in the app too and app.thestarters.com cannot read this site's storage.
 * It holds {t: token, at: first seen (ms), d: days} and ends with the token's 60 days. A ts_aff
 * cookie that already names an affiliate is left alone.
 *
 * With no token, no code, or a failed lookup nothing changes: checkout works as before and the
 * Brand can still type a code. Only a Stripe promotion code ID (promo_...) is ever set, so the
 * invoice carries the affiliate's code and aff-stripe-sync credits the right affiliate.
 *
 * Hosts: www.thestarters.com, thestarters.com, the webflow.io staging site and localhost. Any
 * other host does nothing. A page only runs this file once a site script loads it.
 *
 * The aff-api address is window.STARTERS_AFF_API_BASE when it is https (staging sets it to the
 * staging function), else production. No secret of any kind is in this file.
 */
;(function () {
    'use strict'

    var HOSTS = {
        'www.thestarters.com': true,
        'thestarters.com': true,
        'the-starters-3-0.webflow.io': true,
        localhost: true,
        '127.0.0.1': true,
    }
    var hostname = String((window.location && window.location.hostname) || '').toLowerCase()
    if (!HOSTS[hostname] || window.StartersAffiliateCheckoutCode) return

    var DEFAULT_API_BASE = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
    /** Supabase runs the function next to the database; see affiliate-join.js. */
    var FUNCTION_REGION = 'ap-southeast-1'
    var PRICE_SELECTOR = '[data-ms-price\\:add]'
    var COOKIE_NAME = 'ts_aff'
    var TOKEN_KEY = 'ts:aff:via'
    var ANSWER_KEY = 'ts:aff:code'
    var PARAMS = ['via', 'ref']
    var KEEP_DAYS = 60
    var KEEP_MS = KEEP_DAYS * 86400000
    /** The hosts that can share a cookie with the app, and the domain they share. */
    var SHARED_HOSTS = { 'www.thestarters.com': true, 'thestarters.com': true }
    var SHARED_DOMAIN = '.thestarters.com'
    var TOKEN_RE = /^[a-z0-9-]{1,64}$/
    var PROMO_RE = /^promo_[A-Za-z0-9]{1,64}$/

    var promo = null
    var token = null

    var log = function (message) {
        try {
            console.info('[affiliate-checkout-code] ' + message)
        } catch (error) {
            /* no console */
        }
    }

    /** Lowercased token when it is a valid link token, else null. */
    var cleanToken = function (raw) {
        if (typeof raw !== 'string') return null
        var value = raw.trim().toLowerCase()
        return TOKEN_RE.test(value) ? value : null
    }

    var readJson = function (store, key) {
        try {
            var raw = window[store].getItem(key)
            return raw ? JSON.parse(raw) : null
        } catch (error) {
            return null
        }
    }

    var writeJson = function (store, key, value) {
        try {
            window[store].setItem(key, JSON.stringify(value))
        } catch (error) {
            /* blocked storage only means the next page looks again */
        }
    }

    /** Keeps the token where the app can read it, until the 60 days that began at `at` are over. */
    var shareToken = function (value, at) {
        if (!SHARED_HOSTS[hostname]) return
        try {
            document.cookie =
                COOKIE_NAME + '=' + encodeURIComponent(JSON.stringify({ t: value, at: at, d: KEEP_DAYS })) +
                '; max-age=' + Math.max(0, Math.floor((at + KEEP_MS - Date.now()) / 1000)) +
                '; path=/; domain=' + SHARED_DOMAIN + '; SameSite=Lax; Secure'
        } catch (error) {
            /* blocked cookies only mean the app opens checkout without the code */
        }
    }

    /** The token in the ts_aff cookie (the link tracker's or this script's), or null. */
    var cookieToken = function () {
        try {
            var parts = String(document.cookie || '').split(';')
            for (var i = 0; i < parts.length; i += 1) {
                var part = parts[i].trim()
                if (part.indexOf(COOKIE_NAME + '=') !== 0) continue
                var value = JSON.parse(decodeURIComponent(part.slice(COOKIE_NAME.length + 1)))
                return cleanToken(value && value.t)
            }
        } catch (error) {
            /* a broken cookie reads as absent */
        }
        return null
    }

    var urlToken = function () {
        try {
            var params = new URLSearchParams((window.location && window.location.search) || '')
            for (var i = 0; i < PARAMS.length; i += 1) {
                var value = cleanToken(params.get(PARAMS[i]))
                if (value) return value
            }
        } catch (error) {
            /* no usable address */
        }
        return null
    }

    /** Cookie first, then the saved first link (60 days), then this page's link, which is saved. */
    var pickToken = function () {
        var fromCookie = cookieToken()
        if (fromCookie) return fromCookie
        var saved = readJson('localStorage', TOKEN_KEY)
        var savedToken = saved && cleanToken(saved.t)
        if (savedToken && typeof saved.at === 'number' && Date.now() - saved.at < KEEP_MS) {
            shareToken(savedToken, saved.at)
            return savedToken
        }
        var fromUrl = urlToken()
        if (fromUrl) {
            var now = Date.now()
            writeJson('localStorage', TOKEN_KEY, { t: fromUrl, at: now })
            shareToken(fromUrl, now)
        }
        return fromUrl
    }

    /** The aff-api base: window.STARTERS_AFF_API_BASE if it is https (or local), else production. */
    var apiBase = function () {
        var value = window.STARTERS_AFF_API_BASE
        if (typeof value === 'string' && value.trim()) {
            var url = value.trim().replace(/\/+$/, '')
            if (/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/.test(url)) {
                return url
            }
            log('ignored the aff-api address (not https)')
        }
        return DEFAULT_API_BASE
    }

    var routeUrl = function (base, route) {
        var url = base + '/' + route
        return /^https:\/\/[^/]+\.supabase\.co\/functions\//.test(base) ? url + '?forceFunctionRegion=' + FUNCTION_REGION : url
    }

    /**
     * The affiliate's code for the token: {status: 'ready', promo, code} or {status: 'none'},
     * from this session's saved answer when there is one. null when the lookup failed.
     */
    var lookup = async function (value) {
        var saved = readJson('sessionStorage', ANSWER_KEY)
        if (saved && saved.t === value && (saved.status === 'none' || (saved.status === 'ready' && PROMO_RE.test(saved.promo)))) {
            return saved
        }
        try {
            var response = await window.fetch(routeUrl(apiBase(), 'code'), {
                method: 'POST',
                headers: { 'content-type': 'text/plain;charset=UTF-8' },
                body: JSON.stringify({ via: value }),
            })
            var reply = await response.json().catch(function () {
                return null
            })
            if (response.status !== 200 || !reply || reply.ok !== true) {
                log('lookup failed (' + response.status + ')')
                return null
            }
            var answer
            if (reply.status === 'ready' && typeof reply.promotionCodeId === 'string' && PROMO_RE.test(reply.promotionCodeId)) {
                answer = { t: value, status: 'ready', promo: reply.promotionCodeId, code: typeof reply.code === 'string' ? reply.code : null }
            } else if (reply.status === 'none') {
                answer = { t: value, status: 'none' }
            } else {
                log('lookup gave no usable code')
                return null
            }
            writeJson('sessionStorage', ANSWER_KEY, answer)
            return answer
        } catch (error) {
            log('lookup failed (offline)')
            return null
        }
    }

    /** Sets the code on one price button unless Webflow already gave it a coupon. */
    var applyTo = function (el) {
        if (!promo || !el || typeof el.getAttribute !== 'function') return
        if (el.hasAttribute('data-ms-coupon') && !el.hasAttribute('data-aff-coupon')) return
        el.setAttribute('data-ms-coupon', promo)
        el.setAttribute('data-aff-coupon', token)
    }

    var applyAll = function () {
        try {
            var buttons = document.querySelectorAll(PRICE_SELECTOR)
            for (var i = 0; i < buttons.length; i += 1) applyTo(buttons[i])
        } catch (error) {
            /* nothing to mark */
        }
    }

    /** Capture phase on window runs before Memberstack's own button listeners read the attribute. */
    var onClick = function (event) {
        var target = event && event.target
        if (!promo || !target || typeof target.closest !== 'function') return
        applyTo(target.closest(PRICE_SELECTOR))
    }

    var run = async function () {
        token = pickToken()
        if (!token) return
        var answer = await lookup(token)
        if (!answer || answer.status !== 'ready') return
        promo = answer.promo
        applyAll()
        log('code ' + (answer.code || '') + ' set for checkout')
    }

    window.addEventListener('click', onClick, true)
    var ready = new Promise(function (resolve) {
        var start = function () {
            run().then(resolve, resolve)
        }
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
        else start()
    })

    window.StartersAffiliateCheckoutCode = { ready: ready, pickToken: pickToken, lookup: lookup }
})()
