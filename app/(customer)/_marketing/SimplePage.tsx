import type { ReactNode } from 'react'
import GlobalHeader from '../../components/GlobalHeader'
import MarketingFooter from './MarketingFooter'
import { dmSans, BRAND, MARKETING_CSS } from './brand'

const SIMPLE_CSS = `
.mk-simple { max-width: 720px; margin: 0 auto; padding: 64px 24px 88px; }
.mk-simple h1 { margin: 12px 0 18px; font-size: 44px; line-height: 1.05; letter-spacing: -0.03em; font-weight: 700; }
.mk-simple p { font-size: 17px; line-height: 1.65; color: ${BRAND.body}; margin: 0 0 16px; }
@media (max-width: 980px) { .mk-simple { padding: 44px 20px 64px; } .mk-simple h1 { font-size: 32px; } }
`

/** /contact, /about and /accessibility: the site header, one column, the For Restaurants footer. */
export default function SimplePage({ eyebrow, title, children }: { eyebrow: string; title: string; children: ReactNode }) {
  return (
    <div className={`mk ${dmSans.className}`}>
      <style dangerouslySetInnerHTML={{ __html: MARKETING_CSS + SIMPLE_CSS }} />
      <GlobalHeader />
      <main className="mk-simple">
        <p className="mk-eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {children}
      </main>
      <MarketingFooter />
    </div>
  )
}
