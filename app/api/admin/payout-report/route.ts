import { NextRequest, NextResponse } from 'next/server'
import { getAdminAuthHeader } from '../../../../lib/admin-auth'
import { sql } from '../../../../lib/db'
import { contentDisposition } from '../../../../lib/download-filename'
import { loadOrderReport, reportTableColumns } from '../../../../lib/reports/order-report-load'
import { TOTALS_LABEL, type OrderReportRow } from '../../../../lib/reports/order-report-rows'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Super Admin → Banking → Payouts: the INTERNAL view of the payout report (Peter,
// 2026-12-29). Every money figure is what actually moved in Stripe, including what
// Disco really kept (Disco fee), plus Courier and Held for restaurant. Same rows as
// the restaurant's own report (lib/reports/order-report-load.ts), so the two views
// reconcile to the same Stripe figures; only the columns differ.
//
//   ?q=<text>                       restaurants whose name matches (picker)
//   ?refs=<uuid,uuid>&from&to       the report, JSON
//   &dateField=created|order        default created
//   &format=csv                     the same, as a CSV download
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(req: NextRequest) {
  try { await getAdminAuthHeader() } catch { return NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const sp = req.nextUrl.searchParams

  const q = (sp.get('q') || '').trim()
  if (q) {
    const rows = (await sql`
      SELECT restaurant_reference::text AS ref, name, city FROM disco_restaurant_cache
       WHERE name ILIKE ${'%' + q.replace(/[%_]/g, '') + '%'} ORDER BY name LIMIT 25
    `.catch(() => [])) as { ref: string; name: string; city: string | null }[]
    return NextResponse.json({ restaurants: rows })
  }

  const refs = (sp.get('refs') || '').split(',').map(s => s.trim()).filter(s => UUID_RE.test(s)).slice(0, 50)
  const from = sp.get('from') || '', to = sp.get('to') || ''
  const dateField = sp.get('dateField') === 'order' ? 'order_date' : 'created_at'
  if (!refs.length) return NextResponse.json({ error: 'Pick at least one restaurant.' }, { status: 400 })
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return NextResponse.json({ error: 'from and to dates (YYYY-MM-DD) are required.' }, { status: 400 })

  try {
    const report = await loadOrderReport({ refs, from, to, dateField, logTag: 'admin/payout-report', view: 'internal' })
    if (!report.ok) {
      return NextResponse.json({
        error: 'Report withheld: the money figures did not add up.',
        description: `${report.broken.length} order(s) — first #${report.broken[0].r.orderId}.`,
      }, { status: 500 })
    }
    const columns = reportTableColumns(report.cols)
    // Orders where the restaurant's own sheet does not add up, because Disco kept more or less than it charged.
    const restaurantGaps = report.rows.filter(r => r.paid !== false && Math.abs(r.restaurantGap) >= 0.01)
      .map(r => ({ orderId: r.orderId, gap: r.restaurantGap }))
    if (sp.get('format') === 'csv') {
      const esc = (v: string) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
      const cell = (r: Partial<OrderReportRow>, key: string, fin: boolean) => {
        const v = (r as Record<string, unknown>)[key]
        return v == null ? '' : fin ? Number(v).toFixed(2) : String(v)
      }
      const lines = [columns.map(c => esc(c.label)).join(',')]
      for (const r of report.rows) lines.push(columns.map(c => esc(cell(r, c.key, c.financial))).join(','))
      const t = columns.map(c => (c.financial ? cell(report.totals, c.key, true) : ''))
      const at = columns.findIndex(c => !c.financial); if (at >= 0) t[at] = TOTALS_LABEL
      lines.push(t.map(esc).join(','))
      return new NextResponse(lines.join('\r\n'), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': contentDisposition('attachment', `payouts_${from}_${to}.csv`) } })
    }
    return NextResponse.json({ from, to, columns, rows: report.rows, totals: report.totals, totalsLabel: TOTALS_LABEL, restaurantGaps })
  } catch (e) {
    console.error('[admin/payout-report] failed:', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'Unable to load the payout report' }, { status: 500 })
  }
}
