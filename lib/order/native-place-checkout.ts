import type Stripe from 'stripe'
import { repriceCartFromMenu } from './native-cart-reprice'
import {
  fmItemsToNativeCart, isNativeOrderingOpen, isNativeDateClosed, isNativeDailyCapReached,
  isNativeDateTimeValid, findCategoryLeadBreaches, loadThirdPartyShiftMinutes, loadRestaurantServiceChargePct, loadMenuFulfillmentAvailability, loadMenuOrderMinimums, loadMenuIsThirdPartyDelivery,
  cartSubtotal, placeAndPayNativeOrder, placeNativeInvoiceOrder,
  priceNativeCart, resolveCartMenuReference, type NativePlaceAndPayResult, type NativeInvoiceResult, type NativePlaceInput,
  type NativeDeliveryAddressInput,
} from './native-checkout'
import { effectiveOrderMinimum, orderMinimumMessage } from './platform-minimums'
import { checkItemInventoryAvailability } from './native-inventory'
import { checkCartMinimums } from './native-minimums'
import type { RefusalCode } from '../checkout-funnel-signals'
import { readyTimeForSlot } from '../scheduling/cutoffs'
import { findActivatedFreeDelivery, reserveForOrder, releaseReservation, finalizeForOrder } from '../promotions/diner-promotions'
import {
  reserveNativeRestaurantPromoUse, finalizeNativeRestaurantPromoUse, releaseNativeRestaurantPromoUse,
  type NativePromoResolution,
} from '../promo-native'

export type NativeCheckoutOutcome =
  | { ok: true; result: NativePlaceAndPayResult }
  | { ok: false; status: number; error: string; code: RefusalCode }

export type NativeInvoiceCheckoutOutcome =
  | { ok: true; result: NativeInvoiceResult }
  | { ok: false; status: number; error: string; code: RefusalCode }

export interface NativeCheckoutParams {
  restaurantReference: string
  customerEmail: string
  customerFirstName?: string | null
  customerLastName?: string | null
  customerPhone?: string | null
  // The priced checkout DTO — orderDate (DD.MM.YYYY or ISO), orderTime, orderType,
  // tips, tipsType, items — exactly as CheckoutDrawer sends it.
  checkoutDetails: Record<string, unknown>
  deliveryAddress?: unknown
  note?: string | null
  deliveryInstructions?: string | null
  companyName?: string | null
  headcount?: number | null
  // Restaurant-funded promo code (M6). Applied only when it resolves to a valid
  // RESTAURANT-funded percent code for this restaurant; otherwise ignored.
  restaurantPromoCode?: string | null
  /** Tax exemption for this order — see lib/order/tax-exempt.ts. */
  taxExempt?: boolean
  taxExemptId?: string | null
  taxExemptState?: string | null
  stripe: Stripe
  /** customerId: the Stripe customer to charge under (a saved card's own). saveCard: the diner ticked
   *  "Save this card for next time" (setup_future_usage on the PaymentIntent; see placeAndPayNativeOrder). */
  savedOpts?: { customerId?: string; saveCard?: boolean }
  /**
   * Staff placed this on a customer's behalf. Set ONLY by
   * /api/restaurant/orders/place, the direct-entry route; the customer route
   * /api/order/place leaves it undefined. See NativePlaceInput.isDirectEntry for
   * why this travels as a parameter rather than being sniffed from the session.
   *
   * Carried identically by BOTH money paths below — placeNativeCheckout (card)
   * and placeNativeInvoiceCheckout (invoice) — because they share this params
   * object and the same buildNativeOrder prelude. The invoice path is the newer
   * of the two and was verified independently rather than assumed to inherit it.
   */
  isDirectEntry?: boolean
  /**
   * The SIGNED-IN diner's email, for their "Free delivery" promotion (lib/promotions/diner-promotions.ts).
   * Set ONLY by the diner's own checkout (/api/order/place, from the session) — never by direct entry
   * or the restaurant's invoice path, so a promotion is only ever used by the account it was given to.
   */
  dinerPromotionEmail?: string | null
}

interface BuiltNativeOrder { input: NativePlaceInput; promo: NativePromoResolution | null; freeDeliveryPromotionId: number | null }
// code: the checkout funnel's refusal code (lib/checkout-funnel-signals.ts), for /api/order/place to
// record. Never shown to the diner; error is still the message.
type BuildOutcome = { ok: true; built: BuiltNativeOrder } | { ok: false; status: number; error: string; code: RefusalCode }

// Shared prelude for BOTH native money paths (card charge + invoice): the
// ordering-open / closed-date gates, authoritative fulfillment + delivery fee, item
// mapping, and restaurant-funded promo resolution. Producing the SAME NativePlaceInput
// for both paths is what keeps them from drifting. Callers pick the terminal action.
async function buildNativePlaceInput(params: NativeCheckoutParams): Promise<BuildOutcome> {
  const ref = params.restaurantReference
  const cd = params.checkoutDetails || {}

  // Online-ordering hard gate: a paused restaurant can never take an order.
  if (!(await isNativeOrderingOpen(ref))) {
    return { ok: false, status: 403, error: 'This restaurant is not currently accepting online orders.', code: 'ordering_off' }
  }
  // Closed-date backup for the Closed Days / Holidays block.
  const rawDate = String(cd.orderDate ?? '')
  const dmDate = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(rawDate)
  const orderDate = dmDate ? `${dmDate[3]}-${dmDate[2]}-${dmDate[1]}` : rawDate
  if (await isNativeDateClosed(ref, orderDate)) {
    return { ok: false, status: 403, error: 'This restaurant is closed on the selected date.', code: 'closed_date' }
  }

  // Items (and the menu they're tagged to) are resolved BEFORE the cap/date-time
  // gates below, not after, so those gates validate against the menu the order
  // actually claims — a direct API call could otherwise name a wide-open menu's
  // reference while its items are really from one with a tighter cutoff.
  const clientItems = fmItemsToNativeCart(cd.items as Parameters<typeof fmItemsToNativeCart>[0])

  // ── EVERY PRICE COMES FROM THE MENU, NOT FROM THE REQUEST ─────────────────
  // Until this call the subtotal was computed from the `price` fields in the
  // posted cart and nothing ever re-read disco_menu_items, so the amount charged
  // was whatever the request said. Same reasoning as the date and menu gates
  // just below: the picker only hides invalid options, it does not stop a direct
  // API call from sending its own. See lib/order/native-cart-reprice.ts.
  const repriced = await repriceCartFromMenu(ref, clientItems)
  if (!repriced.ok) return { ok: false, status: repriced.status, error: repriced.error, code: 'item_unavailable' }
  if (repriced.corrected > 0) {
    // Not fatal — the menu price is simply used. Logged because a mismatch is
    // either a stale cart or someone sending their own prices, and both are
    // worth being able to see.
    console.warn(`[native-place-checkout] cart prices did not match the menu; used the menu's: restaurant=${ref} corrections=${repriced.corrected}`)
  }
  const items = repriced.items
  const menuReference = resolveCartMenuReference(items)

  // Daily order-capacity gate (max_orders_per_day) — checked right after the
  // date-level gates, before any pricing/promo/delivery work happens.
  if (await isNativeDailyCapReached(ref, orderDate, menuReference)) {
    return { ok: false, status: 409, error: 'This restaurant has reached its maximum number of orders for the selected date. Please choose a different date.', code: 'daily_cap' }
  }
  // Re-validate the requested date+time against the SAME scheduling rules the
  // checkout UI enforces (lead time, day-of-week window, Custom date-range
  // availability, skipped days) — the picker only hides invalid options, it
  // doesn't stop a direct API call from requesting one.
  const orderTime = String(cd.orderTime ?? '')
  const orderTypeRaw = String(cd.orderType ?? (params.deliveryAddress ? 'DELIVERY' : 'PICKUP'))
  // Normalized once here rather than re-derived per gate — the date/time gate
  // just below, the order-minimum gate and the fulfillment-availability gate
  // further down all need it.
  const requestedOrderType: 'DELIVERY' | 'PICKUP' = orderTypeRaw === 'DELIVERY' ? 'DELIVERY' : 'PICKUP'
  // ── THIRD-PARTY DELIVERY SHIFT ────────────────────────────────────────────
  // "Shift third-party delivery times by 30 minutes": orderTime is then the
  // DELIVERY time and every gate below judges its food-ready time. Resolved from
  // the menu itself for EVERY caller — customer checkout, the 1P link, staff
  // direct entry and the invoice path all come through here — so direct entry
  // knows the menu is third-party without trusting the request.
  const shiftMinutes = requestedOrderType === 'DELIVERY' ? await loadThirdPartyShiftMinutes(ref, menuReference) : 0
  const readyTime = readyTimeForSlot(orderTime, shiftMinutes)
  // ── PER-CATEGORY LEAD TIME: THE EXEMPTION IS NAMED, NOT INFERRED ──────────
  // Staff direct entry is exempt (Peter's ruling: the rule protects the
  // kitchen's prep time, and staff taking a phone order are the kitchen). It is
  // passed as a flag rather than expressed by withholding itemReferences,
  // because this prelude is shared by BOTH money paths and by both the customer
  // and direct-entry routes — an exemption that worked by omission would have
  // been one refactor away from exempting everybody. Every OTHER gate here
  // still applies to direct entry, including the menu's own lead time.
  const exemptCategoryLeadTimes = params.isDirectEntry === true
  const itemReferences = items.map(i => i.reference).filter((r): r is string => !!r)
  if (!readyTime || !(await isNativeDateTimeValid(ref, orderDate, orderTime, menuReference, { itemReferences, exemptCategoryLeadTimes, shiftMinutes }))) {
    // Ask the gate WHY before answering, so a 48-hour rule is not reported as
    // "no longer available for this menu" — which would send the customer to
    // change their time when what they need is a later date. Same function the
    // gate itself called, so the message can never describe a different rule
    // from the one that refused.
    if (!exemptCategoryLeadTimes) {
      const breaches = readyTime ? await findCategoryLeadBreaches(ref, itemReferences, orderDate, readyTime) : []
      if (breaches.length) {
        const hours = Math.max(...breaches.map(b => b.hours))
        const names = [...new Set(breaches.map(b => b.name))]
        return {
          ok: false,
          status: 400,
          error: `${names.join(', ')} ${names.length > 1 ? 'need' : 'needs'} ${hours} hours' notice. Please choose a date at least ${hours} hours from now, or remove ${names.length > 1 ? 'these items' : 'this item'}.`,
          code: 'lead_time',
        }
      }
    }
    return { ok: false, status: 400, error: 'The selected date/time is no longer available for this menu. Please choose a different date or time.', code: 'date_time_unavailable' }
  }

  // 1P vs 3P attribution — the SAME signal the client sends the FM path
  // (CheckoutDrawer sets 'FAMILYMEAL' for the /order/{slug} 1P Direct link, 'DISCO'
  // for the /restaurants/{slug} marketplace link). An EXPLICIT value always wins;
  // it is only the FALLBACK that changed.
  //
  // THE DEFAULT IS KEYED ON DIRECT ENTRY. A direct-entry order is the restaurant
  // typing in an order itself — it did not come from the marketplace at all, so
  // there is no lead to have generated and no lead-gen fee to charge. Defaulting it
  // to 'DISCO' billed a marketplace fee on an order the marketplace never produced,
  // and showed it as 3P in the portal (SourcePill: DISCO -> 3P).
  //
  // The drawer already sends 'FAMILYMEAL' for direct entry (CheckoutDrawer:915,
  // since 88df454), so orders placed through the UI were already right. This fixes
  // the SERVER-SIDE fallback, which is what any caller that omits the field gets —
  // scripts, future callers, or the drawer if that field is ever dropped.
  //
  // For a non-direct-entry order the fallback is unchanged ('DISCO'), so a lost
  // signal on the customer path still errs toward charging the marketplace fee
  // rather than silently giving it away.
  const explicitSource = String(cd.sourceoforder ?? '').toUpperCase()
  const sourceOfOrder: 'DISCO' | 'FAMILYMEAL' =
    explicitSource === 'FAMILYMEAL' ? 'FAMILYMEAL'
      : explicitSource === 'DISCO' ? 'DISCO'
        : params.isDirectEntry === true ? 'FAMILYMEAL' : 'DISCO'

  const tips = Number(cd.tips) || 0
  const tipsType = String(cd.tipsType ?? 'PERCENTAGE')

  // Per-item daily inventory cap (Max Inventory Per Day) — a best-effort
  // pre-payment check so an obviously-oversold cart is blocked before the
  // customer enters payment info. Only items with a cap set are inspected;
  // uncapped items skip this entirely. The real enforcement is the atomic
  // decrement at payment success (lib/order/native-inventory.ts).
  const capCheck = await checkItemInventoryAvailability(items, orderDate)
  if (!capCheck.ok) {
    // The count only where the restaurant shows it on the menu ("Show remaining count to customers").
    const msg = capCheck.remaining > 0
      ? capCheck.showRemaining
        ? `Only ${capCheck.remaining} left of "${capCheck.itemName}" for ${orderDate} — please reduce the quantity.`
        : `Not enough "${capCheck.itemName}" left for ${orderDate} — please reduce the quantity.`
      : `"${capCheck.itemName}" is no longer available for ${orderDate}.`
    return { ok: false, status: 409, error: msg, code: 'inventory' }
  }

  // Item minimum quantity (min_quantity) + required modifier-group minimums
  // (min_selected) — the FIRST server-side gate either has ever had. The item
  // minimum previously had no gate at ANY layer: it imported correctly, was sent
  // to the browser, and was then read by nothing, so a customer could order 2 of a
  // min-4 Side and reach payment with a cart the kitchen doesn't make (orders
  // 900000099-101, 2026-08-27). The group minimum was enforced only by
  // RestaurantClient's isGroupValid — a button, not an enforcement. NOTE Direct
  // Entry is NOT the bypass: it routes to /order/{slug}?mode=direct-entry, which
  // renders the same RestaurantView -> RestaurantClient and therefore runs the same
  // client-side checks. The bypass is a direct POST to /api/order/place or
  // /api/restaurant/orders/place, which reaches placement without any UI at all.
  // Placed alongside the cap/date-time gates so both placement paths that route
  // through here — customer checkout and Direct Entry, card and invoice — are
  // covered.
  //
  // NOT covered: the recurring-orders cron, which builds its NativePlaceInput
  // itself and calls chargeAndPlaceNativeRecurringOrder directly. Adding the call
  // there would be inert anyway — its cart items carry no `reference` at all, only
  // names (see app/api/cron/recurring-orders/route.ts), so there is nothing to look
  // a minimum up by. Closing that properly means carrying item references into the
  // recurring snapshot; until then the cart editor's client-side floor (via
  // /api/order/item-minimums) is what keeps those carts valid.
  const minCheck = await checkCartMinimums(items)
  if (!minCheck.ok) {
    return { ok: false, status: 400, error: minCheck.message, code: 'item_minimum' }
  }

  // Order-VALUE minimum (disco_menus.pickup_order_minimum / delivery_order_minimum)
  // — the third minimum, and the last one that was client-only. RestaurantClient's
  // `belowMin` disables the checkout button; that's a button, not an enforcement, so
  // a direct POST to /api/order/place or /api/restaurant/orders/place could place a
  // $10 order against a $200 minimum.
  //
  // SEMANTICS ARE COPIED FROM THE CLIENT DELIBERATELY (RestaurantClient.tsx:513-515
  // and :890), because a server gate that disagrees with the button is worse than
  // none — it would let a customer pass checkout and fail at placement:
  //   • RAW subtotal, NOT the discounted one. `belowMin` compares `subtotal`, not
  //     `discountedSubtotal`, so a promo can't drop a cart under the minimum. Same
  //     precedent as the promo's own minimum (lib/promo-native.ts, evaluated
  //     pre-discount).
  //   • ADD-ONS COUNT. cartSubtotal folds add-on prices into the unit price, as does
  //     the client's own cartSubtotal.
  //   • PER FULFILLMENT TYPE and PER MENU — resolved from the cart's tagged menu via
  //     menuReference, matching the client's `checkoutMenu`, not a restaurant-level
  //     setting.
  //   • 0 MEANS NO MINIMUM. See loadMenuOrderMinimums for why the client's nullish
  //     fallback chain is not reproduced.
  //
  // Checked before priceNativeCart because the raw subtotal needs no pricing pass,
  // so an under-minimum cart is refused before any promo/delivery/tax work happens.
  const orderMinimums = await loadMenuOrderMinimums(ref, menuReference)
  const restaurantMin = requestedOrderType === 'DELIVERY' ? orderMinimums.delivery : orderMinimums.pickup

  // ── DISCO'S $100 COURIER-DELIVERY FLOOR, ON TOP OF THE RESTAURANT'S ───────
  // A platform rule (lib/order/platform-minimums.ts), so the storefront and
  // this gate read ONE constant and cannot disagree about the number or the
  // wording. The higher of the two minimums wins.
  //
  // CUSTOMER CHECKOUT ONLY. A restaurant or admin placing a direct-entry order
  // is taking an order the restaurant has already agreed to — often by phone,
  // often a regular — and Disco's consumer-side floor is not theirs to be held
  // to. isDirectEntry is the same flag that already switches source_of_order to
  // FAMILYMEAL above, so the two stay consistent.
  //
  // Pickup and the restaurant's OWN delivery are untouched: effectiveOrderMinimum
  // returns the restaurant's own number unchanged for both.
  const isCustomerCheckout = params.isDirectEntry !== true
  const thirdPartyDelivery = requestedOrderType === 'DELIVERY' && isCustomerCheckout
    ? await loadMenuIsThirdPartyDelivery(ref, menuReference)
    : false
  const minForType = isCustomerCheckout
    ? effectiveOrderMinimum({ orderType: requestedOrderType, isThirdPartyDelivery: thirdPartyDelivery, restaurantMinimum: restaurantMin })
    : restaurantMin

  if (minForType > 0) {
    const rawSubtotal = cartSubtotal(items)
    if (rawSubtotal < minForType) {
      // Same helper the storefront renders, so a customer who somehow reaches
      // here sees the sentence they already saw, not a second phrasing of it.
      const avail = await loadMenuFulfillmentAvailability(ref, menuReference).catch(() => ({ offersPickup: true, offersDelivery: true }))
      return {
        ok: false, status: 400, code: 'order_minimum',
        error: orderMinimumMessage({
          minimum: minForType, subtotal: rawSubtotal,
          orderType: requestedOrderType, offersPickup: avail.offersPickup !== false,
        }),
      }
    }
  }

  const tip = tipsType === 'CUSTOM' ? { custom: true, amount: tips } : { custom: false, pct: tips }

  // The diner's activated free-delivery promotion for this restaurant (diner checkout only).
  const freeDeliveryPromotion = params.dinerPromotionEmail && params.isDirectEntry !== true
    ? await findActivatedFreeDelivery(params.dinerPromotionEmail, ref)
    : null

  // Resolve the promo + fulfillment + delivery fee TOGETHER, off the discounted
  // subtotal — priceNativeCart is the exact same function the pricing preview
  // calls (native-checkout.ts), so what the customer saw before placing cannot
  // drift from what's charged here. Its own breakdown is discarded below (the
  // authoritative persisted breakdown still comes from placeAndPayNativeOrder's
  // own priceNativeCheckout call) — this call exists only to resolve promo/
  // fulfillment/deliveryFee/thirdPartyDeliverySubsiding through the single path.
  const priced = await priceNativeCart({
    restaurantReference: ref,
    customerEmail: params.customerEmail,
    items,
    orderType: orderTypeRaw === 'DELIVERY' ? 'DELIVERY' : 'PICKUP',
    deliveryAddress: params.deliveryAddress as NativeDeliveryAddressInput | undefined,
    tip,
    restaurantPromoCode: params.restaurantPromoCode,
    taxExempt: params.taxExempt === true,
    sourceOfOrder,
    isDirectEntry: params.isDirectEntry === true,
    freeDelivery: !!freeDeliveryPromotion,
  })
  if (!priced.deliveryValid) {
    return { ok: false, status: 400, error: priced.deliveryMessage || 'That delivery address is not serviceable.', code: 'delivery_not_serviceable' }
  }
  // The time was validated as a SHIFTED third-party slot. If pricing resolved a
  // different fulfillment, that validation was for the wrong rules — refuse
  // rather than book a time nobody checked. (An explicitly third-party menu
  // always prices as third-party, so this should never fire.)
  if (shiftMinutes > 0 && priced.fulfillment !== 'THIRD_PARTY_DELIVERY') {
    console.error(`[native-place-checkout] shifted slot priced as ${priced.fulfillment}: restaurant=${ref} menu=${menuReference}`)
    return { ok: false, status: 400, error: 'The selected date/time is no longer available for this menu. Please choose a different date or time.', code: 'date_time_unavailable' }
  }
  // No real tax rate on file — refuse rather than charge at a fabricated 0%
  // (loadNativePricingConfig's `?? 0` is the same defect class as the residual
  // tax formula: a missing value is indistinguishable from a real zero unless
  // something upstream refuses to use it).
  if (!priced.breakdown.taxReliable) {
    return { ok: false, status: 409, error: "This restaurant's tax rate isn't set up yet — orders can't be placed until it is. Contact support if this persists.", code: 'tax_not_set_up' }
  }
  // Server-side half of the per-menu fulfillment-availability toggle
  // (disco_menus.offers_pickup/offers_delivery) — the picker UI already
  // disables an unavailable option, but that's a client-side button, not an
  // enforcement. A restaurant can legitimately run one menu as pickup+delivery
  // and another (e.g. a holiday menu) as pickup-only; refuse here rather than
  // let a direct API call place the order type the menu doesn't offer.
  const avail = await loadMenuFulfillmentAvailability(ref, menuReference)
  if (requestedOrderType === 'DELIVERY' && !avail.offersDelivery) {
    return { ok: false, status: 400, error: 'This menu is pickup only — delivery isn\'t available for these items.', code: 'delivery_not_offered' }
  }
  if (requestedOrderType === 'PICKUP' && !avail.offersPickup) {
    return { ok: false, status: 400, error: 'This menu is delivery only — pickup isn\'t available for these items.', code: 'pickup_not_offered' }
  }
  const promo = priced.promo
  // A code was submitted but didn't resolve AT PLACEMENT specifically (not just
  // preview) — most likely a race against preview (a use-count cap exhausted, or
  // min_order_subtotal/first_time_only status changed) since the normal flow
  // clears the code client-side the moment preview reports promoError. Doesn't
  // block the order — same as before this fix, it just prices at full price —
  // but this is now visible server-side instead of a bare silent drop.
  if (params.restaurantPromoCode && !promo && priced.promoError) {
    console.error(`[native-place-checkout] restaurant-funded promo not applied at placement: restaurant=${ref} code=${params.restaurantPromoCode} reason=${priced.promoError}`)
  }

  const input: NativePlaceInput = {
    restaurantReference: ref,
    sourceOfOrder,
    isDirectEntry: params.isDirectEntry === true,
    customerEmail: params.customerEmail,
    customerFirstName: params.customerFirstName ?? undefined,
    customerLastName: params.customerLastName ?? undefined,
    customerPhone: params.customerPhone ?? undefined,
    fulfillment: priced.fulfillment,
    items,
    tip,
    deliveryFee: priced.deliveryFee,
    thirdPartyDeliverySubsiding: priced.thirdPartyDeliverySubsiding,
    discoWaivedDeliveryFee: priced.discoWaivedDeliveryFee,
    discountPct: promo?.pct ?? 0,
    scPct: await loadRestaurantServiceChargePct(ref, menuReference),
    orderDate,
    orderTime,
    deliveryAddress: params.deliveryAddress as NativePlaceInput['deliveryAddress'],
    note: params.note ?? null,
    deliveryInstructions: params.deliveryInstructions ?? null,
    companyName: params.companyName ?? null,
    persons: params.headcount ?? null,
    // The switch that zeroed the tax above, plus the record stored on the order.
    taxExempt: params.taxExempt === true,
    taxExemptId: params.taxExemptId ?? null,
    taxExemptState: params.taxExemptState ?? null,
  }
  // Only a promotion that actually waived a fee is taken (a pickup or self-delivery order leaves it Activated).
  return { ok: true, built: { input, promo, freeDeliveryPromotionId: priced.discoWaivedDeliveryFee > 0 && freeDeliveryPromotion ? freeDeliveryPromotion.id : null } }
}

// Reserve the promo's cap slot BEFORE any charge is attempted — this is the
// gate itself, not bookkeeping. Concurrent orders for the same code/diner race
// here (see reserveNativeRestaurantPromoUse's own comment for why it's safe),
// and one of them gets refused before Stripe is ever involved.
async function reservePromoOrFail(promo: NativePromoResolution | null, params: NativeCheckoutParams, restaurantRef: string):
  Promise<{ ok: true; reservationId: number | null } | { ok: false; status: number; error: string; code: RefusalCode }> {
  if (!promo) return { ok: true, reservationId: null }
  const r = await reserveNativeRestaurantPromoUse({
    promoId: promo.id, userEmail: params.customerEmail, maxUses: promo.maxUses, maxUsesPerUser: promo.maxUsesPerUser, restaurantRef,
  })
  if (!r.ok) {
    return {
      ok: false, status: 409, code: 'promo_limit',
      error: r.reason === 'max_uses'
        ? 'This promo code has reached its usage limit.'
        : 'You’ve already used this promo code the maximum number of times.',
    }
  }
  return { ok: true, reservationId: r.reservationId }
}

// Shared Disco-native order placement for BOTH the customer flow
// (/api/order/place) and Direct Entry (/api/restaurant/orders/place). Card path:
// places + creates the PaymentIntent for the browser to confirm; the webhook flips
// RESERVED→DUE on success. Returns a discriminated result.
export async function placeNativeCheckout(params: NativeCheckoutParams): Promise<NativeCheckoutOutcome> {
  const b = await buildNativePlaceInput(params)
  if (!b.ok) return b
  const { input, promo, freeDeliveryPromotionId } = b.built

  const reserved = await reservePromoOrFail(promo, params, input.restaurantReference)
  if (!reserved.ok) return reserved

  // Take the free-delivery promotion BEFORE any charge, like the promo code above. Lost to a
  // concurrent order or its expiry in the moment since pricing: refuse rather than charge a total
  // the diner wasn't shown.
  if (freeDeliveryPromotionId != null && !(await reserveForOrder(freeDeliveryPromotionId))) {
    if (reserved.reservationId != null && promo) await releaseNativeRestaurantPromoUse(reserved.reservationId, promo.id)
    return { ok: false, status: 409, error: 'Your free delivery promotion is no longer available. Please review your order total and try again.', code: 'free_delivery_gone' }
  }

  let result: NativePlaceAndPayResult
  try {
    result = await placeAndPayNativeOrder(input, params.stripe, params.savedOpts)
  } catch (e) {
    if (reserved.reservationId != null && promo) await releaseNativeRestaurantPromoUse(reserved.reservationId, promo.id)
    if (freeDeliveryPromotionId != null) await releaseReservation(freeDeliveryPromotionId)
    throw e
  }

  if (freeDeliveryPromotionId != null) {
    await finalizeForOrder(freeDeliveryPromotionId, {
      orderReference: result.orderReference, orderNumber: result.orderNumber,
      waived: input.discoWaivedDeliveryFee ?? 0, source: 'NATIVE_CHECKOUT',
    }).catch((e) => console.error('[native-place-checkout] free delivery finalize failed:', e instanceof Error ? e.message : e))
  }

  if (reserved.reservationId != null) {
    await finalizeNativeRestaurantPromoUse(reserved.reservationId, {
      orderRef: result.orderReference, discountDollars: result.breakdown.discount, paymentIntentId: result.paymentIntentId,
    })
  }
  return { ok: true, result }
}

// M7 — invoice path: place the order UNPAID and bill the customer via a Stripe
// invoice (no PaymentIntent, no card confirm). Same gates/pricing as the card path.
export async function placeNativeInvoiceCheckout(params: NativeCheckoutParams): Promise<NativeInvoiceCheckoutOutcome> {
  const b = await buildNativePlaceInput(params)
  if (!b.ok) return b
  const { input, promo } = b.built

  const reserved = await reservePromoOrFail(promo, params, input.restaurantReference)
  if (!reserved.ok) return reserved

  let result: NativeInvoiceResult
  try {
    result = await placeNativeInvoiceOrder(input, params.stripe)
  } catch (e) {
    if (reserved.reservationId != null && promo) await releaseNativeRestaurantPromoUse(reserved.reservationId, promo.id)
    throw e
  }

  if (reserved.reservationId != null) {
    await finalizeNativeRestaurantPromoUse(reserved.reservationId, {
      orderRef: result.orderReference, discountDollars: result.breakdown.discount, paymentIntentId: null,
    })
  }
  return { ok: true, result }
}
