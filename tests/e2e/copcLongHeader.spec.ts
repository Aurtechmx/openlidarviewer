import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { withVlrs } from '../helpers/copcVlrs';
import { suppressOnboardingTour } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';

/**
 * The committed COPC with header records added in front of its coordinate
 * system record. Past the first 16 KiB the coordinate system is the same;
 * past 1 MiB it is not read, and the Inspector says so.
 */
async function openWith(page: Page, records: number): Promise<void> {
  const copy = readFileSync(COPC_FIXTURE);
  const padding = Array.from({ length: records }, () => ({ id: 99, data: new Uint8Array(65_000) }));
  const file = withVlrs(copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.length) as ArrayBuffer, padding);
  await suppressOnboardingTour(page);
  await page.goto('/');
  await page.locator('.olv-file-input').first().setInputFiles({ name: 'long.copc.laz', mimeType: 'application/octet-stream', buffer: Buffer.from(file) });
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await page.locator('summary', { hasText: 'Coordinate system' }).first().click();
  await expect(page.locator('.olv-crs-name').first()).toBeVisible({ timeout: 15_000 });
}

test('a coordinate system record past the first 16 KiB of a COPC is shown', async ({ page }) => {
  await openWith(page, 0);
  const shown = async () => [await page.locator('.olv-crs-name').first().textContent(), await page.locator('.olv-crs-epsg').first().textContent()];
  const plain = await shown();
  await openWith(page, 1);
  expect(await shown()).toEqual(plain);
  expect(plain[1]).toMatch(/^EPSG:\d+$/);
  await expect(page.locator('.olv-crs-unread')).toHaveCount(0);
});

test('header records past 1 MiB are stated in the Coordinate system section', async ({ page }) => {
  await openWith(page, 17);
  await expect(page.locator('.olv-crs-unread').first()).toHaveText("The source file's header counts more records than could be read, so a coordinate system record may be missing unless that count is too high.");
});
