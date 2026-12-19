# Tech Partner scripts

Prepared for staging. Webflow still runs the inline versions. Keep the current CSS, HTML, Memberstack attributes and the global visibility guard in Webflow.

## Cutover

Use the same reviewed commit SHA for every URL. Replace COMMIT with the full SHA and FILE with the name below. Check the served bytes first. Replace the old feature code in its existing embed, keeping each guard before its deferred script. Never load both versions.

```html
<script defer src="https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@COMMIT/tech-partners/FILE.js"></script>
```

| FILE | Placement and checks |
| --- | --- |
| signup | Keep the signup head guard. Replace the body script only. Verify the plan and the redirect to `/sign-up-tp?step=company` before testing account creation. |
| profile | Replace both scripts in the partner profile embed with one tag. Leave both styles in place. Check brands and reviews. |
| booking | Place directly after the booking template inside the existing popup. Only staging profile URLs are eligible. Keep the existing controller and payment flow. |
| opportunities | Keep the inline submit listener through the end of `modal.addEventListener('submit', …)` and close its IIFE. Replace the picker logic with the tag inside the same modal. Keep the disabled submit control. |
| dashboard | Place inside the dashboard hero on the draft. Check mobile copy and dismissal. |
| edit-profile | Keep the inline input isolation through the loop removing required attributes, then close its IIFE. Place the tag in the same draft tab pane. Verify no preview fields reach the main form. |

All Starters and applicant changes use existing controllers and Webflow styles. No separate script is needed.

Keep the company step and title in the published HTML with the native hidden attribute. Include the four company inputs, error, finish and reset controls and account notice. The Steps link can use `#signup-form`. Keep the staging redirect check in the page head before Memberstack initializes.

## Verification and rollback

Test guest, Starter, Brand, partner and dual-plan views on staging, including failed CDN loads. Check the inline guards still block unintended submissions and hide restricted UI. Keep both draft pages unpublished. Restore the saved original embeds for the first rollback. For later rollbacks restore the previous verified SHA.

Run `node --test tech-partners/*.test.js readme-doc-links.test.js` from the repo root.
