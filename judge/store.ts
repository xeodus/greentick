import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {Pool,PoolClient} from '@neondatabase/serverless';
import type {WatchlistState} from '../lifecycle.ts';
import type {Report} from '../pilot-store.ts';

export type DB=PoolClient;
export type Config={
  guestHash?:string; invitation?:string; until?:number;
  origin:string; bot:string; key:string; secret:string; cron:string; outbound:boolean;
  send:(method:string,body:object)=>Promise<{ok:boolean,result?:{message_id:number},error_code?:number,parameters?:{retry_after?:number}}>;
};
export type Session={sid:string;chat:string|null;binding:string|null};
export type Run={
  id:string; binding:string; incident:string; state:WatchlistState; evidence:Report[];
  ack:Date|null; edited:boolean; delivery:string; message:string|null; attempts:number; due:Date;
};
export const token=()=>randomBytes(24).toString('base64url');
export const digest=(cfg:Config,s:string)=>createHmac('sha256',cfg.key).update(s).digest('hex');
export function matches(a:string|null,b:string){
  return !!a && !!b && Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
export function reply(status:number,data:object,cookie?:string){
  const headers=new Headers({'cache-control':'private, no-store'});
  if(cookie)headers.set('set-cookie','__Host-gt='+cookie+'; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age='+(cookie==='deleted'?0:86400));
  return Response.json(data,{status,headers});
}
export const fail=(status:number,error:string)=>reply(status,{error});
export const unavailable=()=>fail(503,'Interactive demo paused. Historical decisions are available.');
export async function transaction<T>(pool:Pool,fn:(db:DB)=>Promise<T>){
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const result=await fn(db);
    await db.query('COMMIT');
    return result;
  }catch(error){
    await db.query('ROLLBACK');
    throw error;
  }finally{db.release()}
}
export async function enabled(db:DB){
  await db.query('SELECT pg_advisory_xact_lock_shared(4135175)');
  return !!(await db.query('SELECT enabled FROM gt_control WHERE singleton')).rows[0]?.enabled;
}
export const budgets={sessions:1500,pair:5,pairs:600,chat:10,visitor:10,global:250,commands:60,outbound:2000};
export async function allow(db:DB,scope:keyof typeof budgets,owner='',seconds=86400){
  const q=await db.query(`INSERT INTO gt_usage AS u VALUES ($1,1,now()+$2*interval '1 second')
    ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN u.expires<=now() THEN 1 ELSE u.hits+1 END,
      expires=CASE WHEN u.expires<=now() THEN excluded.expires ELSE u.expires END
    WHERE u.expires<=now() OR u.hits<$3 RETURNING hits`,[scope+':'+owner,seconds,budgets[scope]]);
  return !!q.rowCount;
}
export function present(r:Run){
  const verified=r.evidence[0];
  const incident={...r.state.incidents[0],provenance:'synthetic',acknowledgedAt:r.ack?Math.floor(r.ack.getTime()/1000):null};
  const delivery=r.delivery==='sending' && r.due.getTime()<Date.now()?'uncertain':r.delivery;
  return {id:r.id,incident,verified,evidence:r.evidence,delivery,limits:verified.limits,mode:'rehearsal',
    health:null,stale:false,retryAt:r.due.getTime(),canRetry:['pending','retryable_failure'].includes(delivery)&&r.attempts<3};
}
