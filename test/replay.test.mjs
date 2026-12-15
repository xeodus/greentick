import { addSyntheticCoverage, syntheticRecovery, syntheticWithdrawal } from '../scripts/demo-fixtures.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const coinGecko = JSON.parse(readFileSync(join(root, 'gate-1-events.json'), 'utf8'));
const solana = JSON.parse(readFileSync(join(root, 'gate-1-rpc.json'), 'utf8'));
const signature = coinGecko.seed.tx_hash;

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, 'state.sqlite');
  return (fixture) => {
    const args = ['replay.ts', '--state', state, '--json'];
    if (fixture) {
      const path = join(dir, 'synthetic.json');
      writeFileSync(path, JSON.stringify(fixture));
      args.push('--fixture', path);
    }
    return JSON.parse(execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' }));
  };
}

test('IRENE opens one incident with linked evidence and survives process restart', (t) => {
  const run = sandbox(t);
  const first = run();
  assert.equal(first.provenance, 'historical');
  assert.equal(first.decision, 'coverage_failed');
  assert.equal(first.transition, 'opened');
  assert.equal(first.event.signature, signature);
  assert.equal(first.event.slot, 457611113);
  assert.match(first.reason, /10 WSOL/);
  assert.equal(first.incident.status, 'open');
  assert.equal(first.counts.events, 1);
  assert.equal(first.counts.incidents, 1);
  assert.ok(first.brief.includes(`https://solscan.io/tx/${signature}`));
  assert.deepEqual(first.pools.map((pool) => pool.quoteLamports).sort(), ['5', '679596']);

  const repeated = run();
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.transition, 'none');
  assert.equal(repeated.incident.id, first.incident.id);
  assert.deepEqual(repeated.counts, first.counts);
});

test('synthetic unavailable and stale evidence preserve an already open incident', (t) => {
  const run = sandbox(t);
  const first = run(syntheticWithdrawal());
  assert.equal(first.transition, 'opened');
  const missing = syntheticWithdrawal();
  missing.coinGecko = null;
  const stale = syntheticWithdrawal();
  stale.solana.cutoff = '2026-10-16T11:03:27Z';
  const intervening = syntheticWithdrawal();
  intervening.solana.meteora.history[0].window.unshift({
    signature: 'synthetic-intervening-vault-write',
    slot: 457611126,
    blockTime: 1792148009,
    err: null,
  });
  for (const fixture of [missing, stale, intervening]) {
    const result = run(fixture);
    assert.equal(result.provenance, 'synthetic');
    assert.equal(result.decision, 'unknown');
    assert.equal(result.transition, 'none');
    assert.deepEqual(result.incident, first.incident);
    assert.deepEqual(result.counts, first.counts);
  }
});

test('a missing saved capture in the historical replay leaves its own incident open', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-capture-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['replay.ts', 'brief.ts', 'watch-config.ts', 'evidence.ts', 'policy.ts', 'state.ts', 'lifecycle.ts', 'gate-1-events.json', 'gate-1-rpc.json']) {
    copyFileSync(join(root, file), join(dir, file));
  }
  cpSync(join(root, 'config'), join(dir, 'config'), {recursive: true});
  const run = () => JSON.parse(execFileSync(process.execPath, ['replay.ts', '--json'], { cwd: dir, encoding: 'utf8' }));
  const first = run();
  unlinkSync(join(dir, 'gate-1-rpc.json'));
  const missing = run();
  assert.equal(missing.provenance, 'historical');
  assert.equal(missing.decision, 'unknown');
  assert.equal(missing.transition, 'none');
  assert.deepEqual(missing.incident, first.incident);
  assert.deepEqual(missing.counts, first.counts);
  assert.ok(missing.brief.includes(`Incident opening withdrawal | https://solscan.io/tx/${signature}`));
});

test('synthetic covered withdrawal records one event without an incident', (t) => {
  const run = sandbox(t);
  const fixture = syntheticWithdrawal();
  addSyntheticCoverage(fixture);
  const result = run(fixture);
  assert.equal(result.provenance, 'synthetic');
  assert.equal(result.decision, 'coverage_maintained');
  assert.equal(result.transition, 'none');
  assert.equal(result.coveredBy, fixture.trades[0].pool);
  assert.equal(result.incident, null);
  assert.deepEqual(result.counts, { events: 1, incidents: 0 });
  assert.ok(result.brief.includes('synthetic-alternate-trade'));
});

test('synthetic recovery requires new reserves and trades, then resolves the existing incident', (t) => {
  const run = sandbox(t);
  const failure = syntheticWithdrawal();
  const first = run(failure);
  const recovery = syntheticRecovery();
  const stale = structuredClone(recovery);
  stale.trades[0].block_timestamp = solana.meteora.transaction.time;
  assert.equal(run(stale).incident.status, 'open');
  const result = run(recovery);
  assert.equal(result.decision, 'recovered');
  assert.equal(result.transition, 'resolved');
  assert.equal(result.incident.id, first.incident.id);
  assert.equal(result.incident.status, 'resolved');
  assert.ok(result.brief.includes('synthetic-recovery-reserves'));
  assert.deepEqual(result.counts, { events: 1, incidents: 1 });
  assert.equal(run(recovery).transition, 'none');
  assert.equal(run(failure).incident.status, 'resolved');
});

test('synthetic recovery cannot resolve a historical incident in the same state file', (t) => {
  const run = sandbox(t);
  const historical = run();
  assert.equal(run(syntheticRecovery()).incident, null);
  assert.equal(run().incident.id, historical.incident.id);
  assert.equal(run().incident.status, 'open');
});

test('historical PUMP records coverage without an incident and keeps IRENE isolated', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-pump-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['replay.ts', 'brief.ts', 'watch-config.ts', 'evidence.ts', 'policy.ts', 'state.ts', 'lifecycle.ts', 'gate-1-events.json', 'gate-1-rpc.json', 'gate-1-pump.json']) {
    copyFileSync(join(root, file), join(dir, file));
  }
  cpSync(join(root, 'config'), join(dir, 'config'), {recursive: true});
  const run = (...args) => JSON.parse(execFileSync(process.execPath, ['replay.ts', '--json', ...args], { cwd: dir, encoding: 'utf8' }));
  const receipt = JSON.parse(readFileSync(join(dir, 'gate-1-pump.json'), 'utf8'));
  receipt.decision = 'coverage_failed';
  writeFileSync(join(dir, 'gate-1-pump.json'), JSON.stringify(receipt));
  const irene = run();
  const first = run('--case', 'pump');
  assert.equal(first.provenance, 'historical');
  assert.equal(first.decision, 'coverage_maintained');
  assert.equal(first.coveredBy, receipt.alternate);
  assert.equal(first.event.signature, receipt.event.signature);
  assert.equal(first.trade.signature, receipt.trade.signature);
  assert.equal(first.pools[1].quoteLamports, '4697276434370');
  assert.equal(first.incident, null);
  assert.deepEqual(first.counts, { events: 1, incidents: 0 });
  const repeated = run('--case', 'pump');
  assert.equal(repeated.duplicate, true);
  assert.deepEqual(repeated.counts, first.counts);
  assert.equal(run().incident.id, irene.incident.id);

  receipt.histories[0].throughCutoff[0].blockTime = Date.parse(receipt.cutoff) / 1000;
  writeFileSync(join(dir, 'gate-1-pump.json'), JSON.stringify(receipt));
  const incomplete = run('--case', 'pump');
  assert.equal(incomplete.decision, 'unknown');
  assert.equal(incomplete.incident, null);
  assert.deepEqual(incomplete.counts, first.counts);
});

test('the withdrawing pool qualifies at the reserve floor and duplicate output uses the original receipt', (t) => {
  const run = sandbox(t);
  const fixture = syntheticWithdrawal();
  const transaction = fixture.solana.pump.transaction;
  const quote = transaction.post.find((balance) => balance.decimals === 9);
  quote.amount = '10000000000';
  fixture.trades = [{
    pool: transaction.instruction.accounts[0],
    tx_hash: 'later-trade',
    block_number: transaction.slot + 1,
    block_timestamp: new Date((transaction.blockTime + 1) * 1000).toISOString(),
    volume_in_usd: '0.01',
    from_token_address: quote.mint,
    to_token_address: transaction.post.find((balance) => balance.decimals === 6).mint,
    is_anomalous: true,
  }];
  assert.equal(run(fixture).decision, 'unknown');
  fixture.trades[0].is_anomalous = false;
  const covered = run(fixture);
  assert.equal(covered.decision, 'coverage_maintained');
  assert.equal(covered.coveredBy, fixture.trades[0].pool);
  assert.equal(covered.incident, null);
  const duplicate = run(syntheticWithdrawal());
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.trade.signature, 'later-trade');
  assert.equal(duplicate.pools[0].quoteLamports, '10000000000');
  assert.equal(duplicate.incident, null);
});

test('materiality uses an exact inclusive $25,000 threshold', (t) => {
  const run = sandbox(t);
  const fixture = syntheticWithdrawal();
  fixture.coinGecko.seed.volume_in_usd = '24999.9999999999999999';
  assert.equal(run(fixture).decision, 'below_materiality');
  fixture.coinGecko.seed.volume_in_usd = '25000.00';
  assert.equal(run(fixture).transition, 'opened');
});

test('a supposed post-withdrawal trade with a contradictory slot is inconclusive', (t) => {
  const run = sandbox(t);
  const fixture = syntheticWithdrawal();
  addSyntheticCoverage(fixture);
  fixture.trades[0].block_number = 1;
  assert.equal(run(fixture).decision, 'unknown');
});
