import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { showWorkspaceMode } from './helpers';

/**
 * The image export of a scan with no CRS cannot be placed on a map. It
 * downloads the view as a PNG named for what it is, and a message says why.
 */
test('the image export of a scan with no CRS is named a view capture and says why', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomNoCrs, 'no-crs.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await showWorkspaceMode(page, 'output');
  const section = page.locator('details.olv-section-collapsible', { has: page.locator('summary', { hasText: 'Image export' }) });
  await section.evaluate((d) => { (d as HTMLDetailsElement).open = true; });
  const button = section.getByRole('button', { name: 'View capture' });
  await expect(button).toBeEnabled({ timeout: 20_000 });
  const download = page.waitForEvent('download');
  await button.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('no-crs-view-capture.png');
  expect([...readFileSync((await file.path())!).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const message = page.locator('.olv-lasso-toast.olv-visible');
  await expect(message).toContainText('Saved the view on screen, not a placed map image: the scan has no projected or geographic coordinate system');
  await expect(message).toBeVisible();
});
