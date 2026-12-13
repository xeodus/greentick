import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const load = (name) => JSON.parse(readFileSync(new URL('../' + name, import.meta.url)));
const capture = load('gate-1-rpc.json');
const event = load('gate-1-events.json');
const cutoff = Date.parse(capture.cutoff) / 1000;
const finalized = { commitment: 'finalized' };
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function withdrawData() {
  let value = BigInt('0x' + createHash('sha256').update('global:withdraw').digest('hex').slice(0, 16));
  let data = '';
  while (value > 0n) {
    data = alphabet[Number(value % 58n)] + data;
    value /= 58n;
  }
  return data;
}

function providerFixture() {
  const responses = { [event.source]: { body: { data: [{ attributes: event.seed }], meta: { next_cursor: null } } } };
  const rpc = (method, params, result) => {
    responses[JSON.stringify([method, ...params])] = { body: { result } };
  };
  const head = Math.max(...[...capture.pump.history, ...capture.meteora.history].map((h) => h.closestAfter.slot));
  rpc('getSlot', [finalized], head);
  rpc('getBlockTime', [head], cutoff + 15);
  for (const { transaction, history } of [capture.pump, capture.meteora]) {
    const { signature, slot, blockTime, instruction, logs, pre, post } = transaction;
    const accountKeys = post.map(({ address }) => ({ pubkey: address }));
    const balances = (rows) => rows.map(({ address, owner, mint, amount, decimals }) =>
      ({ accountIndex: accountKeys.findIndex(({ pubkey }) => pubkey === address), owner, mint,
        uiTokenAmount: { amount, decimals } }));
    rpc('getTransaction', [signature, { ...finalized, encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }],
      { slot, blockTime, transaction: { signatures: [signature], message: {
        accountKeys, instructions: [{ ...instruction, data: withdrawData() }],
      } }, meta: { err: null, logMessages: logs, preTokenBalances: balances(pre), postTokenBalances: balances(post) } });
    for (const { vault, closestBefore, closestAfter, window } of history) {
      rpc('getSignaturesForAddress', [vault, { ...finalized, limit: 1000, minContextSlot: head }],
        [{ ...closestAfter, err: null }, ...window, { ...closestBefore, err: null }].map((row) =>
          ({ ...row, confirmationStatus: 'finalized' })));
    }
  }
  return { provenance: 'synthetic', now: new Date((cutoff + 30) * 1000).toISOString(), responses };
}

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
