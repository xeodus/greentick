# GreenTick judge release

[Open the signed-out historical dashboard](https://greentick-wine.vercel.app). The [interactive demo](https://greentick-rehearsal.vercel.app/) also supports optional synthetic alerts in a visitor’s own Telegram chat. The private operator bot is a separate system.

## Reproduce

Use Node 24.4+ with npm. Install dependencies and Playwright Chromium or point GREENTICK_BROWSER at a compatible executable. The browser and database suites require loopback access and OpenSSL for a disposable HTTPS certificate. No API credentials are required.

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

## Redesign release

The public tests end with a static build. Rebuild with `npm run build:interactive` before reviewing the interactive artifact. Verify that the deployed build has VITE_DEMO_UI=1. Confirm the canonical host, production-only environment, correct public access mode and absent rehearsal secrets. A preview alias cannot exercise the real API. Keep the existing bot, database, session keys and origin unchanged when updating an already public site.

Use separate infrastructure for rehearsal. Run the next sections on the rehearsal project only. Keep the submitted site frozen until the owner approves the tested revision. Check the previous deployment and rollback eligibility before promotion. After promotion check both historical routes, both Telegram entry points, one consenting device and disconnect. Revert the deployment if evidence, privacy or delivery regresses. Never run the audience reset procedure for a visual update to an existing public deployment.

## Rehearsal safety check

Before adding a dedicated bot, deploy the isolated project with GT_INTERACTIVE=0 and GT_OUTBOUND=0. Keep gt_control disabled. Set GT_TEST_ORIGIN to the new isolated project URL matching https://greentick-rc-<name>.vercel.app and run `node checks/disabled.mjs`. Never target the submitted project. Each endpoint must return the application’s paused response with no session cookie. A provider error or missing function fails this check. Keep TypeScript relative import rewriting enabled so compiled functions load the emitted JavaScript modules.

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

Run [judge/pause.sql](judge/pause.sql) as the administrator of the dedicated demo database. This is the exact transaction exercised by the disposable Postgres suite. It waits for active sends, blocks new work and quarantines ambiguous deliveries. Confirm one result row with enabled false and zero outstanding. If the transaction times out, treat the pause as unverified and retry after investigating active work. An accepted message cannot be recalled. Never grant control writes to the application role.

Before disabling runtime switches, check /api/demo/status in the previously invited browser. Expect HTTP 503 and the paused message. An anonymous invitation rejection alone cannot verify the database switch.

Disable both runtime switches, remove the dedicated webhook with owner authorization, retire old interactive deployments and invalidate their database credentials before any reactivation. Preserve private polling. Recheck the historical URL from a signed-out device. Use a fresh database or revoke previous sessions and pairing links before re-enabling. No interactive public release until two independent real accounts pass and rollback has been rehearsed.

### Restricted phone test

The restricted API requires GT_INVITATION (a random production-only secret of at least 32 characters) and GT_REHEARSAL_UNTIL (a finite Unix time in milliseconds). Set a 24-hour deadline. Use a private local HTML form that posts the invite field to /api/demo/enter on the canonical HTTPS origin. Keep the file outside the project and remove it after the test. Never put the invitation in a URL or logs. The form sets a secure browser access cookie and redirects to /demo. The visitor session and Telegram code are still required. Unconnected chats can only initiate pairing using a valid challenge. The access check also expires on the server. Rotate the invitation for a new rehearsal.

After deployment verify an anonymous 403, an invited 200, and a 403 for an invalid webhook header. The paused-state check applies only when the API switch is off. Restricted mode is the default. Removing an invitation without explicitly changing modes keeps visitors out.

If Vercel holds the production secrets, use a controlled, one-time production build command `npm run build:public && node scripts/preflight.mjs` for the isolated project. This checks the Telegram bot identity, existing webhook destination, database permissions and synthetic lifecycle without sending messages. Only after approval and route verification, append `&& node scripts/setup-demo.mjs --register-production` once for registration. Restore the normal build command afterward. Never set a webhook during a preview build.


### Public candidate and release checks

Use GT_ACCESS_MODE=restricted for invitation-only rehearsals. A production deployment can accept fresh visitors only with GT_ACCESS_MODE=public, GT_INTERACTIVE=1 and the database enabled. Public mode requires GT_INVITATION, GT_GUEST_HASH and GT_REHEARSAL_UNTIL to be absent or empty. Mixed settings and unknown modes pause access. GT_OUTBOUND=1 enables Telegram. Preserve the canonical origin, webhook secret, session cookies, pairing challenge and usage limits. Never put server settings in VITE variables.

Before switching audiences, keep the historical deployment available and save redacted rehearsal results. Use a clean demo database or revoke rehearsal sessions and challenges under the rollback procedure. Confirm old deployments cannot send. Keep a single webhook destination for the dedicated bot. Run preflight on the intended origin and confirm the configured bot destination before enabling sends. Do not promote an invitation-only deployment as public onboarding.

1. In the restricted rehearsal, open each other's incident URLs in the original browsers. Expect a denial in both directions. Save results before disconnect, which deletes the session and its runs. Reconnect and verify the old link still fails.
2. Rehearse the pause procedure above. Check pending, retryable and sending counts are zero, verify disabled endpoints and load both historical decisions. Keep outbound paused until revalidated.
3. After approval for public access, verify the exact candidate from a fresh browser on an independent network with the developer machine offline. Check pairing, matching alert, callback feedback, message edit, browser update and separate recovery. Record timing and revision. Fall back immediately if isolation or delivery fails.
4. Match the published source, README, screenshots, video and submission answers to the selected deployment. Check a clean anonymous clone and review secrets before publication.

### Evidence on 15 December 2026

The restricted rehearsal on d8e2f31 had two successful starts 250 ms apart. Both browsers read distinct incidents before either webhook and both recoveries succeeded. The owner later disconnected, paired again and reopened the same link. The hosted read changed from HTTP 200 to 404 at 11:38 UTC. Reciprocal cross-user denials remain simulated. For this synthetic demo the release decision accepted that earlier two-person rehearsal plus two-way automated isolation checks. The disposable Postgres and simulated Telegram checks cover two-way browser denial, reconnect, independent recovery and a paused dashboard. The public entry test also restarts the application process between request batches and uses identical message numbers in separate simulated chats.

On Emerald, the hosted pause returned 503 on status, session and webhook routes. A fresh invitation-only phone test after restoration recorded a single delivery attempt, acknowledgement, message edit and synthetic resolution. Before switching audiences the demo was paused again and prior sessions and challenges expired. Two fresh signed-out Brave sessions at 390 and 1440 pixels loaded the public dashboard, opened different Telegram pairing links up to handoff, and disconnected. Those browser checks stop before real messaging.
