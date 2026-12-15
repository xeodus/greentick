import {handler} from '../judge/http.ts';
export function harness(pool,origin='https://desk.invalid'){
 const calls=[];
 const config={origin,secret:'fixture',bot:'demo_bot',key:'local',cron:'cleanup',outbound:true,
  async send(method,data){
   calls.push({method,...data});
   return {ok:true,result:{message_id:calls.length}};
  }};
 let update=0;
 const handle=req=>handler(pool,config,req);
 const hook=(data,id=++update)=>handle(new Request(origin+'/api/telegram/webhook',{method:'POST',
  headers:{'x-telegram-bot-api-secret-token':config.secret},body:JSON.stringify({update_id:id,...data})}));
 const message=(id,text)=>({message:{chat:{id,type:'private'},from:{id},text}});
 const start=async(id,link)=>{
  await hook(message(id,'/start '+new URL(link).searchParams.get('start')));
  return calls.at(-1)?.text?.match(/\d{6}/)?.[0];
 };
 const callback=(id,mid,from=id)=>({callback_query:{id:'cb',from:{id:from},
  data:calls[mid-1].reply_markup.inline_keyboard[0][0].callback_data,
  message:{message_id:mid,chat:{id,type:'private'}}}});
 const ack=id=>hook(callback(id,calls.findIndex(c=>c.chat_id===String(id)&&c.reply_markup)+1));
 return {calls,config,origin,handle,hook,message,start,callback,ack};
}
