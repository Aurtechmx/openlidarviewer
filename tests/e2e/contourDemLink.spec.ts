import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openAnalysePage, openAnalysePanel, waitForLoadIdle } from './helpers';

/**
 * A blocked Contour Studio card offers the DEM package, which needs no
 * contours: "Open the DEM package in Export" opens the Export mode with the
 * DEM package marked, and its button there writes the ZIP.
 */

/**
 * A 400 m square ring of ground, 4 m wide, around a large hole no return
 * reaches, as LAS 1.4 in EPSG:32633. The surface exists along the ring, but
 * most of it is filled or has no data, so the terrain gate blocks contours.
 */
async function dropRingLas(page: Page): Promise<void> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z',
  };
  const { writeLas14 } = await import('../../src/convert/writeLas');
  const { wktForEpsg } = await import('../../src/io/epsgWkt');
  const SIDE = 400;
  const BAND = 4;
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i <= SIDE; i++) {
    for (let j = 0; j <= SIDE; j++) {
      const inRing = i < BAND || j < BAND || i > SIDE - BAND || j > SIDE - BAND;
      if (!inRing) continue;
      xs.push(500_000 + i);
      ys.push(5_000_000 + j);
      zs.push(200 + Math.sin(i / 40) * 2 + Math.cos(j / 40) * 2);
    }
  }
  const bytes = writeLas14({ count: xs.length, x: Float64Array.from(xs), y: Float64Array.from(ys), z: Float64Array.from(zs) }, {
    wkt: wktForEpsg(32633), epsg: 32633, linearUnitCode: 9001, verticalEpsg: 5703, verticalUnitCode: 9001,
  });
  const dt = await page.evaluateHandle((b) => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(b)], 'ring-utm.las'));
    return d;
  }, [...bytes]);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

test('a blocked contour card opens the DEM package in Export', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/?test=1');
  await dropRingLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
  await openAnalysePage(page, 'contours');

  const card = page.locator('.olv-analyse-contour-launcher .olv-contour-launcher');
  await expect(card, 'the ring scan blocks contours').toHaveClass(/is-unavailable/, { timeout: 30_000 });
  await expect(card.locator('.olv-contour-launcher-action')).toBeDisabled();
  const link = card.getByRole('button', { name: 'Open the DEM package in Export' });
  await expect(link).toBeEnabled();
  await link.click();

  await expect(page.locator('.olv-ws-tab[data-mode="output"]')).toHaveAttribute('aria-selected', 'true');
  const dem = page.locator('.olv-export-product-group[data-product="terrain-dem"]');
  await expect(dem).toHaveClass(/is-selected/);
  await expect(dem).toHaveAttribute('aria-current', 'true');
  const btn = dem.getByRole('button', { name: 'DEM package (ZIP)' });
  await expect(btn).toBeEnabled();
  await expect(btn).toBeFocused();
  // Nothing asked for is missing: the card's own note is not shown.
  await expect(page.locator('.olv-contour-launcher-dem-note')).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), btn.click()]);
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  const zip = readFileSync((await download.path())!);
  expect(zip.subarray(0, 2).toString('latin1')).toBe('PK');
});
