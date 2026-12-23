import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests', testMatch: '**/phase1-web.spec.ts', workers: 1, timeout: 120000,
  use: { baseURL: 'http://127.0.0.1:5174', headless: true, channel: 'chromium', launchOptions: { timeout: 60000, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined }, viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { command: 'node scripts/test-servers.mjs', url: 'http://127.0.0.1:5174', reuseExistingServer: false, timeout: 120000, env: { SYNAPSE_TEST_PREVIEW: process.env.SYNAPSE_TEST_PREVIEW || 'false' } }
})
