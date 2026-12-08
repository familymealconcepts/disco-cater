import { DM_Sans } from 'next/font/google'

// Shared look for /for-restaurants, /contact, /about and /accessibility: Disco Cater's
// own font and brand colors (the For Restaurants design's layout, not its Jost/#586CE1).
export const dmSans = DM_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700', '800'], display: 'swap' })

export const BRAND = {
  dark: '#1A1028',
  blue: '#6B6EF9',
  magenta: '#C044C8',
  pink: '#F0468A',
  button: '#5B6FE8',
  buttonHover: '#4A5CD6',
  gradient: 'linear-gradient(90deg,#6B6EF9 0%,#C044C8 50%,#F0468A 100%)',
  body: '#3D3548',
  muted: '#5E5668',
  line: '#ECE8F0',
  soft: '#F7F5FA',
}

/** The restaurant portal's sign-in page. */
export const PARTNER_LOGIN_HREF = '/restaurant/login'

/** CSS shared by the four pages (class prefix mk-). */
export const MARKETING_CSS = `
.mk { color: ${BRAND.dark}; font-size: 16px; line-height: 1.5; background: #fff; }
.mk *, .mk *::before, .mk *::after { box-sizing: border-box; }
.mk a { color: inherit; text-decoration: none; }
.mk a:focus-visible, .mk button:focus-visible, .mk summary:focus-visible, .mk input:focus-visible, .mk textarea:focus-visible {
  outline: 3px solid ${BRAND.blue}; outline-offset: 2px;
}
.mk-wrap { max-width: 1440px; margin: 0 auto; padding-left: 24px; padding-right: 24px; }
.mk-eyebrow { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: ${BRAND.dark}; display: inline-flex; align-items: center; gap: 10px; }
.mk-eyebrow::before { content: ''; width: 22px; height: 3px; border-radius: 2px; background: ${BRAND.gradient}; flex: none; }
.mk-on-dark .mk-eyebrow { color: ${BRAND.blue}; }
.mk-h2 { margin: 0; font-weight: 700; font-size: 52px; line-height: 1.04; letter-spacing: -0.03em; }
.mk-btn { display: inline-flex; align-items: center; justify-content: center; gap: 10px; height: 52px; padding: 0 26px; border-radius: 999px; background: ${BRAND.button}; color: #fff !important; font-size: 16px; font-weight: 700; border: 0; cursor: pointer; font-family: inherit; transition: background .15s; }
.mk-btn:hover { background: ${BRAND.buttonHover}; }
.mk-btn[disabled] { opacity: .6; cursor: default; }
.mk-btn-outline { display: inline-flex; align-items: center; justify-content: center; gap: 10px; height: 52px; padding: 0 24px; border-radius: 999px; border: 1px solid currentColor; font-size: 16px; font-weight: 700; }
.mk-btn-outline:hover { background: rgba(107,110,249,0.08); }
.mk-link { color: ${BRAND.button}; font-weight: 700; text-decoration: underline !important; text-underline-offset: 3px; }
.mk-on-dark .mk-link { color: #fff; }
.mk-sr { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.mk-footer a:hover { color: ${BRAND.button}; }
@media (max-width: 980px) {
  .mk-wrap { padding-left: 20px; padding-right: 20px; }
  .mk-eyebrow { font-size: 14px; }
  .mk-h2 { font-size: 32px; }
  .mk-footer-grid { grid-template-columns: 1fr !important; }
  .mk-footer-col { padding: 0 !important; border-right: 0 !important; }
}
`
