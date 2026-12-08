// Server side of /api/contact: rate limit, record, notify (Slack + concierge@).
// Table: lib/migrations/013_disco_contact_submissions.sql.
import { createHash } from 'crypto'
import { sql } from '../db'
import { sendEmail } from '../email/send'
import type { ContactInput } from './form'

/** Per client IP: 5 an hour, 20 a day. Per email: 3 an hour. */
const LIMITS = { ipHour: 5, ipDay: 20, emailHour: 3 }

export function ipHashFrom(headers: Headers): string | null {
  const ip = (headers.get('x-forwarded-for') || '').split(',')[0].trim() || headers.get('x-real-ip') || ''
  return ip ? createHash('sha256').update(`disco-contact:${ip}`).digest('hex') : null
}

/** True when this IP or email has hit its limit. A failed read lets the submission through (never lose a lead). */
export async function isRateLimited(ipHash: string | null, email: string | null): Promise<boolean> {
  try {
    const rows = (await sql`
      SELECT
        COUNT(*) FILTER (WHERE ${ipHash}::text IS NOT NULL AND ip_hash = ${ipHash} AND created_at > NOW() - INTERVAL '1 hour')::int AS ip_hour,
        COUNT(*) FILTER (WHERE ${ipHash}::text IS NOT NULL AND ip_hash = ${ipHash} AND created_at > NOW() - INTERVAL '1 day')::int  AS ip_day,
        COUNT(*) FILTER (WHERE ${email}::text IS NOT NULL AND lower(email) = lower(${email}) AND created_at > NOW() - INTERVAL '1 hour')::int AS email_hour
      FROM disco_contact_submissions
      WHERE created_at > NOW() - INTERVAL '1 day'
    `) as { ip_hour: number; ip_day: number; email_hour: number }[]
    const r = rows[0]
    return !!r && (r.ip_hour >= LIMITS.ipHour || r.ip_day >= LIMITS.ipDay || r.email_hour >= LIMITS.emailHour)
  } catch (e) {
    console.error('[contact] rate-limit read failed (allowing):', e instanceof Error ? e.message : e)
    return false
  }
}

export async function recordSubmission(i: ContactInput, a: { url: string; name: string } | null, ipHash: string | null, userAgent: string | null): Promise<number | null> {
  try {
    const rows = (await sql`
      INSERT INTO disco_contact_submissions (kind, source, first_name, last_name, email, zip, restaurant_name, message, attachment_url, attachment_name, ip_hash, user_agent)
      VALUES (${i.kind}, ${i.source}, ${i.firstName || null}, ${i.lastName || null}, ${i.email}, ${i.zip || null}, ${i.restaurantName || null},
              ${i.message || null}, ${a?.url ?? null}, ${a?.name ?? null}, ${ipHash}, ${userAgent ? userAgent.slice(0, 300) : null})
      RETURNING id
    `) as { id: number }[]
    return rows[0]?.id ?? null
  } catch (e) {
    console.error('[contact] record failed (notifications still sent):', e instanceof Error ? e.message : e)
    return null
  }
}

export async function markNotified(id: number | null, slackOk: boolean, emailOk: boolean): Promise<void> {
  if (id == null) return
  await sql`UPDATE disco_contact_submissions SET slack_ok = ${slackOk}, email_ok = ${emailOk} WHERE id = ${id}`.catch(() => {})
}

const SOURCE_LABEL: Record<string, string> = {
  'for-restaurants': 'For Restaurants page', careers: 'Careers', contact: 'Contact page', footer: 'Footer',
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const slackEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function heading(i: ContactInput): string {
  return i.kind === 'newsletter' ? 'Newsletter signup' : `New contact form message (${SOURCE_LABEL[i.source] || i.source})`
}

/**
 * #website-leads. Its incoming webhook is SLACK_WEB_LEADS_WEBHOOK_URL when set; otherwise
 * SLACK_PARTNER_WEBHOOK_URL, the webhook the self-serve signup already posts to that channel with.
 */
export async function postToSlack(i: ContactInput, a: { url: string; name: string } | null): Promise<boolean> {
  const url = process.env.SLACK_WEB_LEADS_WEBHOOK_URL || process.env.SLACK_PARTNER_WEBHOOK_URL
  if (!url) { console.error('[contact] no Slack webhook configured'); return false }
  const lines = i.kind === 'newsletter'
    ? [`*Email:* ${slackEsc(i.email)}`, `*Source:* ${SOURCE_LABEL[i.source] || i.source}`]
    : [
        `*Name:* ${slackEsc(`${i.firstName} ${i.lastName}`)}`,
        `*Email:* ${slackEsc(i.email)}`,
        `*ZIP:* ${slackEsc(i.zip)}`,
        ...(i.restaurantName ? [`*Restaurant:* ${slackEsc(i.restaurantName)}`] : []),
        `*Source:* ${SOURCE_LABEL[i.source] || i.source}`,
        `*Message:*\n${slackEsc(i.message)}`,
        ...(a ? [`*Attachment:* <${a.url}|${slackEsc(a.name)}>`] : []),
      ]
  const text = `*${heading(i)}*\n${lines.join('\n')}`
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })
    if (!res.ok) console.error('[contact] Slack post failed:', res.status)
    return res.ok
  } catch (e) {
    console.error('[contact] Slack post threw:', e instanceof Error ? e.message : e)
    return false
  }
}

export const CONCIERGE_EMAIL = 'concierge@discocater.com'

/** concierge@, with Reply-To the submitter and the file attached. No standing BCCs: this is an inbound lead. */
export async function emailConcierge(i: ContactInput, a: { url: string; name: string; bytes: Uint8Array | null; contentType: string } | null): Promise<boolean> {
  const rows = i.kind === 'newsletter'
    ? [['Email', i.email], ['Source', SOURCE_LABEL[i.source] || i.source]]
    : [
        ['Name', `${i.firstName} ${i.lastName}`], ['Email', i.email], ['ZIP code', i.zip],
        ...(i.restaurantName ? [['Restaurant', i.restaurantName]] : []),
        ['Source', SOURCE_LABEL[i.source] || i.source],
      ]
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1A1028">
<p style="font-size:16px;font-weight:bold;margin:0 0 12px">${esc(heading(i))}</p>
<table cellpadding="4" style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="color:#727272;padding-right:12px">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
${i.kind === 'contact' ? `<p style="margin:16px 0 4px;color:#727272">Message</p><p style="white-space:pre-wrap;margin:0">${esc(i.message)}</p>` : ''}
${a ? `<p style="margin:16px 0 0">Attachment: <a href="${esc(a.url)}">${esc(a.name)}</a>${a.bytes ? ' (also attached)' : ''}</p>` : ''}
<p style="margin:20px 0 0;color:#999;font-size:12px">Sent from the Disco Cater website. Reply to this email to answer ${esc(i.email)}.</p>
</div>`
  const subject = i.kind === 'newsletter'
    ? `Newsletter signup: ${i.email}`
    : `Website message from ${i.firstName} ${i.lastName}${i.restaurantName ? ` (${i.restaurantName})` : ''}`
  const r = await sendEmail({
    to: CONCIERGE_EMAIL,
    from: 'Disco Cater Website <orders@discocater.com>',
    replyTo: i.email,
    subject: subject.slice(0, 200),
    html,
    skipStandingBcc: true,
    skipOrdersBcc: true,
    attachments: a?.bytes ? [{ filename: a.name, content: a.bytes, contentType: a.contentType }] : undefined,
  }).catch(e => ({ success: false, error: e instanceof Error ? e.message : String(e) }))
  if (!r.success) console.error('[contact] concierge email failed:', (r as { error?: string }).error)
  return !!r.success
}
