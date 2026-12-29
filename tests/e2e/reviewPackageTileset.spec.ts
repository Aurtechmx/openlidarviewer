import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { boxTileset, TILESET_ORIGIN, type TilesetScene } from '../fixtures/tileset3d';
import { dropBytes } from './geomFixtures';
import { firePaletteAction, openToolPage, suppressOnboardingTour } from './helpers';
import { isBenignPageError } from './pageErrors';
import { noteRow, placeNote, savedNotes } from './placeNote';

/**
 * A 3D Tiles tileset has no file hash and states no point total. A review
 * package made on one names its address and says that nothing in it can confirm
 * the data. The recipient opens the address, confirms the restore, and gets the
 * finding, its saved view and its attached file.
 */

const TITLE = 'Cracked kerb';
/** One white pixel. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');

async function serve(page: Page, scene: TilesetScene): Promise<void> {
  await page.route(`**://${new URL(TILESET_ORIGIN).host}/**`, async (route) => {
    const file = scene.files.get(route.request().url());
    if (!file) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, contentType: file.contentType, headers: { 'access-control-allow-origin': '*' }, body: Buffer.from(file.body) });
  });
}

async function openAddress(page: Page, url: string): Promise<void> {
  await page.locator('.olv-url-input').fill(url);
  await page.locator('.olv-url-btn').click();
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 60_000 });
  await expect(page.locator('.olv-ws-tab[data-mode="output"], .olv-msheet-tab[data-tab="output"]').filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
}

test('a package made on a tileset names its address, and its findings are restored on the tileset opened from it', async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  const watch = (p: Page): void => { p.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); }); };
  const scene = boxTileset();
  watch(page);
  await serve(page, scene);
  await suppressOnboardingTour(page);
  await page.goto('/?test=1');
  await openAddress(page, scene.entryUrl);
  await placeNote(page, TITLE);
  await noteRow(page, TITLE).getByRole('button', { name: /edit/i }).first().click();
  const editor = page.locator('.olv-anno-editor');
  await expect(editor).toBeVisible();
  await editor.locator('input[type="file"]').setInputFiles({ name: 'kerb.png', mimeType: 'image/png', buffer: PNG });
  await expect(editor.locator('.olv-anno-attach-name')).toHaveText(['kerb.png']);
  await editor.locator('.olv-anno-editor-save').click();
  await expect(editor).toBeHidden();
  const placed = await savedNotes(page);

  await firePaletteAction(page, 'create review package', 'Create review package');
  const dialog = page.getByRole('dialog', { name: 'Create review package' });
  await expect(dialog.getByRole('checkbox', { name: `Include ${TITLE}` })).toBeChecked({ timeout: 30_000 });
  await expect(dialog).toContainText(`The recipient opens it from ${scene.entryUrl}. Nothing in the package can confirm that it is the same data.`);
  await dialog.getByRole('button', { name: 'Create package' }).click();
  const preview = page.locator('.olv-review-panel');
  await expect(preview).toContainText('Preview of', { timeout: 60_000 });
  const download = page.waitForEvent('download');
  await preview.getByRole('button', { name: /^Download/ }).click();
  const file = await download;
  const bytes = new Uint8Array(readFileSync((await file.path())!));

  const { baseURL, storageState, viewport } = info.project.use;
  const context = await browser.newContext({ baseURL, storageState, viewport });
  const fresh = await context.newPage();
  watch(fresh);
  await serve(fresh, scene);
  await suppressOnboardingTour(fresh);
  await fresh.goto('/?test=1');
  await expect(fresh.locator('.olv-empty-title')).toBeVisible();
  await dropBytes(fresh, bytes, file.suggestedFilename());
  const review = fresh.locator('.olv-review-panel');
  await expect(review).toContainText('Findings (1)', { timeout: 60_000 });
  await expect(review.locator('.olv-review-status')).toHaveText('Not included. Open it from its address.');
  await expect(review).toContainText(`Remote scan at ${scene.entryUrl}.`);
  await openAddress(fresh, scene.entryUrl);

  await review.getByRole('button', { name: 'Restore findings' }).click();
  await fresh.getByRole('button', { name: 'Apply anyway' }).click({ timeout: 30_000 });
  await openToolPage(fresh, 'Annotate');
  await expect(noteRow(fresh, TITLE)).toBeVisible({ timeout: 30_000 });
  await expect(review.getByRole('button', { name: 'Restore findings again' })).toBeEnabled();
  await expect(review).not.toContainText('The findings were not restored');
  await expect(review.getByRole('button', { name: 'Open saved view' })).toBeEnabled();
  expect(await savedNotes(fresh)).toEqual(placed);
  // The attached file came with the finding: one whose bytes are missing is marked "(not held)".
  await noteRow(fresh, TITLE).getByRole('button', { name: /edit/i }).first().click();
  await expect(fresh.locator('.olv-anno-editor .olv-anno-attach-name')).toHaveText(['kerb.png']);
  await context.close();
  expect(errors).toEqual([]);
});
