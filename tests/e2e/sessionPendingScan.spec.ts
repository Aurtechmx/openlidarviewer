import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropBytes } from './geomFixtures';
import { dropDenseGridUtmLas, dropTinyPly, gotoSettled, openClipAdvanced, openToolPage, reloadSettled, showWorkspaceMode, type MeasureTestApi, waitForLoadIdle } from './helpers';
import { lasGrid } from './largeLas';

/**
 * A session imported on an empty viewer keeps its annotations and views when
 * its scan is opened afterwards, and a second save still holds them.
 */

type Api = MeasureTestApi & { getMeasurementCount: () => number };
type Saved = { measurements: unknown[]; annotations: Array<{ title: string; localPosition: { x: number; y: number; z: number } }>; views: Array<{ name: string }> };


async function openTiny(page: Page): Promise<void> {
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await page.waitForTimeout(800);
}

async function saveSession(page: Page): Promise<Saved> {
  await openToolPage(page, 'Measure');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.olv-mp-action', { hasText: 'Save session' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.olvsession$/);
  const path = await download.path();
  if (!path) throw new Error('session download produced no local path');
  return JSON.parse(readFileSync(path, 'utf8')) as Saved;
}

const measurementCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.getMeasurementCount());

test('a session imported before its scan keeps its annotations and views when the scan opens', async ({ page }) => {
  test.slow();
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await page.evaluate(() => {
    const a = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    a.setMeasureKind('distance');
    a.placeMeasurementPoint({ x: 0, y: 0, z: 0 });
    a.placeMeasurementPoint({ x: 1, y: 0.5, z: 0.25 });
  });
  await expect.poll(() => measurementCount(page)).toBe(1);
  await page.keyboard.press('Escape');
  const first = await saveSession(page);
  // One annotation and one saved view, added to the file the app wrote.
  const seeded = {
    ...first,
    annotations: [{ id: 'pending-note', title: 'Pending note', type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x: 0.5, y: 0.25, z: 0.1 } }],
    views: [{ name: 'Pending view', camera: { position: [3, 3, 3], target: [0, 0, 0], mode: 'orbit' } }],
  };

  await reloadSettled(page);
  await expect(page.locator('.olv-empty')).toBeVisible();
  const dt = await page.evaluateHandle((t) => {
    const d = new DataTransfer();
    d.items.add(new File([t], 'pending.olvsession'));
    return d;
  }, JSON.stringify(seeded));
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
  // The seam mounts once the viewer has loaded, which the import starts.
  await page.waitForFunction(() => 'getMeasurementCount' in ((window as unknown as { __OLV_TEST_API__?: object }).__OLV_TEST_API__ ?? {}), undefined, { timeout: 30_000 });
  await expect.poll(() => measurementCount(page), { timeout: 20_000 }).toBe(1);

  await openTiny(page);
  await showWorkspaceMode(page, 'work');
  await openToolPage(page, 'Annotate');
  await expect(page.locator('.olv-anno-panel .olv-ap-row', { hasText: 'Pending note' })).toHaveCount(1, { timeout: 10_000 });
  expect(await measurementCount(page)).toBe(1);

  const second = await saveSession(page);
  expect(second.measurements).toHaveLength(1);
  expect(second.annotations.map((a) => a.title)).toEqual(['Pending note']);
  expect(second.annotations[0]!.localPosition).toEqual({ x: 0.5, y: 0.25, z: 0.1 });
  expect(second.views.map((v) => v.name)).toEqual(['Pending view']);
});

test('the Clip panel stays on screen when a waiting session is refused on the scan that opened', async ({ page }) => {
  test.slow();
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await page.evaluate(() => {
    const a = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    a.setMeasureKind('distance');
    a.placeMeasurementPoint({ x: 0, y: 0, z: 0 });
    a.placeMeasurementPoint({ x: 1, y: 0.5, z: 0.25 });
  });
  await expect.poll(() => measurementCount(page)).toBe(1);
  await page.keyboard.press('Escape');
  const file = await saveSession(page);

  await reloadSettled(page);
  const dt = await page.evaluateHandle((t) => {
    const d = new DataTransfer();
    d.items.add(new File([t], 'pending.olvsession'));
    return d;
  }, JSON.stringify(file));
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
  await page.waitForFunction(() => 'getMeasurementCount' in ((window as unknown as { __OLV_TEST_API__?: object }).__OLV_TEST_API__ ?? {}), undefined, { timeout: 30_000 });
  await expect.poll(() => measurementCount(page), { timeout: 20_000 }).toBe(1);

  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  await expect(page.getByText(/It will be applied when “tiny\.ply” opens\./).last()).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => measurementCount(page), { timeout: 20_000 }).toBe(0);
  await waitForLoadIdle(page);
  await openToolPage(page, 'Clip box');
  await expect(page.locator('.olv-clip-panel')).toBeVisible();
  await expect(page.locator('.olv-clip-panel')).toContainText('Clipping is off.');
});

test('a waiting session shows its clip box on the scan it was set on, and not on the other scan of the session', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoSettled(page, '/?test=1');
  const files = { 'other.las': await lasGrid(30, 500_020), 'first.las': await lasGrid(30) };
  const row = (name: string) => page.locator('.olv-layers-section .olv-layer', { hasText: name });
  const open = async (name: keyof typeof files): Promise<void> => {
    await waitForLoadIdle(page);
    await dropBytes(page, files[name], name);
    await expect(row(name)).toHaveCount(1, { timeout: 40_000 });
    await waitForLoadIdle(page);
  };
  const clipLine = page.locator('.olv-ss-clip');
  await open('other.las');
  await open('first.las');
  // The box of the Clip page, cut to the western half of the scan that is active.
  await openToolPage(page, 'Clip box');
  const panel = page.locator('.olv-clip-panel');
  await panel.locator('label', { hasText: 'Clip the scan to this box' }).click();
  await openClipAdvanced(panel);
  const xMax = panel.locator('input.olv-clip-num').nth(1);
  await xMax.fill('-16.3');
  await xMax.press('Enter');
  await expect(clipLine).toHaveText('Clipped: 450 of 900 points · Showing inside box');
  const file = JSON.stringify(await saveSession(page));

  const importAlone = async (): Promise<void> => {
    await reloadSettled(page);
    await expect(page.locator('.olv-empty')).toBeVisible();
    await waitForLoadIdle(page);
    const dt = await page.evaluateHandle((t) => {
      const d = new DataTransfer();
      d.items.add(new File([t], 'two.olvsession'));
      return d;
    }, file);
    await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
    await expect(page.locator('.olv-lasso-toast-msg')).toContainText('Session restored. Open or drop “first.las”', { timeout: 30_000 });
  };
  await importAlone();
  await open('other.las');
  await expect(page.locator('.olv-lasso-toast-msg')).toContainText('Its clip box is that of “first.las”, so it was not applied.', { timeout: 30_000 });
  await openToolPage(page, 'Clip box');
  await expect(panel).toContainText('Clipping is off.');
  await expect(clipLine).toBeHidden();

  await importAlone();
  await open('first.las');
  await expect(clipLine).toHaveText('Clipped: 450 of 900 points · Showing inside box', { timeout: 30_000 });
});
