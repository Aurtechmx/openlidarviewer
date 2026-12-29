import { test, expect } from '@playwright/test';
import { dropFixtureFile, suppressOnboardingTour, useAdvancedInspector } from './helpers';

/** A browser whose graphics process hangs leaves `requestAdapter()` pending; the scan still opens, with WebGL 2. */
test('a file opens when the browser never answers the WebGPU adapter request', async ({ page }) => {
  await suppressOnboardingTour(page);
  await useAdvancedInspector(page);
  await page.addInitScript(() => {
    const asked = window as unknown as { __adapterAsked?: number };
    const requestAdapter = (): Promise<unknown> => {
      asked.__adapterAsked = (asked.__adapterAsked ?? 0) + 1;
      return new Promise(() => {});
    };
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter } });
  });
  await page.goto('/');
  await dropFixtureFile(page, 'tiny.las');
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 45_000 });
  expect(await page.evaluate(() => (window as unknown as { __adapterAsked?: number }).__adapterAsked)).toBe(1);
  await expect(page.locator('summary', { hasText: 'Scan report' })).toBeVisible();
});
