import {createHash,randomUUID} from 'node:crypto';
import type {Pool} from '@neondatabase/serverless';
import {digest,matches,token,reply,fail,enabled,transaction,allow,present,unavailable,type Config,type Session,type Run} from './store.ts';
import {example} from './engine.ts';
import {dispatch} from './delivery.ts';
import {webhook} from './webhook.ts';

const invalid=()=>fail(400,'Invalid request.');
const missing=()=>fail(404,'This incident is unavailable in this session. Disconnecting removes previous demo incidents.');
const limited=()=>fail(429,'Demo limit reached. Please wait before trying again.');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export async function handler(pool:Pool,cfg:Config,req:Request):Promise<Response>{
 try{
  const path=new URL(req.url).pathname;
  const post=req.method==='POST';
  if(path==='/api/internal/cleanup'){
    if(req.method!=='GET'||!cfg.cron||!matches(req.headers.get('authorization'),'Bearer '+cfg.cron))return fail(403,'Denied');
    await pool.query(`DELETE FROM gt_pairs WHERE expires<=now();
      DELETE FROM gt_sessions WHERE expires<=now();
      DELETE FROM gt_usage WHERE expires<=now();
      DELETE FROM gt_updates WHERE received<now()-interval '48 hours';
      UPDATE gt_runs SET delivery='uncertain' WHERE delivery='sending' AND due<now()`);
    return reply(200,{ok:true});
  }
  if(cfg.invitation!==undefined){
    const access=/(?:^|;\s*)__Host-gt-access=([a-f0-9]{64})(?:;|$)/.exec(req.headers.get('cookie')??'')?.[1]??null;
    const problem=(status:number,reason:string)=>path==='/api/demo/enter'&&req.headers.get('accept')?.includes('text/html')?
      new Response(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="stylesheet" href="/invite.css"><title>GreenTick invitation</title>
      <strong>GreenTick</strong><h1>Private rehearsal</h1><p>${reason}</p>
      <a href="/demo">Return to my rehearsal</a> · <a href="/invite.html">Enter a different invitation</a>`,
      {status,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}}):fail(status,reason);
    const denied=()=>problem(403,'This invitation is invalid or expired. Ask your host for the latest link.');
    if(!cfg.until||cfg.until<=Date.now()||cfg.invitation.length<32)
      return path==='/api/telegram/webhook'?reply(200,{ok:true}):denied();
    const guest=cfg.guestHash && /^[a-f0-9]{64}$/.test(cfg.guestHash)?digest(cfg,'guest:'+cfg.guestHash):'';
    let proof=digest(cfg,'invitation:'+cfg.invitation);
    if(path==='/api/demo/enter'&&post){
      if(!req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))return denied();
      const invite=new URLSearchParams(await req.text()).get('invite')??'';
      if(!matches(invite,cfg.invitation)){
        if(!guest||!matches(createHash('sha256').update(invite).digest('hex'),cfg.guestHash!))return denied();
        if(matches(access,guest))return new Response(null,{status:303,headers:{location:cfg.origin+'/demo'}});
        if(matches(access,proof)||/(?:^|;\s*)__Host-gt=/.test(req.headers.get('cookie')??''))
          return problem(409,'This browser already has access or a previous session. The guest invitation was not redeemed here. Send it to the tester to open in a separate browser.');
        const claimed=await transaction(pool,async db=>{
          if(!await enabled(db))return null;
          return (await db.query('INSERT INTO gt_usage(key,hits,expires) VALUES($1,1,$2) ON CONFLICT DO NOTHING',
            ['invite:'+cfg.guestHash,new Date(cfg.until!)])).rowCount===1;
        });
        if(claimed===null)return problem(503,'Rehearsal paused. Try again later.');
        if(!claimed)return problem(409,'This invitation has already been used. Return to the browser that joined or request a new invitation.');
        proof=guest;
      }
      return new Response(null,{status:303,headers:{location:cfg.origin+'/demo','cache-control':'no-store',
        'set-cookie':'__Host-gt-access='+proof+'; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=86400'}});
    }

    if(path!=='/api/telegram/webhook'&&!matches(access,proof)&&!matches(access,guest))return denied();
  }
  if(path==='/api/telegram/webhook'){
    if(!post||!matches(req.headers.get('x-telegram-bot-api-secret-token'),cfg.secret))return fail(403,'Denied');
    return await webhook(pool,cfg,await req.json());
  }
  if(!path.startsWith('/api/demo/')||(!post&&req.method!=='GET'))return missing();
  if(post&&(req.headers.get('origin')!==cfg.origin||req.headers.get('content-type')?.split(';')[0]!=='application/json'))return fail(403,'Use the original dashboard.');
  const body=post?await req.json().catch(()=>null):{};
  if(!body||typeof body!=='object'||Array.isArray(body)||JSON.stringify(body).length>256)return invalid();
  const cookie=/(?:^|;\s*)__Host-gt=([\w-]{32})(?:;|$)/.exec(req.headers.get('cookie')??'')?.[1];
  const raw=cookie??token(),sid=digest(cfg,'sid:'+raw);
  const route=path.slice('/api/demo/'.length);
  const work=await transaction(pool,async db=>{
    if(!await enabled(db))return unavailable();
    if(!post&&route==='status')return reply(200,{interactive:cfg.outbound});
    const session:Session|undefined=(await db.query('SELECT * FROM gt_sessions WHERE sid=$1 AND expires>clock_timestamp() FOR UPDATE',[sid])).rows[0];
    if(route==='session'&&post&&!session){
      if(!await allow(db,'sessions'))return limited();
      const next=token();
      await db.query('INSERT INTO gt_sessions(sid) VALUES($1)',[digest(cfg,'sid:'+next)]);
      return reply(201,{connected:false},next);
    }
    if(!session)return fail(401,'Session expired. Return to the original browser or reconnect.');
    const binding=session.binding;
    if(route==='session'){
      const last=(await db.query('SELECT incident FROM gt_runs WHERE binding=$1 ORDER BY created DESC LIMIT 1',[binding])).rows[0];
      return reply(200,{connected:!!binding,last:last?.incident});
    }
    if(post&&route==='disconnect'){
      await db.query('DELETE FROM gt_sessions WHERE sid=$1',[sid]);
      return reply(200,{connected:false},'deleted');
    }
    if(post&&route==='pair'){
      if(!cfg.outbound)return unavailable();
      if(binding)return fail(409,'Disconnect before pairing again.');
      if(!await allow(db,'pair',sid,3600)||!await allow(db,'pairs'))return limited();
      const payload=token();
      await db.query('DELETE FROM gt_pairs WHERE sid=$1',[sid]);
      await db.query('INSERT INTO gt_pairs(sid,token) VALUES($1,$2)',[sid,digest(cfg,'pair:'+payload)]);
      return reply(200,{link:'https://t.me/'+cfg.bot+'?start='+payload});
    }
    if(post&&route==='confirm'){
      const pair=(await db.query(`UPDATE gt_pairs SET attempts=attempts+1
        WHERE sid=$1 AND expires>clock_timestamp() AND attempts<5 AND chat IS NOT NULL RETURNING *`,[sid])).rows[0];
      if(binding||!pair||typeof body.code!=='string'||!matches(pair.code,digest(cfg,pair.token+body.code)))
        return fail(400,'Invalid or expired code. Request a new link if needed.');
      await db.query('DELETE FROM gt_sessions WHERE chat=$1 AND expires<=now()',[pair.chat]);
      await db.query('UPDATE gt_sessions SET chat=$1,binding=$2 WHERE sid=$3',[pair.chat,randomUUID(),sid]);
      await db.query('DELETE FROM gt_pairs WHERE sid=$1 OR chat=$2',[sid,pair.chat]);
      return reply(200,{connected:true});
    }
    if(!binding)return missing();
    if(post&&route==='investigations'){
      if(!cfg.outbound)return unavailable();
      if(!uuid.test(body.key)||Object.keys(body).length!==1)return invalid();
      const prior=await db.query('SELECT * FROM gt_runs WHERE binding=$1 AND request=$2',[binding,body.key]);
      if(prior.rowCount)return reply(200,present(prior.rows[0]));
      const recent=await db.query("SELECT 1 FROM gt_runs WHERE binding=$1 AND created>now()-interval '60 seconds'",[binding]);
      if(recent.rowCount)return limited();
      if(!await allow(db,'visitor',sid)||!await allow(db,'chat',digest(cfg,session.chat!))||!await allow(db,'global'))return limited();
      const id=randomUUID();
      const {report,state}=await example(id);
      if(report.transition!=='opened'||!report.incident)return fail(422,'No verified breach. No alert created.');
      await db.query('INSERT INTO gt_runs(id,binding,request,incident,state,evidence) VALUES($1,$2,$3,$4,$5,$6)',
        [id,binding,body.key,report.incident.id,state,JSON.stringify([report])]);
      return id;
    }
    const [resource,key,action,...extra]=route.split('/');
    if(extra.length)return missing();
    if(resource==='deliveries'&&post&&action==='retry'&&uuid.test(key))return key;
    const byIncident=resource==='incidents'&&/^[0-9a-f]{24}$/.test(key);
    if(!byIncident&&!(resource==='investigations'&&uuid.test(key)))return missing();
    const row:Run=(await db.query('SELECT * FROM gt_runs WHERE binding=$1 AND '+(byIncident?'incident':'id')+'=$2 FOR UPDATE',[binding,key])).rows[0];
    if(!row)return missing();
    if(!post&&!action)return reply(200,present(row));
    if(!byIncident||!post||action!=='recover')return missing();
    if(!row.ack)return fail(409,'Acknowledge in Telegram first.');
    if(row.state.incidents[0].status==='open'){
      const {report,state}=await example(row.id,row.state);
      if(report.transition!=='resolved')return fail(422,'Evidence incomplete. Incident remains open.');
      row.evidence.unshift(report);
      await db.query('UPDATE gt_runs SET state=$1,evidence=$2 WHERE id=$3 AND binding=$4',[state,JSON.stringify(row.evidence),row.id,binding]);
    }
    return reply(200,present(row));
  });
  return typeof work==='string'?await dispatch(pool,cfg,sid,work):work;
 }catch(error){
  if((error as {code?:string}).code==='23505')return fail(409,'Already paired. Disconnect first.');
  console.warn('Demo operation unavailable');
  return unavailable();
 }
}
