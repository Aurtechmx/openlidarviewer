import { test, expect } from '@playwright/test';
import { dropTerrainAccessUtmLas, firePaletteAction, showWorkspaceMode } from './helpers';

// The post-load suggestion ("Terrain scan ready…") is made for the task the
// user was on. Moving to another task hides it instead of leaving it over the
// new task's controls until its timer runs out.
test('the scan-ready suggestion hides when the user switches task', async ({ page }) => {
  await page.goto('/?test=1');
  await dropTerrainAccessUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  const suggestion = page.locator('.olv-lasso-toast.olv-visible', { has: page.locator('.olv-lasso-toast-action') });
  await expect(suggestion).toContainText('scan ready', { timeout: 15_000 });
  await showWorkspaceMode(page, 'work');
  await expect(suggestion).toHaveCount(0);
});

test('the scan-ready suggestion waits while a dialog is open', async ({ page }) => {
  await page.goto('/?test=1');
  await dropTerrainAccessUtmLas(page);
  const suggestion = page.locator('.olv-lasso-toast.olv-visible', { hasText: 'scan ready' });
  await expect(suggestion).toBeVisible({ timeout: 30_000 });
  await firePaletteAction(page, 'export ground points', 'Export ground points');
  const dialog = page.locator('.olv-modal');
  await expect(dialog).toBeVisible();
  await expect(suggestion).toBeHidden();
  // Longer than the suggestion's own 8 s: its time does not run while it is hidden.
  await page.waitForTimeout(8_500);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(suggestion).toBeVisible();
});

for (const size of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`a message shown over a dialog stays clear of its fields and buttons at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/?test=1');
    await dropTerrainAccessUtmLas(page);
    await expect(page.locator('.olv-lasso-toast.olv-visible')).toContainText('scan ready', { timeout: 30_000 });
    // One text line and no button: the toast's own message shape.
    await page.evaluate(() => {
      document.querySelectorAll('.olv-lasso-toast-action').forEach((b) => b.remove());
      document.querySelector('.olv-lasso-toast-msg')!.textContent = 'Saved site-measurements.csv.';
    });
    await firePaletteAction(page, 'export ground points', 'Export ground points');
    await expect(page.locator('.olv-modal')).toBeVisible();
    const overlap = await page.evaluate(() => {
      const t = document.querySelector('.olv-lasso-toast')!.getBoundingClientRect();
      return [...document.querySelectorAll('.olv-modal-body, .olv-modal-foot')].filter((e) => {
        const r = e.getBoundingClientRect();
        return t.left < r.right && t.right > r.left && t.top < r.bottom && t.bottom > r.top;
      }).map((e) => e.className);
    });
    expect(overlap).toEqual([]);
  });
}
