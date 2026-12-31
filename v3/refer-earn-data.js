/**
 * Refer & Earn page data (/refer-earn): loads the signed-in Starter's code, the
 * Brands they referred and what they earned from Supabase, for the page's own
 * Webflow embeds to draw.
 *
 * @release unreleased
 *
 * The page is Jerico's Webflow build (Figma 11142:34181, AFF-14..19). Its
 * "Shared JS" embed creates window.ReferEarn; each section embed waits on
 * R.when(render) and then draws R.CODE, R.LINK and R.DATA. The "Member data"
 * embed sets up R.when and R.flush and loads this file in place of the Xano
 * loader it used to hold:
 *
 *   <script>
 *   (function () {
 *     var R = window.ReferEarn;
 *     if (!R) { console.warn('Refer & Earn data: shared embed missing'); return; }
 *     var queue = [], done = false;
 *     R.when = function (fn) { if (done) fn(); else queue.push(fn); };
 *     R.flush = function () { if (done) return; done = true; queue.splice(0).forEach(function (fn) { try { fn(); } catch (e) { console.error('Refer & Earn: section failed', e); } }); };
 *     if (R.D !== 'live') { R.flush(); return; }
 *     var s = document.createElement('script');
 *     s.src = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@<commit>/v3/refer-earn-data.js';
 *     s.onerror = function () { R.D = 'error'; R.DATA = null; R.flush(); };
 *     document.head.appendChild(s);
 *   })();
 *   </script>
 *
 * Before calling R.flush() this file sets, on window.ReferEarn:
 *
 *   R.CODE   the member's code
 *   R.LINK   their link without https://www. ("thestarters.com/?via=maya"); the page adds https://
 *   R.RULES  the program rules from /join (reward, hold, payout day, bonus tiers)
 *   R.DATA   { referrals: [{ name, sub, status, date, amt }], payouts: [{ name, sub, status, amt }],
 *            stats: {...} } in the shape the section embeds draw; a referral's status is trial,
 *            counted, paid or out, a payout's is always paid
 *   R.D      'empty' when nobody has signed up with the code yet, 'error' when the code
 *            could not be loaded (the page then shows its error notes)
 *
 * Payout history: the paid payouts in the /stats answer, newest first, as /stats orders
 * them. name is the date and sub is "Stripe" or "PayPal". With none, or from a backend
 * that does not send them, payouts is [] and the page says "No payouts yet". "Paid out"
 * in the totals comes from the rewards marked paid.
 *
 * Backend: the aff-api Supabase edge function in the-starters/marketplace-ops.
 * Only the Memberstack member token is sent. POST /join {auto: true} returns the
 * code and link (and enrols a Starter when the rules enrol Starters
 * automatically, as the site pop-up does); POST /stats returns the referrals, paid
 * payouts, totals and bonus progress. The section embeds escape everything they draw.
 *
 * When the rules don't enrol Starters automatically, /join answers "none" and the
 * code card's note offers the terms box and Get my code; that joins here with
 * POST /join {accept_terms: true} and loads the page again.
 *
 * Someone whose account was matched to an affiliate by email alone gets the code, but
 * /stats answers "unconfirmed" until staff confirm the person. The page then says "We're
 * checking your account" in place of the earnings, and draws no Get paid card.
 *
 * After the sections draw, "$[amount]", "within [X] days" and "[payout timing
 * from Program rules]" in the page's text are filled from the program rules.
 *
 * Get paid card: for someone with a code, after the sections draw, POST
 * /payout-email {member_token} reads the PayPal email we pay rewards to. The card
 * shows it with Change, or a field and Save ({member_token, email}); "Paid so far"
 * shows once we have paid them. It is drawn here, not in the Designer, as the last
 * block of the earnings summary ([data-re-stats]); if earnings did not load, as a
 * card above .refer-earn_columns. An authored element with data-re-payout-slot,
 * if the page has one, holds it instead. The card is [data-re-payout]; it gets
 * data-re-payout-attention="true" while money is earned or on its way (earned
 * minus paid in the /stats totals) and there is no email to send it to. A 404
 * (route not deployed), not enrolled or signed out draws no card.
 *
 * A Starter whose connected Stripe account is ready (stripeReady in the /payout-email
 * answer) is paid by Stripe transfer into the account they connected at Build Profile.
 * Their card says so, with "Paid so far" once we have paid them, and has no PayPal
 * field, no Change and never asks for attention. stripeReady false or missing: PayPal.
 *
 * Staging hosts log `[starters refer earn data]` lines to the console;
 * production stays silent (repo convention).
 */
;(function () {
    'use strict'

    if (window.__startersReferEarnDataBooted) return
    window.__startersReferEarnDataBooted = true

    var RELEASE = 'unreleased'
    var LOG_PREFIX = '[starters refer earn data]'
    var DEFAULT_API_BASE = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api'
    /** Supabase runs the function next to the database; see affiliate-join.js. */
    var FUNCTION_REGION = 'ap-southeast-1'
    var FROM = 'refer-earn'
    var TRIAL_DAYS = 7
    var DAY_MS = 86400000
    var MEMBERSTACK_POLL_MS = 100
    var MEMBERSTACK_MAX_WAIT_MS = 10000
    var STAGING_HOSTS = ['localhost', '127.0.0.1']
    var STAGING_HOST_SUFFIXES = ['webflow.io']
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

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

    /** The aff-api base: window.STARTERS_AFF_API_BASE if it is https, else production. */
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

    /** "thestarters.com/?via=maya" for https://www.thestarters.com/?via=maya (thestarters.com redirects to www). */
    var displayLink = function (link) {
        return typeof link === 'string' ? link.replace(/^https?:\/\//, '').replace(/^www\./, '') : ''
    }

    var ordinal = function (n) {
        var s = ['th', 'st', 'nd', 'rd']
        var v = n % 100
        return n + (s[(v - 20) % 10] || s[v] || s[0])
    }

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
        if (!start) return 'In the ' + TRIAL_DAYS + '-day trial'
        var days = Math.ceil((start.getTime() + TRIAL_DAYS * DAY_MS - now.getTime()) / DAY_MS)
        if (days > 1) return 'Trial ends in ' + days + ' days'
        if (days === 1) return 'Trial ends tomorrow'
        return 'Trial over, waiting for their first payment'
    }

    /** "+$1,000", "a MacBook Pro" or "+$2,000 and a MacBook Pro" for a bonus tier. */
    var tierReward = function (milestone) {
        var bonus = typeof milestone.bonusCents === 'number' && milestone.bonusCents > 0 ? '+' + dollars(milestone.bonusCents) : ''
        var prize = typeof milestone.prize === 'string' && milestone.prize ? milestone.prize : ''
        return bonus && prize ? bonus + ' and ' + prize : bonus || prize
    }

    /** /stats status to the page's: trial, counted, paid or out. */
    var STATUS = { in_trial: 'trial', counted: 'counted', paid: 'paid', didnt_continue: 'out', not_counted: 'out' }

    /** One referred Brand as the earnings list draws it: { name, sub, status, date, amt }. */
    var referralRow = function (row, rules, now) {
        var status = STATUS[row.status] || 'out'
        var amount = typeof row.amountCents === 'number' ? row.amountCents : null
        var sub
        if (row.status === 'in_trial') sub = trialText(row.signedUpAt, now)
        else if (row.status === 'counted') {
            var paysOn = amount !== null ? payoutDate(row.dueAt, rules && rules.payoutDay) : null
            var today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
            sub = 'Stayed past the trial.'
            if (paysOn && paysOn >= today) sub += ' Will be paid on ' + shortDate(paysOn) + '.'
        } else if (row.status === 'paid') sub = 'Paid out'
        else if (row.status === 'didnt_continue') sub = row.countedAt ? 'Cancelled after the trial' : 'Cancelled during the trial'
        else sub = 'Already a member before your code'
        var counted = (status === 'counted' || status === 'paid') && shortDate(row.countedAt)
        var signedUp = shortDate(row.signedUpAt)
        var amt
        if (status === 'out') amt = '$0'
        else if (amount !== null) amt = dollars(amount)
        else if (status === 'trial' && rules && typeof rules.rewardCents === 'number') amt = dollars(rules.rewardCents)
        else amt = '—'
        return {
            name: typeof row.name === 'string' && row.name ? row.name : 'A Brand',
            sub: sub,
            status: status,
            date: counted ? 'Counted ' + counted : signedUp ? 'Signed up ' + signedUp : '',
            amt: amt,
        }
    }

    /** /stats payout method to the page's words. */
    var PAYOUT_METHOD = { paypal: 'PayPal', stripe: 'Stripe' }

    /**
     * The paid payouts as the payout history draws them: { name, sub, status, amt }, with the date
     * ("22 Dec 2026", in the visitor's time zone) as the name. Any other status is left out: the
     * section embed would show it as "Scheduled".
     */
    var payoutRows = function (payouts) {
        if (!Array.isArray(payouts)) return []
        return payouts.filter(function (p) { return p && p.status === 'paid' }).map(function (p) {
            var paidAt = toDate(p.paidAt)
            return {
                name: paidAt ? shortDate(paidAt) + ' ' + paidAt.getFullYear() : 'Payout',
                sub: PAYOUT_METHOD[p.method] || '',
                status: 'paid',
                amt: dollars(p.amountCents) || '—',
            }
        })
    }

    /** The earliest payout date among counted rewards not paid yet, or null. */
    var nextPayout = function (referrals, rules) {
        var next = null
        referrals.forEach(function (row) {
            if (row.status !== 'counted' || typeof row.amountCents !== 'number') return
            var date = payoutDate(row.dueAt, rules && rules.payoutDay)
            if (date && (!next || date < next)) next = date
        })
        return next
    }

    /** The totals panel: { total, brands, counted, next, bonus, pending, inTrial, paid, nextPay, tiers }. */
    var statsFor = function (stats, rules) {
        var referrals = (stats && stats.referrals) || []
        var totals = (stats && stats.totals) || {}
        var tiers = (stats && stats.tiers) || {}
        var milestones = Array.isArray(tiers.milestones) ? tiers.milestones : []
        var earned = typeof totals.earnedCents === 'number' ? totals.earnedCents : 0
        var paid = typeof totals.paidCents === 'number' ? totals.paidCents : 0
        var next = milestones.filter(function (m) { return !m.reached })[0] || null
        var payDay = nextPayout(referrals, rules)
        return {
            total: dollars(earned),
            brands: typeof totals.rewards === 'number' ? totals.rewards : referrals.filter(function (r) { return r.status === 'counted' || r.status === 'paid' }).length,
            counted: typeof tiers.counted === 'number' ? tiers.counted : 0,
            next: next ? next.referrals : 0,
            bonus: next ? tierReward(next) : '',
            pending: dollars(Math.max(0, earned - paid)),
            inTrial: referrals.filter(function (r) { return r.status === 'in_trial' }).length,
            paid: dollars(paid),
            nextPay: payDay ? shortDate(payDay) : null,
            tiers: milestones.map(function (m) { return [m.referrals, tierReward(m) || '$0'] }),
        }
    }

    /** "on the 15th of each month, once the 30-day hold ends", for the page's "[payout timing ...]". */
    var payoutTiming = function (rules) {
        var when = rules && typeof rules.payoutDay === 'number' ? 'on the ' + ordinal(rules.payoutDay) + ' of each month' : 'once a month'
        return rules && typeof rules.holdDays === 'number' && rules.holdDays > 0 ? when + ', once the ' + rules.holdDays + '-day hold ends' : when
    }

    /** The page's text with the rules filled in; a placeholder stays when the rules do not say. */
    var fillText = function (text, rules) {
        var out = String(text)
        if (!rules) return out
        if (typeof rules.rewardCents === 'number') out = out.split('$[amount]').join(dollars(rules.rewardCents))
        if (typeof rules.holdDays === 'number') {
            out = out.split('within [X] days').join('after a ' + rules.holdDays + '-day hold')
            out = out.split('[X] days').join(rules.holdDays + ' days')
        }
        out = out.split('[payout timing from Program rules]').join(payoutTiming(rules))
        return out
    }

    /** What the page hands its sections for a /join and /stats answer. */
    var pageData = function (join, stats, now) {
        var rules = join.rules || null
        var referrals = (stats && stats.referrals) || []
        return {
            code: String(join.code),
            link: displayLink(join.link),
            rules: rules,
            data: {
                referrals: referrals.map(function (row) { return referralRow(row, rules, now) }),
                payouts: payoutRows(stats && stats.payouts),
                stats: statsFor(stats, rules),
            },
            empty: referrals.length === 0,
        }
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

    /** The page state for a /join answer: ready, not-joined, not-eligible, pending, suspended, no-code, signed-out or error. */
    var joinState = function (result) {
        var reply = result && result.reply
        if (!reply || reply.ok !== true) {
            if (reply && reply.error === 'invalid_member') return 'signed-out'
            if (reply && reply.error === 'code_unavailable') return 'no-code'
            return 'error'
        }
        switch (reply.status) {
            case 'ready':
                return reply.code ? 'ready' : 'no-code'
            case 'none':
                return 'not-joined'
            case 'not_eligible':
                return 'not-eligible'
            case 'pending':
            case 'needs_review':
                return 'pending'
            case 'suspended':
                return 'suspended'
            default:
                return 'error'
        }
    }

    /**
     * The member's code (POST /join with auto, as the site pop-up asks), then their referrals and
     * earnings (POST /stats): { state, join, stats }. stats is null when /stats failed; the code
     * still shows.
     */
    var load = async function (ctx) {
        try {
            var token = await memberToken(ctx.memberstack)
            if (!token) return { state: 'signed-out', join: null, stats: null }
            var joined = await post(ctx.base, 'join', { member_token: token, auto: true, from: FROM })
            var state = joinState(joined)
            if (state !== 'ready') {
                log('join: ' + state + ' (' + joined.status + ')')
                return { state: state, join: null, stats: null }
            }
            var stats = await post(ctx.base, 'stats', { member_token: token })
            var reply = stats.reply
            if (reply && reply.ok === true && reply.status === 'unconfirmed') {
                log('stats: waiting for staff to confirm the account')
                return { state: 'ready', join: joined.reply, stats: null, unconfirmed: true }
            }
            var ok = reply && reply.ok === true && reply.status === 'ready'
            if (!ok) log('stats failed (' + stats.status + ')')
            return { state: 'ready', join: joined.reply, stats: ok ? reply : null }
        } catch (error) {
            log('load failed: ' + (error && error.message ? error.message : String(error)))
            return { state: 'error', join: null, stats: null }
        }
    }

    /** Puts a load result on window.ReferEarn for the sections; returns what still needs doing after they draw. */
    var apply = function (R, result, now) {
        if (result.state !== 'ready') {
            R.D = 'error'
            R.DATA = null
            var note = NOTES[result.state]
            if (note) R.accountMessage = note.title + ' ' + note.text
            return { note: result.state, earningsFailed: false, rules: null }
        }
        var page = pageData(result.join, result.stats, now)
        R.CODE = page.code
        R.LINK = page.link
        R.RULES = page.rules
        R.DATA = page.data
        if (result.stats && page.empty) R.D = 'empty'
        return { note: null, earningsFailed: !result.stats, rules: page.rules }
    }

    /* ------------------------- after the sections draw ------------------------ */

    /** Notes for when there is no code to show; the page's own note says "We couldn't load your code". */
    var NOTES = {
        'not-joined': { title: 'You haven’t joined Refer & Earn yet.', text: 'Agree to the terms to get your code, then share it with Brands you know.', join: true, retry: false },
        'not-eligible': { title: 'Refer & Earn is for Starters.', text: 'Your account can’t get a referral code.', retry: false },
        pending: { title: 'We’re setting up your Refer & Earn account.', text: 'Your code shows here once it’s ready. Check back soon.', retry: false },
        suspended: { title: 'Your Refer & Earn account is paused.', text: 'Contact us if you think this is a mistake.', retry: false },
        'no-code': { title: 'We couldn’t make your code yet.', text: 'Try again in a moment.', retry: true },
    }

    var afterDraw = function (fn) {
        // After R.flush(), Page states has left "loading" if its DOMContentLoaded
        // listener already ran. Interactive alone can mean either side of that event.
        var main = document.readyState === 'interactive' && document.querySelector('.main-wrapper')
        var schedule = function () { setTimeout(fn, 0) }
        if (document.readyState === 'loading' || (main && main.getAttribute('data-re-state') === 'loading')) {
            document.addEventListener('DOMContentLoaded', schedule, { once: true })
        } else schedule()
    }

    var fillPage = function (rules) {
        if (!rules || !document.createTreeWalker || !document.body) return
        var walker = document.createTreeWalker(document.body, 4 /* NodeFilter.SHOW_TEXT */)
        var node
        while ((node = walker.nextNode())) {
            var parent = node.parentNode
            if (parent && (parent.nodeName === 'SCRIPT' || parent.nodeName === 'STYLE')) continue
            var next = fillText(node.nodeValue, rules)
            if (next !== node.nodeValue) node.nodeValue = next
        }
    }

    /** Joins with the terms accepted (the not-joined note's Get my code): ready, rate-limited, or a /join page state. */
    var join = async function (ctx) {
        try {
            var token = await memberToken(ctx.memberstack)
            if (!token) return 'signed-out'
            var joined = await post(ctx.base, 'join', { member_token: token, accept_terms: true, from: FROM })
            if (joined.reply && joined.reply.error === 'rate_limited') return 'rate-limited'
            return joinState(joined)
        } catch (error) {
            log('join failed: ' + (error && error.message ? error.message : String(error)))
            return 'error'
        }
    }

    var fillNote = function (box, note) {
        var title = box.querySelector('b')
        var text = box.querySelector('p')
        if (title) title.textContent = note.title
        if (text) text.textContent = note.text
    }

    /**
     * The not-joined note: the terms box above the note's button, which becomes Get my code. A
     * copy of the button replaces it, which drops the page's own handler (Try again reloads).
     */
    var joinBox = function (box, ctx) {
        var wrap = box.querySelector('.button_main-wrap')
        if (!wrap || typeof wrap.cloneNode !== 'function') return
        var fresh = wrap.cloneNode(true)
        fresh.setAttribute('data-button-style', 'primary')
        var element = fresh.querySelector('.button_main-element')
        if (element) element.classList.remove(SMALL_BUTTON)
        wrap.replaceWith(fresh)
        var button = fresh.querySelector('button')
        var label = fresh.querySelector('.button_main-text')
        if (!button) return

        var check = document.createElement('input')
        check.type = 'checkbox'
        check.id = 're-join-terms'
        check.style.cssText = 'margin:.2rem 0 0;width:18px;flex:none;accent-color:currentColor;outline-offset:2px'
        check.style.setProperty('appearance', 'auto', 'important')
        check.style.setProperty('height', '18px', 'important')
        var terms = document.createElement('label')
        terms.className = 'refer-earn_terms'
        terms.setAttribute('for', 're-join-terms')
        terms.style.cssText = 'display:flex;gap:.5rem;align-items:flex-start;cursor:pointer'
        var words = document.createElement('span')
        words.textContent = 'I agree to the Friends of The Starters terms.'
        terms.appendChild(check)
        terms.appendChild(words)
        fresh.before(terms)
        var status = document.createElement('p')
        status.setAttribute('role', 'status')
        status.setAttribute('aria-live', 'polite')
        box.appendChild(status)

        var busy = false
        var setLabel = function (text) {
            if (label) label.textContent = text
        }
        var setOn = function (on) {
            button.disabled = !on
            fresh.style.opacity = on ? '' : '0.5'
            if (on) fresh.removeAttribute('aria-disabled')
            else fresh.setAttribute('aria-disabled', 'true')
        }
        setLabel('Get my code')
        setOn(false)
        check.addEventListener('change', function () {
            if (!busy) setOn(check.checked)
        })
        button.addEventListener('click', async function () {
            if (busy || !check.checked) return
            busy = true
            setOn(false)
            check.disabled = true
            setLabel('Creating your code…')
            status.textContent = ''
            var state = await join(ctx)
            log('join (terms): ' + state)
            if (state === 'ready') {
                window.location.reload()
                return
            }
            var note = NOTES[state]
            if (note && !note.join) {
                // pending, not eligible, paused or no code yet: that note, without the terms box
                fillNote(box, note)
                terms.remove()
                status.remove()
                fresh.remove()
                return
            }
            busy = false
            check.disabled = false
            setLabel('Get my code')
            setOn(check.checked)
            status.textContent = state === 'rate-limited' ? 'Too many tries. Wait a minute, then try again.' : 'Something went wrong. Try again in a minute.'
        })
    }

    /** Swaps the page's generic error notes for one that says why there is no code. */
    var showNote = function (state, ctx) {
        var note = NOTES[state]
        if (!note) return
        var notes = document.querySelectorAll('.refer-earn_error')
        Array.prototype.forEach.call(notes, function (box) {
            var inCard = box.parentNode && box.parentNode.classList && box.parentNode.classList.contains('refer-earn_code-card')
            if (!inCard) {
                box.style.display = 'none'
                return
            }
            fillNote(box, note)
            var button = box.querySelector('.button_main-wrap')
            if (note.join) joinBox(box, ctx)
            else if (!note.retry && button) button.remove()
        })
    }

    /** Notes in place of the earnings: /stats failed, or staff have not confirmed the account yet. */
    var EARNINGS_NOTES = {
        failed: {
            title: 'We couldn’t load your earnings.',
            text: 'Your code works. Your referred Brands and totals show here once they load. Try again in a moment.',
        },
        unconfirmed: {
            title: 'We’re checking your account.',
            text: 'Your code works, so you can share it now. Your Brands and earnings show here once our team has confirmed it’s you.',
        },
    }

    /** The code loaded but there are no earnings to show: a note in place of the earnings columns. */
    var showEarningsNote = function (note) {
        var columns = document.querySelector('.refer-earn_columns')
        if (!columns || columns.parentNode.querySelector(':scope > .refer-earn_error')) return
        var box = document.createElement('div')
        box.className = 'refer-earn_error'
        box.style.display = 'flex'
        var title = document.createElement('b')
        title.textContent = note.title
        var text = document.createElement('p')
        text.textContent = note.text
        box.appendChild(title)
        box.appendChild(text)
        columns.before(box)
        columns.style.display = 'none'
    }

    /* ------------------------------ Get paid card ---------------------------- */

    /** The same check as aff-api POST /payout-email: something@something.something, 254 characters at most. */
    var EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

    var isEmail = function (value) {
        var email = typeof value === 'string' ? value.trim() : ''
        return email.length <= 254 && EMAIL.test(email)
    }

    /** "$1,250.50" and "$300.00": money already paid, always with the cents. */
    var exactDollars = function (cents) {
        return '$' + (cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    /** "Paid so far: $300.00", or null before the first payout. */
    var paidText = function (paidCents) {
        return typeof paidCents === 'number' && isFinite(paidCents) && paidCents > 0 ? 'Paid so far: ' + exactDollars(paidCents) : null
    }

    /** Rewards earned and not paid yet (waiting out the hold or due), from the /stats totals; 0 without them. */
    var owedCents = function (stats) {
        var totals = (stats && stats.totals) || {}
        var earned = typeof totals.earnedCents === 'number' ? totals.earnedCents : 0
        var paid = typeof totals.paidCents === 'number' ? totals.paidCents : 0
        return Math.max(0, earned - paid)
    }

    /** The card asks for attention when money is earned or on its way and there is no PayPal email to send it to. */
    var needsAttention = function (email, stats) {
        return !email && owedCents(stats) > 0
    }

    var PAYOUT_COPY = {
        title: 'Get paid',
        line: 'We pay rewards by PayPal. Add the email of your PayPal account.',
        stripeLine: 'We pay your rewards straight to the Stripe account you connected. There’s nothing to set up.',
        field: 'PayPal email',
        saved: 'Saved.',
        loadFailed: 'We couldn’t load your PayPal email. Try again in a moment.',
    }

    /** What a failed save says; the field keeps what was typed. */
    var SAVE_MESSAGES = {
        'invalid-email': 'That doesn’t look like an email address.',
        'rate-limited': 'Too many tries. Wait a minute, then try again.',
        'signed-out': 'You’re signed out. Sign in again, then save your email.',
        error: 'Couldn’t save. Try again in a minute.',
    }

    /**
     * A /payout-email answer: ready (email, paidCents, stripeReady), not-enrolled, invalid-email,
     * signed-out, rate-limited, off (404) or error. stripeReady is true only when the server says
     * so; missing means PayPal.
     */
    var payoutAnswer = function (result) {
        var reply = result && result.reply
        if (reply && reply.ok === true) {
            if (reply.enrolled !== true) return { state: 'not-enrolled' }
            return {
                state: 'ready',
                email: typeof reply.payoutEmail === 'string' && reply.payoutEmail ? reply.payoutEmail : null,
                paidCents: typeof reply.paidCents === 'number' && isFinite(reply.paidCents) ? reply.paidCents : 0,
                stripeReady: reply.stripeReady === true,
            }
        }
        var error = reply && reply.error
        if (error === 'invalid_email') return { state: 'invalid-email' }
        if (error === 'invalid_member') return { state: 'signed-out' }
        if (error === 'rate_limited' || (result && result.status === 429)) return { state: 'rate-limited' }
        // the route isn't deployed, or the server has no Memberstack key
        if (result && result.status === 404) return { state: 'off' }
        return { state: 'error' }
    }

    /** POST /payout-email {member_token}: the member's PayPal email and what we have paid them. */
    var readPayout = async function (ctx) {
        try {
            var token = await memberToken(ctx.memberstack)
            if (!token) return { state: 'signed-out' }
            return payoutAnswer(await post(ctx.base, 'payout-email', { member_token: token }))
        } catch (error) {
            log('payout email read failed: ' + (error && error.message ? error.message : String(error)))
            return { state: 'error' }
        }
    }

    /** POST /payout-email {member_token, email}: saved (with the email as stored), or why not. */
    var savePayout = async function (ctx, email) {
        try {
            var token = await memberToken(ctx.memberstack)
            if (!token) return { state: 'signed-out' }
            var answer = payoutAnswer(await post(ctx.base, 'payout-email', { member_token: token, email: String(email).trim() }))
            if (answer.state === 'ready') return answer.email ? { state: 'saved', email: answer.email, paidCents: answer.paidCents } : { state: 'error' }
            return SAVE_MESSAGES[answer.state] ? answer : { state: 'error' }
        } catch (error) {
            log('payout email save failed: ' + (error && error.message ? error.message : String(error)))
            return { state: 'error' }
        }
    }

    /** The page's small button, built the way its States embed builds Try again. */
    var SMALL_BUTTON = 'w-variant-27ed3d18-8cbb-ccab-ea95-dfb46e9fe071'

    var pageButton = function (id, label, style, type) {
        var wrap = document.createElement('div')
        wrap.className = 'button_main-wrap'
        wrap.setAttribute('data-button-theme', 'black')
        wrap.setAttribute('data-button-style', style)
        var clickable = document.createElement('div')
        clickable.className = 'clickable_wrap'
        var button = document.createElement('button')
        button.type = type
        button.className = 'clickable_btn'
        button.setAttribute('aria-labelledby', id)
        clickable.appendChild(button)
        var element = document.createElement('div')
        element.className = 'button_main-element ' + SMALL_BUTTON
        var text = document.createElement('div')
        text.className = 'button_main-text'
        text.id = id
        text.textContent = label
        element.appendChild(text)
        wrap.appendChild(clickable)
        wrap.appendChild(element)
        return { wrap: wrap, button: button, text: text }
    }

    var setButtonOn = function (b, on) {
        b.button.disabled = !on
        b.wrap.style.opacity = on ? '' : '0.5'
        if (on) b.wrap.removeAttribute('aria-disabled')
        else b.wrap.setAttribute('aria-disabled', 'true')
    }

    var focus = function (el) {
        if (el && typeof el.focus === 'function') el.focus()
    }

    /** Layout for the card, keyed on its data attributes; colours are the page's own. */
    var PAYOUT_CSS = [
        '[data-re-payout]{display:flex;flex-direction:column;gap:.75rem;color:var(--colors--black-olive)}',
        '[data-re-stats]>[data-re-payout]{padding-top:1.5rem;border-top:1px solid var(--colors--silver)}',
        '[data-re-payout-card]{max-width:25rem;padding:1.5rem;background:var(--colors--white);border:1px solid var(--colors--silver);border-radius:.375rem}',
        '[data-re-payout][data-re-payout-attention]{padding:1rem;border:0;border-radius:.375rem;background:var(--colors--sunny-melon)}',
        '[data-re-payout] p{margin:0}',
        '[data-re-payout] [hidden]{display:none!important}',
        '[data-re-payout-row]{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}',
        '[data-re-payout-email]{flex:1 1 10rem;min-width:0;font-weight:600;overflow-wrap:anywhere}',
        '[data-re-payout-input]{flex:1 1 12rem;min-width:0;margin:0;padding:.625rem .75rem;border:1px solid var(--refer-earn--ring,#d1d1cf);border-radius:.375rem;background:var(--refer-earn--field,#f4f4f2);color:inherit;font:inherit;font-size:.875rem;line-height:1.5}',
        '[data-re-payout-input]:focus{outline:2px solid var(--colors--black-olive);outline-offset:1px}',
    ].join('\n')

    var addPayoutStyle = function () {
        if (!document.head || document.getElementById('re-payout-style')) return
        var style = document.createElement('style')
        style.id = 're-payout-style'
        style.textContent = PAYOUT_CSS
        document.head.appendChild(style)
    }

    /**
     * The Get paid card for a /payout-email read: the email on file with Change, or a field
     * and Save (off until the field holds an email), and Paid so far once we have paid. A read
     * that failed shows a note and Try again. A Starter paid by Stripe (stripeReady) gets a line
     * saying so and Paid so far, with no PayPal field and no Change. Everything is set with
     * textContent.
     */
    var payoutCard = function (ctx, read, stats) {
        var st = { email: null, paidCents: 0, mode: 'failed', busy: false }
        var take = function (answer) {
            st.email = answer.email || null
            st.paidCents = answer.paidCents || 0
            st.mode = answer.stripeReady === true ? 'stripe' : st.email ? 'view' : 'edit'
        }
        if (read.state === 'ready') take(read)

        var make = function (tag, attr, text, className) {
            var el = document.createElement(tag)
            if (attr) el.setAttribute(attr[0], attr[1])
            if (className) el.className = className
            if (text) el.textContent = text
            return el
        }
        var card = make('div', ['data-re-payout', ''])
        var title = make('div', ['role', 'heading'], PAYOUT_COPY.title, 'refer-earn_stats-label')
        title.setAttribute('aria-level', '3')
        var line = make('p', null, PAYOUT_COPY.line, 'refer-earn_stats-sub')

        var view = make('div', ['data-re-payout-row', 'view'])
        var shown = make('span', ['data-re-payout-email', ''])
        var change = pageButton('re-payout-change', 'Change', 'secondary', 'button')
        view.appendChild(shown)
        view.appendChild(change.wrap)

        var form = make('form', ['data-re-payout-row', 'form'])
        form.noValidate = true
        var input = make('input', ['data-re-payout-input', ''])
        input.type = 'email'
        input.name = 'paypal-email'
        input.autocomplete = 'email'
        input.maxLength = 254
        input.placeholder = PAYOUT_COPY.field
        input.setAttribute('aria-label', PAYOUT_COPY.field)
        input.setAttribute('inputmode', 'email')
        input.setAttribute('autocapitalize', 'off')
        input.setAttribute('spellcheck', 'false')
        var save = pageButton('re-payout-save', 'Save', 'primary', 'submit')
        var cancel = pageButton('re-payout-cancel', 'Cancel', 'secondary', 'button')
        form.appendChild(input)
        form.appendChild(save.wrap)
        form.appendChild(cancel.wrap)

        var paid = make('p', ['data-re-payout-paid', ''], '', 'refer-earn_stats-sub')
        var status = make('p', ['role', 'status'])
        status.setAttribute('aria-live', 'polite')
        status.setAttribute('data-re-payout-status', '')
        var retry = pageButton('re-payout-retry', 'Try again', 'secondary', 'button')
        ;[title, line, view, form, paid, status, retry.wrap].forEach(function (el) {
            card.appendChild(el)
        })

        var render = function () {
            var failed = st.mode === 'failed'
            var stripe = st.mode === 'stripe'
            if (stripe) {
                // paid into the Stripe account they connected: no PayPal field, no Change, no Try again
                ;[view, form, retry.wrap].forEach(function (el) {
                    if (el.parentNode) el.remove()
                })
            }
            if (!failed && !stripe && needsAttention(st.email, stats)) card.setAttribute('data-re-payout-attention', 'true')
            else card.removeAttribute('data-re-payout-attention')
            line.textContent = stripe ? PAYOUT_COPY.stripeLine : PAYOUT_COPY.line
            view.hidden = st.mode !== 'view'
            form.hidden = st.mode !== 'edit'
            cancel.wrap.hidden = !st.email
            retry.wrap.hidden = !failed
            shown.textContent = st.email || ''
            var paidLine = failed ? null : paidText(st.paidCents)
            paid.hidden = !paidLine
            paid.textContent = paidLine || ''
            input.readOnly = st.busy
            setButtonOn(save, !st.busy && isEmail(input.value))
            setButtonOn(cancel, !st.busy)
            setButtonOn(retry, !st.busy)
        }
        var say = function (text) {
            status.textContent = text || ''
        }

        input.addEventListener('input', render)
        change.button.addEventListener('click', function () {
            if (st.busy) return
            st.mode = 'edit'
            input.value = st.email || ''
            say('')
            render()
            focus(input)
        })
        cancel.button.addEventListener('click', function () {
            if (st.busy || !st.email) return
            st.mode = 'view'
            say('')
            render()
            focus(change.button)
        })
        form.addEventListener('submit', async function (event) {
            if (event && typeof event.preventDefault === 'function') event.preventDefault()
            if (st.busy || st.mode !== 'edit' || !isEmail(input.value)) return
            st.busy = true
            save.text.textContent = 'Saving…'
            say('')
            render()
            var saved = await savePayout(ctx, input.value)
            log('payout email save: ' + saved.state)
            st.busy = false
            save.text.textContent = 'Save'
            if (saved.state === 'saved') {
                take(saved)
                say(PAYOUT_COPY.saved)
                render()
                focus(change.button)
                return
            }
            say(SAVE_MESSAGES[saved.state] || SAVE_MESSAGES.error)
            render()
        })
        retry.button.addEventListener('click', async function () {
            if (st.busy) return
            st.busy = true
            render()
            var again = await readPayout(ctx)
            log('payout email read (again): ' + again.state)
            st.busy = false
            if (again.state === 'ready') {
                take(again)
                say('')
            }
            render()
        })

        if (st.mode === 'failed') say(PAYOUT_COPY.loadFailed)
        render()
        return card
    }

    /** Where the card goes: an authored slot, the end of the earnings summary, or above the earnings columns. */
    var payoutSpot = function (earningsFailed) {
        if (document.querySelector('[data-re-payout]')) return null
        var slot = document.querySelector('[data-re-payout-slot]')
        if (slot) return function (card) { slot.appendChild(card) }
        var panel = earningsFailed ? null : document.querySelector('[data-re-stats]')
        if (panel) return function (card) { panel.appendChild(card) }
        var columns = document.querySelector('.refer-earn_columns')
        if (columns && columns.parentNode) {
            return function (card) {
                card.setAttribute('data-re-payout-card', '')
                columns.before(card)
            }
        }
        return null
    }

    /**
     * Draws the Get paid card for someone with a code: reads /payout-email, then shows the card
     * unless the route is off, they aren't enrolled or are signed out. Returns the card or null.
     */
    var showPayout = async function (ctx, stats, earningsFailed) {
        var spot = payoutSpot(earningsFailed)
        if (!spot) {
            log('no place for the Get paid card')
            return null
        }
        var read = await readPayout(ctx)
        log('payout email: ' + read.state)
        if (read.state !== 'ready' && read.state !== 'error' && read.state !== 'rate-limited') return null
        addPayoutStyle()
        var card = payoutCard(ctx, read, stats)
        spot(card)
        return card
    }

    /* --------------------------------- boot --------------------------------- */

    var run = async function () {
        var R = window.ReferEarn
        if (!R || typeof R.flush !== 'function') {
            log('window.ReferEarn or R.flush missing; nothing to load')
            return
        }
        if (R.D !== 'live') return R.flush()
        var ctx = { base: apiBase(), memberstack: await waitForMemberstack() }
        var result = await load(ctx)
        var todo = apply(R, result, new Date())
        log('state ' + result.state + (todo.earningsFailed ? ', earnings failed' : ''))
        R.flush()
        afterDraw(function () {
            if (todo.rules) fillPage(todo.rules)
            if (todo.note) showNote(todo.note, ctx)
            if (todo.earningsFailed) showEarningsNote(result.unconfirmed ? EARNINGS_NOTES.unconfirmed : EARNINGS_NOTES.failed)
            if (result.state === 'ready' && !result.unconfirmed) {
                showPayout(ctx, result.stats, todo.earningsFailed).catch(function (error) {
                    log('Get paid card failed: ' + (error && error.message ? error.message : String(error)))
                })
            }
        })
    }

    window.StartersReferEarnData = {
        release: RELEASE,
        apiBase: apiBase,
        endpoint: endpoint,
        dollars: dollars,
        displayLink: displayLink,
        payoutDate: payoutDate,
        trialText: trialText,
        tierReward: tierReward,
        referralRow: referralRow,
        payoutRows: payoutRows,
        statsFor: statsFor,
        payoutTiming: payoutTiming,
        fillText: fillText,
        pageData: pageData,
        joinState: joinState,
        load: load,
        join: join,
        apply: apply,
        NOTES: NOTES,
        isEmail: isEmail,
        paidText: paidText,
        owedCents: owedCents,
        needsAttention: needsAttention,
        readPayout: readPayout,
        savePayout: savePayout,
        payoutCard: payoutCard,
        showPayout: showPayout,
        PAYOUT_COPY: PAYOUT_COPY,
        SAVE_MESSAGES: SAVE_MESSAGES,
    }

    run().catch(function (error) {
        log('run failed: ' + (error && error.message ? error.message : String(error)))
        var R = window.ReferEarn
        if (R && typeof R.flush === 'function') {
            R.D = 'error'
            R.DATA = null
            R.flush()
        }
    })
})()
