import { cache } from 'react'
import { sql, runMigrations, withDiscoTables } from './db'
import { getNativeLinkBySlug } from './multi-unit-links'
import { getLinkGradient, cacheAutoGradient } from './location-links'
import { stateFromAddress, stateFullName } from './us-states'
import { restaurantDisplayAddress } from './address-display'

// Resolves a restaurant-portal "Links" shareable slug (discocater.com/locations/
// {slug}) to the underlying FM locations and their Disco ordering pages.
//
// FM endpoint: GET /public-api/restaurants/group/{slug} — PUBLIC (no auth). It
// returns the multi-unit link's restaurants grouped by state:
//   [{ state, restaurants: [{ reference, businessName, businessNameWithoutSpaces,
//      address: { addressLine1, city, state, zipcode, latitude, longitude, phoneNumber } }] }]
// 404 (RESTAURANT_GROUP_NOT_FOUND) when the slug isn't a live locations page.
// The /group endpoint carries no link title/image; the real title comes from the
// disco_location_links mirror or, failing that, FM's /links/{url} `header`.

const FM = process.env.FM_API_BASE_URL || 'https://api.familymeal.com'

export interface LocationItem {
  restaurantReference: string
  businessName: string
  address: string
  /** State the FM group endpoint filed this location under — used to sort/group. */
  state: string
  /** disco_restaurant_cache.slug → /restaurants/[slug]; null when no cache row exists. */
  slug: string | null
  /** The address split for the card (Dec 11 design): street, then "City, ST ZIP". Display only. */
  street: string
  cityLine: string
  /** For search and "Find nearest". */
  city: string
  zip: string
  lat: number | null
  lng: number | null
}

export interface LocationLink {
  title: string
  image: string | null
  /**
   * Header brand gradient (CSS) to use when there is no banner `image`. Resolved
   * by precedence: manual override → cached/lazily-extracted brand gradient. null
   * when neither applies, so the page falls back to the generic Disco gradient.
   */
  gradient: string | null
  /** Brand logo, cuisine and hero photo for the top of the page: the first location that has each. */
  logo: string | null
  cuisine: string | null
  heroImage: string | null
  locations: LocationItem[]
}

interface CacheExtras { restaurant_reference: string; slug: string | null; icon_url: string | null; image_url: string | null; cuisine: string | null; lat: number | string | null; lng: number | string | null; city: string | null; zipcode: string | null }

const num = (v: number | string | null | undefined): number | null => { const n = typeof v === 'string' ? parseFloat(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null }

/** Splits a cleaned display address into the card's two lines: the street, then "City, ST ZIP". */
export function splitAddress(display: string, city?: string | null): { street: string; cityLine: string } {
  const fields = display.split(',').map(f => f.trim()).filter(Boolean)
  const c = (city || '').trim().toLowerCase()
  let at = c ? fields.map(f => f.toLowerCase()).lastIndexOf(c) : -1
  // No city to anchor on: the tail is the last field when it reads like "NC 27520" (plus the field before it).
  if (at <= 0 && fields.length >= 3 && /^[A-Za-z .]+\s+\d{5}(-\d{4})?$/.test(fields[fields.length - 1])) at = fields.length - 2
  if (at <= 0) return { street: display, cityLine: '' }
  return { street: fields.slice(0, at).join(', '), cityLine: fields.slice(at).join(', ') }
}

/** Brand-level extras (logo, cuisine, photo) from the first location that has each, and per-location extras by ref. */
function extrasFrom(rows: CacheExtras[], order: string[]) {
  const byRef = new Map(rows.map(r => [r.restaurant_reference, r]))
  const ordered = order.map(r => byRef.get(r)).filter(Boolean) as CacheExtras[]
  return {
    byRef,
    logo: ordered.find(r => r.icon_url)?.icon_url || null,
    cuisine: ordered.find(r => (r.cuisine || '').trim())?.cuisine?.trim() || null,
    photo: ordered.find(r => r.image_url)?.image_url || null,
  }
}

interface FmGroupRestaurant {
  reference?: string
  businessName?: string
  businessNameWithoutSpaces?: string
  address?: { addressLine1?: string; city?: string; state?: string; zipcode?: string }
}
interface FmStateGroup { state?: string; restaurants?: FmGroupRestaurant[] }

// Humanize the slug for the page heading (FM's group endpoint returns no title).
function titleFromSlug(slug: string): string {
  const cleaned = slug.replace(/[-_]+/g, ' ').trim()
  return cleaned ? cleaned.replace(/\b\w/g, c => c.toUpperCase()) : slug
}

function formatAddress(a?: FmGroupRestaurant['address']): string {
  if (!a) return ''
  if (a.addressLine1) return a.addressLine1
  return [a.city, a.state, a.zipcode].filter(Boolean).join(', ')
}

// Resolve the uploaded Link Image (and real title) from Neon — the restaurant
// portal mirrors every link create/update into disco_location_links, so the
// public page reads it with one fast indexed query (no FM auth, no listing
// scan). Best effort: a missing table/row or any DB error returns nulls and the
// page falls back to the slug-derived title + brand hero gradient.
async function resolveLinkBanner(slug: string): Promise<{ image: string | null; header: string | null }> {
  try {
    const rows = (await sql`
      SELECT image_url, title FROM disco_location_links WHERE slug = ${slug} LIMIT 1
    `) as { image_url: string | null; title: string | null }[]
    const row = rows[0]
    if (!row) return { image: null, header: null }
    return { image: row.image_url || null, header: row.title || null }
  } catch {
    return { image: null, header: null }
  }
}

// Resolve the header brand gradient for a link (used only when it has no banner
// image). Precedence: manual override → cached auto gradient (if its source image
// is unchanged) → lazily extract from the representative restaurant's logo, then
// marketplace image, and cache the result. Returns null → generic Disco gradient.
// A negative result (no usable brand color) is cached too (empty string keyed by
// the same source) so we don't re-download + re-process the image on every view.
async function resolveGradient(slug: string, representativeRef: string | null): Promise<string | null> {
  const g = await getLinkGradient(slug)
  if (g.override) return g.override

  // Representative restaurant's image sources (both FM and native restaurants live
  // in disco_restaurant_cache, keyed by reference: icon_url = logo, image_url =
  // marketplace photo).
  let iconUrl: string | null = null
  let imageUrl: string | null = null
  if (representativeRef) {
    try {
      const rows = (await sql`
        SELECT icon_url, image_url FROM disco_restaurant_cache
        WHERE restaurant_reference = ${representativeRef} LIMIT 1
      `) as { icon_url: string | null; image_url: string | null }[]
      iconUrl = rows[0]?.icon_url || null
      imageUrl = rows[0]?.image_url || null
    } catch { /* ignore — fall through to cache/generic */ }
  }
  if (!iconUrl && !imageUrl) return g.autoGradient // nothing to derive from

  const src = `${iconUrl || ''}|${imageUrl || ''}`
  // Already computed for this exact source (including a cached negative) → trust it.
  if (g.autoSrc === src) return g.autoGradient

  const { brandGradient } = await import('./brand-color') // defer sharp load
  const res = await brandGradient({ iconUrl, imageUrl }).catch(() => null)
  const css = res ? res.css : '' // '' = negative cache (no usable brand color)
  await cacheAutoGradient(slug, css, src)
  return css || null
}

// The real link title AND banner image, both from FM's /links/{url} endpoint
// ("...with header and image" — /group/{url} carries neither). Used as a
// fallback for FM links that were never mirrored into disco_location_links, or
// were mirrored before this table tracked images/were last edited outside this
// portal's upload UI (lib/location-links.ts's upsertLocationLink deliberately
// never re-syncs image_url from FM on conflict — see its own comment — so an
// image that only ever existed in FM stays there forever unless someone
// re-uploads through the crop UI). Confirmed real for Namkeen: FM's record has
// a populated `image.reference` while disco_location_links.image_url is null.
// Image URL built the same way the admin Links list's own imageUrl() helper
// does (manage/multi-unit-links/page.tsx) — same FM image CDN pattern used for
// restaurant hero images elsewhere (size=600). Best-effort: any failure →
// nulls (the caller then falls back to the slug / gradient).
async function fetchFmLink(slug: string): Promise<{ header: string | null; imageUrl: string | null }> {
  try {
    const res = await fetch(`${FM}/public-api/restaurants/links/${encodeURIComponent(slug)}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (!res.ok) return { header: null, imageUrl: null }
    const data = (await res.json().catch(() => null)) as { header?: string; image?: { reference?: string } } | null
    const header = data?.header?.trim() || null
    const ref = data?.image?.reference
    const imageUrl = ref ? `${FM}/public-api/images/${ref}/download?size=600` : null
    return { header, imageUrl }
  } catch {
    return { header: null, imageUrl: null }
  }
}

/**
 * Look up a locations link by slug. Returns null when FM has no live locations
 * page for the slug (404) or it resolves to zero restaurants — both render the
 * "no longer active" page. `cache()` dedupes the FM + Sanity work across
 * generateMetadata + the page render within a single request.
 */
export const getLocationLink = cache(async (slug: string): Promise<LocationLink | null> => {
  // Native link? Resolve entirely from Neon (zero FM). Members → disco_restaurant_cache
  // (live only, mirroring FM's onlineOrderingAllowed filter) → grouped by state on the
  // page. Native restaurants have their own /restaurants/{slug} pages.
  const nativeLink = await getNativeLinkBySlug(slug).catch(() => null)
  if (nativeLink) {
    if (!nativeLink.memberRefs.length) return null
    // ── MEMBERSHIP IS STORED; DISPLAY IS COMPUTED HERE ────────────────────────
    // A system admin's link membership is their choice and it persists untouched.
    // What renders is decided at READ time, every time, from the two things that
    // actually determine whether a customer can place an order:
    //
    //     online ordering is ON      (disco_restaurant_overrides.online_ordering_enabled)
    //     a Stripe account is attached (disco_restaurant_overrides.stripe_account_id)
    //
    // plus not archived. Those are exactly the conditions lib/restaurant-orderable.ts
    // gates checkout on, so the page can no longer show a location whose Order
    // button would immediately refuse. A member failing either is hidden SILENTLY
    // and stays a member; when it later meets both it reappears on its own, with
    // nobody doing anything.
    //
    // THIS REPLACES `c.is_live = true`, WHICH MEANT SOMETHING DIFFERENT. is_live is
    // a STORED marketplace-readiness flag, written at conversion and by admin
    // toggles — not a live statement about whether ordering works. It drifts:
    // EggBred - Brentwood is is_live = true with online ordering on and NO Stripe
    // account, so it rendered on the page and its Order button failed. The old
    // filter asked "was this marked live at some point", the new one asks "can a
    // customer order from it right now".
    // withDiscoTables + runMigrations: the is_test column is added by the suite,
    // and a cold lambda that reads it first must migrate-and-retry rather than
    // fall into the .catch below and render the link as "no longer active".
    const rows = (await withDiscoTables(() => sql`
      SELECT c.restaurant_reference, c.name, c.slug, c.address, c.location, c.state,
             c.address_line1, c.address_line2, c.city, c.zipcode,
             c.icon_url, c.image_url, c.cuisine, c.lat, c.lng
      FROM disco_restaurant_cache c
      JOIN disco_restaurant_overrides o ON o.restaurant_reference = c.restaurant_reference
      WHERE c.restaurant_reference = ANY(${nativeLink.memberRefs})
        AND o.archived_at IS NULL
        -- A test account is never shown to customers, here or on the marketplace
        -- (lib/marketplace-switch.ts). It stays a member of the link.
        AND o.is_test IS NOT TRUE
        AND o.online_ordering_enabled = true
        AND o.stripe_account_id IS NOT NULL
        -- ── AND STRIPE MUST NOT HAVE RESTRICTED IT ─────────────────────────
        -- An attached account is not the same as a working one. A restricted
        -- account passes the id check above and still cannot take the customer's
        -- money, which is the precise failure this filter exists to prevent.
        --
        -- CHARGES, NOT PAYOUTS, and the distinction is deliberate. charges_enabled
        -- = false means the order cannot complete, so hide it. An account that
        -- charges but cannot pay out stays VISIBLE: the order succeeds, the
        -- customer is served, and Stripe holds the money until the restaurant
        -- clears whatever is outstanding — recoverable, not lost. Three accounts
        -- are in that state today and hiding them would cancel completable orders
        -- over a problem no customer experiences.
        --
        -- IS NOT FALSE rather than = true, so NULL does not hide anyone. NULL
        -- means the snapshot has not been taken yet or Stripe could not be read —
        -- an open question, not a restriction. Taking a working storefront offline
        -- over a network blip would be a worse failure than the one being fixed.
        AND o.stripe_charges_enabled IS NOT FALSE
    `, runMigrations).catch(() => [])) as { restaurant_reference: string; name: string; slug: string | null; address: string | null; location: string | null; state: string | null;
           address_line1: string | null; address_line2: string | null; city: string | null; zipcode: string | null
           icon_url: string | null; image_url: string | null; cuisine: string | null; lat: number | string | null; lng: number | string | null }[]
    if (!rows.length) return null
    const extras = extrasFrom(rows, nativeLink.memberRefs)
    const locations: LocationItem[] = rows.map(r => ({
      restaurantReference: r.restaurant_reference,
      businessName: r.name || 'Restaurant',
      // DISPLAY ONLY. The stored c.address repeats its own city/state/zip tail
      // (see lib/address-display.ts); this renders the single clean copy. The
      // column itself is untouched — the state parse below still reads it.
      address: restaurantDisplayAddress(r) || '',
      // The STRUCTURED column first. disco_restaurant_cache.state is the field
      // `address` is assembled from, so it is the source and the string is the
      // derivative — parsing the string to recover it was always backwards.
      // stateFullName() absorbs the shapes FM actually stores ("GA", "Georgia",
      // "NEW JERSEY", "Nevada "). It returns '' for the ~20 rows holding a NYC
      // borough ("QUEENS", "Brooklyn", "Manhattan"), which is not a state and
      // must not become a heading — those fall through to the address, where
      // the real state still sits in its own field (", NY 11375,").
      state: stateFullName(r.state) || stateFromAddress(r.location) || stateFromAddress(r.address) || '',
      slug: r.slug || null,
      ...splitAddress(restaurantDisplayAddress(r) || '', r.city),
      city: (r.city || '').trim(),
      zip: (r.zipcode || '').trim() || ((restaurantDisplayAddress(r) || '').match(/\b\d{5}(?:-\d{4})?\b/) || [''])[0],
      lat: num(r.lat), lng: num(r.lng),
    }))
    const banner = await resolveLinkBanner(slug)
    const gradient = banner.image ? null : await resolveGradient(slug, nativeLink.memberRefs[0] || null)
    return { title: nativeLink.title || titleFromSlug(slug), image: banner.image, gradient,
      logo: extras.logo, cuisine: extras.cuisine, heroImage: banner.image || extras.photo, locations }
  }

  let res: Response
  try {
    res = await fetch(`${FM}/public-api/restaurants/group/${encodeURIComponent(slug)}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
  } catch {
    return null
  }
  if (!res.ok) return null // includes FM's 404 RESTAURANT_GROUP_NOT_FOUND

  const groups = (await res.json().catch(() => null)) as FmStateGroup[] | null
  if (!Array.isArray(groups)) return null

  // Keep the state each restaurant was grouped under (the group's `state`, or
  // the restaurant's own address.state as a fallback) so the page can sort by it.
  const flat: (FmGroupRestaurant & { _state?: string })[] = []
  for (const g of groups) {
    if (Array.isArray(g?.restaurants)) {
      for (const r of g.restaurants) flat.push({ ...r, _state: g.state || r.address?.state })
    }
  }
  if (flat.length === 0) return null

  // Resolve each FM restaurant's slug from disco_restaurant_cache — the SAME
  // table/column the customer-facing restaurant detail page uses (shared.tsx's
  // getCachedRestaurant/loadDiscoNativeRestaurant) — rather than Sanity. Sanity's
  // slug.current is frozen from whenever that doc was last touched and drifts
  // from the real, current slug (confirmed: 3 of 6 Namkeen locations had a wrong
  // or missing Sanity-derived slug, generating a 404ing link). Keying off the
  // same source of truth as the detail page means these two can't drift apart
  // again — if a restaurant's real slug ever changes, both pages see it at once.
  const refs = flat.map(r => r.reference).filter(Boolean) as string[]
  const cacheRows = (refs.length
    ? await sql`SELECT restaurant_reference, slug, icon_url, image_url, cuisine, lat, lng, city, zipcode FROM disco_restaurant_cache WHERE restaurant_reference = ANY(${refs})`.catch(() => [])
    : []) as CacheExtras[]
  const extras = extrasFrom(cacheRows, refs)
  const slugByRef = new Map(cacheRows.map(r => [r.restaurant_reference, r.slug]))

  const locations: LocationItem[] = flat.map(r => {
    const ref = r.reference || ''
    return {
      restaurantReference: ref,
      businessName: r.businessName || 'Restaurant',
      address: formatAddress(r.address),
      state: r._state || r.address?.state || '',
      slug: (ref && slugByRef.get(ref)) || null,
      ...splitAddress(formatAddress(r.address), r.address?.city),
      city: (r.address?.city || '').trim(),
      zip: (r.address?.zipcode || extras.byRef.get(ref)?.zipcode || '').trim(),
      lat: num(extras.byRef.get(ref)?.lat), lng: num(extras.byRef.get(ref)?.lng),
    }
  })

  // Resolve the uploaded Link Image and real title for the header background.
  // Title priority: mirrored disco_location_links.title → FM's own /links/{url}
  // header → humanized slug. Image priority: mirrored disco_location_links.image_url
  // (explicit override, always wins if set) → FM's own /links/{url} image → gradient
  // (final fallback, computed below only when there's no image from either source).
  // One shared FM call covers both fallbacks — only made when the mirror is missing
  // at least one of the two, never when Neon already has everything.
  const banner = await resolveLinkBanner(slug)
  const fmLink = (!banner.header || !banner.image) ? await fetchFmLink(slug) : { header: null, imageUrl: null }
  const title = banner.header || fmLink.header || titleFromSlug(slug)
  const image = banner.image || fmLink.imageUrl
  const gradient = image ? null : await resolveGradient(slug, flat[0]?.reference || null)

  return {
    title,
    image,
    gradient,
    logo: extras.logo,
    cuisine: extras.cuisine,
    heroImage: image || extras.photo,
    locations,
  }
})
