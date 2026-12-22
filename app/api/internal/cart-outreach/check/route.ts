// NM OS → the marketplace, at CLICK time: who the email would go to, the restaurant, the subject,
// and every reason it can't be sent right now. Read only. See lib/cart-outreach/outreach.ts.
import { NextRequest } from 'next/server'
import { json, outreachAuthFailure, parseKind } from '@/lib/cart-outreach/auth'
import { checkOutreach, sendingEnabled } from '@/lib/cart-outreach/outreach'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const denied = outreachAuthFailure(req.headers.get('authorization'))
  if (denied) return denied
  const body = (await req.json().catch(() => null)) as { sessionId?: unknown; kind?: unknown } | null
  const kind = parseKind(body?.kind)
  if (typeof body?.sessionId !== 'string' || !body.sessionId || !kind) return json({ error: 'sessionId and kind are required' }, 400)
  const c = await checkOutreach(body.sessionId, kind)
  return json({
    ok: true, recipient: c.recipient, restaurantName: c.restaurantName, subject: c.subject,
    cutoff: c.cutoff ? { at: c.cutoff.at?.toISOString() ?? null, passed: c.cutoff.passed } : null,
    blocks: c.blocks, sendingEnabled: sendingEnabled(),
  })
}
