// What a funnel write knows about the request itself: the device, 1P/3P and whether it is the
// team's own traffic. Shared by the three routes that write the funnel (/api/checkout-funnel/track,
// /api/order/init, /api/order/place) so all three answer the same way. The rules are in
// lib/checkout-funnel-signals.ts; this file only reads the request.
//
// Never throws, and never stands in a customer's way: an identity lookup that fails is simply not
// counted as team (the row stays a customer's), the same direction GA4 errs in.
import type { NextRequest, NextResponse } from 'next/server'
import { getCustomerSession } from './customer-auth'
import { isVerifiedSuperAdminRequest } from './admin-auth'
import { verifiedFmClaims } from './fm-token-verify'
import { fmTokenEmail } from './fm-portal-clearance'
import { checkoutPagePath } from './attribution'
import {
  type FunnelDevice, type FunnelRoute, type InternalReason,
  deviceFromUserAgent, routeFromPagePath, isTeamEmail, isAutomated, hasInternalCookie,
  internalTrafficCookie, INTERNAL_COOKIE,
} from './checkout-funnel-signals'

export interface FunnelRequestContext {
  device: FunnelDevice | null
  route: FunnelRoute | null
  internalReason: InternalReason | null
  /** True when a team sign-in was found on a browser not yet marked: the caller sets the cookie. */
  markBrowser: boolean
}

export async function funnelRequestContext(
  req: NextRequest,
  opts: { clientWebdriver?: unknown; bodyPath?: unknown } = {},
): Promise<FunnelRequestContext> {
  const ua = req.headers.get('user-agent')
  const device = deviceFromUserAgent(ua)
  const route = routeFromPagePath(checkoutPagePath(req.headers.get('referer'), opts.bodyPath))

  // 1. The browser is already marked (NM OS's team browser page, or ?internal=1) -- GA4's own test.
  if (hasInternalCookie(req.cookies.get(INTERNAL_COOKIE)?.value)) {
    return { device, route, internalReason: 'team_browser', markBrowser: false }
  }
  // 2. A Super Admin is signed in on this browser (verified, not just a cookie that exists).
  //    Cookie checks first so a diner with neither cookie never costs a lookup.
  try {
    if (req.cookies.get('fm_admin_token')?.value && await isVerifiedSuperAdminRequest(req)) {
      return { device, route, internalReason: 'super_admin', markBrowser: true }
    }
  } catch { /* not counted as team */ }
  // 3. A team account is signed in: the diner session, or the restaurant portal (e.g. the master
  //    password) -- @discocater.com or @familymeal.com only.
  try {
    if (req.cookies.get('disco_customer_token')?.value) {
      const session = await getCustomerSession(req)
      if (isTeamEmail(session?.email)) return { device, route, internalReason: 'team_account', markBrowser: true }
    }
    const portalToken = req.cookies.get('fm_restaurant_token')?.value
    if (portalToken && isTeamEmail(fmTokenEmail(portalToken)) && await verifiedFmClaims(portalToken)) {
      return { device, route, internalReason: 'team_account', markBrowser: true }
    }
  } catch { /* not counted as team */ }
  // 4. An automated browser (Playwright and the like report it themselves). Not marked with the
  //    cookie: each automated run starts with an empty browser anyway.
  if (isAutomated(opts.clientWebdriver, ua)) {
    return { device, route, internalReason: 'automated', markBrowser: false }
  }
  return { device, route, internalReason: null, markBrowser: false }
}

/** Marks this browser as the team's from now on (GA4, Clarity, RB2B, Apollo and the ad tags too). */
export function applyInternalCookie(res: NextResponse, req: NextRequest, ctx: FunnelRequestContext): NextResponse {
  if (ctx.markBrowser) res.headers.append('Set-Cookie', internalTrafficCookie(req.nextUrl.hostname))
  return res
}
