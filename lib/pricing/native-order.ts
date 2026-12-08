// Native (Neon-only, zero-FM) order pricing for Disco-native restaurants.
//
// The money MATH is the FM-verified, cent-exact engine in lib/promo-pricing.ts
// (`computeBreakdown`) — this module does NOT re-derive it. It only assembles that
// engine's inputs from Neon and adds the two things FM used to own that Disco-native
// restaurants have no FM source for:
//   1. the lead-gen commission RATES (disco_restaurant_overrides.lead_gen_one/two_pct), and
//   2. the first-vs-repeat DECISION (an all-time count of the customer's prior paid
//      orders at this restaurant — fee 1 on the first, fee 2 forever after).
//
// Fulfillment routing (who keeps tip + delivery fee) is encoded here to match the
// product rules, then handed to computeBreakdown verbatim:
//   PICKUP / OWN_DELIVERY  → restaurant keeps the tip; OWN_DELIVERY keeps its fee too.
//   THIRD_PARTY_DELIVERY   → tip + delivery fee are excluded from the restaurant
//                            transfer (Disco keeps both; Disco pays the courier).

import { sql } from '../db'
import { isTaxConfigured } from './tax-config'
import {
  computeBreakdown, type Breakdown, type PricingConfig, type PricingOrder,
} from '../promo-pricing'

export type Fulfillment = 'PICKUP' | 'OWN_DELIVERY' | 'THIRD_PARTY_DELIVERY'

// disco_orders.order_status values that mean the customer successfully PAID — the
// signal that a prior order "counts" for lead-gen fee 1 → fee 2. Excludes
// CART/RESERVED/UNPAID/EXPIRED/VOID/CANCELED/PAYMENT_FAILED.
const PAID_STATUSES = ['DUE', 'COMPLETED', 'PAID', 'PARTIAL_REFUND', 'REFUND'] as const

// FM default lead-gen rates (whole-number percents), used when an override row has
// no explicit rate. Mirrors FM Restaurant.leadGenOne/leadGenTwo defaults (15 / 5).
// The values live in ./native-order-defaults (client-safe, shown on the Merchant Order Form).
import { DEFAULT_LEAD_GEN_ONE_PCT, DEFAULT_LEAD_GEN_TWO_PCT, CONVENIENCE_FEE_PCT, CARD_PROCESSING_PCT, CARD_PROCESSING_FLAT } from './native-order-defaults'
export { DEFAULT_LEAD_GEN_ONE_PCT, DEFAULT_LEAD_GEN_TWO_PCT }

export interface NativeLeadGenRates { oneRatePct: number; twoRatePct: number }

interface FmTaxRate { percent?: number; fixedAmount?: number }
interface FmOtherTaxRate extends FmTaxRate { types?: string[] }
interface FmTaxRates {
  stateSalesTax?: FmTaxRate
  localSalesTax?: FmTaxRate
  otherSalesTax?: FmOtherTaxRate
}

// Count of prior PAID orders by this customer at this restaurant. All-time,
// permanent, no rolling window (matches the FM rule). 0 → first order (fee 1);
// ≥1 → repeat (fee 2 forever). Never throws — a lookup failure returns 0 (fee 1),
// the customer-favourable default, rather than blocking the order.
//
// Counts BOTH native (source_of_order='DISCO') AND FM-mirrored (FAMILYMEAL) paid
// orders. This is what makes the fee tier carry over across an FM→native
// conversion: a returning customer with paid FM history at the restaurant stays on
// fee-2 instead of resetting to fee-1. Requires the restaurant's FM order history
// to have been backfilled into disco_orders (a gated conversion prerequisite —
// see backfillFmOrderHistory in native-conversion.ts).
export async function countPriorPaidOrders(customerEmail: string, restaurantReference: string): Promise<number> {
  const e = (customerEmail || '').trim().toLowerCase()
  if (!e || !restaurantReference) return 0
  try {
    const rows = (await sql`
      SELECT COUNT(*)::int AS n FROM disco_orders
      WHERE lower(customer_email) = ${e}
        AND restaurant_reference = ${restaurantReference}::uuid
        AND order_status = ANY(${PAID_STATUSES as unknown as string[]})
    `) as { n: number }[]
    return rows[0]?.n ?? 0
  } catch (err) {
    console.error('[native-order] countPriorPaidOrders failed:', err instanceof Error ? err.message : err)
    return 0
  }
}

// The lead-gen % that applies to THIS order for THIS customer↔restaurant pair.
export async function resolveNativeLeadGenPct(
  customerEmail: string, restaurantReference: string, rates: NativeLeadGenRates,
): Promise<{ pct: number; priorOrders: number; tier: 1 | 2 }> {
  const priorOrders = await countPriorPaidOrders(customerEmail, restaurantReference)
  return priorOrders > 0
    ? { pct: rates.twoRatePct, priorOrders, tier: 2 }
    : { pct: rates.oneRatePct, priorOrders, tier: 1 }
}

// Load the native pricing config for a restaurant from Neon (no FM): tax rates and
// lead-gen rates from disco_restaurant_overrides. Service-charge % comes from the
// menu setting (0 until that authoring lands — Stage 5). `leadGenPct` is resolved
// separately (it needs the customer) and set by the caller before pricing.
export async function loadNativePricingConfig(
  restaurantReference: string,
  opts?: { scPct?: number; orderType?: string },
): Promise<{ cfg: Omit<PricingConfig, 'leadGenPct'>; rates: NativeLeadGenRates; taxReliable: boolean }> {
  let tax: FmTaxRates = {}
  let rates: NativeLeadGenRates = { oneRatePct: DEFAULT_LEAD_GEN_ONE_PCT, twoRatePct: DEFAULT_LEAD_GEN_TWO_PCT }
  try {
    const rows = (await sql`
      SELECT tax_rates, lead_gen_one_pct, lead_gen_two_pct
      FROM disco_restaurant_overrides WHERE restaurant_reference = ${restaurantReference}
      LIMIT 1
    `) as { tax_rates: FmTaxRates | null; lead_gen_one_pct: string | number | null; lead_gen_two_pct: string | number | null }[]
    const row = rows[0]
    if (row?.tax_rates) tax = row.tax_rates
    if (row) {
      rates = {
        oneRatePct: row.lead_gen_one_pct != null ? Number(row.lead_gen_one_pct) : DEFAULT_LEAD_GEN_ONE_PCT,
        twoRatePct: row.lead_gen_two_pct != null ? Number(row.lead_gen_two_pct) : DEFAULT_LEAD_GEN_TWO_PCT,
      }
    }
  } catch (err) {
    console.error('[native-order] loadNativePricingConfig failed — using safe defaults:', err instanceof Error ? err.message : err)
  }

  // Same defect class as the residual tax formula (#61848359): `?? 0` below turns
  // a MISSING rate into an indistinguishable REAL zero. `taxReliable` is the only
  // thing that lets a caller refuse instead of silently charging 0% tax.
  //
  // ALL THREE FIELDS, not state alone. This used to test stateSalesTax only, and
  // the comment promised it mirrored checkConversionReadiness — so when that gate
  // widened to state + local + other, this had to widen with it or the two would
  // say different things about the same restaurant. That is not hypothetical: ten
  // restaurants (Pine and Crane DTLA, Bagel Miller, Petro's Chili & Chips and
  // others) carry a real LOCAL rate with no state rate, and under the old
  // state-only test every one of their orders would refuse with a 409 despite
  // having a perfectly good 9.75% to charge.
  //
  // Both now call the SAME function, so they cannot drift again.
  const taxReliable = isTaxConfigured(tax)

  const otherTypes = tax.otherSalesTax?.types ?? []
  const cfg: Omit<PricingConfig, 'leadGenPct'> = {
    scPct: opts?.scPct ?? 0,
    stateTax: { percent: tax.stateSalesTax?.percent ?? 0, fixedAmount: tax.stateSalesTax?.fixedAmount ?? 0 },
    localTax: { percent: tax.localSalesTax?.percent ?? 0, fixedAmount: tax.localSalesTax?.fixedAmount ?? 0 },
    otherTax: {
      percent: tax.otherSalesTax?.percent ?? 0,
      fixedAmount: tax.otherSalesTax?.fixedAmount ?? 0,
      applies: !!opts?.orderType && otherTypes.includes(opts.orderType),
    },
    familyMealPct: CONVENIENCE_FEE_PCT,
    stripePct: CARD_PROCESSING_PCT,
    stripeFlat: CARD_PROCESSING_FLAT,
  }
  return { cfg, rates, taxReliable }
}

// Map fulfillment type → the delivery-fee / tip routing computeBreakdown expects.
// This is where the "who keeps the tip and delivery fee" product rule is encoded.
export function routeFulfillment(input: {
  subtotal: number
  fulfillment: Fulfillment
  deliveryFee?: number
  thirdPartyDeliverySubsiding?: number
  tip: { custom: boolean; amount?: number; pct?: number }
  discoWaivedDeliveryFee?: number
}): PricingOrder {
  const fee = input.deliveryFee ?? 0
  const isThirdParty = input.fulfillment === 'THIRD_PARTY_DELIVERY'
  return {
    discoWaivedDeliveryFee: isThirdParty ? (input.discoWaivedDeliveryFee ?? 0) : 0,
    subtotal: input.subtotal,
    ownDeliveryFee: input.fulfillment === 'OWN_DELIVERY' ? fee : 0,
    thirdPartyDeliveryFee: isThirdParty ? fee : 0,
    thirdPartyDeliverySubsiding: isThirdParty ? (input.thirdPartyDeliverySubsiding ?? 0) : 0,
    tipCustom: input.tip.custom,
    tipAmount: input.tip.amount ?? 0,
    tipPct: input.tip.pct ?? 0,
    tipsAreThirdParty: isThirdParty, // third-party tips route to Disco (excluded from transfer)
  }
}

export interface NativeOrderInput {
  restaurantReference: string
  customerEmail: string
  subtotal: number
  fulfillment: Fulfillment
  deliveryFee?: number
  thirdPartyDeliverySubsiding?: number
  scPct?: number
  tip: { custom: boolean; amount?: number; pct?: number }
  discountPct?: number
  // Which entry URL the order came through. 'FAMILYMEAL' = 1P Direct link
  // (discocater.com/order/{slug}) → NO lead-gen fee; 'DISCO' (default) = 3P
  // marketplace link → lead-gen fee applies. Mirrors the FM path, which drops the
  // lead-gen fee for FAMILYMEAL-sourced orders while still charging the 3% fee.
  sourceOfOrder?: 'DISCO' | 'FAMILYMEAL'
  /** Tax exemption for THIS order. True zeroes the three sales-tax components. */
  taxExempt?: boolean
  /** Third-party delivery fee Disco waived (diner promotion); deliveryFee is already 0. */
  discoWaivedDeliveryFee?: number
}

export interface NativePricedOrder extends Breakdown {
  leadGenPct: number
  leadGenTier: 1 | 2
  priorOrders: number
  fulfillment: Fulfillment
  // False when no real tax rate was available to price against (see
  // loadNativePricingConfig) — callers that CHARGE off this breakdown (not just
  // display it) must refuse rather than silently charge/refund at a fabricated 0%.
  taxReliable: boolean
}

// Full native price of an order: load config + resolve lead-gen from history +
// route fulfillment + run the cent-exact engine. `total` is the customer charge,
// `transfer` is the restaurant payout; Disco keeps `total − transfer`.
export interface FrozenEditContext {
  fulfillment: Fulfillment
  ownDeliveryFee: number
  thirdPartyDeliveryFee: number
  thirdPartyDeliverySubsiding: number
  tipDollars: number     // frozen dollar tip — an item edit doesn't rescale the tip
  discountPct: number    // frozen % (derived from the order's original discount/subtotal)
  leadGenPct: number     // frozen % — the tier already applied at placement, never re-derived
  scPct: number
  orderType: 'PICKUP' | 'DELIVERY'
  /** Frozen from the order — an exempt order stays exempt through an edit. */
  taxExempt?: boolean
  /** Frozen from the order's diner promotion: the delivery fee Disco waived (third-party only). */
  discoWaivedDeliveryFee?: number
}

// Re-price an already-placed native order at a NEW subtotal (an item edit),
// holding everything that an item edit shouldn't touch fixed at what the order
// already has (fulfillment, delivery fee, tip dollars, discount %, lead-gen
// tier) — only the subtotal-derived pieces (tax, service charge, family-meal
// fee, lead-gen $, transfer) move. Tax rates + service-charge % are read live
// (current config), matching how a fresh order prices today. Call this once at
// the order's current subtotal and once at the edited subtotal, then diff the
// two breakdowns for the customer-charge delta and the restaurant-transfer delta.
export async function priceNativeOrderAtSubtotal(
  restaurantReference: string,
  subtotal: number,
  ctx: FrozenEditContext,
): Promise<Breakdown & { taxReliable: boolean }> {
  const { cfg, taxReliable } = await loadNativePricingConfig(restaurantReference, { scPct: ctx.scPct, orderType: ctx.orderType })
  const deliveryFee = ctx.fulfillment === 'OWN_DELIVERY' ? ctx.ownDeliveryFee
    : ctx.fulfillment === 'THIRD_PARTY_DELIVERY' ? ctx.thirdPartyDeliveryFee : 0
  const order = routeFulfillment({
    subtotal,
    fulfillment: ctx.fulfillment,
    deliveryFee,
    thirdPartyDeliverySubsiding: ctx.thirdPartyDeliverySubsiding,
    tip: { custom: true, amount: ctx.tipDollars },
    discoWaivedDeliveryFee: ctx.discoWaivedDeliveryFee,
  })
  // THE EDIT PATH RE-APPLIES IT. Without this, changing a line would recompute
  // tax from the rate and silently reinstate it on an exempt order.
  const breakdown = computeBreakdown(order, { ...cfg, leadGenPct: ctx.leadGenPct, taxExempt: ctx.taxExempt === true }, ctx.discountPct)
  return { ...breakdown, taxReliable }
}

export async function priceNativeOrder(input: NativeOrderInput): Promise<NativePricedOrder> {
  const orderType = input.fulfillment === 'PICKUP' ? 'PICKUP' : 'DELIVERY'
  const { cfg, rates, taxReliable } = await loadNativePricingConfig(input.restaurantReference, { scPct: input.scPct, orderType })
  const { pct: resolvedPct, priorOrders, tier } = await resolveNativeLeadGenPct(input.customerEmail, input.restaurantReference, rates)
  // 1P Direct (FAMILYMEAL-sourced) orders did NOT come through the marketplace, so
  // they incur NO lead-gen fee — matching the FM path. The 3% FamilyMeal fee
  // (cfg.familyMealPct) is unaffected and still applies. Only marketplace (DISCO)
  // orders pay lead-gen. The tier is still reported for the record, but the fee is 0.
  const leadGenPct = input.sourceOfOrder === 'FAMILYMEAL' ? 0 : resolvedPct
  const order = routeFulfillment(input)
  const breakdown = computeBreakdown(order, { ...cfg, leadGenPct, taxExempt: input.taxExempt === true }, input.discountPct ?? 0)
  return { ...breakdown, leadGenPct, leadGenTier: tier, priorOrders, fulfillment: input.fulfillment, taxReliable }
}
