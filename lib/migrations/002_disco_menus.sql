-- 002_disco_menus.sql
-- Disco-native menu items + categories (Neon Postgres). Lets Disco own a
-- restaurant's menu without an FM round-trip. Idempotent (IF NOT EXISTS), so it
-- is safe to run on every boot / re-run.

CREATE TABLE IF NOT EXISTS disco_menu_categories (
  id SERIAL PRIMARY KEY,
  reference UUID DEFAULT gen_random_uuid() UNIQUE NOT NULL,
  restaurant_reference UUID NOT NULL,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  position INTEGER DEFAULT 0,
  -- No visible column: sections are always visible (Peter, 2026-12-09; dropped by 014).
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS disco_menu_items (
  id SERIAL PRIMARY KEY,
  reference UUID DEFAULT gen_random_uuid() UNIQUE NOT NULL,
  restaurant_reference UUID NOT NULL,
  category_reference UUID REFERENCES disco_menu_categories(reference),
  name VARCHAR(255) NOT NULL,
  description TEXT,
  price NUMERIC(10,2) DEFAULT 0,
  serves VARCHAR(100),
  visible BOOLEAN DEFAULT true,
  position INTEGER DEFAULT 0,
  image_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_disco_menu_items_restaurant ON disco_menu_items(restaurant_reference);
CREATE INDEX IF NOT EXISTS idx_disco_menu_categories_restaurant ON disco_menu_categories(restaurant_reference);

-- Item fields (Stage 8): free-text display price, minimum order quantity, allow
-- special instructions, and dietary flags. Additive with safe defaults.
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS display_price VARCHAR(120);
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS min_quantity INTEGER;
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS allow_special_instructions BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS vegetarian BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS contains_nuts BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS gluten_free BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS vegan BOOLEAN NOT NULL DEFAULT false;
-- Dairy free. Disco-only: FamilyMeal's dietary set is vegetarian/vegan/glutenFree/
-- containsNuts and has no dairy field at all, so nothing maps in from FM and the
-- importer never sets this. Same false default as the other four, which means
-- unticked, NOT "contains dairy" (see DietaryBadges.tsx on why that matters).
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS dairy_free BOOLEAN NOT NULL DEFAULT false;

-- Superseded below (menu_reference section) — a restaurant can have multiple
-- menus that legitimately share a category name (e.g. "Appetizers" in both a
-- Lunch menu and a Dinner menu), so this can no longer be restaurant-global.
-- See menu-category-uniqueness-constraint-followup.md.

-- ── Disco-native MENU records (FM-parity rebuild) ────────────────────────────
-- A restaurant has many menus; each menu owns ordered categories which own
-- ordered items. Mirrors FM's Menu → ItemCategory → MealPackage model, but Disco
-- is source of truth for Disco-native restaurants. FM is reference only.
--   type              ← FM MenuType (GENERAL_CATERING, OFFICE_CATERING,
--                       HOLIDAY_CATERING, MEAL_PREP, PRIVATE_CHEF,
--                       NATIONWIDE_SHIPPING, MERCH, POP_UP)
--   url               ← FM per-menu slug (^[a-z0-9-]+$, unique per restaurant)
--   availability_mode ← 'ALWAYS' | 'CUSTOM' (Custom unlocks start_date/end_date)
--   schedule_config   ← pickup window JSON: { scheduleType: 'SAME_DAY'|'CUSTOM',
--                       days: ['MONDAY',…], sameWindow: {from,to},
--                       perDay: { MONDAY:{from,to}, … } }. FM has NO separate
--                       delivery window — delivery reuses the pickup window.
CREATE TABLE IF NOT EXISTS disco_menus (
  reference UUID DEFAULT gen_random_uuid() UNIQUE NOT NULL,
  id SERIAL PRIMARY KEY,
  restaurant_reference UUID NOT NULL,
  name VARCHAR(255) NOT NULL,
  url VARCHAR(120),
  type VARCHAR(40) NOT NULL DEFAULT 'GENERAL_CATERING',
  description TEXT,
  image_url TEXT,
  visible BOOLEAN NOT NULL DEFAULT true,
  archived BOOLEAN NOT NULL DEFAULT false,
  position INTEGER NOT NULL DEFAULT 0,
  availability_mode VARCHAR(10) NOT NULL DEFAULT 'ALWAYS',
  start_date DATE,
  end_date DATE,
  schedule_config JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_disco_menus_restaurant ON disco_menus(restaurant_reference);
CREATE UNIQUE INDEX IF NOT EXISTS uq_disco_menus_rest_url ON disco_menus(restaurant_reference, url);

-- Link categories to a specific menu (FM ItemCategory is menu-scoped). Nullable +
-- additive so existing restaurant-scoped Disco-native categories keep working; the
-- new menu-scoped editor populates it. Drop the old restaurant-wide unique index
-- so the same category name can exist in different menus.
ALTER TABLE disco_menu_categories ADD COLUMN IF NOT EXISTS menu_reference UUID;
CREATE INDEX IF NOT EXISTS idx_disco_menu_categories_menu ON disco_menu_categories(menu_reference);
DROP INDEX IF EXISTS uq_disco_menu_categories_rest_name;
CREATE UNIQUE INDEX IF NOT EXISTS uq_disco_menu_categories_menu_name ON disco_menu_categories(menu_reference, name) WHERE menu_reference IS NOT NULL;
-- Item enable/disable + ordering already exist (visible, position); category too.

-- ── Modifiers (FM addOn) ──────────────────────────────────────────────────────
-- A single selectable option with a name + price. Reused across many modifier
-- groups. Disco-native equivalent of FM's /api/addOns. Restaurant-scoped.
CREATE TABLE IF NOT EXISTS disco_modifiers (
  id SERIAL PRIMARY KEY,
  reference UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  restaurant_reference UUID NOT NULL,
  name VARCHAR(255) NOT NULL,
  price NUMERIC(10,2) NOT NULL DEFAULT 0,
  archived BOOLEAN NOT NULL DEFAULT false,
  visible BOOLEAN NOT NULL DEFAULT true,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_disco_modifiers_restaurant ON disco_modifiers(restaurant_reference);

-- ── Modifier groups (FM extraItemsGroup) ─────────────────────────────────────
-- A container of modifiers with selection rules. `external_name`/`sub_external_name`
-- are customer-facing labels; required iff min_selected > 0. Reused across items.
CREATE TABLE IF NOT EXISTS disco_modifier_groups (
  id SERIAL PRIMARY KEY,
  reference UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  restaurant_reference UUID NOT NULL,
  name VARCHAR(255) NOT NULL,
  external_name VARCHAR(255),
  sub_external_name VARCHAR(255),
  min_selected INTEGER NOT NULL DEFAULT 0,
  max_selected INTEGER NOT NULL DEFAULT 1,
  archived BOOLEAN NOT NULL DEFAULT false,
  visible BOOLEAN NOT NULL DEFAULT true,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_disco_modifier_groups_restaurant ON disco_modifier_groups(restaurant_reference);

-- Group ↔ modifier membership (ordered, many-to-many).
CREATE TABLE IF NOT EXISTS disco_modifier_group_members (
  id SERIAL PRIMARY KEY,
  group_reference UUID NOT NULL,
  modifier_reference UUID NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  UNIQUE(group_reference, modifier_reference)
);
CREATE INDEX IF NOT EXISTS idx_disco_mg_members_group ON disco_modifier_group_members(group_reference);

-- Item ↔ group attachment (ordered, with a per-item enable/disable toggle).
CREATE TABLE IF NOT EXISTS disco_item_groups (
  id SERIAL PRIMARY KEY,
  item_reference UUID NOT NULL,
  group_reference UUID NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  position INTEGER NOT NULL DEFAULT 0,
  UNIQUE(item_reference, group_reference)
);
CREATE INDEX IF NOT EXISTS idx_disco_item_groups_item ON disco_item_groups(item_reference);

-- ── Menu money/timing settings (Stage 5) ─────────────────────────────────────
-- Per-menu settings consumed by the native pricer (service charge, tips) + the
-- availability engine (lead time, cutoffs, rolling window) + the order gate
-- (order minimums, max orders/day) + the fulfillment types offered. All additive
-- with safe defaults so existing native menus keep working.
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS offers_pickup BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS offers_delivery BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS service_charge_pct NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS service_charge_name VARCHAR(120);
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS tip_default_type VARCHAR(12) NOT NULL DEFAULT 'PERCENTAGE'; -- PERCENTAGE | CUSTOM | NONE
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS tip_default_value NUMERIC(10,2) NOT NULL DEFAULT 15;
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS pickup_order_minimum NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS delivery_order_minimum NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS max_orders_per_day INTEGER; -- NULL = no limit
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS lead_time_hours INTEGER NOT NULL DEFAULT 24;
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS rolling_availability_days INTEGER NOT NULL DEFAULT 90;
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS daily_cutoff_time TIME; -- NULL = none
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS hard_cutoff_date DATE; -- NULL = none
-- Optional TIME on the hard cutoff, in the RESTAURANT's local time
-- (disco_restaurant_cache.timezone). NULL = date-only: ordering closes at the end
-- of hard_cutoff_date, exactly as before this column existed. Set: ordering closes
-- at hard_cutoff_date + hard_cutoff_time local (inclusive of that minute's :00).
-- See isHardCutoffPassed in lib/scheduling/cutoffs.ts.
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS hard_cutoff_time TIME;

-- Per-menu "Include Utensils" toggle (small extra). When on, the customer ordering
-- page offers an optional utensils checkbox that writes "Include utensils" to the note.
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS include_utensils BOOLEAN NOT NULL DEFAULT false;

-- Delivery settings (Stage 6). JSONB:
--   { method: 'OWN_DELIVERY'|'THIRD_PARTY',
--     own: { primary:{radiusMiles,feeType:'FIXED'|'PERCENT',feeValue},
--            secondary?:{radiusMiles,feeType,feeValue} },
--     thirdPartySubsidyPct: 0-15 }
-- OWN_DELIVERY: restaurant delivers + keeps its configurable distance-based fee.
-- THIRD_PARTY: Disco dispatches a courier. The TOTAL fee is a fixed platform rule
-- (15% of subtotal capped at $85) that Disco always collects to pay the courier;
-- thirdPartySubsidyPct (0-15) shifts that fee from the customer to the restaurant
-- (customer pays fee×(15-subsidy)/15, restaurant covers the rest off its payout).
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS delivery_settings JSONB;

-- Skipped / blackout days (Stage 7). Per-menu closures — JSONB array of
--   { name, fromDate 'yyyy-mm-dd', toDate 'yyyy-mm-dd' }.
ALTER TABLE disco_menus ADD COLUMN IF NOT EXISTS skipped_days JSONB;

-- Restaurant-wide Closed Days (Stage 7) — holidays + one-off closures that apply
-- across all of a restaurant's menus (distinct from per-menu skipped days).
CREATE TABLE IF NOT EXISTS disco_restaurant_closed_days (
  id SERIAL PRIMARY KEY,
  reference UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  restaurant_reference UUID NOT NULL,
  name VARCHAR(255),
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_disco_closed_days_restaurant ON disco_restaurant_closed_days(restaurant_reference);
-- Holiday name when this row was created by toggling a "Closed Holiday" (e.g.
-- 'Thanksgiving Day'); NULL for a one-off custom date. Toggling a holiday inserts
-- one row per year's pre-computed date and toggling it off deletes them by name.
ALTER TABLE disco_restaurant_closed_days ADD COLUMN IF NOT EXISTS holiday VARCHAR(120);
CREATE INDEX IF NOT EXISTS idx_disco_closed_days_holiday ON disco_restaurant_closed_days(restaurant_reference, holiday);

-- Max Inventory Per Day (per-item daily unit cap). NULL = unlimited — the
-- default, and existing behavior is completely unaffected until a restaurant
-- sets a real number. Mirrors the max_orders_per_day NULL-means-unlimited
-- convention above, but per menu ITEM rather than per restaurant/day.
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS max_inventory_per_day INTEGER;

-- Tracks units already committed against a capped item for a given order date.
-- A row only ever exists for an item that HAS a cap set (see
-- decrementMenuItemInventory in lib/order/native-inventory.ts) — an uncapped
-- item is never written here at all. Keyed by the order's delivery/pickup date,
-- not the placement date, so the cap resets per calendar day of service.
CREATE TABLE IF NOT EXISTS disco_menu_item_daily_inventory (
  menu_item_reference UUID NOT NULL,
  order_date DATE NOT NULL,
  ordered_qty INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (menu_item_reference, order_date)
);

-- "Show remaining count to customers" (Peter, 2026-11-06). Only meaningful with a
-- max_inventory_per_day: ON shows the red "Only X left for this date" on the
-- ordering page, OFF hides the count while the cap is enforced exactly as before
-- (sold out at 0, quantity limited). Default OFF.
--
-- ONE-TIME BACKFILL WITHOUT A DO BLOCK (this file is split on semicolons): the
-- column is added with no default, so only rows that existed before this
-- migration are NULL. The Speakeatery's capped items (a964a352-...) keep showing
-- the count; every other row, Benchmark Breads included, starts OFF. The UPDATE
-- touches only NULLs, so a re-run never undoes a restaurant's later choice, and
-- the column is NOT NULL DEFAULT false from then on.
ALTER TABLE disco_menu_items ADD COLUMN IF NOT EXISTS show_remaining_count BOOLEAN;
UPDATE disco_menu_items
   SET show_remaining_count = (restaurant_reference = 'a964a352-2e98-440e-8cd3-8af7a72ab39b'::uuid AND max_inventory_per_day IS NOT NULL)
 WHERE show_remaining_count IS NULL;
ALTER TABLE disco_menu_items ALTER COLUMN show_remaining_count SET DEFAULT false;
ALTER TABLE disco_menu_items ALTER COLUMN show_remaining_count SET NOT NULL;
