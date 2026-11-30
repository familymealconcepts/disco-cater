import { NextRequest, NextResponse } from 'next/server'
import { getRestaurantAuthContext, resolveDiscoScopeRef } from '../../../../lib/restaurant-auth-context'
import { getRestaurantRef } from '../../../../lib/restaurant-auth'
import { requireWritableRestaurantRef, resolveWriteScope, isRefAllowed } from '../../../../lib/restaurant-write-scope'
import { runMigrations } from '../../../../lib/db'
import { restaurantActorEmail } from '../../../../lib/settings-audit'
import { validateAdTrackingInput, googleTagIdsText } from '../../../../lib/ad-tracking'
import { readAdTracking, saveAdTracking, canonicalAdRef, locationNames, siblingLocations, type AdLocation } from '../../../../lib/ad-tracking-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The restaurant portal's "Ad tracking" section (lib/ad-tracking.ts). Same sign-in and the same
// write check as More Info and the rest of Settings: any portal user who can save Settings for a
// location can save this for it, and nobody else. Its own route because both Settings pages
// (FM-backed and Disco-native) show the section, and disco-settings rewrites every column it owns.
async function currentRef(ctx: NonNullable<Awaited<ReturnType<typeof getRestaurantAuthContext>>>): Promise<string> {
  return ctx.authType === 'disco' ? await resolveDiscoScopeRef(ctx) : (await getRestaurantRef()) || ''
}

/** The locations "Apply to all my locations" covers: a System Admin's own list; a Super Admin's, this restaurant's group. */
async function applicableLocations(ref: string): Promise<AdLocation[]> {
  const scope = await resolveWriteScope()
  if (!scope) return []
  if (scope.isSuperAdmin) return siblingLocations(ref)
  if (scope.isSystemAdmin) return locationNames(scope.allowedRefs)
  return []
}

export async function GET() {
  const ctx = await getRestaurantAuthContext()
  if (!ctx) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const ref = await currentRef(ctx)
  if (!ref) return NextResponse.json({ error: 'No restaurant in context' }, { status: 400 })
  await runMigrations()
  const config = await readAdTracking(await canonicalAdRef(ref))
  const locations = await applicableLocations(ref).catch(() => [])
  return NextResponse.json({
    restaurant_reference: ref,
    googleTagIds: googleTagIdsText(config),
    googleConversionLabel: config.googleConversionLabel ?? '',
    metaPixelId: config.metaPixelId ?? '',
    locations: locations.length > 1 ? locations : [],
  })
}

export async function PUT(req: NextRequest) {
  const ctx = await getRestaurantAuthContext()
  if (!ctx) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  let body: Record<string, unknown>
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Invalid body' }, { status: 400 }) }

  // The ref the form was loaded for, checked against what this caller may write — never the
  // session's current selection (see disco-profile's PUT).
  const check = await requireWritableRestaurantRef(body?.restaurant_reference)
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status })

  const result = validateAdTrackingInput({
    googleTagIds: body?.googleTagIds, googleConversionLabel: body?.googleConversionLabel, metaPixelId: body?.metaPixelId,
  })
  if (!result.ok) return NextResponse.json({ error: 'Nothing was saved. Check the highlighted fields.', fieldErrors: result.errors }, { status: 400 })

  // "Apply to all my locations": every listed ref must be one this caller may write, or nothing is saved.
  const targets = new Set<string>([check.ref])
  if (Array.isArray(body?.applyTo)) {
    const scope = await resolveWriteScope()
    if (!scope) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    for (const r of body.applyTo) {
      const ref = typeof r === 'string' ? r.trim() : ''
      if (!isRefAllowed(scope, ref)) return NextResponse.json({ error: 'You do not have access to one of those locations. Nothing was saved.' }, { status: 403 })
      targets.add(ref)
    }
  }

  await runMigrations()
  const refs = [...new Set(await Promise.all([...targets].map(canonicalAdRef)))]
  await saveAdTracking({ refs, value: result.value, action: 'disco_settings_update', actorEmail: restaurantActorEmail(ctx), authType: ctx.authType })
  return NextResponse.json({
    ok: true,
    locationsSaved: refs.length,
    googleTagIds: googleTagIdsText(result.value),
    googleConversionLabel: result.value.googleConversionLabel ?? '',
    metaPixelId: result.value.metaPixelId ?? '',
  })
}
