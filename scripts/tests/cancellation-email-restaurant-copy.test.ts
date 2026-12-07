// The customer's cancellation email also goes to the restaurant's notification recipients.
// Run: npx tsx scripts/tests/cancellation-email-restaurant-copy.test.ts
//
//   1. The customer's message is unchanged: same subject, body, recipient, and BCCs (Kealoha + noreply@familymeal.com).
//   2. Each restaurant recipient gets the identical subject and body as its own message, with no BCCs,
//      so the BCC inboxes get the email once.
//   3. Nobody gets it twice: the customer, a BCC address, or a repeated or differently-cased
//      restaurant address in the list is sent at most once.
//   4. The restaurant list is the new-order list (resolveRestaurantNotificationEmails), and the send still happens
//      only where it did before (one place, after the once-only claim, never for FamilyMeal-processed orders).
//   5. A restaurant copy failing never turns the customer's result into a failure.
import { readFileSync } from 'node:fs'

process.env.MAILGUN_API_KEY = 'test-key'
process.env.MAILGUN_DOMAIN = 'mg.example.test'

type Sent = { to: string; bcc: string; subject: string; html: string }
let sent: Sent[] = []
let failFor = new Set<string>()
globalThis.fetch = (async (_url: string, init: { body: FormData }) => {
  const f = init.body
  const s = { to: String(f.get('to')), bcc: String(f.get('bcc') ?? ''), subject: String(f.get('subject')), html: String(f.get('html')) }
  sent.push(s)
  if (failFor.has(s.to)) return new Response('nope', { status: 500 })
  return new Response(JSON.stringify({ id: `<${sent.length}@test>` }), { status: 200 })
}) as unknown as typeof fetch

let passed = 0
const failures: string[] = []
async function check(name: string, fn: () => Promise<void> | void) {
  sent = []; failFor = new Set()
  try { await fn(); passed++; console.log(`  ok  ${name}`) } catch (e) { failures.push(name); console.log(`  FAIL ${name}: ${(e as Error).message}`) }
}
function ok(c: boolean, msg: string) { if (!c) throw new Error(msg) }

async function main() {
  const { sendCustomerOrderCancellation, restaurantCopyRecipients } = await import('../../lib/email/notifications')
  const base = { to: 'diner@example.com', firstName: 'Ada', lastName: 'Lovelace', businessName: 'Bagel Place', orderNumber: '900000001' }
  const bccs = (s: Sent) => s.bcc.split(',').filter(Boolean).sort().join(',')

  console.log('\n=== Cancellation email: restaurant copy ===')
  await check('with no restaurant recipients, exactly the old single send', async () => {
    const r = await sendCustomerOrderCancellation({ ...base })
    ok(r.success, 'customer send succeeds')
    ok(sent.length === 1 && sent[0].to === 'diner@example.com', `one send to the diner, got ${sent.map(s => s.to)}`)
    ok(bccs(sent[0]) === 'kealoha@discocater.com,noreply@familymeal.com', `diner BCCs unchanged, got ${sent[0].bcc}`)
  })

  await check('each restaurant recipient gets the identical email, without BCCs', async () => {
    const r = await sendCustomerOrderCancellation({ ...base, restaurantRecipients: ['owner@bagel.test', 'catering@bagel.test'] })
    ok(r.success, 'customer send succeeds')
    ok(sent.length === 3, `3 sends, got ${sent.length}`)
    const diner = sent.find(s => s.to === 'diner@example.com')!
    ok(bccs(diner) === 'kealoha@discocater.com,noreply@familymeal.com', `diner BCCs unchanged, got ${diner.bcc}`)
    for (const to of ['owner@bagel.test', 'catering@bagel.test']) {
      const c = sent.find(s => s.to === to)
      ok(!!c, `${to} got a copy`)
      ok(c!.bcc === '', `${to}'s copy has no BCC, got "${c!.bcc}"`)
      ok(c!.subject === diner.subject && c!.html === diner.html, `${to}'s copy is the same email`)
    }
    ok(diner.subject === 'Your Disco Cater order has been canceled', 'subject unchanged')
  })

  await check('nobody gets it twice', async () => {
    await sendCustomerOrderCancellation({ ...base, restaurantRecipients: [
      'Owner@Bagel.test', 'owner@bagel.test ', 'DINER@example.com', 'kealoha@discocater.com', 'noreply@familymeal.com', '', 'other@bagel.test',
    ] })
    const tos = sent.map(s => s.to.toLowerCase())
    ok(new Set(tos).size === tos.length, `a recipient appears twice: ${tos}`)
    ok(tos.sort().join(',') === 'diner@example.com,other@bagel.test,owner@bagel.test', `got ${tos}`)
    const bccCount = (a: string) => sent.filter(s => s.bcc.split(',').includes(a)).length
    ok(bccCount('kealoha@discocater.com') === 1 && bccCount('noreply@familymeal.com') === 1, 'each BCC inbox gets one copy')
  })

  await check('the dedupe helper keeps first-seen order and drops the customer/BCC addresses', () => {
    const r = restaurantCopyRecipients(' Diner@Example.com', ['b@x.test', 'A@x.test', 'diner@example.com', 'a@x.test'])
    ok(r.join(',') === 'b@x.test,a@x.test', `got ${r}`)
  })

  await check('a failed restaurant copy does not fail the customer result', async () => {
    failFor = new Set(['owner@bagel.test'])
    const r = await sendCustomerOrderCancellation({ ...base, restaurantRecipients: ['owner@bagel.test'] })
    ok(r.success, 'customer result stays success')
    failFor = new Set(['diner@example.com'])
    sent = []
    const r2 = await sendCustomerOrderCancellation({ ...base, restaurantRecipients: ['owner@bagel.test'] })
    ok(!r2.success, 'customer failure is still reported')
  })

  const lib = readFileSync('lib/order/cancellation-email.ts', 'utf8')
  await check('the recipients are the new-order list, resolved after the FamilyMeal skip and the once-only claim', () => {
    const fmSkip = lib.indexOf("return { sent: false, reason: 'familymeal-order' }")
    const claim = lib.indexOf('await claimCancellationEmail(o.reference, source)')
    const resolve = lib.indexOf('await resolveRestaurantNotificationEmails(o.restaurant_reference, o.restaurant_email)')
    const send = lib.indexOf('await sendCustomerOrderCancellation({')
    ok(fmSkip > 0 && claim > fmSkip && resolve > claim && send > resolve, 'order: FM skip, claim, resolve, send')
    ok(/restaurantRecipients,/.test(lib.slice(send, send + 200)), 'recipients passed to the send')
    ok((lib.match(/sendCustomerOrderCancellation\(/g) || []).length === 1, 'still one send site')
  })

  console.log(`\n${passed} passed, ${failures.length} failed`)
  if (failures.length) process.exit(1)
}
main()
