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
 * Inside the Facebook app that event has never arrived, most likely because
 * Google opens in the same view. So there one hint shows above the Google
 * button of each sign-up form before the tap. No other browser gets the hint.
 *
 * It never opens or closes a window, reads a form value, sends a request, or
 * changes the form. Sign-up only: login copy belongs to auth-route.js.
 *
 * Why (2026-12-22, 60 days): on phones 61% of first Google sign-up attempts
 * had a new account within 10 minutes, against 89% for email. Inside the
 * Facebook app (2026-12-29, 60 days): 13 of 24 for Google, 30 of 35 for email.
 *
 * Wiring: docs/wiring/SIGNUP-GOOGLE-RECOVERY-WIRING.md
 */
;(function () {
  'use strict'

  if (window.__startersSignupGoogleRecoveryBooted) return
  window.__startersSignupGoogleRecoveryBooted = true

  var PROVIDER_SELECTOR = '[data-ms-auth-provider="google"]'
  var SIGNUP_FORM_SELECTOR = 'form[data-ms-form="signup"]'
  var HINT_ATTRIBUTE = 'data-starters-signup-facebook-hint'
  var HINT_TEXT = 'In the Facebook app, sign-up works best with the email form.'
  var MESSAGE_ATTRIBUTE = 'data-starters-signup-google-recovery'
  var MESSAGE_TEXT = 'Google sign-up did not finish. Try again or use the email form.'

  var clickedButton = null
  var message = null

  function clearMessage() {
    if (message && message.parentNode) message.parentNode.removeChild(message)
    message = null
  }

  function createLine(attribute, text, margin) {
    var line = document.createElement('p')
    line.setAttribute(attribute, '')
    line.style.margin = margin
    line.style.fontSize = '0.875rem'
    line.style.textAlign = 'center'
    line.textContent = text
    return line
  }

  function showMessage(button) {
    clearMessage()
    if (!button.parentNode) return
    message = createLine(MESSAGE_ATTRIBUTE, MESSAGE_TEXT, '0.5rem 0 0')
    message.setAttribute('role', 'alert')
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

  function isFacebookApp() {
    // Messenger sends the same Facebook tokens, but the hint names the Facebook app.
    var userAgent = String((window.navigator && window.navigator.userAgent) || '')
    return inAppBrowser() === 'facebook' && !/Messenger|Orca-Android/i.test(userAgent)
  }

  function showFacebookHints() {
    var buttons = document.querySelectorAll(SIGNUP_FORM_SELECTOR + ' ' + PROVIDER_SELECTOR)
    for (var i = 0; i < buttons.length; i++) {
      var previous = buttons[i].previousElementSibling
      if (previous && previous.hasAttribute(HINT_ATTRIBUTE)) continue
      buttons[i].parentNode.insertBefore(createLine(HINT_ATTRIBUTE, HINT_TEXT, '0 0 0.5rem'), buttons[i])
    }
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

  // The file loads deferred, so the sign-up forms are already in the page.
  if (isFacebookApp()) showFacebookHints()
})()
