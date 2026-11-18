-- Community tables for the Qoder Sites function backend.
-- Postgres subset: no CHECK/trigger/custom function; lat/lng kept as text because
-- numeric/double precision is outside the supported column types.

CREATE TABLE app.users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL
);

CREATE TABLE app.otp_codes (
  email text PRIMARY KEY,
  code_hash text NOT NULL,
  expires timestamptz NOT NULL,
  attempts integer NOT NULL,
  last_sent timestamptz NOT NULL,
  sent_day text NOT NULL,
  sent_count integer NOT NULL
);

CREATE TABLE app.user_sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL,
  expires timestamptz NOT NULL
);

CREATE TABLE app.admin_sessions (
  token_hash text PRIMARY KEY,
  expires timestamptz NOT NULL
);

CREATE TABLE app.submissions (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  campus_id text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL,
  category text NOT NULL,
  region text NOT NULL,
  address text,
  lat text,
  lng text,
  coord_system text,
  location_note text,
  hours_note text,
  price integer NOT NULL,
  description text,
  status text NOT NULL,
  duplicate_of text,
  duplicate_reason text,
  review_note text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE app.photos (
  id text PRIMARY KEY,
  submission_id text,
  user_id text NOT NULL,
  path text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE app.ledger (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  delta integer NOT NULL,
  reason text NOT NULL,
  ref text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (user_id, reason, ref)
);

CREATE TABLE app.campaigns (
  id text PRIMARY KEY,
  title text NOT NULL,
  subtitle text,
  image text,
  cta_label text NOT NULL,
  link_type text NOT NULL,
  link_url text NOT NULL,
  campus_id text,
  starts_at text NOT NULL,
  ends_at text NOT NULL,
  priority integer NOT NULL,
  enabled boolean NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE app.community_vendors (
  id text PRIMARY KEY,
  submission_id text NOT NULL UNIQUE,
  campus_id text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL,
  category text NOT NULL,
  region text NOT NULL,
  price integer NOT NULL,
  description text,
  image text,
  address text,
  lat text,
  lng text,
  coord_system text,
  location_note text,
  hours_note text,
  active boolean NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE app.audit_log (
  id text PRIMARY KEY,
  actor text NOT NULL,
  action text NOT NULL,
  target text,
  detail text,
  created_at timestamptz NOT NULL
);

CREATE INDEX submissions_campus_status_idx ON app.submissions (campus_id, status);
CREATE INDEX photos_submission_idx ON app.photos (submission_id);
CREATE INDEX ledger_user_idx ON app.ledger (user_id);
CREATE INDEX audit_created_idx ON app.audit_log (created_at);
