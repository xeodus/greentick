// Explicitly opt in. No bot, service, operator database, or persistent state.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { irene } from '../../../watch-config.ts';

if (!process.argv.includes('--live') || !process.env.COINGECKO_API_KEY) throw Error('Requires --live and COINGECKO_API_KEY.');
const config = rank => JSON.parse(gunzipSync(readFileSync(new URL('rank-'+rank+'.json.gz',import.meta.url)))).capture.config;
const dir = mkdtempSync(join(tmpdir(),'greentick-scan-'));
try {
  for (const list of [irene,config(5),config(6)]) {
    const path = join(dir,'config.json');
    writeFileSync(path,JSON.stringify(list));
    const started = Date.now();
    const record = {name:list.name,trigger:list.pools[0].address,utc:new Date(started).toISOString()};
    try {
      const output = execFileSync(process.execPath,['watch.ts','--once','--json','--config',path,'--state',join(dir,'scan.sqlite')],{
        cwd:new URL('../../../',import.meta.url),timeout:45000,killSignal:'SIGKILL',encoding:'utf8',
        env:{COINGECKO_API_KEY:process.env.COINGECKO_API_KEY}});
      record.scan = output.trim().split('\n').map(line=>JSON.parse(line));
    } catch {
      record.error = 'Scan timed out or failed';
      process.exitCode = 1;
    }
    console.log(JSON.stringify({...record,elapsedMs:Date.now()-started}));
  }
} finally {
  rmSync(dir,{recursive:true,force:true});
}
