'use client'
import { useEffect, useMemo, useState } from 'react'

// Banking → Payouts: the INTERNAL view of the payout report (Peter, 2026-12-29).
// What each party actually received on each order, from Stripe's charges,
// transfers and reversals: Diner paid − Stripe fee − Courier − Disco fee − Held
// = Restaurant payout. The restaurant's own report shows the same rows without
// Disco's fee. Rows come from /api/admin/payout-report; nothing is computed here.

const F = "'DM Sans', sans-serif"
const DARK = '#1A1028'
const GOLD = '#EFB84A'

interface Col { key: string; label: string; financial: boolean }
type Row = Record<string, unknown> & { orderId: string; paid?: boolean }
interface Report { columns: Col[]; rows: Row[]; totals: Record<string, number>; totalsLabel: string; restaurantGaps: { orderId: string; gap: number }[] }
interface Pick { ref: string; name: string; city: string | null }

const money = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n) : ''
}
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export default function BankingPage() {
  const today = useMemo(() => new Date(), [])
  const [q, setQ] = useState('')
  const [matches, setMatches] = useState<Pick[]>([])
  const [picked, setPicked] = useState<Pick[]>([])
  const [from, setFrom] = useState(ymd(new Date(today.getFullYear(), today.getMonth(), 1)))
  const [to, setTo] = useState(ymd(today))
  const [dateField, setDateField] = useState<'created' | 'order'>('created')
  const [report, setReport] = useState<Report | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (q.trim().length < 2) { setMatches([]); return }
    const ac = new AbortController()
    const t = setTimeout(() => {
      fetch(`/api/admin/payout-report?q=${encodeURIComponent(q.trim())}`, { signal: ac.signal })
        .then(r => r.json()).then(d => setMatches(d?.restaurants ?? [])).catch(() => {})
    }, 250)
    return () => { clearTimeout(t); ac.abort() }
  }, [q])

  const params = () => new URLSearchParams({ refs: picked.map(p => p.ref).join(','), from, to, dateField })
  const load = async () => {
    if (!picked.length) { setError('Pick at least one restaurant.'); return }
    setLoading(true); setError(''); setReport(null)
    try {
      const r = await fetch(`/api/admin/payout-report?${params()}`)
      const d = await r.json().catch(() => null)
      if (!r.ok) setError([d?.error, d?.description].filter(Boolean).join(' ') || `HTTP ${r.status}`)
      else setReport(d as Report)
    } catch { setError('Could not load the report.') } finally { setLoading(false) }
  }

  const th: React.CSSProperties = { padding: '8px 10px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', whiteSpace: 'nowrap', background: '#F7F8FC', position: 'sticky', top: 0, borderBottom: '1px solid #eee' }
  const td: React.CSSProperties = { padding: '8px 10px', fontSize: 13, color: '#444', whiteSpace: 'nowrap', borderTop: '1px solid #f3f3f3' }
  const input: React.CSSProperties = { padding: '8px 10px', border: '1px solid #ddd', borderRadius: 8, fontSize: 14, fontFamily: F }
  const gapOf = new Map((report?.restaurantGaps ?? []).map(g => [g.orderId, g.gap]))

  return (
    <div style={{ padding: '28px 32px', fontFamily: F }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, color: DARK, margin: '0 0 6px' }}>Banking</h1>
      <h2 style={{ fontSize: 16, fontWeight: 700, color: DARK, margin: '20px 0 4px' }}>Payouts</h2>
      <p style={{ fontSize: 13, color: '#666', margin: '0 0 14px', maxWidth: 860 }}>
        What each party actually received, from Stripe: Diner paid − Stripe fee − Courier − Disco fee − Held for restaurant = Restaurant payout.
        Courier is from the order (Disco pays couriers outside Stripe). The restaurant&apos;s own report shows the same rows without Disco&apos;s fee.
      </p>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ position: 'relative' }}>
          <input style={{ ...input, width: 280 }} placeholder="Find a restaurant…" value={q} onChange={e => setQ(e.target.value)} />
          {matches.length > 0 && (
            <div style={{ position: 'absolute', zIndex: 5, top: 40, left: 0, width: 360, maxHeight: 280, overflowY: 'auto', background: '#fff', border: '1px solid #ddd', borderRadius: 8, boxShadow: '0 6px 18px rgba(0,0,0,.08)' }}>
              {matches.map(m => (
                <div key={m.ref} onClick={() => { if (!picked.some(p => p.ref === m.ref)) setPicked([...picked, m]); setQ(''); setMatches([]) }}
                  style={{ padding: '8px 12px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid #f3f3f3' }}>
                  {m.name}{m.city ? <span style={{ color: '#999' }}> · {m.city}</span> : null}
                </div>
              ))}
            </div>
          )}
        </div>
        <input type="date" style={input} value={from} onChange={e => setFrom(e.target.value)} />
        <input type="date" style={input} value={to} onChange={e => setTo(e.target.value)} />
        <select style={input} value={dateField} onChange={e => setDateField(e.target.value as 'created' | 'order')}>
          <option value="created">By created date</option>
          <option value="order">By order date</option>
        </select>
        <button onClick={load} disabled={loading} style={{ ...input, background: DARK, color: '#fff', border: 'none', cursor: 'pointer', fontWeight: 600 }}>
          {loading ? 'Loading…' : 'Show payouts'}
        </button>
        {report && <a href={`/api/admin/payout-report?${params()}&format=csv`} style={{ ...input, textDecoration: 'none', color: DARK }}>Download CSV</a>}
      </div>

      {picked.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
          {picked.map(p => (
            <span key={p.ref} style={{ background: `${GOLD}33`, borderRadius: 999, padding: '4px 10px', fontSize: 12, color: DARK }}>
              {p.name} <span style={{ cursor: 'pointer', marginLeft: 4 }} onClick={() => setPicked(picked.filter(x => x.ref !== p.ref))}>×</span>
            </span>
          ))}
        </div>
      )}

      {error && <div style={{ marginTop: 14, color: '#C62828', fontSize: 13 }}>{error}</div>}

      {report && (
        <>
          <div style={{ margin: '16px 0 6px', fontSize: 13, color: DARK }}>
            {report.rows.length.toLocaleString()} order{report.rows.length === 1 ? '' : 's'}
            {report.restaurantGaps.length > 0 && (
              <span style={{ color: '#B26A00' }}> · {report.restaurantGaps.length} where Disco kept more or less than it charged, so the restaurant&apos;s sheet does not add up (marked ●)</span>
            )}
          </div>
          <div style={{ overflow: 'auto', maxHeight: '70vh', border: '1px solid #eee', borderRadius: 10, background: '#fff' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead><tr>{report.columns.map(c => <th key={c.key} style={{ ...th, textAlign: c.financial ? 'right' : 'left' }}>{c.label}</th>)}</tr></thead>
              <tbody>
                {report.rows.map(r => (
                  <tr key={String(r.orderReference ?? r.orderId)} style={{ opacity: r.paid === false ? 0.55 : 1 }}>
                    {report.columns.map(c => (
                      <td key={c.key} style={{ ...td, textAlign: c.financial ? 'right' : 'left', fontWeight: c.key === 'restaurantPayout' || c.key === 'discoFee' ? 600 : undefined }}>
                        {c.financial ? money(r[c.key]) : c.key === 'orderId'
                          ? <>#{r.orderId}{gapOf.has(r.orderId) && <span title={`Restaurant sheet off by ${money(gapOf.get(r.orderId))}`} style={{ color: '#B26A00' }}> ●</span>}</>
                          : String(r[c.key] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
                <tr>
                  {report.columns.map((c, i) => (
                    <td key={c.key} style={{ ...td, fontWeight: 700, background: '#F7F7FB', textAlign: c.financial ? 'right' : 'left' }}>
                      {c.financial ? money(report.totals[c.key]) : i === report.columns.findIndex(x => !x.financial) ? report.totalsLabel : ''}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      <div style={{ marginTop: 28, padding: '18px 20px', background: '#fff', borderRadius: 12, border: `1.5px dashed ${GOLD}`, color: '#777', fontSize: 13 }}>
        Coming soon — platform Stripe configuration, fee templates, and tax templates.
      </div>
    </div>
  )
}
