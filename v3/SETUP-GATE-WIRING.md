# Setup gate frontend

## Dashboard gate (`v3/starter-setup-gate.js`, JP 2026-11-12 decision 1a, 2026-11-16 link-out per screen)

On `/starter-dashboard`, a Starter missing availability/calendar or Stripe sees the setup dialog on every visit
until both are done. The dialog uses the All Modals "Finish setting up your account" design and shows one
screen per missing item, availability first, then Stripe:

| Screen | Main button | Result |
| --- | --- | --- |
| `[data-setup-step="availability"]` | `a[data-setup-action="go-calendar"]` | Link to Edit Profile v2 › Calls (`/starter-edit-profile-test#calls`); the module sets the `href` |
| `[data-setup-step="stripe"]` | `[data-setup-action="go-stripe"]` | Kaeser 2026-11-18: when the first visible dashboard Stripe card has a visible `[data-stripe-connect-action="start"]`, clicks it in the same click (so the browser allows the Stripe tab) and closes the dialog. Otherwise (card loading, in review or in error) it closes the dialog, waits for the shared modal's `modal-close` event after the 300 ms fade-out (1 s fallback), scrolls to the first visible dashboard Stripe card `[data-stripe-connect-element="root"]` and focuses its visible `[data-stripe-connect-action="start"]` when that control can take focus (native button/link or `tabindex="0"`); otherwise it focuses the card root, adding `tabindex="-1"` only when the card has no authored `tabindex` (Jai 2026-11-14: Stripe stays on the dashboard) |
| `/starter-dashboard#stripe` | (no dialog) | Link from the Edit Profile v2 paid-call Stripe reason (JP 2026-11-17). For staff only: the dialog stays closed, the hash is removed with `history.replaceState`, and the page scrolls to the Stripe card once no `[data-stripe-connect-element="loading"]` shows inside it (10 s limit), with the same focus rule as `go-stripe` |

- `[data-setup-action="skip"]` ("Skip for now"): removed (Kaeser 2026-12-01). The module hides every authored Skip
  control and ignores its clicks. The dialog shows the first missing item; the next one shows on a later visit.
- Any `[data-modal-close]` closes the dialog for this visit only. Other `[data-setup-step]` screens (calendar,
  done) stay hidden.
- Legacy list markup still works: `[data-setup-missing="availability|stripe"]` items and `a[data-setup-action="go"]`.
- **Staff-only until launch:** load `v3/staff-preview-guard.js` with `data-mode="flag"` in the dashboard head
  (normal script tag, before this module). Flag mode never hides or redirects; this module runs only when
  `window.StartersStaffPreview` resolves `true`. Without the flag guard it does nothing. The release marker
  below lifts this.
- **Status:** `GET api:tCpV3oqd/starter/paid-call-settings/get/v3` → `readiness`. `availability` is missing when
  `availability_configured` or `calendar_connected` is not true; `stripe` when `stripe_connect_linked` is not true.
  Google Calendar is optional and never opens the gate. A failed read opens nothing.
- **Calendar action item:** the same read also controls the dashboard "Connect your calendar" action item. The
  module finds the button by `[calendar-connection-action]` or by its link to Edit Profile › Calls
  (`href="/starter-edit-profile#calls"` or the `-test` address), takes the closest `[data-action-element="item"]` or
  `.dash-hero_action-item`, and hides it when `availability` is not missing. It shows the item when `availability`
  is missing. A failed read leaves the item as authored. This also runs on a `#stripe` visit.
- **Dialog:** `dialog.modal_dialog[data-modal-target="starter-setup-required"][data-setup-gate]` on the dashboard,
  opened with `lumos.modal.open('starter-setup-required')` (`global-embeds/modal/modal.js`, live on all pages).
- **Taking turns with site pop-ups (Kaeser 2026-12-24):** when a pop-up added by `global-embeds/modal/modal-loader.js`
  (`[data-popup-loaded]`, for example Refer & Earn) is open, the dialog waits for the shared modal's `modal-close` event
  and opens once that pop-up has closed, if the page is still `/starter-dashboard`. The other way round,
  `global-embeds/modal/modal-campaigns.js` waits for an open `dialog[data-setup-gate]`, so keep that attribute on the
  dialog. Dialogs the Starter opens by hand are not waited for.

### Events (PostHog, 2026-12-16)

| Event | When | Properties |
| --- | --- | --- |
| `v3_setup_popup_opened` | The dialog opens | `step` (`availability` or `stripe`) |
| `v3_setup_popup_clicked` | The main button is clicked | `step`, `action` (`go-calendar`, `go-stripe` or legacy `go`); for `go-stripe` also `scroll_only` and `stripe_card_state` |
| `v3_setup_popup_closed` | Connect Stripe closes the dialog, or the shared modal fires `modal-close` | `step`, `close_reason` (`button` for Connect Stripe, else `dismissed`) |

Each event also has `platform: v3`. Only the first opening per page load is tracked, with at most one `closed`.

- `scroll_only: true` means the click did not start Stripe; it only closed the dialog and scrolled to the card.
  `stripe_card_state` gives the cause: `loading`, `no_start` (for example in error) or `no_card` (for example in
  review, when the dashboard hides the card).
- A Starter who follows the Calls link, reloads or closes the tab leaves the page, so no `closed` event is sent.
  After a Calls link opened in a new tab, or the browser Back button, the dialog can still be open; closing it then
  sends `dismissed`.
- `scroll_only: false` means the card's start control was clicked. It does not prove that Stripe opened: the browser
  can block the tab and the start request can fail. Compare with the Stripe connect attempts in Xano.
- Without PostHog the dialog works the same.

**Privacy.** The module puts no name, email or member ID in the event properties, but the events are not anonymous:
PostHog links each event to the signed-in member ID (`utils/posthog-identity.js`) and adds its standard context, for
example page URL, browser and session ID.

**Staging checks before release (open).** The staging page also loads the released tag. Test this file before the tag
with a browser override (DevTools > Sources > Overrides) of the pinned `starter-setup-gate.js` on the staging
dashboard, in the tester's browser only. This needs no pin change and no publish. Use a staging test Starter.
PostHog marks staging events `environment: staging`, and the project's internal-traffic filter hides `webflow.io`, so
turn that filter off to see them. `posthog.capture` can also be watched in the browser console.
1. Availability missing: `opened` has `step: availability`. "Set your hours" sends `clicked` and the page still opens
   Edit Profile.
2. Only Stripe missing: "Connect Stripe" sends `clicked` with `scroll_only: false`, opens the Stripe tab and sends one
   `closed` with `close_reason: button` at once, before the tester returns to the dashboard.
3. Stripe card still loading, or with no start control: `clicked` has `scroll_only: true` and the correct
   `stripe_card_state`, and the page scrolls to the card.
4. The close control, Escape and the backdrop each send one `closed` with `close_reason: dismissed`.
5. With PostHog blocked, steps 1 to 4 work the same for the Starter and the console shows no error from this module.
6. A Starter with nothing missing sees no dialog and sends no event.

**Release and rollback.** The dashboard head pins this file by tag (`v1.59.775` on 2026-12-17). Release: merge, tag,
change only that pin, publish. Rollback: set the pin back to `v1.59.775` and publish. No data or settings change, so
nothing else needs to be undone. Each publish covers the whole site, so check for other pending changes first.

### Release marker (go-live)

`<meta name="starters-calls-release" content="live">` in the page head is the go-live switch (JP 2026-12-07).
On the dashboard, `run()` skips the staff check, so every Starter missing an item sees the dialog, and the
availability CTA links to `/starter-edit-profile#calls`. The Calls modules on the Edit Profile and Build Profile
pages boot for every Starter on the same marker (`docs/wiring/EDIT-PROFILE-CALLS-WIRING.md`). No marker means no change: the staff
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

## Step view (`v3/starter-setup-gate-view.js`, staging `/all-modals`)

The in-modal setup design (decision 1b, not used for the dashboard gate):

The browser script only activates on the exact origin `https://the-starters-3-0.webflow.io` and the path listed below.

The setup dialog carries `data-setup-gate` and contains one element for each `data-setup-step` value. The signed-in page integration calls `StarterSetupGateView.mount(dialog)` on the staging All Modals page (`/all-modals`) and owns opening and closing through the shared modal system. The view accepts availability, calendar and Stripe status from that integration. It handles Back, Skip for now, and keyboard activation of the authored close control.

The caller invokes `begin(status)` to get the first step. Calendar is optional and can only appear in a plan with a required step. Calling `advance(status)` renders the next remaining step or Done. Skip stays in effect for the mounted page view. The integration supplies status after a confirmed operation and owns all writes.
