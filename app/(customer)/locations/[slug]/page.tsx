import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getLocationLink, type LocationLink, type LocationItem } from '../../../../lib/locations'
import NoLongerAvailable from '../../../components/NoLongerAvailable'
import LocationsClient from './LocationsClient'


// The 1P direct order URL for a location — /order/{slug}, not /restaurants/{slug}
// (the 3P marketplace path, which carries a lead-gen fee). This Links page is a
// restaurant's own shareable link, so it must always send to the no-fee 1P
// route. /order/[slug] and /restaurants/[slug] resolve the same slug against
// the same disco_restaurant_cache row (see shared.tsx) — only the checkout fee
// path differs — so reusing loc.slug here is exactly correct. loc.slug comes
// straight from disco_restaurant_cache (lib/locations.ts) — the same table the
// detail pages themselves read. No guessed/derived slug fallback here: a
// from-name guess (lowercase, strip non-alphanumeric) reliably drops real
// hyphens in multi-word names (confirmed: "Namkeen - Union" -> "namkeenunion",
// but the real slug is "namkeen-union") and would just reintroduce the same
// class of 404 this was fixed for. A location with no cache row at all goes to
// the map instead of a likely-wrong guess.
function orderHref(loc: LocationItem): string {
  return loc.slug ? `/order/${loc.slug}` : '/fullmap'
}
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const link = await getLocationLink(slug)
  // An unknown or inactive link still shows the friendly "not active" page,
  // but is kept out of search.
  if (!link) return { title: 'Locations — Disco Cater', robots: { index: false, follow: true } }
  return {
    title: `${link.title} — Disco Cater`,
    description: `Order catering from ${link.title} on Disco Cater`,
    alternates: { canonical: `https://www.discocater.com/locations/${slug.toLowerCase()}` },
  }
}

export default async function LocationsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const link = await getLocationLink(slug)

  // Unknown / inactive slug.
  if (!link) return <NotActive />

  // Single location → go straight to its ordering page (or the map if it has no
  // Disco/Sanity page yet). redirect() must run at the top level (it throws).
  if (link.locations.length === 1) {
    redirect(orderHref(link.locations[0]))
  }

  return <Landing link={link} />
}

// ── Multi-location landing ────────────────────────────────────────────────────
// The design and the search / "Find nearest" / state filters live in LocationsClient.
// Grouping by state, A→Z with no-state last, is done there too.
function Landing({ link }: { link: LocationLink }) {
  return (
    <LocationsClient
      title={link.title}
      logo={link.logo}
      cuisine={link.cuisine}
      heroImage={link.heroImage}
      locations={link.locations.map((loc, i) => ({
        key: loc.restaurantReference || String(i),
        name: loc.businessName,
        street: loc.street,
        cityLine: loc.cityLine,
        address: loc.address,
        state: loc.state,
        city: loc.city,
        zip: loc.zip,
        lat: loc.lat,
        lng: loc.lng,
        href: orderHref(loc),
      }))}
    />
  )
}

// ── Inactive / not-found ──────────────────────────────────────────────────────

function NotActive() {
  return (
    <NoLongerAvailable
      icon="🔗"
      title="This link is no longer active"
      message="The locations page you're looking for isn't available. Browse our marketplace to find catering near you."
    />
  )
}
