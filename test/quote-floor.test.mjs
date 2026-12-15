import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import { run } from '../backtest/cohort-v2/cutoff-proof/integrated.mjs';
import { rpcKeys } from '../backtest/assess.mjs';

const read = name => readFileSync(new URL('../backtest/cohort-v2/holdout/'+name,import.meta.url));
function split() {
  const {capture} = JSON.parse(gunzipSync(read('rank-4.json.gz')));
  for (const {method,params,result} of JSON.parse(read('split-transactions.json')).calls) {
    capture.responses[JSON.stringify([method,...params])] = {body:{result}};
  }
  return capture;
}
test('policy v2 disqualifies the verified trigger on the Starknet quote floor alone',()=>{
  const result = run(split());
  assert.equal(result.decision,'coverage_failed');
  assert.equal(result.transition,'opened');
  assert.equal(result.pools[0].reserve,null);
  assert.equal(result.pools[0].quoteFailure.quoteLamports,'1');
  assert.match(result.brief,/0\.000000001 WSOL/);
});

test('split evidence fails closed on ties, missing history, missing balance, wrong owner or floor equality',()=>{
  for (const fault of ['tie','history','missing','owner','floor','other pool']) {
    const c = split();
    const pool = c.config.pools[0];
    const rows = c.responses[rpcKeys.vault(pool.quoteVault,c.responses[rpcKeys.head].body.result)].body.result;
    const latest = rows.find(r=>r.slot===481160022);
    const tx = c.responses[rpcKeys.tx(latest.signature)].body.result;
    const balance = tx.meta.postTokenBalances.find(b=>tx.transaction.message.accountKeys[b.accountIndex].pubkey===pool.quoteVault);
    if (fault==='tie') rows.splice(rows.indexOf(latest),0,{...latest,signature:'A'.repeat(88)});
    if (fault==='history') rows.splice(rows.indexOf(latest)+1);
    if (fault==='missing') tx.meta.postTokenBalances=[];
    if (fault==='owner') balance.owner='wrong';
    if (fault==='floor') balance.uiTokenAmount.amount='10000000000';
    if (fault==='other pool') c.config.pools.push(JSON.parse(read('labels.json'))[2].pool);
    assert.equal(run(c).decision,'unknown',fault);
  }
});

test('BROK regression requires a complete ordered block for the tied quote transaction',()=>{
  const file = name => readFileSync(new URL('../backtest/cohort-v2/next/'+name,import.meta.url));
  const {capture} = JSON.parse(gunzipSync(file('rank-9.json.gz')));
  assert.equal(run(capture).decision,'unknown');
  const {calls}=JSON.parse(file('brok-supplement.json'));
  for (const {method,params,result} of calls) capture.responses[JSON.stringify([method,...params])] = {body:{result}};
  const result=run(capture);
  assert.equal(result.decision,'coverage_failed');
  assert.equal(result.pools[0].quoteFailure.quoteLamports,'51');
  assert.equal(result.pools[0].quoteFailure.order.write.index,139);
  const block=calls[0].result;
  block.missingMetadata.push(0);
  assert.equal(run(capture).decision,'unknown');
  block.missingMetadata=[];
  block.touches.pop();
  assert.equal(run(capture).decision,'unknown');
});

test('frozen ranks seven through nine reproduce independently of the BROK fix',async()=>{
  const {execFileSync}=await import('node:child_process');
  const cwd=new URL('../backtest/cohort-v2/next/',import.meta.url);
  const rows=JSON.parse(execFileSync(process.execPath,['check.mjs'],{cwd}));
  assert.deepEqual(rows,JSON.parse(readFileSync(new URL('results.json',cwd))));
  assert.deepEqual(rows.map(r=>[r.label,r.decision]),[
    ['confirmed_covered','coverage_maintained'],['confirmed_breach','coverage_failed'],['indeterminate','unknown']
  ]);
  execFileSync(process.execPath,['diagnostic.mjs'],{cwd});
});
