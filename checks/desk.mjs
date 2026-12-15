import { chromium, firefox, webkit, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import config from '../vercel.json' with { type: 'json' };
const engine = { chromium, firefox, webkit }[process.env.DESK_ENGINE ?? 'chromium'];
const browser = await engine.launch({ executablePath: process.env.GREENTICK_BROWSER });
const origin = 'https://desk.invalid';
try {
  for (const width of [1440, 390, 320, 375, 430, 768, 820, 1280, 1920]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const failures = [];
    page.on('pageerror', (e) => failures.push(e.message));
    let missing = false;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url()),
        path = url.pathname;
      if (url.origin !== origin) {
        failures.push(path);
        return route.abort();
      }
      if (path === '/api/demo/status') return route.fulfill({ json: { interactive: true } });
      const shell =
        path === '/' ||
        config.rewrites.some((r) => new RegExp('^' + r.source.replace(':id', '[^/]+') + '$').test(path));
      const file = 'public-dist' + (shell ? '/index.html' : path);
      if (!existsSync(file) || (missing && path.startsWith('/history/')))
        return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        path: file,
        headers: shell ? Object.fromEntries(config.headers[0].headers.map((h) => [h.key, h.value])) : {},
      });
    });
    const link = (name) => page.getByRole('link', { name });
    const check = async (name) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBe(width);
      expect(failures).toEqual([]);
      if (process.env.DESK_CAPTURE && [1440, 390].includes(width))
        await page.screenshot({
          path: process.env.DESK_CAPTURE + '/' + name + width + '.png',
          fullPage: true,
        });
    };
    await page.goto(origin + '/dashboard');
    await expect(page.getByRole('heading', { name: 'Two withdrawals. One incident.' })).toBeVisible();
    await expect(link('Telegram demo')).toBeVisible();
    await expect(page.locator('article')).toHaveCount(2);
    await check('overview');
    for (const [token, value, file] of [
      ['IRENE', '0.000000005', 'incident'],
      ['PUMP', '4,697.276434370', 'alternate'],
    ]) {
      await link('Inspect ' + token).click();
      await page.reload();
      await expect(page.getByText(value, { exact: false }).first()).toBeVisible();
      if (token === 'PUMP') await expect(page.getByText('Unverified').first()).toBeVisible();
      await check(file);
      await page.getByRole('button', { name: 'Show lamports' }).click();
      await expect(
        page.getByText(token === 'IRENE' ? '5 lamports' : '4,697,276,434,370 lamports', { exact: true }),
      ).toBeVisible();
      await page.locator('summary').click();
      await expect(link('Withdrawal transaction')).toHaveAttribute('href', /^https:\/\/solscan.io\/tx\//);
      await check(file + 'Raw');
      await link('All decisions').click();
    }
    await link('Watchlists').click();
    await expect(page.getByText(/25,000/)).toBeVisible();
    await check('watch');
    if (width === 390) {
      await page.goto(origin + '/dashboard?event=bad');
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(page.locator('article')).toHaveCount(0);
      missing = true;
      await page.goto(origin + '/dashboard');
      await expect(page.getByRole('alert')).toBeVisible();
    }
    await page.close();
    console.log('Evidence desk passed', width);
  }
} finally {
  await browser.close();
}
