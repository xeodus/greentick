-- Dedicated demo database only. Stop before retiring credentials or removing the webhook.
BEGIN;
SET LOCAL lock_timeout='15s';
SELECT pg_advisory_xact_lock(4135175);
UPDATE gt_control SET enabled=false;
UPDATE gt_runs SET delivery='cancelled' WHERE delivery IN ('pending','retryable_failure');
UPDATE gt_runs SET delivery='uncertain' WHERE delivery='sending';
COMMIT;

-- Expect exactly one row with enabled=false and outstanding=0.
SELECT enabled, (SELECT count(*) FROM gt_runs
  WHERE delivery IN ('pending','retryable_failure','sending')) AS outstanding
FROM gt_control WHERE singleton;
