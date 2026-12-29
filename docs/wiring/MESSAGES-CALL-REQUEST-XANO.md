# Messages Call Request: Xano AI Time Reader

The server side of "the AI reads the agreed call time" for `/messages`
(US-003). The Starter's page sends a conversation id; Xano reads the chat from
TalkJS, asks OpenAI GPT-6 Luna for the date and time the two people settled
on, and answers `agreed`, `proposed` or `none`. The OpenAI key lives only in
Xano. The request and response the page uses are in
[`v3/call-request-ai-contract.md`](../../v3/call-request-ai-contract.md).

It is ours, separate from JP's booking backend. It reads no booking data and
writes nothing but its own table.

## Status

- Built and live on Xano since 2026-12-15, **staging only**: Memberstack
  test-mode members, on the staging site, in the TalkJS TEST app.
- The owner added `OPENAI_API_KEY` to the Xano environment on 2026-12-15, so
  reads call OpenAI.
- Accuracy: 25 of 26 test chats right through the endpoint, median 1.6 s end
  to end (see [Verification log](#verification-log)). The target was 24 of 26
  and under 3 s.
- No page calls it yet. US-004 (the Starter row) does, through the contract.
- The "Thursday 5pm" live scenario passed on 2026-12-15 with the owner's go:
  `--seed-thursday-5pm` sent the two messages once and
  `--read-time --expect-thursday-5pm` got `agreed` for the coming Thursday
  17:00, then the same answer from the cache. See
  [Thursday 5pm live scenario](MESSAGES-CALL-REQUEST-WIRING.md#thursday-5pm-live-scenario-owner-approved-once).
- The owner confirmed on 2026-12-15 that the key belongs to an OpenAI project
  with a $25 monthly budget.

## Where it lives

| What | Where |
| --- | --- |
| Xano workspace | 2, "The starters" |
| Branch | `v1` (the live branch) |
| Data source | `live` (the only one staging reaches; there is no separate staging data source) |
| API group | "Call Request AI (staging)", id 424, canonical `2PphXxRT`, Swagger off. New; JP's "Scheduling Calls In-App" group (id 11) is untouched. |
| Member endpoint | `POST /api:2PphXxRT/talkjs/call-request/read-time/v3`, id 12634, `auth = user_v3` |
| Eval endpoint | `POST /api:2PphXxRT/talkjs/call-request/read-time-eval/v3`, id 12633, no member auth, eval key |
| Table | `call_time_read`, id 1412 |
| Functions | `call_request/read_time_core` (6286), `call_request/read_time_prompt` (6284), `call_request/read_time_answer` (6285), `call_request/pick_messages` (6289), `call_request/clean_text` (6288), `call_request/valid_timezone` (6283), `call_request/ai_switched_off` (6287) |
| Base URL | `https://x08a-5ko8-jj1r.n7c.xano.io` |
| XanoScript sources | HQ: `companies/the-starters/projects/messages-call-request/xano/`, one file per object, exactly what was pushed. Use them to review or roll back. |

Nothing that existed before was edited, published or deleted.

## How a read works

1. **Lock, part 1** (no network): the bearer's `user_v3` row must have
   `data_environment = test`, a `mem_sb_` Memberstack id, and the request
   `Origin` must be exactly `https://the-starters-3-0.webflow.io`. Otherwise
   403.
2. **Kill switch**: if it is on, answer `none` / `switched_off` and stop.
3. **Inputs**: `conversation_id` must have the TalkJS id shape and both
   timezones must be IANA names Xano knows. Otherwise 400.
4. **Lock, part 2**: Xano reads the conversation from the TalkJS **TEST** app
   (`$env.talkjs_app_id_test`, `$env.talkjs_api_secret_test`, an admin token
   valid 30 s). It must exist, have exactly two participants, the caller must
   be one and the other must be a `mem_sb_` member. Anything else, a missing
   conversation included, is the same 403, so the answer never shows whether
   a conversation exists.
5. **Messages**: the newest 50 messages from TalkJS, sorted newest first. It
   keeps `UserMessage`s whose `custom.type` and `custom.kind` are not
   `call_request` (so call request cards are skipped) and whose text is not
   empty after the staging test's `clean()`, at most 12. The caller is the
   Starter and the other participant is the Brand: `user_v3` has no role
   field, so the endpoint cannot tell, and only the Starter's row calls it.
6. **Cache**: see [The cache](#the-cache). A hit answers at once.
7. **AI read** (`call_request/read_time_core`): the daily cap, then the key,
   then the prompt and the OpenAI call, then the answer check.
8. **Save**: every OpenAI call is saved as a `call_time_read` row.

The prompt is the staging test's, byte for byte: the same system text, the
same `Now:` / `Starter:` / `Brand:` lines with the names `Starter` and
`Brand`, the same `<message n= from= sent=>` blocks with the sender's local
time (`Mon 2026-12-14 15:05`), the same 12-message limit and `clean()` rule.
The request is the staging test's too: GPT-6 Luna on the Responses API, the
`call_time` JSON schema with `strict: true`, reasoning effort `low`,
`max_output_tokens` 4000, `store: false`, 30 s timeout. `--checks` below
proves it against `site/ai-time.js` for every test chat.

## The lock

Both endpoints that touch member data use the same rule as
`talkjs/conversation/v3`, narrowed to test members: test data environment,
`mem_sb_` member, the staging origin, the TalkJS TEST app, and a two-person
conversation the caller is in with another test member. The production
TalkJS app and production members are never reached. The eval endpoint reads
no member data and no TalkJS at all.

## The cache

One good answer per `(conversation_id, last_message_id)`, where
`last_message_id` is the newest kept chat message (`none` for a chat with no
messages). A second call with no new chat message returns the saved answer
with `cached: true` and no OpenAI call. A new message (but not a new call
request card) means a new read.

- Only rows from the member endpoint, in the same data environment, with no
  `error_code`, are served.
- A failed read (`ai_error`, `ai_refused`, `ai_bad_answer`) is saved for the
  cap but never served, so the next call tries again.
- The cache does not look at the timezones or the clock. If the Starter's
  timezone changes, or the agreed time passes with no new message, the saved
  answer stays until the next message.

## The daily cap

`read_time_core` counts `call_time_read` rows with `called_openai = true`
since 00:00 UTC (server clock). At 2,000 it answers `none` / `cap_reached`
and does not call OpenAI. Both endpoints save every OpenAI call, failed ones
included, so the cap counts everything OpenAI may bill. Eval rows count too.
The OpenAI project budget (below) is the hard stop behind it.

## Eval endpoint and the eval key

`talkjs/call-request/read-time-eval/v3` is for the 26-chat accuracy test
only. It takes the test chat itself (`messages`, newest first, each
`{from: starter|brand, text, sent_at}`), `starter_tz`, `brand_tz`, `now` (the
test's frozen clock) and an optional `daily_cap_override`, which can only
lower the 2,000 cap for that call (0 proves `cap_reached`; a higher value is
ignored, so the eval key cannot lift the shared cap). It needs the eval
key: Xano stores only its sha256 and refuses any other key with 403. The
plain key is `CALL_TIME_EVAL_KEY` in HQ secrets (company the-starters); read
it only through `hq secrets exec`, never paste it.

A read saves a row with `source = eval`, `conversation_id = eval` and a sha256
of the input as `last_message_id`. It never uses the cache. Two extra modes
call nothing and save nothing, for the port checks: `mode = prompt` returns
the exact OpenAI request a read would send (without the key) and
`mode = answer` runs Xano's answer check on `answer_json`.

## Kill switch

One toggle switches the whole group off: in Xano, **Settings > Environment
Variables**, add `CALL_REQUEST_AI_OFF` with the value `1` (or `true`, `yes`,
`on`). Both endpoints then answer `none` / `switched_off` right after the
member lock (the eval endpoint after the key check), with no TalkJS read and
no OpenAI call. Delete the variable, or set it to `0`, to switch back on.
Unset is on. The switch is `call_request/ai_switched_off`.

To stop only the spending, delete `OPENAI_API_KEY`: reads then answer
`ai_unavailable`.

## Owner steps: OpenAI key and budget

1. In the OpenAI dashboard, create a project for this feature only (for
   example "Starters call time reader").
2. Set that project's monthly budget to **$25**.
3. Create an API key in that project.
4. In Xano workspace 2, **Settings > Environment Variables**, add it as
   `OPENAI_API_KEY`.

All four steps were done by the owner on 2026-12-15: the key Xano holds
belongs to an OpenAI project with a $25 monthly budget. At about $0.0001 per read the cap of
2,000 reads a day is about $6 a month at most.

## Checks

From this repository:

```sh
# Unit tests for the staging check, its --read-time step included
node --test scripts/staging-messages-e2e.test.mjs

# The full staging check, then three read-time calls from the Starter's page:
# the shared conversation (200, valid status), again (cached), a made-up id (403).
# Sends no message; the first call may make one OpenAI call.
node scripts/staging-messages-e2e.mjs --read-time

# Owner-approved, once: send the two Thursday 5pm chat messages, then check
# the first read is agreed for the coming Thursday 17:00 in the Starter's
# timezone and the second is cached. One OpenAI call.
node scripts/staging-messages-e2e.mjs --seed-thursday-5pm
node scripts/staging-messages-e2e.mjs --read-time --expect-thursday-5pm
```

The date rule and every line these two print are in
[Thursday 5pm live scenario](MESSAGES-CALL-REQUEST-WIRING.md#thursday-5pm-live-scenario-owner-approved-once).

From HQ, in `companies/the-starters/projects/onboarding-v2-setup-gate/call-request-button/staging-test`:

```sh
# No OpenAI call: 403 for a wrong key, 400 for a bad timezone, cap_reached at
# a zero cap, and the prompt, request body and answer check compared with
# site/ai-time.js for every test chat plus edge chats.
hq secrets exec --company the-starters --only CALL_TIME_EVAL_KEY -- node eval/run-endpoint.mjs --checks

# The 26-chat test through the endpoint: 26 OpenAI calls, about $0.003.
hq secrets exec --company the-starters --only CALL_TIME_EVAL_KEY -- node eval/run-endpoint.mjs
node eval/run-endpoint.mjs --dry          # stand-in replies, no network
```

The `--read-time` lines are:

| Check | Passes when |
| --- | --- |
| `starter: read-time answers 200 with a valid status for the shared conversation` | 200, status `agreed`, `proposed` or `none`; a start time and timezone only with a time. The line ends with the kind, for example `(none)` or `(agreed, cached)`. |
| `starter: read-time answers again from the cache` | The same call again answers 200 with `cached: true`, the same status and the same start time. |
| `starter: read-time refuses a made-up conversation with 403` | A random id with a valid shape gets 403. |

The step runs in the Starter's headless `/messages` page, with the page's own
Xano bearer (`window.getXanoAuthToken`), so the browser sends the staging
`Origin`. It prints no ids, tokens, quote or reason text.

## Verification log

2026-12-15:

| Run | Result |
| --- | --- |
| `run-endpoint.mjs --checks` | 5 of 5: wrong key 403, bad timezone 400, zero cap `none` / `cap_reached` with no OpenAI call, prompt and request body identical to `site/ai-time.js` for 31 chats (26 test chats and 5 edge chats: message tags, Unicode spaces, more than 12 messages, an empty chat, DST zones), answer check identical to `readAnswer` for 39 answers. |
| `run-endpoint.mjs`, once | 25 of 26 right, 25 of 26 agreed vs proposed, 0 errors, median 1.6 s, slowest 10% 2.5 s, 665 / 68 tokens, $0.0001 a read. The miss, `pick-one-of-two` ("I can do Wed 11am or Thu 4pm" / "Thursday please"), came back `none`: a model judgment call on a prompt identical to the one that scored 52 of 52 in the staging test. |
| `--read-time` | 21 of 21, exit 0. The shared conversation answered `none`: it has no chat message the reader keeps (the US-002 test card is skipped), so `last_message_id` is `none`. The second call came back cached and the made-up id got 403. `call_time_read` gained exactly one endpoint row with `called_openai`; the cached call added none. |
| No bearer | 401. |
| Earlier, while building | One accidental OpenAI call from the eval endpoint: a zero cap override was read as no override (Xano's loose `0 == null`). Fixed with `is_null`; the cap check then passed. |
| Review | `daily_cap_override` above 2,000 used to replace the cap, so the eval key could lift the shared daily cap. The eval endpoint now uses it only when it is lower than 2,000. `run-endpoint.mjs --checks` afterwards: 5 of 5, no OpenAI call. |
| `--seed-thursday-5pm` (owner's go, once) | 23 of 23, exit 0. Both messages sent, each from its own role's page, and each shows for both people. |
| `--read-time --expect-thursday-5pm` | 23 of 23, exit 0. First read `agreed` for the coming Thursday 17:00 in the Starter's timezone, second read the same answer from the cache, made-up id 403. |

## Rollback

Nothing else references these objects. To remove them: delete the two
endpoints and the "Call Request AI (staging)" group, the seven `call_request/`
functions, and the `call_time_read` table. The sources in HQ can recreate
them.

## Known limits

- The caller is always read as the Starter. A Brand calling it would get the
  labels swapped; only the Starter's row should call it.
- A wall time that does not exist (inside a spring-forward DST gap) can come
  out an hour different from the staging test's `zonedToUtc`.
- A chat with no messages still costs one OpenAI read (then it is cached), as
  in the staging test.
- The cache keys on message ids, so an edit to the newest message keeps the
  saved answer until the next new message.
- The cache is per conversation, not per caller: if the Brand ever called it,
  it would get the Starter's saved answer (same `start_utc`).
- The kill switch path was checked off (unset); turning it on was not tried,
  because that needs a Xano environment variable change by the owner.
