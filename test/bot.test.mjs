import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';

test('standalone bot serves private commands after pilot expiry and resumes its offset', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gt-bot-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const mock = join(dir, 'mock.mjs');
  writeFileSync(mock, `
    globalThis.fetch = async (url, init) => {
      const params = JSON.parse(init.body);
      if (!url.startsWith('https://api.telegram.org/')) throw Error('Unexpected provider');
      if (url.endsWith('/getUpdates')) {
        console.log('offset', params.offset);
        const command = (id, chat, text) => ({update_id:id,message:{chat:{type:'private',id:chat},text}});
        if (params.offset === 0) return Response.json({ok:true,result:[
          command(1,555,'/help'),command(2,123,'/status'),command(3,123,'/help')
        ]});
        process.emit('SIGTERM');
        return Response.json({ok:true,result:[]});
      }
      if (!url.endsWith('/sendMessage')) throw Error('Unexpected method');
      console.log('reply', params.chat_id, params.text);
      return Response.json({ok:true,result:{message_id:1}});
    };
  `);
  const run = () => spawnSync(process.execPath, ['--import',mock,'bot.ts'], {
    env:{GREENTICK_STATE:join(dir,'bot.sqlite'), TELEGRAM_ALLOWED_CHAT_ID:'123',
      TELEGRAM_BOT_TOKEN:'123:fake', GREENTICK_STOP_AT:'2020-01-01T00:00:00Z'},
    encoding:'utf8',timeout:6000
  });
  const first = run();
  assert.equal(first.status,0,first.stderr);
  assert.match(first.stdout,/Monitoring paused/);
  assert.match(first.stdout,/\/help/);
  assert.doesNotMatch(first.stdout,/reply 555/);
  const restart = run();
  assert.equal(restart.status,0,restart.stderr);
  assert.match(restart.stdout,/offset 4/);
  assert.doesNotMatch(restart.stdout,/reply/);
});

test('independent monitor queues one alert and reads the bot acknowledgement', {timeout:12000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gt-operator-'));
  const state = join(dir,'shared.sqlite');
  const password = 'offline-only-password';
  const monitor = spawn(process.execPath,['browser/offline.mjs'],{env:{
    GREENTICK_STATE:state, GREENTICK_MODE:'live', GREENTICK_EXTERNAL_BOT:'1',
    GREENTICK_CONSOLE_PASSWORD:password, COINGECKO_API_KEY:'fixture', PORT:'0'
  }});
  let bot;
  t.after(async () => {
    for (const child of [bot,monitor]) {
      if (child && child.exitCode === null && !child.signalCode) {
        child.kill('SIGTERM');
        await once(child,'exit');
      }
    }
    rmSync(dir,{recursive:true,force:true});
  });
  const listening = await new Promise((resolve,reject)=>{
    monitor.once('exit',()=>reject(Error('Monitor failed before listening')));
    monitor.stdout.on('data',chunk=>{
      const port = /listening on 127.0.0.1:(\d+)/.exec(chunk.toString())?.[1];
      if (port) resolve(port);
    });
  });
  const overview = async () => {
    const response = await fetch('http://127.0.0.1:'+listening+'/api/overview',{
      headers:{authorization:'Basic '+Buffer.from('operator:'+password).toString('base64')}
    });
    return response.json();
  };
  const first = await overview();
  assert.deepEqual(first.delivery,[{status:'pending',count:1}]);
  bot = spawn(process.execPath,['browser/offline.mjs','--bot'],{env:{
    GREENTICK_STATE:state, TELEGRAM_ALLOWED_CHAT_ID:'123', TELEGRAM_BOT_TOKEN:'123:fake'
  }});
  await once(bot.stdout,'data');
  const confirmed = await overview();
  assert.deepEqual(confirmed.delivery,[{status:'sent',count:1}]);
  assert.equal(confirmed.incidents[0].id,first.incidents[0].id);
  assert.ok(confirmed.incidents[0].acknowledgedAt);
  assert.equal(confirmed.incidents[0].status,'open');
  monitor.kill('SIGTERM');
  await once(monitor,'exit');
  assert.equal(bot.exitCode,null);
  const db = new DatabaseSync(state,{readOnly:true});
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM pilot_ack').get().n,1);
  } finally {db.close();}
});
