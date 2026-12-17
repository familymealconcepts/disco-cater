'use client'
import { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import { DietaryBadges, DietaryLegend, hasDietaryInfo } from './DietaryBadges'
import { useSearchParams } from 'next/navigation'
import { effectiveOrderMinimum, isThirdPartyDeliveryType, orderMinimumMessage } from '../../../../lib/order/platform-minimums'
import Link from 'next/link'
import GlobalHeader from '../../../components/GlobalHeader'
import UserMenu from '../../../components/UserMenu'
import AuthModal from '../../../components/AuthModal'
import { ModifierGroupBadge } from '../../../components/ModifierGroupBadge'
import { useAuthContext } from '../../../context/AuthContext'
import CheckoutDrawer from './CheckoutDrawer'
import MenuAdvisor, { type DiscoIntake } from './MenuAdvisor'
import FavoriteHeart from '../../account/components/FavoriteHeart'
import { cartSubtotal } from '../../../../lib/pricing/cart'
import { formatTimeWindow } from '../../../../lib/utils/deliveryTimeWindow'
import { FulfillmentDateTime } from '../../../components/FulfillmentDateTime'
import { buildCheckoutPayload } from '../../../../lib/pricing/checkout'
import { computeServiceCharge, computeTip, computeGrandTotal } from '../../../../lib/pricing/totals'
import { buildAvailableDates, buildAvailableTimes, orderingClosed, slotShiftMinutes, readyTimeForSlot, timeAfterFulfillmentSwitch } from '../../../../lib/scheduling/cutoffs'
import { categoryLeadTimeHours, isCategoryLeadSatisfied, categoryLeadNotice } from '../../../../lib/menu/category-lead-time'
import { trackEvent } from '../../../../lib/analytics'
import { getOrCreateFunnelSessionId, postFunnelStage } from '../../../../lib/utils/funnel-session'
import { formatTime12 } from '../../../../lib/utils/time'
import { slotProblem, type SlotProblem } from '../../../../lib/scheduling/slot-check'
import { MoreInfoButton } from '../../../components/MoreInfo'
import Image from 'next/image'
import { hideImageOnError, nextImageSource } from '../../../../lib/card-image'

const F = "'DM Sans', sans-serif"
const GRAD = 'linear-gradient(90deg,#6466E8 0%,#C044C8 50%,#F0468A 100%)'
const BLUE = '#586CE1'
const INDIGO = '#6466E8'
const DARK = '#1A1028'
const DAY_NAMES = ['SUNDAY','MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY']
const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December']

// ── Types ──────────────────────────────────────────────────────────────────────

interface RepeatWeekDay { days: string; fromPickUpTime: string; toPickUpTime: string }
interface FmSchedule {
  prepTime?: number; startDate?: string; endDate?: string
  rollingAvailability?: number; cutOff?: string; cutOffDate?: string; cutOffType?: string
  repeatWeekDays?: RepeatWeekDay[]
  // intervals present = only those hours are blocked, not the whole date.
  skippedDays?: (string | { fromDate?: string; toDate?: string; intervals?: { fromTime: string; toTime: string }[] })[]
  // Native path: true only when a lead time was actually set (vs the 24h default).
  // Undefined on the FM path (treated as explicit → shown, unchanged).
  prepTimeExplicit?: boolean
  // The RESTAURANT's IANA zone, injected by shared.tsx from disco_restaurant_cache.
  // Lead times are counted on the kitchen's clock, not the diner's — see
  // wallClockInZone in lib/scheduling/cutoffs.ts for the measured divergence.
  timezone?: string | null
  // "Shift third-party delivery times by 30 minutes" (shared.tsx, native only):
  // applied to DELIVERY slots through slotShiftMinutes. Absent = no shift.
  thirdPartyShiftMinutes?: number
}
interface FmSettings {
  deliveryType?: string; pickupOrderMinimum?: number; deliveryOrderMinimum?: number
  menuAvailability?: string[]; serviceCharge?: number | null; serviceChargeName?: string | null
  // Native path: true only when pickup/delivery were actually configured (vs the
  // default). Undefined on the FM path (treated as explicit → shown, unchanged).
  menuAvailabilityExplicit?: boolean
  tipOption?: { tipsType: string; tipsPrice: number }
  // Restaurant's "Enable Menu Search" toggle (order-settings → FM feesAndTips).
  // When true the ordering page shows a search box that filters menu items.
  enableMenuSearch?: boolean
}
// `url` is the menu's own slug (disco_menus.url) — what /order/{restaurant}/{menu}
// matches on. Optional because the FM-backed path has no such concept.
interface FmMenu { reference: string; name: string; url?: string | null; scheduleOption?: FmSchedule; settings?: FmSettings }
interface FmAddOn { reference: string; name: string; price: number; visible?: boolean; position?: number }
interface FmExtraItemsGroup {
  reference: string; name: string
  externalName?: string; subExternalName?: string
  minSelectedItems: number; maxSelectedItems: number
  visible?: boolean; enabled?: boolean
  addOns: FmAddOn[]
}
interface FmPackage {
  reference: string; name: string; description?: string | null
  price: number; serves?: string | number | null
  // Free-text display price set in the restaurant admin (e.g. "$200.00+").
  // Shown on the ordering page IN PLACE OF the numeric base price when set;
  // the checkout total still uses the numeric `price` (+ modifiers).
  displayPrice?: string | number | null
  image?: { reference: string; availableResolutions?: number[] } | null
  // Disco-native: a ready-made image URL (Vercel Blob, re-hosted from FM at import).
  // Takes precedence over `image.reference`, which is FM's shape and only resolvable
  // through pkgImg()/FM's download endpoint. A native item has one or the other,
  // never both.
  imageUrl?: string | null
  available?: boolean; allowedSpecialInstructions?: boolean
  extraItemsGroups?: FmExtraItemsGroup[]
  inventoryBalanceCountperTime?: number | null
  // Disco-native "Max Inventory Per Day" cap. null/undefined = unlimited —
  // no live-cap logic below ever runs for it. See lib/order/native-inventory.ts.
  maxInventoryPerDay?: number | null
  // Whether the customer sees how many are left ("Only X left for this date"). The
  // restaurant's choice per item; OFF hides only the count — the cap above is still
  // enforced in full (quantity limited, "Sold out for this date" at 0).
  showRemainingCount?: boolean
  // FM `mealPackage.minQuantity` — the fewest units the restaurant will make
  // ("Minimum 4 people" on a Side, 10 on a breakfast tray, 30 on a holiday
  // package). Present on BOTH paths: FM sends it, and shared.tsx's toPkg maps
  // disco_menu_items.min_quantity onto it for native restaurants. It was surfaced
  // here and read by nothing, so the stepper floored at 1 and a customer could
  // order 2 of a min-4 item. null/undefined = no minimum.
  minQuantity?: number | null
  // Restaurant-declared dietary + allergen labels. Populated only on the
  // Disco-native path (shared.tsx's toPkg); FM's own item endpoints expose none
  // of these, so they are always undefined for an FM-backed restaurant.
  // Rendered by DietaryBadges — see that file for why nuts is treated apart.
  vegetarian?: boolean
  vegan?: boolean
  glutenFree?: boolean
  // Disco-only — FamilyMeal has no dairy field, so this is always undefined for
  // an FM-backed restaurant, exactly like the four above.
  dairyFree?: boolean
  containsNuts?: boolean
}
interface FmCategory { reference: string; name: string; description?: string | null; mealPackages: FmPackage[] }
interface MenuSection { menu: FmMenu; categories: FmCategory[] }
interface Restaurant {
  name: string; address?: string; cuisine?: string; cuisines?: string[]
  description?: string; image?: any; orderUrl?: string
  isDisco?: boolean; location?: string; tags?: string[]
  // Neon disco_restaurant_cache fallback (icon_url / image_url) for restaurants
  // whose Sanity `image` field was never populated — see headerImg below.
  iconUrl?: string | null; imageUrl?: string | null
}
// Mirrors FM's IMealPackageSimpleResponse extraItems[] shape so the
// checkout payload can pass straight through. `count` is the selection
// quantity within the meal-package configuration (FM scales it by the
// meal-package count server-side, exactly like add-to-cart.component
// refreshTotalPrice does).
interface CartAddOn {
  reference: string
  name: string
  price: number
  count: number
  extraItemsGroupReference: string
}
interface CartItem {
  // Stable per-line ID so two configurations of the same package
  // (e.g. Half Tray vs Full Tray of the same item) stay distinct.
  lineId: string
  pkg: FmPackage
  quantity: number
  note?: string
  addOns: CartAddOn[]
  // pkg.price + Σ(addOn.price × addOn.count). This is what the cart,
  // subtotal, and checkout must use — never pkg.price alone, because
  // many FM packages have a $0 base whose real price lives in a
  // mandatory modifier group.
  unitPrice: number
  // Which menu tab this item was added from (menuData[i].menu.reference).
  // Delivery method (OWN_DELIVERY vs THIRD_PARTY) is per-menu, not
  // restaurant-level — this is what lets checkout/dispatch/fees know which
  // menu an order actually came from instead of guessing. Native restaurants
  // only ever load one menu today (see loadDiscoNativeRestaurant), so this is
  // always the same value in practice right now — but it's real plumbing, not
  // dead code, the moment a restaurant's second menu becomes orderable.
  menuReference: string
}
interface AddrDetails { addressLine1: string; city: string; state: string; zipcode: string; latitude: number; longitude: number }

// Reorder stash (sessionStorage 'disco_reorder', written by OrderDetailPanel).
// Items are name-only snapshots from FM's order response — references are
// recovered by matching against the live menu.
interface ReorderStashItem { name: string; count?: number; comment?: string; addOns?: { name: string; count?: number }[] }
interface ReorderStash { restaurantSlug?: string; items?: ReorderStashItem[] }

// ── Helpers ────────────────────────────────────────────────────────────────────

const formatPrice = (p: number) => `$${p.toFixed(2)}`

// ── Which fulfilment types a menu offers ──────────────────────────────────────
// The ONE reader of menu.settings.menuAvailability. Every path that pre-selects or
// commits Pickup/Delivery goes through resolveMenuType, never the page's own default
// ('PICKUP'). Bird & Co. (delivery only, Dec 2026): clicking an item before choosing
// a date opened the picker with the page default, so a delivery-only menu came up
// with Pickup selected and only the server refused it at Place Order. A menu with
// no usable setting offers both — the same default menuRowToSettings applies.
type Fulfilment = 'PICKUP' | 'DELIVERY'
function menuFulfilmentTypes(menu?: { settings?: { menuAvailability?: string[] } } | null): Fulfilment[] {
  const raw = menu?.settings?.menuAvailability
  const out = (Array.isArray(raw) ? raw : [])
    .map(v => String(v).toUpperCase())
    .filter((v): v is Fulfilment => v === 'PICKUP' || v === 'DELIVERY')
  return out.length ? out : ['PICKUP', 'DELIVERY']
}
// `preferred` is kept only when this menu offers it (a choice the customer already
// made); otherwise the menu's own first offer — Pickup when it offers both.
function resolveMenuType(menu: Parameters<typeof menuFulfilmentTypes>[0], preferred?: Fulfilment | null): Fulfilment {
  const types = menuFulfilmentTypes(menu)
  if (preferred && types.includes(preferred)) return preferred
  return types.includes('PICKUP') ? 'PICKUP' : 'DELIVERY'
}
// "Delivery only" / "Pickup only" sentence, or null when the menu offers both.
function fulfilmentOnlyLabel(types: Fulfilment[]): string | null {
  if (types.length !== 1) return null
  return types[0] === 'DELIVERY'
    ? 'Delivery only \u2014 this menu doesn\u2019t offer pickup.'
    : 'Pickup only \u2014 this menu doesn\u2019t offer delivery.'
}

// What to SHOW for a package's price on the ordering page: the admin's
// free-text display price (e.g. "$200.00+") when set, else the base price as
// currency. Display only — never used for cart/checkout math.
//
// THE DISPLAY PRICE IS FREE TEXT AND IS SOMETIMES A BARE NUMBER. It used to be
// rendered verbatim, so The Winkin' Rooster showed "5.00" and "2" where FM showed
// "$5.00" and "$2.00". 25 items across 6 restaurants were affected, and all 16
// distinct no-currency values fleet-wide are plain numbers ("2", "45", "43.99",
// "76.99", …) — found by diffing the rendered pages, not the data
// (scripts/compare-fm-disco.mjs).
//
// DELIBERATELY CONSERVATIVE: only a string that is ENTIRELY a number is touched.
// Everything else passes through with whitespace tidied, because the real values
// carry meaning this must not mangle — "$45.00+" (from-price), "$75.00-$125.00"
// (a range), "$25.00 per person" (a unit). Prefixing "$" onto anything
// non-numeric would risk "$Starting at $45".
//
// IT MUST NOT PAPER OVER A ZERO BASE PRICE. Many items legitimately cost 0 at
// the base and carry their real price in a required modifier group — that is how
// FM stores them too, and the display price IS the real cost, so formatting it
// shows the customer the true number rather than hiding it. The two live items
// with price 0 and NO display price still render "$0.00"; that is a separate
// question about those two items, not something a formatter should invent a
// price for.
function normalizeDisplayPrice(raw: string): string {
  const t = raw.trim().replace(/\s+/g, ' ')
  if (!t) return t
  if (t.includes('$')) return t
  const n = Number(t)
  return Number.isFinite(n) ? formatPrice(n) : t
}

// Price + serves line on item cards and the item pop-up. The price is one
// unbreakable unit ("$6.95 / person" must never split into "$6.95 /" over
// "person") and never shrinks; the serves text takes whatever width is left
// and wraps on its own. Cards clamp it to two lines (full text on hover) so a
// long restaurant phrasing can't grow the card. Baseline alignment keeps the
// price level with the first line of a wrapped serves text.
const PRICE_ROW: React.CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }
const PRICE_TEXT: React.CSSProperties = { fontSize: 14, fontWeight: 700, color: BLUE, whiteSpace: 'nowrap', flexShrink: 0 }
const PRICE_SEP: React.CSSProperties = { color: '#ddd', fontSize: 14, flexShrink: 0 }
const SERVES_TEXT: React.CSSProperties = { fontSize: 12, color: '#727272', minWidth: 0, lineHeight: 1.35, overflowWrap: 'break-word' }
const SERVES_TEXT_CARD: React.CSSProperties = { ...SERVES_TEXT, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }

// Serves text worth printing. Restaurants' own data includes "-" and blanks
// (Local Smoke BBQ has 83 "-" items), which rendered as "Serves -". Text with
// no digit in it says nothing about size, so the serves part is left off the
// card, the pop-up and the cart line. Display only; the stored value is untouched.
function servesText(raw: string | number | null | undefined): string | null {
  if (raw == null) return null
  const t = String(raw).trim()
  return /\d/.test(t) ? t : null
}

function packagePriceLabel(p: { displayPrice?: string | number | null; price: number }): string {
  const dp = p.displayPrice
  if (dp != null && String(dp).trim() !== '') return normalizeDisplayPrice(String(dp))
  return formatPrice(p.price)
}

// Scheduling now lives in lib/scheduling/cutoffs.ts (Lead Time + Daily Cutoff +
// Hard Cutoff, with self-tests). These return only ENABLED entries so the
// calendar greys everything else and the time <select> lists only bookable
// slots; orderingClosed() drives the "ordering closed" message.
//
// `type` matters only for a menu carrying thirdPartyShiftMinutes ("Shift
// third-party delivery times by 30 minutes"): its DELIVERY slots are the ready
// slots + 30, judged on the ready time — slotShiftMinutes decides, the engine
// does the rest, and the server gate uses the same two calls.
function computeDates(sched: FmSchedule, type: 'PICKUP' | 'DELIVERY' = 'PICKUP'): string[] {
  return buildAvailableDates(sched, undefined, undefined, slotShiftMinutes(sched, type)).filter(d => !d.disabled).map(d => d.date)
}
function computeTimes(sched: FmSchedule, dateStr: string, type: 'PICKUP' | 'DELIVERY' = 'PICKUP'): string[] {
  return buildAvailableTimes(sched, dateStr, undefined, slotShiftMinutes(sched, type)).filter(t => !t.disabled).map(t => t.time)
}

function fmtDateShort(d: string) {
  try { return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) }
  catch { return d }
}
function fmtDateMD(d: string) {
  try { const dt = new Date(d + 'T12:00:00'); return `${dt.getMonth()+1}/${dt.getDate()}/${dt.getFullYear()}` }
  catch { return d }
}
function fmtTime(t: string) {
  return formatTime12(t)
}
// Pull the server-computed money out of FM's /orders/init response. Mirrors
// CheckoutDrawer's extractFmMoney (kept local to avoid touching the drawer):
// FM nests the priced totals under data.checkoutPublicResponseDto, and tax is
// the sum of state+local+other sales tax. Display-only — see previewPricing().
function extractPreviewMoney(raw: any): { subtotal: number | null; tax: number; fee: number; deliveryFee: number | null; total: number | null; discount: number } {
  const d = raw?.data?.checkoutPublicResponseDto ?? raw?.data ?? raw ?? {}
  const num = (v: any) => (typeof v === 'number' ? v : 0)
  const components = num(d.stateSalesTaxInPrice) + num(d.localSalesTaxInPrice) + num(d.otherSalesTaxInPrice)
  const tax = components > 0 ? components : num(d.tax ?? d.taxAmount)
  return {
    subtotal: d.subtotal ?? d.subTotal ?? null,
    tax,
    fee: num(d.fee ?? d.serviceFee ?? d.platformFee),
    deliveryFee: d.deliveryFee ?? d.delivery ?? null,
    total: d.total ?? d.totalAmount ?? d.totalCost ?? null,
    discount: num(d.discount),
  }
}

const FM_PUBLIC = process.env.NEXT_PUBLIC_FM_API_BASE_URL || 'https://api.familymeal.com'
function pkgImg(ref: string, size = 300) {
  return `${FM_PUBLIC}/public-api/images/${ref}/download?size=${size}`
}

// Google Places returns a NYC address's borough (Manhattan, Brooklyn, Queens,
// The Bronx, Staten Island) as the locality, but Expedite dispatch expects the
// city as "New York". Normalize boroughs → "New York" when state is NY; every
// other locality is kept as-is.
const NYC_BOROUGHS = new Set(['manhattan', 'brooklyn', 'queens', 'the bronx', 'bronx', 'staten island'])

function extractAddressComponents(place: any): AddrDetails {
  const c = place.address_components ?? []
  const find = (...types: string[]) => c.find((x: any) => types.some(t => x.types.includes(t)))
  const streetNum = find('street_number')?.long_name ?? ''
  const route = find('route')?.short_name ?? ''
  const state = find('administrative_area_level_1')?.short_name ?? ''
  const locality = find('locality', 'sublocality')?.long_name ?? ''
  const city = state === 'NY' && NYC_BOROUGHS.has(locality.trim().toLowerCase()) ? 'New York' : locality
  const zipcode = find('postal_code')?.long_name ?? ''
  const lat = place.geometry?.location?.lat() ?? 0
  const lng = place.geometry?.location?.lng() ?? 0
  return { addressLine1: [streetNum, route].filter(Boolean).join(' '), city, state, zipcode, latitude: lat, longitude: lng }
}

// ── Calendar ───────────────────────────────────────────────────────────────────

function MonthCalendar({ year, month, availSet, todayIso, selDate, onSelect }: {
  year: number; month: number; availSet: Set<string>; todayIso: string
  selDate: string; onSelect: (d: string) => void
}) {
  const firstDow = new Date(year, month, 1).getDay()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const cells: (string | null)[] = Array(firstDow).fill(null)
  for (let d = 1; d <= daysInMonth; d++)
    cells.push(`${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`)
  while (cells.length % 7 !== 0) cells.push(null)
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 1, marginBottom: 4 }}>
        {['Su','Mo','Tu','We','Th','Fr','Sa'].map(n => (
          <div key={n} style={{ textAlign: 'center', fontSize: 10, fontWeight: 700, color: '#727272', padding: '4px 0' }}>{n}</div>
        ))}
        {cells.map((iso, i) => {
          if (!iso) return <div key={`e${i}`} />
          const avail = availSet.has(iso)
          const sel = iso === selDate
          const isToday = iso === todayIso
          return (
            <button key={iso} onClick={() => avail && onSelect(iso)} disabled={!avail}
              style={{
                width: '100%', aspectRatio: '1', border: sel ? 'none' : isToday ? `2px solid ${BLUE}` : 'none',
                borderRadius: '50%', cursor: avail ? 'pointer' : 'default', fontFamily: F,
                fontSize: 12, fontWeight: sel || isToday ? 700 : 400,
                background: sel ? BLUE : 'transparent',
                color: sel ? '#fff' : avail ? DARK : '#ddd',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
              {parseInt(iso.slice(-2))}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ── Component ──────────────────────────────────────────────────────────────────

export default function RestaurantClient({ restaurant, fmSlug, fmRef, menuData, slug, isFirstParty = false, initialMenuSlug, restaurantSettings }: {
  restaurant: Restaurant; fmSlug: string | null; fmRef: string | null
  menuData: MenuSection[]; slug: string
  // True only on the 1st-party /order/[slug] route. Flows straight to
  // CheckoutDrawer, which uses it to pick the sourceoforder wire value
  // ("FAMILYMEAL" when true, "DISCO" when false). Defaults false so the
  // existing 3P /restaurants/[slug] behavior is unchanged.
  isFirstParty?: boolean
  /** Menu slug from /order/{restaurant}/{menu}; unknown slugs are ignored. */
  initialMenuSlug?: string
  // Restaurant-LEVEL FM settings (feesAndTips / RestaurantSimplePublicResponseDto).
  // FM exposes these on the restaurant, not the menu, so they're threaded in here
  // rather than read off menu.settings (which never carries them).
  // onlineOrderingAllowed=false → the restaurant has paused online ordering; the
  // checkout CTA is disabled and a notice is shown (the server also hard-gates it).
  restaurantSettings?: {
    enableMenuSearch?: boolean; deliveryOrderTimeWindows?: string; onlineOrderingAllowed?: boolean; announcement?: string; moreInfo?: string
    /**
     * Replaces the default "not accepting online orders" line when ordering is
     * off for a reason that needs its own wording. Customer-facing, so it must
     * never name a technical cause.
     */
    orderingUnavailableMessage?: string
  }
}) {
  // ── UI state ──────────────────────────────────────────────────────────────
  // One-off restaurant-specific customization (requested by Almost Home, not a
  // general setting) — hides the headcount field everywhere on the checkout
  // flow for this restaurant only. headcount itself stays fully wired
  // (state, downstream order/pricing/email code all already treat it as
  // optional and default to null when absent), so nothing else needs to
  // change — this purely hides the UI. Every other restaurant is unaffected.
  const HEADCOUNT_HIDDEN_REFS = new Set(['032ddb5a-8c62-4096-95fe-9a342c229dcc']) // Almost Home
  const hideHeadcount = !!fmRef && HEADCOUNT_HIDDEN_REFS.has(fmRef)
  // Auth — used to gate the checkout action behind login (browsing/cart-building
  // stay open). openAuthModal stores a pending action AuthModal resumes on a
  // successful sign-in, so checkout continues automatically.
  const { user, isLoading: authLoading, openAuthModal, authModalOpen, closeAuthModal, authModalDefaultTab } = useAuthContext()
  // ── WHICH MENU THE PAGE OPENS ON ────────────────────────────────────────
  // 0 is the restaurant's default menu (lowest position). A menu slug in the
  // URL — /order/{restaurant}/{menu} — opens that menu instead.
  //
  // An unknown slug deliberately resolves to 0 rather than 404ing: these links
  // live on restaurants' own sites and in printed material, so a menu that was
  // renamed, hidden or seasonally retired must still land the customer on the
  // restaurant's page rather than a dead end. Same reason the lookup only
  // considers menus that are already in menuData, which is the visible,
  // in-season set.
  const initialIdx = (() => {
    const want = String(initialMenuSlug || '').trim().toLowerCase()
    if (!want) return 0
    const i = menuData.findIndex(m => String(m.menu?.url || '').toLowerCase() === want)
    return i >= 0 ? i : 0
  })()
  const [activeMenuIdx, setActiveMenuIdx] = useState(initialIdx)
  const [headerImgError, setHeaderImgError] = useState(false)
  // Stable on purpose: next/image re-downloads whenever onError changes identity.
  const onHeaderImgError = useCallback(() => setHeaderImgError(true), [])
  const [mobileCartOpen, setMobileCartOpen] = useState(false)
  const [checkoutOpen, setCheckoutOpen] = useState(false)
  // Promo surfaced back from CheckoutDrawer so the restaurant-page order summary
  // can price its own preview correctly. fundedBy distinguishes 'restaurant'
  // (actually reduces the subtotal — must be sent to the pricing preview AND
  // used as the base for tip/service-charge) from 'disco' (charged in full,
  // credited back after — display-only here, never sent to the preview).
  const [summaryPromo, setSummaryPromo] = useState<{ code: string; discountAmount: number; fundedBy: 'disco' | 'restaurant' } | null>(null)

  // Mode 2 (menu advisor) — pick up intake context handed off from the fullmap
  // discovery flow via sessionStorage, if present.
  const [discoIntake, setDiscoIntake] = useState<DiscoIntake | null>(null)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('disco_intake')
      if (raw) setDiscoIntake(JSON.parse(raw))
    } catch {}
  }, [])

  // Viewport-aware rendering for the order CTA: SSR has no window so we keep
  // BOTH bars in the initial HTML (existing CSS media-query hides the wrong
  // one — no FOUC on mobile). After hydration we drop the inactive one from
  // the DOM, so the CTA text doesn't show up twice in the rendered page.
  // null === hydration hasn't run yet, render both.
  const [isMobileViewport, setIsMobileViewport] = useState<boolean | null>(null)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = window.matchMedia('(max-width: 900px)')
    const update = () => setIsMobileViewport(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  // Add-ons modal
  const [addOnsPkg, setAddOnsPkg] = useState<FmPackage | null>(null)
  const [selAddOns, setSelAddOns] = useState<Record<string, Record<string, number>>>({})
  const [addOnsNote, setAddOnsNote] = useState('')
  const [addOnsQty, setAddOnsQty] = useState(1)

  // Cart
  const [cart, setCart] = useState<CartItem[]>([])
  // Reorder: transient feedback toast + one-time guard so the stash is
  // reconstructed into the cart exactly once after mount.
  const [reorderToast, setReorderToast] = useState('')
  // Shown when addItemWithConfig blocks adding an item whose menu delivers
  // differently than what's already in the cart.
  const [cartBlockMessage, setCartBlockMessage] = useState('')
  const reorderRef = useRef(false)
  const [tipPct, setTipPct] = useState<number | null>(null)
  // "Other" tip mode: a blank custom input means $0 (NOT the menu default).
  const [tipOther, setTipOther] = useState(false)
  const [tipCustomInput, setTipCustomInput] = useState('')
  const [addr, setAddr] = useState<{ line1: string; line2: string; city: string; state: string; zip: string; lat: number | null; lng: number | null; instructions: string }>({ line1: '', line2: '', city: '', state: '', zip: '', lat: null, lng: null, instructions: '' })

  // Order config
  const [selDate, setSelDate] = useState('')
  const [selTime, setSelTime] = useState('')
  const [orderType, setOrderType] = useState<'PICKUP' | 'DELIVERY'>('PICKUP')
  const [hasSelection, setHasSelection] = useState(false)
  // Optional. Captured for AI training + sent to FM in the order comment
  // since FM has no dedicated headcount field on the order model.
  const [headcount, setHeadcount] = useState<number | null>(null)

  // Menus modal
  const [menusOpen, setMenusOpen] = useState(false)
  const [tempHeadcount, setTempHeadcount] = useState<string>('')
  const [tempMenuIdx, setTempMenuIdx] = useState(0)
  // Set instead of switching immediately when picking a menu that differs
  // from what's already in the cart — see selectMenuInModal. Holds the menu
  // index awaiting the warn-and-clear confirmation; null when nothing's pending.
  const [pendingMenuSwitchIdx, setPendingMenuSwitchIdx] = useState<number | null>(null)
  const [tempDate, setTempDate] = useState('')
  const [tempTime, setTempTime] = useState('')
  const [tempType, setTempType] = useState<'PICKUP' | 'DELIVERY'>('PICKUP')
  // Menu list inside the Menus modal scrolls on its own (capped height). With
  // 5+ menus the last ones sit below the fold with nothing saying so, so we
  // track whether more is hidden below and show a "more menus" cue.
  const menuListRef = useRef<HTMLDivElement>(null)
  const [menuListMoreBelow, setMenuListMoreBelow] = useState(false)
  function updateMenuListCue() {
    const el = menuListRef.current
    setMenuListMoreBelow(!!el && el.scrollTop + el.clientHeight < el.scrollHeight - 4)
  }
  useEffect(() => {
    if (!menusOpen) return
    const t = requestAnimationFrame(updateMenuListCue)
    window.addEventListener('resize', updateMenuListCue)
    return () => { cancelAnimationFrame(t); window.removeEventListener('resize', updateMenuListCue) }
  }, [menusOpen, menuData.length, pendingMenuSwitchIdx])

  // Calendar popover (fixed-position, outside modal)
  const dateButtonRef = useRef<HTMLButtonElement>(null)
  const [calOpen, setCalOpen] = useState(false)
  const [calPos, setCalPos] = useState<{ top: number; left: number } | null>(null)
  const now = new Date()
  const todayIso = now.toISOString().slice(0, 10)
  const [calYear, setCalYear] = useState(now.getFullYear())
  const [calMonth, setCalMonth] = useState(now.getMonth())

  // Delivery address
  const addrInputRef = useRef<HTMLInputElement>(null)
  const autocompleteRef = useRef<any>(null)
  const [placesLoaded, setPlacesLoaded] = useState(false)
  const [deliveryAddrLine, setDeliveryAddrLine] = useState('')
  const [deliveryAddrDetails, setDeliveryAddrDetails] = useState<AddrDetails | null>(null)
  const [deliveryAddr2, setDeliveryAddr2] = useState('')
  const [deliveryInstr, setDeliveryInstr] = useState('')
  const [addrValidating, setAddrValidating] = useState(false)
  const [addrValidated, setAddrValidated] = useState(false)
  const [addrError, setAddrError] = useState('')

  // Legacy picker state (kept for backwards compat — openPicker still callable)
  const [pickerOpen, setPickerOpen] = useState(false)
  const pendingItemRef = useRef<FmPackage | null>(null)

  // ── Data ──────────────────────────────────────────────────────────────────
  const activeSection = menuData[activeMenuIdx]
  const activeMenu = menuData[activeMenuIdx]?.menu
  const sched = activeMenu?.scheduleOption
  const settings = activeMenu?.settings
  // The menu the CART's items actually came from — distinct from `activeMenu`
  // (whichever tab is currently being BROWSED). Once there's a cart, checkout-
  // facing numbers (service charge, minimum order, the menuReference handed to
  // CheckoutDrawer) must price off what's actually in the cart, not whatever
  // tab the customer happens to be looking at when the summary re-renders —
  // otherwise switching tabs after adding items silently reprices the order
  // summary against the wrong menu's settings. With the one-menu-per-order
  // guard in addItemWithConfig below, cart[0].menuReference IS every line's
  // menu (not just a representative first pick), so this is unambiguous by
  // construction. Falls back to activeMenu when the cart is empty (nothing to
  // derive from yet) or the tagged menu no longer matches any loaded menu
  // (stale/deleted) — explicit fallback, not a silent guess.
  const cartMenuIdx = cart.length > 0 ? menuData.findIndex(s => s.menu.reference === cart[0].menuReference) : -1
  const checkoutMenu = cartMenuIdx >= 0 ? menuData[cartMenuIdx].menu : activeMenu
  const checkoutSettings = checkoutMenu?.settings
  const checkoutTypes = menuFulfilmentTypes(checkoutMenu)
  // Menu search — only shown when the restaurant enabled it. This is a
  // RESTAURANT-level FM setting (restaurantSettings), NOT a menu-level one; FM
  // never populates it on menu.settings, so reading it there left the bar hidden.
  const [menuSearch, setMenuSearch] = useState('')
  const menuSearchEnabled = !!restaurantSettings?.enableMenuSearch
  const menuQuery = menuSearchEnabled ? menuSearch.trim().toLowerCase() : ''
  // Single source of truth for "which categories actually have something to
  // show right now" — shared by the mobile category-jump nav and the main
  // package grid below, so they can never disagree about which categories
  // exist (e.g. one showing a tab for a category the other has hidden as
  // empty/filtered-out).
  const visibleCategories = useMemo(() => {
    return (activeSection?.categories || [])
      .map(cat => ({
        cat,
        visiblePkgs: cat.mealPackages
          .filter(p => p.available !== false)
          .filter(p => !menuQuery || `${p.name || ''} ${p.description || ''}`.toLowerCase().includes(menuQuery)),
      }))
      .filter(x => x.visiblePkgs.length > 0)
  }, [activeSection, menuQuery])

  // Whether ANY item currently on screen carries a restaurant-provided label.
  // Drives the one-time legend: shown when there is something to attribute, and
  // absent entirely on a menu with no labels, so it never introduces the idea
  // that items were assessed. Computed from the same visibleCategories the grid
  // renders, so the legend and the badges can never disagree.
  const anyDietaryLabels = useMemo(
    () => visibleCategories.some(({ visiblePkgs }) => visiblePkgs.some(p => hasDietaryInfo(p))),
    [visibleCategories],
  )
  // Restaurant-level delivery time-window setting ('exact' | '30_min' | '1_hour').
  // Delivery orders show the pickup time as a range; pickup always shows exact.
  const deliveryWindow = restaurantSettings?.deliveryOrderTimeWindows || 'exact'
  // Per-menu Disco "Include Utensils" toggle (Neon disco_menu_settings). When on,
  // CheckoutDrawer offers an optional utensils checkbox that writes an order note.
  const [includeUtensils, setIncludeUtensils] = useState(false)
  const activeMenuRef = activeMenu?.reference
  useEffect(() => {
    if (!activeMenuRef) { setIncludeUtensils(false); return }
    let cancel = false
    fetch(`/api/menu-utensils?menuRef=${encodeURIComponent(activeMenuRef)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancel) setIncludeUtensils(d?.includeUtensils === true) })
      .catch(() => { if (!cancel) setIncludeUtensils(false) })
    return () => { cancel = true }
  }, [activeMenuRef])
  const menuAvail = menuFulfilmentTypes(activeMenu)
  const defaultTip = settings?.tipOption?.tipsPrice ?? 15
  // In "Other" mode a blank input means $0 (tipPct null → 0), never the menu
  // default. Otherwise fall back to the menu's default tip.
  const activeTip = tipOther ? (tipPct ?? 0) : (tipPct ?? defaultTip)
  // The `?? pickupOrderMinimum` step CANNOT FIRE on the Disco-native path, and is
  // kept only for FM-backed restaurants. disco_menus.pickup_order_minimum and
  // delivery_order_minimum are both NOT NULL DEFAULT 0, so menuRowToSettings always
  // returns a number (n(...)), never null — a native menu with no delivery minimum
  // reads 0, not undefined, and 0 correctly means "no minimum" rather than
  // "inherit pickup's". Only FM can leave the field genuinely absent. The server
  // gate (lib/order/native-checkout.ts loadMenuOrderMinimums, enforced in
  // buildNativePlaceInput) is written against the real semantics and deliberately
  // does NOT reproduce this chain — don't "align" the two by adding it there.
  const restaurantMinOrder = orderType === 'DELIVERY'
    ? (checkoutSettings?.deliveryOrderMinimum ?? checkoutSettings?.pickupOrderMinimum ?? 0)
    : (checkoutSettings?.pickupOrderMinimum ?? 0)
  // ── DISCO'S OWN $100 COURIER-DELIVERY FLOOR ───────────────────────────────
  // A platform rule, not the restaurant's, and the higher of the two wins. The
  // menu already tells us which kind of delivery this is — menuRowToSettings
  // sends deliveryType as OWN_DELIVERY or NASH_DELIVERY — so a restaurant that
  // drives its own orders is unaffected, as is every pickup order.
  const isThirdPartyDelivery = isThirdPartyDeliveryType(checkoutSettings?.deliveryType)
  const minOrder = effectiveOrderMinimum({
    orderType: orderType === 'DELIVERY' ? 'DELIVERY' : 'PICKUP',
    isThirdPartyDelivery,
    restaurantMinimum: restaurantMinOrder,
  })

  const availDates = useMemo(() => sched ? computeDates(sched) : [], [sched])
  const availSet = useMemo(() => new Set(availDates), [availDates])

  // Menus modal: computed from selected temp menu
  const mMenuSched = menuData[tempMenuIdx]?.menu?.scheduleOption
  const mMenuAvail = menuFulfilmentTypes(menuData[tempMenuIdx]?.menu)
  const mMenuOnly = fulfilmentOnlyLabel(mMenuAvail)
  const mAvailDates = useMemo(() => mMenuSched ? computeDates(mMenuSched, tempType) : [], [mMenuSched, tempType])
  const mAvailSet = useMemo(() => new Set(mAvailDates), [mAvailDates])
  const mModalTimes = useMemo(() => mMenuSched && tempDate ? computeTimes(mMenuSched, tempDate, tempType) : [], [mMenuSched, tempDate, tempType])

  // ── SWITCHING PICKUP ↔ DELIVERY AFTER A TIME IS PICKED ───────────────────
  // On a menu with the third-party shift the two types have different slot
  // lists, so the picked time cannot simply carry over. Keep the FOOD-READY
  // time (10:00 pickup → 10:30 delivery, and back) when that slot exists for
  // the new type; otherwise keep the same clock time if it exists; otherwise
  // fall to the first bookable time (and date) for the new type. Never leaves
  // a time the new type does not offer selected.
  function switchTempType(type: 'PICKUP' | 'DELIVERY') {
    if (type === tempType) return
    if (!mMenuAvail.includes(type)) return // the menu doesn't offer it
    const sch = mMenuSched
    setTempType(type)
    if (!sch) return
    const dates = computeDates(sch, type)
    const date = tempDate && dates.includes(tempDate) ? tempDate : (dates[0] ?? '')
    const times = date ? computeTimes(sch, date, type) : []
    const kept = date === tempDate && tempTime
      ? timeAfterFulfillmentSwitch(tempTime, slotShiftMinutes(sch, tempType), slotShiftMinutes(sch, type))
      : null
    const next = kept && times.includes(kept) ? kept
      : date === tempDate && tempTime && times.includes(tempTime) ? tempTime
        : (times[0] ?? '')
    if (date !== tempDate) {
      setTempDate(date)
      if (date) { const d = new Date(date + 'T12:00:00'); setCalYear(d.getFullYear()); setCalMonth(d.getMonth()) }
    }
    setTempTime(next)
  }
  // Hard cutoff passed (or no bookable dates) → ordering closed for this menu.
  const mMenuClosed = useMemo(() => !!mMenuSched && (orderingClosed(mMenuSched) || mAvailDates.length === 0), [mMenuSched, mAvailDates])

  // ── Query-param prefill (?orderDate, ?embed) ───────────────────────────────
  // Used by /account/orders' "New order from calendar" flow which loads this
  // page in an iframe with the picked date prefilled and the global header
  // hidden so it tucks cleanly under the drawer chrome.
  const searchParams = useSearchParams()
  const embedded = searchParams?.get('embed') === '1'
  // ── Category bar (Starters, Salads, …) — works like FamilyMeal's ─────────
  // (familymeal_client_ui checkout-pantry: .category-sticky). It sticks at
  // every screen size directly below whatever already sticks, shows even for a
  // single category, and highlights the last category whose heading has
  // reached the bar. Tapping a name scrolls to that category's heading,
  // clear of the sticky bars, and that name stays highlighted until the
  // scroll stops (a short last category may never reach the bar).
  //
  // What sticks above it: on desktop the page header (50px) plus the date/time
  // bar (46px) when a date is chosen; on mobile the header scrolls away
  // (.header-scroll-mobile), so only the date/time bar and — with more than
  // one menu — the menu tabs (44px). The bar's own `top` comes from CSS
  // variables (media query in the <style> block); scrolling reads the live
  // computed `top` and height, so the two can never disagree.
  const mobileStickyOffset = (hasSelection ? 46 : 0) + (menuData.length > 1 ? 44 : 0)
  const desktopStickyOffset = 50 + (hasSelection ? 46 : 0)
  const showCategoryBar = !embedded && visibleCategories.length > 0
  const CATEGORY_BAR_H = 52
  const categoryBarRef = useRef<HTMLDivElement>(null)
  const categoryBarScrollRef = useRef<HTMLDivElement>(null)
  // Bottom edge of the sticky stack, category bar included, once stuck.
  const stickyStackBottom = useCallback(() => {
    const bar = categoryBarRef.current
    if (!bar) return 0
    return (parseFloat(getComputedStyle(bar).top) || 0) + bar.offsetHeight
  }, [])
  const [activeCatRef, setActiveCatRef] = useState<string | null>(null)
  // Set while a tapped category's smooth scroll is still running, so the
  // scroll-spy doesn't flicker through every category it passes. Released when
  // the page reaches the target, or once scrolling has stopped (the customer
  // may interrupt it); Safari has no scrollend event to rely on.
  const catScrollLockRef = useRef<{ ref: string; top: number; at: number } | null>(null)
  useEffect(() => {
    setActiveCatRef(prev => visibleCategories.some(v => v.cat.reference === prev) ? prev : (visibleCategories[0]?.cat.reference ?? null))
  }, [visibleCategories])
  useEffect(() => {
    if (!showCategoryBar) return
    let raf = 0
    let settle: ReturnType<typeof setTimeout> | undefined
    const spy = () => {
      raf = 0
      if (catScrollLockRef.current) return
      const line = stickyStackBottom() + 24
      let current = visibleCategories[0]?.cat.reference ?? null
      for (const { cat } of visibleCategories) {
        const el = document.getElementById(`cat-${cat.reference}`)
        if (el && el.getBoundingClientRect().top <= line) current = cat.reference
      }
      // At the very bottom of the page the last categories can't reach the
      // bar; the one on screen at the end is the last one.
      const doc = document.documentElement
      if (visibleCategories.length > 1 && window.scrollY > 0 && window.innerHeight + window.scrollY >= doc.scrollHeight - 2) {
        current = visibleCategories[visibleCategories.length - 1].cat.reference
      }
      setActiveCatRef(current)
    }
    const onScroll = () => {
      const lock = catScrollLockRef.current
      if (lock) {
        clearTimeout(settle)
        if (Math.abs(window.scrollY - lock.top) < 2 || Date.now() - lock.at > 4000) catScrollLockRef.current = null
        else settle = setTimeout(() => { if (catScrollLockRef.current === lock) catScrollLockRef.current = null }, 400)
        return
      }
      if (!raf) raf = requestAnimationFrame(spy)
    }
    spy()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      clearTimeout(settle)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [showCategoryBar, visibleCategories, stickyStackBottom])
  const scrollToCategory = useCallback((ref: string) => {
    const el = document.getElementById(`cat-${ref}`)
    if (!el) return
    const top = Math.max(0, el.getBoundingClientRect().top + window.scrollY - stickyStackBottom() - 12)
    setActiveCatRef(ref)
    if (Math.abs(top - window.scrollY) < 2) return
    // The page may be too short to reach `top`; the lock then ends when
    // scrolling stops.
    const lock = { ref, top: Math.min(top, document.documentElement.scrollHeight - window.innerHeight), at: Date.now() }
    catScrollLockRef.current = lock
    // In case no scroll event ever arrives.
    setTimeout(() => { if (catScrollLockRef.current === lock) catScrollLockRef.current = null }, 4000)
    window.scrollTo({ top, behavior: 'smooth' })
  }, [stickyStackBottom])
  // Keep the highlighted name in view inside its sideways-scrolling bar.
  // Scrolls the bar itself, never scrollIntoView: that would also move (and
  // in Chromium cancel) the page's own smooth scroll.
  useEffect(() => {
    const scroller = categoryBarScrollRef.current
    if (!activeCatRef || !scroller) return
    const btn = scroller.querySelector(`button[data-cat-ref="${activeCatRef}"]`) as HTMLElement | null
    if (!btn) return
    const left = btn.offsetLeft - (scroller.clientWidth - btn.offsetWidth) / 2
    scroller.scrollTo({ left: Math.max(0, left), behavior: 'smooth' })
  }, [activeCatRef])
  // Calendar deep-link date. The "New order from calendar" flow sends
  // ?orderDate=YYYY-MM-DD; also accept a plain ?date= for any other caller.
  const presetOrderDate = searchParams?.get('orderDate') || searchParams?.get('date') || ''
  // Direct Entry — restaurant staff placing an order on behalf of a customer.
  // Routed here from /restaurant/orders/create with ?mode=direct-entry. The flag
  // shows a banner and switches CheckoutDrawer to the restaurant-authed place
  // call (and, for method=invoice, the no-card "Send Invoice" flow).
  const isDirectEntry = searchParams?.get('mode') === 'direct-entry'
  const directEntryMethod: 'payment' | 'invoice' = searchParams?.get('method') === 'invoice' ? 'invoice' : 'payment'

  // ── PER-CATEGORY LEAD TIME ────────────────────────────────────────────────
  // One category at one restaurant today (Colonial Ranch Market's Freezer Meat
  // Packages, 48 hours). lib/menu/category-lead-time.ts holds the rule, the
  // reasoning, and the general per-category design if this ever needs to stop
  // being hardcoded. Everything below is generic over that module — nothing
  // here knows which category or which restaurant.

  // `now`, as a value that does NOT come from render. A bare new Date() during
  // render differs between the server pass and hydration, which React reports
  // as a mismatch. null until the effect runs, and null means "not evaluated" —
  // the card still STATES its requirement, it just does not refuse yet. The
  // server gate is what actually refuses, so an un-hydrated second is harmless.
  const [nowTs, setNowTs] = useState<number | null>(null)
  useEffect(() => {
    setNowTs(Date.now())
    // A customer can sit on this page for a long time. Without this, someone who
    // loaded the page 47 hours before their slot would keep an Add button that
    // the server has already started refusing.
    const t = setInterval(() => setNowTs(Date.now()), 60_000)
    // Coming back to the tab after a while: re-read the clock at once rather than up to a minute later.
    const onVisible = () => { if (document.visibilityState === 'visible') setNowTs(Date.now()) }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible) }
  }, [])

  // The restaurant's own clock. Injected onto every menu's scheduleOption by
  // shared.tsx; first non-null wins because it is a restaurant-level value that
  // happens to be carried per menu.
  const restaurantTz = useMemo(
    () => menuData.map(s => s.menu?.scheduleOption?.timezone).find(tz => !!tz) ?? null,
    [menuData],
  )

  // Item reference → the category it sits under, across EVERY menu (not just
  // the active tab) so a cart assembled before a tab switch still resolves.
  const categoryRefByPkg = useMemo(() => {
    const m = new Map<string, string>()
    for (const sec of menuData) for (const cat of sec.categories) for (const p of cat.mealPackages) m.set(p.reference, cat.reference)
    return m
  }, [menuData])

  /** Required notice for an item, in hours — null for everything without a rule. */
  // The category lead time protects the kitchen, so it is measured to the
  // FOOD-READY time: the selected time itself, or — on a shifted third-party
  // delivery — 30 minutes before it. Same helpers the server gate uses.
  const selShift = slotShiftMinutes(checkoutMenu?.scheduleOption, orderType)
  const selReadyTime = selTime ? readyTimeForSlot(selTime, selShift) : null
  function pkgLeadHours(pkg: FmPackage): number | null {
    return categoryLeadTimeHours(categoryRefByPkg.get(pkg.reference))
  }

  /**
   * True when this item cannot be had on the CURRENTLY selected slot.
   *
   * STAFF DIRECT ENTRY IS EXEMPT, and the exemption has to be stated HERE as
   * well as on the server. This same component serves both surfaces — the
   * customer page and /restaurant/orders/create?mode=direct-entry — so a
   * client-side block with no exemption would refuse staff at the card and the
   * server's exemption would never be reachable. Peter's ruling: the rule
   * protects the kitchen's prep time, and staff taking a phone order are the
   * kitchen.
   */
  function pkgLeadBlocked(pkg: FmPackage): boolean {
    if (isDirectEntry) return false
    const hours = pkgLeadHours(pkg)
    if (hours == null || nowTs == null || !selDate || !selReadyTime) return false
    return !isCategoryLeadSatisfied(hours, selDate, selReadyTime, new Date(nowTs), restaurantTz)
  }

  // ── THE DATE-CHANGE HOLE, CLOSED ──────────────────────────────────────────
  // DERIVED from (cart × selDate × selTime) rather than recomputed inside the
  // two date-setting functions that exist today. The hole this closes is that
  // the cart is cleared on a MENU change and never on a DATE change, so a
  // customer could pick a later date, add the item, move the date sooner and
  // check out. An event-driven check would close it for startOrder() and
  // confirmPicker() and reopen it the day somebody adds a third way to set the
  // date; this cannot go stale because it is not a check, it is a value.
  const cartLeadBreaches = useMemo(() => {
    if (isDirectEntry) return []   // see pkgLeadBlocked — staff are exempt
    if (nowTs == null || !selDate || !selReadyTime || cart.length === 0) return []
    const out: { lineId: string; name: string; hours: number }[] = []
    for (const line of cart) {
      const hours = categoryLeadTimeHours(categoryRefByPkg.get(line.pkg.reference))
      if (hours == null) continue
      if (!isCategoryLeadSatisfied(hours, selDate, selReadyTime, new Date(nowTs), restaurantTz)) {
        out.push({ lineId: line.lineId, name: line.pkg.name, hours })
      }
    }
    return out
  }, [isDirectEntry, cart, selDate, selReadyTime, nowTs, restaurantTz, categoryRefByPkg])

  // The slot in effect before the current one, offered back as "keep my
  // original date" when the change is what created the conflict. A ref, not
  // state: it must not itself trigger a re-render, and it is only ever read
  // inside an event handler.
  const prevSelRef = useRef<{ date: string; time: string } | null>(null)
  // Only worth offering when going back actually resolves the conflict.
  const prevSlotClearsConflict = useMemo(() => {
    const prev = prevSelRef.current
    if (!prev || nowTs == null || cartLeadBreaches.length === 0) return false
    const prevReady = readyTimeForSlot(prev.time, selShift)
    if (!prevReady) return false
    return cartLeadBreaches.every(b => isCategoryLeadSatisfied(b.hours, prev.date, prevReady, new Date(nowTs), restaurantTz))
  }, [cartLeadBreaches, nowTs, restaurantTz, selShift])

  function removeLeadBlockedItems() {
    const ids = new Set(cartLeadBreaches.map(b => b.lineId))
    setCart(prev => prev.filter(l => !ids.has(l.lineId)))
  }
  function restorePrevSlot() {
    const prev = prevSelRef.current
    if (!prev) return
    setSelDate(prev.date); setSelTime(prev.time)
    setTempDate(prev.date); setTempTime(prev.time)
  }

  // ── Is the chosen slot still bookable on this menu? (Peter, 2026-12-17) ──
  // slotProblem's verdict is isDateTimeBookable, the same call Place Order's gate makes, on the
  // scheduleOption shared.tsx builds with the gate's own builders, so this page and Place Order
  // cannot disagree. Before this, nothing re-checked the slot between picking it and Place Order:
  // a diner who picked a date on one menu and switched to a menu that does not serve it, or who
  // sat on the page while the slot crossed the menu's notice, found out at the payment step.
  // Three orders were lost that way on Dec 14-16 (Almost Home Navesink x2, Wax Paper Frogtown).
  // Not exempt for Direct Entry: the server applies the menu's own schedule to staff too.
  function slotProblemFor(menu: FmMenu | undefined, date: string, time: string, type: 'PICKUP' | 'DELIVERY', at: number): SlotProblem | null {
    const sch = menu?.scheduleOption
    if (!sch || !date || !time) return null
    return slotProblem(sch, date, time, new Date(at), slotShiftMinutes(sch, type))
  }
  // The CART's menu, against the latest clock tick (every minute, on returning to the tab, and
  // fresh when the cart or checkout opens). Only once there is a cart: before that the date bar
  // already shows the choice, and the menu switch / Add path below handles a menu change.
  const cartSlotProblem = useMemo(
    () => (nowTs == null || cart.length === 0 || !selDate || !selTime) ? null : slotProblemFor(checkoutMenu, selDate, selTime, orderType, nowTs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nowTs, cart.length, selDate, selTime, orderType, checkoutMenu],
  )
  /** Re-check on the real clock at a moment that matters (cart, checkout, Place Order). True when still fine. */
  function slotStillBookable(): boolean {
    if (cart.length === 0 || !selDate || !selTime) return true
    const now = Date.now()
    setNowTs(now)
    return !slotProblemFor(checkoutMenu, selDate, selTime, orderType, now)
  }
  /** "12:00 PM on Sat, Dec 19 now needs more notice; the earliest is 12:15 PM." */
  function slotProblemText(p: SlotProblem, menuName: string | undefined, date: string, time: string): string {
    const when = `${formatTime12(time)} on ${fmtDateShort(date)}`
    const head = p.kind === 'expired' ? `${when} now needs more notice`
      : p.kind === 'closed' ? `${menuName || 'This menu'} is no longer taking orders`
      : `${menuName || 'This menu'} isn't available ${formatTime12(time) && p.next?.date === date ? `at ${when}` : `on ${fmtDateShort(date)}`}`
    if (!p.next) return `${head}.`
    return `${head}; the earliest is ${p.next.date === date ? formatTime12(p.next.time) : `${fmtDateShort(p.next.date)} at ${formatTime12(p.next.time)}`}.`
  }
  function slotNextLabel(p: SlotProblem, date: string): string {
    if (!p.next) return ''
    return p.next.date === date ? formatTime12(p.next.time) : `${fmtDateShort(p.next.date)}, ${formatTime12(p.next.time)}`
  }
  /** One tap: move the order to the nearest bookable slot. */
  function applyNextSlot(p: SlotProblem | null) {
    if (!p?.next) return
    if (selDate && selTime) prevSelRef.current = { date: selDate, time: selTime }
    setSelDate(p.next.date); setSelTime(p.next.time)
    setTempDate(p.next.date); setTempTime(p.next.time)
    setNowTs(Date.now())
  }
  // Why the picker reopened by itself (a menu switch or Add on a menu that can't serve the slot).
  const [pickerNotice, setPickerNotice] = useState<string | null>(null)

  // Checkout funnel capture (abandonment tracking) — Direct Entry is a
  // restaurant admin placing on behalf of a customer, not a diner session, so
  // it's excluded entirely: no cookie, no capture calls, no prop passed down.
  // The id is scoped per restaurant (see getOrCreateFunnelSessionId) so it
  // never leaks between two restaurants visited in the same browser.
  const [funnelSessionId, setFunnelSessionId] = useState('')
  useEffect(() => {
    if (isDirectEntry || !fmRef) return
    setFunnelSessionId(getOrCreateFunnelSessionId(fmRef))
  }, [isDirectEntry, fmRef])

  const prefilledRef = useRef(false)
  useEffect(() => {
    if (prefilledRef.current || !presetOrderDate) return
    prefilledRef.current = true
    // Open the menus modal with the date pre-selected — user still picks
    // a time + (delivery/pickup) before clicking Start Order.
    setTempMenuIdx(activeMenuIdx)
    setTempDate(presetOrderDate)
    setTempType(resolveMenuType(menuData[activeMenuIdx]?.menu))
    setTempTime('')
    try {
      const d = new Date(presetOrderDate + 'T12:00:00')
      setCalYear(d.getFullYear()); setCalMonth(d.getMonth())
    } catch {}
    setMenusOpen(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetOrderDate])

  // ── Google Places loading ─────────────────────────────────────────────────
  useEffect(() => {
    if (typeof window === 'undefined') return
    if ((window as any).google?.maps?.places) { setPlacesLoaded(true); return }
    const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
    if (!key) return
    const script = document.createElement('script')
    script.src = `https://maps.googleapis.com/maps/api/js?key=${key}&libraries=places`
    script.async = true
    script.onload = () => setPlacesLoaded(true)
    document.head.appendChild(script)
  }, [])

  // ── Places Autocomplete init ───────────────────────────────────────────────
  useEffect(() => {
    if (!placesLoaded || !menusOpen || tempType !== 'DELIVERY') {
      autocompleteRef.current = null
      return
    }
    if (!addrInputRef.current) return
    const google = (window as any).google
    if (!google?.maps?.places) return
    const ac = new google.maps.places.Autocomplete(addrInputRef.current, {
      types: ['address'],
      componentRestrictions: { country: 'us' },
      fields: ['address_components', 'geometry', 'formatted_address'],
    })
    autocompleteRef.current = ac
    const listener = ac.addListener('place_changed', () => {
      const place = ac.getPlace()
      if (!place?.address_components) return
      const details = extractAddressComponents(place)
      setDeliveryAddrLine(place.formatted_address ?? '')
      setDeliveryAddrDetails(details)
      validateDeliveryAddr(details)
    })
    return () => { google.maps.event.removeListener(listener); autocompleteRef.current = null }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placesLoaded, menusOpen, tempType])

  // ── Auto-open menus modal on mount ────────────────────────────────────────
  useEffect(() => {
    if (!fmSlug || availDates.length === 0) return
    // When arriving from the calendar with a chosen date (?orderDate / ?date),
    // the query-param prefill effect above already opened the modal on that
    // date — don't clobber it with the next-available default.
    if (presetOrderDate) return
    prefillModalForMenu(activeMenuIdx)
    setMenusOpen(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── Prefill delivery from the customer's saved default address ─────────────
  // Runs once. Pulls the Disco address book and seeds the delivery fields with
  // the default (or first) address so it's pre-selected at checkout. Leaves the
  // fields blank for guests / customers with no saved address.
  const addrPrefilledRef = useRef(false)
  useEffect(() => {
    if (addrPrefilledRef.current) return
    if (deliveryAddrDetails || deliveryAddrLine) return
    addrPrefilledRef.current = true
    ;(async () => {
      try {
        const res = await fetch('/api/customer-addresses', { credentials: 'include' })
        if (!res.ok) return
        const d = await res.json()
        const list: any[] = Array.isArray(d.addresses) ? d.addresses : []
        const def = list.find(a => a.is_default) || list[0]
        if (!def) return
        setDeliveryAddrLine([def.address_line1, def.city, def.state, def.zipcode].filter(Boolean).join(', '))
        if (def.address_line2) setDeliveryAddr2(def.address_line2)
        if (def.delivery_instructions) setDeliveryInstr(def.delivery_instructions)
        const lat = def.latitude != null ? Number(def.latitude) : null
        const lng = def.longitude != null ? Number(def.longitude) : null
        if (lat != null && lng != null && !Number.isNaN(lat) && !Number.isNaN(lng)) {
          setDeliveryAddrDetails({ addressLine1: def.address_line1, city: def.city, state: def.state, zipcode: def.zipcode, latitude: lat, longitude: lng })
        }
      } catch { /* not logged in / no saved address — leave blank */ }
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Once the delivery modal is open and we have a prefilled default with
  // coordinates, validate it for this restaurant so the fee + ✓ show without
  // the customer re-entering anything. Fires at most once.
  const autoValidatedRef = useRef(false)
  useEffect(() => {
    if (autoValidatedRef.current) return
    if (!menusOpen || tempType !== 'DELIVERY') return
    if (!deliveryAddrDetails || addrValidated || addrValidating || !fmRef) return
    autoValidatedRef.current = true
    validateDeliveryAddr(deliveryAddrDetails)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menusOpen, tempType, deliveryAddrDetails, fmRef])

  // ── Address validation ────────────────────────────────────────────────────
  async function validateDeliveryAddr(details: AddrDetails) {
    if (!fmRef) return
    setAddrValidating(true); setAddrError(''); setAddrValidated(false)
    try {
      // FM contract (doordash.service.ts checkValidate): nested deliveryAddress
      // with lat/lng + deliveryInstructions, plus restaurantReference and the
      // selected menuReference. (Endpoint stays /public-api/delivery/validate —
      // FM's Expedite/Dlivrd dispatch path.)
      const res = await fetch('/api/order/validate-address', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deliveryAddress: {
            addressLine1: details.addressLine1,
            addressLine2: deliveryAddr2 || '',
            city: details.city,
            state: details.state,
            zipcode: details.zipcode,
            latitude: details.latitude,
            longitude: details.longitude,
            deliveryInstructions: deliveryInstr || '',
          },
          restaurantReference: fmRef,
          menuReference: menuData[tempMenuIdx]?.menu?.reference,
        }),
      })
      const data = await res.json()
      if (res.ok && data.error == null && data.valid !== false) {
        setAddrValidated(true)
      } else {
        setAddrError('Delivery not available at this address')
      }
    } catch {
      setAddrError('Could not validate address')
    } finally {
      setAddrValidating(false)
    }
  }

  // ── Menus modal handlers ──────────────────────────────────────────────────
  function getMenuNextAvail(menu: FmMenu): string {
    if (!menu.scheduleOption) return ''
    const dates = computeDates(menu.scheduleOption)
    if (!dates[0]) return ''
    return `${fmtDateShort(dates[0])} (next available)`
  }

  // Pre-fill the menus modal for menu `idx`: the type from THAT menu's settings
  // (keeping `prefer` only if the menu offers it), its first bookable date for that
  // type (or `keep.date` while still bookable) and the first time on it (or
  // `keep.time` while still offered). Every path that opens the modal uses this, so
  // page load and item click start identically.
  function prefillModalForMenu(idx: number, prefer?: 'PICKUP' | 'DELIVERY' | null, keep?: { date?: string; time?: string }) {
    const menu = menuData[idx]?.menu
    const type = resolveMenuType(menu, prefer)
    const sch = menu?.scheduleOption
    const dates = sch ? computeDates(sch, type) : []
    const date = keep?.date && (!sch || dates.includes(keep.date)) ? keep.date : (dates[0] ?? keep?.date ?? '')
    const times = sch && date ? computeTimes(sch, date, type) : []
    const time = keep?.time && times.includes(keep.time) ? keep.time : (times[0] ?? '')
    setTempMenuIdx(idx)
    setTempType(type)
    setTempDate(date)
    setTempTime(time)
    if (date) {
      const d = new Date(date + 'T12:00:00')
      setCalYear(d.getFullYear()); setCalMonth(d.getMonth())
    }
  }

  function applyMenuSelection(idx: number) {
    prefillModalForMenu(idx)
    setAddrValidated(false); setAddrError('')
    setCalOpen(false)
  }

  // Selecting a menu that differs from what's already in the cart would
  // orphan those items (one menu per order — see addItemWithConfig's guard).
  // Warn and let the customer choose, rather than silently leaving the cart
  // pointed at a menu they're no longer looking at, or silently discarding it.
  function selectMenuInModal(idx: number) {
    const targetRef = menuData[idx]?.menu?.reference
    if (cart.length > 0 && targetRef !== cart[0].menuReference) {
      setPendingMenuSwitchIdx(idx)
      return
    }
    applyMenuSelection(idx)
  }

  function confirmMenuSwitch() {
    if (pendingMenuSwitchIdx == null) return
    setCart([])
    applyMenuSelection(pendingMenuSwitchIdx)
    setPendingMenuSwitchIdx(null)
  }

  /** If menu `idx` can't serve the chosen slot, reopen the picker on that menu and say why. */
  function reopenPickerIfSlotUnavailable(idx: number): boolean {
    const menu = menuData[idx]?.menu
    if (!hasSelection || !selDate || !selTime || !menu) return false
    const p = slotProblemFor(menu, selDate, selTime, orderType, Date.now())
    if (!p) return false
    openMenus(idx)
    setPickerNotice(p.kind === 'expired'
      ? `${formatTime12(selTime)} on ${fmtDateShort(selDate)} now needs more notice. Choose a new time.`
      : `${menu.name} isn't available ${p.next?.date === selDate ? `at ${formatTime12(selTime)} on` : 'on'} ${fmtDateShort(selDate)}. Choose a date and time for this menu.`)
    return true
  }
  // A menu tab. Reopens the picker when the tab's menu can't serve the chosen slot, unless the
  // cart holds another menu's items: then the diner is only browsing, and Add (below) asks.
  function switchMenuTab(i: number) {
    setActiveMenuIdx(i)
    const ref = menuData[i]?.menu?.reference
    if (cart.length === 0 || cart[0].menuReference === ref) reopenPickerIfSlotUnavailable(i)
  }

  function cancelMenuSwitch() {
    setPendingMenuSwitchIdx(null)
  }

  function openMenus(idx: number = activeMenuIdx) {
    // Before any Start Order there is no customer choice to keep: the menu's own
    // settings decide, exactly as on page load. After one, the committed type,
    // date and time are kept where this menu still offers them.
    // `idx`: a tab switch opens it on the tab just chosen, before activeMenuIdx has re-rendered.
    prefillModalForMenu(idx, hasSelection ? orderType : null, hasSelection ? { date: selDate, time: selTime } : undefined)
    setTempHeadcount(headcount != null ? String(headcount) : '')
    setDeliveryAddrLine('')
    setDeliveryAddrDetails(null)
    setDeliveryAddr2(''); setDeliveryInstr('')
    setAddrValidated(false); setAddrError('')
    setCalOpen(false)
    setMenusOpen(true)
  }

  function closeMenus() { setMenusOpen(false); setCalOpen(false); pendingItemRef.current = null; setPendingMenuSwitchIdx(null); setPickerNotice(null) }

  function openCalendar() {
    if (!dateButtonRef.current) return
    const rect = dateButtonRef.current.getBoundingClientRect()
    const CAL_HEIGHT = 290
    const spaceBelow = window.innerHeight - rect.bottom - 6
    const top = spaceBelow >= CAL_HEIGHT ? rect.bottom + 6 : rect.top - CAL_HEIGHT - 6
    setCalPos({ top, left: rect.left })
    setCalOpen(true)
  }

  function handleDateSelect(d: string) {
    setTempDate(d)
    const firstTime = mMenuSched ? (computeTimes(mMenuSched, d, tempType)[0] ?? '') : ''
    setTempTime(firstTime)
    setCalOpen(false)
  }

  function prevMonth() {
    if (calMonth === 0) { setCalYear(y => y - 1); setCalMonth(11) }
    else setCalMonth(m => m - 1)
  }
  function nextMonth() {
    if (calMonth === 11) { setCalYear(y => y + 1); setCalMonth(0) }
    else setCalMonth(m => m + 1)
  }

  const canStartOrder = !!tempDate && !!tempTime && mMenuAvail.includes(tempType) && (tempType !== 'DELIVERY' || addrValidated)

  function startOrder() {
    if (!canStartOrder) return
    setActiveMenuIdx(tempMenuIdx)
    // Remember the slot being replaced, so a date change that strands a
    // lead-time item can offer to go back to it rather than only to drop it.
    if (selDate && selTime && (selDate !== tempDate || selTime !== tempTime)) prevSelRef.current = { date: selDate, time: selTime }
    setSelDate(tempDate)
    setSelTime(tempTime)
    setOrderType(tempType)
    {
      const n = parseInt(tempHeadcount, 10)
      setHeadcount(!isNaN(n) && n > 0 ? n : null)
    }
    if (tempType === 'DELIVERY' && deliveryAddrDetails) {
      setAddr({
        line1: deliveryAddrDetails.addressLine1,
        line2: deliveryAddr2,
        city: deliveryAddrDetails.city,
        state: deliveryAddrDetails.state,
        zip: deliveryAddrDetails.zipcode,
        lat: deliveryAddrDetails.latitude,
        lng: deliveryAddrDetails.longitude,
        instructions: deliveryInstr,
      })
    }
    setHasSelection(true)
    const pending = pendingItemRef.current
    if (pending) {
      pendingItemRef.current = null
      handleAddClickInner(pending)
    }
    closeMenus()
  }

  // ── Legacy picker (kept) ──────────────────────────────────────────────────
  function openPicker() { openMenus() }
  function confirmPicker() {
    if (!tempDate || !tempTime || !mMenuAvail.includes(tempType)) return
    if (selDate && selTime && (selDate !== tempDate || selTime !== tempTime)) prevSelRef.current = { date: selDate, time: selTime }
    setSelDate(tempDate); setSelTime(tempTime); setOrderType(tempType)
    setHasSelection(true); setPickerOpen(false)
  }
  function closePicker() { setPickerOpen(false) }

  // ── Pricing ───────────────────────────────────────────────────────────────
  // Routed through lib/pricing helpers so cart subtotal, service charge,
  // tip, and the FM checkout payload all use one source of truth. Math
  // is unchanged from the previous inline version — verified against
  // Pudding × 1 / Pudding × 2 test orders (FM scales addon.count by
  // meal.count server-side; our `unitPrice × quantity` was already
  // correct for that). See lib/pricing/cart.ts and docs/fm-cart-
  // checkout-reconciliation.md § 7.
  const subtotal = cartSubtotal(cart.map(i => ({
    price: i.pkg.price,
    count: i.quantity,
    addOns: i.addOns,
  })))
  // Restaurant-funded promos reduce the subtotal pre-charge — every subtotal-
  // derived amount (tip, service charge, and via the preview below: tax/fee/
  // delivery) must price off THIS, never off raw `subtotal`. Disco-funded promos
  // charge in full and credit back after, so they never touch this base. The
  // discount dollar amount itself comes straight from /api/promo/validate
  // (the same r2(subtotal × pct/100) formula lib/promo-pricing.ts uses), so this
  // stays in sync even before the debounced server preview below lands.
  const discountedSubtotal = Math.max(0, subtotal - (summaryPromo?.fundedBy === 'restaurant' ? summaryPromo.discountAmount : 0))
  // activeTip is already in PERCENTAGE POINTS (presets 10/15/20, custom
  // (dollars/discountedSubtotal)*100, default tipsPrice ?? 15). computeTip divides
  // by 100 internally, so pass activeTip directly — the prior `* 100`
  // double-scaled it (15 → 1500 → $15 tip on a $1 subtotal, the 100× bug). The
  // tip amount itself is never discounted — only its % base is.
  const tipAmt = computeTip({ base: discountedSubtotal, pct: activeTip })
  const svcPct = checkoutSettings?.serviceCharge ?? 0
  const svcAmt = computeServiceCharge(discountedSubtotal, svcPct)
  const clientTotal = computeGrandTotal({ subtotal: discountedSubtotal, serviceCharge: svcAmt, tip: tipAmt })
  const belowMin = minOrder > 0 && subtotal < minOrder && cart.length > 0

  // ── Pricing preview (taxes & fees before checkout) ─────────────────────────
  // FM has no client-side tax/fee math, so we POST /orders/init (the SAME public
  // endpoint + payload CheckoutDrawer uses) to get FM's server-computed
  // subtotal/tax/fee/delivery/total and show them in the Order Summary BEFORE the
  // user opens the drawer. Best-effort: any failure silently falls back to
  // "Calculated at checkout" (never a guessed amount). The orderRef FM returns
  // here is DISPLAY-ONLY and is intentionally never read/stored — CheckoutDrawer
  // always runs its own fresh init to mint the orderRef it actually places.
  //
  // This same request also DOES feed the checkout funnel capture now (funnelStage
  // CHECKOUT_READY, see the dto below and lib/checkout-funnel.ts) — that's a
  // Disco-only field the /api/order/init route reads and strips before ever
  // touching FM, so it doesn't change what "display-only, never read/stored"
  // means for the pricing data above: the orderRef is still ignored client-side,
  // this is only recording that a checkout-ready cart existed at this moment.
  const [pricingPreview, setPricingPreview] = useState<{ subtotal: number | null; tax: number; fee: number; deliveryFee: number | null; total: number | null; freeDeliveryWaived?: number | null } | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const previewAbortRef = useRef<AbortController | null>(null)
  const previewDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const previewSeqRef = useRef(0)

  // Stable fingerprint of the cart so the effect re-fires on any qty/add-on edit.
  const cartKey = useMemo(
    () => cart.map(i => `${i.pkg.reference}:${i.quantity}:${i.addOns.map(a => `${a.reference}x${a.count}`).join(',')}`).join('|'),
    [cart],
  )

  // Conditions to preview: ≥1 item, date + time chosen, and for DELIVERY a
  // validated, committed address (lat/lng present — that's what the payload
  // needs). Logged-out users are fine: /orders/init is public (no auth).
  const canPreview = !!fmRef && cart.length > 0 && !!selDate && !!selTime &&
    // A cart holding an item the chosen date cannot support must not reach
    // checkout. The server refuses it anyway (isNativeDateTimeValid), but being
    // stopped at the pay screen after entering a card is a worse way to learn.
    cartLeadBreaches.length === 0 &&
    !cartSlotProblem &&
    (orderType === 'PICKUP' || (addrValidated && !!addr.line1 && addr.lat != null && addr.lng != null))

  // ── Checkout funnel capture: pure-client transitions ───────────────────────
  // date/time selected and item-added/cart-modified never touch the server on
  // their own (unlike the preview call above) — this is the "lightweight
  // endpoint" leg of capture (/api/checkout-funnel/track). Effect-driven
  // rather than instrumented at each commit call site (startOrder,
  // confirmPicker, addItemWithConfig, incrementLine, the reorder-cart
  // rebuild, …) so every path that sets these values is covered uniformly.
  // Fire-and-forget: postFunnelStage never blocks or throws into the UI.
  useEffect(() => {
    if (isDirectEntry || !funnelSessionId || !fmRef || !selDate || !selTime) return
    postFunnelStage({ sessionId: funnelSessionId, restaurantReference: fmRef, stage: 'DATE_TIME_SELECTED', fulfillmentType: orderType, selectedOrderDate: selDate, selectedOrderTime: selTime, menuReference: checkoutMenu?.reference ?? null })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDirectEntry, funnelSessionId, fmRef, selDate, selTime, orderType])

  // "Cart modified" collapses into the same ITEM_ADDED stage as "first item
  // added" — see checkout-funnel-shared.ts's comment for why. Debounced like
  // the pricing preview above so rapid qty +/- clicks collapse into one write.
  useEffect(() => {
    if (isDirectEntry || !funnelSessionId || !fmRef || cart.length === 0) return
    const t = setTimeout(() => {
      postFunnelStage({
        sessionId: funnelSessionId,
        restaurantReference: fmRef,
        stage: 'ITEM_ADDED',
        fulfillmentType: orderType,
        menuReference: cart[0]?.menuReference ?? null,
        cartValueCents: Math.round(subtotal * 100),
        itemCount: cart.reduce((s, i) => s + i.quantity, 0),
      })
    }, 800)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDirectEntry, funnelSessionId, fmRef, cartKey])

  // Cancel any pending debounce + in-flight fetch and invalidate late responses.
  function cancelPreview() {
    previewSeqRef.current++ // any outstanding response is now ignored
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
    if (previewDebounceRef.current) { clearTimeout(previewDebounceRef.current); previewDebounceRef.current = null }
    setPreviewLoading(false)
  }

  async function previewPricing() {
    const seq = ++previewSeqRef.current
    const controller = new AbortController()
    previewAbortRef.current = controller
    setPreviewLoading(true)

    // Build the EXACT DTO CheckoutDrawer's init sends (buildCheckoutDto's init
    // branch): base payload + tips + tipsType + taxExempt:false.
    const fmAddr = {
      addressLine1: addr.line1,
      addressLine2: addr.line2 || '',
      city: addr.city,
      state: addr.state,
      zipcode: addr.zip,
      latitude: addr.lat ?? undefined,
      longitude: addr.lng ?? undefined,
      deliveryInstructions: addr.instructions || '',
    }
    const dto = {
      ...buildCheckoutPayload({
        restaurantRef: fmRef!,
        cart: cart.map(i => ({ reference: i.pkg.reference, name: i.pkg.name, price: i.pkg.price, count: i.quantity, addOns: i.addOns, note: i.note, menuReference: i.menuReference })),
        orderType,
        orderDate: selDate,
        orderTime: selTime,
        deliveryAddress: orderType === 'DELIVERY' ? fmAddr : undefined,
        headcount,
      }),
      tips: tipAmt,
      // FM TipsType is CUSTOM (fixed $) | PERCENTAGE; a $ tip is CUSTOM, none is PERCENTAGE 0.
      tipsType: tipAmt > 0 ? 'CUSTOM' : 'PERCENTAGE',
      taxExempt: false,
      // Restaurant-funded promo only — 'disco'-funded charges full price and
      // credits back after, so the server must never discount it pre-charge.
      // serviceChargePct travels with it so an FM-backed restaurant's preview
      // can run the same self-check placement uses (lib/promo-apply.ts) — the
      // client-known percentage, not a value derived server-side from FM's
      // rounded dollar amount, which can round differently (see that file).
      ...(summaryPromo?.fundedBy === 'restaurant' ? { restaurantPromoCode: summaryPromo.code, serviceChargePct: svcPct, userEmail: user?.email || undefined } : {}),
      // Checkout funnel capture (Disco-only — stripped by /api/order/init before
      // it ever reaches FM/native pricing). Skipped for Direct Entry (no cookie
      // exists there at all — see the funnelSessionId effect above).
      ...(!isDirectEntry && funnelSessionId ? {
        funnelSessionId,
        funnelStage: 'CHECKOUT_READY' as const,
        funnelCartValueCents: Math.round(subtotal * 100),
        funnelItemCount: cart.reduce((s, i) => s + i.quantity, 0),
        funnelFulfillmentType: orderType,
      } : {}),
    }

    try {
      const res = await fetch('/api/order/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(dto),
        signal: controller.signal,
      })
      const data = await res.json()
      // Stale (a newer change superseded this) or aborted → drop silently.
      if (controller.signal.aborted || seq !== previewSeqRef.current) return
      if (!res.ok) {
        // eslint-disable-next-line no-console
        console.warn('[pricingPreview] init failed', data?.error || res.status)
        setPricingPreview(null)
        return
      }
      // NOTE: data.data.orderReference is DELIBERATELY ignored — the preview
      // orderRef must never be reused for the real order. CheckoutDrawer inits
      // its own. We only read the priced money below.
      const money = extractPreviewMoney(data)
      const meaningful = money.total != null || money.subtotal != null || money.tax > 0 || money.fee > 0
      if (!meaningful) { setPricingPreview(null); return }
      // A Disco "Free delivery" promotion priced in (priceNativeFmDto's freeDelivery sibling).
      const fd = data?.freeDelivery
      setPricingPreview({ ...money, freeDeliveryWaived: fd?.applied && typeof fd.waivedFee === 'number' ? fd.waivedFee : null })
    } catch (err: any) {
      if (err?.name === 'AbortError') return // superseded by a fresh debounce
      // eslint-disable-next-line no-console
      console.warn('[pricingPreview] error', err)
      setPricingPreview(null)
    } finally {
      if (seq === previewSeqRef.current) setPreviewLoading(false)
      if (previewAbortRef.current === controller) previewAbortRef.current = null
    }
  }

  // Watch the inputs FM prices on. On ANY change: invalidate the old preview
  // immediately (no stale taxes), cancel in-flight work, then — if eligible —
  // show the loading state and debounce 800ms before firing one init.
  useEffect(() => {
    setPricingPreview(null)
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
    if (previewDebounceRef.current) clearTimeout(previewDebounceRef.current)

    if (!canPreview) { setPreviewLoading(false); return }

    setPreviewLoading(true)
    previewDebounceRef.current = setTimeout(() => { previewPricing() }, 800)
    return () => { if (previewDebounceRef.current) clearTimeout(previewDebounceRef.current) }
    // tipAmt is intentionally NOT a dep: tax/fees don't depend on tip, and the
    // displayed Total folds in the live tip client-side (see previewTotal).
    // summaryPromo?.code IS a dep — applying/clearing a restaurant-funded promo
    // must re-price tax/fee/delivery off the (now different) discounted base.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartKey, selDate, selTime, orderType, addrValidated, addr.line1, addr.lat, addr.lng, summaryPromo?.code, summaryPromo?.fundedBy])

  // Derived display values. previewTaxesFees = FM fee + tax; it still backs the
  // total, but the two are now SHOWN as separate Taxes / Fees rows (mirroring the
  // drawer and the receipt), already priced off the discounted subtotal once a
  // restaurant-funded promo is applied — see previewPricing's DTO above). Total
  // is built from parts + the LIVE tip so changing the tip updates it instantly
  // without re-firing init. discountedSubtotal (not pricingPreview.subtotal,
  // which is always the RAW subtotal — same as the Subtotal display line) is
  // the base here so Total = Subtotal − Discount + everything else, matching
  // the itemized list exactly, never a second independent subtraction.
  const previewTaxesFees = pricingPreview ? pricingPreview.fee + pricingPreview.tax : null
  const previewDelivery = pricingPreview ? pricingPreview.deliveryFee : null
  const previewTotal = pricingPreview
    ? discountedSubtotal + (previewTaxesFees ?? 0)
        + (orderType === 'DELIVERY' ? (previewDelivery ?? 0) : 0) + svcAmt + tipAmt
    : null

  // ── Cart helpers ──────────────────────────────────────────────────────────
  // cartQty sums across all configurations of the same package, since the
  // menu badge just wants "is this package in the cart".
  const cartQty = (ref: string) => cart
    .filter(i => i.pkg.reference === ref)
    .reduce((s, i) => s + i.quantity, 0)
  const cartCount = cart.reduce((s, i) => s + i.quantity, 0)

  // ── Live inventory cap (Max Inventory Per Day) ────────────────────────────
  // Remaining stock per capped item, refetched whenever the selected order
  // date changes so the cap always reflects THAT date's availability. Purely
  // a UX cap on the quantity selector — the checkout-time atomic check
  // (lib/order/native-inventory.ts) remains the real enforcement, since stock
  // can still change between this read and payment. Items with no cap set
  // never appear here and are never limited.
  const [remainingByRef, setRemainingByRef] = useState<Record<string, number>>({})
  const cappedRefs = useMemo(
    () => menuData.flatMap(s => s.categories.flatMap(c => c.mealPackages))
      .filter(p => p.maxInventoryPerDay != null).map(p => p.reference),
    [menuData],
  )
  useEffect(() => {
    if (cappedRefs.length === 0 || !selDate) { setRemainingByRef({}); return }
    let cancelled = false
    fetch(`/api/order/item-availability?refs=${cappedRefs.join(',')}&date=${selDate}`)
      .then(r => r.ok ? r.json() : { remaining: {} })
      .then(d => { if (!cancelled) setRemainingByRef(d?.remaining || {}) })
      .catch(() => { if (!cancelled) setRemainingByRef({}) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cappedRefs.join(','), selDate])
  // How many MORE of this package the customer may still add — null = no cap
  // (unaffected), Infinity-like (skip entirely) when the cap hasn't loaded
  // yet so the fetch never blocks adding an item before it resolves.
  function remainingToAdd(pkg: FmPackage): number | null {
    if (pkg.maxInventoryPerDay == null) return null
    const rem = remainingByRef[pkg.reference]
    if (rem == null) return null
    return Math.max(0, rem - cartQty(pkg.reference))
  }
  // Mirrors CheckoutDrawer's canProceed (now that the drawer has no in-drawer
  // review step, the trigger has to gate on date + time + delivery address
  // upstream instead of the drawer rendering a "complete your selections"
  // fallback).
  // Online ordering paused → no checkout, regardless of cart/date/etc.
  const orderingPaused = restaurantSettings?.onlineOrderingAllowed === false
  const announcement = (restaurantSettings?.announcement || '').trim()
  // The committed type isn't one the cart's menu offers. The picker can no longer
  // produce this; it's the backstop, and it's shown (summary + checkout) before the
  // customer types anything rather than refused by the server at Place Order.
  const checkoutTypeMismatch = hasSelection && !checkoutTypes.includes(orderType)
  const canCheckout = !orderingPaused && cart.length > 0 && !belowMin && !!selDate && !!selTime &&
    // Backstop for the picker: never send an order type the cart's menu doesn't offer.
    !checkoutTypeMismatch &&
    // An item whose category needs more notice than the chosen date gives blocks
    // checkout outright, not just the pricing preview — these are two separate
    // gates and canPreview does not feed this one. The server refuses the order
    // either way (isNativeDateTimeValid); being refused AFTER entering a card is
    // a worse way to find out. The conflict banner is on screen saying why.
    cartLeadBreaches.length === 0 &&
    // The chosen slot must still be bookable on the cart's menu (slotProblem, the gate's own check).
    !cartSlotProblem &&
    (orderType === 'PICKUP' || (!!addr.line1 && addr.lat != null && addr.lng != null))

  // ── Desktop sidebar: keep "Continue to Checkout" on screen ───────────────
  // The cart card scrolls internally and the checkout button sits below it.
  // A fixed CSS cap (calc(100vh - 160px)) ignored where the card actually
  // starts — the sticky offset (68/106px), the restaurant header above it
  // before the page scrolls, and the floating "Ask Disco" pill in the
  // bottom-right — so with a long cart the button landed partly or fully
  // below the fold, or under the pill. Instead, size the card from the live
  // geometry: whatever space is left between the card's top and the bottom of
  // the viewport, minus the button, minus the pill when it overlaps this
  // column. Written straight to the DOM (no React state) so scrolling doesn't
  // re-render this whole component every frame.
  const cartCardRef = useRef<HTMLDivElement>(null)
  const cartCtaRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (isMobileViewport !== false) return
    let raf = 0
    const fit = () => {
      raf = 0
      const card = cartCardRef.current
      if (!card) return
      const vh = window.innerHeight
      const cardRect = card.getBoundingClientRect()
      const cta = cartCtaRef.current
      const ctaSpace = cta ? cta.offsetHeight + 10 /* card marginBottom */ : 0
      let bottomReserve = 16
      const pill = document.querySelector('.disco-ask-btn') as HTMLElement | null
      if (pill) {
        const p = pill.getBoundingClientRect()
        if (p.height > 0 && p.left < cardRect.right && p.right > cardRect.left) {
          bottomReserve = Math.max(bottomReserve, vh - p.top + 12)
        }
      }
      // Never size for a top above the sticky offset: at the very end of the
      // page the column's bottom edge pushes the sticky block upward, and
      // growing the card then would only push its header further off-screen.
      const stickyTop = parseFloat(getComputedStyle(card.parentElement || card).top) || 0
      const avail = Math.floor(vh - Math.max(cardRect.top, stickyTop) - ctaSpace - bottomReserve)
      card.style.maxHeight = `${Math.max(100, avail)}px`
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(fit) }
    fit()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    // Layout above the sidebar can shift after mount (images, banners).
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    ro?.observe(document.body)
    return () => {
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      ro?.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [isMobileViewport, hasSelection, cart.length, menuData.length])

  // GA funnel: checkout drawer opened. Fires once per open (covers both the
  // desktop and mobile "Continue to Checkout" buttons). Skips Direct Entry —
  // those are internal restaurant orders, not customer funnel data.
  useEffect(() => {
    if (!checkoutOpen || isDirectEntry) return
    trackEvent('checkout_opened', {
      restaurant_name: restaurant.name,
      restaurant_slug: slug,
      item_count: cartCount,
      subtotal,
    })
    // Intentionally only re-runs on open/close toggle, not on cart edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkoutOpen])
  // Subtotal/total are already shown in the order summary above the button, so
  // the label is just the action.
  const ctaLabel = orderingPaused ? 'Not accepting online orders'
    : cartSlotProblem ? 'Choose a new time'
    : cartLeadBreaches.length > 0 ? `Not available for ${fmtDateShort(selDate)}`
    : cartCount > 0 ? 'Continue to Checkout' : 'Browse Menu → Start Order'

  // Login gate: only the checkout action requires auth. Direct Entry (restaurant
  // admin placing on behalf of a customer) is never gated. When logged out, open
  // the auth modal with a pending action that resumes checkout after sign-in.
  function proceedToCheckout(closeMobileCart: boolean) {
    if (!canCheckout) return
    // Checkout opens: re-check the slot on the real clock (the minute tick may be up to 60s old).
    if (!slotStillBookable()) return
    cancelPreview()
    if (closeMobileCart) setMobileCartOpen(false)
    setCheckoutOpen(true)
  }
  function startCheckout(closeMobileCart: boolean) {
    if (!canCheckout) return
    if (!slotStillBookable()) return
    if (!user && !isDirectEntry) {
      // 'signup', not 'login': at checkout the first-time customer is the common
      // case — most people ordering catering from a restaurant's page have never
      // used Disco Cater. Log In stays one click away in the modal's own tabs.
      // Every OTHER entry point (GlobalHeader, fullmap, FavoriteHeart, the ?login
      // query param) deliberately still opens on 'login': someone who clicked
      // "Log In" wants Log In.
      openAuthModal(() => proceedToCheckout(closeMobileCart), 'signup')
      return
    }
    proceedToCheckout(closeMobileCart)
  }

  function genLineId(): string {
    return Math.random().toString(36).slice(2) + Date.now().toString(36)
  }

  // Config signature so the same package with the same modifier + note
  // selection merges into one line, but Half Tray vs Full Tray of the
  // same package stay separate.
  function configSig(addOns: CartAddOn[], note?: string): string {
    const sig = [...addOns].sort((a, b) => a.reference.localeCompare(b.reference))
      .map(a => `${a.reference}:${a.count}`).join('|')
    return `${sig}::${note || ''}`
  }

  const SEPARATE_MENU_MESSAGE =
    "This item is on a different menu than what's already in your cart — orders can only include items from one menu at a time. Start a new order, or remove the existing items to add this one."

  function addItemWithConfig(pkg: FmPackage, addQty: number, addOns: CartAddOn[], note: string | undefined, unitPrice: number) {
    const menuReference = activeMenu?.reference || 'disco-catering'
    const sig = configSig(addOns, note)
    const isNewLine = cart.findIndex(x => x.pkg.reference === pkg.reference && configSig(x.addOns, x.note) === sig) < 0
    // One menu per order — cross-menu ordering isn't supported yet (planned
    // eventually, too risky to allow now). Block adding from a menu that
    // differs from whatever's already in the cart, regardless of whether
    // delivery methods happen to agree — this makes the cart's menu
    // unambiguous BY CONSTRUCTION (every line ties back to the exact same
    // menu reference), not by a "first item wins" collapse that a second,
    // differently-configured same-method menu could still slip past (e.g.
    // one pickup+delivery, one pickup-only). Checked before dispatching
    // setCart, rather than inside its updater — that updater must stay a
    // pure function of prev state, not fire a second setState as a side
    // effect.
    if (isNewLine && cart.length > 0 && menuReference !== cart[0].menuReference) {
      // Telemetry: this rule is stricter than the delivery-method-mismatch rule
      // it replaced, so it's expected to fire more often on FM-backed multi-menu
      // restaurants. The block is pure client state otherwise (no server call at
      // all) — without this there'd be no way to tell whether it's protecting
      // against a real mistake or just generating friction. GA4 (trackEvent),
      // same path checkout_opened/checkout_completed already use — no new
      // analytics plumbing.
      trackEvent('menu_block_shown', {
        restaurant_name: restaurant.name,
        restaurant_slug: slug,
        cart_menu_name: menuData.find(s => s.menu.reference === cart[0].menuReference)?.menu?.name || cart[0].menuReference,
        attempted_menu_name: activeMenu?.name || menuReference,
      })
      setCartBlockMessage(SEPARATE_MENU_MESSAGE)
      setTimeout(() => setCartBlockMessage(''), 8000)
      return
    }
    setCart(prev => {
      const i = prev.findIndex(x => x.pkg.reference === pkg.reference && configSig(x.addOns, x.note) === sig)
      if (i >= 0) {
        const n = [...prev]
        n[i] = { ...n[i], quantity: n[i].quantity + addQty }
        return n
      }
      return [...prev, { lineId: genLineId(), pkg, quantity: addQty, note, addOns, unitPrice, menuReference }]
    })
  }

  function incrementLine(lineId: string, delta: number) {
    setCart(prev => prev
      .map(i => {
        if (i.lineId !== lineId) return i
        const next = i.quantity + delta
        // Respect the item's minimum quantity here too, or the cart stepper would
        // undo the modal's floor — a min-4 Side could be walked down to 1 after
        // being added correctly. "−" is also the only remove affordance on a cart
        // line (there is no separate trash control), so from the minimum it must
        // REMOVE the line rather than stop at it; what it must never do is leave an
        // invalid quantity between 1 and min-1.
        const min = Number(i.pkg.minQuantity)
        const floor = Number.isFinite(min) && min > 1 ? Math.trunc(min) : 1
        if (delta < 0 && next < floor) return { ...i, quantity: 0 }
        return { ...i, quantity: next }
      })
      .filter(i => i.quantity > 0))
  }

  // ── Reorder reconstruction ──────────────────────────────────────────────────
  // After the (server-loaded) menu is available, rebuild the cart from a
  // 'disco_reorder' stash by name-matching against the live menu — references
  // aren't in FM's order response. Date/time are intentionally NOT pre-set; the
  // diner picks them as normal and the reordered cart reveals once they do.
  useEffect(() => {
    if (reorderRef.current) return
    reorderRef.current = true
    let raw: string | null = null
    try { raw = sessionStorage.getItem('disco_reorder') } catch {}
    if (!raw) return
    try { sessionStorage.removeItem('disco_reorder') } catch {} // one-time use
    let stash: ReorderStash
    try { stash = JSON.parse(raw) } catch { return }

    // Guard against stale data from a different restaurant.
    const stashedSlug = (stash.restaurantSlug || '').toLowerCase().trim()
    const curSlugs = [slug, fmSlug].filter(Boolean).map(s => String(s).toLowerCase().trim())
    if (!stashedSlug || !curSlugs.includes(stashedSlug)) return

    const items = Array.isArray(stash.items) ? stash.items : []
    if (items.length === 0) return

    const norm = (x: string) => (x || '').toLowerCase().trim()
    const allPkgs = menuData.flatMap(s => s.categories.flatMap(c => c.mealPackages))

    let matched = 0
    for (const item of items) {
      const pkg = allPkgs.find(p => norm(p.name) === norm(item.name))
      if (!pkg) continue // renamed/removed package → miss
      matched++
      const addOns: CartAddOn[] = []
      let extra = 0
      for (const sa of item.addOns ?? []) {
        let hit: { a: FmAddOn; groupRef: string } | null = null
        for (const g of pkg.extraItemsGroups ?? []) {
          const a = g.addOns.find(x => norm(x.name) === norm(sa.name))
          if (a) { hit = { a, groupRef: g.reference }; break }
        }
        if (!hit) continue // add-on gone → add the package without it
        const count = sa.count && sa.count > 0 ? sa.count : 1
        addOns.push({ reference: hit.a.reference, name: hit.a.name, price: hit.a.price, count, extraItemsGroupReference: hit.groupRef })
        extra += hit.a.price * count
      }
      // Reorder rebuilds a cart from a PAST order and skips the add modal, so the
      // stashed count can predate a minimum the restaurant has since raised. Lift
      // it to the current minimum rather than re-adding a quantity that can no
      // longer be fulfilled (and that the server would now refuse at placement).
      const stashedQty = item.count && item.count > 0 ? item.count : 1
      const pkgMin = Number(pkg.minQuantity)
      const qty = Number.isFinite(pkgMin) && pkgMin > 1 ? Math.max(Math.trunc(pkgMin), stashedQty) : stashedQty
      addItemWithConfig(pkg, qty, addOns, item.comment || undefined, pkg.price + extra)
    }

    const total = items.length
    const msg = matched === 0
      ? "We couldn't match your previous order to the current menu."
      : matched < total
        ? `${matched} of ${total} items added — some items may no longer be available.`
        : 'Your previous order has been added to your cart.'
    setReorderToast(msg)
    setTimeout(() => setReorderToast(''), 6000)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── Add-ons modal helpers ─────────────────────────────────────────────────
  function handleAddClickInner(pkg: FmPackage) {
    setAddOnsPkg(pkg)
    const groups = pkg.extraItemsGroups ?? []
    const init: Record<string, Record<string, number>> = {}
    groups.forEach(g => { const m: Record<string, number> = {}; g.addOns.forEach(a => { m[a.reference] = 0 }); init[g.reference] = m })
    // Open AT the item's minimum, not at 1 — the customer should never have to
    // discover the floor by being refused. Mirrors how the group picker opens with
    // its requirement already stated rather than surfacing it on submit.
    const min = Number(pkg.minQuantity)
    setSelAddOns(init); setAddOnsNote('')
    setAddOnsQty(Number.isFinite(min) && min > 1 ? Math.trunc(min) : 1)
  }
  function handleAddClick(pkg: FmPackage) {
    // Also reopen when the committed type isn't one this tab's menu offers (a
    // Pickup order started on one menu, then an item added from a delivery-only
    // menu): the picker re-resolves it from this menu's settings.
    if (!hasSelection || !menuAvail.includes(orderType)) {
      pendingItemRef.current = pkg
      openMenus()
      return
    }
    // The chosen date or time isn't bookable on THIS menu (another menu's date, or the clock has
    // passed its notice): pick one this menu serves first, then the item is added.
    if (reopenPickerIfSlotUnavailable(activeMenuIdx)) {
      pendingItemRef.current = pkg
      return
    }
    if (remainingToAdd(pkg) === 0) return // sold out for the selected date
    // Enforcement point 1 of 3. The card already says so and is visibly
    // non-interactive; this is the guard behind it, so a programmatic or
    // keyboard-driven activation cannot slip past the styling.
    if (pkgLeadBlocked(pkg)) return
    handleAddClickInner(pkg)
  }
  // Ceiling for the "Add to Order" modal's quantity stepper — how many more of
  // this package can still be added on top of what's already in the cart.
  // null = no cap (unaffected).
  function maxAddOnsQty(): number | null {
    if (!addOnsPkg) return null
    return remainingToAdd(addOnsPkg)
  }
  // Floor for the same stepper — the item's own minimum quantity. 1 when unset,
  // so an item with no minimum behaves exactly as before.
  function minAddOnsQty(): number {
    const m = Number(addOnsPkg?.minQuantity)
    return Number.isFinite(m) && m > 1 ? Math.trunc(m) : 1
  }
  // The minimum can't be met from what's left for the selected date — the item is
  // genuinely unorderable today rather than just capped, so say so instead of
  // leaving a modal whose Add button never enables.
  function minExceedsRemaining(): boolean {
    const max = maxAddOnsQty()
    return max != null && max < minAddOnsQty()
  }
  function groupTotal(g: FmExtraItemsGroup) { return Object.values(selAddOns[g.reference] ?? {}).reduce((s, q) => s + q, 0) }
  function isGroupValid(g: FmExtraItemsGroup) { const t = groupTotal(g); return t >= g.minSelectedItems && t <= g.maxSelectedItems }
  function canConfirmAddOns() {
    if (!addOnsPkg) return false
    // The modal cannot be OPENED on a blocked item (handleAddClick refuses),
    // but it can be left open while the date moves underneath it.
    if (pkgLeadBlocked(addOnsPkg)) return false
    // The item's own minimum quantity, checked the same way a required group is:
    // it blocks "Add to Order" rather than being discovered at checkout.
    if (addOnsQty < minAddOnsQty()) return false
    if (minExceedsRemaining()) return false
    // A group is REQUIRED iff minSelectedItems > 0. Optional groups
    // (minSelectedItems === 0) never block "Add to Order", regardless of
    // selection.
    return (addOnsPkg.extraItemsGroups ?? []).filter(g => g.minSelectedItems > 0).every(g => isGroupValid(g))
  }
  function addOnsRunningPrice() {
    if (!addOnsPkg) return 0
    let extra = 0
    for (const g of addOnsPkg.extraItemsGroups ?? []) {
      const m = selAddOns[g.reference] ?? {}
      for (const a of g.addOns) extra += a.price * (m[a.reference] ?? 0)
    }
    return (addOnsPkg.price + extra) * addOnsQty
  }
  function confirmAddOns() {
    if (!addOnsPkg || !canConfirmAddOns()) return
    // Capture the selected modifiers + computed unit price so the cart
    // line, subtotal, and FM checkout payload all use the right price
    // for this configuration.
    const picked: CartAddOn[] = []
    let extra = 0
    for (const g of addOnsPkg.extraItemsGroups ?? []) {
      const m = selAddOns[g.reference] ?? {}
      for (const a of g.addOns) {
        const c = m[a.reference] ?? 0
        if (c > 0) {
          picked.push({
            reference: a.reference, name: a.name, price: a.price,
            count: c, extraItemsGroupReference: g.reference,
          })
          extra += a.price * c
        }
      }
    }
    const unitPrice = addOnsPkg.price + extra
    addItemWithConfig(addOnsPkg, addOnsQty, picked, addOnsNote || undefined, unitPrice)
    setAddOnsPkg(null)
  }
  function setAddOnQty(groupRef: string, addOnRef: string, delta: number, max: number) {
    setSelAddOns(prev => {
      const gm = { ...(prev[groupRef] ?? {}) }
      const cur = gm[addOnRef] ?? 0
      const total = Object.values(gm).reduce((s, q) => s + q, 0)
      if (delta > 0 && total >= max) return prev
      gm[addOnRef] = Math.max(0, cur + delta)
      return { ...prev, [groupRef]: gm }
    })
  }

  // ── Header image ──────────────────────────────────────────────────────────
  // This is the small square thumbnail next to the restaurant name — Logo
  // (Account > Profile > Restaurant Images > Logo, Neon's icon_url) only, no
  // Marketplace Image fallback. The Marketplace Image is a wide food hero
  // shot; showing one as a small square "logo" is actively misleading, not
  // just imperfect — e.g. Tap 42 (Aventura, a Florida bar & grill) rendered a
  // BBQ tray photo. A restaurant with no logo gets the neutral letter
  // placeholder below instead. The directory/map card image is a SEPARATE
  // render path (not this component) and correctly keeps using the
  // Marketplace Image — do not change this to affect that.
  const headerImg = restaurant.iconUrl || null
  const tags = restaurant.cuisines?.length ? restaurant.cuisines : restaurant.cuisine ? [restaurant.cuisine] : []

  // ── FEES TOOLTIP: ANCHORED IN VIEWPORT COORDINATES, NOT INSIDE THE PANEL ────
  // It used to be position:absolute inside the Order Summary. That panel sets
  // overflowY:'auto' (desktop line ~2104, mobile ~2146) and, per CSS, an
  // overflow that is not `visible` on ONE axis computes the other axis to `auto`
  // too — so the panel clips horizontally as well. The tooltip is ~220px wide and
  // centred on a 14px icon sitting near the panel's left edge, so most of it
  // extended past that edge and was cut off, unreadable.
  //
  // position:fixed escapes every ancestor's overflow. Safe here: no ancestor sets
  // transform/filter/will-change, which are the only things that would trap a
  // fixed element in a local containing block.
  //
  // Coordinates are captured from the icon on hover and CLAMPED to the viewport,
  // so it stays fully visible wherever the icon sits — including the mobile cart
  // sheet, which renders the same cartPanel through its own overflowY:'auto'.
  const [taxTooltip, setTaxTooltip] = useState<{ left: number; top: number; below: boolean } | null>(null)
  const TOOLTIP_W = 220
  const showTaxTooltip = (el: HTMLElement | null) => {
    if (!el) return
    const r = el.getBoundingClientRect()
    const half = TOOLTIP_W / 2
    // Keep 8px clear of both edges however narrow the viewport is.
    const left = Math.min(Math.max(r.left + r.width / 2, 8 + half), window.innerWidth - 8 - half)
    // Prefer above; flip below only when there isn't room, so it never runs off
    // the top on a short viewport.
    const below = r.top < 90
    setTaxTooltip({ left, top: below ? r.bottom + 6 : r.top - 6, below })
  }
  // The panel scrolls; a fixed tooltip does not follow it. Dismiss on any scroll
  // or resize rather than let it hang next to nothing. Capture phase so it fires
  // for the panel's own scroll, not just the window's.
  useEffect(() => {
    if (!taxTooltip) return
    const dismiss = () => setTaxTooltip(null)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [taxTooltip])

  // Pulsing placeholder shown on the amount while a pricing preview is fetching.
  const priceSkeleton = (
    <span aria-label="Calculating" style={{ display: 'inline-block', width: 52, height: 12, borderRadius: 4, background: '#ececf2', animation: 'pricingPulse 1.1s ease-in-out infinite' }} />
  )

  // ── Cart panel ────────────────────────────────────────────────────────────
  const cartPanel = (
    <div>
      {hasSelection ? (
        // In embed mode the NewOrderDialog header already shows the date
        // and the menus modal "Edit" button is reachable via the menu
        // tabs / openMenus button on screen, so this redundant row goes
        // away. Headcount stays visible inline below.
        !embedded ? (
          <div style={{ padding: '12px 16px', borderBottom: '1px solid #f4f4f4', background: '#fafafa' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 12, color: '#555', display: 'flex', alignItems: 'baseline', gap: 7 }}>
                <FulfillmentDateTime
                  scale="sm"
                  date={fmtDateShort(selDate)}
                  time={selTime ? formatTimeWindow(selTime, deliveryWindow, orderType === 'DELIVERY') : null}
                />
                <span aria-hidden style={{ color: '#ddd' }}>·</span>
                <span style={{ color: '#727272' }}>{orderType === 'PICKUP' ? 'Pickup' : 'Delivery'}</span>
              </div>
              <button onClick={() => openMenus()} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: BLUE, fontWeight: 700, fontFamily: F, padding: '2px 6px' }}>Edit</button>
            </div>
            {!hideHeadcount && headcount != null && (
              <div style={{ fontSize: 12, color: '#555', marginTop: 4 }}>
                👥 {headcount} {headcount === 1 ? 'person' : 'people'}
              </div>
            )}
          </div>
        ) : !hideHeadcount && headcount != null ? (
          <div style={{ padding: '10px 16px', borderBottom: '1px solid #f4f4f4', background: '#fafafa', fontSize: 12, color: '#555' }}>
            👥 {headcount} {headcount === 1 ? 'person' : 'people'}
          </div>
        ) : null
      ) : fmSlug ? (
        <div style={{ padding: '12px 16px', borderBottom: '1px solid #f4f4f4' }}>
          <button onClick={() => openMenus()} style={{ width: '100%', padding: '10px', background: '#f0f0f8', border: `1.5px dashed ${INDIGO}30`, borderRadius: 10, cursor: 'pointer', fontFamily: F, fontSize: 13, fontWeight: 600, color: INDIGO }}>
            📅 Select Date & Time
          </button>
        </div>
      ) : null}

      {hasSelection && orderType === 'DELIVERY' && (
        <div style={{ padding: '12px 16px', borderBottom: '1px solid #f4f4f4' }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: '#727272', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 7 }}>Delivery Address</div>
          {/* Read-only — the validated, geocoded address from the order-setup
              modal. Editing here is via "Change address" (reopens the modal with
              Places autocomplete + re-validation) so we never lose lat/lng. */}
          {addr.line1 ? (
            <div style={{ fontSize: 13, color: DARK, lineHeight: 1.5 }}>
              {addr.line1}{addr.line2 ? `, ${addr.line2}` : ''}<br />
              {[addr.city, addr.state].filter(Boolean).join(', ')} {addr.zip}
              {addr.instructions && <div style={{ fontSize: 11, color: '#727272', marginTop: 3 }}>📝 {addr.instructions}</div>}
            </div>
          ) : (
            <div style={{ fontSize: 13, color: '#727272' }}>No address selected</div>
          )}
          <button onClick={() => openMenus()} style={{ marginTop: 7, background: 'none', border: 'none', color: BLUE, fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: 0, fontFamily: F }}>
            Change address
          </button>
        </div>
      )}

      <div style={{ padding: '0 16px' }}>
        {cart.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '24px 0 8px', color: '#727272', fontSize: 13, lineHeight: 1.7 }}>
            Browse the menu and click<br /><strong style={{ color: '#727272' }}>any item</strong> to get started
          </div>
        ) : (
          <>
            <div style={{ paddingTop: 8 }}>
              {cart.map(item => (
                <div key={item.lineId} style={{ padding: '10px 0', borderBottom: '1px solid #f4f4f4', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: DARK, lineHeight: 1.3, marginBottom: 1 }}>{item.pkg.name}</div>
                    {servesText(item.pkg.serves) && <div style={{ fontSize: 11, color: '#727272' }}>Serves {servesText(item.pkg.serves)}</div>}
                    {item.addOns.length > 0 && (
                      <div style={{ marginTop: 3 }}>
                        {item.addOns.map(a => (
                          <div key={a.reference} style={{ fontSize: 11, color: '#727272' }}>
                            + ({a.count}) {a.name}{a.price > 0 ? ` (+${formatPrice(a.price)} each)` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                    {item.note && <div style={{ fontSize: 11, color: '#727272', fontStyle: 'italic', marginTop: 2 }}>{item.note}</div>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, marginTop: 1 }}>
                    <button onClick={() => incrementLine(item.lineId, -1)} style={{ width: 24, height: 24, borderRadius: 6, border: '1.5px solid #e8e8e8', background: '#fff', cursor: 'pointer', fontSize: 14, color: DARK, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: F }}>−</button>
                    <span style={{ fontSize: 13, fontWeight: 700, color: DARK, minWidth: 18, textAlign: 'center' }}>{item.quantity}</span>
                    {(() => {
                      const cap = item.pkg.maxInventoryPerDay
                      const rem = cap != null ? remainingByRef[item.pkg.reference] : null
                      // rem == null (uncapped, or not yet loaded) → never block.
                      const atMax = rem != null && cartQty(item.pkg.reference) >= rem
                      return (
                        <button onClick={() => { if (!atMax) incrementLine(item.lineId, +1) }} disabled={atMax}
                          style={{ width: 24, height: 24, borderRadius: 6, border: '1.5px solid #e8e8e8', background: atMax ? '#f0f0f0' : '#fff', cursor: atMax ? 'default' : 'pointer', fontSize: 14, color: atMax ? '#727272' : DARK, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: F }}>+</button>
                      )
                    })()}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: DARK, minWidth: 52, textAlign: 'right', marginTop: 1 }}>{formatPrice(item.unitPrice * item.quantity)}</div>
                </div>
              ))}
            </div>
            <div style={{ paddingTop: 12 }}>
              {/* Subtotal — prefers FM's priced value once the preview lands. */}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                <span style={{ color: '#555' }}>Subtotal</span>
                <span style={{ color: DARK, fontWeight: 600 }}>{formatPrice(pricingPreview?.subtotal ?? subtotal)}</span>
              </div>
              {/* Discount — 'restaurant'-funded actually reduces the charge (the
                  preview above is priced off the discounted subtotal); 'disco'-
                  funded is charged in full and credited back via Stripe after the
                  order, so this line is display-only for that type. Either way the
                  dollar amount itself is real (from /api/promo/validate). */}
              {summaryPromo && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                  <span style={{ color: '#16A34A' }}>Promo ({summaryPromo.code})</span>
                  <span style={{ color: '#16A34A', fontWeight: 600 }}>−{formatPrice(summaryPromo.discountAmount)}</span>
                </div>
              )}
              {/* Service Charge */}
              {svcAmt > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                  <span style={{ color: '#555' }}>{checkoutSettings?.serviceChargeName || 'Service Charge'}</span>
                  <span style={{ color: DARK, fontWeight: 600 }}>{formatPrice(svcAmt)}</span>
                </div>
              )}
              {/* Taxes and the platform fee each get their own line (they used to
                  be one bucketed "Taxes & Fees" row whose tooltip held the split).
                  Display only — the two still sum to previewTaxesFees. */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, marginBottom: 6 }}>
                <span style={{ color: '#555' }}>Taxes</span>
                {previewLoading
                  ? priceSkeleton
                  : pricingPreview
                    ? <span style={{ color: DARK, fontWeight: 600 }}>{formatPrice(pricingPreview.tax)}</span>
                    : <span style={{ color: '#727272', fontSize: 12, fontStyle: 'italic' }}>Calculated at checkout</span>}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, marginBottom: previewDelivery != null && orderType === 'DELIVERY' ? 6 : 14 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#555' }}>
                  Fees
                  <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
                    <span
                      onMouseEnter={e => showTaxTooltip(e.currentTarget)}
                      onMouseLeave={() => setTaxTooltip(null)}
                      onFocus={e => showTaxTooltip(e.currentTarget)}
                      onBlur={() => setTaxTooltip(null)}
                      tabIndex={0}
                      aria-label="Disco Cater platform fee"
                      style={{ width: 14, height: 14, borderRadius: '50%', background: '#ddd', color: '#666', fontSize: 9, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'default', userSelect: 'none' as const }}>
                      ℹ
                    </span>
                    {taxTooltip && (
                      <div
                        role="tooltip"
                        style={{
                          position: 'fixed',
                          left: taxTooltip.left,
                          top: taxTooltip.top,
                          transform: taxTooltip.below ? 'translateX(-50%)' : 'translate(-50%, -100%)',
                          width: TOOLTIP_W,
                          background: '#fff', border: '1px solid #e8e8e8', borderRadius: 8,
                          padding: '10px 13px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
                          // `normal`, not `nowrap`: with a fixed width the text wraps
                          // instead of running past the viewport on a narrow screen.
                          whiteSpace: 'normal',
                          zIndex: 2147483000, pointerEvents: 'none' as const,
                        }}>
                        <div style={{ fontSize: 11, color: '#727272', fontStyle: 'italic', lineHeight: 1.4 }}>Disco Cater platform fee</div>
                      </div>
                    )}
                  </span>
                </span>
                {previewLoading
                  ? priceSkeleton
                  : pricingPreview
                    ? <span style={{ color: DARK, fontWeight: 600 }}>{formatPrice(pricingPreview.fee)}</span>
                    : <span style={{ color: '#727272', fontSize: 12, fontStyle: 'italic' }}>Calculated at checkout</span>}
              </div>
              {/* Delivery fee — only for delivery, once FM has priced it. */}
              {orderType === 'DELIVERY' && (previewLoading || previewDelivery != null) && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, marginBottom: 14 }}>
                  <span style={{ color: '#555' }}>Delivery fee</span>
                  {previewLoading
                    ? priceSkeleton
                    : previewDelivery === 0 && pricingPreview?.freeDeliveryWaived
                      ? <span style={{ fontWeight: 600 }}><span style={{ textDecoration: 'line-through', color: '#9a9aa6', fontWeight: 500, marginRight: 6 }}>{formatPrice(pricingPreview.freeDeliveryWaived)}</span><span style={{ color: '#15803D' }}>Free delivery applied</span></span>
                    : previewDelivery === 0
                      ? <span style={{ color: '#22C55E', fontWeight: 600 }}>Free</span>
                      : <span style={{ color: DARK, fontWeight: 600 }}>{formatPrice(previewDelivery as number)}</span>}
                </div>
              )}
              {/* Tips */}
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#727272', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 7 }}>Tips</div>
                <div style={{ display: 'flex', gap: 5 }}>
                  {[10, 15, 20].map(pct => (
                    <button key={pct} onClick={() => { setTipPct(pct); setTipOther(false); setTipCustomInput('') }} style={{
                      flex: 1, padding: '6px 4px', borderRadius: 7, cursor: 'pointer', fontFamily: F, fontSize: 12,
                      border: `1.5px solid ${!tipOther && activeTip === pct ? BLUE : '#e8e8e8'}`,
                      background: !tipOther && activeTip === pct ? '#EEF0FD' : '#fff',
                      color: !tipOther && activeTip === pct ? BLUE : '#666',
                      fontWeight: !tipOther && activeTip === pct ? 700 : 500,
                    }}>{pct}%</button>
                  ))}
                  <button onClick={() => { setTipOther(true); setTipPct(null) }} style={{
                    flex: 1, padding: '6px 4px', borderRadius: 7, cursor: 'pointer', fontFamily: F, fontSize: 12,
                    border: `1.5px solid ${tipOther ? BLUE : '#e8e8e8'}`,
                    background: tipOther ? '#EEF0FD' : '#fff',
                    color: tipOther ? BLUE : '#666',
                    fontWeight: tipOther ? 700 : 500,
                  }}>Other</button>
                </div>
                {tipOther && (
                  <div style={{ position: 'relative', marginTop: 8 }}>
                    <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', fontSize: 13, color: '#727272', pointerEvents: 'none' as const }}>$</span>
                    <input
                      type="number" min="0" step="0.01"
                      value={tipCustomInput}
                      onChange={e => {
                        const val = e.target.value
                        setTipCustomInput(val)
                        const dollars = parseFloat(val) || 0
                        // Round-trips through discountedSubtotal (not raw subtotal) —
                        // tipAmt below is computeTip({ base: discountedSubtotal, pct }),
                        // so converting the entered dollar figure with a DIFFERENT base
                        // would silently rescale a custom tip, which must never be
                        // discounted (only its % preset base is).
                        setTipPct(discountedSubtotal > 0 ? (dollars / discountedSubtotal) * 100 : 0)
                      }}
                      placeholder="0.00"
                      style={{ width: '100%', padding: '9px 10px 9px 24px', border: `1.5px solid ${BLUE}`, borderRadius: 8, fontSize: 13, fontFamily: F, color: DARK, outline: 'none', boxSizing: 'border-box' as const }}
                    />
                  </div>
                )}
                {tipAmt > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginTop: 8 }}>
                    <span style={{ color: '#727272' }}>Tip amount</span>
                    <span style={{ color: DARK, fontWeight: 600 }}>{formatPrice(tipAmt)}</span>
                  </div>
                )}
              </div>
              {/* Total — shown once FM has priced the order (or while it's loading).
                  Built from FM's parts + the live tip, so it tracks tip changes.
                  previewTotal already nets the discount out via discountedSubtotal
                  (see its definition above) — do NOT subtract summaryPromo.discountAmount
                  a second time here; that naive subtraction was itself a bug (it left
                  tax/fee/delivery computed on the undiscounted base while only Total
                  got a linear haircut, off by the tax+fee "shadow" of the discount). */}
              {(previewLoading || previewTotal != null) && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1.5px solid #ebebeb', paddingTop: 12, marginBottom: 14, fontSize: 15, fontWeight: 800, color: DARK }}>
                  <span>Total</span>
                  {previewLoading
                    ? priceSkeleton
                    : <span>{formatPrice(Math.max(0, previewTotal as number))}</span>}
                </div>
              )}
              {/* Committed type the cart's menu doesn't offer (backstop; the picker
                  resolves from the menu's settings and can't produce this). */}
              {checkoutTypeMismatch && (
                <div role="alert" data-testid="fulfilment-mismatch-notice"
                  style={{ background: '#FFF7ED', border: '1px solid #FED7AA', borderRadius: 8, padding: '8px 12px', marginBottom: 4, fontSize: 12, color: '#92400E', lineHeight: 1.45 }}>
                  {fulfilmentOnlyLabel(checkoutTypes)}{' '}
                  <button type="button" onClick={() => openMenus()} style={{ background: 'none', border: 'none', padding: 0, color: '#92400E', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontFamily: F, fontSize: 12 }}>
                    Change to {checkoutTypes[0] === 'DELIVERY' ? 'delivery' : 'pickup'}
                  </button>
                </div>
              )}
              {/* Below-min warning */}
              {belowMin && (
                <div
                  role="alert"
                  data-testid="order-minimum-notice"
                  style={{ background: '#FFF7ED', border: '1px solid #FED7AA', borderRadius: 8, padding: '8px 12px', marginBottom: 4, fontSize: 12, color: '#92400E', lineHeight: 1.45 }}
                >
                  {orderMinimumMessage({
                    minimum: minOrder,
                    subtotal,
                    orderType: orderType === 'DELIVERY' ? 'DELIVERY' : 'PICKUP',
                    offersPickup: menuAvail.includes('PICKUP'),
                  })}
                </div>
              )}
              {/* Order fallback (no fmRef): ordering can't be resolved for this
                  restaurant, so show a friendly message + a browse link rather than
                  a dead-end order button. Never hand off to familymeal.com. */}
              {!fmRef && (
                <div style={{ textAlign: 'center' }}>
                  <p style={{ fontSize: 13, color: '#666', margin: '0 0 10px', lineHeight: 1.5 }}>
                    This restaurant&apos;s ordering isn&apos;t available right now.
                  </p>
                  <a href="/fullmap"
                    style={{ display: 'block', textAlign: 'center', padding: '13px', background: BLUE, color: '#fff', borderRadius: 12, fontSize: 14, fontWeight: 700, textDecoration: 'none', fontFamily: F }}>
                    Browse other restaurants →
                  </a>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div style={{ minHeight: '100svh', background: '#f8f8fc', fontFamily: F }}>
      {/* Skip link — first focusable element in this subtree. Visually parked off-screen
          until it takes focus, then it slides in.

          THE REVEAL IS CSS :focus, NOT AN onFocus HANDLER. The handler version was written
          first and did not work — the inline style was reapplied on React's next render, so
          the link took focus while staying at top:-48px. A skip link that is invisible when
          focused is useless to the sighted keyboard user it exists for, and it looked
          correct in code. Verified with Playwright: Tab reveals it, Enter sets #main-content.

          Lives here rather than in GlobalHeader because the 1P /order route renders its own
          header and would otherwise miss it. */}
      <style>{`
        .dc-skip-link { position: absolute; left: 8px; top: -48px; z-index: 1000; background: #1A1028; color: #fff; padding: 10px 16px; border-radius: 8px; font-size: 13px; font-weight: 600; text-decoration: none; transition: top .15s; }
        .dc-skip-link:focus { top: 8px; outline: 2px solid #586CE1; outline-offset: 2px; }
      `}</style>
      <a className="dc-skip-link" href="#main-content">Skip to main content</a>
      {/* Direct Entry banner — full-width, dark, above everything. Makes it
          unmistakable that staff are placing on behalf of a customer. */}
      {isDirectEntry && (
        <div style={{ background: DARK, color: '#fff', padding: '10px 20px', textAlign: 'center', fontFamily: F, fontSize: 13.5, fontWeight: 600, letterSpacing: '0.02em' }}>
          <span style={{ fontWeight: 800, marginRight: 8 }}>DIRECT ENTRY</span>
          <span style={{ opacity: 0.85, fontWeight: 500 }}>
            Placing order on behalf of customer{directEntryMethod === 'invoice' ? ' — Invoice (payment link by email)' : ' — Card payment'}
          </span>
        </div>
      )}
      {!embedded && (isFirstParty ? (
        <>
          {/* 1P direct-order header: a clean bar with NO logo and NO
              marketplace/discovery navigation (restaurants embed this link on
              their own site). Auth is kept so the checkout login flow works —
              CheckoutDrawer calls openAuthModal, which needs this AuthModal
              rendered. */}
          <header className="header-scroll-mobile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10, padding: '9px 18px', minHeight: 34, boxSizing: 'border-box', borderBottom: '1px solid #f0f0f0', background: 'linear-gradient(180deg,rgba(107,110,249,0.07) 0%,rgba(240,70,138,0.03) 100%),#fff', position: 'sticky', top: 0, zIndex: 200 }}>
            {!authLoading && (user
              ? <UserMenu />
              : (
                /* Log In AND Sign Up, not Log In alone. Ordering requires an
                   account (the checkout gate opens on 'signup' for the same
                   reason), so a header offering only Log In tells a first-time
                   customer the opposite of what is true — two of them asked
                   whether they needed to create an account at all. Neither
                   button changes who may order; both open the same modal, on
                   the tab the customer actually wants. */
                <>
                  <button onClick={() => openAuthModal(undefined, 'login')} style={{ padding: '7px 16px', borderRadius: 999, border: '1.5px solid #1A1028', background: 'transparent', color: '#1A1028', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>Log In</button>
                  <button onClick={() => openAuthModal(undefined, 'signup')} style={{ padding: '7px 16px', borderRadius: 999, border: '1.5px solid #1A1028', background: '#1A1028', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F }}>Sign Up</button>
                </>
              )
            )}
          </header>
          <AuthModal isOpen={authModalOpen} onClose={closeAuthModal} defaultTab={authModalDefaultTab} />
          {/* Subtle attribution badge — 1P pages only, desktop only (hidden on
              mobile via .powered-by-badge below; it sits low-left where the
              mobile bottom order bar/cart already crowd the screen). No link,
              no hover. */}
          <div className="powered-by-badge" style={{ position: 'fixed', bottom: 16, left: 16, zIndex: 300, background: '#fff', boxShadow: '0 2px 8px rgba(0,0,0,0.12)', borderRadius: 20, padding: '6px 12px', fontSize: 11, color: '#727272', fontFamily: F }}>
            Powered by Disco Cater
          </div>
        </>
      ) : <GlobalHeader className="header-scroll-mobile" compact />)}

      {/* Everything below the header is the page's main content — the skip link's target. */}
      <main id="main-content">

      {/* Date/time/pickup sticky bar — hidden in embed mode because the
          enclosing NewOrderDialog already shows the date in its top bar
          and the Order Summary right rail shows full context. */}
      {!embedded && hasSelection && (
        // top:50 matches the GlobalHeader's exact rendered height (padding 9+9 +
        // ~31px auth control + 1px border = 50px), so this bar tucks flush beneath
        // it when stuck (desktop; unchanged there). On mobile the header above
        // scrolls away (.header-scroll-mobile), so .date-time-sticky's own
        // media query pulls this back to top:0 to sit flush with the viewport
        // instead of leaving a 50px gap where the header used to be.
        <div className="date-time-sticky" style={{ background: '#fff', borderBottom: '1px solid #f0f0f0', position: 'sticky', top: 50, zIndex: 150, boxShadow: '0 1px 0 #f0f0f0' }}>
          <div style={{ maxWidth: 1140, margin: '0 auto', padding: '0 24px', display: 'flex', alignItems: 'center', gap: 12, height: 46 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1 }}>
              <FulfillmentDateTime
                date={fmtDateShort(selDate)}
                time={selTime ? formatTimeWindow(selTime, deliveryWindow, orderType === 'DELIVERY') : null}
              />
              <span aria-hidden style={{ color: '#ddd' }}>·</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: orderType === 'PICKUP' ? '#EEF0FD' : '#F0FDF4', color: orderType === 'PICKUP' ? INDIGO : '#166534' }}>
                {orderType === 'PICKUP' ? '🏃 Pickup' : '🚚 Delivery'}
              </span>
            </div>
            <button onClick={() => openMenus()} style={{ padding: '6px 14px', background: 'none', border: '1.5px solid #e8e8e8', borderRadius: 20, cursor: 'pointer', fontSize: 12, fontWeight: 700, color: '#555', fontFamily: F }}>
              ✏️ Edit
            </button>
          </div>
        </div>
      )}

      {/* Announcement bar: the restaurant's actual "Announcement" field, shown
          EXACTLY as entered. No lead-time/minimum/fulfillment formula fallback —
          if no announcement is set, the bar is hidden entirely (never a fabricated
          message). Applies on both the restaurant page and the checkout flow. */}
      {announcement && (
        <div style={{ background: DARK, color: '#fff', fontWeight: 600, fontSize: 12.5, textAlign: 'center', padding: '8px 16px', letterSpacing: '0.03em', whiteSpace: 'pre-wrap' }}>
          {announcement}
        </div>
      )}

      <div style={{ background: '#fff', borderBottom: '1px solid #f0f0f0' }}>
        <div style={{ maxWidth: 1140, margin: '0 auto', padding: '20px 24px 0' }}>
          {/* Discovery back-link — 3P marketplace only; hidden on the 1P direct page. */}
          {!isFirstParty && (
            <Link href="/fullmap" style={{ fontSize: 12, color: '#727272', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 16 }}>
              ← Back to Catering Map
            </Link>
          )}
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 18, position: 'relative' }}>
            <FavoriteHeart
              authGate
              size={22}
              background="rgba(255,255,255,0.92)"
              style={{ position: 'absolute', top: 0, right: 0, zIndex: 2, boxShadow: '0 1px 4px rgba(0,0,0,0.1)' }}
              restaurant={{
                key: slug || fmRef || restaurant.name,
                reference: fmRef ?? undefined,
                slug,
                name: restaurant.name,
                image: headerImg ?? undefined,
                cuisine: restaurant.cuisines?.[0] || restaurant.cuisine,
                location: restaurant.location || restaurant.address,
              }}
            />
            <div style={{ width: 80, height: 80, borderRadius: 14, overflow: 'hidden', flexShrink: 0, background: (headerImg && !headerImgError) ? '#f0f0f0' : DARK, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {headerImg && !headerImgError
                // Logos are often non-square (wordmarks, icons with padding) —
                // 'contain' so the square container never crops or distorts one.
                // Above the fold: loads immediately (eager, high priority), at the
                // 80px slot's size (lib/card-image.ts) instead of the original.
                ? <Image {...nextImageSource(headerImg)!} alt={restaurant.name} width={80} height={80} loading="eager" fetchPriority="high" style={{ width: '100%', height: '100%', objectFit: 'contain' }} onError={onHeaderImgError} />
                : <span style={{ fontSize: 32, color: '#fff', fontWeight: 700, fontFamily: F }}>{(restaurant.name?.[0] || '·').toUpperCase()}</span>}
            </div>
            <div style={{ flex: 1 }}>
              {/* PREMIUM is a MARKETPLACE signal — it ranks a restaurant against its
                  competitors on /restaurants. On a restaurant's own 1P ordering link
                  there are no competitors to rank against, and a badge Disco awards
                  reads as Disco's branding on the restaurant's own page. 3P only. */}
              {!isFirstParty && restaurant.isDisco && (
                <div style={{ display: 'inline-block', background: GRAD, color: '#fff', fontSize: 10, fontWeight: 700, padding: '2px 10px', borderRadius: 20, marginBottom: 6, letterSpacing: '0.06em' }}>🪩 PREMIUM</div>
              )}
              <h1 style={{ fontSize: 24, fontWeight: 800, color: DARK, margin: '0 0 4px', letterSpacing: '-0.02em' }}>{restaurant.name}</h1>
              <div style={{ fontSize: 13, color: '#585786', marginBottom: 6 }}>📍 {restaurant.address || restaurant.location}</div>
              {/* "More Info" (lib/more-info.ts): a small text button under the address, only when
                  the restaurant has written something. */}
              <MoreInfoButton restaurantName={restaurant.name} text={restaurantSettings?.moreInfo} />
              {/* Cuisine tags are a BROWSE filter — they exist so someone scanning the
                  marketplace can tell one restaurant from the next. A customer who
                  followed the restaurant's own link already knows what it serves. 3P only. */}
              {!isFirstParty && (
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {tags.map(t => <span key={t} style={{ background: '#f0f0f0', color: '#555', fontSize: 11, padding: '2px 9px', borderRadius: 20, fontWeight: 500 }}>{t}</span>)}
                  {restaurant.tags?.map(t => <span key={t} style={{ background: '#EEEDFE', color: '#3C3489', fontSize: 11, padding: '2px 9px', borderRadius: 20, fontWeight: 500 }}>{t}</span>)}
                </div>
              )}
              {orderingPaused && (
                <div
                  role="alert"
                  data-testid="ordering-unavailable-notice"
                  style={{ marginTop: 10, background: '#FFF4E5', border: '1px solid #FFD8A8', color: '#8A5A00', fontSize: 12.5, fontWeight: 600, padding: '9px 13px', borderRadius: 10, lineHeight: 1.45 }}
                >
                  ⏸ {restaurantSettings?.orderingUnavailableMessage ?? 'This restaurant is not currently accepting online orders.'}
                </div>
              )}
              {/* The announcement now renders in the top announcement bar (above),
                  so it's intentionally not duplicated here. */}
            </div>
          </div>
          <div className="menu-tabs-inline" style={{ display: 'flex', overflowX: 'auto', borderTop: '1px solid #f0f0f0' }}>
            {menuData.length > 0 ? menuData.map((s, i) => (
              <button key={s.menu.reference} onClick={() => switchMenuTab(i)} style={{
                padding: '11px 18px', background: 'none', border: 'none', cursor: 'pointer',
                fontSize: 13, fontWeight: activeMenuIdx === i ? 700 : 500,
                color: activeMenuIdx === i ? INDIGO : '#666',
                borderBottom: `2px solid ${activeMenuIdx === i ? INDIGO : 'transparent'}`,
                fontFamily: F, whiteSpace: 'nowrap', flexShrink: 0, transition: 'all 0.12s',
              }}>{s.menu.name}</button>
            )) : <div style={{ padding: '11px 0', fontSize: 13, color: '#727272' }}>Menu</div>}
          </div>
        </div>
      </div>

      {/* #3: mobile-only sticky menu/category tabs. Placed as a top-level sibling so
          its sticky containing block is the full page (the in-header row lives in a
          short container that can't stick). Only ever rendered on mobile (CSS below),
          where the page header scrolls away (.header-scroll-mobile) — so this freezes
          below just the date bar (≈46px when a selection exists), not the header. */}
      {menuData.length > 1 && (
        <div className="menu-tabs-sticky" style={{ position: 'sticky', top: hasSelection ? 46 : 0, zIndex: 140, background: '#fff', borderBottom: '1px solid #f0f0f0', boxShadow: '0 2px 6px rgba(0,0,0,0.06)' }}>
          <div style={{ display: 'flex', overflowX: 'auto', maxWidth: 1140, margin: '0 auto', padding: '0 12px' }}>
            {menuData.map((s, i) => (
              <button key={s.menu.reference} onClick={() => switchMenuTab(i)} style={{
                padding: '11px 16px', background: 'none', border: 'none', cursor: 'pointer',
                fontSize: 13, fontWeight: activeMenuIdx === i ? 700 : 500,
                color: activeMenuIdx === i ? INDIGO : '#666',
                borderBottom: `2px solid ${activeMenuIdx === i ? INDIGO : 'transparent'}`,
                fontFamily: F, whiteSpace: 'nowrap', flexShrink: 0, transition: 'all 0.12s',
              }}>{s.menu.name}</button>
            ))}
          </div>
        </div>
      )}

      {/* Category bar (Starters, Salads, etc.) — sticks at every screen size,
          like FamilyMeal's. A top-level sibling so its sticky containing block
          is the full page (the left column has overflow:hidden, which would stop
          it sticking). Its `top` is set per screen size by the CSS variables in
          the <style> block; scrolling to a category reads the live geometry
          (see scrollToCategory). Sideways-scrolling when the names don't fit. */}
      {showCategoryBar && (
        <div
          ref={categoryBarRef}
          className="category-tabs-sticky"
          style={{
            position: 'sticky', zIndex: 130, background: '#fff', borderBottom: '1px solid #f0f0f0', height: CATEGORY_BAR_H, boxSizing: 'border-box',
            ['--cat-top-desktop' as string]: `${desktopStickyOffset}px`,
            ['--cat-top-mobile' as string]: `${mobileStickyOffset}px`,
          }}
        >
          <nav aria-label="Menu categories" ref={categoryBarScrollRef} className="category-tabs-scroll" style={{ display: 'flex', alignItems: 'center', overflowX: 'auto', gap: 6, height: '100%', boxSizing: 'border-box', maxWidth: 1140, margin: '0 auto', padding: '0 24px' }}>
            {visibleCategories.map(({ cat }) => {
              const isActiveCat = activeCatRef === cat.reference
              return (
              <button
                key={cat.reference}
                data-cat-ref={cat.reference}
                aria-current={isActiveCat ? 'true' : undefined}
                onClick={() => scrollToCategory(cat.reference)}
                style={{
                  padding: '7px 14px', background: isActiveCat ? DARK : '#f4f4f8', border: 'none', borderRadius: 999,
                  cursor: 'pointer', fontSize: 13, fontWeight: 600, color: isActiveCat ? '#fff' : DARK,
                  fontFamily: F, whiteSpace: 'nowrap', flexShrink: 0, transition: 'background 0.15s, color 0.15s',
                }}>{cat.name}</button>
              )
            })}
          </nav>
        </div>
      )}

      {/* Two-panel body */}
      <div style={{ maxWidth: 1140, margin: '0 auto', padding: '28px 24px 120px', display: 'flex', gap: 24, alignItems: 'flex-start' }}>

        {/* LEFT: packages — horizontal cards. overflow:hidden prevents
            any nested card or grid cell from bleeding past the column
            into the Order Summary panel on narrow widths. */}
        <div style={{ flex: '1 1 0', minWidth: 0, overflow: 'hidden' }}>
          {menuData.length === 0 ? (
            // No valid menu → informational empty state only. No "Order Catering"
            // button and no Order Summary panel (gated below) — there's nothing
            // orderable.
            <div style={{ textAlign: 'center', padding: '72px 0' }}>
              <div style={{ fontSize: 48, marginBottom: 16 }}>🍽️</div>
              <div style={{ fontSize: 17, fontWeight: 700, color: '#666', marginBottom: 8 }}>Menu details coming soon</div>
              <div style={{ fontSize: 14, color: '#727272' }}>Contact the restaurant to discuss catering options</div>
            </div>
          ) : (
            <>
            {menuSearchEnabled && (
              <div style={{ position: 'relative', marginBottom: 24 }}>
                <span style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', fontSize: 14, pointerEvents: 'none' }}>🔍</span>
                <input
                  type="text"
                  value={menuSearch}
                  onChange={e => setMenuSearch(e.target.value)}
                  placeholder="Search menu items…"
                  aria-label="Search menu items"
                  style={{ width: '100%', height: 44, paddingLeft: 38, paddingRight: 14, border: '1.5px solid #e8e8e8', borderRadius: 10, fontSize: 14, fontFamily: F, color: DARK, outline: 'none', boxSizing: 'border-box' }}
                />
              </div>
            )}
            <DietaryLegend show={anyDietaryLabels} />
            {visibleCategories.map(({ cat, visiblePkgs }) => {
              return (
              <div key={cat.reference} id={`cat-${cat.reference}`} className="menu-category-section" style={{ marginBottom: 40 }}>
                {!embedded && (activeSection.categories.length > 1 || cat.name !== activeSection.menu.name) && (
                  // Plain block, not sticky. The parent column at line ~892
                  // has overflow:hidden, which breaks position:sticky —
                  // browsers apply the `top` offset without the scroll-stick
                  // behavior, shifting the header upward over the first
                  // menu card (the "Entrees over Chicken Parm" bug).
                  // Dropping sticky has no functional regression because
                  // it was never sticking anyway.
                  <div style={{ padding: '4px 0 14px', marginBottom: 4 }}>
                    <h2 style={{ fontSize: 16, fontWeight: 800, color: DARK, margin: 0, letterSpacing: '-0.01em' }}>{cat.name}</h2>
                    {cat.description && <p style={{ fontSize: 13, color: '#727272', margin: '4px 0 0' }}>{cat.description}</p>}
                  </div>
                )}
                <div className="pkg-grid">
                  {visiblePkgs.map(pkg => {
                    const qty = cartQty(pkg.reference)
                    const imgUrl = pkg.imageUrl || (pkg.image?.reference ? pkgImg(pkg.image.reference, 300) : null)
                    const inventory = pkg.inventoryBalanceCountperTime
                    const hasModifiers = (pkg.extraItemsGroups?.length ?? 0) > 0
                    // Live daily cap (Max Inventory Per Day) — remainingCap is null when
                    // uncapped OR when the live read hasn't resolved yet (never blocks in
                    // that case). soldOutToday only once a real 0 is confirmed.
                    const remainingCap = pkg.maxInventoryPerDay != null ? remainingByRef[pkg.reference] : undefined
                    const soldOutToday = remainingCap === 0
                    // Per-category lead time. `leadHours` is stated on the card
                    // whether or not it currently bites — the customer should
                    // learn the rule while browsing, not when they are refused.
                    const leadHours = pkgLeadHours(pkg)
                    const leadBlocked = pkgLeadBlocked(pkg)
                    const inert = soldOutToday || leadBlocked
                    return (
                      <div key={pkg.reference} className="pkg-card" onClick={() => handleAddClick(pkg)} style={{
                        background: '#fff', borderRadius: 12,
                        border: `1px solid ${qty > 0 ? BLUE : '#f0f0f0'}`,
                        display: 'flex', flexDirection: 'row', padding: 12, gap: 12,
                        boxShadow: qty > 0 ? '0 4px 20px rgba(91,111,232,0.12)' : '0 1px 4px rgba(0,0,0,0.04)',
                        transition: 'box-shadow 0.15s, border-color 0.15s',
                        cursor: inert ? 'default' : 'pointer',
                        // NEVER display:none. A hidden item teaches the customer
                        // it does not exist; a dimmed one with a reason teaches
                        // them to pick a later date.
                        opacity: inert ? 0.55 : 1,
                      }}>
                        {/* LEFT: text */}
                        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#111', marginBottom: 4, lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word' } as React.CSSProperties}>{pkg.name}</div>
                          {pkg.description && (
                            <p style={{ fontSize: 12, color: '#585786', lineHeight: 1.5, margin: '0 0 8px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' } as React.CSSProperties}>
                              {pkg.description}
                            </p>
                          )}
                          <div style={{ ...PRICE_ROW, marginTop: 'auto' }}>
                            <span style={PRICE_TEXT}>{packagePriceLabel(pkg)}</span>
                            {servesText(pkg.serves) && <><span style={PRICE_SEP}>|</span><span title={`Serves ${servesText(pkg.serves)}`} style={SERVES_TEXT_CARD}>Serves {servesText(pkg.serves)}</span></>}
                          </div>
                          {/* Renders nothing at all when the restaurant has set no
                              flags — no empty container, which would imply the
                              question had been asked. */}
                          <DietaryBadges pkg={pkg} />
                          {remainingCap != null && remainingCap > 0 && pkg.showRemainingCount === true && (
                            <div style={{ fontSize: 11, color: '#EF4444', fontWeight: 600, marginTop: 3 }}>Only {remainingCap} left for this date</div>
                          )}
                          {soldOutToday && (
                            <div style={{ fontSize: 11, color: '#EF4444', fontWeight: 700, marginTop: 3 }}>Sold out for this date</div>
                          )}
                          {/* The requirement, stated quietly and always. */}
                          {leadHours != null && !leadBlocked && (
                            <div style={{ fontSize: 11, color: '#8a89a8', fontWeight: 600, marginTop: 3 }}>
                              {categoryLeadNotice(leadHours)}
                            </div>
                          )}
                          {/* The same rule in the active voice once it bites,
                              naming the date that fails and offering the way
                              out. "Not available" rather than "unavailable":
                              the item is fine, the DATE is the problem, and the
                              customer can fix the date. */}
                          {leadBlocked && leadHours != null && (
                            <div style={{ fontSize: 11, color: '#EF4444', fontWeight: 700, marginTop: 3, lineHeight: 1.45 }}>
                              Not available for {fmtDateShort(selDate)} — needs {leadHours} hours&rsquo; notice
                              <button
                                type="button"
                                onClick={e => { e.stopPropagation(); openMenus() }}
                                style={{ display: 'block', marginTop: 2, background: 'none', border: 'none', padding: 0, font: 'inherit', fontWeight: 700, color: BLUE, textDecoration: 'underline', cursor: 'pointer' }}
                              >
                                Choose a later date
                              </button>
                            </div>
                          )}
                          {qty > 0 && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 6 }}>
                              <div style={{ width: 18, height: 18, borderRadius: '50%', background: BLUE, color: '#fff', fontSize: 10, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{qty}</div>
                              <span style={{ fontSize: 11, color: BLUE, fontWeight: 600 }}>in order</span>
                            </div>
                          )}
                        </div>
                        {/* RIGHT: image — only rendered if image exists */}
                        {imgUrl && (
                          <div style={{ width: 100, height: 100, borderRadius: 8, overflow: 'hidden', flexShrink: 0, position: 'relative', alignSelf: 'flex-start' }}>
                            {/* Shown at 100x100: requested at that size, lazy (lib/card-image.ts). */}
                            <Image {...nextImageSource(imgUrl, 1)!} alt={pkg.name} width={100} height={100} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={hideImageOnError} />
                            {inventory != null && inventory > 0 && (
                              <div style={{ position: 'absolute', top: 6, left: 6, background: '#EF4444', color: '#fff', borderRadius: 20, fontSize: 9, fontWeight: 700, padding: '2px 6px' }}>{inventory} left</div>
                            )}
                            {qty > 0 && (
                              <div style={{ position: 'absolute', top: 6, right: 6, background: BLUE, color: '#fff', borderRadius: '50%', width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 800 }}>{qty}</div>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
              )
            })}
            </>
          )}
        </div>

        {/* RIGHT: sticky cart — explicit flex basis so it can't expand
            and push the left column out from under it. Hidden after
            hydration on mobile viewports (see isMobileViewport). */}
        {isMobileViewport !== true && menuData.length > 0 && (
        <div className="order-sidebar" style={{ flex: '0 0 340px', width: 340, alignSelf: 'stretch' }}>
          <div style={{ position: 'sticky', top: (hasSelection ? 106 : 68) + (showCategoryBar ? CATEGORY_BAR_H : 0) }}>
            {/* max-height is set from live geometry by the effect above
                (cartCardRef); .order-cart-card in the <style> block is only the
                pre-hydration fallback. Do not add maxHeight back inline. */}
            <div ref={cartCardRef} className="order-cart-card" style={{ background: '#fff', borderRadius: 16, border: '1.5px solid #f0f0f0', boxShadow: '0 4px 24px rgba(0,0,0,0.06)', overflowY: 'auto', marginBottom: cart.length > 0 && fmRef ? 10 : 0 }}>
              <div style={{ padding: '16px 16px 14px', borderBottom: '1px solid #f0f0f0', position: 'sticky', top: 0, background: '#fff', zIndex: 1 }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: DARK }}>Order Summary</div>
                <div style={{ fontSize: 12, color: '#727272' }}>{restaurant.name}</div>
              </div>
              {cartPanel}
            </div>
            {/* CHECKOUT button — outside the card */}
            {fmRef && (
              <button
                ref={cartCtaRef}
                onClick={() => startCheckout(false)}
                disabled={!canCheckout}
                onMouseOver={e => { if (canCheckout) e.currentTarget.style.background = '#4A5FD4' }}
                onMouseOut={e => { if (canCheckout) e.currentTarget.style.background = '#586CE1' }}
                style={{ width: '100%', padding: '15px 18px', border: 'none', borderRadius: 12, background: canCheckout ? '#586CE1' : '#e0e0e0', color: canCheckout ? '#fff' : '#727272', fontSize: 14, fontWeight: 700, fontFamily: F, cursor: canCheckout ? 'pointer' : 'default', textAlign: 'center', boxShadow: canCheckout ? '0 4px 16px rgba(91,111,232,0.28)' : 'none', transition: 'all 0.15s' }}>
                {ctaLabel}
              </button>
            )}
          </div>
        </div>
        )}
      </div>

      {/* Mobile bottom bar — hidden after hydration on desktop viewports, and
          hidden entirely when there's no valid menu (nothing to order). */}
      {isMobileViewport !== false && menuData.length > 0 && (
      <div className="mobile-order-bar" style={{ display: 'none', position: 'fixed', bottom: 0, left: 0, right: 0, padding: '12px 16px', paddingBottom: 'calc(12px + env(safe-area-inset-bottom, 0px))', background: '#fff', borderTop: '1px solid #f0f0f0', boxShadow: '0 -4px 16px rgba(0,0,0,0.06)', zIndex: 100 }}>
        <button onClick={() => { if (cartSlotProblem) { openMenus(cartMenuIdx >= 0 ? cartMenuIdx : activeMenuIdx); return } setNowTs(Date.now()); setMobileCartOpen(true) }}
          onMouseOver={e => { if (cartCount > 0) e.currentTarget.style.background = '#4A5FD4' }}
          onMouseOut={e => { if (cartCount > 0) e.currentTarget.style.background = '#586CE1' }}
          style={{ width: '100%', padding: '14px', background: cartCount > 0 ? '#586CE1' : '#e8e8e8', color: cartCount > 0 ? '#fff' : '#727272', border: 'none', borderRadius: 12, fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: F, boxShadow: cartCount > 0 ? '0 4px 14px rgba(91,111,232,0.28)' : 'none' }}>
          {ctaLabel}
        </button>
      </div>
      )}

      {mobileCartOpen && (
        <div style={{ position: 'fixed', inset: 0, background: '#fff', zIndex: 600, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid #f0f0f0', position: 'sticky', top: 0, background: '#fff', zIndex: 1, flexShrink: 0 }}>
            <div><div style={{ fontSize: 15, fontWeight: 800, color: DARK }}>Order Summary</div><div style={{ fontSize: 12, color: '#727272' }}>{restaurant.name}</div></div>
            <button onClick={() => setMobileCartOpen(false)} style={{ background: '#f0f0f0', border: 'none', cursor: 'pointer', width: 32, height: 32, borderRadius: '50%', fontSize: 18, color: '#555', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>×</button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {cartPanel}
          </div>
          {fmRef && (
            <div style={{ padding: '12px 16px', paddingBottom: 'calc(12px + env(safe-area-inset-bottom, 0px))', borderTop: '1px solid #f0f0f0', background: '#fff', flexShrink: 0 }}>
              <button
                onClick={() => startCheckout(true)}
                disabled={!canCheckout}
                onMouseOver={e => { if (canCheckout) e.currentTarget.style.background = '#4A5FD4' }}
                onMouseOut={e => { if (canCheckout) e.currentTarget.style.background = '#586CE1' }}
                style={{ width: '100%', padding: '15px 18px', border: 'none', borderRadius: 12, background: canCheckout ? '#586CE1' : '#e0e0e0', color: canCheckout ? '#fff' : '#727272', fontSize: 14, fontWeight: 700, fontFamily: F, cursor: canCheckout ? 'pointer' : 'default', textAlign: 'center', boxShadow: canCheckout ? '0 4px 16px rgba(91,111,232,0.28)' : 'none', transition: 'all 0.15s' }}>
                {ctaLabel}
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── Menus Modal ────────────────────────────────────────────────────── */}
      {menusOpen && (
        <div onClick={closeMenus} className="menus-modal-overlay"
          style={{ position: 'fixed', inset: 0, background: 'rgba(10,0,20,0.55)', zIndex: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {/* LAYOUT: a flex column — fixed header, scrollable middle, PINNED
              footer. The footer holds "Start Order", which must always be
              visible and tappable: when the whole modal scrolled as one box
              (capped at 600px), a restaurant with several menus (Colonial
              Ranch, 5) pushed the button below the cap — 38px of it hidden on
              desktop, all of it on iPhone SE. Height comes from
              .menus-modal (dvh + safe-area aware) in the <style> block. */}
          <div onClick={e => e.stopPropagation()} className="menus-modal"
            style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 500, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '18px 20px 16px', borderBottom: '1px solid #f0f0f0', flexShrink: 0 }}>
              <div style={{ fontSize: 17, fontWeight: 800, color: DARK, letterSpacing: '-0.02em' }}>Menus</div>
              <button onClick={closeMenus} style={{ background: '#f4f4f8', border: 'none', cursor: 'pointer', width: 32, height: 32, borderRadius: '50%', fontSize: 18, color: '#555', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: F }}>×</button>
            </div>

            {/* Why the picker opened by itself: the chosen slot isn't bookable on this menu */}
            {pickerNotice && (
              <div role="status" data-testid="picker-notice" style={{ padding: '12px 20px', background: '#FFF7ED', borderBottom: '1px solid #f0f0f0', flexShrink: 0, fontSize: 13, color: '#7C2D12', lineHeight: 1.5 }}>
                {pickerNotice}
              </div>
            )}

            {/* Warn-and-clear — a different menu than what's in the cart was picked */}
            {pendingMenuSwitchIdx != null && (
              <div style={{ padding: '14px 20px', background: '#FFF7ED', borderBottom: '1px solid #f0f0f0', flexShrink: 0 }}>
                <div style={{ fontSize: 13, color: '#7C2D12', marginBottom: 10, lineHeight: 1.5 }}>
                  Switching menus will clear the {cartCount} item{cartCount === 1 ? '' : 's'} already in your cart — orders can only include items from one menu at a time.
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button onClick={cancelMenuSwitch}
                    style={{ flex: 1, height: 36, borderRadius: 8, border: '1.5px solid #e0e0e0', background: '#fff', color: DARK, fontFamily: F, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                    Cancel
                  </button>
                  <button onClick={confirmMenuSwitch}
                    style={{ flex: 1, height: 36, borderRadius: 8, border: 'none', background: '#B42318', color: '#fff', fontFamily: F, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
                    Clear cart &amp; switch
                  </button>
                </div>
              </div>
            )}

            {/* Scrollable middle — everything between the header and the
                pinned Start Order footer. minHeight 0 lets it shrink below its
                content so the footer never gets pushed out. */}
            <div className="menus-modal-body" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch' } as React.CSSProperties}>

            {/* Menu list — scrollable, capped height, with a "more menus" cue
                when entries are hidden below. */}
            <div style={{ position: 'relative', borderBottom: '1px solid #f0f0f0' }}>
            <div ref={menuListRef} onScroll={updateMenuListCue} className="menus-modal-list" data-testid="menus-list"
              style={{ overflowY: 'auto', overscrollBehavior: 'contain' }}>
              {menuData.map((s, i) => {
                const nextAvail = getMenuNextAvail(s.menu)
                const isSel = tempMenuIdx === i
                return (
                  <div key={s.menu.reference}>
                    <div onClick={() => selectMenuInModal(i)}
                      style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 20px', cursor: 'pointer', background: isSel ? '#fafafa' : '#fff', transition: 'background 0.1s' }}>
                      {menuData.length > 1 && (
                        <div style={{ width: 18, height: 18, borderRadius: '50%', border: `2px solid ${isSel ? DARK : '#ccc'}`, background: isSel ? DARK : '#fff', flexShrink: 0, marginTop: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.12s' }}>
                          {isSel && <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#fff' }} />}
                        </div>
                      )}
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 14, fontWeight: 600, color: '#111', marginBottom: 2 }}>
                          {s.menu.name}
                        </div>
                        {nextAvail && <div style={{ fontSize: 12, color: '#727272' }}>{nextAvail}</div>}
                      </div>
                    </div>
                    {i < menuData.length - 1 && <div style={{ height: 1, background: '#f0f0f0', margin: '0 20px' }} />}
                  </div>
                )
              })}
            </div>
            {menuListMoreBelow && (
              <button type="button"
                onClick={() => { const el = menuListRef.current; if (el) el.scrollBy({ top: el.clientHeight * 0.8, behavior: 'smooth' }) }}
                aria-label="Scroll to see more menus"
                style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 34, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 5, background: 'linear-gradient(180deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.95) 65%)', fontFamily: F, fontSize: 12, fontWeight: 600, color: '#585786' }}>
                More menus ↓
              </button>
            )}
            </div>

            {/* Pickup / Delivery toggle */}
            <div style={{ padding: '14px 20px', borderBottom: '1px solid #f0f0f0' }}>
              <div style={{ display: 'flex', border: '1.5px solid #e0e0e0', borderRadius: 10, overflow: 'hidden' }}>
                {(['PICKUP', 'DELIVERY'] as const).map(type => {
                  const enabled = mMenuAvail.includes(type)
                  const active = tempType === type
                  return (
                    <button key={type} type="button" disabled={!enabled} aria-pressed={active} onClick={() => { if (enabled) switchTempType(type) }}
                      style={{ flex: 1, height: 40, background: active ? DARK : '#fff', color: active ? '#fff' : enabled ? '#444' : '#ccc', border: 'none', cursor: enabled ? 'pointer' : 'default', fontFamily: F, fontSize: 14, fontWeight: active ? 700 : 500, transition: 'all 0.12s' }}>
                      {type === 'PICKUP' ? 'Pickup' : 'Delivery'}
                    </button>
                  )
                })}
              </div>
              {mMenuOnly && (
                <div data-testid="fulfilment-only-notice" style={{ marginTop: 8, fontSize: 12, color: '#555', lineHeight: 1.45 }}>
                  {mMenuOnly}
                </div>
              )}
            </div>

            {/* Delivery address — only when Delivery selected */}
            {tempType === 'DELIVERY' && (
              <div style={{ padding: '12px 20px', borderBottom: '1px solid #f0f0f0' }}>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <span style={{ position: 'absolute', left: 10, fontSize: 15, pointerEvents: 'none' }}>🔍</span>
                  <input
                    ref={addrInputRef}
                    type="text"
                    value={deliveryAddrLine}
                    onChange={e => { setDeliveryAddrLine(e.target.value); setAddrValidated(false); setAddrError('') }}
                    placeholder="Enter delivery address..."
                    style={{ width: '100%', height: 40, paddingLeft: 34, paddingRight: addrValidated ? 32 : addrValidating ? 32 : 10, border: `1.5px solid ${addrValidated ? '#22C55E' : addrError ? '#EF4444' : '#e8e8e8'}`, borderRadius: 8, fontSize: 13, fontFamily: F, color: DARK, outline: 'none', boxSizing: 'border-box' }}
                  />
                  {addrValidating && <span style={{ position: 'absolute', right: 10, fontSize: 12, color: '#727272' }}>…</span>}
                  {addrValidated && !addrValidating && <span style={{ position: 'absolute', right: 10, color: '#22C55E', fontSize: 16, fontWeight: 700 }}>✓</span>}
                </div>
                {addrError && <div style={{ fontSize: 12, color: '#EF4444', marginTop: 5 }}>{addrError}</div>}
                {/* NO DELIVERY FEE HERE, DELIBERATELY. This modal opens before the
                    cart exists, and validate-address is called with no subtotal, so
                    a third-party menu's fee (15% of subtotal, capped at $85) came
                    back as $0.00 — rendering "Delivery fee: $0.00", which reads as
                    free delivery. An own-delivery menu has a flat fee so its number
                    happened to be right, but showing a fee for one delivery type and
                    not the other is worse than showing neither. The fee belongs in
                    the Order Summary panel and at checkout, where a real subtotal
                    exists — see previewDelivery. The ✓ / error states above stay:
                    the customer still needs to know if they're out of radius. */}
                {/* Apt/suite (line 2) + delivery instructions — optional, no re-validation needed. */}
                <input
                  value={deliveryAddr2}
                  onChange={e => setDeliveryAddr2(e.target.value)}
                  placeholder="Apt, suite, floor (optional)"
                  style={{ width: '100%', height: 38, marginTop: 8, padding: '0 10px', border: '1.5px solid #e8e8e8', borderRadius: 8, fontSize: 13, fontFamily: F, color: DARK, outline: 'none', boxSizing: 'border-box' }}
                />
                <input
                  value={deliveryInstr}
                  onChange={e => setDeliveryInstr(e.target.value)}
                  placeholder="Delivery instructions (optional)"
                  style={{ width: '100%', height: 38, marginTop: 6, padding: '0 10px', border: '1.5px solid #e8e8e8', borderRadius: 8, fontSize: 13, fontFamily: F, color: DARK, outline: 'none', boxSizing: 'border-box' }}
                />
              </div>
            )}

            {/* Hard cutoff passed (or nothing bookable) → ordering closed */}
            {mMenuClosed && (
              <div style={{ margin: '14px 20px 0', padding: '10px 14px', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, fontSize: 13, color: '#B91C1C', fontWeight: 600 }}>
                Ordering for this menu has closed.
              </div>
            )}

            {/* Date + Time row */}
            <div style={{ padding: '14px 20px 10px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, opacity: mMenuClosed ? 0.5 : 1, pointerEvents: mMenuClosed ? 'none' : 'auto' }}>
              <div>
                <div style={{ fontSize: 11, color: '#727272', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 5 }}>Date</div>
                <button ref={dateButtonRef} onClick={openCalendar}
                  style={{ width: '100%', height: 40, border: `1.5px solid ${calOpen ? BLUE : '#e8e8e8'}`, borderRadius: 8, background: '#fff', cursor: 'pointer', fontFamily: F, fontSize: 13, textAlign: 'left', padding: '0 10px', color: tempDate ? DARK : '#727272', display: 'flex', alignItems: 'center', gap: 6, transition: 'border-color 0.12s' }}>
                  <span style={{ flexShrink: 0 }}>📅</span>
                  <span>{tempDate ? fmtDateMD(tempDate) : 'Select date'}</span>
                </button>
              </div>
              <div>
                <div style={{ fontSize: 11, color: '#727272', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 5 }}>Time</div>
                <select value={tempTime} onChange={e => setTempTime(e.target.value)}
                  aria-label="Pickup or delivery time"
                  style={{ width: '100%', height: 40, border: '1.5px solid #e8e8e8', borderRadius: 8, padding: '0 10px', fontSize: 13, color: tempTime ? DARK : '#727272', fontFamily: F, background: '#fff', cursor: 'pointer', outline: 'none' }}>
                  <option value="">Select time</option>
                  {mModalTimes.map(t => <option key={t} value={t}>{formatTimeWindow(t, deliveryWindow, tempType === 'DELIVERY')}</option>)}
                </select>
              </div>
            </div>

            {/* Headcount — optional (hidden entirely for restaurants in HEADCOUNT_HIDDEN_REFS) */}
            {!hideHeadcount && (
              <div style={{ padding: '6px 20px 14px' }}>
                <div style={{ fontSize: 11, color: '#727272', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 5 }}>
                  Headcount <span style={{ color: '#727272', fontWeight: 500, textTransform: 'none', letterSpacing: 0 }}>· optional</span>
                </div>
                <input
                  type="number" inputMode="numeric" min={1}
                  value={tempHeadcount}
                  onChange={e => setTempHeadcount(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="e.g. 40"
                  aria-label="Headcount (optional)"
                  style={{ width: '100%', height: 40, border: '1.5px solid #e8e8e8', borderRadius: 8, padding: '0 10px', fontSize: 13, color: DARK, fontFamily: F, background: '#fff', outline: 'none' }}
                />
              </div>
            )}

            </div>{/* /menus-modal-body */}

            {/* Start Order CTA — pinned footer, never scrolls away */}
            <div style={{ padding: '12px 20px 16px', borderTop: '1px solid #f0f0f0', background: '#fff', flexShrink: 0 }}>
              <button onClick={startOrder} disabled={!canStartOrder}
                style={{ width: '100%', height: 48, background: canStartOrder ? DARK : '#e0e0e0', color: canStartOrder ? '#fff' : '#727272', border: 'none', borderRadius: 24, fontSize: 15, fontWeight: 700, cursor: canStartOrder ? 'pointer' : 'default', fontFamily: F, transition: 'all 0.15s', boxShadow: canStartOrder ? '0 4px 14px rgba(26,16,40,0.22)' : 'none' }}>
                Start Order
              </button>
              {hasSelection && (
                <button onClick={() => {
                  const pending = pendingItemRef.current
                  if (pending) { pendingItemRef.current = null; handleAddClickInner(pending) }
                  closeMenus()
                }} style={{ display: 'block', width: '100%', textAlign: 'center', marginTop: 10, padding: '8px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: '#727272', fontFamily: F }}>
                  Keep current selection
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Calendar popover — fixed position, outside modal DOM ──────────── */}
      {calOpen && calPos && (
        <>
          <div onClick={() => setCalOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 800 }} />
          <div onClick={e => e.stopPropagation()}
            style={{ position: 'fixed', top: calPos.top, left: calPos.left, width: 288, background: '#fff', borderRadius: 12, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', border: '1px solid #e8e8e8', padding: '12px 14px', zIndex: 900 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <button onClick={prevMonth} style={{ width: 28, height: 28, borderRadius: 7, border: '1.5px solid #e8e8e8', background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, color: DARK, fontFamily: F }}>‹</button>
              <span style={{ fontSize: 13, fontWeight: 700, color: DARK, fontFamily: F }}>{MONTH_NAMES[calMonth]} {calYear}</span>
              <button onClick={nextMonth} style={{ width: 28, height: 28, borderRadius: 7, border: '1.5px solid #e8e8e8', background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, color: DARK, fontFamily: F }}>›</button>
            </div>
            <MonthCalendar year={calYear} month={calMonth} availSet={mAvailSet} todayIso={todayIso} selDate={tempDate} onSelect={handleDateSelect} />
          </div>
        </>
      )}

      {/* ── Checkout Drawer ────────────────────────────────────────────────── */}
      {checkoutOpen && fmRef && (
        <CheckoutDrawer
          fmRef={fmRef} fmSlug={fmSlug} restaurantName={restaurant.name}
          cart={cart} selDate={selDate} selTime={selTime} orderType={orderType}
          deliveryOrderTimeWindows={deliveryWindow}
          includeUtensils={includeUtensils}
          addr={addr} subtotal={subtotal} tipAmt={tipAmt} svcAmt={svcAmt} serviceChargePct={svcPct} minOrder={minOrder}
          headcount={headcount} onHeadcount={setHeadcount} hideHeadcount={hideHeadcount}
          menuReference={checkoutMenu?.reference ?? null}
          slotProblemText={cartSlotProblem ? slotProblemText(cartSlotProblem, checkoutMenu?.name, selDate, selTime) : null}
          slotNextLabel={cartSlotProblem?.next ? slotNextLabel(cartSlotProblem, selDate) : null}
          onUseNextSlot={() => applyNextSlot(cartSlotProblem)}
          recheckSlot={slotStillBookable}
          offeredTypes={checkoutTypes}
          isFirstParty={isFirstParty}
          isDirectEntry={isDirectEntry}
          directEntryMethod={directEntryMethod}
          funnelSessionId={funnelSessionId}
          onChangeAddress={() => { setCheckoutOpen(false); openMenus() }}
          onPromoChange={setSummaryPromo}
          onClose={() => setCheckoutOpen(false)}
        />
      )}

      {/* ── Add-ons / Modifiers Modal ──────────────────────────────────────── */}
      {addOnsPkg && (
        <div onClick={() => setAddOnsPkg(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(10,0,20,0.55)', zIndex: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} className="item-modal"
            style={{ background: '#fff', borderRadius: 20, width: '100%', maxWidth: 460, display: 'flex', flexDirection: 'column', boxShadow: '0 32px 80px rgba(0,0,0,0.22)', overflow: 'hidden' }}>
            {/* Sticky bar: ONLY the item title stays pinned as the body scrolls, with a
                subtle bottom border. The image + description + price scroll away below,
                freeing space for the ordering options. */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '14px 22px', flexShrink: 0, borderBottom: '1px solid #f0f0f0' }}>
              <div style={{ fontSize: 17, fontWeight: 800, color: DARK, letterSpacing: '-0.02em', flex: 1, minWidth: 0 }}>{addOnsPkg.name}</div>
              <button onClick={() => setAddOnsPkg(null)} style={{ background: '#f4f4f8', border: 'none', cursor: 'pointer', width: 32, height: 32, borderRadius: '50%', fontSize: 18, color: '#555', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>×</button>
            </div>
            <div style={{ overflowY: 'auto', padding: '16px 22px', flex: 1 }}>
              {/* Image + description + price — scroll away normally (not pinned). */}
              {(addOnsPkg.imageUrl || addOnsPkg.image?.reference) && (
                <div style={{ position: 'relative', height: 140, background: 'linear-gradient(135deg,#f4f4fb,#eaeaf6)', overflow: 'hidden', borderRadius: 12, marginBottom: 14 }}>
                  {/* Modal is at most 460 wide (416px image), else the screen less 76px. */}
                  <Image {...nextImageSource(addOnsPkg.imageUrl || pkgImg(addOnsPkg.image!.reference, 550), 140 / 416)!} alt={addOnsPkg.name} fill sizes="(max-width: 492px) calc(100vw - 76px), 416px" style={{ objectFit: 'cover' }} onError={hideImageOnError} />
                </div>
              )}
              <div style={{ marginBottom: 18 }}>
                {addOnsPkg.description && (
                  <p style={{ fontSize: 13, color: '#585786', lineHeight: 1.55, margin: '0 0 8px' }}>{addOnsPkg.description}</p>
                )}
                <div style={PRICE_ROW}>
                  <span style={PRICE_TEXT}>{packagePriceLabel(addOnsPkg)}</span>
                  {servesText(addOnsPkg.serves) && <><span style={PRICE_SEP}>|</span><span style={SERVES_TEXT}>Serves {servesText(addOnsPkg.serves)}</span></>}
                </div>
                {/* QUANTITY FIRST, above the modifier groups. It used to sit
                    second-to-last, below Special Instructions — so the one control
                    that says "you can order several of these" was the last thing a
                    customer met, and for Boxed Lunches (where the whole point is
                    ordering a dozen) it was routinely missed. Deciding how many
                    comes before deciding what goes in them. */}
                <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #f0f0f0' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: DARK }}>Quantity</span>
                {(() => {
                  const minQty = minAddOnsQty()
                  const atMin = addOnsQty <= minQty
                  return (
                    <button onClick={() => { if (!atMin) setAddOnsQty(q => Math.max(minQty, q - 1)) }} disabled={atMin}
                      style={{ width: 32, height: 32, borderRadius: 8, border: '1.5px solid #e8e8e8', background: atMin ? '#f0f0f0' : '#fff', cursor: atMin ? 'default' : 'pointer', fontSize: 16, color: atMin ? '#727272' : DARK, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: F }}>−</button>
                  )
                })()}
                <span style={{ fontSize: 15, fontWeight: 700, color: DARK, minWidth: 24, textAlign: 'center' }}>{addOnsQty}</span>
                {(() => {
                  const maxQty = maxAddOnsQty()
                  const atMax = maxQty != null && addOnsQty >= maxQty
                  return (
                    <button onClick={() => { if (!atMax) setAddOnsQty(q => q + 1) }} disabled={atMax}
                      style={{ width: 32, height: 32, borderRadius: 8, border: '1.5px solid #e8e8e8', background: atMax ? '#f0f0f0' : '#fff', cursor: atMax ? 'default' : 'pointer', fontSize: 16, color: atMax ? '#727272' : DARK, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: F }}>+</button>
                  )
                })()}
                {maxAddOnsQty() != null && addOnsPkg?.showRemainingCount === true && (
                  <span style={{ fontSize: 12, color: '#EF4444', fontWeight: 600 }}>{maxAddOnsQty()} left for this date</span>
                )}
              </div>
              {/* The item's minimum, phrased like the group picker's own
                  requirement line ("Select exactly 2" / "Select 2–8") so both
                  minimums read as the same kind of rule. Taken from minQuantity
                  directly — NOT from `serves`, which is descriptive free text and
                  need not match the real minimum. */}
              {minAddOnsQty() > 1 && (
                <div style={{ fontSize: 12, color: minExceedsRemaining() ? '#EF4444' : '#727272', marginTop: 6 }}>
                  {minExceedsRemaining()
                    ? addOnsPkg?.showRemainingCount === true
                      ? `Only ${maxAddOnsQty()} left for this date — this item needs at least ${minAddOnsQty()}.`
                      : `Not enough left for this date — this item needs at least ${minAddOnsQty()}.`
                    : `Select ${minAddOnsQty()}+`}
                </div>
              )}
                </div>
                <DietaryBadges pkg={addOnsPkg} size="modal" />
                {hasDietaryInfo(addOnsPkg) && (
                  <div style={{ fontSize: 11.5, color: '#8a89a8', marginTop: 8, lineHeight: 1.5 }}>
                    Provided by {restaurant.name}.
                  </div>
                )}
              </div>
              {(addOnsPkg.extraItemsGroups ?? []).map(group => {
                const total = groupTotal(group)
                const isRequired = group.minSelectedItems > 0
                const isFull = total >= group.maxSelectedItems
                const isValid = isGroupValid(group)
                return (
                  <div key={group.reference} style={{ marginBottom: 24 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 4 }}>
                      <div>
                        <span style={{ fontSize: 14, fontWeight: 700, color: DARK }}>{group.externalName || group.name}</span>
                        <ModifierGroupBadge isRequired={isRequired} isValid={isValid} />
                      </div>
                      <span style={{ fontSize: 12, color: isValid ? '#22C55E' : '#727272', fontWeight: 600 }}>{total} of {group.maxSelectedItems} selected</span>
                    </div>
                    {group.minSelectedItems > 0 && (
                      <div style={{ fontSize: 12, color: '#727272', marginBottom: 10 }}>
                        Select {group.minSelectedItems === group.maxSelectedItems ? `exactly ${group.minSelectedItems}` : `${group.minSelectedItems}–${group.maxSelectedItems}`}
                      </div>
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {group.addOns.map(addOn => {
                        const qty = selAddOns[group.reference]?.[addOn.reference] ?? 0
                        return (
                          <div key={addOn.reference} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 10, border: `1.5px solid ${qty > 0 ? BLUE : '#e8e8e8'}`, background: qty > 0 ? '#EEF0FD' : '#fff', transition: 'all 0.12s' }}>
                            <div>
                              <span style={{ fontSize: 14, color: DARK, fontWeight: qty > 0 ? 600 : 400 }}>{addOn.name}</span>
                              {addOn.price > 0 && <span style={{ fontSize: 12, color: BLUE, fontWeight: 700, marginLeft: 8 }}>+{formatPrice(addOn.price)}</span>}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              {qty > 0 && <button onClick={() => setAddOnQty(group.reference, addOn.reference, -1, group.maxSelectedItems)} style={{ width: 26, height: 26, borderRadius: 7, border: `1.5px solid ${BLUE}`, background: '#fff', cursor: 'pointer', fontSize: 14, color: BLUE, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: F }}>−</button>}
                              {qty > 0 && <span style={{ fontSize: 14, fontWeight: 800, color: BLUE, minWidth: 18, textAlign: 'center' }}>{qty}</span>}
                              <button onClick={() => { if (!isFull) setAddOnQty(group.reference, addOn.reference, 1, group.maxSelectedItems) }} disabled={isFull}
                                style={{ width: 26, height: 26, borderRadius: 7, border: 'none', background: isFull ? '#f0f0f0' : BLUE, cursor: isFull ? 'default' : 'pointer', fontSize: 14, color: isFull ? '#727272' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: F }}>+</button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
              {addOnsPkg.allowedSpecialInstructions && (
                <div style={{ marginBottom: 16 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: DARK, marginBottom: 6 }}>Special Instructions</div>
                  <textarea value={addOnsNote} onChange={e => setAddOnsNote(e.target.value)} placeholder="Allergies, dietary restrictions, requests…" rows={3}
                    style={{ width: '100%', padding: '10px 12px', border: '1.5px solid #e8e8e8', borderRadius: 10, fontSize: 13, fontFamily: F, color: DARK, resize: 'vertical', outline: 'none', boxSizing: 'border-box' }} />
                </div>
              )}

            </div>
            <div style={{ padding: '14px 22px', borderTop: '1px solid #f0f0f0', flexShrink: 0 }}>
              <button onClick={confirmAddOns} disabled={orderingPaused || !canConfirmAddOns()}
                style={{ width: '100%', padding: '13px', background: (!orderingPaused && canConfirmAddOns()) ? BLUE : '#e8e8e8', color: (!orderingPaused && canConfirmAddOns()) ? '#fff' : '#bbb', border: 'none', borderRadius: 12, fontSize: 14, fontWeight: 700, cursor: (!orderingPaused && canConfirmAddOns()) ? 'pointer' : 'default', fontFamily: F, boxShadow: (!orderingPaused && canConfirmAddOns()) ? '0 4px 14px rgba(91,111,232,0.25)' : 'none', transition: 'all 0.15s' }}>
                {orderingPaused ? 'Not accepting orders right now' : <>Add to Order — {formatPrice(addOnsRunningPrice())}</>}
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&display=swap');
        * { box-sizing: border-box; }
        @keyframes pricingPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
        .pkg-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
        .pkg-card:hover { box-shadow: 0 4px 16px rgba(0,0,0,0.09) !important; }
        input:focus, textarea:focus, select:focus { border-color: ${BLUE} !important; box-shadow: 0 0 0 3px rgba(91,111,232,0.1) !important; }
        .pac-container { z-index: 999 !important; font-family: 'DM Sans', sans-serif !important; }
        @media (max-width: 900px) {
          .order-sidebar { display: none !important; }
          .mobile-order-bar { display: block !important; }
        }
        /* Item detail modal height — leave a clear margin from the screen edges so
           it doesn't crowd the border on mobile (dvh accounts for browser chrome). */
        .item-modal { max-height: calc(100vh - 96px); max-height: calc(100dvh - 96px); }
        /* Menus (date/time) modal — sized to the DYNAMIC viewport (dvh tracks
           mobile browser chrome) and kept clear of notches / home indicator.
           Its footer (Start Order) is pinned; only the middle scrolls. */
        .menus-modal-overlay { padding: 16px; padding: max(16px, env(safe-area-inset-top, 0px)) max(16px, env(safe-area-inset-right, 0px)) max(16px, env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px)); }
        .menus-modal { max-height: min(600px, calc(100vh - 32px)); max-height: min(600px, calc(100dvh - 32px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))); }
        .menus-modal-list { max-height: 270px; max-height: min(270px, 34dvh); }
        /* Pre-hydration fallback only — the live cap is computed in JS
           (cartCardRef effect) from the real sticky offset. */
        .order-cart-card { max-height: calc(100vh - 247px); }
        /* #3: sticky menu/category tabs are mobile-only; the in-header row shows on
           desktop. */
        .menu-tabs-sticky { display: none; }
        @media (max-width: 900px) {
          .menu-tabs-inline { display: none !important; }
          .menu-tabs-sticky { display: block !important; }
        }
        /* Category bar: sticks below the header + date bar on desktop, below
           the date bar + menu tabs on mobile (the header scrolls away there).
           Section scroll margins match, for anything that jumps by anchor. */
        .category-tabs-sticky { top: var(--cat-top-desktop); }
        .menu-category-section { scroll-margin-top: ${desktopStickyOffset + CATEGORY_BAR_H + 12}px; }
        .category-tabs-scroll { scrollbar-width: none; -webkit-overflow-scrolling: touch; }
        .category-tabs-scroll::-webkit-scrollbar { display: none; }
        @media (max-width: 900px) {
          .category-tabs-sticky { top: var(--cat-top-mobile); }
          .menu-category-section { scroll-margin-top: ${mobileStickyOffset + CATEGORY_BAR_H + 12}px; }
          .category-tabs-scroll { padding: 0 12px !important; }
        }
        @media (max-width: 768px) {
          .pkg-grid { grid-template-columns: 1fr !important; }
        }
        @media (max-width: 900px) {
          .powered-by-badge { display: none !important; }
        }
        /* On mobile only, the page header scrolls away normally instead of
           sticking — only the date/time bar and the category/menu tabs below
           it stay frozen. .date-time-sticky's top drops from 50 (flush below
           the sticky header, desktop) to 0 (flush with the viewport, since
           nothing is reserved above it once the header scrolls off). */
        /* The cart alerts (slot no longer bookable, item needs more notice): full width on a phone and
           above the fixed cart bar, not a narrow box over it. */
        @media (max-width: 900px) {
          .cart-alert { width: calc(100vw - 32px); bottom: calc(88px + env(safe-area-inset-bottom)) !important; box-sizing: border-box; }
        }
        @media (max-width: 900px) {
          .header-scroll-mobile { position: static !important; }
          .date-time-sticky { top: 0 !important; }
        }
      `}</style>

      {/* ── Lead-time conflict banner ──────────────────────────────────────
          Shown whenever the cart holds an item the SELECTED date cannot
          support. Derived from cartLeadBreaches, so it appears on any path
          that moves the date and disappears the moment the conflict is
          resolved — there is no dismiss, because dismissing would leave a cart
          that cannot check out with nothing on screen saying why.

          THE ITEMS ARE NAMED AND NEVER DROPPED. Silently removing an $899
          Grand Slam because the customer nudged the date is a worse outcome
          than the block itself; the customer decides which of the two things
          they actually wanted. */}
      {/* ── Chosen slot no longer bookable on the cart's menu ─────────────
          Same shape as the lead-time banner below, and shown instead of it: moving the time usually
          settles both. No dismiss, for the same reason: the cart can't check out until it is resolved,
          and the screen must say why. Hidden while checkout is open, which shows its own copy. */}
      {cartSlotProblem && !checkoutOpen && (
        <div role="alert" data-testid="slot-problem" className="cart-alert" style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: '#fff', border: '1px solid #FDA29B', borderLeft: '4px solid #B42318', color: DARK, padding: '14px 18px', borderRadius: 12, fontSize: 13, fontFamily: F, zIndex: 950, boxShadow: '0 8px 28px rgba(0,0,0,0.18)', maxWidth: 'min(460px, calc(100vw - 32px))' }}>
          <div style={{ fontWeight: 800, marginBottom: 4 }}>
            {cartSlotProblem.kind === 'expired' ? 'That time needs more notice now' : 'That time isn\u2019t available'}
          </div>
          <div style={{ color: '#585786', lineHeight: 1.55 }}>
            {slotProblemText(cartSlotProblem, checkoutMenu?.name, selDate, selTime)}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            {cartSlotProblem.next && (
              <button type="button" onClick={() => applyNextSlot(cartSlotProblem)} style={{ padding: '8px 14px', borderRadius: 999, border: 'none', background: BLUE, color: '#fff', fontSize: 12.5, fontWeight: 700, fontFamily: F, cursor: 'pointer' }}>
                Use {slotNextLabel(cartSlotProblem, selDate)}
              </button>
            )}
            <button type="button" onClick={() => openMenus(cartMenuIdx >= 0 ? cartMenuIdx : activeMenuIdx)} style={{ padding: '8px 14px', borderRadius: 999, border: `1px solid ${BLUE}`, background: '#fff', color: BLUE, fontSize: 12.5, fontWeight: 700, fontFamily: F, cursor: 'pointer' }}>
              Choose another time
            </button>
          </div>
        </div>
      )}

      {cartLeadBreaches.length > 0 && !cartSlotProblem && (
        <div role="alert" className="cart-alert" style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: '#fff', border: '1px solid #FDA29B', borderLeft: '4px solid #B42318', color: DARK, padding: '14px 18px', borderRadius: 12, fontSize: 13, fontFamily: F, zIndex: 950, boxShadow: '0 8px 28px rgba(0,0,0,0.18)', maxWidth: 'min(460px, calc(100vw - 32px))' }}>
          <div style={{ fontWeight: 800, marginBottom: 4 }}>
            {cartLeadBreaches.length > 1 ? 'Some items need more notice' : 'This item needs more notice'}
          </div>
          <div style={{ color: '#585786', lineHeight: 1.55 }}>
            {[...new Set(cartLeadBreaches.map(b => b.name))].join(', ')}{' '}
            {cartLeadBreaches.length > 1 ? 'need' : 'needs'} {Math.max(...cartLeadBreaches.map(b => b.hours))} hours&rsquo; notice,
            so {cartLeadBreaches.length > 1 ? 'they are' : 'it is'} not available for {fmtDateShort(selDate)}.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            {prevSlotClearsConflict && prevSelRef.current && (
              <button type="button" onClick={restorePrevSlot} style={{ padding: '8px 14px', borderRadius: 999, border: 'none', background: BLUE, color: '#fff', fontSize: 12.5, fontWeight: 700, fontFamily: F, cursor: 'pointer' }}>
                Go back to {fmtDateShort(prevSelRef.current.date)}
              </button>
            )}
            <button type="button" onClick={() => openMenus()} style={{ padding: '8px 14px', borderRadius: 999, border: `1px solid ${BLUE}`, background: '#fff', color: BLUE, fontSize: 12.5, fontWeight: 700, fontFamily: F, cursor: 'pointer' }}>
              Choose a later date
            </button>
            <button type="button" onClick={removeLeadBlockedItems} style={{ padding: '8px 14px', borderRadius: 999, border: '1px solid #e5e5e5', background: '#fff', color: '#727272', fontSize: 12.5, fontWeight: 700, fontFamily: F, cursor: 'pointer' }}>
              {cartLeadBreaches.length > 1 ? 'Remove these items' : 'Remove this item'}
            </button>
          </div>
        </div>
      )}

      {/* Reorder feedback toast */}
      {reorderToast && (
        <div style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: DARK, color: '#fff', padding: '12px 20px', borderRadius: 12, fontSize: 13, fontWeight: 600, fontFamily: F, zIndex: 900, boxShadow: '0 8px 24px rgba(0,0,0,0.2)', maxWidth: 'calc(100vw - 32px)', textAlign: 'center' }}>
          {reorderToast}
        </div>
      )}

      {/* Separate-menu cart block toast (one menu per order) */}
      {cartBlockMessage && (
        <div style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: '#B42318', color: '#fff', padding: '12px 20px', borderRadius: 12, fontSize: 13, fontWeight: 600, fontFamily: F, zIndex: 900, boxShadow: '0 8px 24px rgba(0,0,0,0.2)', maxWidth: 380, textAlign: 'center' }}>
          {cartBlockMessage}
        </div>
      )}

      {/* Mode 2 — menu advisor (collapsed gold pill, bottom-right) */}
      <MenuAdvisor
        restaurant={{
          name: restaurant.name,
          cuisine: restaurant.cuisines?.[0] || restaurant.cuisine,
          location: restaurant.location || restaurant.address,
        }}
        intake={discoIntake}
        // Full live menu (every visible item across all sections/categories) so the
        // assistant reasons over the real, current menu rather than the stale file.
        packages={menuData.flatMap(s => s.categories.flatMap(c => c.mealPackages
          .filter(p => p.available !== false)
          .map(p => ({ name: p.name, description: p.description || undefined, category: c.name, serves: p.serves ?? undefined, price: p.price }))))}
        // Real order context from the setup modal (headcount, date, service type).
        orderContext={{ headcount: headcount ?? undefined, date: selDate || undefined, service: orderType }}
      />
      </main>
    </div>
  )
}
