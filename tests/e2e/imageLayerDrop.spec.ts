import { test, expect, type Page } from '@playwright/test';
import { geomFixtures, dropBytes } from './geomFixtures';
import { waitForCameraSettled } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';

/**
 * A GeoTIFF dropped on a scan in the same CRS gets its own row in the Layers
 * section, also over a streamed scan, which has no row of its own. One that
 * lies away from the scan says so, with the distance, and the camera stays
 * where it was.
 */

/** A 40 x 30 pixel, 1 m, 8-bit GeoTIFF in EPSG:32613 with its lower-left corner at the given position. */
async function tiff(xllCorner: number, yllCorner: number): Promise<Uint8Array> {
  const { writeGeoTiff } = await import('../../src/terrain/export/demGeoTiff');
  const cols = 40;
  const rows = 30;
  return writeGeoTiff({
    values: Uint8Array.from({ length: cols * rows }, (_, i) => (i * 7) % 250),
    coverage: new Uint8Array(cols * rows).fill(1),
    cols, rows, cellSize: 1, xllCorner, yllCorner, epsg: 32613, band: 'uint8',
  });
}

/** Camera position and target in metres, to the micrometre. */
const pose = (page: Page) => page.evaluate(() => {
  const p = (window as unknown as { __OLV_TEST_API__: { getCameraPose(): { position: number[]; target: number[] } } }).__OLV_TEST_API__.getCameraPose();
  return [...p.position, ...p.target].map((c) => Math.round(c * 1e6) / 1e6);
});

test('a GeoTIFF dropped on a scan gets a Layers row, and one away from the scan says how far', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/?test=1');
  // The scan covers E 500000 to 500040, N 4000000 to 4000030.
  await dropBytes(page, (await geomFixtures()).geomA, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });

  const row = (name: string) => page.locator('.olv-image-layer', { hasText: name });
  await dropBytes(page, await tiff(500_000, 4_000_000), 'on-scan.tif');
  await expect(row('on-scan.tif')).toBeVisible({ timeout: 30_000 });
  await expect(row('on-scan.tif')).toContainText('40 × 30 px');
  await expect(row('on-scan.tif')).not.toContainText('outside the scan');
  await expect(row('on-scan.tif').locator('.olv-image-layer-note')).toBeHidden();
  await expect(row('on-scan.tif').getByRole('checkbox', { name: 'Show on-scan.tif' })).toBeChecked();

  await waitForCameraSettled(page);
  const before = await pose(page);
  await dropBytes(page, await tiff(500_540, 4_000_000), 'away.tif');
  await expect(row('away.tif')).toContainText(/outside the scan’s extent, 500(\.\d+)? m away/, { timeout: 30_000 });
  await expect(page.locator('.olv-lasso-toast.olv-visible')).toContainText('away.tif lies outside the scan’s extent');
  await expect(page.locator('.olv-image-layer')).toHaveCount(2);
  await waitForCameraSettled(page);
  expect(await pose(page)).toEqual(before);

  // Fit is the way to it, and Remove leaves the other layer.
  await row('away.tif').getByRole('button', { name: 'Fit' }).click();
  await expect.poll(() => pose(page)).not.toEqual(before);
  await row('away.tif').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.olv-image-layer')).toHaveCount(1);
  await expect(row('on-scan.tif')).toBeVisible();
});

test('over a streamed scan the image is hidden, faded, framed and removed from its row', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/?test=1');
  // The scan covers E 500000 to 500029, N 4100000 to 4100029.
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 60_000 });
  const section = page.locator('.olv-layers-section');
  await expect(section).toBeHidden();

  await dropBytes(page, await tiff(500_000, 4_100_000), 'on-scan.tif');
  const row = section.locator('.olv-image-layer', { hasText: 'on-scan.tif' });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('40 × 30 px');
  // The scan has no row, so the group and comparison controls stay away.
  await expect(section.getByRole('button', { name: 'New group' })).toBeHidden();
  const show = row.getByRole('checkbox', { name: 'Show on-scan.tif' });
  await show.uncheck();
  await expect(show).not.toBeChecked();
  await show.check();
  await row.getByRole('slider', { name: 'Opacity of on-scan.tif' }).fill('40');
  // The image was framed when it was placed, so the scan is framed first.
  await page.locator('.olv-tool', { hasText: 'Frame all' }).click();
  await waitForCameraSettled(page);
  const before = await pose(page);
  await row.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(() => pose(page)).not.toEqual(before);
  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.olv-image-layer')).toHaveCount(0);
  await expect(section).toBeHidden();
  await expect(page.locator('.olv-streaming-panel')).toBeVisible();
});
