import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(),'greentick-bot-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const mock = join(cwd,'provider.mjs');
  writeFileSync(mock,`
    let commands;
    globalThis.fetch = async (url,init) => {
      const method = url.split('/').at(-1);
      const params = JSON.parse(init.body);
      console.error(method,JSON.stringify(params.allowed_updates));
      if(method==='answerCallbackQuery' && process.env.EXPIRED) return Response.json({ok:false},{status:400});
      if(method==='editMessageText' && (params.message_id!==5 || !params.text.startsWith('✓ Acknowledged') ||
         params.reply_markup.inline_keyboard.length)) throw Error('Wrong edit');
      if(method==='setMyCommands'){
        if(params.scope.type!=='chat'||params.scope.chat_id!=='123'||params.commands.length!==6) throw Error('scope');
        commands=params.commands;
      }
      if(method==='getMyCommands') return Response.json({ok:true,result:commands??[]});
      if(method==='getChatMenuButton') return Response.json({ok:true,result:{type:'commands'}});
      if(method==='sendMessage' && process.env.AUTO_ACK) process.env.ACK=params.reply_markup.inline_keyboard[0][0].callback_data.slice(4);
      const message = {message_id:Number(process.env.MESSAGE_ID??5),chat:{type:'private',id:123},from:{id:123},text:process.env.ACK?'Synthetic fixture':'/start'};
      const updates = process.env.ACK ? [{update_id:process.env.MESSAGE_ID?2:3,callback_query:{id:'test',message,
        data:'ack:'+process.env.ACK}}] : [{update_id:1,message}];
      return Response.json({ok:true,result:method==='sendMessage'?{message_id:5}:method==='getUpdates'?updates:true});
    };`);
  const run = (script,args=[],extra={})=>spawnSync(process.execPath,['--import',mock,
    fileURLToPath(new URL('../'+script,import.meta.url)),...args],{cwd,encoding:'utf8',
    env:{TELEGRAM_BOT_TOKEN:'123:fake',TELEGRAM_TEST_CHAT_ID:'123',...extra}});
  return {cwd,run};
}

const script = 'scripts/rehearse-telegram.mjs';
test('Telegram setup leaves acknowledgement updates enabled',t=>{
  const {run}=sandbox(t);
  const result=run('telegram-setup.ts');
  assert.equal(result.status,0);
  assert.match(result.stderr,/callback_query/);
});

test('checking an absent rehearsal never creates an incident or sends a message',t=>{
  const {run,cwd}=sandbox(t);
  const result=run(script,['--check-ack']);
  assert.notEqual(result.status,0);
  assert.doesNotMatch(result.stderr,/sendMessage|getUpdates/);
  assert.equal(existsSync(join(cwd,'.greentick-pilot.sqlite.rehearsal')),false);
});

test('simulated rehearsal checks the saved delivery after restart without sending again',t=>{
  const {run}=sandbox(t);
  const first=run(script);
  assert.equal(first.status,0);
  const {incident}=JSON.parse(first.stdout);
  const wrong=run(script,['--check-ack'],{ACK:incident,MESSAGE_ID:'6'});
  assert.notEqual(wrong.status,0);
  assert.equal(JSON.parse(wrong.stdout).acknowledged,false);
  const result=run(script,['--check-ack'],{ACK:incident});
  assert.equal(result.status,0);
  assert.doesNotMatch(result.stderr,/sendMessage/);
  assert.deepEqual(JSON.parse(result.stdout),{incident,status:'open',delivery:'sent',acknowledged:true,provenance:'synthetic'});
});

test('a fresh send cannot reuse an earlier acknowledgement or recover before review', t => {
  const {run}=sandbox(t);
  const first=run(script);
  assert.equal(first.status,0);
  const premature=run(script,['--recover']);
  assert.notEqual(premature.status,0);
  assert.doesNotMatch(premature.stderr,/sendMessage|getUpdates/);
  const {incident}=JSON.parse(first.stdout);
  assert.equal(run(script,['--check-ack'],{ACK:incident}).status,0);
  const stale=run(script);
  assert.notEqual(stale.status,0);
  assert.match(stale.stderr,/fresh directory/);
  assert.doesNotMatch(stale.stderr,/sendMessage|getUpdates/);
  for (let i=0;i<2;i++) {
    const recovery=run(script,['--recover']);
    assert.equal(recovery.status,0);
    assert.doesNotMatch(recovery.stderr,/sendMessage|getUpdates/);
    assert.equal(JSON.parse(recovery.stdout).status,'resolved');
  }
});

test('menu setup registers commands only in the authorized private chat', t=>{
  const {run}=sandbox(t);
  const result=run('telegram-setup.ts',['--menu'],{TELEGRAM_ALLOWED_CHAT_ID:'123'});
  assert.equal(result.status,0);
  assert.match(result.stderr,/setMyCommands/);
  assert.match(result.stderr,/setChatMenuButton/);
  assert.doesNotMatch(result.stderr,/getUpdates|sendMessage/);
});

test('interactive rehearsal answers the tap immediately and updates the original alert', t=>{
  const {run}=sandbox(t);
  const result=run(script,['--interactive'],{AUTO_ACK:'yes'});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stderr,/sendMessage[^]*getUpdates[^]*answerCallbackQuery[^]*editMessageText/);
  assert.equal(result.stderr.match(/sendMessage/g).length,1);
  assert.equal(JSON.parse(result.stdout).acknowledged,true);
});

test('expired callback answers preserve the review and still update the alert', t=>{
  const {run}=sandbox(t);
  const result=run(script,['--interactive'],{AUTO_ACK:'yes',EXPIRED:'yes'});
  assert.equal(result.status,0);
  assert.match(result.stderr,/callback answer failed.*400[^]*editMessageText/);
  assert.doesNotMatch(result.stderr,/display update failed/);
  assert.equal(JSON.parse(result.stdout).acknowledged,true);
});
