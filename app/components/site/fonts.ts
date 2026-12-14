import { preload } from 'react-dom'
import './fonts.css'

// Site typography (design boards, Dec 2026): Jost for all customer-facing text. The wordmark keeps the
// font it has always rendered in (DM Sans 700), so the logo itself is unchanged.
//
// SELF-HOSTED (Peter, 2026-12-14): these were next/font/google, which downloads the font files from
// Google during every build, so a Google hiccup failed the whole deploy (986d6b0's first build). The
// files in public/fonts and the rules in fonts.css are exactly what next/font produced, so the text
// renders the same. Fraunces and Geist were loaded too but nothing used them, so they are gone.

/** Class that defines --font-jost and --font-wordmark; put on the element that wraps a page. */
export const SITE_FONT_VARS = 'dc-font-vars'

/** Preload the two latin files every page renders with, as next/font did. Call from a layout. */
export function preloadSiteFonts() {
  for (const f of ['/fonts/jost-latin.woff2', '/fonts/dm-sans-700-latin.woff2']) {
    preload(f, { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' })
  }
}
