'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(path.join(__dirname, 'shared-session.js'), 'utf8')
const NOW = 1_800_000_000 // seconds
const DAY = 86400

function jwt(id, { iat = NOW - DAY, exp = NOW + 10 * DAY } = {}) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'RS256' })}.${part({ id, iat, exp })}.sig`
}

/** One browser: a root-domain cookie jar shared by hosts, localStorage per host. */
function browser({ cookies = {}, stores = {}, cookiesBlocked = false, maxCookie = 4096 } = {}) {
  const jar = new Map(Object.entries(cookies).map(([name, value]) => [name, { value }]))
  const writes = []
  const storeOf = (host) => (stores[host] ??= {})
  return {
    jar,
    writes,
    storeOf,
    cookie: (name) => jar.get(name)?.value ?? null,
    load(mode, { host = 'www.thestarters.com', protocol = 'https:' } = {}) {
      const store = storeOf(host)
      const document = {
        currentScript: { getAttribute: () => mode },
        get cookie() {
          return [...jar].map(([name, { value }]) => `${name}=${value}`).join('; ')
        },
        set cookie(text) {
          const [pair, ...attributes] = text.split('; ')
          const at = pair.indexOf('=')
          const name = pair.slice(0, at)
          const value = pair.slice(at + 1)
          const options = Object.fromEntries(attributes.map((item) => item.split('=')))
          writes.push({ name, value, options })
          assert.equal(options.domain, 'thestarters.com')
          if (cookiesBlocked || pair.length > maxCookie) return
          if (Date.parse(options.expires) <= NOW * 1000) jar.delete(name)
          else jar.set(name, { value, expires: Date.parse(options.expires) / 1000 })
        },
      }
      class FakeDate extends Date {
        constructor(...args) {
          super(...(args.length ? args : [NOW * 1000]))
        }
        static now() {
          return NOW * 1000
        }
      }
      const window = {
        location: { hostname: host, protocol },
        atob: (text) => Buffer.from(text, 'base64').toString('binary'),
        localStorage: {
          getItem: (key) => (key in store ? store[key] : null),
          setItem: (key, value) => void (store[key] = value),
          removeItem: (key) => void delete store[key],
        },
      }
      vm.runInNewContext(SOURCE, { window, document, Date: FakeDate })
      return window.memberstackConfig
    },
  }
}

const www = 'www.thestarters.com'
const EXPECTED = {
  useCookies: true,
  setCookieOnRootDomain: true,
  domain: 'https://memberstack-client.thestarters.com',
}

test('the file can be pasted inside a script element', () => {
  assert.doesNotMatch(SOURCE, /<\/script|<!--/i)
})

test('off, missing and unknown modes change nothing', () => {
  for (const mode of ['off', null, 'ON', 'true']) {
    const token = jwt('mem_a')
    const b = browser({ stores: { [www]: { '_ms-mid': token } } })
    assert.equal(b.load(mode), undefined)
    assert.equal(b.storeOf(www)['_ms-mid'], token)
    assert.equal(b.writes.length, 0)
  }
})

test('other hosts and http keep the normal Memberstack storage', () => {
  for (const place of [
    { host: 'the-starters-3-0.webflow.io' },
    { host: 'notthestarters.com' },
    { host: 'thestarters.com.evil.com' },
    { protocol: 'http:' },
  ]) {
    const b = browser()
    assert.equal(b.load('on', place), undefined)
    assert.equal(b.writes.length, 0)
  }
})

test('on moves an existing session to the cookie until the token ends', () => {
  const token = jwt('mem_a')
  const b = browser({ stores: { [www]: { '_ms-mid': token, '_ms-mem': '{"id":"mem_a"}' } } })
  assert.deepEqual({ ...b.load('on') }, EXPECTED)
  assert.equal(b.cookie('_ms-mid'), token)
  assert.equal(b.jar.get('_ms-mid').expires, NOW + 10 * DAY)
  assert.equal(b.storeOf(www)['_ms-mid'], undefined)
  assert.equal(b.storeOf(www)['_ms-mem'], '{"id":"mem_a"}')
})

test('on renews the cookie on every load, with the attributes Memberstack uses', () => {
  const token = jwt('mem_a')
  const b = browser({ cookies: { '_ms-mid': token } })
  b.load('on')
  const write = b.writes.find(({ name }) => name === '_ms-mid')
  assert.equal(write.value, token)
  assert.equal(write.options.path, '/')
  assert.equal(write.options.samesite, 'strict')
  assert.ok('secure' in write.options)
})

test('the newer session wins when both stores have one', () => {
  const old = jwt('mem_a', { iat: NOW - 5 * DAY })
  const fresh = jwt('mem_b', { iat: NOW - 60 })
  const a = browser({ cookies: { '_ms-mid': fresh }, stores: { [www]: { '_ms-mid': old, '_ms-mem': '{"id":"mem_a"}' } } })
  a.load('on')
  assert.equal(a.cookie('_ms-mid'), fresh)
  assert.equal(a.storeOf(www)['_ms-mid'], undefined)
  assert.equal(a.storeOf(www)['_ms-mem'], undefined, 'the other account is not cached')

  const b = browser({ cookies: { '_ms-mid': old }, stores: { [www]: { '_ms-mid': fresh } } })
  b.load('on')
  assert.equal(b.cookie('_ms-mid'), fresh)
})

test('a sign-out on the app also ends an old www session', () => {
  const b = browser({
    cookies: { starters_signed_out: String(NOW - 60) },
    stores: { [www]: { '_ms-mid': jwt('mem_a'), '_ms-mem': '{"id":"mem_a"}' } },
  })
  b.load('on')
  assert.equal(b.cookie('_ms-mid'), null)
  assert.deepEqual(b.storeOf(www), {})
})

test('a session from after that sign-out is kept', () => {
  const token = jwt('mem_a', { iat: NOW - 30 })
  const b = browser({
    cookies: { starters_signed_out: String(NOW - 60) },
    stores: { [www]: { '_ms-mid': token } },
  })
  b.load('on')
  assert.equal(b.cookie('_ms-mid'), token)
})

test('an ended or unreadable old token is never shared', () => {
  for (const token of [jwt('mem_a', { exp: NOW - 1 }), 'broken', 'a.b.c']) {
    const b = browser({ stores: { [www]: { '_ms-mid': token } } })
    b.load('on')
    assert.equal(b.cookie('_ms-mid'), null)
    assert.equal(b.storeOf(www)['_ms-mid'], undefined)
  }
})

test('blocked cookies or a token that is too large keep the member signed in', () => {
  const token = jwt('mem_a')
  const blocked = browser({ cookiesBlocked: true, stores: { [www]: { '_ms-mid': token } } })
  assert.equal(blocked.load('on'), undefined)
  assert.equal(blocked.storeOf(www)['_ms-mid'], token)

  const large = browser({ maxCookie: 60, stores: { [www]: { '_ms-mid': token } } })
  large.load('on')
  assert.equal(large.storeOf(www)['_ms-mid'], token)
})

test('reverse moves the session back and deletes the shared cookie', () => {
  const token = jwt('mem_a')
  const b = browser({ cookies: { '_ms-mid': token, starters_signed_out: '1' } })
  assert.equal(b.load('reverse'), undefined)
  assert.equal(b.storeOf(www)['_ms-mid'], token)
  assert.equal(b.cookie('_ms-mid'), null)
})

test('reverse drops sessions from before the app sign-out, on every load', () => {
  const marker = NOW - 60
  for (const iat of [NOW - DAY, marker]) {
    const old = jwt('mem_a', { iat })
    for (const cookies of [{}, { '_ms-mid': old }]) {
      for (const store of [{}, { '_ms-mid': old, '_ms-mem': '{"id":"mem_a"}' }]) {
        const b = browser({
          cookies: { ...cookies, starters_signed_out: String(marker) },
          stores: { [www]: { ...store } },
        })
        b.load('reverse')
        assert.deepEqual(b.storeOf(www), {})
        assert.equal(b.cookie('_ms-mid'), null)
        assert.equal(b.cookie('starters_signed_out'), String(marker))

        b.storeOf(www)['_ms-mid'] = old
        b.load('reverse')
        assert.deepEqual(b.storeOf(www), {})
      }
    }
  }
})

test('reverse keeps a sign-in from after the app sign-out', () => {
  const old = jwt('mem_a')
  const fresh = jwt('mem_b', { iat: NOW - 30 })
  for (const [cookie, local] of [[fresh, old], [old, fresh], [null, fresh], [fresh, null]]) {
    const b = browser({
      cookies: { starters_signed_out: String(NOW - 60), ...(cookie && { '_ms-mid': cookie }) },
      stores: { [www]: { '_ms-mem': '{"id":"mem_b"}', ...(local && { '_ms-mid': local }) } },
    })
    b.load('reverse')
    b.load('reverse')
    assert.deepEqual(b.storeOf(www), { '_ms-mid': fresh, '_ms-mem': '{"id":"mem_b"}' })
    assert.equal(b.cookie('_ms-mid'), null)
  }
})

test('reverse does not keep the cached member of another account', () => {
  const token = jwt('mem_b')
  const b = browser({
    cookies: { '_ms-mid': token },
    stores: { [www]: { '_ms-mem': '{"id":"mem_a"}' } },
  })
  b.load('reverse')
  assert.deepEqual(b.storeOf(www), { '_ms-mid': token })
})

test('reverse keeps a newer local session, and does nothing when signed out', () => {
  const fresh = jwt('mem_b', { iat: NOW - 60 })
  const b = browser({ cookies: { '_ms-mid': jwt('mem_a') }, stores: { [www]: { '_ms-mid': fresh } } })
  b.load('reverse')
  assert.equal(b.storeOf(www)['_ms-mid'], fresh)
  assert.equal(b.cookie('_ms-mid'), null)

  const empty = browser()
  empty.load('reverse')
  assert.deepEqual(empty.storeOf(www), {})
})
