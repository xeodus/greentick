BEGIN;
CREATE TABLE IF NOT EXISTS gt_sessions (
 sid text PRIMARY KEY, expires timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 binding uuid UNIQUE, chat text UNIQUE, CHECK ((binding IS NULL)=(chat IS NULL))
);
CREATE TABLE IF NOT EXISTS gt_pairs (
 sid text PRIMARY KEY REFERENCES gt_sessions ON DELETE CASCADE,
 token text UNIQUE NOT NULL, expires timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
 chat text, code text, attempts int NOT NULL DEFAULT 0
);
-- Each run owns exactly one synthetic incident and at most one delivery.
CREATE TABLE IF NOT EXISTS gt_runs (
 id uuid PRIMARY KEY, binding uuid NOT NULL REFERENCES gt_sessions(binding) ON DELETE CASCADE,
 request uuid NOT NULL, UNIQUE(binding,request), created timestamptz NOT NULL DEFAULT clock_timestamp(),
 incident text UNIQUE NOT NULL, state jsonb NOT NULL, evidence jsonb NOT NULL,
 ack timestamptz, delivery text NOT NULL DEFAULT 'pending'
 CHECK(delivery IN ('pending','sending','accepted','retryable_failure','permanent_failure','uncertain','cancelled')),
 attempts int NOT NULL DEFAULT 0, due timestamptz NOT NULL DEFAULT now(), message bigint,
 edited boolean NOT NULL DEFAULT false, CHECK(ack IS NULL OR message IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS gt_recent ON gt_runs(binding,created DESC);
CREATE TABLE IF NOT EXISTS gt_updates (id bigint PRIMARY KEY, fingerprint text NOT NULL, received timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS gt_usage (key text PRIMARY KEY, hits int NOT NULL, expires timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS gt_control (singleton boolean PRIMARY KEY CHECK(singleton),enabled boolean NOT NULL);
INSERT INTO gt_control VALUES (true,false) ON CONFLICT DO NOTHING;
COMMIT;
