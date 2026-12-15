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
   return route.fulfill({path:'public-dist'+(shell?'/index.html':pathname),
    headers:shell?Object.fromEntries(routes.headers[0].headers.map(h=>[h.key,h.value])):{}});
  });
  await page.goto('https://desk.invalid/');
  const dashboard=page.getByRole('link',{name:/Open dashboard/});
  await expect(dashboard).toHaveCount(1,{timeout:2000});
  await expect(dashboard).toBeInViewport();
  await expect(page.getByRole('link',{name:'Try Telegram demo'}).first()).toBeInViewport();
  await expect(page.locator('.alpine img').first()).toHaveJSProperty('complete',true);
  expect(await page.locator('.alpine img').first().evaluate(i=>i.naturalWidth)).toBeGreaterThan(1000);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  const paper=await dashboard.evaluate(el=>getComputedStyle(el).backgroundColor);
  expect(paper).toBe('rgb(255, 249, 233)');
  const links=page.getByRole('link',{name:'Try Telegram demo'});
  await expect(links).toHaveCount(2);
  for(const link of await links.all())await expect(link).toHaveCSS('background-color',paper,{timeout:800});
  if(process.env.ALPINE_CAPTURE){
   await page.waitForTimeout(1000);
   await page.screenshot({path:process.env.ALPINE_CAPTURE+"/hero-"+width+".jpg",quality:94});
   await page.screenshot({path:process.env.ALPINE_CAPTURE+"/page-"+width+".jpg",quality:90,fullPage:true});
  }
  const seek=async fraction=>page.evaluate(async f=>{
   window.scrollTo({top:innerHeight*f,behavior:'instant'});
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  },fraction);
  const hero=page.locator('.summit');
  const intro=page.locator('.intro');
  if(width===320){
   expect(await page.evaluate(()=>document.getAnimations().length)).toBe(0);
   await seek(.21);
   expect((await hero.boundingBox()).y).toBeLessThan(0);
   await expect(intro).toHaveCSS('opacity','1');
   await seek(0);
  }
  else {
   expect(await page.evaluate(()=>document.getAnimations().map(a=>a.animationName))).toEqual(['grain']);
   await seek(.21);
   expect((await hero.boundingBox()).y).toBeCloseTo(0);
   const alpha=()=>intro.evaluate(el=>Number(getComputedStyle(el).opacity));
   // The evidence section must not cover a still-visible Telegram action.
   expect((await page.locator('#evidence').boundingBox()).y).toBeGreaterThanOrEqual(page.viewportSize().height);
   const mid=await alpha();
   expect(mid).toBeGreaterThan(0);
   expect(mid).toBeLessThan(1);
   await page.waitForTimeout(200);
   expect(await alpha()).toBe(mid);
   await seek(.33);
   expect((await page.locator('#evidence').boundingBox()).y).toBeGreaterThanOrEqual(page.viewportSize().height);
   await seek(.75);
   await expect(intro).toBeHidden();
   await seek(1.36);
   await expect(page.locator('#evidence')).toHaveCSS('opacity','1');
   await seek(.21);
   expect(await alpha()).toBe(mid);
   await seek(0);
   await expect(intro).toHaveCSS('opacity','1');
   await page.getByRole('button',{name:'Pause motion'}).click();
   await expect(page.locator('.grain')).toHaveCSS('animation-play-state','paused');
   await page.getByRole('button',{name:'Resume motion'}).click();
   await seek(0);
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
