import { expect, test } from '@playwright/test';

test('historical demo exposes both verdicts and incident evidence on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByText('Historical demo', { exact: true })).toBeVisible();
  await expect(page.getByText('Coverage maintained', { exact: true })).toBeVisible();
  await expect(page.getByText('Coverage failed', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: /liquidity withdrawal/ }).click();
  await expect(page.getByRole('heading', { name: 'Incident investigation' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Withdrawal transaction/ })).toHaveAttribute('href', /^https:\/\/solscan\.io\/tx\//);
  await expect(page.getByText('0.000679596 WSOL')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('link', {name:'Watchlist',exact:true}).click();
  await expect(page.getByRole('heading', { name: 'Watchlist health' })).toBeVisible();
});
