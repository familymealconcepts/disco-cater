// Guards for the Merchant Order Form information page (lib/legal/merchant-order-form.ts).
// Run: npx tsx scripts/tests/merchant-order-form.test.ts
//
//   1. The rates shown are the ones checkout charges (15% / 5% lead gen, 3% convenience fee).
//      FAILS if checkout's rates change without the form text (and version) changing.
//   2. Both Lead Gen rows describe the per-LOCATION rule countPriorPaidOrders implements.
//      FAILS if that rule changes without the form text changing.
//   3. The page is information only: no signature, acceptance, contact/support section, and
//      the pricing-change clause is the approved one.
//   4. Onboarding links the page from the Marketplace step and adds no step or checkbox;
//      /complete never refuses because of it.
//   5. Copying a location is untouched by this feature.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  MERCHANT_ORDER_FORM_VERSION, STANDARD_ORDER_FORM_RATES, orderFormShownProblem,
  orderFormPlainText, renderMerchantOrderForm,
} from '../../lib/legal/merchant-order-form'
import { DEFAULT_LEAD_GEN_ONE_PCT, DEFAULT_LEAD_GEN_TWO_PCT, CONVENIENCE_FEE_PCT } from '../../lib/pricing/native-order-defaults'

let passed = 0
const failures: string[] = []
function check(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ok  ${name}`) } catch (e) { failures.push(name); console.log(`  FAIL ${name}: ${(e as Error).message}`) }
}
function eq(a: unknown, b: unknown, msg: string) { if (a !== b) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }
function ok(c: boolean, msg: string) { if (!c) throw new Error(msg) }

const form = renderMerchantOrderForm(STANDARD_ORDER_FORM_RATES)
const text = orderFormPlainText(form)
const fees = form.sections.find(s => s.heading === 'Transactional Fees')!.table!.rows
const row = (t: string) => fees.find(r => r.feeType === t)!
const checkout = readFileSync('lib/pricing/native-order.ts', 'utf8')
const CHANGE = 'change the form text AND bump MERCHANT_ORDER_FORM_VERSION'

console.log('\n=== merchant order form ===')
check("rates shown are checkout's: Lead Gen 1 15.00%, Lead Gen 2 5.00%", () => {
  eq(DEFAULT_LEAD_GEN_ONE_PCT, 15, `checkout's Lead Gen 1 default changed — ${CHANGE}`)
  eq(DEFAULT_LEAD_GEN_TWO_PCT, 5, `checkout's Lead Gen 2 default changed — ${CHANGE}`)
  eq(row('Lead Gen 1').rate, '15.00%*', 'LG1 on the form'); eq(row('Lead Gen 2').rate, '5.00%*', 'LG2 on the form')
  ok(/from '\.\/native-order-defaults'/.test(checkout), 'checkout must take its defaults from native-order-defaults (one copy)')
  ok(!/DEFAULT_LEAD_GEN_(ONE|TWO)_PCT\s*=\s*\d/.test(checkout), 'no second literal copy of the defaults in checkout')
})
check("convenience fee is checkout's (familyMealPct: CONVENIENCE_FEE_PCT = 3)", () => {
  // The form text reads the same constant, but a change still needs a version bump.
  ok(/familyMealPct: CONVENIENCE_FEE_PCT,/.test(checkout) && CONVENIENCE_FEE_PCT === 3, `checkout's convenience fee changed — ${CHANGE}`)
  eq(row('Disco Cater Convenience Fee').rate, '3.00%*', 'convenience'); eq(row('Disco Cater Convenience Fee').paidBy, 'Customer', 'payer')
})
check('Lead Gen is per Merchant LOCATION, as countPriorPaidOrders charges it', () => {
  const fn = checkout.slice(checkout.indexOf('export async function countPriorPaidOrders'), checkout.indexOf('export async function resolveNativeLeadGenPct'))
  ok(/lower\(customer_email\) = \$\{e\}/.test(fn) && /AND restaurant_reference = \$\{restaurantReference\}::uuid/.test(fn),
    `countPriorPaidOrders no longer counts per customer email per location — ${CHANGE}`)
  ok(!/source_of_order/.test(fn), `prior orders are now filtered by channel — the "any channel" note is wrong; ${CHANGE}`)
  ok(/priorOrders > 0\s*\?\s*\{ pct: rates\.twoRatePct/.test(checkout), `tier rule changed — ${CHANGE}`)
  ok(/sourceOfOrder === 'FAMILYMEAL' \? 0/.test(checkout), `lead gen is no longer Marketplace-only — ${CHANGE}`)
  ok(/at that Merchant location/.test(row('Lead Gen 1').description) && /at that Merchant location/.test(row('Lead Gen 2').description), 'both rows say per location')
  ok(!/per account/i.test(text), 'no "per account" wording')
})
check('information only: no signature, acceptance or contact/support section', () => {
  for (const bad of [/sign(ed|ature)?\b/i, /questions\?/i, /contact us/i, /support@/i, /acceptance box/i, /Electronic Acceptance/i, /Date Signed/i, /Owner Name/i, /express written consent/i])
    ok(!bad.test(text), `form must not contain ${bad}`)
  ok(text.includes("Disco Cater may change the fees listed above with at least 30 days' prior written notice to Merchant. If Merchant does not accept a change, Merchant may stop using the Disco Cater Platform before the change takes effect."), 'approved pricing-change clause')
  ok(text.includes('*Calculated on order subtotal.') && text.includes('**Calculated on order total.'), 'fee notes kept')
  ok((MERCHANT_ORDER_FORM_VERSION as string) !== '2026-12-07', 'version bumped from the first draft')
})
check('background record payload: current version at standard rates only; never a refusal', () => {
  const good = { version: MERCHANT_ORDER_FORM_VERSION, rates: { ...STANDARD_ORDER_FORM_RATES }, shownAt: new Date().toISOString() }
  eq(orderFormShownProblem(good), null, 'current')
  eq(orderFormShownProblem(null), 'missing', 'older tab')
  eq(orderFormShownProblem({ ...good, version: '2026-12-07' }), 'stale-version', 'old version')
  eq(orderFormShownProblem({ ...good, rates: { ...good.rates, leadGenOnePct: 5 } }), 'rates-mismatch', 'rates')
  const complete = readFileSync('app/api/become-a-partner/complete/route.ts', 'utf8')
  ok(!/order-form-required/.test(complete), '/complete must not send anyone back to accept')
  ok(/try \{\s*await recordOnboardingAgreements\(/.test(complete), 'the record must be inside try/catch so it cannot block onboarding')
})
check('stored text is deterministic and names its version', () => {
  const t2 = orderFormPlainText(renderMerchantOrderForm({ ...STANDARD_ORDER_FORM_RATES }))
  eq(createHash('sha256').update(text).digest('hex'), createHash('sha256').update(t2).digest('hex'), 'hash')
  ok(text.includes(`Version ${MERCHANT_ORDER_FORM_VERSION}`), 'version line')
})
check('onboarding: link on the Marketplace step, no new step or checkbox', () => {
  const ui = readFileSync('app/become-a-partner/BecomeAPartnerClient.tsx', 'utf8')
  const mkt = ui.slice(ui.indexOf('STEP 4 · PRICING: MARKETPLACE'), ui.indexOf('STEP 5 · THIRD-PARTY DELIVERY'))
  ok(/href="\/merchant-order-form" target="_blank"/.test(mkt) && mkt.includes('See the full Merchant Order Form'), 'link on the Marketplace step')
  eq((ui.match(/type="checkbox"/g) || []).length, 1, 'only the existing Terms checkbox')
  ok(!/orderFormAccepted/.test(ui), 'no Order Form acceptance state')
})
check('copying a location is untouched by this feature', () => {
  const clone = readFileSync('lib/locations/clone-restaurant.ts', 'utf8')
  ok(!/merchant_agreements|merchant-agreements|merchant-order-form/.test(clone), 'clone must not depend on the agreements record')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) process.exit(1)
