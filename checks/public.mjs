import { cluster } from './cluster.mjs';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { loopback } from './loopback.mjs';
await cluster(async (pool) => {
  await pool.query('UPDATE gt_control SET enabled=true');
  const browser = await { chromium, firefox, webkit }[process.env.DESK_ENGINE ?? 'chromium'].launch({
    executablePath: process.env.GREENTICK_BROWSER,
  });
  const sim = await loopback(pool);
  try {
    async function checkHeader(page) {
      const header = page.locator('header');
      await expect(header.getByRole('link',{name:'Decisions'})).toBeVisible();
      await expect(header.locator('a[href="/demo"], .offline')).toHaveCount(0,{timeout:800});
    }
    async function connect(page, chat) {
      const connectButton = page.getByText('Connect Telegram', { exact: true });
      await expect(connectButton).toHaveCSS('background-color', 'rgb(25, 36, 32)');
      if (process.env.DESK_CAPTURE && !page.url().includes('disconnected'))
        await page.screenshot({
          path: process.env.DESK_CAPTURE + '/pair' + page.viewportSize().width + '.png',
          fullPage: true,
        });
      await checkHeader(page);
      await connectButton.click();
      const link = await page.getByText('Open Telegram', { exact: true }).getAttribute('href');
      await checkHeader(page);
      const code = await sim.start(chat, link);
      await page.getByLabel('Confirmation code').fill(code === '123456' ? '654321' : '123456');
      await page.getByText('Confirm connection').click();
      await expect(page.getByRole('alert')).toContainText('Invalid or expired code');
      await page.getByLabel('Confirmation code').fill(code);
      await page.getByText('Confirm connection').click();
      await expect(page.getByText('Run demo investigation')).toBeVisible();
    }
    const users = [];
    for (const chat of [111, 222]) {
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: chat === 111 ? 390 : 1440, height: 900 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const grain = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('.svg'));
      await page.goto(sim.origin + '/');
      const texture = await grain;
      expect(texture.status()).toBe(200);
      expect(texture.headers()['content-type']).toContain('image/svg+xml');
      if(chat===222){
        await page.getByRole('link',{name:/Open dashboard/}).click();
        await page.getByRole('link',{name:'Telegram demo'}).click();
      }else await page.getByRole('link',{name:'Try Telegram demo'}).first().click();
      await connect(page, chat);
      users.push(page);
    }
    await Promise.all(users.map((p) => p.getByText('Run demo investigation').click()));
    for (const p of users) await expect(p.getByText('Alert accepted by Telegram')).toBeVisible();
    const [a, b] = users;
    for(const p of users) await checkHeader(p);
    const first = a.url(),
      second = b.url();
    expect(first).not.toEqual(second);
    if (process.env.DESK_CAPTURE)
      for (const p of users)
        await p.screenshot({
          path: process.env.DESK_CAPTURE + '/review' + p.viewportSize().width + '.png',
          fullPage: true,
        });
    for (const [owner, other] of [
      [a, second],
      [b, first],
    ]) {
      await owner.goto(other);
      await expect(owner.getByRole('alert')).toContainText(
        'This incident is unavailable in this session. Disconnecting removes previous demo incidents.',
      );
      await expect(owner.getByText('Disconnect', { exact: true })).toHaveCount(0);
      await owner.goto(owner === a ? first : second);
      await expect(owner.getByText('Alert accepted by Telegram')).toBeVisible();
    }
    sim.faults.set(new URL(first).pathname.replace('/demo/', '/api/demo/'), (res) =>
      res.writeHead(502).end(),
    );
    await expect(a.getByRole('alert')).toContainText('Reconnecting');
    await expect(a.getByText('Alert accepted by Telegram')).toBeVisible();
    await sim.ack(111);
    await expect(a.getByText('Run synthetic recovery')).toBeVisible();
    await expect(b.getByText('Run synthetic recovery')).toHaveCount(0);
    await a.reload();
    await a.getByText('Run synthetic recovery').click();
    await expect(a.getByText('Incident resolved', { exact: true })).toBeVisible();
    if (process.env.DESK_CAPTURE)
      await a.screenshot({ path: process.env.DESK_CAPTURE + '/resolved390.png', fullPage: true });
    expect(await a.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await b.reload();
    await expect(b.getByText('Alert accepted by Telegram')).toBeVisible();
    const otherTab = await a.context().newPage();
    await otherTab.goto(first);
    await expect(otherTab.getByText('Pool evidence')).toBeVisible();
    await a.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(otherTab.getByText('Pool evidence')).toHaveCount(0);
    await otherTab.close();
    await expect(a.getByText('Connect Telegram', { exact: true })).toBeVisible();
    await connect(a, 111);
    await a.goto(first);
    await expect(a.getByRole('alert')).toContainText(
      'This incident is unavailable in this session. Disconnecting removes previous demo incidents.',
    );
    sim.faults.set(new URL(second).pathname.replace('/demo/', '/api/demo/'), (res) =>
      res.writeHead(401).end(JSON.stringify({ error: 'Session expired.' })),
    );
    await expect(b.getByRole('alert')).toContainText('Session expired.');
    await expect(b.getByText('Pool evidence')).toHaveCount(0);
    await b.reload();
    await sim.ack(222);
    await b.getByText('Run synthetic recovery').click();
    await expect(b.getByText('Incident resolved', { exact: true })).toBeVisible();
    expect(sim.calls.filter((c) => c.method === 'sendMessage' && c.reply_markup)).toHaveLength(2);
    for(const p of users) await checkHeader(p);
    await pool.query('UPDATE gt_control SET enabled=false');
    await b.goto(sim.origin + '/');
    await expect(b.locator('a[href="/demo"]')).toHaveCount(0);
    await b.getByRole('link', { name: /Open dashboard/ }).click();
    await expect(b.locator('article').filter({ hasText: 'IRENE' })).toContainText(
      'below the 10 WSOL minimum',
    );
    await expect(b.getByText(/alternate pool.*Raydium.*met policy/)).toBeVisible();
    await expect(b.locator('a[href="/demo"]')).toHaveCount(0);
    console.log('Two isolated browsers, reconnect, independent recovery and paused replay passed');
  } finally {
    sim.close();
    await browser.close();
  }
});
