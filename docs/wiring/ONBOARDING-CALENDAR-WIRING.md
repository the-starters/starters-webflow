# Onboarding v2 calendar step wiring

> **2026-11-12: availability moved to Build Profile** (Jai: availability is set during Build Profile, not
> onboarding). Jerico removed the calendar step from `/starter-onboarding-v2`; its Stripe step is now step 5.
> The onboarding context below stays in the code for rollback only. See "Build Profile context".

## Switch with the calls kept

Added 2026-12-16. When `grants/add/v3` (#1457) refuses to bind over the current grant ("requires preservation
mode"), `calendar-google-connect.js` sends the same hosted grant again with `in_preserve_bookings`,
`in_replace_grant_id` and `in_transition_id`. The server (fn 4946) keeps the old grant and its calls and moves the
Free and Paid offers, so no real `grants/delete/v3` and no #12047 run. The first plain request must stay: it finds
an account of another Starter before a switch starts.

- Transition IDs stay in localStorage `starters-calendar-switch:<member>` as
  `{v: 2, switches: [{transitionId, from, to}]}`, because the server finishes a half-done switch only for the same
  ID. A switch to another account adds an entry and keeps the earlier ones. An old v1 entry (one switch) is still
  read. The entries are removed only when a switch completes, when the server proves that no switch is open, or
  after a successful real delete.
- `starter/get_by_memberstack/v3` can return `open_calendar_switch` for the owner:
  `{transition_id, status, phase, from, to, target, updated_at}`, or `null` when no switch is open. `from` is the old
  grant, `to` is the new grant (`null` while the server has none yet) and `target` is `calendar` or `platform`. When
  `from` is the current old grant and `to` is the returned account or `null`, the script sends that `transition_id`,
  before a kept ID for the same two calendars.
  So a browser that never held the ID (a second device, cleared storage) can continue the switch. A field with no
  `transition_id` or no `from`, or a switch to another account or to the platform calendar, does not give the ID to
  send. Any non-null `open_calendar_switch` object (used or not, also status `invalid`) still means a switch is open:
  a "not enabled" answer never leads to the older delete-and-reconnect way, and a return of the current grant reports
  `switch-open` without a dry run. A server that does not send the field, or sends `null`, changes nothing.
- Proof: `grants/delete/v3` with `{in_grant_id: <current grant>, in_dry_run: true}` changes nothing. "Complete the
  calendar switch before disconnecting" = a switch is open. Status 200 or the active-calls refusal = none is open.
  Any other or missing answer = unclear.
- The server setting (`calendar_booking_preservation_v1_enabled`, or one test or production member) is checked
  first. While it is off, the older delete-and-add way runs and open calls still block it. If an earlier ID is kept,
  the dry run must first prove that no switch is open.
- A refusal whose text has "Nothing was changed" (fn 4946 refused before any change and closed that switch) is
  final: no second request, no delete, no older way. Only that switch's ID is removed (other kept IDs stay), the
  signal is `reason: 'switch-refused'` with `detail` = the server's text, and the pop-up and the first tab both show it.
- Any other refusal of the switch leads to the older way only when the dry run proves that no switch is open and no
  answer in this try was lost or unclear.
- Otherwise nothing is deleted, the IDs stay, and the signal is `reason: 'switch-open'`: the Starter connects the
  same account again to finish.
- A return of the current grant first finishes its switch: the one in `open_calendar_switch` whose `to` is that grant,
  else its kept ID. Without both (for example a second browser and a server that does not send the field), the
  dry run stops it with `switch-open` when a switch is open; an unclear answer then continues as a normal reconnect.
- While a switch is open the server refuses changed hours, and #12047 answers only `step_failed:
  update_availability`. After a refused save, Connect Google runs the same dry run. If it says a switch is open,
  Google opens anyway and the hours are saved after the switch finishes; until then they stay on the page (and in
  the Build Profile draft). Next shows the switch message instead. If the dry run says no or is unclear, the hours
  error shows as before.

Disconnect is not changed.

## Build Profile context (JP 2026-11-12: 1a + 2a)

- Pages: `/build-profile/consult-test`, `/build-profile/full-profile-test` (staff test, staff guard pinned);
  `/build-profile/consult`, `/build-profile/full-profile` on go-live day, through the release marker and the
  #12047 staff gate removal ([Release marker (go-live)](EDIT-PROFILE-CALLS-WIRING.md#release-marker-go-live)).
- Markup: any calls root inside a Build Profile multistep step (`[data-form="step"]`) with no
  `data-calls-step-context`, or with `data-calls-step-context="build-profile"`. No marker is needed: a new
  attribute written through the Webflow Data API does not reach the published page, and full-profile uses the
  shared "Build Profile Calls Form" component. Next is the step's `[data-form="next-btn"]`.
- Calls editor: hours + Google + Free call switch. Superseded by JP 2026-11-16: the Paid row and the required
  Stripe card now show in Build Profile; see [Calls step wiring](../../v3/CALLS-STEP-WIRING.md) for the current
  Next rule. Until 2026-11-16 the Paid row and the Stripe card were hidden and Next needed valid hours only.
- Next: same #12047 save as onboarding, with `offer_intro_call` = the Free switch. Then the click reaches the
  multistep form.
- Hours on reload: each hours edit (inside
  `[data-calls-step-element="availability"]`) is kept in `localStorage` under
  `starters-build-profile-hours:<member id>` (hours fields only, 30-day limit) until Next or Connect Google
  saves. On load, one `starter/get_by_memberstack/v3` read sets the calendar status; then the draft, or with
  no draft the saved hours (`fromItems`, plus the Starter's timezone), fill the editor. An edit made before
  that read returns is kept and not overwritten. Onboarding v2 is unchanged.
- Connect Google: same pop-up flow; `redirect_uri` = the Build Profile page, and the intent stores
  `offerIntroCall` so the return keeps the Free choice. The Build Profile paths must be on the #1456/#1457
  allowlist and the Nylas callback URIs before `calendar-google-connect.js` is pinned there (done
  2026-11-12).
- Google return shapes: the live Nylas app uses hosted auth and returns `grant_id` + `success=true` (no
  `code`); the module sends that to `grants/add/v3` (#1457) as `in_grant_id`, and a classic `code` return as
  `code`, like the dashboard. A `grant_id` return without `success=true` writes nothing. A hosted return whose
  `grant_id` equals the Starter's current `nylas_grant_id` (same Google account reconnected) first finishes or
  checks for an open switch ([rules](#switch-with-the-calls-kept)); with none open it deletes and adds nothing and
  only re-runs #12047.
- Connected card. The card `[data-calls-step-element="calendar-connected"]` has two site Button instances whose wrapper
  carries the action attribute:
  - `[data-calls-step-action="switch-google"]` "Switch calendar" runs the same Connect Google flow
    (new Google account replaces the current one).
  - `[data-calls-step-action="disconnect-google"]` "Disconnect" checks the hours, asks to confirm, then
    `starter/get_by_memberstack/v3`, `grants/delete/v3` (#1660) for the current Google grant, then #12047
    with the hours, the Free switch and the Free description, so the platform calendar and the Free
    call come back, and the Paid call is put back
    ([rules](#paid-call-across-a-calendar-change)). #12047 runs once more if it fails. A 400 "resolve pending and upcoming calls"
    refusal shows "You have Requested or Confirmed calls on this calendar…" and keeps Google. The
    button shows its spinner (`data-opp-loading`) and its native button is disabled while it runs.
    The status is read again at the end.
  - Edit Profile v2 has its own `switch-calendar` / `disconnect-calendar` buttons
    (`edit-profile-calls.js`); it passes `disconnect-calendar` as `disconnectSelector` and runs this same
    Disconnect ([wiring](EDIT-PROFILE-CALLS-WIRING.md)).
- Scripts (page head, pinned, after the staff guard): `v3/profile-calls-step.js`,
  `v3/calendar-google-connect.js`, `v3/onboarding-calendar.js`, `v3/onboarding-v2-stripe.js` (after
  `profile-calls-step.js`).

## Paid call across a calendar change

Applies to Connect, Switch and Disconnect on Build Profile and Edit Profile. `grants/delete/v3` (#1660) also
deletes the Paid call, and #12047 puts back only the Free call, so these scripts put the Paid call back.

- Before the delete: read the active Paid call (`GET starter/paid-call-settings/get/v3`). If the read fails or
  the call cannot be kept, nothing is deleted. A 404 (no Starter profile row yet) counts as no Paid call.
- After #12047: when no Paid call is active, create it again with the same title, price and length
  (`POST starter/paid-call-settings/upsert/v3`, `expected_revision: 0`, key `paid-call-calendar-transition:*`).
  A Stripe status older than 24 h is read again first (`api:KZf7nFnk/stripe_connect/status/v3`), because the
  server hides a Paid call with an old status from the public profile.
- If that fails twice, the new calendar stays connected and the Starter sees that the Paid call is off. The
  pop-up signal is then `calendar-connected` with `reason: 'paid-not-restored'`.
- Kept terms: title, price and length stay in localStorage `starters-paid-call-keep:<member id>` for at most one
  hour. After a timeout, a failed step or a closed pop-up, the first tab, the next Edit Profile load or the next
  calendar change finishes the restore.
- The terms are cleared only when the Starter turns Paid off in Edit Profile in this browser, when this code has put the call back
  and read it again, after one hour, or when the delete is refused for active calls and this try read the terms
  from an active Paid call. A Paid save with Paid on replaces kept terms with the saved ones (same expiry).
- A Paid call that is already on does not clear the terms, because the delete can still be running. So a Paid
  call turned off on another page or device within that hour can come back when Edit Profile opens in the first
  browser (accepted).
- Release `calendar-google-connect.js`, `onboarding-calendar.js` and `edit-profile-calls.js` with the same tag.
  A mix with an older file works but may not keep the Paid call.

## Onboarding context (rollback only)

Staff-only preview on `/starter-onboarding-v2` (JP 2026-11-09). Step 5 "Set your availability" sat before
step 6 "Get paid" in both forms (Full and Consult).

## Markup (Webflow)

- Step block `[data-form-flow-element="step-5"][data-onboarding-calendar="step"]`.
- Inside: `[data-calls-step="root"][data-calls-step-context="onboarding"]` wrapping the
  "Build Profile Calls Form" component, and `[data-form-flow-button-group="step-5"]` with Back (secondary)
  and Next (primary) Button instances.

## Scripts (page head, pinned, after the staff guard)

`v3/profile-calls-step.js`, then `v3/calendar-google-connect.js`, then `v3/onboarding-calendar.js`.

Do not pin `v3/calendar-google-connect.js` until the Xano allowlist for `grants/oauth/v3` (#1456) and
`grants/add/v3` (#1457) and the Nylas callback URIs include the onboarding pages (released separately).

| Part | Rule |
| --- | --- |
| Calls editor | Onboarding context: hours + Google only. Call switches and the component Stripe card stay hidden. |
| Next | Validates hours, `POST api:tCpV3oqd/onboarding/calendar/ensure-default/v3` (#12047, staff-gated) `{member_id, availability: {items}, in_timezone, offer_intro_call}`: platform calendar if no Google calendar, hours, Free scheduler config, and with `offer_intro_call` the Free call turned on server-side. Adds `free_description` (trimmed `[name="free-call-description"]` from the closest `[data-form="multistep"]` or `form`) only when the Free switch is on and the field is not empty; otherwise the key is left out and the server uses the stored description. Connect Google sends the same body. Then the click reaches the form flow. |
| Connect Google | Reserves a pop-up in the click and saves first. `calendar-google-connect.js` posts `grants/oauth/v3` (#1456) with `redirect_uri` = this page (origin + path), writes localStorage `starters-google-connect-intent` = `{memberId, redirectUri, createdAt}`, and the pop-up opens Google. Google returns the pop-up to the same onboarding page; the first tab keeps its form state. The pop-up takes the Google return params (`code` or `grant_id`, see "Google return shapes" above) and `state` off the URL at load, accepts them only when `state` is the session member and the intent matches this member and page and is at most 15 minutes old, then: `starter/get_by_memberstack/v3`, then `grants/add/v3` (#1457) with the same redirect. For a hosted `grant_id` return the add runs first: a 403 "already connected to another Starter" stops with nothing removed, a "requires preservation mode" refusal tries the [switch with the calls kept](#switch-with-the-calls-kept) and only when that is off or proven not started removes the current grant (`grants/delete/v3`) and adds once more, and any other error changes nothing (an add without an answer is sent once more first). A `code` return (single-use) deletes the current grant first, then adds. Then `onboarding/calendar/ensure-default/v3` (#12047) with the stored items and timezone. If the add fails after a delete, #12047 runs again to put the platform calendar back; if only #12047 fails after the add, it is retried once. A cancel at Google writes nothing. The pop-up posts `{type: 'calendar-connected' \| 'calendar-connect-failed', memberId, reason?: 'taken' \| 'active-calls' \| 'paid-not-restored' \| 'switch-open' \| 'switch-refused'}` on BroadcastChannel `starters-calendar-connect-return` (`reason: 'taken'` only for the other-Starter refusal, which the step shows as "This Google account is already connected to another Starter"; `reason: 'active-calls'` only for the `grants/delete/v3` 400 refusal while the current calendar has Requested or Confirmed calls, which the step shows as "You have Requested or Confirmed calls on your current calendar…"; `reason: 'switch-open'` when a calendar switch is not finished or its state is unclear, which the step shows as "Your calendar switch didn’t finish…"; `reason: 'switch-refused'` when the server refused the switch before any change, with `detail` = the server's refusal text, which the step shows as is (only a text that says "Nothing was changed", up to 400 characters; otherwise "Your calendar was not switched. Nothing was changed and your calls are safe…"); `reason: 'paid-not-restored'` only on `calendar-connected`, see [Paid call across a calendar change](#paid-call-across-a-calendar-change)) and closes on success (on failure or `paid-not-restored` it stays open with the message). The step ignores other members and re-reads `starter/get_by_memberstack/v3` (also on focus and when the pop-up closes; a new click replaces the previous watcher). The dashboard deep link `/starter-dashboard?onboarding_calendar=connect-google` is no longer used by onboarding but stays in the dashboard for now. |
| Status | Google connected = `availability.manager === 'calendar'` with a grant. |

## Hours format (Jai: several windows in one day)

| Editor | Saved item |
| --- | --- |
| Window 1 | `general` {days, start, end, defaultDays} |
| Window 2..n | `window-<n>` {days, start, end, defaultDays, kind: 'window'} |
| Additional days block 1 | `override-onboarding` {days, start, end} |
| Additional days block 2..n | `override-onboarding-<n>` {days, start, end} (Jai 2026-12-02: more than one block) |

A day is in one place only: the main hours or one Additional days block. `fromItems` reads every
`override-onboarding` / `override-onboarding-<n>` key in number order; any other override key (dashboard day
overrides, for example `override-<timestamp>-<random>`) stays in `rest` and is sent back unchanged.

#1463 accepts separated windows on one weekday. The dashboard (`scheduling-availability-section.js`) treats
`kind: 'window'` items as added hours: they never take days from `general`, and an edit keeps the marker. A day
override replaces the whole day: it takes its days from `general` and every window (both return to `defaultDays`
when it is removed). A window with no days left is kept in memory but not saved, since #1463 rejects an empty window.

The module also exposes `window.StartersOnboardingCalendar` (`toItems`, `fromItems`, `createController`) without
booting. Edit Profile v2 uses it to read these items back and keep dashboard overrides
([wiring](EDIT-PROFILE-CALLS-WIRING.md)).

## Google return in Safari

Safari's tracking protection gives scripts from another domain (jsDelivr) an empty `location.search` after a
cross-site return. Without a copy, the calendar return is then lost with no message. Pages that load
`calendar-google-connect.js` or `scheduling-availability-section.js` need this line as the first script in the head:

`<script>window.__startersReturnSearch = location.search</script>`

Both scripts read the address first and the copy only when the address is empty, then remove the copy. Without
the line they work as before. Pages: `/starter-edit-profile`, `/build-profile/consult`,
`/build-profile/full-profile` and `/starter-dashboard`. The Stripe callback page has its own name for the same copy.
