/**
 * The Inspect card reads a point in the coordinate system of the scan the point
 * is on, also when another scan is the active one.
 */
import { test, expect } from '@playwright/test';
import { dropBytes, geomFixtures } from './geomFixtures';
import { showWorkspaceMode, suppressOnboardingTour } from './helpers';

test('the point card is in the coordinate system of the scan the point is on', async ({ page }) => {
  test.setTimeout(90_000);
  await suppressOnboardingTour(page);
  await page.goto('/?test=1');
  const { geomA, geomNoCrs } = await geomFixtures();
  const row = (name: string) => page.locator('.olv-layer', { hasText: name });
  await dropBytes(page, geomA, 'survey.las');
  await expect(row('survey.las')).toBeVisible({ timeout: 30_000 });
  await dropBytes(page, geomNoCrs, 'site.las');
  await expect(row('site.las')).toBeVisible({ timeout: 30_000 });
  // The scan opened last is active and declares no coordinate system. It is
  // hidden, so the click meets the scan in UTM zone 13N under it.
  await showWorkspaceMode(page, 'data');
  await row('site.las').locator('input[type="checkbox"]').first().uncheck();
  await expect(row('site.las').locator('.olv-layer-name')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('.olv-tool', { hasText: 'Inspect' }).click();
  const canvas = page.locator('.olv-canvas');
  const box = (await canvas.boundingBox())!;
  const card = page.locator('.olv-inspect-card');
  const offsets = [0.5, 0.46, 0.54, 0.42, 0.58];
  let attempt = 0;
  await expect.poll(async () => {
    const f = offsets[attempt++ % offsets.length]!;
    await canvas.click({ position: { x: box.width * f, y: box.height * f } });
    return card.isVisible();
  }, { timeout: 40_000 }).toBe(true);
  await expect(card).toContainText('survey.las');
  const value = (name: string) => card.locator('.olv-inspect-row', { hasText: name }).first();
  await expect(value('Easting')).toContainText(/5000\d\d(\.\d+)? m/);
  await expect(value('Northing')).toContainText(/40000\d\d(\.\d+)? m/);
  await expect(value('Latitude')).toContainText('36.1');
});
