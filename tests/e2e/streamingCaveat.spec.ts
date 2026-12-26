import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { openAnalysePanel, type MeasureTestApi } from './helpers';
import { EPT_FIXTURE_NODES, openEptFixture, routeEptFixture } from './streamingFixtures';

/**
 * The streaming caveats. While only part of a streaming octree is resident,
 * the terrain analysis reports `resident-only` coverage (its DEM export is a
 * preliminary preview) and a Profile carries the `Resident-node analysis only`
 * caption. Once every node is resident, the Profile caption clears on its own
 * and a re-run analysis no longer reports resident-only coverage.
 *
 * The in-repo EPT fixture has a root and four child tiles. Each spec holds the
 * children back, so the scan stays partial for as long as it needs, then lets
 * them in.
 */

/** The run's Scan scope chip: `resident-only` while the grid covers the resident set only. */
const scopeChip = (page: Page) =>
  page.locator('.olv-analyse-assess-metrics.is-primary .olv-analyse-assess-metric', { hasText: 'Scan scope' });

/** Open the EPT fixture with its children held; resolves once the root is resident. */
async function openPartialStream(page: Page): Promise<() => void> {
  const { release } = await routeEptFixture(page, { holdChildren: true });
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await openEptFixture(page);
  const panel = page.locator('.olv-streaming-panel');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toContainText(`1 / ${EPT_FIXTURE_NODES} requested nodes resident`, {
    timeout: 30_000,
  });
  return release;
}

async function expectFullyResident(page: Page): Promise<void> {
  await expect(page.locator('.olv-streaming-panel')).toContainText(
    `${EPT_FIXTURE_NODES} / ${EPT_FIXTURE_NODES} requested nodes resident`,
    { timeout: 30_000 },
  );
}

test.describe('streaming caveats', () => {
  test('the terrain analysis is resident-only until every node is resident', async ({ page }) => {
    // A terrain run over the whole fixture takes several seconds on a
    // software renderer, and this test runs two.
    test.setTimeout(900_000);
    const release = await openPartialStream(page);
    // Open the Terrain page, where the Analyse panel lives. Scan routing can
    // settle after the first attempt, so retry until the panel is on screen.
    await expect(async () => {
      await openAnalysePanel(page);
    }).toPass({ timeout: 30_000 });

    const verdict = page.locator('.olv-fit-verdict-text');
    await page.locator('.olv-analyse-run').click();
    await expect(verdict).toBeVisible({ timeout: 120_000 });
    await expect(scopeChip(page)).toContainText('resident-only', { timeout: 120_000 });
    // The DEM note, in Contour Studio's Claim on the Contours page, names the loaded points.
    await expect(page.locator('.olv-cs-ladder-claim .olv-analyse-dem-note')).toContainText('Only the loaded points were analysed');

    release();
    await expectFullyResident(page);
    const run = page.locator('.olv-analyse-run');
    await expect(run).toHaveText('Re-run analysis', { timeout: 120_000 });
    await expect(run).toBeEnabled({ timeout: 120_000 });
    // The panel line counts the nodes the VIEW requested; the analysis scope
    // clears only once every known octree node has been uploaded for picking,
    // which can land a frame later (Firefox). Re-run until the scan scope
    // reads full; a stale scope would never clear and still fails here.
    // Each re-run is started only after the previous one has finished: a
    // click while a run is in flight restarts the run, and a
    // software renderer can need more than a minute per run.
    // The Scan scope chip is matched, not the word anywhere: the panel's Why
    // section lists every product, and Footprints there is rightly blocked for
    // any streaming view, resident-only in its own reason.
    let scopeFull = false;
    for (let attempt = 0; attempt < 3 && !scopeFull; attempt++) {
      await run.click();
      // The button is disabled while a run is in flight.
      await expect(run).toBeEnabled({ timeout: 180_000 });
      scopeFull = !((await scopeChip(page).textContent()) ?? '').includes('resident-only');
    }
    expect(scopeFull, 'scan scope still reads resident-only after three full re-runs').toBe(true);
    // The DEM note keeps naming the analysed basis: a streamed scan's basis is
    // the loaded points (Data's Basis control says so), whatever the grid covers.
    await expect(page.locator('.olv-analyse-dem-note', { hasText: 'resident-only' })).toHaveCount(0);
    await expect(run).toHaveText('Re-run analysis');
    await expect(verdict).toBeVisible();
  });

  test('a Profile carries the resident-only caption until every node is resident', async ({ page }) => {
    const release = await openPartialStream(page);

    await page.locator('.olv-tool', { hasText: 'Measure' }).click();
    await expect(page.locator('.olv-measure-bar')).toBeVisible();
    await page.evaluate(() => {
      const api = (window as unknown as { __OLV_TEST_API__?: MeasureTestApi }).__OLV_TEST_API__;
      if (!api) throw new Error('__OLV_TEST_API__ not mounted, was ?test=1 set?');
      api.setMeasureKind('profile');
      // The fixture is 100 m square, centred on the render origin.
      api.placeMeasurementPoint({ x: -40, y: 0, z: 0 });
      api.placeMeasurementPoint({ x: 40, y: 0, z: 0 });
      api.finishMeasurement?.();
    });

    const caveat = page.locator('.olv-mp-chart-caveat').first();
    await expect(caveat).toBeVisible({ timeout: 15_000 });
    await expect(caveat).toContainText('Resident-node analysis only');
    // The station CSV says the same on its first line.
    const stationCsv = async (): Promise<string> => {
      const file = page.waitForEvent('download', { timeout: 30_000 });
      await page.locator('.olv-mp-list button', { hasText: 'CSV' }).first().evaluate((e: HTMLElement) => e.click());
      return readFileSync((await (await file).path())!, 'utf8').replace(/^\uFEFF/, '');
    };
    expect(await stationCsv()).toMatch(/^# Sampled from streaming-resident points only\. /);

    // Once every node is resident the profile is re-sampled over the whole
    // stream and the caption goes away.
    release();
    await expectFullyResident(page);
    await expect(page.locator('.olv-mp-row')).toHaveCount(1);
    await expect(page.locator('.olv-mp-chart-caveat')).toHaveCount(0, { timeout: 15_000 });
    expect(await stationCsv()).toMatch(/^station,/);
  });
});
