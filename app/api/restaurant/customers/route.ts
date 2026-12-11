import { NextRequest, NextResponse } from 'next/server'
import { getRestaurantAuthHeader, getRestaurantRef } from '../../../../lib/restaurant-auth'
import { getRestaurantAuthContext, resolveDiscoScopeRef } from '../../../../lib/restaurant-auth-context'
import { sql, runDiscoOrderMigrations } from '../../../../lib/db'
import { PLACEHOLDER_EMAIL_SQL_PATTERN } from '../../../../lib/customer-email-guard'
import { isDiscoNativeRestaurant } from '../../../../lib/order/native-checkout'
import { PERSONAL_EMAIL_DOMAINS, CUSTOMER_SORT_KEYS, type CustomerSortKey } from '../../../../lib/customers/customer-type'
import { resolveAllLocationsCustomerScope, type AllLocationsCustomerScope } from '../../../../lib/customers/customer-scope'

const FM = process.env.FM_API_BASE_URL || 'https://api.familymeal.com'

// Orders that count toward a customer's history (placed + paid; excludes carts /
// reservations that never paid).
const PAID = ['DUE', 'COMPLETED', 'PAID', 'PARTIAL_REFUND', 'REFUND']

// Disco-native customer CRM — derived from disco_orders (the data FM used to serve).
// ONE ROW PER CUSTOMER across `refs` (one location, or every Disco location of a
// Restaurant Owner in "All Locations" — see lib/customers/customer-scope.ts):
// name/phone from their latest order, order count, lifetime spend and last order
// totalled across those locations, plus how many of the locations they ordered from
// (locationCount) and the latest one's name (locationName). The customer is the
// email, case-insensitively — the detail page and its orders route match on
// LOWER(customer_email) too. Returns FM's { content, totalElements } envelope +
// field names so the page needs no changes.
async function discoCustomers(refs: string[], req: NextRequest, all: AllLocationsCustomerScope | null) {
  if (!refs.length) return NextResponse.json({ content: [], totalElements: 0, totalPages: 0, number: 0, size: 25 })
  const sp = req.nextUrl.searchParams
  const search = (sp.get('search') || '').trim().toLowerCase()
  // Server-side pagination (was: returned ALL customers with totalElements =
  // rows.length, so the page's pager was a no-op and large CRMs got one unbounded
  // response — RL15). Matches the FM path, which forwards page/size.
  const page = Math.max(0, parseInt(sp.get('page') || '0', 10) || 0)
  const size = Math.min(200, Math.max(1, parseInt(sp.get('size') || '25', 10) || 25))
  await runDiscoOrderMigrations()

  // Sort + type filter run HERE, over the whole result, before paginating (Peter,
  // 2026-12-11). They used to run in the browser over the 25 loaded rows, so
  // "Total Spend ↓" on a 447-customer list sorted one page. Sort key and direction
  // are allow-listed and only ever compared as bound parameters in CASE arms —
  // never spliced into SQL text. Ties break on the customer, so pages are stable.
  const sortRaw = sp.get('sort') || 'lastOrder'
  const sort: CustomerSortKey = (CUSTOMER_SORT_KEYS as readonly string[]).includes(sortRaw) ? sortRaw as CustomerSortKey : 'lastOrder'
  const dirRaw = (sp.get('dir') || '').toLowerCase()
  const dir = dirRaw === 'asc' || dirRaw === 'desc' ? dirRaw : (sort === 'name' || sort === 'email' || sort === 'type' ? 'asc' : 'desc')
  const typeRaw = sp.get('type') || 'all'
  const type = typeRaw === 'Social' || typeRaw === 'Corporate' ? typeRaw : 'all'
  const personal = [...PERSONAL_EMAIL_DOMAINS]

  const rows = (await sql`
    WITH agg AS (
      SELECT
        LOWER(o.customer_email) AS "customerReference",
        (ARRAY_AGG(o.customer_email ORDER BY o.order_date DESC NULLS LAST))[1] AS email,
        (ARRAY_AGG(NULLIF(TRIM(COALESCE(o.customer_first_name, '') || ' ' || COALESCE(o.customer_last_name, '')), '') ORDER BY o.order_date DESC NULLS LAST))[1] AS username,
        (ARRAY_AGG(NULLIF(o.customer_phone, '') ORDER BY o.order_date DESC NULLS LAST))[1] AS "phoneNumber",
        COUNT(*)::int AS "numberOfOrders",
        COALESCE(SUM(o.total), 0)::float8 AS totalspend,
        MAX(o.order_date) AS last_order,
        to_char(MAX(o.order_date), 'YYYY-MM-DD') AS "lastOrderDate",
        COUNT(DISTINCT o.restaurant_reference)::int AS "locationCount",
        (ARRAY_AGG(c.name ORDER BY o.order_date DESC NULLS LAST))[1] AS "locationName"
      FROM disco_orders o
      LEFT JOIN disco_restaurant_cache c ON c.restaurant_reference::text = o.restaurant_reference::text
      WHERE o.restaurant_reference = ANY(${refs}::uuid[])
        AND o.customer_email IS NOT NULL AND o.customer_email <> ''
        AND o.customer_email NOT LIKE ${PLACEHOLDER_EMAIL_SQL_PATTERN}
        AND o.order_status = ANY(${PAID})
        AND (${search} = '' OR LOWER(o.customer_email) LIKE '%' || ${search} || '%'
             OR LOWER(COALESCE(o.customer_first_name, '') || ' ' || COALESCE(o.customer_last_name, '')) LIKE '%' || ${search} || '%')
      GROUP BY LOWER(o.customer_email)
    ), typed AS (
      SELECT agg.*,
             CASE WHEN LOWER(TRIM(split_part(agg.email, '@', 2))) = ANY(${personal}) THEN 'Social' ELSE 'Corporate' END AS ctype
      FROM agg
    )
    SELECT "customerReference", email, username, "phoneNumber", "numberOfOrders", totalspend,
           "lastOrderDate", "locationCount", "locationName",
           COUNT(*) OVER ()::int AS total_count
    FROM typed
    WHERE ${type} = 'all' OR ctype = ${type}
    ORDER BY
      CASE WHEN ${sort} = 'spend'     AND ${dir} = 'desc' THEN totalspend END DESC NULLS LAST,
      CASE WHEN ${sort} = 'spend'     AND ${dir} = 'asc'  THEN totalspend END ASC  NULLS LAST,
      CASE WHEN ${sort} = 'orders'    AND ${dir} = 'desc' THEN "numberOfOrders" END DESC NULLS LAST,
      CASE WHEN ${sort} = 'orders'    AND ${dir} = 'asc'  THEN "numberOfOrders" END ASC  NULLS LAST,
      CASE WHEN ${sort} = 'lastOrder' AND ${dir} = 'desc' THEN last_order END DESC NULLS LAST,
      CASE WHEN ${sort} = 'lastOrder' AND ${dir} = 'asc'  THEN last_order END ASC  NULLS LAST,
      CASE WHEN ${sort} = 'name'      AND ${dir} = 'desc' THEN LOWER(username) END DESC NULLS LAST,
      CASE WHEN ${sort} = 'name'      AND ${dir} = 'asc'  THEN LOWER(username) END ASC  NULLS LAST,
      CASE WHEN ${sort} = 'email'     AND ${dir} = 'desc' THEN LOWER(email) END DESC NULLS LAST,
      CASE WHEN ${sort} = 'email'     AND ${dir} = 'asc'  THEN LOWER(email) END ASC  NULLS LAST,
      CASE WHEN ${sort} = 'type'      AND ${dir} = 'desc' THEN ctype END DESC NULLS LAST,
      CASE WHEN ${sort} = 'type'      AND ${dir} = 'asc'  THEN ctype END ASC  NULLS LAST,
      last_order DESC NULLS LAST,
      "customerReference" ASC
    LIMIT ${size} OFFSET ${page * size}
  `) as (Record<string, unknown> & { total_count?: number })[]

  // The window count rides on every row; a page past the end has none, so count once.
  let total = rows[0]?.total_count ?? 0
  if (rows.length === 0 && page > 0) {
    const t = (await sql`
      SELECT count(*)::int AS n FROM (
        SELECT (ARRAY_AGG(customer_email ORDER BY order_date DESC NULLS LAST))[1] AS email
        FROM disco_orders
        WHERE restaurant_reference = ANY(${refs}::uuid[])
          AND customer_email IS NOT NULL AND customer_email <> ''
          AND customer_email NOT LIKE ${PLACEHOLDER_EMAIL_SQL_PATTERN}
          AND order_status = ANY(${PAID})
          AND (${search} = '' OR LOWER(customer_email) LIKE '%' || ${search} || '%'
               OR LOWER(COALESCE(customer_first_name, '') || ' ' || COALESCE(customer_last_name, '')) LIKE '%' || ${search} || '%')
        GROUP BY LOWER(customer_email)
      ) a
      WHERE ${type} = 'all'
         OR (CASE WHEN LOWER(TRIM(split_part(a.email, '@', 2))) = ANY(${personal}) THEN 'Social' ELSE 'Corporate' END) = ${type}
    `) as { n: number }[]
    total = t[0]?.n ?? 0
  }
  for (const r of rows) delete r.total_count
  return NextResponse.json({
    content: rows, totalElements: total, totalPages: Math.ceil(total / size), number: page, size,
    // Sort + type filter were applied server-side over the whole list; the page
    // must show rows in this order and not re-sort them.
    serverSorted: true, sort, dir, type,
    // What this list covers, for the page's note. Present only in "All Locations".
    ...(all ? { scope: { mode: 'all', locations: all.nativeRefs.length, totalLocations: all.totalLocations, excluded: [...new Set(all.excluded.map(e => e.name))] } } : {}),
  })
}

export async function GET(req: NextRequest) {
  // Disco-native restaurants: build the CRM from Neon (was FM-only → 401).
  const ctx = await getRestaurantAuthContext()
  // KEYED ON THE RESTAURANT, NOT THE SESSION. resolveDiscoScopeRef now answers for
  // an FM session too, so the scope is resolved first and the branch asks whether
  // THAT restaurant is native. Our team is always on a master-password FM session,
  // which is why a native restaurant's data used to be fetched from FamilyMeal.
  // Restaurant Owner in "All Locations": every Disco location the account already
  // reaches (same lookup as the Orders list). Every other case → one location, as before.
  const all = ctx ? await resolveAllLocationsCustomerScope(ctx) : null
  if (all) return discoCustomers(all.nativeRefs, req, all)
  const nativeScopeRef = ctx ? await resolveDiscoScopeRef(ctx) : ''
  if (ctx && await isDiscoNativeRestaurant(nativeScopeRef)) return discoCustomers([nativeScopeRef], req, null)

  let h: Record<string, string>
  try { h = await getRestaurantAuthHeader() } catch {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }
  const restaurantRef = await getRestaurantRef()
  if (!restaurantRef) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  try {
    const sp = req.nextUrl.searchParams
    const params = new URLSearchParams()
    if (sp.get('page')) params.set('page', sp.get('page')!)
    if (sp.get('size')) params.set('size', sp.get('size')!)
    if (sp.get('sort')) params.set('sort', sp.get('sort')!)
    if (sp.get('search')) params.set('search', sp.get('search')!)
    params.set('restaurantReference', restaurantRef)

    const res = await fetch(`${FM}/api/customer/users?${params}`, { headers: h })
    if (!res.ok) return NextResponse.json({ error: 'Failed to fetch customers' }, { status: res.status })
    return NextResponse.json(await res.json())
  } catch {
    return NextResponse.json({ error: 'Unable to fetch customers' }, { status: 500 })
  }
}
