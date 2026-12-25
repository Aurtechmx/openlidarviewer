import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { dropDenseGridUtmLas, placeProfile, waitForCameraSettled, type MeasureTestApi } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';

/**
 * Station returns in the Profile Workbench: a station picked with the pointer
 * and with the keyboard states the returns behind its height, over loaded
 * points and over a corridor read from the file, and ends with the profile.
 */
async function openWorkbench(page: Page) {
  await page.locator('.olv-mp-chart-wrap').first().click();
  const panel = page.locator('.olv-workbench');
  await expect(panel.locator('.olv-workbench-detail-row').first()).toBeVisible({ timeout: 60_000 });
  return panel;
}

const USED = /^Station \d+ of 64 at 0\+\d{3}\.\d{2}\. .+ m(, height unit not declared)?: percentile 25 of [\d,]+ returns?, (between .+ \(rank \d+\) and .+ \(rank \d+\)|the height at rank \d+), ranked from the smallest height\. Left out: \d+ by class, (\d+ Withheld|Withheld not known)\.$/;

/** A picture for review, taken when OLV_SHOT_DIR is set: in WebKit a screenshot adds a style that the page's policy refuses, which reads as a page error. */
async function shot(page: Page, name: string): Promise<void> {
  if (process.env.OLV_SHOT_DIR) await page.screenshot({ path: `${process.env.OLV_SHOT_DIR}/${name}.png` });
}

/** Pixels painted on the station surface. */
const painted = (page: Page) => page.locator('.olv-workbench-plot canvas').nth(1).evaluate((c: HTMLCanvasElement) => {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width || 1, c.height || 1).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i]! > 200 && d[i + 1]! < 160 && d[i + 2]! > 180 && d[i + 3]! > 200) n++;
  return n;
});

test('a station is picked by pointer and by keyboard, and ends with the filter and the corridor', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await placeProfile(page, dropDenseGridUtmLas);
  const panel = await openWorkbench(page);
  const chip = panel.getByRole('button', { name: 'Station returns' });
  const strip = panel.getByRole('group', { name: 'Station returns' });
  const text = strip.getByRole('status');
  await expect(strip).toBeHidden();
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  await expect(text).toContainText('No station picked');

  const plot = panel.locator('.olv-workbench-canvas');
  const box = (await plot.boundingBox())!;
  await plot.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(text).toHaveText(USED);
  expect(await painted(page)).toBeGreaterThanOrEqual(8);
  const picked = Number(/Station (\d+)/.exec((await text.textContent())!)![1]);
  // The grid covers the second half of the line, so the middle of the plot is near 6 m of 8.
  expect(Math.abs(picked - 49)).toBeLessThan(3);

  await plot.press('PageDown');
  await expect(text).toContainText(`Station ${picked + 1} of 64`);
  await strip.getByRole('button', { name: 'Previous station' }).focus();
  await page.keyboard.press('Enter');
  await expect(text).toContainText(`Station ${picked} of 64`);
  for (const theme of ['', 'olv-theme-field', 'olv-theme-high-contrast']) {
    if (theme) await page.evaluate((t) => { document.body.classList.remove('olv-theme-field', 'olv-theme-high-contrast'); document.body.classList.add(t); }, theme);
    await shot(page, `station${theme}`);
  }

  await panel.locator('.olv-workbench-select').selectOption({ index: 1 });
  await expect(text).toContainText('No station picked');
  expect(await painted(page)).toBe(0);
  await panel.locator('.olv-workbench-select').selectOption({ index: 0 });

  await strip.getByRole('button', { name: 'Next station' }).click();
  await expect(text).toContainText('Station 1 of 64 at 0+000.00. It has no returns. Left out: 0 by class, 0 Withheld.');
  // The last station: a return drawn past the line end feeds nothing.
  for (let i = 0; i < 64; i++) await plot.press('PageDown');
  await expect(text).toContainText('Station 64 of 64 at 0+008.00. It has no returns.');
  await plot.press('PageUp');
  await expect(text).toHaveText(USED);

  // Narrowed to a phone width while open: the words, the buttons and the plot stay in the window.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(strip).toBeVisible();
  for (const b of [...await strip.getByRole('button').all(), text]) {
    const r = (await b.boundingBox())!;
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(390);
  }
  for (const b of await strip.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, 'station-narrow-top');
  await plot.evaluate((e) => e.parentElement!.scrollIntoView({ block: 'start' }));
  await shot(page, 'station-narrow');
  expect((await plot.boundingBox())!.height).toBeGreaterThan(100);
  await expect(plot).toBeInViewport({ ratio: 0.9 });
  for (const part of [strip.getByRole('button', { name: 'Next station' }), text]) await expect(part).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1600, height: 1000 });

  // Another corridor ends it, in words.
  await page.locator('.olv-mp-list').getByLabel(/corridor/i).first().evaluate((e: HTMLInputElement) => {
    e.value = '1';
    e.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(text).toContainText('The station was let go');
  expect(errors).toEqual([]);
});

test('a station picked after its scan was hidden names that scan', async ({ page }) => {
  test.setTimeout(120_000);
  await placeProfile(page, dropDenseGridUtmLas);
  const panel = await openWorkbench(page);
  await panel.getByRole('button', { name: 'Station returns' }).click();
  const text = panel.getByRole('group', { name: 'Station returns' }).getByRole('status');
  const plot = panel.locator('.olv-workbench-canvas');
  const box = (await plot.boundingBox())!;
  const pick = () => plot.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await pick();
  await expect(text).toHaveText(USED);
  await page.locator('.olv-layer input[title="Show or hide this scan"]').first().evaluate((e: HTMLElement) => e.click());
  await expect(text).toContainText('The station was let go');
  await pick();
  await expect(text).toHaveText(/percentile 25 of [\d,]+ returns?, .* This section includes returns of a hidden scan: .+\.$/);
  expect(await painted(page)).toBeGreaterThanOrEqual(8);
});

test('a station of a corridor read from the file states its returns', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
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
  const panel = await openWorkbench(page);
  await panel.getByRole('button', { name: 'Station returns' }).click();
  const text = panel.locator('.olv-workbench-station-text');
  await panel.getByRole('button', { name: 'Next station' }).click();
  await expect(text).toContainText('Station 1 of 64');

  await panel.getByRole('button', { name: 'Read from the file' }).click();
  await expect(panel.locator('.olv-workbench-status')).toContainText('use the returns read from the file', { timeout: 90_000 });
  // The read replaced the stations; the strip stays open for the next pick.
  await expect(text).toContainText('No station picked');
  const seen: string[] = [];
  for (let i = 0; i < 64; i++) {
    await panel.getByRole('button', { name: 'Next station' }).click();
    seen.push((await text.textContent())!);
  }
  expect(seen.filter((t) => !USED.test(t) && !/It has no returns\. Left out: \d+ by class, \d+ Withheld\.$/.test(t))).toEqual([]);
  expect(seen.filter((t) => USED.test(t)).length).toBeGreaterThan(0);
  // The returns ZIP is stored, not compressed: the receipt names the file read and carries no station.
  const file = page.waitForEvent('download', { timeout: 60_000 });
  await panel.locator('.olv-workbench-btn', { hasText: 'Export returns' }).click();
  const zip = readFileSync((await (await file).path())!).toString('latin1');
  expect(zip).toMatch(/"headFingerprint": "olvsrc1-copc:/);
  expect(zip).not.toMatch(/stationReads|leftByClass/);
});
