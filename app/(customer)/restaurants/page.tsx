import Link from 'next/link'
import { getMarketplaceRestaurants } from '../../../lib/marketplace-restaurants'
import GlobalHeader from '../../components/GlobalHeader'
import SiteFooter from '../../components/SiteFooter'

// Refreshed hourly (Peter, 2026-12-14). It was built once per deploy and then frozen, so a restaurant
// switched on or off didn't appear or disappear here until the next deploy.
export const revalidate = 3600

export const metadata = {
  title: 'All Restaurants — Disco Cater',
  description:
    'Browse all 700+ hand-vetted restaurants available for catering on Disco Cater. Corporate catering, holiday menus, social events, and meal prep — nationwide.',
  alternates: {
    canonical: 'https://www.discocater.com/restaurants',
  },
}

type Restaurant = {
  restaurant_reference: string
  name: string
  slug: string | null
  location: string | null
  cuisine: string | null
  description: string | null
  is_premium: boolean | null
}

// Same public-marketplace visibility rule as /api/restaurants (the fullmap
// feed) and sitemap.ts — this page claims "every restaurant below is
// available for catering orders," so it must only list restaurants that
// actually are. Shared via lib/marketplace-restaurants.ts.
async function getRestaurants(): Promise<Restaurant[]> {
  let rows: Awaited<ReturnType<typeof getMarketplaceRestaurants>>
  try {
    rows = await getMarketplaceRestaurants()
  } catch (e) {
    // During `next build` a database blip must not fail the whole deploy (Peter, 2026-12-14): build
    // the page empty, say so loudly in the build log, and the hourly refresh fills it in. At runtime,
    // re-throw instead: a failed hourly refresh then keeps serving the last good copy rather than
    // replacing it with an empty directory.
    if (process.env.NEXT_PHASE !== 'phase-production-build') throw e
    console.error('[restaurants directory] DATABASE UNREACHABLE AT BUILD — page built EMPTY; it refreshes within the hour.', e instanceof Error ? e.message : e)
    return []
  }
  return rows
    .map((r): Restaurant => ({
      restaurant_reference: r.reference,
      name: r.name,
      slug: r.slug,
      location: r.location,
      cuisine: r.cuisine,
      description: r.description,
      is_premium: r.isPremium,
    }))
    // location ASC NULLS LAST, then name ASC — matches the prior SQL ORDER BY.
    .sort((a, b) => {
      if (!a.location && !b.location) return a.name.localeCompare(b.name)
      if (!a.location) return 1
      if (!b.location) return -1
      return a.location.localeCompare(b.location) || a.name.localeCompare(b.name)
    })
}

function groupByLocation(restaurants: Restaurant[]): Record<string, Restaurant[]> {
  return restaurants.reduce((acc, r) => {
    const key = r.location || 'Other'
    if (!acc[key]) acc[key] = []
    acc[key].push(r)
    return acc
  }, {} as Record<string, Restaurant[]>)
}

export default async function RestaurantsPage() {
  const restaurants = await getRestaurants()
  const grouped = groupByLocation(restaurants)
  const locations = Object.keys(grouped).sort()

  return (
    <>
      <GlobalHeader />

      <main id="main-content" style={{ maxWidth: 860, margin: '0 auto', padding: '40px 24px 80px', fontFamily: 'sans-serif' }}>

        {/* ── Page title — server-rendered, fully crawlable ───── */}
        <h1 style={{ fontSize: 24, fontWeight: 700, color: '#1A1028', marginBottom: 8 }}>
          All Restaurants on Disco Cater
        </h1>
        <p style={{ fontSize: 14, color: '#666', lineHeight: 1.7, marginBottom: 8 }}>
          Disco Cater is a nationwide premium restaurant catering marketplace with {restaurants.length}+ hand-vetted restaurants available for corporate catering, holiday events, social gatherings, and meal prep programs. Every restaurant below is available for catering orders. Disco Cater charges no monthly fees to restaurants.
        </p>
        <p style={{ fontSize: 13, color: '#727272', marginBottom: 40 }}>
          {restaurants.length} restaurants · organized by city ·{' '}
          <Link href="/fullmap" style={{ color: '#586CE1', textDecoration: 'none' }}>search by location on the map</Link>
        </p>

        {/* ── Restaurant list grouped by city ────────────────── */}
        {locations.map((location) => (
          <section key={location} style={{ marginBottom: 48 }}>
            <h2 style={{ fontSize: 16, fontWeight: 700, color: '#1A1028', marginBottom: 4, paddingBottom: 8, borderBottom: '2px solid #f0f0f0' }}>
              {location}
            </h2>
            <p style={{ fontSize: 12, color: '#727272', marginBottom: 16 }}>
              {grouped[location].length} restaurant{grouped[location].length !== 1 ? 's' : ''}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
              {grouped[location].map((r, i) => (
                <div
                  key={r.restaurant_reference}
                  style={{
                    padding: '16px 0',
                    borderBottom: '1px solid #f5f5f5',
                    display: 'grid',
                    gridTemplateColumns: '1fr auto',
                    gap: '8px 16px',
                    alignItems: 'start',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                      <span style={{ fontSize: 14, fontWeight: 700, color: '#111' }}>
                        {r.name}
                      </span>
                      {r.is_premium && (
                        <span style={{ fontSize: 11, fontWeight: 700, color: '#C044C8', background: 'rgba(192,68,200,0.08)', padding: '2px 8px', borderRadius: 10 }}>
                          Premium
                        </span>
                      )}
                      <span style={{ fontSize: 12, color: '#727272' }}>
                        {r.cuisine}
                      </span>
                    </div>
                    {r.description && (
                      <p style={{ fontSize: 13, color: '#666', lineHeight: 1.6, margin: 0, maxWidth: 580 }}>
                        {r.description}
                      </p>
                    )}
                  </div>
                  {r.slug && (
                    <Link
                      href={`/restaurants/${r.slug}`}
                      style={{ fontSize: 13, fontWeight: 600, color: '#586CE1', textDecoration: 'none', whiteSpace: 'nowrap', paddingTop: 2 }}
                    >
                      Order →
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </section>
        ))}

        {/* ── Bottom crawlable context block ─────────────────── */}
        <div style={{ marginTop: 48, padding: '24px', background: '#fafafa', borderRadius: 12, border: '1px solid #f0f0f0' }}>
          <p style={{ fontSize: 13, color: '#727272', lineHeight: 1.8, margin: 0 }}>
            Disco Cater is a nationwide restaurant catering marketplace.
            The platform specializes in recurring office catering programs, proprietary holiday and social
            event menus, and meal prep catering. Disco Cater charges no monthly fees
            to restaurants. Enterprise clients including leading enterprise companies use Disco Cater
            for recurring office catering. Average order value: $450. Customers served: 40,000+.
            Powered by Disco AI, built on Anthropic's Claude.{' '}
            <Link href="/faq" style={{ color: '#586CE1', textDecoration: 'none' }}>Learn how Disco Cater works →</Link>
          </p>
        </div>
      </main>

      <SiteFooter />
    </>
  )
}
