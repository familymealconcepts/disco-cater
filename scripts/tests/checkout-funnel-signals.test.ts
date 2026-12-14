// Checkout funnel signals (Peter, 2026-12-13): device, 1P/3P, our own traffic, refusal codes.
// Run: npx tsx scripts/tests/checkout-funnel-signals.test.ts
//
//   1. The pure rules (lib/checkout-funnel-signals.ts) answer as GA4 and the order rules do.
//   2. Every refusal in /api/order/place and the native checkout gates carries a code, so a new
//      refusal added without one fails here rather than showing up as "reason not recorded".
//   3. The browser side sends navigator.webdriver, and ?internal=1 sets the same cookie as NM OS.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  deviceFromUserAgent, routeFromPagePath, routeFromSourceOfOrder, isTeamEmail, isAutomated,
  internalTrafficCookie, hasInternalCookie, fmRefusalCode, clientRefusalCode, isRefusalCode,
  REFUSAL_CODES, INTERNAL_MAX_AGE_SECONDS,
} from '../../lib/checkout-funnel-signals'

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
let n = 0
const ok = (label: string, fn: () => void) => { fn(); n++; console.log(`  PASS  ${label}`) }

console.log('\ncheckout funnel signals')

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const ANDROID_PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36'
const ANDROID_TABLET = 'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const IPAD_OLD = 'Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const HEADLESS = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0 Safari/537.36'

ok('device: phone, tablet and desktop as GA4 counts them', () => {
  assert.equal(deviceFromUserAgent(IPHONE), 'mobile')
  assert.equal(deviceFromUserAgent(ANDROID_PHONE), 'mobile')
  assert.equal(deviceFromUserAgent(ANDROID_TABLET), 'tablet')
  assert.equal(deviceFromUserAgent(IPAD_OLD), 'tablet')
  assert.equal(deviceFromUserAgent(MAC), 'desktop')
  assert.equal(deviceFromUserAgent(''), null, 'no header is not recorded, never guessed')
  assert.equal(deviceFromUserAgent(null), null)
})

ok('1P/3P: the order attribution rule', () => {
  assert.equal(routeFromPagePath('/order/bagelpoint'), '1P')
  assert.equal(routeFromPagePath('/restaurants/bagelpoint'), '3P')
  assert.equal(routeFromPagePath('/order-confirmation/abc'), null)
  assert.equal(routeFromPagePath('/account'), null)
  assert.equal(routeFromPagePath(null), null)
  assert.equal(routeFromSourceOfOrder('FAMILYMEAL'), '1P')
  assert.equal(routeFromSourceOfOrder('DISCO'), '3P')
  assert.equal(routeFromSourceOfOrder(undefined), null)
})

ok('team accounts: exactly @discocater.com and @familymeal.com', () => {
  assert.ok(isTeamEmail('someone@discocater.com'))
  assert.ok(isTeamEmail(' Someone@FamilyMeal.com '))
  assert.ok(!isTeamEmail('someone@notdiscocater.com'), 'a look-alike domain is a customer')
  assert.ok(!isTeamEmail('someone@discocater.com.evil.io'))
  assert.ok(!isTeamEmail('someone@gmail.com'))
  assert.ok(!isTeamEmail(''))
  assert.ok(!isTeamEmail(null))
})

ok('automated: navigator.webdriver, or a headless User-Agent', () => {
  assert.ok(isAutomated(true, MAC))
  assert.ok(isAutomated(undefined, HEADLESS))
  assert.ok(!isAutomated(false, MAC))
  assert.ok(!isAutomated('true', MAC), 'only a real boolean true from the browser counts')
})

ok('the cookie matches NM OS: same name, value, 400 days, Domain=discocater.com, readable by script', () => {
  const c = internalTrafficCookie('www.discocater.com')
  assert.ok(c.startsWith('disco_internal=true;'))
  assert.ok(c.includes(`Max-Age=${400 * 24 * 60 * 60}`))
  assert.equal(INTERNAL_MAX_AGE_SECONDS, 34560000)
  assert.ok(c.includes('Domain=discocater.com') && c.includes('Secure'))
  assert.ok(!/HttpOnly/i.test(c), 'page script must be able to read it (GA4 and the loaders do)')
  assert.ok(!internalTrafficCookie('localhost').includes('Domain='), 'localhost keeps a host cookie')
  assert.ok(hasInternalCookie('true') && !hasInternalCookie('1') && !hasInternalCookie(undefined))
})

ok('refusal codes: FamilyMeal labels kept, browser codes limited to payment_<type>', () => {
  assert.equal(fmRefusalCode({ label: 'ORDER_DATE_IS_NOT_AVAILABLE', code: '409-045' }, 409), 'fm_order_date_is_not_available')
  assert.equal(fmRefusalCode({}, 502), 'fm_http_502')
  assert.equal(fmRefusalCode(null, 500), 'fm_http_500')
  assert.equal(clientRefusalCode('payment_card_token_error'), 'payment_card_token_error')
  assert.equal(clientRefusalCode('closed_date'), null, 'the browser cannot claim a server refusal')
  assert.equal(clientRefusalCode("payment_x'; DROP"), null)
  assert.equal(clientRefusalCode(42), null)
  assert.equal(new Set(REFUSAL_CODES).size, REFUSAL_CODES.length, 'no duplicate codes')
})

// ── Source guards ───────────────────────────────────────────────────────────
const place = read('app/api/order/place/route.ts')
ok('/api/order/place: no refusal is returned without a code', () => {
  const bare = place.match(/NextResponse\.json\([^)]*status:\s*[45]\d\d/g) || []
  assert.deepEqual(bare, [], 'every 4xx/5xx goes through refuse(refusal, <code>, ...)')
  for (const m of place.matchAll(/refuse\(refusal, '([a-z_]+)'/g)) assert.ok(isRefusalCode(m[1]), `unknown code ${m[1]}`)
  assert.ok(place.includes('refusal.code = fmRefusalCode(data, res.status)'), "FamilyMeal's refusals keep their label")
})

ok('native checkout gates: every refusal carries a known code', () => {
  const src = read('lib/order/native-place-checkout.ts')
  const refusals = [...src.matchAll(/return \{\s*ok: false,[\s\S]*?\n?\s*\}/g)].map((m) => m[0])
  assert.ok(refusals.length >= 15, `expected the ~17 gates, found ${refusals.length}`)
  // The multi-line ones (lead time, order minimum, promo limit) are checked by code presence below.
  for (const code of ['ordering_off', 'closed_date', 'item_unavailable', 'daily_cap', 'lead_time', 'date_time_unavailable',
    'inventory', 'item_minimum', 'order_minimum', 'delivery_not_serviceable', 'tax_not_set_up', 'delivery_not_offered',
    'pickup_not_offered', 'promo_limit', 'free_delivery_gone'] as const) {
    assert.ok(src.includes(`code: '${code}'`), `missing ${code}`)
    assert.ok(isRefusalCode(code))
  }
  const singleLine = src.split('\n').filter((l) => /return \{ ok: false, status/.test(l))
  for (const l of singleLine) assert.ok(/code: '/.test(l), `refusal without a code: ${l.trim()}`)
})

ok('browser: every capture call sends navigator.webdriver; card failures are reported', () => {
  const client = read('lib/utils/funnel-session.ts')
  assert.ok(client.includes('navigator.webdriver === true'))
  assert.ok(client.includes('sendTrack({ ...input })'), 'postFunnelStage must go through sendTrack')
  const drawer = read('app/(customer)/restaurants/[slug]/CheckoutDrawer.tsx')
  assert.ok(drawer.includes("postFunnelRefusal({ sessionId: funnelSessionId, restaurantReference: fmRef, errorType })"))
})

ok('?internal=1 sets the same cookie, before any tag reads it', () => {
  const layout = read('app/layout.tsx')
  const sw = layout.indexOf('id="internal-switch" strategy="beforeInteractive"')
  assert.ok(sw > 0, 'the switch script is missing or not beforeInteractive')
  assert.ok(sw < layout.indexOf('id="google-analytics"'), 'it must come before GA4')
  assert.ok(layout.includes("'disco_internal=true; Path=/; Max-Age=34560000; SameSite=Lax' + discoDomain"))
})

console.log(`\nALL PASS  ${n} assertions`)
