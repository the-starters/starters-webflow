// Shared sign-in for www and app (one Memberstack session on .thestarters.com).
//
// PASTED, not CDN-served: this must finish before the Memberstack script reads
// the session, so it goes inline in the site Head Code, above that script, in a
// script element with the attribute data-shared-session="off". Never write a
// closing script tag in this file, also not in a comment: it ends the element.
// Modes (the attribute value):
//   off      do nothing. Default for a missing or unknown value.
//   on       use the root-domain cookie. Turn the app's setting on at the same time.
//   reverse  ROLLBACK. Moves the session back to localStorage. Do not roll back
//            by removing this script: Memberstack would still read the shared
//            cookie but could no longer delete it, so a sign-out would not hold.
//            A token from before the app's last sign-out (starters_signed_out) is
//            dropped, from both stores. That marker is kept, so the rule also
//            holds on later loads; a later sign-in is newer and stays.
//
// Why a helper is needed (Memberstack script, client 1.2.0, read 2026-12-16):
//   - it reads localStorage before the cookie and never moves an old token;
//   - it writes the cookie at sign-in only, and Safari ends a script-written
//     cookie after 7 days. Writing it on each page load renews it.
// Accepted limit: Safari also ends starters_signed_out after 7 days, so a www
// token from before the release can come back if www is first opened after that.
// The app has the same rules in starters-app src/lib/auth/shared-session.ts.
// Keep the two in step.
;(function () {
  'use strict'

  var ROOT = 'thestarters.com'
  var DOMAIN = 'https://memberstack-client.' + ROOT
  var TOKEN = '_ms-mid' // Memberstack's own key, in both stores
  var MEMBER = '_ms-mem' // Memberstack's cached member, localStorage only
  var SIGNED_OUT = 'starters_signed_out' // seconds; written by the app at sign-out

  var script = document.currentScript
  var mode = script && script.getAttribute('data-shared-session')
  if (mode !== 'on' && mode !== 'reverse') return

  var host = window.location.hostname
  // Staging (webflow.io) keeps the normal Memberstack storage.
  if (window.location.protocol !== 'https:') return
  if (host !== ROOT && host.slice(-ROOT.length - 1) !== '.' + ROOT) return

  function readCookie(name) {
    var parts = document.cookie ? document.cookie.split('; ') : []
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].indexOf(name + '=') === 0) {
        return parts[i].slice(name.length + 1) || null
      }
    }
    return null
  }

  // Same attributes as Memberstack's own cookie, so its sign-out can delete it.
  function writeCookie(name, value, expires) {
    document.cookie =
      name + '=' + value + '; path=/; domain=' + ROOT +
      '; expires=' + expires.toUTCString() + '; secure; samesite=strict'
  }

  function removeCookie(name) {
    writeCookie(name, '', new Date(0))
  }

  function claims(token) {
    try {
      var body = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
      var data = JSON.parse(window.atob(body))
      return typeof data.exp === 'number' && typeof data.iat === 'number' ? data : null
    } catch (error) {
      return null
    }
  }

  function newer(a, b) {
    return Boolean(a) && (!b || a.iat > b.iat)
  }

  // The cached member is per host, so it can be stale after a sign-out or an
  // account change on the other site.
  function dropStaleMember(store) {
    var left = readCookie(TOKEN) || store.getItem(TOKEN)
    var leftClaims = left && claims(left)
    var member = null
    try {
      member = JSON.parse(store.getItem(MEMBER) || 'null')
    } catch (error) {
      member = null
    }
    if (!left || (member && leftClaims && leftClaims.id && member.id !== leftClaims.id)) {
      store.removeItem(MEMBER)
    }
  }

  try {
    var store = window.localStorage
    var now = Date.now() / 1000
    var cookie = readCookie(TOKEN)
    var local = store.getItem(TOKEN)
    var cookieClaims = cookie && claims(cookie)
    var localClaims = local && claims(local)
    var signedOutAt = Number(readCookie(SIGNED_OUT)) || 0

    if (mode === 'reverse') {
      if (localClaims && localClaims.iat <= signedOutAt) {
        store.removeItem(TOKEN)
        local = localClaims = null
      }
      var cookieEnded = cookieClaims && cookieClaims.iat <= signedOutAt
      if (cookie && !cookieEnded && (!local || newer(cookieClaims, localClaims))) {
        store.setItem(TOKEN, cookie)
      }
      removeCookie(TOKEN)
      dropStaleMember(store)
      return
    }

    // No cookies in this browser: leave Memberstack on its normal storage.
    writeCookie('starters_cookie_test', '1', new Date(Date.now() + 60000))
    if (readCookie('starters_cookie_test') !== '1') return
    removeCookie('starters_cookie_test')

    var token = cookie
    var tokenClaims = cookieClaims
    if (local) {
      var usable = localClaims && localClaims.exp > now && localClaims.iat > signedOutAt
      if (usable && (!cookie || newer(localClaims, cookieClaims))) {
        token = local
        tokenClaims = localClaims
      }
    }

    if (token && tokenClaims && tokenClaims.exp > now) {
      writeCookie(TOKEN, token, new Date(tokenClaims.exp * 1000))
    }
    // Drop the old copy only when the cookie holds a session, or the old one is
    // signed out or ended. A failed cookie write (too large) keeps it, and then
    // Memberstack still finds the member in localStorage.
    if (local && (readCookie(TOKEN) === token || !usable)) store.removeItem(TOKEN)

    dropStaleMember(store)

    window.memberstackConfig = Object.assign({}, window.memberstackConfig, {
      useCookies: true,
      setCookieOnRootDomain: true,
      domain: DOMAIN,
    })
  } catch (error) {
    // Storage is blocked. Memberstack starts with its normal settings.
  }
})()
