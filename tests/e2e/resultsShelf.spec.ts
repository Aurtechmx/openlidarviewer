/**
 * The Results shelf: a `Results · N` control at the foot of the left rail that
 * lists the session's results and returns to them. Focus routes to the page
 * that owns a result and never reruns an analysis; Export opens the Export
 * mode; a result from another layer says so and the active layer stays put.
 * Deterministic project, synthetic dense-grid PLY.
 */
import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dropDenseGridPly, openAnalysePanel, placeTestDistance, showWorkspaceMode, closeScanFromDock, clickTaskBack } from './helpers';

const MULTICHUNK = fileURLToPath(new URL('../fixtures/multichunk.laz', import.meta.url));

async function openAndMeasure(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(500); // the test API mounts on viewerLoaded
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await placeTestDistance(page);
}

const shelf = (page: Page) => page.locator('#olv-left-panels .olv-results-shelf');

/**
 * The active scan's name: exactly one layer name button is pressed (the
 * Inspector marks the active row with aria-pressed="true").
 */
async function pressedScanName(page: Page): Promise<string> {
  const pressed = page.locator('.olv-layer .olv-layer-name[aria-pressed="true"]');
  await expect(pressed).toHaveCount(1);
  return ((await pressed.textContent()) ?? '').trim();
}

test.describe('results shelf', () => {
  test.slow();

  test('B: a measurement appears, and Focus from Data returns to Measure with its state', async ({ page }) => {
    await openAndMeasure(page);
    const toggle = shelf(page).locator('.olv-results-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText(/Results · 1/);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await showWorkspaceMode(page, 'data');
    await expect(page.locator('.olv-measure-panel')).toBeHidden();

    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const row = shelf(page).locator('.olv-results-row[data-result-type="measurement"]');
    await expect(row).toHaveCount(1);
    await expect(shelf(page).locator('.olv-results-group')).toHaveText(['Measurements']);
    const focus = row.locator('.olv-results-focus');
    await expect(focus).toBeFocused();
    const box = await focus.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Enter');

    await expect(page.locator('.olv-ws-tab[data-mode="work"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.olv-measure-panel')).toBeVisible();
    await expect(page.locator('#olv-ws-mode-work .olv-ws-task-title')).toHaveText('Measure');
    await expect(page.locator('.olv-mp-row')).toHaveCount(1);
    await expect(shelf(page).locator('.olv-results-live')).toHaveText(/^Showing /);

    // Escape closes the list and returns focus to the toggle.
    await focus.focus();
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
  });

  test('E: Export opens the Export mode', async ({ page }) => {
    // The check of the GeoJSON export arrives after the click, as on a slow
    // connection. It draws the list again, and this scan has no coordinate
    // system, so GeoJSON, the first button, is off after that.
    let release = (): void => {};
    const held = new Promise<void>((r) => { release = r; });
    await page.route('**/measurementExportActions-*.js', async (route) => { await held; await route.continue(); });
    await openAndMeasure(page);
    await shelf(page).locator('.olv-results-toggle').click();
    await shelf(page).locator('.olv-results-export').first().click();
    const products = page.locator('.olv-export-product-group[data-product="measurements"] .olv-export-product-btn');
    await expect(products.filter({ hasText: 'GeoJSON' })).toBeFocused();
    release();
    await expect(products.filter({ hasText: 'GeoJSON' })).toBeDisabled();
    await expect(page.locator('.olv-ws-tab[data-mode="output"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.olv-export-panel')).toBeVisible();
    const group = page.locator('.olv-export-product-group[data-product="measurements"]');
    await expect(group).toHaveAttribute('aria-current', 'true');
    await expect(group).toHaveClass(/is-selected/);
    await expect(page.locator('.olv-export-products-head')).toHaveAttribute('aria-expanded', 'true');
    await expect(group.locator('button:not([disabled])').first()).toBeFocused();
    await expect(page.locator('.olv-export-product-group.is-selected')).toHaveCount(1);
    await expect(shelf(page).locator('.olv-results-live')).toHaveText(/selected\.$/);
  });

  test('F: a result from another layer says so and Focus keeps the active layer', async ({ page }) => {
    await openAndMeasure(page);
    await showWorkspaceMode(page, 'data');
    const chooser = page.waitForEvent('filechooser');
    await page.locator('.olv-add-dataset-row').click();
    await (await chooser).setFiles(MULTICHUNK);
    await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 60_000 });
    const activeBefore = await pressedScanName(page);
    expect(activeBefore.length, 'one scan is active before Focus').toBeGreaterThan(0);

    await shelf(page).locator('.olv-results-toggle').click();
    const row = shelf(page).locator('.olv-results-row[data-result-type="measurement"]');
    await expect(row).toHaveClass(/is-other-source/, { timeout: 5_000 });
    await expect(row.locator('.olv-results-meta')).toContainText('From dense-grid.ply');
    await row.locator('.olv-results-focus').click();
    await expect(shelf(page).locator('.olv-results-live')).toHaveText(/The active layer is unchanged\./);
    const activeAfter = await pressedScanName(page);
    expect(activeAfter).toBe(activeBefore);
  });

  test('terrain: Focus from Tools returns to Analyse in two clicks without a rerun', async ({ page }) => {
    await page.goto('/?test=1');
    await dropDenseGridPly(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await openAnalysePanel(page);
    const panel = page.locator('.olv-analyse-panel');
    await page.locator('.olv-analyse-run').click();
    const verdict = page.locator('.olv-fit-verdict-text');
    await expect(verdict).toBeVisible({ timeout: 20_000 });
    const row = shelf(page).locator('.olv-results-row[data-result-type="terrain"]');
    await expect(shelf(page).locator('.olv-results-toggle')).toHaveText(/Results · [1-9]/, { timeout: 10_000 });
    // Mark the rendered result; a rerun would rebuild it.
    await verdict.evaluate((el) => el.setAttribute('data-e2e-mark', '1'));
    await showWorkspaceMode(page, 'work');
    await expect(panel).toBeHidden();

    // Two clicks: open the shelf, Focus the row.
    await shelf(page).locator('.olv-results-toggle').click();
    await row.locator('.olv-results-focus').click();
    await expect(page.locator('.olv-ws-tab[data-mode="analyse"]')).toHaveAttribute('aria-selected', 'true');
    await expect(verdict).toBeVisible();
    await expect(verdict).toHaveAttribute('data-e2e-mark', '1');

    // Export preselects the DEM package in the Export mode's terrain lane.
    // The list stays open after Focus.
    await expect(shelf(page).locator('.olv-results-toggle')).toHaveAttribute('aria-expanded', 'true');
    await row.locator('.olv-results-export').click();
    await expect(page.locator('.olv-ws-tab[data-mode="output"]')).toHaveAttribute('aria-selected', 'true');
    const dem = page.locator('.olv-export-product-group[data-product="terrain-dem"]');
    await expect(dem).toHaveAttribute('aria-current', 'true');
    await expect(dem.locator('button')).toHaveText('DEM package (ZIP)');
    await expect(page.locator('.olv-export-product-group[data-product="contours"]')).toBeVisible();
    await expect(verdict).toHaveAttribute('data-e2e-mark', '1');
  });

  test('rows: one scan open drops the file part of the name, and the open shelf leaves the page above reachable', async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 820 });
    await page.goto('/?test=1');
    await dropDenseGridPly(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await openAnalysePanel(page);
    await page.locator('.olv-analyse-run').click();
    await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 20_000 });
    await page.locator('.olv-tool', { hasText: 'Measure' }).click();
    await placeTestDistance(page);
    await clickTaskBack(page, 'work');
    await expect(shelf(page).locator('.olv-results-toggle')).toHaveText(/Results · [3-9]/, { timeout: 10_000 });
    await shelf(page).locator('.olv-results-toggle').click();

    const terrain = shelf(page).locator('.olv-results-row[data-result-type="terrain"]');
    await expect(terrain.locator('.olv-results-title')).toHaveText('Terrain surface');
    // The stored name is whole: the button's accessible name and the hover title keep it.
    await expect(terrain.locator('.olv-results-title')).toHaveAttribute('title', /^Terrain surface, dense-grid/);
    await expect(terrain.locator('.olv-results-focus')).toHaveAccessibleName(/^Focus Terrain surface, dense-grid/);
    await expect(terrain).toHaveClass(/is-ready/);
    // Rows share one height, and the actions are quiet text with a 44 px target.
    const heights = await shelf(page).locator('.olv-results-row').evaluateAll((rows) => rows.map((r) => Math.round(r.getBoundingClientRect().height)));
    expect(new Set(heights).size, `row heights ${heights.join(', ')}`).toBe(1);
    const focus = terrain.locator('.olv-results-focus');
    expect((await focus.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await focus.evaluate((b) => getComputedStyle(b).borderTopColor)).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);

    // The Tools home above the open shelf: its last row scrolls fully into the one scroller.
    const body = page.locator('#olv-left-panels .olv-ws-body');
    const last = page.locator('#olv-ws-mode-work .olv-tool-launcher .olv-tl-row', { hasText: 'Clip box' });
    await last.scrollIntoViewIfNeeded();
    const seen = await last.evaluate((row) => {
      const b = row.closest('.olv-ws-body')!.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      return r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
    });
    expect(seen, 'Clip box row inside the scroller').toBe(true);
    const list = (await shelf(page).locator('.olv-results-panel').boundingBox())!;
    const task = (await body.boundingBox())!;
    expect(task.y + task.height).toBeLessThanOrEqual(list.y + 1);
  });

  test('lab: Focus on a Flow Pulse run opens the lab page on that run, not the Analyse home', async ({ page }) => {
    await page.goto('/?test=1');
    await dropDenseGridPly(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await page.waitForTimeout(500);
    await openAnalysePanel(page);
    await page.locator('.olv-analyse-run').click();
    await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 30_000 });
    await clickTaskBack(page, 'analyse');
    await page.locator('.olv-ah-row[data-analysis="flow-pulse"] .olv-ah-run').click();
    const labPage = page.locator('.olv-analyse-page[data-page="flow-pulse"]');
    await expect(labPage).toBeVisible({ timeout: 20_000 });
    const card = labPage.locator('.olv-at-body');
    await expect(card).not.toBeEmpty();
    // The run finishes in the background; read the card once its result is drawn.
    await expect(card).not.toContainText('Running Flow Pulse', { timeout: 30_000 });
    await expect(card).toContainText('Cells read', { ignoreCase: true });
    // The line that announces a run just finished belongs to the live run, not to the kept outcome.
    const first = (await card.innerText()).replace('Flow Pulse run complete.\n', '');
    await page.keyboard.press('Escape');
    await expect(labPage).toBeHidden();

    await showWorkspaceMode(page, 'data');
    await page.mouse.move(1, 1);
    await shelf(page).locator('.olv-results-toggle').click();
    const row = shelf(page).locator('.olv-results-row[data-result-type="flow-pulse"]');
    await expect(row).toHaveCount(1, { timeout: 10_000 });
    await row.locator('.olv-results-focus').click();
    await expect(labPage).toBeVisible({ timeout: 20_000 });
    // The same run, shown as it was: the card reads the kept outcome.
    expect(await card.innerText()).toBe(first);
    // The shelf routed to the lab's page, not a dialog over the current mode.
    await expect(page.locator('.olv-ws-tab[data-mode="analyse"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.olv-modal-backdrop')).toHaveCount(0);
  });

  test('closing the scan empties the shelf', async ({ page }) => {
    await openAndMeasure(page);
    await expect(shelf(page).locator('.olv-results-toggle')).toBeVisible();
    await closeScanFromDock(page, { expectPrompt: true });
    await expect(page.locator('.olv-empty')).toBeVisible({ timeout: 20_000 });
    await expect(shelf(page)).toBeHidden();
  });
});
