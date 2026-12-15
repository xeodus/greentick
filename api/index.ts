import {accessMode} from '../judge/access.ts';
import {Pool} from '@neondatabase/serverless';
import {handler} from '../judge/http.ts';
import {unavailable} from '../judge/store.ts';

export default {
 async fetch(req:Request){
  const env=process.env;
  const {GT_DATABASE_URL:url,GT_ORIGIN:origin,GT_BOT_TOKEN:token,GT_BOT_USERNAME:bot,
    GT_WEBHOOK_SECRET:secret,GT_SESSION_KEY:key}=env;
  if(env.VERCEL_ENV!=='production'||!origin||!origin.startsWith('https://')||new URL(req.url).origin!==origin||
    !url||!token||!bot||!secret||secret.length<32||!key||key.length<32||key===secret||
    (env.GT_INTERACTIVE!=='1'&&new URL(req.url).pathname!=='/api/internal/cleanup'))return unavailable();
  const mode=accessMode(env);
  if(mode==='invalid')return unavailable();
  const pool=new Pool({connectionString:url,max:1,connectionTimeoutMillis:6000});
  try{
    return await handler(pool,{origin,bot,secret,key,
      guestHash:env.GT_GUEST_HASH,invitation:mode==='public'?undefined:(env.GT_INVITATION??''),until:Number(env.GT_REHEARSAL_UNTIL),
      cron:env.CRON_SECRET??'',outbound:env.GT_OUTBOUND==='1',
      async send(method,body){
        const res=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',
          headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
        return res.json();
      }},req);
  }finally{await pool.end()}
 }
};
