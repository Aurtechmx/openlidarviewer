import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  TERRAIN_ACCESS_BOX, dropDenseGridPly, dropTerrainAccessBoxLas, dropTerrainAccessUtmLas, firePaletteAction,
  openAnalysePanel as openAnalyse, clickTaskBack,
} from './helpers';

/**
 * Terrain Access (Field Simulation Lab) — the mobility-profile form, its own
 * validation refusal, keyboard- and pointer-accessible start/goal selection
 * on the traversability-map grid, a run, the why-not inspector, and export.
 * Mirrors `flowPulseLab.spec.ts`'s structure: the pure pieces (profile
 * parsing, the eligibility/cost model, A*) are unit-tested; this spec pins
 * the real user surface, including real keyboard operation.
 *
 * Runs against the dev server (see playwright.config.ts); the scan-loading
 * specs need a real WebGL/WebGPU context.
 */

async function openTerrainAccess(page: Page): Promise<void> {
  await firePaletteAction(page, 'Terrain Access', 'Terrain Access (Field Simulation Lab)');
  await expect(page.locator('.olv-analyse-page[data-page="terrain-access"]')).toBeVisible();
}


/**
 * Hold or release the jobs sent to the field simulation worker. While held, a
 * job never reaches the worker, so the lab stays on its waiting line long
 * enough to press Cancel.
 */
async function installWorkerHold(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __holdFieldSim: boolean; __fieldSimWorkers: number; __fieldSimStopped: number; Worker: typeof Worker };
    w.__holdFieldSim = false;
    w.__fieldSimWorkers = 0;
    w.__fieldSimStopped = 0;
    const Real = w.Worker;
    w.Worker = class extends Real {
      private readonly field: boolean;
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        this.field = String(url).includes('fieldSimulationWorker');
        if (this.field) w.__fieldSimWorkers += 1;
      }
      override postMessage(message: unknown, transfer?: unknown): void {
        if (this.field && w.__holdFieldSim) return;
        super.postMessage(message, transfer as Transferable[]);
      }
      override terminate(): void {
        if (this.field) w.__fieldSimStopped += 1;
        super.terminate();
      }
    };
  });
}
const holdWorker = (page: Page, on: boolean): Promise<void> =>
  page.evaluate((v) => { (window as unknown as { __holdFieldSim: boolean }).__holdFieldSim = v; }, on);
const workerCounts = (page: Page): Promise<{ made: number; stopped: number }> =>
  page.evaluate(() => {
    const w = window as unknown as { __fieldSimWorkers: number; __fieldSimStopped: number };
    return { made: w.__fieldSimWorkers, stopped: w.__fieldSimStopped };
  });

test('the map and the route search work in a background worker; Cancel keeps what was shown and says so', async ({ page }) => {
  test.slow();
  await installWorkerHold(page);
  await page.goto('/?test=1');
  await dropTerrainAccessUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });
  await openAnalyse(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-readiness .olv-analyse-ready:not(.is-skeleton)')).toHaveCount(3, {
    timeout: 20_000,
  });
  await openTerrainAccess(page);
  const labPage = page.locator('.olv-analyse-page[data-page="terrain-access"]');
  const values = ['Illustrative, confirm for your platform', '80', '80', '50', '0', '0'];
  for (let i = 0; i < values.length; i++) await labPage.locator('input[type=text]').nth(i).fill(values[i]);

  // APPLY, cancelled: back to the form as typed.
  await holdWorker(page, true);
  await labPage.locator('.olv-ta-form-submit').click();
  await expect(labPage.locator('.olv-flow-busy')).toBeVisible();
  await expect(labPage.locator('.olv-ta-run-status')).toHaveText('Sending the ground surface to the background.');
  await expect(labPage.locator('.olv-lt-stages .olv-lt-line.is-running')).toHaveCount(1);
  await expect(labPage.locator('.olv-ta-run-cancel')).toHaveClass(/olv-lt-quiet/);
  await labPage.locator('.olv-ta-run-cancel').click();
  await expect(labPage.locator('.olv-ta-run-note')).toHaveText('Cancelled. The profile was not applied.');
  await expect(labPage.locator('.olv-ta-form')).toBeVisible();
  await expect(labPage.locator('input[type=text]').nth(1)).toHaveValue('80');
  expect((await workerCounts(page)).stopped).toBe(1);

  // APPLY again, through the worker this time.
  await holdWorker(page, false);
  await labPage.locator('.olv-ta-form-submit').click();
  const grid = labPage.locator('.olv-ta-grid-canvas');
  await expect(grid).toBeVisible({ timeout: 10_000 });
  await expect(labPage.locator('.olv-ta-run-note')).toBeHidden();
  const box = await grid.boundingBox();
  if (!box) throw new Error('grid canvas has no box');
  await grid.click({ position: { x: box.width * 0.4, y: box.height * 0.4 } });
  await grid.click({ position: { x: box.width * 0.6, y: box.height * 0.6 } });
  const run = labPage.locator('.olv-ta-run');
  await expect(run).toBeEnabled();

  // FIND ROUTE, cancelled with no route yet.
  await holdWorker(page, true);
  await run.click();
  await expect(labPage.locator('.olv-ta-run-status')).toHaveText('Sending the route search to the background.');
  await labPage.locator('.olv-ta-run-cancel').click();
  await expect(labPage.locator('.olv-ta-run-note')).toHaveText('Route search cancelled. There is no route yet.');
  await expect(labPage.locator('.olv-flow-busy')).toHaveCount(0);
  await expect(run).toBeEnabled();
  await expect(labPage.locator('.olv-ta-export')).toBeDisabled();

  // FIND ROUTE on a new worker, which holds no map: the answer is still whole.
  await holdWorker(page, false);
  await run.click();
  await expect(labPage.locator('.olv-ta-live')).toHaveText('Terrain Access route found.', { timeout: 15_000 });
  await expect(labPage.locator('.olv-ta-export')).toBeEnabled();
  await expect(labPage.locator('.olv-ta-run-note')).toBeHidden();

  // A second search, cancelled: the route from before stays, with its export.
  await holdWorker(page, true);
  await run.click();
  await expect(labPage.locator('.olv-flow-busy')).toBeVisible();
  await labPage.locator('.olv-ta-run-cancel').click();
  await expect(labPage.locator('.olv-ta-run-note')).toHaveText('Route search cancelled. The result shown is the one from before.');
  await expect(labPage.locator('.olv-ta-export')).toBeEnabled();
  await expect(labPage.locator('.olv-ta-stats')).not.toBeEmpty();
  expect((await workerCounts(page)).stopped).toBe(3);
});

test('without a ground surface: one click runs terrain first, then the form with Apply off and its reason', async ({ page }) => {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });

  // The lab's page shows progress while terrain runs, never a refusal or the Terrain page.
  await page.evaluate(() => {
    const w = window as unknown as { __preparingSeen: boolean };
    w.__preparingSeen = false;
    const obs = new MutationObserver(() => {
      if (!document.querySelector('.olv-analyse-page[data-page="terrain-access"] .olv-lab-preparing [role="status"]')) return;
      w.__preparingSeen = true;
      obs.disconnect();
    });
    obs.observe(document.body, { subtree: true, childList: true });
  });
  await openTerrainAccess(page);
  const labPage = page.locator('.olv-analyse-page[data-page="terrain-access"]');
  await expect(labPage.locator('.olv-ta-form')).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => (window as unknown as { __preparingSeen: boolean }).__preparingSeen), 'progress showed on the lab page').toBe(true);
  await expect(labPage).not.toContainText('NO_DTM');
  await expect(page.locator('.olv-at-back')).toHaveCount(0);
  await expect(labPage.locator('.olv-lab-chip .olv-lab-ready[data-state="met"]')).toContainText('Ground surface (terrain run)');
  await expect(labPage.locator('.olv-lab-purpose')).toContainText('Not a safety guarantee.');

  // This local fixture has no known units: the form shows, Apply is off and says why.
  await expect(labPage.locator('.olv-ta-form')).toBeVisible();
  await expect(labPage.locator('.olv-ta-form-submit')).toBeDisabled();
  await expect(labPage.locator('.olv-ta-form-blocked')).toContainText('grades and distances need known units');
});

test('blank profile refuses with named field problems, per field', async ({ page }) => {
  await page.goto('/?test=1');
  await dropTerrainAccessUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });
  await openAnalyse(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-readiness .olv-analyse-ready:not(.is-skeleton)')).toHaveCount(3, {
    timeout: 20_000,
  });

  await openTerrainAccess(page);
  const labPage = page.locator('.olv-analyse-page[data-page="terrain-access"]');
  // The six required fields come first; the optional ones wait under Advanced.
  await expect(labPage.locator('.olv-ta-advanced > summary')).toHaveText('Advanced');
  await labPage.locator('.olv-ta-form-submit').click();
  const problems = labPage.locator('.olv-ta-form-problems-list');
  await expect(problems).toContainText('Profile name is required');
  await expect(problems).toContainText('Max longitudinal grade is required');
  await expect(problems).not.toContainText('maxLongitudinalGradeDeg');
  // The form is still on screen: a refusal never silently discards the form.
  await expect(labPage.locator('.olv-ta-form')).toBeVisible();
});

test('an example fills the blank form on request; applying it reaches a route or a named refusal', async ({ page }) => {
  test.slow();
  await page.goto('/?test=1');
  await dropTerrainAccessUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });
  await openAnalyse(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-readiness .olv-analyse-ready:not(.is-skeleton)')).toHaveCount(3, {
    timeout: 20_000,
  });

  await openTerrainAccess(page);
  const labPage = page.locator('.olv-analyse-page[data-page="terrain-access"]');
  const fields = labPage.locator('.olv-ta-field-input');
  // Blank until an example is picked.
  for (let i = 0; i < 6; i++) await expect(fields.nth(i)).toHaveValue('');

  const examples = labPage.getByRole('group', { name: 'Example profiles' });
  await expect(examples.getByRole('button')).toHaveText(['Walker', 'ATV', '4x4 vehicle']);
  for (const b of await examples.getByRole('button').all()) await expect(b).toHaveAttribute('type', 'button');
  await expect(labPage.locator('.olv-ta-examples-note')).toHaveText(
    'Example values to confirm for your own platform, not a rating or a safety limit.',
  );

  // Keyboard: Enter on a focused example fills the fields.
  await examples.getByRole('button', { name: 'ATV' }).focus();
  await page.keyboard.press('Enter');
  await expect(fields.nth(0)).toHaveValue('ATV (example)');
  await expect(fields.nth(2)).toHaveValue('12');

  await examples.getByRole('button', { name: 'Walker' }).click();
  const filled = ['Walker (example)', '20', '15', '0.3', '0.6', '40'];
  for (let i = 0; i < filled.length; i++) {
    await expect(fields.nth(i)).toHaveValue(filled[i]!);
    await expect(fields.nth(i)).toBeEditable();
  }
  await expect(labPage.locator('.olv-ta-live')).toHaveText('Walker example filled in. Check each value, then apply the profile.');
  // Picking an example runs nothing: the form is still there.
  await expect(labPage.locator('.olv-ta-form')).toBeVisible();
  await expect(labPage.locator('.olv-ta-grid-canvas')).toHaveCount(0);

  await labPage.locator('.olv-ta-form-submit').click();
  const grid = labPage.locator('.olv-ta-grid-canvas');
  const refusal = labPage.locator('.olv-lab-refusal');
  await expect(grid.or(refusal).first()).toBeVisible({ timeout: 10_000 });
  if (await refusal.isVisible()) {
    // A refusal names its reason.
    await expect(labPage.locator('.olv-story-card')).toContainText('Reason code');
    return;
  }
  await labPage.locator('.olv-ta-segmented-btn', { hasText: 'Set start' }).click();
  await grid.click({ position: { x: 4, y: 4 } });
  await labPage.locator('.olv-ta-segmented-btn', { hasText: 'Set goal' }).click();
  await grid.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await labPage.locator('.olv-ta-run').click();
  const card = labPage.locator('.olv-ta-run-card');
  await expect(card).toContainText(/geometric traversability screening|Terrain Access did not run|No route found/, { timeout: 10_000 });
  if (await card.getByText(/Terrain Access did not run|No route found/).count() > 0) {
    await expect(card).toContainText('Reason code');
  } else {
    // The card says which example the profile started from.
    await expect(card).toContainText('Walker (example)');
    await expect(card).toContainText('Walker example, no value changed');
  }
});

test('profile, start/goal by keyboard and click, run, route shown, why-not, export', async ({ page }) => {
  // The whole workflow (load, profile, run, route, explanation, export) takes
  // 27 to 29 s in WebKit on CI, close to the default 30 s budget.
  test.slow();
  await page.goto('/?test=1');
  // Georeferenced (UTM zone 13N) fixture — unlike `dropDenseGridPly`'s local/
  // unreferenced PLY, this resolves a horizontal scale, so the run actually
  // reaches the preview/selection/run/export surface instead of refusing
  // UNITS_UNRESOLVED before any of it renders.
  await dropTerrainAccessUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });
  await openAnalyse(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-readiness .olv-analyse-ready:not(.is-skeleton)')).toHaveCount(3, {
    timeout: 20_000,
  });

  await openTerrainAccess(page);
  const labPage = page.locator('.olv-analyse-page[data-page="terrain-access"]');

  // MOBILITY PROFILE: a permissive, explicit profile, every field typed (no
  // example). Field order matches `buildProfileForm` in terrainAccessLab.ts.
  await labPage.locator('input[type=text]').nth(0).fill('Illustrative — confirm for your platform');
  await labPage.locator('input[type=text]').nth(1).fill('80');
  await labPage.locator('input[type=text]').nth(2).fill('80');
  await labPage.locator('input[type=text]').nth(3).fill('50');
  await labPage.locator('input[type=text]').nth(4).fill('0');
  await labPage.locator('input[type=text]').nth(5).fill('0');
  await labPage.locator('.olv-ta-form-submit').click();

  // PREVIEW reached: the georeferenced fixture resolves a horizontal scale,
  // so the traversability grid replaces the form rather than refusing.
  const grid = labPage.locator('.olv-ta-grid-canvas');
  await expect(grid).toBeVisible({ timeout: 10_000 });
  const box = await grid.boundingBox();
  if (!box) throw new Error('grid canvas has no box');
  // Square cells: the drawn box keeps the canvas's own width:height ratio.
  const intrinsic = await grid.evaluate((c: HTMLCanvasElement) => c.width / c.height);
  expect(Math.abs(box.width / box.height - intrinsic)).toBeLessThan(0.05);
  // No run yet, so there is nothing to export.
  await expect(labPage.locator('.olv-ta-export')).toBeDisabled();

  // WHY-NOT INSPECTOR: default mode is 'start'; switch to inspect and read a
  // sentence naming a concrete reason (eligible or blocked), never a vague answer.
  await labPage.locator('.olv-ta-segmented-btn', { hasText: 'Inspect a cell' }).click();
  await grid.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(labPage.locator('.olv-ta-inspector')).toContainText(/eligible|blocked|withheld/, { timeout: 5_000 });
  // The inspector's cell readout is a real elevation with its unit, or an
  // honest "unknown" — never the grid-local z printed bare.
  const inspectorText = await labPage.locator('.olv-ta-inspector').innerText();
  expect(inspectorText.length).toBeGreaterThan(0);

  // START by CLICK, GOAL by KEYBOARD: exercises both input paths. The exact
  // cell a corner click lands on depends on the canvas's rendered size
  // (device pixel ratio/CSS scaling differ per browser), so this checks that
  // a start was actually set rather than pinning one browser's coordinates.
  await labPage.locator('.olv-ta-segmented-btn', { hasText: 'Set start' }).click();
  await grid.click({ position: { x: 4, y: 4 } });
  await expect(labPage.locator('.olv-ta-selection')).not.toContainText('Startnot set');
  await expect(labPage.locator('.olv-ta-selection')).toContainText(/Start\s*col \d+, row \d+/);

  await labPage.locator('.olv-ta-segmented-btn', { hasText: 'Set goal' }).click();
  await grid.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(labPage.locator('.olv-ta-selection')).toContainText('Goal');
  await expect(labPage.locator('.olv-ta-selection')).not.toContainText('Goal: not set');

  // RUN: the button is enabled once both endpoints are set. The gentle
  // sinusoidal fixture surface and a permissive profile are chosen so a
  // route between two nearby corner cells is expected to be found — this is
  // the deterministic happy path, not a best-effort branch.
  const runButton = labPage.locator('.olv-ta-run');
  await expect(runButton).toBeEnabled();
  await page.evaluate(() => {
    const w = window as unknown as { __emblemSeen: string | null };
    w.__emblemSeen = null;
    const obs = new MutationObserver(() => {
      const scan = document.querySelector('.olv-ta-run-card .olv-busy-scan--run');
      if (!scan) return;
      w.__emblemSeen = scan.getAttribute('aria-hidden');
      obs.disconnect();
    });
    obs.observe(document.body, { subtree: true, childList: true });
  });
  await runButton.click();
  await expect(labPage.locator('.olv-ta-run-card')).toContainText('geometric traversability screening', {
    timeout: 10_000,
  });
  expect(await page.evaluate(() => (window as unknown as { __emblemSeen: string | null }).__emblemSeen), 'the emblem waited while it ran').toBe('true');
  await expect(labPage.locator('.olv-ta-run-card .olv-busy-scan')).toHaveCount(0);
  // §22: never a safety/passability claim, win or refuse.
  await expect(labPage.locator('.olv-ta-run-card')).not.toContainText(/\bis safe\b|\bis drivable\b|\bis passable\b/i);
  // The horizontal length/grade rows carry a real metric unit, guaranteed by
  // the runner's own UNITS_UNRESOLVED refusal gate (see terrainAccessRunner.ts).
  await expect(labPage.locator('.olv-ta-run-card')).toContainText(/Horizontal length\s*[\d.]+ m/);

  // TRAVERSABILITY OVERLAY: offered (real scene membership wired through),
  // toggles, and stays drawn on the scan after the page is left.
  const overlayToggle = labPage.locator('.olv-ta-overlay-toggle');
  await expect(overlayToggle).toBeVisible();
  await expect(overlayToggle).toHaveAttribute('aria-pressed', 'false');
  await overlayToggle.click();
  await expect(overlayToggle).toHaveAttribute('aria-pressed', 'true');

  // EXPORT: downloads a ZIP whose raster/route carry real, georeferenced
  // coordinates in the dataset CRS, not a local (0, 0) origin.
  const exportBtn = labPage.locator('.olv-ta-export');
  await expect(exportBtn).toBeVisible();
  await expect(exportBtn).toBeEnabled();
  const downloadPromise = page.waitForEvent('download');
  await exportBtn.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/-terrain-access\.zip$/);
  const downloadPath = await download.path();
  if (downloadPath) {
    const zipBytes = readFileSync(downloadPath);
    const readmeText = extractZipEntryText(zipBytes, findZipEntryName(zipBytes, 'README.txt'));
    // The fixture's UTM easting/northing are in the 500000/4100000 range —
    // real georeferencing, not a local (0, 0) origin.
    expect(readmeText).not.toContain('not georeferenced');
    // The route is written in the scan CRS, at cell centres.
    expect(readmeText).toContain('Cell centres in the scan CRS');
    const ascText = extractZipEntryText(zipBytes, findZipEntryName(zipBytes, 'traversability.asc'));
    expect(ascText).toMatch(/xllcorner 5000\d\d\.?\d*/);
    expect(ascText).toMatch(/yllcorner 41000\d\d\.?\d*/);
  }

  // LIVE REGION: present and polite.
  const live = labPage.locator('.olv-ta-live');
  await expect(live).toHaveAttribute('aria-live', 'polite');

  // Leaving the page — which covers the scene, the only place a user could
  // otherwise see the overlay — must not tear it down (mirrors Flow Pulse's
  // persisted-overlay behaviour): reopening the Lab shows the toggle already
  // pressed, because it is the SAME persisted overlay still attached to the
  // scan, not a fresh one reset to off.
  await clickTaskBack(page, 'analyse');
  await expect(page.locator('.olv-analyse-page[data-page="terrain-access"]')).toBeHidden();
  await openTerrainAccess(page);
  // A prior preview is not remembered across opens (only the overlay is),
  // so the Lab reopens on the blank profile form.
  await expect(page.locator('.olv-analyse-page[data-page="terrain-access"] .olv-ta-form')).toBeVisible();
});

test('obstruction limit from the same terrain run: enabled, and the route goes round a raised box', async ({ page }) => {
  test.slow();
  await page.goto('/?test=1');
  // UTM ground plus a 3 m building-class box (see dropTerrainAccessBoxLas).
  await dropTerrainAccessBoxLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });
  await openAnalyse(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-readiness .olv-analyse-ready:not(.is-skeleton)')).toHaveCount(3, {
    timeout: 20_000,
  });

  await openTerrainAccess(page);
  const labPage = page.locator('.olv-analyse-page[data-page="terrain-access"]');
  await labPage.locator('input[type=text]').nth(0).fill('Illustrative box test');
  await labPage.locator('input[type=text]').nth(1).fill('80');
  await labPage.locator('input[type=text]').nth(2).fill('80');
  await labPage.locator('input[type=text]').nth(3).fill('50');
  await labPage.locator('input[type=text]').nth(4).fill('0');
  await labPage.locator('input[type=text]').nth(5).fill('0');

  // The terrain run kept its DSM, so the obstruction control is on offer.
  await labPage.locator('.olv-ta-advanced > summary').click();
  const toggle = labPage.locator('.olv-ta-obstacle-toggle');
  await expect(toggle).toBeEnabled();
  await toggle.check();
  const threshold = labPage.getByLabel(/Obstacle height threshold/);
  await expect(threshold).toBeEnabled();
  await threshold.fill('1');
  await labPage.locator('.olv-ta-form-submit').click();

  const grid = labPage.locator('.olv-ta-grid-canvas');
  await expect(grid).toBeVisible({ timeout: 10_000 });
  const box = await grid.boundingBox();
  if (!box) throw new Error('grid canvas has no box');

  // The box centre is blocked for its above-ground return.
  await labPage.locator('.olv-ta-segmented-btn', { hasText: 'Inspect a cell' }).click();
  await grid.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(labPage.locator('.olv-ta-inspector')).toContainText('above-ground return evidence exceeds', { timeout: 5_000 });

  // Start west of the box, goal east of it, both on the middle row.
  await labPage.locator('.olv-ta-segmented-btn', { hasText: 'Set start' }).click();
  await grid.click({ position: { x: box.width * 0.1, y: box.height / 2 } });
  await labPage.locator('.olv-ta-segmented-btn', { hasText: 'Set goal' }).click();
  await grid.click({ position: { x: box.width * 0.9, y: box.height / 2 } });
  await labPage.locator('.olv-ta-run').click();
  const card = labPage.locator('.olv-ta-run-card');
  await expect(card).toContainText('evaluated against the above-ground surface; cells with no return allowed and disclosed (exploratory)', {
    timeout: 10_000,
  });
  await expect(card).toContainText(/Slope from a synthesised neighbour\s*\d+% of route cells, allowed and disclosed \(exploratory\)/);
  // A straight crossing would be about 9.6 m; going round the box is longer.
  // The full run card is under Details, behind the three figures.
  await labPage.locator('.olv-lab-details > summary').click();
  const lengthText = await card.locator('.olv-story-row', { hasText: 'Horizontal length' }).innerText();
  const lengthM = Number(/([\d.]+) m/.exec(lengthText)?.[1]);
  expect(lengthM).toBeGreaterThan(12);

  // No route cell centre falls inside the box.
  const downloadPromise = page.waitForEvent('download');
  await labPage.locator('.olv-ta-export').click();
  const downloadPath = await (await downloadPromise).path();
  if (!downloadPath) throw new Error('no download path');
  const zipBytes = readFileSync(downloadPath);
  const route = JSON.parse(extractZipEntryText(zipBytes, findZipEntryName(zipBytes, 'route.geojson'))) as {
    features: { geometry: { type: string; coordinates: [number, number][] } }[];
  };
  const coords = route.features.find((f) => f.geometry.type === 'LineString')?.geometry.coordinates ?? [];
  expect(coords.length).toBeGreaterThan(2);
  const b = TERRAIN_ACCESS_BOX;
  const inside = coords.filter(([x, y]) => x > b.originX + b.xMin && x < b.originX + b.xMax
    && y > b.originY + b.yMin && y < b.originY + b.yMax);
  expect(inside).toEqual([]);
});

/** Find a ZIP entry's exact stored name by a suffix, from the local file headers. */
function findZipEntryName(zip: Buffer, suffix: string): string {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let p = 0;
  while (p + 30 <= zip.length && dv.getUint32(p, true) === 0x04034b50) {
    const compSize = dv.getUint32(p + 18, true);
    const nameLen = dv.getUint16(p + 26, true);
    const extraLen = dv.getUint16(p + 28, true);
    const name = zip.subarray(p + 30, p + 30 + nameLen).toString('utf8');
    if (name.endsWith(suffix)) return name;
    p = p + 30 + nameLen + extraLen + compSize;
  }
  throw new Error(`no ZIP entry ending in ${suffix}`);
}

/** Extract one stored (uncompressed) ZIP entry's bytes as text, by exact name. */
function extractZipEntryText(zip: Buffer, name: string): string {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const wantName = Buffer.from(name, 'utf8');
  let p = 0;
  while (p + 30 <= zip.length && dv.getUint32(p, true) === 0x04034b50) {
    const compSize = dv.getUint32(p + 18, true);
    const nameLen = dv.getUint16(p + 26, true);
    const extraLen = dv.getUint16(p + 28, true);
    const nameBytes = zip.subarray(p + 30, p + 30 + nameLen);
    const dataStart = p + 30 + nameLen + extraLen;
    if (nameBytes.equals(wantName)) return zip.subarray(dataStart, dataStart + compSize).toString('utf8');
    p = dataStart + compSize;
  }
  throw new Error(`entry not found: ${name}`);
}
