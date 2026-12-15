// Staging check for /messages with the Memberstack test Starter and test Brand.
// Node tooling: never served to a browser. Zero dependencies: it drives system
// Google Chrome over the Chrome DevTools Protocol with Node's built-in
// WebSocket and fetch, and only ever on https://the-starters-3-0.webflow.io.
//
//   hq secrets exec --company the-starters \
//     --only STAGING_STARTER_EMAIL,STAGING_STARTER_PASSWORD,STAGING_BRAND_EMAIL,STAGING_BRAND_PASSWORD \
//     -- node scripts/staging-messages-e2e.mjs
//   node --env-file=../staging-qa/.env scripts/staging-messages-e2e.mjs
//   node scripts/staging-messages-e2e.mjs --canary-only
//   node scripts/staging-messages-e2e.mjs --smoke
//
// Credentials come only from STAGING_STARTER_EMAIL, STAGING_STARTER_PASSWORD,
// STAGING_BRAND_EMAIL and STAGING_BRAND_PASSWORD. Optional
// STAGING_MESSAGES_CONVERSATION_ID opens that conversation for both roles;
// without it each role opens /messages?with=<the other role's member id>.
// CHROME_PATH overrides the Chrome binary.
//
// Output is one `PASS <check>` or `FAIL <check>: <reason>` line per check, then
// a SUMMARY line. It never prints member ids, emails, passwords, tokens,
// conversation ids, page console text, network bodies or message text. It
// never types into the TalkJS composer and never sends a message.
//
// Exit codes: 0 every check passed, 1 a check failed, 2 setup missing
// (credentials or Chrome). Guide: docs/wiring/MESSAGES-CALL-REQUEST-WIRING.md
import { spawn } from 'node:child_process';
import { constants as fsConstants, realpathSync, rmSync } from 'node:fs';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STAGING_ORIGIN = 'https://the-starters-3-0.webflow.io';
export const STAGING_HOST = 'the-starters-3-0.webflow.io';
export const MESSAGES_PATH = '/messages';
export const LOGIN_PATH = '/login';
export const FORBIDDEN_CANARY_TEXT = Object.freeze(['Page not found', 'Application error']);
export const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const EXIT_CODES = Object.freeze({ passed: 0, failed: 1, setup: 2 });
export const ROLES = Object.freeze(['starter', 'brand']);
export const CREDENTIAL_ENV = Object.freeze({
  starter: Object.freeze({ email: 'STAGING_STARTER_EMAIL', password: 'STAGING_STARTER_PASSWORD' }),
  brand: Object.freeze({ email: 'STAGING_BRAND_EMAIL', password: 'STAGING_BRAND_PASSWORD' }),
});
export const CONVERSATION_ENV = 'STAGING_MESSAGES_CONVERSATION_ID';
export const CHROME_ENV = 'CHROME_PATH';
// The same id shapes v3/talkjs-auth-session.js accepts.
export const MEMBER_ID_PATTERN = /^mem_(?:sb_)?[A-Za-z0-9]+$/;
export const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9_:.|~-]{1,1024}$/;
// v3/messages.js passes this clientOwner; other page scripts' calls are ignored.
export const MESSAGES_CLIENT_OWNER = 'messages-v3';
export const PROBE_KEY = '__startersMessagesE2E';

export const CHECK_TIMEOUT_MS = 30000;
const POLL_MS = 250;
const EVAL_TIMEOUT_MS = 10000;
const CDP_TIMEOUT_MS = 30000;
const CHROME_START_TIMEOUT_MS = 30000;
const RUN_TIMEOUT_MS = 6 * 60 * 1000;
const MAX_REASON_LENGTH = 200;
const REDACTED = '[redacted]';

export const CHECKS = Object.freeze({
  canaryStatus: 'canary: GET /messages returns 200',
  canaryText: (text) => `canary: /messages has no "${text}"`,
  credentials: (role) => `setup: ${role} sign-in env vars`,
  distinctAccounts: 'setup: Starter and Brand are different accounts',
  conversationEnv: `setup: ${CONVERSATION_ENV}`,
  chromeFound: 'setup: Chrome found',
  chromeStarted: 'setup: Chrome started with DevTools',
  signedIn: (role) => `${role}: signed in`,
  inboxMounted: (role) => `${role}: TalkJS inbox mounted`,
  authorized: (role) => `${role}: conversation authorized`,
  selected: (role) => `${role}: shared conversation selected`,
  sameConversation: 'starter and brand: same conversation selected',
  smokeLogin: 'smoke: logged-out /messages lands on /login',
  smokeNext: 'smoke: login next points back to /messages',
  smokeProbe: 'smoke: test probe installs in the page',
  run: 'run',
});

const USAGE = [
  'Usage: node scripts/staging-messages-e2e.mjs [--canary-only | --smoke]',
  '  (no flag)      sign in the test Starter and Brand and check /messages for both',
  '  --canary-only  GET /messages only: 200 and no error page text (no browser, no credentials)',
  '  --smoke        open /messages logged out in Chrome and expect /login?next=/messages',
  'Exit codes: 0 all checks passed, 1 a check failed, 2 setup missing.',
].join('\n');

// --- Results and output ------------------------------------------------------

// The current run's sensitive values, so the process-level error handlers
// redact exactly what main() would.
let activeSensitive = new Set();

export const pass = (name) => ({ name, ok: true });
export const fail = (name, reason, { setup = false } = {}) => ({ name, ok: false, reason, setup });

// A failed check whose wait ran out says so.
export function withWait(result, timedOut) {
  if (result.ok || !timedOut) return result;
  return { ...result, reason: `${result.reason} (waited ${CHECK_TIMEOUT_MS / 1000} s)` };
}

const REGEX_PASSES = [
  [/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, '[token]'],
  [/mem_(?:sb_)?[A-Za-z0-9]+/g, '[member-id]'],
  [/[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gi, '[email]'],
  // Long token-like runs (24+ characters with at least one digit).
  [/(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}/g, '[token]'],
];

// Every printed name and reason goes through here. First a structural pass
// replaces every sensitive value the script holds (raw, URL-encoded and
// JSON-escaped, longest first), then a regex pass catches member ids, emails,
// JWTs and long token-like strings it did not know about. The result is one
// bounded line.
export function sanitize(value, sensitive = []) {
  let text = value === undefined || value === null ? '' : String(value);

  const needles = new Set();
  for (const item of sensitive) {
    if (typeof item !== 'string' || item === '') continue;
    needles.add(item);
    try {
      needles.add(encodeURIComponent(item));
    } catch {
      // Lone surrogates cannot be URL-encoded; the raw value is still covered.
    }
    needles.add(JSON.stringify(item).slice(1, -1));
  }
  for (const needle of [...needles].sort((a, b) => b.length - a.length)) {
    text = text.split(needle).join(REDACTED);
  }

  for (const [pattern, replacement] of REGEX_PASSES) {
    text = text.replace(pattern, replacement);
  }

  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length > MAX_REASON_LENGTH) text = `${text.slice(0, MAX_REASON_LENGTH - 1)}…`;
  return text;
}

export function formatLine(result, sensitive = []) {
  const name = sanitize(result.name, sensitive) || 'unnamed check';
  if (result.ok) return `PASS ${name}`;
  return `FAIL ${name}: ${sanitize(result.reason, sensitive) || 'failed'}`;
}

export function formatSummary(results) {
  const passed = results.filter((result) => result.ok).length;
  return `SUMMARY ${passed} passed, ${results.length - passed} failed`;
}

export function exitCodeFor(results) {
  if (results.some((result) => !result.ok && result.setup)) return EXIT_CODES.setup;
  // Nothing checked is not a pass.
  if (results.length === 0) return EXIT_CODES.failed;
  return results.every((result) => result.ok) ? EXIT_CODES.passed : EXIT_CODES.failed;
}

export function errorReason(error) {
  if (!error) return 'unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timed out';
  const message = typeof error.message === 'string' && error.message ? error.message : String(error);
  const code = error.cause && typeof error.cause.code === 'string' ? error.cause.code : '';
  return code ? `${message} (${code})` : message;
}

// --- Arguments and environment -----------------------------------------------

export function parseArgs(argv) {
  const modes = new Set();
  for (const arg of argv) {
    if (arg === '--canary-only') modes.add('canary');
    else if (arg === '--smoke') modes.add('smoke');
    else if (arg === '--help' || arg === '-h') return { mode: 'help' };
    // Echo only flag-shaped arguments: a value typed by mistake may be a secret.
    else throw new Error(/^--?[A-Za-z][A-Za-z-]{0,40}$/.test(arg) ? `unknown argument ${arg}` : 'unknown argument');
  }
  if (modes.size > 1) throw new Error('use only one of --canary-only and --smoke');
  return { mode: modes.size ? [...modes][0] : 'full' };
}

// Reads the credential env vars. The returned `missing` lists and every check
// built from them carry env var NAMES only, never values.
export function parseCredentials(env = {}) {
  const roles = {};
  const missing = {};
  for (const role of ROLES) {
    const names = CREDENTIAL_ENV[role];
    const email = typeof env[names.email] === 'string' ? env[names.email].trim() : '';
    const password = typeof env[names.password] === 'string' ? env[names.password] : '';
    missing[role] = [];
    if (!email) missing[role].push(names.email);
    if (!password) missing[role].push(names.password);
    roles[role] = { email, password };
  }
  const rawConversation = typeof env[CONVERSATION_ENV] === 'string' ? env[CONVERSATION_ENV].trim() : '';
  const conversationId = rawConversation || null;
  return {
    roles,
    missing,
    conversationId,
    conversationValid: conversationId === null || CONVERSATION_ID_PATTERN.test(conversationId),
  };
}

// Every value the script must never print.
export function sensitiveValues(credentials) {
  const values = [];
  for (const role of ROLES) {
    const { email, password } = credentials.roles[role];
    if (email) values.push(email);
    if (password) values.push(password);
  }
  if (credentials.conversationId) values.push(credentials.conversationId);
  return values;
}

export function credentialChecks(credentials) {
  const results = [];
  for (const role of ROLES) {
    const missing = credentials.missing[role];
    results.push(missing.length
      ? fail(CHECKS.credentials(role), `missing ${missing.join(', ')}`, { setup: true })
      : pass(CHECKS.credentials(role)));
  }
  const starterEmail = credentials.roles.starter.email;
  const brandEmail = credentials.roles.brand.email;
  if (starterEmail && brandEmail) {
    results.push(starterEmail.toLowerCase() === brandEmail.toLowerCase()
      ? fail(CHECKS.distinctAccounts, `${CREDENTIAL_ENV.starter.email} and ${CREDENTIAL_ENV.brand.email} name the same account`, { setup: true })
      : pass(CHECKS.distinctAccounts));
  }
  if (credentials.conversationId !== null) {
    results.push(credentials.conversationValid
      ? pass(CHECKS.conversationEnv)
      : fail(CHECKS.conversationEnv, `${CONVERSATION_ENV} is not a valid TalkJS conversation id`, { setup: true }));
  }
  return results;
}

export function resolveChromePath(env = {}) {
  const override = typeof env[CHROME_ENV] === 'string' ? env[CHROME_ENV].trim() : '';
  return { path: override || DEFAULT_CHROME_PATH, fromEnv: Boolean(override) };
}

async function chromeCheck(chrome) {
  try {
    await access(chrome.path, fsConstants.X_OK);
    return pass(CHECKS.chromeFound);
  } catch {
    return fail(CHECKS.chromeFound, chrome.fromEnv
      ? `${CHROME_ENV} does not point to an executable Chrome`
      : `Google Chrome is not at the default macOS path; set ${CHROME_ENV}`, { setup: true });
  }
}

// --- Staging host guard ------------------------------------------------------

export function isStagingUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return false;
  }
  return url.protocol === 'https:'
    && url.hostname === STAGING_HOST
    && url.port === ''
    && url.username === ''
    && url.password === '';
}

// Resolves a path (or URL) against staging and refuses anything else.
export function stagingUrl(pathOrUrl) {
  const url = new URL(String(pathOrUrl), STAGING_ORIGIN);
  if (!isStagingUrl(url.href)) throw new Error('refusing a URL outside the staging site');
  return url.href;
}

export function messagesUrlFor({ conversationId = null, counterpartId = null } = {}) {
  const url = new URL(MESSAGES_PATH, STAGING_ORIGIN);
  if (conversationId) {
    if (!CONVERSATION_ID_PATTERN.test(conversationId)) throw new Error('the conversation id has an invalid shape');
    url.searchParams.set('conversation', conversationId);
  } else if (counterpartId) {
    if (!MEMBER_ID_PATTERN.test(counterpartId)) throw new Error('the counterpart member id has an invalid shape');
    url.searchParams.set('with', counterpartId);
  } else {
    throw new Error('a conversation id or a counterpart member id is required');
  }
  return stagingUrl(url.href);
}

// --- Canary ------------------------------------------------------------------

export function evaluateCanary({ status = null, body = '', error = null } = {}) {
  const noResponse = Boolean(error) || status === null;
  const results = [];
  if (noResponse) results.push(fail(CHECKS.canaryStatus, error ? `request failed: ${error}` : 'no response'));
  else results.push(status === 200 ? pass(CHECKS.canaryStatus) : fail(CHECKS.canaryStatus, `got HTTP ${status}`));
  for (const text of FORBIDDEN_CANARY_TEXT) {
    const name = CHECKS.canaryText(text);
    if (noResponse) results.push(fail(name, 'no page body to check'));
    else results.push(String(body).includes(text) ? fail(name, `the page contains "${text}"`) : pass(name));
  }
  return results;
}

// Same request as `curl -sS <staging>/messages`: one GET, redirects not followed.
export async function fetchCanary(fetchImpl = globalThis.fetch) {
  try {
    const response = await fetchImpl(stagingUrl(MESSAGES_PATH), {
      redirect: 'manual',
      headers: { 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    return evaluateCanary({ status: response.status, body: await response.text() });
  } catch (error) {
    return evaluateCanary({ error: errorReason(error) });
  }
}

// --- Smoke -------------------------------------------------------------------

export function nextPointsToMessages(next) {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//')) return false;
  try {
    const url = new URL(next, STAGING_ORIGIN);
    return isStagingUrl(url.href) && url.pathname === MESSAGES_PATH;
  } catch {
    return false;
  }
}

export function evaluateSmoke(finalHref) {
  let url = null;
  try {
    url = new URL(String(finalHref));
  } catch {
    // Reported below as off the staging site.
  }
  if (!url || !isStagingUrl(url.href)) {
    return [fail(CHECKS.smokeLogin, 'the page ended off the staging site'), fail(CHECKS.smokeNext, 'no login URL to check')];
  }
  if (url.pathname !== LOGIN_PATH) {
    return [fail(CHECKS.smokeLogin, `the page ended on ${url.pathname}`), fail(CHECKS.smokeNext, 'no login URL to check')];
  }
  const next = url.searchParams.get('next');
  return [
    pass(CHECKS.smokeLogin),
    nextPointsToMessages(next)
      ? pass(CHECKS.smokeNext)
      : fail(CHECKS.smokeNext, next ? `next does not point to ${MESSAGES_PATH}` : 'the login URL has no next parameter'),
  ];
}

// --- Signed-in /messages checks (pure evaluation of page state) --------------

export function isTalkJsHost(host) {
  const value = String(host || '').toLowerCase();
  return value === 'talkjs.com' || value.endsWith('.talkjs.com');
}

const onMessagesPage = (state) => Boolean(state && state.onStaging && state.path === MESSAGES_PATH);

function offPageReason(state) {
  if (!state) return 'the page state could not be read';
  if (!state.onStaging) return 'the page left the staging site';
  return `the page is on ${state.path}, not ${MESSAGES_PATH}`;
}

export function inboxSettled(state) {
  if (!onMessagesPage(state)) return false;
  const probe = state.probe || {};
  return Boolean(state.alert || probe.mountFailed || (probe.mounted && state.frameHosts.some(isTalkJsHost)));
}

export function authorizeSettled(state) {
  return onMessagesPage(state) && Boolean(state.probe && (state.probe.authorizedId || state.probe.authorizeFailed));
}

// Settled once the page's select(authorized id) rejected, or once it asked for
// the authorized id and TalkJS reported that conversation selected.
export function selectionSettled(state) {
  if (!onMessagesPage(state) || !state.probe || !state.probe.authorizedId) return false;
  const probe = state.probe;
  return Boolean(probe.selectFailed
    || (probe.selectRequestedId === probe.authorizedId && probe.selectedId === probe.authorizedId));
}

export function evaluateInboxMount(role, state) {
  const name = CHECKS.inboxMounted(role);
  if (!onMessagesPage(state)) return fail(name, offPageReason(state));
  if (state.alert) return fail(name, 'the page shows its "Messages could not load" notice');
  if (!state.hasContainer) return fail(name, `no #talkjs-container on ${MESSAGES_PATH}`);
  const probe = state.probe;
  if (!probe) return fail(name, 'the test probe is missing on the page');
  if (probe.mountFailed) return fail(name, 'inbox.mount() rejected');
  if (!probe.mounted) {
    if (probe.inboxCreated) return fail(name, 'inbox.mount() did not resolve');
    if (probe.openSessionFailed) return fail(name, 'openSession() rejected');
    if (probe.ownerAssigned) return fail(name, 'the page did not create a TalkJS inbox');
    return fail(name, 'the TalkJS session owner never loaded');
  }
  if (!state.frameHosts.some(isTalkJsHost)) return fail(name, 'no TalkJS iframe in #talkjs-container');
  return pass(name);
}

export function evaluateAuthorized(role, state, { conversationId = null } = {}) {
  const name = CHECKS.authorized(role);
  if (!onMessagesPage(state)) return fail(name, offPageReason(state));
  const probe = state.probe;
  if (!probe) return fail(name, 'the test probe is missing on the page');
  if (probe.authorizedId) {
    if (conversationId && probe.authorizedId !== conversationId) {
      return fail(name, `the page authorized a different conversation than ${CONVERSATION_ENV}`);
    }
    return pass(name);
  }
  if (probe.authorizeFailed) return fail(name, 'authorizeConversation() rejected');
  return fail(name, probe.authorizeCalls
    ? 'authorizeConversation() did not resolve'
    : 'the page did not call authorizeConversation()');
}

export function evaluateSelected(role, state) {
  const name = CHECKS.selected(role);
  if (!onMessagesPage(state)) return fail(name, offPageReason(state));
  const probe = state.probe;
  if (!probe || !probe.authorizedId) return fail(name, 'no authorized conversation to compare with');
  if (probe.selectFailed) return fail(name, 'inbox.select() rejected');
  // TalkJS may already show the shared conversation as the most recent one, so
  // the selection event alone does not prove the deep link selected it.
  if (probe.selectRequestedId !== probe.authorizedId) {
    return fail(name, probe.selectCalls
      ? 'inbox.select() was not called with the authorized conversation'
      : 'the page did not call inbox.select()');
  }
  if (probe.selectedId === probe.authorizedId) return pass(name);
  if (!probe.selectedId) return fail(name, 'inbox.select() ran but the inbox reported no selected conversation');
  return fail(name, 'the inbox selected a different conversation than the authorized one');
}

// Compared in Node; the ids themselves are never printed.
export function evaluateSharedConversation(starterSelectedId, brandSelectedId) {
  const name = CHECKS.sameConversation;
  if (!starterSelectedId || !brandSelectedId) return fail(name, 'a role has no selected conversation');
  return starterSelectedId === brandSelectedId
    ? pass(name)
    : fail(name, 'the Starter and the Brand selected different conversations');
}

// --- Functions that run inside the page --------------------------------------
// Serialized with Function.prototype.toString, so each one must be
// self-contained: no references to anything in this module.

// Test-only probe, installed with Page.addScriptToEvaluateOnNewDocument before
// /messages loads. It observes v3/messages.js through the public surface it
// uses (StartersTalkJsSessionOwner.openSession/authorizeConversation, then the
// session's createInbox and the inbox's mount/select/onConversationSelected)
// and records what happened on a non-enumerable window property. Every wrapper
// returns the original result and rethrows the original error; TalkJS
// internals are never patched.
export function installMessagesProbe(win, origin, key, clientOwner) {
  if (!win || win.top !== win || !win.location || win.location.origin !== origin) return;
  if (Object.prototype.hasOwnProperty.call(win, key)) return;

  const state = {
    ownerAssigned: false,
    openSessionCalls: 0,
    sessionOpened: false,
    openSessionFailed: false,
    inboxCreated: false,
    mountCalls: 0,
    mounted: false,
    mountFailed: false,
    authorizeCalls: 0,
    authorizedId: null,
    authorizeFailed: false,
    selectCalls: 0,
    selectRequestedId: null,
    selectFailed: false,
    selectionEvents: 0,
    selectedId: null,
  };
  Object.defineProperty(win, key, { value: state, enumerable: false, configurable: false, writable: false });

  const seen = new WeakSet();
  const lastSelected = new WeakMap();
  let mainInbox = null;

  const isObject = (value) => value !== null && (typeof value === 'object' || typeof value === 'function');
  const quiet = (fn) => (value) => {
    try {
      fn(value);
    } catch (error) {
      // Recording must never disturb the page.
    }
  };

  // Watches a call's outcome without changing it: the same value is returned.
  function observe(result, onValue, onError) {
    if (isObject(result) && typeof result.then === 'function') {
      try {
        result.then(quiet(onValue), quiet(onError));
      } catch (error) {
        // A thenable that refuses a second listener is left alone.
      }
    } else {
      quiet(onValue)(result);
    }
    return result;
  }

  function wrap(target, name, makeWrapper) {
    if (!isObject(target) || typeof target[name] !== 'function') return;
    const own = Object.getOwnPropertyDescriptor(target, name);
    try {
      Object.defineProperty(target, name, {
        value: makeWrapper(target[name]),
        configurable: true,
        writable: true,
        enumerable: own ? own.enumerable : false,
      });
    } catch (error) {
      // Frozen or non-configurable: unobserved, so the checks fail loudly.
    }
  }

  function watchInbox(inbox) {
    if (!isObject(inbox) || seen.has(inbox)) return;
    seen.add(inbox);
    state.inboxCreated = true;
    wrap(inbox, 'mount', (original) => function mount(container) {
      const main = Boolean(container && container.id === 'talkjs-container');
      if (main) {
        mainInbox = inbox;
        state.mountCalls += 1;
        if (lastSelected.has(inbox)) state.selectedId = lastSelected.get(inbox);
      }
      let result;
      try {
        result = original.apply(this, arguments);
      } catch (error) {
        if (main) state.mountFailed = true;
        throw error;
      }
      if (!main) return result;
      return observe(result, () => { state.mounted = true; }, () => { state.mountFailed = true; });
    });
    wrap(inbox, 'select', (original) => function select(conversation) {
      const main = inbox === mainInbox;
      if (main) {
        // The latest call wins: what v3/messages.js asked TalkJS to show.
        state.selectCalls += 1;
        state.selectFailed = false;
        state.selectRequestedId = null;
        quiet(() => {
          const id = isObject(conversation) ? conversation.id : conversation;
          if (typeof id === 'string' && id) state.selectRequestedId = id;
        })();
      }
      let result;
      try {
        result = original.apply(this, arguments);
      } catch (error) {
        if (main) state.selectFailed = true;
        throw error;
      }
      if (!main) return result;
      return observe(result, () => {}, () => { state.selectFailed = true; });
    });
    // Registered before mount, like v3/messages.js, so the first selection is seen.
    if (typeof inbox.onConversationSelected === 'function') {
      try {
        inbox.onConversationSelected(quiet((event) => {
          const conversation = event && event.conversation;
          const id = conversation && typeof conversation.id === 'string' ? conversation.id : null;
          lastSelected.set(inbox, id);
          if (inbox === mainInbox) {
            state.selectedId = id;
            state.selectionEvents += 1;
          }
        }));
      } catch (error) {
        // No listener means no selection is recorded, so the check fails.
      }
    }
  }

  function watchSession(session) {
    if (!isObject(session) || seen.has(session)) return;
    seen.add(session);
    wrap(session, 'createInbox', (original) => function createInbox() {
      const inbox = original.apply(this, arguments);
      quiet(watchInbox)(inbox);
      return inbox;
    });
  }

  function watchOwner(owner) {
    if (!isObject(owner) || seen.has(owner)) return;
    seen.add(owner);
    state.ownerAssigned = true;
    wrap(owner, 'openSession', (original) => function openSession() {
      state.openSessionCalls += 1;
      let result;
      try {
        result = original.apply(this, arguments);
      } catch (error) {
        state.openSessionFailed = true;
        throw error;
      }
      return observe(result, (session) => {
        state.sessionOpened = true;
        watchSession(session);
      }, () => { state.openSessionFailed = true; });
    });
    wrap(owner, 'authorizeConversation', (original) => function authorizeConversation(options) {
      const ours = Boolean(options && options.clientOwner === clientOwner);
      if (ours) state.authorizeCalls += 1;
      let result;
      try {
        result = original.apply(this, arguments);
      } catch (error) {
        if (ours) state.authorizeFailed = true;
        throw error;
      }
      if (!ours) return result;
      return observe(result, (receipt) => {
        const id = receipt && receipt.conversationId;
        if (typeof id === 'string' && id) state.authorizedId = id;
        else state.authorizeFailed = true;
      }, () => { state.authorizeFailed = true; });
    });
  }

  // Stays undefined until the page assigns it, so the
  // `if (window.StartersTalkJsSessionOwner) return` guard in
  // v3/talkjs-auth-session.js behaves exactly as without the probe.
  const existing = win.StartersTalkJsSessionOwner;
  let owner;
  Object.defineProperty(win, 'StartersTalkJsSessionOwner', {
    configurable: true,
    enumerable: true,
    get() {
      return owner;
    },
    set(value) {
      owner = value;
      quiet(watchOwner)(value);
    },
  });
  if (existing !== undefined) {
    owner = existing;
    quiet(watchOwner)(existing);
  }
}

export const PROBE_SOURCE = `(${installMessagesProbe.toString()})(window, ${JSON.stringify(STAGING_ORIGIN)}, ${JSON.stringify(PROBE_KEY)}, ${JSON.stringify(MESSAGES_CLIENT_OWNER)});`;

export function pageMessagesState(origin, key) {
  const probe = Object.prototype.hasOwnProperty.call(window, key) ? window[key] : null;
  const container = document.getElementById('talkjs-container');
  const frameHosts = [];
  if (container) {
    const frames = container.querySelectorAll('iframe');
    for (let i = 0; i < frames.length; i += 1) {
      let host = '';
      try {
        host = new URL(frames[i].src || 'about:blank', location.href).hostname;
      } catch (error) {
        host = '';
      }
      frameHosts.push(host);
    }
  }
  return {
    onStaging: location.origin === origin,
    path: location.pathname,
    hasContainer: Boolean(container),
    alert: Boolean(container && container.querySelector('[role="alert"]')),
    frameHosts,
    probe: probe ? Object.assign({}, probe) : null,
  };
}

export function pageProbeInstalled(key) {
  const descriptor = Object.getOwnPropertyDescriptor(window, key);
  return Boolean(descriptor && !descriptor.enumerable && descriptor.value && typeof descriptor.value.mounted === 'boolean');
}

export function pageLoginReady(origin) {
  return location.origin === origin
    && Boolean(window.$memberstackDom)
    && typeof window.$memberstackDom.loginMemberEmailPassword === 'function';
}

// The email and password arrive as call arguments, never as source text. Only
// a boolean and a short error code come back: no member data, no tokens. A
// refusal is a thrown error; the resolved value's shape is not relied on, and
// getCurrentMember() in Node decides whether the member is signed in.
export async function pageLogin(origin, email, password) {
  if (location.origin !== origin) return { ok: false, code: 'not-on-staging' };
  try {
    await window.$memberstackDom.loginMemberEmailPassword({ email, password });
    return { ok: true };
  } catch (error) {
    const code = error && typeof error.code === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(error.code) ? error.code : '';
    return { ok: false, code };
  }
}

export async function pageCurrentMemberId(origin) {
  if (location.origin !== origin) return null;
  const memberstack = window.$memberstackDom;
  if (!memberstack || typeof memberstack.getCurrentMember !== 'function') return null;
  const response = await memberstack.getCurrentMember();
  const id = response && response.data && response.data.id;
  return typeof id === 'string' && id ? { id } : null;
}

export function pageLocation() {
  return location.href;
}

// --- Chrome and the DevTools Protocol ----------------------------------------

export function chromeArgs(userDataDir) {
  return [
    '--headless',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--use-mock-keychain',
    '--password-store=basic',
    '--mute-audio',
    'about:blank',
  ];
}

const isLocalDevToolsUrl = (value) => /^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/devtools\/browser\/[A-Za-z0-9-]+$/.test(value);

export function parseDevToolsUrl(stderrText) {
  const match = /DevTools listening on (ws:\/\/\S+)/.exec(String(stderrText));
  return match && isLocalDevToolsUrl(match[1]) ? match[1] : null;
}

export function parseDevToolsActivePort(text) {
  const [port = '', path = ''] = String(text).split(/\r?\n/).map((line) => line.trim());
  if (!/^\d+$/.test(port)) return null;
  const url = `ws://127.0.0.1:${port}${path}`;
  return isLocalDevToolsUrl(url) ? url : null;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

class CdpConnection {
  static connect(url, timeoutMs = CDP_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const timer = setTimeout(() => {
        try {
          socket.close();
        } catch {
          // Already closed.
        }
        reject(new Error('the DevTools connection timed out'));
      }, timeoutMs);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new CdpConnection(socket));
      }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('the DevTools connection failed'));
      }, { once: true });
    });
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    socket.addEventListener('message', (event) => this.onMessage(event.data));
    socket.addEventListener('close', () => this.onClose());
  }

  // Never logs: params can carry credentials (Runtime.callFunctionOn arguments).
  send(method, params = {}, sessionId = undefined, timeoutMs = CDP_TIMEOUT_MS) {
    if (this.closed) return Promise.reject(new Error(`${method}: the DevTools connection is closed`));
    const id = this.nextId;
    this.nextId += 1;
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.socket.send(JSON.stringify(message));
    });
  }

  onMessage(data) {
    let message;
    try {
      message = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      return;
    }
    if (message.id === undefined) return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(`${entry.method} failed: ${message.error.message || 'unknown error'}`));
    else entry.resolve(message.result || {});
  }

  onClose() {
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`${entry.method}: the DevTools connection closed`));
    }
    this.pending.clear();
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // Already closed.
    }
  }
}

// Chrome processes and throwaway profiles still open, for cleanup on any exit.
const liveBrowsers = new Set();

function waitForDevToolsUrl(child, userDataDir, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let settled = false;
    let poll = null;
    let timer = null;
    const finish = (error, url) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      if (error) reject(error);
      else resolve(url);
    };
    child.stderr.setEncoding('utf8');
    // Keeps draining after the URL is found so Chrome never blocks on a full pipe.
    child.stderr.on('data', (chunk) => {
      if (settled) return;
      stderr = (stderr + chunk).slice(-65536);
      const url = parseDevToolsUrl(stderr);
      if (url) finish(null, url);
    });
    child.once('error', (error) => finish(new Error(`Chrome did not start (${error.code || 'spawn error'})`)));
    child.once('exit', (code, signal) => finish(new Error(`Chrome exited before DevTools was ready (${signal || code})`)));
    poll = setInterval(async () => {
      try {
        const url = parseDevToolsActivePort(await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8'));
        if (url) finish(null, url);
      } catch {
        // Not written yet.
      }
    }, 200);
    timer = setTimeout(() => finish(new Error('Chrome DevTools did not become ready')), timeoutMs);
  });
}

function hasExited(child) {
  return !child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null;
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (hasExited(child)) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function launchChrome(chromePath) {
  // Headless runs always use a throwaway profile, removed on exit.
  const userDataDir = await mkdtemp(join(tmpdir(), 'staging-messages-e2e-'));
  const browser = { child: null, cdp: null, userDataDir, closed: false };
  liveBrowsers.add(browser);
  try {
    browser.child = spawn(chromePath, chromeArgs(userDataDir), { stdio: ['ignore', 'ignore', 'pipe'] });
    const url = await waitForDevToolsUrl(browser.child, userDataDir, CHROME_START_TIMEOUT_MS);
    browser.cdp = await CdpConnection.connect(url);
    return browser;
  } catch (error) {
    await closeChrome(browser);
    throw error;
  }
}

async function closeChrome(browser) {
  if (!browser || browser.closed) return;
  browser.closed = true;
  if (browser.cdp) {
    await browser.cdp.send('Browser.close', {}, undefined, 5000).catch(() => {});
    browser.cdp.close();
  }
  const { child } = browser;
  if (!hasExited(child) && !(await waitForExit(child, 5000))) {
    child.kill('SIGKILL');
    await waitForExit(child, 5000);
  }
  await rm(browser.userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  liveBrowsers.delete(browser);
}

// For signals, the run watchdog and crashes. Chrome's helper processes keep
// writing to the profile for a moment after the browser process dies, so an
// immediate delete fails (ENOTEMPTY) and leaves the folder behind. Kill, wait
// for the exit, then delete with retries; capped so the process always ends.
const EMERGENCY_CLEANUP_MS = 8000;

function emergencyCleanupThenExit(code) {
  const browsers = [...liveBrowsers];
  for (const browser of browsers) {
    try {
      if (!hasExited(browser.child)) browser.child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
  const cleanup = Promise.all(browsers.map(async (browser) => {
    await waitForExit(browser.child, 5000);
    await rm(browser.userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
    liveBrowsers.delete(browser);
  }));
  const cap = new Promise((done) => setTimeout(done, EMERGENCY_CLEANUP_MS).unref());
  Promise.race([cleanup, cap]).finally(() => process.exit(code));
}

// Synchronous last resort on process exit; normally nothing is left by then.
function emergencyCleanup() {
  for (const browser of liveBrowsers) {
    try {
      if (!hasExited(browser.child)) browser.child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
    try {
      rmSync(browser.userDataDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Best effort; the folder is in the OS temp directory.
    }
  }
  liveBrowsers.clear();
}

// Each role gets its own browser context: separate cookies and storage.
async function openPage(cdp) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  return { browserContextId, targetId, sessionId };
}

async function navigate(cdp, page, pathOrUrl) {
  const url = stagingUrl(pathOrUrl);
  const { errorText } = await cdp.send('Page.navigate', { url }, page.sessionId);
  if (errorText) throw new Error(`navigation failed (${errorText})`);
}

// Calls one of the page functions above in the page's main world. Arguments
// travel as CDP call arguments, so values are never spliced into source text.
async function callInPage(cdp, page, fn, args = [], timeoutMs = EVAL_TIMEOUT_MS) {
  const objectGroup = 'staging-messages-e2e';
  const { result: win } = await cdp.send('Runtime.evaluate', { expression: 'window', objectGroup }, page.sessionId, timeoutMs);
  if (!win || !win.objectId) throw new Error('the page window is not available');
  try {
    const response = await cdp.send('Runtime.callFunctionOn', {
      functionDeclaration: fn.toString(),
      objectId: win.objectId,
      arguments: args.map((value) => ({ value })),
      awaitPromise: true,
      returnByValue: true,
      silent: true,
    }, page.sessionId, timeoutMs);
    if (response.exceptionDetails) throw new Error(`${fn.name} threw in the page`);
    return response.result ? response.result.value : undefined;
  } finally {
    cdp.send('Runtime.releaseObjectGroup', { objectGroup }, page.sessionId).catch(() => {});
  }
}

// Polls a page function until isDone(value) or the timeout. Errors while the
// page navigates are expected and retried.
async function pollPage(cdp, page, fn, args, isDone, { timeoutMs = CHECK_TIMEOUT_MS, onValue = () => {} } = {}) {
  const deadline = Date.now() + timeoutMs;
  let value = null;
  for (;;) {
    try {
      value = await callInPage(cdp, page, fn, args);
      onValue(value);
      if (isDone(value)) return { value, timedOut: false };
    } catch {
      // Navigation in progress or context replaced; try again.
    }
    if (Date.now() >= deadline) return { value, timedOut: true };
    await sleep(POLL_MS);
  }
}

// --- Runs --------------------------------------------------------------------

async function signIn(cdp, page, account, sensitive) {
  await navigate(cdp, page, LOGIN_PATH);
  const ready = await pollPage(cdp, page, pageLoginReady, [STAGING_ORIGIN], (value) => value === true);
  if (ready.value !== true) return { ok: false, reason: `Memberstack did not become ready on ${LOGIN_PATH} (waited ${CHECK_TIMEOUT_MS / 1000} s)` };

  let login = null;
  try {
    login = await callInPage(cdp, page, pageLogin, [STAGING_ORIGIN, account.email, account.password], CHECK_TIMEOUT_MS);
  } catch {
    // The login page may navigate away on success; getCurrentMember() decides.
  }
  if (login && login.ok === false) {
    return { ok: false, reason: login.code ? `Memberstack refused the login (${login.code})` : 'Memberstack refused the login' };
  }

  const member = await pollPage(cdp, page, pageCurrentMemberId, [STAGING_ORIGIN], (value) => Boolean(value && value.id), {
    onValue: (value) => {
      if (value && typeof value.id === 'string') sensitive.add(value.id);
    },
  });
  const id = member.value && member.value.id;
  if (!id || !MEMBER_ID_PATTERN.test(id)) return { ok: false, reason: 'getCurrentMember() returned no member after login' };
  return { ok: true, memberId: id };
}

async function checkMessages(cdp, page, role, target, expectedConversationId, report, sensitive) {
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_SOURCE }, page.sessionId);
  await navigate(cdp, page, messagesUrlFor(target));

  const read = (isDone) => pollPage(cdp, page, pageMessagesState, [STAGING_ORIGIN, PROBE_KEY], isDone, {
    onValue: (state) => {
      const probe = state && state.probe;
      if (!probe) return;
      for (const id of [probe.authorizedId, probe.selectRequestedId, probe.selectedId]) {
        if (id) sensitive.add(String(id));
      }
    },
  });

  const mount = await read(inboxSettled);
  const mounted = withWait(evaluateInboxMount(role, mount.value), mount.timedOut);
  report(mounted);
  if (!mounted.ok) return { selectedId: null, skipped: 'not run: the inbox did not mount' };

  const authorized = await read(authorizeSettled);
  const authorizedResult = withWait(evaluateAuthorized(role, authorized.value, { conversationId: expectedConversationId }), authorized.timedOut);
  report(authorizedResult);
  if (!authorizedResult.ok) return { selectedId: null, skipped: 'not run: the conversation was not authorized' };

  const selected = await read(selectionSettled);
  const selectedResult = withWait(evaluateSelected(role, selected.value), selected.timedOut);
  report(selectedResult);
  return { selectedId: selectedResult.ok ? selected.value.probe.selectedId : null };
}

async function runSignedIn(cdp, credentials, report, sensitive) {
  const roles = {};
  for (const role of ROLES) {
    roles[role] = {
      page: null,
      memberId: null,
      selectedId: null,
      pending: new Set([CHECKS.signedIn(role), CHECKS.inboxMounted(role), CHECKS.authorized(role), CHECKS.selected(role)]),
    };
  }
  const reportFor = (role) => (result) => {
    roles[role].pending.delete(result.name);
    report(result);
  };
  const failRest = (role, reason) => {
    for (const name of roles[role].pending) report(fail(name, reason));
    roles[role].pending.clear();
  };

  // Sign both roles in first: without a fixed conversation id, each role needs
  // the other's member id for /messages?with=.
  for (const role of ROLES) {
    try {
      roles[role].page = await openPage(cdp);
      const outcome = await signIn(cdp, roles[role].page, credentials.roles[role], sensitive);
      if (outcome.ok) {
        roles[role].memberId = outcome.memberId;
        reportFor(role)(pass(CHECKS.signedIn(role)));
      } else {
        reportFor(role)(fail(CHECKS.signedIn(role), outcome.reason));
      }
    } catch (error) {
      reportFor(role)(fail(CHECKS.signedIn(role), errorReason(error)));
    }
  }

  // One role at a time, Starter first, so a ?with= pair is provisioned once.
  for (const role of ROLES) {
    const other = role === 'starter' ? 'brand' : 'starter';
    if (!roles[role].memberId) {
      failRest(role, `not run: ${role} did not sign in`);
      continue;
    }
    let target;
    if (credentials.conversationId) target = { conversationId: credentials.conversationId };
    else if (roles[other].memberId) target = { counterpartId: roles[other].memberId };
    else {
      failRest(role, `not run: ${other} did not sign in, so there is no conversation partner`);
      continue;
    }
    try {
      const outcome = await checkMessages(cdp, roles[role].page, role, target, credentials.conversationId, reportFor(role), sensitive);
      roles[role].selectedId = outcome.selectedId;
      if (outcome.skipped) failRest(role, outcome.skipped);
    } catch (error) {
      failRest(role, errorReason(error));
    }
    failRest(role, 'not run');
  }

  report(evaluateSharedConversation(roles.starter.selectedId, roles.brand.selectedId));

  for (const role of ROLES) {
    if (roles[role].page) {
      await cdp.send('Target.disposeBrowserContext', { browserContextId: roles[role].page.browserContextId }).catch(() => {});
    }
  }
}

async function startChrome(chrome, report) {
  try {
    const browser = await launchChrome(chrome.path);
    report(pass(CHECKS.chromeStarted));
    return browser;
  } catch (error) {
    report(fail(CHECKS.chromeStarted, errorReason(error), { setup: true }));
    return null;
  }
}

async function runFull(env, report, sensitive) {
  const credentials = parseCredentials(env);
  for (const value of sensitiveValues(credentials)) sensitive.add(value);
  const setup = credentialChecks(credentials);
  const chrome = resolveChromePath(env);
  setup.push(await chromeCheck(chrome));
  for (const result of setup) report(result);
  if (setup.some((result) => !result.ok)) return;

  for (const result of await fetchCanary()) report(result);

  const browser = await startChrome(chrome, report);
  if (!browser) return;
  try {
    await runSignedIn(browser.cdp, credentials, report, sensitive);
  } finally {
    await closeChrome(browser);
  }
}

async function runSmoke(env, report) {
  const chrome = resolveChromePath(env);
  const found = await chromeCheck(chrome);
  report(found);
  if (!found.ok) return;

  const browser = await startChrome(chrome, report);
  if (!browser) return;
  const pending = new Set([CHECKS.smokeLogin, CHECKS.smokeNext, CHECKS.smokeProbe]);
  const reportSmoke = (result) => {
    pending.delete(result.name);
    report(result);
  };
  try {
    const page = await openPage(browser.cdp);
    // The same probe the signed-in run uses: the redirect checks below then
    // also prove the page behaves normally with it in place.
    await browser.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_SOURCE }, page.sessionId);
    await navigate(browser.cdp, page, MESSAGES_PATH);
    const landed = await pollPage(browser.cdp, page, pageLocation, [], (href) => {
      try {
        return new URL(href).pathname === LOGIN_PATH;
      } catch {
        return false;
      }
    });
    for (const result of evaluateSmoke(landed.value)) reportSmoke(withWait(result, landed.timedOut));
    const installed = await callInPage(browser.cdp, page, pageProbeInstalled, [PROBE_KEY]);
    reportSmoke(installed === true
      ? pass(CHECKS.smokeProbe)
      : fail(CHECKS.smokeProbe, 'the probe object is missing or enumerable on the staging page'));
  } catch (error) {
    for (const name of pending) report(fail(name, errorReason(error)));
  } finally {
    await closeChrome(browser);
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const sensitive = new Set();
  activeSensitive = sensitive;
  const results = [];
  const report = (result) => {
    results.push(result);
    console.log(formatLine(result, sensitive));
  };

  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    report(fail('arguments', errorReason(error), { setup: true }));
    console.log(USAGE);
    return EXIT_CODES.setup;
  }
  if (args.mode === 'help') {
    console.log(USAGE);
    return EXIT_CODES.passed;
  }

  try {
    if (args.mode === 'canary') {
      for (const result of await fetchCanary()) report(result);
    } else if (args.mode === 'smoke') {
      await runSmoke(env, report);
    } else {
      await runFull(env, report, sensitive);
    }
  } catch (error) {
    report(fail(CHECKS.run, errorReason(error)));
  }
  console.log(formatSummary(results));
  return exitCodeFor(results);
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  // Anything that ends the process before main() settles counts as a failure.
  process.exitCode = EXIT_CODES.failed;
  process.once('exit', emergencyCleanup);
  for (const [signal, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(signal, () => emergencyCleanupThenExit(code));
  }
  // Replaces Node's default crash print (stack and error properties) with one
  // redacted line, so no error path writes unredacted text.
  let crashed = false;
  const onCrash = (error) => {
    if (crashed) return;
    crashed = true;
    const line = `FAIL ${CHECKS.run}: ${sanitize(errorReason(error), activeSensitive) || 'crashed'}\n`;
    process.stdout.write(line, () => emergencyCleanupThenExit(EXIT_CODES.failed));
  };
  process.on('uncaughtException', onCrash);
  process.on('unhandledRejection', onCrash);
  const watchdog = setTimeout(() => {
    const line = `FAIL ${CHECKS.run}: stopped after ${RUN_TIMEOUT_MS / 60000} min\n`;
    process.stdout.write(line, () => emergencyCleanupThenExit(EXIT_CODES.failed));
  }, RUN_TIMEOUT_MS);
  watchdog.unref();
  main().then((code) => {
    process.exitCode = code;
  }, (error) => {
    console.log(`FAIL ${CHECKS.run}: ${sanitize(errorReason(error), activeSensitive)}`);
    process.exitCode = EXIT_CODES.failed;
  });
}
