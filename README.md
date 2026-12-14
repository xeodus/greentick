# GreenTick · Liquidity On-Call

GreenTick investigates material Solana liquidity withdrawals and tells launch operators whether their watched pools still meet coverage policy. CoinGecko identifies withdrawals and trades. Finalized Solana evidence verifies the withdrawal and establishes what remained in watched vaults through the five-minute decision cutoff.

| Historical replay | CoinGecko removal | GreenTick verdict |
| --- | ---: | --- |
| IRENE | $38,593.23 | Open an incident. Both watched pools failed reserves. |
| PUMP | $1,075,742.14 | No page. A different watched pool met reserves and traded within the window. |

## Try the demo

Use Node.js 24 or later. The CLI has no package dependencies. The following command runs both real historical replays, then demonstrates insufficient evidence and recovery with labeled synthetic fixtures. It uses an isolated temporary SQLite database and requires no credentials.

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

The live command scans the first CoinGecko removal page for the fixed IRENE PumpSwap trigger and investigates at most three eligible withdrawals per cycle. It checks the preceding 15 minutes and waits for the five-minute decision cutoff and finalized chain head. Without `--once`, it repeats after 60 seconds. Use one foreground monitor per state file and stop it with Ctrl-C. `--json` emits one JSON object per result or status.

Queued investigations survive restart. An inconclusive investigation retries until it leaves the 15-minute scan window, after which the CLI reports that it expired. GreenTick reports partial event scans and keeps prior incidents when evidence is missing or history is incomplete. A quiet scan describes the bounded window and configured trigger. The live monitor handles initial withdrawal decisions. Recovery is demonstrated with labeled synthetic evidence.

## How CoinGecko API is used

Liquidity events provide the signature, block time and USD materiality. Trades within the absolute cutoff window establish recent activity when vault balances pass the reserve policy. A bounded query without a qualifying trade is treated as insufficient proof. [Liquidity events](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address) · [Trades within time range](https://docs.coingecko.com/reference/pool-trades-contract-address-range)

Data provided by [CoinGecko](https://www.coingecko.com/) through its [GeckoTerminal on-chain data](https://www.geckoterminal.com/).

## How Solana is used

GreenTick verifies successful finalized transactions, the expected pool instruction and decreases in both withdrawal vaults. It reconstructs reserves at the cutoff using a bounded read of each watched vault's finalized signature history. An observation must account for intervening writes. The CLI links the resulting evidence to Solscan. [Transaction metadata](https://solana.com/docs/rpc/http/gettransaction) · [Vault signature history](https://solana.com/docs/rpc/http/getsignaturesforaddress)

Policy decisions are read-only, deterministic and recorded with their evidence in SQLite. Live, historical and synthetic results have independent incident state. Coverage applies to the configured pools and measures observed reserves and trading activity. It provides no guarantee of fills or executable depth.

[Decision policy](gate-1-policy.md) · [Evidence and provider reproduction](gate-1-evidence.md)

## Demo video and screenshots

[Download the narrated demo](assets/greentick-demo.mp4)

| IRENE historical incident | PUMP historical no-page decision | Synthetic unavailable evidence |
| --- | --- | --- |
| ![IRENE CLI opens an incident](assets/irene.png) | ![PUMP CLI records coverage without paging](assets/pump.png) | ![The CLI returns unknown and preserves the open incident](assets/unknown.png) |

## Operator pilot

`docker compose up --build` serves the credential-free historical console at http://127.0.0.1:3000. The browser can open the IRENE incident and inspect its finalized transaction evidence alongside the PUMP no-page result. Demo mode uses an isolated in-memory database.

For live mode, start a private conversation with a dedicated Telegram bot created through BotFather. After sending `/start`, use `node --env-file=.env telegram-setup.ts` with its local token to read the private chat ID. Configure its token and your private chat ID in your local ignored `.env`, along with `GREENTICK_MODE=live`, `COINGECKO_API_KEY`, and a new `GREENTICK_CONSOLE_PASSWORD` of at least 16 characters. The console login name is `operator`. Use one running instance per database and bot. A private chat can use `/status`, `/watchlist`, `/incidents` and `/recent`. Acknowledgement records operator review and leaves resolution to the evidence engine.

The default deployment binds the published port to loopback. Telegram alerts link to transaction evidence. For a remote console link, terminate HTTPS at a trusted proxy and set `GREENTICK_CONSOLE_URL` to its HTTPS origin. SQLite state lives on the Compose named volume. Stop the service before copying its database for an offline backup, use SQLite's backup API for a running database, and verify restores against an isolated volume.

The pilot checks IRENE by default. To rehearse a second configuration, use `node watch.ts --config PATH --once --state PATH` with an isolated database. The first pool is the PumpSwap trigger, followed by supported PumpSwap or Meteora DAMM v2 reserve pools on Solana. Confirm the actual mint, ownership, and both vault identities against finalized evidence for a known removal before enabling another watchlist. PUMP remains a historical comparison.

Live discovery reads up to three pages per cycle, overlaps 15 minutes, and investigates at most three withdrawals per cycle. Incomplete scans and detected gaps appear in the watchlist view. A known incident stays open when further evidence is inconclusive. Telegram delivery is durable, and an ambiguous send can repeat with the same incident ID. Recovery checks run behind queued withdrawals and require fresh qualifying evidence. The browser displays both stored policy reasons and the latest monitoring health.

Run the release checks with `npm ci`, `npm run test:release`, and `npm run test:browser` after building the frontend and installing Playwright Chromium. Use `GREENTICK_BROWSER` for an existing compatible browser executable. The release at `1984c9a` remains the hackathon fallback until the expanded Telegram workflow has been demonstrated with the private operator chat.

For an end-to-end delivery rehearsal, stop any other consumer of the dedicated bot, set `TELEGRAM_TEST_CHAT_ID` in the ignored environment, and run `node --env-file=.env scripts/rehearse-telegram.mjs`. The script sends a labeled synthetic incident to that chat using its own SQLite file. Tap **Acknowledge**, then rerun with `--check-ack` to verify that the incident remains open and acknowledgement is recorded.
