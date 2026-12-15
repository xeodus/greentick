import {chromium,firefox,webkit,expect} from '@playwright/test';
import routes from '../vercel.json' with {type:'json'};
const browser=await ({chromium,firefox,webkit}[process.env.DESK_ENGINE??"chromium"]).launch({executablePath:process.env.GREENTICK_BROWSER});
try {
 for(const width of [1440,390,320,768]){
  const page=await browser.newPage({viewport:{width,height:width===1440?900:844},reducedMotion:width===320?'reduce':'no-preference'});
  let paused=false;
  await page.route('**/*',route=>{
   const {origin,pathname}=new URL(route.request().url());
   if(origin!=='https://desk.invalid')return route.abort();
   if(pathname==='/api/demo/status')return route.fulfill({json:{interactive:!paused}});
   const shell=pathname==='/'||routes.rewrites.some(r=>r.source===pathname);
   return route.fulfill({path:'public-dist'+(shell?'/index.html':pathname)});
  });
  await page.goto('https://desk.invalid/');
  const dashboard=page.getByRole('link',{name:/Open dashboard/});
  await expect(dashboard).toHaveCount(1,{timeout:2000});
  await expect(dashboard).toBeInViewport();
  await expect(page.getByRole('link',{name:'Try Telegram demo'}).first()).toBeInViewport();
  await expect(page.locator('.alpine img').first()).toHaveJSProperty('complete',true);
  expect(await page.locator('.alpine img').first().evaluate(i=>i.naturalWidth)).toBeGreaterThan(1000);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  if(process.env.ALPINE_CAPTURE){
   await page.waitForTimeout(1000);
   await page.screenshot({path:process.env.ALPINE_CAPTURE+"/hero-"+width+".jpg",quality:94});
   await page.screenshot({path:process.env.ALPINE_CAPTURE+"/page-"+width+".jpg",quality:90,fullPage:true});
  }
  if(width===320)expect(await page.evaluate(()=>document.getAnimations().length)).toBe(0);
  else {
   await page.getByRole('button',{name:'Pause motion'}).click();
   await page.getByRole('button',{name:'Resume motion'}).click();
  }
  if(width<768)await page.getByRole('button',{name:'Menu'}).click();
  await page.getByRole('link',{name:'Evidence',exact:true}).click();
  await expect(page.locator('#evidence')).toBeInViewport();
  await page.getByRole('link',{name:/PUMP/}).click();
  await expect(page.getByText('Meets policy',{exact:true})).toBeVisible();
  await page.goto('https://desk.invalid/');
  await dashboard.click();
  await page.reload();
  await expect(page.locator('article').filter({hasText:'IRENE'})).toContainText('below the 10 WSOL minimum');
  paused=true;
  await page.goto('https://desk.invalid/');
  await expect(page.locator('a[href="/demo"]')).toHaveCount(0);
  await expect(page.getByText('Telegram demo unavailable').first()).toBeVisible();
  await expect(dashboard).toBeVisible();
  await page.close();
  console.log('Landing passed',width);
 }
}finally{await browser.close()}
