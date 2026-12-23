import { defineConfig } from '@playwright/test'
export default defineConfig({
 testDir: '.', testMatch: '**/phase1-web.spec.ts', workers: 1, timeout: 120000,
 use: { baseURL: 'http://127.0.0.1:5176', headless: true, channel: 'chromium', launchOptions: { timeout: 60000 }, viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
 webServer: { command: 'node node_modules/vite/bin/vite.js --port 5176 --strictPort --mode browser-test-phase1-ui', cwd: process.cwd(), url: 'http://127.0.0.1:5176', reuseExistingServer: false, timeout: 120000, env: { SYNAPSE_ENABLE_GENERATION: 'false' } }
})
