import { expect, test } from '@playwright/test';

test('home page renders ShopMaster branding', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'ShopMaster' })).toBeVisible();
  await expect(page.getByText(/Shop management for Bangladesh/)).toBeVisible();
});
