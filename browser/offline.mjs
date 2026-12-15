// Exercises live-mode routing with synthetic sources. No external requests.
import {providerFixture, cutoff} from '../scripts/provider-fixture.mjs';
const {responses}=providerFixture();
Date.now=()=> (cutoff+30)*1000;
let callback;
globalThis.fetch=async (url,init)=>{
  if (url.startsWith('https://api.telegram.org/')) {
    const body=JSON.parse(init.body);
    let result=true;
    if (url.endsWith('/sendMessage')) {
      callback=body.reply_markup.inline_keyboard[0][0].callback_data;
      result={message_id:12};
    } else if (url.endsWith('/getUpdates')) {
      result=callback && !body.offset ? [1,2].map(update_id=>({update_id,callback_query:{
        id:String(update_id),data:callback,message:{message_id:12,chat:{type:'private',id:123}}
      }})) : [];
    }
    return Response.json({ok:true,result});
  }
  const rpc=init.method==='POST'?JSON.parse(init.body):null;
  const saved=responses[rpc?JSON.stringify([rpc.method,...rpc.params]):url];
  return saved?Response.json(saved.body):Response.json(null,{status:404});
};
if (process.argv.includes('--bot')) await import('../bot.ts');
else await import('../service.ts');
