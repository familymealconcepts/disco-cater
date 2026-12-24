// Cart-abandonment outreach: the server side of NM OS's "Strategy: Cart Abandonment" buttons
// (Peter, 2026-12-22). MANUAL ONLY: one email per click, no cron, no sequence, no auto stop rules.
//
//   Send nudge          one email to the diner, linking back to the restaurant on their date.
//   Give free delivery  creates (or reuses) a free-delivery promotion for that diner at that
//                       restaurant, ACTIVATED, 60 days (the promotion's default), with the
//                       promotion's own email OFF, then sends this email instead.
//
// Every check runs AT CLICK TIME, here, never from page-load data:
//   - a reachable email (the signed-in account on the session's contact-step record)
//   - NM OS do-not-contact (nmBlockedEmails with CART_DNC_CHECK_SECRET: NM decides, fails closed)
//   - Mailgun suppression on all three domains (mailgunSuppressions: fails closed)
//   - the order cutoff for the cart's slot (findSlotCutoff over the Place Order gate's own check)
//   - not already sent (marketing_send_log claim, one per session per kind) and not ordered since
//   - free delivery only for a third-party delivery cart (the promotion's own rule)
//
// Sends come from hello.discocater.com and are OFF until CART_OUTREACH_SENDING_ENABLED=true
// (Peter sees a production test send of each email first) and the footer has a postal address.
// The 'cart-abandonment' row in marketing_campaign_control halts them like any campaign.
import { sql } from '../db'
import { sendEmail } from '../email/send'
import { logAdminAction } from '../admin-audit'
import { orderTimeZone } from '../order-time'
import { zonedLocalToInstant } from '../scheduling/cutoffs'
import { loadNativeScheduleOption, loadMenuIsThirdPartyDelivery, loadThirdPartyShiftMinutes } from '../order/native-checkout'
import { claim, releaseClaim, recordResult, isCampaignHalted, campaignTags } from '../marketing/campaign-send'
import { nmBlockedEmails } from '../marketing/nm-do-not-contact'
import {
  createPromotion, customerIdForEmail, activateForDiner, defaultExpiresOn, getPromotionById, isEligibleRestaurant,
} from '../promotions/diner-promotions'
import { findSlotCutoff, type SlotCutoff } from './cutoff'
import { mailgunSuppressions, describeHit, trackingIsHttps } from './mailgun-suppression'
import { renderOutreachEmail, outreachSubject, OUTREACH_POSTAL_ADDRESS, type OutreachKind } from './emails'

export const OUTREACH_CAMPAIGN = 'cart-abandonment'
export const OUTREACH_DOMAIN = 'hello.discocater.com'
/**
 * From and Reply-To are both concierge@ (Peter, 2026-12-23), so every reply lands in a mailbox NM OS
 * reads. Sent through the hello.discocater.com Mailgun domain: DKIM d=hello.discocater.com and the
 * bounce Return-Path align with a discocater.com From under discocater.com's relaxed DMARC (adkim=r, aspf=r).
 */
export const OUTREACH_FROM = 'Disco Cater <concierge@discocater.com>'
export const OUTREACH_REPLY_TO = 'concierge@discocater.com'
const TAG: Record<OutreachKind, string> = { nudge: 'cart-abandon-nudge', free_delivery: 'cart-abandon-free-delivery' }
/** Test sends go only to our own team. */
const TEST_DOMAINS = ['discocater.com', 'familymeal.com']

export const sendKey = (kind: OutreachKind, sessionId: string) => `${OUTREACH_CAMPAIGN}:${kind}:${sessionId}`

export function sendingEnabled(): boolean {
  return process.env.CART_OUTREACH_SENDING_ENABLED === 'true'
}

// ── The session ────────────────────────────────────────────────────────────────

export interface OutreachSession {
  sessionId: string
  restaurantReference: string
  restaurantName: string
  restaurantSlug: string | null
  timezone: string | null
  route: string | null
  fulfillmentType: string | null
  menuReference: string | null
  eventDate: string | null
  eventTime: string | null
  sessionCreatedAt: string
  orderPlaced: boolean
  /** The signed-in account at the contact step; null before it (or after the 30-day cleanup). */
  recipient: string | null
  firstName: string | null
}

type SessionRow = {
  session_id: string; restaurant_reference: string; route: string | null; fulfillment_type: string | null
  menu_reference: string | null; selected_order_date: string | null; selected_order_time: string | null
  created_at: string; order_placed_at: string | null; furthest_stage: string | null
  name: string | null; slug: string | null; timezone: string | null
  account_email: string | null; account_first_name: string | null; contact_order_placed_at: string | null
}

export async function loadSessions(sessionIds: string[]): Promise<Map<string, OutreachSession>> {
  const ids = [...new Set(sessionIds.filter((s) => typeof s === 'string' && s.length > 0 && s.length <= 200))]
  const out = new Map<string, OutreachSession>()
  if (!ids.length) return out
  const rows = (await sql`
    SELECT f.session_id, f.restaurant_reference, f.route, f.fulfillment_type, f.menu_reference,
           to_char(f.selected_order_date, 'YYYY-MM-DD') AS selected_order_date, f.selected_order_time,
           f.created_at, f.order_placed_at, f.furthest_stage,
           c.name, c.slug, c.timezone,
           k.account_email, k.account_first_name, k.order_placed_at AS contact_order_placed_at
      FROM disco_checkout_funnel_sessions f
      LEFT JOIN disco_restaurant_cache c ON c.restaurant_reference = f.restaurant_reference
      LEFT JOIN disco_checkout_contacts k ON k.session_id = f.session_id
     WHERE f.session_id = ANY(${ids})
  `) as SessionRow[]
  for (const r of rows) {
    out.set(r.session_id, {
      sessionId: r.session_id,
      restaurantReference: r.restaurant_reference,
      restaurantName: r.name || 'the restaurant',
      restaurantSlug: r.slug || null,
      timezone: r.timezone,
      route: r.route,
      fulfillmentType: r.fulfillment_type,
      menuReference: r.menu_reference,
      eventDate: r.selected_order_date,
      eventTime: r.selected_order_time,
      sessionCreatedAt: new Date(r.created_at).toISOString(),
      orderPlaced: !!r.order_placed_at || !!r.contact_order_placed_at || r.furthest_stage === 'ORDER_PLACED',
      recipient: r.account_email ? r.account_email.trim().toLowerCase() : null,
      firstName: r.account_first_name?.trim() || null,
    })
  }
  return out
}

/** The cutoff for the session's slot, or null when there is no slot to judge (no date or time). */
export async function sessionCutoff(s: OutreachSession, now = new Date()): Promise<SlotCutoff | null> {
  if (!s.eventDate || !s.eventTime) return null
  const [y, mo, d] = s.eventDate.split('-').map(Number)
  const t = /^(\d{1,2}):(\d{2})/.exec(s.eventTime)
  if (!t) return null
  const event = zonedLocalToInstant(y, mo, d, Number(t[1]), Number(t[2]), 0, orderTimeZone(s.timezone))
  if (event == null) return null
  if (event <= now.getTime()) return { at: null, passed: true }
  const schedule = await loadNativeScheduleOption(s.restaurantReference, s.menuReference ?? undefined)
  if (!schedule) return null
  const shift = s.fulfillmentType === 'DELIVERY' ? await loadThirdPartyShiftMinutes(s.restaurantReference, s.menuReference ?? undefined) : 0
  return findSlotCutoff(schedule, s.eventDate, s.eventTime, shift, new Date(event), now)
}

export async function isThirdPartyCart(s: OutreachSession): Promise<boolean> {
  return s.fulfillmentType === 'DELIVERY' && (await loadMenuIsThirdPartyDelivery(s.restaurantReference, s.menuReference ?? undefined))
}

/** A real order by this email at any restaurant since the session started (the date, for the reason). */
async function orderedSince(email: string, since: string): Promise<string | null> {
  const rows = (await sql`
    SELECT MIN(created_at) AS at FROM disco_orders
     WHERE lower(customer_email) = ${email} AND created_at >= ${since}::timestamptz
       AND order_status NOT IN ('CART', 'RESERVED', 'EXPIRED', 'VOID', 'CANCELED')
  `) as { at: string | null }[]
  return rows[0]?.at ? new Date(rows[0].at).toISOString() : null
}

// ── What was sent ──────────────────────────────────────────────────────────────

/** messageId: Mailgun's Message-Id without angle brackets, as NM OS's mailgun_events stores it, so NM OS can find the clicks. */
export interface SentRecord { sentAt: string; sentBy: string | null; subject: string | null; recipient: string; messageId: string | null; promotionId?: number; expiresOn?: string }

export async function sentRecords(sessionIds: string[]): Promise<Map<string, Partial<Record<OutreachKind, SentRecord>>>> {
  const out = new Map<string, Partial<Record<OutreachKind, SentRecord>>>()
  if (!sessionIds.length) return out
  const keys = sessionIds.flatMap((id) => [sendKey('nudge', id), sendKey('free_delivery', id)])
  const rows = (await sql`
    SELECT l.campaign, l.email, l.sent_at, a.actor_email, a.detail
      FROM marketing_send_log l
      LEFT JOIN LATERAL (
        SELECT actor_email, detail FROM disco_admin_audit
         WHERE action = 'cart_outreach_send' AND detail->>'key' = l.campaign
         ORDER BY id DESC LIMIT 1
      ) a ON true
     WHERE l.campaign = ANY(${keys}) AND l.outcome = 'sent'
  `) as { campaign: string; email: string; sent_at: string; actor_email: string | null; detail: Record<string, unknown> | null }[]
  for (const r of rows) {
    const [, kind, ...rest] = r.campaign.split(':')
    const id = rest.join(':')
    const rec: SentRecord = {
      sentAt: new Date(r.sent_at).toISOString(), sentBy: r.actor_email, recipient: r.email,
      subject: typeof r.detail?.subject === 'string' ? r.detail.subject : null,
      messageId: typeof r.detail?.messageId === 'string' ? r.detail.messageId.replace(/^<|>$/g, '') : null,
      ...(typeof r.detail?.promotionId === 'number' ? { promotionId: r.detail.promotionId } : {}),
      ...(typeof r.detail?.expiresOn === 'string' ? { expiresOn: r.detail.expiresOn } : {}),
    }
    out.set(id, { ...(out.get(id) ?? {}), [kind as OutreachKind]: rec })
  }
  return out
}

// ── The click-time check ───────────────────────────────────────────────────────

export interface OutreachCheck {
  session: OutreachSession | null
  recipient: string | null
  restaurantName: string
  subject: string
  cutoff: SlotCutoff | null
  /** Plain-English reasons the real send is refused. Empty = it may send. */
  blocks: string[]
}

const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })

export async function checkOutreach(sessionId: string, kind: OutreachKind, now = new Date()): Promise<OutreachCheck> {
  const s = (await loadSessions([sessionId])).get(sessionId) ?? null
  if (!s) return { session: null, recipient: null, restaurantName: '', subject: '', cutoff: null, blocks: ['Checkout session not found'] }
  const subject = outreachSubject(kind, s.restaurantName)
  const blocks: string[] = []
  const already = (await sentRecords([sessionId])).get(sessionId)?.[kind]
  if (already) blocks.push(`Already sent ${shortDay(already.sentAt)}`)
  if (s.orderPlaced) blocks.push('This session placed an order')
  if (!s.restaurantSlug) blocks.push('The restaurant has no page link')
  if (kind === 'free_delivery') {
    if (!(await isThirdPartyCart(s))) blocks.push('Free delivery is only for third-party delivery carts')
    else if (!(await isEligibleRestaurant(s.restaurantReference))) blocks.push('The restaurant has no active third-party delivery menu')
  }

  let cutoff: SlotCutoff | null = null
  try {
    cutoff = await sessionCutoff(s, now)
    if (!cutoff) blocks.push('No event date and time recorded, so the cutoff can\'t be checked')
    else if (cutoff.passed) blocks.push('The order cutoff for their date has passed')
  } catch (e) {
    blocks.push('The cutoff couldn\'t be checked')
    console.error('[cart-outreach] cutoff check failed', sessionId, e instanceof Error ? e.message : e)
  }

  const to = s.recipient
  if (!to) blocks.push('No reachable email (not signed in at the contact step)')
  else {
    const since = await orderedSince(to, s.sessionCreatedAt)
    if (since) blocks.push(`Ordered since, on ${shortDay(since)}`)
    if (kind === 'free_delivery' && (await customerIdForEmail(to)) == null) blocks.push('No Disco Cater account for that email')
    try {
      const { blocked } = await nmBlockedEmails([to], 'CART_DNC_CHECK_SECRET')
      if (blocked.has(to)) blocks.push('On NM OS do-not-contact')
    } catch (e) {
      blocks.push('Do-not-contact couldn\'t be checked')
      console.error('[cart-outreach] NM do-not-contact check failed', e instanceof Error ? e.message : e)
    }
    try {
      for (const hit of await mailgunSuppressions(to)) blocks.push(describeHit(hit))
    } catch (e) {
      blocks.push('Mailgun suppression lists couldn\'t be checked')
      console.error('[cart-outreach] Mailgun suppression check failed', e instanceof Error ? e.message : e)
    }
  }
  return { session: s, recipient: to, restaurantName: s.restaurantName, subject, cutoff, blocks }
}

// ── Send ───────────────────────────────────────────────────────────────────────

export type SendOutreachResult =
  | { ok: true; sentAt: string; recipient: string; subject: string; promotionId?: number; expiresOn?: string; test: boolean }
  | { ok: false; status: number; error: string; blocks?: string[] }

/**
 * test=true sends the same email to `actorEmail` (our own team only), records nothing and creates
 * no promotion: it is how Peter sees each email from production before sending is switched on.
 */
export async function sendOutreach(sessionId: string, kind: OutreachKind, actorEmail: string, test = false): Promise<SendOutreachResult> {
  const actor = actorEmail.trim().toLowerCase()
  if (!actor) return { ok: false, status: 400, error: 'Missing actor.' }
  const check = await checkOutreach(sessionId, kind)
  const s = check.session
  if (!s) return { ok: false, status: 404, error: 'Checkout session not found.' }
  if (!s.restaurantSlug) return { ok: false, status: 409, error: 'The restaurant has no page link.', blocks: check.blocks }

  if (test) {
    if (!TEST_DOMAINS.includes(actor.split('@')[1] ?? '')) return { ok: false, status: 403, error: 'Test sends go only to a Disco Cater or FamilyMeal address.' }
    const { subject, html } = renderOutreachEmail(kind, {
      firstName: s.firstName, restaurantName: s.restaurantName, restaurantSlug: s.restaurantSlug, route: s.route,
      eventDate: s.eventDate, eventTime: s.eventTime, cutoffAt: check.cutoff?.at ?? null, timezone: s.timezone,
      expiresOn: defaultExpiresOn(), recipientEmail: check.recipient ?? undefined,
    })
    const res = await sendEmail({
      to: actor, subject, html, from: OUTREACH_FROM, replyTo: OUTREACH_REPLY_TO, domain: OUTREACH_DOMAIN,
      skipStandingBcc: true, tags: [`${TAG[kind]}-test`, 'marketing'], trackClicks: await trackingIsHttps(OUTREACH_DOMAIN),
    })
    if (!res.success) return { ok: false, status: 502, error: `Test send failed: ${res.error ?? 'unknown error'}` }
    return { ok: true, sentAt: new Date().toISOString(), recipient: actor, subject, test: true }
  }

  if (!sendingEnabled()) return { ok: false, status: 409, error: 'Sending is off until Peter has seen the test sends.' }
  if (!OUTREACH_POSTAL_ADDRESS) return { ok: false, status: 409, error: 'The email footer has no postal address yet.' }
  if (await isCampaignHalted(OUTREACH_CAMPAIGN)) return { ok: false, status: 409, error: 'Cart-abandonment sending is halted.' }
  if (check.blocks.length || !check.recipient) return { ok: false, status: 409, error: 'Not sent.', blocks: check.blocks }
  const to = check.recipient
  const key = sendKey(kind, sessionId)

  // Claim first (PRIMARY KEY (campaign, email)): two clicks, two tabs or two people can't both send.
  if (!(await claim({ email: to, restaurantName: s.restaurantName, greetingName: s.firstName ?? '' }, key))) {
    return { ok: false, status: 409, error: 'Already sent (or being sent) for this session.' }
  }

  let promotionId: number | undefined
  let expiresOn: string | undefined
  if (kind === 'free_delivery') {
    const p = await giveFreeDelivery(to, s.restaurantReference, actor, sessionId)
    if (!p.ok) { await releaseClaim(to, key); return { ok: false, status: p.status, error: p.error } }
    promotionId = p.promotionId
    expiresOn = p.expiresOn
  }

  const { subject, html } = renderOutreachEmail(kind, {
    firstName: s.firstName, restaurantName: s.restaurantName, restaurantSlug: s.restaurantSlug, route: s.route,
    eventDate: s.eventDate, eventTime: s.eventTime, cutoffAt: check.cutoff?.at ?? null, timezone: s.timezone,
    expiresOn, recipientEmail: to,
  })
  const res = await sendEmail({
    to, subject, html, from: OUTREACH_FROM, replyTo: OUTREACH_REPLY_TO, domain: OUTREACH_DOMAIN,
    skipStandingBcc: true, tags: campaignTags({ tag: TAG[kind] }), trackClicks: await trackingIsHttps(OUTREACH_DOMAIN),
  })
  if (!res.success) {
    // Mailgun refused before accepting: hand the claim back so it can be tried again. The promotion
    // (if any) stays; a retry reuses it.
    console.error('[cart-outreach] send failed', key, res.error)
    await releaseClaim(to, key)
    return { ok: false, status: 502, error: `Send failed: ${res.error ?? 'unknown error'}` }
  }
  await recordResult(to, key, 'sent', res.id ?? null, null)
  await logAdminAction({
    action: 'cart_outreach_send', restaurantReference: s.restaurantReference, actorEmail: actor,
    detail: { key, sessionId, kind, recipient: to, subject, messageId: res.id ?? null, ...(promotionId ? { promotionId, expiresOn } : {}) },
  })
  return { ok: true, sentAt: new Date().toISOString(), recipient: to, subject, promotionId, expiresOn, test: false }
}

/**
 * The diner's free-delivery promotion at this restaurant, ACTIVATED: an open one is reused (Peter:
 * "if they already have an open one at that restaurant, reuse it"), else a new one through
 * createPromotion with its own email off and the default 60-day expiry.
 */
async function giveFreeDelivery(email: string, restaurantReference: string, actor: string, sessionId: string):
  Promise<{ ok: true; promotionId: number; expiresOn: string } | { ok: false; status: number; error: string }> {
  const customerId = await customerIdForEmail(email)
  if (customerId == null) return { ok: false, status: 409, error: 'No Disco Cater account for that email.' }
  const open = async () => (await sql`
    SELECT id, reference::text AS reference, status FROM disco_diner_promotions
     WHERE customer_id = ${customerId} AND restaurant_reference = ${restaurantReference}::uuid
       AND promotion_type = 'FREE_DELIVERY' AND status IN ('OFFERED', 'ACTIVATED') AND expires_at > NOW()
     ORDER BY id DESC LIMIT 1
  `) as { id: number; reference: string; status: string }[]
  let row = (await open())[0]
  if (!row) {
    const created = await createPromotion({
      customerId, restaurantReference, expiresOn: defaultExpiresOn(), emailDiner: false, createdBy: actor,
      note: `Cart abandonment (NM OS), session ${sessionId}`,
    })
    if (!created.ok && created.status !== 409) return { ok: false, status: created.status, error: created.error }
    row = (await open())[0]
    if (!row) return { ok: false, status: 500, error: 'The promotion could not be created.' }
  }
  if (row.status === 'OFFERED') {
    const act = await activateForDiner(email, row.reference)
    if (!act.ok) return { ok: false, status: act.status, error: act.error }
  }
  const p = await getPromotionById(Number(row.id))
  if (!p) return { ok: false, status: 500, error: 'The promotion could not be read back.' }
  return { ok: true, promotionId: p.id, expiresOn: p.expiresOn }
}
