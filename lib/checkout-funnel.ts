import { sql, withDiscoTables, runCheckoutFunnelMigrations } from './db'
import { type FunnelStage, FUNNEL_STAGE_RANK, FUNNEL_STAGE_TIMESTAMP_COLUMN } from './checkout-funnel-shared'
import type { FunnelDevice, FunnelRoute, InternalReason } from './checkout-funnel-signals'
import { alertOnce } from './ops-alert'
import { orderDayKey } from './order-time'

export type { FunnelStage } from './checkout-funnel-shared'

// The only two stages /api/order/init is allowed to record — it's a public
// route reachable with an attacker-controlled body, so the stage value it
// accepts is a narrow whitelist rather than the full FunnelStage union (no
// route should be able to phone in a fake ORDER_PLACED).
const INIT_ROUTE_STAGES = new Set<FunnelStage>(['CHECKOUT_READY', 'CHECKOUT_OPENED'])
export function isTrackableInitStage(v: unknown): v is FunnelStage {
  return typeof v === 'string' && INIT_ROUTE_STAGES.has(v as FunnelStage)
}

export interface RecordFunnelStageInput {
  sessionId: string
  restaurantReference: string
  stage: FunnelStage
  fulfillmentType?: 'PICKUP' | 'DELIVERY' | null
  cartValueCents?: number | null
  itemCount?: number | null
  orderReference?: string | null
  // The date/time the customer picked (not when they picked it) -- see 004_checkout_funnel.sql's
  // own comment. Only ever sent by RestaurantClient's DATE_TIME_SELECTED effect; every later
  // stage omits it and relies on the COALESCE below to carry the value forward.
  selectedOrderDate?: string | null
  selectedOrderTime?: string | null
  // The menu being ordered from (cart's menu once there is one). Latest value wins. 2026-12-17.
  menuReference?: string | null
  // Who and what the session is (lib/checkout-funnel-context.ts). device and route refresh to the
  // latest known value like the cart snapshot; internalReason is sticky -- once a row is marked as
  // our own traffic it stays marked, and keeps the first reason it was marked for.
  device?: FunnelDevice | null
  route?: FunnelRoute | null
  internalReason?: InternalReason | null
}

// Upserts disco_checkout_funnel_sessions, keyed by session_id. Never an event
// log: a session that bounces between stages, or re-fires the same stage many
// times (cart qty +/-, promo re-price), still produces exactly one row.
//
// This function itself can throw (a real DB error) — swallowing lives at the
// call site: every caller wraps this in waitUntil(...).catch(...) (server
// routes already mid-response) so a capture failure can NEVER affect a
// customer's ability to order. There is intentionally no internal try/catch
// here so a test can still observe a genuine failure.
export async function recordFunnelStage(input: RecordFunnelStageInput): Promise<void> {
  const { sessionId, restaurantReference } = input
  if (!sessionId || !restaurantReference) return // nothing to key the row on — silently skip
  await withDiscoTables(() => writeStage(input), runCheckoutFunnelMigrations)
}

async function writeStage(input: RecordFunnelStageInput): Promise<void> {
  const stageColumn = FUNNEL_STAGE_TIMESTAMP_COLUMN[input.stage] // fixed whitelist — safe to interpolate
  const rank = FUNNEL_STAGE_RANK[input.stage]
  const contactEntered = input.stage === 'CONTACT_ENTERED'

  await sql.query(
    `INSERT INTO disco_checkout_funnel_sessions (
       session_id, restaurant_reference, fulfillment_type, furthest_stage, furthest_stage_rank,
       cart_value_cents, item_count, order_reference, contact_entered, selected_order_date, selected_order_time,
       device, route, is_internal, internal_reason, menu_reference,
       ${stageColumn}, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW(), NOW(), NOW())
     ON CONFLICT (session_id) DO UPDATE SET
       -- Monotonic: only advance furthest_stage, never regress it.
       furthest_stage = CASE WHEN EXCLUDED.furthest_stage_rank > disco_checkout_funnel_sessions.furthest_stage_rank
                              THEN EXCLUDED.furthest_stage ELSE disco_checkout_funnel_sessions.furthest_stage END,
       furthest_stage_rank = GREATEST(EXCLUDED.furthest_stage_rank, disco_checkout_funnel_sessions.furthest_stage_rank),
       -- Snapshot fields always refresh to the latest known value.
       fulfillment_type = COALESCE(EXCLUDED.fulfillment_type, disco_checkout_funnel_sessions.fulfillment_type),
       cart_value_cents = COALESCE(EXCLUDED.cart_value_cents, disco_checkout_funnel_sessions.cart_value_cents),
       item_count = COALESCE(EXCLUDED.item_count, disco_checkout_funnel_sessions.item_count),
       order_reference = COALESCE(EXCLUDED.order_reference, disco_checkout_funnel_sessions.order_reference),
       selected_order_date = COALESCE(EXCLUDED.selected_order_date, disco_checkout_funnel_sessions.selected_order_date),
       selected_order_time = COALESCE(EXCLUDED.selected_order_time, disco_checkout_funnel_sessions.selected_order_time),
       contact_entered = disco_checkout_funnel_sessions.contact_entered OR EXCLUDED.contact_entered,
       device = COALESCE(EXCLUDED.device, disco_checkout_funnel_sessions.device),
       route = COALESCE(EXCLUDED.route, disco_checkout_funnel_sessions.route),
       menu_reference = COALESCE(EXCLUDED.menu_reference, disco_checkout_funnel_sessions.menu_reference),
       -- Sticky: our own traffic stays marked, with the first reason found.
       is_internal = disco_checkout_funnel_sessions.is_internal OR EXCLUDED.is_internal,
       internal_reason = COALESCE(disco_checkout_funnel_sessions.internal_reason, EXCLUDED.internal_reason),
       -- This stage's timestamp is set once (first reach) and never overwritten.
       ${stageColumn} = COALESCE(disco_checkout_funnel_sessions.${stageColumn}, EXCLUDED.${stageColumn}),
       updated_at = NOW()`,
    [
      input.sessionId,
      input.restaurantReference,
      input.fulfillmentType ?? null,
      input.stage,
      rank,
      input.cartValueCents ?? null,
      input.itemCount ?? null,
      input.orderReference ?? null,
      contactEntered,
      input.selectedOrderDate ?? null,
      input.selectedOrderTime ?? null,
      input.device ?? null,
      input.route ?? null,
      !!input.internalReason,
      input.internalReason ?? null,
      input.menuReference ?? null,
    ],
  )
}

// A refused checkout: the code of the latest refusal, when, and how many so far. Updates the
// session's existing row only (every session has one from its first stage); a refusal for a session
// with no row has nothing to describe and is dropped. Same contract as recordFunnelStage: can throw,
// and every caller swallows it off the response path, so recording a refusal can never change
// what the diner is told.
export async function recordFunnelRefusal(input: {
  sessionId: string
  restaurantReference: string
  code: string
  internalReason?: InternalReason | null
}): Promise<void> {
  const { sessionId, restaurantReference, code } = input
  if (!sessionId || !restaurantReference || !code) return
  await withDiscoTables(async () => {
    await sql.query(
      `UPDATE disco_checkout_funnel_sessions SET
         last_refusal_code = $3,
         last_refusal_at = NOW(),
         refusal_count = refusal_count + 1,
         is_internal = is_internal OR $4,
         internal_reason = COALESCE(internal_reason, $5),
         updated_at = NOW()
       WHERE session_id = $1 AND restaurant_reference = $2`,
      [sessionId, restaurantReference, code.slice(0, 64), !!input.internalReason, input.internalReason ?? null],
    )
  }, runCheckoutFunnelMigrations)
  if (!input.internalReason && CANNOT_TAKE_ORDERS[code]) await alertCannotTakeOrders(restaurantReference, code)
}

// ── PATH C: A RESTAURANT THAT CAN'T TAKE ORDERS AT ALL (Peter, 2026-12-22) ──────────────────────────
// A diner was refused for a reason that refuses EVERY diner at that restaurant, not just their cart.
// One #ops-alerts post per restaurant per reason per day (the day in the key, Eastern: an ops day,
// not the restaurant's), however many diners hit it. Our own traffic never alerts. No cron: it fires
// from the refusal itself. A failed alert never affects the diner's request.
export const CANNOT_TAKE_ORDERS: Record<string, string> = {
  restaurant_not_orderable: 'is not accepting online orders (archived, ordering disabled, or not set up)',
  ordering_off: 'has online ordering switched off',
  payment_unavailable: 'has no working payment setup (Stripe)',
  tax_not_set_up: 'has no tax rate set up, so checkout can\'t price the order',
}

async function alertCannotTakeOrders(restaurantReference: string, code: string): Promise<void> {
  try {
    const day = orderDayKey(new Date(), 'America/New_York')
    const rows = (await sql`SELECT name FROM disco_restaurant_cache WHERE restaurant_reference = ${restaurantReference} LIMIT 1`) as { name: string | null }[]
    const name = rows[0]?.name || restaurantReference
    await alertOnce(`cannot-take-orders:${restaurantReference}:${code}:${day}`, {
      headline: `${name} can't take orders: a diner was refused at checkout`,
      severity: 'warn',
      lines: [`${name} ${CANNOT_TAKE_ORDERS[code]}.`, `Refusal: ${code}. One alert per restaurant per reason per day.`],
      action: 'check the restaurant\'s setup in Super Admin; diners can\'t order until it is fixed.',
      context: { restaurantReference, code, day },
    })
  } catch (e) {
    console.error('[checkout-funnel] cannot-take-orders alert failed', restaurantReference, code, e instanceof Error ? e.message : e)
  }
}
