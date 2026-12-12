import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { COPC_FIXTURE } from './streamingFixtures';
import { isBenignPageError } from './pageErrors';
import { openToolPage, showWorkspaceMode } from './helpers';

/**
 * Full resolution of a streamed COPC scan, cropped to the clip box: the
 * committed COPC (900 points on a 1 m grid, real LAZ chunks) opens as a
 * stream, a keep-inside box takes a 17 x 17 block of it, and the LAS 1.4 the
 * Export panel downloads holds exactly those points, read from the file with
 * the real worker decode.
 */

async function setClip(page: Page, mode: 'inside' | 'outside' = 'inside'): Promise<void> {
  await openToolPage(page, 'Clip box');
  const panel = page.locator('.olv-clip-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  await panel.locator('label', { hasText: 'Clip the scan to this box' }).click();
  await panel.getByRole('button', { name: 'Fit to scan' }).click();
  await panel.locator('summary', { hasText: 'Advanced' }).click();
  const set = async (label: string, v: number): Promise<void> => {
    const input = panel.getByLabel(label, { exact: true });
    await input.fill(String(v));
    await input.press('Enter');
  };
  // Grid points sit on whole metres of the render-local frame, so the faces run through them.
  await set('X max', 8);
  await set('X min', -8);
  await set('Y max', 8);
  await set('Y min', -8);
  await set('Z max', 1000);
  await set('Z min', -1000);
  if (mode === 'outside') await panel.locator('.olv-clip-mode button', { hasText: 'Keep outside' }).click();
  await expect(panel.locator('.olv-clip-mode button', { hasText: mode === 'inside' ? 'Keep inside' : 'Keep outside' })).toHaveAttribute('aria-pressed', 'true');
}

async function openExport(page: Page) {
  await showWorkspaceMode(page, 'output');
  const exp = page.locator('.olv-export-panel');
  await expect(exp).toBeVisible({ timeout: 20_000 });
  if (await exp.evaluate((el) => el.classList.contains('olv-collapsed'))) await exp.locator('.olv-panel-head').click();
  await exp.locator('.olv-bc-pill', { hasText: 'LAS 1.4' }).click();
  await exp.locator('label', { hasText: 'Convert at full resolution' }).locator('input').check();
  return exp;
}

async function openStream(page: Page, errors: string[]): Promise<void> {
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
}

test('exports every point inside the clip box of a streamed COPC at full resolution', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  await openStream(page, errors);
  await setClip(page);
  const exp = await openExport(page);
  await expect(exp.locator('.olv-export-summary-line')).toHaveText([
    'Format: LAS 1.4',
    'Every point inside the clip box, counted as it is read from the file',
    'Point basis: full file, clipped',
  ]);
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
  await exp.locator('.olv-bc-convert').click();
  const path = await (await downloadPromise).path();
  const bytes = readFileSync(path!);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(v.getUint8(24)).toBe(1);
  expect(v.getUint8(25)).toBe(4);
  expect(Number(v.getBigUint64(247, true))).toBe(289);
  const [maxX, minX, maxY, minY] = [179, 187, 195, 203].map((o) => v.getFloat64(o, true));
  expect(maxX - minX).toBeCloseTo(16, 6);
  expect(maxY - minY).toBeCloseTo(16, 6);
  // The same block of the source file: its corners are grid points of the LAS the COPC was made from.
  const src = readFileSync(new URL('../fixtures/terrain-access-utm.las', import.meta.url));
  const s = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const [sMaxX, sMinX, sMaxY, sMinY] = [179, 187, 195, 203].map((o) => s.getFloat64(o, true));
  for (const [x, lo, hi] of [[minX, sMinX, sMaxX], [maxX, sMinX, sMaxX], [minY, sMinY, sMaxY], [maxY, sMinY, sMaxY]]) {
    expect(x).toBeGreaterThanOrEqual(lo - 1e-6);
    expect(x).toBeLessThanOrEqual(hi + 1e-6);
    expect(Math.abs(x - lo - Math.round(x - lo))).toBeLessThan(1e-6);
  }
  await expect(exp.locator('.olv-export-status')).toContainText('Exported 289 points');
  await expect(exp.locator('.olv-export-status')).toContainText('Clipped: 289 of 900 points');
  await expect(exp.locator('.olv-export-crop-cancel')).toBeHidden();
  expect(errors).toEqual([]);
});

test('refuses a keep-outside box on a stream and writes nothing', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  await openStream(page, errors);
  await setClip(page, 'outside');
  const exp = await openExport(page);
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await exp.locator('.olv-bc-convert').click();
  await expect(exp.locator('.olv-export-status')).toHaveText(
    'A full-resolution export of a streamed scan reads only the points inside the clip box. Set the clip box to Keep inside and export again.',
  );
  expect(downloads).toBe(0);
  expect(errors).toEqual([]);
});
