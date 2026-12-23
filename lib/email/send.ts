// Single Mailgun sender for Disco Cater transactional email.
//
// Mirrors the hand-rolled Mailgun HTTP pattern already used in
// app/api/cron/recurring-orders/route.ts and app/api/become-a-partner — no SDK.
// This is additive; those existing senders are left untouched.
//
// Contract: NEVER throws. Always resolves to a result object so callers can
// fire-and-forget without risking an unhandled rejection.

import { htmlToText } from './htmlToText'

export interface SendEmailParams {
  to: string
  subject: string
  html: string
  /** Plain-text part. Omit this — sendEmail derives it from `html` automatically (see
   *  htmlToText.ts) so every caller gets multipart/alternative for free and there's no
   *  hand-written text version to drift out of sync with the HTML. Only pass this to
   *  override the derived text for a specific message. */
  text?: string
  /** Defaults to "Disco Cater <orders@discocater.com>". */
  from?: string
  replyTo?: string
  /** Comma-separated Cc recipients. */
  cc?: string
  bcc?: string
  /** Optional file attachments (e.g. a scheduled-report CSV or the order PDF).
   *  content may be a string (text/CSV) or binary bytes (PDF). */
  attachments?: { filename: string; content: string | Uint8Array; contentType?: string }[]
  /** Mailgun sending domain, overriding MAILGUN_DOMAIN for THIS send only.
   *
   *  Exists for the rebrand announcement, which must go from mg.familymeal.com
   *  rather than this app's default mg.discocater.com. That is a deliberate
   *  reputation choice, not a config slip: mg.familymeal.com carried ~8,300
   *  emails over four days in August at 2-3% hard bounce, while
   *  mg.discocater.com has 358 accepted in 90 days and a 45-email peak day. It
   *  is also the coherent domain for a message telling people who know us as
   *  FamilyMeal that FamilyMeal is becoming Disco Cater.
   *
   *  The API key must be authorised for whichever domain is passed — Mailgun
   *  keys are per-account but sending is per-domain, so an unauthorised pair
   *  fails at the API, not silently. */
  domain?: string
  /** Skip the standing BCC to kealoha@discocater.com for THIS send only.
   *
   *  She is copied on every transactional email by design (see KEALOHA_BCC).
   *  A bulk announcement is the one case where that is actively wrong: 709
   *  recipients would put 709 copies in her inbox. Deliberately opt-IN per
   *  send rather than a global switch, so no transactional path can lose her
   *  copy by accident. Does NOT affect params.bcc, which a caller sets
   *  explicitly and presumably means. */
  skipStandingBcc?: boolean
  /** Skip the noreply@familymeal.com copy (ORDERS_BCC) for THIS send only.
   *
   *  For an extra copy of a message that already went out with its BCCs — the
   *  restaurant's copies of a customer's cancellation email — so that inbox gets
   *  the message once, not once per recipient. Pair it with skipStandingBcc. */
  skipOrdersBcc?: boolean
  /** Mailgun `o:tag` values for THIS send.
   *
   *  Tags are how a bulk campaign is aggregated downstream: mg.familymeal.com's
   *  delivered / complained / unsubscribed / temporary_fail / permanent_fail
   *  webhooks all post to dashboard.discocater.com/api/webhooks/mailgun, which
   *  writes noise-machine's `mailgun_events.tag`, and the Campaigns card groups
   *  on that column. An untagged blast still delivers — it just lands in the
   *  "(untagged)" bucket and cannot be told apart from any other send.
   *
   *  Mailgun caps a message at 3 tags and rejects an over-long one, so callers
   *  should pass a single short kebab-case tag. Transactional mail passes none. */
  tags?: string[]
  /** Turn on Mailgun click tracking for THIS send only (`o:tracking-clicks: htmlonly`).
   *
   *  The domain-level click setting stays off, so no other mail has its links rewritten. Only the
   *  cart-outreach emails pass it, and only when the domain's tracking links are https
   *  (lib/cart-outreach/mailgun-suppression.ts trackingIsHttps). Peter, 2026-12-23. */
  trackClicks?: boolean
  /** The order this email is about. Sent as Mailgun user-variable
   *  `v:order-number`, which comes back on every Events API record for the
   *  message — that is how lib/email-failures.ts ties a permanent failure to
   *  its order without guessing from the subject line. */
  orderNumber?: string | number | null
}

export interface SendResult {
  success: boolean
  error?: string
  /** Mailgun's own message id (the `id` field on a successful send response,
   *  e.g. "<20260819...@mg.discocater.com>") — lets a caller look up delivery
   *  status later via Mailgun's Events API instead of just trusting the 200. */
  id?: string
}

// Every sender in this app uses @discocater.com (root) in the visible From,
// not @mg.discocater.com (the actual Mailgun-verified domain — the root domain
// isn't even registered in Mailgun, confirmed via its Domains API: 404).
// This works ONLY because discocater.com's own DMARC record uses RELAXED
// alignment (adkim=r; aspf=r) — mg.discocater.com shares discocater.com's
// organizational domain, so SPF/DKIM alignment passes under relaxed mode even
// though the visible From domain doesn't literally match the signing domain.
// If discocater.com's DMARC is ever tightened to strict (adkim=s; aspf=s),
// EVERY email this app sends fails alignment at once. Deliberately NOT
// switching to @mg.discocater.com to fix this — that would expose the ugly
// subdomain to every recipient, a real cost, against a risk that's contingent
// on someone else's future DNS change. Documenting the dependency instead:
// if DMARC on the root domain ever needs tightening, whoever does that must
// know Mailgun sending depends on it staying relaxed.
const DEFAULT_FROM = 'Disco Cater <orders@discocater.com>'
// Every Disco-native email sent from orders@discocater.com is also bcc'd to
// FM, across all restaurants — not conditional on restaurant, template, or
// any existing bcc the caller already set (e.g. sendRestaurantOrderNotification's
// per-order FM copy). Gated on the actual From address, not just "did the
// caller not override it", so a future caller that explicitly sends from a
// different address is correctly excluded — this must never touch FM-sourced
// order emails (which come from FM's own Java backend, mg.familymeal.com, and
// never call this function at all).
const ORDERS_BCC = 'noreply@familymeal.com'
// Kealoha wants a copy of every outbound Disco Cater email, unconditionally —
// unlike ORDERS_BCC this isn't gated on the From address, so it applies across
// every template/caller of sendEmail(). She filters on her end.
const KEALOHA_BCC = 'kealoha@discocater.com'
// Default Reply-To for every email sent through here: replies go to the concierge
// inbox (Peter, 2026-11-23; was Kealoha's address). Callers that need a different
// Reply-To pass their own params.replyTo, which wins over this default (the
// concierge conversion invite already set concierge@ explicitly). The standing
// Kealoha BCC above is separate and unchanged.
const DEFAULT_REPLY_TO = 'concierge@discocater.com'

// ── THE `Sender:` HEADER ────────────────────────────────────────────────────
//
// Mailgun adds its OWN `Sender:` header whenever the visible From domain
// differs from the Mailgun sending domain, in VERP form:
//
//     From   : Disco Cater <orders@discocater.com>
//     Sender : orders=discocater.com@mg.discocater.com     <- Mailgun's, not ours
//
// RFC 5322 gives `Sender:` a specific meaning — "this mailbox transmitted the
// message on behalf of the From mailbox" — and Outlook renders exactly that:
// "orders=discocater.com@mg.discocater.com — On behalf of Disco Cater". It was
// on the order-900000093 confirmation that landed in Junk at DeCheco's, and it
// reads to restaurant staff like a spoof of their own order mail.
//
// Setting `h:Sender` to the From address suppresses it. Mailgun HONOURS the
// override — verified by sending four variants and reading the stored headers
// back off delivered messages, not inferred from documentation:
//
//     From @discocater.com, no override -> Sender: orders=discocater.com@mg...
//     From @discocater.com, h:Sender    -> Sender: orders@discocater.com  (== From)
//     From @mg.discocater.com           -> Sender: noreply@mg.discocater.com (== From)
//     h:Return-Path                     -> ignored in practice; receiving MTAs
//                                          rewrite Return-Path from the real
//                                          envelope, so it is cosmetic only.
//
// ONLY SET WHEN THE DOMAINS ACTUALLY DIFFER. When From already matches the
// sending domain, Mailgun emits `Sender:` equal to From by itself and there is
// nothing to correct — so this omits the parameter rather than re-asserting a
// value Mailgun would produce anyway. That is deliberate and load-bearing: it
// keeps the rebrand-campaign path (noreply@mg.familymeal.com over
// mg.familymeal.com) byte-for-byte identical to the messages already sent under
// it, so a header change cannot perturb a campaign that is mid-flight.
//
// WHAT THIS IS NOT. It does not fix spam placement and must not be sold as
// though it does. The ENVELOPE sender is unchanged (postmaster@mg.discocater.com)
// — confirmed unchanged in the override variant, which is also why Mailgun's
// bounce and complaint handling is unaffected, since that routes on the envelope
// and never on this header. DMARC passed before and after (discocater.com
// publishes adkim=r; aspf=r, so mg.discocater.com aligns organizationally).
// Envelope-vs-From divergence is what every ESP does and is not itself a
// meaningful spam signal. This removes the one genuinely anomalous header —
// most ESPs never emit `Sender:` at all — not a receiver's verdict. Junk
// placement behind Proofpoint et al. is a reputation and recipient-policy
// matter; see docs/restaurant-email-filtering.md.

/**
 * The bare address out of `Display Name <addr@host>`, or a plain `addr@host`.
 * Returns null on anything it cannot confidently parse, and the caller then
 * omits the header — an unparseable From must leave today's behaviour intact
 * rather than assert a wrong Sender.
 */
function bareAddress(from: string): string | null {
  const angled = from.match(/<([^>]+)>/)
  const addr = (angled ? angled[1] : from).trim()
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(addr) ? addr : null
}

/** Domain half of a bare address, lowercased. Uses the LAST @ so a quoted
 *  local-part containing one cannot shift the domain. */
function domainOf(addr: string): string {
  return addr.slice(addr.lastIndexOf('@') + 1).toLowerCase()
}

/**
 * The `Sender:` value to send, or null to omit the parameter entirely.
 * Exported for the header test — the whole point of this change is a header on
 * the wire, so the decision has to be checkable without sending mail.
 */
export function senderHeaderFor(from: string, sendingDomain: string): string | null {
  const addr = bareAddress(from)
  if (!addr) return null
  return domainOf(addr) === String(sendingDomain).trim().toLowerCase() ? null : addr
}

// Mailgun keys are authorised PER DOMAIN, not per account. Confirmed the hard
// way: disco-cater's production MAILGUN_API_KEY can READ mg.familymeal.com via
// the management API (HTTP 200 on /domains/mg.familymeal.com) but a send from
// that domain returns **401 Forbidden**. Management access is not send
// authorisation, and the only way to tell them apart is to attempt a send.
//
// So a domain override needs its own credential, and WHICH key that is has been
// identified rather than guessed: every event of the August diner-announcement
// blast from mg.familymeal.com carries api-key-id 1e0f599c-0cc41c0b (readable in
// mailgun_events.raw_payload, noise-machine's Neon DB), which is the id half of
// the MAILGUN_API_KEY in this repo's .env.local. That local key is therefore
// known-authorised for mg.familymeal.com; production's is a DIFFERENT key and is
// the one that 401s. MAILGUN_CAMPAIGN_API_KEY in Vercel must be set to the local
// key's value, not to production's MAILGUN_API_KEY.
//
// MAILGUN_CAMPAIGN_API_KEY holds
// the key authorised for the announcement domain; it is consulted ONLY when a
// caller overrides the domain, so transactional mail keeps using
// MAILGUN_API_KEY untouched and cannot be affected by this variable's presence
// or absence. If the override is used and the campaign key is unset, this warns
// and falls back rather than failing silently — a 401 from Mailgun is the
// symptom that is otherwise hard to trace back to a credential mismatch.
function resolveKeyFor(domain: string | undefined): string | undefined {
  const base = process.env.MAILGUN_API_KEY
  const isOverride = !!domain && domain !== process.env.MAILGUN_DOMAIN
  if (!isOverride) return base
  const campaign = process.env.MAILGUN_CAMPAIGN_API_KEY
  if (campaign) return campaign
  console.warn(
    `[email/send] domain override "${domain}" requested but MAILGUN_CAMPAIGN_API_KEY is unset — ` +
    'falling back to MAILGUN_API_KEY, which may not be authorised for that domain (Mailgun returns 401 Forbidden).'
  )
  return base
}

export async function sendEmail(params: SendEmailParams): Promise<SendResult> {
  // Per-send override wins over the env default. See SendEmailParams.domain.
  const domain = params.domain || process.env.MAILGUN_DOMAIN
  const apiKey = resolveKeyFor(params.domain)

  if (!apiKey || !domain) {
    console.warn('[email/send] Mailgun not configured (MAILGUN_API_KEY / MAILGUN_DOMAIN) — skipping email:', params.subject)
    return { success: false }
  }
  if (!params.to) {
    console.warn('[email/send] no recipient — skipping email:', params.subject)
    return { success: false }
  }

  try {
    const from = params.from || DEFAULT_FROM
    const bccList = Array.from(new Set([
      ...(params.bcc ? [params.bcc] : []),
      ...(from.includes('orders@discocater.com') && !params.skipOrdersBcc ? [ORDERS_BCC] : []),
      ...(params.skipStandingBcc ? [] : [KEALOHA_BCC]),
    ]))
    const replyTo = params.replyTo || DEFAULT_REPLY_TO

    // Providing both html and text makes Mailgun send true multipart/alternative — no
    // caller needs to opt into this, it's just always both parts now.
    const text = params.text ?? htmlToText(params.html)

    const form = new FormData()
    form.append('from', from)
    form.append('to', params.to)
    if (params.cc) form.append('cc', params.cc)
    form.append('subject', params.subject)
    form.append('html', params.html)
    form.append('text', text)
    if (replyTo) form.append('h:Reply-To', replyTo)
    for (const t of params.tags || []) form.append('o:tag', t)
    if (params.trackClicks) form.append('o:tracking-clicks', 'htmlonly')
    if (params.orderNumber != null && String(params.orderNumber).trim()) form.append('v:order-number', String(params.orderNumber).trim())
    // See "THE `Sender:` HEADER" above. Null for an already-aligned From (the
    // campaign path), in which case the parameter is not sent at all.
    const senderHeader = senderHeaderFor(from, domain)
    if (senderHeader) form.append('h:Sender', senderHeader)
    if (bccList.length) form.append('bcc', bccList.join(','))
    for (const a of params.attachments || []) {
      // Blob accepts both a UTF-8 string and raw bytes (Uint8Array), so binary
      // attachments like the order PDF are appended without corruption.
      const part = typeof a.content === 'string' ? a.content : new Uint8Array(a.content)
      form.append('attachment', new Blob([part], { type: a.contentType || 'application/octet-stream' }), a.filename)
    }

    const res = await fetch(`https://api.mailgun.net/v3/${domain}/messages`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64') },
      body: form,
    })

    if (!res.ok) {
      const raw = await res.text().catch(() => '')
      const error = `Mailgun ${res.status}: ${raw.slice(0, 300)}`
      console.error(`[email/send] ${error} (subject: "${params.subject}")`)
      return { success: false, error }
    }

    const body = await res.json().catch(() => ({} as { id?: string }))
    return { success: true, id: body?.id }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    console.error(`[email/send] send failed for "${params.subject}":`, error)
    return { success: false, error }
  }
}
