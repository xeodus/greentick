# Cohort v2 cutoff proof

## Integrated cutoff replay

Run `node backtest/cohort-v2/cutoff-proof/integrated.mjs` from the repository root. The check recomputes [independent labels](resolved-labels.json), then passes saved provider responses through GreenTick's investigation and replay CLI with temporary SQLite files. It checks the verdict, incident transition, transaction, slot, time, transaction position where ordered, and both balances. No labels enter the monitor.

The [bounded retry](case-0-retry.json) used two public mainnet reads within a 22-second budget. Both returned HTTP 200. The [last successful joint write](https://solscan.io/tx/4TLgF9MLYxJ2zrjyBFtrD6t2Vc78xk9MBVZ5wxAJEt2vYXJmRpLjWzxZqQqUzTAP2xkUciovKk4SbXzUeW1vU2MG) in slot 481195649 was at zero-based index 537. Both finalized vault histories extend below that slot and show no later success through 23:43:58 UTC. The QOGE alternate held 1.428729041 WSOL. The trigger held 0.000000004 WSOL. Neither met the 10 WSOL minimum, so the replay opened an incident. Both USQR cases retained coverage with the balances below.

The monitor resolves tied writes with finalized transaction order. If recent history misses a busy vault's cutoff, it can follow up to 12 produced blocks from a qualifying trade through a linked successor strictly after cutoff. The successor establishes the boundary only. Missing proof remains unknown unless another pool independently establishes coverage. Historical block captures retain ordered writable touches and metadata gaps. A synthetic watch CLI test covers raw block parsing, retry and restart.

These are development regressions on CoinGecko-detected events. They provide no estimate of detection recall, latency or production performance. The original reports below are preserved for comparison.

## Earlier assessment before the retry

Reproduce the supplemental assessment offline. The command verifies the saved independent labels before it replays the original captures and the existing GreenTick policy on the independently reconstructed observations.

```sh
node backtest/cohort-v2/cutoff-proof/verify.mjs
```

The cohort, CoinGecko materiality, five-minute cutoff and coverage rules are unchanged. Earlier [captures and report](../README.md) remain available. The [method and request limits](method.md) were written before the supplemental reads. The [machine-readable report](report.json) includes the original GreenTick verdicts, full signature anchors, canonical transaction positions, block links and both token balances. Earlier and later blocks were used to establish ordering. Only post-token balances from a successful write inside the policy window were used for cutoff reserves.

## Results

All times are UTC on December 13, 2026. The USQR [pool](https://solscan.io/account/281raahnsAyMt6rRykpx7VZG2dKbGXEM8hBmUFd3tR7Z) uses WSOL mint `So11111111111111111111111111111111111111112`, USQR mint `HMXDFEzPN3zwjjKmwpYW6tGqT6scTyxGZ3vAj3LjxK2N`, WSOL vault `3KWGLkvvVx3GBd5fhGf3R4jA4VuuDxNTA33gCPPwqPjY`, and USQR vault `CSwL3QsLBrw2aCfHkFF7zKqTBFL8Uoi1t5553SJtUWsr`. The historical transaction metadata matches those identities and pool ownership.

| Withdrawal | Cutoff | Proven reserve evidence | Independent label / policy replay |
| --- | --- | --- | --- |
| USQR $34,767.35 | 20:21:02 | The [qualifying trade](https://solscan.io/tx/NvyVRSfZiTrtvgYALcdorWsCE8mo4zweMaWkZxLZoNZVEoCBAdnP6sgu5kVx9GBSn7wRrtCEoNgt8N5fGPvAhmv) was the last successful writable touch to both vaults, at slot 481139790, zero-based index 127. The next linked block was at 20:21:03. Both vaults therefore carried 957.977945564 WSOL and 662,423,314.246479 USQR through the cutoff. | Confirmed covered / coverage maintained |
| USQR $46,286.53 | 23:12:07 | A [qualifying trade](https://solscan.io/tx/5oxRLu2H1hBnQpAMY18JZHbqx3yw3sB7111BUovVsGTHEopBsgFFVtPjD5q6GAJb5gAsFtJd5Dyjo7ShRYswB9Xt) at index 14 was superseded by the [write at index 72](https://solscan.io/tx/4ekGQuqAccYEznQmw51Mti2Qy5VCT3FDWwByupnhZpYeXxUkCC1pgkkameZwxb9dQV8jze9nMvLkKgcJdxX8TSVs) in the same slot. Ordered blocks through the cutoff show no later successful write. The balance was 1,115.414291686 WSOL and 458,333,847.616313 USQR. | Confirmed covered / coverage maintained |
| QOGE $67,447.01 | 23:43:58 | The trigger's [last joint write](https://solscan.io/tx/SSm9EpDfGmTHRRhMiCAfEGyDSZ1Jk1srG6AuvFPqEiTq4c6vTG6U9Vuq3qbH4rLXbS8a2RNzfPKMQKPkX7DCzX6) proves 4 lamports. The alternate has a qualifying trade and nine successful quote-vault touches in slot 481195649. Neither endpoint supplied the canonical transaction order for that slot. | Indeterminate / unknown |

Solana's current RPC returned the full ordering evidence for both USQR cases. For QOGE, both the current RPC and [OnFinality's public endpoint](https://onfinality.io/en/networks/solana) returned HTTP 429 for the requested block reads. The exact missing evidence is finalized block **481195649** with ordered transaction account lists, followed by the post-token balances of the last joint vault write. Saved signature histories reach that slot. Their within-slot ordering cannot substitute for block order.

The original CLI still returns `unknown` on all three original captures. The supplemental comparison provides reconstructed observations directly to the same decision and persistence code with isolated in-memory state. It does not install anchored block acquisition in the production monitor.

**Expansion stays paused.** Both USQR reconstructions are reproducible from their saved sources. Complete the QOGE ordering check on the same withdrawal before expanding the cohort. This is a data-quality gate without a performance score.

[Solana finalized block contract](https://solana.com/docs/rpc/http/getblock) · [Solana transaction contract](https://solana.com/docs/rpc/http/gettransaction) · [Solana vault signature history](https://solana.com/docs/rpc/http/getsignaturesforaddress)
