// Disco Cater transactional email content.
//
// Each function mirrors a FamilyMeal FreeMarker template (see
// familymeal-java-backend/src/main/resources/mail/*.ftl) but:
//   - re-skins into the Disco Cater layout() shell,
//   - replaces "FamilyMeal" → "Disco Cater" and info@familymeal.com →
//     concierge@discocater.com,
//   - uses inline styles only and <hr> separators (no literal "----------"),
//   - never throws — every function returns { success: boolean }.
//
// Additive only: existing email code in become-a-partner / recurring-orders is
// untouched.

import { layout, button } from './layout'
import { INVITE_TOKEN_TTL_DAYS } from '../disco-restaurant-auth'
import { fulfillmentTag } from '../order/fulfillment-label'
import { sendEmail, type SendResult } from './send'
import { isThirdPartyFulfillment, isDeliveryFulfillment, customerFulfillmentLabel } from '../order/fulfillment-label'

// ── small helpers ────────────────────────────────────────────────────────────

const HR = '<hr style="border:none;border-top:1px solid #eee;margin:16px 0;"/>'

function escapeHtml(value: unknown): string {
  if (value == null) return ''
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function money(n: number): string {
  return (Number.isFinite(n) ? n : 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

// Mirrors the FM phone formatting: hyphenate a raw 10-digit number, otherwise
// leave as-is (already formatted, or an email-style contact).
function formatPhone(phone?: string): string {
  if (!phone) return ''
  if (!phone.includes('-') && !phone.includes('@') && phone.replace(/\D/g, '').length >= 10) {
    const d = phone
    return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`
  }
  return phone
}

// orderServiceLabel() was DELETED here — it was a third hand-rolled copy of the
// fulfillment-label rule, alongside the two DELIVERY_LABEL maps in the portal.
// `orderService` now arrives already labelled by lib/order/fulfillment-label.ts,
// so every template interpolates it directly. Do not reintroduce a local
// formatter: the whole point is that one module decides how this reads.

// ── shared param shapes ──────────────────────────────────────────────────────

export interface OrderAddOn {
  count: number
  name: string
  price: number
}

export interface OrderMealPackage {
  count: number
  name: string
  price: number
  comment?: string
  orderAddOns?: OrderAddOn[]
}

interface BaseOrderParams {
  firstName?: string
  lastName?: string
  userEmail?: string
  userPhoneNumber?: string
  dinerAddress?: string
  dinerAddress2?: string
  dinerDeliveryInstructions?: string
  // DISPLAY ONLY — already a human label ('Pickup' | 'Self-Delivery' |
  // 'Third-Party Delivery') from fulfillmentLabel(). Never branch on it; see
  // orderType below.
  orderService: string
  // The RAW order_type enum ('PICKUP' | 'DELIVERY'), carried alongside the label
  // purely so templates can branch on data instead of on presentation. Optional
  // because a couple of callers predate it; the predicates degrade to
  // deliveryType alone, which is the better discriminator anyway.
  orderType?: string
  orderDate: string
  orderTime: string
  orderReceived: string
  orderMealPackages: OrderMealPackage[]
  subtotal: number
  serviceCharge?: number
  serviceChargeDisplayName?: string
  // Separate taxes + fees (FM format). taxesAndFees is the legacy combined value,
  // still honored as a fallback when the split isn't provided. `null` means no
  // real breakdown exists (a bare order) — renders as "Unavailable", never a
  // guess (see renderTotals below and order-notifications.ts's own comment).
  taxes?: number | null
  fees?: number
  taxesAndFees?: number
  deliveryFee?: number
  tip?: number
  promo?: number
  refund?: number
  totalPrice: number
  orderNumber: number | string
  taxExemptId?: string
  taxExemptState?: string
  persons?: number
  companyName?: string
  // Order-level note (e.g. "Include utensils"). Rendered only when non-empty.
  note?: string
  deliveryTrackingUrl?: string
  businessName: string
  businessPhone?: string
  addressLine1?: string
}

export interface CustomerOrderConfirmationParams extends BaseOrderParams {
  to: string
  orderEditNotice?: string
  additionalInvoiceDue?: number
  /** Optional file attachments (e.g. the order PDF) forwarded to Mailgun. */
  attachments?: { filename: string; content: string | Uint8Array; contentType?: string }[]
}

export interface RestaurantOrderNotificationParams extends BaseOrderParams {
  orderEditNotice?: string
  additionalInvoiceDue?: number
  deliveryType?: string
  deliveryId?: string
  restaurantEmail: string
  /** Optional bcc — used to copy noreply@familymeal.com on native-checkout order
   *  confirmations without a separate send (see order-notifications.ts). */
  restaurantBcc?: string
  /** FM sourceoforder: "DISCO" → 3P (marketplace), "FAMILYMEAL" → 1P (direct). */
  sourceOfOrder?: string
  /** disco_orders.is_direct_entry — a restaurant staff member keyed this order
   *  in on a phone-in/walk-in customer's behalf (portal's own Create Order
   *  flow), as opposed to the customer's own checkout. A real, separate
   *  signal from sourceOfOrder — do not infer one from the other. */
  isDirectEntry?: boolean
  /** Optional file attachments (e.g. the order PDF) forwarded to Mailgun. */
  attachments?: { filename: string; content: string | Uint8Array; contentType?: string }[]
}

export type CustomerOrderReminderParams = BaseOrderParams & { to: string }

// ── shared render fragments ──────────────────────────────────────────────────

const cellLeft = 'style="padding:2px 8px 2px 0;word-wrap:break-word;max-width:360px;vertical-align:top;"'
// Fixed width + right-align so every dollar figure — item lines AND totals —
// sits flush against the SAME column edge. renderLineItems() and renderTotals()
// each render their own <table>, so without a shared fixed width the two
// tables auto-size their amount column independently (and, without
// text-align, an email client's default left-aligned <td> leaves the digits
// ragged on the right instead of the left).
const cellRight = 'style="padding:2px 0;white-space:nowrap;vertical-align:top;text-align:right;width:90px;"'

// Line-item table. ONE renderer for every order email that lists items
// (confirmation, reminders, receipts, "order updated"):
//
//   (qty) name ............................ $line total
//        Each includes:                  (only when qty > 1)
//        + 4 × Carne Asada ($16.00 each)
//
// The line total includes the options — (base + Σ option price × count) × qty —
// because an option's count is PER ITEM (lib/pricing/cart.ts; every native
// order's stored subtotal reconciles this way). This used to print each option
// as its own price × count with no × qty, so a second Burrito Box's options
// showed at half their value ($145 of $290 on #900000724).
function renderItemRows(items: Array<{ count: number; name: string; price: number; comment?: string | null; addOns?: { name: string; price: number; count: number }[] }>): string {
  if (!items || !items.length) return ''
  const muted = 'style="padding:0 8px 2px 0;word-wrap:break-word;max-width:360px;vertical-align:top;color:#666;font-size:13px;"'
  const rows = items.map(i => {
    const adds = (i.addOns || []).filter(a => a && a.name != null)
    const unit = (Number(i.price) || 0) + adds.reduce((t, a) => t + (Number(a.price) || 0) * (Number(a.count) || 0), 0)
    let html = `<tr><td ${cellLeft}>(${escapeHtml(i.count)}) ${escapeHtml(i.name)}</td><td ${cellRight}>${money(unit * (Number(i.count) || 0))}</td></tr>`
    if (adds.length && i.count > 1) html += `<tr><td ${muted}>&emsp;Each includes:</td><td></td></tr>`
    for (const a of adds) {
      html += `<tr><td ${muted}>&emsp;+ ${escapeHtml(a.count)} × ${escapeHtml(String(a.name).trim())}${Number(a.price) ? ` (${money(Number(a.price))} each)` : ''}</td><td></td></tr>`
    }
    if (i.comment) html += `<tr><td ${cellLeft}>&emsp;${escapeHtml(i.comment)}</td><td></td></tr>`
    return html
  }).join('')
  return `<table style="width:100%;border-collapse:collapse;margin:8px 0;">${rows}</table>`
}

function renderLineItems(packages: OrderMealPackage[]): string {
  return renderItemRows((packages || [])
    .filter(pkg => pkg.name != null && pkg.price != null && pkg.count != null)
    .map(pkg => ({
      count: pkg.count!, name: pkg.name!, price: pkg.price!, comment: pkg.comment,
      addOns: (pkg.orderAddOns || []).filter(a => a.name != null && a.price != null && a.count != null)
        .map(a => ({ name: a.name!, price: a.price!, count: a.count! })),
    })))
}

// Financial breakdown. Conditional rows mirror the FM templates (service charge
// and delivery fee only when non-zero; promo shown as a negative).
function renderTotals(p: BaseOrderParams): string {
  const row = (label: string, value: string, color?: string) =>
    `<tr><td style="padding:2px 8px 2px 0;word-wrap:break-word;max-width:360px;vertical-align:top;${color ? `color:${color};` : ''}">${label}</td><td style="padding:2px 0;white-space:nowrap;vertical-align:top;text-align:right;width:90px;${color ? `color:${color};` : ''}">&nbsp;${value}</td></tr>`
  const rows: string[] = []
  if (p.subtotal != null) rows.push(row('Subtotal:', money(p.subtotal)))
  if (p.serviceCharge != null && p.serviceCharge > 0)
    rows.push(row(`${escapeHtml(p.serviceChargeDisplayName || 'Service charge')}:`, money(p.serviceCharge)))
  // Prefer the separate Taxes / Fees split (FM format); fall back to the legacy
  // combined "Taxes & Fees" value when the split isn't supplied.
  if (p.taxes !== undefined || p.fees != null) {
    if (p.taxes === null) rows.push(row('Taxes:', 'Unavailable'))
    else if (p.taxes != null && p.taxes > 0) rows.push(row('Taxes:', money(p.taxes)))
    if (p.fees != null && p.fees > 0) rows.push(row('Fees:', money(p.fees)))
  } else if (p.taxesAndFees != null && p.taxesAndFees > 0) {
    rows.push(row('Taxes &amp; Fees:', money(p.taxesAndFees)))
  }
  if (p.deliveryFee != null && p.deliveryFee > 0) rows.push(row('Delivery Fee:', money(p.deliveryFee)))
  if (p.tip != null && p.tip > 0) rows.push(row('Tip:', money(p.tip)))
  if (p.promo != null && p.promo > 0) rows.push(row('Discount:', `-${money(p.promo)}`, '#1D9E75'))
  const refund = p.refund && p.refund > 0 ? p.refund : 0
  if (refund > 0) rows.push(row('Refund:', `-${money(refund)}`, '#d32f2f'))
  // When refunded, the bold Total is the net amount (charged − refund) so the
  // visible lines reconcile.
  const net = p.totalPrice - refund
  rows.push(row('<strong>Total:</strong>', `<strong>${money(net)}</strong>`))
  return `<table style="width:100%;border-collapse:collapse;margin:8px 0;">${rows.join('')}</table>`
}

// Customer contact block (name/email/phone + delivery address & instructions).
function renderCustomerBlock(p: BaseOrderParams): string {
  const lines: string[] = []
  const name = [p.firstName, p.lastName].filter(Boolean).map(escapeHtml).join(' ')
  if (name) lines.push(`<strong>${name}</strong>`)
  if (p.companyName) lines.push(escapeHtml(p.companyName))
  if (p.userEmail) lines.push(escapeHtml(p.userEmail))
  if (p.userPhoneNumber) lines.push(escapeHtml(p.userPhoneNumber))
  if (p.dinerAddress) lines.push(escapeHtml(p.dinerAddress))
  if (p.dinerAddress2) lines.push(escapeHtml(p.dinerAddress2))
  if (p.dinerDeliveryInstructions) lines.push(`Delivery Instructions: ${escapeHtml(p.dinerDeliveryInstructions)}`)
  return `<p style="margin:0;">${lines.join('<br/>')}</p>`
}

function anyQuestions(p: BaseOrderParams): string {
  const phone = formatPhone(p.businessPhone)
  return `<p style="margin-top:28px;">ANY QUESTIONS?<br/>${escapeHtml(p.businessName)}${phone ? ` - ${escapeHtml(phone)}` : ''}</p>`
}

// Order-level note block (e.g. "Include utensils"). Empty string when no note, so
// it can be interpolated inline in any email body without adding a blank row.
function renderNote(p: BaseOrderParams): string {
  if (!p.note || !String(p.note).trim()) return ''
  return `<p style="margin:0;"><strong>Order Notes:</strong> ${escapeHtml(p.note)}</p>${HR}`
}

// "Track your delivery here" — FamilyMeal's line (user-order-confirm.ftl), with Expedite's tracking page.
// Empty unless a link is passed, and callers pass one ONLY for third-party (Expedite) delivery orders
// (lib/order/delivery-tracking.ts), so pickup and self-delivery emails are unchanged.
function trackingLine(url: string | undefined, who: 'customer' | 'restaurant'): string {
  if (!url) return ''
  return `<p style="margin-top:20px;">${who === 'customer' ? 'Track your delivery' : 'Track this delivery'} <a href="${escapeHtml(url)}" style="color:#5B6FE8;">here</a>.</p>`
}

// ── 1. Customer order confirmation (user-order-confirm.ftl) ──────────────────

// Returns sendEmail's full SendResult, not just {success}: these two are the
// only sends whose outcome gets written to disco_order_events, and a recorded
// outcome without Mailgun's message id cannot be checked against Mailgun later
// — which is exactly the gap that made order 900000094's missing confirmations
// so hard to establish. Both already `return await sendEmail(...)`, so the id
// was present at runtime the whole time and only the type was hiding it.
export async function sendCustomerOrderConfirmation(
  params: CustomerOrderConfirmationParams,
): Promise<SendResult> {
  try {
    const p = params
    const phone = formatPhone(p.businessPhone)
    const customerName = [p.firstName, p.lastName].filter(Boolean).map(escapeHtml).join(' ')
    // The detailed subject (order number/total/date/time/customer name) belongs
    // on the RESTAURANT side, matching FM's own convention — see
    // sendRestaurantOrderNotification below. The diner gets the simpler
    // "New Disco Cater Order — {business} #{orderNumber}" form instead.

    const content = `
<p style="font-size:15px;font-weight:800;letter-spacing:.05em;margin:0 0 6px;">ORDER RECEIPT</p>
<p style="font-size:14px;line-height:1.5;margin:0 0 16px;">Thanks for your order${p.firstName ? `, ${escapeHtml(p.firstName)}` : ''}!${p.businessName ? ` Your order has been submitted to <strong>${escapeHtml(p.businessName)}</strong>.` : ''}</p>
${p.orderEditNotice ? `<p style="font-size:15px;line-height:1.5;margin-bottom:12px;">${escapeHtml(p.orderEditNotice)}</p>` : ''}
${p.additionalInvoiceDue != null ? `<p style="margin-bottom:12px;"><strong>Additional amount due (invoice):</strong> ${money(p.additionalInvoiceDue)}</p>` : ''}
<p style="margin:0;">
<strong>${escapeHtml(customerFulfillmentLabel(p.orderService))}</strong>: ${p.orderDate ? escapeHtml(p.orderDate) : ''}${p.orderTime ? ` at ${escapeHtml(p.orderTime)}` : ''}
${p.persons != null && p.persons > 0 ? `<br/>Headcount: <strong>${escapeHtml(p.persons)}</strong>` : ''}
</p>
${HR}
${renderCustomerBlock(p)}
${HR}
<p style="margin:0;">Order Received: ${escapeHtml(p.orderReceived)}</p>
${HR}
${renderNote(p)}${renderLineItems(p.orderMealPackages)}
${HR}
<p style="margin:0;"><strong>${escapeHtml(p.businessName)}</strong>${phone ? `<br/>${escapeHtml(phone)}` : ''}${p.addressLine1 ? `<br/>${escapeHtml(p.addressLine1)}` : ''}</p>
${HR}
${renderTotals(p)}
${HR}
<p style="margin:0;">Order ID: ${escapeHtml(p.orderNumber)}</p>
${p.taxExemptId ? `<p style="margin:8px 0 0 0;"><strong>Tax Exempt #: ${escapeHtml(p.taxExemptId)}</strong></p>` : ''}
${p.taxExemptState ? `<p style="margin:4px 0 0 0;"><strong>Tax Exempt State: ${escapeHtml(p.taxExemptState)}</strong></p>` : ''}
${trackingLine(p.deliveryTrackingUrl, 'customer')}
${anyQuestions(p)}
`
    return await sendEmail({ orderNumber: p.orderNumber,
      to: p.to,
      subject: `New Disco Cater Order — ${p.businessName} #${p.orderNumber}`,
      html: layout(content),
      ...(p.attachments && p.attachments.length ? { attachments: p.attachments } : {}),
    })
  } catch (err) {
    console.error('[email/notifications] sendCustomerOrderConfirmation failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── 2. Restaurant order notification (restaurant-order-confirm.ftl) ──────────

export async function sendRestaurantOrderNotification(
  params: RestaurantOrderNotificationParams,
): Promise<SendResult> {
  try {
    const p = params
    // Both predicates come from the shared module now. The hand-maintained
    // version here was wrong twice over: it omitted 'THIRD_PARTY_DELIVERY' (the
    // value Disco's own native dispatch writes — the ONLY case where we booked
    // the courier) and 'DOOR_DASH_DELIVERY', while including 'THIRD_PARTY',
    // which no row in production has ever held. And isDelivery was derived from
    // the orderService STRING, which now carries a human label — so left alone
    // it would have compared 'SELF-DELIVERY' against 'DELIVERY', silently
    // stopped matching, and dropped the delivery address off every
    // self-delivery restaurant email.
    const isThirdPartyDelivery = isThirdPartyFulfillment(p.deliveryType)
    const isDelivery = isDeliveryFulfillment(p.deliveryType, p.orderType)
    const storePhone = formatPhone(p.businessPhone)
    const customerName = [p.firstName, p.lastName].filter(Boolean).join(' ')
    // Detailed subject (order number/total/date/time/customer name) — the
    // format the diner used to get, moved here to match FM's own convention.
    // Location name leads: most clients truncate subjects around ~70 chars,
    // and this line runs longer than that, so the location — the one thing a
    // multi-location operator needs at a glance — has to come first or a
    // truncated inbox view would hide it entirely.
    const subjectTotal = money(p.totalPrice - (p.refund && p.refund > 0 ? p.refund : 0))
    const subject = `${p.businessName} — Order ${p.orderNumber} (${subjectTotal})${p.orderDate ? ` ${p.orderDate}` : ''}${p.orderTime ? `, ${p.orderTime}` : ''}${customerName ? ` for ${customerName}` : ''}`

    // Order timing block — Nash/Dlivrd show pickup + dropoff, otherwise order time.
    // Order Source helps the restaurant immediately see where the order came
    // from. Matches the admin list's own wording (getOrderSourceBadge) —
    // "Direct Entry" used to be hardcoded onto every non-DISCO order
    // regardless of is_direct_entry, which is a real, separate flag (a
    // restaurant staff member keyed the order in, not the customer). Only
    // append it when that's actually true.
    const sourceLabel =
      (p.sourceOfOrder === 'DISCO' ? '3P — Disco Cater Marketplace' : '1P') + (p.isDirectEntry ? ' — Direct Entry' : '')
    let timingHtml = ''
    // The SAME tag the Slack line uses — (P) / (SD) / (3D) — from the shared
    // mapping. This used to be a binary `isDelivery ? '(D)' : '(P)'`, which
    // collapsed self-delivery and third-party delivery into one code and printed
    // (D) beside an "Order Source: 1P" row, two unrelated facts a character apart.
    if (p.orderService) timingHtml += `Order Type: <strong>${escapeHtml(p.orderService)}</strong> ${fulfillmentTag(p.orderService)}<br/>`
    timingHtml += `Order Source: <strong>${sourceLabel}</strong><br/>`
    // DATE DOMINANT, TIME SECONDARY — the same hierarchy every screen now uses
    // (app/components/FulfillmentDateTime). Applied by hand here rather than shared,
    // because this is an HTML string for an email client and cannot mount React;
    // inline font-size on the <strong> is the one sizing mechanism that survives
    // Outlook and Gmail alike. Keep the two in step with the component if it changes.
    if (p.orderDate) timingHtml += `Order Date: <strong style="font-size:17px;">${escapeHtml(p.orderDate)}</strong><br/>`
    if (isThirdPartyDelivery) {
      if (p.orderTime) timingHtml += `Delivery Drop-off: <strong style="font-size:13px;">${escapeHtml(p.orderTime)}</strong><br/>`
    } else if (p.orderTime) {
      timingHtml += `Order Time: <strong style="font-size:13px;">${escapeHtml(p.orderTime)}</strong><br/>`
    }
    if (p.persons != null && p.persons > 0) timingHtml += `Headcount: <strong>${escapeHtml(p.persons)}</strong><br/>`

    const content = `
${p.orderEditNotice ? `<p style="font-size:15px;line-height:1.5;margin-bottom:12px;">${escapeHtml(p.orderEditNotice)}</p>` : ''}
${p.additionalInvoiceDue != null ? `<p style="margin-bottom:12px;"><strong>Additional amount due (invoice):</strong> ${money(p.additionalInvoiceDue)}</p>` : ''}
<p style="margin:0;">${timingHtml}</p>
${HR}
<p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:.08em;color:#9a9aa6;">STORE</p>
<p style="margin:0;"><strong>${escapeHtml(p.businessName)}</strong>${storePhone ? `<br/>${escapeHtml(storePhone)}` : ''}${p.addressLine1 ? `<br/>${escapeHtml(p.addressLine1)}` : ''}</p>
${HR}
<p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:.08em;color:#9a9aa6;">CUSTOMER</p>
${renderCustomerBlock(p)}
${HR}
<p style="margin:0;">Order Received: ${escapeHtml(p.orderReceived)}</p>
${HR}
${renderNote(p)}${renderLineItems(p.orderMealPackages)}
${HR}
${renderTotals(p)}
${HR}
<p style="margin:0;">Order ID: ${escapeHtml(p.orderNumber)}</p>
${p.taxExemptId ? `<p style="margin:8px 0 0 0;"><strong>Tax Exempt #: ${escapeHtml(p.taxExemptId)}</strong></p>` : ''}
${p.taxExemptState ? `<p style="margin:4px 0 0 0;"><strong>Tax Exempt State: ${escapeHtml(p.taxExemptState)}</strong></p>` : ''}
${p.deliveryId ? `<p style="margin-top:20px;">Delivery Id: ${escapeHtml(p.deliveryId)}</p>` : ''}
${trackingLine(p.deliveryTrackingUrl, 'restaurant')}
`
    return await sendEmail({ orderNumber: p.orderNumber,
      to: p.restaurantEmail,
      bcc: p.restaurantBcc,
      subject,
      html: layout(content),
      attachments: p.attachments,
    })
  } catch (err) {
    console.error('[email/notifications] sendRestaurantOrderNotification failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── 3. Customer order reminder (user-reminder-about-order.ftl) ───────────────

export async function sendCustomerOrderReminder(
  params: CustomerOrderReminderParams,
): Promise<{ success: boolean }> {
  try {
    const p = params
    const phone = formatPhone(p.businessPhone)
    const name = [p.firstName, p.lastName].filter(Boolean).map(escapeHtml).join(' ')

    const content = `
<p style="margin:0;"><strong>${name ? `${name}, ` : ''}your order ${escapeHtml(p.orderNumber)} will be ready on:</strong></p>
${HR}
<p style="margin:0;">
${p.orderService ? `Order type: ${escapeHtml(customerFulfillmentLabel(p.orderService))}<br/>` : ''}
${p.orderDate ? `Order date: ${escapeHtml(p.orderDate)}<br/>` : ''}
${p.orderTime ? `Order time: ${escapeHtml(p.orderTime)}<br/>` : ''}
</p>
${HR}
${renderNote(p)}${renderLineItems(p.orderMealPackages)}
${HR}
<p style="margin:0;"><strong>${escapeHtml(p.businessName)}</strong>${phone ? `<br/>${escapeHtml(phone)}` : ''}${p.addressLine1 ? `<br/>${escapeHtml(p.addressLine1)}` : ''}</p>
${HR}
${renderTotals(p)}
${HR}
<p style="margin:0;">Order ID: ${escapeHtml(p.orderNumber)}</p>
${trackingLine(p.deliveryTrackingUrl, 'customer')}
${anyQuestions(p)}
`
    return await sendEmail({ orderNumber: p.orderNumber,
      to: p.to,
      // FM's shape, but with FM's courier disclosure removed: FM sends
      // "Your THIRD-PARTY DELIVERY Order", which tells a diner who booked the
      // driver rather than anything they can act on. customerFulfillmentLabel
      // collapses both delivery flavours to "Delivery"; the restaurant's own
      // reminder below still carries the operational label.
      subject: `REMINDER: Your ${customerFulfillmentLabel(p.orderService)} Order will be ready on ${p.orderDate} at ${p.orderTime} for ${[p.firstName, p.lastName].filter(Boolean).join(' ')}`.trim(),
      html: layout(content),
    })
  } catch (err) {
    console.error('[email/notifications] sendCustomerOrderReminder failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── 3b. Restaurant/admin order reminder (24h before pickup) ──────────────────
// Sent to the restaurant notification-email list by the hourly order-reminders
// cron's second pass. Subject mirrors FM's admin reminder
// (EmailNotificationServiceImpl:2225 — "REMINDER: Upcoming Order(in 24 hours) …"; Disco adds the missing space before the parenthesis);
// body reuses the confirmation fragments (customer contact + line items + totals).

export type RestaurantOrderReminderParams = BaseOrderParams & { to: string }

export async function sendRestaurantOrderReminder(
  params: RestaurantOrderReminderParams,
): Promise<{ success: boolean }> {
  try {
    const p = params
    const customerName = [p.firstName, p.lastName].filter(Boolean).join(' ')
    const content = `
<p style="margin:0;"><strong>Upcoming order in 24 hours</strong></p>
${HR}
<p style="margin:0;">
Order ${escapeHtml(p.orderNumber)}<br/>
${p.orderService ? `Order type: ${escapeHtml(p.orderService)}<br/>` : ''}
${p.orderDate ? `Order date: ${escapeHtml(p.orderDate)}<br/>` : ''}
${p.orderTime ? `Order time: ${escapeHtml(p.orderTime)}` : ''}
</p>
${HR}
${renderCustomerBlock(p)}
${HR}
${renderNote(p)}${renderLineItems(p.orderMealPackages)}
${HR}
${renderTotals(p)}
${HR}
<p style="margin:0;"><strong>${escapeHtml(p.businessName)}</strong></p>
${trackingLine(p.deliveryTrackingUrl, 'restaurant')}
`
    return await sendEmail({ orderNumber: p.orderNumber,
      to: p.to,
      subject: `REMINDER: Upcoming Order (in 24 hours) ${p.orderNumber} (${money(p.totalPrice)}) ${p.orderDate}, ${p.orderTime} for ${customerName}`.trim(),
      html: layout(content),
    })
  } catch (err) {
    console.error('[email/notifications] sendRestaurantOrderReminder failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── 4. Customer order cancellation (order-cancellation-notification.ftl) ─────

export interface CustomerOrderCancellationParams {
  to: string
  firstName?: string
  lastName?: string
  businessName: string
  businessPhone?: string
  orderNumber?: string | number
  /**
   * TRUE when a SUCCEEDED payment still stands against this order.
   *
   * CANCELLING DOES NOT REFUND — that is a deliberate product decision, and this
   * email must not undo it in words. It may never say "you have been refunded"
   * or "your refund is on its way", because at the moment it is sent no money
   * has moved and it may never move. What it can honestly say is that the
   * restaurant will be in touch about the charge, which is true and is the
   * customer's actual next step.
   *
   * Pass false and the money line is omitted entirely — correct for an order
   * that was never charged, where mentioning a refund would only confuse.
   */
  wasCharged?: boolean
  /** This refund's currency amount, only when something HAS already been returned. */
  refundedAmount?: number
  /**
   * The restaurant's notification recipients (resolveRestaurantNotificationEmails,
   * the same list its new-order notices go to). Each gets the identical email as
   * its own message, sent alongside the customer's. The customer's send keeps its
   * BCCs; the copies carry none, and any address that already receives the
   * customer's message (the customer, or a BCC) is skipped, so nobody gets it twice.
   */
  restaurantRecipients?: string[]
}

const CANCELLATION_SUBJECT = 'Your Disco Cater order has been canceled'
const STANDING_COPY_ADDRESSES = ['kealoha@discocater.com', 'noreply@familymeal.com']

/** The restaurant addresses still to send to: de-duplicated, lowercased, and
 *  without the customer or anyone already copied on the customer's message. */
export function restaurantCopyRecipients(customerEmail: string, restaurantRecipients: string[] | undefined): string[] {
  const already = new Set([customerEmail.trim().toLowerCase(), ...STANDING_COPY_ADDRESSES])
  const out: string[] = []
  for (const raw of restaurantRecipients || []) {
    const e = String(raw || '').trim().toLowerCase()
    if (!e || already.has(e)) continue
    already.add(e)
    out.push(e)
  }
  return out
}

export async function sendCustomerOrderCancellation(
  params: CustomerOrderCancellationParams,
): Promise<{ success: boolean }> {
  try {
    const p = params
    const phone = formatPhone(p.businessPhone)
    const name = [p.firstName, p.lastName].filter(Boolean).map(escapeHtml).join(' ')
    const orderLine = p.orderNumber != null && String(p.orderNumber).trim() !== ''
      ? ` (order #${escapeHtml(p.orderNumber)})`
      : ''

    // A refund that HAS been issued is still stated, because it is the one thing
    // the customer needs from this email and promising it when it has not
    // happened is the only thing this email must never do.
    //
    // p.wasCharged is deliberately NO LONGER RENDERED (2026-09-12). It used to
    // add "Your card was charged for this order…"; that paragraph was removed by
    // product decision. The flag is still computed and passed by
    // lib/order/cancellation-email.ts and is left in place so restoring the
    // sentence is a one-line change, but nothing prints it today.
    let moneyLine = ''
    if (p.refundedAmount != null && p.refundedAmount > 0.005) {
      moneyLine = `<p>A refund of <strong>${money(p.refundedAmount)}</strong> has been issued to the card you paid with. It usually appears on your statement within 5–10 business days, depending on your bank.</p>`
    }

    const content = `
<p>${name ? `${name},` : 'Hi,'}</p>
<p>Your order${orderLine} with ${escapeHtml(p.businessName)} has been canceled.</p>
${moneyLine}
<p>Please reach out if you have any questions.</p>
<p style="margin-top:28px;">${escapeHtml(p.businessName)}${phone ? ` - ${escapeHtml(phone)}` : ''}</p>
`
    const html = layout(content)
    const copies = restaurantCopyRecipients(p.to, p.restaurantRecipients)
    const [customer, ...restaurant] = await Promise.all([
      sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: CANCELLATION_SUBJECT, html }),
      ...copies.map(to => sendEmail({
        orderNumber: p.orderNumber, to, subject: CANCELLATION_SUBJECT, html,
        skipStandingBcc: true, skipOrdersBcc: true,
      }).catch(err => ({ success: false, error: err instanceof Error ? err.message : String(err) }))),
    ])
    restaurant.forEach((r, i) => {
      if (!r.success) console.error('[email/notifications] cancellation copy to restaurant failed:', p.orderNumber, copies[i], r.error ?? '')
    })
    // The result is the customer's send, as before: a restaurant copy failing is logged,
    // never reported as the customer's email failing.
    return { success: customer.success }
  } catch (err) {
    console.error('[email/notifications] sendCustomerOrderCancellation failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── 5. Password reset (forgot-password.ftl) ──────────────────────────────────

export async function sendCustomerPasswordReset(params: {
  to: string
  firstName?: string
  password: string
  redirectUrl: string
}): Promise<{ success: boolean }> {
  try {
    const { password, redirectUrl } = params
    const content = `
<p>You're receiving this email because you requested a password reset for your Disco Cater account.</p>
<p>Please use <strong>${escapeHtml(password)}</strong> as your temporary password and click <a href="${escapeHtml(redirectUrl)}" style="color:#5B6FE8;">here</a> to reset your password.</p>
${button('Reset password', redirectUrl)}
<p>Thanks,<br/>The Disco Cater Team</p>
`
    return await sendEmail({
      to: params.to,
      subject: 'Reset your Disco Cater password',
      html: layout(content),
    })
  } catch (err) {
    console.error('[email/notifications] sendCustomerPasswordReset failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

/**
 * Diner password reset — TOKEN link.
 *
 * Separate from sendCustomerPasswordReset above, which is not a substitute: that
 * one is built for FM's temporary-password model (it emails a plaintext temp
 * password and asks the diner to type it in). This flow issues a one-time token
 * instead, so there is no temporary credential to email at all.
 *
 * Separate from sendPasswordReset (restaurant staff) too, which addresses the
 * reader as an operator — "your {restaurant} account" — and points at the
 * staff set-password page. Same layout(), so the logo image on white and the
 * button styling are shared with every other transactional email.
 */
export async function sendCustomerPasswordResetLink(params: {
  to: string
  firstName?: string
  resetUrl: string
}): Promise<{ success: boolean }> {
  try {
    const content = `
<p>Hi ${escapeHtml((params.firstName || '').trim() || 'there')},</p>
<p>We received a request to reset the password for your Disco Cater account. Click below to choose a new one.</p>
${button('Reset your password', params.resetUrl)}
<p style="color:#888;font-size:13px;">This link expires in 1 hour. If you didn't request this, you can safely ignore this email — your password won't change. Questions? <a href="mailto:concierge@discocater.com" style="color:#5B6FE8;">concierge@discocater.com</a>.</p>
<p>Thanks,<br/>The Disco Cater Team</p>
`
    return await sendEmail({
      to: params.to,
      subject: 'Reset your Disco Cater password',
      html: layout(content),
    })
  } catch (err) {
    console.error('[email/notifications] sendCustomerPasswordResetLink failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── 6. Welcome (user-registered-notification.ftl) ────────────────────────────

export async function sendCustomerWelcome(params: {
  to: string
  firstName: string
}): Promise<{ success: boolean }> {
  try {
    const content = `
<p>Welcome, ${escapeHtml(params.firstName)}!</p>
<p>You're all set to start using Disco Cater to place catering orders.</p>
<p>If you didn't register for a Disco Cater account, please ignore this email or contact us at <a href="mailto:concierge@discocater.com" style="color:#5B6FE8;">concierge@discocater.com</a>.</p>
<p>Thanks,<br/>The Disco Cater Team</p>
`
    return await sendEmail({
      to: params.to,
      subject: 'Welcome to Disco Cater!',
      html: layout(content),
    })
  } catch (err) {
    console.error('[email/notifications] sendCustomerWelcome failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── Team member invite (Sub System Admin added by a Primary System Admin) ────

export async function sendTeamMemberInvite(params: {
  to: string
  firstName?: string
  inviteUrl: string
  restaurantName?: string
  inviterName?: string
}): Promise<{ success: boolean }> {
  try {
    // DELIBERATELY IMPERSONAL, AND DELIBERATELY LOCATION-AGNOSTIC.
    //
    // It used to open "Hi <first name>," and name the inviter. Both are gone: it
    // addresses nobody by name and names nobody else.
    //
    // It also used to say "invited you to manage <Restaurant>" — wrong for a
    // system admin, who is routinely invited to manage SEVERAL locations at
    // once. Naming one of them is misleading about the scope of the access
    // they are being given. The body now names no restaurant at all and lets
    // the portal show them what they actually have.
    //
    // `firstName`, `inviterName` and `restaurantName` are all still accepted so
    // the six callers need no change, and all three are now intentionally
    // unused — neither the subject nor the body names anyone or anything.
    const content = `
<p>Hello,</p>
<p>You've been invited to Disco Cater. Click below to set your password, then sign in to manage your locations.</p>
${button('Set your password', params.inviteUrl)}
<p style="color:#888;font-size:13px;">This link expires in ${INVITE_TOKEN_TTL_DAYS} days. If you weren't expecting this, please contact us at <a href="mailto:concierge@discocater.com" style="color:#5B6FE8;">concierge@discocater.com</a>.</p>
<p>Thanks,<br/>The Disco Cater Team</p>
`
    return await sendEmail({
      to: params.to,
      // Deliberately does NOT name a restaurant. A system admin is routinely
      // invited to several locations at once, so naming one misstates the scope
      // of the access — the same reason the body stopped naming one. Leads with
      // the single action this email exists for.
      subject: 'Set up your Disco Cater account',
      html: layout(content),
      // By design: this is the concierge conversion/invite email, so replies
      // go to concierge@discocater.com, not the platform-wide Kealoha default.
      replyTo: 'concierge@discocater.com',
    })
  } catch (err) {
    console.error('[email/notifications] sendTeamMemberInvite failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── 6b. Password reset (Disco-native restaurant accounts) ────────────────────
// Same layout/button/sending pattern as the team invite, with reset wording.
export async function sendPasswordReset(params: {
  to: string
  firstName?: string
  resetUrl: string
  restaurantName?: string
}): Promise<{ success: boolean }> {
  try {
    const restaurant = params.restaurantName || 'Disco Cater'
    // Impersonal by design, matching the invite above — no greeting by name.
    // `firstName` stays on the params for callers and is intentionally unused.
    const content = `
<p>Hello,</p>
<p>We received a request to reset the password for the ${escapeHtml(restaurant)} account on Disco Cater. Click below to choose a new password.</p>
${button('Reset your password', params.resetUrl)}
<p style="color:#888;font-size:13px;">This link expires in 1 hour. If you didn't request this, you can safely ignore this email — your password won't change. Questions? <a href="mailto:concierge@discocater.com" style="color:#5B6FE8;">concierge@discocater.com</a>.</p>
<p>Thanks,<br/>The Disco Cater Team</p>
`
    return await sendEmail({
      to: params.to,
      subject: 'Reset your Disco Cater password',
      html: layout(content),
    })
  } catch (err) {
    console.error('[email/notifications] sendPasswordReset failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── 7. Refund notification (no direct FM analog; simple message) ─────────────

/**
 * FULL and PARTIAL refunds read very differently to the person receiving them.
 *
 * Until now both sent the same sentence — "A refund of $40 has been processed" —
 * which on a $300 order reads as complete and produces a "where is the rest of
 * my money" reply. A partial refund is MORE confusing than a full one, not less.
 *
 * `isPartial` is derived from the route's own newStatus ('PARTIAL_REFUND' vs
 * 'REFUND'), which is computed from the money, so the two can never disagree.
 *
 * `orderProceeding` is DELIBERATELY OPTIONAL AND TRI-STATE. A partial refund
 * usually means the order is still going ahead, but it does NOT always: a
 * cancelled or voided order stays refundable in the portal (that is intentional
 * — see the cancel/refund work), so a restaurant can cancel first and refund
 * part of the money afterwards. The caller decides by reading the order's status
 * BEFORE the refund overwrites it. Pass undefined when it genuinely isn't known
 * and the email simply says nothing about it — silence beats a confident wrong
 * answer about whether someone's catering is still coming.
 */
export async function sendCustomerRefundNotification(params: {
  to: string
  firstName: string
  lastName?: string
  orderNumber: string | number
  refundAmount: number
  businessName: string
  /** Whole-order total, for the partial variant's context line. */
  orderTotal?: number
  /** Cumulative refunded to date INCLUDING this refund. */
  totalRefunded?: number
  isPartial?: boolean
  /** true = still going ahead, false = cancelled/voided, undefined = don't say. */
  orderProceeding?: boolean
}): Promise<{ success: boolean }> {
  try {
    const { firstName, orderNumber, refundAmount, businessName, orderTotal, totalRefunded, isPartial } = params
    const greeting = firstName ? `Hi ${escapeHtml(firstName)},` : 'Hi,'

    let lead: string
    let context = ''
    if (isPartial) {
      lead = `<p>A partial refund of <strong>${money(refundAmount)}</strong> has been issued for order #${escapeHtml(orderNumber)}.</p>`
      // Only state figures that were actually passed. A context line assembled
      // from defaults would be worse than none.
      if (orderTotal != null && totalRefunded != null) {
        const outstanding = Math.max(0, Math.round((orderTotal - totalRefunded) * 100) / 100)
        context = `<p>Your order total was ${money(orderTotal)}. ${money(totalRefunded)} has been refunded so far, leaving ${money(outstanding)} charged.</p>`
      }
      if (params.orderProceeding === true) {
        context += `<p><strong>Your order is still going ahead</strong> as scheduled — this refund is an adjustment, not a cancellation.</p>`
      } else if (params.orderProceeding === false) {
        context += `<p>This order has been canceled. ${escapeHtml(businessName)} will be in touch if anything further is owed.</p>`
      }
    } else {
      lead = `<p>Your order #${escapeHtml(orderNumber)} has been refunded in full — <strong>${money(refundAmount)}</strong>.</p>`
    }

    const content = `
<p>${greeting}</p>
${lead}
${context}
<p>Please allow a few days for the credit to reach your account, depending on your bank.</p>
<p>Questions? Contact ${escapeHtml(businessName)} or <a href="mailto:concierge@discocater.com" style="color:#5B6FE8;">concierge@discocater.com</a>.</p>
<p>Thanks,<br/>The Disco Cater Team</p>
`
    return await sendEmail({ orderNumber: params.orderNumber,
      to: params.to,
      // A partial refund gets its own subject too — the inbox line is the part a
      // customer reads first, and "Refund processed" on a partial reads as done.
      subject: isPartial
        ? 'Partial refund issued for your Disco Cater order'
        : 'Refund processed for your Disco Cater order',
      html: layout(content),
    })
  } catch (err) {
    console.error('[email/notifications] sendCustomerRefundNotification failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── Order editing (Disco-native edit flow) ───────────────────────────────────

/** One edited line. `price` is the BASE unit price; `addOns[].count` is per
 *  unit of the item (lineTotal = (price + Σ add-on price × count) × count). */
export interface EditItem {
  count: number; name: string; price: number; comment?: string
  addOns?: { name: string; price: number; count: number }[]
}

// An edit's new item list — the same rows as every other order email.
function renderEditItems(items: EditItem[]): string {
  return renderItemRows(items || [])
}

/** What actually happened to the money on an edit (the edit route's paymentAction/paymentStatus). */
export interface EditPaymentOutcome { action: string; status: string }

// One-line payment summary for an edit. Says "refunded" / "charged" ONLY when
// that payment succeeded: it used to read the delta alone, so #900000663's
// customer was told "$40.28 refunded" beside a "Payment required" email (the
// unpaid invoice was reissued — nothing was refunded), and a failed refund
// was reported as done. Without an outcome (older callers) it states the
// change in the total, never a payment.
function paymentSummary(delta: number, outcome?: EditPaymentOutcome): string {
  const amt = money(Math.abs(delta))
  if (Math.abs(delta) < 0.005) return 'No change to your total.'
  const a = outcome?.action, st = outcome?.status
  if (delta > 0) {
    if (a === 'charge' && st === 'succeeded') return `<strong>${amt} charged</strong> for the difference.`
    if (st === 'invoiced' || st === 'pending') return `Your total went up by <strong>${amt}</strong>; an invoice for the difference has been sent.`
    return `Your total went up by <strong>${amt}</strong>.`
  }
  if (a === 'refund' && st === 'refunded') return `<strong>${amt} refunded</strong> for the difference.`
  if (a === 'void-reissue') return `Your total went down by <strong>${amt}</strong>; your invoice has been replaced with one for the new total.`
  return `Your total went down by <strong>${amt}</strong>.`
}

// A delivery order's time is the drop-off, not a pickup — this read "New
// pickup:" on every edit, delivery or not (#900000724).
function dateTimeLine(orderDate?: string, orderTime?: string, orderType?: string | null): string {
  if (!orderDate && !orderTime) return ''
  const t = String(orderType || '').toUpperCase()
  const label = t === 'DELIVERY' ? 'New delivery' : t === 'PICKUP' ? 'New pickup' : 'New date and time'
  const when = `${escapeHtml(orderDate || '')}${orderTime ? ` at ${escapeHtml(orderTime)}` : ''}`
  return `<p style="margin:0;"><strong>${label}:</strong> ${when}${t === 'DELIVERY' && orderTime ? ' (drop-off)' : ''}</p>`
}

// Order transferred between locations — ONE email per recipient. A chain's
// locations often share recipients, and #900000724's inboxes got both "You no
// longer need to prepare it" and "assigned to your location" with no location,
// date or items named. `role` says which side this recipient is on; 'both'
// means it is on both lists and gets the one combined message.
export async function sendOrderTransferredNotice(params: {
  to: string; orderNumber: string | number; fromName: string; toName: string
  role: 'from' | 'to' | 'both'
  orderDate?: string; orderTime?: string; orderType?: string | null; items: EditItem[]
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const what = String(p.orderType || '').toUpperCase() === 'DELIVERY' ? 'Delivery' : String(p.orderType || '').toUpperCase() === 'PICKUP' ? 'Pickup' : 'Date and time'
    const lead = p.role === 'from'
      ? `Order <strong>#${escapeHtml(p.orderNumber)}</strong> has moved from <strong>${escapeHtml(p.fromName)}</strong> to <strong>${escapeHtml(p.toName)}</strong>. ${escapeHtml(p.fromName)} no longer needs to prepare it.`
      : p.role === 'to'
        ? `Order <strong>#${escapeHtml(p.orderNumber)}</strong> has moved from <strong>${escapeHtml(p.fromName)}</strong> to <strong>${escapeHtml(p.toName)}</strong>. Please prepare it at ${escapeHtml(p.toName)} as scheduled.`
        : `Order <strong>#${escapeHtml(p.orderNumber)}</strong> has moved from <strong>${escapeHtml(p.fromName)}</strong> to <strong>${escapeHtml(p.toName)}</strong>. ${escapeHtml(p.toName)} prepares it now; ${escapeHtml(p.fromName)} no longer needs to.`
    const content = `
<p style="margin:0 0 12px 0;">${lead}</p>
${p.orderDate ? `<p style="margin:0;"><strong>${what}:</strong> ${escapeHtml(p.orderDate)}${p.orderTime ? ` at ${escapeHtml(p.orderTime)}` : ''}</p>` : ''}
${HR}
${renderItemRows(p.items || [])}
`
    return await sendEmail({
      orderNumber: p.orderNumber, to: p.to,
      subject: `Order #${p.orderNumber} moved from ${p.fromName} to ${p.toName} | Disco Cater`,
      html: layout(content),
    })
  } catch (err) {
    console.error('[email/notifications] sendOrderTransferredNotice failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// 1. order-updated (customer)
export async function sendOrderUpdated(params: {
  to: string; firstName?: string; orderNumber: string | number; businessName: string
  orderDate?: string; orderTime?: string; orderType?: string | null; items: EditItem[]; newTotal: number; delta: number
  paymentOutcome?: EditPaymentOutcome
  deliveryTrackingUrl?: string
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">${p.firstName ? `Hi ${escapeHtml(p.firstName)},` : 'Hi,'}</p>
<p style="margin:0 0 12px 0;">Your order <strong>#${escapeHtml(p.orderNumber)}</strong> with ${escapeHtml(p.businessName)} has been updated.</p>
${dateTimeLine(p.orderDate, p.orderTime, p.orderType)}
${HR}
${renderEditItems(p.items)}
${HR}
<p style="margin:0;"><strong>New total: ${money(p.newTotal)}</strong></p>
<p style="margin:6px 0 0 0;">${paymentSummary(p.delta, p.paymentOutcome)}</p>
${trackingLine(p.deliveryTrackingUrl, 'customer')}
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: 'Your order has been updated | Disco Cater', html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendOrderUpdated failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// 2. order-edit-payment-required (customer)
export async function sendOrderEditPaymentRequired(params: {
  to: string; firstName?: string; orderNumber: string | number; businessName: string
  amountDue: number; invoiceUrl?: string
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">${p.firstName ? `Hi ${escapeHtml(p.firstName)},` : 'Hi,'}</p>
<p style="margin:0 0 12px 0;">Your update to order <strong>#${escapeHtml(p.orderNumber)}</strong> with ${escapeHtml(p.businessName)} needs a payment of <strong>${money(p.amountDue)}</strong> to be confirmed.</p>
<p style="margin:0;">Please pay the invoice below — your order changes are saved and will be confirmed as soon as payment is received.</p>
${p.invoiceUrl ? button('Pay invoice', p.invoiceUrl) : ''}
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: 'Payment required for your order update | Disco Cater', html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendOrderEditPaymentRequired failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// 3. order-edit-payment-confirmed (customer)
// Invoice reminder (customer) — 2 days after a native invoice order was placed
// and still unpaid. Sent by cron/order-reminders PASS 3, which re-checks Stripe
// immediately before calling this, so a paid or voided invoice never reaches here.
export async function sendCustomerInvoiceReminder(params: {
  to: string; firstName?: string; orderNumber: string | number; businessName: string
  amountDue: number; orderDate?: string; invoiceUrl?: string
  deliveryTrackingUrl?: string
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">${p.firstName ? `Hi ${escapeHtml(p.firstName)},` : 'Hi,'}</p>
<p style="margin:0 0 12px 0;">This is a reminder that your order <strong>#${escapeHtml(p.orderNumber)}</strong> with ${escapeHtml(p.businessName)}${p.orderDate ? ` for ${escapeHtml(p.orderDate)}` : ''} is still awaiting payment of <strong>${money(p.amountDue)}</strong>.</p>
<p style="margin:0;">Please pay the invoice below so ${escapeHtml(p.businessName)} can confirm your order.</p>
${p.invoiceUrl ? button('Pay invoice', p.invoiceUrl) : ''}
${trackingLine(p.deliveryTrackingUrl, 'customer')}
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: `Reminder: payment due for order #${p.orderNumber} | Disco Cater`, html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendCustomerInvoiceReminder failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

export async function sendOrderEditPaymentConfirmed(params: {
  to: string; firstName?: string; orderNumber: string | number; businessName: string
  orderDate?: string; orderTime?: string; orderType?: string | null; items?: EditItem[]; newTotal?: number
  deliveryTrackingUrl?: string
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">${p.firstName ? `Hi ${escapeHtml(p.firstName)},` : 'Hi,'}</p>
<p style="margin:0 0 12px 0;">Payment received — your update to order <strong>#${escapeHtml(p.orderNumber)}</strong> with ${escapeHtml(p.businessName)} is now confirmed.</p>
${dateTimeLine(p.orderDate, p.orderTime, p.orderType)}
${p.items && p.items.length ? `${HR}${renderEditItems(p.items)}` : ''}
${p.newTotal != null ? `${HR}<p style="margin:0;"><strong>Total: ${money(p.newTotal)}</strong></p>` : ''}
${trackingLine(p.deliveryTrackingUrl, 'customer')}
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: 'Order update confirmed | Disco Cater', html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendOrderEditPaymentConfirmed failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// 4. order-edit-refund-issued (customer)
export async function sendOrderEditRefundIssued(params: {
  to: string; firstName?: string; orderNumber: string | number; businessName: string; refundAmount: number
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">${p.firstName ? `Hi ${escapeHtml(p.firstName)},` : 'Hi,'}</p>
<p style="margin:0 0 12px 0;">A refund of <strong>${money(p.refundAmount)}</strong> has been issued for your update to order <strong>#${escapeHtml(p.orderNumber)}</strong> with ${escapeHtml(p.businessName)}.</p>
<p style="margin:0;">Please allow 5–10 business days for the credit to appear on your statement.</p>
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: 'Refund issued for your order | Disco Cater', html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendOrderEditRefundIssued failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// 5. order-edit-payment-failed (customer)
export async function sendOrderEditPaymentFailed(params: {
  to: string; firstName?: string; orderNumber: string | number; businessName: string
  amountDue: number; updatePaymentUrl?: string
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">${p.firstName ? `Hi ${escapeHtml(p.firstName)},` : 'Hi,'}</p>
<p style="margin:0 0 12px 0;">We couldn't collect the <strong>${money(p.amountDue)}</strong> due for your update to order <strong>#${escapeHtml(p.orderNumber)}</strong> with ${escapeHtml(p.businessName)}.</p>
<p style="margin:0;">Please update your payment method to confirm the change.</p>
${p.updatePaymentUrl ? button('Update payment method', p.updatePaymentUrl) : ''}
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: 'Action required: payment failed for order update | Disco Cater', html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendOrderEditPaymentFailed failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// 6. order-updated-restaurant
export async function sendOrderUpdatedRestaurant(params: {
  to: string; orderNumber: string | number; businessName: string
  orderDate?: string; orderTime?: string; orderType?: string | null; items: EditItem[]; newTotal: number; delta: number; changeSummary?: string
  paymentOutcome?: EditPaymentOutcome
  attachments?: { filename: string; content: string | Uint8Array; contentType?: string }[]
  deliveryTrackingUrl?: string
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">Order <strong>#${escapeHtml(p.orderNumber)}</strong> has been updated.</p>
${p.changeSummary ? `<p style="margin:0 0 12px 0;">${escapeHtml(p.changeSummary)}</p>` : ''}
${dateTimeLine(p.orderDate, p.orderTime, p.orderType)}
${HR}
${renderEditItems(p.items)}
${HR}
<p style="margin:0;"><strong>New total: ${money(p.newTotal)}</strong></p>
<p style="margin:6px 0 0 0;">${paymentSummary(p.delta, p.paymentOutcome)}</p>
${trackingLine(p.deliveryTrackingUrl, 'restaurant')}
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: `Order #${p.orderNumber} has been updated | Disco Cater`, html: layout(content), attachments: p.attachments })
  } catch (err) {
    console.error('[email/notifications] sendOrderUpdatedRestaurant failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// 7. order-edit-pending-restaurant
export async function sendOrderEditPendingRestaurant(params: {
  to: string; orderNumber: string | number; businessName: string; amountDue: number
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">An edit to order <strong>#${escapeHtml(p.orderNumber)}</strong> is pending customer payment.</p>
<p style="margin:0;">The customer has been sent an invoice for <strong>${money(p.amountDue)}</strong>. The order will be confirmed automatically once they pay — no action is needed on your end.</p>
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: `Order #${p.orderNumber} edit pending customer payment | Disco Cater`, html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendOrderEditPendingRestaurant failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

// ── Max Inventory Per Day — item sold out after payment succeeded ───────────
// The atomic decrement at payment success (lib/order/native-inventory.ts) lost
// the race to a concurrent order — the customer is auto-refunded rather than
// left charged with an order that can't be fulfilled. Both sides are notified.

export async function sendCustomerItemUnavailableRefund(params: {
  to: string; firstName?: string; orderNumber: string | number; businessName: string; itemName: string; refundAmount: number
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">${p.firstName ? `Hi ${escapeHtml(p.firstName)},` : 'Hi,'}</p>
<p style="margin:0 0 12px 0;">We're sorry — <strong>${escapeHtml(p.itemName)}</strong> sold out just after you placed order <strong>#${escapeHtml(p.orderNumber)}</strong> with ${escapeHtml(p.businessName)}.</p>
<p style="margin:0 0 12px 0;">Your order could not be fulfilled, so we've automatically refunded <strong>${money(p.refundAmount)}</strong> in full. Please allow 5–10 business days for the credit to appear on your statement.</p>
<p style="margin:0;">Sorry for the inconvenience — please feel free to place a new order.</p>
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: `Item unavailable — order #${p.orderNumber} refunded | Disco Cater`, html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendCustomerItemUnavailableRefund failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

/**
 * Restaurant-only notice that an invoice order has now been PAID.
 *
 * MIRRORS FM, which sends invoice-paid-notification-to-restaurant.ftl to the
 * deduplicated restaurant notification emails when the invoice settles
 * (EmailNotificationServiceImpl, invoice-paid template). It is ADDITIONAL to the
 * order confirmation, never a replacement: that already went out at placement,
 * because the kitchen must prepare the food whether or not the invoice is paid.
 * This one answers a different question -- "has the money arrived" -- which is
 * the restaurant's, not the kitchen's.
 *
 * No customer copy: Stripe emails its own receipt for a paid invoice, and FM
 * likewise sends only the restaurant here.
 */
export async function sendRestaurantInvoicePaid(params: {
  to: string; orderNumber: string | number; total: number; customerName?: string; orderDate?: string
  deliveryTrackingUrl?: string
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const who = p.customerName ? ` from ${escapeHtml(p.customerName)}` : ''
    const content = `
<p style="margin:0 0 12px 0;">The invoice for order <strong>#${escapeHtml(p.orderNumber)}</strong>${who}${p.orderDate ? ` (for ${escapeHtml(p.orderDate)})` : ''} has been <strong>paid</strong>.</p>
<p style="margin:0 0 12px 0;">Amount: <strong>$${p.total.toFixed(2)}</strong></p>
<p style="margin:0;">No action needed — you already received the order confirmation when it was placed. This is confirmation that payment has cleared.</p>
${trackingLine(p.deliveryTrackingUrl, 'restaurant')}
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: `Invoice paid — order #${p.orderNumber} | Disco Cater`, html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendRestaurantInvoicePaid failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}

export async function sendRestaurantItemUnavailableAlert(params: {
  to: string; orderNumber: string | number; itemName: string; orderDate?: string
}): Promise<{ success: boolean }> {
  try {
    const p = params
    const content = `
<p style="margin:0 0 12px 0;">Order <strong>#${escapeHtml(p.orderNumber)}</strong>${p.orderDate ? ` (for ${escapeHtml(p.orderDate)})` : ''} was automatically refunded — <strong>${escapeHtml(p.itemName)}</strong> hit its Max Inventory Per Day cap right after the customer paid.</p>
<p style="margin:0;">No action needed — the customer has already been refunded and notified. This order will not appear as active.</p>
`
    return await sendEmail({ orderNumber: p.orderNumber, to: p.to, subject: `Item sold out — order #${p.orderNumber} auto-refunded | Disco Cater`, html: layout(content) })
  } catch (err) {
    console.error('[email/notifications] sendRestaurantItemUnavailableAlert failed:', err instanceof Error ? err.message : err)
    return { success: false }
  }
}
