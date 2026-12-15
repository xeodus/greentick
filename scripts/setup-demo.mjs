import {commands} from '../judge/webhook.ts';
const {GT_ORIGIN:origin,GT_BOT_TOKEN:token,GT_BOT_USERNAME:bot,GT_WEBHOOK_SECRET:secret,VERCEL_ENV:env}=process.env;
if(process.argv[2]!=='--register-production'||env!=='production'||!token||!bot||
  !/^https:\/\/[a-z0-9.-]+$/.test(origin??'')||!/^[-\w]{32,256}$/.test(secret??''))throw Error('Missing explicit production demo configuration.');
async function call(method,params={}){
 try{
  const res=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(params),signal:AbortSignal.timeout(8000)});
  const data=await res.json();
  if(data.ok)return data.result;
 }catch{}
 throw Error('Telegram setup failed at '+method);
}
const me=await call('getMe');
if(me.username!==bot||!me.is_bot)throw Error('Dedicated demo identity mismatch.');
const url=origin+'/api/telegram/webhook';
const current=await call('getWebhookInfo');
if(current.url && current.url!==url)throw Error('Different webhook already registered.');
await call('setMyDescription',{description:'Try a synthetic GreenTick liquidity incident from '+origin+'/demo. No live monitoring or wallet access.'});
await call('setMyCommands',{commands});
await call('setChatMenuButton',{menu_button:{type:'commands'}});
await call('setWebhook',{url,secret_token:secret,allowed_updates:['message','callback_query']});
if((await call('getWebhookInfo')).url!==url||JSON.stringify(await call('getMyCommands'))!==JSON.stringify(commands)||
  (await call('getChatMenuButton')).type!=='commands')throw Error('Verify bot configuration.');
console.log('Production demo webhook and command menu registered.');
