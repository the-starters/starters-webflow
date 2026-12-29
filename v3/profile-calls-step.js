(function (global) {
  'use strict'

  const selector = (kind, value) => '[data-calls-step-' + kind + '="' + value + '"]'
  const rootSelector = '[data-calls-step="root"]'
  const standalonePath = '/build-profile-form-test'
  // Onboarding v2 (JP 2026-11-09): the calendar step on the staff-only onboarding page.
  const onboardingPaths = new Set(['/starter-onboarding-v2', '/starter-onboarding-v2-wip'])
  // Build Profile (Jai 2026-11-12: availability is set in Build Profile, not
  // onboarding): the calls root inside a Build Profile form step (no context,
  // or context "build-profile") asks for hours, Google, the call switches and
  // Stripe. JP 2026-11-16: Stripe moved from onboarding to Build Profile and is
  // required for every Starter (Paid on or off); Continue needs Stripe started
  // and submitted ('pending' or 'ready'). v3/onboarding-v2-stripe.js drives the
  // card and reports through setStatus({ stripe }).
  const consultPaths = new Set(['/build-profile/consult-test', '/build-profile/consult'])
  const buildProfilePaths = new Set(['/build-profile/full-profile-test', '/build-profile/consult-test', '/build-profile/full-profile', '/build-profile/consult'])
  const DESCRIPTION_MAX = 140
  // Edit Profile v2 Calls: the staff draft and, after go-live, the live page (JP 2026-12-07).
  const editPaths = new Set(['/starter-edit-profile-test', '/starter-edit-profile'])
  const routes = new Set([...editPaths, standalonePath, ...buildProfilePaths, ...onboardingPaths])

  // Staff-only on production until launch (JP 2026-11-09): a production host
  // boots only when the page also loads the fail-closed staff preview guard
  // (docs/wiring/STAFF-PREVIEW-GUARD-WIRING.md) or carries the release marker.
  // Staging keeps its exact routes.
  function bootAllowed(global, paths) {
    const location = global.location
    if (!paths.has(location.pathname.replace(/\/$/, ''))) return false
    if (location.origin === 'https://the-starters-3-0.webflow.io') return true
    if (location.origin !== 'https://www.thestarters.com' && location.origin !== 'https://thestarters.com') return false
    const query = global.document && global.document.querySelector
    // Go-live (JP 2026-12-07): a page with the release marker boots for every
    // Starter. Without the marker, production stays staff-only.
    return Boolean(query && (global.document.querySelector('script[src*="/v3/staff-preview-guard.js"]') ||
      global.document.querySelector('meta[name="starters-calls-release"][content="live"]')))
  }

  // Paid call field rules. They match v3/build-profile/submit-writer.js
  // (whole dollars 1 to 1000; a title of 3 to 140 characters, blank = default).
  const PRICE_MIN = 1
  const PRICE_MAX = 1000
  const TITLE_MIN = 3
  function priceMessage(value) {
    const raw = String(value ?? '').trim()
    if (!raw) return 'Add a price for the consulting call.'
    if (/^\d+\.\d*$|^\.\d+$/.test(raw)) return 'Use whole dollars, with no cents (for example 100).'
    if (!/^\d+$/.test(raw)) return 'Use numbers only for the price (for example 100).'
    const number = Number(raw)
    if (number < PRICE_MIN || number > PRICE_MAX) return 'Use a price from $1 to $1,000.'
    return ''
  }
  function titleMessage(value) {
    const length = String(value ?? '').trim().length
    if (length === 0) return ''
    return length < TITLE_MIN || length > DESCRIPTION_MAX ? 'Use a call title of 3 to 140 characters.' : ''
  }

  function minutes(value) {
    const match = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(value)
    if (!match || +match[1] < 1 || +match[1] > 12 || +match[2] > 59) return NaN
    return (+match[1] % 12 + (match[3] === 'PM' ? 12 : 0)) * 60 + +match[2]
  }

  // Saved hours use 24 h "HH:MM" (onboarding-calendar.js toItems); the editor
  // shows "9:00 AM". Returns '' for anything else; an editor value passes through.
  function to12h(value) {
    const text = String(value || '').trim()
    if (minutes(text) >= 0) return text
    const match = /^(\d{1,2}):(\d{2})$/.exec(text)
    if (!match || +match[1] > 23 || +match[2] > 59) return ''
    const hour = +match[1]
    return (hour % 12 || 12) + ':' + match[2] + (hour < 12 ? ' AM' : ' PM')
  }

  // Additional days blocks. Jai 2026-12-02 ("to make it consistent, ideally,
  // yes"): more than one block, like hour windows. `extras` is the list; a
  // single legacy `extra` (null or one block) is still read, for stored drafts.
  function extrasOf(hours) {
    if (Array.isArray(hours.extras)) return hours.extras
    return hours.extra ? [hours.extra] : []
  }

  function validateHours(hours) {
    const extras = extrasOf(hours)
    if (!hours.days.length || extras.some((block) => !block.days.length)) return 'Pick at least one day.'
    const windows = hours.windows.map(({ start, end }) => [minutes(start), minutes(end)])
    const extraTimes = extras.map((block) => [minutes(block.start), minutes(block.end)])
    if ([...windows, ...extraTimes].some(([start, end]) => !(end > start))) {
      return 'A window has to end after it starts.'
    }
    windows.sort((a, b) => a[0] - b[0])
    if (windows.some(([start], index) => index > 0 && start < windows[index - 1][1])) {
      return 'These windows overlap. Adjust one so they don’t.'
    }
    return ''
  }

  function mount(root) {
    const get = (kind, value) => root.querySelector(selector(kind, value))
    const days = get('element', 'days')
    const extraDays = get('element', 'extra-days')
    const windows = get('element', 'windows')
    const extra = get('element', 'extra')
    const timezone = get('input', 'timezone')
    const clock = get('output', 'timezone-now')
    const error = get('element', 'error')
    const availability = get('element', 'availability')
    const calendar = get('element', 'calendar')
    const stripe = root.querySelector('[data-stripe-connect-element="root"]')
    const services = [...root.querySelectorAll('[data-call-settings-service]')]
    const enabledSelector = '[data-call-settings-input="enabled"]'
    const rowSelector = selector('element', 'window')
    const source = windows?.querySelector(rowSelector)
    const path = root.ownerDocument.defaultView?.location.pathname.replace(/\/$/, '')
    const context = root.getAttribute('data-calls-step-context')
    // Build Profile mode needs no marker (2026-11-12: a NEW attribute written
    // through the Webflow Data API does not reach the published page, and on
    // full-profile the root sits inside the shared Calls Form component). On a
    // Build Profile page, a root with no context (or the build-profile marker)
    // inside a multistep [data-form="step"] is the Build Profile step.
    const buildProfile = buildProfilePaths.has(path) && (context === 'build-profile' || context === null)
      && Boolean(root.closest('[data-form="step"]'))
    const step = buildProfile ? root.closest('[data-form="step"]') : root.closest('[data-form="step"][data-index="6"]')
    const edit = editPaths.has(path)
    const standalone = path === standalonePath
    const onboarding = onboardingPaths.has(path) && context === 'onboarding'
    if (context === 'build-profile' && (!buildProfile || !step)) return null
    if (!onboarding && !buildProfile && (edit ? context !== 'edit' : !step && !standalone)) return null
    if (!days || !extraDays || !source || !extra || !timezone || !clock || !error) return null

    const doc = root.ownerDocument
    // Kaeser 2026-12-01: when the main hours already use all 7 days, Additional
    // days has nothing to pick. Say why, next to the Additional days control,
    // in the same muted style as the time zone line.
    const allDaysNote = doc.createElement('p')
    allDaysNote.setAttribute('data-calls-step-output', 'extra-note')
    allDaysNote.setAttribute('role', 'status')
    if (clock.getAttribute('class')) allDaysNote.setAttribute('class', clock.getAttribute('class'))
    const allDaysText = 'All 7 days are in your hours above. To set different hours for a day, remove that day above first.'
    const allDaysOpenText = 'All 7 days are in your hours above, so Additional days has no day left. Remove a day above, or remove Additional days.'
    const noDayLeftText = 'Every day already has hours. To add more Additional days, remove a day above or from an Additional days block first.'
    allDaysNote.textContent = allDaysText
    allDaysNote.hidden = true
    allDaysNote.style.display = 'none'
    const noteAnchor = get('action', 'add-extra') || extra
    if (typeof noteAnchor.after === 'function') noteAnchor.after(allDaysNote)
    else noteAnchor.parentElement?.appendChild(allDaysNote)
    const allDaysTaken = () => new Set([...selected(days), ...blocks().flatMap((block) => selected(blockDays(block)))]).size >= 7
    if (standalone) {
      root.closest('form')?.addEventListener('submit', (event) => {
        event.preventDefault()
        event.stopImmediatePropagation()
      }, true)
    }
    const consult = path === '/build-profile/consult-test'
    const paid = services.find((service) => service.getAttribute('data-call-settings-service') === 'paid')
    const paidToggle = paid?.querySelector(enabledSelector)
    const price = paid?.querySelector('[data-call-settings-input="price"]')
    const paidDescription = paid?.querySelector('[data-call-settings-input="title"]')
    // Consult (Figma 30 Oct "Consult = paid call required, intro optional"; JP
    // 2026-11-16 "require it"): the Consult instance of the Calls Form shows the
    // paid row with a Required tag and no switch. With no switch the form sends
    // no paid-consulting-calls value, so the submit writer would drop the paid
    // call. Add that value here and require a valid price on Next.
    const paidRequired = buildProfile && consultPaths.has(path) && Boolean(paid) && !paidToggle
    if (paidRequired && !paid.querySelector('[name="paid-consulting-calls"]')) {
      const choice = doc.createElement('input')
      choice.setAttribute('type', 'hidden')
      choice.setAttribute('name', 'paid-consulting-calls')
      choice.setAttribute('value', 'yes')
      choice.value = 'yes'
      paid.appendChild(choice)
    }
    // Kaeser 2026-12-29: Consult needs the paid call (same rule as above), but
    // Edit Profile has no Consult address. The profile type comes from the
    // page's saved profile (window.activeProfile, set by the profile loader;
    // last_update is null until the saved profile is there). The page hides
    // the Consult switch ([data-group-hide="consult"]), so without this rule a
    // Consult Starter with no paid call had no way to turn it on.
    const pageView = root.ownerDocument.defaultView
    const consultProfile = () => {
      const profile = edit && pageView ? pageView.activeProfile : null
      return Boolean(profile) && profile.last_update !== null && profile.last_update !== undefined && profile.type === 'consult'
    }
    const requiredTag = get('element', 'required-tag')
    // Kaeser 2026-11-18: a Webflow custom switch draws on/off only from
    // `w--redirected-checked` on its sibling `.w-checkbox-input`, and Webflow
    // flips that class on each change event without reading `checked`. A
    // script that sets `checked` must set the class too, or the switch looks
    // the opposite of its state and the next click inverts the setting.
    function setSwitch(input, on) {
      if (!input) return
      input.checked = Boolean(on)
      const visual = input.closest('label')?.querySelector('.w-checkbox-input')
      if (visual) visual.classList.toggle('w--redirected-checked', Boolean(on))
    }

    // Kaeser 2026-11-18: step 6 scrolls inside a fixed-height card with no
    // visible scrollbar, so content that appears below the fold looks lost.
    function reveal(target) {
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }
    }

    let continueError
    const status = { calendar: 'disconnected', email: '', stripe: 'disconnected', hoursSaved: false }
    const calendarBody = get('output', 'calendar-body')
    const calendarTitle = get('output', 'calendar-title')
    const defaultCalendarBody = calendarBody?.textContent
    const rows = () => [...windows.querySelectorAll(rowSelector)]
    const selected = (group) => [...group.querySelectorAll('[data-day][aria-pressed="true"]')].map((day) => Number(day.dataset.day))
    const value = (scope, key) => scope.querySelector(selector('input', key)).value
    // Block 1 is the authored [data-calls-step-element="extra"] (hidden when
    // there is no block). Blocks 2..n are copies of it, marked with
    // data-calls-step-extra-copy and placed after the last block.
    const copySelector = '[data-calls-step-extra-copy]'
    const copies = () => [...root.querySelectorAll(copySelector)]
    const blocks = () => [...(extra.hidden ? [] : [extra]), ...copies()]
    const blockDays = (block) => block === extra ? extraDays : block.querySelector(selector('element', 'extra-days'))
    const readBlock = (block) => ({
      days: selected(blockDays(block)),
      start: value(block, 'extra-start'),
      end: value(block, 'extra-end'),
    })
    const read = () => ({
      timezone: timezone.value,
      days: selected(days),
      windows: rows().map((row) => ({ start: value(row, 'window-start'), end: value(row, 'window-end') })),
      extras: blocks().map(readBlock),
    })

    function addOption(select, value) {
      const option = doc.createElement('option')
      option.value = value
      option.textContent = value
      select.appendChild(option)
    }

    function fillTimes(select, fallback) {
      const previous = minutes(select.value) >= 0 ? select.value : fallback
      select.replaceChildren()
      for (let i = 0; i < 48; i++) {
        const hour = Math.floor(i / 2)
        addOption(select, (hour % 12 || 12) + (i % 2 ? ':30 ' : ':00 ') + (hour < 12 ? 'AM' : 'PM'))
      }
      if (previous && ![...select.options].some((option) => option.value === previous)) addOption(select, previous)
      if (previous) select.value = previous
    }

    const defaults = {
      'window-start': '9:00 AM', 'window-end': '6:00 PM',
      'extra-start': '9:00 AM', 'extra-end': '1:00 PM',
    }
    const timeFields = Object.entries(defaults).map(([key, fallback]) => [get('input', key), fallback])
    if (timeFields.some(([field]) => !field)) return null
    for (const [field, fallback] of timeFields) fillTimes(field, fallback)
    const template = source.cloneNode(true)
    for (const field of template.querySelectorAll('[id]')) field.removeAttribute('id')
    const endChoices = new Set([...template.querySelector(selector('input', 'window-end')).options]
      .map((option) => option.value))
    const timeChoices = [...template.querySelector(selector('input', 'window-start')).options]
      .map((option) => option.value)
      .filter((value) => endChoices.has(value))
      .sort((a, b) => minutes(a) - minutes(b))

    function addWindow() {
      const occupied = read().windows.map(({ start, end }) => [minutes(start), minutes(end)])
      const latestEnd = Math.max(...occupied.map(([, end]) => end))
      const choices = timeChoices.map((start, index) => [start, timeChoices[index + 1]])
        .filter(([start, end]) => end && occupied.every(([from, to]) =>
          minutes(end) <= from || minutes(start) >= to))
      const next = choices.find(([start]) => minutes(start) >= latestEnd) || choices[0]
      if (!next) {
        error.textContent = 'No room for another window. Adjust an existing window first.'
        return false
      }
      const row = template.cloneNode(true)
      row.querySelector(selector('input', 'window-start')).value = next[0]
      row.querySelector(selector('input', 'window-end')).value = next[1]
      windows.appendChild(row)
      return true
    }
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone
    const authored = timezone.value
    const zones = new Set([detected, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') || [])])
    for (const zone of zones) {
      if (zone && ![...timezone.options].some((option) => option.value === zone)) addOption(timezone, zone)
    }
    // JP 2026-12-01 (Kaeser): start from the visitor's own time zone. The
    // authored select holds one placeholder option (Manila), which made every
    // new Starter default to Manila. A saved time zone still wins in load().
    timezone.value = detected && zones.has(detected) ? detected : authored

    if (!extraDays.querySelector('[data-day]')) {
      for (const day of days.querySelectorAll('[data-day]')) {
        const clone = day.cloneNode(true)
        clone.setAttribute('aria-pressed', 'false')
        extraDays.appendChild(clone)
      }
    }
    // Copies need their own day buttons, so they work only when the day group
    // is inside the block (true on every published page, 2026-12-02).
    const canCopy = extra.contains(extraDays)
    const blockTemplate = extra.cloneNode(true)
    for (const field of blockTemplate.querySelectorAll('[id]')) field.removeAttribute('id')
    blockTemplate.removeAttribute('id')
    blockTemplate.setAttribute('data-calls-step-extra-copy', '')

    function fillBlock(block, state) {
      pressDays(blockDays(block), state.days)
      setTime(block.querySelector(selector('input', 'extra-start')), state.start || defaults['extra-start'])
      setTime(block.querySelector(selector('input', 'extra-end')), state.end || defaults['extra-end'])
    }

    function addCopy(state) {
      const copy = blockTemplate.cloneNode(true)
      copy.hidden = false
      copy.style.display = ''
      const last = blocks().pop() || extra
      if (typeof last.after === 'function') last.after(copy)
      else last.parentElement.appendChild(copy)
      fillBlock(copy, state)
      return copy
    }

    // Show exactly these blocks: block 1 in the authored element, the rest in copies.
    function renderBlocks(list) {
      for (const copy of copies()) copy.remove()
      extra.hidden = !list.length
      if (list.length) fillBlock(extra, list[0])
      else pressDays(extraDays, [])
      if (canCopy) for (const state of list.slice(1)) addCopy(state)
    }

    function refreshClock() {
      try {
        const now = new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, hour: 'numeric', minute: '2-digit' })
        clock.textContent = 'It’s ' + now.format(new Date()) + ' there now.'
      } catch {
        clock.textContent = ''
      }
    }

    function setTag(name, label, tone) {
      const tag = get('output', name)
      if (!tag) return
      tag.textContent = label
      if (tone) tag.setAttribute('data-tone', tone)
      else tag.removeAttribute('data-tone')
    }

    function renderStatus() {
      const connected = status.calendar === 'connected'
      const connecting = status.calendar === 'connecting'
      setTag('calendar-tag', connected ? 'Connected' : connecting ? 'Connecting…' : 'Not connected', connected ? 'ok' : '')
      if (calendarTitle) {
        const account = status.email ? ' (' + status.email + ')' : ''
        calendarTitle.textContent = connected ? 'Google Calendar connected' + account : 'Connect your Google Calendar (Optional)'
      }
      if (calendarBody) calendarBody.textContent = connected
        ? 'Booked calls show up here. Brands can’t book times you’re already busy.'
        : defaultCalendarBody
      const connectingLine = get('element', 'calendar-connecting')
      const connectedActions = get('element', 'calendar-connected')
      const connect = get('action', 'connect-google')
      const connectButton = connect?.matches('button') ? connect : connect?.querySelector('button')
      if (connectingLine) connectingLine.hidden = !connecting
      if (connectedActions) connectedActions.hidden = !connected
      if (connect) connect.hidden = connected
      if (connectButton) connectButton.disabled = connecting

      const stripeLabels = { opened: 'Waiting for Stripe', pending: 'Verifying', ready: 'Connected' }
      setTag('stripe-tag', stripeLabels[status.stripe] || 'Not connected', status.stripe === 'ready' ? 'ok' : '')
      const intro = root.querySelector('[data-call-settings-service="free"]')?.querySelector(enabledSelector)
      const liveTag = get('output', 'live-tag')
      const live = Boolean(intro?.checked && status.hoursSaved && !validateHours(read()))
      if (liveTag) liveTag.hidden = !intro?.checked
      setTag('live-tag', live ? 'Live' : 'Not live yet', live ? 'ok' : 'slate')
    }

    // Kaeser 2026-11-26 ("the free call stays on but I can't open it"): the
    // field wrappers inside each panel still carry the legacy
    // [free-call-group] / [paid-call-group] attributes. Older page scripts
    // (starter-edit-profile.js, the Build Profile inline toggle) set
    // style.display = 'none' on them when the call looked off at their boot and
    // only show them again on a change event. Saved data loaded later sets the
    // switch without a change event, so the panel opened with its fields still
    // hidden. The panel is the one owner of what shows: an open panel always
    // shows its fields, also when an old script hides them afterwards.
    const legacyGroupSelectors = ['[free-call-group]', '[paid-call-group]']
    function showLegacyGroups(panel) {
      for (const selector of legacyGroupSelectors) {
        for (const group of panel.querySelectorAll(selector)) {
          if (group.style.display === 'none') group.style.display = ''
        }
      }
    }
    const view = root.ownerDocument.defaultView
    if (view && typeof view.MutationObserver === 'function') {
      new view.MutationObserver((records) => {
        for (const record of records) {
          const panel = record.target.closest?.('[data-call-settings-element="panel"]')
          if (panel && !panel.hidden && legacyGroupSelectors.some((selector) => record.target.matches?.(selector))) showLegacyGroups(panel)
        }
      }).observe(root, { subtree: true, attributes: true, attributeFilter: ['style'] })
    }

    function refresh() {
      if (continueError) continueError.textContent = ''
      let anyEnabled = false
      let paidEnabled = false
      for (const service of services) {
        // Onboarding asks for hours and calendar only: Build Profile already
        // recorded the call choices.
        if (onboarding) {
          service.hidden = true
          continue
        }
        const enabled = service.querySelector(enabledSelector)
        const panel = service.querySelector('[data-call-settings-element="panel"]')
        if (!enabled || !panel) continue
        if (((consult && !buildProfile) || consultProfile()) && enabled === paidToggle) {
          if (!enabled.checked) setSwitch(enabled, true)
          enabled.disabled = true
          // An older page script turns these fields off while the switch is off.
          for (const input of [price, paidDescription]) if (input && input.disabled) input.disabled = false
        }
        panel.hidden = !enabled.checked
        if (enabled.checked) showLegacyGroups(panel)
        anyEnabled ||= enabled.checked
        if (service.getAttribute('data-call-settings-service') === 'paid') paidEnabled = enabled.checked
      }
      if (edit && requiredTag) requiredTag.hidden = !consultProfile()
      // Hours and calendar are required in onboarding and Build Profile, so they
      // show even when no call type is on.
      const hoursRequired = onboarding || buildProfile
      if (availability) availability.hidden = !(anyEnabled || hoursRequired)
      if (calendar) calendar.hidden = !(anyEnabled || hoursRequired)
      // Build Profile always shows Stripe (required); onboarding never does.
      if (stripe) stripe.hidden = buildProfile ? false : onboarding || !paidEnabled
      // A day belongs to one place only: the main hours or one Additional
      // days block. A block's day is off when the main hours or another block
      // has it.
      const taken = new Set(selected(days))
      const list = blocks()
      const used = new Set(taken)
      for (const block of list) {
        const others = new Set(taken)
        for (const other of list) if (other !== block) for (const n of selected(blockDays(other))) others.add(n)
        for (const day of blockDays(block).querySelectorAll('[data-day]')) {
          day.disabled = others.has(Number(day.dataset.day))
          if (day.disabled) day.setAttribute('aria-pressed', 'false')
        }
        for (const n of selected(blockDays(block))) used.add(n)
      }
      list.forEach((block, index) => {
        const group = blockDays(block)
        group.setAttribute('aria-label', 'Additional days ' + (index + 1))
        const remove = block.querySelector(selector('action', 'remove-extra'))
        if (remove) remove.setAttribute('aria-label', 'Remove additional days ' + (index + 1))
      })
      rows().forEach((row, index, list) => {
        row.querySelector(selector('input', 'window-start')).setAttribute('aria-label', 'Window ' + (index + 1) + ' starts')
        row.querySelector(selector('input', 'window-end')).setAttribute('aria-label', 'Window ' + (index + 1) + ' ends')
        const remove = row.querySelector(selector('action', 'remove-window'))
        remove.hidden = false
        remove.disabled = list.length === 1
        remove.style.cursor = remove.disabled ? 'not-allowed' : ''
        remove.setAttribute('aria-label', 'Remove window ' + (index + 1))
      })
      const addExtra = get('action', 'add-extra')
      // The add control stays visible while blocks are open (like Add window),
      // except where a page cannot hold more than one block.
      if (addExtra) addExtra.hidden = canCopy ? false : !extra.hidden
      const mainFull = taken.size >= 7
      const full = used.size >= 7
      if (addExtra) {
        addExtra.disabled = full
        addExtra.setAttribute('aria-disabled', String(full))
        // 2026-12-02: on Edit Profile the control is a display:contents wrapper,
        // so styles on it do not show. Dim the visible button component
        // ([data-button-style]) and its inner native button instead.
        const look = addExtra.matches?.('[data-button-style]') ? addExtra : addExtra.querySelector('[data-button-style]') || addExtra
        look.style.cursor = full ? 'not-allowed' : ''
        look.style.opacity = full ? '0.5' : ''
        const native = addExtra.querySelector('button')
        if (native) {
          native.disabled = full
          native.setAttribute('aria-disabled', String(full))
        }
      }
      // hidden plus an inline display: the copied class may set display itself.
      allDaysNote.hidden = !full
      allDaysNote.style.display = full ? '' : 'none'
      allDaysNote.textContent = !mainFull ? noDayLeftText : list.length ? allDaysOpenText : allDaysText
      error.textContent = validateHours(read())
      refreshClock()
      renderStatus()
    }

    // Jai 2026-12-09: a bad paid title or price showed only a general error at
    // the final submit. Check both fields here, on the field and on Continue,
    // with the same rules as v3/build-profile/submit-writer.js.
    const paidOn = () => Boolean(paidToggle?.checked || paidRequired)
    function paidPriceError() {
      return paidOn() && price ? priceMessage(price.value) : ''
    }
    function paidTitleError() {
      return paidOn() && paidDescription ? titleMessage(paidDescription.value) : ''
    }
    // The authored inputs sit inside a wrapper (the $ icon, the character
    // count), so a message goes at the end of the field group, below the
    // helper text, and not inside the wrapper.
    const fieldHost = (field) => field.closest('[paid-call-group]') || field.parentElement || root
    const fieldMessages = new Map()
    function fieldMessage(field) {
      if (!fieldMessages.has(field)) {
        const node = doc.createElement('p')
        node.setAttribute('aria-live', 'polite')
        node.setAttribute('data-calls-step-output', 'field-error')
        node.setAttribute('data-calls-step-field', field === price ? 'price' : 'title')
        node.setAttribute('id', `calls-step-${field === price ? 'price' : 'title'}-error`)
        if (error.getAttribute('class')) node.setAttribute('class', error.getAttribute('class'))
        fieldHost(field).appendChild(node)
        fieldMessages.set(field, node)
      }
      return fieldMessages.get(field)
    }
    // Link the field to its message, keeping any ids already there. The page's
    // wf-validate.js can replace aria-describedby, so this runs on each show.
    function linkFieldMessage(field) {
      const id = fieldMessages.get(field).getAttribute('id')
      const described = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
      if (!described.includes(id)) field.setAttribute('aria-describedby', [...described, id].join(' '))
    }
    function fieldCheck(field) {
      return field === price ? paidPriceError() : paidTitleError()
    }
    // Show the message for one field. A field that is now valid clears it.
    function showFieldMessage(field) {
      const message = fieldCheck(field)
      if (!message && !fieldMessages.has(field)) return ''
      const node = fieldMessage(field)
      node.textContent = message
      node.hidden = !message
      field.setAttribute('aria-invalid', String(Boolean(message)))
      if (message) linkFieldMessage(field)
      return message
    }
    if (price && !edit && !onboarding) price.setAttribute('inputmode', 'numeric')

    // Kaeser 2026-11-26: a Stripe account that is already linked to another
    // Starter is refused (JP 2026-11-23, one Stripe account per Starter), but
    // Build Profile only went back to "Connect Stripe". Same copy as the
    // dashboard card (v3/starter-dashboard-stripe-connect.js).
    const stripeConflictMessage = 'This Stripe account is already linked to another Starter profile. Use a different Stripe account or contact The Starters.'
    const stripeMessages = ['Connect Stripe to continue.', 'Finish setting up Stripe to continue.', stripeConflictMessage]

    function stripeError() {
      if (status.stripe === 'pending' || status.stripe === 'ready') return ''
      if (status.stripeReason === 'account_owner_conflict') return stripeConflictMessage
      return status.stripe === 'opened' ? stripeMessages[1] : stripeMessages[0]
    }

    const callTypeMessage = 'Turn on at least one call type to continue.'

    // Figma "Calls step · FINAL" F5 (30 Oct) + JP 2026-11-23: Build Profile also
    // needs at least one call type on. The Consult paid row has no switch and is
    // always on (paidRequired), so it counts.
    function callTypeError() {
      if (paidRequired) return ''
      return services.some((service) => service.querySelector(enabledSelector)?.checked) ? '' : callTypeMessage
    }

    function validateContinue() {
      if (onboarding) return validateHours(read())
      if (buildProfile) return validateHours(read()) || callTypeError() || paidPriceError() || paidTitleError() || stripeError()
      return callTypeError() || paidPriceError() || paidTitleError() || validateHours(read())
    }

    if (step && !edit) {
      step.addEventListener('click', (event) => {
        if (!event.target.closest('[data-form="next-btn"]')) return
        const message = validateContinue()
        if (!message) return
        event.preventDefault()
        event.stopImmediatePropagation()
        showContinueError(message)
      }, true)
    }

    function showContinueError(message) {
      if (!continueError) {
        continueError = doc.createElement('p')
        continueError.setAttribute('role', 'alert')
        continueError.setAttribute('data-calls-step-output', 'continue-error')
        if (error.getAttribute('class')) continueError.setAttribute('class', error.getAttribute('class'))
      }
      // Kaeser 2026-11-18 ("Continue does nothing"): the message used to be
      // appended after the Stripe card, below the visible part of the step.
      // Put it in the section that blocks and scroll that section into view.
      const host = stripeMessages.includes(message) && stripe
        ? stripe
        : buildProfile && message === callTypeMessage && services[0]
          ? services[0].parentElement || root
          : message === paidPriceError() && price
            ? fieldHost(price)
            : message === paidTitleError() && paidDescription
              ? fieldHost(paidDescription)
              : error.parentElement || root
      if (continueError.parentElement !== host) host.appendChild(continueError)
      continueError.textContent = message
      // The Continue message already says it; do not show the same text twice.
      const field = message === paidPriceError() ? price : message === paidTitleError() ? paidDescription : null
      if (field) {
        field.setAttribute('aria-invalid', 'true')
        if (fieldMessages.has(field)) fieldMessages.get(field).hidden = true
      }
      reveal(continueError)
    }

    root.addEventListener('click', (event) => {
      const day = event.target.closest('[data-day]')
      const inBlock = day && blocks().some((block) => blockDays(block).contains(day))
      if (day && (days.contains(day) || inBlock) && !day.disabled) {
        day.setAttribute('aria-pressed', String(day.getAttribute('aria-pressed') !== 'true'))
      } else {
        const action = event.target.closest('[data-calls-step-action]')
        switch (action?.getAttribute('data-calls-step-action')) {
          case 'add-window':
            event.preventDefault()
            if (!addWindow()) return
            break
          case 'remove-window':
            if (rows().length > 1) action.closest(rowSelector)?.remove()
            break
          case 'add-extra':
            // Kaeser 2026-12-01: with every day in the main hours there is no
            // day left for Additional days; the note says why.
            if (allDaysTaken()) { event.preventDefault(); return }
            if (extra.hidden) renderBlocks([{ days: [] }])
            else if (canCopy) addCopy({ days: [] })
            break
          case 'remove-extra': {
            const block = action.closest(selector('element', 'extra'))
            const list = blocks()
            const index = list.indexOf(block)
            if (index === -1) return
            renderBlocks(list.map(readBlock).filter((_, i) => i !== index))
            break
          }
          default: return
        }
      }
      event.preventDefault()
      status.hoursSaved = false
      refresh()
    })
    root.addEventListener('change', (event) => {
      if (availability?.contains(event.target)) status.hoursSaved = false
      refresh()
      // Kaeser 2026-11-18 ("the fields disappear"): turning the paid call on
      // opens its price fields and pushes hours, calendar and Stripe below the
      // fold. Show the fields that just opened.
      if (event.target === paidToggle && paidToggle.checked) {
        reveal(paid?.querySelector('[data-call-settings-element="panel"]'))
      }
    })
    const checkedFields = new Set()
    // The page's wf-validate.js handles the same input and focusout after the
    // step (it listens on the form) and resets aria-invalid from native
    // validity; mark the field again once it has run.
    function markAfterWfValidate(field) {
      setTimeout(() => {
        if (!fieldMessages.has(field) || fieldMessages.get(field).hidden) return
        field.setAttribute('aria-invalid', 'true')
        linkFieldMessage(field)
      }, 0)
    }
    const watched = (target) => !edit && !onboarding && target && (target === price || target === paidDescription)
    root.addEventListener('input', (event) => {
      if (!watched(event.target)) return
      if (continueError) continueError.textContent = ''
      // After the first check, the message follows each key press.
      if (checkedFields.has(event.target) || event.target.getAttribute('aria-invalid') === 'true') {
        checkedFields.add(event.target)
        showFieldMessage(event.target)
        markAfterWfValidate(event.target)
      }
    })
    // First check when the Starter leaves the field (blur does not bubble).
    root.addEventListener('focusout', (event) => {
      if (!watched(event.target)) return
      const field = event.target
      checkedFields.add(field)
      showFieldMessage(field)
      markAfterWfValidate(field)
    })
    refresh()
    // The saved profile arrives after this editor mounts. Apply the Consult
    // rule when it is there; any later refresh() applies it too.
    if (edit && pageView && typeof pageView.setTimeout === 'function') {
      const PROFILE_WAIT_MS = 30000
      const startedAt = Date.now()
      const waitForProfile = () => {
        const profile = pageView.activeProfile
        if (profile && profile.last_update !== null && profile.last_update !== undefined) {
          if (consultProfile()) refresh()
          return
        }
        if (Date.now() - startedAt < PROFILE_WAIT_MS) pageView.setTimeout(waitForProfile, 100)
      }
      waitForProfile()
    }
    const free = services.find((service) => service.getAttribute('data-call-settings-service') === 'free')
    const freeToggle = free?.querySelector(enabledSelector)
    const freeDescription = free?.querySelector('[data-call-settings-input="description"]')
    // Jai 2026-11-27: both call descriptions take 140 characters (the /hire
    // limit). The authored maxlength is 60 or 80, so set it on every page mode.
    for (const field of [freeDescription, paidDescription]) if (field) field.maxLength = DESCRIPTION_MAX

    function setTime(select, time) {
      const shown = to12h(time)
      if (!select || !shown) return
      if (![...select.options].some((option) => option.value === shown)) addOption(select, shown)
      select.value = shown
    }

    function pressDays(group, list) {
      const wanted = new Set((list || []).map(Number))
      for (const day of group.querySelectorAll('[data-day]')) {
        day.setAttribute('aria-pressed', String(wanted.has(Number(day.dataset.day))))
      }
    }

    // Fill the editor from saved data (all contexts). Hours fields are set only
    // when `state` has them, so a Starter with no saved hours keeps the authored
    // defaults. Times may be "HH:MM" (saved) or "9:00 AM". Sets no hoursSaved
    // flag: the caller sends it with setStatus() after it knows the save state.
    function load(state) {
      const next = state || {}
      if (next.timezone) {
        if (![...timezone.options].some((option) => option.value === next.timezone)) addOption(timezone, next.timezone)
        timezone.value = next.timezone
      }
      if (Array.isArray(next.days)) pressDays(days, next.days)
      if (Array.isArray(next.windows) && next.windows.length) {
        for (const row of rows()) row.remove()
        for (const window of next.windows) {
          const row = template.cloneNode(true)
          windows.appendChild(row)
          setTime(row.querySelector(selector('input', 'window-start')), window.start)
          setTime(row.querySelector(selector('input', 'window-end')), window.end)
        }
      }
      if (next.extras !== undefined || next.extra !== undefined) {
        renderBlocks(extrasOf(next).filter((block) => block && Array.isArray(block.days) && block.days.length))
      }
      if (next.free) {
        setSwitch(freeToggle, next.free.enabled)
        if (freeDescription && typeof next.free.description === 'string') freeDescription.value = next.free.description
      }
      if (next.paid && !onboarding) {
        setSwitch(paidToggle, next.paid.enabled)
        if (paidDescription && typeof next.paid.title === 'string') paidDescription.value = next.paid.title
        if (price && next.paid.price !== undefined && next.paid.price !== null) price.value = String(next.paid.price)
      }
      refresh()
    }

    return {
      load,
      read,
      validate: () => validateHours(read()),
      // The Free call follows its switch where the step shows one; onboarding
      // has no switch and always offers it.
      offerIntroCall: () => (onboarding || !freeToggle ? true : Boolean(freeToggle.checked)),
      setStatus(next) {
        Object.assign(status, next)
        if (continueError && next.stripe && !stripeError() &&
            stripeMessages.includes(continueError.textContent)) continueError.textContent = ''
        // The refusal shows at once in the Stripe card, without a Continue click.
        if (buildProfile && next.stripeReason === 'account_owner_conflict' && stripeError() === stripeConflictMessage) {
          showContinueError(stripeConflictMessage)
        }
        if (continueError && next.stripeReason === '' && continueError.textContent === stripeConflictMessage) {
          continueError.textContent = ''
        }
        renderStatus()
      },
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { validateHours, to12h, mount, priceMessage, titleMessage }
    return
  }
  if (!bootAllowed(global, routes) || global.StarterProfileCallsStep) return

  const editors = new WeakMap()
  global.StarterProfileCallsStep = {
    editorFor(root) {
      if (!editors.has(root)) editors.set(root, mount(root))
      return editors.get(root)
    },
  }

  function initialize() {
    for (const root of global.document.querySelectorAll(rootSelector)) global.StarterProfileCallsStep.editorFor(root)
  }
  if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', initialize, { once: true })
  else initialize()
})(typeof window === 'undefined' ? globalThis : window)
