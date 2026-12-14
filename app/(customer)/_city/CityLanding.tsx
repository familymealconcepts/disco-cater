import type { Metadata } from 'next'
import Link from 'next/link'
import { getMarketplaceRestaurants, type MarketplaceRestaurantRow } from '../../../lib/marketplace-restaurants'
import GlobalHeader from '../../components/GlobalHeader'
import SiteFooter from '../../components/SiteFooter'
import { SITE as S } from '../../components/site/theme'

// Shared server-rendered city landing page. The city routes (/new-york,
// /new-jersey, /los-angeles, /chicago, /austin, /seattle) are thin wrappers that pass
// their CityConfig here. No 'use client' — fully server-rendered for SEO; the
// restaurant grid is static HTML built from a server-side Sanity fetch.

const SITE = 'https://www.discocater.com'

export interface CityConfig {
  slug: string
  name: string
  // Case-insensitive substrings matched against Sanity `location`. NY/NJ use the
  // state suffix (", ny"/", nj") so the metro's boroughs/towns are all captured;
  // LA uses metro city names to avoid pulling in other California cities
  // (SF/San Diego); Chicago matches the city name. Austin/Seattle use
  // state-qualified metro town names (", tx"/", wa") so no other state can match.
  matchTerms: string[]
  intro: string
  // Optional FAQ. When present the page renders a visible FAQ section AND an
  // FAQPage JSON-LD block built from these same strings, so the two can't drift.
  faqs?: { q: string; a: string }[]
}

export const CITIES: Record<'new-york' | 'new-jersey' | 'los-angeles' | 'chicago' | 'austin' | 'seattle', CityConfig> = {
  'new-york': {
    slug: 'new-york',
    name: 'New York',
    matchTerms: [', ny'],
    intro:
      'New York sets the standard. The restaurants on Disco Cater reflect that — curated for corporate teams, holiday events, and occasions that demand something better than ordinary. Delivery and pickup across Manhattan, Brooklyn, Queens, and beyond.',
    faqs: [
      {
        q: 'How do I order catering in New York?',
        a: "Search your address on the Disco Cater map to see hand-vetted restaurants near you across Manhattan, Brooklyn, and beyond, then order directly from the restaurant's menu.",
      },
      {
        q: 'Can I set up recurring office catering?',
        a: 'Disco Cater is built for recurring office programs, from weekly team lunches to daily meals, with New York restaurants your team already knows.',
      },
      {
        q: 'Do you cater holiday parties?',
        a: 'Many New York restaurants on Disco Cater offer holiday and special-event menus available only on the marketplace.',
      },
      {
        q: 'How far ahead should I order?',
        a: 'Each restaurant on Disco Cater sets its own lead time. For large groups and holiday season, order as early as you can.',
      },
      {
        q: 'Is it delivery or pickup?',
        a: 'Delivery or pickup depends on the restaurant. Each restaurant on Disco Cater sets its own delivery and pickup options.',
      },
    ],
  },
  'new-jersey': {
    slug: 'new-jersey',
    name: 'New Jersey',
    matchTerms: [', nj'],
    intro:
      "Catering from New Jersey's best local restaurants, from the Jersey Shore to North Jersey. Disco Cater connects offices, event planners, and families with hand-vetted restaurants across dozens of New Jersey towns for corporate lunches, recurring office catering programs, holiday parties, and social events.",
    faqs: [
      {
        q: 'How do I order catering in New Jersey?',
        a: "Search your address on the Disco Cater map to see hand-vetted local restaurants near you, from the Jersey Shore to towns across the state, then order directly from the restaurant's menu.",
      },
      {
        q: 'Can I set up recurring office catering?',
        a: 'Offices across New Jersey use Disco Cater for recurring team lunches from restaurants close to them.',
      },
      {
        q: 'Do you cater holiday parties?',
        a: 'New Jersey restaurants on Disco Cater cater holiday parties, including holiday and special-event menus available only on Disco Cater.',
      },
      {
        q: 'How far ahead should I order?',
        a: 'Each restaurant on Disco Cater sets its own lead time. For large groups and holiday season, order as early as you can.',
      },
      {
        q: 'Is it delivery or pickup?',
        a: 'Delivery or pickup depends on the restaurant. Each restaurant on Disco Cater sets its own delivery and pickup options.',
      },
    ],
  },
  'los-angeles': {
    slug: 'los-angeles',
    name: 'Los Angeles',
    matchTerms: ['los angeles', 'west hollywood', 'hollywood', 'santa monica', 'beverly hills', 'culver city', 'venice', 'studio city', 'sherman oaks', 'burbank', 'glendale', 'pasadena', 'westwood'],
    intro:
      'Los Angeles has no shortage of great food. Disco Cater curates the best of it for catering — from West Hollywood to the Westside, DTLA to the Valley. Corporate lunches, film set catering, private events, and everything in between.',
    faqs: [
      {
        q: 'How do I order catering in Los Angeles?',
        a: "Search your address on the Disco Cater map to see hand-vetted restaurants across Los Angeles, then order directly from the restaurant's menu.",
      },
      {
        q: 'Can I set up recurring office catering?',
        a: 'Disco Cater supports recurring office programs with Los Angeles restaurants, from weekly lunches to standing orders.',
      },
      {
        q: 'Do you cater holiday parties?',
        a: 'Los Angeles restaurants on Disco Cater cater holiday parties, with holiday and special-event menus available only on Disco Cater.',
      },
      {
        q: 'How far ahead should I order?',
        a: 'Each restaurant on Disco Cater sets its own lead time. Give large orders and holiday events extra notice.',
      },
      {
        q: 'Is it delivery or pickup?',
        a: 'Delivery or pickup depends on the restaurant. Each restaurant on Disco Cater sets its own delivery and pickup options.',
      },
    ],
  },
  'chicago': {
    slug: 'chicago',
    name: 'Chicago',
    matchTerms: ['chicago'],
    intro:
      "Chicago takes food seriously. Disco Cater brings the city's best catering options to corporate teams, event planners, and anyone who refuses to settle for average. Delivery and pickup across the Loop, River North, Lincoln Park, and beyond.",
  },
  // Austin and Seattle follow the METRO AREA, not the city limits: every term is
  // state-qualified (", tx"/", wa") so no other state's town can match, and
  // Dallas/Houston/San Antonio etc. stay off the Austin page. Tacoma is included
  // deliberately, as part of the Seattle–Tacoma metro. Declared after the four
  // original cities; none of their terms (", ny", ", nj", LA's bare city names,
  // "chicago") occurs in any of these ", tx"/", wa" strings, so cityForLocation's
  // first-match order cannot hand one of these locations to an earlier city.
  'austin': {
    slug: 'austin',
    name: 'Austin',
    matchTerms: ['austin, tx', 'kyle, tx', 'san marcos, tx', 'round rock, tx', 'cedar park, tx', 'pflugerville, tx', 'georgetown, tx', 'leander, tx', 'lakeway, tx', 'bee cave, tx', 'buda, tx', 'manor, tx', 'lago vista, tx'],
    intro:
      "Catering from Austin's best local restaurants. Disco Cater connects offices, event planners, and families with hand-vetted Austin restaurants for corporate lunches, recurring office catering programs, holiday parties, and social events.",
    faqs: [
      {
        q: 'How do I order catering in Austin?',
        a: "Search your Austin address on the Disco Cater map to see hand-vetted local restaurants near you, then order directly from the restaurant's menu.",
      },
      {
        q: 'Can I set up recurring office catering?',
        a: 'Austin offices can set up recurring team lunches with local restaurants on Disco Cater.',
      },
      {
        q: 'Do you cater holiday parties?',
        a: 'Disco Cater caters holiday parties in Austin through restaurants offering holiday and special-event menus.',
      },
      {
        q: 'How far ahead should I order?',
        a: 'Each restaurant on Disco Cater sets its own lead time. Order early for large groups.',
      },
      {
        q: 'Is it delivery or pickup?',
        a: 'Delivery or pickup depends on the restaurant. Each restaurant on Disco Cater sets its own delivery and pickup options.',
      },
    ],
  },
  'seattle': {
    slug: 'seattle',
    name: 'Seattle',
    matchTerms: ['seattle, wa', 'bellevue, wa', 'redmond, wa', 'kirkland, wa', 'bothell, wa', 'lynnwood, wa', 'everett, wa', 'renton, wa', 'kent, wa', 'auburn, wa', 'burien, wa', 'tukwila, wa', 'federal way, wa', 'tacoma, wa', 'issaquah, wa', 'sammamish, wa', 'shoreline, wa'],
    intro:
      "Catering from Seattle's best local restaurants. Disco Cater connects offices, event planners, and families with hand-vetted Seattle restaurants for corporate lunches, recurring office catering programs, holiday parties, and social events.",
    faqs: [
      {
        q: 'How do I order catering in Seattle?',
        a: "Search your Seattle address on the Disco Cater map to see hand-vetted local restaurants near you, then order directly from the restaurant's menu.",
      },
      {
        q: 'Can I set up recurring office catering?',
        a: 'Seattle offices can set up recurring team lunches with local restaurants on Disco Cater.',
      },
      {
        q: 'Do you cater holiday parties?',
        a: 'Disco Cater caters holiday parties in Seattle through restaurants offering holiday and special-event menus.',
      },
      {
        q: 'How far ahead should I order?',
        a: 'Each restaurant on Disco Cater sets its own lead time. Order early for large groups.',
      },
      {
        q: 'Is it delivery or pickup?',
        a: 'Delivery or pickup depends on the restaurant. Each restaurant on Disco Cater sets its own delivery and pickup options.',
      },
    ],
  },
}

// The city page a restaurant with this `location` would be listed on, or null.
// Same substring rule fetchCityRestaurants applies below, so a link built from
// this always lands on a page that covers the restaurant's area.
export function cityForLocation(location: string | null | undefined): CityConfig | null {
  const loc = (location || '').toLowerCase()
  if (!loc) return null
  return Object.values(CITIES).find(c => c.matchTerms.some(t => loc.includes(t))) ?? null
}

interface CityRestaurant {
  restaurant_reference: string
  name: string
  slug: string | null
  cuisine: string | null
  location: string | null
  image: string | null
  is_premium: boolean | null
  description: string | null
}

function cityDescription(name: string): string {
  return `Order catering from the best restaurants in ${name}. Corporate, holiday, and event catering — delivery and pickup available.`
}

export function buildCityMetadata(cfg: CityConfig): Metadata {
  const title = `${cfg.name} Catering | Order Local | Disco Cater`
  const description = cityDescription(cfg.name)
  const url = `${SITE}/${cfg.slug}`
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title: `${cfg.name} Catering | Disco Cater`,
      description,
      url,
      siteName: 'Disco Cater',
      type: 'website',
    },
  }
}

// Same public-marketplace visibility rule as /api/restaurants (the fullmap
// feed) — a city page shouldn't list a restaurant that isn't actually
// orderable. Shared with the fullmap feed, the /restaurants directory, and the
// sitemap via lib/marketplace-restaurants.ts. City filtering itself stays a JS
// substring match against `location` (unchanged behavior).
async function fetchCityRestaurants(cfg: CityConfig): Promise<CityRestaurant[]> {
  let rows: MarketplaceRestaurantRow[] = []
  try {
    rows = await getMarketplaceRestaurants()
  } catch {
    return []
  }
  return rows
    .filter(r => !!r.slug && !!r.location)
    .filter(r => {
      const loc = (r.location || '').toLowerCase()
      return cfg.matchTerms.some(t => loc.includes(t))
    })
    .map((r): CityRestaurant => ({
      restaurant_reference: r.reference,
      name: r.name,
      slug: r.slug,
      cuisine: r.cuisine,
      location: r.location,
      image: r.imageUrl,
      is_premium: r.isPremium,
      description: r.description,
    }))
    // Premium (Disco) first, then alphabetical — stable, deterministic order.
    .sort((a, b) => Number(!!b.is_premium) - Number(!!a.is_premium) || a.name.localeCompare(b.name))
}

// FAQPage structured data, built from the same strings the visible section
// renders. `<` is escaped so no answer text can close the <script> element.
function faqJsonLd(faqs: { q: string; a: string }[]): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(f => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  }).replace(/</g, '\\u003c')
}

export default async function CityLanding({ city }: { city: CityConfig }) {
  const restaurants = await fetchCityRestaurants(city)
  const description = cityDescription(city.name)

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: `${city.name} Catering`,
    description,
    url: `${SITE}/${city.slug}`,
  }

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      {city.faqs && city.faqs.length > 0 && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqJsonLd(city.faqs) }} />
      )}
      <style dangerouslySetInnerHTML={{ __html: CITY_CSS }} />
      <GlobalHeader />

      <main id="main-content" className="ct">
        <section className="ds-wrap ct-title">
          <nav aria-label="Breadcrumb" style={{ fontSize: 14, color: S.text3 }}>
            <Link href="/" className="ct-crumb">Home</Link>{'  /  '}<span aria-current="page">{city.name}</span>
          </nav>
          <h1 className="ct-h1">Catering in {city.name}</h1>
          {restaurants.length > 0 && (
            <p style={{ margin: 0, fontSize: 19, color: S.accent }}>
              <strong style={{ color: S.ink }}>{restaurants.length}</strong> hand-picked restaurant{restaurants.length === 1 ? '' : 's'} on Disco Cater.
            </p>
          )}
          <p className="ct-intro">{city.intro}</p>
        </section>

        <section className="ds-wrap ct-results" aria-label="Restaurants">
          {restaurants.length === 0 ? (
            <div className="ct-empty">
              <p style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>We&apos;re expanding to {city.name} soon.</p>
              <Link href="/fullmap" className="ds-btn" style={{ height: 44, padding: '0 22px', fontSize: 15 }}>Browse the catering map</Link>
            </div>
          ) : (
            <>
              <CardGrid items={restaurants.slice(0, 8)} />
              {/* Specialist banner, after the first row(s) of results as on the board. */}
              <div className="ct-banner">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 720 }}>
                  <h2 className="ct-banner-h">Ordering for 100+ people?</h2>
                  <p style={{ margin: 0, fontSize: 16, color: S.text2 }}>A catering specialist can build a menu across restaurants, handle dietary needs and coordinate setup.</p>
                </div>
                <a href="mailto:concierge@discocater.com" className="ds-btn" style={{ fontSize: 16, padding: '13px 24px' }}>Talk to a specialist</a>
              </div>
              {restaurants.length > 8 && <CardGrid items={restaurants.slice(8)} />}
            </>
          )}

          {/* FAQ — plain server-rendered headings + paragraphs, every answer in
              the HTML so it is indexable and matches the FAQPage JSON-LD above. */}
          {city.faqs && city.faqs.length > 0 && (
            <section className="ct-faq">
              <h2 className="ct-faq-h">{city.name} Catering FAQ</h2>
              {city.faqs.map(f => (
                <div key={f.q} className="ct-faq-item">
                  <h3 style={{ fontSize: 18, fontWeight: 700, margin: '0 0 6px' }}>{f.q}</h3>
                  <p style={{ fontSize: 16, lineHeight: 1.65, color: S.text2, margin: 0 }}>{f.a}</p>
                </div>
              ))}
            </section>
          )}
        </section>
      </main>

      <SiteFooter />
    </>
  )
}

// Restaurant cards (City board): square photo, name, cuisine and area, "View menu".
// The board's price-per-person / minimum line and dietary tags have no data behind
// them on Disco, so they are not shown.
function CardGrid({ items }: { items: CityRestaurant[] }) {
  return (
    <div className="ct-grid">
      {items.map(r => {
        // The on-site ordering page (/restaurants/[slug]) is the correct
        // destination; the query already requires a slug.
        const href = r.slug ? `/restaurants/${r.slug}` : '/fullmap'
        const tag = (r.cuisine || '').split(',')[0]?.trim() || ''
        return (
          <article key={r.restaurant_reference} className="ct-card">
            <div className="ct-card-img">
              <Link href={href} tabIndex={-1} aria-hidden="true" style={{ display: 'block', width: '100%', height: '100%' }}>
                {r.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={r.image} alt="" loading="lazy" />
                ) : (
                  <span className="ct-card-initial">{(r.name?.[0] || '·').toUpperCase()}</span>
                )}
              </Link>
              {r.is_premium && <span className="ct-badge">Premium</span>}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
              <h3 className="ct-card-name"><Link href={href}>{r.name}</Link></h3>
              <span style={{ fontSize: 15, color: S.text3 }}>{[tag, r.location].filter(Boolean).join(' • ')}</span>
            </div>
            <Link href={href} className="ds-btn ct-menu-btn" aria-label={`View the ${r.name} menu`}>
              View menu
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 10h14M12 5l5 5-5 5" /></svg>
            </Link>
          </article>
        )
      })}
    </div>
  )
}

const CITY_CSS = `
.ct { background: #fff; color: ${S.ink}; }
.ct a { text-decoration: none; color: inherit; }
.ct-title { padding-top: 40px; display: flex; flex-direction: column; gap: 14px; }
.ct-crumb { color: ${S.text3} !important; text-decoration: underline !important; text-underline-offset: 3px; }
.ct-h1 { margin: 0; font-weight: 700; font-size: 64px; line-height: 1; letter-spacing: -0.03em; }
.ct-intro { margin: 0; font-size: 17px; line-height: 1.6; color: ${S.text2}; max-width: 760px; }
.ct-results { padding-top: 36px; padding-bottom: 96px; display: flex; flex-direction: column; gap: 48px; }
.ct-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 48px 24px; }
.ct-card { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.ct-card-img { position: relative; aspect-ratio: 1 / 1; overflow: hidden; border-radius: 6px; background: ${S.warm}; }
.ct-card-img img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .5s ease; }
.ct-card:hover .ct-card-img img { transform: scale(1.04); }
.ct-card-initial { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; font-size: 48px; font-weight: 700; color: ${S.text3}; }
.ct-badge { position: absolute; top: 12px; left: 12px; font-size: 12px; font-weight: 700; background: #fff; color: ${S.ink}; border-radius: 999px; padding: 3px 10px; }
.ct-card-name { margin: 0; font-weight: 700; font-size: 24px; line-height: 1.15; letter-spacing: -0.03em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ct-card-name a:hover { color: ${S.accent}; }
.ct-menu-btn { align-self: flex-start; padding: 12px 22px; font-size: 15px; }
.ct-banner { background: ${S.soft}; border-radius: 6px; padding: 32px 36px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 20px 40px; }
.ct-banner-h { margin: 0; font-weight: 700; font-size: 30px; line-height: 1.1; letter-spacing: -0.03em; }
.ct-empty { padding: 64px 24px; text-align: center; border: 1px dashed ${S.line3}; border-radius: 6px; display: flex; flex-direction: column; align-items: center; gap: 16px; }
.ct-faq { max-width: 760px; }
.ct-faq-h { margin: 0 0 12px; font-weight: 700; font-size: 36px; line-height: 1.1; letter-spacing: -0.03em; }
.ct-faq-item { border-top: 1px solid ${S.line}; padding: 18px 0; }
@media (max-width: 768px) {
  .ct-title { padding-top: 24px; }
  .ct-h1 { font-size: 40px; }
  .ct-results { padding-top: 28px; padding-bottom: 64px; gap: 36px; }
  .ct-grid { grid-template-columns: 1fr; gap: 36px; }
  .ct-menu-btn { align-self: stretch; height: 50px; padding: 0; }
  .ct-banner { padding: 24px; }
  .ct-banner-h { font-size: 24px; }
  .ct-faq-h { font-size: 28px; }
}
`
