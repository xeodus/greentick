# Gate 1 decision policy

These trial thresholds are fixed before running the evidence checks. The operator names the monitored pools for one token mint before evaluating a window. For the IRENE replay, use IRENE/WSOL pools on Solana. Identify alternate pools by exact mint during discovery and record their addresses before evaluating reserve or trade evidence. Incident scope is the named watchlist.

- **Material withdrawal.** A CoinGecko pool liquidity event must have `kind=remove` and `volume_in_usd >= 25000`. Require a matching successful finalized Solana transaction with the same signature, slot and block time, a withdrawal instruction for the named pool, and decreases in both pool vault balances. USD materiality comes from CoinGecko.
- **Coverage at a decision time.** A monitored pool qualifies with at least 10 WSOL and a positive balance of the launch token in its identified vaults. Both balances must be observed together at an as-of time no more than five minutes before the decision. Also require at least one CoinGecko trade in the last five minutes by block time, with a matching token pair, positive volume and `is_anomalous=false`. For the initial withdrawal check, reserve evidence must be at or after the withdrawal, and the qualifying trade must be strictly after it. A pre-event reserve snapshot for a new decision is insufficient.
- **Initial replay cutoff.** Evaluate at withdrawal block time plus five minutes. Limit both trade and reserve observations to that cutoff and preserve each source timestamp. A finalized historical transaction touching both vaults can supply historical balances. An observed low balance only proves failure at the cutoff if the reserve remains below the threshold through the cutoff, verified through complete vault history or an as-of snapshot. Use the absolute pool-trades endpoint for the historical interval. Resolve truncation before inferring absence of trades.
- **Transitions.** If any watched pool qualifies, record the withdrawal and leave coverage incident state unchanged. If fresh, sufficient evidence establishes failure for every watched pool, open one incident for the watchlist or keep its open incident. If any required fetch fails, data is stale, or the all-pools failure cannot be established, return unknown and preserve prior incident state. To resolve an open incident, require a qualifying pool at a later decision time with both reserve and trade observations after incident opening. Reserve and trade fields describe observed coverage only.

## Expected outcomes before checks

| Case | Evidence | Decision |
| --- | --- | --- |
| Covered withdrawal | Trigger confirmed. A different monitored pool has qualifying reserves and a qualifying trade | Record event, leave incident closed |
| Coverage failure | Trigger confirmed. Every named pool has sufficient fresh evidence of failure | Open one incident, or keep the existing one open |
| Missing or stale evidence | Required request fails, or evidence cannot establish the decision time | Unknown, keep prior incident state |
| Recovery | Open incident and qualifying new observations after opening | Resolve the existing incident |

The thresholds are provisional operator-policy inputs. A watchlist decision applies only to its named pools and offers no guarantee of fills or executable depth.

## IRENE watchlist fixed before reserve and trade checks

The mint search returned three pool addresses. Monitor the two pools on DEXes supported by the CoinGecko liquidity-events endpoint. The third result, Meteora DBC, is outside this watchlist. Discovery uses [GeckoTerminal pools by token mint](https://api.geckoterminal.com/api/v2/networks/solana/tokens/3GP5xgK7cdSeWkgmcAh4vomARuDYoWi89saU3AKZnhKm/pools) and the [CoinGecko liquidity-events DEX support table](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address).

| Pool | Address | Indexed creation time |
| --- | --- | --- |
| PumpSwap IRENE/WSOL | `G9YxfMcZQiW7EmsU1Asxuomcm5iQrBDKpbozuTM2iwne` | 2026-10-16 09:33:36 UTC |
| Meteora DAMM v2 IRENE/WSOL | `2pWrPpRDnKcG5Hd7VtPeWQ1X7VuDsAZx9DUWo92vE2Yf` | 2026-10-16 09:33:20 UTC |

For the reserve investigation, use complete vault history to carry the last observed balances to the cutoff. If both reserves independently fail at the cutoff, the reserve check supplies a definitive negative even if every trade would otherwise qualify. CoinGecko still needs to confirm the trigger for the gate to pass.

## Quote-floor exceptions for initial withdrawals

The joint observation rule above remains mandatory for positive coverage and recovery. A separate failure proof can only disqualify the verified withdrawal trigger. Any other watched pool must still independently fail before opening an incident.

- **quote-floor-v2** requires both finalized address histories to extend before the withdrawal and include it, a finalized head past cutoff, and a later successful token reference in a strictly later slot than the last successful quote reference. Require one unambiguous quote observation from the withdrawal itself or a later slot through the inclusive cutoff. Verify the finalized signature, time, writable vault, pool owner, WSOL mint, nine decimals and exact integer post-balance below 10 WSOL. Report the quote proof separately. Do not infer a token balance from it.
- **quote-floor-v2.1** additionally resolves a tied quote slot strictly after withdrawal when the full finalized block has complete ordered metadata, both vault histories agree exactly with its successful writable touches, and the last successful write for both vaults in that slot is the same transaction. A later token-only reference leaves the quote failure intact. Disagreement or missing evidence leaves this path unknown.

The [prospective evaluation](backtest/cohort-v2/next/REPORT.md) used v2. BROK informed v2.1 and is a development regression for that version.
