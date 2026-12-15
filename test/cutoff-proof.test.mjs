import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { original, report, pathFor } from '../backtest/cohort-v2/cutoff-proof/capture.mjs';
import { fromAnchor, fromHistory } from '../backtest/cohort-v2/cutoff-proof/verify.mjs';

const load = (index, mode = 'primary') => JSON.parse(readFileSync(pathFor(index, mode)));
function proof(index, capture = load(index)) {
  return fromAnchor(original[index], original[index].capture.config.pools[0],
    report.rows[index].independent.pools[0].tradePage.firstQualifying, capture);
}

test('the USQR trade at the inclusive cutoff is the last ordered successful write', () => {
  const result = proof(2);
  assert.equal(result.balances.quote, '957977945564');
  assert.equal(result.anchor.index, 127);
  assert.equal(result.write.signature, result.anchor.signature);
  assert.equal(result.upper.slot, 481139791);
});

test('a later same-slot USQR write supersedes the trade balance and failed writes are ignored', () => {
  const result = proof(1);
  assert.equal(result.anchor.index, 14);
  assert.equal(result.write.index, 72);
  assert.equal(result.balances.quote, '1115414291686');
  assert.equal(result.trace.find(({slot}) => slot === 481187623).touches[0].err.InstructionError[0], 6);
});

test('broken finalized parent linkage or missing historical balance leaves reserves unknown', () => {
  const broken = load(2);
  broken.calls.find((call) => call.method === 'getBlock' && call.params[0] === 481139791).result.previousBlockhash = 'changed';
  assert.match(proof(2, broken).gap, /does not link/);
  const missing = load(1);
  missing.calls.filter((call) => call.method === 'getTransaction').at(-1).result.meta.postTokenBalances = [];
  assert.match(proof(1, missing).gap, /metadata/);
});

test('QOGE alternate stays indeterminate when neither endpoint supplies same-slot ordering', () => {
  const row = original[0];
  const captures = [load(0), load(0, 'archive')];
  assert.equal(fromHistory(row, row.capture.config.pools[0], captures).balances.quote, '4');
  const alternate = fromHistory(row, row.capture.config.pools[1], captures);
  assert.match(alternate.gap, /9 tied successful writes/);
  assert.equal(alternate.slot, 481195649);
  assert.deepEqual(alternate.attempts.map(({http}) => http), [429, 429]);
});
