// Shared helpers for the TalkJS themes-as-code pipeline.
//
// This is the canonical copy. It lives in the repo (not in staging-qa) because
// export/restore/promote are release-critical: a rollback that exists on one
// laptop only is not a rollback. The secret key is read from the environment
// and is never logged, written to disk, or embedded in anything this module
// produces.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, basename, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

// The LIVE TalkJS app. Every member's chat renders from its themes.
export const LIVE_APP_ID = 'LmYV8DIA';
// Kept under its old name for anything that imported it. Requests do not use
// it directly any more: they go to target().appId, which is this id unless
// the test target is chosen explicitly (see "Target" below).
export const APP_ID = LIVE_APP_ID;

// Paths are derived from this file's own location so a fresh clone works
// anywhere, and each one has an environment override for odd layouts.
//   <repo>/talkjs-themes/tools/lib.mjs  ->  THEMES_DIR = <repo>/talkjs-themes
const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_THEMES_DIR = process.env.TALKJS_THEMES_DIR
  ? resolve(process.env.TALKJS_THEMES_DIR)
  : dirname(TOOLS_DIR);
// Snapshots live beside the checkout, in the workspace's `.scratch/`. Resolve
// that from git's COMMON dir rather than from this file's path: run from a
// worktree in /tmp, the plain path walk would invent a snapshot directory
// under /tmp and quietly find no snapshots. Every worktree must see the one
// real snapshot directory, because snapshots describe the account, not a branch.
function workspaceRoot() {
  try {
    const commonDir = execFileSync(
      'git',
      ['-C', REPO_THEMES_DIR, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    if (commonDir) return dirname(dirname(commonDir)); // <root>/.git -> <root> -> parent
  } catch {
    /* not a git work tree; fall through */
  }
  return dirname(dirname(REPO_THEMES_DIR));
}
const WORKSPACE_ROOT = workspaceRoot();

// --- Target: which TalkJS app the tools talk to ------------------------------
//
// The default is unchanged: with TALKJS_TARGET unset every tool reads and
// writes the LIVE app, LIVE_APP_ID, exactly as before.
//
// TALKJS_TARGET=test is the only way to reach the TalkJS TEST-mode app that
// the staging site uses. It needs TALKJS_TEST_APP_ID (a test-mode app id,
// which TalkJS starts with "t") and a TALKJS_SECRET_KEY that starts with
// sk_test_. Under it, every request goes to that app and nowhere else, and
// snapshots and evidence go to their own folder, talkjs-chat-theme-test-app/,
// next to the live one, never into it.
//
// The guards refuse rather than guess. An unknown TALKJS_TARGET (a typo of
// "test") does not fall back to live; TALKJS_TEST_APP_ID set without
// TALKJS_TARGET=test, or a sk_test_ key with the live target, is refused,
// because each means someone meant the test app and would have written live.

export const TARGET_ENV = 'TALKJS_TARGET';
export const TEST_APP_ID_ENV = 'TALKJS_TEST_APP_ID';
export const TEST_SNAPSHOT_DIR_ENV = 'TALKJS_TEST_SNAPSHOT_DIR';
const TEST_APP_ID_PATTERN = /^t[A-Za-z0-9]{1,63}$/;
const TEST_KEY_PREFIX = 'sk_test_';
// Test snapshots carry this in their file name, and every test snapshot
// folder (the default and any TALKJS_TEST_SNAPSHOT_DIR) carries it in its
// name, so a test snapshot or evidence file can never be restored to the live
// app (or a live one to the test app) even when someone passes its path by
// hand: the live target refuses any path with the marker in any part.
export const TEST_SNAPSHOT_MARKER = '-test-app';
const hasTestMarker = (p) => resolve(p).split(sep).some((part) => part.includes(TEST_SNAPSHOT_MARKER));

export class TargetError extends Error {}

const LIVE_SNAPSHOT_DEFAULT = (root) => join(root, '.scratch', 'talkjs-chat-theme');
const TEST_SNAPSHOT_DEFAULT = (root) => join(root, '.scratch', 'talkjs-chat-theme-test-app');

const inside = (child, parent) => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/**
 * The snapshot folder for the target named in `env`. Depends only on the
 * TALKJS_TARGET string, so it is safe to compute at load; whether the rest of
 * the test configuration is valid is resolveTarget's job.
 */
export function snapshotDirFor(env = process.env, root = WORKSPACE_ROOT) {
  if (env[TARGET_ENV] === 'test') {
    return env[TEST_SNAPSHOT_DIR_ENV] ? resolve(env[TEST_SNAPSHOT_DIR_ENV]) : TEST_SNAPSHOT_DEFAULT(root);
  }
  return env.TALKJS_SNAPSHOT_DIR ? resolve(env.TALKJS_SNAPSHOT_DIR) : LIVE_SNAPSHOT_DEFAULT(root);
}

/**
 * Which app the tools target, from `env`. Throws TargetError, with a plain
 * reason, for any configuration that is not clearly the default live target
 * or a complete test target. Does not look at the key: that is checked when a
 * request is made (requestTarget), so tools that make none still run.
 *
 * @returns {{ name: 'live'|'test', test: boolean, appId: string, label: string, snapshotDir: string }}
 */
export function resolveTarget(env = process.env, root = WORKSPACE_ROOT) {
  const raw = env[TARGET_ENV];
  const testAppId = env[TEST_APP_ID_ENV];
  if (raw === undefined || raw === '') {
    if (testAppId) {
      throw new TargetError(
        `${TEST_APP_ID_ENV} is set but ${TARGET_ENV} is not "test", so this would target the LIVE app.\n` +
          `  For the test app: ${TARGET_ENV}=test. For the live app: unset ${TEST_APP_ID_ENV}.`
      );
    }
    const snapshotDir = snapshotDirFor(env, root);
    if (inside(snapshotDir, TEST_SNAPSHOT_DEFAULT(root)) || hasTestMarker(snapshotDir)) {
      throw new TargetError('TALKJS_SNAPSHOT_DIR points into a TEST app snapshot folder, but the target is the LIVE app.');
    }
    return Object.freeze({ name: 'live', test: false, appId: LIVE_APP_ID, label: `LIVE app ${LIVE_APP_ID}`, snapshotDir });
  }
  // The value is not echoed: something typed by mistake may be a secret.
  if (raw !== 'test') {
    throw new TargetError(`${TARGET_ENV} must be "test" or unset (unset means the live app). Refusing an unknown value.`);
  }
  if (!testAppId) throw new TargetError(`${TARGET_ENV}=test needs ${TEST_APP_ID_ENV}, the TalkJS test-mode app id.`);
  if (!TEST_APP_ID_PATTERN.test(testAppId) || testAppId === LIVE_APP_ID) {
    throw new TargetError(`${TEST_APP_ID_ENV} is not a TalkJS test-mode app id (those start with "t"). Refusing.`);
  }
  if (env.TALKJS_SNAPSHOT_DIR) {
    throw new TargetError(
      `TALKJS_SNAPSHOT_DIR moves the LIVE snapshot folder and is refused under ${TARGET_ENV}=test.\n` +
        `  Use ${TEST_SNAPSHOT_DIR_ENV} for the test snapshot folder.`
    );
  }
  const snapshotDir = snapshotDirFor(env, root);
  if (!basename(snapshotDir).includes(TEST_SNAPSHOT_MARKER)) {
    throw new TargetError(`${TEST_SNAPSHOT_DIR_ENV} must name a folder with "${TEST_SNAPSHOT_MARKER}" in its name.`);
  }
  if (inside(snapshotDir, LIVE_SNAPSHOT_DEFAULT(root)) || inside(LIVE_SNAPSHOT_DEFAULT(root), snapshotDir)) {
    throw new TargetError(`${TEST_SNAPSHOT_DIR_ENV} must not be inside, or contain, the live snapshot folder.`);
  }
  return Object.freeze({ name: 'test', test: true, appId: testAppId, label: `TEST app ${testAppId}`, snapshotDir });
}

/**
 * resolveTarget plus the key check, for a request about to be made. The key
 * must start with sk_test_ for the test target and must not for the live one.
 * Never prints or returns the key.
 */
export function requestTarget(env = process.env, root = WORKSPACE_ROOT) {
  const target = resolveTarget(env, root);
  const k = env.TALKJS_SECRET_KEY;
  if (!k) throw new TargetError('Missing TALKJS_SECRET_KEY (run with: node --env-file=.env …, or hq secrets exec)');
  if (target.test && !k.startsWith(TEST_KEY_PREFIX)) {
    throw new TargetError(`${TARGET_ENV}=test needs a TalkJS test secret key (sk_test_…) in TALKJS_SECRET_KEY. Refusing.`);
  }
  if (!target.test && k.startsWith(TEST_KEY_PREFIX)) {
    throw new TargetError(
      `TALKJS_SECRET_KEY is a test key but the target is the LIVE app. For the test app set ${TARGET_ENV}=test and ${TEST_APP_ID_ENV}.`
    );
  }
  return target;
}

/** One line naming the target, printed before the first request. */
export function describeTarget(target) {
  return target.test
    ? `talkjs target: ${target.label} (${TARGET_ENV}=test; snapshots in ${target.snapshotDir})`
    : `talkjs target: ${target.label} (default)`;
}

/**
 * For a tool's first line: resolve the target, print it, and exit 1 (aborted
 * before any request or write) with the reason when the configuration is
 * refused. With `request`, the key is checked too (requestTarget), for tools
 * whose every run talks to TalkJS.
 */
export function mustTarget({ request = false, env = process.env, log = console.error, exit = process.exit } = {}) {
  let target;
  try {
    target = resolveTarget(env);
    announce(target, log);
    if (request) requestTarget(env);
    return target;
  } catch (e) {
    if (!(e instanceof TargetError)) throw e;
    log(`ABORT — ${e.message}`);
    return exit(1);
  }
}

/** A path the target may use for snapshots it reads or evidence it writes. */
export function assertPathForTarget(path, target, what, root = WORKSPACE_ROOT) {
  const p = resolve(path);
  const live = LIVE_SNAPSHOT_DEFAULT(root);
  const test = target.test ? target.snapshotDir : TEST_SNAPSHOT_DEFAULT(root);
  if (target.test && !inside(p, target.snapshotDir)) {
    throw new TargetError(`under ${TARGET_ENV}=test the ${what} must be inside ${target.snapshotDir}; refusing ${p}`);
  }
  if (!target.test && (inside(p, test) || hasTestMarker(p))) {
    throw new TargetError(`the ${what} ${p} belongs to the TEST app and the target is the LIVE app; refusing`);
  }
  if (target.test && inside(p, live)) {
    throw new TargetError(`the ${what} ${p} is in the LIVE snapshot folder; refusing under ${TARGET_ENV}=test`);
  }
  return p;
}

export const SNAPSHOT_DIR = snapshotDirFor(process.env);

export const SNAPSHOT_GLOB_PREFIX = 'full-themes-backup-';

// Each output (log function) is told the target once, however many requests
// follow.
const announced = new WeakMap();
function announce(target, log) {
  const line = describeTarget(target);
  if (!announced.has(log)) announced.set(log, new Set());
  const seen = announced.get(log);
  if (seen.has(line)) return;
  seen.add(line);
  log(line);
}

const API = 'https://api.talkjs.com/v1';

// `options` exist for the unit tests (an env, a fetch that never touches the
// network, a log); the tools call these with none.
export async function getThemes({ env = process.env, fetch: doFetch = globalThis.fetch, log = console.error } = {}) {
  const target = requestTarget(env);
  announce(target, log);
  const res = await doFetch(`${API}/${target.appId}/themes`, {
    headers: { Authorization: `Bearer ${env.TALKJS_SECRET_KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET themes failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  return { text, json: JSON.parse(text) };
}

export async function putThemes(payload, { env = process.env, fetch: doFetch = globalThis.fetch, log = console.error } = {}) {
  const target = requestTarget(env);
  announce(target, log);
  const res = await doFetch(`${API}/${target.appId}/themes`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${env.TALKJS_SECRET_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, text };
}

// --- repo folder <-> API payload ------------------------------------------

// The API returns each theme as { base, files: { "<name>": "<contents>" } }.
// On disk that becomes talkjs-themes/<theme>/<name> for each file, plus a
// theme.json holding every non-`files` key (currently just `base`).
export function writeThemeToDisk(dir, name, theme) {
  const target = join(dir, name);
  mkdirSync(target, { recursive: true });
  const { files, ...meta } = theme;
  writeFileSync(join(target, 'theme.json'), JSON.stringify(meta, null, 2) + '\n');
  for (const [file, contents] of Object.entries(files)) {
    writeFileSync(join(target, file), contents);
  }
  return Object.keys(files);
}

// Files the folder format owns; they are never theme files.
const NON_THEME_FILES = new Set(['theme.json', 'README.md']);

// Which files in a theme folder are tracked by git? Returns null when the
// folder is not inside a git work tree (a bare copy in /tmp, say), in which
// case the caller falls back to the filtered directory listing.
function gitTrackedFiles(target) {
  try {
    const out = execFileSync('git', ['-C', target, 'ls-files', '-z', '--', '.'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const names = out.split('\0').filter(Boolean);
    // Only direct children matter; the format is one flat folder per theme.
    return new Set(names.filter((n) => !n.includes('/')));
  } catch {
    return null;
  }
}

/**
 * `git status --porcelain` for one theme folder, parsed.
 *
 * Returns `[{ code, path }]`, or null when the folder is not in a git work
 * tree. `code` is the two-character XY status: `??` is untracked, ` M` is
 * modified-not-staged, `M ` is staged-not-committed, ` D` is a tracked file
 * deleted from disk, and so on.
 *
 * This is what lets "only committed content ships" be a fact rather than a
 * slogan: tracked-ness alone (`ls-files`) says nothing about whether the bytes
 * on disk match the commit that the evidence file will name.
 */
export function gitStatusFor(target) {
  let out;
  try {
    out = execFileSync('git', ['-C', target, 'status', '--porcelain', '-z', '--', '.'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
  const parts = out.split('\0');
  const entries = [];
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i];
    if (!raw) continue;
    const code = raw.slice(0, 2);
    entries.push({ code, path: raw.slice(3) });
    // A rename/copy entry is followed by its source path as a separate record.
    if (code[0] === 'R' || code[0] === 'C') i++;
  }
  return entries;
}

/**
 * Build a theme's PUT payload from its folder.
 *
 * Two filters, because the filesystem is not the source of truth — git is:
 *
 *  1. Dotfiles are always skipped. A Finder visit drops `.DS_Store` into the
 *     folder; without this it becomes a "theme file" and either ships as junk
 *     or 400s the PUT. `.gitignore` does not help — this reads the disk.
 *  2. When the folder is inside a git work tree, untracked files are skipped
 *     too, so only reviewed, committed content can ever be pushed.
 *
 * Anything skipped is reported on `.skipped` so the caller can print it rather
 * than silently dropping a file the operator meant to add.
 */
export function readThemeFromDisk(dir, name) {
  const target = join(dir, name);
  const meta = JSON.parse(readFileSync(join(target, 'theme.json'), 'utf8'));
  const tracked = gitTrackedFiles(target);
  const files = {};
  const skipped = [];
  for (const entry of readdirSync(target).sort()) {
    if (NON_THEME_FILES.has(entry)) continue;
    if (entry.startsWith('.')) {
      skipped.push({ entry, why: 'dotfile' });
      continue;
    }
    if (statSync(join(target, entry)).isDirectory()) {
      skipped.push({ entry, why: 'directory' });
      continue;
    }
    if (tracked && !tracked.has(entry)) {
      skipped.push({ entry, why: 'untracked by git' });
      continue;
    }
    files[entry] = readFileSync(join(target, entry), 'utf8');
  }
  const theme = { ...meta, files };
  // Non-enumerable so it never leaks into JSON.stringify(payload) or a diff.
  Object.defineProperty(theme, 'skipped', { value: skipped, enumerable: false });
  return theme;
}

// --- snapshots -------------------------------------------------------------

/**
 * Every `full-themes-backup-*.json` in the snapshot directory, newest first.
 * Sorted by mtime, not by the date in the filename, so a re-taken snapshot
 * cannot be shadowed by a stale one with a later-looking name.
 */
export function listSnapshots(dir = SNAPSHOT_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith(SNAPSHOT_GLOB_PREFIX) && f.endsWith('.json'))
    .map((f) => ({ path: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
}

/**
 * Resolve which snapshot to use, in priority order:
 *   1. an explicit path (`--snapshot <path>`, passed in by the caller)
 *   2. $TALKJS_SNAPSHOT
 *   3. the newest `full-themes-backup-*.json` in the snapshot directory
 *
 * Point 3 is deliberate: the old code hardcoded one dated filename, so an
 * operator who followed the README and wrote a fresh `…-<date>.json` silently
 * kept restoring and exporting the *old* one.
 */
export function resolveSnapshotPath(explicit) {
  const chosen = explicit || process.env.TALKJS_SNAPSHOT;
  if (chosen) return resolve(chosen);
  const found = listSnapshots();
  return found.length ? found[0].path : null;
}

/** Pull `--snapshot <path>` out of an argv slice. */
export function snapshotArg(args) {
  const i = args.indexOf('--snapshot');
  return i !== -1 ? args[i + 1] : undefined;
}

/**
 * Load a snapshot, announcing which file it picked. Loudly, every time: the
 * whole class of bug here is a tool quietly acting on the wrong snapshot.
 */
export function loadBackup(explicit) {
  const path = resolveSnapshotPath(explicit);
  if (!path) {
    throw new Error(
      `No theme snapshot found in ${SNAPSHOT_DIR} (looked for ${SNAPSHOT_GLOB_PREFIX}*.json).\n` +
        `  Take one:  node --env-file=.env talkjs-themes/tools/get-themes.mjs\n` +
        `  Or recover from the committed folder instead: talkjs-themes/tools/promote-to-real.mjs`
    );
  }
  if (!existsSync(path)) throw new Error(`No snapshot at ${path}`);
  // A test-app snapshot is never restored or exported for the live app, and
  // a live one never for the test app.
  assertPathForTarget(path, resolveTarget(), 'snapshot');
  const json = JSON.parse(readFileSync(path, 'utf8'));
  console.error(`snapshot: ${path} (${Object.keys(json).length} themes)`);
  return json;
}

/**
 * `loadBackup` for command-line use: prints the (actionable) message and exits
 * 1 instead of dumping a stack trace at an operator who is mid-incident.
 */
export function mustLoadBackup(explicit) {
  try {
    return loadBackup(explicit);
  } catch (e) {
    console.error(`\n${e.message}\n`);
    process.exit(1);
  }
}

/** Write a snapshot into the snapshot directory and return its path. */
export function writeSnapshot(json, { suffix = '', dir = SNAPSHOT_DIR, test = process.env[TARGET_ENV] === 'test' } = {}) {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const path = join(dir, `${SNAPSHOT_GLOB_PREFIX}${stamp}${test ? TEST_SNAPSHOT_MARKER : ''}${suffix}.json`);
  writeFileSync(path, JSON.stringify(json, null, 2) + '\n');
  return path;
}

// --- comparison ------------------------------------------------------------

// Deterministic deep comparison that reports the exact differing path.
export function diffThemes(a, b, path = '') {
  const out = [];
  if (typeof a === 'string' || typeof b === 'string' || a === null || b === null) {
    if (a !== b) out.push(`${path || '<root>'}: differs`);
    return out;
  }
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of [...keys].sort()) {
    if (!(k in (a || {}))) out.push(`${path}/${k}: only in B`);
    else if (!(k in (b || {}))) out.push(`${path}/${k}: only in A`);
    else out.push(...diffThemes(a[k], b[k], `${path}/${k}`));
  }
  return out;
}

/** The git commit the theme folders were read at, for evidence files. */
export function themesGitHead(dir = REPO_THEMES_DIR) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}
