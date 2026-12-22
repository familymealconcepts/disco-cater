// The order cutoff for an abandoned cart's slot (Strategy: Cart Abandonment, Peter 2026-12-22).
//
// There is no "cutoff instant" field anywhere: whether a slot can still be booked is decided by
// isDateTimeBookable, the same call the Place Order gate makes (lead time, cutoff day/hour, hard
// cutoff, ordering-closed windows, skipped days, the third-party shift). So the cutoff is FOUND by
// asking that function at later and later moments: the last moment it still says yes is the cutoff.
// That way this can never disagree with checkout about whether the diner can still order.
//
// Not monotonic in general (an ordering-closed window can say no tonight and yes tomorrow morning),
// so this scans forward in coarse steps, keeps the LAST bookable step, then narrows to the second and reports the whole minute it closes at.
// "Passed" = no moment from now until the event at which the slot is bookable.
//
// Per-category lead times (lib/menu/category-lead-time.ts) are not included: the funnel does not
// record which items were in the cart. Today that is one category at one restaurant.
import { isDateTimeBookable, type FmScheduleLike } from '../scheduling/cutoffs'

const STEP_MS = 30 * 60_000
const MAX_SCAN_MS = 120 * 24 * 3_600_000

export interface SlotCutoff {
  /** The whole minute ordering for the slot closes (bookable until just before it), or null when it already has. */
  at: Date | null
  passed: boolean
}

/**
 * `eventInstant` bounds the scan (nothing is bookable after the event itself); a slot that is never
 * bookable from `now` on has passed.
 */
export function findSlotCutoff(
  schedule: FmScheduleLike, date: string, time: string, shift: number, eventInstant: Date, now: Date = new Date(),
): SlotCutoff {
  const bookable = (t: number) => isDateTimeBookable(schedule, date, time, new Date(t), shift)
  const start = now.getTime()
  const end = Math.min(eventInstant.getTime(), start + MAX_SCAN_MS)
  let lastYes: number | null = null
  for (let t = start; t <= end; t += STEP_MS) if (bookable(t)) lastYes = t
  if (lastYes == null) return { at: null, passed: true }
  // Narrow between the last yes and the next step (which said no, or is past the event).
  let lo = lastYes
  let hi = Math.min(lastYes + STEP_MS, end + 1)
  while (hi - lo > 1_000) {
    const mid = Math.floor((lo + hi) / 2)
    if (bookable(mid)) lo = mid
    else hi = mid
  }
  // Bookable at lo, not a second later. The rules close on a whole minute, give or take the gate's
  // own boundary (some say yes through hh:mm:00, some until hh:mm-1:59), so the nearest minute is
  // the time the restaurant's rule names ("orders by 11:30"), which is what a person reads.
  return { at: new Date(Math.round(lo / 60_000) * 60_000), passed: false }
}
