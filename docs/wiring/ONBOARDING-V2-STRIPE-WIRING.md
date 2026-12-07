# Onboarding v2 Stripe step wiring

`v3/onboarding-v2-stripe.js` connects the Stripe step on `/starter-onboarding-v2` (staff-only preview,
JP 2026-11-09) to the live Stripe Connect API. Rendering stays in Jerico's `v3/onboarding-stripe-view.js`.

## Install (page head, pinned tag, in this order)

```html
<script src=".../v3/staff-preview-guard.js" data-fallback="/starter-onboarding"></script>
<script defer src=".../v3/onboarding-done-redirect.js"></script>
<script defer src=".../v3/patch-onboarding-status.js"></script>
<script defer src=".../v3/onboarding-stripe-view.js"></script>
<script defer src=".../v3/onboarding-v2-stripe.js"></script>
```

The two onboarding scripts are also in an older page embed (pinned `v1.59.731` / `v1.59.47`).
Their boot flags make the head copies win, because deferred head scripts run first.

## Behavior

| Part | Rule |
| --- | --- |
| Status | `POST api:KZf7nFnk/stripe_connect/status/v3`: disconnected -> `none`, incomplete -> `opened`, review -> `pending`, ready -> `ready` |
| Start | `[data-onboarding-stripe-action="start"]` reserves a tab in the click, `POST stripe_connect/start/v3` with `return_url = <origin>/starter-dashboard` (the only value the server accepts), sends the tab to `connect.stripe.com` |
| Return | Callback page BroadcastChannel `starters-stripe-connect-return` `connected` message or tab close -> watch ends, status re-read (0, 1.5, 4, 8 s). On Build Profile an `owner_conflict` message also ends the watch and sends `setStatus({ stripeReason: 'account_owner_conflict' })` to the Calls step; a new start sends `stripeReason: ''`. Window focus re-reads status once and keeps watching. While watching, a `none` read does not replace `opened`. |
| Start error | Any start failure (blocked popup, token trade, start POST, timeout, non-Stripe URL) sets `data-onboarding-stripe-error="start"` on every Stripe root and logs a `console.warn`. A later successful start, or a status read other than `none`, removes it. No visible copy yet: this attribute is the hook for future error copy. |
| Footer | Started (not `none`): the authored `[data-onboarding-stripe-element="finish"]` button shows and the primary start button (outside the card) hides. `none`: the reverse. The retry link inside the card is untouched. |
| Submit | A form with a Stripe root does not submit until `StarterOnboardingStripeView.canContinue(root)` (Stripe started + confirmation ticked). Sets `data-onboarding-stripe-required="true"` on the root. |
| Done | `patch-onboarding-status.js` and `onboarding-done-redirect.js` also run on `/starter-onboarding-v2` |
| State event | Every render fires `starters:stripe-connect-state` on `document` with `detail: { state }` (`none`, `opened`, `pending`, `ready`) |

Boot: staging origin, or production hosts only when the page loads `v3/staff-preview-guard.js` or carries the
release marker ([Release marker (go-live)](EDIT-PROFILE-CALLS-WIRING.md#release-marker-go-live)).

The module also boots on `/starter-edit-profile-test` and `/starter-edit-profile` for the Calls tab Stripe card. There the
Submit gate does not run; see [Edit Profile v2 Calls tab](EDIT-PROFILE-CALLS-WIRING.md).

The module also boots on the four Build Profile paths (`/build-profile/full-profile-test`,
`/build-profile/consult-test`, `/build-profile/full-profile`, `/build-profile/consult`). There Start is
`[data-stripe-connect-action="start"]` inside `[data-calls-step="root"]`, the idempotency prefix is
`build-profile-start-`, and each state goes to the Calls step through
`StarterProfileCallsStep.editorFor(root).setStatus({ stripe })` (`none` is sent as `disconnected`). No Footer
swap and no Submit gate run, and `onboarding-stripe-view.js` is not needed; see
[Calls step wiring](../../v3/CALLS-STEP-WIRING.md). A Build Profile start also writes the Stripe origin marker
that makes the callback tab close instead of redirecting to the dashboard; starts on other paths remove it. The
marker contract is in [`v3/README.md`](../../v3/README.md#starter-dashboard-stripe-connect).
