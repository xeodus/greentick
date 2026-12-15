import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assess, rpcKeys, tradeUrl } from '../backtest/assess.mjs';
import { enumerate, protocol, read } from '../backtest/capture.mjs';
import { counts, replay, scoredRow } from '../backtest/run.mjs';
import { irene } from '../watch-config.ts';
import { providerFixture, capture as savedIrene, cutoff, event } from '../scripts/provider-fixture.mjs';

const start = cutoff - protocol.cutoffSeconds;
const candidate = { symbol: 'IRENE_TEST_ONLY', trigger: irene.pools[0].address, seed: event.seed, page: 1 };
function createCapture() {
  return { ...providerFixture(), config: irene, seed: event.seed };
}
function replaySandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-backtest-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'synthetic.json');
  return (capture) => {
    writeFileSync(path, JSON.stringify(capture));
    return replay(path, join(dir, 'test-state.sqlite'));
  };
}
function addAlternateTrade(capture, time) {
  const { transaction } = savedIrene.meteora;
  const reserve = capture.responses[rpcKeys.tx(transaction.signature)].body.result.meta.postTokenBalances.find((row) => row.mint === protocol.quoteMint);
  reserve.uiTokenAmount.amount = protocol.minQuoteLamports;
  capture.responses[tradeUrl(irene.pools[1].address, start, cutoff)] = { body: { meta: { next_cursor: null }, data: [{
    attributes: { block_number: transaction.slot, tx_hash: transaction.signature, block_timestamp: new Date(time * 1000).toISOString(),
      volume_in_usd: '1', is_anomalous: false, from_token_address: protocol.quoteMint, to_token_address: irene.mint },
  }] } };
}

test('independent reserve label and provider capture replay agree, with restart deduplication', (t) => {
  const run = replaySandbox(t);
  const capture = createCapture();
  assert.equal(assess(capture).label, 'confirmed_breach');
  const one = run(capture);
  assert.equal(one.decision, 'coverage_failed');
  assert.equal(one.transition, 'opened');
  assert.equal(run(capture).duplicate, true);
  assert.deepEqual(run(capture).counts, { events: 1, incidents: 1 });
});

test('inclusive cutoff can qualify a trade, and a trade after it cannot cover the withdrawal', (t) => {
  const run = replaySandbox(t);
  const capture = createCapture();
  addAlternateTrade(capture, cutoff + 1);
  const label = assess(capture);
  assert.equal(label.label, 'confirmed_breach');
  const verdict = run(capture);
  assert.equal(verdict.decision, 'unknown');
  assert.equal(counts([scoredRow(candidate, label, verdict)]).greentick_breaches_not_paged, 1);
  addAlternateTrade(capture, cutoff);
  assert.equal(assess(capture).label, 'confirmed_covered');
  assert.equal(run(capture).decision, 'coverage_maintained');
});

test('incomplete first vault page can hide a breach GreenTick misses, and missing proof never earns credit', (t) => {
  const run = replaySandbox(t);
  const capture = createCapture();
  const head = capture.responses[rpcKeys.head].body.result;
  const vault = irene.pools[0].quoteVault;
  const page = capture.responses[rpcKeys.vault(vault, head)].body.result;
  const before = page.pop();
  const next = rpcKeys.vault(vault, head, page.at(-1).signature);
  capture.responses[next] = { body: { result: [before] } };
  const label = assess(capture);
  assert.equal(label.label, 'confirmed_breach');
  const verdict = run(capture);
  assert.equal(verdict.decision, 'unknown');
  const tally = counts([scoredRow(candidate, label, verdict)]);
  assert.equal(tally.confirmed_breaches, 1);
  assert.equal(tally.greentick_breaches_not_paged, 1);
  assert.equal(tally.breaches_unknown, 1);
  delete capture.responses[next];
  const indeterminate = assess(capture);
  assert.equal(indeterminate.label, 'indeterminate');
  const excluded = counts([scoredRow(candidate, indeterminate, run(capture))]);
  assert.equal(excluded.eligible_indeterminate, 1);
  assert.equal(excluded.unnecessary_pages_avoided, 0);
});

test('cohort keeps eligible identities, exclusions and unfinished pagination visible', () => {
  const watchlists = [{ symbol: 'test', pools: [{ address: 'pool', createdAt: protocol.window.from }], error: null }];
  const cohort = enumerate(watchlists, [{ symbol: 'test', pages: [{ nextCursor: true, rows: [
    { ...event.seed, volume_in_usd: '25000' },
    { ...event.seed, volume_in_usd: '25000' },
    { ...event.seed, volume_in_usd: '24999.9999' },
  ] }] }]);
  assert.equal(cohort.candidates.length, 1);
  assert.equal(cohort.complete, false);
  assert.deepEqual(cohort.groups[0].excluded.map(({reason}) => reason),
    ['duplicate trigger and signature (first row retained)', 'below materiality']);
});

test('blocked saved discovery has no performance headline or IRENE/PUMP candidates', () => {
  const result = read('results.json');
  assert.equal(result.status, 'blocked');
  assert.equal(result.headline, null);
  assert.deepEqual(result.rows, []);
  assert.equal(result.reconstruction_gate.attempted, 0);
  assert.equal(result.by_token.some((item) => ['IRENE', 'PUMP'].includes(item.token)), false);
});
