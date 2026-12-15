import {test} from 'node:test';
import assert from 'node:assert/strict';
import api from '../api/index.ts';
test('preview deployments fail closed even with demo switches set',async()=>{
 process.env.VERCEL_ENV='preview';
 process.env.GT_INTERACTIVE='1';
 process.env.GT_OUTBOUND='1';
 const res=await api.fetch(new Request('https://desk.invalid/api/demo/status'));
 assert.equal(res.status,503);
});
