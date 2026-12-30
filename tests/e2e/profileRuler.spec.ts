import { test, expect } from '@playwright/test';
import { dropDenseGridUtmLas, placeProfile } from './helpers';

test('a selected return and the one under the pointer give a distance', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await page.locator('.olv-mp-chart-wrap').first().click();
  await expect(page.locator('.olv-workbench')).toBeVisible({ timeout: 10_000 });
  const plot = page.locator('.olv-workbench-canvas');
  const readout = page.locator('.olv-workbench-readout');
  await expect(plot).toBeVisible();
  await plot.focus();
  await page.keyboard.press('ArrowRight');
  await expect(readout).toContainText(/Station|Chainage/);
  await expect(readout).not.toContainText('From selected');

  // Sweep the plot until the pointer is on another return.
  const box = (await plot.boundingBox())!;
  await expect(async () => {
    for (let k = 1; k < 20; k++) {
      for (const h of [0.3, 0.5, 0.7]) {
        await page.mouse.move(box.x + (box.width * k) / 20, box.y + box.height * h);
        await page.waitForTimeout(30);
        if ((await readout.textContent())?.includes('From selected')) return;
      }
    }
    throw new Error('no second return was under the pointer');
  }).toPass({ timeout: 30_000 });
  await expect(readout).toContainText(/From selected: [\d.]+ m in section · [\d.]+ m in 3D · along [\d.]+ m · across [\d.]+ m · (up|down) [\d.]+ m/);

  await plot.focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('.olv-workbench')).toBeVisible();
  await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2);
  await expect(readout).not.toContainText('From selected');
});
