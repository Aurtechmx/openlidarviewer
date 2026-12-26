import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { pdfText } from './pdfText';
import { dropDenseGridUtmLas } from './helpers';

/**
 * The export preview: a profile's Export PDF shows the page it saves, drawn
 * from the PDF itself, holds Export while a change is not yet shown, says what
 * a sheet shortened to fit, and saves that file. On a phone the settings and
 * the page are two tabs over one form, and the line beside Export says when
 * it waits for the page. A renderer that cannot start leaves Export saving the
 * sheet built, with the reason beside it.
 */

const LONG = 'North embankment stability review for the eastern access road between the culvert outfalls and the quarry gate haul road crossing, survey of record';

async function profileOnScan(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(500);
  await page.locator('.olv-tool', { hasText: 'Measure' }).first().click();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: { setMeasureKind(k: string): void; placeMeasurementPoint(p: { x: number; y: number; z: number }): void; finishMeasurement?(): void } }).__OLV_TEST_API__;
    api.setMeasureKind('profile');
    api.placeMeasurementPoint({ x: -4, y: 0, z: 0 });
    api.placeMeasurementPoint({ x: 4, y: 0, z: 0 });
    api.finishMeasurement?.();
  });
  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 10_000 });
}

/**
 * Dark pixels drawn on the preview's canvas: a blank or never drawn page has
 * none. The canvas is found and read in one step, because each finished draw
 * swaps in the other canvas and empties the one it replaces.
 */
function ink(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('.olv-pdfp-canvas');
    if (!c) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    // Opaque only: a canvas nothing was drawn on is transparent black.
    for (let i = 0; i < d.length; i += 16) if (d[i + 3]! > 200 && d[i]! < 160 && d[i + 1]! < 160 && d[i + 2]! < 160) n++;
    return n;
  });
}

test('a profile export shows the page it saves, holds Export while it updates, and says what it shortened', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await profileOnScan(page);
  await page.locator('.olv-mp-profile-pdf', { hasText: 'Export PDF' }).first().click();
  const dialog = page.locator('.olv-pe [role="dialog"]').first();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  const go = dialog.getByRole('button', { name: 'Export PDF' });
  const shown = dialog.locator('.olv-pdfp-status', { hasText: 'This is the file Export saves.' });

  // The page beside the settings, drawn from the PDF.
  await expect(shown).toBeVisible({ timeout: 30_000 });
  await expect(dialog.locator('.olv-sp-settings')).toBeVisible();
  await expect(dialog.locator('.olv-pdfp-page')).toHaveText(/^Page 1 of \d+$/);
  expect(await ink(page)).toBeGreaterThan(100);
  await expect(go).toBeEnabled();

  // A resize draws the page again; the last page stays on screen meanwhile.
  await page.setViewportSize({ width: 1280, height: 820 });
  expect(await ink(page)).toBeGreaterThan(100);
  await expect(shown).toBeVisible();

  // A change holds Export until its page is on screen, and the cut title is named.
  await dialog.getByLabel('Title', { exact: true }).fill(LONG);
  await expect(go).toBeDisabled();
  await expect(dialog.locator('.olv-sp-notes')).toContainText('Title is shortened to fit: “North embankment', { timeout: 30_000 });
  await expect(shown).toBeVisible({ timeout: 30_000 });
  await expect(go).toBeEnabled();

  // Zoom and pages.
  const zoom = await dialog.locator('.olv-pdfp-zoom').innerText();
  await dialog.getByRole('button', { name: 'Zoom in' }).click();
  await expect(dialog.locator('.olv-pdfp-zoom')).not.toHaveText(zoom);
  await dialog.getByRole('button', { name: 'Next page' }).click();
  await expect(dialog.locator('.olv-pdfp-page')).toHaveText(/^Page 2 of \d+$/);
  await dialog.getByRole('button', { name: 'Fit the page to the pane' }).click();

  // Export saves that sheet, with the title as the preview showed it.
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), go.click()]);
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const text = await pdfText(readFileSync((await download.path())!));
  expect(text).toContain('North embankment stability review');
  expect(text).toContain('...');
});

test('on a phone the settings and the page are two tabs over one form', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await profileOnScan(page);
  // A phone exports a profile from its row in the Results list.
  const shelf = page.locator('.olv-results-shelf');
  await page.locator('.olv-mobile-sheet [role="tab"]', { hasText: /Layers|Data/ }).first().click();
  await expect(shelf).toBeVisible();
  await shelf.locator('.olv-results-toggle').click();
  const exp = shelf.locator('.olv-results-row').filter({ hasText: 'Profile 1' }).locator('.olv-results-export');
  await exp.scrollIntoViewIfNeeded();
  await exp.click();
  const dialog = page.locator('.olv-pe [role="dialog"]').first();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  const settingsTab = dialog.getByRole('tab', { name: 'Settings' });
  const previewTab = dialog.getByRole('tab', { name: 'Preview' });
  await expect(settingsTab).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.locator('.olv-sp-preview')).toBeHidden();
  const title = dialog.getByLabel('Title', { exact: true });
  const shown = dialog.locator('.olv-pdfp-status', { hasText: 'This is the file Export saves.' });

  // The first page is made while Settings is in front; Preview then draws it at
  // the pane's size, and the zoom readout is the one Fit gives.
  await expect(dialog.getByRole('button', { name: 'Export PDF' })).toBeEnabled({ timeout: 30_000 });
  await previewTab.click();
  await expect(shown).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => ink(page), { timeout: 10_000 }).toBeGreaterThan(100);
  const zoom = dialog.locator('.olv-pdfp-zoom');
  const fitted = await zoom.innerText();
  expect(fitted).not.toBe('4%');
  await dialog.getByRole('button', { name: 'Zoom in' }).click();
  await expect(zoom).not.toHaveText(fitted);
  await dialog.getByRole('button', { name: 'Fit the page to the pane' }).click();
  await expect(zoom).toHaveText(fitted);

  // With Settings in front, the line beside Export says why it is greyed out.
  await settingsTab.click();
  const go = dialog.getByRole('button', { name: 'Export PDF' });
  const pending = dialog.locator('.olv-sp-pending');
  await title.fill('Phone title');
  await expect(go).toBeDisabled();
  await expect(pending).toHaveText('Updating the page…');
  await expect(go).toBeEnabled({ timeout: 30_000 });
  await expect(pending).toHaveText('');
  await previewTab.click();
  await expect(dialog.locator('.olv-sp-settings')).toBeHidden();
  await expect(shown).toBeVisible({ timeout: 30_000 });
  expect(await ink(page)).toBeGreaterThan(100);
  await settingsTab.click();
  await expect(title).toHaveValue('Phone title');
});

test('when the preview cannot start its renderer, Export saves the sheet built and says so beside it', async ({ page, context }) => {
  test.setTimeout(150_000);
  const workerScript = /pdfPreviewWorker[^/]*\.(?:js|ts)(?:\?.*)?$/;
  let blocked = 0;
  await context.route(workerScript, (route) => { blocked++; return route.abort('failed'); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await profileOnScan(page);
  await page.locator('.olv-mp-profile-pdf', { hasText: 'Export PDF' }).first().click();
  const dialog = page.locator('.olv-pe [role="dialog"]').first();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  const go = dialog.getByRole('button', { name: 'Export PDF' });
  await expect(go).toBeEnabled({ timeout: 30_000 });
  expect(blocked).toBeGreaterThan(0);
  await expect(dialog.locator('.olv-pdfp-message')).toContainText('Export still saves the sheet');
  await expect(dialog.locator('.olv-modal-error')).toContainText('Export still saves the sheet');
  // The reason beside Export wins over the note while a change is made.
  await dialog.getByLabel('Title', { exact: true }).fill('No renderer');
  await expect(dialog.locator('.olv-sp-pending')).toHaveText('');
  await expect(go).toBeEnabled({ timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), go.click()]);
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  expect(readFileSync((await download.path())!).subarray(0, 5).toString('latin1')).toBe('%PDF-');

  // With the renderer reachable again, the next dialog draws its page.
  await context.unroute(workerScript);
  await page.locator('.olv-mp-profile-pdf', { hasText: 'Export PDF' }).first().click();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog.locator('.olv-pdfp-status', { hasText: 'This is the file Export saves.' })).toBeVisible({ timeout: 30_000 });
  expect(await ink(page)).toBeGreaterThan(100);
  await expect(dialog.locator('.olv-modal-error')).toBeHidden();
});
