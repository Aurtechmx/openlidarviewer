import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { dropBytes, geomFixtures } from './geomFixtures';
import { firePaletteAction } from './helpers';
import { isBenignPageError } from './pageErrors';
import { noteRow, placeNote } from './placeNote';

/**
 * Photos and PDFs attached to a note: added on its card, kept with it, opened
 * from it, and carried by a review package to the person who opens that.
 */

const TITLE = 'Cracked culvert';
/** A 2 x 2 pixel PNG. */
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR42mM4YaOhYXOCAUIBACDeBLFxFdO9AAAAAElFTkSuQmCC', 'base64');

async function plan(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 100]).drawText('Culvert 12', { x: 20, y: 50 });
  return Buffer.from(await pdf.save());
}

/** The photo's dialog shows the whole picture; close it. */
async function sawPhoto(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'culvert.png' });
  await expect.poll(() => dialog.locator('img').evaluate((i) => [(i as HTMLImageElement).naturalWidth, (i as HTMLImageElement).naturalHeight])).toEqual([2, 2]);
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
}

/** The PDF opens in a tab of its own. */
async function sawPlan(page: Page, link: Locator): Promise<void> {
  const [tab] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await tab.close();
}

test('a photo and a PDF stay with their note and travel in a review package', async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  const watch = (p: Page): void => { p.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); }); };
  watch(page);
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomA, 'site.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await placeNote(page, TITLE);

  const card = page.locator('.olv-anno-editor');
  const names = card.locator('.olv-anno-attach-name');
  await noteRow(page, TITLE).getByRole('button', { name: 'Edit' }).click();
  await card.locator('.olv-anno-attach input[type=file]').setInputFiles([
    { name: 'culvert.png', mimeType: 'image/png', buffer: PHOTO },
    { name: 'plan.pdf', mimeType: 'application/pdf', buffer: await plan() },
    { name: 'readings.txt', mimeType: 'text/plain', buffer: Buffer.from('1 2 3') },
  ]);
  await expect(names).toHaveText(['culvert.png', 'plan.pdf']);
  await expect(card.locator('.olv-anno-attach-note')).toHaveText('readings.txt is not a PNG, JPEG, WebP or PDF file.');
  await card.locator('.olv-anno-editor-save').click();
  await expect(card).toBeHidden();

  await noteRow(page, TITLE).getByRole('button', { name: 'Edit' }).click();
  await expect(names).toHaveText(['culvert.png', 'plan.pdf']);
  await names.first().click();
  await sawPhoto(page);
  await sawPlan(page, names.last());
  await card.locator('.olv-anno-editor-save').click();
  await expect(card).toBeHidden();

  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  await expect(make.getByRole('checkbox', { name: `Include ${TITLE}` })).toBeChecked({ timeout: 30_000 });
  await make.getByRole('button', { name: 'Create package' }).click();
  const preview = page.locator('.olv-review-panel');
  await expect(preview).toContainText('Preview of', { timeout: 60_000 });
  const [file] = await Promise.all([page.waitForEvent('download'), preview.getByRole('button', { name: /^Download/ }).click()]);

  const { baseURL, storageState, viewport } = info.project.use;
  const context = await browser.newContext({ baseURL, storageState, viewport });
  const other = await context.newPage();
  watch(other);
  await other.goto('/?test=1');
  await expect(other.locator('.olv-empty-title')).toBeVisible();
  await dropBytes(other, new Uint8Array(readFileSync((await file.path())!)), file.suggestedFilename());
  const files = other.locator('.olv-review-finding', { hasText: TITLE }).locator('.olv-review-attachments').getByRole('button');
  await expect(files).toHaveText(['culvert.png', 'plan.pdf'], { timeout: 60_000 });
  await files.first().click();
  await sawPhoto(other);
  await sawPlan(other, files.last());
  expect(errors).toEqual([]);
  await context.close();
});
