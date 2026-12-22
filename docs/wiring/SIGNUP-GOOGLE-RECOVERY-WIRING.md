# Google sign-up recovery wiring

Status: draft, 2026-12-22. Not installed. Needs one site Head Code tag; a jsDelivr tag alone does not activate it.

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

## Install

Add one deferred, version-pinned tag in the site Head Code directly after `v3/native-form-diagnostics.js`, outside the conditional application block:

```html
<script defer src="https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@<tag>/v3/signup-google-recovery.js"></script>
```

Rollback: remove the tag and publish.
