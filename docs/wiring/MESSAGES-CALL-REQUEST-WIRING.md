# Messages Call Request Wiring

The call request front end for `/messages`. The AI reads the chat for the
agreed call time, the Starter sends it as a call request card, and the card
shows each person the right buttons. JP builds the booking backend and wires
it to this front end.

This first part is the setup guide for JP: what runs where, the Webflow tags,
the read-time endpoint, the TalkJS theme, the adapter and how to switch it to
server mode, JP's open items, testing on staging, and the production
checklist. The sections from [Staging check](#staging-check) down keep the
full detail and the verification log for each story, through
[PostHog events](#posthog-events) (US-007).

Read with it:

- [MESSAGES-CALL-REQUEST-CONTRACT.md](MESSAGES-CALL-REQUEST-CONTRACT.md): the
  card's custom data, the six endpoints JP builds, the error reasons and the
  browser events. This is the contract JP builds against.
- [MESSAGES-CALL-REQUEST-XANO.md](MESSAGES-CALL-REQUEST-XANO.md): the Xano side
  of the AI time reader (where it lives, the lock, cache, cap, kill switch).
- [`v3/call-request-ai-contract.md`](../../v3/call-request-ai-contract.md):
  the read-time request and response.

## Status on 2026-12-30

- US-001 to US-007 are built, merged to `main` and running on staging: the
  staging check, the adapter, the AI time reading, the Starter's row, the card
  in the theme with every state JP's backend sets, the Brand's card buttons and
  Join, the PostHog events, and the 24-hour booking notice.
- The adapter is in server mode since 2026-12-29: staging writes through JP's
  endpoints, for test members only. JP tested them signed in on 2026-12-28 and
  2026-12-29, and asked for [the switch](#switching-to-server-mode).
- Server mode also saves the timezone, asks `check` before booking, books the
  card's exact time, opens Join with the backend's link, and offers only the
  Starter's open times in the picker. See
  [What server mode adds](#what-server-mode-adds).
- The page is ready for thestarters.com behind JP's switch, which is off. Once
  this code is released, the live Messages page asks the switch once per visit
  and does nothing else while the answer is not on. See
  [The live switch](#the-live-switch).
- Planned with JP: page changes ready by 2027-01-14, a staff test on the live
  site on 2027-01-16. The live TalkJS theme is a separate go and must be live
  before that test (see the [Production checklist](#production-checklist)).

## Where the code is

| What | File |
| --- | --- |
| Page loader, JP's switch, the host gate, the theme name | [`v3/messages.js`](../../v3/messages.js) (`askCallRequestStatus`, `CALL_REQUEST_HOSTS`, `callRequestScriptBase`, `TALKJS_THEME`) |
| Mode switch, endpoints, events, reason texts | [`v3/call-request-adapter.js`](../../v3/call-request-adapter.js) (`CALL_REQUEST_MODE`, `XANO_API_BASE`, `ENDPOINTS`, `EVENTS`, `REASONS`) |
| Starter's row, picker, read-time caller | [`v3/messages-call-request.js`](../../v3/messages-call-request.js) |
| Brand's Book this call and Decline (US-006, PR #1236) | [`v3/call-request-card-actions.js`](../../v3/call-request-card-actions.js) |
| PostHog events (US-007, PR #1237) | `trackAction` and `ANALYTICS_KEYS` in the adapter, sent through [`utils/posthog-track.js`](../../utils/posthog-track.js) |
| Existing Schedule a call chooser | [`v3/messages-calls.js`](../../v3/messages-calls.js) |
| The card | [`talkjs-themes/the-starters-3-0/UserMessage.template`](../../talkjs-themes/the-starters-3-0/UserMessage.template) |
| TalkJS session and app choice | [`v3/talkjs-auth-session.js`](../../v3/talkjs-auth-session.js) |
| Staging checker | [`scripts/staging-messages-e2e.mjs`](../../scripts/staging-messages-e2e.mjs) |

Unit tests: `node --test v3/*.test.js utils/*.test.js` from the repository
root.

## What runs where

| | Staging, `the-starters-3-0.webflow.io` | Live, `thestarters.com` and `www.thestarters.com` |
| --- | --- | --- |
| Messages files | `starters-webflow@main`, with a new `s=<Date.now()>` marker on every load | `starters-webflow@latest` (the newest release tag, `v1.59.792` on 2026-12-22), no marker |
| JP's switch | Asked first; on for test members | Asked first; off until JP turns it on |
| Call request files | Loaded by `messages.js` when the switch is on: the adapter and the row for a Starter; the adapter and the card buttons for a Brand or a Starter | The same, when the switch is on |
| Members | Memberstack test mode (`mem_sb_` ids) | Production members |
| TalkJS app | Test-mode app `tsvaeCVc` | Live app `LmYV8DIA` |
| Theme `the-starters-3-0` | Draws the call request card | No card. Untouched. |
| read-time endpoint (the AI) | Answers test members from the staging origin | Never called; the text match makes the suggestion. It would refuse with 403. |
| Adapter mode | Server: JP's endpoints write the cards | The same, when the switch is on |

`v3/talkjs-auth-session.js` picks the TalkJS environment from the host:
`the-starters-3-0.webflow.io` is test, thestarters.com and
hirethestarters.com (with or without `www`) are production. It refuses a
member whose environment does not match (a test member on the live site, or
the reverse).

### The live switch

JP decides who has call requests, in Xano, with no page release. The switch has
four positions: off, staff, pilot (a small group of Starters) and on.

Each time `/messages` opens for a Brand or a Starter, `messages.js` asks once,
as that member, before any call request file loads:
`POST api:tCpV3oqd/talkjs/call-request/status/v3` (shape in the
[contract](MESSAGES-CALL-REQUEST-CONTRACT.md#status-the-switch)). The inbox never waits for
the answer.

| Answer | What the page does |
| --- | --- |
| `enabled` is not `true`, an error, no sign-in, or no answer in 8 s | Loads nothing and shows nothing |
| `can_send` is not `true` | No Send, no Change, no suggestion, no first-time tip. A Starter's open request keeps Cancel, a booked call still shows, and the card's own buttons (Book, Decline, Join) work. |
| `save_timezone` is not `true` | `member/set_timezone/v3` is not called |

The answer holds until the page is opened again. A page that is open when JP
turns the switch off keeps its buttons; JP's endpoints refuse them. In the staff
position a Starter on the list gets `not_allowed` for a Brand who is not on it,
and sees the normal text for it.

On the live hosts the AI never reads a chat: `AI_HOSTS` in
`v3/messages-call-request.js` holds staging and localhost only.

### The host gate

Before it asks, the page host must be exactly `thestarters.com`,
`www.thestarters.com`, `the-starters-3-0.webflow.io`, `localhost` or
`127.0.0.1`, compared after lower-casing. The lists are exact, and
`window.STARTERS_DEBUG` cannot widen them:

| File | Constant | Live hosts in it | What it stops |
| --- | --- | --- | --- |
| `v3/messages.js` | `CALL_REQUEST_HOSTS` | Yes | Asking the switch and requesting any call request file |
| `v3/messages-call-request.js` | `HOSTS` | Yes | Installing the row |
| `v3/messages-call-request.js` | `AI_HOSTS` | No | Asking the AI |
| `v3/call-request-card-actions.js` | `HOSTS` | Yes | Registering the card's message actions |
| `v3/call-request-adapter.js` | `ANALYTICS_HOSTS` | Yes | Sending a PostHog event |
| `v3/call-request-adapter.js` | `CLIENT_MODE_HOSTS` | No, and it must stay so | Client mode posting a card |

The team cuts releases from `main` often, so anything merged reaches
`@latest`, and thestarters.com, soon after. JP's switch keeps the feature off
whatever is released. `v3/messages.test.js` proves that with the switch off, a
Brand's and a Starter's page on thestarters.com asks once and otherwise loads,
registers and selects the same as a page without call requests.

The Webflow switch below uses a looser rule, any `*.webflow.io` host, to pick
`@main`. Another `webflow.io` host would get `@main` code but no call request
files.

### `@main` and `@latest`

- **Staging follows `main`.** After a merge, purge each changed file on
  jsDelivr, for example
  `https://purge.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/call-request-adapter.js`,
  then rerun the staging check. The `s=<Date.now()>` marker on the page tags
  keeps browsers off their 7-day cached copies, and `messages.js` passes its
  own query on to the call request files so they stay fresh too. Details:
  [How staging loads Messages](#how-staging-loads-messages).
- **Live follows release tags.** A new tag reaches thestarters.com through
  `@latest`. Browsers keep `@latest` files for up to 7 days; the `?v=` value
  on the live `messages.js` tag is what makes returning browsers fetch again.

## Webflow script tags

Server mode needs no Webflow change. Everything below is on the Messages page
today.

### What the Messages page loads

Read from `https://the-starters-3-0.webflow.io/messages` with `curl` on
2026-12-21. In page order, the tags this feature depends on:

| # | Tag | Used for |
| --- | --- | --- |
| 1 | `<script src="https://static.memberstack.com/scripts/v2/memberstack.js" data-memberstack-app="…"></script>` | The member and their plan |
| 2 | `<script defer src="https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/utils/posthog-track.js"></script>` | The tracker US-007 sends events through |
| 3 | An inline embed that defines `window.getXanoAuthToken` and `window.xanoAuthFetch` | The Xano bearer for read-time, the call settings reads and JP's endpoints |
| 4 | The Messages switch, an inline script in the page head (below) | `messages-calls.js`, then `messages.js` |

Not confirmed: which of tags 1 to 3 come from the site-wide custom code and
which from the Messages page's own settings.

The page also needs `#talkjs-container` (Webflow class
`messages-app_container`, 45rem high) and the booking modals the Schedule a
call chooser uses: `popup-booking-main`, `popup-booking` and
`popup-stripe-card`.

### The Messages switch

Exactly as the staging page serves it:

```html
<script>
  (function () {
    var staging = /\.webflow\.io$/.test(window.location.hostname);
    var base = 'https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@' + (staging ? 'main' : 'latest');
    var fresh = staging ? 's=' + Date.now() : '';
    document.write('<script defer src="' + base + '/v3/messages-calls.js' + (fresh ? '?' + fresh : '') + '"><\/script>');
    document.write('<script defer src="' + base + '/v3/messages.js?v=1.59.732' + (fresh ? '&' + fresh : '') + '"><\/script>');
  })();
</script>
```

What it writes:

| Host | First tag | Second tag |
| --- | --- | --- |
| Staging (`*.webflow.io`) | `https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/messages-calls.js?s=<Date.now()>` | `https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@main/v3/messages.js?v=1.59.732&s=<Date.now()>` |
| thestarters.com, www.thestarters.com | `https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/messages-calls.js` | `https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/messages.js?v=1.59.732` |

`messages-calls.js` must come first. Both tags are `defer`, so they run in
page order, and `messages.js` installs the Schedule a call chooser from
`messages-calls.js` when the inbox mounts.

The live page carries the same switch (read with `curl` on 2026-12-21), so
it writes the same `@latest` tags it had before.

### What `messages.js` loads itself

| File | Who gets it |
| --- | --- |
| `https://cdn.talkjs.com/talk.js` | Every member |
| `https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@latest/v3/talkjs-auth-session.js?v=1.59.732` | Every member. Always `@latest`, on staging too. |
| `<folder>/call-request-adapter.js<query>` | When JP's switch is on: Starters and Brands |
| `<folder>/messages-call-request.js<query>` | When JP's switch is on: Starters only |
| `<folder>/call-request-card-actions.js<query>` | When JP's switch is on: Starters and Brands |

`<folder>` is the folder `messages.js` was served from: jsDelivr
`gh/the-starters/starters-webflow@<ref>/v3/` (staging serves `@main`, the live
site `@latest`), or the page's own server on localhost. `<query>` is `messages.js`'s own query
(`?v=1.59.732&s=<time>` on staging) when it is at most 128 characters of
letters, digits and `. _ ~ = & -`; otherwise the files load with no query. A
file that fails or takes more than 15 seconds only logs a staging console
warning. The inbox works as before.

**A new browser file for JP.** If JP's booking step needs its own file on
`/messages`, load it from `messages.js` the same way (same folder, same
query, same switch) so it follows `@main` on staging with no Webflow
change. Only a file the page head itself must load goes into the switch.

## Read-time endpoint (US-003)

The AI reads the agreed call time on the server. The OpenAI key is only in
Xano. This endpoint is ours, separate from JP's booking group; JP does not
need to change it, but it is part of the production checklist.

| | |
| --- | --- |
| URL | `POST https://x08a-5ko8-jj1r.n7c.xano.io/api:2PphXxRT/talkjs/call-request/read-time/v3` |
| Xano | Workspace 2, branch `v1`, API group "Call Request AI (staging)" (id 424), endpoint id 12634, `auth = user_v3`. JP's "Scheduling Calls In-App" group (id 11) is untouched. |
| Auth | `Authorization: Bearer <token>`, the member's Xano bearer from `window.getXanoAuthToken`. On a 401 the caller gets a fresh bearer and tries once more. |
| Caller | The Starter's row only. The endpoint reads the caller as the Starter and the other participant as the Brand; a Brand never calls it. |

Request body:

```json
{
  "conversation_id": "<the open TalkJS conversation id>",
  "starter_tz": "Asia/Manila",
  "brand_tz": "America/New_York"
}
```

`conversation_id` must match `^[A-Za-z0-9_:.|~-]{1,1024}$`. Both timezones
must be IANA names Xano knows. Today the row sends the Starter's own timezone
as `brand_tz` (see [JP's open items](#jps-open-items)).

Response (200):

```json
{
  "status": "agreed",
  "start_utc": "2026-12-17T09:00:00.000Z",
  "timezone": "Asia/Manila",
  "quote": "Thursday 5pm works for me",
  "reason": "The Brand accepted the Starter's Thursday 5pm.",
  "cached": false
}
```

- `status` is `agreed`, `proposed` or `none`. `start_utc` is `null` for
  `none`.
- When the AI did not read the chat, `status` is `none` and `reason` is a
  code: `cap_reached`, `ai_unavailable`, `switched_off`, `ai_error`,
  `ai_refused` or `ai_bad_answer`. None of these is cached. On any of them,
  and on any network or HTTP failure, the row falls back to a text match on
  the last 6 chat messages.

**Errors.** 400: a bad `conversation_id` or timezone. 401: no bearer, or it
expired. 403: not a test member, not the staging origin, or the conversation
is missing, does not have exactly two participants, does not include the
caller, or the other participant is not a test member. Every one of these is
the same 403, so the answer never shows whether a conversation exists. 500:
the TalkJS test configuration is missing, or TalkJS did not return the
messages. Use the HTTP status, never the message text.

**What it reads.** The newest 50 messages from the TalkJS **test** app,
keeping at most 12 chat messages. Call request cards (`custom.type` or
`custom.kind` `call_request`) and empty messages are skipped. The prompt
labels the people "Starter" and "Brand" and sends each message's text with
its local send time. The model is GPT-6 Luna on the OpenAI Responses API,
reasoning effort low, `store: false`, 30 second timeout.

**Cache.** One answer per conversation and newest kept chat message, in the
`call_time_read` table (id 1412). A second call with no new chat message
answers with `cached: true` and no OpenAI call. A new call request card does
not count as a new message. The cache ignores timezones and the clock: a
saved answer stays until the next message, even after the agreed time has
passed.

**Cost.** About $0.0001 a read. Xano stops calling OpenAI after 2,000 reads
in a UTC day (failed and eval reads count) and answers `cap_reached`. The
OpenAI project behind the key has a $25 monthly budget, set by the owner on
2026-12-15. At the cap, 2,000 reads a day is about $6 a month.

**Switches.** Set the Xano environment variable `CALL_REQUEST_AI_OFF` to `1`
to switch the endpoint off (`none` / `switched_off`, no TalkJS read, no
OpenAI call). Delete `OPENAI_API_KEY` to stop only the spending
(`ai_unavailable`).

**When the row calls it.** On opening a conversation whose loaded messages
talk about a day or time (usually answered from the cache), then only after a
new chat message that passes the loose time check, or within 3 messages
after a read that found a time. One read at a time per conversation. The
browser gives up after 20 seconds. Details:
[When read-time runs](#when-read-time-runs).

Measured on staging: 25 of 26 test chats right through the endpoint, median
1.6 seconds.

## TalkJS theme

| | |
| --- | --- |
| Theme | `the-starters-3-0` (set in `v3/messages.js` as `TALKJS_THEME`), base `default_v7` |
| Version | The files in `talkjs-themes/the-starters-3-0/` on `main`, from PR #1231 (merge `00912636`). The test app got them from repo commit `c79e3fb3`, whose theme folder is identical to `main` and to `feature/messages-call-request`. A TalkJS theme has no version number of its own. |
| Test-mode app (staging) | `tsvaeCVc`. Has the card since 2026-12-18. |
| Live app (thestarters.com) | `LmYV8DIA`. Untouched, no card. |
| Profile modal theme | `the-starters-3-0-profile` has no card. On `/hire/<slug>` a call request shows as plain text. |

**How it was promoted (2026-12-18, owner's go).** Backups first: a full
snapshot of all 13 test-app themes, and a durable copy in HQ. The new card
went to a clone, `the-starters-3-0-qa`, for screenshots and owner approval.
Then `talkjs-themes/tools/promote-to-real.mjs --themes the-starters-3-0
--confirm` ran against the **test** app with `TALKJS_TARGET=test`. It
changed `UserMessage.template` (the card) and `MessageField.template` (the
test app's copy was behind; this brought the message box auto-grow the live
app already had). The tool proved every other theme byte-identical
afterwards. The record is in HQ:
`companies/the-starters/projects/messages-call-request/talkjs-theme-backup-plan.md`.
Not confirmed for this guide: that the test app still matches `main`. It
matched on 2026-12-18 and was not re-read.

**Rollback (test app).** Re-push the pre-change snapshot for that one
theme:

```sh
# test target only: TALKJS_TARGET=test, TALKJS_TEST_APP_ID=tsvaeCVc and the
# test app's sk_test_ key in TALKJS_SECRET_KEY, injected, never typed
node talkjs-themes/tools/restore.mjs the-starters-3-0 --snapshot <pre-promote snapshot> --confirm
```

The pre-change snapshot is
`full-themes-backup-2026-12-18T14-38-24-test-app-pre-promote.json`, kept on
the HQ operator's Mac in `repos/private/.scratch/talkjs-chat-theme-test-app/`.
The durable copy is
`companies/the-starters/projects/messages-call-request/talkjs-theme-backups/full-themes-backup-2026-12-18T13-39-57-test-app.json`
in HQ. Reverting PR #1231 puts the repository files back. A rollback changes
how messages look, never what they hold.

**Rules.**

- Do not edit `the-starters-3-0` in the TalkJS dashboard. The next push
  overwrites dashboard edits with no warning
  ([talkjs-themes README](../../talkjs-themes/README.md#rules)).
- The live TalkJS app stays untouched until the production rollout. Only the
  test app's key is used for this project.
- Card status edits need no theme change. JP's backend edits `status` and the
  booking fields, and the theme draws the new state.
- **The states of 2026-12-24** (slot taken, waiting for confirmation, Join,
  moved, cancelled after booking) are in the repository but not on the test
  app yet. Until they are pushed there, with the owner's go, staging draws
  `slot_taken` and `call_cancelled` as a plain message.
- A theme cannot read the clock. An open card whose `closesUtc` has passed
  keeps its buttons until JP's backend edits it; the adapter answers
  `not_open` meanwhile.

## Adapter and server mode

Every call request write the front end makes goes through
`v3/call-request-adapter.js`. One constant decides where the writes go:

```js
// The single switch between staging client mode and JP's endpoints.
const CALL_REQUEST_MODE = 'server'
```

| Action | Who | Client mode | Server mode (today) |
| --- | --- | --- | --- |
| `send` | Starter | Posts an open card as the Starter through TalkJS, `closesUtc` = start minus 24 hours. Staging hosts only. | `POST talkjs/call-request/send/v3` |
| `change` | Starter | Answers `backend_not_connected`, writes nothing | `POST talkjs/call-request/change/v3` |
| `cancel` | Starter | Answers `backend_not_connected`, writes nothing | `POST talkjs/call-request/cancel/v3` |
| `decline` | Brand | Raises the decline event, then answers `backend_not_connected` | Raises the decline event, then `POST talkjs/call-request/decline/v3` unless a listener took it |
| `book` | Brand | Raises the book event. Calls no endpoint. | The same |
| `check` | Either | Answers `backend_not_connected` | `POST talkjs/call-request/check/v3` |
| `saveTimezone` | Either | Answers `backend_not_connected` | `POST member/set_timezone/v3` |
| `listCards` | Either | Reads the cards in the latest 30 messages through TalkJS | The same |

In server mode the endpoints are `XANO_API_BASE` +
`/talkjs/call-request/<action>/v3` (`/member/set_timezone/v3` for the
timezone), with `XANO_API_BASE` =
`https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd` (the TalkJS API group that
holds `talkjs/user-token/v3` and `talkjs/conversation/v3`). Each call is a
JSON `POST` with the member's Xano bearer, a 15 second timeout, and one retry
with a fresh bearer on 401. Request and response shapes:
[Endpoints JP built](MESSAGES-CALL-REQUEST-CONTRACT.md#endpoints-jp-built).

### What server mode adds

None of this runs in client mode: no request, and the page looks as it did
before the switch.

| What | When | How |
| --- | --- | --- |
| Save the timezone | Each time `/messages` opens, for a Brand or a Starter | `saveTimezone()` sends the browser's own zone. Nothing waits for it, and a failure shows nothing. |
| Ask before booking | The Brand presses Book this call | `check()` first. A time that is taken, already booked or closed shows a note and opens nothing. The card itself is edited by JP's backend. |
| Book the exact time | `check` says the card is open | The site's own booking window opens with one time in it, already picked: the start time the backend holds, never the one in the card, which anyone in the chat can forge. Only the call types in `services` are offered; the end comes from each one's `duration`. Details, payment and the booking request (`brand/booking/request/v3`) are the existing ones. |
| Refresh the card | The booking window shows its success step | `check()` once, so the card shows Booked at once. |
| Open the call | Either person presses Join, from 10 minutes before the call | `check()` answers the call's link and the page opens it: any `https` address, never the link in the card. See [Brand card buttons](#brand-card-buttons). |
| Offer open times | The Starter opens the picker, or changes the date in it | The time field becomes a list of the Starter's open times that day, 24 hours or more ahead, from `scheduler/get_availability/v3` (which a Starter may read for their own calendar). With a Free Call and a Paid Call, the longer one's times count, as in `send`. When they cannot be read, the plain time field stays and `send` still refuses a bad time. |

The exact time goes through `openFor(conversationId, { startUtc, services,
onBooked })` in `v3/messages-calls.js`. The page's own Schedule a call button
never passes one, so it is unchanged. The booking files
(`free-call-booking.js`, `paid-call-brand-payment.js`) are unchanged too: they
already take a calendar with given times.

### Browser events

The Brand's two card buttons raise one event each on `window`. There are
only these two. There is no "sent" or "cancelled" browser event: the
Starter's send, change and cancel go straight to JP's endpoints through the
adapter in server mode. PostHog gets `call_request_sent` and
`call_request_cancelled` events for them; see
[PostHog events](#posthog-events).

| Event | Raised by | Raised when |
| --- | --- | --- |
| `starters:call-request-book` | `adapter.book()` | The Brand presses Book this call on an open card |
| `starters:call-request-decline` | `adapter.decline()` | The Brand confirms Decline in the dialog on an open card |

Both are cancelable `CustomEvent`s with a frozen `detail`:

| Key | Value |
| --- | --- |
| `requestId` | The card's `requestId` |
| `conversationId` | The TalkJS conversation id |
| `messageId` | The card's TalkJS message id, or `''` |
| `startUtc`, `closesUtc` | ISO 8601 UTC |
| `starterTz`, `brandTz` | IANA timezones |
| `callTypes` | Array, for example `["free", "paid"]` |
| `mode` | `client` or `server` |

Neither event fires for a card that is not open (any other status, or
`closesUtc` at or before now), for a Starter (`not_allowed`), or for an event
that names no conversation or two different ones (`invalid`).

**What `preventDefault()` means.**

- **Book.** A listener that calls `event.preventDefault()` takes the booking
  over. `adapter.book()` answers `handled: true`, and the card buttons do
  nothing else: the Schedule a call chooser stays shut and no note shows.
  JP's flow then shows its own booking step. When no listener takes it, the
  existing chooser from `v3/messages-calls.js` opens, and the Brand books the
  usual way. In client mode the chooser does not get the card's time; the
  Brand picks a slot from the Starter's scheduler. In server mode it opens
  for the card's exact time only. JP's flow gets the time from `detail.startUtc`.
- **Decline.** A listener that calls `event.preventDefault()` takes the
  decline over, and the adapter calls no endpoint. Without a listener, server
  mode posts to JP's `decline` endpoint. JP needs a decline listener only to
  run something before or in place of that endpoint.

The listener must be on the `/messages` page and registered before the
Brand presses a button:

```js
window.addEventListener('starters:call-request-book', (event) => {
  event.preventDefault() // JP's flow takes the booking; the chooser stays shut
  const { requestId, conversationId, startUtc, callTypes } = event.detail
  // open JP's booking step for this request
})
```

### What the page shows

The page shows the adapter's `message` for a reason. The texts live in
`REASONS` in the adapter.

| Reason | HTTP | Text |
| --- | --- | --- |
| `calendar_clash` | 400 | That time clashes with your calendar. Pick another time. |
| `too_soon` | 400 | That time is too soon. Pick a later time. |
| `not_open` | 400 | This call request is no longer open. |
| `calendar_not_connected` | 400 | Connect your calendar before you send a call request. (The row shows a "Connect a calendar to send call requests." strip with a Connect calendar link instead.) |
| `no_call_types` | 400 | Turn on a Free Call or a Paid Call before you send a call request. |
| `not_allowed` | 403 | You can’t do that with this call request. (The card buttons show nothing for it.) |
| `not_found` | 404 | This call request could not be found. |
| `invalid` | 400 | Something in this call request isn’t right. Pick the time again. (The card buttons show nothing for it.) |
| `auth` | (adapter) | Your session has ended. Refresh the page and try again. |
| `unavailable` | (adapter) | Something went wrong. Try again in a moment. |
| `backend_not_connected` | (adapter, client mode) | This goes live when the booking backend is connected. |
| `client_mode_not_allowed` | (adapter) | Call requests aren’t available on this page yet. |
| `no_session` | (adapter, client mode) | The chat isn’t ready yet. Try again in a moment. |

JP's endpoints put the reason in the Xano error's `message`, with 400, 403,
404 or 500. `calendar_clash` also covers a time outside the Starter's posted
hours or off the booking slots' grid. Without a known reason the adapter
reads the status: 400 and 422 are `invalid`, 401 `auth`,
403 `not_allowed`, 404 `not_found`, 409 `not_open`, anything else
`unavailable`.

The card buttons add their own notes:

| When | Note or dialog |
| --- | --- |
| Book or Decline on a card that is not open | "This call request is no longer open." Nothing else happens. |
| Book, no listener took it, and it still waits for the Starter's availability after 0.4 s | "Checking availability…", without an OK button, until the wait ends |
| Book, no listener took it, and the chooser cannot open: no bookable call type, no chooser on the page, or no availability answer in 10 s | "Booking couldn’t open for this Starter right now." |
| Book while the page's own Schedule a call is already opening | "Booking is already opening. Give it a moment." |
| Server mode: Book on a card whose time was taken | "This time is no longer free." |
| Server mode: Book on a card that is already booked | "This call is already booked." |
| Decline pressed | Dialog "Decline this call request?", "This tells the Starter this time doesn’t work for you.", with Keep it and Decline |
| Join, more than 10 minutes before the call | "Join opens 10 minutes before the call." |
| Join on a call that is not confirmed, or that the backend has no `https` link for | "The call link isn’t available right now." |
| Join, and the backend does not know the call, or does not answer | The reason's text in the table above, for example "This call request could not be found." |
| Client mode: Join, from 10 minutes before the call | "This goes live when the booking backend is connected." |
| Join, and the browser blocked the new tab | "Your browser blocked the call. Allow pop-ups, then press Join again." |

The other notes show for 12 seconds near the top of the chat, with an OK button. In
the Starter's picker, the line "Booking closes 24 hours before the call." shows
only in client mode, where the page sets that rule (`CLIENT_CLOSE_HOURS` in the
adapter).

### What JP built on the server

In Xano since 2026-12-24 (API group `api:tCpV3oqd`), for test members on the
staging site only. JP tested it with a signed-in Starter and Brand on 2026-12-28
and 2026-12-29: every endpoint with its refusals, a Free Call booked, accepted
and cancelled, and Join for both people. A ticked box is one JP reported; the
others JP has not mentioned. The details are in the
[contract](MESSAGES-CALL-REQUEST-CONTRACT.md#endpoints-jp-built):

- [ ] A table that keeps both people, the conversation, the card's TalkJS
      message id, status, times, timezones and call types.
- [x] `send`, `change`, `cancel` and `decline` for the browser, each
      answering `200` with `{ "request": <CallRequest> }` in the contract's
      shape. The adapter refuses a response without a valid `request_id`,
      status, both times, both timezones and `call_types`.
- [x] `check`, for both people: brings the card up to date with its booking,
      and tells the Brand whether an open card's time is still free. It
      replaces the `booked` endpoint; the server finds the booking itself.
- [x] `member/set_timezone/v3`: saves the browser's timezone after sign-in.
- [x] A job that closes old requests every 2 minutes. On since 2026-12-28.
- [ ] Every endpoint finds the member from the bearer (the browser never
      sends a member id) and checks the caller is one of the conversation's
      two participants with the right role, as `talkjs/conversation/v3` does.
- [ ] `send` checks a calendar is connected and a call type is on, applies
      JP's notice rule (`too_soon`, and `closesUtc`), checks the time is one
      of the Starter's bookable slots (`calendar_clash`), marks any
      open request in the conversation `replaced` and edits its card, then
      posts the new card as the Starter. At most one open request per
      conversation.
- [ ] Every status change edits the card in TalkJS in the same call, before
      answering: `PUT /v1/{appId}/conversations/{conversationId}/messages/{messageId}`
      with `{ "text", "custom" }`, sending the whole custom object each time.
      New cards: `POST /v1/{appId}/conversations/{conversationId}/messages`
      with `[{ "text", "sender": "<Starter's member id>", "type": "UserMessage", "custom" }]`.
      The TalkJS secret key stays in Xano.
- [ ] An endpoint that meets an open request whose `closes_utc` has passed
      expires it first, then answers `not_open`.
- [ ] Never trust card fields from a browser. Act only on `request_id`
      looked up in the table (see the requestId check under
      [JP's open items](#jps-open-items)).

### Switching to server mode

Done on staging on 2026-12-29, after JP's go. To go back, set
`CALL_REQUEST_MODE` to `'client'` and follow steps 4 to 6 again. Cards sent
before the switch have ids JP's backend does not know, so their buttons answer
"This call request could not be found."

What to expect from the backend (JP, 2026-12-29 and 2026-12-30):

- After an accept, the Meet link takes 1 to 2 minutes to be saved. Until then
  `check` has no link and Join says "The call link isn’t available right now."
- After an accept, a move or a cancel, the card changes by itself in about 1 to 3
  minutes. Pressing Join always asks first.
- On `/hire` pages the staging scheduling adapter blocks these routes. The call
  request files load only on `/messages`, so nothing here is affected.

The steps, for the record:

1. JP's `send`, `change`, `cancel` and `decline` exist on Xano and accept
   staging test members from `https://the-starters-3-0.webflow.io`.
2. Try them before flipping the switch. On staging `/messages`, signed in as
   the test Starter, the page has `window.StartersCallRequestAdapter`. In the
   console:
   `await StartersCallRequestAdapter.create({ mode: 'server', role: 'starter' }).send({ conversationId, startUtc, starterTz, brandTz, callTypes: ['free'] })`
   calls JP's `send` and returns `{ ok, mode, request }` or
   `{ ok: false, reason, message }`. The `mode` option is for tests and
   console checks only.
3. In `v3/call-request-adapter.js` change `CALL_REQUEST_MODE` from `'client'`
   to `'server'`. If the endpoints are not in the `api:tCpV3oqd` group,
   change `XANO_API_BASE` in the same file. Nothing else in the front end
   changes.
4. Run `node --test v3/call-request-adapter.test.js`, then the full unit
   suite. The adapter test fails if the adapter and the contract disagree on
   an endpoint, event, reason or card field.
5. Before merging, run the branch on staging with the checker's
   `--local-code` (see [Testing on staging](#testing-on-staging)). It serves
   the checkout's Messages files in the checker's own Chrome only.
6. Merge to `main`, purge `v3/call-request-adapter.js` on jsDelivr `@main`,
   and rerun the staging checks. Staging now writes through JP's endpoints.
7. A release tag carries the change to `@latest`. The staging gate still
   keeps it off thestarters.com until the production checklist is done.

## JP's open items

Updated on 2026-12-29 with JP's messages of 2026-12-28 and 2026-12-29.

- [x] **Test it with a signed-in member**, then tell us staging can switch to
      server mode. Done; JP asked for the switch on 2026-12-29.
- [x] **Switch on the job that closes old cards** (task 1229). On since
      2026-12-28, every 2 minutes.
- [ ] **Not tested by anyone yet:** a Paid Call booked from the card, and a
      time that was taken in the meantime (`slot_taken`).
- [ ] **The 403 on `scheduler/get_availability/v3`**, "Provider configuration
      contract does not match the canonical service", is for `jp-dionisio`
      (Starter 643), not JP Staging Test as this list said before. JP's logs
      name that Starter for all 66 of them on 2026-12-24. Its Free Call still
      points to an old Sandbox calendar. JP reconnects it only if we keep
      testing with it; see
      [Which staging Starter](#which-staging-starter).
- [x] **Who builds the booking step.** We did, on 2026-12-24, behind the
      switch. Before it: Book must book the card's exact start
      time. Today it opens the usual chooser, where the Brand can pick any
      time, and a booking at another time leaves the card open.
- [x] **The picker's times.** Built on 2026-12-24, behind the switch. `send` refuses a time that is not one of the
      Starter's booking slots. The picker lets the Starter type any time. It
      needs the slots from an endpoint.
- [x] **Does the Starter get told when a time is taken?** Through the card
      only (JP, 2026-12-24): the same card becomes `slot_taken` for both
      people, with no extra message and no email. The Starter's card says
      "This time is no longer free" and "Send {name} a new time.", so the
      Brand's "We let {name} know" is true.
- [x] **Are booked calls always on Google Meet?** Today they are, but the
      backend does not promise it (JP, 2026-12-24). Join opens any `https`
      link the backend gives.
- [ ] **requestId belongs to conversationId.** Any participant can send a
      message with any custom data from their browser, and the theme cannot
      tell JP's cards from forged ones. The front end only checks that the
      TalkJS event names one conversation. Each endpoint must load the row by
      `request_id`, refuse when its conversation is not the `conversation_id`
      sent (`not_found`), and check the caller against that row.

**Where the Brand's timezone comes from: the Brand's browser, saved at
sign-in. Decided by JP on 2026-12-22.** JP's `member/set_timezone/v3` exists
since 2026-12-24; the page calls it in server mode. No other stored source holds a
Brand's timezone (checked on 2026-12-15: `user_v3`, `brands_v3`, the legacy
`brands` table, the booking tables, the Brand's Memberstack fields and TalkJS
user data). It affects:

- **The card's text**, the plain fallback TalkJS uses in notifications,
  emails and the inbox preview. Client mode writes the time in `brandTz`,
  then in the Starter's zone when they differ; in server mode JP's backend
  writes the text. The drawn card is not affected: each person sees their
  own device time.
- **The picker**: the "`<Brand>` sees 9:00 AM in New York" line.
- **The text match**: a Brand's "5pm" is read on the Brand's saved clock, from
  `talkjs/call-request/brand-timezone/v3` (since 2026-12-30). With no saved
  zone the row suggests no time.
- **read-time** (staging only): the row sends the Starter's zone as
  `brand_tz`, so the AI reads a Brand's "5pm" with no zone named in the
  Starter's zone.

For the picker's line, a zone the row did not ask for or does not know falls
back to the zone read-time says the time was meant in, then the open card's
`brandTz`, then the Starter's own (no line). In server mode JP's `send` uses the saved zone, then the one the row sends, then the
Starter's. A card keeps the zone it was sent with. Details:
[Data sources](#data-sources-the-brands-timezone-and-the-call-types).

## Testing on staging

`scripts/staging-messages-e2e.mjs` opens `/messages` as the test Starter and
the test Brand in headless Chrome and prints one `PASS` or `FAIL` line per
check. It only opens `https://the-starters-3-0.webflow.io`, never handles a
password, and prints no ids, emails, tokens or message text. Full reference:
[Staging check](#staging-check).

### First-time setup

1. Node 22 or later (the script uses Node's built-in `WebSocket`; no
   `npm install`) and Google Chrome. `CHROME_PATH` overrides the default
   `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
2. Save a session per role, by hand, once:
   `node scripts/staging-messages-e2e.mjs --sign-in`. A Chrome window opens
   on staging `/login` for the Starter, then the Brand. Sign in through
   Memberstack as usual. Use a **Talent** Starter and a **paid Brand that has
   finished its brand profile**; any other account fails. The sign-in
   details are not in the repository; ask the owner.
3. Sessions are kept in `~/.starters-staging-qa/messages-sessions/<role>`
   (mode `0700`; `STAGING_SESSION_DIR` overrides it). The script refuses a
   folder inside a git work tree. When a session expires, run
   `--sign-in <role>` again. To switch a role to another account:
   `--forget-sessions <role>`, then `--sign-in <role>`.
4. Check it works: `--canary-only`, then a full run with no flags.

Both roles open `/messages?with=<the other member>` unless
`STAGING_MESSAGES_CONVERSATION_ID` is set. The first `?with=` visit can make
Xano provision the two-person conversation.

### Checker modes

| Mode | What it does | Sends a message? |
| --- | --- | --- |
| (none) | Canary, both roles signed in, inbox mounted, the shared conversation authorized and selected | No. TalkJS marks the conversation read. |
| `--canary-only` | One GET of `/messages`: 200, no "Page not found", no "Application error" | No |
| `--smoke` | Logged-out `/messages` lands on `/login` | No |
| `--sign-in [starter\|brand]`, `--forget-sessions [starter\|brand]` | Save or delete a role's session | No |
| `--read-time` | Full run, then read-time twice for the shared conversation (second answer cached) and once for a made-up id (403) | No. May make one OpenAI call and add one `call_time_read` row. |
| `--call-request-row` | Full run, then the Starter's row: the one state the conversation's cards call for, the picker, one read-time call on open; and no row and no read-time call for the Brand | No. One read-time call. |
| `--card-buttons` | Full run, then on the Brand's page: Book this call on a closed card (note only); on an open card, Book (event fires, chooser opens and is closed untouched) and Decline with its confirm (client mode only) | No. Never books, pays or declines for real. |
| `--local-code` | With the full run, `--call-request-row`, `--send-suggested-request` or `--card-buttons`: serves this checkout's five Messages files in the checker's own Chrome only | No |
| `--theme <name>`, `--screenshot <dir>`, `--screenshot-height <px>` | Visual checks with a clone theme and PNGs of each chat pane, saved outside git | No |
| `--send-test-card` | **Owner's go only.** Full run, then sends one open card as the test Starter through a client-mode adapter, read back by both roles | Yes, one card |
| `--send-suggested-request` | **Owner's go only.** `--call-request-row`, then sends the suggested time once through the picker's own Send | Yes, one card |
| `--seed-thursday-5pm` | **Owner-approved once, already used on 2026-12-15.** Sends two chat messages. A second run refuses (`already_seeded`). | Yes, two messages |

The send modes put real messages in the staging test conversation. TalkJS may
email or notify the test members, and client mode cannot edit or delete a
card afterwards. Run them only with the owner's go.

Every signed-in page the checker opens records `call_request_*` PostHog
captures in the page and never forwards them, so a check run sends nothing
to PostHog. `--call-request-row`, `--send-suggested-request` and
`--card-buttons` check those captures; see
[PostHog events](#posthog-events).

Until #1236 merges, the card buttons exist only in this branch, so
`--card-buttons` needs `--local-code`.

**After the switch to server mode:**

- `--send-test-card` still creates its own adapter with `mode: 'client'`, so
  it keeps testing client mode.
- `--send-suggested-request` sends through the page's adapter, so in server
  mode it calls JP's `send`. Not confirmed: its read-back checks against a
  card JP's backend posted.
- `--card-buttons` stops before the Decline confirm in server mode, and
  before pressing Decline at all when any other `starters:call-request-decline`
  listener is on the page. Its Book check expects the chooser to open, so a
  book listener that calls `preventDefault()` makes that line fail. Not
  confirmed: how the check should read a Book that JP's flow takes over; it
  needs a change when JP's listener lands.

### Proving Book this call

Book this call opens the chooser only for a Starter the chooser can book.
To prove Book end to end (the `--card-buttons` e2e 1 lines), the staging
Starter in the checker's session needs:

- a published profile (the chooser resolves the Starter's `/hire/<slug>`),
- a test calendar connected,
- at least one call type (Free Call or Paid Call) switched on and bookable,

and the shared conversation needs an open card from that Starter whose
booking closes at least 10 minutes ahead. The checker never sends one; one
owner-approved `--send-test-card` run makes one (it starts three days ahead).

#### Which staging Starter

Use the staging Starter "JP Staging Test" (`/hire/jp-s-1468`). Its Free and
Paid Call are both bookable on staging (checked on 2026-12-25), and JP saw its
availability answer 200 on 2026-12-23. Point the checker at it with
`--forget-sessions starter` and `--sign-in starter`. Before the first run,
check with JP that no other test is using it. It needs its own chat with the
test Brand and an open card there.

The other two do not qualify: the checker's first test Starter has no
published profile, and `jp-dionisio` (Starter 643) has only a Free Call on,
whose availability answers 403 until JP reconnects its calendar.

**The runs of 2026-12-22 to 2026-12-24 were almost certainly signed in as
`jp-dionisio`**, not as JP Staging Test, although the notes said otherwise.
The chat showed that Starter as "JP, JP the Freelancer". The run of 2026-12-24
read only a Free Call for it, which fits `jp-dionisio` and not JP Staging Test.
JP's logs also show no availability request for JP Staging Test that day. Not
confirmed from the saved sign-in itself.

What those runs proved still holds: Book opened the chooser, also when pressed
while the chat's availability was still loading. The results are in the
[Verification log](#verification-log).

The Brand side needs the existing test Brand: a paid Brand with a finished
brand profile.

## Production checklist

The live start is without the AI (JP, 2026-12-30), so the three items marked
"AI" wait until the AI follows. Order: the page files first, then the theme,
then JP's switch.

- [ ] **AI: privacy review.** Before the AI reads live chats. What leaves
      the site: the last 12 chat messages of both people, labelled
      "Starter" and "Brand" with their local send times, go to OpenAI with
      `store: false`. What Xano keeps in `call_time_read`: the conversation
      id, the newest message id, the status, start time and timezone, the
      AI's short quote from the chat, its reason, the model, latency and
      token counts. Covers the privacy policy and OpenAI as a data processor.
- [ ] **AI: user notice.** What Starters and Brands are told about the AI reading
      chat times. Today no screen says it: the row labels a suggestion "From
      the chat", and the first-time tip says "Agreed on a time in the chat?
      Send it here and the brand can book it from the chat." Brands are told
      nothing, though their messages are read too. The owner decides the
      wording and where it shows.
- [x] **Booking notice rule (JP).** The 24-hour rule is in `send` and
      `change`: it sets `closesUtc` and `too_soon`.
- [ ] **AI: cost cap and the read-time endpoint.** Confirm the numbers for production volume: the $25 a
      month budget on the OpenAI project whose key Xano holds, and the Xano
      cap of 2,000 OpenAI reads a UTC day (`call_request/read_time_core`).
      Keep the `CALL_REQUEST_AI_OFF` kill switch. The endpoint is locked to
      Memberstack test members, the staging origin and the TalkJS test app.
      Production needs a version that serves production members on
      thestarters.com and reads the live TalkJS app, the row's
      `READ_TIME_URL` (in `v3/messages-call-request.js`) pointing at it, and
      the live hosts in `AI_HOSTS`. Not
      confirmed: which Xano environment variables hold the live TalkJS app id
      and secret.
- [x] **JP's backend for the live site.** Ready, with its switch off (JP,
      2026-12-30).
- [x] **The page.** Asks JP's switch, allows the live hosts, leaves the AI out
      there and sends its events there. `CLIENT_MODE_HOSTS` stays as it is:
      client mode must never post on the live site.
- [x] **The Brand's timezone in the suggestion.** A Brand's "5pm" is read on the
      Brand's saved clock. With no saved zone, or a message that names another
      clock ("5pm EST"), the row suggests no time and the Starter picks it. Many
      Brands have no saved zone at first: it is saved when they open Messages
      with the feature on. See [The suggestion](#the-suggestion).
- [ ] **Theme to the live TalkJS app** (`LmYV8DIA`), after the page files and
      before anyone sends a live card, the staff test included: until then a card
      is plain "Call request" text with no buttons. It is live for all members at
      once, so it gets its own go. Snapshot first, then
      `node talkjs-themes/tools/promote-to-real.mjs` (dry run, read the diff),
      then `--confirm`, with the live key from `staging-qa/.env`
      ([Promotion](../../talkjs-themes/README.md#promotion-step-6-the-live-cutover)).
      Decide whether the profile modal theme needs the card too; the tool
      warns when one of the pair is promoted alone.
- [ ] **Page address in PostHog.** The PostHog SDK's `$current_url` keeps a
      `/messages?with=` or `?conversation=` id unless the site's PostHog setup
      strips the query. The call request events now run on the live site, so
      decide whether that is fine. See [PostHog events](#posthog-events).
- [ ] **Release.** The repository's sequence for an `@latest` page: merge to
      `main`, tag a semver release, purge jsDelivr `@latest` for the changed
      files, verify the served bytes
      ([Sync Safety](../../README.md#sync-safety)). Also bump `?v=` on the
      live `messages.js` tag in the Messages switch so browsers drop their
      7-day copies. The same README prefers a pinned tag for production in an
      env-switch loader, with the previous tag as the rollback; the Messages
      switch still uses `@latest`. Decide whether to pin it for this rollout.
- [ ] **Rollback plan.** First JP's switch to off, which needs no release. Then
      which tag to go back to, how to restore the live theme from the promotion's pre-PUT
      snapshot
      ([Restore](../../talkjs-themes/README.md#restore)), and the read-time
      kill switch.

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
inbox's `mount` and `select`, and listens to `inbox.onConversationSelected`. The
page selects a linked conversation before the mount, so the probe keeps each
inbox's `select` and counts it once that inbox mounts in `#talkjs-container`. It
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
  now carries the same switch: `curl` of `https://www.thestarters.com/messages`
  on 2026-12-21 showed the same inline script as staging, and on that host it
  writes those same `@latest` URLs. Not confirmed: when it was published, or
  by whom.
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
    each merge even when `messages.js` was fresh. This is on `main` since
    PR #1221.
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
after, whatever staging loads. Anything new for call requests stays behind
[JP's switch](#the-live-switch). Code that writes as a member without JP's
backend (client mode) must keep itself off thestarters.com: gate it on
exact hosts, as the adapter's `clientModeAllowed` does
(`the-starters-3-0.webflow.io`, `localhost`, `127.0.0.1`), never on a pattern,
and never let `window.STARTERS_DEBUG` unlock it.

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

24-hour booking notice, 2026-12-22 (branch
`feature/messages-call-request-24h-notice`, `--local-code`, JP's bookable
staging Starter; nothing booked, paid, sent or declined):

| Run | Result |
| --- | --- |
| A throwaway copy of the checker with one more Starter step (not in the repository) | On the staging page, with a stand-in chat session so no card could be posted: a start 23.9 hours away answered `too_soon`, one 24.1 hours away was accepted with `closesUtc` 24 hours before it. The row's Change opened the real picker, which said "Booking closes 24 hours before the call." |
| `--local-code --card-buttons` | 29 passed, 1 failed: the known `not decided`, because this chat has no closed card. The same as before the change. |

The card design with the new "Closed" text, and the states in "What each
person sees", went onto the TalkJS test app's `the-starters-3-0` on 2026-12-24.
TalkJS drew all 17 states for both people, from look-alike cards added to the
card data in the checker's own Chrome only: nothing was sent and no card was
edited. No real card has these states until the backend sets them. After the
page code was merged too, Join worked on staging for both people: a note when
early, one new tab 5 minutes before the call.
`talkjs-themes/tools/call-card.test.mjs` checks the "Closed" rule on every day
of a year.

Server mode with stand-in replies, 2026-12-24. A throwaway copy of the checker
served this code with the switch on, in its own Chrome only, on the staging
page. Chrome answered the call request, timezone and booking endpoints itself,
so none of them got a request and nothing was sent or booked. The booking
window was the real one:

| What | Result |
| --- | --- |
| Opening Messages, Brand and Starter | One timezone save each |
| Book this call on the open card | One `check`, then the booking window with the card's time alone, already picked |
| Through to the end with a Free Call | The booking request held the card's exact start, 30 minutes, and the Free Call's config; the success step showed; one more `check` followed |
| The Starter's picker | With stand-in open times: a list with the request's time picked, and "You have no open times that day. Pick another date." on a Sunday. With the real read, which answers 403 for this Starter: the plain time field |

Not checked: JP's endpoints themselves, and a Paid Call on staging (this
Starter has only a Free Call on). Unit tests cover Paid.

Join through the backend, 2026-12-25. On a local page with the real adapter
and card buttons, the card in a frame from another origin, and stand-in
`check` answers, Chrome opened the tab on the press, then sent it to the
backend's link and not the forged one on the card. For a call the backend did
not know, the tab closed and the note showed. Not checked: on staging, where
Join needs server mode and a booked card.

The conversation that never opened, and the slow first suggestion, 2026-12-28.
On 2026-12-24 the full check failed four times with `brand: shared conversation
selected: inbox.select() ran but the inbox reported no selected conversation`,
and one run showed the first suggestion after 5.5 s. TalkJS's own scripts show
a weak spot that fits both. `inbox.mount()` resolves on the first line the
TalkJS frame runs, before the frame is connected to the page. A `select()` in
that gap makes TalkJS drop the half-loaded frame and load a new one, and the
row's panel goes with it. `messages.js` called `select()` right after Xano
authorized the link, which on staging takes 0.7 to 1.0 s (25 requests), so most
opened links hit the gap.

`messages.js` now selects the linked conversation before the mount, and waits
at most 2.5 s for Xano to authorize it. See `createDeepLinkOpener` for the slow
answer and for the one repeat when TalkJS reports no open conversation.

On a local page in Chrome, with the real `talk.js`, the real `messages.js` and a
stand-in frame that connects 1.2 s after its first line:

| Authorization | Before | After |
| --- | --- | --- |
| 0.4 s | The frame loaded twice: the most recent conversation, then the linked one | The frame loaded once, on the linked conversation |
| 3.5 s | One load, then a switch in place | The same, with the inbox shown up to 2.5 s later |

Not checked: signed in on staging. The missing report could not be reproduced,
so this removes its likely cause and adds the repeat; it does not prove the
cause. `--call-request-row` measures the suggestion's time.

The switch to server mode, 2026-12-29. JP ran the real `/messages` page signed
in, with the adapter in server mode in one browser only: open times, send,
change and cancel as the Starter; Book for the requested time only, and Decline,
as the Brand; one Free Call booked, accepted and cancelled; Join refused early,
opened in its window (with a simulated clock) and refused after the cancel.
Not checked: our own signed-in run after the merge, a Paid Call from the card,
and a time taken in the meantime.

The live switch, 2026-12-30. Real Chrome on a page it took for
`https://www.thestarters.com/messages`, with every address mapped to a throwaway
server on the same computer, this code, and stand-ins for TalkJS, Memberstack and
Xano:

| Switch | Member | What the page asked and showed |
| --- | --- | --- |
| Off, or a 500 | Starter, Brand | One `status` call and nothing else: no file, row, panel, card button or event |
| On | Starter, a time in the chat | The three files from `@latest` with the page tag's query, one timezone save, no read-time call; the row suggested the time from the text match, and `call_request_suggestion_shown` said `text` |
| On | Brand | The adapter and the card buttons, one timezone save |
| `can_send` and `save_timezone` false | Starter with an open request | Request sent with Cancel and no Change; no timezone save |
| `can_send` and `save_timezone` false | Starter with only chat | No row and no panel |
| On, same page as staging | Starter, a time in the chat | The files from `@main`, and read-time asked |

Not checked: signed in on staging against JP's real `status` answer, and anything
on the live site itself.

## Hand-off contract and adapter

JP builds the booking backend against
[MESSAGES-CALL-REQUEST-CONTRACT.md](MESSAGES-CALL-REQUEST-CONTRACT.md): the
card's TalkJS custom data, the six endpoints, the error reasons the page shows,
and the book and decline browser events. Every call request write the front
end makes goes through
[`v3/call-request-adapter.js`](../../v3/call-request-adapter.js).

- **Status:** built and unit tested. Since US-004, `/messages` loads it for
  Starters on the staging site (with the row); since US-006 also for Brands,
  with the [card buttons](#brand-card-buttons). In server mode since
  2026-12-29.
  One test card was sent live by `--send-test-card` (below).
- **Mode:** `CALL_REQUEST_MODE` at the top of the adapter is the only switch.
  `'client'` posts an open card as the Starter through the TalkJS session, on
  the staging site and localhost only, and writes nothing else. `'server'`
  calls JP's endpoints, and is the mode since 2026-12-29; see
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
- **Behind JP's switch.** The row loads only when the switch says on for the
  member (below).

### What loads where

- [`v3/messages.js`](../../v3/messages.js) decides, after the Memberstack
  lookup: only a **Starter** (the `talent` plan family) on
  [the gate's hosts](#the-host-gate), for whom
  [JP's switch](#the-live-switch) is on, gets the row. For everyone else, Brands
  included and every other host, `messages.js` requests no row file. (A Brand
  gets the adapter and the card buttons; see
  [Brand card buttons](#brand-card-buttons).)
- It loads `v3/call-request-adapter.js` and `v3/messages-call-request.js` from
  the folder `messages.js` itself was served from, read from its own
  `document.currentScript.src` while it runs: jsDelivr
  `gh/the-starters/starters-webflow@<ref>/v3/` (staging serves `@main`, the
  live site `@latest`), or the page's own server on localhost. Any other source
  loads nothing. No Webflow change is needed.
- Both files carry `messages.js`'s own query string (on staging
  `?v=1.59.732&s=<time>`, with the page load's refresh marker), so a new value
  on the page tag refreshes them in the browser too.
  The query is used only when it is a `?` and then at most 127 letters,
  digits, `.`, `_`, `~`, `-`, `=` or `&`; anything else (a `/`, `:`, `%`,
  a second `?`, or longer) loads the files without a query.
- The switch is asked during the TalkJS start-up, and the download starts with
  its answer. `messages.js` records the
  conversation TalkJS selects before the row arrives, then calls
  `StartersMessagesCallRequest.install({ inbox, session, member, container,
  selection, canSend, isCurrent })` once the inbox is mounted. A remount asks
  again and replaces the row; a stale mount never installs it.
- **Without Send** (`canSend: false`) the row shows only for the Starter's open
  request, with Cancel and without Change, and for a booked call. In any other
  chat there is no row, and no TalkJS panel is made.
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
  sides and 60 px tall in the Figma phone frames, drawn 64 px at
  every width):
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
    buttons. While the card's `bookingState` is `pending` it says "Waiting
    for you to confirm" instead, the card's own words, on E's silver clock box
    (no Figma frame). It shows while the newest `booked` card from this Starter has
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
  Call." for one type; "Booking closes 24 hours before the call." is added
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
  Since 2026-12-30 the tip is part of the TalkJS panel, so it covers no
  message: the panel grows from 64 to 226 px (`HtmlPanel.setHeight`), TalkJS
  moves the messages up, and Got it or the first sent request gives the room
  back. While the picker is open the tip is hidden and the panel keeps its
  height, so the chat does not jump. The tip is drawn over the chat, as it was
  before, only for the overlay row and for a panel that cannot change its
  height. `snapshot().tipPlace` says which: `panel` or `chat`.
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
| Phone row 60 px, idle row 58 px | The panel changes height only for the first-time tip, so the row is 64 px in every state | Nothing needed |
| Hover colours | Not in Figma | The card's: black buttons darken to `#404040`, outline buttons fill black |
| The date tile showing "Thu, 26 Nov" | The field is the browser's own date input, which writes the date in the browser's format | A custom date control |
| Error and status lines in the picker | Not in Figma | A silver box with red text (`#DD5555`) for a refusal; "Checking your call settings…" in olive |

### When read-time runs

On staging and localhost only (`AI_HOSTS`). On the live site nothing below runs:
the [text match](#the-suggestion) is the only source. The same for a Starter who
may not send.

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
- **The text match** (the staging test's `CallTime.spot`) is the only source on
  the live site, and the fallback on staging: on any
  failure (network, timeout, any HTTP error, no bearer, a malformed answer)
  and on the "did not read" codes `ai_unavailable`, `switched_off`,
  `cap_reached`, `ai_error`, `ai_refused` and `ai_bad_answer`, the row
  suggests the newest date and time in the last 6 chat messages, read in its
  sender's timezone. The chat is never blocked or told about it. A weekday
  named on that same weekday means today until its hour has passed, then the
  same weekday next week, as in the AI's own rule. "Today at 5pm" and a date
  never move.
- **Whose clock.** A wrong time is worse than no suggestion (JP and Kaeser,
  2026-12-30), so the text match suggests nothing when it cannot tell:
  - The Starter's own time is read on the Starter's clock and needs no request.
  - A Brand's time is read on the Brand's saved clock. The row asks
    [`brand-timezone`](MESSAGES-CALL-REQUEST-CONTRACT.md#brand-timezone-reading-the-chat)
    once per chat, only when the newest time in the chat is the Brand's and can
    still be ahead, and keeps the answer until the page is opened again. While it
    waits, and when the zone is unknown, there is no suggestion.
  - A message that names another clock than its sender's is not read: "5pm EST",
    "5pm London time", "5pm your time". Naming the sender's own clock is fine
    ("5pm EST" from New York), and zones that show the same time at that moment
    count as the same. The list of names is `NAMED_CLOCKS`.
  - The row never goes back to an older message's time, because the newer
    message replaced it.
- The time shows in the Starter's timezone. It is not shown when it is past,
  dismissed, or the open request's own time. A time less than 24 hours away
  still shows; sending it answers `too_soon` in the picker.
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
- **`brandTz`**: the zone the Brand's browser saved (`member/set_timezone/v3`),
  read with `talkjs/call-request/brand-timezone/v3` when the text match needs it
  (see [The suggestion](#the-suggestion)). No older source holds one. Checked
  read-only on 2026-12-15: `user_v3`, `brands_v3`, the legacy `brands` table,
  the booking tables (`nylas_bookings_v3` and the booking command and outbox
  tables), the Brand's Memberstack fields and TalkJS user data. The picker's
  fallback, when the row has not asked or there is none: the IANA timezone read-time answers with when it differs from the
  Starter's (the zone the time was meant in, for example "9am EST"), else,
  for Change, the open card's `brandTz`, else the Starter's own. read-time
  gets the Starter's timezone as `brand_tz`, so it reads a Brand's "5pm"
  with no zone named in the Starter's zone. The AI runs on staging only; before
  it goes to the live site, send it the saved zone. The card is not affected: it shows each person's own device time (see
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

**When.** Before 17:00 on the Wednesday before the agreed Thursday, in the
Starter's timezone: client mode closes a request 24 hours before it starts, and
after Thursday 17:00 the agreed time has passed and the row stops suggesting it.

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
| `booked`, `bookingState` `pending` | No frame: the open card's yellow pill | The booked card and "Waiting for {name} to confirm" | The booked card and "Waiting for you to confirm" |
| `booked`, `bookingState` `confirmed`, with a `joinUrl` | No frame for the button: Booked's "Add to calendar" button | The booked card and **Join** | The same |
| `booked`, with a `previousStartUtc` | Booked call moved `11191:1988` | "Call moved", the new date and time, "Was Thu, 26 Nov · 6:00 PM" struck out, then as above | The same |
| `slot_taken` | Slot taken `11183:1971` | "Call request", the date and time, a silver pill with the red alert icon "This time is no longer free", "We let {name} know so they can send a new time." | The same, with "Send {name} a new time." |
| `call_cancelled` | Booked call cancelled `11191:1976` | "Call · Cancelled", struck-through date, "You cancelled this call." or "{name} cancelled this call.", and for a Paid Call "Refunds follow the usual booking policy." | The same without the refund line |
| `replaced` | Replaced `11183:1932` | "Call request · Replaced", struck-through date, "{name} sent a new time below." | "You sent a new time below." |
| `cancelled` | Starter cancelled `11183:1901` | "Call request · Cancelled", "{name} cancelled this request." | "You cancelled this request." |
| `declined` | Brand declined `11183:1913` | "Call request · Declined", "You declined this time." | "{name} declined this time." |
| `expired` | Closed: Brand `11183:1960`, Starter F `11182:1971` | "Call request · Closed", "Booking closed 24 hours before the call. Ask {name} for a new time." | "Booking closed 24 hours before the call. {name} didn't book." |

**Words Figma does not have, waiting for Jerico's OK:** "Waiting for {name} to
confirm", "Waiting for you to confirm", the Starter's "Send {name} a new time."
and "{name} cancelled this call.", "This call wasn't confirmed in time."
(`cancelledBy` `expired`), "This call was cancelled." (no `cancelledBy`), and
Join on the card. Figma shows the refund line for every cancelled call; the
card leaves it out for a Free Call.

Closed cards strike through the date and fade the date and time. "24 hours"
(JP's notice rule; Figma draws "2 hours") appears only when the card's
`closesUtc` is at the same clock time on the weekday before `startUtc`;
otherwise the copy says "Booking closed before the call", as on a card sent
under the old 2 hours. Any other status, a card without `startUtc`,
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
| Join appearing 10 minutes before the call | A template has no clock | Nothing: Join shows once the call is confirmed, and the page says "Join opens 10 minutes before the call." until then |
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
  added when it is not the call's day. With 24 hours' notice it never is, so
  the line reads "Book by Wed, 16 Dec · 5:00 PM".
- **Call length:** fixed per call type, Free Call 30 min and Paid Call 60 min
  (`v3/free-call-settings.js`, `v3/paid-call-settings.js`, decision Q4). Only
  a booked card shows it, from `callType`; the open card says "Video call ·
  link sent when booked", as Figma does. No contract field is needed.

### Buttons

| Button | TalkJS action | Parameters |
| --- | --- | --- |
| Book this call | `starters-call-request-book` | none |
| Decline | `starters-call-request-decline` | none |
| Join | `starters-call-request-join` | none |

Join shows to both people on a confirmed call with a link. Book and Decline
are shown only to the Brand on an open card, full width
and stacked as in Figma (Book filled black, Decline outlined). The controller
reads the card from the event's message with the adapter's
`fromMessageAction`, so the buttons carry no data. On the staging site
`v3/call-request-card-actions.js` registers all three; anywhere else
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
| Book this call, open card | The adapter raises `starters:call-request-book` with `requestId`, `startUtc`, `callTypes`, `conversationId`, `messageId` and `mode`. A listener that calls `preventDefault()` takes the booking over and nothing else happens. Otherwise the existing Schedule a call chooser from `v3/messages-calls.js` opens. If it cannot open (no bookable call type, no chooser on the page, or no availability answer in 10 s), a note says "Booking couldn’t open for this Starter right now." |
| Decline, open card | A dialog asks "Decline this call request?" ("This tells the Starter this time doesn’t work for you.") with Keep it and Decline. Keep it takes the focus (the press came from inside the TalkJS frame, which would otherwise keep the keyboard), and the focus goes back to the chat when the dialog closes. Keep it, the x, the scrim and Escape close it. Decline calls `adapter.decline` once, which raises `starters:call-request-decline`. In client mode it then answers `backend_not_connected` and a note says "This goes live when the booking backend is connected."; nothing is written. In server mode it posts to JP's decline endpoint. |
| Join, confirmed call | Opens the call's link in a new tab, from 10 minutes before the start. The link is the `join_url` JP's `check` answers for the card's `requestId`, any `https` address, never the `joinUrl` on the card, because anyone in the chat can forge a card. The tab opens on the press, so the browser does not block it, says "Opening your call…", and goes to the link when `check` answers. It closes again, with a note, when the backend says the call is not confirmed, moved to later or unknown, or does not answer. Too early or not confirmed on the card itself: a note, no tab and no request. Client mode has no `check`: a note says "This goes live when the booking backend is connected." No event. Both people. |
| Book or Decline, card not open | A note says "This call request is no longer open." and nothing else happens: no event, no chooser, no dialog. Not open means a status other than `open`, or `closesUtc` at or before now (the theme cannot read the clock, so a card past its close time still shows the buttons). |
| Book or Decline, Starter | The adapter answers `not_allowed` (a card forged by a Brand shows the Brand's buttons to the Starter). Nothing shows. |
| Book or Decline, a card the adapter cannot read | Nothing shows (the theme draws such a card as a plain bubble anyway). |
| An event with no conversation, or naming two different ones | Nothing shows and the Decline dialog does not open; the adapter answers `invalid` (`conversationId`). |

Notes sit over the chat column for 12 seconds, with an OK button. Notes and
the dialog are text only: every string is set with `textContent`, never
HTML. A second press while the first is still running does nothing.

### What loads where

`v3/messages.js` uses the same [host gate](#the-host-gate) and the same answer
from [JP's switch](#the-live-switch) as the row:

- **The switch is on**, on one of the gate's hosts, with `messages.js` served
  from the repository's jsDelivr `v3/` folder or localhost: the adapter loads
  once for Brands and Starters. Starters also get the row (`messages-call-request.js`); both get
  `call-request-card-actions.js`, which carries `messages.js`'s query like the
  row files. After the inbox mounts, `messages.js` installs it with the
  inbox, the viewer's role (`brand` or `starter`), the chat container, whether
  to save the timezone, and the Schedule a call controller that `StartersMessagesCalls.install` already
  returned for the page (Brands; a Starter's is null).
- **The switch is not on**: no file is requested and no message action is
  registered. On **any other host**, lookalikes included, and for a member with
  no plan, the switch is not even asked. `STARTERS_DEBUG` cannot change that.
  The card buttons module checks the exact hosts again in `install()`.
- A file that fails to load, or an install that throws, leaves the inbox and
  the row as they were (one console warning). A stale mount never installs.

**Proof** (unit tests, the same style as the US-004 production differential),
in `v3/messages.test.js`:

- "with JP's switch off, a member's page on thestarters.com asks once and
  otherwise does what a page without call requests does": for both production
  hosts, a Brand's, a Starter's and a no-plan run give equal scripts, message
  actions, mounts, selections, warnings and errors, with `STARTERS_DEBUG` on and
  the adapter, row and card buttons globals planted, and nothing calls them.
- "unless the switch says on, nothing loads and nothing installs, on staging and
  on the live site": off, a wrong or empty answer, 401, 403, 500 and no network.
- "hirethestarters.com and lookalikes never ask the switch and load nothing, not
  even with STARTERS_DEBUG".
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
requests, and what Brands do with the card. They live in files `v3/messages.js`
loads only when [JP's switch](#the-live-switch) is on.

`trackAction` has its own exact host list, `ANALYTICS_HOSTS`: the live site, the
staging site and localhost. It is apart from `CLIENT_MODE_HOSTS` on purpose:
adding the live site there would also let client mode post cards as the member.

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
