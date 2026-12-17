'use client'
import { useState, useEffect, useRef, useMemo } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useAuthContext } from '../../../context/AuthContext'
import { buildCheckoutPayload } from '../../../../lib/pricing/checkout'
import { cartLineTotal, cartSubtotal } from '../../../../lib/pricing/cart'
import { formatCurrency } from '../../../../lib/pricing/lineItem'
import { trackEvent } from '../../../../lib/analytics'
import { conversionValue, firstConversionForOrder } from '../../../../lib/checkout-conversion'
import { fireRestaurantPurchase } from '../../../../lib/restaurant-ad-tags'
import { adTrackingOptedOut } from '../../../../lib/privacy-choices'
import { sanitizePhone, formatPhoneDisplay } from '../../../../lib/utils/phone'
import { formatTimeWindow } from '../../../../lib/utils/deliveryTimeWindow'
import { FulfillmentDateTime } from '../../../components/FulfillmentDateTime'
import { postFunnelStage, postFunnelRefusal, postCheckoutContact } from '../../../../lib/utils/funnel-session'
import { formatTime12 } from '../../../../lib/utils/time'
import { suggestDinerEmail } from '../../../../lib/diner-email-suggest'
import { placeRefusalMessage } from '../../../../lib/place-refusal-message'

const F = "'DM Sans', sans-serif"
const BLUE = '#586CE1'
const INDIGO = '#6466E8'
const DARK = '#1A1028'
const GRAD = 'linear-gradient(90deg,#6466E8 0%,#C044C8 50%,#F0468A 100%)'

// US state codes for the tax-exempt state dropdown.
const US_STATES = [
  'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS',
  'KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY',
  'NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV',
  'WI','WY','DC',
]

declare global { interface Window { Stripe?: (key: string) => any } }

// ── Types ──────────────────────────────────────────────────────────────────────
interface FmPackage {
  reference: string; name: string; price: number
  serves?: string | number | null
  image?: { reference: string } | null
}
interface CartAddOn {
  reference: string
  name: string
  price: number
  count: number
  extraItemsGroupReference: string
}
interface CartItem {
  lineId: string
  pkg: FmPackage
  quantity: number
  note?: string
  addOns: CartAddOn[]
  unitPrice: number
  // Which menu tab this item was added from — see the matching field on
  // RestaurantClient.tsx's CartItem for the full explanation.
  menuReference: string
}
interface FmDeliveryAddr { addressLine1: string; addressLine2?: string; city: string; state: string; zipcode: string; latitude?: number; longitude?: number; deliveryInstructions?: string }

interface Props {
  fmRef: string
  fmSlug: string | null
  restaurantName: string
  cart: CartItem[]
  selDate: string
  selTime: string
  orderType: 'PICKUP' | 'DELIVERY'
  // The types the cart's menu offers (menu.settings.menuAvailability via
  // RestaurantClient's menuFulfilmentTypes). Backstop: an orderType outside this
  // set is stated at the TOP of the drawer and blocks Place Order, instead of the
  // customer filling everything in and the server refusing it.
  offeredTypes?: ('PICKUP' | 'DELIVERY')[]
  // The chosen slot is no longer bookable on the cart's menu (RestaurantClient's slotProblem, the
  // Place Order gate's own check): the sentence to show, the one-tap alternative, and a fresh
  // re-check run at Place Order. Stated at the TOP of the drawer and blocks Place Order, like
  // offeredTypes above, instead of the server refusing after the card is entered.
  slotProblemText?: string | null
  slotNextLabel?: string | null
  onUseNextSlot?: () => void
  recheckSlot?: () => boolean
  // Restaurant-level delivery time-window setting ('exact' | '30_min' | '1_hour').
  // Display-only: delivery orders show the time as a range in the summary.
  deliveryOrderTimeWindows?: string
  // Per-menu "Include Utensils" toggle — when true, offer an optional utensils
  // checkbox that writes "Include utensils" to the order note at placement.
  includeUtensils?: boolean
  addr: { line1: string; line2?: string; city: string; state: string; zip: string; lat?: number | null; lng?: number | null; instructions?: string }
  // Selected menu reference — required by FM's delivery validate contract.
  menuReference?: string | null
  subtotal: number
  tipAmt: number
  svcAmt: number
  serviceChargePct?: number   // menu's service-charge % — passed to /api/order/place so the restaurant-funded discount recompute matches FM to the cent
  minOrder: number
  // Optional headcount captured upstream. If null, the review step shows
  // an inline prompt so we can still ask — Skip is allowed.
  headcount: number | null
  onHeadcount: (n: number | null) => void
  // One-off restaurant-specific customization (Almost Home) — hides the
  // headcount prompt/summary entirely for this restaurant only.
  hideHeadcount?: boolean
  // True only on the 1st-party /order/[slug] route. Selects the sourceoforder
  // wire value sent to FM ("FAMILYMEAL" when true → no lead-gen fee; "DISCO"
  // when false → 3P lead-gen fee). Defaults false so /restaurants/[slug] is
  // unchanged.
  isFirstParty?: boolean
  // Direct Entry: a restaurant admin placing on behalf of a customer (routed in
  // from /restaurant/orders/create?mode=direct-entry). Bypasses the customer
  // auth gate, places via the restaurant-authed proxy, and forces sourceoforder
  // FAMILYMEAL. method=invoice hides the card fields and sends a payment link
  // instead of charging; method=payment keeps the card UI but is gated.
  isDirectEntry?: boolean
  directEntryMethod?: 'payment' | 'invoice'
  // Checkout funnel capture (abandonment tracking) — the session id
  // RestaurantClient created/read on mount. Empty for Direct Entry (no cookie
  // exists there — see RestaurantClient's funnelSessionId effect), which
  // naturally no-ops every capture call below (postFunnelStage/recordFunnelStage
  // both skip on an empty sessionId).
  funnelSessionId?: string
  // Close the drawer and reopen the order-setup modal so the diner can
  // re-validate a different delivery address. Falls back to onClose.
  onChangeAddress?: () => void
  // Notifies the parent when a Disco/restaurant promo is applied/cleared so the
  // restaurant-page order summary can price its own preview + tip base correctly
  // (fundedBy: 'restaurant' actually reduces the subtotal pre-charge; 'disco'
  // charges full price and credits back, so the summary's preview must NOT send
  // it to the server). FM coupons are not surfaced — they're priced by FM.
  onPromoChange?: (promo: { code: string; discountAmount: number; fundedBy: 'disco' | 'restaurant' } | null) => void
  onClose: () => void
}

type DrawerStep = 'processing' | 'payment' | 'placing' | 'sent'

// A promo is one of:
//  - 'disco'      Disco-funded code: display-only discount, refunded via Stripe
//                 after the order (platform absorbs).
//  - 'restaurant' restaurant-funded code: discounts the subtotal PRE-CHARGE at
//                 /api/order/place (the restaurant absorbs it via a smaller
//                 transfer); the customer is charged the discounted total.
//  - 'fm'         legacy FM coupon (sent as couponCode; FM computes the total).
type AppliedPromo =
  | { type: 'disco'; code: string; discountAmount: number }
  | { type: 'restaurant'; code: string; discountAmount: number }
  | { type: 'fm'; code: string }

// FM computes fee + tax server-side and returns them on the order PUT
// (checkoutPricesV2 → fee, stateSalesTaxInPrice, localSalesTaxInPrice,
// otherSalesTaxInPrice — checkout-sidebar-preview.component.ts:723-726). The
// public-api v2 PUT envelope varies, so read both flat and
// data.checkoutPublicResponseDto shapes; tax = state+local+other.
function extractFmMoney(raw: any): null | {
  subtotal: number | null; fee: number; tax: number; serviceCharge: number
  deliveryFee: number | null; tips: number | null; discount: number; total: number | null
} {
  if (!raw) return null
  const d = raw?.data?.checkoutPublicResponseDto ?? raw?.data ?? raw
  const num = (v: any) => (typeof v === 'number' ? v : 0)
  const components = num(d.stateSalesTaxInPrice) + num(d.localSalesTaxInPrice) + num(d.otherSalesTaxInPrice)
  const tax = components > 0 ? components : num(d.tax ?? d.taxAmount)
  return {
    subtotal: d.subtotal ?? d.subTotal ?? null,
    fee: num(d.fee ?? d.serviceFee ?? d.platformFee),
    tax,
    serviceCharge: num(d.serviceCharge),
    deliveryFee: d.deliveryFee ?? d.delivery ?? null,
    tips: d.tipsInPrice ?? d.tips ?? null,
    discount: num(d.discount),
    total: d.total ?? d.totalAmount ?? d.totalCost ?? null,
  }
}

function fmt$(n: number) { return `$${n.toFixed(2)}` }

const fieldLabel: React.CSSProperties = { fontSize: 11, color: '#727272', fontWeight: 600, display: 'block', marginBottom: 4 }
const fieldBox: React.CSSProperties = { border: '1.5px solid #e8e8e8', borderRadius: 8, padding: '12px 12px', background: '#fff' }
function fmtDateShort(d: string) {
  try { return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) } catch { return d }
}
function fmtTime(t: string) {
  return formatTime12(t)
}

// ── Component ──────────────────────────────────────────────────────────────────
const SLOT_ERROR = 'That time is no longer available. Choose a new time at the top of checkout, then place your order.'

export default function CheckoutDrawer({
  fmRef, fmSlug, restaurantName, cart, selDate, selTime, orderType, offeredTypes, deliveryOrderTimeWindows, includeUtensils = false,
  addr, menuReference, subtotal, tipAmt, svcAmt, serviceChargePct = 0, minOrder, headcount, onHeadcount, hideHeadcount = false,
  isFirstParty = false, isDirectEntry = false, directEntryMethod = 'payment', funnelSessionId = '',
  onChangeAddress, onPromoChange, onClose,
  slotProblemText = null, slotNextLabel = null, onUseNextSlot, recheckSlot,
}: Props) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const debugPricing = searchParams?.get('debug') === 'pricing'
  const { user: authUser, openAuthModal } = useAuthContext()

  // Checkout flow
  const [step, setStep] = useState<DrawerStep>('payment')
  const [orderRef, setOrderRef] = useState('')
  // Optional utensils — only offered when the menu has Include Utensils on.
  const [wantsUtensils, setWantsUtensils] = useState(false)
  const [fmTotals, setFmTotals] = useState<any>(null)
  // Tax Exempt Account. Handled entirely Disco-side: FM keeps the tax in its
  // total/PaymentIntent and /api/order/place reduces the PI by the tax amount
  // before payment is confirmed. The tax-exempt ID + state are persisted on
  // disco_orders for the receipt/PDF/portal.
  const [taxExemptId, setTaxExemptId] = useState('')
  const [taxExemptState, setTaxExemptState] = useState('')
  const [taxExemptApplied, setTaxExemptApplied] = useState(false)
  const [taxExemptOpen, setTaxExemptOpen] = useState(false)
  // Single unified promo entry. Disco codes (display-only discount + post-order
  // Stripe refund) are tried first; a 404 from /api/promo/validate falls back to
  // an FM coupon (couponCode in the FM payload — FM computes the discount).
  const [promoOpen, setPromoOpen] = useState(false)
  const [promoInput, setPromoInput] = useState('')
  const [appliedPromo, setAppliedPromo] = useState<AppliedPromo | null>(null)
  const [promoLoading, setPromoLoading] = useState(false)
  const [promoError, setPromoError] = useState('')
  const [isFirstTimeUser, setIsFirstTimeUser] = useState(false)

  // Surface a Disco promo to the parent (restaurant-page order summary). FM
  // coupons are not a Disco credit, so they're reported as null. Display only —
  // the drawer keeps its own "full charge + note" behavior unchanged.
  useEffect(() => {
    if (!onPromoChange) return
    onPromoChange(appliedPromo?.type === 'disco' || appliedPromo?.type === 'restaurant'
      ? { code: appliedPromo.code, discountAmount: appliedPromo.discountAmount, fundedBy: appliedPromo.type }
      : null)
  }, [appliedPromo, onPromoChange])
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [waitingForAuth, setWaitingForAuth] = useState(false)
  // Inline headcount prompt — shown only when the user reaches checkout
  // without having entered a number upstream, and they haven't already
  // skipped it during this session.
  const [headcountInput, setHeadcountInput] = useState<string>('')
  const [headcountSkipped, setHeadcountSkipped] = useState(false)

  // Stripe
  const [stripeKey, setStripeKey] = useState('')
  const [savedCard, setSavedCard] = useState<any>(null)
  const [useNewCard, setUseNewCard] = useState(false)
  // "Save this card for next time" — unticked by default (Peter, 2026-12-14). Offered only for a new
  // card on a Disco-native diner checkout; see offerSaveCard below.
  const [saveCard, setSaveCard] = useState(false)
  // Bumped to force a destroy+remount of the Stripe Elements. After a declined
  // card in direct-entry payment, returning to the payment step would otherwise
  // leave the fields detached/unusable (the elements survive the placing step by
  // design, so they don't re-mount into the freshly-rendered divs on their own).
  const [cardResetKey, setCardResetKey] = useState(0)
  // Individual Stripe Elements (number / expiry / CVC) — clearer per-field
  // structure than the unified Card Element, and they don't render the Stripe
  // Link chip/prefill that the 'card' element does.
  const numberRef = useRef<HTMLDivElement>(null)
  const expiryRef = useRef<HTMLDivElement>(null)
  const cvcRef = useRef<HTMLDivElement>(null)
  const stripeRef = useRef<any>(null)
  const numberElRef = useRef<any>(null) // primary element for createToken
  const expiryElRef = useRef<any>(null)
  const cvcElRef = useRef<any>(null)
  // Direct-entry payment retry context: after a declined confirm, hold the
  // placed order + its PaymentIntent so the NEXT attempt re-confirms the SAME
  // PaymentIntent with a new card (FM's confirmOrderPaymentByPayStatement)
  // instead of re-placing the order — re-placing mints a second PaymentIntent
  // for the same orderRef and FM returns 409.
  const directEntryRetry = useRef<{ orderReference: string; paymentIntentId: string } | null>(null)

  // GA funnel guards — each fires at most once per drawer session. totalRef
  // holds the latest computed order total so the Stripe focus handler (whose
  // closure doesn't re-run on re-price) can read a fresh value. Direct Entry is
  // excluded from all funnel events (internal orders, not customer funnel data).
  const contactCompletedRef = useRef(false)
  const paymentStartedRef = useRef(false)
  const totalRef = useRef(0)
  // One Place Order in flight at a time -- see handlePlaceOrder.
  const placeOrderLockRef = useRef(false)

  // Contact fields — pre-filled from authUser but EDITABLE (customers often
  // order for someone else). Mirrors FM's customerInfoForm pattern in
  // checkout-customer-info.component.ts:195-204, 313-318. These values feed the
  // place body's `customer` object — NOT authUser directly.
  const [contactFirst, setContactFirst] = useState('')
  const [contactLast, setContactLast] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  // "Did you mean ...?" for a misspelled big-provider domain (lib/diner-email-suggest.ts). Shown once
  // the field has been left, so it does not flicker while typing. The hint itself never blocks; the
  // server refuses only a domain that can't receive mail (lib/diner-email-domain.ts).
  const [emailTouched, setEmailTouched] = useState(false)
  const emailSuggestion = useMemo(() => suggestDinerEmail(contactEmail), [contactEmail])
  const [contactPhone, setContactPhone] = useState('')
  // Optional company name — Disco-only (never sent to FM). Pre-filled from the
  // customer's saved profile when logged in; editable here.
  const [contactCompany, setContactCompany] = useState('')
  // Delivery instructions — editable at checkout, pre-filled from what was
  // entered in the order-setup modal. Flows into fmAddr → DTO + place body.
  const [deliveryNotes, setDeliveryNotes] = useState(() => addr.instructions || '')
  useEffect(() => {
    if (!authUser) return
    // ── DIRECT ENTRY NEVER INHERITS THE STAFF MEMBER'S IDENTITY ───────────────
    // authUser is the DINER session. On direct entry the person at the keyboard
    // is a restaurant or system admin placing an order for somebody else, and if
    // they happen to be signed in as a diner in the same browser their own name,
    // email and phone silently became the customer's.
    //
    // That is order #900000172: Kealoha placed a $139.15 order for DeCheco's
    // Munroe Falls and it went out as Kealoha Pomerantz, kealoha@familymeal.com,
    // her home address -- with an EMPTY phone, because her diner profile has none
    // and nothing required one.
    //
    // FM cannot hit this. Its admin walks the same checkout, but authenticated on
    // a RESTAURANT token, so there is no diner to pre-fill from; the fields start
    // blank and the admin types the real customer in. This guard reproduces that.
    if (isDirectEntry) return
    setContactFirst(p => p || authUser.firstName || '')
    setContactLast(p => p || authUser.lastName || '')
    setContactEmail(p => p || authUser.email || '')
    // Store digits-only internally (display is formatted, FM gets digits).
    setContactPhone(p => p || sanitizePhone(authUser.phoneNumber) || '')
    setContactCompany(p => p || authUser.companyName || '')
  }, [authUser, isDirectEntry])

  // GA funnel: contact details completed. Fires once when all four contact
  // fields are non-empty; later edits don't re-fire (the ref latches).
  // Checkout funnel capture piggybacks on the same latch: CONTACT_ENTERED
  // stores only a boolean + timestamp (never the name/email/phone itself —
  // see 004_checkout_funnel.sql's comment for why).
  useEffect(() => {
    if (isDirectEntry || contactCompletedRef.current) return
    if (contactFirst.trim() && contactLast.trim() && contactEmail.trim() && contactPhone.trim()) {
      contactCompletedRef.current = true
      trackEvent('checkout_contact_completed', { restaurant_name: restaurantName })
      if (funnelSessionId) {
        postFunnelStage({
          sessionId: funnelSessionId, restaurantReference: fmRef, stage: 'CONTACT_ENTERED',
          fulfillmentType: orderType, cartValueCents: Math.round(subtotal * 100), itemCount: cart.reduce((s, i) => s + i.quantity, 0),
        })
      }
    }
  }, [contactFirst, contactLast, contactEmail, contactPhone, isDirectEntry, restaurantName, funnelSessionId, fmRef, orderType, subtotal, cart])

  // Abandoned-checkout contact capture (006_checkout_contacts.sql) -- a SEPARATE
  // table from the funnel above, which still stores no contact details. Gated on
  // the same latch, so nothing is sent until all four fields have been filled at
  // least once. Unlike the latch it keeps listening: for a signed-in diner the
  // fields pre-fill and latch immediately, so a one-shot send would only ever
  // capture the account's own details, never what they typed over them. The
  // debounce makes it one request per pause in typing, not one per keystroke.
  //
  // Only sent with a signed-in diner (the server ignores anything else anyway) and
  // never on Direct Entry, where the person typing is staff, not the customer.
  // Fire-and-forget: postCheckoutContact never throws and nothing awaits it.
  useEffect(() => {
    // NOT GATED ON authUser ANY MORE. It was, and that is why this failure was
    // invisible in Disco's own analytics: a guest, or a customer whose server
    // session had expired, left no trace at all — so the funnel showed nothing
    // for exactly the population that could not pay. The server already ignores
    // anything it should not store, so the gate bought nothing and cost the
    // evidence.
    if (isDirectEntry || !funnelSessionId || !fmRef || !contactCompletedRef.current) return
    const t = setTimeout(() => {
      postCheckoutContact({
        restaurantReference: fmRef,
        firstName: contactFirst, lastName: contactLast, email: contactEmail,
        phone: contactPhone, company: contactCompany,
      })
    }, 1000)
    return () => clearTimeout(t)
  }, [contactFirst, contactLast, contactEmail, contactPhone, contactCompany, isDirectEntry, funnelSessionId, fmRef])

  // Continue checkout after login via AuthModal
  useEffect(() => {
    if (waitingForAuth && authUser) {
      setWaitingForAuth(false)
      processOrder()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUser, waitingForAuth])

  // ── THE SESSION IS CHECKED WHEN CHECKOUT OPENS, NOT AT SUBMIT ─────────────
  // AuthContext hydrates optimistically from localStorage, and when the server
  // says "no session" it deliberately keeps that user rather than signing them
  // out over a possible blip. So `authUser` can be truthy while the server has
  // nothing — and the gate in processOrder, which only tests `authUser`, waves
  // them straight through to the card form. /api/order/place then refuses with
  // 401 "Please log in to place your order" AFTER the card is entered, and
  // because Stripe is never reached it fails identically for every card. That
  // is what one customer hit, twice, and read as "not authorized".
  //
  // Asking the server once, on open, turns that dead end into the sign-in
  // prompt they should have had first. It reuses waitingForAuth + openAuthModal,
  // so completing sign-in resumes checkout exactly as the existing flow does.
  //
  // NO FRICTION FOR A WORKING SESSION: a valid session answers 200 here and
  // nothing happens. Nothing blocks on this check — the drawer renders while it
  // is in flight — and a NETWORK FAILURE IS NOT A LOGOUT: only an explicit
  // 401/403 prompts, so an unreachable endpoint leaves checkout exactly as it is.
  const sessionCheckedRef = useRef(false)
  useEffect(() => {
    if (isDirectEntry || !authUser || sessionCheckedRef.current) return
    sessionCheckedRef.current = true
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/fm-user', { credentials: 'include' })
        if (cancelled || res.ok) return
        if (res.status !== 401 && res.status !== 403) return
        // One forced refresh, same as AuthContext, before concluding anything.
        try { await fetch('/api/auth/refresh?force=1', { method: 'POST', credentials: 'include' }) } catch { return }
        const retry = await fetch('/api/fm-user', { credentials: 'include' })
        if (cancelled || retry.ok) return
        if (retry.status !== 401 && retry.status !== 403) return
        setError('Please sign in again to finish your order.')
        setWaitingForAuth(true)
        openAuthModal(() => {}, 'login')
      } catch { /* unreachable endpoint: leave checkout alone */ }
    })()
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Lock body scroll when open
  useEffect(() => {
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = '' }
  }, [])

  // Direct-entry invoice success → auto-return to the portal Orders list.
  useEffect(() => {
    if (step !== 'sent') return
    const t = setTimeout(() => router.push('/restaurant/orders'), 2500)
    return () => clearTimeout(t)
  }, [step, router])

  // Toast auto-dismiss
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3500)
    return () => clearTimeout(t)
  }, [toast])

  // Load Stripe + saved card when entering payment step
  useEffect(() => {
    if (step !== 'payment') return
    const envKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
    if (envKey) {
      setStripeKey(envKey)
    } else {
      fetch('/api/order/stripe-info')
        .then(r => r.json())
        .then(d => setStripeKey(d.publishableKey || d.publicKey || d.stripePublishableKey || d.key || ''))
        .catch(() => {})
    }
    // Saved card: prefer the Disco-native vault (Stripe + Neon); fall back to
    // FM's defaultSource so existing FM customers still see their card. Both map
    // to the same shape the UI reads ({ brand/cardBrand, last4/lastFour, … }).
    // The FamilyMeal card is only usable at a FamilyMeal-backed restaurant, so the
    // route is told which restaurant this is and offers nothing at a native one
    // (placement there accepts vault cards only and refused the FM card).
    const hasCard = (d: any) => d && !d.error && (d.brand || d.last4 || d.cardBrand || d.lastFour)
    fetch('/api/order/saved-card-disco')
      .then(r => r.json())
      .then(d => {
        if (hasCard(d)) { setSavedCard(d); return }
        return fetch(`/api/order/saved-card?restaurantRef=${encodeURIComponent(fmRef)}`)
          .then(r => r.json())
          .then(fm => { if (hasCard(fm)) setSavedCard(fm) })
      })
      .catch(() => {})
  }, [step, fmRef])

  // Mount the three Stripe Elements once Stripe.js is ready. Kept entirely
  // separate from the pricing preview — preview loading/errors never touch
  // these refs, so the fields stay mounted (no "could not retrieve data").
  // Gated on paymentActive (payment OR placing), not step alone: the
  // payment→placing transition during Place Order must NOT re-run this effect's
  // cleanup, or it would destroy the Element while createToken is reading it.
  const paymentActive = step === 'payment' || step === 'placing'
  useEffect(() => {
    if (!paymentActive || !stripeKey) return
    // Saved-card checkout never mounts the card-entry Elements (no fresh card to
    // tokenize) but STILL needs stripeRef.current — confirmCardPayment() runs
    // against it later to charge the vault PaymentMethod. Gating the whole
    // effect on `!(savedCard && !useNewCard)` (as before) let the saved-card
    // fetch (fast, local Neon) race ahead of the stripeKey fetch (proxies to
    // FM's external API, slower) and permanently skip ever loading Stripe.js —
    // confirmCardPayment then threw on a null ref, after the order + PaymentIntent
    // had already been created server-side (silent charge failure, orphaned
    // RESERVED order). The SDK load must never depend on that race.
    const usingSavedCardForFields = savedCard && !useNewCard
    const mount = () => {
      if (!window.Stripe) return
      if (!stripeRef.current) stripeRef.current = window.Stripe(stripeKey)
      if (usingSavedCardForFields || numberElRef.current) return
      if (!numberRef.current || !expiryRef.current || !cvcRef.current) return
      const elements = stripeRef.current.elements()
      const style = { base: { fontFamily: F, fontSize: '15px', color: DARK, '::placeholder': { color: '#727272' } } }
      // showIcon: false → no Stripe-rendered network/Link brand mark in the
      // field. disableLink: true → suppress Stripe Link's autofill badge that
      // injects a green "link" + Visa + last4 chip on the right of the field.
      // Cosmetic only; tokenization (createToken on numberElRef) is unaffected.
      numberElRef.current = elements.create('cardNumber', { style, showIcon: false, disableLink: true })
      // GA funnel: payment started — fires the first time the diner focuses the
      // card number field. Once per session; excludes Direct Entry.
      numberElRef.current.on('focus', () => {
        if (paymentStartedRef.current || isDirectEntry) return
        paymentStartedRef.current = true
        trackEvent('checkout_payment_started', { restaurant_name: restaurantName, total: totalRef.current })
      })
      expiryElRef.current = elements.create('cardExpiry', { style })
      cvcElRef.current = elements.create('cardCvc', { style })
      numberElRef.current.mount(numberRef.current)
      expiryElRef.current.mount(expiryRef.current)
      cvcElRef.current.mount(cvcRef.current)
    }
    let poll: ReturnType<typeof setInterval> | undefined
    if (window.Stripe) { mount() }
    else if (!document.getElementById('stripe-js')) {
      const s = document.createElement('script')
      s.id = 'stripe-js'; s.src = 'https://js.stripe.com/v3/'; s.onload = mount
      document.head.appendChild(s)
    } else {
      // Script present but Stripe still loading — onload won't fire again.
      poll = setInterval(() => { if (window.Stripe) { clearInterval(poll); mount() } }, 50)
      setTimeout(() => poll && clearInterval(poll), 3000)
    }
    return () => {
      if (poll) clearInterval(poll)
      for (const r of [numberElRef, expiryElRef, cvcElRef]) {
        if (r.current) { r.current.destroy(); r.current = null }
      }
    }
  }, [paymentActive, stripeKey, savedCard, useNewCard, cardResetKey])

  // ── Computed ───────────────────────────────────────────────────────────────
  const fm = useMemo(() => extractFmMoney(fmTotals), [fmTotals])
  const displayDeliveryFee = fm?.deliveryFee ?? null
  // A Disco "Free delivery" promotion priced into this cart (lib/order/native-checkout.ts
  // priceNativeFmDto): the fee the diner would have paid, shown struck through.
  const freeDeliveryWaived = (() => {
    const v = (fmTotals as { freeDelivery?: { applied?: boolean; waivedFee?: number } } | null)?.freeDelivery
    return v?.applied && typeof v.waivedFee === 'number' && v.waivedFee > 0 ? v.waivedFee : null
  })()
  // ── WHO APPLIED THE EXEMPTION: THE SERVER, OR THIS COMPONENT? ──────────────
  // FM is deliberately NOT told about the exemption (buildCheckoutDto withholds
  // it so FM keeps the tax in its own total, which the FM-backed place route then
  // subtracts from the PaymentIntent). So on the FM path the preview really does
  // come back fully taxed and the zeroing has to happen here.
  //
  // A DISCO-NATIVE preview is different: priceNativeFmDto now prices the exemption
  // server-side, so its tax and total already reflect it. Subtracting again here
  // would double-count. Worse, the old unconditional subtraction is what made the
  // displayed total a fiction on native — the client removed tax the server had
  // charged, so the customer saw one number and was charged a higher one.
  //
  // priceNativeFmDto returns `native: true` at the envelope root, which is how we
  // tell the two apart without another round trip.
  const isNativePreview = (fmTotals as { native?: boolean } | null)?.native === true
  const exemptAppliedClientSide = taxExemptApplied && !isNativePreview
  // The save option exists only where a saved card can be used again: Disco's own card store, which only
  // Disco-native checkout charges. Never on Direct Entry (the browser is the restaurant's, not the diner's).
  const offerSaveCard = isNativePreview && !isDirectEntry
  const displayTax = taxExemptApplied ? (isNativePreview ? (fm?.tax ?? null) : 0) : (fm?.tax ?? null)
  const displayTips = fm?.tips ?? tipAmt
  const displaySvc = fm?.serviceCharge ?? svcAmt        // per-menu service charge
  const displayFee = fm?.fee ?? null                    // platform (~3%) fee
  // Combined "Taxes & Fees" line (platform fee + sales tax), mirroring FM's
  // checkout-sidebar getTaxesAndFees() = fee + state + local + other.
  const taxesAndFees = (displayFee !== null || displayTax !== null)
    ? (displayFee ?? 0) + (displayTax ?? 0)
    : null
  // When tax-exempt, FM still returns the sales tax inside its `total` (we strip
  // the taxExempt flag from the FM update so FM never zeroes it server-side), so
  // subtract the FM-reported tax client-side to reflect the exemption in the total.
  const fmTotalEffective = fm?.total != null
    ? (exemptAppliedClientSide ? Math.max(0, Math.round((fm.total - (fm.tax ?? 0)) * 100) / 100) : fm.total)
    : null
  // The order total — single formula, used for BOTH the Review & Pay display/
  // Place Order button (PaymentStep's payTotal below just reads this) and
  // analytics. fmTotalEffective (the server-priced total, already discounted —
  // priceNativeCart resolves the promo before pricing, so this is correct for
  // 'fm' AND 'restaurant' promos, not just 'fm') is preferred; the fallback
  // (before the first preview response lands) also subtracts the promo's own
  // dollar amount so the estimate doesn't visibly jump once the real preview
  // arrives. Kept in a ref so the Stripe focus handler reads the freshest value.
  const pendingPromoDiscount = (appliedPromo?.type === 'restaurant' || appliedPromo?.type === 'disco') ? appliedPromo.discountAmount : 0
  const trackingTotal = fmTotalEffective ?? (
    subtotal + (displayTips || 0) + (displaySvc || 0)
      + (taxesAndFees ?? 0) + (displayDeliveryFee ?? 0)
      - (fm?.discount ?? 0) - pendingPromoDiscount
  )
  totalRef.current = trackingTotal

  const taxIdValid = /^\d{6,12}$/.test(taxExemptId)
  const canApplyExempt = taxIdValid && !!taxExemptState
  // Once the slot is fixed (Use ..., or a new time chosen), drop the Place Order message it caused.
  useEffect(() => { if (!slotProblemText) setError(e => (e === SLOT_ERROR ? '' : e)) }, [slotProblemText])
  const typeNotOffered = !!offeredTypes && offeredTypes.length > 0 && !offeredTypes.includes(orderType)
  const canProceed = cart.length > 0 && !!selDate && !!selTime && !typeNotOffered && !slotProblemText && (orderType === 'PICKUP' || (!!addr.line1 && !!addr.city && !!addr.state && !!addr.zip && addr.lat != null && addr.lng != null))
  const fmAddr: FmDeliveryAddr = {
    addressLine1: addr.line1,
    addressLine2: addr.line2 || '',
    city: addr.city,
    state: addr.state,
    zipcode: addr.zip,
    latitude: addr.lat ?? undefined,
    longitude: addr.lng ?? undefined,
    deliveryInstructions: deliveryNotes || '',
  }

  // ── Pricing preview (Item 1) ─────────────────────────────────────────────────
  // FM has no client-side tax/fee math and no public tax-rate endpoint — it
  // inits a draft order and PUTs to get server-computed fee + tax (the same
  // checkoutPricesV2 preview FM's own checkout uses). We mirror that here so the
  // Order Summary shows real numbers before payment. Best-effort: on failure the
  // summary falls back to "Calculated at checkout" (never a guessed amount).
  const previewSeq = useRef(0)
  const orderRefRef = useRef('')
  useEffect(() => { orderRefRef.current = orderRef }, [orderRef])

  // Stable string fingerprint of the cart, used as a dependency for the
  // re-price effect below — cart changes (qty +/- or add-on edits upstream)
  // mean the PUT must re-fire so FM recomputes tax/fees/total.
  const cartKey = useMemo(
    () => cart.map(i => `${i.pkg.reference}:${i.quantity}:${i.addOns.map(a => `${a.reference}x${a.count}`).join(',')}`).join('|'),
    [cart],
  )

  // The full ICheckoutPreview DTO that FM's init, re-price (PUT), and place all
  // take. Built from one place so the priced order and the placed order can't
  // drift apart.
  function buildCheckoutDto(opts?: { couponCode?: string | null; restaurantPromoCode?: string | null }) {
    // FM coupon code: explicit override (used by apply/clear to validate before
    // committing state), else the currently-applied FM promo. Disco promos are
    // NEVER sent to FM (display-only).
    const couponCode = opts && 'couponCode' in opts
      ? opts.couponCode
      : (appliedPromo?.type === 'fm' ? appliedPromo.code : null)
    // Restaurant-funded promo: same explicit-override pattern as couponCode, so
    // apply/clear can re-price before appliedPromo's state update has landed.
    // This is what the server-side preview (priceNativeCart, via /api/order/
    // init|update) needs to price tax/fee/delivery/total off the DISCOUNTED
    // subtotal — without it the preview has zero knowledge the promo exists.
    const restaurantPromoCode = opts && 'restaurantPromoCode' in opts
      ? opts.restaurantPromoCode
      : (appliedPromo?.type === 'restaurant' ? appliedPromo.code : null)
    const base = buildCheckoutPayload({
      restaurantRef: fmRef,
      cart: cart.map(i => ({ reference: i.pkg.reference, name: i.pkg.name, price: i.pkg.price, count: i.quantity, addOns: i.addOns, note: i.note, menuReference: i.menuReference })),
      // FM requires orderType as "PICKUP" or "DELIVERY" — empty string causes 500
      orderType: (orderType || 'PICKUP') as 'DELIVERY' | 'PICKUP',
      orderDate: selDate, orderTime: selTime,
      deliveryAddress: orderType === 'DELIVERY' ? fmAddr : undefined,
      headcount,
    })
    return {
      ...base,
      tips: tipAmt,
      // FM's TipsType enum is CUSTOM | PERCENTAGE only ("DOLLAR" 500'd the init/
      // PUT). The drawer computes a dollar tip, which is FM's CUSTOM (a fixed $
      // amount, like the per-menu tipOption customTipSize); no tip → PERCENTAGE 0.
      tipsType: tipAmt > 0 ? 'CUSTOM' : 'PERCENTAGE',
      // Tax exemption is NOT sent to FM (it must keep the tax in its total/PI so
      // the place route can subtract it from the Stripe PaymentIntent). taxExemptId
      // is still passed so the Neon mirror can persist it on disco_orders.
      ...(taxExemptApplied && taxExemptId ? { taxExemptId } : {}),
      ...(couponCode ? { couponCode } : {}),
      // serviceChargePct + userEmail travel with the promo code so the FM-backed
      // preview (/api/order/update) can run the SAME self-check + discounted
      // recompute placement uses (lib/promo-apply.ts's computeRestaurantFundedBreakdown)
      // — sending the client's own already-known percentage here, not deriving it
      // server-side from FM's rounded dollar serviceCharge, is what keeps preview
      // and placement from ever disagreeing by a cent (a derived pct is provably
      // not exact — see computeRestaurantFundedBreakdown's own comment).
      ...(restaurantPromoCode ? { restaurantPromoCode, serviceChargePct, userEmail: contactEmail || authUser?.email || undefined } : {}),
      // Staff placing an order for someone never use a diner's free-delivery promotion
      // (lib/promotions/checkout-preview.ts). Disco-only; stripped before FM.
      ...(isDirectEntry ? { discoDirectEntry: true } : {}),
    }
  }

  async function runPricing(advance: boolean): Promise<string | null> {
    const seq = ++previewSeq.current
    // Mirrors FM's checkoutPricesV2 (meal-package.service.ts:311-355): an if/else
    // that POSTs /orders/init the first time (no ref yet), then PUTs /orders/{ref}
    // to re-price on later changes — exactly ONE request per pricing event. FM
    // never fires init and the PUT back-to-back (re-pricing an order it just
    // created is what 500'd).
    const dto = buildCheckoutDto()

    let ref = orderRefRef.current
    if (!ref) {
      // Checkout funnel capture: this IS the checkout-open transition (the
      // customer has an actual drawer open, about to place — distinct from
      // RestaurantClient's earlier, display-only CHECKOUT_READY preview call).
      // Disco-only fields, stripped by /api/order/init before FM/native pricing.
      const initBody = {
        ...dto,
        ...(!isDirectEntry && funnelSessionId ? {
          funnelSessionId,
          funnelStage: 'CHECKOUT_OPENED' as const,
          funnelCartValueCents: Math.round(subtotal * 100),
          funnelItemCount: cart.reduce((s, i) => s + i.quantity, 0),
          funnelFulfillmentType: orderType,
        } : {}),
      }
      const initRes = await fetch('/api/order/init', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(initBody) })
      const initData = await initRes.json()
      if (!initRes.ok) throw new Error(initData.error || initData.message || 'Failed to create order draft.')
      // FM init returns { success, data: { orderReference, checkoutPublicResponseDto } }.
      ref = initData.data?.orderReference || initData.orderReference || initData.reference || initData.orderRef || initData.id || ''
      if (!ref) throw new Error('Order created but no reference returned.')
      orderRefRef.current = ref
      setOrderRef(ref)
      if (initData.data?.checkoutPublicResponseDto || initData.data) setFmTotals(initData)
      applyRestaurantPromoError(initData)
      if (orderType === 'DELIVERY') {
        // Prefer the cart's own tagged menu over the drawer-open-time prop —
        // they're the same value today (native restaurants only ever load one
        // menu), but the cart's items are the actually-correct source once a
        // restaurant's second menu becomes orderable.
        const cartMenuReference = cart[0]?.menuReference ?? menuReference
        fetch('/api/order/validate-address', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ restaurantReference: fmRef, deliveryAddress: fmAddr, menuReference: cartMenuReference }) }).catch(() => {})
      }
      // NOTE: FM's /orders/slotselected (slot reservation) is intentionally not
      // called — init already creates the draft order, and the call 400'd from a
      // payload mismatch (FM wants orderDate DD.MM.YYYY + restaurantReference +
      // menuReference, activity-tracker.service.ts:127-133). Re-add with that
      // exact shape only if slot-hold-on-reserve becomes necessary.
      // init already returned the full pricing (set above); do NOT PUT on the
      // first run — re-pricing an order FM just created is what 500'd.
      return ref
    }
    // Re-price an EXISTING order (ref existed on entry) with the FULL DTO + the
    // ref (proxy strips restaurantRef/orderRef for the URL, forwards the rest).
    const updRes = await fetch('/api/order/update', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...dto, restaurantRef: fmRef, orderRef: ref }),
    })
    const updData = await updRes.json()
    if (updRes.ok && !updData.error && (advance || seq === previewSeq.current)) {
      setFmTotals(updData)
      applyRestaurantPromoError(updData)
    }
    return ref
  }

  // A restaurant-funded code was submitted but the server couldn't apply it
  // (self-check failure, cap/min-order/first-time rejection, etc. — see
  // lib/promo-apply.ts / lib/order/native-checkout.ts). Previously this signal
  // didn't exist at all: the preview would silently show full-price totals while
  // `appliedPromo` still claimed a discount was active, and the diner only found
  // out when Place Order rejected the whole order. Now: tell the diner in plain
  // language and drop the applied-promo state so checkout proceeds at full price
  // (the totals in `rd` are already the undiscounted ones — nothing else to undo).
  function applyRestaurantPromoError(rd: any) {
    if (rd && typeof rd.restaurantPromoError === 'string' && rd.restaurantPromoError) {
      setAppliedPromo(null)
      setPromoError(rd.restaurantPromoError)
    }
  }

  // Stage 2 is the ONLY drawer view (the old in-drawer "review" step is gone —
  // Stage 1 is the cart on the restaurant page). On mount, draft the order
  // (init + price) and put us on the payment step. Logged-out users get the
  // auth modal via processOrder's existing branch; waitingForAuth resumes the
  // flow on login. The drawer trigger upstream already gates on canProceed, so
  // this should always run on mount.
  const startedRef = useRef(false)
  useEffect(() => {
    if (startedRef.current) return
    if (!canProceed) return
    startedRef.current = true
    processOrder()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canProceed])

  // Re-price on the payment step when tax-exempt or the promo code changes (FM
  // applies both server-side; the update PUT carries them).
  useEffect(() => {
    if (step !== 'payment' || !orderRef) return
    runPricing(true).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taxExemptApplied])

  // Re-price when the upstream tip selection or cart contents change. tipAmt,
  // cart subtotal, and cart contents come in as props (the tip pills and qty
  // +/- buttons live in RestaurantClient's cart panel), and FM has to recompute
  // tax/fees/total whenever any of them shift. Skips on first mount because
  // step is still 'processing' until init returns. Once on 'payment' with a
  // ref, every later change in deps fires a PUT.
  useEffect(() => {
    if (step !== 'payment' || !orderRef) return
    runPricing(true).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tipAmt, cartKey])

  // First-time customer? (0 prior FM orders) — gates first_time_only promo codes.
  // Customer flow only; direct entry never applies a customer promo.
  useEffect(() => {
    if (isDirectEntry || !authUser) return
    fetch('/api/fm-order-history?page=0&size=1', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d) return
        const total = typeof d.totalElements === 'number'
          ? d.totalElements
          : (Array.isArray(d.content) ? d.content.length : (Array.isArray(d) ? d.length : 0))
        setIsFirstTimeUser(total === 0)
      })
      .catch(() => {})
  }, [authUser, isDirectEntry])

  // ── Handlers ───────────────────────────────────────────────────────────────

  // Unified Apply: try the code as a Disco promo first. On 404, fall back to an
  // FM coupon — re-price the draft with couponCode and accept it only if FM
  // returns a discount; otherwise it's invalid.
  async function applyPromo() {
    const code = promoInput.trim().toUpperCase()
    if (!code) return
    setPromoLoading(true); setPromoError('')
    try {
      // 1) Disco first.
      const res = await fetch('/api/promo/validate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          restaurantRef: fmRef,
          orderSubtotal: fm?.subtotal ?? subtotal,
          orderTotal: trackingTotal,
          userEmail: contactEmail || authUser?.email || '',
          isFirstTimeUser,
        }),
      })

      if (res.status === 404) {
        // 2) Not a Disco code → try as an FM coupon. PUT the draft with couponCode
        // and confirm FM applied a discount.
        const ref = orderRefRef.current
        if (!ref) { setPromoError('Please wait a moment and try again.'); return }
        const dto = { ...buildCheckoutDto({ couponCode: code }), restaurantRef: fmRef, orderRef: ref }
        const updRes = await fetch('/api/order/update', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dto),
        })
        const updData = await updRes.json().catch(() => ({}))
        const money = extractFmMoney(updData)
        if (updRes.ok && !updData.error && money && money.discount > 0) {
          setFmTotals(updData)
          setAppliedPromo({ type: 'fm', code })
          setPromoError('')
        } else {
          setPromoError('Invalid promo code.')
        }
        return
      }

      // Neon promo result — restaurant-funded (discounts pre-charge at placement)
      // or Disco-funded (refunded after the charge).
      const d = await res.json().catch(() => ({}))
      if (res.ok && d.valid) {
        const type = d.fundedBy === 'RESTAURANT' ? 'restaurant' : 'disco'
        const promoCode = d.code || code
        setAppliedPromo({ type, code: promoCode, discountAmount: d.discountAmount })
        setPromoError('')
        // Restaurant-funded: re-price the draft NOW with an explicit override (the
        // appliedPromo state update above hasn't landed yet, so buildCheckoutDto's
        // default read of it would still see null) — this is what makes tax/fee/
        // delivery/total in the preview reflect the discount immediately, not just
        // at placement.
        if (type === 'restaurant') {
          const ref = orderRefRef.current
          if (ref) {
            const dto = { ...buildCheckoutDto({ restaurantPromoCode: promoCode }), restaurantRef: fmRef, orderRef: ref }
            fetch('/api/order/update', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dto) })
              .then(r => r.json()).then(rd => { if (rd && !rd.error) { setFmTotals(rd); applyRestaurantPromoError(rd) } }).catch(() => {})
          }
        }
      } else {
        setAppliedPromo(null)
        setPromoError(d.message || 'Invalid promo code.')
      }
    } catch {
      setPromoError('Could not validate the code. Please try again.')
    } finally {
      setPromoLoading(false)
    }
  }

  // Clear the applied promo. For an FM coupon or a restaurant-funded promo,
  // re-price the draft with the code explicitly nulled out so every derived
  // amount (tax/fee/delivery/total) reverts to the undiscounted figure.
  function clearPromo() {
    const wasFm = appliedPromo?.type === 'fm'
    const wasRestaurant = appliedPromo?.type === 'restaurant'
    setAppliedPromo(null); setPromoError(''); setPromoInput('')
    if (wasFm || wasRestaurant) {
      const ref = orderRefRef.current
      if (ref) {
        const dto = {
          ...buildCheckoutDto({
            ...(wasFm ? { couponCode: null } : {}),
            ...(wasRestaurant ? { restaurantPromoCode: null } : {}),
          }),
          restaurantRef: fmRef, orderRef: ref,
        }
        fetch('/api/order/update', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dto) })
          .then(r => r.json()).then(d => { if (d && !d.error) setFmTotals(d) }).catch(() => {})
      }
    }
  }

  async function processOrder() {
    setStep('processing'); setError('')
    // Pass a (no-op) pendingAction so AuthModal does NOT redirect a diner to
    // /account/orders after login — the waitingForAuth effect resumes checkout
    // here instead, keeping them in the cart/checkout flow (Item 5).
    // Direct entry skips this entirely: the restaurant admin is authenticated
    // via the restaurant cookie, not the customer AuthContext.
    // 'signup' for the same reason as the startCheckout gate in RestaurantClient:
    // this is the checkout path, where the first-time customer is the common case.
    if (!isDirectEntry && !authUser) { setWaitingForAuth(true); openAuthModal(() => {}, 'signup'); return }

    try {
      // Reuses the draft from the review-step preview if one exists (no
      // duplicate init), then PUTs for canonical totals incl. tax-exempt.
      await runPricing(true)
      setStep('payment')
    } catch (err: any) {
      setError(err.message || 'Something went wrong. Please try again.')
      setStep('payment')
    }
  }

  // GA funnel: payment failed (card declined, tokenization error, or a
  // confirm-payment that didn't reach 'succeeded'). Excludes Direct Entry.
  function trackPaymentFailed(errorType: string) {
    if (isDirectEntry) return
    trackEvent('checkout_payment_failed', { restaurant_name: restaurantName, total: trackingTotal, error_type: errorType })
    // Checkout funnel: the refusal reason. 'exception' is skipped: it is also what a refused
    // /api/order/place lands on here, and the server has already recorded that refusal's own
    // code, which this would overwrite with a vaguer one.
    if (funnelSessionId && errorType !== 'exception') {
      postFunnelRefusal({ sessionId: funnelSessionId, restaurantReference: fmRef, errorType })
    }
  }

  // GA funnel: order completed -- also the Google Ads conversion (lib/checkout-conversion.ts).
  // transaction_id is the order number, value the amount charged as the place response states it
  // (trackingTotal only when it does not), currency USD. Fires once per order per browser session:
  // GA4 de-duplicates transaction_id for `purchase` only, not for a custom event like this one.
  function trackCheckoutCompleted(orderNumber: number | string, placeData: Record<string, unknown> | null) {
    const transactionId = String(orderNumber)
    // The restaurant's OWN ad accounts (lib/restaurant-ad-tags.ts): its own ordering link only
    // (1P), never Direct Entry, never the marketplace. Separate from Disco's event below, with its
    // own once-per-order guard; a no-op when the restaurant has no ad tracking set.
    if (isFirstParty && !isDirectEntry) {
      try { fireRestaurantPurchase({ orderNumber: transactionId, value: conversionValue(placeData, trackingTotal).value }) } catch { /* never break checkout */ }
    }
    let store: Storage | null = null
    try { store = window.sessionStorage } catch {}
    if (!firstConversionForOrder(transactionId, store)) return
    const { value, source: valueSource } = conversionValue(placeData, trackingTotal)
    trackEvent('checkout_completed', {
      restaurant_name: restaurantName,
      order_number: orderNumber,
      transaction_id: transactionId,
      value,
      currency: 'USD',
      value_source: valueSource,
      total: trackingTotal,
      order_type: orderType,
      source: isFirstParty ? 'FAMILYMEAL' : 'DISCO',
    })
  }

  // ── ONE PLACE ORDER IN FLIGHT AT A TIME ──────────────────────────────────
  // The button stays clickable until React re-renders the 'placing' step, and on
  // the card path that only happens after two Stripe round trips (createToken,
  // createPaymentMethod), so a double-click started two submissions. Measured
  // 23 Oct 2026: 6 order pairs since June placed 0-2 seconds apart with the same
  // customer, restaurant and total; in one the diner was charged twice.
  //
  // The lock is released on EVERY exit, success included. That is safe because
  // a successful place has already moved the drawer off the payment step (to
  // 'placing', then 'sent' or a page navigation), where no Place Order button is
  // rendered; and it means a declined card, a validation message or an exception
  // always leaves the button usable again. A ref rather than state: it must hold
  // between two clicks that land before any re-render.
  async function handlePlaceOrder() {
    if (typeNotOffered) return // the cart's menu doesn't offer this type (banner at top says so)
    if (slotProblemText) return // the chosen slot isn't bookable (banner at top says so)
    // Re-check the slot on the real clock right before placing: a diner can sit on this screen
    // past the menu's notice. A refusal here re-renders with the banner at the top.
    if (recheckSlot && !recheckSlot()) { setError(SLOT_ERROR); return }
    if (placeOrderLockRef.current) return
    placeOrderLockRef.current = true
    try {
      await placeOrderOnce()
    } finally {
      placeOrderLockRef.current = false
    }
  }

  async function placeOrderOnce() {
    // Customer payment path still requires a logged-in diner; direct entry does
    // not (admin auth is the restaurant cookie).
    if (!isDirectEntry && !authUser) return

    // ── DIRECT ENTRY: THE CUSTOMER IS TYPED, SO IT MUST BE COMPLETE ───────────
    // The customer flow pre-fills these from the diner's own profile, so they are
    // effectively always present there. Direct entry has nothing to pre-fill from
    // (see the guard above), which makes an empty field the DEFAULT rather than an
    // accident -- and the only validation anywhere was a server-side check on
    // email alone, which is how #900000172 shipped with no phone at all.
    if (isDirectEntry) {
      const missing = [
        !contactFirst.trim() && 'first name',
        !contactLast.trim() && 'last name',
        !contactEmail.trim() && 'email',
        !sanitizePhone(contactPhone) && 'phone number',
      ].filter(Boolean) as string[]
      if (missing.length) {
        setError(`Enter the customer's ${missing.join(', ')} before placing this order.`)
        return
      }
    }
    setError('')

    const isInvoice = isDirectEntry && directEntryMethod === 'invoice'

    // GA funnel: Place Order clicked, before any API call. Excludes Direct Entry.
    if (!isDirectEntry) {
      const usingSavedCard = savedCard && !useNewCard
      trackEvent('checkout_payment_attempted', {
        restaurant_name: restaurantName,
        total: trackingTotal,
        order_type: orderType,
        payment_method: isInvoice ? 'invoice' : (usingSavedCard ? 'saved_card' : 'card'),
      })
      // Checkout funnel capture: PAYMENT_ATTEMPTED, at the same moment as the
      // GA event above — before any API call, so it's recorded even if the
      // place call that follows fails or the browser never gets a response.
      if (funnelSessionId) {
        postFunnelStage({
          sessionId: funnelSessionId, restaurantReference: fmRef, stage: 'PAYMENT_ATTEMPTED',
          fulfillmentType: orderType, cartValueCents: Math.round(subtotal * 100), itemCount: cart.reduce((s, i) => s + i.quantity, 0),
        })
      }
    }
    // Direct-entry payment RETRY after a declined card: FM
    // (confirmOrderPaymentByPayStatement, checkout-sidebar-preview.component.ts:
    // 1342) reuses the SAME orderRef + paymentIntentId and just re-confirms with
    // a NEW paymentMethodId — it never re-places (the isOrderAlreadyCreated flag
    // guards that). Re-placing mints a second PaymentIntent for the same order →
    // FM 409. So on a retry we skip the place call and confirm the stored PI.
    const retry = (isDirectEntry && !isInvoice) ? directEntryRetry.current : null

    try {
      // FM's payment flow (checkout-customer-info.component.ts:762-816 +
      // checkout-sidebar-preview.component.ts:1205-1252): tokenize → create a
      // PaymentMethod → place the order (FM mints the Stripe PaymentIntent here)
      // → confirm that PaymentIntent server-side with paymentIntentId +
      // paymentMethodId → require paymentIntentStatus 'succeeded'. The card is
      // charged in the confirm step; placing the order alone does NOT charge it.
      const usingSavedCard = savedCard && !useNewCard
      let paymentMethodId: string | null = null
      if (!isInvoice && !usingSavedCard) {
        if (!stripeRef.current || !numberElRef.current) {
          setError('Payment form not ready. Please wait and try again.')
          setStep('payment'); return
        }
        // Tokenize the card (must run before any setStep — changing step re-runs
        // the mount effect and would tear down the Element mid-tokenization),
        // then turn the token into a PaymentMethod, exactly as FM does.
        const tok = await stripeRef.current.createToken(numberElRef.current)
        if (tok.error) { trackPaymentFailed('card_token_error'); setError(tok.error.message || 'Card error.'); setStep('payment'); return }
        const pm = await stripeRef.current.createPaymentMethod({ type: 'card', card: { token: tok.token.id } })
        if (pm.error) { trackPaymentFailed('card_method_error'); setError(pm.error.message || 'Card error.'); setStep('payment'); return }
        paymentMethodId = pm.paymentMethod?.id ?? null
      }

      // Card ready (or using a saved card) — now show the placing state.
      setStep('placing')

      // Resolve the order + PaymentIntent we'll confirm. On a retry we reuse the
      // ones from the prior (failed) attempt; otherwise we place the order now.
      let finalRef: string
      let paymentIntentId: string | undefined
      let placedOrderNumber: number | string | undefined // for checkout_completed
      // The place response, kept for checkout_completed's value: it carries what the diner is charged.
      let placeResponse: Record<string, unknown> | null = null

      if (retry) {
        finalRef = retry.orderReference
        paymentIntentId = retry.paymentIntentId
      } else {
        // Place the order — FM expects the full order object (checkout-sidebar-
        // preview.component.ts:1169-1176 + 1300-1309): the priced DTO under
        // checkoutDetails (+ paymentMethod, sourceoforder), the customer, and
        // deliveryAddress for DELIVERY only (FM deletes it for PICKUP, :1178).
        const checkoutDetails: Record<string, unknown> = {
          ...buildCheckoutDto(),
          // INVOICE for direct-entry invoice flow (FM creates an unpaid order +
          // emails a payment link); PAYMENT otherwise.
          paymentMethod: isInvoice ? 'INVOICE' : 'PAYMENT',
          // FM attributes lead-generation fees off this wire value. "DISCO" for
          // /restaurants/[slug] (3P, lead gen fee), "FAMILYMEAL" for /order/[slug]
          // (1P) AND for direct entry (restaurant placing for its own customer →
          // no lead-gen fee). Never expose these strings in the UI (show 3P/1P).
          sourceoforder: (isFirstParty || isDirectEntry) ? 'FAMILYMEAL' : 'DISCO',
        }
        delete checkoutDetails.restaurantRef // proxy-URL field only; not part of ICheckoutPreview
        // Direct entry places with the restaurant token (admin acting for the
        // customer); the customer flow uses the diner token.
        const placeRes = await fetch(isDirectEntry ? '/api/restaurant/orders/place' : '/api/order/place', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            restaurantRef: fmRef,
            orderRef,
            checkoutDetails,
            // The page this checkout ran on. The server decides 1P (/order/) vs
            // 3P (marketplace) from it and stores it on the order.
            checkoutPath: typeof window !== 'undefined' ? window.location.pathname : null,
            // The advertising opt-out (GPC or the /privacy-choices switch), so the server can record
            // it against the order email (lib/privacy-opt-out-events.ts). GPC also arrives as the
            // Sec-GPC header; the switch exists only in this browser. Not for Direct Entry, where
            // the browser is the restaurant's, not the diner's.
            ...(!isDirectEntry ? { privacyOptOut: adTrackingOptedOut() } : {}),
            // FM requires a digits-only phone ("Phone number has wrong format"
            // otherwise) — "732-239-7055" → "7322397055".
            customer: { firstName: contactFirst, lastName: contactLast, email: contactEmail, phoneNumber: sanitizePhone(contactPhone) },
            // Checkout funnel capture: lets /api/order/place record ORDER_PLACED
            // + link order_reference back to this session on success. Omitted
            // entirely for Direct Entry (funnelSessionId is '' there).
            ...(!isDirectEntry && funnelSessionId ? { funnelSessionId } : {}),
            // Saved-card native checkout: tells /api/order/place to build the
            // PaymentIntent with the vault card's Stripe customer so the browser
            // can confirm with that saved PaymentMethod. Ignored by the FM path.
            ...(usingSavedCard ? { useSavedCard: true } : {}),
            // "Save this card for next time", ticked, on a new card: the PaymentIntent is created to keep
            // the card on the diner's Stripe customer once the payment succeeds. Changes nothing else.
            ...(offerSaveCard && saveCard && !usingSavedCard ? { saveCard: true } : {}),
            // FM has no order-level headcount field, so send it alongside (not in
            // the FM DTO) for the Neon mirror to persist on disco_orders.persons.
            ...(headcount != null ? { headcount } : {}),
            // Disco-only company name for the Neon mirror (stripped before FM).
            ...(contactCompany.trim() ? { companyName: contactCompany.trim() } : {}),
            // Disco-only order note (utensils) for the Neon mirror (stripped before
            // FM). Persisted to disco_orders.note; surfaced on every order surface.
            ...(wantsUtensils ? { note: 'Include utensils' } : {}),
            // Tax exempt, BOTH FLOWS. This carried `&& !isDirectEntry`, the twin of
            // the promo exclusion below it: a staff member entering an exemption
            // during direct entry saw tax drop on screen (the drawer zeroes the
            // DISPLAY locally) while the order priced with full tax. Lee Lowry was
            // charged tax on two Supernatural orders this way and Kealoha refunded
            // it by hand.
            //
            // taxAmount is FM's reported sales tax, used only by the FM-backed path
            // to reduce the PaymentIntent. The NATIVE path ignores it and zeroes tax
            // in computeBreakdown instead, from taxExempt — the id and state travel
            // so the server can validate and store them.
            ...(taxExemptApplied
              ? { taxExemptApplied: true, taxExempt: true, taxAmount: fm?.tax ?? 0, taxExemptId, taxExemptState }
              : {}),
            // Restaurant-funded promo (customer flow): tells /api/order/place to
            // recompute the discounted total + restaurant transfer and adjust the FM
            // PaymentIntent pre-charge. serviceChargePct lets the server reproduce
            // FM's pricing to the cent (self-check).
            // SENT ON DIRECT ENTRY TOO. This carried `&& !isDirectEntry`, so a promo
            // a staff member applied during direct entry was stripped from the
            // payload before it left the browser — the drawer discounted the
            // DISPLAY locally, so it looked applied, and the order was placed at
            // full price. Apollo Bagels - Hoboken #900000195: NEIGHBORS50 (50%)
            // showed as applied, the order stored discount $0.00, and the invoice
            // billed the undiscounted $170.79.
            ...(appliedPromo?.type === 'restaurant' ? { restaurantPromoCode: appliedPromo.code, serviceChargePct } : {}),
            ...(orderType === 'DELIVERY' ? { deliveryAddress: fmAddr } : {}),
          }),
        })
        const placeData = await placeRes.json().catch(() => ({} as any))
        placeResponse = placeData
        // ── A REFUSAL MUST ALWAYS SURFACE, AND MUST SAY WHAT THE SERVER SAID ──
        // This threw only when the body happened to carry an `error` key, so a
        // non-OK response without one — an edge 401, a gateway page, anything
        // that is not this route's own JSON — threw nothing, and checkout
        // carried on into the Stripe step with no client_secret and failed
        // there instead, as a generic "Payment could not be processed".
        //
        // Now any non-OK status stops the flow, and the message is the server's
        // own wherever there is one: /api/order/place answers 401 "Please log in
        // to place your order" for a customer whose session has expired, which
        // is the one message that actually tells them what to do. Falling back
        // to the status only when the body says nothing.
        if (!placeRes.ok) {
          throw new Error(placeRefusalMessage(placeRes.status, placeData))
        }
        finalRef = placeData.data?.orderReference || placeData.reference || placeData.orderReference || orderRef
        placedOrderNumber = placeData.data?.orderNumber ?? placeData.orderNumber ?? finalRef

        // ── Disco-native order: the platform PaymentIntent was created at place;
        // confirm it client-side here (same Stripe account as FM, so the same
        // publishable key + card PaymentMethod work). The Stripe webhook completes
        // the order (RESERVED→DUE) and fires confirmations — NO FM confirm-payment.
        // Withheld payouts still charge the customer (only the transfer is omitted),
        // so a client_secret is always returned.
        if (placeData.native) {
          // Native invoice (direct entry, M7): the order is created UNPAID and a
          // Stripe invoice is emailed to the customer — no card, no confirm here.
          // The webhook completes it (→ DUE + payout transfer) when they pay.
          if (placeData.invoice) { setStep('sent'); return }
          // Fresh card → the PaymentMethod tokenized above. Saved card → the vault
          // PaymentMethod the server resolved (attached to the PI's customer), so
          // the client can confirm without re-tokenizing. Prefer the server value.
          const nativePm = paymentMethodId
            || (usingSavedCard ? (placeData.savedPaymentMethodId || (savedCard as any)?.stripePaymentMethodId) : null)
          if (!placeData.clientSecret || !nativePm || !stripeRef.current) {
            trackPaymentFailed('native_payment_unavailable')
            setError('Payment could not be processed. Please try again.')
            setStep('payment'); return
          }
          const nativeConfirm = await stripeRef.current.confirmCardPayment(placeData.clientSecret, { payment_method: nativePm })
          if (nativeConfirm.error || nativeConfirm.paymentIntent?.status !== 'succeeded') {
            trackPaymentFailed(nativeConfirm.error ? 'native_confirm_error' : 'native_confirm_failed')
            setError(nativeConfirm.error?.message || 'Payment could not be completed. Please try again.')
            setStep('payment'); return
          }
          trackCheckoutCompleted(placedOrderNumber ?? finalRef, placeData)
          // Record the card the diner asked to save. The server reads everything back from Stripe and
          // checks it; keepalive lets it finish while the page moves to the confirmation. A failure here
          // never touches the order, which is already paid.
          if (offerSaveCard && saveCard && !usingSavedCard) {
            fetch('/api/order/save-card', {
              method: 'POST', keepalive: true, credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ orderReference: finalRef }),
            }).catch(() => {})
          }
          router.push(`/order-confirmation/${finalRef}`)
          return
        }

        // Invoice (direct entry): the order is created unpaid and FM emails the
        // customer a payment link. No card, no confirm-payment — done.
        if (isInvoice) { setStep('sent'); return }

        const paymentDetails = placeData.data?.paymentDetails ?? placeData.paymentDetails
        paymentIntentId = paymentDetails?.stripePaymentIntentDto?.paymentIntentId
      }

      // Silent-path-A guard: the order was placed but FM returned NO PaymentIntent,
      // so the card can never be charged. Fail loudly and stay on checkout — never
      // show a confirmation for an unpaid order. (Invoice flow has no PI by design.)
      if (!isInvoice && !paymentIntentId) {
        trackPaymentFailed('no_payment_intent')
        setError('Payment could not be processed. Please try again.')
        setStep('payment'); return
      }

      // Confirm the PaymentIntent FM created during placement — THIS charges the
      // card (checkout-sidebar-preview.component.ts:1205-1252). FM's contract
      // (order.service.ts:55-70): { orderReference, restaurantReference,
      // paymentIntentId, confirmWithDefaultSource, paymentMethodId } — the
      // paymentMethodId is dropped server-side when confirmWithDefaultSource.
      if (paymentIntentId) {
        // Direct entry confirms via the restaurant-authed proxy (admin token),
        // never confirmWithDefaultSource (no saved diner card). The customer
        // flow is unchanged.
        const confirmUrl = isDirectEntry ? '/api/restaurant/orders/confirm-payment' : '/api/order/confirm-payment'
        // Fallback snapshot for the customer flow: if the async Neon mirror hasn't
        // landed by the time confirm-payment dispatches, the server writes the row
        // from this so confirmations + Expedite still fire.
        const placedOrder = isDirectEntry ? undefined : {
          orderNumber: placedOrderNumber,
          restaurantRef: fmRef,
          sourceOfOrder: isFirstParty ? 'FAMILYMEAL' : 'DISCO',
          orderType,
          orderDate: selDate,
          orderTime: selTime,
          email: contactEmail,
          firstName: contactFirst,
          lastName: contactLast,
          phone: sanitizePhone(contactPhone),
          companyName: contactCompany.trim() || undefined,
          total: trackingTotal,
          deliveryAddress: orderType === 'DELIVERY'
            ? { addressLine1: fmAddr.addressLine1, addressLine2: fmAddr.addressLine2, city: fmAddr.city, state: fmAddr.state, zip: fmAddr.zipcode, latitude: fmAddr.latitude, longitude: fmAddr.longitude }
            : null,
          // `note` is the per-item Special Instructions box. It was absent from
          // this map, so the text the customer typed reached the checkout screen
          // (it lives on the cart line) and went no further — every order since
          // native checkout shipped lost it here, before any server saw it.
          items: cart.map(i => ({ reference: i.pkg.reference, name: i.pkg.name, count: i.quantity, price: i.unitPrice, note: i.note, menuReference: i.menuReference })),
        }
        // Saved-card confirm (customer flow): FM's "confirm with default source" path
        // charges the Stripe Customer's legacy `default_source`, which Disco never sets
        // (the vault stores saved cards as PaymentMethods, not a default_source). FM then
        // throws DEFAULT_SOURCE_NOT_FOUND — surfaced as the generic 409-012 — and the card
        // is never charged (PI stuck at requires_payment_method, pm null). Fix: when we
        // have the saved card's PaymentMethod id, send it explicitly so FM takes the
        // supplied-PM path (identical to how fresh cards already succeed). Only fall back
        // to confirmWithDefaultSource for a legacy FM-defaultSource card with no PM id.
        const savedPmId = usingSavedCard ? ((savedCard as any)?.stripePaymentMethodId as string | undefined) : undefined
        const confirmBody = isDirectEntry
          ? { orderReference: finalRef, restaurantReference: fmRef, paymentIntentId, paymentMethodId, confirmWithDefaultSource: false }
          : {
              orderReference: finalRef, restaurantReference: fmRef, paymentIntentId, placedOrder,
              ...(usingSavedCard
                ? (savedPmId ? { paymentMethodId: savedPmId, confirmWithDefaultSource: false } : { confirmWithDefaultSource: true })
                : { paymentMethodId, confirmWithDefaultSource: false }),
            }
        const confRes = await fetch(confirmUrl, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(confirmBody),
        })
        const confData = await confRes.json()
        const payStatus = (confData.data?.stripePaymentIntentDto ?? confData.stripePaymentIntentDto)?.paymentIntentStatus
        // The card is only charged when FM reports 'succeeded'. Silent-path-B:
        // a missing/empty/any-other status (EVEN with HTTP 200) means NOT charged
        // — treat it as failure and never redirect to the confirmation screen.
        const charged = !!payStatus && String(payStatus).toLowerCase() === 'succeeded'
        if (!confRes.ok || !charged) {
          // Direct-entry payment failure: keep the order + PaymentIntent so the
          // NEXT attempt re-confirms the SAME PI with a new card (FM's retry —
          // no re-place, avoids the 409), and remount the card fields so a fresh
          // number can be entered without closing the drawer.
          if (isDirectEntry && !isInvoice && paymentIntentId) {
            directEntryRetry.current = { orderReference: finalRef, paymentIntentId }
            setCardResetKey(k => k + 1)
          }
          trackPaymentFailed(payStatus ? `confirm_${String(payStatus).toLowerCase()}` : 'confirm_failed')
          setError(confData.error || confData.message || 'Payment could not be completed. Please try again.')
          setStep('payment'); return
        }
        // Confirmed — clear any retry context.
        directEntryRetry.current = null
      }

      // Disco-side promo redemption — the charge succeeded, so issue the discount
      // as a Stripe refund now. Best-effort: never blocks the confirmation (the
      // order is already placed + paid; refund failures are recorded server-side).
      if (!isDirectEntry && appliedPromo?.type === 'disco' && paymentIntentId) {
        try {
          await fetch('/api/promo/redeem', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: appliedPromo.code,
              orderRef: finalRef,
              restaurantReference: fmRef,
              userEmail: contactEmail || authUser?.email || '',
              discountAmount: appliedPromo.discountAmount,
              stripePaymentIntentId: paymentIntentId,
            }),
          })
        } catch { /* order is placed; refund failure handled server-side / by ops */ }
      }

      // Save address silently (post-order) — customer flow only; direct entry
      // has no diner account to attach it to.
      if (!isDirectEntry && orderType === 'DELIVERY' && addr.line1) {
        fetch('/api/fm-user-addresses', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ address: addr.line1, city: addr.city, state: addr.state, zipCode: addr.zip }),
        }).catch(() => {})
      }

      // GA funnel: order completed. Customer flow only (Direct Entry excluded).
      // Fires after payment confirmed 'succeeded' (or, for non-card flows, a
      // successful place), just before the confirmation redirect.
      if (!isDirectEntry) trackCheckoutCompleted(placedOrderNumber ?? finalRef, placeResponse)

      // Direct entry returns to the portal Orders list; the customer flow goes
      // to the public order-confirmation page.
      router.push(isDirectEntry ? '/restaurant/orders' : `/order-confirmation/${finalRef}`)
    } catch (err: any) {
      trackPaymentFailed('exception')
      setError(err.message || 'Something went wrong. Please try again.')
      // If we'd already entered the placing step, the card fields were detached;
      // remount them (direct entry) so the admin can retry without reopening.
      if (isDirectEntry && !isInvoice) setCardResetKey(k => k + 1)
      setStep('payment')
    }
  }

  // ── Step: Processing ───────────────────────────────────────────────────────
  function ProcessingStep() {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 24px' }}>
        <div style={{ width: 56, height: 56, borderRadius: '50%', border: `3px solid ${BLUE}`, borderTopColor: 'transparent', animation: 'spin 0.8s linear infinite', marginBottom: 20 }} />
        <div style={{ fontSize: 16, fontWeight: 700, color: DARK, marginBottom: 6 }}>Setting up your order…</div>
        <div style={{ fontSize: 13, color: '#727272', textAlign: 'center' }}>Confirming availability and calculating totals</div>
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    )
  }

  // ── Step: Payment ──────────────────────────────────────────────────────────
  function PaymentStep() {
    // Direct-entry invoice hides all card UI; card-payment uses the normal
    // card fields + Place Order button (now live via the restaurant proxy).
    const hideCard = isDirectEntry && directEntryMethod === 'invoice'
    // Read totals from the EXTRACTED `fm` (which walks
    // data.checkoutPublicResponseDto), not raw `fmTotals` — fmTotals.total is
    // nested under data.* so the direct lookup missed it and silently fell
    // through to subtotal+tip+svc, dropping tax/fees from the displayed total.
    const fmSubtotal = fm?.subtotal ?? subtotal
    // Single source of truth — see trackingTotal's definition above. Never
    // re-derive a second copy of this formula here; that duplication (subtracting
    // only fm?.discount, which is 0 for a 'restaurant'-type promo) is exactly what
    // let the Total/Place Order button show the undiscounted amount before this
    // fix, while the "Promo applied" pill showed the correct discount alongside it.
    const payTotal = trackingTotal
    // Disco promo charges the full FM total, then credits it back via Stripe
    // after placement — so the displayed total is always the full payTotal, with
    // a note about the pending credit. (FM coupons and restaurant-funded promos
    // are already reflected in payTotal via the server-priced fm.total.)
    return (
      <>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid #f0f0f0' }}>
          <h2 style={{ fontSize: 20, fontWeight: 800, color: DARK, margin: 0, letterSpacing: '-0.02em' }}>Review &amp; Pay</h2>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>
          {slotProblemText && (
            <div role="alert" data-testid="checkout-slot-problem"
              style={{ background: '#FFF7ED', border: '1px solid #FED7AA', borderRadius: 8, padding: '10px 14px', marginBottom: 16, fontSize: 13, color: '#92400E', lineHeight: 1.5 }}>
              {slotProblemText}{' '}
              {slotNextLabel && onUseNextSlot ? (
                <button type="button" onClick={onUseNextSlot}
                  style={{ background: 'none', border: 'none', padding: 0, color: '#92400E', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>
                  Use {slotNextLabel}
                </button>
              ) : (
                <button type="button" onClick={onChangeAddress}
                  style={{ background: 'none', border: 'none', padding: 0, color: '#92400E', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>
                  Choose another time
                </button>
              )}
            </div>
          )}
          {typeNotOffered && (
            <div role="alert" data-testid="checkout-fulfilment-mismatch"
              style={{ background: '#FFF7ED', border: '1px solid #FED7AA', borderRadius: 8, padding: '10px 14px', marginBottom: 16, fontSize: 13, color: '#92400E', lineHeight: 1.5 }}>
              {orderType === 'PICKUP'
                ? 'This menu is delivery only \u2014 pickup isn\u2019t available.'
                : 'This menu is pickup only \u2014 delivery isn\u2019t available.'}{' '}
              <button type="button" onClick={onChangeAddress}
                style={{ background: 'none', border: 'none', padding: 0, color: '#92400E', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>
                Change to {orderType === 'PICKUP' ? 'delivery' : 'pickup'}
              </button>
            </div>
          )}
          {/* Date / time / order-type pill (lifted from the old ReviewStep so the
              drawer is a single Review & Pay surface). */}
          <div style={{ padding: '0 0 14px', borderBottom: '1px solid #f4f4f4', marginBottom: 16 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <FulfillmentDateTime
                date={selDate ? fmtDateShort(selDate) : null}
                time={selTime ? formatTimeWindow(selTime, deliveryOrderTimeWindows, orderType === 'DELIVERY') : null}
              />
              <span aria-hidden style={{ color: '#ddd' }}>·</span>
              <span style={{ fontSize: 12, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: orderType === 'PICKUP' ? '#EEF0FD' : '#F0FDF4', color: orderType === 'PICKUP' ? INDIGO : '#166534' }}>
                {orderType === 'PICKUP' ? '🏃 Pickup' : '🚚 Delivery'}
              </span>
            </div>
            {/* Optional utensils — offered only when the menu enables it. Checked →
                writes "Include utensils" to the order note at placement. */}
            {includeUtensils && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, cursor: 'pointer', fontSize: 13, color: DARK }}>
                <input type="checkbox" checked={wantsUtensils} onChange={e => setWantsUtensils(e.target.checked)}
                  style={{ width: 16, height: 16, cursor: 'pointer', accentColor: BLUE }} />
                Include utensils with my order
              </label>
            )}
          </div>

          {/* Delivery — validated address (read-only) + editable instructions +
              Change address. Mirrors FM's checkout-customer-info delivery panel
              (addressLine1/addressLine2 + Delivery Instructions). PICKUP shows
              nothing here. */}
          {orderType === 'DELIVERY' && (
            <div style={{ padding: '0 0 14px', borderBottom: '1px solid #f4f4f4', marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div style={{ fontSize: 11, color: '#727272', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Delivery to</div>
                <button onClick={onChangeAddress || onClose}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: BLUE, fontWeight: 700, fontFamily: F, padding: 0 }}>
                  Change address
                </button>
              </div>
              <div style={{ fontSize: 13, color: DARK, lineHeight: 1.5 }}>
                {addr.line1}{addr.line2 ? `, ${addr.line2}` : ''}<br />
                {[addr.city, addr.state].filter(Boolean).join(', ')} {addr.zip}
              </div>
              <input
                value={deliveryNotes}
                onChange={e => setDeliveryNotes(e.target.value)}
                placeholder="Delivery instructions (optional)"
                aria-label="Delivery instructions"
                style={{ width: '100%', height: 38, marginTop: 8, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 12px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none', boxSizing: 'border-box' }}
              />
            </div>
          )}

          {/* Items summary (read-only — quantities are edited in Stage 1). */}
          <div style={{ padding: '0 0 14px', borderBottom: '1px solid #f4f4f4', marginBottom: 16 }}>
            {cart.map(item => (
              <div key={item.lineId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', padding: '6px 0' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: DARK }}>{item.quantity > 1 && <span style={{ color: '#727272' }}>{item.quantity}× </span>}{item.pkg.name}</div>
                  {item.pkg.serves && <div style={{ fontSize: 11, color: '#727272' }}>Serves {item.pkg.serves}</div>}
                  {item.addOns.length > 0 && (
                    <div style={{ marginTop: 2 }}>
                      {item.addOns.map(a => (
                        <div key={a.reference} style={{ fontSize: 11, color: '#727272' }}>+ ({a.count}) {a.name}{a.price > 0 ? ` (+${fmt$(a.price)} each)` : ''}</div>
                      ))}
                    </div>
                  )}
                </div>
                <div style={{ fontSize: 14, fontWeight: 700, color: DARK, flexShrink: 0, marginLeft: 12 }}>{fmt$(item.unitPrice * item.quantity)}</div>
              </div>
            ))}
          </div>

          {/* Headcount — inline prompt if not set, otherwise a single-line summary.
              Hidden entirely for restaurants opted out via hideHeadcount. */}
          {hideHeadcount ? null : headcount == null && !headcountSkipped ? (
            <div style={{ background: '#F5F4FF', border: '1px solid #E5E3FB', borderRadius: 10, padding: '12px 14px', marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: DARK, marginBottom: 8 }}>How many people are you feeding?</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="number" inputMode="numeric" min={1}
                  value={headcountInput}
                  onChange={e => setHeadcountInput(e.target.value.replace(/[^0-9]/g, ''))}
                  onKeyDown={e => { if (e.key === 'Enter') { const n = parseInt(headcountInput, 10); if (!isNaN(n) && n > 0) onHeadcount(n) } }}
                  placeholder="e.g. 40"
                  style={{ flex: 1, height: 38, border: '1.5px solid #e8e8e8', borderRadius: 8, padding: '0 10px', fontSize: 13, color: DARK, fontFamily: F, background: '#fff', outline: 'none' }} />
                <button onClick={() => { const n = parseInt(headcountInput, 10); if (!isNaN(n) && n > 0) onHeadcount(n) }}
                  disabled={!headcountInput}
                  style={{ height: 38, padding: '0 14px', background: headcountInput ? INDIGO : '#e0e0e0', color: headcountInput ? '#fff' : '#727272', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: headcountInput ? 'pointer' : 'default', fontFamily: F }}>
                  Save
                </button>
                <button onClick={() => setHeadcountSkipped(true)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: '#727272', fontWeight: 600, fontFamily: F, padding: '6px 4px' }}>
                  Skip
                </button>
              </div>
            </div>
          ) : headcount != null ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0 14px', borderBottom: '1px solid #f4f4f4', marginBottom: 16 }}>
              <div style={{ fontSize: 13, color: '#555' }}>👥 {headcount} {headcount === 1 ? 'person' : 'people'}</div>
              <button onClick={() => { setHeadcountInput(String(headcount)); onHeadcount(null) }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: BLUE, fontWeight: 700, fontFamily: F, padding: '2px 6px' }}>
                Edit
              </button>
            </div>
          ) : null}

          {/* Contact fields — pre-filled from authUser, editable per the spec.
              These values feed the place body's `customer` object, mirroring FM
              (checkout-customer-info.component.ts:195-204, 313-318). */}
          <div style={{ marginBottom: 18 }}>
            <div style={{ fontSize: 11, color: '#727272', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 10 }}>Contact</div>
            {/* minmax(0, 1fr) + width 100%/border-box: a bare 1fr column won't shrink below the input's
                intrinsic width, so on phones the last-name box ran off the screen. */}
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10, marginBottom: 10 }}>
              <input name="checkout-first-name" autoComplete="given-name" value={contactFirst} onChange={e => setContactFirst(e.target.value)} placeholder="First name" aria-label="First name"
                style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', height: 40, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 12px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none' }} />
              <input name="checkout-last-name" autoComplete="family-name" value={contactLast} onChange={e => setContactLast(e.target.value)} placeholder="Last name" aria-label="Last name"
                style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', height: 40, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 12px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none' }} />
            </div>
            <input name="checkout-email" autoComplete="email" value={contactEmail} onChange={e => setContactEmail(e.target.value)} onBlur={() => setEmailTouched(true)} placeholder="Email" type="email" inputMode="email" aria-label="Email"
              style={{ width: '100%', height: 40, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 12px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none', marginBottom: 10, boxSizing: 'border-box' }} />
            {/* Approved word for word (Kevin, 2026-10-23): "Did you mean {corrected address}?", the
                address tappable. One tap replaces the field; ignoring it changes nothing. */}
            {emailTouched && emailSuggestion && (
              <div role="status" style={{ fontSize: 12, color: '#727272', fontFamily: F, marginTop: -4, marginBottom: 10 }}>
                Did you mean <button type="button" onClick={() => setContactEmail(emailSuggestion)} style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: BLUE, textDecoration: 'underline', cursor: 'pointer' }}>{emailSuggestion}</button>?
              </div>
            )}
            {/* contactPhone holds digits only; the field shows them formatted and
                auto-strips any non-digit the user types/pastes. FM gets digits.
                name+autoComplete="tel" (previously absent, like every other field
                here) is what actually gates browser autofill to a real phone
                number — an unlabeled type="tel" next to an email field is exactly
                what let a browser drop a saved email into a phone value in the
                restaurant portal's near-identical Account > Profile form; on a
                real diner order that same misclassification would silently
                corrupt the number delivery/SMS depends on. */}
            <input name="checkout-phone" autoComplete="tel" value={formatPhoneDisplay(contactPhone)} onChange={e => setContactPhone(sanitizePhone(e.target.value))} placeholder="Phone" type="tel" inputMode="tel" aria-label="Phone" maxLength={16}
              style={{ width: '100%', height: 40, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 12px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none', boxSizing: 'border-box' }} />
            {/* Optional company name — subtle, below phone. Disco-only. */}
            <input name="checkout-company-name" autoComplete="organization" value={contactCompany} onChange={e => setContactCompany(e.target.value)} placeholder="Company name (optional)" aria-label="Company name"
              style={{ width: '100%', height: 40, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 12px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none', boxSizing: 'border-box', marginTop: 10 }} />
          </div>

          {/* Totals from FM (or client-side estimate) */}
          <div style={{ background: '#fafafa', borderRadius: 12, padding: '14px 16px', marginBottom: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#666', marginBottom: 5 }}>
              <span>Subtotal</span><span>{fmt$(fmSubtotal)}</span>
            </div>
            {orderType === 'DELIVERY' && displayDeliveryFee !== null && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#666', marginBottom: 5 }}>
                <span>Delivery Fee</span>
                {freeDeliveryWaived != null && displayDeliveryFee === 0
                  ? <span><span style={{ textDecoration: 'line-through', color: '#9a9aa6', marginRight: 6 }}>{fmt$(freeDeliveryWaived)}</span><span style={{ color: DARK }}>{fmt$(0)}</span></span>
                  : displayDeliveryFee === 0
                  ? <span style={{ color: '#22C55E', fontWeight: 600 }}>Free</span>
                  : <span>{fmt$(displayDeliveryFee)}</span>}
              </div>
            )}
            {orderType === 'DELIVERY' && freeDeliveryWaived != null && displayDeliveryFee === 0 && (
              <div data-testid="free-delivery-applied" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#15803D', fontWeight: 700, margin: '-1px 0 7px' }}>
                <span aria-hidden>✓</span><span>Free delivery applied</span>
              </div>
            )}
            {displaySvc > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#666', marginBottom: 5 }}>
                <span>Service fee</span><span>{fmt$(displaySvc)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#666', marginBottom: 5 }}>
              <span>Tip</span><span>{fmt$(displayTips || 0)}</span>
            </div>
            {/* Taxes and the platform fee are shown as their own lines (they used
                to be bucketed into one "Taxes & Fees" row) so this matches the
                receipt and the restaurant's order view. taxesAndFees is still the
                sum of exactly these two — no amount changes. */}
            {taxesAndFees !== null && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#666', marginBottom: 5 }}>
                  <span title={`Applicable sales tax.${taxExemptApplied ? ' (tax exempt)' : ''}`}>Taxes</span>
                  <span>{fmt$(displayTax ?? 0)}</span>
                </div>
                {(displayFee ?? 0) > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#666', marginBottom: 5 }}>
                    <span title="Disco Cater platform fee">Fees</span>
                    <span>{fmt$(displayFee ?? 0)}</span>
                  </div>
                )}
              </>
            )}
            {taxExemptApplied && (
              <div style={{ fontSize: 11, color: '#22C55E', textAlign: 'right', marginBottom: 5 }}>Tax exempt applied</div>
            )}
            {fm && fm.discount > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#1D9E75', marginBottom: 5 }}>
                <span>Discount{(appliedPromo?.type === 'fm' || appliedPromo?.type === 'restaurant') ? ` (${appliedPromo.code})` : ''}</span><span>−{fmt$(fm.discount)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1.5px solid #ebebeb', paddingTop: 10, marginTop: 6, fontSize: 17, fontWeight: 800, color: DARK }}>
              <span>Total</span><span>{fmt$(payTotal)}</span>
            </div>
            {/* Disco promo is charged in full, then credited back via Stripe after
                the order — so the displayed total stays the full FM amount. */}
            {appliedPromo?.type === 'disco' && (
              <div style={{ fontSize: 11, color: '#727272', marginTop: 6, lineHeight: 1.45 }}>
                Promo code {appliedPromo.code} will apply a {fmt$(appliedPromo.discountAmount)} credit to your card after your order is placed
              </div>
            )}
            {!fmTotals && <div style={{ fontSize: 11, color: '#727272', textAlign: 'right', marginTop: 2 }}>Estimate — final total confirmed at payment</div>}
          </div>

          {/* Single promo entry — Disco codes first, FM coupon fallback. */}
          <div style={{ marginBottom: 16 }}>
            {appliedPromo ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, background: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: 10, padding: '10px 14px' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#047857' }}>
                  {appliedPromo.type === 'disco' || appliedPromo.type === 'restaurant'
                    ? `Promo “${appliedPromo.code}” applied — −${fmt$(appliedPromo.discountAmount)}`
                    : `Promo “${appliedPromo.code}” applied`}
                </span>
                <button onClick={clearPromo} aria-label="Remove promo code"
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#047857', fontSize: 18, lineHeight: 1, padding: 0 }}>×</button>
              </div>
            ) : !promoOpen ? (
              <button onClick={() => setPromoOpen(true)}
                style={{ background: 'none', border: 'none', color: BLUE, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F, padding: 0 }}>
                Have a promo code?
              </button>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input value={promoInput} onChange={e => setPromoInput(e.target.value.toUpperCase())}
                    onKeyDown={e => { if (e.key === 'Enter') applyPromo() }}
                    placeholder="Enter code" aria-label="Promo code"
                    style={{ flex: 1, height: 40, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 12px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none', textTransform: 'uppercase' }} />
                  <button onClick={applyPromo} disabled={!promoInput.trim() || promoLoading}
                    style={{ height: 40, padding: '0 18px', background: promoInput.trim() && !promoLoading ? BLUE : '#e8e8e8', color: promoInput.trim() && !promoLoading ? '#fff' : '#727272', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: promoInput.trim() && !promoLoading ? 'pointer' : 'default', fontFamily: F }}>
                    {promoLoading ? 'Checking…' : 'Apply'}
                  </button>
                </div>
                {promoError && <div style={{ color: '#E24B4A', fontSize: 12, marginTop: 6 }}>{promoError}</div>}
              </>
            )}
          </div>

          {/* Tax Exempt Account (Item 4). On Apply the order re-prices with
              taxExempt=true and FM zeroes tax server-side. ID is any 6-12 digits
              with no external check (FM uses a 9-digit SSN/ITIN validator —
              relaxed per product decision; see proxy TODO). */}
          {/* Collapsed by default: a link that expands to the fields, mirroring
              FM's "My order is tax exempt" → expand pattern
              (checkout-customer-info.component.html:146-170). */}
          {taxExemptApplied ? (
            <div style={{ background: '#fafafa', borderRadius: 12, padding: '12px 16px', marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#1D9E75' }}>Tax Exempt Applied ✓</span>
              <button onClick={() => { setTaxExemptApplied(false) }}
                style={{ background: 'none', border: 'none', color: BLUE, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F, padding: 0 }}>
                Remove
              </button>
            </div>
          ) : taxExemptOpen ? (
            <div style={{ background: '#fafafa', borderRadius: 12, padding: '12px 16px', marginBottom: 20 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: DARK, marginBottom: 8 }}>Tax Exempt Account</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input value={taxExemptId} onChange={e => setTaxExemptId(e.target.value.replace(/[^0-9]/g, ''))}
                  inputMode="numeric" placeholder="Tax exempt ID (6–12 digits)"
                  style={{ flex: '1 1 160px', minWidth: 0, height: 38, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 10px', fontSize: 13, fontFamily: F, color: DARK, outline: 'none' }} />
                <select value={taxExemptState} onChange={e => setTaxExemptState(e.target.value)}
                  style={{ flex: '0 0 92px', height: 38, border: '1.5px solid #e0e0e0', borderRadius: 8, padding: '0 8px', fontSize: 13, fontFamily: F, color: taxExemptState ? DARK : '#727272', outline: 'none', background: '#fff' }}>
                  <option value="">State</option>
                  {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <button onClick={() => { if (canApplyExempt) setTaxExemptApplied(true) }} disabled={!canApplyExempt}
                  style={{ height: 38, padding: '0 16px', background: canApplyExempt ? BLUE : '#e8e8e8', color: canApplyExempt ? '#fff' : '#727272', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: canApplyExempt ? 'pointer' : 'default', fontFamily: F }}>
                  Apply
                </button>
              </div>
              <div style={{ fontSize: 11, color: '#727272', marginTop: 8 }}>Tax exempt ID and state are both required.</div>
            </div>
          ) : (
            <button onClick={() => setTaxExemptOpen(true)}
              style={{ background: 'none', border: 'none', color: BLUE, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: F, padding: '0 0 16px', display: 'block' }}>
              My order is tax exempt
            </button>
          )}

          {/* Payment method — saved card is offered as a selectable option
              alongside "Use a different card". When no saved card exists, the
              card-entry fields render directly. */}
          {!hideCard && (() => {
            const cardFields = stripeKey ? (
              <>
                <label style={fieldLabel}>Card number</label>
                <div ref={numberRef} style={fieldBox} />
                <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
                  <div style={{ flex: 1 }}>
                    <label style={fieldLabel}>Expiry</label>
                    <div ref={expiryRef} style={fieldBox} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={fieldLabel}>CVC</label>
                    <div ref={cvcRef} style={fieldBox} />
                  </div>
                </div>
              </>
            ) : <div style={{ fontSize: 13, color: '#727272', padding: '8px 0' }}>Loading secure payment form…</div>

            const saveCardOption = offerSaveCard && stripeKey ? (
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, cursor: 'pointer' }}>
                <input type="checkbox" checked={saveCard} onChange={e => setSaveCard(e.target.checked)}
                  style={{ accentColor: BLUE, width: 16, height: 16, margin: 0, flexShrink: 0 }} />
                <span style={{ fontSize: 14, fontWeight: 600, color: DARK }}>Save this card for next time</span>
              </label>
            ) : null

            if (!savedCard) {
              return (
                <div style={{ background: '#fff', border: '1.5px solid #e8e8e8', borderRadius: 12, padding: '14px 18px', marginBottom: 16 }}>
                  <div style={{ fontSize: 11, color: '#727272', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>Payment Method</div>
                  {cardFields}
                  {saveCardOption}
                </div>
              )
            }

            const optionRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, cursor: 'pointer', padding: '12px 0' }
            return (
              <div style={{ background: '#fff', border: '1.5px solid #e8e8e8', borderRadius: 12, padding: '4px 18px 14px', marginBottom: 16 }}>
                <div style={{ fontSize: 11, color: '#727272', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '12px 0 0' }}>Payment Method</div>

                {/* Option 1 — saved card (default) */}
                <label style={optionRow}>
                  <input type="radio" name="disco-pay-method" checked={!useNewCard} onChange={() => setUseNewCard(false)} style={{ accentColor: BLUE, width: 16, height: 16, flexShrink: 0 }} />
                  {/* Generic card icon only — never a network/Stripe Link brand mark. */}
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#888" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2" y="5" width="20" height="14" rx="2" />
                    <line x1="2" y1="10" x2="22" y2="10" />
                  </svg>
                  <div>
                    {/* Render last4 plainly — no card brand label, so a "link"
                        brand (Stripe Link) doesn't show a Link bubble. */}
                    <div style={{ fontSize: 14, fontWeight: 700, color: DARK, letterSpacing: '0.04em' }}>•••• {savedCard.last4 || savedCard.lastFour || '••••'} — Use saved card</div>
                    {(savedCard.expMonth || savedCard.exp_month) && (
                      <div style={{ fontSize: 12, color: '#727272' }}>Expires {savedCard.expMonth || savedCard.exp_month}/{String(savedCard.expYear || savedCard.exp_year || '').slice(-2)}</div>
                    )}
                  </div>
                </label>

                {/* Option 2 — different card */}
                <label style={{ ...optionRow, borderTop: '1px solid #f5f5f5' }}>
                  <input type="radio" name="disco-pay-method" checked={useNewCard} onChange={() => setUseNewCard(true)} style={{ accentColor: BLUE, width: 16, height: 16, flexShrink: 0 }} />
                  <span style={{ fontSize: 14, fontWeight: 600, color: DARK }}>Use a different card</span>
                </label>

                {useNewCard && <div style={{ marginTop: 4 }}>{cardFields}{saveCardOption}</div>}
              </div>
            )
          })()}

        </div>

        <div style={{ padding: '16px 24px', borderTop: '1px solid #f0f0f0' }}>
          {error && (
            <div style={{ background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: 8, padding: '10px 12px', marginBottom: 12, color: '#991B1B', fontSize: 13 }}>{error}</div>
          )}
          <button onClick={handlePlaceOrder} disabled={step !== 'payment' || typeNotOffered || !!slotProblemText}
            style={{ width: '100%', padding: '14px', background: BLUE, color: '#fff', border: 'none', borderRadius: 12, fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: F, boxShadow: '0 4px 14px rgba(91,111,232,0.25)', transition: 'all 0.15s' }}>
            {hideCard ? 'Send Invoice' : `Place Order · ${fmt$(payTotal)}`}
          </button>
        </div>
      </>
    )
  }

  // ── Step: Placing ──────────────────────────────────────────────────────────
  function PlacingStep() {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 24px' }}>
        <div style={{ width: 56, height: 56, borderRadius: '50%', border: `3px solid ${BLUE}`, borderTopColor: 'transparent', animation: 'spin 0.8s linear infinite', marginBottom: 20 }} />
        <div style={{ fontSize: 16, fontWeight: 700, color: DARK, marginBottom: 6 }}>Placing your order…</div>
        <div style={{ fontSize: 13, color: '#727272', textAlign: 'center' }}>Please don&apos;t close this window</div>
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    )
  }

  // ── Step: Invoice sent (direct entry) ───────────────────────────────────────
  function SentStep() {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 24px', textAlign: 'center' }}>
        <div style={{ fontSize: 52, marginBottom: 14 }}>✉️</div>
        <div style={{ fontSize: 18, fontWeight: 800, color: DARK, marginBottom: 8 }}>Invoice sent</div>
        <div style={{ fontSize: 13.5, color: '#727272', maxWidth: 320, marginBottom: 24 }}>The customer will receive a payment link by email to complete this order.</div>
        <button onClick={() => router.push('/restaurant/orders')}
          style={{ padding: '12px 24px', background: BLUE, color: '#fff', border: 'none', borderRadius: 12, fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: F }}>
          Back to Orders
        </button>
      </div>
    )
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <>
      {/* Backdrop */}
      <div onClick={step === 'placing' ? undefined : onClose}
        style={{ position: 'fixed', inset: 0, background: 'rgba(10,0,20,0.55)', zIndex: 800 }} />

      {/* Drawer */}
      <div style={{
        position: 'fixed', top: 0, right: 0, bottom: 0, width: '100%', maxWidth: 500,
        background: '#fff', zIndex: 801, display: 'flex', flexDirection: 'column',
        boxShadow: '-8px 0 40px rgba(0,0,0,0.18)',
        animation: 'slideIn 0.25s ease-out',
      }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 24px', borderBottom: '1px solid #f0f0f0', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 800, background: GRAD, WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', backgroundClip: 'text' }}>Checkout</span>
            <span style={{ fontSize: 12, color: '#ddd' }}>·</span>
            <span style={{ fontSize: 12, color: '#727272' }}>{restaurantName}</span>
          </div>
          {step !== 'placing' && (
            <button onClick={onClose} style={{ background: '#f4f4f8', border: 'none', cursor: 'pointer', width: 32, height: 32, borderRadius: '50%', fontSize: 18, color: '#555', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}>×</button>
          )}
        </div>

        {/* Step content. Call the step renderers as functions, NOT <PaymentStep />.
            As JSX elements they'd be a fresh component type on each parent
            re-render, so React would unmount/remount the subtree — destroying
            the card <div> and detaching the mounted Stripe Element ("could not
            retrieve data"). Inlining keeps the node stable. (None of these use
            hooks, so calling them conditionally is safe.) */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {step === 'processing' && ProcessingStep()}
          {step === 'payment' && PaymentStep()}
          {step === 'placing' && PlacingStep()}
          {step === 'sent' && SentStep()}
        </div>
      </div>

      {/* Debug overlay (?debug=pricing) — surface cart math + the POST
          payload before it's sent so reconciliation is visible. Hidden
          unless the URL has ?debug=pricing. Never shown to real diners. */}
      {debugPricing && <PricingDebugOverlay
        cart={cart}
        subtotal={subtotal}
        svcAmt={svcAmt}
        tipAmt={tipAmt}
        fmRef={fmRef}
        orderType={orderType as 'DELIVERY' | 'PICKUP'}
        selDate={selDate}
        selTime={selTime}
        addr={addr}
        headcount={headcount}
      />}

      {/* Toast */}
      {toast && (
        <div style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: DARK, color: '#fff', padding: '12px 20px', borderRadius: 12, fontSize: 14, fontWeight: 600, zIndex: 900, boxShadow: '0 8px 24px rgba(0,0,0,0.2)', whiteSpace: 'nowrap' }}>
          {toast}
        </div>
      )}

      <style>{`
        @keyframes slideIn { from { transform: translateX(100%); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
        input:focus { border-color: ${BLUE} !important; box-shadow: 0 0 0 3px rgba(91,111,232,0.1) !important; }
        @media (max-width: 520px) { .checkout-drawer { max-width: 100% !important; } }
      `}</style>
    </>
  )
}

// ── Pricing debug overlay (hidden unless ?debug=pricing) ─────────────────────
// Mounts a fixed panel on the bottom-left of the viewport that lists
// every cart line with its lib/pricing/cart.cartLineTotal, the running
// subtotal, the service/tip estimates, and a JSON preview of the FM
// POST payload that buildCheckoutPayload() would emit. Lets Peter
// reconcile against FM's PUT response without opening DevTools.

interface PricingDebugProps {
  cart: CartItem[]
  subtotal: number
  svcAmt: number
  tipAmt: number
  fmRef: string
  orderType: 'DELIVERY' | 'PICKUP'
  selDate: string
  selTime: string
  addr: Props['addr']
  headcount: number | null
}

function PricingDebugOverlay({ cart, subtotal, svcAmt, tipAmt, fmRef, orderType, selDate, selTime, addr, headcount }: PricingDebugProps) {
  const lineRows = cart.map((i, idx) => {
    const line = { price: i.pkg.price, count: i.quantity, addOns: i.addOns }
    const total = cartLineTotal(line)
    const sub = cartSubtotal([line])  // sanity check — should equal total for one line
    return { idx, name: i.pkg.name, qty: i.quantity, base: i.pkg.price, addOns: i.addOns, total, sub }
  })

  const computedSubtotal = cartSubtotal(cart.map(i => ({ price: i.pkg.price, count: i.quantity, addOns: i.addOns })))
  const subtotalMatches = Math.abs(computedSubtotal - subtotal) < 0.005

  const payload = buildCheckoutPayload({
    restaurantRef: fmRef,
    cart: cart.map(i => ({ reference: i.pkg.reference, price: i.pkg.price, count: i.quantity, addOns: i.addOns, note: i.note })),
    orderType,
    orderDate: selDate,
    orderTime: selTime,
    deliveryAddress: orderType === 'DELIVERY' && addr ? {
      addressLine1: addr.line1, city: addr.city, state: addr.state, zipcode: addr.zip,
    } : undefined,
    headcount,
  })

  return (
    <div style={{
      position: 'fixed', bottom: 16, left: 16, width: 420, maxHeight: '70vh',
      background: '#0d1117', color: '#c9d1d9', padding: '14px 16px',
      borderRadius: 10, border: '1px solid #30363d', zIndex: 950,
      boxShadow: '0 6px 24px rgba(0,0,0,0.3)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 11, lineHeight: 1.45, overflowY: 'auto',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <strong style={{ color: '#7ee787' }}>pricing.debug</strong>
        <span style={{ color: subtotalMatches ? '#7ee787' : '#f85149' }}>
          {subtotalMatches ? '✓ subtotal matches' : '✗ subtotal MISMATCH'}
        </span>
      </div>

      <div style={{ marginBottom: 10 }}>
        <div style={{ color: '#8b949e', textTransform: 'uppercase', fontSize: 9, letterSpacing: '0.08em', marginBottom: 4 }}>Lines</div>
        {lineRows.map(r => (
          <div key={r.idx} style={{ marginBottom: 6, paddingBottom: 6, borderBottom: '1px solid #21262d' }}>
            <div style={{ color: '#c9d1d9' }}>{r.name} × {r.qty}</div>
            <div style={{ color: '#8b949e', paddingLeft: 8 }}>base {formatCurrency(r.base)} × {r.qty} + Σ addons</div>
            {r.addOns.map((a, j) => (
              <div key={j} style={{ color: '#8b949e', paddingLeft: 16 }}>+ ({a.count}) {a.name} @ {formatCurrency(a.price)} = {formatCurrency(a.price * a.count)}/meal × {r.qty} meals</div>
            ))}
            <div style={{ color: '#7ee787', paddingLeft: 8 }}>line → {formatCurrency(r.total)}</div>
          </div>
        ))}
      </div>

      <div style={{ marginBottom: 10 }}>
        <div style={{ color: '#8b949e', textTransform: 'uppercase', fontSize: 9, letterSpacing: '0.08em', marginBottom: 4 }}>Totals (client estimate — FM PUT response is canonical)</div>
        <div>subtotal:       <span style={{ color: '#7ee787' }}>{formatCurrency(subtotal)}</span></div>
        <div>(helper sum):   <span style={{ color: subtotalMatches ? '#7ee787' : '#f85149' }}>{formatCurrency(computedSubtotal)}</span></div>
        <div>service charge: <span style={{ color: '#7ee787' }}>{formatCurrency(svcAmt)}</span></div>
        <div>tip:            <span style={{ color: '#7ee787' }}>{formatCurrency(tipAmt)}</span></div>
        <div>tax / delivery: <span style={{ color: '#8b949e' }}>server-computed</span></div>
      </div>

      <div>
        <div style={{ color: '#8b949e', textTransform: 'uppercase', fontSize: 9, letterSpacing: '0.08em', marginBottom: 4 }}>POST /api/order/init payload</div>
        <pre style={{ margin: 0, color: '#c9d1d9', fontSize: 10, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
{JSON.stringify(payload, null, 2)}
        </pre>
      </div>
    </div>
  )
}
