import Link from 'next/link'
import NewsletterSignup from '../(customer)/_marketing/NewsletterSignup'
import Wordmark from './site/Wordmark'
import { SITE } from './site/theme'

// The one site footer. Peter (Dec 10 review): "Match the footer to the For Restaurants
// page", so this is that page's footer (the three-column MarketingFooter on main):
// wordmark + line + copyright | two link columns | newsletter.
// Peter (Dec 11): no "Your Privacy Choices" link and no concierge address here. The CCPA/CPRA
// opt-out ("Do Not Sell or Share My Personal Information") is its own section at the top of the
// Privacy Policy (/privacy#do-not-sell-or-share), and /privacy-choices still works.
const COL_A = [
  { href: '/about', label: 'About us' },
  { href: '/faq', label: 'FAQ' },
  { href: '/for-restaurants', label: 'For restaurants' },
  { href: '/contact', label: 'Contact' },
]
const COL_B = [
  { href: '/terms', label: 'Terms' },
  { href: '/privacy', label: 'Privacy policy' },
  { href: '/accessibility', label: 'Accessibility' },
  { href: '/contact?source=careers', label: 'Careers' },
]

const CSS = `
.sf { border-top: 1px solid ${SITE.line}; background: #fff; color: ${SITE.ink}; }
.sf a { color: ${SITE.ink}; text-decoration: none; }
.sf a:hover { color: ${SITE.accent}; }
.sf-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 40px 0; padding-top: 56px; padding-bottom: 56px; }
.sf-col1 { padding-right: 48px; border-right: 1px solid ${SITE.line}; display: flex; flex-direction: column; align-items: flex-start; gap: 18px; }
.sf-col2 { padding: 0 48px; border-right: 1px solid ${SITE.line}; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 32px; align-content: center; }
.sf-col3 { padding-left: 48px; display: flex; flex-direction: column; gap: 14px; }
.sf-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 14px; font-size: 15px; }
@media (max-width: 900px) {
  .sf-grid { grid-template-columns: 1fr; padding-top: 40px; padding-bottom: 40px; gap: 32px; }
  .sf-col1, .sf-col2, .sf-col3 { padding: 0; border-right: 0; }
  .sf-col2 { padding-top: 28px; border-top: 1px solid ${SITE.line}; }
  .sf-col3 { padding-top: 28px; border-top: 1px solid ${SITE.line}; }
}
`

export default function SiteFooter() {
  return (
    <footer className="sf">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="ds-wrap sf-grid">
        <div className="sf-col1">
          <Link href="/" aria-label="Disco Cater home"><Wordmark size={32} /></Link>
          <p style={{ margin: 0, fontSize: 15, color: SITE.text3, maxWidth: '32ch' }}>Catering from the best premium restaurants.</p>
          <p style={{ margin: 'auto 0 0', paddingTop: 8, fontSize: 13, color: SITE.text3 }}>© 2026 Disco Cater. All rights reserved.</p>
        </div>
        <nav aria-label="Footer" className="sf-col2">
          {[COL_A, COL_B].map((col, i) => (
            <ul key={i} className="sf-list">
              {col.map(l => <li key={l.href}><Link href={l.href}>{l.label}</Link></li>)}
            </ul>
          ))}
        </nav>
        <div className="sf-col3">
          <p style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Stay in the loop</p>
          <p style={{ margin: 0, fontSize: 14, color: SITE.text3 }}>New restaurants on Disco, delivered to your inbox.</p>
          <NewsletterSignup />
        </div>
      </div>
    </footer>
  )
}
