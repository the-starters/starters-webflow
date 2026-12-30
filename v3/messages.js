/**
 * Messages 3.0 — TalkJS inbox bootstrap.
 *
 * @release v1.59.732
 *
 * Self-contained page controller for /messages. It waits for Memberstack,
 * redirects logged-out visitors through the V3 login router while preserving
 * the current path and query, loads TalkJS and the shared signed-session owner,
 * syncs the current member's public profile, and mounts the 3.0-themed inbox
 * into #talkjs-container.
 *
 * Bootstrap recovery: a TalkJS script that fails outright (onerror) is removed
 * and retried once in this document. A readiness timeout is ambiguous instead,
 * so it never adds a second script tag; it spends one full-document reload,
 * guarded by a sessionStorage flag (`starters:messages-talkjs-recovery-reload`)
 * that survives the reload and is cleared once the inbox mounts, so a member
 * cannot be caught in a reload loop. Any bootstrap failure with no recovery
 * left replaces #talkjs-container with a `role="alert"` notice and a "Try
 * again" button; logged-out visitors still leave through the login redirect
 * without seeing it.
 *
 * Boot latency: the inbox cannot appear before talk.js (about 350 KB) and the
 * shared auth helper are on the page. Both used to be fetched only after the
 * first Memberstack round-trip, one after the other. A visitor who already has
 * a Memberstack session carries the SDK's member cache in localStorage, so
 * that key is a cheap hint to start both downloads at script evaluation, in
 * parallel with the Memberstack lookup. Visitors without the hint keep the
 * original order and download nothing before the login redirect. The warm-up
 * never decides the outcome. For talk.js, the mount path waits on the same
 * loader attempt; a failed warm-up follows the existing onerror removal plus
 * single retry, and the readiness-timeout reload guard stays unchanged. For the
 * auth helper, waitForTalkJsSessionOwner clears its cached promise on onerror
 * or timeout, so the mount path starts one fresh helper attempt after a failed
 * warm-up. If a timed-out first helper tag later executes, it is harmless:
 * v3/talkjs-auth-session.js returns early once window.StartersTalkJsSessionOwner
 * already exists.
 *
 * Deep linking: `/messages?conversation=<TalkJS conversation id>` selects an
 * existing conversation (used by dashboard preview cards). The existing
 * `/messages?with=<memberstack id>` contract asks Xano to resolve or provision
 * the exact two-person conversation and selects only the authorized id.
 * `v3/hire-message.js` produces these links from the /hire/<slug> profile pages
 * and may leave a legacy one-shot sessionStorage handoff, which this module
 * clears without using it to mutate a TalkJS participant. Xano authorizes or
 * provisions the exact thread, and the browser selects only the returned id.
 * Without either deep-link parameter no conversation authorization request
 * runs; the inbox still mounts normally. The linked conversation is selected
 * before the mount when Xano answers in time, and after it otherwise. A failure
 * leaves a working inbox either way. See createDeepLinkOpener for the reason.
 *
 * Clickable Identity: the 3.0 chat theme wraps the chat-header photo and name,
 * and the avatar beside a received message, in TalkJS ActionButtons carrying
 * that member's Memberstack id. This module answers those actions by opening
 * `/hire/<slug>` in a new tab. Members without a published profile (brands,
 * unlisted starters) resolve to an empty slug and nothing happens — the theme
 * cannot know who has a profile, so the affordance is optimistic and this
 * handler is the truth. Every failure path (bad id, resolver down, slow
 * network) is a silent no-op; the chat never shows an error over a decoration.
 *
 * The slug is resolved when the CONVERSATION opens, not when the member clicks.
 * That is a correctness requirement, not a performance one: WebKit gives a
 * cross-origin frame's forwarded click activation about a second before
 * `window.open` stops working, so a tab opened after an awaited ~2.5s resolver
 * round-trip is refused on Safari and iOS, and refused silently. See
 * createIdentityController for the full reasoning and for what happens on the
 * rare click that beats its own prefetch.
 *
 * Call requests (US-004, US-006): for a Brand or a Starter (talent) member on
 * the exact hosts in CALL_REQUEST_HOSTS, this module first asks JP's backend
 * once whether call requests are on for this member
 * (talkjs/call-request/status/v3). JP sets that switch in Xano: off, staff,
 * pilot or on. Unless the answer says on, nothing else loads and nothing shows;
 * the same when the question fails or takes too long. On every other host, and
 * for any other member, it does not even ask.
 *
 * When it is on, the module loads v3/call-request-adapter.js and
 * v3/call-request-card-actions.js, and for a Starter also
 * v3/messages-call-request.js (the row), from the same jsDelivr ref as itself
 * and with its own query string (so a refresh value on the page tag refreshes
 * them too). It installs them after the mount, with what the answer allows: a
 * Starter who may not send gets no Send and no Change. A Brand never gets the
 * row. Any failure there leaves the inbox as it is. Wiring:
 * docs/wiring/MESSAGES-CALL-REQUEST-WIRING.md#the-live-switch
 */
;(function () {
  'use strict'

  if (window.__startersMessages3Booted) return
  window.__startersMessages3Booted = true

  const TALKJS_THEME = 'the-starters-3-0'
  const TALKJS_SCRIPT_URL = 'https://cdn.talkjs.com/talk.js'
  const TALKJS_AUTH_HELPER_BASE_URL =
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/talkjs-auth-session.js'
  // Browsers keep jsDelivr `@latest` files for up to 7 days. The Messages page
  // tag's `?v=` value is what refreshes this file in returning visitors'
  // browsers; forwarding the same value to the auth helper URL refreshes the
  // helper with that one page bump. jsDelivr ignores the query for its own
  // cache, so the served helper is always the latest tag. Read while this
  // script is still executing: `document.currentScript` is null afterwards.
  const PAGE_RELEASE_VERSION = (function () {
    try {
      const src = document.currentScript && document.currentScript.src
      if (!src) return ''
      const value = new URL(src).searchParams.get('v') || ''
      return /^[0-9A-Za-z._-]{1,32}$/.test(value) ? value : ''
    } catch {
      return ''
    }
  })()
  // This file's own URL, read while it executes, for the call request files.
  const MESSAGES_SCRIPT_SRC = (function () {
    try {
      return (document.currentScript && document.currentScript.src) || ''
    } catch {
      return ''
    }
  })()
  const TALKJS_AUTH_HELPER_URL = PAGE_RELEASE_VERSION
    ? TALKJS_AUTH_HELPER_BASE_URL + '?v=' + encodeURIComponent(PAGE_RELEASE_VERSION)
    : TALKJS_AUTH_HELPER_BASE_URL
  const MEMBERSTACK_TIMEOUT_MS = 10000
  const TALKJS_TIMEOUT_MS = 15000
  const TALKJS_MAX_LOAD_ATTEMPTS = 2
  const TALKJS_READY_TIMEOUT_CODE = 'TALKJS_READY_TIMEOUT'
  const TALKJS_RELOAD_GUARD_KEY = 'starters:messages-talkjs-recovery-reload'
  // Written by the Memberstack DOM SDK after a member lookup and removed on
  // logout. Its presence only decides whether the warm-up starts early.
  const MEMBERSTACK_SESSION_HINT_KEY = '_ms-mem'
  const LOGIN_PATH = '/login'
  const DEEP_LINK_PARAM = 'with'
  const CONVERSATION_PARAM = 'conversation'
  const MAX_CONVERSATION_ID_LENGTH = 1024
  // How long the mount waits for Xano to authorize the linked conversation.
  const DEEP_LINK_HEAD_START_MS = 2500
  // After a slower answer: how long to wait for the mounted inbox to report its
  // first conversation before switching it to the linked one.
  const DEEP_LINK_INBOX_READY_MS = 5000
  // How long TalkJS has to report an open conversation before it is asked once more.
  const DEEP_LINK_REPORT_MS = 10000
  const HANDOFF_KEY = 'starters:hire-message-handoff'
  // Memberstack ids are `mem_` + an alphanumeric cuid, with an extra `sb_`
  // segment for Test Mode (sandbox) members. Anything else is a hand-edited or
  // truncated URL and must not reach TalkJS, which would create a real user
  // record for it.
  const MEMBER_ID_PATTERN = /^mem_(?:sb_)?[A-Za-z0-9]+$/
  const FEED_FILTER_ACTIONS = {
    'messages-filter-all': {},
    'messages-filter-unread': { isUnread: true },
    'messages-filter-read': { isUnread: false },
  }
  let messagesGeneration = 0

  /* --------------------------- staging diagnostics -------------------------- */

  // Same convention as account-settings/plan-dates.js: dev-only console noise on
  // staging hosts (or with the explicit debug flag), silence in production. The
  // Clickable Identity path is deliberately invisible to members, so this is the
  // only way to tell "resolved empty" from "never fired" while QA'ing it.
  // Anchored host tests on purpose — "notwebflow.io" must not read as staging.
  const LOG_PREFIX = '[messages-3.0]'

  function stagingHost(hostname) {
    const host = hostname || ''
    return (
      /(\.|^)webflow\.io$/.test(host) ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      /(\.|^)trycloudflare\.com$/.test(host)
    )
  }

  // STARTERS_DEBUG belongs here and not in stagingHost(): it may turn logging on
  // in production, but it must never widen what counts as a staging host.
  function diagnosticsEnabled() {
    if (window.STARTERS_DEBUG === true) return true
    return stagingHost((window.location && window.location.hostname) || '')
  }

  function warn(message, detail) {
    if (!diagnosticsEnabled()) return
    if (detail === undefined) console.warn(LOG_PREFIX + ' ' + message)
    else console.warn(LOG_PREFIX + ' ' + message, detail)
  }

  function waitForMemberstackDom(timeoutMs = MEMBERSTACK_TIMEOUT_MS) {
    if (
      window.$memberstackDom &&
      typeof window.$memberstackDom.getCurrentMember === 'function'
    ) {
      return Promise.resolve(window.$memberstackDom)
    }

    return new Promise((resolve) => {
      const startedAt = Date.now()
      const timer = window.setInterval(() => {
        if (
          window.$memberstackDom &&
          typeof window.$memberstackDom.getCurrentMember === 'function'
        ) {
          window.clearInterval(timer)
          resolve(window.$memberstackDom)
          return
        }

        if (Date.now() - startedAt >= timeoutMs) {
          window.clearInterval(timer)
          resolve(null)
        }
      }, 100)
    })
  }

  /**
   * Build the V3 login URL with the current path and query as `next`.
   * @returns {string}
   */
  function loginPathWithNext() {
    const next = window.location.pathname + window.location.search
    return LOGIN_PATH + '?next=' + encodeURIComponent(next)
  }

  let talkJsLoaderAttempt = null

  function installTalkJsLoader() {
    if (talkJsLoaderAttempt) return talkJsLoaderAttempt
    if (window.Talk && window.Talk.ready) {
      talkJsLoaderAttempt = {
        owned: false,
        ready: Promise.resolve(window.Talk.ready).then(() => window.Talk),
      }
      return talkJsLoaderAttempt
    }

    const callbacks = []
    const NativePromise = window.Promise
    const stub = {
      v: 3,
      ready: {
        then(callback) {
          if (NativePromise) {
            return new NativePromise((resolve, reject) => {
              callbacks.push([callback, resolve, reject])
            })
          }
          callbacks.push([callback])
        },
        catch() {
          return NativePromise && new NativePromise(() => {})
        },
        c: callbacks,
      },
    }
    const script = document.createElement('script')
    script.async = true
    script.src = TALKJS_SCRIPT_URL
    script.dataset.startersMessagesTalkjs = 'true'
    const attempt = { owned: true, script, stub, scriptFailed: false }
    const failed = new Promise((_, reject) => {
      script.onerror = () => {
        attempt.scriptFailed = true
        reject(new Error('TalkJS script failed to load'))
      }
    })

    // Install the queue before appending the async script, so the stub is in
    // place for the whole life of the request. An external async script always
    // executes in a later task, so neither order can drop a callback.
    window.Talk = stub
    document.head.appendChild(script)

    attempt.ready = Promise.race([
      Promise.resolve(stub.ready).then(() => window.Talk),
      failed,
    ])
    talkJsLoaderAttempt = attempt
    return attempt
  }

  // A second script tag is only safe once the first one is known dead. A
  // readiness timeout proves nothing: a script still in flight would execute
  // anyway and evaluate the TalkJS bundle twice, and a script that already ran
  // has replaced window.Talk, so reloading it cannot change the outcome. Only
  // an onerror-ed script that never touched the global is retryable.
  function resetTalkJsLoader(attempt) {
    if (!attempt || !attempt.owned) return false
    if (!attempt.scriptFailed) return false
    if (window.Talk !== attempt.stub) return false
    if (typeof attempt.script.remove === 'function') attempt.script.remove()
    try {
      delete window.Talk
    } catch {
      window.Talk = undefined
    }
    if (talkJsLoaderAttempt === attempt) talkJsLoaderAttempt = null
    return true
  }

  async function waitForTalkJs(timeoutMs = TALKJS_TIMEOUT_MS) {
    let lastError

    for (let index = 0; index < TALKJS_MAX_LOAD_ATTEMPTS; index += 1) {
      const attempt = installTalkJsLoader()
      let timer
      try {
        return await Promise.race([
          attempt.ready,
          new Promise((resolve, reject) => {
            timer = window.setTimeout(() => {
              const error = new Error('TalkJS did not become ready')
              error.code = TALKJS_READY_TIMEOUT_CODE
              reject(error)
            }, timeoutMs)
          }),
        ])
      } catch (error) {
        lastError = error
        if (index + 1 >= TALKJS_MAX_LOAD_ATTEMPTS) break
        if (!resetTalkJsLoader(attempt)) break
      } finally {
        if (timer) window.clearTimeout(timer)
      }
    }

    throw lastError || new Error('TalkJS did not become ready')
  }

  // A readiness timeout is ambiguous: the first SDK request may still execute,
  // so adding another script tag to this document can evaluate TalkJS twice.
  // A single full-document reload gives the browser a fresh request and a fresh
  // global without that risk. sessionStorage scopes the guard to this tab and
  // preserves it across the reload; if storage is unavailable, fail closed to
  // the retry UI because a reload loop would be worse than a visible failure.
  function claimTalkJsRecoveryReload() {
    try {
      if (window.sessionStorage.getItem(TALKJS_RELOAD_GUARD_KEY) === '1') {
        return false
      }
      window.sessionStorage.setItem(TALKJS_RELOAD_GUARD_KEY, '1')
      return true
    } catch (error) {
      return false
    }
  }

  function clearTalkJsRecoveryReload() {
    try {
      window.sessionStorage.removeItem(TALKJS_RELOAD_GUARD_KEY)
    } catch (error) {}
  }

  function renderTalkJsFailure(container) {
    if (!container) return
    container.textContent = ''
    container.setAttribute('aria-busy', 'false')

    const notice = document.createElement('div')
    notice.setAttribute('data-starters-messages-error', '')
    notice.setAttribute('role', 'alert')
    notice.style.display = 'flex'
    notice.style.flexDirection = 'column'
    notice.style.alignItems = 'flex-start'
    notice.style.gap = '12px'
    notice.style.padding = '24px'

    const message = document.createElement('p')
    message.textContent = 'Messages could not load. Please try again.'
    message.style.color = '#b3261e'
    message.style.fontSize = '14px'
    message.style.lineHeight = '1.4'
    message.style.margin = '0'

    const retry = document.createElement('button')
    retry.type = 'button'
    retry.textContent = 'Try again'
    retry.style.padding = '12px 16px'
    retry.style.border = '1px solid #1f211d'
    retry.style.borderRadius = '6px'
    retry.style.background = '#1f211d'
    retry.style.color = '#ffffff'
    retry.style.fontSize = '14px'
    retry.style.cursor = 'pointer'
    retry.addEventListener('click', () => window.location.reload())

    notice.appendChild(message)
    notice.appendChild(retry)
    container.appendChild(notice)
  }

  function waitForTalkJsSessionOwner(timeoutMs = TALKJS_TIMEOUT_MS) {
    if (
      window.StartersTalkJsSessionOwner &&
      typeof window.StartersTalkJsSessionOwner.openSession === 'function'
    ) {
      return Promise.resolve(window.StartersTalkJsSessionOwner)
    }
    if (window.__startersTalkJsAuthHelperPromise) {
      return window.__startersTalkJsAuthHelperPromise
    }

    let loading
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      let settled = false
      const fail = (error) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        if (window.__startersTalkJsAuthHelperPromise === loading) {
          window.__startersTalkJsAuthHelperPromise = null
        }
        reject(error)
      }
      const timer = window.setTimeout(() => {
        fail(new Error('TalkJS authentication helper did not become ready'))
      }, timeoutMs)
      script.async = true
      script.src = TALKJS_AUTH_HELPER_URL
      script.dataset.startersTalkjsAuth = 'true'
      script.onload = () => {
        if (
          window.StartersTalkJsSessionOwner &&
          typeof window.StartersTalkJsSessionOwner.openSession === 'function'
        ) {
          settled = true
          window.clearTimeout(timer)
          resolve(window.StartersTalkJsSessionOwner)
        } else {
          fail(new Error('TalkJS authentication helper is invalid'))
        }
      }
      script.onerror = () => {
        fail(new Error('TalkJS authentication helper failed to load'))
      }
      document.head.appendChild(script)
    })
    window.__startersTalkJsAuthHelperPromise = loading
    return loading
  }

  function hasMemberstackSessionHint() {
    try {
      return Boolean(
        window.localStorage &&
          window.localStorage.getItem(MEMBERSTACK_SESSION_HINT_KEY),
      )
    } catch {
      return false
    }
  }

  /**
   * Start the TalkJS SDK and auth helper downloads before the Memberstack
   * lookup, when the visitor looks signed in. The TalkJS SDK attempt stays
   * cached for the mount path, including its onerror retry and readiness-timeout
   * reload guard. The auth helper cache is cleared by waitForTalkJsSessionOwner
   * after onerror or timeout, so a failed warm-up lets the mount path start one
   * fresh helper attempt; a late first helper tag is harmless because
   * v3/talkjs-auth-session.js returns early when window.StartersTalkJsSessionOwner
   * already exists. Rejections are observed here only to keep them from
   * surfacing as unhandled.
   * @returns {boolean} whether the warm-up started
   */
  function warmTalkJsDependencies() {
    if (!hasMemberstackSessionHint()) return false
    installTalkJsLoader().ready.catch(() => {})
    waitForTalkJsSessionOwner().catch(() => {})
    return true
  }

  // Replicated from v3/route-guard.js PLAN_ROLES — that file is the canonical
  // source of the plan-to-role map; update it first and mirror changes here.
  const PLAN_ROLES = {
    'pln_free-plan-f6kn0dxz': 'brand-free',
    'pln_new-paid-plan-463h04ph': 'brand-paid',
    'pln_dorxata-test-free-plan-dvcg0k8o': 'talent',
    'pln_dorxata-test-brand-plan-777r02pa': 'brand-paid',
  }

  // Placeholder display names by plan family; members outside both families
  // read the generic default.
  const NAME_PLACEHOLDERS = { brand: 'Brand Name', talent: 'Starter Name' }

  /**
   * Resolve the member's plan family: 'brand', 'talent', or null when no
   * mapped plan is active. Mirrors v3/route-guard.js roleResolution: active
   * plan connections collapse to brand vs talent, and a cross-family
   * conflict fails closed to null.
   */
  function roleFamily(member) {
    const roles = (member.planConnections || [])
      .filter(
        (connection) =>
          connection &&
          (connection.status === 'ACTIVE' || connection.status === 'TRIALING'),
      )
      .map((connection) => PLAN_ROLES[connection.planId])
      .filter(Boolean)

    const isBrand = roles.includes('brand-free') || roles.includes('brand-paid')
    const isTalent = roles.includes('talent')
    if (isBrand && isTalent) return null
    if (isBrand) return 'brand'
    if (isTalent) return 'talent'
    return null
  }

  function talkUserFields(member) {
    const customFields = member.customFields || {}
    const auth = member.auth || {}
    const email = auth.email || member.email || ''
    // 'free-user' is this site's legacy Memberstack key for the member's
    // first name; there is no 'first-name' field in the app. The display
    // name is the first name alone — no last name, and never the email.
    const firstName = (
      customFields['free-user'] ||
      customFields['first-name'] ||
      ''
    )
      .toString()
      .trim()

    const company = (customFields['company'] || '').toString().trim()
    // The plan family is resolved once and drives both placeholders.
    const family = roleFamily(member)

    const fields = {
      id: member.id,
      name: firstName || NAME_PLACEHOLDERS[family] || 'The Starters member',
      // User-level custom data for the TalkJS theme (company shown under the
      // first name). TalkJS custom values must be strings, and the key is
      // always present so a stale previously-synced company self-clears.
      // Brands without a company read 'Company Name'; everyone else blank.
      custom: {
        company: company || (family === 'brand' ? 'Company Name' : ''),
      },
    }

    if (email) fields.email = email
    if (member.profileImage) fields.photoUrl = member.profileImage

    return fields
  }

  function installFeedFilterActions(inbox) {
    if (
      typeof inbox.onCustomConversationAction !== 'function' ||
      typeof inbox.setFeedFilter !== 'function'
    ) {
      return
    }

    Object.entries(FEED_FILTER_ACTIONS).forEach(([action, filter]) => {
      inbox.onCustomConversationAction(action, () => {
        inbox.setFeedFilter(filter)
      })
    })
  }

  /* --------------------------- clickable identity --------------------------- */
  // clickable-identity:start
  // Everything between these two markers is lifted verbatim by the staging
  // theme rig (staging-qa/talkjs-theme-rig/identity-gate.mjs), so that the code
  // it clicks in a real TalkJS iframe is this code and not a paraphrase of it.
  // Keep the block self-contained: its only outside dependency is
  // MEMBER_ID_PATTERN, which the rig lifts from this file too.

  // The theme's ActionButtons all raise this one action, from the chat header
  // (a conversation action) and from a received message's avatar (a message
  // action). Both carry `data-member`, which TalkJS delivers as
  // `event.params.member`.
  const IDENTITY_ACTION = 'starters-open-profile'
  // Slug Resolver — public by design: it answers a profile slug for a member id
  // and nothing else, and answers empty for anyone without a published 3.0
  // profile page (every brand, and starters who have no profile yet).
  const SLUG_RESOLVER_URL =
    'https://x08a-5ko8-jj1r.n7c.xano.io/api:KZf7nFnk/starter/slug_by_memberstack'
  // A resolver call that has not answered by now is never going to be useful.
  const IDENTITY_TIMEOUT_MS = 4000
  const PROFILE_PATH_PREFIX = '/hire/'

  /**
   * The Clickable Identity controller: a slug cache filled when a conversation
   * opens, and a click handler that spends it.
   *
   * WHY THE CACHE EXISTS, AND WHY IT IS NOT AN OPTIMISATION.
   * A popup only opens while the window still holds a usable transient
   * activation from the member's click. TalkJS's UI is cross-origin, so the
   * action never arrives in the click's own call stack — it comes over
   * postMessage, in a later task, on activation forwarded to this window.
   * WebKit budgets that forwarding at about a second
   * (`maximumIntervalForUserGestureForwarding`), shared with TalkJS's own
   * dispatch, and unlike Chrome's ~5s it is not extended across awaited work.
   * The resolver round-trip measures ~2.5s, so an `open()` after
   * `await fetch(...)` is refused on Safari and iOS — silently, with a null
   * return and no error to catch, which every "silent no-op" failure path here
   * would then swallow. Repo prior art: v3/scheduling-availability-writer.js
   * documents the same hazard and gives up on the new tab entirely;
   * opportunities-3.0.js reserves a tab first.
   *
   * So the slug is fetched when the conversation becomes visible, not when the
   * member clicks. Every identity button in a conversation carries the same
   * member id — header photo, header name, and each received avatar — so one
   * lookup serves all of them, and the click itself becomes a Map read
   * followed immediately by `open()`, well inside the budget. The reserved tab
   * below is only the fallback for a click that beats its own prefetch.
   *
   * Everything the controller touches is injected, so the unit tests and the
   * staging rig drive the real logic with their own fetch/open/clock.
   *
   * @param {{
   *   fetch: Function, open: Function, AbortController: Function|undefined,
   *   setTimeout: Function, clearTimeout: Function,
   *   resolverUrl?: string, timeoutMs?: number, warn?: Function
   * }} options
   */
  function createIdentityController(options) {
    const config = options || {}
    const resolverUrl = config.resolverUrl || SLUG_RESOLVER_URL
    const timeoutMs = config.timeoutMs || IDENTITY_TIMEOUT_MS
    const note = config.warn || function () {}

    // memberId -> slug, where '' means "no published profile". Page lifetime: a
    // member's slug does not change while an inbox is open. Only a definitive
    // answer is stored, so an outage does not poison the cache for the session.
    const slugs = new Map()
    // memberId -> Promise, so a click during the prefetch joins that request
    // instead of firing a second one.
    const pending = new Map()
    // memberId -> the blank tab a slow-path click is holding for it, or null
    // when the reservation was refused. Keyed by member, not by click: the
    // header photo, the header name and every received avatar all raise the
    // same action with the same id, so without this a member who clicks two of
    // them inside the prefetch window (or double-clicks one) reserves a tab per
    // click and ends up with several copies of the same profile.
    const reservations = new Map()

    function profileUrl(slug) {
      // encodeURIComponent, not raw interpolation: the slug is data from an
      // open endpoint, and a value containing a slash must not be able to
      // steer the navigation somewhere other than one profile page.
      return PROFILE_PATH_PREFIX + encodeURIComponent(slug)
    }

    /**
     * One resolver call. Never rejects: it answers {answered, slug}, where
     * `answered: false` means "ask again next time" (outage, timeout, garbage)
     * and `answered: true, slug: ''` means "this member has no profile page".
     */
    function askResolver(memberId) {
      const controller =
        typeof config.AbortController === 'function'
          ? new config.AbortController()
          : null

      return new Promise((resolve) => {
        let settled = false
        // Armed unconditionally. Tying the deadline to the AbortController's
        // existence would remove it in exactly the case the timeout is for —
        // the same shape as fetchWithTimeout in v3/onboarding-done-redirect.js:
        // abort the socket when we can, but the timeout stands either way.
        const timer = config.setTimeout(() => {
          if (settled) return
          settled = true
          if (controller) {
            try {
              controller.abort()
            } catch (error) {}
          }
          note('the slug resolver did not answer within ' + timeoutMs + 'ms')
          resolve({ answered: false, slug: '' })
        }, timeoutMs)

        const finish = (value) => {
          if (settled) return
          settled = true
          config.clearTimeout(timer)
          resolve(value)
        }

        Promise.resolve()
          .then(() =>
            config.fetch(resolverUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ member_id: memberId }),
              signal: controller ? controller.signal : undefined,
            }),
          )
          .then((response) => {
            // The resolver answers 200 for every input it understands,
            // including unknown ids; anything else is an outage.
            if (!response || response.ok === false) {
              note('the slug resolver answered ' + (response && response.status))
              finish({ answered: false, slug: '' })
              return null
            }
            return Promise.resolve(response.json()).then((data) => {
              const slug =
                data && typeof data.slug === 'string' ? data.slug.trim() : ''
              finish({ answered: true, slug })
            })
          })
          .catch((error) => {
            // Covers the abort too. A failed lookup is not an error surface.
            note('the slug resolver did not answer', error)
            finish({ answered: false, slug: '' })
          })
      })
    }

    /**
     * Resolve a member's slug, from the cache when possible. Safe to call as
     * often as you like: concurrent calls share one request.
     * @returns {Promise<string>}
     */
    function resolveSlug(memberId) {
      if (!MEMBER_ID_PATTERN.test(memberId)) return Promise.resolve('')
      if (slugs.has(memberId)) return Promise.resolve(slugs.get(memberId))
      const existing = pending.get(memberId)
      if (existing) return existing
      if (typeof config.fetch !== 'function') return Promise.resolve('')

      const request = askResolver(memberId).then((result) => {
        pending.delete(memberId)
        // Only a definitive answer is cached; a failure stays unknown so the
        // next click retries instead of inheriting the outage all session.
        if (result.answered) slugs.set(memberId, result.slug)
        return result.slug
      })
      pending.set(memberId, request)
      return request
    }

    /**
     * The other participants of a TalkJS ConversationSelectedEvent. The event
     * carries `me`, `conversation`, `other`, `others`, `participants` and
     * `conversationId` — verified against a live event in the rig, not assumed
     * from the docs — with `others` an array of user objects.
     * @returns {string[]}
     */
    function otherParticipantIds(event) {
      if (!event) return []
      const ids = []
      const add = (id) => {
        if (
          typeof id === 'string' &&
          MEMBER_ID_PATTERN.test(id) &&
          ids.indexOf(id) === -1
        ) {
          ids.push(id)
        }
      }

      if (Array.isArray(event.others)) {
        event.others.forEach((user) => add(user && user.id))
      }
      if (ids.length) return ids

      // Fallback for a payload without `others`: the conversation's own
      // participants, which arrive as a map keyed by user id.
      const myId = (event.me && event.me.id) || ''
      const participants =
        (event.conversation && event.conversation.participants) || null
      if (Array.isArray(participants)) {
        participants.forEach((user) => {
          if (user && user.id !== myId) add(user.id)
        })
      } else if (participants && typeof participants === 'object') {
        Object.keys(participants).forEach((id) => {
          if (id !== myId) add(id)
        })
      }
      return ids
    }

    /**
     * Warm the cache for a conversation that has just become visible. One
     * request per conversation, not one per identity button.
     * @returns {string[]} the ids being resolved, for the tests and the rig
     */
    function prefetchForConversation(event) {
      const ids = otherParticipantIds(event)
      ids.forEach((id) => resolveSlug(id))
      return ids
    }

    /**
     * Answer an identity click.
     *
     * Deliberately NOT an async function: on the cache-hit path nothing may be
     * awaited before `open()`, or the forwarded activation is spent by the
     * time the tab is asked for.
     */
    function handleAction(event) {
      const params = (event && event.params) || {}
      const memberId =
        typeof params.member === 'string' ? params.member.trim() : ''
      // Same rule the `?with=` deep link applies. A malformed id means a
      // hand-edited DOM or a theme change gone wrong, and must not reach the
      // network at all.
      if (!MEMBER_ID_PATTERN.test(memberId)) {
        note('identity click carried no usable member id')
        return null
      }
      if (typeof config.open !== 'function') return null

      // FAST PATH — the conversation's prefetch has already answered. This is
      // the path essentially every real click takes, and the only one WebKit
      // reliably honours. Note what actually makes it work, because the
      // tempting shorthand is wrong: this handler is NOT in the click's own
      // call stack. TalkJS's UI is cross-origin, so the action reaches us over
      // postMessage and always runs in a later task. What survives that hop is
      // the transient activation propagated to this window, and WebKit spends
      // it against a ~1s user-gesture forwarding budget shared with TalkJS's
      // own dispatch. A Map read costs microseconds of that budget; the ~2.5s
      // resolver round-trip this used to await costs all of it, which is why
      // the tab never appeared on Safari or iOS. Do not "simplify" this back
      // into an await.
      if (slugs.has(memberId)) {
        const slug = slugs.get(memberId)
        if (!slug) {
          note('no published profile for this member')
          return null
        }
        // `noopener` is the contract. Note that it also makes the return value
        // specified to be null whether or not a tab opened, so — unlike the
        // reserved tab below — there is nothing here worth checking.
        config.open(profileUrl(slug), '_blank', 'noopener')
        return null
      }

      // SLOW PATH — a click inside the first moments of a conversation, before
      // its prefetch answered. The activation cannot be spent later, so a tab
      // is reserved now and steered when the slug arrives. Reserving needs a
      // handle to steer, and `noopener` returns null by specification, so this
      // one call omits it and severs `opener` by hand instead — the same trade
      // the contract-download flow makes in opportunities-3.0.js.
      //
      // A second click on the same member while that is in flight must not
      // reserve a second tab: they would all be steered to the same profile.
      // The first click's continuation owns the reservation and will resolve
      // it; `has` rather than `get` because a refused reservation is recorded
      // as null and still means "in flight".
      if (reservations.has(memberId)) return null

      const reserved = config.open('', '_blank')
      reservations.set(memberId, reserved)
      if (!reserved) {
        note('could not reserve a tab for the profile (popup blocked?)')
      }

      return resolveSlug(memberId).then((slug) => {
        reservations.delete(memberId)

        if (!slug) {
          note('no published profile for this member')
          closeReserved(reserved)
          return
        }
        // The member closed the blank tab while waiting. Opening another one
        // now would put back exactly what they just dismissed.
        if (wasDismissed(reserved)) {
          note('the reserved tab was closed before the profile resolved')
          return
        }
        const url = profileUrl(slug)
        if (steerReserved(reserved, url)) return
        // A live handle we could not steer. Close it first — otherwise the
        // fallback below leaves a stranded blank tab next to the real one.
        closeReserved(reserved)
        // A direct open still works inside Chrome's gesture-forwarding window;
        // on WebKit it will not, which is exactly why the fast path exists.
        config.open(url, '_blank', 'noopener')
      })
    }

    // Distinguishes "the member closed it" from "we never got one". A handle
    // whose `closed` cannot even be read is treated as gone.
    function wasDismissed(handle) {
      if (!handle) return false
      try {
        return handle.closed === true
      } catch (error) {
        return true
      }
    }

    function closeReserved(handle) {
      if (!handle) return
      try {
        if (!handle.closed) handle.close()
      } catch (error) {}
    }

    function steerReserved(handle, url) {
      if (!handle) return false
      try {
        if (handle.closed) return false
        handle.opener = null
        handle.location.href = url
        return true
      } catch (error) {
        return false
      }
    }

    return {
      handleAction,
      prefetch: resolveSlug,
      prefetchForConversation,
      otherParticipantIds,
      // Exposed for the tests and the rig, never for the page.
      cache: slugs,
    }
  }
  // clickable-identity:end

  /**
   * Wire the theme's identity ActionButtons. The header buttons raise a
   * conversation action and the message avatars raise a message action; both
   * carry the same params and take the same handler.
   *
   * Called before `inbox.mount()` because that is the only ordering that cannot
   * lose the race: `onConversationSelected` fires once as the inbox loads its
   * first conversation, and a listener registered late misses it, leaving that
   * conversation's slug unprefetched — the whole feature on its Safari-hostile
   * slow path. How late is "late" is not a number to rely on: measured in the
   * rig, listeners added pre-mount, at mount and +50ms all received the event,
   * and only one added +3s later missed it. Register before the mount and the
   * question never arises.
   *
   * @returns {object} the controller, so the deep-link path can prime it too
   */
  function installIdentityActions(inbox) {
    const identity = createIdentityController({
      fetch: typeof window.fetch === 'function' ? window.fetch.bind(window) : null,
      open: typeof window.open === 'function' ? window.open.bind(window) : null,
      AbortController: window.AbortController,
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
      warn,
    })

    if (typeof inbox.onCustomMessageAction === 'function') {
      inbox.onCustomMessageAction(IDENTITY_ACTION, identity.handleAction)
    }
    if (typeof inbox.onCustomConversationAction === 'function') {
      inbox.onCustomConversationAction(IDENTITY_ACTION, identity.handleAction)
    }
    if (typeof inbox.onConversationSelected === 'function') {
      inbox.onConversationSelected((event) => {
        identity.prefetchForConversation(event)
      })
    }

    return identity
  }

  /**
   * The member named by `?with=`, or null when absent or malformed.
   * @returns {string|null}
   */
  function deepLinkMemberId() {
    const raw = new URLSearchParams(window.location.search).get(DEEP_LINK_PARAM)
    const id = typeof raw === 'string' ? raw.trim() : ''
    return MEMBER_ID_PATTERN.test(id) ? id : null
  }

  /**
   * Existing TalkJS conversation selected by a dashboard card. Conversation
   * ids are application-owned strings, so retain the value verbatim apart from
   * trimming and a defensive size/control-character check.
   * @returns {string|null}
   */
  function deepLinkConversationId() {
    const raw = new URLSearchParams(window.location.search).get(
      CONVERSATION_PARAM,
    )
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (
      !id ||
      id.length > MAX_CONVERSATION_ID_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(id)
    ) {
      return null
    }
    return id
  }

  /**
   * Read and clear the display fields left by v3/hire-message.js. The entry is
   * rejected unless it names the same member as the URL, so a stale handoff from
   * a different profile can never mislabel this conversation. Always cleared once
   * read, so a later visit without a handoff falls back to an id-only reference
   * rather than reusing someone else's fields.
   * @param {string} memberId
   * @returns {{name: string, photo: string, slug: string}|null}
   */
  function consumeHandoff(memberId) {
    let raw = null
    try {
      raw = window.sessionStorage.getItem(HANDOFF_KEY)
    } catch (error) {
      return null
    }
    if (!raw) return null

    try {
      window.sessionStorage.removeItem(HANDOFF_KEY)
    } catch (error) {}

    let data = null
    try {
      data = JSON.parse(raw)
    } catch (error) {
      return null
    }
    if (!data || data.id !== memberId) return null

    const photo = typeof data.photo === 'string' ? data.photo : ''
    return {
      name: typeof data.name === 'string' ? data.name.trim() : '',
      // Rendered as an <img> source by TalkJS; only plain https is accepted.
      photo: photo.indexOf('https://') === 0 ? photo : '',
      slug: typeof data.slug === 'string' ? data.slug : '',
    }
  }

  /**
   * What the URL asks for: an existing conversation, a member, or null.
   * `?conversation=` wins over `?with=`. A self-link would produce a degenerate
   * conversation with one participant, so it counts as no link.
   * @returns {{conversationId: string}|{counterpartId: string}|null}
   */
  function deepLinkIntent(myId) {
    const conversationId = deepLinkConversationId()
    if (conversationId) return { conversationId }
    const counterpartId = deepLinkMemberId()
    return counterpartId && counterpartId !== myId ? { counterpartId } : null
  }

  /**
   * Ask Xano to authorize an existing thread or provision a two-person thread,
   * and return only the id it answers with. Conversation and participant
   * mutation is server-owned because TalkJS browser conversation
   * synchronization is off.
   */
  async function authorizeDeepLink(intent, identity) {
    // Prime the Clickable Identity cache from the id we already hold, rather
    // than waiting for the selection event this call is about to cause. Cheap
    // (the controller de-duplicates) and it removes one race from the path a
    // member arriving from a /hire page is most likely to click.
    if (intent.counterpartId) {
      if (identity) identity.prefetch(intent.counterpartId)
      consumeHandoff(intent.counterpartId)
    }
    const receipt = await window.StartersTalkJsSessionOwner.authorizeConversation(
      Object.assign({ clientOwner: 'messages-v3' }, intent),
    )
    if (intent.conversationId && identity) identity.prefetch(receipt.counterpartId)
    return receipt.conversationId
  }

  // The promise's own outcome, or undefined once `ms` have passed.
  function withinTime(promise, ms) {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => resolve(undefined), ms)
      promise.then(
        (value) => {
          window.clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          window.clearTimeout(timer)
          reject(error)
        },
      )
    })
  }

  /**
   * Opens the linked conversation. Authorization starts at once; call
   * beforeMount() and then, once the inbox is mounted, afterMount().
   *
   * Why before the mount: TalkJS resolves `inbox.mount()` on the first line its
   * frame runs, before the frame is connected to the page. A `select()` in that
   * gap makes TalkJS throw the half-loaded frame away and load a new one. That
   * costs time, takes the call request panel down with the old frame, and is the
   * likely reason the inbox sometimes never reported which conversation was open,
   * which leaves Schedule a call hidden. A `select()` before the mount only sets
   * which conversation the one frame load opens.
   *
   * When Xano needs longer than DEEP_LINK_HEAD_START_MS, the inbox mounts as
   * usual and switches after it has reported its first conversation: by then the
   * frame is connected and switches in place.
   *
   * If TalkJS reports no open conversation at all, it is asked once more. Any
   * report cancels that, so a conversation the member opened is never replaced.
   */
  function createDeepLinkOpener(inbox, intent, identity, isCurrent) {
    const reports = typeof inbox.onConversationSelected === 'function'
    const authorized = authorizeDeepLink(intent, identity)
    // Both steps below await it; this only stops an early refusal from being
    // reported as unhandled in between.
    authorized.catch(() => {})

    let selectedId = ''
    let shownId = ''
    let markReady = () => {}
    let markReported = () => {}
    const ready = new Promise((resolve) => {
      markReady = resolve
    })
    let reported = Promise.resolve(true)

    // Registered before the mount: a late listener misses the first report.
    if (reports) {
      inbox.onConversationSelected((event) => {
        markReady(true)
        const conversation = event && event.conversation
        if (!conversation) return
        shownId = conversation.id
        markReported(true)
      })
    }

    async function select(id) {
      if (reports) {
        reported = new Promise((resolve) => {
          markReported = resolve
        })
      }
      await inbox.select(id)
      selectedId = id
    }

    return {
      async beforeMount() {
        const id = await withinTime(authorized, DEEP_LINK_HEAD_START_MS)
        if (id && isCurrent()) await select(id)
      },
      async afterMount() {
        if (!selectedId) {
          const id = await authorized
          if (reports) await withinTime(ready, DEEP_LINK_INBOX_READY_MS)
          if (!isCurrent()) return
          await select(id)
        }
        if (!reports || shownId === selectedId) return
        if (await withinTime(reported, DEEP_LINK_REPORT_MS)) return
        if (!isCurrent()) return
        warn('TalkJS reported no open conversation; asking for the linked one once more')
        await inbox.select(selectedId)
      },
    }
  }

  /* --------------------------- call request row ---------------------------- */

  // Exact hosts, compared after lower-casing. STARTERS_DEBUG plays no part. On
  // each of them JP's switch still decides (askCallRequestStatus).
  const CALL_REQUEST_HOSTS = [
    'thestarters.com', 'www.thestarters.com', 'the-starters-3-0.webflow.io', 'localhost', '127.0.0.1',
  ]
  const CALL_REQUEST_LOCAL_HOSTS = ['localhost', '127.0.0.1']
  const CALL_REQUEST_STATUS_URL =
    'https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd/talkjs/call-request/status/v3'
  const CALL_REQUEST_STATUS_TIMEOUT_MS = 8000
  const CALL_REQUEST_LOAD_TIMEOUT_MS = 15000
  const JSDELIVR_MESSAGES_PATH = /^\/gh\/the-starters\/starters-webflow@[A-Za-z0-9._-]+\/v3\/messages\.js$/

  /**
   * The folder this file was served from, when the call request files may
   * load from it: jsDelivr's starters-webflow v3/ folder at the same ref (@main
   * on staging, @latest on the live site), or this page's own server on
   * localhost. '' means ask nothing and load nothing.
   * @returns {string}
   */
  function callRequestScriptBase(scriptSrc, pageHostname) {
    const host = String(pageHostname || '').toLowerCase()
    if (CALL_REQUEST_HOSTS.indexOf(host) === -1) return ''
    let url
    try {
      url = new URL(String(scriptSrc || ''))
    } catch {
      return ''
    }
    const fromJsDelivr =
      url.protocol === 'https:' &&
      url.hostname === 'cdn.jsdelivr.net' &&
      JSDELIVR_MESSAGES_PATH.test(url.pathname)
    const fromLocalhost =
      CALL_REQUEST_LOCAL_HOSTS.indexOf(host) !== -1 &&
      url.hostname === host &&
      /\/messages\.js$/.test(url.pathname)
    if (!fromJsDelivr && !fromLocalhost) return ''
    return url.origin + url.pathname.replace(/messages\.js$/, '')
  }

  // A query the call request files may carry: a leading `?` and then only
  // letters, digits and `.`, `_`, `~`, `-`, `=`, `&`, at most 128 characters.
  const CALL_REQUEST_QUERY = /^\?[A-Za-z0-9._~=&-]{1,127}$/

  /**
   * The query string of this file's own URL (for example `?v=1.59.732&s=...`),
   * to put on the call request files so a cache-busting value on the page tag
   * refreshes them too: browsers keep jsDelivr files for 7 days, and jsDelivr
   * ignores the query for its own cache. Only called once callRequestScriptBase
   * has allowed the load. '' (load without a query) when it is missing or
   * outside CALL_REQUEST_QUERY.
   * @returns {string}
   */
  function callRequestQuery(scriptSrc) {
    let search = ''
    try {
      search = new URL(String(scriptSrc || '')).search
    } catch {
      return ''
    }
    return CALL_REQUEST_QUERY.test(search) ? search : ''
  }

  function loadCallRequestScript(base, file, query, ready) {
    if (ready()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const script = document.createElement('script')
      let settled = false
      let timer = null
      const finish = (error) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
      timer = window.setTimeout(() => {
        finish(new Error(file + ' did not load in time'))
      }, CALL_REQUEST_LOAD_TIMEOUT_MS)
      script.async = true
      script.src = base + file + query
      script.dataset.startersCallRequest = 'true'
      script.onload = () => {
        finish(ready() ? null : new Error(file + ' is invalid'))
      }
      script.onerror = () => {
        finish(new Error(file + ' failed to load'))
      }
      document.head.appendChild(script)
    })
  }

  /**
   * JP's switch for this member, asked once per mount as the signed-in member
   * (one retry with a fresh bearer on 401). `enabled` must be true, or call
   * requests stay off; `can_send` and `save_timezone` allow something only
   * when they are true. The answer's `has_requests` is not used.
   * @returns {Promise<{canSend: boolean, saveTimezone: boolean}|null>} null: off
   */
  async function askCallRequestStatus() {
    if (typeof window.getXanoAuthToken !== 'function' || typeof window.fetch !== 'function') return null
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // The page's helper is either the inline one (forceRefresh = false) or
      // scheduling-auth's (options): no argument reuses the saved token for
      // both, and { forceRefresh: true } refreshes for both.
      const token = await window.getXanoAuthToken(attempt === 0 ? undefined : { forceRefresh: true })
      if (typeof token !== 'string' || !token) return null
      const response = await window.fetch(CALL_REQUEST_STATUS_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
        },
        body: '{}',
      })
      if (response.status === 401 && attempt === 0) continue
      if (!response.ok) return null
      const answer = await response.json()
      if (!answer || answer.enabled !== true) return null
      return { canSend: answer.can_send === true, saveTimezone: answer.save_timezone === true }
    }
    return null
  }

  /**
   * Ask JP's switch, before TalkJS is ready, and when it is on start
   * downloading the call request files: the adapter and the card buttons
   * (US-006) for a Brand or a Starter, and the row (US-004) for a Starter
   * only. Returns { role, row, cardActions }, or null when nothing is asked.
   * Each promise answers the switch once its files are there, or null when
   * call requests are off. The host is checked first, so on every other host
   * nothing else runs, and it never throws: the inbox mount must not depend
   * on it.
   * @returns {{role: 'brand'|'starter', row: Promise|null, cardActions: Promise}|null}
   */
  function prepareCallRequest(member) {
    let base = ''
    let query = ''
    let family = null
    try {
      base = callRequestScriptBase(
        MESSAGES_SCRIPT_SRC,
        window.location && window.location.hostname,
      )
      if (!base) return null
      family = roleFamily(member)
      if (family !== 'talent' && family !== 'brand') return null
      query = callRequestQuery(MESSAGES_SCRIPT_SRC)
    } catch {
      return null
    }
    const status = withinTime(askCallRequestStatus(), CALL_REQUEST_STATUS_TIMEOUT_MS).then(
      (answer) => answer || null,
      (error) => {
        warn('The call request switch could not be read', error)
        return null
      },
    )
    // One file, requested only once the switch says on.
    const load = (file, ready) => status.then((answer) =>
      answer ? loadCallRequestScript(base, file, query, ready) : undefined,
    )
    const adapter = load('call-request-adapter.js', () =>
      Boolean(
        window.StartersCallRequestAdapter &&
          typeof window.StartersCallRequestAdapter.create === 'function',
      ),
    )
    const row = family === 'talent'
      ? Promise.all([
        status,
        adapter,
        load('messages-call-request.js', () =>
          Boolean(
            window.StartersMessagesCallRequest &&
              typeof window.StartersMessagesCallRequest.install === 'function',
          ),
        ),
      ]).then(([answer]) => answer)
      : null
    const cardActions = Promise.all([
      status,
      adapter,
      load('call-request-card-actions.js', () =>
        Boolean(
          window.StartersCallRequestCardActions &&
            typeof window.StartersCallRequestCardActions.install === 'function',
        ),
      ),
    ]).then(([answer]) => answer)
    adapter.catch(() => {})
    if (row) row.catch(() => {})
    cardActions.catch(() => {})
    return { role: family === 'talent' ? 'starter' : 'brand', row, cardActions }
  }

  /**
   * For the row, record the latest conversation selection from before the
   * mount (it may load after TalkJS selected one). Returns the function that
   * installs the row (Starter) and the card buttons (Brand and Starter) once
   * the inbox is mounted, if JP's switch is on. Never throws and never
   * rejects: a failure only warns on staging.
   */
  function watchCallRequest(prepared, inbox) {
    if (!prepared) return function () {}
    let latest = null
    if (prepared.row) {
      try {
        if (typeof inbox.onConversationSelected === 'function') {
          inbox.onConversationSelected((event) => {
            latest = event
          })
        }
      } catch (error) {}
    }
    return function startCallRequest(context) {
      if (prepared.row) {
        prepared.row
          .then((status) => {
            if (!status || !context.isCurrent()) return
            window.StartersMessagesCallRequest.install(
              Object.assign({ inbox, selection: () => latest, canSend: status.canSend }, context),
            )
          })
          .catch((error) => {
            warn('The call request row did not start', error)
          })
      }
      // The Book this call and Decline buttons on the card. The adapter is
      // created with this member's role, so a Starter's click on a card a
      // Brand forged is refused.
      prepared.cardActions
        .then((status) => {
          if (!status || !context.isCurrent()) return
          window.StartersCallRequestCardActions.install({
            inbox,
            role: prepared.role,
            container: context.container,
            calls: context.calls || null,
            saveTimezone: status.saveTimezone,
            isCurrent: context.isCurrent,
          })
        })
        .catch((error) => {
          warn('The call request card buttons did not start', error)
        })
    }
  }

  function warnDeepLink(error) {
    console.warn(
      '[messages-3.0] Unable to open the requested conversation',
      error,
    )
  }

  async function mountMessages() {
    const openingGeneration = ++messagesGeneration
    const container = document.getElementById('talkjs-container')
    try {
      if (!container) throw new Error('Missing #talkjs-container')

      const memberstack = await waitForMemberstackDom()
      if (!memberstack) throw new Error('Memberstack did not become ready')

      const response = await memberstack.getCurrentMember()
      const member = response && response.data
      if (!member || !member.id) {
        window.location.replace(loginPathWithNext())
        return
      }

      const callRequestLoad = prepareCallRequest(member)
      const Talk = await waitForTalkJs()
      const me = new Talk.User(talkUserFields(member))
      const sessionOwner = await waitForTalkJsSessionOwner()
      const session = await sessionOwner.openSession({
        Talk,
        memberstack,
        member,
        me,
        clientOwner: 'messages-v3',
        onInvalidate: () => {
          if (messagesGeneration === openingGeneration) messagesGeneration += 1
        },
        onReconnect: mountWithFailureHandling,
      })
      if (messagesGeneration !== openingGeneration) return
      const inbox = session.createInbox({
        theme: { name: TALKJS_THEME },
      })

      installFeedFilterActions(inbox)
      const identity = installIdentityActions(inbox)
      const calls = window.StartersMessagesCalls && window.StartersMessagesCalls.install({
        inbox, member, container, identity,
      })
      const startCallRequest = watchCallRequest(callRequestLoad, inbox)

      // A deep-link failure degrades to "your normal inbox" instead of taking
      // the page down with it: it is logged, and the mount goes on.
      const intent = deepLinkIntent(member.id)
      let deepLink = intent && createDeepLinkOpener(
        inbox, intent, identity, () => messagesGeneration === openingGeneration,
      )
      if (deepLink) {
        try {
          await deepLink.beforeMount()
        } catch (error) {
          deepLink = null
          warnDeepLink(error)
        }
        if (messagesGeneration !== openingGeneration) return
      }

      await inbox.mount(container)
      if (messagesGeneration !== openingGeneration) return
      clearTalkJsRecoveryReload()
      startCallRequest({
        session,
        member,
        container,
        calls: calls || null,
        isCurrent: () => messagesGeneration === openingGeneration,
      })

      // Contact sharing reminder (v3/contact-reminder.js, loaded from Webflow Head code). Optional: no-op when absent.
      if (typeof window.attachContactReminder === 'function') {
        window.attachContactReminder(inbox, roleFamily(member) === 'talent' ? 'starter' : 'brand')
      }

      // Deliberately not awaited: the inbox is already usable.
      if (deepLink) deepLink.afterMount().catch(warnDeepLink)
    } catch (error) {
      if (messagesGeneration !== openingGeneration) return
      throw error
    }
  }

  function mountWithFailureHandling() {
    return mountMessages().catch((error) => {
      console.error('[messages-3.0] Unable to mount TalkJS inbox', error)
      if (
        error &&
        error.code === TALKJS_READY_TIMEOUT_CODE &&
        claimTalkJsRecoveryReload()
      ) {
        window.location.reload()
        return
      }
      renderTalkJsFailure(document.getElementById('talkjs-container'))
    })
  }

  function start() {
    mountWithFailureHandling()
  }

  warmTalkJsDependencies()

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true })
  } else {
    start()
  }
})()
