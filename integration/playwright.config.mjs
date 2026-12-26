import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './browser',
  globalSetup: './browser/build.mjs',
  reporter: 'list',
  workers: 2,
  timeout: 30000,
  expect: { timeout: 10000 },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit', viewport: { width: 390, height: 844 } } }
  ]
});
