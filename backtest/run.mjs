import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assess } from './assess.mjs';
import { digest, enumerate, protocol, read, scope, seconds, signature } from './capture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

export function replay(path, state) {
  return JSON.parse(execFileSync(process.execPath, ['replay.ts', '--provider-capture', path, '--state', state, '--json'],
    { cwd: root, encoding: 'utf8' }));
}

export function counts(rows) {
  const eligible = rows.filter((row) => row.eligible === true);
  const breaches = eligible.filter((row) => row.independent_label === 'confirmed_breach');
  const covered = eligible.filter((row) => row.independent_label === 'confirmed_covered');
  const paged = (row) => row.greentick_verdict === 'coverage_failed';
  return {
    attempts: rows.length,
    eligibility_unverified: rows.filter((row) => row.eligible === null).length,
    eligible: eligible.length,
    confirmed_breaches: breaches.length,
    baseline_breaches_paged: breaches.length,
    greentick_breaches_paged: breaches.filter(paged).length,
    greentick_breaches_not_paged: breaches.filter((row) => !paged(row)).length,
    breaches_unknown: breaches.filter((row) => row.greentick_verdict === 'unknown').length,
    confirmed_covered: covered.length,
    baseline_unnecessary_pages: covered.length,
    greentick_unnecessary_pages: covered.filter(paged).length,
    unnecessary_pages_avoided: covered.filter((row) => !paged(row)).length,
    avoided_with_confirmed_coverage_verdict: covered.filter((row) => row.greentick_verdict === 'coverage_maintained').length,
    covered_unknown: covered.filter((row) => row.greentick_verdict === 'unknown').length,
    indeterminate: rows.filter((row) => row.independent_label === 'indeterminate').length,
    eligible_indeterminate: eligible.filter((row) => row.independent_label === 'indeterminate').length,
    greentick_unknown: rows.filter((row) => row.greentick_verdict === 'unknown').length,
  };
}

export function scoredRow(candidate, assessment, verdict, artifact = null) {
  const { seed, trigger, symbol, page } = candidate;
  return {
    token: symbol, venue: protocol.triggerVenue, trigger, signature: seed.tx_hash, slot: seed.block_number,
    withdrawal_time: seed.block_timestamp, cutoff: new Date((seconds(seed.block_timestamp) + protocol.cutoffSeconds) * 1000).toISOString(),
    volume_usd: seed.volume_in_usd, eligible: assessment.eligible, independent_label: assessment.label,
    baseline_verdict: assessment.eligible === true ? 'page' : null,
    greentick_verdict: verdict?.decision ?? null, greentick_reason: verdict?.reason ?? null,
    evidence_gap: assessment.gaps,
    sources: {
      discovery_page: page, coinGecko_event: seed.sourceId ?? null,
      solana_transaction: signature(seed.tx_hash) ? `https://solscan.io/tx/${seed.tx_hash}` : null,
      capture: artifact,
      capture_sha256: artifact ? digest(artifact) : null,
      pool_assessments: assessment.pools,
    },
  };
}

function run() {
  const { values } = parseArgs({ options: { 'rows-file': {type:'string'} } });
  const watchlists = read('watchlists.json');
  assert.deepEqual(watchlists, scope(read('pool-catalog.json')), 'Watchlists must match the frozen catalog rule.');
  const protocolHash = digest('protocol.json');
  assert.equal(protocolHash, 'e48e0b8ec955524231fb3ebdb64e4a8b4e9069432578fb300a9e9f9b7de2ff74', 'Frozen protocol was changed.');
  assert.equal(digest('protocol.md'), '5e41f785e80ce767e21f0fff72294dbd78d0f5793ce67321fec8af1eee096519', 'Frozen protocol text was changed.');
  const cohort = enumerate(watchlists, read('discovery.json'));
  const rows = [];
  const dir = mkdtempSync(join(tmpdir(), 'greentick-backtest-'));
  try {
    const pilotSize = protocol.budget.pilotCandidates;
    let pilotPassed = false;
    for (const [index, candidate] of cohort.candidates.entries()) {
      if (index === pilotSize && !pilotPassed) break;
      const artifact = `evidence/${candidate.symbol}-${candidate.seed.tx_hash}.json`;
      if (!existsSync(new URL(artifact, import.meta.url))) break;
      const { capture, assessment, candidate: recordedCandidate } = read(artifact);
      assert.deepEqual(recordedCandidate, candidate);
      let verdict = null;
      if (capture) {
        const list = watchlists.find((entry) => entry.symbol === candidate.symbol);
        assert.equal(capture.provenance, 'historical');
        assert.deepEqual(capture.seed, candidate.seed);
        assert.equal(capture.config.mint, list.mint);
        assert.deepEqual(capture.config.pools.map((pool) => pool.address), list.pools.map((pool) => pool.address));
        assert.ok(capture.config.pools.every((pool) => pool.adapter === protocol.triggerVenue));
        assert.deepEqual(assessment, assess(capture), 'Independent label does not match saved evidence.');
        // Replay only the captured provider inputs. The decision process never sees the independent label.
        const file = join(dir, `capture-${index}.json`);
        writeFileSync(file, JSON.stringify(capture));
        verdict = replay(file, join(dir, `state-${index}.sqlite`));
        if (verdict.event) assert.equal(verdict.event.signature, candidate.seed.tx_hash);
      } else {
        assert.equal(assessment.label, 'indeterminate');
        assert.equal(assessment.eligible, null);
      }
      rows.push(scoredRow(candidate, assessment, verdict, artifact));
      if (rows.length === pilotSize) pilotPassed = cohort.complete &&
        rows.every((row) => row.eligible && row.independent_label !== 'indeterminate' && row.greentick_verdict !== null);
    }
    const totals = counts(rows);
    const result = {
      status: pilotPassed ? 'scored' : 'blocked',
      protocol_sha256: protocolHash,
      watchlists_sha256: digest('watchlists.json'),
      discovery_sha256: digest('discovery.json'),
      window: protocol.window,
      discovery: cohort.groups.map(({ rows: candidates, ...group }) => ({ ...group, detected_candidates: candidates.length })),
      detected_candidates: cohort.groups.reduce((sum, group) => sum + group.rows.length, 0),
      reconstruction_gate: { required: pilotSize, attempted: Math.min(pilotSize, rows.length), passed: pilotPassed,
        gap: pilotPassed ? null : !cohort.complete ? 'Discovery completeness unverified.' :
          cohort.candidates.length < pilotSize ? 'Too few detected eligible candidates to start the three-withdrawal reconstruction gate.' :
          'Three sampled withdrawals lack complete independent labels and replayable evidence.' },
      headline: pilotPassed ? totals : null,
      observed_counts: totals,
      by_token: watchlists.map(({ symbol }) => ({ token: symbol, ...counts(rows.filter((row) => row.token === symbol)) })),
      by_venue: [{ venue: protocol.triggerVenue, ...totals }],
      scope_limit: 'Decisions on CoinGecko-detected Solana removals. Live detection recall and time-to-alert are outside this evaluation.',
      rows,
    };
    if (values['rows-file']) writeFileSync(resolve(values['rows-file']), rows.map((row) => JSON.stringify(row) + '\n').join(''));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) run();
