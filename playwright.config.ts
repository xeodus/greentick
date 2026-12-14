import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './browser',
  use: {
    baseURL: 'http://127.0.0.1:5318',
    launchOptions: process.env.GREENTICK_BROWSER ? { executablePath: process.env.GREENTICK_BROWSER } : {},
  },
  webServer: {
    command: 'node service.ts',
    url: 'http://127.0.0.1:5318/healthz',
    env: { PORT: '5318', GREENTICK_MODE: 'demo' },
    reuseExistingServer: false,
  },
});
