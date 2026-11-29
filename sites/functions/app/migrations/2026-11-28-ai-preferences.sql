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
