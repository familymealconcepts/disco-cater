import { Jost, Fraunces, DM_Sans } from 'next/font/google'

// Site typography (design boards, Dec 2026): Jost for all customer-facing text,
// Fraunces available for editorial display headings. The wordmark keeps the font
// it has always rendered in (DM Sans), so the logo itself is unchanged.
// Jost is a variable font: one file covers 400–800 (listing weights trips a Turbopack font bug).
export const jost = Jost({ subsets: ['latin'], variable: '--font-jost', display: 'swap' })
export const fraunces = Fraunces({ subsets: ['latin'], weight: ['500', '600'], variable: '--font-fraunces', display: 'swap', preload: false })
export const wordmarkFont = DM_Sans({ subsets: ['latin'], weight: ['700'], variable: '--font-wordmark', display: 'swap' })

/** Class names that define the three font variables; put on the element that wraps a page. */
export const SITE_FONT_VARS = `${jost.variable} ${fraunces.variable} ${wordmarkFont.variable}`
