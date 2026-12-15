import {fork} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cluster} from './cluster.mjs';

test('public entry isolates concurrent visitors across process restarts and overlapping message IDs',()=>cluster(async pool=>{
  await pool.query('UPDATE gt_control SET enabled=true');
  const {password,port}=pool.options;
  const env={GT_DATABASE_URL:'postgres://postgres:'+password+'@127.0.0.1:'+port+'/postgres',
    GT_ORIGIN:'https://desk.invalid',VERCEL_ENV:'production',GT_ACCESS_MODE:'public',
    GT_INTERACTIVE:'1',GT_OUTBOUND:'1',GT_SESSION_KEY:randomUUID(),GT_WEBHOOK_SECRET:randomUUID(),
    GT_BOT_USERNAME:'demo_bot',GT_BOT_TOKEN:'fixture'};
  // Each batch starts a fresh process. Only Postgres and client cookies survive.
  async function batch(requests,status=200){
    const worker=fork(new URL('./entry-worker.mjs',import.meta.url),[],{env,execArgv:[],timeout:15000});
    let response;
    worker.once('message',data=>response=data);
    const exit=once(worker,'exit');
    worker.send(requests);
    assert.equal((await exit)[0],0);
    assert.deepEqual(response.results.map(r=>r.status),requests.map(()=>status));
    return response;
  }
  const users=[111,222];
  const sessions=await batch(users.map(()=>({path:'session',body:{}})),201);
  const ask=(i,path,body)=>({cookie:sessions.results[i].cookie,path,body});
  const links=await batch(users.map((_,i)=>ask(i,'pair',{})));
  let update=0;
  const hook=data=>({path:'webhook',body:{update_id:++update,...data}});
  const chat=id=>({id,type:'private'});
  const starts=await batch(users.map((id,i)=>hook({message:{from:{id},chat:chat(id),
    text:'/start '+new URL(links.results[i].data.link).searchParams.get('start')}})));
  const sent=(response,id)=>response.sends.find(s=>s.chat_id===String(id));
  await batch(users.map((id,i)=>ask(i,'confirm',{code:sent(starts,id).text.match(/\d{6}/)[0]})));
  const key=randomUUID();
  const run=users.map((_,i)=>ask(i,'investigations',{key}));
  const opened=await batch(run);
  assert.equal(opened.sends.length,2);
  const paths=opened.results.map(({data},i)=>{
    const alert=sent(opened,users[i]);
    assert.equal(alert.reply_markup.inline_keyboard[0][0].callback_data,'ack:'+data.incident.id);
    assert.equal(data.delivery,'accepted');
    return 'incidents/'+data.incident.id;
  });
  assert.notEqual(paths[0],paths[1]);
  const again=await batch(run);
  assert.equal(again.sends.length,0);
  assert.deepEqual(again.results.map(r=>r.data.id),opened.results.map(r=>r.data.id));
  const callback=(id,owner)=>hook({callback_query:{id:randomUUID(),from:{id},message:{message_id:42,chat:chat(id)},
    data:sent(opened,owner).reply_markup.inline_keyboard[0][0].callback_data}});
  const wrong=await batch(users.map((id,i)=>callback(id,users[1-i])));
  assert.equal(wrong.sends.filter(s=>s.method==='editMessageText').length,0);
  const read=users.map((_,i)=>ask(i,paths[i]));
  for(const r of (await batch(read)).results)assert.equal(r.data.incident.acknowledgedAt,null);
  const valid=users.map(id=>callback(id,id));
  const reviews=await batch(valid);
  assert.equal(reviews.sends.filter(s=>s.method==='editMessageText').length,2);
  const times=async()=> (await batch(read)).results.map(r=>r.data.incident.acknowledgedAt);
  const first=await times();
  assert.ok(first.every(Boolean));
  await batch(valid);
  assert.deepEqual(await times(),first);
  const denied=await batch(users.flatMap((_,i)=>[ask(i,paths[1-i]),ask(i,paths[1-i]+'/recover',{}),
    ask(i,'investigations/'+opened.results[1-i].data.id)]),404);
  for(const r of denied.results)assert.deepEqual(Object.keys(r.data),['error']);
  assert.equal(denied.sends.length,0);
  await batch([ask(0,paths[0]+'/recover',{})]);
  assert.deepEqual((await batch(read)).results.map(r=>r.data.incident.status),['resolved','open']);
  await batch([ask(0,'disconnect',{})]);
  await batch([read[0]],401);
  assert.equal((await batch([read[1]])).results[0].data.incident.status,'open');
}));
