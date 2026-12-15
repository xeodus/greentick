import type {Pool} from '@neondatabase/serverless';
import {transaction,enabled,allow,present,type Config,type Run,type Session,reply,fail,unavailable} from './store.ts';

export async function dispatch(pool:Pool,cfg:Config,sid:string,id:string){
  if(!cfg.outbound)return unavailable();
  // Commit a unique claim before touching Telegram. A lost result must never cause a second dispatch.
  const claim=await transaction(pool,async db=>{
    if(!await enabled(db))return null;
    const q=await db.query(`UPDATE gt_runs r SET delivery='sending', attempts=attempts+1,due=now()+interval '30 seconds'
      FROM gt_sessions s WHERE s.sid=$1 AND s.expires>now() AND s.binding=r.binding AND r.id=$2
      AND r.delivery IN ('pending','retryable_failure') AND r.due<=now() AND r.attempts<3 RETURNING r.*`,[sid,id]);
    return q.rows[0] as Run|undefined;
  });
  if(!claim)return fail(409,'Delivery already claimed or retry unavailable. Refresh the incident.');
  // Serialize revocation with the bounded send. An interrupted transaction leaves the committed claim intact.
  return transaction(pool,async db=>{
    if(!await enabled(db))return unavailable();
    const session:Session=(await db.query('SELECT * FROM gt_sessions WHERE sid=$1 AND binding=$2 AND expires>clock_timestamp() FOR UPDATE',[sid,claim.binding])).rows[0];
    if(!session)return fail(401,'Connection expired.');
    let delivery='permanent_failure',message:number|null=null,delay=0;
    if(await allow(db,'outbound')){
      delivery='uncertain';
      try{
        const result=await cfg.send('sendMessage',{chat_id:session.chat,text:claim.evidence[0].notification,
          reply_markup:{inline_keyboard:[[{text:'Acknowledge',callback_data:'ack:'+claim.incident}],
            [{text:'Review incident',url:cfg.origin+'/demo/incidents/'+claim.incident}]]}});
        if(result.ok && result.result?.message_id){
          message=result.result.message_id;
          delivery='accepted';
        }else if(!result.ok && result.error_code===429 && claim.attempts<3){
          delivery='retryable_failure';
          delay=Math.max(5,result.parameters?.retry_after??30);
        }else if(!result.ok && [400,401,403,404,429].includes(result.error_code??0)){
          delivery='permanent_failure';
        }
      }catch{/* Transport outcome unknown. Never automatically repeat the send. */}
    }
    const r=await db.query(`UPDATE gt_runs SET delivery=$2,message=$3,due=now()+$4*interval '1 second'
      WHERE id=$1 AND delivery='sending' RETURNING *`,[id,delivery,message,delay]);
    return reply(200,present(r.rows[0]));
  });
}
