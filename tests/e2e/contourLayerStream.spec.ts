/**
 * A terrain run on a streamed scan draws its contours in the 3D scene, as a
 * run on a loaded scan does: the "Contours in 3D" controls and the Contours
 * row of the derived layers appear, and they go when the scan is closed.
 *
 * While only part of the stream is resident, the layer carries the terrain
 * result's own sentence for that under "Contours in 3D". A stream that was
 * all resident when it was analysed carries none.
 *
 * The derived-layers list DOM is the scene observable here, as in
 * contourLayerLifetime.spec.ts: the list shows a Contours row only while the
 * contour overlay holds drawn geometry for it.
 */
import { test, expect, type Page } from '@playwright/test';
import { closeScanFromDock, openAnalysePage, openAnalysePanel, suppressOnboardingTour } from './helpers';
import { COPC_FIXTURE, openEptFixture, routeEptFixture } from './streamingFixtures';

const PARTIAL = 'Preliminary: only the streamed-in part of the scan has been analysed so far. Let the full cloud stream in, then re-run for a final assessment.';

const derivedList = (page: Page) => page.locator('.olv-analyse-layer-controls', { hasText: 'Derived layers' });
const contoursIn3d = (page: Page) => page.locator('.olv-analyse-layer-controls', { hasText: 'Contours in 3D' });

async function runTerrain(page: Page): Promise<void> {
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(derivedList(page)).not.toHaveClass(/olv-hidden/, { timeout: 40_000 });
  await openAnalysePage(page, 'contours');
}

test.describe('contours in 3D on a streamed scan', () => {
  test.slow();

  test('a COPC stream gets the contour layer, and loses it when the scan closes', async ({ page }) => {
    await suppressOnboardingTour(page);
    await page.goto('/?test=1');
    await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });

    await runTerrain(page);
    await expect(derivedList(page)).toContainText('Contours');
    const controls = contoursIn3d(page);
    await expect(controls).toBeVisible();
    await expect(controls.getByRole('switch', { name: 'Show contours in the 3D scene' })).toHaveAttribute('aria-checked', 'true');

    await closeScanFromDock(page);
    await expect(page.locator('.olv-empty')).toBeVisible({ timeout: 20_000 });
    const all = page.locator('.olv-analyse-layer-controls');
    for (let i = 0; i < await all.count(); i++) await expect(all.nth(i)).toHaveClass(/olv-hidden/);
  });

  test('a stream that is only partly resident says so under Contours in 3D', async ({ page }) => {
    await suppressOnboardingTour(page);
    const { release } = await routeEptFixture(page, { holdChildren: true });
    await page.goto('/?test=1');
    await openEptFixture(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });

    await runTerrain(page);
    const controls = contoursIn3d(page);
    await expect(controls).toBeVisible();
    await expect(controls.locator('.olv-lt-note:not(.olv-contour3d-held)')).toHaveText(PARTIAL);
    release();
  });
});
