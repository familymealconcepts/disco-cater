// Cart-abandonment outreach (NM OS Strategy: Cart Abandonment, Peter 2026-12-22): the cutoff finder
// agrees with the Place Order gate, the emails keep the diner's page type and date, never blame a
// checkout failure on anyone, and the send path keeps its guards (claim first, switch off by default,
// hello.discocater.com, no cron).
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { isDateTimeBookable, type FmScheduleLike } from '../../lib/scheduling/cutoffs'
import { findSlotCutoff } from '../../lib/cart-outreach/cutoff'
import { renderOutreachEmail, restaurantLink, clockLabel, outreachSubject, OUTREACH_POSTAL_ADDRESS } from '../../lib/cart-outreach/emails'
import { CANNOT_TAKE_ORDERS } from '../../lib/checkout-funnel'
import { nmBlockedEmails } from '../../lib/marketing/nm-do-not-contact'

let n = 0
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++ }
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++ }

// ── cutoff ──────────────────────────────────────────────────────────────────
// Mon–Thu 10:00–13:00, 24h lead time, the process's own clock (timezone null). Slot: Wed 12:00.
const WED = '2026-11-11'
const days = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY'].map(d => ({ days: d, fromPickUpTime: '10:00', toPickUpTime: '13:00' }))
const lead: FmScheduleLike = { prepTime: 24, repeatWeekDays: days, rollingAvailability: 30, timezone: null }
const tueEight = new Date(2026, 10, 10, 8, 0)
const event = new Date(2026, 10, 11, 12, 0)
const c = findSlotCutoff(lead, WED, '12:00', 0, event, tueEight)
ok(!c.passed && c.at, 'Wed 12:00 is still bookable on Tue 08:00')
ok(isDateTimeBookable(lead, WED, '12:00', new Date(c.at!.getTime() - 1_000), 0), 'the gate says yes a second before the cutoff')
ok(!isDateTimeBookable(lead, WED, '12:00', new Date(c.at!.getTime() + 60_000), 0), 'and no a minute after it')
eq(c.at!.getTime(), new Date(2026, 10, 10, 12, 0).getTime(), 'cutoff is exactly Tue 12:00 (24h before)')
const late = findSlotCutoff(lead, WED, '12:00', 0, event, new Date(2026, 10, 10, 13, 0))
eq(late, { at: null, passed: true }, 'after the lead-time cutoff it has passed')
eq(findSlotCutoff(lead, '2026-11-13', '12:00', 0, new Date(2026, 10, 13, 12, 0), tueEight).passed, true, 'a Friday (not served) is never bookable')

// ── links and copy ──────────────────────────────────────────────────────────
eq(restaurantLink('beach-buns', '1P', '2026-12-30'), 'https://www.discocater.com/order/beach-buns?date=2026-12-30', '1P stays /order, with the date')
eq(restaurantLink('beach-buns', '3P', '2026-12-30'), 'https://www.discocater.com/restaurants/beach-buns?date=2026-12-30', '3P stays /restaurants')
eq(restaurantLink('beach-buns', null, null), 'https://www.discocater.com/restaurants/beach-buns', 'no route = marketplace page, no date')
eq(clockLabel('12:30'), '12:30 PM', 'clock'); eq(clockLabel('09:05'), '9:05 AM', 'clock am'); eq(clockLabel('00:15'), '12:15 AM', 'midnight')
const input = {
  firstName: 'Sam', restaurantName: 'Beach Buns', restaurantSlug: 'beach-buns', route: '1P', eventDate: '2026-12-30',
  eventTime: '12:30', cutoffAt: new Date('2026-12-28T19:00:00Z'), timezone: 'America/New_York', expiresOn: '2027-02-20', recipientEmail: 'sam@example.com',
}
for (const kind of ['nudge', 'free_delivery'] as const) {
  const { subject, html } = renderOutreachEmail(kind, input)
  eq(subject, outreachSubject(kind, 'Beach Buns'), `${kind}: subject`)
  ok(html.includes('https://www.discocater.com/order/beach-buns?date=2026-12-30'), `${kind}: links back to /order with the date`)
  ok(html.includes('December 30, 2026') && html.includes('12:30 PM'), `${kind}: names their date and time`)
  ok(html.includes('Dec 28, 2:00 PM EST'), `${kind}: cutoff in the restaurant's zone`)
  ok(html.includes('%unsubscribe_url%'), `${kind}: unsubscribe link`)
  ok(!/\b(our fault|our end|our mistake|our error|sorry|apolog|technical (issue|problem|error)|went wrong on)/i.test(html), `${kind}: never blames anyone for a checkout problem`)
}
ok(renderOutreachEmail('free_delivery', input).html.includes('February 20, 2027'), 'free delivery: states its expiry')
const textOf = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const nudgeText = textOf(renderOutreachEmail('nudge', input).html)
ok(!/free|delivery|promotion|offer|discount|\bon us\b|%|\$/i.test(nudgeText), 'nudge: no free delivery or any offer (that is the other button)')
ok(!/cart wasn't saved|reply to this email/i.test(nudgeText), 'nudge: nothing beyond the order, date, cutoff and link')
for (const kind of ['nudge', 'free_delivery'] as const) {
  eq((textOf(renderOutreachEmail(kind, input).html).match(/\bHi\b/g) ?? []).length, 1, `${kind}: one greeting`)
  eq((textOf(renderOutreachEmail(kind, { ...input, firstName: null }).html).match(/\bHi\b/g) ?? []).length, 1, `${kind}: one greeting without a name`)
}
eq(OUTREACH_POSTAL_ADDRESS, null, 'no postal address yet, so real sends stay refused')

// ── path C alert codes ──────────────────────────────────────────────────────
eq(Object.keys(CANNOT_TAKE_ORDERS).sort(), ['ordering_off', 'payment_unavailable', 'restaurant_not_orderable', 'tax_not_set_up'], 'only restaurant-wide refusals alert')

// ── source guards ───────────────────────────────────────────────────────────
const src = readFileSync('lib/cart-outreach/outreach.ts', 'utf8')
ok(src.includes("OUTREACH_FROM = 'Disco Cater <concierge@discocater.com>'") && src.includes("OUTREACH_REPLY_TO = 'concierge@discocater.com'"), 'From and Reply-To are both concierge@ (replies land where NM OS reads)')
ok(src.includes("OUTREACH_DOMAIN = 'hello.discocater.com'") && !src.includes('hello@discocater.com'), 'still sent through hello.discocater.com; hello@ no longer used')
ok(src.includes("process.env.CART_OUTREACH_SENDING_ENABLED === 'true'"), 'sending is off unless explicitly switched on')
ok(src.indexOf('await claim(') < src.indexOf('giveFreeDelivery(to') && src.indexOf('await claim(') < src.indexOf('const res = await sendEmail({\n    to, subject'), 'claim before the promotion and the send')
ok(src.includes("OUTREACH_DOMAIN = 'hello.discocater.com'"), 'sends from hello.discocater.com')
ok(src.includes('emailDiner: false'), "the promotion's own email stays off")
ok(src.includes("nmBlockedEmails([to], 'CART_DNC_CHECK_SECRET')") && src.includes('mailgunSuppressions(to)'), 'do-not-contact (with its own secret) and Mailgun checked at click time')
ok(!/nmBlockedEmails\(\[to\]\)/.test(src), 'cart outreach never sends the campaign scripts\' DNC_CHECK_SECRET')
ok(/secretEnv: 'DNC_CHECK_SECRET' \| 'CART_DNC_CHECK_SECRET' = 'DNC_CHECK_SECRET'/.test(readFileSync('lib/marketing/nm-do-not-contact.ts', 'utf8')), 'campaign scripts keep DNC_CHECK_SECRET by default')
// Click tracking (Peter 2026-12-23): per email, only for the two cart sends, only when the domain's links are https.
const sendSrc = readFileSync('lib/email/send.ts', 'utf8')
ok(/if \(params\.trackClicks\) form\.append\('o:tracking-clicks', 'htmlonly'\)/.test(sendSrc), 'trackClicks sets o:tracking-clicks for that send only')
ok((src.match(/trackClicks: await trackingIsHttps\(OUTREACH_DOMAIN\)/g) ?? []).length === 2, 'both cart sends (real and test) ask whether the links are https')
const mgSrc = readFileSync('lib/cart-outreach/mailgun-suppression.ts', 'utf8')
ok(/return body\?\.tracking\?\.web_scheme === 'https'/.test(mgSrc) && /catch \{\s*return false/.test(mgSrc), 'only a read of https turns clicks on; any failure leaves them off')
ok(/messageId: typeof r\.detail\?\.messageId === 'string' \? r\.detail\.messageId\.replace\(\/\^<\|>\$\/g, ''\) : null/.test(src), 'sent records carry the message id without angle brackets')
ok(!/cron|setInterval|schedule\(/i.test(readFileSync('lib/cart-outreach/outreach.ts', 'utf8').replace(/\/\/.*$/gm, '')), 'no scheduled sending')

// ── which secret goes to NM OS (fetch stubbed; no network) ─────────────────
void (async () => {
  const realFetch = globalThis.fetch
  const saved = [process.env.DNC_CHECK_SECRET, process.env.CART_DNC_CHECK_SECRET]
  process.env.DNC_CHECK_SECRET = 'campaign-test-value'
  process.env.CART_DNC_CHECK_SECRET = 'cart-test-value'
  const sent: string[] = []
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    sent.push(String((init?.headers as Record<string, string>).Authorization))
    return new Response(JSON.stringify({ blocked: [], checked: 1, activeSuppressions: 5 }), { status: 200 })
  }) as typeof fetch
  try {
    await nmBlockedEmails(['a@example.com'], 'CART_DNC_CHECK_SECRET')
    await nmBlockedEmails(['a@example.com'])
    eq(sent, ['Bearer cart-test-value', 'Bearer campaign-test-value'], 'cart sends CART_DNC_CHECK_SECRET; the default stays DNC_CHECK_SECRET')
    delete process.env.CART_DNC_CHECK_SECRET
    let threw = false
    try { await nmBlockedEmails(['a@example.com'], 'CART_DNC_CHECK_SECRET') } catch { threw = true }
    ok(threw && sent.length === 2, 'no cart secret: fails closed and never falls back to the campaign secret')
  } finally {
    globalThis.fetch = realFetch
    if (saved[0] === undefined) delete process.env.DNC_CHECK_SECRET; else process.env.DNC_CHECK_SECRET = saved[0]
    if (saved[1] === undefined) delete process.env.CART_DNC_CHECK_SECRET; else process.env.CART_DNC_CHECK_SECRET = saved[1]
  }
  console.log(`cart-outreach: ${n} passed`)
})().catch((e) => { console.error(e); process.exit(1) })
