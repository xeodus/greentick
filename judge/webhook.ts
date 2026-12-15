import {randomInt} from 'node:crypto';
import type {Pool} from '@neondatabase/serverless';
import {allow,digest,enabled,reply,transaction,type Config,type Run,type DB} from './store.ts';

type Message={chat:{id:number,type:string};from?:{id:number};text?:string;message_id:number};
type Update={update_id:number;message?:Message;callback_query?:{id:string;from:{id:number};data:string;message:Message}};
const ok=()=>reply(200,{ok:true});
export const commands=[
  ['start','Connect from the GreenTick demo'],['help','How the synthetic demo works'],
  ['status','Check this connection'],['watchlist','See the example pools'],
  ['incidents','Open synthetic incidents'],['recent','Recent investigations'],['disconnect','Revoke this connection']
].map(([command,description])=>({command,description}));

async function command(db:DB,cfg:Config,chat:string,text:string){
  const [name,payload]=text.trim().split(/\s+/);
  const active=(await db.query('SELECT * FROM gt_sessions WHERE chat=$1 AND expires>now() FOR UPDATE',[chat])).rows[0];
  if(cfg.invitation&&!active&&!(name==='/start'&&payload))return;
  if(name==='/disconnect'){
    await db.query('DELETE FROM gt_pairs WHERE chat=$1',[chat]);
    await db.query('DELETE FROM gt_sessions WHERE chat=$1',[chat]);
    return 'Disconnected. Start again from the dashboard.';
  }
  if(name==='/start'&&payload){
    if(active)return 'Already connected. Use /disconnect before pairing another browser.';
    const code=String(randomInt(100000,1000000));
    const token=digest(cfg,'pair:'+payload);
    const paired=await db.query(`UPDATE gt_pairs SET chat=$1,code=$2 WHERE token=$3 AND chat IS NULL
      AND expires>now() RETURNING sid`,[chat,digest(cfg,token+code),token]);
    if(!paired.rowCount&&cfg.invitation)return;
    return paired.rowCount?'GreenTick synthetic demo code '+code+'. Enter only in the browser where you started. Never share this code.':
      'Link expired or used. Request a new link in your browser.';
  }
  if(name==='/watchlist')return 'Synthetic IRENE / WSOL · PumpSwap and Meteora. No live monitoring.';
  if(name==='/status')return active?'Connected · synthetic demo only.':'Disconnected. Connect from '+cfg.origin+'/demo';
  if(name==='/incidents'||name==='/recent'){
    if(!active)return 'Connect from '+cfg.origin+'/demo';
    const records=await db.query<Run>('SELECT * FROM gt_runs WHERE binding=$1 ORDER BY created DESC LIMIT 10',[active.binding]);
    return records.rows.filter(r=>name==='/recent'||r.state.incidents[0].status==='open').map(r=>
      'Synthetic '+r.incident+' · '+r.state.incidents[0].status+(r.ack?' · acknowledged':'')).join('\n')||'No matching demo incidents.';
  }
  return 'GreenTick · synthetic demo only. Connect and run an example at '+cfg.origin+'/demo. Acknowledging records a review. Recovery closes the incident.\n'+
    commands.map(c=>'/'+c.command+' · '+c.description).join('\n');
}

export async function webhook(pool:Pool,cfg:Config,u:Update){
  const cb=u.callback_query,m=cb?.message??u.message;
  if(!Number.isSafeInteger(u.update_id)||!m||m.chat?.type!=='private'||!Number.isSafeInteger(m.chat.id)||
     (cb?.from??m.from)?.id!==m.chat.id)return ok();
  const chat=String(m.chat.id);
  const action=await transaction(pool,async db=>{
    if(!await enabled(db))return;
    const fingerprint=digest(cfg,JSON.stringify(u));
    const inserted=await db.query('INSERT INTO gt_updates(id,fingerprint) VALUES($1,$2) ON CONFLICT DO NOTHING',[u.update_id,fingerprint]);
    if(!inserted.rowCount){
      // Only a redelivery of the same callback can retry feedback for an existing review.
      if(!cb)return;
      const prior=await db.query('SELECT 1 FROM gt_updates WHERE id=$1 AND fingerprint=$2',[u.update_id,fingerprint]);
      if(!prior.rowCount)return;
    }
    if(cb){
      if(!/^ack:[a-f0-9]{24}$/.test(cb.data)||!Number.isSafeInteger(m.message_id))return;
      const lock=await db.query('SELECT binding FROM gt_sessions WHERE chat=$1 AND expires>clock_timestamp() FOR UPDATE',[chat]);
      if(!lock.rowCount)return;
      const binding=lock.rows[0].binding;
      const row=await db.query<Run>(`UPDATE gt_runs SET ack=coalesce(ack,clock_timestamp())
        WHERE incident=$1 AND binding=$2 AND message=$3 AND delivery='accepted' AND ($4 OR ack IS NOT NULL) RETURNING *`,
        [cb.data.slice(4),binding,m.message_id,!!inserted.rowCount]);
      if(!row.rowCount){
        const pending=await db.query("SELECT 1 FROM gt_runs WHERE binding=$1 AND incident=$2 AND delivery='sending' AND due>now()",[binding,cb.data.slice(4)]);
        if(pending.rowCount)throw Error('Retry when message identity is durable');
        return;
      }
      return {run:row.rows[0]};
    }
    if(typeof m.text!=='string'||!m.text.startsWith('/'))return;
    if(m.text.trim()!=='/disconnect'&&!await allow(db,'commands',digest(cfg,chat),3600))return;
    const text=await command(db,cfg,chat,m.text);
    if(text&&await allow(db,'outbound'))return {text};
  });
  if(!cfg.outbound)return ok();
  if(cb){
    const answered=await cfg.send('answerCallbackQuery',{callback_query_id:cb.id,
      text:action?.run?'Review saved':'Expired or unavailable incident'}).catch(()=>null);
    if(!answered?.ok)console.warn('Demo callback feedback unavailable');
    const run=action?.run;
    if(run&&!run.edited){
      const edit=await cfg.send('editMessageText',{chat_id:chat,message_id:m.message_id,
        text:'✓ Acknowledged · review recorded\n'+run.evidence[0].notification,reply_markup:{inline_keyboard:[]}}).catch(()=>null);
      if(edit?.ok)await pool.query('UPDATE gt_runs SET edited=true WHERE id=$1 AND binding=$2',[run.id,run.binding]);
      else console.warn('Demo message edit pending');
    }
  }else if(action?.text){
    await cfg.send('sendMessage',{chat_id:chat,text:action.text}).catch(()=>null);
  }
  return ok();
}
