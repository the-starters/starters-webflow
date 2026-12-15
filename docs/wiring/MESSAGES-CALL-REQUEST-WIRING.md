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
  tested (US-002), but `/messages` does not load the adapter yet. Client mode
  is proven live: `--send-test-card` sent one card on 2026-12-15 and both roles
  read it back with `call_request` custom data (22 of 22).
- The Xano endpoint that reads the agreed call time exists on staging
  (US-003) and passes live: 25 of 26 test chats, median 1.6 s, and the
  `--read-time` check (21 of 21). No page calls it yet; see
  [Xano endpoint: agreed call time](#xano-endpoint-agreed-call-time).
- Staging `/messages` loads the Messages scripts from `main` since
  2026-12-15; thestarters.com still loads releases (see
  [How staging loads Messages](#how-staging-loads-messages)).
  Nothing else in this guide is built or installed in Webflow yet.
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
owner's go (see [Live send check](#live-send-check-owner-go-needed)), and
`--seed-thursday-5pm`, which sends the two owner-approved chat messages once
(see [Thursday 5pm live scenario](#thursday-5pm-live-scenario-owner-approved-once)).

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

The browser checks read the page through a test-only probe. Before `/messages`
loads, the script installs it with `Page.addScriptToEvaluateOnNewDocument`. It
waits for the page to assign `window.StartersTalkJsSessionOwner`, then wraps
`openSession`, `authorizeConversation`, the session's `createInbox`, and the
inbox's `mount` and `select`, and listens to `inbox.onConversationSelected`. It
records results on a non-enumerable `window.__startersMessagesE2E`. Every
wrapper returns the original result and rethrows the original error. It never
patches TalkJS internals and only runs in the top frame of the staging origin.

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
  two exceptions are `--send-test-card`, which sends exactly one call request
  card through the adapter, and `--seed-thursday-5pm`, which sends the two
  owner-approved chat messages; neither uses the composer.
- Open any host other than `the-starters-3-0.webflow.io`, or touch production.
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

### How staging loads Messages

Since 2026-12-15 the Webflow "Messages" page head picks the jsDelivr ref by
host. A small inline script writes the two Messages script tags:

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

- **Staging** (`*.webflow.io`) loads `starters-webflow@main/v3/messages-calls.js`
  and `@main/v3/messages.js?v=1.59.732`. A merge to `main` reaches staging
  `/messages` without a release.
- **Live** (thestarters.com, with or without `www`) loads the same `@latest`
  files as before. The switch was published to the staging address only, so
  the live page still has the old static `@latest` tags. The next live publish,
  by anyone, carries the switch there, and it loads the same `@latest` files.
- **Purge after a merge.** jsDelivr caches `@main`. After merging Messages
  changes to `main`, purge each changed file so staging picks it up, for
  example
  `https://purge.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/messages.js`.
  Then rerun the staging check.
- **Rollback.** The HQ operator keeps a copy of the head code from before the
  switch (`messages-head-before-staging-switch-2026-12-15.html`). Paste it
  back into the Messages page head and publish to staging.
- **New files on Messages.** A later story that loads another file on
  `/messages` (the adapter, for example) adds it to the switch, so staging
  and live load it from the same ref as the rest.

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

## Hand-off contract and adapter

JP builds the booking backend against
[MESSAGES-CALL-REQUEST-CONTRACT.md](MESSAGES-CALL-REQUEST-CONTRACT.md): the
card's TalkJS custom data, the six endpoints, the error reasons the page shows,
and the book and decline browser events. Every call request write the front
end makes goes through
[`v3/call-request-adapter.js`](../../v3/call-request-adapter.js).

- **Status:** built and unit tested. Not loaded by `/messages` yet; US-004 (the
  Starter row) and US-006 (the card buttons) load it. JP's endpoints do not
  exist yet, so the adapter is in client mode. No card has been sent live.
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
  endpoint, median 1.6 s. No page calls it yet; US-004 does.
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

Filled in by US-004.

## Call request card

Filled in by US-005 and US-006.

## PostHog events

Filled in by US-007.

## Staging proof and hand-off to JP

Filled in by US-008.
