import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { providerFixture, capture, event, cutoff } from '../scripts/provider-fixture.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';


test('watch CLI persists pending work, resumes through a failed scan, and deduplicates after restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-watch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = join(dir, 'provider.json');
  const state = join(dir, 'db');
  function run(input) {
    writeFileSync(fixture, JSON.stringify(input));
    return execFileSync(process.execPath, ['watch.ts', '--once', '--json', '--state', state, '--fixture', fixture],
      { cwd: new URL('../', import.meta.url), encoding: 'utf8' }).trim().split('\n').map((line) => JSON.parse(line));
  }
  const pending = providerFixture();
  pending.now = new Date((cutoff - 1) * 1000).toISOString();
  assert.equal(run(pending)[0].status, 'pending');

  const truncated = providerFixture();
  truncated.responses[event.source].body.meta.next_cursor = 'more';
  const history = Object.keys(truncated.responses).find((key) => key.startsWith('["getSignaturesForAddress"'));
  truncated.responses[history].body.result.pop();
  const [scan, unknown] = run(truncated);
  assert.equal(scan.status, 'scan_incomplete');
  assert.equal(unknown.decision, 'unknown');
  assert.equal(unknown.incident, null);

  const unavailable = providerFixture();
  unavailable.responses[event.source] = { status: 429 };
  const [failure, opened] = run(unavailable);
  assert.equal(failure.status, 'scan_unknown');
  assert.equal(opened.decision, 'coverage_failed');
  assert.equal(opened.provenance, 'synthetic');
  assert.equal(opened.transition, 'opened');
  assert.deepEqual(opened.counts, { events: 1, incidents: 1 });
  assert.equal(run(providerFixture())[0].status, 'quiet');
});

test('watch CLI requests cutoff-bounded trades when reserves pass and requires a qualifying trade', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-watch-trades-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'provider.json');
  const fixture = providerFixture();
  const alternate = capture.meteora.transaction.instruction.accounts[1];
  const { signature, slot, time } = capture.meteora.transaction;
  const txKey = Object.keys(fixture.responses).find((key) => key.startsWith('["getTransaction"') && key.includes(signature));
  const quote = fixture.responses[txKey].body.result.meta.postTokenBalances.find((row) => row.uiTokenAmount.decimals === 9);
  quote.uiTokenAmount.amount = '10000000000';
  const prefix = event.source.split('/pools/')[0];
  const start = Date.parse(event.seed.block_timestamp) / 1000;
  const tradeKey = `${prefix}/pools/${alternate}/trades/range?from=${start}&to=${cutoff}&per_page=300`;
  const trade = { tx_hash: signature, block_number: slot, block_timestamp: time, volume_in_usd: '1',
    from_token_address: quote.mint,
    to_token_address: capture.meteora.transaction.post.find((row) => row.decimals === 6).mint, is_anomalous: true };
  fixture.responses[tradeKey] = { body: { data: [{ attributes: trade }] } };
  function run() {
    writeFileSync(path, JSON.stringify(fixture));
    return JSON.parse(execFileSync(process.execPath, ['watch.ts', '--once', '--json', '--state',
      join(dir, 'state'), '--fixture', path], { cwd: new URL('../', import.meta.url), encoding: 'utf8' }));
  }
  assert.equal(run().decision, 'unknown');
  trade.is_anomalous = false;
  const covered = run();
  assert.equal(covered.decision, 'coverage_maintained');
  assert.equal(covered.coveredBy, alternate);
  assert.equal(covered.incident, null);
  assert.equal(covered.trade.signature, signature);
});

test('an older inconclusive withdrawal does not block acquisition for the next one', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-watch-order-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const fixturePath = join(dir, 'fixture.json');
  const state = join(dir, 'state');
  const fixture = providerFixture();
  const oldTime = new Date(Date.parse(event.seed.block_timestamp) - 60_000).toISOString();
  const old = { ...event.seed, tx_hash: 'A'.repeat(86), block_timestamp: oldTime, block_number: event.seed.block_number - 100 };
  fixture.responses[event.source].body.data.unshift({ attributes: old });
  function run() {
    writeFileSync(fixturePath, JSON.stringify(fixture));
    return execFileSync(process.execPath, ['watch.ts','--once','--json','--fixture',fixturePath,'--state',state],
      {cwd:new URL('../',import.meta.url),encoding:'utf8'}).trim().split('\n').map(JSON.parse);
  }
  const initial = run();
  assert.deepEqual(initial.map((item) => item.status), ['unknown', 'pending']);
  fixture.now = new Date(Date.parse(oldTime) + 901_000).toISOString();
  // Remove the newer transaction response. Only the cached observation from the previous process can prove it.
  const txKey = Object.keys(fixture.responses).find((key) => key.startsWith('["getTransaction"') && key.includes(event.seed.tx_hash));
  delete fixture.responses[txKey];
  const recovered = run();
  assert.deepEqual(recovered.map((item) => item.status), ['expired', 'decided']);
  assert.equal(recovered[1].transition, 'opened');
  assert.equal(recovered[1].event.signature, event.seed.tx_hash);
});
