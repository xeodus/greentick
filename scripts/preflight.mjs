import {accessMode} from '../judge/access.ts';
import {Pool} from '@neondatabase/serverless';
import {example} from '../judge/engine.ts';
const env=process.env;
let stage='configuration';
const pool=new Pool({connectionString:env.GT_DATABASE_URL,connectionTimeoutMillis:8000});
try{
 const mode=accessMode(env);
 if(mode==='invalid'||(mode==='restricted'&&((env.GT_INVITATION?.length??0)<32||!(Number(env.GT_REHEARSAL_UNTIL)>Date.now()))))throw Error();
 if(env.VERCEL_ENV!=='production'||!env.GT_BOT_TOKEN||!env.GT_DATABASE_URL||!env.GT_WEBHOOK_SECRET||!env.GT_SESSION_KEY)throw Error();
 stage='identity';
 const telegram=async method=>(await fetch('https://api.telegram.org/bot'+env.GT_BOT_TOKEN+'/'+method,{signal:AbortSignal.timeout(6000)})).json();
 const me=await telegram('getMe');
 if(!me.ok||!me.result.is_bot||me.result.username!==env.GT_BOT_USERNAME)throw Error();
 stage='webhook';
 const info=await telegram('getWebhookInfo');
 if(!info.ok||info.result.url&&info.result.url!==env.GT_ORIGIN+'/api/telegram/webhook')throw Error();
 stage='database';
 const result=await pool.query("SELECT current_user,enabled,has_table_privilege('gt_control','UPDATE') AS control FROM gt_control");
 if(result.rows[0].current_user!=='gt_runtime'||result.rows[0].control)throw Error();
 stage='synthetic evidence';
 const run=await example('preflight');
 if(run.report.transition!=='opened'||(await example('preflight',run.state)).report.transition!=='resolved')throw Error();
 console.log('Verified dedicated bot, webhook destination, restricted Neon role, synthetic investigation and recovery');
}catch{console.error('Preflight failed at '+stage);process.exitCode=1}finally{await pool.end()}
