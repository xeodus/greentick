import { DatabaseSync } from 'node:sqlite';
const path = process.env.GREENTICK_STATE;
if (!path) throw Error('Specify GREENTICK_STATE.');
const db = new DatabaseSync(path,{readOnly:true});
try {
  const query = (sql:string) => db.prepare(sql).all();
  console.log(JSON.stringify({
    deadline: process.env.GREENTICK_STOP_AT,
    scans: query(`SELECT scope,status,count(*) AS cycles,datetime(min(started),'unixepoch') AS firstUTC,
      datetime(max(started),'unixepoch') AS lastUTC,round(avg(elapsed_ms)) AS meanMs,max(elapsed_ms) AS maxMs
      FROM pilot_scans GROUP BY scope,status`),
    decisions: query(`SELECT scope,decision,count(*) AS attempts,count(DISTINCT item) AS items,
      max(observed-cutoff) AS maxSecondsAfterCutoff FROM pilot_decisions GROUP BY scope,decision`),
    gaps: query('SELECT scope,start,end,reason FROM pilot_gaps ORDER BY end DESC LIMIT 20'),
    pending: query('SELECT scope,count(*) AS pending FROM pending_withdrawals GROUP BY scope'),
    deliveries: query('SELECT scope,status,count(*) AS messages FROM pilot_outbox GROUP BY scope,status'),
    acknowledgements: query('SELECT scope,count(*) AS acknowledgements FROM pilot_ack GROUP BY scope')
  },null,2));
} finally { db.close(); }
