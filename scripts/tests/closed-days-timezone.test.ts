// Closed days and whole-day menu blackouts land on the SAME date for every viewer, whatever the
// browser's time zone (2026-12-01). skippedDateSet used to turn each blocked date into local midnight
// and read it back in UTC, so anyone east of UTC saw every closure a day early: Emily at Bird & Co,
// in Europe, saw Christmas Eve/Day as Dec 23-24 while Peter, in Eastern, saw Dec 24-25.
//
// The calendar code runs in the customer's browser, so this test re-runs itself in child processes
// with TZ set to Europe, Asia and the Pacific as well as Eastern, Pacific and UTC (Node reads TZ at
// startup, so it cannot be changed reliably inside one process).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { buildAvailableDates, buildAvailableTimes, isDateTimeBookable, type FmScheduleLike } from '../../lib/scheduling/cutoffs'

const ZONES = ['America/New_York', 'UTC', 'America/Los_Angeles', 'Europe/Paris', 'Europe/London', 'Asia/Kolkata', 'Asia/Tokyo', 'Pacific/Auckland']

function check(): void {
  const ALL = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']
  // An Eastern restaurant open every day 10:00-19:00, shaped exactly as the storefront loader builds it
  // (app/(customer)/restaurants/[slug]/shared.tsx): menu blackouts first, then restaurant Closed Days.
  const s: FmScheduleLike = {
    scheduleType: 'SAME_DAY',
    repeatWeekDays: ALL.map(d => ({ days: d, fromPickUpTime: '10:00', toPickUpTime: '19:00' })),
    timezone: 'America/New_York',
    skippedDays: [
      { fromDate: '2026-12-10', toDate: '2026-12-11' },                                          // menu whole-day blackout, a range
      { fromDate: '2026-12-15', toDate: '2026-12-15', intervals: [{ fromTime: '10:00', toTime: '12:00' }] }, // partial-day: date stays open
      { fromDate: '2026-12-24', toDate: '2026-12-24' },                                          // Closed Days: Christmas Eve
      { fromDate: '2026-12-25', toDate: '2026-12-25' },                                          // Closed Days: Christmas Day
      { fromDate: '2026-12-31', toDate: '2027-01-01' },                                          // a range across the year end
    ],
  } as FmScheduleLike
  const now = new Date('2026-12-01T17:00:00Z') // noon in New York
  const offered = new Set(buildAvailableDates(s, now, 45).filter(d => !d.disabled).map(d => d.date))
  const tz = process.env.TZ

  for (const closed of ['2026-12-10', '2026-12-11', '2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01']) {
    assert.ok(!offered.has(closed), `${tz}: ${closed} is closed but the calendar offers it`)
    assert.deepEqual(buildAvailableTimes(s, closed, now), [], `${tz}: ${closed} is closed but has times`)
    assert.equal(isDateTimeBookable(s, closed, '12:00', now), false, `${tz}: ${closed} 12:00 is bookable`)
  }
  for (const open of ['2026-12-09', '2026-12-12', '2026-12-15', '2026-12-23', '2026-12-26', '2026-12-30', '2027-01-02']) {
    assert.ok(offered.has(open), `${tz}: ${open} is open but the calendar blocks it`)
    assert.equal(isDateTimeBookable(s, open, '14:00', now), true, `${tz}: ${open} 14:00 is not bookable`)
  }
  // The partial-day blackout still blocks only its hours.
  assert.equal(isDateTimeBookable(s, '2026-12-15', '11:00', now), false, `${tz}: partial blackout hour bookable`)
}

if (process.env.CLOSED_DAYS_TZ_CHILD) {
  check()
} else {
  let n = 0
  for (const TZ of ZONES) {
    const r = spawnSync(process.execPath, [...process.execArgv, __filename], {
      env: { ...process.env, TZ, CLOSED_DAYS_TZ_CHILD: '1' }, encoding: 'utf8',
    })
    if (r.status !== 0) {
      console.error(r.stdout, r.stderr)
      throw new Error(`closed days shift in ${TZ}`)
    }
    n++
    console.log(`  ok  closed days and whole-day blackouts land on the right dates in ${TZ}`)
  }
  console.log(`closed-days-timezone: ${n} zones passed`)
}
