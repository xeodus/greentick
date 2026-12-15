import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {loadObservation} from '../evidence.ts';
import {applyReplay, watchlistScope} from '../state.ts';
import {operatorReport as report} from '../operator-report.ts';
import {initPilot, recordDecision, acknowledge} from '../pilot-store.ts';
import {flushTelegram} from '../telegram.ts';

test('both replay summaries explain the action before the sources',()=>{
  for (const name of ['irene','pump']) {
    const obs=loadObservation(undefined,name);
    const item=report(obs,applyReplay(':memory:',obs));
    assert.match(item.summary.reason,name==='pump'?/alternate.*Raydium/i:/both.*below.*10 WSOL/i);
    assert.ok(item.notification.includes(item.summary.reason));
  }
});

test('simulated alert only links to a challenged remote console and keeps the ID and first acknowledgement',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  initPilot(db);
  const obs=loadObservation(undefined,'irene');
  const scope=watchlistScope(obs.provenance,obs.watchlist);
  const result=applyReplay(db,obs,o=>recordDecision(db,scope,obs,o,'test',10,true));
  const id=result.incident.id;
  const origin='https://desk.example.com';
  for(const [url,status,link] of [[undefined,401,false],['https://localhost',401,false],['https://127.0.0.1',401,false],
    [origin,200,false],[origin,503,false],[origin,0,false],[origin,401,true]]) {
    let probes=0, body;
    t.mock.method(globalThis,'fetch',async (dest,init)=>{
      probes++;
      assert.equal(String(dest),origin+'/incidents/'+id);
      assert.equal(init.redirect,'error');
      assert.ok(!init.headers);
      if(!status) throw Error('offline');
      return new Response('',{status,headers:{'www-authenticate':'Basic realm="GreenTick", charset="UTF-8"'}});
    });
    db.exec("UPDATE pilot_outbox SET status='pending',attempts=0");
    await flushTelegram(db,scope,'123',async (_,payload)=>{body=payload;return {message_id:1}},10,url);
    t.mock.restoreAll();
    assert.equal(probes,url===origin?1:0);
    const buttons=body.reply_markup.inline_keyboard.flat();
    assert.equal(buttons.find(x=>x.url)?.url,link?origin+'/incidents/'+id:undefined);
    assert.equal(buttons[0].callback_data,'ack:'+id);
    assert.ok(body.text.includes(id));
    assert.ok(body.text.includes(report(obs,result).summary.reason));
  }
  assert.ok(acknowledge(db,scope,id,11));
  assert.ok(acknowledge(db,scope,id,12));
  assert.equal(db.prepare('SELECT time FROM pilot_ack').get().time,11);
});
