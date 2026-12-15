import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { investigate, materialSeeds, provider } from '../live-evidence.ts';
import { activity, currentState, initPilot, recordDecision } from '../pilot-store.ts';
import { providerFixture, cutoff } from '../scripts/provider-fixture.mjs';
import { applyReplay, watchlistScope } from '../state.ts';
import { flushTelegram, pollTelegram, TelegramFailure } from '../telegram.ts';

test('provider investigation commits evidence and Telegram delivery together, retries after restart and scopes acknowledgement', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-pilot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let db = new DatabaseSync(join(dir, 'pilot.sqlite'));
  initPilot(db);
  const fixture = providerFixture();
  const api = provider(async (url, init) => {
    const rpc = init?.method === 'POST' ? JSON.parse(init.body) : null;
    const key = rpc ? JSON.stringify([rpc.method, ...rpc.params]) : url;
    return Response.json(fixture.responses[key]?.body);
  }, 'test-key');
  const { seeds } = materialSeeds(await api.events());
  const observation = await investigate(api, seeds[0], 'synthetic');
  const scope = watchlistScope(observation.provenance, observation.watchlist);
  const now = cutoff + 30;
  const persist = (outcome) => recordDecision(db, scope, observation, outcome, seeds[0].tx_hash, now, true);

  assert.throws(() => applyReplay(db, observation, (outcome) => {
    persist(outcome);
    throw Error('transaction test');
  }), /transaction test/);
  assert.equal(currentState(db, scope), null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pilot_outbox').get().n, 0);

  const opened = applyReplay(db, observation, persist);
  assert.equal(opened.transition, 'opened');
  assert.equal(activity(db, scope)[0].decision, 'coverage_failed');
  assert.equal(applyReplay(db, observation, persist).duplicate, true);
  await flushTelegram(db, scope, '123', async () => { throw new TelegramFailure(429, 20); }, now);
  assert.equal(db.prepare('SELECT due FROM pilot_outbox').get().due, now + 20);
  db.close();
  db = new DatabaseSync(join(dir, 'pilot.sqlite'));
  await flushTelegram(db, scope, '123', async (method, body) => {
    assert.equal(method, 'sendMessage');
    assert.equal(body.chat_id, '123');
    assert.match(body.text, /Synthetic fixture/);
    assert.match(body.text, new RegExp(opened.incident.id));
    return {message_id: 42};
  }, now + 20);
  assert.equal(db.prepare('SELECT telegram_id FROM pilot_outbox').get().telegram_id, 42);
  const ack = (id, update_id) => ({update_id, callback_query:{id: 'cb', data: `ack:${opened.incident.id}`, message:{chat:{id,type:'private'}}}});
  await pollTelegram(db, scope, '123', async (method) => {
    assert.equal(method, 'getUpdates');
    return [ack(456, 1)];
  }, 'IRENE', now);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pilot_ack').get().n, 0);
  await pollTelegram(db, scope, '123', async (method, body) => method === 'getUpdates' ?
    [ack(123, 2), ack(123, 3)] : assert.equal(body.text, 'Acknowledged'), 'IRENE', now);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pilot_ack').get().n, 1);
  assert.equal(currentState(db, scope).incidents[0].status, 'open');
  assert.equal(currentState(db, watchlistScope('live', observation.watchlist)), null);
  db.close();
});

test('scan history survives quiet and unavailable cycles and is scoped by watchlist', async t=>{
  const {recordScan}=await import('../pilot-store.ts');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  initPilot(db);
  for(const [scope,at,status] of [['a',10,'complete'],['a',70,'unavailable'],['b',70,'complete']]) {
    recordScan(db,scope,{attemptedAt:at,status,completeAt:10,detail:'',pending:0},false,scope);
  }
  assert.deepEqual(db.prepare('SELECT status FROM pilot_scans WHERE scope=? ORDER BY started').all('a')
    .map(r=>r.status),['complete','unavailable']);
});

test('private help describes the menu and rejects messages from another chat', async t=>{
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  initPilot(db);
  const replies = [];
  const command = (update_id,id,text) => ({update_id,message:{chat:{type:'private',id},text}});
  await pollTelegram(db,'demo','123',async (method,params)=>{
    if (method==='getUpdates') return [command(1,456,'/help'), command(2,123,'/help@GreenTickBot'), command(3,123,'/typo')];
    replies.push(params.text);
  },'Test',123);
  assert.equal(replies.length,2);
  for(const text of replies) {
    for(const command of ['help','status','incidents','recent','watchlist','start']) assert.ok(text.includes('/'+command));
    assert.match(text,/stays open/);
  }
});
