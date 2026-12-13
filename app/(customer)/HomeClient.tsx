'use client'
import GlobalHeader from '../components/GlobalHeader'
import SiteFooter from '../components/SiteFooter'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import Link from 'next/link'
import { useAuthContext } from '../context/AuthContext'
import { geocodeTypedLocation, isCuisineQuery, suggestLocations } from '../../lib/geocode-client'
import { SITE } from '../components/site/theme'
import {
  HERO_IMAGE, PARTNERS_BACKGROUND, FEATURED, PARTNER_LOGOS, STEPS,
  CONCIERGE_EMAIL, REQUEST_A_CALL_HREF, ALL_RESTAURANTS_HREF, NYC_HREF,
} from './_home/content'

// Peter (Dec 10): search defaults to New York, prefilled and clearable (Resy's
// behaviour). Peter (Dec 12): every search opens the catering map, never a city
// page. Submitted as-is, New York opens the map centred on New York (fixed point,
// no geocoder round trip); anything else typed or picked is located as before.
const DEFAULT_LOCATION = 'New York, NY'
const NYC_CENTER = { lat: 40.7128, lng: -74.006 }
const NYC_ALIASES = new Set(['new york, ny', 'new york', 'nyc', 'new york city', 'new york, new york', 'manhattan'])

type Suggestion = { lat: number; lng: number; label: string }

export default function HomeClient() {
  const router = useRouter()
  const { openAuthModal } = useAuthContext()
  const [address, setAddress] = useState(DEFAULT_LOCATION)
  const [headcount, setHeadcount] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [active, setActive] = useState(-1)
  const [phoneSearchOpen, setPhoneSearchOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const fieldRef = useRef<HTMLDivElement>(null)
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

  // Location suggestions as the diner types (debounced). The prefilled default
  // shows no suggestions, only the dropdown's two fixed rows.
  useEffect(() => {
    const q = address.trim()
    if (!menuOpen || q.length < 2 || NYC_ALIASES.has(q.toLowerCase())) { setSuggestions([]); return }
    let live = true
    const t = setTimeout(() => { suggestLocations(q).then(s => { if (live) { setSuggestions(s); setActive(-1) } }) }, 180)
    return () => { live = false; clearTimeout(t) }
  }, [address, menuOpen])

  // Close the dropdown on an outside click.
  useEffect(() => {
    // Not on the Find catering button: on phone the open menu sits above it, so
    // closing it on press moved the button up before the tap finished and the
    // tap was lost. Submitting closes the menu itself.
    function onDown(e: MouseEvent) {
      if ((e.target as Element | null)?.closest?.('.hm-find')) return
      if (fieldRef.current && !fieldRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  function guestsParam(): string {
    const n = parseInt(headcount, 10)
    return Number.isFinite(n) && n > 0 ? String(n) : ''
  }
  function withGuests(href: string): string {
    const g = guestsParam()
    return g ? `${href}${href.includes('?') ? '&' : '?'}headcount=${g}` : href
  }
  function goToPlace(p: Suggestion) {
    setMenuOpen(false)
    setAddress(p.label)
    router.push(withGuests(`/fullmap?lat=${p.lat}&lng=${p.lng}&q=${encodeURIComponent(p.label)}`))
  }
  function useCurrentLocation() {
    setMenuOpen(false)
    if (!navigator.geolocation) { setError('Your browser can’t share its location. Type a city or address instead.'); return }
    setLoading(true)
    navigator.geolocation.getCurrentPosition(
      pos => router.push(withGuests(`/fullmap?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}&q=${encodeURIComponent('Current location')}`)),
      () => { setLoading(false); setError('We couldn’t get your location. Type a city or address instead.') },
      { timeout: 10000 },
    )
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault()
    if (menuOpen && active >= 0 && suggestions[active]) { goToPlace(suggestions[active]); return }
    const query = address.trim()
    setMenuOpen(false)
    setError('')
    if (!query) { router.push(withGuests(ALL_RESTAURANTS_HREF)); return }
    if (NYC_ALIASES.has(query.toLowerCase())) { router.push(withGuests(`/fullmap?lat=${NYC_CENTER.lat}&lng=${NYC_CENTER.lng}&q=${encodeURIComponent(DEFAULT_LOCATION)}`)); return }
    setLoading(true)
    try {
      // A cuisine/food word ("Italian", "BBQ") is a restaurant search, not a
      // place — geocoders resolve those to Italian Village OH / Bbq Lane MI.
      if (isCuisineQuery(query, cuisineTypesRef.current)) {
        router.push(withGuests(`/fullmap?search=${encodeURIComponent(query)}`))
        return
      }
      // Typed text with no suggestion picked: geocodeTypedLocation tries Mapbox,
      // then Google Places predictions, then Google Geocoding.
      const hit = await geocodeTypedLocation(query)
      if (hit) {
        router.push(withGuests(`/fullmap?lat=${hit.lat}&lng=${hit.lng}&q=${encodeURIComponent(query)}`))
      } else {
        setError('Address not found. Try a city, zip, or full address.')
        setLoading(false)
      }
    } catch {
      setError('Something went wrong. Please try again.')
      setLoading(false)
    }
  }

  function onLocationKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') { setMenuOpen(false); return }
    if (!suggestions.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setMenuOpen(true); setActive(i => (i + 1) % suggestions.length) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => (i <= 0 ? suggestions.length - 1 : i - 1)) }
  }

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: HOME_CSS }} />
      <GlobalHeader />
      <main id="main-content" className="hm">

        {/* ── Hero + search ─────────────────────────────────────────── */}
        <section className="hm-hero" aria-labelledby="hm-title">
          <div className="hm-hero-in">
            <div className="hm-hero-left">
              {/* Fixed size and fixed line breaks (Peter, Dec 10). "NYC" is for every visitor. */}
              <h1 id="hm-title" className="hm-h1">
                <span className="hm-l">You’ve got great</span>
                <span className="hm-l">taste, NYC.</span>
                <span className="hm-l">So should your</span>
                <span className="hm-l">catering.</span>
              </h1>
              <p className="hm-lede">Order catering from New York’s best premium restaurants, for the office, the party and everything in between.</p>
              <p className="hm-see-all hm-desk"><Link href={ALL_RESTAURANTS_HREF}>See all restaurants →</Link></p>
            </div>
            <div className="hm-hero-photo">
              <Image src={HERO_IMAGE.src} alt={HERO_IMAGE.alt} fill priority sizes="(max-width: 980px) 100vw, 60vw" style={{ objectFit: 'cover', objectPosition: HERO_IMAGE.position }} />
              <span className="hm-badge">{HERO_IMAGE.badge}</span>
            </div>

            {/* Phone: a compact "Find catering" bar sits on the photo's bottom edge and
                opens the full search (the boards' mobile pattern). */}
            {!phoneSearchOpen && (
              <button type="button" className="hm-pill" onClick={() => { setPhoneSearchOpen(true); setTimeout(() => inputRef.current?.focus(), 30) }}>
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="8.5" cy="8.5" r="6" /><path d="M13 13l5 5" /></svg>
                <span className="hm-pill-text"><span className="hm-pill-t">Find catering</span><span className="hm-pill-s">{address.trim() || 'Any location'}{guestsParam() ? ` · ${guestsParam()} guests` : ''}</span></span>
                <span className="hm-pill-go" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 10h14M12 5l5 5-5 5" /></svg></span>
              </button>
            )}

            <form className={`hm-search${phoneSearchOpen ? ' open' : ''}`} role="search" aria-label="Find catering" onSubmit={handleSearch}>
              <div className="hm-search-head">
                <span>Find catering</span>
                <button type="button" aria-label="Close search" className="hm-clear" onClick={() => setPhoneSearchOpen(false)}>
                  <svg width="18" height="18" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M5 5l12 12M17 5L5 17" /></svg>
                </button>
              </div>
              <div className="hm-field hm-field-loc" ref={fieldRef}>
                <label htmlFor="hm-location" className="hm-label">Location</label>
                <div className="hm-input-row">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" style={{ flex: '0 0 auto' }}><path d="M8 14.5s5-4.6 5-8.5a5 5 0 0 0-10 0c0 3.9 5 8.5 5 8.5z" /><circle cx="8" cy="6" r="1.8" /></svg>
                  <input
                    id="hm-location"
                    ref={inputRef}
                    className="hm-input"
                    type="text"
                    value={address}
                    onChange={e => { setAddress(e.target.value); setError(''); setMenuOpen(true) }}
                    onFocus={() => setMenuOpen(true)}
                    onClick={() => setMenuOpen(true)}
                    onKeyDown={onLocationKey}
                    placeholder="Enter a city or address"
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={menuOpen}
                    aria-controls="hm-loc-menu"
                    aria-autocomplete="list"
                    aria-activedescendant={active >= 0 ? `hm-sug-${active}` : undefined}
                  />
                  {address && (
                    <button type="button" className="hm-clear" aria-label="Clear location" onClick={() => { setAddress(''); setError(''); setMenuOpen(true); inputRef.current?.focus() }}>
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg>
                    </button>
                  )}
                </div>
                {menuOpen && (
                  <div id="hm-loc-menu" className="hm-menu" role="listbox" aria-label="Locations">
                    {suggestions.map((s, i) => (
                      <button key={`${s.label}-${i}`} id={`hm-sug-${i}`} type="button" role="option" aria-selected={i === active}
                        className={`hm-menu-row${i === active ? ' on' : ''}`} onMouseDown={e => e.preventDefault()} onClick={() => goToPlace(s)}>
                        <span className="hm-menu-ico plain"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M8 14.5s5-4.6 5-8.5a5 5 0 0 0-10 0c0 3.9 5 8.5 5 8.5z" /><circle cx="8" cy="6" r="1.8" /></svg></span>
                        <span className="hm-menu-t">{s.label}</span>
                      </button>
                    ))}
                    {suggestions.length > 0 && <span aria-hidden="true" className="hm-menu-rule" />}
                    <button type="button" className="hm-menu-row" onMouseDown={e => e.preventDefault()} onClick={useCurrentLocation}>
                      <span className="hm-menu-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 3L3 10.5l7.5 3L13.5 21 21 3z" /></svg></span>
                      <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3 }}><span className="hm-menu-t">Use current location</span><span className="hm-menu-s">We’ll find restaurants near you</span></span>
                    </button>
                    <span aria-hidden="true" className="hm-menu-rule" />
                    <Link href={withGuests(ALL_RESTAURANTS_HREF)} className="hm-menu-row hm-menu-all" onClick={() => setMenuOpen(false)}>
                      <span className="hm-menu-ico plain"><svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 6.5l1-3.5h10l1 3.5M2 6.5h12M2 6.5a2 2 0 0 0 4 0 2 2 0 0 0 4 0 2 2 0 0 0 4 0M3 8.5V14h10V8.5M6.5 14v-3.5h3V14" /></svg></span>
                      <span style={{ flex: '1 1 auto' }}>See all restaurants</span>
                      <Arrow />
                    </Link>
                  </div>
                )}
                {error && <p role="alert" className="hm-error">{error}</p>}
              </div>
              <div className="hm-field hm-field-guests">
                <label htmlFor="hm-guests" className="hm-label">Headcount <span className="hm-opt">(optional)</span></label>
                <div className="hm-input-row">
                  <input id="hm-guests" className="hm-input" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={4}
                    value={headcount} onChange={e => setHeadcount(e.target.value.replace(/\D/g, ''))} placeholder="How many guests?" />
                </div>
              </div>
              <button type="submit" className="ds-btn hm-find" disabled={loading}>
                {loading ? 'Searching…' : <>Find catering<svg width="30" height="12" viewBox="0 0 30 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M0 6h28M23 1l5 5-5 5" /></svg></>}
              </button>
            </form>
            <p className="hm-see-all hm-phone"><Link href={ALL_RESTAURANTS_HREF}>See all restaurants →</Link></p>
          </div>
        </section>

        {/* ── Your favorites, but for catering ───────────────────────────── */}
        <section className="hm-feat" aria-labelledby="hm-feat-title">
          <div className="ds-wrap hm-feat-inner">
            <div className="hm-feat-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
                <p className="ds-eyebrow">Now on Disco</p>
                <h2 id="hm-feat-title" className="hm-h2">Your favorites, but for catering.</h2>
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
                    <Link href={r.href} className="ds-btn hm-order" aria-label={`See the ${r.name} menu`}>See menu<Arrow /></Link>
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
              <p className="ds-eyebrow" style={{ color: '#fff', marginBottom: 14 }}>By invitation</p>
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
/* 52px from 1200 up, scaling down below (Peter, Dec 11): the hero headline (about 69px at 1200)
   must read clearly larger, and the hero must still leave a peek of this module. */
.hm-h2 { margin: 0; font-weight: 700; font-size: min(52px, 4.34vw); line-height: 1; letter-spacing: -0.03em; }
.hm-h2-sm { font-size: 48px; line-height: 1.05; }
.hm-sub { margin: 0; font-size: 19px; color: ${SITE.text2}; }

/* Page guardrails (Peter, Dec 10): more side margin than the site default, growing with
   the window like ezcater.com / theinfatuation.com. The hero uses the same outer edge; its text
   is right-aligned within its column (Peter, Dec 11). */
.hm { --hm-gut: clamp(24px, 5vw, 88px); --hm-head: 55px; --hm-peek: 190px; } /* +40px: the space the 15%-smaller headline frees (Dec 11) */
.hm .ds-wrap, .hm ~ .sf .ds-wrap { padding-left: var(--hm-gut); padding-right: var(--hm-gut); }
.hm ~ .sf { --hm-gut: clamp(24px, 5vw, 88px); }

/* Hero: fills the window less a peek of the next module (the eyebrow and headline of
   "Your favorites"), so it grows on big screens while the modules below stay fixed. */
.hm-hero { border-bottom: 1px solid ${SITE.line}; }
.hm-hero-in { position: relative; box-sizing: border-box; max-width: ${SITE.maxWidth}px; margin: 0 auto; padding: 12px var(--hm-gut) 20px; min-height: max(470px, calc(100svh - var(--hm-head) - var(--hm-peek))); display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 40px; }
/* Right-aligned (Peter, Dec 11; reverses the Dec 10 left-align with "NOW ON DISCO"). The bottom padding
   keeps the text clear of the search bar, which sits over this column's foot. */
.hm-hero-left { container-type: inline-size; min-width: 0; display: flex; flex-direction: column; align-items: flex-end; text-align: right; gap: 10px; padding: 0 0 108px; }
/* Always larger than .hm-h2 (Peter, Dec 11): sized from the column so the longest line,
   "You've got great" (about 7.2em), fills it without overflowing. */
.hm-h1 { margin: 0; font-weight: 700; font-size: min(11.22cqi, 71.4px); /* 85% of the Dec 10 size (Peter, Dec 11) */ line-height: 0.95; letter-spacing: -0.03em; }
.hm-l { display: block; white-space: nowrap; }
.hm-lede { margin: 2px 0 0; font-size: 19px; line-height: 1.45; color: ${SITE.text2}; max-width: 27em; }
.hm-see-all { margin: 0; font-size: 15px; font-weight: 700; }
.hm-see-all a { color: ${SITE.accent}; text-decoration: underline; text-underline-offset: 3px; white-space: nowrap; }
.hm-phone, .hm-pill, .hm-search-head { display: none; }
.hm-hero-photo { position: relative; min-height: 0; overflow: hidden; border-radius: 6px; background: ${SITE.warm}; }
.hm-badge { position: absolute; right: 14px; top: 14px; font-size: 13px; font-weight: 600; color: #fff; border: 1px solid rgba(255,255,255,0.85); border-radius: 999px; padding: 4px 12px; background: rgba(30,26,29,0.35); }
.hm-search { position: absolute; left: var(--hm-gut); bottom: 24px; z-index: 5; width: min(940px, calc(100% - 2 * var(--hm-gut))); box-sizing: border-box; display: flex; align-items: flex-end; gap: 16px 28px; padding: 14px 14px 14px 30px; background: #fff; border: 1px solid ${SITE.line}; border-radius: 48px; box-shadow: 0 18px 40px rgba(60, 20, 50, 0.12); }
.hm-field { min-width: 0; display: flex; flex-direction: column; gap: 4px; position: relative; }
.hm-field-loc { flex: 1.4 1 280px; }
.hm-field-guests { flex: 1 1 170px; }
.hm-label { font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: ${SITE.text2}; white-space: nowrap; }
.hm-opt { font-weight: 500; letter-spacing: 0; text-transform: none; color: ${SITE.text3}; }
.hm-input-row { display: flex; align-items: center; gap: 6px; border-bottom: 1px solid ${SITE.line3}; color: ${SITE.ink}; min-height: 36px; }
.hm-input-row:focus-within { border-bottom-color: ${SITE.ink}; }
.hm-input { flex: 1 1 auto; min-width: 0; border: 0; padding: 6px 0 8px; font: inherit; font-size: 16px; font-weight: 600; color: ${SITE.ink}; background: transparent; outline: none; }
.hm-input:focus-visible { outline: none !important; }
.hm-input::placeholder { color: ${SITE.muted}; font-weight: 500; }
.hm-clear { flex: 0 0 auto; width: 36px; height: 36px; border: 0; border-radius: 50%; background: transparent; color: ${SITE.ink}; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.hm-error { margin: 6px 0 0; font-size: 14px; color: #B3261E; }
.hm-find { flex: 0 0 auto; height: 52px; padding: 0 26px; gap: 14px; font-size: 17px; }
.hm-menu { position: absolute; top: calc(100% + 12px); left: -16px; width: 380px; max-width: calc(100vw - 40px); z-index: 20; box-sizing: border-box; background: #fff; border: 1px solid ${SITE.line}; border-radius: 16px; box-shadow: 0 18px 40px rgba(40, 30, 60, 0.16); padding: 8px; display: flex; flex-direction: column; }
.hm-menu-row { width: 100%; display: flex; align-items: center; gap: 14px; min-height: 52px; padding: 8px 12px; border: 0; border-radius: 12px; background: transparent; color: ${SITE.ink}; font: inherit; font-size: 15px; text-align: left; cursor: pointer; box-sizing: border-box; }
.hm-menu-row:hover, .hm-menu-row.on { background: ${SITE.soft}; }
.hm-menu-ico { flex: 0 0 44px; width: 44px; height: 44px; border-radius: 10px; background: #EEF0FC; color: ${SITE.accent}; display: flex; align-items: center; justify-content: center; }
.hm-menu-ico.plain { background: transparent; color: ${SITE.ink}; }
.hm-menu-t { font-weight: 700; }
.hm-menu-s { font-size: 14px; color: ${SITE.text3}; }
.hm-menu-rule { display: block; height: 1px; background: ${SITE.line}; margin: 6px 12px; }
.hm .hm-menu-all { color: ${SITE.accent}; font-weight: 700; }
.hm .hm-menu-all .hm-menu-ico { color: ${SITE.accent}; }

/* Featured */
.hm-feat { border-bottom: 1px solid ${SITE.line}; }
.hm-feat-inner { padding-top: 28px; padding-bottom: 88px; display: flex; flex-direction: column; gap: 40px; }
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
.hm-logo-row { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 24px 36px; }
.hm-logo-row li { width: 148px; height: 72px; display: flex; align-items: center; justify-content: center; }
.hm-logo-row img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }

/* By invitation */
.hm-invite { position: relative; overflow: hidden; background: ${SITE.ink}; color: #fff; }
.hm-invite-shade { position: absolute; inset: 0; background: linear-gradient(90deg, rgba(20,16,22,0.86) 0%, rgba(20,16,22,0.7) 45%, rgba(20,16,22,0.25) 100%); }
.hm-invite-inner { position: relative; padding-top: 104px; padding-bottom: 104px; }
.hm-h2-invite { font-size: 52px; line-height: 1.04; }
.hm-invite-p { margin: 0; font-size: 18px; color: rgba(255,255,255,0.9); }
.hm-invite-btn { margin-top: 14px; font-size: 16px; padding: 15px 28px; }

@media (max-width: 980px) {
  .hm, .hm ~ .sf { --hm-gut: 20px; }
  .hm-hero-in { height: auto; display: flex; flex-direction: column; gap: 0; padding: 24px 16px 28px; }
  .hm-hero-left { padding: 0 4px 20px; gap: 12px; }
  .hm-h1 { font-size: min(37.4px, 9.69vw); }
  .hm-lede { margin: 0; font-size: 18px; max-width: 30ch; }
  .hm-desk { display: none; }
  .hm-hero-photo { height: auto; aspect-ratio: 4 / 3; }
  .hm-badge { right: auto; left: 12px; top: 12px; bottom: auto; font-size: 12px; padding: 3px 10px; }
  /* The search bar's centre sits on the photo's bottom edge (Peter, Dec 10). */
  .hm-pill { position: relative; z-index: 5; margin: -34px 10px 0; display: flex; align-items: center; gap: 14px; padding: 10px 10px 10px 18px; min-height: 68px; box-sizing: border-box; border: 1px solid ${SITE.line}; border-radius: 34px; background: #fff; box-shadow: 0 14px 32px rgba(40,30,60,0.14); font: inherit; text-align: left; color: ${SITE.ink}; cursor: pointer; }
  .hm-pill-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
  .hm-pill-t { font-size: 16px; font-weight: 700; }
  .hm-pill-s { font-size: 13px; color: ${SITE.text3}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hm-pill-go { flex: 0 0 44px; width: 44px; height: 44px; border-radius: 50%; background: ${SITE.accent}; color: #fff; display: flex; align-items: center; justify-content: center; }
  .hm-search { display: none; position: relative; left: auto; bottom: auto; width: auto; margin: -34px 10px 0; flex-direction: column; align-items: stretch; gap: 16px; padding: 18px 20px 20px; border-radius: 28px; box-shadow: 0 14px 32px rgba(40,30,60,0.14); }
  .hm-search.open { display: flex; }
  .hm-search-head { display: flex; justify-content: space-between; align-items: center; margin: -6px -10px -6px 0; font-size: 17px; font-weight: 700; }
  .hm-field-loc, .hm-field-guests { flex: none; }
  .hm-menu { position: static; margin-top: 10px; width: 100%; max-width: none; box-shadow: none; }
  .hm-find { width: 100%; }
  .hm-phone { display: block; padding: 18px 4px 0; }
  .hm-h2 { font-size: min(36px, 9vw); line-height: 1.02; }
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
