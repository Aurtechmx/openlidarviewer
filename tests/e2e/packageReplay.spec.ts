/**
 * A review package that carries the points and receipt of an analysed area.
 * The inputs are unticked in the dialog, with their size and what they
 * disclose. A new page with no scan opens the package, computes the terrain
 * from it and finds the receipt's support and heights again; the scan stays
 * unchecked. Nothing is requested from another address. A read of the points
 * can be stopped, and the dialog then makes the package without them.
 */
import { readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { COPC_FIXTURE } from './streamingFixtures';
import { dropBytes } from './geomFixtures';
import { firePaletteAction, type MeasureTestApi } from './helpers';

/** Analyse an area of the fixture and open the package dialog, with the box for the replay inputs. */
async function packageDialog(page: Page): Promise<{ make: Locator; box: Locator }> {
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: MeasureTestApi }).__OLV_TEST_API__;
    api.setMeasureKind('area');
    for (const [x, y] of [[-8, -8], [8, -8], [8, 8], [-8, 8]]) api.placeMeasurementPoint({ x, y, z: -13 });
    api.finishMeasurement?.();
  });
  await page.locator('.olv-mp-analyse-area').click();
  await expect(page.locator('.olv-analyse-status')).toContainText('289 points, 289 used', { timeout: 60_000 });

  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  const box = make.getByRole('checkbox', { name: /^Terrain replay inputs \(900 points, \d+ KB\)$/ });
  await expect(box).toBeEnabled({ timeout: 30_000 });
  return { make, box };
}

test('an area terrain is computed again from its package in a page without the scan', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { make, box } = await packageDialog(page);
  await expect(box).not.toBeChecked();
  const disclosed = make.getByRole('region', { name: 'What the terrain replay inputs disclose' });
  await expect(disclosed).toBeHidden();
  await box.check();
  await expect(disclosed).toContainText('900 points: 289 inside the area and 611 in the margin');
  await expect(disclosed).toContainText('They give the location: X ');
  await make.getByRole('checkbox', { name: 'Scan report (PDF)' }).uncheck();
  await make.getByRole('button', { name: 'Create package' }).click();
  const preview = page.locator('.olv-review-panel');
  await expect(preview).toContainText('The coordinates and classes of 900 points', { timeout: 60_000 });
  const [saved] = await Promise.all([page.waitForEvent('download'), preview.getByRole('button', { name: 'Download package' }).click()]);
  const bytes = new Uint8Array(readFileSync((await saved.path())!));

  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const other = await context.newPage();
    const origin = new URL(page.url()).host;
    const elsewhere: string[] = [];
    other.on('request', (r) => { const u = new URL(r.url()); if (/^http/.test(u.protocol) && u.host !== origin) elsewhere.push(r.url()); });
    await other.goto('/?test=1');
    await expect(other.locator('.olv-empty-title')).toBeVisible();
    await dropBytes(other, bytes, 'area.olvreview');
    const review = other.locator('.olv-review-panel');
    await expect(review).toContainText('Files: the replay files match the package.', { timeout: 60_000 });
    await expect(review).toContainText('Terrain: not computed again.');
    await review.getByRole('button', { name: 'Compute the terrain again' }).click();
    await expect(review).toContainText('The cells with support and every height are the same as in the receipt.', { timeout: 60_000 });
    await expect(review).toContainText(/Not checked: \d+ parts of the receipt, listed last\./);
    await expect(review.locator('li').filter({ hasText: /^names of the area, the scan file and the software: not checked$/ })).toBeVisible();
    await expect(review).toContainText('Scan: not checked.');
    await expect(review.getByRole('button', { name: 'Cancel', exact: true })).toBeHidden();
    await review.getByRole('button', { name: 'Check against the open scan' }).click();
    await expect(review).toContainText('needs the COPC scan it was made from to be open');
    await expect(other.locator('.olv-layer')).toHaveCount(0);
    expect(elsewhere).toEqual([]);
    await review.locator('.olv-review-section', { hasText: 'Terrain replay' }).screenshot({ path: test.info().outputPath('replay-section.png') });
  } finally {
    await context.close();
  }
});

test('the read of the replay points can be stopped, and the dialog stays usable', async ({ page }) => {
  test.setTimeout(240_000);
  const { make, box } = await packageDialog(page);
  await box.check();
  await make.getByRole('checkbox', { name: 'Scan report (PDF)' }).uncheck();
  // Reads of the file wait from here until the page is told to go on.
  await page.evaluate(() => {
    const w = window as unknown as { goOn: () => void };
    const real = Blob.prototype.arrayBuffer;
    const gate = new Promise<void>((r) => { w.goOn = () => { Blob.prototype.arrayBuffer = real; r(); }; });
    Blob.prototype.arrayBuffer = async function (this: Blob) { await gate; return real.call(this); };
  });
  const create = make.getByRole('button', { name: 'Create package' });
  await create.click();
  const status = make.getByRole('status').filter({ hasText: /900 points|No package/ });
  await expect(status).toHaveText('Reading the 900 points from the scan again.');
  await expect(create).toBeDisabled();
  const stop = make.getByRole('button', { name: 'Stop reading' });
  await expect(stop).toBeFocused();
  await make.screenshot({ path: test.info().outputPath('reading.png') });
  await stop.click();
  await expect(status).toHaveText('Reading was stopped. No package was made.');
  await expect(create).toBeFocused();
  await expect(make.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as { goOn: () => void }).goOn());
  await expect(page.locator('.olv-review-panel')).toHaveCount(0);

  await box.uncheck();
  await create.click();
  const preview = page.locator('.olv-review-panel');
  await expect(preview.getByRole('button', { name: 'Download package' })).toBeVisible({ timeout: 60_000 });
  await expect(preview).not.toContainText('The coordinates and classes of 900 points');
  await expect(preview).not.toContainText('replay inputs are left out');
});
