// The browser side of restaurant ad tracking (lib/ad-tracking.ts): loads a restaurant's own
// Google tag and Meta Pixel on its own ordering link, and sends one purchase per completed order.
//
// WHERE. Only /order/[slug] (the restaurant's 1P storefront, app/components/RestaurantAdTags.tsx
// is rendered only when isFirstParty) and the confirmation page of an order placed there. Never
// the marketplace (/restaurants/[slug]), the map, or another restaurant's page: the marketplace
// route never even reads the IDs.
//
// SHARING THE PAGE WITH DISCO'S OWN TAGS. Disco's layout already runs gtag (G-KQV7RLHXTH) and
// Disco's Meta Pixel. There is one gtag and one fbq per page, so:
//   - Google: the restaurant's IDs are configured with send_page_view:false, and every event this
//     file sends names its destination (send_to). Disco's own events name G-KQV7RLHXTH
//     (lib/analytics.ts), so neither side's events reach the other.
//   - Meta: the restaurant's pixel is initialised with automatic configuration OFF (no automatic
//     button-click events and no automatic advanced matching from form fields), and every
//     restaurant event uses trackSingle with its own pixel ID. Disco's pixel is initialised and
//     sends its PageView first (the layout's inline script), so that never reaches the restaurant.
//
// PRIVACY: the same rules as Disco's own ad tags (Peter, 2026-11-29), not the cookie banner.
//   - A team browser (disco_internal=true) gets nothing: no restaurant tag loads, nothing is sent.
//   - Advertising opt-out (GPC or the /privacy-choices switch, lib/privacy-choices.ts): the Meta
//     Pixel does not load. Google tags load under the consent default Disco's layout already set
//     before any config, which is ad_storage / ad_user_data / ad_personalization 'denied' for an
//     opted-out visitor. This file never sets or changes consent.
//   - Nothing waits for, or reacts to, the cookie banner.
//
// ONCE PER ORDER. The purchase fires from the checkout drawer when Stripe confirms the payment
// (never from the confirmation page, whose link is in the emails and the SMS). A localStorage key
// per restaurant + order number stops a second send in this browser; transaction_id (Google) and
// eventID (Meta) carry the order number so the platforms can drop a repeat too.

import { sanitizeAdTracking, hasAnyAdTracking, type AdTrackingConfig } from './ad-tracking'
import { adTrackingOptedOut } from './privacy-choices'

type Fn = (...a: unknown[]) => void
type AdWindow = Window & { gtag?: Fn; fbq?: Fn }

export const RESTAURANT_PURCHASE_PREFIX = 'disco_restaurant_purchase_'

/** A team browser. A cookie jar that cannot be read counts as team, as the other loaders do. */
export function isInternalBrowser(): boolean {
  try { return document.cookie.includes('disco_internal=true') } catch { return true }
}

interface Active {
  ref: string
  config: AdTrackingConfig
  google: boolean
  meta: boolean
  ready: Promise<void>
}

const configuredGoogle = new Set<string>()
const initedMeta = new Set<string>()
let active: Active | null = null

function waitFor<T>(get: () => T | undefined, timeoutMs: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const start = Date.now()
    const tick = () => {
      let v: T | undefined
      try { v = get() } catch { v = undefined }
      if (v !== undefined) return resolve(v)
      if (Date.now() - start >= timeoutMs) return resolve(undefined)
      setTimeout(tick, 150)
    }
    tick()
  })
}

/**
 * Loads one restaurant's tags on this page. `register` (the ordering page) also makes it the
 * restaurant a purchase is sent for; the confirmation page loads for a page view only. Returns a
 * cleanup that unregisters it, so a later page cannot send a purchase to this restaurant.
 */
export function loadRestaurantTags(ref: string, raw: Partial<AdTrackingConfig> | null | undefined, opts: { register: boolean; timeoutMs?: number }): () => void {
  const config = sanitizeAdTracking(raw) // checked again: never hand gtag/fbq anything but an ID
  if (!hasAnyAdTracking(config)) return () => {}
  if (isInternalBrowser()) return () => {}
  const w = window as AdWindow
  const timeoutMs = opts.timeoutMs ?? 15000
  const googleIds = [config.googleAdsId, config.ga4Id].filter((x): x is string => !!x)
  const metaAllowed = !!config.metaPixelId && !adTrackingOptedOut()

  const state: Active = { ref, config, google: false, meta: false, ready: Promise.resolve() }
  state.ready = (async () => {
    // Disco's own gtag snippet defines window.gtag and sets the consent default in the same
    // script, so once gtag exists the consent default is already ahead of these configs.
    if (googleIds.length) {
      const gtag = await waitFor(() => w.gtag, timeoutMs)
      if (gtag) {
        try {
          for (const id of googleIds) {
            if (!configuredGoogle.has(id)) { gtag('config', id, { send_page_view: false }); configuredGoogle.add(id) }
          }
          gtag('event', 'page_view', { send_to: googleIds })
          state.google = true
        } catch { /* a vendor must never break the page */ }
      }
    }
    // Disco's pixel defines fbq only when the visitor is neither a team browser nor opted out,
    // and its init + PageView run in the same script, so they are already queued ahead of this.
    if (metaAllowed && config.metaPixelId) {
      const fbq = await waitFor(() => w.fbq, timeoutMs)
      if (fbq) {
        try {
          const id = config.metaPixelId
          if (!initedMeta.has(id)) {
            fbq('set', 'autoConfig', false, id)
            fbq('init', id)
            initedMeta.add(id)
          }
          fbq('trackSingle', id, 'PageView')
          state.meta = true
        } catch { /* never break the page */ }
      }
    }
  })()

  if (opts.register) active = state
  return () => { if (active === state) active = null }
}

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>

/**
 * True the first time it is asked about this restaurant's order in this browser, false after.
 * Storage that is unavailable or throws answers true: a missing guard can at worst double-count,
 * while one that answered false would drop a real purchase. The platforms' own de-duplication
 * (transaction_id, eventID) backs this up.
 */
export function firstRestaurantPurchase(ref: string, orderNumber: string, store: KeyValueStore | null | undefined): boolean {
  if (!orderNumber) return true
  try {
    if (!store) return true
    const key = `${RESTAURANT_PURCHASE_PREFIX}${ref}_${orderNumber}`
    if (store.getItem(key)) return false
    store.setItem(key, '1')
    return true
  } catch {
    return true
  }
}

function purchaseStore(): KeyValueStore | null {
  try { return window.localStorage } catch {}
  try { return window.sessionStorage } catch {}
  return null
}

/**
 * Sends the purchase to the restaurant whose ordering page is open. Called by the checkout drawer
 * only on the restaurant's own link (isFirstParty), never for Direct Entry, and only after the
 * payment succeeded. A no-op when no restaurant tags are registered on this page.
 */
export function fireRestaurantPurchase(p: { orderNumber: string | number; value: number }): void {
  const a = active
  if (!a) return
  if (isInternalBrowser()) return
  const transactionId = String(p.orderNumber)
  if (!firstRestaurantPurchase(a.ref, transactionId, purchaseStore())) return
  const value = Math.round((Number.isFinite(p.value) ? p.value : 0) * 100) / 100
  void a.ready.then(() => {
    const w = window as AdWindow
    try {
      if (a.google && w.gtag) {
        if (a.config.googleAdsId && a.config.googleConversionLabel) {
          w.gtag('event', 'conversion', { send_to: `${a.config.googleAdsId}/${a.config.googleConversionLabel}`, value, currency: 'USD', transaction_id: transactionId })
        }
        if (a.config.ga4Id) {
          w.gtag('event', 'purchase', { send_to: a.config.ga4Id, transaction_id: transactionId, value, currency: 'USD' })
        }
      }
      if (a.meta && w.fbq && a.config.metaPixelId) {
        w.fbq('trackSingle', a.config.metaPixelId, 'Purchase', { value, currency: 'USD', order_id: transactionId }, { eventID: `disco-order-${transactionId}` })
      }
    } catch { /* never break checkout */ }
  })
}
