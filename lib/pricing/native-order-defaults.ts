// Default lead-gen rates (whole-number percents), used when an override row has no
// explicit rate. Pure module (no DB import) so client code — the become-a-partner
// Merchant Order Form — shows the exact numbers checkout charges.
// Re-exported from lib/pricing/native-order.ts, where checkout reads them.
export const DEFAULT_LEAD_GEN_ONE_PCT = 15
export const DEFAULT_LEAD_GEN_TWO_PCT = 5

// The customer convenience fee and the card-processing rate checkout applies
// (loadPricingConfig's cfg in lib/pricing/native-order.ts). Here, not inline, so
// the Merchant Order Form and the /for-restaurants FAQ print the numbers checkout
// actually charges and cannot drift from them.
/** Customer convenience fee, % of subtotal. */
export const CONVENIENCE_FEE_PCT = 3
/** Card processing (Stripe), % of order total. */
export const CARD_PROCESSING_PCT = 2.9
/** Card processing (Stripe), flat dollars per charge. */
export const CARD_PROCESSING_FLAT = 0.30
