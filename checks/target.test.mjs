import { test } from 'node:test';
import assert from 'node:assert/strict';
import { disabled } from './disabled.mjs';
test('disabled check rejects missing and submitted hosts before any request', async () => {
  for (const host of [
    undefined,
    'https://greentick-rehearsal.vercel.app',
    'https://greentick-wine.vercel.app',
  ]) {
    let calls = 0;
    await assert.rejects(
      disabled(host, () => {
        calls++;
        throw Error('unexpected request');
      }),
      /GT_TEST_ORIGIN/,
    );
    assert.equal(calls, 0);
  }
});
