# Call Request AI Contract

What the `/messages` Starter row (US-004) sends to read the agreed call time,
and what it gets back. The server is the Xano endpoint built in US-003; where
it lives, the lock, the cache, the cap, the kill switch and the checks are in
the [Xano guide](../docs/wiring/MESSAGES-CALL-REQUEST-XANO.md).

## Status

- Contract version 1, written in US-003 on 2026-12-15.
- Staging only: Memberstack test-mode members on
  `https://the-starters-3-0.webflow.io`, conversations in the TalkJS TEST app.
  Every other caller gets 403.
- Live with the OpenAI key. On the 26-chat test set: 25 of 26 right, median
  1.6 s end to end.

## Request

```http
POST https://x08a-5ko8-jj1r.n7c.xano.io/api:2PphXxRT/talkjs/call-request/read-time/v3
Authorization: Bearer <the member's Xano token from window.getXanoAuthToken()>
Content-Type: application/json

{
  "conversation_id": "<the open TalkJS conversation id>",
  "starter_tz": "Asia/Manila",
  "brand_tz": "America/New_York"
}
```

| Field | Rule |
| --- | --- |
| `conversation_id` | The TalkJS conversation id the Starter has open, the same shape `talkjs/conversation/v3` accepts: `^[A-Za-z0-9_:.\|~-]{1,1024}$`. |
| `starter_tz` | The Starter's IANA timezone, from `Intl.DateTimeFormat().resolvedOptions().timeZone`. |
| `brand_tz` | The Brand's IANA timezone. |

The browser sends the `Origin` header itself; it must be the staging site.
Only the Starter's row calls this: the endpoint reads the caller as the
Starter and the other participant as the Brand.

## Response (200)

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

| Field | Meaning |
| --- | --- |
| `status` | `agreed`, `proposed` or `none`. |
| `start_utc` | The call start as an ISO time in UTC, for `agreed` and `proposed`. `null` for `none`. |
| `timezone` | The IANA timezone the model read the time in (the sender's, or the one named in the chat, such as `9am EST`). Empty for `none`. Show the time to the Starter in their own timezone; this field says how it was meant. |
| `quote` | The shortest chat excerpt that settles the time, from the model. The only chat text the endpoint ever returns. Empty for `none`. |
| `reason` | The model's one-sentence reason, or a reason code (below). |
| `cached` | `true` when the answer came from the cache: no new chat message since the last read, no OpenAI call. |

### Statuses

| Status | Means | Starter row |
| --- | --- | --- |
| `agreed` | One person named a date and time and the other accepted it. | Suggest the time. |
| `proposed` | A date and time is on the table but not accepted yet. | Suggest it, marked as not agreed yet. |
| `none` | No specific date and time, or the read did not happen (see the codes). | No suggestion; the Starter picks a time. |

### Reason codes

When the AI did not read the chat, `status` is `none` and `reason` is one of
these codes. A code matches `^[a-z_]+$`; the model's reasons are sentences.
Do not show codes to the Starter.

| Code | Means | Cached |
| --- | --- | --- |
| `cap_reached` | The daily cap of 2,000 OpenAI reads (UTC day) is used up. No OpenAI call. | No |
| `ai_unavailable` | Xano has no OpenAI key. No OpenAI call. | No |
| `switched_off` | The kill switch is on. No TalkJS read, no OpenAI call. | No |
| `ai_error` | OpenAI did not answer: network, an HTTP error, or the answer was cut short. | No |
| `ai_refused` | The model declined to read the chat. | No |
| `ai_bad_answer` | The answer failed the check: not JSON, or a bad date, time or timezone. | No |

None of these is cached, so the next call tries again.

## Errors

| HTTP | When |
| --- | --- |
| 400 | `conversation_id` has the wrong shape, or `starter_tz` or `brand_tz` is not a known IANA timezone. |
| 401 | No bearer, or it expired. Refresh with `window.getXanoAuthToken({ forceRefresh: true })` and try once more. |
| 403 | Not a test member, not the staging site, or the conversation is missing, does not have exactly two participants, does not include the caller, or the other participant is not a test member. All the same answer, so it never shows whether a conversation exists. |
| 500 | The TalkJS test configuration is missing, or TalkJS did not return the messages. |

Error bodies are Xano's `{ "code": "...", "message": "..." }`. Use the HTTP
status, not the message text.

## When to call it

- Each call with a new chat message can cost one OpenAI read (about
  $0.0001). Calls with no new message are free and come back with
  `cached: true`.
- Call it when the Starter opens the row, and again after a new chat message.
  New call request cards do not count as messages.
- Allow about 3 s for a fresh read (the test median is 1.6 s plus two TalkJS
  reads). Give up after 20 s and show no suggestion; the server's own limit is
  30 s per outside call.

## Example

```js
async function readAgreedTime(conversationId, brandTz) {
  const bearer = await window.getXanoAuthToken({ forceRefresh: false })
  const response = await fetch(
    'https://x08a-5ko8-jj1r.n7c.xano.io/api:2PphXxRT/talkjs/call-request/read-time/v3',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer },
      body: JSON.stringify({
        conversation_id: conversationId,
        starter_tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        brand_tz: brandTz,
      }),
      signal: AbortSignal.timeout(20000),
    },
  )
  if (!response.ok) return { status: 'none', reason: 'http_' + response.status }
  return response.json()
}
```

## Known limits

- The cache keys on the conversation and its newest chat message only. A new
  timezone, or an agreed time that has passed, keeps the saved answer until
  the next message.
- A wall time inside a spring-forward DST gap can be an hour off from the
  staging test's reading.
