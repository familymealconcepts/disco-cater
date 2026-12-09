// The menu the ORDER EDIT dialog offers, for a Disco-native restaurant.
//
// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// The edit dialog built its menu from FamilyMeal — /api/fm-menu then
// /api/fm-packages — for every restaurant, including the 759 that have
// converted. The customer ordering page, by contrast, builds a native
// restaurant's menu from Neon (see app/(customer)/restaurants/[slug]/shared.tsx).
// Two surfaces, two sources, and after conversion Disco owns the menu — so the
// dialog was showing a snapshot FamilyMeal stopped being authoritative for.
//
// It surfaced as missing OPTIONAL modifier groups. On order #900000272 at
// DeCheco's Pizzeria - Hudson, "gluten-free build your own" offers two groups in
// Neon — "byo- sauce" (Required, 2 options) and "gf byo - toppings" (Optional,
// 29 options) — while FamilyMeal returns only the sauce group for that item at
// that location. Nothing in the dialog filtered optional groups out; it was
// faithfully rendering everything its source gave it, and its source was wrong.
//
// This returns the SAME shape the FM path produced (MenuSection[] with
// extraItemsGroups on each package) so the dialog renders it unchanged, and it
// reads the same tables as the customer page so the two can no longer disagree.
import { sql, withDiscoTables, runDiscoMenuMigrations, runMigrations } from '../db'
import { thirdPartyShiftFor } from '../scheduling/cutoffs'
import { buildNativeScheduleOption, type NativeScheduleConfig } from '../scheduling/native-schedule'
import { menuRowToScheduleExtras, type DeliverySettings } from '../menu-settings'

export interface NativeAddOn { reference: string; name: string; price: number; visible: boolean; position: number }
export interface NativeExtraItemsGroup {
  reference: string; name: string
  externalName?: string; subExternalName?: string
  minSelectedItems: number; maxSelectedItems: number
  visible: boolean; enabled: boolean
  addOns: NativeAddOn[]
}
export interface NativePackage {
  reference: string; name: string; description: string | null; price: number
  serves: string | null; allowedSpecialInstructions: boolean
  minQuantity?: number
  /** Already a full URL — native item images are re-hosted in Vercel Blob at
   *  import, so there is no FM image reference to resolve. */
  imageUrl?: string
  extraItemsGroups: NativeExtraItemsGroup[]
}
/** The disco_menus columns the schedule is built from. */
type ScheduleColumns = {
  schedule_config: NativeScheduleConfig | null
  availability_mode: string | null
  start_date: string | null
  end_date: string | null
  lead_time_hours: number | null
  rolling_availability_days: number | null
  max_orders_per_day: number | null
  daily_cutoff_time: string | null
  hard_cutoff_date: string | null
  hard_cutoff_time: string | null
  skipped_days: { fromDate: string; toDate: string }[] | null
}

export interface NativeCategory { reference: string; name: string; description: string | null; mealPackages: NativePackage[] }
/**
 * The menu's availability, in the SAME shape lib/scheduling/cutoffs consumes and
 * the customer ordering page already uses (shared.tsx builds it identically).
 *
 * Carried here so the order-edit RESCHEDULE dialog can offer the times the
 * restaurant actually accepts. It previously generated its own 30-minute
 * 07:00-21:00 grid from a hardcoded constant, which both omitted real slots
 * (the engine's interval is 15 minutes) and offered times outside the menu's
 * own pickup window.
 */
export interface NativeMenuSchedule {
  scheduleType: 'SAME_DAY' | 'CUSTOM'
  repeatWeekDays: { days: string; fromPickUpTime: string; toPickUpTime: string }[]
  startDate?: string
  endDate?: string
  prepTime?: number
  rollingAvailability?: number
  cutOff?: string
  cutOffDate?: string
  skippedDays?: { fromDate: string; toDate: string }[]
  timezone?: string | null
  /** "Shift third-party delivery times by 30 minutes" — see FmScheduleLike. */
  thirdPartyShiftMinutes?: number
}
export interface NativeMenuSection { menu: { reference: string; name: string; position: number; scheduleOption?: NativeMenuSchedule }; categories: NativeCategory[] }

/**
 * Menus → categories → items → modifier groups for a native restaurant.
 *
 * Mirrors the customer page's filters exactly, because the whole point is that
 * staff see what the customer sees: only visible menus and items (sections are always visible), only
 * ENABLED group attachments, and only groups and modifiers that are both
 * non-archived and visible.
 *
 * Returns null when the restaurant is not Disco-native, so the caller can fall
 * through to FamilyMeal for the ~3,400 restaurants that have not converted.
 */
export async function loadNativeEditMenu(restaurantRef: string): Promise<NativeMenuSection[] | null> {
  if (!restaurantRef) return null

  const nativeRows = (await sql`
    SELECT is_disco_native FROM disco_restaurant_cache
    WHERE restaurant_reference = ${restaurantRef} LIMIT 1
  `.catch(() => [])) as { is_disco_native: boolean | null }[]
  if (!nativeRows[0]?.is_disco_native) return null

  // withDiscoTables: names the additive hard_cutoff_time column — migrate and
  // retry on a cold lambda rather than return an empty menu.
  const menus = (await withDiscoTables(() => sql`
    SELECT reference, name, position,
           schedule_config, availability_mode,
           to_char(start_date, 'YYYY-MM-DD') AS start_date,
           to_char(end_date, 'YYYY-MM-DD') AS end_date,
           lead_time_hours, rolling_availability_days, max_orders_per_day,
           to_char(daily_cutoff_time, 'HH24:MI') AS daily_cutoff_time,
           to_char(hard_cutoff_date, 'YYYY-MM-DD') AS hard_cutoff_date,
           to_char(hard_cutoff_time, 'HH24:MI') AS hard_cutoff_time,
           skipped_days, delivery_settings
    FROM disco_menus
    WHERE restaurant_reference = ${restaurantRef}::uuid AND visible = true AND archived = false
    ORDER BY position, name
  `, runDiscoMenuMigrations).catch(() => [])) as (ScheduleColumns & { reference: string; name: string; position: number | null; delivery_settings?: DeliverySettings | null })[]
  if (!menus.length) return []

  // The RESTAURANT's clock. Lead times and cutoffs are counted on the kitchen's
  // clock, not the browser's — read the same way isNativeDateTimeValid reads it,
  // including the deliberately missing ::uuid (disco_restaurant_cache
  // .restaurant_reference is TEXT; casting throws).
  const tzRows = (await sql`
    SELECT timezone FROM disco_restaurant_cache WHERE restaurant_reference = ${restaurantRef} LIMIT 1
  `.catch(() => [])) as { timezone: string | null }[]
  const timezone = tzRows[0]?.timezone ?? null
  // The restaurant's "Shift third-party delivery times" box (this function only
  // runs for Disco-native restaurants — checked above). Same helper as checkout.
  const shiftRows = (await withDiscoTables(() => sql`
    SELECT COALESCE(shift_third_party_delivery_times, false) AS flag
    FROM disco_restaurant_overrides WHERE restaurant_reference = ${restaurantRef} LIMIT 1
  `, runMigrations).catch(() => [])) as { flag: boolean }[]
  const shiftFlag = shiftRows[0]?.flag === true

  const cats = (await sql`
    SELECT reference, name, description, menu_reference FROM disco_menu_categories
    WHERE restaurant_reference = ${restaurantRef}::uuid
    ORDER BY position, name
  `.catch(() => [])) as { reference: string; name: string; description: string | null; menu_reference: string | null }[]

  const items = (await sql`
    SELECT reference, category_reference, name, description, price, serves,
           min_quantity, allow_special_instructions, image_url
    FROM disco_menu_items
    WHERE restaurant_reference = ${restaurantRef}::uuid AND visible = true
    ORDER BY position, name
  `.catch(() => [])) as {
    reference: string; category_reference: string | null; name: string; description: string | null
    price: string | number; serves: string | null; min_quantity: number | null; allow_special_instructions: boolean
    image_url: string | null
  }[]

  // ── MODIFIER GROUPS ───────────────────────────────────────────────────────
  // The same three-table walk the customer page performs. No filter on
  // min_selected: a group with min 0 is OPTIONAL, not absent, and dropping it is
  // the defect this module exists to fix.
  const groupsByItem = new Map<string, NativeExtraItemsGroup[]>()
  try {
    const attach = (await sql`
      SELECT ig.item_reference, ig.position,
             g.reference, g.name, g.external_name, g.sub_external_name, g.min_selected, g.max_selected
      FROM disco_item_groups ig
      JOIN disco_menu_items mi ON mi.reference = ig.item_reference AND mi.restaurant_reference = ${restaurantRef}::uuid
      JOIN disco_modifier_groups g ON g.reference = ig.group_reference AND g.archived = false AND g.visible = true
      WHERE ig.enabled = true
      ORDER BY ig.position, g.name
    `) as { item_reference: string; position: number; reference: string; name: string; external_name: string | null; sub_external_name: string | null; min_selected: number; max_selected: number }[]

    const groupRefs = [...new Set(attach.map(a => a.reference))]
    const members = groupRefs.length ? (await sql`
      SELECT gm.group_reference, gm.position, m.reference, m.name, m.price
      FROM disco_modifier_group_members gm
      JOIN disco_modifiers m ON m.reference = gm.modifier_reference AND m.archived = false AND m.visible = true
      WHERE gm.group_reference = ANY(${groupRefs})
      ORDER BY gm.position, m.name
    `) as { group_reference: string; position: number; reference: string; name: string; price: string | number }[] : []

    const addOnsByGroup = new Map<string, NativeAddOn[]>()
    members.forEach((m, i) => {
      const l = addOnsByGroup.get(m.group_reference) ?? []
      l.push({ reference: m.reference, name: m.name, price: Number(m.price) || 0, visible: true, position: i })
      addOnsByGroup.set(m.group_reference, l)
    })
    for (const a of attach) {
      const l = groupsByItem.get(a.item_reference) ?? []
      l.push({
        reference: a.reference, name: a.name,
        externalName: a.external_name || undefined, subExternalName: a.sub_external_name || undefined,
        minSelectedItems: a.min_selected, maxSelectedItems: a.max_selected,
        visible: true, enabled: true,
        addOns: addOnsByGroup.get(a.reference) ?? [],
      })
      groupsByItem.set(a.item_reference, l)
    }
  } catch (e) {
    // A modifier failure must not cost the operator the whole menu — they can
    // still add plain items. Loud, because a silently modifier-less menu is the
    // exact shape of the bug this replaced.
    console.error('[native-edit-menu] modifier groups failed to load; menu returned without them:', e instanceof Error ? e.message : e)
  }

  const primary = menus[0]
  return menus.map(m => ({
    menu: {
      reference: m.reference, name: m.name, position: m.position ?? 0,
      scheduleOption: {
        ...buildNativeScheduleOption(m.schedule_config, m.availability_mode, m.start_date, m.end_date),
        ...menuRowToScheduleExtras(m),
        ...(Array.isArray(m.skipped_days) && m.skipped_days.length ? { skippedDays: m.skipped_days } : {}),
        timezone,
        ...(() => {
          const shift = thirdPartyShiftFor({ flag: shiftFlag, isDiscoNative: true, deliveryMethod: m.delivery_settings?.method })
          return shift ? { thirdPartyShiftMinutes: shift } : {}
        })(),
      } as NativeMenuSchedule,
    },
    categories: cats
      // A category whose menu_reference is NULL predates the multi-menu model
      // and belongs to the primary menu — the same fallback the customer page
      // applies, so staff and customer group items identically.
      .filter(c => c.menu_reference === m.reference || (c.menu_reference == null && m.reference === primary.reference))
      .map(c => ({
        reference: c.reference,
        name: c.name,
        description: c.description,
        mealPackages: items
          .filter(it => it.category_reference === c.reference)
          .map(it => ({
            reference: it.reference,
            name: it.name,
            description: it.description,
            price: Number(it.price) || 0,
            serves: it.serves,
            allowedSpecialInstructions: it.allow_special_instructions === true,
            minQuantity: it.min_quantity ?? undefined,
            imageUrl: it.image_url || undefined,
            extraItemsGroups: groupsByItem.get(it.reference) ?? [],
          })),
      })),
  }))
}
