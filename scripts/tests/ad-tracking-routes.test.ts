// The two real save routes for restaurant ad tracking (portal and Super Admin), run outside Next
// with sign-in and the database stubbed (scripts/tests/stubs). Nothing reaches Neon.
// Run: npx tsx scripts/tests/ad-tracking-routes.test.ts
//   - a pasted script, a GTM container and a malformed ID are refused with 400 and NOTHING is
//     written, in both routes;
//   - a valid save writes the IDs (and an audit row first);
//   - "apply to all locations" refuses a location the caller cannot write, writing nothing.
import assert from 'node:assert/strict'

const REF = '11111111-1111-4111-8111-111111111111'
const REF2 = '22222222-2222-4222-8222-222222222222'
const OTHER = '33333333-3333-4333-8333-333333333333'
const SNIPPET = `<script async src="https://www.googletagmanager.com/gtag/js?id=AW-123456789"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('config','AW-123456789')</script>`

type Q = { text: string; params: unknown[] }
const g = globalThis as unknown as { __sqlHandler: (t: string, p: unknown[]) => unknown[]; __auth: unknown }
let queries: Q[] = []
g.__sqlHandler = (text, params) => { queries.push({ text, params }); return [] }
const writes = () => queries.filter(q => /INSERT INTO disco_restaurant_overrides/.test(q.text))
const audits = () => queries.filter(q => /disco_admin_audit/i.test(q.text))

let n = 0
async function ok(label: string, fn: () => Promise<void>) { queries = []; await fn(); n++; console.log(`  PASS  ${label}`) }

async function main() {
  await import('./stubs/auth-redirect.mjs')
  const portal = await import('../../app/api/restaurant/ad-tracking/route')
  const admin = await import('../../app/api/admin/restaurants/[ref]/ad-tracking/route')
  const put = (body: unknown) => new Request('http://x/api', { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
  const portalSave = async (body: Record<string, unknown>) => { const r = await portal.PUT(put({ restaurant_reference: REF, ...body }) as never); return { status: r.status, body: await r.json() } }
  const adminSave = async (body: Record<string, unknown>) => { const r = await admin.PUT(put(body) as never, { params: Promise.resolve({ ref: REF }) }); return { status: r.status, body: await r.json() } }

  const HOSTILE: [string, Record<string, unknown>, string][] = [
    ['pasted Google snippet', { googleTagIds: SNIPPET }, 'googleTagIds'],
    ['pasted Meta snippet', { metaPixelId: "<script>fbq('init','123456789012345')</script>" }, 'metaPixelId'],
    ['GTM container', { googleTagIds: 'GTM-ABC1234' }, 'googleTagIds'],
    ['malformed Google ID', { googleTagIds: 'AW-12' }, 'googleTagIds'],
    ['malformed Pixel ID', { metaPixelId: '12345abc' }, 'metaPixelId'],
    ['script-breaking label', { googleTagIds: 'AW-123456789', googleConversionLabel: "x');alert(1)//" }, 'googleConversionLabel'],
  ]

  console.log('\nportal: /api/restaurant/ad-tracking PUT (System Admin of REF and REF2)')
  g.__auth = { ctx: { authType: 'disco', email: 'owner@restaurant.test' }, allowed: [REF, REF2], systemAdmin: true, admin: false }
  for (const [name, body, field] of HOSTILE) {
    await ok(`${name} refused, nothing written`, async () => {
      const r = await portalSave(body)
      assert.equal(r.status, 400); assert.ok(r.body.fieldErrors?.[field], JSON.stringify(r.body))
      assert.equal(writes().length, 0); assert.equal(audits().length, 0)
    })
  }
  await ok('valid IDs saved', async () => {
    const r = await portalSave({ googleTagIds: 'AW-123456789, G-ABC123DEF4', googleConversionLabel: 'AbC-D_efG-h12345', metaPixelId: '123456789012345' })
    assert.equal(r.status, 200); assert.equal(writes().length, 1)
    assert.deepEqual(writes()[0].params.slice(0, 5), [REF, 'AW-123456789', 'G-ABC123DEF4', 'AbC-D_efG-h12345', '123456789012345'])
    assert.ok(queries.findIndex(q => /disco_admin_audit/i.test(q.text)) < queries.findIndex(q => /INSERT INTO disco_restaurant_overrides/.test(q.text)), 'audit before write')
  })
  await ok('apply to all: both locations written', async () => {
    const r = await portalSave({ metaPixelId: '123456789012345', applyTo: [REF, REF2] })
    assert.equal(r.status, 200); assert.equal(r.body.locationsSaved, 2); assert.equal(writes().length, 2)
  })
  await ok('apply to all with a location the caller cannot write: refused, nothing written', async () => {
    const r = await portalSave({ metaPixelId: '123456789012345', applyTo: [REF, OTHER] })
    assert.equal(r.status, 403); assert.equal(writes().length, 0)
  })
  await ok('a location outside the caller\'s scope is refused', async () => {
    const r = await portal.PUT(put({ restaurant_reference: OTHER, metaPixelId: '123456789012345' }) as never)
    assert.equal(r.status, 403); assert.equal(writes().length, 0)
  })

  console.log('\nSuper Admin: /api/admin/restaurants/[ref]/ad-tracking PUT')
  g.__auth = { ctx: null, allowed: [], admin: true }
  for (const [name, body, field] of HOSTILE) {
    await ok(`${name} refused, nothing written`, async () => {
      const r = await adminSave(body)
      assert.equal(r.status, 400); assert.ok(r.body.fieldErrors?.[field], JSON.stringify(r.body))
      assert.equal(writes().length, 0); assert.equal(audits().length, 0)
    })
  }
  await ok('valid IDs saved', async () => {
    const r = await adminSave({ googleTagIds: 'G-ABC123DEF4' })
    assert.equal(r.status, 200); assert.equal(writes().length, 1)
    assert.deepEqual(writes()[0].params.slice(0, 5), [REF, null, 'G-ABC123DEF4', null, null])
  })
  await ok('not signed in as Super Admin: refused', async () => {
    g.__auth = { ctx: null, allowed: [], admin: false }
    const r = await adminSave({ googleTagIds: 'G-ABC123DEF4' })
    assert.equal(r.status, 401); assert.equal(writes().length, 0)
  })

  console.log('\nconfirmation page: /api/order/ad-tags GET')
  const tags = await import('../../app/api/order/ad-tags/route')
  const ORDER = '44444444-4444-4444-8444-444444444444'
  const IDS = { ad_google_ads_id: 'AW-123456789', ad_ga4_id: null, ad_google_conversion_label: null, ad_meta_pixel_id: '123456789012345' }
  const askFor = async (order: Record<string, unknown> | null) => {
    g.__sqlHandler = (text) => {
      if (/FROM disco_orders/.test(text)) return order ? [order] : []
      if (/FROM disco_restaurant_accounts/.test(text)) return []
      if (/FROM disco_restaurant_overrides/.test(text)) return [IDS]
      return []
    }
    const r = await tags.GET({ nextUrl: new URL(`http://x/api/order/ad-tags?orderRef=${ORDER}`) } as never)
    return r.json()
  }
  await ok('marketplace order (DISCO): nothing', async () => {
    assert.deepEqual(await askFor({ restaurant_reference: REF, source_of_order: 'DISCO', is_direct_entry: false }), { restaurantRef: null, config: null })
  })
  await ok('Direct Entry order: nothing', async () => {
    assert.deepEqual(await askFor({ restaurant_reference: REF, source_of_order: 'FAMILYMEAL', is_direct_entry: true }), { restaurantRef: null, config: null })
  })
  await ok('unknown order: nothing', async () => {
    assert.deepEqual(await askFor(null), { restaurantRef: null, config: null })
  })
  await ok("order on the restaurant's own link: its IDs", async () => {
    const d = await askFor({ restaurant_reference: REF, source_of_order: 'FAMILYMEAL', is_direct_entry: false })
    assert.equal(d.restaurantRef, REF); assert.equal(d.config.googleAdsId, 'AW-123456789'); assert.equal(d.config.metaPixelId, '123456789012345')
  })

  console.log(`\n${n} passed`)
}
main().catch(e => { console.error(e); process.exit(1) })
