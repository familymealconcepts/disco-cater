// ─── Background record of what a new merchant agreed to and was shown (server only) ──
// Table: lib/migrations/012_disco_merchant_agreements.sql (append-only).
// Written by /api/become-a-partner/complete; read by the Super Admin agreements route.
// Nothing here is visible to the merchant, and nothing here can stop onboarding.
import { createHash } from 'crypto'
import { sql } from '../db'
import { alertOps } from '../ops-alert'
import {
  MERCHANT_ORDER_FORM_VERSION, PRIVACY_VERSION_LABEL, STANDARD_ORDER_FORM_RATES, TERMS_VERSION_LABEL,
  orderFormPlainText, orderFormShownProblem, renderMerchantOrderForm, type OrderFormShownPayload,
} from './merchant-order-form'

export interface OnboardingRecord {
  restaurantReference: string
  email: string
  name: string | null
  /** The Marketplace step's choice: Join Marketplace (true) or Skip for now (false). */
  joinedMarketplace: boolean
  /** When the Terms box was ticked (browser clock), if the browser sent it. */
  termsAcceptedAt: string | null
  /** The Order Form version + rates the Marketplace step showed, if the browser sent them. */
  orderFormShown: unknown
  ip: string | null
  userAgent: string | null
}

const commitSha = () => process.env.VERCEL_GIT_COMMIT_SHA || null
const clientTime = (s: unknown) => (typeof s === 'string' && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null)

/**
 * Store the Terms + Privacy acceptance (the step-3 checkbox, which every partner must tick to
 * get past that step) and, when the browser reports the current form was shown, the Merchant
 * Order Form's exact text, hash, version and rates. Idempotent: a retried /complete hits the
 * UNIQUE key and writes nothing new. Throws on a database failure; /complete catches it,
 * alerts ops and finishes onboarding anyway.
 */
export async function recordOnboardingAgreements(a: OnboardingRecord): Promise<{ orderFormRecorded: boolean; skippedReason: string | null }> {
  const common = {
    ref: a.restaurantReference, email: a.email.trim().toLowerCase(), name: a.name || null,
    ip: a.ip, ua: a.userAgent ? a.userAgent.slice(0, 500) : null, commit: commitSha(),
  }

  for (const [doc, version] of [['terms', TERMS_VERSION_LABEL], ['privacy', PRIVACY_VERSION_LABEL]] as const) {
    await sql`
      INSERT INTO disco_merchant_agreements
        (restaurant_reference, document, document_version, commit_sha, joined_marketplace,
         accepted_by_email, accepted_by_name, client_accepted_at, ip, user_agent)
      VALUES
        (${common.ref}, ${doc}, ${version}, ${common.commit}, ${a.joinedMarketplace},
         ${common.email}, ${common.name}, ${clientTime(a.termsAcceptedAt)}, ${common.ip}, ${common.ua})
      ON CONFLICT (restaurant_reference, document, document_version, accepted_by_email) DO NOTHING
    `
  }

  // Only the current version at the standard rates can be stored with its exact text, which
  // the server renders itself (never taken from the browser). A tab opened before this was
  // released sends nothing: it gets the Terms rows above and no Order Form row.
  const problem = orderFormShownProblem(a.orderFormShown)
  if (problem) return { orderFormRecorded: false, skippedReason: problem }
  const shown = a.orderFormShown as OrderFormShownPayload
  const text = orderFormPlainText(renderMerchantOrderForm(STANDARD_ORDER_FORM_RATES))
  const sha = createHash('sha256').update(text, 'utf8').digest('hex')

  // The restaurant's own lead-gen settings at this moment — what checkout will charge. A new
  // restaurant's row carries the column defaults (15 / 5), equal to what was shown. If they
  // differ, the record keeps both and ops is told; nothing is changed.
  const cfg = (await sql`
    SELECT lead_gen_one_pct, lead_gen_two_pct FROM disco_restaurant_overrides
    WHERE restaurant_reference = ${a.restaurantReference} LIMIT 1
  `) as { lead_gen_one_pct: string | null; lead_gen_two_pct: string | null }[]
  const configured = cfg[0]
    ? {
        leadGenOnePct: cfg[0].lead_gen_one_pct != null ? Number(cfg[0].lead_gen_one_pct) : null,
        leadGenTwoPct: cfg[0].lead_gen_two_pct != null ? Number(cfg[0].lead_gen_two_pct) : null,
      }
    : null

  await sql`
    INSERT INTO disco_merchant_agreements
      (restaurant_reference, document, document_version, commit_sha, content_text, content_sha256,
       rates, configured_rates, joined_marketplace, accepted_by_email, accepted_by_name,
       client_accepted_at, ip, user_agent)
    VALUES
      (${common.ref}, 'merchant_order_form', ${MERCHANT_ORDER_FORM_VERSION}, ${common.commit}, ${text}, ${sha},
       ${JSON.stringify(STANDARD_ORDER_FORM_RATES)}::jsonb, ${configured ? JSON.stringify(configured) : null}::jsonb,
       ${a.joinedMarketplace}, ${common.email}, ${common.name},
       ${clientTime(shown.shownAt)}, ${common.ip}, ${common.ua})
    ON CONFLICT (restaurant_reference, document, document_version, accepted_by_email) DO NOTHING
  `

  if (configured && (configured.leadGenOnePct !== STANDARD_ORDER_FORM_RATES.leadGenOnePct
    || configured.leadGenTwoPct !== STANDARD_ORDER_FORM_RATES.leadGenTwoPct)) {
    await alertOps({
      severity: 'warn',
      headline: "A new partner was shown the standard Merchant Order Form rates, but the restaurant's lead-gen settings differ",
      lines: [
        `Restaurant ${a.restaurantReference} (${common.email}).`,
        `Shown: Lead Gen 1 ${STANDARD_ORDER_FORM_RATES.leadGenOnePct}%, Lead Gen 2 ${STANDARD_ORDER_FORM_RATES.leadGenTwoPct}%.`,
        `Configured, which checkout charges: Lead Gen 1 ${configured.leadGenOnePct ?? 'unset'}%, Lead Gen 2 ${configured.leadGenTwoPct ?? 'unset'}%.`,
      ],
      action: 'decide which rate stands and confirm it with the merchant; nothing was changed automatically.',
      context: { restaurantReference: a.restaurantReference, configured },
    }).catch(() => null)
  }
  return { orderFormRecorded: true, skippedReason: null }
}

export interface AgreementRow {
  id: string; document: string; document_version: string; commit_sha: string | null
  content_text: string | null; content_sha256: string | null; rates: unknown; configured_rates: unknown
  joined_marketplace: boolean | null; accepted_by_email: string; accepted_by_name: string | null
  accepted_at: string; client_accepted_at: string | null; ip: string | null; user_agent: string | null; source: string
}

export async function getMerchantAgreements(restaurantReference: string): Promise<AgreementRow[]> {
  return (await sql`
    SELECT id::text, document, document_version, commit_sha, content_text, content_sha256, rates, configured_rates,
           joined_marketplace, accepted_by_email, accepted_by_name, accepted_at, client_accepted_at, ip, user_agent, source
    FROM disco_merchant_agreements
    WHERE restaurant_reference = ${restaurantReference}
    ORDER BY accepted_at, id
  `) as AgreementRow[]
}
