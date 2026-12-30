const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(require.resolve('./messages.js'), 'utf8')

const MY_ID = 'mem_me00000000000000000000'
const OTHER_ID = 'mem_other0000000000000000'
const HANDOFF_KEY = 'starters:hire-message-handoff'
const TALKJS_RELOAD_GUARD_KEY = 'starters:messages-talkjs-recovery-reload'
const CALL_REQUEST_STATUS_URL =
  'https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd/talkjs/call-request/status/v3'
const SWITCH_ON = { enabled: true, can_send: true, has_requests: false, save_timezone: true }
const SWITCH_OFF = { enabled: false, can_send: false, has_requests: false, save_timezone: false }

function member(id = MY_ID) {
  return {
    id,
    auth: { email: 'brand@example.com' },
    // 'free-user' is this site's legacy Memberstack key for the first name.
    customFields: { 'free-user': 'Brand', 'last-name': 'Owner' },
  }
}

/**
 * Loads the module against a stubbed document/window.
 *
 * options.member    — Memberstack member (null = logged out)
 * options.search    — window.location.search
 * options.handoff   — value stored under the handoff key (object or string)
 * options.onSelect  — override inbox.select (e.g. to throw)
 * options.onMount   — override inbox.mount (e.g. to defer completion)
 * options.callRequestStatus — JP's switch: the answer's body (default: on), or
 *                     a function (attempt, init) returning the response
 * options.xanoToken — replaces window.getXanoAuthToken (null = not on the page)
 * options.authorize — override the owner's authorizeConversation (e.g. to defer
 *                     or refuse it)
 * options.talk      — false to omit the TalkJS stub entirely
 * options.actions   — false to omit the custom-action methods (older SDK)
 * options.fetch     — replaces window.fetch for the Clickable Identity handler
 * options.popupBlocked — window.open returns null, as a blocked popup does
 * options.steerThrows  — steering a reserved tab throws, as a refused
 *                        navigation does
 * options.hostname  — window.location.hostname, which gates staging diagnostics
 * options.storage   — initial sessionStorage entries
 * options.localStorage — initial localStorage entries (the Memberstack SDK's
 *                        member cache lives there and is the warm-up hint)
 * options.sessionOwner — false to omit the shared session owner, so the module
 *                        has to load the helper script itself
 * options.currentScriptSrc — src of the executing Messages script tag (the
 *                        page's `?v=` value is forwarded to the helper URL)
 */
function loadMessages(options = {}) {
  const replacements = []
  const warnings = []
  const errors = []
  const calls = {
    users: [],
    conversations: [],
    selected: [],
    mounted: [],
    // JP's call request switch: each question's init, and each token asked for.
    statusAsks: [],
    tokenAsks: [],
    // 'mount' and 'select' in the order the module called them.
    sequence: [],
    // Clickable Identity: which actions were registered, and what the handler
    // did with the network and with window.open.
    messageActions: new Map(),
    conversationActions: new Map(),
    fetches: [],
    opens: [],
    // Fake window handles returned by window.open, so the reserved-tab path is
    // observable: which URL it was steered to, whether it was closed again.
    handles: [],
    conversationSelected: [],
    aborts: [],
    // Every window.setTimeout the module arms, so a test can assert the
    // identity handler's abort budget and fire it without waiting 4 seconds.
    timers: [],
    scripts: [],
    reloads: 0,
    authSessions: [],
    conversationAuthorizations: [],
  }
  function element(tagName) {
    return {
      tagName: String(tagName || '').toUpperCase(),
      attributes: {},
      children: [],
      dataset: {},
      style: {},
      textContent: '',
      removed: false,
      listeners: new Map(),
      setAttribute(name, value) {
        this.attributes[name] = String(value)
      },
      appendChild(child) {
        this.children.push(child)
        return child
      },
      addEventListener(name, handler) {
        this.listeners.set(name, handler)
      },
      remove() {
        this.removed = true
      },
    }
  }
  const container = element('div')
  const storage = new Map(Object.entries(options.storage || {}))
  const localStorage = new Map(Object.entries(options.localStorage || {}))

  if (options.handoff !== undefined) {
    storage.set(
      HANDOFF_KEY,
      typeof options.handoff === 'string'
        ? options.handoff
        : JSON.stringify(options.handoff),
    )
  }

  const inbox = {
    mount(target) {
      calls.mounted.push(target)
      calls.sequence.push('mount')
      if (options.onMount) return options.onMount(target, calls)
    },
    select(conversation) {
      calls.sequence.push('select')
      if (options.onSelect) return options.onSelect(conversation)
      calls.selected.push(conversation)
      return Promise.resolve()
    },
  }
  if (options.actions !== false) {
    inbox.onCustomMessageAction = (action, handler) => {
      calls.messageActions.set(action, handler)
    }
    inbox.onCustomConversationAction = (action, handler) => {
      calls.conversationActions.set(action, handler)
    }
    inbox.onConversationSelected = (handler) => {
      calls.conversationSelected.push(handler)
    }
    // setFeedFilter is what installFeedFilterActions checks for; without it the
    // feed filters silently skip registration and a test could mistake that for
    // the identity actions being missing too.
    inbox.setFeedFilter = () => {}
  }

  function conversationStub(id) {
    const conversation = {
      id,
      participants: [],
      attributes: null,
      setParticipant(user) {
        conversation.participants.push(user)
      },
      setAttributes(attributes) {
        conversation.attributes = attributes
      },
    }
    calls.conversations.push(conversation)
    return conversation
  }

  const Talk = {
    ready: Promise.resolve(),
    // Records the constructor argument verbatim so a test can tell an id-only
    // reference (a string) from a field-carrying sync (an object).
    User: function User(fields) {
      calls.users.push(fields)
      this.fields = fields
    },
    oneOnOneId(a, b) {
      return 'one:' + [a, b].sort().join('|')
    },
    Session: function Session(sessionOptions) {
      calls.session = sessionOptions
      this.getOrCreateConversation = conversationStub
      this.createInbox = (inboxOptions) => {
        calls.inboxOptions = inboxOptions
        return inbox
      }
    },
  }

  const window = {
    $memberstackDom: {
      getCurrentMember: async () => ({
        data: options.member === undefined ? member() : options.member,
      }),
    },
    addEventListener() {},
    location: {
      pathname: options.pathname || '/messages',
      search: options.search || '',
      // Staging diagnostics are gated on this; the default is a non-staging
      // host so the silence-in-production path is what most tests exercise.
      hostname: options.hostname || 'thestarters.com',
      replace(value) {
        replacements.push(value)
      },
      reload() {
        calls.reloads += 1
      },
    },
    open(...args) {
      calls.opens.push(args)
      if (options.popupBlocked) return null
      const handle = {
        closed: false,
        opener: {},
        hrefs: [],
        close() {
          handle.closed = true
        },
        location: {
          set href(value) {
            // A navigation the browser refuses: a stale handle, or one the
            // page is no longer allowed to steer.
            if (options.steerThrows) throw new Error('navigation refused')
            handle.hrefs.push(value)
          },
          get href() {
            return handle.hrefs[handle.hrefs.length - 1] || ''
          },
        },
      }
      calls.handles.push(handle)
      return handle
    },
    fetch(url, init) {
      if (url === CALL_REQUEST_STATUS_URL) {
        calls.statusAsks.push(init)
        const status = options.callRequestStatus
        if (typeof status === 'function') return status(calls.statusAsks.length, init)
        return Promise.resolve({ ok: true, status: 200, json: async () => status || SWITCH_ON })
      }
      calls.fetches.push({ url, init })
      if (init && init.signal) {
        init.signal.addEventListener('abort', () => calls.aborts.push(url))
      }
      return options.fetch
        ? options.fetch(url, init, calls)
        : Promise.resolve({ ok: true, status: 200, json: async () => ({ slug: '' }) })
    },
    AbortController,
    sessionStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    localStorage: {
      getItem: (key) => (localStorage.has(key) ? localStorage.get(key) : null),
      setItem: (key, value) => localStorage.set(key, String(value)),
      removeItem: (key) => localStorage.delete(key),
    },
    setInterval,
    clearInterval,
    setTimeout(fn, ms, ...rest) {
      calls.timers.push({ ms, fire: fn })
      const timer = setTimeout(fn, ms, ...rest)
      // The deep link's own waits: no test sits them out, so they must not
      // keep the test process open either.
      if ([2500, 5000, 8000, 10000].includes(ms)) timer.unref()
      return timer
    },
    clearTimeout,
    StartersTalkJsSessionOwner: {
      openSession: async (sessionOptions) => {
        calls.authSessions.push(sessionOptions)
        return new sessionOptions.Talk.Session({
          appId: 'test-app',
          me: sessionOptions.me,
          tokenFetcher: async () => 'test-token',
        })
      },
      authorizeConversation: async (intent) => {
        calls.conversationAuthorizations.push(intent)
        if (options.authorize) return options.authorize(intent)
        return {
          conversationId:
            intent.conversationId || 'dm_v1_server_authorized_pair',
          counterpartId: intent.counterpartId || OTHER_ID,
        }
      },
    },
  }
  if (options.xanoToken !== null) {
    window.getXanoAuthToken = options.xanoToken || (async (...args) => {
      calls.tokenAsks.push(args)
      return 'xano-token-' + calls.tokenAsks.length
    })
  }
  if (options.talk !== false) window.Talk = Talk
  const sessionOwner = window.StartersTalkJsSessionOwner
  if (options.sessionOwner === false) delete window.StartersTalkJsSessionOwner

  const document = {
    currentScript: options.currentScriptSrc
      ? { src: options.currentScriptSrc }
      : null,
    addEventListener() {},
    createElement() {
      return element(arguments[0])
    },
    getElementById(id) {
      return id === 'talkjs-container' ? container : null
    },
    head: {
      appendChild(script) {
        calls.scripts.push(script)
      },
    },
    readyState: 'complete',
  }

  vm.runInNewContext(source, {
    URL,
    URLSearchParams,
    JSON,
    Promise,
    console: {
      error(...args) {
        errors.push(args.join(' '))
      },
      warn(...args) {
        warnings.push(args.map(String).join(' '))
      },
    },
    document,
    encodeURIComponent,
    window,
  })

  return {
    replacements,
    warnings,
    errors,
    calls,
    container,
    storage,
    Talk,
    window,
    sessionOwner,
  }
}

/**
 * Objects built inside the vm carry that realm's Object.prototype, which
 * assert/strict treats as unequal to a host literal. Normalize before comparing.
 */
function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

/** Drains enough microtask/macrotask turns for the full mount chain to settle. */
async function settle(turns = 25) {
  for (let index = 0; index < turns; index += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

test('logged-out Messages visitors retain the requested path and query', async () => {
  const { replacements } = loadMessages({
    member: null,
    pathname: '/messages',
    search: '?conversation=brand-a',
  })

  await settle(2)

  assert.deepEqual(replacements, [
    '/login?next=%2Fmessages%3Fconversation%3Dbrand-a',
  ])
})

test('a visit without ?with= mounts the inbox and touches no conversation', async () => {
  const { calls, errors } = loadMessages({ search: '' })

  await settle()

  assert.equal(calls.mounted.length, 1)
  assert.equal(calls.conversations.length, 0)
  assert.equal(calls.selected.length, 0)
  assert.deepEqual(errors, [])
})

const MEMBERSTACK_SESSION_HINT_KEY = '_ms-mem'
const memberstackSessionHint = {
  [MEMBERSTACK_SESSION_HINT_KEY]: JSON.stringify({ id: MY_ID }),
}

test('a signed-in visitor downloads TalkJS before the Memberstack lookup', async () => {
  const loaded = loadMessages({ talk: false, localStorage: memberstackSessionHint })

  // Synchronously, before any Memberstack promise has resolved.
  assert.equal(loaded.calls.scripts.length, 1)
  assert.equal(loaded.calls.scripts[0].src, 'https://cdn.talkjs.com/talk.js')
  assert.equal(loaded.calls.scripts[0].dataset.startersMessagesTalkjs, 'true')

  await settle()

  // The mount path waits on the same attempt; it never adds a second tag.
  assert.equal(loaded.calls.scripts.length, 1)
  assert.deepEqual(loaded.calls.mounted, [])

  const callbacks = loaded.window.Talk.ready.c.slice()
  loaded.window.Talk = loaded.Talk
  callbacks.forEach(([callback]) => callback())
  await settle()

  assert.deepEqual(loaded.calls.mounted, [loaded.container])
  assert.deepEqual(loaded.errors, [])
})

test('the warm-up also fetches the auth helper, and the mount reuses that load', async () => {
  const loaded = loadMessages({
    talk: false,
    sessionOwner: false,
    localStorage: memberstackSessionHint,
  })

  assert.equal(loaded.calls.scripts.length, 2)
  const helper = loaded.calls.scripts[1]
  assert.match(helper.src, /\/v3\/talkjs-auth-session\.js$/)
  assert.equal(helper.dataset.startersTalkjsAuth, 'true')

  // Let the loader subscribe to the SDK stub before the SDK "arrives".
  await settle()
  const callbacks = loaded.window.Talk.ready.c.slice()
  loaded.window.Talk = loaded.Talk
  callbacks.forEach(([callback]) => callback())
  loaded.window.StartersTalkJsSessionOwner = loaded.sessionOwner
  helper.onload()
  await settle()

  assert.equal(loaded.calls.scripts.length, 2)
  assert.deepEqual(loaded.calls.mounted, [loaded.container])
  assert.equal(loaded.calls.authSessions.length, 1)
  assert.deepEqual(loaded.errors, [])
})

test('a failed auth-helper warm-up gives the mount path one fresh helper attempt', async () => {
  const loaded = loadMessages({
    talk: false,
    sessionOwner: false,
    localStorage: memberstackSessionHint,
  })

  assert.equal(loaded.calls.scripts.length, 2)
  const warmHelper = loaded.calls.scripts[1]
  assert.match(warmHelper.src, /\/v3\/talkjs-auth-session\.js$/)

  warmHelper.onerror()
  await settle(1)
  const callbacks = loaded.window.Talk.ready.c.slice()
  loaded.window.Talk = loaded.Talk
  callbacks.forEach(([callback]) => callback())
  await settle()

  assert.equal(loaded.calls.scripts.length, 3)
  assert.equal(loaded.calls.scripts[0].src, 'https://cdn.talkjs.com/talk.js')
  assert.match(loaded.calls.scripts[1].src, /\/v3\/talkjs-auth-session\.js$/)
  const freshHelper = loaded.calls.scripts[2]
  assert.match(freshHelper.src, /\/v3\/talkjs-auth-session\.js$/)
  assert.equal(freshHelper.dataset.startersTalkjsAuth, 'true')
  assert.deepEqual(loaded.calls.mounted, [])

  loaded.window.StartersTalkJsSessionOwner = loaded.sessionOwner
  freshHelper.onload()
  await settle()

  assert.deepEqual(loaded.calls.mounted, [loaded.container])
  assert.equal(loaded.calls.authSessions.length, 1)
  assert.deepEqual(loaded.errors, [])
})

test('a warm-up script failure is handled once, on the mount path', async () => {
  const loaded = loadMessages({ talk: false, localStorage: memberstackSessionHint })

  assert.equal(loaded.calls.scripts.length, 1)
  loaded.calls.scripts[0].onerror()
  await settle()

  // Same recovery as a failure after the Memberstack lookup: removed, retried once.
  assert.equal(loaded.calls.scripts.length, 2)
  assert.equal(loaded.calls.scripts[0].removed, true)

  const callbacks = loaded.window.Talk.ready.c.slice()
  loaded.window.Talk = loaded.Talk
  callbacks.forEach(([callback]) => callback())
  await settle()

  assert.deepEqual(loaded.calls.mounted, [loaded.container])
  assert.deepEqual(loaded.errors, [])
})

test('a visitor without a session hint downloads nothing before the login redirect', async () => {
  const loaded = loadMessages({ talk: false, member: null, pathname: '/messages', search: '' })

  assert.equal(loaded.calls.scripts.length, 0)
  await settle(2)

  assert.equal(loaded.calls.scripts.length, 0)
  assert.deepEqual(loaded.replacements, ['/login?next=%2Fmessages'])
})

const MESSAGES_SRC =
  'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/messages.js'

function helperScript(options) {
  const loaded = loadMessages({
    talk: false,
    sessionOwner: false,
    localStorage: memberstackSessionHint,
    ...options,
  })
  return loaded.calls.scripts.find((script) =>
    /\/v3\/talkjs-auth-session\.js/.test(script.src),
  )
}

test("the page tag's ?v= value is forwarded to the auth helper URL", () => {
  const helper = helperScript({ currentScriptSrc: MESSAGES_SRC + '?v=1.59.672' })

  assert.equal(
    helper.src,
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/talkjs-auth-session.js?v=1.59.672',
  )
})

test('without a page ?v= value the auth helper URL is unchanged', () => {
  const helper = helperScript({ currentScriptSrc: MESSAGES_SRC })

  assert.equal(
    helper.src,
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/talkjs-auth-session.js',
  )
})

test('an unexpected page ?v= value is not forwarded', () => {
  const helper = helperScript({
    currentScriptSrc: MESSAGES_SRC + '?v=' + encodeURIComponent('1"><script>'),
  })

  assert.match(helper.src, /\/v3\/talkjs-auth-session\.js$/)
})

test('a TalkJS script that fails to load is removed and retried once', async () => {
  const loaded = loadMessages({ talk: false })
  await settle()

  assert.equal(loaded.calls.scripts.length, 1)

  loaded.calls.scripts[0].onerror()
  await settle()

  assert.equal(loaded.calls.scripts.length, 2)
  assert.equal(loaded.calls.scripts[0].removed, true)
  assert.notEqual(loaded.window.Talk, undefined)

  const callbacks = loaded.window.Talk.ready.c.slice()
  loaded.window.Talk = loaded.Talk
  callbacks.forEach(([callback]) => callback())
  await settle()

  assert.deepEqual(loaded.calls.mounted, [loaded.container])
  assert.deepEqual(loaded.errors, [])
})

test('a TalkJS script still in flight triggers one guarded document reload', async () => {
  const loaded = loadMessages({ talk: false })
  await settle()

  assert.equal(loaded.calls.scripts.length, 1)
  const readiness = loaded.calls.timers.find((timer) => timer.ms === 15000)
  assert.ok(readiness, 'TalkJS readiness timeout is armed')

  readiness.fire()
  await settle()

  // The first script may still execute, so appending a second tag would
  // evaluate the TalkJS bundle twice against a live page.
  assert.equal(loaded.calls.scripts.length, 1)
  assert.equal(loaded.calls.scripts[0].removed, false)
  assert.deepEqual(loaded.calls.mounted, [])
  assert.equal(loaded.calls.reloads, 1)
  assert.equal(loaded.storage.get(TALKJS_RELOAD_GUARD_KEY), '1')
  assert.deepEqual(loaded.errors, [
    '[messages-3.0] Unable to mount TalkJS inbox Error: TalkJS did not become ready',
  ])
})

test('a guarded TalkJS timeout does not reload again and renders retry UI', async () => {
  const loaded = loadMessages({
    talk: false,
    storage: { [TALKJS_RELOAD_GUARD_KEY]: '1' },
  })
  await settle()

  const readiness = loaded.calls.timers.find((timer) => timer.ms === 15000)
  readiness.fire()
  await settle()

  assert.equal(loaded.calls.reloads, 0)
  assert.equal(loaded.calls.scripts.length, 1)
  assert.equal(loaded.container.children.length, 1)
  const notice = loaded.container.children[0]
  assert.equal(notice.attributes.role, 'alert')
  assert.equal(notice.attributes['data-starters-messages-error'], '')
  assert.equal(notice.children[0].textContent, 'Messages could not load. Please try again.')
  assert.equal(notice.children[0].style.color, '#b3261e')
  assert.equal(notice.children[1].textContent, 'Try again')
  assert.equal(notice.children[1].type, 'button')
  assert.equal(notice.children[1].style.background, '#1f211d')

  notice.children[1].listeners.get('click')()
  assert.equal(loaded.calls.reloads, 1)
})

test('a TalkJS script that never loads fails without spending the reload', async () => {
  const loaded = loadMessages({ talk: false })
  await settle()

  assert.equal(loaded.calls.scripts.length, 1)
  loaded.calls.scripts[0].onerror()
  await settle()

  assert.equal(loaded.calls.scripts.length, 2)
  loaded.calls.scripts[1].onerror()
  await settle()

  // A dead script is not an ambiguous readiness timeout, so the one guarded
  // reload stays available and the member gets the retry UI instead.
  assert.equal(loaded.calls.reloads, 0)
  assert.equal(loaded.storage.has(TALKJS_RELOAD_GUARD_KEY), false)
  assert.equal(loaded.container.children.length, 1)
  assert.equal(
    loaded.container.children[0].attributes['data-starters-messages-error'],
    '',
  )
  assert.deepEqual(loaded.calls.mounted, [])
  assert.deepEqual(loaded.errors, [
    '[messages-3.0] Unable to mount TalkJS inbox Error: TalkJS script failed to load',
  ])
})

test('a successful inbox mount clears the TalkJS reload guard', async () => {
  const loaded = loadMessages({
    storage: { [TALKJS_RELOAD_GUARD_KEY]: '1' },
  })

  await settle()

  assert.deepEqual(loaded.calls.mounted, [loaded.container])
  assert.equal(loaded.storage.has(TALKJS_RELOAD_GUARD_KEY), false)
})

test('a slow TalkJS SDK fails once rather than waiting out a second timeout', async () => {
  const loaded = loadMessages({ talk: false })
  await settle()

  // The script executed and replaced our queue, but its own ready never
  // settles. Reloading the script cannot change that, so there is no retry.
  loaded.window.Talk = { ready: new Promise(() => {}) }

  const readiness = loaded.calls.timers.find((timer) => timer.ms === 15000)
  readiness.fire()
  await settle()

  assert.equal(loaded.calls.scripts.length, 1)
  assert.equal(loaded.calls.reloads, 1)
  assert.equal(
    loaded.calls.timers.filter((timer) => timer.ms === 15000).length,
    1,
  )
  assert.deepEqual(loaded.errors, [
    '[messages-3.0] Unable to mount TalkJS inbox Error: TalkJS did not become ready',
  ])
})

test('the inbox opens through the shared authenticated session owner', async () => {
  const current = member()
  const loaded = loadMessages({ member: current })
  await settle()

  assert.equal(loaded.calls.authSessions.length, 1)
  const request = loaded.calls.authSessions[0]
  assert.equal(request.clientOwner, 'messages-v3')
  assert.equal(request.memberstack, loaded.window.$memberstackDom)
  assert.equal(request.member, current)
  assert.equal(request.me.fields.id, current.id)
  assert.equal(loaded.calls.mounted.length, 1)
})

test('a stale mount failure cannot replace the reconnected inbox', async () => {
  let rejectFirstMount
  let mountAttempt = 0
  const firstMount = new Promise((resolve, reject) => {
    rejectFirstMount = reject
  })
  const loaded = loadMessages({
    onMount: () => {
      mountAttempt += 1
      return mountAttempt === 1 ? firstMount : Promise.resolve()
    },
  })
  await settle(2)

  assert.equal(loaded.calls.mounted.length, 1)
  const firstLifecycle = loaded.calls.authSessions[0]
  firstLifecycle.onInvalidate()
  await firstLifecycle.onReconnect()
  await settle(2)
  assert.equal(loaded.calls.mounted.length, 2)

  rejectFirstMount(new Error('stale mount failed'))
  await settle(2)

  assert.deepEqual(loaded.errors, [])
  assert.equal(loaded.container.children.length, 0)
})

test('a reconnect mount failure uses the normal Messages failure UI', async () => {
  let mountAttempt = 0
  const loaded = loadMessages({
    onMount: () => {
      mountAttempt += 1
      if (mountAttempt === 2) throw new Error('replacement mount failed')
    },
  })
  await settle()

  const firstLifecycle = loaded.calls.authSessions[0]
  firstLifecycle.onInvalidate()
  await firstLifecycle.onReconnect()
  await settle()

  assert.equal(loaded.calls.mounted.length, 2)
  assert.deepEqual(loaded.errors, [
    '[messages-3.0] Unable to mount TalkJS inbox Error: replacement mount failed',
  ])
  assert.equal(loaded.container.children.length, 1)
  assert.equal(
    loaded.container.children[0].attributes['data-starters-messages-error'],
    '',
  )
})

test('?conversation= selects that existing conversation without mutating it', async () => {
  const conversationId = 'one:mem_me|mem_other'
  const { calls } = loadMessages({
    search: '?conversation=' + encodeURIComponent(conversationId),
  })

  await settle()

  assert.deepEqual(calls.selected, [conversationId])
  assert.equal(calls.conversations.length, 0)
  assert.deepEqual(plain(calls.conversationAuthorizations), [
    { clientOwner: 'messages-v3', conversationId },
  ])
})

test('?conversation= takes precedence over ?with=', async () => {
  const { calls } = loadMessages({
    search:
      '?conversation=existing-thread&with=' + encodeURIComponent(OTHER_ID),
  })

  await settle()

  assert.deepEqual(calls.selected, ['existing-thread'])
  assert.equal(calls.conversations.length, 0)
  assert.deepEqual(plain(calls.conversationAuthorizations), [
    { clientOwner: 'messages-v3', conversationId: 'existing-thread' },
  ])
})

test('a malformed conversation id is ignored without breaking the inbox', async () => {
  const { calls } = loadMessages({ search: '?conversation=%0A' })

  await settle()

  assert.equal(calls.mounted.length, 1)
  assert.deepEqual(calls.selected, [])
  assert.equal(calls.conversations.length, 0)
})

test('the current member syncs a changed login email to the same stable TalkJS user', async () => {
  const updatedMember = member()
  updatedMember.auth.email = 'starter.canary@example.com'
  const { calls, errors } = loadMessages({ member: updatedMember, search: '' })

  await settle()

  assert.deepEqual(plain(calls.users[0]), {
    id: MY_ID,
    name: 'Brand',
    email: 'starter.canary@example.com',
    custom: { company: '' },
  })
  assert.deepEqual(errors, [])
})

test('the display name is the first name alone, never the last name', async () => {
  const { calls } = loadMessages({ search: '' })

  await settle()

  assert.equal(plain(calls.users[0]).name, 'Brand')
})

test('a member carrying only a first-name key still gets that first name', async () => {
  const legacyMember = member()
  legacyMember.customFields = { 'first-name': 'Brand', 'last-name': 'Owner' }
  const { calls } = loadMessages({ member: legacyMember, search: '' })

  await settle()

  assert.equal(plain(calls.users[0]).name, 'Brand')
})

for (const status of ['ACTIVE', 'TRIALING', 'CANCELED', 'REQUIRES_PAYMENT', 'PAST_DUE', undefined]) {
  test(`Brand identity follows plan status ${status} regardless of active flag`, async () => {
    for (const active of [false, true, undefined]) {
      const viewer = member()
      viewer.customFields = {}
      viewer.planConnections = [{ planId: 'pln_new-paid-plan-463h04ph', status, active }]
      const { calls } = loadMessages({ member: viewer, search: '' })
      await settle()

      const eligible = status === 'ACTIVE' || status === 'TRIALING'
      assert.equal(plain(calls.users[0]).name, eligible ? 'Brand Name' : 'The Starters member')
      assert.deepEqual(plain(calls.users[0]).custom, { company: eligible ? 'Company Name' : '' })
    }
  })
}

test('a nameless member on the free Brand plan reads "Brand Name"', async () => {
  const namelessMember = member()
  namelessMember.customFields = {}
  namelessMember.planConnections = [
    { planId: 'pln_free-plan-f6kn0dxz', active: true, status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: namelessMember, search: '' })

  await settle()

  assert.equal(plain(calls.users[0]).name, 'Brand Name')
})

test('a nameless member on the paid Brand plan reads "Brand Name"', async () => {
  const namelessMember = member()
  namelessMember.customFields = {}
  // An ACTIVE connection does not require a separate active flag.
  namelessMember.planConnections = [
    { planId: 'pln_new-paid-plan-463h04ph', status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: namelessMember, search: '' })

  await settle()

  assert.equal(plain(calls.users[0]).name, 'Brand Name')
})

test('a nameless Talent member reads "Starter Name"', async () => {
  const namelessMember = member()
  namelessMember.customFields = {}
  namelessMember.planConnections = [
    { planId: 'pln_dorxata-test-free-plan-dvcg0k8o', active: true, status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: namelessMember, search: '' })

  await settle()

  assert.equal(plain(calls.users[0]).name, 'Starter Name')
})

test('a nameless member with no mapped active plan keeps the generic default', async () => {
  const namelessMember = member()
  namelessMember.customFields = {}
  namelessMember.planConnections = [
    { planId: 'pln_something-unmapped-000000', active: true, status: 'ACTIVE' },
    { planId: 'pln_new-paid-plan-463h04ph', active: false, status: 'CANCELED' },
  ]
  const { calls } = loadMessages({ member: namelessMember, search: '' })

  await settle()

  assert.equal(plain(calls.users[0]).name, 'The Starters member')
})

test('conflicting Brand and Talent plans fail closed to the generic default', async () => {
  const namelessMember = member()
  namelessMember.customFields = {}
  namelessMember.planConnections = [
    { planId: 'pln_new-paid-plan-463h04ph', active: true, status: 'ACTIVE' },
    { planId: 'pln_dorxata-test-free-plan-dvcg0k8o', active: true, status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: namelessMember, search: '' })

  await settle()

  assert.equal(plain(calls.users[0]).name, 'The Starters member')
})

test('the email field stays synced even when the name is a placeholder', async () => {
  const namelessMember = member()
  namelessMember.customFields = {}
  namelessMember.planConnections = [
    { planId: 'pln_dorxata-test-free-plan-dvcg0k8o', active: true, status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: namelessMember, search: '' })

  await settle()

  assert.deepEqual(plain(calls.users[0]), {
    id: MY_ID,
    name: 'Starter Name',
    email: 'brand@example.com',
    custom: { company: '' },
  })
})

test('a member with a company gets it synced trimmed into custom.company', async () => {
  const companyMember = member()
  companyMember.customFields = { 'free-user': 'Brand', company: '  Acme Co  ' }
  const { calls } = loadMessages({ member: companyMember, search: '' })

  await settle()

  assert.deepEqual(plain(calls.users[0]).custom, { company: 'Acme Co' })
})

test('a member without a company or mapped plan syncs a blank custom.company', async () => {
  const { calls } = loadMessages({ search: '' })

  await settle()

  assert.deepEqual(plain(calls.users[0]).custom, { company: '' })
})

test('a Brand without a company reads "Company Name"', async () => {
  const namelessMember = member()
  namelessMember.customFields = {}
  namelessMember.planConnections = [
    { planId: 'pln_new-paid-plan-463h04ph', active: true, status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: namelessMember, search: '' })

  await settle()

  assert.deepEqual(plain(calls.users[0]).custom, { company: 'Company Name' })
})

test('a Brand with a company keeps the real company over the placeholder', async () => {
  const companyMember = member()
  companyMember.customFields = { 'free-user': 'Brand', company: '  Acme Co  ' }
  companyMember.planConnections = [
    { planId: 'pln_free-plan-f6kn0dxz', active: true, status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: companyMember, search: '' })

  await settle()

  assert.deepEqual(plain(calls.users[0]).custom, { company: 'Acme Co' })
})

test('a Talent member without a company keeps a blank company', async () => {
  const talentMember = member()
  talentMember.customFields = {}
  talentMember.planConnections = [
    { planId: 'pln_dorxata-test-free-plan-dvcg0k8o', active: true, status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: talentMember, search: '' })

  await settle()

  assert.deepEqual(plain(calls.users[0]).custom, { company: '' })
})

test('conflicting plan roles fail closed to a blank company', async () => {
  const conflictedMember = member()
  conflictedMember.customFields = {}
  conflictedMember.planConnections = [
    { planId: 'pln_new-paid-plan-463h04ph', active: true, status: 'ACTIVE' },
    { planId: 'pln_dorxata-test-free-plan-dvcg0k8o', active: true, status: 'ACTIVE' },
  ]
  const { calls } = loadMessages({ member: conflictedMember, search: '' })

  await settle()

  assert.deepEqual(plain(calls.users[0]).custom, { company: '' })
})

test('?with= asks the server for a conversation and selects only its opaque id', async () => {
  const { calls } = loadMessages({
    search: '?with=' + OTHER_ID,
    handoff: {
      id: OTHER_ID,
      name: 'Kaeser Valencerina',
      photo: 'https://x08a.example/vault/freelancer-5.jpg',
      slug: 'kaeser-valencerina',
    },
  })

  await settle()

  assert.equal(calls.conversations.length, 0)
  assert.deepEqual(calls.selected, ['dm_v1_server_authorized_pair'])
  assert.deepEqual(plain(calls.conversationAuthorizations), [
    { clientOwner: 'messages-v3', counterpartId: OTHER_ID },
  ])
  assert.equal(calls.users.length, 1, 'browser creates only the authenticated me user')
})

test('the handoff is consumed so it cannot be replayed', async () => {
  const { storage } = loadMessages({
    search: '?with=' + OTHER_ID,
    handoff: { id: OTHER_ID, name: 'Kaeser', photo: '', slug: 'k' },
  })

  await settle()

  assert.equal(storage.has(HANDOFF_KEY), false)
})

test('with no handoff the server receives only the counterpart intent', async () => {
  const { calls } = loadMessages({ search: '?with=' + OTHER_ID })

  await settle()

  assert.equal(calls.conversations.length, 0)
  assert.deepEqual(plain(calls.conversationAuthorizations), [
    { clientOwner: 'messages-v3', counterpartId: OTHER_ID },
  ])
})

test('a handoff naming a different member is ignored, not applied', async () => {
  const { calls, storage } = loadMessages({
    search: '?with=' + OTHER_ID,
    handoff: {
      id: 'mem_someoneelse000000000',
      name: 'Wrong Person',
      photo: 'https://x08a.example/wrong.jpg',
      slug: 'wrong',
    },
  })

  await settle()

  assert.equal(calls.users.length, 1)
  assert.equal(calls.conversations.length, 0)
  assert.equal(calls.conversationAuthorizations[0].counterpartId, OTHER_ID)
  assert.equal(storage.has(HANDOFF_KEY), false)
})

test('handoff display fields never reach browser-side TalkJS mutation', async () => {
  const { calls } = loadMessages({
    search: '?with=' + OTHER_ID,
    handoff: {
      id: OTHER_ID,
      name: 'Kaeser Valencerina',
      photo: 'javascript:alert(1)',
      slug: 'kaeser-valencerina',
    },
  })

  await settle()

  assert.equal(calls.users.length, 1)
  assert.equal(calls.conversations.length, 0)
  assert.equal(calls.conversationAuthorizations[0].counterpartId, OTHER_ID)
})

test('corrupt handoff JSON still uses the server-authorized pair', async () => {
  const { calls } = loadMessages({
    search: '?with=' + OTHER_ID,
    handoff: '{not json',
  })

  await settle()

  assert.equal(calls.conversations.length, 0)
  assert.equal(calls.conversationAuthorizations[0].counterpartId, OTHER_ID)
})

test('a sandbox (Test Mode) ?with= id opens the conversation like a live id', async () => {
  const SANDBOX_ID = 'mem_sb_cmqhuaxn80d270sseeo74fn7i'
  const { calls } = loadMessages({ search: '?with=' + SANDBOX_ID })

  await settle()

  assert.equal(calls.conversations.length, 0)
  assert.equal(calls.conversationAuthorizations[0].counterpartId, SANDBOX_ID)
})

test('a malformed ?with= value is ignored', async () => {
  for (const value of ['not-a-member', 'mem_', 'mem_sb_', '', 'mem_bad-id', 'mem_sb_extra_underscore', '../../etc']) {
    const { calls } = loadMessages({ search: '?with=' + encodeURIComponent(value) })

    await settle()

    assert.equal(calls.conversations.length, 0, 'rejected: ' + JSON.stringify(value))
    assert.equal(calls.mounted.length, 1, 'inbox still mounts: ' + value)
  }
})

test('a self-link creates no conversation', async () => {
  const { calls } = loadMessages({ search: '?with=' + MY_ID })

  await settle()

  assert.equal(calls.conversations.length, 0)
  assert.equal(calls.mounted.length, 1)
})

test('a failing select leaves the mounted inbox intact and warns', async () => {
  const { calls, warnings, errors } = loadMessages({
    search: '?with=' + OTHER_ID,
    onSelect: () => Promise.reject(new Error('select exploded')),
  })

  await settle()

  assert.equal(calls.mounted.length, 1)
  assert.equal(errors.length, 0, 'the mount error path is not triggered')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Unable to open the requested conversation/)
})

/* ----------------- when the linked conversation is selected ---------------- */
//
// TalkJS resolves mount() on the first line its frame runs, before the frame is
// connected. A select() in that gap makes TalkJS load the frame a second time.

const LINKED = 'dm_v1_server_authorized_pair'
const RECEIPT = { conversationId: LINKED, counterpartId: OTHER_ID }

function deferred() {
  const out = {}
  out.promise = new Promise((resolve, reject) => {
    out.resolve = resolve
    out.reject = reject
  })
  return out
}

/** What TalkJS sends its onConversationSelected listeners. */
function report(loaded, conversationId) {
  const event = conversationId
    ? { conversation: { id: conversationId }, me: { id: MY_ID }, others: [{ id: OTHER_ID }] }
    : { conversation: null, me: { id: MY_ID } }
  for (const handler of loaded.calls.conversationSelected) handler(event)
}

function fireTimers(loaded, ms) {
  const due = loaded.calls.timers.filter((timer) => timer.ms === ms)
  for (const timer of due) timer.fire()
  return due.length
}

test('a deep link selects its conversation before the mount, so TalkJS loads its frame once', async () => {
  for (const search of ['?with=' + OTHER_ID, '?conversation=' + LINKED]) {
    const loaded = loadMessages({ search })
    await settle()
    assert.deepEqual(loaded.calls.sequence, ['select', 'mount'], search)
    assert.deepEqual(loaded.calls.selected, [LINKED], search)
    report(loaded, LINKED)
    await settle()
    fireTimers(loaded, 10000)
    await settle()
    assert.deepEqual(loaded.calls.selected, [LINKED], search + ': never asked again')
    assert.deepEqual(loaded.warnings, [], search)
  }
})

test('a visit without a deep link adds no listener and no wait of its own', async () => {
  const loaded = loadMessages()
  await settle()
  assert.deepEqual(loaded.calls.sequence, ['mount'])
  assert.equal(loaded.calls.conversationSelected.length, 1, 'only the identity listener')
  assert.deepEqual(loaded.calls.timers.filter((timer) => [2500, 5000].includes(timer.ms)), [])
})

test('a slow authorization never holds the inbox back: it mounts, then switches once the inbox has reported its first conversation', async () => {
  const answer = deferred()
  const loaded = loadMessages({ search: '?with=' + OTHER_ID, authorize: () => answer.promise })
  await settle()
  assert.deepEqual(loaded.calls.sequence, [], 'the mount waits for the head start')
  assert.equal(fireTimers(loaded, 2500), 1)
  await settle()
  assert.deepEqual(loaded.calls.sequence, ['mount'])

  answer.resolve(RECEIPT)
  await settle()
  assert.deepEqual(loaded.calls.sequence, ['mount'], 'the frame is not connected yet')
  report(loaded, 'conv_most_recent')
  await settle()
  assert.deepEqual(loaded.calls.sequence, ['mount', 'select'])
  assert.deepEqual(loaded.calls.selected, [LINKED])

  report(loaded, LINKED)
  await settle()
  fireTimers(loaded, 10000)
  await settle()
  assert.deepEqual(loaded.calls.selected, [LINKED])
})

test('after a slow authorization, an inbox that reports nothing is still switched', async () => {
  const answer = deferred()
  const loaded = loadMessages({ search: '?with=' + OTHER_ID, authorize: () => answer.promise })
  await settle()
  fireTimers(loaded, 2500)
  await settle()
  answer.resolve(RECEIPT)
  await settle()
  assert.deepEqual(loaded.calls.selected, [])
  assert.equal(fireTimers(loaded, 5000), 1)
  await settle()
  assert.deepEqual(loaded.calls.selected, [LINKED])
})

test('TalkJS reporting no open conversation is asked for the linked one once more, and only once', async () => {
  for (const nothing of ['no report', 'an empty report']) {
    const loaded = loadMessages({ search: '?with=' + OTHER_ID, hostname: 'the-starters-3-0.webflow.io' })
    await settle()
    if (nothing === 'an empty report') report(loaded, null)
    await settle()
    assert.deepEqual(loaded.calls.selected, [LINKED], nothing)
    assert.equal(fireTimers(loaded, 10000) > 0, true, nothing)
    await settle()
    assert.deepEqual(loaded.calls.selected, [LINKED, LINKED], nothing)
    assert.equal(loaded.warnings.filter((text) => /asking for the linked one once more/.test(text)).length, 1, nothing)
    fireTimers(loaded, 10000)
    await settle()
    assert.deepEqual(loaded.calls.selected, [LINKED, LINKED], nothing + ': not a third time')
  }
})

test('a conversation the member opened is never replaced by the linked one', async () => {
  const loaded = loadMessages({ search: '?with=' + OTHER_ID })
  await settle()
  report(loaded, 'conv_the_member_opened')
  await settle()
  fireTimers(loaded, 10000)
  await settle()
  assert.deepEqual(loaded.calls.selected, [LINKED])
})

test('a refused authorization mounts the normal inbox, selects nothing and warns once', async () => {
  for (const slow of [false, true]) {
    const answer = deferred()
    const loaded = loadMessages({ search: '?with=' + OTHER_ID, authorize: () => answer.promise })
    await settle()
    if (slow) {
      fireTimers(loaded, 2500)
      await settle()
    }
    answer.reject(new Error('refused'))
    await settle()
    assert.equal(loaded.calls.mounted.length, 1, 'slow: ' + slow)
    assert.deepEqual(loaded.calls.selected, [], 'slow: ' + slow)
    assert.deepEqual(loaded.errors, [], 'slow: ' + slow)
    assert.equal(loaded.warnings.length, 1, 'slow: ' + slow)
    assert.match(loaded.warnings[0], /Unable to open the requested conversation/)
  }
})

test('a session that ends while the deep link waits mounts and selects nothing', async () => {
  const answer = deferred()
  const loaded = loadMessages({ search: '?with=' + OTHER_ID, authorize: () => answer.promise })
  await settle()
  loaded.calls.authSessions[0].onInvalidate()
  answer.resolve(RECEIPT)
  await settle()
  assert.deepEqual(loaded.calls.sequence, [])
})

test('a session that ends after the mount is never switched or asked again', async () => {
  const loaded = loadMessages({ search: '?with=' + OTHER_ID })
  await settle()
  loaded.calls.authSessions[0].onInvalidate()
  fireTimers(loaded, 10000)
  await settle()
  assert.deepEqual(loaded.calls.selected, [LINKED])

  const answer = deferred()
  const late = loadMessages({ search: '?with=' + OTHER_ID, authorize: () => answer.promise })
  await settle()
  fireTimers(late, 2500)
  await settle()
  late.calls.authSessions[0].onInvalidate()
  answer.resolve(RECEIPT)
  report(late, 'conv_most_recent')
  await settle()
  assert.deepEqual(late.calls.selected, [])
})

test('an inbox that cannot report selections is asked once and not watched', async () => {
  const loaded = loadMessages({ search: '?with=' + OTHER_ID, actions: false })
  await settle()
  assert.deepEqual(loaded.calls.sequence, ['select', 'mount'])
  assert.deepEqual(loaded.calls.timers.filter((timer) => timer.ms === 5000), [])
  fireTimers(loaded, 10000)
  await settle()
  assert.deepEqual(loaded.calls.selected, [LINKED])
})

test('sessionStorage being unavailable degrades to an id-only reference', async () => {
  const loaded = loadMessages({ search: '?with=' + OTHER_ID })
  loaded.window.sessionStorage = {
    getItem() {
      throw new Error('storage disabled')
    },
  }

  await settle()

  assert.equal(loaded.calls.conversations.length, 0)
  assert.equal(loaded.calls.conversationAuthorizations[0].counterpartId, OTHER_ID)
})

/* --------------------------- Clickable Identity --------------------------- */
//
// The theme wraps the chat-header photo/name and the received-message avatar in
// ActionButtons carrying `data-member`, which TalkJS delivers to the controller
// as `event.params.member`. These tests drive the handler the controller
// actually registered, through the same inbox object the SDK would use — the
// DOM half (which surfaces are buttons, whether they have accessible names)
// is proven separately by the staging theme rig, which cannot be asserted here.
//
// The one thing to keep in mind when editing these: the slug is fetched when
// the CONVERSATION opens, not when the member clicks, and the click must reach
// window.open without awaiting anything. The handler is not in the click's own
// call stack — TalkJS is cross-origin, so the action arrives over postMessage
// in a later task — but it does run on the activation forwarded to this
// window, and WebKit gives that about a second before a popup stops opening.
// `openedSynchronously` below is what stops that guarantee from rotting.

const IDENTITY_ACTION = 'starters-open-profile'
const RESOLVER_URL =
  'https://x08a-5ko8-jj1r.n7c.xano.io/api:KZf7nFnk/starter/slug_by_memberstack'

/** The handler the controller registered for message-row identity clicks. */
function identityHandler(loaded, channel = 'messageActions') {
  const handler = loaded.calls[channel].get(IDENTITY_ACTION)
  assert.equal(typeof handler, 'function', `no ${channel} handler registered`)
  return handler
}

/** Answers a fixed slug, as the live resolver does for a listed starter. */
function resolves(slug) {
  return () => Promise.resolve({ ok: true, status: 200, json: async () => ({ slug }) })
}

/** A TalkJS ConversationSelectedEvent, in the shape a live one arrives in. */
function selectionEvent(otherId = OTHER_ID, myId = MY_ID) {
  return {
    me: { id: myId },
    conversationId: 'conv-1',
    others: [{ id: otherId, name: 'Kaeser' }],
    conversation: {
      id: 'conv-1',
      participants: { [myId]: { access: 'ReadWrite' }, [otherId]: { access: 'ReadWrite' } },
    },
  }
}

/** Fire the conversation-selected listeners the controller registered. */
function selectConversation(loaded, event = selectionEvent()) {
  assert.equal(loaded.calls.conversationSelected.length, 1, 'no selection listener registered')
  loaded.calls.conversationSelected[0](event)
}

/**
 * Call the handler and report whether window.open ran before the call returned.
 *
 * Single-threaded JS makes this exact: if the open is not recorded by the time
 * the handler's body has finished, it happened after an await, and on WebKit
 * the forwarded activation will have expired long before the answer lands.
 */
function clickIdentity(loaded, memberId, channel = 'messageActions') {
  const before = loaded.calls.opens.length
  const returned = identityHandler(loaded, channel)({ params: { member: memberId } })
  return {
    openedSynchronously: loaded.calls.opens.length > before,
    settled: Promise.resolve(returned),
  }
}

test('the identity action and the prefetch are registered on every channel', async () => {
  const { calls } = loadMessages({ search: '' })

  await settle()

  assert.deepEqual([...calls.messageActions.keys()], [IDENTITY_ACTION])
  assert.equal(calls.conversationActions.has(IDENTITY_ACTION), true)
  assert.equal(calls.conversationSelected.length, 1)
  // The feed filters still register on the same channel and are untouched.
  assert.deepEqual(
    [...calls.conversationActions.keys()].sort(),
    ['messages-filter-all', 'messages-filter-read', 'messages-filter-unread', IDENTITY_ACTION].sort(),
  )
})

test('opening a conversation resolves the other participant once, before any click', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('kaeser-valencerina') })

  await settle()
  assert.deepEqual(loaded.calls.fetches, [], 'nothing is fetched just by mounting')

  selectConversation(loaded)
  await settle()

  assert.equal(loaded.calls.fetches.length, 1)
  const { url, init } = loaded.calls.fetches[0]
  assert.equal(url, RESOLVER_URL)
  assert.equal(init.method, 'POST')
  assert.deepEqual(JSON.parse(init.body), { member_id: OTHER_ID })
  assert.deepEqual(loaded.calls.opens, [], 'the prefetch opens nothing')
})

test('the prefetch never asks about the viewer themselves', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('kaeser-valencerina') })

  await settle()
  selectConversation(loaded)
  await settle()

  const asked = loaded.calls.fetches.map((f) => JSON.parse(f.init.body).member_id)
  assert.deepEqual(asked, [OTHER_ID])
})

test('the other participant is found even when the event carries no `others`', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('kaeser-valencerina') })

  await settle()
  const event = selectionEvent()
  delete event.others
  selectConversation(loaded, event)
  await settle()

  const asked = loaded.calls.fetches.map((f) => JSON.parse(f.init.body).member_id)
  assert.deepEqual(asked, [OTHER_ID])
})

test('a cached slug opens /hire/<slug> in a new tab, synchronously', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('kaeser-valencerina') })

  await settle()
  selectConversation(loaded)
  await settle()

  const click = clickIdentity(loaded, OTHER_ID)

  // The assertion this whole design exists for.
  assert.equal(
    click.openedSynchronously,
    true,
    'window.open must run before the handler awaits, or WebKit refuses the tab',
  )
  assert.deepEqual(loaded.calls.opens, [
    ['/hire/kaeser-valencerina', '_blank', 'noopener'],
  ])
  // And the click itself touched the network not at all.
  assert.equal(loaded.calls.fetches.length, 1, 'still just the prefetch')
})

test('the header (conversation) channel opens the same profile, also synchronously', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('kaeser-valencerina') })

  await settle()
  selectConversation(loaded)
  await settle()

  const click = clickIdentity(loaded, OTHER_ID, 'conversationActions')

  assert.equal(click.openedSynchronously, true)
  assert.deepEqual(loaded.calls.opens, [
    ['/hire/kaeser-valencerina', '_blank', 'noopener'],
  ])
})

test('every identity button in a conversation shares the one lookup', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('kaeser-valencerina') })

  await settle()
  selectConversation(loaded)
  await settle()

  clickIdentity(loaded, OTHER_ID)
  clickIdentity(loaded, OTHER_ID, 'conversationActions')
  clickIdentity(loaded, OTHER_ID)
  await settle()

  assert.equal(loaded.calls.fetches.length, 1)
  assert.equal(loaded.calls.opens.length, 3)
})

test('a cached empty slug opens nothing and says nothing', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('') })

  await settle()
  selectConversation(loaded)
  await settle()

  const click = clickIdentity(loaded, OTHER_ID)
  await click.settled

  assert.deepEqual(loaded.calls.opens, [])
  assert.deepEqual(loaded.errors, [])
  assert.deepEqual(loaded.warnings, [])
})

test('a whitespace-only slug counts as no profile', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('   ') })

  await settle()
  selectConversation(loaded)
  await settle()
  clickIdentity(loaded, OTHER_ID)
  await settle()

  assert.deepEqual(loaded.calls.opens, [])
})

test('a slug that tries to steer the path is encoded, not obeyed', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('../../admin?x=1') })

  await settle()
  selectConversation(loaded)
  await settle()
  clickIdentity(loaded, OTHER_ID)

  assert.deepEqual(loaded.calls.opens, [
    ['/hire/..%2F..%2Fadmin%3Fx%3D1', '_blank', 'noopener'],
  ])
})

/* ------------------------- the cold-cache slow path ------------------------ */
// Only reachable when a member clicks inside the first moments of a
// conversation, before its prefetch has answered. A tab cannot be opened once
// the gesture is gone, so one is reserved up front and steered afterwards.

test('a click that beats the prefetch reserves a tab synchronously and steers it', async () => {
  let release
  const loaded = loadMessages({
    search: '',
    fetch: () => new Promise((resolve) => {
      release = () => resolve({ ok: true, status: 200, json: async () => ({ slug: 'kaeser-valencerina' }) })
    }),
  })

  await settle()
  selectConversation(loaded)
  await settle()
  // The prefetch is in flight, so the cache is still cold.
  const click = clickIdentity(loaded, OTHER_ID)

  assert.equal(click.openedSynchronously, true, 'the tab is reserved inside the click')
  assert.deepEqual(loaded.calls.opens, [['', '_blank']])
  const reserved = loaded.calls.handles[0]
  assert.deepEqual(reserved.hrefs, [], 'nothing to steer to yet')

  release()
  await click.settled

  assert.deepEqual(reserved.hrefs, ['/hire/kaeser-valencerina'])
  assert.equal(reserved.opener, null, 'opener severed, since this open could not use noopener')
  assert.equal(reserved.closed, false)
  // Still one request: the click joined the prefetch instead of racing it.
  assert.equal(loaded.calls.fetches.length, 1)
})

test('a reserved tab is closed again when the member has no profile', async () => {
  let release
  const loaded = loadMessages({
    search: '',
    fetch: () => new Promise((resolve) => {
      release = () => resolve({ ok: true, status: 200, json: async () => ({ slug: '' }) })
    }),
  })

  await settle()
  const click = clickIdentity(loaded, OTHER_ID)
  assert.deepEqual(loaded.calls.opens, [['', '_blank']])

  // The request is dispatched a microtask after the click, so `release` does
  // not exist yet at the assertion above.
  await new Promise((resolve) => setImmediate(resolve))
  release()
  await click.settled

  assert.equal(loaded.calls.handles[0].closed, true, 'no blank tab is left behind')
  assert.deepEqual(loaded.errors, [])
})

test('a reserved tab is closed again when the resolver is down', async () => {
  const loaded = loadMessages({
    search: '',
    fetch: () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }),
  })

  await settle()
  const click = clickIdentity(loaded, OTHER_ID)
  await click.settled

  assert.equal(loaded.calls.handles[0].closed, true)
  assert.deepEqual(loaded.errors, [])
})

test('a blocked popup falls back to a direct open rather than doing nothing', async () => {
  const loaded = loadMessages({
    search: '',
    popupBlocked: true,
    fetch: resolves('kaeser-valencerina'),
  })

  await settle()
  const click = clickIdentity(loaded, OTHER_ID)
  await click.settled

  assert.deepEqual(loaded.calls.opens, [
    ['', '_blank'],
    ['/hire/kaeser-valencerina', '_blank', 'noopener'],
  ])
})

test('an outage is not cached, so the next click tries again', async () => {
  let attempt = 0
  const loaded = loadMessages({
    search: '',
    fetch: () => {
      attempt += 1
      return attempt === 1
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({ ok: true, status: 200, json: async () => ({ slug: 'kaeser-valencerina' }) })
    },
  })

  await settle()
  selectConversation(loaded)
  await settle()
  assert.deepEqual(loaded.calls.opens, [], 'the failed prefetch opened nothing')

  const click = clickIdentity(loaded, OTHER_ID)
  await click.settled

  assert.equal(loaded.calls.fetches.length, 2, 'the failure was retried, not remembered')
  assert.deepEqual(loaded.calls.handles[0].hrefs, ['/hire/kaeser-valencerina'])
})

test('an answered empty slug IS cached, so a brand is asked about once', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('') })

  await settle()
  selectConversation(loaded)
  await settle()
  clickIdentity(loaded, OTHER_ID)
  clickIdentity(loaded, OTHER_ID)
  await settle()

  assert.equal(loaded.calls.fetches.length, 1)
  assert.deepEqual(loaded.calls.opens, [])
})

test('a slow resolver is aborted at the deadline and opens nothing', async () => {
  // Never resolves on its own: only the deadline can end this call.
  const loaded = loadMessages({
    search: '',
    fetch: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')))
    }),
  })

  await settle()
  const before = loaded.calls.timers.length
  const click = clickIdentity(loaded, OTHER_ID)
  await new Promise((resolve) => setImmediate(resolve))

  const armed = loaded.calls.timers.slice(before)
  assert.equal(armed.length, 1, 'the handler arms exactly one deadline')
  assert.equal(armed[0].ms, 4000, 'the click gives up after 4s')
  assert.deepEqual(loaded.calls.opens, [['', '_blank']], 'only the reserved tab so far')

  armed[0].fire()
  await click.settled

  assert.deepEqual(loaded.calls.aborts, [RESOLVER_URL])
  assert.equal(loaded.calls.handles[0].closed, true)
  assert.deepEqual(loaded.errors, [])
})

test('the deadline is armed even when AbortController is missing', async () => {
  // The branch the old code left without any timeout at all: the guard was
  // `controller ? setTimeout(...) : null`, i.e. no deadline in exactly the
  // case the deadline exists for.
  const loaded = loadMessages({
    search: '',
    fetch: () => new Promise(() => {}),
  })
  loaded.window.AbortController = undefined

  await settle()
  const before = loaded.calls.timers.length
  const click = clickIdentity(loaded, OTHER_ID)
  await new Promise((resolve) => setImmediate(resolve))

  const armed = loaded.calls.timers.slice(before)
  assert.equal(armed.length, 1)
  assert.equal(armed[0].ms, 4000)

  armed[0].fire()
  await click.settled

  assert.equal(loaded.calls.handles[0].closed, true, 'the reserved tab still gets cleaned up')
  assert.deepEqual(loaded.calls.opens, [['', '_blank']])
})

/* ------------------------------ rejected input ----------------------------- */

test('a malformed member id never reaches the network', async () => {
  for (const value of ['not-a-member', 'mem_', 'mem_sb_', '', 'mem_bad-id', 'mem_sb_extra_underscore', '../../etc', '  ', null, undefined, 42]) {
    const loaded = loadMessages({ search: '', fetch: resolves('kaeser-valencerina') })

    await settle()
    await identityHandler(loaded)({ params: { member: value } })

    assert.deepEqual(loaded.calls.fetches, [], 'rejected: ' + JSON.stringify(value))
    assert.deepEqual(loaded.calls.opens, [], 'nothing opened for: ' + JSON.stringify(value))
  }
})

test('an event with no params at all is a no-op', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('kaeser-valencerina') })

  await settle()
  await identityHandler(loaded)({})
  await identityHandler(loaded)()

  assert.deepEqual(loaded.calls.fetches, [])
  assert.deepEqual(loaded.calls.opens, [])
})

test('a selection event naming nobody resolvable fetches nothing', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('x') })

  await settle()
  selectConversation(loaded, { me: { id: MY_ID }, others: [{ id: 'not-a-member' }], conversation: {} })
  selectConversation(loaded, {})
  await settle()

  assert.deepEqual(loaded.calls.fetches, [])
})

test('a sandbox member id resolves like a live one', async () => {
  const SANDBOX_ID = 'mem_sb_cmqhuaxn80d270sseeo74fn7i'
  const loaded = loadMessages({ search: '', fetch: resolves('jp-test') })

  await settle()
  selectConversation(loaded, selectionEvent(SANDBOX_ID))
  await settle()
  clickIdentity(loaded, SANDBOX_ID)

  assert.deepEqual(JSON.parse(loaded.calls.fetches[0].init.body), { member_id: SANDBOX_ID })
  assert.deepEqual(loaded.calls.opens, [['/hire/jp-test', '_blank', 'noopener']])
})

/* --------------------------- deep link and wiring -------------------------- */

test('a ?with= deep link primes the cache from the id in the URL', async () => {
  const loaded = loadMessages({ search: '?with=' + OTHER_ID, fetch: resolves('kaeser-valencerina') })

  await settle()

  const asked = loaded.calls.fetches.map((f) => JSON.parse(f.init.body).member_id)
  assert.deepEqual(asked, [OTHER_ID], 'the profile is resolved without waiting for a selection event')

  const click = clickIdentity(loaded, OTHER_ID)
  assert.equal(click.openedSynchronously, true)
})

test('production stays silent about an unresolvable identity click', async () => {
  const loaded = loadMessages({ search: '', hostname: 'thestarters.com', fetch: resolves('') })

  await settle()
  selectConversation(loaded)
  await settle()
  clickIdentity(loaded, OTHER_ID)

  assert.deepEqual(loaded.warnings, [])
  assert.deepEqual(loaded.errors, [])
})

test('staging says why nothing happened', async () => {
  const loaded = loadMessages({
    search: '',
    hostname: 'the-starters-3-0.webflow.io',
    fetch: resolves(''),
  })

  await settle()
  selectConversation(loaded)
  await settle()
  clickIdentity(loaded, OTHER_ID)

  assert.equal(loaded.warnings.length, 1)
  assert.match(loaded.warnings[0], /no published profile/)
})

test('a lookalike staging hostname does not turn diagnostics on', async () => {
  const loaded = loadMessages({ search: '', hostname: 'notwebflow.io', fetch: resolves('') })

  await settle()
  selectConversation(loaded)
  await settle()
  clickIdentity(loaded, OTHER_ID)

  assert.deepEqual(loaded.warnings, [])
})

test('an SDK without custom-action support still mounts the inbox', async () => {
  const { calls, errors } = loadMessages({ search: '', actions: false })

  await settle()

  assert.equal(calls.mounted.length, 1)
  assert.deepEqual(errors, [])
})

/* ------------------- one reserved tab per member, not per click ------------ */

test('clicking two identity surfaces before the prefetch answers reserves one tab', async () => {
  let release
  const loaded = loadMessages({
    search: '',
    fetch: () => new Promise((resolve) => {
      release = () => resolve({ ok: true, status: 200, json: async () => ({ slug: 'kaeser-valencerina' }) })
    }),
  })

  await settle()
  selectConversation(loaded)
  await settle()

  // The header photo, then the header name, then a received avatar — all the
  // same member, all inside the prefetch window.
  const first = clickIdentity(loaded, OTHER_ID, 'conversationActions')
  const second = clickIdentity(loaded, OTHER_ID, 'conversationActions')
  const third = clickIdentity(loaded, OTHER_ID)

  assert.deepEqual(loaded.calls.opens, [['', '_blank']], 'exactly one tab reserved')
  assert.equal(first.openedSynchronously, true)
  assert.equal(second.openedSynchronously, false, 'the second click reserves nothing')
  assert.equal(third.openedSynchronously, false)

  release()
  await Promise.all([first.settled, second.settled, third.settled])

  assert.equal(loaded.calls.handles.length, 1)
  assert.deepEqual(loaded.calls.handles[0].hrefs, ['/hire/kaeser-valencerina'], 'steered once')
  assert.equal(loaded.calls.opens.length, 1, 'no extra tabs after the slug arrives')
  assert.equal(loaded.calls.fetches.length, 1)
})

test('a double-click on one avatar still reserves one tab', async () => {
  let release
  const loaded = loadMessages({
    search: '',
    fetch: () => new Promise((resolve) => {
      release = () => resolve({ ok: true, status: 200, json: async () => ({ slug: 'jp-test' }) })
    }),
  })

  await settle()
  const a = clickIdentity(loaded, OTHER_ID)
  const b = clickIdentity(loaded, OTHER_ID)
  await new Promise((resolve) => setImmediate(resolve))
  release()
  await Promise.all([a.settled, b.settled])

  assert.deepEqual(loaded.calls.opens, [['', '_blank']])
  assert.deepEqual(loaded.calls.handles[0].hrefs, ['/hire/jp-test'])
})

test('the reservation is released, so a later cold click can reserve again', async () => {
  const loaded = loadMessages({ search: '', fetch: resolves('') })

  await settle()
  const first = clickIdentity(loaded, OTHER_ID)
  await first.settled
  assert.equal(loaded.calls.handles[0].closed, true)

  // The empty answer was cached, so this one takes the fast path and opens
  // nothing — the point is that it is not silently swallowed by a stale
  // reservation.
  loaded.calls.opens.length = 0
  const second = clickIdentity(loaded, 'mem_second00000000000000')
  await second.settled

  assert.deepEqual(loaded.calls.opens, [['', '_blank']], 'a different member can reserve')
})

/* ------------------ a reservation that cannot be steered ------------------- */

test('a reserved tab that cannot be steered is closed, not stranded', async () => {
  const loaded = loadMessages({
    search: '',
    steerThrows: true,
    fetch: resolves('kaeser-valencerina'),
  })

  await settle()
  const click = clickIdentity(loaded, OTHER_ID)
  await click.settled

  const reserved = loaded.calls.handles[0]
  assert.equal(reserved.closed, true, 'the blank tab is closed before the fallback')
  assert.deepEqual(loaded.calls.opens, [
    ['', '_blank'],
    ['/hire/kaeser-valencerina', '_blank', 'noopener'],
  ])
})

test('a reserved tab the member closed is not replaced behind their back', async () => {
  let release
  const loaded = loadMessages({
    search: '',
    fetch: () => new Promise((resolve) => {
      release = () => resolve({ ok: true, status: 200, json: async () => ({ slug: 'kaeser-valencerina' }) })
    }),
  })

  await settle()
  const click = clickIdentity(loaded, OTHER_ID)
  await new Promise((resolve) => setImmediate(resolve))

  // The member closes the blank tab while the resolver is still working.
  loaded.calls.handles[0].close()
  release()
  await click.settled

  assert.deepEqual(loaded.calls.opens, [['', '_blank']], 'nothing re-opened')
  assert.deepEqual(loaded.calls.handles[0].hrefs, [], 'and nothing steered into a closed tab')
})

// Contact sharing reminder (v3/contact-reminder.js) opt-in after mount.
const TALENT_PLAN = { planId: 'pln_dorxata-test-free-plan-dvcg0k8o', active: true, status: 'ACTIVE' }
const PAID_BRAND_PLAN = { planId: 'pln_new-paid-plan-463h04ph', active: true, status: 'ACTIVE' }

function withPlans(plans) {
  const viewer = member()
  viewer.planConnections = plans
  return viewer
}

function spyContactReminder(loaded) {
  const attached = []
  loaded.window.attachContactReminder = (ui, role) => {
    attached.push({ ui, role })
  }
  return attached
}

test('a mounted inbox opts a Talent member in to the Starter contact reminder', async () => {
  const loaded = loadMessages({ member: withPlans([TALENT_PLAN]), search: '' })
  const attached = spyContactReminder(loaded)
  await settle()

  assert.equal(attached.length, 1)
  assert.equal(attached[0].role, 'starter')
  assert.equal(typeof attached[0].ui.mount, 'function')
  assert.equal(typeof attached[0].ui.select, 'function')
})

test('Brand, unmapped and conflicting plans all get the Brand contact reminder', async () => {
  for (const plans of [[PAID_BRAND_PLAN], [], [PAID_BRAND_PLAN, TALENT_PLAN]]) {
    const loaded = loadMessages({ member: withPlans(plans), search: '' })
    const attached = spyContactReminder(loaded)
    await settle()
    assert.deepEqual(attached.map((entry) => entry.role), ['brand'])
  }
})

test('the inbox mounts as before when the contact reminder is not on the page', async () => {
  const loaded = loadMessages({ search: '' })
  loaded.window.attachContactReminder = 'not a function'
  await settle()

  assert.equal(loaded.calls.mounted.length, 1)
  assert.deepEqual(loaded.errors, [])
})

test('a reconnected inbox opts in again, and a stale mount never does', async () => {
  let releaseFirstMount
  let mountAttempt = 0
  const firstMount = new Promise((resolve) => {
    releaseFirstMount = resolve
  })
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    onMount: () => {
      mountAttempt += 1
      return mountAttempt === 1 ? firstMount : Promise.resolve()
    },
  })
  const attached = spyContactReminder(loaded)
  await settle(2)

  const firstLifecycle = loaded.calls.authSessions[0]
  firstLifecycle.onInvalidate()
  await firstLifecycle.onReconnect()
  await settle(2)
  assert.equal(attached.length, 1)

  releaseFirstMount()
  await settle()
  assert.equal(attached.length, 1)
  assert.equal(attached[0].role, 'starter')
})

/* ------------------------- call request row (US-004) ------------------------ */

const STAGING_HOST = 'the-starters-3-0.webflow.io'
const MAIN_SRC = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/messages.js?v=1.59.732'
const MAIN_BASE = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/'

function callRequestScripts(loaded) {
  return loaded.calls.scripts.filter((script) => script.dataset.startersCallRequest === 'true')
}

// Plays the call request files arriving: each defines its global, then its
// tag's onload fires. The card buttons (US-006) record their installs.
function deliverCallRequest(loaded, install, cardActionsInstall = () => {}) {
  loaded.window.StartersCallRequestAdapter = { create() {} }
  loaded.window.StartersMessagesCallRequest = { install }
  loaded.window.StartersCallRequestCardActions = { install: cardActionsInstall }
  for (const script of callRequestScripts(loaded)) script.onload()
}

test('a Starter on the staging site loads the adapter and the row from messages.js\'s own jsDelivr ref, then installs the row after the mount', async () => {
  const installs = []
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_SRC,
  })
  await settle()

  const scripts = callRequestScripts(loaded)
  assert.deepEqual(scripts.map((script) => script.src), [
    MAIN_BASE + 'call-request-adapter.js?v=1.59.732',
    MAIN_BASE + 'messages-call-request.js?v=1.59.732',
    MAIN_BASE + 'call-request-card-actions.js?v=1.59.732',
  ])
  assert.ok(scripts.every((script) => script.async === true))
  assert.equal(loaded.calls.mounted.length, 1)

  // TalkJS selected a conversation before the row arrived.
  const selection = { conversation: { id: 'conv_shared' }, others: [{ id: OTHER_ID, name: 'Brand' }] }
  for (const handler of loaded.calls.conversationSelected) handler(selection)

  deliverCallRequest(loaded, (options) => installs.push(options))
  await settle()

  assert.equal(installs.length, 1)
  const options = installs[0]
  assert.equal(options.container, loaded.container)
  assert.equal(options.member.id, MY_ID)
  assert.equal(typeof options.session.createInbox, 'function')
  assert.equal(typeof options.inbox.mount, 'function')
  assert.equal(options.selection(), selection)
  assert.equal(options.isCurrent(), true)
  assert.deepEqual(loaded.errors, [])
})

test('the call request files keep the ref messages.js was served from', async () => {
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    hostname: STAGING_HOST,
    currentScriptSrc: 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@v1.59.733/v3/messages.js',
  })
  await settle()
  assert.deepEqual(callRequestScripts(loaded).map((script) => script.src), [
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@v1.59.733/v3/call-request-adapter.js',
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@v1.59.733/v3/messages-call-request.js',
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@v1.59.733/v3/call-request-card-actions.js',
  ])
  deliverCallRequest(loaded, () => {})
  await settle()
})

test('localhost QA loads the call request files from the page\'s own server', async () => {
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    hostname: 'localhost',
    currentScriptSrc: 'http://localhost:8080/v3/messages.js',
  })
  await settle()
  assert.deepEqual(callRequestScripts(loaded).map((script) => script.src), [
    'http://localhost:8080/v3/call-request-adapter.js',
    'http://localhost:8080/v3/messages-call-request.js',
    'http://localhost:8080/v3/call-request-card-actions.js',
  ])
  deliverCallRequest(loaded, () => {})
  await settle()
})

// Browsers keep jsDelivr files for 7 days and the staging tag URL is fixed, so
// a refresh value on the tag must reach the two files messages.js loads.
const REFRESH_SRC = MAIN_SRC + '&s=1734300000000'

test('on staging the call request files carry messages.js\'s own query, refresh marker included', async () => {
  for (const [hostname, currentScriptSrc, base, query] of [
    [STAGING_HOST, REFRESH_SRC, MAIN_BASE, '?v=1.59.732&s=1734300000000'],
    [STAGING_HOST, MAIN_BASE + 'messages.js?s=1734300000000', MAIN_BASE, '?s=1734300000000'],
    ['localhost', 'http://localhost:8080/v3/messages.js?v=dev&s=42', 'http://localhost:8080/v3/', '?v=dev&s=42'],
  ]) {
    const loaded = loadMessages({ member: withPlans([TALENT_PLAN]), search: '', hostname, currentScriptSrc })
    await settle()
    assert.deepEqual(callRequestScripts(loaded).map((script) => script.src), [
      base + 'call-request-adapter.js' + query,
      base + 'messages-call-request.js' + query,
      base + 'call-request-card-actions.js' + query,
    ], currentScriptSrc)
    deliverCallRequest(loaded, () => {})
    await settle()
    assert.deepEqual(loaded.errors, [], currentScriptSrc)
  }
})

test('an unsafe or overlong query on messages.js is dropped: the call request files load without one', async () => {
  for (const currentScriptSrc of [
    MAIN_BASE + 'messages.js?',
    MAIN_BASE + 'messages.js?v=1.59.732&next=https://evil.example/x.js',
    MAIN_BASE + 'messages.js?v=1.59.732/../../evil',
    MAIN_BASE + 'messages.js?v=%22%3E%3Cscript%3E',
    MAIN_BASE + 'messages.js?v=<script>',
    MAIN_BASE + 'messages.js?v=1 2',
    MAIN_BASE + 'messages.js?v=1?s=2',
    MAIN_BASE + 'messages.js?v=1;s=2',
    MAIN_BASE + 'messages.js?' + 'v=' + 'a'.repeat(126),
  ]) {
    const loaded = loadMessages({
      member: withPlans([TALENT_PLAN]),
      search: '',
      hostname: STAGING_HOST,
      currentScriptSrc,
    })
    await settle()
    assert.deepEqual(callRequestScripts(loaded).map((script) => script.src), [
      MAIN_BASE + 'call-request-adapter.js',
      MAIN_BASE + 'messages-call-request.js',
      MAIN_BASE + 'call-request-card-actions.js',
    ], currentScriptSrc)
    deliverCallRequest(loaded, () => {})
    await settle()
  }
  // The longest query allowed, 128 characters with its `?`, is kept.
  const longest = '?v=' + 'a'.repeat(125)
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_BASE + 'messages.js' + longest,
  })
  await settle()
  assert.deepEqual(callRequestScripts(loaded).map((script) => script.src), [
    MAIN_BASE + 'call-request-adapter.js' + longest,
    MAIN_BASE + 'messages-call-request.js' + longest,
    MAIN_BASE + 'call-request-card-actions.js' + longest,
  ])
  deliverCallRequest(loaded, () => {})
  await settle()
})

test('with JP\'s switch off, a refresh marker on the tag changes nothing on thestarters.com: the whole page does the same as without it', async () => {
  const LATEST_SRC = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/messages.js?v=1.59.732'
  // Mounted with the session owner already on the page; and downloading
  // TalkJS and the auth helper itself, so its script URLs are compared too.
  const setups = [
    ['mounted', {}],
    ['downloads', { talk: false, sessionOwner: false, localStorage: memberstackSessionHint }],
  ]
  for (const hostname of ['thestarters.com', 'www.thestarters.com']) {
    for (const [setupLabel, setup] of setups) {
      const runs = {}
      for (const [label, currentScriptSrc] of [['plain', LATEST_SRC], ['marker', LATEST_SRC + '&s=1734300000000']]) {
        const loaded = loadMessages({
          member: withPlans([TALENT_PLAN]),
          search: '?with=' + OTHER_ID,
          hostname,
          currentScriptSrc,
          callRequestStatus: SWITCH_OFF,
          ...setup,
        })
        await settle()
        runs[label] = {
          scripts: loaded.calls.scripts.map((script) => script.src),
          timers: loaded.calls.timers.map((timer) => timer.ms),
          selectionListeners: loaded.calls.conversationSelected.length,
          mounted: loaded.calls.mounted.length,
          selected: loaded.calls.selected.length,
          errors: loaded.errors,
        }
      }
      const where = hostname + ' (' + setupLabel + ')'
      assert.deepEqual(runs.marker, runs.plain, where)
      assert.ok(runs.marker.scripts.every((src) => src.indexOf('s=1734300000000') === -1), where)
      assert.ok(runs.marker.scripts.every((src) => !/call-request/.test(src)), where)
    }
  }
})

/* ---------- JP's switch ---------- */

const LATEST_SRC = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/messages.js?v=1.59.800'
const LATEST_BASE = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/'
const LIVE_HOSTS = ['thestarters.com', 'www.thestarters.com']

test('the page asks JP\'s switch once, as the member, and requests no call request file before the answer', async () => {
  for (const [hostname, currentScriptSrc, base] of [
    [STAGING_HOST, MAIN_SRC, MAIN_BASE],
    ['thestarters.com', LATEST_SRC, LATEST_BASE],
    ['www.thestarters.com', LATEST_SRC, LATEST_BASE],
  ]) {
    for (const [plan, files] of [
      [TALENT_PLAN, ['call-request-adapter.js', 'messages-call-request.js', 'call-request-card-actions.js']],
      [PAID_BRAND_PLAN, ['call-request-adapter.js', 'call-request-card-actions.js']],
    ]) {
      const answer = deferred()
      const loaded = loadMessages({
        member: withPlans([plan]), search: '', hostname, currentScriptSrc, callRequestStatus: () => answer.promise,
      })
      await settle()
      assert.equal(loaded.calls.mounted.length, 1, hostname + ': the inbox does not wait for the answer')
      assert.deepEqual(callRequestScripts(loaded), [], hostname)
      assert.equal(loaded.calls.statusAsks.length, 1, hostname)
      assert.deepEqual(plain(loaded.calls.statusAsks[0]), {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer xano-token-1' },
        body: '{}',
      })

      answer.resolve({ ok: true, status: 200, json: async () => SWITCH_ON })
      await settle()
      const query = currentScriptSrc.slice(currentScriptSrc.indexOf('?'))
      assert.deepEqual(callRequestScripts(loaded).map((script) => script.src), files.map((file) => base + file + query), hostname)
      const installed = []
      deliverCallRequest(loaded, () => installed.push('row'), () => installed.push('buttons'))
      await settle()
      assert.deepEqual(installed.sort(), plan === TALENT_PLAN ? ['buttons', 'row'] : ['buttons'], hostname)
      assert.equal(loaded.calls.statusAsks.length, 1, hostname)
      assert.deepEqual(loaded.errors, [], hostname)
    }
  }
})

test('unless the switch says on, nothing loads and nothing installs, on staging and on the live site', async () => {
  const answers = {
    off: SWITCH_OFF,
    'enabled is not the boolean true': Object.assign({}, SWITCH_ON, { enabled: 'true' }),
    'no enabled': { can_send: true, save_timezone: true },
    'an empty answer': () => Promise.resolve({ ok: true, status: 200, json: async () => null }),
    'not JSON': () => Promise.resolve({ ok: true, status: 200, json: async () => { throw new Error('bad json') } }),
    refused: () => Promise.resolve({ ok: false, status: 403, json: async () => SWITCH_ON }),
    'a server error': () => Promise.resolve({ ok: false, status: 500, json: async () => SWITCH_ON }),
    'no network': () => Promise.reject(new Error('offline')),
    'signed out twice': () => Promise.resolve({ ok: false, status: 401, json: async () => SWITCH_ON }),
  }
  for (const [label, callRequestStatus] of Object.entries(answers)) {
    for (const [hostname, currentScriptSrc] of [[STAGING_HOST, MAIN_SRC], ['www.thestarters.com', LATEST_SRC]]) {
      for (const plan of [TALENT_PLAN, PAID_BRAND_PLAN]) {
        const where = label + ', ' + hostname
        const used = []
        const loaded = loadMessages({
          member: withPlans([plan]), search: '?with=' + OTHER_ID, hostname, currentScriptSrc, callRequestStatus,
        })
        // Even with the code already on the page.
        loaded.window.StartersCallRequestAdapter = { create() { used.push('adapter') } }
        loaded.window.StartersMessagesCallRequest = { install() { used.push('row') } }
        loaded.window.StartersCallRequestCardActions = { install() { used.push('buttons') } }
        await settle()
        assert.deepEqual(callRequestScripts(loaded), [], where)
        assert.deepEqual(used, [], where)
        assert.equal(loaded.calls.mounted.length, 1, where)
        assert.equal(loaded.calls.selected.length, 1, where)
        assert.deepEqual(loaded.errors, [], where)
        if (hostname !== STAGING_HOST) assert.deepEqual(loaded.warnings, [], where)
      }
    }
  }
})

test('a switch that cannot be asked, or never answers, counts as off', async () => {
  const cases = {
    'no token helper': { xanoToken: null },
    'an empty token': { xanoToken: async () => '' },
    'a token helper that throws': { xanoToken: async () => { throw new Error('No Memberstack session') } },
  }
  for (const [label, options] of Object.entries(cases)) {
    const loaded = loadMessages({ member: withPlans([TALENT_PLAN]), search: '', hostname: 'thestarters.com', currentScriptSrc: LATEST_SRC, ...options })
    await settle()
    assert.equal(loaded.calls.statusAsks.length, 0, label)
    assert.deepEqual(callRequestScripts(loaded), [], label)
    assert.equal(loaded.calls.mounted.length, 1, label)
    assert.deepEqual(loaded.errors.concat(loaded.warnings), [], label)
  }

  const answer = deferred()
  const slow = loadMessages({
    member: withPlans([TALENT_PLAN]), search: '', hostname: 'thestarters.com', currentScriptSrc: LATEST_SRC, callRequestStatus: () => answer.promise,
  })
  await settle()
  assert.equal(fireTimers(slow, 8000), 1)
  await settle()
  answer.resolve({ ok: true, status: 200, json: async () => SWITCH_ON })
  await settle()
  assert.deepEqual(callRequestScripts(slow), [], 'a late answer changes nothing')
})

test('an expired token gets one retry with a fresh one', async () => {
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_SRC,
    callRequestStatus: (attempt) => Promise.resolve(attempt === 1
      ? { ok: false, status: 401, json: async () => ({}) }
      : { ok: true, status: 200, json: async () => SWITCH_ON }),
  })
  await settle()
  assert.deepEqual(plain(loaded.calls.tokenAsks), [[null], [{ forceRefresh: true }]])
  assert.deepEqual(loaded.calls.statusAsks.map((init) => init.headers.Authorization), ['Bearer xano-token-1', 'Bearer xano-token-2'])
  assert.equal(callRequestScripts(loaded).length, 3)
})

test('the row and the buttons get what the switch allows, and only a true allows anything', async () => {
  for (const [answer, canSend, saveTimezone] of [
    [SWITCH_ON, true, true],
    [{ enabled: true, can_send: false, has_requests: true, save_timezone: false }, false, false],
    [{ enabled: true, can_send: true, save_timezone: false }, true, false],
    [{ enabled: true, can_send: 'true', save_timezone: 1 }, false, false],
    [{ enabled: true }, false, false],
  ]) {
    const rows = []
    const buttons = []
    const loaded = loadMessages({
      member: withPlans([TALENT_PLAN]), search: '', hostname: 'www.thestarters.com', currentScriptSrc: LATEST_SRC, callRequestStatus: answer,
    })
    await settle()
    deliverCallRequest(loaded, (options) => rows.push(options.canSend), (options) => buttons.push(options.saveTimezone))
    await settle()
    assert.deepEqual([rows, buttons], [[canSend], [saveTimezone]], JSON.stringify(answer))
  }
})

test('with JP\'s switch off, a member\'s page on thestarters.com asks once and otherwise does what a page without call requests does', async () => {
  const SELECTED = { conversation: { id: 'conv_shared' }, others: [{ id: OTHER_ID, name: 'Other' }], me: { id: MY_ID } }
  for (const hostname of LIVE_HOSTS) {
    const runs = {}
    for (const [label, plans] of [['starter', [TALENT_PLAN]], ['brand', [PAID_BRAND_PLAN]], ['no plan', []]]) {
      const used = []
      const loaded = loadMessages({
        member: withPlans(plans),
        search: '?with=' + OTHER_ID,
        hostname,
        currentScriptSrc: LATEST_SRC,
        callRequestStatus: SWITCH_OFF,
      })
      loaded.window.STARTERS_DEBUG = true
      loaded.window.StartersCallRequestAdapter = { create() { used.push('adapter') } }
      loaded.window.StartersMessagesCallRequest = { install() { used.push('row') } }
      loaded.window.StartersCallRequestCardActions = { install() { used.push('buttons') } }
      await settle()
      for (const handler of loaded.calls.conversationSelected) handler(SELECTED)
      await settle()
      assert.deepEqual(used, [], hostname + ' ' + label)
      assert.equal(loaded.calls.statusAsks.length, label === 'no plan' ? 0 : 1, hostname + ' ' + label)
      runs[label] = {
        scripts: loaded.calls.scripts.map((script) => script.src),
        messageActions: [...loaded.calls.messageActions.keys()].sort(),
        mounted: loaded.calls.mounted.length,
        selected: loaded.calls.selected.length,
        errors: loaded.errors,
        warnings: loaded.warnings,
      }
    }
    assert.deepEqual(runs.starter, runs['no plan'], hostname)
    assert.deepEqual(runs.brand, runs['no plan'], hostname)
    assert.equal(runs.starter.selected, 1, hostname + ': the deep link still opens')
    assert.ok(!runs.brand.messageActions.some((action) => /call-request/.test(action)), hostname)
  }
})

test('hirethestarters.com and lookalikes never ask the switch and load nothing, not even with STARTERS_DEBUG', async () => {
  for (const hostname of [
    'hirethestarters.com', 'www.hirethestarters.com', 'notthestarters.com', 'app.thestarters.com',
    'www.thestarters.com.evil.example', 'other-site.webflow.io', 'abc.trycloudflare.com',
  ]) {
    for (const plan of [TALENT_PLAN, PAID_BRAND_PLAN]) {
      const loaded = loadMessages({ member: withPlans([plan]), search: '', hostname, currentScriptSrc: LATEST_SRC })
      loaded.window.STARTERS_DEBUG = true
      await settle()
      assert.equal(loaded.calls.statusAsks.length, 0, hostname)
      assert.deepEqual(callRequestScripts(loaded), [], hostname)
      assert.equal(loaded.calls.mounted.length, 1, hostname)
    }
  }
})

test('the switch\'s address is the one in the contract', () => {
  const contract = fs.readFileSync(require.resolve('../docs/wiring/MESSAGES-CALL-REQUEST-CONTRACT.md'), 'utf8')
  assert.ok(source.includes("'" + CALL_REQUEST_STATUS_URL + "'"))
  assert.ok(contract.includes('talkjs/call-request/status/v3'))
  for (const key of ['enabled', 'can_send', 'has_requests', 'save_timezone']) assert.ok(contract.includes('`' + key + '`'), key)
})

test('only the exact staging host counts: lookalikes and other webflow.io sites load nothing', async () => {
  for (const hostname of [
    'the-starters-3-0.webflow.io.evil.example',
    'notthe-starters-3-0.webflow.io',
    'other-site.webflow.io',
    'abc.trycloudflare.com',
  ]) {
    const loaded = loadMessages({
      member: withPlans([TALENT_PLAN]),
      search: '',
      hostname,
      currentScriptSrc: MAIN_SRC,
    })
    await settle()
    assert.deepEqual(callRequestScripts(loaded), [], hostname)
  }
})

test('the staging host upper-cased still counts as staging', async () => {
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    hostname: 'The-Starters-3-0.Webflow.io',
    currentScriptSrc: MAIN_SRC,
  })
  await settle()
  assert.equal(callRequestScripts(loaded).length, 3)
  deliverCallRequest(loaded, () => {})
  await settle()
})

test('unmapped and conflicting plans never request the call request files', async () => {
  for (const plans of [[], [PAID_BRAND_PLAN, TALENT_PLAN]]) {
    const loaded = loadMessages({
      member: withPlans(plans),
      search: '',
      hostname: STAGING_HOST,
      currentScriptSrc: MAIN_SRC,
    })
    await settle()
    assert.deepEqual(callRequestScripts(loaded), [])
    assert.equal(loaded.calls.statusAsks.length, 0)
    assert.equal(loaded.calls.mounted.length, 1)
  }
})

/* ------------------------- card buttons (US-006) ------------------------- */

const SCHEDULE_CONTROLLER = { select() {}, open: async () => true, openFor: async () => 'opened' }

// The page's messages-calls.js: install() returns the Schedule a call controller.
function withScheduleCalls(loaded) {
  loaded.window.StartersMessagesCalls = { install: () => SCHEDULE_CONTROLLER }
  return loaded
}

test('a Brand on the staging site loads the adapter and the card buttons, never the row, and installs the buttons as a Brand with the Schedule a call controller', async () => {
  const rows = []
  const buttons = []
  const loaded = withScheduleCalls(loadMessages({
    member: withPlans([PAID_BRAND_PLAN]),
    search: '',
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_SRC,
  }))
  await settle()
  assert.deepEqual(callRequestScripts(loaded).map((script) => script.src), [
    MAIN_BASE + 'call-request-adapter.js?v=1.59.732',
    MAIN_BASE + 'call-request-card-actions.js?v=1.59.732',
  ])
  // No row, so no extra selection listener: only the identity one.
  assert.equal(loaded.calls.conversationSelected.length, 1)
  deliverCallRequest(loaded, (options) => rows.push(options), (options) => buttons.push(options))
  await settle()
  assert.equal(rows.length, 0)
  assert.equal(buttons.length, 1)
  const options = buttons[0]
  assert.equal(options.role, 'brand')
  assert.equal(options.container, loaded.container)
  assert.equal(typeof options.inbox.mount, 'function')
  assert.equal(options.isCurrent(), true)
  assert.deepEqual(loaded.errors, [])
})

test('the Brand\'s card buttons get the Schedule a call controller messages-calls.js returned', async () => {
  const buttons = []
  // messages-calls.js arrives with the page, before the mount reads it.
  const loaded = withScheduleCalls(loadMessages({ member: withPlans([PAID_BRAND_PLAN]), search: '', hostname: STAGING_HOST, currentScriptSrc: MAIN_SRC }))
  await settle()
  deliverCallRequest(loaded, () => {}, (options) => buttons.push(options))
  await settle()
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].calls, SCHEDULE_CONTROLLER)
})

test('a Starter on the staging site gets the card buttons too, as a Starter, so a forged card\'s buttons are refused', async () => {
  const buttons = []
  const rows = []
  const loaded = loadMessages({ member: withPlans([TALENT_PLAN]), search: '', hostname: STAGING_HOST, currentScriptSrc: MAIN_SRC })
  await settle()
  deliverCallRequest(loaded, (options) => rows.push(options), (options) => buttons.push(options))
  await settle()
  assert.equal(rows.length, 1)
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].role, 'starter')
  assert.equal(buttons[0].calls, null)
})

test('a card buttons file that fails to load leaves the row and the inbox working', async () => {
  const rows = []
  const loaded = loadMessages({ member: withPlans([TALENT_PLAN]), search: '?with=' + OTHER_ID, hostname: STAGING_HOST, currentScriptSrc: MAIN_SRC })
  await settle()
  const [adapter, row, buttons] = callRequestScripts(loaded)
  loaded.window.StartersCallRequestAdapter = { create() {} }
  loaded.window.StartersMessagesCallRequest = { install: (options) => rows.push(options) }
  adapter.onload()
  row.onload()
  buttons.onerror()
  await settle()
  assert.equal(rows.length, 1)
  assert.equal(loaded.calls.mounted.length, 1)
  assert.equal(loaded.calls.selected.length, 1)
  assert.deepEqual(loaded.errors, [])
  assert.ok(loaded.warnings.some((line) => /card buttons did not start/.test(line)))
})

test('a stale mount never installs the card buttons', async () => {
  const buttons = []
  let releaseFirstMount
  let mountAttempt = 0
  const firstMount = new Promise((resolve) => {
    releaseFirstMount = resolve
  })
  const loaded = loadMessages({
    member: withPlans([PAID_BRAND_PLAN]),
    search: '',
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_SRC,
    onMount: () => {
      mountAttempt += 1
      return mountAttempt === 1 ? firstMount : Promise.resolve()
    },
  })
  await settle(2)
  deliverCallRequest(loaded, () => {}, (options) => buttons.push(options))
  const firstLifecycle = loaded.calls.authSessions[0]
  firstLifecycle.onInvalidate()
  await firstLifecycle.onReconnect()
  await settle()
  releaseFirstMount()
  await settle()
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].isCurrent(), true)
  assert.equal(callRequestScripts(loaded).length, 2)
})

test('messages.js served from anywhere but the repository\'s jsDelivr v3 folder loads nothing', async () => {
  for (const currentScriptSrc of [
    undefined,
    'https://cdn.jsdelivr.net/gh/someone-else/starters-webflow@main/v3/messages.js',
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v2/messages.js',
    'http://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/messages.js',
    'https://evil.example/gh/the-starters/starters-webflow@main/v3/messages.js',
    'https://the-starters-3-0.webflow.io/v3/messages.js',
    'https://www.thestarters.com/v3/messages.js',
  ]) {
    for (const hostname of [STAGING_HOST, 'www.thestarters.com']) {
      const loaded = loadMessages({
        member: withPlans([TALENT_PLAN]),
        search: '',
        hostname,
        currentScriptSrc,
      })
      await settle()
      assert.deepEqual(callRequestScripts(loaded), [], hostname + ' ' + String(currentScriptSrc))
      assert.equal(loaded.calls.statusAsks.length, 0, hostname + ' ' + String(currentScriptSrc))
    }
  }
})

test('a call request file that fails to load leaves the inbox working, with no error and no install', async () => {
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '?with=' + OTHER_ID,
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_SRC,
  })
  await settle()
  const [adapter, row] = callRequestScripts(loaded)
  loaded.window.StartersCallRequestAdapter = { create() {} }
  adapter.onload()
  row.onerror()
  await settle()

  assert.equal(loaded.calls.mounted.length, 1)
  assert.equal(loaded.calls.selected.length, 1)
  assert.equal(loaded.container.children.length, 0)
  assert.deepEqual(loaded.errors, [])
  assert.ok(loaded.warnings.some((line) => /call request row did not start/.test(line)))
})

test('a call request file that never arrives gives up after 15 seconds without touching the inbox', async () => {
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_SRC,
  })
  await settle()
  const timers = loaded.calls.timers.filter((timer) => timer.ms === 15000)
  assert.ok(timers.length >= 2)
  timers.forEach((timer) => timer.fire())
  await settle()

  assert.equal(loaded.calls.mounted.length, 1)
  assert.deepEqual(loaded.errors, [])
  assert.ok(loaded.warnings.some((line) => /call request row did not start/.test(line)))
  // Late arrivals change nothing.
  deliverCallRequest(loaded, () => {
    throw new Error('must not install')
  })
  await settle()
})

test('a row whose install throws leaves the inbox and the deep link working', async () => {
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '?with=' + OTHER_ID,
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_SRC,
  })
  await settle()
  deliverCallRequest(loaded, () => {
    throw new Error('panel refused')
  })
  await settle()

  assert.equal(loaded.calls.mounted.length, 1)
  assert.equal(loaded.calls.selected.length, 1)
  assert.deepEqual(loaded.errors, [])
})

test('a stale mount never installs the call request row', async () => {
  const installs = []
  let releaseFirstMount
  let mountAttempt = 0
  const firstMount = new Promise((resolve) => {
    releaseFirstMount = resolve
  })
  const loaded = loadMessages({
    member: withPlans([TALENT_PLAN]),
    search: '',
    hostname: STAGING_HOST,
    currentScriptSrc: MAIN_SRC,
    onMount: () => {
      mountAttempt += 1
      return mountAttempt === 1 ? firstMount : Promise.resolve()
    },
  })
  await settle(2)
  deliverCallRequest(loaded, (options) => installs.push(options))
  const firstLifecycle = loaded.calls.authSessions[0]
  firstLifecycle.onInvalidate()
  await firstLifecycle.onReconnect()
  await settle()
  releaseFirstMount()
  await settle()

  // Only the reconnected mount installs, once; the scripts load once.
  assert.equal(installs.length, 1)
  assert.equal(installs[0].isCurrent(), true)
  assert.equal(callRequestScripts(loaded).length, 3)
})
