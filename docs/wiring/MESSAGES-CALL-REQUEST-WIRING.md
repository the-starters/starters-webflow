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
  tested (US-002), but `/messages` does not load the adapter yet.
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
reads, stores, or handles a password.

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

### Output and exit codes

Each check prints exactly `PASS <check>` or `FAIL <check>: <short reason>`,
then one `SUMMARY <n> passed, <m> failed` line. `--sign-in` also prints one
line per role saying which account to sign in with.

| Exit code | Meaning |
| --- | --- |
| `0` | Every check passed. |
| `1` | A check failed. |
| `2` | Setup missing: no saved session, a session folder inside git, Chrome, or a bad argument. |

Every printed name and reason first has every sensitive value the script holds
replaced (member ids and conversation ids, raw and URL-encoded), then goes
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
- Type into the TalkJS composer or send a message, DM, or notification.
- Open any host other than `the-starters-3-0.webflow.io`, or touch production.
- Create Memberstack accounts.

### What it can change on staging

A run does what a member visit does. Each test member's saved Memberstack
session is used, it gets a TalkJS session token from Xano, and TalkJS marks the
open conversation read for them. Without `STAGING_MESSAGES_CONVERSATION_ID`,
the `?with=` link can make Xano provision the two-person conversation between
the two test members the first time. No message is sent.

### Staging loads `@latest`

On 2026-12-14 the staging `/messages` page loaded
`starters-webflow@latest/v3/messages.js?v=1.59.732` and
`starters-webflow@latest/v3/messages-calls.js`. The team assumed staging reads
`@main` (see [Sync Safety](../../README.md#sync-safety)). Until that embed
changes, a merge to `main` does not reach staging `/messages`. It needs a
semver tag and an `@latest` purge first.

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
- **TalkJS:** a browser-sent message may carry custom data while browser
  conversation synchronization is off. The evidence is in
  [Can the browser post the card?](MESSAGES-CALL-REQUEST-CONTRACT.md#can-the-browser-post-the-card)
  and the live send below is the proof.
- **Tests:** `node --test v3/call-request-adapter.test.js`. They cover server
  mode against a stubbed endpoint, the book and decline events, client mode
  with a stand-in TalkJS session, the mode switch, input checks and error
  reasons, with no network.

### Live send check (owner go needed)

This is US-002 e2e test 1: a card sent in client mode shows for both people.
It sends one real message in the staging TalkJS app, in the conversation
between the test Starter and the test Brand, and TalkJS may email the test
Brand about it. Client mode cannot edit or delete it afterwards. Run it only
with the owner's go.

1. Make the adapter loadable. Either push the branch and use the commit's
   jsDelivr URL below, or copy the file
   (`pbcopy < v3/call-request-adapter.js`) and paste it into the console
   first, then drop the loader part of the call.
2. In a Chrome window signed in as the test Starter, open
   `https://the-starters-3-0.webflow.io/messages?conversation=<conversation id>`
   and wait for the chat to load.
3. In the DevTools console, run this one call, with `<commit>` set:

   ```js
   await (async () => {
     if (!window.StartersCallRequestAdapter) {
       await new Promise((resolve, reject) => {
         const script = document.createElement('script')
         script.src = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@<commit>/v3/call-request-adapter.js'
         script.onload = resolve
         script.onerror = reject
         document.head.appendChild(script)
       })
     }
     const start = new Date(Date.now() + 3 * 24 * 3600 * 1000)
     start.setUTCMinutes(0, 0, 0)
     return StartersCallRequestAdapter.create({ mode: 'client', role: 'starter' }).send({
       conversationId: new URLSearchParams(location.search).get('conversation'),
       startUtc: start.toISOString(),
       starterTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
       brandTz: 'America/New_York',
       callTypes: ['free'],
     })
   })()
   ```

   It passes when it returns `ok: true` with `request.type` `call_request` and
   `request.status` `open`, and a "Call request" message shows in the chat.
4. In a second Chrome profile signed in as the test Brand, open the same URL.
   The message shows there too. Load the adapter the same way, then run:

   ```js
   await StartersCallRequestAdapter.create({ role: 'brand' })
     .listCards({ conversationId: new URLSearchParams(location.search).get('conversation') })
   ```

   It passes when `cards[0]` has the same `requestId`, `type`
   `call_request` and `status` `open`. Run the same `listCards` call in the
   Starter's window: same answer.
5. Record the result in the [Verification log](#verification-log), with no
   ids or message text.

If step 3 answers `no_session`, the chat had not finished loading; wait and
run it again. If TalkJS refuses the message, or the Brand's `listCards` finds
it without the card, client mode needs the staging-only Xano fallback the
contract describes.

## Xano endpoint: agreed call time

Filled in by US-003.

## Starter action row and time picker

Filled in by US-004.

## Call request card

Filled in by US-005 and US-006.

## PostHog events

Filled in by US-007.

## Staging proof and hand-off to JP

Filled in by US-008.
