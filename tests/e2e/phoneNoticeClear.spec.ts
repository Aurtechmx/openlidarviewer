/**
 * phoneNoticeClear.spec.ts: on a short phone screen a notice leaves the header
 * and the close control of an open drawer clear.
 *
 * Two drawers rise from the bottom of a phone: the workspace sheet, with its
 * tabs and handle at the top, and the review package panel, with its title at
 * the top and Close at the foot. Three notices can show over them: the one-line
 * toast, the progress toast and the recovery notice. Each check reads the
 * painted boxes once the layout has settled.
 */
import { test, expect, type Page } from '@playwright/test';
import { bringPhoneToastForward, dropDenseGridPly } from './helpers';
import { dropBytes } from './geomFixtures';
import { serializeSession } from '../../src/io/session';
import { assembleReviewPackage } from '../../src/review/assemblePackage';
import { buildReviewPackage } from '../../src/review/buildPackage';

const PORTRAIT = [[390, 560], [360, 480]] as const;
const LANDSCAPE = [[640, 360], [667, 375], [700, 600], [780, 360], [844, 390], [932, 430]] as const;

const TOAST = '.olv-lasso-toast.olv-visible';
const PROGRESS = '.olv-toast:not(.olv-recovery-notice)';
const NOTICE = '.olv-recovery-notice';
const SHEET_HEAD = ['.olv-msheet-head', '.olv-msheet-handle'];
const REVIEW = ['.olv-review-panel'];

/** The pixels of `notice` that lie over each target, and past each screen edge; empty when it is clear and on screen. */
async function covered(page: Page, notice: string, targets: readonly string[]): Promise<string[]> {
  return page.evaluate(([sel, list]) => {
    const el = document.querySelector(sel as string);
    const n = el?.getBoundingClientRect();
    if (!el || !n || n.width < 1 || n.height < 1 || getComputedStyle(el).visibility === 'hidden') return [`${sel as string} is not shown`];
    const out: string[] = [];
    for (const t of list as string[]) {
      const r = document.querySelector(t)?.getBoundingClientRect();
      if (!r || r.width < 1 || r.height < 1) { out.push(`${t} is not shown`); continue; }
      const x = Math.min(n.right, r.right) - Math.max(n.left, r.left);
      const y = Math.min(n.bottom, r.bottom) - Math.max(n.top, r.top);
      if (x > 0 && y > 0) out.push(`${t} covered by ${Math.round(x)} x ${Math.round(y)} px`);
    }
    if (n.top < 0 || n.left < 0 || n.bottom > innerHeight || n.right > innerWidth) out.push(`off screen: ${Math.round(n.left)},${Math.round(n.top)} to ${Math.round(n.right)},${Math.round(n.bottom)}`);
    return out;
  }, [notice, targets] as const);
}

/** Whether the one-line toast is drawn over a part of the progress toast. */
const oneLineOverProgress = (page: Page): Promise<boolean> =>
  page.evaluate(([one, progress]) => {
    const a = document.querySelector(one);
    const b = document.querySelector(progress);
    if (!a || !b || getComputedStyle(a).visibility === 'hidden') return false;
    const r = a.getBoundingClientRect();
    const q = b.getBoundingClientRect();
    return Math.min(r.right, q.right) > Math.max(r.left, q.left) && Math.min(r.bottom, q.bottom) > Math.max(r.top, q.top);
  }, [TOAST, PROGRESS] as const);

/** Whether the point at the middle of `sel` belongs to it, so a tap reaches it. */
const reachable = (page: Page, sel: string): Promise<boolean> =>
  page.evaluate((s) => {
    const e = document.querySelector(s)!;
    const r = e.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && e.contains(hit);
  }, sel);

async function openHalfSheet(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await bringPhoneToastForward(page);
  const sheet = page.locator('.olv-mobile-sheet');
  if (await sheet.evaluate((e) => e.classList.contains('is-collapsed'))) await page.locator('.olv-msheet-tab').first().click();
  await expect(sheet).toHaveClass(/olv-msheet--half/);
}

async function openFullSheet(page: Page): Promise<void> {
  await openHalfSheet(page);
  await raiseSheet(page);
  await expect(page.locator('.olv-mobile-sheet')).toHaveClass(/olv-msheet--full/);
}

/**
 * Drag the sheet head to the top of the screen. With touch emulation on,
 * Playwright's Firefox sends mouse events with no pointer events, so there the
 * head gets the pointer events of a finger. The browser refuses to capture a
 * pointer it did not create, so the capture calls do nothing for that drag.
 */
async function raiseSheet(page: Page): Promise<void> {
  const head = page.locator('.olv-msheet-head');
  if (page.context().browser()?.browserType().name() === 'firefox') {
    await head.evaluate((e) => {
      e.setPointerCapture = () => {};
      e.releasePointerCapture = () => {};
      const r = e.getBoundingClientRect();
      const from = r.top + 5;
      const send = (type: string, clientY: number): void => {
        e.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, button: type === 'pointermove' ? -1 : 0, clientX: r.left + r.width / 2, clientY }));
      };
      send('pointerdown', from);
      for (let i = 1; i <= 8; i++) send('pointermove', from + ((40 - from) * i) / 8);
      send('pointerup', 40);
    });
    return;
  }
  const box = (await head.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, 40, { steps: 8 });
  await page.waitForTimeout(150);
  await page.mouse.up();
}

/**
 * Show the progress toast with `text`, as an open in progress or, with `failed`,
 * a refused file would. An open in progress has every line: the file name with
 * its facts, the row of stages, the text with Cancel, and the bar.
 */
const showProgress = (page: Page, text: string, failed = false): Promise<void> =>
  page.evaluate(([t, bad]) => {
    const el = document.querySelector<HTMLElement>('.olv-toast:not(.olv-recovery-notice)')!;
    const show = (sel: string, on: boolean): void => { for (const b of el.querySelectorAll(sel)) b.classList.toggle('olv-hidden', !on); };
    el.classList.remove('olv-hidden', 'is-finishing', 'olv-lane-wait');
    el.classList.toggle('olv-toast-error', bad as boolean);
    el.classList.toggle('is-busy', !bad);
    el.querySelector('.olv-toast-text')!.textContent = t as string;
    el.querySelector('.olv-toast-file')!.textContent = 'north-wall-survey-2026-12-14.laz';
    el.querySelector('.olv-toast-facts')!.textContent = 'LAZ 1.4 \u00b7 full resolution';
    el.querySelector('.olv-toast-track')!.innerHTML = '<span class="olv-lt-dot is-done"></span>'
      + '<span class="olv-lt-line is-running"></span><span class="olv-lt-dot is-next"></span>'
      + '<span class="olv-lt-line"></span><span class="olv-lt-dot is-later"></span>'.repeat(5);
    el.querySelector<HTMLElement>('.olv-toast-bar-fill')!.style.width = '42%';
    show('.olv-toast-context, .olv-toast-track, .olv-toast-bar', !bad);
    show('.olv-toast-cancel', false);
    show(bad ? '.olv-toast-dismiss, .olv-toast-copy, .olv-toast-log' : '.olv-toast-text + .olv-toast-cancel', true);
  }, [text, failed] as const);

/** The parts of an open in progress are all drawn, so its painted box is the full one. */
async function expectWholeProgress(page: Page): Promise<void> {
  const toast = page.locator(PROGRESS);
  for (const part of ['.olv-toast-file', '.olv-toast-track', '.olv-toast-text', '.olv-toast-bar']) await expect(toast.locator(part)).toBeVisible();
  await expect(toast.getByRole('button', { name: 'Cancel loading' })).toBeVisible();
}

const PROGRESS_TEXT = 'Reading north-wall-survey-2026-12-14.laz, 42% of 1.2 GB';
const ERROR_TEXT = 'north-wall-survey-2026-12-14.laz could not be opened. The file ends before the last point record its header declares, so the scan was not loaded. Copy the file again from its source and open it once more.';

async function reviewPackage(): Promise<Uint8Array> {
  const ids = ['a1', 'a2', 'a3', 'a4'];
  const { input } = await assembleReviewPackage({
    title: 'North wall', project: { Project: 'Deck 4' }, createdAt: '2026-12-14T12:00:00.000Z',
    generator: { app: 'OpenLiDARViewer', version: '0.0.0', commit: 'abc1234' },
    sessionJson: serializeSession({
      upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [],
      annotations: ids.map((id) => ({ id, title: `Crack ${id}`, type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 'L1', cameraState: { position: [0, 0, 9], target: [0, 0, 0] } })),
    } as unknown as Parameters<typeof serializeSession>[0]),
    findings: ids.map((id) => ({ id, choice: { kind: 'snapshot' as const } })),
    sources: [{ id: 'L1', name: 'north.laz', sha256: 'a'.repeat(64), file: null }],
    includeScans: false, report: null, overview: null, attachmentBlob: () => undefined,
  });
  return new Uint8Array(await (await buildReviewPackage(input)).blob.arrayBuffer());
}

/** Put one entry of saved work in the recovery journal, reload, and open a review package. */
async function openReviewWithSavedWork(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const summary = { fileName: 'north-wall-survey.laz', sourcePoints: 1000, width: 10, depth: 10, height: 2, epsg: 32614 };
    const open = indexedDB.open('olv-recovery', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('entries', { keyPath: 'key' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const t = open.result.transaction('entries', 'readwrite');
      t.objectStore('entries').put({ v: 1, key: 'saved', savedAt: Date.now() - 5000, fileName: summary.fileName, summary, measurements: 2, annotations: 1, views: 1, json: JSON.stringify({ scanSummary: summary }) });
      t.oncomplete = () => { open.result.close(); resolve(); };
    };
  }));
  await page.reload();
  await expect(page.locator(NOTICE)).toContainText('Unsaved work', { timeout: 10_000 });
  await dropBytes(page, await reviewPackage(), 'north.olvreview');
  await expect(page.locator('.olv-review-panel')).toBeVisible({ timeout: 15_000 });
}

for (const [width, height] of [...PORTRAIT, ...LANDSCAPE]) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test('the toasts leave the tabs and the handle of a full-height sheet clear', async ({ page }) => {
      await openFullSheet(page);
      await expect(page.locator(TOAST)).toBeVisible();
      await expect.poll(() => covered(page, TOAST, SHEET_HEAD)).toEqual([]);
      expect(await reachable(page, '.olv-msheet-handle')).toBe(true);
      for (const [text, failed] of [[PROGRESS_TEXT, false], [ERROR_TEXT, true]] as const) {
        await showProgress(page, text, failed);
        await expect.poll(() => covered(page, PROGRESS, SHEET_HEAD)).toEqual([]);
        await expect.poll(() => oneLineOverProgress(page)).toBe(false);
        expect(await reachable(page, '.olv-msheet-handle')).toBe(true);
      }
    });

    test('the toasts leave the tabs and the handle of a half-height sheet clear', async ({ page }) => {
      await openHalfSheet(page);
      await expect(page.locator(TOAST)).toBeVisible();
      await expect.poll(() => covered(page, TOAST, SHEET_HEAD)).toEqual([]);
      for (const [text, failed] of [[PROGRESS_TEXT, false], [ERROR_TEXT, true]] as const) {
        await showProgress(page, text, failed);
        if (!failed) await expectWholeProgress(page);
        // While the one-line toast still shows, the two do not overlap.
        await expect.poll(async () => (await covered(page, PROGRESS, [TOAST])).filter((l) => l.startsWith(`${TOAST} covered`))).toEqual([]);
        await expect.poll(() => covered(page, PROGRESS, SHEET_HEAD)).toEqual([]);
        expect(await reachable(page, '.olv-msheet-handle')).toBe(true);
      }
      // Longer text scrolls inside the toast, so Dismiss can be brought into view.
      const dismiss = page.locator(PROGRESS).getByRole('button', { name: 'Dismiss' });
      await dismiss.scrollIntoViewIfNeeded();
      expect(await reachable(page, '.olv-toast-dismiss')).toBe(true);
    });

    test('the toasts stay off a review panel opened over a full-height sheet', async ({ page }) => {
      await openFullSheet(page);
      await dropBytes(page, await reviewPackage(), 'north.olvreview');
      await expect(page.locator('.olv-review-panel')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator(TOAST)).toBeVisible();
      await expect.poll(() => covered(page, TOAST, REVIEW)).toEqual([]);
      for (const [text, failed] of [[PROGRESS_TEXT, false], [ERROR_TEXT, true]] as const) {
        await showProgress(page, text, failed);
        if (!failed) await expectWholeProgress(page);
        await expect.poll(() => covered(page, PROGRESS, REVIEW)).toEqual([]);
        await expect.poll(() => oneLineOverProgress(page)).toBe(false);
        if (width >= 768) await expect.poll(() => covered(page, PROGRESS, SHEET_HEAD)).toEqual([]);
      }
    });

    test('the toasts stay off a review panel opened over a half-height sheet', async ({ page }) => {
      await openHalfSheet(page);
      await dropBytes(page, await reviewPackage(), 'north.olvreview');
      await expect(page.locator('.olv-review-panel')).toBeVisible({ timeout: 15_000 });
      for (const [text, failed] of [[PROGRESS_TEXT, false], [ERROR_TEXT, true]] as const) {
        await showProgress(page, text, failed);
        await expect.poll(() => covered(page, PROGRESS, REVIEW)).toEqual([]);
        await expect.poll(() => oneLineOverProgress(page)).toBe(false);
        // From 768 px wide the panel is at the right, and the sheet stays in view beside it.
        if (width >= 768) await expect.poll(() => covered(page, PROGRESS, SHEET_HEAD)).toEqual([]);
      }
    });

    test('the recovery notice stays off the review panel, short and in full', async ({ page }) => {
      await openReviewWithSavedWork(page);
      await expect.poll(() => covered(page, NOTICE, REVIEW)).toEqual([]);
      await page.locator(NOTICE).getByRole('button', { name: 'Review' }).click();
      await expect(page.locator(`${NOTICE} .olv-toast-text`)).toBeVisible();
      await expect.poll(() => covered(page, NOTICE, REVIEW)).toEqual([]);
      // The full text is in view, and every choice can be brought into view.
      await expect(page.locator(`${NOTICE} .olv-toast-text`)).toBeInViewport({ ratio: 1 });
      const last = page.locator(NOTICE).getByRole('button', { name: 'Turn off recovery' });
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 0.9 });
      // The panel still shows its title and Close.
      await expect(page.locator('.olv-review-head h2')).toBeInViewport({ ratio: 1 });
      await page.locator('.olv-review-foot').getByRole('button', { name: 'Close' }).click();
      await expect(page.locator('.olv-review-panel')).toHaveCount(0);
    });

    test('the progress toast stays off the review panel', async ({ page }) => {
      await openReviewWithSavedWork(page);
      await page.locator(NOTICE).evaluate((e) => e.remove());
      for (const [text, failed] of [[PROGRESS_TEXT, false], [ERROR_TEXT, true]] as const) {
        await showProgress(page, text, failed);
        if (!failed) await expectWholeProgress(page);
        await expect.poll(() => covered(page, PROGRESS, REVIEW)).toEqual([]);
      }
    });
  });
}

test.describe('390x844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the opened recovery notice stays off the review panel', async ({ page }) => {
    await openReviewWithSavedWork(page);
    await page.locator(NOTICE).getByRole('button', { name: 'Review' }).click();
    await expect.poll(() => covered(page, NOTICE, REVIEW)).toEqual([]);
    await showProgress(page, ERROR_TEXT, true);
    await page.locator(NOTICE).evaluate((e) => e.remove());
    await expect.poll(() => covered(page, PROGRESS, REVIEW)).toEqual([]);
    // An open in progress fits above the panel at its usual three quarters of the screen.
    await showProgress(page, PROGRESS_TEXT);
    await expectWholeProgress(page);
    await expect.poll(async () => (await page.locator('.olv-review-panel').boundingBox())!.height).toBeCloseTo(844 * 0.75, 0);
    await expect.poll(() => covered(page, PROGRESS, REVIEW)).toEqual([]);
  });

  test('a taller phone keeps the toast at the top edge, above a full-height sheet', async ({ page }) => {
    await openFullSheet(page);
    await expect(page.locator(TOAST)).toBeVisible();
    await expect.poll(() => covered(page, TOAST, SHEET_HEAD)).toEqual([]);
    expect((await page.locator(TOAST).boundingBox())!.y).toBeLessThan(10);
  });
});
