/**
 * Refer & Earn page (/refer-earn): a signed-in Starter's code, link, ready-made
 * messages, and every Brand they referred with what it earned.
 *
 * @release unreleased
 *
 * The page is built in Webflow (Figma 11142:34181). This script fills the
 * designer's hooks; it adds no layout of its own except the referral rows, the
 * filter chips, the earnings panel and the payout note, which the design leaves
 * as empty containers:
 *
 *   [data-refer-card]          the code card; the script runs only when it is on the page
 *   [data-refer-code]          the code ("MAYA" in the design)
 *   [data-refer-copy-code]     the code button; copies the code, its .refer-earn_swap
 *                              shows its data-reserve text ("Copied") for a moment
 *   [data-refer-link]          the link, shown without https://www.
 *   [data-refer-copy-link]     wraps the Copy link button
 *   [data-re-email]            the email body; [data-re-copy-email] and [data-re-open-email]
 *                              wrap its Copy and Open in your email app buttons
 *   [data-re-dm]               the DM text; [data-re-copy-dm] wraps its Copy button
 *   [data-re-chips]            the filter chips (All, In Trial, Counted, Paid, Didn't Continue)
 *   [data-re-referrals]        the referred Brands, newest first
 *   [data-re-stats]            total earned and progress toward each bonus tier
 *   [data-re-payouts]          the payout note (there is no payout history to list yet)
 *
 * Text placeholders anywhere on the page are filled from the program rules:
 * "$[amount]" becomes the reward per Brand and "within [X] days" says how long
 * the hold is. "[name]" and "[Brand name]" are left for the Starter to fill in.
 *
 * Add this to the page's head custom code, so the design's sample code and link
 * never show before the real ones:
 *
 *   <style>html:not([data-re-state="ready"]) [data-refer-code],
 *   html:not([data-re-state="ready"]) [data-refer-link]{visibility:hidden}</style>
 *
 * and this before </body>:
 *
 *   <script defer src="https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@<ref>/v3/refer-earn-page.js"></script>
 *
 * Optional attribute on [data-refer-card]: data-aff-api, the aff-api base URL
 * (https only). Default: window.STARTERS_AFF_API_BASE when set, else the
 * production function.
 *
 * Backend: the aff-api Supabase edge function in the-starters/marketplace-ops.
 * The page sends only the Memberstack member token. POST /join {auto: true}
 * returns the member's code and link (and enrols a new Starter when the program
 * rules enrol Starters automatically, as the site pop-up does); POST /stats
 * returns their referrals, totals and bonus progress. Everything the server
 * returns is written with textContent, never as HTML.
 *
 * <html data-re-state> says where the page is: loading, ready, signed-out,
 * not-joined, not-eligible, pending, suspended, no-code or error. Outside
 * loading and ready the page shows one note in the code card and hides the
 * messages and earnings, so the design's sample content is never presented as
 * the member's own. A signed-out visitor is sent to log in and comes back here.
 *
 * Staging hosts log `[starters refer earn]` lines to the console; production
 * stays silent (repo convention).
 */
;(function () {
    'use strict'

    if (window.__startersReferEarnBooted) return
    window.__startersReferEarnBooted = true

    var RELEASE = 'unreleased'
    var LOG_PREFIX = '[starters refer earn]'
    var DEFAULT_API_BASE = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
    /** The database's region (Singapore): aff-api makes several database calls per request. */
    var FUNCTION_REGION = 'ap-southeast-1'
    var LOGIN_PATH = '/login'
    var JOIN_PATH = '/friends'
    var FROM = 'refer-earn'
    var TRIAL_DAYS = 7
    var DAY_MS = 86400000
    var COPIED_MS = 2000
    var MEMBERSTACK_POLL_MS = 100
    var MEMBERSTACK_MAX_WAIT_MS = 10000
    var STAGING_HOSTS = ['localhost', '127.0.0.1']
    var STAGING_HOST_SUFFIXES = ['webflow.io']
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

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

    /** The aff-api base: data-aff-api, else window.STARTERS_AFF_API_BASE, if https; else production. */
    var apiBase = function (root) {
        var value = root && root.getAttribute ? root.getAttribute('data-aff-api') : null
        if (!(typeof value === 'string' && value.trim()) && typeof window.STARTERS_AFF_API_BASE === 'string') {
            value = window.STARTERS_AFF_API_BASE
        }
        if (typeof value === 'string' && value.trim()) {
            var url = value.trim().replace(/\/+$/, '')
            if (/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/.test(url)) {
                return url
            }
            log('ignored the aff-api address (not https)')
        }
        return DEFAULT_API_BASE
    }

    var loginHref = function () {
        var loc = window.location || {}
        return LOGIN_PATH + '?next=' + encodeURIComponent((loc.pathname || '/') + (loc.search || ''))
    }

    /* --------------------------------- copy --------------------------------- */

    var dollars = function (cents) {
        if (typeof cents !== 'number' || !isFinite(cents)) return null
        var whole = cents % 100 === 0
        return '$' + (whole ? String(cents / 100) : (cents / 100).toFixed(2)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    var toDate = function (value) {
        if (value instanceof Date) return isNaN(value.getTime()) ? null : value
        if (typeof value !== 'string' || !value) return null
        var date = new Date(value)
        return isNaN(date.getTime()) ? null : date
    }

    /** "1 Dec", in the visitor's time zone. */
    var shortDate = function (value) {
        var date = toDate(value)
        return date ? date.getDate() + ' ' + MONTHS[date.getMonth()] : null
    }

    /** "thestarters.com/?via=maya" for https://www.thestarters.com/?via=maya. */
    var displayLink = function (link) {
        return typeof link === 'string' ? link.replace(/^https?:\/\//, '').replace(/^www\./, '') : ''
    }

    /** What a Brand saves with the code: "$100" (or "20%"). Falls back to "$100", the design's text. */
    var discountText = function (discount) {
        if (discount && typeof discount.amountOffCents === 'number') return dollars(discount.amountOffCents)
        if (discount && typeof discount.percentOff === 'number') return discount.percentOff + '%'
        return '$100'
    }

    /**
     * The page's text with the rules filled in: "$[amount]" is the reward per Brand, "within [X]
     * days" is the hold before a reward is paid, and "$100 off" is the code's discount. A
     * placeholder stays as it is when the rules do not say.
     */
    var fillText = function (text, values) {
        var out = String(text)
        if (values.reward) out = out.split('$[amount]').join(values.reward)
        if (typeof values.holdDays === 'number') {
            out = out.split('within [X] days').join('after a ' + values.holdDays + '-day hold')
            out = out.split('[X] days').join(values.holdDays + ' days')
        }
        if (values.discount && values.discount !== '$100') out = out.split('$100 off').join(values.discount + ' off')
        return out
    }

    var emailSubject = function (discount) {
        return discount + ' off hiring help for [Brand name]'
    }

    var emailBody = function (code, link, discount) {
        return (
            'Hi [name], I work with The Starters, a membership for Brands hiring creative and marketing talent. ' +
            'If you sign up with my code ' + code + ' you get ' + discount + ' off your first month.' +
            (link ? ' ' + link : '')
        )
    }

    var dmText = function (code, discount) {
        return "Hey! If you're hiring for [Brand name], The Starters is worth a look. Use my code " + code + ' for ' + discount + ' off your first month.'
    }

    var mailtoHref = function (subject, body) {
        return 'mailto:?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body)
    }

    var STATUS_LABELS = {
        in_trial: 'In trial',
        counted: 'Counted',
        paid: 'Paid',
        didnt_continue: "Didn't continue",
        not_counted: 'Not counted',
    }

    var FILTERS = [
        { key: 'all', label: 'All' },
        { key: 'in_trial', label: 'In Trial' },
        { key: 'counted', label: 'Counted' },
        { key: 'paid', label: 'Paid' },
        { key: 'didnt_continue', label: "Didn't Continue" },
    ]

    /** The payout date for a reward due on `dueAt`: the next payout day of the month on or after it. */
    var payoutDate = function (dueAt, payoutDay) {
        var due = toDate(dueAt)
        if (!due) return null
        if (typeof payoutDay !== 'number' || payoutDay < 1 || payoutDay > 31) return due
        var dayIn = function (year, month) {
            var last = new Date(year, month + 1, 0).getDate()
            return new Date(year, month, Math.min(payoutDay, last))
        }
        var candidate = dayIn(due.getFullYear(), due.getMonth())
        var dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate())
        if (candidate < dueDay) candidate = dayIn(due.getFullYear(), due.getMonth() + 1)
        return candidate
    }

    var trialText = function (signedUpAt, now) {
        var start = toDate(signedUpAt)
        if (!start) return 'In the free trial'
        var days = Math.ceil((start.getTime() + TRIAL_DAYS * DAY_MS - now.getTime()) / DAY_MS)
        if (days > 1) return 'Trial ends in ' + days + ' days'
        if (days === 1) return 'Trial ends tomorrow'
        return 'Trial over, waiting for their first payment'
    }

    /** What a referral row says: { name, status, label, detail, date, amount }. */
    var rowCopy = function (row, rules, now) {
        var status = row.status
        var detail
        if (status === 'in_trial') detail = trialText(row.signedUpAt, now)
        else if (status === 'counted') {
            var paysOn = row.amountCents !== null && row.amountCents !== undefined ? shortDate(payoutDate(row.dueAt, rules && rules.payoutDay)) : null
            detail = paysOn ? 'Stayed past the trial. Paid on ' + paysOn + '.' : 'Stayed past the trial.'
        } else if (status === 'paid') detail = 'Your reward was paid.'
        else if (status === 'didnt_continue') detail = row.countedAt ? 'Cancelled after the trial' : 'Cancelled during the trial'
        else detail = 'Already a member before your code'
        var counted = shortDate(row.countedAt)
        var signedUp = shortDate(row.signedUpAt)
        return {
            name: typeof row.name === 'string' && row.name ? row.name : 'A Brand',
            status: status,
            label: STATUS_LABELS[status] || status,
            detail: detail,
            date: counted ? 'Counted ' + counted : signedUp ? 'Signed up ' + signedUp : '',
            amount: (status === 'counted' || status === 'paid') && typeof row.amountCents === 'number' ? '+' + dollars(row.amountCents) : null,
        }
    }

    var plural = function (n, one, many) {
        return n + ' ' + (n === 1 ? one : many)
    }

    /** "+$1,000", "a MacBook Pro" or "+$2,000 and a MacBook Pro" for a bonus tier. */
    var tierReward = function (milestone) {
        var bonus = typeof milestone.bonusCents === 'number' && milestone.bonusCents > 0 ? '+' + dollars(milestone.bonusCents) : ''
        var prize = typeof milestone.prize === 'string' && milestone.prize ? milestone.prize : ''
        return bonus && prize ? bonus + ' and ' + prize : bonus || prize
    }

    var WINDOW_NOTES = {
        calendar_year: 'Brands count toward bonuses from 1 January each year.',
        rolling_12_months: 'Brands count toward bonuses for 12 months.',
    }

    /** The earnings panel's numbers, from the /stats reply. */
    var statsModel = function (stats) {
        var totals = (stats && stats.totals) || {}
        var tiers = (stats && stats.tiers) || {}
        var milestones = (Array.isArray(tiers.milestones) ? tiers.milestones : []).filter(function (m) {
            return typeof m.referrals === 'number' && m.referrals > 0 && tierReward(m)
        })
        var rewards = totals.rewards || 0
        var bonuses = totals.bonuses || 0
        var counted = typeof tiers.counted === 'number' ? tiers.counted : 0
        var next = milestones.filter(function (m) {
            return !m.reached
        })[0]
        return {
            total: dollars(totals.earnedCents || 0),
            from: 'From ' + plural(rewards, 'Brand', 'Brands') + (bonuses ? ' + ' + plural(bonuses, 'bonus', 'bonuses') : ''),
            next: next
                ? {
                      title: 'Next bonus at ' + plural(next.referrals, 'Brand', 'Brands'),
                      reward: tierReward(next),
                      counted: Math.min(counted, next.referrals),
                      target: next.referrals,
                      progress: counted + ' of ' + next.referrals + ' counted',
                      percent: Math.max(0, Math.min(100, Math.round((counted / next.referrals) * 100))),
                  }
                : null,
            milestones: milestones.map(function (m) {
                var remaining = typeof m.remaining === 'number' ? m.remaining : Math.max(m.referrals - counted, 0)
                var state = m.bonusStatus === 'paid' ? 'Paid' : m.reached ? 'Earned' : remaining === 1 ? '1 more to go' : remaining + ' more'
                return {
                    title: plural(m.referrals, 'Brand', 'Brands'),
                    reward: tierReward(m),
                    state: state,
                    done: m.reached === true,
                }
            }),
            windowNote: WINDOW_NOTES[tiers.window] || null,
        }
    }

    var ordinal = function (n) {
        var s = ['th', 'st', 'nd', 'rd']
        var v = n % 100
        return n + (s[(v - 20) % 10] || s[v] || s[0])
    }

    /** The payout block's text: no payout history is recorded yet, so a total and when payouts go out. */
    var payoutCopy = function (totals, rules) {
        var paid = totals && totals.paidCents > 0 ? dollars(totals.paidCents) : null
        var when = rules && typeof rules.payoutDay === 'number' ? 'We pay out on the ' + ordinal(rules.payoutDay) + ' of each month.' : 'We pay out once a month.'
        return paid ? 'Paid to you so far: ' + paid + '. ' + when : 'No payouts yet. ' + when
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

    /** The signed-in member's token, or null when nobody is signed in. */
    var memberToken = async function (memberstack) {
        if (!memberstack) return null
        var current = memberOf(await memberstack.getCurrentMember())
        if (!current || typeof memberstack.getMemberCookie !== 'function') return null
        var token = await memberstack.getMemberCookie()
        return typeof token === 'string' && token ? token : null
    }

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

    /** The page state for the /join answer. */
    var viewFromJoin = function (result) {
        var reply = result && result.reply
        if (!reply || reply.ok !== true) {
            if (reply && reply.error === 'invalid_member') return { name: 'signed-out' }
            if (reply && reply.error === 'code_unavailable') return { name: 'no-code' }
            return { name: 'error', reason: reply && reply.error ? reply.error : 'status_' + (result ? result.status : 'none') }
        }
        switch (reply.status) {
            case 'ready':
                if (!reply.code) return { name: 'no-code' }
                return {
                    name: 'ready',
                    code: String(reply.code),
                    link: typeof reply.link === 'string' ? reply.link : null,
                    discount: reply.discount || null,
                    rules: reply.rules || null,
                }
            case 'none':
                return { name: 'not-joined' }
            case 'not_eligible':
                return { name: 'not-eligible' }
            case 'pending':
            case 'needs_review':
                return { name: 'pending' }
            case 'suspended':
                return { name: 'suspended' }
            default:
                return { name: 'error', reason: 'unknown_status' }
        }
    }

    /**
     * Everything the page shows: the member's code and link (POST /join with auto, as the site
     * pop-up asks), then their referrals and earnings (POST /stats). A failed /stats call still
     * shows the code; the earnings say they could not load.
     */
    var load = async function (ctx) {
        try {
            var token = await memberToken(ctx.memberstack)
            if (!token) return { name: 'signed-out' }
            var view = viewFromJoin(await post(ctx.base, 'join', { member_token: token, auto: true, from: FROM }))
            if (view.name !== 'ready') return view
            var stats = await post(ctx.base, 'stats', { member_token: token })
            var reply = stats.reply
            view.stats = reply && reply.ok === true && reply.status === 'ready' ? reply : null
            return view
        } catch (error) {
            log('load failed: ' + (error && error.message ? error.message : String(error)))
            return { name: 'error', reason: 'network' }
        }
    }

    /* ------------------------------- rendering ------------------------------- */

    var STYLE_ID = 'refer-earn-style'
    var CSS = [
        '.re-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 0;border-bottom:1px solid #e6e9e6}',
        '.re-row:last-child{border-bottom:0}',
        '.re-row-main{display:flex;flex-direction:column;gap:4px;min-width:0}',
        '.re-row-top{display:flex;align-items:center;flex-wrap:wrap;gap:8px}',
        '.re-row-name{font-weight:600;color:#1e211e;overflow-wrap:anywhere}',
        '.re-row-detail{color:#434b43;font-size:14px}',
        '.re-row-date{color:#6b746b;font-size:13px}',
        '.re-row-amount{flex:none;font-weight:600;font-size:18px;color:#1e211e}',
        '.re-pill{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:500;',
        'background:#eef1ee;color:#434b43;white-space:nowrap}',
        '.re-pill.is-in_trial{background:#fdf3d8;color:#6b4e00}',
        '.re-pill.is-counted{background:#dcebf0;color:#1f4664}',
        '.re-pill.is-paid{background:#dcefe2;color:#1d5a32}',
        '.re-pill.is-didnt_continue{background:#f6e3e1;color:#7a2a20}',
        '.re-empty{padding:16px 0;color:#434b43}',
        '.re-chip{appearance:none;border:0;background:transparent;color:inherit;font:inherit;font-size:14px;font-weight:500;line-height:1;',
        'padding:10px 14px;border-radius:100vw;cursor:pointer;white-space:nowrap}',
        '.re-chip[aria-pressed="true"]{background:#1e211e;color:#fff}',
        '.re-chip:focus-visible{outline:3px solid #77a2ab;outline-offset:2px}',
        '.re-stats{display:flex;flex-direction:column;gap:12px}',
        '.re-stat-label{margin:0;font-size:14px;color:#434b43}',
        '.re-stat-total{margin:0;font-family:Baskervville,Georgia,serif;font-size:48px;line-height:1.1;color:#1e211e}',
        '.re-stat-from{margin:0;font-size:14px;color:#434b43}',
        '.re-next{display:flex;flex-direction:column;gap:8px;padding:16px;border-radius:8px;background:#fff}',
        '.re-next-head{display:flex;justify-content:space-between;gap:12px;font-weight:500;color:#1e211e}',
        '.re-bar{height:8px;border-radius:999px;background:#e6e9e6;overflow:hidden}',
        '.re-bar-fill{display:block;height:100%;border-radius:inherit;background:#1e211e}',
        '.re-next-count{margin:0;font-size:13px;color:#6b746b}',
        '.re-miles-title{margin:8px 0 0;font-size:14px;font-weight:600;color:#1e211e}',
        '.re-miles{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}',
        '.re-mile{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:8px 12px;border-radius:4px;background:#fff;font-size:14px}',
        '.re-mile-what{display:flex;flex-direction:column}',
        '.re-mile-reward{color:#434b43;font-size:13px}',
        '.re-mile-state{flex:none;font-weight:500;color:#6b746b}',
        '.re-mile.is-done .re-mile-state{color:#1d5a32}',
        '.re-window{margin:0;font-size:13px;color:#6b746b}',
        '.re-note{margin:0;color:#1e211e}',
        '.re-note a{color:inherit;text-decoration:underline}',
        '.re-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
        // Outside loading and ready the code card shows only the note, and the rest of the page is hidden.
        'html[data-re-blocked] [data-refer-card]>:not(.re-note){display:none}',
        'html[data-re-blocked] .section_refer-earn-messages,html[data-re-blocked] .section_refer-earn-earnings,',
        'html[data-re-blocked] .section_refer-earn-social{display:none}',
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

    var clear = function (node) {
        while (node.firstChild) node.removeChild(node.firstChild)
    }

    var rowNode = function (copy) {
        return el('div', { className: 're-row', 'data-status': copy.status }, [
            el('div', { className: 're-row-main' }, [
                el('div', { className: 're-row-top' }, [
                    el('span', { className: 're-row-name' }, [copy.name]),
                    el('span', { className: 're-pill is-' + copy.status }, [copy.label]),
                ]),
                el('span', { className: 're-row-detail' }, [copy.detail]),
                copy.date ? el('span', { className: 're-row-date' }, [copy.date]) : null,
            ]),
            copy.amount ? el('span', { className: 're-row-amount' }, [copy.amount]) : null,
        ])
    }

    /** The referral rows for one filter, or a note when there are none. */
    var rowsView = function (rows, filter, rules, now) {
        var shown = rows.filter(function (row) {
            return filter === 'all' || row.status === filter
        })
        if (!shown.length) {
            var text = rows.length ? 'No Brands here yet.' : 'No referred Brands yet. Share your code to get started.'
            return [el('p', { className: 're-empty' }, [text])]
        }
        return shown.map(function (row) {
            return rowNode(rowCopy(row, rules, now))
        })
    }

    var statsView = function (model) {
        var parts = [
            el('p', { className: 're-stat-label' }, ['Total earned']),
            el('p', { className: 're-stat-total' }, [model.total]),
            el('p', { className: 're-stat-from' }, [model.from]),
        ]
        if (model.next) {
            parts.push(
                el('div', { className: 're-next' }, [
                    el('div', { className: 're-next-head' }, [el('span', {}, [model.next.title]), el('span', {}, [model.next.reward])]),
                    el(
                        'div',
                        {
                            className: 're-bar',
                            role: 'progressbar',
                            'aria-valuemin': 0,
                            'aria-valuemax': model.next.target,
                            'aria-valuenow': model.next.counted,
                            'aria-label': model.next.progress,
                        },
                        [el('span', { className: 're-bar-fill', style: 'width:' + model.next.percent + '%' }, [])],
                    ),
                    el('p', { className: 're-next-count' }, [model.next.progress]),
                ]),
            )
        }
        if (model.milestones.length) {
            parts.push(el('p', { className: 're-miles-title' }, ['Bonus milestones']))
            parts.push(
                el(
                    'ul',
                    { className: 're-miles' },
                    model.milestones.map(function (m) {
                        return el('li', { className: 're-mile' + (m.done ? ' is-done' : '') }, [
                            el('span', { className: 're-mile-what' }, [el('span', {}, [m.title]), el('span', { className: 're-mile-reward' }, [m.reward])]),
                            el('span', { className: 're-mile-state' }, [m.state]),
                        ])
                    }),
                ),
            )
        }
        if (model.windowNote) parts.push(el('p', { className: 're-window' }, [model.windowNote]))
        return el('div', { className: 're-stats' }, parts)
    }

    /** The note shown in the code card when the page cannot show the member's code. */
    var NOTES = {
        loading: { text: 'Loading your code...' },
        'signed-out': { text: 'Log in to see your code and referrals.', link: 'login', linkText: 'Log in' },
        'not-joined': { text: 'Join the referral program to get your code.', link: 'join', linkText: 'Get my code' },
        'not-eligible': { text: 'Refer & Earn is for Starters. Your account is not a Starter account.' },
        pending: { text: 'Your referral account is being reviewed. We will email you when your code is ready.' },
        suspended: { text: 'Your referral account is paused. Contact us if you think this is a mistake.' },
        'no-code': { text: 'We could not make your code just now. Refresh the page to try again.' },
        error: { text: 'We could not load your referral details. Refresh the page to try again.' },
    }

    var noteNode = function (name) {
        var note = NOTES[name] || NOTES.error
        var href = note.link === 'login' ? loginHref() : note.link === 'join' ? JOIN_PATH + '?from=' + FROM : null
        return el('p', { className: 're-note', role: 'status' }, [note.text, href ? ' ' : null, href ? el('a', { href: href }, [note.linkText]) : null])
    }

    /* -------------------------------- the page -------------------------------- */

    var setState = function (name) {
        var html = document.documentElement
        html.setAttribute('data-re-state', name)
        if (name === 'loading' || name === 'ready') html.removeAttribute('data-re-blocked')
        else html.setAttribute('data-re-blocked', '')
    }

    var showNote = function (card, name) {
        var old = card.querySelector('.re-note')
        if (old) old.parentNode.removeChild(old)
        if (name !== 'ready') card.insertBefore(noteNode(name), card.firstChild)
    }

    var setText = function (selector, text) {
        Array.prototype.forEach.call(document.querySelectorAll(selector), function (node) {
            node.textContent = text
        })
    }

    /** Fills "$[amount]" and the other placeholders in every text on the page. */
    var fillPage = function (values) {
        if (!document.createTreeWalker || !document.body) return
        var walker = document.createTreeWalker(document.body, 4 /* NodeFilter.SHOW_TEXT */)
        var node
        while ((node = walker.nextNode())) {
            var parent = node.parentNode
            if (parent && (parent.nodeName === 'SCRIPT' || parent.nodeName === 'STYLE')) continue
            var next = fillText(node.nodeValue, values)
            if (next !== node.nodeValue) node.nodeValue = next
        }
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

    var announcer = null
    var announce = function (text) {
        if (!announcer) {
            announcer = el('span', { className: 're-sr', role: 'status', 'aria-live': 'polite' }, [])
            document.body.appendChild(announcer)
        }
        announcer.textContent = ''
        setTimeout(function () {
            announcer.textContent = text
        }, 50)
    }

    /** The text node of a button wrapper that reads `label`, so it can say "Copied" for a moment. */
    var labelNode = function (wrapper, label) {
        var swap = wrapper.querySelector('.refer-earn_swap')
        if (swap) return { node: swap, copied: swap.getAttribute('data-reserve') || 'Copied' }
        var found = null
        Array.prototype.forEach.call(wrapper.querySelectorAll('*'), function (node) {
            if (!node.children.length && node.textContent.trim() === label) found = node
        })
        return found ? { node: found, copied: 'Copied' } : null
    }

    /** Makes a wrapper copy `getText()` on click, with "Copied" on its label for a moment. */
    var bindCopy = function (selector, label, getText, what) {
        Array.prototype.forEach.call(document.querySelectorAll(selector), function (wrapper) {
            if (wrapper.__reBound) return
            wrapper.__reBound = true
            var target = labelNode(wrapper, label)
            var original = target ? target.node.textContent : null
            wrapper.addEventListener(
                'click',
                async function (event) {
                    event.preventDefault()
                    var text = getText()
                    if (!text) return
                    var ok = await copyText(text)
                    announce(ok ? what + ' copied' : 'Could not copy. Select the text and copy it.')
                    if (!ok || !target) return
                    target.node.textContent = target.copied
                    setTimeout(function () {
                        target.node.textContent = original
                    }, COPIED_MS)
                },
                true,
            )
        })
    }

    /** Points the Open in your email app button at a mailto: link with the subject and body. */
    var bindOpenEmail = function (href) {
        Array.prototype.forEach.call(document.querySelectorAll('[data-re-open-email]'), function (wrapper) {
            Array.prototype.forEach.call(wrapper.querySelectorAll('a'), function (a) {
                a.setAttribute('href', href)
            })
            if (wrapper.__reBound) return
            wrapper.__reBound = true
            wrapper.addEventListener(
                'click',
                function (event) {
                    event.preventDefault()
                    window.location.href = href
                },
                true,
            )
        })
    }

    /** The email body with "[name]" in the design's blank style. */
    var emailNodes = function (body) {
        var parts = body.split('[name]')
        var out = []
        parts.forEach(function (part, i) {
            if (i > 0) out.push(el('span', { className: 'refer-earn_blank' }, ['[name]']))
            if (part) out.push(part)
        })
        return out
    }

    var renderReady = function (view, now) {
        var rules = view.rules || {}
        var discount = discountText(view.discount)
        var link = view.link || ''
        setText('[data-refer-code]', view.code)
        setText('[data-refer-link]', displayLink(link))
        fillPage({ reward: dollars(rules.rewardCents), holdDays: rules.holdDays, discount: discount })

        var subject = emailSubject(discount)
        var body = emailBody(view.code, link, discount)
        var dm = dmText(view.code, discount)
        Array.prototype.forEach.call(document.querySelectorAll('[data-re-email]'), function (node) {
            clear(node)
            emailNodes(body).forEach(function (part) {
                node.appendChild(typeof part === 'string' ? document.createTextNode(part) : part)
            })
        })
        setText('[data-re-dm]', dm)

        bindCopy('[data-refer-copy-code]', 'Copy', function () {
            return view.code
        }, 'Code')
        bindCopy('[data-refer-copy-link]', 'Copy link', function () {
            return link
        }, 'Link')
        bindCopy('[data-re-copy-email]', 'Copy email', function () {
            return body
        }, 'Email')
        bindCopy('[data-re-copy-dm]', 'Copy message', function () {
            return dm
        }, 'Message')
        bindOpenEmail(mailtoHref(subject, body))

        renderEarnings(view, now)
    }

    var renderEarnings = function (view, now) {
        var rows = view.stats && Array.isArray(view.stats.referrals) ? view.stats.referrals : []
        var rules = view.rules || {}
        var list = document.querySelector('[data-re-referrals]')
        var chips = document.querySelector('[data-re-chips]')
        var stats = document.querySelector('[data-re-stats]')
        var payouts = document.querySelector('[data-re-payouts]')

        if (!view.stats) {
            ;[list, stats].forEach(function (node) {
                if (!node) return
                clear(node)
                node.appendChild(el('p', { className: 're-empty' }, ['We could not load your referrals. Refresh the page to try again.']))
            })
            if (chips) clear(chips)
            if (payouts) clear(payouts)
            return
        }

        var filter = 'all'
        var drawRows = function () {
            if (!list) return
            clear(list)
            rowsView(rows, filter, rules, now).forEach(function (node) {
                list.appendChild(node)
            })
        }
        var drawChips = function () {
            if (!chips) return
            clear(chips)
            FILTERS.forEach(function (f) {
                chips.appendChild(
                    el(
                        'button',
                        {
                            type: 'button',
                            className: 're-chip',
                            'aria-pressed': f.key === filter ? 'true' : 'false',
                            onClick: function () {
                                filter = f.key
                                drawChips()
                                drawRows()
                            },
                        },
                        [f.label],
                    ),
                )
            })
        }
        drawChips()
        drawRows()

        if (stats) {
            clear(stats)
            stats.appendChild(statsView(statsModel(view.stats)))
        }
        if (payouts) {
            clear(payouts)
            payouts.appendChild(el('p', { className: 're-empty' }, [payoutCopy(view.stats.totals, rules)]))
        }
    }

    var renderLoading = function () {
        ;['[data-re-referrals]', '[data-re-stats]'].forEach(function (selector) {
            var node = document.querySelector(selector)
            if (!node) return
            clear(node)
            node.appendChild(el('p', { className: 're-empty' }, ['Loading...']))
        })
    }

    var start = async function (card) {
        addStyle()
        setState('loading')
        showNote(card, 'loading')
        renderLoading()
        var ctx = { base: apiBase(card), memberstack: await waitForMemberstack() }
        var view = await load(ctx)
        log('view ' + view.name + (view.reason ? ' (' + view.reason + ')' : ''))
        if (view.name === 'signed-out' && ctx.memberstack) {
            window.location.href = loginHref()
            return
        }
        showNote(card, view.name)
        if (view.name === 'ready') renderReady(view, new Date())
        setState(view.name)
    }

    var boot = function () {
        try {
            var card = document.querySelector('[data-refer-card]')
            if (!card) return
            start(card).catch(function (error) {
                log('start failed: ' + (error && error.message ? error.message : String(error)))
                setState('error')
                showNote(card, 'error')
            })
        } catch (error) {
            log('boot failed: ' + (error && error.message ? error.message : String(error)))
        }
    }

    window.StartersReferEarn = {
        release: RELEASE,
        apiBase: apiBase,
        endpoint: endpoint,
        loginHref: loginHref,
        dollars: dollars,
        shortDate: shortDate,
        displayLink: displayLink,
        discountText: discountText,
        fillText: fillText,
        emailSubject: emailSubject,
        emailBody: emailBody,
        dmText: dmText,
        mailtoHref: mailtoHref,
        payoutDate: payoutDate,
        trialText: trialText,
        rowCopy: rowCopy,
        rowsView: rowsView,
        statsModel: statsModel,
        statsView: statsView,
        tierReward: tierReward,
        payoutCopy: payoutCopy,
        viewFromJoin: viewFromJoin,
        noteNode: noteNode,
        load: load,
        FILTERS: FILTERS,
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
    else boot()
})()
