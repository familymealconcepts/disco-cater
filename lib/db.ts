import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { PG_PATTERNS as AD_PG_PATTERNS } from './ad-tracking'

// Lazy Neon client. `neon()` throws if DATABASE_URL is unset, and it would do
// so at *import* time — which crashes `next build`'s page-data collection on
// any environment without the var (local builds, CI). The Proxy defers that to
// the first actual query, so importing this module is always safe. Usage is
// unchanged: tagged template `sql\`...\`` and `sql.query(...)`.

let client: NeonQueryFunction<false, false> | undefined

function getClient(): NeonQueryFunction<false, false> {
  if (!client) {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL is not set — cannot reach the Neon database.')
    }
    client = neon(process.env.DATABASE_URL)
  }
  return client
}

export const sql = new Proxy(function () {} as unknown as NeonQueryFunction<false, false>, {
  apply(_target, _thisArg, args: unknown[]) {
    return (getClient() as unknown as (...a: unknown[]) => unknown)(...args)
  },
  get(_target, prop) {
    const c = getClient() as unknown as Record<string | symbol, unknown>
    const value = c[prop]
    return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(c) : value
  },
}) as NeonQueryFunction<false, false>

// ── Promo-code schema migration ───────────────────────────────────────────────
// Idempotent (IF NOT EXISTS) and cached per-lambda. Each promo API route calls
// this at the top so the tables exist without a separate migration step. The
// Neon HTTP driver runs one statement per round-trip, so each DDL runs alone.
let promoMigrated = false
export async function runMigrations(): Promise<void> {
  if (promoMigrated) return
  const statements = [
    `CREATE TABLE IF NOT EXISTS promo_codes (id SERIAL PRIMARY KEY, code TEXT UNIQUE NOT NULL, discount_type TEXT NOT NULL CHECK (discount_type IN ('flat', 'percent')), discount_value NUMERIC(10,2) NOT NULL, scope TEXT NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'restaurant')), restaurant_ref TEXT, max_uses INT, uses_count INT NOT NULL DEFAULT 0, max_uses_per_user INT NOT NULL DEFAULT 1, first_time_only BOOLEAN NOT NULL DEFAULT false, min_order_subtotal NUMERIC(10,2), max_discount_cap NUMERIC(10,2), valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(), valid_until TIMESTAMPTZ, active BOOLEAN NOT NULL DEFAULT true, notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS promo_code_uses (id SERIAL PRIMARY KEY, promo_code_id INT NOT NULL REFERENCES promo_codes(id), user_email TEXT NOT NULL, order_ref TEXT NOT NULL, discount_applied NUMERIC(10,2) NOT NULL, stripe_refund_id TEXT, refund_status TEXT DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS idx_promo_code_uses_email ON promo_code_uses(user_email)`,
    `CREATE INDEX IF NOT EXISTS idx_promo_code_uses_code_id ON promo_code_uses(promo_code_id)`,
    // ── Restaurant-funded promo codes ─────────────────────────────────────────
    // `funded_by` distinguishes who absorbs the discount:
    //   'DISCO'      → platform Stripe refund post-charge (existing behavior;
    //                  restaurant keeps full payment).
    //   'RESTAURANT' → discount reduces the FM PaymentIntent pre-charge so the
    //                  restaurant absorbs it (mirrors the tax-exempt PI reduction).
    // Enforced in app code (only 'DISCO'/'RESTAURANT' are ever written); the
    // default 'DISCO' correctly classifies every pre-existing row.
    `ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS funded_by TEXT NOT NULL DEFAULT 'DISCO'`,
    // Uniqueness moves from code-alone to a scope-aware pair: a restaurant may
    // hold many codes, and two restaurants may reuse the same code, but a given
    // (restaurant, code) is unique. Global (Disco-wide) codes stay unique among
    // themselves. Case-insensitive to match the UPPER() lookup in /api/promo/validate.
    `ALTER TABLE promo_codes DROP CONSTRAINT IF EXISTS promo_codes_code_key`,
    `CREATE UNIQUE INDEX IF NOT EXISTS promo_codes_global_code_uq ON promo_codes (UPPER(code)) WHERE restaurant_ref IS NULL`,
    `CREATE UNIQUE INDEX IF NOT EXISTS promo_codes_restaurant_code_uq ON promo_codes (restaurant_ref, UPPER(code)) WHERE restaurant_ref IS NOT NULL`,
    // Speeds the restaurant-portal listing (all codes for a restaurant, newest first).
    `CREATE INDEX IF NOT EXISTS idx_promo_codes_restaurant_ref ON promo_codes(restaurant_ref)`,
    // One code at several locations (Peter, 2026-11-23): a System Admin creates the same restaurant-funded code at every
    // location they select. The data model stays one location per row (each keeps its own uses, limits and validation);
    // rows created together share group_ref so the portal lists them as one and an edit/deactivate applies to all of them.
    // NULL = a code made for one location (every pre-existing row).
    `ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS group_ref UUID`,
    `CREATE INDEX IF NOT EXISTS idx_promo_codes_group_ref ON promo_codes(group_ref) WHERE group_ref IS NOT NULL`,
    // Per-redemption audit columns. `funded_by`/`restaurant_ref`/
    // `stripe_payment_intent_id` are recorded on each use. Restaurant-funded codes
    // now settle PRE-CHARGE in /api/order/place (subtotal reduction — no refund/
    // reversal), so the reversal_status/stripe_reversal_id/stripe_charge_id columns
    // are legacy (from the retired transfer-reversal approach) and left in place
    // (harmless, no longer written); the index is kept for any historical rows.
    `ALTER TABLE promo_code_uses ADD COLUMN IF NOT EXISTS funded_by TEXT`,
    `ALTER TABLE promo_code_uses ADD COLUMN IF NOT EXISTS restaurant_ref TEXT`,
    `ALTER TABLE promo_code_uses ADD COLUMN IF NOT EXISTS stripe_charge_id TEXT`,
    `ALTER TABLE promo_code_uses ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT`,
    `ALTER TABLE promo_code_uses ADD COLUMN IF NOT EXISTS reversal_status TEXT`,
    `ALTER TABLE promo_code_uses ADD COLUMN IF NOT EXISTS stripe_reversal_id TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_promo_code_uses_charge ON promo_code_uses(stripe_charge_id)`,
    // Generic key/value store for cross-run cursors (e.g. the FM→Sanity sync offset).
    `CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // Dedicated integer cursor for the FM→Neon orders rotation. Kept SEPARATE from
    // sync_state because lib/syncState.ts (Sanity coordination) created sync_state
    // with a TIMESTAMPTZ `value` and no `updated_at`, so the orders cron's
    // text/updated_at writes silently failed and the cursor never advanced (only
    // the first BATCH restaurants were ever synced).
    `CREATE TABLE IF NOT EXISTS fm_orders_sync_cursor (key TEXT PRIMARY KEY, offset_value INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // Same story for the FM→Sanity RESTAURANT sync cursor. It previously wrote to
    // sync_state and silently failed on every run (sync_state.value is TIMESTAMPTZ
    // and the table has no updated_at), so the offset never advanced and the cron
    // re-processed the same first 150 restaurants forever — ~520 qualifying
    // restaurants were never synced at all. Dedicated table, integer offset.
    `CREATE TABLE IF NOT EXISTS fm_sanity_sync_cursor (key TEXT PRIMARY KEY, offset_value INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // An audit trail for the FM-mirror alarms. alertOps posts to Slack and
    // prints [OPS-ALERT] to the Vercel log, and NEITHER can be queried after
    // the fact: Slack is not readable from here, and `vercel logs` caps at 50
    // mixed records on a busy site, so a cron's own lines are drowned within
    // minutes. That left "did the alarm actually fire?" unanswerable — which is
    // the same shape of problem as the 51-hour stall nobody saw. One row per
    // alarm, so the answer is a query.
    `CREATE TABLE IF NOT EXISTS disco_mirror_alerts (
       id SERIAL PRIMARY KEY,
       kind TEXT NOT NULL,
       detail JSONB,
       created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`,
    `CREATE INDEX IF NOT EXISTS disco_mirror_alerts_created_idx ON disco_mirror_alerts (created_at DESC)`,
    // Per-restaurant freshness state for the FM order watcher
    // (app/api/cron/fm-order-watch). Two jobs:
    //
    //   last_checked_at  — proves every converted restaurant is being looked at,
    //                      and is what the 2-hour staleness alarm reads.
    //   known_gap        — the SIZE OF THE PERMANENT difference between
    //                      FamilyMeal's order count and Neon's for this
    //                      restaurant. Some FM rows can never be mirrored:
    //                      carts, and EXPIRED/CANCELED rows with a null customer
    //                      email (disco_orders.customer_email is NOT NULL).
    //                      Measured in production: 22 restaurants show FM > Neon
    //                      but only ONE had a real missing order. Without this
    //                      baseline the watcher would re-pull those 21 every
    //                      run — up to 37s each, ~777s, well past maxDuration.
    //                      With it, steady state costs zero fetches and only a
    //                      genuine CHANGE in the gap triggers work.
    `CREATE TABLE IF NOT EXISTS disco_fm_sync_watch (
       restaurant_reference UUID PRIMARY KEY,
       last_checked_at TIMESTAMPTZ,
       last_synced_at TIMESTAMPTZ,
       last_fm_total INTEGER,
       last_neon_count INTEGER,
       known_gap INTEGER NOT NULL DEFAULT 0,
       consecutive_errors INTEGER NOT NULL DEFAULT 0,
       updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`,
    `CREATE INDEX IF NOT EXISTS disco_fm_sync_watch_checked_idx ON disco_fm_sync_watch (last_checked_at)`,
    // THE BASELINE IS A SET OF ORDER REFERENCES, NOT A COUNT.
    //
    // known_gap was a bare number, and a number cannot tell a cart from a real
    // order. On 19 Oct three live orders were swallowed by it: Almost Home's gap
    // reached exactly its baseline of 1 and `gap > known_gap` was false, so the
    // watcher never fetched — and the same for Beach Buns. A $149.55 order and a
    // $57.42 order sat invisible until the daily gap check caught them.
    //
    // baseline_refs holds the FamilyMeal order references CONFIRMED
    // non-mirrorable — carts, EXPIRED/CANCELED rows with no customer email, and
    // known duplicate order numbers. A reference may only enter it after being
    // classified, so a real order can never be absorbed: if it is missing and it
    // is not one of those shapes, it stays missing and keeps asking to be
    // fetched. known_gap is kept alongside purely for reporting.
    `ALTER TABLE disco_fm_sync_watch ADD COLUMN IF NOT EXISTS baseline_refs JSONB NOT NULL DEFAULT '[]'::jsonb`,
    // Which restaurants reconcile-stripe-links has ALREADY reported as needing
    // the restaurant to reconnect Stripe. One row per restaurant, so the job can
    // alert when one ENTERS the set and when one LEAVES it, and stay quiet about
    // the ones it has already named — the alternative was the same 26 names every
    // night, which is how an alert gets filtered to a folder.
    //
    // ITS OWN TABLE, NOT sync_state, DELIBERATELY. sync_state has silently
    // stalled two crons (see CLAUDE.md), and a stalled state row HERE would be
    // worse than a stalled cursor: it would suppress every alert forever,
    // including the one that matters. Keeping it separate also means a failure
    // reading it is attributable to this job rather than shared with others.
    `CREATE TABLE IF NOT EXISTS disco_stripe_link_reported (restaurant_reference TEXT PRIMARY KEY, reason TEXT NOT NULL, first_reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    // Disco-owned per-restaurant overrides layered on top of the FM restaurant
    // record: Premium (isDisco) flag + an order-URL override, set in the super
    // admin edit dialog and read by the public /api/restaurants (fullmap).
    `CREATE TABLE IF NOT EXISTS disco_restaurant_overrides (
      restaurant_reference TEXT PRIMARY KEY,
      is_premium BOOLEAN NOT NULL DEFAULT false,
      visible BOOLEAN NOT NULL DEFAULT false,
      is_test BOOLEAN NOT NULL DEFAULT false,
      order_url TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // Self-heal DBs created before `visible` existed. Drives fullmap listing:
    // a restaurant appears only when an admin marks it visible.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS visible BOOLEAN NOT NULL DEFAULT false`,
    // Test account flag. A restaurant marked is_test can never have the
    // marketplace switch (`visible`) turned on — lib/marketplace-switch.ts
    // refuses it — and lib/marketplace-restaurants.ts excludes it from every
    // listing as a last line. Setting it does NOT change `visible` by itself, so
    // clearing it is fully reversible. Admin-only; no portal route writes it.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false`,
    // Stripe Connect status, populated by the /api/admin/sync-stripe-status tool.
    // The fullmap only lists restaurants that are visible AND stripe_connected.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_connected BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_checked_at TIMESTAMPTZ`,
    // Manual pinning for the fullmap default sort: 1..N appear first (by this
    // value ascending), ahead of the alphabetical Premium / non-Premium groups.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS featured_order INT DEFAULT NULL`,
    // Disco-side mirror of FM's onlineOrderingAllowed, written alongside the FM
    // call so the super admin view + Disco-native restaurants have a source of
    // truth (FM is unavailable for Disco-native restaurants).
    // Online ordering defaults ON — a restaurant can take orders unless explicitly
    // paused. (The native order gate reads COALESCE(online_ordering_enabled, true),
    // so a missing row is also "open"; a stored FALSE means an intentional pause.)
    // ── COMMISSARY PICKUP ADDRESS — COURIER ONLY ──────────────────────────
    // Where a courier collects THIRD-PARTY delivery orders when the restaurant
    // prepares them somewhere other than its own storefront (Gracious Bakery &
    // Cafe prepares both locations' third-party orders at a shared commissary on
    // Earhart Blvd).
    //
    // THE SAFETY PROPERTY, and it is the whole design: this address is read in
    // EXACTLY ONE PLACE — buildDeliveryPayload's pickup task in lib/expedite.ts,
    // behind the THIRD_PARTY_DELIVERY gate that dispatchExpediteForOrder already
    // applies. It must NEVER be written into disco_orders.restaurant_address or
    // into disco_restaurant_cache.address.
    //
    // Why that matters concretely: the order popout, the confirmation and
    // reminder emails, and the order PDF all render ONE restaurant address with
    // no order-type branch (order-pdf.ts:327; the three STORE blocks in
    // email/notifications.ts). If the commissary reached either of those two
    // shared sources, a PICKUP customer would be told to collect their order
    // from the commissary — an address that does not serve customers. Keeping it
    // in its own columns means every customer-facing surface keeps reading
    // exactly what it read before and cannot regress.
    //
    // lat/lng are REQUIRED for dispatch, not decorative: the Expedite pickup
    // task sends coordinates, so a commissary with no coordinates must fall back
    // to the restaurant rather than send a courier to a bare string. They are
    // geocoded ONCE at save (lib/commissary.ts), never per-dispatch.
    //
    // All NULL (the default) = byte-identical behaviour to before this existed.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS commissary_name TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS commissary_address_line1 TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS commissary_address_line2 TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS commissary_city TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS commissary_state TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS commissary_zipcode TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS commissary_lat DOUBLE PRECISION`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS commissary_lng DOUBLE PRECISION`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS online_ordering_enabled BOOLEAN DEFAULT true`,
    `ALTER TABLE disco_restaurant_overrides ALTER COLUMN online_ordering_enabled SET DEFAULT true`,
    // Neon mirror of FM's nashAllowed / shipdayEnabled third-party-delivery
    // provider toggles, so the super-admin row toggles persist for Disco-native
    // restaurants (no FM record). Written by the admin nash/shipday routes (S5).
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS nash_allowed BOOLEAN DEFAULT false`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS shipday_enabled BOOLEAN DEFAULT false`,
    // Neon mirror of FM's session-scoped notification settings (PUT /api/notifications),
    // written on every order-settings save. A daily cron + the server-side order
    // dispatch have no restaurant session, so they read these instead of FM.
    // order_reminder_emails_enabled ← FM orderReminderEmailsEnabled;
    // notification_emails ← FM email[] recipient list (comma-separated).
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS order_reminder_emails_enabled BOOLEAN DEFAULT false`,
    // admin_order_reminder_emails_enabled ← FM adminOrderReminderEmailsEnabled: the
    // SEPARATE restaurant-facing reminder toggle. Mirrored on every notifications
    // save; read by the hourly order-reminders cron's restaurant/admin pass.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS admin_order_reminder_emails_enabled BOOLEAN`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS notification_emails TEXT`,
    // Disco-native multi-phone SMS recipient list (comma-separated, mirrors the
    // notification_emails pattern). Replaces the single
    // disco_restaurant_accounts.sms_phone going forward; that column is kept as a
    // back-compat fallback when this is empty for a restaurant.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS notification_sms_numbers TEXT`,
    // General Settings parity (Disco-native): a customer-facing menu search toggle
    // (RestaurantClient reads restaurantSettings.enableMenuSearch), an announcement
    // banner shown on the native customer page, and an SMS-notifications on/off
    // (mirrors FM's phoneNotificationType). All default off/empty → no visible change.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS enable_menu_search BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS announcement TEXT`,
    // "More Info" (2026-11-04): optional plain-text note for diners, shown behind a button under
    // the address on the ordering page. Disco-only for native and FM-backed alike. lib/more-info.ts.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS more_info TEXT`,
    // Restaurant ad tracking (2026-11-29, lib/ad-tracking.ts): the restaurant's own Google Ads /
    // GA4 tag IDs, Google Ads conversion label and Meta Pixel ID, loaded only on its /order page.
    // IDs only. The CHECK refuses anything else even when written around the form, and the
    // ordering page checks each value again before loading it.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS ad_google_ads_id TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS ad_ga4_id TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS ad_google_conversion_label TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS ad_meta_pixel_id TEXT`,
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'disco_overrides_ad_ids_only') THEN
         ALTER TABLE disco_restaurant_overrides ADD CONSTRAINT disco_overrides_ad_ids_only CHECK (
           (ad_google_ads_id IS NULL OR ad_google_ads_id ~ '${AD_PG_PATTERNS.googleAds}')
           AND (ad_ga4_id IS NULL OR ad_ga4_id ~ '${AD_PG_PATTERNS.ga4}')
           AND (ad_google_conversion_label IS NULL OR ad_google_conversion_label ~ '${AD_PG_PATTERNS.label}')
           AND (ad_meta_pixel_id IS NULL OR ad_meta_pixel_id ~ '${AD_PG_PATTERNS.metaPixel}'));
       END IF;
     END $$`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS text_notifications_enabled BOOLEAN NOT NULL DEFAULT false`,
    // Disco-side mirror of FM's per-restaurant `moneyFlow` (DIRECT | FAMILY_MEAL),
    // written alongside the FM money-flow PUT.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS money_flow TEXT`,
    // Disco-side mirror of FM's per-restaurant tax rates ({stateSalesTax, localSalesTax,
    // otherSalesTax}, each {percent, fixedAmount}; otherSalesTax also has `types`).
    // FM only exposes tax rates via an ADMIN endpoint scoped to the authenticated
    // restaurant (no by-ref/SUPER_ADMIN access), so we mirror them on every
    // tax-rate GET/PUT in the restaurant portal. The customer checkout reads THIS
    // to recompute a restaurant-funded promo's discounted tax to the cent; if a
    // restaurant's rates aren't mirrored yet, the discount safely doesn't apply.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS tax_rates JSONB`,
    // Native lead-gen commission rates (whole-number percents). FM stores these as
    // Restaurant.leadGenOne/leadGenTwo, but Disco-native restaurants have no FM
    // record, so the native checkout reads them from here. Fee 1 applies to a
    // customer's FIRST paid order from this restaurant; fee 2 to every order after,
    // forever (per customer↔restaurant pair).
    //
    // THESE DEFAULTS ARE FOR A RESTAURANT CREATED NEW ON DISCO CATER. They are NOT
    // FamilyMeal's rates — the previous comment claimed they "mirror FM's 15% / 5%"
    // and that was false: FM stores lead_gen_one/lead_gen_two per restaurant with an
    // entity default of 0, and across the 188 converted restaurants FM held 0/0 for
    // 132, 15/3 for 32 and 5/5 for 17. A CONVERTED restaurant carries FM's values
    // (see lib/fm-lead-gen.ts, called from convertToNative); only a genuinely new
    // Disco restaurant gets these.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS lead_gen_one_pct NUMERIC(5,2) DEFAULT 15`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS lead_gen_two_pct NUMERIC(5,2) DEFAULT 5`,
    // Super-admin "withhold payouts" freeze for Disco-native restaurants. When true,
    // the native checkout charges WITHOUT a transfer_data destination so funds stay
    // in the platform account (mirrors FM's payout hold); the intended payout is
    // still recorded so it can be released later. Enforced in the native place route.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS withhold_payouts BOOLEAN NOT NULL DEFAULT false`,
    // UNUSED since 2026-11-23: the "Pause new orders" feature (9d1db0f) was removed in favour of the
    // restaurant's own Closed Days. Both columns are left in place, empty, on purpose (Peter: no
    // data-deleting migration); nothing reads or writes them.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS orders_paused_until DATE`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS orders_pause_excluded_menus TEXT[] NOT NULL DEFAULT '{}'`,
    // Delivery order time-window granularity (Stage 9): how a delivery order's time
    // is shown to the customer — 'exact' | '30_min' | '1_hour'. Mirrors FM's
    // feesAndTips.deliveryOrderTimeWindows; read by the customer flow for disco-native.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS delivery_order_time_windows VARCHAR(12) NOT NULL DEFAULT 'exact'`,
    // "Shift third-party delivery times by 30 minutes" (Peter, 2026-11-10). On:
    // an EXPLICITLY third-party menu's delivery slots are its food-ready slots
    // + 30, and every scheduling rule is judged on the ready time. Disco-native
    // only — ignored for FM-backed rows. See lib/scheduling/cutoffs.ts.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS shift_third_party_delivery_times BOOLEAN NOT NULL DEFAULT false`,
    // Persisted audit marker for a failed closed-days/holiday carry-over on
    // conversion (mirrors notification_settings_flagged_at's role) — set by
    // carryOverClosedDays in lib/native-conversion.ts when FM's /api/closedDays
    // is unreachable via the service account (the same session-scoped
    // access-control wall confirmed for notifications), so the gap is visible
    // to an admin, not just in logs.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS closed_days_flagged_at TIMESTAMPTZ`,
    // Same audit-marker role, for a failed promo-code carry-over — set by
    // carryOverPromoCodes when FM's /api/coupon 500s "Access is denied" via the
    // service account (the same session-scoped wall confirmed for notifications
    // and closed-days).
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS promo_codes_flagged_at TIMESTAMPTZ`,
    // ── Restaurant archive (soft-delete), Disco-native only ────────────────────
    // Canonical archive flag. NULL = active; a timestamp = archived (removed from
    // every customer- and admin-facing surface, but every row — orders, payments,
    // menus, Stripe account — is retained; fully reversible via restore).
    // Deliberately distinct from `visible`/`is_live`: archive is a fourth, STRONGER
    // gate checked first everywhere those are checked, and restore is the only
    // thing that clears it — an unrelated visibility toggle must never look like
    // (or accidentally cause) a restore. This column already existed live in
    // production from the unmerged archive-restaurants branch (9afe4cf) running its
    // own migration against the same database; this ALTER just gives it a real,
    // committed migration record so a fresh clone reproduces it.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS archived_by TEXT`,
    // Native Stripe Connect account + onboarding status, moved here from
    // disco_restaurant_accounts (2026-08-20) — restaurant-scoped, not per-admin.
    // A restaurant can have several admin rows (multi-admin conversion), and
    // ~10 read sites were resolving "the" value via ORDER BY id ASC LIMIT 1 on
    // the account table, which only worked by luck (the account rows never
    // actually disagreed in practice — confirmed empirically before this
    // migration: 0 conflicts across 44 restaurants). This is now the single
    // restaurant-scoped home. disco_restaurant_accounts.stripe_account_id /
    // stripe_onboarding_complete are left in place (stop writing, don't drop —
    // dropping is irreversible and nothing forces the timing).
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_account_id TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_onboarding_complete BOOLEAN DEFAULT false`,
    // Moved alongside stripe_account_id, same reason: the "Stripe Connected" Slack
    // dedup guard (notifyStripeConnectedOnChange) is inherently
    // restaurant-scoped, not per-admin — a restaurant with several admin rows
    // must fire the notification once, not once per row.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_connected_notified_at TIMESTAMPTZ`,
    // THE RESTAURANT'S OWN CONTACT ADDRESS — a property of the business, not of
    // a person. disco_restaurant_accounts.email is a LOGIN and is UNIQUE
    // fleet-wide, so one person can anchor at exactly one restaurant; a second
    // location they own can never have an account row and therefore had nowhere
    // to keep a contact address. That is why a copied location could not connect
    // Stripe at all. Nullable and additive: every reader of this table names its
    // columns (verified — there is no SELECT * on it anywhere), so nothing that
    // exists today can see this column, including every ordering path.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS contact_email TEXT`,
    // Snapshot of FM restaurants for fast public map loads — refreshed by
    // /api/admin/refresh-restaurant-cache (and the daily sync cron) so the public
    // /api/restaurants reads Neon only, never FM.
    `CREATE TABLE IF NOT EXISTS disco_restaurant_cache (
      restaurant_reference TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT,
      cuisine TEXT DEFAULT 'Other',
      description TEXT,
      image_url TEXT,
      lat NUMERIC,
      lng NUMERIC,
      location TEXT,
      address TEXT,
      cached_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // Reference (URL or filename) of a menu PDF a partner uploaded during
    // onboarding — recorded by /api/become-a-partner/complete.
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS menu_upload_url TEXT`,
    // Disco-native onboarding fields. `phone` is the restaurant's contact number;
    // `is_disco_native` marks a restaurant created entirely in Disco (no FM
    // record). `is_live` is RETAINED ONLY AS A COLUMN — it is not a concept and
    // gates nothing. Visibility and ordering are decided by Stripe connection,
    // the online-ordering toggle and the Map toggle, and nothing else. A few
    // call sites still read this column for unrelated purposes (multi-location
    // blocking, the team list, onboarding progress, the multi-unit count); each
    // is being re-pointed at one of the three. Never gate on it.
    // (cuisine already exists above.)
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS phone TEXT`,
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS is_live BOOLEAN DEFAULT false`,
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS is_disco_native BOOLEAN DEFAULT false`,
    // Square restaurant icon/logo, captured at onboarding (separate from image_url,
    // which is the wider marketplace/hero image). Both set via become-a-partner.
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS icon_url TEXT`,
    // IANA timezone (e.g. 'America/New_York') for the restaurant. Used by the
    // hourly order-reminders cron to compute the 24h-before-pickup window in the
    // restaurant's local time. NULL falls back to America/New_York in the cron.
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS timezone TEXT`,
    // Structured address parts + manual marketplace ordering — used by the
    // Locations management page (native, per disco group). `address` above holds
    // line 1; these split out the rest so the edit dialog round-trips cleanly and
    // the list can be drag-reordered.
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS address_line1 TEXT`,
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS address_line2 TEXT`,
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS city TEXT`,
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS state TEXT`,
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS zipcode TEXT`,
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS location_position INTEGER`,
    // Index the slug so the favorites enrichment can join on slug (some favorites
    // were stored by Sanity slug rather than the restaurant_reference UUID).
    `CREATE INDEX IF NOT EXISTS idx_disco_restaurant_cache_slug ON disco_restaurant_cache(slug)`,
    // Mirror of disco_restaurant_overrides.archived_at (the canonical flag) onto
    // the marketplace snapshot, so the discovery-feed query can filter archived
    // restaurants in one join instead of a second lookup. Kept in lockstep by
    // archiveDiscoNativeRestaurant/restoreDiscoNativeRestaurant (lib/disco-restaurant-archive.ts).
    `ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
    // Per-menu Disco-only settings (keyed by the FM/menu reference). Holds the
    // "Include Utensils" toggle — a Disco concept FM has no field for. When true,
    // the customer ordering page offers an optional "Include utensils" checkbox
    // that writes "Include utensils" to disco_orders.note at placement.
    `CREATE TABLE IF NOT EXISTS disco_menu_settings (
      menu_reference UUID PRIMARY KEY,
      restaurant_reference UUID,
      include_utensils BOOLEAN NOT NULL DEFAULT false,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // Disco-only per-menu image (keyed by the FM menu reference). FM's
    // MenuRequestDto has no image field — the menu image is a Disco addition
    // captured in MenuSettingsDialog and stored here alongside include_utensils.
    `ALTER TABLE disco_menu_settings ADD COLUMN IF NOT EXISTS image_url TEXT`,
    // Marketing-email opt-out — deliberately a standalone table, not a column on
    // fm_customers (which is itself import-populated from FM and could be
    // clobbered by a re-import) or on noise-machine's diners (a separate mirror
    // DB, and periodically re-synced). Keyed by lowercased/trimmed email so it
    // survives fm_customers having multiple rows per person. Only ever consulted
    // by marketing/announcement sends — transactional sends (order confirmations,
    // reminders, receipts) must never check this and don't reference this table.
    `CREATE TABLE IF NOT EXISTS marketing_email_opt_outs (
      email TEXT PRIMARY KEY,
      opted_out_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      source TEXT
    )`,
    // ── Marketing campaign send-log ────────────────────────────────────────────
    // ONE ROW PER ADDRESS PER CAMPAIGN, and email is the PRIMARY KEY of that
    // pair, which is the entire idempotency mechanism: the driver INSERTs the
    // claim BEFORE it calls Mailgun, so a crash between claim and send leaves a
    // row marked 'claimed' that a re-run skips rather than re-sending. A
    // re-run therefore cannot double-send, and that guarantee comes from the
    // constraint rather than from application care.
    //
    // Deliberately keyed (campaign, email) rather than email alone: the same
    // address will legitimately receive a DIFFERENT campaign later, and a
    // global unique-on-email would silently suppress it.
    //
    // Lives here rather than in noise-machine because the send itself runs
    // through this repo's sendEmail(), and the recipient data comes from this
    // repo's disco_restaurant_admin_list_cache — putting the log beside the
    // sender keeps the claim and the send in one database round-trip, with no
    // cross-repo coupling to get out of step.
    `CREATE TABLE IF NOT EXISTS marketing_send_log (
      campaign TEXT NOT NULL,
      email TEXT NOT NULL,
      restaurant_name TEXT,
      greeting_name TEXT,
      message_id TEXT,
      outcome TEXT NOT NULL DEFAULT 'claimed',
      error TEXT,
      claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      sent_at TIMESTAMPTZ,
      PRIMARY KEY (campaign, email)
    )`,
    // Kill flag, read between EVERY send rather than once at start-up — the
    // point is to stop a campaign that is already running without killing the
    // process (which would lose the pacing state and make the resume ambiguous).
    // One row per campaign; halted_at NULL means running.
    `CREATE TABLE IF NOT EXISTS marketing_campaign_control (
      campaign TEXT PRIMARY KEY,
      halted_at TIMESTAMPTZ,
      halted_by TEXT,
      note TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // Read-only mirror of FM's platform-wide customer list, kept current by a
    // daily cron (lib/fm-customer-sync.ts) so /api/export/customers stops
    // paging FM's live list (16,846 records, ~32s) on every call. These people
    // never log in — no password, no account. email is the only reliable key
    // (FM's own customerReference is null on every record, checked against
    // 2,000 live samples — not worth a column that's permanently empty).
    // first_name/last_name are parsed from FM's single `username` field
    // (heuristic — see splitUsername) rather than left null, which is what
    // this data has always rendered as (there is no separate firstName/
    // lastName field on this endpoint at all).
    `CREATE TABLE IF NOT EXISTS disco_customer_roster (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      first_name TEXT,
      last_name TEXT,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      removed_from_fm_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_disco_customer_roster_email ON disco_customer_roster(email)`,
  ]
  for (const s of statements) await sql.query(s)
  promoMigrated = true

  await runDiscoOrderMigrations()

  // One-time idempotent backfill: convert favorites stored by Sanity slug into
  // the canonical restaurant_reference UUID (the enrichment join keys on the
  // UUID). Runs here — after both disco_restaurant_cache (above) and
  // disco_customer_favorites (runDiscoOrderMigrations) exist. Only rows whose
  // stored value matches a cache slug AND isn't already a UUID are touched, and
  // any that would collide with an existing UUID favorite for that user are
  // skipped (the UNIQUE(customer_email, restaurant_reference) constraint).
  // Wrapped so a backfill hiccup can never break a request.
  try {
    await sql.query(`
      UPDATE disco_customer_favorites f
      SET restaurant_reference = c.restaurant_reference
      FROM disco_restaurant_cache c
      WHERE c.slug = f.restaurant_reference
        AND f.restaurant_reference !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND NOT EXISTS (
          SELECT 1 FROM disco_customer_favorites f2
          WHERE f2.customer_email = f.customer_email
            AND f2.restaurant_reference = c.restaurant_reference
        )
    `)
  } catch (e) {
    console.error('[migrations] favorites slug→uuid backfill skipped:', e instanceof Error ? e.message : e)
  }
}

// ── Customer saved-addresses schema ───────────────────────────────────────────
// Disco-native multi-address book per customer (FM only stores ONE address).
// Idempotent + cached per lambda; each address API route calls this at the top.
let customerAddressMigrated = false
export async function runCustomerAddressMigrations(): Promise<void> {
  if (customerAddressMigrated) return
  const statements = [
    `CREATE TABLE IF NOT EXISTS customer_addresses (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      customer_fm_reference TEXT NOT NULL,
      customer_email TEXT,
      label TEXT,
      address_line1 TEXT NOT NULL,
      address_line2 TEXT,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      zipcode TEXT NOT NULL,
      latitude NUMERIC,
      longitude NUMERIC,
      delivery_instructions TEXT,
      is_default BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_customer_addresses_customer ON customer_addresses(customer_fm_reference)`,
  ]
  for (const s of statements) await sql.query(s)
  customerAddressMigrated = true
}

// ── Customer card vault migration ─────────────────────────────────────────────
// The disco_customer_payment_methods table ships (in 001_disco_orders.sql) with
// UNIQUE(customer_email) — one card per customer. The multi-card vault needs many
// rows per email, so drop that constraint. Idempotent + cached per lambda.
let cardVaultMigrated = false
export async function runCustomerPaymentMethodMigrations(): Promise<void> {
  if (cardVaultMigrated) return
  try { await runDiscoOrderMigrations() } catch (e) { console.error('[card-vault] base migration warning:', e) }
  try {
    await sql`ALTER TABLE disco_customer_payment_methods DROP CONSTRAINT IF EXISTS disco_customer_payment_methods_customer_email_key`
  } catch (e) {
    console.error('[card-vault] drop-unique warning (non-fatal):', e)
  }
  cardVaultMigrated = true
}

// ── FM full order-history backfill tracking ───────────────────────────────────
// One-time fleet-wide backfill (app/api/admin/backfill-fm-history/route.ts):
// tracks, per restaurant, whether its complete FM order history has been pulled
// (not just the incremental cron's bounded recent-orders slice). A NULL-flag
// "cursor" rather than a numeric offset — resumable from any point regardless of
// restaurant-list changes, and self-documents progress via a plain query.
let fmHistoryBackfillMigrated = false
export async function runFmHistoryBackfillMigrations(): Promise<void> {
  if (fmHistoryBackfillMigrated) return
  try {
    await sql`ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS fm_history_backfilled_at TIMESTAMPTZ`
    await sql`ALTER TABLE disco_restaurant_cache ADD COLUMN IF NOT EXISTS fm_history_backfill_error TEXT`
  } catch (e) {
    console.error('[fm-history-backfill] migration warning:', e)
  }
  fmHistoryBackfillMigrated = true
}

// ── Disco-native order management schema ──────────────────────────────────────
// Reads lib/migrations/001_disco_orders.sql and executes it against the Neon
// DATABASE_URL. Idempotent (every statement is IF NOT EXISTS) and cached per
// lambda. The Neon HTTP driver runs one statement per round-trip, so we split the
// file on `;` and run each separately rather than sending the whole script.
let discoMigrated = false
export async function runDiscoOrderMigrations(): Promise<void> {
  if (discoMigrated) return

  const sqlPath = path.join(process.cwd(), 'lib', 'migrations', '001_disco_orders.sql')
  const file = await readFile(sqlPath, 'utf8')

  const statements = file
    // Drop full-line `--` comments so they don't get sent as empty statements.
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  for (const s of statements) await sql.query(s)
  discoMigrated = true
}

// Run a query that ASSUMES its tables already exist — true in production. Only
// when a table is genuinely missing do we pay for the migration suite (100 / 57
// / 46 sequential round-trips for orders / promo+core / menus) and retry once.
//
// Eagerly awaiting a suite on the hot path is what made cold requests take
// seconds: the favorites write path did it, and a cold un-favorite took 4.8s,
// so navigating before it committed made the removal look like it had silently
// reverted. Pass the suite that owns the tables the query touches.
//
// IMPORTANT: `run` is retried, so it must be safe to execute twice. Wrap a READ
// (or the first read in a sequence) — never a write that has already partially
// applied. On a write path, probe with a read first; by the time the write runs,
// the tables exist and the migration is cached for the rest of the lambda.
export async function withDiscoTables<T>(
  run: () => Promise<T>,
  migrate: () => Promise<void> = runDiscoOrderMigrations,
): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (!isUndefinedTableError(err)) throw err
    await migrate()
    return run()
  }
}

function isUndefinedTableError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null
  if (e?.code === '42P01') return true // undefined_table
  // undefined_column — the same "schema not migrated yet" state, one level down.
  // An additive ADD COLUMN IF NOT EXISTS (e.g. disco_restaurant_overrides.is_test)
  // lands on the first request that runs the suite, so a read that names the new
  // column on a cold lambda before then must migrate-and-retry rather than throw:
  // for the marketplace feed a throw is an empty marketplace.
  if (e?.code === '42703') return true
  return /relation ".*" does not exist|column ".*" does not exist/i.test(e?.message || '')
}

// ── Disco-native menu schema ──────────────────────────────────────────────────
// Reads lib/migrations/002_disco_menus.sql (categories + items). Same idempotent,
// split-on-`;`, cached-per-lambda approach as runDiscoOrderMigrations.
let discoMenuMigrated = false
export async function runDiscoMenuMigrations(): Promise<void> {
  if (discoMenuMigrated) return

  const sqlPath = path.join(process.cwd(), 'lib', 'migrations', '002_disco_menus.sql')
  const file = await readFile(sqlPath, 'utf8')

  const statements = file
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  for (const s of statements) await sql.query(s)
  discoMenuMigrated = true
}

// ── Menu drift detection ──────────────────────────────────────────────────────
// Reads lib/migrations/003_menu_drift.sql. Same idempotent, split-on-`;`,
// cached-per-lambda approach as runDiscoOrderMigrations.
let menuDriftMigrated = false
export async function runMenuDriftMigrations(): Promise<void> {
  if (menuDriftMigrated) return

  const sqlPath = path.join(process.cwd(), 'lib', 'migrations', '003_menu_drift.sql')
  const file = await readFile(sqlPath, 'utf8')

  const statements = file
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  for (const s of statements) await sql.query(s)
  menuDriftMigrated = true
}

// ── Checkout funnel capture ────────────────────────────────────────────────────
// Reads lib/migrations/004_checkout_funnel.sql. Same idempotent, split-on-`;`,
// cached-per-lambda approach as runDiscoOrderMigrations.
let checkoutFunnelMigrated = false
export async function runCheckoutFunnelMigrations(): Promise<void> {
  if (checkoutFunnelMigrated) return

  const sqlPath = path.join(process.cwd(), 'lib', 'migrations', '004_checkout_funnel.sql')
  const file = await readFile(sqlPath, 'utf8')

  const statements = file
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  for (const s of statements) await sql.query(s)
  checkoutFunnelMigrated = true
}

// ── Restaurant admin-list cache (manage-restaurants/ordering) ────────────────
// Reads lib/migrations/005_restaurant_admin_list_cache.sql. Same idempotent,
// split-on-`;`, cached-per-lambda approach as runMenuDriftMigrations.
let restaurantAdminListCacheMigrated = false
export async function runRestaurantAdminListCacheMigrations(): Promise<void> {
  if (restaurantAdminListCacheMigrated) return

  const sqlPath = path.join(process.cwd(), 'lib', 'migrations', '005_restaurant_admin_list_cache.sql')
  const file = await readFile(sqlPath, 'utf8')

  const statements = file
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  for (const s of statements) await sql.query(s)
  restaurantAdminListCacheMigrated = true
}

// ── Abandoned-checkout contact capture ───────────────────────────────────────
// Reads lib/migrations/006_checkout_contacts.sql. Same idempotent, split-on-`;`,
// cached-per-lambda approach as runCheckoutFunnelMigrations.
let checkoutContactsMigrated = false
export async function runCheckoutContactsMigrations(): Promise<void> {
  if (checkoutContactsMigrated) return

  const sqlPath = path.join(process.cwd(), 'lib', 'migrations', '006_checkout_contacts.sql')
  const file = await readFile(sqlPath, 'utf8')

  const statements = file
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  for (const s of statements) await sql.query(s)
  checkoutContactsMigrated = true
}

// ── Ops-alert deduplication ───────────────────────────────────────────────────
// Backs alertOnce() in lib/ops-alert.ts. See that file for the rule this exists
// to enforce; the short version is that an alert fires when a condition NEWLY
// becomes true, and this table is the memory that makes "newly" meaningful
// across stateless lambda invocations.
//
// Keyed on a caller-chosen string so the grain is the caller's decision — one
// row per order per alert kind, per restaurant, per whatever the condition is
// actually about. times_seen/last_seen_at are kept because "this has been true
// for 300 consecutive checks" is genuinely useful when reading back, and costs
// one UPDATE on a primary-key hit.
let alertDedupMigrated = false
export async function runAlertDedupMigrations(): Promise<void> {
  if (alertDedupMigrated) return
  const statements = [
    `CREATE TABLE IF NOT EXISTS disco_alert_dedup (
      alert_key TEXT PRIMARY KEY,
      first_alerted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      times_seen INTEGER NOT NULL DEFAULT 1,
      note TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_disco_alert_dedup_first ON disco_alert_dedup(first_alerted_at DESC)`,
    // 2026-10-23: a key can now CLEAR. slack_ts is the alert's own message, so
    // its "resolved" lands in its thread; resolved_at closes the key so a
    // returning condition posts fresh; fail_count backs the
    // N-failures-in-a-row threshold for scheduled jobs.
    `ALTER TABLE disco_alert_dedup ADD COLUMN IF NOT EXISTS slack_ts TEXT`,
    `ALTER TABLE disco_alert_dedup ADD COLUMN IF NOT EXISTS headline TEXT`,
    `ALTER TABLE disco_alert_dedup ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ`,
    `ALTER TABLE disco_alert_dedup ADD COLUMN IF NOT EXISTS fail_count INTEGER`,
    `CREATE INDEX IF NOT EXISTS idx_disco_alert_dedup_open ON disco_alert_dedup(alert_key) WHERE resolved_at IS NULL`,
  ]
  for (const s of statements) await sql.query(s)
  alertDedupMigrated = true
}

// ── Stripe capability snapshot ────────────────────────────────────────────────
// Backs lib/stripe-capability-refresh.ts. See that file for why the answer is
// stored rather than asked live on every render.
let stripeCapabilityMigrated = false
export async function runStripeCapabilityMigrations(): Promise<void> {
  if (stripeCapabilityMigrated) return
  const statements = [
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_charges_enabled BOOLEAN`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_payouts_enabled BOOLEAN`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_status TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_status_reason TEXT`,
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_status_checked_at TIMESTAMPTZ`,
    // charges_enabled as the account.updated webhook last saw it. Written ONLY by the webhook, so the
    // "Stripe Connected" alert compares against the previous event, never against the job above (which
    // could record "able" before the webhook arrives and swallow a real change). NULL = never seen.
    `ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS stripe_webhook_charges_enabled BOOLEAN`,
  ]
  for (const s of statements) await sql.query(s)
  stripeCapabilityMigrated = true
}
