// Auth for NM OS's calls to /api/internal/cart-outreach/* (the Strategy: Cart Abandonment page).
// Bearer CART_OUTREACH_SECRET, the same value in both Vercel projects. These routes are not under
// middleware.ts (its matcher covers the portals only), so each checks the secret itself, in constant
// time. 503 when the secret isn't set here, 401 when the bearer is wrong.
import crypto from 'crypto'
import { NextResponse } from 'next/server'

export const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export function outreachAuthFailure(header: string | null): NextResponse | null {
  const secret = process.env.CART_OUTREACH_SECRET
  if (!secret) return json({ error: 'CART_OUTREACH_SECRET is not set' }, 503)
  const given = header?.startsWith('Bearer ') ? header.slice(7) : ''
  const a = crypto.createHash('sha256').update(given).digest()
  const b = crypto.createHash('sha256').update(secret).digest()
  return crypto.timingSafeEqual(a, b) ? null : json({ error: 'unauthorized' }, 401)
}

export function parseKind(v: unknown): 'nudge' | 'free_delivery' | null {
  return v === 'nudge' || v === 'free_delivery' ? v : null
}
