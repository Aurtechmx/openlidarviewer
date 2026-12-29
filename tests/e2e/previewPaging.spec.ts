import { test, expect, type Page, type Locator } from '@playwright/test';
import { pictureOf, SAME_PAGE, strongDifferences } from './canvasPicture';
import { dropDenseGridUtmLas } from './helpers';

/**
 * Turning the pages of a profile sheet's preview: a page turned forward and
 * straight back shows page 1 under "Page 1 of …", however close together the
 * two turns are, and when the page turned to first arrives from the renderer
 * after the page turned back to.
 */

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
 * The picture on the canvas, read twice 250 ms apart: a page redrawn under the same label
 * leaves the status unchanged, so only steady pixels show the redraw is done.
 */
async function steadyPicture(canvas: Locator): Promise<Buffer> {
  let last = await pictureOf(canvas);
  await expect.poll(async () => {
    const now = await pictureOf(canvas);
    const same = now.equals(last);
    last = now;
    return same;
  }, { timeout: 20_000, intervals: [250] }).toBe(true);
  return last;
}

/**
 * Open the profile's Export PDF, turn forward and back with `turn`, then check
 * page 1 is drawn under its label, and that pages 1 and 2 draw differently.
 * `settled` waits for anything else the turn sets going.
 */
async function turnForwardAndBack(
  page: Page,
  turn: (view: Locator) => Promise<void>,
  settled: () => Promise<void> = async () => {},
): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await profileOnScan(page);
  await page.locator('.olv-mp-profile-pdf', { hasText: 'Export PDF' }).first().click();
  const dialog = page.locator('.olv-pe [role="dialog"]').first();
  await expect(dialog.locator('.olv-pdfp-status')).toHaveText('This is the file Export saves.', { timeout: 30_000 });
  const view = dialog.locator('.olv-pdfp-view');
  const label = dialog.locator('.olv-pdfp-page');
  const canvas = dialog.locator('.olv-pdfp-canvas');
  const status = dialog.locator('.olv-pdfp-status');
  const pane = dialog.locator('.olv-pdfp');
  /** Draws the pane has put on screen so far. */
  const draws = async (): Promise<number> => Number(await pane.getAttribute('data-draw-count') ?? 0);
  /** Page `n` is on screen: its label, the page the pane last drew, then the status a finished draw leaves. */
  const drawn = async (n: number): Promise<void> => {
    await expect(label).toHaveText(new RegExp(`^Page ${n} of`));
    await expect(pane).toHaveAttribute('data-drawn-page', String(n), { timeout: 20_000 });
    await expect(status).toHaveText('This is the file Export saves.', { timeout: 20_000 });
  };
  await drawn(1);
  const one = await steadyPicture(canvas);
  const before = await draws();

  await turn(view);
  // The label never leaves page 1, so wait for a draw after the turn instead.
  await expect.poll(draws, { timeout: 20_000 }).toBeGreaterThan(before);
  await settled();
  await drawn(1);
  const turned = await steadyPicture(canvas);
  const turnedLabel = await label.textContent();

  await dialog.getByRole('button', { name: 'Next page' }).click();
  await drawn(2);
  const two = await steadyPicture(canvas);
  await dialog.getByRole('button', { name: 'Previous page' }).click();
  await drawn(1);
  const oneAgain = await steadyPicture(canvas);

  expect(strongDifferences(oneAgain, one)).toBeLessThan(SAME_PAGE);
  expect(strongDifferences(two, one)).toBeGreaterThan(100 * SAME_PAGE);
  expect(turnedLabel).toMatch(/^Page 1 of/);
  expect(strongDifferences(turned, one)).toBeLessThan(SAME_PAGE);
}

test('the line under the page keeps its height when its text arrives, so the page is drawn once', async ({ page }) => {
  test.setTimeout(120_000);
  await profileOnScan(page);
  await page.locator('.olv-mp-profile-pdf', { hasText: 'Export PDF' }).first().click();
  const status = page.locator('.olv-pe [role="dialog"] .olv-pdfp-status').first();
  await expect(status).toHaveText('This is the file Export saves.', { timeout: 30_000 });
  const [filled, empty] = await status.evaluate((e) => {
    const height = (): number => e.getBoundingClientRect().height;
    const text = e.textContent;
    const before = height();
    e.textContent = '';
    const after = height();
    e.textContent = text;
    return [before, after];
  });
  expect(empty).toBe(filled);
});

/** Page Down, then Page Up `delay` ms later, on the preview. */
function pageDownThenUp(delay: number): (view: Locator) => Promise<void> {
  return (view) => view.evaluate(async (e, ms) => {
    e.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, ms));
    e.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true }));
  }, delay);
}

test('Page Down then Page Up in one go shows page 1 under its label', async ({ page }) => {
  test.setTimeout(120_000);
  await turnForwardAndBack(page, (view) => view.evaluate((e) => {
    for (const key of ['PageDown', 'PageUp']) e.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }));
});

for (const delay of [0, 5, 16, 50]) {
  test(`Page Down then Page Up ${delay} ms apart shows page 1 under its label`, async ({ page }) => {
    test.setTimeout(120_000);
    await turnForwardAndBack(page, pageDownThenUp(delay));
  });
}

test('page 1 stays under its label when page 2 arrives from the renderer after it', async ({ page }) => {
  test.setTimeout(120_000);
  // Hold the renderer's reply with page 2 for 220 ms, so it arrives after page 1.
  await page.addInitScript(() => {
    const Base = window.Worker;
    window.Worker = class extends Base {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes('pdfPreviewWorker')) return;
        const held = new Set<number>();
        const replayed = new WeakSet<Event>();
        const post = this.postMessage.bind(this) as (message: unknown, ...rest: unknown[]) => void;
        this.postMessage = ((message: { action?: string; data?: { pageIndex?: number }; callbackId?: number }, ...rest: unknown[]) => {
          if (message?.action === 'GetPage' && message.data?.pageIndex === 1 && message.callbackId !== undefined) held.add(message.callbackId);
          post(message, ...rest);
        }) as typeof this.postMessage;
        this.addEventListener('message', (event) => {
          if (replayed.has(event) || !held.delete((event.data as { callbackId?: number } | null)?.callbackId ?? -1)) return;
          event.stopImmediatePropagation();
          const w = window as unknown as { __heldPageReplies?: number; __replayedPageReplies?: number };
          w.__heldPageReplies = (w.__heldPageReplies ?? 0) + 1;
          const copy = new MessageEvent('message', { data: event.data });
          replayed.add(copy);
          setTimeout(() => {
            this.dispatchEvent(copy);
            w.__replayedPageReplies = (w.__replayedPageReplies ?? 0) + 1;
          }, 220);
        }, true);
      }
    };
  });
  // The held page 2 has reached the pane before page 1 is checked.
  await turnForwardAndBack(page, pageDownThenUp(80), () => expect.poll(
    () => page.evaluate(() => (window as unknown as { __replayedPageReplies?: number }).__replayedPageReplies ?? 0),
    { timeout: 20_000 },
  ).toBeGreaterThan(0));
});
