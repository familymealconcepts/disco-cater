# Disco Cater — Claude Code Context

## Project
Disco Cater (discocater.com) is a Next.js catering marketplace gradually replacing the FamilyMeal Angular frontend. The goal is to migrate all FamilyMeal functionality (diner, restaurant, and admin portals) into Disco Cater and sunset the old frontend entirely.

## THE SOURCE OF TRUTH, BEFORE AND AFTER CONVERSION — read this first

**FamilyMeal is the source of truth BEFORE conversion. Disco Cater is the source of truth
AFTER conversion.** `convertToNative` is the hand-off, and it is the only moment the
authority changes.

**Before conversion — copy FM exactly.** Its data and its settings, as they are. Do not
improve, normalise, correct, round, reformat or omit anything. **A value that looks wrong
is FM's value, and it carries as-is.**

**After conversion — never compare a converted restaurant against FM.** Do not fetch FM's
value in order to compare it. Do not report a delta. Do not suggest reconciling one. A
difference from FM is a DECISION somebody made, not drift.

**Do not report FM-vs-Neon differences unless explicitly asked.** A pre-flight reports
**what will carry**. A post-conversion report states **what carried**. Neither is an
occasion to evaluate whether FM's data is correct — that is not the question being asked,
and answering it anyway is how a deliberate value gets "fixed" back to something nobody
chose.

**This has needed restating eight times in one working relationship.** If you are about to
write a sentence comparing a converted restaurant to FM, that sentence is the mistake.

The worked examples, and the five specific corrections that preceded this rule, are under
"NEVER COMPARE A CONVERTED RESTAURANT AGAINST FM" further down. This section is the rule;
that one is the evidence.

## NEVER CHANGE DISCO'S CODE, DATA MODEL OR DESIGN UNLESS PETER OR KEVIN EXPLICITLY ASKS

Standing rule from Peter (23 Oct 2026): **do not change Disco's code, data model
or design unless Peter or Kevin explicitly asks for that change.** A task to load, migrate
or set up data is NOT permission to extend the platform to hold it.

**Kevin works on both Disco Cater and Noise Machine** (Peter, 27 Oct 2026). His
commits, PRs and branches in this repo are normal team work — building on his code
is fine.

**If a task's data doesn't fit the platform, stop and report it** — say what
doesn't fit and why — instead of adding columns, fields, screens or behaviour to
make it fit.

Why this exists: during the Chubby Group onboarding, `brand`, `website` and
`store_hours` columns (plus portal and Super Admin displays) were added because
the sheet had data Disco had nowhere to store. Peter had not asked for them, and
they were removed — code, columns and data.

## EVERY REFUND COMES FROM THE RESTAURANT. DISCO NEVER FUNDS ONE.

Standing rule from Peter (2 Nov 2026):

- **Every refund must come from the restaurant.** Disco never funds a refund, or any
  part of one, through Disco's code.
- **If Disco ever needs to cover a refund, Peter does it by hand in Stripe.** No code
  path, flag, retry or fallback may do it instead.
- **Claude must never move or spend Disco's money unless Peter explicitly says so for
  that specific case.** An approval for one case does not carry to the next.

In code this means: before a refund moves the customer's money, everything the
restaurant owes for it (the payout reversal, the refunded share of Stripe's fee, any
shortfall) is planned against a specific payout and checked against what Stripe will
actually reverse, and the WHOLE refund is refused with a clear reason if any of it
cannot be taken back. That lives in `lib/order/reversal-funding.ts` and
`assertRestaurantFundsRefund` in `lib/order/native-refund.ts` — every refund path goes
through them. A new refund, payout or transfer path must too; one that can't is the
bug.

**What Stripe will reverse** (measured live 2 Nov 2026, #900000448 vs #900000748): the
available balance, or a payout's OWN money while it is still pending — never other
orders' pending money. "Available + pending" was the old, wrong rule; it let #900000748
refund the customer and then fail the reversal, and Disco covered $73.11.

Disco-funded promo codes are refused for this reason (`/api/promo/validate`,
`/api/promo/redeem`: "Contact Disco Cater to process this refund").

## NEVER CHANGE HOLD PAYMENTS OR MOVE HELD MONEY WITHOUT PETER'S OK FOR THAT RESTAURANT

Standing rule from Peter (3 Nov 2026). **Withholding is a deliberate part of the business,
not a fault.** The team covers customer refunds by hand and withholds them from the
restaurant's next payout, managed manually. A restaurant whose payments are held, or
whose charges are not transferring, is not a bug to fix.

- **Never change any restaurant's Hold Payments setting** (Disco's `money_flow` or
  FamilyMeal's `moneyFlow`), in either direction.
- **Never release, transfer or move held money.**
- Either one needs **Peter's explicit OK for that specific restaurant.** An OK for one
  restaurant does not carry to another, or to a later change at the same one.

Reading the setting and reporting what is held is fine. Proposing a change is fine.
Making it is not, without that OK.

**The one standing exception, approved by Peter (10 Nov 2026):** when someone changes Hold
Payments directly in FamilyMeal's admin, the 15-minute `refresh-restaurant-admin-list` check
makes **Disco's** `money_flow` match FamilyMeal's live value (`syncMoneyFlowFromFamilyMeal`,
`lib/money-flow-sync-server.ts`), audited as `system: familymeal sync`. It never writes
FamilyMeal and never moves money. Hold Payments changes, from Super Admin or FamilyMeal, are
audited and never alerted; only a pair that can't be brought back in sync alerts. Don't remove
the sync or turn changes back into alerts without Peter.

## NEVER WRITE TO FAMILYMEAL. READ ONLY.

FM is a live platform with thousands of restaurants taking real orders. **A write there
is not a conversion step and it is not a fix** — it changes what real customers see and
what real kitchens receive.

This holds regardless of how the data looks:

- A tax rate that seems missing, a 0% that seems wrong, a name that looks corrupted, an
  address that disagrees with itself, a menu item priced at 0, a blackout with odd
  polarity — **all of it stays as it is.**
- **"Suspicious" is not a reason to write.** It is not evidence of an error. FM's data is
  FM's data.
- If FM's data blocks a conversion, **that restaurant does not convert.** Report it and
  stop. Do not resolve it by writing to FM.

The only permitted FM interactions are **reads**, and the selected-restaurant switch the
master-password mechanism performs — which is bookended with a verified restore, because
even that is a persisted change to a real admin's account.

**If a conversion appears to need an FM write, the answer is that the conversion waits.
Never that FM changes.**

Worked example, 2026-09-09: 29 Hance Bakehouse and Point Lobster Co are live New Jersey
restaurants with no tax rate anywhere in FM. NJ charges 6.625%, so the data is plainly
incomplete — and they were LEFT OUT OF THE BATCH rather than corrected. That is the
correct outcome, not a gap to close.

## VERIFY AGAINST THE PRODUCT BEFORE ESCALATING

**A query returning no rows is not evidence that a feature is broken.** It may be
reading the wrong table, or the data may live somewhere else entirely. The same
goes for a grep that finds nothing, or finds something and misreads what it means.

Before reporting any finding that implies something is broken AT SCALE:

- **Open the screen or route a user would actually use** and confirm the problem
  is visible there. If it is not visible to a user, it is not yet a finding.
- **If it came from a query or a grep, check it against a second, independent
  source** before reporting it. One instrument is a hypothesis; two agreeing is
  evidence.
- **Say how it was verified**, in the report itself, so the strength of the
  evidence is visible instead of assumed. "I ran a query" and "I opened the page
  and saw it" are very different claims and must not read the same.

**This rule exists because it has gone wrong three times**, and each one pointed
at a working platform:

- the boundary audit's claim that four settings areas were never ported — the
  data was in another table
- the "50 ungated routes" figure — it counted legacy routes that have native
  counterparts, so most of them never run
- **"151 restaurants nobody can administer"** — the Super Admin Ordering list
  shows a named admin for them on screen, and those people can sign in through
  FamilyMeal and manage their restaurant today. The query was measuring
  DISCO-SIDE reach (grants, anchors, groups) and reporting it as reach.

**The cost is real: a wrong escalation gets changes made to something that
works.** That is worse than saying nothing.

**This is not an instruction to stay quiet.** Keep flagging genuine risks to
money, to customer orders, and to data integrity — loudly, and early. The rule is
about VERIFYING before escalating, not about lowering the bar for what matters.

## WHAT MAKES A RESTAURANT VISIBLE, AND HOW TO MEASURE EXPOSURE

**Peter's rule, plainly: a restaurant is visible on the marketplace if Stripe is
connected, online ordering is on, and the map toggle is on. Nothing else gates
it.**

In the code that is `lib/marketplace-restaurants.ts`, and the three parts map to
`disco_restaurant_overrides.stripe_account_id`, `.online_ordering_enabled` and
`.visible` (the map toggle). Two things in that query are part of "Stripe is
connected" rather than extra gates, and must not be read as a fourth condition:
a `restricted` account or `stripe_charges_enabled = false` is an account that
cannot take the charge, so it is not connected in any sense a customer benefits
from; and an archived restaurant is gone, not hidden. FM-BACKED rows take a
2-part version of the same rule (visible + `stripe_connected`) because
FamilyMeal takes their money, not Disco.

**One veto on top of the rule: a TEST account never lists.**
`disco_restaurant_overrides.is_test` (admin-only "Test" toggle on the Ordering
page) is not a fourth concept — it is a veto. `lib/marketplace-switch.ts` is the
ONLY code allowed to write `visible`, and it refuses to turn a test restaurant on
(409 `{ error, reason: 'test-restaurant' }`); `lib/marketplace-restaurants.ts`
also excludes `is_test` rows as a last line. Setting the flag never changes
`visible`. `npm run test:guards` fails if any other file writes `visible` with
anything but a literal `false`.

**EXPOSURE IS MEASURED AGAINST THE FEED AND THE CUSTOMER PATH — NEVER FROM A
TOGGLE COLUMN.** `online_ordering_enabled = true` does not mean a customer can
reach checkout. It is one of three conditions, it defaults to true, and
conversion carries that default onto every restaurant it converts. So a row can
read `ordering = true` while being absent from the marketplace, absent from
search, and showing "ordering isn't available" to anyone who opens its page.

To answer "is this restaurant exposed", in this order:

- **Is its slug in `/api/restaurants`?** That is the feed the map and search
  read. Not in the feed means not findable.
- **What does `/restaurants/<slug>` actually render?** Fetch it. A restaurant
  with no Stripe account returns HTTP 200 and tells the customer up front that
  ordering is unavailable — it does not open a cart and fail at the payment
  step. "Told up front" and "refused at checkout" are different outcomes and
  must not be reported as the same one.
- **Only then** quote a count, and say which of those two things it counted.

**THIS HAS GONE WRONG TWICE, BOTH TIMES IN THE SAME SESSION AND BOTH TIMES BY
READING THE TOGGLE:**

- **"18 of those 26 have ordering ON"** — the 18 came from all 220 unlinked
  native restaurants, not from the 26. Two different populations, one number.
- **"8 refusing checkout today"** — measured `online_ordering_enabled = true`
  and called it exposure. All 8 were absent from the 386-restaurant feed, every
  one returned "ordering isn't available", and 7 of them had never been switched
  on at all: their only audit event is `CONVERTED_TO_NATIVE` with
  `stripeMode: "not-linked"` and a failed `stripe-ready` advisory. The real
  count of findable-and-failing was **zero**.

**NOT EXPOSED IS NOT THE SAME AS CORRECT, AND THAT CUTS BOTH WAYS.** A missing
Stripe link on a converted restaurant is still a real defect that must be fixed
before anyone turns ordering on — the feed rule is what stops it reaching a
customer, not a reason to leave it broken. Report the defect accurately AND
report the exposure accurately; they are two separate numbers and conflating
them in either direction is the error.

## DATES AND TIMES ARE THE RESTAURANT'S — NEVER THE VIEWER'S, NEVER UTC (Peter, 2026-12-01)

Every date and time is resolved in the **restaurant's own time zone**
(`disco_restaurant_cache.timezone`). Not the browser's zone of whoever is looking,
and not UTC. A customer in London, a restaurant owner travelling in Europe and our
team in New York must all see the same day for the same restaurant.

- **Date-only values** (closed days, blackouts, order_date, menu start/end, promo
  windows) are plain `YYYY-MM-DD` strings. Compare and display them AS STRINGS, or
  format with `timeZone: 'UTC'` purely to print the digits as written. Never
  `new Date('YYYY-MM-DD…')` followed by `toISOString()`: local midnight read back in
  UTC moves the date a day earlier for anyone east of UTC. That exact bug showed
  Bird & Co's Dec 24–25 closure as Dec 23–24 to its owner in Europe (fixed in
  `lib/scheduling/cutoffs.ts` skippedDateSet; guarded by
  `scripts/tests/closed-days-timezone.test.ts`, which runs in 8 zones).
- **"Today", "tomorrow", "this week"** are the restaurant's: `orderDayKey(new Date(), tz)`
  (lib/order-time.ts), or `wallClockInZone` (lib/scheduling/cutoffs.ts) for scheduling.
  Never `new Date().toISOString().slice(0, 10)` (that is UTC "today", which is
  already tomorrow on the US East Coast from 7 PM) and never a bare `getDate()`.
- **Instants** (placed, paid, edited) are formatted with `lib/order-time.ts` in the
  restaurant's zone, with its abbreviation.
- **No restaurant in context** (a multi-location view whose locations span zones, a
  Super Admin screen not about one restaurant): do NOT silently fall back to UTC or the
  viewer's zone. Use the zone the screen is actually about, or say which zone is shown
  on screen, and report the gap. The existing Eastern fallback for a restaurant with no
  saved zone (`DEFAULT_RESTAURANT_TIMEZONE`) is visible by its abbreviation; keep it that way.

## THERE ARE NO TRANSACTIONS IN THIS REPO — read before any write to a live table

`lib/db.ts` uses `neon()` in **HTTP mode**. Every statement is its own HTTP request and
**autocommits**. `BEGIN`, `COMMIT` and `ROLLBACK` are accepted and are **silent no-ops**.

**There is no transaction-capable path here, and no script in this repo can roll back.**
Grep confirms it: zero uses of `ROLLBACK` under `scripts/`.

**The consequence, stated plainly: a probe write to a live table is PERMANENT the moment
it runs, and a script that prints "ROLLED BACK" is lying to you.**

**NEVER write test values to production tables to verify a code path.** Not inside a
`BEGIN`, not "just for a second", not with a probe value you intend to clean up. The
rolled-back-transaction discipline from the noise-machine runbook **does not transfer to
this repo** — that codebase has `withDbUnpooled` handing out a real `pg.Client`; this one
does not.

To verify a write path, use one of:
  * **A Neon branch** — a copy-on-write clone of the production database with its own
    connection string. Point `DATABASE_URL` at the branch and the same script is safe.
  * **The deployed endpoint** with a real session, undoing through the same UI.
  * A read-only replay: run the SELECTs, and reason about the writes without issuing them.

**This happened on 2026-09-04.** A save-path verification wrapped in `BEGIN`/`ROLLBACK`
wrote probe values into `disco_restaurant_cache`, `disco_restaurant_overrides` and
`disco_restaurant_accounts` for two live restaurants — Rendang Republic and Atlanta Bread –
Smyrna — and the script's own output printed "ROLLED BACK" beneath the probe values still
sitting in the rows. Six rows across three tables, restored by hand from a BEFORE snapshot
and corroborated against FM. Nothing was lost, and only because the snapshot happened to
have been printed first.

## Codebase
- **Local path**: `/Users/peterventi/Desktop/VS Code/disco-cater`
- **Repo**: github.com/familymealconcepts/disco-cater
- **Deploy**: Vercel, auto-deploy from `main` branch
- **Stack**: Next.js App Router, TypeScript, Sanity CMS, Mapbox, Anthropic API

## Environment Variables
Stored in `.env.local` (local) and Vercel (production). Never hardcode keys.
- `NEXT_PUBLIC_MAPBOX_TOKEN`
- `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`
- `NEXT_PUBLIC_SANITY_PROJECT_ID=0j4eqnmw`
- `NEXT_PUBLIC_SANITY_DATASET=production`
- `SANITY_TOKEN`
- `ANTHROPIC_API_KEY`

## Brand
- **Font**: DM Sans
- **Gradient**: `linear-gradient(90deg,#6B6EF9 0%,#C044C8 50%,#F0468A 100%)`
- **Logo**: `<span gradient>disco</span><span color=#999> cater</span>` — always this pattern, never an image
- **Dark**: `#1A1028`
- **Blue** (buttons): `#5B6FE8`
- **Gold** (AI button): `#EFB84A`
- **Header bg**: `linear-gradient(180deg,rgba(107,110,249,0.07) 0%,rgba(240,70,138,0.03) 100%),#fff`
- **Header border**: `1px solid #f0f0f0`
- **Header padding**: `9px 18px`

## Header Rules (CRITICAL)
Every page has exactly ONE header. They must all look identical — same font sizes, logo, colors, padding.
- `app/components/GlobalHeader.tsx` — used on homepage, FAQ, compare, restaurant pages
- Portal (`/portal`) — has its own inline header (same design, adds Orders/Subscriptions/History/Favorites pills)
- Fullmap (`/fullmap`) — has its own inline header (same design, adds filter pills)
- GlobalHeader is NOT in `app/layout.tsx` — added per-page for control
- Auth state: reads `localStorage.getItem('disco_user')`, shows initials avatar + dropdown when logged in, Log in button when logged out
- Login modal built into GlobalHeader — calls `/api/fm-auth`, stores response in `disco_user`

## Key Files
## FamilyMeal API
Base URL: `https://api.familymeal.com`
Auth: `Authorization: Bearer {token}` header on all `/api/*` endpoints
Public endpoints (no auth): `/public-api/*`

### Auth
- `POST /login` → `{authorization, refreshToken, firstName, lastName, email, phoneNumber, role}`
- `POST /refreshToken` (header: `RefreshToken: {token}`) → new JWT pair
- Roles: USER (customer), ADMIN (restaurant), SYSTEM_ADMIN, SUPER_ADMIN

### Customer Order Flow
1. `GET /public-api/restaurants/{ref}/mealPackages` — browse menu
2. `GET /public-api/mealPackages/{ref}/availableDates` — pick date
3. `GET /public-api/mealPackages/{ref}/availablePickUp?localDate={d}` — pick time
4. `POST /public-api/v2/restaurants/{ref}/orders/init` — create draft
5. `POST /public-api/delivery/validate` — validate address
6. `PUT /public-api/v2/restaurants/{ref}/orders/{orderRef}` — finalize totals
7. `GET /stripe/platform/info` → tokenize card → `POST /api/userOrder/confirmPayment`
8. `POST /api/v2/restaurants/{ref}/orders/{orderRef}` — place order (auth required)
9. `GET /api/userOrder/{orderRef}` — confirmation

### Account
- `GET/PUT /api/users` — profile
- `GET /api/userOrder` — order history (paginated) ⚠️ currently 401, Revyrie investigating
- `GET /api/users/payment/defaultSource` — saved card

### Restaurant Reference
Extracted from Sanity `orderUrl`:
`https://www.familymeal.com/disco/twohandsfranklin/catering` → ref = `twohandsfranklin`

## Sanity
- Project: `0j4eqnmw`, dataset: `production`
- Studio: https://discocater.sanity.studio/
- ~700 restaurants imported
- Key fields: `name, slug, address, cuisine, cuisines[], description, image, orderUrl, isDisco, lat, lng, location, tags[]`

## Current State of Migration

### ✅ Done
- Homepage with GlobalHeader and auth
- Fullmap with Mapbox, sidebar, cuisine filters, AI chat, auth-aware header
- Diner portal (orders, subscriptions, history, favorites, account)
- Restaurant profile pages at `/restaurants/[slug]`
- FAQ page
- Auth flow (login, logout, persist across pages)

### 🔄 In Progress
- Restaurant profile pages — just built, needs testing
- Fix `/api/userOrder` 401 — waiting on Revyrie

### 📋 Next Priorities
1. Complete native ordering flow: package → date → time → address → payment → confirmation
2. Restaurant portal (restaurant-facing dashboard)
3. Admin portal

## Rules
1. Always run `npm run build` before committing — never push broken builds
2. Never break existing pages
3. All headers must be visually identical — same font, logo, colors, padding
4. Logo is ALWAYS text (`disco` gradient + ` cater` grey), never an image
5. Auth state always from `localStorage.getItem('disco_user')`
6. Git: `git add . && git commit -m "message" && git push origin main`
7. Never paste API keys into chat or code — use env vars only
8. Sanity mutations use `createOrReplace`, not `publish`

## NEVER COMPARE A CONVERTED RESTAURANT AGAINST FM

`convertToNative` is a hand-off, and it is the last moment FM has any authority.

- **Before it runs**, FM is the source of truth. Mirror FM, carry FM's values, and
  a difference is drift worth correcting.
- **After it runs, Disco owns the restaurant's data.** A difference from FM is a
  **decision somebody made**, not drift. It is not a discrepancy, not a finding,
  and not something to reconcile.

**This is a rule about the ACT OF COMPARING, not about a list of fields.** Any
list would be incomplete and would read as permission to compare whatever the
list omits. So: if `is_disco_native` is true, FM's value for *anything* — tax,
money flow, grants, menus, items, prices, settings, notifications, closed days,
promo codes, online ordering, lead-gen, whatever comes next — is not evidence of
anything. Do not fetch it to compare. Do not report the delta. Do not "fix" it.

**Why it matters more than it sounds.** Reporting a converted restaurant's
difference from FM is noise at best. At worst it reads as a bug and prompts
someone to overwrite a deliberate change: a rate a restaurant asked us to set, a
grant an owner assigned, a menu edit made in the portal. Peter has had to correct
this **five** times:

- lead-gen 15/5 flagged against FM's 15/3 (Disco's own rate structure — see the
  trap table in the runbook's §4b)
- the 84 "excess" grant rows proposed for revocation (Disco owns grants
  post-conversion; revoking would have erased real assignments)
- DeCheco's 0% tax reported as a live-money exposure (0% is correct data, and
  FM's null is how a real 0% is stored)
- Atlanta Bread Smyrna, Hugo's West Hollywood and Briscola Trattoria reported as
  "disagreeing with FM" on tax — all three converted, all three Disco's to set
- the `online_ordering_enabled` mirror, which is right *because* it is guarded by
  `is_disco_native` and stops at conversion

**What to do instead.** If a converted restaurant's data looks wrong, the
question is "is this what we want?" — ask the restaurant or ask Peter. FM cannot
answer it. The only legitimate FM reads for a converted restaurant are historical
(order backfill) or explicitly re-authorised by a human for a specific purpose.

**The one place FM comparison is correct is the conversion itself**, which is why
`carryOverTaxRates`, `carryOverNotificationSettings`, `carryOverClosedDays`,
`carryOverPromoCodes` and the authorized-users invite all run inside
`convertToNative` and never again. Anything that keeps mirroring FM afterwards —
like `lib/online-ordering-mirror.ts` — must exclude `is_disco_native = true`
rows, and every one of them does.

## Who can see which restaurants (READ BEFORE TOUCHING ANY MULTI-LOCATION CODE)

This model has caused six separate bugs in six different files. Read it before
writing anything that answers "which restaurants can this person see."

### Multi-unit links mirror FM's groups, exactly (Peter, 2026-09-09)

**A system admin creates their own links in FM, so FM's group IS the link.** Read
it with `readChainGroupAsAdmin` (NOT the public group endpoint, which
under-reports) and copy it: **membership, slug and title all come from FM.** No
splitting, no inference, nothing added or removed.

`ensureMultiUnitLink` syncs in BOTH directions on every conversion — members FM
has are added, members FM does not have are removed.

This replaced a per-brand rule that stood for one day and produced links FM never
authored. Its consequences are deliberate: `/metairie` holds three Fat Boy's and
three Savvy Sliders on one page, and `/eggstasy` holds Morning Squeeze. **Both
are FM's grouping, not bugs.** Details and the worked cases are in
`docs/native-conversion-runbook.md`.

### The architecture (Peter, 2026-09-01 — authoritative)

- **ADMIN: exactly one location.** All tools for that location. **Cannot see or
  switch to another.** This is by design — the portal shell putting an ADMIN in
  Mode B unconditionally is CORRECT, not a bug to fix.
- **SYSTEM_ADMIN: all locations assigned to or created by them**, with a
  rolled-up view across exactly those — orders, reporting, everything. No more,
  no less.
- **A "regional manager" is just a SYSTEM_ADMIN with a subset.** Not a separate
  role. Do not add one.
- **A location can have many ADMINs. A SYSTEM_ADMIN can hold 1 or 5,000
  locations, overlapping freely with other SYSTEM_ADMINs.**
- **Only a super admin (us) or another SYSTEM_ADMIN invites SYSTEM_ADMINs**, and
  can only assign locations they themselves hold.
- **ROLE GATES REACH.** Grants define a SYSTEM_ADMIN's set. **An ADMIN's reach is
  their own location regardless of grants.** Never compute reach from grant count
  alone.
- **Post-conversion, Disco owns grants. NEVER reconcile them against FM** — a
  grant may be a deliberate later change someone made on purpose, and revoking
  it would overwrite a real decision.

### The tables

- **`disco_restaurant_accounts` is the credentials table.** One row per human,
  `UNIQUE(email)`. `role` lives here. Its `restaurant_reference` is an **anchor
  for default context** — where the portal drops them on login — and for an
  ADMIN it is also their single location. `is_disco_native` on this row is stale
  and unreliable; the authoritative one is on `disco_restaurant_cache`.
- **`disco_restaurant_location_access` is the grant table**, keyed on **email**
  (not `account_id`). It defines a SYSTEM_ADMIN's set. For an ADMIN it is not
  consulted for reach.
- A **restaurant's** archive is `disco_restaurant_overrides.archived_at` (see
  `lib/disco-restaurant-archive.ts`). `disco_restaurant_accounts.archived_at`
  describes one ACCOUNT and says nothing about the location.

Sentinel `stripe-import+{ref}@familymeal.com` rows exist for locations with no
real admin, so a future admin has a row to accept an invite onto. They are
**never recipients of anything**.

### Use the role-gated wrappers, not the raw primitives

`lib/restaurant-write-scope.ts` exports the two that apply the role gate:

- **`resolveDiscoGroupScope(ctx)`** — for call sites keyed on group refs
  (locations, upload-image, bulk-pricing, report scope).
- **`resolveDiscoAccessScope(ctx)`** — for call sites keyed on the grant table
  (order scope, multi-unit links, team).

Both return home-ref-only for any role that isn't `SYSTEM_ADMIN`, and
`{unrestricted: true}` for `SUPER_ADMIN`. The raw `getLocationAccessRefs` /
`getDiscoGroupAccounts` / `discoGroupRefs` primitives answer "what is this
email's group" **without regard to role**, which is the wrong question for both
an ADMIN and a SUPER_ADMIN. Reach for either through a wrapper.

Verify any change with `npx tsx scripts/verify-role-gated-reach.ts`.

### Four traps that have each cost a real bug

1. **Do not gate multi-location UI on grant count.** Changed on 2026-09-01 and
   **reverted the same day**. When an ADMIN appears to be missing locations,
   either their role is wrong (mirror FM's) or their grants are — never widen the
   shell. Barbara Coultas's real fix was her role: FM said `SYSTEM_ADMIN` and the
   account row created by passing `email:` to `importRestaurantStripeAccount`
   defaulted to `ADMIN`. **Don't pass `email` to that function** — the
   `stripe-import+{ref}@` sentinel fallback is the correct behaviour.

2. **FM's authorized-users endpoint OVER-REPORTS.** It returns the whole chain's
   authorized users for every location, not that location's. Proven 2026-09-01:
   for Atlanta Bread Alpharetta it returned 7 users and **none of the 7** is
   assigned to Alpharetta in FM's own `tbl_system_admin_restaurants`. This is the
   same shape as Morning Squeeze appearing on Eggstasy's page while unchecked.
   FM's real membership lives in the snapshot DB (`fm_backup`, schema
   `familymeal`):
   - `tbl_restaurant_admins (restaurant_id, user_id)` — an ADMIN's location
   - `tbl_system_admin_restaurants (user_id, restaurant_id)` — a SYSTEM_ADMIN's set
   - `tbl_restaurant_groups_system_admins (group_id, user_id)`
   The snapshot is frozen at **2026-06-16**, and no live FM endpoint exposes
   these. Treat the endpoint as a candidate list, never as membership.

   **What it over-reports is the LOCATION SET — nothing else.** The endpoint is
   RELIABLE for identity and role: who exists, and whether they are `ADMIN` or
   `SYSTEM_ADMIN`. It is UNRELIABLE only for per-location membership, because it
   returns the whole chain's users for every location.

   So: **take the role from it. Do not take the location set from it.**

   A `SYSTEM_ADMIN` it names gets invited as a `SYSTEM_ADMIN` at conversion. That
   is FM's data and it carries as-is — it is **not a decision to escalate**, and
   it needs no separate approval. Downgrading such a person to `ADMIN` "to be
   safe" is the actual error: it is what broke Barbara Coultas (trap 1), and the
   fix was restoring the role FM already stated. Membership is the only half that
   has to come from somewhere else — the snapshot DB, or Peter directly.

3. **An FM-session user has NO Disco identity.** `getRestaurantAuthContext()`
   returns `authType: 'fm'` with **`email: ''`** and `restaurantReference: ''`.
   Every grant resolver returns empty for a blank email — deliberately, so a
   non-Disco user is never blocked — so a grant lookup silently yields nothing.
   Handle that case explicitly rather than letting it fall through. (Same root as
   the `ctx.restaurantReference` blank-for-FM family of bugs.)

4. **Never join `disco_restaurant_accounts` on `restaurant_reference`.** It is
   not unique there — Atlanta Bread Asheville has 9 account rows. A `LEFT JOIN`
   on it to test `archived_at` multiplied every grant by the account-row count:
   kjp@atlantabread.com's 9 grants returned 24, Asheville repeated 8 times. No
   revenue was ever overstated (aggregates de-dupe into a Set and filter with
   `= ANY(refs)`, which is membership, not a join) but the location dropdown
   showed the duplicates. Test a restaurant's archive with `NOT EXISTS` against
   `disco_restaurant_overrides`.

## Browser verification with Playwright (READ THIS BEFORE SAYING YOU CAN'T)

**Playwright is already installed and working in this repo.** No install step.
`@playwright/test ^1.60.0` is in devDependencies, Chromium is in
`~/Library/Caches/ms-playwright`, and `playwright.config.ts` exists. Sessions have
lost real verification by assuming otherwise — 1,154 item-image rows were written
and *zero* rendered, and only a manual HTML grep caught it.

Use it whenever a change is visual, or whenever "the data is right" is not the
same claim as "the customer sees it".

### The two gotchas that make it look broken

1. **Import from `@playwright/test`, NOT `playwright`.** Only the test package is
   installed, so `import { chromium } from 'playwright'` fails with
   `ERR_MODULE_NOT_FOUND`. Use `import { chromium } from '@playwright/test'`.
2. **The script must live inside the repo** so Node resolves `node_modules`. A
   `.mjs` at the repo root works; a script in the scratchpad does not. Name it
   `*.tmp.mjs` and delete it when done.

Also: `playwright.config.ts` defaults `baseURL` to **production**
(`https://www.discocater.com`). For local work start `npm run dev` and hit
`http://localhost:3000` explicitly, or use `npm run test:e2e:local`.

### Auth — the edge only checks that a cookie EXISTS

`middleware.ts` cannot reach Neon, so it checks cookie presence (and, for the
legacy FM cookie, decodes an unverified role claim). Full validation happens in
the API routes. That is enough to render a gated page with stubbed APIs:

- **Customer** (`/account/*`, `/portal`): cookie `disco_customer_token`.
- **Restaurant portal** (`/restaurant/*`): cookie `disco_restaurant_token` —
  opaque, so presence alone passes. (`fm_restaurant_token` also works but must be
  a real JWT shape whose payload carries `role: ADMIN | SYSTEM_ADMIN |
  SUPER_ADMIN`, or the edge bounces to `/restaurant/login`.) Also seed
  `localStorage.restaurant_user` via `context.addInitScript`, and stub
  `/api/disco-restaurant-auth/me` with a 401 so the layout keeps the seeded
  identity.
- **Set cookies with `url: 'http://localhost:3000'`**, not `domain: 'localhost'` —
  the domain form silently fails to attach and you get redirected to login.

Never invent or hard-code real credentials; stub the API instead (Rule 7).

### Stubbing data

`page.route('**/api/restaurant/orders?**', r => r.fulfill({...}))` renders the real
component against a controlled fixture — the right way to verify a state that is
hard to reach, like a cancelled-but-unrefunded order.

**Match the field names the component actually reads.** The orders list keys rows
on `orderReference`, not `reference`; getting it wrong yields a duplicate-key
React warning and rows that will not open.

### Two page-specific traps

- The customer ordering page **opens a date/time modal on load**. Dismiss it
  (`button` with text `×`) before asserting on the menu underneath, or every
  locator resolves behind an overlay.
- Don't scrape text with a blanket `document.querySelectorAll('*')` — it pulls in
  `<script>`/`<style>` contents. Walk `NodeFilter.SHOW_TEXT` and skip
  `SCRIPT`/`STYLE`/`NOSCRIPT`.

### Assert on computed style, not source

For hierarchy or colour, read it back from the rendered DOM — that is the whole
point of using a browser:

```js
const s = getComputedStyle(el)          // fontSize / fontWeight / color
```

e.g. the portal orders date/time cell must be date-dominant, verified as
`16.5px/700 #1A1028` above `13px/600 #6E6684`.

### Screenshots

`await page.screenshot({ path, clip })` — a `clip` box around the element under
test reads far better in a report than `fullPage: true`. Include a **control** in
the same frame where one exists (e.g. a min-4 item beside a min-1 item), so the
screenshot proves the rule rather than just showing the happy case.

### Comparing FamilyMeal and Disco side by side

`node scripts/compare-fm-disco.mjs <slug> [--base http://localhost:3000] [--out DIR]`

Renders both pages for the same restaurant and diffs what each actually SHOWS —
item names, prices, Serves/Select labels, notice banners — plus a screenshot of
each. This comparison is where most real bugs have surfaced (the 15-minute slot
grid, the partial-day blackouts, the missing item images), so run it rather than
waiting for someone to notice.

- FM's Disco-skinned storefront is `https://www.familymeal.com/disco/{slug}/catering`
  and renders fully in Playwright (Angular, ~6s to hydrate, anonymous).
- FM's own-branded storefront redirects to a sign-in modal at
  `https://www.familymeal.com/?action=signIn`. There is no `/login` route — it
  404s to `/page/not-found`.
- Compare SLOTS with `scripts/verify-lead-time.ts` instead. It diffs against FM's
  own `availablePickUp`, which is far more precise than reading a picker, and
  FM's picker is a multi-step Angular flow.
- Expect two harmless artifacts in the name diff: Disco's date/time modal is
  dismissed while FM's pickup bar is inline, and the two split "Serves 2+" into
  different text nodes.

**Authenticating as a restaurant on FM** is mechanically possible —
`FM_MASTER_PASSWORD` works in place of any enabled restaurant admin's password,
and the sign-in modal above takes Email + Password. Do NOT do it from a script
yet: `lib/fm-master-admin-read.ts` writes an audit row for every master-password
use (`FM_MASTER_PASSWORD_READ`), and a browser login would bypass that trail.
Wire the same audit write first.
