// Check the actual deployment. Local TS execution cannot detect a missing runtime module.
import assert from 'node:assert/strict';
const origin='https://greentick-rehearsal.vercel.app';
for(const path of ['/api/demo/status','/api/telegram/webhook','/api/demo/session']){
 const res=await fetch(origin+path,path.endsWith('status')?{}:{
  method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'
 });
 assert.equal(res.status,503,path);
 assert.equal(res.headers.has('set-cookie'),false);
 assert.match((await res.json()).error,/Interactive demo paused/);
 console.log(path,'disabled as expected');
}
