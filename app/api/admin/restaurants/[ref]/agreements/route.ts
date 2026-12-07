import { NextRequest, NextResponse } from 'next/server'
import { verifySuperAdmin } from '../../../../../../lib/admin-auth'
import { getMerchantAgreements } from '../../../../../../lib/legal/merchant-agreements'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/admin/restaurants/{ref}/agreements — Super Admin only. What this restaurant's
// merchant accepted at onboarding: the Merchant Order Form (exact text shown, its hash,
// version and rates), the Terms and the Privacy Policy (version label + deployed commit),
// who accepted, and when. Read-only. ?format=text returns the Order Form as shown.
// Restaurants onboarded before 2026-12-07 have no rows: nothing was recorded then.
export async function GET(req: NextRequest, { params }: { params: Promise<{ ref: string }> }) {
  const admin = await verifySuperAdmin()
  if (!admin.ok) return NextResponse.json({ error: 'Not authenticated' }, { status: admin.status })
  const { ref } = await params
  const rows = await getMerchantAgreements(ref)
  if (req.nextUrl.searchParams.get('format') === 'text') {
    const form = [...rows].reverse().find(r => r.document === 'merchant_order_form')
    if (!form?.content_text) return new NextResponse('No Merchant Order Form acceptance is recorded for this restaurant.\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    const header = [
      `Restaurant: ${ref}`,
      `Accepted by: ${form.accepted_by_name ?? ''} <${form.accepted_by_email}>`,
      `Accepted at (server): ${new Date(form.accepted_at).toISOString()}`,
      `Box ticked (browser clock): ${form.client_accepted_at ? new Date(form.client_accepted_at).toISOString() : 'not recorded'}`,
      `Joined Marketplace at onboarding: ${form.joined_marketplace ? 'yes' : 'no'}`,
      `SHA-256 of the text below: ${form.content_sha256}`,
      '', '-----', '',
    ].join('\n')
    return new NextResponse(header + form.content_text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }
  return NextResponse.json({ restaurantReference: ref, agreements: rows })
}
