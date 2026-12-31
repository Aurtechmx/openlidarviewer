import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { dropDenseGridPly, dropTinyLas, dropTinyPly, gotoSettled, openToolPage, reloadSettled } from './helpers';

// Each case journals work, reloads and reopens, some twice; that needs more
// than the default 30 s on a loaded machine.
test.describe.configure({ timeout: 90_000 });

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
/** Turn the Measure tool on, which points are placed with. */
const startMeasuring = (page: Page): Promise<void> => page.locator('.olv-tool', { hasText: 'Measure' }).click();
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
            const rows = (get.result as Array<{ fileName?: string; measurements: number }>).flatMap((e) => (e.fileName ? [[e.fileName, e.measurements] as [string, number]] : []));
            open.result.close();
            resolve(rows);
          };
        };
        open.onerror = () => resolve([]);
      }),
  );

/** The camera and the SHA-256 of the scan file in the newest saved copy; null while there is none. */
const savedCopy = (page: Page): Promise<{ position: number[] | null; sha256: string | null } | null> =>
  page.evaluate(
    () =>
      new Promise<{ position: number[] | null; sha256: string | null } | null>((resolve) => {
        const open = indexedDB.open('olv-recovery', 1);
        open.onsuccess = () => {
          const get = open.result.transaction('entries', 'readonly').objectStore('entries').getAll();
          get.onsuccess = () => {
            const newest = (get.result as Array<{ savedAt: number; json?: string }>).filter((e): e is { savedAt: number; json: string } => !!e.json).sort((a, b) => b.savedAt - a.savedAt)[0];
            open.result.close();
            if (!newest) return resolve(null);
            const doc = JSON.parse(newest.json) as { camera?: { position: number[] }; scanSummary?: { sha256?: string } };
            resolve({ position: doc.camera?.position ?? null, sha256: doc.scanSummary?.sha256 ?? null });
          };
        };
        open.onerror = () => resolve(null);
      }),
  );

/** The count of measurements of each entry, smallest first. */
const savedCounts = async (page: Page): Promise<number[]> => (await journal(page)).map(([, n]) => n).sort((a, b) => a - b);

/** An interaction the journal listens for, away from the scan. */
const interact = (page: Page): Promise<void> => page.keyboard.press('Shift');

async function openTiny(page: Page): Promise<void> {
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(800);
}

/** Open tiny.ply, place one distance, move the camera, and wait until the saved copy holds all of it. */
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
  let last = null as Pose | null;
  // A write can come while the camera still glides, or before the SHA-256 of the
  // file is known, and nothing asks for another then. Below 4 frames per second
  // two close readings are equal during a glide, so the readings are 1.5 s apart
  // or more, which is also longer than the quiet period before a write.
  await expect
    .poll(async () => {
      const now = await cameraPose(page);
      const copy = await savedCopy(page);
      const at = (p?: number[] | null): boolean => p?.every((v, i) => Math.abs(v - now.position[i]) < 1e-6) === true;
      const saved = { checksum: copy?.sha256 != null, stopped: at(last?.position), camera: at(copy?.position) };
      last = now;
      if (!saved.checksum || !saved.stopped || !saved.camera) await interact(page);
      return saved;
    }, { timeout: 30_000, intervals: [1_500, 2_500] })
    .toEqual({ checksum: true, stopped: true, camera: true });
  return last!;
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
  // An open app page can save its work again and renew the entry, so the entry is aged from the credits page, which runs no app.
  await gotoSettled(page, '/credits.html');
  await expect(page.getByRole('heading', { name: 'Data sources & credits' })).toBeVisible();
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
  await gotoSettled(page, '/?test=1');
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

test('steady work is saved while it goes on', async ({ page }) => {
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await startMeasuring(page);
  await placeDistance(page);
  // An interaction every 0.2 s leaves no pause of a second, which is what a write otherwise waits for.
  await page.evaluate(() => { setInterval(() => window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' })), 200); });
  await expect.poll(() => journal(page), { timeout: 20_000 }).toEqual([['tiny.ply', 1]]);
});

test('work done after a stored copy is offered back once it is stored too', async ({ page }) => {
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await startMeasuring(page);
  await placeDistance(page);
  await interact(page);
  await expect.poll(() => savedCounts(page), { timeout: 15_000 }).toEqual([1]);
  await placeDistance(page);
  await expect.poll(() => measurementCount(page)).toBe(2);
  await interact(page);
  await expect.poll(() => savedCounts(page), { timeout: 15_000 }).toEqual([2]);
  await reloadSettled(page);
  await expect(page.locator('.olv-recovery-notice')).toContainText('Unsaved work found: 2 measurements on tiny.ply');
});

test('two tabs on one scan each keep their work, and both are offered', async ({ page, context }) => {
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await startMeasuring(page);
  await placeDistance(page);
  await interact(page);
  await expect.poll(() => savedCounts(page), { timeout: 15_000 }).toEqual([1]);

  const other = await context.newPage();
  await gotoSettled(other, '/?test=1');
  await openTiny(other);
  await startMeasuring(other);
  await placeDistance(other);
  await placeDistance(other);
  await placeDistance(other);
  await interact(other);
  await expect.poll(() => savedCounts(other), { timeout: 15_000 }).toEqual([1, 3]);
  // Closing the scan in the other tab would remove its own entry only; here that tab just goes away.
  await other.close();

  await reloadSettled(page);
  await openTiny(page);
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('This file matches your unsaved work: 3 measurements on tiny.ply');
  await notice.getByRole('button', { name: 'Discard this work', exact: true }).click();
  await expect(notice).toContainText('This file matches your unsaved work: 1 measurement on tiny.ply');
  await notice.getByRole('button', { name: 'Restore previous work' }).first().click();
  await expect.poll(() => measurementCount(page)).toBe(1);
});

test('a restore in one tab leaves the copy that another tab has changed', async ({ page, context }) => {
  await journalWork(page);
  await reloadSettled(page);
  await openTiny(page);
  const restore = page.locator('.olv-recovery-notice').getByRole('button', { name: 'Restore previous work' }).first();
  await expect(restore).toBeVisible();

  // The other tab leaves other work under the same key and time, as a restore of a part of it does.
  const other = await context.newPage();
  await gotoSettled(other, '/?test=1');
  const changed = await other.evaluate(() => new Promise<string>((resolve, reject) => {
    const open = indexedDB.open('olv-recovery', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('entries', 'readwrite');
      const store = tx.objectStore('entries');
      const all = store.getAll();
      let key = '';
      all.onsuccess = () => {
        const [row] = all.result as Array<{ key: string; json: string }>;
        key = row!.key;
        store.put({ ...row, json: JSON.stringify({ ...JSON.parse(row!.json), otherTab: true }) });
      };
      tx.oncomplete = () => { open.result.close(); resolve(key); };
    };
  }));

  // By key: a click waits for frames, which a tab behind another one may not draw.
  await restore.press('Enter');
  await expect.poll(() => measurementCount(page)).toBe(1);
  // The restored work gets a copy of its own, after which the old one is settled.
  await expect.poll(() => savedCounts(page), { timeout: 15_000 }).toEqual([1, 1]);
  await page.waitForTimeout(2_000);
  const kept = await other.evaluate((key) => new Promise<string | null>((resolve) => {
    const open = indexedDB.open('olv-recovery', 1);
    open.onsuccess = () => {
      const get = open.result.transaction('entries', 'readonly').objectStore('entries').get(key);
      get.onsuccess = () => { open.result.close(); resolve((get.result as { json: string } | undefined)?.json ?? null); };
    };
  }), changed);
  expect(kept).toContain('"otherTab":true');
});

for (const edit of [true, false]) {
  test(`all saved work deleted in one tab is not saved again by another tab ${edit ? 'with new work' : 'after a key press'}`, async ({ page, context }) => {
    await gotoSettled(page, '/?test=1');
    await dropTinyPly(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await startMeasuring(page);
    await placeDistance(page);
    await page.keyboard.press('Escape');
    await expect.poll(() => journal(page), { timeout: 20_000 }).toEqual([['tiny.ply', 1]]);
    const other = await context.newPage();
    await gotoSettled(other, '/?test=1');
    const notice = other.locator('.olv-recovery-notice');
    const clear = notice.getByRole('button', { name: 'Clear all saved work', exact: true });
    await expect(clear).toBeVisible({ timeout: 15_000 });
    await clear.focus();
    await page.waitForTimeout(1_200);
    if (edit) {
      await page.locator('.olv-tool', { hasText: 'Measure' }).press('Enter');
      await placeDistance(page);
      await page.keyboard.press('Escape');
    } else await page.keyboard.press('Shift');
    await clear.press('Enter');
    await expect(notice).toContainText('Recovery data in this browser was deleted.');
    await other.waitForTimeout(4_200);
    expect(await journal(other)).toEqual([]);
    // The next interaction in the first tab saves its work.
    await page.keyboard.press('Shift');
    await expect.poll(() => journal(other), { timeout: 15_000 }).toEqual([['tiny.ply', edit ? 2 : 1]]);
  });
}

test('a file opens when the browser blocks site data, and a message offers to save the session', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const refuse = { configurable: true, get(): never { throw new DOMException('The operation is insecure.', 'SecurityError'); } };
    for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) Object.defineProperty(window, name, refuse);
    Object.defineProperty(Navigator.prototype, 'serviceWorker', refuse);
    Object.defineProperty(Navigator.prototype, 'storage', refuse);
  });
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await interact(page);
  await page.waitForTimeout(2000);
  const toast = page.getByRole('status').filter({ hasText: 'not being saved for recovery' });
  await expect(toast).toHaveCount(0);
  await startMeasuring(page);
  await placeDistance(page);
  await expect.poll(() => measurementCount(page)).toBe(1);
  await interact(page);
  await expect(toast).toContainText('this browser does not let the page store data');
  const download = page.waitForEvent('download');
  await toast.getByRole('button', { name: 'Save session' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.olvsession$/);
  expect(errors).toEqual([]);
});

test('full storage brings a message that offers to save the session', async ({ page }) => {
  await page.addInitScript(() => {
    IDBObjectStore.prototype.put = () => { throw new DOMException('Quota exceeded.', 'QuotaExceededError'); };
  });
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await startMeasuring(page);
  await placeDistance(page);
  await interact(page);
  const toast = page.getByRole('status').filter({ hasText: 'not being saved for recovery' });
  await expect(toast).toContainText('the storage of this browser is full');
  await expect(toast.getByRole('button', { name: 'Save session' })).toBeVisible();
});

for (const way of ['a click', 'Enter', 'Space', 'Shift+Enter', 'the command palette', 'a click in the command palette'] as const) {
  test(`work deleted with ${way} is not saved again until the next interaction`, async ({ page }) => {
    await journalWork(page);
    await reloadSettled(page);
    await dropTinyLas(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await startMeasuring(page);
    await placeDistance(page);
    await placeDistance(page);
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await journal(page)).length, { timeout: 20_000 }).toBe(2);
    const notice = page.locator('.olv-recovery-notice');
    const clear = notice.getByRole('button', { name: 'Clear all saved work', exact: true });
    if (way === 'a click') await clear.click();
    else if (!way.endsWith('the command palette')) await clear.press(way, { delay: 80 });
    else {
      await page.keyboard.press('ControlOrMeta+KeyK');
      await page.locator('.olv-palette-input').fill('Clear recovery data');
      await expect(page.locator('.olv-palette-row').first()).toContainText('Clear recovery data');
      if (way === 'the command palette') await page.locator('.olv-palette-input').press('Enter', { delay: 80 });
      else await page.locator('.olv-palette-row').first().click();
    }
    await expect.poll(() => journal(page), { timeout: 5_000 }).toEqual([]);
    // Longer than the quiet period and the idle wait before a write.
    await page.waitForTimeout(3_500);
    expect(await journal(page)).toEqual([]);
    await page.keyboard.press('Shift');
    await expect.poll(() => journal(page), { timeout: 15_000 }).toEqual([['tiny.las', 2]]);
  });
}

test('on a phone the offer for the open scan is in front at once', async ({ page }) => {
  await journalWork(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await reloadSettled(page);
  await openTiny(page);
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('Unsaved work for tiny.ply', { timeout: 5_000 });
  await expect(notice).not.toHaveClass(/olv-lane-wait/);
  // The line of text is whole, not cut with an ellipsis.
  expect(await notice.locator('.olv-recovery-compact-text').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await notice.getByRole('button', { name: 'Restore previous work' }).last().click();
  await expect.poll(() => measurementCount(page)).toBe(1);
});
