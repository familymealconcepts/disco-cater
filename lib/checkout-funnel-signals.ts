// Pure rules for what the checkout funnel records about a session besides its stage: the device,
// 1P or 3P, whether it is the team's own traffic, and the code for a refused checkout. No imports
// beyond lib/attribution.ts's page rule, so scripts/tests/checkout-funnel-signals.test.ts can run
// every rule without a database. The request-reading half is lib/checkout-funnel-context.ts.
import { sourceForCheckoutPage } from './attribution'

export type FunnelDevice = 'mobile' | 'tablet' | 'desktop'
export type FunnelRoute = '1P' | '3P'
export type InternalReason = 'team_browser' | 'team_account' | 'super_admin' | 'automated'

// ── DEVICE: GA4'S THREE CATEGORIES, FROM THE USER-AGENT ─────────────────────
// Read on the server from the request header, never from the body, so every stage (including the
// ones /api/order/init and /api/order/place record) gets the same answer. An iPad on iPadOS 13+
// sends a Mac desktop User-Agent and is counted desktop -- GA4 counts it the same way. An empty or
// missing header is null (not recorded), never a guess.
export function deviceFromUserAgent(ua: string | null | undefined): FunnelDevice | null {
  if (!ua) return null
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua)) return 'tablet'
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return 'tablet'
  if (/Mobi|iPhone|iPod|Android|Windows Phone|BlackBerry|Opera Mini/i.test(ua)) return 'mobile'
  return 'desktop'
}

// ── 1P / 3P: THE PAGE THE CHECKOUT RAN ON ───────────────────────────────────
// The same rule orders are attributed with (lib/attribution.ts): the restaurant's own /order/ link
// is 1P, a marketplace page is 3P, anything else is not recorded.
export function routeFromPagePath(path: string | null): FunnelRoute | null {
  const source = sourceForCheckoutPage(path)
  return source === 'FAMILYMEAL' ? '1P' : source === 'DISCO' ? '3P' : null
}

export function routeFromSourceOfOrder(source: string | null | undefined): FunnelRoute | null {
  const s = String(source ?? '').toUpperCase()
  return s === 'FAMILYMEAL' ? '1P' : s === 'DISCO' ? '3P' : null
}

// ── OUR OWN TRAFFIC ─────────────────────────────────────────────────────────
// The test GA4 already uses (app/layout.tsx): the disco_internal=true cookie that NM OS's team
// browser page sets, and that ?internal=1 now sets too. Matching it is what makes the two sources
// agree about which visits are ours.
export const INTERNAL_COOKIE = 'disco_internal'
export const INTERNAL_COOKIE_VALUE = 'true'
/** 400 days, Chrome's ceiling -- the same lifetime NM OS gives the cookie (src/lib/internalTraffic.ts). */
export const INTERNAL_MAX_AGE_SECONDS = 400 * 24 * 60 * 60

export const TEAM_EMAIL_DOMAINS = ['discocater.com', 'familymeal.com'] as const

/** A team account: exactly @discocater.com or @familymeal.com (not a look-alike such as notdiscocater.com). */
export function isTeamEmail(email: string | null | undefined): boolean {
  const at = String(email ?? '').trim().toLowerCase().lastIndexOf('@')
  if (at < 1) return false
  const domain = String(email).trim().toLowerCase().slice(at + 1)
  return (TEAM_EMAIL_DOMAINS as readonly string[]).includes(domain)
}

/**
 * An automated browser. navigator.webdriver is true in every Playwright, Puppeteer and Selenium
 * browser, headed or headless -- the browser reports it itself, so our own checks mark themselves
 * without anyone remembering to. The User-Agent test catches a headless browser whose script never
 * ran (HeadlessChrome is in its default User-Agent).
 */
export function isAutomated(clientWebdriver: unknown, ua: string | null | undefined): boolean {
  if (clientWebdriver === true) return true
  return /HeadlessChrome|Playwright|Puppeteer|PhantomJS|Lighthouse|Chrome-Lighthouse/i.test(String(ua ?? ''))
}

/**
 * The Set-Cookie value that marks this browser as the team's. Same name, value, lifetime and domain
 * as NM OS's internalTrafficCookie, so a browser marked here and one marked there are the same
 * thing to GA4, Clarity, RB2B, Apollo and the ad tags. Not HttpOnly: page script reads it.
 */
export function internalTrafficCookie(hostname: string): string {
  const h = hostname.toLowerCase()
  const onDiscoCater = h === 'discocater.com' || h.endsWith('.discocater.com')
  const parts = [`${INTERNAL_COOKIE}=${INTERNAL_COOKIE_VALUE}`, 'Path=/', `Max-Age=${INTERNAL_MAX_AGE_SECONDS}`, 'SameSite=Lax']
  if (onDiscoCater) parts.push('Domain=discocater.com', 'Secure')
  return parts.join('; ')
}

export function hasInternalCookie(cookieValue: string | null | undefined): boolean {
  return cookieValue === INTERNAL_COOKIE_VALUE
}

// ── REFUSAL CODES ───────────────────────────────────────────────────────────
// Every way checkout can refuse a session, as a short stable code. The Conversion Funnel shows the
// code's label; the code itself never changes once shipped, so old rows keep meaning the same thing.
export const REFUSAL_CODES = [
  // Before checkout opens (/api/order/init) and at placement (/api/order/place)
  'restaurant_not_orderable', // archived, ordering disabled, or not accepting online orders
  'signed_out',               // placement needs a signed-in diner (or FamilyMeal sign-in again)
  'email_undeliverable',      // the typed email cannot receive mail
  'payment_unavailable',      // Stripe not configured
  'no_saved_card',
  'tax_exempt_invalid',
  'tax_exempt_failed',
  'promo_failed',             // FamilyMeal-backed promo could not be applied
  'bad_request',
  'server_error',
  // The native checkout gates (lib/order/native-place-checkout.ts)
  'ordering_off',
  'closed_date',
  'item_unavailable',         // an item, menu or option no longer on the menu
  'daily_cap',                // the restaurant's max orders for that date
  'lead_time',                // an item needs more notice than the chosen date gives
  'date_time_unavailable',
  'inventory',                // an item's daily inventory has run out
  'item_minimum',
  'order_minimum',
  'delivery_not_serviceable',
  'tax_not_set_up',
  'delivery_not_offered',     // the menu is pickup only
  'pickup_not_offered',       // the menu is delivery only
  'promo_limit',
  'free_delivery_gone',
] as const
export type RefusalCode = (typeof REFUSAL_CODES)[number]

export function isRefusalCode(v: unknown): v is RefusalCode {
  return typeof v === 'string' && (REFUSAL_CODES as readonly string[]).includes(v)
}

// FamilyMeal-backed restaurants: FamilyMeal refuses with its own label (ORDER_DATE_IS_NOT_AVAILABLE,
// ...). Stored as fm_<label in lower case> so its reason is kept rather than flattened to "refused".
export function fmRefusalCode(body: unknown, status: number): string {
  const label = body && typeof body === 'object' ? (body as Record<string, unknown>).label : null
  const clean = typeof label === 'string' ? label.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) : ''
  return clean ? `fm_${clean}` : `fm_http_${status}`
}

// The browser reports one kind of refusal itself: the card step, which happens in Stripe after
// /api/order/place has answered. Only payment_<type> codes are accepted from the browser, and only
// in this shape, so a public route cannot write an arbitrary string into the table.
const CLIENT_REFUSAL_RE = /^payment_[a-z0-9_]{1,40}$/
export function clientRefusalCode(v: unknown): string | null {
  return typeof v === 'string' && CLIENT_REFUSAL_RE.test(v) ? v : null
}
