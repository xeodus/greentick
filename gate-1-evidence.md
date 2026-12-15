# Liquidity On-Call evidence

**Gate 1 evidence status: PASS.** IRENE reproduced a real watchlist coverage failure. PUMP reproduced a real material withdrawal with coverage on a different watched pool. Missing and stale evidence preserve the prior incident in the replay tests.

## October 5, 2026 PUMP historical replay

The watchlist pairs the [PumpSwap PUMP/USDC withdrawal pool](https://www.geckoterminal.com/solana/pools/2uF4Xh61rDwxnG9woyxsVQP7zuA6kLFpb3NvnRQeoiSd) with the [Raydium CLMM PUMP/WSOL coverage pool](https://www.geckoterminal.com/solana/pools/45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5). Pool discovery used matching mint addresses and current trading activity to choose candidates. The decision uses October 5 evidence. The trigger pool uses USDC, and the alternate is evaluated against the existing WSOL reserve floor.

- At **08:54:24 UTC**, slot **453531222**, CoinGecko reported a **$1,075,742.14** removal. Finalized Solana metadata showed a successful PumpSwap withdrawal and decreases in the named pool’s PUMP and USDC vaults. [Withdrawal transaction](https://solscan.io/tx/26VRsUsJnh1Qgmm9duq5gm9Ft4iwy9fPGJTpHKTZoDnWp4LSYFgg22apZ1QVSXcskn4EnK5fKmjgYtmdqmnKG6Wj)
- At **08:59:23 UTC**, slot **453532345**, CoinGecko recorded a non-anomalous **$176.64** PUMP/WSOL trade on the alternate. That transaction left **4,697.276434370 WSOL** and **50,572,571.382349 PUMP** in its vaults. Both finalized vault histories show it was the latest successful update through the **08:59:24 UTC** decision cutoff. [Alternate swap](https://solscan.io/tx/WEXvcuUpUai3TsdZbYcJFvjm4sH1KeATDY9nDTWsz248iVmJ884Vw4AHQ12YPpALJuJV5PBevfUrsL6iVihEPQF)

**Decision: record the withdrawal with coverage maintained.** The alternate met the 10 WSOL floor and the post-withdrawal trade rule. [Compact evidence](gate-1-pump.json)

The shared incident CLI now replays this artifact with `node replay.ts --case pump`. It checks the evidence fields and derives the decision independently of the receipt’s saved verdict. The default IRENE replay keeps its original watchlist and state scope.

Reproduce the evidence with the ignored local `.env` and compare the output.

```sh
(set -o pipefail; node --env-file=.env gate-1-pump.mjs | diff - gate-1-pump.json)
```

## Bounded probe audit

The earlier BUILD and XFEE output exposed only the number of rows left after filtering, so zero inspected events was ambiguous. The updated audit queries IRENE with and without the previous server-side volume filter and requires the known signature, slot and UTC timestamp in both responses. Each result includes HTTP status, raw row count, material row count, row count after the window filter, and cursor presence. Provider and response-shape failures are visible in the output. The cursor itself stays out of the log.

The search runs after both controls pass. It checks the four previously identified VBC and 2Z trigger pools, one events page each, for material withdrawals in the last 90 days. It queries up to eight alternate trade windows in total. The materiality, reserve floor and five-minute decision window are unchanged. A remaining cursor means the search stopped at the page boundary. A returned trade is a candidate until Solana verifies both vault observations through the cutoff.

The operator ran the instrumented audit from a terminal with the CoinGecko key exported and shared the credential-free output. The search window began at **2026-09-14 16:28:35 UTC**. The IRENE control returned the exact saved signature, slot **457611113**, timestamp **2026-10-16 10:53:26 UTC**, and USD value both with and without the server-side volume filter. [CoinGecko events contract](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address) · [IRENE withdrawal](https://solscan.io/tx/ya1EoX4PYj6vh3h5iVnqpXrs1K4tB2u1xsYadxU27kbKzGgfNihLgek1qSU68ws3o4VYsngpGFw4HNGqfbKaoVv)

| Request | HTTP | Raw removal rows | Material rows | Eligible rows | Cursor remaining |
| --- | ---: | ---: | ---: | ---: | --- |
| IRENE control without server volume filter | 200 | 1 | 1 | 1 | No |
| IRENE control with server volume filter | 200 | 1 | 1 | 1 | No |
| VBC `84iehq71RbZSxUsaUTwKBDN2xK93GqK8x8hGDyZhugg2` | 200 | 2 | 0 | 0 | No |
| VBC `8SX5vPwKw52VHTZQWAatYunpXismXybBgwagKxoPxsKz` | 200 | 1 | 0 | 0 | No |
| VBC `7n7NtvR326vDooS8aNCqYC6vv3AzodyJ2FoeP1PL2u6G` | 200 | 1 | 0 | 0 | No |
| 2Z `JCpiRDLFJxdEPsd1rb6Y1xqPRsxwgkdfXKuW53yZWA3P` | 200 | 50 | 0 | 0 | Yes |

VBC stopped with no eligible event on three exhausted responses. The 2Z search stopped at its one-page limit with pagination incomplete. None of the 54 candidate rows passed the probe’s materiality check, so the date filter had no material rows to exclude. No candidate reached the trade or vault checks, so this search produced no alternate-pool coverage verdict.

On December 13, Codex repeated the audit using the locally saved credential and reproduced both IRENE controls and the candidate row counts. The focused follow-up used the validated server-side `volume_in_usd_greater_than=24999.99` filter on the same 2Z trigger pool. CoinGecko returned **HTTP 200, zero rows, and no remaining cursor**. This exhausts the filtered response for that pool. No trade or vault checks were triggered. [CoinGecko volume filter contract](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address)

## October 16, 2026 IRENE historical replay

CoinGecko returned one removal with a finished cursor in the operator’s authenticated terminal request. The record for slot **457611113** reports **$38,593.23** at **10:53:26 UTC**. The saved projection preserves the full decimal string. The signature, slot and UTC block time match the read from Solana mainnet. [CoinGecko events contract](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address) · [Withdrawal transaction](https://solscan.io/tx/ya1EoX4PYj6vh3h5iVnqpXrs1K4tB2u1xsYadxU27kbKzGgfNihLgek1qSU68ws3o4VYsngpGFw4HNGqfbKaoVv)

A successful PumpSwap `Withdraw` includes the named pool and both token vaults. RPC balances show that **187.258906414 WSOL** and **131,587,980.654150 IRENE** left the vaults. The RPC balance decimals and mints identify WSOL as the nine-decimal token and IRENE as the six-decimal token regardless of CoinGecko’s base/quote orientation. [Solana getTransaction](https://solana.com/developers/docs/rpc/http/gettransaction) · [PumpSwap program documentation](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_SWAP_README.md)

| Named pool | Historical balance observation (UTC) | IRENE after transaction | WSOL after transaction |
| --- | --- | ---: | ---: |
| PumpSwap | 10:53:26, slot 457611113 | 0.552192 | 0.000000005 |
| Meteora DAMM v2 | 10:53:28, slot 457611125 | 7,568.749125 | 0.000679596 |

Finalized history for each of the four vault addresses brackets the replay interval. In each vault’s history, the balance observation is from the last successful transaction through **10:58:26 UTC**. The Meteora balance observation is itself a swap. Both watchlist pools fail the reserve floor, which is sufficient to fail coverage even with trading activity. **Replay decision: open a watchlist coverage incident.** [Meteora swap](https://solscan.io/tx/5MiP78cTad1yvLSUvLoF88v9q345G7cPmj88p7WjG9LfVAbCLmHW7vF2zWfUd4URgfMARDsJPaZAbjmAX2ttRKQs) · [Meteora IDL](https://github.com/MeteoraAg/damm-v2-sdk/blob/main/src/idl/cp_amm.json) · [Solana vault-history contract](https://solana.com/docs/rpc/http/getsignaturesforaddress)

## Missing and stale evidence

A controlled request to the same CoinGecko event URL without credentials returned HTTP **401**. The gate check injects the resulting unavailable event input and, separately, advances the replay clock by 301 seconds to make the reserve observations stale. Both checks start with a prior open incident and return **unknown**, preserving its open status. The injected incident and clock are synthetic.

## Covered-case search

The candidate watchlists each contain two Meteora DAMM v2 pools for one mint paired with WSOL. The pool index was used for discovery and vault mapping. Historical verification still requires an authenticated CoinGecko removal, a qualifying trade on the alternate pool and a matching finalized Solana vault observation. [Meteora pool index](https://damm-v2.datapi.meteora.ag/pools?page=1&page_size=1000&sort_by=tvl:desc)

| Watchlist | Pool A | Pool B |
| --- | --- | --- |
| BUILD | `BT9ZKmryCEbjBz7shP1c9titEGF7L9UQKdSNkME8ERJF` | `AtFKRo6ja43LZJaLwUuCbVTkgLAnweh9kwGopnYMiUpp` |
| XFEE | `HbZ73YQ7UV3AQf2ZzhZrJYtzM937gJiCV2hFUmKxsKqz` | `SvTxgueAUTCnBuvvDmo9YDvb9EmUpkZvEA92oAddVyL` |

The authenticated candidate probe looks for withdrawals after both pools existed and queries trades over the next five minutes. An empty or incomplete probe leaves the covered case unproven. [CoinGecko relative trades contract](https://docs.coingecko.com/reference/pool-trades-contract-address) · [CoinGecko historical trades contract](https://docs.coingecko.com/reference/pool-trades-contract-address-range)

The operator ran the authenticated probe. All four directions returned zero matched withdrawals with no remaining cursor, so there was no eligible window on either watchlist to test for continued coverage.

The expanded search fixes three VBC watchlists and one 2Z watchlist before checking events. Each VBC watchlist pairs one satellite DAMM v2 pool with the same larger DAMM v2 alternate, `5r5zkexe2k6sbuZWTiACZ6HFu9xkpRLYwjSHTnSjifAy`. The 2Z watchlist uses Meteora DAMM v2 as the trigger pool and Raydium CLMM as the corroborating pool. Event support is required for the trigger pool. Trade and reserve evidence are required for the alternate. The pool identities and creation times come from [GeckoTerminal VBC pool discovery](https://api.geckoterminal.com/api/v2/networks/solana/tokens/6N7aaD1NdJoxXGKVAPdt2Ajbnz862e2dXFt426YPNaKb/pools) and [GeckoTerminal 2Z pool discovery](https://api.geckoterminal.com/api/v2/networks/solana/tokens/J6pQQ3FAcJQeWPPGppWRb4nM8jU3wLyYbRrLh7feMfvd/pools).

A search of public PumpSwap and Meteora event samples found a separate `.si` withdrawal at **2026-10-01 00:04:24 UTC**, slot **452120475**. Solana RPC confirmed the PumpSwap withdrawal and a Meteora DAMM v2 withdrawal one second later. Meteora still logged swaps. Its last successful vault-touching transaction through 00:09:24 UTC left **0.000856198 WSOL**, below the floor. This candidate supplies evidence against continued coverage. The sample was used for discovery and CoinGecko materiality for this case is still unverified. [Bitquery PumpSwap sample](https://www.bitquery.io/datastore/datasets/pumpswap-liquidity) · [Bitquery Meteora sample](https://www.bitquery.io/datastore/datasets/meteora-damm-v2-liquidity) · [PumpSwap withdrawal](https://solscan.io/tx/3bMDTQKdVRnkBkXAo3iwENQXQHfrh49AtmtAEGHSMZJpEnFFg3CEvSCrdayYz9SxKwHZoCX3hvyMoBKJfUnfr447) · [Meteora withdrawal](https://solscan.io/tx/3ikTRYSZNRBmZrbCQxnwF84wdCYYDhupBWLkZFqnVYBAVLkKK8XtgF1r1bVz58ZebkVtDFpz2iGJ21kpmzudYCu) · [Later Meteora swap](https://solscan.io/tx/5qCCpP3hRxNsxYWTU961t8SsTim5cBPEaanFKzrJ9ACtL6hpMEvFBPEAKeSfFkpmaHjV5FPw6uE35vbUA5tMQ5QG)

## Reproduce from the workspace

```sh
jq -n --slurpfile events gate-1-events.json --slurpfile rpc gate-1-rpc.json -f gate-1-decision.jq
```

Re-fetch the public finalized evidence and compare it with the saved projection.

```sh
(set -o pipefail; bash gate-1-rpc.sh | jq . | diff - gate-1-rpc.json)
```

Run the audited control and bounded search from the terminal that has the exported CoinGecko key.

```sh
bash gate-1-covered-probe.sh audit
bash gate-1-covered-probe.sh twoz-filtered
```

## Track requirements verified

The track asks for a working agent whose decisions are grounded in CoinGecko data and requires meaningful Solana use. Submission calls for a live demo or repository link, a public repository, a publicly viewable video up to three minutes, setup instructions and a secret-free environment example, data attribution, sections on CoinGecko and Solana use, and two to four screenshots or GIFs. [Superteam track and submission criteria](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/)

## Bounded live monitor verification

The authenticated IRENE scan completed successfully. The first CoinGecko page was exhausted and contained one material removal outside the 15-minute scan window. The CLI reported a quiet scan. No fresh eligible withdrawal reached the Solana verification stage during this run.

The synthetic provider tests reconstruct response envelopes from the IRENE capture and exercise the same CLI from acquisition through persisted verdict. They cover a pending withdrawal across restart, incomplete pagination, one bounded vault page that fails to reach the window, HTTP 429 during discovery, duplicate suppression, and an alternate trade changing the decision from unknown to covered. The tested live investigation scope is PumpSwap-triggered IRENE withdrawals. Real-world recovery remains unverified.

## Operator pilot verification

The pilot verifier re-fetched the known IRENE event from CoinGecko and reconstructed both watched pools through finalized Solana RPC. It matched the withdrawal and returned `coverage_failed`. This was a historical control using fresh provider requests. A separate authenticated live scan observed one older material removal and no eligible withdrawal in its 15-minute window.

The Docker demo returned both historical verdicts. Two different containers using the same test volume replayed IRENE as one incident and one deduplicated withdrawal. A mobile browser test opened the incident and checked its withdrawal and reserve evidence. An isolated provider fixture verified transactional outbox persistence, Telegram rate-limit retry after reopening SQLite, rejection of another chat's acknowledgement, and acknowledgement without resolution. No live Telegram destination was configured during verification.

Before promoting the pilot, verify delivery and acknowledgement in the operator's private Telegram chat. Collect unattended reliability and operator feedback during the post-submission pilot. The current live configuration covers the IRENE trigger. Use the public baseline while the private-chat gate remains open.

### Operator rehearsal, 14 December 2026

A synthetic IRENE incident reached the dedicated private Telegram chat. One send attempt was recorded, the operator tapped Acknowledge, and a second database read confirmed one stored acknowledgement. The incident stayed open. This checks real transport with synthetic evidence. The local rehearsal database is ignored and separate from operator state.

Three isolated live IRENE scans completed between 14:03 and 14:05 UTC, including one after a process restart. No pending withdrawals, recorded gaps or eligible new events were observed. This short run does not establish sustained availability or time to a live decision. See the [split-write follow-up](backtest/cohort-v2/holdout/REPORT.md#separate-follow-up-on-rank-4) for the remaining historical uncertainty.
