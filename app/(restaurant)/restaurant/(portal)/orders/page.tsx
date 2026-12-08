'use client'
import { useState, useEffect, useCallback, useRef, Suspense } from 'react'
import OrdersCalendar from './_components/OrdersCalendar'
import { fulfillmentLabel } from '../../../../../lib/order/fulfillment-label'
import { useSearchParams, useRouter, usePathname } from 'next/navigation'
import GenerateReportButton from '../_components/GenerateReportButton'
import {
  lineQty, lineGrandTotal, lineModifiers, modifierQty, formatCurrency,
} from '../../../../../lib/pricing/lineItem'
import { FulfillmentDateTime } from '../../../../components/FulfillmentDateTime'
import { getOrderSourceBadge } from '../../../../../lib/order-utils'
import { toast } from '../../../../components/ui/feedback'
import { useSelectedRestaurant } from '../_components/SelectedRestaurantContext'
import { fulfillmentDateTime } from '../../../../../lib/order/fulfillment-time'
import { formatTime12 } from '../../../../../lib/utils/time'
import { formatOrderTime } from '../../../../../lib/order-time'
import { formatDisplayAddress } from '../../../../../lib/address-display'
import { TimeSelect } from '../_components/TimeSelect'

// Shared 12-hour formatter (lib/utils/time.ts). Local alias keeps call sites unchanged.
const fmtTime = formatTime12

const F = "'DM Sans', sans-serif"
const DARK = '#1A1028'
const BLUE = '#6B6EF9'
// Disco-brand gradient text (used for the Disco promo line).
const GRADIENT_TEXT: React.CSSProperties = { background: 'linear-gradient(90deg, #6B6EF9, #C044C8, #F0468A)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', backgroundClip: 'text' }

// ─── Types ───────────────────────────────────────────────────────────────────

interface ExtraItem {
  name?: string
  count?: number
  quantity?: number
  price?: number
}

interface OrderMealPackage {
  name?: string
  /** FM emits `count` on /api/orders/{ref}; `quantity` was a Disco-Cater
   *  legacy alias that doesn't actually exist on the response, which is
   *  why the drawer used to render every line as qty 1. */
  count?: number
  quantity?: number
  price?: number
  /** FM emits `orderAddOns`; `extraItems` was a similar legacy alias. */
  orderAddOns?: ExtraItem[]
  extraItems?: ExtraItem[]
  specialInstructions?: string
  comment?: string
  classicModifier?: { name?: string }
}

interface Order {
  // list-shape (used by table rows)
  orderReference: string
  orderNumber: number
  firstName: string
  lastName: string
  companyName?: string
  // Present on the aggregated /api/system-admin/orders response so the
  // SA can see which location each order belongs to (Track 1).
  restaurantName?: string
  /** Transferred order: "Paid to X, prepared by Y" (lib/order/money-location.ts). */
  moneyLocationNote?: string | null
  orderDate: string
  orderTime: string
  /** Detail route only: the time as the email and PDF print it (a delivery window, or the exact time). */
  orderTimeLabel?: string
  orderCreatedDate: string
  restaurantTimezone: string
  persons?: number
  orderType: string
  deliveryType: string
  transactionsTotal: number
  orderStatus: string
  orderSeenByAdmin: boolean
  orderStatusesToChange: string[]
  // Resolved server-side (see /api/restaurant/orders). Replaces the phantom
  // nashDeliveryStatus/nashDeliveryPickupEta pair, which nothing ever set.
  deliveryStatus?: string
  maxAllowedRefundAmount?: number
  /** What order edits refunded (inside both the lowered total and `refund`). */
  editRefunded?: number
  /** Stripe fee on this order's refunds, taken from the restaurant's payouts / still to be taken. */
  refundStripeFee?: number
  refundStripeFeePending?: number
  // True only when a SUCCEEDED PaymentIntent exists for this order — see the orders
  // API. Distinguishes "cancelled and the customer is still holding a charge" from
  // "cancelled and nothing was ever taken".
  wasCharged?: boolean
  note?: string
  // FM wire attribution: "DISCO" (3P, marketplace, lead-gen fee) or
  // "FAMILYMEAL" (1P, restaurant's own direct link). It's already on the FM
  // response — the old type just dropped it. Rendered as a "3P"/"1P" pill;
  // never show the raw value.
  sourceoforder?: string

  // Disco-native edit state, returned directly from Neon (disco_orders) by the
  // orders list API. editCount caps edits at 3 for ALL roles (incl. SUPER_ADMIN).
  editCount?: number
  editStatus?: string | null

  // Recurring-order indicators. FM surfaces "this order is part of a recurring
  // series" under different keys depending on deployment, so any truthy one of
  // these marks the order as recurring (see isRecurringOrder).
  orderSubscription?: unknown
  isRecurring?: boolean
  subscriptionReference?: string
  recurring?: boolean

  // detail-shape additions (returned by GET /api/orders/{ref})
  email?: string
  phoneNumber?: string
  total?: number
  subtotal?: number
  serviceCharge?: number
  fee?: number
  fees?: number
  ownDeliveryFee?: number
  doordashDeliveryFee?: number
  thirdPartyDeliveryFee?: number
  tipsInPrice?: number
  thirdPartyDeliveryTipsInPrice?: number
  stateSalesTaxInPrice?: number
  localSalesTaxInPrice?: number
  otherSalesTaxInPrice?: number
  taxExempt?: boolean
  taxExemptId?: string
  taxExemptState?: string
  discount?: number
  refund?: number
  orderDropOffTime?: string
  resultTrackingLink?: string
  restaurant?: {
    businessName?: string
    timezone?: string
    deliveryOrderTimeWindows?: string
    feeCategories?: { displayFeeCategoriesName?: string }[]
    address?: { addressLine1?: string; phoneNumber?: string; city?: string; state?: string; zipcode?: string }
  }
  deliveryAddress?: {
    addressLine1?: string; addressLine2?: string; city?: string; state?: string; zipcode?: string; deliveryInstructions?: string
  }
  orderMealPackages?: OrderMealPackage[]
  orderClassics?: OrderMealPackage[]
}

interface SalesStatItem {
  addOnName?: string
  mealPackageName?: string
  count: number
  price: number
  total: number
}

// ─── Constants ───────────────────────────────────────────────────────────────

// REFUNDED stays in Active (not History/terminal) — a refunded order remains
// active until the restaurant manually completes it.
const ACTIVE_STATUSES = ['DUE', 'UNPAID', 'PAID', 'REFUNDED']
const HISTORY_STATUSES = ['COMPLETED', 'REOPEN', 'CANCELED', 'EXPIRED', 'RESERVED', 'VOID', 'VOIDED', 'REFUND', 'PARTIAL_REFUND']
const COUNTS_STATUSES = ['COMPLETED', 'DUE']
const TERMINAL = new Set(['EXPIRED', 'REOPEN', 'REFUND', 'PARTIAL_REFUND', 'CANCELED', 'VOID', 'VOIDED'])

// ── A REFUND IS A REVENUE FACT, NOT A SCHEDULING ONE ────────────────────────
// A refunded or partially refunded order that has NOT HAPPENED YET is still an
// order the kitchen has to cook. Supernatural #900000192 was partially refunded
// ($12.83 of $231.71 — 94% still paid) and disappeared into Order History four
// days before its 09/22 pickup, where Kealoha could not move it back because
// TERMINAL also disables the status control.
//
// KEYED ON THE ORDER'S DATE, not on status. Once the date has passed the order
// belongs in History like any other finished order; until then it is active
// whatever its refund state. This is deliberately not FM's rule — FM keys on
// status alone, and merely counts PARTIAL_REFUND among the statuses it expects
// to be prepared (CountOfPickUpsByDateAndTimeRepository). Same outcome for the
// case that matters, decided on the fact that actually determines it.
const REFUND_STATUSES = new Set(['REFUND', 'REFUNDED', 'PARTIAL_REFUND'])

// MODULE-LEVEL, AND IT MUST STAY THAT WAY.
// This was written inline in the component as
//   tab === 'active' ? [...ACTIVE_STATUSES, ...REFUND_STATUSES] : HISTORY_STATUSES
// which built a NEW ARRAY ON EVERY RENDER. `statuses` is a dependency of the
// loadOrders useCallback, and loadOrders is the only dependency of the effect
// that calls it, so a fresh array identity each render meant: render → new
// loadOrders → effect fires → fetch → setState → render → … an unbounded loop.
// Each iteration hit /api/restaurant/orders, which kicks off an FM order sync,
// so ONE open Active tab sent ~2,700 requests/minute to FamilyMeal and was the
// direct cause of the 2026-09-20 FM outage (Bird & Co., ref 08c8be73…).
// HISTORY_STATUSES was already a module constant, which is why only the Active
// tab looped. Keep this one at module scope so its identity is stable for the
// life of the module and cannot drift back into the render body.
const ACTIVE_TAB_STATUSES = [...ACTIVE_STATUSES, ...REFUND_STATUSES]

/**
 * A refunded order whose fulfilment date has not yet passed: its date is today or later IN THE RESTAURANT'S TIME ZONE (Peter,
 * 2026-11-24; was the viewer's computer clock). Decides Active vs History for refunded orders.
 */
function isUpcomingRefunded(o: { orderStatus?: string; orderDate?: string | null; restaurantTimezone?: string | null; restaurant?: { timezone?: string } }): boolean {
  if (!REFUND_STATUSES.has(String(o.orderStatus ?? ''))) return false
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(o.orderDate ?? '').slice(0, 10))
  if (!m) return false
  const tz = o.restaurantTimezone || o.restaurant?.timezone || RESTAURANT_TZ_DEFAULT
  return m[0] >= nowWallClockInTz(tz).slice(0, 10)
}

// Both spellings are live in disco_orders (the status route's ALLOWED set and
// normStatus carry CANCELED and CANCELLED), so anything keyed on "is this order
// cancelled" must read both or the Due button would miss half of them.
const CANCELLED_STATUSES = new Set(['CANCELED', 'CANCELLED'])

// RESERVED/EXPIRED/CART/SELECTED get funnel-stage wording instead of the raw
// FM enum name — "Reserved"/"Expired" don't say where in checkout an order
// actually got to. CART/SELECTED are rarely seen here (FM hard-deletes them
// within 10-20 minutes), but label them the same way on the off chance one's
// caught mid-abandonment.
const STATUS_LABEL: Record<string, string> = {
  DUE: 'Due', COMPLETED: 'Completed', REOPEN: 'Reopened', REFUND: 'Refunded', REFUNDED: 'Refunded',
  PARTIAL_REFUND: 'Partial refunded', CANCELED: 'Canceled', EXPIRED: 'Abandoned at checkout',
  RESERVED: 'At checkout', VOID: 'Voided', VOIDED: 'Voided', PAID: 'Paid', UNPAID: 'Unpaid',
  CART: 'Items in cart', SELECTED: 'Date/time picked',
}

// Display label for an order's OWN status. Refunded orders read "Refunded" when
// the refund covers the whole order, or "Partially Refunded" when it's less than
// the order total. (Target statuses in a dropdown still use STATUS_LABEL.)
export function statusLabel(o: { orderStatus: string; refund?: number; total?: number; transactionsTotal?: number }): string {
  const st = o.orderStatus
  const refund = o.refund ?? 0
  if (refund > 0 || st === 'REFUNDED' || st === 'REFUND' || st === 'PARTIAL_REFUND') {
    const total = (typeof o.total === 'number' ? o.total : o.transactionsTotal) || 0
    return refund > 0 && total > 0 && refund < total ? 'Partially Refunded' : 'Refunded'
  }
  return STATUS_LABEL[st] || st
}

// Colored indicator dot for the orders-list status column. Refunds read amber
// regardless of the underlying status code (matching statusLabel's display).
export function statusDotColor(o: { orderStatus: string; refund?: number }): string {
  if ((o.refund ?? 0) > 0) return '#F59E0B'
  switch ((o.orderStatus || '').toUpperCase()) {
    case 'DUE': return '#5B6FE8'
    case 'COMPLETED':
    case 'PAID':
    case 'REOPEN':
    case 'REOPENED': return '#1D9E75'
    case 'REFUND':
    case 'REFUNDED':
    case 'PARTIAL_REFUND': return '#F59E0B'
    case 'VOID':
    case 'VOIDED':
    case 'CANCELLED':
    case 'CANCELED':
    case 'EXPIRED': return '#6B7280'
    case 'UNPAID':
    case 'PAYMENT_FAILED': return '#E53935'
    case 'RESERVED': return '#6B6EF9'
    default: return '#6B7280'
  }
}

// Restaurant-local timezone for pickup/delivery eligibility checks. The orders
// API doesn't surface a per-restaurant timezone yet, so we fall back to a safe
// default (Eastern) and prefer any tz that does come through on the order.
const RESTAURANT_TZ_DEFAULT = 'America/New_York'

// Current wall-clock time in `tz`, as a zero-padded 'YYYY-MM-DDTHH:MM:SS'
// string. Because order_date/order_time are also stored as naked wall-clock in
// the restaurant's tz, two such strings compare chronologically as plain text.
function nowWallClockInTz(tz: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date())
  const get = (t: string) => parts.find(p => p.type === t)?.value || '00'
  let hh = get('hour')
  if (hh === '24') hh = '00' // some engines emit '24' for midnight under hour12:false
  return `${get('year')}-${get('month')}-${get('day')}T${hh}:${get('minute')}:${get('second')}`
}

// True once the order's pickup/delivery datetime (order_date + order_time, in
// the restaurant's tz) has passed — the gate for showing the Void action.
function isPastPickup(order: Order): boolean {
  if (!order.orderDate || !order.orderTime) return false
  // FM sometimes returns dates as DD.MM.YYYY — normalize to YYYY-MM-DD first.
  const date = order.orderDate.includes('.') ? order.orderDate.split('.').reverse().join('-') : order.orderDate
  const time = order.orderTime.length === 5 ? `${order.orderTime}:00` : order.orderTime.slice(0, 8)
  const orderWall = `${date}T${time}`
  const tz = order.restaurantTimezone || order.restaurant?.timezone || RESTAURANT_TZ_DEFAULT
  return nowWallClockInTz(tz) >= orderWall
}

// FM's fm-types pipe maps both NASH_DELIVERY and DLIVRD_DELIVERY to
// "Third-Party Delivery" — it never surfaces the provider name (Nash/Dlivrd).
// Fulfillment labels come from lib/order/fulfillment-label.ts — see that file for
// why the local DELIVERY_LABEL map that used to live here was removed.

// The list's status dropdown. It used to fire the request and ignore the reply, so a refused change (a
// FamilyMeal-processed order FamilyMeal won't move) looked like it worked until the list reloaded.
async function putListStatus(orderRef: string, status: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/restaurant/orders/${orderRef}/status?orderStatus=${status}`, { method: 'PUT' })
    if (res.ok) return true
    const d = await res.json().catch(() => ({}))
    toast(d?.error || `Could not update the order (HTTP ${res.status}).`, { kind: 'error' })
  } catch (e) {
    toast(`Could not update the order: ${e instanceof Error ? e.message : 'request failed'}`, { kind: 'error' })
  }
  return false
}

function fmt(n: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
}


// Recurring detection — FM surfaces the indicator under different keys across
// deployments, so any truthy one of these marks the order as recurring.
function isRecurringOrder(o: {
  orderSubscription?: unknown; isRecurring?: boolean; subscriptionReference?: string; recurring?: boolean
}): boolean {
  return !!(o.orderSubscription || o.isRecurring || o.subscriptionReference || o.recurring)
}

function RecurringBadge() {
  return (
    <span style={{
      display: 'inline-block', marginLeft: 6, padding: '1px 6px', borderRadius: 6,
      fontSize: 10, fontWeight: 700, verticalAlign: 'middle', color: '#fff', background: '#5B6FE8',
    }}
      title="Part of a recurring order">
      🔄 Recurring
    </span>
  )
}

function fmtDate(d: string) {
  if (!d) return ''
  const [y, mo, day] = d.split('-')
  return `${mo}/${day}/${y}`
}

// Subtle 1P/3P pill for the orders-list SOURCE column.
//   FAMILYMEAL → 1P (first-party / direct)   ·   DISCO → 3P (marketplace)
function SourcePill({ source }: { source: string }) {
  const s = (source || '').trim().toUpperCase()
  if (!s) return <span style={{ color: '#ccc' }}>—</span>
  const label = s === 'DISCO' ? '3P' : s === 'FAMILYMEAL' ? '1P' : s
  return (
    <span style={{
      display: 'inline-block', fontSize: 11, fontWeight: 400,
      padding: '2px 8px', borderRadius: 10, color: '#6B7280', background: '#F3F4F6',
    }}>
      {label}
    </span>
  )
}


// "Nov 24, 9:15 AM PST" — an order instant (placed, edited) in the restaurant's own time zone with its abbreviation
// (lib/order-time.ts; Eastern when the restaurant has none saved). Peter, 2026-11-24.
function fmtCreatedAt(iso?: string, tz?: string | null): string {
  return formatOrderTime(iso, tz)
}

// Mirrors FM mappingOrderDetails() — combines delivery / tips / tax fields
function deriveTotals(o: Order) {
  const subtotal = o.subtotal ?? 0
  const tax = (o.stateSalesTaxInPrice ?? 0) + (o.localSalesTaxInPrice ?? 0) + (o.otherSalesTaxInPrice ?? 0)
  const tips = (o.tipsInPrice ?? 0) + (o.thirdPartyDeliveryTipsInPrice ?? 0)
  const delivery = (o.ownDeliveryFee ?? 0) + (o.doordashDeliveryFee ?? 0) + (o.thirdPartyDeliveryFee ?? 0)
  // Prefer o.total when present; fall back to transactionsTotal so the
  // drawer still shows something usable if the API omits one field.
  const total = (typeof o.total === 'number' ? o.total : o.transactionsTotal) || 0
  return { subtotal, tax, tips, delivery, total }
}

/**
 * Milliseconds from now until the order's pickup/delivery, both read on the RESTAURANT's clock (order_date + order_time are its
 * wall clock). Was the viewer's computer clock, off by hours for a viewer in another zone (Peter, 2026-11-24). Null if unparseable.
 */
function msUntilOrderTime(orderDate: string, orderTime: string, tz?: string | null): number | null {
  const date = orderDate.includes('.') ? orderDate.split('.').reverse().join('-') : orderDate
  const time = orderTime.length === 5 ? `${orderTime}:00` : orderTime.slice(0, 8)
  const at = Date.parse(`${date.slice(0, 10)}T${time}Z`)
  const now = Date.parse(`${nowWallClockInTz(tz || RESTAURANT_TZ_DEFAULT)}Z`)
  return Number.isNaN(at) || Number.isNaN(now) ? null : at - now
}

function statusColor(status: string, orderDate: string, orderTime: string, tz?: string | null) {
  if (!orderDate || !orderTime) return undefined
  const diffMs = msUntilOrderTime(orderDate, orderTime, tz)
  if (diffMs === null) return undefined
  if (diffMs >= 0 && diffMs <= 3600000) return '#77AE70'
  if (diffMs < 0) return '#E76F51'
  return undefined
}

// An order is editable only when it's not in a finished state AND the catering
// date/time is more than 24h out, both read on the restaurant's clock (msUntilOrderTime;
// was the browser's, Peter 2026-11-24). The rule and who may edit are unchanged.
const NON_EDITABLE_STATUSES = new Set(['COMPLETED', 'EXPIRED', 'CANCELED', 'CANCELLED'])
const MAX_EDITS = 3

// SUPER_ADMIN (read from the restaurant_user session) bypasses the 24-hour rule.
function isSuperAdmin(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = window.localStorage.getItem('restaurant_user')
    return raw ? JSON.parse(raw).role === 'SUPER_ADMIN' : false
  } catch { return false }
}

function isEditEligible(order: Order): boolean {
  const status = (order.orderStatus || '').toUpperCase()
  if (NON_EDITABLE_STATUSES.has(status)) return false
  if (!order.orderDate || !order.orderTime) return false
  // ABSOLUTE past-date block — an order whose pickup has already passed (in the
  // restaurant's tz) can never be edited, by ANY role including SUPER_ADMIN. This
  // is checked BEFORE the SUPER_ADMIN bypass and is distinct from the <24h future
  // rule. The server (/edit-status + /edit) enforces the same gate.
  if (isPastPickup(order)) return false
  // Edit-count cap from Neon (disco_orders.edit_count). Applies to EVERY role —
  // SUPER_ADMIN only bypasses the 24-hour rule below, never the 3-edit limit.
  if ((order.editCount ?? 0) >= MAX_EDITS) return false
  // SUPER_ADMIN can edit regardless of how close pickup is — status + edit-count +
  // past-date checks above still apply to them.
  if (isSuperAdmin()) return true
  // FM returns orderDate as DD.MM.YYYY; msUntilOrderTime normalizes it.
  const ms = msUntilOrderTime(order.orderDate, order.orderTime, order.restaurantTimezone || order.restaurant?.timezone)
  if (ms === null) return false
  return ms > 24 * 60 * 60 * 1000
}

// ─── Components ──────────────────────────────────────────────────────────────

function ConfirmDialog({ message, onConfirm, onCancel }: { message: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#fff', borderRadius: 14, padding: '28px 32px', maxWidth: 380, width: '90%', fontFamily: F }}>
        <p style={{ fontSize: 14, color: DARK, margin: '0 0 20px', lineHeight: 1.5 }}>{message}</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button onClick={onCancel} style={{ padding: '8px 16px', border: '1px solid #ddd', borderRadius: 8, background: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: F }}>Cancel</button>
          <button onClick={onConfirm} style={{ padding: '8px 16px', border: 'none', borderRadius: 8, background: BLUE, color: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: F, fontWeight: 600 }}>Confirm</button>
        </div>
      </div>
    </div>
  )
}

// ─── Export Orders ────────────────────────────────────────────────────────────
// FamilyMeal's Export Orders pop-up (shared/export-orders): three choices, Summary picked first, Cancel /
// Submit. The files are built by /api/restaurant/orders/export from the orders this tab is showing.
const EXPORT_OPTIONS = [
  { value: 'SUMMARY', title: 'Print Order Summary .PDF' },
  { value: 'DETAILS', title: 'Print Order Details .PDF' },
  { value: 'XLSX', title: 'Export .XLSX' },
] as const

function ExportOrdersDialog({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (format: string) => void; onCancel: () => void }) {
  const [choice, setChoice] = useState<string>('SUMMARY')
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div role="dialog" aria-label="Export Orders" style={{ background: '#fff', borderRadius: 14, padding: '24px 28px', maxWidth: 380, width: '90%', fontFamily: F, position: 'relative' }}>
        <button onClick={onCancel} aria-label="Close" disabled={busy}
          style={{ position: 'absolute', top: 12, right: 14, border: 'none', background: 'none', fontSize: 20, color: '#888', cursor: 'pointer' }}>×</button>
        <h2 style={{ fontSize: 18, fontWeight: 700, color: DARK, margin: '0 0 16px' }}>Export Orders</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 22 }}>
          {EXPORT_OPTIONS.map(o => (
            <label key={o.value} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: DARK, cursor: 'pointer' }}>
              <input type="radio" name="export-orders" value={o.value} checked={choice === o.value} onChange={() => setChoice(o.value)} disabled={busy} />
              {o.title}
            </label>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button onClick={onCancel} disabled={busy} style={{ padding: '8px 16px', border: '1px solid #ddd', borderRadius: 8, background: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: F }}>Cancel</button>
          <button onClick={() => onSubmit(choice)} disabled={busy} style={{ padding: '8px 16px', border: 'none', borderRadius: 8, background: BLUE, color: '#fff', fontSize: 13, cursor: busy ? 'wait' : 'pointer', fontFamily: F, fontWeight: 600, opacity: busy ? 0.7 : 1 }}>{busy ? 'Preparing…' : 'Submit'}</button>
        </div>
      </div>
    </div>
  )
}

// ─── Edit History Panel ───────────────────────────────────────────────────────
// Right slide-in panel showing the edit timeline for an order. The FM wire
// shape for an edit record is unconfirmed, so each field is read defensively
// across the likely key names, and a raw fallback is shown when the shape is
// unrecognized (useful while we nail down the real payload in testing).

interface EditRecord {
  [key: string]: unknown
}

function pick(obj: EditRecord, keys: string[]): unknown {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k]
  }
  return undefined
}

function EditHistoryPanel({ orderRef, timeZone, onClose }: { orderRef: string; timeZone?: string | null; onClose: () => void }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [history, setHistory] = useState<EditRecord[]>([])
  const [raw, setRaw] = useState<unknown>(null)
  // Mount closed, then flip to open on the next tick so the CSS transition
  // animates the panel in from the right.
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setOpen(true), 10)
    return () => clearTimeout(id)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true); setError(false)
    fetch(`/api/restaurant/orders/${orderRef}/edit-history`)
      .then(async res => {
        if (!res.ok) throw new Error('bad status')
        return res.json()
      })
      .then(data => {
        if (cancelled) return
        setHistory(Array.isArray(data?.history) ? data.history : [])
        setRaw(data?.raw ?? null)
      })
      .catch(() => { if (!cancelled) setError(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [orderRef])

  function renderEdit(e: EditRecord, i: number) {
    const editor = pick(e, ['editedBy', 'editorName', 'userName', 'user', 'adminName', 'changedBy']) as string | undefined
    const when = pick(e, ['editedAt', 'timestamp', 'createdDate', 'createdAt', 'date', 'updatedAt']) as string | undefined
    const oldTotal = pick(e, ['oldTotal', 'previousTotal', 'oldPrice', 'previousPrice']) as number | undefined
    const newTotal = pick(e, ['newTotal', 'total', 'newPrice', 'price']) as number | undefined
    const priceChanged = typeof oldTotal === 'number' && typeof newTotal === 'number' && oldTotal !== newTotal
    const itemChanges = (pick(e, ['itemChanges', 'changes', 'items', 'lineChanges']) as EditRecord[] | undefined) || []

    return (
      <div key={i} style={{ borderLeft: '2px solid #5B6FE8', paddingLeft: 14, marginBottom: 22 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: DARK }}>{editor || 'Edited'}</div>
        {when && fmtCreatedAt(String(when), timeZone) && <div style={{ fontSize: 11, color: '#999', marginTop: 2 }}>{fmtCreatedAt(typeof when === 'string' ? when : String(when), timeZone)}</div>}

        {priceChanged && (
          <div style={{ marginTop: 10, fontSize: 12, color: '#555' }}>
            <div style={{ fontWeight: 600, color: DARK, marginBottom: 4 }}>Price Change</div>
            <span style={{ color: '#E76F51', textDecoration: 'line-through' }}>{fmt(oldTotal!)}</span>
            <span style={{ margin: '0 6px', color: '#aaa' }}>→</span>
            <span style={{ color: '#2E9E5B', fontWeight: 600 }}>{fmt(newTotal!)}</span>
          </div>
        )}

        {typeof e.previousTip === 'number' && typeof e.newTip === 'number' && e.previousTip !== e.newTip && (
          <div style={{ marginTop: 10, fontSize: 12, color: '#555' }}>
            <div style={{ fontWeight: 600, color: DARK, marginBottom: 4 }}>Tip Change</div>
            <span style={{ color: '#E76F51', textDecoration: 'line-through' }}>{fmt(e.previousTip)}</span>
            <span style={{ margin: '0 6px', color: '#aaa' }}>→</span>
            <span style={{ color: '#2E9E5B', fontWeight: 600 }}>{fmt(e.newTip)}</span>
          </div>
        )}

        {Array.isArray(itemChanges) && itemChanges.length > 0 && (
          <div style={{ marginTop: 10, fontSize: 12, color: '#555' }}>
            <div style={{ fontWeight: 600, color: DARK, marginBottom: 4 }}>Item Changes</div>
            {itemChanges.map((c, ci) => {
              const action = String(pick(c, ['action', 'type', 'changeType']) || '').toUpperCase()
              const name = String(pick(c, ['name', 'mealPackageName', 'itemName', 'addOnName']) || 'Item')
              const oldQty = pick(c, ['oldCount', 'oldQty', 'previousCount'])
              const newQty = pick(c, ['newCount', 'newQty', 'count', 'qty'])
              const isAdd = action.includes('ADD')
              const isRemove = action.includes('REMOVE') || action.includes('DELETE')
              const color = isAdd ? '#2E9E5B' : isRemove ? '#E76F51' : '#555'
              const sign = isAdd ? '+ ' : isRemove ? '− ' : ''
              const qtyText = oldQty !== undefined && newQty !== undefined
                ? ` (${oldQty} → ${newQty})`
                : newQty !== undefined ? ` ×${newQty}` : ''
              return (
                <div key={ci} style={{ color, marginBottom: 2 }}>{sign}{name}{qtyText}</div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <style>{`@keyframes ehSpin{to{transform:rotate(360deg)}}`}</style>
      <div
        onClick={onClose}
        style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000,
          opacity: open ? 1 : 0, transition: 'opacity 0.25s ease-out',
        }}
      />
      <div style={{
        position: 'fixed', top: 0, right: 0, height: '100vh', width: 'min(480px, 100vw)',
        background: '#fff', zIndex: 1000, boxShadow: '-4px 0 24px rgba(0,0,0,0.12)',
        display: 'flex', flexDirection: 'column', fontFamily: F,
        transform: open ? 'translateX(0)' : 'translateX(100%)',
        transition: 'transform 0.25s ease-out',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid #f0f0f0' }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: DARK }}>Edit History — Order #{orderRef}</div>
          <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', fontSize: 22, lineHeight: 1, color: '#999', cursor: 'pointer', padding: 0 }}>×</button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>
          {loading && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 0', gap: 14 }}>
              <div style={{ width: 28, height: 28, border: '3px solid #eee', borderTopColor: '#5B6FE8', borderRadius: '50%', animation: 'ehSpin 0.7s linear infinite' }} />
              <div style={{ fontSize: 13, color: '#999' }}>Loading…</div>
            </div>
          )}

          {!loading && error && (
            <div style={{ padding: '48px 0', textAlign: 'center', color: '#E76F51', fontSize: 14 }}>Could not load edit history.</div>
          )}

          {!loading && !error && history.length === 0 && (
            <div style={{ padding: '48px 0', textAlign: 'center', color: '#999', fontSize: 14 }}>
              No edits have been made to this order.
            </div>
          )}

          {!loading && !error && history.length > 0 && (
            <div>{history.map(renderEdit)}</div>
          )}

          {/* Raw fallback — only while the FM edit-record shape is unconfirmed. */}
          {!loading && !error && raw != null && (
            <details style={{ marginTop: 24, fontSize: 11, color: '#aaa' }}>
              <summary style={{ cursor: 'pointer' }}>Raw response (debug)</summary>
              <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: '#FAFAFC', padding: 10, borderRadius: 8, marginTop: 8 }}>{JSON.stringify(raw, null, 2)}</pre>
            </details>
          )}
        </div>
      </div>
    </>
  )
}

function NoteModal({ order, orderRef, onClose, onSaved }: { order: Order; orderRef: string; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState(order.note || '')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  async function save() {
    setSaving(true); setErr('')
    try {
      // Use the drawer's orderRef (the ref the order was loaded with) — the FM
      // detail object exposes `reference`, NOT `orderReference`, so reading the
      // latter off `order` was undefined → /orders/undefined/note.
      const res = await fetch(`/api/restaurant/orders/${orderRef}/note`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => null)
        throw new Error(d?.error || 'Could not save the note.')
      }
      // Only refresh + close on a real save so the note shows immediately.
      onSaved()
      onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save the note.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#fff', borderRadius: 14, padding: '28px 32px', maxWidth: 420, width: '90%', fontFamily: F }}>
        <h3 style={{ margin: '0 0 16px', fontSize: 16, color: DARK }}>Add Note</h3>
        <textarea
          value={note} onChange={e => setNote(e.target.value)} required
          style={{ width: '100%', minHeight: 100, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '10px 12px', fontSize: 13, fontFamily: F, resize: 'vertical', outline: 'none' }}
        />
        {err && <div style={{ marginTop: 10, fontSize: 12, color: '#DC2626' }}>{err}</div>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
          <button onClick={onClose} style={{ padding: '8px 16px', border: '1px solid #ddd', borderRadius: 8, background: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: F }}>Cancel</button>
          <button onClick={save} disabled={saving || !note.trim()} style={{ padding: '8px 16px', border: 'none', borderRadius: 8, background: BLUE, color: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: F, fontWeight: 600 }}>Save</button>
        </div>
      </div>
    </div>
  )
}

function RefundModal({ order, orderRef, afterCancel = false, onClose, onSaved }: { order: Order; orderRef: string; afterCancel?: boolean; onClose: () => void; onSaved: () => void }) {
  // Max refundable. maxAllowedRefundAmount is already net of every refund (and
  // counts an order edit's refund once — lib/order/refundable.ts), so it is used
  // as-is; subtracting `refund` again here took past refunds off twice.
  const alreadyRefunded = order.refund || 0
  const maxAmt = order.maxAllowedRefundAmount != null
    ? Math.max(0, order.maxAllowedRefundAmount)
    : Math.max(0, (order.transactionsTotal || 0) - alreadyRefunded)
  const [amount, setAmount] = useState(String(maxAmt || ''))
  const [useFullAmt, setUseFullAmt] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (useFullAmt) setAmount(String(maxAmt || '')) }, [useFullAmt, maxAmt])
  const parsed = parseFloat(amount)
  const overMax = Number.isFinite(parsed) && parsed > maxAmt + 0.001
  const invalid = !Number.isFinite(parsed) || parsed <= 0 || overMax
  // Opened by the Cancel button: the cancel's customer email waited for this
  // choice. Refund → the refund route sends ONE cancellation email stating the
  // refund. Closing without a refund (No Refund, Cancel, leaving the page) →
  // the plain cancellation email goes now. An hourly safety net sends it if
  // neither reaches the server (lib/order/cancellation-email.ts).
  const emailDecided = useRef(false)
  const cancellationEmailUrl = `/api/restaurant/orders/${orderRef}/cancellation-email`
  useEffect(() => {
    if (!afterCancel) return
    const onHide = () => { if (!emailDecided.current) { emailDecided.current = true; navigator.sendBeacon(cancellationEmailUrl) } }
    window.addEventListener('pagehide', onHide)
    return () => window.removeEventListener('pagehide', onHide)
  }, [afterCancel, cancellationEmailUrl])
  function closeWithoutRefund() {
    if (afterCancel && !emailDecided.current) {
      emailDecided.current = true
      fetch(cancellationEmailUrl, { method: 'POST' }).catch(() => {})
    }
    onClose()
  }
  async function save() {
    if (invalid) return
    setSaving(true); setError('')
    const res = await fetch(`/api/restaurant/orders/${orderRef}/refund`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: parsed, withCancellation: afterCancel }),
    })
    setSaving(false)
    if (res.ok) { emailDecided.current = true; onSaved(); onClose() }
    else { const d = await res.json().catch(() => ({})); setError(d?.error || 'Refund failed') }
  }
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#fff', borderRadius: 14, padding: '28px 32px', maxWidth: 380, width: '90%', fontFamily: F }}>
        <h3 style={{ margin: '0 0 16px', fontSize: 16, color: DARK }}>Refund Order</h3>
        <div style={{ marginBottom: 14 }}>
          <label style={{ fontSize: 12, fontWeight: 600, color: '#666', display: 'block', marginBottom: 6 }}>Amount</label>
          <input
            type="number" value={amount} onChange={e => setAmount(e.target.value)}
            style={{ width: '100%', border: `1.5px solid ${overMax ? '#E24B4A' : '#e0e0e0'}`, borderRadius: 8, padding: '9px 12px', fontSize: 13, fontFamily: F, outline: 'none' }}
          />
          {overMax && <div style={{ color: '#E24B4A', fontSize: 12, marginTop: 6 }}>Refund amount cannot exceed {fmt(maxAmt)}</div>}
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', color: '#555', marginBottom: 16 }}>
          <input type="checkbox" checked={useFullAmt} onChange={e => setUseFullAmt(e.target.checked)} />
          Use full amount ({fmt(maxAmt)})
        </label>
        {error && <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, padding: '8px 12px', marginBottom: 12, color: '#DC2626', fontSize: 12 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button onClick={closeWithoutRefund} style={{ padding: '8px 16px', border: '1px solid #ddd', borderRadius: 8, background: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: F }}>Cancel</button>
          {/* NO REFUND — closes this dialog and nothing else.
              It calls closeWithoutRefund, the same handler as the Cancel button
              beside it (which, after a cancel, sends the deferred plain
              cancellation email).
              It does NOT call save(), so it never reaches PUT .../refund, which is
              the only Stripe path this component has. It issues no refund record,
              does not touch the amount or the full-amount checkbox, and leaves the
              order exactly as it was — which, when this dialog was opened by the
              Cancel button, means cancelled with the payment untouched. */}
          <button onClick={closeWithoutRefund} disabled={saving}
            style={{ padding: '8px 16px', border: '1px solid #d8d8e4', borderRadius: 8, background: '#fff', color: DARK, fontSize: 13, cursor: saving ? 'default' : 'pointer', fontFamily: F, fontWeight: 600 }}>
            No Refund
          </button>
          <button onClick={save} disabled={saving || invalid} style={{ padding: '8px 16px', border: 'none', borderRadius: 8, background: '#E53935', color: '#fff', fontSize: 13, cursor: saving || invalid ? 'default' : 'pointer', opacity: saving || invalid ? 0.5 : 1, fontFamily: F, fontWeight: 600 }}>
            Refund
          </button>
        </div>
      </div>
    </div>
  )
}

// Disco-native void confirmation. No amount field — voiding issues no refund and
// sends no notification; it only records that food was prepared but not
// fulfilled. Calls the Neon-only PUT .../void endpoint.
function VoidModal({ orderRef, onClose, onSaved }: { orderRef: string; onClose: () => void; onSaved: () => void }) {
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      await fetch(`/api/restaurant/orders/${orderRef}/void`, { method: 'PUT' })
    } finally {
      setSaving(false)
    }
    onSaved()
    onClose()
  }
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#fff', borderRadius: 14, padding: '28px 32px', maxWidth: 400, width: '90%', fontFamily: F }}>
        <h3 style={{ margin: '0 0 12px', fontSize: 16, color: DARK }}>Void Order</h3>
        <p style={{ fontSize: 14, color: '#555', margin: '0 0 22px', lineHeight: 1.55 }}>
          Void this order? This action indicates the food was prepared but not fulfilled.
          No refund will be issued and the customer will not be notified. This cannot be undone.
        </p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button onClick={onClose} disabled={saving} style={{ padding: '8px 16px', border: '1px solid #ddd', borderRadius: 8, background: '#fff', fontSize: 13, cursor: saving ? 'default' : 'pointer', fontFamily: F }}>Cancel</button>
          <button onClick={save} disabled={saving} style={{ padding: '8px 16px', border: 'none', borderRadius: 8, background: '#E53935', color: '#fff', fontSize: 13, cursor: saving ? 'wait' : 'pointer', fontFamily: F, fontWeight: 600, opacity: saving ? 0.7 : 1 }}>
            {saving ? 'Voiding…' : 'Void Order'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ReopenModal({ order, orderRef, onClose, onSaved }: { order: Order; orderRef: string; onClose: () => void; onSaved: () => void }) {
  const [orderDate, setOrderDate] = useState(order.orderDate || '')
  const [orderTime, setOrderTime] = useState(order.orderTime?.slice(0, 5) || '')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    await fetch(`/api/restaurant/orders/${orderRef}/reopen`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderDate, orderTime: orderTime + ':00' }),
    })
    setSaving(false)
    onSaved()
    onClose()
  }
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#fff', borderRadius: 14, padding: '28px 32px', maxWidth: 380, width: '90%', fontFamily: F }}>
        <h3 style={{ margin: '0 0 16px', fontSize: 16, color: DARK }}>Reopen Order</h3>
        <div style={{ marginBottom: 14 }}>
          <label style={{ fontSize: 12, fontWeight: 600, color: '#666', display: 'block', marginBottom: 6 }}>Order Date</label>
          <input type="date" value={orderDate} onChange={e => setOrderDate(e.target.value)}
            style={{ width: '100%', border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '9px 12px', fontSize: 13, fontFamily: F, outline: 'none' }} />
        </div>
        <div style={{ marginBottom: 20 }}>
          <label style={{ fontSize: 12, fontWeight: 600, color: '#666', display: 'block', marginBottom: 6 }}>Order Time</label>
          <TimeSelect value={orderTime} onChange={setOrderTime}
            style={{ width: '100%', border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '9px 12px', fontSize: 13, fontFamily: F, outline: 'none' }} />
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{ padding: '8px 16px', border: '1px solid #ddd', borderRadius: 8, background: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: F }}>Cancel</button>
          <button onClick={save} disabled={saving || !orderDate || !orderTime} style={{ padding: '8px 16px', border: 'none', borderRadius: 8, background: BLUE, color: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: F, fontWeight: 600 }}>Reopen</button>
        </div>
      </div>
    </div>
  )
}

export function OrderDrawer({ orderRef, onClose, onOrderUpdated }: { orderRef: string; onClose: () => void; onOrderUpdated: () => void }) {
  const router = useRouter()
  const [order, setOrder] = useState<Order | null>(null)
  const [loading, setLoading] = useState(true)
  const [modal, setModal] = useState<'refund' | 'void' | 'reopen' | 'note' | null>(null)
  // True while the Refund dialog was opened by the Cancel button (see RefundModal).
  const [refundAfterCancel, setRefundAfterCancel] = useState(false)
  const [confirm, setConfirm] = useState<{ msg: string; action: () => void } | null>(null)
  // Disco promo used on this order (from promo_code_uses), if any. Display-only.
  const [promo, setPromo] = useState<{ code: string; discountApplied: number; refundStatus: string } | null>(null)

  const loadOrder = useCallback(async () => {
    const res = await fetch(`/api/restaurant/orders/${orderRef}`)
    if (res.ok) setOrder(await res.json())
    setLoading(false)
  }, [orderRef])

  useEffect(() => { loadOrder() }, [loadOrder])

  // Disco promo lookup (separate from FM's native discount).
  useEffect(() => {
    let cancelled = false
    fetch(`/api/promo/order-promo?orderRef=${encodeURIComponent(orderRef)}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (!cancelled) setPromo(d || null) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [orderRef])

  // Returns whether the write actually landed. It used to ignore the response
  // entirely, so a 4xx/5xx looked identical to success — which matters now that
  // Cancel chains the Refund dialog off the result.
  async function updateStatus(status: string, opts: { deferCustomerEmail?: boolean } = {}): Promise<boolean> {
    let ok = false
    try {
      const res = await fetch(`/api/restaurant/orders/${orderRef}/status?orderStatus=${status}${opts.deferCustomerEmail ? '&deferCustomerEmail=1' : ''}`, { method: 'PUT' })
      ok = res.ok
      if (!ok) {
        const d = await res.json().catch(() => ({}))
        toast(d?.error || `Could not update the order (HTTP ${res.status}).`, { kind: 'error' })
      }
    } catch (e) {
      toast(`Could not update the order: ${e instanceof Error ? e.message : 'request failed'}`, { kind: 'error' })
    }
    onOrderUpdated()
    loadOrder()
    return ok
  }

  function handleStatusChange(status: string) {
    if (status === 'CANCELED' || status === 'VOIDED') {
      setConfirm({
        msg: 'Do you want to cancel? Order status will be changed and customer will be notified.',
        action: () => { void updateStatus(status) },
      })
    } else if (status === 'DUE') {
      // Reinstating a cancelled order. The copy says the customer is NOT
      // notified because the status route genuinely does not email on DUE —
      // sendOrderCancellationEmail is its only send and it is gated to
      // CANCELED/CANCELLED. No reinstatement email exists, and none was added.
      setConfirm({
        msg: 'Reinstate this order? It will move back to Due. The customer is not notified — tell them yourself if they need to know.',
        action: () => { void updateStatus(status) },
      })
    } else {
      void updateStatus(status)
    }
  }

  // Cancel button. Reuses the EXISTING cancel path exactly — the same confirm
  // copy and the same updateStatus('CANCELED') the Change Status dropdown used,
  // so the customer notification, the FM best-effort proxy and the
  // STATUS_CHANGED event row all still happen, unchanged.
  //
  // Then, and only if the cancel actually landed, the Refund dialog opens so the
  // money decision is made deliberately rather than assumed. Cancelling issues
  // no refund by itself (see the status route) — that separation is what makes
  // the dialog's "No Refund" a genuine no-op rather than an undo.
  function handleCancelOrder() {
    setConfirm({
      msg: 'Do you want to cancel? Order status will be changed and customer will be notified.',
      // The customer email waits for the dialog: Refund there sends ONE email
      // that states the refund; No Refund (or closing it) sends the plain one.
      action: async () => { if (await updateStatus('CANCELED', { deferCustomerEmail: true })) { setRefundAfterCancel(true); setModal('refund') } },
    })
  }

  // FM totals derivation (shared/order-details mappingOrderDetails lines 78-93)
  const totals = order ? deriveTotals(order) : null
  const customerFull = order ? `${order.firstName || ''} ${order.lastName || ''}`.trim() : ''
  const isTaxExempt = !!order && (order.taxExempt === true || !!order.taxExemptId)

  function printDrawer() {
    if (!orderRef) return
    // Unified order PDF — the SAME generator used by the confirmation page, both
    // confirmation emails, and the SMS link (/api/order/[ref]/pdf, gated by the
    // order's opaque UUID). The drawer already loads its order FROM disco_orders,
    // the same Neon source the PDF reads, so this always resolves. Opens inline so
    // the browser's PDF viewer handles print + download. (Replaced the old
    // PrintOrderDocument HTML-print path so there's one template to maintain.)
    const w = window.open(`/api/order/${orderRef}/pdf`, '_blank', 'noopener')
    if (!w) {
      toast('Pop-up blocked. Please allow pop-ups for this site so we can open the order PDF.', { kind: 'error' })
    }
  }

  return (
    <div style={{ position: 'fixed', top: 0, right: 0, bottom: 0, width: 'min(480px, 100vw)', maxWidth: '100vw', background: '#fff', zIndex: 200, boxShadow: '-4px 0 24px rgba(0,0,0,0.12)', display: 'flex', flexDirection: 'column', overflowY: 'auto', fontFamily: F }} className="order-drawer-root">
      {/* Header */}
      <div style={{ padding: '20px 24px', borderBottom: '1px solid #f0f0f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }} className="order-drawer-chrome">
        <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: DARK }}>Order Details</h2>
        <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#888', lineHeight: 1 }}>×</button>
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: '20px 24px' }} className="order-print-area">
        {loading && <div style={{ color: '#888', fontSize: 13 }}>Loading…</div>}
        {order && totals && (
          <>
            {/* FM-style print header */}
            <div style={{ marginBottom: 18 }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: DARK, lineHeight: 1.5 }}>
                Disco Cater Order #{order.orderNumber}{getOrderSourceBadge(order.sourceoforder || '')} ({fmt(totals.total)}) {fmtDate(order.orderDate)}
                {order.orderTime && <>, {order.orderTimeLabel || fmtTime(order.orderTime)}</>}
                {customerFull && <> for {customerFull}</>}
              </div>
              {order.moneyLocationNote && (
                <div style={{ fontSize: 12, color: '#5B6FE8', fontWeight: 600, marginTop: 4 }}>{order.moneyLocationNote}</div>
              )}
            </div>

            {isRecurringOrder(order) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#EEF0FF', color: '#5B6FE8', borderRadius: 8, padding: '8px 12px', marginBottom: 14, fontSize: 13, fontWeight: 600 }} className="order-drawer-chrome">
                🔄 Recurring order
              </div>
            )}

            <div style={{ background: '#F7F8FC', borderRadius: 8, padding: '8px 14px', marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} className="order-drawer-chrome">
              <span style={{ fontSize: 12, color: '#666' }}>Status</span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {(order.orderStatus === 'REFUNDED' || order.orderStatus === 'REFUND' || order.orderStatus === 'PARTIAL_REFUND' || (order.refund ?? 0) > 0) && (
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: '#E76F51', borderRadius: 6, padding: '2px 8px' }}>
                    {statusLabel(order)}{(order.refund ?? 0) > 0 ? ` · ${fmt(order.refund ?? 0)}` : ''}
                  </span>
                )}
                <span style={{ fontSize: 13, fontWeight: 600, color: DARK }}>{statusLabel(order)}</span>
              </span>
            </div>

            {/* Change Status dropdown removed — the bottom action buttons
                (Complete / Cancel / Refund) set the status instead.
                handleStatusChange is still the single status entry point they
                all call, so the confirm copy and the cancel path are unchanged. */}

            {/* ORDER DETAILS table — store info */}
            <SectionHeader>Order Details</SectionHeader>
            <DetailRow label="Date" value={fmtDate(order.orderDate)} />
            {/* The delivery window, as the confirmation email and the PDF show it
                (orderTimeLabel, set by GET /api/restaurant/orders/[ref]). Ready By
                below stays a single time: it is the kitchen deadline, as on the PDF. */}
            <DetailRow label="Time" value={order.orderTimeLabel || fmtTime(order.orderTime)} />
            {(order.refund ?? 0) > 0 && <DetailRow label="Refund Amount" value={`-${fmt(order.refund ?? 0)}`} valueColor="#E53935" />}
            {/* The restaurant bears the Stripe fee on a refund (lib/order/refund-stripe-fee.ts). */}
            {(order.refundStripeFee ?? 0) > 0 && <DetailRow label="Stripe fee on refund (from your payout)" value={`-${fmt(order.refundStripeFee ?? 0)}`} valueColor="#E53935" />}
            {(order.refundStripeFeePending ?? 0) > 0 && <DetailRow label="Stripe fee on refund (to be deducted)" value={`-${fmt(order.refundStripeFeePending ?? 0)}`} valueColor="#B26A00" />}
            {order.persons != null && <DetailRow label="Headcount" value={String(order.persons)} />}
            {order.orderCreatedDate && <DetailRow label="Order Placed" value={fmtCreatedAt(order.orderCreatedDate, order.restaurantTimezone || order.restaurant?.timezone)} />}
            {order.restaurant?.businessName && <DetailRow label="Store" value={order.restaurant.businessName} />}
            {order.restaurant?.address?.addressLine1 && <DetailRow label="Store address" value={[order.restaurant.address.addressLine1, order.restaurant.address.city, order.restaurant.address.state, order.restaurant.address.zipcode].filter(Boolean).join(', ')} />}
            {order.restaurant?.address?.phoneNumber && <DetailRow label="Store phone" value={order.restaurant.address.phoneNumber} />}
            {isTaxExempt && <DetailRow label="Tax Exempt ID" value={order.taxExemptId || '—'} />}
            {isTaxExempt && order.taxExemptState && <DetailRow label="Tax Exempt State" value={order.taxExemptState} />}

            {/* READY BY — kitchen-readiness deadline, not a fulfillment/arrival
                time. Same label for every fulfillment type (was "Delivery
                Pick-up Time" / "Pickup Time" — wrong on self-delivery, where
                nobody's picking anything up; matches lib/order/order-pdf.ts). */}
            <SectionHeader>Ready By</SectionHeader>
            {(() => {
              // Self-delivery AND third-party: order time minus 30. Pickup: no
              // offset — order time IS ready time. Shared computation with the
              // PDF generator and, now, the Expedite pickup time, so the
              // kitchen deadline shown here is the same value the courier is
              // told to collect at. See lib/order/fulfillment-time.ts.
              const ft = fulfillmentDateTime(order.deliveryType, order.orderDate, order.orderTime)
              return (
                <>
                  <DetailRow label="Date" value={fmtDate(ft?.date ?? order.orderDate)} />
                  <DetailRow label="Time" value={fmtTime(ft?.time ?? order.orderTime)} />
                </>
              )
            })()}
            <DetailRow label="Customer" value={customerFull || '—'} />
            {order.companyName && <DetailRow label="Company" value={order.companyName} />}
            {order.email && <DetailRow label="Email" value={order.email} />}
            {order.phoneNumber && <DetailRow label="Phone" value={order.phoneNumber} />}
            {order.orderType === 'DELIVERY' && order.deliveryAddress?.addressLine1 && (
              <DetailRow label="Address" value={formatDisplayAddress(order.deliveryAddress)} />
            )}
            {order.deliveryAddress?.deliveryInstructions && (
              <DetailRow label="Instructions" value={order.deliveryAddress.deliveryInstructions} />
            )}
            {/* Live courier tracking — present once the 3rd-party delivery dispatches. */}

            {/* Line items */}
            {((order.orderMealPackages?.length || 0) + (order.orderClassics?.length || 0)) > 0 && (
              <>
                <SectionHeader>Items</SectionHeader>
                <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
                  <thead>
                    <tr style={{ background: '#F7F8FC' }}>
                      <th style={{ ...lineColHead, width: 40 }}>Qty</th>
                      <th style={lineColHead}>Item</th>
                      <th style={{ ...lineColHead, textAlign: 'right', width: 70 }}>Price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...(order.orderMealPackages || []), ...(order.orderClassics || [])].map((it, i) => (
                      <LineItemRow key={i} item={it} />
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {/* Order Notes — between the items and totals (matches FM). */}
            {order.note && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: DARK, marginBottom: 4 }}>Order Notes:</div>
                <div style={{ fontSize: 13, color: '#444', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{order.note}</div>
              </div>
            )}

            {/* Totals breakdown — mirrors FM template lines 395-540 */}
            <div style={{ borderTop: '1px solid #eee', paddingTop: 12, marginTop: 8 }}>
              <TotalRow label="Subtotal" value={totals.subtotal} />
              {(order.serviceCharge ?? 0) > 0 && (
                <TotalRow
                  label={order.restaurant?.feeCategories?.[0]?.displayFeeCategoriesName || 'Service charge'}
                  value={order.serviceCharge ?? 0}
                />
              )}
              <TotalRow label={isTaxExempt ? 'Taxes (Tax Exempt)' : 'Taxes'} value={isTaxExempt ? 0 : totals.tax} />
              {(order.fee ?? order.fees ?? 0) > 0 && <TotalRow label="Fees" value={order.fee ?? order.fees ?? 0} />}
              {totals.delivery > 0 && <TotalRow label="Delivery Fee" value={totals.delivery} />}
              {totals.tips > 0 && <TotalRow label="Tip" value={totals.tips} />}
              {(order.discount ?? 0) > 0 && <TotalRow label="Discount" value={-(order.discount ?? 0)} color="#1D9E75" />}
              {/* Refunded: show what was charged, the refund (red), and the net.
                  Otherwise just the Total. The total reconciles with the lines. */}
              {(order.refund ?? 0) > 0 ? (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #eee' }}>
                  {/* An edit's refund is inside both the lowered total and the
                      refund, so it is added back here: Amount Charged is what
                      the card was charged, and Net Total counts it once
                      (#900000598: $832.14 − $158.36 = $673.78). */}
                  <TotalRow label="Amount Charged" value={totals.total + (order.editRefunded ?? 0)} />
                  <TotalRow label="Refund" value={-(order.refund ?? 0)} color="#E53935" />
                  <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid #eee' }}>
                    <TotalRow label="Net Total" value={totals.total + (order.editRefunded ?? 0) - (order.refund ?? 0)} strong />
                  </div>
                </div>
              ) : (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #eee' }}>
                  <TotalRow label="Total" value={totals.total} strong />
                </div>
              )}
              {/* Disco promo — display-only credit (FM total above is the full
                  amount the restaurant received). Gradient to distinguish from
                  FM's native Promo line. */}
              {promo && (() => {
                // Three states: completed (gradient), pending (neutral grey,
                // in-flight), failed (amber warning).
                const failed = promo.refundStatus === 'failed'
                const pending = promo.refundStatus === 'pending'
                const lineStyle: React.CSSProperties = failed ? { color: '#EFB84A' } : pending ? { color: '#999' } : GRADIENT_TEXT
                const prefix = failed ? '⚠ ' : pending ? '⏳ ' : ''
                const note = failed
                  ? 'Credit not yet applied — contact support'
                  : pending
                    ? 'Credit being processed'
                    : 'Applied as a card credit to the customer'
                const noteColor = failed ? '#EFB84A' : '#999'
                return (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, fontSize: 13, fontWeight: 700 }}>
                    <span style={lineStyle}>{prefix}Disco Promo ({promo.code})</span>
                    <span style={lineStyle}>−{fmt(promo.discountApplied)}</span>
                  </div>
                  <div style={{ fontSize: 11, color: noteColor, marginTop: 2 }}>{note}</div>
                </>
                )
              })()}
            </div>

            {/* Action Buttons — hidden when printing */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 18 }} className="order-drawer-chrome">
              {order.orderStatus === 'DUE' && (
                <button onClick={() => handleStatusChange('COMPLETED')}
                  style={{ padding: '8px 14px', background: '#22C55E', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                  Complete
                </button>
              )}
              {/* Edit — same eligibility as the row-level pencil; navigates to the
                  order edit page. */}
              {isEditEligible(order) && (
                <button onClick={() => router.push(`/restaurant/orders/${orderRef}/edit`)}
                  style={{ padding: '8px 14px', background: '#5B6FE8', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                  ✏️ Edit
                </button>
              )}
              {order.orderStatus === 'COMPLETED' && (
                <button onClick={() => setModal('reopen')}
                  style={{ padding: '8px 14px', background: BLUE, color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                  Reopen
                </button>
              )}
              {/* CANCELLING DOES NOT REFUND — say so, rather than leaving someone
                  to assume it did. Cancel and refund are two deliberate actions
                  (see the status route), so a cancelled order can sit with the
                  customer's money still taken. Shown only when a SUCCEEDED
                  PaymentIntent actually exists and something is still outstanding,
                  so it never appears on a cancellation that was never paid or one
                  that has already been refunded. */}
              {order.wasCharged && (order.maxAllowedRefundAmount ?? 0) > 0
                && ['CANCELED', 'CANCELLED', 'VOID', 'VOIDED'].includes(order.orderStatus) && (
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                  background: '#FEF3C7', border: '1px solid #FCD34D', borderRadius: 8,
                  padding: '8px 12px', fontSize: 12.5, color: '#92400E', fontFamily: F,
                }}>
                  <span aria-hidden style={{ fontSize: 14 }}>⚠</span>
                  <span>
                    <strong>The customer has still been charged {fmt(order.maxAllowedRefundAmount ?? 0)}.</strong>{' '}
                    {order.orderStatus === 'VOID' || order.orderStatus === 'VOIDED'
                      ? 'Voiding records that the food was prepared but not collected — it does not return the money. Use Refund if it should go back.'
                      : 'Cancelling an order does not refund it. Use Refund to return the money.'}
                  </span>
                </div>
              )}
              {(order.maxAllowedRefundAmount ?? 0) > 0 && order.orderStatus !== 'REOPEN' && (
                <button onClick={() => setModal('refund')}
                  style={{ padding: '8px 14px', background: '#E53935', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                  Refund
                </button>
              )}
              {/* Cancel and Due SWAP — never both. Cancel stays ungated on
                  TERMINAL and on whether a charge exists; it is gated only on
                  the order not ALREADY being cancelled. Pink rather than
                  Refund's red: destructive, visibly not the same action as
                  moving money. A cancelled order showing Cancel would re-apply
                  the status it already has, and an order that is not cancelled
                  has nothing to reinstate. */}
              {!CANCELLED_STATUSES.has(order.orderStatus) && (
                <button onClick={handleCancelOrder}
                  style={{ padding: '8px 14px', background: '#F0468A', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                  Cancel
                </button>
              )}
              {/* Due — reinstate. Routed through handleStatusChange, the same
                  single status entry point every other button uses, so it gets
                  the confirm and the PUT .../status write with no separate
                  route. Purple: restorative, matching Reopen (the other
                  move-back-to-Due action) and distinct from Cancel's pink and
                  Refund's red. Deliberately NOT gated on whether a refund
                  exists — a cancelled-and-refunded order may be reinstated like
                  any other (product decision, 2026-09-11). */}
              {CANCELLED_STATUSES.has(order.orderStatus) && (
                <button onClick={() => handleStatusChange('DUE')}
                  style={{ padding: '8px 14px', background: BLUE, color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                  Due
                </button>
              )}
              {/* Void BUTTON removed from the panel. The functionality is
                  deliberately left in place — VoidModal below, the PUT
                  .../void route, and isPastPickup are all untouched — so this
                  is a hidden control, not a deleted feature. */}
              <button onClick={() => setModal('note')}
                style={{ padding: '8px 14px', background: '#F59E0B', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                Add notes
              </button>
              <button onClick={printDrawer}
                style={{ padding: '8px 14px', background: '#fff', color: DARK, border: '1px solid #ddd', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>
                Print
              </button>
            </div>
          </>
        )}
      </div>

      {modal === 'refund' && order && <RefundModal order={order} orderRef={orderRef} afterCancel={refundAfterCancel} onClose={() => { setModal(null); setRefundAfterCancel(false) }} onSaved={() => { onOrderUpdated(); loadOrder() }} />}
      {modal === 'void' && order && <VoidModal orderRef={orderRef} onClose={() => setModal(null)} onSaved={() => { onOrderUpdated(); loadOrder() }} />}
      {modal === 'reopen' && order && <ReopenModal order={order} orderRef={orderRef} onClose={() => setModal(null)} onSaved={() => { onOrderUpdated(); loadOrder() }} />}
      {modal === 'note' && order && <NoteModal order={order} orderRef={orderRef} onClose={() => setModal(null)} onSaved={() => { onOrderUpdated(); loadOrder() }} />}
      {confirm && <ConfirmDialog message={confirm.msg} onConfirm={() => { confirm.action(); setConfirm(null) }} onCancel={() => setConfirm(null)} />}
    </div>
  )
}

// Item totals include the value of each line's modifiers (the shared rule:
// (base + Σ modifier.price × modifier.count) × quantity). The Modifiers table
// therefore BREAKS DOWN revenue already counted in Items — adding the two would
// double-count. One sentence, shared by the tab, the CSV and the PDF so the
// three can't drift.
const MODIFIER_NOTE = 'Already included in the item totals above — this is a breakdown of that revenue, not an addition to it.'

// ─── Order Counts Tab ─────────────────────────────────────────────────────────

function OrderCountsTab() {
  const today = new Date().toISOString().split('T')[0]
  const plus6 = new Date(Date.now() + 6 * 86400000).toISOString().split('T')[0]
  const [fromDate, setFromDate] = useState(today)
  const [toDate, setToDate] = useState(plus6)
  const [data, setData] = useState<{ mealPackages: SalesStatItem[]; addOns: SalesStatItem[]; itemsTotal: number; modifiersIncluded: number } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    if (!fromDate || !toDate) return
    setLoading(true); setError('')
    const params = new URLSearchParams({ fromDate, toDate })
    COUNTS_STATUSES.forEach(s => params.append('orderStatuses', s))
    try {
      const res = await fetch(`/api/restaurant/orders/sale-stats?${params}`)
      if (res.ok) {
        const d = await res.json()
        setData({
          mealPackages: d?.mealPackages || [], addOns: d?.addOns || [],
          itemsTotal: Number(d?.itemsTotal) || 0, modifiersIncluded: Number(d?.modifiersIncluded) || 0,
        })
      } else {
        const d = await res.json().catch(() => null)
        setError(d?.error || `Failed to load (HTTP ${res.status})`)
        setData({ mealPackages: [], addOns: [], itemsTotal: 0, modifiersIncluded: 0 })
      }
    } catch {
      setError('Unable to reach server')
      setData({ mealPackages: [], addOns: [], itemsTotal: 0, modifiersIncluded: 0 })
    }
    setLoading(false)
  }, [fromDate, toDate])

  // Fire once on mount with the today→+6 default; afterwards only the
  // Generate Report button (or tab re-mount) triggers a fetch.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [])

  const hasData = !!(data && (data.mealPackages.length || data.addOns.length))
  const num = (n: number | undefined) => (typeof n === 'number' ? n.toFixed(2) : '')

  // CSV: one file, Items section then Modifiers section. Raw numeric values
  // (no $/commas) so the file opens cleanly in any spreadsheet app.
  const exportCsv = () => {
    if (!data) return
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const lines: string[] = []
    lines.push(`Disco Cater Order Counts,${fromDate} to ${toDate}`)
    lines.push('')
    lines.push('Items')
    lines.push(['Item', 'Count', 'Price', 'Total'].join(','))
    data.mealPackages.forEach(it => lines.push([q(it.mealPackageName || it.addOnName || ''), it.count, num(it.price), num(it.total)].join(',')))
    lines.push(['Items Total', '', '', num(data.itemsTotal)].join(','))
    lines.push('')
    lines.push('Modifiers')
    lines.push(q(MODIFIER_NOTE))
    lines.push(['Modifier', 'Item', 'Count', 'Price', 'Total'].join(','))
    data.addOns.forEach(it => lines.push([q(it.addOnName || ''), q(it.mealPackageName || ''), it.count, num(it.price), num(it.total)].join(',')))
    lines.push(['Included in Items Total', '', '', '', num(data.modifiersIncluded)].join(','))
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = `order-counts_${fromDate}_${toDate}.csv`
    document.body.appendChild(a); a.click(); a.remove()
    URL.revokeObjectURL(url)
  }

  // PDF: print-optimized HTML in a new window, then trigger the browser's
  // print dialog (Save as PDF). Mirrors the print pattern used for orders.
  const exportPdf = () => {
    if (!data) return
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!))
    const money = (n: number | undefined) => (typeof n === 'number' ? `$${n.toFixed(2)}` : '—')
    const itemRows = data.mealPackages.map(it => `<tr><td>${esc(it.mealPackageName || it.addOnName || '—')}</td><td class="r">${it.count}</td><td class="r">${money(it.price)}</td><td class="r">${money(it.total)}</td></tr>`).join('')
    const modRows = data.addOns.map(it => `<tr><td>${esc(it.addOnName || '—')}</td><td>${esc(it.mealPackageName || '—')}</td><td class="r">${it.count}</td><td class="r">${money(it.price)}</td><td class="r">${money(it.total)}</td></tr>`).join('')
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Order Counts ${esc(fromDate)} – ${esc(toDate)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1A1028; margin: 32px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: #888; font-size: 13px; margin: 0 0 24px; }
  h2 { font-size: 15px; margin: 24px 0 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; text-transform: uppercase; font-size: 11px; color: #888; padding: 8px 10px; border-bottom: 2px solid #eee; }
  td { padding: 8px 10px; border-bottom: 1px solid #f0f0f0; }
  .r { text-align: right; }
  .tot { font-weight: 700; border-top: 2px solid #eee; }
  .note { color: #6B6EF9; font-size: 12px; margin: 0 0 10px; }
  @media print { body { margin: 0; } }
</style></head><body>
  <h1>Disco Cater — Order Counts</h1>
  <p class="sub">${esc(fromDate)} to ${esc(toDate)}</p>
  <h2>Items</h2>
  <table><thead><tr><th>Item</th><th class="r">Count</th><th class="r">Price</th><th class="r">Total</th></tr></thead><tbody>${itemRows || '<tr><td colspan="4" style="text-align:center;color:#aaa">No items</td></tr>'}</tbody>
  <tfoot><tr><td class="tot">Items Total</td><td></td><td></td><td class="r tot">${money(data.itemsTotal)}</td></tr></tfoot></table>
  <h2>Modifiers</h2>
  <p class="note">${esc(MODIFIER_NOTE)}</p>
  <table><thead><tr><th>Modifier</th><th>Item</th><th class="r">Count</th><th class="r">Price</th><th class="r">Total</th></tr></thead><tbody>${modRows || '<tr><td colspan="5" style="text-align:center;color:#aaa">No modifiers</td></tr>'}</tbody>
  <tfoot><tr><td class="tot">Included in Items Total</td><td></td><td></td><td></td><td class="r tot">${money(data.modifiersIncluded)}</td></tr></tfoot></table>
  <script>window.onload = function(){ window.print() }<\/script>
</body></html>`
    const w = window.open('', '_blank', 'width=900,height=700')
    if (!w) return
    w.document.write(html)
    w.document.close()
  }

  const colHead = { fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase' as const, padding: '10px 14px', textAlign: 'left' as const }
  const cell = { padding: '10px 14px', fontSize: 13, color: DARK, borderTop: '1px solid #f0f0f0' }
  const exportBtn: React.CSSProperties = { border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '7px 14px', fontSize: 13, fontWeight: 600, fontFamily: F, color: DARK, background: '#fff', cursor: 'pointer' }

  return (
    <div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 20, flexWrap: 'wrap' }}>
        <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} disabled={loading}
          style={{ border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '7px 10px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none', opacity: loading ? 0.6 : 1 }} />
        <span style={{ color: '#aaa' }}>–</span>
        <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} disabled={loading}
          style={{ border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '7px 10px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none', opacity: loading ? 0.6 : 1 }} />
        <GenerateReportButton onClick={load} loading={loading} />
        <button onClick={exportCsv} disabled={!hasData || loading} style={{ ...exportBtn, opacity: !hasData || loading ? 0.5 : 1, cursor: !hasData || loading ? 'default' : 'pointer' }}>Export CSV</button>
        <button onClick={exportPdf} disabled={!hasData || loading} style={{ ...exportBtn, opacity: !hasData || loading ? 0.5 : 1, cursor: !hasData || loading ? 'default' : 'pointer' }}>Export PDF</button>
      </div>

      {error && <div style={{ background: '#fff3f3', color: '#c00', padding: 12, borderRadius: 8, marginBottom: 12, fontSize: 13 }}>{error}</div>}

      <h3 style={{ fontSize: 14, fontWeight: 700, color: DARK, margin: '0 0 12px' }}>Items</h3>
      <div className="dc-xscroll" style={{ background: '#fff', borderRadius: 12, border: '1px solid #eee', marginBottom: 24, overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr style={{ background: '#F7F8FC' }}>
            <th style={colHead}>Items</th>
            <th style={{ ...colHead, textAlign: 'right' }}>Count</th>
            <th style={{ ...colHead, textAlign: 'right' }}>Price</th>
            <th style={{ ...colHead, textAlign: 'right' }}>Total ($)</th>
          </tr></thead>
          <tbody>
            {data?.mealPackages?.map((item, i) => (
              <tr key={i}>
                <td style={cell}>{item.mealPackageName || item.addOnName || '—'}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{item.count}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{fmt(item.price)}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{fmt(item.total)}</td>
              </tr>
            ))}
            {!loading && !data?.mealPackages?.length && (
              <tr><td colSpan={4} style={{ ...cell, color: '#aaa', textAlign: 'center' }}>No completed or due orders in this date range.</td></tr>
            )}
          </tbody>
          {!!data?.mealPackages?.length && (
            <tfoot><tr style={{ background: '#F7F8FC' }}>
              <td style={{ ...cell, fontWeight: 700 }}>Items Total</td>
              <td style={cell} /><td style={cell} />
              <td style={{ ...cell, textAlign: 'right', fontWeight: 700 }}>{fmt(data.itemsTotal)}</td>
            </tr></tfoot>
          )}
        </table>
      </div>

      <h3 style={{ fontSize: 14, fontWeight: 700, color: DARK, margin: '0 0 4px' }}>Modifiers</h3>
      <p style={{ fontSize: 12, color: '#6B6EF9', margin: '0 0 12px' }}>{MODIFIER_NOTE}</p>
      <div className="dc-xscroll" style={{ background: '#fff', borderRadius: 12, border: '1px solid #eee', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr style={{ background: '#F7F8FC' }}>
            <th style={colHead}>Modifier</th>
            <th style={colHead}>Items</th>
            <th style={{ ...colHead, textAlign: 'right' }}>Count</th>
            <th style={{ ...colHead, textAlign: 'right' }}>Price</th>
            <th style={{ ...colHead, textAlign: 'right' }}>Total ($)</th>
          </tr></thead>
          <tbody>
            {data?.addOns?.map((item, i) => (
              <tr key={i}>
                <td style={cell}>{item.addOnName || '—'}</td>
                <td style={cell}>{item.mealPackageName || '—'}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{item.count}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{fmt(item.price)}</td>
                <td style={{ ...cell, textAlign: 'right' }}>{fmt(item.total)}</td>
              </tr>
            ))}
            {!loading && !data?.addOns?.length && (
              <tr><td colSpan={5} style={{ ...cell, color: '#aaa', textAlign: 'center' }}>No modifiers in this date range.</td></tr>
            )}
          </tbody>
          {!!data?.addOns?.length && (
            <tfoot><tr style={{ background: '#F7F8FC' }}>
              <td style={{ ...cell, fontWeight: 700 }}>Included in Items Total</td>
              <td style={cell} /><td style={cell} /><td style={cell} />
              <td style={{ ...cell, textAlign: 'right', fontWeight: 700 }}>{fmt(data.modifiersIncluded)}</td>
            </tr></tfoot>
          )}
        </table>
      </div>
    </div>
  )
}

// ─── Main Orders Page ─────────────────────────────────────────────────────────

function OrdersContent() {
  // Live "currently selected" location — used ONLY to detect a switch and
  // trigger a reset/refetch below. Never read at save time (that would
  // reintroduce the stale-intent bug the write-scope fix closes); the write
  // uses `restaurantRef`, captured from this page's own load fetch.
  const { ref: selectedRestaurantRef } = useSelectedRestaurant()
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()

  // Guard: multi-location SAs who never picked a restaurant get an empty
  // /api/orders response from FM because no current restaurant is set.
  // Read role + selection from localStorage (the only places the layout
  // already syncs them) and show a friendly prompt instead of the
  // "No orders found" empty state which looks broken.
  // Track 1: SA with no location picked now shows orders AGGREGATED
  // across all their locations (the proxy routes to /api/system-admin/
  // orders), not a "pick a location" prompt. `aggregating` drives the
  // Restaurant column + the info banner.
  const [aggregating, setAggregating] = useState(false)
  // The refs the current list was actually built from, straight from the API.
  const [scopeRefs, setScopeRefs] = useState<string[]>([])
  // Whether the scoped restaurant exists in disco_restaurant_cache (from the
  // orders API). Defaults true so a brand-new ADMIN sees the friendly empty state
  // immediately rather than a flash of "No orders found".
  const [restaurantExists, setRestaurantExists] = useState(true)
  // A real error state for the orders list. Without this, a failing API silently
  // left the list empty and rendered the misleading "No orders yet" — which is how
  // a platform-wide orders outage went unnoticed for a day.
  const [loadError, setLoadError] = useState('')
  // User role drives the edit-history icon rule: ADMIN / SYSTEM_ADMIN only see it
  // on orders that actually have edits; SUPER_ADMIN is unaffected (always shown).
  const [role, setRole] = useState('')
  useEffect(() => {
    try {
      const raw = localStorage.getItem('restaurant_user')
      const r = raw ? (JSON.parse(raw).role || '') : ''
      setRole(r)
      // NOTE: `aggregating` is NOT seeded from localStorage any more. The orders
      // response carries the scope it was actually built from (see the fetch
      // below) — the only source that cannot drift from the rows on screen.
    } catch {}
  }, [])

  // restaurant_reference for the write-scope check on Mark All Complete. The
  // orders-list GET doesn't carry this field, so it's captured once on mount from
  // a lightweight disco-profile fetch — NOT the live selected-restaurant context —
  // so a mid-session restaurant switch can't silently retarget the bulk-complete
  // write to a different restaurant than the list currently on screen.
  const [restaurantRef, setRestaurantRef] = useState<string | null>(null)
  const loadRestaurantRef = useCallback(() => {
    let cancelled = false
    fetch('/api/restaurant/disco-profile')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (!cancelled && d?.restaurant_reference) setRestaurantRef(d.restaurant_reference) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])
  useEffect(() => loadRestaurantRef(), [loadRestaurantRef])

  // After a successful order edit the edit page redirects here with
  // ?editSuccess=true&orderNumber=XXXXX&editOutcome=success|invoiced. Capture it
  // into a dismissible banner, then strip the params from the URL (preserving any
  // others, e.g. tab) so a refresh doesn't re-show it.
  const [editSuccessBanner, setEditSuccessBanner] = useState<string | null>(null)
  const [editOutcome, setEditOutcome] = useState<string>('success')
  useEffect(() => {
    if (searchParams.get('editSuccess') !== 'true') return
    setEditSuccessBanner(searchParams.get('orderNumber') || '')
    setEditOutcome(searchParams.get('editOutcome') || 'success')
    const p = new URLSearchParams(searchParams.toString())
    p.delete('editSuccess')
    p.delete('orderNumber')
    p.delete('editOutcome')
    const qs = p.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const tab = (searchParams.get('tab') || 'active') as 'active' | 'history' | 'counts' | 'calendar'
  const [orders, setOrders] = useState<Order[]>([])
  // orderReference → number of disco_order_edits rows (drives the edit-history icon).
  const [editCounts, setEditCounts] = useState<Record<string, number>>({})
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [size] = useState(25)
  const [search, setSearch] = useState('')
  // Input vs applied: the date inputs are unbound from the fetch effect
  // so typing/selecting doesn't trigger partial fetches. Clicking
  // "Apply Filters" commits the inputs into applied state, which the
  // fetch effect watches.
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [appliedFrom, setAppliedFrom] = useState('')
  const [appliedTo, setAppliedTo] = useState('')
  // Client-side recurring filter over the loaded page of orders.
  const [recurringFilter, setRecurringFilter] = useState<'all' | 'recurring' | 'onetime'>('all')
  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [loading, setLoading] = useState(false)
  // Silent auto-refresh: backgroundRefreshing never drives the skeleton. When a
  // background poll surfaces genuinely new orders, we stash them in `pending` and
  // show a subtle pill instead of disrupting the list; status/total-only changes
  // apply silently in place.
  const [backgroundRefreshing, setBackgroundRefreshing] = useState(false)
  const [pending, setPending] = useState<{ content: Order[]; total: number } | null>(null)
  const [sortField, setSortField] = useState('order_date')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [drawerRef, setDrawerRef] = useState<string | null>(null)
  const [historyRef, setHistoryRef] = useState<string | null>(null)
  const [historyTz, setHistoryTz] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ msg: string; action: () => void } | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // Mirrors `orders` so loadOrders can diff against the current list without
  // taking `orders` as a dependency (which would re-fire the load effect).
  const ordersRef = useRef<Order[]>([])
  useEffect(() => { ordersRef.current = orders }, [orders])

  // Refund statuses are requested in BOTH tabs and split by date below: an
  // upcoming refunded order belongs in Active, a past one in History, and the
  // server filter alone cannot tell them apart.
  const statuses = tab === 'active' ? ACTIVE_TAB_STATUSES : HISTORY_STATUSES

  function setTab(t: string) {
    const p = new URLSearchParams(searchParams.toString())
    p.set('tab', t)
    router.replace(`${pathname}?${p}`)
    setPage(0)
    setSearch('')
    setFromDate(''); setToDate('')
    setAppliedFrom(''); setAppliedTo('')
  }

  function applyDateFilters() {
    setPage(0)
    setAppliedFrom(fromDate)
    setAppliedTo(toDate)
    // useEffect re-fires loadOrders with the new applied values
  }

  function clearFilters() {
    setSearch('')
    setFromDate(''); setToDate('')
    setAppliedFrom(''); setAppliedTo('')
  }

  const loadOrders = useCallback(async (resetPage?: boolean, background?: boolean) => {
    // Counts and Calendar each fetch their own data — don't also run the table's
    // list query behind them.
    if (tab === 'counts' || tab === 'calendar') return
    // Skeleton ONLY on the very first load (nothing on screen yet). A background
    // auto-refresh never touches `loading`, so the list never flashes.
    if (background) setBackgroundRefreshing(true)
    else if (ordersRef.current.length === 0) setLoading(true)
    const p = new URLSearchParams()
    const currentPage = resetPage ? 0 : page
    p.set('page', String(currentPage))
    p.set('size', String(size))
    statuses.forEach(s => p.append('orderStatuses', s))
    p.append('sort', `${sortField},${sortDir}`)
    if (sortField === 'order_date') p.append('sort', `order_time,${sortDir}`)
    if (sortField === 'first_name') p.append('sort', `last_name,${sortDir}`)
    if (search) p.set('search', search)
    if (appliedFrom) p.set('fromDate', appliedFrom)
    if (appliedTo) p.set('toDate', appliedTo)
    try {
      const res = await fetch(`/api/restaurant/orders?${p}`)
      if (!res.ok) {
        // Surface a REAL error instead of silently leaving the list empty (which
        // renders as the misleading "No orders yet"). A background refresh must not
        // wipe the orders already on screen.
        console.error('[orders] list fetch failed:', res.status)
        if (!background) { setOrders([]); setTotal(0); setPending(null) }
        setLoadError(`Couldn’t load orders (server error ${res.status}). Please retry.`)
        return
      }
      setLoadError('')
      const d = await res.json()
      const next: Order[] = d.content || []
      const nextTotal: number = d.totalElements || 0
      // Whether this restaurant exists in the cache — drives the friendly
      // "No orders yet" empty state vs the generic "No orders found".
      if (typeof d.restaurantExists === 'boolean') setRestaurantExists(d.restaurantExists)
      // THE BANNER FOLLOWS THE DATA. `scope` describes the very rows in `content`,
      // so the two cannot disagree. This used to be derived from localStorage while
      // the API scoped from the cookie — evict one and the page claimed to show all
      // locations while showing one.
      if (d.scope && typeof d.scope.mode === 'string') {
        setAggregating(d.scope.mode === 'aggregate')
        setScopeRefs(Array.isArray(d.scope.refs) ? d.scope.refs : [])
      }
      if (background) {
        // Genuinely new orders = order numbers not already on screen.
        const currentNums = new Set(ordersRef.current.map(o => o.orderNumber))
        const hasNew = next.some(o => !currentNums.has(o.orderNumber))
        if (hasNew) {
          // Don't disrupt — stash and let the user opt in via the pill.
          setPending({ content: next, total: nextTotal })
        } else {
          // No new orders → apply status/total changes silently in place.
          setOrders(next)
          setTotal(nextTotal)
          setPending(null)
        }
      } else {
        // Foreground (initial / tab / sort / search / page) → apply immediately.
        setOrders(next)
        setTotal(nextTotal)
        setPending(null)
      }
    } catch (e) {
      console.error('[orders] list fetch threw:', e instanceof Error ? e.message : e)
      setLoadError('Couldn’t load orders — a network or server error occurred. Please retry.')
    } finally {
      if (background) setBackgroundRefreshing(false)
      else setLoading(false)
    }
  }, [tab, page, size, statuses, sortField, sortDir, search, appliedFrom, appliedTo])

  // Load whenever any dependency in loadOrders changes (tab, page, sort, search, dates)
  useEffect(() => {
    loadOrders()
  }, [loadOrders])

  // Reset when the SA switches to a different location so this page never
  // keeps showing stale orders (or a stale restaurantRef for Mark All
  // Complete) for the location it was originally loaded for.
  const mountedSelectionRef = useRef(false)
  useEffect(() => {
    if (!mountedSelectionRef.current) { mountedSelectionRef.current = true; return }
    loadRestaurantRef()
    setPage(0)
    loadOrders(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRestaurantRef])

  // Fetch the edit-history count for the loaded page of orders so the table only
  // shows the edit-history icon on orders that actually have edits. Best-effort.
  useEffect(() => {
    const refs = orders.map(o => o.orderReference).filter(Boolean)
    if (!refs.length) { setEditCounts({}); return }
    let cancelled = false
    fetch('/api/restaurant/orders/edit-counts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderRefs: refs }),
    })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled && d?.counts) setEditCounts(d.counts) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [orders])

  // Polling for active tab — SILENT background refresh (same 60s cadence).
  useEffect(() => {
    if (tab !== 'active') return
    const id = setInterval(() => loadOrders(false, true), 60000)
    return () => clearInterval(id)
  }, [loadOrders, tab])

  // Apply a stashed background result (the "new orders" pill click).
  function applyPending() {
    if (!pending) return
    setOrders(pending.content)
    setTotal(pending.total)
    setPending(null)
  }
  // How many of the stashed orders are genuinely new vs what's on screen.
  const newCount = pending
    ? pending.content.filter(o => !orders.some(c => c.orderNumber === o.orderNumber)).length
    : 0

  async function openOrder(order: Order) {
    if (!order.orderSeenByAdmin) {
      await fetch(`/api/restaurant/orders/${order.orderReference}/seen`, { method: 'PUT' })
      setOrders(prev => prev.map(o => o.orderReference === order.orderReference ? { ...o, orderSeenByAdmin: true } : o))
    }
    setDrawerRef(order.orderReference)
  }

  // Export Orders: the same query the table just ran (tab statuses, sort, search, dates) plus the two filters
  // the table applies in the browser, so the file holds exactly the orders on screen.
  async function exportOrders(format: string) {
    setExporting(true)
    try {
      const p = new URLSearchParams({ format, tab, recurring: recurringFilter })
      statuses.forEach(s => p.append('orderStatuses', s))
      p.append('sort', `${sortField},${sortDir}`)
      if (sortField === 'order_date') p.append('sort', `order_time,${sortDir}`)
      if (sortField === 'first_name') p.append('sort', `last_name,${sortDir}`)
      if (search) p.set('search', search)
      if (appliedFrom) p.set('fromDate', appliedFrom)
      if (appliedTo) p.set('toDate', appliedTo)
      const res = await fetch(`/api/restaurant/orders/export?${p}`)
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        toast(d?.error || `Could not export the orders (HTTP ${res.status}).`, { kind: 'error' })
        return
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'Orders'
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url; a.download = name
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      setExportOpen(false)
    } catch (e) {
      toast(`Could not export the orders: ${e instanceof Error ? e.message : 'request failed'}`, { kind: 'error' })
    } finally {
      setExporting(false)
    }
  }

  async function handleMarkAllComplete() {
    setConfirm({
      msg: 'Mark all active orders as complete? This will complete all DUE/PAID orders.',
      action: async () => {
        const params = new URLSearchParams()
        if (appliedFrom) params.set('fromDate', appliedFrom)
        if (appliedTo) params.set('toDate', appliedTo)
        if (restaurantRef) params.set('restaurant_reference', restaurantRef)
        const res = await fetch(`/api/restaurant/orders/set-completed?${params}`, { method: 'PUT' })
        if (!res.ok) {
          const d = await res.json().catch(() => null)
          // Surface the write-scope gate's real message instead of a silent/
          // generic failure, and reload so this page re-points at whatever
          // restaurant is actually selected now.
          toast(d?.error || 'Failed to mark orders complete. Please try again.', { kind: 'error' })
          if (res.status === 400 || res.status === 403 || res.status === 409) { loadRestaurantRef(); loadOrders() }
          return
        }
        loadOrders()
      },
    })
  }

  function handleSort(field: string) {
    if (sortField === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortField(field); setSortDir('desc') }
  }

  const totalPages = Math.ceil(total / size)
  const colHead = (field: string, label: string) => (
    <th
      onClick={() => handleSort(field)}
      style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', textAlign: 'left', cursor: 'pointer', whiteSpace: 'nowrap', background: '#F7F8FC' }}
    >
      {label} {sortField === field ? (sortDir === 'asc' ? '↑' : '↓') : ''}
    </th>
  )

  // Recurring filter is applied client-side over the currently-loaded page.
  // THE DATE SPLIT. The Active tab now requests refund statuses too, so a
  // refunded order that has already happened must be filtered back out here, and
  // the History tab must drop the ones that have not happened yet — otherwise an
  // upcoming refunded order would appear in both.
  const tabFiltered = orders.filter(o => {
    if (!REFUND_STATUSES.has(String(o.orderStatus ?? ''))) return true
    return tab === 'active' ? isUpcomingRefunded(o) : !isUpcomingRefunded(o)
  })
  const displayedOrders = recurringFilter === 'all'
    ? tabFiltered
    : tabFiltered.filter(o => recurringFilter === 'recurring' ? isRecurringOrder(o) : !isRecurringOrder(o))

  return (
    <div style={{ padding: '28px 32px', fontFamily: F }}>
      {editSuccessBanner !== null && (() => {
        const tag = editSuccessBanner ? `Order #${editSuccessBanner}` : 'Order'
        const message = editOutcome === 'invoiced'
          ? `${tag} has been updated. The customer has been sent an invoice for the difference.`
          : `${tag} has been updated successfully.`
        return (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 16px', marginBottom: 16, background: '#ECFDF3', border: '1px solid #ABEFC6', borderRadius: 8 }}>
            <span style={{ fontSize: 13, color: '#067647', fontWeight: 600 }}>{message}</span>
            <button onClick={() => setEditSuccessBanner(null)} aria-label="Dismiss"
              style={{ background: 'none', border: 'none', color: '#067647', fontSize: 18, cursor: 'pointer', lineHeight: 1, padding: 4 }}>×</button>
          </div>
        )
      })()}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '0 0 20px', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <h1 style={{ fontSize: 22, fontWeight: 700, color: DARK, margin: 0 }}>Orders</h1>
          {/* Silent background-refresh hint — header only, never shifts the list. */}
          {backgroundRefreshing && <span style={{ fontSize: 12, color: '#aaa', fontWeight: 500 }}>Updating…</span>}
        </div>
        <button onClick={() => router.push('/restaurant/orders/create')}
          style={{ padding: '9px 18px', background: BLUE, color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F, boxShadow: '0 2px 8px rgba(91,111,232,0.25)', whiteSpace: 'nowrap' }}>
          + Create Order
        </button>
      </div>

      {/* Tabs */}
      <div className="dc-tab-row" style={{ display: 'flex', gap: 0, borderBottom: '1px solid #e8e8e8', marginBottom: 20 }}>
        {[['active', 'Active'], ['history', 'Order History'], ['counts', 'Order Counts'], ['calendar', 'Calendar']].map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)}
            style={{
              padding: '10px 20px', background: 'none', border: 'none', borderBottom: tab === key ? `2px solid ${BLUE}` : '2px solid transparent',
              color: tab === key ? BLUE : '#888', fontWeight: tab === key ? 700 : 400,
              fontSize: 14, cursor: 'pointer', fontFamily: F, marginBottom: -1,
            }}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'counts' ? (
        <OrderCountsTab />
      ) : tab === 'calendar' ? (
        // Upcoming-orders calendar. It scopes itself through /api/restaurant/orders
        // (same access resolution, same role gating) and reads that response's
        // `scope` rather than localStorage, so it can never disagree with the
        // Orders tab about which locations are in view. Clicking an order opens
        // the SAME OrderDrawer the table uses — there is no second detail view.
        <OrdersCalendar onOpenOrder={ref => setDrawerRef(ref)} />
      ) : (
        <>
          {/* Track 1 — aggregated-locations banner for SYSTEM_ADMIN with
              no location picked. The Restaurant column below shows which
              location each order belongs to; picking a location (from the
              dashboard dropdown) scopes down to one. */}
          {aggregating && (
            <div style={{ background: 'rgba(107,110,249,0.06)', border: '1px solid rgba(107,110,249,0.18)', borderRadius: 10, padding: '10px 14px', marginBottom: 14, fontSize: 12.5, color: '#555', display: 'flex', alignItems: 'center', gap: 8 }}>
              <span aria-hidden>📍</span>
              <span>Showing orders across <strong style={{ color: DARK }}>all your locations</strong>. Pick a location from the Reporting dropdown to scope to one.</span>
            </div>
          )}

          {/* Filter Bar */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
            <input
              type="text" placeholder="Search orders…" value={search} onChange={e => setSearch(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && loadOrders(true)}
              style={{ border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '8px 12px', fontSize: 13, fontFamily: F, outline: 'none', minWidth: 200 }}
            />
            <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} disabled={loading}
              style={{ border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '8px 10px', fontSize: 13, fontFamily: F, outline: 'none', opacity: loading ? 0.6 : 1 }} />
            <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} disabled={loading}
              style={{ border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '8px 10px', fontSize: 13, fontFamily: F, outline: 'none', opacity: loading ? 0.6 : 1 }} />
            <select value={recurringFilter} onChange={e => setRecurringFilter(e.target.value as 'all' | 'recurring' | 'onetime')} disabled={loading}
              title="Filter by recurring"
              style={{ border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '8px 10px', fontSize: 13, fontFamily: F, outline: 'none', background: '#fff', color: DARK, cursor: 'pointer', opacity: loading ? 0.6 : 1 }}>
              <option value="all">All orders</option>
              <option value="recurring">Recurring only</option>
              <option value="onetime">One-time only</option>
            </select>
            <GenerateReportButton onClick={applyDateFilters} loading={loading} label="Apply Filters" loadingLabel="Loading…" />
            {(search || fromDate || toDate || appliedFrom || appliedTo) && !loading && (
              <button onClick={clearFilters}
                style={{ padding: '8px 12px', border: '1px solid #ddd', borderRadius: 8, background: '#fff', fontSize: 12, cursor: 'pointer', fontFamily: F }}>
                Clear
              </button>
            )}
            {tab === 'active' && (
              <button onClick={handleMarkAllComplete}
                style={{ padding: '8px 14px', background: '#22C55E', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F, marginLeft: 'auto' }}>
                Mark all complete
              </button>
            )}
            <button onClick={() => setExportOpen(true)} disabled={exporting}
              style={{ padding: '8px 14px', background: BLUE, color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F, marginLeft: tab === 'active' ? 0 : 'auto' }}>
              Export Orders
            </button>
            {exportOpen && <ExportOrdersDialog busy={exporting} onSubmit={exportOrders} onCancel={() => setExportOpen(false)} />}
          </div>

          {/* Table */}
          <style>{`
            @keyframes shimmer { 0% { opacity: 0.4; } 50% { opacity: 0.8; } 100% { opacity: 0.4; } }
            .skeleton { background: #e5e7eb; border-radius: 4px; animation: shimmer 1.5s ease-in-out infinite; }
          `}</style>
          {/* New-orders pill — subtle, non-intrusive; click to apply the stashed
              background refresh. Only shown when a poll surfaced new orders. */}
          {newCount > 0 && (
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10 }}>
              <button onClick={applyPending}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#EEF0FD', color: '#5B6FE8', border: '1px solid #d7dbfa', borderRadius: 999, padding: '6px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: F }}>
                ↑ {newCount} new order{newCount === 1 ? '' : 's'} — click to refresh
              </button>
            </div>
          )}
          <div className="dc-xscroll" style={{ background: '#fff', borderRadius: 12, border: '1px solid #eee', overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  {colHead('first_name', 'Order')}
                  {aggregating && (
                    <th style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', textAlign: 'left', background: '#F7F8FC' }}>Restaurant</th>
                  )}
                  <th style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', textAlign: 'left', background: '#F7F8FC' }}>Source</th>
                  {colHead('order_date', 'Order Time')}
                  <th style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', textAlign: 'left', background: '#F7F8FC', whiteSpace: 'nowrap' }}>Created</th>
                  <th style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', textAlign: 'left', background: '#F7F8FC' }}>Service</th>
                  <th style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', textAlign: 'left', background: '#F7F8FC' }}>Delivery Status</th>
                  {colHead('transactions_total', 'Total')}
                  <th style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', textAlign: 'left', background: '#F7F8FC' }}>Status</th>
                  <th style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', textAlign: 'right', background: '#F7F8FC' }}></th>
                </tr>
              </thead>
              <tbody>
                {loading && Array.from({ length: 5 }).map((_, i) => (
                  <tr key={`sk-${i}`}>
                    {Array.from({ length: aggregating ? 10 : 9 }).map((_, j) => {
                      const isLast = j === (aggregating ? 9 : 8)
                      return (
                        <td key={j} style={{ padding: '12px 14px' }}>
                          <div className="skeleton" style={{ height: 12, width: isLast ? '40%' : '70%', marginLeft: isLast ? 'auto' : 0 }} />
                        </td>
                      )
                    })}
                  </tr>
                ))}
                {!loading && displayedOrders.length === 0 && (
                  <tr><td colSpan={aggregating ? 10 : 9} style={{ padding: '32px', textAlign: 'center', color: loadError ? '#E53935' : '#aaa', fontSize: 13 }}>
                    {loadError
                      ? loadError
                      : aggregating
                        ? 'No orders found across your locations.'
                        : restaurantExists
                          ? "No orders yet. Once customers place orders, they'll appear here."
                          : 'No orders found.'}
                  </td></tr>
                )}
                {displayedOrders.map(order => {
                  const timeColor = statusColor(order.orderStatus, order.orderDate, order.orderTime, order.restaurantTimezone)
                  const isNew = !order.orderSeenByAdmin
                  return (
                    <tr
                      key={order.orderReference}
                      onClick={e => {
                        // Belt-and-suspenders: even if a child's stopPropagation
                        // is ever bypassed, never open the detail drawer for a
                        // click that originated in the row-actions cell.
                        if ((e.target as HTMLElement).closest('[data-row-actions]')) return
                        openOrder(order)
                      }}
                      style={{
                        cursor: 'pointer',
                        background: isNew ? 'rgba(107,110,249,0.04)' : undefined,
                        borderTop: '1px solid #f5f5f5',
                        transition: 'background 0.1s',
                      }}
                    >
                      <td style={{ padding: '12px 14px' }}>
                        <div style={{ fontWeight: isNew ? 700 : 500, fontSize: 13, color: DARK }}>
                          {order.firstName} {order.lastName}
                          {isRecurringOrder(order) && <RecurringBadge />}
                          {isNew && <span style={{ marginLeft: 6, background: BLUE, color: '#fff', borderRadius: 4, padding: '1px 5px', fontSize: 10, fontWeight: 700 }}>NEW</span>}
                        </div>
                        <div style={{ fontSize: 11, color: '#aaa', marginTop: 2 }}>#{order.orderNumber}</div>
                      </td>
                      {aggregating && (
                        <td style={{ padding: '12px 14px', fontSize: 13, color: '#555' }}>
                          {order.restaurantName || '—'}
                        </td>
                      )}
                      <td style={{ padding: '12px 14px' }}>
                        <SourcePill source={order.sourceoforder || ''} />
                      </td>
                      {/* THE DATE carries the visual weight, with the time secondary
                          — one rule, shared with every other surface via
                          FulfillmentDateTime.
                          This cell used to be INVERTED: the time at 16px/700 above the
                          date at 12px/600, on the reasoning that the time is the
                          operational number. That is a defensible argument and it was
                          made deliberately, but it left this the only surface in the
                          product ordering the pair that way, and date-dominant is now
                          the product-wide decision.
                          timeColor is UNCHANGED and still load-bearing: statusColor()
                          returns #77AE70 when the order is due within the hour and
                          #E76F51 once its time has passed, so this cell doubles as the
                          urgency signal. It is passed straight through and applies to
                          BOTH lines exactly as before — the type hierarchy moved, the
                          colour did not. Do not fold it into a plain colour. */}
                      <td style={{ padding: '12px 14px' }}>
                        <FulfillmentDateTime
                          variant="stacked"
                          scale="lg"
                          color={timeColor || null}
                          date={fmtDate(order.orderDate)}
                          time={fmtTime(order.orderTime)}
                        />
                      </td>
                      {/* CREATED is reference information, demoted to the muted
                          treatment the portal already uses for secondary metadata
                          (11px/#aaa — the same as the order-number sub-line in the
                          first column), so the two date columns can no longer be
                          confused for each other at a glance. */}
                      <td style={{ padding: '12px 14px', fontSize: 11, color: '#aaa', whiteSpace: 'nowrap' }}>
                        {fmtCreatedAt(order.orderCreatedDate, order.restaurantTimezone) || '—'}
                      </td>
                      <td style={{ padding: '12px 14px', fontSize: 13, color: '#666' }}>
                        {fulfillmentLabel(order.deliveryType, order.orderType)}
                      </td>
                      <td style={{ padding: '12px 14px', fontSize: 12, color: '#888' }}>
                        {order.deliveryStatus || '—'}
                      </td>
                      <td style={{ padding: '12px 14px', fontSize: 13, fontWeight: 600, color: DARK }}>
                        {/* Net of any refund (RULE 3) — the refund detail shows below.
                            An edit's refund is counted once (see the drawer). */}
                        {fmt(order.transactionsTotal + (order.editRefunded ?? 0) - (order.refund ?? 0))}
                        {(order.refund ?? 0) > 0 && (
                          <div style={{ fontSize: 11, fontWeight: 600, color: '#E53935', marginTop: 2 }}>Refund: -{fmt(order.refund ?? 0)}</div>
                        )}
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: statusDotColor(order), flexShrink: 0 }} />
                        {TERMINAL.has(order.orderStatus) && !isUpcomingRefunded(order) ? (
                          <span style={{ fontSize: 13, color: '#888' }}>{statusLabel(order)}</span>
                        ) : (
                          <select
                            value={order.orderStatus}
                            onClick={e => e.stopPropagation()}
                            onChange={e => {
                              e.stopPropagation()
                              const newStatus = e.target.value
                              if (newStatus === 'CANCELED' || newStatus === 'VOIDED') {
                                setConfirm({
                                  msg: 'Do you want to cancel? Order status will be changed and customer will be notified.',
                                  action: async () => {
                                    await putListStatus(order.orderReference, newStatus)
                                    loadOrders()
                                  },
                                })
                              } else {
                                void putListStatus(order.orderReference, newStatus).then(() => loadOrders())
                              }
                            }}
                            style={{ border: '1px solid #e0e0e0', borderRadius: 6, padding: '4px 8px', fontSize: 12, fontFamily: F, background: '#fff', color: DARK, outline: 'none', cursor: 'pointer' }}
                          >
                            <option value={order.orderStatus}>{statusLabel(order)}</option>
                            {/* FM's orderStatusesToChange includes the current status — dedupe
                                and drop it so it isn't listed twice (e.g. a doubled "Due"). */}
                            {[...new Set(order.orderStatusesToChange || [])].filter(s => s !== order.orderStatus).map(s => (
                              <option key={s} value={s}>{STATUS_LABEL[s] || s}</option>
                            ))}
                          </select>
                        )}
                        </span>
                      </td>
                      <td data-row-actions style={{ padding: '12px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {/* Hide edit in the all-locations (aggregated) view: editing
                            needs the order's specific location selected first, so a
                            SYSTEM_ADMIN/SUPER_ADMIN must navigate into a location. */}
                        {!aggregating && isEditEligible(order) && (
                          <button
                            title="Edit order"
                            aria-label="Edit order"
                            onClick={e => {
                              e.stopPropagation()
                              router.push(`/restaurant/orders/${order.orderReference}/edit`)
                            }}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: '#5B6FE8', padding: '2px 6px', lineHeight: 1 }}
                          >
                            ✏️
                          </button>
                        )}
                        {/* Edit-history icon: SUPER_ADMIN always sees it;
                            ADMIN / SYSTEM_ADMIN only when the order has edits
                            (disco_order_edits count > 0). */}
                        {(role === 'SUPER_ADMIN' || (editCounts[order.orderReference] || 0) > 0) && (
                          <button
                            title="View edit history"
                            aria-label="View edit history"
                            onClick={e => {
                              e.stopPropagation()
                              setHistoryRef(order.orderReference)
                              setHistoryTz(order.restaurantTimezone || null)
                            }}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: '#5B6FE8', padding: '2px 6px', lineHeight: 1 }}
                          >
                            🔄
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 16 }}>
              <div style={{ fontSize: 13, color: '#888' }}>
                {total} orders — page {page + 1} of {totalPages}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => setPage(0)} disabled={page === 0}
                  style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: page === 0 ? 'default' : 'pointer', opacity: page === 0 ? 0.4 : 1, fontSize: 13, fontFamily: F }}>«</button>
                <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
                  style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: page === 0 ? 'default' : 'pointer', opacity: page === 0 ? 0.4 : 1, fontSize: 13, fontFamily: F }}>‹</button>
                {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                  const pg = Math.max(0, Math.min(totalPages - 5, page - 2)) + i
                  return (
                    <button key={pg} onClick={() => setPage(pg)}
                      style={{ padding: '6px 10px', border: '1px solid', borderColor: pg === page ? BLUE : '#ddd', borderRadius: 6, background: pg === page ? BLUE : '#fff', color: pg === page ? '#fff' : DARK, cursor: 'pointer', fontSize: 13, fontFamily: F, fontWeight: pg === page ? 700 : 400 }}>
                      {pg + 1}
                    </button>
                  )
                })}
                <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}
                  style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: page >= totalPages - 1 ? 'default' : 'pointer', opacity: page >= totalPages - 1 ? 0.4 : 1, fontSize: 13, fontFamily: F }}>›</button>
                <button onClick={() => setPage(totalPages - 1)} disabled={page >= totalPages - 1}
                  style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: page >= totalPages - 1 ? 'default' : 'pointer', opacity: page >= totalPages - 1 ? 0.4 : 1, fontSize: 13, fontFamily: F }}>»</button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Order Drawer */}
      {drawerRef && (
        <>
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.2)', zIndex: 199 }} onClick={() => setDrawerRef(null)} />
          <OrderDrawer orderRef={drawerRef} onClose={() => setDrawerRef(null)} onOrderUpdated={() => loadOrders()} />
        </>
      )}

      {/* Edit History Panel */}
      {historyRef && (
        <EditHistoryPanel orderRef={historyRef} timeZone={historyTz} onClose={() => setHistoryRef(null)} />
      )}

      {confirm && <ConfirmDialog message={confirm.msg} onConfirm={() => { confirm.action(); setConfirm(null) }} onCancel={() => setConfirm(null)} />}
    </div>
  )
}

export default function OrdersPage() {
  return (
    <Suspense>
      <OrdersContent />
    </Suspense>
  )
}

// ─── Order Drawer helpers ─────────────────────────────────────────────────────

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <h3 style={{ fontSize: 11, fontWeight: 700, color: '#666', textTransform: 'uppercase', letterSpacing: 0.5, margin: '14px 0 8px' }}>
      {children}
    </h3>
  )
}

function DetailRow({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
  if (!value) return null
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px dotted #eee', fontSize: 13 }}>
      <span style={{ color: '#888' }}>{label}</span>
      <span style={{ color: valueColor || DARK, fontWeight: valueColor ? 600 : undefined, textAlign: 'right', maxWidth: '70%' }}>{value}</span>
    </div>
  )
}

function TotalRow({ label, value, color, strong }: { label: string; value: number; color?: string; strong?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', fontSize: strong ? 15 : 13 }}>
      <span style={{ color: color || '#666', fontWeight: strong ? 700 : 400 }}>{label}</span>
      <span style={{ color: color || DARK, fontWeight: strong ? 700 : 400 }}>{fmt(value)}</span>
    </div>
  )
}

function LineItemRow({ item }: { item: OrderMealPackage }) {
  // Mirrors FM's shared/order-details template field-for-field. The
  // previous version read `quantity` / `extraItems` — neither field is
  // emitted by FM (FM uses `count` and `orderAddOns`), so qty always
  // fell to 1 and modifiers never rendered. Bug repro: Westwoods BBQ
  // #27350018 displayed "1 Burnt Ends $0.00" with no modifier rows,
  // while subtotal was $540. See lib/pricing/lineItem.ts for the
  // shared helpers and FM source citations.
  const qty = lineQty(item)
  const name = item.name || '—'
  // Full price including options; options listed below with per-item qty and
  // unit price (lib/pricing/lineItem.ts lineGrandTotal).
  const lineTotal = lineGrandTotal(item)
  const modifiers = lineModifiers(item)
  return (
    <>
      <tr>
        <td style={lineCell}>{qty}</td>
        <td style={lineCell}>{name}</td>
        <td style={{ ...lineCell, textAlign: 'right' }}>{formatCurrency(lineTotal)}</td>
      </tr>
      {modifiers.length > 0 && qty > 1 && (
        <tr>
          <td style={lineCellSub}></td>
          <td style={{ ...lineCellSub, paddingLeft: 24 }} colSpan={2}>Each includes:</td>
        </tr>
      )}
      {modifiers.map((ex, i) => (
        <tr key={i}>
          <td style={lineCellSub}></td>
          <td style={{ ...lineCellSub, paddingLeft: 24 }} colSpan={2}>
            + {modifierQty(ex)} × {String(ex.name ?? '').trim()}{ex.price ? ` (${formatCurrency(ex.price)} each)` : ''}
          </td>
        </tr>
      ))}
      {(item.specialInstructions || item.comment) && (
        <tr>
          <td style={lineCellSub}></td>
          <td style={{ ...lineCellSub, paddingLeft: 24, fontStyle: 'italic', color: '#888' }} colSpan={2}>
            Special Instructions: {item.specialInstructions || item.comment}
          </td>
        </tr>
      )}
    </>
  )
}

const lineColHead: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', padding: '8px 10px', textAlign: 'left' }
const lineCell: React.CSSProperties = { padding: '8px 10px', fontSize: 13, color: DARK, borderTop: '1px solid #f0f0f0' }
const lineCellSub: React.CSSProperties = { padding: '4px 10px', fontSize: 12, color: '#555' }
