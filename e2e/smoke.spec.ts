import { expect, test } from '@playwright/test';

/**
 * Phase 15 expanded smoke journeys. These run against the web app only
 * (playwright.config webServer); authenticated POS journeys need the API
 * + DB stack and are covered by API integration suites until CI gains a
 * full-stack e2e job (see docs/SECURITY_REVIEW.md).
 */
test('home page renders ShopMaster branding', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'ShopMaster' })).toBeVisible();
  await expect(page.getByText(/Shop management for Bangladesh/)).toBeVisible();
});

test('landing links reach login and register pages', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Login' }).first().click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText(/Login to your ShopMaster account/)).toBeVisible();

  await page.goto('/');
  await page.getByRole('link', { name: 'Create your shop' }).first().click();
  await expect(page).toHaveURL(/\/register/);
  await expect(page.getByRole('heading', { name: 'Create your shop' })).toBeVisible();
});

test('protected app route redirects anonymous users to login', async ({ page }) => {
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
});

test('security headers are present on web responses', async ({ page }) => {
  const response = await page.goto('/');
  const headers = response?.headers() ?? {};
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-powered-by']).toBeUndefined();
});
