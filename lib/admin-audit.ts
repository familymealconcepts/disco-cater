import { sql } from './db'

// Append-only audit trail for sensitive admin actions. Reuses the existing,
// purpose-built disco_admin_audit table (already created by
// lib/master-login.ts's ensureAuditTable for MASTER_PASSWORD_LOGIN — same
// schema, declared again here IF NOT EXISTS rather than exported from there,
// so this file has no dependency on the master-login module). Answers "who
// archived/restored which restaurant, and when."
//
// notifications_update is the one action here written from the RESTAURANT portal
// rather than the admin portal, so its actor_email is a restaurant user (or a
// Disco staffer inside a master-password session), not an admin. It's in this
// table anyway: a notifications save is the settings write most likely to be
// disputed later ("you set this up, FM still says otherwise"), and before this
// existed, attributing one meant reconstructing it from MASTER_PASSWORD_LOGIN
// rows and disco_restaurant_overrides.updated_at by hand.
//
// Its `detail` carries { authType, before, after }. In `after`,
// adminOrderReminderEmailsEnabled: null means "the client did not send this
// field, so the stored value was preserved" — NOT "set to null". Compare
// against `before` to read the real resulting value.
//
// The *_update / stripe_disconnect family below is the settings-write trail
// added 2026-08-27 (Tier 1). All of them go through lib/settings-audit.ts,
// which documents the shared { authType, before, after } detail contract; the
// helpers there are the only thing that should be writing these actions.
export type AdminAuditAction =
  // admin portal — restaurant lifecycle
  | 'restaurant_archive' | 'restaurant_restore' | 'restaurant_permanent_delete' | 'CONVERTED_TO_NATIVE'
  // restaurant portal — settings
  | 'notifications_update' | 'disco_settings_update' | 'tax_rate_update'
  | 'online_ordering_update' | 'marketplace_visibility_update' | 'stripe_disconnect'
  // "Pause new orders" — feature removed 2026-11-23 (Closed Days replaced it); kept so the existing
  // audit rows of this action still type-check and display. Nothing writes it any more.
  | 'order_pause_update'
  // admin portal — settings
  | 'money_flow_update' | 'payout_schedule_update'
  // A Hold Payments change that did not complete (lib/money-flow-sync.ts): FamilyMeal refused,
  // read back a different value, or Disco's write failed. Logged so a partial change is visible.
  | 'money_flow_update_failed'
  | 'admin_overrides_update' | 'admin_cache_update'
  // the marketplace switch (disco_restaurant_overrides.visible), written ONLY by
  // lib/marketplace-switch.ts. marketplace_switch_update is the change itself,
  // for callers that do not already log their own row (go-live, bulk, location
  // block, clone, onboarding, scripts); marketplace_switch_refused is an attempt
  // to turn a TEST restaurant on, logged once whichever path tried it.
  // test_flag_update is the admin-only Test account toggle (is_test).
  | 'marketplace_switch_update' | 'marketplace_switch_refused' | 'test_flag_update'
  // credentials — a reset triggered on someone else's account (and the storage
  // the per-target cooldown in lib/password-reset.ts reads). actor_email is the
  // super admin who clicked, or null for a self-service reset.
  | 'password_reset_sent'
  // Restaurant Admins page (Super Admin): a person's location list, name,
  // removal, and the Primary System Admin tag.
  | 'restaurant_admin_update' | 'restaurant_admin_remove' | 'primary_system_admin_change'
  // diner self-service — a customer deleting their own account from the Security
  // page. Written INSIDE the delete statement (app/api/auth/delete-account) so
  // the trail and the delete commit together; actor_email is the deleted diner.
  | 'customer_account_deleted'
  // A location created or updated from a group onboarding sheet by a
  // one-off script (scripts/chubby-onboarding-2026-10.ts, 23 Oct 2026).
  | 'location_created' | 'location_updated'
  // Menu Builder (Super Admin, lib/menu-builder): a built menu published to a
  // location, or a confirmed before → after update applied to one.
  | 'menu_builder_publish' | 'menu_builder_update'
  // Super Admin → Restaurants buttons that act on every restaurant at once (Peter, 2026-11-10): who
  // clicked and when. restaurant_reference is NULL on these rows; detail carries the run's result.
  | 'admin_list_refresh' | 'map_cache_refresh' | 'google_enrich_run'
  // Super Admin → Promotions (lib/promotions/diner-promotions.ts): a diner promotion given or cancelled.
  | 'diner_promotion_create' | 'diner_promotion_cancel'
  // NM OS Strategy: Cart Abandonment send buttons (lib/cart-outreach)
  | 'cart_outreach_send'

let auditTableEnsured = false
export async function ensureAuditTable(): Promise<void> {
  if (auditTableEnsured) return
  await sql`
    CREATE TABLE IF NOT EXISTS disco_admin_audit (
      id BIGSERIAL PRIMARY KEY,
      action TEXT NOT NULL,
      restaurant_reference TEXT,
      actor_email TEXT,
      detail JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `
  auditTableEnsured = true
}

// Best-effort: a logging failure must never block or fail the underlying
// archive/restore action, so callers do not need to handle a thrown error —
// it's swallowed and logged here.
export async function logAdminAction(params: {
  action: AdminAuditAction
  /** NULL for an action on no one restaurant (the fleet-wide buttons above). */
  restaurantReference: string | null
  actorEmail: string | null
  detail?: Record<string, unknown>
}): Promise<void> {
  try {
    await ensureAuditTable()
    await sql`
      INSERT INTO disco_admin_audit (action, restaurant_reference, actor_email, detail)
      VALUES (${params.action}, ${params.restaurantReference}, ${params.actorEmail ?? null},
              ${params.detail ? JSON.stringify(params.detail) : null}::jsonb)
    `
  } catch (e) {
    console.error('[admin-audit] failed to record action', params.action, params.restaurantReference,
      e instanceof Error ? e.message : e)
  }
}
