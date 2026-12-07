// Guards for the Merchant Order Form a new partner accepts (lib/legal/merchant-order-form.ts).
// Run: npx tsx scripts/tests/merchant-order-form.test.ts
//
//   1. The rates shown are the ones checkout charges (15% / 5% lead gen, 3% convenience fee).
//   2. Both Lead Gen rows describe the per-LOCATION rule that countPriorPaidOrders implements.
//   3. /complete refuses an acceptance of a stale version or different rates, and requires one.
//   4. The text the server stores is deterministic (same hash every render).
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  MERCHANT_ORDER_FORM_VERSION, STANDARD_ORDER_FORM_RATES, orderFormAcceptanceProblem,
  orderFormPlainText, renderMerchantOrderForm,
} from '../../lib/legal/merchant-order-form'
import { DEFAULT_LEAD_GEN_ONE_PCT, DEFAULT_LEAD_GEN_TWO_PCT } from '../../lib/pricing/native-order-defaults'

let passed = 0
const failures: string[] = []
function check(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ok  ${name}`) } catch (e) { failures.push(name); console.log(`  FAIL ${name}: ${(e as Error).message}`) }
}
function eq(a: unknown, b: unknown, msg: string) { if (a !== b) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }
function ok(c: boolean, msg: string) { if (!c) throw new Error(msg) }

const form = renderMerchantOrderForm(STANDARD_ORDER_FORM_RATES)
const fees = form.sections.find(s => s.heading === 'Transactional Fees')!.table!.rows
const row = (t: string) => fees.find(r => r.feeType === t)!

console.log('\n=== merchant order form ===')
check('Lead Gen 1 is 15.00% and Lead Gen 2 is 5.00%, from checkout\'s own defaults', () => {
  eq(DEFAULT_LEAD_GEN_ONE_PCT, 15, 'checkout default 1'); eq(DEFAULT_LEAD_GEN_TWO_PCT, 5, 'checkout default 2')
  eq(row('Lead Gen 1').rate, '15.00%*', 'LG1'); eq(row('Lead Gen 2').rate, '5.00%*', 'LG2')
  eq(row('Lead Gen 1').paidBy, 'Merchant', 'LG1 payer')
})
check('checkout still imports the same constants (no second copy of 15/5)', () => {
  const src = readFileSync('lib/pricing/native-order.ts', 'utf8')
  ok(/from '\.\/native-order-defaults'/.test(src), 'native-order.ts must take the defaults from native-order-defaults')
  ok(!/DEFAULT_LEAD_GEN_ONE_PCT\s*=\s*\d/.test(src), 'no literal redefinition in native-order.ts')
})
check('convenience fee matches checkout (familyMealPct: 3)', () => {
  ok(/familyMealPct: 3,/.test(readFileSync('lib/pricing/native-order.ts', 'utf8')), 'checkout familyMealPct changed — update the form and its version')
  eq(row('Disco Cater Convenience Fee').rate, '3.00%*', 'convenience'); eq(row('Disco Cater Convenience Fee').paidBy, 'Customer', 'payer')
})
check('both Lead Gen rows are per Merchant LOCATION, matching countPriorPaidOrders', () => {
  ok(/at that Merchant location/.test(row('Lead Gen 1').description), 'LG1 must say per location')
  ok(/at that Merchant location/.test(row('Lead Gen 2').description), 'LG2 must say per location')
  ok(!/per account/i.test(orderFormPlainText(form)), 'no "per account" wording')
  const src = readFileSync('lib/pricing/native-order.ts', 'utf8')
  ok(/AND restaurant_reference = \$\{restaurantReference\}::uuid/.test(src), 'countPriorPaidOrders is no longer per location — the form text is now wrong')
})
check('acceptance validation', () => {
  const good = { version: MERCHANT_ORDER_FORM_VERSION, rates: { ...STANDARD_ORDER_FORM_RATES }, acceptedAt: new Date().toISOString() }
  eq(orderFormAcceptanceProblem(good), null, 'current version + standard rates accepted')
  eq(orderFormAcceptanceProblem(null), 'missing', 'missing')
  eq(orderFormAcceptanceProblem({ ...good, version: '2026-01-01' }), 'stale-version', 'old version')
  eq(orderFormAcceptanceProblem({ ...good, rates: { ...good.rates, leadGenOnePct: 5 } }), 'rates-mismatch', 'the draft\'s 5% LG1')
  eq(orderFormAcceptanceProblem({ ...good, acceptedAt: 'nope' }), 'no-time', 'bad time')
})
check('stored text is deterministic and names its version', () => {
  const t1 = orderFormPlainText(renderMerchantOrderForm(STANDARD_ORDER_FORM_RATES))
  const t2 = orderFormPlainText(renderMerchantOrderForm({ ...STANDARD_ORDER_FORM_RATES }))
  eq(createHash('sha256').update(t1).digest('hex'), createHash('sha256').update(t2).digest('hex'), 'hash')
  ok(t1.includes(`Version ${MERCHANT_ORDER_FORM_VERSION}`), 'version line')
  ok(t1.includes('Lead Gen 1 | ') && t1.includes('15.00%*'), 'rates in stored text')
})
check('/complete checks acceptance before any write, and records it', () => {
  const src = readFileSync('app/api/become-a-partner/complete/route.ts', 'utf8')
  const check = src.indexOf('orderFormAcceptanceProblem(')
  ok(check > 0 && check < src.indexOf('await runMigrations()'), 'acceptance must be checked before the first write')
  ok(src.includes('await recordOnboardingAcceptance('), 'acceptance must be recorded')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) process.exit(1)
