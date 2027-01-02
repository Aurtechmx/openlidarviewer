import { test, expect, type Page } from '@playwright/test';
import { dropDenseGridUtmLas, dropTinyLas, suppressOnboardingTour, waitForLoadIdle } from './helpers';

/**
 * tests/e2e/idleFrames.spec.ts
 *
 * What the viewer's render loop costs while nothing happens, in the browser.
 * The animation frames the render loop asks for are counted (requests made
 * from the Viewer chunk, where the frame scheduler lives):
 *
 * - left alone past the first seconds, it asks for about one frame every
 *   1.75 s (the idle heartbeat on its long interval), where it asked for four
 *   a second;
 * - a pointer move over the canvas brings full-rate frames back at once;
 * - while the page is hidden it asks for none, and it draws again on return;
 * - the units button asks for one, which rewrites the labels on the scan.
 *
 * The rendering library keeps an animation-frame callback of its own running
 * at the display rate, which draws nothing; that one is counted apart and is
 * not what this spec is about.
 */

declare global {
  interface Window {
    __olvFrames?: number;
    __olvOtherFrames?: number;
    /** Viewer frames asked for that have not run yet. */
    __olvPending?: number;
    __olvRawRaf?: (cb: FrameRequestCallback) => number;
    __olvProbe?: { on: boolean; callbacks: number };
  }
}

async function countFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__olvFrames = 0;
    window.__olvOtherFrames = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.__olvRawRaf = raf; // the browser's own, for the frame-rate probe below
    window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      // The frame scheduler is built into the Viewer chunk; the library's own loop is in its vendor chunk.
      const fromViewer = /\/Viewer-[^/]*\.js/.test(new Error().stack ?? '');
      if (!fromViewer) {
        window.__olvOtherFrames = (window.__olvOtherFrames ?? 0) + 1;
        return raf(cb);
      }
      window.__olvFrames = (window.__olvFrames ?? 0) + 1;
      window.__olvPending = (window.__olvPending ?? 0) + 1;
      return raf((time) => { window.__olvPending!--; cb(time); });
    };
  });
}

const frames = (page: Page): Promise<number> => page.evaluate(() => window.__olvFrames ?? 0);

/**
 * Start counting the browser's own animation-frame callbacks, through the
 * unwrapped requestAnimationFrame so the probe is not counted as a request.
 * This is the rate the browser can deliver on this machine: a software
 * renderer on a slow runner gives far fewer than 60 a second, so "full rate"
 * is measured against it rather than against a fixed count. Returns the
 * viewer's request count at the same instant.
 */
const startProbe = (page: Page): Promise<number> => page.evaluate(() => {
  const probe = { on: true, callbacks: 0 };
  window.__olvProbe = probe;
  const tick = (): void => {
    if (!probe.on) return;
    probe.callbacks++;
    window.__olvRawRaf!(tick);
  };
  window.__olvRawRaf!(tick);
  return window.__olvFrames ?? 0;
});

/** Stop the probe; the browser callbacks it saw and the viewer's request count, read together. */
const stopProbe = (page: Page): Promise<{ callbacks: number; frames: number }> => page.evaluate(() => {
  const probe = window.__olvProbe!;
  probe.on = false;
  return { callbacks: probe.callbacks, frames: window.__olvFrames ?? 0 };
});

/** Frames asked for over `ms` of leaving the page alone. */
async function framesOver(page: Page, ms: number): Promise<number> {
  const before = await frames(page);
  await page.waitForTimeout(ms);
  return (await frames(page)) - before;
}

async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('an idle scene asks for a frame about every 1.75 s, and full rate returns with input', async ({ page }) => {
  test.setTimeout(90_000);
  await suppressOnboardingTour(page);
  await countFrames(page);
  await page.goto('/');
  await dropTinyLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await waitForLoadIdle(page);
  // Park the pointer off the canvas and let the short interval run out.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(6_000);

  // Seven seconds idle: four heartbeats on the long interval. Four a second would be 28.
  const idle = await framesOver(page, 7_000);
  expect(idle).toBeGreaterThanOrEqual(2);
  expect(idle).toBeLessThanOrEqual(10);

  // A pointer moving over the scene is input: frames come back at once, at
  // the rate the browser delivers them. The pointer keeps moving for the whole
  // window (a step every 50 ms, inside the 350 ms input holdover), and the
  // viewer's requests over that window are compared with the browser's own
  // callbacks over the same window: at full rate it asks for a frame on
  // (nearly) every one, where idle it would ask for at most one in this time.
  const box = (await page.locator('canvas').first().boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const before = await startProbe(page);
  for (let i = 0; i < 12; i++) {
    await page.mouse.move(cx + (i % 2 ? 30 : 0), cy + (i % 2 ? 10 : 0), { steps: 2 });
    await page.waitForTimeout(50);
  }
  const after = await stopProbe(page);
  const requested = after.frames - before;
  expect(after.callbacks, 'browser animation-frame callbacks during the input window').toBeGreaterThanOrEqual(5);
  expect(requested, `viewer frame requests against ${after.callbacks} browser callbacks`).toBeGreaterThanOrEqual(Math.ceil(0.8 * after.callbacks));
});

test('a hidden page asks for no frames, and draws again when shown', async ({ page }) => {
  test.setTimeout(60_000);
  await suppressOnboardingTour(page);
  await countFrames(page);
  await page.goto('/');
  await dropTinyLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await waitForLoadIdle(page);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(1_500);

  await setHidden(page, true);
  await page.waitForTimeout(300);
  expect(await framesOver(page, 4_000)).toBe(0);

  await setHidden(page, false);
  expect(await framesOver(page, 1_000)).toBeGreaterThan(0);
});

test('the units button asks for a frame at once, and the label on the scan follows it', async ({ page }) => {
  test.setTimeout(60_000);
  await suppressOnboardingTour(page);
  await countFrames(page);
  await page.goto('/?test=1');
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await waitForLoadIdle(page);
  await page.locator('.olv-tool', { hasText: 'Measure' }).first().click();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: { setMeasureKind(k: string): void; placeMeasurementPoint(p: { x: number; y: number; z: number }): void } }).__OLV_TEST_API__;
    api.setMeasureKind('distance');
    api.placeMeasurementPoint({ x: 0, y: 0, z: 0 });
    api.placeMeasurementPoint({ x: 3, y: 4, z: 0 });
  });
  const label = page.locator('.olv-measure-label.olv-m-label-primary').first();
  await expect(label).toContainText(/\d m\b/, { timeout: 10_000 });
  // Past the frames the last input keeps running.
  await page.waitForTimeout(6_000);
  // Counted within the click, so the frame of the idle heartbeat cannot stand in for it.
  // A frame already on its way serves the click too, and then none is asked for: click when none is.
  const asked = await page.evaluate(async () => {
    while (window.__olvPending) await new Promise((r) => setTimeout(r, 5));
    const before = window.__olvFrames ?? 0;
    document.querySelector<HTMLElement>('.olv-units-toggle')!.click();
    return (window.__olvFrames ?? 0) - before;
  });
  expect(asked).toBeGreaterThan(0);
  await expect(label).toContainText(/\d ft\b/);
});
