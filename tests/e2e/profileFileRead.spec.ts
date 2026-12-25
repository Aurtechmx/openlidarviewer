import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { waitForCameraSettled, type MeasureTestApi } from './helpers';
import { COPC_FIXTURE, openEptFixture, routeEptFixture } from './streamingFixtures';

/**
 * Read from the file in the Profile Workbench: the read is stated with the
 * chart and in the station CSV and the returns ZIP, it goes with the corridor
 * it was read for, and EPT is refused.
 */
async function openWorkbench(page: Page) {
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 60_000 });
  await waitForCameraSettled(page);
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await expect(page.locator('.olv-measure-bar')).toBeVisible();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__?: MeasureTestApi }).__OLV_TEST_API__!;
    api.setMeasureKind('profile');
    api.placeMeasurementPoint({ x: -8, y: 0, z: -13 });
    api.placeMeasurementPoint({ x: 8, y: 0, z: -13 });
    api.finishMeasurement?.();
  });
  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 30_000 });
  await page.locator('.olv-mp-chart-wrap').first().click();
  const panel = page.locator('.olv-workbench');
  await expect(panel.locator('.olv-workbench-detail-row').first()).toBeVisible({ timeout: 60_000 });
  return panel;
}

test('a corridor read from the file feeds the chart and the exports until it changes', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  const panel = await openWorkbench(page);
  const list = page.locator('.olv-mp-list');
  const button = panel.getByRole('button', { name: 'Read from the file' });
  const status = panel.locator('.olv-workbench-status');
  const said = /Read from the file: nodes [\d,]+; records tested [\d,]+; in the corridor [\d,]+; Withheld left out [\d,]+/;
  await expect(list).not.toContainText(said);

  await button.click();
  await expect(status).toContainText('use the returns read from the file', { timeout: 90_000 });
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(list).toContainText(said);
  // Every control stays inside the window at a laptop and a tablet width.
  for (const width of [1280, 820]) {
    await page.setViewportSize({ width, height: 900 });
    for (const b of await panel.locator('.olv-workbench-btn').all()) {
      if (!(await b.isVisible())) continue;
      const box = (await b.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    await page.screenshot({ path: test.info().outputPath(`workbench-${width}.png`) });
  }
  await page.setViewportSize({ width: 1600, height: 1000 });
  const line = said.exec((await list.textContent())!)![0];

  // The scope takes one full row under the name and the tools, and Collapse and
  // Close stay on the first row.
  const box = async (sel: string) => (await panel.locator(sel).boundingBox())!;
  const head = await box('.olv-workbench-head');
  const scope = await box('.olv-workbench-scope');
  expect(scope.width).toBeGreaterThan(head.width * 0.9);
  expect(scope.height).toBeLessThan(24);
  expect((await box('.olv-workbench-panel-actions')).y).toBeLessThan((await box('.olv-workbench-title')).y + 8);
  // The grid's own gap is the only space above the caution about the heights.
  expect(await panel.locator('.olv-workbench-basis').evaluate((e) => getComputedStyle(e).marginTop)).toBe('0px');
  await page.screenshot({ path: test.info().outputPath('workbench-1600.png') });
  const save = async (press: () => Promise<void>): Promise<string> => {
    const file = page.waitForEvent('download', { timeout: 60_000 });
    await press();
    return readFileSync((await (await file).path())!).toString('latin1');
  };
  // The returns ZIP is stored, not compressed, so its receipt reads as text.
  expect(await save(() => panel.locator('.olv-workbench-btn', { hasText: 'Export returns' }).click())).toContain(line);
  expect(await save(() => list.locator('button', { hasText: 'CSV' }).first().evaluate((e: HTMLElement) => e.click()))).toContain(`# ${line}`);

  // A new corridor lets the read go, in words, and the section is read again.
  // The edit is repeated until it lands: a list drawn again within its short delay drops it.
  await expect(async () => {
    await page.getByLabel(/^Corridor half-width/).first().evaluate((e: HTMLInputElement) => {
      e.value = '2';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(status).toContainText('The returns read from the file were let go', { timeout: 5_000 });
  }).toPass({ timeout: 90_000 });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(list).not.toContainText(said);
});

test('an EPT scan says why its corridor is not read', async ({ page }) => {
  test.setTimeout(180_000);
  await routeEptFixture(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?test=1');
  await openEptFixture(page);
  const panel = await openWorkbench(page);
  const button = panel.getByRole('button', { name: 'Read from the file' });
  await button.click();
  await expect(panel.locator('.olv-workbench-status')).toContainText('streamed from EPT', { timeout: 30_000 });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
});
