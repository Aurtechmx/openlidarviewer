import { test, expect, type Page } from '@playwright/test';
import { closeScanFromDock } from './helpers';
import { makeEpt, openMadeEpt, serveMadeEpt } from './eptMadeDataset';

/**
 * A graphics context lost and restored while a streamed scan is open. The loss
 * is the browser's own (WEBGL_lose_context), so the page is opened without WebGPU
 * and draws with WebGL 2; where the extension is missing the test skips. The tiles on screen stay loaded: nothing is read
 * again, none is counted as failed, and closing takes each off the scene once.
 */
interface Mark { job: number; stage: string }
type Win = Window & { __olvStreamMarks: { marks(): Mark[] }; __olvLose: WEBGL_lose_context };
const jobs = async (page: Page, stage: string): Promise<number[]> =>
  (await page.evaluate(() => (window as unknown as Win).__olvStreamMarks?.marks() ?? []))
    .filter((m) => m.stage === stage).map((m) => m.job);

for (const path of ['page', 'worker'] as const) {
  test(`a lost graphics context keeps the streamed tiles (decoded on the ${path === 'page' ? 'page' : 'worker'})`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const ept = makeEpt(21_000, 1);
    await serveMadeEpt(page, ept);
    await page.addInitScript(() => {
      if ('gpu' in Navigator.prototype) Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined });
    });
    await page.goto(`/?test=1&streamMarks=on${path === 'worker' ? '&eptBinaryWorker=on' : ''}`);
    await openMadeEpt(page, ept);
    const panel = page.locator('.olv-streaming-panel');
    await expect(panel).toContainText('Current view ready', { timeout: 60_000 });
    await expect.poll(async () => (await jobs(page, 'first-draw')).length, { timeout: 30_000 }).toBe(ept.nodes.length);

    const canvas = page.locator('.olv-canvas');
    const lost = await canvas.evaluate((c) => {
      const ext = (c as HTMLCanvasElement).getContext('webgl2')?.getExtension('WEBGL_lose_context');
      if (!ext) return false;
      (window as unknown as Win).__olvLose = ext;
      ext.loseContext();
      return true;
    });
    test.skip(!lost, 'the viewer is not on a WebGL 2 context with WEBGL_lose_context');
    const toast = page.locator('.olv-toast-text');
    await expect(toast).toContainText('Graphics context lost.', { timeout: 10_000 });
    await page.evaluate(() => (window as unknown as Win).__olvLose.restoreContext());
    await expect(toast).toHaveText('Graphics context restored; the view has been redrawn.', { timeout: 15_000 });

    // Orbit a little, so the scheduler runs with the new renderer.
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5, { steps: 5 });
    await page.mouse.up();
    await expect(panel).toContainText('Current view ready', { timeout: 30_000 });
    expect(ept.served.tiles).toBe(ept.nodes.length);
    expect(await jobs(page, 'failure')).toEqual([]);
    await expect(panel).not.toContainText('could not');

    await closeScanFromDock(page);
    const drawn = await jobs(page, 'first-draw');
    expect((await jobs(page, 'disposal')).sort((a, b) => a - b)).toEqual(drawn.sort((a, b) => a - b));
    expect(errors).toEqual([]);
  });
}
