# Messages Call Request Wiring

The call request front end for `/messages`. The AI reads the chat for the
agreed call time, the Starter sends it as a call request card, and the card
shows each person the right buttons. JP builds the booking backend and wires it
to this front end.

The page itself is [`v3/messages.js`](../../v3/messages.js), with the shared
TalkJS session owner in [`v3/talkjs-auth-session.js`](../../v3/talkjs-auth-session.js).

## Status

- The staging check below exists and passes live on staging, signed-in part
  included (18 of 18 on 2026-12-15; see the [Verification log](#verification-log)).
- The hand-off contract and the call request adapter exist and are unit
  tested (US-002). `/messages` loads the adapter only with the Starter's row
  (US-004), for Starters on the staging site. Client mode
  is proven live: `--send-test-card` sent one card on 2026-12-15 and both roles
  read it back with `call_request` custom data (22 of 22).
- The Xano endpoint that reads the agreed call time exists on staging
  (US-003) and passes live: 25 of 26 test chats, median 1.6 s, and the
  `--read-time` check (21 of 21). See
  [Xano endpoint: agreed call time](#xano-endpoint-agreed-call-time).
- The Starter's call request row (US-004) is built and unit tested, and it
  passed live on staging with this branch's code served by the checker
  (`--local-code --call-request-row`, 29 of 29 on 2026-12-15). It is merged
  to `main` (PR #1220) and jsDelivr `@main` was purged, so staging serves it,
  and the checker sees the deployed row. See
  [Starter action row and time picker](#starter-action-row-and-time-picker).
- The call request card (US-005) is built in the `the-starters-3-0` theme
  to Jerico's Figma design, merged to `main` in #1231. Since 2026-12-18 the
  Figma version is the `the-starters-3-0` theme on the TalkJS test-mode app
  that staging uses (byte-identical to `main`), so staging draws the card; the
  live app is untouched.
  See [Call request card](#call-request-card).
- The Brand's card buttons (US-006), Book this call and Decline, are built
  and unit tested, front end only and staging only. Book raises the book event
  and falls back to the Schedule a call chooser; Decline asks, then calls the
  adapter, which in client mode writes nothing. JP's booking flow connects
  later. Live on staging with this branch's code (2026-12-22): Book opened the
  Schedule a call chooser for a bookable Starter, also when pressed while
  availability was still loading, and Decline and the not-open note passed.
  See [Brand card buttons](#brand-card-buttons).
- PostHog events for call requests (US-007) are built and unit tested,
  staging only: six events through `utils/posthog-track.js`, with the
  properties built from an allowlist. The staging checker records them in
  its own Chrome and never sends them to PostHog. Live on staging with this
  branch's code (2026-12-21, after an owner-approved re-seed and one
  suggested send): `call_request_suggestion_shown`, `call_request_sent`,
  `call_request_book_clicked` and `call_request_decline_clicked` each passed
  with their allowed keys and values, and no event fired while the row
  showed Request sent. See [PostHog events](#posthog-events).
- Staging `/messages` loads the Messages scripts from `main` since
  2026-12-15, with a per-load refresh marker on both tags so browsers never
  run a cached copy; thestarters.com still loads releases with the old tags
  (see [How staging loads Messages](#how-staging-loads-messages)).
  Nothing else in this guide is installed in Webflow, and US-004 needs no
  other Webflow change.
- The signed-in part of the check needs a saved session for each role. The
  owner makes them once with `--sign-in` (see [Saved sessions](#saved-sessions)).
- Sections marked "Filled in by" are placeholders for later stories.

## Staging check

[`scripts/staging-messages-e2e.mjs`](../../scripts/staging-messages-e2e.mjs)
reuses saved Memberstack sessions for the test Starter and the test Brand on
staging, opens the same two-person conversation in `/messages` for each, and
prints one line per check. Run it before and after every change to `/messages`.

It is a Node script with no dependencies. It drives system Google Chrome over
the Chrome DevTools Protocol. It only ever opens
`https://the-starters-3-0.webflow.io` and refuses any other host. It never
reads, stores, or handles a password. It sends no message, except in
`--send-test-card`, which sends one call request card and runs only with the
owner's go (see [Live send check](#live-send-check-owner-go-needed)),
`--seed-thursday-5pm`, which sends the two owner-approved chat messages once
(see [Thursday 5pm live scenario](#thursday-5pm-live-scenario-owner-approved-once)),
and `--send-suggested-request`, which sends one call request card through the
Starter's row and runs only with the owner's go (see
[Suggested send check](#suggested-send-check-owner-go-needed)).
`--card-buttons` presses the card's buttons as the Brand but never books, pays
or sends (see [Brand card buttons](#brand-card-buttons)).

### Run it

From the repository root:

```sh
# Once, by hand: a Chrome window opens for each role and you sign in
node scripts/staging-messages-e2e.mjs --sign-in            # Starter, then Brand
node scripts/staging-messages-e2e.mjs --sign-in starter    # one role only
node scripts/staging-messages-e2e.mjs --sign-in brand

# Full check, headless, with the saved sessions
node scripts/staging-messages-e2e.mjs

# Canary only: one GET of /messages, no browser, no sign-in
node scripts/staging-messages-e2e.mjs --canary-only

# Smoke: proves the browser driver works on this machine, logged out
node scripts/staging-messages-e2e.mjs --smoke

# Delete saved sessions
node scripts/staging-messages-e2e.mjs --forget-sessions           # both
node scripts/staging-messages-e2e.mjs --forget-sessions brand     # one role only

# Switch one role to another account
node scripts/staging-messages-e2e.mjs --forget-sessions brand
node scripts/staging-messages-e2e.mjs --sign-in brand

# Owner's go only: the full check, then SENDS ONE call request card
# (US-002 e2e test 1; see "Live send check" below)
node scripts/staging-messages-e2e.mjs --send-test-card

# The full check, then the Xano read-time endpoint from the Starter's page
# (US-003; sends no message, may make one OpenAI call on Xano)
node scripts/staging-messages-e2e.mjs --read-time

# Owner-approved, once: the full check, then SENDS TWO chat messages (the
# Starter asks for Thursday at 5pm, the Brand accepts); then the read-time
# check that the AI reads it as agreed for the coming Thursday 17:00.
# See "Thursday 5pm live scenario" below.
node scripts/staging-messages-e2e.mjs --seed-thursday-5pm
node scripts/staging-messages-e2e.mjs --read-time --expect-thursday-5pm

# US-004: the full check, then the Starter's call request row and no row for
# the Brand. Sends nothing (read-time may make one OpenAI call on Xano).
# --local-code serves this checkout's Messages files in the checker's own
# Chrome, so a branch runs on staging before it is merged.
node scripts/staging-messages-e2e.mjs --local-code --call-request-row
node scripts/staging-messages-e2e.mjs --call-request-row      # after merge + purge

# Owner's go only: the row check, then SENDS ONE call request card through the
# row's own buttons (US-004 e2e 3; see "Suggested send check" below)
node scripts/staging-messages-e2e.mjs --local-code --send-suggested-request

# US-005: the full check with messages.js switched to a clone theme in this
# checker's Chrome, then one PNG of each role's chat pane (sends nothing)
node scripts/staging-messages-e2e.mjs --local-code --theme the-starters-3-0-qa --screenshot ~/.starters-staging-qa/screenshots/us-005
# The same with a taller tab and chat pane, so older cards fit in the image
node scripts/staging-messages-e2e.mjs --local-code --theme the-starters-3-0-qa --screenshot ~/.starters-staging-qa/screenshots/us-005 --screenshot-height 1600

# US-006: the full check, then on the Brand's page the card's Book this call
# and Decline, pressed inside the TalkJS chat. Never books, pays or sends; the
# Decline confirm runs only in client mode, where it writes nothing. Needs no
# --theme: staging's default theme draws the card.
node scripts/staging-messages-e2e.mjs --local-code --card-buttons

# Unit tests for the script's helpers and in-page probe
node --test scripts/staging-messages-e2e.test.mjs
```

### Environment

| Variable | Use |
| --- | --- |
| `STAGING_SESSION_DIR` | Optional. Where saved sessions live. Default `~/.starters-staging-qa/messages-sessions`. Refused inside a git work tree. |
| `STAGING_MESSAGES_CONVERSATION_ID` | Optional. Both roles open `/messages?conversation=<id>`. When unset, each role opens `/messages?with=<the other role's member id>`, read at run time and kept in memory only. |
| `CHROME_PATH` | Optional. Overrides `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. |

### Saved sessions

There are no passwords anywhere. The owner signs in once by hand and the
script keeps each role's Chrome profile.

- `--sign-in` opens a visible Chrome window on staging `/login` and prints
  which account to use. Sign in through Memberstack as usual. The script waits
  up to 10 minutes per role, then closes Chrome and prints
  `PASS <role>: signed in and session saved`. If you close the window or quit
  Chrome, or 10 minutes pass, that role fails, a folder made by that run is
  removed, and the next role does not start. The window only counts as closed
  when Chrome quits, its DevTools connection drops, or the sign-in tab is gone
  on two reads in a row. A slow or failed read never ends the wait.
- Sign in as a **Talent** Starter and a **paid Brand**. The `/messages` route
  guard only admits `talent` and `brand-paid` members. Any other account fails
  with `FAIL <role>: signed-in account is not a ...` and that role's saved
  profile is deleted, so the next try starts clean.
- The Brand must also have **finished its brand profile**. A paid Brand
  without one is sent from `/messages` to `/complete-profile`. `--sign-in`
  still saves it, but the full run fails the Brand checks with
  `the page is on /complete-profile, not /messages`.
- Each role has its own folder, `<session dir>/starter` and
  `<session dir>/brand`, with mode `0700`. They stay on this Mac. The script
  refuses a session folder inside a git work tree, so a session can never be
  committed. It never prints what a folder holds.
- A full run uses the saved folders in headless Chrome and never deletes or
  rewrites them. Chrome itself may update them.
- How long a session lasts is up to Memberstack and is not known. When one
  expires, the full run prints
  `FAIL <role>: signed in: saved session expired (run --sign-in <role>)`.
- `--sign-in` reuses a folder it made before, so a session that is still
  valid passes without typing anything. To switch a role to another account,
  run `--forget-sessions <role>`, then `--sign-in <role>`.
- `--forget-sessions brand` (or `starter`) deletes that role's saved folder.
  With no role it deletes both. It only deletes a folder that `--sign-in`
  made, and nothing else.
- Quit any Chrome that has a saved session open before a run. The script
  refuses a session another Chrome is using.

### Checks

A full run goes in this order: setup, canary, Starter signed in, Brand signed
in, Starter `/messages`, Brand `/messages`, then the cross-role check. Each
role gets its own headless Chrome on its saved session, and only one Chrome is
open at a time. Two open at once left Chrome's crash handler running after the
run. Each wait is about 30 s. The whole run stops after 6 minutes. `--sign-in`
waits up to 10 minutes per role instead.

| Check | Passes when |
| --- | --- |
| `setup: STAGING_MESSAGES_CONVERSATION_ID` | The id has a valid TalkJS shape. Printed only when the variable is set. |
| `setup: session folder` | The session folder is outside any git work tree. |
| `setup: starter session`, `setup: brand session` | That role's folder exists, was made by `--sign-in`, and no other Chrome has it open. With no folder it fails with `not signed in yet (run --sign-in <role>)`. |
| `setup: Chrome found` | The Chrome binary exists and is executable. |
| `canary: GET /messages returns 200` | A plain GET (redirects not followed, like `curl -sS`) returns 200. |
| `canary: /messages has no "Page not found"` | The HTML does not contain that text. |
| `canary: /messages has no "Application error"` | The HTML does not contain that text. |
| `setup: starter Chrome started with DevTools`, `setup: brand Chrome started with DevTools` | Headless Chrome started on that role's saved session and the DevTools connection opened. Printed once per role, before its signed-in check. |
| `<role>: signed in` | On `/login`, `getCurrentMember()` returns a member whose plans fit the role (Talent for the Starter, paid Brand for the Brand). No member means the saved session expired. |
| `<role>: TalkJS inbox mounted` | `inbox.mount(#talkjs-container)` resolved, the container holds an iframe from `talkjs.com`, and the page's `role="alert"` failure notice is absent. |
| `<role>: conversation authorized` | `StartersTalkJsSessionOwner.authorizeConversation` (Xano `talkjs/conversation/v3`) returned a conversation id. With `STAGING_MESSAGES_CONVERSATION_ID` set, it must be that id. |
| `<role>: shared conversation selected` | The page called `inbox.select()` with the authorized id, the call did not reject, and the inbox's latest `onConversationSelected` event names that id. The event alone is not enough: TalkJS may already show the shared conversation as the most recent one. |
| `starter and brand: same conversation selected` | Both roles selected the same conversation. Compared in Node; the ids are never printed. |

When a step fails, the checks after it for that role print `FAIL ...: not run`
with the reason, so every run that gets Chrome started prints the same list.

Every page the checker opens has Chrome's HTTP cache off (DevTools
`Network.enable`, then `Network.setCacheDisabled { cacheDisabled: true }`,
sent before the first navigation; the same as DevTools' "Disable cache"). The
saved profiles are reused run after run, and jsDelivr lets a browser keep the
Messages files for 7 days, so without it a run would test a week-old
`messages.js` (see [How staging loads Messages](#how-staging-loads-messages)).
It changes no cookie or storage, and `--local-code` still serves its four
files: a request that skips the cache still reaches the paused URLs. If Chrome
refuses either command, the page is not used and the role's checks fail.
`scripts/staging-messages-e2e.test.mjs` covers the commands and their order.

The browser checks read the page through a test-only probe. Before `/messages`
loads, the script installs it with `Page.addScriptToEvaluateOnNewDocument`. It
waits for the page to assign `window.StartersTalkJsSessionOwner`, then wraps
`openSession`, `authorizeConversation`, the session's `createInbox`, and the
inbox's `mount` and `select`, and listens to `inbox.onConversationSelected`. It
records results on a non-enumerable `window.__startersMessagesE2E`. Every
wrapper returns the original result and rethrows the original error. It never
patches TalkJS internals and only runs in the top frame of the staging origin.

The same way, every signed-in `/messages` page also gets the PostHog capture
recorder (US-007): it wraps `window.posthog.capture`, keeps `call_request_*`
captures in the page as names, property keys and the keys whose value is
not allowed (never a value), and never forwards them. See
[PostHog events](#posthog-events).

### Modes

| Mode | What it does | Checks |
| --- | --- | --- |
| (none) | The full check above, with the saved sessions. | All of the above. |
| `--sign-in [starter\|brand]` | Opens a visible Chrome window per role for a person to sign in by hand, then saves that role's session. No role means Starter, then Brand. Stops at the first failure. | `setup: session folder`, `setup: Chrome found`, `setup: <role> Chrome started with DevTools`, `<role>: signed in and session saved`. |
| `--canary-only` | One GET of `/messages`. No sign-in, no browser. For HQ's regression watch. | The three `canary:` checks. |
| `--smoke` | Opens `/messages` logged out in Chrome, on a throwaway profile, with the probe installed. | `setup: Chrome found`, `setup: Chrome started with DevTools`, `smoke: logged-out /messages lands on /login`, `smoke: login next points back to /messages`, `smoke: test probe installs in the page`. |
| `--forget-sessions [starter\|brand]` | Deletes that role's saved session folder. No role means both. | `<role>: saved session forgotten`, or `<role>: no saved session`. |
| `--send-test-card` | Owner's go only. The full check, then sends one call request card as the test Starter and reads it back for both roles. See [Live send check](#live-send-check-owner-go-needed). | All of the full check, plus `setup: call request adapter source`, `starter: test card sent`, `starter: test card shows with call_request custom data`, `brand: test card shows with call_request custom data`. |
| `--read-time` | The full check, then, in the Starter's page with its own Xano bearer, calls the US-003 read-time endpoint for the shared conversation twice and for a made-up conversation id once. Sends no message. The first call may make one OpenAI call on Xano and add one `call_time_read` row. See [Xano endpoint: agreed call time](#xano-endpoint-agreed-call-time). | All of the full check, plus `starter: read-time answers 200 with a valid status for the shared conversation`, `starter: read-time answers again from the cache` (same status and start time), `starter: read-time refuses a made-up conversation with 403`. |
| `--read-time --expect-thursday-5pm` | `--read-time`, plus: before the calls, reads when the Starter's Thursday seed message was sent; the two shared-conversation calls send the page's timezone as both `starter_tz` and `brand_tz`; and the first answer must be `agreed` for the coming Thursday 17:00. Sends no message. See [Thursday 5pm live scenario](#thursday-5pm-live-scenario-owner-approved-once). | All of `--read-time`, plus `starter: the Thursday seed messages are in the conversation` and `starter: read-time answers agreed for the coming Thursday 5pm`. |
| `--seed-thursday-5pm` | Owner-approved, once. The full check, then sends two chat messages: the test Starter's question, then the test Brand's reply, each read back. See [Thursday 5pm live scenario](#thursday-5pm-live-scenario-owner-approved-once). | All of the full check, plus `starter: Thursday seed message sent`, `starter: Thursday seed message shows in the conversation`, `brand: the Starter's Thursday seed message shows for the Brand`, `brand: Thursday seed message sent`, `brand: Thursday seed message shows in the conversation`. |
| `--seed-thursday-5pm --reseed` | Owner's go only, once per go. Sends the same two messages again, but first, in the Starter's page, reads the seed pair and the conversation's cards and sends nothing unless the conversation already has the pair, the newest pair's Thursday 17:00 (in the page's timezone) has passed, and with a fresh pair the row check would expect the next Thursday's suggestion. Each page's send guard then lets the earlier pair through and still refuses any newer seed message. See [Re-seed](#re-seed-owner-approved-once-per-go). | All of `--seed-thursday-5pm`, plus first `starter: re-seed allowed: the newest seed's Thursday 5pm has passed and the row would suggest the next one`. |
| `--local-code` | Goes with the full check, `--call-request-row`, `--send-suggested-request` or `--card-buttons`. In the checker's own Chrome only, DevTools Fetch interception serves this checkout's `v3/messages.js`, `messages-calls.js`, `messages-call-request.js`, `call-request-adapter.js` and `call-request-card-actions.js` in place of `https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/<file>` (any query). Only those five URLs are paused; nothing else is intercepted or changed. | `setup: local code files`, and per role `<role>: this checkout's Messages code served` (the Starter's page loads all five; the Brand's page the two Messages files, the adapter and the card buttons, never the row). |
| `--call-request-row` | US-004 e2e 1, 2 and 4. The full check, then on the Starter's page: the row, whether both row files carried the page tag's query, the one state the conversation's cards call for (the suggestion with its timing and the picker, opened through the row's own button and then closed; or Request sent for the agreed time with Change and Cancel), and the read-time count from DevTools Network events; on the Brand's page, after 10 s: no row and no read-time call. Sends nothing; the first read-time call may make one OpenAI call on Xano. See [Staging check of the row](#staging-check-of-the-row). | All of the full check, plus `starter: the Thursday seed messages are in the conversation`, `starter: call request row shows`, `starter: the row files carry the page tag's query`, `starter: expected row state: <state>`, then for the suggestion `starter: call request row suggests the agreed Thursday 5pm`, `starter: the suggestion shows within 5 s of the inbox mount`, `starter: the picker opens with the suggested time, ready to send`, or for an open request `starter: call request row shows Request sent for the agreed Thursday 5pm`, `starter: the row offers Change and Cancel, and no suggestion showed`, `starter: Request sent for shows within 5 s of the inbox mount`; then `starter: read-time called once on open, then not again without a new message`, `brand: no call request row`, `brand: no read-time call`. |
| `--send-suggested-request` | Owner's go only. US-004 e2e 3. `--call-request-row`, then sends the suggested time once through the picker's own Send button. See [Suggested send check](#suggested-send-check-owner-go-needed). | All of `--call-request-row`, plus `starter: suggested request sent through the row`, `starter: the row shows Request sent for the suggested time`, `starter: the sent card is the newest open card at the suggested time`. |
| `--card-buttons` | US-006 e2e 1 to 3. The full check, then on the Brand's page, inside the TalkJS chat: Book this call on a card whose booking has closed (e2e 3), then on an open card from the test Starter Book this call (e2e 1; the chooser is closed again with nothing picked) and Decline with its confirm (e2e 2, client mode only). Never books, pays or sends. Without an open card, e2e 1 and 2 say "not decided" and name the card they need. See [Staging check of the buttons](#staging-check-of-the-buttons). | All of the full check, plus `brand: card buttons installed as a Brand`, `brand: Book this call on a card that is no longer open shows the note and nothing else`, `brand: an open, bookable card from the Starter: found` (or `: not decided`), `brand: Book this call raises the book event with the card's requestId`, `brand: Book this call opens the Schedule a call chooser (closed again, nothing booked)`, `brand: Decline asks first, then calls adapter.decline (client mode writes nothing)`. |
| `--theme <name>` | Goes with `--local-code`. US-005. The served `messages.js` has its one `TALKJS_THEME` line naming `<name>` (a clone such as `the-starters-3-0-qa`), in this checker's Chrome only; the checkout is not changed. A file without exactly one such line stops the run at setup. | `setup: served messages.js uses theme <name>`. |
| `--screenshot <dir>` | Goes with the full check or `--call-request-row`. US-005. After each role's checks, sets that tab to 1280 × 900 and saves one PNG of `#talkjs-container` (DevTools `Page.captureScreenshot`, clipped to the pane) into `<dir>`, which must be outside any git work tree. Prints file names only. | `setup: screenshot folder`, and per role `<role>: chat pane screenshot saved (<role>-chat.<time>.png)`. |
| `--screenshot-height <px>` | Goes with `--screenshot`. US-005. The capture tab is 1280 × `<px>` (a whole number from 600 to 2400; without the option it stays 1280 × 900). The Messages page gives `#talkjs-container` a fixed height (Webflow class `messages-app_container`, `height: 45rem`), so a taller tab alone shows no more chat: the checker also scrolls that tab to the top and stretches the pane to the tab's bottom (never shorter), in its own tab only, so TalkJS lays out a taller chat and older messages fit. | The screenshot lines add the pane's height: `<role>: chat pane screenshot saved (<file>, pane <n> px)`. |

### Output and exit codes

Each check prints exactly `PASS <check>` or `FAIL <check>: <short reason>`,
then one `SUMMARY <n> passed, <m> failed` line. The `--read-time` PASS lines
end with the answer's kind in brackets, for example `(none)` or
`(agreed, cached)`. `--sign-in` also prints one
line per role saying which account to sign in with.

| Exit code | Meaning |
| --- | --- |
| `0` | Every check passed. |
| `1` | A check failed. |
| `2` | Setup missing: no saved session, a session folder inside git, Chrome, or a bad argument. |

Every printed name and reason first has every sensitive value the script holds
replaced (member ids, conversation ids, in `--send-test-card` the card's
`requestId`, and in `--seed-thursday-5pm` the sent message ids, raw and
URL-encoded), then goes
through a regex pass for member ids, emails, JWTs and long token-like strings.
The session folder path is not secret and may be printed. An unexpected crash
prints one redacted `FAIL run: <reason>` line instead of Node's stack trace and
closes Chrome with `Browser.close` before any kill. It deletes only throwaway
profiles, never a saved session.

### What it never does

- Read, store, or handle a password.
- Print member ids, emails, names, plan ids, tokens, conversation ids, page
  console text, network bodies, message text, or what a session folder holds.
- Read Memberstack anywhere but the staging origin. From the member it keeps
  only the id and each plan's id and status.
- Type into the TalkJS composer or send a message, DM, or notification. The
  three exceptions are `--send-test-card`, which sends exactly one call request
  card through the adapter, `--seed-thursday-5pm`, which sends the two
  owner-approved chat messages, and `--send-suggested-request`, which sends
  one call request card through the row's own Send button; none uses the
  composer.
- Book a call, pay, or decline for real. `--card-buttons` closes the Schedule
  a call chooser without pressing anything in it, and confirms Decline only
  when the adapter is in client mode, where it writes nothing.
- Send a `call_request_*` event to PostHog: the recorder keeps them in its own
  Chrome (see [PostHog events](#posthog-events)).
- Open any host other than `the-starters-3-0.webflow.io`, or touch production.
  `--local-code` (and `--theme` with it) only changes what this checker's own
  Chrome receives for five jsDelivr URLs; it changes nothing that anyone else
  loads.
- Put a screenshot in git. `--screenshot` images show the test conversation
  (names and chat text), so they go only to the folder you name, which must be
  outside any git work tree, and the run prints only their file names.
- Create Memberstack accounts.

### What it can change on staging

A run does what a member visit does. Each test member's saved Memberstack
session is used, it gets a TalkJS session token from Xano, and TalkJS marks the
open conversation read for them. Without `STAGING_MESSAGES_CONVERSATION_ID`,
the `?with=` link can make Xano provision the two-person conversation between
the two test members the first time. No message is sent, except the one card
`--send-test-card` sends and the two chat messages `--seed-thursday-5pm`
sends. `--read-time` also asks Xano to read the shared
conversation's time: that can make one OpenAI call and add one row to Xano's
`call_time_read` table (a repeat run with no new message is served from it).
The Starter's row does the same once per page load with the US-004 code
(`--call-request-row`, or any Starter visit once it is on `main`), and its
picker reads the Starter's own Free and Paid Call settings. A row check leaves
the first-time tip as it was (it never presses Got it) and dismisses nothing.
`--card-buttons` opens the Brand's Schedule a call chooser once, which reads
the Starter's call settings and next free slots as a Brand's visit does, then
closes it; its Decline confirm raises a browser event and writes nothing.

### How staging loads Messages

Since 2026-12-15 the Webflow "Messages" page head picks the jsDelivr ref by
host. A small inline script writes the two Messages script tags. The first
version of the switch, before the refresh marker:

```html
<script>
  (function () {
    var staging = /\.webflow\.io$/.test(window.location.hostname);
    var base = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@' + (staging ? 'main' : 'latest');
    document.write('<script defer src="' + base + '/v3/messages-calls.js"><\/script>');
    document.write('<script defer src="' + base + '/v3/messages.js?v=1.59.732"><\/script>');
  })();
</script>
```

Later on 2026-12-15 (owner's go, published to the webflow.io staging address
only) the staging branch also adds a refresh marker, the page load's
`Date.now()`, to both tags. What the switch writes now:

| Host | `messages-calls.js` | `messages.js` |
| --- | --- | --- |
| Staging (`*.webflow.io`) | `@main/v3/messages-calls.js?s=<Date.now()>` | `@main/v3/messages.js?v=1.59.732&s=<Date.now()>` |
| thestarters.com, www.thestarters.com | `@latest/v3/messages-calls.js` | `@latest/v3/messages.js?v=1.59.732` |

The HQ operator checked this by running the served switch for each host.

- **Staging** loads both files from `starters-webflow@main`, with a new `s`
  value on every page load. A merge to `main` reaches staging `/messages`
  without a release, and after the purge (below) every browser gets the new
  files on its next load: the marker changes the URL each time, so the 7-day
  browser cache never answers. `messages.js` carries its whole query
  (`?v=1.59.732&s=<time>`) onto `call-request-adapter.js` and
  `messages-call-request.js`, so the row files are fresh too.
- **Live** (thestarters.com, with or without `www`) gets exactly the old
  `@latest` tags, no marker, and browser caching as before. The live page
  itself was not published: it still has the old static `@latest` tags, which
  are the same URLs. The next live publish, by anyone, carries the switch
  there, and it writes those same tags.
- **Purge after a merge.** jsDelivr caches `@main` on its CDN and ignores the
  query string for that cache. After merging Messages changes to `main`, purge
  each changed file so jsDelivr serves the new copy, for example
  `https://purge.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/messages.js`
  (for US-004 also `v3/messages-call-request.js` and
  `v3/call-request-adapter.js`). Then rerun the staging check.
- **Why the marker: browsers keep the files for 7 days.** jsDelivr serves
  these files with `cache-control: public, max-age=604800`. The purge
  refreshes jsDelivr, not the browsers that already loaded `/messages`. With a
  tag URL that never changes (`@main/v3/messages.js?v=1.59.732`, as before the
  marker), a browser that loaded it in the last 7 days runs its cached copy
  without asking jsDelivr. Found on 2026-12-15: after the US-004 merge and
  purge, jsDelivr served `main` byte for byte, but the checker's saved
  profiles still ran the pre-US-004 `messages.js` and showed no row. The team's
  browsers were in the same state. Since then:
  - The staging check turns Chrome's HTTP cache off in every page it opens
    (see [Checks](#checks)), so it always tests what staging serves, marker or
    not.
  - The staging tags carry the refresh marker (above), so every staging load
    gets fresh files.
  - `messages.js` puts its own query string on the two call request files it
    loads (staging and localhost only; see
    [What loads where](#what-loads-where)), so the marker reaches them. Before
    this, they were requested with no query and stayed cached for 7 days after
    each merge even when `messages.js` was fresh. This needs the merge of this
    change: until then the deployed `messages.js` loads the row files without
    the marker, and `--call-request-row` says so (see the
    [Verification log](#verification-log)).
  - If a browser still runs old code, a hard reload of `/messages`
    (Cmd+Shift+R) or DevTools' "Disable cache" fixes it.
- **Rollback.** The HQ operator keeps a copy of the head code from before
  each change: before the switch
  (`messages-head-before-staging-switch-2026-12-15.html`) and before the
  refresh marker. Paste the one you want back into the Messages page head and
  publish to staging.
- **New files on Messages.** A file that only `v3/messages.js` needs can be
  loaded by `messages.js` itself from the folder it was served from (its own
  `document.currentScript.src`), so it follows the same ref with no Webflow
  change. US-004 loads the adapter and the Starter row that way, and only on
  the staging site (see
  [Starter action row and time picker](#starter-action-row-and-time-picker)).
  Such a file should also carry `messages.js`'s own query, as the row files
  do, so a refresh value on the tag reaches it. A file the page head must
  load itself goes into the switch instead.

**Host gate rule for later stories.** The team cuts releases (`@latest`) from
`main` often, so anything merged to `main` can reach thestarters.com soon
after, whatever staging loads. Code that writes as a member before JP's
backend exists (client mode) must keep itself off thestarters.com: gate it on
exact hosts, as the adapter's `clientModeAllowed` does
(`the-starters-3-0.webflow.io`, `localhost`, `127.0.0.1`), never on a pattern,
and never let `window.STARTERS_DEBUG` unlock it. UI that leads to such a write
(the Starter row in US-004, the card buttons in US-006) should stay hidden or
answer the adapter's `client_mode_not_allowed` text on thestarters.com.

### Verification log

Live runs on staging with the owner, 2026-12-15:

| Run | Result |
| --- | --- |
| `--sign-in starter` | First try: the window was closed after about 7 minutes with no sign-in, so the role failed. Second try: `PASS starter: signed in and session saved`. |
| `--sign-in brand` | `PASS brand: signed in and session saved`. |
| Full | 14 passed, 4 failed. That Brand had not finished its brand profile, so `/messages` sent it to `/complete-profile`: `brand: TalkJS inbox mounted` failed with `the page is on /complete-profile, not /messages`, and the two Brand checks after it and the cross-role check failed because of it. |
| Brand session forgotten, then `--sign-in brand` with a paid Brand that has a finished profile | Saved. |
| Full, twice | 18 passed, 0 failed each time, exit 0. No checker Chrome left running. |
| After review fixes: `--canary-only`, `--smoke`, full | 3, 5 and 18 passed, exit 0 each. No checker Chrome left running. |
| Staging switch published (owner's go) | Staging served the switch. Run for each host, it picks `@main` on the staging site and `@latest` on thestarters.com and www.thestarters.com. Full check afterwards: 18 passed, exit 0. The live page was unchanged. |
| US-002 review, after adding `--send-test-card` (not run): `--canary-only`, full | 3 and 18 passed, exit 0 each. No checker Chrome left running. No message sent. |
| `--send-test-card` (owner's go) | 22 passed, 0 failed, exit 0. One card sent as the test Starter; the Starter and the Brand both read it back as the newest card with `type` `call_request` and `status` `open`. |
| US-003 `--read-time` | 21 passed, 0 failed, exit 0. The shared conversation answered `none` (no chat message to read; the test card is skipped), the second call was cached, the made-up conversation got 403. One OpenAI call on Xano, no message sent. |
| US-003 review, after adding `--seed-thursday-5pm` and `--expect-thursday-5pm` (neither run): `--canary-only`, full, `--read-time` | 3, 18 and 21 passed, exit 0 each. `--read-time` answered `none` from the cache both times, so no OpenAI call. No checker Chrome left running. No message sent. |
| `--seed-thursday-5pm` (owner's go, once) | 23 passed, 0 failed, exit 0. The Starter's and the Brand's messages were each sent once from their own page and show for both people. |
| `--read-time --expect-thursday-5pm` | 23 passed, 0 failed, exit 0. `agreed` for the coming Thursday 17:00 in the Starter's timezone, then the same answer from the cache; made-up conversation 403. |
| US-004 `--local-code --call-request-row` (this branch, before merge) | First run: 26 passed, 3 failed. The row showed as a TalkJS panel, but the suggestion never reached it and the checker could not read it. The likely cause: TalkJS loaded the panel page a second time and the row only answered the first load. Fixed so the newest load wins (unit tested). The second run, before that fix, already passed 29 of 29; every run since has passed 29 of 29 (five more, the last on the final code): TalkJS panel, the agreed Thursday 5pm suggested 2.8 to 3.6 s after the inbox mount, one read-time call on open and none in the 6 s after, picker set to Thursday 17:00 with Send on (call types `free`), and no row and no read-time call for the Brand. No message sent. |
| US-004 review: `--canary-only`, full, `--local-code --call-request-row` | 3, 18 and 29 passed, exit 0 each. The row check ran the review's code (the host is now checked before the plan, and the loader cannot throw): TalkJS panel, Thursday 5pm suggested 2.3 s after the inbox mount, one read-time call on open and none after, picker ready (`free`), no row and no read-time call for the Brand. No message sent; no checker Chrome left running. |
| US-004 overlay, forced by hand for one run (not committed) | 29 passed, 0 failed with the panel switched off in the local file: the row drawn over the chat, suggestion after 2.3 s. Screenshots of both looked right after two layout fixes (the panel frame is wider than TalkJS shows it, so the row now fits itself to the visible width; the overlay, picker and tip sit in the chat column on the right). |
| US-004 `--canary-only`, full (deployed `@main`, without the row) | 3 and 18 passed, exit 0 each. |
| US-004 `--local-code --send-suggested-request` (owner's go, once, reviewed code) | 32 passed, 0 failed, exit 0. The row suggested Thursday 5pm 2.5 s after the inbox mount, the Starter's own Send in the picker posted one card through the adapter, the row then showed Request sent for that time, and the newest open card in the conversation is at the suggested time. No row and no read-time call for the Brand. |
| US-004 after the merge (PR #1220) and the `@main` purge: `--call-request-row` without `--local-code`, before the cache fix | Failed: `the page has no call request row (messages-call-request.js did not load)`. jsDelivr served `main`, but the saved profiles ran their 7-day cached pre-US-004 `messages.js`. |
| Cache fix (checker cache off; `messages.js` carries its query onto the row files): `--call-request-row` on the deployed `@main` code | 23 passed, 3 failed, exit 1. The deployed row now loads and shows as a TalkJS panel; one read-time call on open (`agreed`) and none after; no row and no read-time call for the Brand. The 3 failures are the suggestion, its 5 s timing and the picker: the row shows Request sent for, because the owner-approved suggested send above left an open card at that Thursday 5pm, and the row does not suggest an open request's own time. No message sent. |
| Same day: `--local-code --call-request-row` (this fix's `messages.js`) | 26 passed, 3 failed, exit 1. All four local files served to the Starter, the two Messages files to the Brand (the checker matches a file by its path, query or not; that the row files carry the tag's query is covered by `v3/messages.test.js`). The same 3 failures for the same reason (row state sent, read-time `agreed`). No message sent. |
| Staging refresh marker published (owner's go; webflow.io staging address only) | Staging writes `@main/v3/messages-calls.js?s=<Date.now()>` and `@main/v3/messages.js?v=1.59.732&s=<Date.now()>`; thestarters.com and www.thestarters.com still get exactly `@latest/v3/messages-calls.js` and `@latest/v3/messages.js?v=1.59.732`. Checked by the HQ operator running the served switch for each host. The live page was not published. |
| State-aware `--call-request-row` (new: the row files' query check and the expected state from the conversation's cards), deployed `@main` with the marker live | 27 passed, 1 failed, exit 1. Expected state Request sent for the agreed Thursday 5pm (open request at that time); the row showed exactly that, with Change and Cancel and no suggestion, 0.4 s after the inbox mount; one read-time call on open and none after; no row and no read-time call for the Brand. The 1 failure: `starter: the row files carry the page tag's query: call-request-adapter.js did not carry the page tag's query`. The deployed `messages.js` predates the change that carries its query onto the row files (not merged yet), so the marker does not reach them there. No message sent. |
| Same: `--local-code --call-request-row` | 31 passed, 0 failed, exit 0. Both row files carried the page tag's query, refresh marker included. Expected state Request sent for the agreed Thursday 5pm; the row showed exactly that, with Change and Cancel and no suggestion, 0.9 s after the inbox mount; one read-time call on open and none after; the four local files served to the Starter, the two Messages files to the Brand; no row and no read-time call for the Brand. No message sent. |

US-006, 2026-12-18 (this branch, read only; nothing booked, paid, sent or
declined):

| Run | Result |
| --- | --- |
| `--canary-only` | 3 passed. |
| `--local-code --card-buttons` (default theme), before the checker fixes below | 22 passed, 5 failed. The card buttons installed as a Brand (client mode, Schedule a call on the page); all five Messages files served to the Starter, the Brand got the two Messages files, the adapter and the card buttons, never the row. No card was found to press. This was first put down to the default theme; it was the checker, which then still read the page's own session instead of the TalkJS frame and missed TalkJS's scoped class names (see "while fixing"). The default `the-starters-3-0` theme on staging's TalkJS app does draw the card. |
| `--local-code --theme the-starters-3-0-qa --screenshot` | 25 passed. The Brand's image shows the Thu 17 Dec card with Book this call and Decline. |
| `--local-code --theme the-starters-3-0-qa --card-buttons`, while fixing | Found three things unit tests could not: the checker looked for the TalkJS frame in the page's own session (fixed: frame targets first); TalkJS draws theme classes scoped by component, `UserMessage__call-card` (fixed: the checker matches the scoped names); and TalkJS's action event carries the conversation at `message.conversation.id`, so the adapter answered `invalid` (fixed in `fromMessageAction`; the card buttons' tests now use the real event shape). |
| Same, final | 24 passed, 4 failed. **e2e 3 passed live:** Book this call on the Thu 17 Dec card (status open, close time passed) showed "This call request is no longer open." and raised no event, opened no chooser and no dialog. e2e 1 and 2: `not decided`, no open card from the test Starter (the Fri 18 Dec card is declined), so the book, chooser and decline checks did not run. |
| Orchestrator re-check: `--local-code --card-buttons`, no `--theme` | 23 passed, 4 failed (one line fewer: no theme setup line). Staging's default `the-starters-3-0` theme is byte-identical to `main` and draws the card. e2e 3 passed; the 4 failures are only the missing open card and the three e2e 1 and 2 lines that need it. |
| US-006 review: `--canary-only`, then `--local-code --card-buttons` (review fixes: conversation ids that disagree are refused, the decline dialog takes the focus, the decline-listener guard) | 3 passed; then 23 passed, 4 failed, the same 4 lines. e2e 3 passed live with the review's `fromMessageAction`, so TalkJS's real event names one conversation. Nothing booked, paid, sent or declined. |
| 2026-12-22, one owner-approved `--send-test-card` from JP's bookable staging Starter, then `--local-code --card-buttons` with that Starter's session | 27 passed, 1 failed. **e2e 1 passed live:** Book opened the chooser, which was closed again with nothing booked. **Early Book passed live.** e2e 2 passed. The one failure is e2e 3, `not decided`: this new chat has no closed card. It passed the same day with the first test Starter's chat. |
| Control for early Book: the same checker on the code before the fix (`10b4c8c2`) | Early Book failed with "Booking couldn’t open for this Starter right now." while availability was still loading, the bug JP reported. |
| 2026-12-24, `--local-code --card-buttons` with the recheck limit (JP's Starter), two runs | **Stuck Book passed live in both:** with the recheck's read held, "Checking availability…" showed, Book gave up with "Booking couldn’t open for this Starter right now.", the late answer opened nothing, and the next press opened the chooser. Early Book and e2e 2 passed in both. e2e 3: `not decided`, no closed card in this chat. e2e 1 passed in the second run. In the first, TalkJS raised no action for the checker's first press, right after the card was drawn, so it never reached the card buttons; the later presses in that run did. |

US-007, 2026-12-21 (this branch, `--local-code`; the checker's recorder
kept every `call_request_*` capture in its own Chrome, so nothing reached
PostHog; nothing booked, paid, sent or declined):

| Run | Result |
| --- | --- |
| `--local-code --card-buttons` | 28 passed, 1 failed. `brand: one call_request_book_clicked recorded per Book this call press, allowed keys only` passed for 2 presses (the closed Thu 17 Dec card and the open card), keys `call_types, hours_until_call, platform, role, status`. `brand: one call_request_decline_clicked recorded on the Decline press, before the confirm, allowed keys only` passed with the same keys. The 1 failure is the known test data: the chooser stayed shut because the test Starter's call availability could not be confirmed (Schedule a call hidden). |
| `--local-code --call-request-row` | 26 passed, 6 failed. `starter: expected row state: not decided: the agreed Thursday 5pm has passed`, so the suggestion, its timing, the read-time count, `starter: one call_request_suggestion_shown recorded for the suggestion, allowed keys only` and the picker printed `not run`. The seeded time (Thu 17 Dec) is over; a fresh agreed time needs a new owner-approved seed before the row check can decide again. Row files served with the tag's query, no row and no read-time call for the Brand. |
| US-007 review: `--local-code --card-buttons` (the recorder now checks values in the page) | 28 passed, 1 failed. `brand: one call_request_book_clicked recorded per Book this call press, allowed keys and values only` passed for 2 presses and `brand: one call_request_decline_clicked recorded on the Decline press, before the confirm, allowed keys and values only` passed: role `brand`, `platform` `v3`, a known status and call type list, whole hours in range, and no other `call_request_*` event on the Brand's page. The 1 failure is the same known chooser test data. |

US-007 live, 2026-12-21, 16:25 to 16:35 UTC (this branch; the owner approved
exactly one re-seed, two chat messages, and one suggested call request card
for this; the recorder kept every `call_request_*` capture in the checker's
Chrome, so nothing reached PostHog; nothing booked, paid or declined):

| Run | Result |
| --- | --- |
| `--local-code --call-request-row`, before sending | 26 passed, 6 failed: `not decided: the agreed Thursday 5pm has passed` (Thu 17 Dec), as above. Nothing sent. |
| `--seed-thursday-5pm --reseed` (owner's go, once) | 24 passed, 0 failed, exit 0. `starter: re-seed allowed` passed: the Thu 17 Dec seed's time had passed, and with a fresh pair the row check would expect the suggestion (detail: the open request is at another time, older than the agreed time; the test Starter's Mon 21 Dec card was still open). The Starter's question and the Brand's reply were each sent once from their own page and show for both people. **2 chat messages sent.** |
| `--read-time --expect-thursday-5pm` | 23 passed, 0 failed, exit 0. `agreed` for the coming Thursday 17:00 in the Starter's timezone (Thu 24 Dec), the same from the cache; made-up conversation 403. Nothing sent. |
| `--local-code --call-request-row` | 32 passed, 0 failed, exit 0. Expected state the agreed Thursday 5pm suggestion; the row suggested it 4.7 s after the inbox mount; one read-time call on open and none after; picker ready (`free`). **`starter: one call_request_suggestion_shown recorded for the suggestion, allowed keys and values only` passed live** (keys `hours_until_call, platform, role, source`). No row and no read-time call for the Brand. Nothing sent. |
| `--local-code --send-suggested-request` (owner's go, once) | 36 passed, 0 failed, exit 0. Suggestion after 2.4 s, `call_request_suggestion_shown` passed again, then the row's own Send posted the card, the row showed Request sent for that time, and the sent card is the newest open card at it. **US-007 e2e 1 passed live: `starter: exactly one call_request_sent recorded for the send, allowed keys and values only`** (keys `call_types, hours_until_call, platform, role, source, status`). **1 call request card sent.** |
| `--local-code --call-request-row`, after the send | 32 passed, 0 failed, exit 0. Expected state Request sent for the agreed Thursday 5pm; the row showed it with Change and Cancel and no suggestion, 0.8 s after the inbox mount; one read-time call on open and none after. **`starter: no call_request_* event recorded while the row shows Request sent` passed** (US-007 e2e 2). Nothing sent. |
| `--local-code --card-buttons` | 28 passed, 1 failed. `call_request_book_clicked` (2 presses) and `call_request_decline_clicked` passed with keys `call_types, hours_until_call, platform, role, status`. The 1 failure is the known chooser test data (the test Starter's call availability could not be confirmed). Nothing sent, booked or declined. |

## Hand-off contract and adapter

JP builds the booking backend against
[MESSAGES-CALL-REQUEST-CONTRACT.md](MESSAGES-CALL-REQUEST-CONTRACT.md): the
card's TalkJS custom data, the six endpoints, the error reasons the page shows,
and the book and decline browser events. Every call request write the front
end makes goes through
[`v3/call-request-adapter.js`](../../v3/call-request-adapter.js).

- **Status:** built and unit tested. Since US-004, `/messages` loads it for
  Starters on the staging site (with the row); since US-006 also for Brands,
  with the [card buttons](#brand-card-buttons). JP's endpoints do not exist
  yet, so the adapter is in client mode.
  One test card was sent live by `--send-test-card` (below).
- **Mode:** `CALL_REQUEST_MODE` at the top of the adapter is the only switch.
  `'client'` posts an open card as the Starter through the TalkJS session, on
  the staging site and localhost only, and writes nothing else. `'server'`
  calls JP's endpoints. To connect JP's backend, set it to `'server'` and
  release; see
  [Switching to JP's endpoints](MESSAGES-CALL-REQUEST-CONTRACT.md#switching-to-jps-endpoints).
- **Host gate:** client mode checks exact hosts and `STARTERS_DEBUG` cannot
  unlock it, so a release that carries it to thestarters.com posts nothing
  there. See the host gate rule under
  [How staging loads Messages](#how-staging-loads-messages).
- **TalkJS:** the TalkJS docs and SDK source say a browser-sent message may
  carry custom data while browser conversation synchronization is off. The
  evidence is in
  [Can the browser post the card?](MESSAGES-CALL-REQUEST-CONTRACT.md#can-the-browser-post-the-card).
  Proven live on 2026-12-15 by the live send below (22 of 22).
- **Tests:** `node --test v3/call-request-adapter.test.js`. They cover server
  mode against a stubbed endpoint, the book and decline events, client mode
  with a stand-in TalkJS session, the mode switch, input checks and error
  reasons, with no network. A test also fails when the contract and the
  adapter disagree on a card field, status, reason or its text, endpoint or
  event.

### Live send check (owner go needed)

This is US-002 e2e test 1: given client mode on staging, when the adapter
sends a request, a message with `call_request` custom data shows in the
conversation for both people. One command runs it with the saved sessions:

```sh
node scripts/staging-messages-e2e.mjs --send-test-card
```

**What it sends.** One real message in the staging TalkJS app, as the test
Starter, in the conversation between the test Starter and the test Brand
(`STAGING_MESSAGES_CONVERSATION_ID`, or the `?with=` conversation the full
check opens). It is an open call request card: a start 3 days ahead on the
hour, the Starter's timezone from the browser, the Brand's timezone
`America/New_York`, call types `free`, and the text "Call request" with the
two times. **TalkJS may email or notify the test Brand about it.** Client mode
cannot edit or delete the card afterwards; it stays in the conversation. Run
it only with the owner's go.

**How it runs.**

1. The full check, unchanged: setup, canary, both roles signed in, each
   role's `/messages` mounted, authorized and on the shared conversation.
   Setup also reads `v3/call-request-adapter.js` from this checkout
   (`setup: call request adapter source`).
2. In the Starter's headless Chrome, still on the shared conversation, the
   script loads that local adapter file through DevTools, so it needs no
   push, jsDelivr or release. It loads under a private window key and leaves
   any `window.StartersCallRequestAdapter` the page has alone. Then it calls
   `create({ mode: 'client', role: 'starter' }).send(...)` once
   (`starter: test card sent`). The send is never retried, and the page
   refuses a second one.
3. Still in the Starter's page, `listCards` must show that card as the newest
   call request card, with the same `requestId`, type `call_request` and
   status `open` (`starter: test card shows with call_request custom data`).
4. The Brand's Chrome opens the same conversation, loads the adapter the same
   way and runs the same `listCards` check
   (`brand: test card shows with call_request custom data`).

It uses the saved sessions with the same rules as the full run: headless,
one Chrome at a time, a clean close, and it never deletes or rewrites a saved
session. It only opens the staging site; the page step refuses any other
origin and the adapter refuses client mode off the staging site. It prints
`PASS`/`FAIL` lines only, through the same redaction, and never prints a
`requestId`, conversation id, member id or message text. The exit codes are
the full run's. The whole run stops after 8 minutes.

If `starter: test card sent` fails with a timeout, the card may still have
been sent: look at the conversation before running again. `no_session` means
the chat had not finished loading. If TalkJS refuses the message, or
`listCards` finds the message without the card's custom data, client mode
needs the staging-only Xano fallback the contract describes.

Record the result in the [Verification log](#verification-log), with no ids
or message text.

## Xano endpoint: agreed call time

The AI reads the agreed call time on the server, so no AI key lives in the
browser. The Starter's page posts the open conversation id and both
timezones to `talkjs/call-request/read-time/v3` with its Xano bearer; Xano
reads the last 12 chat messages from the TalkJS TEST app, asks GPT-6 Luna
with the staging test's prompt, and answers `agreed`, `proposed` or `none`
with the start time. One answer per conversation and newest message is
cached, and OpenAI reads stop at 2,000 a day.

- **Status:** built and live on staging since 2026-12-15, in a new Xano group
  ("Call Request AI (staging)") apart from JP's booking group. Locked to
  test members on the staging site. 25 of 26 test chats right through the
  endpoint, median 1.6 s. The Starter's row (US-004) calls it; see
  [When read-time runs](#when-read-time-runs).
- **Contract** (what US-004 sends and gets back, statuses, reason codes,
  errors): [`v3/call-request-ai-contract.md`](../../v3/call-request-ai-contract.md).
- **Xano guide** (where it lives, the lock, the cache, the cap, the eval
  endpoint and key, the kill switch, the owner's OpenAI key and budget steps,
  how to run the checks): [MESSAGES-CALL-REQUEST-XANO.md](MESSAGES-CALL-REQUEST-XANO.md).
- **Staging check:** `node scripts/staging-messages-e2e.mjs --read-time` (see
  [Modes](#modes)).

### Thursday 5pm live scenario (owner-approved, once)

The live proof that the AI reads an agreed time from a real staging chat. On
2026-12-15 the owner approved sending exactly two chat messages, once, in the
shared staging test conversation:

1. As the test Starter: `Does Thursday at 5pm work for a call?`
2. As the test Brand: `Yes, Thursday 5pm works for me.`

Run the two commands one after the other, with no other `--read-time` run
between them, and on the same day (an agreed time that has passed reads as
`none`):

```sh
node scripts/staging-messages-e2e.mjs --seed-thursday-5pm
node scripts/staging-messages-e2e.mjs --read-time --expect-thursday-5pm
```

**`--seed-thursday-5pm`** runs the full check unchanged, then:

1. In the Starter's headless Chrome, still on the shared conversation, it
   sends message 1 through the page's own TalkJS session (the session owner's
   same-member path the adapter uses in client mode, so no new session), and
   reads it back as the Starter's own message (`starter: Thursday seed
   message sent`, `starter: Thursday seed message shows in the conversation`).
2. In the Brand's Chrome, on the same conversation, it first checks the
   Brand can see message 1 from the other person (`brand: the Starter's
   Thursday seed message shows for the Brand`), then sends message 2 the same
   way and reads it back as the Brand's own message, newer than message 1
   (`brand: Thursday seed message sent`, `brand: Thursday seed message shows
   in the conversation`).

Each send happens once: it is never retried, the page refuses a second one,
and the Brand only answers once the Starter's message was sent and read back
this run. Before sending, the page reads the conversation and refuses
(`already_seeded`) if either seed message is already there, so a second run
sends nothing. Only the exact flag selects this mode. It runs only on the
staging origin and in the top frame. It prints `PASS`/`FAIL` lines only and
never prints message text or ids. **TalkJS may email or notify either test
member.** The messages stay in the conversation; this mode cannot delete them.
If a send fails with a timeout, the message may still have been sent: look at
the conversation before running again.

#### Re-seed (owner-approved, once per go)

An agreed Thursday that has passed cannot be checked: the row check stops at
`not decided: the agreed Thursday 5pm has passed`. On 2026-12-21 the owner
approved sending the same two messages once more. `--seed-thursday-5pm
--reseed` does that, and only when all of these hold (`decideReseed`), read in
the Starter's page before any send:

1. The conversation has the pair: the Starter's question and the Brand's
   reply after it.
2. The coming Thursday 17:00 of the newest Starter question, in the page's
   timezone, has passed. While it is ahead the run prints `not sent: the
   newest seed's Thursday 5pm is still ahead` and sends nothing.
3. With a fresh pair sent now, `expectedRowState` would expect the
   suggestion for the next Thursday 17:00. An open request already at that
   time (Request sent), a booked call at it, or a chat message newer than an
   open request refuses with the reason.

Then each page's send guard lets the earlier pair through (seed messages sent
at or before the newest one when the re-seed was allowed) and still refuses
any newer seed message, so a second `--reseed` run sends nothing until the new
Thursday has passed. Everything else is as above: one send per page, never
retried, the Brand only answers once it sees the new question. The checker
reads the newest pair (`--expect-thursday-5pm` and the row check take the
newest Starter question's time), and `expectedRowState` compares cards with
the newest pair only, as the row pins its suggestion to the newest message
holding the AI's quote.

**`--read-time --expect-thursday-5pm`** runs `--read-time` with three more
rules:

- Before the endpoint calls, the Starter's page reads the conversation: the
  Starter's message must be there from the Starter and the Brand's reply from
  the Brand, after it (`starter: the Thursday seed messages are in the
  conversation`). This gives the Starter message's send time.
- The two shared-conversation calls send the page's timezone as both
  `starter_tz` and `brand_tz`. Both test members' pages run in Chrome on this
  machine, so that is the Brand's real timezone here, and the Brand's
  "Thursday 5pm" means the same clock time as the Starter's.
- `starter: read-time answers agreed for the coming Thursday 5pm`: the first
  answer must be `agreed`, and its `start_utc` must equal 17:00 on the
  coming Thursday in the Starter page's timezone. The second call must still
  come back cached with the same status and start time.

**The date rule.** Take the time the Starter's message was sent, on the
Starter's wall clock. Sent Friday to Wednesday: the first Thursday after it.
Sent on a Thursday before 17:00: that same Thursday. Sent on a Thursday at
17:00 or later: the Thursday a week later. The expected start is 17:00 on that
day in the Starter's timezone, converted to UTC with that day's offset
(`comingThursday5pmUtc` in the script; unit tested across DST changes and the
new year). A miss prints only how many hours off the answer was.

## Starter action row and time picker

The Starter's "Send call request" row above the message box (US-004), in
[`v3/messages-call-request.js`](../../v3/messages-call-request.js). It
suggests the time the two people agreed on and sends it in two clicks:
Send call request, then Send to the Brand.

- **Design source:** Jerico's Figma file `QPZC8rJROId5dr19xKosjq` (page
  `11185:37610`): Starter states `11182:1774` (A · Default `11182:1781`,
  B · Time spotted `11182:1813`, C · No calendar connected `11182:1855`,
  D · Calendar clash `11182:1888`, E · Request sent `11182:1926`,
  F · Booking closed `11182:1971`, G · Call booked `11191:2163`), Desktop
  `11180:1592` (picker `11180:1825`), Mobile `11181:1651` (bottom sheet
  `11181:1864`) and First-time tip `11184:1818`. It replaced the HTML mockup
  on branch `feature/messages-call-request-row-figma`; the icons are the Figma
  exports in [`assets/call-request-row/`](../../assets/call-request-row),
  drawn as CSS data URLs. What Figma draws that the row leaves out, and why,
  is in [Figma pieces left out](#figma-pieces-left-out).
- **Status:** built and unit tested. Passed live on staging with the branch's
  code (`--local-code --call-request-row`, 29 of 29), and the owner-approved
  live send (e2e 3) passed 32 of 32; see
  [Suggested send check](#suggested-send-check-owner-go-needed). Merged to
  `main` (PR #1220) and purged: staging serves it, and the checker sees the
  deployed row. The staging refresh marker keeps browsers off cached copies
  (see [How staging loads Messages](#how-staging-loads-messages)). The Figma
  restyle is on `feature/messages-call-request-row-figma`, not merged, so
  staging still shows the mockup look until that branch lands.
- **Staging only.** Nothing here runs on thestarters.com, and nothing there
  even downloads it (below).

### What loads where

- [`v3/messages.js`](../../v3/messages.js) decides, after the Memberstack
  lookup: only a **Starter** (the `talent` plan family) on the exact hosts
  `the-starters-3-0.webflow.io`, `localhost` or `127.0.0.1` (lower-cased, not
  a pattern; `window.STARTERS_DEBUG` cannot widen it) gets the row. For
  everyone else, Brands included and every other host, `messages.js`
  requests no row file. (Since US-006 a Brand on those hosts gets the adapter
  and the card buttons; see [Brand card buttons](#brand-card-buttons).)
- It loads `v3/call-request-adapter.js` and `v3/messages-call-request.js` from
  the folder `messages.js` itself was served from, read from its own
  `document.currentScript.src` while it runs: jsDelivr
  `gh/the-starters/starters-webflow@<ref>/v3/` (staging serves `@main`), or
  the page's own server on localhost. Any other source loads nothing. No
  Webflow change is needed.
- Both files carry `messages.js`'s own query string (on staging
  `?v=1.59.732&s=<time>`, with the page load's refresh marker), so a new value
  on the page tag refreshes them in the browser too.
  The query is used only when it is a `?` and then at most 127 letters,
  digits, `.`, `_`, `~`, `-`, `=` or `&`; anything else (a `/`, `:`, `%`,
  a second `?`, or longer) loads the files without a query. This runs only
  after the host and source checks above allow the load, so thestarters.com
  is unchanged.
- The download starts during the TalkJS start-up. `messages.js` records the
  conversation TalkJS selects before the row arrives, then calls
  `StartersMessagesCallRequest.install({ inbox, session, member, container,
  selection, isCurrent })` once the inbox is mounted. A remount replaces the
  row; a stale mount never installs it.
- **Failure leaves Messages alone.** A file that fails or takes more than
  15 s, or an install that throws, only logs a staging console warning. The
  inbox, deep links and the Schedule a call button work as before.
  `v3/messages.test.js` covers each case.

### The row: TalkJS panel, or drawn over the chat

- **Panel.** The row is one TalkJS HTML panel (`inbox.createHtmlPanel`,
  64 px high, the Figma row with a time in it, for every conversation), shown while a two-person conversation
  is selected and hidden otherwise. Its URL is a self-contained `data:` page
  (the staging test's row). The panel page and this page talk through
  `postMessage` with a random per-page nonce: the panel says `ready`, reports
  each view it drew, and passes the Starter's clicks up; only the newest panel
  page that said `ready` counts, because TalkJS can load it again.
- **Panel finding (2026-12-15).** TalkJS accepts the `data:` URL: the panel
  showed on staging and said ready about 3 s after the inbox mounted. No
  same-origin page and no new Webflow page are needed. One catch: the 3.0
  theme's panel padding gives the panel frame about 48 px more width than
  TalkJS shows, which hid the row's dismiss button. The panel page measures
  what is really on screen (`IntersectionObserver`) and fits the row to it;
  the theme stays as it is.
- **Overlay fallback.** If the panel has not said `ready` 8 seconds after it
  was created, or TalkJS refuses it, the same row is drawn by this page over
  the chat, inside `#talkjs-container` (set to `position: relative` if it was
  static): a floating bar in the chat column, right above the message box,
  or full width when the inbox is one column (under 645 px).
- **States** (Figma, white row with a 2 px silver line above it; 12 px
  sides and 60 px tall in the Figma phone frames, drawn 64 px because a
  TalkJS panel has one height):
  - **A** "Agreed on a time?" and a small outline **Send call request** with
    the calendar icon.
  - **B** the suggestion: sunny-melon row, olive icon box with the white
    calendar, "From the chat" ("From the chat · not agreed yet" when
    read-time says `proposed`) over the time, a small black **Send call
    request** ("Send" on a phone, as Figma draws it) and the x to dismiss.
  - **E** the open request: silver icon box with the clock, "Request sent"
    over the time, **Change**, and **Cancel** (kept on the row, see
    [Figma pieces left out](#figma-pieces-left-out)). On a phone (420 px
    and under) the row shows Change alone, as Figma E does, so the time
    reads in full; the Change sheet then carries **Cancel this request**,
    which opens the same confirm step and `adapter.cancel`. The Change sheet
    has that link on every screen size.
  - **G** a booked call: lime icon box with the calendar tick, "Call booked ·
    Free Call" (or Paid Call, from the card's `callType`) over the time, no
    buttons. It shows while the newest `booked` card from this Starter has
    not ended (start plus 30 min for a Free Call, 60 min for a Paid Call or
    an unknown type), then the row goes back to A. An open request comes
    first, and a newer message with a different time still brings B, the
    same rule as for E. Client mode never books a card, so on staging G
    shows only for a card JP's backend (or a test) set to `booked`.
- **Picker** (Figma `11180:1825`: 384 px, white, 1 px silver border, 4 px
  radius, 20 px padding, 16 px into the chat column right above the row; on a
  one-column inbox the bottom sheet `11181:1864` with its grabber over a dark
  scrim): the title and x, the **Date** and **Time · `<city>`** tiles
  (silver, white with a black border while in use; the browser's own date and
  time pickers, with the Figma chevron on Chrome's picker button), "`<Brand>`
  sees **9:00 AM** in New York" with the globe when the Brand's timezone
  differs (with the date too when it is another day there), the help line
  "`<Brand>` picks Free Call or Paid Call when booking." (or "books a Free
  Call." for one type; "Booking closes 2 hours before the call." is added
  only in client mode, where this page sets that rule), and **SEND TO
  `<BRAND>`** (black, uppercase; grey while off). Send calls `adapter.send`
  (Change calls `adapter.change`, Cancel asks first, then calls
  `adapter.cancel`) and shows the adapter's reason inline, for example
  `calendar_clash` or `too_soon`. Esc, the scrim or x closes it. In client
  mode, Change and Cancel show "This goes live when the booking backend is
  connected." The picker checks no calendar itself: that is JP's send
  endpoint.
- **No calendar** (Figma C): instead of the `calendar_not_connected` text,
  a silver strip "Connect a calendar to send call requests." with a small
  black **Connect calendar** link to `/starter-dashboard` (its Calendar
  section, `v3/scheduling-availability-section.js`, connects Google) in a new
  tab. The picker keeps its date and time; when the Starter comes back to
  this tab after pressing the link, it reads the call settings again once.
- **First-time tip** (Figma `11184:1818`): olive box with a white **New**
  badge, "Send a call request", "Agreed on a time in the chat? Send it here
  and the brand can book it from the chat." and a full-width sunny-melon
  **Got it**, 12 px in from the chat column above the row (full width on a
  phone). Shown once per member (`localStorage`
  `starters:call-request:tip-seen:<member id>`), until Got it or the first
  sent request; not over E or G.
- **Dismissed times** (mockup Q7): the x keeps that time hidden, across
  reloads, until a newer message brings a different time (`localStorage`
  `starters:call-request:dismissed:<conversation id>`, the last 20 times).

### Figma pieces left out

| Figma | Why it is left out | What would add it |
| --- | --- | --- |
| E: Cancel moves to the card ("Cancel request") and the row keeps only Change | The adapter's client-mode `cancel` answers `backend_not_connected` and writes nothing, so a card button would be a second Cancel that does nothing; it also needs a theme push and a message action for the Starter's card. Cancel stays on the row on desktop and moves into the Change sheet on a phone | JP's cancel endpoint (server mode), then a `starters-call-request-cancel` card action handled by this row |
| C: the second sentence "We check it for clashes before the brand books." | Nothing checks a calendar before the Brand books today | JP's booking check |
| D: "Clashes with Team sync, 4:30 to 5:30 PM", the free-time chips and "Checking your calendar" | No source of the Starter's busy times. The only read is `scheduler/get_availability/v3` (the dashboard's bookable-slots preview), which answers bookable slots after the 24-hour notice and inside the Starter's hours, so any requested time outside those would read as a clash | A busy-times read for the Starter's calendar (Nylas free/busy) from JP |
| Desktop picker "Free on your calendar" (sky strip) | The same calendar check | The same |
| G: **Join** (on 10 minutes before) | The card carries no join link, and a disabled Join with no function is not wanted | JP adding the link to the booked card |
| F: "Send a new time" on the closed card | A card button; no card action for it | A card action that opens this picker |
| Phone row 60 px, idle row 58 px | A TalkJS panel has one height, so every state is 64 px | Nothing needed |
| Hover colours | Not in Figma | The card's: black buttons darken to `#404040`, outline buttons fill black |
| The date tile showing "Thu, 26 Nov" | The field is the browser's own date input, which writes the date in the browser's format | A custom date control |
| Error and status lines in the picker | Not in Figma | A silver box with red text (`#DD5555`) for a refusal; "Checking your call settings…" in olive |

### When read-time runs

The row reads the selected conversation through the page's TalkJS session
(`session.conversation(id).subscribeMessages`). Chat messages are the
members' own messages: system messages and `call_request` cards do not count.

- **The gate** (the staging test's `CallTime.mentionsTime` and
  `CallAi.gate`): each new chat message goes through a loose time-talk check
  (days, dates, clock times, "how about 5", call, meet, schedule, "that
  works", timezones; "good morning" does not count). read-time runs only when
  a new message passes it, or for the 3 messages after a read found a time,
  so "yes, works for me" is still read. A message with no day or time makes
  no call.
- Opening a conversation counts its loaded messages as new, so a chat that
  talks about time gets one read on open (usually answered from Xano's cache,
  so no OpenAI call). Coming back to a conversation reads only what arrived
  since. One read at a time per conversation; messages that arrive meanwhile
  get their own check after it.
- The call follows the [AI contract](../../v3/call-request-ai-contract.md):
  `POST` `api:2PphXxRT/talkjs/call-request/read-time/v3` with the page's Xano
  bearer (`window.getXanoAuthToken`; one retry with a fresh bearer on 401),
  `conversation_id`, `starter_tz` (the browser's timezone) and `brand_tz`
  (the Starter's too, see below). It gives up after 20 s.

### The suggestion

- `agreed` or `proposed` from read-time is the suggestion. `none` with the
  model's own reason means no time: no suggestion.
- **Fallback to the text match** (the staging test's `CallTime.spot`): on any
  failure (network, timeout, any HTTP error, no bearer, a malformed answer)
  and on the "did not read" codes `ai_unavailable`, `switched_off`,
  `cap_reached`, `ai_error`, `ai_refused` and `ai_bad_answer`, the row
  suggests the newest date and time in the last 6 chat messages, each read in
  its sender's timezone. The chat is never blocked or told about it.
- The time shows in the Starter's timezone. It is not shown when it is past,
  dismissed, or the open request's own time.
- **Open request.** The newest card this Starter sent that is `open` and
  still bookable (`closesUtc` ahead), or the request just sent from this page
  until its card shows up in the chat. When a card of theirs gets any other
  status (also one this page does not know yet, such as `slot_taken`), the
  row leaves Request sent at once, the same as after a reload.
  The row shows Request sent for it (E), unless the chat moved on: when the
  message that settled the suggestion (the AI's quote matched to a message,
  or else the newest message at the read) is newer than the card and names a
  different time, the row suggests that time again. Sending it is a new
  `send`: JP's `send` marks the old request `replaced`; client mode cannot,
  so the old card stays open (a client mode limit in the
  [contract](MESSAGES-CALL-REQUEST-CONTRACT.md#client-mode-limits)).

### Data sources: the Brand's timezone and the call types

- **`callTypes`**: the Starter's own settings, read with their Xano bearer
  when the picker first opens: `GET api:tCpV3oqd/starter/free-call-settings/get/v3`
  and `GET api:tCpV3oqd/starter/paid-call-settings/get/v3` (Xano #5673 and
  #2924, read only, Origin-locked to the staging site for test members). A
  type is offered when its `readiness.bookable` is true. With neither, the
  picker shows the adapter's `no_call_types` text, or the Connect calendar
  strip when no calendar is connected, and Send stays off; a failed read shows
  `unavailable` and is tried again next time the picker opens. JP's `send`
  takes the types from the settings itself, so in server mode this list is
  only a hint.
- **`brandTz`**: no existing source holds a Brand's timezone. Checked
  read-only on 2026-12-15: `user_v3`, `brands_v3`, the legacy `brands` table,
  the booking tables (`nylas_bookings_v3` and the booking command and outbox
  tables), the Brand's Memberstack fields and TalkJS user data. The fallback:
  the IANA timezone read-time answers with when it differs from the
  Starter's (the zone the time was meant in, for example "9am EST"), else,
  for Change, the open card's `brandTz`, else the Starter's own. read-time
  gets the Starter's timezone as `brand_tz`, so it reads a Brand's "5pm"
  with no zone named in the Starter's zone.
  This is an open issue for the owner and JP: storing the Brand's browser
  timezone (for example at sign-in) would let read-time read the Brand's
  "5pm" in the Brand's zone and the picker show the Brand's real time. The
  card is not affected: it shows each person's own device time (see
  [Time and call length](#time-and-call-length)).

### Never

- Sends a TalkJS message or card itself: the only write is the adapter's,
  after the Starter presses Send.
- Sends a PostHog property beyond the five allowed ones, or any id, name,
  time or text (see [PostHog events](#posthog-events)).
- Calls a booking endpoint, checks a calendar or applies a notice rule (JP's).
- Logs ids, times or message text: staging console lines name codes only.

### Staging check of the row

`node scripts/staging-messages-e2e.mjs --local-code --call-request-row` (see
[Modes](#modes)) proves the US-004 e2e tests that send nothing:

| e2e test | Checks |
| --- | --- |
| 1. The Brand accepted Thursday 5pm: the row suggests it within 5 s | `starter: call request row suggests the agreed Thursday 5pm` (read from the panel page itself through DevTools, or from the overlay) and `starter: the suggestion shows within 5 s of the inbox mount` (the row's first suggestion against the probe's mount time, both `performance.now()`). The expected label is worked out by the checker from when the Starter's seed message was sent, as in `--expect-thursday-5pm`. Once the Starter has an open request at that time, the check expects Request sent for it instead (below). |
| 2. A message with no day or time makes no read-time call | `starter: read-time called once on open, then not again without a new message` (DevTools Network events: one POST for the shared conversation, none in the 6 s after the suggestion). A new message cannot be sent without the owner's go, so the "new message without a time" case itself is covered by `v3/messages-call-request.test.js`. |
| 3. Sending the suggested time shows Request sent for | `--send-suggested-request`, owner's go only (below). The row check already opens the picker through the row's own button and checks it is set to the suggested time with Send on. |
| 4. A Brand opens the same chat: no row | `brand: no call request row` (no request for `messages-call-request.js`, no script tag, no row code, no row on the page after 10 s) and `brand: no read-time call`. |

The checker reads the panel by attaching DevTools to the page's frames and
running fixed source in an isolated world of the panel page, and presses the
row's buttons the same way, so it uses the row exactly as a person would. It
prints `PASS`/`FAIL` lines with fixed labels only: never ids, names, chat
text or bearer tokens. After a merge, purge jsDelivr `@main` for
`v3/messages.js`, `v3/messages-call-request.js` and
`v3/call-request-adapter.js`, then run `--call-request-row` without
`--local-code`; the checker's cache is off, so it runs the purged code.

**The row files' query.** `starter: the row files carry the page tag's query`
reads the DevTools Network events the check already collects: each request
for `messages-call-request.js` and `call-request-adapter.js` must carry the
exact query of the `messages.js` request before it, so the staging refresh
marker reaches them. It prints yes or no only (and whether the tag had a
refresh marker), never a URL or a query.

**One expected state, decided from the conversation.** The row never
suggests the time of the Starter's own open request (it shows Request sent
for it instead), so after the owner-approved suggested send the conversation
no longer calls for a suggestion. Before it looks at the row, the check reads
the conversation once through the page's own TalkJS session and parses the
cards with the page's own adapter (`parseCard`, the parse `listCards` uses).
It takes this Starter's cards and when each chat message was sent, never ids
or text. It then decides one state with the row's own rules
(`expectedRowState`; `scripts/staging-messages-e2e.test.mjs` checks it
against the row's `openRequest`, `bookedCall` and `rowView`). A `booked`
card whose call has not ended (start plus 30 minutes for a Free Call, 60 for
a Paid Call or an unknown type) counts like an open card when no card is
open, because the row (Figma G) keeps it in view:

| The conversation holds | Expected state | Checks |
| --- | --- | --- |
| No open, still-bookable card and no booked call that has not ended from this Starter; or the newest such card (an open one first) is at another time and older than both messages of the newest seed pair (a re-seed leaves the earlier pair behind) | The Thursday 5pm suggestion | `starter: call request row suggests the agreed Thursday 5pm`, `starter: the suggestion shows within 5 s of the inbox mount`, `starter: the picker opens with the suggested time, ready to send` |
| This Starter's newest open, still-bookable card is at the agreed Thursday 5pm, and no chat message newer than it except the seed messages | Request sent for the agreed Thursday 5pm | `starter: call request row shows Request sent for the agreed Thursday 5pm` (on the panel or overlay, and in the row's own state, exactly that time), `starter: the row offers Change and Cancel, and no suggestion showed` (Change and Cancel there, no Send call request or dismiss, and no suggestion at any point in this page load), `starter: Request sent for shows within 5 s of the inbox mount` |
| Anything else: a booked call at the agreed time (the row shows the booked call, which no check reads), a newer chat message that might settle another time, an open or booked card at another time newer than the agreed time, the agreed time already past, or a conversation that cannot be read | Not decided | `starter: expected row state: not decided` fails with the reason, and the three state checks print `not run` |

The decision prints as `starter: expected row state: <state>` with why in
brackets. The read-time and Brand checks are the same in both states.
`--send-suggested-request` sends only in the suggestion state; with an open
request at that time it prints its three send checks as `not run`.

Unit tests: `node --test v3/messages-call-request.test.js v3/messages.test.js`
(the gate, the text match, read-time answers and fallbacks, the panel page,
the 8 s fallback, the picker and adapter reasons, dismissals, the tip, and
the staging-only loading in `messages.js`), and
`node --test scripts/staging-messages-e2e.test.mjs` for the checker (the
state decision, both states' checks, and the query check).

### Suggested send check (owner go needed)

US-004 e2e 3. One command, with the saved sessions:

```sh
node scripts/staging-messages-e2e.mjs --local-code --send-suggested-request
```

**What it sends.** One open call request card, as the test Starter, in the
shared staging conversation, for the suggested Thursday 17:00 (the
Starter's timezone), with the call types the Starter offers. **TalkJS may
email or notify the test Brand.** Client mode cannot edit or delete it
afterwards.

**When.** Before 15:00 on Thursday 17 December 2026 in the Starter's
timezone: client mode closes a request 2 hours before it starts, and after
Thursday 17:00 the agreed time has passed and the row stops suggesting it.

**How it runs.** All of `--call-request-row`. Then, only if the row suggests
exactly the expected Thursday 17:00 and the picker is set to it with Send on,
it presses the picker's own Send button once (the page refuses a second
press) and checks the row switches to Request sent for that time, in the
row's state and on screen, and that the newest card in the conversation is
open at that time. It is never retried: if it fails after the press, look at
the conversation before running again. Record the result in the
[Verification log](#verification-log), with no ids or message text.

## Call request card

The card both people see in the chat, drawn by the `the-starters-3-0` TalkJS
theme from the card's custom data
([contract](MESSAGES-CALL-REQUEST-CONTRACT.md#the-card)). The theme part is
US-005; the buttons' handler is US-006 (see
[Brand card buttons](#brand-card-buttons)).

- **Design source:** Jerico's Figma file `QPZC8rJROId5dr19xKosjq`, page
  `11185:37610` "Call Request Updates" (Brand side `11183:1800`, Starter
  states `11182:1774`). It replaced the owner-approved HTML mockup on
  2026-12-18; sizes, colours, icons and copy follow the frames.
- **Status:** built in
  [`talkjs-themes/the-starters-3-0/UserMessage.template`](../../talkjs-themes/the-starters-3-0/UserMessage.template),
  template lint clean, merged to `main` in #1231. Since 2026-12-18 the Figma
  version is the `the-starters-3-0` theme on the TalkJS **test-mode** app
  that staging uses, byte-identical to `main`, so staging's `/messages` draws
  the card with its default theme. The live app is not touched until the
  owner says so. The committed folder is the rollback.
- **Where it shows:** `/messages` only. The profile modal theme
  (`the-starters-3-0-profile`) has no card and shows the message text.

### What each person sees

The Starter sends the card, so the theme knows the viewer from `sender.isMe`.
`{name}` is the other person's name.

| Status | Figma frame | Brand | Starter |
| --- | --- | --- | --- |
| `open` | Ready to book `11183:1807`; Starter E `11182:1926` | Calendar icon, "Call request", "Thu, 26 Nov", "6:00 PM · your time", video icon "Video call · link sent when booked", **Book this call**, **Decline**, "Book by 4:00 PM" | Sky-blue border, "Call request sent", the date and time, the video line, yellow pill "Waiting for {name} to book", "Closes 4:00 PM" |
| `booked` | Booked `11183:1880` | Green calendar, "Call booked", the date and time, "Free Call · 30 min · Video call" or "Paid Call · 60 min · Video call" from `callType` | The same (no Starter frame; the Brand card is reused) |
| `replaced` | Replaced `11183:1932` | "Call request · Replaced", struck-through date, "{name} sent a new time below." | "You sent a new time below." |
| `cancelled` | Starter cancelled `11183:1901` | "Call request · Cancelled", "{name} cancelled this request." | "You cancelled this request." |
| `declined` | Brand declined `11183:1913` | "Call request · Declined", "You declined this time." | "{name} declined this time." |
| `expired` | Closed: Brand `11183:1960`, Starter F `11182:1971` | "Call request · Closed", "Booking closed 2 hours before the call. Ask {name} for a new time." | "Booking closed 2 hours before the call. {name} didn't book." |

Closed cards strike through the date and fade the date and time. "2 hours"
appears only when the card's `closesUtc` is exactly 2 hours before
`startUtc`; otherwise the copy says "Booking closed before the call", since
JP's notice rule may differ. Any other status, a card without `startUtc`,
`starterTz` or `brandTz`, or a message without `type` `call_request`, stays a
normal bubble with the message text. JP's status edits need no theme change.

Width: the Brand's cards are 300px (Ready to book `11183:1807`); the
Starter's are 272px, as in Starter frames E `11182:1926` and F `11182:1971`
(G `11191:2163` draws no card). At 644px and below every card is 272px.

### What the Figma frames show that the card leaves out

| Figma element | Why it is left out | What would add it |
| --- | --- | --- |
| Starter "Cancel request" on the open card (E) | No card action for it; Cancel is in the row (US-004) | A `starters-call-request-cancel` message action handled in US-006 |
| "Send a new time" on the Closed (F) and declined cards | No card action; Change is in the row | A message action that opens the US-004 picker |
| Booked card "Add to calendar", "Reschedule", "Cancel" | No calendar link, no reschedule or cancel-booking flow | Booking data from US-006 and JP |
| "This time is no longer free" (slot taken, Q3) | No status or flag for it | A `slot_taken` status or flag from JP |
| "Booked call cancelled" `11191:1976` | No status after `booked` | A cancelled-after-booking status |
| "Booked call moved" `11191:1988` | The card has no previous start time | A `previousStartUtc` field |
| Join link 10 minutes before the call | A template has no clock and no link | JP editing the card with the link |
| "Card declined at booking" `11191:2028` | A booking modal, not a card | JP's booking flow (US-006 adds no booking path) |
| Call length on an open card | Figma's open card shows none | Nothing; only the booked card names it |
| Hover colours | Not in Figma | Book darkens to `#404040`; Decline fills black |

### Time and call length

- **Time:** each person sees the time in their own device timezone, labelled
  "· your time", which is accurate for both. TalkJS's `date` filter reads the
  ISO string in `startUtc` and formats it in the viewer's browser timezone; it
  ignores a timezone argument, so the card passes none. Proven on the TalkJS
  test app on 2026-12-18 with the staging check's Chrome: in Asia/Dubai both
  people saw the Thursday card at 5:00 PM (book by 3:00 PM), and the US-002
  card, whose `brandTz` is America/New_York, also showed Dubai time to the
  Brand; with `TZ=America/New_York` the Brand saw 8:00 AM (book by 6:00 AM),
  the same 13:00 UTC.
- **The Brand's timezone gap** (no source for `brandTz`; see
  [Data sources](#data-sources-the-brands-timezone-and-the-call-types)) does
  not affect the card, and US-006 does not need to pass a `viewerTz` for it.
  It still affects the picker's "Brand sees" line and how read-time reads a
  Brand's "5pm".
- **Format:** two lines, as in Figma: "Thu, 17 Dec" over
  "5:00 PM · your time". TalkJS's filter does not support the no-padding flag
  (`%-e`, `%-l` rendered as written on the test app on 2026-12-18), so the
  card builds the day and hour from `%d` and `%H` with number filters; see the
  themes README, "Date directives".
- **Book by / Closes:** `closesUtc` in the viewer's zone too, with the day
  added when it is not the call's day.
- **Call length:** fixed per call type, Free Call 30 min and Paid Call 60 min
  (`v3/free-call-settings.js`, `v3/paid-call-settings.js`, decision Q4). Only
  a booked card shows it, from `callType`; the open card says "Video call ·
  link sent when booked", as Figma does. No contract field is needed.

### Buttons

| Button | TalkJS action | Parameters |
| --- | --- | --- |
| Book this call | `starters-call-request-book` | none |
| Decline | `starters-call-request-decline` | none |

Both are message actions, shown only to the Brand on an open card, full width
and stacked as in Figma (Book filled black, Decline outlined). The controller
reads the card from the event's message with the adapter's
`fromMessageAction`, so the buttons carry no data. On the staging site
`v3/call-request-card-actions.js` registers both (US-006); anywhere else
nothing registers them and TalkJS drops the clicks silently. See
[Brand card buttons](#brand-card-buttons).

### What a theme cannot do

- **Read the clock.** A card goes grey only when JP's backend edits its
  status. An open card whose `closesUtc` has passed keeps its buttons; the
  adapter answers `not_open`. Client mode never edits a card, so on staging
  every card stays open.
- **Tell who sent the card.** The theme's message has no origin field, so a
  card forged from a browser looks real. JP's endpoints, which look up
  `request_id`, are the guard (see the contract). A card forged by the Brand
  shows Book this call and Decline to the Starter, so the card buttons
  (US-006) create the adapter with the viewer's `role`, which answers
  `not_allowed` to the Starter's click.
- **Check a timezone.** The theme cannot tell a real IANA zone from a forged
  one. It does not need to: `starterTz` and `brandTz` only take part in the
  completeness check (a card without them stays a plain bubble, as the
  adapter's `parseCard` refuses it) and never reach the date filter, so an
  invalid zone on a forged card cannot break the card's time.
- **Host files.** The Figma icons are inlined as CSS data URLs; the SVG
  sources are in `talkjs-themes/assets/call-request-card/`.
- No action menu on a card, so nobody can delete or edit the message JP's
  backend edits.

### Checking it on staging

The Figma card is on the test-mode app's default theme since 2026-12-18, so
the check also runs without `--theme`. With the clone:

```sh
node scripts/staging-messages-e2e.mjs --local-code --theme the-starters-3-0-qa --screenshot ~/.starters-staging-qa/screenshots/us-005
```

It serves this checkout's Messages code with the clone theme in the
checker's Chrome only, runs the full check, and saves one PNG of each
person's chat pane (`--screenshot-height` makes the pane taller). The
staging conversation holds one `replaced` card and one `open` card, so the
Brand's image should show the grey Replaced card and the open card with Book
this call and Decline, and the Starter's the same cards with the waiting pill.

## Brand card buttons

What happens when the Brand presses Book this call or Decline on an open call
request card (US-006). Front end only: JP's booking flow connects later
through the two browser events. The code is
[`v3/call-request-card-actions.js`](../../v3/call-request-card-actions.js);
the events and the adapter are in the
[contract](MESSAGES-CALL-REQUEST-CONTRACT.md).

| Press | What happens |
| --- | --- |
| Book this call, open card | The adapter raises `starters:call-request-book` with `requestId`, `startUtc`, `callTypes`, `conversationId`, `messageId` and `mode`. A listener that calls `preventDefault()` takes the booking over and nothing else happens. Otherwise the existing Schedule a call chooser from `v3/messages-calls.js` opens. If it cannot open (no bookable call type, or no chooser on the page), a note says "Booking couldn’t open for this Starter right now." |
| Decline, open card | A dialog asks "Decline this call request?" ("This tells the Starter this time doesn’t work for you.") with Keep it and Decline. Keep it takes the focus (the press came from inside the TalkJS frame, which would otherwise keep the keyboard), and the focus goes back to the chat when the dialog closes. Keep it, the x, the scrim and Escape close it. Decline calls `adapter.decline` once, which raises `starters:call-request-decline`. In client mode it then answers `backend_not_connected` and a note says "This goes live when the booking backend is connected."; nothing is written. In server mode it posts to JP's decline endpoint. |
| Either button, card not open | A note says "This call request is no longer open." and nothing else happens: no event, no chooser, no dialog. Not open means a status other than `open`, or `closesUtc` at or before now (the theme cannot read the clock, so a card past its close time still shows the buttons). |
| Either button, Starter | The adapter answers `not_allowed` (a card forged by a Brand shows the Brand's buttons to the Starter). Nothing shows. |
| A card the adapter cannot read | Nothing shows (the theme draws such a card as a plain bubble anyway). |
| An event with no conversation, or naming two different ones | Nothing shows and the Decline dialog does not open; the adapter answers `invalid` (`conversationId`). |

Notes sit over the chat column for 12 seconds, with an OK button. Notes and
the dialog are text only: every string is set with `textContent`, never
HTML. A second press while the first is still running does nothing.

### What loads where

`v3/messages.js` extends its existing host gate (`callRequestScriptBase`)
rather than adding a second one:

- **Staging site and localhost** (exact hosts `the-starters-3-0.webflow.io`,
  `localhost`, `127.0.0.1`), `messages.js` served from the repository's
  jsDelivr `v3/` folder or localhost: the adapter loads once for Brands and
  Starters. Starters also get the row (`messages-call-request.js`); both get
  `call-request-card-actions.js`, which carries `messages.js`'s query like the
  row files. After the inbox mounts, `messages.js` installs it with the
  inbox, the viewer's role (`brand` or `starter`), the chat container and
  the Schedule a call controller that `StartersMessagesCalls.install` already
  returned for the page (Brands; a Starter's is null).
- **Everywhere else**, thestarters.com and www.thestarters.com included, and
  any lookalike host: no file is requested, no message action is registered,
  no timer or listener is added and no global is set, for a Brand, a Starter
  or a member with no plan. `STARTERS_DEBUG` cannot change that. The card
  buttons module checks the exact hosts again in `install()`, so even a copy
  on the page registers nothing off staging.
- A file that fails to load, or an install that throws, leaves the inbox and
  the row as they were (one console warning). A stale mount never installs.

**Proof** (unit tests, the same style as the US-004 production differential),
in `v3/messages.test.js`:

- "on thestarters.com a Brand's page adds nothing: no file, listener,
  action, timer or install, even with the button code already on the page":
  for both production hosts, a Brand's, a Starter's and a no-plan run give
  equal scripts, timers, selection listeners, message actions, mounts,
  selections and errors, with `STARTERS_DEBUG` on and the adapter, row and
  card buttons globals planted, and nothing calls them.
- "thestarters.com and lookalike hosts never request the card buttons for a
  Brand, not even with STARTERS_DEBUG".
- The staging tests: a Brand loads the adapter and the card buttons, never
  the row, and installs them as a Brand with the Schedule a call controller;
  a Starter gets them as a Starter.

In `v3/call-request-card-actions.test.js`: "install refuses every host but the
staging site and localhost, and registers nothing".

### Role

The module creates the adapter with the viewer's role, so the adapter's own
role check runs first. A Starter's Book this call or Decline answers
`not_allowed`: no event, no chooser, no dialog, no note. The Starter row
module stays Starters only; the Brand never loads it (checked by the
messages tests and, with `--local-code`, by the checker's served-files
line).

### The Schedule a call chooser

Book this call opens the chooser the page already has, through the
controller `v3/messages-calls.js` returns: the Webflow modal
`popup-booking-main` with one row per bookable call type, or, with one call
type, straight into that type's booking popup. Nothing in it is restyled or
changed.

The card calls `openFor(conversationId)` with its own conversation. The
page's own Schedule a call button still calls `open()`. `openFor()` answers:

| Answer | When | What the Brand sees |
| --- | --- | --- |
| `opened` | The card's chat is the selected one and the Starter is bookable | The chooser |
| `unavailable` | The Starter takes no calls, the availability read failed, or no answer came in 10 s, for the chat's first answer or for the recheck before opening | "Booking couldn’t open for this Starter right now." |
| `other_chat` | Another chat is selected, or got selected during the wait | Nothing: the Brand has left this card's chat |
| `busy` | The chooser is already opening, from the page's own button | "Booking is already opening. Give it a moment." |

Right after a chat opens, its availability is still loading. `openFor()`
waits for that answer, so an early press opens the chooser a moment later
and no longer shows the "couldn’t open" note for a bookable Starter (JP's
review of #1236, 2026-12-22).

Before it opens, the availability is read once more. That recheck has its
own 10 s, so a hung request ends in the note instead of leaving Book dead on
every card (JP's review of #1236, 2026-12-23). What the page shows stays as it
is, a late answer is dropped, and the next press checks again. Selecting
another chat ends the wait at once; when TalkJS selects the same chat again,
`openFor()` waits for the new answer and carries on. A press still waiting
after 0.4 s shows "Checking availability…" until it ends. The page's own
Schedule a call button, which thestarters.com uses too, passes no limit and
works as before.

**The card's time is not passed.** `openFor()` takes no time, and the Free and
Paid booking controllers it starts (`v3/free-call-booking.js`,
`v3/paid-call-brand-payment.js`) pick a slot from the Starter's Nylas
scheduler themselves. Passing the card's time would change how those live
controllers book, so this story leaves it out. JP's booking flow gets the
time from the book event (`startUtc`).

How the existing chooser differs from Jerico's Figma:

| Figma | Existing chooser |
| --- | --- |
| Q4 "Choose a call" `11183:1836`: a modal headed with the agreed time ("Thu, 26 Nov · 6:00 PM, agreed with Kai"), radio options Free Call (30 min intro, Free) and Paid Call (60 min consultation, $150), and Continue | `popup-booking-main`: one row per call type with its next free slot ("Loading...", the slot, or "No available slots"). No agreed time, no radio and no Continue; pressing a row opens the Nylas scheduler (`popup-booking`), where the Brand picks any free slot |
| Q4: with one call type the step is skipped | The same: with one type the chooser goes straight to that type's scheduler |
| Q5 "Confirm your Paid Call" `11183:1861`: "60 min with Kai · Thu, 26 Nov · 6:00 PM", the saved card (VISA •••• 4242, Change), a consent line and Confirm booking; Figma marks it "the usual Paid Call step, unchanged" | Paid goes through the scheduler first, then the existing Paid Call payment step in `v3/paid-call-brand-payment.js` (its add-card dialog is `popup-stripe-card`). It is the usual Paid Call flow, as Figma says, but the time comes from the scheduler, not the card |

### Look

Jerico's Figma tokens, as the row and picker use them: black-olive `#1E211E`
text and buttons, olive `#434B43` body text and the Figma x icon
(`assets/call-request-row/x20.svg`), silver `#EEE` borders, 30 px small
buttons (the note's OK) and 46 px primary buttons (the dialog's Keep it and
Decline, 42 px on a phone). Sunny-melon `#EFFBA8` is not used: no Figma
frame highlights anything in a note or this dialog. Below 645 px the dialog
is a bottom sheet with a grabber and a dark scrim, as the picker's.

### Staging check of the buttons

```sh
node scripts/staging-messages-e2e.mjs --local-code --card-buttons
```

**The theme.** The run needs no `--theme`. Staging's `messages.js` names
`the-starters-3-0`, and on the TalkJS test-mode app staging uses that theme
is byte-identical to `main` and draws the card (re-checked 2026-12-18: e2e 3
passed with the default theme). `--theme` stays available for trying a
clone.

Read only by default. All of the full check, then on the Brand's page, after
the inbox mounts:

1. `brand: card buttons installed as a Brand`, from the module's id-free
   snapshot.
2. The checker records the two events on the page (without taking them
   over), reads the conversation's cards from the test Starter through the
   page's own TalkJS session, and lists the cards drawn in the chat. TalkJS
   scopes a theme's classes by component, so the template's `call-card`,
   `call-book` and `call-decline` are drawn as `UserMessage__call-card`,
   `UserMessage__call-book` and `UserMessage__call-decline`. The checker reads
   the page's and each frame target's DOM through DevTools (`DOM.getDocument`
   with `pierce`, so the out-of-process TalkJS frame and any shadow root are
   included), by class only, and presses a button by calling that button
   element's own `click()`. It pairs the drawn cards with
   the read ones from the newest end and checks that each drawn card has
   buttons exactly when its status is open. Without a drawn card it says how
   many cards the conversation holds, how many message rows were drawn and
   how many documents it read.
3. **e2e 3**: on a card that still shows its buttons but whose `closesUtc`
   has passed, it clicks Book this call: the not-open note shows and no
   event, chooser or dialog follows.
4. It needs an open card whose booking stays open 10 minutes or more:
   `brand: an open, bookable card from the Starter: found`, or `: not
   decided` with the card it needs. Without one, e2e 1 and 2 are not run and
   fail as not run.
5. **e2e 1**: clicks Book this call on that card: one book event with the
   card's `requestId`, a start time and call types; the module says the
   chooser opened and a booking modal is open on the page. The checker then
   closes the booking modals the way `messages-calls.js` does, without
   pressing anything inside them, and waits for their closing animation.
6. **e2e 2**, client mode only: clicks Decline, checks the dialog asked
   before any event, presses the dialog's Decline once, then checks one
   decline event for the card, `backend_not_connected` and the goes-live
   note. In server mode it stops before the confirm, since that would
   decline for real. It also stops before pressing Decline unless the
   checker's own event recorder is the only `starters:call-request-decline`
   listener on the page (read through DevTools, failing closed): a listener
   that takes the event over, such as JP's flow once it lands, could decline
   for real even in client mode. A decline taken over by a listener fails.
7. **Early Book** (JP's review of #1236): opens the chat again and holds the
   page's availability read (`profile/starter/calls/v3`, a GET) through
   DevTools, clicks Book this call, and checks that only "Checking
   availability…" shows, and no chooser. Then it lets the read through,
   checks the chooser opens, and closes it.
8. **Stuck Book** (JP's review of #1236): in the same chat it clicks Book
   this call again with the recheck's read held for good, and checks that
   Book gives up with the "couldn’t open" note. Then it lets the read
   through, checks the late answer opens nothing, clicks Book once more,
   checks the chooser opens, and closes it.

**The card it needs.** e2e 1 and 2 need one open call request card from the
test Starter in the shared test conversation, with `closesUtc` at least 10
minutes ahead. The checker never sends one. One owner-approved
`--send-test-card` run makes one (its card starts three days ahead). The
Thu 17 Dec card serves e2e 3 for as long as it stays open with its close
time passed.

It never books, pays or sends: it presses nothing inside the chooser, the
Decline confirm runs only in client mode with no other decline listener on
the page, and the requestIds it reads stay in the checker's process and are
never printed.

## PostHog events

US-007. Six events tell the team how often suggestions show and turn into
requests, and what Brands do with the card. Staging only: they live in
files `v3/messages.js` loads only on the exact staging host and localhost,
and `trackAction` refuses every other host as well.

`trackAction` reuses client mode's exact host list (`clientModeAllowed`).
When call requests go live on thestarters.com, the events stay off there
until that check is split from client mode on purpose: adding the live
host to `CLIENT_MODE_HOSTS` would also let client mode post cards as the
member there.

### The events

| Event | Fires | Properties |
| --- | --- | --- |
| `call_request_suggestion_shown` | Once when the Starter's row draws a suggested time for a conversation: the panel's own "rendered" message, or the overlay once it is built. A redraw, a new read of the same time, a panel reload or coming back to the conversation sends nothing more; another conversation or another time counts again (per page load). | `role`, `source`, `hours_until_call` |
| `call_request_suggestion_dismissed` | Once when the Starter presses the suggestion's x. | `role`, `source`, `hours_until_call` |
| `call_request_sent` | Once after the adapter reports a new request sent. A Change (a new time for an open request) is not counted, nor is a send the adapter refuses. | `role`, `call_types`, `status`, `hours_until_call`, and `source` when the picker opened from a suggestion |
| `call_request_cancelled` | Once after the adapter reports a cancel (server mode; client mode answers `backend_not_connected` and nothing is sent). | `role`, `call_types`, `status`, `hours_until_call` |
| `call_request_book_clicked` | Once per Brand press on Book this call, after the press's own work (the event, the chooser or the note). | `role`, `call_types`, `status`, `hours_until_call` |
| `call_request_decline_clicked` | Once per Brand press on Decline, on the press, before the confirm; the confirm and Keep it send nothing more. | `role`, `call_types`, `status`, `hours_until_call` |

A Starter's press on a card a Brand forged, a press the buttons ignore
(one already in flight, or Decline while its dialog is open), a card that
does not parse and an action event with no conversation send nothing.

### Properties

`trackAction` in [`v3/call-request-adapter.js`](../../v3/call-request-adapter.js)
builds the properties from `ANALYTICS_KEYS` only, and each value must be
one it may be; anything else a caller passes is dropped.

| Property | Values |
| --- | --- |
| `role` | `starter` or `brand` |
| `call_types` | The call types the card or request offers: `["free"]`, `["paid"]` or `["free", "paid"]` |
| `status` | The card's or request's status when the action happened: one of the card statuses. An open card whose booking has closed counts as `expired`. |
| `source` | Where the suggested time came from: `ai` (read-time) or `text` (the text match after read-time did not read the chat) |
| `hours_until_call` | Whole hours from now to the call's start, rounded; 0 when the start has passed, capped at a year and a day |

`utils/posthog-track.js` adds `platform` (`v3` on staging). Never sent:
names, emails, member, conversation, request or message ids, message text,
timezones, start times or times of day.

The PostHog SDK still adds its own `$` properties to every capture, these
included, the same as for the page's `$pageview`: `$current_url` keeps the
page's query, so on a `/messages?with=<member id>` or
`?conversation=<id>` deep link that id reaches PostHog with these events
too, unless the site's PostHog setup strips the query. Changing that is a
site-wide PostHog setting, outside these six events.

Each event goes after the action's own work, inside a try/catch. A
tracker that is missing or throws changes nothing about the action; the
row and the buttons then warn `tracking failed` on the staging console
only when `trackAction` itself throws.

Staging's PostHog posts to `https://ph.thestarters.com`, the real project,
so events from people using staging are real analytics data (PostHog's own
`$host` tells them apart). An event's timestamp plus `hours_until_call`
gives the call's start to within an hour.

### Staging check

Every signed-in `/messages` page the staging checker opens, in every mode,
wraps `window.posthog.capture` before any page script runs. Captures whose
name starts `call_request_` are kept in the page as their name, their
sorted property keys and the sorted keys whose value is not one it may be
(checked in the page; the value itself is never kept), and are not
forwarded, so a check run never reaches PostHog. Every other capture goes
through unchanged. The checks print names and keys only:

| Run | Check |
| --- | --- |
| `--call-request-row` | `starter: one call_request_suggestion_shown recorded for the suggestion, allowed keys and values only` (after the 6 s quiet wait, nothing else recorded on the Starter's page); with Request sent instead, `starter: no call_request_* event recorded while the row shows Request sent` |
| `--send-suggested-request` (owner's go only) | `starter: exactly one call_request_sent recorded for the send, allowed keys and values only` (US-007 e2e 1) |
| `--card-buttons` | `brand: one call_request_book_clicked recorded per Book this call press, allowed keys and values only` (presses as the buttons count them) and `brand: one call_request_decline_clicked recorded on the Decline press, before the confirm, allowed keys and values only` (read while the dialog asks, and again after the confirm); nothing but those two events on the Brand's page |

"Allowed keys" means exactly the keys that event carries in these runs,
plus `platform`, and nothing outside `ANALYTICS_KEYS`. "Allowed values"
means each value is one the Properties table above allows, with `role`
the side that sends the event (`starter` for the row's four, `brand` for
the two presses), `platform` exactly `v3`, `call_types` one of the three
lists in that order, and `hours_until_call` a whole number from 0 to 8784
(`CALL_REQUEST_EVENT_ROLES`, `CALL_REQUEST_EVENT_VALUES` and
`CALL_REQUEST_MAX_HOURS` in the checker; a unit test fails when they drift
from the adapter). A recorder that is not on `window.posthog.capture` (no
PostHog on the page) fails the check.

Unit tests: `node --test v3/call-request-adapter.test.js
v3/messages-call-request.test.js v3/call-request-card-actions.test.js`
(the allowlist, each event once with its properties, and US-007 e2e 2: with
the tracker missing or throwing, the send still goes through the adapter and
the row shows Request sent), and `node --test
scripts/staging-messages-e2e.test.mjs` (the recorder, with the real
`utils/posthog-track.js`, and the checks).

## Staging proof and hand-off to JP

Filled in by US-008.
