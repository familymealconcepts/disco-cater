import Link from 'next/link'
import NewsletterSignup from '../(customer)/_marketing/NewsletterSignup'
import Wordmark from './site/Wordmark'
import { SITE } from './site/theme'

// The one site footer (design boards, Dec 2026, with Peter's decisions applied):
// wordmark + newsletter on top; city links for search engines; one row of company and
// legal links with "© 2026 Disco Cater". No email address, no social icons.
const CITIES = [
  { slug: 'new-york', name: 'New York' },
  { slug: 'new-jersey', name: 'New Jersey' },
  { slug: 'los-angeles', name: 'Los Angeles' },
  { slug: 'chicago', name: 'Chicago' },
  { slug: 'austin', name: 'Austin' },
  { slug: 'seattle', name: 'Seattle' },
]
const LINKS = [
  { href: '/about', label: 'About us' },
  { href: '/faq', label: 'FAQ' },
  { href: '/fullmap', label: 'Catering map' },
  { href: '/for-restaurants', label: 'For restaurants' },
  { href: '/contact', label: 'Contact' },
  { href: '/terms', label: 'Terms' },
  { href: '/privacy', label: 'Privacy policy' },
  { href: '/privacy-choices', label: 'Your Privacy Choices' },
  { href: '/accessibility', label: 'Accessibility' },
]

const CSS = `
.sf { border-top: 1px solid ${SITE.line}; background: #fff; color: ${SITE.ink}; }
.sf a { color: ${SITE.ink}; text-decoration: none; }
.sf a:hover { color: ${SITE.accent}; }
.sf-top { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 440px); gap: 40px 64px; padding-top: 56px; padding-bottom: 40px; align-items: start; }
.sf-cities { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 22px; padding-top: 22px; padding-bottom: 22px; border-top: 1px solid ${SITE.line}; font-size: 15px; }
.sf-bottom { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px 32px; padding-top: 22px; padding-bottom: 32px; border-top: 1px solid ${SITE.line}; }
.sf-links { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 10px 26px; font-size: 15px; }
@media (max-width: 768px) {
  .sf-top { grid-template-columns: 1fr; padding-top: 36px; padding-bottom: 28px; gap: 28px; }
  .sf-links { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 20px; width: 100%; }
}
`

export default function SiteFooter() {
  return (
    <footer className="sf">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="ds-wrap sf-top">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 16 }}>
          <Link href="/" aria-label="Disco Cater home"><Wordmark size={32} /></Link>
          <p style={{ margin: 0, fontSize: 15, color: SITE.text3, maxWidth: '34ch' }}>Catering from the best premium restaurants.</p>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Stay in the loop</p>
          <p style={{ margin: '0 0 4px', fontSize: 14, color: SITE.text3 }}>New restaurants on Disco, delivered to your inbox.</p>
          <NewsletterSignup />
        </div>
      </div>
      {/* Plain crawlable links, so search engines reach every city page from every page. */}
      <nav aria-label="Cities" className="ds-wrap sf-cities">
        <span style={{ color: SITE.text3 }}>Catering by city</span>
        {CITIES.map(c => <Link key={c.slug} href={`/${c.slug}`}>{c.name}</Link>)}
      </nav>
      <div className="ds-wrap sf-bottom">
        <nav aria-label="Footer">
          <ul className="sf-links">
            {LINKS.map(l => <li key={l.href}><Link href={l.href}>{l.label}</Link></li>)}
          </ul>
        </nav>
        <p style={{ margin: 0, fontSize: 13, color: SITE.text3 }}>© 2026 Disco Cater</p>
      </div>
    </footer>
  )
}
