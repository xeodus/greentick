import {cluster} from './cluster.mjs';
import {chromium,expect} from '@playwright/test';
import {harness} from './simulation.mjs';
await cluster(async pool=>{
 await pool.query("UPDATE gt_control SET enabled=true"); const sim=harness(pool);
 const browser=await chromium.launch({executablePath:process.env.GREENTICK_BROWSER});
 try{
 async function connect(page,chat){
  const connectButton=page.getByText('Connect Telegram',{exact:true});
  await expect(connectButton).toHaveCSS('background-color','rgb(48, 237, 171)');
  await connectButton.click();
  const link=await page.getByText('Open Telegram',{exact:true}).getAttribute('href');
  const code=await sim.start(chat,link);
  await page.getByLabel('Confirmation code').fill(code);
  await page.getByText('Confirm connection').click();
  await expect(page.getByText('Run demo investigation')).toBeVisible();
 }
 const users=[];
 for(const chat of [111,222]){
  const page=await browser.newPage({viewport:{width:chat===111?390:1440,height:900}});
  page.setDefaultTimeout(6000); await page.route('**/*',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   if(path.startsWith('/api/')){
    const res=await sim.handle(new Request(req.url(),{method:req.method(),headers:await req.allHeaders(),body:req.postData()}));
    return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
   }
   return route.fulfill({path:'public-dist'+(/^\/(assets|history)\//.test(path)?path:'/index.html')});
  });
  await page.goto(sim.origin+'/');
  await page.getByText('Try an alert in Telegram').click({timeout:3500});
  await connect(page,chat);
  users.push(page);
 }
 await Promise.all(users.map(p=>p.getByText('Run demo investigation').click()));
 for(const p of users)await expect(p.getByText('Alert accepted by Telegram')).toBeVisible();
 const [a,b]=users;
 const first=a.url(),second=b.url();
 expect(first).not.toEqual(second);
 for(const [owner,other] of [[a,second],[b,first]]){
  await owner.goto(other);
  await expect(owner.getByRole('alert')).toContainText('This incident is unavailable in this session. Disconnecting removes previous demo incidents.');
  await expect(owner.getByText('Disconnect',{exact:true})).toHaveCount(0);
  await owner.goto(owner===a?first:second);
  await expect(owner.getByText('Alert accepted by Telegram')).toBeVisible();
 }
 await sim.ack(111);
 await expect(a.getByText('Run synthetic recovery')).toBeVisible();
 await expect(b.getByText('Run synthetic recovery')).toHaveCount(0);
 await a.reload();
 await a.getByText('Run synthetic recovery').click();
 await expect(a.getByText('Incident resolved',{exact:true})).toBeVisible();
 expect(await a.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
 await b.reload();
 await expect(b.getByText('Alert accepted by Telegram')).toBeVisible();
 await a.getByRole('button',{name:'Disconnect',exact:true}).click();
 await expect(a.getByText('Connect Telegram',{exact:true})).toBeVisible();
 await connect(a,111);
 await a.goto(first);
 await expect(a.getByRole('alert')).toContainText('This incident is unavailable in this session. Disconnecting removes previous demo incidents.');
 await sim.ack(222);
 await b.getByText('Run synthetic recovery').click();
 await expect(b.getByText('Incident resolved',{exact:true})).toBeVisible();
 expect(sim.calls.filter(c=>c.method==='sendMessage'&&c.reply_markup)).toHaveLength(2);
 await pool.query('UPDATE gt_control SET enabled=false');
 await b.goto(sim.origin+'/');
 await expect(b.locator('.focus')).toContainText('below the 10 WSOL minimum');
 await expect(b.getByText(/alternate pool.*Raydium.*met policy/)).toBeVisible();
 await expect(b.getByText('Try an alert in Telegram')).toHaveCount(0);
 console.log('Two isolated browsers, reconnect, independent recovery and paused replay passed');
 }finally{await browser.close()}
});
