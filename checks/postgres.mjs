import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {cluster} from './cluster.mjs';
import {harness} from './simulation.mjs';

test('public API, real Postgres, simulated Telegram',()=>cluster(async pool=>{
 const {handle,origin,calls,config,start,hook,message,callback}=harness(pool);
 const ask=async(cookie,path,body,host=origin)=>{
  const r=await handle(new Request(origin+'/api/demo/'+path,{method:body?'POST':'GET',
    headers:{origin:host,cookie,'content-type':'application/json'},body:JSON.stringify(body)}));
  return {cookie:r.headers.get('set-cookie')?.split(';')[0],status:r.status,...await r.json()};
 };
 assert.equal((await ask('','session',{})).status,503);
 await pool.query('UPDATE gt_control SET enabled=true');
 assert.equal((await ask('','session',{},'https://other.invalid')).status,403);
 assert.equal((await handle(new Request(origin+'/api/telegram/webhook',{method:'POST',body:'{}'}))).status,403);
 const visitor=async chat=>{
  const {cookie}=await ask('','session',{});
  const {link}=await ask(cookie,'pair',{});
  const code=await start(chat,link);
  assert.ok(code);
  assert.equal((await ask(cookie,'confirm',{code})).connected,true);
  assert.equal((await ask(cookie,'confirm',{code})).status,400);
  return cookie;
 };
 const [a,b]=await Promise.all([visitor(11),visitor(22)]);
 const run={key:randomUUID()};
 const [x,y,z]=await Promise.all([a,a,b].map(c=>ask(c,'investigations',run)));
 assert.ok(x.id);
 assert.equal(x.id,y.id);
 assert.notEqual(x.id,z.id);
 assert.equal(calls.filter(c=>c.reply_markup).length,2);
 const path='incidents/'+x.incident.id;
 assert.equal((await ask(b,path)).status,404);
 assert.equal((await ask(b,'investigations/'+x.id)).status,404);
 assert.equal((await ask(b,path+'/recover',{})).status,404);
 assert.equal((await ask(a,path+'/recover',{})).status,409);
 assert.equal((await ask(a,'investigations',{key:randomUUID()})).status,429);
 const mid=calls.findIndex(c=>c.chat_id==='11'&&c.reply_markup)+1;
 await hook(callback(11,mid,22));
 await hook(callback(22,mid));
 const wrong=callback(11,mid);
 wrong.callback_query.message.message_id++;
 await hook(wrong);
 assert.equal((await ask(a,path)).incident.acknowledgedAt,null);
 await hook(message(11,'/help'),105);
 await hook(callback(11,mid),105);
 assert.equal((await ask(a,path)).incident.acknowledgedAt,null,'duplicate update cannot be reused for a new action');
 const send=config.send;
 config.send=async(m,d)=>m==='editMessageText'?{ok:false,error_code:400}:send(m,d);
 await hook(callback(11,mid),101);
 const first=(await ask(a,path)).incident;
 assert.ok(first.acknowledgedAt);
 assert.equal(first.status,'open');
 config.send=send;
 await hook(callback(11,mid),101);
 await hook(callback(11,mid));
 assert.equal((await ask(a,path)).incident.acknowledgedAt,first.acknowledgedAt);
 assert.ok(calls.some(c=>c.method==='editMessageText' && c.message_id===mid && !c.reply_markup.inline_keyboard.length));
 assert.equal((await ask(b,'investigations/'+z.id)).incident.acknowledgedAt,null);
 for(const r of await Promise.all([1,2].map(()=>ask(a,path+'/recover',{})))){
  assert.equal(r.incident.status,'resolved');
  assert.equal(r.evidence.length,2);
 }
 await ask(a,'disconnect',{});
 assert.equal((await ask(a,path)).status,401);
 await hook(message(22,'/disconnect'));
 assert.equal((await ask(b,'session')).status,401);
 const c=await visitor(11);
 config.send=async()=>{throw Error('ambiguous')};
 const u=await ask(c,'investigations',{key:randomUUID()});
 assert.equal(u.delivery,'uncertain');
 assert.equal((await ask(c,'deliveries/'+u.id+'/retry',{})).status,409);
 config.send=send;
 const d=await visitor(33);
 config.send=async()=>({ok:false,error_code:429,parameters:{retry_after:45}});
 const f=await ask(d,'investigations',{key:randomUUID()});
 assert.equal(f.delivery,'retryable_failure');
 assert.equal((await ask(d,'deliveries/'+f.id+'/retry',{})).status,409);
 await pool.query("UPDATE gt_runs SET due=now()-interval '5 seconds'");
 config.send=send;
 assert.equal((await ask(d,'deliveries/'+f.id+'/retry',{})).delivery,'accepted');
 await pool.query("UPDATE gt_sessions SET expires=now()-interval '1 hour'");
 assert.equal((await ask(c,'session')).status,401);
 assert.equal((await handle(new Request(origin+'/api/internal/cleanup',{headers:{authorization:'Bearer cleanup'}}))).status,200);
 assert.equal((await pool.query('SELECT * FROM gt_sessions')).rowCount,0);
}));

test('pairing boundaries, interrupted sends, early callbacks and rollback',()=>cluster(async pool=>{
 const {handle,origin,hook,calls,config,message,start,callback}=harness(pool);
 const req=async(cookie,route,data={})=>{
  const res=await handle(new Request(origin+'/api/demo/'+route,{method:'POST',body:JSON.stringify(data),headers:{
   'content-type':'application/json',cookie,origin
  }}));
  return {http:res.status,cookie:res.headers.get('set-cookie')?.split(';')[0],...await res.json()};
 };
 await pool.query('UPDATE gt_control SET enabled=true');
 const a=(await req('','session')).cookie,b=(await req('','session')).cookie;
 const {link}=await req(a,'pair');
 const code=await start(121,link);
 assert.equal((await req(b,'confirm',{code})).http,400);
 await start(122,link);
 assert.ok(!calls.at(-1).text.includes(code));
 await pool.query("UPDATE gt_pairs SET expires=now()-interval '1 minute'");
 assert.equal((await req(a,'confirm',{code})).http,400);
 const bad=await start(121,(await req(a,'pair')).link);
 for(let i=0;i<5;i++)assert.equal((await req(a,'confirm',{code:'000000'})).http,400);
 assert.equal((await req(a,'confirm',{code:bad})).http,400);
 const c1=await start(121,(await req(a,'pair')).link),c2=await start(121,(await req(b,'pair')).link);
 const result=await Promise.all([req(a,'confirm',{code:c1}),req(b,'confirm',{code:c2})]);
 assert.equal(result.filter(r=>r.connected).length,1);
 const sid=result[0].connected?a:b;
 const prev=calls.length;
 await hook(message(121,'/help'),550);
 await hook(message(121,'/help'),550);
 assert.equal(calls.length,prev+1);
 assert.match(calls.at(-1).text,/disconnect/);
 assert.equal((await req(sid,'investigations',{key:randomUUID(),chat_id:'999'})).http,400);
 const key=randomUUID(),send=config.send;
 let early;
 config.send=async(method,data)=>{
  const result=await send(method,data);
  if(method==='sendMessage'){
   early=hook(callback(121,result.result.message_id));
   await new Promise(r=>setTimeout(r,60));
  }
  return result;
 };
 const run=await req(sid,'investigations',{key});
 assert.equal(run.delivery,'accepted');
 assert.equal((await early).status,200);
 assert.ok((await req(sid,'investigations',{key})).incident.acknowledgedAt);
 assert.equal((await req(sid,'investigations',{key})).id,run.id);
 await pool.query("UPDATE gt_runs SET created=now()-interval '2 minutes'");
 config.send=async()=>({ok:false,error_code:403});
 const perm=await req(sid,'investigations',{key:randomUUID()});
 assert.equal(perm.delivery,'permanent_failure');
 await pool.query("UPDATE gt_runs SET delivery='sending',due=now()-interval '1 minute' WHERE id=$1",[perm.id]);
 assert.equal((await req(sid,'deliveries/'+perm.id+'/retry')).http,409);
 await pool.query('UPDATE gt_control SET enabled=false');
 assert.equal((await req(sid,'investigations',{key})).http,503);
 const count=calls.length;
 await hook(message(121,'/status'));
 assert.equal(calls.length,count);
}));

test('crash after Telegram acceptance cannot resend or acknowledge an unproven message',()=>cluster(async pool=>{
 const {handle,origin,calls,start,ack}=harness(pool);
 await pool.query('UPDATE gt_control SET enabled=true');
 let cookie='';
 const call=async (path,data={})=>{
   const res=await handle(new Request(origin+'/api/demo/'+path,{method:'POST',headers:{cookie,origin,
     'content-type':'application/json'},body:JSON.stringify(data)}));
   cookie=res.headers.get('set-cookie')?.split(';')[0]??cookie;
   return {http:res.status,...await res.json()};
 };
 await call('session');
 const {link}=await call('pair');
 await call('confirm',{code:await start(41,link)});
 await pool.query(`ALTER TABLE gt_runs ADD CONSTRAINT interrupt_delivery CHECK (delivery<>'accepted')`);
 const key=randomUUID();
 assert.equal((await call('investigations',{key})).http,503);
 await pool.query("ALTER TABLE gt_runs DROP CONSTRAINT interrupt_delivery; UPDATE gt_runs SET due=now()-interval '1 minute'");
 await ack(41);
 const uncertain=await call('investigations',{key});
 assert.equal(uncertain.delivery,'uncertain');
 assert.equal(uncertain.incident.acknowledgedAt,null);
 assert.equal((await call('deliveries/'+uncertain.id+'/retry')).http,409);
 assert.equal(calls.filter(c=>c.reply_markup).length,1);
}));

test('restricted rehearsal admits only invited browsers and suppresses unsolicited bot replies',()=>cluster(async pool=>{
 await pool.query('UPDATE gt_control SET enabled=true');
 const {handle,origin,config,hook,message,calls}=harness(pool);
 config.invitation='A'.repeat(43);
 config.until=Date.now()+60000;
 const status=(cookie='')=>handle(new Request(origin+'/api/demo/status',{headers:{cookie}}));
 assert.equal((await status()).status,403);
 const enter=value=>handle(new Request(origin+'/api/demo/enter',{method:'POST',body:new URLSearchParams({invite:value})}));
 assert.equal((await enter('invalid')).status,403);
 const res=await enter(config.invitation);
 assert.equal(res.status,303);
 const cookie=res.headers.get('set-cookie').split(';')[0];
 assert.equal((await status(cookie)).status,200);
 await hook(message(88,'/help'));
 await hook(message(88,'/start invalid'));
 assert.equal(calls.length,0);
 config.until=Date.now()-1000;
 assert.equal((await status(cookie)).status,403);
}));

test('single-use guest invitation leaves existing owner access intact',()=>cluster(async pool=>{
 await pool.query('UPDATE gt_control SET enabled=true');
 const {handle,origin,config}=harness(pool);
 const guest='b'.repeat(32);
 config.guestHash=(await import('node:crypto')).createHash('sha256').update(guest).digest('hex');
 config.invitation='a'.repeat(43);
 config.until=Date.now()+60000;
 const enter=(invite,cookie='')=>handle(new Request(origin+'/api/demo/enter',{method:'POST',headers:{cookie,accept:'text/html'},body:new URLSearchParams({invite})}));
 const owner=await enter(config.invitation);
 const preview=await enter(guest,owner.headers.get('set-cookie').split(';')[0]);
 assert.equal(preview.status,409);
 assert.match(await preview.text(),/already has access/);
 const results=await Promise.all([enter(guest),enter(guest)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[303,409]);
 const cookie=res=>res.headers.get('set-cookie').split(';')[0];
 const visitor=cookie(results.find(r=>r.status===303));
 assert.notEqual(visitor,cookie(owner));
 assert.equal((await enter(guest,visitor)).status,303);
 assert.match(await (await enter(guest)).text(),/already been used/);
 const status=c=>handle(new Request(origin+'/api/demo/status',{headers:{cookie:c}}));
 assert.equal((await status(visitor)).status,200);
 config.guestHash=undefined;
 assert.equal((await status(visitor)).status,403);
 assert.equal((await status(cookie(owner))).status,200);
}));

test('hosted entry requires explicit public access and preserves rehearsal isolation',async t=>{
 const {default:api}=await import('../api/index.ts');
 const {Pool}=await import('@neondatabase/serverless');
 const origin='https://desk.invalid';
 const saved=process.env;
 t.after(()=>{process.env=saved});
 await cluster(async pool=>{
  await pool.query('UPDATE gt_control SET enabled=true');
  t.mock.method(Pool.prototype,'connect',()=>pool.connect());
  const request=async(overrides={},path='session',host=origin)=>{
   process.env={VERCEL_ENV:'production',GT_INTERACTIVE:'1',GT_OUTBOUND:'1',
    GT_BOT_USERNAME:'demo_bot',GT_BOT_TOKEN:'fixture',GT_DATABASE_URL:'postgres://localhost/test',
    GT_ORIGIN:origin,GT_SESSION_KEY:'k'.repeat(40),GT_WEBHOOK_SECRET:'s'.repeat(40),...overrides};
   try{
    return await api.fetch(new Request(origin+'/api/demo/'+path,{method:'POST',
     headers:{origin:host,'content-type':'application/json'},body:'{}'}));
   }finally{process.env=saved}
  };
  const open={GT_ACCESS_MODE:'public'};
  const restricted={GT_INVITATION:'i'.repeat(40),GT_REHEARSAL_UNTIL:String(Date.now()+60000)};
  assert.equal((await request()).status,403);
  assert.equal((await request(restricted)).status,403);
  for(const settings of [{...open,...restricted},{...open,GT_GUEST_HASH:'a'.repeat(64)},
    {GT_ACCESS_MODE:'typo'},{...open,VERCEL_ENV:'preview'},{...open,GT_INTERACTIVE:'0'}]){
   const r=await request(settings);
   assert.equal(r.headers.has('set-cookie'),false);
   assert.ok(r.status>=400);
  }
  assert.equal((await request(open,'session','https://other.invalid')).status,403);
  const fresh=await request(open);
  assert.equal(fresh.status,201);
  assert.deepEqual(await fresh.json(),{connected:false});
  assert.match(fresh.headers.get('set-cookie'),/HttpOnly; Secure/);
  await pool.query('UPDATE gt_control SET enabled=false');
  assert.equal((await request(open)).status,503);
 });
});

test('release pause quarantines unsent work, preserves accepted reviews and tolerates repetition',()=>cluster(async pool=>{
 const {readFileSync}=await import('node:fs');
 const {handle,origin,hook,message,calls}=harness(pool);
 await pool.query("UPDATE gt_control SET enabled=true");
 const binding=randomUUID();
 await pool.query("INSERT INTO gt_sessions(sid,binding,chat) VALUES('local',$1,'111')",[binding]);
 for(const status of ['pending','retryable_failure','sending','accepted']){
  await pool.query(`INSERT INTO gt_runs(id,binding,request,incident,state,evidence,delivery,message,ack)
    VALUES ($1,$2,$3,$4,'{}','[]',$4,CASE WHEN $4='accepted' THEN 1 END,CASE WHEN $4='accepted' THEN now() END)`,
    [randomUUID(),binding,randomUUID(),status]);
 }
 const pause=readFileSync(new URL('../judge/pause.sql',import.meta.url),'utf8');
 for(let attempt=0;attempt<2;attempt++){
  await pool.query(pause);
  const result=await pool.query('SELECT incident,delivery,ack IS NOT NULL AS reviewed FROM gt_runs ORDER BY incident');
  assert.deepEqual(result.rows.map(r=>[r.incident,r.delivery,r.reviewed]),[
   ['accepted','accepted',true],['pending','cancelled',false],['retryable_failure','cancelled',false],['sending','uncertain',false]
  ]);
  const r=await handle(new Request(origin+'/api/demo/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'}));
  assert.equal(r.status,503);
  assert.equal(r.headers.has('set-cookie'),false);
  await hook(message(111,'/help'));
  assert.equal(calls.length,0);
 }
}));

test('audience change refuses unsettled work and expires old sessions and pairing challenges',()=>cluster(async pool=>{
 const {expireRehearsal}=await import('../scripts/expire-rehearsal.mjs');
 const binding=randomUUID();
 await pool.query("INSERT INTO gt_sessions(sid,binding,chat) VALUES('local',$1,'111')",[binding]);
 await pool.query("INSERT INTO gt_pairs(sid,token) VALUES('local','fixture')");
 await pool.query("INSERT INTO gt_runs(id,binding,request,incident,state,evidence) VALUES($1,$2,$3,'fixture','{}','[]')",[randomUUID(),binding,randomUUID()]);
 const active=async()=> (await pool.query('SELECT (SELECT count(*) FROM gt_sessions WHERE expires>now()) + (SELECT count(*) FROM gt_pairs WHERE expires>now()) AS n')).rows[0].n;
 await assert.rejects(expireRehearsal(pool),/Unsettled/);
 assert.equal(await active(),'2');
 await pool.query("UPDATE gt_runs SET delivery='accepted',message=1,ack=now()");
 await expireRehearsal(pool);
 await expireRehearsal(pool);
 assert.equal(await active(),'0');
 assert.equal((await pool.query('SELECT 1 FROM gt_runs WHERE ack IS NOT NULL')).rowCount,1);
}));
