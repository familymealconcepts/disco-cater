'use client'
import GlobalHeader from '../components/GlobalHeader'
import SiteFooter from '../components/SiteFooter'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import Link from 'next/link'
import { useAuthContext } from '../context/AuthContext'
import { geocodeTypedLocation, isCuisineQuery } from '../../lib/geocode-client'
import { SITE } from '../components/site/theme'
import {
  HERO_IMAGE, PARTNERS_BACKGROUND, FEATURED, PARTNER_LOGOS, STEPS,
  CONCIERGE_EMAIL, REQUEST_A_CALL_HREF, ALL_RESTAURANTS_HREF, NYC_HREF,
} from './_home/content'

const GOOGLE_MAPS_API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''

declare global {
  interface Window {
    google: any
    initGooglePlaces: () => void
  }
}

export default function HomeClient() {
  const router = useRouter()
  const { openAuthModal } = useAuthContext()
  const [address, setAddress] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const autocompleteRef = useRef<any>(null)
  // Admin-managed cuisine names, so a typed "Poke" etc. routes as a cuisine
  // search too (lib/geocode-client.ts carries a static list as the floor).
  const cuisineTypesRef = useRef<string[]>([])
  useEffect(() => {
    fetch('/api/cuisine-types')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (Array.isArray(d?.cuisineTypes)) cuisineTypesRef.current = d.cuisineTypes })
      .catch(() => {})
  }, [])

  // Auto-open the login modal when arriving with ?login=true (or login=1), e.g.
  // from the reset-password "Log In" button or an auth-gated redirect. Strip the
  // param via replace so it doesn't linger in history / re-trigger.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const login = params.get('login')
    if (login === 'true' || login === '1') {
      // A promotion email's Activate link (middleware.ts): back to it once signed in.
      const next = params.get('next') || ''
      const back = /^\/account\/promotions(\?activate=[0-9a-fA-F-]{36})?$/.test(next) ? next : ''
      openAuthModal(back ? () => router.push(back) : undefined, 'login')
      params.delete('login')
      params.delete('next')
      const qs = params.toString()
      router.replace(qs ? `/?${qs}` : '/')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!document.getElementById('google-maps-script')) {
      window.initGooglePlaces = initAutocomplete
      const script = document.createElement('script')
      script.id = 'google-maps-script'
      script.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_MAPS_API_KEY}&libraries=places&callback=initGooglePlaces`
      script.async = true
      script.defer = true
      document.head.appendChild(script)
    } else if (window.google) {
      initAutocomplete()
    }
  }, [])

  function initAutocomplete() {
    if (!inputRef.current || !window.google) return

    autocompleteRef.current = new window.google.maps.places.Autocomplete(inputRef.current, {
      types: ['geocode'],
      componentRestrictions: { country: 'us' },
      fields: ['geometry', 'formatted_address'],
    })

    const worldBounds = new window.google.maps.LatLngBounds(
      new window.google.maps.LatLng(-90, -180),
      new window.google.maps.LatLng(90, 180)
    )
    autocompleteRef.current.setBounds(worldBounds)
    autocompleteRef.current.setOptions({ strictBounds: false })

    inputRef.current.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') e.stopPropagation()
    })

    autocompleteRef.current.addListener('place_changed', () => {
      const place = autocompleteRef.current.getPlace()
      if (place?.geometry?.location) {
        const lat = place.geometry.location.lat()
        const lng = place.geometry.location.lng()
        const label = place.formatted_address || inputRef.current?.value || ''
        router.push(`/fullmap?lat=${lat}&lng=${lng}${label ? `&q=${encodeURIComponent(label)}` : ''}`)
      } else {
        setError('Please select a location from the dropdown.')
      }
    })
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault()
    const query = address.trim()
    if (!query) return
    setLoading(true)
    setError('')
    try {
      // A cuisine/food word ("Italian", "BBQ") is a restaurant search, not a
      // place — geocoders resolve those to Italian Village OH / Bbq Lane MI.
      if (isCuisineQuery(query, cuisineTypesRef.current)) {
        router.push(`/fullmap?search=${encodeURIComponent(query)}`)
        return
      }
      // Typed text with no suggestion clicked. This used to call Google's
      // Geocoder directly, which the browser key is NOT authorised for, so every
      // typed city said "Address not found". geocodeTypedLocation tries Mapbox,
      // then Google Places predictions, then Google Geocoding.
      const hit = await geocodeTypedLocation(query)
      if (hit) {
        router.push(`/fullmap?lat=${hit.lat}&lng=${hit.lng}&q=${encodeURIComponent(query)}`)
      } else {
        setError('Address not found. Try a city, zip, or full address.')
        setLoading(false)
      }
    } catch {
      setError('Something went wrong. Please try again.')
      setLoading(false)
    }
  }


  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: HOME_CSS }} />
      <GlobalHeader />
      <main id="main-content" className="hm">

        {/* ── Hero + search ─────────────────────────────────────────── */}
        <section className="hm-hero" aria-labelledby="hm-title">
          <div className="hm-hero-left">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <h1 id="hm-title" className="hm-h1">You’ve got great taste, NYC. <span style={{ display: 'block' }}>So should your catering.</span></h1>
              <p className="hm-lede">Order catering from New York’s best premium restaurants, for the office, the party and everything in between.</p>
            </div>
            <p className="hm-see-all hm-desk"><Link href={ALL_RESTAURANTS_HREF}>See all restaurants →</Link></p>
          </div>
          <div className="hm-hero-right">
            <div className="hm-hero-photo">
              <Image src={HERO_IMAGE.src} alt={HERO_IMAGE.alt} fill priority sizes="(max-width: 980px) 100vw, 55vw" style={{ objectFit: 'cover', objectPosition: HERO_IMAGE.position }} />
              <span className="hm-badge">{HERO_IMAGE.badge}</span>
            </div>
          </div>

          {/* The site's existing location search: Google Places suggestions, or typed
              text geocoded on submit; both open the catering map. */}
          <form className="hm-search" role="search" aria-label="Find catering" onSubmit={handleSearch}>
            <div className="hm-field">
              <label htmlFor="hm-location" className="hm-label">Location</label>
              <div className="hm-input-row">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" style={{ flex: '0 0 auto' }}><path d="M8 14.5s5-4.6 5-8.5a5 5 0 0 0-10 0c0 3.9 5 8.5 5 8.5z" /><circle cx="8" cy="6" r="1.8" /></svg>
                <input
                  id="hm-location"
                  ref={inputRef}
                  className="hm-input"
                  type="text"
                  value={address}
                  onChange={e => setAddress(e.target.value)}
                  placeholder="Search by location…"
                  autoComplete="off"
                />
                {address && (
                  <button type="button" className="hm-clear" aria-label="Clear location" onClick={() => { setAddress(''); setError(''); inputRef.current?.focus() }}>
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg>
                  </button>
                )}
              </div>
              {error && <p role="alert" className="hm-error">{error}</p>}
            </div>
            <button type="submit" className="ds-btn hm-find" disabled={loading}>
              {loading ? 'Searching…' : <>Find catering<svg width="30" height="12" viewBox="0 0 30 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M0 6h28M23 1l5 5-5 5" /></svg></>}
            </button>
          </form>
          <p className="hm-see-all hm-phone"><Link href={ALL_RESTAURANTS_HREF}>See all restaurants →</Link></p>
        </section>

        {/* ── Your favorites, now catering ───────────────────────────── */}
        <section className="hm-feat" aria-labelledby="hm-feat-title">
          <div className="ds-wrap hm-feat-inner">
            <div className="hm-feat-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
                <p className="ds-eyebrow">Now on Disco</p>
                <h2 id="hm-feat-title" className="hm-h2">Your favorites, now catering.</h2>
                <p className="hm-sub">Bring your favorite NYC restaurants to the office, the party, or wherever you’re gathering.</p>
              </div>
              <Link href={NYC_HREF} className="hm-underline">See all NYC restaurants<Arrow /></Link>
            </div>
            <div className="hm-cards">
              {FEATURED.map(r => (
                <article key={r.name} className="hm-card">
                  <Link href={r.href} tabIndex={-1} aria-hidden="true" className="hm-card-img">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.img} alt={r.alt} loading="lazy" />
                  </Link>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 16 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, width: '100%' }}>
                      <h3 className="hm-card-name">{r.name}</h3>
                      <span style={{ fontSize: 15, color: SITE.text3 }}>{r.loc}</span>
                    </div>
                    <Link href={r.href} className="ds-btn hm-order" aria-label={`Order catering from ${r.name}`}>Order catering<Arrow /></Link>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ── How it works + concierge ───────────────────────────────── */}
        <section className="ds-wrap hm-how" aria-labelledby="hm-how-title">
          <div className="hm-how-main">
            <div>
              <p className="ds-eyebrow" style={{ marginBottom: 8 }}>How it works</p>
              <h2 id="hm-how-title" className="hm-h2 hm-h2-sm">Great catering, made easy.</h2>
            </div>
            <ol className="hm-steps">
              {STEPS.map(s => (
                <li key={s.n}>
                  <span style={{ fontSize: 15, fontWeight: 700, color: SITE.accent }}>{s.n}</span>
                  <span className="hm-step-title">{s.title}</span>
                  <span style={{ fontSize: 16, color: SITE.text2, maxWidth: '30ch' }}>{s.body}</span>
                </li>
              ))}
            </ol>
          </div>
          <div className="hm-concierge">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <h3 className="hm-concierge-h">Planning something big?</h3>
              <p style={{ margin: 0, fontSize: 16, color: SITE.text2 }}>
                Every Disco Cater customer has access to a dedicated concierge who can help you select the right restaurant and menu for your event, answer questions, and ensure your order goes smoothly from placement to delivery. Contact{' '}
                <a href={`mailto:${CONCIERGE_EMAIL}`} className="hm-inline-link">{CONCIERGE_EMAIL}</a> and we will match you with the right person from our team.
              </p>
            </div>
            <a href={`mailto:${CONCIERGE_EMAIL}`} className="ds-btn" style={{ alignSelf: 'flex-start', fontSize: 16, padding: '13px 24px' }}>Talk to our Concierge</a>
          </div>
        </section>

        {/* ── Partner logos ──────────────────────────────────────────── */}
        <section className="hm-logos" aria-label="Some of our partners on Disco">
          <div className="ds-wrap hm-logos-inner">
            <p className="ds-eyebrow">Some of our partners on Disco</p>
            <ul className="hm-logo-row">
              {PARTNER_LOGOS.map(l => (
                <li key={l.alt}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={l.src} alt={l.alt} loading="lazy" />
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ── By invitation (restaurant recruitment) ─────────────────── */}
        <section className="hm-invite" aria-labelledby="hm-invite-title">
          <Image src={PARTNERS_BACKGROUND.src} alt="" fill sizes="100vw" style={{ objectFit: 'cover', objectPosition: PARTNERS_BACKGROUND.position }} />
          <span aria-hidden="true" className="hm-invite-shade" />
          <div className="ds-wrap hm-invite-inner">
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 14, maxWidth: 620 }}>
              <p className="ds-eyebrow" style={{ color: '#fff' }}>By invitation</p>
              <h2 id="hm-invite-title" className="hm-h2 hm-h2-invite">Our premium partners are hand-picked.</h2>
              <p className="hm-invite-p">Disco Cater partners with a small group of New York’s most loved restaurants. If you’re interested in learning more about us, we’d love to hear from you.</p>
              <Link href={REQUEST_A_CALL_HREF} className="ds-btn hm-invite-btn">Request a call<Arrow /></Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}

function Arrow() {
  return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 10h14M12 5l5 5-5 5" /></svg>
}

const HOME_CSS = `
.hm { background: #fff; color: ${SITE.ink}; font-size: 16px; line-height: 1.5; }
.hm a { text-decoration: none; }
.hm-h1 { margin: 0; font-weight: 700; font-size: 72px; line-height: 1; letter-spacing: -0.03em; }
.hm-h2 { margin: 0; font-weight: 700; font-size: 60px; line-height: 1; letter-spacing: -0.03em; }
.hm-h2-sm { font-size: 48px; line-height: 1.05; }
.hm-lede { margin: 0 0 0 auto; font-size: 19px; color: ${SITE.text2}; max-width: 30ch; }
.hm-sub { margin: 0; font-size: 19px; color: ${SITE.text2}; }

/* Hero */
.hm-hero { position: relative; display: flex; flex-wrap: wrap; border-bottom: 1px solid ${SITE.line}; }
.hm-hero-left { flex: 1 1 440px; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; gap: 32px; padding: 56px 40px 28px 24px; border-right: 1px solid ${SITE.line}; text-align: right; }
.hm-see-all { margin: 0; font-size: 15px; font-weight: 700; text-align: left; }
.hm-phone { display: none; }
.hm-see-all a { color: ${SITE.accent}; text-decoration: underline; text-underline-offset: 3px; white-space: nowrap; }
.hm-hero-right { flex: 1 1 560px; min-width: 0; padding: 16px; }
.hm-hero-photo { position: relative; aspect-ratio: 1 / 1; max-height: 720px; width: 100%; overflow: hidden; border-radius: 6px; background: ${SITE.warm}; }
.hm-badge { position: absolute; right: 14px; bottom: 14px; font-size: 13px; font-weight: 600; color: #fff; border: 1px solid rgba(255,255,255,0.85); border-radius: 999px; padding: 4px 12px; background: rgba(30,26,29,0.35); }
.hm-search { position: absolute; left: 50%; bottom: 132px; transform: translateX(-50%); z-index: 5; width: min(1000px, calc(100% - 32px)); box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: flex-end; gap: 16px 28px; padding: 22px 18px 22px 34px; background: #fff; border: 1px solid ${SITE.line}; border-radius: 48px; box-shadow: 0 18px 40px rgba(60, 20, 50, 0.12); }
.hm-field { flex: 1 1 300px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.hm-label { font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: ${SITE.text2}; }
.hm-input-row { display: flex; align-items: center; gap: 6px; border-bottom: 1px solid ${SITE.line3}; color: ${SITE.ink}; }
.hm-input-row:focus-within { border-bottom-color: ${SITE.ink}; }
.hm-input { flex: 1 1 auto; min-width: 0; border: 0; padding: 6px 0 8px; font: inherit; font-size: 16px; font-weight: 600; color: ${SITE.ink}; background: transparent; outline: none; }
.hm-input::placeholder { color: ${SITE.muted}; font-weight: 500; }
.hm-clear { flex: 0 0 auto; width: 36px; height: 36px; border: 0; border-radius: 50%; background: transparent; color: ${SITE.ink}; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.hm-error { margin: 6px 0 0; font-size: 14px; color: #B3261E; }
.hm-find { flex: 0 0 auto; height: 52px; padding: 0 26px; gap: 14px; font-size: 17px; }

/* Featured */
.hm-feat { border-bottom: 1px solid ${SITE.line}; }
.hm-feat-inner { padding-top: 80px; padding-bottom: 88px; display: flex; flex-direction: column; gap: 40px; }
.hm-feat-head { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 20px 40px; }
.hm-underline { display: inline-flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 600; color: ${SITE.ink}; border-bottom: 1px solid currentColor; padding-bottom: 2px; white-space: nowrap; }
.hm-underline:hover { color: ${SITE.accent}; }
.hm-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 48px 24px; }
.hm-card { display: flex; flex-direction: column; gap: 18px; min-width: 0; }
.hm-card-img { display: block; aspect-ratio: 1 / 1; overflow: hidden; border-radius: 6px; background: ${SITE.warm}; }
.hm-card-img img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .5s ease; }
.hm-card:hover .hm-card-img img { transform: scale(1.04); }
.hm-card-name { margin: 0; font-weight: 700; font-size: 26px; line-height: 1.15; letter-spacing: -0.03em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hm-order { padding: 13px 22px; font-size: 15px; }

/* How it works */
.hm-how { padding-top: 80px; padding-bottom: 80px; display: flex; flex-wrap: wrap; gap: 48px; }
.hm-how-main { flex: 2 1 640px; min-width: 0; display: flex; flex-direction: column; gap: 32px; }
.hm-steps { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); border-top: 1px solid ${SITE.ink}; }
.hm-steps li { padding: 20px 24px 0 0; display: flex; flex-direction: column; gap: 8px; }
.hm-step-title { font-size: 22px; font-weight: 700; }
.hm-concierge { flex: 1 1 340px; min-width: 0; background: ${SITE.soft}; border-radius: 6px; padding: 32px; box-sizing: border-box; display: flex; flex-direction: column; gap: 16px; justify-content: space-between; }
.hm-concierge-h { margin: 0; font-weight: 700; font-size: 30px; line-height: 1.1; letter-spacing: -0.03em; }
.hm-inline-link { color: ${SITE.accent}; font-weight: 600; text-decoration: underline !important; text-underline-offset: 3px; overflow-wrap: anywhere; }

/* Logos */
.hm-logos { border-top: 1px solid ${SITE.line}; }
.hm-logos-inner { padding-top: 56px; padding-bottom: 64px; display: flex; flex-direction: column; align-items: center; gap: 44px; }
.hm-logo-row { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 24px 56px; }
.hm-logo-row li { width: 160px; height: 76px; display: flex; align-items: center; justify-content: center; }
.hm-logo-row img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }

/* By invitation */
.hm-invite { position: relative; overflow: hidden; background: ${SITE.ink}; color: #fff; }
.hm-invite-shade { position: absolute; inset: 0; background: linear-gradient(90deg, rgba(20,16,22,0.86) 0%, rgba(20,16,22,0.7) 45%, rgba(20,16,22,0.25) 100%); }
.hm-invite-inner { position: relative; padding-top: 104px; padding-bottom: 104px; }
.hm-h2-invite { font-size: 52px; line-height: 1.04; }
.hm-invite-p { margin: 0; font-size: 18px; color: rgba(255,255,255,0.9); }
.hm-invite-btn { margin-top: 14px; font-size: 16px; padding: 15px 28px; }

@media (max-width: 980px) {
  .hm-hero { flex-direction: column; flex-wrap: nowrap; padding: 28px 16px 32px; gap: 20px; }
  .hm-hero-left { flex: none; text-align: left; border-right: 0; padding: 0 4px; gap: 14px; }
  .hm-h1 { font-size: 42px; line-height: 1.02; }
  .hm-lede { margin: 0; font-size: 17px; max-width: none; }
  .hm-desk { display: none; }
  .hm-phone { display: block; order: 3; padding: 0 4px; }
  .hm-hero-right { flex: none; padding: 0; order: 2; }
  .hm-hero-photo { aspect-ratio: 4 / 5; }
  .hm-badge { right: auto; left: 12px; bottom: 12px; font-size: 12px; padding: 3px 10px; }
  .hm-search { position: relative; left: auto; bottom: auto; transform: none; width: auto; order: 1; margin: 12px 10px -44px; flex-direction: column; align-items: stretch; gap: 16px; padding: 20px; border-radius: 28px; box-shadow: 0 14px 32px rgba(40,30,60,0.14); }
  .hm-field { flex: none; }
  .hm-find { width: 100%; }
  .hm-h2 { font-size: 36px; line-height: 1.02; }
  .hm-h2-sm { font-size: 32px; }
  .hm-sub { font-size: 16px; }
  .hm-feat-inner { padding-top: 44px; padding-bottom: 40px; gap: 24px; }
  .hm-cards { grid-template-columns: 1fr; gap: 36px; }
  .hm-order { width: 100%; height: 50px; padding: 0; font-size: 16px; }
  .hm-how { padding-top: 48px; padding-bottom: 48px; gap: 28px; }
  .hm-steps { grid-template-columns: 1fr; border-top: 0; }
  .hm-steps li { padding: 16px 0; border-top: 1px solid ${SITE.line}; }
  .hm-step-title { font-size: 19px; }
  .hm-concierge { padding: 24px; }
  .hm-concierge-h { font-size: 24px; }
  .hm-logos-inner { padding-top: 40px; padding-bottom: 44px; gap: 32px; }
  .hm-logo-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 16px; width: 100%; }
  .hm-logo-row li { width: auto; height: 72px; padding: 0 12px; }
  .hm-invite-shade { background: linear-gradient(180deg, rgba(20,16,22,0.55) 0%, rgba(20,16,22,0.88) 60%, rgba(20,16,22,0.92) 100%); }
  .hm-invite-inner { padding-top: 140px; padding-bottom: 48px; }
  .hm-h2-invite { font-size: 32px; line-height: 1.06; }
  .hm-invite-p { font-size: 16px; }
  .hm-invite-btn { align-self: stretch; height: 50px; padding: 0; }
}
`
