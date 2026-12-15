import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eventsEndpoint } from '../evidence.ts';
import { merged, run } from '../backtest/cohort-v2/cutoff-proof/integrated.mjs';

for (const [index, expected] of [['4','1428729041'], ['1115414291686'], ['957977945564']].entries()) {
  test('ordered cutoff via provider replay, frozen index ' + index, () => {
    const result = run(merged(index));
    assert.equal(result.decision, index ? 'coverage_maintained' : 'coverage_failed', result.reason);
    assert.deepEqual(result.pools.map(p => p.quoteLamports), expected);
    assert.equal(result.counts.incidents, index ? 0 : 1);
  });
}

function block(capture, slot) {
  return Object.entries(capture.responses).find(([key]) => key.startsWith('["getBlock",' + slot + ','))[1].body.result;
}

test('missing metadata, split writes and inconsistent links cannot establish a decision', () => {
  const missing = merged(0);
  block(missing, 481195649).missingMetadata.push(540);
  const split = merged(2);
  const anchor = block(split, 481139790);
  anchor.touches.at(-1).writable.pop();
  const broken = merged(1);
  block(broken, 481187624).previousBlockhash = 'wrong';
  const boundary = merged(2);
  block(boundary, 481139791).blockTime--;
  const mismatch = merged(0);
  const last = Object.entries(mismatch.responses).find(([key]) => key.startsWith('["getTransaction","SSm9'));
  last[1].body.result.meta.postTokenBalances.find(b => b.mint === mismatch.config.mint).mint = 'wrong';
  for (const capture of [missing, split, broken, boundary, mismatch]) {
    const r = run(capture);
    assert.equal(r.decision, 'unknown');
    assert.equal(r.incident, null);
  }
});

test('synthetic unrelated pool gap does not erase independently proven withdrawal coverage', () => {
  const capture = merged(2);
  capture.provenance = 'synthetic';
  capture.config.pools.push(merged(0).config.pools[1]);
  const result = run(capture);
  assert.equal(result.decision, 'coverage_maintained');
  assert.equal(result.pools[1].reserve, null);
});

test('watch CLI handles synthetic raw account blocks, retries missing metadata and deduplicates', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cutoff-watch-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const capture = merged(2);
  const { config, seed, responses } = capture;
  const fixture = join(dir, 'fixture.json');
  const list = join(dir, 'config.json');
  writeFileSync(list, JSON.stringify(config));
  capture.provenance = 'synthetic';
  responses[eventsEndpoint(config.pools[0].address)] = {body: {data:[{attributes:seed}], meta:{next_cursor:null}}};
  // Synthetic unrelated transactions pad the saved writable touches to their original indices.
  for (const slot of [481139790, 481139791]) {
    const b = block(capture, slot);
    b.transactions = Array.from({length:b.transactionCount}, (_, i) => {
      const touch = b.touches.find(t => t.index === i);
      return {transaction:{signatures:[touch?.signature ?? 'A'.repeat(88)],
        accountKeys:(touch?.writable ?? [config.mint]).map(pubkey => ({pubkey,writable:!!touch}))},
        meta:{err:touch ? touch.err : null}};
    });
    delete b.touches;
  }
  function watch(seconds) {
    capture.now = new Date(Date.parse(seed.block_timestamp) + seconds*1000).toISOString();
    writeFileSync(fixture, JSON.stringify(capture));
    return execFileSync(process.execPath, ['watch.ts','--once','--json','--fixture',fixture,'--config',list,
      '--state',join(dir,'state.sqlite')], {cwd:new URL('../',import.meta.url),encoding:'utf8'})
      .trim().split('\n').map(line => JSON.parse(line));
  }
  const first = block(capture,481139790).transactions[0];
  delete first.meta;
  assert.equal(watch(330).at(-1).decision, 'unknown');
  first.meta = {err:null};
  const result = watch(460).at(-1);
  assert.equal(result.decision, 'coverage_maintained');
  assert.equal(result.pools[0].reserve.orderedProof.write.index, 127);
  assert.equal(watch(520).at(-1).status, 'quiet');
});
