import { chromium, test, expect, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { firePaletteAction, openToolPage } from './helpers';
import { isBenignPageError } from './pageErrors';
import { noteRow, placeNote, savedNotes } from './placeNote';

/**
 * A review package made from a scan with one finding opens in a fresh page:
 * the panel lists the finding, the included scan is checked and opened from
 * the package, and the finding is back at the survey position it was placed.
 * The same holds on a page served over plain HTTP, where the browser offers no
 * digest of its own.
 */

const TITLE = 'Pit edge';

async function sendAndOpen(page: Page, browser: Browser, options: BrowserContextOptions, url: string): Promise<void> {
  const errors: string[] = [];
  const watch = (p: Page): void => { p.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); }); };
  watch(page);
  await page.goto(url);
  await dropBytes(page, (await geomFixtures()).geomA, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await placeNote(page, TITLE);
  const placed = await savedNotes(page);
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

  const context = await browser.newContext(options);
  const fresh = await context.newPage();
  watch(fresh);
  await fresh.goto(url);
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
  expect(await savedNotes(fresh)).toEqual(placed);
  expect(errors).toEqual([]);
  await context.close();
}

test('a review package opened in a fresh page opens its scan and restores the finding', async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  const { baseURL, storageState, viewport } = info.project.use;
  await sendAndOpen(page, browser, { baseURL, storageState, viewport }, '/?test=1');
});

test('a review package is made, checked and opened on a page served over plain HTTP', async ({ baseURL }, info) => {
  // Only Chromium takes the flag that maps the host name.
  test.skip(info.project.name !== 'deterministic', 'the host mapping is a Chromium flag');
  test.setTimeout(150_000);
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP 10.9.9.9 localhost'] });
  try {
    const options = { storageState: info.project.use.storageState, viewport: { width: 1280, height: 720 } };
    const page = await (await browser.newContext(options)).newPage();
    const url = `http://10.9.9.9:${new URL(baseURL!).port}/?test=1`;
    await page.goto(url);
    expect(await page.evaluate(() => [isSecureContext, typeof crypto.subtle])).toEqual([false, 'undefined']);
    await sendAndOpen(page, browser, options, url);
  } finally {
    await browser.close();
  }
});
