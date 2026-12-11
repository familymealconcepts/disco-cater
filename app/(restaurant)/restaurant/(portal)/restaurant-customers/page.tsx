'use client'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { formatOrderDay } from '../../../../../lib/order-time'
import { customerType as custType, type CustomerSortKey } from '../../../../../lib/customers/customer-type'

const F = "'DM Sans', sans-serif"
const DARK = '#1A1028'
const BLUE = '#6B6EF9'
const PAGE_BG = '#F7F8FC'

interface Customer {
  customerReference: string
  username: string
  email: string
  phoneNumber: string
  numberOfOrders: number
  totalspend: number
  // FM may include a last-order timestamp under one of a few names; read defensively.
  lastOrderDate?: string | null
  lastOrder?: string | null
  // Disco-native only: how many of the listed locations they ordered from, and the
  // latest one's name. Totals above are across all of them.
  locationCount?: number
  locationName?: string | null
}

// Present only when a Restaurant Owner is in "All Locations" (the API sets it).
interface ListScope {
  mode: 'all'
  locations: number
  totalLocations: number
  excluded: string[]
}

function locationsLabel(c: Customer): string {
  const n = c.locationCount ?? 0
  if (n > 1) return `${n} locations`
  return c.locationName || '—'
}

// Type (Social/Corporate): lib/customers/customer-type.ts, shared with the API.
function lastOrderTs(c: Customer): number {
  const raw = c.lastOrderDate || c.lastOrder
  if (!raw) return 0
  const t = new Date(raw).getTime()
  return Number.isNaN(t) ? 0 : t
}
// "Last order" is the order's own date (YYYY-MM-DD, the restaurant's calendar day). Reading it with new Date() made it UTC
// midnight, which showed the day before anywhere in the US (Peter, 2026-11-24). formatOrderDay keeps a bare date exactly as stored.
function fmtDate(raw?: string | null): string {
  if (!raw) return '—'
  return formatOrderDay(raw) || '—'
}

type SortKey = CustomerSortKey

function fmtCurrency(n: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n || 0)
}

function exportCSV(customers: Customer[], withLocations: boolean) {
  const header = ['Name', 'Email', 'Type', 'Phone', 'Orders', 'Last Order', 'Total Spend', ...(withLocations ? ['Locations'] : [])]
  const rows = customers.map(c => [
    c.username,
    c.email,
    custType(c.email),
    c.phoneNumber,
    String(c.numberOfOrders),
    c.lastOrderDate || c.lastOrder || '',
    String(c.totalspend),
    ...(withLocations ? [locationsLabel(c)] : []),
  ])
  const csv = [header, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'customers.csv'
  a.click()
  URL.revokeObjectURL(url)
}

export default function CustomersPage() {
  const router = useRouter()
  const [customers, setCustomers] = useState<Customer[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(25)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [sortKey, setSortKey] = useState<SortKey>('lastOrder')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [typeFilter, setTypeFilter] = useState<'all' | 'Social' | 'Corporate'>('all')
  const [scope, setScope] = useState<ListScope | null>(null)
  // Disco lists are sorted + type-filtered by the API over the whole result
  // (serverSorted). FamilyMeal-backed lists still come unsorted from FamilyMeal, so
  // for those the page keeps sorting/filtering the loaded rows, as before.
  const [serverSorted, setServerSorted] = useState(false)
  const [exportScope, setExportScope] = useState<'all' | 'page'>('all')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Changing the sort or the type filter goes back to page 1: the order of the
  // whole list changed, so "page 3" no longer means the same rows.
  function toggleSort(key: SortKey) {
    setPage(0)
    if (sortKey === key) { setSortDir(d => (d === 'asc' ? 'desc' : 'asc')); return }
    setSortKey(key)
    // Text columns default A→Z; numeric/date columns default high→recent first.
    setSortDir(key === 'name' || key === 'email' || key === 'type' ? 'asc' : 'desc')
  }
  function listParams(p: number, s: number, q: string): URLSearchParams {
    const params = new URLSearchParams({ page: String(p), size: String(s), sort: sortKey, dir: sortDir })
    if (typeFilter !== 'all') params.set('type', typeFilter)
    if (q) params.set('search', q)
    return params
  }

  const sortAndFilter = (list: Customer[]): Customer[] => {
    const filtered = typeFilter === 'all' ? list : list.filter(c => custType(c.email) === typeFilter)
    const dir = sortDir === 'asc' ? 1 : -1
    const cmp = (a: Customer, b: Customer): number => {
      switch (sortKey) {
        case 'name': return (a.username || '').localeCompare(b.username || '') * dir
        case 'email': return (a.email || '').localeCompare(b.email || '') * dir
        case 'type': return custType(a.email).localeCompare(custType(b.email)) * dir
        case 'orders': return ((a.numberOfOrders ?? 0) - (b.numberOfOrders ?? 0)) * dir
        case 'spend': return ((a.totalspend ?? 0) - (b.totalspend ?? 0)) * dir
        case 'lastOrder': return (lastOrderTs(a) - lastOrderTs(b)) * dir
        default: return 0
      }
    }
    return [...filtered].sort(cmp)
  }
  const displayed = serverSorted ? customers : sortAndFilter(customers)
  const showLocations = scope !== null

  // Export. "Current page" = the rows on screen. "All" (default) = every customer
  // matching the current search and type filter across the whole list, fetched in
  // pages of 200 (the API's cap), in the same order the table uses.
  async function runExport() {
    setExportError('')
    if (exportScope === 'page') { exportCSV(displayed, showLocations); return }
    setExporting(true)
    try {
      const all: Customer[] = []
      for (let p = 0; ; p++) {
        const params = listParams(p, 200, search)
        const res = await fetch(`/api/restaurant/customers?${params}`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const d = await res.json()
        const chunk: Customer[] = d.content || []
        all.push(...chunk)
        const totalEl = Number(d.totalElements) || 0
        if (chunk.length === 0 || all.length >= totalEl || p > 500) break
      }
      exportCSV(serverSorted ? all : sortAndFilter(all), showLocations)
    } catch {
      setExportError('Export failed — nothing was downloaded. Please try again.')
    } finally {
      setExporting(false)
    }
  }

  const sortArrow = (key: SortKey) => (sortKey === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ' ↕')

  const load = useCallback(async (p = page, s = size, q = search) => {
    setLoading(true)
    const res = await fetch(`/api/restaurant/customers?${listParams(p, s, q)}`)
    if (res.ok) {
      const d = await res.json()
      setCustomers(d.content || [])
      setTotal(d.totalElements || 0)
      setScope(d.scope?.mode === 'all' ? d.scope as ListScope : null)
      setServerSorted(d.serverSorted === true)
    }
    setLoading(false)
  }, [page, size, search, sortKey, sortDir, typeFilter]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load() }, [load])

  function handleSearchChange(val: string) {
    setSearch(val)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      setPage(0)
      load(0, size, val)
    }, 400)
  }

  const totalPages = Math.ceil(total / size)

  const colHead: React.CSSProperties = {
    fontSize: 11, fontWeight: 600, color: '#888',
    padding: '10px 12px', borderBottom: '1px solid #f0f0f0',
    textAlign: 'left', textTransform: 'uppercase', background: '#F7F8FC',
  }
  const sortHead: React.CSSProperties = { ...colHead, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }
  const cell: React.CSSProperties = { fontSize: 13, color: DARK, padding: '12px' }

  return (
    <div style={{ padding: '28px 32px', fontFamily: F, background: PAGE_BG, minHeight: '100vh' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: DARK, margin: 0 }}>Customers</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <select
            aria-label="Export which customers"
            data-testid="export-scope"
            value={exportScope}
            onChange={e => setExportScope(e.target.value as 'all' | 'page')}
            style={{
              border: '1px solid #ddd', borderRadius: 8, padding: '8px 10px',
              fontSize: 13, fontFamily: F, background: '#fff', outline: 'none', color: DARK,
            }}
          >
            <option value="all">All customers</option>
            <option value="page">Current page</option>
          </select>
          <button
            data-testid="export-csv"
            onClick={runExport}
            disabled={exporting || customers.length === 0}
            style={{
              padding: '8px 16px', background: '#fff', border: '1px solid #ddd', borderRadius: 8,
              fontSize: 13, cursor: exporting || customers.length === 0 ? 'default' : 'pointer', fontFamily: F,
              color: DARK, fontWeight: 500, opacity: exporting || customers.length === 0 ? 0.5 : 1,
            }}
          >
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        </div>
      </div>
      {exportError && (
        <div role="alert" style={{ fontSize: 13, color: '#C62828', margin: '-8px 0 12px' }}>{exportError}</div>
      )}

      {scope && (
        <div data-testid="customers-scope-note" style={{
          fontSize: 13, color: '#555', background: '#fff', border: '1px solid #eee', borderRadius: 10,
          padding: '10px 14px', marginBottom: 16, lineHeight: 1.5,
        }}>
          Showing customers from all {scope.locations} location{scope.locations === 1 ? '' : 's'} you manage on Disco.
          Orders, Last Order and Total Spend are totals across those locations.
          {scope.excluded.length > 0 && (
            <div data-testid="customers-excluded-note" style={{ marginTop: 6, color: '#8A5A00' }}>
              Not included: {scope.excluded.join(', ')}. {scope.excluded.length === 1 ? 'This location still takes' : 'These locations still take'} orders
              through FamilyMeal, so {scope.excluded.length === 1 ? 'its' : 'their'} customers aren&apos;t in Disco yet. Pick {scope.excluded.length === 1 ? 'it' : 'one'} in the location switcher to see {scope.excluded.length === 1 ? 'its' : 'that location\'s'} customers.
            </div>
          )}
        </div>
      )}

      {/* Search + Page size */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
        <input
          type="text"
          placeholder="Search by name…"
          value={search}
          onChange={e => handleSearchChange(e.target.value)}
          style={{
            border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '8px 12px',
            fontSize: 13, fontFamily: F, outline: 'none', minWidth: 220,
          }}
        />
        <select
          value={typeFilter}
          onChange={e => { setTypeFilter(e.target.value as 'all' | 'Social' | 'Corporate'); setPage(0) }}
          style={{
            border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '8px 10px',
            fontSize: 13, fontFamily: F, background: '#fff', outline: 'none', color: DARK,
          }}
        >
          <option value="all">All types</option>
          <option value="Corporate">Corporate</option>
          <option value="Social">Social</option>
        </select>
        <select
          value={size}
          onChange={e => { setSize(Number(e.target.value)); setPage(0) }}
          style={{
            border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '8px 10px',
            fontSize: 13, fontFamily: F, background: '#fff', outline: 'none', color: DARK,
          }}
        >
          {[25, 50, 100, 250].map(n => (
            <option key={n} value={n}>{n} per page</option>
          ))}
        </select>
      </div>

      <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #eee', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={sortHead} onClick={() => toggleSort('name')}>Name{sortArrow('name')}</th>
              <th style={sortHead} onClick={() => toggleSort('email')}>Email{sortArrow('email')}</th>
              <th style={sortHead} onClick={() => toggleSort('type')}>Type{sortArrow('type')}</th>
              <th style={colHead}>Phone</th>
              <th style={{ ...sortHead, textAlign: 'right' }} onClick={() => toggleSort('orders')}>Orders{sortArrow('orders')}</th>
              <th style={{ ...sortHead, textAlign: 'right' }} onClick={() => toggleSort('lastOrder')}>Last Order{sortArrow('lastOrder')}</th>
              <th style={{ ...sortHead, textAlign: 'right' }} onClick={() => toggleSort('spend')}>Total Spend{sortArrow('spend')}</th>
              {showLocations && <th style={colHead}>Locations</th>}
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={showLocations ? 8 : 7} style={{ padding: 32, textAlign: 'center', color: '#aaa', fontSize: 13 }}>Loading…</td></tr>
            )}
            {!loading && displayed.length === 0 && (
              <tr><td colSpan={showLocations ? 8 : 7} style={{ padding: 32, textAlign: 'center', color: '#aaa', fontSize: 13 }}>No customers found</td></tr>
            )}
            {displayed.map(c => (
              <tr
                key={c.customerReference}
                onClick={() => router.push(`/restaurant/restaurant-customers/${encodeURIComponent(c.customerReference)}`)}
                style={{ cursor: 'pointer', borderTop: '1px solid #f5f5f5', transition: 'background 0.1s' }}
                onMouseEnter={e => (e.currentTarget.style.background = '#fafafa')}
                onMouseLeave={e => (e.currentTarget.style.background = '')}
              >
                <td style={{ ...cell, fontWeight: 500 }}>{c.username || '—'}</td>
                <td style={cell}>{c.email || '—'}</td>
                <td style={cell}>{custType(c.email)}</td>
                <td style={cell}>{c.phoneNumber || '—'}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{c.numberOfOrders ?? 0}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{fmtDate(c.lastOrderDate || c.lastOrder)}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{fmtCurrency(c.totalspend)}</td>
                {showLocations && <td style={cell} data-testid="customer-locations">{locationsLabel(c)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 16 }}>
          <div style={{ fontSize: 13, color: '#888' }}>
            {total} customers — page {page + 1} of {totalPages}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={() => setPage(0)} disabled={page === 0}
              style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: page === 0 ? 'default' : 'pointer', opacity: page === 0 ? 0.4 : 1, fontSize: 13, fontFamily: F }}
            >«</button>
            <button
              onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
              style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: page === 0 ? 'default' : 'pointer', opacity: page === 0 ? 0.4 : 1, fontSize: 13, fontFamily: F }}
            >‹</button>
            {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
              const pg = Math.max(0, Math.min(totalPages - 5, page - 2)) + i
              return (
                <button
                  key={pg} onClick={() => setPage(pg)}
                  style={{
                    padding: '6px 10px', border: '1px solid', borderColor: pg === page ? BLUE : '#ddd',
                    borderRadius: 6, background: pg === page ? BLUE : '#fff',
                    color: pg === page ? '#fff' : DARK, cursor: 'pointer', fontSize: 13,
                    fontFamily: F, fontWeight: pg === page ? 700 : 400,
                  }}
                >
                  {pg + 1}
                </button>
              )
            })}
            <button
              onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}
              style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: page >= totalPages - 1 ? 'default' : 'pointer', opacity: page >= totalPages - 1 ? 0.4 : 1, fontSize: 13, fontFamily: F }}
            >›</button>
            <button
              onClick={() => setPage(totalPages - 1)} disabled={page >= totalPages - 1}
              style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: page >= totalPages - 1 ? 'default' : 'pointer', opacity: page >= totalPages - 1 ? 0.4 : 1, fontSize: 13, fontFamily: F }}
            >»</button>
          </div>
        </div>
      )}
    </div>
  )
}
