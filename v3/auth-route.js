/**
 * V3 login router.
 *
 * @release v1.59.679
 *
 * Loaded by the site-head v3/auth-page-loader.js on the V3 login pages
 * (/login and /starter-login) and /auth-route only. Every V3 login form must
 * redirect to /auth-route so shared Memberstack plan redirects can remain
 * unchanged for V2. v3/route-guard.js is delivered only from its static
 * parser-inserted deferred sitewide tag. Only the /auth-route branch below
 * reads the guard's role contract, so the loader waits for DOMContentLoaded
 * there — the deferred guard has completed by then, and only there is the guard
 * guaranteed to execute before this file. On the two login paths the loader
 * inserts immediately, so this file usually executes BEFORE the deferred guard;
 * that branch configures login-page behavior and never reads the role contract.
 * The loader never inserts a second copy of the guard.
 *
 * Talent members additionally get a funnel-position check here, because
 * /auth-route is the one page every Talent login passes through. The product
 * flow is Apply → Build profile → Login → Onboarding → Dashboard, and one lean
 * Xano endpoint answers where in that flow the member actually is:
 *
 *   GET api:KZf7nFnk/starters_onboarding/get_build_profile_status
 *   → {has_record, build_profile_done, onboarding_done, profile_type,
 *      platform_status}
 *
 * No inputs; the member is derived from the bearer token traded from the
 * Memberstack JWT. The router reads two of those fields:
 *
 *   - build_profile_done false → /build-profile/select-profile
 *   - done, not onboarded      → /starter-onboarding (wins over any `next`)
 *   - done and onboarded       → the normal `next`/role-home routing
 *
 * `build_profile_done` is deliberately STRICTER than the "does a freelancers_v3
 * row exist" test it replaced on 2026-08-04: it also requires the row's
 * `profile_type_30` to be non-empty, which the Build-profile submit is what
 * stamps. The row itself is created earlier, so row-existence said "finished"
 * for anyone who merely started the form — 282 of 955 rows carry an empty
 * `profile_type_30`, and every one of those members was being routed past a step
 * they had not completed. They are now sent back to finish it.
 *
 * PAID BRANDS NOW COST A XANO CALL TOO (deliberate change, 2026-08-06). Until
 * this release the sentence here read "Brand roles and unmapped members never
 * trigger a Xano call at all", and for Brands that is no longer true. The Brand
 * profile-completion funnel needs the same "where is this member" answer at
 * /auth-route that Talent already gets, from the mirror endpoint:
 *
 *   GET api:KZf7nFnk/starters_onboarding/get_brand_profile_status
 *   → {has_record, brand_profile_done}
 *
 * Same no-input, bearer-token shape, same single 8s budget, same fail-open rule:
 *
 *   - has_record true AND brand_profile_done false → /complete-profile, and it
 *     WINS over any stored or query `next`, exactly as the Talent onboarding
 *     branch does
 *   - anything else, including has_record false     → the normal `next`/role-home
 *     routing
 *
 * Scope is `brand-paid` and nothing else. `brand-free` has no /complete-profile
 * form to finish and unmapped members have no funnel, so both remain zero-network
 * logins — the extra round trip is spent only on the one role whose answer can
 * change the destination. Existing brands are grandfathered `brand_profile_done:
 * true` in brands_v3, so in practice only new signups are ever diverted. A member
 * who just submitted the form is answered from the sessionStorage marker
 * `thestarters:v3-brand-profile-completed` (written by
 * v3/brand-account-controller.js) with no network call at all, which is what stops
 * the Memberstack → Xano webhook's catch-up window from bouncing a fresh completer
 * back onto the form.
 *
 * The check FAILS OPEN in every other case — logged out of Xano, token trade
 * rejected, HTTP error, malformed body, or the whole check exceeding its 8s
 * budget — and the member is routed exactly as before. This is funnel UX,
 * never a security boundary: Memberstack gated content, v3/route-guard.js, and
 * Xano endpoint authorization remain the enforced layers. Unmapped members never
 * trigger a Xano call at all.
 */
;(function () {
  'use strict'

  if (window.__startersV3AuthRouterBooted) return
  window.__startersV3AuthRouterBooted = true

  var APPROVED_HOSTS = new Set([
    'the-starters-3-0.webflow.io',
    'thestarters.com',
    'www.thestarters.com',
  ])
  // The canonical login page, and the only one this router ever CONSTRUCTS a
  // URL for (the logged-out bounce off /auth-route).
  var LOGIN_PATH = '/login'
  // Every page that carries a V3 login form and therefore needs its redirect
  // rewritten. /starter-login is the Talent-facing form; it is a real page with
  // its own [data-ms-form="login"] and was previously left on the shared
  // Memberstack plan redirect, skipping /auth-route entirely.
  //
  // /sign-up is deliberately ABSENT. v3/starters-ms-redirect.js owns signup-form
  // redirects through its `starters-ms-redirect` markers (per-page return
  // destinations for the signup modals) and skips any form that already carries
  // a non-empty `redirect`. Adding /sign-up here would set that attribute first
  // and silently disable the marker system.
  var LOGIN_PATHS = ['/login', '/starter-login']
  var ROUTE_PATH = '/auth-route'
  var ONBOARDING_PATH = '/starter-onboarding'
  var BUILD_PROFILE_PATH = '/build-profile/select-profile'
  // The paid-Brand equivalent of ONBOARDING_PATH: the one page a Brand who has
  // not finished their profile belongs on. Deliberately absent from
  // ROLE_DESTINATIONS below — it is a destination this router CONSTRUCTS, never
  // one it accepts from a `next`.
  var COMPLETE_PROFILE_PATH = '/complete-profile'
  var NEXT_STORAGE_KEY = 'thestarters:v3-auth-next'
  // Timing carries timestamps only. It never stores member IDs, emails,
  // Memberstack cookies, Xano tokens, or requested destinations.
  var TIMING_STORAGE_KEY = 'thestarters:v3-auth-route-timing'
  var TIMING_MARK_PREFIX = 'starters:v3-auth-route:'
  var TIMING_MAX_AGE_MS = 120000
  // Written by v3/brand-account-controller.js the moment a profile submit's
  // durable member write resolves, and read here as "done" so the Memberstack →
  // Xano webhook's catch-up window cannot bounce a fresh completer back onto the
  // form. Never written or cleared by this file.
  var BRAND_PROFILE_MARKER_KEY = 'thestarters:v3-brand-profile-completed'
  var MEMBERSTACK_TIMEOUT_MS = 10000
  var LOG_PREFIX = '[v3-auth-route]'

  // Same Xano surface the sibling v3 modules use (see
  // v3/onboarding-done-redirect.js, opportunities-3.0.js). The plumbing is
  // duplicated rather than shared on purpose: each browser-facing script is
  // dropped into a Webflow page on its own and must stand alone.
  var XANO_AUTH_BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:g1vmSLWh'
  var XANO_ONBOARDING_BASE = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:KZf7nFnk'
  var TRADE_TOKEN_PATH = '/auth/trade-token/v3'
  // The lean funnel-status read. No inputs: the member is derived from the
  // bearer token, exactly like the get_freelancers read it replaced.
  var BUILD_PROFILE_STATUS_PATH =
    '/starters_onboarding/get_build_profile_status'
  // The Brand mirror of it, same no-input bearer-token shape:
  // {has_record, brand_profile_done}.
  var BRAND_PROFILE_STATUS_PATH =
    '/starters_onboarding/get_brand_profile_status'

  // One OVERALL deadline for the token trade plus the status read, not a
  // per-request timeout. /auth-route is a blank hop page, so the member is
  // staring at nothing while this runs; past the budget the funnel check is
  // abandoned and the standard destination wins.
  // Production traces can spend more than four seconds across the CORS
  // preflights, token trade, and the status read even when every request
  // succeeds. Eight seconds keeps the blank hop bounded while covering the
  // observed cold path instead of failing open to the role home.
  var ONBOARDING_CHECK_BUDGET_MS = 8000

  // Funnel POSITION, not a record shape: where the member actually is in Apply →
  // Build profile → Onboarding → Dashboard. Same four values as
  // v3/build-profile-redirect.js.
  var FUNNEL_BUILD_PROFILE = 'build-profile'
  var FUNNEL_ONBOARDING = 'onboarding'
  var FUNNEL_DONE = 'done'
  var FUNNEL_UNKNOWN = 'unknown'

  // The paid-Brand funnel has exactly one step, so it needs one position of its
  // own; DONE and UNKNOWN are the shared vocabulary above, and both route
  // normally here.
  var FUNNEL_COMPLETE_PROFILE = 'complete-profile'

  /* ------------------------------ diagnostics ------------------------------ */
  // Funnel routing is invisible to the member (one blank page replacing itself
  // with another), so staging gets a running commentary and production stays
  // silent apart from the existing configuration-error console.error calls.
  // Anchored host patterns, same shape as the sibling v3 scripts: a lookalike
  // such as "notwebflow.io" must not read as staging.

  function stagingHost(hostname) {
    var host = hostname || ''
    return (
      /(\.|^)webflow\.io$/.test(host) ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      /(\.|^)trycloudflare\.com$/.test(host)
    )
  }

  function diagnosticsEnabled() {
    if (window.STARTERS_DEBUG === true) return true
    return stagingHost((window.location && window.location.hostname) || '')
  }

  function note(message) {
    if (!diagnosticsEnabled()) return
    try {
      console.info(LOG_PREFIX + ' ' + message)
    } catch (error) {}
  }

  function warn(message) {
    if (!diagnosticsEnabled()) return
    try {
      console.warn(LOG_PREFIX + ' ' + message)
    } catch (error) {}
  }

  function describe(error) {
    return (error && error.message) || String(error)
  }

  // The stored receipt, or null when there is none, it is unreadable, it has no
  // usable `startedAt`, or it is past the two-minute ceiling.
  function readLoginTiming() {
    try {
      var raw = window.sessionStorage.getItem(TIMING_STORAGE_KEY)
      var parsed = raw ? JSON.parse(raw) : null
      if (!parsed || typeof parsed !== 'object') return null
      var startedAt = Number(parsed.startedAt)
      if (!Number.isFinite(startedAt)) return null
      if (Date.now() - startedAt > TIMING_MAX_AGE_MS) return null
      return parsed
    } catch (error) {
      return null
    }
  }

  function timingStartedAt() {
    var receipt = readLoginTiming()
    return receipt === null ? null : Number(receipt.startedAt)
  }

  // `provider` is the only thing the receipt records beyond timestamps, and it
  // is a boolean about the attempt's SHAPE, not about the member or the chosen
  // provider: a provider login leaves the site and comes back through a fresh
  // page load, so it is the one attempt whose flow can still be in progress
  // while a login page boots (see configureLoginForms).
  function writeLoginTiming(viaProvider) {
    var receipt = { startedAt: Date.now() }
    if (viaProvider) receipt.provider = true
    try {
      window.sessionStorage.setItem(TIMING_STORAGE_KEY, JSON.stringify(receipt))
    } catch (error) {}
    timingMark('login-submit')
  }

  function beginLoginTiming() {
    writeLoginTiming(false)
  }

  function beginProviderLoginTiming() {
    writeLoginTiming(true)
  }

  function clearLoginTiming() {
    try {
      window.sessionStorage.removeItem(TIMING_STORAGE_KEY)
    } catch (error) {}
  }

  function providerAttemptInFlight() {
    var receipt = readLoginTiming()
    return receipt !== null && receipt.provider === true
  }

  // A receipt only becomes readable evidence once /auth-route actually hands
  // off. Without `redirectedAt` the loader discards it, so a rejected password
  // or an abandoned login page can never be reported later as a
  // login-to-destination duration.
  function confirmRedirectTiming() {
    var startedAt = timingStartedAt()
    if (startedAt === null) return
    try {
      window.sessionStorage.setItem(
        TIMING_STORAGE_KEY,
        JSON.stringify({ startedAt: startedAt, redirectedAt: Date.now() }),
      )
    } catch (error) {}
  }

  function timingMark(stage) {
    var markName = TIMING_MARK_PREFIX + stage
    try {
      if (window.performance && typeof window.performance.mark === 'function') {
        window.performance.mark(markName)
      }
    } catch (error) {}

    var startedAt = timingStartedAt()
    var detail = { stage: stage }
    if (startedAt !== null)
      detail.elapsedMs = Math.max(0, Date.now() - startedAt)
    try {
      window.dispatchEvent(
        new CustomEvent('starters:v3-auth-route-timing', { detail: detail }),
      )
    } catch (error) {}
  }

  function requestRedirect(destination) {
    confirmRedirectTiming()
    timingMark('redirect-request')
    window.location.replace(destination)
  }

  /**
   * route-guard.js is loaded sitewide before page controllers and owns the
   * stable plan-ID role contract. Reusing its exported API keeps login routing,
   * direct access, and /dashboard on one resolver.
   */
  function roleContract() {
    var contract = window.StartersV3RouteGuard
    if (
      !contract ||
      typeof contract.memberRole !== 'function' ||
      typeof contract.memberRoleError !== 'function' ||
      typeof contract.roleHome !== 'function'
    ) {
      return null
    }
    return contract
  }

  // Backwards-compatible diagnostic wrappers around the shared role contract.
  function activePlanIds(member) {
    var contract = roleContract()
    return contract ? contract.activePlanIds(member) : []
  }
  function memberRole(member) {
    var contract = roleContract()
    return contract ? contract.memberRole(member) : null
  }
  function memberRoleError(member) {
    var contract = roleContract()
    return contract
      ? contract.memberRoleError(member)
      : 'role-contract-unavailable'
  }
  function roleHome(member) {
    var contract = roleContract()
    return contract ? contract.roleHome(member) : null
  }
  function hasCompletedQuiz(member) {
    var contract = roleContract()
    return contract ? contract.hasCompletedQuiz(member) : false
  }
  function brandFreeHome(member) {
    var contract = roleContract()
    return contract ? contract.brandFreeHome(member) : null
  }

  var ROLE_DESTINATIONS = {
    talent: new Set([
      '/starter-dashboard',
      // route-guard.js sends a logged-out visitor to /starter-onboarding
      // through /login?next=/starter-onboarding, so the round trip only closes
      // if the router is willing to hand that path back.
      '/starter-onboarding',
      '/build-profile/select-profile',
      '/build-profile/full-profile',
      '/build-profile/consult',
      '/starter-edit-profile',
      '/messages',
      '/opportunities-freelancer-view',
      '/opportunities',
      '/opportunities/',
      // Talent invoicing, guarded by route-guard.js as Talent-only since
      // 2026-08-03. Both slash forms, matching the guard's two page entries.
      '/generate-invoice',
      '/generate-invoice/',
    ]),
    'brand-paid': new Set([
      '/all-starters',
      '/brand-dashboard',
      // route-guard.js guards the Saved Starters list as paid-Brand only and
      // sends a logged-out visitor through /login?next=/favorites, so the round
      // trip only closes if the router is willing to hand that path back. Both
      // slash forms, matching the guard's two page entries.
      '/favorites',
      '/favorites/',
      '/opportunities-brands-view',
      '/opportunities',
      '/opportunities/',
      '/messages',
      // /complete-profile is deliberately absent (decision 2026-08-03).
      // Memberstack's `restrict-pages` gated group owns that page outright and
      // redirects a logged-out visitor to /login with no `?next=`, so there is
      // no round trip for the router to close and route-guard.js no longer
      // lists it either.
    ]),
    'brand-free': new Set(['/all-starters', '/quiz', '/quiz-results']),
  }
  var ROLE_DESTINATION_PREFIXES = {
    talent: ['/opportunities/'],
    'brand-paid': ['/opportunities/'],
    'brand-free': [],
  }

  ROLE_DESTINATIONS['brand-paid'].add('/opportunities---create')

  function callNotificationFragment(url) {
    if (
      url.pathname !== '/brand-dashboard' &&
      url.pathname !== '/starter-dashboard'
    ) return ''
    var anchor = String(url.hash || '').trim().toLowerCase()
    if (anchor !== '#calls' && anchor !== '#calls-section') return ''

    function one(name) {
      var values = url.searchParams
        .getAll(name)
        .map(function (value) { return String(value || '').trim() })
        .filter(Boolean)
      if (!values.length) return ''
      for (var i = 1; i < values.length; i++) {
        if (values[i] !== values[0]) return ''
      }
      return values[0]
    }

    var bookingId = one('booking_id')
    var revisionValue = one('revision')
    var environment = one('environment').toLowerCase()
    var revision = Number(revisionValue)
    var expectedEnvironment =
      window.location.hostname === 'the-starters-3-0.webflow.io'
        ? 'test'
        : 'production'
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(bookingId) ||
      !/^\d+$/.test(revisionValue) ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      environment !== expectedEnvironment
    ) return ''
    return anchor
  }

  function localPath(rawValue) {
    if (!rawValue || typeof rawValue !== 'string') return null

    try {
      var url = new URL(rawValue, window.location.origin)
      if (url.origin !== window.location.origin) return null
      if (url.username || url.password) return null
      var fragment = callNotificationFragment(url)
      return url.pathname + url.search + fragment
    } catch (error) {
      return null
    }
  }

  function pathnameOf(localDestination) {
    try {
      return new URL(localDestination, window.location.origin).pathname
    } catch (error) {
      return null
    }
  }

  function destinationFor(member, requestedDestination) {
    var role = memberRole(member)
    if (!role) return null

    var requested = localPath(requestedDestination)
    var requestedPathname = pathnameOf(requested)
    var matchesRoleDestination =
      requestedPathname &&
      (ROLE_DESTINATIONS[role].has(requestedPathname) ||
        ROLE_DESTINATION_PREFIXES[role].some(function (prefix) {
          if (!requestedPathname.startsWith(prefix)) return false
          var suffix = requestedPathname.slice(prefix.length)
          return suffix.length > 0 && !suffix.includes('/')
        }))
    if (requested && matchesRoleDestination) {
      return requested
    }

    return roleHome(member)
  }

  function readStoredDestination() {
    try {
      return window.sessionStorage.getItem(NEXT_STORAGE_KEY)
    } catch (error) {
      return null
    }
  }

  function storeRequestedDestination(destination) {
    try {
      window.sessionStorage.setItem(NEXT_STORAGE_KEY, destination)
    } catch (error) {}
  }

  function clearRequestedDestination() {
    try {
      window.sessionStorage.removeItem(NEXT_STORAGE_KEY)
    } catch (error) {}
  }

  function requestedDestination() {
    var queryValue = new URLSearchParams(window.location.search).get('next')
    var queryDestination = localPath(queryValue)
    if (queryDestination) {
      storeRequestedDestination(queryDestination)
      return queryDestination
    }
    return localPath(readStoredDestination())
  }

  function consumeRequestedDestination() {
    var destination = requestedDestination()
    clearRequestedDestination()
    return destination
  }

  function isLoginPath(pathname) {
    return LOGIN_PATHS.indexOf(pathname) !== -1
  }

  function configureLoginForms() {
    // A login page is the start of a flow, never the middle of one, with one
    // exception: a provider login leaves the site and returns through a fresh
    // page load — that is why Memberstack has to stash `data-ms-redirect` in
    // session storage — and that return can land back on a login path before
    // Memberstack honors the stash. That receipt is the flow still in progress,
    // so it survives; every other receipt still here belongs to an earlier
    // attempt that never reached /auth-route, and a provider receipt past the
    // two-minute ceiling is no longer in flight either.
    if (!providerAttemptInFlight()) clearLoginTiming()

    var queryValue = new URLSearchParams(window.location.search).get('next')
    var queryDestination = localPath(queryValue)
    if (queryDestination) {
      storeRequestedDestination(queryDestination)
    } else {
      clearRequestedDestination()
    }

    // Both attributes are required. Memberstack only reads `data-ms-redirect`
    // from a click listener (it stashes the value in sessionStorage when a click
    // lands inside the element), so an Enter-key submit never registers the
    // override and the member falls through to the server-side loginRedirect.
    // Its email/password submit handler reads the plain `redirect` attribute off
    // the form directly, which covers Enter-key submits and outranks both the
    // stored override and the server value. Keep `data-ms-redirect` too: it is
    // what carries the destination through the click-driven provider flows.
    //
    // Timing measures the login-to-destination interval, so only the login form
    // starts a receipt. The signup form on these pages routes through
    // /auth-route on the same attributes above, but account creation, Turnstile,
    // and plan assignment make it a structurally different and longer flow;
    // measuring it under the `login-submit` stage would inflate the number this
    // receipt exists to report. It still has to DROP the receipt: a signup
    // attempt leaving this page is the one flow that would otherwise let a
    // rejected password on the same visit be confirmed at /auth-route as a
    // login-to-destination duration. The kind is read off the form itself, the
    // same nearest-kind dispatch the delegated click handler does below.
    document
      .querySelectorAll('[data-ms-form="login"], [data-ms-form="signup"]')
      .forEach(function (form) {
        form.setAttribute('data-ms-redirect', ROUTE_PATH)
        form.setAttribute('redirect', ROUTE_PATH)
        bindAttemptSubmit(
          form,
          form.getAttribute('data-ms-form') === 'signup'
            ? clearLoginTiming
            : beginLoginTiming,
        )
      })
    bindAttemptClicks()
    bindLoginErrorCopy()
    addGoogleLoginHints()
  }

  function bindAttemptSubmit(form, onAttempt) {
    if (
      typeof form.addEventListener !== 'function' ||
      form.__startersAuthTimingBound
    ) {
      return
    }
    form.__startersAuthTimingBound = true
    form.addEventListener('submit', onAttempt)
  }

  // Memberstack's `[data-ms-auth-provider]` controls are links that complete a
  // login without ever submitting a form, and this site's other consumer of them
  // collects them document-wide rather than as form descendants (see
  // quiz-main/quiz-main.js), so their placement relative to the auth forms is
  // not something this router can assume. Delegating from `document` keeps the
  // login-restarts / signup-drops split wherever the control actually sits.
  //
  // Ownership is the NEAREST auth form, resolved in one `closest` call so a
  // nested form follows real selector-list semantics rather than the order the
  // branches happen to be written in. These pages exist to log a member in, so a
  // provider control with no owning auth form is a login attempt: it restarts
  // the receipt, which contains a rejected password's timestamp just as a clear
  // would while still measuring the flow. A plain submit button outside both
  // forms belongs to some unrelated form and is left alone.
  function bindAttemptClicks() {
    if (
      typeof document.addEventListener !== 'function' ||
      document.__startersAuthTimingBound
    ) {
      return
    }
    document.__startersAuthTimingBound = true
    document.addEventListener('click', function (event) {
      var target = event && event.target
      if (!target || typeof target.closest !== 'function') return
      // Native and Memberstack submit controls continue through the form's
      // `submit` event, which is the single timing boundary for those attempts.
      // Provider links do not submit the form, so only they need click handling.
      var provider = target.closest('[data-ms-auth-provider]')
      if (!provider || typeof provider.closest !== 'function') return
      var owner = provider.closest(
        '[data-ms-form="login"], [data-ms-form="signup"]',
      )
      var kind =
        owner && typeof owner.getAttribute === 'function'
          ? owner.getAttribute('data-ms-form')
          : null
      if (kind === 'signup') {
        clearLoginTiming()
        return
      }
      beginProviderLoginTiming()
    })
  }

  /* ---------------------------- login error copy --------------------------- */
  // JP decision 2026-10-08 (2a). Memberstack writes two terse messages into the
  // login error banner: "The provided credentials are invalid." and, after a
  // Google click on a password account, "Please login with your email.". Neither
  // offers a way out. For those two messages only, this shows plainer copy with a
  // real link to the shared /forgot-password flow. Any other message stays
  // exactly as Memberstack wrote it.
  //
  // Memberstack's own text node is never rewritten. It is hidden and the copy is
  // added beside it, so anything that classifies the banner by its
  // `[data-ms-message-text]` text (native-form-diagnostics.js) still reads the
  // original Memberstack message. The wrong-password copy is identical for a
  // wrong email, so it says nothing about whether an account exists.
  //
  // Memberstack hides the banner on its own timer about 7 seconds after it shows
  // it. While the copy is up the banner is shown again, so the message and its
  // link stay until the next login attempt (a form submit or a provider click),
  // which hides the banner and puts Memberstack's text back.
  var ERROR_BANNER_SELECTOR = '[data-ms-message="error"]'
  var ERROR_TEXT_SELECTOR = '[data-ms-message-text]'
  var ERROR_COPY_ATTRIBUTE = 'data-starters-login-error-copy'
  var FORGOT_PASSWORD_PATH = '/forgot-password'
  // Each line is a list of parts; a `{ link }` part renders as a real anchor to
  // FORGOT_PASSWORD_PATH.
  var LOGIN_ERROR_COPY = [
    {
      code: 'invalid_credentials',
      pattern:
        /credentials are invalid|invalid (email|password|credentials)|incorrect (email|password)/i,
      lines: [
        ['That email and password do not match. ', { link: 'Forgot password?' }],
        ['If you signed up with Google, use "Continue with Google".'],
      ],
    },
    {
      code: 'use_email_login',
      pattern: /login with your email|log in with (your )?email/i,
      lines: [
        [
          'This account uses an email and password, not Google. Enter them above to log in, or ',
          { link: 'reset your password' },
          '.',
        ],
      ],
    },
  ]

  function loginErrorCopyFor(message) {
    var text = String(message || '')
    for (var index = 0; index < LOGIN_ERROR_COPY.length; index += 1) {
      if (LOGIN_ERROR_COPY[index].pattern.test(text)) return LOGIN_ERROR_COPY[index]
    }
    return null
  }

  function bannerShown(banner) {
    if (banner.hidden || banner.style.display === 'none') return false
    if (typeof window.getComputedStyle !== 'function') return true
    var style = window.getComputedStyle(banner)
    return !style || style.display !== 'none'
  }

  function renderLoginErrorCopy(entry, textElement) {
    var copy = document.createElement('div')
    copy.setAttribute(ERROR_COPY_ATTRIBUTE, entry.code)
    copy.setAttribute('role', 'alert')
    // Same typography as the Memberstack text it stands in for.
    if (textElement.className) copy.className = textElement.className
    entry.lines.forEach(function (parts) {
      var line = document.createElement('span')
      line.style.display = 'block'
      parts.forEach(function (part) {
        if (typeof part === 'string') {
          line.appendChild(document.createTextNode(part))
          return
        }
        var link = document.createElement('a')
        link.setAttribute('href', FORGOT_PASSWORD_PATH)
        link.style.color = 'inherit'
        link.style.textDecoration = 'underline'
        link.textContent = part.link
        line.appendChild(link)
      })
      copy.appendChild(line)
    })
    return copy
  }

  function clearLoginErrorCopy(banner) {
    var state = banner.__startersLoginErrorCopy
    if (!state) return
    banner.__startersLoginErrorCopy = null
    if (state.copy.parentNode) state.copy.parentNode.removeChild(state.copy)
    state.text.style.display = state.textDisplay
  }

  function syncLoginErrorCopy(banner) {
    var text = banner.querySelector(ERROR_TEXT_SELECTOR)
    var entry = text ? loginErrorCopyFor(text.textContent) : null
    var state = banner.__startersLoginErrorCopy
    if (state && (!entry || state.code !== entry.code || state.text !== text)) {
      clearLoginErrorCopy(banner)
      state = null
    }
    if (!entry) return
    if (state) {
      // Memberstack's hide timer fired; keep the copy up until the next attempt.
      if (banner.style.display === 'none') banner.style.display = state.display
      return
    }
    // Wait until Memberstack actually shows this message.
    if (!bannerShown(banner)) return
    var copy = renderLoginErrorCopy(entry, text)
    banner.__startersLoginErrorCopy = {
      code: entry.code,
      copy: copy,
      display: banner.style.display || 'block',
      text: text,
      textDisplay: text.style.display,
    }
    text.style.display = 'none'
    text.parentNode.insertBefore(copy, text.nextSibling)
    if (entry.code === 'use_email_login') focusLoginField(banner)
  }

  // After a Google click on a password account, put the cursor where the member
  // has to continue: the email field, or the password field when the email is
  // already filled. A field the member is already using keeps the focus.
  function focusLoginField(banner) {
    var form = banner.closest('[data-ms-form="login"]')
    if (!form) return
    var active = document.activeElement
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return
    var email = form.querySelector('[data-ms-member="email"]')
    var password = form.querySelector('[data-ms-member="password"]')
    var field = email && !email.value ? email : password
    if (field && typeof field.focus === 'function') field.focus()
  }

  /* --------------------------- Google login hint --------------------------- */
  // Most members who click Google here have a password account (2026-12-15: 134
  // of 171 people in 30 days). Say who the button is for before the click.
  var GOOGLE_HINT_ATTRIBUTE = 'data-starters-google-login-hint'
  var GOOGLE_HINT_TEXT = 'Only for accounts created with Google.'

  function addGoogleLoginHints() {
    document
      .querySelectorAll('[data-ms-auth-provider="google"]')
      .forEach(function (button, index) {
        if (!button.closest('[data-ms-form="login"]')) return
        if (button.getAttribute('aria-describedby')) return
        var hint = document.createElement('p')
        var id = 'starters-google-login-hint-' + index
        hint.setAttribute('id', id)
        hint.setAttribute(GOOGLE_HINT_ATTRIBUTE, '')
        hint.style.margin = '0'
        hint.style.fontSize = '0.875rem'
        hint.style.textAlign = 'center'
        hint.textContent = GOOGLE_HINT_TEXT
        button.setAttribute('aria-describedby', id)
        button.parentNode.insertBefore(hint, button.nextSibling)
      })
  }

  // The banners this page watches, so a new attempt needs no DOM query.
  var loginErrorBanners = []

  // A new attempt starts: drop the old message so it is never read as this
  // attempt's outcome.
  function releaseLoginErrorCopy() {
    loginErrorBanners.forEach(function (banner) {
      if (!banner.__startersLoginErrorCopy) return
      clearLoginErrorCopy(banner)
      banner.style.display = 'none'
    })
  }

  // Capture phase on `document`, so the old message is gone before Memberstack's
  // own submit or provider handler can show this attempt's result.
  function isLoginAttempt(event) {
    var target = event && event.target
    if (!target || typeof target.closest !== 'function') return false
    if (event.type === 'click') return Boolean(target.closest('[data-ms-auth-provider]'))
    return Boolean(target.closest('[data-ms-form]'))
  }

  function bindLoginErrorCopy() {
    if (typeof MutationObserver !== 'function') return
    if (!document.__startersLoginErrorCopyBound) {
      document.__startersLoginErrorCopyBound = true
      ;['submit', 'click'].forEach(function (name) {
        document.addEventListener(
          name,
          function (event) {
            if (isLoginAttempt(event)) releaseLoginErrorCopy()
          },
          true,
        )
      })
    }
    document.querySelectorAll(ERROR_BANNER_SELECTOR).forEach(function (banner) {
      if (banner.__startersLoginErrorCopyBound) return
      banner.__startersLoginErrorCopyBound = true
      loginErrorBanners.push(banner)
      new MutationObserver(function () {
        syncLoginErrorCopy(banner)
      }).observe(banner, {
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden'],
        characterData: true,
        childList: true,
        subtree: true,
      })
      syncLoginErrorCopy(banner)
    })
  }

  function waitForMemberstack() {
    if (
      window.$memberstackDom &&
      typeof window.$memberstackDom.getCurrentMember === 'function'
    ) {
      return Promise.resolve(window.$memberstackDom)
    }

    return new Promise(function (resolve) {
      var startedAt = Date.now()
      var timer = window.setInterval(function () {
        if (
          window.$memberstackDom &&
          typeof window.$memberstackDom.getCurrentMember === 'function'
        ) {
          window.clearInterval(timer)
          resolve(window.$memberstackDom)
          return
        }

        if (Date.now() - startedAt >= MEMBERSTACK_TIMEOUT_MS) {
          window.clearInterval(timer)
          resolve(null)
        }
      }, 100)
    })
  }

  /* --------------------------- onboarding funnel --------------------------- */

  /**
   * The single 8s budget for the whole check. One AbortController is shared by
   * both requests so an expiry releases the sockets too, and `expiry` resolves
   * (never rejects) with FUNNEL_UNKNOWN so the caller's race reads like any
   * other inconclusive answer. `label` only names the check in the staging
   * warning — the Talent and Brand checks share the budget, not a request.
   */
  function startCheckBudget(label) {
    var controller =
      typeof window.AbortController === 'function'
        ? new window.AbortController()
        : null
    var timer = null

    var expiry = new Promise(function (resolve) {
      timer = window.setTimeout(function () {
        timer = null
        if (controller) {
          try {
            controller.abort()
          } catch (error) {}
        }
        warn(
          label +
            ' exceeded its ' +
            ONBOARDING_CHECK_BUDGET_MS +
            'ms budget; using the standard destination.',
        )
        resolve(FUNNEL_UNKNOWN)
      }, ONBOARDING_CHECK_BUDGET_MS)
    })

    return {
      expiry: expiry,
      signal: controller ? controller.signal : undefined,
      cancel: function () {
        if (timer === null) return
        window.clearTimeout(timer)
        timer = null
      },
    }
  }

  /**
   * Tolerant on purpose: the trade endpoint has been seen to answer a raw
   * string, `{authToken}`, and `{token}`, and all three are valid.
   */
  async function tradeForXanoToken(memberstack, signal) {
    if (typeof memberstack.getMemberCookie !== 'function') {
      throw new Error('Memberstack cannot supply a member cookie')
    }

    var memberstackToken = await memberstack.getMemberCookie()
    if (!memberstackToken) throw new Error('No Memberstack session cookie')

    // The `-end` mark lives in a `finally` so the stage is paired for every
    // outcome, not just the happy path: an HTTP error, an unusable body, a
    // rejected fetch, and the shared budget's abort all end the trade, and a
    // consumer pairing stages must never be left holding an open interval.
    timingMark('token-trade-start')
    try {
      var response = await window.fetch(
        XANO_AUTH_BASE +
          TRADE_TOKEN_PATH +
          '?token=' +
          encodeURIComponent(memberstackToken),
        { signal: signal },
      )
      var data = await response.json().catch(function () {
        return null
      })
      if (!response.ok) {
        throw new Error('Xano token trade failed with ' + response.status)
      }
      var token =
        typeof data === 'string' ? data : data && (data.authToken || data.token)
      if (!token) throw new Error('Xano token trade returned no token')
      return token
    } finally {
      timingMark('token-trade-end')
    }
  }

  /**
   * `{has_record, build_profile_done, onboarding_done, profile_type,
   * platform_status}` → a funnel position. Strict in both directions, because
   * here the three answers route three different ways and UNKNOWN is the only
   * one that fails open:
   *
   *   - only a literal `false` on `build_profile_done` means "still building"
   *     and earns the /build-profile/select-profile redirect. Anything else
   *     non-`true` (missing, null, a string) is a body this router does not
   *     understand, so it reads UNKNOWN and the standard destination wins.
   *   - only a literal `true` on `onboarding_done` counts as onboarded, so a
   *     missing or odd value biases toward sending the member into onboarding
   *     rather than past it.
   *
   * `has_record` is deliberately unread. A row can exist for a member who never
   * finished the form, and treating that as "done building" is exactly the bug
   * this endpoint replaced.
   */
  function funnelStateFrom(payload) {
    if (!payload || typeof payload !== 'object') return FUNNEL_UNKNOWN
    if (payload.build_profile_done === false) return FUNNEL_BUILD_PROFILE
    if (payload.build_profile_done !== true) return FUNNEL_UNKNOWN
    return payload.onboarding_done === true ? FUNNEL_DONE : FUNNEL_ONBOARDING
  }

  async function readFunnelState(memberstack, signal) {
    var token = await tradeForXanoToken(memberstack, signal)
    // Paired in a `finally` for the same reason as the token trade above.
    timingMark('status-read-start')
    try {
      var response = await window.fetch(
        XANO_ONBOARDING_BASE + BUILD_PROFILE_STATUS_PATH,
        { headers: { Authorization: 'Bearer ' + token }, signal: signal },
      )
      if (!response.ok) {
        throw new Error('get_build_profile_status responded ' + response.status)
      }
      var data = await response.json().catch(function () {
        return null
      })
      return funnelStateFrom(data)
    } finally {
      timingMark('status-read-end')
    }
  }

  /**
   * Always resolves, never rejects: every failure is FUNNEL_UNKNOWN, which the
   * caller treats as "route the member the way this page always did".
   */
  function onboardingFunnelState(memberstack) {
    if (typeof window.fetch !== 'function') {
      warn('fetch is unavailable; skipping the onboarding funnel check.')
      return Promise.resolve(FUNNEL_UNKNOWN)
    }

    var budget = startCheckBudget('onboarding check')
    return Promise.race([
      readFunnelState(memberstack, budget.signal).catch(function (error) {
        warn(
          'onboarding funnel check failed, using the standard destination: ' +
            describe(error),
        )
        return FUNNEL_UNKNOWN
      }),
      budget.expiry,
    ]).then(function (state) {
      budget.cancel()
      return state
    })
  }

  /* -------------------------- brand profile funnel -------------------------- */

  /**
   * The same-tab completion marker written by v3/brand-account-controller.js.
   * Reading the property can itself throw (Safari private mode), so the whole
   * access is wrapped and a failure reads as "no marker" — that costs one
   * fail-open Xano read rather than a wrong destination.
   *
   * Semantics match the other two readers of this key
   * (v3/complete-profile-redirect.js, v3/brand-profile-redirect.js): a string
   * counts once trimmed non-empty, and a non-string truthy value counts as set.
   */
  function brandProfileMarked() {
    var value
    try {
      var storage = window.sessionStorage
      if (!storage || typeof storage.getItem !== 'function') return false
      value = storage.getItem(BRAND_PROFILE_MARKER_KEY)
    } catch (error) {
      return false
    }
    if (typeof value === 'string') return value.trim() !== ''
    return !!value
  }

  /**
   * `{has_record, brand_profile_done}` → a Brand funnel position. Exactly ONE
   * shape diverts the member: a literal `true` on has_record alongside a literal
   * `false` on brand_profile_done. Everything else routes normally, which is why
   * the two non-diverting answers are told apart only for the staging log:
   *
   *   - has_record false → the member has no brands_v3 row to complete, so there
   *     is nothing to send them to. UNKNOWN, not DONE.
   *   - brand_profile_done true → genuinely finished, or grandfathered.
   *   - anything else (missing, null, the string "false", a 0) → a body this
   *     router does not understand, so it must not become a redirect.
   */
  function brandProfileStateFrom(payload) {
    if (!payload || typeof payload !== 'object') return FUNNEL_UNKNOWN
    if (payload.has_record !== true) return FUNNEL_UNKNOWN
    if (payload.brand_profile_done === false) return FUNNEL_COMPLETE_PROFILE
    if (payload.brand_profile_done === true) return FUNNEL_DONE
    return FUNNEL_UNKNOWN
  }

  async function readBrandProfileState(memberstack, signal) {
    var token = await tradeForXanoToken(memberstack, signal)
    // Paired in a `finally` for the same reason as the token trade above.
    timingMark('status-read-start')
    try {
      var response = await window.fetch(
        XANO_ONBOARDING_BASE + BRAND_PROFILE_STATUS_PATH,
        { headers: { Authorization: 'Bearer ' + token }, signal: signal },
      )
      if (!response.ok) {
        throw new Error('get_brand_profile_status responded ' + response.status)
      }
      var data = await response.json().catch(function () {
        return null
      })
      return brandProfileStateFrom(data)
    } finally {
      timingMark('status-read-end')
    }
  }

  /**
   * Always resolves, never rejects — same contract as onboardingFunnelState().
   * The marker short-circuit comes first and costs no network at all.
   */
  function brandProfileState(memberstack) {
    if (brandProfileMarked()) {
      note('brand profile completion marker is set; skipping the Xano read.')
      return Promise.resolve(FUNNEL_DONE)
    }

    if (typeof window.fetch !== 'function') {
      warn('fetch is unavailable; skipping the brand profile check.')
      return Promise.resolve(FUNNEL_UNKNOWN)
    }

    var budget = startCheckBudget('brand profile check')
    return Promise.race([
      readBrandProfileState(memberstack, budget.signal).catch(function (error) {
        warn(
          'brand profile check failed, using the standard destination: ' +
            describe(error),
        )
        return FUNNEL_UNKNOWN
      }),
      budget.expiry,
    ]).then(function (state) {
      budget.cancel()
      return state
    })
  }

  function showConfigurationError(code) {
    document.documentElement.setAttribute('data-auth-route-error', code)
    window.dispatchEvent(
      new CustomEvent('starters:v3-auth-route-error', {
        detail: { code: code },
      }),
    )
    console.error('[v3-auth-route] Unable to route member:', code)
  }

  async function routeAuthenticatedMember() {
    timingMark('router-boot')
    var memberstack = await waitForMemberstack()
    if (!memberstack) {
      showConfigurationError('memberstack-unavailable')
      return
    }
    timingMark('memberstack-ready')

    // One authoritative read. `window.memberReady` on this site resolves an
    // empty object for every visitor, logged in or not, so it carries no
    // identity to reuse — see global-embeds/session-video/README.md.
    var response = await memberstack.getCurrentMember()
    var member = response && response.data
    timingMark('member-snapshot')
    if (!member || !member.id) {
      clearLoginTiming()
      var loginNext = consumeRequestedDestination()
      var loginUrl = loginNext
        ? LOGIN_PATH + '?next=' + encodeURIComponent(loginNext)
        : LOGIN_PATH
      requestRedirect(loginUrl)
      return
    }

    // Consumed before the funnel check, and unconditionally: whichever branch
    // wins, the stored destination has had its one chance at this login.
    var requested = consumeRequestedDestination()

    // Resolved once and reused by both funnel checks. null (unmapped,
    // conflicted, or a missing role contract) matches neither branch and falls
    // through to the existing error handling below, still without a Xano call.
    var role = memberRole(member)

    // Talent only. A Brand member takes the paid-Brand branch below instead, and
    // neither branch can run for the other's role.
    if (role === 'talent') {
      var state = await onboardingFunnelState(memberstack)
      if (state === FUNNEL_BUILD_PROFILE) {
        note(
          'build profile not finished; sending Talent to ' +
            BUILD_PROFILE_PATH +
            '.',
        )
        requestRedirect(BUILD_PROFILE_PATH)
        return
      }
      if (state === FUNNEL_ONBOARDING) {
        note(
          'onboarding not done; sending Talent to ' +
            ONBOARDING_PATH +
            (requested ? ' instead of ' + requested : '') +
            '.',
        )
        requestRedirect(ONBOARDING_PATH)
        return
      }
      note('funnel state "' + state + '"; routing normally.')
    }

    // Paid Brands only (2026-08-06). brand-free has no /complete-profile form to
    // finish, so it keeps its zero-network login; see the header.
    if (role === 'brand-paid') {
      var brandState = await brandProfileState(memberstack)
      if (brandState === FUNNEL_COMPLETE_PROFILE) {
        // Wins over `next`, for the same reason the Talent onboarding branch
        // does: the member cannot use what they asked for until the profile
        // exists, and `requested` has already been consumed above.
        note(
          'brand profile not finished; sending paid Brand to ' +
            COMPLETE_PROFILE_PATH +
            (requested ? ' instead of ' + requested : '') +
            '.',
        )
        requestRedirect(COMPLETE_PROFILE_PATH)
        return
      }
      note('brand profile state "' + brandState + '"; routing normally.')
    }

    var destination = destinationFor(member, requested)
    if (!destination) {
      showConfigurationError(memberRoleError(member))
      return
    }

    note('routing to ' + destination + '.')
    requestRedirect(destination)
  }

  var api = {
    release: 'v1.59.679',
    activePlanIds: activePlanIds,
    destinationFor: destinationFor,
    hasCompletedQuiz: hasCompletedQuiz,
    brandFreeHome: brandFreeHome,
    localPath: localPath,
    memberRole: memberRole,
    memberRoleError: memberRoleError,
    roleHome: roleHome,
    // Onboarding funnel, for console diagnostics and tests.
    stagingHost: stagingHost,
    diagnosticsEnabled: diagnosticsEnabled,
    funnelStateFrom: funnelStateFrom,
    onboardingFunnelState: onboardingFunnelState,
    onboardingPath: ONBOARDING_PATH,
    buildProfilePath: BUILD_PROFILE_PATH,
    checkBudgetMs: ONBOARDING_CHECK_BUDGET_MS,
    // Brand profile funnel, same purpose.
    brandProfileMarked: brandProfileMarked,
    brandProfileStateFrom: brandProfileStateFrom,
    brandProfileState: brandProfileState,
    completeProfilePath: COMPLETE_PROFILE_PATH,
    brandProfileMarkerKey: BRAND_PROFILE_MARKER_KEY,
    isLoginPath: isLoginPath,
    loginPaths: LOGIN_PATHS.slice(),
  }
  window.StartersV3AuthRouter = api

  if (!APPROVED_HOSTS.has(window.location.hostname)) return
  if (isLoginPath(window.location.pathname)) {
    // The loader inserts this file dynamically, so it can execute before the
    // parser has reached the login form. Without this guard the form query
    // matches nothing, the /auth-route redirect attributes are never written,
    // and the login falls through to the shared Memberstack plan redirect.
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', configureLoginForms, {
        once: true,
      })
    } else {
      configureLoginForms()
    }
    return
  }
  if (window.location.pathname === ROUTE_PATH) {
    routeAuthenticatedMember().catch(function (error) {
      console.error('[v3-auth-route] Unexpected routing failure', error)
      showConfigurationError('unexpected-error')
    })
  }
})()
