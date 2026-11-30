-- Qoder Sites managed database (app schema). Restricted PostgreSQL subset:
-- no CHECK, triggers, custom functions, or numeric/varchar modifiers.
-- Concurrency relies on the primary/unique keys below plus conditional updates.

CREATE TABLE app.rooms (
  code text PRIMARY KEY,
  phase text NOT NULL,
  round integer NOT NULL,
  revision integer NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  filters jsonb NOT NULL,
  deck jsonb NOT NULL,
  result jsonb,
  catalog jsonb NOT NULL,
  creation_key text NOT NULL UNIQUE,
  theme jsonb
);

CREATE TABLE app.seats (
  room text NOT NULL,
  seat integer NOT NULL,
  occupant_hash text,
  name text NOT NULL DEFAULT '',
  replay_ready boolean NOT NULL DEFAULT false,
  PRIMARY KEY (room, seat),
  UNIQUE (room, occupant_hash)
);

CREATE TABLE app.choices (
  room text NOT NULL,
  round integer NOT NULL,
  seat integer NOT NULL,
  restaurant text NOT NULL,
  vote boolean NOT NULL,
  PRIMARY KEY (room, round, seat, restaurant)
);

CREATE INDEX rooms_expires_idx ON app.rooms (expires_at);
CREATE INDEX seats_room_idx ON app.seats (room);
CREATE INDEX choices_room_round_idx ON app.choices (room, round);

CREATE TABLE app.ai_usage_daily (
  subject_hash text NOT NULL,
  usage_date text NOT NULL,
  used integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (subject_hash, usage_date)
);

CREATE TABLE app.ai_parse_requests (
  subject_hash text NOT NULL,
  request_id text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (subject_hash, request_id)
);

CREATE INDEX ai_parse_requests_expires_at_idx ON app.ai_parse_requests (expires_at);

-- Community base tables (also shipped as migrations/2026-11-18-community.sql for
-- databases created before the feed port).
CREATE TABLE app.users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  nickname text,
  muted_until timestamptz,
  banned boolean,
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

-- Community feed (also shipped as migrations/2026-11-30-community-feed.sql).
CREATE TABLE app.community_posts (
  id text PRIMARY KEY,
  author_user_id text NOT NULL,
  merchant_id text,
  campus_id text NOT NULL,
  vendor_id text,
  type text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  review_status text NOT NULL DEFAULT 'pending',
  risk_level text NOT NULL DEFAULT 'none',
  risk_flags jsonb NOT NULL,
  review_note text,
  suggestion_status text,
  merchant_reply text,
  merchant_reply_at timestamptz,
  hidden_by_report boolean NOT NULL DEFAULT false,
  want_count integer NOT NULL DEFAULT 0,
  helpful_count integer NOT NULL DEFAULT 0,
  comment_count integer NOT NULL DEFAULT 0,
  report_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  published_at timestamptz,
  expires_at timestamptz
);

CREATE TABLE app.post_offers (
  post_id text PRIMARY KEY,
  deal_title text NOT NULL,
  price integer NOT NULL,
  original_price integer,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  quota_per_day integer,
  usage text NOT NULL
);

CREATE TABLE app.post_media (
  id text PRIMARY KEY,
  post_id text NOT NULL,
  url text NOT NULL,
  sort integer NOT NULL DEFAULT 0,
  photo_id text,
  UNIQUE (photo_id)
);

CREATE TABLE app.comments (
  id text PRIMARY KEY,
  post_id text NOT NULL,
  author_user_id text NOT NULL,
  kind text NOT NULL DEFAULT 'comment',
  body text NOT NULL,
  status text NOT NULL DEFAULT 'published',
  suggestion_status text,
  merchant_reply text,
  merchant_reply_at timestamptz,
  hidden_by_report boolean NOT NULL DEFAULT false,
  helpful_count integer NOT NULL DEFAULT 0,
  report_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE app.reactions (
  user_id text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  kind text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, target_type, target_id, kind)
);

CREATE TABLE app.merchant_accounts (
  id text PRIMARY KEY,
  vendor_id text NOT NULL UNIQUE,
  campus_id text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  owner_user_id text NOT NULL,
  created_at timestamptz NOT NULL,
  verified_at timestamptz
);

CREATE TABLE app.reports (
  id text PRIMARY KEY,
  reporter_user_id text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  reason text NOT NULL,
  detail text,
  priority text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  resolution_note text,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz
);

CREATE TABLE app.moderation_actions (
  id bigint PRIMARY KEY,
  target_type text NOT NULL,
  target_id text NOT NULL,
  action text NOT NULL,
  reason_code text NOT NULL,
  note text,
  actor text NOT NULL,
  appealable boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL
);

CREATE TABLE app.appeals (
  id text PRIMARY KEY,
  action_id bigint NOT NULL,
  user_id text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  outcome_note text,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  UNIQUE (action_id, user_id)
);

CREATE TABLE app.community_follows (
  user_id text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, target_type, target_id)
);

CREATE TABLE app.user_penalties (
  id bigint PRIMARY KEY,
  user_id text NOT NULL,
  action text NOT NULL,
  until timestamptz NOT NULL,
  reason text,
  actor text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE INDEX idx_community_posts_feed ON app.community_posts (campus_id, status, published_at);
CREATE INDEX idx_community_posts_author ON app.community_posts (author_user_id);
CREATE INDEX idx_community_posts_status ON app.community_posts (status, created_at);
CREATE INDEX idx_community_comments_post ON app.comments (post_id, created_at);
CREATE INDEX idx_community_reports_target ON app.reports (target_type, target_id);
CREATE INDEX idx_community_reports_status ON app.reports (status, priority);
CREATE INDEX idx_community_reactions_target ON app.reactions (target_type, target_id, kind);
CREATE INDEX idx_community_posts_merchant ON app.community_posts (merchant_id, status);
CREATE INDEX idx_community_user_penalties ON app.user_penalties (user_id, created_at);