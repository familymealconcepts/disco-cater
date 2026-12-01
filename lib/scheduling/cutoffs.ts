// Three-tier ordering scheduling: Lead Time + Daily Cutoff + Hard Cutoff.
//
// WHY THIS IS CLIENT-SIDE: FM computes availability on the server
// (GET /public-api/mealPackages/{ref}/availableDates|availablePickUp and the
// menuPackages /availableTime variant — meal-package.service.ts:272-292). Those
// are opaque endpoints; the date math isn't in the FM Angular source. FM's
// per-menu model also has only ONE cutoff (scheduleOption.cutOffType =
// NO | DAILY | BY_DATE, with cutOff a time and cutOffDate a DATE) — it cannot
// express a Daily Cutoff and a Hard Cutoff at the same time, and cutOffDate
// carries no time. Per the session rule ("where FM doesn't expose what we need
// server-side, build client-side to match the spec"), this module implements
// the three stacked tiers precisely.
//
// FM field mapping (read by the adapter below):
//   Lead Time   → scheduleOption.prepTime   (total hours = days*24 + hours)
//   Daily Cutoff→ scheduleOption.cutOff      ("HH:mm" time-of-day)
//   Hard Cutoff → scheduleOption.cutOffDate  ("YYYY-MM-DD" or "YYYY-MM-DDTHH:mm")
//                 Disco-native: disco_menus.hard_cutoff_date (+ optional
//                 hard_cutoff_time, restaurant-local) via composeHardCutoff;
//                 evaluated by isHardCutoffPassed.

// ── Core (pure, testable) ────────────────────────────────────────────────────

export interface CutoffConfig {
  leadTimeMinutes: number
  dailyCutoff?: string | null // "HH:mm"
  hardCutoff?: Date | null
}

const MIN = 60_000
const DAY_MS = 86_400_000

/**
 * The restaurant's WALL CLOCK for a real instant, expressed as a Date whose
 * LOCAL fields carry that wall clock.
 *
 * WHY THIS EXISTS. Every other date in this module is a wall-clock value: slot
 * times are "HH:mm" strings the restaurant typed, and dates are built with
 * `new Date(\`${'${dateStr}'}T00:00:00\`)`, which the runtime reads in ITS OWN zone. Only
 * `now` was a real instant, so the entire comparison was performed in whatever
 * timezone the code happened to be running in — and this module runs in two very
 * different ones: the customer's browser (the picker) and UTC on Vercel (the
 * placement gate).
 *
 * Same code, same instant, same restaurant, before this fix — Razzis Pizzeria
 * (America/Los_Angeles) on 2026-09-01, against FM's 29 slots:
 *
 *     TZ=America/New_York      17 slots
 *     TZ=America/Los_Angeles   29 slots   <- FM's answer
 *     TZ=UTC                    1 slot    <- what the placement gate saw
 *
 * That last row is the real damage: the browser could offer a slot the server
 * then refused, so the customer got a failed checkout with no explanation. FM
 * computes lead time in the restaurant's own timezone, which is also the only
 * answer a restaurant would recognise — 24 hours' notice means 24 hours by the
 * kitchen's clock, not by the diner's.
 *
 * Shifting `now` into restaurant wall-clock space puts it in the same space as
 * everything it is compared against, so no other function in this module needs
 * to know about timezones. Falls back to the raw instant when the zone is absent
 * or unrecognised — the previous behaviour, never a throw.
 */
// Exported for lib/menu/category-lead-time.ts, which must shift `now` into the
// restaurant's clock exactly the way this module's own gates do — a second
// implementation is how the picker and the server gate drift apart.
export function wallClockInZone(instant: Date, tz?: string | null): Date {
  if (!tz) return instant
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(instant)
    const get = (t: string) => Number(parts.find(x => x.type === t)?.value)
    const y = get('year'), mo = get('month'), d = get('day')
    let h = get('hour')
    if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d) || !Number.isFinite(h)) return instant
    if (h === 24) h = 0                     // some ICU builds emit "24" for midnight
    return new Date(y, mo - 1, d, h, get('minute') || 0, get('second') || 0, 0)
  } catch {
    return instant                          // unknown IANA zone — behave as before
  }
}

function startOfDay(d: Date): Date {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}
function hhmmToMinutes(t: string | null | undefined): number {
  // Defensive: FM emits null pickup times for closed days. Returning NaN makes
  // the callers treat the slot as not-bookable instead of throwing on null.split.
  if (!t) return NaN
  const [h, m] = String(t).split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}
function atTime(day: Date, minutes: number): Date {
  const x = startOfDay(day)
  x.setMinutes(minutes)
  return x
}

/**
 * Earliest valid pickup/delivery datetime given Lead Time + Daily Cutoff.
 *
 * Rule (matches the four lead/daily test cases):
 *   leadAbsolute = now + leadTime
 *   earliestDay  = startOfDay(leadAbsolute)              // lead time floors the day
 *   if dailyCutoff set AND now's time-of-day > dailyCutoff: earliestDay += 1 day
 *   earliest     = max(leadAbsolute, pastCutoff ? startOfTomorrow : now)
 *
 * THE DAILY CUTOFF ONLY AFFECTS SAME-DAY ORDERING. Past it, no more orders for
 * today; prep time does everything else. It is neither a floor on the pickup
 * TIME (that was one defect) nor an extra day added to the lead time's day (that
 * was another) — both are documented in the body.
 *
 * Using startOfDay(leadAbsolute) (rather than today + leadTimeDays) makes the
 * hours component carry across midnight correctly; the spec's day-only examples
 * still pass.
 */
export function earliestPickup(now: Date, cfg: CutoffConfig): Date {
  const leadAbsolute = new Date(now.getTime() + cfg.leadTimeMinutes * MIN)
  if (!cfg.dailyCutoff) return leadAbsolute

  const cutoff = hhmmToMinutes(cfg.dailyCutoff)
  if (!Number.isFinite(cutoff)) return leadAbsolute
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  if (nowMinutes <= cutoff) return leadAbsolute

  // PAST THE CUTOFF: no more orders for TODAY. That is all the cutoff does.
  //
  //   earliest = max(now + prepTime, pastCutoff ? startOfTomorrow : now)
  //
  // So a 15:45 cutoff with no prep time means the earliest slot is tomorrow;
  // with 48h prep the cutoff is IRRELEVANT, because 48 hours out is already
  // past today either way. Prep time does the rest.
  //
  // This replaces a rule that added a whole DAY to the lead time's day whenever
  // the cutoff had passed, which double-counted: a 12-hour prep placed at 21:00
  // was pushed to the day after tomorrow. Scored against FM's live
  // availablePickUp for every DAILY-cutoff menu in the estate
  // (scripts/audit-daily-cutoff-semantics.ts, 46 menus). Of the 11 cases where
  // the rules actually disagree, the old one matched FM once and this one
  // matches 10 times. It recovered ~407 slots across 10 restaurants, 8 live,
  // each of which had been losing its ENTIRE first bookable day — including all
  // six DeCheco's locations.
  //
  // THE TWO REMAINING DISAGREEMENTS ARE FM BEING WRONG, and are the reason this
  // is not written as "match FM". Disco is authoritative post-conversion:
  //   OBAO (prep 24h, cutoff 19:00, window 12:00-22:30) — ordering at 21:45,
  //     24 hours out is 21:45 tomorrow, inside tomorrow's window. This offers
  //     those 4 slots; FM refuses the whole day.
  //   The Winkin' Rooster (prep 48h, cutoff 15:45, open Mon-Fri 10:00-17:30) —
  //     48 hours out clears Thursday entirely. This offers Thursday's 31 slots;
  //     FM refuses them and opens on Friday.
  // Both are FM over-rolling. Neither is a booking hole: leadAbsolute below
  // still enforces the kitchen's real prep window independently, so nothing
  // here can offer a slot inside it.
  const startOfTomorrow = startOfDay(now)
  startOfTomorrow.setDate(startOfTomorrow.getDate() + 1)   // not +DAY_MS — DST
  return leadAbsolute.getTime() >= startOfTomorrow.getTime() ? leadAbsolute : startOfTomorrow
}


/** True once the hard cutoff has passed — ordering is globally closed. */
export function isOrderingClosed(now: Date, cfg: CutoffConfig): boolean {
  return !!cfg.hardCutoff && now.getTime() > cfg.hardCutoff.getTime()
}

/**
 * A slot is bookable iff ordering isn't closed and the slot is at/after the
 * earliest pickup.
 *
 * ── THE HARD CUTOFF BOUNDS WHEN YOU MAY ORDER, NOT WHEN YOU MAY COLLECT ────
 * This used to carry a third test — `slot > cfg.hardCutoff → false` — which
 * treated the cutoff as an upper bound on the PICKUP datetime. That is the
 * opposite of what the field means. The portal labels it "Ordering closes
 * after this date", and parseHardCutoff resolves a date-only value to
 * 23:59:59 precisely so the whole of that day is still orderable — both read
 * it as a deadline for placing the order.
 *
 * Read as a pickup bound it makes a pre-order menu impossible, which is the
 * entire point of a seasonal menu: Black Bear BBQ's Thanksgiving Menu is
 * "order by 11/21, collect 11/24-11/25", and every slot on both collection
 * days was disabled because they fall after the ordering deadline. The menu
 * showed "Ordering for this menu has closed" on 2026-10-07, six weeks early.
 *
 * isOrderingClosed on the line above is the correct and sufficient enforcement:
 * once now is past the cutoff, nothing is bookable. The removed line could only
 * ever reject slots the restaurant had deliberately scheduled.
 */
export function isSlotEnabled(now: Date, cfg: CutoffConfig, slot: Date): boolean {
  if (isOrderingClosed(now, cfg)) return false
  if (slot.getTime() < earliestPickup(now, cfg).getTime()) return false
  return true
}

// ── FM adapter + date/time generation ────────────────────────────────────────

export interface FmScheduleLike {
  prepTime?: number // total lead hours
  cutOff?: string | null // daily cutoff "HH:mm"
  cutOffDate?: string | null // hard cutoff date or datetime
  cutOffType?: string | null
  // FM emits null from/to for closed days — reflected here so the null-guard is honest.
  repeatWeekDays?: { days: string; fromPickUpTime: string | null; toPickUpTime: string | null }[]
  rollingAvailability?: number
  // Menu Availability = Custom (date range) — the menu is orderable ONLY within
  // [startDate, endDate], on top of (not instead of) the day-of-week pickup
  // window. Absent when availability is "Always".
  startDate?: string | null
  endDate?: string | null
  skippedDays?: (SkippedDay | string)[] | null
  /**
   * IANA zone of the RESTAURANT (disco_restaurant_cache.timezone), e.g.
   * "America/Los_Angeles". Every rule in this module is evaluated against the
   * restaurant's own clock when this is present — see wallClockInZone. Omit it
   * and the module falls back to the runtime's zone, which is what produced the
   * picker-vs-placement-gate disagreement this field exists to end.
   */
  timezone?: string | null
  /**
   * Minutes a THIRD-PARTY DELIVERY slot sits after the food-ready time it is
   * validated against — 30 when the restaurant ticked "Shift third-party
   * delivery times by 30 minutes" AND this menu's delivery method is explicitly
   * THIRD_PARTY AND the restaurant is Disco-native; absent (0) otherwise. Set by
   * the server when it builds a scheduleOption (thirdPartyShiftFor). It applies
   * ONLY to a DELIVERY order on this menu — see slotShiftMinutes. Pickup never
   * reads it.
   */
  thirdPartyShiftMinutes?: number
}
/**
 * A menu blackout, in FM's own shape.
 *
 * `intervals` EMPTY (or absent) blocks the WHOLE DATE. `intervals` present blocks
 * only those hours and leaves the rest of the day orderable — FM's
 * MealPackageServiceImpl.getMenuSkippedDates only treats a skip as a date-level
 * block when `CollectionUtils.isEmpty(sd.getIntervals())`.
 *
 * Times are "HH:mm" here. FM sends LocalTime as "H:mm:ss" with a SINGLE-DIGIT hour
 * ("9:00:00", "0:45:00"), which the importer normalizes on the way in — never
 * slice(0,5) an FM time, it yields "0:45" for 00:45.
 */
interface SkippedInterval { fromTime?: string; toTime?: string }
interface SkippedDay { fromDate?: string; toDate?: string; intervals?: SkippedInterval[] | null }

const DAY_NAMES = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']
// FM's pickup grid is 15 minutes, and Disco re-derives that grid from FM's own
// scheduleOption rather than calling availablePickUp — so this constant IS the
// customer's choice of times, for FM-backed and native restaurants alike. It was
// 30 from this module's first commit (f8e7028, 2026-05-28); never 15, so this is
// a long-standing divergence rather than a regression. At 30 a restaurant whose
// FM storefront offered 49 slots offered 24 here (Veselka, 09:00-21:00), and the
// restaurant portal's own hours picker (TimeSelect) has always let a restaurant
// set a window on :15/:45 that this grid could not then honour.
//
// 15 is a divisor of 30, so every time the 30-minute grid ever produced is still
// on this one: no stored order time is stranded, and no re-validation of an
// existing booking changes answer.
const SLOT_MINUTES = 15
const MINUTES_PER_DAY = 24 * 60

// ── THIRD-PARTY DELIVERY SHIFT ("Shift third-party delivery times by 30 min") ─
//
// Peter, 2026-11-10. A courier collects the food 30 minutes before the delivery
// time (fulfillmentDateTime in lib/order/fulfillment-time.ts), so a 10:00 third-
// party delivery used to mean food ready at 9:30 — before a 10:00 window opens,
// with the lead time measured to 10:00 instead of to when the kitchen must be
// done. With the restaurant's box ticked, a third-party delivery slot is the
// FOOD-READY slot plus 30: the window, blackouts (whole and partial-day), closed
// days, lead time (menu and category), cutoffs and horizon are ALL evaluated on
// the ready time, unchanged, and the slot shown and stored is ready + 30.
//
// THIS IS THE ONLY PLACE THE SHIFT IS COMPUTED. The pickers, the placement gate,
// the category lead check and the order-edit switch all call these helpers, so
// the picker and the server cannot disagree about which slots exist.
//
// NEVER INTO THE NEXT DAY. The last delivery slot is 23:45 (Peter: "stop at
// 11:45pm"); a ready slot whose shifted time would pass it is dropped rather
// than rolled onto the next date — the date, the daily cap and every blackout
// belong to one calendar day.
export const THIRD_PARTY_SHIFT_MINUTES = 30
export const LAST_SLOT_MINUTE = MINUTES_PER_DAY - SLOT_MINUTES // 23:45

/** disco_menus.delivery_settings.method set EXPLICITLY to third-party. An unset
 *  method (which checkout treats as third-party) is deliberately NOT shifted —
 *  Peter's ruling: only a menu someone actually set to third-party moves. */
export function isExplicitThirdPartyMethod(method: unknown): boolean {
  return typeof method === 'string' && method.trim().toUpperCase() === 'THIRD_PARTY'
}

/** The shift a menu's third-party delivery slots carry: 30 only when the box is
 *  ticked, the restaurant is Disco-native (FM-backed restaurants: FM owns their
 *  ordering, so the flag is ignored), and the menu is explicitly third-party. */
export function thirdPartyShiftFor(opts: { flag: unknown; isDiscoNative: boolean; deliveryMethod: unknown }): number {
  return opts.flag === true && opts.isDiscoNative === true && isExplicitThirdPartyMethod(opts.deliveryMethod)
    ? THIRD_PARTY_SHIFT_MINUTES : 0
}

/** The shift that applies to an order of `orderType` on this schedule: the
 *  menu's third-party shift for DELIVERY, always 0 for PICKUP. */
export function slotShiftMinutes(s: Pick<FmScheduleLike, 'thirdPartyShiftMinutes'> | null | undefined, orderType: string | null | undefined): number {
  if (String(orderType || '').toUpperCase() !== 'DELIVERY') return 0
  const n = Number(s?.thirdPartyShiftMinutes)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/** Move a same-day "HH:mm[:ss]" by `delta` minutes. Null when the result leaves
 *  [00:00, 23:45] — a shift never crosses midnight. Keeps the input's shape
 *  (seconds present → "HH:mm:ss"). */
export function shiftSlotTime(time: string | null | undefined, delta: number): string | null {
  if (!time || !/^\d{1,2}:\d{2}/.test(String(time))) return null
  const m = hhmmToMinutes(String(time)) + Math.round(delta || 0)
  if (!Number.isFinite(m) || m < 0 || m > LAST_SLOT_MINUTE) return null
  const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  return String(time).split(':').length > 2 ? `${hhmm}:00` : hhmm
}

/** The FOOD-READY time every scheduling rule is checked against, for a slot
 *  carrying `shift`. Identity when shift is 0. */
export function readyTimeForSlot(time: string | null | undefined, shift: number): string | null {
  if (!shift) return time ? String(time) : null
  return shiftSlotTime(time, -shift)
}

/** An order switched between fulfillments keeps its FOOD-READY time: 10:00
 *  pickup → 10:30 shifted third-party delivery, and back. Null when the move
 *  would cross midnight (the caller refuses and asks for a time). */
export function timeAfterFulfillmentSwitch(time: string | null | undefined, fromShift: number, toShift: number): string | null {
  if (!time) return null
  if ((fromShift || 0) === (toShift || 0)) return String(time)
  return shiftSlotTime(time, (toShift || 0) - (fromShift || 0))
}

function parseHardCutoff(raw?: string | null): Date | null {
  if (!raw) return null
  // Date-only ("YYYY-MM-DD") → whole day allowed, so the bound is end of day.
  // Full datetime ("YYYY-MM-DDTHH:mm") → exact local time.
  return raw.includes('T') ? new Date(raw) : new Date(`${raw}T23:59:59`)
}

// ── Hard cutoff: date, or date + restaurant-local time ───────────────────────
//
// disco_menus stores the hard cutoff as hard_cutoff_date (DATE) plus an
// OPTIONAL hard_cutoff_time (TIME, restaurant-local). They reach this module
// as ONE string in FM's cutOffDate shape, composed by composeHardCutoff():
//
//   time NULL  → "YYYY-MM-DD"        (exactly what was emitted before the time
//                                      column existed — date-only is unchanged)
//   time set   → "YYYY-MM-DDTHH:mm"  (a shape parseHardCutoff already accepted
//                                      from FM, so nothing downstream changes)

/** disco_menus.hard_cutoff_date + hard_cutoff_time → the cutOffDate string the
 *  engine reads. A null/blank time yields the bare date, byte-for-byte what was
 *  emitted before the time column existed. */
export function composeHardCutoff(date: string | null | undefined, time: string | null | undefined): string | null {
  const d = String(date || '').trim()
  if (!d) return null
  const t = String(time || '').trim()
  const m = /^(\d{1,2}):(\d{2})/.exec(t)
  if (!m) return d
  return `${d}T${m[1].padStart(2, '0')}:${m[2]}`
}

/**
 * The real UTC instant at which the wall clock in `tz` reads the given local
 * date+time. DST is resolved through Intl (never a fixed offset), using the
 * same disambiguation as Temporal's "compatible" mode:
 *
 *   • a time that occurs TWICE (fall back, e.g. 01:30 on the first Sunday of
 *     November in the US) resolves to the FIRST occurrence — for a cutoff that
 *     is the earlier, conservative close;
 *   • a time that never occurs (spring forward, e.g. 02:30) resolves to the
 *     instant the clock would show if it had not jumped — 02:30 → 03:30 DST.
 *
 * Returns null when `tz` is absent or not a zone Intl recognises, so the caller
 * can fall back to the runtime's zone (the behaviour before timezones existed).
 *
 * This is the same Intl technique as lib/timezone.ts localDayBoundaryToUTC,
 * which cannot be imported here: it imports lib/db, and this module ships in
 * the customer's browser bundle.
 */
export function zonedLocalToInstant(
  y: number, mo: number, d: number, h: number, mi: number, s: number, tz?: string | null,
): number | null {
  if (!tz) return null
  let fmt: Intl.DateTimeFormat
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
  } catch {
    return null
  }
  // offset(t) = (wall clock at t, read as if it were UTC) − t
  const offsetAt = (t: number): number => {
    const parts = fmt.formatToParts(new Date(t))
    const get = (k: string) => Number(parts.find(p => p.type === k)?.value)
    let hh = get('hour')
    if (hh === 24) hh = 0
    return Date.UTC(get('year'), get('month') - 1, get('day'), hh, get('minute'), get('second')) - Math.floor(t / 1000) * 1000
  }
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s)
  if (!Number.isFinite(asUtc)) return null
  // The offsets in force 12h either side bracket any transition on this date.
  const before = offsetAt(asUtc - 12 * 3_600_000)
  const after = offsetAt(asUtc + 12 * 3_600_000)
  const candidates = [...new Set([before, after])]
    .map(off => asUtc - off)
    .filter(t => offsetAt(t) === asUtc - t)       // the wall clock really reads y-mo-d h:mi:s at t
    .sort((a, b) => a - b)
  if (candidates.length) return candidates[0]    // 1 = normal; 2 = repeated hour → first
  return asUtc - before                          // skipped hour → shift forward by the gap
}

/**
 * IS THE HARD CUTOFF PASSED AT INSTANT `instant`, FOR A RESTAURANT IN `tz`?
 * Pure; the single rule the picker, the "ordering closed" banner and the
 * server-side placement gate all evaluate (via orderingClosed /
 * buildAvailableDates / buildAvailableTimes / isDateTimeBookable).
 *
 * `cutOffDate` is FM's / composeHardCutoff's shape:
 *   "YYYY-MM-DD"            date-only  — the cutoff moment is 23:59:59 local
 *   "YYYY-MM-DDTHH:mm[:ss]" with time  — the cutoff moment is that local time
 *   ending "Z" / "±HH:mm"   an absolute instant — used as-is
 *
 * SEMANTICS — INCLUSIVE OF THE CUTOFF MOMENT, same rule as before the time
 * existed. Ordering is closed once `instant`, truncated to the whole second,
 * is STRICTLY AFTER the cutoff moment (the `now > hardCutoff` test this module
 * has always used, and the reason parseHardCutoff resolves a bare date to
 * 23:59:59). So:
 *   date-only 2026-11-21        → open through 23:59:59.999 on the 21st,
 *                                 closed from 00:00:00 on the 22nd (local);
 *   2026-11-21 with time 17:00  → open through 17:00:00.999,
 *                                 closed from 17:00:01 on the 21st (local).
 * The truncation to whole seconds is what makes the date-only case identical
 * to the old wall-clock comparison, which zeroed milliseconds (wallClockInZone
 * does). In the zone-less runtime fallback the old code compared the raw
 * instant, so that branch does too.
 *
 * TIMEZONE. `tz` is disco_restaurant_cache.timezone (IANA). When it is absent
 * or unrecognised:
 *   date-only → read in the RUNTIME's zone, exactly what the module did before
 *               (wallClockInZone and parseHardCutoff both fall back that way),
 *               so a zone-less restaurant's date cutoff behaves as it always has;
 *   with time → read in HARD_CUTOFF_TIME_FALLBACK_TZ (America/New_York), so the
 *               browser picker and the UTC placement gate agree on the instant.
 *
 * Unparseable input → false (never closed), matching the old `now > Invalid
 * Date` result.
 */
/** Zone a TIMED hard cutoff is read in when the restaurant has none. Same value
 *  and rationale as DEFAULT_RESTAURANT_TIMEZONE in lib/timezone.ts (not imported:
 *  that module imports lib/db, and this one ships to the browser). */
export const HARD_CUTOFF_TIME_FALLBACK_TZ = 'America/New_York'

export function isHardCutoffPassed(instant: Date | number, cutOffDate: string | null | undefined, tz?: string | null): boolean {
  const raw = String(cutOffDate || '').trim()
  if (!raw) return false
  const rawMs = typeof instant === 'number' ? instant : instant.getTime()
  if (!Number.isFinite(rawMs)) return false
  const nowMs = Math.floor(rawMs / 1000) * 1000

  // An explicit offset is an absolute instant — no zone needed.
  if (/T.*(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const abs = new Date(raw).getTime()
    return Number.isFinite(abs) && nowMs > abs
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(raw)
  if (!m) return false
  const y = +m[1], mo = +m[2], d = +m[3]
  const hasTime = m[4] != null
  const h = hasTime ? +m[4] : 23, mi = hasTime ? +m[5] : 59, s = hasTime ? +(m[6] || 0) : 59

  let cutoffMs = zonedLocalToInstant(y, mo, d, h, mi, s, tz)
  // A TIMED cutoff with no usable zone is read in HARD_CUTOFF_TIME_FALLBACK_TZ,
  // never the runtime's: the picker runs in the customer's browser and the
  // placement gate in UTC on Vercel, and a runtime-zone read would let them
  // disagree by hours about a 5pm deadline. Date-only cutoffs keep the runtime
  // fallback below — that is what they always did, and they must not change.
  if (cutoffMs == null && hasTime) cutoffMs = zonedLocalToInstant(y, mo, d, h, mi, s, HARD_CUTOFF_TIME_FALLBACK_TZ)
  if (cutoffMs == null) {
    // Runtime zone (pre-existing). The old comparison used the RAW instant here
    // (wallClockInZone returns it untouched without a zone, milliseconds and
    // all), so this branch compares untruncated to stay identical.
    const local = new Date(y, mo - 1, d, h, mi, s, 0).getTime()
    return Number.isFinite(local) && rawMs > local
  }
  return Number.isFinite(cutoffMs) && nowMs > cutoffMs
}

export function toCutoffConfig(s: FmScheduleLike): CutoffConfig {
  return {
    leadTimeMinutes: Math.max(0, Math.round((s.prepTime ?? 24) * 60)),
    dailyCutoff: s.cutOff || null,
    hardCutoff: parseHardCutoff(s.cutOffDate),
  }
}

// Map a weekday name → its pickup window. repeatWeekDays entries may list a
// single day or a comma-joined set (SAME_DAY mode joins them into one entry).
function windowForDay(s: FmScheduleLike, dayName: string): { from: string; to: string } | null {
  for (const w of s.repeatWeekDays ?? []) {
    const days = (w.days || '').split(',').map(d => d.trim().toUpperCase())
    // FM lists closed days as repeatWeekDays entries with null from/to times.
    // Only treat an entry as a bookable window when BOTH times are present; skip
    // otherwise so the day is correctly unavailable (and we never split(null)).
    if (days.includes(dayName) && w.fromPickUpTime && w.toPickUpTime) {
      return { from: w.fromPickUpTime, to: w.toPickUpTime }
    }
  }
  return null
}

/** Dates blocked for the WHOLE day. An entry carrying intervals is deliberately
 *  excluded here — it blocks hours, not the date, and is applied per-slot in
 *  buildAvailableTimes instead. Treating it as a date-level block is exactly the
 *  over-blocking the faithful importer used to avoid by dropping such entries
 *  outright (it blocked 47 dates FM leaves open, across the converted estate). */
function skippedDateSet(s: FmScheduleLike): Set<string> {
  const out = new Set<string>()
  for (const sd of s.skippedDays ?? []) {
    if (typeof sd === 'string') { out.add(sd); continue }
    if (Array.isArray(sd.intervals) && sd.intervals.length) continue
    const from = sd.fromDate, to = sd.toDate || sd.fromDate
    if (!from) continue
    const cur = new Date(`${from}T00:00:00`)
    const end = new Date(`${to}T00:00:00`)
    for (let i = 0; i < 366 && cur <= end; i++) {
      // LOCAL date, never toISOString(): cur is local midnight, and converting that
      // to UTC moved every closure a day EARLIER for anyone east of UTC (Emily at
      // Bird & Co, in Europe, saw Dec 24-25 as Dec 23-24, 2026-12-01). Dates are
      // the restaurant's, so they are compared as the plain dates they are.
      out.add(localISODate(cur))
      cur.setDate(cur.getDate() + 1)
    }
  }
  return out
}

function localISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function orderingClosed(s: FmScheduleLike, now = new Date()): boolean {
  // Evaluated on the REAL instant against the cutoff resolved in the
  // restaurant's zone — see isHardCutoffPassed for the semantics.
  return isHardCutoffPassed(now, s.cutOffDate, s.timezone)
}

/** The engine's CutoffConfig with the hard cutoff REMOVED — the hard cutoff is
 *  decided once per call by isHardCutoffPassed on the real instant (DST-exact),
 *  and passed into datesFrom/timesFrom as `closed`. Lead time and the daily
 *  cutoff stay in wall-clock space as before. */
function slotConfig(s: FmScheduleLike): CutoffConfig {
  return { ...toCutoffConfig(s), hardCutoff: null }
}

/** Slot start-times (minutes since midnight) a pickup window produces. A
 *  window where from === to means "exactly one pickup time" (a single
 *  seating/delivery slot), not a zero-width range — it produces exactly that
 *  one slot; the CLOSED bound below makes that case fall out of the general
 *  rule rather than needing its own branch, but it is kept explicit.
 *
 *  [from, to] IS CLOSED AT BOTH ENDS — `to` is itself a bookable pickup time.
 *  This used to require `m + SLOT_MINUTES <= to`, i.e. the last slot had to END
 *  by `to`, which silently dropped the closing slot: a 09:00-21:00 window
 *  stopped at 20:30 while FM offered 21:00. That is a SEPARATE defect from the
 *  slot step — at 15 minutes the same rule would have stopped at 20:45 — and
 *  the two had to be fixed together for the grid to match FM's availablePickUp.
 *  A restaurant that sets `toPickUpTime` 21:00 means "you can collect at 21:00",
 *  which is also how FM reads it and how the portal's hours picker presents it.
 *
 *  Two window shapes need explicit handling and are documented inline: a close of
 *  00:00 (end of THIS day, last slot 23:45) and a genuinely crossing window
 *  (returns nothing, matching FM). */
function windowSlotMinutes(win: { from: string; to: string }): number[] {
  const fromMin = hhmmToMinutes(win.from)
  let toMinVal = hhmmToMinutes(win.to)
  if (fromMin === toMinVal) return [fromMin]

  // A CLOSE OF 00:00 MEANS MIDNIGHT AT THE END OF THIS DAY, not 00:00 at the
  // start of it. Read literally it gives to = 0 < from, the loop below never
  // runs, and the date silently disappears from the calendar with nothing
  // logged and nobody told. That took out El Gallo Taqueria and Rinconcito
  // DOMEX on ALL SEVEN DAYS and Razzis Pizzeria on Fridays and Saturdays —
  // three live restaurants, wholly or partly unbookable, since this module
  // shipped.
  //
  // The last slot is 23:45, NOT 00:00. That is not a judgement call: FM was
  // asked directly and answers 10:00→23:45 = 56 slots, 09:00→23:45 = 60 and
  // 05:00→23:45 = 76 on these exact restaurants. A midnight close means the
  // last pickup fits inside the day, which also keeps every slot on the date
  // it belongs to — the stored order_time, the Ready By offset and the
  // blackout intervals all assume one calendar day.
  if (toMinVal === 0) toMinVal = MINUTES_PER_DAY - SLOT_MINUTES

  // A GENUINELY CROSSING WINDOW (12:00 → 02:00) still produces nothing, and
  // that is correct rather than lazy: FM produces nothing for it either.
  // Moonburger Brooklyn has exactly this shape on Fridays and Saturdays and
  // FM's own availablePickUp returns zero slots on both days. Inventing slots
  // here would put Disco AHEAD of FM and let a customer book a pickup the
  // restaurant cannot serve — a booking hole, the one direction this module
  // must never fail in. It is a data problem to raise with the restaurant,
  // not a rule to implement.
  if (toMinVal < fromMin) return []

  const out: number[] = []
  for (let m = fromMin; m <= toMinVal; m += SLOT_MINUTES) out.push(m)
  return out
}

/**
 * The blocked hour-ranges (minutes since midnight) that apply to one date.
 *
 * A date can carry more than one — FM stores multiple intervals per entry AND
 * multiple entries per date. Bird & Co's 2026-08-26 is two separate entries
 * ("8/26am" 00:45–12:00 and "8/26pm" 14:30–17:00), so both shapes are flattened
 * here rather than assuming one window per date.
 */
function skippedIntervalsFor(s: FmScheduleLike, dateStr: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  for (const sd of s.skippedDays ?? []) {
    if (typeof sd === 'string') continue
    const ivs = Array.isArray(sd.intervals) ? sd.intervals : []
    if (!ivs.length) continue                       // whole-day, handled by skippedDateSet
    const from = sd.fromDate, to = sd.toDate || sd.fromDate
    if (!from || dateStr < from || dateStr > (to as string)) continue
    for (const iv of ivs) {
      if (!iv?.fromTime || !iv?.toTime) continue
      const a = hhmmToMinutes(iv.fromTime), b = hhmmToMinutes(iv.toTime)
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue
      out.push({ from: Math.min(a, b), to: Math.max(a, b) })
    }
  }
  return out
}

/**
 * INCLUSIVE ON BOTH ENDS, matching FM exactly. Measured against FM's own
 * availablePickUp for Bird & Co (2026-09-05, menu window 10:00–19:00):
 *
 *   blackout 15:00–16:30  →  FM offers … 14:45, then 16:45 …
 *
 * so both 15:00 and 16:30 are blocked, and 16:45 is not. Same on 2026-09-06
 * (blocked 16:00–19:00 → last slot 15:45) and 2026-09-08 (blocked 09:00–12:30 →
 * first slot 12:45). A half-open [from, to) rule would wrongly leave the closing
 * slot bookable.
 */
function inBlockedInterval(minute: number, blocked: { from: number; to: number }[]): boolean {
  return blocked.some(b => minute >= b.from && minute <= b.to)
}

/** Calendar dates within the horizon, each flagged disabled when it has no
 *  bookable slot (past earliest pickup, after hard cutoff, skipped, or no
 *  window that day). A Custom-availability menu's startDate is a hard lower
 *  bound — dates before it are never generated, even if they'd otherwise fall
 *  within the rolling horizon and match the day-of-week window. */
export function buildAvailableDates(
  s: FmScheduleLike,
  now = new Date(),
  horizonDays?: number,
  /** slotShiftMinutes(s, orderType). 0 (the default) is exactly the old behaviour. */
  shift = 0,
): { date: string; disabled: boolean }[] {
  // Shift ONCE, here, into the restaurant's wall clock; the internal form below
  // must never shift again (isDateTimeBookable composes both).
  return datesFrom(s, wallClockInZone(now, s.timezone), horizonDays, orderingClosed(s, now), shift)
}

/** Ready-slot minutes whose shifted (offered) time stays on the same day. */
function offeredReadyMinutes(win: { from: string; to: string }, shift: number): number[] {
  const all = windowSlotMinutes(win)
  return shift ? all.filter(m => m + shift <= LAST_SLOT_MINUTE) : all
}

function datesFrom(
  s: FmScheduleLike,
  now: Date,
  horizonDays: number | undefined,
  closed: boolean,
  shift = 0,
): { date: string; disabled: boolean }[] {
  const cfg = slotConfig(s)
  const skipped = skippedDateSet(s)
  const horizon = horizonDays ?? s.rollingAvailability ?? 90
  const end = s.endDate ? new Date(`${s.endDate}T23:59:59`) : new Date(now.getTime() + horizon * DAY_MS)
  const startBound = s.startDate ? startOfDay(new Date(`${s.startDate}T00:00:00`)) : null

  const out: { date: string; disabled: boolean }[] = []
  const cur = startBound && startBound > startOfDay(now) ? new Date(startBound) : startOfDay(now)
  for (let i = 0; i <= horizon && cur <= end; i++) {
    const iso = localISODate(cur)
    const win = windowForDay(s, DAY_NAMES[cur.getDay()])
    if (win && !skipped.has(iso)) {
      // The day is bookable if ANY window slot is still enabled AND not inside a
      // partial-day blackout.
      //
      // This used to test only the LAST slot, on the sound reasoning that lead
      // time/cutoffs expire slots in order, so the last one is the most permissive
      // — "last enabled" and "any enabled" are equivalent under those rules alone.
      // Partial-day blackouts break that equivalence: a blackout covering the end
      // of the day (Bird & Co's 2026-09-26, 15:30–21:00 against a 10:00–19:00
      // window) leaves the last slot blocked while the morning is genuinely
      // bookable, and one covering the WHOLE window must disable the date outright.
      // Testing existence handles both and is identical to the old behaviour when
      // no intervals are present.
      const blockedIvs = skippedIntervalsFor(s, iso)
      const enabled = !closed && offeredReadyMinutes(win, shift).some(m =>
        isSlotEnabled(now, cfg, atTime(cur, m)) && !inBlockedInterval(m, blockedIvs))
      out.push({ date: iso, disabled: !enabled })
    }
    cur.setDate(cur.getDate() + 1)
  }
  return out
}

/** Pickup slots for a date (SLOT_MINUTES apart), each flagged disabled per the
 *  three tiers.
 *  Defense-in-depth: rejects a date outside a Custom-availability menu's
 *  [startDate, endDate] range outright, independent of whatever surfaced the
 *  date (calendar pick, deep link, stale client state). */
export function buildAvailableTimes(
  s: FmScheduleLike,
  dateStr: string,
  now = new Date(),
  /** slotShiftMinutes(s, orderType). With a shift, each returned `time` is the
   *  offered (delivery) time and `disabled` is decided on its ready time. */
  shift = 0,
): { time: string; disabled: boolean }[] {
  return timesFrom(s, dateStr, wallClockInZone(now, s.timezone), orderingClosed(s, now), shift)
}

function timesFrom(
  s: FmScheduleLike,
  dateStr: string,
  now: Date,
  closed: boolean,
  shift = 0,
): { time: string; disabled: boolean }[] {
  if (!dateStr) return []
  if (s.startDate && dateStr < s.startDate) return []
  if (s.endDate && dateStr > s.endDate) return []
  // A WHOLE-DAY blackout yields no slots at all. This function never consulted
  // skippedDateSet before — only buildAvailableDates did — so it happily returned a
  // full slot list for a blacked-out date. isDateTimeBookable composes both and so
  // still refused correctly, and the picker only asks for times on a date
  // buildAvailableDates already emitted, which is why nothing broke. But the two
  // functions disagreed about the same date, and this one is exported: any caller
  // reading it directly would have seen a closed day as fully open.
  if (skippedDateSet(s).has(dateStr)) return []
  const cfg = slotConfig(s)
  const day = new Date(`${dateStr}T12:00:00`)
  const win = windowForDay(s, DAY_NAMES[day.getDay()])
  if (!win) return []
  const blocked = skippedIntervalsFor(s, dateStr)
  const out: { time: string; disabled: boolean }[] = []
  for (const m of offeredReadyMinutes(win, shift)) {
    // Every rule below reads the READY minute `m`; only the label is shifted.
    const slot = atTime(new Date(`${dateStr}T00:00:00`), m)
    const om = m + shift
    const time = `${String(Math.floor(om / 60)).padStart(2, '0')}:${String(om % 60).padStart(2, '0')}:00`
    out.push({ time, disabled: closed || !isSlotEnabled(now, cfg, slot) || inBlockedInterval(m, blocked) })
  }
  return out
}

/** Whether an exact date+time is genuinely bookable under this schedule — every
 *  rule this module enforces (lead time, daily/hard cutoff, day-of-week window,
 *  Custom [startDate, endDate] range, skipped/blackout days, rolling horizon) in
 *  one call. This is the single source of truth: the customer-facing picker
 *  calls buildAvailableDates/buildAvailableTimes for UX (what to show/greys
 *  out), and order placement calls THIS to re-check the exact submitted
 *  date+time server-side — so a request that bypasses the picker entirely
 *  can't slip through a rule the UI never actually removed, it just hid it. */
export function isDateTimeBookable(s: FmScheduleLike, dateStr: string, timeStr: string, now = new Date(), shift = 0): boolean {
  if (!dateStr || !timeStr) return false
  // ONE shift, shared by both halves. This function is the server-side gate and
  // the picker calls the two builders directly, so if the shift were applied
  // per-call here it would land twice and the gate would disagree with the
  // picker again — the exact failure this is fixing.
  const zNow = wallClockInZone(now, s.timezone)
  // The hard cutoff is decided ONCE, on the real instant, in the restaurant's
  // zone (isHardCutoffPassed) — the same call the picker's builders make, so
  // gate and picker cannot disagree about whether ordering has closed.
  const closed = orderingClosed(s, now)
  if (closed) return false
  const dateEntry = datesFrom(s, zNow, undefined, closed, shift).find(d => d.date === dateStr)
  if (!dateEntry || dateEntry.disabled) return false
  const hhmm = timeStr.slice(0, 5)
  // With a shift, timesFrom labels each slot with its offered (delivery) time
  // and judges it on its ready time — so matching the submitted delivery time
  // here IS validating its ready time against every rule.
  const timeEntry = timesFrom(s, dateStr, zNow, closed, shift).find(t => t.time.slice(0, 5) === hhmm)
  return !!timeEntry && !timeEntry.disabled
}

// ── Self-tests (Part D) ──────────────────────────────────────────────────────
// Run: npx ts-node --skip-project -e "require('./lib/scheduling/cutoffs').runSelfTests()"

export function runSelfTests(): void {
  let pass = 0
  const eq = (label: string, got: Date, want: Date) => {
    if (got.getTime() !== want.getTime()) throw new Error(`FAIL ${label}: got ${got.toString()} want ${want.toString()}`)
    pass++
  }
  const isTrue = (label: string, v: boolean) => { if (!v) throw new Error(`FAIL ${label}: expected true`); pass++ }
  const isFalse = (label: string, v: boolean) => { if (v) throw new Error(`FAIL ${label}: expected false`); pass++ }

  // Anchor: Wed 2026-06-03 15:00 local; Tue 2026-06-02 for daily-cutoff cases.
  const wed3pm = new Date(2026, 5, 3, 15, 0, 0, 0)
  const tue859 = new Date(2026, 5, 2, 8, 59, 0, 0)
  const tue901 = new Date(2026, 5, 2, 9, 1, 0, 0)

  // 1. Lead 1d0h, order 3pm Wed → 3pm Thu
  eq('1 lead 1d0h', earliestPickup(wed3pm, { leadTimeMinutes: 1440 }), new Date(2026, 5, 4, 15, 0))
  // 2. Lead 1d1h, order 3pm Wed → 4pm Thu
  eq('2 lead 1d1h', earliestPickup(wed3pm, { leadTimeMinutes: 1500 }), new Date(2026, 5, 4, 16, 0))
  // 3 & 4 encode THE cutoff rule, and both have changed as it was pinned down.
  // The cutoff only affects SAME-DAY ordering: past it, no more orders for
  // today, and prep time does everything else. It is not a floor on the pickup
  // TIME and it does not add a day to the lead time's day.
  //
  // 3. Lead 1d + daily 9am, ordered 8:59am Tue — before the cutoff, so lead time
  //    alone applies → Wed 8:59.
  eq('3 daily before', earliestPickup(tue859, { leadTimeMinutes: 1440, dailyCutoff: '09:00' }), new Date(2026, 5, 3, 8, 59))
  // 4. Ordered 9:01am Tue — PAST the cutoff, but 24 hours out is Wednesday,
  //    already past today, so the cutoff changes nothing → Wed 9:01. It used to
  //    assert Thursday, which double-counted the cutoff on top of the lead time.
  eq('4 daily after', earliestPickup(tue901, { leadTimeMinutes: 1440, dailyCutoff: '09:00' }), new Date(2026, 5, 3, 9, 1))
  // 4c. The cutoff DOES bite when prep time would otherwise leave today open.
  //     Ordered 9:01am Tue with a 1-hour lead: 10:01 today is dead, floor is the
  //     start of tomorrow. This is the case the estate has no live example of,
  //     so it is pinned here rather than left to a future restaurant to discover.
  eq('4c cutoff kills today', earliestPickup(tue901, { leadTimeMinutes: 60, dailyCutoff: '09:00' }), new Date(2026, 5, 3, 0, 0))
  // 4d. Same order BEFORE the cutoff — today stays open.
  eq('4d before cutoff today stays', earliestPickup(tue859, { leadTimeMinutes: 60, dailyCutoff: '09:00' }), new Date(2026, 5, 2, 9, 59))
  // 4e. A long lead makes the cutoff irrelevant, which is the whole point.
  //     48h from Tue 9:01 is Thu 9:01 either side of the cutoff.
  eq('4e long lead ignores the cutoff', earliestPickup(tue901, { leadTimeMinutes: 2880, dailyCutoff: '09:00' }), new Date(2026, 5, 4, 9, 1))
  eq('4f  ...and matches the no-cutoff answer', earliestPickup(tue901, { leadTimeMinutes: 2880 }), new Date(2026, 5, 4, 9, 1))
  // 4g. THE OBAO SHAPE, which FM gets wrong. Ordering at 21:45 past a 19:00
  //     cutoff, 24h out lands 21:45 tomorrow, inside a window open to 22:30 — so
  //     tomorrow evening is bookable. FM refuses the whole day; Disco does not.
  const tue2145 = new Date(2026, 5, 2, 21, 45, 0, 0)
  const obao = buildAvailableTimes(
    { prepTime: 24, cutOffType: 'DAILY', cutOff: '19:00',
      repeatWeekDays: [{ days: 'WEDNESDAY', fromPickUpTime: '12:00', toPickUpTime: '22:30' }] },
    '2026-06-03',
    tue2145,
  ).filter(t => !t.disabled)
  if (obao.length !== 4 || obao[0].time !== '21:45:00' || obao[3].time !== '22:30:00') {
    throw new Error(`FAIL 4g OBAO shape: got ${obao.length} slots ${obao[0]?.time}..${obao[obao.length - 1]?.time}`)
  }
  pass++
  // 4b. The morning of the first bookable day is NOT eaten by the cutoff — the
  //     regression that cost 37 of 38 daily-cutoff menus a median 8 hours.
  const cutoffMorning = buildAvailableTimes(
    { prepTime: 24, cutOffType: 'DAILY', cutOff: '13:00',
      repeatWeekDays: [{ days: 'THURSDAY', fromPickUpTime: '09:00', toPickUpTime: '18:00' }] },
    '2026-06-04',
    tue901,
  ).filter(t => !t.disabled)
  if (cutoffMorning.length !== 37) throw new Error(`FAIL 4b cutoff morning: got ${cutoffMorning.length} slots`)
  pass++
  if (cutoffMorning[0].time !== '09:00:00') throw new Error(`FAIL 4b first slot: got ${cutoffMorning[0].time}, expected the window to open at 09:00`)
  pass++

  // 5. Hard cutoff in the past → ordering closed, no slot enabled
  const past = new Date(wed3pm.getTime() - 5 * MIN)
  isTrue('5 closed', isOrderingClosed(wed3pm, { leadTimeMinutes: 0, hardCutoff: past }))
  isFalse('5 slot', isSlotEnabled(wed3pm, { leadTimeMinutes: 1440, hardCutoff: past }, new Date(2026, 5, 4, 15, 0)))

  // 6. Hard cutoff well beyond lead time → a valid slot is enabled
  const farHard = new Date(2026, 5, 10, 23, 59)
  isFalse('6 not closed', isOrderingClosed(wed3pm, { leadTimeMinutes: 1440, hardCutoff: farHard }))
  isTrue('6 slot', isSlotEnabled(wed3pm, { leadTimeMinutes: 1440, hardCutoff: farHard }, new Date(2026, 5, 4, 16, 0)))

  // 7. PRE-ORDER: hard cutoff in the future but BEFORE the pickup date.
  // This asserted the opposite until 2026-10-07 — it required the slot to be
  // bookable=false, which is what made every seasonal pre-order menu close
  // itself weeks early. Ordering is open (the deadline has not passed) and the
  // slot the restaurant scheduled beyond it is bookable, which is what
  // "order by the 21st, collect on the 24th" means.
  const earliest = earliestPickup(wed3pm, { leadTimeMinutes: 1440 }) // Thu 3pm
  const hardBeforeEarliest = new Date(earliest.getTime() - 60 * MIN) // Thu 2pm (future vs now, before earliest)
  isFalse('7 not closed', isOrderingClosed(wed3pm, { leadTimeMinutes: 1440, hardCutoff: hardBeforeEarliest }))
  isTrue('7 slot bookable beyond the ordering deadline', isSlotEnabled(wed3pm, { leadTimeMinutes: 1440, hardCutoff: hardBeforeEarliest }, earliest))
  // …and once the deadline itself passes, everything closes.
  const deadlinePassed = new Date(wed3pm.getTime() - 1 * MIN)
  isFalse('7 closed after the deadline', isSlotEnabled(wed3pm, { leadTimeMinutes: 1440, hardCutoff: deadlinePassed }, earliest))

  // 8. A window where from === to is a single seating, not zero-width — one slot, not none.
  const farPast = new Date(2026, 4, 1)
  const sameTimeSlots = buildAvailableTimes(
    { prepTime: 0, repeatWeekDays: [{ days: 'WEDNESDAY', fromPickUpTime: '18:30', toPickUpTime: '18:30' }] },
    '2026-06-03',
    farPast,
  )
  if (sameTimeSlots.length !== 1 || sameTimeSlots[0].time !== '18:30:00') {
    throw new Error(`FAIL 8 same-time slot: got ${JSON.stringify(sameTimeSlots)}`)
  }
  pass++

  // 9. A normal multi-hour window: 15-min slots across a CLOSED [from, to].
  // 11:00-13:00 is 11:00 … 13:00 inclusive = 9 slots, and the closing 13:00 is
  // present — the two things this grid got wrong before.
  const normalSlots = buildAvailableTimes(
    { prepTime: 0, repeatWeekDays: [{ days: 'WEDNESDAY', fromPickUpTime: '11:00', toPickUpTime: '13:00' }] },
    '2026-06-03',
    farPast,
  )
  if (normalSlots.length !== 9) throw new Error(`FAIL 9 normal window slot count: got ${normalSlots.length}`)
  pass++
  if (normalSlots[0].time !== '11:00:00' || normalSlots[normalSlots.length - 1].time !== '13:00:00') {
    throw new Error(`FAIL 9 window bounds: got ${normalSlots[0].time}..${normalSlots[normalSlots.length - 1].time}`)
  }
  pass++
  if (!normalSlots.some(t => t.time === '11:15:00') || !normalSlots.some(t => t.time === '12:45:00')) {
    throw new Error('FAIL 9 quarter-hour slots missing')
  }
  pass++

  // 9b. A close of 00:00 is the end of THIS day — last slot 23:45, never 00:00.
  // Matched against FM's own answers for the three live restaurants that have
  // this shape (10:00→23:45 = 56 slots).
  const midnightSlots = buildAvailableTimes(
    { prepTime: 0, repeatWeekDays: [{ days: 'WEDNESDAY', fromPickUpTime: '10:00', toPickUpTime: '00:00' }] },
    '2026-06-03',
    farPast,
  )
  if (midnightSlots.length !== 56) throw new Error(`FAIL 9b midnight slot count: got ${midnightSlots.length}`)
  pass++
  if (midnightSlots[0].time !== '10:00:00' || midnightSlots[midnightSlots.length - 1].time !== '23:45:00') {
    throw new Error(`FAIL 9b midnight bounds: got ${midnightSlots[0].time}..${midnightSlots[midnightSlots.length - 1].time}`)
  }
  pass++
  if (midnightSlots.some(t => t.time.startsWith('24:') || t.time === '00:00:00')) {
    throw new Error('FAIL 9b midnight produced an out-of-day slot')
  }
  pass++
  // 05:00 → 00:00 is 76 slots, per FM on Rinconcito DOMEX.
  if (buildAvailableTimes(
    { prepTime: 0, repeatWeekDays: [{ days: 'WEDNESDAY', fromPickUpTime: '05:00', toPickUpTime: '0:00:00' }] },
    '2026-06-03', farPast,
  ).length !== 76) throw new Error('FAIL 9b 05:00-midnight count')
  pass++

  // 9c. A genuinely crossing window produces NOTHING — same as FM, deliberately.
  if (buildAvailableTimes(
    { prepTime: 0, repeatWeekDays: [{ days: 'WEDNESDAY', fromPickUpTime: '12:00', toPickUpTime: '02:00' }] },
    '2026-06-03', farPast,
  ).length !== 0) throw new Error('FAIL 9c crossing window should produce no slots')
  pass++

  // 9d. TIMEZONE. The same instant, the same schedule, read in two zones must
  // give the restaurant's answer both times — this is what stopped the picker
  // (customer's browser) and the placement gate (UTC on Vercel) disagreeing.
  //
  // Restaurant in Los Angeles, 24h lead. The instant below is 2026-06-03
  // 02:00 UTC = 2026-06-02 19:00 in LA. With the zone applied, lead lands
  // 2026-06-03 19:00 LA, so the 2026-06-03 window (10:00-22:00) offers 19:00
  // onward = 13 slots. WITHOUT it, a runtime in UTC would think it is already
  // the 3rd and refuse nearly all of them.
  const laSchedule = {
    prepTime: 24, timezone: 'America/Los_Angeles',
    repeatWeekDays: [{ days: 'WEDNESDAY', fromPickUpTime: '10:00', toPickUpTime: '22:00' }],
  }
  const instant = new Date(Date.UTC(2026, 5, 3, 2, 0, 0))
  const laSlots = buildAvailableTimes(laSchedule, '2026-06-03', instant).filter(t => !t.disabled)
  if (laSlots.length !== 13 || laSlots[0].time !== '19:00:00') {
    throw new Error(`FAIL 9d LA slots: got ${laSlots.length} starting ${laSlots[0]?.time}`)
  }
  pass++
  // The gate must agree with the picker for the SAME order — the disagreement
  // is what produced a failed checkout, so assert it directly rather than
  // trusting that two code paths happen to line up.
  for (const t of ['19:00', '21:45', '18:45', '22:00']) {
    const offered = laSlots.some(x => x.time.slice(0, 5) === t)
    const accepted = isDateTimeBookable(laSchedule, '2026-06-03', t, instant)
    if (offered !== accepted) {
      throw new Error(`FAIL 9d picker/gate disagree on ${t}: picker=${offered} gate=${accepted}`)
    }
    pass++
  }
  // An absent or unrecognised zone falls back to the runtime's, never throws.
  if (buildAvailableTimes({ ...laSchedule, timezone: 'Not/AZone' }, '2026-06-03', instant).length === 0) {
    throw new Error('FAIL 9d bad zone should fall back, not empty out')
  }
  pass++

  // 10. Custom availability (startDate === endDate) — ONLY that date is bookable,
  // even though the day-of-week window would otherwise match every week.
  const customRangeSchedule = {
    prepTime: 0,
    repeatWeekDays: [{ days: 'FRIDAY', fromPickUpTime: '18:30', toPickUpTime: '18:30' }],
    startDate: '2026-08-21',
    endDate: '2026-08-21',
  }
  const rangeEnabled = buildAvailableDates(customRangeSchedule, farPast).filter(d => !d.disabled)
  if (rangeEnabled.length !== 1 || rangeEnabled[0].date !== '2026-08-21') {
    throw new Error(`FAIL 10 custom-range dates: got ${JSON.stringify(rangeEnabled)}`)
  }
  pass++
  // A date before startDate must be rejected even if requested directly (bypassing the calendar).
  if (buildAvailableTimes(customRangeSchedule, '2026-08-14', farPast).length !== 0) {
    throw new Error('FAIL 10 custom-range out-of-range date produced times')
  }
  pass++
  if (buildAvailableTimes(customRangeSchedule, '2026-08-21', farPast).length !== 1) {
    throw new Error('FAIL 10 custom-range in-range date produced no times')
  }
  pass++

  // 11. isDateTimeBookable — the composite check order placement re-validates
  // against server-side. Must agree with buildAvailableDates/Times exactly.
  isFalse('11 out-of-range rejected', isDateTimeBookable(customRangeSchedule, '2026-08-14', '18:30', farPast))
  isTrue('11 in-range accepted', isDateTimeBookable(customRangeSchedule, '2026-08-21', '18:30', farPast))
  isFalse('11 wrong time on valid date rejected', isDateTimeBookable(customRangeSchedule, '2026-08-21', '19:00', farPast))
  isFalse('11 missing time rejected', isDateTimeBookable(customRangeSchedule, '2026-08-21', '', farPast))

  console.log(`cutoffs.ts self-tests: ${pass} assertions passed`)
}
