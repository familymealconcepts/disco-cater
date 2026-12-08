// ─── The Disco Cater Merchant Order Form ─────────────────────────────────────
//
// An INFORMATION page (/merchant-order-form), linked from the become-a-partner
// Marketplace step the way the Terms link works on the step before. Merchants sign
// and tick nothing for it (Peter, 7 Dec 2026). PURE and client-safe: the page renders
// from this file, and /api/become-a-partner/complete renders it again from the same
// file to keep, in the background, the exact text and rates the merchant was shown
// (disco_merchant_agreements). One renderer, so the two cannot differ.
//
// CHANGING THE WORDING OR A FEE: bump MERCHANT_ORDER_FORM_VERSION. A stored record
// names its version and holds its own text; nothing here rewrites old records.
//
// LEAD GEN rows describe what lib/pricing/native-order.ts actually charges:
//   - only Marketplace-sourced orders pay it (1P link orders are 0%);
//   - tier 1 vs tier 2 is decided by countPriorPaidOrders(email, restaurant_reference):
//     prior PAID orders by that email at THAT LOCATION, through any channel. A
//     multi-location merchant's customer is new at each location separately.
// If that logic changes, this text must change with it (and the version).

import { DEFAULT_LEAD_GEN_ONE_PCT, DEFAULT_LEAD_GEN_TWO_PCT, CONVENIENCE_FEE_PCT, CARD_PROCESSING_PCT, CARD_PROCESSING_FLAT } from '../pricing/native-order-defaults'

export const MERCHANT_ORDER_FORM_VERSION = '2026-12-07.2'

/** Terms/Privacy versions recorded when a new partner ticks the Terms box. Versioned by their
 *  page label plus the deployed commit (their full text is the page at that commit). */
export const TERMS_VERSION_LABEL = 'Updated June 2026'
export const PRIVACY_VERSION_LABEL = 'Effective October 2026'

export interface OrderFormRates {
  /** Lead Gen 1, % of subtotal, Merchant-paid. */
  leadGenOnePct: number
  /** Lead Gen 2, % of subtotal, Merchant-paid. */
  leadGenTwoPct: number
  /** Customer convenience fee, % of subtotal (lib/pricing/native-order.ts familyMealPct). */
  convenienceFeePct: number
  /** Third-party delivery, % of subtotal, capped. */
  thirdPartyDeliveryPct: number
  thirdPartyDeliveryCap: number
  stripePct: number
  stripeFlat: number
  /** Monthly platform subscription, dollars. */
  monthlySubscription: number
}

/** The rates a self-serve partner is shown. A new restaurant has no settings row until
 *  onboarding finishes, so no per-restaurant rate can exist yet: these are the same
 *  defaults checkout applies (and the overrides columns default to). */
export const STANDARD_ORDER_FORM_RATES: OrderFormRates = {
  leadGenOnePct: DEFAULT_LEAD_GEN_ONE_PCT,
  leadGenTwoPct: DEFAULT_LEAD_GEN_TWO_PCT,
  convenienceFeePct: CONVENIENCE_FEE_PCT,
  thirdPartyDeliveryPct: 15,
  thirdPartyDeliveryCap: 85,
  stripePct: CARD_PROCESSING_PCT,
  stripeFlat: CARD_PROCESSING_FLAT,
  monthlySubscription: 0,
}

export interface OrderFormRow { feeType: string; description: string; paidBy: 'Merchant' | 'Customer'; rate: string }
export interface OrderFormSection { heading: string; paragraphs?: string[]; bullets?: string[]; table?: { columns: string[]; rows: OrderFormRow[] }; notes?: string[] }
export interface RenderedOrderForm { version: string; title: string; sections: OrderFormSection[] }

const pct = (n: number) => `${n.toFixed(2)}%`
const usd = (n: number) => `$${n.toFixed(2)}`

export function renderMerchantOrderForm(r: OrderFormRates): RenderedOrderForm {
  return {
    version: MERCHANT_ORDER_FORM_VERSION,
    title: 'Disco Cater Merchant Order Form',
    sections: [
      {
        heading: '',
        paragraphs: ['Disco Cater is a catering platform operated by FamilyMeal Concepts Inc. ("Disco Cater" / "FamilyMeal"), a Delaware corporation.'],
      },
      {
        heading: 'Description of Services',
        paragraphs: [
          'Disco Cater will provide Merchant complete access to the Disco Cater Platform (powered by FamilyMeal Concepts Inc.), a web-based software application for Merchant to manage digital menus, orders, order settings, order communications, reporting, and other tools related to online catering sales. The Disco Cater Platform also provides Merchant with a customer-facing ecommerce website for Customers to purchase catering goods and services from Merchant.',
          "Additional optional services may include email marketing and social media/SEO advertising, paid for and executed by Disco Cater; provided that Disco Cater will obtain Merchant's prior written consent for all marketing, social media, advertising, and publicity of Merchant or its affiliates in connection with the Disco Cater Platform or otherwise with Disco Cater's provision of services to Merchant.",
        ],
      },
      {
        heading: 'Transactional Fees',
        table: {
          columns: ['Fee Type', 'Description', 'Paid By', 'Rate'],
          rows: [
            { feeType: 'Lead Gen 1', description: "Marketplace order from a customer (identified by email address) with no prior paid order at that Merchant location", paidBy: 'Merchant', rate: `${pct(r.leadGenOnePct)}*` },
            { feeType: 'Lead Gen 2', description: 'Marketplace order from a customer with one or more prior paid orders at that Merchant location', paidBy: 'Merchant', rate: `${pct(r.leadGenTwoPct)}*` },
            { feeType: 'Disco Cater Convenience Fee', description: 'Convenience fee collected at customer checkout', paidBy: 'Customer', rate: `${pct(r.convenienceFeePct)}*` },
            { feeType: 'Third-Party Delivery', description: 'Optional fee for third-party delivery orders', paidBy: 'Customer', rate: `${pct(r.thirdPartyDeliveryPct)}* (max ${usd(r.thirdPartyDeliveryCap)})` },
            { feeType: 'Credit Card Processing', description: 'Card-Not-Present transactions via Stripe', paidBy: 'Merchant', rate: `${pct(r.stripePct)} + ${usd(r.stripeFlat)}**` },
          ],
        },
        notes: [
          '*Calculated on order subtotal.',
          '**Calculated on order total.',
          'Lead Gen fees apply only to orders that come to Merchant through the Disco Cater Marketplace. Orders placed through Merchant\'s own ordering link, website or social channels, and orders Merchant enters itself, carry no Lead Gen fee. Each Merchant location is counted separately: a customer\'s first paid order at each location is a Lead Gen 1 order, and orders through any channel count as prior orders at that location.',
          'Lead Gen fees apply whether Merchant joins the Marketplace during onboarding or later.',
        ],
      },
      {
        heading: 'Subscription Fees',
        table: {
          columns: ['Service', 'Description', 'Paid By', 'Monthly Cost'],
          rows: [
            { feeType: 'Disco Cater Platform', description: 'Full access to the catering platform, including customer and sales data', paidBy: 'Merchant', rate: r.monthlySubscription === 0 ? '$0' : usd(r.monthlySubscription) },
          ],
        },
      },
      {
        heading: 'Term',
        bullets: [
          'Start Date: The date Merchant completes self-service onboarding.',
          'Initial Term: Month-to-month (no minimum commitment).',
          "Pricing Changes: Disco Cater may change the fees listed above with at least 30 days' prior written notice to Merchant. If Merchant does not accept a change, Merchant may stop using the Disco Cater Platform before the change takes effect.",
        ],
      },
    ],
  }
}

/** The form as plain text — what is stored and hashed as the record of what was shown. */
export function orderFormPlainText(f: RenderedOrderForm): string {
  const out: string[] = [f.title.toUpperCase(), `Version ${f.version}`, '']
  for (const s of f.sections) {
    if (s.heading) out.push(s.heading, '')
    for (const p of s.paragraphs ?? []) out.push(p, '')
    for (const b of s.bullets ?? []) out.push(`• ${b}`)
    if (s.bullets?.length) out.push('')
    if (s.table) {
      out.push(s.table.columns.join(' | '))
      for (const row of s.table.rows) out.push([row.feeType, row.description, row.paidBy, row.rate].join(' | '))
      out.push('')
    }
    for (const n of s.notes ?? []) out.push(n)
    if (s.notes?.length) out.push('')
  }
  return out.join('\n').trimEnd() + '\n'
}

/** Equal rate sets (exact, per field). */
export function sameRates(a: OrderFormRates, b: OrderFormRates): boolean {
  return (Object.keys(STANDARD_ORDER_FORM_RATES) as (keyof OrderFormRates)[]).every(k => Number(a[k]) === Number(b[k]))
}

/** What the browser sends to /complete: the Order Form version + rates the Marketplace
 *  step showed (with its link), and when. Nothing is ticked or signed for it. */
export interface OrderFormShownPayload {
  version: string
  rates: OrderFormRates
  /** ISO time the Marketplace step was shown (browser clock; the server's time is the record). */
  shownAt: string
}

/** Whether a submitted "shown" payload is the current form at the standard rates — the only
 *  case the server can store the exact text for. Returns the reason it is not, or null.
 *  Never refuses onboarding: /complete just records no Order Form row when this fails. */
export function orderFormShownProblem(p: unknown): string | null {
  if (!p || typeof p !== 'object') return 'missing'
  const a = p as Partial<OrderFormShownPayload>
  if (a.version !== MERCHANT_ORDER_FORM_VERSION) return 'stale-version'
  if (!a.rates || typeof a.rates !== 'object' || !sameRates(a.rates as OrderFormRates, STANDARD_ORDER_FORM_RATES)) return 'rates-mismatch'
  if (typeof a.shownAt !== 'string' || Number.isNaN(Date.parse(a.shownAt))) return 'no-time'
  return null
}
