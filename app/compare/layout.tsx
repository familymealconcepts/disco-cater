import { SITE_FONT_VARS, preloadSiteFonts } from '../components/site/fonts'
import { SITE_CSS } from '../components/site/theme'

// Same site fonts and shared design classes as the customer pages.
export default function CompareLayout({ children }: { children: React.ReactNode }) {
  preloadSiteFonts()
  return (
    <div className={`dc-site ${SITE_FONT_VARS}`}>
      <style dangerouslySetInnerHTML={{ __html: SITE_CSS }} />
      {children}
    </div>
  )
}
