import { NextRequest, NextResponse } from 'next/server'
import { getRestaurantAuthHeader, getRestaurantRef } from '../../../../../../lib/restaurant-auth'
import { getRestaurantAuthContext, resolveDiscoScopeRef } from '../../../../../../lib/restaurant-auth-context'
import { sql, runDiscoOrderMigrations } from '../../../../../../lib/db'
import { isPlaceholderEmail } from '../../../../../../lib/customer-email-guard'
import { isDiscoNativeRestaurant } from '../../../../../../lib/order/native-checkout'
import { resolveAllLocationsCustomerScope } from '../../../../../../lib/customers/customer-scope'

const FM = process.env.FM_API_BASE_URL || 'https://api.familymeal.com'
const PAID = ['DUE', 'COMPLETED', 'PAID', 'PARTIAL_REFUND', 'REFUND']

// Disco-native per-customer order history from disco_orders. `ref` is the customer
// email (the CRM list uses it as customerReference). Scoped to the same locations as
// the Customers list: one location, or every Disco location of a Restaurant Owner in
// "All Locations" (lib/customers/customer-scope.ts). Each order carries its location.
async function discoCustomerOrders(refs: string[], email: string) {
  // The Customers list (app/api/restaurant/customers/route.ts) never surfaces a
  // placeholder as a clickable customer, so this shouldn't be reachable in the
  // normal UI flow — defensive guard anyway, since `ref` is a raw URL param.
  if (!refs.length || !email || isPlaceholderEmail(email)) return NextResponse.json({ content: [] })
  await runDiscoOrderMigrations()
  const rows = (await sql`
    SELECT o.order_number AS "orderNumber",
           to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate",
           COALESCE(o.total, 0)::float8 AS total,
           o.order_status AS status,
           o.order_type AS "orderType",
           o.reference,
           -- The detail page reads FM's field names; native rows used to send only
           -- total/status/reference, so its Total showed $0.00 and Status was blank.
           o.reference AS "orderReference",
           COALESCE(o.total, 0)::float8 AS "transactionsTotal",
           o.order_status AS "orderStatus",
           o.order_time::text AS "orderTime",
           o.delivery_type AS "deliveryType",
           c.name AS "locationName"
    FROM disco_orders o
    LEFT JOIN disco_restaurant_cache c ON c.restaurant_reference::text = o.restaurant_reference::text
    WHERE o.restaurant_reference = ANY(${refs}::uuid[])
      AND LOWER(o.customer_email) = ${email.toLowerCase()}
      AND o.order_status = ANY(${PAID})
    ORDER BY o.order_date DESC NULLS LAST, o.created_at DESC
  `) as Record<string, unknown>[]
  return NextResponse.json({ content: rows })
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ ref: string }> }
) {
  const { ref } = await params

  // Disco-native: read the customer's orders from Neon (was FM-only → 401).
  const ctx = await getRestaurantAuthContext()
  // KEYED ON THE RESTAURANT, NOT THE SESSION. resolveDiscoScopeRef now answers for
  // an FM session too, so the scope is resolved first and the branch asks whether
  // THAT restaurant is native. Our team is always on a master-password FM session,
  // which is why a native restaurant's data used to be fetched from FamilyMeal.
  const all = ctx ? await resolveAllLocationsCustomerScope(ctx) : null
  if (all) return discoCustomerOrders(all.nativeRefs, decodeURIComponent(ref))
  const nativeScopeRef = ctx ? await resolveDiscoScopeRef(ctx) : ''
  if (ctx && await isDiscoNativeRestaurant(nativeScopeRef)) return discoCustomerOrders([nativeScopeRef], decodeURIComponent(ref))

  let h: Record<string, string>
  try { h = await getRestaurantAuthHeader() } catch {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }
  const restaurantRef = await getRestaurantRef()
  if (!restaurantRef) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  try {
    const url = `${FM}/api/customer/users/${ref}/orders?from=RESTAURANT&restaurant_ref=${restaurantRef}`
    const res = await fetch(url, { headers: h })
    if (!res.ok) return NextResponse.json({ error: 'Failed to fetch customer orders' }, { status: res.status })
    return NextResponse.json(await res.json())
  } catch {
    return NextResponse.json({ error: 'Unable to fetch customer orders' }, { status: 500 })
  }
}
