import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropDenseGridUtmLas, firePaletteAction, openAnalysePanel } from './helpers';
import { pdfText } from './pdfText';

/**
 * Flow Pulse outlet check, rainfall comparison and profile legend, on a
 * georeferenced scan (UTM, metres), so areas and peak flows resolve:
 *
 *   - a pointer click that snaps the outlet adds one line under the outlet
 *     with the area at the clicked cell and at the outlet, and no percentage;
 *     a keyboard selection is exact and shows no such line;
 *   - the rainfall section lists three intensities at the outlet: the
 *     slider's, then half and double it until edited; the peak flows scale
 *     with the intensity, and the inputs are reachable from the keyboard;
 *   - the comparison fits a 320 px wide window;
 *   - the drainage sheet's catchment study names both traces of the
 *     main-channel profile: the ground and the filled drainage surface.
 */

async function loadUtmScanAndOpenFlowPulse(page: Page): Promise<void> {
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-readiness .olv-analyse-ready:not(.is-skeleton)')).toHaveCount(3, { timeout: 30_000 });
  await firePaletteAction(page, 'Flow Pulse', 'Flow Pulse: drainage paths and catchments');
}

const qOf = async (row: ReturnType<Page['locator']>): Promise<number> => Number(await row.getAttribute('data-q-m3s'));

test('a snapped outlet shows the area check, and the rainfall section compares three intensities', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/?test=1');
  await loadUtmScanAndOpenFlowPulse(page);
  const lab = page.locator('.olv-analyse-page[data-page="flow-pulse"]');
  const grid = lab.locator('.olv-flow-grid-canvas');
  await expect(grid).toBeVisible({ timeout: 30_000 });

  // No outlet yet: the comparison stays hidden.
  const compare = lab.locator('.olv-flow-rain .olv-flow-rain-compare');
  await expect(compare).toBeHidden();

  // Catchment mode with snapping on: the click below the middle snaps to the channel.
  await lab.locator('.olv-flow-mode-btn', { hasText: 'Set catchment outlet' }).click();
  await expect(lab.locator('.olv-flow-snap-toggle')).toHaveAttribute('aria-pressed', 'true');
  const box = await grid.boundingBox();
  if (!box) throw new Error('grid canvas has no box');
  await grid.click({ position: { x: box.width * 0.5, y: box.height * 0.85 } });
  const selection = lab.locator('.olv-flow-selection');
  await expect(selection).toContainText('Contributing cells', { timeout: 5_000 });
  await expect(selection.locator('.olv-flow-snap-note')).toBeVisible();

  // The check line sits under the outlet, before the contributing figures.
  const check = selection.locator('.olv-flow-snap-check');
  await expect(check).toHaveText(/^Area at the clicked cell: .+; at the outlet: .+ m²\.$/);
  await expect(check).not.toContainText('%');
  const order = await selection.locator(':scope > *').evaluateAll((nodes) => nodes.map((n) => `${n.className}|${n.textContent ?? ''}`));
  const at = (pred: (s: string) => boolean) => order.findIndex(pred);
  const checkAt = at((s) => s.startsWith('olv-flow-snap-check|'));
  expect(checkAt).toBe(at((s) => s.startsWith('olv-flow-snap-note|')) + 1);
  expect(checkAt).toBeLessThan(at((s) => s.includes('Contributing cells')));

  // The comparison: the slider's intensity, then half and double it.
  await expect(compare).toBeVisible();
  await expect(compare.locator('.olv-flow-rain-compare-basis')).toHaveText(/^Compare rainfall at this outlet: .+ m², C [\d.]+\.$/);
  const rows = compare.locator('.olv-flow-rain-compare-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator('.olv-flow-rain-compare-i')).toHaveText('25 mm/h (current)');
  const inputs = compare.locator('.olv-flow-rain-compare-input');
  await expect(inputs.nth(0)).toHaveValue('12.5');
  await expect(inputs.nth(1)).toHaveValue('50');
  const q25 = await qOf(rows.nth(0));
  expect(q25).toBeGreaterThan(0);
  expect((await qOf(rows.nth(1))) / q25).toBeCloseTo(0.5, 9);
  expect((await qOf(rows.nth(2))) / q25).toBeCloseTo(2, 9);
  // The current row matches the peak flow row of the outlet.
  expect(await qOf(selection.locator('.olv-flow-peak'))).toBeCloseTo(q25, 12);

  // Keyboard: the second input takes focus and a typed value re-reads its row.
  await inputs.nth(1).focus();
  await expect(inputs.nth(1)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('100');
  await expect.poll(async () => (await qOf(rows.nth(2))) / q25).toBeCloseTo(4, 9);

  // Moving the slider moves the current row and the unedited row; the edited row keeps its value.
  await lab.locator('.olv-flow-rain-slider').first().fill('50');
  await expect(rows.nth(0).locator('.olv-flow-rain-compare-i')).toHaveText('50 mm/h (current)');
  await expect(inputs.nth(0)).toHaveValue('25');
  await expect(inputs.nth(1)).toHaveValue('100');
  const q50 = await qOf(rows.nth(0));
  expect(q50 / q25).toBeCloseTo(2, 9);
  expect((await qOf(rows.nth(1))) / q25).toBeCloseTo(1, 9);

  // A keyboard selection is exact: no snap note and no check line.
  await grid.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(selection).toContainText(/Contributing cells|not drawn/, { timeout: 5_000 });
  await expect(selection.locator('.olv-flow-snap-check')).toHaveCount(0);

  // Fits a 320 px window: nothing in the rainfall section scrolls sideways.
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(compare).toBeAttached();
  const overflow = await lab.locator('.olv-flow-rain').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('the drainage sheet profile names the ground and the filled drainage surface', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/?test=1');
  await loadUtmScanAndOpenFlowPulse(page);
  const lab = page.locator('.olv-analyse-page[data-page="flow-pulse"]');
  const grid = lab.locator('.olv-flow-grid-canvas');
  await expect(grid).toBeVisible({ timeout: 30_000 });
  await lab.locator('.olv-flow-mode-btn', { hasText: 'Set catchment outlet' }).click();
  const box = await grid.boundingBox();
  if (!box) throw new Error('grid canvas has no box');
  await grid.click({ position: { x: box.width * 0.5, y: box.height * 0.85 } });
  await expect(lab.locator('.olv-flow-selection')).toContainText('Contributing cells', { timeout: 5_000 });

  // The GIF export sits in the export row once a catchment is drawn.
  await expect(lab.locator('.olv-lab-actions .olv-flow-gif-export')).toBeVisible();

  await lab.locator('.olv-flow-drainage-sheet').click();
  const dialog = lab.locator('.olv-flow-drainage-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.olv-flow-drainage-opt[data-section="catchment"]')).toBeChecked();
  const pdfPromise = page.waitForEvent('download', { timeout: 60_000 });
  await dialog.locator('.olv-flow-drainage-export').click();
  const pdf = await pdfPromise;
  const lines = (await pdfText(readFileSync((await pdf.path())!))).split('\n');
  expect(lines).toContain('Main channel profile, divide to outlet');
  expect(lines).toContain('Filled drainage surface');
  expect(lines).toContain('Ground');
  expect(lines).toContain('height above the outlet (m)');
});
