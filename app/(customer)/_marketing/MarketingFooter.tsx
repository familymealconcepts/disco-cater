import Link from 'next/link'
import NewsletterSignup from './NewsletterSignup'
import { BRAND } from './brand'

export function Wordmark({ size = 30 }: { size?: number }) {
  return (
    <span style={{ fontSize: size, fontWeight: 800, letterSpacing: '-0.035em', lineHeight: 1 }}>
      <span style={{ background: BRAND.gradient, WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', backgroundClip: 'text' }}>disco</span>
      <span style={{ color: '#727272', fontWeight: 400 }}> cater</span>
    </span>
  )
}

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

export default function MarketingFooter() {
  const linkStyle = { fontSize: 15, color: BRAND.dark }
  return (
    <footer className="mk-footer" style={{ borderTop: `1px solid ${BRAND.line}`, background: '#fff' }}>
      <div className="mk-wrap mk-footer-grid" style={{ paddingTop: 56, paddingBottom: 56, display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '40px 0' }}>
        <div className="mk-footer-col" style={{ paddingRight: 48, borderRight: `1px solid ${BRAND.line}`, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 18 }}>
          <Link href="/" aria-label="Disco Cater home"><Wordmark size={32} /></Link>
          <p style={{ margin: 0, fontSize: 15, color: BRAND.muted, maxWidth: '32ch' }}>Catering from the best premium restaurants.</p>
          <p style={{ margin: 'auto 0 0', paddingTop: 8, fontSize: 13, color: BRAND.muted }}>© 2026 Disco Cater. All rights reserved.</p>
        </div>
        <nav aria-label="Footer" className="mk-footer-col" style={{ padding: '0 48px', borderRight: `1px solid ${BRAND.line}`, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0 32px', alignContent: 'center' }}>
          {[COL_A, COL_B].map((col, i) => (
            <ul key={i} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {col.map(l => <li key={l.href}><Link href={l.href} style={linkStyle}>{l.label}</Link></li>)}
            </ul>
          ))}
        </nav>
        <div className="mk-footer-col" style={{ paddingLeft: 48, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Stay in the loop</p>
          <p style={{ margin: 0, fontSize: 14, color: BRAND.muted }}>New restaurants on Disco, delivered to your inbox.</p>
          <NewsletterSignup />
          <p style={{ margin: '10px 0 0', display: 'flex', alignItems: 'center', gap: 12, fontSize: 15 }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>
            <a href="mailto:concierge@discocater.com" style={{ color: BRAND.dark }}>concierge@discocater.com</a>
          </p>
        </div>
      </div>
    </footer>
  )
}
