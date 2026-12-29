// The payout report from the money that actually moved (Peter, 2026-12-29).
// Run: npx tsx scripts/tests/payout-from-stripe.test.ts
import { readFileSync } from 'node:fs'
import {
  stripeMoney, scaleLines, reconcileMoney, ORDER_REPORT_COLUMNS, INTERNAL_REPORT_COLUMNS, LEGACY_REPORT_COLUMNS,
  type MoneyInput, type OrderReportRow,
} from '../../lib/reports/order-report-rows'
import { visibleReportColumns } from '../../lib/reports/visible-columns'
import { FIXED_REPORT_COLUMNS } from '../../lib/reports/native-reports'

let passed = 0
const failures: string[] = []
function check(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ok  ${name}`) } catch (e) { failures.push(name); console.log(`  FAIL ${name}: ${(e as Error).message}`) }
}
function eq(a: unknown, b: unknown, msg: string) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }
function ok(c: unknown, msg: string) { if (!c) throw new Error(msg) }

const noLines = { food: 0, tax: 0, ownDelivery: 0, service: 0, tip: 0, discount: 0, courierDelivery: 0, courierTip: 0, platformFee: 0 }
const input = (o: Partial<MoneyInput>): MoneyInput => ({
  paid: true, settlement: 'native', lines: noLines, leadGenOne: 0, leadGenTwo: 0, subsidy: 0, facts: null,
  storedStripeFee: 0, fallbackPayout: 0, refundOutsideEdits: 0, ...o,
})

// #900002611: an edit refunded $49.74; Stripe moved $353.80, reversed $47.03
// on the order and took $1.48 back as the refund's Stripe fee.
const o2611 = input({
  lines: { ...noLines, food: 249, tax: 23.42, service: 14.94, tip: 29.10, platformFee: 7.47 },
  facts: { captured: 373.67, refunded: 49.74, stripeFee: 11.14, transferred: 353.80, reversed: 47.03, takenBack: 1.48, held: 0 },
  storedStripeFee: 11.14, fallbackPayout: 303.84,
})

console.log('\n=== #900002611 ===')
check('restaurant payout is what Stripe sent: $305.29', () => eq(stripeMoney(o2611).restaurantPayout, 305.29, 'payout'))
check('Stripe fee is Stripe\'s real fee, $11.14 (shown as a deduction)', () => eq(stripeMoney(o2611).stripeFeeActual, -11.14, 'fee'))
check('Disco fee is what Disco actually kept, $7.50, not the $7.47 charged', () => {
  const m = stripeMoney(o2611)
  eq([m.discoFee, m.platformFee], [-7.5, 7.47], 'disco kept vs charged')
})
check('lines are the final order and add up to what the diner paid', () => {
  const m = stripeMoney(o2611)
  eq([m.food, m.service, m.tax, m.tip, m.orderTotal, m.dinerPaid], [249, 14.94, 23.42, 29.1, 316.46, 323.93], 'lines')
})
check('internal: Diner paid − Stripe fee − Disco fee = payout, exactly', () => {
  const m = stripeMoney(o2611)
  eq(Math.round((m.dinerPaid + m.stripeFeeActual + m.courier + m.discoFee + m.heldForRestaurant) * 100) / 100, 305.29, 'identity')
})
check('restaurant view: no Disco fee, so the sheet is 3¢ over the payout and says so', () => eq(stripeMoney(o2611).restaurantGap, 0.03, 'gap'))
check('the diner refund is shown and kept out of the payout', () => eq(stripeMoney(o2611).dinerRefund, 49.74, 'refund'))

console.log('\n=== other shapes ===')
check('a clean order: the restaurant sheet adds up to the cent', () => {
  const m = stripeMoney(input({
    lines: { ...noLines, food: 100, tax: 8, platformFee: 3 },
    facts: { captured: 111, refunded: 0, stripeFee: 3.52, transferred: 104.48, reversed: 0, takenBack: 0, held: 0 },
  }))
  eq([m.orderTotal, m.restaurantPayout, m.discoFee, m.restaurantGap], [108, 104.48, -3, 0], 'clean')
})
check('Refund button: each line scales by the share kept; leftover cent on Food; sums exactly (#900000665 shape)', () => {
  const s = scaleLines({ ...noLines, food: 600, tax: 53.25, service: 23.45, platformFee: 15.80 }, 650.75)
  const sum = Math.round(Object.values(s.lines).reduce((a, v) => a + v, 0) * 100) / 100
  eq(sum, 650.75, 'sums to diner paid')
  ok(s.k < 1 && s.k > 0.93, 'scaled down')
})
check('a full refund: lines go to $0, the restaurant still bears Stripe\'s fee', () => {
  const m = stripeMoney(input({
    lines: { ...noLines, food: 100, platformFee: 3 },
    facts: { captured: 103, refunded: 103, stripeFee: 3.29, transferred: 96.71, reversed: 96.71, takenBack: 3.29, held: 0 },
  }))
  eq([m.orderTotal, m.restaurantPayout, m.stripeFeeActual, m.restaurantGap], [0, -3.29, -3.29, 0], 'full refund')
})
check('held: the share Disco holds is its own column and the payout is what reached the restaurant', () => {
  const m = stripeMoney(input({
    lines: { ...noLines, food: 290, platformFee: 9 },
    facts: { captured: 299, refunded: 0, stripeFee: 8.97, transferred: 281.03, reversed: 0, takenBack: 0, held: 281.03 },
  }))
  eq([m.heldForRestaurant, m.restaurantPayout, m.discoFee, m.restaurantGap], [-281.03, 0, -9, 0], 'held')
})
check('third-party delivery: the courier\'s share is its own line, not Disco\'s fee', () => {
  const m = stripeMoney(input({
    lines: { ...noLines, food: 200, courierDelivery: 25, courierTip: 10, platformFee: 6 },
    facts: { captured: 241, refunded: 0, stripeFee: 7.29, transferred: 192.71, reversed: 0, takenBack: 0, held: 0 },
  }))
  eq([m.courier, m.discoFee, m.orderTotal, m.restaurantGap], [-35, -6, 235, 0], 'courier')
})
check('a refund that took nothing back shows as a negative Disco fee internally, a gap on the restaurant sheet', () => {
  const m = stripeMoney(input({
    lines: { ...noLines, food: 100, platformFee: 3 },
    facts: { captured: 103, refunded: 50, stripeFee: 3.29, transferred: 96.71, reversed: 0, takenBack: 0, held: 0 },
  }))
  ok(m.discoFee > 0, 'negative Disco fee (stored as a positive deduction)')
  ok(m.restaurantGap < -40, 'restaurant paid more than its sheet')
})
check('unpaid: nothing moved, nothing owed', () => {
  const m = stripeMoney(input({ paid: false, lines: { ...noLines, food: 100, platformFee: 3 } }))
  eq([m.dinerPaid, m.restaurantPayout, m.discoFee, m.orderTotal], [0, 0, 0, 100], 'unpaid')
})
check('FamilyMeal row: FM takes the whole refund from the restaurant; the sheet adds up', () => {
  const m = stripeMoney(input({
    settlement: 'fm', lines: { ...noLines, food: 100, tax: 10, platformFee: 3 },
    storedStripeFee: 3.5, fallbackPayout: 86.5, refundOutsideEdits: 20,
  }))
  eq([m.orderTotal, m.restaurantPayout, m.restaurantGap], [90, 86.5, 0], 'fm')
})
check('FamilyMeal row with a delivery subsidy: FM\'s formula ignores it, and the money still adds up', () => {
  const m = stripeMoney(input({
    settlement: 'fm', lines: { ...noLines, food: 145, tax: 12.11, tip: 21.75, platformFee: 4.35 }, subsidy: 29,
    storedStripeFee: 5.61, fallbackPayout: 173.25,
  }))
  ok(reconcileMoney({ ...m, paid: true } as unknown as OrderReportRow).ok, 'identity')
  eq([m.courier, m.restaurantGap], [0, 0], 'no subsidy in courier, sheet adds up')
})

console.log('\n=== the two views ===')
const asRow = (m: ReturnType<typeof stripeMoney>) => ({ ...m, paid: true, location: 'X', orderId: '1' }) as unknown as OrderReportRow
check('restaurant view never shows Disco\'s fee, what the diner paid, or the platform fee', () => {
  const cols = visibleReportColumns([asRow(stripeMoney(o2611))])
  ok(!cols.includes('discoFee') && !cols.includes('dinerPaid') && !cols.includes('platformFee'), 'hidden')
  for (const k of ['food', 'tax', 'service', 'tip', 'orderTotal', 'stripeFeeActual', 'restaurantPayout', 'dinerRefund']) ok(cols.includes(k), k)
  ok(!cols.some(k => ['payoutAdjustment', 'refundStripeFee', 'refundAmount', 'roundingAdjustment', 'gross', 'totalDistributed'].includes(k)), 'no reconciling columns')
})
check('internal view shows the real Disco fee, courier and held', () => {
  const keys = INTERNAL_REPORT_COLUMNS.map(c => c.key)
  for (const k of ['dinerPaid', 'stripeFeeActual', 'courier', 'discoFee', 'heldForRestaurant', 'restaurantPayout']) ok(keys.includes(k), k)
  ok(visibleReportColumns([asRow(stripeMoney(o2611))], { view: 'internal' }).includes('discoFee'), 'visible')
})
check('order on both sheets: the payout follows its deductions, the diner refund is last', () => {
  for (const cols of [ORDER_REPORT_COLUMNS, INTERNAL_REPORT_COLUMNS]) {
    const k = cols.map(c => c.key)
    ok(k.indexOf('restaurantPayout') > k.indexOf('stripeFeeActual') && k.indexOf('restaurantPayout') > k.indexOf('heldForRestaurant'), 'payout after deductions')
    eq(k[k.length - 1], 'dinerRefund', 'refund last')
  }
})
check('the money check passes on a real shape and catches a broken one', () => {
  const r = { ...asRow(stripeMoney(o2611)), paid: true } as OrderReportRow
  ok(reconcileMoney(r).ok, 'passes')
  ok(!reconcileMoney({ ...r, restaurantPayout: 300 }).ok, 'control: a wrong payout fails')
})
check('EggBred\'s fixed-columns importer keeps the legacy sheet, unchanged', () => {
  eq(FIXED_REPORT_COLUMNS.slice(1), LEGACY_REPORT_COLUMNS.map(c => c.key), 'legacy keys after Location')
  ok(FIXED_REPORT_COLUMNS.includes('totalDistributed') && !FIXED_REPORT_COLUMNS.includes('restaurantPayout'), 'legacy payout column')
})
check('the Super Admin route is Super Admin only and asks for the internal view', () => {
  const r = readFileSync('app/api/admin/payout-report/route.ts', 'utf8')
  ok(r.includes("try { await getAdminAuthHeader() } catch { return NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }"), 'gated')
  ok(r.includes("view: 'internal'"), 'internal view')
})
check('the restaurant routes never ask for the internal view', () => {
  for (const f of ['app/api/restaurant/reports/rows/route.ts', 'app/api/restaurant/reports/export/route.ts']) ok(!readFileSync(f, 'utf8').includes("'internal'"), f)
})

console.log(failures.length ? `\nFAILED ${failures.length}: ${failures.join(', ')}` : `\nALL PASS ${passed} passed`)
if (failures.length) process.exit(1)
