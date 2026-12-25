import { test, expect } from '@playwright/test';
import { makeEpt, openMadeEpt, serveMadeEpt } from './eptMadeDataset';

/**
 * Failures of a streamed tile after its bytes arrived: a renderer that cannot
 * take it, and a decode worker that dies. Tries are bounded, no tile is read
 * again, and Retry in the streaming panel or a new worker shows the scan.
 */
interface Handoff { __olvHandoff: { broken: boolean; calls: number } }

test('tiles that cannot be drawn stop after four tries each and are drawn on Retry, with one read each', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The renderer reports each mesh it mounts to this sink, so a sink that throws
  // is an exception inside the handoff of a decoded tile.
  await page.addInitScript(() => {
    const handoff = { broken: true, calls: 0 };
    const none = (): void => {};
    Object.assign(window, {
      __olvHandoff: handoff,
      __olvStreamMarks: {
        now: () => performance.now(), demand: none, dispatched: none, span: none, end: none,
        drawable: () => { handoff.calls++; if (handoff.broken) throw new Error('no buffer'); },
      },
    });
  });
  const calls = (): Promise<number> => page.evaluate(() => (window as unknown as Handoff).__olvHandoff.calls);
  const ept = makeEpt(5_000, 1);
  const tiles = ept.nodes.length;
  await serveMadeEpt(page, ept);
  await page.goto('/?test=1');
  await openMadeEpt(page, ept);
  const panel = page.locator('.olv-streaming-panel');
  await expect(panel).toContainText(`${tiles} tiles loaded but could not be drawn.`, { timeout: 60_000 });
  await expect(panel).not.toContainText('could not load');
  expect(await calls()).toBe(4 * tiles);
  await page.waitForTimeout(3_000);
  expect(await calls(), 'no try after the last one').toBe(4 * tiles);
  expect(ept.served.tiles).toBe(tiles);

  await page.evaluate(() => { (window as unknown as Handoff).__olvHandoff.broken = false; });
  await panel.getByRole('button', { name: 'Retry missing tiles' }).click();
  await expect(panel).toContainText('Current view ready', { timeout: 30_000 });
  await expect(panel).toContainText(`${tiles} / ${tiles} requested nodes resident`);
  await expect(panel).not.toContainText('could not');
  expect(await calls()).toBe(5 * tiles);
  expect(ept.served.tiles).toBe(tiles);
  expect(errors).toEqual([]);
});

test('a decode worker that dies holding a tile is replaced, and no tile is read again', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const workers: import('@playwright/test').Worker[] = [];
  page.on('worker', (w) => { if (w.url().includes('eptBinaryWorker')) workers.push(w); });
  const ept = makeEpt(21_000, 1);
  ept.hold();
  await serveMadeEpt(page, ept);
  await page.goto('/?test=1&eptBinaryWorker=on');
  await openMadeEpt(page, ept);
  const panel = page.locator('.olv-streaming-panel');
  await expect(panel).toContainText('1 / 5 requested nodes resident', { timeout: 60_000 });
  expect(workers).toHaveLength(1);
  // The next tile this worker is given ends in an uncaught error.
  await workers[0].evaluate(() => { self.onmessage = () => { throw new Error('worker lost'); }; });
  ept.release();
  await expect(panel).toContainText('Current view ready', { timeout: 60_000 });
  await expect(panel).toContainText('5 / 5 requested nodes resident');
  await expect(panel).not.toContainText('could not');
  expect(workers).toHaveLength(2);
  expect(ept.served.tiles).toBe(ept.nodes.length);
  expect(errors.filter((e) => !e.includes('worker lost'))).toEqual([]);
});
