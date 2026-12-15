# GreenTick · Liquidity On-Call

GreenTick investigates material Solana liquidity withdrawals and tells launch operators whether their watched pools still meet coverage policy. CoinGecko identifies withdrawals and trades. Finalized Solana evidence verifies the withdrawal and establishes what remained in watched vaults through the five-minute decision cutoff.

| Historical replay | CoinGecko removal | GreenTick verdict |
| --- | ---: | --- |
| IRENE | $38,593.23 | Open an incident. Both watched pools failed reserves. |
| PUMP | $1,075,742.14 | No page. A different watched pool met reserves and traded within the window. |

[Open GreenTick](https://greentick-rehearsal.vercel.app/) · [Watch the 1:39 demo](https://youtu.be/o3G0dJUMpMc) · [Replay-only fallback](https://greentick-wine.vercel.app/)

The landscape stays still on arrival. Scroll to reveal the evidence, or use **See the evidence** to jump there. **Pause motion** in the footer stops the film grain. Reduced motion disables the grain and scroll effects.

Select **Open dashboard** to compare two historical withdrawals. Choose **Inspect IRENE** to see why an incident opened, then **Inspect PUMP** to see which pool kept coverage. **Watchlists** shows the policy and pool addresses. No login or wallet is required.

### Try a Telegram alert

1. Select **Try Telegram demo** on the homepage or **Telegram demo** in the dashboard. Choose **Connect Telegram**. Open the bot and press **Start**.
2. Enter the six-digit code in the original browser within five minutes. Keep the code private.
3. Select **Run demo investigation**. Check that the incident ID matches the alert in your private chat.
4. Tap **Acknowledge** in Telegram. Return to the browser to see the review recorded while the incident remains open.
5. Select **Run synthetic recovery** to close it. **Disconnect** revokes access to this session’s incidents.

The alert is real. The investigation uses saved synthetic evidence. This demo does not monitor live markets. Sessions expire after 24 hours. The private operator bot is separate. See the [release runbook](RELEASE.md).

## Try the dashboard

With Node.js 24.4+ and npm, run the following from a clean checkout. Open http://127.0.0.1:3000 and compare the two decisions. Expand PUMP to inspect the qualifying pool, then review the IRENE incident and its source transactions. No credentials, wallet or Telegram account are needed.

```sh
npm ci
npm run build
npm start
```

For the redesigned site, run `npm run build:interactive` followed by `npm run preview:local`. Open the loopback URL it prints. This local preview shows historical reports with Telegram unavailable. Run `npm run test:public` to exercise pairing, alerts and recovery against a disposable database and simulated Telegram.

For a standalone historical site, run `npm run build:public`. Serve `public-dist` with the routes in `vercel.json`. Historical pages use saved evidence and never scan live markets.

## Try the demo

Use Node.js 24.4 or later. The CLI has no package dependencies. The following command runs both real historical replays, then demonstrates insufficient evidence and recovery with labeled synthetic fixtures. It uses an isolated temporary SQLite database and requires no credentials.

```sh
node demo.mjs
node --test
```

Replay either historical case directly. Add `--json` for structured output and `--state PATH` to select a different SQLite database.

```sh
node replay.ts
node replay.ts --case pump
```

## Run and verify

Set `COINGECKO_API_KEY` in your environment. To use Node's local environment file support, copy `.env.example` to `.env` and fill in the key locally. The local file is ignored. Omit `--env-file=.env` if the key is already exported.

```sh
node --env-file=.env watch.ts --watchlist irene --once
node --env-file=.env watch.ts --watchlist irene
```

The live command scans up to three CoinGecko removal pages for the fixed IRENE PumpSwap trigger and investigates at most three eligible withdrawals per cycle. It checks the preceding 15 minutes and waits for the five-minute decision cutoff and finalized chain head. Without `--once`, it repeats after 60 seconds. Use one foreground monitor per state file and stop it with Ctrl-C. `--json` emits one JSON object per result or status.

Queued investigations survive restart. An inconclusive investigation retries until it leaves the 15-minute scan window, after which the CLI reports that it expired. GreenTick reports partial event scans and keeps prior incidents when evidence is missing or history is incomplete. A quiet scan describes the bounded window and configured trigger. The live monitor handles initial withdrawal decisions. Recovery is demonstrated with labeled synthetic evidence.

## How CoinGecko API is used

Liquidity events provide the signature, block time and USD materiality. Trades within the absolute cutoff window establish recent activity when vault balances pass the reserve policy. A bounded query without a qualifying trade is treated as insufficient proof. [Liquidity events](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address) · [Trades within time range](https://docs.coingecko.com/reference/pool-trades-contract-address-range)

Data provided by [CoinGecko](https://www.coingecko.com/) through its [GeckoTerminal on-chain data](https://www.geckoterminal.com/).

## How Solana is used

GreenTick verifies successful finalized transactions, the expected pool instruction and decreases in both withdrawal vaults. It reconstructs reserves at the cutoff using a bounded read of each watched vault's finalized signature history. An observation must account for intervening writes. The CLI links the resulting evidence to Solscan. [Transaction metadata](https://solana.com/docs/rpc/http/gettransaction) · [Vault signature history](https://solana.com/docs/rpc/http/getsignaturesforaddress)

Policy decisions are read-only, deterministic and recorded with their evidence in SQLite. Live, historical and synthetic results have independent incident state. Coverage applies to the configured pools and measures observed reserves and trading activity. It provides no guarantee of fills or executable depth.

[Decision policy](gate-1-policy.md) · [Evidence and provider reproduction](gate-1-evidence.md)

## Hackathon work since December 1

This release includes the Solana investigation and evidence path, reproducible historical controls, the operator console, a bounded monitor, a hosted historical dashboard and an optional synthetic Telegram workflow. In a separate six-hour IRENE pilot, 356 complete scans observed no eligible new withdrawal. This gives no live verdict latency or detection recall estimate. Recovery evidence is synthetic. The two historical controls were selected examples.

## Demo video and screenshots

The [99-second video](https://youtu.be/o3G0dJUMpMc) shows the earlier interface and a simulated chat walkthrough. The screenshots below show the redesigned public interface. The local operator console retains its original layout.

![Quiet Horizon landing page](assets/horizon.jpg)
![Historical decisions](assets/overview.png)
![PUMP alternate coverage](assets/alternate.png)
![IRENE incident evidence](assets/incident.png)

## Operator pilot

`docker compose up --build` serves the credential-free historical console at http://127.0.0.1:3000. The browser can open the IRENE incident and inspect its finalized transaction evidence alongside the PUMP no-page result. Demo mode uses an isolated in-memory database.

For live mode, start a private conversation with a dedicated Telegram bot created through BotFather. After sending `/start`, use `node --env-file=.env telegram-setup.ts` with its local token to read the private chat ID. Configure its token and your private chat ID in your local ignored `.env`, along with `GREENTICK_MODE=live`, `COINGECKO_API_KEY`, and a new `GREENTICK_CONSOLE_PASSWORD` of at least 16 characters. The console login name is `operator`. Use one running instance per database and bot. Run `node --env-file=.env telegram-setup.ts --menu` to register and verify the command menu for `TELEGRAM_ALLOWED_CHAT_ID`. Use **Menu** or type `/` to find `/help`, `/status`, `/incidents`, `/recent`, `/watchlist` and `/start`. Telegram stores the menu. Replies and button feedback require an active consumer. Acknowledgement records operator review and leaves resolution to the evidence engine.

The default deployment binds the published port to loopback. Telegram alerts link to transaction evidence. For a remote console link, terminate HTTPS at a trusted proxy and set `GREENTICK_CONSOLE_URL` to its HTTPS origin. SQLite state lives on the Compose named volume. Stop the service before copying its database for an offline backup, use SQLite's backup API for a running database, and verify restores against an isolated volume.

The pilot checks IRENE by default. To rehearse a second configuration, use `node watch.ts --config PATH --once --state PATH` with an isolated database. The first pool is the PumpSwap trigger, followed by supported PumpSwap or Meteora DAMM v2 reserve pools on Solana. Confirm the actual mint, ownership, and both vault identities against finalized evidence for a known removal before enabling another watchlist. PUMP remains a historical comparison.

Live discovery reads up to three pages per cycle, overlaps 15 minutes, and investigates at most three withdrawals per cycle. Incomplete scans and detected gaps appear in the watchlist view. A known incident stays open when further evidence is inconclusive. Telegram delivery is durable, and an ambiguous send can repeat with the same incident ID. Recovery checks run behind queued withdrawals and require fresh qualifying evidence. The browser displays both stored policy reasons and the latest monitoring health.

Run the release checks with `npm ci`, `npm run test:release`, and `npm run test:browser` after building the frontend and installing Playwright Chromium. Use `GREENTICK_BROWSER` for an existing compatible browser executable. The original CLI is preserved at `1984c9a`. The hosted historical dashboard is the current fallback for the self-service Telegram demo.

### Continuous private commands

Use one Telegram consumer for the dedicated bot. Stop any earlier live service or rehearsal before switching. From the candidate directory set `BOT_ENV` to the absolute path of your ignored environment file with `TELEGRAM_BOT_TOKEN` and `TELEGRAM_ALLOWED_CHAT_ID`. The bot uses the built-in IRENE watchlist and its own persistent Docker volume.

```sh
docker compose --env-file "$BOT_ENV" -f compose.bot.yaml up -d --build --wait bot
docker compose --env-file "$BOT_ENV" -f compose.bot.yaml ps
docker compose --env-file "$BOT_ENV" -f compose.bot.yaml logs --tail 20 bot
```

The bot answers private commands, sends queued notifications and records acknowledgements. Its health check requires recent successful Telegram polling. Docker restarts the process on exit unless explicitly stopped. During network interruptions the process retries. If unhealthy, check connectivity, token validity and competing consumers. Keep Docker running and the host awake.

The optional `monitor` profile uses the same watchlist and SQLite volume. It runs the authenticated console and scanner while the bot owns Telegram. Set a future UTC deadline, console password and CoinGecko key for an authorized scan window. The standalone bot continues when the monitor exits. Use `/status` to check scan freshness. A fresh volume starts with empty history. The separate pilot and synthetic rehearsals keep their own databases.

```sh
docker compose --env-file "$BOT_ENV" -f compose.bot.yaml --profile monitor up -d --build --no-deps monitor
```

For a private rehearsal, first stop the monitor if running and use `docker compose --env-file "$BOT_ENV" -f compose.bot.yaml stop bot`. After the rehearsal, restore the bot with the first command above. Keep the named volume for restart continuity.

### Private Telegram rehearsal

Use the dedicated private bot after the pilot exits and its report is saved. Set `TELEGRAM_TEST_CHAT_ID` for the authorized operator. Build with `npm run build`. Each new run needs a fresh private directory. Run these commands from the project root. Keep the directory for subsequent checks.

```sh
root="$PWD"
run_dir="$(mktemp -d)"
cd "$run_dir" || exit 1
node --env-file="$root/.env" "$root/scripts/rehearse-telegram.mjs" --interactive
GREENTICK_MODE=rehearsal PORT=57317 node --env-file="$root/.env.pilot" "$root/service.ts"
```

The interactive command sends one synthetic alert and listens for up to five minutes. Try `/help`, then tap **Acknowledge** on the newest alert. Check that the spinner clears and the alert displays **Acknowledged**. The CLI reports the time from callback handling to Telegram’s response. It exits after processing the acknowledgement. Use `--check-ack` in the same directory for a one-time check if the listener timed out.

The next command starts the read-only rehearsal console. Open `http://127.0.0.1:57317` as `operator` with the configured console password. Only the CLI contacts Telegram.

Confirm the incident is open and acknowledged in the console after refresh. Restart the console from the same directory and verify the timestamp persists. Then run `node "$root/scripts/rehearse-telegram.mjs" --recover` to apply local synthetic recovery evidence. Refresh the incident to verify resolution and the original acknowledgement. Keep this directory private.

## Historical backtest

Run `node backtest/run.mjs --rows-file backtest/events.jsonl` to reproduce the frozen historical backtest without credentials. The initial bounded cohort returned zero eligible candidates, so it produced no performance score. IRENE and PUMP remain regression cases. [Protocol, report, and source captures](backtest/README.md)

Run `node backtest/cohort-v2/cutoff-proof/integrated.mjs` for the [three-event cutoff check](backtest/cohort-v2/cutoff-proof/README.md). It reconstructs independent labels and checks actual provider replay against the same finalized evidence, offline with temporary state. These cases were used to develop the fix and cannot estimate general performance.

The [next three consecutive withdrawals](backtest/cohort-v2/holdout/REPORT.md) were evaluated separately with the monitor frozen. Reproduce the saved comparison with `node backtest/cohort-v2/holdout/check.mjs`. One breach opened an incident, one covered case avoided an alert and one case remains unresolved.

[Withdrawals 7–9 and BROK follow-up](backtest/cohort-v2/next/REPORT.md) document the frozen v2 check and the subsequent v2.1 correction. The original holdout and the new evaluation replay their own frozen code in temporary directories.

## Bounded local operator pilot

The live pilot and the demo use different Compose projects, volumes and loopback ports. The live override uses the dedicated private bot in `.env` and the local `.env.pilot` file containing `GREENTICK_CONSOLE_PASSWORD`, `GREENTICK_PORT` and an absolute UTC `GREENTICK_STOP_AT`. Keep these files private. The browser user is `operator`. Leave Docker running and the host awake. A machine that sleeps cannot continuously monitor. Avoid running another bot consumer, including the rehearsal, during the pilot.

The service stops after its deadline and allows up to three restarts on failure. The named volume retains scans, decisions, incidents and delivery state. The scan and decision diagnostics retain 30 days. Scan latency measures discovery. Decision lag measures seconds after the five-minute cutoff. Neither measures Telegram receipt time. Review the summary during or after the pilot with the following command, which starts a separate read-only database client.

```sh
docker compose --env-file .env --env-file .env.pilot -p greentick-live -f compose.yaml -f compose.pilot.yaml run --rm --no-deps greentick node pilot-summary.ts
```

To stop the pilot early without deleting its data, use `docker stop -t 45 greentick-live-greentick-1`. The default demo remains separate. To start a new authorized interval, set a future deadline in the private pilot file and use the same Compose options with `up -d --build --wait` in place of the summary command.
