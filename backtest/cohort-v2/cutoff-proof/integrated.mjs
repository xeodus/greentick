import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replay } from '../../run.mjs';
import { original, pathFor } from './capture.mjs';
import { independent } from './verify.mjs';

const read = path => JSON.parse(readFileSync(path));
const trades = read(new URL('../cutoff-trades.json', import.meta.url));
const retry = read(pathFor(0, 'retry'));
const labels = new URL('resolved-labels.json', import.meta.url);

export function merged(index) {
  const capture = structuredClone(original[index].capture);
  Object.assign(capture.responses, trades[index].responses);
  const source = index === 0 ? retry : read(pathFor(index, 'primary'));
  for (const {method, params, result, http} of source.calls) {
    assert.equal(http, 200);
    const key = JSON.stringify([method, ...params]);
    capture.responses[key] = { status: http, body: { result } };
  }
  return capture;
}

export function run(capture) {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-proof-'));
  try {
    const path = join(dir, 'capture.json');
    writeFileSync(path, JSON.stringify(capture));
    return replay(path, join(dir, 'state.sqlite'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const rows = original.map((_, i) => independent(i, trades, i === 0 ? [retry] : []));
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), read(labels));
  for (const [i, row] of rows.entries()) {
    const result = run(merged(i));
    console.log(row.token, row.cutoff, row.label, result.decision, result.transition, result.pools.map(p => p.quoteLamports));
    assert.equal(result.decision, {confirmed_breach:'coverage_failed', confirmed_covered:'coverage_maintained'}[row.label]);
    assert.equal(result.transition, row.label === 'confirmed_breach' ? 'opened' : 'none');
    for (const [index, pool] of row.pools.entries()) {
      const reserve = result.pools[index].reserve;
      assert.equal(reserve.signature, pool.proof.write.signature);
      assert.equal(reserve.slot, pool.proof.write.slot);
      assert.equal(reserve.blockTime, pool.proof.write.blockTime);
      assert.equal(reserve.quoteLamports, pool.proof.balances.quote);
      assert.equal(reserve.tokenUnits, pool.proof.balances.token);
      assert.equal(reserve.orderedProof?.write.index, pool.proof.write.index);
    }
  }
}
