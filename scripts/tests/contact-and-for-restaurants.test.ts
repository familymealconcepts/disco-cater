// /contact validation and the /for-restaurants copy.
// Run: npx tsx scripts/tests/contact-and-for-restaurants.test.ts
import { readFileSync } from 'node:fs'
import { validateContact, normalizeSource, ATTACHMENT_TYPES, ATTACHMENT_MAX_BYTES } from '../../lib/contact/form'
import { FAQS, WHY, RESTAURANT_TILES } from '../../app/(customer)/for-restaurants/content'
import { DEFAULT_LEAD_GEN_ONE_PCT, DEFAULT_LEAD_GEN_TWO_PCT, CONVENIENCE_FEE_PCT, CARD_PROCESSING_PCT, CARD_PROCESSING_FLAT } from '../../lib/pricing/native-order-defaults'
import { STANDARD_ORDER_FORM_RATES } from '../../lib/legal/merchant-order-form'

let passed = 0; const failures: string[] = []
function check(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ok  ${name}`) } catch (e) { failures.push(name); console.log(`  FAIL ${name}: ${(e as Error).message}`) }
}
function ok(c: boolean, m: string) { if (!c) throw new Error(m) }

console.log('\n=== Contact form + For Restaurants ===')
const good = { firstName: 'Ada', lastName: 'L', email: 'Ada@Example.com ', zip: '10001', message: 'Hi', kind: 'contact', source: 'for-restaurants' }
check('a complete contact form is valid and normalised', () => {
  const { input, errors } = validateContact(good)
  ok(Object.keys(errors).length === 0, JSON.stringify(errors))
  ok(input.email === 'ada@example.com' && input.source === 'for-restaurants', JSON.stringify(input))
})
check('every required contact field is required; restaurant name is optional', () => {
  const { errors } = validateContact({ kind: 'contact' })
  ok(['firstName', 'lastName', 'email', 'zip', 'message'].every(k => errors[k]), JSON.stringify(errors))
  ok(!errors.restaurantName, 'restaurant name optional')
})
check('ZIP must be 5 digits (or ZIP+4)', () => {
  ok(!!validateContact({ ...good, zip: '1234' }).errors.zip, '4 digits rejected')
  ok(!validateContact({ ...good, zip: '10001-1234' }).errors.zip, 'ZIP+4 accepted')
})
check('newsletter needs only a valid email', () => {
  ok(Object.keys(validateContact({ kind: 'newsletter', email: 'a@b.co' }).errors).length === 0, 'valid')
  ok(!!validateContact({ kind: 'newsletter', email: 'nope' }).errors.email, 'bad email rejected')
})
check('unknown sources fall back to contact', () => {
  ok(normalizeSource('careers') === 'careers' && normalizeSource('evil') === 'contact', 'normalize')
})
check('attachments: PDF, images, Word, Excel; 10 MB', () => {
  ok(ATTACHMENT_MAX_BYTES === 10 * 1024 * 1024, 'size')
  for (const t of ['application/pdf', 'image/jpeg', 'image/png', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']) ok(!!ATTACHMENT_TYPES[t], t)
  ok(!ATTACHMENT_TYPES['application/zip'] && !ATTACHMENT_TYPES['text/html'], 'zip/html refused')
})
check('the cost answer and fee card print checkout’s numbers', () => {
  const cost = FAQS.find(f => f.q === 'What does it cost?')!
  for (const s of [`${DEFAULT_LEAD_GEN_ONE_PCT}%`, `${DEFAULT_LEAD_GEN_TWO_PCT}%`, `${CARD_PROCESSING_PCT}% + $${CARD_PROCESSING_FLAT.toFixed(2)}`, `${CONVENIENCE_FEE_PCT}% convenience fee`]) ok(cost.a.includes(s), `missing ${s}`)
  ok(cost.link?.href === '/merchant-order-form', 'links the Merchant Order Form')
  ok(WHY[0].big === `0% · ${DEFAULT_LEAD_GEN_TWO_PCT}% · ${DEFAULT_LEAD_GEN_ONE_PCT}%`, WHY[0].big)
  ok(STANDARD_ORDER_FORM_RATES.convenienceFeePct === CONVENIENCE_FEE_PCT && STANDARD_ORDER_FORM_RATES.stripePct === CARD_PROCESSING_PCT && STANDARD_ORDER_FORM_RATES.stripeFlat === CARD_PROCESSING_FLAT, 'order form uses the same constants')
  const pricing = readFileSync('lib/pricing/native-order.ts', 'utf8')
  ok(/familyMealPct: CONVENIENCE_FEE_PCT/.test(pricing) && /stripePct: CARD_PROCESSING_PCT/.test(pricing) && /stripeFlat: CARD_PROCESSING_FLAT/.test(pricing), 'checkout reads the constants')
})
check('no NYC, invitation or reply-time wording; no Apollo tile', () => {
  const src = readFileSync('app/(customer)/for-restaurants/page.tsx', 'utf8') + readFileSync('app/(customer)/for-restaurants/content.ts', 'utf8') + readFileSync('app/(customer)/_marketing/MarketingFooter.tsx', 'utf8')
  for (const bad of [/new york/i, /\bNYC\b/, /invitation/i, /select group/i, /business days/i, /reply within/i]) ok(!bad.test(src), `found ${bad}`)
  ok(!RESTAURANT_TILES.some(t => /apollo/i.test(t.name)), 'no Apollo')
  ok(RESTAURANT_TILES.length === 13, `13 tiles, got ${RESTAURANT_TILES.length}`)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) process.exit(1)
