import { NextRequest, NextResponse } from 'next/server'
import { getAdminAuthHeader, getAdminEmail } from '../../../../../../lib/admin-auth'
import { runMigrations } from '../../../../../../lib/db'
import { validateAdTrackingInput, googleTagIdsText } from '../../../../../../lib/ad-tracking'
import { readAdTracking, saveAdTracking, canonicalAdRef, siblingLocations } from '../../../../../../lib/ad-tracking-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Super Admin's view of a restaurant's "Ad tracking" IDs (lib/ad-tracking.ts). Same rule as the
// portal: IDs only, refused on save otherwise. The location is remapped to the ref the ordering
// page reads, as More Info does.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(_req: NextRequest, { params }: { params: Promise<{ ref: string }> }) {
  try { await getAdminAuthHeader() } catch { return NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const { ref: claimed } = await params
  if (!UUID_RE.test(claimed)) return NextResponse.json({ error: 'Invalid restaurant' }, { status: 400 })
  await runMigrations()
  const ref = await canonicalAdRef(claimed)
  const config = await readAdTracking(ref)
  const locations = await siblingLocations(ref).catch(() => [])
  return NextResponse.json({
    restaurant_reference: ref,
    googleTagIds: googleTagIdsText(config),
    googleConversionLabel: config.googleConversionLabel ?? '',
    metaPixelId: config.metaPixelId ?? '',
    locations: locations.length > 1 ? locations : [],
  })
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ ref: string }> }) {
  try { await getAdminAuthHeader() } catch { return NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const { ref: claimed } = await params
  if (!UUID_RE.test(claimed)) return NextResponse.json({ error: 'Invalid restaurant' }, { status: 400 })
  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  const result = validateAdTrackingInput({
    googleTagIds: body?.googleTagIds, googleConversionLabel: body?.googleConversionLabel, metaPixelId: body?.metaPixelId,
  })
  if (!result.ok) return NextResponse.json({ error: 'Nothing was saved. Check the highlighted fields.', fieldErrors: result.errors }, { status: 400 })

  const targets = new Set<string>([claimed])
  if (Array.isArray(body?.applyTo)) {
    for (const r of body.applyTo) {
      if (typeof r !== 'string' || !UUID_RE.test(r.trim())) return NextResponse.json({ error: 'Invalid location in the list. Nothing was saved.' }, { status: 400 })
      targets.add(r.trim())
    }
  }
  await runMigrations()
  const refs = [...new Set(await Promise.all([...targets].map(canonicalAdRef)))]
  await saveAdTracking({ refs, value: result.value, action: 'admin_overrides_update', actorEmail: await getAdminEmail(), authType: 'admin' })
  return NextResponse.json({
    ok: true,
    locationsSaved: refs.length,
    googleTagIds: googleTagIdsText(result.value),
    googleConversionLabel: result.value.googleConversionLabel ?? '',
    metaPixelId: result.value.metaPixelId ?? '',
  })
}
