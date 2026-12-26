/**
 * Repeat analysis on a COPC scan, from the receipt the app writes: the files
 * and what they state before a run, the repeat with its checks, the checkpoint
 * comparison on the repeated grid, the terrain put on the panel by hand, and
 * the review package made after that. A receipt that does not repeat, a cancel,
 * and a scan that is replaced leave the panel as it was. A page served over
 * plain HTTP repeats a receipt too.
 */
import { chromium, test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { extractEntry } from '../helpers/zipReader';
import { readZipDirectory, readZipEntry } from '../../src/io/zipRead';
import { COPC_FIXTURE } from './streamingFixtures';
import { dropTinyLas, firePaletteAction, openAnalysePage, type MeasureTestApi } from './helpers';
import { boundaryText } from '../helpers/boundaryGeoJson';

type Json = Record<string, Record<string, unknown>>;
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Repeat analysis' });
const status = (page: Page) => dialog(page).locator('[role="status"]');
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const pick = (page: Page, label: string, name: string, content: string) =>
  dialog(page).locator(`input[type="file"][aria-label^="${label}"]`).setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
const recipe = (...steps: object[]) => JSON.stringify({ format: 'olv.analysis-recipe', version: 1, steps });
const AREA = { op: 'repeat-area', source: 'active-copc', receipt: 'area-receipt' };
const COMPARE = { op: 'compare-checkpoints', table: 'survey', tolerance: 0.15, unit: 'm' };
const REVIEW = { op: 'preview-review', includeCheckpointSummary: true };

async function openScan(page: Page, url = '/?test=1'): Promise<void> {
  await page.goto(url);
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
}

/** The receipt inside the DEM package of the area on the Analyse panel. */
async function savedReceipt(page: Page): Promise<Json> {
  await expect(page.locator('.olv-export-product-btn', { hasText: 'DEM package (ZIP)' })).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.evaluate(() => {
    [...document.querySelectorAll<HTMLElement>('.olv-export-product-btn')].find((b) => b.textContent === 'DEM package (ZIP)')!.click();
  })]);
  const zip = new Uint8Array(readFileSync((await download.path())!));
  const name = /([A-Za-z0-9._-]+)-dtm\.tif/.exec(new TextDecoder('latin1').decode(zip))![1];
  return JSON.parse(new TextDecoder().decode(extractEntry(zip, `${name}-area-receipt.json`)!)) as Json;
}

/** Draw a 16 m square, analyse it and take its receipt. */
async function drawnReceipt(page: Page): Promise<Json> {
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: MeasureTestApi }).__OLV_TEST_API__;
    api.setMeasureKind('area');
    for (const [x, y] of [[-8, -8], [8, -8], [8, 8], [-8, 8]]) api.placeMeasurementPoint({ x, y, z: -13 });
    api.finishMeasurement?.();
  });
  await page.locator('.olv-mp-analyse-area').click();
  await expect(page.locator('.olv-analyse-status')).toContainText('289 points, 289 used', { timeout: 60_000 });
  return savedReceipt(page);
}

/** 25 independent checkpoints inside the receipt's area. */
function survey(receipt: Json): string {
  const [x0, y0] = receipt.area!.bounds as number[];
  const rows = ['id,easting,northing,elevation,usage'];
  for (let i = 0; i < 25; i++) rows.push(`P${i},${x0! + 2 + 3 * (i % 5)},${y0! + 2 + 3 * Math.floor(i / 5)},100,independent`);
  return rows.join('\n');
}

/** Count reads of the open file, and hold the next one when asked. */
async function watchReads(page: Page, hold = false): Promise<void> {
  await page.evaluate((h) => {
    const w = window as unknown as { reads: number; releaseRead?: () => void };
    const original = Blob.prototype.arrayBuffer;
    let first = h;
    w.reads = 0;
    Blob.prototype.arrayBuffer = async function () {
      // The chosen files are small slices; the scan's are the slices of its own file.
      w.reads++;
      if (first) {
        first = false;
        await new Promise<void>((release) => { w.releaseRead = release; });
      }
      return original.call(this);
    };
  }, hold);
}
const reads = (page: Page) => page.evaluate(() => (window as unknown as { reads: number }).reads);

async function openFromStudio(page: Page): Promise<void> {
  await openAnalysePage(page, 'terrain');
  const studio = page.locator('.olv-process-studio');
  if (!(await studio.isVisible())) await page.locator('.olv-analyse-page[data-page="terrain"] .olv-why-summary').click();
  await studio.getByRole('button', { name: 'Repeat analysis' }).click();
  await expect(dialog(page)).toBeVisible();
}

/** The figures of the terrain on the panel. */
const heading = (page: Page) => page.locator('.olv-analyse-hist .olv-analyse-caption').first().textContent();

test('repeats a receipt, compares checkpoints on the repeated grid, and changes the panel and the package by hand only', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openScan(page);
  const receipt = await drawnReceipt(page);
  // Another terrain is on the panel before the repeat.
  await openAnalysePage(page, 'terrain');
  const analyse = page.locator('.olv-analyse-run');
  await analyse.click();
  await expect(page.locator('.olv-analyse-status')).not.toContainText('Read from the source inside Area 1');
  await expect(analyse).toBeEnabled({ timeout: 60_000 });
  const before = await heading(page);

  await openFromStudio(page);
  await watchReads(page);
  await pick(page, 'Recipe', 'a.olvrecipe.json', recipe(AREA, COMPARE, REVIEW));
  await expect(status(page)).toHaveText('Choose the area receipt to repeat.');
  await pick(page, 'Area receipt', 'r.json', JSON.stringify(receipt));
  await expect(status(page)).toHaveText('Choose the checkpoint file the recipe compares with.');
  // A height with a comma inside: past the last column on line 2, in the place of the usage on line 3.
  const columnCheck = dialog(page).getByLabel('Column check');
  const split = survey(receipt).replace(',100,independent', ',100,25,independent').replace(',100,independent', ',100,75');
  await pick(page, 'Checkpoint file', 'split.csv', split);
  await expect(columnCheck).toContainText('Line 2 is not read: it has more fields than the header names.');
  await expect(columnCheck).toContainText('Line 3 has 100,75, read as 100 and then 75.');
  await pick(page, 'Checkpoint file', 'c.csv', survey(receipt));
  await expect(columnCheck).toHaveText('');
  await expect(status(page)).toHaveText('Ready to run. Nothing has been read from the scan yet.');
  // One read for each of the four chosen files, none for the scan.
  expect(await reads(page)).toBe(4);
  const facts = dialog(page).locator('.olv-repeat-facts');
  for (const part of [receipt.source!.sha256 as string, receipt.source!.headFingerprint as string, 'EPSG:', 'Estimated read', 'Settings SHA-256']) await expect(facts).toContainText(part);
  await expect(dialog(page).getByLabel('Column for X (easting)')).toHaveValue('1');

  await button(page, 'Run repeat').click();
  await expect(status(page)).toContainText('The repeat matches the receipt: 31 of 31 checks are the same.', { timeout: 60_000 });
  const result = dialog(page).getByRole('region', { name: 'Result' });
  await expect(result).toContainText('the SHA-256 of the whole file');
  await expect(result).toContainText('25 independent checkpoints on the terrain');
  await expect(result.locator('.olv-repeat-checks tbody tr')).toHaveCount(31);
  await expect(button(page, 'Preview a review package')).toBeDisabled();
  expect(await heading(page)).toBe(before);

  const [saved] = await Promise.all([page.waitForEvent('download'), button(page, 'Save the run record').click()]);
  expect(saved.suggestedFilename()).toBe('analysis-run.json');
  const record = JSON.parse(readFileSync((await saved.path())!, 'utf8')) as Json;
  expect(record).toMatchObject({ format: 'olv.analysis-run', version: 1, identityScope: 'whole-file', stop: null, steps: [{ state: 'done' }, { state: 'done' }, { state: 'waiting' }] });

  await button(page, 'Use this terrain').click();
  await expect(status(page)).toHaveText('The repeated terrain is on the Analyse panel.', { timeout: 60_000 });
  await button(page, 'Preview a review package').click();
  await expect(dialog(page)).toHaveCount(0);
  const make = page.getByRole('dialog', { name: 'Create review package' });
  const summary = make.getByRole('checkbox', { name: 'Checkpoint summary' });
  await expect(summary).toBeEnabled({ timeout: 30_000 });
  await expect(summary).not.toBeChecked();
  await summary.check();
  await make.getByRole('checkbox', { name: 'Scan report (PDF)' }).uncheck();
  await make.getByRole('button', { name: 'Create package' }).click();
  const panel = page.locator('.olv-review-panel');
  await expect(panel).toContainText('Preview of', { timeout: 60_000 });
  const [made] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Download package' }).click()]);
  const blob = new Blob([readFileSync((await made.path())!)]);
  const text = (await Promise.all((await readZipDirectory(blob)).map(async (e) => Buffer.from(await readZipEntry(blob, e)).toString('utf8')))).join('\n');
  expect(text).toContain((record.comparison as { comparisonId: string }).comparisonId);
  // The terrain put on the panel gives the same receipt again.
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  const again = await savedReceipt(page);
  expect(again).toEqual(receipt);
  expect(errors).toEqual([]);
});

test('a receipt that does not repeat, a cancel and a replaced scan leave the panel as it was', async ({ page }) => {
  test.setTimeout(240_000);
  await openScan(page);
  const receipt = await drawnReceipt(page);
  const before = await heading(page);
  await openFromStudio(page);
  await pick(page, 'Recipe', 'a.olvrecipe.json', recipe(AREA, COMPARE));
  const other = structuredClone(receipt);
  other.source!.headFingerprint = 'olvsrc1-copc:other';
  await pick(page, 'Area receipt', 'other.json', JSON.stringify(other));
  await expect(status(page)).toHaveText('other.json was not used. This file is not the source the receipt was made from.');
  const changed = structuredClone(receipt);
  changed.result!.supportMask = 'b'.repeat(64);
  await pick(page, 'Area receipt', 'changed.json', JSON.stringify(changed));
  await pick(page, 'Checkpoint file', 'c.csv', survey(receipt));
  await expect(button(page, 'Run repeat')).toBeEnabled();
  await button(page, 'Run repeat').click();
  await expect(status(page)).toHaveText('The repeat does not match the receipt: 1 of 31 checks differ.', { timeout: 60_000 });
  await expect(dialog(page).locator('.olv-repeat-checks tbody tr').first()).toContainText('support mask');
  await expect(dialog(page).locator('.olv-repeat-steps')).toContainText('Not run');
  await expect(button(page, 'Use this terrain')).toHaveCount(0);

  await pick(page, 'Area receipt', 'r.json', JSON.stringify(receipt));
  await expect(button(page, 'Run repeat')).toBeEnabled();
  await watchReads(page, true);
  await button(page, 'Run repeat').click();
  await page.waitForFunction(() => typeof (window as unknown as { releaseRead?: () => void }).releaseRead === 'function');
  await page.keyboard.press('Enter'); // Cancel run holds the focus.
  await expect(status(page)).toHaveText('The repeat was cancelled. The terrain on the Analyse panel is as it was.');
  await expect(button(page, 'Run repeat')).toBeFocused();
  await page.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead());

  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('The repeat matches the receipt', { timeout: 60_000 });
  expect(await heading(page)).toBe(before);
  await dropTinyLas(page);
  // The drawn area is unsaved work, so the app asks first.
  await page.getByRole('dialog', { name: 'Replace the open scan?' }).getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(status(page)).toContainText('the repeat was dropped', { timeout: 30_000 });
  await expect(button(page, 'Use this terrain')).toHaveCount(0);
  await expect(button(page, 'Run repeat')).toBeDisabled();

  // The palette and the Process Studio give the same reason on the LAS scan.
  await button(page, 'Close').click();
  const why = 'Repeat analysis reads a COPC scan. Open the COPC file the area receipt was made from.';
  await openAnalysePage(page, 'terrain');
  const studio = page.locator('.olv-process-studio');
  if (!(await studio.isVisible())) await page.locator('.olv-analyse-page[data-page="terrain"] .olv-why-summary').click();
  await expect(studio.getByRole('button', { name: 'Repeat analysis' })).toBeDisabled();
  await expect(studio.locator('.olv-ps-repeat')).toContainText(why);
  await page.keyboard.press('ControlOrMeta+KeyK');
  await page.locator('.olv-palette-input').fill('repeat analysis');
  const row = page.locator('.olv-palette-row', { hasText: 'Repeat analysis' }).first();
  await expect(row).toContainText(why);
  await expect(row).toHaveAttribute('aria-disabled', 'true');
});

test('repeats a receipt on a page served over plain HTTP', async ({ baseURL }, info) => {
  // Only Chromium takes the flag that maps the host name.
  test.skip(info.project.name !== 'deterministic', 'the host mapping is a Chromium flag');
  test.setTimeout(180_000);
  // A plain HTTP page on another host than localhost is not a secure context.
  const browser = await chromium.launch({ channel: info.project.use.channel, args: ['--host-resolver-rules=MAP 10.9.9.9 localhost'] });
  try {
    const context = await browser.newContext({ storageState: info.project.use.storageState as string | undefined, viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    await openScan(page, `http://10.9.9.9:${new URL(baseURL!).port}/?test=1`);
    expect(await page.evaluate(() => [isSecureContext, typeof crypto.subtle])).toEqual([false, 'undefined']);
    const receipt = await drawnReceipt(page);
    expect(receipt.source!.headFingerprint).toMatch(/^olvsrc1-copc:[0-9a-f]{64}$/);
    await openFromStudio(page);
    await pick(page, 'Recipe', 'a.olvrecipe.json', recipe(AREA));
    await pick(page, 'Area receipt', 'r.json', JSON.stringify(receipt));
    await button(page, 'Run repeat').click();
    await expect(status(page)).toContainText('The repeat matches the receipt: 31 of 31 checks are the same.', { timeout: 60_000 });
  } finally {
    await browser.close();
  }
});

test('repeats the receipt of a boundary file from the command palette', async ({ page }) => {
  test.setTimeout(180_000);
  await openScan(page);
  await firePaletteAction(page, 'analyze by boundary', 'Analyse by boundary');
  const boundary = page.getByRole('dialog', { name: 'Analyse by boundary' });
  const ring = [[500_006.5, 4_100_006.5], [500_022.5, 4_100_006.5], [500_022.5, 4_100_022.5], [500_006.5, 4_100_022.5]] as const;
  await boundary.locator('input[type="file"]').setInputFiles({ name: 'pad.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(boundaryText(ring, 32613)) });
  await boundary.getByRole('button', { name: 'Run analysis' }).click();
  await expect(boundary.locator('[role="status"]')).toContainText('North pad is analysed.', { timeout: 60_000 });
  await boundary.getByRole('button', { name: 'Close', exact: true }).click();
  const receipt = await savedReceipt(page);
  expect(receipt.area!.imported).toBeTruthy();
  await firePaletteAction(page, 'repeat analysis', 'Repeat analysis');
  await pick(page, 'Recipe', 'a.olvrecipe.json', recipe(AREA));
  await pick(page, 'Area receipt', 'r.json', JSON.stringify(receipt));
  await expect(dialog(page).locator('.olv-repeat-facts')).toContainText('North pad, from a boundary file');
  await button(page, 'Run repeat').click();
  await expect(status(page)).toContainText('The repeat matches the receipt', { timeout: 60_000 });
});

test('fits a phone, runs by keyboard, and gives the focus back', async ({ page }) => {
  test.setTimeout(180_000);
  await openScan(page);
  const receipt = await drawnReceipt(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const from = page.locator('.olv-tool', { hasText: 'Frame all' });
  await expect(from).toBeVisible();
  await from.focus();
  await page.keyboard.press('ControlOrMeta+KeyK');
  await page.locator('.olv-palette-input').fill('repeat analysis');
  await expect(page.locator('.olv-palette-row').first()).toContainText('Repeat analysis');
  await page.keyboard.press('Enter');
  await pick(page, 'Recipe', 'a.olvrecipe.json', recipe(AREA, COMPARE));
  await pick(page, 'Area receipt', 'r.json', JSON.stringify(receipt));
  await pick(page, 'Checkpoint file', 'c.csv', survey(receipt));
  await expect(button(page, 'Run repeat')).toBeEnabled();
  const fits = async (): Promise<void> => {
    const card = (await dialog(page).boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(390);
    expect(await dialog(page).locator('.olv-repeat-dialog').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    for (const name of ['Close', 'Cancel run', 'Run repeat']) {
      const b = (await button(page, name).boundingBox())!;
      expect(b.y + b.height).toBeLessThanOrEqual(844);
    }
  };
  await fits();
  await button(page, 'Run repeat').focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('The repeat matches the receipt', { timeout: 60_000 });
  await expect(button(page, 'Use this terrain')).toBeFocused();
  await fits();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(from).toBeFocused();
  // A second visit starts empty and closes the same way.
  await firePaletteAction(page, 'repeat analysis', 'Repeat analysis');
  await expect(dialog(page)).toHaveCount(1);
  await expect(status(page)).toHaveText('Choose a recipe and an area receipt.');
  await expect(button(page, 'Run repeat')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
});
