// Staging check for /messages with the Memberstack test Starter and test Brand.
// Node tooling: never served to a browser. Zero dependencies: it drives system
// Google Chrome over the Chrome DevTools Protocol with Node's built-in
// WebSocket and fetch, and only ever on https://the-starters-3-0.webflow.io.
//
//   node scripts/staging-messages-e2e.mjs --sign-in     # once, by hand
//   node scripts/staging-messages-e2e.mjs               # the full check
//   node scripts/staging-messages-e2e.mjs --canary-only
//   node scripts/staging-messages-e2e.mjs --smoke
//   node scripts/staging-messages-e2e.mjs --forget-sessions [starter|brand]
//   node scripts/staging-messages-e2e.mjs --send-test-card  # owner's go only
//   node scripts/staging-messages-e2e.mjs --read-time [--expect-thursday-5pm]
//   node scripts/staging-messages-e2e.mjs --seed-thursday-5pm  # owner's go only
//   node scripts/staging-messages-e2e.mjs --seed-thursday-5pm --reseed  # owner's go only
//   node scripts/staging-messages-e2e.mjs --local-code --call-request-row
//   node scripts/staging-messages-e2e.mjs --local-code --send-suggested-request  # owner's go only
//
// No passwords. `--sign-in [starter|brand]` opens a visible Chrome window on
// staging /login, a person signs in through Memberstack by hand, and the
// script keeps that role's Chrome profile in <session dir>/<role>. The
// session dir is STAGING_SESSION_DIR, by default
// ~/.starters-staging-qa/messages-sessions, and is refused inside a git work
// tree. A full run reuses both saved profiles in headless Chrome. Optional
// STAGING_MESSAGES_CONVERSATION_ID opens that conversation for both roles;
// without it each role opens /messages?with=<the other role's member id>.
// CHROME_PATH overrides the Chrome binary. Every page it opens has Chrome's
// HTTP cache off (see pageSetupCommands), so a run always tests what staging
// and jsDelivr serve now, never a saved profile's cached copy.
//
// Output is one `PASS <check>` or `FAIL <check>: <reason>` line per check, then
// a SUMMARY line. It never prints member ids, emails, names, plan ids, tokens,
// conversation ids, page console text, network bodies, message text or what a
// session folder holds. It never types into the TalkJS composer, and it sends
// no message except in --send-test-card: that mode runs the full check, then
// posts exactly one call request card as the test Starter through the local
// v3/call-request-adapter.js (US-002 e2e test 1) and reads it back for both
// roles. Run it only with the owner's go. --read-time runs the full check,
// then, in the Starter's /messages page and with the page's own Xano bearer,
// calls the US-003 Xano endpoint talkjs/call-request/read-time/v3 three
// times: the shared conversation (200 with a valid status), the same again
// (cached), and a made-up conversation id (403). It sends no message, but
// the first call may make one OpenAI call on Xano's side. With
// --expect-thursday-5pm it also wants the first answer to be agreed for the
// coming Thursday 17:00 in the Starter's timezone (see comingThursday5pmUtc).
// --seed-thursday-5pm (owner's go only, once) runs the full check, then sends
// the two owner-approved chat messages that set that time up: one as the test
// Starter, then the reply as the test Brand, each through its own page's
// TalkJS session, and reads each back. With --reseed (owner's go only) it
// sends the same pair again, once, and only when the conversation already
// has the pair, the newest pair's Thursday 17:00 has passed, and with a fresh
// pair the row check would expect the next Thursday's suggestion.
//
// US-004, the Starter's call request row. --local-code makes this checker's
// own Chrome serve this checkout's v3/messages.js, messages-calls.js,
// messages-call-request.js and call-request-adapter.js in place of the
// jsDelivr @main copies (DevTools Fetch interception of those four exact
// URLs, nothing else), so staging runs this branch without a merge.
// --call-request-row runs the full check, then on the Starter's page waits
// for the row (TalkJS panel or the overlay), checks both row files carried the
// page tag's query, and decides from the conversation's cards which one state
// the row must show. With no open request from the Starter at the agreed
// Thursday 5pm, it checks the row suggests that time within 5 s of the inbox
// mount and opens and closes the picker; with one, it checks the row shows
// Request sent for exactly that time with Change and Cancel and no
// suggestion, within 5 s. Either way it counts read-time requests from
// DevTools Network events, and on the Brand's page checks there is no row
// and no read-time call. It sends nothing.
// --send-suggested-request (owner's go only, US-004 e2e 3) does all of that,
// then sends the suggested time once through the row's own buttons and checks
// the row shows Request sent for it.
//
// US-007, PostHog. Staging's PostHog is the real project, so every signed-in
// /messages page this checker opens wraps window.posthog.capture before any
// page script runs: call_request_* captures are recorded in the page as
// their name, their property keys and the keys whose value is not allowed
// (checked in the page, never kept), and are never sent; other captures go
// through unchanged. --call-request-row checks one
// call_request_suggestion_shown for the suggestion (no call_request_* event
// with Request sent), --send-suggested-request exactly one call_request_sent
// for its send, and --card-buttons one call_request_book_clicked per Book
// press and one call_request_decline_clicked on the Decline press, before its
// confirm. Every one carries exactly its allowed keys, each with a value it
// may have. It prints names and keys, never a value.
//
// US-005, the call request card. --theme <name> (with --local-code) serves
// messages.js with its TALKJS_THEME line naming that theme, a clone such as
// the-starters-3-0-qa, in this checker's Chrome only. --screenshot <dir>
// (with the full check or --call-request-row) saves one PNG of each role's
// chat pane after its checks into <dir>, a folder outside git, and prints the
// file names only. --screenshot-height <px> makes that tab taller and
// stretches the chat pane (a fixed 45rem on the Messages page) to fill it, in
// the checker's tab only. None of them sends anything.
//
// Exit codes: 0 every check passed, 1 a check failed, 2 setup missing (no
// saved session, Chrome, or a bad argument). Guide:
// docs/wiring/MESSAGES-CALL-REQUEST-WIRING.md
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants as fsConstants, lstatSync, realpathSync, rmSync } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { homedir, hostname as osHostname, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STAGING_ORIGIN = 'https://the-starters-3-0.webflow.io';
export const STAGING_HOST = 'the-starters-3-0.webflow.io';
export const MESSAGES_PATH = '/messages';
export const LOGIN_PATH = '/login';
export const SIGN_IN_PATH = '/login?next=%2Fmessages';
export const FORBIDDEN_CANARY_TEXT = Object.freeze(['Page not found', 'Application error']);
export const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const EXIT_CODES = Object.freeze({ passed: 0, failed: 1, setup: 2 });
export const ROLES = Object.freeze(['starter', 'brand']);
export const CONVERSATION_ENV = 'STAGING_MESSAGES_CONVERSATION_ID';
export const CHROME_ENV = 'CHROME_PATH';
export const SESSION_DIR_ENV = 'STAGING_SESSION_DIR';
export const DEFAULT_SESSION_SUBDIR = join('.starters-staging-qa', 'messages-sessions');
// Written into each role folder by --sign-in. Only a folder holding it counts
// as a saved session, and only such a folder is ever deleted.
export const SESSION_MARKER = '.staging-messages-e2e-session';
const SESSION_MARKER_TEXT = 'Chrome profile kept by scripts/staging-messages-e2e.mjs --sign-in. Remove it with --forget-sessions.\n';
// Throwaway Chrome profiles (smoke) are mkdtemp folders with this prefix.
export const THROWAWAY_PREFIX = 'staging-messages-e2e-';

// The plan-to-role map in v3/messages.js (itself mirrored from
// v3/route-guard.js). A unit test fails if this copy drifts from messages.js.
export const PLAN_ROLES = Object.freeze({
  'pln_free-plan-f6kn0dxz': 'brand-free',
  'pln_new-paid-plan-463h04ph': 'brand-paid',
  'pln_dorxata-test-free-plan-dvcg0k8o': 'talent',
  'pln_dorxata-test-brand-plan-777r02pa': 'brand-paid',
});
// The /messages route guard admits only talent and brand-paid members.
export const ROLE_PLAN_LABELS = Object.freeze({ starter: 'Talent', brand: 'paid Brand' });
const ROLE_ACCOUNT_LABELS = Object.freeze({
  starter: 'the test Starter (Talent plan)',
  brand: 'the test Brand (paid Brand plan)',
});
// The same id shapes v3/talkjs-auth-session.js accepts.
export const MEMBER_ID_PATTERN = /^mem_(?:sb_)?[A-Za-z0-9]+$/;
export const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9_:.|~-]{1,1024}$/;
// v3/messages.js passes this clientOwner; other page scripts' calls are ignored.
export const MESSAGES_CLIENT_OWNER = 'messages-v3';
export const PROBE_KEY = '__startersMessagesE2E';

// --send-test-card. The adapter comes from this checkout, never from jsDelivr,
// and loads under a private window key, so the page's own
// window.StartersCallRequestAdapter (if any) is neither used nor replaced.
export const ADAPTER_PATH = fileURLToPath(new URL('../v3/call-request-adapter.js', import.meta.url));
export const ADAPTER_KEY = '__startersCallRequestAdapterE2E';
// Set in the page before the one send, so a second call there refuses.
export const TEST_CARD_SENT_KEY = '__startersCallRequestTestCardSent';
export const TEST_CARD_BRAND_TZ = 'America/New_York';
export const TEST_CARD_CALL_TYPES = Object.freeze(['free']);
export const TEST_CARD_DAYS_AHEAD = 3;
// The adapter's requestId shape (REQUEST_ID_PATTERN in v3/call-request-adapter.js).
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
// listCards answers that end the wait for the card; others are retried.
const FINAL_READ_REASONS = Object.freeze(['not_allowed', 'invalid', 'off_staging', 'adapter_missing']);
const SEND_TIMEOUT_MS = 30000;
const CARD_POLL_MS = 1000;
const SEND_TEST_CARD_EXTRA_MS = 2 * 60 * 1000;

// --read-time. The US-003 endpoint (Xano workspace 2, group "Call Request AI
// (staging)"); the page function refuses any other URL.
export const READ_TIME_URL = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:2PphXxRT/talkjs/call-request/read-time/v3';
export const READ_TIME_BRAND_TZ = 'America/New_York';
export const READ_TIME_STATUSES = Object.freeze(['agreed', 'proposed', 'none']);
// Prefix of the made-up conversation id the endpoint must refuse.
export const MADE_UP_CONVERSATION_PREFIX = 'e2e_no_such_conversation_';
const READ_TIME_PAGE_TIMEOUT_MS = 90000;
const READ_TIME_FETCH_TIMEOUT_MS = 30000;
const READ_TIME_EXTRA_MS = 2 * 60 * 1000;
const READ_TIME_EXPECT_EXTRA_MS = 60 * 1000;

// --seed-thursday-5pm. The owner approved exactly these two chat messages,
// once, in the shared staging test conversation (2026-12-15): the Starter
// asks, the Brand accepts. Nothing else is ever sent by this mode.
export const SEED_MESSAGES = Object.freeze({
  starter: 'Does Thursday at 5pm work for a call?',
  brand: 'Yes, Thursday 5pm works for me.',
});
// Set in a page before its one send, so a second call there refuses.
export const SEED_SENT_KEY = '__startersThursdaySeedSent';
// The coming Thursday 17:00 (Date#getDay: 0 is Sunday).
export const SEED_WEEKDAY = 4;
export const SEED_HOUR = 17;
const SEED_SEND_TIMEOUT_MS = 30000;
// The page's own wait for TalkJS messages; below EVAL_TIMEOUT_MS so a
// polled read always answers.
const SEED_READ_TIMEOUT_MS = 8000;
const SEED_POLL_MS = 1000;
const SEED_EXTRA_MS = 3 * 60 * 1000;
// Page answers that end a wait for a seed message; others are retried.
const FINAL_SEED_READ_REASONS = Object.freeze(['not_allowed', 'off_staging']);
// The seed is a pair: the Starter's question and the Brand's reply.
const SEED_PAIR = Object.keys(SEED_MESSAGES).length;

// --local-code. Exactly these files, at exactly this jsDelivr folder (what
// staging /messages loads since the 2026-12-15 head switch), are served from
// this checkout in the checker's own Chrome. Nothing else is intercepted.
export const LOCAL_CODE_BASE = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/';
export const LOCAL_CODE_FILES = Object.freeze(['messages.js', 'messages-calls.js', 'messages-call-request.js', 'call-request-adapter.js', 'call-request-card-actions.js']);
export const LOCAL_CODE_DIR = fileURLToPath(new URL('../v3/', import.meta.url));
// The Starter's row files (US-004): the row and the adapter it sends with.
export const CALL_REQUEST_FILES = Object.freeze(['messages-call-request.js', 'call-request-adapter.js']);
// The file only a Starter's page may request.
export const STARTER_ONLY_FILES = Object.freeze(['messages-call-request.js']);
// What a Brand's page loads on staging since US-006: the two Messages files,
// the adapter and the card buttons.
export const BRAND_LOCAL_FILES = Object.freeze(['messages.js', 'messages-calls.js', 'call-request-adapter.js', 'call-request-card-actions.js']);

// --card-buttons (US-006), on the Brand's page. Read only: it presses the
// card's buttons inside the TalkJS chat, closes the Schedule a call chooser
// without picking anything, and confirms Decline only in client mode, where
// the adapter writes nothing.
export const CARD_EVENTS_KEY = '__startersCardButtonsE2E';
export const CARD_BOOK_EVENT = 'starters:call-request-book';
export const CARD_DECLINE_EVENT = 'starters:call-request-decline';
// A card counts as bookable for the check only when booking stays open at
// least this long, so it cannot close while the check runs.
export const CARD_BUTTONS_LEAD_MS = 10 * 60 * 1000;
// Set in the page before the one Decline confirm, so a second press refuses.
export const DECLINE_CONFIRM_KEY = '__startersCardDeclineConfirmed';
export const CHOOSER_MODALS = Object.freeze(['popup-booking-main', 'popup-booking', 'popup-stripe-card']);
const CARD_BUTTONS_WAIT_MS = 20000;
// The booking modals close with an animation: how long the checker waits for
// it, and how many times it asks.
const CHOOSER_CLOSE_WAIT_MS = 1500;
const CHOOSER_CLOSE_TRIES = 4;
// The early Book check holds this availability read (a GET that
// v3/messages-calls.js makes for the selected chat) until after the press.
export const AVAILABILITY_READ_URL = 'https://x08a-5ko8-jj1r.n7c.xano.io/api:KZf7nFnk/profile/starter/calls/v3';
const EARLY_BOOK_WAIT_MS = 1500;
// The stuck Book check keeps that read held for good: Book gives up after
// 10 s (ANSWER_MS in v3/messages-calls.js), so the note is due before this.
const STUCK_BOOK_WAIT_MS = 15000;
const CARD_BUTTONS_EXTRA_MS = 2 * 60 * 1000;

// --theme <name> (with --local-code, US-005): the served v3/messages.js gets
// this one line with the theme name swapped, in this checker's Chrome only, so
// a clone theme (the-starters-3-0-qa) renders on staging. The file in the
// checkout is never changed.
export const MESSAGES_THEME_LINE = "const TALKJS_THEME = 'the-starters-3-0'";
export const THEME_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

// --screenshot <dir> (US-005): after the role's checks, one PNG of its chat
// pane (#talkjs-container), at a fixed desktop size, into a folder outside git.
export const SCREENSHOT_CONTAINER = '#talkjs-container';
export const SCREENSHOT_VIEWPORT = Object.freeze({ width: 1280, height: 900 });
const SCREENSHOT_SETTLE_MS = 2500;
// --screenshot-height <px>: a taller tab for the capture. The Messages page
// gives #talkjs-container a fixed height (Webflow class messages-app_container,
// height 45rem), so a taller tab alone shows no more chat; with this option
// the checker also stretches the pane, in its own tab only, down to the
// bottom of the taller tab, so older messages fit in the capture.
export const SCREENSHOT_HEIGHT_RANGE = Object.freeze({ min: 600, max: 2400 });

// --call-request-row and --send-suggested-request (US-004).
export const ROW_SUGGEST_LIMIT_MS = 5000;
// The row's own panel-to-overlay fallback is 8 s; the wait allows for it.
const ROW_WAIT_MS = 25000;
// After the suggestion shows, how long read-time must stay quiet.
export const ROW_QUIET_MS = 6000;
// The Brand's page is watched this long after its conversation is selected,
// longer than the row's 8 s fallback.
export const BRAND_WATCH_MS = 10000;
const PICKER_WAIT_MS = 20000;
const ROW_EXTRA_MS = 2 * 60 * 1000;
const SUGGESTED_SEND_TIMEOUT_MS = 30000;
const SUGGESTED_EXTRA_MS = 3 * 60 * 1000;
// The panel page carries this marker (v3/messages-call-request.js PANEL_MARKER).
export const PANEL_MARKER = 'starters-call-request-panel';
// Set in the Starter's page before the one suggested send, so a second click refuses.
export const SUGGESTED_SENT_KEY = '__startersSuggestedRequestSent';

// US-007, PostHog. Staging's PostHog posts to the real project, so every
// signed-in /messages page this checker opens wraps window.posthog.capture
// before any page script runs (installCaptureRecorder): call_request_*
// captures are recorded in the page, as their name, their property keys and
// the keys whose value is not one it may be (never a value), and never
// forwarded; every other capture goes through unchanged. Checker only:
// nothing in v3/ knows about it.
export const CAPTURE_RECORDER_KEY = '__startersCallRequestCaptures';
// Marks the recorder's own capture function.
export const CAPTURE_RECORDER_MARK = '__startersE2eCaptureRecorder';
export const CALL_REQUEST_EVENT_PREFIX = 'call_request_';
// The six events (v3/call-request-adapter.js ANALYTICS_EVENTS; a unit test
// fails on drift).
export const CALL_REQUEST_EVENTS = Object.freeze({
  shown: 'call_request_suggestion_shown',
  dismissed: 'call_request_suggestion_dismissed',
  sent: 'call_request_sent',
  cancelled: 'call_request_cancelled',
  book: 'call_request_book_clicked',
  decline: 'call_request_decline_clicked',
});
// What a call_request_* capture may carry: the adapter's ANALYTICS_KEYS,
// and `platform`, which utils/posthog-track.js adds to every event.
export const CALL_REQUEST_EVENT_KEYS = Object.freeze(['role', 'call_types', 'status', 'source', 'hours_until_call', 'platform']);
// The keys each checked event carries, exactly, as the checker's runs make
// them: the suggestion has no call types or status; the send came from the
// suggestion, so it has a source; the Brand's presses have no source.
export const CALL_REQUEST_EVENT_EXPECTED_KEYS = Object.freeze({
  [CALL_REQUEST_EVENTS.shown]: Object.freeze(['hours_until_call', 'platform', 'role', 'source']),
  [CALL_REQUEST_EVENTS.sent]: Object.freeze(['call_types', 'hours_until_call', 'platform', 'role', 'source', 'status']),
  [CALL_REQUEST_EVENTS.book]: Object.freeze(['call_types', 'hours_until_call', 'platform', 'role', 'status']),
  [CALL_REQUEST_EVENTS.decline]: Object.freeze(['call_types', 'hours_until_call', 'platform', 'role', 'status']),
});
// The values each key may carry, checked in the page by the recorder, which
// keeps only the names of the keys that fail (v3/call-request-adapter.js
// analyticsProps; a unit test fails on drift). `role` is the side that sends
// the event; `platform` is what utils/posthog-track.js sets on the staging
// site; `hours_until_call` is a whole number from 0 to
// CALL_REQUEST_MAX_HOURS.
export const CALL_REQUEST_EVENT_ROLES = Object.freeze({
  [CALL_REQUEST_EVENTS.shown]: 'starter',
  [CALL_REQUEST_EVENTS.dismissed]: 'starter',
  [CALL_REQUEST_EVENTS.sent]: 'starter',
  [CALL_REQUEST_EVENTS.cancelled]: 'starter',
  [CALL_REQUEST_EVENTS.book]: 'brand',
  [CALL_REQUEST_EVENTS.decline]: 'brand',
});
export const CALL_REQUEST_EVENT_VALUES = Object.freeze({
  call_types: Object.freeze([Object.freeze(['free']), Object.freeze(['paid']), Object.freeze(['free', 'paid'])]),
  status: Object.freeze(['open', 'replaced', 'cancelled', 'declined', 'expired', 'booked', 'slot_taken', 'call_cancelled']),
  source: Object.freeze(['ai', 'text']),
  platform: Object.freeze(['v3']),
});
export const CALL_REQUEST_MAX_HOURS = 366 * 24;
// The recorder keeps at most this many captures per page.
export const CAPTURE_RECORD_LIMIT = 200;

export const CHECK_TIMEOUT_MS = 30000;
const POLL_MS = 250;
const EVAL_TIMEOUT_MS = 10000;
const CDP_TIMEOUT_MS = 30000;
const CHROME_START_TIMEOUT_MS = 30000;
const RUN_TIMEOUT_MS = 6 * 60 * 1000;
// --sign-in waits this long per role for a person to sign in, polling gently.
export const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
const SIGN_IN_POLL_MS = 2000;
const SIGN_IN_OVERHEAD_MS = 2 * 60 * 1000;
// Lets Memberstack finish writing its cookie and storage before Chrome closes.
const SIGN_IN_SETTLE_MS = 2000;
// A full run calls a saved session expired once Memberstack has reported no
// member for this long.
const LOGGED_OUT_SETTLE_MS = 10000;
// A saved profile gets longer to shut down cleanly than a throwaway one.
const SAVED_PROFILE_CLOSE_MS = 15000;
const THROWAWAY_CLOSE_MS = 5000;
const MAX_REASON_LENGTH = 200;
const REDACTED = '[redacted]';

export const CHECKS = Object.freeze({
  canaryStatus: 'canary: GET /messages returns 200',
  canaryText: (text) => `canary: /messages has no "${text}"`,
  conversationEnv: `setup: ${CONVERSATION_ENV}`,
  sessionDir: 'setup: session folder',
  session: (role) => `setup: ${role} session`,
  chromeFound: 'setup: Chrome found',
  chromeStarted: 'setup: Chrome started with DevTools',
  roleChromeStarted: (role) => `setup: ${role} Chrome started with DevTools`,
  // --sign-in prints `PASS <role>: signed in and session saved` or
  // `FAIL <role>: <reason>`.
  signIn: (role) => role,
  signInSaved: (role) => `${role}: signed in and session saved`,
  forgotten: (role) => `${role}: saved session forgotten`,
  nothingToForget: (role) => `${role}: no saved session`,
  signedIn: (role) => `${role}: signed in`,
  inboxMounted: (role) => `${role}: TalkJS inbox mounted`,
  authorized: (role) => `${role}: conversation authorized`,
  selected: (role) => `${role}: shared conversation selected`,
  sameConversation: 'starter and brand: same conversation selected',
  smokeLogin: 'smoke: logged-out /messages lands on /login',
  smokeNext: 'smoke: login next points back to /messages',
  smokeProbe: 'smoke: test probe installs in the page',
  adapterSource: 'setup: call request adapter source',
  testCardSent: 'starter: test card sent',
  testCardShows: (role) => `${role}: test card shows with call_request custom data`,
  readTimeShared: 'starter: read-time answers 200 with a valid status for the shared conversation',
  readTimeCached: 'starter: read-time answers again from the cache',
  readTimeForeign: 'starter: read-time refuses a made-up conversation with 403',
  readTimeSeedFound: 'starter: the Thursday seed messages are in the conversation',
  readTimeThursday: 'starter: read-time answers agreed for the coming Thursday 5pm',
  seedSent: (role) => `${role}: Thursday seed message sent`,
  seedShows: (role) => `${role}: Thursday seed message shows in the conversation`,
  seedStarterSeen: 'brand: the Starter\'s Thursday seed message shows for the Brand',
  reseedAllowed: 'starter: re-seed allowed: the newest seed\'s Thursday 5pm has passed and the row would suggest the next one',
  localCodeSource: 'setup: local code files',
  localCodeServed: (role) => `${role}: this checkout's Messages code served`,
  localCodeTheme: (theme) => `setup: served messages.js uses theme ${theme}`,
  screenshotDir: 'setup: screenshot folder',
  screenshot: (role) => `${role}: chat pane screenshot saved`,
  rowShows: 'starter: call request row shows',
  rowQuery: 'starter: the row files carry the page tag\'s query',
  // The one state the row must show, decided from the conversation's cards
  // (expectedRowState); null while it is not decided.
  rowExpected: (state) => `starter: expected row state: ${state === 'sent'
    ? 'Request sent for the agreed Thursday 5pm'
    : state === 'suggest' ? 'the agreed Thursday 5pm suggestion' : 'not decided'}`,
  rowSuggests: 'starter: call request row suggests the agreed Thursday 5pm',
  rowInTime: 'starter: the suggestion shows within 5 s of the inbox mount',
  rowReadTime: 'starter: read-time called once on open, then not again without a new message',
  rowPicker: 'starter: the picker opens with the suggested time, ready to send',
  rowSentShows: 'starter: call request row shows Request sent for the agreed Thursday 5pm',
  rowSentControls: 'starter: the row offers Change and Cancel, and no suggestion showed',
  rowSentInTime: 'starter: Request sent for shows within 5 s of the inbox mount',
  brandNoRow: 'brand: no call request row',
  brandNoReadTime: 'brand: no read-time call',
  suggestedSent: 'starter: suggested request sent through the row',
  suggestedShows: 'starter: the row shows Request sent for the suggested time',
  suggestedCard: 'starter: the sent card is the newest open card at the suggested time',
  cardButtonsInstalled: 'brand: card buttons installed as a Brand',
  cardButtonsNotOpen: 'brand: Book this call on a card that is no longer open shows the note and nothing else',
  // Whether the chat holds an open card from the Starter to press (e2e 1, 2).
  cardButtonsOpenCard: (found) => `brand: an open, bookable card from the Starter: ${found ? 'found' : 'not decided'}`,
  cardButtonsBookEvent: 'brand: Book this call raises the book event with the card\'s requestId',
  cardButtonsChooser: 'brand: Book this call opens the Schedule a call chooser (closed again, nothing booked)',
  cardButtonsEarlyBook: 'brand: Book this call pressed while availability is still loading waits, then opens the chooser (closed again, nothing booked)',
  cardButtonsStuckBook: 'brand: Book this call whose availability recheck hangs gives up with a note, and the next press opens the chooser (closed again, nothing booked)',
  cardButtonsDecline: 'brand: Decline asks first, then calls adapter.decline (client mode writes nothing)',
  // US-007: PostHog captures, recorded in the page and never sent.
  rowShownEvent: 'starter: one call_request_suggestion_shown recorded for the suggestion, allowed keys and values only',
  rowNoShownEvent: 'starter: no call_request_* event recorded while the row shows Request sent',
  suggestedSentEvent: 'starter: exactly one call_request_sent recorded for the send, allowed keys and values only',
  cardButtonsBookEvents: 'brand: one call_request_book_clicked recorded per Book this call press, allowed keys and values only',
  cardButtonsDeclineEvent: 'brand: one call_request_decline_clicked recorded on the Decline press, before the confirm, allowed keys and values only',
  run: 'run',
});

const USAGE = [
  'Usage: node scripts/staging-messages-e2e.mjs [--sign-in [starter|brand] | --canary-only | --smoke | --forget-sessions [starter|brand] | --send-test-card | --read-time [--expect-thursday-5pm] | --seed-thursday-5pm [--reseed] | [--local-code [--theme <name>]] [--call-request-row | --send-suggested-request | --card-buttons] [--screenshot <dir> [--screenshot-height <px>]]]',
  '  (no flag)                          check /messages for the test Starter and Brand with their saved sessions',
  '  --sign-in [starter|brand]          open Chrome so a person signs in by hand, then save that session',
  '                                     (no role: Starter, then Brand)',
  '  --canary-only                      GET /messages only: 200 and no error page text (no browser, no sign-in)',
  '  --smoke                            open /messages logged out in Chrome and expect /login?next=/messages',
  '  --forget-sessions [starter|brand]  delete that role\'s saved session (no role: both)',
  '  --send-test-card                   the full check, then SEND ONE call request card as the test Starter',
  '                                     and read it back for both roles (owner\'s go only; TalkJS may email the Brand)',
  '  --read-time                        the full check, then call the Xano read-time endpoint from the Starter\'s page:',
  '                                     shared conversation (200), again (cached), made-up conversation (403)',
  '  --read-time --expect-thursday-5pm  the same, and the first answer must be agreed for the coming Thursday 17:00',
  '                                     in the Starter\'s timezone (run it right after --seed-thursday-5pm)',
  '  --seed-thursday-5pm                the full check, then SENDS TWO chat messages: the Starter asks for Thursday',
  '                                     at 5pm, the Brand accepts (owner\'s go only, once; TalkJS may notify both)',
  '  --seed-thursday-5pm --reseed       the same two messages AGAIN (owner\'s go only, once), only when the newest',
  '                                     pair\'s Thursday 5pm has passed and the row would then suggest the next one',
  '  --local-code                       with the full check, --call-request-row, --send-suggested-request or',
  '                                     --card-buttons: this checker\'s Chrome serves this checkout\'s five Messages files',
  '                                     instead of @main',
  '  --call-request-row                 the full check, then the Starter\'s call request row (panel or overlay, the',
  '                                     row files carry the tag\'s query, then the one state the conversation\'s cards',
  '                                     call for: the Thursday 5pm suggestion within 5 s and the picker, or Request',
  '                                     sent for it with Change and Cancel; read-time count; one PostHog',
  '                                     call_request_suggestion_shown recorded) and no row for the Brand;',
  '                                     sends nothing (read-time may make one OpenAI call on Xano)',
  '  --send-suggested-request           --call-request-row, then SENDS ONE call request card through the row\'s own',
  '                                     buttons and checks Request sent for and exactly one call_request_sent recorded',
  '                                     (owner\'s go only; TalkJS may email the Brand)',
  '  --card-buttons                     the full check, then on the Brand\'s page the card\'s Book this call and Decline',
  '                                     (US-006): Book on a card that is no longer open shows the note; with an open',
  '                                     card, Book raises the event and opens the Schedule a call chooser (closed again,',
  '                                     nothing picked) and Decline asks first, then calls adapter.decline (client mode',
  '                                     only, which writes nothing); one PostHog call_request_book_clicked or',
  '                                     call_request_decline_clicked recorded per press. Sends, books and pays',
  '                                     nothing. Needs no --theme: staging\'s TalkJS app draws the card with the',
  '                                     default the-starters-3-0 theme',
  '  (PostHog)                          every signed-in /messages page records its call_request_* captures in the',
  '                                     page (names, keys and the keys whose value is not allowed; never a value)',
  '                                     and never sends them to PostHog',
  '  --theme <name>                     with --local-code: the served messages.js uses this TalkJS theme (a clone such',
  '                                     as the-starters-3-0-qa); checker only, the checkout is not changed',
  '  --screenshot <dir>                 with the full check, --call-request-row or --card-buttons: after each role\'s',
  '                                     checks, save a PNG of its chat pane into <dir> (outside git); with',
  '                                     --card-buttons also the Brand\'s notes and Decline dialog as they show;',
  '                                     prints file names only',
  '  --screenshot-height <px>           with --screenshot: a tab 1280 x <px> (600 to 2400, default 900), with the chat',
  '                                     pane stretched to its bottom in this tab only, so older messages fit',
  'To switch a role to another account: --forget-sessions <role>, then --sign-in <role>.',
  `Saved sessions live in ${SESSION_DIR_ENV} (default ~/${DEFAULT_SESSION_SUBDIR}), never inside git.`,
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

// A passed check may carry a short detail (the read-time answer kind), printed
// in brackets through the same redaction.
export function formatLine(result, sensitive = []) {
  const name = sanitize(result.name, sensitive) || 'unnamed check';
  if (result.ok) {
    const detail = result.detail ? sanitize(result.detail, sensitive) : '';
    return detail ? `PASS ${name} (${detail})` : `PASS ${name}`;
  }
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

// Flags that take an optional role (`--flag`, `--flag <role>` or
// `--flag=<role>`) and the mode each one selects. No role means both.
const ROLE_FLAGS = Object.freeze({ '--sign-in': 'sign-in', '--forget-sessions': 'forget' });
// The modes --local-code may go with: the ones that open signed-in /messages.
const LOCAL_CODE_MODES = Object.freeze(['full', 'call-request-row', 'send-suggested-request', 'card-buttons']);
// The modes --screenshot may go with: the ones that send nothing.
const SCREENSHOT_MODES = Object.freeze(['full', 'call-request-row', 'card-buttons']);
// What a screenshot shows: the chat pane after a role's checks, or (with
// --card-buttons) the Brand's pane while a card note or the Decline dialog
// is up.
export const SCREENSHOT_MOMENTS = Object.freeze(['chat', 'not-open-note', 'book-note', 'book-checking', 'decline-confirm', 'decline-note']);
// Flags that take a value (`--flag <value>` or `--flag=<value>`). The value is
// never echoed in an error: it may be something typed by mistake.
const VALUE_FLAGS = Object.freeze({ '--theme': 'theme', '--screenshot': 'screenshot', '--screenshot-height': 'screenshotHeight' });

export function parseArgs(argv) {
  const modes = new Set();
  let roles = null;
  let expectThursday = false;
  let localCode = false;
  let reseed = false;
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const flag = Object.keys(ROLE_FLAGS).find((name) => arg === name || arg.startsWith(`${name}=`));
    const valueFlag = Object.keys(VALUE_FLAGS).find((name) => arg === name || arg.startsWith(`${name}=`));
    if (valueFlag) {
      const key = VALUE_FLAGS[valueFlag];
      if (key in values) throw new Error(`use ${valueFlag} once`);
      let value;
      if (arg === valueFlag) {
        value = argv[index + 1];
        index += 1;
      } else value = arg.slice(valueFlag.length + 1);
      if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) throw new Error(`${valueFlag} needs a value`);
      if (key === 'theme' && !THEME_NAME_PATTERN.test(value)) throw new Error('--theme takes a TalkJS theme name, for example the-starters-3-0-qa');
      if (key === 'screenshotHeight') {
        const px = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
        if (!(px >= SCREENSHOT_HEIGHT_RANGE.min && px <= SCREENSHOT_HEIGHT_RANGE.max)) {
          throw new Error(`--screenshot-height takes a whole number of pixels from ${SCREENSHOT_HEIGHT_RANGE.min} to ${SCREENSHOT_HEIGHT_RANGE.max}`);
        }
        values[key] = px;
        continue;
      }
      values[key] = value;
      continue;
    }
    if (arg === '--canary-only') modes.add('canary');
    else if (arg === '--smoke') modes.add('smoke');
    // Exact flag only: it sends a message, so no other spelling selects it.
    else if (arg === '--send-test-card') modes.add('send-test-card');
    // Exact flag only: it sends two chat messages.
    else if (arg === '--seed-thursday-5pm') modes.add('seed-thursday-5pm');
    else if (arg === '--read-time') modes.add('read-time');
    else if (arg === '--call-request-row') modes.add('call-request-row');
    // Exact flag only: it sends a call request card.
    else if (arg === '--send-suggested-request') modes.add('send-suggested-request');
    else if (arg === '--card-buttons') modes.add('card-buttons');
    else if (arg === '--local-code') {
      if (localCode) throw new Error('use --local-code once');
      localCode = true;
    }
    else if (arg === '--expect-thursday-5pm') {
      if (expectThursday) throw new Error('use --expect-thursday-5pm once');
      expectThursday = true;
    }
    // Exact flag only: with --seed-thursday-5pm it sends two chat messages again.
    else if (arg === '--reseed') {
      if (reseed) throw new Error('use --reseed once');
      reseed = true;
    }
    else if (flag) {
      if (modes.has(ROLE_FLAGS[flag])) throw new Error(`use ${flag} once`);
      modes.add(ROLE_FLAGS[flag]);
      let role = arg === flag ? null : arg.slice(flag.length + 1);
      if (role === null && ROLES.includes(argv[index + 1])) {
        role = argv[index + 1];
        index += 1;
      }
      // The value is never echoed: it may be something typed by mistake.
      if (role !== null && !ROLES.includes(role)) throw new Error(`${flag} takes starter or brand`);
      roles = role === null ? [...ROLES] : [role];
    } else if (arg === '--help' || arg === '-h') return { mode: 'help' };
    // Echo only flag-shaped arguments: a value typed by mistake may be a secret.
    else throw new Error(/^--?[A-Za-z][A-Za-z-]{0,40}$/.test(arg) ? `unknown argument ${arg}` : 'unknown argument');
  }
  if (modes.size > 1) throw new Error('use only one of --canary-only, --smoke, --sign-in, --forget-sessions, --send-test-card, --read-time, --seed-thursday-5pm, --call-request-row, --send-suggested-request and --card-buttons');
  const mode = modes.size ? [...modes][0] : 'full';
  if (expectThursday && mode !== 'read-time') throw new Error('use --expect-thursday-5pm only with --read-time');
  if (reseed && mode !== 'seed-thursday-5pm') throw new Error('use --reseed only with --seed-thursday-5pm');
  if (localCode && !LOCAL_CODE_MODES.includes(mode)) throw new Error('use --local-code only with the full check, --call-request-row, --send-suggested-request or --card-buttons');
  if ('theme' in values && !localCode) throw new Error('use --theme only with --local-code');
  if ('screenshot' in values && !SCREENSHOT_MODES.includes(mode)) throw new Error('use --screenshot only with the full check, --call-request-row or --card-buttons');
  if ('screenshotHeight' in values && !('screenshot' in values)) throw new Error('use --screenshot-height only with --screenshot');
  if (expectThursday) return { mode, expect: 'thursday-5pm' };
  if (Object.values(ROLE_FLAGS).includes(mode)) return { mode, roles };
  const result = { mode };
  if (reseed) result.reseed = true;
  if (localCode) result.localCode = true;
  if ('theme' in values) result.theme = values.theme;
  if ('screenshot' in values) result.screenshotDir = values.screenshot;
  if ('screenshotHeight' in values) result.screenshotHeight = values.screenshotHeight;
  return result;
}

// The process watchdog: --sign-in waits for a person, the other modes do not.
export function runTimeoutMs(args) {
  if (args && args.mode === 'sign-in') return args.roles.length * (SIGN_IN_TIMEOUT_MS + SIGN_IN_OVERHEAD_MS);
  if (args && args.mode === 'send-test-card') return RUN_TIMEOUT_MS + SEND_TEST_CARD_EXTRA_MS;
  if (args && args.mode === 'read-time') return RUN_TIMEOUT_MS + READ_TIME_EXTRA_MS + (args.expect ? READ_TIME_EXPECT_EXTRA_MS : 0);
  if (args && args.mode === 'seed-thursday-5pm') return RUN_TIMEOUT_MS + SEED_EXTRA_MS;
  if (args && args.mode === 'call-request-row') return RUN_TIMEOUT_MS + ROW_EXTRA_MS;
  if (args && args.mode === 'send-suggested-request') return RUN_TIMEOUT_MS + ROW_EXTRA_MS + SUGGESTED_EXTRA_MS;
  if (args && args.mode === 'card-buttons') return RUN_TIMEOUT_MS + CARD_BUTTONS_EXTRA_MS;
  return RUN_TIMEOUT_MS;
}

export function parseConversation(env = {}) {
  const raw = typeof env[CONVERSATION_ENV] === 'string' ? env[CONVERSATION_ENV].trim() : '';
  const conversationId = raw || null;
  return { conversationId, valid: conversationId === null || CONVERSATION_ID_PATTERN.test(conversationId) };
}

export function conversationChecks(conversation) {
  if (conversation.conversationId === null) return [];
  return [conversation.valid
    ? pass(CHECKS.conversationEnv)
    : fail(CHECKS.conversationEnv, `${CONVERSATION_ENV} is not a valid TalkJS conversation id`, { setup: true })];
}

// --- Saved sessions ----------------------------------------------------------

export function resolveSessionDir(env = {}, home = homedir()) {
  const raw = typeof env[SESSION_DIR_ENV] === 'string' ? env[SESSION_DIR_ENV].trim() : '';
  if (!raw) return { dir: join(home, DEFAULT_SESSION_SUBDIR), fromEnv: false };
  let expanded = raw;
  if (raw === '~') expanded = home;
  else if (raw.startsWith('~/')) expanded = join(home, raw.slice(2));
  return { dir: resolve(expanded), fromEnv: true };
}

export function sessionFolder(sessionDir, role) {
  if (!ROLES.includes(role)) throw new Error('unknown role');
  return join(sessionDir, role);
}

function hasEntry(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

// The real path of the deepest folder that exists, with the missing rest put
// back, so a folder that is not made yet can still be checked.
function realPathOfNearest(dir) {
  let current = resolve(dir);
  const missing = [];
  for (;;) {
    try {
      return join(realpathSync(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(dir);
      missing.push(basename(current));
      current = parent;
    }
  }
}

// The nearest folder at or above `dir` with a `.git` entry (a folder, or the
// file a linked worktree has), walked on the path as given and on its real
// path, so a symlink cannot hide a work tree. null when there is none.
export function findGitWorkTree(dir) {
  for (const start of new Set([resolve(dir), realPathOfNearest(dir)])) {
    let current = start;
    for (;;) {
      if (hasEntry(join(current, '.git'))) return current;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return null;
}

export function evaluateSessionDir(dir, gitWorkTree) {
  return gitWorkTree
    ? fail(CHECKS.sessionDir, `${dir} is inside a git work tree; set ${SESSION_DIR_ENV} to a folder outside git`, { setup: true })
    : pass(CHECKS.sessionDir);
}

// A saved session can never be committed: its folder is refused inside git.
export function checkSessionDir(env = {}, home = homedir()) {
  const { dir } = resolveSessionDir(env, home);
  return { dir, result: evaluateSessionDir(dir, findGitWorkTree(dir)) };
}

// Chrome's profile lock on macOS and Linux: a symlink named SingletonLock
// whose target is "<hostname>-<pid>".
export function parseSingletonLock(target) {
  const match = /^(.+)-(\d{1,10})$/.exec(String(target || ''));
  if (!match) return null;
  const pid = Number(match[2]);
  return pid > 0 ? { host: match[1], pid } : null;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === 'EPERM');
  }
}

// In use when a live Chrome on this machine holds the lock. A stale lock left
// by a Chrome that died is not: Chrome clears it on its next start.
export function profileInUse(lock, { hostname = osHostname(), isAlive = pidAlive } = {}) {
  return Boolean(lock && lock.host === hostname && isAlive(lock.pid));
}

async function readProfileLock(dir) {
  try {
    return parseSingletonLock(await readlink(join(dir, 'SingletonLock')));
  } catch {
    return null;
  }
}

// Facts about one role folder. Entry names are read to find the marker and
// are never printed.
export async function inspectSessionFolder(dir, lockOptions = {}) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch (error) {
    if (error && error.code === 'ENOENT') return { exists: false, marked: false, empty: true, inUse: false };
    // A file, or a folder this user cannot read: not a saved session.
    return { exists: true, marked: false, empty: false, inUse: false };
  }
  return {
    exists: true,
    marked: entries.includes(SESSION_MARKER),
    empty: entries.length === 0,
    inUse: profileInUse(await readProfileLock(dir), lockOptions),
  };
}

const UNMARKED_REASON = 'the folder was not made by --sign-in, so it is left alone';
const IN_USE_REASON = 'another Chrome has this saved session open; quit it and run again';

export function evaluateSavedSession(role, facts) {
  const name = CHECKS.session(role);
  if (!facts.exists) return fail(name, `not signed in yet (run --sign-in ${role})`, { setup: true });
  if (!facts.marked) return fail(name, UNMARKED_REASON, { setup: true });
  if (facts.inUse) return fail(name, IN_USE_REASON, { setup: true });
  return pass(name);
}

// Makes (or reuses) one role's profile folder for --sign-in: mode 0700, with
// the marker. A non-empty folder without the marker is refused, never reused.
export async function prepareSignInFolder(sessionDir, role, lockOptions = {}) {
  const dir = sessionFolder(sessionDir, role);
  const facts = await inspectSessionFolder(dir, lockOptions);
  if (facts.exists && !facts.marked && !facts.empty) return { error: fail(CHECKS.session(role), UNMARKED_REASON, { setup: true }) };
  if (facts.inUse) return { error: fail(CHECKS.session(role), IN_USE_REASON, { setup: true }) };
  await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  if (!facts.marked) await writeFile(join(dir, SESSION_MARKER), SESSION_MARKER_TEXT, { mode: 0o600 });
  return { dir, createdNow: !facts.exists };
}

// Deletes one role's saved profile, and only when this script made it (the
// marker is there) and no Chrome has it open. Returns what happened.
export async function deleteSavedSession(sessionDir, role, lockOptions = {}) {
  const dir = sessionFolder(sessionDir, role);
  const facts = await inspectSessionFolder(dir, lockOptions);
  if (!facts.exists) return 'none';
  if (!facts.marked) return 'unmarked';
  if (facts.inUse) return 'in-use';
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return 'deleted';
}

// --- Roles -------------------------------------------------------------------

function planRolesOf(member) {
  const connections = member && Array.isArray(member.planConnections) ? member.planConnections : [];
  return connections
    .filter((connection) => connection && (connection.status === 'ACTIVE' || connection.status === 'TRIALING'))
    .map((connection) => PLAN_ROLES[connection.planId])
    .filter(Boolean);
}

// The same rule as roleFamily() in v3/messages.js: active plans collapse to
// 'brand' or 'talent', and a cross-family conflict is null.
export function roleFamily(member) {
  const roles = planRolesOf(member);
  const isBrand = roles.includes('brand-free') || roles.includes('brand-paid');
  const isTalent = roles.includes('talent');
  if (isBrand && isTalent) return null;
  if (isBrand) return 'brand';
  if (isTalent) return 'talent';
  return null;
}

// The Starter must be Talent. The Brand must hold a paid Brand plan, because
// the /messages route guard turns Brand Free members away.
export function memberFitsRole(role, member) {
  const family = roleFamily(member);
  if (role === 'starter') return family === 'talent';
  if (role === 'brand') return family === 'brand' && planRolesOf(member).includes('brand-paid');
  return false;
}

export function signInPrompt(role) {
  return `Sign in as ${ROLE_ACCOUNT_LABELS[role]} in the Chrome window that just opened. Waiting up to ${SIGN_IN_TIMEOUT_MS / 60000} minutes.`;
}

// --sign-in: the account a person signed in with. Fixed reasons only, so no
// id, email, name or plan id can reach the output.
export function evaluateSignInMember(role, member) {
  if (memberFitsRole(role, member)) return pass(CHECKS.signInSaved(role));
  return fail(CHECKS.signIn(role), `signed-in account is not a ${ROLE_PLAN_LABELS[role]} member`);
}

// Full run: the member a saved session restores.
export function evaluateSavedMember(role, member) {
  const name = CHECKS.signedIn(role);
  if (!member) return fail(name, `saved session expired (run --sign-in ${role})`);
  if (!memberFitsRole(role, member)) {
    return fail(name, `the saved account is not a ${ROLE_PLAN_LABELS[role]} member (run --forget-sessions ${role}, then --sign-in ${role})`);
  }
  if (typeof member.id !== 'string' || !MEMBER_ID_PATTERN.test(member.id)) return fail(name, 'getCurrentMember() returned no valid member id');
  return pass(name);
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

// --- Test card (--send-test-card): pure pieces -------------------------------

// The test card's start: TEST_CARD_DAYS_AHEAD days from now, on the hour (UTC).
export function testCardStartUtc(nowMs) {
  const start = new Date(nowMs + TEST_CARD_DAYS_AHEAD * 24 * 3600 * 1000);
  start.setUTCMinutes(0, 0, 0);
  return start.toISOString();
}

// The local adapter file was read and looks like the adapter.
export function evaluateAdapterSource(source) {
  const name = CHECKS.adapterSource;
  if (typeof source !== 'string' || !source) return fail(name, 'could not read v3/call-request-adapter.js', { setup: true });
  if (!source.includes('StartersCallRequestAdapter') || !source.includes('const CALL_REQUEST_MODE = ')) {
    return fail(name, 'v3/call-request-adapter.js does not look like the call request adapter', { setup: true });
  }
  return pass(name);
}

// An adapter reason code is printed only when it has the shape of one.
const reasonCode = (value) => (typeof value === 'string' && /^[a-z][a-z_]{0,40}$/.test(value) ? value : 'an unknown reason');

// What the Starter's page answered for the one send. Fixed reasons only.
export function evaluateTestCardSent(sent) {
  const name = CHECKS.testCardSent;
  if (!sent || typeof sent !== 'object') return fail(name, 'the page returned nothing');
  if (sent.ok !== true) return fail(name, `the adapter answered ${reasonCode(sent.reason)}`);
  if (typeof sent.requestId !== 'string' || !REQUEST_ID_PATTERN.test(sent.requestId)) return fail(name, 'the adapter returned no valid requestId');
  if (sent.type !== 'call_request') return fail(name, 'the sent card is not type call_request');
  if (sent.status !== 'open') return fail(name, 'the sent card is not status open');
  return pass(name);
}

// Done once the newest card is the one sent, or listCards gave a final answer.
export function testCardReadSettled(read, requestId) {
  if (!read || typeof read !== 'object') return false;
  if (read.ok !== true) return FINAL_READ_REASONS.includes(read.reason);
  return Boolean(requestId && read.newest && read.newest.requestId === requestId);
}

// A role's listCards: the newest call request card is the one the Starter
// sent, type call_request, status open. Ids are compared, never printed.
export function evaluateTestCardSeen(role, read, requestId) {
  const name = CHECKS.testCardShows(role);
  if (!read || typeof read !== 'object') return fail(name, 'listCards returned nothing');
  if (read.ok !== true) return fail(name, `listCards answered ${reasonCode(read.reason)}`);
  if (!read.newest) return fail(name, 'no call request card in the conversation');
  if (!requestId || read.newest.requestId !== requestId) return fail(name, 'the newest card is not the one the Starter sent');
  if (read.newest.type !== 'call_request') return fail(name, 'the newest card is not type call_request');
  if (read.newest.status !== 'open') return fail(name, 'the newest card is not status open');
  return pass(name);
}

// --- Read time (--read-time): pure pieces -----------------------------------

// A conversation id with the right shape that no TalkJS app has.
export function madeUpConversationId(randomHex = randomBytes(12).toString('hex')) {
  return `${MADE_UP_CONVERSATION_PREFIX}${randomHex}`;
}

// The answer's kind, for the PASS line: status, reason code, cached. Never
// the quote or the model's reason text (the page does not return them).
function readTimeKind(answer) {
  const parts = [answer.status];
  if (answer.reasonCode) parts.push(answer.reasonCode);
  if (answer.cached) parts.push('cached');
  return parts.join(', ');
}

// A valid answer: a known status; agreed and proposed carry a start time and
// a timezone, none carries no start time.
export function readTimeAnswerProblem(answer) {
  if (!answer || typeof answer !== 'object') return 'the endpoint answered no JSON';
  if (!READ_TIME_STATUSES.includes(answer.status)) return 'the endpoint answered an unknown status';
  if (answer.status === 'none') return answer.hasStartUtc ? 'status none came with a start time' : '';
  if (!answer.startUtcValid) return `status ${answer.status} came without a valid start time`;
  if (!answer.hasTimezone) return `status ${answer.status} came without a timezone`;
  return '';
}

const httpReason = (call) => (call && call.status ? `got HTTP ${call.status}` : 'the request failed');

// (a) The shared conversation: 200 and a valid answer.
export function evaluateReadTimeShared(call) {
  const name = CHECKS.readTimeShared;
  if (!call || call.status !== 200) return fail(name, httpReason(call));
  const problem = readTimeAnswerProblem(call.answer);
  if (problem) return fail(name, problem);
  return { ...pass(name), detail: readTimeKind(call.answer) };
}

// (a again) The same request right after: served from the cache, same status.
export function evaluateReadTimeCached(first, again) {
  const name = CHECKS.readTimeCached;
  if (!again || again.status !== 200) return fail(name, httpReason(again));
  const problem = readTimeAnswerProblem(again.answer);
  if (problem) return fail(name, problem);
  if (again.answer.cached !== true) {
    const code = again.answer.reasonCode;
    return fail(name, code ? `not cached (the endpoint answered ${code})` : 'not cached');
  }
  if (first && first.answer && first.answer.status !== again.answer.status) return fail(name, 'the cached status differs from the first answer');
  if (first && first.answer && (first.answer.startUtc || '') !== (again.answer.startUtc || '')) return fail(name, 'the cached start time differs from the first answer');
  return { ...pass(name), detail: readTimeKind(again.answer) };
}

// (b) A made-up conversation: 403, so the endpoint does not reveal whether
// a conversation exists.
export function evaluateReadTimeForeign(call) {
  const name = CHECKS.readTimeForeign;
  if (!call || call.status !== 403) return fail(name, httpReason(call));
  return pass(name);
}

// --- Thursday 5pm (--seed-thursday-5pm, --expect-thursday-5pm): pure pieces --

const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

// The wall clock at `ms` in `timeZone`: date, time and weekday (0 Sunday).
// Throws a RangeError for a timezone Intl does not know.
export function zonedParts(ms, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  const out = {};
  for (const part of formatter.formatToParts(new Date(ms))) out[part.type] = part.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour) % 24,
    minute: Number(out.minute),
    second: Number(out.second),
    weekday: WEEKDAYS.indexOf(out.weekday),
  };
}

// The UTC ms of a wall-clock time in `timeZone`. Each pass moves the guess by
// the difference between the wall clock it shows and the one wanted, so an
// offset change (DST) between the first guess and the answer is followed.
export function zonedWallToUtcMs({ year, month, day, hour, minute }, timeZone) {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  for (let pass = 0; pass < 4; pass += 1) {
    const shown = zonedParts(guess, timeZone);
    const diff = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, shown.second) - wanted;
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

// The rule --expect-thursday-5pm checks, from when the Starter's seed message
// was sent, read in the Starter's timezone: 17:00 on the coming Thursday.
// Sent Friday to Wednesday: the first Thursday after. Sent on a Thursday
// before 17:00: that same Thursday. Sent on a Thursday at 17:00 or later:
// the Thursday a week later. Returns an ISO time in UTC.
export function comingThursday5pmUtc(sentAtMs, timeZone) {
  const sent = zonedParts(sentAtMs, timeZone);
  let days = (SEED_WEEKDAY - sent.weekday + 7) % 7;
  if (days === 0 && sent.hour * 60 + sent.minute >= SEED_HOUR * 60) days = 7;
  const date = new Date(Date.UTC(sent.year, sent.month - 1, sent.day + days));
  const ms = zonedWallToUtcMs({
    year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: SEED_HOUR, minute: 0,
  }, timeZone);
  return new Date(ms).toISOString();
}

// What a seed send answered. Fixed reasons only.
export function evaluateSeedSent(role, sent) {
  const name = CHECKS.seedSent(role);
  if (!sent || typeof sent !== 'object') return fail(name, 'the page returned nothing');
  if (sent.ok !== true) {
    if (sent.reason === 'already_seeded') return fail(name, 'not sent: the conversation already has this seed message, and the owner approved one seed');
    return fail(name, `the page answered ${reasonCode(sent.reason)}`);
  }
  return pass(name);
}

// One seed message as a role's page reads it. `index` 0 is the Starter's
// message and 1 the Brand's. `fromMe`: this page's member sent the newest
// copy. `sentId`: this run's send returned that id, so it must be the very
// message. `afterIndex`: it must be newer than that other seed message.
export function evaluateSeedMessage(name, read, index, { fromMe, sentId = '', afterIndex = null } = {}) {
  if (!read || typeof read !== 'object') return fail(name, 'the page returned nothing');
  if (read.ok !== true) return fail(name, `the page answered ${reasonCode(read.reason)}`);
  const found = Array.isArray(read.found) ? read.found : [];
  const entry = found[index];
  if (!entry || !entry.count) return fail(name, 'the message is not in the conversation');
  if (entry.fromMe !== fromMe) return fail(name, fromMe ? 'the message shows as sent by the other person' : 'the message shows as sent by this person');
  if (sentId && entry.idSeen !== true) return fail(name, 'the message this run sent is not in the conversation');
  if (afterIndex !== null) {
    const earlier = found[afterIndex];
    if (!earlier || !earlier.count) return fail(name, 'the message it answers is not in the conversation');
    if (!(entry.createdAt > earlier.createdAt)) return fail(name, 'the message is not newer than the message it answers');
  }
  return pass(name);
}

// A polled seed read is done once `evaluate(read)` passes or the page gave a
// final answer.
export function seedReadSettled(read, evaluate) {
  if (!read || typeof read !== 'object') return false;
  if (read.ok !== true) return FINAL_SEED_READ_REASONS.includes(read.reason);
  return evaluate(read).ok;
}

// --expect-thursday-5pm, in the Starter's page: the Starter's seed message
// from the Starter, the Brand's reply from the other person, after it.
export function evaluateThursdaySeedFound(read) {
  const name = CHECKS.readTimeSeedFound;
  const asked = evaluateSeedMessage(name, read, 0, { fromMe: true });
  if (!asked.ok) return fail(name, `the Starter's message: ${asked.reason}`);
  const answered = evaluateSeedMessage(name, read, 1, { fromMe: false, afterIndex: 0 });
  if (!answered.ok) return fail(name, `the Brand's reply: ${answered.reason}`);
  return pass(name);
}

// When the Starter's seed message was sent, from a passing read.
export function seedSentAt(read) {
  const entry = read && Array.isArray(read.found) ? read.found[0] : null;
  return entry && Number.isFinite(entry.createdAt) && entry.createdAt > 0 ? entry.createdAt : null;
}

// --expect-thursday-5pm: the first answer is agreed and starts at the
// expected time. A miss says by how many hours, never the chat.
export function evaluateReadTimeThursday(call, expectedStartUtc) {
  const name = CHECKS.readTimeThursday;
  if (!expectedStartUtc) return fail(name, 'not run: no send time for the Starter\'s seed message');
  if (!call || call.status !== 200) return fail(name, httpReason(call));
  const problem = readTimeAnswerProblem(call.answer);
  if (problem) return fail(name, problem);
  const answer = call.answer;
  if (answer.status !== 'agreed') return fail(name, `the endpoint answered ${readTimeKind(answer)}, not agreed`);
  const got = Date.parse(answer.startUtc || '');
  const want = Date.parse(expectedStartUtc);
  if (got !== want) {
    const hours = Math.round(((got - want) / 3600000) * 4) / 4;
    return fail(name, Number.isFinite(hours)
      ? `the start time is ${hours > 0 ? '+' : ''}${hours} h from the coming Thursday 17:00 in the Starter's timezone`
      : 'the answer has no start time to compare');
  }
  return { ...pass(name), detail: readTimeKind(answer) };
}

// --- Call request row (--local-code, --call-request-row): pure pieces ---------

// The file name when `url` is exactly one of LOCAL_CODE_FILES in
// LOCAL_CODE_BASE (with or without a query, like messages.js?v=...), else null.
export function localCodeFileFor(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return null;
  }
  const base = new URL(LOCAL_CODE_BASE);
  if (parsed.origin !== base.origin || parsed.username || parsed.password) return null;
  return LOCAL_CODE_FILES.find((file) => parsed.pathname === base.pathname + file) || null;
}

// DevTools Fetch patterns: one per file, so no other request is paused.
export function localCodePatterns() {
  return LOCAL_CODE_FILES.map((file) => ({ urlPattern: `${LOCAL_CODE_BASE}${file}*`, requestStage: 'Request' }));
}

// What each local file must contain to count as that file.
const LOCAL_CODE_SIGNATURES = Object.freeze({
  'messages.js': '__startersMessages3Booted',
  'messages-calls.js': 'StartersMessagesCalls',
  'messages-call-request.js': 'StartersMessagesCallRequest',
  'call-request-adapter.js': 'StartersCallRequestAdapter',
  'call-request-card-actions.js': 'StartersCallRequestCardActions',
});

export function evaluateLocalCodeSources(sources) {
  const name = CHECKS.localCodeSource;
  for (const file of LOCAL_CODE_FILES) {
    const source = sources && sources[file];
    if (typeof source !== 'string' || !source) return fail(name, `could not read v3/${file}`, { setup: true });
    if (!source.includes(LOCAL_CODE_SIGNATURES[file])) return fail(name, `v3/${file} does not look like that file`, { setup: true });
  }
  return pass(name);
}

// Which local files a role's page was served. The Starter loads all five;
// the Brand loads the two Messages files, the adapter and the card buttons
// (US-006), never the row.
export function evaluateLocalCodeServed(role, served) {
  const name = CHECKS.localCodeServed(role);
  const count = (file) => (served && Number(served[file])) || 0;
  const wanted = role === 'starter' ? LOCAL_CODE_FILES : BRAND_LOCAL_FILES;
  const missing = wanted.filter((file) => count(file) === 0);
  if (missing.length) return fail(name, `the page did not load ${missing.join(', ')} from this checkout`);
  if (role !== 'starter') {
    const extra = STARTER_ONLY_FILES.filter((file) => count(file) > 0);
    if (extra.length) return fail(name, `the Brand's page loaded ${extra.join(', ')}`);
  }
  return { ...pass(name), detail: wanted.join(', ') };
}

// --theme: the local messages.js with its one TALKJS_THEME line naming
// `theme`, or null when the file does not hold exactly one such line (then
// the run stops at setup rather than serve an unknown theme).
export function withThemeName(source, theme) {
  if (typeof source !== 'string' || typeof theme !== 'string' || !THEME_NAME_PATTERN.test(theme)) return null;
  const parts = source.split(MESSAGES_THEME_LINE);
  if (parts.length !== 2) return null;
  return parts.join(`const TALKJS_THEME = '${theme}'`);
}

export function evaluateLocalCodeTheme(theme, swapped) {
  const name = CHECKS.localCodeTheme(theme);
  return typeof swapped === 'string' && swapped.includes(`const TALKJS_THEME = '${theme}'`)
    ? pass(name)
    : fail(name, 'v3/messages.js does not hold exactly one TALKJS_THEME line to swap', { setup: true });
}

// --screenshot: the folder, with ~ expanded, refused inside a git work tree
// (a screenshot of a member's chat must never be committed).
export function checkScreenshotDir(value, { cwd = process.cwd(), home = homedir() } = {}) {
  const raw = String(value || '').trim();
  const expanded = raw === '~' ? home : raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
  const dir = resolve(cwd, expanded);
  const result = !raw
    ? fail(CHECKS.screenshotDir, 'no folder given', { setup: true })
    : findGitWorkTree(dir)
      ? fail(CHECKS.screenshotDir, 'the folder is inside a git work tree; pick one outside git', { setup: true })
      : pass(CHECKS.screenshotDir);
  return { dir, result };
}

// "starter-chat.20261216-101500.png" (UTC). Dots between the parts keep every
// run of letters, digits and dashes short, so the printed name is never
// mistaken for a token by sanitize().
export function screenshotFileName(role, date = new Date(), moment = 'chat') {
  if (!ROLES.includes(role)) throw new Error('unknown role');
  if (!SCREENSHOT_MOMENTS.includes(moment)) throw new Error('unknown screenshot moment');
  const iso = date.toISOString();
  return `${role}-${moment}.${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}.png`;
}

// A --card-buttons capture of the Brand's pane while a note or the Decline
// dialog shows. The PASS line names the file only.
export const momentCheckName = (moment) => `brand: screenshot of the ${moment.replace(/-/g, ' ')} saved`;
export function evaluateMomentScreenshot(moment, saved) {
  const name = momentCheckName(moment);
  if (!saved || typeof saved.file !== 'string' || !saved.file) return fail(name, (saved && saved.reason) || 'no screenshot was taken');
  return { ...pass(name), detail: saved.file };
}

// The DevTools capture clip for the chat pane's box ({ x, y, width, height }
// in page pixels), or null when the box is missing or empty.
export function screenshotClip(box) {
  if (!box || typeof box !== 'object') return null;
  const values = [box.x, box.y, box.width, box.height].map(Number);
  if (!values.every(Number.isFinite)) return null;
  const [x, y, width, height] = values;
  if (width < 1 || height < 1 || x < 0 || y < 0) return null;
  return { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(width), height: Math.ceil(height), scale: 1 };
}

// The PASS line names the file only, never the folder.
export function evaluateScreenshot(role, saved) {
  const name = CHECKS.screenshot(role);
  if (!saved || typeof saved.file !== 'string' || !saved.file) return fail(name, (saved && saved.reason) || 'no screenshot was taken');
  // With --screenshot-height, the stretched pane's height too, so a run shows
  // the pane really grew.
  const detail = Number.isInteger(saved.paneHeight) ? `${saved.file}, pane ${saved.paneHeight} px` : saved.file;
  return { ...pass(name), detail };
}

// The conversation_id of a read-time POST body, or ''.
export function readTimeConversationOf(postData) {
  try {
    const body = JSON.parse(String(postData || ''));
    return body && typeof body.conversation_id === 'string' ? body.conversation_id : '';
  } catch {
    return '';
  }
}

// The call request file a request URL names (any origin), or null.
export function callRequestFileOf(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return null;
  }
  return CALL_REQUEST_FILES.find((file) => parsed.pathname.endsWith(`/v3/${file}`)) || null;
}

// For a request to v3/messages.js or one of the two call request files (any
// origin): { file, query } with the URL's query string ('' when none), else
// null. Held in this process only; never printed.
export function messagesScriptOf(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return null;
  }
  const file = parsed.pathname.endsWith('/v3/messages.js') ? 'messages.js' : callRequestFileOf(url);
  return file ? { file, query: parsed.search } : null;
}

// The two call request files the Starter's page requested carried the query
// of the messages.js tag before them, so a refresh marker on the tag reaches
// them. `requests` are messagesScriptOf records in request order. Prints a
// yes or no and fixed reasons only: never a URL or a query.
export function evaluateRowFilesQuery(requests) {
  const name = CHECKS.rowQuery;
  let tagQuery = null;
  const seen = new Set();
  for (const request of Array.isArray(requests) ? requests : []) {
    if (!request) continue;
    if (request.file === 'messages.js') {
      tagQuery = typeof request.query === 'string' ? request.query : '';
      continue;
    }
    if (!CALL_REQUEST_FILES.includes(request.file)) continue;
    seen.add(request.file);
    if (tagQuery === null) return fail(name, `${request.file} was requested before messages.js`);
    if (!tagQuery) return fail(name, 'the messages.js tag has no query');
    if (request.query !== tagQuery) return fail(name, `${request.file} did not carry the page tag's query`);
  }
  const missing = CALL_REQUEST_FILES.filter((file) => !seen.has(file));
  if (missing.length) return fail(name, `the page did not request ${missing.join(', ')}`);
  const marker = new URLSearchParams(tagQuery).has('s');
  return { ...pass(name), detail: marker ? 'yes, refresh marker included' : 'yes, the tag has no refresh marker' };
}

const MONTH_NAMES = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);

// The label the row shows for a time, worked out here on its own:
// "Thu, 17 Dec · 5:00 PM" in the Starter's timezone.
export function rowLabel(iso, timeZone) {
  const p = zonedParts(Date.parse(iso), timeZone);
  const hour = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${WEEKDAYS[p.weekday]}, ${p.day} ${MONTH_NAMES[p.month - 1]} · ${hour}:${String(p.minute).padStart(2, '0')} ${p.hour < 12 ? 'AM' : 'PM'}`;
}

// The picker's date and time inputs for a time, in the Starter's timezone.
export function pickerValues(iso, timeZone) {
  const p = zonedParts(Date.parse(iso), timeZone);
  const two = (n) => String(n).padStart(2, '0');
  return { date: `${p.year}-${two(p.month)}-${two(p.day)}`, time: `${two(p.hour)}:${two(p.minute)}` };
}

// The data: page of the row's TalkJS panel.
export function isPanelFrameUrl(url) {
  return typeof url === 'string' && url.startsWith('data:text/html') && url.includes(PANEL_MARKER);
}

export function rowSettled(value) {
  const row = value && value.row;
  return Boolean(row && row.installed && row.conversationSelected && (row.surface === 'panel' || row.surface === 'overlay'));
}

export function evaluateRowShows(value) {
  const name = CHECKS.rowShows;
  if (!value || !value.onStaging) return fail(name, 'the page left the staging site');
  if (!value.apiPresent) return fail(name, 'the page has no call request row (messages-call-request.js did not load)');
  const row = value.row;
  if (!row || !row.installed) return fail(name, 'the row did not install');
  if (!row.conversationSelected) return fail(name, 'the row has no two-person conversation selected');
  if (row.surface !== 'panel' && row.surface !== 'overlay') return fail(name, `the row is still ${row.surface === 'pending' ? 'waiting for the TalkJS panel' : 'not drawn'}`);
  return { ...pass(name), detail: row.surface === 'panel' ? 'TalkJS panel' : 'overlay' };
}

// `visible` is what the row's surface shows: { mode, text }.
export function rowShowsSuggestion(visible, expectedLabel) {
  return Boolean(visible && visible.mode === 'suggest' && typeof visible.text === 'string' && expectedLabel && visible.text.includes(expectedLabel));
}

export function evaluateRowSuggests(visible, expectedLabel) {
  const name = CHECKS.rowSuggests;
  if (!expectedLabel) return fail(name, 'not run: no send time for the Starter\'s seed message');
  if (!visible || typeof visible !== 'object') return fail(name, 'the row could not be read');
  if (rowShowsSuggestion(visible, expectedLabel)) return pass(name);
  if (visible.mode === 'sent') return fail(name, 'the row shows Request sent for, not the suggestion');
  if (visible.mode !== 'suggest') return fail(name, 'the row shows no suggestion');
  return fail(name, 'the row suggests another time');
}

// The row first showed `mode` ('suggest', or 'sent' when the expected state
// is Request sent for) within ROW_SUGGEST_LIMIT_MS of the inbox mount.
export function evaluateRowInTime(value, mode = 'suggest') {
  const sent = mode === 'sent';
  const name = sent ? CHECKS.rowSentInTime : CHECKS.rowInTime;
  const result = (outcome) => (sent ? { ...outcome, slot: CHECKS.rowInTime } : outcome);
  const row = value && value.row;
  const shownAt = row && row.firstShownAt ? Number(row.firstShownAt[sent ? 'sent' : 'suggest']) : 0;
  const mountedAt = value ? Number(value.mountedAt) : 0;
  if (!(mountedAt > 0)) return result(fail(name, 'the inbox mount time was not recorded'));
  if (!(shownAt > 0)) return result(fail(name, sent ? 'Request sent for never showed' : 'the suggestion never showed'));
  const seconds = Math.max(0, shownAt - mountedAt) / 1000;
  if (shownAt - mountedAt > ROW_SUGGEST_LIMIT_MS) return result(fail(name, `it took ${seconds.toFixed(1)} s`));
  return result({ ...pass(name), detail: `${seconds.toFixed(1)} s` });
}

// The row's booked call (Figma G, bookedCall in v3/messages-call-request.js)
// stays until the call ends: start plus 30 minutes for a Free Call, 60 for a
// Paid Call or an unknown type.
export const BOOKED_CALL_MINUTES = Object.freeze({ free: 30, paid: 60 });

// The one state the Starter's row must show, decided from the conversation
// alone (pageRowConversation), never from the row, with the row's own rules
// (openRequest, bookedCall and rowView in v3/messages-call-request.js):
//   'sent'     this Starter's newest open, still-bookable card is at the agreed
//              time, and no chat message newer than it could settle another
//              time (only the seed messages, which agree that time, may be
//              newer). The suggestion would be the open request's own time,
//              which the row never suggests.
//   'suggest'  no open card and no booked call that has not ended; or the
//              newest such card (the open one first) is at another time and
//              older than both messages of the newest seed pair, so the agreed
//              time is the newer word. Only the newest pair counts: a re-seed
//              (--reseed) leaves older pairs behind, and the row pins its
//              suggestion to the newest message holding the AI's quote.
//   null       anything else, including a booked call at the agreed time (the
//              row shows the booked call, which no check reads): the check
//              cannot know what the row should show, and `reason` says why in
//              fixed words.
// `read`: { ok, now, cards: [{ status, startUtc, closesUtc, callType,
// createdAt }], chat: [{ createdAt, seed }] }; `expectedStartUtc`: the agreed
// Thursday 5pm.
export function expectedRowState(read, expectedStartUtc) {
  const expectedAt = Date.parse(expectedStartUtc || '');
  if (!Number.isFinite(expectedAt)) return { state: null, reason: 'no send time for the Starter\'s seed message' };
  if (!read || typeof read !== 'object') return { state: null, reason: 'the conversation could not be read' };
  if (read.ok !== true) return { state: null, reason: `the conversation could not be read (${reasonCode(read.reason)})` };
  const now = Number(read.now);
  if (!(now > 0)) return { state: null, reason: 'the page clock was not read' };
  if (expectedAt <= now) return { state: null, reason: 'the agreed Thursday 5pm has passed' };
  const at = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const cards = (Array.isArray(read.cards) ? read.cards : []).filter(Boolean).slice().sort((a, b) => at(b.createdAt) - at(a.createdAt));
  const chat = (Array.isArray(read.chat) ? read.chat : []).filter(Boolean);
  const open = cards.find((card) => card.status === 'open' && Date.parse(card.closesUtc) > now) || null;
  const callMs = (card) => (card.callType === 'free' ? BOOKED_CALL_MINUTES.free : BOOKED_CALL_MINUTES.paid) * 60000;
  const booked = cards.find((card) => card.status === 'booked' && Date.parse(card.startUtc) + callMs(card) > now) || null;
  // The row never suggests a booked call's own time: with no open request at
  // the agreed time it shows the booked call or the open request at another time.
  if (booked && Date.parse(booked.startUtc) === expectedAt && !(open && Date.parse(open.startUtc) === expectedAt)) {
    return { state: null, reason: 'the Starter has a booked call at the agreed time' };
  }
  const anchor = open || booked;
  if (!anchor) return { state: 'suggest', detail: 'no open request' };
  const what = open ? 'the open request' : 'the booked call';
  const newer = chat.filter((message) => at(message.createdAt) > at(anchor.createdAt));
  if (newer.some((message) => message.seed !== true)) {
    return { state: null, reason: `a chat message newer than ${what} may settle another time` };
  }
  if (open && Date.parse(open.startUtc) === expectedAt) return { state: 'sent', detail: 'open request at the agreed time' };
  const seeds = chat.filter((message) => message.seed === true)
    .sort((a, b) => at(b.createdAt) - at(a.createdAt))
    .slice(0, SEED_PAIR);
  if (seeds.length && seeds.every((message) => at(message.createdAt) > at(anchor.createdAt))) {
    return { state: 'suggest', detail: `${what} is at another time, older than the agreed time` };
  }
  return { state: null, reason: `${open ? 'an open request' : 'a booked call'} at another time is newer than the agreed time` };
}

export function evaluateRowExpected(decision) {
  const slot = CHECKS.rowExpected(null);
  if (!decision || (decision.state !== 'sent' && decision.state !== 'suggest')) {
    return { ...fail(slot, (decision && decision.reason) || 'the expected row state is not decided'), slot };
  }
  return { ...pass(CHECKS.rowExpected(decision.state)), detail: decision.detail || '', slot };
}

// --seed-thursday-5pm --reseed, in the Starter's page, before any send. A
// re-seed goes ahead only when all of these hold:
//   1. the conversation already has the seed pair (the Starter's question,
//      the Brand's reply after it): there is something to follow;
//   2. the coming Thursday 17:00 of the newest Starter seed message, in the
//      page's timezone, has passed: an agreed time still ahead is still
//      checkable, so nothing is sent;
//   3. with a fresh pair sent now, expectedRowState would expect the
//      suggestion for the next Thursday 17:00 (not Request sent, not
//      undecided), so the re-seed can lead to the row checks.
// `seedRead` is pageThursdaySeed's read (with the page's timeZone) and
// `conversation` pageRowConversation's. Returns the check, with `after` (the
// newest seed message's time: the page's send guard lets seed messages up to
// it through and refuses any newer one) when it passes. Fixed reasons only.
export function decideReseed(seedRead, conversation) {
  const name = CHECKS.reseedAllowed;
  const refuse = (reason) => fail(name, `not sent: ${reason}`);
  const found = evaluateThursdaySeedFound(seedRead);
  if (!found.ok) return refuse(`no earlier seed pair to follow (${found.reason})`);
  const sentAt = seedSentAt(seedRead);
  const timeZone = seedRead && typeof seedRead.timeZone === 'string' ? seedRead.timeZone : '';
  if (sentAt === null || !timeZone) return refuse('the page did not give the seed\'s send time and timezone');
  if (!conversation || typeof conversation !== 'object' || conversation.ok !== true) {
    return refuse(`the conversation could not be read (${reasonCode(conversation && conversation.reason)})`);
  }
  const now = Number(conversation.now);
  if (!(now > 0)) return refuse('the page clock was not read');
  let previous;
  let next;
  try {
    previous = comingThursday5pmUtc(sentAt, timeZone);
    next = comingThursday5pmUtc(now, timeZone);
  } catch {
    return refuse('the page timezone is unknown');
  }
  if (Date.parse(previous) > now) return refuse('the newest seed\'s Thursday 5pm is still ahead');
  const chat = Array.isArray(conversation.chat) ? conversation.chat : [];
  const fresh = Array.from({ length: SEED_PAIR }, (_, index) => ({ createdAt: now + SEED_PAIR - index, seed: true }));
  const decision = expectedRowState({ ...conversation, chat: [...fresh, ...chat] }, next);
  if (decision.state === 'sent') return refuse('the Starter already has an open request at the next Thursday 5pm, so the row would show Request sent');
  if (decision.state !== 'suggest') return refuse(`the row check could not decide after a re-seed: ${decision.reason || 'not decided'}`);
  const after = Math.max(...seedRead.found.slice(0, SEED_PAIR).map((entry) => Number(entry.createdAt) || 0));
  return { ...pass(name), detail: decision.detail || '', after };
}

// `visible` (what the surface shows: { mode, text, controls }) is exactly
// Request sent for `expectedLabel`. The Figma row (US-004 restyle) puts
// "Request sent" over the time, so its text runs them together; the older
// one-line row read "Request sent for <time>".
export function rowShowsSent(visible, expectedLabel) {
  return Boolean(visible && visible.mode === 'sent' && typeof visible.text === 'string' && expectedLabel &&
    (visible.text.includes(`Request sent${expectedLabel}`) || visible.text.includes(`Request sent for ${expectedLabel}`)));
}

// The sent row's own words, in either layout.
function showsRequestSent(text) {
  return String(text || '').includes('Request sent');
}

// Expected state 'sent': the surface and the row's own state both show
// Request sent for exactly the agreed time.
export function evaluateRowSent(visible, value, expectedLabel) {
  const name = CHECKS.rowSentShows;
  const result = (outcome) => ({ ...outcome, slot: CHECKS.rowSuggests });
  if (!expectedLabel) return result(fail(name, 'not run: no send time for the Starter\'s seed message'));
  if (!visible || typeof visible !== 'object') return result(fail(name, 'the row could not be read'));
  if (visible.mode === 'suggest') return result(fail(name, 'the row shows a suggestion, not Request sent for'));
  if (visible.mode !== 'sent' || !showsRequestSent(visible.text)) return result(fail(name, 'the row does not show Request sent for'));
  if (!rowShowsSent(visible, expectedLabel)) return result(fail(name, 'the row shows Request sent for another time'));
  const view = value && value.row && value.row.view;
  if (!view || view.mode !== 'sent' || view.label !== expectedLabel) return result(fail(name, 'the row\'s own state is not Request sent for that time'));
  return result(pass(name));
}

// Expected state 'sent': Change and Cancel are on the row, nothing of a
// suggestion is (no Send call request, no dismiss), and the row never showed a
// suggestion during this page load.
export function evaluateRowSentControls(visible, value) {
  const name = CHECKS.rowSentControls;
  const result = (outcome) => ({ ...outcome, slot: CHECKS.rowPicker });
  if (!visible || !Array.isArray(visible.controls)) return result(fail(name, 'the row\'s controls could not be read'));
  const missing = ['change', 'cancel'].filter((control) => !visible.controls.includes(control));
  if (missing.length) return result(fail(name, `the row has no ${missing.map((control) => (control === 'change' ? 'Change' : 'Cancel')).join(' or ')}`));
  const extra = ['open-picker', 'dismiss'].filter((control) => visible.controls.includes(control));
  if (extra.length) return result(fail(name, `the row also offers ${extra.map((control) => (control === 'open-picker' ? 'Send call request' : 'dismiss')).join(' and ')}`));
  const row = value && value.row;
  if (!row || !row.firstShownAt) return result(fail(name, 'the row\'s own state could not be read'));
  if (Number(row.firstShownAt.suggest) > 0) return result(fail(name, 'the row showed a suggestion during this page load'));
  return result(pass(name));
}

// { shared, total, quiet }: read-time POSTs for the shared conversation, in
// all, and during the quiet window after the suggestion showed.
export function evaluateRowReadTime(counts) {
  const name = CHECKS.rowReadTime;
  const shared = Number(counts && counts.shared) || 0;
  const total = Number(counts && counts.total) || 0;
  const quiet = Number(counts && counts.quiet) || 0;
  if (quiet > 0) return fail(name, `${quiet} read-time call(s) with no new message`);
  if (shared === 0) return fail(name, 'no read-time call for the shared conversation');
  if (shared > 1) return fail(name, `${shared} read-time calls for the shared conversation`);
  return { ...pass(name), detail: `${total} on open, ${quiet} after` };
}

export function pickerSettled(value) {
  const row = value && value.row;
  return Boolean(row && row.picker && (row.callTypes !== null || row.callTypesReason));
}

export function evaluatePicker(value, expected) {
  const name = CHECKS.rowPicker;
  const row = value && value.row;
  const picker = row && row.picker;
  if (!picker) return fail(name, 'the picker did not open');
  if (!expected || picker.date !== expected.date || picker.time !== expected.time) return fail(name, 'the picker is not set to the suggested time');
  if (!picker.sendEnabled) {
    return fail(name, row.callTypesReason ? `Send is off (${reasonCode(row.callTypesReason)})` : 'Send is off');
  }
  return { ...pass(name), detail: (row.callTypes || []).join(',') || 'no call types' };
}

export function evaluateBrandNoRow(value, requestedFiles) {
  const name = CHECKS.brandNoRow;
  if (!value || !value.onStaging) return fail(name, 'the page left the staging site');
  if ((requestedFiles || []).includes('messages-call-request.js')) return fail(name, 'the Brand\'s page requested messages-call-request.js');
  if (value.scripts > 0) return fail(name, 'the Brand\'s page has a messages-call-request.js script tag');
  if (value.apiPresent) return fail(name, 'the Brand\'s page has the call request row code');
  if (value.layer) return fail(name, 'the Brand\'s page shows a call request row');
  return pass(name);
}

export function evaluateBrandNoReadTime(count) {
  const name = CHECKS.brandNoReadTime;
  return count === 0 ? pass(name) : fail(name, `${count} read-time call(s) from the Brand's page`);
}

// --- Card buttons (--card-buttons, US-006): pure pieces -----------------------

function classTokens(node) {
  const attributes = node && Array.isArray(node.attributes) ? node.attributes : [];
  for (let i = 0; i + 1 < attributes.length; i += 2) {
    if (attributes[i] === 'class') return String(attributes[i + 1]).split(/\s+/).filter(Boolean);
  }
  return [];
}

// TalkJS scopes a theme's classes by component: the template's `call-card`
// is drawn as `UserMessage__call-card`. A node has theme class `name` when a
// token is `name` or ends in `__name`.
function hasThemeClass(node, name) {
  return classTokens(node).some((token) => token === name || token.endsWith(`__${name}`));
}

// A node's contents in document order: its shadow roots (open or closed),
// a frame's document, then its children.
function domChildren(node) {
  return [
    ...(Array.isArray(node.shadowRoots) ? node.shadowRoots : []),
    ...(node.contentDocument ? [node.contentDocument] : []),
    ...(Array.isArray(node.children) ? node.children : []),
  ];
}

// The first <button> with class `token` inside `node` (shadow roots too).
function buttonIn(node, token) {
  const stack = domChildren(node).reverse();
  while (stack.length) {
    const current = stack.pop();
    if (current.nodeType === 1 && String(current.nodeName).toUpperCase() === 'BUTTON' && hasThemeClass(current, token)) return current.nodeId;
    stack.push(...domChildren(current).reverse());
  }
  return null;
}

/**
 * The call request cards a DevTools DOM tree draws (DOM.getDocument with
 * pierce: true, so shadow roots and same-process frames are in it). Oldest
 * first, as drawn: each { nodeId, book, decline } with the nodeId of the
 * card's Book this call and Decline buttons, or null; and `rows`, how many
 * theme message rows are drawn. Matches TalkJS's scoped class names
 * (hasThemeClass). Reads classes only, never text.
 */
export function cardsInDomTree(root) {
  const cards = [];
  let rows = 0;
  const stack = root ? [root] : [];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (node.nodeType === 1) {
      if (hasThemeClass(node, 'message-row')) rows += 1;
      if (hasThemeClass(node, 'call-card')) {
        cards.push({ nodeId: node.nodeId, book: buttonIn(node, 'call-book'), decline: buttonIn(node, 'call-decline') });
        continue;
      }
    }
    stack.push(...domChildren(node).reverse());
  }
  return { cards, rows };
}

/**
 * Which drawn card to press for each case. `conversation` is
 * pageRowConversation's read with from: 'other' (the Starter's cards, newest
 * first, with the page clock); `domCards` is the TalkJS frame's `list`
 * (oldest first). The newest drawn cards are the newest read cards, so they
 * pair from the end. The template draws the buttons on status open only, so
 * a pair whose buttons do not match its status means the pairing is off.
 * Returns { notOpen, bookable } (each { domIndex, card } or null) or
 * { problem } with a fixed reason.
 */
export function decideCardButtons(conversation, domCards, leadMs = CARD_BUTTONS_LEAD_MS) {
  if (!conversation || conversation.ok !== true) {
    return { problem: `the conversation could not be read${conversation && conversation.reason ? ` (${reasonCode(conversation.reason)})` : ''}` };
  }
  const dom = Array.isArray(domCards) ? domCards : [];
  if (!dom.length) return { problem: 'no call request card is drawn in the chat' };
  const cards = Array.isArray(conversation.cards) ? conversation.cards : [];
  const pairs = cards.slice(0, dom.length).map((card, i) => ({ card, domIndex: dom.length - 1 - i, buttons: Boolean(dom[dom.length - 1 - i] && dom[dom.length - 1 - i].book) }));
  if (pairs.some((pair) => pair.buttons !== (pair.card.status === 'open'))) {
    return { problem: 'the drawn cards do not line up with the conversation\'s cards' };
  }
  const now = Number(conversation.now) || 0;
  const closes = (pair) => Date.parse(pair.card.closesUtc);
  const notOpen = pairs.find((pair) => pair.buttons && closes(pair) <= now) || null;
  const bookable = pairs.find((pair) => pair.buttons && closes(pair) > now + leadMs) || null;
  return { notOpen, bookable };
}

// What the card buttons module reports, read by pageCardButtons.
export function cardButtonsSettled(value) {
  return Boolean(value && value.snapshot && value.snapshot.installed);
}

export function evaluateCardButtonsInstalled(value) {
  const name = CHECKS.cardButtonsInstalled;
  if (!value || !value.onStaging) return fail(name, 'the page left the staging site');
  if (!value.apiPresent) return fail(name, 'the page has no card buttons (call-request-card-actions.js did not load)');
  const snapshot = value.snapshot;
  if (!snapshot || !snapshot.installed) return fail(name, 'the card buttons did not install');
  if (snapshot.role !== 'brand') return fail(name, `the card buttons run as ${snapshot.role === 'starter' ? 'a Starter' : 'no role'}`);
  return { ...pass(name), detail: `${snapshot.mode || 'unknown'} mode, Schedule a call ${snapshot.chooserAvailable ? 'on the page' : 'missing'}` };
}

function cardEventsOf(value, type) {
  return (value && Array.isArray(value.events) ? value.events : []).filter((event) => event && event.type === type);
}

function chooserOpenIn(value) {
  const open = value && value.chooser;
  return Boolean(open && CHOOSER_MODALS.some((name) => open[name] === true));
}

// Which input an `invalid` answer refused, from the module's fixed names.
function refusedField(last) {
  if (!last || !['conversationId', 'messageId', 'custom'].includes(last.field)) return '';
  if (last.field !== 'custom') return ` (${last.field})`;
  return ` (custom, card data ${last.custom === 'missing' ? 'missing from the event' : 'not readable'})`;
}

// e2e 3: after Book on a card that is no longer open, the not-open note
// shows, and no event, chooser or dialog follows.
export function evaluateCardButtonsNotOpen(before, after) {
  const name = CHECKS.cardButtonsNotOpen;
  const snapshot = after && after.snapshot;
  if (!snapshot) return fail(name, 'the card buttons could not be read after the press');
  const last = snapshot.last;
  if (!last || last.action !== 'book') return fail(name, 'the press did not reach the card buttons');
  if (last.result !== 'not_open') return fail(name, `the adapter answered ${reasonCode(last.result)}${refusedField(last)}, not not_open`);
  if (!snapshot.note || snapshot.note !== after.notOpenText) return fail(name, 'the not-open note did not show');
  if (cardEventsOf(after, CARD_BOOK_EVENT).length !== cardEventsOf(before, CARD_BOOK_EVENT).length) return fail(name, 'a book event was raised');
  if (chooserOpenIn(after)) return fail(name, 'the Schedule a call chooser opened');
  if (snapshot.dialog) return fail(name, 'a dialog opened');
  return pass(name);
}

export function evaluateCardButtonsOpenCard(decision) {
  if (decision && decision.bookable) return pass(CHECKS.cardButtonsOpenCard(true));
  const why = decision && decision.problem
    ? decision.problem
    : 'no open card from the test Starter whose booking stays open 10 minutes or more';
  return fail(CHECKS.cardButtonsOpenCard(false), `${why}; e2e 1 and 2 need one fresh open call request card from the test Starter in the shared chat (one --send-test-card run, owner's go, sends one)`);
}

// e2e 1, the event: one book event since the press, for the pressed card,
// with its start time and call types, and nobody took it over.
export function evaluateCardButtonsBookEvent(before, after, requestId) {
  const name = CHECKS.cardButtonsBookEvent;
  const events = cardEventsOf(after, CARD_BOOK_EVENT).slice(cardEventsOf(before, CARD_BOOK_EVENT).length);
  if (events.length === 0) return fail(name, 'no book event was raised');
  if (events.length > 1) return fail(name, `${events.length} book events were raised for one press`);
  const event = events[0];
  if (!requestId || event.requestId !== requestId) return fail(name, 'the event names another card');
  if (!event.startUtc) return fail(name, 'the event has no start time');
  if (!(event.callTypes > 0)) return fail(name, 'the event has no call types');
  return { ...pass(name), detail: `${event.callTypes} call type(s)` };
}

// e2e 1, the chooser: the module opened it (no booking flow took the event),
// the page shows it, and the checker closed it again.
export function evaluateCardButtonsChooser(after, closed) {
  const name = CHECKS.cardButtonsChooser;
  const last = after && after.snapshot && after.snapshot.last;
  if (!last || last.action !== 'book') return fail(name, 'the press did not reach the card buttons');
  if (last.handled) return fail(name, 'a booking flow took the event, so the chooser was not needed');
  if (last.chooser !== 'opened') {
    const schedule = after.schedule || null;
    const why = !schedule ? ''
      : schedule.greyed ? ' (Schedule a call is greyed: the test Starter takes no calls, so there is nothing to book)'
        : !schedule.shown ? ' (Schedule a call is hidden: the test Starter\'s call availability could not be confirmed)'
          : '';
    return fail(name, (after.snapshot.note ? `the chooser did not open: ${after.snapshot.note}` : 'the chooser did not open') + why);
  }
  if (!chooserOpenIn(after)) return fail(name, 'the module says it opened, but no booking modal is open on the page');
  if (!closed || closed.ok !== true) return fail(name, 'the chooser could not be closed again');
  if (closed.stillOpen) return fail(name, 'the chooser is still open after closing it');
  return pass(name);
}

// Book pressed while the chat's availability was still loading (JP's review
// of #1236): no note while it waits, then the chooser opens. `before` is read
// just before the press and `waiting` while the read is still held.
export function evaluateCardButtonsEarlyBook(before, waiting, after, closed) {
  const name = CHECKS.cardButtonsEarlyBook;
  if (!before || !before.snapshot || !before.schedule || before.schedule.shown) return fail(name, 'not decided: availability had already loaded before the press');
  if (!waiting || !waiting.snapshot || !(waiting.snapshot.counts && waiting.snapshot.counts.book > before.snapshot.counts.book)) return fail(name, 'the press did not reach the card buttons');
  if (waiting.snapshot.note) return fail(name, `a note showed while availability was still loading: ${waiting.snapshot.note}`);
  if (chooserOpenIn(waiting)) return fail(name, 'the chooser opened before availability had loaded');
  if (!waiting.snapshot.checking) return fail(name, 'the press looked dead: no "Checking availability" while it waited');
  const opened = evaluateCardButtonsChooser(after, closed);
  return opened.ok ? pass(name) : fail(name, opened.reason);
}

// Book pressed with the recheck held for good (JP's review of #1236,
// 2026-12-23). `waiting` is read while it waits, `gaveUp` once a note shows,
// `late` after the held read got through, and `after` once the second press
// answered.
export function evaluateCardButtonsStuckBook({ before, waiting, gaveUp, late, after, closed } = {}) {
  const name = CHECKS.cardButtonsStuckBook;
  const presses = (value) => (value && value.snapshot && value.snapshot.counts ? value.snapshot.counts.book : 0);
  if (!before || !before.snapshot) return fail(name, 'the card buttons could not be read before the press');
  if (!waiting || presses(waiting) <= presses(before)) return fail(name, 'the press did not reach the card buttons');
  if (!waiting.snapshot.checking) return fail(name, 'the press looked dead: no "Checking availability" while it waited');
  if (chooserOpenIn(waiting)) return fail(name, 'the chooser opened before the recheck had answered');
  const last = gaveUp && gaveUp.snapshot && gaveUp.snapshot.last;
  if (!last || last.action !== 'book' || last.chooser !== 'unavailable' || !gaveUp.snapshot.note) return fail(name, 'Book never gave up on the hung recheck');
  if (gaveUp.snapshot.checking) return fail(name, '"Checking availability" stayed after Book gave up');
  if (!late || chooserOpenIn(late)) return fail(name, 'the late answer opened the chooser by itself');
  if (!after || presses(after) <= presses(waiting)) return fail(name, 'the next press did nothing');
  const opened = evaluateCardButtonsChooser(after, closed);
  return opened.ok ? pass(name) : fail(name, `the next press: ${opened.reason}`);
}

// e2e 2 in client mode: the dialog asked first, the confirm reached the
// adapter, the decline event named the card, and the note says it goes live
// later.
export function evaluateCardButtonsDecline(asked, after, before, requestId) {
  const name = CHECKS.cardButtonsDecline;
  if (!asked || !asked.snapshot || asked.snapshot.dialog !== 'decline') return fail(name, 'Decline did not ask first');
  if (cardEventsOf(asked, CARD_DECLINE_EVENT).length !== cardEventsOf(before, CARD_DECLINE_EVENT).length) return fail(name, 'a decline event was raised before the confirm');
  const snapshot = after && after.snapshot;
  const last = snapshot && snapshot.last;
  if (!last || last.action !== 'decline') return fail(name, 'the confirm did not reach adapter.decline');
  const events = cardEventsOf(after, CARD_DECLINE_EVENT).slice(cardEventsOf(before, CARD_DECLINE_EVENT).length);
  if (events.length !== 1 || !requestId || events[0].requestId !== requestId) return fail(name, 'adapter.decline did not raise one decline event for the card');
  // The guard before the press allows only the checker's own recorder, which
  // never takes the event over; anything else may have declined for real.
  if (last.handled) return fail(name, 'another listener took the decline over, which this check must never let happen');
  if (last.result !== 'backend_not_connected') return fail(name, `the adapter answered ${reasonCode(last.result)}, not backend_not_connected`);
  if (!snapshot.note || snapshot.note !== after.notConnectedText) return fail(name, 'the goes-live note did not show');
  if (snapshot.dialog) return fail(name, 'the dialog stayed open');
  return { ...pass(name), detail: 'client mode, nothing written' };
}

// Before Decline is pressed: the page's window must hold exactly one
// starters:call-request-decline listener, the checker's own recorder (which
// never calls preventDefault). Any other listener, such as JP's booking flow
// once it lands, could take the confirm over and decline for real, client
// mode or not. `count` comes from DevTools' DOMDebugger.getEventListeners
// (null when it could not be read): it fails closed.
export function declineListenersGuard(count) {
  if (count === 1) return { ok: true };
  if (!Number.isInteger(count) || count < 0) return { ok: false, reason: 'not run: the page\'s decline listeners could not be read, so the confirm could reach another flow' };
  if (count === 0) return { ok: false, reason: 'not run: the checker\'s own decline recorder is missing' };
  return { ok: false, reason: `not run: ${count - 1} other listener(s) on the decline event could take the decline over for real; this check never declines for real` };
}

// What the row reported after the one Send click.
export function suggestedSendSettled(value) {
  const row = value && value.row;
  if (!row) return false;
  if (row.view && row.view.mode === 'sent' && !row.dialog) return true;
  return Boolean(row.picker && row.picker.lastResult && row.picker.lastResult !== 'ok');
}

export function evaluateSuggestedSent(click, value, expectedLabel) {
  const name = CHECKS.suggestedSent;
  if (!click || click.ok !== true) return fail(name, `the Send button was not pressed (${reasonCode(click && click.reason)})`);
  const row = value && value.row;
  if (!row) return fail(name, 'the row could not be read after Send');
  if (row.picker && row.picker.lastResult && row.picker.lastResult !== 'ok') return fail(name, `the adapter answered ${reasonCode(row.picker.lastResult)}`);
  if (!row.view || row.view.mode !== 'sent') return fail(name, 'the row did not switch to Request sent for');
  if (row.view.label !== expectedLabel) return fail(name, 'the row switched to another time');
  return pass(name);
}

export function evaluateSuggestedShows(visible, expectedLabel) {
  const name = CHECKS.suggestedShows;
  if (!visible || typeof visible !== 'object') return fail(name, 'the row could not be read');
  if (visible.mode !== 'sent' || !showsRequestSent(visible.text)) return fail(name, 'the row does not show Request sent for');
  if (!String(visible.text).includes(expectedLabel)) return fail(name, 'the row shows Request sent for another time');
  return pass(name);
}

export function evaluateSuggestedCard(read, expectedStartUtc) {
  const name = CHECKS.suggestedCard;
  if (!read || typeof read !== 'object') return fail(name, 'listCards returned nothing');
  if (read.ok !== true) return fail(name, `listCards answered ${reasonCode(read.reason)}`);
  if (!read.newest) return fail(name, 'no call request card in the conversation');
  if (read.newest.status !== 'open') return fail(name, 'the newest card is not open');
  if (Date.parse(read.newest.startUtc) !== Date.parse(expectedStartUtc)) return fail(name, 'the newest card is not at the suggested time');
  return pass(name);
}

// Wraps the local adapter so it loads under ADAPTER_KEY as a non-enumerable,
// read-only window property, and only in the top frame of the staging origin.
// The adapter's own export check sees `module` and so leaves
// window.StartersCallRequestAdapter alone. Evaluates to true once loaded.
export function adapterInjectionSource(adapterSource, origin = STAGING_ORIGIN, key = ADAPTER_KEY) {
  return [
    '(function () {',
    `  if (window.top !== window || location.origin !== ${JSON.stringify(origin)}) return false;`,
    `  if (Object.prototype.hasOwnProperty.call(window, ${JSON.stringify(key)})) return true;`,
    '  var module = { exports: {} };',
    String(adapterSource),
    '  ;var api = module.exports;',
    '  if (!api || typeof api.create !== "function") return false;',
    `  Object.defineProperty(window, ${JSON.stringify(key)}, { value: api, enumerable: false, configurable: false, writable: false });`,
    '  return true;',
    '})()',
  ].join('\n');
}

// --- PostHog captures (US-007): pure pieces -----------------------------------

// A property key printed as itself only when it looks like one of ours.
const PRINTABLE_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const KNOWN_EVENT_NAMES = Object.freeze(Object.values(CALL_REQUEST_EVENTS));

// Why the recorded captures cannot be judged, or ''.
export function capturesProblem(value) {
  if (!value || typeof value !== 'object' || value.onStaging !== true) return 'the page\'s captures could not be read';
  if (value.installed !== true) return 'the capture recorder is not in the page';
  if (value.active !== true) return 'the capture recorder is not on window.posthog.capture (PostHog missing from the page?)';
  if (value.dropped) return `the capture recorder dropped ${value.dropped} capture(s)`;
  if (!Array.isArray(value.events)) return 'the page\'s captures could not be read';
  return '';
}

const eventsNamed = (value, name) => value.events.filter((event) => event && event.name === name);

// The names recorded besides `allowed`, printable: known names as
// themselves, anything else as [other].
function strayNames(value, allowed) {
  const stray = new Set();
  for (const event of value.events) {
    const name = event && event.name;
    if (!allowed.includes(name)) stray.add(KNOWN_EVENT_NAMES.includes(name) ? name : '[other]');
  }
  return [...stray].sort();
}

// What is wrong with the properties of these events, or ''. Every key must
// be in CALL_REQUEST_EVENT_KEYS, the event must carry exactly its expected
// keys, and the recorder must have found every value one it may be (it
// keeps the names of the keys whose value is not, never the value).
function keysProblem(events, eventName) {
  const outside = new Set();
  const badValues = new Set();
  let unchecked = false;
  const expected = CALL_REQUEST_EVENT_EXPECTED_KEYS[eventName] || [];
  for (const event of events) {
    const keys = Array.isArray(event.keys) ? event.keys : [];
    for (const key of keys) {
      if (!CALL_REQUEST_EVENT_KEYS.includes(key)) outside.add(PRINTABLE_KEY.test(key) ? key : '[other]');
    }
    if (Array.isArray(event.bad)) {
      for (const key of event.bad) badValues.add(PRINTABLE_KEY.test(key) ? key : '[other]');
    } else {
      unchecked = true;
    }
    if (outside.size) continue;
    const missing = expected.filter((key) => !keys.includes(key));
    const extra = keys.filter((key) => !expected.includes(key));
    if (missing.length || extra.length) {
      return [missing.length ? `missing ${missing.join(', ')}` : '', extra.length ? `unexpected ${extra.join(', ')}` : ''].filter(Boolean).join('; ');
    }
  }
  if (outside.size) return `keys outside the allowlist: ${[...outside].sort().join(', ')}`;
  if (unchecked) return 'the recorder did not check the values';
  return badValues.size ? `values outside the allowlist for ${[...badValues].sort().join(', ')}` : '';
}

const keysDetail = (eventName) => `keys ${CALL_REQUEST_EVENT_EXPECTED_KEYS[eventName].join(', ')}`;

// --call-request-row: once the row has shown its one state. With the
// suggestion, exactly one call_request_suggestion_shown and nothing else on
// the Starter's page; with Request sent (`state` 'sent'), no call_request_*
// event at all (nothing has been pressed, and an open request leaves no
// suggestion to draw).
export function evaluateRowShownEvent(value, state = 'suggest') {
  const sentState = state === 'sent';
  const name = sentState ? CHECKS.rowNoShownEvent : CHECKS.rowShownEvent;
  const problem = capturesProblem(value);
  if (problem) return fail(name, problem);
  const shown = eventsNamed(value, CALL_REQUEST_EVENTS.shown);
  if (sentState) {
    const recorded = strayNames(value, []);
    return recorded.length ? fail(name, `recorded ${recorded.join(', ')}`) : pass(name);
  }
  if (shown.length !== 1) return fail(name, `recorded ${shown.length} time(s)`);
  const stray = strayNames(value, [CALL_REQUEST_EVENTS.shown]);
  if (stray.length) return fail(name, `the page also recorded ${stray.join(', ')}`);
  const keys = keysProblem(shown, CALL_REQUEST_EVENTS.shown);
  if (keys) return fail(name, keys);
  return { ...pass(name), detail: keysDetail(CALL_REQUEST_EVENTS.shown) };
}

// --send-suggested-request, after the one send: exactly one call_request_sent.
export function evaluateSentEvent(value) {
  const name = CHECKS.suggestedSentEvent;
  const problem = capturesProblem(value);
  if (problem) return fail(name, problem);
  const sent = eventsNamed(value, CALL_REQUEST_EVENTS.sent);
  if (sent.length !== 1) return fail(name, `recorded ${sent.length} time(s)`);
  const stray = strayNames(value, [CALL_REQUEST_EVENTS.shown, CALL_REQUEST_EVENTS.sent]);
  if (stray.length) return fail(name, `the page also recorded ${stray.join(', ')}`);
  const keys = keysProblem(sent, CALL_REQUEST_EVENTS.sent);
  if (keys) return fail(name, keys);
  return { ...pass(name), detail: keysDetail(CALL_REQUEST_EVENTS.sent) };
}

// How many presses the card buttons counted (their own snapshot), or 0.
function pressesOf(buttons, action) {
  const counts = buttons && buttons.snapshot && buttons.snapshot.counts;
  const count = counts ? Number(counts[action]) : 0;
  return Number.isInteger(count) && count > 0 ? count : 0;
}

// --card-buttons, after every press: one call_request_book_clicked per Book
// this call press the buttons counted, and nothing but the two press events
// on the Brand's page.
export function evaluateBookClickedEvents(value, buttons) {
  const name = CHECKS.cardButtonsBookEvents;
  const presses = pressesOf(buttons, 'book');
  if (!presses) return fail(name, 'not run: Book this call was not pressed');
  const problem = capturesProblem(value);
  if (problem) return fail(name, problem);
  const booked = eventsNamed(value, CALL_REQUEST_EVENTS.book);
  if (booked.length !== presses) return fail(name, `recorded ${booked.length} time(s) for ${presses} press(es)`);
  const stray = strayNames(value, [CALL_REQUEST_EVENTS.book, CALL_REQUEST_EVENTS.decline]);
  if (stray.length) return fail(name, `the page also recorded ${stray.join(', ')}`);
  const keys = keysProblem(booked, CALL_REQUEST_EVENTS.book);
  if (keys) return fail(name, keys);
  return { ...pass(name), detail: `${presses} press(es); ${keysDetail(CALL_REQUEST_EVENTS.book)}` };
}

// --card-buttons: `asked` is the captures read while the Decline dialog was
// up, before the confirm; `value` after the confirm. One
// call_request_decline_clicked by then, none added by the confirm, and
// nothing but the two press events on the Brand's page.
export function evaluateDeclineClickedEvent(asked, value, buttons) {
  const name = CHECKS.cardButtonsDeclineEvent;
  const presses = pressesOf(buttons, 'decline');
  if (!presses) return fail(name, 'not run: Decline was not pressed');
  if (!asked) return fail(name, 'not run: the captures were not read while the Decline dialog asked');
  const askedProblem = capturesProblem(asked);
  if (askedProblem) return fail(name, `before the confirm: ${askedProblem}`);
  const before = eventsNamed(asked, CALL_REQUEST_EVENTS.decline).length;
  if (before !== presses) return fail(name, `recorded ${before} time(s) for ${presses} press(es) before the confirm`);
  const problem = capturesProblem(value);
  if (problem) return fail(name, problem);
  const declined = eventsNamed(value, CALL_REQUEST_EVENTS.decline);
  if (declined.length !== presses) return fail(name, `recorded ${declined.length} time(s) after the confirm`);
  const stray = strayNames(value, [CALL_REQUEST_EVENTS.book, CALL_REQUEST_EVENTS.decline]);
  if (stray.length) return fail(name, `the page also recorded ${stray.join(', ')}`);
  const keys = keysProblem(declined, CALL_REQUEST_EVENTS.decline);
  if (keys) return fail(name, keys);
  return { ...pass(name), detail: keysDetail(CALL_REQUEST_EVENTS.decline) };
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
    // performance.now() when the main inbox's mount resolved.
    mountedAt: 0,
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
  // What each inbox was asked to select. v3/messages.js selects a deep link's
  // conversation before the mount, when the probe cannot tell yet which inbox
  // is the page's own.
  const askedSelect = new WeakMap();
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
        const asked = askedSelect.get(inbox);
        if (asked) {
          state.selectCalls += asked.calls;
          state.selectRequestedId = asked.requestedId;
          state.selectFailed = asked.failed;
        }
      }
      let result;
      try {
        result = original.apply(this, arguments);
      } catch (error) {
        if (main) state.mountFailed = true;
        throw error;
      }
      if (!main) return result;
      return observe(result, () => {
        state.mounted = true;
        state.mountedAt = win.performance && typeof win.performance.now === 'function' ? win.performance.now() : 0;
      }, () => { state.mountFailed = true; });
    });
    wrap(inbox, 'select', (original) => function select(conversation) {
      const main = inbox === mainInbox;
      // The latest call wins: what v3/messages.js asked TalkJS to show.
      const asked = { calls: main ? 0 : ((askedSelect.get(inbox) || { calls: 0 }).calls + 1), requestedId: null, failed: false };
      quiet(() => {
        const id = isObject(conversation) ? conversation.id : conversation;
        if (typeof id === 'string' && id) asked.requestedId = id;
      })();
      askedSelect.set(inbox, asked);
      if (main) {
        state.selectCalls += 1;
        state.selectFailed = false;
        state.selectRequestedId = asked.requestedId;
      }
      // A call that fails after a newer one says nothing about the newer one.
      const failed = () => {
        asked.failed = true;
        if (inbox === mainInbox && askedSelect.get(inbox) === asked) state.selectFailed = true;
      };
      let result;
      try {
        result = original.apply(this, arguments);
      } catch (error) {
        failed();
        throw error;
      }
      return observe(result, () => {}, failed);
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

// US-007, installed with Page.addScriptToEvaluateOnNewDocument before
// /messages loads, in the staging top frame only. Every window.posthog the
// page sets or reads (the head snippet's stub, then the SDK instance) gets
// its capture wrapped: a call_request_* capture is recorded as its name, its
// sorted property keys and the sorted keys whose value `rules` does not allow
// (never a value), on a non-enumerable window property, and is not
// forwarded, so it never reaches PostHog; any other capture goes to the
// original unchanged. A recording failure never breaks the page.
// `rules`: { roles: event name -> role, values: key -> allowed values
// (call_types: allowed lists), maxHours }.
export function installCaptureRecorder(win, origin, key, prefix, limit, mark, rules) {
  if (!win || win.top !== win || !win.location || win.location.origin !== origin) return;
  if (Object.prototype.hasOwnProperty.call(win, key)) return;
  const state = { events: [], dropped: 0, wraps: 0 };
  Object.defineProperty(win, key, { value: state, enumerable: false, configurable: false, writable: false });
  const own = (object, field) => Boolean(object) && Object.prototype.hasOwnProperty.call(object, field);

  // The keys whose value is not one it may be, for an event named `name`.
  // Keys outside the rules are left to the checker's key check.
  function badValues(name, props) {
    const bad = [];
    for (const field of Object.keys(props)) {
      const value = props[field];
      let ok;
      if (field === 'hours_until_call') {
        ok = typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= rules.maxHours;
      } else if (field === 'role') {
        ok = own(rules.roles, name) && value === rules.roles[name];
      } else if (field === 'call_types') {
        ok = Array.isArray(value) && rules.values.call_types.some((list) =>
          list.length === value.length && list.every((item, index) => value[index] === item));
      } else if (own(rules.values, field)) {
        ok = typeof value === 'string' && rules.values[field].indexOf(value) !== -1;
      } else {
        continue;
      }
      if (!ok) bad.push(field);
    }
    return bad.sort();
  }

  function wrap(posthog) {
    try {
      if (!posthog || (typeof posthog !== 'object' && typeof posthog !== 'function')) return posthog;
      const original = posthog.capture;
      if (typeof original !== 'function' || original[mark] === true) return posthog;
      const recorder = function (name) {
        if (typeof name === 'string' && name.indexOf(prefix) === 0) {
          try {
            const props = arguments[1];
            const object = props && typeof props === 'object' ? props : {};
            const keys = Object.keys(object).sort();
            const bad = badValues(name, object);
            if (state.events.length < limit) state.events.push({ name, keys, bad });
            else state.dropped += 1;
          } catch (error) {
            state.dropped += 1;
          }
          return undefined;
        }
        return original.apply(this, arguments);
      };
      Object.defineProperty(recorder, mark, { value: true });
      posthog.capture = recorder;
      state.wraps += 1;
    } catch (error) {
      // pageCallRequestCaptures reports a recorder that is not in place.
    }
    return posthog;
  }

  let current = win.posthog;
  wrap(current);
  try {
    Object.defineProperty(win, 'posthog', {
      configurable: true,
      enumerable: true,
      get() {
        return wrap(current);
      },
      set(value) {
        current = value;
        wrap(current);
      },
    });
  } catch (error) {
    // Reported as not in place.
  }
}

export const CAPTURE_RECORDER_RULES = Object.freeze({
  roles: CALL_REQUEST_EVENT_ROLES,
  values: CALL_REQUEST_EVENT_VALUES,
  maxHours: CALL_REQUEST_MAX_HOURS,
});

export const CAPTURE_RECORDER_SOURCE = `(${installCaptureRecorder.toString()})(window, ${JSON.stringify(STAGING_ORIGIN)}, ${JSON.stringify(CAPTURE_RECORDER_KEY)}, ${JSON.stringify(CALL_REQUEST_EVENT_PREFIX)}, ${CAPTURE_RECORD_LIMIT}, ${JSON.stringify(CAPTURE_RECORDER_MARK)}, ${JSON.stringify(CAPTURE_RECORDER_RULES)});`;

// US-007, in the page: the call_request_* captures recorded so far (names,
// keys and the keys whose value is not allowed; never a value), and whether
// window.posthog.capture is the recorder now.
export function pageCallRequestCaptures(origin, key, mark) {
  if (window.top !== window || location.origin !== origin) return { onStaging: false };
  const state = Object.prototype.hasOwnProperty.call(window, key) ? window[key] : null;
  if (!state || !Array.isArray(state.events)) return { onStaging: true, installed: false, active: false, events: [], dropped: 0 };
  let active = false;
  try {
    const posthog = window.posthog;
    active = Boolean(posthog && typeof posthog.capture === 'function' && posthog.capture[mark] === true);
  } catch (error) {
    active = false;
  }
  return {
    onStaging: true,
    installed: true,
    active,
    events: state.events.map((event) => ({
      name: String(event.name),
      keys: event.keys.map(String),
      bad: Array.isArray(event.bad) ? event.bad.map(String) : null,
    })),
    dropped: Number(state.dropped) || 0,
  };
}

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

// Reads the signed-in member, and only on the staging origin: Memberstack is
// never called on any other page. Only the member id and each plan
// connection's planId and status come back: no email, name, custom fields or
// tokens. Node holds the id as a sensitive value and never prints a plan id.
export async function pageCurrentMember(origin) {
  if (location.origin !== origin) return { onStaging: false, ready: false, member: null };
  const memberstack = window.$memberstackDom;
  if (!memberstack || typeof memberstack.getCurrentMember !== 'function') return { onStaging: true, ready: false, member: null };
  const response = await memberstack.getCurrentMember();
  const data = response && response.data;
  const id = data && typeof data.id === 'string' && data.id ? data.id : null;
  if (!id) return { onStaging: true, ready: true, member: null };
  const planConnections = [];
  const connections = Array.isArray(data.planConnections) ? data.planConnections : [];
  for (let i = 0; i < connections.length; i += 1) {
    const connection = connections[i];
    if (connection && typeof connection.planId === 'string') {
      planConnections.push({ planId: connection.planId, status: typeof connection.status === 'string' ? connection.status : '' });
    }
  }
  return { onStaging: true, ready: true, member: { id, planConnections } };
}

export function pageLocation() {
  return location.href;
}

// --send-test-card, in the Starter's page: one send through the injected
// local adapter in client mode, as the Starter. Refuses off the staging
// origin, outside the top frame, and a second time in the same page. Returns
// only what the checks need, never the message text.
export async function pageSendTestCard(origin, key, sentKey, input) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  const adapter = Object.prototype.hasOwnProperty.call(window, key) ? window[key] : null;
  if (!adapter || typeof adapter.create !== 'function') return { ok: false, reason: 'adapter_missing' };
  if (Object.prototype.hasOwnProperty.call(window, sentKey)) return { ok: false, reason: 'already_sent' };
  Object.defineProperty(window, sentKey, { value: true, enumerable: false, configurable: false, writable: false });
  let starterTz = '';
  try {
    starterTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch (error) {
    starterTz = '';
  }
  let result = null;
  try {
    result = await adapter.create({ mode: 'client', role: 'starter' }).send({
      conversationId: input.conversationId,
      startUtc: input.startUtc,
      starterTz,
      brandTz: input.brandTz,
      callTypes: Array.from(input.callTypes),
    });
  } catch (error) {
    return { ok: false, reason: 'threw' };
  }
  const request = result && result.request;
  const field = (value) => (typeof value === 'string' ? value : '');
  return {
    ok: Boolean(result && result.ok === true),
    reason: field(result && result.reason),
    requestId: field(request && request.requestId),
    type: field(request && request.type),
    status: field(request && request.status),
  };
}

// --send-test-card, in either role's page: the newest call request card in
// the conversation, read through the injected adapter's listCards. Read only.
// Returns the card's requestId, type and status, never its text.
export async function pageListTestCards(origin, key, conversationId, role) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  const adapter = Object.prototype.hasOwnProperty.call(window, key) ? window[key] : null;
  if (!adapter || typeof adapter.create !== 'function') return { ok: false, reason: 'adapter_missing' };
  const result = await adapter.create({ mode: 'client', role }).listCards({ conversationId });
  if (!result || result.ok !== true) return { ok: false, reason: result && typeof result.reason === 'string' ? result.reason : '' };
  const cards = Array.isArray(result.cards) ? result.cards : [];
  const newest = cards.length ? cards[0] : null;
  const field = (value) => (typeof value === 'string' ? value : '');
  return {
    ok: true,
    count: cards.length,
    newest: newest ? { requestId: field(newest.requestId), type: field(newest.type), status: field(newest.status) } : null,
  };
}

// --read-time, in the Starter's page: POSTs each request to the read-time
// endpoint with the page's own Xano bearer (window.getXanoAuthToken, the
// same bridge v3/talkjs-auth-session.js uses), one after another. Refuses
// off the staging origin, outside the top frame, and any other endpoint URL.
// Returns per call the HTTP status and the answer's shape only: never the
// bearer, the quote or the model's reason text. A reason that has the shape
// of a reason code (cap_reached, ai_error, ...) comes back as reasonCode, and
// a start time with the ISO UTC shape as startUtc. Also returns the page's
// timezone, sent as starter_tz. A request with brandTzFromPage sends that
// timezone as brand_tz too.
export async function pageReadTime(origin, endpoint, expectedEndpoint, requests, fetchTimeoutMs) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  if (endpoint !== expectedEndpoint) return { ok: false, reason: 'wrong_endpoint' };
  if (typeof window.getXanoAuthToken !== 'function') return { ok: false, reason: 'no_xano_bridge' };
  let bearer = '';
  try {
    bearer = await window.getXanoAuthToken({ forceRefresh: false });
  } catch (error) {
    bearer = '';
  }
  if (typeof bearer !== 'string' || !bearer) return { ok: false, reason: 'no_xano_bearer' };
  let starterTz = '';
  try {
    starterTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch (error) {
    starterTz = '';
  }
  const calls = [];
  for (let i = 0; i < requests.length; i += 1) {
    const request = requests[i];
    let status = 0;
    let body = null;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer },
        body: JSON.stringify({ conversation_id: request.conversationId, starter_tz: starterTz, brand_tz: request.brandTzFromPage ? starterTz : request.brandTz }),
        signal: AbortSignal.timeout(fetchTimeoutMs),
      });
      status = response.status;
      try {
        body = await response.json();
      } catch (error) {
        body = null;
      }
    } catch (error) {
      status = 0;
    }
    let answer = null;
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const startUtc = typeof body.start_utc === 'string' ? body.start_utc : '';
      const startUtcValid = Boolean(startUtc) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(startUtc) && !Number.isNaN(Date.parse(startUtc));
      answer = {
        status: typeof body.status === 'string' ? body.status : '',
        hasStartUtc: body.start_utc !== null && body.start_utc !== undefined && body.start_utc !== '',
        startUtcValid,
        startUtc: startUtcValid ? startUtc : '',
        hasTimezone: typeof body.timezone === 'string' && body.timezone.length > 0,
        cached: body.cached === true,
        reasonCode: typeof body.reason === 'string' && /^[a-z][a-z_]{0,40}$/.test(body.reason) ? body.reason : '',
      };
    }
    calls.push({ status, answer });
  }
  return { ok: true, starterTz, calls };
}

// --seed-thursday-5pm and --expect-thursday-5pm, in either role's /messages
// page. Uses the page's own TalkJS session through the session owner's
// same-member path, exactly as v3/call-request-adapter.js does in client
// mode, so it never opens a second session. Refuses off the staging origin
// and outside the top frame.
//   action 'read': for each of input.texts, the newest message with exactly
//     that text: how many there are, whether this page's member sent it,
//     when, and whether input.ids[i] (an id this run sent) is among them;
//     and the page's timezone.
//   action 'send': sends input.text once as this page's member. Refuses a
//     second time in the same page and, before sending, when the
//     conversation already has any of input.guardTexts. With
//     input.guardAfter (--reseed: the newest seed message's time when the
//     re-seed was allowed) a guard text sent at or before that time is the
//     earlier seed and passes; a newer one, or one with no time, still
//     refuses. Never retried.
// Never returns message text; the only id it returns is the sent message's.
export async function pageThursdaySeed(origin, clientOwner, sentKey, input) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  const sending = input.action === 'send';
  if (sending && Object.prototype.hasOwnProperty.call(window, sentKey)) return { ok: false, reason: 'already_sent' };
  const owner = window.StartersTalkJsSessionOwner;
  const memberstack = window.$memberstackDom;
  if (!owner || typeof owner.openSession !== 'function' || typeof owner.debugSnapshot !== 'function') return { ok: false, reason: 'no_session' };
  if (!window.Talk || !memberstack || typeof memberstack.getCurrentMember !== 'function') return { ok: false, reason: 'no_session' };
  const active = () => {
    try {
      const snapshot = owner.debugSnapshot();
      return Boolean(snapshot && Array.isArray(snapshot.clientOwners) && snapshot.clientOwners.indexOf(clientOwner) !== -1);
    } catch (error) {
      return false;
    }
  };
  if (!active()) return { ok: false, reason: 'no_session' };
  let talk = null;
  let memberId = '';
  try {
    const response = await memberstack.getCurrentMember();
    const member = response && (response.data || response);
    memberId = member && typeof member.id === 'string' ? member.id : '';
    // Checked again after the wait: if the page closed its session meanwhile,
    // openSession would open a new one.
    if (!memberId || !active()) return { ok: false, reason: 'no_session' };
    talk = await owner.openSession({ Talk: window.Talk, memberstack, member, me: { id: memberId }, clientOwner });
  } catch (error) {
    return { ok: false, reason: 'no_session' };
  }
  if (!talk || typeof talk.conversation !== 'function') return { ok: false, reason: 'no_session' };

  // MessageSnapshot.plaintext; else .text; else the text leaves of .content,
  // so the already-seeded guard still sees a message whatever the SDK gives.
  const leaves = (node, depth) => {
    if (typeof node === 'string') return node;
    if (depth > 8 || !node || typeof node !== 'object') return '';
    if (Array.isArray(node)) return node.map((child) => leaves(child, depth + 1)).join('');
    if (typeof node.text === 'string') return node.text;
    return leaves(node.children, depth + 1);
  };
  const textOf = (message) => {
    if (!message) return '';
    if (typeof message.plaintext === 'string') return message.plaintext.trim();
    if (typeof message.text === 'string') return message.text.trim();
    if (Array.isArray(message.content)) return leaves(message.content, 0).trim();
    return '';
  };
  const read = await new Promise((resolve) => {
    let done = false;
    let subscription = null;
    const stop = () => {
      if (subscription && typeof subscription.unsubscribe === 'function') {
        try {
          subscription.unsubscribe();
        } catch (error) {
          // Already stopped.
        }
      }
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'unavailable' }), input.timeoutMs);
    function finish(value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop();
      resolve(value);
    }
    try {
      subscription = talk.conversation(input.conversationId).subscribeMessages((snapshot) => {
        if (snapshot === undefined) return;
        if (snapshot === null) return finish({ ok: false, reason: 'not_allowed' });
        finish({ ok: true, list: Array.isArray(snapshot) ? snapshot : [] });
      });
      if (done) stop();
    } catch (error) {
      finish({ ok: false, reason: 'unavailable' });
    }
  });
  if (!read.ok) return read;

  if (!sending) {
    const texts = Array.isArray(input.texts) ? input.texts : [];
    const ids = Array.isArray(input.ids) ? input.ids : [];
    const found = [];
    for (let i = 0; i < texts.length; i += 1) {
      const id = typeof ids[i] === 'string' ? ids[i] : '';
      let count = 0;
      let newest = null;
      let idSeen = false;
      for (let j = 0; j < read.list.length; j += 1) {
        const message = read.list[j];
        if (textOf(message) !== texts[i]) continue;
        count += 1;
        const at = message && typeof message.createdAt === 'number' ? message.createdAt : 0;
        if (!newest || at > newest.at) newest = { at, fromMe: Boolean(message.sender && message.sender.id === memberId) };
        if (id && message.id === id) idSeen = true;
      }
      found.push({ count, fromMe: newest ? newest.fromMe : false, createdAt: newest ? newest.at : 0, idSeen });
    }
    let timeZone = '';
    try {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (error) {
      timeZone = '';
    }
    return { ok: true, found, timeZone };
  }

  const guards = Array.isArray(input.guardTexts) ? input.guardTexts : [];
  const after = typeof input.guardAfter === 'number' && Number.isFinite(input.guardAfter) && input.guardAfter > 0 ? input.guardAfter : null;
  for (let j = 0; j < read.list.length; j += 1) {
    const message = read.list[j];
    if (guards.indexOf(textOf(message)) === -1) continue;
    const at = message && typeof message.createdAt === 'number' ? message.createdAt : 0;
    if (after !== null && at > 0 && at <= after) continue;
    return { ok: false, reason: 'already_seeded' };
  }
  if (typeof input.text !== 'string' || !input.text) return { ok: false, reason: 'invalid' };
  Object.defineProperty(window, sentKey, { value: true, enumerable: false, configurable: false, writable: false });
  try {
    const ref = await talk.conversation(input.conversationId).send({ text: input.text });
    return { ok: true, messageId: ref && typeof ref.id === 'string' ? ref.id : '' };
  } catch (error) {
    return { ok: false, reason: 'send_failed' };
  }
}

// --call-request-row, in the Starter's page: what the conversation holds that
// decides the row's state (expectedRowState), read once through the page's
// own TalkJS session (the same-member path pageThursdaySeed uses) and sorted
// the way the row sorts it (readMessages in v3/messages-call-request.js).
// Cards are parsed with the page's own adapter (StartersCallRequestAdapter.
// parseCard, the parse listCards uses); only this Starter's cards count.
// Returns the page clock, this Starter's cards as { status, startUtc,
// closesUtc, callType, createdAt } and each chat message (not a card, not a system
// message) as { createdAt, seed }, where seed means its text is one of
// input.seedTexts. Never an id or message text. Read only.
// With input.from 'other' (--card-buttons, on the Brand's page) the cards are
// the other member's instead, each with its requestId so the checker can
// match the book event to the pressed card; it stays in this process and is
// never printed.
export async function pageRowConversation(origin, clientOwner, input) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  const adapter = window.StartersCallRequestAdapter;
  if (!adapter || typeof adapter.parseCard !== 'function') return { ok: false, reason: 'adapter_missing' };
  const owner = window.StartersTalkJsSessionOwner;
  const memberstack = window.$memberstackDom;
  if (!owner || typeof owner.openSession !== 'function' || typeof owner.debugSnapshot !== 'function') return { ok: false, reason: 'no_session' };
  if (!window.Talk || !memberstack || typeof memberstack.getCurrentMember !== 'function') return { ok: false, reason: 'no_session' };
  const active = () => {
    try {
      const snapshot = owner.debugSnapshot();
      return Boolean(snapshot && Array.isArray(snapshot.clientOwners) && snapshot.clientOwners.indexOf(clientOwner) !== -1);
    } catch (error) {
      return false;
    }
  };
  if (!active()) return { ok: false, reason: 'no_session' };
  let talk = null;
  let memberId = '';
  try {
    const response = await memberstack.getCurrentMember();
    const member = response && (response.data || response);
    memberId = member && typeof member.id === 'string' ? member.id : '';
    if (!memberId || !active()) return { ok: false, reason: 'no_session' };
    talk = await owner.openSession({ Talk: window.Talk, memberstack, member, me: { id: memberId }, clientOwner });
  } catch (error) {
    return { ok: false, reason: 'no_session' };
  }
  if (!talk || typeof talk.conversation !== 'function') return { ok: false, reason: 'no_session' };
  const read = await new Promise((resolve) => {
    let done = false;
    let subscription = null;
    const stop = () => {
      if (subscription && typeof subscription.unsubscribe === 'function') {
        try {
          subscription.unsubscribe();
        } catch (error) {
          // Already stopped.
        }
      }
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'unavailable' }), input.timeoutMs);
    function finish(value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop();
      resolve(value);
    }
    try {
      subscription = talk.conversation(input.conversationId).subscribeMessages((snapshot) => {
        if (snapshot === undefined) return;
        if (snapshot === null) return finish({ ok: false, reason: 'not_allowed' });
        finish({ ok: true, list: Array.isArray(snapshot) ? snapshot : [] });
      });
      if (done) stop();
    } catch (error) {
      finish({ ok: false, reason: 'unavailable' });
    }
  });
  if (!read.ok) return read;
  const seedTexts = Array.isArray(input.seedTexts) ? input.seedTexts : [];
  const cards = [];
  const chat = [];
  for (let i = 0; i < read.list.length; i += 1) {
    const message = read.list[i];
    if (!message || typeof message !== 'object') continue;
    const senderId = message.sender && typeof message.sender.id === 'string' ? message.sender.id : '';
    const createdAt = typeof message.createdAt === 'number' ? message.createdAt : 0;
    const custom = message.custom && typeof message.custom === 'object' ? message.custom : null;
    if (custom && custom.type === 'call_request') {
      let card = null;
      try {
        card = adapter.parseCard(custom);
      } catch (error) {
        card = null;
      }
      const fromOther = input.from === 'other';
      if (card && senderId && (fromOther ? senderId !== memberId : senderId === memberId)) {
        const entry = { status: String(card.status), startUtc: String(card.startUtc), closesUtc: String(card.closesUtc), callType: String(card.callType || ''), createdAt };
        if (fromOther) entry.requestId = String(card.requestId);
        cards.push(entry);
      }
      continue;
    }
    if (message.type === 'SystemMessage' || !senderId) continue;
    let text = '';
    if (typeof message.plaintext === 'string') text = message.plaintext.trim();
    else if (typeof message.text === 'string') text = message.text.trim();
    if (!text) continue;
    chat.push({ createdAt, seed: seedTexts.indexOf(text) !== -1 });
  }
  const newestFirst = (a, b) => b.createdAt - a.createdAt;
  cards.sort(newestFirst);
  chat.sort(newestFirst);
  return { ok: true, now: Date.now(), cards, chat };
}

// --call-request-row, in the Starter's page: the row's own id-free snapshot
// (window.StartersMessagesCallRequest.snapshot()), the overlay row as drawn
// (with its controls' data-a names), and when the probe saw the inbox mount.
// Read only, top frame of staging only.
export function pageCallRequestRow(origin, probeKey) {
  if (window.top !== window || location.origin !== origin) return { onStaging: false };
  const api = window.StartersMessagesCallRequest;
  let row = null;
  try {
    row = api && typeof api.snapshot === 'function' ? api.snapshot() : null;
  } catch (error) {
    row = null;
  }
  const overlay = document.querySelector('[data-starters-call-request-row]');
  const probe = Object.prototype.hasOwnProperty.call(window, probeKey) ? window[probeKey] : null;
  const controls = [];
  const buttons = overlay && typeof overlay.querySelectorAll === 'function' ? overlay.querySelectorAll('[data-a]') : [];
  for (let i = 0; i < buttons.length; i += 1) controls.push(String(buttons[i].getAttribute('data-a') || ''));
  return {
    onStaging: true,
    apiPresent: Boolean(api),
    row: row ? JSON.parse(JSON.stringify(row)) : null,
    overlay: overlay ? { mode: overlay.getAttribute('data-starters-call-request-row') || '', text: overlay.textContent || '', controls } : null,
    mountedAt: probe && typeof probe.mountedAt === 'number' ? probe.mountedAt : 0,
  };
}

// Clicks one control of the row's UI that this page draws (the overlay row
// and the picker), found inside the row's layer only. With guardKey (the one
// suggested Send) it refuses a second time in the same page.
export function pageCallRequestClick(origin, selector, guardKey) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  const layer = document.querySelector('[data-starters-call-request-layer]');
  const target = layer ? layer.querySelector(selector) : null;
  if (!target) return { ok: false, reason: 'missing' };
  if (target.disabled) return { ok: false, reason: 'disabled' };
  if (guardKey) {
    if (Object.prototype.hasOwnProperty.call(window, guardKey)) return { ok: false, reason: 'already_sent' };
    Object.defineProperty(window, guardKey, { value: true, enumerable: false, configurable: false, writable: false });
  }
  target.click();
  return { ok: true };
}

// --call-request-row, in the Brand's page: is any of the row there?
export function pageNoCallRequestRow(origin) {
  if (window.top !== window || location.origin !== origin) return { onStaging: false };
  let scripts = 0;
  const tags = document.querySelectorAll('script[src]');
  for (let i = 0; i < tags.length; i += 1) {
    if (String(tags[i].src).indexOf('/v3/messages-call-request.js') !== -1) scripts += 1;
  }
  return {
    onStaging: true,
    apiPresent: typeof window.StartersMessagesCallRequest !== 'undefined',
    scripts,
    layer: Boolean(document.querySelector('[data-starters-call-request-layer]')),
  };
}

// --card-buttons, in the Brand's page: record the two card events on window
// (type, requestId, whether they had a start time, how many call types,
// whether a listener took them over), without ever taking them over. Once
// per page. The record stays in the page and in this process.
export function pageCardButtonsListen(origin, key, types) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  if (Object.prototype.hasOwnProperty.call(window, key)) return { ok: true };
  const record = [];
  Object.defineProperty(window, key, { value: record, enumerable: false, configurable: false, writable: false });
  for (let i = 0; i < types.length; i += 1) {
    window.addEventListener(types[i], (event) => {
      const detail = (event && event.detail) || {};
      record.push({
        type: event.type,
        requestId: String(detail.requestId || ''),
        startUtc: Boolean(detail.startUtc),
        callTypes: Array.isArray(detail.callTypes) ? detail.callTypes.length : 0,
        defaultPrevented: Boolean(event.defaultPrevented),
      });
    });
  }
  return { ok: true };
}

// --card-buttons, in the Brand's page: the card buttons' own id-free
// snapshot, the events recorded so far, which booking modals are open, and
// the adapter's two texts the checks compare. Read only.
export function pageCardButtons(origin, key, modals) {
  if (window.top !== window || location.origin !== origin) return { onStaging: false };
  const api = window.StartersCallRequestCardActions;
  let snapshot = null;
  try {
    snapshot = api && typeof api.snapshot === 'function' ? api.snapshot() : null;
  } catch (error) {
    snapshot = null;
  }
  const list = window.lumos && window.lumos.modal && window.lumos.modal.list;
  const chooser = {};
  for (let i = 0; i < modals.length; i += 1) {
    const entry = list && list[modals[i]];
    chooser[modals[i]] = Boolean(entry && entry.el && entry.el.open);
  }
  const reasons = (window.StartersCallRequestAdapter && window.StartersCallRequestAdapter.REASONS) || {};
  const events = Object.prototype.hasOwnProperty.call(window, key) && Array.isArray(window[key]) ? window[key].slice() : [];
  // The page's Schedule a call button (v3/messages-calls.js): hidden when the
  // Starter's call availability could not be confirmed, greyed when the
  // Starter takes no calls. Says why the chooser stayed shut.
  const wrapper = document.querySelector('[booking-button-wrapper]');
  const scheduleButton = wrapper && wrapper.querySelector('[data-messages-call-trigger] button');
  const schedule = {
    shown: Boolean(wrapper && !wrapper.hasAttribute('data-messages-call-hidden')),
    greyed: Boolean(scheduleButton && scheduleButton.getAttribute('aria-disabled') === 'true'),
  };
  return {
    onStaging: true,
    apiPresent: Boolean(api),
    snapshot: snapshot ? JSON.parse(JSON.stringify(snapshot)) : null,
    events: JSON.parse(JSON.stringify(events)),
    chooser,
    schedule,
    notOpenText: String(reasons.not_open || ''),
    notConnectedText: String(reasons.backend_not_connected || ''),
  };
}

// --card-buttons, in the Brand's page: close the booking modals the
// chooser opened, the way v3/messages-calls.js closes them, without pressing
// anything inside them. Returns whether any is still open.
export function pageCloseChooser(origin, modals) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  const list = window.lumos && window.lumos.modal && window.lumos.modal.list;
  if (!list) return { ok: false, reason: 'no_modals' };
  for (let i = 0; i < modals.length; i += 1) {
    const entry = list[modals[i]];
    try {
      if (entry && entry.el && entry.el.open && typeof entry.close === 'function') entry.close();
    } catch (error) {
      // Checked below.
    }
  }
  const popup = document.querySelector('[popup-booking]');
  try {
    if (popup && window.StartersBookingSurfaceLifecycle && typeof window.StartersBookingSurfaceLifecycle.reset === 'function') window.StartersBookingSurfaceLifecycle.reset(popup);
  } catch (error) {
    // Only a reset of the page's own booking surface.
  }
  let stillOpen = false;
  for (let i = 0; i < modals.length; i += 1) {
    const entry = list[modals[i]];
    if (entry && entry.el && entry.el.open) stillOpen = true;
  }
  return { ok: true, stillOpen };
}

// --card-buttons, in the Brand's page: the one Decline confirm, inside the
// card buttons' own dialog only. Refuses a second press in the same page.
export function pageDeclineConfirm(origin, guardKey) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  const target = document.querySelector('[data-starters-call-request-actions] [data-starters-call-request-decline-confirm]');
  if (!target) return { ok: false, reason: 'missing' };
  if (target.disabled) return { ok: false, reason: 'disabled' };
  if (Object.prototype.hasOwnProperty.call(window, guardKey)) return { ok: false, reason: 'already_confirmed' };
  Object.defineProperty(window, guardKey, { value: true, enumerable: false, configurable: false, writable: false });
  target.click();
  return { ok: true };
}

// --send-suggested-request, in the Starter's page: the newest call request
// card, read through the page's own adapter (the one the row sent with).
// Returns its status and start only.
export async function pageNewestCard(origin, conversationId) {
  if (window.top !== window || location.origin !== origin) return { ok: false, reason: 'off_staging' };
  const api = window.StartersCallRequestAdapter;
  if (!api || typeof api.create !== 'function') return { ok: false, reason: 'adapter_missing' };
  const result = await api.create({ role: 'starter' }).listCards({ conversationId });
  if (!result || result.ok !== true) return { ok: false, reason: result && typeof result.reason === 'string' ? result.reason : '' };
  const newest = Array.isArray(result.cards) && result.cards.length ? result.cards[0] : null;
  return { ok: true, newest: newest ? { status: String(newest.status || ''), startUtc: String(newest.startUtc || '') } : null };
}

// Evaluated in the row's TalkJS panel page (an isolated world in that frame):
// what the panel shows, and its controls' data-a names. Fixed source, no
// arguments.
export const PANEL_READ_SOURCE = [
  '(() => {',
  '  const row = document.getElementById("row");',
  '  if (!row) return null;',
  '  const mode = row.classList.contains("sug") ? "suggest" : (row.querySelector("[data-a=\\"change\\"]") ? "sent" : "default");',
  '  const controls = [];',
  '  const buttons = row.querySelectorAll("[data-a]");',
  '  for (let i = 0; i < buttons.length; i += 1) controls.push(String(buttons[i].getAttribute("data-a") || ""));',
  '  return { mode, text: row.textContent || "", controls };',
  '})()',
].join('\n');

// Clicks the panel's own Send call request button. Fixed source.
export const PANEL_OPEN_PICKER_SOURCE = [
  '(() => {',
  '  const button = document.querySelector("[data-a=\\"open-picker\\"]");',
  '  if (!button) return false;',
  '  button.click();',
  '  return true;',
  '})()',
].join('\n');

// --- Chrome and the DevTools Protocol ----------------------------------------

// --sign-in runs the same flags without --headless. Both keep the mock
// keychain and the password-store flag, so a headless run can read the
// cookies a headed sign-in saved.
export function chromeArgs(userDataDir, { headless = true } = {}) {
  const args = [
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
  return headless ? ['--headless', ...args] : args;
}

const isLocalDevToolsUrl = (value) => /^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/devtools\/browser\/[A-Za-z0-9-]+$/.test(value);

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
    this.listeners = new Set();
    this.closed = false;
    socket.addEventListener('message', (event) => this.onMessage(event.data));
    socket.addEventListener('close', () => this.onClose());
  }

  // Never logs: params and results can carry member data.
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
    if (message.id === undefined) {
      if (typeof message.method !== 'string') return;
      for (const listener of this.listeners) {
        try {
          listener(message);
        } catch {
          // A listener never breaks the connection.
        }
      }
      return;
    }
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(`${entry.method} failed: ${message.error.message || 'unknown error'}`));
    else entry.resolve(message.result || {});
  }

  // DevTools events ({ method, params, sessionId }). Returns the unsubscribe.
  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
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

// Chrome processes still open (with their profile folders), for cleanup on
// any exit.
const liveBrowsers = new Set();

function tempFolderRoots() {
  const roots = [tmpdir()];
  try {
    roots.push(realpathSync(tmpdir()));
  } catch {
    // The temp folder as given is enough.
  }
  return roots;
}

// A throwaway profile is a mkdtemp folder directly in the OS temp folder whose
// name starts with THROWAWAY_PREFIX. A session folder (<session dir>/starter
// or /brand) never matches.
export function isThrowawayProfileDir(dir, tempRoots = tempFolderRoots()) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) return false;
  const resolved = resolve(dir);
  const name = basename(resolved);
  return name.startsWith(THROWAWAY_PREFIX)
    && name.length > THROWAWAY_PREFIX.length
    && tempRoots.some((root) => dirname(resolved) === resolve(root));
}

// The only folders any cleanup (normal or emergency) may delete: throwaway
// profiles. A saved session is never one of them, even if a browser record
// were mislabelled as throwaway.
export function throwawayFoldersOf(browsers, tempRoots = tempFolderRoots()) {
  return browsers
    .filter((browser) => browser && browser.throwaway === true && isThrowawayProfileDir(browser.userDataDir, tempRoots))
    .map((browser) => browser.userDataDir);
}

// Chrome writes its DevTools address to DevToolsActivePort in the profile.
// Its stderr is not piped here: Chrome's crash handler inherits stderr and
// can outlive Chrome when two run at once, which kept this process from
// exiting. `staleActivePort` is what the file held before this launch: a
// saved profile can keep it from an earlier run, and that port is dead.
function waitForDevToolsUrl(child, userDataDir, timeoutMs, staleActivePort = null) {
  return new Promise((resolve, reject) => {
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
    child.once('error', (error) => finish(new Error(`Chrome did not start (${error.code || 'spawn error'})`)));
    child.once('exit', (code, signal) => finish(new Error(`Chrome exited before DevTools was ready (${signal || code})`)));
    poll = setInterval(async () => {
      try {
        const text = await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8');
        const url = text === staleActivePort ? null : parseDevToolsActivePort(text);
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

// With `profileDir` (a saved session) Chrome runs on that profile, which is
// never deleted here. Without it Chrome gets a throwaway profile in the OS
// temp folder, removed on exit. `headless: false` is only for --sign-in.
async function launchChrome(chromePath, { profileDir = null, headless = true } = {}) {
  const throwaway = profileDir === null;
  const userDataDir = throwaway ? await mkdtemp(join(tmpdir(), THROWAWAY_PREFIX)) : profileDir;
  const browser = { child: null, cdp: null, userDataDir, throwaway, closed: false };
  liveBrowsers.add(browser);
  try {
    const staleActivePort = throwaway ? null : await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8').catch(() => null);
    browser.child = spawn(chromePath, chromeArgs(userDataDir, { headless }), { stdio: 'ignore' });
    const url = await waitForDevToolsUrl(browser.child, userDataDir, CHROME_START_TIMEOUT_MS, staleActivePort);
    browser.cdp = await CdpConnection.connect(url);
    return browser;
  } catch (error) {
    await closeChrome(browser);
    throw error;
  }
}

function sendSignal(child, signal) {
  try {
    if (!hasExited(child)) child.kill(signal);
  } catch {
    // Already gone.
  }
}

// Browser.close first, so Chrome shuts down cleanly and writes its profile.
// Then SIGTERM (Chrome's own clean shutdown), and SIGKILL only when Chrome
// still has not exited after that.
async function stopChrome(browser, graceMs) {
  const { child, cdp } = browser;
  if (cdp) {
    if (!cdp.closed) await cdp.send('Browser.close', {}, undefined, 5000).catch(() => {});
    cdp.close();
  }
  if (await waitForExit(child, cdp ? graceMs : 0)) return;
  sendSignal(child, 'SIGTERM');
  if (await waitForExit(child, graceMs)) return;
  sendSignal(child, 'SIGKILL');
  await waitForExit(child, 5000);
}

async function removeThrowawayFolders(browser, retries) {
  for (const dir of throwawayFoldersOf([browser])) {
    await rm(dir, { recursive: true, force: true, maxRetries: retries, retryDelay: 200 }).catch(() => {});
  }
}

async function closeChrome(browser) {
  if (!browser || browser.closed) return;
  browser.closed = true;
  await stopChrome(browser, browser.throwaway ? THROWAWAY_CLOSE_MS : SAVED_PROFILE_CLOSE_MS);
  await removeThrowawayFolders(browser, 5);
  liveBrowsers.delete(browser);
}

// For signals, the run watchdog and crashes. Each Chrome still gets
// Browser.close before any kill, so a saved profile is not corrupted. Chrome's
// helper processes keep writing to a profile for a moment after the browser
// process dies, so a throwaway folder is deleted with retries. Saved session
// folders are never deleted. Capped so the process always ends.
const EMERGENCY_CLEANUP_MS = 15000;

function emergencyCleanupThenExit(code) {
  const browsers = [...liveBrowsers];
  const cleanup = Promise.all(browsers.map(async (browser) => {
    browser.closed = true;
    await stopChrome(browser, 4000);
    await removeThrowawayFolders(browser, 10);
    liveBrowsers.delete(browser);
  }));
  const cap = new Promise((done) => setTimeout(done, EMERGENCY_CLEANUP_MS).unref());
  Promise.race([cleanup, cap]).finally(() => process.exit(code));
}

// Synchronous last resort on process exit; normally nothing is left by then.
// A Chrome on a saved profile gets SIGTERM (a clean shutdown), never SIGKILL.
function emergencyCleanup() {
  for (const browser of liveBrowsers) {
    sendSignal(browser.child, browser.throwaway ? 'SIGKILL' : 'SIGTERM');
    for (const dir of throwawayFoldersOf([browser])) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Best effort; the folder is in the OS temp directory.
      }
    }
  }
  liveBrowsers.clear();
}

// Sent, in this order, to every page the checker opens, before its first
// navigation. Chrome's HTTP cache is off for the page (DevTools
// Network.setCacheDisabled, the same as "Disable cache" in DevTools), so every
// run tests what staging and jsDelivr serve now. jsDelivr sends the Messages
// files with `cache-control: max-age=604800` and the staging page tag URL never
// changes, so a saved profile would otherwise run week-old code.
// setCacheDisabled only acts while the Network domain is on, hence
// Network.enable first. It changes no cookie or storage, and --local-code's
// Fetch interception still serves its four files: a request that skips the
// cache still reaches the paused URL patterns.
export function pageSetupCommands() {
  return [
    { method: 'Page.enable', params: {} },
    { method: 'Network.enable', params: {} },
    { method: 'Network.setCacheDisabled', params: { cacheDisabled: true } },
  ];
}

// A page in the profile's default context, where a saved session's cookies
// and storage live (Target.createBrowserContext would start an empty one).
// Reuses the tab Chrome opened on about:blank. A failed setup command fails
// the open, so a run never goes on with the cache on.
export async function openPage(cdp) {
  const { targetInfos = [] } = await cdp.send('Target.getTargets');
  const pages = targetInfos.filter((info) => info.type === 'page');
  const existing = pages.find((info) => info.url === 'about:blank') || pages[0];
  const { targetId } = existing || await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  for (const { method, params } of pageSetupCommands()) await cdp.send(method, params, sessionId);
  return { targetId, sessionId };
}

// The ids of every target Chrome has open, or null when the read failed or
// timed out. A failed read says nothing about whether the window is open.
async function readTargetIds(cdp) {
  try {
    const { targetInfos = [] } = await cdp.send('Target.getTargets', {}, undefined, 5000);
    return targetInfos.map((info) => info && info.targetId);
  } catch {
    return null;
  }
}

// How many successful target reads in a row must miss the sign-in tab before
// --sign-in counts the window as closed.
export const TAB_MISSING_READS = 2;

// --sign-in ends the wait as "window closed" only on hard evidence: Chrome
// exited, the DevTools connection closed, or the sign-in tab was missing from
// TAB_MISSING_READS successful target reads in a row. A slow or failed read
// (targetIds null) neither counts as missing nor resets the count, so one bad
// DevTools call can never throw away a sign-in in progress.
export function makeWindowWatch(targetId) {
  let misses = 0;
  return ({ exited = false, connectionClosed = false, targetIds = null } = {}) => {
    if (exited || connectionClosed) return true;
    if (!Array.isArray(targetIds)) return false;
    misses = targetIds.includes(targetId) ? 0 : misses + 1;
    return misses >= TAB_MISSING_READS;
  };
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
async function pollPage(cdp, page, fn, args, isDone, { timeoutMs = CHECK_TIMEOUT_MS, pollMs = POLL_MS, onValue = () => {} } = {}) {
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
    await sleep(pollMs);
  }
}

// --- Runs --------------------------------------------------------------------

const holdMemberId = (sensitive) => (value) => {
  const id = value && value.member && value.member.id;
  if (typeof id === 'string' && id) sensitive.add(id);
};

// Full run: opens /login on the saved profile and reads who Memberstack says
// is signed in. Done once a member shows up, or once Memberstack has reported
// nobody for LOGGED_OUT_SETTLE_MS. The run itself never signs anyone in.
async function checkSavedSignIn(cdp, page, role, sensitive) {
  await navigate(cdp, page, LOGIN_PATH);
  let loggedOutSince = null;
  const read = await pollPage(cdp, page, pageCurrentMember, [STAGING_ORIGIN], (value) => {
    if (!value || !value.onStaging || !value.ready) {
      loggedOutSince = null;
      return false;
    }
    if (value.member) return true;
    if (loggedOutSince === null) loggedOutSince = Date.now();
    return Date.now() - loggedOutSince >= LOGGED_OUT_SETTLE_MS;
  }, { onValue: holdMemberId(sensitive) });
  const value = read.value;
  const name = CHECKS.signedIn(role);
  if (value && !value.onStaging) return { result: fail(name, 'the page left the staging site') };
  if (!value || !value.ready) {
    return { result: fail(name, `Memberstack did not become ready on ${LOGIN_PATH} (waited ${CHECK_TIMEOUT_MS / 1000} s)`) };
  }
  const result = evaluateSavedMember(role, value.member);
  return { result, memberId: result.ok ? value.member.id : null };
}

// --sign-in: waits for a person to sign in by hand in the visible window.
// Reads the page only while it is on the staging origin. Returns { member },
// { closed: true } (see makeWindowWatch) or { timedOut: true }. The options
// exist for the unit tests.
export async function waitForSignIn(browser, page, sensitive, { timeoutMs = SIGN_IN_TIMEOUT_MS, pollMs = SIGN_IN_POLL_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  const hold = holdMemberId(sensitive);
  const windowClosed = makeWindowWatch(page.targetId);
  for (;;) {
    const gone = hasExited(browser.child) || browser.cdp.closed;
    const targetIds = gone ? null : await readTargetIds(browser.cdp);
    if (windowClosed({ exited: hasExited(browser.child), connectionClosed: browser.cdp.closed, targetIds })) return { closed: true };
    try {
      const value = await callInPage(browser.cdp, page, pageCurrentMember, [STAGING_ORIGIN]);
      hold(value);
      if (value && value.onStaging && value.member) return { member: value.member };
    } catch {
      // Navigating, a page that is mid-login, or a slow DevTools call; try again.
    }
    if (Date.now() >= deadline) return { timedOut: true };
    await sleep(pollMs);
  }
}

// One role of --sign-in: prepare the folder, open Chrome headed on it, wait
// for the person, check the account's plan, close Chrome cleanly, report.
async function signInRole(chrome, sessionDir, role, report, sensitive) {
  const prepared = await prepareSignInFolder(sessionDir, role);
  if (prepared.error) {
    report(prepared.error);
    return false;
  }
  // A folder this run made that never held a verified sign-in is removed, so
  // a retry starts clean and a full run never mistakes it for a session.
  const discardIfNew = async () => {
    if (prepared.createdNow) await deleteSavedSession(sessionDir, role);
  };

  const browser = await startChrome(chrome, report, { role, profileDir: prepared.dir, headless: false });
  if (!browser) {
    await discardIfNew();
    return false;
  }
  let outcome;
  try {
    const page = await openPage(browser.cdp);
    await navigate(browser.cdp, page, SIGN_IN_PATH);
    console.log(signInPrompt(role));
    outcome = await waitForSignIn(browser, page, sensitive);
    if (outcome.member) await sleep(SIGN_IN_SETTLE_MS);
  } catch (error) {
    outcome = { error };
  } finally {
    await closeChrome(browser);
  }

  if (outcome.member) {
    const result = evaluateSignInMember(role, outcome.member);
    // The wrong account: drop the whole profile so a retry starts clean.
    if (!result.ok) await deleteSavedSession(sessionDir, role);
    report(result);
    return result.ok;
  }
  await discardIfNew();
  let reason = 'the Chrome window was closed before sign-in finished';
  if (outcome.timedOut) reason = `no sign-in within ${SIGN_IN_TIMEOUT_MS / 60000} minutes`;
  else if (outcome.error) reason = errorReason(outcome.error);
  report(fail(CHECKS.signIn(role), reason));
  return false;
}

async function runSignIn(env, roles, report, sensitive) {
  const session = checkSessionDir(env);
  report(session.result);
  const chrome = resolveChromePath(env);
  const found = await chromeCheck(chrome);
  report(found);
  if (!session.result.ok || !found.ok) return;

  for (let index = 0; index < roles.length; index += 1) {
    if (await signInRole(chrome, session.dir, roles[index], report, sensitive)) continue;
    // Stop at the first failure so the person can read it before another
    // window opens.
    for (const later of roles.slice(index + 1)) {
      report(fail(CHECKS.signIn(later), `not run: ${roles[index]} sign-in did not finish`));
    }
    return;
  }
}

// --forget-sessions [starter|brand]: deletes the named role's saved session,
// or both, through deleteSavedSession (marked folders only).
async function runForget(env, roles, report) {
  const session = checkSessionDir(env);
  if (!session.result.ok) {
    report(session.result);
    return;
  }
  for (const role of roles) {
    const outcome = await deleteSavedSession(session.dir, role);
    if (outcome === 'deleted') report(pass(CHECKS.forgotten(role)));
    else if (outcome === 'none') report(pass(CHECKS.nothingToForget(role)));
    else report(fail(CHECKS.forgotten(role), outcome === 'in-use' ? IN_USE_REASON : UNMARKED_REASON, { setup: true }));
  }
}

async function checkMessages(cdp, page, role, target, expectedConversationId, report, sensitive) {
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_SOURCE }, page.sessionId);
  // US-007: before any page script, so no call_request_* capture from this
  // run reaches PostHog, in every mode that opens signed-in /messages.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE_RECORDER_SOURCE }, page.sessionId);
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

// --- Test card (--send-test-card): in the browser ---------------------------
// US-002 e2e test 1: a card sent in client mode shows for both people. Runs
// only with the explicit flag, after a role's /messages checks pass, in that
// role's Chrome while it still shows the shared conversation. `card` is the
// run's state: { adapterSource, startUtc, conversationId, requestId,
// sendAttempted }.

// Loads the local adapter source into the page through DevTools (not
// jsDelivr), under ADAPTER_KEY.
async function injectAdapter(cdp, page, adapterSource) {
  const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
    expression: adapterInjectionSource(adapterSource),
    returnByValue: true,
    silent: true,
  }, page.sessionId, EVAL_TIMEOUT_MS);
  if (exceptionDetails || !result || result.value !== true) throw new Error('the local call request adapter did not load in the page');
}

// The run's one send. Never retried: a timeout may still have sent the card.
async function sendTestCard(cdp, page, card, report, sensitive) {
  if (card.sendAttempted) {
    report(fail(CHECKS.testCardSent, 'not run: this run already tried its one send'));
    return;
  }
  card.sendAttempted = true;
  let sent;
  try {
    sent = await callInPage(cdp, page, pageSendTestCard, [STAGING_ORIGIN, ADAPTER_KEY, TEST_CARD_SENT_KEY, {
      conversationId: card.conversationId,
      startUtc: card.startUtc,
      brandTz: TEST_CARD_BRAND_TZ,
      callTypes: [...TEST_CARD_CALL_TYPES],
    }], SEND_TIMEOUT_MS);
  } catch (error) {
    report(fail(CHECKS.testCardSent, `${errorReason(error)}; a card may still have been sent, so look at the conversation before running again`));
    return;
  }
  if (sent && typeof sent.requestId === 'string' && sent.requestId) sensitive.add(sent.requestId);
  const result = evaluateTestCardSent(sent);
  report(result);
  if (result.ok) card.requestId = sent.requestId;
}

async function runTestCard(cdp, page, role, selectedId, card, report, sensitive) {
  const shows = CHECKS.testCardShows(role);
  if (role === 'starter') {
    card.conversationId = selectedId;
    await injectAdapter(cdp, page, card.adapterSource);
    await sendTestCard(cdp, page, card, report, sensitive);
    if (!card.requestId) {
      report(fail(shows, 'not run: the test card was not sent'));
      return;
    }
  } else {
    if (!card.requestId) {
      report(fail(shows, 'not run: the Starter did not send the test card'));
      return;
    }
    if (selectedId !== card.conversationId) {
      report(fail(shows, 'not run: the Brand selected a different conversation than the Starter'));
      return;
    }
    await injectAdapter(cdp, page, card.adapterSource);
  }
  const read = await pollPage(cdp, page, pageListTestCards, [STAGING_ORIGIN, ADAPTER_KEY, card.conversationId, role],
    (value) => testCardReadSettled(value, card.requestId), { pollMs: CARD_POLL_MS });
  report(withWait(evaluateTestCardSeen(role, read.value, card.requestId), read.timedOut));
}

// --- Read time (--read-time): in the browser ---------------------------------
// US-003: the Starter's page calls the Xano read-time endpoint with its own
// bearer, while it still shows the shared conversation. Sends no message.

// Reads the two seed messages in a role's page until `evaluate` passes, the
// page gives a final answer, or the wait runs out.
function readSeed(cdp, page, conversationId, ids, evaluate) {
  return pollPage(cdp, page, pageThursdaySeed, [STAGING_ORIGIN, MESSAGES_CLIENT_OWNER, SEED_SENT_KEY, {
    action: 'read',
    conversationId,
    texts: [SEED_MESSAGES.starter, SEED_MESSAGES.brand],
    ids,
    timeoutMs: SEED_READ_TIMEOUT_MS,
  }], (value) => seedReadSettled(value, evaluate), { pollMs: SEED_POLL_MS });
}

// With expectThursday (--expect-thursday-5pm) it first reads when the
// Starter's seed message was sent, and sends the page's timezone as both
// people's: both test members' pages run in Chrome on this machine, so that
// is the Brand's real timezone here, and "Thursday 5pm" in the reply means
// the same clock time as in the question.
async function runReadTime(cdp, page, selectedId, report, sensitive, { expectThursday = false } = {}) {
  const names = [CHECKS.readTimeShared, CHECKS.readTimeCached, CHECKS.readTimeForeign];
  if (expectThursday) names.push(CHECKS.readTimeThursday);
  let sentAt = null;
  if (expectThursday) {
    const seed = await readSeed(cdp, page, selectedId, ['', ''], evaluateThursdaySeedFound);
    const found = withWait(evaluateThursdaySeedFound(seed.value), seed.timedOut);
    report(found);
    if (found.ok) sentAt = seedSentAt(seed.value);
  }
  const madeUpId = madeUpConversationId();
  sensitive.add(madeUpId);
  const requests = [
    { conversationId: selectedId, brandTz: READ_TIME_BRAND_TZ, brandTzFromPage: expectThursday },
    { conversationId: selectedId, brandTz: READ_TIME_BRAND_TZ, brandTzFromPage: expectThursday },
    { conversationId: madeUpId, brandTz: READ_TIME_BRAND_TZ },
  ];
  let read;
  try {
    read = await callInPage(cdp, page, pageReadTime,
      [STAGING_ORIGIN, READ_TIME_URL, READ_TIME_URL, requests, READ_TIME_FETCH_TIMEOUT_MS], READ_TIME_PAGE_TIMEOUT_MS);
  } catch (error) {
    const reason = errorReason(error);
    for (const name of names) report(fail(name, reason));
    return;
  }
  if (!read || read.ok !== true || !Array.isArray(read.calls) || read.calls.length !== requests.length) {
    const reason = `not run: the page answered ${reasonCode(read && read.reason)}`;
    for (const name of names) report(fail(name, reason));
    return;
  }
  const [shared, again, foreign] = read.calls;
  report(evaluateReadTimeShared(shared));
  report(evaluateReadTimeCached(shared, again));
  report(evaluateReadTimeForeign(foreign));
  if (!expectThursday) return;
  let expected = null;
  if (sentAt !== null && typeof read.starterTz === 'string' && read.starterTz) {
    try {
      expected = comingThursday5pmUtc(sentAt, read.starterTz);
    } catch {
      expected = null;
    }
  }
  report(evaluateReadTimeThursday(shared, expected));
}

// --- Thursday seed (--seed-thursday-5pm): in the browser ----------------------
// The owner-approved live scenario: the Starter asks "Does Thursday at 5pm
// work for a call?" and the Brand answers "Yes, Thursday 5pm works for me.",
// each through its own /messages page's TalkJS session, after that role's
// /messages checks pass. `seed` is the run's state: { conversationId,
// attempted: { starter, brand }, ids: { starter, brand }, starterShown,
// reseed, guardAfter }. With reseed (--reseed) the Starter's page first runs
// decideReseed and sends nothing unless it passes.

// One role's one send. Never retried: a timeout may still have sent it.
async function sendSeed(cdp, page, role, seed, guardTexts, report, sensitive) {
  const name = CHECKS.seedSent(role);
  if (seed.attempted[role]) {
    report(fail(name, 'not run: this run already tried this send'));
    return false;
  }
  seed.attempted[role] = true;
  let sent;
  try {
    const input = {
      action: 'send',
      conversationId: seed.conversationId,
      text: SEED_MESSAGES[role],
      guardTexts,
      timeoutMs: SEED_READ_TIMEOUT_MS,
    };
    // --reseed: the earlier pair (up to the time the re-seed was allowed at) passes the guard.
    if (seed.reseed && seed.guardAfter > 0) input.guardAfter = seed.guardAfter;
    sent = await callInPage(cdp, page, pageThursdaySeed, [STAGING_ORIGIN, MESSAGES_CLIENT_OWNER, SEED_SENT_KEY, input], SEED_SEND_TIMEOUT_MS);
  } catch (error) {
    report(fail(name, `${errorReason(error)}; the message may still have been sent, so look at the conversation before running again`));
    return false;
  }
  if (sent && typeof sent.messageId === 'string' && sent.messageId) sensitive.add(sent.messageId);
  const result = evaluateSeedSent(role, sent);
  report(result);
  if (result.ok) seed.ids[role] = typeof sent.messageId === 'string' ? sent.messageId : '';
  return result.ok;
}

// --reseed: reads the seed pair (with the page's timezone) and the
// conversation's cards and chat, then decideReseed. Read only.
async function checkReseed(cdp, page, conversationId) {
  const seedRead = await readSeed(cdp, page, conversationId, ['', ''], evaluateThursdaySeedFound);
  // The page's adapter may still be loading with the row: retried until it
  // answers or refuses for good.
  const conversation = await pollPage(cdp, page, pageRowConversation, [STAGING_ORIGIN, MESSAGES_CLIENT_OWNER, {
    conversationId,
    seedTexts: [SEED_MESSAGES.starter, SEED_MESSAGES.brand],
    timeoutMs: SEED_READ_TIMEOUT_MS,
  }], (value) => Boolean(value && (value.ok === true || FINAL_SEED_READ_REASONS.includes(value.reason))), { pollMs: SEED_POLL_MS });
  return withWait(decideReseed(seedRead.value, conversation.value), seedRead.timedOut || conversation.timedOut);
}

async function runSeed(cdp, page, role, selectedId, seed, report, sensitive) {
  const read = (evaluate) => readSeed(cdp, page, seed.conversationId, [seed.ids.starter, seed.ids.brand], evaluate);
  const settle = async (evaluate) => {
    const polled = await read(evaluate);
    const result = withWait(evaluate(polled.value), polled.timedOut);
    report(result);
    return result.ok;
  };

  if (role === 'starter') {
    seed.conversationId = selectedId;
    if (seed.reseed) {
      const allowed = await checkReseed(cdp, page, selectedId);
      report(allowed.ok ? { name: allowed.name, ok: true, detail: allowed.detail } : allowed);
      if (!allowed.ok) {
        report(fail(CHECKS.seedSent('starter'), 'not run: the re-seed was refused, so nothing was sent'));
        report(fail(CHECKS.seedShows('starter'), 'not run: the Starter\'s message was not sent'));
        return;
      }
      seed.guardAfter = allowed.after;
    }
    // Refuses when either seed message is already there: one seed only (with
    // --reseed: one newer than the pair the re-seed follows).
    if (!await sendSeed(cdp, page, 'starter', seed, [SEED_MESSAGES.starter, SEED_MESSAGES.brand], report, sensitive)) {
      report(fail(CHECKS.seedShows('starter'), 'not run: the Starter\'s message was not sent'));
      return;
    }
    seed.starterShown = await settle((value) => evaluateSeedMessage(CHECKS.seedShows('starter'), value, 0, { fromMe: true, sentId: seed.ids.starter }));
    return;
  }

  const brandNames = [CHECKS.seedStarterSeen, CHECKS.seedSent('brand'), CHECKS.seedShows('brand')];
  const notRun = (reason) => {
    for (const name of brandNames) report(fail(name, reason));
  };
  if (!seed.starterShown) return notRun('not run: the Starter\'s message was not sent and read back');
  if (selectedId !== seed.conversationId) return notRun('not run: the Brand selected a different conversation than the Starter');
  // The Brand answers only a question it can see.
  if (!await settle((value) => evaluateSeedMessage(CHECKS.seedStarterSeen, value, 0, { fromMe: false, sentId: seed.ids.starter }))) {
    for (const name of brandNames.slice(1)) report(fail(name, 'not run: the Brand cannot see the Starter\'s message'));
    return;
  }
  if (!await sendSeed(cdp, page, 'brand', seed, [SEED_MESSAGES.brand], report, sensitive)) {
    report(fail(CHECKS.seedShows('brand'), 'not run: the Brand\'s reply was not sent'));
    return;
  }
  await settle((value) => evaluateSeedMessage(CHECKS.seedShows('brand'), value, 1, { fromMe: true, sentId: seed.ids.brand, afterIndex: 0 }));
}

// --- Call request row (--local-code, --call-request-row): in the browser ------

const LOCAL_CODE_HEADERS = Object.freeze([
  { name: 'Content-Type', value: 'application/javascript; charset=utf-8' },
  { name: 'Cache-Control', value: 'no-store' },
  { name: 'Access-Control-Allow-Origin', value: '*' },
]);

// Turns on, before /messages loads, what the row checks watch in that role's
// page: with `localCode` ({ sources }) the four local files are served in
// place of the jsDelivr @main copies (every other paused request is let
// through unchanged, and only those four URLs are paused at all); with
// `network`, read-time POSTs and the requests for messages.js and the call
// request files (with their query strings) are recorded;
// with `frames`, the page's out-of-process frames (TalkJS, and the panel in
// it) are attached so the panel can be read. Records stay in this process
// and are never printed.
async function instrumentPage(cdp, page, { localCode = null, network = false, frames = false } = {}) {
  const state = {
    pageSessionId: page.sessionId,
    served: {},
    readTimePosts: [],
    callRequestRequests: [],
    // messages.js and the two call request files, in request order, as
    // { file, query } (messagesScriptOf). Never printed.
    scriptRequests: [],
    frameSessions: new Set(),
    localCode: Boolean(localCode),
    // Set by holdAvailability: the paused availability reads' request ids.
    held: null,
    stop: () => {},
  };
  const owned = (sessionId) => sessionId === page.sessionId || state.frameSessions.has(sessionId);
  state.stop = cdp.onEvent((message) => {
    const params = message.params || {};
    if (message.method === 'Fetch.requestPaused' && message.sessionId === page.sessionId) {
      const url = String((params.request && params.request.url) || '');
      const file = localCode ? localCodeFileFor(url) : null;
      const source = file ? localCode.sources[file] : null;
      if (state.held && url.startsWith(AVAILABILITY_READ_URL)) {
        state.held.push(params.requestId);
      } else if (source) {
        state.served[file] = (state.served[file] || 0) + 1;
        cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: LOCAL_CODE_HEADERS.map((header) => ({ ...header })),
          body: Buffer.from(source, 'utf8').toString('base64'),
        }, message.sessionId).catch(() => {});
      } else {
        cdp.send('Fetch.continueRequest', { requestId: params.requestId }, message.sessionId).catch(() => {});
      }
    } else if (message.method === 'Network.requestWillBeSent' && network && message.sessionId === page.sessionId) {
      const request = params.request || {};
      if (request.method === 'POST' && request.url === READ_TIME_URL) {
        state.readTimePosts.push({ at: Date.now(), conversationId: readTimeConversationOf(request.postData) });
      }
      const file = callRequestFileOf(request.url);
      if (file) state.callRequestRequests.push(file);
      const script = messagesScriptOf(request.url);
      if (script) state.scriptRequests.push(script);
    } else if (message.method === 'Target.attachedToTarget' && frames && owned(message.sessionId)) {
      const info = params.targetInfo || {};
      if (info.type === 'iframe' && params.sessionId) {
        state.frameSessions.add(params.sessionId);
        cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, params.sessionId).catch(() => {});
      }
    } else if (message.method === 'Target.detachedFromTarget' && frames) {
      state.frameSessions.delete(params.sessionId);
    }
  });
  if (localCode) await cdp.send('Fetch.enable', { patterns: localCodePatterns() }, page.sessionId);
  if (network) await cdp.send('Network.enable', {}, page.sessionId);
  if (frames) await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, page.sessionId);
  return state;
}

// Pauses the page's availability reads until the returned release() runs.
// Reads only are held, and release() lets each one through unchanged.
async function holdAvailability(cdp, page, instrumentation) {
  const base = instrumentation.localCode ? localCodePatterns() : [];
  const held = [];
  instrumentation.held = held;
  await cdp.send('Fetch.enable', { patterns: [...base, { urlPattern: `${AVAILABILITY_READ_URL}*`, requestStage: 'Request' }] }, page.sessionId);
  let released = false;
  return {
    held,
    async release() {
      if (released) return;
      released = true;
      instrumentation.held = null;
      for (const requestId of held) await cdp.send('Fetch.continueRequest', { requestId }, page.sessionId).catch(() => {});
      await cdp.send(base.length ? 'Fetch.enable' : 'Fetch.disable', base.length ? { patterns: base } : {}, page.sessionId).catch(() => {});
    },
  };
}

function findFrame(tree, test) {
  if (!tree) return null;
  if (tree.frame && test(tree.frame)) return tree.frame;
  for (const child of tree.childFrames || []) {
    const found = findFrame(child, test);
    if (found) return found;
  }
  return null;
}

// The row's panel frame, in the page or any attached frame target.
async function findPanelFrame(cdp, instrumentation) {
  for (const sessionId of [instrumentation.pageSessionId, ...instrumentation.frameSessions]) {
    let tree = null;
    try {
      ({ frameTree: tree } = await cdp.send('Page.getFrameTree', {}, sessionId, 5000));
    } catch {
      continue;
    }
    const frame = findFrame(tree, (candidate) => isPanelFrameUrl(candidate.url));
    if (frame) return { sessionId, frameId: frame.id };
  }
  return null;
}

// Runs fixed source in an isolated world of the panel frame: it shares the
// panel's DOM, not its scripts.
async function evalInPanel(cdp, instrumentation, source) {
  const frame = await findPanelFrame(cdp, instrumentation);
  if (!frame) return null;
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frame.frameId, worldName: 'staging-messages-e2e' }, frame.sessionId, 5000);
  const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
    expression: source, contextId: executionContextId, returnByValue: true, silent: true,
  }, frame.sessionId, 5000);
  if (exceptionDetails) throw new Error('the panel check threw');
  return result ? result.value : null;
}

// What the row's surface shows now: the panel read in its own frame, or the
// overlay read in the page.
// `problem` names, with a fixed label, why nothing could be read.
async function readVisibleRow(cdp, page, instrumentation, surface) {
  if (surface === 'panel') {
    try {
      const frame = await findPanelFrame(cdp, instrumentation);
      if (!frame) return { visible: null, problem: 'the panel frame was not found' };
      const visible = await evalInPanel(cdp, instrumentation, PANEL_READ_SOURCE);
      return { visible, problem: visible ? '' : 'the panel page has no row' };
    } catch {
      return { visible: null, problem: 'the panel frame could not be read' };
    }
  }
  const value = await callInPage(cdp, page, pageCallRequestRow, [STAGING_ORIGIN, PROBE_KEY]).catch(() => null);
  return value && value.overlay ? { visible: value.overlay, problem: '' } : { visible: null, problem: 'the overlay row is not in the page' };
}

async function pollVisibleRow(cdp, page, instrumentation, surface, isDone, timeoutMs = CHECK_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let read = null;
  for (;;) {
    read = await readVisibleRow(cdp, page, instrumentation, surface);
    if (isDone(read.visible)) return { value: read.visible, timedOut: false, problem: '' };
    if (Date.now() >= deadline) return { value: read.visible, timedOut: true, problem: read.problem };
    await sleep(500);
  }
}

// The row's own state, as fixed labels, for a failure reason.
export function rowStateNote(value) {
  const row = value && value.row;
  if (!row) return '';
  const view = row.view && row.view.mode ? row.view.mode : 'none';
  const shown = row.shown && row.shown.mode ? row.shown.mode : 'nothing';
  const read = row.readTime && /^[a-z-]{1,20}$/.test(row.readTime.lastOutcome || '') ? row.readTime.lastOutcome : 'no answer';
  const readies = Number(row.panelReadies) || 0;
  return `row state ${view}, ${row.surface || 'no surface'} shows ${shown}, panel loads ${readies}, read-time ${read}`;
}

const ROW_STARTER_CHECKS = Object.freeze([
  CHECKS.readTimeSeedFound, CHECKS.rowShows, CHECKS.rowQuery, CHECKS.rowExpected(null),
  CHECKS.rowSuggests, CHECKS.rowInTime, CHECKS.rowReadTime, CHECKS.rowShownEvent, CHECKS.rowPicker,
]);
const SUGGESTED_CHECKS = Object.freeze([CHECKS.suggestedSent, CHECKS.suggestedShows, CHECKS.suggestedCard, CHECKS.suggestedSentEvent]);

// US-007: the page's recorded call_request_* captures, or null.
const readCaptures = (cdp, page) => callInPage(cdp, page, pageCallRequestCaptures, [STAGING_ORIGIN, CAPTURE_RECORDER_KEY, CAPTURE_RECORDER_MARK]).catch(() => null);

// US-004 e2e 1 and 2 on the Starter's page, and with `suggested` (the run's
// state for --send-suggested-request) e2e 3: one send through the row.
// The row must show one state, decided from the conversation (expectedRowState):
// the Thursday 5pm suggestion (with the 5 s timing and the picker), or, when
// this Starter already has an open request at that time, Request sent for it
// (with Change and Cancel, no suggestion, and the 5 s timing). Results of the
// second kind carry `slot`, the ROW_STARTER_CHECKS name they stand in for,
// so the not-run bookkeeping stays one list.
async function runCallRequestRow(cdp, page, selectedId, instrumentation, report, { suggested = null } = {}) {
  const later = suggested ? [...ROW_STARTER_CHECKS, ...SUGGESTED_CHECKS] : [...ROW_STARTER_CHECKS];
  const done = new Set();
  const say = (result) => {
    done.add(result.slot || result.name);
    report(result);
  };
  const notRun = (reason) => {
    for (const name of later) if (!done.has(name)) say(fail(name, reason));
  };

  // The agreed time the shared conversation holds (US-003's seed).
  const seed = await readSeed(cdp, page, selectedId, ['', ''], evaluateThursdaySeedFound);
  const seedFound = withWait(evaluateThursdaySeedFound(seed.value), seed.timedOut);
  say(seedFound);
  const sentAt = seedFound.ok ? seedSentAt(seed.value) : null;

  const shows = await pollPage(cdp, page, pageCallRequestRow, [STAGING_ORIGIN, PROBE_KEY], rowSettled, { pollMs: 500 });
  const showsResult = withWait(evaluateRowShows(shows.value), shows.timedOut);
  say(showsResult);
  // The two files are requested before the row installs, so this reads the
  // whole record whether or not the row showed.
  say(evaluateRowFilesQuery(instrumentation.scriptRequests));
  if (!showsResult.ok) return notRun('not run: the row did not show');
  const surface = shows.value.row.surface;
  const starterTz = shows.value.row.starterTz;
  let expected = null;
  try {
    expected = sentAt !== null && starterTz ? comingThursday5pmUtc(sentAt, starterTz) : null;
  } catch {
    expected = null;
  }
  const expectedLabel = expected ? rowLabel(expected, starterTz) : '';

  // The one state the row must show, from the conversation alone.
  const conversation = expected
    ? await callInPage(cdp, page, pageRowConversation, [STAGING_ORIGIN, MESSAGES_CLIENT_OWNER, {
      conversationId: selectedId,
      seedTexts: [SEED_MESSAGES.starter, SEED_MESSAGES.brand],
      timeoutMs: SEED_READ_TIMEOUT_MS,
    }]).catch(() => null)
    : null;
  const decision = expectedRowState(conversation, expected);
  say(evaluateRowExpected(decision));
  if (decision.state !== 'sent' && decision.state !== 'suggest') return notRun('not run: the expected row state is not decided');

  if (decision.state === 'sent') {
    const shown = await pollVisibleRow(cdp, page, instrumentation, surface, (value) => rowShowsSent(value, expectedLabel));
    const state = await callInPage(cdp, page, pageCallRequestRow, [STAGING_ORIGIN, PROBE_KEY]).catch(() => null);
    let sentShows = withWait(evaluateRowSent(shown.value, state, expectedLabel), shown.timedOut);
    if (!sentShows.ok) {
      const notes = [shown.problem, rowStateNote(state)].filter(Boolean).join('; ');
      if (notes) sentShows = { ...sentShows, reason: `${sentShows.reason} (${notes})` };
    }
    say(sentShows);
    say(evaluateRowSentControls(shown.value, state));
    say(evaluateRowInTime(state, 'sent'));
    const before = instrumentation.readTimePosts.length;
    await sleep(ROW_QUIET_MS);
    const posts = instrumentation.readTimePosts.slice();
    say(evaluateRowReadTime({
      shared: posts.filter((post) => post.conversationId === selectedId).length,
      total: posts.length,
      quiet: posts.length - before,
    }));
    say({ ...evaluateRowShownEvent(await readCaptures(cdp, page), 'sent'), slot: CHECKS.rowShownEvent });
    // --send-suggested-request: the row offers nothing to send at that time.
    return notRun('not run: this Starter already has an open request at the agreed time');
  }

  const visible = await pollVisibleRow(cdp, page, instrumentation, surface, (value) => rowShowsSuggestion(value, expectedLabel));
  const timing = await callInPage(cdp, page, pageCallRequestRow, [STAGING_ORIGIN, PROBE_KEY]).catch(() => null);
  let suggests = withWait(evaluateRowSuggests(visible.value, expectedLabel), visible.timedOut);
  if (!suggests.ok) {
    const notes = [visible.problem, rowStateNote(timing)].filter(Boolean).join('; ');
    if (notes) suggests = { ...suggests, reason: `${suggests.reason} (${notes})` };
  }
  say(suggests);
  say(evaluateRowInTime(timing));

  const before = instrumentation.readTimePosts.length;
  await sleep(ROW_QUIET_MS);
  const posts = instrumentation.readTimePosts.slice();
  say(evaluateRowReadTime({
    shared: posts.filter((post) => post.conversationId === selectedId).length,
    total: posts.length,
    quiet: posts.length - before,
  }));

  if (!suggests.ok) return notRun('not run: the row does not suggest the agreed time');
  // US-007: after the quiet wait, the suggestion was counted once.
  say(evaluateRowShownEvent(await readCaptures(cdp, page)));
  // Open the picker through the row's own button.
  let opened = false;
  if (surface === 'panel') opened = await evalInPanel(cdp, instrumentation, PANEL_OPEN_PICKER_SOURCE).catch(() => false);
  else {
    const click = await callInPage(cdp, page, pageCallRequestClick, [STAGING_ORIGIN, '[data-starters-call-request-row] [data-a="open-picker"]', '']).catch(() => null);
    opened = Boolean(click && click.ok);
  }
  if (!opened) return notRun('not run: the row\'s Send call request button could not be pressed');
  const picker = await pollPage(cdp, page, pageCallRequestRow, [STAGING_ORIGIN, PROBE_KEY], pickerSettled, { timeoutMs: PICKER_WAIT_MS, pollMs: 500 });
  const pickerResult = evaluatePicker(picker.value, pickerValues(expected, starterTz));
  say(pickerResult);

  if (!suggested) {
    await callInPage(cdp, page, pageCallRequestClick, [STAGING_ORIGIN, '[data-starters-call-request-dialog] [data-a="close"]', '']).catch(() => null);
    return undefined;
  }
  if (!pickerResult.ok) return notRun('not run: the picker was not ready to send');
  if (suggested.attempted) return notRun('not run: this run already tried its one send');

  // The run's one send, through the picker's own Send button. Never retried.
  suggested.attempted = true;
  let click;
  try {
    click = await callInPage(cdp, page, pageCallRequestClick, [STAGING_ORIGIN, '[data-starters-call-request-send]', SUGGESTED_SENT_KEY]);
  } catch (error) {
    return notRun(`${errorReason(error)}; a card may still have been sent, so look at the conversation before running again`);
  }
  const after = await pollPage(cdp, page, pageCallRequestRow, [STAGING_ORIGIN, PROBE_KEY], suggestedSendSettled, { timeoutMs: SUGGESTED_SEND_TIMEOUT_MS, pollMs: 500 });
  const sent = evaluateSuggestedSent(click, after.value, expectedLabel);
  say(sent);
  if (!sent.ok) return notRun('not run: the suggested request was not sent');
  const shown = await pollVisibleRow(cdp, page, instrumentation, surface, (value) => Boolean(value && value.mode === 'sent' && String(value.text || '').includes(expectedLabel)));
  say(withWait(evaluateSuggestedShows(shown.value, expectedLabel), shown.timedOut));
  const card = await pollPage(cdp, page, pageNewestCard, [STAGING_ORIGIN, selectedId],
    (value) => Boolean(value && (value.ok !== true ? FINAL_READ_REASONS.includes(value.reason) : value.newest && Date.parse(value.newest.startUtc) === Date.parse(expected))),
    { pollMs: CARD_POLL_MS });
  say(withWait(evaluateSuggestedCard(card.value, expected), card.timedOut));
  // US-007 e2e 1: the one send recorded exactly one call_request_sent.
  say(evaluateSentEvent(await readCaptures(cdp, page)));
  return undefined;
}

// --screenshot: the chat pane's box in page pixels, from the top frame of the
// staging page only.
export function pageChatPaneBox(origin, selector) {
  if (window.location.origin !== origin || window.top !== window) return null;
  const pane = document.querySelector(selector);
  if (!pane) return null;
  const box = pane.getBoundingClientRect();
  return { x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.width, height: box.height };
}

// --screenshot-height: the tab size for the capture. Without the option it is
// the fixed 1280 x 900 it always was.
export function screenshotViewport(height = null) {
  return { width: SCREENSHOT_VIEWPORT.width, height: height === null || height === undefined ? SCREENSHOT_VIEWPORT.height : height };
}

// --screenshot-height: in the staging top frame only, scroll to the top and
// stretch the chat pane down to the bottom of a tab `viewportHeight` tall
// (never shorter than it already is), in this tab only. Returns the pane's
// new height, or null.
export function pageStretchChatPane(origin, selector, viewportHeight) {
  if (window.location.origin !== origin || window.top !== window) return null;
  const pane = document.querySelector(selector);
  if (!pane || !(viewportHeight > 0)) return null;
  window.scrollTo(0, 0);
  const box = pane.getBoundingClientRect();
  const px = Math.max(Math.ceil(box.height), Math.floor(viewportHeight - (box.top + window.scrollY)));
  pane.style.setProperty('height', `${px}px`, 'important');
  return pane.getBoundingClientRect().height;
}

// --screenshot: one PNG of this role's chat pane, taken after its checks. The
// page is set to a fixed desktop size first (this tab only; the saved profile
// keeps nothing), then given a moment to lay out. With `height`
// (--screenshot-height) the tab is that tall and the chat pane, which the
// Messages page sizes at a fixed 45rem, is stretched to the bottom of it, so
// TalkJS lays out a taller chat and older messages fit. Returns { file, paneHeight }
// with the file name only, or { reason } with a fixed reason that never names
// the folder.
async function saveChatPaneScreenshot(cdp, page, role, dir, height = null, moment = 'chat') {
  let clip;
  let paneHeight = null;
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...screenshotViewport(height), deviceScaleFactor: 1, mobile: false }, page.sessionId);
    if (height !== null) {
      paneHeight = await callInPage(cdp, page, pageStretchChatPane, [STAGING_ORIGIN, SCREENSHOT_CONTAINER, height]);
      if (!(paneHeight > 0)) return { reason: 'the chat pane was not found on the page' };
    }
    await sleep(SCREENSHOT_SETTLE_MS);
    clip = screenshotClip(await callInPage(cdp, page, pageChatPaneBox, [STAGING_ORIGIN, SCREENSHOT_CONTAINER]));
  } catch (error) {
    return { reason: `the page could not be measured (${errorReason(error)})` };
  }
  if (!clip) return { reason: 'the chat pane was not found on the page' };
  let data;
  try {
    ({ data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true }, page.sessionId, CDP_TIMEOUT_MS));
  } catch (error) {
    return { reason: `Chrome did not capture the pane (${errorReason(error)})` };
  }
  if (typeof data !== 'string' || !data) return { reason: 'Chrome returned no image' };
  const file = screenshotFileName(role, new Date(), moment);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(dir, file), Buffer.from(data, 'base64'), { mode: 0o600, flag: 'wx' });
  } catch {
    return { reason: 'the file could not be written to the screenshot folder' };
  }
  return paneHeight === null ? { file } : { file, paneHeight: Math.round(paneHeight) };
}

// US-004 e2e 4 on the Brand's page: no row, no read-time call.
async function runBrandNoRow(cdp, page, instrumentation, report) {
  await sleep(BRAND_WATCH_MS);
  const value = await callInPage(cdp, page, pageNoCallRequestRow, [STAGING_ORIGIN]);
  report(evaluateBrandNoRow(value, instrumentation.callRequestRequests));
  report(evaluateBrandNoReadTime(instrumentation.readTimePosts.length));
}

// Why no document draws a card, from counts only: how many cards the
// conversation holds from the Starter, the most theme message rows drawn in
// one document, and how many documents (the page and each attached frame
// target) could be read.
export function noCardDrawnReason(stats = {}) {
  const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
  const facts = `conversation ${count(stats.conversationCards)} Starter cards; ${count(stats.rows)} message rows drawn; ${count(stats.read)} of ${count(stats.documents)} documents read`;
  if (count(stats.rows) > 0) return `the theme draws message rows but no call request card (${facts})`;
  return `no call request card is drawn in the chat (${facts})`;
}

// The page's documents and each attached frame target's (the TalkJS chat is
// an out-of-process frame), frame targets first.
const chatSessions = (instrumentation) => [...instrumentation.frameSessions, instrumentation.pageSessionId];

async function chatDomCards(cdp, sessionId) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, sessionId, 10000);
  return cardsInDomTree(root);
}

// The drawn cards: from whichever document draws the most cards (then the
// most rows), with that document's session for the presses.
// { sessionId, cards: [{ book, decline }], rows, stats } or { problem, stats }.
async function readTalkJsChat(cdp, instrumentation) {
  const sessions = chatSessions(instrumentation);
  const stats = { documents: sessions.length, read: 0, rows: 0 };
  let best = null;
  for (const sessionId of sessions) {
    const found = await chatDomCards(cdp, sessionId).catch(() => null);
    if (!found) continue;
    stats.read += 1;
    stats.rows = Math.max(stats.rows, found.rows);
    if (!best || found.cards.length > best.cards.length || (found.cards.length === best.cards.length && found.rows > best.rows)) {
      best = { sessionId, cards: found.cards.map((card) => ({ book: Boolean(card.book), decline: Boolean(card.decline) })), rows: found.rows };
    }
  }
  if (!best) return { problem: 'the chat could not be read', stats };
  return { ...best, stats };
}

async function pollTalkJsChat(cdp, instrumentation, timeoutMs = CARD_BUTTONS_WAIT_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const chat = await readTalkJsChat(cdp, instrumentation).catch(() => ({ problem: 'the chat could not be read' }));
    if (chat.cards && chat.cards.length) return chat;
    if (Date.now() >= deadline) return chat;
    await sleep(500);
  }
}

// Clicks one card's own Book this call or Decline button, in the document
// the cards were read from: the drawn cards are read again so the node is
// current, and the press is refused if the chat changed since. The click is
// the button element's own click(), the same as a person's.
async function pressCard(cdp, chat, op, domIndex) {
  if (op !== 'book' && op !== 'decline') return { ok: false, reason: 'unknown' };
  try {
    const found = await chatDomCards(cdp, chat.sessionId);
    if (found.cards.length !== chat.cards.length) return { ok: false, reason: 'changed' };
    const card = found.cards[domIndex];
    if (!card) return { ok: false, reason: 'missing' };
    const nodeId = op === 'book' ? card.book : card.decline;
    if (!nodeId) return { ok: false, reason: 'no_button' };
    const { object } = await cdp.send('DOM.resolveNode', { nodeId }, chat.sessionId, 5000);
    if (!object || !object.objectId) return { ok: false, reason: 'missing' };
    await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.click(); }', silent: true }, chat.sessionId, 5000);
    return { ok: true };
  } catch {
    return null;
  }
}

const CARD_BUTTONS_CHECKS = Object.freeze([
  CHECKS.cardButtonsInstalled, CHECKS.cardButtonsNotOpen, CHECKS.cardButtonsOpenCard(false),
  CHECKS.cardButtonsBookEvent, CHECKS.cardButtonsChooser, CHECKS.cardButtonsDecline,
]);

// Closes whatever booking modal is open and waits for its closing animation.
// Still fails (stillOpen) when a modal stays open.
async function closeChooser(cdp, page) {
  let closed = null;
  for (let i = 0; i < CHOOSER_CLOSE_TRIES; i += 1) {
    closed = await callInPage(cdp, page, pageCloseChooser, [STAGING_ORIGIN, CHOOSER_MODALS]).catch(() => null);
    if (!closed || closed.ok !== true || !closed.stillOpen) return closed;
    const shut = await pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS],
      (value) => Boolean(value && value.chooser && !chooserOpenIn(value)), { timeoutMs: CHOOSER_CLOSE_WAIT_MS, pollMs: 200 });
    if (!shut.timedOut) return { ok: true, stillOpen: false };
  }
  return closed;
}

const readCardButtons = (cdp, page) => callInPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS]).catch(() => null);

// How many `type` listeners the page's window holds, through DevTools
// (the list Chrome's getEventListeners(window) shows). Types only, never a
// handler's source. null when it cannot be read.
async function windowListenerCount(cdp, page, type) {
  const objectGroup = 'staging-messages-e2e-listeners';
  try {
    const { result: win } = await cdp.send('Runtime.evaluate', { expression: 'window', objectGroup }, page.sessionId, EVAL_TIMEOUT_MS);
    if (!win || !win.objectId) return null;
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: win.objectId }, page.sessionId, EVAL_TIMEOUT_MS);
    return Array.isArray(listeners) ? listeners.filter((listener) => listener && listener.type === type).length : null;
  } catch {
    return null;
  } finally {
    cdp.send('Runtime.releaseObjectGroup', { objectGroup }, page.sessionId).catch(() => {});
  }
}

const CARD_BUTTON_EVENT_CHECKS = Object.freeze([CHECKS.cardButtonsBookEvents, CHECKS.cardButtonsDeclineEvent]);

// US-006 e2e 1 to 3 on the Brand's page, then (US-007) the PostHog captures
// those presses recorded in the page: one per Book press, and one Decline
// counted before its confirm. Never sent to PostHog.
async function runCardButtons(cdp, page, selectedId, instrumentation, report, shots = null) {
  const marks = { declineAsked: null };
  await runCardButtonSteps(cdp, page, selectedId, instrumentation, report, shots, marks);
  const captures = await readCaptures(cdp, page);
  const buttons = await readCardButtons(cdp, page);
  report(evaluateBookClickedEvents(captures, buttons));
  report(evaluateDeclineClickedEvent(marks.declineAsked, captures, buttons));
}

// US-006 e2e 1 to 3 on the Brand's page. Presses the card's own buttons in
// the TalkJS chat; never books, pays or sends: the chooser is closed again
// without anything picked, and Decline is confirmed only in client mode,
// where the adapter writes nothing. e2e 3 runs on a card whose booking has
// closed; e2e 1 and 2 need an open card and say "not decided" without one.
// `marks.declineAsked` gets the page's captures while the Decline dialog is
// up, before the confirm.
async function runCardButtonSteps(cdp, page, selectedId, instrumentation, report, shots, marks) {
  const done = new Set();
  const say = (result) => {
    done.add(result.slot || result.name);
    report(result);
  };
  // With --screenshot: the Brand's pane while a note or the dialog is up
  // (a note stays 12 s; the capture settles 2.5 s). Never a check of its own.
  const shoot = async (moment, showing) => {
    if (!shots || !showing) return;
    report(evaluateMomentScreenshot(moment, await saveChatPaneScreenshot(cdp, page, 'brand', shots.dir, null, moment)));
  };
  const notRun = (reason) => {
    for (const name of CARD_BUTTONS_CHECKS) if (!done.has(name)) say(fail(name, reason));
  };

  const installed = await pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS], cardButtonsSettled, { timeoutMs: CARD_BUTTONS_WAIT_MS, pollMs: 500 });
  const installedResult = withWait(evaluateCardButtonsInstalled(installed.value), installed.timedOut);
  say(installedResult);
  if (!installedResult.ok) return notRun('not run: the card buttons are not installed');
  await callInPage(cdp, page, pageCardButtonsListen, [STAGING_ORIGIN, CARD_EVENTS_KEY, [CARD_BOOK_EVENT, CARD_DECLINE_EVENT]]).catch(() => null);

  const conversation = await callInPage(cdp, page, pageRowConversation, [STAGING_ORIGIN, MESSAGES_CLIENT_OWNER, {
    conversationId: selectedId, seedTexts: [], timeoutMs: SEED_READ_TIMEOUT_MS, from: 'other',
  }]).catch(() => null);
  const chat = await pollTalkJsChat(cdp, instrumentation);
  let decision = decideCardButtons(conversation, chat.cards);
  // Why no card was drawn: the chat could not be read, or its theme drew
  // messages but no card.
  if (decision.problem === 'no call request card is drawn in the chat') decision = {
    problem: chat.problem || noCardDrawnReason({ ...chat.stats, conversationCards: conversation && Array.isArray(conversation.cards) ? conversation.cards.length : 0 }),
  };

  // e2e 3: Book on a card that is no longer open.
  if (decision.problem) say(fail(CHECKS.cardButtonsNotOpen, `not decided: ${decision.problem}`));
  else if (!decision.notOpen) say(fail(CHECKS.cardButtonsNotOpen, 'not decided: no card with its buttons whose booking has closed (an open card past its close time)'));
  else {
    const before = await readCardButtons(cdp, page);
    const press = await pressCard(cdp, chat, 'book', decision.notOpen.domIndex);
    if (!press || press.ok !== true) say(fail(CHECKS.cardButtonsNotOpen, `the card's Book this call could not be pressed${press && press.reason ? ` (${reasonCode(press.reason)})` : ''}`));
    else {
      const after = await pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS],
        (value) => Boolean(value && value.snapshot && value.snapshot.counts && before && before.snapshot && value.snapshot.counts.book > before.snapshot.counts.book && value.snapshot.last && value.snapshot.last.action === 'book'),
        { timeoutMs: CARD_BUTTONS_WAIT_MS, pollMs: 500 });
      say(withWait(evaluateCardButtonsNotOpen(before, after.value), after.timedOut));
      await shoot('not-open-note', Boolean(after.value && after.value.snapshot && after.value.snapshot.note));
    }
  }

  const openCard = evaluateCardButtonsOpenCard(decision);
  say({ ...openCard, slot: CHECKS.cardButtonsOpenCard(false) });
  if (!openCard.ok) return notRun('not run: no open card to press (see the line above for the card it needs)');
  const target = decision.bookable;

  // e2e 1: Book this call raises the event and opens the chooser.
  const beforeBook = await readCardButtons(cdp, page);
  const book = await pressCard(cdp, chat, 'book', target.domIndex);
  if (!book || book.ok !== true) {
    say(fail(CHECKS.cardButtonsBookEvent, 'the card\'s Book this call could not be pressed'));
    say(fail(CHECKS.cardButtonsChooser, 'not run: Book this call was not pressed'));
  } else {
    const afterBook = await pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS],
      (value) => Boolean(value && value.snapshot && value.snapshot.last && value.snapshot.last.action === 'book' && value.snapshot.last.chooser && beforeBook && beforeBook.snapshot && value.snapshot.counts.book > beforeBook.snapshot.counts.book),
      { timeoutMs: CARD_BUTTONS_WAIT_MS, pollMs: 500 });
    say(withWait(evaluateCardButtonsBookEvent(beforeBook, afterBook.value, target.card.requestId), afterBook.timedOut));
    // The chooser stayed shut and a note says so (nothing opened to close).
    const bookNote = Boolean(afterBook.value && afterBook.value.snapshot && afterBook.value.snapshot.note && !chooserOpenIn(afterBook.value));
    await shoot('book-note', bookNote);
    // Close whatever opened, before anything else, and never press inside it.
    const closed = await closeChooser(cdp, page);
    say(withWait(evaluateCardButtonsChooser(afterBook.value, closed), afterBook.timedOut));
  }

  // e2e 2: Decline asks first, then calls adapter.decline. Client mode only.
  const beforeDecline = await readCardButtons(cdp, page);
  if (!beforeDecline || !beforeDecline.snapshot || beforeDecline.snapshot.mode !== 'client') {
    return notRun('not run: the adapter is not in client mode, where Decline writes nothing; this check never declines for real');
  }
  // Client mode alone is not enough: a listener that takes the event over
  // (JP's flow, later) would decline for real. Only the checker's recorder.
  const guard = declineListenersGuard(await windowListenerCount(cdp, page, CARD_DECLINE_EVENT));
  if (!guard.ok) return notRun(guard.reason);
  const decline = await pressCard(cdp, chat, 'decline', target.domIndex);
  if (!decline || decline.ok !== true) return notRun('the card\'s Decline could not be pressed');
  const asked = await pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS],
    (value) => Boolean(value && value.snapshot && value.snapshot.dialog === 'decline'), { timeoutMs: CARD_BUTTONS_WAIT_MS, pollMs: 500 });
  if (!asked.value || !asked.value.snapshot || asked.value.snapshot.dialog !== 'decline') {
    return say(withWait(evaluateCardButtonsDecline(asked.value, null, beforeDecline, target.card.requestId), asked.timedOut));
  }
  marks.declineAsked = await readCaptures(cdp, page);
  await shoot('decline-confirm', true);
  const confirm = await callInPage(cdp, page, pageDeclineConfirm, [STAGING_ORIGIN, DECLINE_CONFIRM_KEY]).catch(() => null);
  if (!confirm || confirm.ok !== true) return notRun(`the Decline confirm could not be pressed${confirm && confirm.reason ? ` (${reasonCode(confirm.reason)})` : ''}`);
  const afterDecline = await pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS],
    (value) => Boolean(value && value.snapshot && value.snapshot.last && value.snapshot.last.action === 'decline'), { timeoutMs: CARD_BUTTONS_WAIT_MS, pollMs: 500 });
  say(withWait(evaluateCardButtonsDecline(asked.value, afterDecline.value, beforeDecline, target.card.requestId), afterDecline.timedOut));
  await shoot('decline-note', Boolean(afterDecline.value && afterDecline.value.snapshot && afterDecline.value.snapshot.note));
  return undefined;
}

// Opens the chat again with its availability read held, presses Book on the
// open card, checks nothing shows yet, lets the read through, and checks the
// chooser opens. Closes the chooser; never presses anything inside it.
async function runEarlyBook(cdp, page, target, selectedId, instrumentation, report, shots = null) {
  const name = CHECKS.cardButtonsEarlyBook;
  const hold = await holdAvailability(cdp, page, instrumentation);
  try {
    await navigate(cdp, page, messagesUrlFor(target));
    const selected = await pollPage(cdp, page, pageMessagesState, [STAGING_ORIGIN, PROBE_KEY],
      (state) => Boolean(state && state.probe && state.probe.selectedId === selectedId));
    if (selected.timedOut) return report(fail(name, 'not run: the shared conversation was not selected again'));
    const installed = await pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS],
      (value) => cardButtonsSettled(value) && hold.held.length > 0, { timeoutMs: CARD_BUTTONS_WAIT_MS, pollMs: 200 });
    if (installed.timedOut) return report(fail(name, 'not decided: the page made no availability read to hold'));
    const conversation = await callInPage(cdp, page, pageRowConversation, [STAGING_ORIGIN, MESSAGES_CLIENT_OWNER, {
      conversationId: selectedId, seedTexts: [], timeoutMs: SEED_READ_TIMEOUT_MS, from: 'other',
    }]).catch(() => null);
    const chat = await pollTalkJsChat(cdp, instrumentation);
    const decision = decideCardButtons(conversation, chat.cards);
    if (decision.problem || !decision.bookable) return report(fail(name, 'not run: no open card to press'));
    const before = await readCardButtons(cdp, page);
    const press = await pressCard(cdp, chat, 'book', decision.bookable.domIndex);
    if (!press || press.ok !== true) return report(fail(name, 'the card\'s Book this call could not be pressed'));
    await sleep(EARLY_BOOK_WAIT_MS);
    const waiting = await readCardButtons(cdp, page);
    await hold.release();
    const after = await pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS],
      (value) => Boolean(value && value.snapshot && value.snapshot.last && value.snapshot.last.action === 'book' && value.snapshot.last.chooser),
      { timeoutMs: CARD_BUTTONS_WAIT_MS, pollMs: 200 });
    const closed = await closeChooser(cdp, page);
    report(withWait(evaluateCardButtonsEarlyBook(before, waiting, after.value, closed), after.timedOut));
    return await runStuckBook(cdp, page, chat, decision.bookable.domIndex, instrumentation, report, shots);
  } finally {
    await hold.release();
  }
}

// Presses Book in the same chat, now loaded, with the recheck's read held
// for good: Book must give up with a note. Then lets the read through,
// checks the late answer opens nothing, and presses Book again, which must
// open the chooser. Closes it; never presses anything inside it.
async function runStuckBook(cdp, page, chat, domIndex, instrumentation, report, shots = null) {
  const name = CHECKS.cardButtonsStuckBook;
  const poll = (done, timeoutMs) => pollPage(cdp, page, pageCardButtons, [STAGING_ORIGIN, CARD_EVENTS_KEY, CHOOSER_MODALS], done, { timeoutMs, pollMs: 200 });
  const hold = await holdAvailability(cdp, page, instrumentation);
  try {
    const before = await readCardButtons(cdp, page);
    const first = await pressCard(cdp, chat, 'book', domIndex);
    if (!first || first.ok !== true) return report(fail(name, 'the card\'s Book this call could not be pressed'));
    await sleep(EARLY_BOOK_WAIT_MS);
    const waiting = await readCardButtons(cdp, page);
    if (!hold.held.length) return report(fail(name, 'not decided: Book made no availability read to hold'));
    if (shots && waiting && waiting.snapshot && waiting.snapshot.checking) {
      report(evaluateMomentScreenshot('book-checking', await saveChatPaneScreenshot(cdp, page, 'brand', shots.dir, null, 'book-checking')));
    }
    const gaveUp = await poll((value) => Boolean(value && value.snapshot && value.snapshot.note), STUCK_BOOK_WAIT_MS);
    await hold.release();
    await sleep(EARLY_BOOK_WAIT_MS);
    const late = await readCardButtons(cdp, page);
    const second = await pressCard(cdp, chat, 'book', domIndex);
    if (!second || second.ok !== true) return report(fail(name, 'the card\'s Book this call could not be pressed again'));
    const after = await poll((value) => chooserOpenIn(value), CARD_BUTTONS_WAIT_MS);
    const closed = await closeChooser(cdp, page);
    return report(evaluateCardButtonsStuckBook({ before, waiting, gaveUp: gaveUp.value, late, after: after.value, closed }));
  } finally {
    await hold.release();
  }
}

// One headless Chrome per role, each on that role's saved profile (`profiles`),
// and only one open at a time: with two open at once, Chrome's crash handler
// stayed running after the run. Each role's Chrome opens twice, once to check
// the saved session and once for /messages, and is closed cleanly each time.
// With `card` (--send-test-card only) each role's /messages Chrome also runs
// the test card step before it closes. With `readTime` (--read-time only,
// { expectThursday }) the Starter's /messages Chrome also runs the read-time
// step before it closes. With `seed` (--seed-thursday-5pm only) each role's
// /messages Chrome runs its seed step: the Starter asks, then the Brand
// answers.
async function runSignedIn(chrome, profiles, conversationId, report, sensitive, { card = null, readTime = null, seed = null, localCode = null, row = null, buttons = null, screenshot = null } = {}) {
  const roles = {};
  for (const role of ROLES) {
    const pending = new Set([CHECKS.signedIn(role), CHECKS.inboxMounted(role), CHECKS.authorized(role), CHECKS.selected(role)]);
    if (localCode) pending.add(CHECKS.localCodeServed(role));
    if (screenshot) pending.add(CHECKS.screenshot(role));
    if (row && role === 'starter') {
      for (const name of ROW_STARTER_CHECKS) pending.add(name);
      if (row.suggested) for (const name of SUGGESTED_CHECKS) pending.add(name);
    }
    if (row && role === 'brand') {
      pending.add(CHECKS.brandNoRow);
      pending.add(CHECKS.brandNoReadTime);
    }
    if (buttons && role === 'brand') for (const name of [...CARD_BUTTONS_CHECKS, CHECKS.cardButtonsEarlyBook, CHECKS.cardButtonsStuckBook, ...CARD_BUTTON_EVENT_CHECKS]) pending.add(name);
    if (card && role === 'starter') pending.add(CHECKS.testCardSent);
    if (card) pending.add(CHECKS.testCardShows(role));
    if (readTime && role === 'starter') {
      for (const name of [CHECKS.readTimeShared, CHECKS.readTimeCached, CHECKS.readTimeForeign]) pending.add(name);
      if (readTime.expectThursday) {
        pending.add(CHECKS.readTimeSeedFound);
        pending.add(CHECKS.readTimeThursday);
      }
    }
    if (seed && role === 'brand') pending.add(CHECKS.seedStarterSeen);
    if (seed && seed.reseed && role === 'starter') pending.add(CHECKS.reseedAllowed);
    if (seed) {
      pending.add(CHECKS.seedSent(role));
      pending.add(CHECKS.seedShows(role));
    }
    roles[role] = { memberId: null, selectedId: null, pending };
  }
  const reportFor = (role) => (result) => {
    roles[role].pending.delete(result.name);
    // A row check printed under its expected state's name stands in for one
    // pending name (runCallRequestRow).
    if (result.slot) roles[role].pending.delete(result.slot);
    report(result);
  };
  const failRest = (role, reason) => {
    for (const name of roles[role].pending) report(fail(name, reason));
    roles[role].pending.clear();
  };

  // Check both saved sessions first: without a fixed conversation id, each
  // role needs the other's member id for /messages?with=.
  for (const role of ROLES) {
    const browser = await startChrome(chrome, report, { role, profileDir: profiles[role] });
    if (!browser) return;
    try {
      const page = await openPage(browser.cdp);
      const outcome = await checkSavedSignIn(browser.cdp, page, role, sensitive);
      if (outcome.result.ok) roles[role].memberId = outcome.memberId;
      reportFor(role)(outcome.result);
    } catch (error) {
      reportFor(role)(fail(CHECKS.signedIn(role), errorReason(error)));
    } finally {
      await closeChrome(browser);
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
    if (conversationId) target = { conversationId };
    else if (roles[other].memberId) target = { counterpartId: roles[other].memberId };
    else {
      failRest(role, `not run: ${other} did not sign in, so there is no conversation partner`);
      continue;
    }
    let browser = null;
    let instrumentation = null;
    try {
      browser = await launchChrome(chrome.path, { profileDir: profiles[role] });
      const page = await openPage(browser.cdp);
      if (localCode || row || buttons) {
        instrumentation = await instrumentPage(browser.cdp, page, {
          localCode,
          network: Boolean(row),
          frames: (Boolean(row) && role === 'starter') || (Boolean(buttons) && role === 'brand'),
        });
      }
      const outcome = await checkMessages(browser.cdp, page, role, target, conversationId, reportFor(role), sensitive);
      if (localCode) reportFor(role)(evaluateLocalCodeServed(role, instrumentation.served));
      roles[role].selectedId = outcome.selectedId;
      if (outcome.skipped) failRest(role, outcome.skipped);
      else if (card && outcome.selectedId) await runTestCard(browser.cdp, page, role, outcome.selectedId, card, reportFor(role), sensitive);
      else if (card) failRest(role, 'not run: the shared conversation was not selected');
      else if (seed && outcome.selectedId) await runSeed(browser.cdp, page, role, outcome.selectedId, seed, reportFor(role), sensitive);
      else if (seed) failRest(role, 'not run: the shared conversation was not selected');
      if (readTime && role === 'starter' && !outcome.skipped) {
        if (outcome.selectedId) await runReadTime(browser.cdp, page, outcome.selectedId, reportFor(role), sensitive, { expectThursday: readTime.expectThursday });
        else failRest(role, 'not run: the shared conversation was not selected');
      }
      if (row && !outcome.skipped) {
        if (!outcome.selectedId) failRest(role, 'not run: the shared conversation was not selected');
        else if (role === 'starter') await runCallRequestRow(browser.cdp, page, outcome.selectedId, instrumentation, reportFor(role), { suggested: row.suggested });
        else await runBrandNoRow(browser.cdp, page, instrumentation, reportFor(role));
      }
      if (buttons && role === 'brand' && !outcome.skipped) {
        if (!outcome.selectedId) failRest(role, 'not run: the shared conversation was not selected');
        else {
          await runCardButtons(browser.cdp, page, outcome.selectedId, instrumentation, reportFor(role), screenshot);
          await runEarlyBook(browser.cdp, page, target, outcome.selectedId, instrumentation, reportFor(role), screenshot);
          if (roles[role].pending.has(CHECKS.cardButtonsStuckBook)) reportFor(role)(fail(CHECKS.cardButtonsStuckBook, 'not run: the early Book check stopped before it'));
        }
      }
      // Last, after every check for this role, so the capture cannot disturb one.
      if (screenshot && !outcome.skipped) {
        reportFor(role)(evaluateScreenshot(role, await saveChatPaneScreenshot(browser.cdp, page, role, screenshot.dir, screenshot.height)));
      }
    } catch (error) {
      failRest(role, browser
        ? errorReason(error)
        : `Chrome did not start again: ${await launchFailureReason(profiles[role], error)}`);
    } finally {
      if (instrumentation) instrumentation.stop();
      await closeChrome(browser);
    }
    failRest(role, 'not run');
  }

  report(evaluateSharedConversation(roles.starter.selectedId, roles.brand.selectedId));
}

// A launch that fails because another Chrome holds the saved profile says so.
async function launchFailureReason(profileDir, error) {
  if (profileDir && profileInUse(await readProfileLock(profileDir))) return IN_USE_REASON;
  return errorReason(error);
}

async function startChrome(chrome, report, { role = null, profileDir = null, headless = true } = {}) {
  const name = role ? CHECKS.roleChromeStarted(role) : CHECKS.chromeStarted;
  try {
    const browser = await launchChrome(chrome.path, { profileDir, headless });
    report(pass(name));
    return browser;
  } catch (error) {
    report(fail(name, await launchFailureReason(profileDir, error), { setup: true }));
    return null;
  }
}

// The full check. With sendTestCard (--send-test-card only) it also reads the
// local adapter during setup and runs the test card step for each role. With
// readTime (--read-time only, { expectThursday }) it runs the read-time step
// for the Starter. With seedThursday (--seed-thursday-5pm only) it runs the
// seed step for each role.
async function runFull(env, report, sensitive, { sendTestCard = false, readTime = null, seedThursday = false, reseed = false, localCode = false, row = null, buttons = false, theme = null, screenshotDir = null, screenshotHeight = null } = {}) {
  const conversation = parseConversation(env);
  if (conversation.conversationId) sensitive.add(conversation.conversationId);
  const setup = conversationChecks(conversation);
  const session = checkSessionDir(env);
  setup.push(session.result);
  if (session.result.ok) {
    for (const role of ROLES) {
      setup.push(evaluateSavedSession(role, await inspectSessionFolder(sessionFolder(session.dir, role))));
    }
  }
  const chrome = resolveChromePath(env);
  setup.push(await chromeCheck(chrome));
  let card = null;
  if (sendTestCard) {
    const adapterSource = await readFile(ADAPTER_PATH, 'utf8').catch(() => null);
    setup.push(evaluateAdapterSource(adapterSource));
    card = { adapterSource, startUtc: testCardStartUtc(Date.now()), conversationId: null, requestId: null, sendAttempted: false };
  }
  const seed = seedThursday
    ? { conversationId: null, attempted: { starter: false, brand: false }, ids: { starter: '', brand: '' }, starterShown: false, reseed: reseed === true, guardAfter: 0 }
    : null;
  let local = null;
  if (localCode) {
    const sources = {};
    for (const file of LOCAL_CODE_FILES) sources[file] = await readFile(join(LOCAL_CODE_DIR, file), 'utf8').catch(() => null);
    setup.push(evaluateLocalCodeSources(sources));
    if (theme) {
      // Only the copy this checker serves changes; the checkout does not.
      const swapped = withThemeName(sources['messages.js'], theme);
      setup.push(evaluateLocalCodeTheme(theme, swapped));
      if (swapped) sources['messages.js'] = swapped;
    }
    local = { sources };
  }
  let screenshot = null;
  if (screenshotDir) {
    const checked = checkScreenshotDir(screenshotDir);
    setup.push(checked.result);
    screenshot = { dir: checked.dir, height: screenshotHeight };
  }
  const rowState = row ? { suggested: row.suggested ? { attempted: false } : null } : null;
  for (const result of setup) report(result);
  if (setup.some((result) => !result.ok)) return;

  for (const result of await fetchCanary()) report(result);

  // The run never deletes or rewrites a saved profile; Chrome itself may
  // update it.
  const profiles = {};
  for (const role of ROLES) profiles[role] = sessionFolder(session.dir, role);
  await runSignedIn(chrome, profiles, conversation.conversationId, report, sensitive, { card, readTime, seed, localCode: local, row: rowState, buttons: buttons ? {} : null, screenshot });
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
    } else if (args.mode === 'sign-in') {
      await runSignIn(env, args.roles, report, sensitive);
    } else if (args.mode === 'forget') {
      await runForget(env, args.roles, report);
    } else if (args.mode === 'send-test-card') {
      await runFull(env, report, sensitive, { sendTestCard: true });
    } else if (args.mode === 'read-time') {
      await runFull(env, report, sensitive, { readTime: { expectThursday: args.expect === 'thursday-5pm' } });
    } else if (args.mode === 'seed-thursday-5pm') {
      await runFull(env, report, sensitive, { seedThursday: true, reseed: args.reseed === true });
    } else if (args.mode === 'call-request-row') {
      await runFull(env, report, sensitive, { localCode: args.localCode === true, row: { suggested: false }, theme: args.theme || null, screenshotDir: args.screenshotDir || null, screenshotHeight: args.screenshotHeight || null });
    } else if (args.mode === 'send-suggested-request') {
      await runFull(env, report, sensitive, { localCode: args.localCode === true, row: { suggested: true }, theme: args.theme || null });
    } else if (args.mode === 'card-buttons') {
      await runFull(env, report, sensitive, { localCode: args.localCode === true, buttons: true, theme: args.theme || null, screenshotDir: args.screenshotDir || null, screenshotHeight: args.screenshotHeight || null });
    } else {
      await runFull(env, report, sensitive, { localCode: args.localCode === true, theme: args.theme || null, screenshotDir: args.screenshotDir || null, screenshotHeight: args.screenshotHeight || null });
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
  let timeoutMs = RUN_TIMEOUT_MS;
  try {
    timeoutMs = runTimeoutMs(parseArgs(process.argv.slice(2)));
  } catch {
    // main() reports the bad argument.
  }
  const watchdog = setTimeout(() => {
    const line = `FAIL ${CHECKS.run}: stopped after ${timeoutMs / 60000} min\n`;
    process.stdout.write(line, () => emergencyCleanupThenExit(EXIT_CODES.failed));
  }, timeoutMs);
  watchdog.unref();
  main().then((code) => {
    process.exitCode = code;
  }, (error) => {
    console.log(`FAIL ${CHECKS.run}: ${sanitize(errorReason(error), activeSensitive)}`);
    process.exitCode = EXIT_CODES.failed;
  });
}
