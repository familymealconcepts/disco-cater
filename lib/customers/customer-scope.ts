import { cookies } from 'next/headers'
import { sql } from '../db'
import { SELECTED_RESTAURANT_COOKIE } from '../restaurant-auth'
import type { RestaurantAuthContext } from '../restaurant-auth-context'
import { getCallerScopeRefs } from '../order/order-scope'

// ── Customers page: "All Locations" for a Restaurant Owner (Peter, 2026-12-11) ──
// Same rule as the Orders list (app/api/restaurant/orders/route.ts): a Disco
// SYSTEM_ADMIN with no location picked in the switcher is in "All Locations" and
// sees every location the account already reaches; picking a location shows just
// that one. Before this the Customers list and the customer detail page always
// answered for ONE location (resolveDiscoScopeRef: the picked one, else the home
// location) while the sidebar said "All Locations", so an owner whose home
// location has no orders saw an empty page.
//
// NO ACCESS IS DECIDED HERE. The location set is getCallerScopeRefs — the existing
// role-gated lookup the Orders list and every /orders/[ref] route already use.
// Every other case (a location picked, ADMIN, SUPER_ADMIN, an FM session) returns
// null and the caller keeps its existing single-location path unchanged.
//
// FamilyMeal-backed locations are left OUT of the all-locations view: their
// customers are not in Disco's database (they come from FamilyMeal one location at
// a time). They're returned as `excluded` so the page can say which, and why.

export interface AllLocationsCustomerScope {
  /** Disco-native locations whose customers are read from disco_orders (lowercase UUIDs). */
  nativeRefs: string[]
  /** Every location in the account's reach (native + excluded). */
  totalLocations: number
  /** FamilyMeal-backed (or unknown) locations left out, with names for the page note. Archived ones are not listed. */
  excluded: { ref: string; name: string }[]
}

export async function resolveAllLocationsCustomerScope(ctx: RestaurantAuthContext): Promise<AllLocationsCustomerScope | null> {
  if (ctx.authType !== 'disco' || ctx.role !== 'SYSTEM_ADMIN') return null
  const selected = ((await cookies()).get(SELECTED_RESTAURANT_COOKIE)?.value || '').trim()
  if (selected) return null // one location picked → existing single-location path

  const refs = [...new Set([...(await getCallerScopeRefs(ctx))].map(r => String(r).trim().toLowerCase()).filter(Boolean))]
  if (refs.length === 0) return null
  const rows = (await sql`
    SELECT LOWER(c.restaurant_reference::text) AS ref, c.name, c.is_disco_native,
           EXISTS (SELECT 1 FROM disco_restaurant_overrides o
                   WHERE o.restaurant_reference::text = c.restaurant_reference::text
                     AND o.archived_at IS NOT NULL) AS archived
    FROM disco_restaurant_cache c
    WHERE LOWER(c.restaurant_reference::text) = ANY(${refs})
  `) as { ref: string; name: string | null; is_disco_native: boolean | null; archived: boolean }[]
  const byRef = new Map(rows.map(r => [r.ref, r]))
  const nativeRefs: string[] = []
  const excluded: { ref: string; name: string }[] = []
  for (const ref of refs) {
    const r = byRef.get(ref)
    if (r?.is_disco_native === true) nativeRefs.push(ref)
    // An archived restaurant is gone, not "on FamilyMeal" — leave it off the note.
    else if (!r?.archived) excluded.push({ ref, name: (r?.name || '').trim() || 'A location not yet on Disco' })
  }
  // No Disco-native location at all → nothing to aggregate; keep today's path.
  if (nativeRefs.length === 0) return null
  excluded.sort((a, b) => a.name.localeCompare(b.name))
  return { nativeRefs, totalLocations: refs.length, excluded }
}
