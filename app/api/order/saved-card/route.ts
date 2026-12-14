import { NextRequest, NextResponse } from 'next/server'
import { getToken } from '../../../../lib/auth'
import { isDiscoNativeRestaurant } from '../../../../lib/order/native-checkout'

const FM = process.env.FM_API_BASE_URL || 'https://api.familymeal.com'

export async function GET(req: NextRequest) {
  try {
    const token = getToken(req)
    if (!token) return NextResponse.json({ error: 'Please sign in or create an account to use a saved card.' }, { status: 401 })

    // A card saved with FamilyMeal (its Stripe customer's default source) can only be charged
    // through FamilyMeal's own checkout. A Disco-native restaurant's checkout charges cards from
    // Disco's own store only (disco_customer_payment_methods, read by /api/order/saved-card-disco),
    // and /api/order/place refuses useSavedCard there with no_saved_card when that store has none.
    // Offering the FamilyMeal card at a native restaurant therefore guaranteed a refusal after the
    // diner picked it (Almost Home Lincroft, 2026-12-14). Same test the order routes branch on, so
    // what is offered and what placement accepts can't disagree: at a native restaurant there is
    // no FamilyMeal card to offer.
    const restaurantRef = req.nextUrl.searchParams.get('restaurantRef') || ''
    if (restaurantRef && await isDiscoNativeRestaurant(restaurantRef)) return NextResponse.json(null)

    const res = await fetch(`${FM}/api/users/payment/defaultSource`, {
      headers: { Accept: 'application/json', Authorization: token },
    })
    if (res.status === 401) return NextResponse.json({ error: 'Please sign in or create an account to use a saved card.' }, { status: 401 })
    // FM 404 (and sometimes 204) = no card on file. That's the empty state, not
    // an error — return 200 null so the page renders a fresh Stripe Element
    // (matches fm-payment-source/route.ts).
    if (res.status === 404 || res.status === 204) return NextResponse.json(null)
    if (!res.ok) return NextResponse.json({ error: 'Failed to fetch saved card' }, { status: res.status })
    const text = await res.text()
    return NextResponse.json(text ? JSON.parse(text) : null)
  } catch {
    return NextResponse.json({ error: 'Failed to fetch saved card' }, { status: 500 })
  }
}
