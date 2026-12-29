import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { showWorkspaceMode, type MeasureTestApi } from './helpers';

/**
 * Two tiles in one coordinate system are drawn from the corner of the tile
 * opened first. When that tile is removed the other keeps its place, so the
 * heights and the coordinates read on it must still be the ones its file holds.
 */

const A = { name: 'tile-a.las', x: 500_000, y: 5_000_000, z: 100 };
const B = { name: 'tile-b.las', x: 501_000, y: 5_000_000, z: 250 };
/** The surface climbs and falls 1.5 m about the tile's height. */
const RELIEF = 1.5;
const SIZE = 10;

async function tileBytes(tile: { x: number; y: number; z: number }): Promise<Uint8Array> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z',
  };
  const { writeLas14 } = await import('../../src/convert/writeLas');
  const { wktForEpsg } = await import('../../src/io/epsgWkt');
  const n = 60;
  const x = new Float64Array(n * n);
  const y = new Float64Array(n * n);
  const z = new Float64Array(n * n);
  for (let k = 0; k < n * n; k++) {
    const u = Math.floor(k / n) / (n - 1);
    const v = (k % n) / (n - 1);
    x[k] = tile.x + u * SIZE;
    y[k] = tile.y + v * SIZE;
    z[k] = tile.z + Math.sin(u * Math.PI) * Math.cos(v * Math.PI) * RELIEF;
  }
  return writeLas14({ count: n * n, x, y, z }, {
    wkt: wktForEpsg(32633)!, epsg: 32633, linearUnitCode: 9001, verticalEpsg: 5703, verticalUnitCode: 9001,
  });
}

async function saved(page: Page, press: () => Promise<void>): Promise<string> {
  const file = page.waitForEvent('download', { timeout: 30_000 });
  await press();
  return readFileSync((await (await file).path())!).toString('latin1');
}

/** The columns of a CSV by name, its comment lines left out. */
function columns(csv: string, names: readonly string[]): number[][] {
  const lines = csv.split(/\r?\n/).filter((l) => l !== '' && !l.startsWith('#'));
  const head = lines[0]!.split(',');
  const at = names.map((n) => {
    const i = head.indexOf(n);
    if (i < 0) throw new Error(`no column ${n} in ${lines[0]}`);
    return i;
  });
  return lines.slice(1).map((l) => l.split(',')).map((r) => at.map((i) => (r[i] === '' ? Number.NaN : Number(r[i]))));
}

test('heights and exported coordinates stay the file\'s own after the first tile is removed', async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?test=1');
  await dropBytes(page, await tileBytes(A), A.name);
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 30_000 });
  await dropBytes(page, await tileBytes(B), B.name);
  await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 30_000 });

  await showWorkspaceMode(page, 'data');
  await page.locator('.olv-layer', { hasText: A.name }).locator('.olv-layer-x').click();
  await expect(page.locator('.olv-layer')).toHaveCount(1);

  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await expect(page.locator('.olv-measure-bar')).toBeVisible();
  // Tile B is drawn 1,000 m east of and 150 m above the corner of tile A.
  await page.evaluate(({ dx, dz }) => {
    const api = (window as unknown as { __OLV_TEST_API__?: MeasureTestApi }).__OLV_TEST_API__!;
    api.setMeasureKind('profile');
    api.placeMeasurementPoint({ x: dx + 1, y: 5, z: dz });
    api.placeMeasurementPoint({ x: dx + 9, y: 5, z: dz });
    api.finishMeasurement?.();
  }, { dx: B.x - A.x, dz: B.z - A.z });
  const list = page.locator('.olv-mp-list');
  await expect(list.locator('.olv-mp-row')).toHaveCount(1, { timeout: 10_000 });
  await expect(list).not.toContainText('Local heights');

  const csv = await saved(page, () => list.locator('button', { hasText: 'CSV' }).first().evaluate((e: HTMLElement) => e.click()));
  const heights = columns(csv, ['elevation_m']).map(([z]) => z!).filter(Number.isFinite);
  expect(heights.length).toBeGreaterThan(10);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(B.z - RELIEF);
  expect(Math.max(...heights)).toBeLessThanOrEqual(B.z + RELIEF);

  await page.locator('.olv-mp-chart-wrap').first().click();
  const panel = page.locator('.olv-workbench');
  await expect(panel.locator('.olv-workbench-detail-row').first()).toBeVisible({ timeout: 60_000 });
  // The ZIP is stored, not compressed, so the CSV in it reads as text.
  const zip = await saved(page, () => panel.locator('.olv-workbench-btn', { hasText: 'Export returns' }).click());
  const head = /[a-z_]+,[a-z_,]*\bx,y,z\b[a-z_,]*\r?\n/.exec(zip)!;
  const returns = columns(zip.slice(head.index, zip.indexOf('PK\x03\x04', head.index)), ['x', 'y', 'z']);
  expect(returns.length).toBeGreaterThan(100);
  for (const [x, y, z] of returns) {
    expect(x).toBeGreaterThanOrEqual(B.x);
    expect(x).toBeLessThanOrEqual(B.x + SIZE);
    expect(y).toBeGreaterThanOrEqual(B.y);
    expect(y).toBeLessThanOrEqual(B.y + SIZE);
    expect(z).toBeGreaterThanOrEqual(B.z - RELIEF);
    expect(z).toBeLessThanOrEqual(B.z + RELIEF);
  }
  expect(errors).toEqual([]);
});
