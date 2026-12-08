-- 013_disco_contact_submissions.sql
-- Peter, 2026-12-08: every /contact form submission and footer newsletter signup.
-- It is the backup record of each lead (Slack #website-leads and the concierge@ email
-- are the notifications; this row survives either failing) and the rate limiter's
-- storage (lib/contact/submissions.ts counts recent rows per ip_hash and per email).
--
-- ip_hash is sha256 of the client IP with a fixed salt, never the IP itself.
-- slack_ok / email_ok record whether each notification went out.

CREATE TABLE IF NOT EXISTS disco_contact_submissions (
  id              BIGSERIAL PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('contact', 'newsletter')),
  source          TEXT NOT NULL,
  first_name      TEXT,
  last_name       TEXT,
  email           TEXT NOT NULL,
  zip             TEXT,
  restaurant_name TEXT,
  message         TEXT,
  attachment_url  TEXT,
  attachment_name TEXT,
  ip_hash         TEXT,
  user_agent      TEXT,
  slack_ok        BOOLEAN,
  email_ok        BOOLEAN,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS disco_contact_submissions_ip_idx ON disco_contact_submissions (ip_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS disco_contact_submissions_email_idx ON disco_contact_submissions (lower(email), created_at DESC);
