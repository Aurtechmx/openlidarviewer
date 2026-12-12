import { test, expect, type Page } from '@playwright/test';
import { closeScanFromDock, dropDenseGridPly, firePaletteAction } from './helpers';
import { EPT_FIXTURE_URL, routeEptFixture } from './streamingFixtures';

/**
 * Open from URL and Open public dataset in the command palette.
 *
 * Both controls live on the start screen, which is gone once a scan is open.
 * The palette actions show the same nodes in a dialog, so a typed URL meets the
 * same checks (https only, 2048 characters, no private or loopback host) and
 * the same open path, and closing the dialog puts each node back on the start
 * screen.
 */

async function openDenseGrid(page: Page, url = '/?test=1'): Promise<void> {
  await page.goto(url);
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
}

/** Every request the page sends to `host`. */
function requestsTo(page: Page, host: string): string[] {
  const seen: string[] = [];
  page.on('request', (r) => { if (new URL(r.url()).hostname === host) seen.push(r.url()); });
  return seen;
}

const dialog = (page: Page) => page.locator('.olv-modal');

test.describe('open from URL in the palette', () => {
  test('refuses a private host and an over-long URL in the dialog, and fetches nothing', async ({ page }) => {
    await openDenseGrid(page);
    const privateHits = requestsTo(page, '192.168.1.10');
    const longHits = requestsTo(page, 'example.com');

    await firePaletteAction(page, 'Open from URL', 'Open from URL…');
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).locator('.olv-modal-title')).toHaveText('Open from URL');
    const input = dialog(page).locator('.olv-url-input');
    await expect(input).toBeFocused();

    await input.fill('https://192.168.1.10/scan.copc.laz');
    await dialog(page).locator('.olv-url-btn').click();
    await expect(dialog(page).locator('.olv-url-message')).toContainText('private network address');

    const long = `https://example.com/${'a'.repeat(2049 - 'https://example.com/'.length - '.copc.laz'.length)}.copc.laz`;
    expect(long).toHaveLength(2049);
    await input.fill(long);
    await dialog(page).locator('.olv-url-btn').click();
    await expect(dialog(page).locator('.olv-url-message')).toContainText('longer than 2048 characters');

    await page.waitForTimeout(500);
    expect(privateHits).toEqual([]);
    expect(longHits).toEqual([]);
  });

  test('opens a routed EPT dataset over the open scan and the dialog closes', async ({ page }) => {
    await routeEptFixture(page);
    await openDenseGrid(page);
    await firePaletteAction(page, 'Open from URL', 'Open from URL…');
    await dialog(page).locator('.olv-url-input').fill(EPT_FIXTURE_URL);
    await dialog(page).locator('.olv-url-btn').click();
    await expect(dialog(page)).toHaveCount(0, { timeout: 40_000 });
    await expect(page.locator('.olv-toast')).not.toContainText('refused');
    await expect(page.locator('.olv-empty')).toBeHidden();
  });

  test('Escape puts the field back, and Close scan shows it on the start screen', async ({ page }) => {
    await openDenseGrid(page);
    await firePaletteAction(page, 'Open from URL', 'Open from URL…');
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await closeScanFromDock(page);
    await expect(page.locator('.olv-empty')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.olv-empty .olv-empty-url .olv-url-input')).toBeVisible();
    await expect(page.locator('.olv-empty .olv-explore-card .olv-catalog')).toHaveCount(1);
  });
});

test.describe('open public dataset in the palette', () => {
  test('lists the curated datasets in a dialog and puts the picker back', async ({ page }) => {
    await openDenseGrid(page);
    await firePaletteAction(page, 'Open public dataset', 'Open public dataset…');
    await expect(dialog(page).locator('.olv-modal-title')).toHaveText('Open public dataset');
    const select = dialog(page).locator('.olv-catalog-select');
    await expect(select).toBeFocused();
    expect(await select.locator('option').count()).toBeGreaterThan(1);
    await dialog(page).locator('.olv-modal-x').click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('.olv-explore-card .olv-catalog')).toHaveCount(1);
  });

  test('with ?notelemetry=1 the dialog says the lookup is off', async ({ page }) => {
    await openDenseGrid(page, '/?test=1&notelemetry=1');
    await firePaletteAction(page, 'Open public dataset', 'Open public dataset…');
    await expect(dialog(page).locator('.olv-catalog-suppressed')).toContainText('Public-LiDAR lookup is disabled');
  });

  test('with the start screen up, the action focuses the picker there', async ({ page }) => {
    await page.goto('/?test=1');
    await firePaletteAction(page, 'Open public dataset', 'Open public dataset…');
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('.olv-empty .olv-catalog-select')).toBeFocused();
  });
});
