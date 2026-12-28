import { test, expect, type Page } from '@playwright/test';
import { dropBytes, geomFixtures } from './geomFixtures';
import { firePaletteAction } from './helpers';

/**
 * Two notices about the tab itself: one on the first download inside another
 * app's browser, and one when the server holds a newer build than the page.
 */

// The page's own requests are answered below, so no service worker stands between.
test.use({ serviceWorkers: 'block' });

const message = (page: Page) => page.locator('.olv-lasso-toast.olv-visible');

async function openSite(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomA, 'site.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
}

async function saveSession(page: Page): Promise<void> {
  const download = page.waitForEvent('download');
  await firePaletteAction(page, 'save session', 'Save session');
  await download;
}

test.describe('inside another app', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Safari/537.36 Instagram 390.0.0.0' });
  test('a download says that the app may not save it', async ({ page }) => {
    test.setTimeout(90_000);
    await openSite(page);
    await saveSession(page);
    await expect(message(page)).toContainText('Session saved', { timeout: 10_000 });
    // The message of the save goes first; the notice follows it.
    await expect(message(page)).toContainText("This page is open inside another app's browser, which may not save downloads.", { timeout: 20_000 });
  });
});

test('a tab left open says that a newer version is there, and reloads only after a question', async ({ page }) => {
  test.setTimeout(90_000);
  await openSite(page);
  await page.route('**/build-identity.json', async (route) => {
    const served = await (await route.fetch()).json();
    await route.fulfill({ json: { ...served, commit: 'f'.repeat(40), builtAt: '2999-01-01T00:00:00.000Z' } });
  });
  // The check runs when the tab comes back to the front.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(message(page)).toContainText('A new version of the app is available.', { timeout: 15_000 });

  const question = page.getByRole('dialog', { name: 'Reload the page?' });
  await message(page).getByRole('button', { name: 'Reload…' }).click();
  await expect(question).toContainText('discards anything not saved');
  await question.getByRole('button', { name: 'Keep working' }).click();
  await expect(question).toHaveCount(0);
  await expect(page.locator('.olv-layer')).toHaveCount(1);
});
