import {chromium,expect} from '@playwright/test';
import config from '../vercel.json' with {type:'json'};
const hosted=process.argv.includes('--hosted');
const origin=hosted?'https://greentick-wine.vercel.app':'https://desk.invalid';
const browser=await chromium.launch({executablePath:process.env.GREENTICK_BROWSER});
try {
for(const [width,height] of [[1440,960],[1920,1080],[768,1024],[390,844],[375,812],[320,960]]){
 const page=await browser.newPage({viewport:{width,height}});
 const missing=[];
 if(hosted)page.on('request',r=>{
   if(!r.url().startsWith(origin+'/')||r.url().includes('/api/'))missing.push(r.url());
 });
 else await page.route('**/*',route=>{
   const path=new URL(route.request().url()).pathname;
   const file=path==='/' || config.rewrites.some(r=>new RegExp('^'+r.source.replace(':id','[a-f0-9]+')+'$').test(path))?'/index.html':path;
   if(!/^\/(assets\/|history\/|index.html)/.test(file)){missing.push(path);return route.abort();}
   return route.fulfill({path:'public-dist'+file});
 });
 const checkShell=async()=>{
   const bar=await page.locator('header .bar').boundingBox();
   const inset=width<=710?14:Math.min(48,Math.max(20,width*.025));
   expect(bar.x).toBeCloseTo(inset,1);
   expect(width-bar.x-bar.width).toBeCloseTo(inset,1);
   await expect(page.locator(':root')).toHaveCSS('background-color','rgb(6, 12, 16)');
   await expect(page.locator('.brand svg')).toHaveCSS('background-color','rgb(45, 242, 164)');
 };
 const capture=async name=>{
   await checkShell();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
   if(process.env.CAPTURE && width===1440)await page.screenshot({path:'assets/'+name+'.png',fullPage:true});
 };
 expect((await page.goto(origin+'/')).status()).toBe(200);
 await expect(page.locator('.focus')).toContainText('below the 10 WSOL minimum');
 await expect(page.getByText(/alternate pool.*Raydium.*met policy/)).toBeVisible();
 if(width>=375)await expect(page.locator(".why").filter({hasText:/Raydium/})).toBeInViewport({ratio:1});
 await capture('overview');
 await page.locator('summary').filter({hasText:'PUMP'}).click();
 await expect(page.locator('.qualifies')).toBeVisible();
 await capture('alternate');
 await page.getByRole('link',{name:'Review incident'}).click();
 await page.reload();
 await page.locator('summary').filter({hasText:'Timeline'}).click();
 await expect(page.getByRole('link',{name:/Withdrawal transaction/})).toHaveAttribute('href',/^https:\/\/solscan.io\/tx\//);
 await capture('incident');
 await page.goto(origin+'/watchlists/irene');
 await expect(page.getByText('Watched pools',{exact:true})).toBeVisible();
 await checkShell();
 expect(missing).toEqual([]);
 await page.close();
 console.log('Historical navigation passed',width);
}
}finally{await browser.close();}
