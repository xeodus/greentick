import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, formatAmount, decodeRule } from './rule';
test('mUSDC input is exact in raw six-decimal units', () => {
  assert.equal(parseAmount('12.000001'), 12000001n);
  assert.equal(formatAmount(12000001n), '12.000001');
  for (const invalid of ['1e1', '-1', '0', '0.0000001', '3.']) assert.throws(() => parseAmount(invalid));
});
test('rejects different account types and truncated data before use', () => {
  assert.throws(() => decodeRule(new Uint8Array(256)));
  assert.throws(() => decodeRule(Buffer.from('26d2efb155b80a2c', 'hex')));
});
