import type { Signature } from './evidence.ts';

type Touch = { signature: string; index: number; writable: string[]; err: unknown };
type Block = {
  blockTime: number; parentSlot: number; blockhash: string; previousBlockhash: string;
  transactionCount: number; missingMetadata: number[]; touches: Touch[];
};
type Api = {
  rpc(method: string, params: unknown[]): Promise<any>;
  block(slot: number, vaults: string[]): Promise<Block>;
};
type Write = Signature & { index: number };
export type OrderedProof = { write: Write; blocks: {slot: number; hash: string; time: number}[] };
const id = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
function requireProof(ok: unknown): asserts ok {
  if (!ok) throw Error('Incomplete or conflicting finalized vault order at cutoff.');
}

// Only the offline capture adapter can supply pre-projected block records.
export function projectBlock(raw: any, vaults: string[]): Block {
  requireProof(Array.isArray(raw?.transactions));
  const touches: Touch[] = [];
  for (const [index, entry] of raw.transactions.entries()) {
    const keys = entry?.transaction?.accountKeys ?? entry?.transaction?.message?.accountKeys;
    const signature = entry?.transaction?.signatures?.[0];
    requireProof(Array.isArray(keys) && keys.length && id.test(signature) && entry.meta?.err !== undefined);
    const writable: string[] = [];
    for (const key of keys) {
      requireProof(typeof key?.pubkey === 'string' && typeof key.writable === 'boolean');
      if (key.writable && vaults.includes(key.pubkey)) writable.push(key.pubkey);
    }
    if (writable.length) touches.push({ index, signature, writable, err: entry.meta.err });
  }
  const {blockTime, parentSlot, blockhash, previousBlockhash} = raw;
  return {blockTime, parentSlot, blockhash, previousBlockhash, transactionCount: raw.transactions.length,
    missingMetadata: [], touches};
}

export const blockOptions = { commitment: 'finalized', encoding: 'jsonParsed', transactionDetails: 'accounts',
  rewards: false, maxSupportedTransactionVersion: 1 };

async function ordered(api: Api, vaults: string[], slot: number) {
  const block = await api.block(slot, vaults);
  requireProof(Number.isSafeInteger(block.blockTime) && Number.isSafeInteger(block.parentSlot) &&
    block.parentSlot < slot && typeof block.blockhash === 'string' && block.blockhash &&
    typeof block.previousBlockhash === 'string' && block.previousBlockhash &&
    Number.isSafeInteger(block.transactionCount) && block.transactionCount >= 0 &&
    Array.isArray(block.missingMetadata) && !block.missingMetadata.length && Array.isArray(block.touches));
  let previous = -1;
  for (const t of block.touches) {
    requireProof(Number.isSafeInteger(t.index) && t.index > previous && t.index < block.transactionCount &&
      id.test(t.signature) && t.err !== undefined && Array.isArray(t.writable) && t.writable.length &&
      t.writable.every(v => vaults.includes(v)));
    previous = t.index;
  }
  return block;
}

function last(block: Block, slot: number, vault: string): Write | undefined {
  const touch = block.touches.findLast(t => t.err === null && t.writable.includes(vault));
  if (touch) return {signature: touch.signature, slot, blockTime: block.blockTime, index: touch.index};
}

// Both finalized history prefixes extend strictly below the winning slot.
export async function resolveTie(api: Api, vaults: string[], rows: Signature[][], exact = false): Promise<OrderedProof> {
  const {slot, blockTime} = rows[0][0];
  const block = await ordered(api, vaults, slot);
  const write = last(block, slot, vaults[0]);
  requireProof(write && block.blockTime === blockTime && last(block, slot, vaults[1])?.index === write.index);
  for (const [i, vault] of vaults.entries()) {
    const ids = new Set(rows[i].filter(r => r.slot === slot && r.blockTime === blockTime).map(r => r.signature));
    if (exact) {
      const writes = block.touches.filter(t => t.err === null && t.writable.includes(vault));
      requireProof(ids.size === writes.length && new Set(writes.map(t => t.signature)).size === ids.size);
    }
    requireProof(block.touches.every(t => t.err !== null || !t.writable.includes(vault) || ids.has(t.signature)));
  }
  return {write, blocks: [{slot, hash: block.blockhash, time: blockTime}]};
}

// A busy vault can fill an entire history page after cutoff. Bound the fallback
// to twelve produced blocks including a linked, strictly later time boundary.
export async function fromTrade(api: Api, vaults: string[], anchor: Signature, cutoff: number): Promise<OrderedProof> {
  const slots = await api.rpc('getBlocksWithLimit', [anchor.slot, 12, {commitment:'finalized'}]);
  requireProof(Array.isArray(slots) && slots.length <= 12 && slots[0] === anchor.slot);
  const blocks: OrderedProof['blocks'] = [];
  const writes: (Write | undefined)[] = [];
  for (const slot of slots) {
    const prev = blocks.at(-1);
    requireProof(Number.isSafeInteger(slot) && (!prev || slot > prev.slot));
    const block = await ordered(api, vaults, slot);
    if (prev) {
      requireProof(block.parentSlot === prev.slot && block.previousBlockhash === prev.hash && block.blockTime >= prev.time);
    } else {
      requireProof(block.blockTime === anchor.blockTime && block.touches.some(t => t.signature === anchor.signature &&
        t.err === null && vaults.every(v => t.writable.includes(v))));
    }
    blocks.push({slot, hash: block.blockhash, time: block.blockTime});
    if (block.blockTime > cutoff) {
      const [write, token] = writes;
      requireProof(write && token && write.slot === token.slot && write.index === token.index);
      return {write, blocks};
    }
    for (const [i, vault] of vaults.entries()) writes[i] = last(block, slot, vault) ?? writes[i];
  }
  throw Error('Bounded block history did not cross the decision cutoff.');
}
