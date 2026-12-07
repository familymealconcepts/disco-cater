// The background onboarding record against a real (throwaway, local) Postgres.
// Run (needs a local Postgres you can drop tables in):
//   MOF_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres \
//     node --import tsx --experimental-test-module-mocks scripts/tests/merchant-agreements-db.test.ts
// Skips (exit 0) when MOF_TEST_DATABASE_URL is unset.
//   1. Migration 012 creates the table and re-runs cleanly.
//   2. Join Marketplace: Terms + Privacy rows, and the Order Form's exact text, hash, version,
//      rates, configured rates, choice, who, when.
//   3. Skip for now is recorded the same way, with the choice false.
//   4. A tab from before the release (no payload) still records Terms/Privacy, no Order Form row.
//   5. A retried /complete writes nothing new.
//   6. Different configured rates: both recorded, ops alerted, settings untouched.
import { mock } from 'node:test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import pg from 'pg'

const url = process.env.MOF_TEST_DATABASE_URL
if (!url) { console.log('MOF_TEST_DATABASE_URL not set — skipping the database test.'); process.exit(0) }
if (/neon\.tech|amazonaws|vercel/i.test(url)) { console.error('Refusing: MOF_TEST_DATABASE_URL must be a throwaway local database.'); process.exit(1) }

const pool = new pg.Pool({ connectionString: url })
function tagged(strings: TemplateStringsArray, ...values: unknown[]) {
  let text = strings[0]
  values.forEach((_, i) => { text += `$${i + 1}` + strings[i + 1] })
  return pool.query(text, values as unknown[]).then((r) => r.rows)
}
const sql = Object.assign(tagged, { query: (text: string, params: unknown[] = []) => pool.query(text, params).then((r) => r.rows) })
const alerts: { headline: string }[] = []
mock.module(new URL('../../lib/db.ts', import.meta.url).href, { namedExports: { sql } })
mock.module(new URL('../../lib/ops-alert.ts', import.meta.url).href, { namedExports: { alertOps: async (a: { headline: string }) => { alerts.push(a); return null } } })

let passed = 0
const failures: string[] = []
async function check(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ok  ${name}`) } catch (e) { failures.push(name); console.log(`  FAIL ${name}: ${(e as Error).message}`) }
}
function eq(a: unknown, b: unknown, msg: string) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }

const NEW = '11111111-1111-4111-8111-111111111111'
const ODD = '22222222-2222-4222-8222-222222222222'

async function main() {
  const { recordOnboardingAgreements, getMerchantAgreements } = await import('../../lib/legal/merchant-agreements')
  const { MERCHANT_ORDER_FORM_VERSION, STANDARD_ORDER_FORM_RATES, orderFormPlainText, renderMerchantOrderForm } = await import('../../lib/legal/merchant-order-form')

  await pool.query('DROP TABLE IF EXISTS disco_merchant_agreements')
  await pool.query('DROP TABLE IF EXISTS disco_restaurant_overrides')
  // The two lead-gen columns as production has them (lib/db.ts), defaults included.
  await pool.query(`CREATE TABLE disco_restaurant_overrides (restaurant_reference TEXT PRIMARY KEY,
    lead_gen_one_pct NUMERIC(5,2) DEFAULT 15, lead_gen_two_pct NUMERIC(5,2) DEFAULT 5)`)
  await pool.query(`INSERT INTO disco_restaurant_overrides (restaurant_reference) VALUES ($1)`, [NEW])
  await pool.query(`INSERT INTO disco_restaurant_overrides (restaurant_reference, lead_gen_one_pct, lead_gen_two_pct) VALUES ($1, 0, 0)`, [ODD])

  const mig = readFileSync('lib/migrations/012_disco_merchant_agreements.sql', 'utf8')
    .split('\n').filter(l => !l.trim().startsWith('--')).join('\n').split(';').map(s => s.trim()).filter(Boolean)

  console.log('\n=== merchant agreements: database ===')
  await check('migration 012 applies, and re-runs as a no-op', async () => {
    for (const s of mig) await pool.query(s)
    for (const s of mig) await pool.query(s)
  })

  const SKIP = '33333333-3333-4333-8333-333333333333'
  const OLD = '44444444-4444-4444-8444-444444444444'
  for (const r of [SKIP, OLD]) await pool.query(`INSERT INTO disco_restaurant_overrides (restaurant_reference) VALUES ($1)`, [r])
  const base = {
    email: 'Owner@Example.com', name: 'Pat Owner', joinedMarketplace: true,
    termsAcceptedAt: '2026-12-07T14:59:30.000Z',
    orderFormShown: { version: MERCHANT_ORDER_FORM_VERSION, rates: STANDARD_ORDER_FORM_RATES, shownAt: '2026-12-07T15:00:00.000Z' },
    ip: '203.0.113.9', userAgent: 'test-agent',
  }

  await check('Join Marketplace: Terms + Privacy + the Order Form as shown', async () => {
    const res = await recordOnboardingAgreements({ ...base, restaurantReference: NEW })
    eq(res, { orderFormRecorded: true, skippedReason: null }, 'result')
    const rows = await getMerchantAgreements(NEW)
    eq(rows.map(r => r.document).sort(), ['merchant_order_form', 'privacy', 'terms'], 'documents')
    const f = rows.find(r => r.document === 'merchant_order_form')!
    const text = orderFormPlainText(renderMerchantOrderForm(STANDARD_ORDER_FORM_RATES))
    eq(f.content_text, text, 'exact text stored')
    eq(f.content_sha256, createHash('sha256').update(text).digest('hex'), 'hash')
    eq(f.document_version, MERCHANT_ORDER_FORM_VERSION, 'version')
    eq((f.rates as { leadGenOnePct: number }).leadGenOnePct, 15, 'rates shown')
    eq(f.configured_rates, { leadGenOnePct: 15, leadGenTwoPct: 5 }, 'configured rates')
    eq(f.joined_marketplace, true, 'Join')
    eq(f.accepted_by_email, 'owner@example.com', 'email normalised')
    eq(f.accepted_by_name, 'Pat Owner', 'name')
    eq(new Date(f.client_accepted_at!).toISOString(), '2026-12-07T15:00:00.000Z', 'shown time')
    const t = rows.find(r => r.document === 'terms')!
    eq(new Date(t.client_accepted_at!).toISOString(), '2026-12-07T14:59:30.000Z', 'terms ticked time')
    eq(f.ip, '203.0.113.9', 'ip'); eq(f.user_agent, 'test-agent', 'browser')
    eq(alerts.length, 0, 'no alert when settings match')
  })

  await check('Skip for now is recorded with the choice false', async () => {
    await recordOnboardingAgreements({ ...base, restaurantReference: SKIP, joinedMarketplace: false })
    const rows = await getMerchantAgreements(SKIP)
    eq(rows.length, 3, 'three rows'); eq(rows.every(r => r.joined_marketplace === false), true, 'Skip on every row')
  })

  await check('a tab from before the release finishes: Terms/Privacy recorded, no Order Form row', async () => {
    const res = await recordOnboardingAgreements({ ...base, restaurantReference: OLD, termsAcceptedAt: null, orderFormShown: null })
    eq(res, { orderFormRecorded: false, skippedReason: 'missing' }, 'result')
    eq((await getMerchantAgreements(OLD)).map(r => r.document).sort(), ['privacy', 'terms'], 'documents')
  })

  await check('a retried /complete records nothing new', async () => {
    await recordOnboardingAgreements({ ...base, restaurantReference: NEW })
    eq((await getMerchantAgreements(NEW)).length, 3, 'still three rows')
  })

  await check('different configured rates: both recorded, ops alerted, settings untouched', async () => {
    await recordOnboardingAgreements({ ...base, restaurantReference: ODD })
    const f = (await getMerchantAgreements(ODD)).find(r => r.document === 'merchant_order_form')!
    eq(f.configured_rates, { leadGenOnePct: 0, leadGenTwoPct: 0 }, 'configured recorded')
    eq((f.rates as { leadGenOnePct: number }).leadGenOnePct, 15, 'shown recorded')
    eq(alerts.length, 1, 'one alert')
    const cfg = await pool.query(`SELECT lead_gen_one_pct::float8 AS a FROM disco_restaurant_overrides WHERE restaurant_reference = $1`, [ODD])
    eq(cfg.rows[0].a, 0, 'settings not changed')
  })

  await pool.end()
  console.log(`\n${passed} passed, ${failures.length} failed`)
  if (failures.length) process.exit(1)
}
main().catch(async (e) => { console.error(e); await pool.end().catch(() => null); process.exit(1) })
