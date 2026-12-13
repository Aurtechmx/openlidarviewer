import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { showWorkspaceMode } from './helpers';
import { wktForEpsg } from '../../src/io/epsgWkt';
import { buildSpectralLas, extraBytesDescriptor, extraBytesOf, readSpectralLas, spectralGrid, type SpectralPoint } from '../helpers/spectralLas';

/**
 * Stored 16-bit RGB and NIR through the two LAS conversion routes, reopened
 * from the downloaded bytes with a reader independent of the app.
 */

test.setTimeout(90_000);

const WKT = wktForEpsg(32612)!;
const GRID = spectralGrid();
const format8 = Buffer.from(buildSpectralLas(8, GRID, WKT));
const CONTROL = GRID.map((p, i) => ({ ...p, rgb: [(i % 3) * 257, 128 * 257, 255 * 257] as [number, number, number], nir: undefined }));
const format7 = Buffer.from(buildSpectralLas(7, CONTROL, WKT));

async function openAndExport(page: Page, name: string, buffer: Buffer): Promise<Locator> {
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  return panel;
}

async function openBatch(page: Page, name: string, buffer: Buffer): Promise<Locator> {
  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('.olv-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  return dialog;
}

async function downloaded(page: Page, click: () => Promise<void>): Promise<Uint8Array> {
  const pending = page.waitForEvent('download', { timeout: 30_000 });
  await click();
  return new Uint8Array(readFileSync((await (await pending).path())!));
}

function expectPoints(bytes: Uint8Array, pdrf: number, src: readonly SpectralPoint[]): void {
  const out = readSpectralLas(bytes);
  expect(out.version).toBe('1.4');
  expect(out.pdrf).toBe(pdrf);
  expect(out.count).toBe(src.length);
  out.points.forEach((p, i) => {
    expect(p.rgb).toEqual(src[i].rgb);
    expect(p.nir).toBe(src[i].nir ?? null);
    expect(p.xyz[0]).toBeCloseTo(src[i].x, 6);
    expect(p.xyz[1]).toBeCloseTo(src[i].y, 6);
    expect(p.xyz[2]).toBeCloseTo(src[i].z, 6);
  });
}

for (const c of [{ name: 'format8.las', buffer: format8, pdrf: 8, src: GRID }, { name: 'format7.las', buffer: format7, pdrf: 7, src: CONTROL }]) {
  test(`the Export panel keeps the stored values of ${c.name}`, async ({ page }) => {
    const panel = await openAndExport(page, c.name, c.buffer);
    await expect(panel.locator('.olv-export-fullres', { hasText: 'Allow a reduced copy' })).toBeHidden();
    const bytes = await downloaded(page, () => panel.locator('.olv-bc-convert').click());
    expectPoints(bytes, c.pdrf, c.src);
    await expect(panel.locator('.olv-export-status')).toContainText('Exported 400 points');
  });

  test(`Batch convert keeps the stored values of ${c.name}`, async ({ page }) => {
    const dialog = await openBatch(page, c.name, c.buffer);
    await dialog.locator('.olv-bc-convert').click();
    await expect(dialog.locator('.olv-bc-row')).toHaveClass(/is-ok/, { timeout: 20_000 });
    expectPoints(await downloaded(page, () => dialog.locator('.olv-bc-row-dl').click()), c.pdrf, c.src);
  });
}

test('an XYZ export names the lost values first and needs the reduced copy allowed', async ({ page }) => {
  const panel = await openAndExport(page, 'format8.las', format8);
  await panel.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  const row = panel.locator('.olv-export-fullres', { hasText: 'Allow a reduced copy' });
  await expect(row).toContainText('Near-infrared (NIR) is not written; 16-bit RGB is reduced to 8 bits; per-point GPS time is not written (LAS 1.2 and LAS 1.4 keep it).');
  await panel.locator('.olv-bc-convert').click();
  await expect(panel.locator('.olv-export-status')).toContainText('The file was not written.');
  await row.locator('input').check();
  const text = new TextDecoder().decode(await downloaded(page, () => panel.locator('.olv-bc-convert').click()));
  expect(text).toContain('Reduced copy of the source. Near-infrared (NIR) is not written');
});

test('Batch convert to LAS 1.2 refuses by field name, then records the reduced copy', async ({ page }) => {
  const dialog = await openBatch(page, 'format8.las', format8);
  await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await dialog.locator('.olv-bc-convert').click();
  const row = dialog.locator('.olv-bc-row');
  await expect(row).toHaveClass(/is-error/, { timeout: 20_000 });
  await expect(row).toContainText('Near-infrared (NIR) is not written');
  await dialog.locator('.olv-export-fullres', { hasText: 'Allow a reduced copy' }).locator('input').check();
  await dialog.locator('.olv-bc-convert').click();
  await expect(row).toHaveClass(/is-ok/, { timeout: 20_000 });
  const out = readSpectralLas(await downloaded(page, () => row.locator('.olv-bc-row-dl').click()));
  expect(out.points.map((p) => p.rgb)).toEqual(GRID.map((p) => p.rgb));
  expect(out.text).toContain('spectral-reduced');
});

test('a quick PLY export asks before writing a reduced copy', async ({ page }) => {
  const panel = await openAndExport(page, 'format8.las', format8);
  const btn = panel.locator('.olv-export-btn', { hasText: /^PLY$/ });
  if (!(await btn.isVisible())) await panel.locator('summary', { hasText: /^Points on screen/ }).click();
  await btn.click();
  const confirm = page.getByRole('button', { name: 'Export reduced copy' });
  await expect(page.locator('.olv-confirm-body')).toContainText('Near-infrared (NIR) is not written');
  const text = new TextDecoder().decode(await downloaded(page, () => confirm.click()));
  expect(text).toContain('comment reduced copy of the source: near-infrared (NIR) is not written');
});

const withExtra = Buffer.from(buildSpectralLas(8, GRID, WKT, 3));

function expectExtra(bytes: Uint8Array): void {
  const out = readSpectralLas(bytes);
  expect(out.recordLength).toBe(41);
  expect(out.extraVlr).toEqual(extraBytesDescriptor(3));
  expect(out.points.map((p) => p.extra)).toEqual(GRID.map((_, i) => extraBytesOf(i, 3)));
}

test('the Export panel keeps extra bytes and their description in LAS 1.4', async ({ page }) => {
  const panel = await openAndExport(page, 'extra.las', withExtra);
  await expect(panel.locator('.olv-export-fullres', { hasText: 'Allow a reduced copy' })).toBeHidden();
  const bytes = await downloaded(page, () => panel.locator('.olv-bc-convert').click());
  expectPoints(bytes, 8, GRID);
  expectExtra(bytes);
});

test('Batch convert keeps extra bytes in LAS 1.4 and names them for LAS 1.2', async ({ page }) => {
  const dialog = await openBatch(page, 'extra.las', withExtra);
  await dialog.locator('.olv-bc-convert').click();
  const row = dialog.locator('.olv-bc-row');
  await expect(row).toHaveClass(/is-ok/, { timeout: 20_000 });
  expectExtra(await downloaded(page, () => row.locator('.olv-bc-row-dl').click()));
  await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await dialog.locator('.olv-bc-convert').click();
  await expect(row).toHaveClass(/is-error/, { timeout: 20_000 });
  await expect(row).toContainText(/3 extra bytes per point \(LASF_Spec record 4(: col0, col1, col2)?\) are not written/);
});

function ply16(rgb: number[][]): Buffer {
  const head = ['ply', 'format binary_little_endian 1.0', `element vertex ${rgb.length}`,
    'property double x', 'property double y', 'property double z',
    'property ushort red', 'property ushort green', 'property ushort blue', 'end_header', ''].join('\n');
  const h = Buffer.from(head, 'ascii');
  const body = Buffer.alloc(rgb.length * 30);
  rgb.forEach((c, i) => {
    body.writeDoubleLE(500010 + (i % 20), i * 30);
    body.writeDoubleLE(4100010 + Math.floor(i / 20), i * 30 + 8);
    body.writeDoubleLE(100 + (i % 7) * 0.1, i * 30 + 16);
    c.forEach((v, k) => body.writeUInt16LE(v, i * 30 + 24 + k * 2));
  });
  return Buffer.concat([h, body]);
}
const PLY_RGB = GRID.map((p) => [...p.rgb]);

test('a 16-bit PLY keeps its colour in LAS 1.4 and names the reduction for XYZ', async ({ page }) => {
  const panel = await openAndExport(page, 'wide.ply', ply16(PLY_RGB));
  const row = panel.locator('.olv-export-fullres', { hasText: 'Allow a reduced copy' });
  await expect(row).toBeHidden();
  const out = readSpectralLas(await downloaded(page, () => panel.locator('.olv-bc-convert').click()));
  expect(out.points.map((p) => p.rgb)).toEqual(PLY_RGB);
  await panel.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await expect(row).toContainText('16-bit RGB is reduced to 8 bits.');
});
