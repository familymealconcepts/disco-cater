// Design tokens from the Disco Cater redesign boards (Dec 2026). One place for the
// customer-facing palette, so pages stop hard-coding their own greys and blues.
export const SITE = {
  ink: '#1E1A1D',
  text2: '#3D3539',
  text3: '#5E5559',
  muted: '#857C80',
  accent: '#586CE1',
  accentHover: '#4457C9',
  line: '#E7E1DD',
  line2: '#DDD5D0',
  line3: '#C9C0BC',
  warm: '#EFE8E3',
  soft: '#F7F3F0',
  maxWidth: 1440,
  pad: 24,
} as const

/** The logo's gradient, exactly as the site header has always drawn it. */
export const LOGO_GRADIENT = 'linear-gradient(90deg,#6466E8 0%,#C044C8 50%,#F0468A 100%)'

export const FONT_BODY = "var(--font-jost), 'Jost', system-ui, sans-serif"
export const FONT_DISPLAY = FONT_BODY // the boards' default ("Modern sans"); Fraunces is var(--font-fraunces)

/**
 * Applied once by the customer layout. Every customer page sets its font inline
 * (most to DM Sans), so the site font is enforced here with !important rather than
 * by editing hundreds of inline styles; the wordmark is excluded so the logo keeps
 * its own font.
 */
export const SITE_CSS = `
.dc-site, .dc-site *:not(svg):not(svg *) { font-family: ${FONT_BODY} !important; }
.dc-site .dc-wordmark, .dc-site .dc-wordmark * { font-family: var(--font-wordmark), 'DM Sans', sans-serif !important; }
.dc-site .dc-serif { font-family: var(--font-fraunces), Georgia, serif !important; }
.mk-sr, .ds-sr { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.ds-wrap { max-width: ${SITE.maxWidth}px; margin: 0 auto; padding-left: ${SITE.pad}px; padding-right: ${SITE.pad}px; box-sizing: border-box; }
.ds-eyebrow { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: ${SITE.accent}; }
.ds-btn { display: inline-flex; align-items: center; justify-content: center; gap: 10px; border: 0; border-radius: 999px; background: ${SITE.accent}; color: #fff !important; font-weight: 700; cursor: pointer; text-decoration: none; transition: background .15s; white-space: nowrap; }
.ds-btn:hover { background: ${SITE.accentHover}; }
.ds-btn[disabled] { opacity: .6; cursor: default; }
.ds-btn-outline { display: inline-flex; align-items: center; justify-content: center; border: 1px solid ${SITE.ink}; border-radius: 999px; background: transparent; color: ${SITE.ink}; font-weight: 600; cursor: pointer; text-decoration: none; white-space: nowrap; }
.ds-btn-outline:hover { background: ${SITE.soft}; }
.ds-link { color: ${SITE.ink}; text-decoration: none; }
.ds-link:hover { color: ${SITE.accent}; }
.dc-site a:focus-visible, .dc-site button:focus-visible, .dc-site input:focus-visible, .dc-site select:focus-visible, .dc-site summary:focus-visible { outline: 2px solid ${SITE.accent}; outline-offset: 2px; }
@media (max-width: 980px) {
  .ds-wrap { padding-left: 20px; padding-right: 20px; }
  .ds-eyebrow { font-size: 14px; }
}
`
