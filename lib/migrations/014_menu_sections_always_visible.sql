-- 014_menu_sections_always_visible.sql
-- Peter, 2026-12-09: menu sections (disco_menu_categories) are always visible. Only
-- menus and menu items can be hidden, so a section stores no hidden state at all.
--
-- Apply AFTER the code that stops reading/writing disco_menu_categories.visible is
-- deployed (the deployed code would otherwise still name the column).
--
-- Before this ran, 186 sections were hidden: 179 created hidden by the 2026-11-10 menu
-- cleanup and 7 copied by the Black Bear BBQ (Copy) location clone on 2026-11-22. Every
-- one held only hidden items, so no customer page changes. Their references are kept
-- in disco_admin_audit (action menu_sections_always_visible).

ALTER TABLE disco_menu_categories DROP COLUMN IF EXISTS visible;
