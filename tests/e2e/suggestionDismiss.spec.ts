import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { bringPhoneToastForward, dropTerrainAccessUtmLas, firePaletteAction, showWorkspaceMode } from './helpers';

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
  test.setTimeout(90_000);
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

test('the scan-ready suggestion waits while the keyboard shortcuts sheet is open', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/?test=1');
  await dropTerrainAccessUtmLas(page);
  const suggestion = page.locator('.olv-lasso-toast.olv-visible', { hasText: 'scan ready' });
  await expect(suggestion).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('?');
  const sheet = page.locator('.olv-shortcuts-card');
  await expect(sheet).toBeVisible();
  await expect(suggestion).toBeHidden();
  await page.waitForTimeout(8_500);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(suggestion).toBeVisible();
});

const LONG_MESSAGE = 'Saved the view on screen, not a placed map image: the scan has no projected or geographic coordinate system.';
for (const { width, height, text, fits } of [
  { width: 1280, height: 1000, text: 'Saved site-measurements.csv.', fits: true },
  { width: 390, height: 844, text: 'Saved site-measurements.csv.', fits: true },
  { width: 390, height: 844, text: LONG_MESSAGE, fits: false },
]) {
  test(`a message of ${text.length} characters leaves the whole dialog clear at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/?test=1');
    await dropTerrainAccessUtmLas(page);
    await expect(page.locator('.olv-lasso-toast.olv-visible')).toContainText('scan ready', { timeout: 30_000 });
    if (width < 768) await bringPhoneToastForward(page);
    // A message of the app with no button, given the text under test.
    await page.keyboard.press('T');
    const toast = page.locator('.olv-lasso-toast.olv-visible');
    await expect(toast).toContainText('Camera ·');
    await expect(toast).toBeVisible();
    await page.evaluate((message) => { document.querySelector('.olv-lasso-toast-msg')!.textContent = message; }, text);
    // Up before the dialog, not raised with it.
    await page.waitForTimeout(700);
    await firePaletteAction(page, 'export ground points', 'Export ground points');
    const dialog = page.locator('.olv-modal');
    await expect(dialog).toBeVisible();
    if (fits) await expect(toast).toBeVisible();
    else await expect(toast).toBeHidden();
    const covered = await page.evaluate(() => {
      const el = document.querySelector('.olv-lasso-toast')!;
      if (getComputedStyle(el).visibility === 'hidden') return [];
      const t = el.getBoundingClientRect();
      return ['.olv-modal', '.olv-modal-title', '.olv-modal-x'].filter((s) => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        return t.left < r.right && t.right > r.left && t.top < r.bottom && t.bottom > r.top;
      });
    });
    expect(covered).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(toast).toBeVisible();
  });
}

/** What is drawn at the middle of the toast, counting the toast itself, which lets clicks through. */
const frontmostOverToast = (page: Page): Promise<string> => page.evaluate(() => {
  const toast = document.querySelector<HTMLElement>('.olv-lasso-toast')!;
  toast.style.setProperty('pointer-events', 'auto', 'important');
  const r = toast.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  toast.style.removeProperty('pointer-events');
  return hit !== null && toast.contains(hit) ? 'message' : hit?.className ?? 'nothing';
});

for (const { width, height } of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`a message raised over or with a dialog is in front of it at ${width}x${height}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    await page.goto('/?test=1');
    await dropTerrainAccessUtmLas(page);
    const toast = page.locator('.olv-lasso-toast.olv-visible');
    await expect(toast).toContainText('scan ready', { timeout: 30_000 });
    if (width < 768) await bringPhoneToastForward(page);

    // Over: the dialog is open when a damaged image is dropped and refused.
    await firePaletteAction(page, 'export ground points', 'Export ground points');
    const dialog = page.locator('.olv-modal');
    await expect(dialog).toBeVisible();
    await expect(toast).toBeHidden();
    await dropBytes(page, new Uint8Array([0x49, 0x49, 42, 0, 0xff, 0xff, 0xff, 0x7f]), 'damaged.tif');
    await expect(toast).toContainText('damaged.tif');
    await expect(toast).toBeVisible();
    expect(await frontmostOverToast(page)).toBe('message');
    await dialog.locator('.olv-modal-x').click();
    await expect(dialog).toHaveCount(0);

    // With: the message and the shortcuts sheet come from two keys in one step.
    await page.evaluate(() => {
      for (const key of ['t', '?']) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    const sheet = page.locator('.olv-shortcuts-card');
    await expect(sheet).toBeVisible();
    await expect(toast).toContainText('Camera ·');
    // Past the first checks of the open dialog, which decide whether it stays.
    await page.waitForTimeout(700);
    await expect(toast).toBeVisible();
    expect(await frontmostOverToast(page)).toBe('message');
    await sheet.locator('.olv-shortcuts-close').click();
    await expect(sheet).toBeHidden();
  });
}
