// POST /api/contact: the /contact form and the footer newsletter signup.
// Records the submission (lib/migrations/013), posts it to Slack #website-leads and
// emails concierge@ (attachment included, Reply-To the submitter). Spam guards: a
// honeypot field, a minimum fill time, and a per-IP / per-email rate limit.
import { NextRequest, NextResponse } from 'next/server'
import { validateContact, HONEYPOT_FIELD, MIN_FILL_MS, ATTACHMENT_MAX_BYTES, ATTACHMENT_PREFIX, ATTACHMENT_TYPES } from '../../../lib/contact/form'
import { ipHashFrom, isRateLimited, recordSubmission, markNotified, postToSlack, emailConcierge } from '../../../lib/contact/submissions'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The public host of this project's Blob store: the store id from the token, lowercased. */
function blobHost(): string | null {
  const id = (process.env.BLOB_READ_WRITE_TOKEN || '').split('_')[3]
  return id ? `${id.toLowerCase()}.public.blob.vercel-storage.com` : null
}

/** Only a file this form uploaded: our store, under contact-attachments/. */
function attachmentFrom(raw: unknown): { url: string; name: string } | null {
  const a = raw as { url?: unknown; name?: unknown } | null
  if (!a || typeof a.url !== 'string') return null
  try {
    const u = new URL(a.url)
    if (u.protocol !== 'https:' || u.hostname !== blobHost() || !u.pathname.startsWith(`/${ATTACHMENT_PREFIX}`)) return null
    const name = String(a.name || u.pathname.split('/').pop() || 'attachment').replace(/[\r\n"]/g, '').slice(0, 150)
    return { url: u.toString(), name }
  } catch { return null }
}

async function fetchAttachment(url: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  try {
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) return null
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim()
    if (!ATTACHMENT_TYPES[contentType]) return null
    const buf = new Uint8Array(await res.arrayBuffer())
    return buf.byteLength <= ATTACHMENT_MAX_BYTES ? { bytes: buf, contentType } : null
  } catch { return null }
}

export async function POST(req: NextRequest) {
  let raw: Record<string, unknown>
  try { raw = (await req.json()) as Record<string, unknown> } catch { return NextResponse.json({ error: 'Bad request' }, { status: 400 }) }

  // Honeypot: people never see this field. Answer as if it worked so the bot moves on.
  if (String(raw[HONEYPOT_FIELD] ?? '').trim()) return NextResponse.json({ ok: true })
  // Filled faster than a person can: ask them to try again rather than dropping it silently.
  const startedAt = Number(raw.startedAt)
  if (!Number.isFinite(startedAt) || Date.now() - startedAt < MIN_FILL_MS) {
    return NextResponse.json({ error: 'Please take a moment and try again.' }, { status: 400 })
  }

  const { input, errors } = validateContact(raw)
  if (Object.keys(errors).length) return NextResponse.json({ error: 'Please check the highlighted fields.', fields: errors }, { status: 400 })

  const ipHash = ipHashFrom(req.headers)
  if (await isRateLimited(ipHash, input.email)) {
    return NextResponse.json({ error: 'Too many messages from you in a short time. Please try again later, or email concierge@discocater.com.' }, { status: 429 })
  }

  const attachment = input.kind === 'contact' ? attachmentFrom(raw.attachment) : null
  if (input.kind === 'contact' && raw.attachment && !attachment) {
    return NextResponse.json({ error: 'The attachment could not be read. Please attach it again.' }, { status: 400 })
  }
  const file = attachment ? await fetchAttachment(attachment.url) : null

  const id = await recordSubmission(input, attachment, ipHash, req.headers.get('user-agent'))
  const [slackOk, emailOk] = await Promise.all([
    postToSlack(input, attachment),
    emailConcierge(input, attachment ? { ...attachment, bytes: file?.bytes ?? null, contentType: file?.contentType ?? 'application/octet-stream' } : null),
  ])
  await markNotified(id, slackOk, emailOk)

  // Saved, or at least one person was told: the lead is not lost.
  if (id == null && !slackOk && !emailOk) {
    return NextResponse.json({ error: 'Your message could not be sent. Please email concierge@discocater.com.' }, { status: 502 })
  }
  return NextResponse.json({ ok: true })
}
