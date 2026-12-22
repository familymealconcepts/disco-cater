// NM OS → the marketplace: send one cart-abandonment email for one session, on a person's click.
// Re-runs every check first (lib/cart-outreach/outreach.ts sendOutreach). test:true sends the same
// email to the clicking person instead and records nothing. actorEmail is the NM OS user who clicked.
import { NextRequest } from 'next/server'
import { json, outreachAuthFailure, parseKind } from '@/lib/cart-outreach/auth'
import { sendOutreach } from '@/lib/cart-outreach/outreach'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const denied = outreachAuthFailure(req.headers.get('authorization'))
  if (denied) return denied
  const body = (await req.json().catch(() => null)) as { sessionId?: unknown; kind?: unknown; actorEmail?: unknown; test?: unknown } | null
  const kind = parseKind(body?.kind)
  if (typeof body?.sessionId !== 'string' || !body.sessionId || !kind || typeof body?.actorEmail !== 'string' || !body.actorEmail.includes('@')) {
    return json({ error: 'sessionId, kind and actorEmail are required' }, 400)
  }
  const r = await sendOutreach(body.sessionId, kind, body.actorEmail, body.test === true)
  return r.ok ? json(r) : json({ ok: false, error: r.error, ...(r.blocks ? { blocks: r.blocks } : {}) }, r.status)
}
