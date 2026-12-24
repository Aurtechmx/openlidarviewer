/** The scan, the run and the panel the Inspect terrain specs share. */
import { expect, type Locator, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { firePaletteAction, openAnalysePanel } from './helpers';
import { isBenignPageError } from './pageErrors';

/** Rolling ground, 40 by 30 m, one point each 0.25 m, with a gap from 18 to 25 m east and 12 to 19 m north. */
export function gapPoints(): { xs: number[]; ys: number[]; zs: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let y = 0; y <= 30; y += 0.25) {
    for (let x = 0; x <= 40; x += 0.25) {
      if (x > 18 && x < 25 && y > 12 && y < 19) continue;
      xs.push(x);
      ys.push(y);
      zs.push(100 + Math.sin(x / 6) + Math.cos(y / 5));
    }
  }
  return { xs, ys, zs };
}

/** Those points in EPSG:32633 with heights in metres. */
async function scanWithGap(): Promise<Uint8Array> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= { version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z' };
  const { writeLas14 } = await import('../../src/convert/writeLas');
  const { wktForEpsg } = await import('../../src/io/epsgWkt');
  const { xs, ys, zs } = gapPoints();
  return writeLas14({ count: xs.length, x: Float64Array.from(xs, (x) => 500_000 + x), y: Float64Array.from(ys, (y) => 4_000_000 + y), z: Float64Array.from(zs) }, {
    wkt: wktForEpsg(32633), epsg: 32633, linearUnitCode: 9001, verticalEpsg: 5703, verticalUnitCode: 9001,
  });
}

export async function openScanWithGap(page: Page, url = '/?test=1'): Promise<void> {
  await page.goto(url);
  await dropBytes(page, await scanWithGap(), 'gap.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
}

export async function openAndAnalyse(page: Page, url = '/?test=1'): Promise<void> {
  await openScanWithGap(page, url);
  await analyse(page);
}

export async function analyse(page: Page): Promise<void> {
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
}

export const panelOf = (page: Page): Locator => page.getByRole('complementary', { name: 'Inspect terrain' });

/** Open Inspect terrain and wait for its groups. */
export async function openInspection(page: Page): Promise<Locator> {
  await firePaletteAction(page, 'inspect terrain', 'Inspect terrain');
  const panel = panelOf(page);
  await expect(panel.locator('.olv-inspection-row').first()).toBeVisible({ timeout: 60_000 });
  return panel;
}

export function watch(page: Page, errors: string[]): void {
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
}
