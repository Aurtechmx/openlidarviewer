import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dropDenseGridPly, openToolPage, railChromeSettled, openClipAdvanced } from './helpers';

/**
 * Clip flow and the result card.
 *
 * Journey 1: open a scan, Clip page → Draw clipping box → draw → Isolate this
 * box → the state strip's clip item shows → Keep inside/outside → an Advanced
 * numeric edit → Turn off. Journey 2: a finished measurement leaves a compact result card
 * beside the viewport with Copy, Open details and (for a Box) the clip action.
 *
 * Set OLV_FLOW_SHOTS=<dir> to also write before/after screenshots at the four
 * review viewports in light and dark (the third test).
 */
interface Api {
  setMeasureMode: (on: boolean) => void;
  setMeasureKind: (k: string) => void;
  placeMeasurementPoint: (p: { x: number; y: number; z: number }) => void;
  getMeasurementCount: () => number;
}

async function openScan(page: Page, theme?: 'light' | 'dark'): Promise<void> {
  if (theme) await page.addInitScript((t) => localStorage.setItem('olv-theme', t), theme);
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForFunction(() => !!(window as unknown as { __OLV_TEST_API__?: unknown }).__OLV_TEST_API__);
}

async function placeBox(page: Page): Promise<void> {
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    api.setMeasureKind('box');
    api.placeMeasurementPoint({ x: 2, y: 2, z: 2 });
    api.placeMeasurementPoint({ x: -2, y: -2, z: -2 });
    if (api.getMeasurementCount() < 1) throw new Error('box not committed');
  });
}

test('Clip page: Draw clipping box → Isolate this box → chip → Keep inside/outside → Advanced edit → Turn off', async ({ page }) => {
  await openScan(page);
  await openToolPage(page, 'Clip box');
  const clip = page.locator('.olv-clip-panel');
  const chip = page.locator('.olv-ss-clip'); // the state strip's clip item
  await expect(chip).toBeHidden();
  // The numeric fields are folded away until Advanced is opened.
  await expect(clip.locator('input.olv-clip-num').first()).toBeHidden();

  await clip.locator('.olv-clip-draw').click();
  await expect(page.locator('.olv-measure-bar')).toBeVisible();
  await expect(page.locator('.olv-mkind-active')).toContainText('Box');
  await placeBox(page);

  const card = page.locator('.olv-result-card');
  await expect(card).toBeVisible({ timeout: 10_000 });
  await card.getByRole('button', { name: /Isolate this box/ }).click();

  await expect(chip).toBeVisible();
  await expect(chip).toHaveText(/^Clipped: [\d,]+ of 3,600 points · Showing inside box$/);
  await expect(card).toBeHidden();

  await openToolPage(page, 'Clip box');
  await clip.locator('.olv-bc-pill', { hasText: 'Outside' }).click();
  await expect(chip).toHaveText(/^Clipped: [\d,]+ of 3,600 points · Showing outside box$/);

  await openClipAdvanced(clip);
  const xMax = clip.locator('input.olv-clip-num').nth(1);
  await expect(xMax).toBeVisible();
  await expect(xMax).toHaveValue('2.000');
  await xMax.fill('0');
  await xMax.press('Enter');
  await expect(clip.locator('[role="status"]')).toContainText(/of 3,600 points kept/);
  await expect(chip).toBeVisible();

  await page.getByRole('button', { name: 'Turn off clipping' }).click();
  await expect(chip).toBeHidden();
  await expect(clip.locator('.olv-clip-enable input')).not.toBeChecked();
  await expect(page.locator('.olv-ss-clip')).toBeHidden();
  // The measurement is still there: the clip was an independent copy.
  await expect(page.locator('.olv-mp-row')).toHaveCount(1);
});

test('Undo of a clipping box corner, and a unit switch, keep the box that follows as the clip', async ({ page }) => {
  await openScan(page);
  await openToolPage(page, 'Clip box');
  await page.locator('.olv-clip-panel .olv-clip-draw').click();
  await expect(page.locator('.olv-mkind-active')).toContainText('Box');
  await page.locator('.olv-units-toggle').click();
  await placeBox(page);
  const card = page.locator('.olv-result-card');
  const isolate = card.getByRole('button', { name: /Isolate this box/ });
  await expect(isolate).toBeVisible({ timeout: 10_000 });

  await page.locator('.olv-measure-undo').click();
  await expect(card).toBeHidden();
  await page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.placeMeasurementPoint({ x: -3, y: -3, z: 2 }));
  await expect(isolate).toBeVisible({ timeout: 10_000 });
  await isolate.click();
  // Both corners are at one height (Z in this scan), so only a clip at the scan's full height keeps these points.
  await expect(page.locator('.olv-ss-clip')).toHaveText(/^Clipped: [1-9][\d,]* of 3,600 points · Showing inside box$/);
});

test('Result card: a finished measurement keeps its result beside the viewport', async ({ page }) => {
  await openScan(page);
  await openToolPage(page, 'Measure');
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    api.setMeasureMode(true);
    api.setMeasureKind('distance');
    api.placeMeasurementPoint({ x: 0, y: 0, z: 0 });
    api.placeMeasurementPoint({ x: 3, y: 0, z: 0 });
  });
  const card = page.locator('.olv-result-card');
  await expect(card).toBeVisible({ timeout: 10_000 });
  const listed = (await page.locator('.olv-mp-row .olv-mp-value').last().textContent())!.trim();
  await expect(card.locator('.olv-result-value')).toHaveText(listed);
  await expect(card.getByRole('button', { name: 'Copy result' })).toBeEnabled();
  // A distance has no clip action.
  await expect(card.locator('.olv-result-clip')).toBeHidden();
  await card.getByRole('button', { name: 'Open details' }).click();
  await expect(page.locator('.olv-mp-row').last()).toBeFocused();

  // A Box adds the clip action; only one card ever exists.
  await placeBox(page);
  await expect(page.locator('.olv-result-card')).toHaveCount(1);
  await expect(card.locator('.olv-result-clip')).toBeVisible();
  await card.locator('.olv-result-clip').click();
  await expect(page.locator('.olv-ss-clip')).toBeVisible();

  // The next tool activation retires the card.
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    api.setMeasureKind('distance');
    api.placeMeasurementPoint({ x: 0, y: 1, z: 0 });
    api.placeMeasurementPoint({ x: 1, y: 1, z: 0 });
  });
  await expect(card).toBeVisible();
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await expect(card).toBeHidden();
});

const SHOTS = process.env.OLV_FLOW_SHOTS;
const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1280x720', width: 1280, height: 720 },
  { name: '820x1180', width: 820, height: 1180 },
  { name: '390x844', width: 390, height: 844 },
];
for (const theme of ['light', 'dark'] as const) {
  for (const vp of VIEWPORTS) {
    test(`screenshots ${theme} ${vp.name}`, async ({ page }) => {
      test.skip(!SHOTS, 'set OLV_FLOW_SHOTS=<dir> to write review screenshots');
      mkdirSync(SHOTS!, { recursive: true });
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openScan(page, theme);
      await page.waitForTimeout(1500);
      const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}-${theme}-${vp.name}.png` });
      await openToolPage(page, 'Clip box');
      await railChromeSettled(page);
      await page.waitForTimeout(600);
      await shot('1-clip-before');
      await page.locator('.olv-clip-draw').click();
      await placeBox(page);
      await expect(page.locator('.olv-result-card')).toBeVisible();
      await railChromeSettled(page);
      await page.waitForTimeout(600);
      await shot('2-box-result-card');
      await page.getByRole('button', { name: /Isolate this box/ }).click();
      await expect(page.locator('.olv-ss-clip')).toBeVisible();
      await railChromeSettled(page);
      await page.waitForTimeout(800);
      await shot('3-clip-on-chip');
      // On a phone the sheet drops to its peek after a tool starts; the Advanced
      // disclosure is only reachable once the Tools page is showing again.
      const advanced = page.locator('.olv-clip-panel summary', { hasText: 'Advanced' });
      if (await advanced.isVisible()) {
        await advanced.click();
        await page.waitForTimeout(200);
        await shot('4-clip-advanced-open');
      }
    });
  }
}
