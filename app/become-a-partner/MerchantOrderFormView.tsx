// Renders the Merchant Order Form from lib/legal/merchant-order-form.ts — the same
// renderer the server uses to store what the merchant accepted, so the two can't drift.
import { renderMerchantOrderForm, type OrderFormRates } from '../../lib/legal/merchant-order-form'

const DARK = '#1A1028'

export default function MerchantOrderFormView({ rates, compact = false, showTitle = true }: { rates: OrderFormRates; compact?: boolean; showTitle?: boolean }) {
  const f = renderMerchantOrderForm(rates)
  const body = compact ? 13 : 14.5
  return (
    <div style={{ color: DARK, fontSize: body, lineHeight: 1.55 }}>
      {showTitle && <div style={{ fontWeight: 800, fontSize: compact ? 15 : 22, letterSpacing: 0.2 }}>{f.title}</div>}
      {showTitle && <div style={{ fontSize: 12, color: '#888', marginBottom: 10 }}>Version {f.version}</div>}
      {f.sections.map((s, i) => (
        <section key={i} style={{ marginTop: 12 }}>
          {s.heading && <div style={{ fontWeight: 700, fontSize: body + 1, margin: '4px 0 6px' }}>{s.heading}</div>}
          {s.paragraphs?.map((p, j) => <p key={j} style={{ margin: '0 0 8px' }}>{p}</p>)}
          {s.bullets && <ul style={{ margin: '0 0 8px', paddingLeft: 20, listStyle: 'disc' }}>{s.bullets.map((b, j) => <li key={j}>{b}</li>)}</ul>}
          {s.table && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: body - 0.5 }}>
                <thead>
                  <tr>{s.table.columns.map(c => (
                    <th key={c} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid #e5e7eb', fontWeight: 700 }}>{c}</th>
                  ))}</tr>
                </thead>
                <tbody>{s.table.rows.map(r => (
                  <tr key={r.feeType}>
                    <td style={{ padding: '6px 8px', borderBottom: '1px solid #f1f1f4', fontWeight: 600, verticalAlign: 'top' }}>{r.feeType}</td>
                    <td style={{ padding: '6px 8px', borderBottom: '1px solid #f1f1f4', verticalAlign: 'top' }}>{r.description}</td>
                    <td style={{ padding: '6px 8px', borderBottom: '1px solid #f1f1f4', verticalAlign: 'top' }}>{r.paidBy}</td>
                    <td style={{ padding: '6px 8px', borderBottom: '1px solid #f1f1f4', verticalAlign: 'top', whiteSpace: 'nowrap', fontWeight: 600 }}>{r.rate}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {s.notes?.map((n, j) => <p key={j} style={{ margin: '6px 0 0', fontSize: body - 1.5, color: '#555' }}>{n}</p>)}
        </section>
      ))}
    </div>
  )
}
