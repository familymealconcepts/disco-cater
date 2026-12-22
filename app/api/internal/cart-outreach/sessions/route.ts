// NM OS → the marketplace: page-load facts for up to 200 abandoned checkout sessions (restaurant,
// 1P/3P, third-party or own delivery, order cutoff, what has been sent and by whom). Read only.
// The buttons' real checks run at click time in /check and /send. See lib/cart-outreach/outreach.ts.
import { NextRequest } from 'next/server'
import { json, outreachAuthFailure } from '@/lib/cart-outreach/auth'
import { loadSessions, sentRecords, sessionCutoff, isThirdPartyCart, sendingEnabled } from '@/lib/cart-outreach/outreach'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const denied = outreachAuthFailure(req.headers.get('authorization'))
  if (denied) return denied
  const body = (await req.json().catch(() => null)) as { sessionIds?: unknown } | null
  const ids = Array.isArray(body?.sessionIds) ? body!.sessionIds.filter((s): s is string => typeof s === 'string') : null
  if (!ids || ids.length > 200) return json({ error: 'sessionIds: up to 200 strings' }, 400)
  const [sessions, sent] = await Promise.all([loadSessions(ids), sentRecords(ids)])
  const now = new Date()
  const out: Record<string, unknown> = {}
  await Promise.all([...sessions.values()].map(async (s) => {
    const cutoff = await sessionCutoff(s, now).catch(() => null)
    out[s.sessionId] = {
      restaurant: { reference: s.restaurantReference, name: s.restaurantName, slug: s.restaurantSlug },
      route: s.route === '1P' || s.route === '3P' ? s.route : null,
      thirdParty: s.fulfillmentType === 'DELIVERY' ? await isThirdPartyCart(s).catch(() => null) : false,
      cutoff: { at: cutoff?.at?.toISOString() ?? null, passed: cutoff ? cutoff.passed : null },
      sent: sent.get(s.sessionId) ?? {},
    }
  }))
  return json({ sessions: out, sendingEnabled: sendingEnabled() })
}
