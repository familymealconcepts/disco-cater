import { NextRequest, NextResponse } from 'next/server'
import { loadDeliveryTimeWindow } from '../../../../lib/order/native-checkout'
import { waitUntil } from '@vercel/functions'
import { randomUUID } from 'node:crypto'
import Stripe from 'stripe'
import {
  getFmCustomerJwt, ensureFmAccount,
  updateCustomerSessionFmTokens, setCustomerFmReference,
} from '../../../../lib/customer-auth'
import { sanitizePhoneFields } from '../../../../lib/utils/phone'
import { sql } from '../../../../lib/db'
import { fmFetch } from '../../../../lib/fm-fetch'
import { applyRestaurantFundedDiscount, type ApplyResult } from '../../../../lib/promo-apply'
import { geocodeAddress } from '../../../../lib/geocode'
import { isDiscoNativeRestaurant } from '../../../../lib/order/native-checkout'
import { placeNativeCheckout } from '../../../../lib/order/native-place-checkout'
import { parseTaxExempt } from '../../../../lib/order/tax-exempt'
import { assertRestaurantOrderable, orderableErrorBody } from '../../../../lib/restaurant-orderable'
import { getCustomerSession } from '../../../../lib/customer-auth'
import { checkoutOptOutSource, optOutEmails, recordPrivacyOptOutEvents } from '../../../../lib/privacy-opt-out-events'
import { alertPaidOrderMissing } from '../../../../lib/order/missing-order-alert'
import { recordFunnelStage, recordFunnelRefusal } from '../../../../lib/checkout-funnel'
import { funnelRequestContext } from '../../../../lib/checkout-funnel-context'
import { fmRefusalCode, routeFromSourceOfOrder, type RefusalCode } from '../../../../lib/checkout-funnel-signals'
import { stampCheckoutContactOrderPlaced } from '../../../../lib/checkout-contacts'
import { ACQUISITION_COOKIE, parseAcquisitionCookie, recordOrderAcquisition, checkoutPagePath, sourceForCheckoutPage, recordCheckoutPath } from '../../../../lib/attribution'
import { checkDinerEmailDomain } from '../../../../lib/diner-email-domain'

export const runtime = 'nodejs'

const FM = process.env.FM_API_BASE_URL || 'https://api.familymeal.com'

function stripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) return null
  return new Stripe(key, { apiVersion: '2025-01-27.acacia' } as unknown as ConstructorParameters<typeof Stripe>[1])
}

// Pull the FM-created PaymentIntent id off the place response (nested under
// data.paymentDetails.stripePaymentIntentDto, or flat on some envelopes).
function extractPaymentIntentId(data: Record<string, unknown>): string {
  const fmInner = ((data?.data ?? data ?? {}) as Record<string, unknown>)
  const paymentDetails = (fmInner.paymentDetails ?? data.paymentDetails ?? {}) as Record<string, unknown>
  const stripeIntent = (paymentDetails.stripePaymentIntentDto ?? {}) as Record<string, unknown>
  const id = stripeIntent.paymentIntentId
  return typeof id === 'string' ? id : ''
}

// Delivery-address geocoding now uses the shared, Mapbox-preferred geocoder
// (lib/geocode) — the same one the native checkout uses — so both the FM-mirror
// and native paths geocode via a working provider instead of the disabled Google
// Geocoding API. Best-effort: nulls never block the order mirror.

// Read the restaurant's delivery time-window setting (deliveryOrderTimeWindows:
// 'exact' | '30_min' | '1_hour') from the FM public restaurant DTO — the
// authoritative, current value. Best-effort: null on any failure. Only fetched
// for DELIVERY orders; PICKUP always stores null (exact time).
async function fetchDeliveryTimeWindow(restaurantRef: string): Promise<string | null> {
  try {
    const res = await fetch(`${FM}/public-api/restaurants/${restaurantRef}`, { headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    const data = await res.json().catch(() => null)
    const w = data?.deliveryOrderTimeWindows
    return typeof w === 'string' && w ? w : null
  } catch (e) {
    console.error('[order/place] deliveryOrderTimeWindows fetch failed:', e instanceof Error ? e.message : e)
    return null
  }
}

// disco_orders.order_status CHECK set (001_disco_orders.sql).
const ALLOWED_STATUS = new Set([
  'CART', 'RESERVED', 'DUE', 'COMPLETED', 'CANCELED', 'REFUND',
  'PARTIAL_REFUND', 'EXPIRED', 'VOID', 'UNPAID', 'PAID',
])

// The checkout DTO sends orderDate as DD.MM.YYYY (lib/pricing/checkout.ts toFmDate);
// disco_orders.order_date is a Postgres DATE, so normalize to YYYY-MM-DD. Pass
// through if already ISO; null if unrecognized (then we skip the insert).
function toIsoDate(d: unknown): string | null {
  if (typeof d !== 'string' || !d.trim()) return null
  const s = d.trim()
  const dmy = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s)
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`
  return null
}

function num(v: unknown): number { const n = parseFloat(String(v ?? '')); return Number.isFinite(n) ? n : 0 }

// Pull the canonical money off the FM place response. FM nests the priced totals
// under data.checkoutPublicResponseDto (or directly under data) — read both.
function extractMoney(fmInner: Record<string, unknown>): { subtotal: number; total: number; fee: number } {
  const d = ((fmInner.checkoutPublicResponseDto as Record<string, unknown>) ?? fmInner) as Record<string, unknown>
  const subtotal = num(d.subtotal ?? d.subTotal)
  const total = num(d.total ?? d.totalAmount ?? d.transactionsTotal)
  const fee = num(d.fee ?? d.fees)
  return { subtotal, total, fee }
}

// Fire-and-forget mirror of a placed FM order into Neon (disco_orders +
// disco_stripe_payments + disco_order_items). Wrapped so any failure is logged
// and swallowed — the checkout flow is never affected. The FM place response is
// the source of truth; Neon is a mirror. source_of_order reflects the exact
// attribution sent to FM (FAMILYMEAL for 1P /order links, DISCO for 3P).
async function mirrorOrderToNeon(args: {
  restaurantRef: string
  orderRef: string
  placeBody: Record<string, unknown>
  fmData: unknown
  // When tax exempt, the actual charge (reduced PaymentIntent amount, in dollars)
  // — stored as the order total so the confirmation page + receipts match.
  taxExemptCharge?: number | null
  // Disco-only company name (not part of the FM payload).
  companyName?: string | null
  // Disco-only order note (e.g. "Include utensils") — not part of the FM payload.
  note?: string | null
  // Disco-only tax-exempt US state (not part of the FM payload).
  taxExemptState?: string | null
}): Promise<void> {
  try {
    const { restaurantRef, orderRef, placeBody } = args
    const fm = (args.fmData ?? {}) as Record<string, unknown>
    const fmInner = (fm.data ?? {}) as Record<string, unknown>
    const customer = (placeBody.customer ?? {}) as Record<string, unknown>

    const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v))

    // CheckoutDrawer nests the priced DTO (orderDate/orderTime/orderType + items)
    // under checkoutDetails — read from there, not the top level of the place body.
    const checkoutDetails = (placeBody.checkoutDetails ?? {}) as Record<string, unknown>

    const reference = str(fmInner.orderReference) || str(fm.orderReference) || str(orderRef) || randomUUID()
    const orderNumber = str(fmInner.orderNumber) || str(fm.orderNumber) // BIGINT, NOT NULL UNIQUE
    const customerEmail = str(customer.email)
    const orderDate = toIsoDate(checkoutDetails.orderDate)
    const orderTime = str(checkoutDetails.orderTime)
    const orderType = checkoutDetails.orderType === 'DELIVERY' || placeBody.deliveryAddress ? 'DELIVERY' : 'PICKUP'
    // Disco uses Expedite for all third-party delivery; PICKUP otherwise.
    const deliveryType = orderType === 'DELIVERY' ? 'THIRD_PARTY_DELIVERY' : 'PICKUP'
    // Persist the delivery address so the Expedite dropoff task (created at
    // confirm-payment) has a real destination.
    const da = (placeBody.deliveryAddress ?? {}) as Record<string, unknown>
    const daLine1 = str(da.addressLine1)
    const daLine2 = str(da.addressLine2)
    const daCity = str(da.city)
    const daState = str(da.state)
    const daZip = str(da.zipcode ?? da.zip)
    const statusRaw = String(fmInner.orderStatus ?? fm.orderStatus ?? fmInner.status ?? '').toUpperCase()
    const orderStatus = ALLOWED_STATUS.has(statusRaw) ? statusRaw : 'DUE'
    // Attribution: mirror EXACTLY what CheckoutDrawer sent to FM on
    // checkoutDetails.sourceoforder — "FAMILYMEAL" for the 1P /order/{slug} link
    // (no lead-gen fee) or "DISCO" for the 3P /restaurants/{slug} link. This used
    // to be hardcoded 'DISCO', so fee-free 1P orders showed a "3P" badge in the
    // portal/dashboard. Conservative default: anything not explicitly FAMILYMEAL
    // stays DISCO, so a real 3P order can never be mislabeled fee-free.
    const sourceOfOrder = String(checkoutDetails.sourceoforder ?? '').toUpperCase() === 'FAMILYMEAL' ? 'FAMILYMEAL' : 'DISCO'
    const money = extractMoney(fmInner)
    const { subtotal, fee } = money
    // Tax exempt → persist the reduced charge (matches the PaymentIntent + the
    // amount the customer is actually charged), not FM's tax-inclusive total.
    const total = args.taxExemptCharge != null ? args.taxExemptCharge : money.total
    // Tax-exempt id (Item 4) — sent on checkoutDetails; persisted so the
    // confirmation page, PDF, drawer, and emails can show it.
    const taxExemptId = str(checkoutDetails.taxExemptId)
    // Disco-only company name — never part of the FM DTO; mirror it here.
    const companyName = str(args.companyName)
    // Disco-only order note (utensils) — mirror onto disco_orders.note.
    const note = str(args.note)
    // Disco-only tax-exempt state — never part of the FM DTO; mirror it here.
    const taxExemptState = str(args.taxExemptState)
    // Headcount — FM has no order-level field, so it's sent on the place body
    // (or, where FM ever provides one, read off the FM payload). null when absent.
    const personsRaw = placeBody.headcount ?? checkoutDetails.headcount ?? fmInner.persons ?? fmInner.numberOfPeople
    const persons = Number.isInteger(Number(personsRaw)) && Number(personsRaw) > 0 ? Number(personsRaw) : null

    // FM creates the PaymentIntent during placement; its id is on the response.
    const paymentDetails = (fmInner.paymentDetails ?? fm.paymentDetails ?? {}) as Record<string, unknown>
    const stripeIntent = (paymentDetails.stripePaymentIntentDto ?? {}) as Record<string, unknown>
    const paymentIntentId = str(stripeIntent.paymentIntentId)

    // Items: the priced cart DTO (items[] with reference/name/count/price).
    const items = Array.isArray(checkoutDetails.items) ? (checkoutDetails.items as Record<string, unknown>[]) : []

    // Bail (no row) if any NOT-NULL-without-default column is missing — better
    // than a guaranteed constraint error. Logged so gaps are visible.
    if (!customerEmail || !restaurantRef || !orderDate || !orderTime || !orderNumber) {
      console.error('[order/place] Neon mirror skipped — missing required field', {
        orderNumber: orderNumber || null, restaurantRef: restaurantRef || null,
        hasEmail: !!customerEmail, hasDate: !!orderDate, hasTime: !!orderTime,
      })
      await alertPaidOrderMissing(reference, { orderNumber, restaurantReference: restaurantRef, total, why: 'missing required field' })
      return
    }

    // Geocode the delivery address so the Expedite dropoff task has accurate
    // lat/lng. Prefer coordinates the client already validated (Mapbox), else
    // geocode via Google. Best-effort — NULL when unavailable.
    let deliveryLat: number | null = null
    let deliveryLng: number | null = null
    if (orderType === 'DELIVERY') {
      const cLat = Number(da.latitude)
      const cLng = Number(da.longitude)
      if (Number.isFinite(cLat) && Number.isFinite(cLng) && (cLat !== 0 || cLng !== 0)) {
        deliveryLat = cLat; deliveryLng = cLng
      } else {
        const fullAddress = [daLine1, daLine2, daCity, daState, daZip].filter(Boolean).join(', ')
        const geo = await geocodeAddress(fullAddress)
        deliveryLat = geo.lat; deliveryLng = geo.lng
      }
    }

    // Snapshot the restaurant's delivery time-window setting so the confirmation
    // page + emails can render the delivery time as a range. DELIVERY only.
    // THE RESTAURANT'S OWN SETTING FIRST. This read FamilyMeal's public DTO
    // alone, which is the wrong authority for a converted restaurant: the
    // order page, the portal editors and now the email and PDF all read
    // disco_restaurant_overrides.delivery_order_time_windows, so snapshotting
    // FM's value here was the one source that could disagree with all of them.
    // FM stays as the fallback for a restaurant with no Disco overrides row,
    // so FM-backed behaviour is unchanged.
    const deliveryTimeWindow = orderType === 'DELIVERY'
      ? (await loadDeliveryTimeWindow(restaurantRef)) ?? (await fetchDeliveryTimeWindow(restaurantRef))
      : null

    // (a) disco_orders — upsert keyed by the FM order reference (== reference here),
    // DO UPDATE so retries refresh the money snapshot. RETURNING id for items.
    const orderRows = (await sql`
      INSERT INTO disco_orders (
        reference, order_number, order_status, order_type, delivery_type, source_of_order,
        restaurant_reference, customer_email, customer_first_name, customer_last_name, customer_phone,
        delivery_address_line1, delivery_address_line2, delivery_city, delivery_state, delivery_zip,
        delivery_lat, delivery_lng, delivery_time_window,
        order_date, order_time, subtotal, total, fee, tax_exempt_id, tax_exempt_state, company_name, note, persons, fm_order_reference, created_at, updated_at
      ) VALUES (
        ${reference}::uuid, ${orderNumber}::bigint, ${orderStatus}, ${orderType}, ${deliveryType}, ${sourceOfOrder},
        ${restaurantRef}::uuid, ${customerEmail}, ${str(customer.firstName)}, ${str(customer.lastName)}, ${str(customer.phoneNumber)},
        ${daLine1}, ${daLine2}, ${daCity}, ${daState}, ${daZip},
        ${deliveryLat}, ${deliveryLng}, ${deliveryTimeWindow},
        ${orderDate}::date, ${orderTime}::time, ${subtotal}, ${total}, ${fee}, ${taxExemptId}, ${taxExemptState}, ${companyName}, ${note || null}, ${persons}, ${reference}::uuid, NOW(), NOW()
      )
      ON CONFLICT (reference) DO UPDATE SET
        -- The mirror holds the authoritative wire value (what was sent to FM) and
        -- only ever runs at place time for this order, so correcting the label on
        -- a retry/race is safe and self-heals a row seeded with the wrong source.
        source_of_order = EXCLUDED.source_of_order,
        subtotal = EXCLUDED.subtotal, total = EXCLUDED.total, fee = EXCLUDED.fee,
        company_name = COALESCE(EXCLUDED.company_name, disco_orders.company_name),
        note = COALESCE(EXCLUDED.note, disco_orders.note),
        tax_exempt_state = COALESCE(EXCLUDED.tax_exempt_state, disco_orders.tax_exempt_state),
        order_status = EXCLUDED.order_status, fm_order_reference = EXCLUDED.fm_order_reference,
        delivery_type = EXCLUDED.delivery_type,
        delivery_address_line1 = COALESCE(EXCLUDED.delivery_address_line1, disco_orders.delivery_address_line1),
        delivery_address_line2 = COALESCE(EXCLUDED.delivery_address_line2, disco_orders.delivery_address_line2),
        delivery_city = COALESCE(EXCLUDED.delivery_city, disco_orders.delivery_city),
        delivery_state = COALESCE(EXCLUDED.delivery_state, disco_orders.delivery_state),
        delivery_zip = COALESCE(EXCLUDED.delivery_zip, disco_orders.delivery_zip),
        delivery_lat = COALESCE(EXCLUDED.delivery_lat, disco_orders.delivery_lat),
        delivery_lng = COALESCE(EXCLUDED.delivery_lng, disco_orders.delivery_lng),
        delivery_time_window = COALESCE(EXCLUDED.delivery_time_window, disco_orders.delivery_time_window),
        tax_exempt_id = COALESCE(EXCLUDED.tax_exempt_id, disco_orders.tax_exempt_id),
        persons = COALESCE(EXCLUDED.persons, disco_orders.persons), updated_at = NOW()
      RETURNING id
    `) as { id: number }[]
    const orderId = orderRows[0]?.id
    if (!orderId) return

    // (b) disco_stripe_payments — the PaymentIntent FM created for this order.
    // Status is INITIATED at place time: FM has CREATED the PI, but the card is
    // not charged until the separate confirm step. Writing 'SUCCEEDED' here (as
    // this did previously) was a lie for any order whose confirmation later failed
    // — it left failed PIs marked SUCCEEDED (Bug A). The real success signal is
    // FM's confirmPayment ('succeeded'), which /api/order/confirm-payment now
    // promotes to SUCCEEDED; on a hard decline the Stripe webhook sets FAILED.
    if (paymentIntentId) {
      await sql`
        INSERT INTO disco_stripe_payments (order_reference, restaurant_reference, stripe_payment_intent_id, status, total, created_at)
        VALUES (${reference}::uuid, ${restaurantRef}::uuid, ${paymentIntentId}, 'INITIATED', ${total}, NOW())
        ON CONFLICT (stripe_payment_intent_id) DO NOTHING
      `
    }

    // (c) disco_order_items — replace (no natural unique key for ON CONFLICT, so
    // delete-then-insert keeps the mirror idempotent across retries).
    if (items.length) {
      // Atomic replace so a failed insert can't leave the order with missing items (I4).
      const stmts = [sql`DELETE FROM disco_order_items WHERE order_id = ${orderId}`]
      for (const it of items) {
        const name = str(it.name) || str(it.reference) || 'Item'
        const qty = Math.max(1, Math.trunc(num(it.count ?? it.quantity) || 1))
        const unit = num(it.price)
        stmts.push(sql`
          INSERT INTO disco_order_items (order_id, meal_package_reference, name, quantity, price_per_unit, total_price, notes)
          VALUES (${orderId}, ${str(it.reference)}, ${name}, ${qty}, ${unit}, ${Math.round(unit * qty * 100) / 100},
                  ${str(it.note) || str(it.specialInstructions) || str(it.comment) || null})
        `)
      }
      await sql.transaction(stmts)
    }
  } catch (e) {
    // A paid FM order that failed to mirror can go invisible on Disco's side.
    // The confirm-payment fallback + the sync-fm-orders backstop may still recover
    // it, but make the failure loud rather than a swallowed console line.
    console.error('[order/place] Neon mirror failed:', e instanceof Error ? e.message : e)
    const fm = (args.fmData ?? {}) as Record<string, unknown>
    const inner = (fm.data ?? {}) as Record<string, unknown>
    const ref = String(inner.orderReference ?? fm.orderReference ?? args.orderRef ?? '') || null
    const n = String(inner.orderNumber ?? fm.orderNumber ?? '') || null
    await alertPaidOrderMissing(ref, { orderNumber: n, restaurantReference: args.restaurantRef, why: e instanceof Error ? e.message : String(e) })
  }
}

// ── EVERY REFUSAL IS RECORDED ON THE CHECKOUT FUNNEL (Peter, 2026-12-13) ──────
// Each refusal below names its code with refuse(); FamilyMeal's own refusals keep FamilyMeal's
// label (fm_<label>). POST records the code on the session's funnel row after the answer is
// decided, off the response path, so recording can never change what the diner is told. The
// codes are listed in lib/checkout-funnel-signals.ts.
interface PlaceRefusal { body: Record<string, unknown> | null; code: string | null }

function refuse(r: PlaceRefusal, code: RefusalCode, json: unknown, status: number): NextResponse {
  r.code = code
  return NextResponse.json(json, { status })
}

export async function POST(req: NextRequest) {
  const refusal: PlaceRefusal = { body: null, code: null }
  const res = await placeOrder(req, refusal)
  if (res.status >= 400) {
    const b = refusal.body
    const sessionId = typeof b?.funnelSessionId === 'string' ? b.funnelSessionId : ''
    const restaurantRef = typeof b?.restaurantRef === 'string' ? b.restaurantRef : ''
    if (sessionId && restaurantRef) {
      const code = refusal.code || `http_${res.status}`
      try {
        waitUntil(
          funnelRequestContext(req)
            .then((ctx) => recordFunnelRefusal({ sessionId, restaurantReference: restaurantRef, code, internalReason: ctx.internalReason }))
            .catch((e) => console.error('[order/place] funnel refusal capture failed (non-fatal):', e instanceof Error ? e.message : e)),
        )
      } catch (e) {
        console.error('[order/place] funnel refusal capture failed (non-fatal):', e instanceof Error ? e.message : e)
      }
    }
  }
  return res
}

// ORDER_PLACED, with who and what the session is (lib/checkout-funnel-context.ts). 1P/3P comes
// from the order's own source, the answer the order itself was attributed with.
function recordPlaced(req: NextRequest, sessionId: string, restaurantRef: string, orderReference: string, sourceOfOrder: unknown): Promise<void> {
  return funnelRequestContext(req).then((ctx) => recordFunnelStage({
    sessionId,
    restaurantReference: restaurantRef,
    stage: 'ORDER_PLACED',
    orderReference,
    device: ctx.device,
    route: routeFromSourceOfOrder(typeof sourceOfOrder === 'string' ? sourceOfOrder : null) ?? ctx.route,
    internalReason: ctx.internalReason,
  }))
}

async function placeOrder(req: NextRequest, refusal: PlaceRefusal): Promise<NextResponse> {
  try {
    const body = await req.json()
    refusal.body = body && typeof body === 'object' ? body : null

    // ── A DINER EMAIL THAT CAN'T RECEIVE MAIL IS REFUSED (lib/diner-email-domain.ts)
    // The email typed at checkout, unless it is the signed-in diner's own account
    // email (existing accounts are left as they are). Fails open on a lookup error.
    {
      const typed = String(body?.customer?.email ?? '').trim()
      if (typed) {
        const signedIn = await getCustomerSession(req).catch(() => null)
        if (!signedIn?.email || signedIn.email.toLowerCase() !== typed.toLowerCase()) {
          const check = await checkDinerEmailDomain(typed)
          if (!check.ok) return refuse(refusal, 'email_undeliverable', { error: check.error, suggestion: check.suggestion }, 400)
        }
      }
    }

    // ── 1P vs 3P FROM THE CHECKOUT PAGE (lib/attribution.ts) ────────────────
    // Decided here, before either branch, so the Disco-native placement, what
    // is sent to FamilyMeal for an FM-backed restaurant, and the Neon mirror
    // all carry the same answer. A page this cannot classify leaves the
    // drawer's own flag as it was.
    const checkoutPath = checkoutPagePath(req.headers.get('referer'), body?.checkoutPath)
    const pageSource = sourceForCheckoutPage(checkoutPath)
    // A browser ad opt-out (GPC header, or the switch the drawer reports), recorded against the
    // order email after placement (lib/privacy-opt-out-events.ts). Disco-only: never forwarded to FM.
    const optOutSource = checkoutOptOutSource(req.headers.get('sec-gpc'), body?.privacyOptOut)
    if (body && typeof body === 'object') {
      delete (body as Record<string, unknown>).privacyOptOut
      delete (body as Record<string, unknown>).checkoutPath
      if (pageSource) {
        const cdIn = ((body as Record<string, unknown>).checkoutDetails ?? {}) as Record<string, unknown>
        ;(body as Record<string, unknown>).checkoutDetails = { ...cdIn, sourceoforder: pageSource }
      }
    }

    // The gate, before EITHER branch below (native and FM-backed both pass
    // through here), and before any Stripe object is created — refusing after
    // a PaymentIntent exists would leave a charge intent for an order that
    // will never be placed. Read-only; see lib/restaurant-orderable.ts.
    if (body?.restaurantRef) {
      const orderable = await assertRestaurantOrderable(String(body.restaurantRef))
      if (!orderable.orderable) {
        const { body: errBody, status } = orderableErrorBody(orderable)
        return refuse(refusal, 'restaurant_not_orderable', errBody, status)
      }
    }

    // ── Disco-native path: place the order + create the Stripe destination charge
    // entirely in Neon/Stripe (zero FM). Native customers authenticate via the
    // Disco session (not an FM JWT). Returns the PaymentIntent client_secret for the
    // browser to confirm; the webhook flips RESERVED→DUE on success. ──
    if (body?.restaurantRef && await isDiscoNativeRestaurant(body.restaurantRef)) {
      const session = await getCustomerSession(req)
      if (!session?.email) {
        return refuse(refusal, 'signed_out', { error: 'Please log in to place your order.' }, 401)
      }
      const stripe = stripeClient()
      if (!stripe) return refuse(refusal, 'payment_unavailable', { error: 'Payment is temporarily unavailable.' }, 503)

      // Saved card (Disco vault): resolve the customer's default vault card
      // server-side — never trust client-supplied Stripe ids. The native PI is
      // created with THIS customer so the browser can confirm with the vault
      // PaymentMethod (which is attached to that same customer).
      let savedOpts: { customerId?: string; saveCard?: boolean } | undefined
      let savedPaymentMethodId: string | undefined
      if (body?.saveCard === true && body?.useSavedCard !== true) {
        // "Save this card for next time" (a new card only). Charge under the Stripe customer the diner's
        // saved cards already live under, if any, so all their cards share one customer; otherwise
        // placeAndPayNativeOrder resolves their usual one. The card is recorded in Disco's store by
        // /api/order/save-card once this payment has succeeded, never before.
        const existing = (await sql`
          SELECT stripe_customer_id FROM disco_customer_payment_methods
          WHERE customer_email = ${session.email} AND stripe_customer_id IS NOT NULL
          ORDER BY is_default DESC, created_at DESC LIMIT 1
        `.catch(() => [])) as Array<{ stripe_customer_id: string }>
        savedOpts = { ...(existing[0]?.stripe_customer_id ? { customerId: existing[0].stripe_customer_id } : {}), saveCard: true }
      }
      if (body?.useSavedCard === true) {
        const cardRows = (await sql`
          SELECT stripe_customer_id, stripe_payment_method_id
          FROM disco_customer_payment_methods
          WHERE customer_email = ${session.email} AND is_default = true
          LIMIT 1
        `) as Array<{ stripe_customer_id: string; stripe_payment_method_id: string }>
        const card = cardRows[0]
        if (!card?.stripe_customer_id || !card?.stripe_payment_method_id) {
          return refuse(refusal, 'no_saved_card', { error: 'No saved card on file. Please enter a card.' }, 400)
        }
        savedOpts = { customerId: card.stripe_customer_id }
        savedPaymentMethodId = card.stripe_payment_method_id
      }

      // Place natively via the shared helper (gates → items → delivery → priced
      // PaymentIntent-backed placement) — identical to Direct Entry so the two
      // money paths can't drift. Auth/email identity comes from the Disco
      // session, but the ORDER's customer name must be whatever the checkout
      // Contact field says — customers edit it to reflect who's actually
      // picking up/receiving the order, which can differ from their own
      // account name. Session name is only a fallback for the (rare) case the
      // Contact field is empty. This previously had the priority backwards
      // (session first), silently discarding every Contact-field edit for
      // native orders — FM-backed orders were never affected: FM's own
      // backend already sources the order's customer name from the request
      // body via a separate RestaurantCustomer record, never the account.
      const cd = (body?.checkoutDetails ?? {}) as Record<string, unknown>

      // ── TAX EXEMPTION, THE SAME WAY DIRECT ENTRY DOES IT ─────────────────────
      // placeNativeCheckout reads params.taxExempt — it does NOT look inside
      // checkoutDetails. This call passed neither, so on a Disco-native
      // restaurant the exemption was silently dropped: priceNativeOrder received
      // taxExempt:false and charged all three sales-tax components, while
      // CheckoutDrawer had already subtracted the tax from the total on screen
      // (displayTax = taxExemptApplied ? 0 : fm.tax). The customer was shown one
      // figure and charged a higher one, and tax_exempt_id/tax_exempt_state were
      // stored as NULL, so nothing recorded that they had ever claimed it.
      //
      // Same shared validator as /api/restaurant/orders/place (6-12 digits after
      // stripping separators, plus a required state) so the two checkout paths
      // cannot diverge on what counts as a valid exemption.
      const tx = parseTaxExempt({ ...(body as Record<string, unknown>), ...cd })
      if (!tx.ok) return refuse(refusal, 'tax_exempt_invalid', { error: tx.error }, 400)

      const outcome = await placeNativeCheckout({
        taxExempt: tx.applied,
        taxExemptId: tx.applied ? tx.id : null,
        taxExemptState: tx.applied ? tx.state : null,
        restaurantReference: body.restaurantRef,
        customerEmail: session.email,
        customerFirstName: body?.customer?.firstName ?? session.firstName ?? null,
        customerLastName: body?.customer?.lastName ?? session.lastName ?? null,
        customerPhone: body?.customer?.phoneNumber ?? null,
        checkoutDetails: cd,
        deliveryAddress: body?.deliveryAddress,
        note: body?.note ?? null,
        deliveryInstructions: (body?.deliveryInstructions ?? (body?.deliveryAddress as Record<string, unknown> | undefined)?.deliveryInstructions ?? null) as string | null,
        companyName: body?.companyName ?? null,
        headcount: (body?.headcount ?? cd.headcount ?? null) as number | null,
        // Restaurant-funded promo (M6): honored for native like FM's Path C. The
        // client sends this only for the marketplace flow (not Direct Entry).
        restaurantPromoCode: (body?.restaurantPromoCode ?? null) as string | null,
        // The signed-in diner's free-delivery promotion (lib/promotions/diner-promotions.ts).
        dinerPromotionEmail: session.email,
        stripe,
        savedOpts,
      })
      if (!outcome.ok) return refuse(refusal, outcome.code ?? 'server_error', { error: outcome.error }, outcome.status)
      const result = outcome.result

      // Funnel capture: ORDER_PLACED, linked via order_reference — this is the
      // join that turns raw abandonment volume into a conversion rate. Fire-
      // and-forget; cart/fulfillment snapshot is deliberately omitted here (the
      // upsert's COALESCE keeps whatever the earlier stages already captured).
      if (typeof body?.funnelSessionId === 'string' && body.funnelSessionId) {
        waitUntil(
          recordPlaced(req, body.funnelSessionId, body.restaurantRef, result.orderReference, cd.sourceoforder).catch((e) => console.error('[order/place] funnel capture failed (non-fatal):', e instanceof Error ? e.message : e)),
        )
        // Abandoned-checkout list (006_checkout_contacts.sql): this session
        // converted. Same session id, same fire-and-forget shape; a no-op when no
        // contact row was ever captured. Wrapped so even a synchronous throw cannot
        // reach the placement response.
        try {
          waitUntil(
            stampCheckoutContactOrderPlaced(body.funnelSessionId, body.restaurantRef)
              .catch((e) => console.error('[order/place] checkout-contact stamp failed (non-fatal):', e instanceof Error ? e.message : e)),
          )
        } catch (e) {
          console.error('[order/place] checkout-contact stamp failed (non-fatal):', e instanceof Error ? e.message : e)
        }
      }

      // How the customer found us. The order row already exists here
      // (placeNativeCheckout is awaited above), so this can fire immediately.
      // Best-effort by design: attribution is reporting metadata and must never
      // be able to fail or delay a placement.
      waitUntil(
        recordOrderAcquisition(sql, result.orderReference, parseAcquisitionCookie(req.cookies.get(ACQUISITION_COOKIE)?.value))
          .then(() => recordCheckoutPath(sql, result.orderReference, checkoutPath))
          .catch((e) => console.error('[order/place] acquisition capture failed (non-fatal):', e instanceof Error ? e.message : e)),
      )
      if (optOutSource) {
        waitUntil(recordPrivacyOptOutEvents({
          emails: optOutEmails(session.email, body?.customer?.email), kind: 'opt_out', source: optOutSource, orderRef: result.orderReference,
        }))
      }

      return NextResponse.json({
        native: true,
        orderReference: result.orderReference,
        orderNumber: result.orderNumber,
        paymentIntentId: result.paymentIntentId,
        clientSecret: result.clientSecret,
        withheld: result.withheld,
        breakdown: result.breakdown,
        // Present only for the saved-card flow — the browser confirms the native
        // PaymentIntent with this vault PaymentMethod (attached to the PI's customer).
        ...(savedPaymentMethodId ? { savedPaymentMethodId } : {}),
      })
    }

    // ── FM-BACKED ONLY. The native branch returned above without ever needing
    // an FM JWT, which is exactly why signup no longer creates an FM account.
    let token = await getFmCustomerJwt(req)
    // Vercel log: surface whether the FM JWT resolved (never log the token).
    console.log('[order/place] FM JWT present:', !!token)

    if (!token) {
      // First FM-backed order for a customer who signed up after FM
      // registration moved out of signup: create the FM account now. See
      // ensureFmAccount — it also covers the repeat case, where Disco created
      // the account on an earlier order and only needs a fresh JWT.
      const session = await getCustomerSession(req)
      if (session) {
        const linked = await ensureFmAccount({
          email: session.email, firstName: session.firstName, lastName: session.lastName,
          phoneNumber: null,
        })
        if (linked.ok) {
          token = linked.fm.authorization
          // Persist so /confirm-payment and the rest of this session reuse it
          // instead of minting again.
          await updateCustomerSessionFmTokens(session.sessionToken, linked.fm.authorization, linked.fm.refreshToken || null)
          await setCustomerFmReference(session.email, linked.fm.reference || null)
          console.log('[order/place] linked FM account on demand for this order')
        } else if (linked.reason === 'needs-signin') {
          // The email is already in FM under a password Disco does not know.
          // Signing in supplies the real one — the order UI renders this
          // message and already has a sign-in form.
          return refuse(refusal, 'signed_out', {
            error: 'Please sign in again to place this order — we need to confirm your FamilyMeal account.',
          }, 401)
        }
      }
    }

    if (!token) {
      console.warn('[order/place] No FM JWT — order will NOT be placed. Customer must be logged in with a valid FM session.')
      return refuse(refusal, 'signed_out', { error: 'Authentication required. Please log in again.' }, 401)
    }

    // taxExemptApplied / taxAmount are Disco-only directives — pull them OUT of the
    // body so they're never forwarded to FM (the rest of the body, including
    // checkoutDetails + customer, is proxied to FM untouched). FM keeps the tax in
    // its total/PaymentIntent; Disco subtracts it from the PI below. funnelSessionId
    // is the checkout-funnel-capture signal (lib/checkout-funnel.ts) — also
    // Disco-only, also never forwarded.
    const { restaurantRef, orderRef, taxExemptApplied, taxAmount, taxExemptState, companyName, note, restaurantPromoCode, serviceChargePct, funnelSessionId, ...placeBody } = body
    if (!restaurantRef || !orderRef) {
      return refuse(refusal, 'bad_request', { error: 'restaurantRef and orderRef required' }, 400)
    }

    // FM rejects formatted phone numbers ("Phone number has wrong format") — it
    // wants digits only (e.g. "732-239-7055" → "7322397055"). Recursively
    // sanitize every phone field anywhere in the place payload (customer /
    // deliveryAddress / checkoutDetails) before forwarding to FM. This mutates
    // placeBody in place, so the Neon mirror below also persists digits-only.
    sanitizePhoneFields(placeBody)

    const res = await fmFetch(`${FM}/api/v2/restaurants/${restaurantRef}/orders/${orderRef}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: token,
      },
      body: JSON.stringify(placeBody),
    })
    const data = await res.json()

    // FM nests the order under `data` on most responses; used below for the
    // tax-exempt recompute + PaymentIntent extraction.
    const fmInnerLog = (data?.data ?? data ?? {}) as Record<string, unknown>

    // Tax exempt → reduce the FM-created PaymentIntent by the tax amount BEFORE the
    // client calls /confirm-payment (FM charges whatever amount is on the PI). This
    // must run synchronously (awaited) so the reduced amount is live by the time the
    // next confirm call fires. Best-effort: a failure leaves the full PI in place
    // rather than blocking the order.
    let taxExemptCharge: number | null = null
    if (res.ok && taxExemptApplied === true) {
      // Recompute the tax SERVER-SIDE from FM's order response (don't trust the
      // client-supplied taxAmount). Fall back to the client value only if FM
      // didn't return tax fields.
      const taxDto = ((fmInnerLog.checkoutPublicResponseDto as Record<string, unknown>) ?? fmInnerLog) as Record<string, unknown>
      const serverTax = num(taxDto.stateSalesTaxInPrice) + num(taxDto.localSalesTaxInPrice) + num(taxDto.otherSalesTaxInPrice)
      const tax = serverTax > 0 ? serverTax : (Number(taxAmount) || 0)
      if (tax > 0) {
        const stripe = stripeClient()
        const paymentIntentId = extractPaymentIntentId(data)
        // Refuse to proceed if we can't reduce the PI — silently charging the full
        // tax-inclusive amount while the receipt shows tax-exempt is an overcharge.
        if (!stripe || !paymentIntentId) {
          console.error('[order/place] tax exempt requested but no Stripe key / PaymentIntent — refusing to overcharge')
          return refuse(refusal, 'tax_exempt_failed', { error: 'Tax exempt could not be applied. Please try again or proceed without tax exemption.' }, 502)
        }
        try {
          const pi = await stripe.paymentIntents.retrieve(paymentIntentId)
          const originalTotal = (pi.amount ?? 0) / 100 // authoritative charge amount (incl. tax), in dollars
          const newAmount = Math.max(0, Math.round((originalTotal - tax) * 100)) // integer cents
          await stripe.paymentIntents.update(paymentIntentId, { amount: newAmount })
          taxExemptCharge = newAmount / 100
          console.log(`[order/place] Tax exempt applied (serverTax=${serverTax}, used=${tax}) — PI from $${originalTotal.toFixed(2)} to $${taxExemptCharge.toFixed(2)}`)
        } catch (e) {
          console.error('[order/place] tax-exempt PI update failed:', e instanceof Error ? e.message : e)
          return refuse(refusal, 'tax_exempt_failed', { error: 'Tax exempt could not be applied. Please try again or proceed without tax exemption.' }, 502)
        }
      }
    }

    // Restaurant-funded promo (Path B): recompute FM's DISCOUNTED total + restaurant
    // transfer and adjust the FM-created PaymentIntent PRE-CHARGE — so the customer
    // is charged the discounted total and the restaurant's transfer is naturally
    // smaller (no refund/reversal). Skipped for tax-exempt orders (the PI was already
    // adjusted above; the promo self-check would fail — safe). A self-check failure
    // or un-mirrored tax rates → refuse rather than charge the wrong amount.
    let restaurantPromoApplied: ApplyResult | null = null
    if (res.ok && typeof restaurantPromoCode === 'string' && restaurantPromoCode.trim() && taxExemptApplied !== true) {
      const stripe = stripeClient()
      const paymentIntentId = extractPaymentIntentId(data)
      if (!stripe || !paymentIntentId) {
        console.error('[order/place] restaurant promo requested but no Stripe key / PaymentIntent — refusing to charge full price')
        return refuse(refusal, 'promo_failed', { error: 'Promo code could not be applied. Please remove it and try again.' }, 502)
      }
      const fmCheckout = ((fmInnerLog.checkoutPublicResponseDto as Record<string, unknown>) ?? fmInnerLog) as Record<string, unknown>
      try {
        const pb = placeBody as Record<string, unknown>
        const cust = (pb.customer ?? {}) as Record<string, unknown>
        const email = String(cust.email || pb.email || '').trim().toLowerCase()
        restaurantPromoApplied = await applyRestaurantFundedDiscount({
          stripe, paymentIntentId, restaurantRef, code: restaurantPromoCode.trim().toUpperCase(),
          serviceChargePct: Number(serviceChargePct) || 0,
          orderType: String(pb.orderType || '').toUpperCase() === 'DELIVERY' ? 'DELIVERY' : 'PICKUP',
          fmCheckout, orderRef, userEmail: email,
        })
      } catch (e) {
        console.error('[order/place] restaurant promo apply error:', e instanceof Error ? e.message : e)
        return refuse(refusal, 'promo_failed', { error: 'Promo code could not be applied. Please remove it and try again.' }, 502)
      }
      if (!restaurantPromoApplied.applied) {
        console.error('[order/place] restaurant promo NOT applied:', restaurantPromoApplied.reason, 'code', restaurantPromoCode)
        return refuse(refusal, 'promo_failed', { error: 'Promo code could not be applied. Please remove it and try again.' }, 502)
      }
      console.log(`[order/place] restaurant promo ${restaurantPromoCode} applied (${restaurantPromoApplied.moneyFlow}): charge $${restaurantPromoApplied.newAmount?.toFixed(2)}, transfer ${restaurantPromoApplied.newTransfer != null ? '$' + restaurantPromoApplied.newTransfer.toFixed(2) : 'n/a'}`)
    }

    // Mirror into Neon only after FM accepted the order. Fire-and-forget via
    // waitUntil — non-blocking and never affects the response below.
    if (res.ok) {
      // CHAINED, not parallel: mirrorOrderToNeon is what INSERTs the
      // disco_orders row, so the acquisition UPDATE has to wait for it or it
      // would match zero rows and lose the capture silently. Still entirely
      // off the response path, and a mirror failure skips it rather than
      // surfacing a second error.
      const acq = parseAcquisitionCookie(req.cookies.get(ACQUISITION_COOKIE)?.value)
      waitUntil(mirrorOrderToNeon({ restaurantRef, orderRef, placeBody, fmData: data, taxExemptCharge, companyName: typeof companyName === 'string' ? companyName : null, taxExemptState: typeof taxExemptState === 'string' ? taxExemptState : null, note: typeof note === 'string' ? note : null })
        .then(() => recordOrderAcquisition(sql, orderRef, acq))
        .then(() => recordCheckoutPath(sql, orderRef, checkoutPath))
        .catch((e) => console.error('[order/place] mirror/acquisition failed (non-fatal):', e instanceof Error ? e.message : e)))

      // The order email, and the signed-in diner's too when they differ (someone ordering for a
      // colleague is the one whose browser opted out).
      if (optOutSource) {
        const cust = ((placeBody as Record<string, unknown>).customer ?? {}) as Record<string, unknown>
        const signedIn = await getCustomerSession(req).catch(() => null)
        waitUntil(recordPrivacyOptOutEvents({
          emails: optOutEmails(cust.email, signedIn?.email), kind: 'opt_out', source: optOutSource, orderRef: String(orderRef),
        }))
      }

      // Funnel capture: ORDER_PLACED, linked via order_reference (orderRef is
      // the FM order reference — same value mirrorOrderToNeon persists onto
      // disco_orders.reference). Fire-and-forget; cart/fulfillment snapshot
      // deliberately omitted (the upsert's COALESCE keeps the earlier stages').
      if (typeof funnelSessionId === 'string' && funnelSessionId) {
        waitUntil(
          recordPlaced(req, funnelSessionId, restaurantRef, orderRef, ((placeBody as Record<string, unknown>).checkoutDetails as Record<string, unknown> | undefined)?.sourceoforder).catch((e) => console.error('[order/place] funnel capture failed (non-fatal):', e instanceof Error ? e.message : e)),
        )
        // Abandoned-checkout list: this session converted (see the native path above).
        try {
          waitUntil(
            stampCheckoutContactOrderPlaced(funnelSessionId, restaurantRef)
              .catch((e) => console.error('[order/place] checkout-contact stamp failed (non-fatal):', e instanceof Error ? e.message : e)),
          )
        } catch (e) {
          console.error('[order/place] checkout-contact stamp failed (non-fatal):', e instanceof Error ? e.message : e)
        }
      }
    }

    // Surface the tax-exempt-adjusted charge so the frontend knows the real amount.
    if (taxExemptCharge != null && data && typeof data === 'object' && !Array.isArray(data)) {
      data.taxExemptApplied = true
      data.taxExemptCharge = taxExemptCharge
    }
    // Surface the restaurant-funded promo result so the confirmation UI shows the
    // discounted charge (the PI was adjusted pre-charge; confirm charges this).
    if (restaurantPromoApplied?.applied && data && typeof data === 'object' && !Array.isArray(data)) {
      data.restaurantPromoApplied = true
      data.restaurantPromoCharge = restaurantPromoApplied.newAmount
      data.restaurantPromoDiscountPct = restaurantPromoApplied.discountPct
    }

    // FamilyMeal refused: keep its own reason (its `label`) as the funnel's refusal code.
    if (!res.ok) refusal.code = fmRefusalCode(data, res.status)
    return NextResponse.json(data, { status: res.status })
  } catch (e) {
    // DIAGNOSTIC: surface the real error instead of swallowing it. The previous
    // empty catch hid FM/JSON failures behind a bare 500, making live order
    // failures impossible to diagnose. Log the full error + return its message.
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[order/place] FAILED:', detail, e instanceof Error ? e.stack : '')
    return refuse(refusal, 'server_error', { error: 'Failed to place order', detail }, 500)
  }
}
