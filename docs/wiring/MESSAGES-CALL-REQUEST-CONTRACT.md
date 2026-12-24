# Messages Call Request Contract

The hand-off between the `/messages` call request front end and JP's booking
backend. Both sides build against three things in this file: the card's TalkJS
custom data, the endpoints JP builds, and the browser events the card buttons
raise. The front end reaches all of it through one file,
[`v3/call-request-adapter.js`](../../v3/call-request-adapter.js).

Install steps and staging checks live in the
[wiring guide](MESSAGES-CALL-REQUEST-WIRING.md#hand-off-contract-and-adapter).

## Status

- Contract version 1, written in US-002 on 2026-12-15.
- The adapter is built and unit tested, in client mode. Since US-004,
  `/messages` loads it for Starters on the staging site with the Starter row;
  since US-006 it also loads it for Brands, with the card buttons
  ([`v3/call-request-card-actions.js`](../../v3/call-request-card-actions.js)).
- JP's endpoints do not exist yet. Until they do, client mode posts open cards
  on staging and every other write answers `backend_not_connected`.
- Client mode has sent cards live on staging. The first live send (US-002
  e2e test 1) ran with the owner's go on 2026-12-15: one card sent as the
  test Starter, read back by both people with `call_request` custom data and
  status `open`. The steps and results are in the
  [wiring guide](MESSAGES-CALL-REQUEST-WIRING.md#live-send-check-owner-go-needed).

## Who owns what

| Part | Owner |
| --- | --- |
| Starter row, time picker, AI time reading, the card's look (theme), the adapter | This project (front end) |
| `call_request` table, the six endpoints below, the calendar check, every card edit after the first send, the expiry job | JP |
| The booking flow from the card: call type choice, payment, the booking itself | JP |
| The booking notice rule: how close to the call a request can still be booked, and so `closesUtc` and `too_soon` | JP. Decided on 2026-12-22: 24 hours. |
| The AI read-time endpoint (US-003) | This project, outside this contract |

## The card

A call request is one TalkJS message in the two-person conversation.

- It is a `UserMessage` sent as the Starter, in both modes. The theme tells the
  two people apart by the sender: the viewer who did not send the card
  (`sender.isMe == false`) is the Brand and gets Book this call and Decline.
  The Starter sees the status only.
- Its custom data holds the fields below. TalkJS only stores strings as custom
  values, so every value is a string.
- Its text is a plain fallback for TalkJS notifications, emails and the inbox
  preview, for example `Call request`, then the time in the Brand's timezone,
  then the time in the Starter's timezone when the two differ. It carries no
  action button markup. The theme draws the buttons.
- A conversation has at most one open request. A new time replaces the old
  card (server mode).

### Custom data fields

| Key | Value |
| --- | --- |
| `type` | Always `call_request`. The theme and the adapter ignore any other message. |
| `requestId` | Opaque id, 1 to 128 characters from `A-Z a-z 0-9 _ -`. A random UUID in client mode, JP's `call_request` id in server mode. |
| `status` | `open`, `replaced`, `cancelled`, `declined`, `expired` or `booked`. |
| `startUtc` | The call start, ISO 8601 in UTC, for example `2026-12-18T09:00:00.000Z`. |
| `closesUtc` | When booking closes, same format. 24 hours before `startUtc`: JP's notice rule (2026-12-22), which replaced the 2 hours from the mockup review (decision Q3). Client mode writes it on staging; in server mode JP's backend does. |
| `starterTz` | The Starter's IANA timezone, for example `Asia/Manila`. |
| `brandTz` | The Brand's IANA timezone, for example `America/New_York`. |
| `callTypes` | The call types the Starter offers, comma-separated in this order: `free`, `paid` or `free,paid`. The Brand picks one when booking (decision Q4). |
| `callType` | Only on a booked card: `free` or `paid`. Absent otherwise. |

The card holds no member ids, names, emails or message text. The sender is the
Starter, and JP's `call_request` table keeps both people.

An open card:

```json
{
  "type": "call_request",
  "requestId": "6f1c2d4e-8a9b-4c3d-9e2f-1a2b3c4d5e6f",
  "status": "open",
  "startUtc": "2026-12-18T09:00:00.000Z",
  "closesUtc": "2026-12-17T09:00:00.000Z",
  "starterTz": "Asia/Manila",
  "brandTz": "America/New_York",
  "callTypes": "free,paid"
}
```

### Statuses

Only `open` changes. Every other status is final. A status edit keeps
`requestId`, the times, the timezones and `callTypes`; it changes `status`, the
text, and on `booked` adds `callType`.

| Status | Meaning | Set by | Card shows (from the mockup and the staging test) |
| --- | --- | --- | --- |
| `open` | Waiting for the Brand | `send`, `change` | Brand: Book this call and Decline. Starter: waiting for the Brand to book, with the closing time. |
| `replaced` | The Starter sent a new time | `change` | Greyed. "Starter sent a new time below." |
| `cancelled` | The Starter cancelled | `cancel` | Greyed. "Starter cancelled this request." |
| `declined` | The Brand declined | `decline` | Greyed. "Brand declined this time." |
| `expired` | `closesUtc` passed before a booking | `expire` | Greyed. "Booking closed before the brand booked. Ask Starter for a new time." |
| `booked` | The Brand booked the call | `booked` | The call type (Free Call 30 min or Paid Call 60 min) and Confirmed. |

JP's backend writes the card through the TalkJS REST API with the secret key
kept in Xano, as the staging test did: send with
`POST /v1/{appId}/conversations/{conversationId}/messages` and
`[{ "text", "sender": "<the Starter's member id>", "type": "UserMessage", "custom" }]`,
and edit with
`PUT /v1/{appId}/conversations/{conversationId}/messages/{messageId}` and
`{ "text", "custom" }`. Send the whole custom object on every edit.

### Changes from the staging test

The staging test (`call-request-button/staging-test/site/talk-api.js`) keeps
every field name above except these:

- `type` replaces `kind`, as the PRD asks. Cards the staging test posted with
  `kind` are not call request cards to the theme or the adapter. They stay
  plain text.
- `callTypes` is new, because the Brand picks the call type at booking.
- `starterId` and `brandId` are gone from the card. The sender is the Starter,
  and JP's table holds both people.
- The text has no `<actionbutton:...>` markup.

## Can the browser post the card?

Yes. The TalkJS docs and the SDK source said so, and a live send on staging on
2026-12-15 proved it (see the end of this section). The TalkJS Classic SDK accepts custom data on a message
the browser sends, with browser conversation synchronization off, in an
existing conversation that Xano owns. Evidence, gathered on 2026-12-15 without
sending anything:

1. TalkJS docs,
   [Browser synchronization](https://talkjs.com/docs/Features/Security/Browser_Synchronization/):
   with conversation synchronization off, the browser cannot create
   conversations, change conversation data or add or remove participants, and
   the setting "does not affect the ability to send and edit messages".
2. TalkJS docs,
   [Classic Data API](https://talkjs.com/docs/UI_Components/JavaScript/Classic/Classic_Data_API/):
   `ConversationBuilder.sendMessage(text, options?: SendMessageOptions)`, with
   `SendMessageOptions { custom?: CustomData }`. The same page points new code
   at `Session.conversation()`.
   [Data API conversations](https://talkjs.com/docs/Data_APIs/JavaScript/Conversations/):
   `ConversationRef.send({ text, custom })`, where `custom` is
   `Record<string, string>` and the promise rejects only when the user has no
   permission to send.
3. SDK source, `https://cdn.talkjs.com/talk.js` as served on 2026-12-15
   (last modified 15 Dec 2026 14:36 GMT, 370,868 bytes), read without running it:
   - `Session.getOrCreateConversation(id)` only builds a local
     `ConversationBuilder`. It makes no request.
   - `ConversationBuilder.sendMessage(text, { custom })` checks that every
     custom value is a string, then posts to `/say/<conversation>` with
     `{ text, custom, nymId, idempotencyKey }`. It sends no participants or
     conversation attributes, so conversation synchronization is not involved.
   - `ConversationRef.send({ text, custom })` posts to
     `conversations/<id>/messages` with `{ content, custom, idempotencyKey }`
     and resolves with a reference to the new message.
4. This repository: `/messages` never syncs conversations from the browser.
   Xano provisions each two-person conversation and its participants through
   `talkjs/conversation/v3` (see the
   [shared TalkJS authentication](../../v3/README.md#shared-talkjs-authentication)
   notes), and the Starter is a participant, so they may send in it like any
   chat message.

So client mode posts the card through
`session.conversation(id).send({ text, custom })`, and through
`session.getOrCreateConversation(id).sendMessage(text, { custom })` on an older
SDK. It needs no staging-only Xano helper.

Proven live on 2026-12-15 with the owner's go. US-002 e2e test 1
(`node scripts/staging-messages-e2e.mjs --send-test-card`; see the
[wiring guide](MESSAGES-CALL-REQUEST-WIRING.md#live-send-check-owner-go-needed))
sent one card as the test Starter in client mode. The Starter and the Brand
both read it back as the newest card with `type` `call_request` and `status`
`open`, so TalkJS kept the custom data. No staging-only Xano helper is needed.
If TalkJS ever starts dropping or refusing browser custom data, client mode
would switch to a staging-only Xano endpoint that posts the card through the
TalkJS REST API, taking the same body as `send` below.

### Custom data from a browser is not trusted

Any participant can send a message with any custom data from their own
browser, in client mode or not, so a forged card can look like a real one.

- JP's endpoints act only on `request_id` looked up in the `call_request`
  table, check the caller against it, and never trust card fields sent by a
  browser. A forged card's buttons then end in `not_found` or `not_allowed`.
- Client mode is refused on every host except the staging site and localhost.
- US-005 checked whether the theme can tell a card JP's backend sent (TalkJS
  records the message origin, `rest` for the REST API and `web` for a
  browser). It cannot: the theme's message has no origin field, so a forged
  card draws the same buttons, and the endpoint checks above stay the only
  guard.

## Endpoints JP builds

### Common rules

- Base: `https://x08a-5ko8-jj1r.n7c.xano.io/api:tCpV3oqd`, the TalkJS API group
  that holds `talkjs/user-token/v3` and `talkjs/conversation/v3`. Paths are
  `talkjs/call-request/<action>/v3`. If JP puts them in another group, the
  adapter's `XANO_API_BASE` changes with it.
- `POST`, JSON body, snake_case keys.
- Browser callers send `Authorization: Bearer <user_v3 token>` from
  `window.getXanoAuthToken()`. The endpoint finds the member from the token.
  The browser never sends a member id. On a `401` the adapter gets a fresh
  token and retries once.
- The endpoint checks that the caller is one of the conversation's exactly two
  participants and has the role named for that endpoint: the Starter is the
  Talent member, the Brand is the Brand member. These are the same checks as
  `talkjs/conversation/v3`.
- Success: `200` with `{ "request": <CallRequest> }`.
- Failure: a `4xx` status with `{ "reason": "<reason>" }`, using a reason from
  [Error reasons](#error-reasons). A Xano precondition whose message is the
  reason also works, for example
  `{ "code": "ERROR_CODE_ACCESS_DENIED", "message": "not_allowed" }`.
- An endpoint that changes a request also edits the card in TalkJS in the same
  call, before it answers. The card is what both people see.
- An endpoint that meets an open request whose `closes_utc` has passed expires
  it first, then answers `not_open`.

The `CallRequest` object:

```json
{
  "request_id": "6f1c2d4e-8a9b-4c3d-9e2f-1a2b3c4d5e6f",
  "conversation_id": "<TalkJS conversation id>",
  "message_id": "<TalkJS id of the card message>",
  "status": "open",
  "start_utc": "2026-12-18T09:00:00.000Z",
  "closes_utc": "2026-12-18T07:00:00.000Z",
  "starter_tz": "Asia/Manila",
  "brand_tz": "America/New_York",
  "call_types": ["free", "paid"],
  "call_type": null
}
```

The adapter accepts the response only when `request_id`, `status`, both times,
both timezones and `call_types` are valid. `conversation_id` and `message_id`
are optional.

### Who may call each endpoint

| Endpoint | Path | Called by |
| --- | --- | --- |
| send | `talkjs/call-request/send/v3` | The Starter in the conversation, from the browser |
| change | `talkjs/call-request/change/v3` | The Starter who sent the request, from the browser |
| cancel | `talkjs/call-request/cancel/v3` | The Starter who sent the request, from the browser |
| decline | `talkjs/call-request/decline/v3` | The Brand in the conversation, from the browser |
| booked | `talkjs/call-request/booked/v3` | JP's booking backend only, once the booking is confirmed. Never the browser. |
| expire | `talkjs/call-request/expire/v3` | JP's scheduled expiry job only. Never the browser. |

`booked` and `expire` must refuse a member's bearer token, the Starter's and
the Brand's alike: otherwise a member could mark their own request booked
without a booking. How JP's backend calls them (an internal Xano function
instead of a public endpoint, or a server-only key) is JP's choice. The paths
above only name them.

### send

Request:

```json
{
  "conversation_id": "<TalkJS conversation id>",
  "start_utc": "2026-12-18T09:00:00.000Z",
  "starter_tz": "Asia/Manila",
  "brand_tz": "America/New_York",
  "call_types": ["free", "paid"]
}
```

`call_types` and `brand_tz` are hints from the page. JP's backend takes the
call types from the Starter's active call settings and may take the Brand's
timezone from its own records.

What it does:

1. Checks the Starter has a calendar connected (`calendar_not_connected`) and
   at least one call type on (`no_call_types`).
2. Checks the time against the 24-hour notice rule (`too_soon`) and against the
   Starter's calendar for the longest call type offered (`calendar_clash`,
   decision Q4).
3. Marks any open request in the conversation `replaced` and edits its card.
4. Creates the `call_request` row and posts the card as the Starter with
   status `open`.

Response: `200` with the new request, status `open`.
Errors: `invalid`, `not_allowed`, `calendar_not_connected`, `no_call_types`,
`too_soon`, `calendar_clash`.

### change

The Starter replaces their open request with a new time. Request: `send`'s
body plus `"request_id"` of the open request.

What it does: the request must be open (`not_open`, `not_found`), then the
same checks and writes as `send`. The old card becomes `replaced`, and a new
card and `request_id` are created.

Response: `200` with the new request. Errors: those of `send`, plus
`not_open` and `not_found`.

### cancel

Request: `{ "request_id": "...", "conversation_id": "..." }`.

What it does: an open request becomes `cancelled`, and its card is edited. If
the Brand has the booking step open at that moment, JP's booking flow stops
with "This request was cancelled." (decision Q1).

Response: `200` with the request, status `cancelled`. Errors: `invalid`,
`not_allowed`, `not_found`, `not_open`.

### decline

Request: `{ "request_id": "...", "conversation_id": "..." }`.

What it does: an open request becomes `declined`, and its card is edited.

Response: `200` with the request, status `declined`. Errors: `invalid`,
`not_allowed`, `not_found`, `not_open`.

### booked

Called by JP's booking backend after the booking is confirmed. The adapter has
no method for it. Request:

```json
{ "request_id": "...", "call_type": "free", "booking_id": "<JP's booking id>" }
```

What it does: an open request becomes `booked`, and its card gets
`callType`. What happens to a booking made on a request that closed at the same
moment is up to JP's booking flow.

Response: `200` with the request, status `booked`. Errors: `invalid`,
`not_found`, `not_open`.

### expire

Called by JP's scheduled job for open requests whose `closes_utc` has passed.
Request: `{ "request_id": "..." }`.

What it does: an open request becomes `expired`, and its card is edited.

Response: `200` with the request, status `expired`. Errors: `not_found`,
`not_open`.

## Error reasons

The adapter answers `{ ok: false, reason, message }`. The page shows `message`
inline. The texts live in the adapter's `REASONS`.

Reasons JP's endpoints return:

| Reason | HTTP status | When | Text the page shows |
| --- | --- | --- | --- |
| `calendar_clash` | 409 | The time clashes with the Starter's calendar | That time clashes with your calendar. Pick another time. |
| `too_soon` | 422 | The time is less than 24 hours away (JP's notice rule), or already past | That time is too soon. Pick a later time. |
| `not_open` | 409 | The request is replaced, cancelled, declined, expired or booked, or its booking closed | This call request is no longer open. |
| `calendar_not_connected` | 409 | The Starter has no calendar connected | Connect your calendar before you send a call request. |
| `no_call_types` | 409 | The Starter has no Free Call or Paid Call on | Turn on a Free Call or a Paid Call before you send a call request. |
| `not_allowed` | 403 | The caller is not in the conversation or has the wrong role | You can’t do that with this call request. |
| `not_found` | 404 | No such request in this conversation | This call request could not be found. |
| `invalid` | 400 | A field is missing or malformed | Something in this call request isn’t right. Pick the time again. |

When the body has no known reason, the adapter reads the status: `400` and
`422` are `invalid`, `401` is `auth`, `403` is `not_allowed`, `404` is
`not_found`, `409` is `not_open`, and anything else is `unavailable`.

Reasons only the adapter returns:

| Reason | When | Text the page shows |
| --- | --- | --- |
| `auth` | No Xano bearer, or `401` twice | Your session has ended. Refresh the page and try again. |
| `unavailable` | Network error, timeout (15 s), `5xx`, or a response without a valid request | Something went wrong. Try again in a moment. |
| `backend_not_connected` | Client mode: change, cancel and decline write nothing | This goes live when the booking backend is connected. |
| `client_mode_not_allowed` | Client mode on a host other than the staging site or localhost | Call requests aren’t available on this page yet. |
| `no_session` | Client mode: no active TalkJS session on the page | The chat isn’t ready yet. Try again in a moment. |

Client-side checks also answer `too_soon` (a start time already past, and in
client mode a start less than 24 hours away) and `invalid` with a `field`.

## Browser events

The card's two Brand buttons raise one event each on `window`. Both are
cancelable `CustomEvent`s with a frozen `detail`:

| Detail key | Value |
| --- | --- |
| `requestId` | The card's `requestId` |
| `conversationId` | The TalkJS conversation id |
| `messageId` | The card's TalkJS message id, or `''` when unknown |
| `startUtc`, `closesUtc` | ISO 8601 UTC |
| `starterTz`, `brandTz` | IANA timezones |
| `callTypes` | Array, for example `["free", "paid"]` |
| `mode` | `client` or `server` |

### `starters:call-request-book`

Raised by `adapter.book()` when the Brand clicks Book this call on an open
card. The adapter calls no endpoint. JP's booking flow listens, runs the
booking with the call types in `detail`, and its backend calls `booked` once
the booking is confirmed.

A listener that takes the booking calls `event.preventDefault()`, and
`adapter.book()` answers `handled: true`. When no listener does,
`handled` is `false` and the page's card buttons (US-006) open the existing
Schedule a call chooser from [`v3/messages-calls.js`](../../v3/messages-calls.js).
See [Brand card buttons](MESSAGES-CALL-REQUEST-WIRING.md#brand-card-buttons).

### `starters:call-request-decline`

Raised by `adapter.decline()` after the Brand confirms Decline on an open
card. A listener that calls `event.preventDefault()` takes the decline over,
and the adapter does nothing else (`handled: true`). Otherwise server mode
calls the `decline` endpoint, and client mode answers `backend_not_connected`.

Neither event fires for a card that is not open (another status, or
`closesUtc` passed). The adapter answers `not_open`, and the page shows the
note.

A listener:

```js
window.addEventListener('starters:call-request-book', (event) => {
  event.preventDefault() // JP's flow takes the booking
  const { requestId, startUtc, callTypes } = event.detail
  // open JP's booking step for this request
})
```

## The adapter

`window.StartersCallRequestAdapter.create(options)` returns an adapter. Every
method resolves, never rejects.

| Method | Who | Client mode | Server mode |
| --- | --- | --- | --- |
| `send({ conversationId, startUtc, starterTz, brandTz, callTypes })` | Starter | Posts an open card as the Starter through TalkJS | `send` endpoint |
| `change({ requestId, ...send's input })` | Starter | `backend_not_connected` | `change` endpoint |
| `cancel({ conversationId, requestId })` | Starter | `backend_not_connected` | `cancel` endpoint |
| `decline({ conversationId, messageId, custom })` | Brand | Decline event, then `backend_not_connected` | Decline event, then `decline` endpoint |
| `book({ conversationId, messageId, custom })` | Brand | Book event | Book event |
| `listCards({ conversationId })` | Either | Reads cards in the latest 30 messages through TalkJS | Same |

- Success: `{ ok: true, mode, request }`, plus `handled` for book and decline
  and `cards` for `listCards`. `request` is the card with `callTypes` as an
  array, `conversationId` and `messageId`.
- `fromMessageAction(event)` turns a TalkJS `onCustomMessageAction` event into
  the input `book()` and `decline()` take. TalkJS puts the conversation on the
  message (`event.message.conversation.id`), so it reads that as well as
  `event.conversation.id` and `event.message.conversationId`. When they name
  different conversations it leaves the id empty, and `book()` and
  `decline()` answer `invalid` (`conversationId`) with no event. Whether the
  conversation really holds the card is for JP's endpoints to check, by
  `request_id` (see "Custom data from a browser is not trusted").
  `parseCard(custom)` reads a message's custom data.
- Options: `mode` (tests and console checks only), `role` (`starter` or
  `brand`; when set, the adapter refuses the other role's actions with
  `not_allowed`), `getSession` (defaults to the page's active `/messages`
  TalkJS session, never a new one), `getBearer` (defaults to
  `window.getXanoAuthToken`), `apiBase`.

### Switching to JP's endpoints

The mode is one value: `CALL_REQUEST_MODE` at the top of
[`v3/call-request-adapter.js`](../../v3/call-request-adapter.js). Change
`'client'` to `'server'` and release. Nothing else in the front end changes.
If the endpoints live outside the TalkJS API group, change `XANO_API_BASE` in
the same file.

### Client mode limits

- Staging site and localhost only: the exact hosts
  `the-starters-3-0.webflow.io`, `localhost` and `127.0.0.1`.
  `window.STARTERS_DEBUG` cannot widen this. The team cuts releases from
  `main` often, so a release can carry client mode to thestarters.com; there
  it answers `client_mode_not_allowed` and posts nothing.
- Writes one thing: a new card with status `open`. It never edits a card, so a
  second send leaves two open cards, and cancel, change and decline write
  nothing.
- `closesUtc` is `startUtc` minus 24 hours. No calendar check, so it never
  answers `calendar_clash`, `calendar_not_connected` or `no_call_types`.

## Left to JP

- Building the 24-hour booking notice rule into `send` and `change`
  (`closesUtc` and `too_soon` in server mode). JP decided it on 2026-12-22.
  It replaced the mockup review's "skip the 24-hour rule, close 2 hours
  before".
- The booking flow: call type choice and payment. The mockup's open question
  about charging a Paid Call booked 2 hours before it starts no longer comes
  up: booking closes 24 hours before.
- The table, where the endpoints live, and when the expiry job runs.
- The final card text for each status. The texts in
  [Statuses](#statuses) are suggestions from the staging test.
