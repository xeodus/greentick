import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { rpcKeys } from '../backtest/assess.mjs';
import { replayCapture } from '../backtest/provider-capture.ts';
import { initPilot, currentState, recordDecision } from '../pilot-store.ts';
import { applyReplay, watchlistScope } from '../state.ts';
import { flushTelegram, pollTelegram } from '../telegram.ts';

const folder = new URL('../backtest/cohort-v2/holdout/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, folder)));
const rows = [4,5,6].map(i => JSON.parse(gunzipSync(readFileSync(new URL('rank-'+i+'.json.gz', folder)))));

test('holdout continues the frozen feeds and reconciles both withdrawal amounts in exact token units', () => {
  const lists = read('../watchlists.json').slice(15);
  const feeds = read('feeds.json');
  assert.equal(feeds.length, 16);
  const candidates = feeds.flatMap((feed,i) => {
    assert.equal(feed.trigger,lists[i].pools[0].address);
    assert.ok(feed.complete && feed.pages.at(-1).more === false);
    return feed.candidates.map(seed => ({list:lists[i],seed}));
  });
  assert.deepEqual(rows.map(r => r.candidate),candidates.slice(0,3));
  for (const {capture:{config,seed,responses},requests} of rows) {
    assert.ok(requests.length<=18);
    const tx = responses[rpcKeys.tx(seed.tx_hash)].body.result;
    const event = Object.entries(responses).find(([k])=>k.includes('/liquidity_events?'))[1].body.data[0];
    assert.equal(event.id,seed.sourceId);
    for (const side of ['base','quote']) {
      const mint = event.attributes[side+'_token_address'];
      const vault = mint === config.mint ? config.pools[0].tokenVault : config.pools[0].quoteVault;
      const index = tx.transaction.message.accountKeys.findIndex(k => k.pubkey === vault);
      const balance = phase => tx.meta[phase+'TokenBalances'].find(b => b.accountIndex === index && b.mint === mint).uiTokenAmount;
      const [whole, fraction=''] = event.attributes[side+'_token_amount'].split('.');
      const units = BigInt(whole+fraction.padEnd(balance('post').decimals,'0'));
      assert.equal(BigInt(balance('pre').amount)-BigInt(balance('post').amount),units);
    }
  }
});

test('independent labels reproduce before CLI comparison including the split-vault unknown', () => {
  const results = JSON.parse(execFileSync(process.execPath,['check.mjs'],{cwd:folder,encoding:'utf8'}));
  assert.deepEqual(results,read('results.json'));
  assert.deepEqual(results.map(r=>[r.label,r.verdict]),[
    ['indeterminate','unknown'],['confirmed_covered','coverage_maintained'],['confirmed_breach','coverage_failed']
  ]);
  for (const result of results.slice(1)) assert.equal(result.replayWrite,result.write);
});

test('historical holdout through simulated Telegram opens and acknowledges only PRINTER', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  initPilot(db);
  const sent = [];
  for (const {capture,cutoff} of rows) {
    const obs = await replayCapture(capture);
    const scope = watchlistScope(obs.provenance,obs.watchlist);
    const persist = outcome => recordDecision(db,scope,obs,outcome,capture.seed.tx_hash,cutoff,true);
    const result = applyReplay(db,obs,persist);
    if (result.incident) assert.equal(applyReplay(db,obs,persist).duplicate,true);
    await flushTelegram(db,scope,'123',async (_,body)=>{
      sent.push(body);
      return {message_id:1234};
    },cutoff);
    if (result.incident) {
      const data = sent[0].reply_markup.inline_keyboard[0][0].callback_data;
      await pollTelegram(db,scope,'123',async method=>method==='getUpdates' ?
        [{update_id:1,callback_query:{id:'test',data,message:{chat:{type:'private',id:123}}}}] : true,
        obs.watchlist.name,cutoff+30);
      assert.equal(currentState(db,scope).incidents[0].status,'open');
      assert.equal(db.prepare('SELECT incident FROM pilot_ack').get().incident,result.incident.id);
    }
  }
  assert.equal(sent.length,1);
  assert.match(sent[0].text,/PRINTER/);
  assert.match(sent[0].text,/Historical replay/);
});

test('supplement confirms a token-only balance change after one lamport remained in the quote vault', async () => {
  const {calls} = read('split-transactions.json');
  const {capture,cutoff} = rows[0];
  const {config} = capture;
  const [pool] = config.pools;
  const [later,joint] = calls.map(call=>call.result);
  const refs = [pool.tokenVault,pool.quoteVault].map(vault=>Object.entries(capture.responses)
    .find(([key])=>key.startsWith('["getSignaturesForAddress","'+vault+'"'))[1].body.result
    .filter(r=>r.err===null && r.blockTime<=cutoff && r.slot>=joint.slot));
  assert.deepEqual(refs.map(list=>list.map(r=>r.slot)),[[481160902,481160022],[481160022]]);
  for (const [i,tx] of [later,joint].entries()) {
    const ref = refs[i][0];
    assert.equal(calls[i].params[1].commitment,'finalized');
    assert.equal(tx.meta.err,null);
    assert.equal(tx.transaction.signatures[0],ref.signature);
    assert.equal(tx.slot,ref.slot);
    assert.equal(tx.blockTime,ref.blockTime);
  }
  function amount(tx,vault,phase) {
    const idx = tx.transaction.message.accountKeys.findIndex(k=>k.pubkey===vault && k.writable===true);
    assert.ok(idx>=0);
    const entries = tx.meta[phase+'TokenBalances'].filter(b=>b.accountIndex===idx);
    assert.equal(entries.length,1);
    const [entry]=entries;
    assert.equal(entry.owner,pool.address);
    assert.equal(entry.mint,vault===pool.tokenVault?config.mint:read('../protocol.json').quoteMint);
    assert.equal(entry.uiTokenAmount.decimals,vault===pool.tokenVault?config.tokenDecimals:9);
    return entry.uiTokenAmount.amount;
  }
  assert.equal(amount(joint,pool.quoteVault,'post'),'1');
  assert.equal(amount(joint,pool.tokenVault,'post'),'5756115882');
  assert.equal(amount(later,pool.tokenVault,'pre'),'5756115882');
  assert.equal(amount(later,pool.tokenVault,'post'),'1383496');
  assert.ok(!later.transaction.message.accountKeys.some(k=>k.pubkey===pool.quoteVault));
  assert.equal(read('results.json')[0].verdict,'unknown');
});
