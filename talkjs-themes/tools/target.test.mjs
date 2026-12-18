// Unit tests for the TalkJS app target guards in lib.mjs (TALKJS_TARGET).
// No network: every request goes to a stand-in fetch, and the CLI cases are
// refusals that happen before any request.
//   node --test talkjs-themes/tools/target.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  LIVE_APP_ID,
  APP_ID,
  TEST_SNAPSHOT_MARKER,
  TargetError,
  assertPathForTarget,
  describeTarget,
  getThemes,
  mustTarget,
  putThemes,
  requestTarget,
  resolveTarget,
  snapshotDirFor,
  writeSnapshot,
} from './lib.mjs';

const ROOT = '/work/root';
const LIVE_DIR = join(ROOT, '.scratch', 'talkjs-chat-theme');
const TEST_DIR = join(ROOT, '.scratch', 'talkjs-chat-theme-test-app');
const TEST_APP = 'tAbC123xyz';
const testEnv = (extra = {}) => ({ TALKJS_TARGET: 'test', TALKJS_TEST_APP_ID: TEST_APP, ...extra });

// A fetch that records calls and never touches the network.
function stubFetch(body = '{}') {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, text: async () => body };
  };
  return { fetch, calls };
}

test('the default is unchanged: no TALKJS_TARGET means the live app', () => {
  assert.equal(LIVE_APP_ID, 'LmYV8DIA');
  assert.equal(APP_ID, LIVE_APP_ID);
  for (const env of [{}, { TALKJS_TARGET: '' }]) {
    const target = resolveTarget(env, ROOT);
    assert.equal(target.name, 'live');
    assert.equal(target.test, false);
    assert.equal(target.appId, 'LmYV8DIA');
    assert.equal(target.snapshotDir, LIVE_DIR);
  }
  // The live snapshot override still works as before.
  assert.equal(resolveTarget({ TALKJS_SNAPSHOT_DIR: '/elsewhere/snaps' }, ROOT).snapshotDir, '/elsewhere/snaps');
});

test('the test target needs TALKJS_TARGET=test and a test-mode app id', () => {
  const target = resolveTarget(testEnv(), ROOT);
  assert.equal(target.name, 'test');
  assert.equal(target.test, true);
  assert.equal(target.appId, TEST_APP);
  assert.equal(target.snapshotDir, TEST_DIR);
  assert.match(describeTarget(target), /TEST app tAbC123xyz/);

  const refuses = (env, pattern) => assert.throws(() => resolveTarget(env, ROOT), (e) => e instanceof TargetError && pattern.test(e.message));
  refuses({ TALKJS_TARGET: 'test' }, /needs TALKJS_TEST_APP_ID/);
  refuses(testEnv({ TALKJS_TEST_APP_ID: 'LmYV8DIA' }), /not a TalkJS test-mode app id/);
  refuses(testEnv({ TALKJS_TEST_APP_ID: 'abc123' }), /not a TalkJS test-mode app id/);
  refuses(testEnv({ TALKJS_TEST_APP_ID: 't' }), /not a TalkJS test-mode app id/);
  refuses(testEnv({ TALKJS_TEST_APP_ID: 't12/../LmYV8DIA' }), /not a TalkJS test-mode app id/);
});

test('a typo or any other target value is refused, never read as live', () => {
  // One fixed message: the value itself is never echoed (it may be a secret
  // pasted into the wrong variable).
  const fixed = 'TALKJS_TARGET must be "test" or unset (unset means the live app). Refusing an unknown value.';
  for (const value of ['tset', 'Test', 'TEST', 'staging', 'live', 'prod', 'sk_live_oops']) {
    assert.throws(
      () => resolveTarget({ TALKJS_TARGET: value, TALKJS_TEST_APP_ID: TEST_APP }, ROOT),
      (e) => e instanceof TargetError && e.message === fixed,
      value
    );
  }
});

test('a test app id without TALKJS_TARGET=test is refused rather than writing live', () => {
  assert.throws(
    () => resolveTarget({ TALKJS_TEST_APP_ID: TEST_APP }, ROOT),
    (e) => e instanceof TargetError && /would target the LIVE app/.test(e.message)
  );
});

test('test snapshots go to their own test-named folder, never the live one', () => {
  assert.equal(snapshotDirFor(testEnv(), ROOT), TEST_DIR);
  assert.equal(snapshotDirFor({}, ROOT), LIVE_DIR);
  assert.equal(resolveTarget(testEnv({ TALKJS_TEST_SNAPSHOT_DIR: '/tmp/x/snaps-test-app' }), ROOT).snapshotDir, '/tmp/x/snaps-test-app');
  const refuses = (env, pattern) => assert.throws(() => resolveTarget(env, ROOT), (e) => e instanceof TargetError && pattern.test(e.message));
  refuses(testEnv({ TALKJS_SNAPSHOT_DIR: '/tmp/x/snaps-test-app' }), /TALKJS_SNAPSHOT_DIR moves the LIVE snapshot folder/);
  // The folder name must carry the marker, so the live target can always
  // recognise a file from it; "test" alone is not enough.
  refuses(testEnv({ TALKJS_TEST_SNAPSHOT_DIR: '/tmp/x/snaps' }), /"-test-app" in its name/);
  refuses(testEnv({ TALKJS_TEST_SNAPSHOT_DIR: '/tmp/x/test-snaps' }), /"-test-app" in its name/);
  refuses(testEnv({ TALKJS_TEST_SNAPSHOT_DIR: join(LIVE_DIR, 'x-test-app') }), /live snapshot folder/);
  // A test folder that would contain the live one is refused too.
  assert.throws(
    () => resolveTarget(testEnv({ TALKJS_TEST_SNAPSHOT_DIR: '/work/root-test-app' }), '/work/root-test-app'),
    (e) => e instanceof TargetError && /live snapshot folder/.test(e.message)
  );
  // And the live target cannot be pointed into any test folder.
  refuses({ TALKJS_SNAPSHOT_DIR: join(TEST_DIR, 'x') }, /TEST app snapshot folder/);
  refuses({ TALKJS_SNAPSHOT_DIR: '/tmp/x/snaps-test-app' }, /TEST app snapshot folder/);
});

test('the key must match the target: sk_test_ for test, never sk_test_ for live', () => {
  const refuses = (env, pattern) => assert.throws(() => requestTarget(env, ROOT), (e) => e instanceof TargetError && pattern.test(e.message));
  refuses({}, /Missing TALKJS_SECRET_KEY/);
  refuses(testEnv(), /Missing TALKJS_SECRET_KEY/);
  refuses(testEnv({ TALKJS_SECRET_KEY: 'sk_live_abc' }), /needs a TalkJS test secret key/);
  refuses(testEnv({ TALKJS_SECRET_KEY: 'abc' }), /needs a TalkJS test secret key/);
  refuses({ TALKJS_SECRET_KEY: 'sk_test_abc' }, /test key but the target is the LIVE app/);
  assert.equal(requestTarget(testEnv({ TALKJS_SECRET_KEY: 'sk_test_abc' }), ROOT).appId, TEST_APP);
  // The live target keeps accepting whatever key the team uses today.
  assert.equal(requestTarget({ TALKJS_SECRET_KEY: 'sk_live_abc' }, ROOT).appId, 'LmYV8DIA');
  assert.equal(requestTarget({ TALKJS_SECRET_KEY: 'abc' }, ROOT).appId, 'LmYV8DIA');
  // A refusal never carries the key.
  assert.throws(
    () => requestTarget(testEnv({ TALKJS_SECRET_KEY: 'sk_live_SECRETVALUE' }), ROOT),
    (e) => e instanceof TargetError && !e.message.includes('SECRETVALUE')
  );
});

test('requests go to the target app only, and the target is printed before the first one', async () => {
  const log = [];
  const order = [];
  const { fetch, calls } = stubFetch('{"a":{"files":{}}}');
  const recording = async (url, init) => {
    order.push('fetch');
    return fetch(url, init);
  };
  const logger = (line) => {
    order.push('log');
    log.push(line);
  };

  const env = testEnv({ TALKJS_SECRET_KEY: 'sk_test_abc' });
  const read = await getThemes({ env, fetch: recording, log: logger });
  assert.deepEqual(read.json, { a: { files: {} } });
  await putThemes({ x: null }, { env, fetch: recording, log: logger });
  assert.deepEqual(calls.map((c) => c.url), [
    `https://api.talkjs.com/v1/${TEST_APP}/themes`,
    `https://api.talkjs.com/v1/${TEST_APP}/themes`,
  ]);
  assert.equal(calls[1].init.method, 'PUT');
  assert.ok(calls.every((c) => !c.url.includes('LmYV8DIA')));
  assert.equal(order[0], 'log');
  assert.match(log[0], /talkjs target: TEST app tAbC123xyz/);

  // The default still goes to the live app, as before.
  const live = stubFetch();
  await getThemes({ env: { TALKJS_SECRET_KEY: 'sk_live_abc' }, fetch: live.fetch, log: () => {} });
  assert.equal(live.calls[0].url, 'https://api.talkjs.com/v1/LmYV8DIA/themes');
});

test('a refused target makes no request at all', async () => {
  for (const env of [
    { TALKJS_TARGET: 'tset', TALKJS_TEST_APP_ID: TEST_APP, TALKJS_SECRET_KEY: 'sk_test_abc' },
    testEnv({ TALKJS_SECRET_KEY: 'sk_live_abc' }),
    testEnv({ TALKJS_TEST_APP_ID: 'LmYV8DIA', TALKJS_SECRET_KEY: 'sk_test_abc' }),
    { TALKJS_TEST_APP_ID: TEST_APP, TALKJS_SECRET_KEY: 'sk_live_abc' },
    { TALKJS_SECRET_KEY: 'sk_test_abc' },
  ]) {
    const { fetch, calls } = stubFetch();
    await assert.rejects(getThemes({ env, fetch, log: () => {} }), TargetError);
    await assert.rejects(putThemes({ 'the-starters-3-0': null }, { env, fetch, log: () => {} }), TargetError);
    assert.equal(calls.length, 0);
  }
});

test('mustTarget prints the target, and exits 1 with the reason on a refusal', () => {
  const lines = [];
  const target = mustTarget({ env: testEnv(), log: (l) => lines.push(l), exit: () => assert.fail('should not exit') });
  assert.equal(target.appId, TEST_APP);
  assert.match(lines.join('\n'), /TEST app tAbC123xyz/);

  let code = null;
  const refused = [];
  mustTarget({ env: { TALKJS_TARGET: 'tset' }, log: (l) => refused.push(l), exit: (c) => { code = c; } });
  assert.equal(code, 1);
  assert.match(refused.join('\n'), /^ABORT — TALKJS_TARGET must be "test" or unset/m);

  code = null;
  mustTarget({ request: true, env: testEnv({ TALKJS_SECRET_KEY: 'sk_live_abc' }), log: () => {}, exit: (c) => { code = c; } });
  assert.equal(code, 1);
});

test('snapshots and evidence stay with their own target', () => {
  const live = resolveTarget({}, ROOT);
  const testTarget = resolveTarget(testEnv(), ROOT);
  const refuses = (path, target, pattern) =>
    assert.throws(() => assertPathForTarget(path, target, 'snapshot', ROOT), (e) => e instanceof TargetError && pattern.test(e.message));

  // Test: only inside the test folder.
  assert.equal(assertPathForTarget(join(TEST_DIR, 'clone-evidence', 'x'), testTarget, 'evidence folder', ROOT), join(TEST_DIR, 'clone-evidence', 'x'));
  refuses(join(LIVE_DIR, 'full-themes-backup-x.json'), testTarget, /must be inside/);
  refuses('/tmp/full-themes-backup-x.json', testTarget, /must be inside/);
  // Live: anything but the test folder or a test-marked file, as before.
  assert.equal(assertPathForTarget(join(LIVE_DIR, 'full-themes-backup-x.json'), live, 'snapshot', ROOT), join(LIVE_DIR, 'full-themes-backup-x.json'));
  assert.equal(assertPathForTarget('/anywhere/full-themes-backup-x.json', live, 'snapshot', ROOT), '/anywhere/full-themes-backup-x.json');
  refuses(join(TEST_DIR, 'full-themes-backup-x.json'), live, /belongs to the TEST app/);
  refuses(`/copied/full-themes-backup-x${TEST_SNAPSHOT_MARKER}.json`, live, /belongs to the TEST app/);
  // Files a test run left in a custom test folder, whatever their own name:
  // an evidence copy of the account, or a get-themes outfile.
  refuses('/tmp/x/snaps-test-app/promote-evidence/2026-12-16/themes-pre-put.json', live, /belongs to the TEST app/);
  refuses('/tmp/x/snaps-test-app/mine.json', live, /belongs to the TEST app/);
});

test('a snapshot written for the test app carries the test marker in its name', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'talkjs-target-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const testPath = writeSnapshot({}, { dir, test: true, suffix: '-pre-promote' });
  const livePath = writeSnapshot({}, { dir, test: false });
  assert.ok(testPath.endsWith(`${TEST_SNAPSHOT_MARKER}-pre-promote.json`), testPath);
  assert.ok(!livePath.includes(TEST_SNAPSHOT_MARKER), livePath);
  assert.equal(readdirSync(dir).length, 2);
});

// --- the tools themselves refuse before any request --------------------------

const TOOLS_DIR = fileURLToPath(new URL('.', import.meta.url));
// The parent's TalkJS variables are dropped so a developer's shell cannot leak in.
function runTool(script, env, args = []) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TALKJS_')));
  const r = spawnSync(process.execPath, [join(TOOLS_DIR, script), ...args], {
    env: { ...clean, ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const WRITING_TOOLS = ['put-clones.mjs', 'promote-to-real.mjs', 'get-themes.mjs', 'selftest.mjs'];

test('every tool that talks to TalkJS refuses a bad test configuration, exit 1, before any request', () => {
  const cases = [
    [{ TALKJS_TARGET: 'tset', TALKJS_TEST_APP_ID: TEST_APP, TALKJS_SECRET_KEY: 'sk_test_abc' }, /TALKJS_TARGET must be "test" or unset/],
    [testEnv({ TALKJS_TEST_APP_ID: 'LmYV8DIA', TALKJS_SECRET_KEY: 'sk_test_abc' }), /not a TalkJS test-mode app id/],
    [testEnv({ TALKJS_SECRET_KEY: 'sk_live_abc' }), /needs a TalkJS test secret key/],
    [{ TALKJS_TEST_APP_ID: TEST_APP, TALKJS_SECRET_KEY: 'sk_live_abc' }, /would target the LIVE app/],
    [{ TALKJS_SECRET_KEY: 'sk_test_abc' }, /test key but the target is the LIVE app/],
  ];
  for (const script of WRITING_TOOLS) {
    for (const [env, pattern] of cases) {
      const { code, out } = runTool(script, env, script === 'put-clones.mjs' || script === 'promote-to-real.mjs' ? ['--confirm'] : []);
      assert.equal(code, 1, `${script}: ${out}`);
      assert.match(out, /ABORT — /, script);
      assert.match(out, pattern, script);
      assert.ok(!out.includes('sk_live_abc') && !out.includes('sk_test_abc'), `${script} printed the key`);
      // Nothing after the refusal ran: no lint, no payload, no PUT line.
      assert.doesNotMatch(out, /template lint|payload|PUT ->|PUT target/, script);
    }
  }
});

test('the default target is still the live app, printed first; with no key a tool aborts cleanly', () => {
  for (const script of WRITING_TOOLS) {
    const { code, out } = runTool(script, {});
    assert.equal(code, 1, `${script}: ${out}`);
    assert.match(out.split('\n')[0], /^talkjs target: LIVE app LmYV8DIA \(default\)$/, script);
    assert.match(out, /ABORT — Missing TALKJS_SECRET_KEY/, script);
  }
});

test('restore refuses a bad target on its first line and needs the right key only to write', () => {
  const bad = runTool('restore.mjs', { TALKJS_TARGET: 'tset' }, ['the-starters-3-0']);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /ABORT — TALKJS_TARGET must be "test" or unset/);
});

test('restore refuses a snapshot from the other app, confirmed or not, before any request', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'talkjs-target-restore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const testDir = join(dir, 'snaps-test-app');
  const liveDir = join(dir, 'live-snaps');
  mkdirSync(join(testDir, 'promote-evidence'), { recursive: true });
  mkdirSync(liveDir, { recursive: true });
  const theme = JSON.stringify({ 'the-starters-3-0': { base: 'default_v7', files: {} } });
  // A test-app evidence copy of the account, whose own name has no marker.
  const testFile = join(testDir, 'promote-evidence', 'themes-pre-put.json');
  const liveFile = join(liveDir, 'full-themes-backup-x.json');
  writeFileSync(testFile, theme);
  writeFileSync(liveFile, theme);

  // Live target, test file: refused.
  const live = runTool('restore.mjs', {}, ['the-starters-3-0', '--snapshot', testFile, '--confirm']);
  assert.equal(live.code, 1, live.out);
  assert.match(live.out, /talkjs target: LIVE app LmYV8DIA/);
  assert.match(live.out, /belongs to the TEST app and the target is the LIVE app; refusing/);
  assert.doesNotMatch(live.out, /PUT ->|Missing TALKJS_SECRET_KEY/);

  // Test target, live file: refused.
  const test = runTool('restore.mjs', testEnv({ TALKJS_TEST_SNAPSHOT_DIR: testDir }), ['the-starters-3-0', '--snapshot', liveFile, '--confirm']);
  assert.equal(test.code, 1, test.out);
  assert.match(test.out, /talkjs target: TEST app tAbC123xyz/);
  assert.match(test.out, /snapshot must be inside/);
  assert.doesNotMatch(test.out, /PUT ->|Missing TALKJS_SECRET_KEY/);
});

test('export-themes on the test target refuses to overwrite the committed theme folders', (t) => {
  const { code, out } = runTool('export-themes.mjs', testEnv());
  assert.equal(code, 1, out);
  assert.match(out, /talkjs target: TEST app tAbC123xyz/);
  assert.match(out, /would overwrite the committed theme folders/);

  // Moving TALKJS_THEMES_DIR elsewhere does not open a way back in.
  const elsewhere = mkdtempSync(join(tmpdir(), 'talkjs-target-export-'));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const committed = fileURLToPath(new URL('..', import.meta.url));
  const moved = runTool('export-themes.mjs', testEnv({ TALKJS_THEMES_DIR: elsewhere }), [committed]);
  assert.equal(moved.code, 1, moved.out);
  assert.match(moved.out, /would overwrite the committed theme folders/);
});
