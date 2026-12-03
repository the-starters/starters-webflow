# Affiliate sign-up page (Friends of The Starters) — wiring

`v3/affiliate-join.js` shows a Starter their promo code and link for the
in-house affiliate program that replaces Rewardful. Nothing in it or its
backend uses Rewardful.

Status: **unreleased**. Nothing here is on the Webflow site yet.

## In the site pop-up, with no sign-up (the plan from 2 Dec 2026)

When a Starter logs in, the site pop-up shows their code and link straight
away. There is no form.

| Pop-up row setting | Value |
| --- | --- |
| Audience | Starter only (`aud-starter`) |
| Destinations | pages Starters land on after logging in, for example `/starter-dashboard` |
| Campaign key | `friends-invite` |
| Skip affiliates | off (everyone, affiliates included, should see their code) |
| Dialog content | the pop-up's own title, close button and instructions as designed, plus one element: `<div data-aff-join="popup"></div>` |

The script must be on the pages where the pop-up can open (site-wide code, or
the page code of those pages). It is inert where there is no `data-aff-join`
element:

```html
<script defer src="https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@<ref>/v3/affiliate-join.js"></script>
```

What happens: the pop-up loads its dialog after the page and opens it; the
script waits until the dialog is open, then calls `aff-api` `POST /join
{auto: true, from: "popup"}` with the member's Memberstack token.

- Someone already in the program (tied to their Memberstack account, or
  matched by a verified email, which covers the affiliates imported from
  Rewardful) sees their own code and link.
- A new Starter is added to the program, gets a code made in Stripe and sees it,
  but only while Program rules has **Enroll new Starters automatically** on.
  They are stored with source `auto`, `joined_via` = `popup` and no terms
  acceptance. With the switch off, the pop-up shows the terms box and Get my
  code instead.
- Brands never get a code (the rules say Starters only; the row's audience is
  Starters too).

Seen once per member, like every pop-up campaign. A dashboard button that opens
it again is planned and needs a design first.

On staging, point the script at the staging function with one host-gated line
in the site head code (it does nothing on thestarters.com):

```html
<script>if (location.hostname === 'the-starters-3-0.webflow.io') window.STARTERS_AFF_API_BASE = 'https://<staging project>.supabase.co/functions/v1/aff-api'</script>
```

## The sign-up page (the first plan)

Before the plan above, the pop-up only invited Starters and linked to a
separate sign-up page with a terms box. That page still works (the element
without `="popup"`), and the pop-up rule below still exists, in case a page is
wanted later. The site's pop-up campaigns
([`global-embeds/modal/modal-campaigns.js`](../../global-embeds/modal/modal-campaigns.js))
would carry a CMS row on `/modals` with the invite copy and one button that
links to the sign-up page.

| Pop-up row setting | Value |
| --- | --- |
| Audience | Starter only (`aud-starter`) |
| Destinations | pages Starters use, for example `/starter-dashboard`; never the sign-up page itself |
| Campaign key | `friends-invite` |
| Skip affiliates | `data-popup-skip-affiliates` = `true` (a CMS switch bound to that attribute) |
| Button link | `/friends?from=popup` |

**Who already joined.** With skip affiliates on, the pop-up asks our affiliate
server (`aff-api` `/me`) before showing, and does not show to a member who has
already joined, is waiting for approval, is paused or is in staff review. That
covers the affiliates imported from Rewardful whose Memberstack account is
already tied to them (140 of 166 on 1 Dec 2026) without writing anything to
Memberstack. The answer is remembered in the browser
(`thestarters:aff-joined:<member id>`), so the server is asked once per browser
for joined members. If the server does not answer within 4 seconds, the invite
is skipped for that page view only.

**Where sign-ups came from.** The button's `?from=popup` is kept through the
log-in step, sent with the sign-up and stored once on the affiliate as
`joined_via`. Count them in Supabase:

```sql
select joined_via, count(*) from aff_affiliates where source = 'apply' group by joined_via;
```

Pop-up shown, closed and clicked events are also pushed to the tag manager as
`modal_campaign` (with `modal_key` `friends-invite`) and kept per member in
Memberstack member JSON `popups`.

CMS rows and Designer changes are shared by the staging site and
thestarters.com. An active row goes live with the next production publish, so
keep the row inactive (or unpublished) before any production publish until the
release is approved. On staging, `?popup-reset=1&popup-debug=1&popup-as=new`
shows the pop-up again for testing; add `affiliate` to the list to see it
skipped as for a member who joined.

## The page

One empty element and the script. The script draws every state itself (its
styles are scoped to `.aff-join`), so the Designer only places the element.

```html
<div data-aff-join data-aff-terms-url="/friends-terms"></div>
<script defer src="https://cdn.jsdelivr.net/gh/the-starters/starters-webflow@<ref>/v3/affiliate-join.js"></script>
```

| Attribute | Required | Meaning |
| --- | --- | --- |
| `data-aff-join` | yes | where the sign-up box is drawn |
| `data-aff-terms-url` | no | the terms page; without it the terms line has no link |
| `data-aff-api` | no | the aff-api base URL (https only). Default: `window.STARTERS_AFF_API_BASE` when set, else the production function. |

Staging points both the page and the pop-up at the function that runs with
Memberstack Test Mode and Stripe test mode with one line of site head code,
gated on the staging host:

```html
<script>if (location.hostname === 'the-starters-3-0.webflow.io') window.STARTERS_AFF_API_BASE = 'https://<staging project>.supabase.co/functions/v1/aff-api'</script>
```


The page must load after the Memberstack script. A visitor who is not signed in
sees a **Log in** button that returns to the page (`/login?next=`).

### States

| State (`data-aff-join-state`) | When |
| --- | --- |
| `loading` | waiting for Memberstack and the server |
| `signedOut` | nobody is signed in |
| `invite` | signed-in Starter who has not joined: the program rules (reward, bonus tiers, payout hold, all read from Program rules), the terms checkbox and **Get my code** |
| `ready` | code with the Brand discount read from the Stripe coupon, link, copy buttons, email and LinkedIn sharing |
| `noCode` | joined, but Stripe did not create the code; **Try again** |
| `notEligible` | not a Starter while the rules say Starters only |
| `pending` | the rules require approval |
| `suspended` | staff paused the affiliate |
| `needsReview` | another affiliate already uses the member's email and Memberstack has not verified it; staff decide |
| `error` | network failure or too many tries |

## Backend

`aff-api` in `the-starters/marketplace-ops` (`supabase/functions/aff-api/join.ts`):

- `POST /me {member_token}` — where the member stands. Changes nothing.
- `POST /join {member_token, accept_terms: true}` — signs up and makes sure the
  member has a code.

The page sends only the Memberstack member token
(`$memberstackDom.getMemberCookie()`). The server asks Memberstack who the
member is (ID, email, verified flag, first name from `free-user`, last name,
active plans) and decides everything else:

- Who may join comes from Program rules (`eligibility`); "Starters" means an
  active Starter plan (`pln_dorxata-test-free-plan-dvcg0k8o`, set in
  `aff_config` key `join`).
- The link name is the first free of: first name, first name and last initial,
  full name, email name, then numbered. The code is the same name in capitals
  (`maya` → `MAYA`, then `MAYA2` if Stripe already has `MAYA`).
- The code is created in Stripe for the sign-up coupon, with the affiliate's ID
  in its metadata, so the daily Stripe read credits it to them.
- An affiliate imported from Rewardful is linked to the member by email only
  when Memberstack says the email is verified; otherwise staff get a review
  item.

On the staging site Memberstack runs in Test Mode (member IDs `mem_sb_…`), so
the function that serves staging needs Memberstack's Test Mode secret key and a
Stripe test-mode key. Live codes stay off until `AFF_JOIN_LIVE_CODES=on`, which
is L3 (JP's written go).

## Release

1. Kaeser approves the staging setup: where staging sign-ups are stored, the
   Stripe test-mode key and coupon, the Memberstack Test Mode key.
2. Merge to `main`; staging loads `@main`.
3. Staging page and pop-up row as above, published to the staging domain only.
4. Production (pinned tag, live keys, live coupon, active pop-up row) is L3 and
   waits for JP.
