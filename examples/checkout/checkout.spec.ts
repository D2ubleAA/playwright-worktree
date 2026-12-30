import { test, expect } from 'playwright-worktree/test';

test('a shopper can complete checkout', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Buy' }).click();
  await expect(page.getByRole('status')).toHaveText('Order confirmed 18');
});
