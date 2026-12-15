# Three-withdrawal evidence gate

Run the report from the saved captures. The command uses a temporary database per replay and makes no provider or Telegram requests.

```sh
node backtest/cohort-v2/evidence.mjs
```

## Control and frozen discovery

The authenticated [IRENE control](irene-control.jsonl) used the existing query functions and included October 16, 2026 UTC. Both the unfiltered and server-filtered queries returned HTTP 200, one raw row, one locally material row and one row in the date window. The known signature, slot and timestamp matched in both. Both cursors were exhausted.

The [frozen protocol](protocol.md) fixed the window from May 1 through December 13 inclusive in UTC, PumpSwap WSOL trigger pools, and the unchanged $25,000 floor and five-minute decision cutoff. Watchlist scope is limited to the first 72 eligible watchlists in six catalog pages, with at most one same-mint PumpSwap alternate per trigger. The [selected watchlists](watchlists.json) were saved before event acquisition. We took the first three material withdrawals in trigger rank, then descending slot within each trigger.

Discovery used 21 requests after the IRENE control. Six fetched the catalog. Fifteen inspected withdrawal feeds. Eight feeds were empty and seven were exhausted with rows. None reported an unsupported response or incomplete pagination. Six indexed material rows fell outside the frozen effective window and were excluded. [Discovery captures](feeds.json) · [Frozen selection](selection.json)

## Results on December 13 UTC

All three advertised totals reconciled with CoinGecko's token amounts and historic USD prices to the cent. Finalized Solana metadata matched each withdrawal, including its PumpSwap instruction and decreases in the correct mint and WSOL vaults.

| Event | Decision cutoff | Cutoff evidence | Independent label / GreenTick |
| --- | --- | --- | --- |
| QOGE $67,447.01 | 23:43:58 | The trigger had 4 lamports and no qualifying trade in its exhausted trade window. The alternate had a qualifying trade at 23:40:48, but vault history stopped at 23:39:47, after the 23:38:58 withdrawal. | Indeterminate / unknown |
| USQR $46,286.53 | 23:12:07 | A qualifying trade was observed at 23:12:06. The quote-vault history stopped at 00:25:01 on December 14, which left cutoff reserves unproven. | Indeterminate / unknown |
| USQR $34,767.35 | 20:21:02 | A qualifying trade was observed at 20:21:02, the inclusive cutoff. The same quote-vault history stopped at 00:25:01 on December 14. | Indeterminate / unknown |

The [report](report.json) links each full transaction signature, CoinGecko event and trade ID, timestamp, vault-history request, and independent reason. [Source responses](evidence.json.gz) · [Cutoff trade pages](cutoff-trades.json) · [Independent labels](labels.json)

The latest joint QOGE trigger vault write did not invoke PumpSwap. Its finalized post-balances and already-verified vault identities prove reserve failure for that pool. GreenTick requires a matching pool instruction for the balance transaction and returned unknown sooner. The QOGE watchlist still has an unknown overall label because the alternate's reserves are unresolved.

The three attempts used 14, 9, and 9 evidence requests respectively. Later vault signature metadata was used for pagination only. The only reported reserve balance came from the decision window, and every queried trade window ended at its cutoff.

**Stop here.** Three material withdrawals were verified, zero watchlist verdicts were independently resolved, and there is no performance score. Obtain archive history that can start near the decision cutoff and cover every intervening vault write. Apply it to these same three withdrawals before expanding the cohort. This measures decisions on CoinGecko-detected withdrawals, with no inference about live detection recall.
