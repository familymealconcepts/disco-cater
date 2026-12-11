'use client'

// Multi-unit locations page (design of Dec 11 2026): brand block + hero photo, search with
// "Find nearest", state pills, locations grouped by state, concierge bar. The page keeps its
// 1st-party shape: no Disco site header and no footer, as before.
import { useMemo, useRef, useState } from 'react'
import { SITE } from '../../../components/site/theme'

export interface LocationCard {
  key: string
  name: string
  street: string
  cityLine: string
  /** Full one-line address, used when it could not be split into two lines. */
  address: string
  state: string
  city: string
  zip: string
  lat: number | null
  lng: number | null
  href: string
}

export interface LocationsProps {
  title: string
  logo: string | null
  cuisine: string | null
  heroImage: string | null
  locations: LocationCard[]
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
export const countLine = (locs: { state: string }[]) => {
  const states = new Set(locs.map(l => l.state).filter(Boolean)).size
  return states > 0 ? `${plural(locs.length, 'location', 'locations')} in ${plural(states, 'state', 'states')}` : plural(locs.length, 'location', 'locations')
}

function miles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 3958.8, rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

export default function LocationsClient({ title, logo, cuisine, heroImage, locations }: LocationsProps) {
  const [query, setQuery] = useState('')
  const [state, setState] = useState<string | null>(null)
  const [origin, setOrigin] = useState<{ lat: number; lng: number } | null>(null)
  const [geoMsg, setGeoMsg] = useState('')
  const [locating, setLocating] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  const states = useMemo(() => {
    const m = new Map<string, number>()
    for (const l of locations) m.set(l.state, (m.get(l.state) || 0) + 1)
    return [...m.entries()].sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b)))
  }, [locations])

  const visible = useMemo(() => {
    const words = norm(query).split(' ').filter(Boolean)
    return locations.filter(l => {
      if (state !== null && l.state !== state) return false
      if (!words.length) return true
      const hay = norm([l.name, l.street, l.cityLine, l.address, l.city, l.state, l.zip].join(' '))
      return words.every(w => hay.includes(w))
    })
  }, [locations, query, state])

  const nearest = useMemo(() => {
    if (!origin) return null
    return visible
      .map(l => ({ l, d: l.lat != null && l.lng != null ? miles(origin, { lat: l.lat, lng: l.lng }) : null }))
      .sort((a, b) => (a.d == null ? 1 : b.d == null ? -1 : a.d - b.d))
  }, [origin, visible])

  const groups = useMemo(() => {
    const m = new Map<string, LocationCard[]>()
    for (const l of visible) m.set(l.state, [...(m.get(l.state) || []), l])
    return [...m.entries()]
      .sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b)))
      .map(([st, items]) => ({ state: st, items: items.sort((x, y) => x.name.localeCompare(y.name)) }))
  }, [visible])

  function findNearest() {
    setGeoMsg('')
    if (!('geolocation' in navigator)) { setGeoMsg('Your browser can’t share your location. Search by city, ZIP or address instead.'); return }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      pos => {
        setLocating(false)
        setOrigin({ lat: pos.coords.latitude, lng: pos.coords.longitude })
        setState(null)
        setQuery('')
        requestAnimationFrame(() => listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
      },
      err => {
        setLocating(false)
        setGeoMsg(err.code === err.PERMISSION_DENIED
          ? 'Location access is off. Search by city, ZIP or address instead.'
          : 'We couldn’t find your location. Search by city, ZIP or address instead.')
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    )
  }

  const summary = countLine(locations)

  return (
    <div className="lp">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <section className="lp-top ds-wrap">
        <nav className="lp-crumb" aria-label="Breadcrumb">
          <a href="/" className="ds-link">Home</a><span aria-hidden="true">/</span><span aria-current="page">{title}</span>
        </nav>
        <div className="lp-hero">
          <div className="lp-hero-text">
            <div className="lp-brand">
              {logo && <img className="lp-logo" src={logo} alt="" width={72} height={72} />}
              <div className="lp-brand-text">
                <h1 className="lp-h1">{title}</h1>
                <p className="lp-sub">{cuisine ? <>{cuisine}<span aria-hidden="true"> · </span></> : null}{summary}</p>
              </div>
            </div>
            <p className="lp-lede">Choose a location to start your catering order.</p>
            <form className="lp-search" role="search" onSubmit={e => { e.preventDefault(); listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>
              <div className="lp-field">
                <label htmlFor="lp-q" className="ds-sr">Search by city, ZIP or address</label>
                <svg className="lp-field-ico" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="9" cy="9" r="6" /><path d="M13.5 13.5 17 17" /></svg>
                <input id="lp-q" type="search" inputMode="search" autoComplete="off" placeholder="Search by city, ZIP or address" value={query}
                  onChange={e => { setQuery(e.target.value) }} />
                <button type="button" className="lp-geo" onClick={findNearest} aria-label="Use my location" title="Use my location">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></svg>
                </button>
              </div>
              <button type="button" className="ds-btn lp-near" onClick={findNearest} disabled={locating}>{locating ? 'Locating…' : 'Find nearest'}</button>
            </form>
            {geoMsg && <p className="lp-geo-msg" role="status">{geoMsg}</p>}
          </div>
          {heroImage && (
            <div className="lp-photo"><img src={heroImage} alt="" /></div>
          )}
        </div>
      </section>

      <section className="lp-list ds-wrap" ref={listRef} aria-labelledby="lp-all">
        <div className="lp-list-head">
          <h2 id="lp-all" className="lp-h2">All locations</h2>
          <p className="lp-count">{summary}</p>
        </div>
        {states.length > 1 && (
          <div className="lp-pills" role="group" aria-label="Filter by state">
            <button type="button" className={`lp-pill${state === null ? ' on' : ''}`} aria-pressed={state === null} onClick={() => setState(null)}>
              All <span>{locations.length}</span>
            </button>
            {states.map(([st, n]) => (
              <button key={st || '_none'} type="button" className={`lp-pill${state === st ? ' on' : ''}`} aria-pressed={state === st} onClick={() => setState(state === st ? null : st)}>
                {st || 'Other'} <span>{n}</span>
              </button>
            ))}
          </div>
        )}

        {visible.length === 0 && (
          <p className="lp-empty">No locations match “{query}”. <button type="button" className="lp-textbtn" onClick={() => { setQuery(''); setState(null) }}>Show all locations</button></p>
        )}

        {nearest && nearest.length > 0 ? (
          <div className="lp-group">
            <div className="lp-group-head">
              <h3 className="lp-h3">Nearest to you</h3>
              <button type="button" className="lp-textbtn" onClick={() => setOrigin(null)}>Show by state</button>
            </div>
            <div className="lp-grid">
              {nearest.map(({ l, d }, i) => <Card key={l.key} loc={l} distance={d} closest={i === 0 && d != null} />)}
            </div>
          </div>
        ) : groups.map(g => (
          <div className="lp-group" key={g.state || '_none'}>
            <div className="lp-group-head">
              <h3 className="lp-h3">{g.state || 'Other locations'} <span className="lp-h3-n">{g.items.length}</span></h3>
            </div>
            <div className="lp-grid">
              {g.items.map(l => <Card key={l.key} loc={l} distance={null} />)}
            </div>
          </div>
        ))}

        <div className="lp-help">
          <p>Not sure which location to order from? Our concierge can help.</p>
          <a href="mailto:concierge@discocater.com" className="lp-help-mail">concierge@discocater.com</a>
        </div>
      </section>
    </div>
  )
}

function Card({ loc, distance, closest }: { loc: LocationCard; distance: number | null; closest?: boolean }) {
  return (
    <article className={`lp-card${closest ? ' closest' : ''}`}>
      <div className="lp-card-body">
        {closest && <p className="lp-closest">Closest to you</p>}
        <h4 className="lp-card-name">{loc.name}</h4>
        {(loc.street || loc.address) && (
          <p className="lp-addr">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
            <span>{loc.cityLine ? <>{loc.street}<br />{loc.cityLine}</> : loc.address}</span>
          </p>
        )}
        {distance != null && <p className="lp-dist">{distance < 10 ? distance.toFixed(1) : Math.round(distance).toLocaleString('en-US')} mi away</p>}
      </div>
      <a href={loc.href} className="ds-btn lp-order">Order catering <span aria-hidden="true">→</span></a>
    </article>
  )
}

const CSS = `
.lp { background: #fff; color: ${SITE.ink}; min-height: 100svh; --lp-gut: clamp(24px, 5vw, 88px); }
.lp .ds-wrap { padding-left: var(--lp-gut); padding-right: var(--lp-gut); }
.lp-top { padding-top: 28px; padding-bottom: 48px; }
.lp-crumb { display: flex; gap: 10px; align-items: center; font-size: 15px; color: ${SITE.muted}; margin-bottom: 28px; }
.lp-crumb a { color: ${SITE.text3}; }
.lp-crumb [aria-current] { color: ${SITE.ink}; font-weight: 600; }
.lp-hero { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr); gap: 56px; align-items: center; }
.lp-hero-text { min-width: 0; display: flex; flex-direction: column; gap: 22px; }
.lp-brand { display: flex; align-items: center; gap: 20px; }
.lp-logo { flex: 0 0 auto; width: 72px; height: 72px; border-radius: 18px; object-fit: contain; background: #fff; border: 1px solid ${SITE.line}; padding: 6px; box-sizing: border-box; }
.lp-brand-text { min-width: 0; }
.lp-h1 { margin: 0; font-size: clamp(36px, 4.2vw, 56px); line-height: 1.02; font-weight: 700; letter-spacing: -0.02em; overflow-wrap: anywhere; }
.lp-sub { margin: 8px 0 0; font-size: 17px; color: ${SITE.text3}; }
.lp-lede { margin: 6px 0 0; font-size: 19px; line-height: 1.45; color: ${SITE.text2}; }
.lp-search { display: flex; gap: 12px; align-items: stretch; }
.lp-field { position: relative; flex: 1 1 auto; min-width: 0; display: flex; align-items: center; border: 1px solid ${SITE.line2}; border-radius: 999px; background: #fff; transition: border-color .15s, box-shadow .15s; }
.lp-field:focus-within { border-color: ${SITE.accent}; box-shadow: 0 0 0 3px rgba(88,108,225,0.15); }
.lp-field-ico { position: absolute; left: 20px; color: ${SITE.muted}; pointer-events: none; }
.lp-field input { flex: 1 1 auto; min-width: 0; height: 56px; border: 0; outline: 0; background: transparent; padding: 0 4px 0 50px; font: inherit; font-size: 16px; color: ${SITE.ink}; border-radius: 999px; }
.lp-field input::placeholder { color: ${SITE.muted}; }
.lp-field input::-webkit-search-cancel-button { cursor: pointer; }
.lp-geo { flex: 0 0 44px; width: 44px; height: 44px; margin-right: 6px; border: 0; border-radius: 50%; background: ${SITE.soft}; color: ${SITE.accent}; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.lp-geo:hover { background: ${SITE.warm}; }
.lp-near { flex: 0 0 auto; height: 56px; padding: 0 28px; font-size: 16px; }
.lp-geo-msg { margin: -8px 0 0; font-size: 14px; color: ${SITE.text3}; }
.lp-photo { min-width: 0; border-radius: 28px; overflow: hidden; aspect-ratio: 4 / 3; background: ${SITE.soft}; }
.lp-photo img { width: 100%; height: 100%; object-fit: cover; display: block; }

.lp-list { padding-top: 8px; padding-bottom: 72px; scroll-margin-top: 12px; }
.lp-list-head { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding-top: 40px; border-top: 1px solid ${SITE.line}; }
.lp-h2 { margin: 0; font-size: clamp(28px, 2.6vw, 36px); font-weight: 700; letter-spacing: -0.01em; }
.lp-count { margin: 0; font-size: 16px; color: ${SITE.text3}; white-space: nowrap; }
.lp-pills { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
.lp-pill { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 20px; border: 1px solid ${SITE.line2}; border-radius: 999px; background: #fff; color: ${SITE.ink}; font: inherit; font-size: 15px; font-weight: 600; cursor: pointer; transition: background .15s, border-color .15s; }
.lp-pill span { color: ${SITE.muted}; font-weight: 500; }
.lp-pill:hover { border-color: ${SITE.line3}; background: ${SITE.soft}; }
.lp-pill.on { background: ${SITE.ink}; border-color: ${SITE.ink}; color: #fff; }
.lp-pill.on span { color: rgba(255,255,255,0.7); }
.lp-group { margin-top: 40px; }
.lp-group-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
.lp-h3 { margin: 0; font-size: 21px; font-weight: 700; }
.lp-h3-n { margin-left: 6px; font-size: 16px; font-weight: 500; color: ${SITE.muted}; }
.lp-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
.lp-card { display: flex; flex-direction: column; justify-content: space-between; gap: 20px; min-width: 0; padding: 24px; border: 1px solid ${SITE.line}; border-radius: 22px; background: #fff; transition: border-color .15s, box-shadow .15s; }
.lp-card:hover { border-color: ${SITE.line3}; box-shadow: 0 10px 28px rgba(40,30,60,0.07); }
.lp-card.closest { border-color: ${SITE.accent}; box-shadow: 0 0 0 1px ${SITE.accent}; }
.lp-card-body { min-width: 0; }
.lp-closest { margin: 0 0 8px; font-size: 13px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: ${SITE.accent}; }
.lp-card-name { margin: 0; font-size: 19px; line-height: 1.25; font-weight: 700; overflow-wrap: anywhere; }
.lp-addr { display: flex; gap: 8px; align-items: flex-start; margin: 10px 0 0; font-size: 15px; line-height: 1.45; color: ${SITE.text3}; }
.lp-addr svg { flex: 0 0 auto; margin-top: 3px; color: ${SITE.muted}; }
.lp-addr span { min-width: 0; overflow-wrap: anywhere; }
.lp-dist { margin: 8px 0 0 24px; font-size: 14px; font-weight: 600; color: ${SITE.text2}; }
.lp-order { align-self: flex-start; min-height: 46px; padding: 0 22px; font-size: 15px; }
.lp-empty { margin: 32px 0 0; font-size: 16px; color: ${SITE.text3}; }
.lp-textbtn { border: 0; background: none; padding: 10px 0; font: inherit; font-size: 15px; font-weight: 600; color: ${SITE.accent}; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
.lp-help { display: flex; align-items: center; justify-content: space-between; gap: 12px 24px; flex-wrap: wrap; margin-top: 56px; padding: 22px 28px; border-radius: 22px; background: ${SITE.soft}; }
.lp-help p { margin: 0; font-size: 16px; color: ${SITE.text2}; }
.lp-help-mail { font-size: 16px; font-weight: 700; color: ${SITE.accent}; text-decoration: none; padding: 10px 0; }
.lp-help-mail:hover { text-decoration: underline; }

@media (max-width: 1080px) {
  .lp-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .lp-hero { gap: 36px; }
}
@media (max-width: 860px) {
  .lp { --lp-gut: 20px; }
  .lp-top { padding-top: 18px; padding-bottom: 32px; }
  .lp-crumb { margin-bottom: 18px; }
  .lp-hero { grid-template-columns: 1fr; gap: 24px; }
  .lp-photo { order: -1; aspect-ratio: 5 / 2; border-radius: 22px; }
}
@media (max-width: 640px) {
  .lp-grid { grid-template-columns: 1fr; gap: 14px; }
  .lp-brand { gap: 14px; }
  .lp-logo { width: 56px; height: 56px; border-radius: 14px; }
  .lp-h1 { font-size: min(36px, 9vw); }
  .lp-sub { font-size: 15px; }
  .lp-lede { font-size: 17px; margin-top: 0; }
  .lp-photo { aspect-ratio: 2 / 1; }
  .lp-hero-text { gap: 18px; }
  .lp-search { flex-direction: column; gap: 10px; }
  .lp-field input { height: 52px; }
  .lp-near { height: 52px; width: 100%; }
  .lp-list-head { flex-direction: column; gap: 4px; padding-top: 28px; }
  .lp-count { font-size: 15px; }
  .lp-pills { flex-wrap: nowrap; overflow-x: auto; margin: 18px calc(-1 * var(--lp-gut)) 0; padding: 0 var(--lp-gut) 4px; scrollbar-width: none; }
  .lp-pills::-webkit-scrollbar { display: none; }
  .lp-pill { flex: 0 0 auto; }
  .lp-group { margin-top: 30px; }
  .lp-card { padding: 20px; border-radius: 18px; flex-direction: column; }
  .lp-order { align-self: stretch; }
  .lp-help { flex-direction: column; align-items: flex-start; padding: 20px; margin-top: 40px; }
}
`
