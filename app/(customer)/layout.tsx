import { SITE_FONT_VARS, preloadSiteFonts } from '../components/site/fonts'
import { SITE_CSS } from '../components/site/theme'

// Every customer-facing page: the site fonts and shared design classes (ds-*).
export default function CustomerLayout({ children }: { children: React.ReactNode }) {
  preloadSiteFonts()
  return (
    <div className={`dc-site ${SITE_FONT_VARS}`}>
      <style dangerouslySetInnerHTML={{ __html: SITE_CSS }} />
      {children}
    </div>
  )
}
