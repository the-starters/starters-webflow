const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const DIR = __dirname
const PROVENANCE = JSON.parse(fs.readFileSync(path.join(DIR, 'live-body-provenance.json'), 'utf8'))
const PAGES = ['/build-profile/consult', '/build-profile/full-profile']
const EXPECTED_CAPTURE = {
  capturedAt: '2026-08-12T11:12:45+08:00',
  siteId: '69c573f20f82bd0f3384032c',
  pages: {
    '/build-profile/consult': {
      pageId: '6a3e73ae5f60c547e5e9d041',
      lastUpdated: '2026-08-11T05:31:31.807Z',
      scripts: {
        'profile-photo.js': { index: 35, characters: 6026, sha256: '213646b19cc04f2b87375afeb303cc7ebe1f598cd5ffa4ce471b7c4ca895cf5c' },
        'portfolio-crud.js': { index: 36, characters: 37410, sha256: '7ab803c9890b802f154c6f5c3f0a6d5906624f71b9683153b2f5798617e1070d' },
        'portfolio-list.js': { index: 37, characters: 3590, sha256: 'ddbc94bf09e237e7fc016b73c3ab0a4f361e38ba5105840c4c568886841b3255' },
        'company-autocomplete.js': { index: 38, characters: 11677, sha256: 'eb426e9899ccfc9976c5eb061930f122d54542fa33f4453a0602aae48f842f4c' },
        'work-dates.js': { index: 39, characters: 1685, sha256: '4d8aa2dbd4c7668f37430a73c92049a7a5fa566d99915f5e45a61be5dac0c321' },
        'company-experience-crud.js': { index: 40, characters: 30068, sha256: '6dc7fa7306d9558fb493cb6a6cfd6196659e0b7005c6d49831ffcc5f3261b5d3' },
        'field-counters.js': { index: 46, characters: 4127, sha256: 'decbf5b49d1006f8a857602a33e2d89a6270fa8b9355d6311d16188f6a4bfe83' },
        'bio-editor.js': { index: 47, characters: 7604, sha256: '91671c4ed05806b2ed306f50c265954ef0c36714f59c77f721e2510370c9273f' },
        'grouped-selects.js': { index: 48, characters: 1405, sha256: 'e80bb01f28a43ebcb5b28e8ea733bac273985ddfa3235179cdfc6a9a5168ae84' },
      },
    },
    '/build-profile/full-profile': {
      pageId: '6a01b0ef0dd420942a5f964a',
      lastUpdated: '2026-08-07T16:41:01.947Z',
      scripts: {
        'profile-photo.js': { index: 36, characters: 6026, sha256: '213646b19cc04f2b87375afeb303cc7ebe1f598cd5ffa4ce471b7c4ca895cf5c' },
        'portfolio-crud.js': { index: 37, characters: 37410, sha256: '7ab803c9890b802f154c6f5c3f0a6d5906624f71b9683153b2f5798617e1070d' },
        'portfolio-list.js': { index: 38, characters: 3590, sha256: 'ddbc94bf09e237e7fc016b73c3ab0a4f361e38ba5105840c4c568886841b3255' },
        'company-autocomplete.js': { index: 39, characters: 11677, sha256: 'eb426e9899ccfc9976c5eb061930f122d54542fa33f4453a0602aae48f842f4c' },
        'work-dates.js': { index: 40, characters: 1685, sha256: '4d8aa2dbd4c7668f37430a73c92049a7a5fa566d99915f5e45a61be5dac0c321' },
        'company-experience-crud.js': { index: 41, characters: 30068, sha256: '6dc7fa7306d9558fb493cb6a6cfd6196659e0b7005c6d49831ffcc5f3261b5d3' },
        'field-counters.js': { index: 47, characters: 4127, sha256: 'decbf5b49d1006f8a857602a33e2d89a6270fa8b9355d6311d16188f6a4bfe83' },
        'bio-editor.js': { index: 48, characters: 7604, sha256: '91671c4ed05806b2ed306f50c265954ef0c36714f59c77f721e2510370c9273f' },
        'grouped-selects.js': { index: 49, characters: 1405, sha256: 'e80bb01f28a43ebcb5b28e8ea733bac273985ddfa3235179cdfc6a9a5168ae84' },
      },
    },
  },
}
const EXPECTED_CANDIDATES = {
  sourceCommit: 'working-tree@ce40d0270e6e19348b4a85735f7a24cd9936bd19',
  files: {
    'profile-photo.js': { path: 'v3/build-profile/profile-photo.js', bytes: 17068, sha256: '80ea650a42f51597d0df5d7b49d3195b9ae5634203de9bcf0c66bde9e2d147ab' },
    'portfolio-crud.js': { path: 'v3/build-profile/portfolio-crud.js', bytes: 39393, sha256: '0521b262be9da89fc5e5fe0e80d9195a51aac4d85b339aaf002e19544f6aa94d' },
    'portfolio-list.js': { path: 'v3/build-profile/portfolio-list.js', bytes: 4103, sha256: 'fbe44b85ee70713085a38bc79f94c0d71c5edd6a239ceee3c2bb7608273e994c' },
    'company-autocomplete.js': { path: 'v3/build-profile/company-autocomplete.js', bytes: 14773, sha256: '92e8029557b57fa4f29fa218586988d1363f07eab008971327386bdb2427d1b3' },
    'work-dates.js': { path: 'v3/build-profile/work-dates.js', bytes: 2700, sha256: '4bf43605286b1f6dd796f8227a3f72e7c43aea5f41131f21bd78c283473002b6' },
    'company-experience-crud.js': { path: 'v3/build-profile/company-experience-crud.js', bytes: 63292, sha256: 'e771061fbb8480cb18852b76dd5f54219f3abf2f622096afbe6788bb949a28a0' },
    'field-counters.js': { path: 'v3/build-profile/field-counters.js', bytes: 6068, sha256: '9fa4687ca8fff0ccf51edd215b58472aea14c5e1a4bdf34bd3d090de843e89aa' },
    'bio-editor.js': { path: 'v3/build-profile/bio-editor.js', bytes: 12246, sha256: 'df9f20286ded40b99a04dfe9e9cae41a9737b351ef6e55dda0f7b346091082cc' },
    'grouped-selects.js': { path: 'v3/build-profile/grouped-selects.js', bytes: 1649, sha256: '9fc122b55ae5a0e40bbea47932fbb446d74de656d7818cc3744511adc0a8db22' },
  },
}

function source(file) {
  return fs.readFileSync(path.join(DIR, file), 'utf8')
}

function executableBody(file) {
  const text = source(file)
  const marker = text.indexOf('*/')
  assert.notEqual(marker, -1, `${file} metadata boundary`)
  return `\n${text.slice(marker + 3, -1)}`
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

test('both authenticated live captures preserve their immutable evidence', () => {
  assert.deepEqual({
    capturedAt: PROVENANCE.capturedAt,
    siteId: PROVENANCE.siteId,
    pages: PROVENANCE.pages,
  }, EXPECTED_CAPTURE)
})

test('candidate asset hashes identify current Git blobs, not live captures', () => {
  assert.match(PROVENANCE.captureMethod, /Authenticated published-page HTML/)
  assert.match(PROVENANCE.candidateAssets.hashMethod, /not authenticated Webflow captures/)
  assert.deepEqual({
    sourceCommit: PROVENANCE.candidateAssets.sourceCommit,
    files: PROVENANCE.candidateAssets.files,
  }, EXPECTED_CANDIDATES)

  for (const [file, candidate] of Object.entries(PROVENANCE.candidateAssets.files)) {
    const bytes = fs.readFileSync(path.resolve(DIR, '../..', candidate.path))
    assert.equal(bytes.length, candidate.bytes, file)
    assert.equal(sha256(bytes), candidate.sha256, file)
  }

  assert.notEqual(
    PROVENANCE.pages[PAGES[0]].scripts['profile-photo.js'].sha256,
    PROVENANCE.candidateAssets.files['profile-photo.js'].sha256,
  )
})

test('each candidate controller remains valid as a standalone classic script', () => {
  for (const file of Object.keys(PROVENANCE.pages[PAGES[0]].scripts)) {
    assert.doesNotThrow(() => new vm.Script(source(file), { filename: file }), file)
  }
})

test('controllers boot against native markup without creating forms or excluded requests', async () => {
  for (const file of Object.keys(PROVENANCE.pages[PAGES[0]].scripts)) {
    const listeners = []
    const created = []
    const requests = []
    const document = {
      addEventListener(type, listener) { listeners.push({ type, listener }) },
      createElement(tag) { created.push(tag); return { addEventListener() {}, style: {} } },
      querySelector() { return null },
      querySelectorAll() { return [] },
    }
    const ready = (callback) => listeners.push({ type: 'DOMContentLoaded', listener: callback })
    const dollar = () => ({ ready, each() {}, find: () => ({ each() {} }) })
    const window = {
      addEventListener() {},
      document,
      fetch: async (url) => { requests.push(String(url)); return { ok: true, json: async () => ({}) } },
      location: { pathname: '/build-profile/consult' },
      setTimeout,
    }
    const context = vm.createContext({
      $: dollar, console, document, fetch: window.fetch, fillRefLists: async () => {}, FormData,
      groupDropdownOptions() {}, qs: document.querySelector, qsa: document.querySelectorAll,
      setTimeout, URL, waitForMember() {}, window,
    })

    new vm.Script(source(file), { filename: file }).runInContext(context)
    for (const { type, listener } of listeners) {
      if (type === 'DOMContentLoaded') await listener()
    }

    assert.equal(created.includes('form'), false, `${file} created a form`)
    assert.equal(requests.some((url) => /availability|booking|paid[_-]?call|free-consulting/i.test(url)), false, file)
  }
})

for (const file of ['portfolio-crud.js', 'portfolio-list.js']) {
  test(`${file} boots only on exact Build Profile routes`, async () => {
    async function boot(pathname) {
      const listeners = []
      const requests = []
      let memberWaits = 0
      let selectorReads = 0
      const document = {
        addEventListener(type, listener) { listeners.push({ type, listener }) },
        querySelector() { selectorReads += 1; return null },
        querySelectorAll() { selectorReads += 1; return [] },
      }
      const window = {
        addEventListener() {},
        document,
        location: { pathname },
      }
      const context = vm.createContext({
        console,
        document,
        fetch: async (url) => { requests.push(String(url)); return { ok: true, json: async () => ({}) } },
        FormData,
        MEMBER: { id: 'test-member' },
        qs: document.querySelector,
        qsa: document.querySelectorAll,
        setTimeout,
        URL,
        waitForMember(callback) { memberWaits += 1; return callback() },
        window,
      })

      new vm.Script(source(file), { filename: file }).runInContext(context)
      for (const { type, listener } of listeners.slice()) {
        if (type === 'DOMContentLoaded') await listener()
      }

      return { memberWaits, requests, selectorReads }
    }

    for (const pathname of [
      '/starter-edit-profile',
      '/starter-edit-profile/',
      '/build-profile',
      '/build-profile/consult/preview',
      '/build-profile/full-profile-copy',
      '',
    ]) {
      assert.deepEqual(await boot(pathname), {
        memberWaits: 0,
        requests: [],
        selectorReads: 0,
      }, pathname)
    }

    for (const pathname of [
      '/build-profile/consult',
      '/build-profile/consult/',
      '/build-profile/full-profile',
      '/build-profile/full-profile/',
    ]) {
      const result = await boot(pathname)
      assert.equal(result.memberWaits, 1, pathname)
      assert.ok(result.selectorReads > 0, pathname)
      assert.deepEqual(result.requests, [], pathname)
    }
  })
}

test('nested Build portfolio assets stay inert while Edit portfolio assets own Edit Profile', async () => {
  const listeners = []
  const requests = []
  let memberWaits = 0
  let selectorReads = 0
  const document = {
    addEventListener(type, listener) { listeners.push({ type, listener }) },
    querySelector() { selectorReads += 1; return null },
    querySelectorAll() { selectorReads += 1; return [] },
  }
  const window = {
    addEventListener() {},
    document,
    location: { pathname: '/starter-edit-profile' },
  }
  const context = vm.createContext({
    activeProfile: {},
    console,
    document,
    Event: class Event {},
    fetch: async (url) => { requests.push(String(url)); return { ok: true, json: async () => ({}) } },
    FormData,
    MEMBER: { id: 'test-member' },
    qs: document.querySelector,
    qsa: document.querySelectorAll,
    setTimeout,
    URL,
    waitForMember(callback) { memberWaits += 1; return callback() },
    window,
  })

  for (const file of ['portfolio-crud.js', 'portfolio-list.js']) {
    new vm.Script(source(file), { filename: file }).runInContext(context)
  }
  for (const file of ['portfolio-crud.js', 'portfolio-list.js']) {
    const asset = path.resolve(DIR, '../starter-edit-profile', file)
    new vm.Script(fs.readFileSync(asset, 'utf8'), { filename: `edit-${file}` }).runInContext(context)
  }

  for (const { type, listener } of listeners.slice()) {
    if (type === 'DOMContentLoaded') await listener()
  }

  assert.equal(memberWaits, 2)
  assert.ok(selectorReads > 0)
  assert.deepEqual(requests, [])
})

test('profile consumers wait for canonical fallback before their first read', () => {
  const listeners = new Map()
  let insertedScript
  let profileReads = 0
  const document = {
    currentScript: { src: 'https://cdn.example.test/v3/build-profile/profile-photo.js' },
    addEventListener() {},
    createElement() {
      insertedScript = {
        addEventListener(type, listener) { listeners.set(type, listener) },
      }
      return insertedScript
    },
    head: { appendChild() {} },
  }
  const window = {
    location: { pathname: '/build-profile/full-profile' },
    document,
    waitProfileData(callback) { profileReads += 1; callback() },
  }
  const context = vm.createContext({
    console, document, URL, waitForMember() {}, window,
  })

  new vm.Script(source('profile-photo.js'), { filename: 'profile-photo.js' }).runInContext(context)
  context.waitProfileData = window.waitProfileData
  window.waitProfileData(() => {})
  assert.equal(profileReads, 0)

  window.__tsReleaseBuildProfileCanonical()
  assert.equal(profileReads, 1)
  assert.equal(window.waitProfileData.name, 'waitProfileData')
  assert.ok(insertedScript)
})

test('profile-photo.js loads the canonical hydrator only on Build Profile routes', () => {
  function boot(pathname) {
    const inserted = []
    const domReady = []
    function waitProfileData(callback) { callback() }
    const document = {
      currentScript: { src: 'https://cdn.example.test/v3/build-profile/profile-photo.js' },
      addEventListener(type, listener) { if (type === 'DOMContentLoaded') domReady.push(listener) },
      createElement() { return { addEventListener() {} } },
      head: { appendChild(node) { inserted.push(node) } },
    }
    const window = { location: { pathname }, document, waitProfileData }
    vm.runInContext(source('profile-photo.js'), vm.createContext({
      console, document, URL, waitForMember() {}, window,
    }), { filename: 'profile-photo.js' })
    return { inserted, domReady, window, waitProfileData }
  }

  for (const pathname of ['/starter-edit-profile', '/starter-edit-profile-test', '/build-profile', '']) {
    const result = boot(pathname)
    assert.equal(result.inserted.length, 0, pathname)
    assert.equal(result.window.waitProfileData, result.waitProfileData, pathname)
    assert.equal(result.window.__tsCanonicalProfileHydratorLoading, undefined, pathname)
    assert.equal(result.domReady.length, 1, `${pathname}: the photo upload still boots`)
  }

  for (const pathname of ['/build-profile/full-profile', '/build-profile/consult', '/build-profile/full-profile-test', '/build-profile/consult-test']) {
    const result = boot(pathname)
    assert.equal(result.inserted.length, 1, pathname)
    assert.equal(result.inserted[0].src, 'https://cdn.example.test/v3/build-profile/canonical-profile-hydrator.js', pathname)
    assert.equal(result.domReady.length, 1, pathname)
  }
})
