import { test, expect, type Page } from '@playwright/test';
import { dropDenseGridUtmLas, placeProfile, type MeasureTestApi } from './helpers';
import { placeNote } from './placeNote';

/**
 * A click on a row counts when the list changes while the button is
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

test('a result opens when the results list changes during the click', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const shelf = page.locator('#olv-left-panels .olv-results-shelf');
  await page.mouse.move(1, 1); // a hover tip would cover the toggle
  await shelf.locator('.olv-results-toggle').click();
  const row = '#olv-left-panels .olv-results-row[data-result-type="measurement"]';
  await pressOn(page, `${row} .olv-results-focus`);
  await addDistance(page);
  await page.mouse.up();
  await expect(shelf.locator('[role="status"], [aria-live]').first()).not.toBeEmpty();
  await expect(page.locator(row)).toHaveCount(2);
});

test('a note opens for editing when the list is redrawn during the click', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await placeNote(page, 'North wall');
  await pressOn(page, '.olv-ap-row .olv-ap-edit');
  await page.keyboard.press('a'); // turning the tool on or off redraws the list
  await page.mouse.up();
  await expect(page.locator('.olv-anno-editor')).toBeVisible();
});

test('a measurement name being typed is kept when the list is redrawn', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  await expect(page.locator('.olv-mp-chart-wrap')).toBeVisible();
  await name.fill('North');
  await addDistance(page);
  await expect(page.locator('.olv-mp-row')).toHaveCount(2);
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('North');
  await page.keyboard.type(' bank');
  await addDistance(page);
  await expect(page.locator('.olv-mp-row')).toHaveCount(3);
  await expect(name).toHaveValue('North bank');
  await page.locator('.olv-mp-name').nth(1).focus();
  await addDistance(page); // the list is drawn again from the saved names
  await expect(page.locator('.olv-mp-row')).toHaveCount(4);
  await expect(name).toHaveValue('North bank');
});

test('Enter saves a measurement name carried over a redraw', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  await name.fill('North');
  await addDistance(page);
  await expect(name).toHaveValue('North');
  await name.press('Enter');
  // The row's buttons are named after the saved name.
  await expect(page.locator('.olv-mp-row').first().locator('.olv-mp-copy')).toHaveAttribute('aria-label', 'Copy North');
});

test('a new measurement name stays when a panel button redraws the list', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  await name.fill('North bank');
  await name.press('Enter');
  await page.locator('.olv-measure-panel, .olv-mp').getByRole('button', { name: /chain/i }).first().click();
  await expect(page.locator('.olv-mp-row input[type="checkbox"]').first()).toBeVisible();
  await expect(name).toHaveValue('North bank');
});

test('a name saved with Enter stays when the list redraws with its field still focused', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  // The chart is the last thing the profile brings; no later update refreshes the list.
  await expect(page.locator('.olv-mp-chart-wrap')).toBeVisible();
  await name.fill('North bank');
  await name.press('Enter');
  // A button that takes no focus when pressed, as in Safari, leaves the field focused.
  await page.locator('.olv-measure-panel, .olv-mp').getByRole('button', { name: /chain/i }).first().evaluate((b) => (b as HTMLElement).click());
  await expect(page.locator('.olv-mp-row input[type="checkbox"]').first()).toBeVisible();
  await expect(name).toHaveValue('North bank');
});

test('a name saved by leaving its field stays when the same press redraws the list', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  await expect(page.locator('.olv-mp-chart-wrap')).toBeVisible();
  await name.fill('North bank');
  // No Enter: the press on Chain leaves the field, which saves the name, and its click redraws the list.
  await page.locator('.olv-measure-panel, .olv-mp').getByRole('button', { name: /chain/i }).first().click();
  await expect(page.locator('.olv-mp-row input[type="checkbox"]').first()).toBeVisible();
  await expect(name).toHaveValue('North bank');
  await expect(page.locator('.olv-mp-row').first().locator('.olv-mp-copy')).toHaveAttribute('aria-label', 'Copy North bank');
});
