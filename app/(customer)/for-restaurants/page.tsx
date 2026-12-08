import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { dmSans, BRAND, MARKETING_CSS, PARTNER_LOGIN_HREF } from '../_marketing/brand'
import MarketingFooter, { Wordmark } from '../_marketing/MarketingFooter'
import { HERO_IMAGE, FAQ_IMAGE, WHY, RESTAURANT_TILES, TOOLS, STEPS, FAQS } from './content'

export const metadata: Metadata = {
  title: 'For Restaurants — Disco Cater',
  description: 'Run your catering business on Disco Cater: low fees, customers who order big, and a platform built for catering. Any restaurant can join.',
  alternates: { canonical: 'https://www.discocater.com/for-restaurants' },
}

const CONTACT_HREF = '/contact?source=for-restaurants'

const PAGE_CSS = `
.fr-nav a:hover { color: ${BRAND.button}; }
.fr-hero-inner { min-height: 560px; }
.fr-why { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 28px; }
.fr-tiles { display: flex; flex-wrap: wrap; justify-content: center; gap: 24px 20px; width: 100%; }
.fr-tile { flex: 0 0 calc((100% - 120px) / 7); min-width: 0; }
.fr-tile-img { transition: transform .5s ease; }
.fr-tile:hover .fr-tile-img { transform: scale(1.04); }
.fr-tools { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 44px 40px; }
.fr-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.fr-step { padding: 24px 32px 0 0; display: flex; flex-direction: column; gap: 8px; }
.fr-faq summary { list-style: none; cursor: pointer; }
.fr-faq summary::-webkit-details-marker { display: none; }
.fr-faq details[open] .fr-plus { transform: rotate(45deg); }
.fr-plus { transition: transform .2s; }
.fr-big { font-size: 52px; }
@media (max-width: 980px) {
  .fr-nav, .fr-head-cta { display: none !important; }
  .fr-tagline-sub { font-size: 10px !important; }
  .fr-hero-inner { min-height: 0; padding-top: 48px !important; padding-bottom: 56px !important; }
  .fr-hero-overlay { background: linear-gradient(180deg, rgba(26,16,40,0.55) 0%, rgba(26,16,40,0.85) 100%) !important; }
  .fr-h1 { font-size: 40px !important; }
  .fr-hero-sub { font-size: 17px !important; }
  .fr-hero-btns { flex-direction: column; align-items: stretch; }
  .fr-section { padding-top: 48px !important; padding-bottom: 48px !important; gap: 28px !important; }
  .fr-why { grid-template-columns: 1fr; gap: 36px; }
  .fr-big { font-size: 40px; }
  .fr-tiles { gap: 18px 14px; }
  .fr-tile { flex-basis: calc((100% - 14px) / 2); }
  .fr-tools { grid-template-columns: 1fr; gap: 28px; }
  .fr-steps { grid-template-columns: 1fr; }
  .fr-step { padding: 18px 0; flex-direction: row; gap: 16px; border-bottom: 1px solid ${BRAND.line}; }
  .fr-dark { border-radius: 20px 20px 0 0 !important; }
  .fr-faq-photo { display: none !important; }
  .fr-cta-h { font-size: 32px !important; }
}
`

function Arrow() {
  return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 10h14M12 5l5 5-5 5" /></svg>
}

export default function ForRestaurantsPage() {
  return (
    <div className={`mk ${dmSans.className}`}>
      <style dangerouslySetInnerHTML={{ __html: MARKETING_CSS + PAGE_CSS }} />

      <header style={{ borderBottom: `1px solid ${BRAND.line}` }}>
        <div className="mk-wrap" style={{ paddingTop: 16, paddingBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
          <Link href="/" aria-label="Disco Cater home" style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 10px', lineHeight: 1 }}>
            <Wordmark size={28} />
            <span className="fr-tagline-sub" style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: BRAND.muted }}>for restaurants</span>
          </Link>
          <nav aria-label="Page sections" className="fr-nav" style={{ display: 'flex', gap: 36, fontSize: 15, fontWeight: 600 }}>
            <a href="#why">Why Disco</a><a href="#tools">Tools</a><a href="#how">How it works</a><a href="#faq">FAQ</a>
          </nav>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Link href={PARTNER_LOGIN_HREF} style={{ fontSize: 14, fontWeight: 700, padding: '10px 18px', border: `1px solid ${BRAND.dark}`, borderRadius: 999, whiteSpace: 'nowrap' }}>Partner log in</Link>
            <Link href={CONTACT_HREF} className="mk-btn fr-head-cta" style={{ height: 'auto', fontSize: 14, padding: '11px 18px' }}>Get in touch</Link>
          </div>
        </div>
      </header>

      <main>
        <section aria-labelledby="fr-title" style={{ position: 'relative', overflow: 'hidden', background: BRAND.dark, color: '#fff' }}>
          <Image src={HERO_IMAGE.src} alt={HERO_IMAGE.alt} fill priority sizes="100vw" style={{ objectFit: 'cover', objectPosition: '60% 55%' }} />
          <span aria-hidden="true" className="fr-hero-overlay" style={{ position: 'absolute', inset: 0, background: 'linear-gradient(90deg, rgba(26,16,40,0.88) 0%, rgba(26,16,40,0.7) 50%, rgba(26,16,40,0.3) 100%)' }} />
          <div className="mk-wrap fr-hero-inner" style={{ position: 'relative', paddingTop: 40, paddingBottom: 40, display: 'flex', alignItems: 'center' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 633 }}>
              <p style={{ margin: 0, fontSize: 16, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase' }}>For restaurant partners</p>
              <h1 id="fr-title" className="fr-h1" style={{ margin: 0, fontWeight: 700, fontSize: 64, lineHeight: 1, letterSpacing: '-0.03em', maxWidth: '14ch' }}>Catering orders worth saying yes to.</h1>
              <p className="fr-hero-sub" style={{ margin: 0, fontSize: 19, color: 'rgba(255,255,255,0.92)', maxWidth: '46ch' }}>Predictable, recurring, high-margin catering orders from offices and hosts, on your terms.</p>
              <div className="fr-hero-btns" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 6 }}>
                <Link href={CONTACT_HREF} className="mk-btn">Get in touch<Arrow /></Link>
                <Link href={PARTNER_LOGIN_HREF} className="mk-btn-outline" style={{ color: '#fff' }}>Existing partner log in</Link>
              </div>
            </div>
          </div>
        </section>

        <section id="why" aria-labelledby="fr-why-h" style={{ borderBottom: `1px solid ${BRAND.line}` }}>
          <div className="mk-wrap fr-section" style={{ paddingTop: 96, paddingBottom: 96, display: 'flex', flexDirection: 'column', gap: 44 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 }}>
              <p className="mk-eyebrow">Why Disco</p>
              <h2 id="fr-why-h" className="mk-h2">Built for catering, not takeout.</h2>
            </div>
            <div className="fr-why">
              {WHY.map(w => (
                <div key={w.title} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <span style={{ position: 'relative', display: 'block', aspectRatio: '1 / 1', overflow: 'hidden', borderRadius: 6, background: BRAND.soft, marginBottom: 10 }}>
                    <Image src={w.img} alt={w.alt} fill sizes="(max-width: 980px) 100vw, 33vw" style={{ objectFit: 'cover' }} />
                  </span>
                  <span className="fr-big" style={{ fontWeight: 700, lineHeight: 1.05, letterSpacing: '-0.03em', background: BRAND.gradient, WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', backgroundClip: 'text', alignSelf: 'flex-start' }}>{w.big}</span>
                  <h3 style={{ margin: 0, fontSize: 21, fontWeight: 700 }}>{w.title}</h3>
                  <p style={{ margin: 0, fontSize: 15, color: BRAND.body, maxWidth: '38ch' }}>{w.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section aria-labelledby="fr-company-h" style={{ borderBottom: `1px solid ${BRAND.line}` }}>
          <div className="mk-wrap fr-section" style={{ paddingTop: 55, paddingBottom: 64, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 36 }}>
            <h2 id="fr-company-h" className="mk-eyebrow">In good company</h2>
            <ul className="fr-tiles" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {RESTAURANT_TILES.map(t => (
                <li key={t.name} className="fr-tile" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <span style={{ position: 'relative', display: 'block', aspectRatio: '4 / 3', overflow: 'hidden', borderRadius: 8, background: BRAND.soft }}>
                    <Image className="fr-tile-img" src={t.img} alt={`Catering from ${t.name}`} fill sizes="(max-width: 980px) 50vw, 200px" style={{ objectFit: 'cover' }} />
                  </span>
                  <span style={{ fontSize: 16, fontWeight: 700 }}>{t.name}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="tools" aria-labelledby="fr-tools-h" className="mk-on-dark fr-dark" style={{ background: BRAND.dark, color: '#fff', borderRadius: '32px 32px 0 0' }}>
          <div className="mk-wrap fr-section" style={{ paddingTop: 96, paddingBottom: 96, display: 'flex', flexDirection: 'column', gap: 48 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 }}>
              <p className="mk-eyebrow">Your partner dashboard</p>
              <h2 id="fr-tools-h" className="mk-h2">Every order, on your terms.</h2>
              <p style={{ margin: 0, fontSize: 18, color: 'rgba(255,255,255,0.82)', maxWidth: '44ch' }}>One place to run catering: menus, orders, promos and customers.</p>
            </div>
            <ul className="fr-tools" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {TOOLS.map(t => (
                <li key={t.title} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke={BRAND.blue} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={t.icon} /></svg>
                  <h3 style={{ margin: '4px 0 0', fontSize: 19, fontWeight: 700 }}>{t.title}</h3>
                  <p style={{ margin: 0, fontSize: 15, color: 'rgba(255,255,255,0.8)', maxWidth: '38ch' }}>{t.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="how" aria-labelledby="fr-how-h" style={{ borderBottom: `1px solid ${BRAND.line}` }}>
          <div className="mk-wrap fr-section" style={{ paddingTop: 96, paddingBottom: 96, display: 'flex', flexDirection: 'column', gap: 40 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p className="mk-eyebrow">How joining works</p>
              <h2 id="fr-how-h" className="mk-h2">From hello to first order.</h2>
            </div>
            <ol className="fr-steps" style={{ listStyle: 'none', margin: 0, padding: 0, borderTop: `1px solid ${BRAND.dark}` }}>
              {STEPS.map(s => (
                <li key={s.n} className="fr-step">
                  <span aria-hidden="true" style={{ fontSize: 15, fontWeight: 700, color: BRAND.button, flex: '0 0 20px' }}>{s.n}</span>
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <h3 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>{s.title}</h3>
                    <span style={{ fontSize: 16, color: BRAND.body, maxWidth: '34ch' }}>{s.body}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="faq" aria-labelledby="fr-faq-h" className="mk-on-dark fr-dark fr-faq" style={{ background: BRAND.dark, color: '#fff', borderRadius: '32px 32px 0 0' }}>
          <div className="mk-wrap fr-section" style={{ paddingTop: 96, paddingBottom: 96, display: 'flex', flexWrap: 'wrap', gap: '48px 80px', alignItems: 'flex-start' }}>
            <div style={{ flex: '1 1 560px', minWidth: 0, maxWidth: 960, display: 'flex', flexDirection: 'column', gap: 20 }}>
              <p className="mk-eyebrow">Questions</p>
              <h2 id="fr-faq-h" className="mk-h2">The basics.</h2>
              <div>
                {FAQS.map(f => (
                  <details key={f.q} style={{ borderBottom: '1px solid rgba(255,255,255,0.2)' }}>
                    <summary style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, padding: '22px 0', fontSize: 19, fontWeight: 600, minHeight: 44 }}>
                      {f.q}
                      <span aria-hidden="true" className="fr-plus" style={{ flex: '0 0 28px', width: 28, height: 28, borderRadius: '50%', background: '#fff', color: BRAND.dark, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 3v10M3 8h10" /></svg>
                      </span>
                    </summary>
                    <div style={{ padding: '0 0 22px', fontSize: 16, color: 'rgba(255,255,255,0.84)', maxWidth: '60ch' }}>
                      <p style={{ margin: 0 }}>{f.a}</p>
                      {f.link && <p style={{ margin: '10px 0 0' }}><Link href={f.link.href} className="mk-link">{f.link.label}</Link></p>}
                    </div>
                  </details>
                ))}
              </div>
              <p style={{ margin: 0, fontSize: 15, color: 'rgba(255,255,255,0.84)' }}>Still have questions? <a href="mailto:concierge@discocater.com" className="mk-link">concierge@discocater.com</a></p>
            </div>
            <div className="fr-faq-photo" style={{ position: 'relative', flex: '1 1 360px', minWidth: 0, maxWidth: 480, aspectRatio: '4 / 5', overflow: 'hidden', borderRadius: 16, background: '#2B2433' }}>
              <Image src={FAQ_IMAGE.src} alt={FAQ_IMAGE.alt} fill sizes="480px" style={{ objectFit: 'cover' }} />
            </div>
          </div>
        </section>

        <section aria-labelledby="fr-cta-h" style={{ background: BRAND.soft, borderBottom: `1px solid ${BRAND.line}` }}>
          <div className="mk-wrap fr-section" style={{ paddingTop: 88, paddingBottom: 88, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18, textAlign: 'center' }}>
            <h2 id="fr-cta-h" className="mk-h2 fr-cta-h" style={{ maxWidth: '18ch' }}>Bring your kitchen to the best offices.</h2>
            <p style={{ margin: 0, fontSize: 19, color: BRAND.body, maxWidth: '46ch' }}>Join the restaurants already catering with Disco.</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 12, marginTop: 8 }}>
              <Link href={CONTACT_HREF} className="mk-btn">Get in touch<Arrow /></Link>
              <Link href={PARTNER_LOGIN_HREF} className="mk-btn-outline">Existing partner log in</Link>
            </div>
          </div>
        </section>
      </main>

      <MarketingFooter />
    </div>
  )
}
