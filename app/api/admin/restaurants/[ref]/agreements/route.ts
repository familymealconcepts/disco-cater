import { NextRequest, NextResponse } from 'next/server'
import { verifySuperAdmin } from '../../../../../../lib/admin-auth'
import { getMerchantAgreements } from '../../../../../../lib/legal/merchant-agreements'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/admin/restaurants/{ref}/agreements — Super Admin only. The background record from
// this restaurant's onboarding: Terms + Privacy accepted (the step-3 checkbox; version label +
// deployed commit) and the Merchant Order Form shown on the Marketplace step (exact text, hash,
// version, rates), the Join/Skip choice, who, and when. Read-only.
// ?format=text returns the Order Form text as shown.
// Locations added later by copying one have no rows of their own: Peter, 7 Dec 2026 — the
// original location's record covers them.
// Restaurants onboarded before 2026-12-07 have no rows: nothing was recorded then.
export async function GET(req: NextRequest, { params }: { params: Promise<{ ref: string }> }) {
  const admin = await verifySuperAdmin()
  if (!admin.ok) return NextResponse.json({ error: 'Not authenticated' }, { status: admin.status })
  const { ref } = await params
  const rows = await getMerchantAgreements(ref)
  if (req.nextUrl.searchParams.get('format') === 'text') {
    const form = [...rows].reverse().find(r => r.document === 'merchant_order_form')
    if (!form?.content_text) return new NextResponse('No Merchant Order Form record for this restaurant.\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    const header = [
      `Restaurant: ${ref}`,
      `Merchant: ${form.accepted_by_name ?? ''} <${form.accepted_by_email}>`,
      `Onboarding completed (server): ${new Date(form.accepted_at).toISOString()}`,
      `Marketplace step shown (browser clock): ${form.client_accepted_at ? new Date(form.client_accepted_at).toISOString() : 'not recorded'}`,
      `Marketplace step choice: ${form.joined_marketplace ? 'Join Marketplace' : 'Skip for now'}`,
      `SHA-256 of the text below: ${form.content_sha256}`,
      '', '-----', '',
    ].join('\n')
    return new NextResponse(header + form.content_text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }
  return NextResponse.json({ restaurantReference: ref, agreements: rows })
}
