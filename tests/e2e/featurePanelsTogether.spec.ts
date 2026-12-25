import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dropBytes } from './geomFixtures';
import { dropTinyLas, expectHittable, firePaletteAction, waitForCameraSettled, WORKBENCH_WIDE, type MeasureTestApi } from './helpers';
import { analyse, openAndAnalyse, openInspection, openScanWithGap, panelOf, watch } from './terrainInspectionScan';
import { COPC_FIXTURE } from './streamingFixtures';
import { extractEntry } from '../helpers/zipReader';

/**
 * Inspect terrain, the checkpoint review, the Profile Workbench, Open reference
 * terrain and the command palette open at the same time on one scan.
 */

const review = (page: Page): Locator => page.getByRole('complementary', { name: 'Checkpoints on the scan' });
const button = (panel: Locator, name: string): Locator => panel.getByRole('button', { name, exact: true });
const at = (i: number): { x: number; y: number } => ({ x: 2.2 + 3 * (i % 5), y: 2.2 + 3 * Math.floor(i / 5) });
const CSV = `id,x,y,z,usage\n${Array.from({ length: 25 }, (_, i) => `p${i},${500_000 + at(i).x},${4_000_000 + at(i).y},100.1,independent`).join('\n')}\n`;

async function openReview(page: Page): Promise<void> {
  await firePaletteAction(page, 'compare with checkpoints', 'Compare with checkpoints');
  const dialog = page.getByRole('dialog', { name: 'Checkpoints' });
  await dialog.getByLabel('Checkpoint file', { exact: true }).setInputFiles({ name: 'checks.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await dialog.getByLabel(/^Tolerance in m/).fill('0.15');
  await button(dialog, 'Compare').click();
  await button(dialog, 'Review on scan').click();
  await expect(review(page)).toBeVisible();
}

/** Inspect terrain with a group selected, and the checkpoint review beside it. */
async function openBoth(page: Page): Promise<Locator> {
  await openAndAnalyse(page);
  const panel = await openInspection(page);
  await panel.locator('.olv-inspection-row').first().click();
  await openReview(page);
  return panel;
}

/** The side panel over the marker of checkpoint `i`, at two heights about its own, or null. */
const panelsOver = (page: Page, i: number): Promise<Array<string | null>> => page.evaluate((p) => [98, 99].map((base) => {
  const q = (window as unknown as { __OLV_TEST_API__: { projectToClient(q: object): { x: number; y: number } } }).__OLV_TEST_API__.projectToClient({ ...p, z: 100.1 - base });
  return document.elementFromPoint(q.x, q.y)?.closest('aside')?.getAttribute('aria-label') ?? null;
}), at(i));

/** Points across an element, at its middle height, that something outside `owner` covers. */
const coveredPoints = (page: Page, selector: string, owner: string): Promise<number> => page.evaluate(([s, o]) => {
  const r = document.querySelector(s!)!.getBoundingClientRect();
  return Array.from({ length: 11 }, (_, i) => document.elementFromPoint(r.left + 2 + ((r.width - 4) * i) / 10, r.top + r.height / 2)).filter((e) => !e?.closest(o!)).length;
}, [selector, owner]);

test('the command palette, the shortcut sheet and Help open over both side panels', async ({ page }) => {
  test.setTimeout(180_000);
  await openBoth(page);
  for (const [width, height] of [[1280, 720], [1440, 900], [600, 800]] as const) {
    await page.setViewportSize({ width, height });
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.locator('.olv-palette-input').fill('terrain');
    await expect(page.locator('.olv-palette-row').first()).toBeVisible();
    for (const part of ['.olv-palette-input', '.olv-palette-row']) expect(await coveredPoints(page, part, '.olv-palette'), `${part} at ${width}`).toBe(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.olv-palette')).toHaveClass(/olv-hidden/);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await firePaletteAction(page, 'keyboard shortcuts', 'Show keyboard shortcuts');
  await expect(page.locator('.olv-shortcuts-card')).toBeVisible();
  expect(await coveredPoints(page, '.olv-shortcuts-card', '.olv-shortcuts')).toBe(0);
  await page.locator('.olv-shortcuts-close').click();
  await page.locator('.olv-dock button', { hasText: 'Help' }).evaluate((e: HTMLElement) => e.click());
  await expect(page.locator('.olv-help-card')).toBeVisible();
  expect(await coveredPoints(page, '.olv-help-card', '.olv-help-backdrop')).toBe(0);
});

test('the Profile Workbench opened from an inspection keeps its controls clear of it', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(WORKBENCH_WIDE);
  await openAndAnalyse(page);
  const panel = await openInspection(page);
  await panel.locator('.olv-inspection-row').first().click();
  await button(panel, 'Draw profile').click();
  await expect(panel).toContainText('was added to the measurements');
  await page.locator('.olv-tool', { hasText: 'Measure' }).first().click();
  await page.locator('.olv-mp-chart-wrap').first().evaluate((e: HTMLElement) => e.click());
  const bench = page.locator('.olv-workbench');
  await button(bench, 'Line of sight (experimental)').click();
  await bench.getByLabel('Observer height (m)').fill('3');
  const [a, b] = [(await panel.boundingBox())!, (await bench.boundingBox())!];
  expect(a.y + a.height).toBeLessThanOrEqual(b.y);
  await expectHittable(button(panel, 'Close'));
  await expectHittable(button(bench, 'Close Profile Workbench'));
  await button(bench, 'Close Profile Workbench').click();
  await expect.poll(async () => { const x = (await panel.boundingBox())!; return Math.round(900 - x.y - x.height); }).toBeLessThan(20);
});

test('a checkpoint selected with the inspection open is uncovered, and both panels can be closed', async ({ page }) => {
  test.setTimeout(180_000);
  const panel = await openBoth(page);
  for (const [width, height] of [[1440, 900], [1280, 720], [800, 600]] as const) {
    await page.setViewportSize({ width, height });
    for (const i of [1, 13, 24]) {
      await review(page).locator('.olv-checkpoint-row', { hasText: new RegExp(`^${i + 2}$`) }).click();
      await waitForCameraSettled(page);
      expect(await panelsOver(page, i), `line ${i + 2} at ${width}`).toEqual([null, null]);
    }
    for (const side of [panel, review(page)]) await expectHittable(button(side, 'Close'));
  }
  await button(review(page), 'Close').click();
  await expect.poll(async () => { const x = (await panel.boundingBox())!; return Math.round(600 - x.y - x.height); }).toBeLessThan(20);
});

test('on a phone the review folds the inspection and leaves its bar in reach', async ({ page }) => {
  test.setTimeout(180_000);
  await openAndAnalyse(page);
  const panel = await openInspection(page);
  await panel.locator('.olv-inspection-row').first().click();
  await page.setViewportSize({ width: 390, height: 844 });
  await openReview(page);
  const show = button(panel, 'Show panel');
  for (const list of ['Hide the list', 'Show the list']) {
    for (const control of [show, button(panel, 'Close'), button(review(page), 'Close'), button(review(page), list)]) await expectHittable(control);
    await button(review(page), list).click();
  }
  for (const [width, height] of [[320, 568], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await review(page).locator('.olv-checkpoint-row', { hasText: /^15$/ }).click();
    await button(review(page), 'Hide the list').click();
    await waitForCameraSettled(page);
    expect(await panelsOver(page, 13), `with the list away at ${width}`).toEqual([null, null]);
    await button(review(page), 'Show the list').click();
  }
  await show.click();
  await expectHittable(button(panel, 'Focus'));
  await button(panel, 'Show scene').click();
  await expectHittable(button(review(page), 'Close'));
  await button(panel, 'Close').click();
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => { const x = (await review(page).boundingBox())!; return Math.round(844 - x.y - x.height); }).toBeLessThan(20);
});

test('Escape closes the side panel that holds the focus and leaves the page as it is', async ({ page }) => {
  test.setTimeout(180_000);
  const panel = await openBoth(page);
  const where = page.locator('.olv-loc').first();
  const before = await where.textContent();
  await review(page).locator('.olv-checkpoint-row').first().focus();
  await page.keyboard.press('Escape');
  await expect(review(page)).toHaveCount(0);
  await expect(panel).toBeVisible();
  expect(await where.textContent()).toBe(before);
});

test('reference figures leave the dialog when a second scan is opened beside it', async ({ page }) => {
  test.setTimeout(180_000);
  await openAndAnalyse(page);
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.evaluate(() => { [...document.querySelectorAll<HTMLElement>('.olv-export-product-btn')].find((b) => b.textContent === 'DEM package (ZIP)')!.click(); })]);
  const zip = new Uint8Array(readFileSync((await d.path())!));
  const name = /([A-Za-z0-9._-]+)-dtm\.tif/.exec(new TextDecoder('latin1').decode(zip))![1];
  await firePaletteAction(page, 'open reference terrain', 'Open reference terrain');
  const dialog = page.getByRole('dialog', { name: 'Open reference terrain' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'ref.tif', mimeType: '', buffer: Buffer.from(extractEntry(zip, `${name}-dtm.tif`)!) });
  await dialog.getByLabel('What the heights of the file show').selectOption('dtm');
  await button(dialog, 'Compare').click();
  const status = dialog.getByRole('status', { name: 'Reference terrain status' });
  await expect(status).toContainText('is compared', { timeout: 60_000 });
  await dropBytes(page, readFileSync(fileURLToPath(new URL('../fixtures/terrain-access-utm.las', import.meta.url))), 'other.las');
  await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 60_000 });
  await expect(status).toHaveText('The terrain on screen changed, so nothing is shown for it here. Close this dialog and open it again.');
  await expect(dialog.getByRole('region', { name: 'Difference' })).toBeHidden();
});

for (const typed of [false, true]) {
  test(`a dropped scan that replaces the inspected one ${typed ? 'keeps only the typed text' : 'closes the inspection'}`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    watch(page, errors);
    await page.goto('/?test=1');
    await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
    await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
    await page.locator('.olv-tool', { hasText: 'Measure' }).click();
    await page.evaluate(() => {
      const api = (window as unknown as { __OLV_TEST_API__: MeasureTestApi }).__OLV_TEST_API__;
      api.setMeasureKind('area');
      for (const [x, y] of [[-8, -8], [8, -8], [8, 8], [-8, 8]] as const) api.placeMeasurementPoint({ x, y, z: -13 });
      api.finishMeasurement?.();
    });
    await page.locator('.olv-mp-analyse-area').click();
    await expect(page.locator('.olv-analyse-status')).toContainText('289 points, 289 used', { timeout: 60_000 });
    const panel = await openInspection(page);
    await panel.locator('.olv-inspection-row').first().click();
    if (typed) await panel.getByRole('textbox', { name: 'Note', exact: true }).fill('Check this corner');
    await dropTinyLas(page);
    await button(page.getByRole('dialog', { name: 'Replace the open scan?' }), 'Replace').click();
    await expect(page.locator('.olv-layer')).toContainText('tiny', { timeout: 60_000 });
    if (typed) {
      await expect(panel).toContainText('The scan was closed, so the inspection ended. The typed text below is not saved.');
      await expect(panel.getByRole('textbox', { name: 'Typed text that is not saved' })).toHaveValue(/: Check this corner$/);
      await expect(button(panel, 'Inspect again')).toBeHidden();
    } else await expect(panel).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('a saved session does not hide the first group selected after it is opened', async ({ page }) => {
  test.setTimeout(240_000);
  await openAndAnalyse(page);
  const first = await openInspection(page);
  await first.locator('.olv-inspection-row').first().click();
  await first.getByRole('checkbox', { name: 'Show in the scene' }).uncheck();
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), firePaletteAction(page, 'save session', 'Save session')]);
  const text = readFileSync((await d.path())!, 'utf8');
  expect(text).not.toContain('terrain-inspection');
  await openScanWithGap(page);
  await dropBytes(page, new TextEncoder().encode(text), 'saved.olvsession');
  await analyse(page);
  await openInspection(page);
  await panelOf(page).locator('.olv-inspection-row').first().click();
  await expect(panelOf(page).getByRole('checkbox', { name: 'Show in the scene' })).toBeChecked();
});
