-- 004_checkout_funnel.sql
-- Native checkout funnel capture: one mutable, upserted row per browsing
-- session (keyed by a client-generated session id), not an append-only event
-- log — bouncing between steps or re-visiting an earlier stage still yields
-- exactly one row. furthest_stage/furthest_stage_rank only ever move forward
-- (see lib/checkout-funnel.ts's upsert); each per-stage *_at timestamp is set
-- once, on first reach, and never overwritten after.
--
-- Deliberately holds NO name/email/phone. A row with contact details for an
-- order that was never placed is a customer who never completed a
-- transaction — the funnel/conversion/cart-value analysis this table exists
-- for needs none of it. contact_entered is a bare boolean + timestamp; if a
-- recoverable-cart follow-up list is wanted later, that's a new, explicit,
-- separately-retained column (or table) — a deliberate, reversible decision,
-- not a default.
--
-- Idempotent (IF NOT EXISTS), safe to run on every boot/re-run, same pattern
-- as 001-003.

CREATE TABLE IF NOT EXISTS disco_checkout_funnel_sessions (
  session_id TEXT PRIMARY KEY,
  restaurant_reference TEXT NOT NULL,
  fulfillment_type TEXT CHECK (fulfillment_type IN ('PICKUP', 'DELIVERY')),
  furthest_stage TEXT NOT NULL CHECK (furthest_stage IN (
    'DATE_TIME_SELECTED', 'ITEM_ADDED', 'CHECKOUT_READY', 'CHECKOUT_OPENED',
    'CONTACT_ENTERED', 'PAYMENT_ATTEMPTED', 'ORDER_PLACED'
  )),
  furthest_stage_rank SMALLINT NOT NULL,
  cart_value_cents INTEGER,
  item_count INTEGER,
  contact_entered BOOLEAN NOT NULL DEFAULT false,
  -- Soft link only (no FK): this table's 90-day cleanup cron must never be
  -- coupled to disco_orders' retention. Populated once /api/order/place
  -- succeeds; matches disco_orders.reference for the eventual order.
  order_reference UUID,
  date_time_selected_at TIMESTAMPTZ,
  item_added_at TIMESTAMPTZ,
  checkout_ready_at TIMESTAMPTZ,
  checkout_opened_at TIMESTAMPTZ,
  contact_entered_at TIMESTAMPTZ,
  payment_attempted_at TIMESTAMPTZ,
  order_placed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_checkout_funnel_restaurant ON disco_checkout_funnel_sessions (restaurant_reference);
-- Drives the 90-day retention cleanup cron.
CREATE INDEX IF NOT EXISTS idx_checkout_funnel_updated_at ON disco_checkout_funnel_sessions (updated_at);
CREATE INDEX IF NOT EXISTS idx_checkout_funnel_order_reference ON disco_checkout_funnel_sessions (order_reference) WHERE order_reference IS NOT NULL;

-- Added 2026-08-19: the date/time the customer picked (not when they picked it -- that's
-- date_time_selected_at above). Still no PII -- a calendar date and a time slot, same as
-- cart_value_cents/item_count, not anything about the person. Snapshot semantics, not
-- set-once: refreshed via COALESCE on every upsert (lib/checkout-funnel.ts), same as
-- cart_value_cents/item_count, so a customer who changes their date after picking one gets
-- the newer value. Forward-only -- existing rows stay NULL, by design (see noise-machine's
-- Site Traffic abandoned-session list for why this was added).
ALTER TABLE disco_checkout_funnel_sessions ADD COLUMN IF NOT EXISTS selected_order_date DATE;
ALTER TABLE disco_checkout_funnel_sessions ADD COLUMN IF NOT EXISTS selected_order_time TEXT; -- raw 'HH:MM', matching the client's own selTime string

-- Added 2026-12-13 (Peter): who and what each row is, so the Conversion Funnel can be cut by device
-- and 1P/3P, exclude the team's own traffic, and say why a checkout was refused. Forward-only, like
-- selected_order_date above: rows from before this stay NULL / false, by design. Still no PII --
-- internal_reason names the RULE that matched (team_browser, team_account, super_admin, automated),
-- never the account. One ALTER, so a cold start takes the table lock once, not seven times.
--   device: 'mobile' | 'tablet' | 'desktop', from the User-Agent header (GA4's own categories).
--   route: '1P' (the restaurant's /order/ link) | '3P' (a marketplace page) -- lib/attribution.ts's
--     sourceForCheckoutPage, the rule orders are already attributed with. Latest value wins.
--   is_internal: sticky -- once a row is marked it stays marked (lib/checkout-funnel.ts).
--   last_refusal_code / last_refusal_at / refusal_count: every time checkout refuses this session
--     (closed date, below minimum, card declined...), the code of the latest refusal and how many.
ALTER TABLE disco_checkout_funnel_sessions
  ADD COLUMN IF NOT EXISTS device TEXT,
  ADD COLUMN IF NOT EXISTS route TEXT,
  ADD COLUMN IF NOT EXISTS is_internal BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS internal_reason TEXT,
  ADD COLUMN IF NOT EXISTS last_refusal_code TEXT,
  ADD COLUMN IF NOT EXISTS last_refusal_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refusal_count INTEGER NOT NULL DEFAULT 0;

-- Added 2026-12-17 (Peter): the menu each session is ordering from, so a refused date can be read
-- against the right menu's schedule (Almost Home Navesink's cart was on the Dec 24 Holiday menu with
-- a Dec 19 date). The cart's menu once there is a cart, else the menu the date was picked on; latest
-- value wins. Forward-only like the columns above.
ALTER TABLE disco_checkout_funnel_sessions ADD COLUMN IF NOT EXISTS menu_reference TEXT;
