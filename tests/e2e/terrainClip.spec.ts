import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropDenseGridUtmLas, openAnalysePage, openAnalysePanel, openToolPage } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';

/**
 * With a clip box on, a terrain run reads only the points the clip keeps, so
 * its contours lie inside the box. Changing the clip after a run makes the
 * result stale, and its exports are refused until Analyse runs again.
 *
 * The dense-grid LAS is a 10 m square in UTM 33N. The clip keeps its western
 * half. The contours are exported as GeoJSON in longitude and latitude, so the
 * box edge is placed by the unclipped run's own extent.
 */

type Geo = { features: { geometry: { type: string; coordinates: unknown } }[] };

/** Every [x, y] vertex of a GeoJSON file, whatever the nesting. */
function vertices(geo: Geo): number[][] {
  const out: number[][] = [];
  const walk = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === 'number') out.push(c as number[]);
    else if (Array.isArray(c)) c.forEach(walk);
  };
  for (const f of geo.features) walk(f.geometry?.coordinates);
  return out;
}

async function runTerrain(page: Page): Promise<void> {
  await openAnalysePanel(page);
  const panel = page.locator('.olv-analyse-panel');
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-run')).toBeEnabled({ timeout: 60_000 });
}

async function exportGeoJson(page: Page): Promise<Geo> {
  await openAnalysePage(page, 'contours');
  await expect(page.locator('.olv-analyse-contour-deliverable')).not.toHaveClass(/olv-hidden/, { timeout: 30_000 });
  const btn = page.locator('.olv-cs-export-btn', { hasText: /^GeoJSON$/ });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), btn.click()]);
  return JSON.parse(readFileSync((await download.path())!, 'utf8')) as Geo;
}

test('a clipped terrain run draws its contours inside the box, and a clip change makes the result stale', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/?test=1');
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(1500);

  // Unclipped: the contours reach across the whole grid.
  await runTerrain(page);
  const whole = vertices(await exportGeoJson(page));
  expect(whole.length).toBeGreaterThan(10);
  const wholeMaxX = Math.max(...whole.map((v) => v[0]));
  const wholeMinX = Math.min(...whole.map((v) => v[0]));
  expect(wholeMaxX).toBeGreaterThan(3);

  // Keep x up to 0.
  await openToolPage(page, 'Clip box');
  const clip = page.locator('.olv-clip-panel');
  await expect(clip).toBeVisible({ timeout: 20_000 });
  if (await clip.evaluate((el) => el.classList.contains('olv-collapsed'))) await clip.locator('.olv-panel-head').click();
  await clip.locator('label', { hasText: 'Clip the scan to this box' }).click();
  await clip.locator('summary', { hasText: 'Advanced' }).click();
  type ClipState = { clip: { box: { min: number[]; max: number[] } } | null; count: { kept: number } | null };
  const clipState = (): Promise<ClipState> =>
    page.evaluate(() => (window as unknown as { __OLV_TEST_API__: { getClipState(): ClipState } }).__OLV_TEST_API__.getClipState());
  const full = (await clipState()).clip!.box;
  const mid = (full.min[0] + full.max[0]) / 2;
  const xMax = clip.locator('input.olv-clip-num').nth(1);
  await xMax.fill(String(mid));
  await xMax.press('Enter');
  await expect(clip.locator('[role="status"]')).toContainText(/of 3,600 points kept/);
  const state = await clipState();
  expect(state.clip?.box.max[0]).toBeCloseTo(mid, 6);
  const kept = state.count!.kept;
  expect(kept).toBeGreaterThan(1000);
  expect(kept).toBeLessThan(2600);

  // The result of the unclipped run is now out of date, and the note says what a run reads.
  await openAnalysePanel(page);
  await expect(page.locator('.olv-analyse-clip-scope')).toBeVisible();
  await expect(page.locator('.olv-analyse-clip-scope')).toContainText('reads only the loaded points inside the box');
  await expect(page.locator('.olv-analyse-stale-notice')).toContainText('The clip box changed after this terrain analysis ran');

  // Clipped: every contour vertex lies inside the box, give or take a grid cell.
  await runTerrain(page);
  await expect(page.locator('.olv-analyse-stale-notice')).toBeHidden();
  await expect(page.locator('.olv-analyse-status')).toContainText(`limited to the clip box: ${kept.toLocaleString('en-US')} of 3,600 loaded points kept, inside the box`);
  const clipped = vertices(await exportGeoJson(page));
  expect(clipped.length).toBeGreaterThan(10);
  // The export's frame is the unclipped one's: the box edge sits half way across it.
  const edge = (wholeMinX + wholeMaxX) / 2;
  const cell = (wholeMaxX - wholeMinX) / 20;
  expect(Math.max(...clipped.map((v) => v[0]))).toBeLessThanOrEqual(edge + cell);
  expect(Math.min(...clipped.map((v) => v[0]))).toBeLessThan(edge - 2 * cell);
});

/**
 * On the committed COPC (900 points on a 1 m grid), a Keep inside box from -8
 * to 8 in plan holds the same 289 grid points as Analyse this area's polygon:
 * the box's faces run through grid points, so the count holds only if points
 * on a face are included.
 */
test('reads a keep-inside clip box from the COPC file and states its basis', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });

  await openToolPage(page, 'Clip box');
  const clip = page.locator('.olv-clip-panel');
  await expect(clip).toBeVisible({ timeout: 20_000 });
  if (await clip.evaluate((el) => el.classList.contains('olv-collapsed'))) await clip.locator('.olv-panel-head').click();
  await clip.locator('label', { hasText: 'Clip the scan to this box' }).click();
  await clip.locator('summary', { hasText: 'Advanced' }).click();
  for (const [name, value] of [['X min', '-8'], ['X max', '8'], ['Y min', '-8'], ['Y max', '8']] as const) {
    const input = clip.getByRole('spinbutton', { name, exact: true });
    await input.fill(value);
    await input.press('Enter');
  }

  await openAnalysePanel(page);
  const fromFile = page.locator('.olv-analyse-clip-file');
  await expect(fromFile).toBeVisible();
  await expect(fromFile).toHaveText('Analyse the clip box from the file');
  await fromFile.click();
  const status = page.locator('.olv-analyse-status');
  await expect(status).toContainText(/Read from the source inside the clip box between heights [-\d.,]+ and [-\d.,]+: 289 points, 289 used/, { timeout: 60_000 });
  await expect(status).not.toContainText('Incomplete');
  await expect(page.locator('.olv-area-progress')).toHaveCount(0);

  // Keep outside has no region to read from the file.
  await openToolPage(page, 'Clip box');
  await clip.getByRole('button', { name: /Keep outside/i }).click();
  await openAnalysePanel(page);
  await expect(fromFile).toBeHidden();
  await expect(page.locator('.olv-analyse-stale-notice')).toContainText('The clip box changed after this terrain analysis ran');
  expect(errors).toEqual([]);
});
