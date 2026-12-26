import { test, expect, type Page } from '@playwright/test';
import { dropDenseGridUtmLas, placeProfile, type MeasureTestApi } from './helpers';

/**
 * A click on a measurement row counts when the list changes while the button is
 * held down, and the change is on the list after the click.
 */
const addDistance = (page: Page) => page.evaluate(() => {
  const api = (window as unknown as { __OLV_TEST_API__: MeasureTestApi }).__OLV_TEST_API__;
  api.setMeasureKind('distance');
  api.placeMeasurementPoint({ x: 1, y: 1, z: 0 });
  api.placeMeasurementPoint({ x: 3, y: 1, z: 0 });
  api.finishMeasurement?.();
});

async function pressOn(page: Page, selector: string): Promise<void> {
  const target = page.locator(selector).first();
  // The list is redrawn when a profile's figures arrive, which can take the row away while it is measured.
  await expect(async () => {
    await target.scrollIntoViewIfNeeded({ timeout: 1_000 });
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }).toPass({ timeout: 15_000 });
  await page.mouse.down();
}

test('a profile opens when the list changes during the click', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await pressOn(page, '.olv-mp-chart-wrap');
  await addDistance(page);
  await page.mouse.up();
  await expect(page.locator('.olv-workbench')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.olv-mp-row')).toHaveCount(2);
});

test('a change made during a press that ends elsewhere still reaches the list', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await pressOn(page, '.olv-mp-chart-wrap');
  await addDistance(page);
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await expect(page.locator('.olv-mp-row')).toHaveCount(2);
  await expect(page.locator('.olv-workbench')).toHaveCount(0);
});
