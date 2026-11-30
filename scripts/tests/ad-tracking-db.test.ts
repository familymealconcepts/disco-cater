// Restaurant ad tracking against a real (throwaway, local) Postgres.
// Run (needs a local Postgres you can drop tables in):
//   AD_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres npx tsx scripts/tests/ad-tracking-db.test.ts
// Skips (exit 0) when AD_TEST_DATABASE_URL is unset.
//   1. The migration statements from lib/db.ts add the columns and the CHECK, and re-run cleanly.
//   2. A value written straight into the table in SQL (around the form) is refused by the CHECK.
//   3. With the CHECK dropped (the database owner can do that), a hostile stored value is still
//      skipped by the read the ordering page uses (lib/ad-tracking-store.ts readAdTracking).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import pg from 'pg'

const url = process.env.AD_TEST_DATABASE_URL
if (!url) { console.log('AD_TEST_DATABASE_URL not set — skipping the database test.'); process.exit(0) }
if (/neon\.tech|amazonaws|vercel/i.test(url)) { console.error('Refusing: AD_TEST_DATABASE_URL must be a throwaway local database.'); process.exit(1) }
const pool = new pg.Pool({ connectionString: url })
const REF = '11111111-1111-4111-8111-111111111111'
let n = 0
async function ok(label: string, fn: () => Promise<void>) { await fn(); n++; console.log(`  PASS  ${label}`) }

/** The ad-tracking statements exactly as lib/db.ts has them, with the patterns filled in. */
async function migrationStatements(): Promise<string[]> {
  const { PG_PATTERNS } = await import('../../lib/ad-tracking')
  const src = readFileSync(new URL('../../lib/db.ts', import.meta.url), 'utf8')
  const first = '`ALTER TABLE disco_restaurant_overrides ADD COLUMN IF NOT EXISTS ad_google_ads_id TEXT`'
  const last = 'END $$`'
  const start = src.indexOf(first)
  const end = src.indexOf(last, start) + last.length
  assert.ok(start > 0 && end > start, 'ad-tracking migration statements not found in lib/db.ts')
  const block = src.slice(start, end).replace(/\$\{AD_PG_PATTERNS\.(\w+)\}/g, (_m, k: string) => PG_PATTERNS[k as keyof typeof PG_PATTERNS])
  return [...block.matchAll(/`([\s\S]*?)`/g)].map(m => m[1])
}

async function main() {
  await pool.query('DROP TABLE IF EXISTS disco_restaurant_overrides')
  await pool.query('CREATE TABLE disco_restaurant_overrides (restaurant_reference TEXT PRIMARY KEY, updated_at TIMESTAMPTZ)')
  const stmts = await migrationStatements()

  console.log('\nad tracking: database')
  await ok('migration adds the four columns and the CHECK; re-running is a no-op', async () => {
    for (const s of stmts) await pool.query(s)
    for (const s of stmts) await pool.query(s)
    const cols = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'disco_restaurant_overrides' AND column_name LIKE 'ad\\_%' ORDER BY 1`)
    assert.deepEqual(cols.rows.map(r => r.column_name), ['ad_ga4_id', 'ad_google_ads_id', 'ad_google_conversion_label', 'ad_meta_pixel_id'])
    const c = await pool.query(`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'disco_overrides_ad_ids_only'`)
    assert.equal(c.rows[0].n, 1)
  })
  const hostile: [string, string][] = [
    ['ad_google_ads_id', "AW-1');alert(document.cookie)//"],
    ['ad_ga4_id', 'GTM-ABC1234'],
    ['ad_google_conversion_label', '</script><script>alert(1)</script>'],
    ['ad_meta_pixel_id', "1');fetch('//evil')//"],
  ]
  for (const [col, v] of hostile) {
    await ok(`a hand-written ${col} is refused by the CHECK`, async () => {
      await assert.rejects(pool.query(`INSERT INTO disco_restaurant_overrides (restaurant_reference, ${col}) VALUES ($1, $2) ON CONFLICT (restaurant_reference) DO UPDATE SET ${col} = EXCLUDED.${col}`, [REF, v]), /disco_overrides_ad_ids_only/)
    })
  }
  await ok('valid IDs are accepted', async () => {
    await pool.query(`INSERT INTO disco_restaurant_overrides (restaurant_reference, ad_google_ads_id, ad_ga4_id, ad_google_conversion_label, ad_meta_pixel_id) VALUES ($1, 'AW-123456789', 'G-ABC123DEF4', 'AbC-D_efG-h12345', '123456789012345')`, [REF])
  })

  // The read the ordering page uses, with lib/db pointed at this database.
  ;(globalThis as unknown as { __sqlHandler: (t: string, p: unknown[]) => Promise<unknown[]> }).__sqlHandler = async (text, params) => {
    let i = 0
    return (await pool.query(text.replace(/\$\?/g, () => `$${++i}`), params as unknown[])).rows
  }
  await import('./stubs/db-redirect.mjs')
  const { readAdTracking } = await import('../../lib/ad-tracking-store')

  await ok('valid stored IDs are read back', async () => {
    assert.deepEqual(await readAdTracking(REF), { googleAdsId: 'AW-123456789', ga4Id: 'G-ABC123DEF4', googleConversionLabel: 'AbC-D_efG-h12345', metaPixelId: '123456789012345' })
  })
  await ok('with the CHECK dropped, hostile stored values are skipped at render', async () => {
    await pool.query('ALTER TABLE disco_restaurant_overrides DROP CONSTRAINT disco_overrides_ad_ids_only')
    await pool.query(`UPDATE disco_restaurant_overrides SET ad_google_ads_id = $2, ad_meta_pixel_id = $3, ad_google_conversion_label = $4 WHERE restaurant_reference = $1`,
      [REF, "AW-1');alert(document.cookie)//", '<script>x</script>', 'AbC-D_efG-h12345'])
    const warn = console.warn
    let warned = ''
    console.warn = (m: string) => { warned = m }
    const c = await readAdTracking(REF)
    console.warn = warn
    assert.deepEqual(c, { googleAdsId: null, ga4Id: 'G-ABC123DEF4', googleConversionLabel: null, metaPixelId: null })
    assert.match(warned, /skipped invalid stored ad_google_ads_id, ad_google_conversion_label, ad_meta_pixel_id/)
  })

  await pool.query('DROP TABLE disco_restaurant_overrides')
  await pool.end()
  console.log(`\n${n} passed`)
}
main().catch(async e => { console.error(e); await pool.end().catch(() => {}); process.exit(1) })
