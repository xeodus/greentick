# Consecutive withdrawals 7–9

[Protocol](protocol.md) · [Independent evidence](labels.json) · [Frozen CLI results](results.json)

Run `node backtest/cohort-v2/next/check.mjs` offline. The wrapper restores the archived source files into a temporary workspace and verifies the original manifest. The earlier command `node backtest/cohort-v2/holdout/check.mjs` likewise reproduces the preceding version. Their saved results remain separate from the current monitor.

Rank 7 was the unassessed fourth row of the preceding discovery batch. Ten further feeds (eight empty, two complete) took discovery to 47 cumulative requests. No feeds were skipped or truncated. Each event had one watched PumpSwap pool. The three evidence captures used 13, 8 and 8 reads. All amounts matched the finalized vault decreases. All cutoffs are on December 13, 2026 UTC.

| Rank | Withdrawal | Cutoff | Independent evidence | Frozen v2 |
|---|---|---|---|---|
| 7 | [PRINTER $46,102](https://solscan.io/tx/47keFPrmpNvb1VYoGFkCGmUtaxRw8cqkC1st5fJnEpavP3Dkcxd8TnYhdQDtdWv8x9AQeuj5vvjnNNbDWT9hc34N) | 14:37:07 | 1,262.144402051 WSOL, positive token reserve, qualifying trade at cutoff | Covered |
| 8 | [QEPE $196,190](https://solscan.io/tx/67AgPHobC4pZxwPuhJXmiukUczSofvnTgzKYPyU4oxXzjFJX2JASqoXdbA4YdeBUofNU5pbd4jLJx5rogdNxvp5f) | 22:58:56 | One lamport remained in the quote vault | Incident opened |
| 9 | [BROK $26,215](https://solscan.io/tx/5MejtdqnjiqjbPvMUW4XsWrpQMBcdPqqyHZWjPJ8dgEqAUQLVCiauUmJTRTuQZH7wDQFEfoemMnfTtYWW2XztNYD) | 21:55:17 | Split histories with two successful quote references in slot 481164745. Initial acquisition did not fetch that block. | Unknown |

An every-withdrawal baseline would page three times. The frozen replay opened one incident for one confirmed breach and avoided one page on one confirmed covered withdrawal. No confirmed breach was missed under those initial labels. One case remained indeterminate and gets no credit. Both conclusive cases used joint observations. This sample cannot establish reliability of the new exception, live recall or time to alert.

## BROK follow-up outside the frozen sample

Run `node backtest/cohort-v2/next/diagnostic.mjs` for the [separate block and transaction evidence](brok-supplement.json). The [last joint transaction](https://solscan.io/tx/27npDCCB2AmzPfEyAjM9mkYYxhWmar4AyvmUC3U9swRHeBfp3ZufevCfyPMcrSRMrX6ucd3Q9ikbq4CAVASuBWw6) was at index 139. Its 51 lamports remained below the floor through cutoff. A later transaction changed the token balance from 11,661,251 to 6,000 raw units without referencing the quote vault. The original unknown therefore concealed a breach. The corrected policy v2.1 opens an incident on this supplemented capture and stays unknown on incomplete blocks. Run `node --test test/quote-floor.test.mjs` to verify both split-write regressions. Validate v2.1 on unseen cases before making performance claims.
