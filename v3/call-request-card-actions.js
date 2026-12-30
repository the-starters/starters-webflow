/**
 * Call request card buttons (US-006).
 *
 * The card's two Brand buttons, Book this call and Decline, and Join on a
 * confirmed call (both people), are TalkJS message actions
 * (starters-call-request-book, -decline and -join, drawn by
 * talkjs-themes/the-starters-3-0/UserMessage.template). v3/messages.js
 * loads this file, with v3/call-request-adapter.js, for Brand and Starter
 * members only when JP's switch says call requests are on for them, and calls
 * install() after the inbox is mounted.
 *
 * - Book this call: adapter.book() raises the contract's cancelable
 *   starters:call-request-book event (requestId, start time, call types).
 *   When JP's booking flow takes it (event.preventDefault()), nothing else
 *   happens. Until then the existing Schedule a call chooser from
 *   v3/messages-calls.js opens through its controller's openFor(), which
 *   gets the card's own conversation: it waits while that chat's
 *   availability is still loading, and refuses when another chat is selected.
 *   A press that takes a moment shows "Checking availability" until then.
 * - Decline: asks first, then adapter.decline(), which raises
 *   starters:call-request-decline; client mode answers backend_not_connected
 *   and this shows its note.
 * - Join: opens the call's link in a new tab, from 10 minutes before the
 *   call (Figma's rule; a TalkJS card has no clock). Anyone in the chat can
 *   forge a card, so the link comes from the backend (adapter.check), never
 *   from the card. Client mode has no backend to ask: a note says so.
 * - A card that is not open (another status, or its closesUtc has passed)
 *   gets a plain note and nothing else.
 * - The adapter is created with the viewer's role, so a Starter pressing a
 *   button on a card a Brand forged gets not_allowed: no event, no chooser,
 *   no dialog, no note.
 *
 * - PostHog (US-007): a Brand's press sends call_request_book_clicked or
 *   call_request_decline_clicked once, through the adapter's trackAction
 *   (role, call types, the card's status, whole hours until the call; never
 *   ids or times). Decline counts on the press, before its confirm. Each
 *   goes after the press's own work, and a missing or failing tracker
 *   changes nothing.
 *
 * It sends no message, and every endpoint call goes through the adapter.
 * Notes and the dialog are drawn by this page over the chat (a TalkJS card
 * cannot host them), with text set as text only. Diagnostics name codes
 * only, never ids, times or message text, behind the shared staging console
 * gate.
 * Wiring: docs/wiring/MESSAGES-CALL-REQUEST-WIRING.md#brand-card-buttons
 */
;(function (global) {
  'use strict'

  // Exact hosts, compared after lower-casing; STARTERS_DEBUG cannot widen it.
  // v3/messages.js gates the load the same way; this is the second lock.
  const HOSTS = Object.freeze([
    'thestarters.com', 'www.thestarters.com', 'the-starters-3-0.webflow.io', 'localhost', '127.0.0.1',
  ])
  const ACTIONS = Object.freeze({
    book: 'starters-call-request-book',
    decline: 'starters-call-request-decline',
    join: 'starters-call-request-join',
  })
  const ROLES = Object.freeze(['brand', 'starter'])
  const LAYER_ATTRIBUTE = 'data-starters-call-request-actions'
  const STYLE_ATTRIBUTE = 'data-starters-call-request-actions-style'
  const NOTE_ATTRIBUTE = 'data-starters-call-request-action-note'
  const DIALOG_ATTRIBUTE = 'data-starters-call-request-decline-dialog'
  const CONFIRM_ATTRIBUTE = 'data-starters-call-request-decline-confirm'
  const NOTE_MS = 12000
  // A Book press that is still waiting after this says so. A shorter wait
  // shows nothing, so a normal press does not flash a note.
  const CHECKING_MS = 400
  // Join opens this long before the call.
  const JOIN_EARLY_MS = 10 * 60 * 1000
  // US-007: the Brand's PostHog events (the adapter's ANALYTICS_EVENTS).
  const TRACK_EVENTS = Object.freeze({ book: 'call_request_book_clicked', decline: 'call_request_decline_clicked' })
  // The 3.0 theme shows the list and the chat side by side from 645 px up.
  const TWO_COLUMN_MIN_WIDTH = 645
  // The TalkJS chat header is 84 px tall (ChatHeader.template: 5.25rem,
  // border box, at every width), measured on staging in the 2026-12-18
  // capture of #talkjs-container: its 2 px bottom border is rows 82-83. A
  // note sits 16 px under it, clear of the conversation name and away from
  // the newest card's buttons at the bottom of the chat.
  const CHAT_HEADER_PX = 84
  const NOTE_TOP_PX = CHAT_HEADER_PX + 16
  const LOG_PREFIX = '[call-request-card-actions]'
  // Reasons that mean "this click was not for this viewer, or not a card":
  // nothing is shown.
  const SILENT_REASONS = Object.freeze(['not_allowed', 'invalid'])
  // What openFor() can answer. After other_chat the Brand has moved on to
  // another chat, where a note about this card would be wrong: none shows.
  const CHOOSER_RESULTS = Object.freeze(['opened', 'unavailable', 'other_chat', 'busy'])
  const TEXT = Object.freeze({
    checking: 'Checking availability…',
    chooserUnavailable: 'Booking couldn’t open for this Starter right now.',
    chooserBusy: 'Booking is already opening. Give it a moment.',
    slotTaken: 'This time is no longer free.',
    alreadyBooked: 'This call is already booked.',
    joinEarly: 'Join opens 10 minutes before the call.',
    joinOpening: 'Opening your call…',
    joinUnavailable: 'The call link isn’t available right now.',
    joinBlocked: 'Your browser blocked the call. Allow pop-ups, then press Join again.',
    declineTitle: 'Decline this call request?',
    declineBody: 'This tells the Starter this time doesn’t work for you.',
    keep: 'Keep it',
    decline: 'Decline',
    ok: 'OK',
  })

  // The Figma x (assets/call-request-row/x20.svg), drawn as a CSS background.
  const X_ICON = "<svg preserveAspectRatio=\"none\" overflow=\"visible\" style=\"display: block;\" width=\"20\" height=\"20\" viewBox=\"0 0 20 20\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n<g id=\"Icon/x\">\n<path id=\"Vector\" d=\"M5.41667 5.41667L14.5833 14.5833M14.5833 5.41667L5.41667 14.5833\" stroke-width=\"1.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke=\"#434B43\"/>\n</g>\n</svg>\n"

  const L = '[' + LAYER_ATTRIBUTE + ']'
  const SHADOW = 'box-shadow:0 2px 3px rgba(30,33,30,.06),0 16px 20px rgba(30,33,30,.14)'
  // The Figma look the row and picker use on staging: black-olive #1E211E,
  // olive #434B43, silver #EEE; 30 px small buttons and 46 px primary ones
  // with their 1.25 px border inside. A note sits at the top of the chat
  // column, just under the TalkJS header, centred in it (the theme gives
  // the chat the right 70% of a two-column inbox), so it never covers the
  // newest card. The Decline dialog keeps its place on the right of the
  // chat (about the right 62%); one column gets a bottom sheet over a dark
  // scrim, as the Figma phone frames do.
  const CSS =
    L + '{position:absolute;inset:0;pointer-events:none;z-index:6;font-family:Inter,-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;font-size:14px;line-height:1.7;letter-spacing:0;color:#1E211E}' +
    L + ' *{box-sizing:border-box}' +
    L + ' button{font:inherit;margin:0;cursor:pointer}' +
    L + ' .cra-note{position:absolute;top:' + NOTE_TOP_PX + 'px;right:max(16px,calc(35% - 192px));width:384px;max-width:calc(100% - 32px);display:flex;align-items:center;gap:12px;padding:14px 16px;background:#fff;border:1px solid #EEE;border-radius:4px;' + SHADOW + ';pointer-events:auto}' +
    L + ' .cra-note-text{flex:1 1 auto;min-width:0;font-size:14px;line-height:1.7;color:#1E211E}' +
    L + ' .cra-small{flex:none;display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 10.75px;border:1.25px solid #1E211E;border-radius:4px;background:transparent;color:#1E211E;font-size:13px;font-weight:500;line-height:.9;white-space:nowrap}' +
    L + ' .cra-small:hover{background:#1E211E;color:#fff}' +
    L + ' .cra-shade{position:absolute;inset:0;pointer-events:auto}' +
    L + ' .cra-scrim{position:absolute;inset:0;background:transparent}' +
    L + ' .cra-box{position:absolute;top:50%;right:max(16px,calc(31% - 192px));transform:translateY(-50%);width:384px;max-width:calc(100% - 32px);display:flex;flex-direction:column;gap:14px;padding:20px;background:#fff;border:1px solid #EEE;border-radius:4px;' + SHADOW + '}' +
    L + ' .cra-grab{display:none;align-self:center;flex:none;width:40px;height:5px;border-radius:3px;background:#EEE}' +
    L + ' .cra-title{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:18px;font-weight:600;line-height:1}' +
    L + ' .cra-close{flex:none;width:32px;height:32px;padding:0;border:0;border-radius:4px;background:transparent url("data:image/svg+xml,' + encodeURIComponent(X_ICON) + '") center no-repeat}' +
    L + ' .cra-body{font-size:14px;line-height:1.7;color:#434B43}' +
    L + ' .cra-actions{display:flex;gap:8px}' +
    L + ' .cra-button{flex:1 1 0;display:flex;align-items:center;justify-content:center;height:46px;padding:0 18.75px;border:1.25px solid #1E211E;border-radius:4px;background:#1E211E;color:#fff;font-size:14px;font-weight:700;line-height:1;letter-spacing:.28px;text-transform:uppercase}' +
    L + ' .cra-button:hover{background:#404040;border-color:#404040}' +
    L + ' .cra-button.light{background:transparent;color:#1E211E;border-color:#1E211E}' +
    L + ' .cra-button.light:hover{background:#1E211E;color:#fff}' +
    L + ' .cra-button:disabled{background:#E4E4E4;border-color:#E4E4E4;color:#CCCDCC;cursor:default}' +
    L + '.cra-narrow .cra-note{left:12px;right:12px;width:auto;max-width:none}' +
    L + '.cra-narrow .cra-scrim{background:rgba(0,0,0,.45)}' +
    L + '.cra-narrow .cra-box{top:auto;left:0;right:0;bottom:0;transform:none;width:auto;max-width:none;border:0;border-radius:20px 20px 0 0;padding:10px 16px 24px;box-shadow:none}' +
    L + '.cra-narrow .cra-grab{display:block}' +
    L + '.cra-narrow .cra-button{height:42px;padding:0 14.75px}'

  function hostAllowed(hostname) {
    return HOSTS.includes(String(hostname || '').toLowerCase())
  }

  function stagingConsole(hostname) {
    const host = String(hostname || '')
    return /(\.|^)webflow\.io$/.test(host) || host === 'localhost' || host === '127.0.0.1'
  }

  /**
   * Wire the two card buttons for one mounted inbox.
   * @param {object} options { inbox, role: 'brand'|'starter', container, calls?, saveTimezone?, isCurrent? }
   *   calls is the v3/messages-calls.js controller ({ openFor, isSelected }),
   *   or null. saveTimezone: false keeps the browser's timezone unsaved (JP's
   *   switch decides).
   * @param {object} [env] test seams: window, document, adapter (the
   *   StartersCallRequestAdapter API), now, setTimeout, clearTimeout
   */
  function createController(options, env) {
    options = options || {}
    env = env || {}
    const win = env.window || global
    const doc = env.document || (win && win.document)
    const later = env.setTimeout || ((fn, ms) => win.setTimeout(fn, ms))
    const cancelLater = env.clearTimeout || ((id) => win.clearTimeout(id))
    const now = env.now || (() => Date.now())
    const api = env.adapter || (win && win.StartersCallRequestAdapter)
    const { inbox, container } = options
    const role = ROLES.includes(options.role) ? options.role : null
    const calls = options.calls && typeof options.calls.openFor === 'function' ? options.calls : null
    const isCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : () => true
    const adapter = api && typeof api.create === 'function' && role ? api.create({ role }) : null
    const reasons = (api && api.REASONS) || {}
    const cleanups = []
    const busy = { book: false, decline: false, join: false }
    let destroyed = false
    let layer = null
    let styleEl = null
    let noteEl = null
    let noteTimer = null
    let checkingTimer = null
    let checkingEl = null
    let dialog = null
    let last = null
    const counts = { book: 0, decline: 0, join: 0 }

    function warn(code) {
      const host = win && win.location ? win.location.hostname : ''
      const debug = win && win.STARTERS_DEBUG === true
      if (!(debug || stagingConsole(host)) || !win.console || typeof win.console.warn !== 'function') return
      win.console.warn(LOG_PREFIX + ' ' + code)
    }

    function live() {
      if (destroyed) return false
      if (!isCurrent()) {
        destroy()
        return false
      }
      return true
    }

    /* ---------- DOM (text only) ---------- */

    function h(tag, attrs, children) {
      const node = doc.createElement(tag)
      for (const name of Object.keys(attrs || {})) {
        const value = attrs[name]
        if (value === false || value === null || value === undefined) continue
        if (name === 'text') node.textContent = value
        else node.setAttribute(name, value === true ? '' : String(value))
      }
      for (const child of children || []) {
        if (child === null || child === undefined || child === false) continue
        node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child)
      }
      return node
    }

    function ensureLayer() {
      if (layer || !doc || !container) return layer
      styleEl = h('style', { [STYLE_ATTRIBUTE]: true })
      styleEl.textContent = CSS
      if (doc.head) doc.head.appendChild(styleEl)
      try {
        const view = doc.defaultView || win
        const position = view && typeof view.getComputedStyle === 'function' ? view.getComputedStyle(container).position : ''
        if (!position || position === 'static') container.style.position = 'relative'
      } catch (error) {}
      layer = h('div', { [LAYER_ATTRIBUTE]: true })
      container.appendChild(layer)
      layer.addEventListener('click', onLayerClick)
      measure()
      return layer
    }

    function measure() {
      if (!layer) return
      const width = container && container.clientWidth ? container.clientWidth : 0
      if (layer.classList) layer.classList.toggle('cra-narrow', width > 0 && width < TWO_COLUMN_MIN_WIDTH)
    }

    function onLayerClick(event) {
      const target = event && event.target
      const button = target && typeof target.closest === 'function' ? target.closest('[data-a]') : null
      if (!button || !layer || !layer.contains(button)) return
      const action = button.getAttribute('data-a')
      if (action === 'note-ok') hideNote()
      else if (action === 'close') closeDialog()
    }

    function hideNote() {
      if (noteTimer !== null) {
        cancelLater(noteTimer)
        noteTimer = null
      }
      if (noteEl) {
        noteEl.remove()
        noteEl = null
        checkingEl = null
      }
    }

    function drawNote(text, button) {
      hideNote()
      if (!text || !ensureLayer()) return false
      measure()
      noteEl = h('div', { class: 'cra-note', role: 'status', 'aria-live': 'polite', [NOTE_ATTRIBUTE]: true }, [
        h('span', { class: 'cra-note-text', text }),
        button,
      ])
      layer.appendChild(noteEl)
      return true
    }

    // While Book waits: a note without an OK, gone when the wait ends. The
    // wait has its own time limit (openFor() in v3/messages-calls.js).
    function startChecking() {
      stopChecking()
      checkingTimer = later(() => {
        checkingTimer = null
        if (!destroyed && !dialog && drawNote(TEXT.checking)) checkingEl = noteEl
      }, CHECKING_MS)
    }

    function stopChecking() {
      if (checkingTimer !== null) {
        cancelLater(checkingTimer)
        checkingTimer = null
      }
      if (checkingEl) hideNote()
    }

    // A plain note over the chat: text only, an OK, gone after a while.
    function showNote(text) {
      if (!drawNote(text, h('button', { type: 'button', class: 'cra-small', 'data-a': 'note-ok', text: TEXT.ok }))) return
      noteTimer = later(() => {
        noteTimer = null
        hideNote()
      }, NOTE_MS)
    }

    function focusQuietly(node) {
      try {
        if (node && node.isConnected !== false && typeof node.focus === 'function') node.focus({ preventScroll: true })
      } catch (error) {}
    }

    // Focus goes back to where it was (the TalkJS chat frame) when it was in
    // the dialog or got lost with it; never taken from anything else.
    function closeDialog() {
      if (!dialog) return
      const closing = dialog
      dialog = null
      const active = doc ? doc.activeElement : null
      const lost = !active || active === doc.body || closing.node.contains(active)
      closing.node.remove()
      if (lost) focusQuietly(closing.restoreTo)
    }

    function reasonText(reason) {
      return reasons[reason] || reasons.unavailable || 'Something went wrong. Try again in a moment.'
    }

    // An invalid answer names which input field it refused (a fixed name).
    const INVALID_FIELDS = ['conversationId', 'messageId', 'custom']

    function remember(action, result, extra) {
      const field = result && result.reason === 'invalid' && INVALID_FIELDS.includes(result.field) ? { field: result.field } : {}
      last = Object.assign({
        action,
        result: result && result.ok ? 'ok' : (result && typeof result.reason === 'string' ? result.reason : 'unavailable'),
        handled: Boolean(result && result.handled),
      }, field, extra || {})
    }

    // For the checker: whether the event carried card data at all, when the
    // adapter refused it (never the data itself).
    const customSeen = (input, result) => (result && result.field === 'custom' ? { custom: input && input.custom ? 'present' : 'missing' } : {})

    // A card is open when its status is open and booking has not closed.
    // The adapter checks the same before it raises an event.
    function openCard(custom) {
      const card = api && typeof api.parseCard === 'function' ? api.parseCard(custom) : null
      if (!card) return { card: null, open: false }
      return { card, open: card.status === 'open' && Date.parse(card.closesUtc) > now() }
    }

    // US-007. One event per Brand press on a card, after the press's own
    // work. The card's status as the Brand saw it: an open card whose
    // booking has closed counts as expired. The adapter's trackAction keeps
    // only the allowed properties; a tracker that is missing or throws
    // changes nothing.
    function trackPress(name, input) {
      try {
        if (role !== 'brand' || !input || !input.conversationId || !api || typeof api.trackAction !== 'function') return
        const check = openCard(input.custom)
        if (!check.card) return
        const status = check.card.status === 'open' && !check.open ? 'expired' : check.card.status
        api.trackAction(name, { role, callTypes: check.card.callTypes, status, startUtc: check.card.startUtc }, { window: win, now })
      } catch (error) {
        warn('tracking failed')
      }
    }

    /* ---------- server mode: JP's backend ---------- */

    // The Brand's timezone for the next card. Messages opens after sign-in,
    // so each opening saves the browser's own; nothing waits for it.
    async function saveTimezone() {
      if (options.saveTimezone === false) return
      if (!adapter || adapter.mode !== 'server' || typeof adapter.saveTimezone !== 'function') return
      try {
        const result = await adapter.saveTimezone()
        if (!result || result.ok !== true) warn('timezone not saved (' + ((result && result.reason) || 'unavailable') + ')')
      } catch (error) {
        warn('timezone not saved (unavailable)')
      }
    }

    // Before Book opens: is the card's exact time still bookable, and as
    // what? Answers { note } to show, or { exact } for openFor(). The time
    // comes from the backend, never from the card, which anyone in the chat
    // can forge.
    async function checkTime(target) {
      const checked = await adapter.check(target)
      if (!checked || checked.ok !== true) return { note: (checked && checked.message) || reasonText(checked && checked.reason) }
      const { request, services } = checked
      if (request.status === 'slot_taken') return { note: TEXT.slotTaken }
      if (request.status === 'booked') return { note: TEXT.alreadyBooked }
      if (request.status !== 'open') return { note: reasonText('not_open') }
      if (!services || !services.length) return { note: TEXT.chooserUnavailable }
      let told = false
      return {
        exact: {
          startUtc: request.startUtc,
          services,
          // One check after the booking, so the card shows Booked at once.
          onBooked() {
            if (told) return
            told = true
            Promise.resolve(adapter.check(target)).then((result) => {
              if (!result || result.ok !== true) warn('card not refreshed after booking')
            }).catch(() => warn('card not refreshed after booking'))
          },
        },
      }
    }

    /* ---------- Book this call ---------- */

    async function onBook(event) {
      if (!live() || busy.book) return
      counts.book += 1
      if (!adapter) return warn('adapter-missing')
      busy.book = true
      hideNote()
      let input = null
      try {
        input = api.fromMessageAction(event)
        let result
        try {
          result = await adapter.book(input)
        } catch (error) {
          result = { ok: false, reason: 'unavailable', message: reasonText('unavailable') }
        }
        if (destroyed) return
        if (!result || result.ok !== true) {
          remember('book', result, customSeen(input, result))
          const reason = result && result.reason
          if (SILENT_REASONS.includes(reason)) return warn('book refused (' + reason + ')')
          return showNote((result && result.message) || reasonText(reason))
        }
        if (result.handled) return remember('book', result, { chooser: 'not-needed' })
        // No booking flow took the event: the existing Schedule a call
        // chooser, for this card's chat only.
        // In server mode, for its exact time only.
        let chooser = 'unavailable'
        let note = TEXT.chooserUnavailable
        if (calls) startChecking()
        try {
          const server = calls && adapter.mode === 'server'
          const time = server ? await checkTime({ conversationId: input.conversationId, requestId: result.request.requestId }) : {}
          if (destroyed) return
          let answer = chooser
          if (time.exact) answer = await calls.openFor(input.conversationId, time.exact)
          else if (time.note) {
            note = time.note
            // The Brand may have left the chat while the backend answered.
            if (typeof calls.isSelected === 'function' && !calls.isSelected(input.conversationId)) answer = 'other_chat'
          } else if (calls) answer = await calls.openFor(input.conversationId)
          if (CHOOSER_RESULTS.includes(answer)) chooser = answer
        } catch (error) {
        } finally {
          stopChecking()
        }
        if (destroyed) return
        remember('book', result, { chooser })
        if (chooser === 'unavailable') showNote(note)
        else if (chooser === 'busy') showNote(TEXT.chooserBusy)
        if (chooser === 'other_chat' || chooser === 'busy') warn('chooser not opened (' + chooser + ')')
      } finally {
        busy.book = false
        trackPress(TRACK_EVENTS.book, input)
      }
    }

    /* ---------- Decline ---------- */

    async function onDecline(event) {
      if (!live() || busy.decline || dialog) return
      counts.decline += 1
      if (!adapter) return warn('adapter-missing')
      const input = api.fromMessageAction(event)
      try {
        await declinePress(input)
      } finally {
        // On the press: the confirm, if one opened, sends nothing more.
        trackPress(TRACK_EVENTS.decline, input)
      }
    }

    async function declinePress(input) {
      hideNote()
      if (role !== 'brand') {
        // The adapter refuses the Starter (not_allowed) before anything else.
        busy.decline = true
        try {
          remember('decline', await adapter.decline(input))
        } finally {
          busy.decline = false
        }
        return warn('decline refused (not_allowed)')
      }
      // No conversation, or an event naming two: the adapter would refuse
      // the confirm (invalid), so the dialog does not open.
      if (!input.conversationId) {
        remember('decline', { ok: false, reason: 'invalid', field: 'conversationId' })
        return warn('decline refused (invalid)')
      }
      const check = openCard(input.custom)
      if (!check.card) {
        const refused = { ok: false, reason: 'invalid', field: 'custom' }
        remember('decline', refused, customSeen(input, refused))
        return warn('decline refused (invalid)')
      }
      if (!check.open) {
        remember('decline', { ok: false, reason: 'not_open' })
        return showNote(reasonText('not_open'))
      }
      openConfirm(input)
    }

    function openConfirm(input) {
      if (!ensureLayer()) return
      measure()
      // The press came from inside the TalkJS frame, which keeps the focus
      // (and the keyboard, Escape included) until the dialog takes it.
      const restoreTo = doc.activeElement || null
      const confirm = h('button', { type: 'button', class: 'cra-button', [CONFIRM_ATTRIBUTE]: true, text: TEXT.decline })
      const keep = h('button', { type: 'button', class: 'cra-button light', 'data-a': 'close', text: TEXT.keep })
      const box = h('div', { class: 'cra-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': TEXT.declineTitle }, [
        h('div', { class: 'cra-grab', 'aria-hidden': 'true' }),
        h('div', { class: 'cra-title' }, [TEXT.declineTitle, h('button', { type: 'button', class: 'cra-close', 'data-a': 'close', 'aria-label': 'Close' })]),
        h('div', { class: 'cra-body', text: TEXT.declineBody }),
        h('div', { class: 'cra-actions' }, [keep, confirm]),
      ])
      const shade = h('div', { class: 'cra-shade', [DIALOG_ATTRIBUTE]: true }, [h('div', { class: 'cra-scrim', 'data-a': 'close' }), box])
      layer.appendChild(shade)
      const own = { node: shade, sending: false, restoreTo }
      dialog = own
      // Keep it, the safe choice, takes the focus.
      focusQuietly(keep)
      confirm.addEventListener('click', async () => {
        if (own.sending || dialog !== own || !live()) return
        own.sending = true
        busy.decline = true
        confirm.disabled = true
        let result
        try {
          result = await adapter.decline(input)
        } catch (error) {
          result = { ok: false, reason: 'unavailable', message: reasonText('unavailable') }
        } finally {
          busy.decline = false
        }
        if (destroyed) return
        remember('decline', result)
        if (dialog === own) closeDialog()
        // Taken over by a listener, or done by JP's endpoint: the card edit
        // shows the rest. Otherwise the reason (client mode:
        // backend_not_connected).
        if (!result || result.ok !== true) showNote((result && result.message) || reasonText(result && result.reason))
      })
    }

    /* ---------- Join ---------- */

    // Why a call cannot be joined now, as { reason, note }, or null. Asked of
    // the card, then again of the backend's answer.
    function joinRefusal(call) {
      if (!call || call.status !== 'booked' || call.bookingState !== 'confirmed') {
        return { reason: 'unavailable', note: TEXT.joinUnavailable }
      }
      if (now() < Date.parse(call.startUtc) - JOIN_EARLY_MS) return { reason: 'early', note: TEXT.joinEarly }
      return null
    }

    // An empty tab that cannot reach back to this page, or null when the
    // browser blocks it.
    function openTab() {
      let tab = null
      try {
        tab = win.open('', '_blank')
        if (tab) {
          tab.opener = null
          tab.document.title = TEXT.joinOpening
          tab.document.body.textContent = TEXT.joinOpening
        }
      } catch (error) {}
      return tab || null
    }

    // The link and the time that count are the backend's: anyone in the chat
    // can forge a card, and a Join that opened a card's own link could lead
    // anywhere. The tab opens on the press itself, while the browser still
    // counts it as the person's own click, and gets its address once check
    // answers. Without an address it closes again.
    async function onJoin(event) {
      if (!live() || busy.join) return
      counts.join += 1
      if (!adapter) return warn('adapter-missing')
      hideNote()
      const refuse = ({ reason, note }) => {
        remember('join', { ok: false, reason })
        if (!destroyed) showNote(note)
      }
      const input = api.fromMessageAction(event)
      const { card } = openCard(input.custom)
      const notNow = joinRefusal(card)
      if (notNow) return refuse(notNow)
      if (adapter.mode !== 'server') return refuse({ reason: 'backend_not_connected', note: reasonText('backend_not_connected') })
      const tab = openTab()
      if (!tab) return refuse({ reason: 'blocked', note: TEXT.joinBlocked })
      busy.join = true
      let refusal = { reason: 'unavailable', note: TEXT.joinUnavailable }
      try {
        const checked = await adapter.check({ conversationId: input.conversationId, requestId: card.requestId })
        if (!checked || checked.ok !== true) {
          const reason = (checked && checked.reason) || 'unavailable'
          // Not this person's call, or not a call at all: no more than that.
          if (!SILENT_REASONS.includes(reason)) refusal = { reason, note: (checked && checked.message) || reasonText(reason) }
        } else {
          refusal = joinRefusal(checked.request) || (checked.request.joinUrl ? null : refusal)
          if (!refusal) tab.location.replace(checked.request.joinUrl)
        }
      } catch (error) {
        refusal = { reason: 'unavailable', note: TEXT.joinUnavailable }
      } finally {
        busy.join = false
      }
      if (!refusal) return remember('join', { ok: true })
      try {
        tab.close()
      } catch (error) {}
      refuse(refusal)
    }

    function onKeydown(event) {
      if (event && event.key === 'Escape' && dialog) closeDialog()
    }

    function onResize() {
      if (!destroyed) measure()
    }

    /* ---------- lifecycle ---------- */

    function destroy() {
      if (destroyed) return
      destroyed = true
      stopChecking()
      hideNote()
      closeDialog()
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup()
        } catch (error) {}
      }
      if (layer) layer.remove()
      if (styleEl) styleEl.remove()
      layer = null
      styleEl = null
    }

    function subscribe(action, handler) {
      try {
        const subscription = inbox.onCustomMessageAction(action, handler)
        if (subscription && typeof subscription.unsubscribe === 'function') cleanups.push(() => subscription.unsubscribe())
      } catch (error) {
        warn('action not registered')
      }
    }

    function start() {
      if (inbox && typeof inbox.onCustomMessageAction === 'function') {
        subscribe(ACTIONS.book, onBook)
        subscribe(ACTIONS.decline, onDecline)
        subscribe(ACTIONS.join, onJoin)
      }
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('keydown', onKeydown)
        cleanups.push(() => doc.removeEventListener('keydown', onKeydown))
      }
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('resize', onResize)
        cleanups.push(() => win.removeEventListener('resize', onResize))
      }
      saveTimezone()
    }

    // Id-free state for the staging checker: never ids, times or text from
    // the card.
    function snapshot() {
      const note = noteEl && !checkingEl ? noteEl.querySelector('.cra-note-text') || null : null
      return {
        installed: !destroyed,
        role: role || '',
        mode: adapter ? adapter.mode : '',
        chooserAvailable: Boolean(calls),
        last: last ? Object.assign({}, last) : null,
        note: note ? String(note.textContent || '') : '',
        checking: Boolean(checkingEl),
        dialog: dialog ? 'decline' : '',
        counts: Object.assign({}, counts),
      }
    }

    start()
    return { destroy, snapshot, onBook, onDecline, onJoin }
  }

  /* ------------------------------ page entry ------------------------------ */

  let active = null

  /**
   * Called by v3/messages.js after the inbox is mounted, for Brand and
   * Starter members for whom JP's switch is on. A second call (the page
   * re-mounted) replaces the first. Refuses any host but HOSTS, and an unknown
   * role.
   */
  function install(options, env) {
    const win = (env && env.window) || global
    const host = win && win.location ? win.location.hostname : ''
    if (!hostAllowed(host)) return null
    if (active) active.destroy()
    active = null
    if (!options || !options.inbox || !options.container || !ROLES.includes(options.role)) return null
    active = createController(options, env)
    return active
  }

  function snapshot() {
    return active ? active.snapshot() : null
  }

  const api = Object.freeze({
    install,
    snapshot,
    createController,
    hostAllowed,
    ACTIONS,
    HOSTS,
    TEXT,
    X_ICON,
    LAYER_ATTRIBUTE,
    NOTE_ATTRIBUTE,
    DIALOG_ATTRIBUTE,
    CONFIRM_ATTRIBUTE,
    NOTE_MS,
    CHECKING_MS,
    JOIN_EARLY_MS,
    NOTE_TOP_PX,
  })

  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else if (!global.StartersCallRequestCardActions) {
    global.StartersCallRequestCardActions = Object.freeze({ install, snapshot })
  }
})(typeof window !== 'undefined' ? window : globalThis)
