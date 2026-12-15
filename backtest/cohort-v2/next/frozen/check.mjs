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
const feeds = [...read('../holdout/feeds.json'), ...read('feeds.json')];
assert.equal(blocked,null);
assert.equal(candidates.length,3);
const { quoteMint, minQuoteLamports } = read('../protocol.json');
const start = row => Date.parse(row.capture.seed.block_timestamp)/1000;
const tradeKey = (row,pool) => tradeUrl(pool.address,start(row),row.cutoff);
function qualifying(row,pool) {
  const {config,seed} = row.capture;
  const page = response(row.capture,tradeKey(row,pool));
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
  for (const pool of row.capture.config.pools) await inspectPool(row, call, head, pool);
}
async function inspectPool(row,call,head,pool) {
  const vaults = [pool.quoteVault,pool.tokenVault];
  for (const vault of vaults) await call(rpcKeys.vault(vault,head));
  await call(tradeKey(row,pool));
  const writes = savedHistories(row,pool).map(h=>h.pages.flat().filter(t=>t.err===null && t.blockTime<=row.cutoff));
  const block = async slot => (await call(JSON.stringify(['getBlock',slot,{commitment:'finalized',encoding:'jsonParsed',
    transactionDetails:'accounts',rewards:false,maxSupportedTransactionVersion:1}]),
    body=>({result:projectBlock(body.result,vaults)})))?.result;
  const last = b => b?.touches?.findLast(t=>t.err===null)?.signature;
  if (writes.every(w=>w.length)) {
    const slot = writes[0][0].slot;
    if (writes[0][0].blockTime < start(row)) return;
    if (slot !== writes[1][0].slot) {
      await call(rpcKeys.tx(writes[0][0].signature));
      return;
    }
    const id = writes.some(w=>w[1]?.slot===slot) ? last(await block(slot)) : writes[0][0].signature;
    if (id) await call(rpcKeys.tx(id));
    return;
  }
  const trade = qualifying(row,pool);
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


function separateFailure(row,pool) {
  if (pool !== row.capture.config.pools[0]) return;
  const {seed} = row.capture;
  const histories = savedHistories(row,pool);
  const latest = [];
  for (const {head,headTime,pages} of histories) {
    const entries = pages[0];
    if (!Number.isSafeInteger(head) || !Number.isSafeInteger(headTime) || headTime <= row.cutoff ||
        !entries.length || entries.length>1000 || entries.at(-1).blockTime>=start(row) ||
        new Set(entries.map(r=>r.signature)).size!==entries.length ||
        !entries.every((r,i)=>r.confirmationStatus==='finalized' && Number.isSafeInteger(r.slot) &&
          Number.isSafeInteger(r.blockTime) && Object.hasOwn(r,'err') && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(r.signature) &&
          (!i || (entries[i-1].slot>=r.slot && entries[i-1].blockTime>=r.blockTime)))) return;
    const success = entries.filter(r=>r.err===null && r.blockTime<=row.cutoff);
    if (!success.some(r=>r.signature===seed.tx_hash && r.slot===seed.block_number && r.blockTime===start(row)) ||
        success[0].slot>head || (!latest.length && success[1]?.slot===success[0].slot)) return;
    latest.push(success[0]);
  }
  const [q,t] = latest;
  if (q.slot>=t.slot || (q.slot<=seed.block_number && q.signature!==seed.tx_hash)) return;
  const tx=response(row.capture,rpcKeys.tx(q.signature))?.result;
  if (tx?.meta?.err!==null || tx.slot!==q.slot || tx.blockTime!==q.blockTime ||
      tx.transaction?.signatures?.[0]!==q.signature) return;
  const keys=tx.transaction.message.accountKeys;
  const matches=tx.meta.postTokenBalances?.filter(b=>keys[b.accountIndex]?.pubkey===pool.quoteVault &&
    keys[b.accountIndex].writable===true);
  if (matches?.length!==1) return;
  const b=matches[0];
  if (b.owner===pool.owner && b.mint===quoteMint && b.uiTokenAmount.decimals===9 &&
      /^\d{1,20}$/.test(b.uiTokenAmount.amount) && BigInt(b.uiTokenAmount.amount)<BigInt(minQuoteLamports)) {
    return {write:q,tokenReference:t,quote:b.uiTokenAmount.amount};
  }
}

function assessPool(row,pool,calls) {
  const trade=qualifying(row,pool);
  const single=separateFailure(row,pool);
  if (single) return {pool,verdict:'fail',single};
  let proof=fromHistory(row,pool,[{calls}]);
  if (proof.gap && trade && calls.some(c=>c.method==='getBlocksWithLimit' && c.params[0]===trade.block_number)) {
    proof=fromAnchor(row,pool,trade,{calls});
  }
  const {seed}=row.capture;
  if (!proof.balances || proof.write.slot<seed.block_number ||
      (proof.write.slot===seed.block_number && proof.write.signature!==seed.tx_hash && proof.write.index==null)) {
    return {pool,trade,proof,verdict:'unknown',gap:proof.gap??'Unverified order'};
  }
  const low=BigInt(proof.balances.quote)<BigInt(minQuoteLamports) || BigInt(proof.balances.token)===0n;
  const page=response(row.capture,tradeKey(row,pool));
  const empty=page?.meta?.next_cursor===null && Array.isArray(page.data) && !page.data.length;
  const verdict=low || empty ? 'fail' : trade ? 'pass' : 'unknown';
  return {pool,trade,proof,verdict,gap:verdict==='unknown'?'Trade interval incomplete':null};
}

function independent(row) {
  const {capture,candidate,cutoff}=row;
  const {seed,config}=capture;
  assert.deepEqual(candidate.seed,seed);
  assert.equal(cutoff,start(row)+300);
  assert.ok(row.requests.length<=18);
  const event=Object.entries(capture.responses).find(([k])=>k.includes('/liquidity_events?'))?.[1].body?.data?.[0];
  const amount=materiality(event?.attributes,seed,config.mint);
  const base={token:config.name,signature:seed.tx_hash,source:seed.sourceId,withdrawal:seed.block_timestamp,
    cutoff:new Date(cutoff*1000).toISOString(),usd:seed.volume_in_usd,amount,requests:row.requests.length};
  const gap=amount.gap || (!config.pools.length && 'Missing trigger identity') || verifyTrigger(capture);
  if (gap) return {...base,label:'indeterminate',gap};
  const tx=response(capture,rpcKeys.tx(seed.tx_hash)).result;
  for (const side of ['base','quote']) {
    const mint=event.attributes[side+'_token_address'];
    const vault=mint===quoteMint?config.pools[0].quoteVault:config.pools[0].tokenVault;
    const index=tx.transaction.message.accountKeys.findIndex(k=>k.pubkey===vault);
    const value=phase=>tx.meta[phase+'TokenBalances'].find(b=>b.accountIndex===index && b.mint===mint).uiTokenAmount;
    const [whole,frac='']=event.attributes[side+'_token_amount'].split('.');
    const units=BigInt(whole+frac.padEnd(value('post').decimals,'0'));
    if (BigInt(value('pre').amount)-BigInt(value('post').amount)!==units) {
      return {...base,label:'indeterminate',gap:'Withdrawal amounts disagree'};
    }
  }
  const calls=Object.entries(capture.responses).filter(([k])=>k.startsWith('[')).map(([k,v])=>{
    const [method,...params]=JSON.parse(k);
    return {method,params,result:v.body?.result,http:v.status??200};
  });
  const pools=config.pools.map(p=>assessPool(row,p,calls));
  const label=pools.some(p=>p.verdict==='pass')?'confirmed_covered':
    pools.length===candidate.list.pools.length && pools.every(p=>p.verdict==='fail')?'confirmed_breach':'indeterminate';
  return {...base,label,pools,gaps:row.acquisitionGaps};
}

const rows=[];
for (const [i,candidate] of candidates.entries()) {
  const file=path('rank-'+(i+7)+'.json.gz');
  if (process.argv.includes('--fetch') && !existsSync(file)) {
    const row=await captureEvent(candidate,feeds,supplement);
    writeFileSync(file,gzipSync(JSON.stringify(row)),{flag:'wx'});
    console.log(i+7,row.requests.map(r=>r.http??'failed'));
  }
  const row=JSON.parse(gunzipSync(readFileSync(file)));
  assert.deepEqual(row.candidate,candidate);
  rows.push(row);
}
const labels=rows.map(independent);
if (process.argv.includes('--freeze')) save('labels.json',labels);
assert.deepEqual(JSON.parse(JSON.stringify(labels)),read('labels.json'));
if (!process.argv.includes('--freeze')) {
  const {run}=await import('../cutoff-proof/integrated.mjs');
  const results=rows.map(({capture,candidate},i)=>{
    const {token,signature,cutoff,usd,label,gap,pools}=labels[i];
    const result=capture.config.pools.length===candidate.list.pools.length?run(capture):null;
    return {token,signature,cutoff,usd,label,gap:gap??pools?.map(p=>p.gap).filter(Boolean),
      baseline:'page',decision:result?.decision??'unknown',reason:result?.reason??'Missing pool identity',
      transition:result?.transition,writes:result?.pools.map(p=>p.reserve?.signature??p.quoteFailure?.signature)};
  });
  console.log(JSON.stringify(results,null,2));
}
