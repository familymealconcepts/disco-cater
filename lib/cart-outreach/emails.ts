// The two cart-abandonment emails (Strategy: Cart Abandonment, Peter 2026-12-22). Sent one at a
// time from a button in NM OS, from hello.discocater.com. Copy is Peter's to approve: change it only
// on his word.
//
// Never say or imply that a checkout problem was our fault: a card_token_error and the like are
// "unclear" until proven (Peter). The copy only offers help.
//
// No cart restore: the cart lived in the diner's browser, so the copy says items need adding again.
// The link keeps the page type the diner used (/order stays /order, /restaurants stays /restaurants)
// and carries ?date= so the date picker opens on their date (RestaurantClient presetOrderDate).
import { layout, button } from '../email/layout'
import { longDate } from '../promotions/diner-promotions'
import { formatOrderTime } from '../order-time'

const SITE_URL = 'https://www.discocater.com'

/** Mailing address for the footer (CAN-SPAM). Real sends are refused while it is null. */
export const OUTREACH_POSTAL_ADDRESS: string | null = null

export type OutreachKind = 'nudge' | 'free_delivery'

export interface OutreachEmailInput {
  firstName: string | null
  restaurantName: string
  restaurantSlug: string
  /** '1P' → /order/<slug>; anything else → /restaurants/<slug>. */
  route: string | null
  eventDate: string | null
  eventTime: string | null
  cutoffAt: Date | null
  timezone: string | null
  /** Free delivery only. */
  expiresOn?: string
  recipientEmail?: string
}

function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function restaurantLink(slug: string, route: string | null, eventDate: string | null): string {
  const base = route === '1P' ? '/order' : '/restaurants'
  const q = eventDate && /^\d{4}-\d{2}-\d{2}$/.test(eventDate) ? `?date=${eventDate}` : ''
  return `${SITE_URL}${base}/${encodeURIComponent(slug)}${q}`
}

/** "12:30 PM" from the picker's 'HH:MM'. */
export function clockLabel(hhmm: string | null): string | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? '')
  if (!m) return null
  const h = Number(m[1])
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}

export function outreachSubject(kind: OutreachKind, restaurantName: string): string {
  return kind === 'nudge'
    ? `Your order from ${restaurantName} isn't finished yet`
    : `Free delivery on your order from ${restaurantName}`
}

function footer(): string {
  return `<p style="margin:24px 0 0 0;color:#727272;font-size:12px;line-height:1.5;">You're receiving this because you started a catering order on Disco Cater. Prefer not to get emails like this? <a href="%unsubscribe_url%" style="color:#727272;">Unsubscribe</a>. Your order confirmations and receipts will still reach you.<br/>Disco Cater · ${esc(OUTREACH_POSTAL_ADDRESS ?? '[postal address]')}</p>`
}

export function renderOutreachEmail(kind: OutreachKind, p: OutreachEmailInput): { subject: string; html: string } {
  const subject = outreachSubject(kind, p.restaurantName)
  const r = esc(p.restaurantName)
  const when = p.eventDate
    ? ` for ${esc(longDate(p.eventDate))}${clockLabel(p.eventTime) ? ` at ${esc(clockLabel(p.eventTime))}` : ''}`
    : ''
  const cutoff = p.cutoffAt
    ? `<p style="margin:0 0 12px 0;">${r} takes orders for that date until <strong>${esc(formatOrderTime(p.cutoffAt.toISOString(), p.timezone))}</strong>.</p>`
    : ''
  const url = restaurantLink(p.restaurantSlug, p.route, p.eventDate)
  const hi = `<p style="margin:0 0 12px 0;">${p.firstName ? `Hi ${esc(p.firstName)},` : 'Hi,'}</p>`
  const help = `<p style="margin:0 0 12px 0;">Your cart wasn't saved, so you'll need to add your items again. If anything got in the way at checkout, just reply to this email and our team will help you place the order.</p>`
  const sign = `<p style="margin:0;">The Disco Cater team</p>`

  // The nudge is only the order they started, the restaurant, the date, the cutoff and a link back
  // (Peter 2026-12-22). It never mentions free delivery or any offer: that is the other button's job,
  // the escalation.
  const body = kind === 'nudge'
    ? `${hi}
<p style="margin:0 0 12px 0;">You started a catering order from <strong>${r}</strong>${when}, but it wasn't placed.</p>
${cutoff}
${button('Finish your order', url)}
${sign}`
    : `${hi}
<p style="margin:0 0 12px 0;">You started a catering order from <strong>${r}</strong>${when}. If you'd like to finish it, delivery is on us.</p>
<p style="margin:0 0 12px 0;">We've added <strong>free delivery</strong> to your account for your next delivery order from ${r}. It's already applied: sign in${p.recipientEmail ? ` as ${esc(p.recipientEmail)}` : ''} and the delivery fee comes off at checkout.</p>
${cutoff}
${button(`Order from ${p.restaurantName}`, url)}
<p style="margin:0 0 12px 0;color:#727272;font-size:13px;">Valid for one delivery order from ${r} until ${esc(longDate(p.expiresOn ?? ''))}.</p>
${help}
${sign}`
  return { subject, html: layout(body + footer(), { showFooter: false }) }
}
