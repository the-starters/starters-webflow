/** Messages booking adapter. TalkJS owns selection; the shared booking controllers own booking. */
;(function (global) {
  'use strict'
  const MEMBER_ID = /^mem_(?:sb_)?[A-Za-z0-9]+$/
  const CDN = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/'
  const PUBLIC_CALLS = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:KZf7nFnk/profile/starter/calls/v3'

  function isBrand(member) {
    const roles = (Array.isArray(member && member.planConnections) ? member.planConnections : [])
      .filter(p => p && (p.status === 'ACTIVE' || p.status === 'TRIALING'))
      .map(p => p.planId)
    return !roles.includes('pln_dorxata-test-free-plan-dvcg0k8o') && roles.some(id =>
      ['pln_free-plan-f6kn0dxz', 'pln_new-paid-plan-463h04ph', 'pln_dorxata-test-brand-plan-777r02pa'].includes(id))
  }

  // How long a call request card's Book waits for the chat's availability,
  // and then for the recheck before the chooser opens.
  const ANSWER_MS = 10000
  const LATE = {}

  // `over` resolves to LATE once ANSWER_MS has passed.
  function timeLimit() {
    let timer = null
    const over = new Promise(resolve => { timer = global.setTimeout(() => resolve(LATE), ANSWER_MS) })
    return { over, stop() { global.clearTimeout(timer) } }
  }

  function conversationIdOf(event) {
    const conversation = event && event.conversation
    const id = conversation && conversation.id || event && event.conversationId
    return id ? String(id) : ''
  }

  function selection(event, myId) {
    const conversation = event && event.conversation
    const id = conversationIdOf(event)
    if (!id) return null
    const participants = conversation && conversation.participants
    const users = Array.isArray(event.others) ? event.others : Array.isArray(participants)
      ? participants : Object.keys(participants || {}).map(id => ({ ...participants[id], id }))
    const others = [...new Set(users.map(u => u && u.id).filter(id => id && id !== myId))]
    if (others.length !== 1 || !MEMBER_ID.test(others[0])) return null
    const participant = users.find(user => user && user.id === others[0])
    const starterName = String(participant && participant.name || '').trim()
    return { conversationId: id, memberId: others[0], ...(starterName ? { starterName } : {}) }
  }

  // A call request's exact time, one { start, end } (ms) per service that can
  // be booked then: { startUtc, services: [{ configId, duration }] }.
  function exactSlots(request) {
    const slots = new Map()
    const start = Date.parse(request && request.startUtc)
    if (!Number.isFinite(start)) return slots
    for (const service of Array.isArray(request.services) ? request.services : []) {
      const minutes = Number(service && service.duration)
      if (!service || !service.configId || !(minutes > 0)) continue
      slots.set(String(service.configId), { start, end: start + minutes * 60000 })
    }
    return slots
  }

  // The booking calendar with one time in it, already picked. The booking
  // controllers keep everything else: details, payment, the request itself.
  // `booked` runs once their success step shows.
  function exactCalendar(mount, slot, popup, booked) {
    return async function (settings) {
      const result = await mount({
        ...settings,
        slots: [slot],
        async onConfirm(chosen) {
          const answer = await settings.onConfirm(chosen)
          const success = popup.querySelector('[schedule-step="success"]')
          if (success && success.style.display === 'flex') booked()
          return answer
        },
      })
      const time = settings.container.querySelector('[data-paid-calendar-slot="' + slot.start + '"]')
      if (time) time.click()
      return result
    }
  }

  // Each selection owns its response. Clearing is synchronous, before any I/O.
  function createController(options) {
    let generation = 0
    let current = null
    let opening = false
    // The selected chat, the wait for its availability answer, and the end
    // of this selection. Only openFor() reads these; select() and open()
    // decide nothing from them.
    let selectedId = ''
    let answering = null
    let leave = () => {}
    let left = new Promise(resolve => { leave = resolve })
    async function select(event) {
      const own = ++generation
      current = null
      opening = false
      selectedId = conversationIdOf(event)
      // Whoever waited on the previous selection looks again.
      answering = null
      leave()
      left = new Promise(resolve => { leave = resolve })
      options.clear()
      if (!isBrand(options.member)) return
      const target = selection(event, options.member.id)
      if (!target) return
      let answered
      answering = new Promise(resolve => { answered = resolve })
      try {
        const result = await options.discover(target)
        if (own !== generation || !result) return
        if (!result.configs.length) {
          if (options.unavailable) options.unavailable({ ...target, ...result })
          return
        }
        current = { ...target, ...result }
        options.show(current)
      } catch (error) {
        if (own === generation && options.warn) options.warn(error)
      } finally {
        if (own === generation) answering = null
        answered()
      }
    }
    // `limit` ends the recheck early: it resolves to LATE when the time is
    // up. `exact` ({ slots, booked }) books one time only. The page's own
    // Schedule a call button passes neither.
    async function enter(limit, exact) {
      if (!current || opening || !isBrand(options.member)) return false
      opening = true
      const own = generation
      const target = current
      try {
        // Recheck on entry: cached eligibility must never admit a disabled call.
        const recheck = options.discover(target)
        const result = await (limit ? Promise.race([recheck, limit]) : recheck)
        if (own !== generation) return false
        if (result === LATE) {
          // Unknown, not unavailable: what the page shows stays as it is, a
          // late answer is dropped, and the next press checks again.
          if (options.warn) options.warn()
          return false
        }
        if (!result || !result.configs.length) {
          current = null
          options.clear()
          if (result && options.unavailable) options.unavailable({ ...target, ...result })
          return false
        }
        current = { ...target, ...result }
        if (!exact) return await options.open(current, () => own === generation)
        const configs = result.configs.filter(config => exact.slots.has(String(config.config_id)))
        if (!configs.length) return false
        return await options.open({ ...current, configs }, () => own === generation, exact)
      } catch (error) {
        if (own === generation) {
          current = null
          options.clear()
          if (options.warn) options.warn(error)
        }
        return false
      } finally {
        if (own === generation) opening = false
      }
    }
    // A call request card names its own chat. Right after a chat opens its
    // availability is still loading, so this waits for that answer instead of
    // failing, and opens only while the card's chat is the selected one. When
    // TalkJS selects the same chat again on the way, it looks again. No wait
    // here is open-ended, so a hung request never leaves Book dead.
    // Answers 'opened', 'unavailable', 'other_chat' or 'busy' (already opening).
    // With `request` ({ startUtc, services, onBooked }, server mode) the Brand
    // can book that exact time and nothing else.
    async function openFor(conversationId, request) {
      const id = conversationId ? String(conversationId) : ''
      let exact = null
      if (request) {
        exact = { slots: exactSlots(request), booked: typeof request.onBooked === 'function' ? request.onBooked : () => {} }
        if (!exact.slots.size) return 'unavailable'
      }
      const wait = timeLimit()
      try {
        while (id && selectedId === id) {
          if (answering) {
            if (await Promise.race([answering, left, wait.over]) === LATE) return 'unavailable'
            continue
          }
          if (opening) return 'busy'
          if (!current) return 'unavailable'
          const own = generation
          const recheck = timeLimit()
          try {
            if (await enter(Promise.race([left, recheck.over]), exact) === true) return 'opened'
          } finally {
            recheck.stop()
          }
          if (own === generation) return 'unavailable'
        }
        return 'other_chat'
      } finally {
        wait.stop()
      }
    }
    // Whether TalkJS still has this chat open.
    const isSelected = conversationId => Boolean(conversationId) && selectedId === String(conversationId)
    return { select, open: () => enter(), openFor, isSelected }
  }

  const loads = new Map()
  function load(name, ready) {
    if (ready()) return Promise.resolve()
    if (loads.has(name)) return loads.get(name)
    const promise = new Promise((resolve, reject) => {
      const script = global.document.createElement('script')
      const timer = global.setTimeout(() => reject(new Error('Booking dependency timed out')), 15000)
      script.src = CDN + name
      script.async = true
      script.onload = () => {
        global.clearTimeout(timer)
        if (ready()) resolve()
        else reject(new Error('Booking dependency unavailable'))
      }
      script.onerror = () => { global.clearTimeout(timer); reject(new Error('Booking dependency failed')) }
      global.document.head.appendChild(script)
    })
    loads.set(name, promise)
    promise.catch(() => loads.delete(name))
    return promise
  }

  async function dependencies() {
    await load('scheduling-auth.js', () => typeof global.__tsSchedulingAuthFetch === 'function')
    await load('paid-call-brand-payment.js', () => !!global.StartersPaidCallBrandPayment)
    await load('free-call-booking.js', () => !!(global.StartersFreeCallBooking && global.StartersFreeCallBooking.selectBookableConfigurations))
  }

  function preparePage() {
    const doc = global.document
    if (!doc) return
    doc.querySelectorAll('[booking-button-wrapper]').forEach(wrapper => {
      wrapper.setAttribute('data-messages-call-hidden', '')
      wrapper.querySelectorAll('[data-modal-trigger="popup-booking-main"]').forEach(cta => {
        cta.setAttribute('data-messages-call-trigger', '')
        cta.removeAttribute('data-modal-trigger')
      })
    })
    const style = doc.createElement('style')
    style.textContent = '[booking-button-wrapper][data-messages-call-hidden]{display:none!important}[data-messages-call-trigger] button[aria-disabled=true]{opacity:.55;cursor:help}[data-booking-pass-through],[data-booking-pass-through] *{visibility:hidden!important}[data-modal-target="popup-booking"]:not([data-booking-entry="chooser"]) [data-booking-back]{display:none!important}'
    doc.head.appendChild(style)
  }

  function install(options) {
    const { inbox, member, identity } = options
    const doc = global.document
    const wrapper = doc.querySelector('[booking-button-wrapper]')
    const trigger = wrapper && wrapper.querySelector('[data-messages-call-trigger]')
    const button = trigger && trigger.querySelector('button')
    if (!wrapper || !trigger || !button || !isBrand(member) || typeof inbox.onConversationSelected !== 'function') return null
    button.setAttribute('aria-haspopup', 'dialog')
    button.setAttribute('aria-label', 'Schedule a call')
    // The native wrapper was gated to paid plans. The authenticated role check
    // owns both Brand Free and Brand Paid; Starter never enters this branch.
    wrapper.removeAttribute('data-ms-content')
    const hint = doc.createElement('div')
    hint.id = 'messages-call-availability-hint'
    hint.setAttribute('role', 'tooltip')
    hint.textContent = 'This Starter isn’t accepting calls right now.'
    hint.style.cssText = 'display:none;box-sizing:border-box;position:fixed;z-index:1000;background:#fff;color:#20241f;border:1px solid #ccc;border-radius:4px;padding:12px;max-width:280px;font-size:14px;line-height:1.4;box-shadow:0 4px 16px #0002'
    doc.body.appendChild(hint)
    function hideHint() { hint.style.display = 'none' }
    function revealHint() {
      if (button.getAttribute('aria-disabled') !== 'true') return
      hint.style.display = 'block'
      const rect = button.getBoundingClientRect()
      const width = global.innerWidth || doc.documentElement.clientWidth
      const height = global.innerHeight || doc.documentElement.clientHeight
      hint.style.width = Math.max(0, Math.min(280, width - 24)) + 'px'
      const box = hint.getBoundingClientRect()
      hint.style.left = Math.max(12, Math.min(rect.left, width - box.width - 12)) + 'px'
      hint.style.top = Math.max(12, rect.bottom + box.height + 8 <= height - 12 ? rect.bottom + 8 : rect.top - box.height - 8) + 'px'
    }
    let hovered = false
    let focused = false
    button.addEventListener('mouseenter', () => { hovered = true; revealHint() })
    button.addEventListener('mouseleave', () => { hovered = false; if (!focused) hideHint() })
    button.addEventListener('focus', () => { focused = true; revealHint() })
    button.addEventListener('blur', () => { focused = false; if (!hovered) hideHint() })
    button.addEventListener('keydown', event => { if (event.key === 'Escape') hideHint() })
    doc.addEventListener('pointerdown', event => { if (!trigger.contains(event.target) && !hint.contains(event.target)) hideHint() })
    global.addEventListener('resize', hideHint)
    global.addEventListener('scroll', hideHint, true)
    const chooser = doc.querySelector('[popup-booking-main]')
    const popup = doc.querySelector('[popup-booking]')
    const rows = Array.from(doc.querySelectorAll('[call-type-item] [booking-popup-open][data-type]'))
    const registry = () => global.lumos && global.lumos.modal && global.lumos.modal.list
    function closeDialogs() {
      for (const name of ['popup-booking-main', 'popup-booking', 'popup-stripe-card']) {
        const entry = registry() && registry()[name]
        if (entry && entry.el && entry.el.open) entry.close()
      }
      if (popup && global.StartersBookingSurfaceLifecycle) global.StartersBookingSurfaceLifecycle.reset(popup)
    }
    function clear() {
      wrapper.setAttribute('data-messages-call-hidden', '')
      button.disabled = false
      button.removeAttribute('aria-disabled')
      button.removeAttribute('aria-describedby')
      hideHint()
      button.removeAttribute('data-conversation-id')
      closeDialogs()
      rows.forEach(cta => {
        cta.onclick = null
        cta.setAttribute('data-config', '')
        cta.removeAttribute('data-free-call-v3')
        cta.removeAttribute('data-paid-call-v3')
        const row = cta.closest('[call-type-item]')
        if (row) row.style.display = 'none'
      })
    }
    async function discover(target) {
      await dependencies()
      if (!chooser || !popup || !registry() || !registry()['popup-booking-main']) return null
      const api = global.StartersFreeCallBooking
      const slug = await identity.prefetch(target.memberId)
      if (!slug) return null
      let starter
      try {
        starter = await api.authenticatedRequest(api.STARTER_PATH, 'POST', { member_id: target.memberId })
      } catch (error) {
        // The booking endpoint returns 404 before its Starter lookup when no
        // calendar exists. A resolved published profile plus that precise
        // response confirms unavailable calls; outages remain unknown.
        if (error.status === 404 && error.data && error.data.message === 'Bookable Starter calendar not found') {
          return { slug, configs: [] }
        }
        throw error
      }
      if (!starter || !Number.isInteger(Number(starter.id)) || Number(starter.id) <= 0) return null
      const [records, response] = await Promise.all([
        starter.nylas_grant_id ? api.authenticatedRequest(api.CONFIGS_PATH, 'POST', { grant_id: starter.nylas_grant_id }) : Promise.resolve([]),
        global.fetch(PUBLIC_CALLS + '?starter_id=' + encodeURIComponent(starter.id), { cache: 'no-store' }),
      ])
      if (!response.ok || !Array.isArray(records)) return null
      const dto = await response.json()
      if (!dto || Number(dto.starter_id) !== Number(starter.id) || dto.slug !== slug) return null
      const items = dto.items
      if (!Array.isArray(items)) return null
      const ready = new Set(items.filter(item => item.public_available === true).map(item => item.type))
      const configs = api.selectBookableConfigurations(records).filter(c => ready.has(c.is_paid ? 'paid' : 'free'))
      return { starter, slug, configs }
    }
    const controller = createController({
      member, clear, discover,
      unavailable(target) {
        button.setAttribute('data-conversation-id', target.conversationId)
        button.setAttribute('aria-disabled', 'true')
        button.setAttribute('aria-describedby', hint.id)
        wrapper.removeAttribute('data-messages-call-hidden')
        wrapper.style.display = 'flex'
      },
      warn: () => console.warn('[messages-calls] Call availability could not be confirmed'),
      show(target) {
        button.setAttribute('data-conversation-id', target.conversationId)
        wrapper.removeAttribute('data-messages-call-hidden')
        wrapper.style.display = 'flex'
      },
      async open(target, isCurrent, exact) {
        if (!chooser || !popup || !registry() || !registry()['popup-booking-main']) return false
        const installed = []
        rows.forEach(cta => {
          const type = cta.getAttribute('data-type')
          const config = target.configs.find(c => (c.is_paid ? 'paid' : 'free') === type)
          cta.setAttribute('data-config', config ? config.config_id : '')
          cta.closest('[call-type-item]').style.display = 'none'
          cta.onclick = null
        })
        for (const config of target.configs) {
          const settings = {
            config, grantId: target.starter.nylas_grant_id, starterSlug: target.slug,
            starterMemberstackId: target.memberId,
            brandName: [member.customFields && member.customFields['free-user'], member.customFields && member.customFields['last-name']].filter(Boolean).join(' '),
            brandEmail: member.auth && member.auth.email,
            starterEmail: target.starter.nylas_grant_email,
            starterName: target.starterName,
          }
          const slot = exact ? exact.slots.get(String(config.config_id)) : null
          if (slot) {
            const payment = global.StartersPaidCallBrandPayment
            const mount = exactCalendar(payment.mountPaidCalendar, slot, popup, exact.booked)
            if (config.is_paid) settings.mountCalendar = mount
            else settings.bookingApi = { ...payment, mountPaidCalendar: mount }
          }
          const success = config.is_paid
            ? global.StartersPaidCallBrandPayment.installPaidBookingController(settings)
            : global.StartersFreeCallBooking.installFreeBookingController(settings)
          if (success === true) {
            const type = config.is_paid ? 'paid' : 'free'
            installed.push(type)
            const cta = rows.find(row => row.getAttribute('data-type') === type)
            const nearest = cta && cta.closest('[call-type-item]').querySelector('[next-available-slot]')
            if (nearest && slot) nearest.textContent = global.StartersFreeCallBooking.nextSlotText(slot.start / 1000)
            else if (nearest) {
              nearest.textContent = 'Loading...'
              global.StartersFreeCallBooking.getNearestSlot(settings.grantId, config.config_id).then(slot => {
                if (isCurrent() && cta.getAttribute('data-config') === config.config_id) {
                  nearest.textContent = slot ? global.StartersFreeCallBooking.nextSlotText(slot) : 'No available slots'
                }
              }).catch(() => {
                if (isCurrent() && cta.getAttribute('data-config') === config.config_id) nearest.textContent = 'Could not load availability'
              })
            }
          }
        }
        if (!isCurrent() || !installed.length) { clear(); return false }
        rows.forEach(cta => {
          const active = installed.includes(cta.getAttribute('data-type'))
          cta.closest('[call-type-item]').style.display = active ? 'block' : 'none'
        })
        const direct = installed.length === 1
        popup.setAttribute('data-booking-entry', direct ? 'direct' : 'chooser')
        if (direct) chooser.setAttribute('data-booking-pass-through', '')
        registry()['popup-booking-main'].open()
        if (direct) {
          global.setTimeout(() => {
            if (isCurrent()) rows.find(cta => cta.getAttribute('data-type') === installed[0]).click()
          }, 0)
          global.setTimeout(() => chooser.removeAttribute('data-booking-pass-through'), 500)
        }
        return true
      },
    })
    button.addEventListener('click', async event => {
      if (button.getAttribute('aria-disabled') === 'true') {
        event.preventDefault()
        event.stopPropagation()
        revealHint()
        return
      }
      button.disabled = true
      await controller.open()
      button.disabled = false
    })
    inbox.onConversationSelected(controller.select)
    return controller
  }

  const api = { isBrand, selection, createController, install }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else {
    global.StartersMessagesCalls = api
    preparePage()
  }
})(typeof window !== 'undefined' ? window : globalThis)
