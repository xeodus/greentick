# Historical withdrawal backtest

Reproduce the frozen evaluation offline with Node.js 24 or later.

```sh
node backtest/run.mjs --rows-file backtest/events.jsonl
```

The command prints the same report as [results.json](results.json). The per-event [JSONL](events.jsonl) is empty because no withdrawal made the frozen cohort. Every scored event would run through `replay.ts` and the existing decision engine in a separate temporary SQLite file. The replay process receives provider responses and the watchlist identities, with the independent assessment held in the runner.

## Outcome

The search used four pool-catalog calls and two liquidity-event calls. Both event responses exhausted their cursors. No rows were returned by the server filter, so there were no local exclusions or duplicates in either trigger feed. Within the allowed catalog page, MOODENG and GOAT had no eligible PumpSwap/WSOL pool.

| Token | Frozen trigger | Event pages | Material candidates |
| --- | --- | ---: | ---: |
| FARTCOIN | `AmmpSnW5xVeKHTAU9fMjyKEMPgrzmUj3ah5vgvHhAB5J` | 1 | 0 |
| PNUT | `5tgmVrJuuTL7gB9rBZukxRSAgEr2rJkd8yhRciYq1qrt` | 1 | 0 |
| MOODENG | No matching pool on the sampled page | 0 | 0 |
| GOAT | No matching pool on the sampled page | 0 | 0 |

The three-withdrawal reconstruction gate was blocked at discovery. There were **zero attempted reconstructions, zero confirmed breaches, zero confirmed covered cases, and zero indeterminate event labels**. No headline score is available. Pool and provider scope are recorded in the [frozen protocol](protocol.md), [catalog](pool-catalog.json), [watchlists](watchlists.json), and [event pages](discovery.json). CoinGecko supplied the cohort, so a future score would measure decisions on detected withdrawals. Live detection recall and time to alert are outside this evaluation.

The tests exercise the measurement path separately with labeled synthetic provider captures. They verify restart deduplication, cutoff handling, missing evidence, and an independently proven breach that GreenTick leaves unknown because its first history page is incomplete.

## Evidence intake for a future cohort

`capture.mjs` saves catalog and event captures once using `COINGECKO_API_KEY` from the environment. `collect.mjs --configs DIR` inspects only the first three sampled candidates and records their source evidence and independent assessments before replay. Supply one validated watchlist config named `SYMBOL.json` per token with confirmed pool and vault identities. A run with `--expand` can fetch the remainder only after the reconstruction gate passes. The collector accepts an HTTPS archive endpoint via `GREENTICK_RPC_URL`. All reads are bounded and serial. The saved v1 captures remain fixed.

The immediate next step is to freeze a **new** cohort that starts with a bounded withdrawal index spanning active supported pools, then establish CoinGecko materiality and match finalized Solana records before labeling three consecutive qualifying withdrawals. Keep the empty v1 result as evidence of the sampling limitation.

Source contracts [CoinGecko liquidity events](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address), [CoinGecko trade windows](https://docs.coingecko.com/reference/pool-trades-contract-address-range), [Solana finalized transactions](https://solana.com/docs/rpc/http/gettransaction), [Solana vault history](https://solana.com/docs/rpc/http/getsignaturesforaddress), [PumpSwap instruction definitions](https://github.com/pump-fun/pump-public-docs/blob/main/idl/pump_amm.json).
