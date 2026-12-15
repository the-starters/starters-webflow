# Messages Call Request Wiring

The call request front end for `/messages`. The AI reads the chat for the
agreed call time, the Starter sends it as a call request card, and the card
shows each person the right buttons. JP builds the booking backend and wires it
to this front end.

The page itself is [`v3/messages.js`](../../v3/messages.js), with the shared
TalkJS session owner in [`v3/talkjs-auth-session.js`](../../v3/talkjs-auth-session.js).

## Status

- The staging check below exists and runs. Nothing else in this guide is built
  or installed in Webflow yet.
- The signed-in part of the check cannot run until the test credentials are in
  HQ secrets (see [Credentials](#credentials)).
- Sections marked "Filled in by" are placeholders for later stories.

## Staging check

[`scripts/staging-messages-e2e.mjs`](../../scripts/staging-messages-e2e.mjs)
signs in the Memberstack test Starter and test Brand on staging, opens the same
two-person conversation in `/messages` for each, and prints one line per check.
Run it before and after every change to `/messages`.

It is a Node script with no dependencies. It drives system Google Chrome over
the Chrome DevTools Protocol, headless, with a throwaway profile that it
deletes on exit. It only ever opens `https://the-starters-3-0.webflow.io` and
refuses any other host.

### Run it

From the repository root:

```sh
# Full check (needs the four credential env vars)
hq secrets exec --company the-starters \
  --only STAGING_STARTER_EMAIL,STAGING_STARTER_PASSWORD,STAGING_BRAND_EMAIL,STAGING_BRAND_PASSWORD \
  -- node scripts/staging-messages-e2e.mjs
node --env-file=../staging-qa/.env scripts/staging-messages-e2e.mjs

# Canary only: one GET of /messages, no browser, no credentials
node scripts/staging-messages-e2e.mjs --canary-only

# Smoke: proves the browser driver works on this machine, logged out
node scripts/staging-messages-e2e.mjs --smoke

# Unit tests for the script's helpers and in-page probe
node --test scripts/staging-messages-e2e.test.mjs
```

### Environment

| Variable | Use |
| --- | --- |
| `STAGING_STARTER_EMAIL`, `STAGING_STARTER_PASSWORD` | The Memberstack test Starter. |
| `STAGING_BRAND_EMAIL`, `STAGING_BRAND_PASSWORD` | The Memberstack test Brand. |
| `STAGING_MESSAGES_CONVERSATION_ID` | Optional. Both roles open `/messages?conversation=<id>`. When unset, each role opens `/messages?with=<the other role's member id>`, read at run time and kept in memory only. |
| `CHROME_PATH` | Optional. Overrides `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. |

### Credentials

The four credential values are not in HQ secrets yet (checked 2026-12-14). Add
them to the-starters' HQ secrets, or to `../staging-qa/.env` outside git. Never
commit them or paste them into chat.

The route guard only lets `talent` and `brand-paid` members into `/messages`.
The test Starter needs a Talent plan and the test Brand a paid Brand plan.

### Checks

A full run goes in this order: setup, canary, Chrome, sign both roles in (each
in its own browser context), Starter `/messages`, Brand `/messages`, then the
cross-role check. Each wait is about 30 s. The whole run stops after 6 minutes.

| Check | Passes when |
| --- | --- |
| `setup: starter sign-in env vars`, `setup: brand sign-in env vars` | Both env vars for that role are set. A failure names only the missing variables. |
| `setup: Starter and Brand are different accounts` | The two emails differ. Printed only when both are set. |
| `setup: STAGING_MESSAGES_CONVERSATION_ID` | The id has a valid TalkJS shape. Printed only when the variable is set. |
| `setup: Chrome found` | The Chrome binary exists and is executable. |
| `canary: GET /messages returns 200` | A plain GET (redirects not followed, like `curl -sS`) returns 200. |
| `canary: /messages has no "Page not found"` | The HTML does not contain that text. |
| `canary: /messages has no "Application error"` | The HTML does not contain that text. |
| `setup: Chrome started with DevTools` | Headless Chrome started and the DevTools connection opened. |
| `<role>: signed in` | `$memberstackDom.loginMemberEmailPassword` did not throw on `/login`, and then `getCurrentMember()` returns a member. A thrown error fails with Memberstack's short error code only. |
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
| (none) | The full check above. | All of the above. |
| `--canary-only` | One GET of `/messages`. No credentials, no browser. For HQ's regression watch. | The three `canary:` checks. |
| `--smoke` | Opens `/messages` logged out in Chrome with the probe installed. | `setup: Chrome found`, `setup: Chrome started with DevTools`, `smoke: logged-out /messages lands on /login`, `smoke: login next points back to /messages`, `smoke: test probe installs in the page`. |

### Output and exit codes

Each check prints exactly `PASS <check>` or `FAIL <check>: <short reason>`,
then one `SUMMARY <n> passed, <m> failed` line.

| Exit code | Meaning |
| --- | --- |
| `0` | Every check passed. |
| `1` | A check failed. |
| `2` | Setup missing: credentials, Chrome, or a bad argument. |

Every printed name and reason first has every sensitive value the script holds
replaced (emails, passwords, member ids, conversation ids, raw and
URL-encoded), then goes through a regex pass for member ids, emails, JWTs and
long token-like strings. An unexpected crash prints one redacted
`FAIL run: <reason>` line instead of Node's stack trace, closes Chrome and
deletes the profile.

### What it never does

- Print member ids, emails, passwords, tokens, conversation ids, page console
  text, network bodies, or message text.
- Put credentials into page source. They reach the page only as
  `Runtime.callFunctionOn` arguments, and only on the staging origin.
- Type into the TalkJS composer or send a message, DM, or notification.
- Open any host other than `the-starters-3-0.webflow.io`, or touch production.
- Create Memberstack accounts.

### What it can change on staging

A run does what a member visit does. Each test member signs in to Memberstack,
gets a TalkJS session token from Xano, and TalkJS marks the open conversation
read for them. Without `STAGING_MESSAGES_CONVERSATION_ID`, the `?with=` link can
make Xano provision the two-person conversation between the two test members
the first time. No message is sent.

### Staging loads `@latest`

On 2026-12-14 the staging `/messages` page loaded
`starters-webflow@latest/v3/messages.js?v=1.59.732` and
`starters-webflow@latest/v3/messages-calls.js`. The team assumed staging reads
`@main` (see [Sync Safety](../../README.md#sync-safety)). Until that embed
changes, a merge to `main` does not reach staging `/messages`. It needs a
semver tag and an `@latest` purge first.

### Verification log

| Date | Run | Result |
| --- | --- | --- |
| 2026-12-14 | `--canary-only` | 3 passed, exit 0. |
| 2026-12-14 | `--smoke` | 5 passed, exit 0. |
| 2026-12-14 | Full, no credentials | Two setup failures naming only the env vars, exit 2. |
| 2026-12-14 | Full, through `hq secrets exec --only ...` | Did not start: `Secret not found` for `STAGING_STARTER_EMAIL`. |
| 2026-12-14 | `curl -sS .../messages` | 200, no "Page not found", no "Application error", `talkjs-container` present. |

## Hand-off contract and adapter

Filled in by US-002.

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
