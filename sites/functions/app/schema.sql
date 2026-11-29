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