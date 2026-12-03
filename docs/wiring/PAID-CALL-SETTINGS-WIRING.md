# V3 Paid Calls settings wiring

Place one native Webflow form inside the always-visible `Dashboard / Calendar` section. Do not put the setup in a modal and do not generate the form in JavaScript.

Paid Call duration is fixed at `60` minutes. The controller ignores any editable duration value and
always sends `duration_minutes: 60`. Duration choices can be added in a later product change. An
active canonical service stored at any other duration reads as not bookable and shows the
update-the-duration message until it is saved again at 60 minutes.

## Build Profile handoff

Build Profile stores the member's visible Paid choice as the `paid` part of the
private, member-bound `starter_call_settings_intent_v3` Memberstack receipt. The
Paid controller keeps a new enable pending — prefilling the radio, title, and
rate without becoming canonical state — until Calendar, Availability, Stripe
linkage, charge readiness, and the freshness gate are all ready, then the member
must select Update.

Activation at final submit (Kaeser onb06, JP 2026-12-04 "1a Final submit"): when
those same prerequisites are already ready when Build Profile is submitted, the
submit writer (`v3/build-profile/submit-writer.js`) creates the Paid service
itself right after it saves the receipt. It reads `starter/paid-call-settings/get/v3`
(#2924) and, only when no Paid service is active and every readiness flag is true,
posts the dashboard's own create to `starter/paid-call-settings/upsert/v3` (#2925):
`config_id: null`, the receipt title, `price_cents` = receipt dollars x 100,
`duration_minutes: 60`, `expected_revision: 0`, and a fresh
`build-profile-paid:<uuid>` idempotency key. It uses the scheduling auth of
`v3/onboarding-calendar.js` (`StartersOnboardingCalendar.createController`); today
only the -test Build Profile pages load that module, so on the live
`/build-profile/consult` and `/full-profile` pages this step returns `unavailable`
and the receipt stays pending as before. It
runs at the final submit, not at step 6, so the member's last choice is the one
created. Best effort: a missing prerequisite, an active service, or any failure
leaves the receipt pending for this controller and never blocks the profile
success. After a create, this controller sees an active canonical service and
consumes the receipt passively, as below.

The legacy `data-paid-call-element="settings"` surface authors no Off control, so
unchecking the Enabled checkbox is that surface's Off choice when a new pending
receipt has no active service. With neither, an uncheck is only an incomplete
form, and Update still asks the member to turn paid calls on. The pending-create
uncheck makes Update live and submitting it records the decline without a
canonical write.

If an active canonical Paid service already exists, the controller consumes any
leftover Build Profile receipt without overlaying, updating, or disabling the
service. Later changes must come from Edit Profile or Dashboard, including the
authored Disable action.

Everything else about that receipt is branch-agnostic and owned by
[Call Settings receipt lifecycle](../../v3/build-profile/README.md#call-settings-receipt-lifecycle):
its shape, how Dashboard and Edit Profile hydrate it, the three ways a
controller consumes its own part while leaving the Free part untouched, the
serialized `window.__tsMemberJsonWrite` boundary, and cleanup failure policy.
Retiring an already-satisfied receipt repaints nothing at all.

## Script

Load `v3/paid-call-settings.js` after `v3/scheduling-auth.js`. The local stage component loader already includes it.

That order is the contract, but it is not the only protection against a late bridge. The
controller's session load path — page init and every Memberstack auth change — waits for the
bridge-owned scope and fetch references before its canonical read, polling every 100 ms for up to
10 seconds. A bridge that installs after the controller therefore still hydrates the card instead
of painting the unavailable state. A bridge that never installs logs one
`scheduling-auth bridge never installed` console warning naming the path, then falls through to the
existing fail-closed error paint.

Boot does not require the Paid card to exist yet. The controller publishes its own progress on
`<html>` as `data-paid-call-settings`, one of `waiting-for-ui`, `loading`, `ready`, `saving`,
`disabling`, `error`, or `not-applicable`. With no Paid card root on the page it stays in
`waiting-for-ui` and watches the document, so a card that Webflow or Memberstack inserts after the
deferred script has already run still boots and still loads canonical Xano configuration. After ten
seconds with no card it reports `not-applicable` but keeps watching, so an even later insertion
still recovers. Initialization is not re-entrant: overlapping boots collapse into one canonical GET.

## Native Designer attributes

Use these attributes on existing native Webflow elements:

| Element | Attribute | Value |
| --- | --- | --- |
| Settings wrapper | `data-paid-call-element` | `settings` |
| Native form | `data-paid-call-element` | `form` |
| Status text | `data-paid-call-element` | `status` |
| Enabled checkbox | `data-paid-call-input` | `enabled` |
| Title text input | `data-paid-call-input` | `title` |
| Rate number input | `data-paid-call-input` | `price` |
| Duration select | `data-paid-call-input` | `duration` |
| Save button wrapper | `data-paid-call-action` | `save` |
| Disable button wrapper | `data-paid-call-action` | `disable` |

The title must contain 3 to 140 characters. A legacy duration select can remain in Designer, but its
value is ignored while the product duration is fixed. The rate field accepts whole US dollars from 1
to 1000.

The same `$1` to `$1,000` whole-dollar range is enforced by the Brand-side bookable-set filter,
canonical price renderer, and both calendar-transition controllers. A saved `$1` or `$1,000` Paid
service stays visible, bookable, and preserved when the Starter changes calendar providers. A stored
rate outside that range, or one carrying cents, is not displayable and stops a calendar transition
before the provider grant is deleted; both transition controllers report that specific repairable
rate instead of generic connection copy.

The current native `Dashboard / Call Item` Paid instance is also supported without generated markup:

| Element | Existing authored contract |
| --- | --- |
| Paid Form Block | `data-availability-element="call-paid-form"` |
| Native form | `data-availability-element="availability-form"` |
| Editor panel | `data-availability-element="call-form-wrapper"`; this wrapper is also the scope anchor that keeps the controller off the Free card, so keep one per card |
| Yes radio | Published: `name="consulting-calls-paid"` and `value="yes"`; the legacy `paid-consulting-calls` group remains supported |
| No radio | Published: `name="consulting-calls-paid"` and `value="no"`; the controller still normalizes the older split `consulting-calls` / `paid-consulting-calls` fields at runtime |
| Description/title input | `name="call-description"` |
| Rate input | `name="call-rate"` |
| Edit, Cancel, Update | `data-availability-action="item-form-open|item-form-close|item-form-submit"` |
| Authored price tile | Preferred: `data-call-settings-output="price"`; the current component fallback resolves, inside `data-service-card-element="price-card"`, either one leaf containing a complete amount such as `$150` or the published adjacent sibling spans `$` + `150` |
| Status pills | Preferred: `data-call-settings-output="on"` and `data-call-settings-output="off"`; the current component fallback resolves the two `data-availability-element="call-pill-on"` pills by their authored `On` and `Off` copy, then stamps the canonical output attribute on the pill it matched |
| Radio visual | Webflow's own `w-radio-input` element inside each radio's `label`; the controller adds and removes `w--redirected-checked` on it so the authored visual follows canonical state instead of the last click |

Both authored pills carry the same `call-pill-on` attribute, so the fallback can only tell them
apart by copy. Matching ignores case, surrounding whitespace, and non-breaking spaces, but the pill
text itself must still read `On` or `Off`. Rename that copy in Designer and neither pill resolves,
both pills render at once again, and the controller says so once in the console on staging (see
[Staging-only console diagnostics](../../README.md#staging-only-console-diagnostics)). Add the canonical
output attributes in Designer to make the copy irrelevant.

Yes and No are resolved as one pair, never independently, so a single radio can never be bound as
both answers. Canonical `yes` and `no` values match first, then a leading `yes` or `no` word such as
`No thanks`, then the remaining radio next to whichever answer was already identified. If neither
answer can be identified from its value the pair stays unbound and the card takes no radio-driven
action, so a Yes click is never read as a turn-off.

The controller scopes every compatibility selector to the Paid card. It anchors on the Paid Form
Block's own enclosing form wrapper and only widens to the Call Item that owns that wrapper. If the
Call Item also holds another card's form wrapper, the controller stays inside the Paid wrapper, so it
never binds or toggles the Free card. Webflow or Memberstack can insert that form root before its
sibling status pills and Edit control. After the root boots, the controller watches the document,
re-resolves the owning Paid card when siblings arrive, binds that late Edit control once, and
repaints exactly the canonical On or Off pill. Give the Paid card its own `item-form-open` inside
that Call Item so Edit stays wired. It does not use styling classes, generated element IDs, or the
duplicate Form Block ID. The native Webflow form and its authored sibling controls remain the
markup owner.

For new Designer wiring, use the stable contract instead of the compatibility names:

- Paid card root: `data-call-settings-service="paid"`
- Native form: `data-call-settings-element="form"`
- Edit panel: `data-call-settings-element="panel"`
- Inputs: `data-call-settings-input="enabled|disabled|title|price"`. On `/starter-edit-profile`
  both controllers claim the same step 6 root, so there the Paid controller stamps and resolves
  `data-paid-call-settings-input` and reads the authored `paid-call-*` field names.
- Actions: `data-call-settings-action="open|close|submit"`
- Optional outputs: `data-call-settings-output="status|on|off|price"`; a canonical `on` or `off`
  marker always wins over the authored pill copy above

Keep the form native to Webflow. The controller binds behavior and does not create form HTML.
The price fallback changes only the existing tile's text. It does not replace the tile, add markup,
or use a styling class. Add the canonical output attribute in Designer when that element becomes
available through the approved element-edit path; the canonical marker always wins, and the authored
tile is then never touched.

When paid calls are off, the controller sets `data-paid-call-card-state="off"` on the Paid card
scope. The authored `OFF` pill is the inactive-state cue. The controller does not reduce opacity or
otherwise restyle the price tile, canonical price output, card, instructions, or Edit control, so
their authored contrast stays unchanged. Do not put reduced opacity on the whole card or price tile.

The fallback runs in the card and stable-contract wiring only; the
`data-paid-call-element="settings"` panel renders a price through its canonical output alone.
The authored tile is borrowed, not owned, so the fallback is deliberately narrow:

- Exactly two authored shapes are bound. Either one unique leaf whose text is already a complete
  currency amount such as `$150`, or one unique pair of adjacent sibling leaves holding `$` and a
  bare number, where only the numeric leaf is painted. The currency leaf stays visible for a rate
  and is hidden while the numeric leaf reads `Not set`.
  In both shapes the amount must also end the price: a sibling that continues it with more digits or
  a cents fragment such as `.00` disqualifies the tile, so the amount is never half-rewritten into a
  doubled price. A caption, a `/hr` unit, more than one candidate, and any other shape are never
  rewritten, and such a tile is left entirely to Designer.
- The canonical output and a resolved authored tile show `Not set` when no valid confirmed,
  pending, or suggested rate exists. They never show `$0.00`, a Designer placeholder, or another
  fallback for a blank, zero, invalid, or absent rate.

Optional prerequisite rows use `data-paid-call-prerequisite` with one of these values (authorable
anywhere inside the Paid card scope, including the Call Item header):

- `calendar`
- `availability`
- `stripe`
- `charges`
- `fresh`
- `bookable`

The controller sets `data-ready="true|false"` on each row. It also sets these wrapper attributes:

- `data-paid-call-state="loading|ready|saving|disabling|error"`
- `data-paid-call-enabled="true|false"`
- `data-paid-call-bookable="true|false"` (also `false` when the stored duration is not `60`)
- `data-paid-call-card-state="on|off"` on the Paid card scope
- `data-paid-call-rate-source="legacy_v2|admin_prebuilt"` only while a valid imported or
  staff-prebuilt suggestion is displayed; otherwise empty
- `data-paid-call-rate-state="correction-required"` while an active service's stored rate is outside
  the whole-dollar contract; otherwise empty
- `data-paid-call-duration-required="60"`
- `data-paid-call-duration-current` — the stored duration in minutes, empty with no active service
- `data-paid-call-editor-open="true|false"` — card and stable-contract wiring only

## Authority and behavior

- Xano `nylas_configurations_v3` table `#104` is the canonical Paid Call authority.
- Initial and terminal state comes from `GET starter/paid-call-settings/get/v3` (`#2924`). With no
  active service, an unconsumed Build Profile receipt can prefill the form controls; it is never
  canonical state.
- An active service in `services[]` is the confirmed V3 authority. It wins over any accepted
  suggestion or pending Build Profile receipt. The card output uses that active service's valid
  canonical rate, or `Not set` when that canonical rate cannot be displayed. Any leftover Build
  receipt is retired without overlay or canonical write.
  A service rate is bookable only when it is USD and has an exact whole-dollar integer
  `price_cents` from 100 through 100000 (`price_cents % 100 === 0`).
- An active service whose stored rate fails that check is never presented as bookable. The browser
  does not repair or overwrite it: the canonical value survives until the Starter submits a valid
  replacement. The card sets `data-paid-call-bookable="false"` and
  `data-paid-call-rate-state="correction-required"`, renders the stored USD amount so the offending
  value is named rather than reading as an unset rate, leaves the rate field blank so no invalid
  value can be resubmitted by accident, and says "Paid calls are not bookable: update this service to
  a whole-dollar rate from $1 to $1,000." A stored rate that is not a positive USD integer number of
  cents still renders `Not set` without inventing a fallback, under the same correction state.
- With no active service, the GET may return a top-level `suggestion`. The browser accepts it only
  when it is USD, uses a whole-dollar integer amount from 100 through 100000 cents, has
  `source: "legacy_v2"` or `source: "admin_prebuilt"`, and has `requires_confirmation: true`. A
  valid suggestion replaces the authored placeholder, prefills the native rate field, and sets
  `data-paid-call-rate-source` to the accepted source, but the card and No radio remain Off. The
  suggestion does not cause a write. The Starter must select Yes and submit the existing native V3
  form before the canonical upsert can confirm it. A missing or rejected suggestion renders `Not
  set` and leaves the rate field blank. A valid `legacy_v2` suggestion keeps the imported V2 status
  copy; a valid `admin_prebuilt` suggestion says "Paid calls are off. Confirm the suggested rate to
  turn them on."
- An unconsumed Build Profile enable outranks the accepted suggestion but never the canonical rate:
  the receipt's title and rate prefill the form, `data-paid-call-rate-source` stays empty, and the Yes
  radio is preselected. The price output shows the pending rate only while no active canonical service
  exists; an active service keeps its own confirmed (or correction-required) rate in that output, so
  the card never displays a rate the Starter is not actually charging. The receipt itself causes no
  write, and `data-paid-call-enabled` keeps reporting canonical service state.
- Save uses revision-guarded `POST starter/paid-call-settings/upsert/v3` (`#2925`).
- Turn off uses guarded `POST starter/paid-call-settings/disable/v3` (`#2923`).
- Each mutation gets a new idempotency key and is followed by canonical GET readback.
- Save is offered whenever an active canonical service exists, even while Stripe or calendar
  readiness is stale, so the fixed-duration repair described above stays reachable. Xano still
  revision-guards that write and canonical readback still decides the rendered state. With no active
  service, save stays blocked until every prerequisite reads ready. The Save control and the write
  guard use this same rule in both the panel and the Call Item card wiring.
- On the Dashboard Call Item card, a blocked Save also shows its reason. The controller paints the
  card's authored native `.w-form-fail` box with the first missing step (calendar and availability,
  then Stripe link, then Stripe charges, then a stale Stripe status) and sets
  `data-paid-call-blocker="calendar|stripe|charges|fresh"` on it, with `role="status"`. The Stripe
  reasons add one `<a data-paid-call-blocker-action="stripe" href="/starter-dashboard">` link. A
  click on it reuses the first rendered `data-stripe-connect-action="start"` control, else the
  `earnings` tile, so `starter-dashboard-stripe-connect.js` stays the only OAuth starter. With no
  such control on the page, the link opens the Dashboard. The box clears when canonical readback
  allows Save. Edit Profile and the settings panel do not paint it. This is the one generated
  element in this controller: a disabled Update control never runs the save-time message, so
  without it the Starter saw a grey button and no reason.
- An empty Memberstack auth notification is not logout proof by itself. The scheduling auth bridge
  reconciles that notification against the live Memberstack cookie. While the cookie still belongs
  to the current auth scope, the controller keeps the cached Paid paint and reloads canonical
  settings through the bridge. Update stays disabled, and the mutation guard blocks writes, until
  that auth reconciliation and canonical read finish. If an Update just completed its canonical
  readback, that verified result remains the fallback when the extra auth-triggered settings read
  fails. Readiness refreshes wait for the write and auth reconciliation, then coalesce into one
  canonical re-read.
- Initial hydration and same-member auth revalidation follow the shared
  [Call Settings receipt lifecycle](../../v3/build-profile/README.md#call-settings-receipt-lifecycle).
- A confirmed missing or changed Memberstack session, or the final `401` after the bridge's one token
  refresh, still fails closed. An upsert, a turn off, or a readiness refresh with that result clears
  the cached Paid state instead of leaving stale enabled controls: inputs reset, both actions
  disable, `data-paid-call-settings` becomes `error`, and the status reads `Sign in to manage paid
  calls.` A newer logout or account switch always supersedes an older same-member revalidation or
  post-write repaint. No `starterPaidCallWriteError` event is emitted for that class of failure,
  because nothing was written and the card is inert until the next auth change or reload.
- Every failed request uses the scoped native Webflow `.w-form-fail` block. The controller writes
  the exact server message into its existing inner `div`, or an optional
  `[data-call-settings-error-message]`, and exposes it as an alert. When the card has an authored
  `[data-call-settings-output="status"]`, the controller mirrors the same message there. A retry,
  canonical refresh, or other non-error state clears and hides the native block. The controller
  does not create form markup and never changes canonical state to simulate success. When the
  authored block also has the site's `.hide` class, the controller marks the block with
  `data-call-settings-error-box` and its parent with `data-call-settings-error-container` so the
  shared Free/Paid style can restore the block's width, height, and overflow while the error is
  visible.
- The native Webflow form still owns which fields are required and still shows its own
  validation UI. An authored Update control wired as a plain element is intercepted, so the
  controller runs that form's constraint validation before writing; an invalid form blocks the
  write in that shape exactly as the browser already blocks it when Update is the form's own
  submit control.
- A rejected title or rate is reported on the field itself, through
  `setCustomValidity` plus `aria-invalid`, so the native form shows the browser's own message. The
  controller owns clearing that state as well as setting it: typing in the field, answering Yes or
  No, pressing Update again, and every canonical render or cleared-state reset clear it first. A
  rejected rate therefore never keeps the form invalid afterwards, and turning paid calls off with
  No plus Update stays reachable even though the disable path never reads the rate.
- The controller gives the native Edit, Cancel, Update, enable, disable, description, rate, and
  duration controls stable accessible names when Designer did not author one. It preserves names
  supplied by `aria-labelledby`, `aria-label`, `title`, an associated or ancestor label, visible
  control text, or the relevant input value or alt text. The status output uses `role="status"` and
  `aria-live="polite"` so canonical state changes are announced without moving focus.
- While a mutation is in flight, the authored Update control gets
  `data-call-settings-busy="true"`, `data-opp-loading="true"`, and `aria-busy="true"`. When the
  control contains an authored `[data-button-spinner]` or `[loading-spinner]`, the controller shows
  that spinner and does not generate a fallback. It temporarily hides only the authored success
  icon marked with `data-call-settings-icon="success"`, `data-opp-element="loading-hide"`, or
  `loading-hide`; other SVG content stays unchanged. Without an authored spinner, the controller
  adds a small CSS spinner after the existing button content. It restores the authored icon and
  resets the busy attributes when the mutation and canonical readback settle. The same in-flight
  lock covers native submit and Update click, so they cannot start duplicate writes.
- The browser sends product intent only. It never sends a member ID, grant ID, calendar ID, Stripe account ID, or payment environment.
- Calendar setup creates only free-call configurations. Availability edits update the availability block of every active canonical configuration without sending title or price fields. Calendar code does not read `#price`, `data-rate`, or `paid_call_rate` in `localStorage`. Its bookable-slots preview does read the canonical Paid service to render duration and price read-only; the admission rules for that card live in [Booking-stage availability section](../../v3/README.md#booking-stage-availability-section).
- Calendar transitions carry a one-use intent captured from canonical paid-call GET through the existing OAuth session envelope, then recreate it through paid-call upsert and canonical readback. A canonical rate outside the `$1` to `$1,000` whole-dollar range stops that capture before any destructive provider or calendar request and surfaces the rate-specific remediation message, so the stored service is never preserved, rounded, or silently dropped.
- The Xano projection function remains the only writer to `freelancers_v3.Paid_Call_Enabled` and `Paid_Call_Rate` for this flow.
- `starterSchedulingConnectionStateChanged` triggers a non-destructive canonical re-read only after
  Calendar connection state has settled. The transient `loading` event is ignored so the page does
  not repeat the same canonical GET before final availability.
- The controller uses the owner-specific fetch reference retained by `scheduling-auth.js`. It accepts
  `window.xanoAuthFetch` as a compatibility fallback only while
  `window.__tsSchedulingAuthBridgeOwner` still identifies `scheduling-auth` as its owner. The bridge
  authenticates only the three exact `/v3` endpoint paths. `scheduling-v3-stage.js` maps their
  reviewed unversioned names to those paths and blocks lookalikes.

### Environment in the canonical GET payload

`GET starter/paid-call-settings/get/v3` (`#2924`) answers with `stripe_environment` at the top
level, validated to `test` or `live`, alongside `readiness`, `services[]`, and the optional rate
`suggestion`, and stamps
`payment_environment` on each service. It does **not** return `data_environment` at either level.
The payment environment is therefore the only environment authority this payload carries, and it is
the one any consumer must check. The free endpoint's top-level `data_environment` has no counterpart
here, so the two settings payloads are not interchangeable on this point.

A consumer that needs a whole bookable-configuration shape has to fill `data_environment` from the
host rather than from this answer. The `/hire/<slug>` owner path does exactly that, and it is the
place that records why the owner's environment gate ends up one step weaker than a brand viewer's —
see [Where the owner's canonical values come
from](HIRE-PROFILE-WIRING.md#where-the-owners-canonical-values-come-from). If this endpoint ever
starts returning `data_environment`, that carve-out is the thing to revisit before anything else.

## Release gate

Do not activate this form until the paid-call reconciliation dry run has zero unexplained differences. Repair writes, provider calls, payment canaries, reminders, and email canaries require separate approval.

## Post-release live verification

Automated tests cover the controller in a synthetic DOM only: the delayed-insertion
recovery, the root-first/sibling-later card recovery, the duplicate-initialization dedup,
the published `consulting-calls-paid`
binding, the stale-readiness save of an active service, the expired-session
fail-closed writes, and the authored price tile fallback — canonical precedence,
single-leaf and split `$` + number selection, the continued-amount guard that leaves a
tile with a trailing cents fragment alone, suggestion source validation and explicit
confirmation, `Not set` empty states, scoped Off-state style preservation, and Free-sibling
isolation, stable accessible control names, preservation of authored labels, and polite status
announcements — plus
the authored status-pill resolution and its drifted-copy diagnostic, the
`w--redirected-checked` radio sync, and the field validation lifecycle, including that a
rejected rate never blocks a later turn-off, plus the shared native-submit/Update write lock and
Update busy-state lifecycle, and the scoped native error message with its retry and refresh
clearing, transient empty-auth recovery, the auth-transition mutation lock, final-`401` clearing,
the owned fetch fallback, post-write canonical fallback, coalesced prerequisite refresh, logout
and account-switch precedence, the never-settling `memberReady` timeout fallback, and
the pending Build Profile receipt lifecycle owned by
[Call Settings receipt lifecycle](../../v3/build-profile/README.md#call-settings-receipt-lifecycle) —
are executable regressions in `v3/paid-call-settings.test.js`. The remaining legs need a live Memberstack session, a live
Xano TEST configuration, and an asset that only exists once the tag is published, so they
are not runnable from CI or from a local test phase. Both `the-starters-3-0.webflow.io`
and `thestarters.com` answer `401` behind the site password, so a local phase cannot even
read the live authored DOM.
The release owner runs them by hand, in this order, after the PR merges:

1. Release through the sequence in [Sync Safety](../../README.md#sync-safety), then confirm
   the served asset is the new build: the served file must contain
   `starter_call_settings_intent_v3`. The previous build already shipped
   `data-paid-call-rate-source`, `data-paid-call-card-state`,
   `data-call-settings-error-message`, `.w-form-fail`,
   `data-call-settings-native-spinner`, `data-button-spinner`, `paintSaveBusy`,
   `BUSY_STYLE_ID`, the late-sibling recovery, `paintStatusPills`, and the other compatibility
   markers, so none of those can tell this release from the one before it.
2. On the published page, load `Dashboard / Calendar` as a Starter and confirm the Paid
   card reaches `data-paid-call-settings="ready"` with canonical values, including a
   reload where Webflow or Memberstack inserts the Paid card late.
3. On that same card, pick Yes, fill the title and rate, and click Update by hand. The
   browser must no longer block the click on the No radio, and the card must reach the
   canonical readback state. While the write and canonical readback are in flight, confirm the
   Update control shows its authored spinner, hides its authored success icon, and has
   `aria-busy="true"`; a native submit followed by an Update click must still start only one
   request. Confirm the spinner hides, the success icon returns, and the busy state clears only
   after canonical readback settles. Confirm this on whichever way the authored Update control is
   wired, and confirm a still-required empty field still blocks the write, per the native
   validation rule in
   [Authority and behavior](#authority-and-behavior).
   Then confirm the validation lifecycle by hand: enter a sub-dollar rate such as `0.5`,
   click Update, and confirm the browser shows the rate message and no write happens; then
   pick No and click Update, and confirm paid calls actually turn off rather than the stale
   rate message blocking the click. Confirm exactly one status pill renders in each state,
   and that the authored radio visual matches the canonical answer after a reload.
   If Memberstack emits an empty auth notification during Update while its cookie remains the same,
   confirm the card keeps the current paint and refreshes the same canonical ON state, title, and
   rate. A real logout must instead leave the card signed out, and an account switch must show only
   the new member's canonical Paid configuration.
   Confirm Edit, Cancel, Update, Yes, No, description, rate, and duration keep their authored
   accessible names or receive the documented fallback names. Confirm the status output is a polite
   live region and announces a canonical state change without moving focus.
4. On the TEST fixture still stored at a duration other than `60`, pick Yes and click
   Update while calendar or Stripe readiness is stale, and confirm the write is accepted
   and canonical readback reports `data-paid-call-duration-current="60"`.
   `data-paid-call-bookable` turns `true` only once Xano readiness itself reports
   bookable, so re-check it after the readiness prerequisites pass.
5. On the published Paid card, confirm the authored price tile itself: with an active TEST
   service it must read the canonical Xano rate as `$1,500.00`-style USD in the amount
   element only, with any authored caption and unit untouched and no doubled currency
   symbol. With no confirmed or suggested rate it must read `Not set`, never `$0.00` or the
   Designer placeholder. In the Off state, confirm the whole card, price tile, status,
   instructions, and Edit control stay fully opaque and readable, with only the authored Off
   pill as the inactive-state cue and no opacity, filters, outlines, or new price-tile decoration.
   If the tile does not change at all, its markup is neither of the two
   bound shapes — most often the amount is split across more than the `$` and number pair,
   such as a separate cents span — so report the real structure instead of widening the
   fallback by guess, and prefer adding `data-call-settings-output="price"` in Designer.
6. With no active V3 service, use a TEST response whose valid `legacy_v2` or `admin_prebuilt`
   suggestion contains the member's suggested rate. Confirm the card stays Off, shows and prefills
   that exact rate, sets `data-paid-call-rate-source` to the accepted source, and sends no mutation
   until the Starter selects Yes and clicks Update. Confirm an active V3 service still wins when
   both values exist, and blank, zero, invalid, unconfirmed, or absent suggestions show `Not set`
   with a blank field.
7. Use a pre-existing TEST service with an in-flight TEST booking, pick No, and click Update.
   Confirm Xano blocks the disable, the existing scoped `.w-form-fail` block shows the exact Xano
   message, the editor stays open, and canonical state stays on. A retry must clear the old message
   while its request is pending, and a successful canonical refresh must leave the block hidden.
   Reconcile the unchanged fixture in the paid-call dry run. Do not create a booking, payment,
   email, or other workflow side effect, and never run a live-money production charge.
8. Confirm the [Build Profile handoff](#build-profile-handoff) on a TEST Starter whose private
   Memberstack JSON holds an unconsumed `starter_call_settings_intent_v3` receipt with a `paid`
   part and who has no active Paid service. On `Dashboard / Calendar`, confirm the card prefills
   the Yes radio, the title, and the rate, that the price output shows the pending rate with
   `data-paid-call-rate-source` empty, that `data-paid-call-enabled` still reads `false`, and that
   hydration alone sends no Xano mutation and no Memberstack write. With Calendar, Availability,
   Stripe linkage, charge readiness, and the freshness gate all ready, click the already-checked
   Yes radio — a click, which emits no `change` event — and confirm that makes Update live without
   writing anything; then click Update and confirm the canonical readback creates the service and
   the `paid` part is gone from member JSON while any `free` part survives. Repeat on a second TEST
   Starter with the same stored receipt: select No — on the legacy
   `data-paid-call-element="settings"` surface, uncheck the Enabled checkbox — click Update, and
   confirm no canonical request is sent and the `paid` part is still removed. Run both halves on
   Edit Profile step 6 as well, where the same click is what marks the step changed. None of this
   creates a booking, charge, provider mutation, message, or email.

Record the served-asset check and the TEST booking reconciliation result before the
form is activated for any Starter outside TEST.
