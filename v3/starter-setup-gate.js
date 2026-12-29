/**
 * Starter setup gate (JP 2026-11-12 decision 1a; 2026-11-16 link-out per step).
 *
 * On /starter-dashboard, a Starter who is missing their availability/calendar
 * or Stripe sees the setup dialog every visit until both are done. The dialog
 * shows one screen per missing item, in order (availability, then Stripe):
 *   availability: the main button links to Edit Profile v2 > Calls
 *   stripe:       the main button starts Stripe from the dashboard Stripe
 *                 card's own start control and closes the dialog (Kaeser
 *                 2026-11-18); with no visible start control it closes and
 *                 scrolls to the card (Jai 2026-11-14: Stripe stays on the
 *                 dashboard)
 * There is no "Skip for now" (Kaeser 2026-12-01): authored Skip controls are
 * hidden and do nothing. The dialog shows the first missing item; the next one
 * shows on the next visit once the first is done.
 * Any authored [data-modal-close] closes it for this visit only.
 *
 * Pop-ups take turns (Kaeser 2026-12-24): when a site pop-up such as Refer &
 * Earn is already open, the dialog waits and opens once that one has closed.
 * global-embeds/modal/modal-campaigns.js waits for this dialog the same way.
 *
 * /starter-dashboard#stripe (the Edit Profile v2 paid-call Stripe link, JP
 * 2026-11-17): the dialog stays closed; the page scrolls to the Stripe card
 * once it has loaded, and the hash is removed so a reload works as usual.
 *
 * Staff-only unless released: without the release marker it runs only after
 * the staff preview guard in FLAG mode says "allowed"
 * (window.StartersStaffPreview resolves true), and the CTA links to
 * /starter-edit-profile-test#calls. The flag guard never hides or redirects,
 * so real Starters see nothing; without the flag guard this module does
 * nothing. A page carrying
 * <meta name="starters-calls-release" content="live"> opens it to every
 * Starter (no staff check) and points the CTA to /starter-edit-profile#calls.
 *
 * Status: GET api:tCpV3oqd/starter/paid-call-settings/get/v3 -> readiness
 *   availability_configured + calendar_connected (any calendar) -> "availability"
 *   stripe_connect_linked                                         -> "stripe"
 * Google Calendar is optional and never opens the gate.
 * The same status hides the dashboard "Connect your calendar" action item once
 * hours and a calendar are set (Kaeser 2026-12-29).
 *
 * Markup (Webflow, dashboard): the shared modal dialog
 *   <dialog class="modal_dialog" data-modal-target="starter-setup-required" data-setup-gate>
 *     [data-setup-step="availability"]      screen shown when hours/calendar are missing
 *       a[data-setup-action="go-calendar"]  href is set to Edit Profile v2 > Calls
 *     [data-setup-step="stripe"]            screen shown when Stripe is not started
 *       [data-setup-action="go-stripe"]     clicks the card's visible [data-stripe-connect-action="start"] and closes;
 *                                           else closes and scrolls to [data-stripe-connect-element="root"]
 *     [data-setup-action="skip"]            hidden and inert (Kaeser 2026-12-01: no Skip on the forced modal)
 *     [data-modal-close]                    close for this visit
 *   Other [data-setup-step] screens (calendar, done) stay hidden.
 *   Legacy list markup still works: [data-setup-missing="..."] items and
 *   a[data-setup-action="go"] (href = Edit Profile v2 > Calls).
 * Events (PostHog, 2026-12-16): v3_setup_popup_opened, v3_setup_popup_clicked
 * and v3_setup_popup_closed, each with the step name. The properties hold no
 * name, email or member ID, but the events are not anonymous: PostHog links them
 * to the signed-in member ID (utils/posthog-identity.js). A missing or failing
 * PostHog never affects the dialog.
 * Wiring: v3/SETUP-GATE-WIRING.md.
 */
;(function (global) {
  'use strict'

  const XANO = 'https://x08a-5ko8-jj1r.n7c.xano.io'
  const TRADE_TOKEN_URL = XANO + '/api:g1vmSLWh/auth/trade-token/v3'
  const READINESS_URL = XANO + '/api:tCpV3oqd/starter/paid-call-settings/get/v3'
  const ROUTE = '/starter-dashboard'
  const MODAL_ID = 'starter-setup-required'
  const DIALOG = 'dialog[data-setup-gate][data-modal-target="' + MODAL_ID + '"]'
  const EDIT_PROFILE_CALLS = '/starter-edit-profile-test#calls'
  // Go-live (JP 2026-12-07): a dashboard with the release marker shows the gate
  // to every Starter who is missing an item, and links to the live Edit Profile.
  const RELEASE_MARKER = 'meta[name="starters-calls-release"][content="live"]'
  const EDIT_PROFILE_CALLS_LIVE = '/starter-edit-profile#calls'
  const STRIPE_CARD = '[data-stripe-connect-element="root"]'
  const STRIPE_START = '[data-stripe-connect-action="start"]'
  const STRIPE_LOADING = '[data-stripe-connect-element="loading"]'
  const STRIPE_HASH = '#stripe'
  // The dashboard "Connect your calendar" action item (Kaeser 2026-12-29). The
  // authored item has no marker: its button links to Edit Profile > Calls. A
  // [calendar-connection-action] marker on the button also works. The setup
  // dialog's own Calls link is not inside an action item, so it never matches.
  const CALENDAR_ACTION = '[calendar-connection-action], [href="' + EDIT_PROFILE_CALLS_LIVE + '"], [href="' + EDIT_PROFILE_CALLS + '"]'
  const ACTION_ITEM = '[data-action-element="item"], .dash-hero_action-item'
  // Set by global-embeds/modal/modal-loader.js on every pop-up it adds to a page.
  const SITE_POPUP = '[data-popup-loaded]'
  // The shared modal fades out for 300 ms, holds the page scroll until then and
  // fires window "modal-close"; the timer only covers a missing event.
  const CLOSE_FALLBACK_MS = 1000
  const REQUEST_TIMEOUT_MS = 15000
  const MODAL_WAIT_MS = 10000

  function bootAllowed(win) {
    const location = win.location
    if (location.pathname.replace(/\/$/, '') !== ROUTE) return false
    return (
      location.origin === 'https://the-starters-3-0.webflow.io' ||
      location.origin === 'https://www.thestarters.com' ||
      location.origin === 'https://thestarters.com'
    )
  }

  // readiness -> list of missing items, in display order.
  function missingFrom(value) {
    const readiness = (value && value.readiness) || null
    if (!readiness) return null
    const missing = []
    if (readiness.availability_configured !== true || readiness.calendar_connected !== true) missing.push('availability')
    if (readiness.stripe_connect_linked !== true) missing.push('stripe')
    return missing
  }

  function createGate(win) {
    function withTimeout(promise) {
      return new Promise(function (resolve, reject) {
        const timer = win.setTimeout(function () { reject(new Error('timeout')) }, REQUEST_TIMEOUT_MS)
        promise.then(
          function (value) { win.clearTimeout(timer); resolve(value) },
          function (error) { win.clearTimeout(timer); reject(error) },
        )
      })
    }

    async function readReadiness() {
      const memberstack = win.$memberstackDom
      if (!memberstack || typeof memberstack.getMemberCookie !== 'function') return null
      const memberToken = await memberstack.getMemberCookie()
      if (!memberToken) return null
      const trade = await withTimeout(win.fetch(TRADE_TOKEN_URL + '?token=' + encodeURIComponent(memberToken)))
      const tradeData = await trade.json().catch(function () { return null })
      const token = typeof tradeData === 'string' ? tradeData : tradeData && (tradeData.authToken || tradeData.token)
      if (!trade.ok || !token) return null
      const response = await withTimeout(win.fetch(READINESS_URL, {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
      }))
      if (!response.ok) return null
      return response.json().catch(function () { return null })
    }

    // The Calendar action item follows the same readiness as the dialog's
    // availability screen: it shows only while hours or a calendar are missing.
    // Before 2026-12-29 no script matched the item (its link moved from
    // #calendar to Edit Profile > Calls), so it stayed after the setup was done.
    // v3/dashboard-action-items.js counts the items again when one hides.
    function renderCalendarItem(missing) {
      const done = !missing.includes('availability')
      for (const action of win.document.querySelectorAll(CALENDAR_ACTION)) {
        const item = typeof action.closest === 'function' ? action.closest(ACTION_ITEM) : null
        if (!item) continue
        item.hidden = done
        if (item.style) item.style.display = done ? 'none' : ''
      }
    }

    // Readiness -> missing items (null when the read fails). A failed read
    // changes nothing: the action item stays as authored.
    async function readMissing() {
      let value = null
      try {
        value = await readReadiness()
      } catch (error) {
        warn('readiness read failed', error && error.message)
      }
      const missing = missingFrom(value)
      if (missing) {
        try { renderCalendarItem(missing) } catch (error) { warn('calendar action item not updated', error && error.message) }
      }
      return missing
    }

    function waitForModal() {
      const ready = function () {
        const system = win.lumos && win.lumos.modal
        return system && system.list && system.list[MODAL_ID] ? system : null
      }
      if (ready()) return Promise.resolve(ready())
      return new Promise(function (resolve) {
        let attempts = 0
        const timer = win.setInterval(function () {
          const system = ready()
          attempts++
          if (system || attempts >= MODAL_WAIT_MS / 100) {
            win.clearInterval(timer)
            resolve(system)
          }
        }, 100)
      })
    }

    function sitePopupOpen() {
      return Array.prototype.some.call(win.document.querySelectorAll(SITE_POPUP), function (popup) { return popup.open === true })
    }

    // The next "modal-close". No timer here: the Starter decides when to close a pop-up.
    function modalClosed() {
      return new Promise(function (resolve) { win.addEventListener('modal-close', resolve, { once: true }) })
    }

    function showStep(dialog, step) {
      for (const screen of dialog.querySelectorAll('[data-setup-step]')) {
        screen.hidden = screen.getAttribute('data-setup-step') !== step
      }
    }

    function fill(dialog, missing) {
      for (const item of dialog.querySelectorAll('[data-setup-missing]')) {
        item.hidden = !missing.includes(item.getAttribute('data-setup-missing'))
      }
      for (const go of dialog.querySelectorAll('[data-setup-action="go"], [data-setup-action="go-calendar"]')) {
        if (go.tagName === 'A') go.setAttribute('href', released() ? EDIT_PROFILE_CALLS_LIVE : EDIT_PROFILE_CALLS)
      }
      // Kaeser 2026-12-01: no "Skip for now" on the forced setup modal. The
      // authored Skip controls are hidden; the close control stays.
      // 2026-12-02: on the dashboard the attribute sits on the invisible click
      // layer of the shared Webflow button component; the visible label is a
      // sibling inside the component wrapper ([data-button-style]). Hide that
      // whole wrapper when it holds this one control, else the control itself.
      for (const skip of dialog.querySelectorAll('[data-setup-action="skip"]')) {
        const wrapper = typeof skip.closest === 'function' ? skip.closest('[data-button-style]') : null
        const target = wrapper && dialog.contains(wrapper) && wrapper.querySelectorAll('[data-setup-action]').length === 1 ? wrapper : skip
        for (const node of target === skip ? [skip] : [target, skip]) {
          node.hidden = true
          if (node.style) node.style.display = 'none'
        }
      }
      showStep(dialog, missing[0])
    }

    function visible(element) {
      if (!element || element.hidden) return false
      return typeof element.getClientRects !== 'function' || element.getClientRects().length > 0
    }

    // Native buttons and links, and anything with tabindex >= 0, can take keyboard focus.
    function focusable(element) {
      return Boolean(element) && typeof element.focus === 'function' && typeof element.tabIndex === 'number' && element.tabIndex >= 0
    }

    // Scroll to the dashboard Stripe card and focus its visible start control. The dashboard
    // start control is an authored div (live 2026-11-16) that cannot take focus; then focus the
    // card itself, made focusable by script only (tabindex -1 adds no Tab stop).
    function scrollToStripe() {
      const card = Array.prototype.find.call(win.document.querySelectorAll(STRIPE_CARD), visible)
      if (!card) return false
      if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ behavior: 'smooth', block: 'center' })
      const start = Array.prototype.find.call(card.querySelectorAll(STRIPE_START), visible)
      if (focusable(start)) {
        start.focus({ preventScroll: true })
      } else if (typeof card.focus === 'function') {
        if (card.getAttribute('tabindex') === null) card.setAttribute('tabindex', '-1')
        card.focus({ preventScroll: true })
      }
      return true
    }

    // For events sent as this page is left or hidden: do not wait for a batch.
    const SEND_NOW = { send_instantly: true, transport: 'sendBeacon' }

    // Analytics must never affect the dialog.
    function track(name, properties, options) {
      try {
        const posthog = win.posthog
        if (posthog && typeof posthog.capture === 'function') {
          // "platform" as in StartersTrack.track, which takes no capture options.
          posthog.capture('v3_setup_popup_' + name, Object.assign({ platform: 'v3' }, properties), options)
        }
      } catch (_e) {}
    }

    // What the dashboard Stripe card shows: 'start' | 'loading' | 'no_start' | 'no_card'.
    function stripeCardState() {
      const card = Array.prototype.find.call(win.document.querySelectorAll(STRIPE_CARD), visible)
      if (!card) return 'no_card'
      if (Array.prototype.some.call(card.querySelectorAll(STRIPE_START), visible)) return 'start'
      return Array.prototype.some.call(card.querySelectorAll(STRIPE_LOADING), visible) ? 'loading' : 'no_start'
    }

    // The first opening per page load: one "opened", then at most one "closed".
    let visit = null
    function trackOpened(dialog, missing) {
      visit = { step: missing[0] }
      track('opened', { step: visit.step })
      // The close control, Escape and the backdrop.
      visit.onClose = function (event) {
        if (event && event.detail && event.detail.modal === dialog) trackClosed('dismissed')
      }
      win.addEventListener('modal-close', visit.onClose)
    }

    function trackClosed(reason) {
      if (!visit) return
      const ended = visit
      visit = null
      win.removeEventListener('modal-close', ended.onClose)
      track('closed', { step: ended.step, close_reason: reason }, reason === 'button' ? SEND_NOW : undefined)
    }

    function trackClicked(action, properties) {
      if (!visit) return
      track('clicked', Object.assign({ step: visit.step, action }, properties), SEND_NOW)
    }

    function close(system) {
      const entry = system.list && system.list[MODAL_ID]
      if (entry && typeof entry.close === 'function') entry.close()
    }

    function closeThenScroll(dialog, system) {
      let done = false
      let timer = null
      function onClose(event) {
        if (event && event.detail && event.detail.modal === dialog) finish()
      }
      function finish() {
        if (done) return
        done = true
        win.removeEventListener('modal-close', onClose)
        if (timer !== null) win.clearTimeout(timer)
        scrollToStripe()
      }
      win.addEventListener('modal-close', onClose)
      close(system)
      if (!done) timer = win.setTimeout(finish, CLOSE_FALLBACK_MS)
    }

    function bind(dialog, system) {
      if (dialog.__setupGateBound) return
      dialog.__setupGateBound = true
      dialog.addEventListener('click', function (event) {
        const target = event.target
        const action = target && typeof target.closest === 'function' ? target.closest('[data-setup-action]') : null
        if (!action) return
        const name = action.getAttribute('data-setup-action')
        if (name === 'go-stripe') {
          event.preventDefault()
          // Kaeser 2026-11-18: closing and scrolling to the card looked like
          // nothing happened. Start Stripe from the card's own start control
          // in this same click, so the browser still allows the Stripe tab.
          // Fall back to the scroll when the card has no visible start control
          // (still loading, in review, or an error).
          const card = Array.prototype.find.call(win.document.querySelectorAll(STRIPE_CARD), visible)
          const start = card ? Array.prototype.find.call(card.querySelectorAll(STRIPE_START), visible) : null
          const canStart = Boolean(start) && typeof start.click === 'function'
          trackClicked(name, { scroll_only: !canStart, stripe_card_state: stripeCardState() })
          if (canStart) start.click()
          // Not from "modal-close": the Stripe tab hides this page and pauses the
          // fade-out, so that event waits until the Starter comes back.
          trackClosed('button')
          if (canStart) {
            close(system)
          } else {
            closeThenScroll(dialog, system)
          }
        } else if (name === 'go' || name === 'go-calendar') {
          trackClicked(name)
        } else if (name === 'skip') {
          // Kaeser 2026-12-01: Skip is removed; a stale visible control does nothing.
          event.preventDefault()
        }
      })
    }

    function dropHash() {
      const location = win.location
      const history = win.history
      if (!history || typeof history.replaceState !== 'function') return
      try { history.replaceState(history.state, '', location.pathname + (location.search || '')) } catch (_e) {}
    }

    // Wait until a visible Stripe card has finished loading its state, then scroll.
    // After MODAL_WAIT_MS it scrolls to whatever card is there.
    function scrollToStripeWhenReady() {
      const loaded = function () {
        const card = Array.prototype.find.call(win.document.querySelectorAll(STRIPE_CARD), visible)
        return Boolean(card) && !Array.prototype.some.call(card.querySelectorAll(STRIPE_LOADING), visible)
      }
      return new Promise(function (resolve) {
        if (loaded()) return resolve(scrollToStripe())
        let attempts = 0
        const timer = win.setInterval(function () {
          attempts++
          if (loaded() || attempts >= MODAL_WAIT_MS / 100) {
            win.clearInterval(timer)
            resolve(scrollToStripe())
          }
        }, 100)
      })
    }

    function released() {
      return Boolean(win.document && win.document.querySelector(RELEASE_MARKER))
    }

    // Returns 'opened' | 'complete' | 'stripe-link' | 'skipped:<reason>'.
    async function run() {
      if (!released()) {
        const staff = win.StartersStaffPreview
        if (!staff || typeof staff.then !== 'function') return 'skipped:no-staff-flag'
        if ((await staff) !== true) return 'skipped:not-staff'
      }
      if (win.location.hash === STRIPE_HASH) {
        dropHash()
        await scrollToStripeWhenReady()
        // No dialog on this visit, but the Calendar action item still needs the status.
        await readMissing()
        return 'stripe-link'
      }
      const dialog = win.document.querySelector(DIALOG)
      if (!dialog) return 'skipped:no-dialog'
      const missing = await readMissing()
      if (!missing) return 'skipped:no-readiness'
      if (!missing.length) return 'complete'
      const system = await waitForModal()
      if (!system) return 'skipped:no-modal-system'
      while (sitePopupOpen()) {
        await modalClosed()
        if (!bootAllowed(win)) return 'skipped:page-changed'
      }
      fill(dialog, missing)
      bind(dialog, system)
      system.open(MODAL_ID)
      trackOpened(dialog, missing)
      return 'opened'
    }

    function warn() {
      if (win.console) win.console.warn.apply(win.console, ['[starter-setup-gate]'].concat(Array.prototype.slice.call(arguments)))
    }

    return { run, missingFrom }
  }

  const exported = { bootAllowed, missingFrom, createGate, EDIT_PROFILE_CALLS, EDIT_PROFILE_CALLS_LIVE, MODAL_ID }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported
    return
  }
  if (global.__startersSetupGateBooted || !bootAllowed(global)) return
  global.__startersSetupGateBooted = true
  function boot() { createGate(global).run() }
  if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', boot, { once: true })
  else boot()
})(typeof window === 'undefined' ? globalThis : window)
