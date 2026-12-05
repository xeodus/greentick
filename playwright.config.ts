import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:3173";
export default defineConfig({
  testDir: "./tests/browser",
  use: { baseURL, trace: "retain-on-failure", launchOptions: { executablePath: process.env.GREENTICK_CHROMIUM } },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "npm run dev -- --hostname 127.0.0.1 --port 3173",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
});
