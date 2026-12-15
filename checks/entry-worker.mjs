// Disposable process for the public entry test. No inherited deployment credentials.
import pg from 'pg';
import {Pool} from '@neondatabase/serverless';
import api from '../api/index.ts';

const database=new pg.Pool({connectionString:process.env.GT_DATABASE_URL});
if(new URL(process.env.GT_DATABASE_URL).hostname!=='127.0.0.1')throw Error('Local test database required');
Pool.prototype.connect=(...args)=>database.connect(...args);
Pool.prototype.query=(...args)=>database.query(...args);
const sends=[];
globalThis.fetch=async(url,init)=>{
  const method=String(url).split('/').at(-1);
  if(url!=='https://api.telegram.org/botfixture/'+method)throw Error('Unexpected outbound call');
  sends.push({method,...JSON.parse(init.body)});
  // Telegram message IDs are chat-scoped. Deliberately collide across chats.
  return Response.json({ok:true,result:{message_id:42}});
};
process.on('message',async batch=>{
  sends.length=0;
  const results=await Promise.all(batch.map(async({path,cookie='',body})=>{
    const origin=process.env.GT_ORIGIN;
    const headers={origin,cookie,'content-type':'application/json'};
    if(path==='webhook')headers['x-telegram-bot-api-secret-token']=process.env.GT_WEBHOOK_SECRET;
    const response=await api.fetch(new Request(origin+(path==='webhook'?'/api/telegram/webhook':'/api/demo/'+path),
      {method:body?'POST':'GET',headers,body:JSON.stringify(body)}));
    return {status:response.status,cookie:response.headers.get('set-cookie')?.split(';')[0],data:await response.json()};
  }));
  await database.end();
  process.send({results,sends},()=>process.disconnect());
});
