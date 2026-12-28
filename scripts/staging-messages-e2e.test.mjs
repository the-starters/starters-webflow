// Unit tests for the staging /messages check's pure helpers, the saved-session
// handling, the in-page probe and the page functions. Deterministic: no
// network, no Chrome. Session tests use fresh folders in the OS temp folder.
//   node --test scripts/staging-messages-e2e.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  ADAPTER_KEY,
  ADAPTER_PATH,
  CHECKS,
  CHECK_TIMEOUT_MS,
  CONVERSATION_ENV,
  REQUEST_ID_PATTERN,
  TEST_CARD_BRAND_TZ,
  TEST_CARD_CALL_TYPES,
  TEST_CARD_SENT_KEY,
  adapterInjectionSource,
  evaluateAdapterSource,
  evaluateTestCardSeen,
  evaluateTestCardSent,
  pageListTestCards,
  pageSendTestCard,
  CONVERSATION_ID_PATTERN,
  MADE_UP_CONVERSATION_PREFIX,
  READ_TIME_BRAND_TZ,
  READ_TIME_URL,
  SEED_MESSAGES,
  SEED_SENT_KEY,
  comingThursday5pmUtc,
  decideReseed,
  evaluateReadTimeCached,
  evaluateReadTimeForeign,
  evaluateReadTimeShared,
  evaluateReadTimeThursday,
  evaluateSeedMessage,
  evaluateSeedSent,
  evaluateThursdaySeedFound,
  madeUpConversationId,
  pageReadTime,
  pageThursdaySeed,
  readTimeAnswerProblem,
  seedReadSettled,
  seedSentAt,
  zonedParts,
  zonedWallToUtcMs,
  testCardReadSettled,
  testCardStartUtc,
  EXIT_CODES,
  MESSAGES_CLIENT_OWNER,
  PLAN_ROLES,
  PROBE_KEY,
  PROBE_SOURCE,
  ROLES,
  SESSION_DIR_ENV,
  SESSION_MARKER,
  SIGN_IN_TIMEOUT_MS,
  STAGING_ORIGIN,
  TAB_MISSING_READS,
  THROWAWAY_PREFIX,
  authorizeSettled,
  checkSessionDir,
  chromeArgs,
  conversationChecks,
  deleteSavedSession,
  errorReason,
  evaluateAuthorized,
  evaluateCanary,
  evaluateInboxMount,
  evaluateSavedMember,
  evaluateSavedSession,
  evaluateSelected,
  evaluateSessionDir,
  evaluateSharedConversation,
  evaluateSignInMember,
  evaluateSmoke,
  exitCodeFor,
  fail,
  fetchCanary,
  findGitWorkTree,
  formatLine,
  formatSummary,
  inboxSettled,
  inspectSessionFolder,
  installMessagesProbe,
  isStagingUrl,
  isTalkJsHost,
  isThrowawayProfileDir,
  main,
  makeWindowWatch,
  memberFitsRole,
  messagesUrlFor,
  nextPointsToMessages,
  openPage,
  pageSetupCommands,
  pageCurrentMember,
  pageMessagesState,
  pageProbeInstalled,
  parseArgs,
  parseConversation,
  parseDevToolsActivePort,
  parseSingletonLock,
  pass,
  prepareSignInFolder,
  profileInUse,
  resolveChromePath,
  resolveSessionDir,
  roleFamily,
  runTimeoutMs,
  sanitize,
  selectionSettled,
  signInPrompt,
  stagingUrl,
  throwawayFoldersOf,
  waitForSignIn,
  withWait,
  BRAND_WATCH_MS,
  CALL_REQUEST_FILES,
  LOCAL_CODE_BASE,
  LOCAL_CODE_DIR,
  LOCAL_CODE_FILES,
  AVAILABILITY_READ_URL,
  evaluateCardButtonsEarlyBook,
  evaluateCardButtonsStuckBook,
  PANEL_MARKER,
  PANEL_OPEN_PICKER_SOURCE,
  PANEL_READ_SOURCE,
  ROW_QUIET_MS,
  ROW_SUGGEST_LIMIT_MS,
  SUGGESTED_SENT_KEY,
  callRequestFileOf,
  evaluateBrandNoReadTime,
  evaluateBrandNoRow,
  evaluateLocalCodeServed,
  evaluateLocalCodeSources,
  evaluatePicker,
  evaluateRowInTime,
  evaluateRowReadTime,
  evaluateRowShows,
  evaluateRowSuggests,
  evaluateRowExpected,
  evaluateRowFilesQuery,
  evaluateRowSent,
  evaluateRowSentControls,
  expectedRowState,
  BOOKED_CALL_MINUTES,
  messagesScriptOf,
  pageRowConversation,
  rowShowsSent,
  evaluateSuggestedCard,
  evaluateSuggestedSent,
  evaluateSuggestedShows,
  isPanelFrameUrl,
  localCodeFileFor,
  localCodePatterns,
  pageCallRequestClick,
  pageCallRequestRow,
  pageNewestCard,
  pageNoCallRequestRow,
  pickerSettled,
  pickerValues,
  readTimeConversationOf,
  rowLabel,
  rowSettled,
  rowShowsSuggestion,
  rowStateNote,
  suggestedSendSettled,
  MESSAGES_THEME_LINE,
  SCREENSHOT_HEIGHT_RANGE,
  pageStretchChatPane,
  screenshotViewport,
  checkScreenshotDir,
  evaluateLocalCodeTheme,
  evaluateScreenshot,
  evaluateMomentScreenshot,
  SCREENSHOT_MOMENTS,
  pageChatPaneBox,
  screenshotClip,
  screenshotFileName,
  withThemeName,
  BRAND_LOCAL_FILES,
  CARD_BOOK_EVENT,
  CARD_BUTTONS_LEAD_MS,
  CARD_DECLINE_EVENT,
  CARD_EVENTS_KEY,
  CHOOSER_MODALS,
  DECLINE_CONFIRM_KEY,
  STARTER_ONLY_FILES,
  cardButtonsSettled,
  declineListenersGuard,
  decideCardButtons,
  evaluateCardButtonsBookEvent,
  evaluateCardButtonsChooser,
  evaluateCardButtonsDecline,
  evaluateCardButtonsInstalled,
  evaluateCardButtonsNotOpen,
  evaluateCardButtonsOpenCard,
  cardsInDomTree,
  noCardDrawnReason,
  pageCardButtons,
  pageCardButtonsListen,
  pageCloseChooser,
  pageDeclineConfirm,
} from './staging-messages-e2e.mjs';
import {
  CALL_REQUEST_EVENTS,
  CALL_REQUEST_EVENT_EXPECTED_KEYS,
  CALL_REQUEST_EVENT_KEYS,
  CALL_REQUEST_EVENT_PREFIX,
  CALL_REQUEST_EVENT_ROLES,
  CALL_REQUEST_EVENT_VALUES,
  CALL_REQUEST_MAX_HOURS,
  CAPTURE_RECORDER_KEY,
  CAPTURE_RECORDER_MARK,
  CAPTURE_RECORDER_RULES,
  CAPTURE_RECORDER_SOURCE,
  CAPTURE_RECORD_LIMIT,
  capturesProblem,
  evaluateBookClickedEvents,
  evaluateDeclineClickedEvent,
  evaluateRowShownEvent,
  evaluateSentEvent,
  installCaptureRecorder,
  pageCallRequestCaptures,
} from './staging-messages-e2e.mjs';
import { createRequire } from 'node:module';

// Obviously fake fixtures. None of these is a real account or token.
const STARTER_ID = 'mem_sb_starterFixture01';
const BRAND_ID = 'mem_sb_brandFixture02';
const CONVERSATION_ID = 'conv_fixture_123';
const NO_CHROME = '/nonexistent/chrome-for-test';

// A fresh empty folder in the OS temp folder (outside any git work tree),
// removed when the test ends.
async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sme2e-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// A role folder that looks like one --sign-in made: the marker plus a file.
async function fakeSavedSession(sessionDir, role) {
  const dir = join(sessionDir, role);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, SESSION_MARKER), 'fixture\n');
  await writeFile(join(dir, 'Local State'), '{}');
  return dir;
}

// Plan connections built from the script's own map, by role name.
const planIdFor = (planRole) => Object.keys(PLAN_ROLES).find((id) => PLAN_ROLES[id] === planRole);
const plan = (planRole, status = 'ACTIVE') => ({ planId: planIdFor(planRole), status });
const memberWith = (...planConnections) => ({ id: STARTER_ID, planConnections });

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

// --- Setup -------------------------------------------------------------------

test('the optional conversation id is checked without being echoed', () => {
  const conversation = parseConversation({ [CONVERSATION_ENV]: ` ${CONVERSATION_ID} ` });
  assert.deepEqual(conversation, { conversationId: CONVERSATION_ID, valid: true });
  assert.deepEqual(conversationChecks(conversation), [pass(CHECKS.conversationEnv)]);
  assert.deepEqual(conversationChecks(parseConversation({})), []);
  assert.equal(parseConversation({ [CONVERSATION_ENV]: '  ' }).conversationId, null);
});

test('a malformed conversation id is a setup failure that does not echo it', () => {
  const [check] = conversationChecks(parseConversation({ [CONVERSATION_ENV]: 'has spaces in it' }));
  assert.equal(check.ok, false);
  assert.equal(check.setup, true);
  assert.equal(check.reason.includes('has spaces'), false);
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

test('--sign-in Chrome uses the same flags minus --headless, keeping the keychain flags', () => {
  const dir = '/Users/fixture/.starters-staging-qa/messages-sessions/starter';
  const headless = chromeArgs(dir);
  const headed = chromeArgs(dir, { headless: false });
  assert.equal(headed.includes('--headless'), false);
  assert.deepEqual(headless.filter((flag) => flag !== '--headless'), headed);
  assert.ok(headed.includes(`--user-data-dir=${dir}`));
  assert.ok(headed.includes('--use-mock-keychain'));
  assert.ok(headed.some((flag) => flag.startsWith('--password-store=')));
});

// --- Saved sessions ----------------------------------------------------------

test('the session folder defaults under the home folder and STAGING_SESSION_DIR overrides it', () => {
  const home = '/Users/fixture';
  assert.deepEqual(resolveSessionDir({}, home), {
    dir: '/Users/fixture/.starters-staging-qa/messages-sessions',
    fromEnv: false,
  });
  assert.deepEqual(resolveSessionDir({ [SESSION_DIR_ENV]: '   ' }, home).fromEnv, false);
  assert.deepEqual(resolveSessionDir({ [SESSION_DIR_ENV]: ' /tmp/qa-sessions ' }, home), { dir: '/tmp/qa-sessions', fromEnv: true });
  assert.equal(resolveSessionDir({ [SESSION_DIR_ENV]: '~/qa' }, home).dir, '/Users/fixture/qa');
  assert.equal(resolveSessionDir({ [SESSION_DIR_ENV]: '~' }, home).dir, home);
  assert.equal(resolveSessionDir({ [SESSION_DIR_ENV]: 'relative/qa' }, home).dir, resolve('relative/qa'));
});

test('a session folder inside a git work tree is found by walking up for .git', async (t) => {
  const root = await tempDir(t);
  await mkdir(join(root, 'repo', '.git'), { recursive: true });
  await mkdir(join(root, 'worktree'), { recursive: true });
  await writeFile(join(root, 'worktree', '.git'), 'gitdir: /elsewhere/.git/worktrees/x\n');

  // The session folder need not exist yet.
  assert.equal(findGitWorkTree(join(root, 'repo', 'nested', 'sessions')), join(root, 'repo'));
  assert.equal(findGitWorkTree(join(root, 'repo')), join(root, 'repo'));
  assert.equal(findGitWorkTree(join(root, 'worktree', 'sessions')), join(root, 'worktree'));
  assert.equal(findGitWorkTree(join(root, 'outside', 'sessions')), null);

  // A symlink whose target is inside a work tree cannot hide it.
  await mkdir(join(root, 'repo', 'sub'));
  await symlink(join(root, 'repo', 'sub'), join(root, 'alias'));
  assert.equal(findGitWorkTree(join(root, 'alias', 'sessions')), realpathSync(join(root, 'repo')));
});

test('a session folder inside git is a setup failure; outside git it passes', async (t) => {
  const root = await tempDir(t);
  await mkdir(join(root, 'repo', '.git'), { recursive: true });
  const inside = checkSessionDir({ [SESSION_DIR_ENV]: join(root, 'repo', 'sessions') });
  assert.equal(inside.result.ok, false);
  assert.equal(inside.result.setup, true);
  assert.match(formatLine(inside.result), /^FAIL setup: session folder: .* is inside a git work tree; set STAGING_SESSION_DIR to a folder outside git$/);
  assert.deepEqual(checkSessionDir({ [SESSION_DIR_ENV]: join(root, 'qa') }).result, pass(CHECKS.sessionDir));
  assert.deepEqual(evaluateSessionDir('/x', null), pass(CHECKS.sessionDir));

  // This repository itself is refused.
  const scriptsDir = fileURLToPath(new URL('.', import.meta.url));
  assert.equal(checkSessionDir({ [SESSION_DIR_ENV]: join(scriptsDir, 'sessions') }).result.ok, false);
});

test('a role with no saved folder is a setup failure that names the sign-in command', async (t) => {
  const sessionDir = await tempDir(t);
  for (const role of ROLES) {
    const facts = await inspectSessionFolder(join(sessionDir, role));
    assert.deepEqual(facts, { exists: false, marked: false, empty: true, inUse: false });
    const result = evaluateSavedSession(role, facts);
    assert.equal(result.setup, true);
    assert.equal(formatLine(result), `FAIL setup: ${role} session: not signed in yet (run --sign-in ${role})`);
  }
});

test('only a folder made by --sign-in counts as a saved session', async (t) => {
  const sessionDir = await tempDir(t);
  const starter = await fakeSavedSession(sessionDir, 'starter');
  const starterFacts = await inspectSessionFolder(starter);
  assert.deepEqual(starterFacts, { exists: true, marked: true, empty: false, inUse: false });
  assert.deepEqual(evaluateSavedSession('starter', starterFacts), pass(CHECKS.session('starter')));

  await mkdir(join(sessionDir, 'brand'));
  await writeFile(join(sessionDir, 'brand', 'notes.txt'), 'not a Chrome profile');
  const brand = evaluateSavedSession('brand', await inspectSessionFolder(join(sessionDir, 'brand')));
  assert.equal(formatLine(brand), 'FAIL setup: brand session: the folder was not made by --sign-in, so it is left alone');
  assert.equal(brand.setup, true);
});

test('a saved session another Chrome holds open is refused and never deleted', async (t) => {
  const sessionDir = await tempDir(t);
  const dir = await fakeSavedSession(sessionDir, 'starter');
  // A live lock on this machine: this test process stands in for the Chrome.
  await symlink(`${hostname()}-${process.pid}`, join(dir, 'SingletonLock'));
  const facts = await inspectSessionFolder(dir);
  assert.equal(facts.inUse, true);
  assert.equal(
    formatLine(evaluateSavedSession('starter', facts)),
    'FAIL setup: starter session: another Chrome has this saved session open; quit it and run again',
  );
  assert.equal((await prepareSignInFolder(sessionDir, 'starter')).error.reason, 'another Chrome has this saved session open; quit it and run again');
  assert.equal(await deleteSavedSession(sessionDir, 'starter'), 'in-use');
  assert.ok((await lstat(join(dir, SESSION_MARKER))).isFile());
});

test('Chrome profile locks: only a live Chrome on this machine counts as in use', () => {
  assert.deepEqual(parseSingletonLock('Fixture-MacBook.local-4242'), { host: 'Fixture-MacBook.local', pid: 4242 });
  for (const target of ['', null, 'no-pid-here', '-4242', 'host-0', 'host-12345678901']) {
    assert.equal(parseSingletonLock(target), null, String(target));
  }
  const isAlive = (pid) => pid === 4242;
  assert.equal(profileInUse({ host: 'h', pid: 4242 }, { hostname: 'h', isAlive }), true);
  // A lock left by a Chrome that died: Chrome clears it on its next start.
  assert.equal(profileInUse({ host: 'h', pid: 7 }, { hostname: 'h', isAlive }), false);
  assert.equal(profileInUse({ host: 'other-host', pid: 4242 }, { hostname: 'h', isAlive }), false);
  assert.equal(profileInUse(null, { hostname: 'h', isAlive }), false);
});

test('--sign-in makes each role folder with mode 0700 and the marker, and reuses its own folder', async (t) => {
  const root = await tempDir(t);
  const sessionDir = join(root, 'not-made-yet', 'sessions');
  const starterDir = join(sessionDir, 'starter');
  assert.deepEqual(await prepareSignInFolder(sessionDir, 'starter'), { dir: starterDir, createdNow: true });
  assert.equal((await stat(sessionDir)).mode & 0o777, 0o700);
  assert.equal((await stat(starterDir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(starterDir, SESSION_MARKER))).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(starterDir), [SESSION_MARKER]);
  assert.deepEqual(await prepareSignInFolder(sessionDir, 'starter'), { dir: starterDir, createdNow: false });

  // An empty folder is adopted and tightened to 0700.
  await mkdir(join(sessionDir, 'brand'), { mode: 0o755 });
  assert.deepEqual(await prepareSignInFolder(sessionDir, 'brand'), { dir: join(sessionDir, 'brand'), createdNow: false });
  assert.equal((await stat(join(sessionDir, 'brand'))).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(join(sessionDir, 'brand')), [SESSION_MARKER]);
});

test('--sign-in refuses a non-empty folder it did not make, and leaves it alone', async (t) => {
  const sessionDir = await tempDir(t);
  await mkdir(join(sessionDir, 'brand'));
  await writeFile(join(sessionDir, 'brand', 'notes.txt'), 'keep me');
  const { error } = await prepareSignInFolder(sessionDir, 'brand');
  assert.equal(formatLine(error), 'FAIL setup: brand session: the folder was not made by --sign-in, so it is left alone');
  assert.equal(error.setup, true);
  assert.deepEqual(await readdir(join(sessionDir, 'brand')), ['notes.txt']);
});

test('forgetting deletes only a marked role folder, never anything else', async (t) => {
  const sessionDir = await tempDir(t);
  await fakeSavedSession(sessionDir, 'starter');
  await writeFile(join(sessionDir, 'keep.txt'), 'not a session');
  assert.equal(await deleteSavedSession(sessionDir, 'starter'), 'deleted');
  assert.equal(await deleteSavedSession(sessionDir, 'brand'), 'none');
  assert.deepEqual(await readdir(sessionDir), ['keep.txt']);

  await mkdir(join(sessionDir, 'brand'));
  await writeFile(join(sessionDir, 'brand', 'notes.txt'), 'keep me');
  assert.equal(await deleteSavedSession(sessionDir, 'brand'), 'unmarked');
  assert.deepEqual(await readdir(join(sessionDir, 'brand')), ['notes.txt']);
  await assert.rejects(deleteSavedSession(sessionDir, '../outside'), /unknown role/);
});

test('cleanup only ever deletes throwaway profiles in the temp folder, never a saved session', () => {
  const temp = '/tmp/fixture-temp';
  const sessions = '/Users/fixture/.starters-staging-qa/messages-sessions';
  const throwaway = { throwaway: true, userDataDir: `${temp}/${THROWAWAY_PREFIX}abc123` };
  const saved = { throwaway: false, userDataDir: `${sessions}/starter` };
  const mislabelled = { throwaway: true, userDataDir: `${sessions}/brand` };
  const savedInTemp = { throwaway: false, userDataDir: `${temp}/${THROWAWAY_PREFIX}def456` };
  assert.deepEqual(throwawayFoldersOf([throwaway, saved, mislabelled, savedInTemp, null], [temp]), [throwaway.userDataDir]);
  assert.deepEqual(throwawayFoldersOf([saved, mislabelled], [temp]), []);

  for (const dir of [
    `${sessions}/starter`,
    `${temp}/${THROWAWAY_PREFIX}abc/starter`,
    `${temp}/${THROWAWAY_PREFIX}`,
    `${temp}/other-folder`,
    `${temp}/${THROWAWAY_PREFIX}x/../../etc`,
    `${THROWAWAY_PREFIX}relative`,
    temp,
    '',
    null,
  ]) {
    assert.equal(isThrowawayProfileDir(dir, [temp]), false, String(dir));
  }
  assert.equal(isThrowawayProfileDir(`${temp}/${THROWAWAY_PREFIX}abc123`, [temp]), true);
});

// --- Roles -------------------------------------------------------------------

// Lifts PLAN_ROLES and roleFamily() out of v3/messages.js, so the copies in the
// script cannot drift from the page without this failing.
function liftFromMessagesJs() {
  const source = readFileSync(fileURLToPath(new URL('../v3/messages.js', import.meta.url)), 'utf8');
  const planRoles = /\n( *)const PLAN_ROLES = (\{[\s\S]*?\n\1\})/.exec(source);
  const family = /\n( *)function roleFamily\(member\) \{[\s\S]*?\n\1\}/.exec(source);
  assert.ok(planRoles, 'v3/messages.js has no `const PLAN_ROLES = { ... }`');
  assert.ok(family, 'v3/messages.js has no `function roleFamily(member)`');
  return vm.runInNewContext(`const PLAN_ROLES = ${planRoles[2]};\n${family[0]}\n({ PLAN_ROLES, roleFamily });`);
}

test('PLAN_ROLES and roleFamily() match v3/messages.js', () => {
  const messages = liftFromMessagesJs();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.PLAN_ROLES)), { ...PLAN_ROLES });

  const members = [
    memberWith(),
    { id: STARTER_ID },
    memberWith(plan('talent', 'TRIALING')),
    memberWith(plan('talent', 'CANCELED')),
    memberWith(plan('brand-free'), plan('brand-paid')),
    memberWith(plan('talent'), plan('brand-paid')),
    memberWith(plan('talent'), plan('brand-free')),
    memberWith(plan('talent'), plan('brand-paid', 'CANCELED')),
    memberWith({ planId: 'pln_unknown-fixture', status: 'ACTIVE' }),
    memberWith({ planId: 'pln_unknown-fixture', status: 'ACTIVE' }, plan('brand-paid')),
    memberWith(null, plan('talent')),
  ];
  for (const planId of Object.keys(messages.PLAN_ROLES)) {
    for (const status of ['ACTIVE', 'TRIALING', 'PAST_DUE', 'CANCELED']) members.push(memberWith({ planId, status }));
  }
  for (const member of members) {
    assert.equal(roleFamily(member), messages.roleFamily(member), JSON.stringify(member));
  }
});

test('role rule: the Starter must be Talent and the Brand must hold a paid Brand plan', () => {
  const talent = memberWith(plan('talent'));
  const brandPaid = memberWith(plan('brand-paid'));
  const brandFree = memberWith(plan('brand-free'));
  const both = memberWith(plan('talent'), plan('brand-paid'));
  const none = memberWith();
  assert.equal(memberFitsRole('starter', talent), true);
  assert.equal(memberFitsRole('starter', memberWith(plan('talent', 'TRIALING'))), true);
  assert.equal(memberFitsRole('brand', brandPaid), true);
  // Brand Free plus paid Brand is a paid Brand to the route guard.
  assert.equal(memberFitsRole('brand', memberWith(plan('brand-free'), plan('brand-paid'))), true);

  for (const [role, member, label] of [
    ['brand', brandFree, 'Brand Free as the Brand'],
    ['starter', brandFree, 'Brand Free as the Starter'],
    ['starter', brandPaid, 'paid Brand as the Starter'],
    ['brand', talent, 'Talent as the Brand'],
    ['starter', both, 'Talent plus paid Brand as the Starter'],
    ['brand', both, 'Talent plus paid Brand as the Brand'],
    ['starter', none, 'no plan as the Starter'],
    ['brand', none, 'no plan as the Brand'],
    ['starter', memberWith(plan('talent', 'CANCELED')), 'a cancelled Talent plan'],
    ['brand', memberWith(plan('brand-paid', 'CANCELED')), 'a cancelled paid Brand plan'],
    ['starter', null, 'no member'],
    ['admin', talent, 'an unknown role'],
  ]) {
    assert.equal(memberFitsRole(role, member), false, label);
  }
});

test('--sign-in reports the account with fixed text and no member data', () => {
  const lines = [
    [evaluateSignInMember('starter', memberWith(plan('talent'))), 'PASS starter: signed in and session saved'],
    [evaluateSignInMember('brand', memberWith(plan('brand-paid'))), 'PASS brand: signed in and session saved'],
    [evaluateSignInMember('starter', memberWith(plan('brand-paid'))), 'FAIL starter: signed-in account is not a Talent member'],
    [evaluateSignInMember('brand', memberWith(plan('brand-free'))), 'FAIL brand: signed-in account is not a paid Brand member'],
    [evaluateSignInMember('brand', memberWith(plan('talent'), plan('brand-paid'))), 'FAIL brand: signed-in account is not a paid Brand member'],
    [evaluateSignInMember('starter', memberWith()), 'FAIL starter: signed-in account is not a Talent member'],
  ];
  for (const [result, expected] of lines) {
    const line = formatLine(result);
    assert.equal(line, expected);
    assert.equal(line.includes('mem_'), false);
    assert.equal(line.includes('pln_'), false);
  }
  assert.equal(
    signInPrompt('starter'),
    'Sign in as the test Starter (Talent plan) in the Chrome window that just opened. Waiting up to 10 minutes.',
  );
  assert.equal(
    signInPrompt('brand'),
    'Sign in as the test Brand (paid Brand plan) in the Chrome window that just opened. Waiting up to 10 minutes.',
  );
});

test('a full run fails a saved session that restores nobody or the wrong account', () => {
  assert.deepEqual(evaluateSavedMember('starter', memberWith(plan('talent'))), pass(CHECKS.signedIn('starter')));
  assert.equal(formatLine(evaluateSavedMember('starter', null)), 'FAIL starter: signed in: saved session expired (run --sign-in starter)');
  assert.equal(formatLine(evaluateSavedMember('brand', null)), 'FAIL brand: signed in: saved session expired (run --sign-in brand)');
  assert.equal(
    formatLine(evaluateSavedMember('brand', memberWith(plan('brand-free')))),
    'FAIL brand: signed in: the saved account is not a paid Brand member (run --forget-sessions brand, then --sign-in brand)',
  );
  assert.equal(
    formatLine(evaluateSavedMember('starter', memberWith(plan('brand-paid')))),
    'FAIL starter: signed in: the saved account is not a Talent member (run --forget-sessions starter, then --sign-in starter)',
  );
  assert.equal(evaluateSavedMember('starter', { id: 'not-a-member-id', planConnections: [plan('talent')] }).ok, false);
});

// --- Sign-in window ----------------------------------------------------------

test('sign-in window watch: only hard evidence counts as closed', () => {
  assert.equal(TAB_MISSING_READS, 2);
  const watch = makeWindowWatch('sign-in-tab');
  // Failed or slow reads prove nothing, however many there are.
  for (let read = 0; read < 10; read += 1) assert.equal(watch({ targetIds: null }), false);
  assert.equal(watch({ targetIds: ['other-tab'] }), false);
  // A failed read between two misses neither counts nor resets.
  assert.equal(watch({ targetIds: null }), false);
  assert.equal(watch({ targetIds: ['other-tab'] }), true);

  // The tab seen again starts the count over.
  const back = makeWindowWatch('sign-in-tab');
  assert.equal(back({ targetIds: [] }), false);
  assert.equal(back({ targetIds: ['sign-in-tab'] }), false);
  assert.equal(back({ targetIds: [] }), false);
  assert.equal(back({ targetIds: [] }), true);

  assert.equal(makeWindowWatch('sign-in-tab')({ exited: true }), true);
  assert.equal(makeWindowWatch('sign-in-tab')({ connectionClosed: true, targetIds: ['sign-in-tab'] }), true);
  assert.equal(makeWindowWatch('sign-in-tab')(), false);
});

// A fake headed Chrome for waitForSignIn. Poll n follows steps[n] (the last
// step repeats):
//   targets: 'open' (the sign-in tab is listed, the default), 'missing' (only
//            another tab is), or 'error' (Target.getTargets fails or times out)
//   member:  who getCurrentMember() reports on staging (default nobody)
//   exited / connectionClosed: Chrome quit / DevTools dropped before the poll
// A poll ends when the page is read, so polls() counts page reads.
function fakeSignInWindow(steps) {
  let poll = 0;
  const current = () => steps[Math.min(poll, steps.length - 1)];
  const child = {
    pid: 4242,
    signalCode: null,
    get exitCode() {
      return current().exited ? 0 : null;
    },
  };
  const cdp = {
    targetReads: 0,
    get closed() {
      return Boolean(current().connectionClosed);
    },
    async send(method) {
      const step = current();
      if (method === 'Target.getTargets') {
        cdp.targetReads += 1;
        if (step.targets === 'error') throw new Error('Target.getTargets timed out');
        const targetInfos = [{ targetId: 'other-tab', type: 'page' }];
        if (step.targets !== 'missing') targetInfos.push({ targetId: 'sign-in-tab', type: 'page' });
        return { targetInfos };
      }
      if (method === 'Runtime.evaluate') return { result: { objectId: 'window-1' } };
      if (method === 'Runtime.callFunctionOn') {
        poll += 1;
        if (step.targets === 'missing') throw new Error('Runtime.callFunctionOn failed: No session with given id');
        return { result: { value: { onStaging: true, ready: true, member: step.member || null } } };
      }
      return {};
    },
  };
  return { browser: { child, cdp }, page: { targetId: 'sign-in-tab', sessionId: 'session-1' }, polls: () => poll, cdp };
}

const FAST_WAIT = { pollMs: 0, timeoutMs: 60000 };

test('waitForSignIn: failed or slow DevTools reads never end a sign-in in progress', async () => {
  const signedIn = memberWith(plan('talent'));
  const fake = fakeSignInWindow([{ targets: 'error' }, { targets: 'error' }, { targets: 'error' }, { targets: 'error', member: signedIn }]);
  const sensitive = new Set();
  assert.deepEqual(await waitForSignIn(fake.browser, fake.page, sensitive, FAST_WAIT), { member: signedIn });
  assert.equal(fake.polls(), 4);
  // The member id is held for redaction.
  assert.equal(sensitive.has(STARTER_ID), true);
});

test('waitForSignIn: a tab missing from one read and then back keeps waiting', async () => {
  const signedIn = memberWith(plan('brand-paid'));
  const fake = fakeSignInWindow([
    { targets: 'missing' },
    { targets: 'open' },
    { targets: 'missing' },
    { targets: 'error' },
    { targets: 'open', member: signedIn },
  ]);
  assert.deepEqual(await waitForSignIn(fake.browser, fake.page, new Set(), FAST_WAIT), { member: signedIn });
});

test('waitForSignIn: closed only when Chrome quits, DevTools drops, or the tab is gone from two good reads', async () => {
  const signedIn = memberWith(plan('talent'));
  const gone = fakeSignInWindow([{ targets: 'missing' }, { targets: 'error' }, { targets: 'missing' }, { member: signedIn }]);
  assert.deepEqual(await waitForSignIn(gone.browser, gone.page, new Set(), FAST_WAIT), { closed: true });
  assert.equal(gone.polls(), 2);

  const quit = fakeSignInWindow([{}, { exited: true }, { member: signedIn }]);
  assert.deepEqual(await waitForSignIn(quit.browser, quit.page, new Set(), FAST_WAIT), { closed: true });
  assert.equal(quit.polls(), 1);

  const dropped = fakeSignInWindow([{ connectionClosed: true, member: signedIn }]);
  assert.deepEqual(await waitForSignIn(dropped.browser, dropped.page, new Set(), FAST_WAIT), { closed: true });
  assert.equal(dropped.cdp.targetReads, 0);
});

// A DevTools connection that records what openPage sends. `fails` names a
// method that rejects.
function fakePageCdp({ targets = [{ targetId: 'blank-tab', type: 'page', url: 'about:blank' }], fails = null } = {}) {
  const sent = [];
  return {
    sent,
    async send(method, params = {}, sessionId = undefined) {
      sent.push({ method, params, sessionId });
      if (method === fails) throw new Error(`${method} failed`);
      if (method === 'Target.getTargets') return { targetInfos: targets };
      if (method === 'Target.createTarget') return { targetId: 'new-tab' };
      if (method === 'Target.attachToTarget') return { sessionId: `session-for-${params.targetId}` };
      return {};
    },
  };
}

test('every page the checker opens has the HTTP cache off before its first navigation', async () => {
  assert.deepEqual(pageSetupCommands(), [
    { method: 'Page.enable', params: {} },
    { method: 'Network.enable', params: {} },
    { method: 'Network.setCacheDisabled', params: { cacheDisabled: true } },
  ]);

  // The about:blank tab Chrome opened, another tab, or a new one.
  for (const [targets, targetId] of [
    [[{ targetId: 'other-tab', type: 'page', url: 'https://example.com/' }, { targetId: 'blank-tab', type: 'page', url: 'about:blank' }], 'blank-tab'],
    [[{ targetId: 'worker', type: 'service_worker', url: '' }, { targetId: 'only-tab', type: 'page', url: 'chrome://newtab/' }], 'only-tab'],
    [[], 'new-tab'],
  ]) {
    const cdp = fakePageCdp({ targets });
    const page = await openPage(cdp);
    const sessionId = `session-for-${targetId}`;
    assert.deepEqual(page, { targetId, sessionId });
    const attach = cdp.sent.findIndex((call) => call.method === 'Target.attachToTarget');
    assert.deepEqual(cdp.sent[attach].params, { targetId, flatten: true });
    // Exactly the setup commands, in order, on the page's own session, and
    // nothing after them: the caller navigates only once openPage returns.
    assert.deepEqual(cdp.sent.slice(attach + 1), pageSetupCommands().map((command) => ({ ...command, sessionId })));
    assert.equal(cdp.sent.some((call) => call.method === 'Page.navigate'), false);
  }
});

test('a page whose cache cannot be turned off is never used', async () => {
  for (const fails of ['Network.enable', 'Network.setCacheDisabled']) {
    const cdp = fakePageCdp({ fails });
    await assert.rejects(openPage(cdp), new RegExp(`${fails.replace('.', '\\.')} failed`));
    assert.equal(cdp.sent.at(-1).method, fails);
  }
});

test('waitForSignIn: times out when nobody signs in, even if every read fails', async () => {
  for (const targets of ['open', 'error']) {
    const fake = fakeSignInWindow([{ targets }]);
    assert.deepEqual(await waitForSignIn(fake.browser, fake.page, new Set(), { pollMs: 1, timeoutMs: 20 }), { timedOut: true }, targets);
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
    'not signed in yet (run --sign-in starter)',
    'saved session expired (run --sign-in brand)',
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
  assert.equal(formatLine(fail('starter: signed in', 'saved session expired')), 'FAIL starter: signed in: saved session expired');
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
  assert.deepEqual(parseArgs(['--forget-sessions']), { mode: 'forget', roles: ['starter', 'brand'] });
  assert.throws(() => parseArgs(['--smoke', '--canary-only']), /only one/);
  assert.throws(() => parseArgs(['--sign-in', '--smoke']), /only one/);
  assert.throws(() => parseArgs(['--forget-sessions', '--sign-in']), /only one/);
  assert.throws(() => parseArgs(['--prod']), /unknown argument --prod/);
  // A stray value (perhaps a secret pasted as an argument) is never echoed.
  for (const arg of ['--token=abc123', 'starter.fixture@example.test', 'hunter2']) {
    assert.throws(() => parseArgs([arg]), (error) => error.message === 'unknown argument', arg);
  }
});

test('parseArgs: --sign-in takes an optional role and defaults to Starter then Brand', () => {
  assert.deepEqual(parseArgs(['--sign-in']), { mode: 'sign-in', roles: ['starter', 'brand'] });
  assert.deepEqual(parseArgs(['--sign-in', 'starter']), { mode: 'sign-in', roles: ['starter'] });
  assert.deepEqual(parseArgs(['--sign-in', 'brand']), { mode: 'sign-in', roles: ['brand'] });
  assert.deepEqual(parseArgs(['--sign-in=brand']), { mode: 'sign-in', roles: ['brand'] });
  assert.throws(() => parseArgs(['--sign-in', 'starter', '--sign-in', 'brand']), /once/);
  // A bad role is refused without being echoed.
  assert.throws(() => parseArgs(['--sign-in=hunter2']), (error) => error.message === '--sign-in takes starter or brand');
  assert.throws(() => parseArgs(['--sign-in=']), (error) => error.message === '--sign-in takes starter or brand');
  assert.throws(() => parseArgs(['--sign-in', 'hunter2']), (error) => error.message === 'unknown argument');
  // A role without --sign-in is not an argument.
  assert.throws(() => parseArgs(['starter']), (error) => error.message === 'unknown argument');
});

test('parseArgs: --forget-sessions takes an optional role and defaults to both', () => {
  assert.deepEqual(parseArgs(['--forget-sessions']), { mode: 'forget', roles: ['starter', 'brand'] });
  assert.deepEqual(parseArgs(['--forget-sessions', 'starter']), { mode: 'forget', roles: ['starter'] });
  assert.deepEqual(parseArgs(['--forget-sessions', 'brand']), { mode: 'forget', roles: ['brand'] });
  assert.deepEqual(parseArgs(['--forget-sessions=brand']), { mode: 'forget', roles: ['brand'] });
  assert.throws(() => parseArgs(['--forget-sessions', 'starter', '--forget-sessions', 'brand']), /use --forget-sessions once/);
  assert.throws(() => parseArgs(['--forget-sessions', 'brand', '--sign-in', 'brand']), /only one/);
  // A bad role is refused without being echoed.
  assert.throws(() => parseArgs(['--forget-sessions=hunter2']), (error) => error.message === '--forget-sessions takes starter or brand');
  assert.throws(() => parseArgs(['--forget-sessions=']), (error) => error.message === '--forget-sessions takes starter or brand');
  assert.throws(() => parseArgs(['--forget-sessions', 'hunter2']), (error) => error.message === 'unknown argument');
  // Only exact flags count: a longer flag is unknown.
  assert.throws(() => parseArgs(['--forget-sessionsx']), /unknown argument --forget-sessionsx/);
  // The other modes carry no roles.
  assert.deepEqual(parseArgs(['--smoke']), { mode: 'smoke' });
});

test('parseArgs: --send-test-card is its own mode, by its exact flag only', () => {
  assert.deepEqual(parseArgs(['--send-test-card']), { mode: 'send-test-card' });
  // The plain run never selects it.
  assert.deepEqual(parseArgs([]), { mode: 'full' });
  assert.throws(() => parseArgs(['--send-test-card', '--smoke']), /only one/);
  assert.throws(() => parseArgs(['--canary-only', '--send-test-card']), /only one/);
  assert.throws(() => parseArgs(['--send-test-card', '--sign-in']), /only one/);
  assert.throws(() => parseArgs(['--forget-sessions', '--send-test-card']), /only one/);
  // No other spelling selects it, and it takes no value.
  assert.throws(() => parseArgs(['--send-test-card=yes']), (error) => error.message === 'unknown argument');
  assert.throws(() => parseArgs(['--send-test-cards']), /unknown argument --send-test-cards/);
  assert.throws(() => parseArgs(['--send-test-card', 'starter']), (error) => error.message === 'unknown argument');
});

test('the watchdog gives --sign-in time for a person; other runs keep 6 minutes', () => {
  assert.equal(runTimeoutMs({ mode: 'full' }), 6 * 60 * 1000);
  assert.equal(runTimeoutMs({ mode: 'smoke' }), 6 * 60 * 1000);
  assert.ok(runTimeoutMs({ mode: 'sign-in', roles: ['starter'] }) > SIGN_IN_TIMEOUT_MS);
  assert.ok(runTimeoutMs({ mode: 'sign-in', roles: ['starter', 'brand'] }) > 2 * SIGN_IN_TIMEOUT_MS);
  // --send-test-card is the full run plus the card step.
  assert.equal(runTimeoutMs({ mode: 'send-test-card' }), 8 * 60 * 1000);
});

// Chrome's stderr is not read (its crash handler can hold the pipe open), so
// DevToolsActivePort is the only source of the DevTools URL.
test('DevTools URL comes from DevToolsActivePort, local only', () => {
  const url = 'ws://127.0.0.1:53211/devtools/browser/4f6c2a1e-0b7d-4a8e-9f3c-2d1e0a9b8c7d';
  assert.equal(parseDevToolsActivePort('53211\n/devtools/browser/4f6c2a1e-0b7d-4a8e-9f3c-2d1e0a9b8c7d\n'), url);
  assert.equal(parseDevToolsActivePort('53211\r\n/devtools/browser/4f6c2a1e-0b7d-4a8e-9f3c-2d1e0a9b8c7d'), url);
  assert.equal(parseDevToolsActivePort('nothing yet'), null);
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

// Drives the probe the way v3/messages.js drives the real objects when Xano
// answers within the head start: the select comes before the mount, and TalkJS
// reports the conversation once its frame has loaded.
async function bootWithHeadStart(win) {
  const owner = win.StartersTalkJsSessionOwner;
  const session = await owner.openSession({ clientOwner: MESSAGES_CLIENT_OWNER });
  const inbox = session.createInbox({ theme: { name: 'x' } });
  const receipt = await owner.authorizeConversation({ clientOwner: MESSAGES_CLIENT_OWNER, counterpartId: BRAND_ID });
  await inbox.select(receipt.conversationId);
  await inbox.mount({ id: 'talkjs-container' });
  return { inbox, receipt };
}

// The same when Xano answers later: the inbox mounts first and switches.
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

// An inbox whose select() before the mount only sets what the frame will open,
// like TalkJS: nothing is reported until the test says so.
class QuietInbox extends FakeInbox {
  async select() {}
}

test('probe: a select before the mount counts, and still needs TalkJS to report that conversation', async () => {
  const win = fakeWindow();
  install(win);
  const owner = fakeOwner();
  owner.session.createInbox = () => new QuietInbox();
  win.StartersTalkJsSessionOwner = owner;
  const { inbox } = await bootWithHeadStart(win);

  assert.equal(win[PROBE_KEY].selectCalls, 1);
  assert.equal(win[PROBE_KEY].selectRequestedId, CONVERSATION_ID);
  assert.equal(win[PROBE_KEY].selectFailed, false);
  assert.equal(selectionSettled(stateFrom(win)), false);
  assert.equal(evaluateSelected('brand', stateFrom(win)).reason, 'inbox.select() ran but the inbox reported no selected conversation');

  inbox.emit(CONVERSATION_ID);
  assert.equal(selectionSettled(stateFrom(win)), true);
  assert.equal(evaluateSelected('brand', stateFrom(win)).ok, true);

  // Asking once more, as the page does when TalkJS stays silent, is one more call.
  await inbox.select(CONVERSATION_ID);
  assert.equal(win[PROBE_KEY].selectCalls, 2);
  assert.equal(evaluateSelected('brand', stateFrom(win)).ok, true);
});

test('probe: a select before the mount that was refused, or named another conversation, fails', async () => {
  const boot = async (select, id) => {
    const win = fakeWindow();
    install(win);
    const owner = fakeOwner();
    owner.session.createInbox = () => {
      const inbox = new FakeInbox();
      inbox.select = select;
      return inbox;
    };
    win.StartersTalkJsSessionOwner = owner;
    const session = await win.StartersTalkJsSessionOwner.openSession({});
    const inbox = session.createInbox({});
    await win.StartersTalkJsSessionOwner.authorizeConversation({ clientOwner: MESSAGES_CLIENT_OWNER, counterpartId: BRAND_ID });
    try {
      await inbox.select(id);
    } catch (error) {
      // The page logs it and mounts the inbox anyway.
    }
    await inbox.mount({ id: 'talkjs-container' });
    inbox.emit(CONVERSATION_ID);
    return evaluateSelected('starter', stateFrom(win)).reason;
  };
  assert.equal(await boot(async () => { throw new Error('select'); }, CONVERSATION_ID), 'inbox.select() rejected');
  assert.equal(await boot(() => { throw new Error('select'); }, CONVERSATION_ID), 'inbox.select() rejected');
  assert.equal(await boot(async () => {}, 'conv_other'), 'inbox.select() was not called with the authorized conversation');
});

test('probe: another inbox\'s select never counts for the page\'s own', async () => {
  const win = fakeWindow();
  install(win);
  const owner = fakeOwner();
  win.StartersTalkJsSessionOwner = owner;
  const session = await win.StartersTalkJsSessionOwner.openSession({});
  const other = session.createInbox({});
  await other.select(CONVERSATION_ID);
  const inbox = session.createInbox({});
  await win.StartersTalkJsSessionOwner.authorizeConversation({ clientOwner: MESSAGES_CLIENT_OWNER, counterpartId: BRAND_ID });
  await inbox.mount({ id: 'talkjs-container' });
  inbox.emit(CONVERSATION_ID);
  assert.equal(win[PROBE_KEY].selectCalls, 0);
  assert.equal(evaluateSelected('starter', stateFrom(win)).reason, 'the page did not call inbox.select()');
});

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

test('pageCurrentMember returns only the id and each plan connection\'s plan id and status', async () => {
  const memberstack = {
    getCurrentMember: async () => ({
      data: {
        id: STARTER_ID,
        auth: { email: 'x@example.test' },
        customFields: { 'free-user': 'Fixture' },
        planConnections: [
          { planId: 'pln_fixture-talent', status: 'ACTIVE', payment: { amount: 100 }, customerId: 'cus_fixture' },
          null,
          { status: 'ACTIVE' },
          { planId: 'pln_fixture-brand' },
        ],
      },
    }),
  };
  const current = inPage(pageCurrentMember, { location: { origin: STAGING_ORIGIN }, $memberstackDom: memberstack });
  assert.deepEqual(JSON.parse(JSON.stringify(await current(STAGING_ORIGIN))), {
    onStaging: true,
    ready: true,
    member: {
      id: STARTER_ID,
      planConnections: [{ planId: 'pln_fixture-talent', status: 'ACTIVE' }, { planId: 'pln_fixture-brand', status: '' }],
    },
  });

  const loggedOut = inPage(pageCurrentMember, {
    location: { origin: STAGING_ORIGIN },
    $memberstackDom: { getCurrentMember: async () => ({ data: null }) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await loggedOut(STAGING_ORIGIN))), { onStaging: true, ready: true, member: null });
  const notLoaded = inPage(pageCurrentMember, { location: { origin: STAGING_ORIGIN } });
  assert.deepEqual(JSON.parse(JSON.stringify(await notLoaded(STAGING_ORIGIN))), { onStaging: true, ready: false, member: null });
});

test('pageCurrentMember never calls Memberstack off the staging origin', async () => {
  let called = false;
  const current = inPage(pageCurrentMember, {
    location: { origin: 'https://accounts.example.test' },
    $memberstackDom: { getCurrentMember: async () => { called = true; return { data: { id: STARTER_ID } }; } },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await current(STAGING_ORIGIN))), { onStaging: false, ready: false, member: null });
  assert.equal(called, false);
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

// --- main() without saved sessions or Chrome (no network, no browser) -------

test('main with no saved sessions exits 2 with one setup failure per role and creates nothing', async (t) => {
  const sessionDir = await tempDir(t);
  const { code, lines } = await runMain([], { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    'PASS setup: session folder',
    'FAIL setup: starter session: not signed in yet (run --sign-in starter)',
    'FAIL setup: brand session: not signed in yet (run --sign-in brand)',
    'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
    'SUMMARY 1 passed, 3 failed',
  ]);
  assert.deepEqual(await readdir(sessionDir), []);
});

test('main refuses a session folder inside a git work tree and creates nothing there', async (t) => {
  const root = await tempDir(t);
  await mkdir(join(root, 'repo', '.git'), { recursive: true });
  for (const argv of [[], ['--sign-in'], ['--forget-sessions'], ['--forget-sessions', 'brand']]) {
    const { code, lines } = await runMain(argv, { [SESSION_DIR_ENV]: join(root, 'repo', 'sessions'), CHROME_PATH: NO_CHROME });
    assert.equal(code, EXIT_CODES.setup, argv.join(' '));
    assert.match(lines[0], /^FAIL setup: session folder: .* is inside a git work tree/, argv.join(' '));
    assert.equal(lines.some((line) => / session: /.test(line) && !line.startsWith('FAIL setup: session folder')), false, argv.join(' '));
    assert.deepEqual((await readdir(join(root, 'repo'))).sort(), ['.git'], argv.join(' '));
  }
});

test('main with saved sessions passes setup and never prints the conversation id', async (t) => {
  const sessionDir = await tempDir(t);
  for (const role of ROLES) await fakeSavedSession(sessionDir, role);
  const env = { [SESSION_DIR_ENV]: sessionDir, [CONVERSATION_ENV]: CONVERSATION_ID, CHROME_PATH: NO_CHROME };
  const { code, lines } = await runMain([], env);
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    `PASS setup: ${CONVERSATION_ENV}`,
    'PASS setup: session folder',
    'PASS setup: starter session',
    'PASS setup: brand session',
    'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
    'SUMMARY 4 passed, 1 failed',
  ]);
  assert.equal(lines.join('\n').includes(CONVERSATION_ID), false);
  // A full run never changes a saved profile.
  for (const role of ROLES) {
    assert.deepEqual((await readdir(join(sessionDir, role))).sort(), ['Local State', SESSION_MARKER].sort());
  }
});

test('main --sign-in without Chrome stops at setup and makes no session folder', async (t) => {
  const sessionDir = await tempDir(t);
  const { code, lines } = await runMain(['--sign-in'], { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    'PASS setup: session folder',
    'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
    'SUMMARY 1 passed, 1 failed',
  ]);
  assert.deepEqual(await readdir(sessionDir), []);
});

test('main --forget-sessions prints one PASS line per role and deletes only saved sessions', async (t) => {
  const empty = await tempDir(t);
  const none = await runMain(['--forget-sessions'], { [SESSION_DIR_ENV]: empty });
  assert.equal(none.code, EXIT_CODES.passed);
  assert.deepEqual(none.lines, ['PASS starter: no saved session', 'PASS brand: no saved session', 'SUMMARY 2 passed, 0 failed']);

  const sessionDir = await tempDir(t);
  for (const role of ROLES) await fakeSavedSession(sessionDir, role);
  await writeFile(join(sessionDir, 'keep.txt'), 'not a session');
  const forgot = await runMain(['--forget-sessions'], { [SESSION_DIR_ENV]: sessionDir });
  assert.equal(forgot.code, EXIT_CODES.passed);
  assert.deepEqual(forgot.lines, ['PASS starter: saved session forgotten', 'PASS brand: saved session forgotten', 'SUMMARY 2 passed, 0 failed']);
  assert.deepEqual(await readdir(sessionDir), ['keep.txt']);
});

test('main --forget-sessions leaves a folder it did not make and exits 2', async (t) => {
  const sessionDir = await tempDir(t);
  await mkdir(join(sessionDir, 'brand'));
  await writeFile(join(sessionDir, 'brand', 'notes.txt'), 'keep me');
  const { code, lines } = await runMain(['--forget-sessions'], { [SESSION_DIR_ENV]: sessionDir });
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    'PASS starter: no saved session',
    'FAIL brand: saved session forgotten: the folder was not made by --sign-in, so it is left alone',
    'SUMMARY 1 passed, 1 failed',
  ]);
  assert.deepEqual(await readdir(join(sessionDir, 'brand')), ['notes.txt']);
});

test('main --forget-sessions <role> deletes only that role\'s saved session', async (t) => {
  const sessionDir = await tempDir(t);
  for (const role of ROLES) await fakeSavedSession(sessionDir, role);

  const brand = await runMain(['--forget-sessions', 'brand'], { [SESSION_DIR_ENV]: sessionDir });
  assert.equal(brand.code, EXIT_CODES.passed);
  assert.deepEqual(brand.lines, ['PASS brand: saved session forgotten', 'SUMMARY 1 passed, 0 failed']);
  assert.deepEqual(await readdir(sessionDir), ['starter']);
  assert.deepEqual((await readdir(join(sessionDir, 'starter'))).sort(), ['Local State', SESSION_MARKER].sort());

  const again = await runMain(['--forget-sessions=brand'], { [SESSION_DIR_ENV]: sessionDir });
  assert.equal(again.code, EXIT_CODES.passed);
  assert.deepEqual(again.lines, ['PASS brand: no saved session', 'SUMMARY 1 passed, 0 failed']);
  assert.deepEqual(await readdir(sessionDir), ['starter']);

  const starter = await runMain(['--forget-sessions', 'starter'], { [SESSION_DIR_ENV]: sessionDir });
  assert.equal(starter.code, EXIT_CODES.passed);
  assert.deepEqual(starter.lines, ['PASS starter: saved session forgotten', 'SUMMARY 1 passed, 0 failed']);
  assert.deepEqual(await readdir(sessionDir), []);
});

test('main --forget-sessions <role> leaves that role\'s unmarked folder and the other role alone', async (t) => {
  const sessionDir = await tempDir(t);
  await fakeSavedSession(sessionDir, 'starter');
  await mkdir(join(sessionDir, 'brand'));
  await writeFile(join(sessionDir, 'brand', 'notes.txt'), 'keep me');
  const { code, lines } = await runMain(['--forget-sessions', 'brand'], { [SESSION_DIR_ENV]: sessionDir });
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    'FAIL brand: saved session forgotten: the folder was not made by --sign-in, so it is left alone',
    'SUMMARY 0 passed, 1 failed',
  ]);
  assert.deepEqual(await readdir(join(sessionDir, 'brand')), ['notes.txt']);
  assert.deepEqual((await readdir(join(sessionDir, 'starter'))).sort(), ['Local State', SESSION_MARKER].sort());
});

test('main rejects unknown arguments with exit 2', async () => {
  const { code, lines } = await runMain(['--production'], {});
  assert.equal(code, EXIT_CODES.setup);
  assert.equal(lines[0], 'FAIL arguments: unknown argument --production');
});

// --- Test card (--send-test-card) --------------------------------------------
// None of these sends anything: the page is a vm sandbox with a stand-in
// TalkJS session, and main() stops at setup before any browser starts.

const ADAPTER_SOURCE = readFileSync(ADAPTER_PATH, 'utf8');
const REQUEST_ID = '6f1c2d4e-8a9b-4c3d-9e2f-1a2b3c4d5e6f';

test('the test card starts 3 days ahead, on the hour', () => {
  assert.equal(testCardStartUtc(Date.parse('2026-12-15T15:37:12.345Z')), '2026-12-18T15:00:00.000Z');
  for (const now of [Date.parse('2026-12-31T23:59:59.999Z'), Date.parse('2027-03-28T01:00:00.000Z'), Date.parse('2026-06-01T12:00:00.001Z')]) {
    const start = Date.parse(testCardStartUtc(now));
    assert.equal(start % (3600 * 1000), 0);
    assert.ok(start - now > 71 * 3600 * 1000 && start - now <= 72 * 3600 * 1000);
  }
});

test('the adapter source check reads this checkout\'s adapter and refuses anything else', () => {
  assert.equal(ADAPTER_PATH.endsWith(join('v3', 'call-request-adapter.js')), true);
  assert.deepEqual(evaluateAdapterSource(ADAPTER_SOURCE), pass(CHECKS.adapterSource));
  for (const source of [null, '', 'console.log("not the adapter")']) {
    const result = evaluateAdapterSource(source);
    assert.equal(result.ok, false);
    assert.equal(result.setup, true);
  }
});

test('the sent-card check passes an open call_request card and never echoes page values', () => {
  const sent = { ok: true, reason: '', requestId: REQUEST_ID, type: 'call_request', status: 'open' };
  assert.deepEqual(evaluateTestCardSent(sent), pass(CHECKS.testCardSent));
  assert.equal(REQUEST_ID_PATTERN.test(REQUEST_ID), true);
  const cases = [
    [null, 'the page returned nothing'],
    [{ ok: false, reason: 'client_mode_not_allowed' }, 'the adapter answered client_mode_not_allowed'],
    [{ ok: false, reason: 'no_session' }, 'the adapter answered no_session'],
    // A reason that is not a reason code is not printed.
    [{ ok: false, reason: `${STARTER_ID} said no` }, 'the adapter answered an unknown reason'],
    [{ ...sent, requestId: '' }, 'the adapter returned no valid requestId'],
    [{ ...sent, requestId: 'has space' }, 'the adapter returned no valid requestId'],
    [{ ...sent, type: 'kind' }, 'the sent card is not type call_request'],
    [{ ...sent, status: 'booked' }, 'the sent card is not status open'],
  ];
  for (const [value, reason] of cases) {
    assert.deepEqual(evaluateTestCardSent(value), fail(CHECKS.testCardSent, reason), JSON.stringify(value));
  }
  assert.equal(CHECKS.testCardSent, 'starter: test card sent');
});

test('the card read check wants the sent card newest, call_request and open, for each role', () => {
  const read = { ok: true, count: 2, newest: { requestId: REQUEST_ID, type: 'call_request', status: 'open' } };
  for (const role of ROLES) {
    assert.deepEqual(evaluateTestCardSeen(role, read, REQUEST_ID), pass(CHECKS.testCardShows(role)));
  }
  assert.equal(CHECKS.testCardShows('brand'), 'brand: test card shows with call_request custom data');
  const cases = [
    [null, 'listCards returned nothing'],
    [{ ok: false, reason: 'not_allowed' }, 'listCards answered not_allowed'],
    [{ ok: true, count: 0, newest: null }, 'no call request card in the conversation'],
    [{ ...read, newest: { ...read.newest, requestId: 'older-card' } }, 'the newest card is not the one the Starter sent'],
    [{ ...read, newest: { ...read.newest, type: 'other' } }, 'the newest card is not type call_request'],
    [{ ...read, newest: { ...read.newest, status: 'replaced' } }, 'the newest card is not status open'],
  ];
  for (const [value, reason] of cases) {
    const result = evaluateTestCardSeen('brand', value, REQUEST_ID);
    assert.deepEqual(result, fail(CHECKS.testCardShows('brand'), reason), JSON.stringify(value));
    assert.equal(formatLine(result, [REQUEST_ID]).includes(REQUEST_ID), false);
  }
  // No sent card to compare with never passes.
  assert.equal(evaluateTestCardSeen('brand', read, null).ok, false);
});

test('the card read keeps polling until the sent card shows or listCards gives a final answer', () => {
  const ours = { ok: true, count: 1, newest: { requestId: REQUEST_ID, type: 'call_request', status: 'open' } };
  assert.equal(testCardReadSettled(ours, REQUEST_ID), true);
  for (const reason of ['not_allowed', 'invalid', 'off_staging', 'adapter_missing']) {
    assert.equal(testCardReadSettled({ ok: false, reason }, REQUEST_ID), true, reason);
  }
  for (const value of [null, { ok: false, reason: 'no_session' }, { ok: false, reason: 'unavailable' },
    { ok: true, count: 0, newest: null }, { ...ours, newest: { ...ours.newest, requestId: 'older-card' } }]) {
    assert.equal(testCardReadSettled(value, REQUEST_ID), false, JSON.stringify(value));
  }
  assert.equal(testCardReadSettled(ours, null), false);
});

// A /messages page in a vm sandbox: the session owner, Memberstack and a
// stand-in TalkJS session that records what is sent and serves it back to
// subscribeMessages newest first.
function cardPage({ origin = STAGING_ORIGIN, hostname = 'the-starters-3-0.webflow.io', inFrame = false, pageAdapter } = {}) {
  const messages = [];
  const opened = [];
  const session = {
    conversation(id) {
      return {
        async send(params) {
          const message = { id: `msg_${messages.length + 1}`, conversationId: id, sender: { id: STARTER_ID }, text: params.text, custom: params.custom };
          messages.unshift(message);
          return { id: message.id };
        },
        subscribeMessages(callback) {
          setTimeout(() => callback(messages.filter((message) => message.conversationId === id), true), 0);
          return { unsubscribe() {} };
        },
      };
    },
  };
  const sandbox = {
    URL,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    console: { warn() {} },
    location: { origin, hostname },
    Talk: {},
    $memberstackDom: { getCurrentMember: async () => ({ data: { id: STARTER_ID } }) },
    StartersTalkJsSessionOwner: {
      debugSnapshot: () => ({ clientOwners: [MESSAGES_CLIENT_OWNER] }),
      openSession: async (options) => {
        opened.push(options.clientOwner);
        return session;
      },
    },
  };
  if (pageAdapter !== undefined) sandbox.StartersCallRequestAdapter = pageAdapter;
  sandbox.window = sandbox;
  sandbox.top = inFrame ? {} : sandbox;
  vm.createContext(sandbox);
  return {
    sandbox,
    messages,
    opened,
    inject: () => vm.runInContext(adapterInjectionSource(ADAPTER_SOURCE), sandbox),
    compile: (fn) => vm.runInContext(`(${fn.toString()})`, sandbox),
  };
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const cardInput = () => ({
  conversationId: CONVERSATION_ID,
  startUtc: testCardStartUtc(Date.now()),
  brandTz: TEST_CARD_BRAND_TZ,
  callTypes: [...TEST_CARD_CALL_TYPES],
});

test('test card: the local adapter loads under a private key and sends exactly one open call_request card', async () => {
  const page = cardPage();
  assert.equal(page.inject(), true);
  // Private and non-enumerable; the page's documented global is not created.
  assert.equal(Object.keys(page.sandbox).includes(ADAPTER_KEY), false);
  assert.equal(page.sandbox.StartersCallRequestAdapter, undefined);
  const loaded = page.sandbox[ADAPTER_KEY];
  assert.equal(page.inject(), true);
  assert.equal(page.sandbox[ADAPTER_KEY], loaded);

  const send = page.compile(pageSendTestCard);
  const input = cardInput();
  const sent = plain(await send(STAGING_ORIGIN, ADAPTER_KEY, TEST_CARD_SENT_KEY, input));
  assert.deepEqual(evaluateTestCardSent(sent), pass(CHECKS.testCardSent));
  // Only the fields the checks need come back: no message text.
  assert.deepEqual(Object.keys(sent).sort(), ['ok', 'reason', 'requestId', 'status', 'type']);
  assert.equal(page.messages.length, 1);
  const [message] = page.messages;
  assert.equal(message.conversationId, CONVERSATION_ID);
  assert.deepEqual(plain(message.custom), {
    type: 'call_request',
    requestId: sent.requestId,
    status: 'open',
    startUtc: input.startUtc,
    closesUtc: new Date(Date.parse(input.startUtc) - 24 * 3600 * 1000).toISOString(),
    starterTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    brandTz: 'America/New_York',
    callTypes: 'free',
  });
  // Through the page's own /messages session, never a new one.
  assert.deepEqual(page.opened, [MESSAGES_CLIENT_OWNER]);

  // A second call in the same page refuses and sends nothing.
  assert.equal((await send(STAGING_ORIGIN, ADAPTER_KEY, TEST_CARD_SENT_KEY, cardInput())).reason, 'already_sent');
  assert.equal(page.messages.length, 1);
});

test('test card: listCards reads the newest card for either role, without its text', async () => {
  const page = cardPage();
  page.inject();
  const sent = plain(await page.compile(pageSendTestCard)(STAGING_ORIGIN, ADAPTER_KEY, TEST_CARD_SENT_KEY, cardInput()));
  const list = page.compile(pageListTestCards);
  for (const role of ROLES) {
    const read = plain(await list(STAGING_ORIGIN, ADAPTER_KEY, CONVERSATION_ID, role));
    assert.deepEqual(read, { ok: true, count: 1, newest: { requestId: sent.requestId, type: 'call_request', status: 'open' } });
    assert.equal(testCardReadSettled(read, sent.requestId), true);
    assert.deepEqual(evaluateTestCardSeen(role, read, sent.requestId), pass(CHECKS.testCardShows(role)));
  }
  assert.equal(page.messages.length, 1);
  const empty = plain(await list(STAGING_ORIGIN, ADAPTER_KEY, 'conv_other', 'brand'));
  assert.deepEqual(empty, { ok: true, count: 0, newest: null });
});

test('test card: the page\'s own adapter global is neither used nor replaced', async () => {
  const pageAdapter = { create() { throw new Error('the page copy was used') } };
  const page = cardPage({ pageAdapter });
  assert.equal(page.inject(), true);
  assert.equal(page.sandbox.StartersCallRequestAdapter, pageAdapter);
  const sent = plain(await page.compile(pageSendTestCard)(STAGING_ORIGIN, ADAPTER_KEY, TEST_CARD_SENT_KEY, cardInput()));
  assert.equal(sent.ok, true);
  assert.equal(page.messages.length, 1);
});

test('test card: nothing loads or sends off the staging origin, in a frame, or without the adapter', async () => {
  for (const options of [{ origin: 'https://www.thestarters.com', hostname: 'www.thestarters.com' }, { inFrame: true }]) {
    const page = cardPage(options);
    assert.equal(page.inject(), false);
    assert.equal(Object.prototype.hasOwnProperty.call(page.sandbox, ADAPTER_KEY), false);
    const sent = await page.compile(pageSendTestCard)(STAGING_ORIGIN, ADAPTER_KEY, TEST_CARD_SENT_KEY, cardInput());
    assert.equal(sent.reason, 'off_staging');
    const read = await page.compile(pageListTestCards)(STAGING_ORIGIN, ADAPTER_KEY, CONVERSATION_ID, 'brand');
    assert.equal(read.reason, 'off_staging');
    assert.equal(page.messages.length, 0);
  }
  const bare = cardPage();
  const sent = await bare.compile(pageSendTestCard)(STAGING_ORIGIN, ADAPTER_KEY, TEST_CARD_SENT_KEY, cardInput());
  assert.equal(sent.reason, 'adapter_missing');
  // Refused before the one-send flag is set.
  assert.equal(Object.prototype.hasOwnProperty.call(bare.sandbox, TEST_CARD_SENT_KEY), false);
  assert.equal(bare.messages.length, 0);
});

test('main --send-test-card checks the local adapter at setup and stops before any browser without sessions', async (t) => {
  const sessionDir = await tempDir(t);
  const { code, lines } = await runMain(['--send-test-card'], { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    'PASS setup: session folder',
    'FAIL setup: starter session: not signed in yet (run --sign-in starter)',
    'FAIL setup: brand session: not signed in yet (run --sign-in brand)',
    'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
    'PASS setup: call request adapter source',
    'SUMMARY 2 passed, 3 failed',
  ]);
  assert.deepEqual(await readdir(sessionDir), []);

  for (const role of ROLES) await fakeSavedSession(sessionDir, role);
  const env = { [SESSION_DIR_ENV]: sessionDir, [CONVERSATION_ENV]: CONVERSATION_ID, CHROME_PATH: NO_CHROME };
  const withSessions = await runMain(['--send-test-card'], env);
  assert.equal(withSessions.code, EXIT_CODES.setup);
  assert.equal(withSessions.lines.includes('PASS setup: call request adapter source'), true);
  assert.equal(withSessions.lines.join('\n').includes(CONVERSATION_ID), false);
  for (const role of ROLES) {
    assert.deepEqual((await readdir(join(sessionDir, role))).sort(), ['Local State', SESSION_MARKER].sort());
  }
});

// --- Read time (--read-time) -------------------------------------------------
// None of these reaches Xano: the page is a vm sandbox with a stand-in fetch,
// and main() stops at setup before any browser starts.

const BEARER = 'xano-bearer-fixture';

test('parseArgs: --read-time is its own mode, by its exact flag only', () => {
  assert.deepEqual(parseArgs(['--read-time']), { mode: 'read-time' });
  assert.throws(() => parseArgs(['--read-time', '--send-test-card']), /only one/);
  assert.throws(() => parseArgs(['--read-time', '--canary-only']), /only one/);
  assert.throws(() => parseArgs(['--read-time=yes']), (error) => error.message === 'unknown argument');
  assert.throws(() => parseArgs(['--read-times']), /unknown argument --read-times/);
  assert.equal(runTimeoutMs({ mode: 'read-time' }), 8 * 60 * 1000);
});

test('the made-up conversation id has a valid TalkJS shape and the fixed prefix', () => {
  const id = madeUpConversationId();
  assert.equal(CONVERSATION_ID_PATTERN.test(id), true);
  assert.equal(id.startsWith(MADE_UP_CONVERSATION_PREFIX), true);
  assert.notEqual(madeUpConversationId(), id);
  assert.equal(madeUpConversationId('abc123'), `${MADE_UP_CONVERSATION_PREFIX}abc123`);
});

const answer = (overrides = {}) => ({
  status: 'none', hasStartUtc: false, startUtcValid: false, hasTimezone: false, cached: false, reasonCode: '', ...overrides,
});
const agreed = (overrides = {}) => answer({ status: 'agreed', hasStartUtc: true, startUtcValid: true, hasTimezone: true, ...overrides });

test('a valid read-time answer: a known status, and a start time and timezone only when one was found', () => {
  assert.equal(readTimeAnswerProblem(answer()), '');
  assert.equal(readTimeAnswerProblem(answer({ reasonCode: 'ai_unavailable' })), '');
  assert.equal(readTimeAnswerProblem(agreed()), '');
  assert.equal(readTimeAnswerProblem(agreed({ status: 'proposed' })), '');
  assert.equal(readTimeAnswerProblem(null), 'the endpoint answered no JSON');
  assert.equal(readTimeAnswerProblem(answer({ status: 'maybe' })), 'the endpoint answered an unknown status');
  assert.equal(readTimeAnswerProblem(answer({ hasStartUtc: true })), 'status none came with a start time');
  assert.equal(readTimeAnswerProblem(agreed({ startUtcValid: false })), 'status agreed came without a valid start time');
  assert.equal(readTimeAnswerProblem(agreed({ hasTimezone: false })), 'status agreed came without a timezone');
});

test('read-time shared conversation: 200 with a valid answer passes and names only its kind', () => {
  const ok = evaluateReadTimeShared({ status: 200, answer: answer({ reasonCode: 'ai_unavailable' }) });
  assert.equal(ok.ok, true);
  assert.equal(formatLine(ok), `PASS ${CHECKS.readTimeShared} (none, ai_unavailable)`);
  assert.equal(formatLine(evaluateReadTimeShared({ status: 200, answer: agreed() })), `PASS ${CHECKS.readTimeShared} (agreed)`);
  assert.equal(formatLine(evaluateReadTimeShared({ status: 200, answer: agreed({ cached: true }) })), `PASS ${CHECKS.readTimeShared} (agreed, cached)`);
  assert.equal(evaluateReadTimeShared({ status: 403, answer: null }).reason, 'got HTTP 403');
  assert.equal(evaluateReadTimeShared({ status: 0, answer: null }).reason, 'the request failed');
  assert.equal(evaluateReadTimeShared(null).reason, 'the request failed');
  assert.equal(evaluateReadTimeShared({ status: 200, answer: answer({ status: '' }) }).reason, 'the endpoint answered an unknown status');
});

test('read-time cache: the second call must be cached with the same status', () => {
  const first = { status: 200, answer: agreed() };
  assert.equal(formatLine(evaluateReadTimeCached(first, { status: 200, answer: agreed({ cached: true }) })), `PASS ${CHECKS.readTimeCached} (agreed, cached)`);
  assert.equal(evaluateReadTimeCached(first, { status: 200, answer: agreed() }).reason, 'not cached');
  // Without the AI (no key, cap, switched off) nothing is cached, and the line says why.
  assert.equal(
    evaluateReadTimeCached({ status: 200, answer: answer({ reasonCode: 'ai_unavailable' }) }, { status: 200, answer: answer({ reasonCode: 'ai_unavailable' }) }).reason,
    'not cached (the endpoint answered ai_unavailable)',
  );
  assert.equal(evaluateReadTimeCached(first, { status: 200, answer: answer({ cached: true }) }).reason, 'the cached status differs from the first answer');
  assert.equal(evaluateReadTimeCached(first, { status: 500, answer: null }).reason, 'got HTTP 500');
});

test('read-time made-up conversation: only 403 passes', () => {
  assert.deepEqual(evaluateReadTimeForeign({ status: 403, answer: null }), pass(CHECKS.readTimeForeign));
  for (const status of [200, 400, 401, 404, 500, 0]) {
    assert.equal(evaluateReadTimeForeign({ status, answer: null }).ok, false, String(status));
  }
});

// A Starter /messages page in a vm sandbox with a stand-in fetch that records
// each request and answers from `replies` in order.
function readTimePage({ origin = STAGING_ORIGIN, inFrame = false, bridge = true, bearer = BEARER, replies = [] } = {}) {
  const requests = [];
  const bearerCalls = [];
  let next = 0;
  const sandbox = {
    JSON,
    Date,
    Number,
    Array,
    Intl,
    AbortSignal,
    location: { origin },
    fetch: async (url, init) => {
      requests.push({ url, init });
      const reply = replies[Math.min(next, replies.length - 1)];
      next += 1;
      if (reply instanceof Error) throw reply;
      return { status: reply.status, json: async () => reply.body };
    },
  };
  if (bridge) {
    sandbox.getXanoAuthToken = async (options) => {
      bearerCalls.push(options);
      if (bearer instanceof Error) throw bearer;
      return bearer;
    };
  }
  sandbox.window = sandbox;
  sandbox.top = inFrame ? {} : sandbox;
  vm.createContext(sandbox);
  return { requests, bearerCalls, run: vm.runInContext(`(${pageReadTime.toString()})`, sandbox) };
}

const readTimeRequests = (sharedId, madeUpId) => [
  { conversationId: sharedId, brandTz: READ_TIME_BRAND_TZ },
  { conversationId: sharedId, brandTz: READ_TIME_BRAND_TZ },
  { conversationId: madeUpId, brandTz: READ_TIME_BRAND_TZ },
];

test('pageReadTime posts with the page bearer and returns only the answer shape', async () => {
  const madeUp = madeUpConversationId('fixture');
  const page = readTimePage({
    replies: [
      { status: 200, body: { status: 'agreed', start_utc: '2026-12-17T09:00:00.000Z', timezone: 'Asia/Manila', quote: 'Thursday 5pm works', reason: 'The Brand accepted Thursday 5pm.', cached: false } },
      { status: 200, body: { status: 'agreed', start_utc: '2026-12-17T09:00:00.000Z', timezone: 'Asia/Manila', quote: 'Thursday 5pm works', reason: 'The Brand accepted Thursday 5pm.', cached: true } },
      { status: 403, body: { code: 'ERROR_CODE_ACCESS_DENIED', message: 'Conversation is not authorized for this member' } },
    ],
  });
  const result = plain(await page.run(STAGING_ORIGIN, READ_TIME_URL, READ_TIME_URL, readTimeRequests(CONVERSATION_ID, madeUp), 30000));
  assert.equal(result.ok, true);
  assert.equal(page.requests.length, 3);
  for (const [index, request] of page.requests.entries()) {
    assert.equal(request.url, READ_TIME_URL);
    assert.equal(request.init.method, 'POST');
    assert.equal(request.init.headers.Authorization, `Bearer ${BEARER}`);
    const body = JSON.parse(request.init.body);
    assert.deepEqual(Object.keys(body).sort(), ['brand_tz', 'conversation_id', 'starter_tz']);
    assert.equal(body.conversation_id, index < 2 ? CONVERSATION_ID : madeUp);
    assert.equal(body.brand_tz, READ_TIME_BRAND_TZ);
    assert.equal(body.starter_tz, Intl.DateTimeFormat().resolvedOptions().timeZone);
  }
  // No quote, reason text or bearer comes back to Node.
  const text = JSON.stringify(result);
  for (const secret of [BEARER, 'Thursday 5pm works', 'The Brand accepted', 'not authorized']) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual(result.calls[0], { status: 200, answer: { status: 'agreed', hasStartUtc: true, startUtcValid: true, startUtc: '2026-12-17T09:00:00.000Z', hasTimezone: true, cached: false, reasonCode: '' } });
  assert.equal(result.starterTz, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(result.calls[1].answer.cached, true);
  assert.equal(result.calls[2].status, 403);

  assert.equal(evaluateReadTimeShared(result.calls[0]).ok, true);
  assert.equal(evaluateReadTimeCached(result.calls[0], result.calls[1]).ok, true);
  assert.equal(evaluateReadTimeForeign(result.calls[2]).ok, true);
});

test('pageReadTime keeps a reason code and drops a reason sentence', async () => {
  const page = readTimePage({
    replies: [
      { status: 200, body: { status: 'none', start_utc: null, timezone: '', quote: '', reason: 'ai_unavailable', cached: false } },
      { status: 200, body: { status: 'none', start_utc: null, timezone: '', quote: '', reason: 'No clock time was agreed.', cached: true } },
      new TypeError('network down'),
    ],
  });
  const result = plain(await page.run(STAGING_ORIGIN, READ_TIME_URL, READ_TIME_URL, readTimeRequests(CONVERSATION_ID, 'x'), 30000));
  assert.equal(result.calls[0].answer.reasonCode, 'ai_unavailable');
  assert.equal(result.calls[0].answer.hasStartUtc, false);
  assert.equal(result.calls[1].answer.reasonCode, '');
  assert.deepEqual(result.calls[2], { status: 0, answer: null });
  assert.equal(evaluateReadTimeForeign(result.calls[2]).reason, 'the request failed');
});

test('pageReadTime refuses off staging, in a frame, another URL, and without a bearer, and calls nothing', async () => {
  const cases = [
    [{ origin: 'https://www.thestarters.com' }, READ_TIME_URL, 'off_staging'],
    [{ inFrame: true }, READ_TIME_URL, 'off_staging'],
    [{}, 'https://evil.example/read-time', 'wrong_endpoint'],
    [{ bridge: false }, READ_TIME_URL, 'no_xano_bridge'],
    [{ bearer: '' }, READ_TIME_URL, 'no_xano_bearer'],
    [{ bearer: new Error('signed out') }, READ_TIME_URL, 'no_xano_bearer'],
  ];
  for (const [options, endpoint, reason] of cases) {
    const page = readTimePage({ ...options, replies: [{ status: 200, body: {} }] });
    const result = plain(await page.run(STAGING_ORIGIN, endpoint, READ_TIME_URL, readTimeRequests(CONVERSATION_ID, 'x'), 30000));
    assert.deepEqual(result, { ok: false, reason }, reason);
    assert.equal(page.requests.length, 0, reason);
  }
  // The page's cached bearer is used; the script never forces a refresh.
  const page = readTimePage({ replies: [{ status: 200, body: {} }] });
  await page.run(STAGING_ORIGIN, READ_TIME_URL, READ_TIME_URL, readTimeRequests(CONVERSATION_ID, 'x'), 30000);
  assert.deepEqual(plain(page.bearerCalls), [{ forceRefresh: false }]);
});

test('main --read-time stops at setup without sessions and makes no session folder', async (t) => {
  const sessionDir = await tempDir(t);
  const { code, lines } = await runMain(['--read-time'], { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    'PASS setup: session folder',
    'FAIL setup: starter session: not signed in yet (run --sign-in starter)',
    'FAIL setup: brand session: not signed in yet (run --sign-in brand)',
    'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
    'SUMMARY 1 passed, 3 failed',
  ]);
  assert.deepEqual(await readdir(sessionDir), []);
});

test('pageReadTime sends the page timezone as brand_tz only when asked', async () => {
  const page = readTimePage({ replies: [{ status: 200, body: { status: 'none', start_utc: null, timezone: '', quote: '', reason: 'ai_unavailable', cached: false } }] });
  const pageTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  await page.run(STAGING_ORIGIN, READ_TIME_URL, READ_TIME_URL, [
    { conversationId: CONVERSATION_ID, brandTz: READ_TIME_BRAND_TZ, brandTzFromPage: true },
    { conversationId: CONVERSATION_ID, brandTz: READ_TIME_BRAND_TZ },
  ], 30000);
  assert.equal(JSON.parse(page.requests[0].init.body).brand_tz, pageTz);
  assert.equal(JSON.parse(page.requests[1].init.body).brand_tz, READ_TIME_BRAND_TZ);
});

test('read-time cache: the cached answer must carry the first answer\'s start time', () => {
  const first = { status: 200, answer: agreed({ startUtc: '2026-12-17T13:00:00.000Z' }) };
  assert.equal(evaluateReadTimeCached(first, { status: 200, answer: agreed({ cached: true, startUtc: '2026-12-17T13:00:00.000Z' }) }).ok, true);
  assert.equal(
    evaluateReadTimeCached(first, { status: 200, answer: agreed({ cached: true, startUtc: '2026-12-24T13:00:00.000Z' }) }).reason,
    'the cached start time differs from the first answer',
  );
});

// --- Thursday 5pm (--seed-thursday-5pm, --read-time --expect-thursday-5pm) --
// None of these sends anything: the pages are vm sandboxes with a stand-in
// TalkJS session, and main() stops at setup before any browser starts.

test('parseArgs: --seed-thursday-5pm is its own mode, by its exact flag only', () => {
  assert.deepEqual(parseArgs(['--seed-thursday-5pm']), { mode: 'seed-thursday-5pm' });
  assert.deepEqual(parseArgs([]), { mode: 'full' });
  for (const other of ['--read-time', '--send-test-card', '--canary-only', '--smoke', '--sign-in']) {
    assert.throws(() => parseArgs(['--seed-thursday-5pm', other]), /only one/, other);
  }
  assert.throws(() => parseArgs(['--seed-thursday-5pm=yes']), (error) => error.message === 'unknown argument');
  assert.throws(() => parseArgs(['--seed-thursday-5pms']), (error) => error.message === 'unknown argument');
  assert.throws(() => parseArgs(['--seed-thursday']), /unknown argument --seed-thursday/);
  assert.throws(() => parseArgs(['--seed-thursday-5pm', 'starter']), (error) => error.message === 'unknown argument');
  assert.equal(runTimeoutMs({ mode: 'seed-thursday-5pm' }), 9 * 60 * 1000);
});

test('parseArgs: --reseed goes only with --seed-thursday-5pm, by its exact flag, once', () => {
  assert.deepEqual(parseArgs(['--seed-thursday-5pm', '--reseed']), { mode: 'seed-thursday-5pm', reseed: true });
  assert.deepEqual(parseArgs(['--reseed', '--seed-thursday-5pm']), { mode: 'seed-thursday-5pm', reseed: true });
  // Without it the seed is unchanged.
  assert.equal('reseed' in parseArgs(['--seed-thursday-5pm']), false);
  for (const argv of [['--reseed'], ['--read-time', '--reseed'], ['--send-test-card', '--reseed'], ['--local-code', '--send-suggested-request', '--reseed'], ['--call-request-row', '--reseed']]) {
    assert.throws(() => parseArgs(argv), /--reseed only with --seed-thursday-5pm/, argv.join(' '));
  }
  assert.throws(() => parseArgs(['--seed-thursday-5pm', '--reseed', '--reseed']), /use --reseed once/);
  for (const arg of ['--reseed=yes', '--re-seed', '--reseeds']) {
    assert.throws(() => parseArgs(['--seed-thursday-5pm', arg]), /unknown argument/, arg);
  }
  assert.equal(runTimeoutMs(parseArgs(['--seed-thursday-5pm', '--reseed'])), 9 * 60 * 1000);
});

test('parseArgs: --expect-thursday-5pm only goes with --read-time', () => {
  assert.deepEqual(parseArgs(['--read-time', '--expect-thursday-5pm']), { mode: 'read-time', expect: 'thursday-5pm' });
  assert.deepEqual(parseArgs(['--expect-thursday-5pm', '--read-time']), { mode: 'read-time', expect: 'thursday-5pm' });
  // Without the expectation, --read-time is unchanged.
  assert.deepEqual(parseArgs(['--read-time']), { mode: 'read-time' });
  for (const argv of [['--expect-thursday-5pm'], ['--seed-thursday-5pm', '--expect-thursday-5pm'], ['--send-test-card', '--expect-thursday-5pm']]) {
    assert.throws(() => parseArgs(argv), /only with --read-time/, argv.join(' '));
  }
  assert.throws(() => parseArgs(['--read-time', '--expect-thursday-5pm', '--expect-thursday-5pm']), /once/);
  assert.throws(() => parseArgs(['--read-time', '--expect-thursday-5pm=yes']), (error) => error.message === 'unknown argument');
  assert.equal(runTimeoutMs({ mode: 'read-time', expect: 'thursday-5pm' }), 9 * 60 * 1000);
  assert.equal(runTimeoutMs({ mode: 'read-time' }), 8 * 60 * 1000);
});

test('zonedParts reads the wall clock and weekday in a timezone', () => {
  assert.deepEqual(zonedParts(Date.parse('2026-12-15T18:00:00.000Z'), 'Asia/Dubai'),
    { year: 2026, month: 12, day: 15, hour: 22, minute: 0, second: 0, weekday: 2 });
  // Midnight is hour 0 of the next day, never hour 24.
  assert.deepEqual(zonedParts(Date.parse('2026-12-15T20:00:00.000Z'), 'Asia/Dubai'),
    { year: 2026, month: 12, day: 16, hour: 0, minute: 0, second: 0, weekday: 3 });
  assert.throws(() => zonedParts(0, 'Mars/Olympus'), RangeError);
});

test('zonedWallToUtcMs turns a wall clock in a timezone into UTC, across DST', () => {
  assert.equal(zonedWallToUtcMs({ year: 2026, month: 12, day: 17, hour: 17, minute: 0 }, 'Asia/Manila'), Date.parse('2026-12-17T09:00:00.000Z'));
  assert.equal(zonedWallToUtcMs({ year: 2027, month: 3, day: 11, hour: 17, minute: 0 }, 'America/New_York'), Date.parse('2027-03-11T22:00:00.000Z'));
  assert.equal(zonedWallToUtcMs({ year: 2027, month: 3, day: 18, hour: 17, minute: 0 }, 'America/New_York'), Date.parse('2027-03-18T21:00:00.000Z'));
  assert.equal(zonedWallToUtcMs({ year: 2027, month: 4, day: 8, hour: 17, minute: 0 }, 'Australia/Sydney'), Date.parse('2027-04-08T07:00:00.000Z'));
  assert.equal(zonedWallToUtcMs({ year: 2027, month: 1, day: 7, hour: 17, minute: 0 }, 'UTC'), Date.parse('2027-01-07T17:00:00.000Z'));
});

test('the coming Thursday 5pm: from the send time, in the Starter\'s timezone', () => {
  const at = (iso) => Date.parse(iso);
  const cases = [
    // Tuesday 22:00 in Dubai: that week's Thursday.
    [at('2026-12-15T18:00:00.000Z'), 'Asia/Dubai', '2026-12-17T13:00:00.000Z'],
    // Thursday before 17:00: that same day.
    [at('2026-12-17T08:59:00.000Z'), 'Asia/Manila', '2026-12-17T09:00:00.000Z'],
    // Thursday at 17:00 or later: a week later.
    [at('2026-12-17T09:00:00.000Z'), 'Asia/Manila', '2026-12-24T09:00:00.000Z'],
    [at('2026-12-17T15:00:00.000Z'), 'Asia/Manila', '2026-12-24T09:00:00.000Z'],
    // Friday: the next week's Thursday.
    [at('2026-12-18T15:00:00.000Z'), 'America/New_York', '2026-12-24T22:00:00.000Z'],
    // Sunday.
    [at('2026-12-20T12:00:00.000Z'), 'UTC', '2026-12-24T17:00:00.000Z'],
    // One instant, two answers: Thursday 18:00 in Manila but Thursday 05:00 in New York.
    [at('2026-12-17T10:00:00.000Z'), 'Asia/Manila', '2026-12-24T09:00:00.000Z'],
    [at('2026-12-17T10:00:00.000Z'), 'America/New_York', '2026-12-17T22:00:00.000Z'],
    // New year: Friday in Tokyo is still Thursday in UTC.
    [at('2026-12-31T15:30:00.000Z'), 'Asia/Tokyo', '2027-01-07T08:00:00.000Z'],
    [at('2026-12-31T15:30:00.000Z'), 'UTC', '2026-12-31T17:00:00.000Z'],
    [at('2026-12-31T18:00:00.000Z'), 'UTC', '2027-01-07T17:00:00.000Z'],
    // DST starts in New York (Sunday 2027-03-14) between the send and the Thursday.
    [at('2027-03-09T17:00:00.000Z'), 'America/New_York', '2027-03-11T22:00:00.000Z'],
    [at('2027-03-12T17:00:00.000Z'), 'America/New_York', '2027-03-18T21:00:00.000Z'],
    // DST ends in Sydney (Sunday 2027-04-04) between the send and the Thursday.
    [at('2027-04-01T23:00:00.000Z'), 'Australia/Sydney', '2027-04-08T07:00:00.000Z'],
  ];
  for (const [sentAt, timeZone, expected] of cases) {
    assert.equal(comingThursday5pmUtc(sentAt, timeZone), expected, `${new Date(sentAt).toISOString()} ${timeZone}`);
    const local = zonedParts(Date.parse(expected), timeZone);
    assert.deepEqual([local.weekday, local.hour, local.minute], [4, 17, 0], expected);
  }
  assert.throws(() => comingThursday5pmUtc(at('2026-12-15T18:00:00.000Z'), 'Mars/Olympus'), RangeError);
});

test('the seed send check: fixed reasons, and a second seed is refused by name', () => {
  assert.deepEqual(evaluateSeedSent('starter', { ok: true, messageId: 'msg_fixture' }), pass(CHECKS.seedSent('starter')));
  assert.equal(CHECKS.seedSent('brand'), 'brand: Thursday seed message sent');
  const cases = [
    [null, 'the page returned nothing'],
    [{ ok: false, reason: 'already_seeded' }, 'not sent: the conversation already has this seed message, and the owner approved one seed'],
    [{ ok: false, reason: 'no_session' }, 'the page answered no_session'],
    [{ ok: false, reason: 'already_sent' }, 'the page answered already_sent'],
    [{ ok: false, reason: `${STARTER_ID} said no` }, 'the page answered an unknown reason'],
  ];
  for (const [value, reason] of cases) {
    assert.deepEqual(evaluateSeedSent('brand', value), fail(CHECKS.seedSent('brand'), reason), JSON.stringify(value));
  }
});

const seedFound = (starter = {}, brand = {}) => ({
  ok: true,
  found: [
    { count: 1, fromMe: true, createdAt: 1000, idSeen: true, ...starter },
    { count: 1, fromMe: false, createdAt: 2000, idSeen: false, ...brand },
  ],
});

test('a seed message check wants it there, from the right person, the very one sent, and in order', () => {
  const name = 'check';
  assert.deepEqual(evaluateSeedMessage(name, seedFound(), 0, { fromMe: true, sentId: 'msg_1' }), pass(name));
  // No id from the send (an older SDK): the text and the sender are enough.
  assert.deepEqual(evaluateSeedMessage(name, seedFound({ idSeen: false }), 0, { fromMe: true }), pass(name));
  assert.deepEqual(evaluateSeedMessage(name, seedFound(), 1, { fromMe: false, afterIndex: 0 }), pass(name));
  const cases = [
    [null, 0, { fromMe: true }, 'the page returned nothing'],
    [{ ok: false, reason: 'not_allowed' }, 0, { fromMe: true }, 'the page answered not_allowed'],
    [seedFound({ count: 0 }), 0, { fromMe: true }, 'the message is not in the conversation'],
    [{ ok: true, found: [] }, 1, { fromMe: false }, 'the message is not in the conversation'],
    [seedFound(), 0, { fromMe: false }, 'the message shows as sent by this person'],
    [seedFound(), 1, { fromMe: true }, 'the message shows as sent by the other person'],
    [seedFound({ idSeen: false }), 0, { fromMe: true, sentId: 'msg_1' }, 'the message this run sent is not in the conversation'],
    [seedFound({}, { createdAt: 1000 }), 1, { fromMe: false, afterIndex: 0 }, 'the message is not newer than the message it answers'],
    [seedFound({ count: 0 }), 1, { fromMe: false, afterIndex: 0 }, 'the message it answers is not in the conversation'],
  ];
  for (const [read, index, options, reason] of cases) {
    assert.deepEqual(evaluateSeedMessage(name, read, index, options), fail(name, reason), reason);
  }
});

test('a seed read keeps polling until the check passes or the page gives a final answer', () => {
  const starterShows = (read) => evaluateSeedMessage('check', read, 0, { fromMe: true });
  assert.equal(seedReadSettled(seedFound(), starterShows), true);
  assert.equal(seedReadSettled(seedFound({ count: 0 }), starterShows), false);
  for (const reason of ['not_allowed', 'off_staging']) assert.equal(seedReadSettled({ ok: false, reason }, starterShows), true, reason);
  for (const reason of ['no_session', 'unavailable']) assert.equal(seedReadSettled({ ok: false, reason }, starterShows), false, reason);
  assert.equal(seedReadSettled(null, starterShows), false);
});

test('--expect-thursday-5pm finds the Starter\'s question and the Brand\'s later reply', () => {
  assert.deepEqual(evaluateThursdaySeedFound(seedFound()), pass(CHECKS.readTimeSeedFound));
  assert.equal(seedSentAt(seedFound()), 1000);
  assert.equal(seedSentAt(seedFound({ createdAt: 0 })), null);
  assert.equal(seedSentAt(null), null);
  assert.equal(evaluateThursdaySeedFound(seedFound({ fromMe: false })).reason, 'the Starter\'s message: the message shows as sent by the other person');
  assert.equal(evaluateThursdaySeedFound(seedFound({}, { count: 0 })).reason, 'the Brand\'s reply: the message is not in the conversation');
  assert.equal(evaluateThursdaySeedFound(seedFound({}, { fromMe: true })).reason, 'the Brand\'s reply: the message shows as sent by this person');
  assert.equal(evaluateThursdaySeedFound(seedFound({ createdAt: 3000 })).reason, 'the Brand\'s reply: the message is not newer than the message it answers');
  assert.equal(evaluateThursdaySeedFound({ ok: false, reason: 'no_session' }).reason, 'the Starter\'s message: the page answered no_session');
});

test('--expect-thursday-5pm: the first answer must be agreed at the coming Thursday 17:00', () => {
  const expected = '2026-12-17T13:00:00.000Z';
  const call = (overrides) => ({ status: 200, answer: agreed({ startUtc: expected, ...overrides }) });
  assert.equal(formatLine(evaluateReadTimeThursday(call(), expected)), `PASS ${CHECKS.readTimeThursday} (agreed)`);
  // Xano's .000Z and a plain Z are the same time.
  assert.equal(evaluateReadTimeThursday(call({ startUtc: '2026-12-17T13:00:00Z' }), expected).ok, true);
  const cases = [
    [call({ startUtc: '2026-12-17T14:00:00.000Z' }), expected, 'the start time is +1 h from the coming Thursday 17:00 in the Starter\'s timezone'],
    [call({ startUtc: '2026-12-17T12:30:00.000Z' }), expected, 'the start time is -0.5 h from the coming Thursday 17:00 in the Starter\'s timezone'],
    [call({ startUtc: '2026-12-24T13:00:00.000Z' }), expected, 'the start time is +168 h from the coming Thursday 17:00 in the Starter\'s timezone'],
    [call({ startUtc: undefined }), expected, 'the answer has no start time to compare'],
    [call({ status: 'proposed' }), expected, 'the endpoint answered proposed, not agreed'],
    [{ status: 200, answer: answer({ reasonCode: 'ai_unavailable' }) }, expected, 'the endpoint answered none, ai_unavailable, not agreed'],
    [{ status: 403, answer: null }, expected, 'got HTTP 403'],
    [call(), null, 'not run: no send time for the Starter\'s seed message'],
  ];
  for (const [value, want, reason] of cases) {
    assert.deepEqual(evaluateReadTimeThursday(value, want), fail(CHECKS.readTimeThursday, reason), reason);
  }
});

// A shared stand-in conversation, and a /messages page per member on it: the
// session owner, Memberstack and a TalkJS session whose subscribeMessages
// answers "loading" first, then the messages newest first.
function seedConversation() {
  const messages = [];
  let clock = Date.parse('2026-12-15T18:00:00.000Z');
  return {
    messages,
    add(conversationId, senderId, text) {
      clock += 60000;
      const message = { id: `msg_${messages.length + 1}`, type: 'UserMessage', conversationId, sender: { id: senderId }, plaintext: text, createdAt: clock, custom: {} };
      messages.unshift(message);
      return message;
    },
  };
}

function seedPage(store, memberId, { origin = STAGING_ORIGIN, inFrame = false, clientOwners = [MESSAGES_CLIENT_OWNER], allowed = true, sendFails = false, memberstack = true } = {}) {
  const opened = [];
  const sends = [];
  const session = {
    conversation(id) {
      return {
        async send(params) {
          sends.push(params);
          if (sendFails) throw new Error('refused');
          return { id: store.add(id, memberId, params.text).id };
        },
        subscribeMessages(callback) {
          setTimeout(() => callback(undefined), 0);
          setTimeout(() => callback(allowed ? store.messages.filter((message) => message.conversationId === id) : null), 1);
          return { unsubscribe() {} };
        },
      };
    },
  };
  const sandbox = {
    setTimeout,
    clearTimeout,
    location: { origin },
    Talk: {},
    StartersTalkJsSessionOwner: {
      debugSnapshot: () => ({ clientOwners }),
      openSession: async (options) => {
        opened.push({ clientOwner: options.clientOwner, me: options.me.id });
        return session;
      },
    },
  };
  if (memberstack) sandbox.$memberstackDom = { getCurrentMember: async () => ({ data: { id: memberId } }) };
  sandbox.window = sandbox;
  sandbox.top = inFrame ? {} : sandbox;
  vm.createContext(sandbox);
  const run = vm.runInContext(`(${pageThursdaySeed.toString()})`, sandbox);
  return { sandbox, opened, sends, run: async (input) => plain(await run(STAGING_ORIGIN, MESSAGES_CLIENT_OWNER, SEED_SENT_KEY, input)) };
}

const BOTH_SEED_TEXTS = [SEED_MESSAGES.starter, SEED_MESSAGES.brand];
const seedReadInput = (ids = ['', '']) => ({ action: 'read', conversationId: CONVERSATION_ID, texts: BOTH_SEED_TEXTS, ids, timeoutMs: 1000 });
const seedSendInput = (role) => ({
  action: 'send',
  conversationId: CONVERSATION_ID,
  text: SEED_MESSAGES[role],
  guardTexts: role === 'starter' ? BOTH_SEED_TEXTS : [SEED_MESSAGES.brand],
  timeoutMs: 1000,
});

test('the owner-approved seed is exactly two messages: the Starter asks, the Brand accepts', () => {
  assert.deepEqual({ ...SEED_MESSAGES }, {
    starter: 'Does Thursday at 5pm work for a call?',
    brand: 'Yes, Thursday 5pm works for me.',
  });
});

test('Thursday seed: each role sends once through its own page session and reads it back without text', async () => {
  const store = seedConversation();
  const starter = seedPage(store, STARTER_ID);
  const asked = await starter.run(seedSendInput('starter'));
  assert.deepEqual(evaluateSeedSent('starter', asked), pass(CHECKS.seedSent('starter')));
  assert.deepEqual(Object.keys(asked).sort(), ['messageId', 'ok']);
  assert.equal(store.messages.length, 1);
  assert.deepEqual(
    [store.messages[0].conversationId, store.messages[0].sender.id, store.messages[0].plaintext],
    [CONVERSATION_ID, STARTER_ID, SEED_MESSAGES.starter],
  );
  // Plain text only, through the page's own /messages session.
  assert.deepEqual(plain(starter.sends), [{ text: SEED_MESSAGES.starter }]);
  assert.deepEqual(starter.opened, [{ clientOwner: MESSAGES_CLIENT_OWNER, me: STARTER_ID }]);
  // One send per page: a second call refuses and sends nothing.
  assert.equal((await starter.run(seedSendInput('starter'))).reason, 'already_sent');
  assert.equal(store.messages.length, 1);

  const starterRead = await starter.run(seedReadInput([asked.messageId, '']));
  assert.deepEqual(evaluateSeedMessage(CHECKS.seedShows('starter'), starterRead, 0, { fromMe: true, sentId: asked.messageId }), pass(CHECKS.seedShows('starter')));
  for (const text of BOTH_SEED_TEXTS) assert.equal(JSON.stringify(starterRead).includes(text), false);

  const brand = seedPage(store, BRAND_ID);
  const seen = await brand.run(seedReadInput([asked.messageId, '']));
  assert.deepEqual(evaluateSeedMessage(CHECKS.seedStarterSeen, seen, 0, { fromMe: false, sentId: asked.messageId }), pass(CHECKS.seedStarterSeen));
  const answered = await brand.run(seedSendInput('brand'));
  assert.deepEqual(evaluateSeedSent('brand', answered), pass(CHECKS.seedSent('brand')));
  assert.equal(store.messages.length, 2);
  assert.deepEqual([store.messages[0].sender.id, store.messages[0].plaintext], [BRAND_ID, SEED_MESSAGES.brand]);
  const brandRead = await brand.run(seedReadInput([asked.messageId, answered.messageId]));
  assert.deepEqual(
    evaluateSeedMessage(CHECKS.seedShows('brand'), brandRead, 1, { fromMe: true, sentId: answered.messageId, afterIndex: 0 }),
    pass(CHECKS.seedShows('brand')),
  );

  // Later, --read-time --expect-thursday-5pm in a fresh Starter page.
  const later = await seedPage(store, STARTER_ID).run(seedReadInput());
  assert.deepEqual(evaluateThursdaySeedFound(later), pass(CHECKS.readTimeSeedFound));
  assert.equal(seedSentAt(later), store.messages[1].createdAt);
  // Sent Tuesday 22:01 in Dubai: Thursday 17:00 in Dubai.
  assert.equal(comingThursday5pmUtc(seedSentAt(later), 'Asia/Dubai'), '2026-12-17T13:00:00.000Z');
});

test('Thursday seed: a conversation that already has a seed message refuses another, before any send', async () => {
  const store = seedConversation();
  store.add(CONVERSATION_ID, STARTER_ID, SEED_MESSAGES.starter);
  const starter = seedPage(store, STARTER_ID);
  assert.deepEqual(await starter.run(seedSendInput('starter')), { ok: false, reason: 'already_seeded' });
  assert.equal(Object.prototype.hasOwnProperty.call(starter.sandbox, SEED_SENT_KEY), false);
  assert.deepEqual(starter.sends, []);

  // The Starter's guard covers the Brand's reply too.
  const replied = seedConversation();
  replied.add(CONVERSATION_ID, BRAND_ID, `  ${SEED_MESSAGES.brand}  `);
  assert.equal((await seedPage(replied, STARTER_ID).run(seedSendInput('starter'))).reason, 'already_seeded');

  // A snapshot with only content blocks (no plaintext) is still recognised.
  const blocks = seedConversation();
  const message = blocks.add(CONVERSATION_ID, STARTER_ID, SEED_MESSAGES.starter);
  delete message.plaintext;
  message.content = [{ type: 'text', children: ['Does Thursday ', { type: 'bold', children: ['at 5pm'] }, ' work for a call?'] }];
  const blocksPage = seedPage(blocks, STARTER_ID);
  assert.equal((await blocksPage.run(seedSendInput('starter'))).reason, 'already_seeded');
  assert.deepEqual(blocksPage.sends, []);
  assert.equal((await blocksPage.run(seedReadInput())).found[0].count, 1);

  // The Brand answers once: its guard is its own reply.
  store.add(CONVERSATION_ID, BRAND_ID, SEED_MESSAGES.brand);
  const brand = seedPage(store, BRAND_ID);
  assert.equal((await brand.run(seedSendInput('brand'))).reason, 'already_seeded');
  assert.deepEqual(brand.sends, []);
  assert.equal(store.messages.length, 2);
});

test('Thursday seed: nothing is read or sent off staging, in a frame, without the page session, or when TalkJS refuses', async () => {
  const cases = [
    [{ origin: 'https://www.thestarters.com' }, 'off_staging'],
    [{ inFrame: true }, 'off_staging'],
    [{ clientOwners: [] }, 'no_session'],
    [{ memberstack: false }, 'no_session'],
    [{ allowed: false }, 'not_allowed'],
  ];
  for (const [options, reason] of cases) {
    const store = seedConversation();
    const page = seedPage(store, STARTER_ID, options);
    assert.deepEqual(await page.run(seedSendInput('starter')), { ok: false, reason }, reason);
    assert.deepEqual(await page.run(seedReadInput()), { ok: false, reason }, reason);
    assert.deepEqual(page.sends, [], reason);
    assert.equal(Object.prototype.hasOwnProperty.call(page.sandbox, SEED_SENT_KEY), false, reason);
    if (reason !== 'no_session' && reason !== 'off_staging') assert.equal(page.opened.length, 2, reason);
    else assert.equal(page.opened.length, 0, reason);
  }
  // A send TalkJS rejects still uses up the page's one send.
  const page = seedPage(seedConversation(), STARTER_ID, { sendFails: true });
  assert.deepEqual(await page.run(seedSendInput('starter')), { ok: false, reason: 'send_failed' });
  assert.equal((await page.run(seedSendInput('starter'))).reason, 'already_sent');
  assert.equal(page.sends.length, 1);
});

test('Thursday seed read gives the page\'s timezone, never text or ids', async () => {
  const store = seedConversation();
  store.add(CONVERSATION_ID, STARTER_ID, SEED_MESSAGES.starter);
  const read = await seedPage(store, STARTER_ID).run(seedReadInput());
  assert.equal(read.ok, true);
  assert.deepEqual(Object.keys(read).sort(), ['found', 'ok', 'timeZone']);
  assert.equal(read.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  for (const secret of [...BOTH_SEED_TEXTS, STARTER_ID, CONVERSATION_ID, 'msg_']) assert.equal(JSON.stringify(read).includes(secret), false, secret);
});

test('--reseed in the page: the earlier pair passes the guard up to guardAfter, a newer seed still refuses, one send per page', async () => {
  const store = seedConversation();
  const oldAsk = store.add(CONVERSATION_ID, STARTER_ID, SEED_MESSAGES.starter);
  const oldReply = store.add(CONVERSATION_ID, BRAND_ID, SEED_MESSAGES.brand);
  const reseedInput = (role, guardAfter) => ({ ...seedSendInput(role), guardAfter });

  // Without guardAfter the seed refuses as before.
  const plainPage = seedPage(store, STARTER_ID);
  assert.deepEqual(await plainPage.run(seedSendInput('starter')), { ok: false, reason: 'already_seeded' });
  assert.deepEqual(plainPage.sends, []);
  // A guardAfter that does not cover the whole earlier pair, or is not a
  // usable time, refuses too.
  for (const guardAfter of [oldAsk.createdAt, 0, -1, NaN, Infinity, String(oldReply.createdAt), null]) {
    const page = seedPage(store, STARTER_ID);
    assert.deepEqual(await page.run(reseedInput('starter', guardAfter)), { ok: false, reason: 'already_seeded' }, String(guardAfter));
    assert.deepEqual(page.sends, [], String(guardAfter));
    assert.equal(Object.prototype.hasOwnProperty.call(page.sandbox, SEED_SENT_KEY), false, String(guardAfter));
  }
  assert.equal(store.messages.length, 2);

  // Up to the newest earlier seed message: the Starter asks again, once.
  const starter = seedPage(store, STARTER_ID);
  const asked = await starter.run(reseedInput('starter', oldReply.createdAt));
  assert.deepEqual(evaluateSeedSent('starter', asked), pass(CHECKS.seedSent('starter')));
  assert.deepEqual(plain(starter.sends), [{ text: SEED_MESSAGES.starter }]);
  assert.equal((await starter.run(reseedInput('starter', oldReply.createdAt))).reason, 'already_sent');
  assert.equal(store.messages.length, 3);

  // The Brand answers the new question once.
  const brand = seedPage(store, BRAND_ID);
  const answered = await brand.run(reseedInput('brand', oldReply.createdAt));
  assert.deepEqual(evaluateSeedSent('brand', answered), pass(CHECKS.seedSent('brand')));
  assert.equal((await brand.run(reseedInput('brand', oldReply.createdAt))).reason, 'already_sent');
  assert.equal(store.messages.length, 4);

  // A second re-seed with the same cutoff finds the new pair and sends nothing.
  for (const [memberId, role] of [[STARTER_ID, 'starter'], [BRAND_ID, 'brand']]) {
    const again = seedPage(store, memberId);
    assert.deepEqual(await again.run(reseedInput(role, oldReply.createdAt)), { ok: false, reason: 'already_seeded' }, role);
    assert.deepEqual(again.sends, [], role);
  }
  assert.equal(store.messages.length, 4);

  // The read sees the newest pair: the new question from the Starter, the
  // new reply after it.
  const read = await seedPage(store, STARTER_ID).run(seedReadInput([asked.messageId, answered.messageId]));
  assert.deepEqual(evaluateThursdaySeedFound(read), pass(CHECKS.readTimeSeedFound));
  assert.deepEqual(read.found.map((entry) => entry.count), [2, 2]);
  assert.equal(seedSentAt(read), store.messages[1].createdAt);
  assert.ok(seedSentAt(read) > oldReply.createdAt);

  // A seed message with no time is never taken for the earlier pair.
  const untimed = seedConversation();
  untimed.add(CONVERSATION_ID, STARTER_ID, SEED_MESSAGES.starter);
  const reply = untimed.add(CONVERSATION_ID, BRAND_ID, SEED_MESSAGES.brand);
  delete reply.createdAt;
  const untimedPage = seedPage(untimed, STARTER_ID);
  assert.deepEqual(await untimedPage.run(reseedInput('starter', Date.parse('2027-01-01T00:00:00.000Z'))), { ok: false, reason: 'already_seeded' });
  assert.deepEqual(untimedPage.sends, []);
});

test('main --seed-thursday-5pm and --read-time --expect-thursday-5pm stop at setup without sessions', async (t) => {
  for (const argv of [['--seed-thursday-5pm'], ['--seed-thursday-5pm', '--reseed'], ['--read-time', '--expect-thursday-5pm']]) {
    const sessionDir = await tempDir(t);
    const { code, lines } = await runMain(argv, { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
    assert.equal(code, EXIT_CODES.setup, argv.join(' '));
    assert.deepEqual(lines, [
      'PASS setup: session folder',
      'FAIL setup: starter session: not signed in yet (run --sign-in starter)',
      'FAIL setup: brand session: not signed in yet (run --sign-in brand)',
      'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
      'SUMMARY 1 passed, 3 failed',
    ], argv.join(' '));
    assert.deepEqual(await readdir(sessionDir), []);

    for (const role of ROLES) await fakeSavedSession(sessionDir, role);
    const withSessions = await runMain(argv, { [SESSION_DIR_ENV]: sessionDir, [CONVERSATION_ENV]: CONVERSATION_ID, CHROME_PATH: NO_CHROME });
    assert.equal(withSessions.code, EXIT_CODES.setup, argv.join(' '));
    const printed = withSessions.lines.join('\n');
    for (const value of [CONVERSATION_ID, ...BOTH_SEED_TEXTS]) assert.equal(printed.includes(value), false, value);
  }
});

// --- Call request row (--local-code, --call-request-row, --send-suggested-request)

const rowModule = createRequire(import.meta.url)('../v3/messages-call-request.js');

test('parseArgs: --call-request-row and --send-suggested-request are their own modes, by exact flag only', () => {
  assert.deepEqual(parseArgs(['--call-request-row']), { mode: 'call-request-row' });
  assert.deepEqual(parseArgs(['--send-suggested-request']), { mode: 'send-suggested-request' });
  assert.throws(() => parseArgs(['--call-request-row', '--send-suggested-request']), /only one/);
  assert.throws(() => parseArgs(['--send-suggested-request', '--read-time']), /only one/);
  assert.throws(() => parseArgs(['--send-suggested-request=yes']), (error) => error.message === 'unknown argument');
  assert.throws(() => parseArgs(['--send-suggested-requests']), /unknown argument --send-suggested-requests/);
  // The plain run and the row check never select the send.
  assert.notEqual(parseArgs([]).mode, 'send-suggested-request');
  assert.notEqual(parseArgs(['--local-code', '--call-request-row']).mode, 'send-suggested-request');
});

test('parseArgs: --local-code goes with the full check and the two row modes only, once', () => {
  assert.deepEqual(parseArgs(['--local-code']), { mode: 'full', localCode: true });
  assert.deepEqual(parseArgs(['--local-code', '--call-request-row']), { mode: 'call-request-row', localCode: true });
  assert.deepEqual(parseArgs(['--call-request-row', '--local-code']), { mode: 'call-request-row', localCode: true });
  assert.deepEqual(parseArgs(['--local-code', '--send-suggested-request']), { mode: 'send-suggested-request', localCode: true });
  for (const other of ['--canary-only', '--smoke', '--sign-in', '--forget-sessions', '--send-test-card', '--read-time', '--seed-thursday-5pm']) {
    assert.throws(() => parseArgs(['--local-code', other]), /use --local-code only with/, other);
  }
  assert.throws(() => parseArgs(['--local-code', '--local-code']), /use --local-code once/);
  assert.throws(() => parseArgs(['--local-code=yes']), (error) => error.message === 'unknown argument');
});

test('the watchdog gives the row check and the suggested send their extra time', () => {
  assert.equal(runTimeoutMs({ mode: 'call-request-row' }), 8 * 60 * 1000);
  assert.equal(runTimeoutMs({ mode: 'send-suggested-request' }), 11 * 60 * 1000);
  assert.equal(runTimeoutMs({ mode: 'full', localCode: true }), 6 * 60 * 1000);
});

test('--local-code serves exactly the five Messages files at the jsDelivr @main folder, query or not', () => {
  assert.equal(LOCAL_CODE_BASE, 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/');
  assert.deepEqual([...LOCAL_CODE_FILES], ['messages.js', 'messages-calls.js', 'messages-call-request.js', 'call-request-adapter.js', 'call-request-card-actions.js']);
  assert.equal(localCodeFileFor(`${LOCAL_CODE_BASE}messages.js?v=1.59.732`), 'messages.js');
  assert.equal(localCodeFileFor(`${LOCAL_CODE_BASE}messages-calls.js`), 'messages-calls.js');
  assert.equal(localCodeFileFor(`${LOCAL_CODE_BASE}messages-call-request.js`), 'messages-call-request.js');
  assert.equal(localCodeFileFor(`${LOCAL_CODE_BASE}call-request-adapter.js`), 'call-request-adapter.js');
  assert.equal(localCodeFileFor(`${LOCAL_CODE_BASE}call-request-card-actions.js?v=1`), 'call-request-card-actions.js');
  for (const url of [
    `${LOCAL_CODE_BASE}talkjs-auth-session.js`,
    `${LOCAL_CODE_BASE}messages.jsx`,
    `${LOCAL_CODE_BASE}messages.js.map`,
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/messages.js',
    'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v2/messages.js',
    'https://evil.example/gh/the-starters/starters-webflow@main/v3/messages.js',
    'https://user:pw@cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/messages.js',
    'http://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/messages.js',
    'not a url',
  ]) assert.equal(localCodeFileFor(url), null, url);
  assert.deepEqual(localCodePatterns(), LOCAL_CODE_FILES.map((file) => ({ urlPattern: `${LOCAL_CODE_BASE}${file}*`, requestStage: 'Request' })));
});

test('the local code check reads this checkout\'s four files and refuses anything else', async () => {
  const sources = {};
  for (const file of LOCAL_CODE_FILES) sources[file] = readFileSync(join(LOCAL_CODE_DIR, file), 'utf8');
  assert.deepEqual(evaluateLocalCodeSources(sources), pass(CHECKS.localCodeSource));
  const missing = evaluateLocalCodeSources({ ...sources, 'messages-call-request.js': null });
  assert.equal(missing.ok, false);
  assert.equal(missing.setup, true);
  assert.equal(missing.reason, 'could not read v3/messages-call-request.js');
  assert.equal(evaluateLocalCodeSources({ ...sources, 'messages.js': 'console.log(1)' }).reason, 'v3/messages.js does not look like that file');
});

test('the served check: the Starter gets all five local files, the Brand the Messages files, the adapter and the card buttons, never the row', () => {
  const all = Object.fromEntries(LOCAL_CODE_FILES.map((file) => [file, 1]));
  const starter = evaluateLocalCodeServed('starter', all);
  assert.equal(starter.ok, true);
  assert.equal(starter.detail, LOCAL_CODE_FILES.join(', '));
  assert.equal(evaluateLocalCodeServed('starter', { 'messages.js': 1 }).reason, 'the page did not load messages-calls.js, messages-call-request.js, call-request-adapter.js, call-request-card-actions.js from this checkout');
  const brandFiles = { 'messages.js': 1, 'messages-calls.js': 1, 'call-request-adapter.js': 1, 'call-request-card-actions.js': 1 };
  assert.deepEqual(evaluateLocalCodeServed('brand', brandFiles), { ...pass(CHECKS.localCodeServed('brand')), detail: BRAND_LOCAL_FILES.join(', ') });
  assert.equal(evaluateLocalCodeServed('brand', { 'messages.js': 1, 'messages-calls.js': 1 }).reason, 'the page did not load call-request-adapter.js, call-request-card-actions.js from this checkout');
  assert.equal(evaluateLocalCodeServed('brand', all).reason, 'the Brand\'s page loaded messages-call-request.js');
  assert.equal(evaluateLocalCodeServed('brand', {}).ok, false);
  assert.deepEqual([...STARTER_ONLY_FILES], ['messages-call-request.js']);
});

test('network records: the read-time conversation and the call request files', () => {
  assert.equal(readTimeConversationOf(JSON.stringify({ conversation_id: CONVERSATION_ID, starter_tz: 'UTC', brand_tz: 'UTC' })), CONVERSATION_ID);
  assert.equal(readTimeConversationOf('not json'), '');
  assert.equal(readTimeConversationOf(undefined), '');
  assert.equal(callRequestFileOf(`${LOCAL_CODE_BASE}messages-call-request.js`), 'messages-call-request.js');
  assert.equal(callRequestFileOf('http://localhost:8080/v3/call-request-adapter.js'), 'call-request-adapter.js');
  assert.equal(callRequestFileOf(`${LOCAL_CODE_BASE}messages.js`), null);
  assert.deepEqual([...CALL_REQUEST_FILES], ['messages-call-request.js', 'call-request-adapter.js']);
});

test('the expected row label and picker values agree with the row\'s own, worked out independently', () => {
  for (const [iso, tz] of [
    ['2026-12-17T16:00:00.000Z', 'Europe/Berlin'],
    ['2026-12-17T09:00:00.000Z', 'Asia/Manila'],
    ['2027-03-28T08:00:00.000Z', 'Europe/London'],
    ['2026-12-31T23:45:00.000Z', 'America/New_York'],
    ['2026-12-18T00:05:00.000Z', 'UTC'],
  ]) {
    assert.equal(rowLabel(iso, tz), rowModule.format(new Date(iso), tz), `${iso} ${tz}`);
    assert.deepEqual(pickerValues(iso, tz), rowModule.inputValues(new Date(iso), tz), `${iso} ${tz}`);
  }
  assert.equal(rowLabel('2026-12-17T16:00:00.000Z', 'Europe/Berlin'), 'Thu, 17 Dec · 5:00 PM');
});

test('the panel frame is the row\'s own data: page only', () => {
  assert.equal(PANEL_MARKER, rowModule.PANEL_MARKER);
  assert.equal(isPanelFrameUrl(rowModule.panelUrl('nonce')), true);
  assert.equal(isPanelFrameUrl('data:text/html;charset=utf-8,%3Cp%3Ehi%3C%2Fp%3E'), false);
  assert.equal(isPanelFrameUrl(`https://example.test/?${PANEL_MARKER}`), false);
  assert.equal(isPanelFrameUrl(undefined), false);
});

// The row's snapshot as pageCallRequestRow hands it to Node.
function rowValue(row = {}, extra = {}) {
  return {
    onStaging: true,
    apiPresent: true,
    mountedAt: 1000,
    overlay: null,
    row: {
      installed: true,
      surface: 'panel',
      panelReadies: 1,
      conversationSelected: true,
      view: { mode: 'suggest', label: 'Thu, 17 Dec · 5:00 PM', proposed: false },
      shown: { mode: 'suggest', text: 'Thu, 17 Dec · 5:00 PMSend call request×', at: 3000 },
      firstShownAt: { default: 1500, suggest: 3000, sent: 0 },
      tip: false,
      dialog: '',
      picker: null,
      callTypes: null,
      callTypesReason: '',
      readTime: { readTimeCalls: 1, readTimeFailures: 0, lastOutcome: 'agreed' },
      starterTz: 'Europe/Berlin',
      ...row,
    },
    ...extra,
  };
}

test('the row shows once it is installed on a selected conversation, as a panel or the overlay', () => {
  assert.equal(rowSettled(rowValue()), true);
  assert.equal(rowSettled(rowValue({ surface: 'pending' })), false);
  assert.equal(rowSettled(rowValue({ conversationSelected: false })), false);
  assert.deepEqual(evaluateRowShows(rowValue()), { ...pass(CHECKS.rowShows), detail: 'TalkJS panel' });
  assert.equal(evaluateRowShows(rowValue({ surface: 'overlay' })).detail, 'overlay');
  assert.equal(evaluateRowShows({ onStaging: true, apiPresent: false, row: null }).reason, 'the page has no call request row (messages-call-request.js did not load)');
  assert.equal(evaluateRowShows(rowValue({ installed: false })).reason, 'the row did not install');
  assert.equal(evaluateRowShows(rowValue({ surface: 'pending' })).reason, 'the row is still waiting for the TalkJS panel');
  assert.equal(evaluateRowShows(rowValue({ conversationSelected: false })).reason, 'the row has no two-person conversation selected');
  assert.equal(evaluateRowShows({ onStaging: false }).reason, 'the page left the staging site');
});

test('the suggestion check reads what the row shows, and never prints it', () => {
  const label = 'Thu, 17 Dec · 5:00 PM';
  assert.equal(rowShowsSuggestion({ mode: 'suggest', text: `${label}Send call request×` }, label), true);
  assert.deepEqual(evaluateRowSuggests({ mode: 'suggest', text: `${label}Send call request` }, label), pass(CHECKS.rowSuggests));
  assert.equal(evaluateRowSuggests({ mode: 'suggest', text: 'Fri, 18 Dec · 10:00 AM' }, label).reason, 'the row suggests another time');
  assert.equal(evaluateRowSuggests({ mode: 'sent', text: `Request sent for ${label}` }, label).reason, 'the row shows Request sent for, not the suggestion');
  assert.equal(evaluateRowSuggests({ mode: 'default', text: 'Send call request' }, label).reason, 'the row shows no suggestion');
  assert.equal(evaluateRowSuggests(null, label).reason, 'the row could not be read');
  assert.equal(evaluateRowSuggests({ mode: 'suggest', text: label }, '').reason, 'not run: no send time for the Starter\'s seed message');
  assert.equal(rowStateNote(rowValue()), 'row state suggest, panel shows suggest, panel loads 1, read-time agreed');
  assert.equal(rowStateNote(rowValue({ readTime: { lastOutcome: 'Thursday 5pm works for me' } })).endsWith('read-time no answer'), true);
  assert.equal(rowStateNote(null), '');
});

test('the suggestion must show within 5 s of the inbox mount', () => {
  assert.equal(ROW_SUGGEST_LIMIT_MS, 5000);
  assert.deepEqual(evaluateRowInTime(rowValue()), { ...pass(CHECKS.rowInTime), detail: '2.0 s' });
  assert.equal(evaluateRowInTime(rowValue({ firstShownAt: { suggest: 6200 } })).reason, 'it took 5.2 s');
  assert.equal(evaluateRowInTime(rowValue({ firstShownAt: { suggest: 0 } })).reason, 'the suggestion never showed');
  assert.equal(evaluateRowInTime(rowValue({}, { mountedAt: 0 })).reason, 'the inbox mount time was not recorded');
  assert.equal(evaluateRowInTime(null).ok, false);
});

test('read-time: one call for the shared conversation on open, none in the quiet window after', () => {
  assert.ok(ROW_QUIET_MS >= 5000);
  assert.deepEqual(evaluateRowReadTime({ shared: 1, total: 1, quiet: 0 }), { ...pass(CHECKS.rowReadTime), detail: '1 on open, 0 after' });
  assert.equal(evaluateRowReadTime({ shared: 1, total: 2, quiet: 0 }).detail, '2 on open, 0 after');
  assert.equal(evaluateRowReadTime({ shared: 0, total: 0, quiet: 0 }).reason, 'no read-time call for the shared conversation');
  assert.equal(evaluateRowReadTime({ shared: 2, total: 2, quiet: 0 }).reason, '2 read-time calls for the shared conversation');
  assert.equal(evaluateRowReadTime({ shared: 1, total: 2, quiet: 1 }).reason, '1 read-time call(s) with no new message');
});

test('the picker check: open, set to the suggested time, and Send on', () => {
  const picker = { date: '2026-12-17', time: '17:00', sendEnabled: true, note: '', lastResult: '' };
  const expected = { date: '2026-12-17', time: '17:00' };
  assert.equal(pickerSettled(rowValue({ picker, callTypes: ['free'] })), true);
  assert.equal(pickerSettled(rowValue({ picker, callTypes: null, callTypesReason: '' })), false);
  assert.equal(pickerSettled(rowValue({ picker, callTypes: null, callTypesReason: 'unavailable' })), true);
  assert.deepEqual(evaluatePicker(rowValue({ picker, callTypes: ['free', 'paid'] }), expected), { ...pass(CHECKS.rowPicker), detail: 'free,paid' });
  assert.equal(evaluatePicker(rowValue({ picker: null }), expected).reason, 'the picker did not open');
  assert.equal(evaluatePicker(rowValue({ picker: { ...picker, time: '18:00' }, callTypes: ['free'] }), expected).reason, 'the picker is not set to the suggested time');
  assert.equal(evaluatePicker(rowValue({ picker: { ...picker, sendEnabled: false }, callTypes: [], callTypesReason: 'no_call_types' }), expected).reason, 'Send is off (no_call_types)');
  assert.equal(evaluatePicker(rowValue({ picker: { ...picker, sendEnabled: false }, callTypes: [], callTypesReason: 'Your rate is $50' }), expected).reason, 'Send is off (an unknown reason)');
});

test('the Brand check: no row file requested, no tag, no code, no row, no read-time call', () => {
  assert.ok(BRAND_WATCH_MS > rowModule.PANEL_FALLBACK_MS);
  const clean = { onStaging: true, apiPresent: false, scripts: 0, layer: false };
  assert.deepEqual(evaluateBrandNoRow(clean, []), pass(CHECKS.brandNoRow));
  assert.equal(evaluateBrandNoRow(clean, ['messages-call-request.js']).reason, 'the Brand\'s page requested messages-call-request.js');
  assert.equal(evaluateBrandNoRow({ ...clean, scripts: 1 }, []).reason, 'the Brand\'s page has a messages-call-request.js script tag');
  assert.equal(evaluateBrandNoRow({ ...clean, apiPresent: true }, []).reason, 'the Brand\'s page has the call request row code');
  assert.equal(evaluateBrandNoRow({ ...clean, layer: true }, []).reason, 'the Brand\'s page shows a call request row');
  assert.deepEqual(evaluateBrandNoReadTime(0), pass(CHECKS.brandNoReadTime));
  assert.equal(evaluateBrandNoReadTime(2).reason, '2 read-time call(s) from the Brand\'s page');
});

test('the suggested send: the adapter answer, the row, and the card', () => {
  const label = 'Thu, 17 Dec · 5:00 PM';
  const sentRow = rowValue({ view: { mode: 'sent', label }, dialog: '', picker: null });
  assert.equal(suggestedSendSettled(sentRow), true);
  assert.equal(suggestedSendSettled(rowValue({ dialog: 'picker', picker: { lastResult: '' } })), false);
  assert.equal(suggestedSendSettled(rowValue({ dialog: 'picker', picker: { lastResult: 'too_soon' } })), true);
  assert.deepEqual(evaluateSuggestedSent({ ok: true }, sentRow, label), pass(CHECKS.suggestedSent));
  assert.equal(evaluateSuggestedSent({ ok: false, reason: 'already_sent' }, sentRow, label).reason, 'the Send button was not pressed (already_sent)');
  assert.equal(evaluateSuggestedSent({ ok: true }, rowValue({ dialog: 'picker', picker: { lastResult: 'calendar_clash' } }), label).reason, 'the adapter answered calendar_clash');
  assert.equal(evaluateSuggestedSent({ ok: true }, rowValue(), label).reason, 'the row did not switch to Request sent for');
  assert.equal(evaluateSuggestedSent({ ok: true }, rowValue({ view: { mode: 'sent', label: 'Fri' } }), label).reason, 'the row switched to another time');

  assert.deepEqual(evaluateSuggestedShows({ mode: 'sent', text: `Request sent for ${label}ChangeCancel` }, label), pass(CHECKS.suggestedShows));
  assert.equal(evaluateSuggestedShows({ mode: 'suggest', text: label }, label).reason, 'the row does not show Request sent for');
  assert.equal(evaluateSuggestedShows({ mode: 'sent', text: 'Request sent for Fri' }, label).reason, 'the row shows Request sent for another time');

  const start = '2026-12-17T16:00:00.000Z';
  assert.deepEqual(evaluateSuggestedCard({ ok: true, newest: { status: 'open', startUtc: start } }, start), pass(CHECKS.suggestedCard));
  assert.equal(evaluateSuggestedCard({ ok: true, newest: { status: 'open', startUtc: '2026-12-18T09:00:00.000Z' } }, start).reason, 'the newest card is not at the suggested time');
  assert.equal(evaluateSuggestedCard({ ok: true, newest: null }, start).reason, 'no call request card in the conversation');
  assert.equal(evaluateSuggestedCard({ ok: false, reason: 'no_session' }, start).reason, 'listCards answered no_session');
});

// A tiny page for the row's page functions.
function rowPage({ origin = STAGING_ORIGIN, inFrame = false, api = null, adapter = null, probe = { mountedAt: 1234 }, elements = {}, scripts = [] } = {}) {
  const layer = elements.layer || null;
  const sandbox = {
    JSON,
    Object,
    String,
    location: { origin },
    document: {
      querySelector: (selector) => (selector === '[data-starters-call-request-layer]' ? layer : elements[selector] || null),
      querySelectorAll: (selector) => (selector === 'script[src]' ? scripts.map((src) => ({ src })) : []),
    },
  };
  if (api) sandbox.StartersMessagesCallRequest = api;
  if (adapter) sandbox.StartersCallRequestAdapter = adapter;
  if (probe) sandbox[PROBE_KEY] = probe;
  sandbox.window = sandbox;
  sandbox.top = inFrame ? {} : sandbox;
  vm.createContext(sandbox);
  const fn = (page) => vm.runInContext(`(${page.toString()})`, sandbox);
  return { sandbox, fn };
}

test('pageCallRequestRow returns the row\'s own snapshot, the overlay as drawn and the mount time, on staging only', () => {
  const snapshot = rowValue().row;
  const button = (name) => ({ getAttribute: (attribute) => (attribute === 'data-a' ? name : null) });
  const overlay = {
    getAttribute: () => 'suggest',
    textContent: 'Thu, 17 Dec · 5:00 PMSend call request×',
    querySelectorAll: (selector) => (selector === '[data-a]' ? [button('open-picker'), button('dismiss')] : []),
  };
  const page = rowPage({ api: { snapshot: () => snapshot }, elements: { '[data-starters-call-request-row]': overlay } });
  const value = plain(page.fn(pageCallRequestRow)(STAGING_ORIGIN, PROBE_KEY));
  assert.deepEqual(value.row, plain(snapshot));
  assert.deepEqual(value.overlay, { mode: 'suggest', text: overlay.textContent, controls: ['open-picker', 'dismiss'] });
  assert.equal(value.mountedAt, 1234);
  assert.equal(value.apiPresent, true);
  const empty = plain(rowPage().fn(pageCallRequestRow)(STAGING_ORIGIN, PROBE_KEY));
  assert.deepEqual(empty, { onStaging: true, apiPresent: false, row: null, overlay: null, mountedAt: 1234 });
  assert.deepEqual(plain(rowPage({ origin: 'https://thestarters.com' }).fn(pageCallRequestRow)(STAGING_ORIGIN, PROBE_KEY)), { onStaging: false });
  assert.deepEqual(plain(rowPage({ inFrame: true }).fn(pageCallRequestRow)(STAGING_ORIGIN, PROBE_KEY)), { onStaging: false });
});

test('pageCallRequestClick presses only controls inside the row\'s layer, and the guarded Send only once', () => {
  const clicks = [];
  const button = (name, disabled = false) => ({ disabled, click: () => clicks.push(name) });
  const controls = { '[data-starters-call-request-send]': button('send'), '[data-x]': button('x') };
  const layer = { querySelector: (selector) => controls[selector] || null };
  const page = rowPage({ elements: { layer } });
  const click = page.fn(pageCallRequestClick);
  assert.deepEqual(plain(click(STAGING_ORIGIN, '[data-missing]', '')), { ok: false, reason: 'missing' });
  assert.deepEqual(plain(click(STAGING_ORIGIN, '[data-starters-call-request-send]', SUGGESTED_SENT_KEY)), { ok: true });
  assert.deepEqual(plain(click(STAGING_ORIGIN, '[data-starters-call-request-send]', SUGGESTED_SENT_KEY)), { ok: false, reason: 'already_sent' });
  assert.deepEqual(clicks, ['send']);
  const descriptor = Object.getOwnPropertyDescriptor(page.sandbox, SUGGESTED_SENT_KEY);
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, false);

  const disabled = rowPage({ elements: { layer: { querySelector: () => button('off', true) } } }).fn(pageCallRequestClick);
  assert.deepEqual(plain(disabled(STAGING_ORIGIN, '[data-starters-call-request-send]', SUGGESTED_SENT_KEY)), { ok: false, reason: 'disabled' });
  assert.deepEqual(plain(rowPage({ elements: {} }).fn(pageCallRequestClick)(STAGING_ORIGIN, '[data-x]', '')), { ok: false, reason: 'missing' });
  assert.deepEqual(plain(rowPage({ origin: 'https://thestarters.com', elements: { layer } }).fn(pageCallRequestClick)(STAGING_ORIGIN, '[data-x]', '')), { ok: false, reason: 'off_staging' });
  assert.deepEqual(clicks, ['send']);
});

test('pageNoCallRequestRow counts row script tags, the row code and the layer', () => {
  const clean = plain(rowPage({ scripts: [`${LOCAL_CODE_BASE}messages.js`] }).fn(pageNoCallRequestRow)(STAGING_ORIGIN));
  assert.deepEqual(clean, { onStaging: true, apiPresent: false, scripts: 0, layer: false });
  const busy = plain(rowPage({ api: {}, scripts: [`${LOCAL_CODE_BASE}messages-call-request.js`], elements: { layer: {} } }).fn(pageNoCallRequestRow)(STAGING_ORIGIN));
  assert.deepEqual(busy, { onStaging: true, apiPresent: true, scripts: 1, layer: true });
  assert.equal(evaluateBrandNoRow(busy, []).ok, false);
});

test('pageNewestCard reads the newest card through the page\'s adapter, status and start only', async () => {
  const listed = [];
  const adapter = {
    create: (options) => ({
      listCards: async (input) => {
        listed.push({ options, input });
        return { ok: true, cards: [{ requestId: 'req-secret', status: 'open', startUtc: '2026-12-17T16:00:00.000Z', starterTz: 'Europe/Berlin' }] };
      },
    }),
  };
  const read = plain(await rowPage({ adapter }).fn(pageNewestCard)(STAGING_ORIGIN, CONVERSATION_ID));
  assert.deepEqual(read, { ok: true, newest: { status: 'open', startUtc: '2026-12-17T16:00:00.000Z' } });
  assert.deepEqual(plain(listed), [{ options: { role: 'starter' }, input: { conversationId: CONVERSATION_ID } }]);
  assert.deepEqual(plain(await rowPage().fn(pageNewestCard)(STAGING_ORIGIN, CONVERSATION_ID)), { ok: false, reason: 'adapter_missing' });
  assert.deepEqual(plain(await rowPage({ origin: 'https://thestarters.com', adapter }).fn(pageNewestCard)(STAGING_ORIGIN, CONVERSATION_ID)), { ok: false, reason: 'off_staging' });
});

test('the panel sources read the row\'s mode and text, and press only Send call request', () => {
  const run = (source, row, button) => vm.runInNewContext(source, {
    document: {
      getElementById: (id) => (id === 'row' ? row : null),
      querySelector: (selector) => (selector === '[data-a="open-picker"]' ? button : null),
    },
  });
  const row = (classes, controls, text) => ({
    classList: { contains: (name) => classes.includes(name) },
    querySelector: (selector) => (selector === '[data-a="change"]' && controls.includes('change') ? {} : null),
    querySelectorAll: (selector) => (selector === '[data-a]' ? controls.map((name) => ({ getAttribute: (attribute) => (attribute === 'data-a' ? name : null) })) : []),
    textContent: text,
  });
  assert.deepEqual(plain(run(PANEL_READ_SOURCE, row(['crt-row', 'sug'], ['open-picker', 'dismiss'], 'Thu'))), { mode: 'suggest', text: 'Thu', controls: ['open-picker', 'dismiss'] });
  assert.deepEqual(plain(run(PANEL_READ_SOURCE, row(['crt-row'], ['change', 'cancel'], 'Request sent for Thu'))), { mode: 'sent', text: 'Request sent for Thu', controls: ['change', 'cancel'] });
  assert.deepEqual(plain(run(PANEL_READ_SOURCE, row(['crt-row'], ['open-picker'], 'Send call request'))), { mode: 'default', text: 'Send call request', controls: ['open-picker'] });
  assert.equal(run(PANEL_READ_SOURCE, null), null);
  let pressed = 0;
  assert.equal(run(PANEL_OPEN_PICKER_SOURCE, null, { click: () => { pressed += 1; } }), true);
  assert.equal(pressed, 1);
  assert.equal(run(PANEL_OPEN_PICKER_SOURCE, null, null), false);
});

// --- The row files' query, and the row state the conversation calls for ------

test('the row files query check: both files carry the messages.js tag\'s query, printed as yes or no only', () => {
  const tag = '?v=1.59.732&s=1765822000000';
  assert.deepEqual(messagesScriptOf(`${LOCAL_CODE_BASE}messages.js${tag}`), { file: 'messages.js', query: tag });
  assert.deepEqual(messagesScriptOf(`${LOCAL_CODE_BASE}call-request-adapter.js${tag}`), { file: 'call-request-adapter.js', query: tag });
  assert.deepEqual(messagesScriptOf('http://localhost:8080/v3/messages-call-request.js'), { file: 'messages-call-request.js', query: '' });
  for (const url of [`${LOCAL_CODE_BASE}messages-calls.js${tag}`, `${LOCAL_CODE_BASE}talkjs-auth-session.js?v=1`, 'https://cdn.talkjs.com/talk.js', 'not a url']) {
    assert.equal(messagesScriptOf(url), null, url);
  }

  const request = (file, query) => ({ file, query });
  const both = (query) => [request('messages-call-request.js', query), request('call-request-adapter.js', query)];
  const marker = evaluateRowFilesQuery([request('messages.js', tag), ...both(tag)]);
  assert.deepEqual(marker, { ...pass(CHECKS.rowQuery), detail: 'yes, refresh marker included' });
  assert.equal(evaluateRowFilesQuery([request('messages.js', '?v=1.59.732'), ...both('?v=1.59.732')]).detail, 'yes, the tag has no refresh marker');
  // The latest messages.js before each file is the one that loaded it.
  assert.equal(evaluateRowFilesQuery([request('messages.js', '?v=1'), request('messages.js', tag), ...both(tag)]).ok, true);

  const cases = [
    [[request('messages.js', tag), ...both('')], 'messages-call-request.js did not carry the page tag\'s query'],
    [[request('messages.js', tag), request('messages-call-request.js', tag), request('call-request-adapter.js', '?v=1.59.732')], 'call-request-adapter.js did not carry the page tag\'s query'],
    [[request('messages.js', ''), ...both('')], 'the messages.js tag has no query'],
    [[...both(tag)], 'messages-call-request.js was requested before messages.js'],
    [[request('messages.js', tag), request('messages-call-request.js', tag)], 'the page did not request call-request-adapter.js'],
    [[request('messages.js', tag)], 'the page did not request messages-call-request.js, call-request-adapter.js'],
    [[], 'the page did not request messages-call-request.js, call-request-adapter.js'],
    [undefined, 'the page did not request messages-call-request.js, call-request-adapter.js'],
  ];
  for (const [requests, reason] of cases) {
    const result = evaluateRowFilesQuery(requests);
    assert.deepEqual(result, fail(CHECKS.rowQuery, reason), reason);
    // Never a URL or a query in what is printed.
    assert.equal(formatLine(result).includes('?'), false, reason);
  }
  assert.equal(formatLine(marker).includes('?'), false);
});

const adapterModule = createRequire(import.meta.url)('../v3/call-request-adapter.js');
const ROW_TZ = 'Europe/Berlin';
// The agreed time: Thursday 17 December 2026, 17:00 in Berlin.
const AGREED = '2026-12-17T16:00:00.000Z';
const OTHER_TIME = '2026-12-18T09:00:00.000Z';
const ROW_NOW = Date.parse('2026-12-15T20:00:00.000Z');
const minutes = (iso, delta) => new Date(Date.parse(iso) + delta * 60000).toISOString();
// A call that started 40 minutes before ROW_NOW: over for a Free Call (30
// minutes), still on for a Paid Call (60).
const ENDED_FREE = minutes(new Date(ROW_NOW).toISOString(), -40);

// A conversation as TalkJS lists it, newest first, built from steps in time
// order: the seed question and reply, other chat messages, and call request
// cards (custom data written by the adapter itself).
function rowConversation(steps) {
  let clock = Date.parse('2026-12-15T18:00:00.000Z');
  const list = [];
  steps.forEach((step, index) => {
    clock += 5 * 60000;
    const base = { id: `msg_${index + 1}`, type: 'UserMessage', createdAt: clock, custom: {} };
    if (step === 'ask') list.push({ ...base, sender: { id: STARTER_ID }, plaintext: SEED_MESSAGES.starter });
    else if (step === 'reply') list.push({ ...base, sender: { id: BRAND_ID }, plaintext: SEED_MESSAGES.brand });
    else if (step.chat) list.push({ ...base, sender: { id: step.from === 'brand' ? BRAND_ID : STARTER_ID }, plaintext: step.chat });
    else if (step.system) list.push({ ...base, type: 'SystemMessage', sender: null, plaintext: step.system });
    else if (step.card) {
      const closesUtc = step.closesUtc || minutes(step.card, -120);
      list.push({
        ...base,
        sender: { id: step.from === 'brand' ? BRAND_ID : STARTER_ID },
        plaintext: 'Call request',
        custom: step.broken ? { type: 'call_request', status: 'open' } : adapterModule.toCustomData({
          requestId: `req_${index + 1}`, status: step.status || 'open', startUtc: step.card, closesUtc,
          starterTz: ROW_TZ, brandTz: ROW_TZ, callTypes: ['free'], callType: step.callType,
        }),
      });
    }
  });
  return list.reverse();
}

// pageRowConversation in a stand-in Starter page over `list`.
function rowConversationPage(list, { origin = STAGING_ORIGIN, inFrame = false, adapter = adapterModule, allowed = true, clientOwners = [MESSAGES_CLIENT_OWNER], memberId = STARTER_ID, from = undefined } = {}) {
  const opened = [];
  const sandbox = {
    setTimeout,
    clearTimeout,
    Date: { now: () => ROW_NOW },
    location: { origin },
    Talk: {},
    $memberstackDom: { getCurrentMember: async () => ({ data: { id: memberId } }) },
    StartersTalkJsSessionOwner: {
      debugSnapshot: () => ({ clientOwners }),
      openSession: async (options) => {
        opened.push({ clientOwner: options.clientOwner, me: options.me.id });
        return {
          conversation: (id) => ({
            subscribeMessages(callback) {
              setTimeout(() => callback(undefined), 0);
              setTimeout(() => callback(allowed ? (id === CONVERSATION_ID ? list : []) : null), 1);
              return { unsubscribe() {} };
            },
          }),
        };
      },
    },
  };
  if (adapter) sandbox.StartersCallRequestAdapter = adapter;
  sandbox.window = sandbox;
  sandbox.top = inFrame ? {} : sandbox;
  vm.createContext(sandbox);
  const run = vm.runInContext(`(${pageRowConversation.toString()})`, sandbox);
  const input = { conversationId: CONVERSATION_ID, seedTexts: [SEED_MESSAGES.starter, SEED_MESSAGES.brand], timeoutMs: 1000 };
  if (from !== undefined) input.from = from;
  return { opened, run: async () => plain(await run(STAGING_ORIGIN, MESSAGES_CLIENT_OWNER, input)) };
}

// What the row itself shows for `list` with the agreed time as its
// suggestion, using its own readMessages, openRequest, bookedCall and rowView
// (as its controller's viewFor does). The suggestion's message is the seed
// reply (the AI quotes it) or, failing a quote match, the newest chat message.
function rowOwnView(list, sourceAt) {
  const { cards } = rowModule.readMessages(list, STARTER_ID, adapterModule.parseCard);
  const open = rowModule.openRequest(cards, ROW_NOW, null, null);
  const booked = rowModule.bookedCall(cards, ROW_NOW);
  const suggestion = { at: new Date(AGREED), sourceAt, status: 'agreed' };
  return rowModule.rowView({ now: ROW_NOW, suggestion, dismissed: new Set(), open, booked, starterTz: ROW_TZ });
}

test('the expected row state: one state from the conversation\'s cards, agreeing with the row\'s own rules', async () => {
  const cases = [
    ['no card', ['ask', 'reply'], 'suggest', 'no open request'],
    ['the suggested send: an open request at the agreed time', ['ask', 'reply', { card: AGREED }], 'sent', 'open request at the agreed time'],
    ['an open request at the agreed time, sent before the chat agreed it', [{ card: AGREED }, 'ask', 'reply'], 'sent', 'open request at the agreed time'],
    ['an older chat message changes nothing', [{ chat: 'hi there' }, 'ask', 'reply', { card: AGREED }], 'sent', 'open request at the agreed time'],
    ['a system message is not chat', ['ask', 'reply', { card: AGREED }, { system: 'Brand joined' }], 'sent', 'open request at the agreed time'],
    ['a cancelled request is not open', ['ask', 'reply', { card: AGREED, status: 'cancelled' }], 'suggest', 'no open request'],
    ['a request that closed for booking is not open', ['ask', 'reply', { card: AGREED, closesUtc: '2026-12-15T19:00:00.000Z' }], 'suggest', 'no open request'],
    ['the Brand\'s card is not this Starter\'s request', ['ask', 'reply', { card: AGREED, from: 'brand' }], 'suggest', 'no open request'],
    ['a card the adapter cannot read is skipped', ['ask', 'reply', { card: AGREED, broken: true }], 'suggest', 'no open request'],
    ['an older open request at another time', [{ card: OTHER_TIME }, 'ask', 'reply'], 'suggest', 'the open request is at another time, older than the agreed time'],
    ['the newest open request wins', ['ask', 'reply', { card: OTHER_TIME }, { card: AGREED }], 'sent', 'open request at the agreed time'],
    // Figma G: a booked call that has not ended is the row's anchor when no request is open.
    ['an older booked call at another time', [{ card: OTHER_TIME, status: 'booked' }, 'ask', 'reply'], 'suggest', 'the booked call is at another time, older than the agreed time'],
    ['an open request comes before a booked call', ['ask', 'reply', { card: OTHER_TIME, status: 'booked' }, { card: AGREED }], 'sent', 'open request at the agreed time'],
    ['a booked Free Call that has ended', ['ask', 'reply', { card: ENDED_FREE, status: 'booked', callType: 'free' }], 'suggest', 'no open request'],
  ];
  for (const [label, steps, state, detail] of cases) {
    const list = rowConversation(steps);
    const page = rowConversationPage(list);
    const read = await page.run();
    assert.deepEqual(expectedRowState(read, AGREED), { state, detail }, label);
    // The same answer the row's own rules give, whichever message the
    // suggestion is pinned to.
    const seedTimes = list.filter((message) => [SEED_MESSAGES.starter, SEED_MESSAGES.brand].includes(message.plaintext)).map((message) => message.createdAt);
    for (const sourceAt of seedTimes) assert.equal(rowOwnView(list, sourceAt).mode, state, `${label} (row, source ${sourceAt})`);
    if (state === 'sent') assert.equal(rowOwnView(list, seedTimes[0]).label, rowLabel(AGREED, ROW_TZ), label);
    // Through the page's own session, as /messages, with no id or text out.
    assert.deepEqual(page.opened, [{ clientOwner: MESSAGES_CLIENT_OWNER, me: STARTER_ID }], label);
    const text = JSON.stringify(read);
    for (const secret of [STARTER_ID, BRAND_ID, CONVERSATION_ID, SEED_MESSAGES.starter, SEED_MESSAGES.brand, 'req_', 'msg_', 'hi there']) {
      assert.equal(text.includes(secret), false, `${label}: ${secret}`);
    }
  }

  // Undecided: the check cannot know what the row should show.
  const undecided = [
    ['a newer chat message may settle another time', ['ask', 'reply', { card: AGREED }, { chat: 'Actually, can we do Friday at 10?', from: 'brand' }], 'a chat message newer than the open request may settle another time'],
    ['an open request at another time is newer than the agreed time', ['ask', 'reply', { card: OTHER_TIME }], 'an open request at another time is newer than the agreed time'],
    ['an open request at another time between the seed messages', ['ask', { card: OTHER_TIME }, 'reply'], 'an open request at another time is newer than the agreed time'],
    ['a booked call at the agreed time', ['ask', 'reply', { card: AGREED, status: 'booked' }], 'the Starter has a booked call at the agreed time'],
    ['a booked call at the agreed time, an older open request at another time', [{ card: OTHER_TIME }, 'ask', 'reply', { card: AGREED, status: 'booked' }], 'the Starter has a booked call at the agreed time'],
    ['a booked call at another time is newer than the agreed time', ['ask', 'reply', { card: OTHER_TIME, status: 'booked' }], 'a booked call at another time is newer than the agreed time'],
    ['a newer chat message after a booked call', [{ card: OTHER_TIME, status: 'booked' }, 'ask', 'reply', { chat: 'Actually, can we do Friday at 10?', from: 'brand' }], 'a chat message newer than the booked call may settle another time'],
    ['a booked Paid Call started 40 minutes ago has not ended', ['ask', 'reply', { card: ENDED_FREE, status: 'booked', callType: 'paid' }], 'a booked call at another time is newer than the agreed time'],
  ];
  for (const [label, steps, reason] of undecided) {
    const read = await rowConversationPage(rowConversation(steps)).run();
    assert.deepEqual(expectedRowState(read, AGREED), { state: null, reason }, label);
  }
  // The row itself would show Request sent for the other time there.
  const otherNewer = rowConversation(['ask', 'reply', { card: OTHER_TIME }]);
  assert.deepEqual([rowOwnView(otherNewer, otherNewer[1].createdAt).mode, rowOwnView(otherNewer, otherNewer[1].createdAt).label], ['sent', rowLabel(OTHER_TIME, ROW_TZ)]);
  // A booked call at the agreed time: the row shows the booked call (no check
  // reads G), or the open request at another time, never the suggestion.
  for (const list of [rowConversation(['ask', 'reply', { card: AGREED, status: 'booked' }]), rowConversation([{ card: OTHER_TIME }, 'ask', 'reply', { card: AGREED, status: 'booked' }])]) {
    const seedTimes = list.filter((message) => [SEED_MESSAGES.starter, SEED_MESSAGES.brand].includes(message.plaintext)).map((message) => message.createdAt);
    for (const sourceAt of seedTimes) assert.notEqual(rowOwnView(list, sourceAt).mode, 'suggest');
  }
  assert.equal(rowOwnView(rowConversation(['ask', 'reply', { card: AGREED, status: 'booked' }]), ROW_NOW).mode, 'booked');
  // The checker's call lengths are the row's.
  assert.deepEqual(BOOKED_CALL_MINUTES, rowModule.CALL_MINUTES);

  const read = await rowConversationPage(rowConversation(['ask', 'reply'])).run();
  assert.deepEqual(expectedRowState(read, null), { state: null, reason: 'no send time for the Starter\'s seed message' });
  assert.deepEqual(expectedRowState({ ...read, now: Date.parse(AGREED) }, AGREED), { state: null, reason: 'the agreed Thursday 5pm has passed' });
  assert.deepEqual(expectedRowState({ ...read, now: 0 }, AGREED), { state: null, reason: 'the page clock was not read' });
  assert.deepEqual(expectedRowState(null, AGREED), { state: null, reason: 'the conversation could not be read' });
  assert.deepEqual(expectedRowState({ ok: false, reason: 'not_allowed' }, AGREED), { state: null, reason: 'the conversation could not be read (not_allowed)' });
  assert.deepEqual(expectedRowState({ ok: false, reason: 'Thursday at 5pm' }, AGREED), { state: null, reason: 'the conversation could not be read (an unknown reason)' });
});

test('the expected row state after a re-seed: only the newest seed pair counts, as in the row', async () => {
  const seedTimesOf = (list) => list.filter((message) => [SEED_MESSAGES.starter, SEED_MESSAGES.brand].includes(message.plaintext)).map((message) => message.createdAt);
  // The earlier pair, an open request at another time, then the same pair again.
  const reseeded = rowConversation(['ask', 'reply', { card: OTHER_TIME }, 'ask', 'reply']);
  assert.deepEqual(expectedRowState(await rowConversationPage(reseeded).run(), AGREED),
    { state: 'suggest', detail: 'the open request is at another time, older than the agreed time' });
  // The row pins its suggestion to the newest message with the AI's quote: a
  // message of the newest pair, both newer than the open request.
  const [newReply, newAsk, oldReply, oldAsk] = seedTimesOf(reseeded);
  for (const sourceAt of [newReply, newAsk]) assert.equal(rowOwnView(reseeded, sourceAt).mode, 'suggest');
  // Pinned to the earlier pair it would show Request sent: why the earlier pair no longer counts.
  for (const sourceAt of [oldReply, oldAsk]) assert.equal(rowOwnView(reseeded, sourceAt).mode, 'sent');

  const undecided = [
    // Half a re-seed (the Brand never answered): the newest pair straddles the card.
    ['the Brand did not answer the new question', ['ask', 'reply', { card: OTHER_TIME }, 'ask'], 'an open request at another time is newer than the agreed time'],
    // A chat message after the new pair, newer than the open request.
    ['a newer chat message after the re-seed', ['ask', 'reply', { card: OTHER_TIME }, 'ask', 'reply', { chat: 'Actually, can we do Friday at 10?', from: 'brand' }], 'a chat message newer than the open request may settle another time'],
  ];
  for (const [label, steps, reason] of undecided) {
    assert.deepEqual(expectedRowState(await rowConversationPage(rowConversation(steps)).run(), AGREED), { state: null, reason }, label);
  }
  // Request sent for the agreed time is unchanged by an earlier pair.
  assert.deepEqual(expectedRowState(await rowConversationPage(rowConversation(['ask', 'reply', { card: OTHER_TIME }, 'ask', 'reply', { card: AGREED }])).run(), AGREED),
    { state: 'sent', detail: 'open request at the agreed time' });
});

// --reseed (US-007, 2026-12-21): the staging conversation as it stands, in
// the Starter's timezone. rowConversation's steps are 5 minutes apart from
// 2026-12-15T18:05Z, so the earlier pair is a Tuesday evening in Dubai and its
// Thursday 5pm is 2026-12-17T13:00Z.
const RESEED_TZ = 'Asia/Dubai';
const RESEED_PREVIOUS = '2026-12-17T13:00:00.000Z';
const RESEED_NEXT = '2026-12-24T13:00:00.000Z';
const RESEED_NOW = Date.parse('2026-12-21T16:30:00.000Z');
// The Thu 17 Dec suggested send (closed for booking), the declined Fri 18 Dec
// card, and an open card for Mon 21 Dec 19:00Z that closes at 17:00Z.
const STAGING_CARDS = Object.freeze([{ card: RESEED_PREVIOUS }, { card: '2026-12-18T09:00:00.000Z', status: 'declined' }, { card: '2026-12-21T19:00:00.000Z' }]);

function reseedSeedRead(list, timeZone = RESEED_TZ) {
  const newest = (text) => list.filter((message) => message.plaintext === text).sort((a, b) => b.createdAt - a.createdAt);
  const [asks, replies] = [newest(SEED_MESSAGES.starter), newest(SEED_MESSAGES.brand)];
  const entry = (copies, fromMe) => ({ count: copies.length, fromMe: copies.length ? fromMe : false, createdAt: copies.length ? copies[0].createdAt : 0, idSeen: false });
  return { ok: true, found: [entry(asks, true), entry(replies, false)], timeZone };
}

async function reseedCase(steps, now = RESEED_NOW, timeZone = RESEED_TZ) {
  const list = rowConversation(steps);
  const conversation = { ...await rowConversationPage(list).run(), now };
  return { list, decision: decideReseed(reseedSeedRead(list, timeZone), conversation) };
}

test('decideReseed: refuses while the newest seed\'s Thursday 5pm is still ahead, and sends nothing', async () => {
  assert.equal(comingThursday5pmUtc(rowConversation(['ask'])[0].createdAt, RESEED_TZ), RESEED_PREVIOUS);
  const steps = ['ask', 'reply', ...STAGING_CARDS];
  for (const now of [Date.parse('2026-12-16T12:00:00.000Z'), Date.parse(RESEED_PREVIOUS) - 1]) {
    const { decision } = await reseedCase(steps, now);
    assert.deepEqual(decision, fail(CHECKS.reseedAllowed, 'not sent: the newest seed\'s Thursday 5pm is still ahead'), new Date(now).toISOString());
  }
  // After a re-seed on Monday 21 Dec, its own Thursday (24 Dec) is ahead, so
  // a second re-seed refuses: the newest pair counts, not the earlier one.
  const ahead = decideReseed(
    { ok: true, timeZone: RESEED_TZ, found: [{ count: 2, fromMe: true, createdAt: RESEED_NOW, idSeen: false }, { count: 2, fromMe: false, createdAt: RESEED_NOW + 60000, idSeen: false }] },
    { ...await rowConversationPage(rowConversation(['ask', 'reply'])).run(), now: RESEED_NOW + 120000 },
  );
  assert.deepEqual(ahead, fail(CHECKS.reseedAllowed, 'not sent: the newest seed\'s Thursday 5pm is still ahead'));
});

test('decideReseed: allows one re-seed once the Thursday has passed and the row would suggest the next one', async () => {
  const steps = ['ask', 'reply', ...STAGING_CARDS];
  // Monday afternoon: the Mon 21 Dec card is still open, older than a fresh pair.
  const open = await reseedCase(steps);
  assert.deepEqual(open.decision, {
    ...pass(CHECKS.reseedAllowed),
    detail: 'the open request is at another time, older than the agreed time',
    after: open.list.find((message) => message.plaintext === SEED_MESSAGES.brand).createdAt,
  });
  assert.equal(formatLine(open.decision), `PASS ${CHECKS.reseedAllowed} (the open request is at another time, older than the agreed time)`);
  // After that card closes for booking: nothing open.
  const closed = await reseedCase(steps, Date.parse('2026-12-21T17:30:00.000Z'));
  assert.equal(closed.decision.ok, true);
  assert.equal(closed.decision.detail, 'no open request');
  // `after` is the newest earlier seed message, whichever text it is.
  assert.equal(closed.decision.after, Math.max(...closed.list.filter((message) => BOTH_SEED_TEXTS.includes(message.plaintext)).map((message) => message.createdAt)));

  // After the re-seed lands, the checker's next target and state are the
  // ones decideReseed predicted, and the row agrees.
  const now = RESEED_NOW;
  const list = rowConversation(steps);
  const fresh = [
    { id: 'msg_new_ask', type: 'UserMessage', sender: { id: STARTER_ID }, plaintext: SEED_MESSAGES.starter, createdAt: now + 1000, custom: {} },
    { id: 'msg_new_reply', type: 'UserMessage', sender: { id: BRAND_ID }, plaintext: SEED_MESSAGES.brand, createdAt: now + 2000, custom: {} },
  ];
  const after = [fresh[1], fresh[0], ...list];
  const read = reseedSeedRead(after);
  assert.deepEqual(evaluateThursdaySeedFound(read), pass(CHECKS.readTimeSeedFound));
  assert.equal(comingThursday5pmUtc(seedSentAt(read), RESEED_TZ), RESEED_NEXT);
  assert.deepEqual(expectedRowState({ ...await rowConversationPage(after).run(), now: now + 3000 }, RESEED_NEXT),
    { state: 'suggest', detail: 'the open request is at another time, older than the agreed time' });
  const { cards } = rowModule.readMessages(after, STARTER_ID, adapterModule.parseCard);
  const view = rowModule.rowView({
    now: now + 3000,
    suggestion: { at: new Date(RESEED_NEXT), sourceAt: fresh[1].createdAt, status: 'agreed' },
    dismissed: new Set(),
    open: rowModule.openRequest(cards, now + 3000, null, null),
    booked: rowModule.bookedCall(cards, now + 3000),
    starterTz: RESEED_TZ,
  });
  assert.equal(view.mode, 'suggest');
  assert.equal(view.startUtc, RESEED_NEXT);
});

test('decideReseed: refuses when the row would not suggest the next Thursday, or the inputs are missing', async () => {
  const cases = [
    // An open request already at the next Thursday 5pm: Request sent, no suggestion to send.
    [['ask', 'reply', { card: RESEED_NEXT }], 'the Starter already has an open request at the next Thursday 5pm, so the row would show Request sent'],
    // A booked call at the next Thursday 5pm.
    [['ask', 'reply', { card: RESEED_NEXT, status: 'booked' }], 'the row check could not decide after a re-seed: the Starter has a booked call at the agreed time'],
    // A chat message after the open Mon 21 Dec card and before a fresh pair.
    [['ask', 'reply', ...STAGING_CARDS, { chat: 'Can we move it?', from: 'brand' }], 'the row check could not decide after a re-seed: a chat message newer than the open request may settle another time'],
    // No earlier pair at all, or the reply is missing.
    [[...STAGING_CARDS], 'no earlier seed pair to follow (the Starter\'s message: the message is not in the conversation)'],
    [['ask', ...STAGING_CARDS], 'no earlier seed pair to follow (the Brand\'s reply: the message is not in the conversation)'],
  ];
  for (const [steps, reason] of cases) {
    const { decision } = await reseedCase(steps);
    assert.deepEqual(decision, fail(CHECKS.reseedAllowed, `not sent: ${reason}`), reason);
  }
  const { decision: badZone } = await reseedCase(['ask', 'reply'], RESEED_NOW, 'Mars/Olympus');
  assert.equal(badZone.reason, 'not sent: the page timezone is unknown');
  const { decision: noZone } = await reseedCase(['ask', 'reply'], RESEED_NOW, '');
  assert.equal(noZone.reason, 'not sent: the page did not give the seed\'s send time and timezone');
  const list = rowConversation(['ask', 'reply']);
  const seedRead = reseedSeedRead(list);
  const conversation = await rowConversationPage(list).run();
  assert.equal(decideReseed(seedRead, { ...conversation, now: 0 }).reason, 'not sent: the page clock was not read');
  assert.equal(decideReseed(seedRead, null).reason, 'not sent: the conversation could not be read (an unknown reason)');
  assert.equal(decideReseed(seedRead, { ok: false, reason: 'adapter_missing' }).reason, 'not sent: the conversation could not be read (adapter_missing)');
  assert.equal(decideReseed(null, { ...conversation, now: RESEED_NOW }).reason, 'not sent: no earlier seed pair to follow (the Starter\'s message: the page returned nothing)');
  assert.equal(decideReseed({ ok: false, reason: 'no_session' }, { ...conversation, now: RESEED_NOW }).reason, 'not sent: no earlier seed pair to follow (the Starter\'s message: the page answered no_session)');
  // A refusal carries no `after`, so the page guard is never loosened.
  for (const [steps, reason] of cases) assert.equal('after' in (await reseedCase(steps)).decision, false, reason);
});

test('pageRowConversation reads only on staging, in the top frame, with the page\'s adapter and session', async () => {
  const list = rowConversation(['ask', 'reply', { card: AGREED }]);
  assert.deepEqual(await rowConversationPage(list, { origin: 'https://thestarters.com' }).run(), { ok: false, reason: 'off_staging' });
  assert.deepEqual(await rowConversationPage(list, { inFrame: true }).run(), { ok: false, reason: 'off_staging' });
  assert.deepEqual(await rowConversationPage(list, { adapter: null }).run(), { ok: false, reason: 'adapter_missing' });
  assert.deepEqual(await rowConversationPage(list, { clientOwners: [] }).run(), { ok: false, reason: 'no_session' });
  assert.deepEqual(await rowConversationPage(list, { allowed: false }).run(), { ok: false, reason: 'not_allowed' });
  const read = await rowConversationPage(list).run();
  assert.deepEqual(read, {
    ok: true,
    now: ROW_NOW,
    cards: [{ status: 'open', startUtc: AGREED, closesUtc: minutes(AGREED, -120), callType: '', createdAt: list[0].createdAt }],
    chat: [{ createdAt: list[1].createdAt, seed: true }, { createdAt: list[2].createdAt, seed: true }],
  });
});

test('the expected state is printed in the check name; undecided fails under its own name', () => {
  const sent = evaluateRowExpected({ state: 'sent', detail: 'open request at the agreed time' });
  assert.deepEqual(sent, { ...pass(CHECKS.rowExpected('sent')), detail: 'open request at the agreed time', slot: CHECKS.rowExpected(null) });
  assert.equal(formatLine(sent), 'PASS starter: expected row state: Request sent for the agreed Thursday 5pm (open request at the agreed time)');
  const suggest = evaluateRowExpected({ state: 'suggest', detail: 'no open request' });
  assert.equal(formatLine(suggest), 'PASS starter: expected row state: the agreed Thursday 5pm suggestion (no open request)');
  const open = evaluateRowExpected({ state: null, reason: 'the agreed Thursday 5pm has passed' });
  assert.equal(formatLine(open), 'FAIL starter: expected row state: not decided: the agreed Thursday 5pm has passed');
  assert.equal(evaluateRowExpected(null).reason, 'the expected row state is not decided');
  assert.equal(evaluateRowExpected({ state: 'default' }).ok, false);
});

test('expected Request sent for: exactly the agreed time, on the surface and in the row\'s own state', () => {
  const label = 'Thu, 17 Dec · 5:00 PM';
  const sentRow = rowValue({ view: { mode: 'sent', label, proposed: false }, firstShownAt: { default: 1500, suggest: 0, sent: 3200 } });
  const shown = { mode: 'sent', text: `Request sent for ${label}ChangeCancel`, controls: ['change', 'cancel'] };
  assert.equal(rowShowsSent(shown, label), true);
  assert.equal(rowShowsSent({ ...shown, text: 'Request sent for Fri, 18 Dec · 10:00 AMChangeCancel' }, label), false);
  assert.equal(rowShowsSent({ ...shown, mode: 'suggest' }, label), false);
  assert.equal(rowShowsSent(shown, ''), false);

  const slot = { slot: CHECKS.rowSuggests };
  assert.deepEqual(evaluateRowSent(shown, sentRow, label), { ...pass(CHECKS.rowSentShows), ...slot });
  const cases = [
    [{ mode: 'suggest', text: `${label}Send call request×` }, sentRow, 'the row shows a suggestion, not Request sent for'],
    [{ mode: 'default', text: 'Send call request' }, sentRow, 'the row does not show Request sent for'],
    [{ ...shown, text: 'Request sent for Fri, 18 Dec · 10:00 AMChangeCancel' }, sentRow, 'the row shows Request sent for another time'],
    [shown, rowValue({ view: { mode: 'suggest', label } }), 'the row\'s own state is not Request sent for that time'],
    [shown, rowValue({ view: { mode: 'sent', label: 'Fri, 18 Dec · 10:00 AM' } }), 'the row\'s own state is not Request sent for that time'],
    [shown, null, 'the row\'s own state is not Request sent for that time'],
    [null, sentRow, 'the row could not be read'],
  ];
  for (const [visible, value, reason] of cases) assert.deepEqual(evaluateRowSent(visible, value, label), { ...fail(CHECKS.rowSentShows, reason), ...slot }, reason);
  assert.equal(evaluateRowSent(shown, sentRow, '').reason, 'not run: no send time for the Starter\'s seed message');

  // The Figma row (US-004 restyle): "Request sent" over the time.
  const figma = { mode: 'sent', text: `Request sent${label}ChangeCancel`, controls: ['change', 'cancel'] };
  assert.equal(rowShowsSent(figma, label), true);
  assert.equal(rowShowsSent({ ...figma, text: 'Request sentFri, 18 Dec · 10:00 AMChangeCancel' }, label), false);
  assert.deepEqual(evaluateRowSent(figma, sentRow, label), { ...pass(CHECKS.rowSentShows), ...slot });
  assert.deepEqual(evaluateSuggestedShows(figma, label), pass(CHECKS.suggestedShows));
  assert.equal(evaluateRowSent({ ...figma, text: 'Request sentFri, 18 Dec · 10:00 AMChangeCancel' }, sentRow, label).reason, 'the row shows Request sent for another time');
});

test('expected Request sent for: Change and Cancel offered, nothing of a suggestion, never a suggestion this load', () => {
  const sentRow = rowValue({ view: { mode: 'sent', label: 'x' }, firstShownAt: { default: 1500, suggest: 0, sent: 3200 } });
  const slot = { slot: CHECKS.rowPicker };
  assert.deepEqual(evaluateRowSentControls({ mode: 'sent', controls: ['change', 'cancel'] }, sentRow), { ...pass(CHECKS.rowSentControls), ...slot });
  const cases = [
    [['cancel'], sentRow, 'the row has no Change'],
    [[], sentRow, 'the row has no Change or Cancel'],
    [['change', 'cancel', 'open-picker'], sentRow, 'the row also offers Send call request'],
    [['change', 'cancel', 'open-picker', 'dismiss'], sentRow, 'the row also offers Send call request and dismiss'],
    [['change', 'cancel'], rowValue({ firstShownAt: { default: 1500, suggest: 2500, sent: 3200 } }), 'the row showed a suggestion during this page load'],
    [['change', 'cancel'], null, 'the row\'s own state could not be read'],
  ];
  for (const [controls, value, reason] of cases) {
    assert.deepEqual(evaluateRowSentControls({ mode: 'sent', controls }, value), { ...fail(CHECKS.rowSentControls, reason), ...slot }, reason);
  }
  assert.equal(evaluateRowSentControls({ mode: 'sent' }, sentRow).reason, 'the row\'s controls could not be read');
  assert.equal(evaluateRowSentControls(null, sentRow).reason, 'the row\'s controls could not be read');

  // The same 5 s budget as the suggestion, from the row's first Request sent for.
  const inTime = { slot: CHECKS.rowInTime };
  assert.deepEqual(evaluateRowInTime(sentRow, 'sent'), { ...pass(CHECKS.rowSentInTime), detail: '2.2 s', ...inTime });
  assert.deepEqual(evaluateRowInTime(rowValue({ firstShownAt: { sent: 6100 } }), 'sent'), { ...fail(CHECKS.rowSentInTime, 'it took 5.1 s'), ...inTime });
  assert.deepEqual(evaluateRowInTime(rowValue({ firstShownAt: { suggest: 2000, sent: 0 } }), 'sent'), { ...fail(CHECKS.rowSentInTime, 'Request sent for never showed'), ...inTime });
});

test('main --call-request-row, --send-suggested-request and --local-code stop at setup without sessions', async (t) => {
  for (const argv of [['--call-request-row'], ['--send-suggested-request'], ['--local-code', '--call-request-row'], ['--local-code'], ['--card-buttons'], ['--local-code', '--card-buttons']]) {
    const sessionDir = await tempDir(t);
    const { code, lines } = await runMain(argv, { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
    assert.equal(code, EXIT_CODES.setup, argv.join(' '));
    const expected = [
      'PASS setup: session folder',
      'FAIL setup: starter session: not signed in yet (run --sign-in starter)',
      'FAIL setup: brand session: not signed in yet (run --sign-in brand)',
      'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
    ];
    if (argv.includes('--local-code')) expected.push('PASS setup: local code files');
    expected.push(`SUMMARY ${argv.includes('--local-code') ? 2 : 1} passed, 3 failed`);
    assert.deepEqual(lines, expected, argv.join(' '));
    assert.deepEqual(await readdir(sessionDir), []);
  }
});

// --- Call request card (--theme, --screenshot), US-005 ------------------------

test('parseArgs: --theme goes with --local-code only, once, and takes a theme name', () => {
  assert.deepEqual(parseArgs(['--local-code', '--theme', 'the-starters-3-0-qa']), { mode: 'full', localCode: true, theme: 'the-starters-3-0-qa' });
  assert.deepEqual(parseArgs(['--theme=the-starters-3-0-qa', '--local-code', '--call-request-row']), { mode: 'call-request-row', localCode: true, theme: 'the-starters-3-0-qa' });
  assert.deepEqual(parseArgs(['--local-code', '--send-suggested-request', '--theme', 'the-starters-3-0-qa']), { mode: 'send-suggested-request', localCode: true, theme: 'the-starters-3-0-qa' });
  assert.throws(() => parseArgs(['--theme', 'the-starters-3-0-qa']), /use --theme only with --local-code/);
  assert.throws(() => parseArgs(['--local-code', '--theme']), /--theme needs a value/);
  assert.throws(() => parseArgs(['--local-code', '--theme', '--call-request-row']), /--theme needs a value/);
  assert.throws(() => parseArgs(['--local-code', '--theme=']), /--theme needs a value/);
  assert.throws(() => parseArgs(['--local-code', '--theme', 'a', '--theme', 'b']), /use --theme once/);
  // Never echoed, and nothing but a plain theme name gets into served code.
  for (const bad of ["x'; alert(1); '", 'The-Starters', 'a b', '../x', 'x'.repeat(64)]) {
    assert.throws(() => parseArgs(['--local-code', '--theme', bad]), (error) => error.message === '--theme takes a TalkJS theme name, for example the-starters-3-0-qa', bad);
  }
});

test('parseArgs: --screenshot goes with the full check, the row check and the card buttons only, once', () => {
  assert.deepEqual(parseArgs(['--screenshot', '/tmp/shots']), { mode: 'full', screenshotDir: '/tmp/shots' });
  assert.deepEqual(parseArgs(['--local-code', '--theme', 'the-starters-3-0-qa', '--screenshot=~/shots']), { mode: 'full', localCode: true, theme: 'the-starters-3-0-qa', screenshotDir: '~/shots' });
  assert.deepEqual(parseArgs(['--call-request-row', '--screenshot', '/tmp/shots']), { mode: 'call-request-row', screenshotDir: '/tmp/shots' });
  assert.deepEqual(parseArgs(['--local-code', '--card-buttons', '--screenshot', '/tmp/shots']), { mode: 'card-buttons', localCode: true, screenshotDir: '/tmp/shots' });
  for (const other of ['--send-test-card', '--seed-thursday-5pm', '--send-suggested-request', '--read-time', '--smoke', '--canary-only']) {
    assert.throws(() => parseArgs([other, '--screenshot', '/tmp/shots']), /use --screenshot only with the full check, --call-request-row or --card-buttons/, other);
  }
  assert.throws(() => parseArgs(['--screenshot']), /--screenshot needs a value/);
  assert.throws(() => parseArgs(['--screenshot', '/a', '--screenshot', '/b']), /use --screenshot once/);
  // The plain run is unchanged.
  assert.deepEqual(parseArgs([]), { mode: 'full' });
  assert.deepEqual(parseArgs(['--local-code']), { mode: 'full', localCode: true });
});

test('--theme swaps exactly the one TALKJS_THEME line of this checkout\'s messages.js, in the served copy only', () => {
  const path = join(LOCAL_CODE_DIR, 'messages.js');
  const source = readFileSync(path, 'utf8');
  assert.equal(source.split(MESSAGES_THEME_LINE).length, 2, 'v3/messages.js holds exactly one theme line');
  const swapped = withThemeName(source, 'the-starters-3-0-qa');
  assert.equal(swapped.split("const TALKJS_THEME = 'the-starters-3-0-qa'").length, 2);
  assert.equal(swapped.includes(MESSAGES_THEME_LINE), false);
  assert.equal(swapped.length, source.length + '-qa'.length);
  assert.equal(swapped.replace("const TALKJS_THEME = 'the-starters-3-0-qa'", MESSAGES_THEME_LINE), source);
  assert.equal(readFileSync(path, 'utf8'), source, 'the checkout is unchanged');
  assert.deepEqual(evaluateLocalCodeTheme('the-starters-3-0-qa', swapped), pass(CHECKS.localCodeTheme('the-starters-3-0-qa')));

  // No line, two lines, or a bad name: no swap, and setup fails.
  assert.equal(withThemeName('console.log(1)', 'the-starters-3-0-qa'), null);
  assert.equal(withThemeName(`${MESSAGES_THEME_LINE}\n${MESSAGES_THEME_LINE}`, 'the-starters-3-0-qa'), null);
  assert.equal(withThemeName(source, "x'+alert(1)+'"), null);
  assert.equal(withThemeName(null, 'the-starters-3-0-qa'), null);
  assert.deepEqual(evaluateLocalCodeTheme('the-starters-3-0-qa', null), fail(CHECKS.localCodeTheme('the-starters-3-0-qa'), 'v3/messages.js does not hold exactly one TALKJS_THEME line to swap', { setup: true }));
});

test('--screenshot names files by role and UTC time, and prints the file name only', () => {
  const when = new Date('2026-12-16T10:15:07.123Z');
  assert.equal(screenshotFileName('starter', when), 'starter-chat.20261216-101507.png');
  assert.equal(screenshotFileName('brand', when), 'brand-chat.20261216-101507.png');
  assert.throws(() => screenshotFileName('admin', when), /unknown role/);
  // --card-buttons names the moment: a note or the Decline dialog on the Brand's pane.
  assert.deepEqual([...SCREENSHOT_MOMENTS], ['chat', 'not-open-note', 'book-note', 'book-checking', 'decline-confirm', 'decline-note']);
  assert.equal(screenshotFileName('brand', when, 'decline-confirm'), 'brand-decline-confirm.20261216-101507.png');
  assert.equal(screenshotFileName('brand', when, 'chat'), screenshotFileName('brand', when));
  assert.throws(() => screenshotFileName('brand', when, '../x'), /unknown screenshot moment/);
  assert.deepEqual(evaluateMomentScreenshot('decline-confirm', { file: 'brand-decline-confirm.20261216-101507.png' }), { ...pass('brand: screenshot of the decline confirm saved'), detail: 'brand-decline-confirm.20261216-101507.png' });
  assert.deepEqual(evaluateMomentScreenshot('book-note', { reason: 'Chrome returned no image' }), fail('brand: screenshot of the book note saved', 'Chrome returned no image'));
  assert.equal(formatLine(evaluateMomentScreenshot('not-open-note', { file: screenshotFileName('brand', when, 'not-open-note') })).includes('[token]'), false);
  const saved = evaluateScreenshot('brand', { file: 'brand-chat.20261216-101507.png' });
  assert.deepEqual(saved, { ...pass(CHECKS.screenshot('brand')), detail: 'brand-chat.20261216-101507.png' });
  // The name survives the output redaction as it is.
  assert.equal(formatLine(saved), 'PASS brand: chat pane screenshot saved (brand-chat.20261216-101507.png)');
  assert.equal(formatLine(evaluateScreenshot('starter', { reason: 'the chat pane was not found on the page' })), 'FAIL starter: chat pane screenshot saved: the chat pane was not found on the page');
  assert.equal(evaluateScreenshot('starter', null).reason, 'no screenshot was taken');
});

test('--screenshot clips to the chat pane box, and refuses an empty or missing one', () => {
  assert.deepEqual(screenshotClip({ x: 0, y: 84.5, width: 1279.6, height: 815.2 }), { x: 0, y: 84, width: 1280, height: 816, scale: 1 });
  for (const box of [null, undefined, {}, { x: 0, y: 0, width: 0, height: 500 }, { x: 0, y: 0, width: 500, height: 0.5 }, { x: -1, y: 0, width: 5, height: 5 }, { x: 0, y: 0, width: NaN, height: 5 }, 'box']) {
    assert.equal(screenshotClip(box), null, JSON.stringify(box));
  }
});

test('--screenshot refuses a folder inside a git work tree without printing it, and expands ~', async (t) => {
  const outside = await tempDir(t);
  const ok = checkScreenshotDir(join(outside, 'shots'));
  assert.deepEqual(ok.result, pass(CHECKS.screenshotDir));
  assert.equal(ok.dir, join(outside, 'shots'));
  assert.equal(checkScreenshotDir('~/x', { home: outside }).dir, join(outside, 'x'));
  assert.equal(checkScreenshotDir('shots', { cwd: outside }).dir, join(outside, 'shots'));

  const insideGit = checkScreenshotDir(join(LOCAL_CODE_DIR, 'shots'));
  assert.deepEqual(insideGit.result, fail(CHECKS.screenshotDir, 'the folder is inside a git work tree; pick one outside git', { setup: true }));
  assert.equal(formatLine(insideGit.result).includes(LOCAL_CODE_DIR), false);
  assert.equal(checkScreenshotDir('  ').result.reason, 'no folder given');
});

test('the chat pane box is read from the staging top frame only', () => {
  const run = (origin, isTop, pane) => {
    const window = { location: { origin }, scrollX: 0, scrollY: 40 };
    window.top = isTop ? window : {};
    const document = { querySelector: (selector) => (selector === '#talkjs-container' ? pane : null) };
    return vm.runInNewContext(`(${pageChatPaneBox.toString()})(origin, '#talkjs-container')`, { window, document, origin: 'https://the-starters-3-0.webflow.io' });
  };
  const pane = { getBoundingClientRect: () => ({ left: 300, top: 84, width: 980, height: 816 }) };
  // Copied out of the vm realm, as CDP's returnByValue would.
  assert.deepEqual({ ...run('https://the-starters-3-0.webflow.io', true, pane) }, { x: 300, y: 124, width: 980, height: 816 });
  assert.equal(run('https://evil.example', true, pane), null);
  assert.equal(run('https://the-starters-3-0.webflow.io', false, pane), null);
  assert.equal(run('https://the-starters-3-0.webflow.io', true, null), null);
});

test('main --local-code --theme --screenshot checks both at setup and stops there without sessions', async (t) => {
  const sessionDir = await tempDir(t);
  const shots = join(await tempDir(t), 'shots');
  const { code, lines } = await runMain(['--local-code', '--theme', 'the-starters-3-0-qa', '--screenshot', shots], { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
  assert.equal(code, EXIT_CODES.setup);
  assert.deepEqual(lines, [
    'PASS setup: session folder',
    'FAIL setup: starter session: not signed in yet (run --sign-in starter)',
    'FAIL setup: brand session: not signed in yet (run --sign-in brand)',
    'FAIL setup: Chrome found: CHROME_PATH does not point to an executable Chrome',
    'PASS setup: local code files',
    'PASS setup: served messages.js uses theme the-starters-3-0-qa',
    'PASS setup: screenshot folder',
    'SUMMARY 4 passed, 3 failed',
  ]);
  // Nothing is made before the run gets that far, and no path is printed.
  assert.equal(existsSync(shots), false);
  assert.equal(lines.some((line) => line.includes(shots)), false);

  const inGit = await runMain(['--screenshot', join(LOCAL_CODE_DIR, 'shots')], { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
  assert.equal(inGit.code, EXIT_CODES.setup);
  assert.ok(inGit.lines.includes('FAIL setup: screenshot folder: the folder is inside a git work tree; pick one outside git'));
  assert.equal(existsSync(join(LOCAL_CODE_DIR, 'shots')), false);
});

test('parseArgs: --screenshot-height goes with --screenshot only, once, a whole number from 600 to 2400', () => {
  assert.deepEqual(SCREENSHOT_HEIGHT_RANGE, { min: 600, max: 2400 });
  assert.deepEqual(parseArgs(['--screenshot', '/tmp/shots', '--screenshot-height', '1400']), { mode: 'full', screenshotDir: '/tmp/shots', screenshotHeight: 1400 });
  assert.deepEqual(parseArgs(['--local-code', '--call-request-row', '--screenshot=/tmp/shots', '--screenshot-height=600']), { mode: 'call-request-row', localCode: true, screenshotDir: '/tmp/shots', screenshotHeight: 600 });
  assert.deepEqual(parseArgs(['--screenshot-height', '2400', '--screenshot', '/tmp/shots']), { mode: 'full', screenshotDir: '/tmp/shots', screenshotHeight: 2400 });
  // Absent: exactly the old result, so the old 1280 x 900 capture.
  assert.deepEqual(parseArgs(['--screenshot', '/tmp/shots']), { mode: 'full', screenshotDir: '/tmp/shots' });

  assert.throws(() => parseArgs(['--screenshot-height', '1400']), /use --screenshot-height only with --screenshot/);
  assert.throws(() => parseArgs(['--local-code', '--screenshot-height', '1400']), /use --screenshot-height only with --screenshot/);
  assert.throws(() => parseArgs(['--screenshot', '/a', '--screenshot-height', '1400', '--screenshot-height', '1500']), /use --screenshot-height once/);
  assert.throws(() => parseArgs(['--screenshot', '/a', '--screenshot-height']), /--screenshot-height needs a value/);
  assert.throws(() => parseArgs(['--screenshot', '/a', '--screenshot-height', '-900']), /--screenshot-height needs a value/);
  const range = '--screenshot-height takes a whole number of pixels from 600 to 2400';
  for (const bad of ['599', '2401', '0', '1400.5', '1e3', '1400px', ' 1400', 'tall', '00000600000']) {
    assert.throws(() => parseArgs(['--screenshot', '/a', '--screenshot-height', bad]), (error) => error.message === range, bad);
  }
  // A height never selects a sending mode, and the send modes still refuse --screenshot.
  assert.throws(() => parseArgs(['--send-suggested-request', '--screenshot', '/a', '--screenshot-height', '1400']), /use --screenshot only with/);
});

test('--screenshot-height sets the tab height; without it the tab stays 1280 x 900', () => {
  assert.deepEqual(screenshotViewport(), { width: 1280, height: 900 });
  assert.deepEqual(screenshotViewport(null), { width: 1280, height: 900 });
  assert.deepEqual(screenshotViewport(1400), { width: 1280, height: 1400 });
});

test('--screenshot-height stretches the fixed-height chat pane to the bottom of the tab, in the staging top frame only', () => {
  // The Messages page sizes #talkjs-container at a fixed 45rem (720 px), so a
  // taller tab alone gives TalkJS no more room; the checker sets its height.
  const run = ({ origin = 'https://the-starters-3-0.webflow.io', isTop = true, top = 96, height = 720, viewport = 1400, missing = false } = {}) => {
    const set = {};
    let scrolledTo = null;
    const pane = {
      style: { setProperty: (name, value, priority) => { set[name] = [value, priority]; } },
      getBoundingClientRect: () => ({ left: 0, top, width: 1280, height: set.height ? Number.parseInt(set.height[0], 10) : height }),
    };
    const window = { location: { origin }, scrollX: 0, scrollY: 0, scrollTo: (x, y) => { scrolledTo = [x, y]; } };
    window.top = isTop ? window : {};
    const document = { querySelector: (selector) => (selector === '#talkjs-container' && !missing ? pane : null) };
    const result = vm.runInNewContext(`(${pageStretchChatPane.toString()})(origin, '#talkjs-container', viewport)`, { window, document, origin: 'https://the-starters-3-0.webflow.io', viewport });
    return { result, set, scrolledTo };
  };
  const stretched = run();
  assert.equal(stretched.result, 1304);
  assert.deepEqual(stretched.set.height, ['1304px', 'important']);
  assert.deepEqual(stretched.scrolledTo, [0, 0]);
  // Never shorter than it already is.
  assert.equal(run({ viewport: 700 }).result, 720);
  // Refused off staging, in a frame, with no pane, or with no height.
  for (const options of [{ origin: 'https://evil.example' }, { isTop: false }, { missing: true }, { viewport: 0 }]) {
    const refused = run(options);
    assert.equal(refused.result, null, JSON.stringify(options));
    assert.deepEqual(refused.set, {});
  }
});

test('the screenshot line names the stretched pane height only when the pane was stretched', () => {
  assert.equal(formatLine(evaluateScreenshot('brand', { file: 'brand-chat.20261218-101507.png', paneHeight: 1304 })), 'PASS brand: chat pane screenshot saved (brand-chat.20261218-101507.png, pane 1304 px)');
  assert.equal(formatLine(evaluateScreenshot('brand', { file: 'brand-chat.20261218-101507.png' })), 'PASS brand: chat pane screenshot saved (brand-chat.20261218-101507.png)');
});

test('main --screenshot --screenshot-height checks the folder at setup and stops there without sessions', async (t) => {
  const sessionDir = await tempDir(t);
  const shots = join(await tempDir(t), 'shots');
  const { code, lines } = await runMain(['--screenshot', shots, '--screenshot-height', '1400'], { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
  assert.equal(code, EXIT_CODES.setup);
  assert.ok(lines.includes('PASS setup: screenshot folder'));
  assert.equal(existsSync(shots), false);
  const bad = await runMain(['--screenshot', shots, '--screenshot-height', '5000'], { [SESSION_DIR_ENV]: sessionDir, CHROME_PATH: NO_CHROME });
  assert.equal(bad.code, EXIT_CODES.setup);
  assert.equal(bad.lines[0], 'FAIL arguments: --screenshot-height takes a whole number of pixels from 600 to 2400');
});

// --- Card buttons (--card-buttons), US-006 -----------------------------------

test('parseArgs: --card-buttons is its own mode, by exact flag only, with --local-code and --theme', () => {
  assert.deepEqual(parseArgs(['--card-buttons']), { mode: 'card-buttons' });
  assert.deepEqual(parseArgs(['--local-code', '--card-buttons']), { mode: 'card-buttons', localCode: true });
  assert.deepEqual(parseArgs(['--card-buttons', '--local-code', '--theme', 'the-starters-3-0-qa']), { mode: 'card-buttons', localCode: true, theme: 'the-starters-3-0-qa' });
  for (const other of ['--call-request-row', '--send-suggested-request', '--send-test-card', '--seed-thursday-5pm', '--read-time', '--smoke', '--canary-only', '--sign-in', '--forget-sessions']) {
    assert.throws(() => parseArgs(['--card-buttons', other]), /use only one of .*--card-buttons/, other);
  }
  assert.throws(() => parseArgs(['--card-buttons=yes']), (error) => error.message === 'unknown argument');
  assert.throws(() => parseArgs(['--card-button']), /unknown argument --card-button$/);
  // It never selects a mode that sends.
  for (const sending of ['send-test-card', 'seed-thursday-5pm', 'send-suggested-request']) {
    assert.notEqual(parseArgs(['--card-buttons']).mode, sending);
    assert.notEqual(parseArgs(['--local-code', '--card-buttons']).mode, sending);
  }
});

test('the watchdog gives --card-buttons two extra minutes', () => {
  assert.equal(runTimeoutMs({ mode: 'card-buttons' }), 8 * 60 * 1000);
  assert.equal(runTimeoutMs({ mode: 'card-buttons', localCode: true }), 8 * 60 * 1000);
});

// A DevTools DOM tree (DOM.getDocument, depth -1, pierce true): message rows
// with cards inside, behind a shadow root and in a nested frame document,
// and nodes that only look alike.
let nextNodeId = 1;
const el = (name, className, children = [], extra = {}) => ({
  nodeId: nextNodeId++, nodeType: 1, nodeName: name.toUpperCase(),
  attributes: className === null ? [] : ['data-x', '1', 'class', className], children, ...extra,
});
const text = () => ({ nodeId: nextNodeId++, nodeType: 3, nodeName: '#text', nodeValue: 'Book this call' });
const shadow = (children, type = 'closed') => ({ nodeId: nextNodeId++, nodeType: 11, nodeName: '#document-fragment', shadowRootType: type, children });
const cardNode = (buttons) => el('div', 'call-card dead', [
  el('span', 'call-lab', [text()]),
  ...(buttons ? [el('div', 'call-actions', [el('button', 'call-book', [text()]), el('button', 'call-decline', [text()])])] : []),
]);
const row = (child) => el('div', 'message-row by-other', [el('div', 'bubble', [child])]);

test('cardsInDomTree finds the cards and their two buttons in document order, with TalkJS\'s scoped classes, through shadow roots and frames', () => {
  const first = cardNode(true);
  const second = cardNode(false);
  const third = cardNode(true);
  const root = { nodeId: nextNodeId++, nodeType: 9, nodeName: '#document', children: [el('html', null, [el('body', null, [
    el('t-chat', null, [], { shadowRoots: [shadow([row(first), row(el('p', 'text', [text()])), row(second)])] }),
    el('iframe', null, [], { contentDocument: { nodeId: nextNodeId++, nodeType: 9, nodeName: '#document', children: [el('div', null, [row(third)])] } }),
    // Look-alikes: a class that merely contains the word, a non-button with
    // the button's class, and a button outside any card.
    el('div', 'call-card-wrapper', [el('a', 'call-book', [text()])]),
    el('button', 'call-book', [text()]),
  ])])] };
  const found = cardsInDomTree(root);
  assert.equal(found.rows, 4);
  assert.deepEqual(found.cards.map((card) => card.nodeId), [first.nodeId, second.nodeId, third.nodeId]);
  assert.deepEqual(found.cards.map((card) => [Boolean(card.book), Boolean(card.decline)]), [[true, true], [false, false], [true, true]]);
  // The button node ids are the card's own buttons.
  const actions = first.children[1];
  assert.deepEqual([found.cards[0].book, found.cards[0].decline], [actions.children[0].nodeId, actions.children[1].nodeId]);
  // Open shadow roots too, and a button inside its own shadow root.
  const inner = el('div', 'call-card', [el('x-btn', null, [], { shadowRoots: [shadow([el('button', 'x call-book', [])], 'open')] })]);
  const openTree = el('div', null, [], { shadowRoots: [shadow([inner], 'open')] });
  assert.deepEqual(cardsInDomTree(openTree).cards.map((card) => [card.nodeId, Boolean(card.book), Boolean(card.decline)]), [[inner.nodeId, true, false]]);
  // As TalkJS draws them: classes scoped by component (UserMessage__call-card).
  const scoped = el('div', 'UserMessage__call-card UserMessage__dead', [el('div', 'UserMessage__call-actions', [
    el('button', 'UserMessage__call-book', [text()]), el('button', 'UserMessage__call-decline', [text()]),
  ])]);
  const scopedTree = el('div', 'UserMessage__message-row UserMessage__by-other', [scoped, el('div', 'UserMessage__call-card-x'), el('div', 'call-cardholder')]);
  const fromTalkJs = cardsInDomTree(scopedTree);
  assert.equal(fromTalkJs.rows, 1);
  assert.deepEqual(fromTalkJs.cards.map((card) => [card.nodeId, card.book, card.decline]), [[scoped.nodeId, scoped.children[0].children[0].nodeId, scoped.children[0].children[1].nodeId]]);
  // A theme without the card: rows only.
  assert.deepEqual(cardsInDomTree(el('div', null, [row(el('p', 'text')), row(el('p', 'text'))])), { cards: [], rows: 2 });
  for (const empty of [null, undefined, {}, { nodeType: 9, children: 'x' }]) assert.deepEqual(cardsInDomTree(empty), { cards: [], rows: 0 });
  // Classes only: no text, no attribute values other than class, in the result.
  assert.equal(JSON.stringify(found).includes('Book this call'), false);
});

const BUTTONS_NOW = Date.parse('2026-12-18T12:00:00.000Z');
const later = (minutesFromNow) => new Date(BUTTONS_NOW + minutesFromNow * 60000).toISOString();
const starterCard = (requestId, status, closesIn) => ({ status, startUtc: later(closesIn + 120), closesUtc: later(closesIn), callType: '', createdAt: 0, requestId });

test('decideCardButtons pairs the drawn cards with the read cards from the newest end', () => {
  // Read newest first; drawn oldest first.
  const conversation = { ok: true, now: BUTTONS_NOW, cards: [starterCard('req_c', 'open', 60), starterCard('req_b', 'declined', 120), starterCard('req_a', 'open', -60)] };
  const decision = decideCardButtons(conversation, [{ book: true, decline: true }, { book: false, decline: false }, { book: true, decline: true }]);
  assert.equal(decision.problem, undefined);
  assert.deepEqual([decision.notOpen.domIndex, decision.notOpen.card.requestId], [0, 'req_a']);
  assert.deepEqual([decision.bookable.domIndex, decision.bookable.card.requestId], [2, 'req_c']);

  // TalkJS draws only the newest messages: fewer drawn than read.
  const fewer = decideCardButtons(conversation, [{ book: false, decline: false }, { book: true, decline: true }]);
  assert.deepEqual([fewer.notOpen, fewer.bookable.domIndex], [null, 1]);

  // An open card that closes within the lead is neither bookable nor not open.
  const soon = decideCardButtons({ ok: true, now: BUTTONS_NOW, cards: [starterCard('req_s', 'open', 5)] }, [{ book: true, decline: true }]);
  assert.deepEqual(soon, { notOpen: null, bookable: null });
  assert.equal(CARD_BUTTONS_LEAD_MS, 10 * 60 * 1000);
  const lead = decideCardButtons({ ok: true, now: BUTTONS_NOW, cards: [starterCard('req_s', 'open', 11)] }, [{ book: true, decline: true }]);
  assert.equal(lead.bookable.card.requestId, 'req_s');
  // Exactly at the close time counts as no longer open (the adapter's rule).
  assert.equal(decideCardButtons({ ok: true, now: BUTTONS_NOW, cards: [starterCard('req_x', 'open', 0)] }, [{ book: true, decline: true }]).notOpen.card.requestId, 'req_x');

  // Buttons that do not match the status mean the pairing is off.
  assert.deepEqual(decideCardButtons(conversation, [{ book: true, decline: true }, { book: true, decline: true }, { book: true, decline: true }]), { problem: 'the drawn cards do not line up with the conversation\'s cards' });
  assert.deepEqual(decideCardButtons({ ok: true, now: BUTTONS_NOW, cards: [] }, [{ book: true, decline: true }]), { notOpen: null, bookable: null });
  assert.deepEqual(decideCardButtons(conversation, []), { problem: 'no call request card is drawn in the chat' });
  assert.deepEqual(decideCardButtons(conversation, null), { problem: 'no call request card is drawn in the chat' });
  assert.deepEqual(decideCardButtons(null, [{ book: true }]), { problem: 'the conversation could not be read' });
  assert.deepEqual(decideCardButtons({ ok: false, reason: 'not_allowed' }, [{ book: true }]), { problem: 'the conversation could not be read (not_allowed)' });
  assert.deepEqual(decideCardButtons({ ok: false, reason: 'req_secret 1' }, [{ book: true }]), { problem: 'the conversation could not be read (an unknown reason)' });
});

test('a readable chat with message rows but no card says the theme in use has no card', () => {
  const stats = { conversationCards: 2, rows: 12, read: 5, documents: 5 };
  assert.equal(noCardDrawnReason(stats), 'the theme draws message rows but no call request card (conversation 2 Starter cards; 12 message rows drawn; 5 of 5 documents read)');
  assert.equal(noCardDrawnReason({ ...stats, rows: 0, read: 4 }), 'no call request card is drawn in the chat (conversation 2 Starter cards; 0 message rows drawn; 4 of 5 documents read)');
  assert.equal(noCardDrawnReason(), 'no call request card is drawn in the chat (conversation 0 Starter cards; 0 message rows drawn; 0 of 0 documents read)');
  for (const bad of [-1, 1.5, '3', null]) assert.equal(noCardDrawnReason({ rows: bad }).startsWith('no call request card is drawn'), true, String(bad));
  // It fits the printed line after "not decided: ".
  assert.ok(`not decided: ${noCardDrawnReason({ conversationCards: 999, rows: 99999, read: 99, documents: 99 })}`.length <= 200);
});

test('pageRowConversation with from: other reads the other member\'s cards, with their requestIds, on the Brand\'s page', async () => {
  const list = rowConversation(['ask', 'reply', { card: AGREED }, { card: OTHER_TIME, from: 'brand' }]);
  const other = await rowConversationPage(list, { memberId: BRAND_ID, from: 'other' }).run();
  assert.equal(other.ok, true);
  assert.deepEqual(other.cards.map((card) => [card.requestId, card.status, card.startUtc]), [['req_3', 'open', AGREED]]);
  // Without it, the page's own member's cards, and never a requestId.
  const own = await rowConversationPage(list, { memberId: BRAND_ID }).run();
  assert.deepEqual(own.cards.map((card) => [card.requestId, card.startUtc]), [[undefined, OTHER_TIME]]);
  assert.equal(JSON.stringify(own).includes('req_'), false);
  // Off staging it reads nothing.
  assert.deepEqual(await rowConversationPage(list, { memberId: BRAND_ID, from: 'other', origin: 'https://thestarters.com' }).run(), { ok: false, reason: 'off_staging' });

  // The read and the drawn chat decide which card to press.
  const chat = rowConversation([{ card: '2026-12-16T09:00:00.000Z', closesUtc: '2026-12-15T19:00:00.000Z' }, { card: AGREED, status: 'declined' }, { card: OTHER_TIME }]);
  const read = await rowConversationPage(chat, { memberId: BRAND_ID, from: 'other' }).run();
  const decision = decideCardButtons(read, [{ book: true, decline: true }, { book: false, decline: false }, { book: true, decline: true }]);
  assert.deepEqual([decision.notOpen.domIndex, decision.notOpen.card.requestId], [0, 'req_1']);
  assert.deepEqual([decision.bookable.domIndex, decision.bookable.card.requestId], [2, 'req_3']);
});

const NOT_OPEN_TEXT = adapterModule.REASONS.not_open;
const NOT_CONNECTED_TEXT = adapterModule.REASONS.backend_not_connected;

// What pageCardButtons returns on the Brand's page.
function buttonsValue({ last = null, note = '', checking = false, dialog = '', events = [], chooser = {}, counts = { book: 0, decline: 0 }, mode = 'client', role = 'brand', chooserAvailable = true } = {}) {
  return {
    onStaging: true,
    apiPresent: true,
    snapshot: { installed: true, role, mode, chooserAvailable, last, note, checking, dialog, counts },
    events,
    chooser: Object.fromEntries(CHOOSER_MODALS.map((name) => [name, chooser[name] === true])),
    notOpenText: NOT_OPEN_TEXT,
    notConnectedText: NOT_CONNECTED_TEXT,
  };
}
const bookEvent = (requestId, extra = {}) => ({ type: CARD_BOOK_EVENT, requestId, startUtc: true, callTypes: 2, defaultPrevented: false, ...extra });
const declineEvent = (requestId) => ({ type: CARD_DECLINE_EVENT, requestId, startUtc: true, callTypes: 2, defaultPrevented: false });

test('the card buttons are installed as a Brand on the Brand\'s page', () => {
  assert.equal(cardButtonsSettled(null), false);
  assert.equal(cardButtonsSettled({ snapshot: { installed: false } }), false);
  assert.equal(cardButtonsSettled(buttonsValue()), true);
  const name = CHECKS.cardButtonsInstalled;
  assert.deepEqual(evaluateCardButtonsInstalled(buttonsValue()), { ...pass(name), detail: 'client mode, Schedule a call on the page' });
  assert.deepEqual(evaluateCardButtonsInstalled(buttonsValue({ mode: 'server', chooserAvailable: false })), { ...pass(name), detail: 'server mode, Schedule a call missing' });
  assert.deepEqual(evaluateCardButtonsInstalled(null), fail(name, 'the page left the staging site'));
  assert.deepEqual(evaluateCardButtonsInstalled({ onStaging: false }), fail(name, 'the page left the staging site'));
  assert.deepEqual(evaluateCardButtonsInstalled({ onStaging: true, apiPresent: false, snapshot: null }), fail(name, 'the page has no card buttons (call-request-card-actions.js did not load)'));
  assert.deepEqual(evaluateCardButtonsInstalled({ ...buttonsValue(), snapshot: { installed: false } }), fail(name, 'the card buttons did not install'));
  assert.deepEqual(evaluateCardButtonsInstalled(buttonsValue({ role: 'starter' })), fail(name, 'the card buttons run as a Starter'));
  assert.deepEqual(evaluateCardButtonsInstalled(buttonsValue({ role: '' })), fail(name, 'the card buttons run as no role'));
});

test('e2e 3: Book this call on a card that is no longer open shows the note and nothing else', () => {
  const name = CHECKS.cardButtonsNotOpen;
  const before = buttonsValue();
  const pressed = { last: { action: 'book', result: 'not_open', handled: false }, note: NOT_OPEN_TEXT, counts: { book: 1, decline: 0 } };
  assert.deepEqual(evaluateCardButtonsNotOpen(before, buttonsValue(pressed)), pass(name));
  assert.equal(NOT_OPEN_TEXT, 'This call request is no longer open.');
  const cases = [
    [null, 'the card buttons could not be read after the press'],
    [buttonsValue(), 'the press did not reach the card buttons'],
    [buttonsValue({ ...pressed, last: { action: 'decline', result: 'not_open', handled: false } }), 'the press did not reach the card buttons'],
    [buttonsValue({ ...pressed, last: { action: 'book', result: 'ok', handled: false } }), 'the adapter answered ok, not not_open'],
    [buttonsValue({ ...pressed, last: { action: 'book', result: 'This call', handled: false } }), 'the adapter answered an unknown reason, not not_open'],
    [buttonsValue({ ...pressed, last: { action: 'book', result: 'invalid', handled: false, field: 'custom', custom: 'present' } }), 'the adapter answered invalid (custom, card data not readable), not not_open'],
    [buttonsValue({ ...pressed, last: { action: 'book', result: 'invalid', handled: false, field: 'custom', custom: 'missing' } }), 'the adapter answered invalid (custom, card data missing from the event), not not_open'],
    [buttonsValue({ ...pressed, last: { action: 'book', result: 'invalid', handled: false, field: 'conversationId' } }), 'the adapter answered invalid (conversationId), not not_open'],
    [buttonsValue({ ...pressed, last: { action: 'book', result: 'invalid', handled: false, field: 'req_1' } }), 'the adapter answered invalid, not not_open'],
    [buttonsValue({ ...pressed, note: '' }), 'the not-open note did not show'],
    [buttonsValue({ ...pressed, note: NOT_CONNECTED_TEXT }), 'the not-open note did not show'],
    [buttonsValue({ ...pressed, events: [bookEvent('req_a')] }), 'a book event was raised'],
    [buttonsValue({ ...pressed, chooser: { 'popup-booking-main': true } }), 'the Schedule a call chooser opened'],
    [buttonsValue({ ...pressed, chooser: { 'popup-booking': true } }), 'the Schedule a call chooser opened'],
    [buttonsValue({ ...pressed, dialog: 'decline' }), 'a dialog opened'],
  ];
  for (const [after, reason] of cases) assert.deepEqual(evaluateCardButtonsNotOpen(before, after), fail(name, reason), reason);
});

test('e2e 1 and 2 need an open card: "not decided" names the card they need, with no ids', () => {
  const found = evaluateCardButtonsOpenCard({ notOpen: null, bookable: { domIndex: 2, card: starterCard('req_c', 'open', 60) } });
  assert.deepEqual(found, pass('brand: an open, bookable card from the Starter: found'));
  const need = 'e2e 1 and 2 need one fresh open call request card from the test Starter in the shared chat (one --send-test-card run, owner\'s go, sends one)';
  const none = evaluateCardButtonsOpenCard({ notOpen: { domIndex: 0, card: starterCard('req_a', 'open', -60) }, bookable: null });
  assert.deepEqual(none, fail('brand: an open, bookable card from the Starter: not decided', `no open card from the test Starter whose booking stays open 10 minutes or more; ${need}`));
  assert.deepEqual(evaluateCardButtonsOpenCard({ problem: 'no call request card is drawn in the chat' }), fail(CHECKS.cardButtonsOpenCard(false), `no call request card is drawn in the chat; ${need}`));
  assert.deepEqual(evaluateCardButtonsOpenCard(null).ok, false);
  for (const result of [found, none]) assert.equal(formatLine(result).includes('req_'), false);
});

test('e2e 1: Book this call raises one book event for the pressed card', () => {
  const name = CHECKS.cardButtonsBookEvent;
  const before = buttonsValue({ events: [bookEvent('req_a')] });
  assert.deepEqual(evaluateCardButtonsBookEvent(before, buttonsValue({ events: [bookEvent('req_a'), bookEvent('req_c')] }), 'req_c'), { ...pass(name), detail: '2 call type(s)' });
  // A decline event is not a book event.
  assert.deepEqual(evaluateCardButtonsBookEvent(before, buttonsValue({ events: [bookEvent('req_a'), declineEvent('req_c')] }), 'req_c'), fail(name, 'no book event was raised'));
  const cases = [
    [buttonsValue({ events: [bookEvent('req_a')] }), 'req_c', 'no book event was raised'],
    [null, 'req_c', 'no book event was raised'],
    [buttonsValue({ events: [bookEvent('req_a'), bookEvent('req_c'), bookEvent('req_c')] }), 'req_c', '2 book events were raised for one press'],
    [buttonsValue({ events: [bookEvent('req_a'), bookEvent('req_b')] }), 'req_c', 'the event names another card'],
    [buttonsValue({ events: [bookEvent('req_a'), bookEvent('req_c')] }), '', 'the event names another card'],
    [buttonsValue({ events: [bookEvent('req_a'), bookEvent('req_c', { startUtc: false })] }), 'req_c', 'the event has no start time'],
    [buttonsValue({ events: [bookEvent('req_a'), bookEvent('req_c', { callTypes: 0 })] }), 'req_c', 'the event has no call types'],
  ];
  for (const [after, requestId, reason] of cases) assert.deepEqual(evaluateCardButtonsBookEvent(before, after, requestId), fail(name, reason), reason);
  // Never the requestId in what is printed.
  for (const [after, requestId] of cases) assert.equal(formatLine(evaluateCardButtonsBookEvent(before, after, requestId)).includes('req_'), false);
});

test('e2e 1: the chooser opened, showed on the page and was closed again', () => {
  const name = CHECKS.cardButtonsChooser;
  const opened = { last: { action: 'book', result: 'ok', handled: false, chooser: 'opened' }, chooser: { 'popup-booking-main': true } };
  const closed = { ok: true, stillOpen: false };
  assert.deepEqual(evaluateCardButtonsChooser(buttonsValue(opened), closed), pass(name));
  // One call type goes straight to the scheduler.
  assert.deepEqual(evaluateCardButtonsChooser(buttonsValue({ ...opened, chooser: { 'popup-booking': true } }), closed), pass(name));
  const cases = [
    [null, closed, 'the press did not reach the card buttons'],
    [buttonsValue({ ...opened, last: { action: 'book', result: 'ok', handled: true, chooser: 'not-needed' } }), closed, 'a booking flow took the event, so the chooser was not needed'],
    [buttonsValue({ ...opened, last: { action: 'book', result: 'ok', handled: false, chooser: 'unavailable' }, note: 'Booking couldn’t open for this Starter right now.' }), closed, 'the chooser did not open: Booking couldn’t open for this Starter right now.'],
    [buttonsValue({ ...opened, last: { action: 'book', result: 'not_open', handled: false } }), closed, 'the chooser did not open'],
    [buttonsValue({ ...opened, chooser: {} }), closed, 'the module says it opened, but no booking modal is open on the page'],
    [buttonsValue(opened), null, 'the chooser could not be closed again'],
    [buttonsValue(opened), { ok: false, reason: 'no_modals' }, 'the chooser could not be closed again'],
    [buttonsValue(opened), { ok: true, stillOpen: true }, 'the chooser is still open after closing it'],
  ];
  for (const [after, close, reason] of cases) assert.deepEqual(evaluateCardButtonsChooser(after, close), fail(name, reason), reason);
  // The page's Schedule a call button says why the chooser stayed shut.
  const shut = buttonsValue({ ...opened, last: { action: 'book', result: 'ok', handled: false, chooser: 'unavailable' }, note: 'Booking couldn’t open for this Starter right now.' });
  const said = 'the chooser did not open: Booking couldn’t open for this Starter right now.';
  const why = [
    [{ shown: true, greyed: true }, `${said} (Schedule a call is greyed: the test Starter takes no calls, so there is nothing to book)`],
    [{ shown: false, greyed: false }, `${said} (Schedule a call is hidden: the test Starter's call availability could not be confirmed)`],
    [{ shown: true, greyed: false }, said],
  ];
  for (const [schedule, reason] of why) assert.deepEqual(evaluateCardButtonsChooser({ ...shut, schedule }, closed), fail(name, reason), reason);
});

test('an early Book: only "Checking availability" shows while it loads, then the chooser opens and is closed again', () => {
  const name = CHECKS.cardButtonsEarlyBook;
  const loading = { shown: false, greyed: false };
  const at = (book, overrides) => {
    const value = buttonsValue(overrides);
    return { ...value, schedule: loading, snapshot: { ...value.snapshot, counts: { ...value.snapshot.counts, book } } };
  };
  const before = at(0, {});
  const waiting = at(1, { checking: true });
  const opened = { last: { action: 'book', result: 'ok', handled: false, chooser: 'opened' }, chooser: { 'popup-booking-main': true } };
  const closed = { ok: true, stillOpen: false };
  assert.deepEqual(evaluateCardButtonsEarlyBook(before, waiting, at(1, opened), closed), pass(name));
  const note = 'Booking couldn’t open for this Starter right now.';
  const cases = [
    [null, waiting, at(1, opened), closed, 'not decided: availability had already loaded before the press'],
    [{ ...before, schedule: { shown: true, greyed: false } }, waiting, at(1, opened), closed, 'not decided: availability had already loaded before the press'],
    [before, null, at(1, opened), closed, 'the press did not reach the card buttons'],
    [before, at(0, {}), at(1, opened), closed, 'the press did not reach the card buttons'],
    // What JP saw: the note at once, for a Starter who is bookable.
    [before, at(1, { note }), at(1, opened), closed, `a note showed while availability was still loading: ${note}`],
    [before, at(1, { chooser: { 'popup-booking': true } }), at(1, opened), closed, 'the chooser opened before availability had loaded'],
    [before, at(1, {}), at(1, opened), closed, 'the press looked dead: no "Checking availability" while it waited'],
    [before, waiting, at(1, { ...opened, chooser: {} }), closed, 'the module says it opened, but no booking modal is open on the page'],
    [before, waiting, at(1, opened), { ok: true, stillOpen: true }, 'the chooser is still open after closing it'],
  ];
  for (const [b, w, a, c, reason] of cases) assert.deepEqual(evaluateCardButtonsEarlyBook(b, w, a, c), fail(name, reason), reason);
});

test('a stuck Book: it gives up with a note, a late answer opens nothing, and the next press opens the chooser', () => {
  const name = CHECKS.cardButtonsStuckBook;
  const at = (book, overrides) => buttonsValue({ ...overrides, counts: { book, decline: 0 } });
  const unavailable = { last: { action: 'book', result: 'ok', handled: false, chooser: 'unavailable' }, note: 'Booking couldn’t open for this Starter right now.' };
  const opened = { last: { action: 'book', result: 'ok', handled: false, chooser: 'opened' }, chooser: { 'popup-booking-main': true } };
  const good = {
    before: at(1, {}), waiting: at(2, { checking: true }), gaveUp: at(2, unavailable), late: at(2, unavailable),
    after: at(3, opened), closed: { ok: true, stillOpen: false },
  };
  assert.deepEqual(evaluateCardButtonsStuckBook(good), pass(name));
  const cases = [
    [{ before: null }, 'the card buttons could not be read before the press'],
    [{ waiting: null }, 'the press did not reach the card buttons'],
    [{ waiting: at(1, {}) }, 'the press did not reach the card buttons'],
    [{ waiting: at(2, {}) }, 'the press looked dead: no "Checking availability" while it waited'],
    [{ waiting: at(2, { checking: true, chooser: { 'popup-booking': true } }) }, 'the chooser opened before the recheck had answered'],
    // What JP saw in the code: no note, no chooser, for as long as it hangs.
    [{ gaveUp: at(2, { checking: true }) }, 'Book never gave up on the hung recheck'],
    [{ gaveUp: null }, 'Book never gave up on the hung recheck'],
    [{ gaveUp: at(2, { ...unavailable, checking: true }) }, '"Checking availability" stayed after Book gave up'],
    [{ late: at(2, opened) }, 'the late answer opened the chooser by itself'],
    [{ after: at(2, opened) }, 'the next press did nothing'],
    [{ after: at(3, unavailable) }, 'the next press: the chooser did not open: Booking couldn’t open for this Starter right now.'],
    [{ closed: { ok: true, stillOpen: true } }, 'the next press: the chooser is still open after closing it'],
  ];
  for (const [change, reason] of cases) assert.deepEqual(evaluateCardButtonsStuckBook({ ...good, ...change }), fail(name, reason), reason);
  assert.equal(evaluateCardButtonsStuckBook().ok, false);
});

test('the early Book check holds the same availability read messages-calls.js makes', () => {
  const source = readFileSync(new URL('../v3/messages-calls.js', import.meta.url), 'utf8');
  assert.ok(source.includes(`const PUBLIC_CALLS = '${AVAILABILITY_READ_URL}'`));
});

test('e2e 2: Decline asks first, then calls adapter.decline once; client mode shows the goes-live note', () => {
  const name = CHECKS.cardButtonsDecline;
  const before = buttonsValue();
  const asked = buttonsValue({ dialog: 'decline' });
  const done = { last: { action: 'decline', result: 'backend_not_connected', handled: false }, note: NOT_CONNECTED_TEXT, events: [declineEvent('req_c')] };
  assert.deepEqual(evaluateCardButtonsDecline(asked, buttonsValue(done), before, 'req_c'), { ...pass(name), detail: 'client mode, nothing written' });
  assert.equal(NOT_CONNECTED_TEXT, 'This goes live when the booking backend is connected.');
  // Another listener taking the decline over may have declined for real.
  assert.deepEqual(evaluateCardButtonsDecline(asked, buttonsValue({ ...done, last: { action: 'decline', result: 'ok', handled: true }, note: '' }), before, 'req_c'), fail(name, 'another listener took the decline over, which this check must never let happen'));
  const cases = [
    [buttonsValue(), buttonsValue(done), 'Decline did not ask first'],
    [null, buttonsValue(done), 'Decline did not ask first'],
    [buttonsValue({ dialog: 'decline', events: [declineEvent('req_c')] }), buttonsValue(done), 'a decline event was raised before the confirm'],
    [asked, null, 'the confirm did not reach adapter.decline'],
    [asked, buttonsValue({ ...done, last: { action: 'book', result: 'not_open', handled: false } }), 'the confirm did not reach adapter.decline'],
    [asked, buttonsValue({ ...done, events: [] }), 'adapter.decline did not raise one decline event for the card'],
    [asked, buttonsValue({ ...done, events: [declineEvent('req_c'), declineEvent('req_c')] }), 'adapter.decline did not raise one decline event for the card'],
    [asked, buttonsValue({ ...done, events: [declineEvent('req_b')] }), 'adapter.decline did not raise one decline event for the card'],
    [asked, buttonsValue({ ...done, last: { action: 'decline', result: 'ok', handled: false } }), 'the adapter answered ok, not backend_not_connected'],
    [asked, buttonsValue({ ...done, note: '' }), 'the goes-live note did not show'],
    [asked, buttonsValue({ ...done, dialog: 'decline' }), 'the dialog stayed open'],
  ];
  for (const [ask, after, reason] of cases) assert.deepEqual(evaluateCardButtonsDecline(ask, after, before, 'req_c'), fail(name, reason), reason);
});

test('e2e 2 presses Decline only when the checker\'s recorder is the one decline listener on the page', () => {
  assert.deepEqual(declineListenersGuard(1), { ok: true });
  assert.deepEqual(declineListenersGuard(2), { ok: false, reason: 'not run: 1 other listener(s) on the decline event could take the decline over for real; this check never declines for real' });
  assert.deepEqual(declineListenersGuard(0), { ok: false, reason: 'not run: the checker\'s own decline recorder is missing' });
  // Unreadable fails closed.
  for (const unknown of [null, undefined, -1, 1.5, '1', NaN]) {
    assert.deepEqual(declineListenersGuard(unknown), { ok: false, reason: 'not run: the page\'s decline listeners could not be read, so the confirm could reach another flow' }, String(unknown));
  }
});

// A stand-in Brand page for the four --card-buttons page functions.
function brandButtonsPage({ origin = STAGING_ORIGIN, inFrame = false, api = undefined, modals = {}, closes = true, confirm = 'present', schedule = 'none' } = {}) {
  const listeners = {};
  const closed = [];
  const resets = [];
  const clicks = [];
  const popup = { popup: true };
  // The page's Schedule a call button: none, shown, greyed or hidden.
  const scheduleButton = { getAttribute: (name) => (name === 'aria-disabled' && schedule === 'greyed' ? 'true' : null) };
  const scheduleWrapper = schedule === 'none' ? null : {
    hasAttribute: (name) => name === 'data-messages-call-hidden' && schedule === 'hidden',
    querySelector: (selector) => (selector === '[data-messages-call-trigger] button' ? scheduleButton : null),
  };
  const list = {};
  for (const [modal, open] of Object.entries(modals)) {
    list[modal] = { el: { open }, close() { closed.push(modal); if (closes) this.el.open = false; } };
  }
  const target = confirm === 'missing' ? null : { disabled: confirm === 'disabled', click: () => clicks.push('confirm') };
  const sandbox = {
    location: { origin },
    addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
    lumos: { modal: { list } },
    StartersBookingSurfaceLifecycle: { reset: (element) => resets.push(element === popup) },
    StartersCallRequestAdapter: adapterModule,
    document: {
      querySelector(selector) {
        if (selector === '[popup-booking]') return popup;
        if (selector === '[booking-button-wrapper]') return scheduleWrapper;
        if (selector === '[data-starters-call-request-actions] [data-starters-call-request-decline-confirm]') return target;
        return null;
      },
    },
  };
  if (api !== undefined) sandbox.StartersCallRequestCardActions = api;
  sandbox.window = sandbox;
  sandbox.top = inFrame ? {} : sandbox;
  vm.createContext(sandbox);
  const call = (fn, ...args) => plain(vm.runInContext(`(${fn.toString()})`, sandbox)(...args));
  const fire = (type, detail) => {
    const event = { type, detail, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const listener of listeners[type] || []) listener(event);
    return event;
  };
  return { sandbox, listeners, closed, resets, clicks, call, fire };
}

test('pageCardButtonsListen records the two events once per page, id-light, and never takes them over', () => {
  const page = brandButtonsPage();
  const types = [CARD_BOOK_EVENT, CARD_DECLINE_EVENT];
  assert.deepEqual(page.call(pageCardButtonsListen, STAGING_ORIGIN, CARD_EVENTS_KEY, types), { ok: true });
  assert.deepEqual(page.call(pageCardButtonsListen, STAGING_ORIGIN, CARD_EVENTS_KEY, types), { ok: true });
  assert.deepEqual(Object.keys(page.listeners).sort(), [...types].sort());
  for (const type of types) assert.equal(page.listeners[type].length, 1, type);
  const event = page.fire(CARD_BOOK_EVENT, { requestId: 'req_c', startUtc: '2026-12-19T15:00:00.000Z', callTypes: ['free', 'paid'], conversationId: CONVERSATION_ID, messageId: 'msg_9', mode: 'client' });
  assert.equal(event.defaultPrevented, false);
  page.fire(CARD_DECLINE_EVENT, { requestId: 'req_c' });
  const record = plain(page.sandbox[CARD_EVENTS_KEY]);
  assert.deepEqual(record, [
    { type: CARD_BOOK_EVENT, requestId: 'req_c', startUtc: true, callTypes: 2, defaultPrevented: false },
    { type: CARD_DECLINE_EVENT, requestId: 'req_c', startUtc: false, callTypes: 0, defaultPrevented: false },
  ]);
  assert.equal(JSON.stringify(record).includes(CONVERSATION_ID), false);
  assert.equal(Object.keys(page.sandbox).includes(CARD_EVENTS_KEY), false, 'not enumerable');
  for (const options of [{ origin: 'https://thestarters.com' }, { inFrame: true }]) {
    const off = brandButtonsPage(options);
    assert.deepEqual(off.call(pageCardButtonsListen, STAGING_ORIGIN, CARD_EVENTS_KEY, types), { ok: false, reason: 'off_staging' });
    assert.deepEqual(off.listeners, {});
  }
});

test('pageCardButtons reads the module\'s snapshot, the recorded events, the open booking modals and the adapter\'s two texts', () => {
  const snapshot = { installed: true, role: 'brand', mode: 'client', chooserAvailable: true, last: null, note: '', dialog: '', counts: { book: 0, decline: 0 } };
  const page = brandButtonsPage({ api: { snapshot: () => snapshot }, modals: { 'popup-booking-main': true, 'popup-booking': false } });
  page.call(pageCardButtonsListen, STAGING_ORIGIN, CARD_EVENTS_KEY, [CARD_BOOK_EVENT]);
  page.fire(CARD_BOOK_EVENT, { requestId: 'req_c', startUtc: 'x', callTypes: ['free'] });
  assert.deepEqual(page.call(pageCardButtons, STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS), {
    onStaging: true,
    apiPresent: true,
    snapshot,
    events: [{ type: CARD_BOOK_EVENT, requestId: 'req_c', startUtc: true, callTypes: 1, defaultPrevented: false }],
    chooser: { 'popup-booking-main': true, 'popup-booking': false, 'popup-stripe-card': false },
    schedule: { shown: false, greyed: false },
    notOpenText: NOT_OPEN_TEXT,
    notConnectedText: NOT_CONNECTED_TEXT,
  });
  // The Schedule a call button's state, read the way messages-calls.js sets it.
  const scheduleOf = (schedule) => brandButtonsPage({ schedule }).call(pageCardButtons, STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS).schedule;
  assert.deepEqual(scheduleOf('shown'), { shown: true, greyed: false });
  assert.deepEqual(scheduleOf('greyed'), { shown: true, greyed: true });
  assert.deepEqual(scheduleOf('hidden'), { shown: false, greyed: false });
  const missing = brandButtonsPage().call(pageCardButtons, STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS);
  assert.deepEqual([missing.apiPresent, missing.snapshot, missing.events], [false, null, []]);
  const throwing = brandButtonsPage({ api: { snapshot() { throw new Error('boom'); } } }).call(pageCardButtons, STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS);
  assert.deepEqual([throwing.apiPresent, throwing.snapshot], [true, null]);
  assert.deepEqual(brandButtonsPage({ origin: 'https://thestarters.com' }).call(pageCardButtons, STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS), { onStaging: false });
  assert.deepEqual(brandButtonsPage({ inFrame: true }).call(pageCardButtons, STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS), { onStaging: false });
});

test('pageCloseChooser closes only the open booking modals, the way messages-calls.js does, and says if one stayed open', () => {
  const page = brandButtonsPage({ modals: { 'popup-booking-main': true, 'popup-booking': true, 'popup-stripe-card': false } });
  assert.deepEqual(page.call(pageCloseChooser, STAGING_ORIGIN, CHOOSER_MODALS), { ok: true, stillOpen: false });
  assert.deepEqual(page.closed, ['popup-booking-main', 'popup-booking']);
  assert.deepEqual(page.resets, [true]);
  const stuck = brandButtonsPage({ modals: { 'popup-booking-main': true }, closes: false });
  assert.deepEqual(stuck.call(pageCloseChooser, STAGING_ORIGIN, CHOOSER_MODALS), { ok: true, stillOpen: true });
  const none = brandButtonsPage();
  none.sandbox.lumos = undefined;
  assert.deepEqual(none.call(pageCloseChooser, STAGING_ORIGIN, CHOOSER_MODALS), { ok: false, reason: 'no_modals' });
  const off = brandButtonsPage({ origin: 'https://thestarters.com', modals: { 'popup-booking-main': true } });
  assert.deepEqual(off.call(pageCloseChooser, STAGING_ORIGIN, CHOOSER_MODALS), { ok: false, reason: 'off_staging' });
  assert.deepEqual(off.closed, []);
  // The checker reads the same three modals messages-calls.js opens.
  assert.deepEqual([...CHOOSER_MODALS], ['popup-booking-main', 'popup-booking', 'popup-stripe-card']);
  const callsSource = readFileSync(new URL('../v3/messages-calls.js', import.meta.url), 'utf8');
  for (const modal of CHOOSER_MODALS.slice(0, 2)) assert.ok(callsSource.includes(modal), modal);
});

test('pageDeclineConfirm presses the card buttons\' own confirm once per page', () => {
  const page = brandButtonsPage();
  assert.deepEqual(page.call(pageDeclineConfirm, STAGING_ORIGIN, DECLINE_CONFIRM_KEY), { ok: true });
  assert.deepEqual(page.call(pageDeclineConfirm, STAGING_ORIGIN, DECLINE_CONFIRM_KEY), { ok: false, reason: 'already_confirmed' });
  assert.deepEqual(page.clicks, ['confirm']);
  const disabled = brandButtonsPage({ confirm: 'disabled' });
  assert.deepEqual(disabled.call(pageDeclineConfirm, STAGING_ORIGIN, DECLINE_CONFIRM_KEY), { ok: false, reason: 'disabled' });
  assert.deepEqual(disabled.clicks, []);
  assert.deepEqual(brandButtonsPage({ confirm: 'missing' }).call(pageDeclineConfirm, STAGING_ORIGIN, DECLINE_CONFIRM_KEY), { ok: false, reason: 'missing' });
  for (const options of [{ origin: 'https://thestarters.com' }, { inFrame: true }]) {
    const off = brandButtonsPage(options);
    assert.deepEqual(off.call(pageDeclineConfirm, STAGING_ORIGIN, DECLINE_CONFIRM_KEY), { ok: false, reason: 'off_staging' });
    assert.deepEqual(off.clicks, []);
  }
});

/* ------------------------------ PostHog captures (US-007) ------------------------------ */

const CAPTURE_NOW = Date.parse('2026-12-15T21:45:00.000Z');
const SHOWN = CALL_REQUEST_EVENTS.shown;
const SENT = CALL_REQUEST_EVENTS.sent;
const BOOK = CALL_REQUEST_EVENTS.book;
const DECLINE = CALL_REQUEST_EVENTS.decline;
const expectedKeys = (name) => [...CALL_REQUEST_EVENT_EXPECTED_KEYS[name]];

// A staging page in a vm sandbox, with the recorder source run first, the
// way Page.addScriptToEvaluateOnNewDocument runs it before the page.
function recorderPage({ origin = STAGING_ORIGIN, inFrame = false } = {}) {
  const host = new URL(origin).host;
  const sandbox = {
    location: { origin, host, hostname: host, pathname: '/messages' },
    document: { addEventListener() {} },
    addEventListener() {},
    MutationObserver: function () {},
    getComputedStyle: () => ({}),
    setTimeout() {},
    clearTimeout() {},
    Error,
    URL,
  };
  sandbox.window = sandbox;
  sandbox.top = inFrame ? {} : sandbox;
  vm.createContext(sandbox);
  vm.runInContext(CAPTURE_RECORDER_SOURCE, sandbox);
  return {
    sandbox,
    run: (source) => vm.runInContext(source, sandbox),
    captures: () => plain(vm.runInContext(`(${pageCallRequestCaptures.toString()})`, sandbox)(STAGING_ORIGIN, CAPTURE_RECORDER_KEY, CAPTURE_RECORDER_MARK)),
  };
}

// The PostHog head snippet's shape: window.posthog is an array whose stub
// methods queue their calls, until the SDK replaces it with an instance.
const SNIPPET = `
  (function (e) {
    window.posthog = e;
    e._i = [];
    e.init = function () {
      var u = e;
      ['capture', 'identify'].forEach(function (m) {
        u[m] = function () { u.push([m].concat(Array.prototype.slice.call(arguments, 0))); };
      });
      e._i.push([].slice.call(arguments));
    };
  })(window.posthog || []);
  posthog.init('phc_fixture', {});
`;
const SDK = `
  class PostHog {
    constructor() { this.sent = []; }
    capture(name, props) { this.sent.push([name, props]); return { event: name }; }
  }
  window.posthog = new PostHog();
`;

test('US-007: the checker\'s event names and keys match the adapter\'s', () => {
  assert.deepEqual(Object.values(CALL_REQUEST_EVENTS).sort(), Object.values(adapterModule.ANALYTICS_EVENTS).sort());
  assert.deepEqual([...CALL_REQUEST_EVENT_KEYS], [...adapterModule.ANALYTICS_KEYS, 'platform']);
  assert.ok(Object.values(CALL_REQUEST_EVENTS).every((name) => name.startsWith(CALL_REQUEST_EVENT_PREFIX)));
  for (const [name, keys] of Object.entries(CALL_REQUEST_EVENT_EXPECTED_KEYS)) {
    assert.ok(Object.values(CALL_REQUEST_EVENTS).includes(name), name);
    assert.deepEqual([...keys], [...keys].sort(), name);
    assert.ok(keys.every((key) => CALL_REQUEST_EVENT_KEYS.includes(key)), name);
  }
});

test('US-007: the values the recorder allows are the ones the adapter\'s analyticsProps keeps', () => {
  const props = (details) => adapterModule.analyticsProps(details, CAPTURE_NOW);
  // Every event has the role of the side that sends it.
  assert.deepEqual(Object.keys(CALL_REQUEST_EVENT_ROLES).sort(), Object.values(CALL_REQUEST_EVENTS).sort());
  assert.deepEqual([...new Set(Object.values(CALL_REQUEST_EVENT_ROLES))].sort(), ['brand', 'starter']);
  for (const role of ['starter', 'brand']) assert.equal(props({ role }).role, role);
  assert.deepEqual(props({ role: 'admin' }), {});
  // Statuses, sources and call types: the same sets, in the adapter's order.
  assert.deepEqual([...CALL_REQUEST_EVENT_VALUES.status], [...adapterModule.STATUSES]);
  for (const source of CALL_REQUEST_EVENT_VALUES.source) assert.equal(props({ source }).source, source);
  assert.deepEqual(props({ source: 'gpt' }), {});
  const lists = CALL_REQUEST_EVENT_VALUES.call_types.map((list) => [...list]);
  assert.deepEqual(lists, [['free'], ['paid'], ['free', 'paid']]);
  for (const list of [['free'], ['paid'], ['paid', 'free'], 'free,paid']) {
    assert.ok(lists.some((allowed) => JSON.stringify(allowed) === JSON.stringify(props({ callTypes: list }).call_types)), String(list));
  }
  assert.equal(CALL_REQUEST_MAX_HOURS, adapterModule.MAX_HOURS_UNTIL_CALL);
  assert.deepEqual(CAPTURE_RECORDER_RULES, { roles: CALL_REQUEST_EVENT_ROLES, values: CALL_REQUEST_EVENT_VALUES, maxHours: CALL_REQUEST_MAX_HOURS });
  assert.deepEqual([...CALL_REQUEST_EVENT_VALUES.platform], ['v3']);
});

test('US-007: every signed-in /messages page gets the capture recorder before it navigates', () => {
  const source = readFileSync(new URL('./staging-messages-e2e.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function checkMessages(');
  const beforeNavigate = source.slice(start, source.indexOf('await navigate(', start));
  assert.ok(beforeNavigate.includes('{ source: CAPTURE_RECORDER_SOURCE }'));
});

test('US-007: the recorder keeps call_request_* captures in the page and never forwards them, before and after the SDK loads', () => {
  const page = recorderPage();
  page.run(SNIPPET);
  page.run(`posthog.capture('call_request_sent', { role: 'starter', call_types: ['free'], hours_until_call: 42 });`);
  page.run(`window.posthog.capture('$pageview', { $current_url: 'https://the-starters-3-0.webflow.io/messages' });`);
  // The stub queued the page view only.
  assert.deepEqual(plain(page.run('window.posthog.filter(function (item) { return Array.isArray(item); })')), [
    ['capture', '$pageview', { $current_url: 'https://the-starters-3-0.webflow.io/messages' }],
  ]);
  page.run(SDK);
  const result = plain(page.run(`window.posthog.capture('$autocapture', { $event_type: 'click' })`));
  assert.deepEqual(result, { event: '$autocapture' });
  page.run(`window.posthog.capture('call_request_book_clicked', { status: 'open', role: 'brand' })`);
  // The SDK instance got the autocapture only, with itself as this.
  assert.deepEqual(plain(page.run('window.posthog.sent')), [['$autocapture', { $event_type: 'click' }]]);
  const captures = page.captures();
  assert.deepEqual(captures, {
    onStaging: true,
    installed: true,
    active: true,
    events: [
      { name: 'call_request_sent', keys: ['call_types', 'hours_until_call', 'role'], bad: [] },
      { name: 'call_request_book_clicked', keys: ['role', 'status'], bad: [] },
    ],
    dropped: 0,
  });
  // Names and keys only: no value is kept.
  const record = JSON.stringify(captures);
  for (const value of ['starter', 'brand', 'free', '42', 'open']) assert.equal(record.includes(value), false, value);
  assert.equal(Object.keys(page.sandbox).includes(CAPTURE_RECORDER_KEY), false, 'not enumerable');
  // A second install changes nothing.
  page.run(CAPTURE_RECORDER_SOURCE);
  page.run(`window.posthog.capture('call_request_cancelled', {})`);
  assert.equal(page.captures().events.length, 3);
});

test('US-007: through the real posthog-track.js and the adapter\'s trackAction, the recorder sees the allowed keys and platform, and PostHog sees nothing', () => {
  const page = recorderPage();
  page.run(SNIPPET);
  page.run(readFileSync(new URL('../utils/posthog-track.js', import.meta.url), 'utf8'));
  const sent = adapterModule.trackAction(SENT, {
    role: 'starter', callTypes: ['free'], status: 'open', source: 'ai', startUtc: '2026-12-17T16:00:00.000Z',
    conversationId: CONVERSATION_ID, requestId: 'req-fixture', name: 'Fixture Brand',
  }, { window: page.sandbox, now: () => CAPTURE_NOW });
  assert.equal(sent, true);
  const captures = page.captures();
  // Every value, platform included, is one it may be.
  assert.deepEqual(captures.events, [{ name: SENT, keys: expectedKeys(SENT), bad: [] }]);
  assert.deepEqual(plain(page.run('window.posthog.filter(function (item) { return Array.isArray(item); })')), []);
  assert.deepEqual(evaluateSentEvent(captures), { ...pass(CHECKS.suggestedSentEvent), detail: 'keys call_types, hours_until_call, platform, role, source, status' });
});

test('US-007: the recorder names the keys whose value is not allowed, never the value, and the checks fail on them', () => {
  const page = recorderPage();
  page.run(SDK);
  const capture = (name, props) => page.run(`window.posthog.capture(${JSON.stringify(name)}, ${JSON.stringify(props)})`);
  const good = { platform: 'v3', role: 'starter', call_types: ['free', 'paid'], status: 'open', source: 'ai', hours_until_call: 0 };
  capture(SENT, good);
  capture(SENT, { ...good, call_types: ['paid'], status: 'booked', source: 'text', hours_until_call: CALL_REQUEST_MAX_HOURS });
  // Values that look like ours but are not: a member id as the role, the
  // other side's role, a time of day as hours, a list written as one item,
  // the wrong order, a status, source and platform that do not exist.
  capture(SENT, {
    platform: 'v9', role: 'mem_sb_fixture000000000000', call_types: ['free,paid'], status: 'pending', source: 'gpt', hours_until_call: 17.5,
  });
  capture(SENT, { ...good, role: 'brand', call_types: ['paid', 'free'], hours_until_call: -1 });
  capture(SENT, { ...good, call_types: 'free', hours_until_call: CALL_REQUEST_MAX_HOURS + 1 });
  capture(SENT, { ...good, hours_until_call: '42' });
  // The Brand's press carries role brand; starter there is not allowed.
  capture(BOOK, { platform: 'v3', role: 'brand', call_types: ['free'], status: 'expired', hours_until_call: 3 });
  capture(BOOK, { platform: 'v3', role: 'starter', call_types: ['free'], status: 'expired', hours_until_call: 3 });
  // A key outside the allowlist is left to the key check.
  capture(SENT, { ...good, email: 'x@example.com' });
  const captures = page.captures();
  assert.deepEqual(captures.events.map((event) => event.bad), [
    [],
    [],
    ['call_types', 'hours_until_call', 'platform', 'role', 'source', 'status'],
    ['call_types', 'hours_until_call', 'role'],
    ['call_types', 'hours_until_call'],
    ['hours_until_call'],
    [],
    ['role'],
    [],
  ]);
  const record = JSON.stringify(captures);
  for (const value of ['mem_sb_fixture', 'v9', 'pending', 'gpt', '17.5', 'free,paid', 'x@example.com', 'starter', 'open']) {
    assert.equal(record.includes(value), false, value);
  }
  // The send check fails on a value the recorder flagged.
  const one = (event) => ({ ...captures, events: [event] });
  assert.deepEqual(evaluateSentEvent(one(captures.events[0])), { ...pass(CHECKS.suggestedSentEvent), detail: 'keys call_types, hours_until_call, platform, role, source, status' });
  assert.deepEqual(evaluateSentEvent(one(captures.events[2])),
    fail(CHECKS.suggestedSentEvent, 'values outside the allowlist for call_types, hours_until_call, platform, role, source, status'));
  assert.deepEqual(evaluateSentEvent(one(captures.events[5])), fail(CHECKS.suggestedSentEvent, 'values outside the allowlist for hours_until_call'));
  assert.deepEqual(evaluateSentEvent(one(captures.events[8])), fail(CHECKS.suggestedSentEvent, 'keys outside the allowlist: email'));
  // A capture the recorder did not check fails too.
  assert.deepEqual(evaluateSentEvent(one({ name: SENT, keys: expectedKeys(SENT), bad: null })), fail(CHECKS.suggestedSentEvent, 'the recorder did not check the values'));
  assert.deepEqual(evaluateSentEvent(one({ name: SENT, keys: expectedKeys(SENT) })), fail(CHECKS.suggestedSentEvent, 'the recorder did not check the values'));
});

test('US-007: the recorder caps what it keeps, and a page with no PostHog reads as not in place', () => {
  const page = recorderPage();
  assert.equal(page.captures().active, false);
  page.run(SDK);
  page.run(`for (var i = 0; i < ${CAPTURE_RECORD_LIMIT + 3}; i += 1) window.posthog.capture('call_request_suggestion_shown', { role: 'starter' })`);
  const captures = page.captures();
  assert.equal(captures.events.length, CAPTURE_RECORD_LIMIT);
  assert.equal(captures.dropped, 3);
  assert.equal(capturesProblem(captures), 'the capture recorder dropped 3 capture(s)');
});

test('US-007: off the staging top frame the recorder installs nothing and reads report off staging', () => {
  for (const options of [{ origin: 'https://thestarters.com' }, { inFrame: true }]) {
    const page = recorderPage(options);
    assert.equal(Object.prototype.hasOwnProperty.call(page.sandbox, CAPTURE_RECORDER_KEY), false);
    page.run(SDK);
    assert.equal(Object.getOwnPropertyDescriptor(page.sandbox, 'posthog').value !== undefined, true, 'a plain property');
    page.run(`window.posthog.capture('call_request_sent', {})`);
    assert.deepEqual(plain(page.run('window.posthog.sent')), [['call_request_sent', {}]]);
    assert.deepEqual(page.captures(), { onStaging: false });
  }
});

test('US-007: capturesProblem says why captures cannot be judged', () => {
  const ok = { onStaging: true, installed: true, active: true, events: [], dropped: 0 };
  assert.equal(capturesProblem(ok), '');
  assert.equal(capturesProblem(null), 'the page\'s captures could not be read');
  assert.equal(capturesProblem({ onStaging: false }), 'the page\'s captures could not be read');
  assert.equal(capturesProblem({ ...ok, installed: false }), 'the capture recorder is not in the page');
  assert.equal(capturesProblem({ ...ok, active: false }), 'the capture recorder is not on window.posthog.capture (PostHog missing from the page?)');
  assert.equal(capturesProblem({ ...ok, events: null }), 'the page\'s captures could not be read');
});

const capturesOf = (...events) => ({ onStaging: true, installed: true, active: true, events, dropped: 0 });

test('US-007: the row run wants one call_request_suggestion_shown with exactly its keys and allowed values, and no event with Request sent', () => {
  const name = CHECKS.rowShownEvent;
  const shown = { name: SHOWN, keys: expectedKeys(SHOWN), bad: [] };
  assert.deepEqual(evaluateRowShownEvent(capturesOf(shown)), { ...pass(name), detail: 'keys hours_until_call, platform, role, source' });
  assert.deepEqual(evaluateRowShownEvent(capturesOf()), fail(name, 'recorded 0 time(s)'));
  assert.deepEqual(evaluateRowShownEvent(capturesOf(shown, shown)), fail(name, 'recorded 2 time(s)'));
  assert.deepEqual(evaluateRowShownEvent(capturesOf(shown, { name: CALL_REQUEST_EVENTS.dismissed, keys: [], bad: [] }, { name: 'call_request_made_up', keys: [], bad: [] })),
    fail(name, 'the page also recorded [other], call_request_suggestion_dismissed'));
  assert.deepEqual(evaluateRowShownEvent(capturesOf({ name: SHOWN, keys: [...expectedKeys(SHOWN), 'email', 'Fixture Name', 'x@example.com'], bad: [] })),
    fail(name, 'keys outside the allowlist: [other], email'));
  assert.deepEqual(evaluateRowShownEvent(capturesOf({ name: SHOWN, keys: ['hours_until_call', 'platform', 'role'], bad: [] })), fail(name, 'missing source'));
  assert.deepEqual(evaluateRowShownEvent(capturesOf({ name: SHOWN, keys: [...expectedKeys(SHOWN), 'status'], bad: [] })), fail(name, 'unexpected status'));
  assert.deepEqual(evaluateRowShownEvent(capturesOf({ name: SHOWN, keys: expectedKeys(SHOWN), bad: ['role', 'source'] })),
    fail(name, 'values outside the allowlist for role, source'));
  assert.deepEqual(evaluateRowShownEvent(capturesOf({ name: SHOWN, keys: expectedKeys(SHOWN) })), fail(name, 'the recorder did not check the values'));
  assert.deepEqual(evaluateRowShownEvent(null), fail(name, 'the page\'s captures could not be read'));

  const none = CHECKS.rowNoShownEvent;
  assert.deepEqual(evaluateRowShownEvent(capturesOf(), 'sent'), pass(none));
  assert.deepEqual(evaluateRowShownEvent(capturesOf(shown), 'sent'), fail(none, 'recorded call_request_suggestion_shown'));
  // Nothing was pressed, so any call request event is one too many.
  assert.deepEqual(evaluateRowShownEvent(capturesOf({ name: SENT, keys: [], bad: [] }, { name: CALL_REQUEST_EVENTS.cancelled, keys: [], bad: [] }, { name: 'call_request_made_up', keys: [], bad: [] }), 'sent'),
    fail(none, 'recorded [other], call_request_cancelled, call_request_sent'));
  assert.deepEqual(evaluateRowShownEvent({ onStaging: true, installed: false }, 'sent'), fail(none, 'the capture recorder is not in the page'));
});

test('US-007 e2e 1: the send run wants exactly one call_request_sent with exactly its keys and allowed values', () => {
  const name = CHECKS.suggestedSentEvent;
  const shown = { name: SHOWN, keys: expectedKeys(SHOWN), bad: [] };
  const sent = { name: SENT, keys: expectedKeys(SENT), bad: [] };
  assert.deepEqual(evaluateSentEvent(capturesOf(shown, sent)), { ...pass(name), detail: 'keys call_types, hours_until_call, platform, role, source, status' });
  assert.deepEqual(evaluateSentEvent(capturesOf(shown)), fail(name, 'recorded 0 time(s)'));
  assert.deepEqual(evaluateSentEvent(capturesOf(shown, sent, sent)), fail(name, 'recorded 2 time(s)'));
  assert.deepEqual(evaluateSentEvent(capturesOf(sent, { name: CALL_REQUEST_EVENTS.cancelled, keys: [], bad: [] })), fail(name, 'the page also recorded call_request_cancelled'));
  assert.deepEqual(evaluateSentEvent(capturesOf({ name: SENT, keys: [...expectedKeys(SENT), 'conversation_id'], bad: [] })), fail(name, 'keys outside the allowlist: conversation_id'));
  assert.deepEqual(evaluateSentEvent(capturesOf({ name: SENT, keys: ['platform', 'role'], bad: [] })), fail(name, 'missing call_types, hours_until_call, source, status'));
  assert.deepEqual(evaluateSentEvent(capturesOf({ ...sent, bad: ['hours_until_call'] })), fail(name, 'values outside the allowlist for hours_until_call'));
  assert.deepEqual(evaluateSentEvent({ ...capturesOf(sent), active: false }), fail(name, 'the capture recorder is not on window.posthog.capture (PostHog missing from the page?)'));
});

const buttonsWith = (book, decline) => ({ snapshot: { counts: { book, decline } } });

test('US-007: the card-buttons run wants one call_request_book_clicked per Book press the buttons counted', () => {
  const name = CHECKS.cardButtonsBookEvents;
  const book = { name: BOOK, keys: expectedKeys(BOOK), bad: [] };
  const decline = { name: DECLINE, keys: expectedKeys(DECLINE), bad: [] };
  assert.deepEqual(evaluateBookClickedEvents(capturesOf(book, book, decline), buttonsWith(2, 1)),
    { ...pass(name), detail: '2 press(es); keys call_types, hours_until_call, platform, role, status' });
  assert.deepEqual(evaluateBookClickedEvents(capturesOf(book), buttonsWith(2, 0)), fail(name, 'recorded 1 time(s) for 2 press(es)'));
  assert.deepEqual(evaluateBookClickedEvents(capturesOf(book, { name: SHOWN, keys: [], bad: [] }), buttonsWith(1, 0)), fail(name, 'the page also recorded call_request_suggestion_shown'));
  assert.deepEqual(evaluateBookClickedEvents(capturesOf({ name: BOOK, keys: [...expectedKeys(BOOK), 'source'], bad: [] }), buttonsWith(1, 0)), fail(name, 'unexpected source'));
  // The second press's role is not the Brand's.
  assert.deepEqual(evaluateBookClickedEvents(capturesOf(book, { ...book, bad: ['role'] }), buttonsWith(2, 0)), fail(name, 'values outside the allowlist for role'));
  for (const buttons of [null, {}, { snapshot: null }, buttonsWith(0, 1)]) {
    assert.deepEqual(evaluateBookClickedEvents(capturesOf(book), buttons), fail(name, 'not run: Book this call was not pressed'));
  }
});

test('US-007: the card-buttons run wants one call_request_decline_clicked by the time the dialog asks, and none added by the confirm', () => {
  const name = CHECKS.cardButtonsDeclineEvent;
  const book = { name: BOOK, keys: expectedKeys(BOOK), bad: [] };
  const decline = { name: DECLINE, keys: expectedKeys(DECLINE), bad: [] };
  const asked = capturesOf(book, decline);
  assert.deepEqual(evaluateDeclineClickedEvent(asked, capturesOf(book, decline), buttonsWith(1, 1)),
    { ...pass(name), detail: 'keys call_types, hours_until_call, platform, role, status' });
  assert.deepEqual(evaluateDeclineClickedEvent(asked, capturesOf(book, decline, { name: SENT, keys: [], bad: [] }), buttonsWith(1, 1)),
    fail(name, 'the page also recorded call_request_sent'));
  assert.deepEqual(evaluateDeclineClickedEvent(asked, capturesOf(book, { ...decline, bad: ['status'] }), buttonsWith(1, 1)), fail(name, 'values outside the allowlist for status'));
  assert.deepEqual(evaluateDeclineClickedEvent(capturesOf(book), capturesOf(book, decline), buttonsWith(1, 1)), fail(name, 'recorded 0 time(s) for 1 press(es) before the confirm'));
  assert.deepEqual(evaluateDeclineClickedEvent(asked, capturesOf(book, decline, decline), buttonsWith(1, 1)), fail(name, 'recorded 2 time(s) after the confirm'));
  assert.deepEqual(evaluateDeclineClickedEvent(asked, null, buttonsWith(1, 1)), fail(name, 'the page\'s captures could not be read'));
  assert.deepEqual(evaluateDeclineClickedEvent({ onStaging: true, installed: false }, capturesOf(decline), buttonsWith(1, 1)), fail(name, 'before the confirm: the capture recorder is not in the page'));
  assert.deepEqual(evaluateDeclineClickedEvent(null, capturesOf(decline), buttonsWith(1, 1)), fail(name, 'not run: the captures were not read while the Decline dialog asked'));
  assert.deepEqual(evaluateDeclineClickedEvent(asked, capturesOf(decline), buttonsWith(1, 0)), fail(name, 'not run: Decline was not pressed'));
});
