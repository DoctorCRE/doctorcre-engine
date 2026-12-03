import { expect } from '@playwright/test';

export async function parkedDeals(page, deal = page.locator('.card-open').first()) {
  await page.goto('/deals');
  await expect(deal).toBeVisible();
  await page.getByRole('button', { name: 'Parked', exact: true }).click();
  await expect(page.locator('#parkedToggle')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Parked', exact: true }).click();
  await expect(page.locator('#parkedToggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Today sidebar', exact: true })).toHaveCount(0);
  await expect(page.locator('#appToday')).toBeHidden();
}
