import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests against a running stack (MongoDB, API and web):
 *   pnpm db:up && pnpm dev      (in one terminal)
 *   pnpm --filter @sealdoc/web e2e
 * E2E_BASE_URL points them elsewhere, e.g. staging.
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e/.results',
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
