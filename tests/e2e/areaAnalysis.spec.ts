import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { extractEntry } from '../helpers/zipReader';
import { COPC_FIXTURE, openEptFixture, routeEptFixture } from './streamingFixtures';
import { openAnalysePage, openToolPage, type MeasureTestApi } from './helpers';

/**
 * "Analyse this area" on the committed COPC (900 points on a 1 m grid, real LAZ
 * chunks): the real worker decode and polygon test, the terrain worker and the
 * Analyse panel. The polygon's edges run through grid points, so the counts
 * hold only if points on the edge are included.
 */
async function drawArea(page: Page): Promise<void> {
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await expect(page.locator('.olv-measure-bar')).toBeVisible();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__?: MeasureTestApi }).__OLV_TEST_API__;
    if (!api) throw new Error('__OLV_TEST_API__ not mounted');
    api.setMeasureKind('area');
    for (const [x, y] of [[-8, -8], [8, -8], [8, 8], [-8, 8]]) api.placeMeasurementPoint({ x, y, z: -13 });
    api.finishMeasurement?.();
  });
  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 5_000 });
}

test('analyses every point inside a polygon from the COPC source and states the basis', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await drawArea(page);

  await page.locator('.olv-mp-analyse-area').click();
  const status = page.locator('.olv-analyse-status');
  await expect(status).toContainText('Read from the source inside Area 1: 289 points, 289 used', { timeout: 60_000 });
  await expect(status).toContainText('points on the polygon edge included');
  await expect(status).not.toContainText('Incomplete');
  await expect(page.locator('.olv-area-progress')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('says why an EPT scan cannot be read this way', async ({ page }) => {
  await routeEptFixture(page);
  await page.goto('/?test=1');
  await openEptFixture(page);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await drawArea(page);
  await expect(page.locator('.olv-mp-analyse-area')).toHaveAttribute('aria-disabled', 'true');
  await page.locator('.olv-mp-analyse-area').click({ force: true });
  await expect(page.locator('.olv-lasso-toast-msg')).toContainText('available for COPC only', { timeout: 15_000 });
});

async function openAndDraw(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await drawArea(page);
}

/** Hold the first local file read made from now on. */
async function holdNextRead(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = Blob.prototype.arrayBuffer;
    let first = true;
    Blob.prototype.arrayBuffer = async function () {
      if (first) {
        first = false;
        await new Promise<void>((release) => { Object.assign(window, { releaseRead: release }); });
      }
      return original.call(this);
    };
  });
}
const readHeld = (page: Page) => page.waitForFunction(() => typeof (window as unknown as { releaseRead?: () => void }).releaseRead === 'function');
const releaseRead = (page: Page) => page.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead());

test('a late area read does not replace a newer whole-scan result', async ({ page }) => {
  test.setTimeout(90_000);
  await openAndDraw(page);
  await holdNextRead(page);
  await page.locator('.olv-mp-analyse-area').click();
  await readHeld(page);
  const run = page.locator('.olv-analyse-run');
  await run.click();
  await expect(run).toHaveText('Re-run analysis', { timeout: 30_000 });
  const hist = page.locator('.olv-analyse-hist .olv-analyse-caption').first();
  const current = await hist.textContent();
  await releaseRead(page);
  await expect(page.locator('.olv-area-progress')).toHaveCount(0, { timeout: 30_000 });
  await expect(hist).toHaveText(current!);
  await expect(page.locator('.olv-analyse-status')).not.toContainText('Read from the source inside Area 1');
});

test('an area clicked during a whole-scan run lands, and the run button is free', async ({ page }) => {
  test.setTimeout(90_000);
  await openAndDraw(page);
  await openAnalysePage(page, 'terrain');
  const run = page.locator('.olv-analyse-run');
  await page.evaluate(() => {
    (document.querySelector('.olv-analyse-run') as HTMLElement).click();
    (document.querySelector('.olv-mp-analyse-area') as HTMLElement).click();
  });
  await expect(page.locator('.olv-analyse-status')).toContainText('Read from the source inside Area 1: 289 points', { timeout: 60_000 });
  await expect(run).toBeEnabled();
  await expect(page.locator('.olv-analyse-status')).toContainText('Read from the source inside Area 1');
});

test('the DEM package of an area carries the two-band sensitivity raster and its receipt', async ({ page }) => {
  test.setTimeout(120_000);
  await openAndDraw(page);
  await page.locator('.olv-mp-analyse-area').click();
  await expect(page.locator('.olv-analyse-status')).toContainText('289 points, 289 used', { timeout: 60_000 });
  await expect(page.locator('.olv-export-product-btn', { hasText: 'DEM package (ZIP)' })).toBeEnabled();
  // One return per metre is too sparse for Contour Studio to reveal its export bar, so the package comes from the Export page.
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.evaluate(() => {
    document.querySelector<HTMLInputElement>('.olv-analyse-dem-sensitivity input')!.checked = true;
    [...document.querySelectorAll<HTMLElement>('.olv-export-product-btn')].find((b) => b.textContent === 'DEM package (ZIP)')!.click();
  })]);
  const zip = new Uint8Array(readFileSync((await download.path())!));
  const name = /([A-Za-z0-9._-]+)-dtm\.tif/.exec(new TextDecoder('latin1').decode(zip))![1];
  const tiff = new TextDecoder('latin1').decode(extractEntry(zip, `${name}_sensitivity.tif`)!);
  expect(tiff).toContain('sensitivity_range');
  expect(tiff).toContain('sensitivity_members');
  await expect(page.locator('.olv-analyse-dem-sensitivity')).toContainText('Sensitivity raster included in the DEM package.');
  const receipt = JSON.parse(new TextDecoder().decode(extractEntry(zip, `${name}-area-receipt.json`)!));
  expect(receipt).toMatchObject({ version: 1, read: { status: 'complete' }, counts: { selected: 289, sentToEstimator: 289, marginPoints: 611 } });
  expect(receipt.source.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(receipt.area.ring).toHaveLength(4);
});

test('an area receipt is checked against the open scan, and another source is refused', async ({ page }) => {
  test.setTimeout(150_000);
  await openAndDraw(page);
  await page.locator('.olv-mp-analyse-area').click();
  await expect(page.locator('.olv-analyse-status')).toContainText('289 points, 289 used', { timeout: 60_000 });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.evaluate(() => {
    [...document.querySelectorAll<HTMLElement>('.olv-export-product-btn')].find((b) => b.textContent === 'DEM package (ZIP)')!.click();
  })]);
  const zip = new Uint8Array(readFileSync((await download.path())!));
  const name = /([A-Za-z0-9._-]+)-dtm\.tif/.exec(new TextDecoder('latin1').decode(zip))![1];
  const receipt = extractEntry(zip, `${name}-area-receipt.json`)!;
  const check = async (buffer: Buffer): Promise<void> => {
    await openToolPage(page, 'Measure');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.olv-mp-check-receipt').click()]);
    await chooser.setFiles({ name: 'area-receipt.json', mimeType: 'application/json', buffer });
  };
  await check(Buffer.from(receipt));
  const box = page.locator('.olv-receipt-check');
  await expect(box).toContainText(/all \d+ checks came out the same on this scan\. Not checked: \d+ parts of the receipt, listed last\./, { timeout: 60_000 });
  await expect(box.locator('li')).toContainText(['points selected: same', 'grid origin: same', 'SHA-256 of the whole scan file: not checked']);
  await box.getByRole('button', { name: 'Close the receipt check' }).click();
  await expect(box).toHaveCount(0);

  // A dismissed picker leaves nothing behind, and the next check still runs.
  await openToolPage(page, 'Measure');
  const [dismissed] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.olv-mp-check-receipt').click()]);
  await dismissed.element().evaluate((input) => input.dispatchEvent(new Event('cancel')));
  await page.waitForTimeout(1500);
  await expect(box).toHaveCount(0);
  await expect(page.locator('.olv-receipt-input')).toHaveCount(0);

  const miscounted = JSON.parse(new TextDecoder().decode(receipt));
  miscounted.result.measuredCells -= 1;
  await check(Buffer.from(JSON.stringify(miscounted)));
  await expect(box).toContainText(/Receipt check: 1 of \d+ checks differ on this scan\./, { timeout: 60_000 });
  await expect(box.locator('.olv-receipt-differs')).toHaveText(/^measured cells: 288 stated, 289 here$/);

  const other = JSON.parse(new TextDecoder().decode(receipt));
  other.source.headFingerprint = 'olvsrc1-copc:another-file';
  await check(Buffer.from(JSON.stringify(other)));
  await expect(box).toContainText('Receipt not checked: This file is not the source the receipt was made from.', { timeout: 30_000 });
});
