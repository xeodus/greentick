import { expect, test } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { syntheticWithdrawal, syntheticRecovery } from '../scripts/demo-fixtures.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

async function waitForConsole(origin: string) {
  await expect.poll(async () => {
    const response = await fetch(origin + '/healthz').catch(() => null);
    return response?.ok;
  }).toBe(true);
}

for (const width of [1440,390,320]) {
  test('replay decisions, comparison and sources at '+width+'px',async ({page})=>{
    await page.setViewportSize({width,height:844});
    await page.goto('/');
    await expect(page.getByText('Historical replay',{exact:true})).toBeVisible();
    await expect(page.locator('.focus').getByText(/Both watched pools were below the 10 WSOL minimum/)).toBeVisible();
    await expect(page.getByText(/alternate pool.*Raydium.*met policy/)).toBeVisible();
    await expect(page.locator('summary').getByText('No page',{exact:true})).toBeVisible();
    await expect(page.getByText('$1,075,742.14')).toBeVisible();
    const pump=page.locator('summary').filter({hasText:'PUMP'});
    await pump.focus();
    await pump.press('Enter');
    await expect(page.locator('.qualifies')).toBeInViewport();
    await expect(page.getByText('4,697.276434370 WSOL')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await page.getByRole('link',{name:'Review incident'}).click();
    await expect(page.getByRole('heading',{name:/Coverage failed/})).toBeVisible();
    await expect(page.locator('.comparison').getByText('0.000679596 WSOL')).toBeVisible();
    await expect(page.locator('.comparison').getByText('0.000000005 WSOL')).toBeVisible();
    await expect(page.getByText('Awaiting acknowledgement')).toBeVisible();
    const link=page.getByRole('link',{name:/Withdrawal transaction/});
    await expect(link).toBeHidden();
    await page.locator('summary').filter({hasText:'Timeline'}).click();
    await expect(link).toHaveAttribute('href',/^https:\/\/solscan.io\/tx\//);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await page.getByRole('link',{name:'Watchlist',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Watchlist health'})).toBeVisible();
  });
}

test('unknown recheck, stale scan and acknowledgement leave the original evidence open',async ({page,request})=>{
  const v=await (await request.get('/api/overview')).json();
  const [incident]=v.incidents;
  const r=incident.verified;
  const unknown={...r,decision:'unknown',summary:null,reason:'Missing vault history',event:null,cutoff:r.cutoff+60};
  const state={...v,mode:'live',stale:true,health:{status:'complete',quiet:true,pending:1},activity:[unknown]};
  incident.acknowledgedAt=incident.openedAt+30;
  await page.route('**/api/overview',route=>route.fulfill({json:state}));
  await page.route('**/api/incidents/*',route=>route.fulfill({json:{...state,incident,verified:r,evidence:[unknown,r]}}));
  await page.goto('/');
  await expect(page.locator('summary').getByText('Evidence incomplete',{exact:true})).toBeVisible();
  await expect(page.getByText('No eligible withdrawal observed')).toHaveCount(0);
  await page.getByText('Review incident').click();
  await expect(page.getByText('Scan overdue',{exact:true})).toBeVisible();
  await expect(page.getByText(/Evidence incomplete.*Missing vault history/)).toBeVisible();
  await expect(page.getByText('Open incident',{exact:true})).toBeVisible();
  await expect(page.getByText(/Acknowledged ·/)).toBeVisible();
  await expect(page.locator('.comparison').getByText('0.000679596 WSOL')).toBeVisible();
});

test('empty queue alone makes no claim about scans or coverage',async ({page,request})=>{
  const v=await (await request.get('/api/overview')).json();
  const state={...v,mode:'live',stale:false,health:{status:'complete',quiet:false,pending:0},incidents:[],activity:[]};
  await page.route('**/api/overview',route=>route.fulfill({json:state}));
  await page.goto('/');
  await expect(page.getByText('No open incidents')).toBeVisible();
  await expect(page.getByText('No eligible withdrawal observed')).toHaveCount(0);
  state.health.quiet=true;
  await page.reload();
  await expect(page.getByText('No eligible withdrawal observed')).toBeVisible();
  await expect(page.getByText('Coverage maintained')).toHaveCount(0);
});

test('direct incident link challenges on the server and retains its destination after sign-in',async ({browser,request})=>{
  const dir=mkdtempSync(join(tmpdir(),'gt-desk-auth-'));
  const password='offline-only-password';
  const server=spawn(process.execPath,['browser/offline.mjs'],{env:{PORT:'57316',GREENTICK_MODE:'live',
    GREENTICK_STATE:join(dir,'test.sqlite'),GREENTICK_CONSOLE_PASSWORD:password,COINGECKO_API_KEY:'fixture',
    TELEGRAM_ALLOWED_CHAT_ID:'123',TELEGRAM_BOT_TOKEN:'123:fixture'},stdio:['ignore','pipe','inherit']});
  const base='http://127.0.0.1:57316';
  const context=await browser.newContext({httpCredentials:{username:'operator',password,origin:base}});
  try {
    await waitForConsole(base);
    const overview=async()=> (await context.request.get(base+'/api/overview')).json();
    await expect.poll(async()=> (await overview()).incidents.length).toBe(1);
    const [incident]=(await overview()).incidents;
    const path='/incidents/'+incident.id;
    for (const url of [base+path,base+'/api'+path]) expect((await request.get(url)).status()).toBe(401);
    const p=await context.newPage();
    await p.goto(base+path);
    await expect(p).toHaveURL(base+path);
    await expect(p.getByText('Incident '+incident.id)).toBeVisible();
    await expect.poll(async()=> (await overview()).incidents[0].acknowledgedAt).toBeTruthy();
    await p.reload();
    await expect(p.getByText(/Acknowledged ·/)).toBeVisible();
    await expect(p.getByText('Open incident',{exact:true})).toBeVisible();
  } finally {server.kill('SIGTERM');await context.close();rmSync(dir,{recursive:true,force:true});}
});

test('synthetic recovery is labelled separately from an acknowledgement',async ({page,request})=>{
  const overview=await (await request.get('/api/overview')).json();
  const dir=mkdtempSync(join(tmpdir(),'gt-desk-recovery-'));
  const run=(fixture:unknown)=>{
    const file=join(dir,'fixture.json');
    writeFileSync(file,JSON.stringify(fixture));
    return JSON.parse(execFileSync(process.execPath,['replay.ts','--fixture',file,'--state',join(dir,'test.sqlite'),'--json'],{encoding:'utf8'}));
  };
  try {
    const opening=run(syntheticWithdrawal());
    const recovery=run(syntheticRecovery());
    const incident={...recovery.incident,provenance:'synthetic',acknowledgedAt:opening.cutoff+10};
    await page.route('**/api/incidents/*',route=>route.fulfill({json:{...overview,incident,verified:recovery,evidence:[recovery,opening]}}));
    await page.goto('/incidents/'+incident.id);
    await expect(page.getByText('Resolved',{exact:true}).first()).toBeVisible();
    await expect(page.getByRole('heading',{name:'Coverage recovered'})).toBeVisible();
    await expect(page.getByText(/Synthetic recovery · Last verified/)).toBeVisible();
    await expect(page.getByText(/Acknowledged ·/)).toBeVisible();
  } finally {rmSync(dir,{recursive:true,force:true});}
});

for (const width of [1440,390]) {
  test('policy, reserve precision and decision filters at '+width+'px',async ({page})=>{
    await page.setViewportSize({width,height:844});
    await page.goto('/');
    await page.getByText('Coverage policy',{exact:true}).click();
    await expect(page.getByText('When to act')).toBeVisible();
    await page.getByText('Coverage policy',{exact:true}).click();
    await page.getByRole('button',{name:'Lamports'}).click();
    await expect(page.getByText('679,596 lamports',{exact:true})).toBeVisible();
    await expect(page.getByText('5 lamports',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'WSOL'}).click();
    if(width<710) await page.getByRole('button',{name:'Search & filter'}).click();
    const search=page.getByRole('searchbox');
    await search.fill('raydium');
    await expect(page.locator('.decision')).toHaveCount(1);
    await page.getByRole('combobox').selectOption('coverage_failed');
    await expect(page.getByText('No matching decisions')).toBeVisible();
    await expect(page.getByRole('link',{name:'Review incident'})).toBeVisible();
    await search.clear();
    await expect(page.locator('.decision')).toHaveCount(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  });
}

test('reserve shortfalls, filter reset and passing pool are explicit',async ({page})=>{
  await page.goto('/');
  await expect(page.getByText('Over 99.99% below minimum')).toHaveCount(2);
  await page.getByRole('searchbox').fill('raydium');
  await page.getByRole('combobox').selectOption('coverage_failed');
  await page.getByRole('button',{name:'Clear filters'}).click();
  await expect(page.locator('.decision')).toHaveCount(2);
  await page.locator('summary').filter({hasText:'PUMP'}).click();
  await expect(page.locator('.pool').filter({hasText:'Raydium'}).getByText('Meets policy')).toBeVisible();
});

test('missing reserves never render as a full shortfall',async ({page,request})=>{
  const view=await (await request.get('/api/overview')).json();
  const pools=view.incidents[0].verified.pools;
  pools[0].quoteLamports=null;
  pools[1].quoteLamports='0';
  await page.route('**/api/overview',route=>route.fulfill({json:view}));
  await page.goto('/');
  await expect(page.locator('.plot').first().getByText('No verified balance')).toBeVisible();
  await expect(page.locator('.meter')).toHaveCount(1);
  await expect(page.getByText('100% below minimum')).toBeVisible();
});

for (const [width,height] of [[390,844],[375,812]]) {
  test('both replay reasons fit before scrolling at '+width+'px',async ({page})=>{
    await page.setViewportSize({width,height});
    await page.goto('/');
    await expect(page.locator('.focus p')).toBeInViewport({ratio:1});
    const reason=page.locator('.why').filter({hasText:/Raydium/});
    await expect(reason).toBeInViewport({ratio:1});
    await reason.click();
    await expect(page.locator('.decision[open] summary.logrow time')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  });
}

test('private rehearsal shares one incident through acknowledgement, restart and synthetic recovery', async ({browser}) => {
  const cwd = mkdtempSync(join(tmpdir(), 'gt-rehearsal-'));
  const mock = join(cwd, 'telegram.mjs');
  writeFileSync(mock, `
    globalThis.fetch = async (url, init) => {
      const params = JSON.parse(init.body);
      if (url.endsWith('/sendMessage')) {
        if (process.env.ACK || !params.text.includes('Synthetic fixture')) throw Error('Unexpected alert');
        const data = params.reply_markup.inline_keyboard[0][0].callback_data;
        if (!params.text.includes(data.slice(4))) throw Error('Incident mismatch');
        return Response.json({ok:true,result:{message_id:42}});
      }
      const callback_query = {id:'test',data:'ack:'+process.env.ACK,
        message:{message_id:42,chat:{type:'private',id:123}}};
      const result = url.endsWith('/getUpdates') ? [1,2].map(update_id=>({update_id,callback_query})) : true;
      return Response.json({ok:true,result});
    };`);
  const run = (args:string[], ack='') => JSON.parse(execFileSync(process.execPath,
    ['--import',mock,join(process.cwd(),'scripts/rehearse-telegram.mjs'),...args],
    {cwd,encoding:'utf8',env:{TELEGRAM_BOT_TOKEN:'123:fake',TELEGRAM_TEST_CHAT_ID:'123',ACK:ack}}));
  const origin = 'http://127.0.0.1:57317';
  const password = 'offline-rehearsal-password';
  const context = await browser.newContext({httpCredentials:{username:'operator',password,origin}});
  const page = await context.newPage();
  const start = () => spawn(process.execPath,[join(process.cwd(),'service.ts')],{cwd,
    env:{PORT:'57317',GREENTICK_MODE:'rehearsal',GREENTICK_CONSOLE_PASSWORD:password},
    stdio:['ignore','pipe','inherit']});
  let server: ReturnType<typeof start> | undefined;
  try {
    const {incident} = run([]);
    for (const restart of [false,true]) {
      server = start();
      await waitForConsole(origin);
      await page.goto(origin+'/incidents/'+incident);
      await expect(page.getByText('Incident '+incident)).toBeVisible();
      await expect(page.getByText('Synthetic fixture',{exact:true})).toBeVisible();
      if (!restart) {
        await expect(page.getByText('Awaiting acknowledgement')).toBeVisible();
        expect(run(['--check-ack'],incident).acknowledged).toBe(true);
        await page.reload();
      }
      await expect(page.getByText(/Acknowledged ·/)).toBeVisible();
      await expect(page.getByText('Open incident',{exact:true})).toBeVisible();
      if (restart) {
        expect(run(['--recover'],incident).status).toBe('resolved');
        await page.reload();
        await expect(page.getByText(/Synthetic recovery · Last verified/)).toBeVisible();
        await expect(page.getByText(/Acknowledged ·/)).toBeVisible();
        await page.locator('.timeline summary').click();
        await expect(page.getByText('Resolved at synthetic cutoff')).toBeVisible();
        await expect(page.getByText('Telegram acknowledgement recorded')).toBeVisible();
        await page.goto(origin);
        await expect(page.getByText('No open incidents')).toBeVisible();
        await expect(page.getByText('Scan overdue')).toHaveCount(0);
      }
      server.kill('SIGTERM');
      await once(server,'exit');
    }
  } finally {
    server?.kill('SIGTERM');
    await context.close();
    rmSync(cwd,{recursive:true,force:true});
  }
});
