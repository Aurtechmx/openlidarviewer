import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { dropDenseGridUtmLas } from './helpers';

/**
 * The export preview's PDF worker stops after the first page is shown, or
 * while a later page is shown. A page turn then opens the sheet again on a
 * new worker and draws the page turned to. If the new worker stops too, the
 * preview says the page could not be drawn. Either way Export still saves the
 * sheet built, with every page, as read by pdf-lib rather than pdf.js.
 */

interface PreviewWorkerWindow extends Window {
  __previewWorkers?: Worker[];
  /** Workers started from now on stop as soon as they start. */
  __stopNewPreviewWorkers?: boolean;
}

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

/** Keep every preview worker started, and stop new ones when asked. */
async function watchPreviewWorkers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Base = window.Worker;
    window.Worker = class extends Base {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes('pdfPreviewWorker')) return;
        const w = window as PreviewWorkerWindow;
        (w.__previewWorkers ??= []).push(this);
        if (w.__stopNewPreviewWorkers) setTimeout(() => this.dispatchEvent(new Event('error')), 0);
      }
    };
  });
}

/** A digest of the pixels on the preview's canvas, to tell one drawn page from another. */
function fingerprint(canvas: Locator): Promise<string> {
  return canvas.evaluate(async (c: HTMLCanvasElement) => {
    const bytes = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const hash = await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
  });
}

/** Open the profile's Export PDF and wait for its first page. */
async function openPreview(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await profileOnScan(page);
  await page.locator('.olv-mp-profile-pdf', { hasText: 'Export PDF' }).first().click();
  const dialog = page.locator('.olv-pe [role="dialog"]').first();
  const status = dialog.locator('.olv-pdfp-status');
  await expect(status).toHaveText('This is the file Export saves.', { timeout: 30_000 });
  await expect(dialog.locator('.olv-pdfp-page')).toHaveText(/^Page 1 of/);
  const pages = Number(/of (\d+)/.exec((await dialog.locator('.olv-pdfp-page').textContent()) ?? '')?.[1]);
  return { dialog, status, pages };
}

/** Stop the worker the shown page was opened on, as the browser does when it fails. */
function stopWorker(page: Page): Promise<void> {
  return page.evaluate(() => { (window as PreviewWorkerWindow).__previewWorkers!.at(-1)!.dispatchEvent(new Event('error')); });
}

const workerCount = (page: Page): Promise<number> => page.evaluate(() => (window as PreviewWorkerWindow).__previewWorkers?.length ?? 0);

/** Export saves a PDF with as many pages as the preview counted. */
async function exportSavesPdf(page: Page, dialog: Locator, pages: number): Promise<void> {
  const go = dialog.getByRole('button', { name: 'Export PDF' });
  await expect(go).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), go.click()]);
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const bytes = readFileSync((await download.path())!);
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(pages);
}

test('a page turned to after the PDF worker stops is drawn on a new worker, and Export saves the sheet', async ({ page }) => {
  test.setTimeout(120_000);
  await watchPreviewWorkers(page);
  const { dialog, status, pages } = await openPreview(page);
  const before = await workerCount(page);
  await stopWorker(page);
  await dialog.getByRole('button', { name: 'Next page' }).click();
  await expect(dialog.locator('.olv-pdfp-page')).toHaveText(/^Page 2 of/, { timeout: 20_000 });
  await expect(status).toHaveText('This is the file Export saves.', { timeout: 20_000 });
  expect(await workerCount(page)).toBe(before + 1);
  await expect(dialog.locator('.olv-pdfp-message')).toBeHidden();
  await expect(dialog.locator('.olv-modal-error')).toBeHidden();
  await exportSavesPdf(page, dialog, pages);
});

test('a page turned to after the PDF worker stops on page 2 is drawn on a new worker, and Export saves the sheet', async ({ page }) => {
  test.setTimeout(120_000);
  await watchPreviewWorkers(page);
  const { dialog, status, pages } = await openPreview(page);
  const pane = dialog.locator('.olv-pdfp');
  const canvas = dialog.locator('.olv-pdfp-canvas');
  await expect(pane).toHaveAttribute('data-drawn-page', '1');
  // Two equal reads 250 ms apart: no redraw is still landing.
  let one = '';
  await expect.poll(async () => { const was = one; one = await fingerprint(canvas); return one === was; }, { intervals: [250] }).toBe(true);
  await dialog.getByRole('button', { name: 'Next page' }).click();
  await expect(pane).toHaveAttribute('data-drawn-page', '2', { timeout: 20_000 });
  await expect(status).toHaveText('This is the file Export saves.', { timeout: 20_000 });
  const before = await workerCount(page);
  await stopWorker(page);
  await dialog.getByRole('button', { name: 'Previous page' }).click();
  await expect(dialog.locator('.olv-pdfp-page')).toHaveText(/^Page 1 of/, { timeout: 20_000 });
  await expect(pane).toHaveAttribute('data-drawn-page', '1', { timeout: 20_000 });
  await expect(status).toHaveText('This is the file Export saves.', { timeout: 20_000 });
  expect(await workerCount(page)).toBe(before + 1);
  // The new worker draws page 1 as the first one did.
  expect(await fingerprint(canvas)).toBe(one);
  await expect(dialog.locator('.olv-pdfp-message')).toBeHidden();
  await expect(dialog.locator('.olv-modal-error')).toBeHidden();
  await exportSavesPdf(page, dialog, pages);
});

test('when the new PDF worker stops too, the preview says the page could not be drawn, and Export saves the sheet', async ({ page }) => {
  test.setTimeout(120_000);
  await watchPreviewWorkers(page);
  const { dialog, status, pages } = await openPreview(page);
  await page.evaluate(() => { (window as PreviewWorkerWindow).__stopNewPreviewWorkers = true; });
  await stopWorker(page);
  await dialog.getByRole('button', { name: 'Next page' }).click();
  await expect(dialog.locator('.olv-pdfp-message')).toContainText('could not be drawn', { timeout: 20_000 });
  await expect(dialog.locator('.olv-modal-error')).toContainText('Export still saves the sheet');
  await expect(status).not.toHaveText('This is the file Export saves.');
  await exportSavesPdf(page, dialog, pages);
});
