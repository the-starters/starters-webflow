/**
 * Affiliate sign-up page: "Friends of The Starters".
 *
 * @release unreleased
 *
 * A signed-in Starter opens this page (the site pop-up's button links here),
 * accepts the terms and gets their promo code and link straight away. Brands
 * who enter the code at checkout get the discount, and the Starter is credited.
 * Opening the page again shows the same code. No Rewardful anywhere.
 *
 * Webflow needs one element and this script:
 *
 *   <div data-aff-join data-aff-terms-url="/friends-terms"></div>
 *   <script defer src="https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@<ref>/v3/affiliate-join.js"></script>
 *
 * In the site pop-up (a CMS dialog on /modals, global-embeds/modal/), the
 * element is `<div data-aff-join="popup"></div>` inside the dialog, and the
 * script is loaded on the pages where the pop-up can open. The script finds
 * elements added after the page loaded, waits until their dialog opens, then
 * asks for the member's code with no form (POST /join {auto: true}): someone
 * already in the program sees their code and link, and a new Starter is
 * enrolled when the program rules have "Enroll new Starters automatically" on.
 * With that switch off, the pop-up shows the terms box and Get my code instead.
 *
 * Optional attributes on the element:
 *   data-aff-api        aff-api base URL (https only, or http://localhost for a
 *                       local preview). Default: window.STARTERS_AFF_API_BASE
 *                       when set (https), else the production function.
 *   data-aff-terms-url  where the terms link goes; without it the terms line
 *                       has no link.
 *
 * The backend is the aff-api Supabase edge function in
 * the-starters/marketplace-ops (POST /me and /join). The page sends only the
 * Memberstack member token; the server reads who the member is from
 * Memberstack, decides whether they may join, picks the code and creates it in
 * Stripe. Nothing on this page is secret, and every value the server returns is
 * written with textContent, never as HTML.
 *
 * `?from=<name>` on the page URL (for example `?from=popup` from the site
 * pop-up's button) is sent with the sign-up and stored once, so staff can count
 * sign-ups by where they came from. It survives the log-in round trip.
 *
 * When the member has joined, the page stores `thestarters:aff-joined:<member
 * id>` = "1" in localStorage, so pop-up rows marked skip-affiliates do not ask
 * the server again in this browser (global-embeds/modal/modal-campaigns.js).
 *
 * Staging hosts log `[starters affiliate join]` lines to the console;
 * production stays silent (repo convention).
 */
;(function () {
    'use strict'

    if (window.__startersAffiliateJoinBooted) return
    window.__startersAffiliateJoinBooted = true

    var RELEASE = 'unreleased'
    var LOG_PREFIX = '[starters affiliate join]'
    var DEFAULT_API_BASE = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
    /**
     * The database's region (Singapore). Supabase runs a function near the visitor unless told
     * otherwise; aff-api makes several database calls per request, so it runs next to the database.
     */
    var FUNCTION_REGION = 'ap-southeast-1'
    var LOGIN_PATH = '/login'
    var MEMBERSTACK_POLL_MS = 100
    var MEMBERSTACK_MAX_WAIT_MS = 10000
    var STAGING_HOSTS = ['localhost', '127.0.0.1']
    var STAGING_HOST_SUFFIXES = ['webflow.io']
    var FROM_RE = /^[a-z0-9-]{1,32}$/
    var JOINED_KEY_PREFIX = 'thestarters:aff-joined:'
    var JOINED_VIEWS = ['ready', 'noCode', 'pending', 'suspended', 'needsReview']

    /* ----------------------------- diagnostics ------------------------------ */

    var diagnosticsEnabled = function () {
        try {
            if (window.STARTERS_DEBUG === true) return true
            var hostname = (window.location && window.location.hostname) || ''
            if (STAGING_HOSTS.indexOf(hostname) !== -1) return true
            return STAGING_HOST_SUFFIXES.some(function (suffix) {
                return hostname === suffix || hostname.slice(-(suffix.length + 1)) === '.' + suffix
            })
        } catch (error) {
            return false
        }
    }

    var log = function (message) {
        try {
            if (diagnosticsEnabled()) console.info(LOG_PREFIX + ' ' + message)
        } catch (error) {
            /* diagnostics must never break the page */
        }
    }

    /* ------------------------------- settings ------------------------------- */

    /**
     * The aff-api base: the element's data-aff-api, else window.STARTERS_AFF_API_BASE,
     * if it is https (or a local preview); otherwise the production function.
     */
    var apiBase = function (mount) {
        var value = mount && mount.getAttribute ? mount.getAttribute('data-aff-api') : null
        if (!(typeof value === 'string' && value.trim()) && typeof window.STARTERS_AFF_API_BASE === 'string') {
            value = window.STARTERS_AFF_API_BASE
        }
        if (typeof value === 'string' && value.trim()) {
            var url = value.trim().replace(/\/+$/, '')
            if (/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/.test(url)) {
                return url
            }
            log('ignored data-aff-api (not https)')
        }
        return DEFAULT_API_BASE
    }

    /** A same-site path for the terms link, or null. */
    var termsUrl = function (mount) {
        var value = mount && mount.getAttribute ? mount.getAttribute('data-aff-terms-url') : null
        if (typeof value !== 'string') return null
        value = value.trim()
        return /^\/[A-Za-z0-9/_-]*$/.test(value) || /^https:\/\/[^\s]+$/.test(value) ? value : null
    }

    /** "popup" for an element inside the site pop-up (data-aff-join="popup"), else "page". */
    var modeOf = function (mount) {
        var value = mount && mount.getAttribute ? mount.getAttribute('data-aff-join') : null
        return value === 'popup' ? 'popup' : 'page'
    }

    /** Where a sign-up came from: the element's data-aff-from, "popup" in the pop-up, else the page's ?from=. */
    var fromFor = function (mount) {
        var own = mount && mount.getAttribute ? mount.getAttribute('data-aff-from') : null
        if (typeof own === 'string' && FROM_RE.test(own)) return own
        return modeOf(mount) === 'popup' ? 'popup' : fromParam()
    }

    /** The page's ?from= value when it is a short lowercase name, else null. */
    var fromParam = function () {
        try {
            var value = new URLSearchParams((window.location && window.location.search) || '').get('from')
            return typeof value === 'string' && FROM_RE.test(value) ? value : null
        } catch (error) {
            return null
        }
    }

    /** Remembers in this browser that the member has joined, for the pop-up. */
    var rememberJoined = function (memberId, view) {
        if (!memberId || !view || JOINED_VIEWS.indexOf(view.name) === -1) return
        try {
            window.localStorage.setItem(JOINED_KEY_PREFIX + memberId, '1')
        } catch (error) {
            /* storage blocked: the pop-up asks the server instead */
        }
    }

    var loginHref = function () {
        var loc = window.location || {}
        var next = (loc.pathname || '/') + (loc.search || '')
        return LOGIN_PATH + '?next=' + encodeURIComponent(next)
    }

    /* --------------------------------- copy --------------------------------- */

    var dollars = function (cents) {
        if (typeof cents !== 'number' || !isFinite(cents)) return null
        var whole = cents % 100 === 0
        return '$' + (whole ? String(cents / 100) : (cents / 100).toFixed(2)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    /** "$300" from the rules, or null when the rules are missing. */
    var rewardText = function (rules) {
        return rules ? dollars(rules.rewardCents) : null
    }

    /** "$250 extra at 3 Brands, $500 extra at 5 Brands", or null without tiers. */
    var bonusText = function (rules) {
        var tiers = rules && Array.isArray(rules.bonusTiers) ? rules.bonusTiers : []
        var parts = tiers
            .filter(function (t) {
                return t && typeof t.referrals === 'number' && typeof t.bonus_cents === 'number' && t.bonus_cents > 0
            })
            .map(function (t) {
                return dollars(t.bonus_cents) + ' extra at ' + t.referrals + (t.referrals === 1 ? ' Brand' : ' Brands')
            })
        return parts.length ? parts.join(', ') : null
    }

    /** "$100 off a Brand's first month" from the code's coupon, or null. */
    var discountText = function (discount) {
        if (!discount) return null
        var amount = typeof discount.amountOffCents === 'number' ? dollars(discount.amountOffCents)
            : typeof discount.percentOff === 'number' ? discount.percentOff + '%' : null
        if (!amount) return null
        if (discount.duration === 'once') return amount + " off a Brand's first month"
        if (discount.duration === 'forever') return amount + ' off every month for Brands'
        return amount + ' off for Brands'
    }

    var payoutText = function (rules) {
        if (!rules || typeof rules.holdDays !== 'number') return 'Rewards are paid monthly.'
        return 'Rewards are paid monthly, once ' + rules.holdDays + ' days have passed since the Brand paid.'
    }

    /* ------------------------------ server calls ----------------------------- */

    var waitForMemberstack = function () {
        return new Promise(function (resolve) {
            var startedAt = Date.now()
            var poll = function () {
                if (window.$memberstackDom) return resolve(window.$memberstackDom)
                if (Date.now() - startedAt >= MEMBERSTACK_MAX_WAIT_MS) return resolve(null)
                setTimeout(poll, MEMBERSTACK_POLL_MS)
            }
            poll()
        })
    }

    var memberOf = function (payload) {
        var member = payload && payload.data ? payload.data : payload
        if (member && member.data && typeof member.data === 'object') member = member.data
        return member && (member.id || member._id) ? member : null
    }

    /** The URL for a route. A Supabase function URL is pinned to FUNCTION_REGION; a local preview is not. */
    var endpoint = function (base, route) {
        var url = base + '/' + route
        return /^https:\/\/[^/]+\.supabase\.co\/functions\//.test(base) ? url + '?forceFunctionRegion=' + FUNCTION_REGION : url
    }

    var post = async function (base, route, body) {
        var response = await window.fetch(endpoint(base, route), {
            method: 'POST',
            mode: 'cors',
            credentials: 'omit',
            headers: { 'content-type': 'text/plain;charset=UTF-8' },
            body: JSON.stringify(body),
        })
        var reply = null
        try {
            reply = await response.json()
        } catch (error) {
            reply = null
        }
        return { status: response.status, reply: reply }
    }

    /** Turns a server answer into the view the page shows. */
    var viewFromReply = function (result) {
        var reply = result && result.reply
        if (!reply || reply.ok !== true) {
            if (reply && reply.error === 'code_unavailable') return { name: 'noCode' }
            if (reply && reply.error === 'invalid_member') return { name: 'signedOut' }
            if (reply && reply.error === 'rate_limited') return { name: 'error', reason: 'rate_limited' }
            return { name: 'error', reason: 'status_' + (result ? result.status : 'none') }
        }
        switch (reply.status) {
            case 'none':
                return { name: 'invite', rules: reply.rules || null }
            case 'ready':
                if (!reply.code) return { name: 'noCode', rules: reply.rules || null }
                return {
                    name: 'ready',
                    firstName: typeof reply.firstName === 'string' ? reply.firstName : '',
                    code: String(reply.code),
                    link: typeof reply.link === 'string' ? reply.link : null,
                    discount: reply.discount || null,
                    rules: reply.rules || null,
                }
            case 'pending':
                return { name: 'pending' }
            case 'suspended':
                return { name: 'suspended' }
            case 'not_eligible':
                return { name: 'notEligible' }
            case 'needs_review':
                return { name: 'needsReview' }
            default:
                return { name: 'error', reason: 'unknown_status' }
        }
    }

    /**
     * The signed-in member's ID and token, or null when nobody is signed in.
     * `memberstack` is window.$memberstackDom (or a test double).
     */
    var signedInMember = async function (memberstack) {
        if (!memberstack) return null
        var current = memberOf(await memberstack.getCurrentMember())
        if (!current || typeof memberstack.getMemberCookie !== 'function') return null
        var token = await memberstack.getMemberCookie()
        if (typeof token !== 'string' || !token) return null
        return { id: String(current.id || current._id), token: token }
    }

    /**
     * First view: where the signed-in member stands. In the pop-up there is no form, so it asks
     * for the code straight away (join with auto); on the page it only looks (POST /me).
     */
    var load = async function (ctx) {
        if (ctx.mode === 'popup') return join(ctx, { auto: true })
        try {
            var member = await signedInMember(ctx.memberstack)
            if (!member) return { name: 'signedOut' }
            var view = viewFromReply(await post(ctx.base, 'me', { member_token: member.token }))
            rememberJoined(member.id, view)
            return view
        } catch (error) {
            log('load failed: ' + (error && error.message ? error.message : String(error)))
            return { name: 'error', reason: 'network' }
        }
    }

    /**
     * Signs the member up (or fetches their code again), with where they came from. With
     * { auto: true } there was no form (the pop-up): the server enrols only when the rules allow.
     */
    var join = async function (ctx, opts) {
        try {
            var member = await signedInMember(ctx.memberstack)
            if (!member) return { name: 'signedOut' }
            var body = opts && opts.auto ? { member_token: member.token, auto: true } : { member_token: member.token, accept_terms: true }
            var from = ctx.from === undefined ? fromParam() : ctx.from
            if (from) body.from = from
            var view = viewFromReply(await post(ctx.base, 'join', body))
            rememberJoined(member.id, view)
            return view
        } catch (error) {
            log('join failed: ' + (error && error.message ? error.message : String(error)))
            return { name: 'error', reason: 'network' }
        }
    }

    /* ------------------------------- rendering ------------------------------- */

    var STYLE_ID = 'aff-join-style'
    var CSS = [
        '.aff-join{--aj-ink:#1e211e;--aj-muted:#434b43;--aj-soft:#5a635a;--aj-line:#d6e2de;--aj-bg:#f4f7f6;--aj-accent:#1f4664;--aj-pale:#caded9;',
        'box-sizing:border-box;width:100%;max-width:560px;margin:0 auto;padding:32px;border:1px solid var(--aj-line);border-radius:20px;background:#fff;',
        'color:var(--aj-ink);font-family:Inter,system-ui,sans-serif;font-size:16px;line-height:1.5;display:flex;flex-direction:column;gap:20px}',
        '.aff-join *{box-sizing:border-box}',
        '.aff-join h2{margin:0;font-family:Baskervville,Georgia,serif;font-weight:400;font-size:34px;line-height:1.15;color:var(--aj-ink)}',
        '.aff-join p{margin:0;color:var(--aj-muted)}',
        '.aff-join ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:10px}',
        '.aff-join li{position:relative;padding-left:26px;color:var(--aj-muted)}',
        '.aff-join li:before{content:"";position:absolute;left:4px;top:8px;width:9px;height:9px;border-radius:999px;background:var(--aj-pale);box-shadow:0 0 0 3px #e8f0ee}',
        '.aff-join a{color:var(--aj-accent)}',
        '.aff-join .aj-btn{appearance:none;border:0;border-radius:999px;min-height:48px;padding:0 22px;font:600 15px Inter,system-ui,sans-serif;cursor:pointer;',
        'display:inline-flex;align-items:center;justify-content:center;gap:8px;text-decoration:none;background:var(--aj-accent);color:#fff}',
        '.aff-join .aj-btn:hover{background:#16324a;color:#fff}',
        '.aff-join .aj-btn[disabled]{opacity:.45;cursor:not-allowed}',
        '.aff-join .aj-btn.aj-secondary{background:#fff;color:var(--aj-accent);border:1px solid #c9d8d4}',
        '.aff-join .aj-btn.aj-secondary:hover{background:var(--aj-bg)}',
        '.aff-join .aj-btn:focus-visible,.aff-join input:focus-visible{outline:3px solid #77a2ab;outline-offset:2px}',
        '.aff-join .aj-terms{display:flex;gap:10px;align-items:flex-start;color:var(--aj-muted);font-size:15px}',
        '.aff-join .aj-terms input{margin:3px 0 0;width:18px;height:18px;accent-color:var(--aj-accent);flex:none}',
        '.aff-join .aj-card{border:1px solid var(--aj-line);background:var(--aj-bg);border-radius:16px;padding:18px;display:flex;flex-direction:column;gap:12px}',
        '.aff-join .aj-label{font-size:13px;font-weight:600;color:var(--aj-soft)}',
        '.aff-join .aj-code{font-family:ui-monospace,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:.08em;color:var(--aj-ink);word-break:break-all}',
        '.aff-join .aj-row{display:flex;align-items:center;justify-content:space-between;gap:12px}',
        '.aff-join .aj-link{font-weight:500;color:var(--aj-ink);overflow-wrap:anywhere}',
        '.aff-join .aj-btn{white-space:nowrap}',
        '.aff-join .aj-share{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}',
        '.aff-join .aj-note{padding-top:16px;border-top:1px solid #e3ebe8;font-size:14px;color:var(--aj-soft)}',
        '.aff-join .aj-status{font-size:14px;color:var(--aj-soft);min-height:1.5em}',
        '.aff-join.aff-join--popup{max-width:none;margin:0;padding:0;border:0;border-radius:0;background:transparent;gap:16px}',
        '.aff-join.aff-join--popup h2{font-size:30px}',
        '@media (max-width:479px){.aff-join{padding:22px 18px;border-radius:16px}.aff-join h2{font-size:28px}.aff-join .aj-code{font-size:28px}',
        '.aff-join.aff-join--popup{padding:0}',
        '.aff-join .aj-row{flex-direction:column;align-items:stretch}}',
    ].join('')

    var addStyle = function () {
        if (document.getElementById(STYLE_ID)) return
        var style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = CSS
        document.head.appendChild(style)
    }

    /** Builds an element; strings and nodes in `children` are appended as text or nodes. */
    var el = function (tag, attrs, children) {
        var node = document.createElement(tag)
        Object.keys(attrs || {}).forEach(function (key) {
            var value = attrs[key]
            if (value === null || value === undefined || value === false) return
            if (key === 'className') node.className = value
            else if (key === 'onClick') node.addEventListener('click', value)
            else node.setAttribute(key, value === true ? '' : String(value))
        })
        ;(children || []).forEach(function (child) {
            if (child === null || child === undefined || child === false) return
            node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child)
        })
        return node
    }

    var copyText = async function (text) {
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text)
                return true
            }
        } catch (error) {
            /* fall back below */
        }
        try {
            var area = el('textarea', { readonly: true, 'aria-hidden': 'true', style: 'position:fixed;left:-9999px;top:0' }, [text])
            document.body.appendChild(area)
            area.select()
            var ok = document.execCommand('copy')
            document.body.removeChild(area)
            return ok
        } catch (error) {
            return false
        }
    }

    var copyButton = function (label, text, status, secondary) {
        var button = el('button', { type: 'button', className: 'aj-btn' + (secondary ? ' aj-secondary' : '') }, [label])
        button.addEventListener('click', async function () {
            var ok = await copyText(text)
            button.textContent = ok ? 'Copied' : label
            status.textContent = ok ? label.replace(/^Copy/, 'Copied') + '.' : 'Copy did not work. Select the text and copy it.'
            setTimeout(function () {
                button.textContent = label
            }, 2000)
        })
        return button
    }

    var heading = function (text) {
        return el('h2', { id: 'aff-join-title', tabindex: '-1' }, [text])
    }

    var inviteHeading = function (rules) {
        var reward = rewardText(rules)
        return reward ? 'Earn ' + reward + ' for every Brand you bring' : 'Refer Brands to The Starters'
    }

    /**
     * The heading and first line above the code. On the page the Starter has just joined; in the
     * pop-up nobody signed up, so it says what the code is for.
     */
    var readyCopy = function (view, mode) {
        var reward = rewardText(view.rules)
        if (mode === 'popup') {
            return {
                heading: inviteHeading(view.rules),
                text: 'Share your code with Brands that hire freelancers. When a Brand enters it at checkout and pays, you get ' +
                    (reward || 'a reward') + '.',
            }
        }
        return {
            heading: view.firstName ? 'You’re in, ' + view.firstName : 'You’re in',
            text: 'Ask the Brand to enter your code at checkout. That is how the ' + (reward || 'reward') + ' is credited to you.',
        }
    }

    var views = {
        loading: function () {
            return [el('p', { className: 'aj-status' }, ['Loading…'])]
        },
        signedOut: function () {
            return [
                heading('Refer Brands, get paid'),
                el('p', null, ['Log in to your Starter account to get your referral code and link.']),
                el('a', { className: 'aj-btn', href: loginHref() }, ['Log in']),
            ]
        },
        invite: function (view, ctx) {
            var rules = view.rules
            var reward = rewardText(rules)
            var bonus = bonusText(rules)
            var box = el('input', { type: 'checkbox', id: 'aff-join-terms' })
            var terms = ctx.termsUrl
                ? el('label', { className: 'aj-terms', for: 'aff-join-terms' }, [box, el('span', null, ['I agree to the ', el('a', { href: ctx.termsUrl, target: '_blank', rel: 'noopener' }, ['Friends of The Starters terms']), '.'])])
                : el('label', { className: 'aj-terms', for: 'aff-join-terms' }, [box, el('span', null, ['I agree to the Friends of The Starters terms.'])])
            var button = el('button', { type: 'button', className: 'aj-btn', disabled: true }, ['Get my code'])
            var status = el('p', { className: 'aj-status', role: 'status', 'aria-live': 'polite' })
            box.addEventListener('change', function () {
                button.disabled = !box.checked
            })
            button.addEventListener('click', function () {
                if (!box.checked) return
                button.disabled = true
                box.disabled = true
                button.textContent = 'Creating your code…'
                ctx.onJoin()
            })
            return [
                heading(inviteHeading(rules)),
                el('ul', null, [
                    el('li', null, [reward ? 'You get ' + reward + ' for each Brand that signs up with your code and pays.' : 'You get a reward for each Brand that signs up with your code and pays.']),
                    bonus ? el('li', null, ['Bonus: ' + bonus + '.']) : null,
                    el('li', null, ['Brands who use your code get money off their first month.']),
                    el('li', null, [payoutText(rules)]),
                ]),
                terms,
                button,
                status,
            ]
        },
        ready: function (view, ctx) {
            var copy = readyCopy(view, ctx.mode)
            var bonus = bonusText(view.rules)
            var status = el('p', { className: 'aj-status', role: 'status', 'aria-live': 'polite' })
            var discount = discountText(view.discount)
            var shareText = 'Hiring freelance talent? Use my code ' + view.code + ' on The Starters' +
                (discount ? ' for ' + discount.replace("a Brand's", 'your') : '') + '.' + (view.link ? ' ' + view.link : '')
            var mailto = 'mailto:?subject=' + encodeURIComponent('A code for The Starters') + '&body=' + encodeURIComponent(shareText)
            var linkedIn = view.link ? 'https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(view.link) : null
            return [
                heading(copy.heading),
                el('p', null, [copy.text]),
                el('div', { className: 'aj-card' }, [
                    el('span', { className: 'aj-label' }, ['Your code']),
                    el('span', { className: 'aj-code' }, [view.code]),
                    discount ? el('span', null, [discount]) : null,
                    copyButton('Copy code', view.code, status, false),
                ]),
                view.link
                    ? el('div', { className: 'aj-row' }, [
                          el('div', null, [el('div', { className: 'aj-label' }, ['Your link']), el('div', { className: 'aj-link' }, [view.link.replace(/^https:\/\/(www\.)?/, '')])]),
                          copyButton('Copy link', view.link, status, true),
                      ])
                    : null,
                el('div', { className: 'aj-share' }, [
                    el('a', { className: 'aj-btn aj-secondary', href: mailto }, ['Email']),
                    linkedIn ? el('a', { className: 'aj-btn aj-secondary', href: linkedIn, target: '_blank', rel: 'noopener' }, ['LinkedIn']) : null,
                ]),
                status,
                el('p', { className: 'aj-note' }, [(ctx.mode === 'popup' && bonus ? 'Bonus: ' + bonus + '. ' : '') + payoutText(view.rules)]),
            ]
        },
        noCode: function (view, ctx) {
            var button = el('button', { type: 'button', className: 'aj-btn' }, ['Try again'])
            button.addEventListener('click', function () {
                button.disabled = true
                button.textContent = 'Creating your code…'
                ctx.onJoin()
            })
            return [heading('You’re in'), el('p', null, ['Your code is not ready yet. Try again in a minute.']), button]
        },
        pending: function () {
            return [heading('Thanks for joining'), el('p', null, ['We will email you when your account is approved. Your code and link will be on this page.'])]
        },
        suspended: function () {
            return [heading('Your referral account is paused'), el('p', null, ['Contact The Starters team if you have questions about it.'])]
        },
        notEligible: function () {
            return [heading('This program is for Starters'), el('p', null, ['Friends of The Starters is open to freelancers with a Starter account. Log in with that account to join.'])]
        },
        needsReview: function () {
            return [heading('We need to check one thing'), el('p', null, ['A referral account already uses your email. We will check it and email you.'])]
        },
        error: function (view, ctx) {
            var button = el('button', { type: 'button', className: 'aj-btn aj-secondary' }, ['Try again'])
            button.addEventListener('click', ctx.onRetry)
            var text = view.reason === 'rate_limited' ? 'Too many tries. Wait a minute, then try again.' : 'Something went wrong. Try again in a minute.'
            return [heading('That did not work'), el('p', null, [text]), button]
        },
    }

    var render = function (mount, view, ctx) {
        var build = views[view.name] || views.error
        mount.textContent = ''
        var rest = mount.className.replace(/\baff-join(--popup)?\b/g, '').replace(/\s+/g, ' ').trim()
        mount.className = (rest + ' aff-join' + (ctx.mode === 'popup' ? ' aff-join--popup' : '')).trim()
        mount.setAttribute('data-aff-join-state', view.name)
        mount.setAttribute('aria-labelledby', 'aff-join-title')
        build(view, ctx).forEach(function (node) {
            if (node) mount.appendChild(node)
        })
        log('view ' + view.name + (view.reason ? ' (' + view.reason + ')' : ''))
    }

    /* --------------------------------- boot --------------------------------- */

    var start = async function (mount) {
        addStyle()
        var base = apiBase(mount)
        var ctx = { base: base, memberstack: null, termsUrl: termsUrl(mount), mode: modeOf(mount), from: fromFor(mount) }
        var show = function (view, focus) {
            render(mount, view, ctx)
            if (focus) {
                var title = mount.querySelector('#aff-join-title')
                if (title && typeof title.focus === 'function') title.focus()
            }
        }
        ctx.onJoin = async function () {
            show(await join(ctx), true)
        }
        ctx.onRetry = async function () {
            show({ name: 'loading' })
            show(await load(ctx), true)
        }
        show({ name: 'loading' })
        ctx.memberstack = await waitForMemberstack()
        show(await load(ctx))
    }

    /**
     * Starts an element once. One inside a closed dialog (the site pop-up loads its dialog closed,
     * then opens it) waits until the dialog opens, so nobody is enrolled by a pop-up they never saw.
     */
    var mountWhenOpen = function (node) {
        if (!node || node.__affJoinStarted) return
        var dialog = node.closest ? node.closest('dialog') : null
        if (dialog && !dialog.open) {
            if (node.__affJoinWaiting || typeof MutationObserver === 'undefined') return
            node.__affJoinWaiting = true
            var watcher = new MutationObserver(function () {
                if (!dialog.open) return
                watcher.disconnect()
                node.__affJoinWaiting = false
                mountWhenOpen(node)
            })
            watcher.observe(dialog, { attributes: true, attributeFilter: ['open'] })
            return
        }
        node.__affJoinStarted = true
        log('release ' + RELEASE + ', ' + modeOf(node))
        start(node).catch(function (error) {
            log('start failed: ' + (error && error.message ? error.message : String(error)))
        })
    }

    var scan = function (root) {
        if (!root || root.nodeType !== 1) return
        if (root.matches && root.matches('[data-aff-join]')) mountWhenOpen(root)
        if (root.querySelectorAll) Array.prototype.forEach.call(root.querySelectorAll('[data-aff-join]'), mountWhenOpen)
    }

    var boot = function () {
        try {
            scan(document.body || document.documentElement)
            // the pop-up adds its dialog later, so keep watching for new elements
            if (typeof MutationObserver === 'undefined' || !document.body) return
            new MutationObserver(function (records) {
                records.forEach(function (record) {
                    Array.prototype.forEach.call(record.addedNodes, scan)
                })
            }).observe(document.body, { childList: true, subtree: true })
        } catch (error) {
            log('boot failed: ' + (error && error.message ? error.message : String(error)))
        }
    }

    window.StartersAffiliateJoin = {
        release: RELEASE,
        apiBase: apiBase,
        endpoint: endpoint,
        termsUrl: termsUrl,
        loginHref: loginHref,
        fromParam: fromParam,
        modeOf: modeOf,
        fromFor: fromFor,
        readyCopy: readyCopy,
        rewardText: rewardText,
        bonusText: bonusText,
        discountText: discountText,
        payoutText: payoutText,
        viewFromReply: viewFromReply,
        load: load,
        join: join,
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
    else boot()
})()
