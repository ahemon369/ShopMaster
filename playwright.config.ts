import { defineConfig, devices } from '@playwright/test';

/**
 * E2E smoke suite. Requires browsers (`pnpm exec playwright install`) and
 * builds packages + web before serving. Critical journeys grow per phase.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command:
          'pnpm build:packages && pnpm --filter @shopmaster/web build && pnpm --filter @shopmaster/web start',
        url: 'http://localhost:3000',
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
      },
});
