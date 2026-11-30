import { NextRequest, NextResponse } from 'next/server'
import { sql, runDiscoOrderMigrations, withDiscoTables } from '../../../../lib/db'
import { hasAnyAdTracking } from '../../../../lib/ad-tracking'
import { readAdTrackingSafe, canonicalAdRef } from '../../../../lib/ad-tracking-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The confirmation page's restaurant ad tags (app/components/RestaurantAdTags.tsx). Answers with
// the restaurant's IDs ONLY for an order placed on the restaurant's own ordering link
// (source_of_order FAMILYMEAL, not Direct Entry). A marketplace order (DISCO) gets nothing, so a
// marketplace customer's confirmation never reaches the restaurant's ad accounts. The IDs are the
// same public values the restaurant's /order page already carries.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NONE = { restaurantRef: null, config: null }

export async function GET(req: NextRequest) {
  const orderRef = (req.nextUrl.searchParams.get('orderRef') || '').trim()
  if (!UUID_RE.test(orderRef)) return NextResponse.json(NONE)
  try {
    const rows = (await withDiscoTables(() => sql`
      SELECT restaurant_reference::text AS restaurant_reference, source_of_order, COALESCE(is_direct_entry, false) AS is_direct_entry
      FROM disco_orders
      WHERE (reference::text = ${orderRef} OR fm_order_reference::text = ${orderRef}) AND is_deleted = false
      LIMIT 1
    `, runDiscoOrderMigrations)) as { restaurant_reference: string | null; source_of_order: string | null; is_direct_entry: boolean }[]
    const o = rows[0]
    if (!o?.restaurant_reference || o.source_of_order !== 'FAMILYMEAL' || o.is_direct_entry) return NextResponse.json(NONE)
    const ref = await canonicalAdRef(o.restaurant_reference)
    const config = await readAdTrackingSafe(ref)
    if (!hasAnyAdTracking(config)) return NextResponse.json(NONE)
    return NextResponse.json({ restaurantRef: ref, config })
  } catch (e) {
    console.error('[order/ad-tags] failed:', e instanceof Error ? e.message : e)
    return NextResponse.json(NONE)
  }
}
