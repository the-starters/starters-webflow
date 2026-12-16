# Edit Profile v2 Calls tab wiring

`v3/edit-profile-calls.js` runs the Calls tab of "Edit Profile v2", the staff-only draft page
`/starter-edit-profile-test` (JP 2026-11-12, decisions 1a + 2a). It loads the Starter's saved availability,
Free call and Paid call into the calls editor and saves each change ("Changes to your calls save as you make
them"). A dashboard modal (built separately) sends Starters with no calendar or no Stripe to this tab.

Until go-live, the live `/starter-edit-profile` is not changed: it keeps `v3/free-call-settings.js` and
`v3/paid-call-settings.js`. This module boots there only when the page loads the staff guard or carries the
release marker (see "Release marker (go-live)").

**Paid call across a calendar change (2026-12-15).** `grants/delete/v3` (#1660) also deletes the Paid call, and
#12047 puts back only the Free call. Connect, Switch and Disconnect read the active Paid call
(`starter/paid-call-settings/get/v3`) before the delete and create it again (`upsert/v3`, key
`paid-call-calendar-transition:*`, `expected_revision: 0`) after #12047. A failed read stops before the delete.
The terms
(title, price, length) also stay in localStorage `starters-paid-call-keep:<member>` for up to one hour. They
are cleared only when the Starter turns Paid off on this page, when this code has put the call back and read it
again, after one hour, or when the delete is refused for active calls and this try read the terms from an active
Paid call. A Paid save with Paid on replaces kept terms with the saved ones (same expiry). A Paid call that is
already on when the page loads or the pop-up ends does not clear them, because the delete can still be running. So
a Paid call turned off on another page or device within that hour can come back when Edit Profile opens in the
first browser (accepted, 2026-12-16). So a timeout, a failed step or a closed pop-up is finished
by the first tab, the next Edit Profile load or the next calendar change. A Stripe status older than 24 h is read
again first (`stripe_connect/status/v3`), because fn 280 takes a Paid call with an old status off the public
profile. A restore that fails twice keeps the new calendar and shows the Starter that the Paid call is off
(signal `reason: 'paid-not-restored'` on `calendar-connected`). Deploy `calendar-google-connect.js`, `onboarding-calendar.js` and
`edit-profile-calls.js` with the same tag: an older file on either side works but does not keep the Paid call.

## Status

- Code only. Nothing is pinned in Webflow, and the Designer markup below is not complete yet.
- `onboarding/calendar/ensure-default/v3` (#12047) is staff-gated on the server. Only staff accounts can save
  hours on this page until that gate is removed.
- The Free and Paid settings endpoints are live. A staff test on this page writes real settings for the
  signed-in member. Use a test Starter (Memberstack "Login as Member").

## Install (page head, pinned tag, in this order)

```html
<script src=".../v3/staff-preview-guard.js" data-fallback="/starter-edit-profile"></script>
<script defer src=".../v3/profile-calls-step.js"></script>
<script defer src=".../v3/calendar-google-connect.js"></script>
<script defer src=".../v3/onboarding-calendar.js"></script>
<script defer src=".../v3/onboarding-stripe-view.js"></script>
<script defer src=".../v3/onboarding-v2-stripe.js"></script>
<script defer src=".../v3/edit-profile-calls.js"></script>
```

`onboarding-calendar.js` does not boot on this path. It only exposes `window.StartersOnboardingCalendar`
(save, Google connect, `fromItems`), which this module uses. `onboarding-stripe-view.js` and
`onboarding-v2-stripe.js` boot on this path for the Stripe card.

Do not pin `calendar-google-connect.js` here until the return URIs below are in place.

## Boot

| Module | Boots on |
| --- | --- |
| `edit-profile-calls.js` | `/starter-edit-profile-test` and `/starter-edit-profile` only: staging `https://the-starters-3-0.webflow.io`, or `thestarters.com` / `www.thestarters.com` when the page also loads `v3/staff-preview-guard.js` or carries the release marker |
| `onboarding-v2-stripe.js`, `onboarding-stripe-view.js` | the same rule, on both Edit Profile paths and the onboarding pages |
| `profile-calls-step.js` | its route list (includes `/starter-edit-profile-test` and `/starter-edit-profile`); the edit editor mounts only on a root with `data-calls-step-context="edit"` |

`/starter-edit-profile` follows the same rule; on go-live day the release marker replaces the staff guard
(see below). Every other path starts nothing and sends no request.

## Markup contract

Root: `[data-calls-step="root"][data-calls-step-context="edit"]`. The module uses the first root on the page.

Deep link: when the URL hash is exactly `#calls` (the dashboard setup gate uses
`/starter-edit-profile-test#calls`), the module opens the Webflow tab that holds the root. Keep the root inside
a Webflow Tabs pane; the module clicks the tab link with the same `data-w-tab` value as that pane.

Already authored:

| Element | Attribute |
| --- | --- |
| Free row | `[data-call-settings-service="free"]` |
| Free switch | `input#free-consulting-calls[data-call-settings-input="enabled"]` (checkbox) |
| Free description | `input#free-call-description[data-call-settings-input="description"]` (authored maxlength 60; `profile-calls-step.js` sets 140, the server limit) |
| Paid row | `[data-call-settings-service="paid"]` |
| Paid switch | `[data-call-settings-input="enabled"]` |
| Paid title | `#paid-call-description[data-call-settings-input="title"]` (3 to 140 characters; `profile-calls-step.js` sets maxlength 140) |
| Paid price | `#paid-call-rate[data-call-settings-input="price"]` (whole dollars, 1 to 1000) |
| Panels | `[data-call-settings-element="panel"]` in each row |
| Hours | `[data-calls-step-element]` availability, days, windows, window, extra, extra-days, error, calendar, calendar-none, calendar-connecting, calendar-connected; `[data-calls-step-input]` timezone, window-start, window-end, extra-start, extra-end; outputs live-tag, timezone-now, calendar-tag, calendar-title, calendar-body; day buttons `[data-day]` |

### Jerico must add (Designer)

1. `[data-calls-step-action="add-window"]` — "Add hours" button (under the windows list).
2. `[data-calls-step-action="remove-window"]` — the remove button in the window row template. Confirm it is
   present: the editor needs it on every row and fails without it.
3. `[data-calls-step-action="add-extra"]` — "Add hours on other days" button.
4. `[data-calls-step-action="remove-extra"]` — remove button inside `[data-calls-step-element="extra"]`.
   Keep `[data-calls-step-element="extra-days"]` inside the extra block too: the editor copies the whole block for
   Additional days blocks 2..n (2026-12-02) and marks each copy with `data-calls-step-extra-copy`.
5. `[data-calls-step-action="connect-google"]` — "Connect Google Calendar" button inside
   `[data-calls-step-element="calendar"]`, outside `calendar-connected`.
6. `[data-calls-step-action="switch-calendar"]` — inside `[data-calls-step-element="calendar-connected"]`.
   Runs the same Google flow; the shared module replaces the old grant.
7. `[data-calls-step-action="disconnect-calendar"]` — inside `calendar-connected`. Runs the shared
   Disconnect in `onboarding-calendar.js` (`wireDisconnect`, same as Build Profile): hours check, confirm,
   `starter/get_by_memberstack/v3`, `grants/delete/v3` (#1660) for the Google grant, then #12047 with the
   hours and the Free switch so the platform calendar comes back (#12047 runs once more if it fails). A 400
   "resolve pending and upcoming calls" keeps Google and shows "You have Requested or Confirmed calls…".
   The page never leaves; an authored `href` is not followed. After the grant is removed, the hours, Free and
   Paid settings are read again. The paid call is created again on the platform calendar; if that fails it
   shows as off with a message.
8. `[data-call-settings-output="status"]` — one short text element in each of the Free and Paid rows. It
   shows "Saved.", the blocker reason (for example "connect Stripe on your dashboard first") or the error.
   A Stripe reason (not linked, or charges off) also gets a script-made link
   `a[data-call-settings-output="stripe-link"]` "Go to Stripe setup" to `/starter-dashboard#stripe`; the
   dashboard setup gate scrolls staff to the Stripe card on that hash (JP 2026-11-17).
9. Optional: `[data-calls-step-output="stripe-tag"]` inside the calls root mirrors the Stripe state
   ("Not connected", "Waiting for Stripe", "Verifying", "Connected").
10. `[data-calls-step-action="save-calls"]` — the "Save" button (Kaeser 2026-12-03: same as the other Edit
    Profile sections; JP: keep save-as-you-go). Put it inside the calls root or below it in the same Webflow
    tab pane (`[data-w-tab]`). It can be a native `<button>` or a button component that wraps one; the
    script disables the native button and sets `aria-disabled` / `aria-busy`. A click never submits a form
    or follows a link.
11. `[data-calls-step-output="save-status"]` — one short text element next to the Save button (same area
    rule as item 10). It shows "Saving…", "All changes saved.", "Some changes were not saved. Check the
    messages above." or "We couldn’t save your changes. Please try again.".

No Stripe block on this page (Jai 2026-11-14 "A"). Starters set up Stripe on the dashboard Stripe card; the
Paid row's Stripe reason links there through `/starter-dashboard#stripe` (item 8).

### State attributes (style hooks)

| Attribute | On | Values |
| --- | --- | --- |
| `data-edit-calls-state` | calls root | `loading`, `ready`, `error` (load failed; nothing saves) |
| `data-edit-calls-hours` | calls root | `saving`, `saved`, `error` |
| `data-edit-calls-state` | each `[data-call-settings-service]` row | `saving`, `saved`, `blocked`, `invalid`, `error` |
| `data-edit-calls-save` | calls root | `saving`, `saved`, `error` (a Save result), `changed` (a change after the last Save or during it, or a Stripe/calendar retry after it) |

## Data flow

| Action | Request (all with the trade-token Bearer, `api:tCpV3oqd` unless noted) |
| --- | --- |
| Load | `POST starter/get_by_memberstack/v3` (hours, timezone, `nylas_grant_id`, `nylas_grant_email`), `GET starter/free-call-settings/get/v3`, `GET starter/paid-call-settings/get/v3`, then `editor.load()`. Calendar shows connected only when `availability.manager === 'calendar'` and `nylas_grant_id` is set. |
| Time zone | #12047 sets the zone only when none is saved. When a zone is saved and the select differs, the hours save first sends `POST starter/set_timezone/v3` (#1578) `{member_id, timezone}`. #1578 moves every active Nylas config (`event_booking.timezone` and row `booking_context.timezone`) and then the row, or refuses and changes nothing (for example "You have upcoming calls..."). On a refusal the select goes back to the saved zone, the server message (HTTP 400) or a generic time zone message shows, and #12047 is not called. Opt-in through the shared controller settings `savedTimezone()` and `onTimezoneSaved(zone)`; Build Profile does not pass them. |
| Hours | Any day, window, extra or timezone change, after 0.8 s and only when the hours are valid: `POST onboarding/calendar/ensure-default/v3` (#12047) `{member_id, availability: {items}, in_timezone, offer_intro_call}` with `offer_intro_call` = the Free switch. Items use the `toItems()` format. Saved dashboard day overrides (uuid or `override-<timestamp>` keys) are sent back unchanged, except that an override loses any weekly day the Starter unticks and is dropped when none remain; as on the dashboard, `general` and window `defaultDays` hold the full weekly days and their `days` leave out the days those overrides claim. |
| Free on | `free-call-settings/upsert/v3` `{config_id, description, expected_revision, idempotency_key}`, then a readback (active, 30 min, $0, same description, except the kept-description case in [Free call settings](FREE-CALL-SETTINGS-WIRING.md)). With no calendar or hours yet, the hours save first (this sets the platform calendar). Description typing saves after 1 s while the switch is on. |
| Free off | `free-call-settings/disable/v3` `{config_id, expected_revision, idempotency_key}`, then a readback (no active service). |
| Paid on | With no active service, the readiness check first: calendar and hours, Stripe linked, charges enabled, status fresh (the Stripe reason points to the dashboard, Jai 2026-11-14 "A"). Then the title and price check. Then `paid-call-settings/upsert/v3` `{config_id, title, price_cents, duration_minutes: 60, expected_revision, idempotency_key}` and a readback. A blocked switch stays on and saves when the calendar or Stripe changes. |
| Paid off | `paid-call-settings/disable/v3`, then a readback. |
| Save button | Cancels the queued autosaves. Hours: when they changed since the last good save or the last save failed, the same #12047 save (an hours autosave already sending the latest hours is awaited, not sent again); invalid hours are not sent and the reason shows. Then the same Free and Paid saves (each reads back; an unchanged service is not written). "All changes saved." only when the hours and both rows end `saved`; a blocked, invalid or failed row gives "Some changes were not saved." One Save at a time; disabled until the load succeeds. |
| Leave page | While an autosave is queued or a save runs, `beforeunload` asks the browser to confirm. |
| Google | `grants/oauth/v3` (#1456) with `redirect_uri` = this page; the pop-up returns here and `calendar-google-connect.js` finishes it: `grants/add/v3` (#1457) first; only its "replace" refusal removes the current grant (`grants/delete/v3`) and adds again; then #12047. A Google account used by another Starter (403) changes nothing and shows that reason. |
| Stripe | `api:KZf7nFnk` `stripe_connect/status/v3` and `start/v3` through `onboarding-v2-stripe.js`; it fires `starters:stripe-connect-state` on `document`, which this module reads. |

One writer per action: hours, Free and Paid each run one request at a time. A change made during a save runs
once after it. An unchanged Free or Paid service is not written again. Connect Google saves the hours itself
and cancels a queued hours autosave. Nothing saves before the load succeeds. The Save button uses the same
writers; it adds no endpoint and no second writer.

## Return URIs to add (before pinning `calendar-google-connect.js` here)

Google returns the pop-up to the page that started it. Add these to the Nylas application callback URIs and to
the redirect allowlist of `grants/oauth/v3` (#1456) and `grants/add/v3` (#1457):

- `https://www.thestarters.com/starter-edit-profile-test`
- `https://thestarters.com/starter-edit-profile-test`
- `https://the-starters-3-0.webflow.io/starter-edit-profile-test`
- `https://www.thestarters.com/starter-edit-profile`
- `https://thestarters.com/starter-edit-profile`

## Release marker (go-live)

`<meta name="starters-calls-release" content="live">` in the page head is the go-live switch (JP 2026-12-07).
With it, the Calls modules (`edit-profile-calls.js`, `onboarding-calendar.js`, `onboarding-stripe-view.js`,
`onboarding-v2-stripe.js`, `profile-calls-step.js`) boot for every Starter without the staff guard, and
`/starter-edit-profile` is a boot route next to `/starter-edit-profile-test`. The dashboard setup gate shows to
every Starter missing an item and links to `/starter-edit-profile#calls`. No marker means no change: the staff
guard rule and the `-test` link stay as they are.

The marker is added to `/starter-edit-profile`, `/build-profile/consult`, `/build-profile/full-profile` and
`/starter-dashboard` only on go-live day.

On each moved page (`/starter-edit-profile`, `/build-profile/consult`, `/build-profile/full-profile`), the
fail-closed `staff-preview-guard.js` script and the noindex meta are removed in the same head edit that adds the
marker; a kept fail-closed guard sends every non-staff Starter to its fallback. The dashboard keeps its
flag-mode guard (`data-mode="flag"` never hides or redirects).

Go-live prerequisites outside this repo:

- Xano #12047 (`onboarding/calendar/ensure-default/v3`): its staff gate (`adminops/staff/require_staff_v1`) is
  removed on go-live day BEFORE the marker is published (draft, readback, Publish Now).
- Xano #1456/#1457 return allowlists already include `/starter-edit-profile`, `/build-profile/consult` and
  `/build-profile/full-profile` on staging, apex and www (checked 2026-12-07).
- Nylas application callback URIs for the live paths are proven by one staff Google connect on each moved page
  at the go-live staff check.

## Known gaps and risks

- #12047 and the Free/Paid endpoints may both act on the Free service: #12047 receives `offer_intro_call`. The
  Free switch remains the only writer this module calls for Free on/off; confirm what #12047 does with
  `offer_intro_call: false` before release.
- #12047 must accept the kept dashboard item keys (for example `override-<timestamp>`) in `availability.items`.
- Changes made while the page is still loading are replaced by the saved data.
- Disconnect goes to the dashboard. A deep link to its calendar section does not exist yet.

## QA (staging, then production with the staff guard)

1. Log in as a test Starter. Open the Calls tab: the saved hours, timezone, Free and Paid values show.
2. Change a day: one #12047 request after the pause; reload shows the change.
3. Free on/off and description; Paid on with no Stripe shows the Stripe reason; connect Stripe and the Paid
   call saves.
4. Connect Google: the pop-up returns to this page and closes; the calendar shows connected.
5. Open `/starter-edit-profile` and `/starter-dashboard`: no request from this module.
6. Save button: change a day and click Save at once: one #12047 request, then "All changes saved."; reload
   shows the change. Turn Paid on with no Stripe and click Save: "Some changes were not saved.". Click Save
   twice fast: one request. Change a day and close the tab before the pause: the browser asks to confirm.
