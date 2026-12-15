# GreenTick judge release

[Open the signed-out historical dashboard](https://greentick-wine.vercel.app). The public release contains static evidence only. The hosted dashboard does not connect to Telegram. The private operator bot is a separate system.

## Reproduce

Use Node 24.4+ with npm. Install dependencies and Playwright Chromium or point GREENTICK_BROWSER at a compatible executable. The browser and database suites require loopback access. No API credentials are required.

```sh
npm ci
npx playwright install chromium
npm run test:release
npm run test:integration
npm run test:browser
npm run test:postgres
npm run test:public
node checks/hosted.mjs
node checks/static.mjs --hosted
```

The Postgres and public suites create disposable local databases with random passwords and simulate Telegram updates. The last two commands use public HTTPS. The test harness does not exercise Neon transport or Vercel Functions.

## Rehearsal safety check

Before adding a dedicated bot, deploy the isolated project with GT_INTERACTIVE=0 and GT_OUTBOUND=0. Keep gt_control disabled. Run `node checks/disabled.mjs` against the rehearsal URL. Each endpoint must return the application’s paused response with no session cookie. A provider error or missing function fails this check. Keep TypeScript relative import rewriting enabled so compiled functions load the emitted JavaScript modules.

## Historical rollback

Run `npm run build:public` with VITE_DEMO_UI unset, then `node scripts/stage-history.mjs`. Inspect the printed staging directory. It contains only static files and routing headers. Deploy that directory to the historical project after authorization. Never upload a working tree containing local credentials. Recheck asset hashes and signed-out browser behaviour.

The first signed-out deployment is `dpl_HsesFEVM8dHvrXNBtvYSx1PQLfnx` on the greentick project. Keep its deployment and the original CLI revision 1984c9a. Do not replace it with the interactive candidate until every release check passes.

## Interactive candidate

Use a separate Vercel project and a dedicated Neon database for rehearsal. Keep production credentials out of previews. Restrict access to consenting testers during rehearsal. Use one canonical HTTPS origin without a trailing slash. The browser must retain its original session when returning from Telegram.

1. Have the owner create an independent demo bot through BotFather. Keep the token in secret configuration. Never enter a chat ID. Configure only the GT variables in the public section of the example environment and an independent CRON_SECRET. Generate separate random secrets with at least 32 bytes of entropy for the session key, webhook header and cron. Use URL-safe characters.
2. Apply `npm run migrate` with GT_MIGRATION_URL set for this database only. Use a separate restricted runtime role with schema usage and select, insert, update and delete privileges on demo tables. Grant only select on gt_control. Use its pooled connection URL for GT_DATABASE_URL. Keep the migration credential off Vercel.
3. Set VITE_DEMO_UI=1 at build time. Set GT_INTERACTIVE=1 and leave GT_OUTBOUND=0. Deploy the candidate using the repository configuration. Verify the canonical host, routes and packaged fixtures. The database starts disabled. Enable the test database with `UPDATE gt_control SET enabled=true;` under the migration role.
4. After approval, run `node scripts/setup-demo.mjs --register-production` from a secure production setup environment with VERCEL_ENV=production and the dedicated bot settings. Set GT_OUTBOUND=1 and redeploy for the controlled rehearsal. Confirm webhook identity and menu. Check that previews still reject all calls.
5. From a fresh browser choose Try an alert in Telegram, connect, press Start, enter the six digits in that browser, then run the investigation. Compare references, acknowledge, check the original message and dashboard, run recovery, disconnect and reconnect. Verify independent real accounts, cross-links, stale callbacks, revoked deliveries, cold starts, restarts, failure responses and rollback. Record callback, phone and browser times separately.
6. The pairing link lasts five minutes with five confirmation attempts. Sessions last 24 hours. Disconnect removes the session and associated runs. Daily cleanup removes expired sessions, challenges, counters and old update IDs. An uncertain send stays blocked. Check delivery counts and pending message edits using aggregate database queries only. Never log raw updates, codes or chat IDs.

## Stop interactive access

First disable the shared database switch, then quarantine unsent work with the following statements in one admin transaction. A send already accepted by Telegram cannot be recalled.

```sql
BEGIN;
SELECT pg_advisory_xact_lock(4135175);
UPDATE gt_control SET enabled=false;
UPDATE gt_runs SET delivery='cancelled' WHERE delivery IN ('pending','retryable_failure');
UPDATE gt_runs SET delivery='uncertain' WHERE delivery='sending';
COMMIT;
```

Disable both runtime switches, remove the dedicated webhook with owner authorization, retire old interactive deployments and invalidate their database credentials before any reactivation. Preserve private polling. Recheck the historical URL from a signed-out device. Use a fresh database or revoke previous sessions and pairing links before re-enabling. No interactive public release until two independent real accounts pass and rollback has been rehearsed.

### Restricted phone test

The deployed API requires GT_INVITATION (a random production-only secret of at least 32 characters) and GT_REHEARSAL_UNTIL (a finite Unix time in milliseconds). Set a 24-hour deadline. Use a private local HTML form that posts the invite field to /api/demo/enter on the canonical HTTPS origin. Keep the file outside the project and remove it after the test. Never put the invitation in a URL or logs. The form sets a secure browser access cookie and redirects to /demo. The visitor session and Telegram code are still required. Unconnected chats can only initiate pairing using a valid challenge. The access check also expires on the server. Rotate the invitation for a new rehearsal.

After deployment verify an anonymous 403, an invited 200, and a 403 for an invalid webhook header. The paused-state check applies only when the API switch is off. The production adapter intentionally fails closed without a valid invitation. Public self-service requires a separately reviewed change after independent verification.

If Vercel holds the production secrets, use a controlled, one-time production build command `npm run build:public && node scripts/preflight.mjs` for the isolated project. This checks the Telegram bot identity, existing webhook destination, database permissions and synthetic lifecycle without sending messages. Only after approval and route verification, append `&& node scripts/setup-demo.mjs --register-production` once for registration. Restore the normal build command afterward. Never set a webhook during a preview build.
