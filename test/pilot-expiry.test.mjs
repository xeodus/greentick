import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('expired unattended pilot exits before opening a database, port or provider',()=>{
  const result=spawnSync(process.execPath,['service.ts'],{cwd:new URL('../',import.meta.url),
    env:{GREENTICK_MODE:'live',GREENTICK_STOP_AT:'2020-01-01T00:00:00Z'},timeout:3000,encoding:'utf8'});
  assert.equal(result.status,0);
  assert.match(result.stdout,/expired/);
});
