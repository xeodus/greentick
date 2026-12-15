import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { rpcKeys, response } from '../../assess.mjs';
import { rpcSession } from './rpc.mjs';

const here = new URL('./', import.meta.url);
export const original = JSON.parse(gunzipSync(readFileSync(new URL('../evidence.json.gz', here))));
export const report = JSON.parse(readFileSync(new URL('../report.json', here), 'utf8'));
const primary = process.env.GREENTICK_RPC_URL || 'https://api.mainnet-beta.solana.com';
const archive = process.env.GREENTICK_ARCHIVE_RPC_URL || 'https://solana.api.onfinality.io/public';
export const pathFor = (index, mode) => new URL(`./case-${index}-${mode}.json`, here);
const mode = process.argv.includes('--archive') ? 'archive' : 'primary';

export function savedHistories(row, pool) {
  const { capture } = row;
  const head = response(capture, rpcKeys.head)?.result;
  return [pool.quoteVault, pool.tokenVault].map((vault) => {
    const first = response(capture, rpcKeys.vault(vault, head))?.result ?? [];
    const before = first.at(-1)?.signature;
    const second = before ? response(capture, rpcKeys.vault(vault, head, before))?.result ?? [] : [];
    return { vault, head, headTime: response(capture, rpcKeys.blockTime(head))?.result, pages: second.length ? [first, second] : [first],
      before: second.length ? before : null };
  });
}

async function acquire(index, session) {
  const row = original[index];
  if (index !== 0) {
    const pool = row.capture.config.pools[0];
    const trade = report.rows[index].independent.pools[0].tradePage.firstQualifying;
    const vaults = [pool.quoteVault, pool.tokenVault];
    // The finalized trade is a candidate observation. Canonical blocks determine if it was superseded.
    const tx = await session.transaction(trade.tx_hash);
    if (!tx) return;
    const slots = await session.request('getBlocksWithLimit', [trade.block_number, 12, { commitment: 'finalized' }]);
    if (!Array.isArray(slots) || slots[0] !== trade.block_number) return;
    let latest;
    for (const slot of slots) {
      const block = await session.block(slot, vaults);
      if (!block || block.blockTime === null || block.blockTime > row.cutoff) break;
      if (block.touches) latest = block.touches.filter((touch) => touch.err === null).at(-1)?.signature ?? latest;
    }
    if (latest && latest !== trade.tx_hash) await session.transaction(latest);
  } else {
    for (const pool of row.capture.config.pools) {
      const histories = savedHistories(row, pool);
      const vaults = histories.map(({vault}) => vault);
      const latest = histories.map(({pages}) => pages.flat().find((entry) => entry.err === null && entry.blockTime <= row.cutoff));
      if (latest.some((entry) => !entry)) continue;
      const candidateSlots = [...new Set(latest.map(({slot}) => slot))];
      const ids = [];
      for (const slot of candidateSlots) {
        const block = await session.block(slot, vaults);
        if (!block?.touches) continue;
        for (const vault of vaults) {
          const last = block.touches.filter((touch) => touch.err === null && touch.writable.includes(vault)).at(-1);
          if (last) ids.push(last.signature);
        }
      }
      for (const signature of new Set(ids)) await session.transaction(signature);
    }
  }
}

if (import.meta.main) {
  const choice = Number(process.argv.find((arg) => /^[0-2]$/.test(arg)));
  if (!Number.isInteger(choice)) throw Error('Specify one frozen index (2, 1, 0).');
  const path = pathFor(choice, mode);
  if (existsSync(path)) throw Error('Capture already exists.');
  if (mode === 'archive' && !existsSync(pathFor(choice, 'primary'))) throw Error('Finish the primary attempt first.');
  const session = mode === 'archive' ? rpcSession(process.env.GREENTICK_ARCHIVE_RPC_URL ? 'authorized archive RPC' : 'OnFinality public archive-capable endpoint',
    archive, 12, 45) : rpcSession('current Solana RPC', primary, 18, 70);
  try {
    await acquire(choice, session);
  } finally {
    session.save(path);
  }
  console.log(JSON.stringify({ case: choice, source: session.source, calls: session.calls.map(({method,http,error,result}) =>
    ({method,http,error,slot: result?.slot,blockTime:result?.blockTime,vaultTouches:result?.touches?.length,slots:Array.isArray(result)?result.length:undefined})) }, null, 2));
}
