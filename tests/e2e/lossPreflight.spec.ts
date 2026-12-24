import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openToolPage, showWorkspaceMode } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';
import { wktForEpsg } from '../../src/io/epsgWkt';
import { buildLas, readLas } from '../helpers/rawLas';
import { buildSpectralLas, readSpectralLas, spectralGrid } from '../helpers/spectralLas';

/**
 * The information-loss list, its check, strict mode and the saved list, in the
 * batch converter and the Export panel, with the downloaded files read back.
 */

test.setTimeout(90_000);

const GRID = spectralGrid();
const format8 = Buffer.from(buildSpectralLas(8, GRID, wktForEpsg(32612)!));
const lossy = { name: 'lossy.las', mimeType: 'application/octet-stream', buffer: format8 };
/** 200 points whose first one holds what LAS 1.2 has no place for. */
const valued = {
  name: 'valued.las', mimeType: 'application/octet-stream',
  buffer: Buffer.from(buildLas({
    version: '1.4', pdrf: 6, points: Array.from({ length: 200 }, (_, i) => (i === 0 ? { cls: 66, flags: 8, angle: 120, channel: 3 } : { cls: 2, flags: 4 })),
  })),
};
const plain = { name: 'plain.xyz', mimeType: 'text/plain', buffer: Buffer.from('0 0 0\n1 1 1\n2 2 2\n') };

async function openBatch(page: Page, ...files: (typeof lossy)[]): Promise<Locator> {
  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('.olv-file-input').setInputFiles(files);
  return dialog;
}

async function openExport(page: Page, file = lossy): Promise<Locator> {
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(file);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  return exportPanel(page);
}

async function exportPanel(page: Page): Promise<Locator> {
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  await expect(panel.locator('.olv-loss')).toBeVisible();
  return panel;
}

async function downloaded(page: Page, click: () => Promise<void>): Promise<Uint8Array> {
  const pending = page.waitForEvent('download', { timeout: 30_000 });
  await click();
  return new Uint8Array(readFileSync((await (await pending).path())!));
}

const box = (root: Locator, name: string): Locator => root.getByRole('checkbox', { name });

test('Batch convert withholds a lossy file, writes the valid one after it and saves the list', async ({ page }) => {
  const dialog = await openBatch(page, lossy, plain);
  await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(dialog.locator('.olv-loss-file')).toHaveCount(2);
  await dialog.locator('.olv-loss-file-head', { hasText: 'lossy.las' }).click();
  await expect(dialog.locator('.olv-loss-row', { hasText: 'Near-infrared not written' })).toContainText('400 points');

  await dialog.getByRole('button', { name: 'Check files for losses' }).click();
  await expect(dialog.locator('.olv-loss-status')).toHaveText(/Checked 2 files\. 1 with a change that cannot be undone or settled\./, { timeout: 30_000 });
  await expect(dialog.locator('.olv-bc-row')).toHaveCount(0);

  await box(dialog, 'Stop on information loss').check();
  await box(dialog, 'Allow a reduced copy').check();
  await box(dialog, 'Save conversion-losses.json').check();
  await dialog.locator('.olv-bc-convert').click();
  await expect(dialog.locator('.olv-bc-file-row').nth(0)).toHaveAttribute('data-state', 'withheld', { timeout: 30_000 });
  await expect(dialog.locator('.olv-bc-file-row').nth(1)).toHaveAttribute('data-state', 'done');

  const plainRow = dialog.locator('.olv-bc-row', { hasText: 'plain' }).first();
  const written = readSpectralLas(await downloaded(page, () => plainRow.locator('.olv-bc-row-dl').click()));
  expect([written.version, written.count]).toEqual(['1.2', 3]);
  const listRow = dialog.locator('.olv-bc-row', { hasText: 'conversion-losses.json' });
  const saved = JSON.parse(new TextDecoder().decode(await downloaded(page, () => listRow.locator('.olv-bc-row-dl').click())));
  expect(saved.version).toBe(1);
  expect(saved.files.map((f: { outcome: string }) => f.outcome)).toEqual(['withheld', 'written']);

  // Strict mode off: the tick was cleared with it, so it is given again and the file is written.
  await box(dialog, 'Stop on information loss').uncheck();
  await expect(box(dialog, 'Allow a reduced copy')).not.toBeChecked();
  await expect(dialog.locator('.olv-loss-status')).toContainText('unticked');
  await box(dialog, 'Allow a reduced copy').check();
  await dialog.locator('.olv-bc-convert').click();
  await expect(dialog.locator('.olv-bc-file-row').nth(0)).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  const reduced = readSpectralLas(await downloaded(page, () => dialog.locator('.olv-bc-row', { hasText: 'lossy' }).first().locator('.olv-bc-row-dl').click()));
  expect([reduced.version, reduced.count]).toEqual(['1.2', 400]);
  expect(reduced.points.every((p) => p.nir === null)).toBe(true);
  expect(reduced.points[1].rgb).toEqual(GRID[1].rgb);
});

test('a LAS 1.4 copy that holds everything is written in strict mode', async ({ page }) => {
  const dialog = await openBatch(page, lossy);
  await box(dialog, 'Stop on information loss').check();
  await dialog.locator('.olv-bc-convert').click();
  await expect(dialog.locator('.olv-bc-file-row')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  const out = readSpectralLas(await downloaded(page, () => dialog.locator('.olv-bc-row-dl').first().click()));
  expect([out.version, out.pdrf, out.count]).toEqual(['1.4', 8, 400]);
  out.points.forEach((p, i) => { expect(p.nir).toBe(GRID[i].nir); expect(p.rgb).toEqual(GRID[i].rgb); });
});

test('the list, the boxes and the check work from the keyboard, and the status is announced', async ({ page }) => {
  const dialog = await openBatch(page);
  const check = dialog.getByRole('button', { name: 'Check files for losses' });
  await expect(check).toHaveAttribute('aria-disabled', 'true');
  await check.focus();
  await page.keyboard.press('Enter');
  const status = dialog.locator('.olv-loss-status');
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toHaveText(/add at least one file/i);

  await dialog.locator('.olv-file-input').setInputFiles([lossy]);
  await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(check).toHaveAttribute('aria-disabled', 'false');
  await check.focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText(/Checked 1 file/, { timeout: 30_000 });
  await expect(check).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(box(dialog, 'Stop on information loss')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(box(dialog, 'Stop on information loss')).toBeChecked();
  const head = dialog.locator('.olv-loss-file-head');
  await head.focus();
  const open = await dialog.locator('.olv-loss-file').evaluate((d) => (d as HTMLDetailsElement).open);
  await page.keyboard.press('Enter');
  expect(await dialog.locator('.olv-loss-file').evaluate((d) => (d as HTMLDetailsElement).open)).toBe(!open);
});

test('the Export panel lists, checks and withholds, then writes the allowed copy with its list', async ({ page }) => {
  const panel = await openExport(page);
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(panel.locator('.olv-loss-row', { hasText: 'Near-infrared not written' })).toBeVisible();
  await panel.getByRole('button', { name: 'Check this export for losses' }).click();
  await expect(panel.locator('.olv-export-status')).toContainText('Nothing was written.', { timeout: 30_000 });
  await expect(panel.locator('.olv-loss-basis')).toHaveText('Counted in every point read (400 points).');

  await box(panel, 'Stop on information loss').check();
  await box(panel, 'Allow a reduced copy').check();
  await panel.locator('.olv-bc-convert').click();
  await expect(panel.locator('.olv-export-status')).toContainText('"Stop on information loss" is on', { timeout: 30_000 });

  await box(panel, 'Stop on information loss').uncheck();
  await expect(box(panel, 'Allow a reduced copy')).not.toBeChecked();
  await box(panel, 'Allow a reduced copy').check();
  await box(panel, 'Save conversion-losses.json').check();
  const files: string[] = [];
  page.on('download', (d) => files.push(d.suggestedFilename()));
  await panel.locator('.olv-bc-convert').click();
  await expect(panel.locator('.olv-export-status')).toContainText('conversion-losses.json saved', { timeout: 30_000 });
  await expect.poll(() => files.length).toBe(2);
  expect(files).toContain('conversion-losses.json');
  expect(files.some((f) => f.endsWith('.las'))).toBe(true);
});

test('the Export panel names what the values decide, shows the boxes after a check, and drops both on a class edit', async ({ page }) => {
  const panel = await openExport(page, valued);
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(panel.locator('.olv-loss-file-head')).not.toContainText('no change found');
  for (const label of ['Scan angle clipped to 90 degrees', 'Scanner channel not written', 'Overlap flag not written']) {
    await expect(panel.locator('.olv-loss-open')).toContainText(label);
  }
  const check = panel.getByRole('button', { name: 'Check this export for losses' });
  const checked = panel.locator('.olv-loss-basis', { hasText: 'Counted in every point read (200 points).' });
  const angles = box(panel, 'Allow scan angles to clip and scanner channels to be dropped');
  const overlap = box(panel, 'Allow the overlap flag to be dropped');
  await expect(angles).toBeHidden();
  await check.click();
  await expect(checked).toBeVisible({ timeout: 30_000 });
  for (const b of [angles, overlap, box(panel, 'Allow classes above 31 to wrap')]) await expect(b).toBeVisible();
  await angles.check();
  await overlap.check();

  // Every class becomes 6: the check and the ticks were for other codes.
  const changed = await page.evaluate(() => (window as unknown as { __OLV_TEST_API__: { reclassifyLasso(l: { x: number; y: number }[], c: number): number } }).__OLV_TEST_API__
    .reclassifyLasso([{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }], 6));
  expect(changed).toBeGreaterThan(0);
  await panel.locator('.olv-bc-convert').click();
  await expect(panel.locator('.olv-export-status')).toContainText('LAS 1.2 was not written', { timeout: 30_000 });
  await expect(angles).not.toBeChecked();
  await expect(checked).toHaveCount(0);

  await check.click();
  await expect(checked).toBeVisible({ timeout: 30_000 });
  await angles.check();
  await overlap.check();
  const out = readLas(await downloaded(page, () => panel.locator('.olv-bc-convert').click()));
  expect([out.version, out.count, out.angle[0], out.channel[0]]).toEqual(['1.2', 200, 90, 0]);
  expect(out.cls.filter((c) => c === 6)).toHaveLength(changed);
});

test('the XYZ list names the class flags of a loaded LAS file', async ({ page }) => {
  const panel = await openExport(page, valued);
  await panel.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await expect(panel.locator('.olv-loss-row', { hasText: 'Class flags not written' })).toContainText('200 points');
});

test('the XYZ and ASC lists name the columns that are left out', async ({ page }) => {
  const panel = await openExport(page);
  await panel.locator('.olv-bc-pill', { hasText: 'ASC' }).click();
  for (const label of ['Colour not written', 'Classes not written', 'Return numbers not written']) {
    await expect(panel.locator('.olv-loss-row', { hasText: label })).toBeVisible();
  }
  await panel.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await expect(panel.locator('.olv-loss-row', { hasText: 'Intensity not written' })).toBeVisible();
});

test('at phone width the block fits its dialog', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const dialog = await openBatch(page, lossy);
  await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  const block = dialog.locator('.olv-loss');
  await block.scrollIntoViewIfNeeded();
  const fits = await block.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= window.innerWidth && [...el.querySelectorAll('*')].every((c) => c.getBoundingClientRect().right <= window.innerWidth + 1);
  });
  expect(fits).toBe(true);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect((await dialog.locator('.olv-loss-check').boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test('at phone width the Export panel shows the list, and the boxes after a check', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const panel = await openExport(page, valued);
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  const block = panel.locator('.olv-loss');
  const check = panel.locator('.olv-loss-check');
  await check.scrollIntoViewIfNeeded();
  expect((await check.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await check.click();
  await expect(panel.locator('.olv-loss-basis')).toContainText('Counted in every point read', { timeout: 30_000 });
  await box(panel, 'Allow the overlap flag to be dropped').check();
  expect(await block.evaluate((el) => [el, ...el.querySelectorAll('*')].every((c) => {
    const r = c.getBoundingClientRect();
    return r.left >= 0 && r.right <= window.innerWidth + 1;
  }))).toBe(true);
});

test('a streamed scan is checked at its loaded points and at full resolution, and strict mode holds for both', async ({ page }) => {
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await openToolPage(page, 'Clip box');
  const clip = page.locator('.olv-clip-panel');
  await expect(clip).toBeVisible({ timeout: 20_000 });
  if (await clip.evaluate((el) => el.classList.contains('olv-collapsed'))) await clip.locator('.olv-panel-head').click();
  await clip.locator('label', { hasText: 'Clip the scan to this box' }).click();
  await clip.getByRole('button', { name: 'Fit to scan' }).click();

  const panel = await exportPanel(page);
  const basis = panel.locator('.olv-loss-basis');
  const check = panel.getByRole('button', { name: 'Check this export for losses' });
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await panel.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await expect(basis).toContainText('The counts are settled when the points to write are read.');
  await check.click();
  await expect(basis).toContainText('Counted in every point read', { timeout: 30_000 });

  // The whole file is another request, so the list of the loaded points ends.
  await panel.locator('label', { hasText: 'Convert at full resolution' }).locator('input').check();
  await expect(basis).not.toContainText('Counted in every point read');
  await check.click();
  await expect(basis).toContainText('Counted in every point read', { timeout: 30_000 });
  // The points of the file inside the box, which the export below writes.
  const inBox = Number(/\((\d+) points\)/.exec((await basis.textContent())!)![1]);
  expect(inBox).toBeGreaterThan(800);
  await expect(panel.locator('.olv-loss-row', { hasText: 'Classes not written' })).toContainText(`${inBox} points`);

  await box(panel, 'Stop on information loss').check();
  await panel.locator('.olv-bc-convert').click();
  await expect(panel.locator('.olv-export-status')).toContainText('"Stop on information loss" is on', { timeout: 30_000 });
  expect(downloads).toBe(0);
  await box(panel, 'Stop on information loss').uncheck();
  const text = new TextDecoder().decode(await downloaded(page, () => panel.locator('.olv-bc-convert').click()));
  expect(text.split('\n').filter((l) => /^-?\d/.test(l))).toHaveLength(inBox);
});
