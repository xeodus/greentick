// Only the static release is eligible for this upload. Exclude project files, environment and functions.
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import '../checks/history.mjs';
const dir=mkdtempSync(join(tmpdir(),'greentick-static-'));
const index=readFileSync('public-dist/index.html','utf8');
const assets=[...index.matchAll(/"\/(assets\/index-[\w-]+\.(?:js|css))"/g)].map(m=>m[1]);
if(assets.length!==2)throw Error('Review unexpected build assets.');
const overview=JSON.parse(readFileSync('public-dist/history/overview.json'));
const id=overview.incidents[0].id;
if(!/^[a-f0-9]{24}$/.test(id))throw Error('Unexpected incident identity.');
for(const sub of ['assets','history'])mkdirSync(join(dir,sub));
for(const file of ['index.html',...assets,'history/overview.json','history/'+id+'.json']){
 const data=readFileSync('public-dist/'+file);
 if(/GT_SESSION|GT_BOT|telegram_bot_token|chat_id|postgres(ql)?:\/\/|CG-[a-z0-9_-]{15,}|[0-9]{8,}:[a-z0-9_-]{30,}|\/Users\/|\/private\/tmp|\/api\/demo\//i.test(data.toString()))throw Error('Review unexpected content in '+file);
 writeFileSync(join(dir,file),data);
 console.log(file,createHash('sha256').update(data).digest('hex'));
}
const {rewrites,headers}=JSON.parse(readFileSync('vercel.json'));
writeFileSync(join(dir,'vercel.json'),JSON.stringify({headers,rewrites:rewrites.filter(x=>['/incidents/:id','/watchlists/irene'].includes(x.source))},null,2));
console.log(dir);
