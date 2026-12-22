import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { firePaletteAction, openToolPage } from './helpers';
import { isBenignPageError } from './pageErrors';
import { noteRow, placeNote } from './placeNote';

/**
 * A review package made from a scan with one finding opens in a fresh page:
 * the panel lists the finding, the included scan is checked and opened from
 * the package, and the finding is back at the survey position it was placed.
 */

const TITLE = 'Pit edge';

/** Each finding of the saved session, as title and survey position. */
async function savedFindings(page: Page): Promise<Array<[string, number[]]>> {
  await openToolPage(page, 'Measure');
  const download = page.waitForEvent('download');
  await page.locator('.olv-mp-action', { hasText: 'Save session' }).click();
  const s = JSON.parse(readFileSync((await (await download).path())!, 'utf8')) as {
    origin: number[];
    annotations: Array<{ title: string; localPosition: { x: number; y: number; z: number } }>;
  };
  return s.annotations.map((a) => [a.title, [a.localPosition.x, a.localPosition.y, a.localPosition.z].map((c, k) => Math.round((c + s.origin[k]!) * 1e3) / 1e3)]);
}

test('a review package opened in a fresh page opens its scan and restores the finding', async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  const watch = (p: Page): void => { p.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); }); };
  watch(page);
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomA, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await placeNote(page, TITLE);
  const placed = await savedFindings(page);
  expect(placed).toHaveLength(1);

  await firePaletteAction(page, 'create review package', 'Create review package');
  const dialog = page.getByRole('dialog', { name: 'Create review package' });
  await expect(dialog.getByRole('checkbox', { name: `Include ${TITLE}` })).toBeChecked({ timeout: 30_000 });
  await dialog.getByRole('checkbox', { name: /^Scan files \(1, / }).check();
  await dialog.getByRole('button', { name: 'Create package' }).click();

  const preview = page.locator('.olv-review-panel');
  await expect(preview).toContainText('Preview of', { timeout: 60_000 });
  await expect(preview).toContainText('Findings (1)');
  const download = page.waitForEvent('download');
  await preview.getByRole('button', { name: /^Download/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.olvreview$/);
  const bytes = new Uint8Array(readFileSync((await file.path())!));

  const context = await browser.newContext({
    baseURL: info.project.use.baseURL,
    storageState: info.project.use.storageState,
    viewport: info.project.use.viewport,
  });
  const fresh = await context.newPage();
  watch(fresh);
  await fresh.goto('/?test=1');
  await expect(fresh.locator('.olv-empty-title')).toBeVisible();
  await dropBytes(fresh, bytes, file.suggestedFilename());
  const review = fresh.locator('.olv-review-panel');
  await expect(review).toContainText('Findings (1)', { timeout: 60_000 });
  await expect(review.locator('.olv-review-finding')).toContainText(TITLE);
  await expect(fresh.locator('.olv-layer')).toHaveCount(0);

  await review.getByRole('button', { name: 'Open included scan' }).click();
  await expect(review.locator('.olv-review-status')).toHaveText('Same file: the SHA-256 matches the package. Opened.', { timeout: 60_000 });
  await expect(fresh.locator('.olv-layer')).toHaveCount(1);
  await openToolPage(fresh, 'Annotate');
  await expect(noteRow(fresh, TITLE)).toBeVisible({ timeout: 30_000 });
  expect(await savedFindings(fresh)).toEqual(placed);
  expect(errors).toEqual([]);
  await context.close();
});
