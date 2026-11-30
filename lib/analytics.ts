// Thin wrapper around the GA4 gtag global. Same pattern as the inline helper
// in fullmap/page.tsx, but accepts numeric param values (subtotals, totals,
// counts) in addition to strings. No-ops when gtag isn't present (SSR, no GA).
//
// Every Disco event names Disco's own GA4 property (send_to). A restaurant's own Google tags can
// share the page on its ordering link (lib/restaurant-ad-tags.ts), and gtag sends an event with no
// send_to to EVERY configured ID, so without this Disco's funnel events would reach the
// restaurant's accounts too.
export const DISCO_GA4_ID = 'G-KQV7RLHXTH'

export function trackEvent(name: string, params?: Record<string, string | number>) {
  if (typeof window !== 'undefined' && (window as unknown as { gtag?: (...a: unknown[]) => void }).gtag) {
    (window as unknown as { gtag: (...a: unknown[]) => void }).gtag('event', name, { ...params, send_to: DISCO_GA4_ID })
  }
}
