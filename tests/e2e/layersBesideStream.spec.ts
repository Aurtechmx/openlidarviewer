/**
 * A LAS too large for memory streams from disk and keeps the scan that was
 * loaded before it. That scan keeps its row in the Layers section: it is hidden
 * and shown from there, and removing it leaves the streamed scan open.
 */
import { test, expect } from '@playwright/test';
import { dropFixtureFile, suppressOnboardingTour } from './helpers';
import { isBenignPageError } from './pageErrors';
import { syntheticLas } from './reducedLas';

test('a scan loaded before a large LAS keeps its row, and removing it leaves the large LAS open', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  // The device reports little memory, so the second file streams and the first, 900 points, does not.
  await page.addInitScript(() => { Object.defineProperty(navigator, 'deviceMemory', { get: () => 0.001, configurable: true }); });
  await suppressOnboardingTour(page);
  await page.goto('/?test=1');
  const canStream = await page.evaluate(async () => { try { await navigator.storage.getDirectory(); return true; } catch { return false; } });
  test.skip(!canStream, 'this browser gives the page no private file storage, so the file is reduced and not streamed');

  await dropFixtureFile(page, 'terrain-access-utm.las');
  const section = page.locator('.olv-layers-section');
  const row = section.locator('.olv-layer', { hasText: 'terrain-access-utm.las' });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.olv-toast-text')).toBeHidden({ timeout: 60_000 });

  await page.locator('.olv-file-input').first().setInputFiles({ name: 'large.las', mimeType: 'application/octet-stream', buffer: Buffer.from(syntheticLas(120_000)) });
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 120_000 });
  await expect(row).toBeVisible();
  // The streamed scan has its own panel and no row.
  await expect(section.locator('.olv-layer')).toHaveCount(1);

  const show = row.locator('input[type="checkbox"]').first();
  await expect(show).toBeChecked();
  await show.uncheck();
  await expect(show).not.toBeChecked();
  await show.check();
  await row.getByRole('button', { name: /^Remove/ }).click();
  await expect(section.locator('.olv-layer')).toHaveCount(0);
  await expect(section).toBeHidden();
  await expect(page.locator('.olv-empty')).toBeHidden();
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready');
  expect(errors).toEqual([]);
});
