// Unit tests for the staging /messages check's pure helpers, the in-page probe
// and the page functions. Deterministic: no network, no Chrome.
//   node --test scripts/staging-messages-e2e.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  CHECKS,
  CHECK_TIMEOUT_MS,
  CONVERSATION_ENV,
  CREDENTIAL_ENV,
  EXIT_CODES,
  MESSAGES_CLIENT_OWNER,
  PROBE_KEY,
  PROBE_SOURCE,
  STAGING_ORIGIN,
  authorizeSettled,
  chromeArgs,
  credentialChecks,
  errorReason,
  evaluateAuthorized,
  evaluateCanary,
  evaluateInboxMount,
  evaluateSelected,
  evaluateSharedConversation,
  evaluateSmoke,
  exitCodeFor,
  fail,
  fetchCanary,
  formatLine,
  formatSummary,
  inboxSettled,
  installMessagesProbe,
  isStagingUrl,
  isTalkJsHost,
  main,
  messagesUrlFor,
  nextPointsToMessages,
  pageCurrentMemberId,
  pageLogin,
  pageMessagesState,
  pageProbeInstalled,
  parseArgs,
  parseCredentials,
  parseDevToolsActivePort,
  parseDevToolsUrl,
  pass,
  resolveChromePath,
  sanitize,
  selectionSettled,
  sensitiveValues,
  stagingUrl,
  withWait,
} from './staging-messages-e2e.mjs';

// Obviously fake fixtures. None of these is a real account or token.
const STARTER_ID = 'mem_sb_starterFixture01';
const BRAND_ID = 'mem_sb_brandFixture02';
const CONVERSATION_ID = 'conv_fixture_123';
const FULL_ENV = {
  [CREDENTIAL_ENV.starter.email]: 'starter.fixture@example.test',
  [CREDENTIAL_ENV.starter.password]: 'fixture-pass-one',
  [CREDENTIAL_ENV.brand.email]: 'brand.fixture@example.test',
  [CREDENTIAL_ENV.brand.password]: 'fixture-pass-two',
};
const ALL_ENV_NAMES = [
  CREDENTIAL_ENV.starter.email,
  CREDENTIAL_ENV.starter.password,
  CREDENTIAL_ENV.brand.email,
  CREDENTIAL_ENV.brand.password,
];

// Runs main() with console.log captured. Only used where setup fails before
// any network request or browser launch.
async function runMain(argv, env) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const code = await main(argv, env);
    return { code, lines };
  } finally {
    console.log = original;
  }
}

// --- Host guard --------------------------------------------------------------

test('only https on the exact staging host counts as staging', () => {
  assert.equal(isStagingUrl('https://the-starters-3-0.webflow.io/messages'), true);
  assert.equal(isStagingUrl('https://the-starters-3-0.webflow.io:443/login?next=%2Fmessages'), true);
  for (const url of [
    'https://thestarters.com/messages',
    'https://www.thestarters.com/messages',
    'http://the-starters-3-0.webflow.io/messages',
    'https://the-starters-3-0.webflow.io.evil.example/messages',
    'https://evil-the-starters-3-0.webflow.io/messages',
    'https://x.the-starters-3-0.webflow.io/messages',
    'https://the-starters-3-0.webflow.io:8443/messages',
    'https://user@the-starters-3-0.webflow.io/messages',
    'https://the-starters-3-0.webflow.io@evil.example/messages',
    'about:blank',
    'not a url',
    '',
  ]) {
    assert.equal(isStagingUrl(url), false, url);
  }
});

test('stagingUrl resolves paths against staging and refuses other hosts', () => {
  assert.equal(stagingUrl('/messages'), 'https://the-starters-3-0.webflow.io/messages');
  assert.equal(stagingUrl('/login'), 'https://the-starters-3-0.webflow.io/login');
  assert.throws(() => stagingUrl('https://thestarters.com/messages'), /outside the staging site/);
  assert.throws(() => stagingUrl('//evil.example/messages'), /outside the staging site/);
  assert.throws(() => stagingUrl('http://the-starters-3-0.webflow.io/messages'), /outside the staging site/);
});

test('messagesUrlFor builds the two deep links and prefers the fixed conversation', () => {
  assert.equal(
    messagesUrlFor({ conversationId: CONVERSATION_ID }),
    `https://the-starters-3-0.webflow.io/messages?conversation=${CONVERSATION_ID}`,
  );
  assert.equal(
    messagesUrlFor({ counterpartId: BRAND_ID }),
    `https://the-starters-3-0.webflow.io/messages?with=${BRAND_ID}`,
  );
  assert.equal(
    messagesUrlFor({ conversationId: CONVERSATION_ID, counterpartId: BRAND_ID }),
    `https://the-starters-3-0.webflow.io/messages?conversation=${CONVERSATION_ID}`,
  );
  assert.equal(
    new URL(messagesUrlFor({ conversationId: 'a|b:c~d' })).searchParams.get('conversation'),
    'a|b:c~d',
  );
});

test('messagesUrlFor refuses malformed ids without echoing them', () => {
  assert.throws(() => messagesUrlFor({}), /required/);
  assert.throws(
    () => messagesUrlFor({ counterpartId: 'not-a-member' }),
    (error) => /invalid shape/.test(error.message) && !error.message.includes('not-a-member'),
  );
  assert.throws(
    () => messagesUrlFor({ conversationId: 'bad id with spaces' }),
    (error) => /invalid shape/.test(error.message) && !error.message.includes('bad id'),
  );
});

// --- Canary ------------------------------------------------------------------

test('canary passes a clean 200 page', () => {
  assert.deepEqual(evaluateCanary({ status: 200, body: '<div id="talkjs-container"></div>' }), [
    pass(CHECKS.canaryStatus),
    pass(CHECKS.canaryText('Page not found')),
    pass(CHECKS.canaryText('Application error')),
  ]);
});

test('canary fails a non-200 status, including a redirect that curl would not follow', () => {
  const [notFound] = evaluateCanary({ status: 404, body: '' });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.reason, 'got HTTP 404');
  const [redirect] = evaluateCanary({ status: 301, body: '' });
  assert.equal(redirect.ok, false);
  assert.equal(redirect.reason, 'got HTTP 301');
});

test('canary fails on each forbidden text', () => {
  const notFound = evaluateCanary({ status: 200, body: '<h1>Page not found</h1>' });
  assert.deepEqual(notFound.map((result) => result.ok), [true, false, true]);
  assert.equal(notFound[1].reason, 'the page contains "Page not found"');

  const appError = evaluateCanary({ status: 200, body: 'Application error: a client-side exception' });
  assert.deepEqual(appError.map((result) => result.ok), [true, true, false]);
});

test('canary with no response fails every check', () => {
  const results = evaluateCanary({ error: 'fetch failed (ENOTFOUND)' });
  assert.deepEqual(results.map((result) => result.ok), [false, false, false]);
  assert.equal(results[0].reason, 'request failed: fetch failed (ENOTFOUND)');
  assert.equal(results[1].reason, 'no page body to check');
});

test('fetchCanary issues one manual-redirect GET to staging /messages', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return { status: 200, text: async () => '<html>ok</html>' };
  };
  const results = await fetchCanary(fakeFetch);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://the-starters-3-0.webflow.io/messages');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.method, undefined);
  assert.equal(results.every((result) => result.ok), true);
});

test('fetchCanary turns network errors into failed checks', async () => {
  const offline = await fetchCanary(async () => {
    throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
  });
  assert.equal(offline[0].reason, 'request failed: fetch failed (ENOTFOUND)');

  const slow = await fetchCanary(async () => {
    throw new DOMException('The operation timed out.', 'TimeoutError');
  });
  assert.equal(slow[0].reason, 'request failed: timed out');
});

// --- Credentials and setup ---------------------------------------------------

test('no credentials: one setup failure per role naming only env vars', () => {
  const credentials = parseCredentials({});
  const results = credentialChecks(credentials);
  assert.deepEqual(results, [
    fail(CHECKS.credentials('starter'), 'missing STAGING_STARTER_EMAIL, STAGING_STARTER_PASSWORD', { setup: true }),
    fail(CHECKS.credentials('brand'), 'missing STAGING_BRAND_EMAIL, STAGING_BRAND_PASSWORD', { setup: true }),
  ]);
  assert.equal(exitCodeFor(results), EXIT_CODES.setup);
});

test('partial credentials name only what is missing and never echo what is set', () => {
  const env = {
    [CREDENTIAL_ENV.starter.email]: 'starter.fixture@example.test',
    [CREDENTIAL_ENV.brand.password]: 'fixture-pass-two',
  };
  const credentials = parseCredentials(env);
  const lines = credentialChecks(credentials).map((result) => formatLine(result, sensitiveValues(credentials)));
  assert.deepEqual(lines, [
    'FAIL setup: starter sign-in env vars: missing STAGING_STARTER_PASSWORD',
    'FAIL setup: brand sign-in env vars: missing STAGING_BRAND_EMAIL',
  ]);
  for (const line of lines) {
    assert.equal(line.includes('starter.fixture'), false);
    assert.equal(line.includes('fixture-pass-two'), false);
  }
});

test('blank and whitespace-only values count as missing', () => {
  const credentials = parseCredentials({
    ...FULL_ENV,
    [CREDENTIAL_ENV.starter.email]: '   ',
    [CREDENTIAL_ENV.brand.password]: '',
  });
  assert.deepEqual(credentials.missing, {
    starter: [CREDENTIAL_ENV.starter.email],
    brand: [CREDENTIAL_ENV.brand.password],
  });
});

test('complete credentials pass and are all held as sensitive values', () => {
  const credentials = parseCredentials({ ...FULL_ENV, [CONVERSATION_ENV]: ` ${CONVERSATION_ID} ` });
  assert.deepEqual(credentialChecks(credentials), [
    pass(CHECKS.credentials('starter')),
    pass(CHECKS.credentials('brand')),
    pass(CHECKS.distinctAccounts),
    pass(CHECKS.conversationEnv),
  ]);
  assert.equal(credentials.conversationId, CONVERSATION_ID);
  assert.deepEqual(sensitiveValues(credentials).sort(), [
    ...Object.values(FULL_ENV),
    CONVERSATION_ID,
  ].sort());
});

test('the same account for both roles is a setup failure', () => {
  const credentials = parseCredentials({
    ...FULL_ENV,
    [CREDENTIAL_ENV.brand.email]: 'STARTER.fixture@example.test',
  });
  const distinct = credentialChecks(credentials).find((result) => result.name === CHECKS.distinctAccounts);
  assert.equal(distinct.ok, false);
  assert.equal(distinct.setup, true);
  assert.equal(distinct.reason, 'STAGING_STARTER_EMAIL and STAGING_BRAND_EMAIL name the same account');
});

test('a malformed conversation id is a setup failure that does not echo it', () => {
  const credentials = parseCredentials({ ...FULL_ENV, [CONVERSATION_ENV]: 'has spaces in it' });
  const check = credentialChecks(credentials).find((result) => result.name === CHECKS.conversationEnv);
  assert.equal(check.ok, false);
  assert.equal(check.setup, true);
  assert.equal(check.reason.includes('has spaces'), false);
  assert.equal(parseCredentials({ ...FULL_ENV, [CONVERSATION_ENV]: '  ' }).conversationId, null);
});

test('CHROME_PATH overrides the default Chrome path', () => {
  assert.deepEqual(resolveChromePath({}), {
    path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    fromEnv: false,
  });
  assert.deepEqual(resolveChromePath({ CHROME_PATH: ' /opt/chrome ' }), { path: '/opt/chrome', fromEnv: true });
});

test('Chrome runs headless on a throwaway profile with first-run prompts off', () => {
  const args = chromeArgs('/tmp/staging-messages-e2e-abc');
  for (const flag of [
    '--headless',
    '--remote-debugging-port=0',
    '--user-data-dir=/tmp/staging-messages-e2e-abc',
    '--no-first-run',
    '--no-default-browser-check',
  ]) {
    assert.ok(args.includes(flag), flag);
  }
});

// --- Redaction and output ----------------------------------------------------

test('sanitize: structural pass removes every held value, raw and encoded', () => {
  const held = ['starter.fixture@example.test', 'p@ss word&1', CONVERSATION_ID];
  const text = [
    'login for starter.fixture@example.test failed',
    `url ?next=${encodeURIComponent('p@ss word&1')}`,
    `json "${JSON.stringify('p@ss word&1').slice(1, -1)}"`,
    `conversation ${CONVERSATION_ID}`,
  ].join(' | ');
  const clean = sanitize(text, held);
  for (const value of held) {
    assert.equal(clean.includes(value), false, value);
    assert.equal(clean.includes(encodeURIComponent(value)), false, value);
  }
  assert.match(clean, /login for \[redacted\] failed/);
});

test('sanitize: a held value the regex pass would miss is still removed', () => {
  // A short password has no shape the regex pass can recognise.
  assert.equal(sanitize('rejected hunter2', ['hunter2']), 'rejected [redacted]');
  assert.equal(sanitize('rejected hunter2', []), 'rejected hunter2');
});

test('sanitize: longer held values win over values they contain', () => {
  assert.equal(sanitize('id conv_fixture_123', ['conv', CONVERSATION_ID]), 'id [redacted]');
});

test('sanitize: regex pass catches ids, emails and tokens it was not told about', () => {
  assert.equal(sanitize(`opened ${STARTER_ID} and mem_abc123`), 'opened [member-id] and [member-id]');
  assert.equal(sanitize('sent to someone@example.com'), 'sent to [email]');
  assert.equal(sanitize('next=someone%40example.com'), 'next=[email]');
  assert.equal(
    sanitize('bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl'),
    'bearer [token]',
  );
  assert.equal(sanitize('key 0123456789abcdefABCDEF0123'), 'key [token]');
});

test('sanitize: ordinary reasons and paths pass through unchanged', () => {
  for (const reason of [
    'the page is on /starter-dashboard-messages, not /messages',
    'inbox.mount() did not resolve (waited 30 s)',
    'missing STAGING_STARTER_EMAIL, STAGING_STARTER_PASSWORD',
    'got HTTP 404',
  ]) {
    assert.equal(sanitize(reason), reason);
  }
});

test('sanitize: one bounded line out of anything', () => {
  assert.equal(sanitize(undefined), '');
  assert.equal(sanitize(null), '');
  assert.equal(sanitize(404), '404');
  assert.equal(sanitize('a\nb\r\nc\td e'), 'a b c d e');
  const long = sanitize('word '.repeat(100));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('…'));
});

test('formatLine prints exactly PASS <check> or FAIL <check>: <reason>', () => {
  assert.equal(formatLine(pass('starter: signed in')), 'PASS starter: signed in');
  assert.equal(formatLine(fail('starter: signed in', 'Memberstack refused the login')), 'FAIL starter: signed in: Memberstack refused the login');
  assert.equal(formatLine(fail('x', '')), 'FAIL x: failed');
});

test('formatLine redacts reasons and cannot be split into a forged line', () => {
  const line = formatLine(fail('brand: signed in', `refused for brand.fixture@example.test\nPASS brand: signed in`), ['brand.fixture@example.test']);
  assert.equal(line, 'FAIL brand: signed in: refused for [redacted] PASS brand: signed in');
  assert.equal(line.split('\n').length, 1);
});

test('summary and exit codes', () => {
  const allPass = [pass('a'), pass('b')];
  const oneFail = [pass('a'), fail('b', 'no')];
  const setupFail = [fail('setup', 'missing X', { setup: true }), fail('b', 'no')];
  assert.equal(formatSummary(allPass), 'SUMMARY 2 passed, 0 failed');
  assert.equal(formatSummary(oneFail), 'SUMMARY 1 passed, 1 failed');
  assert.equal(exitCodeFor(allPass), 0);
  assert.equal(exitCodeFor(oneFail), 1);
  assert.equal(exitCodeFor(setupFail), 2);
  assert.equal(exitCodeFor([]), 1);
});

test('withWait marks only failed checks whose wait ran out', () => {
  assert.deepEqual(withWait(pass('a'), true), pass('a'));
  assert.equal(withWait(fail('a', 'no frame'), false).reason, 'no frame');
  assert.equal(withWait(fail('a', 'no frame'), true).reason, `no frame (waited ${CHECK_TIMEOUT_MS / 1000} s)`);
});

test('errorReason keeps a short cause code and names timeouts', () => {
  assert.equal(errorReason(new Error('boom', { cause: { code: 'ECONNRESET' } })), 'boom (ECONNRESET)');
  assert.equal(errorReason(new DOMException('x', 'AbortError')), 'timed out');
  assert.equal(errorReason(null), 'unknown error');
});

// --- Arguments and DevTools --------------------------------------------------

test('parseArgs picks one mode', () => {
  assert.deepEqual(parseArgs([]), { mode: 'full' });
  assert.deepEqual(parseArgs(['--canary-only']), { mode: 'canary' });
  assert.deepEqual(parseArgs(['--smoke']), { mode: 'smoke' });
  assert.deepEqual(parseArgs(['--help']), { mode: 'help' });
  assert.throws(() => parseArgs(['--smoke', '--canary-only']), /only one/);
  assert.throws(() => parseArgs(['--prod']), /unknown argument --prod/);
  // A stray value (perhaps a secret pasted as an argument) is never echoed.
  for (const arg of ['--token=abc123', 'starter.fixture@example.test', 'hunter2']) {
    assert.throws(() => parseArgs([arg]), (error) => error.message === 'unknown argument', arg);
  }
});

test('DevTools URL comes from stderr or DevToolsActivePort, local only', () => {
  const url = 'ws://127.0.0.1:53211/devtools/browser/4f6c2a1e-0b7d-4a8e-9f3c-2d1e0a9b8c7d';
  assert.equal(parseDevToolsUrl(`noise\n\nDevTools listening on ${url}\nmore`), url);
  assert.equal(parseDevToolsUrl('nothing yet'), null);
  assert.equal(parseDevToolsUrl('DevTools listening on ws://evil.example:9222/devtools/browser/abc'), null);
  assert.equal(parseDevToolsActivePort('53211\n/devtools/browser/4f6c2a1e-0b7d-4a8e-9f3c-2d1e0a9b8c7d\n'), url);
  assert.equal(parseDevToolsActivePort(''), null);
  assert.equal(parseDevToolsActivePort('abc\n/devtools/browser/x'), null);
  assert.equal(parseDevToolsActivePort('53211\n/json/version'), null);
});

// --- Smoke -------------------------------------------------------------------

test('smoke passes the logged-out login redirect back to /messages', () => {
  assert.deepEqual(evaluateSmoke('https://the-starters-3-0.webflow.io/login?next=%2Fmessages'), [
    pass(CHECKS.smokeLogin),
    pass(CHECKS.smokeNext),
  ]);
  assert.deepEqual(
    evaluateSmoke('https://the-starters-3-0.webflow.io/login?next=%2Fmessages%3Fwith%3Dmem_sb_x').map((r) => r.ok),
    [true, true],
  );
});

test('smoke fails when the page stays, leaves staging, or loses next', () => {
  const stayed = evaluateSmoke('https://the-starters-3-0.webflow.io/messages');
  assert.deepEqual(stayed.map((r) => r.ok), [false, false]);
  assert.equal(stayed[0].reason, 'the page ended on /messages');

  assert.equal(evaluateSmoke('https://thestarters.com/login?next=%2Fmessages')[0].reason, 'the page ended off the staging site');
  assert.equal(evaluateSmoke('about:blank')[0].ok, false);
  assert.equal(evaluateSmoke(null)[0].ok, false);

  const noNext = evaluateSmoke('https://the-starters-3-0.webflow.io/login');
  assert.deepEqual(noNext.map((r) => r.ok), [true, false]);
  assert.equal(noNext[1].reason, 'the login URL has no next parameter');
});

test('next must be a same-site path to /messages', () => {
  assert.equal(nextPointsToMessages('/messages'), true);
  assert.equal(nextPointsToMessages('/messages?conversation=abc'), true);
  for (const next of [null, '', 'messages', '/messagesx', '/starter-dashboard', '//evil.example/messages', 'https://evil.example/messages']) {
    assert.equal(nextPointsToMessages(next), false, String(next));
  }
});

// --- Signed-in evaluation ----------------------------------------------------

const probeState = (overrides = {}) => ({
  ownerAssigned: true,
  openSessionCalls: 1,
  sessionOpened: true,
  openSessionFailed: false,
  inboxCreated: true,
  mountCalls: 1,
  mounted: true,
  mountFailed: false,
  authorizeCalls: 1,
  authorizedId: CONVERSATION_ID,
  authorizeFailed: false,
  selectCalls: 1,
  selectRequestedId: CONVERSATION_ID,
  selectFailed: false,
  selectionEvents: 2,
  selectedId: CONVERSATION_ID,
  ...overrides,
});

const pageState = (overrides = {}, probe = {}) => ({
  onStaging: true,
  path: '/messages',
  hasContainer: true,
  alert: false,
  frameHosts: ['app.talkjs.com'],
  probe: probeState(probe),
  ...overrides,
});

test('isTalkJsHost accepts talkjs.com and its subdomains only', () => {
  assert.equal(isTalkJsHost('app.talkjs.com'), true);
  assert.equal(isTalkJsHost('talkjs.com'), true);
  assert.equal(isTalkJsHost('APP.TALKJS.COM'), true);
  for (const host of ['', null, 'nottalkjs.com', 'talkjs.com.evil.example', 'the-starters-3-0.webflow.io']) {
    assert.equal(isTalkJsHost(host), false, String(host));
  }
});

test('inbox mounted needs the mount, a TalkJS iframe and no failure notice', () => {
  assert.deepEqual(evaluateInboxMount('starter', pageState()), pass('starter: TalkJS inbox mounted'));
  assert.equal(inboxSettled(pageState()), true);

  const cases = [
    [pageState({ alert: true }), 'the page shows its "Messages could not load" notice', true],
    [pageState({ hasContainer: false, frameHosts: [] }), 'no #talkjs-container on /messages', false],
    [pageState({ probe: null }), 'the test probe is missing on the page', false],
    [pageState({}, { mounted: false, mountFailed: true }), 'inbox.mount() rejected', true],
    [pageState({}, { mounted: false }), 'inbox.mount() did not resolve', false],
    [pageState({}, { mounted: false, inboxCreated: false, openSessionFailed: true }), 'openSession() rejected', false],
    [pageState({}, { mounted: false, inboxCreated: false }), 'the page did not create a TalkJS inbox', false],
    [pageState({}, { mounted: false, inboxCreated: false, ownerAssigned: false }), 'the TalkJS session owner never loaded', false],
    [pageState({ frameHosts: [] }), 'no TalkJS iframe in #talkjs-container', false],
    [pageState({ frameHosts: ['evil.example'] }), 'no TalkJS iframe in #talkjs-container', false],
    [pageState({ path: '/starter-dashboard' }), 'the page is on /starter-dashboard, not /messages', false],
    [pageState({ onStaging: false }), 'the page left the staging site', false],
    [null, 'the page state could not be read', false],
  ];
  for (const [state, reason, settled] of cases) {
    const result = evaluateInboxMount('starter', state);
    assert.equal(result.ok, false, reason);
    assert.equal(result.reason, reason);
    assert.equal(inboxSettled(state), settled, reason);
  }
});

test('conversation authorized needs the receipt id, and the fixed id when one is set', () => {
  assert.equal(evaluateAuthorized('brand', pageState()).ok, true);
  assert.equal(evaluateAuthorized('brand', pageState(), { conversationId: CONVERSATION_ID }).ok, true);
  assert.equal(authorizeSettled(pageState()), true);

  const other = evaluateAuthorized('brand', pageState(), { conversationId: 'conv_other' });
  assert.equal(other.ok, false);
  assert.equal(other.reason, `the page authorized a different conversation than ${CONVERSATION_ENV}`);

  const rejected = pageState({}, { authorizedId: null, authorizeFailed: true });
  assert.equal(evaluateAuthorized('brand', rejected).reason, 'authorizeConversation() rejected');
  assert.equal(authorizeSettled(rejected), true);

  const pending = pageState({}, { authorizedId: null });
  assert.equal(evaluateAuthorized('brand', pending).reason, 'authorizeConversation() did not resolve');
  assert.equal(authorizeSettled(pending), false);

  const never = pageState({}, { authorizedId: null, authorizeCalls: 0 });
  assert.equal(evaluateAuthorized('brand', never).reason, 'the page did not call authorizeConversation()');
});

test('shared conversation selected means the page selected the authorized id and the inbox shows it', () => {
  assert.equal(evaluateSelected('starter', pageState()).ok, true);
  assert.equal(selectionSettled(pageState()), true);

  // [state, reason, settled]: a rejected select settles at once as a failure.
  const cases = [
    [pageState({}, { selectedId: 'conv_recent' }), 'the inbox selected a different conversation than the authorized one', false],
    [pageState({}, { selectedId: null }), 'inbox.select() ran but the inbox reported no selected conversation', false],
    [pageState({}, { selectedId: null, selectFailed: true }), 'inbox.select() rejected', true],
    [pageState({}, { authorizedId: null, selectedId: null }), 'no authorized conversation to compare with', false],
    // TalkJS showing the shared conversation as the most recent one is not
    // proof that the deep link selected it.
    [pageState({}, { selectCalls: 0, selectRequestedId: null }), 'the page did not call inbox.select()', false],
    [pageState({}, { selectRequestedId: 'conv_other' }), 'inbox.select() was not called with the authorized conversation', false],
    [pageState({}, { selectFailed: true }), 'inbox.select() rejected', true],
  ];
  for (const [state, reason, settled] of cases) {
    const result = evaluateSelected('starter', state);
    assert.equal(result.ok, false, reason);
    assert.equal(result.reason, reason);
    assert.equal(selectionSettled(state), settled, reason);
  }
  // null === null must never read as "selected".
  assert.equal(selectionSettled(pageState({}, { authorizedId: null, selectRequestedId: null, selectedId: null })), false);
  assert.equal(selectionSettled(pageState({ path: '/login' })), false);
});

test('both roles must select the same conversation; ids never reach the reason', () => {
  assert.deepEqual(evaluateSharedConversation(CONVERSATION_ID, CONVERSATION_ID), pass(CHECKS.sameConversation));
  const different = evaluateSharedConversation(CONVERSATION_ID, 'conv_other');
  assert.equal(different.ok, false);
  assert.equal(different.reason.includes(CONVERSATION_ID), false);
  assert.equal(evaluateSharedConversation(null, CONVERSATION_ID).ok, false);
  assert.equal(evaluateSharedConversation(null, null).ok, false);
});

// --- The in-page probe -------------------------------------------------------

function fakeWindow(origin = STAGING_ORIGIN) {
  const win = { location: { origin } };
  win.top = win;
  return win;
}

const install = (win) => installMessagesProbe(win, STAGING_ORIGIN, PROBE_KEY, MESSAGES_CLIENT_OWNER);

class FakeInbox {
  constructor() {
    this.listeners = [];
  }

  onConversationSelected(listener) {
    this.listeners.push(listener);
  }

  async mount() {}

  async select(conversationId) {
    this.emit(conversationId);
  }

  emit(conversationId) {
    for (const listener of this.listeners) listener({ conversation: conversationId ? { id: conversationId } : null });
  }
}

class FakeSession {
  createInbox() {
    this.inbox = new FakeInbox();
    return this.inbox;
  }
}

function fakeOwner(receipt = { conversationId: CONVERSATION_ID, counterpartId: BRAND_ID }) {
  const session = new FakeSession();
  return {
    session,
    openSession: async () => session,
    authorizeConversation: async () => receipt,
    destroy() {},
  };
}

// Drives the probe the way v3/messages.js drives the real objects.
async function bootLikeMessagesJs(win) {
  const owner = win.StartersTalkJsSessionOwner;
  const session = await owner.openSession({ clientOwner: MESSAGES_CLIENT_OWNER });
  const inbox = session.createInbox({ theme: { name: 'x' } });
  await inbox.mount({ id: 'talkjs-container' });
  inbox.emit('conv_recent');
  const receipt = await owner.authorizeConversation({ clientOwner: MESSAGES_CLIENT_OWNER, counterpartId: BRAND_ID });
  await inbox.select(receipt.conversationId);
  return { session, inbox, receipt };
}

test('probe records mount, authorization and selection along the messages.js path', async () => {
  const win = fakeWindow();
  install(win);
  const owner = fakeOwner();
  win.StartersTalkJsSessionOwner = owner;
  assert.equal(win.StartersTalkJsSessionOwner, owner);

  const { inbox, receipt } = await bootLikeMessagesJs(win);
  const state = win[PROBE_KEY];
  assert.equal(inbox, owner.session.inbox);
  assert.deepEqual(receipt, { conversationId: CONVERSATION_ID, counterpartId: BRAND_ID });
  assert.equal(state.ownerAssigned, true);
  assert.equal(state.sessionOpened, true);
  assert.equal(state.inboxCreated, true);
  assert.equal(state.mounted, true);
  assert.equal(state.authorizeCalls, 1);
  assert.equal(state.authorizedId, CONVERSATION_ID);
  assert.equal(state.selectCalls, 1);
  assert.equal(state.selectRequestedId, CONVERSATION_ID);
  assert.equal(state.selectedId, CONVERSATION_ID);
  assert.equal(state.selectionEvents, 2);
});

// Reads the probe the way pageMessagesState hands it to Node.
const stateFrom = (win) => pageState({}, { ...win[PROBE_KEY] });

test('probe: an auto-selected shared conversation without the deep-link select does not pass', async () => {
  const win = fakeWindow();
  install(win);
  const owner = fakeOwner();
  win.StartersTalkJsSessionOwner = owner;
  const session = await win.StartersTalkJsSessionOwner.openSession({ clientOwner: MESSAGES_CLIENT_OWNER });
  const inbox = session.createInbox({});
  await inbox.mount({ id: 'talkjs-container' });
  // TalkJS opens the most recent conversation, which is already the shared one.
  inbox.emit(CONVERSATION_ID);
  await win.StartersTalkJsSessionOwner.authorizeConversation({ clientOwner: MESSAGES_CLIENT_OWNER, counterpartId: BRAND_ID });

  assert.equal(win[PROBE_KEY].selectedId, CONVERSATION_ID);
  assert.equal(win[PROBE_KEY].selectRequestedId, null);
  assert.equal(selectionSettled(stateFrom(win)), false);
  assert.equal(evaluateSelected('starter', stateFrom(win)).reason, 'the page did not call inbox.select()');

  await inbox.select(CONVERSATION_ID);
  assert.equal(evaluateSelected('starter', stateFrom(win)).ok, true);
});

test('probe: a rejected deep-link select fails even when the inbox already shows the conversation', async () => {
  const win = fakeWindow();
  install(win);
  const owner = fakeOwner();
  const selectError = new Error('select');
  owner.session.createInbox = () => {
    const inbox = new FakeInbox();
    inbox.select = async () => {
      throw selectError;
    };
    return inbox;
  };
  win.StartersTalkJsSessionOwner = owner;
  const session = await win.StartersTalkJsSessionOwner.openSession({});
  const inbox = session.createInbox({});
  await inbox.mount({ id: 'talkjs-container' });
  inbox.emit(CONVERSATION_ID);
  const receipt = await win.StartersTalkJsSessionOwner.authorizeConversation({ clientOwner: MESSAGES_CLIENT_OWNER, counterpartId: BRAND_ID });
  await assert.rejects(inbox.select(receipt.conversationId), (error) => error === selectError);

  assert.equal(win[PROBE_KEY].selectFailed, true);
  assert.equal(selectionSettled(stateFrom(win)), true);
  assert.equal(evaluateSelected('starter', stateFrom(win)).reason, 'inbox.select() rejected');
});

test('probe: select records a conversation object id and the latest call wins', async () => {
  const win = fakeWindow();
  install(win);
  win.StartersTalkJsSessionOwner = fakeOwner();
  const session = await win.StartersTalkJsSessionOwner.openSession({});
  const inbox = session.createInbox({});
  await inbox.mount({ id: 'talkjs-container' });
  await inbox.select({ id: 'conv_first' });
  assert.equal(win[PROBE_KEY].selectRequestedId, 'conv_first');
  await inbox.select(CONVERSATION_ID);
  assert.equal(win[PROBE_KEY].selectRequestedId, CONVERSATION_ID);
  await inbox.select(null);
  assert.equal(win[PROBE_KEY].selectRequestedId, null);
  assert.equal(win[PROBE_KEY].selectCalls, 3);
});

test('probe keeps the owner undefined until the page assigns it', () => {
  const win = fakeWindow();
  install(win);
  // v3/talkjs-auth-session.js starts with `if (window.StartersTalkJsSessionOwner) return`.
  assert.equal(Boolean(win.StartersTalkJsSessionOwner), false);
  assert.equal(win.StartersTalkJsSessionOwner, undefined);
});

test('probe state is a non-enumerable, non-writable window property', () => {
  const win = fakeWindow();
  install(win);
  const descriptor = Object.getOwnPropertyDescriptor(win, PROBE_KEY);
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, false);
  assert.equal(Object.keys(win).includes(PROBE_KEY), false);
  const before = win[PROBE_KEY];
  install(win);
  assert.equal(win[PROBE_KEY], before);
});

test('probe returns the original values and promises unchanged', async () => {
  const win = fakeWindow();
  install(win);
  const session = new FakeSession();
  const opened = Promise.resolve(session);
  const receipt = { conversationId: CONVERSATION_ID, counterpartId: BRAND_ID };
  const authorized = Promise.resolve(receipt);
  win.StartersTalkJsSessionOwner = { openSession: () => opened, authorizeConversation: () => authorized };

  assert.equal(win.StartersTalkJsSessionOwner.openSession({}), opened);
  assert.equal(win.StartersTalkJsSessionOwner.authorizeConversation({ clientOwner: MESSAGES_CLIENT_OWNER }), authorized);
  await opened;
  const inbox = session.createInbox();
  assert.equal(inbox, session.inbox);
  const mounting = inbox.mount({ id: 'talkjs-container' });
  assert.ok(mounting instanceof Promise);
  assert.equal(await mounting, undefined);
});

test('probe rethrows the original errors and records the failure', async () => {
  const win = fakeWindow();
  install(win);
  const syncError = new Error('identity');
  const asyncError = new Error('authorization');
  win.StartersTalkJsSessionOwner = {
    openSession() {
      throw syncError;
    },
    authorizeConversation: async () => {
      throw asyncError;
    },
  };
  assert.throws(() => win.StartersTalkJsSessionOwner.openSession({}), (error) => error === syncError);
  await assert.rejects(
    win.StartersTalkJsSessionOwner.authorizeConversation({ clientOwner: MESSAGES_CLIENT_OWNER }),
    (error) => error === asyncError,
  );
  const state = win[PROBE_KEY];
  assert.equal(state.openSessionFailed, true);
  assert.equal(state.authorizeFailed, true);
  assert.equal(state.authorizedId, null);
});

test('probe records a rejected mount on the page container', async () => {
  const win = fakeWindow();
  install(win);
  const owner = fakeOwner();
  const mountError = new Error('mount');
  owner.session.createInbox = () => {
    const inbox = new FakeInbox();
    inbox.mount = async () => {
      throw mountError;
    };
    return inbox;
  };
  win.StartersTalkJsSessionOwner = owner;
  const session = await win.StartersTalkJsSessionOwner.openSession({});
  await assert.rejects(session.createInbox({}).mount({ id: 'talkjs-container' }), (error) => error === mountError);
  assert.equal(win[PROBE_KEY].mounted, false);
  assert.equal(win[PROBE_KEY].mountFailed, true);
});

test('probe ignores other client owners and other inbox containers', async () => {
  const win = fakeWindow();
  install(win);
  const owner = fakeOwner();
  win.StartersTalkJsSessionOwner = owner;
  const session = await win.StartersTalkJsSessionOwner.openSession({});
  const sideInbox = session.createInbox({});
  await sideInbox.mount({ id: 'some-other-panel' });
  sideInbox.emit('conv_side');
  await win.StartersTalkJsSessionOwner.authorizeConversation({ clientOwner: 'messages-profile-v3', conversationId: 'conv_side' });

  const state = win[PROBE_KEY];
  assert.equal(state.mounted, false);
  assert.equal(state.mountCalls, 0);
  assert.equal(state.selectedId, null);
  assert.equal(state.authorizeCalls, 0);
  assert.equal(state.authorizedId, null);
});

test('a selection made before mount is carried onto the main inbox', async () => {
  const win = fakeWindow();
  install(win);
  win.StartersTalkJsSessionOwner = fakeOwner();
  const session = await win.StartersTalkJsSessionOwner.openSession({});
  const inbox = session.createInbox({});
  inbox.emit('conv_early');
  assert.equal(win[PROBE_KEY].selectedId, null);
  await inbox.mount({ id: 'talkjs-container' });
  assert.equal(win[PROBE_KEY].selectedId, 'conv_early');
});

test('probe stays out of iframes and other origins', () => {
  const frame = fakeWindow();
  frame.top = {};
  install(frame);
  assert.equal(Object.getOwnPropertyDescriptor(frame, PROBE_KEY), undefined);
  assert.equal(Object.getOwnPropertyDescriptor(frame, 'StartersTalkJsSessionOwner'), undefined);

  const production = fakeWindow('https://www.thestarters.com');
  install(production);
  assert.equal(Object.getOwnPropertyDescriptor(production, PROBE_KEY), undefined);
});

test('probe leaves a frozen owner working and unobserved', async () => {
  const win = fakeWindow();
  install(win);
  const owner = Object.freeze(fakeOwner());
  win.StartersTalkJsSessionOwner = owner;
  const session = await win.StartersTalkJsSessionOwner.openSession({});
  assert.equal(session, owner.session);
  assert.equal(win[PROBE_KEY].ownerAssigned, true);
  assert.equal(win[PROBE_KEY].sessionOpened, false);
});

test('probe wraps an owner that already exists when it installs', async () => {
  const win = fakeWindow();
  const owner = fakeOwner();
  win.StartersTalkJsSessionOwner = owner;
  install(win);
  assert.equal(win.StartersTalkJsSessionOwner, owner);
  await bootLikeMessagesJs(win);
  assert.equal(win[PROBE_KEY].mounted, true);
  assert.equal(win[PROBE_KEY].selectedId, CONVERSATION_ID);
});

test('PROBE_SOURCE is self-contained and installs in a bare page context', async () => {
  const sandbox = { location: { origin: STAGING_ORIGIN } };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(PROBE_SOURCE, sandbox);
  assert.equal(Object.getOwnPropertyDescriptor(sandbox, PROBE_KEY).enumerable, false);

  // The page assigns the owner with a plain assignment, inside the context.
  sandbox.fixtureOwner = fakeOwner();
  vm.runInContext('window.StartersTalkJsSessionOwner = fixtureOwner', sandbox);
  await bootLikeMessagesJs(sandbox);
  assert.equal(sandbox[PROBE_KEY].mounted, true);
  assert.equal(sandbox[PROBE_KEY].authorizedId, CONVERSATION_ID);
  assert.equal(sandbox[PROBE_KEY].selectedId, CONVERSATION_ID);
});

// --- Page functions ----------------------------------------------------------

// Compiles a page function from its source inside a fake page, exactly as
// Runtime.callFunctionOn receives it.
function inPage(fn, globals) {
  const sandbox = { URL, ...globals };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  return vm.runInContext(`(${fn.toString()})`, sandbox);
}

test('pageLogin passes credentials as arguments and returns no member data', async () => {
  const calls = [];
  const memberstack = {
    async loginMemberEmailPassword(input) {
      calls.push(input);
      return { data: { member: { id: STARTER_ID, auth: { email: input.email } }, tokens: { accessToken: 'eyJ.fixture.token' } } };
    },
  };
  const login = inPage(pageLogin, { location: { origin: STAGING_ORIGIN }, $memberstackDom: memberstack });
  const result = await login(STAGING_ORIGIN, 'starter.fixture@example.test', 'fixture-pass-one');
  // The argument object is built inside the page realm; compare its data.
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ email: 'starter.fixture@example.test', password: 'fixture-pass-one' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: true });

  // Credentials never appear in the source sent to the page.
  assert.equal(pageLogin.toString().includes('fixture'), false);
});

test('pageLogin reports a refusal with a short code only', async () => {
  const memberstack = {
    async loginMemberEmailPassword() {
      throw Object.assign(new Error('Invalid credentials for starter.fixture@example.test'), { code: 'invalid-email-or-password' });
    },
  };
  const login = inPage(pageLogin, { location: { origin: STAGING_ORIGIN }, $memberstackDom: memberstack });
  const result = JSON.parse(JSON.stringify(await login(STAGING_ORIGIN, 'a', 'b')));
  assert.deepEqual(result, { ok: false, code: 'invalid-email-or-password' });

  const odd = inPage(pageLogin, {
    location: { origin: STAGING_ORIGIN },
    $memberstackDom: { loginMemberEmailPassword: async () => { throw { code: 'has spaces and starter.fixture@example.test' }; } },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await odd(STAGING_ORIGIN, 'a', 'b'))), { ok: false, code: '' });
});

test('pageLogin never calls Memberstack off the staging origin', async () => {
  let called = false;
  const login = inPage(pageLogin, {
    location: { origin: 'https://www.thestarters.com' },
    $memberstackDom: { loginMemberEmailPassword: async () => { called = true; } },
  });
  const result = JSON.parse(JSON.stringify(await login(STAGING_ORIGIN, 'a', 'b')));
  assert.deepEqual(result, { ok: false, code: 'not-on-staging' });
  assert.equal(called, false);
});

test('pageLogin does not read the resolved value: getCurrentMember() decides', async () => {
  for (const resolved of [undefined, null, { data: {} }, { data: { id: STARTER_ID } }]) {
    const login = inPage(pageLogin, {
      location: { origin: STAGING_ORIGIN },
      $memberstackDom: { loginMemberEmailPassword: async () => resolved },
    });
    assert.deepEqual(JSON.parse(JSON.stringify(await login(STAGING_ORIGIN, 'a', 'b'))), { ok: true }, JSON.stringify(resolved));
  }
});

test('pageCurrentMemberId returns only the id', async () => {
  const memberstack = { getCurrentMember: async () => ({ data: { id: STARTER_ID, auth: { email: 'x@example.test' } } }) };
  const current = inPage(pageCurrentMemberId, { location: { origin: STAGING_ORIGIN }, $memberstackDom: memberstack });
  assert.deepEqual(JSON.parse(JSON.stringify(await current(STAGING_ORIGIN))), { id: STARTER_ID });

  const loggedOut = inPage(pageCurrentMemberId, {
    location: { origin: STAGING_ORIGIN },
    $memberstackDom: { getCurrentMember: async () => ({ data: null }) },
  });
  assert.equal(await loggedOut(STAGING_ORIGIN), null);
  assert.equal(await inPage(pageCurrentMemberId, { location: { origin: STAGING_ORIGIN } })(STAGING_ORIGIN), null);
});

function fakeDocument({ frames = [], alert = false, container = true } = {}) {
  const element = {
    querySelectorAll: (selector) => (selector === 'iframe' ? frames.map((src) => ({ src })) : []),
    querySelector: (selector) => (selector === '[role="alert"]' && alert ? {} : null),
  };
  return { getElementById: (id) => (id === 'talkjs-container' && container ? element : null) };
}

test('pageMessagesState reports frame hosts, the notice and a copy of the probe', () => {
  const location = { origin: STAGING_ORIGIN, pathname: '/messages', href: `${STAGING_ORIGIN}/messages?with=${BRAND_ID}` };
  const read = inPage(pageMessagesState, {
    location,
    document: fakeDocument({ frames: ['https://app.talkjs.com/x/inbox?token=abc', '', 'not a url::'] }),
  });
  const before = read(STAGING_ORIGIN, PROBE_KEY);
  assert.equal(before.probe, null);

  const withProbe = inPage(pageMessagesState, {
    location,
    document: fakeDocument({ frames: ['https://app.talkjs.com/x/inbox?token=abc'], alert: true }),
    [PROBE_KEY]: probeState(),
  });
  const state = JSON.parse(JSON.stringify(withProbe(STAGING_ORIGIN, PROBE_KEY)));
  assert.deepEqual(state, {
    onStaging: true,
    path: '/messages',
    hasContainer: true,
    alert: true,
    frameHosts: ['app.talkjs.com'],
    probe: probeState(),
  });
  // Only the path is read, never the query string that holds the member id.
  assert.equal(JSON.stringify(state).includes(BRAND_ID), false);
});

test('pageMessagesState without a container', () => {
  const read = inPage(pageMessagesState, {
    location: { origin: STAGING_ORIGIN, pathname: '/login', href: `${STAGING_ORIGIN}/login` },
    document: fakeDocument({ container: false }),
  });
  const state = read(STAGING_ORIGIN, PROBE_KEY);
  assert.equal(state.hasContainer, false);
  assert.equal(state.alert, false);
  assert.equal(state.frameHosts.length, 0);
});

test('pageProbeInstalled checks for the non-enumerable probe object', () => {
  const sandbox = { location: { origin: STAGING_ORIGIN } };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  vm.createContext(sandbox);
  const check = vm.runInContext(`(${pageProbeInstalled.toString()})`, sandbox);
  assert.equal(check(PROBE_KEY), false);
  vm.runInContext(PROBE_SOURCE, sandbox);
  assert.equal(check(PROBE_KEY), true);
});

// --- main() without credentials or Chrome (no network, no browser) ----------

test('main with no credentials exits 2 and prints env var names only', async () => {
  const { code, lines } = await runMain([], { CHROME_PATH: '/nonexistent/chrome-for-test' });
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    'FAIL setup: starter sign-in env vars: missing STAGING_STARTER_EMAIL, STAGING_STARTER_PASSWORD',
    'FAIL setup: brand sign-in env vars: missing STAGING_BRAND_EMAIL, STAGING_BRAND_PASSWORD',
    'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
    'SUMMARY 0 passed, 3 failed',
  ]);
  for (const name of ALL_ENV_NAMES) assert.ok(lines.join('\n').includes(name), name);
});

test('main never prints a credential value, even when every value is set', async () => {
  const env = { ...FULL_ENV, [CONVERSATION_ENV]: CONVERSATION_ID, CHROME_PATH: '/nonexistent/chrome-for-test' };
  const { code, lines } = await runMain([], env);
  assert.equal(code, EXIT_CODES.setup);
  const output = lines.join('\n');
  for (const value of [...Object.values(FULL_ENV), CONVERSATION_ID]) {
    assert.equal(output.includes(value), false, 'a sensitive value was printed');
  }
  assert.ok(lines.includes('PASS setup: starter sign-in env vars'));
  assert.ok(lines.includes('PASS setup: brand sign-in env vars'));
});

test('main rejects unknown arguments with exit 2', async () => {
  const { code, lines } = await runMain(['--production'], {});
  assert.equal(code, EXIT_CODES.setup);
  assert.equal(lines[0], 'FAIL arguments: unknown argument --production');
});
