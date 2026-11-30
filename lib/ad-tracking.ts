// Restaurant ad tracking (Peter, 2026-11-29; asked for by Hoboken Pie's media team).
//
// A restaurant can give Disco its own Google tag IDs and Meta Pixel ID, so purchases on its own
// ordering link (/order/[slug], the 1P storefront) count in its own ad accounts. This module is
// the ONE rule for what those fields may hold. It is pure and runs on the server and in the
// browser alike: the save routes check with it, the ordering page checks again with it before
// rendering, and the browser loader checks a third time before handing a value to gtag or fbq.
//
// SECURITY. The fields hold IDs, never code. Disco writes every script itself and passes an ID
// as a plain argument (gtag('config', id), fbq('init', id)); an ID is never pasted into script
// text. A pasted snippet, a Google Tag Manager container (GTM-…) and anything malformed are
// refused on save. GTM is refused on purpose: a container lets whoever owns it publish ANY script
// onto the page from Google's console, which is the same as accepting pasted script. A value
// that reached the database some other way (by hand in SQL) is dropped when read, never loaded,
// and the database refuses one anyway (a CHECK constraint, lib/db.ts).

export const GOOGLE_ADS_ID_RE = /^AW-[0-9]{9,11}$/
export const GA4_ID_RE = /^G-[A-Z0-9]{8,12}$/
export const CONVERSION_LABEL_RE = /^[A-Za-z0-9_-]{10,40}$/
export const META_PIXEL_ID_RE = /^[0-9]{15,16}$/

/** Mirrors of the regexes above in Postgres syntax, for the CHECK constraint in lib/db.ts. */
export const PG_PATTERNS = {
  googleAds: '^AW-[0-9]{9,11}$',
  ga4: '^G-[A-Z0-9]{8,12}$',
  label: '^[A-Za-z0-9_-]{10,40}$',
  metaPixel: '^[0-9]{15,16}$',
} as const

export interface AdTrackingConfig {
  /** Google Ads tag, AW-… */
  googleAdsId: string | null
  /** Google Analytics 4 tag, G-… */
  ga4Id: string | null
  /** Google Ads conversion label: the part after the slash in AW-…/label. Needs googleAdsId. */
  googleConversionLabel: string | null
  /** Meta Pixel ID, 15–16 digits. */
  metaPixelId: string | null
}

export const EMPTY_AD_TRACKING: AdTrackingConfig = { googleAdsId: null, ga4Id: null, googleConversionLabel: null, metaPixelId: null }

export function hasAnyAdTracking(c: AdTrackingConfig | null | undefined): c is AdTrackingConfig {
  return !!c && !!(c.googleAdsId || c.ga4Id || c.metaPixelId)
}

/** What the form sends: the Google field may hold up to one AW- and one G- ID. */
export interface AdTrackingInput {
  googleTagIds?: unknown
  googleConversionLabel?: unknown
  metaPixelId?: unknown
}

export type AdTrackingResult = { ok: true; value: AdTrackingConfig } | { ok: false; errors: Partial<Record<'googleTagIds' | 'googleConversionLabel' | 'metaPixelId', string>> }

const SNIPPET_HINT = /[<>(){};"'`=]|script|function|gtag|fbq|https?:/i

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : '\u0000' // a non-string is never an ID
}

/**
 * Checks what the form sent. Never repairs a value beyond trimming spaces and upper-casing the
 * Google prefix (aw-… → AW-…): anything else wrong is refused with a message saying what an ID
 * looks like, and nothing is saved.
 */
export function validateAdTrackingInput(input: AdTrackingInput): AdTrackingResult {
  const errors: Partial<Record<'googleTagIds' | 'googleConversionLabel' | 'metaPixelId', string>> = {}
  let googleAdsId: string | null = null
  let ga4Id: string | null = null

  const googleRaw = text(input.googleTagIds)
  if (googleRaw) {
    if (googleRaw.length > 60 || SNIPPET_HINT.test(googleRaw)) {
      errors.googleTagIds = 'Enter only the ID, not the code snippet. It looks like AW-123456789 (Google Ads) or G-ABC123DEF4 (Google Analytics 4).'
    } else {
      for (const token of googleRaw.split(/[\s,]+/).filter(Boolean)) {
        const id = token.toUpperCase()
        if (id.startsWith('GTM-')) {
          errors.googleTagIds = "Google Tag Manager containers (GTM-…) can't be used: a container can publish any script onto your ordering page. Enter your Google Ads ID (AW-…) or Google Analytics 4 ID (G-…) instead."
          break
        }
        if (GOOGLE_ADS_ID_RE.test(id)) {
          if (googleAdsId && googleAdsId !== id) { errors.googleTagIds = 'Enter one Google Ads ID (AW-…) at most.'; break }
          googleAdsId = id
        } else if (GA4_ID_RE.test(id)) {
          if (ga4Id && ga4Id !== id) { errors.googleTagIds = 'Enter one Google Analytics 4 ID (G-…) at most.'; break }
          ga4Id = id
        } else {
          errors.googleTagIds = `"${token.slice(0, 30)}" isn't a Google tag ID. It looks like AW-123456789 (Google Ads) or G-ABC123DEF4 (Google Analytics 4).`
          break
        }
      }
    }
  }

  let googleConversionLabel: string | null = null
  const labelRaw = text(input.googleConversionLabel)
  if (labelRaw) {
    if (labelRaw.includes('/') && !SNIPPET_HINT.test(labelRaw)) {
      errors.googleConversionLabel = 'Enter only the part after the slash. In AW-123456789/AbC-D_efG-h12345, the label is AbC-D_efG-h12345.'
    } else if (!CONVERSION_LABEL_RE.test(labelRaw)) {
      errors.googleConversionLabel = "That isn't a conversion label. It's 10–40 letters, numbers, dashes or underscores, like AbC-D_efG-h12345."
    } else {
      googleConversionLabel = labelRaw
    }
  }
  if (googleConversionLabel && !googleAdsId && !errors.googleTagIds) {
    errors.googleConversionLabel = 'A conversion label needs your Google Ads ID (AW-…) in the Google tag field.'
  }

  let metaPixelId: string | null = null
  const metaRaw = text(input.metaPixelId)
  if (metaRaw) {
    if (META_PIXEL_ID_RE.test(metaRaw)) metaPixelId = metaRaw
    else if (SNIPPET_HINT.test(metaRaw) || metaRaw.length > 30) errors.metaPixelId = 'Enter only the Pixel ID, not the code snippet. It is 15 or 16 digits, like 123456789012345.'
    else errors.metaPixelId = "That isn't a Meta Pixel ID. It is 15 or 16 digits, like 123456789012345."
  }

  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, value: { googleAdsId, ga4Id, googleConversionLabel, metaPixelId } }
}

/** The Google field as the form shows it: "AW-…, G-…". */
export function googleTagIdsText(c: AdTrackingConfig | null | undefined): string {
  return [c?.googleAdsId, c?.ga4Id].filter(Boolean).join(', ')
}

export interface AdTrackingRow {
  ad_google_ads_id?: unknown
  ad_ga4_id?: unknown
  ad_google_conversion_label?: unknown
  ad_meta_pixel_id?: unknown
}

/**
 * Read side: what may actually be loaded. Each stored value is checked again on its own and
 * dropped when it fails, so a value written around the form (by hand in SQL, an old bug) is
 * never handed to gtag or fbq. A label is kept only with a valid Google Ads ID.
 */
export function adTrackingFromRow(row: AdTrackingRow | null | undefined): AdTrackingConfig {
  const s = (v: unknown) => (typeof v === 'string' ? v : '')
  const googleAdsId = GOOGLE_ADS_ID_RE.test(s(row?.ad_google_ads_id)) ? s(row?.ad_google_ads_id) : null
  const ga4Id = GA4_ID_RE.test(s(row?.ad_ga4_id)) ? s(row?.ad_ga4_id) : null
  const label = CONVERSION_LABEL_RE.test(s(row?.ad_google_conversion_label)) ? s(row?.ad_google_conversion_label) : null
  const metaPixelId = META_PIXEL_ID_RE.test(s(row?.ad_meta_pixel_id)) ? s(row?.ad_meta_pixel_id) : null
  return { googleAdsId, ga4Id, googleConversionLabel: googleAdsId ? label : null, metaPixelId }
}

/** Same check for a config that arrived over the network (the browser loader's last line of defense). */
export function sanitizeAdTracking(c: Partial<AdTrackingConfig> | null | undefined): AdTrackingConfig {
  return adTrackingFromRow({
    ad_google_ads_id: c?.googleAdsId, ad_ga4_id: c?.ga4Id,
    ad_google_conversion_label: c?.googleConversionLabel, ad_meta_pixel_id: c?.metaPixelId,
  })
}

/** Stored values that adTrackingFromRow would drop, by column, for logging. */
export function rejectedAdColumns(row: AdTrackingRow | null | undefined): string[] {
  const out: string[] = []
  const kept = adTrackingFromRow(row)
  if (row?.ad_google_ads_id != null && !kept.googleAdsId) out.push('ad_google_ads_id')
  if (row?.ad_ga4_id != null && !kept.ga4Id) out.push('ad_ga4_id')
  if (row?.ad_google_conversion_label != null && !kept.googleConversionLabel) out.push('ad_google_conversion_label')
  if (row?.ad_meta_pixel_id != null && !kept.metaPixelId) out.push('ad_meta_pixel_id')
  return out
}
