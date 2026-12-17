// Is the diner's chosen date and time still bookable on this menu, right now? And if not, why, and
// what is the nearest slot that is?
//
// The verdict is isDateTimeBookable, the SAME call the Place Order gate makes
// (lib/order/native-checkout.ts isNativeDateTimeValid), on the same scheduleOption the page is
// given (shared.tsx builds it with the gate's own builders). So the page and Place Order cannot
// disagree about a slot. The nearest slot comes from buildAvailableTimes / buildAvailableDates,
// the functions the date picker itself lists from, so what is offered is exactly what the picker
// would show.
//
// Why this exists (Peter, 2026-12-17): three diners in three days reached the payment step and were
// refused "date or time not available". Two picked a date on one menu and switched to a menu that
// does not serve it (Almost Home Navesink: Catering Menu, then the Dec 24 Holiday menu). One sat on
// the page while the 12:00 slot crossed the menu's 72-hour notice (Wax Paper Frogtown). Nothing
// re-checked the slot between picking it and Place Order.

import { isDateTimeBookable, buildAvailableDates, buildAvailableTimes, orderingClosed, type FmScheduleLike } from './cutoffs'

export type SlotProblemKind =
  /** The slot was bookable earlier and the clock moved past it: lead time or a daily cutoff. */
  | 'expired'
  /** The menu's hard cutoff has passed: it takes no more orders for any date. */
  | 'closed'
  /** This menu does not serve that date or time at all (another menu's date, a skipped day...). */
  | 'unavailable'

export interface SlotProblem {
  kind: SlotProblemKind
  /** The nearest bookable slot: later the same day when there is one, else the first open date. */
  next: { date: string; time: string } | null
}

const HOUR_MS = 3_600_000
// "Was it bookable a little earlier?" separates a slot the clock has overtaken from one the menu
// never served. A week covers the longest lead times in use (72h-120h) with room to spare.
const LOOKBACK_MS = [HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS, 72 * HOUR_MS, 168 * HOUR_MS]

export function slotProblem(
  s: FmScheduleLike | null | undefined,
  date: string | null | undefined,
  time: string | null | undefined,
  now: Date = new Date(),
  shift = 0,
): SlotProblem | null {
  if (!s || !date || !time) return null
  if (isDateTimeBookable(s, date, time, now, shift)) return null

  const sameDay = buildAvailableTimes(s, date, now, shift).find(t => !t.disabled)
  let next: SlotProblem['next'] = sameDay ? { date, time: sameDay.time } : null
  if (!next) {
    for (const d of buildAvailableDates(s, now, undefined, shift)) {
      if (d.disabled) continue
      const t = buildAvailableTimes(s, d.date, now, shift).find(x => !x.disabled)
      if (t) { next = { date: d.date, time: t.time }; break }
    }
  }

  const kind: SlotProblemKind = orderingClosed(s, now)
    ? 'closed'
    : LOOKBACK_MS.some(ms => isDateTimeBookable(s, date, time, new Date(now.getTime() - ms), shift))
      ? 'expired'
      : 'unavailable'
  return { kind, next }
}
