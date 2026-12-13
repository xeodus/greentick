# GreenTick engineering guide

## Product and boundaries

GreenTick helps a Solana launch operator decide whether to act after a material withdrawal. The unit of work is a watchlist incident with a verdict, a policy reason, and traceable evidence. Keep the workflow read-only. Never trade, sign transactions, or request wallet credentials.

Use [the policy](gate-1-policy.md) for thresholds and evidence requirements and [the evidence report](gate-1-evidence.md) for verified outcomes. Keep decisions deterministic. Missing, stale, or incomplete evidence yields `unknown` and preserves existing incidents. A historical cutoff requires contemporaneous trades and reserve evidence that accounts for intervening vault writes. Observed reserves and trades establish watchlist coverage only. Label synthetic evidence, including the current recovery tests.

## Graph and loop

1. Identify the operator decision, the evidence it needs, and the check that will prove it. Start from existing captures and tests. For a new covered case, begin with a known material withdrawal and bound the search before making live requests.
2. Use the evidence result to choose the next step. If a live claim remains unproven, record the gap and continue any independent replay work using labeled fixtures. Keep thresholds stable during evaluation.
3. For a behavior change, write an entry-point regression that fails for the expected reason. Make the smallest change, rerun the focused check, then verify the full path. Investigate a failure at the step that produced it. Capture reusable findings in the existing policy, evidence report, or tests.

Work serially in one session. Use compact logs, bounded provider calls, and cached evidence to control cost. Keep the current TypeScript CLI and SQLite design unless a verified requirement calls for a change.

## Verification and credentials

Run `node --test` for the full suite. Smoke-test both real CLI outcomes with `node replay.ts` and `node replay.ts --case pump`. Use `--state PATH` with a temporary database for verification so the operator’s local state is preserved. Keep restart deduplication and watchlist isolation covered.

Offline verification uses saved captures and requires no credentials. When live CoinGecko evidence is needed, follow the [README setup](README.md#run-and-verify). Read `COINGECKO_API_KEY` from the environment. Keep local `.env` ignored and never print, commit, or include credentials in evidence.
