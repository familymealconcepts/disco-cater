import { NextRequest, NextResponse } from 'next/server'
import { recordFunnelStage, recordFunnelRefusal } from '../../../../lib/checkout-funnel'
import { isFunnelStage } from '../../../../lib/checkout-funnel-shared'
import { funnelRequestContext, applyInternalCookie } from '../../../../lib/checkout-funnel-context'
import { clientRefusalCode } from '../../../../lib/checkout-funnel-signals'

export const runtime = 'nodejs'

// Narrow shape checks -- this is a public route with an attacker-controlled body, same
// reasoning as isTrackableInitStage. A bad value here should just be dropped, not 400 (this
// route always 200s regardless -- see below), and never reach a DATE cast in the DB layer.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
// The page's slot times are 'HH:MM:SS' (lib/scheduling/cutoffs.ts timesFrom). This only accepted 'HH:MM', so every
// chosen time was dropped: 0 of 798 rows had one on 2026-12-17. Stored as 'HH:MM'.
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Lightweight capture target for the pure-client checkout transitions (date/
// time selected, item added / cart modified — see RestaurantClient.tsx). The
// client call to this route is fire-and-forget (postFunnelStage in
// lib/utils/funnel-session.ts never awaits it), so this handler's own job is
// simply to never surface an error back — it always 200s, even when the
// write itself fails, since nothing on the client reads the response anyway.
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { sessionId, restaurantReference, stage, fulfillmentType, cartValueCents, itemCount, selectedOrderDate, selectedOrderTime, menuReference, refusal, automated, checkoutPath } = body || {}

    if (typeof sessionId !== 'string' || !sessionId || typeof restaurantReference !== 'string' || !restaurantReference) {
      return NextResponse.json({ ok: false, skipped: true })
    }

    // Device and 1P/3P from the request's own headers; our own traffic from the disco_internal
    // cookie, a team sign-in, or an automated browser (lib/checkout-funnel-context.ts). A team
    // sign-in also marks the browser from now on, for GA4 and every other tag as well.
    const ctx = await funnelRequestContext(req, { clientWebdriver: automated, bodyPath: checkoutPath })

    // The card step, which the browser reports after Stripe answers (postFunnelRefusal). Only
    // payment_<type> codes are taken from a browser.
    const clientCode = clientRefusalCode(refusal)
    if (clientCode) {
      await recordFunnelRefusal({ sessionId, restaurantReference, code: clientCode, internalReason: ctx.internalReason })
      return applyInternalCookie(NextResponse.json({ ok: true }), req, ctx)
    }
    if (!isFunnelStage(stage)) return NextResponse.json({ ok: false, skipped: true })

    await recordFunnelStage({
      sessionId,
      restaurantReference,
      stage,
      fulfillmentType: fulfillmentType === 'PICKUP' || fulfillmentType === 'DELIVERY' ? fulfillmentType : null,
      cartValueCents: Number.isFinite(cartValueCents) ? cartValueCents : null,
      itemCount: Number.isFinite(itemCount) ? itemCount : null,
      selectedOrderDate: typeof selectedOrderDate === 'string' && DATE_RE.test(selectedOrderDate) ? selectedOrderDate : null,
      selectedOrderTime: typeof selectedOrderTime === 'string' && TIME_RE.test(selectedOrderTime) ? selectedOrderTime.slice(0, 5) : null,
      menuReference: typeof menuReference === 'string' && UUID_RE.test(menuReference) ? menuReference : null,
      device: ctx.device,
      route: ctx.route,
      internalReason: ctx.internalReason,
    })

    return applyInternalCookie(NextResponse.json({ ok: true }), req, ctx)
  } catch (e) {
    console.error('[checkout-funnel/track] capture failed (non-fatal):', e instanceof Error ? e.message : e)
    return NextResponse.json({ ok: false })
  }
}
