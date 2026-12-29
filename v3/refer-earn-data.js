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
 *   R.DATA   { referrals: [{ name, sub, status, date, amt }], payouts: [], stats: {...} }
 *            in the shape the section embeds draw; status is trial, counted, paid or out
 *   R.D      'empty' when nobody has signed up with the code yet, 'error' when the code
 *            could not be loaded (the page then shows its error notes)
 *
 * There is no payout history to list yet, so payouts is empty; "Paid out" in the
 * totals comes from the rewards marked paid.
 *
 * Backend: the aff-api Supabase edge function in the-starters/marketplace-ops.
 * Only the Memberstack member token is sent. POST /join {auto: true} returns the
 * code and link (and enrols a Starter when the rules enrol Starters
 * automatically, as the site pop-up does); POST /stats returns the referrals,
 * totals and bonus progress. The section embeds escape everything they draw.
 *
 * When the rules don't enrol Starters automatically, /join answers "none" and the
 * code card's note offers the terms box and Get my code; that joins here with
 * POST /join {accept_terms: true} and loads the page again.
 *
 * After the sections draw, "$[amount]", "within [X] days" and "[payout timing
 * from Program rules]" in the page's text are filled from the program rules.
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
            var paysOn = amount !== null ? shortDate(payoutDate(row.dueAt, rules && rules.payoutDay)) : null
            sub = paysOn ? 'Stayed past the trial. Paid on ' + paysOn + '.' : 'Stayed past the trial.'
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
                payouts: [],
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
        // the page's state embed adds its error notes on DOMContentLoaded; run after it
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(fn, 0) })
        else setTimeout(fn, 0)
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
        wrap.replaceWith(fresh)
        var button = fresh.querySelector('button')
        var label = fresh.querySelector('.button_main-text')
        if (!button) return

        var check = document.createElement('input')
        check.type = 'checkbox'
        check.id = 're-join-terms'
        check.style.cssText = 'margin:.2rem 0 0;width:1rem;height:1rem;flex:none;accent-color:currentColor'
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

    /** The code loaded but /stats did not: a note in place of the earnings columns. */
    var showEarningsFailed = function () {
        var columns = document.querySelector('.refer-earn_columns')
        if (!columns || columns.parentNode.querySelector(':scope > .refer-earn_error')) return
        var box = document.createElement('div')
        box.className = 'refer-earn_error'
        box.style.display = 'flex'
        var title = document.createElement('b')
        title.textContent = 'We couldn’t load your earnings.'
        var text = document.createElement('p')
        text.textContent = 'Your code works. Your referred Brands and totals show here once they load. Try again in a moment.'
        box.appendChild(title)
        box.appendChild(text)
        columns.before(box)
        columns.style.display = 'none'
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
            if (todo.earningsFailed) showEarningsFailed()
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
        statsFor: statsFor,
        payoutTiming: payoutTiming,
        fillText: fillText,
        pageData: pageData,
        joinState: joinState,
        load: load,
        join: join,
        apply: apply,
        NOTES: NOTES,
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
