-- 012_disco_merchant_agreements.sql
-- Peter, 2026-12-07: the become-a-partner flow records what each new merchant accepted —
-- the Merchant Order Form (with the rates shown), the Terms and the Privacy Policy — so it
-- can be produced later for a specific restaurant. Before this, the Terms checkbox only
-- enabled the Continue button and nothing was stored.
--
-- APPEND-ONLY. One row per document accepted per restaurant. Never updated or deleted:
-- a later version is a new row. Future onboardings only; nothing is backfilled.
--
--   document          'merchant_order_form' | 'terms' | 'privacy'
--   document_version  order form: MERCHANT_ORDER_FORM_VERSION; terms/privacy: the page's label
--   commit_sha        the deployed commit — the terms/privacy text is that commit's page
--   content_text      order form only: the exact text shown, rates filled in
--   content_sha256    hash of content_text
--   rates             order form only: the rates shown, as structured data
--   configured_rates  the restaurant's lead-gen settings at the moment of acceptance
--   joined_marketplace the merchant's marketplace choice in the same onboarding
--   accepted_at       server time of the acceptance (the record)
--   client_accepted_at when the box was ticked, by the merchant's browser clock

CREATE TABLE IF NOT EXISTS disco_merchant_agreements (
  id                  BIGSERIAL PRIMARY KEY,
  restaurant_reference TEXT NOT NULL CHECK (btrim(restaurant_reference) <> ''),
  document            TEXT NOT NULL CHECK (document IN ('merchant_order_form', 'terms', 'privacy')),
  document_version    TEXT NOT NULL,
  commit_sha          TEXT,
  content_text        TEXT,
  content_sha256      TEXT,
  rates               JSONB,
  configured_rates    JSONB,
  joined_marketplace  BOOLEAN,
  accepted_by_email   TEXT NOT NULL,
  accepted_by_name    TEXT,
  accepted_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  client_accepted_at  TIMESTAMPTZ,
  ip                  TEXT,
  user_agent          TEXT,
  source              TEXT NOT NULL DEFAULT 'become-a-partner',
  UNIQUE (restaurant_reference, document, document_version, accepted_by_email)
);

CREATE INDEX IF NOT EXISTS disco_merchant_agreements_ref_idx
  ON disco_merchant_agreements (restaurant_reference, accepted_at DESC)
