import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { captureEvent, materiality } from '../evidence.mjs';
import { fromAnchor, fromHistory } from '../cutoff-proof/verify.mjs';
import { projectBlock } from '../cutoff-proof/rpc.mjs';
import { savedHistories } from '../cutoff-proof/capture.mjs';
import { rpcKeys, response, tradeUrl, verifyTrigger } from '../../assess.mjs';

const path = name => new URL(name, import.meta.url);
const read = name => JSON.parse(readFileSync(path(name)));
const save = (name, value) => writeFileSync(path(name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
for (const line of readFileSync(path('freeze.sha256'),'utf8').trim().split('\n')) {
  const [hash, file] = line.split('  ');
  assert.equal(createHash('sha256').update(readFileSync(path('../'+file))).digest('hex'), hash, file);
}
const {candidates, blocked} = read('selection.json');
const feeds = read('feeds.json');
assert.equal(blocked,null);
assert.equal(candidates.length,3);
const { quoteMint, minQuoteLamports } = read('../protocol.json');
const start = row => Date.parse(row.capture.seed.block_timestamp)/1000;
const tradeKey = row => tradeUrl(row.capture.config.pools[0].address,start(row),row.cutoff);
function qualifying(row) {
  const {config,seed} = row.capture;
  const page = response(row.capture,tradeKey(row));
  if (!Array.isArray(page?.data)) return;
  return page.data.map(r=>r.attributes).filter(t => t?.is_anomalous === false &&
    /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(t.tx_hash) && Number.isSafeInteger(t.block_number) &&
    t.block_number > seed.block_number && Date.parse(t.block_timestamp)/1000 > start(row) &&
    Date.parse(t.block_timestamp)/1000 <= row.cutoff && /^\d+(\.\d+)?$/.test(t.volume_in_usd) &&
    /[1-9]/.test(t.volume_in_usd) &&
    [t.from_token_address,t.to_token_address].sort().join('/') === [quoteMint,config.mint].sort().join('/'))
    .sort((a,b)=>b.block_number-a.block_number)[0];
}

async function supplement(row, call, head) {
  const [pool] = row.capture.config.pools;
  const vaults = [pool.quoteVault,pool.tokenVault];
  for (const vault of vaults) await call(rpcKeys.vault(vault,head));
  await call(tradeKey(row));
  const writes = savedHistories(row,pool).map(h=>h.pages.flat().filter(t=>t.err===null && t.blockTime<=row.cutoff));
  const block = async slot => (await call(JSON.stringify(['getBlock',slot,{commitment:'finalized',encoding:'jsonParsed',
    transactionDetails:'accounts',rewards:false,maxSupportedTransactionVersion:1}]),
    body=>({result:projectBlock(body.result,vaults)})))?.result;
  const last = b => b?.touches?.findLast(t=>t.err===null)?.signature;
  if (writes.every(w=>w.length)) {
    const slot = writes[0][0].slot;
    if (slot !== writes[1][0].slot || writes[0][0].blockTime < start(row)) return;
    const id = writes.some(w=>w[1]?.slot===slot) ? last(await block(slot)) : writes[0][0].signature;
    if (id) await call(rpcKeys.tx(id));
    return;
  }
  const trade = qualifying(row);
  if (!trade) return;
  await call(rpcKeys.tx(trade.tx_hash));
  const slots = (await call(JSON.stringify(['getBlocksWithLimit',trade.block_number,12,{commitment:'finalized'}])))?.result;
  if (!Array.isArray(slots) || slots[0]!==trade.block_number) return;
  let id;
  for (const slot of slots.slice(0,12)) {
    const b = await block(slot);
    if (!b || b.blockTime > row.cutoff) break;
    id = last(b) ?? id;
    if (id) await call(rpcKeys.tx(id));
  }
}

function independent(row) {
  const {capture,candidate,cutoff} = row;
  const {seed,config} = capture;
  assert.deepEqual(candidate.seed,seed);
  assert.equal(cutoff,start(row)+300);
  const event = Object.entries(capture.responses).find(([k])=>k.includes('/liquidity_events?'))?.[1].body?.data?.[0];
  const amount = materiality(event?.attributes,seed,config.mint);
  const base = {token:config.name,signature:seed.tx_hash,source:seed.sourceId,withdrawal:seed.block_timestamp,
    cutoff:new Date(cutoff*1000).toISOString(),usd:seed.volume_in_usd,amount,requests:row.requests.length};
  const pool = config.pools[0];
  const gap = amount.gap || (!pool && 'Missing trigger identity') || verifyTrigger(capture);
  if (gap) return {...base,label:'indeterminate',gap};
  const calls = Object.entries(capture.responses).filter(([k])=>k.startsWith('[')).map(([k,v])=>{
    const [method,...params]=JSON.parse(k);
    return {method,params,result:v.body?.result,http:v.status??200};
  });
  const trade = qualifying(row);
  let proof = fromHistory(row,pool,[{calls}]);
  if (proof.gap && trade && calls.some(c=>c.method==='getBlocksWithLimit')) proof = fromAnchor(row,pool,trade,{calls});
  const result = {...base,pool,trade,proof};
  if (!proof.balances || proof.write.slot < seed.block_number ||
      (proof.write.slot === seed.block_number && proof.write.signature !== seed.tx_hash && proof.write.index == null)) {
    return {...result,label:'indeterminate',gap:proof.gap??'Unverified withdrawal order'};
  }
  const low = BigInt(proof.balances.quote)<BigInt(minQuoteLamports) || BigInt(proof.balances.token)===0n;
  const page = response(capture,tradeKey(row));
  const empty = page?.meta?.next_cursor===null && Array.isArray(page.data) && !page.data.length;
  return {...result,label:low || empty ? 'confirmed_breach' : trade ? 'confirmed_covered' : 'indeterminate',
    gap:low || empty || trade ? null : 'Trade interval incomplete or inconclusive'};
}

const rows = [];
for (const [i,candidate] of candidates.entries()) {
  assert.equal(candidate.list.pools.length,1);
  const file = path('rank-'+(i+4)+'.json.gz');
  if (process.argv.includes('--fetch') && !existsSync(file)) {
    const row = await captureEvent(candidate,feeds,supplement);
    writeFileSync(file,gzipSync(JSON.stringify(row)),{flag:'wx'});
    console.log(i+4,row.requests.map(r=>[r.method,r.http,r.rpcError??r.error??''].join('/')).join(' '));
  }
  const row = JSON.parse(gunzipSync(readFileSync(file)));
  assert.deepEqual(row.candidate,candidate);
  rows.push(row);
}
const labels = rows.map(independent);
if (process.argv.includes('--freeze')) save('labels.json',labels);
assert.deepEqual(JSON.parse(JSON.stringify(labels)),read('labels.json'));
if (!process.argv.includes('--freeze')) {
  const {run} = await import('../cutoff-proof/integrated.mjs');
  const results = rows.map(({capture},i)=>{
    const {token,signature,cutoff,usd,label,gap,proof} = labels[i];
    const observed = capture.config.pools.length ? run(capture) : null;
    return {token,signature,cutoff,usd,label,gap,quote:proof?.balances?.quote,write:proof?.write?.signature,
      verdict:observed?.decision,reason:observed?.reason,transition:observed?.transition,
      replayWrite:observed?.pools[0].reserve?.signature};
  });
  console.log(JSON.stringify(results,null,2));
}
