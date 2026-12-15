import {cluster} from './cluster.mjs';
import {chromium,expect} from '@playwright/test';
import {harness} from './simulation.mjs';
await cluster(async pool=>{
 await pool.query("UPDATE gt_control SET enabled=true"); const sim=harness(pool);
 const browser=await chromium.launch({executablePath:process.env.GREENTICK_BROWSER});
 try{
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
  await page.getByText('Connect Telegram',{exact:true}).click();
  const link=await page.getByText('Open Telegram',{exact:true}).getAttribute('href');
  const code=await sim.start(chat,link);
  await page.getByLabel('Confirmation code').fill(code);
  await page.getByText('Confirm connection').click();
  await expect(page.getByText('Run demo investigation')).toBeVisible();
  users.push(page);
 }
 await Promise.all(users.map(p=>p.getByText('Run demo investigation').click()));
 for(const p of users)await expect(p.getByText('Alert accepted by Telegram')).toBeVisible();
 const [a,b]=users;
 expect(a.url()).not.toEqual(b.url());
 await sim.ack(111);
 await expect(a.getByText('Run synthetic recovery')).toBeVisible();
 await expect(b.getByText('Run synthetic recovery')).toHaveCount(0);
 await a.reload();
 await a.getByText('Run synthetic recovery').click();
 await expect(a.getByText('Incident resolved',{exact:true})).toBeVisible();
 expect(await a.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
 await b.goto(a.url());
 await expect(b.getByRole('alert')).toContainText('original browser');
 await a.getByRole('button',{name:'Disconnect',exact:true}).click();
 await expect(a.getByText('Connect Telegram',{exact:true})).toBeVisible();
 console.log('Two isolated browser contexts passed');
 }finally{await browser.close()}
});
