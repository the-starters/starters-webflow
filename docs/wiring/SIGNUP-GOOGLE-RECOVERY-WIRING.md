# Google sign-up recovery wiring

Status: closed-window line live since 2026-12-22 (site Head Code pin `v1.59.792`). The Facebook app hint is not installed; it needs a new tag and a pin move.

`v3/signup-google-recovery.js` gives a visitor a next step when the "Continue with Google" window closes, or is blocked, before the sign-up is complete. Memberstack writes nothing on the page in that case.

## Contract

| Source | Value |
| --- | --- |
| Button | `[data-ms-auth-provider="google"]`, already on every sign-up form. No new attribute |
| Memberstack event | `memberstack:popup` on `window`, `detail: { status, action, provider }` |
| Handled | `action: 'signup'`, `provider: 'google'`, `status: 'closed'` or `'blocked'` |

`memberstack:popup` was read in the served `memberstack.js` v2 file on 2026-12-22. Memberstack sends `closed` about 1.5 to 2 s after the window closes, and does not send it when the window returned a result first.

## Behavior

1. A Google click stores the button and removes an earlier message.
2. On a handled event, one line with `role="alert"` shows directly under that button: "Google sign-up did not finish. Try again or use the email form."
3. The same event sends `signup_provider_unfinished` through `StartersTrack` with `provider`, `popup_status`, and `in_app_browser` (`facebook`, `instagram` or `none`). It carries no form value and no member data.
4. The next Google click or form submit removes the line.

Login windows are ignored; login copy belongs to `v3/auth-route.js`. `v3/native-form-diagnostics.js` stays an observer that never changes the page, and its `brand_signup` receipt stays open, so a later success is still recorded.

Known limit: an in-app browser that opens Google in the same view sends no event, so no line shows.

## Facebook app hint

Inside the Facebook app no closed-window event has arrived, most likely because Google opens in the same view. So one line shows directly above the Google button of each `form[data-ms-form="signup"]` as soon as the script runs: "In the Facebook app, sign-up works best with the email form."

- Shown: user agent with `FBAN`, `FBAV` or `FB_IAB` (iPhone and Android).
- Not shown: Messenger, Instagram, Safari, Chrome, desktop browsers, and every login form.
- The Google button stays usable. The hint sends no event.
- Forms added to the page after the script runs get no hint. On 2026-12-29 the forms on `/sign-up`, `/hire/*`, `/learn/*` and `/quiz` are in the page source.

Reason (60 days to 2026-12-29, account within 10 minutes of the first try): Google 13 of 24, email 30 of 35.

## Install

Add one deferred, version-pinned tag in the site Head Code directly after `v3/native-form-diagnostics.js`, outside the conditional application block:

```html
<script defer src="https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@<tag>/v3/signup-google-recovery.js"></script>
```

Rollback: remove the tag and publish.
