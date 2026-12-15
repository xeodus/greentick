// One-time cutover only, with the canonical demo paused. Never part of the routine build.
import {transaction} from '../judge/store.ts';
export async function expireRehearsal(pool){
  await transaction(pool,async db=>{
    await db.query("SET LOCAL lock_timeout='10s'");
    await db.query('SELECT pg_advisory_xact_lock(4135175)');
    const pending=await db.query("SELECT 1 FROM gt_runs WHERE delivery IN ('pending','sending','retryable_failure','uncertain') LIMIT 1");
    if(pending.rowCount)throw Error('Unsettled delivery. Keep the demo paused.');
    for(const table of ['gt_pairs','gt_sessions']){
      await db.query('UPDATE '+table+' SET expires=now() WHERE expires>now()');
      if((await db.query('SELECT 1 FROM '+table+' WHERE expires>now() LIMIT 1')).rowCount)
        throw Error('Rehearsal access still active');
    }
  });
}
