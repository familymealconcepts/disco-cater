// Server-only: reads and writes a restaurant's ad tracking IDs on disco_restaurant_overrides.
// The rule for what they may hold is lib/ad-tracking.ts.
import { sql, runMigrations, withDiscoTables } from './db'
import { logSettingsChange } from './settings-audit'
import { adTrackingFromRow, rejectedAdColumns, type AdTrackingConfig, type AdTrackingRow } from './ad-tracking'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The ref whose overrides row the ordering page reads. A Disco-native restaurant with a leftover
 * FM reference is sometimes addressed by that FM ref, but its page reads the NATIVE ref's row
 * (the same remap the More Info and restaurant-overrides routes do).
 */
export async function canonicalAdRef(ref: string): Promise<string> {
  try {
    const nr = (await sql`
      SELECT restaurant_reference AS native_ref FROM disco_restaurant_accounts
      WHERE is_disco_native = true AND fm_restaurant_reference = ${ref} LIMIT 1
    `) as { native_ref: string }[]
    return nr[0]?.native_ref || ref
  } catch {
    return ref
  }
}

async function readRow(ref: string): Promise<AdTrackingRow | null> {
  const rows = (await sql`
    SELECT ad_google_ads_id, ad_ga4_id, ad_google_conversion_label, ad_meta_pixel_id
    FROM disco_restaurant_overrides WHERE restaurant_reference = ${ref} LIMIT 1
  `) as AdTrackingRow[]
  return rows[0] ?? null
}

/** The IDs as stored, checked: an invalid stored value comes back null (and is logged). */
export async function readAdTracking(ref: string): Promise<AdTrackingConfig> {
  const row = await readRow(ref)
  const bad = rejectedAdColumns(row)
  if (bad.length) console.warn(`[ad-tracking] skipped invalid stored ${bad.join(', ')} for ${ref}`)
  return adTrackingFromRow(row)
}

/** For the ordering page: never throws; a failed read loads no tags. */
export async function readAdTrackingSafe(ref: string): Promise<AdTrackingConfig | null> {
  try { return await withDiscoTables(() => readAdTracking(ref), runMigrations) } catch (e) {
    console.error('[ad-tracking] read failed:', e instanceof Error ? e.message : e)
    return null
  }
}

/**
 * Writes the four IDs to each location and records who changed what, in the same audit table
 * every other settings write uses. Logged before the write, as disco-settings does. `value` must
 * already have passed validateAdTrackingInput.
 */
export async function saveAdTracking(args: {
  refs: string[]
  value: AdTrackingConfig
  action: 'disco_settings_update' | 'admin_overrides_update'
  actorEmail: string | null
  authType: 'disco' | 'fm' | 'admin'
}): Promise<void> {
  const v = args.value
  for (const ref of args.refs) {
    const before = await readRow(ref).catch(() => null)
    await logSettingsChange({
      action: args.action,
      restaurantReference: ref,
      actorEmail: args.actorEmail,
      authType: args.authType,
      before: before ?? {},
      after: { ad_google_ads_id: v.googleAdsId, ad_ga4_id: v.ga4Id, ad_google_conversion_label: v.googleConversionLabel, ad_meta_pixel_id: v.metaPixelId },
      extra: { field: 'ad_tracking', locationsInSave: args.refs.length },
    })
    await sql`
      INSERT INTO disco_restaurant_overrides (restaurant_reference, ad_google_ads_id, ad_ga4_id, ad_google_conversion_label, ad_meta_pixel_id, updated_at)
      VALUES (${ref}, ${v.googleAdsId}, ${v.ga4Id}, ${v.googleConversionLabel}, ${v.metaPixelId}, NOW())
      ON CONFLICT (restaurant_reference) DO UPDATE SET
        ad_google_ads_id = EXCLUDED.ad_google_ads_id,
        ad_ga4_id = EXCLUDED.ad_ga4_id,
        ad_google_conversion_label = EXCLUDED.ad_google_conversion_label,
        ad_meta_pixel_id = EXCLUDED.ad_meta_pixel_id,
        updated_at = NOW()
    `
  }
}

export interface AdLocation { reference: string; name: string }

/** Names for a list of refs, in name order. Unknown refs keep a blank name. */
export async function locationNames(refs: string[]): Promise<AdLocation[]> {
  const clean = [...new Set(refs.filter(r => UUID_RE.test(r)))]
  if (!clean.length) return []
  const rows = (await sql`
    SELECT restaurant_reference AS reference, COALESCE(name, '') AS name
    FROM disco_restaurant_cache WHERE restaurant_reference = ANY(${clean})
  `) as AdLocation[]
  const byRef = new Map(rows.map(r => [String(r.reference), String(r.name || '')]))
  return clean.map(r => ({ reference: r, name: byRef.get(r) || '' })).sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * A restaurant's other locations, for Super Admin's "apply to all locations": every location
 * reachable by a restaurant-side account (not a Disco or FamilyMeal team address) that can reach
 * this one, through disco_restaurant_location_access. Includes the restaurant itself.
 */
export async function siblingLocations(ref: string): Promise<AdLocation[]> {
  const rows = (await sql`
    SELECT DISTINCT a2.restaurant_reference AS reference
    FROM disco_restaurant_location_access a1
    JOIN disco_restaurant_location_access a2 ON a2.account_email = a1.account_email
    WHERE a1.restaurant_reference = ${ref}
      AND a1.account_email NOT ILIKE '%@discocater.com'
      AND a1.account_email NOT ILIKE '%@familymeal.com'
  `) as { reference: string }[]
  return locationNames([ref, ...rows.map(r => String(r.reference))])
}
