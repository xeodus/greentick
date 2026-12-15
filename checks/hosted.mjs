import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const origin='https://greentick-wine.vercel.app/';
const index=readFileSync('public-dist/index.html','utf8');
for(const name of ['index.html',...Array.from(index.matchAll(/"(\/assets\/[^"]+)"/g),m=>m[1].slice(1)),
  'history/overview.json','history/859cbff106541e13c4f9e71d.json']){
 const response=await fetch(origin+(name==='index.html'?'':name),{redirect:'manual'});
 assert.equal(response.status,200);
 assert.ok(readFileSync('public-dist/'+name).equals(Buffer.from(await response.arrayBuffer())),name);
 console.log(name,'matches local build');
}
for(const name of ['api/demo/status','api/telegram/webhook','.env.local']){
 const r=await fetch(origin+name,{method:'HEAD',redirect:'manual'});
 console.log(name,r.status);
 assert.equal(r.status,404);
}
