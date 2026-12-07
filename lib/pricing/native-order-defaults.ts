// Default lead-gen rates (whole-number percents), used when an override row has no
// explicit rate. Pure module (no DB import) so client code — the become-a-partner
// Merchant Order Form — shows the exact numbers checkout charges.
// Re-exported from lib/pricing/native-order.ts, where checkout reads them.
export const DEFAULT_LEAD_GEN_ONE_PCT = 15
export const DEFAULT_LEAD_GEN_TWO_PCT = 5
