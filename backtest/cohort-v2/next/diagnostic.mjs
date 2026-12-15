// Follow-up only. No changes to the frozen three-event evaluation.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { rpcSession } from '../cutoff-proof/rpc.mjs';
import { savedHistories } from '../cutoff-proof/capture.mjs';
import { balances } from '../../assess.mjs';
const path = file => new URL(file,import.meta.url);
const row = JSON.parse(gunzipSync(readFileSync(path('rank-9.json.gz'))));
const pool = row.capture.config.pools[0];
const {mint,tokenDecimals} = row.capture.config;
const file = path('brok-supplement.json');
const [quotes,tokens] = savedHistories(row,pool).map(h=>h.pages[0].filter(r=>r.err===null && r.blockTime<=row.cutoff));
const slot = quotes[0].slot;
const last = block => block.touches.findLast(t=>t.err===null && t.writable.includes(pool.quoteVault));
if (process.argv.includes('--fetch') && !existsSync(file)) {
  const s = rpcSession('Solana public mainnet', 'https://api.mainnet-beta.solana.com',3,32);
  const b = await s.block(slot,[pool.quoteVault,pool.tokenVault]);
  if (b && last(b)) {
    await s.transaction(last(b).signature);
    await s.transaction(tokens[0].signature);
  }
  if (s.calls.length===3 && s.calls.every(c=>c.result)) s.save(file);
}
const [block,joint,later] = JSON.parse(readFileSync(file)).calls.map(c=>c.result);
assert.deepEqual(block.missingMetadata,[]);
assert.equal(block.blockTime,quotes[0].blockTime);
assert.equal(block.touches.filter(t=>t.err===null && t.writable.includes(pool.quoteVault)).length,2);
for (const ref of quotes.filter(q=>q.slot===slot)) {
  assert.ok(block.touches.some(t=>t.signature===ref.signature && t.err===null && t.writable.includes(pool.quoteVault)));
}
const chosen = last(block);
assert.ok(chosen.writable.includes(pool.tokenVault));
for (const [tx,ref] of [[joint,quotes.find(q=>q.signature===chosen.signature)],[later,tokens[0]]]) {
  assert.equal(tx.transaction.signatures[0],ref.signature);
  assert.equal(tx.meta.err,null);
  assert.equal(tx.slot,ref.slot);
  assert.equal(tx.blockTime,ref.blockTime);
}
assert.ok(later.slot>slot && !later.transaction.message.accountKeys.some(k=>k.pubkey===pool.quoteVault));
const post=balances(joint,pool,mint,tokenDecimals,'post');
function units(phase) {
  const i=later.transaction.message.accountKeys.findIndex(k=>k.pubkey===pool.tokenVault && k.writable);
  const b=later.meta[phase+'TokenBalances'].find(b=>b.accountIndex===i && b.mint===mint && b.owner===pool.owner);
  assert.equal(b.uiTokenAmount.decimals,tokenDecimals);
  return b.uiTokenAmount.amount;
}
assert.equal(post.token,units('pre'));
console.log({slot,index:chosen.index,signature:chosen.signature,post,laterTokenUnits:units('post')});
