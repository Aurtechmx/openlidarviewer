/**
 * A large LAS streamed from its index on disk leaves Withheld points out of a
 * lasso volume and says how many. The index is built by the page's own worker
 * in the browser's private file storage.
 */
import { test, expect } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { suppressOnboardingTour, waitForCameraSettled } from './helpers';
import { hasFileStorage, lasGrid, littleMemory } from './largeLas';

test('a lasso volume on a large LAS streamed from disk counts the Withheld points it leaves out', async ({ page }) => {
  test.setTimeout(240_000);
  await littleMemory(page);
  await suppressOnboardingTour(page);
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  test.skip(!(await hasFileStorage(page)), 'this browser gives the page no private file storage for the stream index');

  // Every tenth point is Withheld.
  await dropBytes(page, await lasGrid(300, undefined, undefined, undefined, (i) => (i % 10 === 3 ? 0b0100 : 0)), 'large.las');
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 120_000 });
  await waitForCameraSettled(page);

  await page.keyboard.press('l');
  await expect(page.locator('svg.olv-lasso-svg')).toBeAttached({ timeout: 10_000 });
  const box = (await page.locator('.olv-canvas').boundingBox())!;
  const at = (k: number): [number, number] => {
    const a = (k / 24) * Math.PI * 2;
    const r = Math.min(box.width, box.height) * 0.2;
    return [box.x + box.width / 2 + r * Math.cos(a), box.y + box.height / 2 + r * Math.sin(a)];
  };
  await page.mouse.move(...at(0));
  await page.mouse.down();
  for (let k = 1; k <= 24; k++) await page.mouse.move(...at(k), { steps: 2 });
  await page.mouse.up();

  const result = page.locator('.olv-lasso-toast');
  await expect(result).toContainText(/[1-9][\d,]* Withheld points excluded/, { timeout: 30_000 });
  await expect(result).not.toContainText('Withheld flags unavailable');
});
