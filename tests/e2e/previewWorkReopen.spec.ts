import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { openToolPage } from './helpers';
import { isBenignPageError } from './pageErrors';
import { noteRow, placeNote, savedNotes } from './placeNote';

/**
 * A note placed on the preview of a large LAS is kept when the open is
 * cancelled, and is back at its survey position once the file is opened again
 * and confirmed. The page is told it has almost no device memory, so a small file
 * takes the route of a large one, and its first index build waits until the
 * open is cancelled, so the preview stays on screen.
 */

const TITLE = 'Placed on the preview';

async function lasBytes(): Promise<Uint8Array> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z',
  };
  const { writeLas } = await import('../../src/convert/writeLas');
  // 57,600 points: a preview needs a file of at least 50,000.
  const side = 240;
  const n = side * side;
  const at = (f: (i: number) => number): Float64Array => Float64Array.from({ length: n }, (_, i) => f(i));
  return writeLas({
    count: n,
    x: at((i) => 500_000 + (i % side) * 0.25),
    y: at((i) => 4_000_000 + Math.floor(i / side) * 0.25),
    z: at((i) => 100 + ((i % side) / side) * 3),
  }, { epsg: 32613, isGeographic: false, linearUnitCode: 9001 });
}

/** Small device memory, and the first index build held until it is cancelled. */
async function routeAsLargeFile(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'deviceMemory', { value: 0.001, configurable: true });
    const Base = window.Worker;
    let first = true;
    window.Worker = class extends Base {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes('localOocIndexerWorker')) return;
        const post = this.postMessage.bind(this) as (message: unknown) => void;
        let held: unknown = null;
        this.postMessage = ((message: { type?: string }) => {
          if (message.type === 'build' && first) {
            first = false;
            held = message;
            return;
          }
          if (held !== null) {
            post(held);
            held = null;
          }
          post(message);
        }) as typeof this.postMessage;
      }
    };
  });
}

test('a note placed on the preview of a large LAS is back after a cancel and a second open', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  await routeAsLargeFile(page);
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  const hasOpfs = await page.evaluate(() => navigator.storage?.getDirectory?.().then(() => true, () => false) ?? false);
  test.skip(!hasOpfs, 'this browser gives the page no private file storage for the stream index');
  const bytes = await lasBytes();

  await dropBytes(page, bytes, 'large.las');
  const progress = page.locator('.olv-toast-text');
  await expect(progress).toContainText('Preview sample, building the full index', { timeout: 60_000 });
  await placeNote(page, TITLE);

  await page.getByRole('button', { name: 'Cancel loading' }).click();
  const message = page.locator('.olv-lasso-toast.olv-visible');
  await expect(message).toContainText('1 annotation placed on the preview of “large.las” is kept', { timeout: 30_000 });
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  const placed = await savedNotes(page);
  expect(placed).toHaveLength(1);

  await dropBytes(page, bytes, 'large.las');
  await expect(page.locator('.olv-confirm-body')).toContainText('It cannot be confirmed that this is the same file', { timeout: 90_000 });
  await page.getByRole('button', { name: 'Reapply', exact: true }).click();
  await openToolPage(page, 'Annotate');
  await expect(noteRow(page, TITLE)).toBeVisible({ timeout: 30_000 });
  await expect(progress).toBeHidden();
  expect(await savedNotes(page)).toEqual(placed);
  expect(errors).toEqual([]);
});
