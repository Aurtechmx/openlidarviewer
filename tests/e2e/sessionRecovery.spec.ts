import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { dropDenseGridPly, dropTinyPly, gotoSettled, openToolPage, reloadSettled } from './helpers';

// Each case journals work, reloads and reopens, some twice; that needs more
// than the default 30 s on a loaded machine.
test.describe.configure({ timeout: 60_000 });

/**
 * Session recovery: work journaled to IndexedDB survives a reload and is
 * offered back only when the same source is reopened.
 */

type Pose = { position: [number, number, number]; target: [number, number, number] };
type Api = {
  setMeasureKind: (k: string) => void;
  placeMeasurementPoint: (p: { x: number; y: number; z: number }) => void;
  getMeasurementCount: () => number;
  getCameraPose: () => Pose;
};

const placeDistance = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const a = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    a.setMeasureKind('distance');
    a.placeMeasurementPoint({ x: 0, y: 0, z: 0 });
    a.placeMeasurementPoint({ x: 1, y: 0.5, z: 0.25 });
  });
const measurementCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.getMeasurementCount());
const cameraPose = (page: Page): Promise<Pose> =>
  page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.getCameraPose());

/** Journal entries currently in IndexedDB, as `[fileName, measurements]`. */
const journal = (page: Page): Promise<Array<[string, number]>> =>
  page.evaluate(
    () =>
      new Promise<Array<[string, number]>>((resolve) => {
        const open = indexedDB.open('olv-recovery', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('entries', { keyPath: 'key' });
        open.onsuccess = () => {
          const get = open.result.transaction('entries', 'readonly').objectStore('entries').getAll();
          get.onsuccess = () => {
            const rows = (get.result as Array<{ fileName: string; measurements: number }>).map((e) => [e.fileName, e.measurements] as [string, number]);
            open.result.close();
            resolve(rows);
          };
        };
        open.onerror = () => resolve([]);
      }),
  );

async function openTiny(page: Page): Promise<void> {
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(800);
}

/** Open tiny.ply, place one distance, move the camera, and wait for the journal write. */
async function journalWork(page: Page): Promise<Pose> {
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await placeDistance(page);
  await expect.poll(() => measurementCount(page)).toBe(1);
  await page.keyboard.press('Escape');
  const framed = await cameraPose(page);
  const box = (await page.locator('canvas').first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // The restore check below needs a saved pose that differs from a fresh
  // framing. Under load a single wheel can land before the canvas takes input,
  // so keep zooming until the camera has really moved.
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 240);
      const p = await cameraPose(page);
      return Math.max(...p.position.map((v, i) => Math.abs(v - framed.position[i])));
    }, { timeout: 15_000, intervals: [300, 600, 1000] })
    .toBeGreaterThan(1e-2);
  // Any interaction re-arms the debounce; the last one is the wheel above.
  await page.mouse.wheel(0, 1);
  await expect.poll(() => journal(page), { timeout: 15_000 }).toEqual([['tiny.ply', 1]]);
  // Wait for the camera to settle before reading the pose the journal holds.
  let last = await cameraPose(page);
  await expect
    .poll(async () => {
      const p = await cameraPose(page);
      const moved = Math.max(...p.position.map((v, i) => Math.abs(v - last.position[i])));
      last = p;
      return moved;
    }, { timeout: 10_000, intervals: [250] })
    .toBeLessThan(1e-6);
  return last;
}

test('the offer closes when a session file brings back the same work', async ({ page }) => {
  await journalWork(page);
  await openToolPage(page, 'Measure');
  const download = page.waitForEvent('download');
  await page.locator('.olv-mp-action', { hasText: 'Save session' }).click();
  const session = new Uint8Array(readFileSync((await (await download).path())!));

  await reloadSettled(page);
  await openTiny(page);
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('This file matches your unsaved work: 1 measurement on tiny.ply');
  await dropBytes(page, session, 'tiny.olvsession');
  await expect.poll(() => measurementCount(page)).toBe(1);
  await expect(notice).toBeHidden();
});

test('reload, reopen the same file, restore: measurement and camera come back', async ({ page }) => {
  const saved = await journalWork(page);
  await reloadSettled(page);
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('Unsaved work found');
  await expect(notice).toContainText('1 measurement on tiny.ply');

  await openTiny(page);
  expect(await measurementCount(page)).toBe(0);
  // The reopen frames the scan afresh, so the saved pose is not already in place.
  const fresh = await cameraPose(page);
  expect(Math.max(...fresh.position.map((v, i) => Math.abs(v - saved.position[i])))).toBeGreaterThan(1e-3);
  await notice.getByRole('button', { name: 'Restore previous work' }).click();
  await expect(notice).toBeHidden();
  await expect.poll(() => measurementCount(page)).toBe(1);
  await expect
    .poll(async () => {
      const p = await cameraPose(page);
      return Math.max(...p.position.map((v, i) => Math.abs(v - saved.position[i])), ...p.target.map((v, i) => Math.abs(v - saved.target[i])));
    }, { timeout: 10_000 })
    .toBeLessThan(1e-3);
});

test('the recovery notice leaves the left rail usable', async ({ page }) => {
  await journalWork(page);
  await reloadSettled(page);
  await openTiny(page);
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('This file matches your unsaved work');
  const rail = await page.locator('.olv-left-panels').boundingBox();
  const box = await notice.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(rail!.x + rail!.width);
});

test('reopening a different file offers no restore', async ({ page }) => {
  await journalWork(page);
  await reloadSettled(page);
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('Unsaved work found');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(notice).toContainText('differs from tiny.ply');
  await expect(notice.getByRole('button', { name: 'Restore previous work' })).toHaveCount(0);
  expect(await measurementCount(page)).toBe(0);
  // The saved work is kept for the right file.
  expect(await journal(page)).toEqual([['tiny.ply', 1]]);
});

test('an entry older than seven days is deleted and not offered; Clear removes the offer', async ({ page }) => {
  await journalWork(page);
  // Age the saved entry past the seven-day limit.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('olv-recovery', 1);
        open.onsuccess = () => {
          const store = open.result.transaction('entries', 'readwrite').objectStore('entries');
          const get = store.getAll();
          get.onsuccess = () => {
            for (const e of get.result as Array<{ savedAt: number }>) store.put({ ...e, savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 });
            store.transaction.oncomplete = () => { open.result.close(); resolve(); };
          };
        };
      }),
  );
  await reloadSettled(page);
  await expect.poll(() => journal(page), { timeout: 10_000 }).toEqual([]);
  await expect(page.locator('.olv-recovery-notice')).toHaveCount(0);

  // Fresh work, then Clear from the notice.
  await journalWork(page);
  await reloadSettled(page);
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('Unsaved work found');
  await notice.getByRole('button', { name: 'Clear all saved work', exact: true }).click();
  await expect(notice).toContainText('Recovery data in this browser was deleted.');
  await expect.poll(() => journal(page)).toEqual([]);
  await reloadSettled(page);
  await page.waitForTimeout(1500);
  await expect(page.locator('.olv-recovery-notice')).toHaveCount(0);
});
