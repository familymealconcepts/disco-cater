import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { sql, runCustomerPaymentMethodMigrations } from '../../../../lib/db'
import { getCustomerSession } from '../../../../lib/customer-auth'

export const runtime = 'nodejs'

// "Save this card for next time" at checkout, second half.
//
// The first half is the PaymentIntent: when the diner ticks the box, /api/order/place creates it with
// setup_future_usage, so Stripe itself attaches the card to the diner's Stripe customer once the payment
// succeeds. This route then records that card in Disco's card store (disco_customer_payment_methods,
// the same table the account page's Payment section manages), so the next checkout offers it.
//
// Nothing is taken from the browser but the order reference. Everything else is read back from Stripe
// and checked: the payment succeeded, it was created with the diner's consent to save (metadata
// saveCard=1, set only when they ticked the box), the order belongs to the signed-in diner, and Stripe
// really did attach the card to the payment's customer. Card numbers never reach Disco: only Stripe's
// ids and the brand, last four and expiry, exactly as the account page stores them.
//
// The newly saved card becomes the default, so it is the one pre-selected next time. Saving a card that
// is already in the store (same brand, last four and expiry) updates that entry instead of adding a twin.

function stripeClient() {
  return new Stripe(
    process.env.STRIPE_SECRET_KEY || '',
    { apiVersion: '2025-01-27.acacia' } as unknown as ConstructorParameters<typeof Stripe>[1],
  )
}

export async function POST(req: NextRequest) {
  try {
    const session = await getCustomerSession(req)
    if (!session?.email) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const email = session.email

    let body: Record<string, unknown>
    try { body = await req.json() } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }) }
    const orderReference = String(body?.orderReference || '').trim()
    if (!/^[0-9a-f-]{36}$/i.test(orderReference)) return NextResponse.json({ error: 'orderReference is required' }, { status: 400 })
    if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ error: 'Payments are not configured.' }, { status: 500 })

    // The order must be this diner's.
    const orders = (await sql`
      SELECT customer_email FROM disco_orders WHERE reference = ${orderReference}::uuid LIMIT 1
    `) as Array<{ customer_email: string | null }>
    if (!orders[0] || String(orders[0].customer_email || '').toLowerCase() !== email.toLowerCase()) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    }
    const pays = (await sql`
      SELECT stripe_payment_intent_id FROM disco_stripe_payments
      WHERE order_reference = ${orderReference}::uuid AND stripe_payment_intent_id IS NOT NULL
      ORDER BY created_at DESC LIMIT 1
    `) as Array<{ stripe_payment_intent_id: string }>
    if (!pays[0]) return NextResponse.json({ error: 'No payment for this order' }, { status: 404 })

    const stripe = stripeClient()
    const pi = await stripe.paymentIntents.retrieve(pays[0].stripe_payment_intent_id, { expand: ['payment_method'] })
    if (pi.status !== 'succeeded') return NextResponse.json({ error: 'Payment has not succeeded' }, { status: 409 })
    if (pi.metadata?.saveCard !== '1' || !pi.setup_future_usage) return NextResponse.json({ error: 'Saving was not requested for this payment' }, { status: 409 })
    const customerId = typeof pi.customer === 'string' ? pi.customer : pi.customer?.id
    const pm = pi.payment_method && typeof pi.payment_method !== 'string' ? pi.payment_method : null
    const pmCustomer = pm ? (typeof pm.customer === 'string' ? pm.customer : pm.customer?.id) : null
    if (!customerId || !pm || pm.type !== 'card' || pmCustomer !== customerId) {
      return NextResponse.json({ error: 'The card was not saved by Stripe' }, { status: 409 })
    }
    const card = pm.card

    try { await runCustomerPaymentMethodMigrations() } catch (e) { console.error('[save-card] migration warning (non-fatal):', e) }

    // Already recorded (a retried call): nothing to do.
    const same = (await sql`
      SELECT id FROM disco_customer_payment_methods WHERE customer_email = ${email} AND stripe_payment_method_id = ${pm.id} LIMIT 1
    `) as Array<{ id: number }>
    if (same[0]) return NextResponse.json({ ok: true, saved: false, reason: 'already saved' })

    // The same card saved before (brand, last four, expiry): point that entry at the new Stripe card.
    const twin = (await sql`
      SELECT id FROM disco_customer_payment_methods
      WHERE customer_email = ${email} AND card_brand = ${card?.brand ?? null} AND card_last4 = ${card?.last4 ?? null}
        AND card_exp_month = ${card?.exp_month ?? null} AND card_exp_year = ${card?.exp_year ?? null}
      LIMIT 1
    `) as Array<{ id: number }>

    await sql`UPDATE disco_customer_payment_methods SET is_default = false WHERE customer_email = ${email}`
    if (twin[0]) {
      await sql`
        UPDATE disco_customer_payment_methods
        SET stripe_customer_id = ${customerId}, stripe_payment_method_id = ${pm.id}, is_default = true, updated_at = NOW()
        WHERE id = ${twin[0].id}
      `
      return NextResponse.json({ ok: true, saved: true, replaced: true })
    }
    await sql`
      INSERT INTO disco_customer_payment_methods (
        customer_email, fm_user_reference, stripe_customer_id, stripe_payment_method_id,
        card_brand, card_last4, card_exp_month, card_exp_year, is_default
      ) VALUES (
        ${email}, ${null}, ${customerId}, ${pm.id},
        ${card?.brand ?? null}, ${card?.last4 ?? null}, ${card?.exp_month ?? null}, ${card?.exp_year ?? null}, true
      )
    `
    return NextResponse.json({ ok: true, saved: true }, { status: 201 })
  } catch (err) {
    console.error('[save-card]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not save card' }, { status: 500 })
  }
}
