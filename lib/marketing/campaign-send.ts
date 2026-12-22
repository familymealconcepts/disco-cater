import { sql, runMigrations } from '../db'
import { sendEmail } from '../email/send'
import { layout } from '../email/layout'
import { inSendWindow, msUntilWindowOpen, describeWindow } from './send-window'
import { CampaignHealth } from './campaign-health'
import { alertOnce, resolveAlert, noteJobFailure, noteJobSuccess } from '../ops-alert'
import { haltReasonInWords, shortError } from '../ops-alert-format'
import { withTransientRetry, PRE_DELIVERY, RETRY_ATTEMPTS } from './transient-retry'
import { NmDoNotContactGuard } from './nm-do-not-contact'

// The ONE code path every rebrand-announcement email goes through, draft or
// real. A draft that bypasses this proves nothing about the real send, so the
// draft is not a special case: it is this function with a one-row recipient
// list.
//
// WHAT THIS GUARANTEES, and where each guarantee actually comes from:
//   • no double-send — marketing_send_log's PRIMARY KEY (campaign, email). The
//     claim is INSERTed BEFORE Mailgun is called, so a crash between claim and
//     send leaves a 'claimed' row that a re-run skips. The constraint enforces
//     it; the code does not have to be careful.
//   • stoppable mid-run — the kill flag is re-read before EVERY send, not once
//     at start-up, so halting does not require killing the process.
//   • paced — a floor of 30s between sends, jittered. A 14-email burst in 3
//     seconds previously landed in spam (see lib/bulk-invite.ts, which records
//     that incident); identical spacing across hundreds of near-identical
//     messages is itself a pattern, hence the jitter rather than a fixed sleep.
//   • from the warm domain — mg.familymeal.com, via sendEmail's per-send
//     domain override, with its own credential (see resolveKeyFor in send.ts:
//     production's MAILGUN_API_KEY returns 401 Forbidden on that domain).
//   • Kealoha not copied 709 times — skipStandingBcc.
//   • DMARC-aligned, which is the whole point of the From/domain pairing below.
//
// THE FROM ADDRESS AND THE SENDING DOMAIN MUST NOT BE CHANGED INDEPENDENTLY.
// They are one decision, and getting it wrong silently lands the whole send in
// spam rather than failing.
//
//   From:  FamilyMeal <noreply@mg.familymeal.com>   -> From domain mg.familymeal.com
//   DKIM:  krs._domainkey.mg.familymeal.com         -> d=mg.familymeal.com
//   SPF:   envelope noreply@mg.familymeal.com, and mg.familymeal.com publishes
//          "v=spf1 include:mailgun.org ~all"
//
// All three are the SAME domain, so DKIM and SPF both align under strict as
// well as relaxed. mg.familymeal.com publishes no DMARC record of its own, so
// the policy is inherited from familymeal.com by tree-walk:
// "v=DMARC1; p=quarantine" — no adkim/aspf, i.e. relaxed by default. Aligned
// either way.
//
// This mirrors the diner announcement blast of 2026-08-05..07 exactly (3,026
// Mailgun events under tags fm-to-disco-batch2-* / fm-to-disco-batch3-1000-*,
// 2,939 delivered / 66 bounced / 16 failed / 3 complained). Same subject line,
// same From, same domain, same api-key-id (1e0f599c-0cc41c0b). Its
// configuration is recoverable from mailgun_events.raw_payload in
// noise-machine's Neon DB; nothing in either repo sends it, it was an ad-hoc
// script.
//
// WHAT THIS REPLACED, so it is not reintroduced: the From was
// "Disco Cater Concierge <concierge@discocater.com>" while DKIM signed
// mg.familymeal.com. discocater.com and familymeal.com are different
// organizational domains, so neither identifier aligned, DMARC failed, and
// _dmarc.discocater.com's own p=quarantine sent it to the spam folder. A From
// on @discocater.com is only safe over a discocater.com signing domain.

export const REBRAND_CAMPAIGN = 'rebrand-sept-30'
export const CAMPAIGN_DOMAIN = 'mg.familymeal.com'
export const CAMPAIGN_FROM = 'FamilyMeal <noreply@mg.familymeal.com>'
export const CAMPAIGN_SUBJECT = 'FamilyMeal is becoming Disco Cater'

// The diner blast set NO Reply-To (verified: reply-to is null on all 3,024
// stored payloads). This send does, because the audiences differ — a diner
// announcement expects no reply, whereas 709 restaurant partners being told
// their platform is rebranding will reply, and a bare noreply@ From sends every
// one of those into a mailbox nobody reads.
//
// Safe to point at another domain: Reply-To is not an authenticated identifier
// and DMARC does not evaluate it, so this cannot reintroduce the alignment
// failure above. It matches the one contact address the body copy shows.
export const CAMPAIGN_REPLY_TO = 'kealoha@discocater.com'

// ── THE DINER ANNOUNCEMENT (diner-announce-oct) ────────────────────────────
// A SECOND campaign, with its own From, Subject, Reply-To and body. These are
// deliberately a separate profile rather than new defaults: the restaurant copy
// says "same payouts" and "your customers won't see a change", which is
// addressed to a partner and would be visibly wrong sent to a diner.
//
// Same domain and From as the August diner blast (mg.familymeal.com), because
// that domain is warm and its DKIM/SPF/DMARC alignment is already proven —
// see the block at the top of this file for why a @discocater.com From over
// this signing domain fails DMARC and lands in spam.
//
// Reply-To is NEW. The August blast set none, so every reply went to
// noreply@. 3,026 sends with nowhere to reply is the gap this closes.
export const DINER_CAMPAIGN = 'diner-announce-oct'
export const DINER_SUBJECT = 'FamilyMeal is now Disco Cater'
export const DINER_REPLY_TO = 'concierge@discocater.com'

export function renderDinerCampaignHtml(greetingName: string): string {
  const body = `<p>Hi ${greetingName},</p>
<p>If you've ordered catering through one of our restaurant partners before, you may have noticed a new name: FamilyMeal is now Disco Cater.</p>
<p>Nothing else changed. Your login is the same &mdash; same username, same password. Your past orders, saved addresses and payment details all carried over.</p>
<p>Same restaurants, same ordering, same team behind it.</p>
<p>Next time you're planning something, come find us at <a href="https://www.discocater.com/">discocater.com</a>.</p>
<p>Thanks for ordering with us,</p>
<p>The Disco Cater Team</p>`
  return layout(body, { showFooter: false })
}

/** Everything that differs between campaigns, so runCampaign carries no
 *  per-campaign copy of its own and a new campaign cannot silently inherit
 *  another's body. */
export interface CampaignProfile {
  campaign: string
  subject: string
  from: string
  domain: string
  replyTo: string
  render: (greetingName: string) => string
  /** Mailgun o:tag for aggregation downstream. Optional so the rebrand profile,
   *  which was already sent untagged, keeps its historical behaviour. */
  tag?: string
}

export const REBRAND_PROFILE: CampaignProfile = {
  campaign: REBRAND_CAMPAIGN, subject: CAMPAIGN_SUBJECT, from: CAMPAIGN_FROM,
  domain: CAMPAIGN_DOMAIN, replyTo: CAMPAIGN_REPLY_TO, render: renderCampaignHtml,
}

export const DINER_PROFILE: CampaignProfile = {
  campaign: DINER_CAMPAIGN, subject: DINER_SUBJECT, from: CAMPAIGN_FROM,
  domain: CAMPAIGN_DOMAIN, replyTo: DINER_REPLY_TO, render: renderDinerCampaignHtml,
  // <audience>-<purpose>-<YYYYMMDD>, the convention already in noise-machine's
  // mailgun_events (diner-unsub-test-20260805, restaurant-pipeline-test-20260713).
  // mg.familymeal.com's delivered/complained/unsubscribed/temporary_fail/
  // permanent_fail webhooks all post to dashboard.discocater.com, so this tag is
  // what makes the campaign a row in the Campaigns card instead of "(untagged)".
  tag: 'diner-announce-20261007',
}

// ── THE STANDING TAG (2026-10-16) ────────────────────────────────────────────
// EVERY campaign send carries 'marketing', whatever its own campaign tag (and
// the rebrand profile, which has none). mg.familymeal.com also carries
// FamilyMeal's transactional mail, so NM OS scopes its do-not-contact
// unsubscribes there to this tag instead of '*': a suppressed person stops
// getting campaigns and still gets their order confirmations. A send WITHOUT
// this tag would not be blocked by those unsubscribes, which is why it is
// added here, in the one function every campaign goes through, and not per
// profile. NM OS side: MAILGUN_MARKETING_TAG in noise-machine's
// src/lib/doNotContactSync.ts -- the two must match.
//
// The campaign's own tag goes FIRST: NM OS's webhook records the first tag
// that is not 'marketing' as the campaign, and Mailgun caps a message at 3.
export const STANDING_MARKETING_TAG = 'marketing'
export function campaignTags(profile: Pick<CampaignProfile, 'tag'>): string[] {
  return profile.tag ? [profile.tag, STANDING_MARKETING_TAG] : [STANDING_MARKETING_TAG]
}

// Floor, not a target. 30s is the minimum; the jitter only ever adds.
const MIN_GAP_MS = 30_000
const JITTER_MS = 15_000

export interface CampaignRecipient {
  email: string
  restaurantName: string
  greetingName: string
}

export type SendOutcome =
  | { email: string; status: 'sent'; messageId: string | null }
  | { email: string; status: 'skipped-already-sent' }
  /** NM OS's do-not-contact list said no. Never claimed, so a later lift lets a re-run reach them. */
  | { email: string; status: 'skipped-do-not-contact' }
  | { email: string; status: 'halted' }
  | { email: string; status: 'auto-halted'; reason: string }
  | { email: string; status: 'failed'; error: string }

// APPROVED COPY. The only substitution is the greeting. Do not reword: this
// text was signed off as-is.
//
// showFooter:false because layout()'s boilerplate footer ends in "Questions?
// Contact us at concierge@discocater.com", which duplicated the sign-off's own
// address — rendered together they read as a templating bug.
//
// EXACTLY ONE contact address appears in this body: kealoha@discocater.com, in
// the walkthrough paragraph. That is deliberate and it is now the only one, so
// check both places before adding another — the footer is suppressed, so the
// body is the only thing standing between a noreply@ From and a recipient with
// no way to reach a human.
//
// The sign-off used to repeat concierge@discocater.com underneath "Disco Cater
// Concierge". Dropped: it was the second copy of an address that had already
// been shown, and it is the wrong address to lead with now that the From is
// noreply@mg.familymeal.com — Kealoha is a person who answers, which is what
// the copy is asking them to do.
export function renderCampaignHtml(greetingName: string): string {
  const body = `<p>Hi ${greetingName},</p>
<p>FamilyMeal is rebranding to Disco Cater! The official change happens September 30th.</p>
<p>What this means for you on that date: nothing. Same menus, same orders, same pricing, same payouts. Your customers won't see a change either.</p>
<p>What's worth your time: we've added features since you came on board, and there's more coming with the rebrand. Kealoha is setting up short walkthroughs — email her at kealoha@discocater.com and she'll find a time that works.</p>
<p>Disco Cater Concierge</p>`
  return layout(body, { showFooter: false })
}

/** True when the campaign has been halted. Read before every single send. */
export async function isCampaignHalted(campaign = REBRAND_CAMPAIGN): Promise<boolean> {
  const rows = (await sql`
    SELECT halted_at FROM marketing_campaign_control WHERE campaign = ${campaign} LIMIT 1
  `) as { halted_at: string | null }[]
  return !!rows[0]?.halted_at
}

/** Stop the campaign. Idempotent. */
/** "3 minutes" / "40 seconds", for the recovered reply. */
export function minutesWords(ms: number): string {
  const sec = Math.round(ms / 1000)
  if (sec < 90) return `${sec} second${sec === 1 ? '' : 's'}`
  const m = Math.round(sec / 60)
  return `${m} minute${m === 1 ? '' : 's'}`
}

export async function haltCampaign(by: string, note?: string, campaign = REBRAND_CAMPAIGN): Promise<void> {
  await sql`
    INSERT INTO marketing_campaign_control (campaign, halted_at, halted_by, note, updated_at)
    VALUES (${campaign}, NOW(), ${by}, ${note ?? null}, NOW())
    ON CONFLICT (campaign) DO UPDATE
      SET halted_at = NOW(), halted_by = ${by}, note = ${note ?? null}, updated_at = NOW()
  `
}

/** Clear the halt so a paused campaign can continue. */
export async function resumeCampaign(campaign = REBRAND_CAMPAIGN): Promise<void> {
  await sql`
    INSERT INTO marketing_campaign_control (campaign, halted_at, halted_by, note, updated_at)
    VALUES (${campaign}, NULL, NULL, NULL, NOW())
    ON CONFLICT (campaign) DO UPDATE
      SET halted_at = NULL, halted_by = NULL, note = NULL, updated_at = NOW()
  `
  await resolveAlert(`campaign-halt:${campaign}`, 'Resolved: the campaign was resumed.')
}

// Claim an address. Returns false when it was already claimed — i.e. a previous
// run already sent it, or died mid-send after claiming. Either way this run
// must not send it. ON CONFLICT DO NOTHING makes the check and the claim one
// atomic statement, so two concurrent drivers cannot both win.
export async function claim(r: CampaignRecipient, campaign: string): Promise<boolean> {
  const rows = (await sql`
    INSERT INTO marketing_send_log (campaign, email, restaurant_name, greeting_name, outcome)
    VALUES (${campaign}, ${r.email.toLowerCase().trim()}, ${r.restaurantName}, ${r.greetingName}, 'claimed')
    ON CONFLICT (campaign, email) DO NOTHING
    RETURNING email
  `) as { email: string }[]
  return rows.length > 0
}

/**
 * Hand a claim back, so a recipient we decided NOT to send to right now returns
 * to the pool instead of sitting at 'claimed' forever. Scoped to outcome
 * 'claimed' so it can never erase a row that already recorded a real send.
 */
export async function releaseClaim(email: string, campaign: string): Promise<void> {
  await sql`
    DELETE FROM marketing_send_log
     WHERE campaign = ${campaign} AND email = ${email.toLowerCase().trim()} AND outcome = 'claimed'
  `
}

export async function recordResult(
  email: string, campaign: string, outcome: 'sent' | 'failed',
  messageId: string | null, error: string | null,
): Promise<void> {
  await sql`
    UPDATE marketing_send_log
       SET outcome = ${outcome}, message_id = ${messageId}, error = ${error}, sent_at = NOW()
     WHERE campaign = ${campaign} AND email = ${email.toLowerCase().trim()}
  `
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Retry a DATABASE operation through a transient fault.
 *
 * WHY THIS EXISTS: day one died after 37 messages on a Neon `ECONNRESET`. The
 * laptop had gone to idle sleep at 16:27 and dark-woke at 16:43 (confirmed in
 * pmset), which killed the HTTP connection under the next query. Over eleven
 * days on a laptop, a dropped connection is an EXPECTED event, not an
 * exceptional one, and it must not end a run.
 *
 * ONLY DATABASE CALLS GO THROUGH THIS. sendEmail is deliberately NOT retried:
 * a failed send has an AMBIGUOUS outcome — Mailgun may have accepted the
 * message and lost the response — so retrying it risks delivering the same
 * announcement twice, which cannot be taken back. A DB write is idempotent
 * here (claim is ON CONFLICT DO NOTHING; recordResult is an UPDATE), so
 * repeating one is safe in a way repeating a send is not.
 */
const TRANSIENT = /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|Connection terminated|timeout/i

// ── THE BUDGET, AND WHY IT IS TEN MINUTES ───────────────────────────────────
// 25 attempts: 1s, 2s, 4s, 8s, 16s, then 30s a time (the cap) — about 10 minutes
// of wall clock before the run gives up.
//
// It was 6 attempts, roughly 31 seconds. That is shorter than a real outage:
// this run died TWICE on `ENOTFOUND api.c-8.us-east-1.aws.neon.tech`, a DNS
// failure that outlasted the budget both times and ended an eleven-day send
// over a blip the laptop recovered from minutes later. Restarting is safe but
// manual, and the campaign is only sending while someone notices.
//
// Ten minutes is chosen against what is actually being waited on: a laptop's
// network dropping (sleep, a wifi change, a DNS hiccup) resolves in seconds to
// a few minutes, while an outage genuinely longer than ten minutes is not a
// blip and a person should hear about it. The pacing cost of being wrong is
// nil — the loop is already spending 30s+ between messages.
//
// THIS STILL CANNOT MASK A REAL FAILURE, by three separate mechanisms:
//   • Only TRANSIENT-matching errors retry at all. A constraint violation, a
//     syntax error, a permissions failure — anything not in that regex — throws
//     on the FIRST attempt, exactly as before. A longer budget buys a wrong
//     query nothing.
//   • Exhaustion still throws, the driver's catch still exits non-zero, and the
//     run still stops. Nothing here converts a failure into a silent skip.
//   • A sustained outage is now ANNOUNCED rather than merely logged: once the
//     retries pass a minute, ops is alerted, and alerted again when the budget
//     is spent. alertOps writes to the console and a webhook and touches no
//     database, so it still works when the database is the thing that is gone.
const DB_RETRY_ATTEMPTS = RETRY_ATTEMPTS
// Alert once the outage is clearly not a blip — after the 1+2+4+8+16s ramp.
const DB_RETRY_ALERT_AFTER = 6
/** Same ramp as the shared helper, for the send's own narrower retry. */
const RETRY_ALERT_AFTER_SEND = 6

export async function withDbRetry<T>(label: string, fn: () => Promise<T>, attempts = DB_RETRY_ATTEMPTS): Promise<T> {
  // The body moved to lib/marketing/transient-retry.ts so campaign-health.ts can
  // use the SAME retry for its Mailgun reads without a circular import (this file
  // already imports that one). Behaviour for database calls is unchanged; this
  // wrapper is kept because scripts/ imports it by name.
  return withTransientRetry('database', label, fn, attempts)
}

/**
 * Send the campaign to `recipients`, in order, one at a time.
 *
 * `opts.pace` defaults to true. It is set false ONLY for a single-recipient
 * draft, where there is nothing to pace against — never for a real batch.
 */
export async function runCampaign(
  recipients: CampaignRecipient[],
  opts?: {
    campaign?: string; pace?: boolean; profile?: CampaignProfile
    onProgress?: (o: SendOutcome) => void
    /** Confine sending to the 8:45am-11:00pm ET window, pausing in between. */
    window?: boolean
    /** Stop the run automatically on a deliverability problem. */
    health?: CampaignHealth
    /** How often, in messages, to re-poll Mailgun for the health checks. */
    healthEvery?: number
    mailgunKey?: string
  },
): Promise<SendOutcome[]> {
  const profile = opts?.profile ?? REBRAND_PROFILE
  const campaign = opts?.campaign ?? profile.campaign
  const pace = opts?.pace !== false
  const health = opts?.health
  const healthEvery = opts?.healthEvery ?? 20
  await runMigrations()

  // NM OS'S DO-NOT-CONTACT LIST, BEFORE ANYTHING IS CLAIMED OR SENT. Loading it
  // throws if NM OS cannot answer (lib/marketing/nm-do-not-contact.ts), so a run
  // that cannot check refuses to start. It is checked here as well as in each
  // script's recipient list so that no caller of runCampaign -- a new campaign, a
  // --test, an --only file -- can send without it, and it refreshes every 30
  // minutes because a run lasts days. Mailgun's unsubscribe lists remain the
  // second layer at send time.
  const dnc = new NmDoNotContactGuard(recipients.map(r => r.email))
  await dnc.load()

  const results: SendOutcome[] = []
  let sentThisRun = 0

  // Stop sending AND trip the kill flag, so neither this process nor a later
  // one resumes without a person clearing it.
  async function autoHalt(email: string, reason: string): Promise<SendOutcome> {
    await haltCampaign('auto-halt', reason, campaign)
    await alertOnce(`campaign-halt:${campaign}`, {
      severity: 'urgent',
      headline: `Campaign paused automatically — ${campaign}`,
      lines: [haltReasonInWords(reason)],
      action: "check the list and the sending domain's health, then resume it in Admin › Marketing.",
      context: { campaign, reason, ...(health ? { snapshot: health.snapshot() } : {}) },
    })
    const out: SendOutcome = { email, status: 'auto-halted', reason }
    results.push(out); opts?.onProgress?.(out)
    return out
  }

  for (let i = 0; i < recipients.length; i++) {
    const r = recipients[i]

    // THE WINDOW GATE SITS BEFORE THE CLAIM, deliberately. Claiming and then
    // waiting hours would leave a row marked 'claimed' for a message not yet
    // sent, and a crash during the pause would make a re-run skip it — the one
    // way this loop could silently LOSE a recipient rather than merely repeat
    // work. Nothing is claimed until sending is actually about to happen.
    if (opts?.window) {
      while (!inSendWindow(new Date())) {
        const waitMs = msUntilWindowOpen(new Date())
        console.log(`[campaign] outside the send window at ${describeWindow(new Date())} ET — pausing ${Math.round(waitMs / 60000)} min`)
        // Jittered, and capped per iteration so a long pause re-checks the clock
        // rather than trusting one computation made before a DST shift.
        await sleep(Math.min(waitMs, 5 * 60_000) + Math.floor(Math.random() * 30_000))
      }
    }

    // Re-read before every send, so a halt takes effect on the next message
    // rather than the next run.
    if (await withDbRetry('halt-check', () => isCampaignHalted(campaign))) {
      const out: SendOutcome = { email: r.email, status: 'halted' }
      results.push(out); opts?.onProgress?.(out)
      break
    }

    // Deliverability checks run BETWEEN MESSAGES, not at the end of the day.
    // Polled on a cadence because each poll is a paged API read; the counters
    // that need no network (consecutive failures, auth errors) are evaluated
    // every single time regardless.
    if (health) {
      if (sentThisRun > 0 && sentThisRun % healthEvery === 0 && opts?.mailgunKey) {
        // The poll itself retries transient Mailgun errors (see transient-retry).
        // This catch is the backstop for everything else: a health poll is an
        // OBSERVATION, and failing to observe is not a reason to stop sending.
        // The counters that need no network — consecutive failures, auth errors —
        // are still evaluated below on every single recipient regardless.
        try {
          await health.poll(opts.mailgunKey)
          await noteJobSuccess('campaign-health-poll')
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          console.warn(`[campaign] health poll failed, keeping the previous snapshot: ${msg.slice(0, 120)}`)
          await noteJobFailure('campaign-health-poll', msg)
        }
      }
      const verdict = health.evaluate()
      if (verdict.halt) { await autoHalt(r.email, verdict.reason ?? 'unspecified'); break }
    }

    if (await dnc.isBlocked(r.email)) {
      const out: SendOutcome = { email: r.email, status: 'skipped-do-not-contact' }
      results.push(out); opts?.onProgress?.(out)
      continue
    }

    if (!(await withDbRetry('claim', () => claim(r, campaign)))) {
      const out: SendOutcome = { email: r.email, status: 'skipped-already-sent' }
      results.push(out); opts?.onProgress?.(out)
      continue
    }

    // ── THE WINDOW, RE-CHECKED IMMEDIATELY BEFORE THE SEND ─────────────────
    // The gate above runs before the claim, which is right — but everything
    // between them can take HOURS. The halt-check and the claim each retry a
    // flaky database for up to the full budget, and on 18 Oct that pushed a
    // message out at 1:23 AM ET, two and a half hours after the window closed.
    // The clock was simply read too early.
    //
    // So check again here, with nothing left to do but send. If the window has
    // closed in the meantime the claim is HANDED BACK before we wait, so this
    // cannot strand a recipient at 'claimed' the way a bare pause-after-claim
    // would, and then re-claimed when the window reopens. If someone else has
    // taken it by then, we skip rather than send twice.
    if (opts?.window && !inSendWindow(new Date())) {
      await withDbRetry('release-claim', () => releaseClaim(r.email, campaign)).catch(() => {})
      while (!inSendWindow(new Date())) {
        const waitMs = msUntilWindowOpen(new Date())
        console.log(`[campaign] window closed while preparing ${r.email} — claim released, pausing ${Math.round(waitMs / 60000)} min`)
        await sleep(Math.min(waitMs, 5 * 60_000) + Math.floor(Math.random() * 30_000))
      }
      if (!(await withDbRetry('reclaim', () => claim(r, campaign)))) {
        const out: SendOutcome = { email: r.email, status: 'skipped-already-sent' }
        results.push(out); opts?.onProgress?.(out)
        continue
      }
    }

    const html = profile.render(r.greetingName)
    // text is intentionally NOT passed — sendEmail derives it via htmlToText so
    // the plain part cannot drift from the HTML.
    // ── SEND, WITH A DELIBERATELY NARROWER RETRY THAN EVERYTHING ELSE ──────
    // sendEmail never throws — it returns { success:false, error } — so a network
    // failure here has never ended the run, and the 15 Oct crash came from the
    // health poll, not from here. What it DID do was burn the recipient: claim()
    // has already written their row, so a send that fails is a person who never
    // receives the announcement and is never retried.
    //
    // So this retries, but ONLY on PRE_DELIVERY errors — a connect timeout or a
    // DNS failure, where the request provably never reached Mailgun and so cannot
    // have been delivered. Anything else (a 4xx, a response that failed to read,
    // a socket dropped mid-request) stays single-shot, because Mailgun may have
    // accepted the message and lost the response, and re-sending would deliver
    // the same announcement twice to a real person. That ambiguity is why sends
    // were left un-retried in the first place, and it still stands.
    let res = await sendEmail({
      to: r.email,
      subject: profile.subject,
      html,
      from: profile.from,
      replyTo: profile.replyTo,
      domain: profile.domain,
      skipStandingBcc: true,
      tags: campaignTags(profile),
    })
    if (!res.success && PRE_DELIVERY.test(res.error ?? '')) {
      let alerted = false
      const startedAt = Date.now()
      for (let attempt = 1; attempt < RETRY_ATTEMPTS && !res.success; attempt++) {
        if (attempt === RETRY_ALERT_AFTER_SEND && !alerted) {
          alerted = true
          await alertOnce(`campaign-unreachable:Mailgun`, {
            severity: 'warn',
            headline: `Campaign can't reach Mailgun — ${campaign}`,
            lines: ['Sending is paused while Disco retries for up to 10 minutes. Nothing to do yet.'],
            context: { error: shortError(res.error ?? ''), elapsedSec: Math.round((Date.now() - startedAt) / 1000) },
          })
        }
        const backoff = Math.min(1000 * 2 ** (attempt - 1), 30_000) + Math.floor(Math.random() * 1000)
        console.warn(`[campaign] send to ${r.email} could not reach Mailgun (${(res.error ?? '').slice(0, 70)}) — retry ${attempt}/${RETRY_ATTEMPTS - 1} in ${Math.round(backoff / 1000)}s`)
        await sleep(backoff)
        res = await sendEmail({
          to: r.email,
          subject: profile.subject,
          html,
          from: profile.from,
          replyTo: profile.replyTo,
          domain: profile.domain,
          skipStandingBcc: true,
          tags: campaignTags(profile),
        })
        // Stop retrying the moment the failure stops being provably pre-delivery.
        if (!res.success && !PRE_DELIVERY.test(res.error ?? '')) break
      }
      if (res.success && alerted) {
        await resolveAlert('campaign-unreachable:Mailgun', `Mailgun is back after ${minutesWords(Date.now() - startedAt)}; the campaign carried on.`)
      }
    }

    health?.recordSend(res.success, res.error ?? null)

    if (res.success) {
      sentThisRun++
      await withDbRetry('record-sent', () => recordResult(r.email, campaign, 'sent', res.id ?? null, null))
      const out: SendOutcome = { email: r.email, status: 'sent', messageId: res.id ?? null }
      results.push(out); opts?.onProgress?.(out)
    } else {
      await withDbRetry('record-failed', () => recordResult(r.email, campaign, 'failed', null, res.error ?? 'unknown'))
      const out: SendOutcome = { email: r.email, status: 'failed', error: res.error ?? 'unknown' }
      results.push(out); opts?.onProgress?.(out)
    }

    // An auth error or a failure streak must stop the run on the spot rather
    // than waiting for the next polling interval — both mean every further
    // message is wasted, and one of them means we are not authenticated at all.
    if (health) {
      const verdict = health.evaluate()
      if (verdict.halt) { await autoHalt(r.email, verdict.reason ?? 'unspecified'); break }
    }

    if (pace && i < recipients.length - 1) {
      await sleep(MIN_GAP_MS + Math.floor(Math.random() * JITTER_MS))
    }
  }
  return results
}
