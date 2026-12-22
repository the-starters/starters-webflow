/**
 * Next step for a Google sign-up that did not finish.
 *
 * "Continue with Google" opens a Memberstack-owned window. When a visitor
 * closes that window, or the browser blocks it, Memberstack writes nothing on
 * the page. It does dispatch `memberstack:popup` on `window`, with
 * `detail: { status: 'closed' | 'blocked', action, provider }`. On that event
 * this script shows one line under the Google button and sends one analytics
 * event, `signup_provider_unfinished`.
 *
 * It never opens or closes a window, reads a form value, sends a request, or
 * changes the form. Sign-up only: login copy belongs to auth-route.js.
 *
 * Why (2026-12-22, 60 days): on phones 61% of first Google sign-up attempts
 * had a new account within 10 minutes, against 89% for email.
 *
 * Wiring: docs/wiring/SIGNUP-GOOGLE-RECOVERY-WIRING.md
 */
;(function () {
  'use strict'

  if (window.__startersSignupGoogleRecoveryBooted) return
  window.__startersSignupGoogleRecoveryBooted = true

  var PROVIDER_SELECTOR = '[data-ms-auth-provider="google"]'
  var MESSAGE_ATTRIBUTE = 'data-starters-signup-google-recovery'
  var MESSAGE_TEXT = 'Google sign-up did not finish. Try again or use the email form.'

  var clickedButton = null
  var message = null

  function clearMessage() {
    if (message && message.parentNode) message.parentNode.removeChild(message)
    message = null
  }

  function showMessage(button) {
    clearMessage()
    if (!button.parentNode) return
    message = document.createElement('p')
    message.setAttribute(MESSAGE_ATTRIBUTE, '')
    message.setAttribute('role', 'alert')
    message.style.margin = '0.5rem 0 0'
    message.style.fontSize = '0.875rem'
    message.style.textAlign = 'center'
    message.textContent = MESSAGE_TEXT
    button.parentNode.insertBefore(message, button.nextSibling)
    // The button is the last item of the sign-up modal, so the line can land
    // below the visible part of a phone screen.
    if (typeof message.scrollIntoView === 'function') message.scrollIntoView({ block: 'nearest' })
  }

  function inAppBrowser() {
    var userAgent = String((window.navigator && window.navigator.userAgent) || '')
    if (/Instagram/i.test(userAgent)) return 'instagram'
    if (/FBAN|FBAV|FB_IAB/i.test(userAgent)) return 'facebook'
    return 'none'
  }

  function onPopup(event) {
    var detail = (event && event.detail) || {}
    if (detail.action !== 'signup' || detail.provider !== 'google') return
    if (detail.status !== 'closed' && detail.status !== 'blocked') return
    var tracker = window.StartersTrack
    if (tracker && typeof tracker.track === 'function') {
      tracker.track('signup_provider_unfinished', {
        provider: 'google',
        popup_status: detail.status,
        in_app_browser: inAppBrowser(),
      })
    }
    if (clickedButton) showMessage(clickedButton)
  }

  // Capture on window: Memberstack's own click handler can report a blocked
  // window before a bubbling listener would run.
  window.addEventListener('click', function (event) {
    var target = event.target
    var button = target && typeof target.closest === 'function'
      ? target.closest(PROVIDER_SELECTOR)
      : null
    if (!button) return
    clickedButton = button
    clearMessage()
  }, true)
  window.addEventListener('submit', clearMessage, true)
  window.addEventListener('memberstack:popup', onPopup)
})()
