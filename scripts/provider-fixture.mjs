import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const load = (name) => JSON.parse(readFileSync(new URL('../' + name, import.meta.url)));
export const capture = load('gate-1-rpc.json');
export const event = load('gate-1-events.json');
export const cutoff = Date.parse(capture.cutoff) / 1000;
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

export function providerFixture() {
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
