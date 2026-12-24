# TalkJS chat themes

The chat UI renders inside TalkJS's own iframe, so no Webflow page style and no
CDN script in this repo can reach it. Its look lives in TalkJS-hosted **themes**,
and this folder is the source of truth for the two the site uses:

| Folder | Theme name on TalkJS | Where it renders |
| --- | --- | --- |
| `the-starters-3-0/` | `the-starters-3-0` | the `/messages` inbox (`v3/messages.js`) |
| `the-starters-3-0-profile/` | `the-starters-3-0-profile` | the message modal on `/hire/<slug>` (`v3/messages-profile.js`) |

Nothing in here is served over the CDN. These files exist so the chat's look is
reviewable, diffable, and rollback-able. The decision and its consequences are
recorded in **ADR 0004, "TalkJS chat themes are managed as code via the REST
API"** — it lives in the `starters-git` workspace at
`docs/adr/0004-talkjs-themes-as-code-via-rest.md`, one level above this checkout,
so it is deliberately not a link here.

## Folder format

Each folder is one theme, exported from `GET /v1/{appId}/themes`:

- **`<Component>.template`** — one file per entry in the theme's `files` map,
  named exactly as TalkJS names it. A `.template` file is the component's markup
  plus its `<style>` block; `layout.json` is the theme's global layout settings.
- **`theme.json`** — everything in the theme object that is *not* a file.
  Currently just `{"base": "default_v7"}`, the TalkJS base theme these extend.
- **`README.md`** — this file. The export/import tooling skips it and
  `theme.json`; every other file in the folder is sent as a theme file.
- **`tools/`** — the pipeline scripts (see "Tooling"). Skipped like the two
  above, and not a theme folder.

Two things are deliberately *not* sent, because the loader reads the working
tree rather than git:

- **Dotfiles.** One Finder visit leaves a `.DS_Store` behind, and without the
  filter it becomes a theme file — shipping binary junk or 400ing the PUT.
  `.gitignore` cannot help here; nothing in this path consults it.
- **Untracked files.** `promote-to-real.mjs` refuses to run when a theme folder
  holds a file git does not know about, and names it — an added file silently
  becoming "a live file was deleted" is not an acceptable failure mode.
  `--exclude-untracked` proceeds with them left out.

Promotion additionally refuses a folder that is **not clean at HEAD**
(`--allow-dirty` overrides). Without that, "only committed content ships" was
false in the ordinary case: `git ls-files` reports tracked-ness, so a
tracked-but-edited or staged-but-uncommitted file shipped while the evidence
file named a commit that did not describe it.

The format is lossless: rebuilding the payload from these files reproduces the
API's response byte-for-byte (`roundtrip-check.mjs`, below).

## Rules

1. **Do not edit these themes in the TalkJS dashboard.** The dashboard's copy is
   overwritten by the next PUT, silently and without a diff. Dashboard editing of
   these two themes is retired; change the files here instead.
2. **The committed export is the durable rollback.** A PUT replaces the whole
   theme (verified — see "PUT semantics") and TalkJS keeps no history, so
   "undo" means re-pushing content you still hold. There are two layers: a
   snapshot file, which is faster and captures themes this folder does not
   track, and this folder, which survives a lost laptop. Neither is optional —
   the snapshots live in `.scratch/`, outside git, and a recovery plan that
   depends on one machine's untracked directory is not a plan.
3. **The API bypasses the dashboard's Test → Publish safeguard.** A PUT lands on
   live instantly. Every change therefore goes to a **clone theme** first
   (`…-qa`), passes the visual gate, and only then to the real names.
4. **The TalkJS secret key never enters this repo.** It lives only in
   `staging-qa/.env`, which sits outside every git checkout. No script here, and
   no script anywhere in this repo, may contain it.

## PUT semantics (verified 2026-08-14, not assumed)

`PUT /v1/{appId}/themes` takes a map of theme name → theme object.

- **Between themes it merges per key.** Themes you don't name are untouched.
  Verified by pushing two clones and re-reading all 11 pre-existing themes
  byte-for-byte afterwards.
- **Within a theme it replaces wholesale.** A PUT carrying only one file *drops
  every other file in that theme*. Always send the complete file set — which is
  what the tooling does, since it reads the whole folder.
- **A `null` value deletes that theme.**
- There is no per-theme endpoint: `GET /v1/{appId}/themes/<name>` is a 404, and
  `?names=` is ignored. It's the whole collection or nothing.

## Tooling

Split by what a rollback needs, which is the only line that matters here:

| Where | Scripts | Why there |
| --- | --- | --- |
| `talkjs-themes/tools/` (this repo) | `get-themes`, `export-themes`, `roundtrip-check`, `put-clones`, `promote-to-real`, `restore`, `selftest`, `lib` | Release-critical. A rollback that exists on one laptop is not a rollback, and a fresh clone must be able to run every step this README documents. |
| `staging-qa/talkjs-theme-rig/` (local-only) | `compare-themes`, `identity-gate`, `typing-gate`, `verifier-*` | QA gates. They drive a real browser through the Playwright harness, so they live with it. |

`restore`, `export-themes` and `roundtrip-check` in `staging-qa/talkjs-theme-rig/`
are now **stubs that refuse and point here**. They used to resolve the snapshot
from a hardcoded dated path and ignore `--snapshot`, so reaching for the
familiar name mid-incident returned a confident exit 0 having restored a
week-old account.

Every script here reads `TALKJS_SECRET_KEY` from the environment and contains
no secret of any kind. This machine keeps that key in `staging-qa/.env`, which
sits outside every git checkout, so run the tools from `staging-qa/` and let
Node load it with `--env-file`. Nothing binds the tools to that folder — any
directory with a `.env` holding the key works — but do not put the key on the
command line, where it lands in shell history and process listings.

**Confirm word.** `--confirm` writes; `--yes` is accepted as an alias by all
three writing tools. Anything else is rejected rather than ignored, including
`--confirm --dry-run` together, which used to discard the `--dry-run` and write
to live.

**Exit codes** are distinct because "aborted safely" and "live is now wrong"
must never be the same number:

| Code | Meaning |
| --- | --- |
| 0 | dry run, no-op, or verified success |
| 1 | aborted before any write; the account was not touched |
| 2 | a PUT was sent and the outcome could **not** be established |
| 3 | live was mutated and verification **failed** — roll back |

## Workflow

```sh
cd staging-qa
unset PLAYWRIGHT_BROWSERS_PATH            # Cursor injects an empty browser cache
T=../starters-webflow/talkjs-themes/tools

# 1. snapshot every theme on the account (disaster recovery, stays out of git)
node --env-file=.env $T/get-themes.mjs

# 2. refresh this folder from that snapshot
node --env-file=.env $T/export-themes.mjs

# 3. prove the folder still reconstructs the live payload exactly
node --env-file=.env $T/roundtrip-check.mjs --live

# --- now edit the files in this folder, then: ---

# 4. push clones (…-qa) and assert no other theme moved
node --env-file=.env $T/put-clones.mjs --confirm

# 5. visual gate: same conversation, real theme vs clone, in a local rig
node --env-file=.env talkjs-theme-rig/compare-themes.mjs \
  --a the-starters-3-0 --b the-starters-3-0-qa

# 6. promote to the real names — read "Promotion" first, the ordering is load-bearing
node --env-file=.env $T/promote-to-real.mjs             # dry run, prints the diff
node --env-file=.env $T/promote-to-real.mjs --confirm   # add --allow-deletions if the
                                                        # diff shows files being removed
```

The gate compares the theme stylesheet rule-for-rule, the computed styles and
geometry of the message row, avatar, bubble, timestamp and header, and the
container screenshot byte-for-byte. For a no-change export it must report zero
differences; for a real edit, only the differences the change intends.

**On snapshot filenames.** `get-themes.mjs` names the file itself
(`full-themes-backup-<timestamp>.json`) and every other tool then resolves *the
newest snapshot in the directory*. Passing your own filename still works, but
it is no longer the documented path: the old flow invited you to invent a name
the tools did not know about, so a freshly taken snapshot sat there while
`restore` and `export` silently kept using an older one. `--snapshot <path>`
pins a specific file, and each tool prints which snapshot it loaded.

## Test app target

By default every tool talks to the **live** app (`LmYV8DIA`), exactly as
before. The staging site's chat uses the TalkJS **test-mode** app instead, and
`TALKJS_TARGET=test` points every tool there:

| Variable | Value |
| --- | --- |
| `TALKJS_TARGET` | `test` (unset means live; any other value is refused) |
| `TALKJS_TEST_APP_ID` | the test-mode app id; it must start with `t` |
| `TALKJS_SECRET_KEY` | that app's test key; it must start with `sk_test_` |
| `TALKJS_TEST_SNAPSHOT_DIR` | optional; a folder with `-test-app` in its name, outside the live one |

Each tool prints which app it targets (`talkjs target: TEST app t…`) before
it reads or writes anything, and refuses, with exit 1 and nothing sent, when:
the target value is unknown, the app id does not start with `t`, the key is
not a test key, `TALKJS_TEST_APP_ID` is set without `TALKJS_TARGET=test`, or a
test key is used on the live target. On the test target:

- `put-clones` and `promote-to-real` write the test app's themes only.
- Snapshots go to `.scratch/talkjs-chat-theme-test-app/` (beside the live
  folder, never in it) and their names end in `-test-app`. Evidence must be
  inside that folder. `restore` refuses a test snapshot on the live target and
  a live one on the test target; on the live target any path with `-test-app`
  in a folder or file name counts as a test snapshot.
- `export-themes` refuses to write into this folder, even with
  `TALKJS_THEMES_DIR` set: the committed folders are the live rollback.

Keep the test key in HQ secrets and inject it; never put it on the command
line. Dry run first, from the repository root:

```sh
hq secrets exec --only TALKJS_SECRET_KEY -- env TALKJS_TARGET=test TALKJS_TEST_APP_ID=t... node talkjs-themes/tools/put-clones.mjs
hq secrets exec --only TALKJS_SECRET_KEY -- env TALKJS_TARGET=test TALKJS_TEST_APP_ID=t... node talkjs-themes/tools/put-clones.mjs --confirm
```

`node --test talkjs-themes/tools/target.test.mjs` covers the guards with no
network.

## Promotion (step 6, the live cutover)

`promote-to-real.mjs` is the only tool that writes `the-starters-3-0` and
`the-starters-3-0-profile`. It pushes what is committed in this folder.

**Ordering is load-bearing: controller first, theme LAST.** Themes are stored
per TalkJS *app*, with no staging/production split, and both controllers
hardcode the theme name — so a PUT here is live for every member the instant it
lands. Ship and publish the controller that understands the new markup first,
confirm it loaded in production under the *old* theme, and only then promote.
The reverse order gives every member a UI wired to a controller that isn't
there yet, and TalkJS drops unhandled custom actions silently, so nothing
errors — it just quietly does nothing. The full ordered checklist is ticket 06
(`.scratch/talkjs-chat-theme/issues/06-cutover-live-verification.md`).

What the tool does before it writes anything:

1. Rejects unknown arguments, and refuses `--confirm --dry-run` together
   instead of picking one.
2. Reads the complete file map per theme. Refuses **untracked** files
   (`--exclude-untracked` proceeds with them left out) and refuses a folder
   that is **not clean at HEAD** (`--allow-dirty` overrides, and the report
   then records that the content matches no commit). That is what makes "only
   committed content ships" a fact: tracked-ness alone says nothing about
   whether the bytes match the commit the evidence file names.
3. Prints every resolved path — theme folder, snapshot directory, pinned
   snapshot, evidence directory — and where each came from, because all of
   them can be redirected by environment variables set in a `.env` nobody
   reads mid-incident.
4. GETs the account and prints the **exact diff** — files added, changed, and
   deleted, with line and byte counts. A PUT replaces a theme wholesale, so
   any file that exists live but not in the folder is a deletion, and
   deletions are **refused** unless `--allow-deletions` is passed. Deleting a
   live file is the one irreversible thing here and it is the one that used to
   have no gate.
5. Refuses a theme name that does not exist on the account (`--allow-new`
   overrides), warns when you promote one of the pair (the inbox and the
   profile modal would then disagree), and exits without touching the API when
   there is nothing to do.
6. Probes the snapshot **and** evidence directories for writability up front.
7. Re-reads the account immediately before the PUT and aborts if anything
   moved since the diff was computed — another session's write must not be
   captured in the rollback snapshot or blamed on this run.
8. Writes a **pre-PUT snapshot of every theme** to `.scratch/talkjs-chat-theme/`
   and reads it back. No verified snapshot, no promotion — that file is the
   rollback. It then writes `pre-put-plan.json` (targets, diff, snapshot path,
   rollback command) **before** the PUT, so a dropped connection or a Ctrl-C
   leaves a record naming the way back. `SIGINT`/`SIGTERM` print it too.
9. After the PUT, re-reads the account and proves each promoted theme is
   byte-identical to the folder *and* every other theme byte-identical to the
   snapshot, then writes the evidence JSON. A failed PUT is **verified**
   rather than assumed: a 502 from an intermediary after the origin applied
   the write looks identical to a rejection, so the account is re-read and
   what actually changed is reported.

A dry run takes a full snapshot too, into `.scratch/talkjs-chat-theme/dry-runs/`.
Snapshot resolution is a prefix match on a non-recursive listing, so a
rehearsal cannot be picked up as a rollback *by construction* — which matters
most in the sequence nobody plans: promote, notice something wrong, run a dry
run to inspect it, and have that rehearsal become the newest "rollback",
capturing the broken state. A no-op run writes no snapshot at all, because
there is nothing to roll back to.

It is a dry run unless `--confirm` is passed.

### Proving it works

`selftest.mjs` exercises the whole tool against a throwaway theme name
(`zz-selftest-promote`), because the promotion path cannot be rehearsed against
the real themes:

```sh
cd staging-qa
node --env-file=.env ../starters-webflow/talkjs-themes/tools/selftest.mjs
```

It seeds a real divergence (one changed file, one file that exists only live),
drives every refusal and the success path through the actual CLI, checks that
the deletion happened and that no other theme moved, deletes the throwaway, and
asserts the account and the real snapshot directory are exactly as it found
them. 23 checks, roughly ten seconds, safe to run any time.

## Clickable Identity contract (inbox theme only)

The inbox theme's chat-header photo, chat-header name and received-message
avatar are `<ActionButton>`s. Clicking one is answered by `v3/messages.js`,
which resolves the member id to a public profile slug and opens `/hire/`+slug
in a new tab. The two sides agree on exactly three things, so changing either
half without the other breaks the feature silently:

| | Value |
| --- | --- |
| action name | `starters-open-profile` |
| parameter | `data-member` on the button, arriving as `event.params.member` |
| channels | `ChatHeader` raises a **conversation** action, `UserMessage` raises a **message** action; the controller registers the same handler on both |

Rules the templates enforce, not the controller:

- Only the **other** participant is wrapped. Your own avatar stays a plain
  `<Avatar>`, so there is no button to click and no pointer cursor.
- The header buttons only render for a one-on-one conversation
  (`conversation.otherParticipants.length == 1`).
- The pointer cursor and the hover dim are declared **only** on the identity
  buttons, so an affordance never appears where a click cannot do anything.

The affordance is optimistic: the theme cannot know whether a member has a
published profile, so brands and profile-less starters show the cursor and the
click quietly does nothing (the resolver answers an empty slug). That trade-off
was decided in the grill; see the round's spec.

`data-member` is a single word on purpose. TalkJS turns `data-<key>` into
`event.params.<key>`, and a hyphenated key's arrival form is not documented.

### The slug is resolved when the conversation opens, not when you click

The controller listens for `onConversationSelected` (registered **before**
`mount()`) and resolves the other participant's slug then, caching it for the
page's lifetime. A click is then a Map read followed immediately by
`window.open`.

That is a correctness requirement rather than a speed one, and it constrains
the theme too. The handler is not in the click's own call stack and cannot be:
TalkJS's UI is cross-origin, so the action arrives over postMessage in a later
task, carrying a transient activation forwarded to the parent window. WebKit
budgets that forwarding at about a second, shared with TalkJS's own dispatch,
so a tab opened after the ~2.5s resolver round-trip is refused on Safari and
iOS — silently, with no error to catch. If you ever add another identity
surface, it must raise the same action with the same `data-member`, so it is
served by the same cache entry and stays a Map read rather than a request.

Register before `mount()` because it is the only ordering that cannot lose the
race, not because a later listener is guaranteed to miss the event: measured,
listeners added pre-mount, at mount and +50ms all received the first selection
event, and only one added +3s later missed it.

The two accessible names in this theme (`View <name>'s profile`, on the header
photo and on the message avatar) exist because those buttons wrap only an
image. Do not replace them with `ariaLabel` on the ActionButton: unknown props
become `data-*` attributes, and would arrive in `event.params`.

The profile-modal theme (`the-starters-3-0-profile/`) deliberately has **no**
click wiring — that chat already sits on the person's profile page.

### A parser trap worth remembering

TalkJS parses the whole `.template` file, comments included. A comment
containing something that looks like a tag — `/hire/<slug>`, "as a `<span>`" —
opens an element that is never closed, and the theme fails to compile with
`Unexpected close tag` pointing at the last line of the file. TalkJS then
silently renders its **default** theme instead of erroring in any visible way.
Write `[slug]`, not `<slug>`, in template comments.

`tools/lint-templates.mjs` refuses to push a theme whose comments contain a
tag, and **every** script here that writes themes from these files runs it
first: `tools/put-clones.mjs` and `tools/promote-to-real.mjs` in this repo, and
`put-geometry-clones.mjs` plus `put-clones.mjs` in the `staging-qa` rig.
`tools/restore.mjs` deliberately does not — it replays a snapshot that already
compiled, and the rollback path must not grow a new way to fail. A gate wired
into only one push path would not close this trap; it cost two debugging rounds
before the lint existed.

The same lint also refuses a `date` format with a directive outside its known
list (`DATE_DIRECTIVES`: `%a %b %d %H %M %m %p %Y`). TalkJS prints a directive
it does not know as written, with no error; see "Date directives" below. Add a
directive to the list only after it has rendered on the test app.

### Reserve the avatar column with margin, never with row padding

`max-width` on a bubble is a percentage, and it resolves against the message
ROW's content box. Padding the row to reserve the dropped avatar's width
therefore shrinks the cap for exactly the rows that carry it, so a long grouped
bubble ends up narrower than its group's first bubble — a ragged far edge worth
16px at the desktop 50% cap and 27px at the 644px 85% one. The reservation is a
`margin` on `.message` for that reason. `staging-qa/talkjs-theme-rig/cap-gate.mjs`
measures it at both breakpoints.

## Call request card (inbox theme only)

`UserMessage.template` draws a message whose custom data has `type`
`call_request`, a known `status`, `startUtc`, `starterTz` and `brandTz` as the
call request card (US-005). The data is the card contract in
`docs/wiring/MESSAGES-CALL-REQUEST-CONTRACT.md`. Any other message, an
unknown status, or a card missing one of those fields stays a normal bubble
showing the message text.

**Design source:** Jerico's Figma file `QPZC8rJROId5dr19xKosjq`, page
`11185:37610` "Call Request Updates" (Brand side `11183:1800`, Starter states
`11182:1774`). It replaced the earlier HTML mockup on 2026-12-18. The card
follows the frames' sizes, colours and copy; the state map below names the
frame for each status.

| | Value |
| --- | --- |
| Book this call | action `starters-call-request-book` |
| Decline | action `starters-call-request-decline` |
| Join | action `starters-call-request-join` |
| parameters | none: the controller reads the card from `event.message` (the adapter's `fromMessageAction`) |
| channel | message action (`inbox.onCustomMessageAction`), wired by the Messages controller in US-006 |

Until the controller handles them, TalkJS drops the actions silently.

### State map

The Starter always sends the card, so `sender.isMe` means the viewer is the
Starter. `{name}` is the other person's name (`the Brand` when the theme
cannot tell).

| Status | Figma frame | Brand sees | Starter sees |
| --- | --- | --- | --- |
| `open` | Ready to book `11183:1807`; Starter: E `11182:1926` | calendar icon, "Call request", date, "6:00 PM · your time", video icon "Video call · link sent when booked", **Book this call**, **Decline**, "Book by {time}" | sky-blue border, "Call request sent", date, time, the video line, yellow pill "Waiting for {name} to book", "Closes {time}" |
| `booked` | Booked `11183:1880` | green "ok" calendar, green "Call booked", date, time, "Free Call · 30 min · Video call" or "Paid Call · 60 min · Video call" from `callType` ("Video call" without it) | the same |
| `booked` + `bookingState` `pending` | none (the open card's pill) | the booked card, yellow pill "Waiting for {name} to confirm" | "Waiting for you to confirm" |
| `booked` + `bookingState` `confirmed` + `joinUrl` | none (Booked's "Add to calendar" button) | the booked card and **Join** | the same |
| `booked` + `previousStartUtc` | Booked call moved `11191:1988` | "Call moved", the new time, "Was {old time}" struck out | the same |
| `slot_taken` | Slot taken `11183:1971` | "Call request", date, time, silver pill with the alert icon "This time is no longer free", "We let {name} know so they can send a new time." | "Send {name} a new time." |
| `call_cancelled` | Booked call cancelled `11191:1976` | "Call · Cancelled", struck-through date, who cancelled it (`cancelledBy`), and for a Paid Call "Refunds follow the usual booking policy." | the same without the refund line |
| `replaced` | Replaced `11183:1932` | "Call request · Replaced", struck-through date, "{name} sent a new time below." | "You sent a new time below." |
| `cancelled` | Starter cancelled `11183:1901` | "Call request · Cancelled", "{name} cancelled this request." | "You cancelled this request." |
| `declined` | Brand declined `11183:1913` | "Call request · Declined", "You declined this time." | "{name} declined this time." |
| `expired` | Closed: Brand `11183:1960`, Starter F `11182:1971` | "Call request · Closed", "Booking closed 24 hours before the call. Ask {name} for a new time." | "Booking closed 24 hours before the call. {name} didn't book." |

The words with no Figma frame wait for Jerico's OK; the list is in the wiring
guide, "What each person sees". `tools/render-card.mjs` runs the card's own
markup without TalkJS, and `tools/call-card.test.mjs` uses it to check every
row above for both people. It accepts only the template language already
proven on TalkJS, so a new filter or operator fails there first.

Closed cards (`replaced`, `cancelled`, `declined`, `expired`,
`call_cancelled`) strike through the date and fade the date and time. "24 hours" is JP's notice rule
(2026-12-22); Figma draws "2 hours". It appears only when the card's own
`closesUtc` is at the same clock time on the weekday before `startUtc`;
otherwise the copy reads "Booking closed before the call", so a card sent under
the old 2 hours, or across a clock change, never shows a wrong number.

Width follows the frames: the Brand's cards are 300px (Ready to book
`11183:1807`) and the Starter's are 272px (E `11182:1926`, F `11182:1971`;
G `11191:2163` draws no card). The Starter always sends the card, so the
272px rule is on the `by-me` row. At 644px and below every card is 272px.

### What the Figma frames show that the card leaves out

- **Actions with no contract action or link yet:** the Starter's "Cancel
  request" (E), "Send a new time" (F and the declined card), and the booked
  card's "Add to calendar", "Reschedule" and "Cancel". Drawing them would give
  buttons that do nothing. The Starter's Change and Cancel stay in the row
  above the message field (US-004).
- **Join only from 10 minutes before the call:** a template has no clock. Join
  shows once the call is confirmed, and the page says when it opens. It is an
  action, not a link to `joinUrl`, because anyone in the chat can forge a card.
- **"Card declined at booking"** `11191:2028`: a booking modal, not a card.
- **Call length on an open card:** the Figma open card has none; only the
  booked card names the call type and length.
- **Hover colours:** not in Figma. Book this call darkens to `#404040`;
  Decline fills black with white text. Focus ring and pointer come from the
  theme's base `button[data-action]` rules.

### Icons

The four icons are Jerico's Figma SVGs, kept in
`talkjs-themes/assets/call-request-card/` (`icon-cal.svg` 12px,
`icon-calok.svg` 12px, `icon-video.svg` 14px, `icon-alert.svg` 14px). A theme
cannot host files, so
the CSS draws each as a percent-encoded `data:image/svg+xml` background on a
span the size of the SVG, never scaled. `tools/call-card.test.mjs` decodes
each data URL and checks it matches its asset file, so change the SVG file
and the CSS together.

### Facts the card is built on

- **Time.** TalkJS's `date` filter reads the ISO string in `startUtc` and
  formats it in the viewer's own device timezone. It ignores a timezone
  argument, so the card passes none. Proven on the test app on 2026-12-18: the
  same card read 5:00 PM (book by 3:00 PM) in a browser set to Asia/Dubai and
  8:00 AM (book by 6:00 AM) in one set to America/New_York, and a card whose
  `brandTz` was America/New_York still showed Dubai time in the Dubai browser.
  So "your time" is true for both people, and the card's `starterTz` and
  `brandTz` never change what it shows.
- **Date directives.** TalkJS's filter does not know the no-padding flag:
  `%-e` and `%-l` rendered as written on the test app. A directive it does not
  know is printed as is, with no error. The card uses only `%a %b %d %H %M %p`
  and `%Y-%m-%d`, and strips the leading zero with `plus: 0` (day) and
  `plus: 11 | modulo: 12 | plus: 1` (12-hour clock), so it reads
  "Thu, 17 Dec" over "5:00 PM · your time". Check any new directive on the
  test app first.
- **No clock.** A template cannot read the time, so a card goes grey only when
  JP's backend edits its status (`expire` and the others).
- **No action menu** on a card, so nobody can delete or edit the message that
  JP's backend edits.
- **Origin.** The theme's message has no origin field, so a card a browser
  forged looks the same as one JP's backend sent. JP's endpoints are the guard.
  A card forged by the Brand shows the buttons to the Starter, so the
  controller (US-006) must create the adapter with the viewer's `role`, which
  answers `not_allowed` to the wrong person's click.
- **Timezones on the card.** `starterTz` and `brandTz` only take part in the
  completeness check (a card without them stays a plain bubble, as the
  adapter's `parseCard` refuses it). They never reach the date filter, so a
  forged or invalid zone cannot break the card's time.
- **Style block.** No raw `<` anywhere in the card CSS or its comments; the
  theme parser reads the style block as markup. `tools/call-card.test.mjs`
  checks this.
- The profile modal theme (`the-starters-3-0-profile/`) has no card; it shows
  the message text.

## Restore

If a PUT lands something wrong, re-push from a snapshot (the key comes from
`staging-qa/.env` via `--env-file`, never on the command line):

```sh
cd staging-qa
T=../starters-webflow/talkjs-themes/tools
node --env-file=.env $T/restore.mjs the-starters-3-0 the-starters-3-0-profile            # dry run
node --env-file=.env $T/restore.mjs the-starters-3-0 the-starters-3-0-profile --confirm
```

**Name the themes that are actually wrong.** `--all` exists and restores every
theme in the snapshot, but it also reverts any unrelated theme another person
legitimately changed since the snapshot was taken — a recovery with a wider
blast radius than the incident. A failed promotion prints a scoped, fully
qualified restore command; use that one.

It uses the newest snapshot unless you pass `--snapshot <path>`, and echoes
which one it resolved along with the environment variables that could have
redirected it. After a promotion that actually wrote, the newest is the pre-PUT
snapshot that promotion took, which is the state you want back. A promotion
that turned out to be a no-op writes no snapshot, so in that case the newest is
whatever came before. The script re-reads the account afterwards and fails
loudly if anything did not come back identical.

### If there is no snapshot at all

Then `restore.mjs` cannot help you — it says so and points here. This folder is
the fallback, and `promote-to-real.mjs` is the tool that pushes it back under
the real names:

```sh
cd staging-qa
node --env-file=.env ../starters-webflow/talkjs-themes/tools/promote-to-real.mjs           # shows the diff
node --env-file=.env ../starters-webflow/talkjs-themes/tools/promote-to-real.mjs --confirm
```

It never reads a snapshot to do this — it reads the committed folder and the
live account — and it takes a fresh pre-PUT snapshot on the way, so the
recovery run also restores the thing that was missing. Check out the commit you
want first: what it pushes is whatever this folder contains.

## Clone themes on the account

`the-starters-3-0-qa` and `the-starters-3-0-profile-qa` exist as QA targets.
They currently carry this folder's edits while the real theme names still carry
the pre-change look; the cutover to the real names is the last step of the
round. Nothing in production points at the clones — they are only ever loaded by
the local rig or a dev-tunnel build of the page controller.
