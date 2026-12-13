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
