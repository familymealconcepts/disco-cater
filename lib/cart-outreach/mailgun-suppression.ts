// Is this address on any Mailgun suppression list, on any of our sending domains? Asked at click
// time by the cart-outreach send buttons (Peter 2026-12-22: "suppressed anywhere" blocks a send).
//
// READ ONLY. Three GETs per domain (bounces, unsubscribes, complaints): 404 = not on that list,
// 200 = on it. Anything else THROWS, so the caller blocks the send instead of sending unchecked.
// Never writes to a suppression list (Peter manages Mailgun himself).
//
// Key: MAILGUN_CAMPAIGN_API_KEY, the account key that can read every domain's lists
// (MAILGUN_API_KEY is domain-scoped to mg.discocater.com and 401s on suppression reads).
export const SUPPRESSION_DOMAINS = ['mg.discocater.com', 'mg.familymeal.com', 'hello.discocater.com'] as const
const LISTS = ['bounces', 'unsubscribes', 'complaints'] as const
type List = (typeof LISTS)[number]

export interface SuppressionHit { domain: string; list: List; detail: string | null }

export class SuppressionCheckUnavailable extends Error {}

const LIST_LABEL: Record<List, string> = { bounces: 'bounce list', unsubscribes: 'unsubscribe list', complaints: 'complaint list' }

export function describeHit(h: SuppressionHit): string {
  return `On Mailgun's ${LIST_LABEL[h.list]} for ${h.domain}${h.detail ? ` (${h.detail})` : ''}`
}

export async function mailgunSuppressions(email: string): Promise<SuppressionHit[]> {
  const key = process.env.MAILGUN_CAMPAIGN_API_KEY
  if (!key) throw new SuppressionCheckUnavailable('MAILGUN_CAMPAIGN_API_KEY is not set')
  const auth = `Basic ${Buffer.from(`api:${key}`).toString('base64')}`
  const addr = encodeURIComponent(email.trim().toLowerCase())
  const checks = SUPPRESSION_DOMAINS.flatMap((domain) => LISTS.map((list) => ({ domain, list })))
  const results = await Promise.all(checks.map(async ({ domain, list }) => {
    const res = await fetch(`https://api.mailgun.net/v3/${domain}/${list}/${addr}`, { headers: { Authorization: auth } })
      .catch((e) => { throw new SuppressionCheckUnavailable(`${domain} ${list}: ${e instanceof Error ? e.message : e}`) })
    if (res.status === 404) return null
    if (res.status !== 200) throw new SuppressionCheckUnavailable(`${domain} ${list}: HTTP ${res.status}`)
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string; tags?: string[] } | null
    // Unsubscribes can be tag-scoped (mg.familymeal.com's marketing unsubscribes carry 'marketing'):
    // any entry still means "asked not to get this kind of email", so it blocks.
    const detail = list === 'bounces' ? (body?.code ? `code ${body.code}` : null)
      : list === 'unsubscribes' && Array.isArray(body?.tags) && body!.tags.length ? `tags ${body!.tags.join(', ')}` : null
    return { domain, list, detail } as SuppressionHit
  }))
  return results.filter((r): r is SuppressionHit => r != null)
}

/**
 * Are this domain's tracking links https? Click tracking is turned on for a cart email only when they
 * are (Peter 2026-12-23: email.hello.discocater.com got its certificate that day). Any failure reads
 * as false: the email still goes, just without click tracking. Read only.
 */
export async function trackingIsHttps(domain: string): Promise<boolean> {
  const key = process.env.MAILGUN_CAMPAIGN_API_KEY
  if (!key) return false
  try {
    const res = await fetch(`https://api.mailgun.net/v3/domains/${encodeURIComponent(domain)}/tracking`, {
      headers: { Authorization: `Basic ${Buffer.from(`api:${key}`).toString('base64')}` },
      signal: AbortSignal.timeout(5_000),
    })
    if (!res.ok) return false
    const body = (await res.json().catch(() => null)) as { tracking?: { web_scheme?: string } } | null
    return body?.tracking?.web_scheme === 'https'
  } catch {
    return false
  }
}
