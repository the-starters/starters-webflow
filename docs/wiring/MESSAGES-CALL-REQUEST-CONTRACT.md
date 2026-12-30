# Messages Call Request Contract

The hand-off between the `/messages` call request front end and JP's booking
backend. Both sides build against three things in this file: the card's TalkJS
custom data, the endpoints JP builds, and the browser events the card buttons
raise. The front end reaches all of it through one file,
[`v3/call-request-adapter.js`](../../v3/call-request-adapter.js).

Install steps and staging checks live in the
[wiring guide](MESSAGES-CALL-REQUEST-WIRING.md#hand-off-contract-and-adapter).

## Status

- Contract version 2, 2026-12-24: version 1 (US-002, 2026-12-15) brought in
  line with what JP built. New: the statuses `slot_taken` and
  `call_cancelled`, the card's booking fields, `check` and `set_timezone`.
  Gone: the `booked` and `expire` endpoints.
- The adapter is built and unit tested, in server mode. Since US-004,
  `/messages` loads it for Starters on the staging site with the Starter row;
  since US-006 it also loads it for Brands, with the card buttons
  ([`v3/call-request-card-actions.js`](../../v3/call-request-card-actions.js)).
- JP's endpoints are in Xano since 2026-12-24, for test members on the staging
  site only. JP tested them signed in on 2026-12-28 and 2026-12-29, the job that
  closes old cards is on, and staging uses them since 2026-12-29.
- The card draws every status and field below.
- JP's backend is ready for the live site, with its switch off (2026-12-30). The
  page asks that switch, [`status`](#status-the-switch), before it loads anything.
- Before that, client mode sent cards live on staging. The first live send (US-002
  e2e test 1) ran with the owner's go on 2026-12-15: one card sent as the
  test Starter, read back by both people with `call_request` custom data and
  status `open`. The steps and results are in the
  [wiring guide](MESSAGES-CALL-REQUEST-WIRING.md#live-send-check-owner-go-needed).

## Who owns what

| Part | Owner |
| --- | --- |
| Starter row, time picker, AI time reading, the card's look (theme), the adapter | This project (front end) |
| The call request table, the endpoints below, the calendar check, every card edit after the first send, matching a booking to its request, the closing job | JP |
| Booking from the card at its exact start time, through the site's own booking window | This project (front end) |
| The booking endpoints and payment that window uses | JP |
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
| `status` | `open`, `replaced`, `cancelled`, `declined`, `expired`, `booked`, `slot_taken` or `call_cancelled`. |
| `startUtc` | The call start, ISO 8601 in UTC, for example `2026-12-18T09:00:00.000Z`. |
| `closesUtc` | When booking closes, same format. 24 hours before `startUtc`: JP's notice rule (2026-12-22), which replaced the 2 hours from the mockup review (decision Q3). Client mode writes it on staging; in server mode JP's backend does. |
| `starterTz` | The Starter's IANA timezone, for example `Asia/Manila`. |
| `brandTz` | The Brand's IANA timezone, for example `America/New_York`. |
| `callTypes` | Comma-separated in this order: `free`, `paid` or `free,paid`. In server mode only the types that could be booked at that exact time when the card was sent. The Brand picks one when booking (decision Q4). |
| `callType` | Only after a booking (`booked`, `call_cancelled`): `free` or `paid`. |
| `bookingState` | Only after a booking: `pending` (the Starter still has to confirm it in the usual flow), `confirmed` or `completed`. |
| `previousStartUtc` | Only on a booked call that moved: the start before the move, same format as `startUtc`, which holds the new one. |
| `joinUrl` | The call's link, once the booking is confirmed: any `https` address (JP, 2026-12-24: Google Meet today, but not promised). It makes the theme draw Join. The page never opens this copy; it opens the `join_url` that `check` answers (see [below](#custom-data-from-a-browser-is-not-trusted)). |
| `cancelledBy` | Only on `call_cancelled`: `brand`, `starter` (cancelled it, or turned the booking down) or `expired` (nobody confirmed it in time). |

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

A member can act only on an `open` request. A status edit keeps `requestId`,
`closesUtc`, the timezones and `callTypes`. It changes `status` and the text,
and after a booking it adds the booking fields above. `startUtc` changes only
when a booked call moves.

A status other than `open` is not always the last one:

- A booking wins. A request that just closed (`expired`, `cancelled`,
  `declined`, `replaced` or `slot_taken`) can still become `booked` for a few
  minutes, when the booking was made at the same moment.
- A `booked` card follows its booking: confirmed, moved, completed, or
  `call_cancelled`.

No request goes back to `open`.

| Status | Meaning | Set by | Card shows |
| --- | --- | --- | --- |
| `open` | Waiting for the Brand | `send`, `change` | Brand: Book this call and Decline. Starter: waiting for the Brand to book, with the closing time. |
| `replaced` | The Starter sent a new time | `send`, `change` | Greyed. "Starter sent a new time below." |
| `cancelled` | The Starter cancelled the request | `cancel` | Greyed. "Starter cancelled this request." |
| `declined` | The Brand declined | `decline` | Greyed. "Brand declined this time." |
| `expired` | `closesUtc` passed before a booking | The closing job, or any call that finds it past | Greyed. "Booking closed 24 hours before the call. Ask Starter for a new time." |
| `booked` | The Brand booked the call | The server, when it finds the booking | The call type, then "Waiting for Starter to confirm" while `pending`, or Join once `confirmed`. "Call moved" with the old time struck out after a move. |
| `slot_taken` | The time was taken before the Brand booked | `check`, called by the Brand | "This time is no longer free" |
| `call_cancelled` | The booked call was cancelled, turned down, or never confirmed | The server, from the booking | Greyed. Who cancelled it, and for the Brand's Paid Call that refunds follow the usual booking policy. |

The exact words for each person are in the
[wiring guide](MESSAGES-CALL-REQUEST-WIRING.md#what-each-person-sees).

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
- The card never links to `joinUrl` itself, and the page never opens it. Join
  is a button: the page asks `check` for the card's `requestId` and opens the
  `join_url` it answers, which can be any `https` address without a user name
  in it. So a forged card opens the real call or nothing. Client mode has no
  `check`, so Join answers `backend_not_connected` there.
- US-005 checked whether the theme can tell a card JP's backend sent (TalkJS
  records the message origin, `rest` for the REST API and `web` for a
  browser). It cannot: the theme's message has no origin field, so a forged
  card draws the same buttons, and the endpoint checks above stay the only
  guard.

## Endpoints JP built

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
- Failure: a Xano error whose `message` is a reason from
  [Error reasons](#error-reasons), for example
  `{ "code": "ERROR_CODE_ACCESS_DENIED", "message": "not_allowed" }`. The HTTP
  codes are 400, 403, 404 and 500; never 409 or 422. The adapter also reads a
  `reason` key.
- Test members on the staging site only, until a later release. Production
  members are refused.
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
  "closes_utc": "2026-12-17T09:00:00.000Z",
  "starter_tz": "Asia/Manila",
  "brand_tz": "America/New_York",
  "call_types": ["free", "paid"],
  "call_type": null,
  "booking_state": null,
  "previous_start_utc": null,
  "join_url": null,
  "cancelled_by": null
}
```

The adapter accepts the response only when `request_id`, `status`, both times,
both timezones and `call_types` are valid. `conversation_id` and `message_id`
are optional. The last five keys are the card's booking fields; a value the
adapter does not know is dropped, not refused.

### Who may call each endpoint

| Endpoint | Path | Called by |
| --- | --- | --- |
| send | `talkjs/call-request/send/v3` | The Starter in the conversation, from the browser |
| change | `talkjs/call-request/change/v3` | The Starter who sent the request, from the browser |
| cancel | `talkjs/call-request/cancel/v3` | The Starter who sent the request, from the browser |
| decline | `talkjs/call-request/decline/v3` | The Brand in the conversation, from the browser |
| check | `talkjs/call-request/check/v3` | Either person in the conversation, from the browser |
| set_timezone | `member/set_timezone/v3` | Any signed-in member, from the browser |

There is no `booked` and no `expire` endpoint. The server finds the booking
itself: a pending or confirmed booking between the same two members, at the
card's exact start time, made after the request. So Book must use the card's
exact start time; any other time leaves the card open. A job closes old
requests every 2 minutes.

### status (the switch)

`talkjs/call-request/status/v3`: is the feature on for this member? The adapter
does not call it. `v3/messages.js` does, for a signed-in Brand or Starter, once
each time `/messages` opens and before it loads any call request file. Request:
an empty JSON object.

Response: `200` with

```json
{ "enabled": true, "can_send": true, "has_requests": false, "save_timezone": true }
```

| Key | Meaning for the page |
| --- | --- |
| `enabled` | Anything but `true`, or a failed call: load nothing, show nothing |
| `can_send` | Anything but `true`: no Send and no Change. Cancel, Decline and Join stay, so people with a card can still use it. |
| `save_timezone` | Anything but `true`: do not call `set_timezone` |
| `has_requests` | Not used by the page |

JP sets the switch in Xano: off, staff, pilot (a small group of Starters) or on.
In the staff position a Starter on the list gets `not_allowed` for a Brand who is
not on it.

### brand-timezone (reading the chat)

`talkjs/call-request/brand-timezone/v3`: on which clock did the Brand write "5pm"?
Built by JP on 2026-12-30, for staging and the live site. The adapter does not
call it. The Starter's row (`v3/messages-call-request.js`) does, at most once per
chat and page load, and only when the text match found a time the Brand wrote.
Request: `{ "conversation_id": "<TalkJS conversation id>" }`.

Response: `200` with `{ "brand_tz": "Asia/Dubai" }`, the zone the Brand's browser
last saved with `set_timezone`, or `{ "brand_tz": null }` when there is none.
`403 not_allowed`: not a Starter who can send, or not their chat. `400 invalid`:
a bad `conversation_id`.

The page treats null, an error, a name the browser does not know and no answer
in 5 seconds the same way: the zone is unknown, and the row suggests no time.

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

`call_types` is ignored: the server works out which types can be booked at
that exact time. `brand_tz` is a hint; the zone saved with `set_timezone` is
used when there is one.

What it does:

1. Checks the Starter has a calendar connected (`calendar_not_connected`) and
   at least one call type on (`no_call_types`).
2. Checks the time against the 24-hour notice rule (`too_soon`) and against the
   Starter's bookable slots (`calendar_clash`). A time outside the Starter's
   posted hours, or off the booking slots' grid, is a `calendar_clash` too.
3. Marks any open request in the conversation `replaced` and edits its card.
4. Creates the `call_request` row and posts the card as the Starter with
   status `open`.

Response: `200` with the new request, status `open`. It can take some seconds
(the calendar check, then TalkJS), inside the adapter's 15 s. Pressing Send
again after a timeout can make a second card; the server then keeps one open
and closes the other.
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

### check

Request: `{ "request_id": "...", "conversation_id": "..." }`.

What it does: brings the card up to date with its booking. Call it once after
the Brand books, and the card shows Booked at once instead of waiting for the
job. For the Brand on an open card it also checks that the time is still free,
and the card becomes `slot_taken` when it is not. The same card changes for
both people; the backend sends no extra message and no email (JP, 2026-12-24).

Join asks it too, for either person, and opens the `join_url` of a `booked`
request whose `booking_state` is `confirmed`. The link is saved 1 to 2 minutes
after the Starter accepts, and `join_url` is `null` until then. After a cancel,
`status` is `call_cancelled`, and `booking_state` and `join_url` are `null`.

Response: `200` with the request, and for the Brand on an open card the call
types to book:

```json
{
  "request": {},
  "services": [
    { "call_type": "free", "config_id": "...", "duration": 30, "price_cents": 0, "currency": "USD" }
  ]
}
```

### set_timezone

`POST member/set_timezone/v3` with `{ "timezone": "America/New_York" }`: the
browser's own zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`), sent
after sign-in. It gives `brand_tz` on that Brand's next card. This is where the
Brand's timezone comes from (JP, 2026-12-22). In server mode the page sends it
each time `/messages` opens, for either person, which works for JP
(2026-12-24), unless `status` answers `save_timezone: false`. `send` uses the saved zone, then the `brand_tz` in its body, then
the Starter's zone. The zone on a card is fixed when the card is sent.

## Error reasons

The adapter answers `{ ok: false, reason, message }`. The page shows `message`
inline. The texts live in the adapter's `REASONS`.

Reasons JP's endpoints return:

| Reason | HTTP status | When | Text the page shows |
| --- | --- | --- | --- |
| `calendar_clash` | 400 | The time is not one of the Starter's bookable slots: their calendar is busy, it is outside their posted hours, or off the slots' grid | That time clashes with your calendar. Pick another time. |
| `too_soon` | 400 | The time is less than 24 hours away (JP's notice rule), or already past | That time is too soon. Pick a later time. |
| `not_open` | 400 | The request has any status but `open`, or its booking closed | This call request is no longer open. |
| `calendar_not_connected` | 400 | The Starter has no calendar connected | Connect your calendar before you send a call request. |
| `no_call_types` | 400 | The Starter has no Free Call or Paid Call on | Turn on a Free Call or a Paid Call before you send a call request. |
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
card. The adapter calls no endpoint. The booking flow listens and books the
card's exact start time (`startUtc`) with one of the call types in `detail`.
The server then finds the booking and the card becomes `booked`; `check` makes
that immediate.

A listener that takes the booking calls `event.preventDefault()`, and
`adapter.book()` answers `handled: true`. When no listener does,
`handled` is `false` and the page's card buttons (US-006) open the existing
Schedule a call chooser from [`v3/messages-calls.js`](../../v3/messages-calls.js).
In server mode they ask `check` first and open it for the card's exact time
only, then call `check` once more when the call is booked.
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
| `check({ conversationId, requestId })` | Either | `backend_not_connected` | `check` endpoint |
| `saveTimezone(timezone?)` | Either | `backend_not_connected` | `set_timezone` endpoint, with the browser's zone by default |
| `listCards({ conversationId })` | Either | Reads cards in the latest 30 messages through TalkJS | Same |

- Success: `{ ok: true, mode, request }`, plus `handled` for book and decline,
  `services` (`callType`, `configId`, `duration`) for check, and `cards` for
  `listCards`. `request` is the card with `callTypes` as an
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
[`v3/call-request-adapter.js`](../../v3/call-request-adapter.js), `'server'`
since 2026-12-29. Nothing else in the front end changes with it. If the
endpoints live outside the TalkJS API group, change `XANO_API_BASE` in the same
file.

### Client mode limits

- Staging site and localhost only: the exact hosts
  `the-starters-3-0.webflow.io`, `localhost` and `127.0.0.1`.
  `window.STARTERS_DEBUG` cannot widen this. The team cuts releases from
  `main` often, so a release could carry client mode to thestarters.com; there
  it would answer `client_mode_not_allowed` and post nothing.
- Writes one thing: a new card with status `open`. It never edits a card, so a
  second send leaves two open cards, and cancel, change and decline write
  nothing.
- `closesUtc` is `startUtc` minus 24 hours. No calendar check, so it never
  answers `calendar_clash`, `calendar_not_connected` or `no_call_types`.

## Left to JP

- Turning the switch on for the live site: staff first, then pilot, then on.
- A way for the page to read the Brand's saved timezone. Without the AI, the
  suggested time reads a Brand's "5pm" in the Starter's zone.
