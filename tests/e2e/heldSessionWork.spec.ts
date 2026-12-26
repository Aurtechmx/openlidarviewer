import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { openToolPage, reloadSettled, waitForLoadIdle } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';

/**
 * Session work whose scan was not open at import is held. It survives a page
 * reload in the recovery journal and is offered again through the recovery
 * notice, and a streamed scan that opens is checked for it too. It is placed
 * only on the user's click, after the source check.
 */

type Api = {
  setMeasureKind(k: string): void;
  placeMeasurementPoint(p: { x: number; y: number; z: number; layer?: string }): void;
  getMeasurementCount(): number;
};

type Layer = { layerId: string; sourceName: string; sourceOrigin: number[]; sourceToProject: number[]; sourceFingerprint: string; upAxis: string; sha256?: string; contentFingerprint?: string; crs?: unknown };
type Session = {
  measurements: Array<{ id: string; points: number[][]; owner?: { layerId?: string; frame: string }; pickLayers?: string[] } & Record<string, unknown>>;
  scanSummary?: { fileName: string; sourcePoints: number; width: number; depth: number; height: number; epsg?: number; crs?: string };
  projectFrame?: { projectOrigin: number[]; layers: Layer[] };
  origin: number[];
};

type Scan = { bytes: Uint8Array; name: string };

async function freshPage(browser: Browser, info: TestInfo): Promise<Page> {
  const use = info.project.use;
  const ctx = await browser.newContext({
    baseURL: use.baseURL,
    storageState: use.storageState,
    viewport: use.viewport ?? { width: 1280, height: 720 },
  });
  const page = await ctx.newPage();
  await page.goto('/?test=1');
  return page;
}

async function open(page: Page, scans: readonly Scan[]): Promise<void> {
  for (let i = 0; i < scans.length; i++) {
    await dropBytes(page, scans[i]!.bytes, scans[i]!.name);
    await expect(page.locator('.olv-layer')).toHaveCount(i + 1, { timeout: 90_000 });
  }
}

async function measure(page: Page, points: number[][], layer: string): Promise<void> {
  await openToolPage(page, 'Measure');
  await page.evaluate(({ points, layer }) => {
    const api = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    api.setMeasureKind('distance');
    for (const p of points) api.placeMeasurementPoint({ x: p[0]!, y: p[1]!, z: p[2]!, layer });
  }, { points, layer });
}

const count = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.getMeasurementCount());

async function save(page: Page): Promise<Session> {
  await openToolPage(page, 'Measure');
  const download = page.waitForEvent('download');
  await page.locator('.olv-mp-action', { hasText: 'Save session' }).click();
  return JSON.parse(readFileSync((await (await download).path())!, 'utf8')) as Session;
}

async function importSession(page: Page, session: Session): Promise<void> {
  const dt = await page.evaluateHandle((text) => {
    const d = new DataTransfer();
    d.items.add(new File([text], 'saved.olvsession'));
    return d;
  }, JSON.stringify(session));
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

/** The held-work copies in the recovery journal, as `[fileName, measurements]`. */
const heldCopies = (page: Page): Promise<Array<[string, number]>> =>
  page.evaluate(
    () =>
      new Promise<Array<[string, number]>>((resolve) => {
        const req = indexedDB.open('olv-recovery', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('entries', { keyPath: 'key' });
        req.onsuccess = () => {
          const get = req.result.transaction('entries', 'readonly').objectStore('entries').getAll();
          get.onsuccess = () => {
            const rows = (get.result as Array<{ fileName: string; measurements: number; heldWork?: boolean }>)
              .filter((e) => e.heldWork)
              .map((e) => [e.fileName, e.measurements] as [string, number]);
            req.result.close();
            resolve(rows);
          };
        };
        req.onerror = () => resolve([]);
      }),
  );

/** The measurement's two points in absolute source coordinates. */
function worldOf(s: Session, id: string): number[][] {
  const m = s.measurements.find((x) => x.id === id)!;
  const rec = s.projectFrame?.layers.find((l) => l.layerId === m.owner?.layerId);
  let base = s.origin;
  if (rec && m.owner?.frame === 'project') base = rec.sourceOrigin.map((o, k) => o - rec.sourceToProject[k]!);
  else if (rec) base = rec.sourceOrigin;
  else if (s.projectFrame && m.owner?.frame === 'project') base = s.projectFrame.projectOrigin;
  return m.points.map((p) => p.map((c, k) => Math.round((c + base[k]!) * 1e6) / 1e6));
}

/**
 * The scan the held distance names: it was picked on geom-a, while geom-b was
 * the active layer, so it needs geom-a only.
 */
const NAMES = 'geom-a.las';

const notice = (page: Page) => page.locator('.olv-recovery-notice');
const lastToast = (page: Page) => page.locator('.olv-lasso-toast-msg').last();

/** A session saved with geom-a and geom-b open, holding one distance on geom-a. */
async function twoScanSession(browser: Browser, info: TestInfo, a: Scan, b: Scan): Promise<Session> {
  const page = await freshPage(browser, info);
  await open(page, [a, b]);
  await measure(page, [[4, 2, 1], [7, 6, 1]], 'geom-a.las');
  await expect.poll(() => count(page)).toBe(1);
  const saved = await save(page);
  expect(saved.measurements).toHaveLength(1);
  expect(saved.projectFrame?.layers).toHaveLength(2);
  await page.context().close();
  return saved;
}

test.describe('held session work', () => {
  test.describe.configure({ timeout: 300_000 });

  test('held work survives a reload and is offered again', async ({ browser }, info) => {
    const f = await geomFixtures();
    const a = { bytes: f.geomA, name: 'geom-a.las' };
    const b = { bytes: f.geomB, name: 'geom-b.las' };
    const saved = await twoScanSession(browser, info, a, b);
    const id = saved.measurements[0]!.id;

    // Only geom-b is open: the distance on geom-a is held.
    const page = await freshPage(browser, info);
    await open(page, [b]);
    await importSession(page, saved);
    await expect(lastToast(page)).toContainText('waiting for its scan (“geom-a.las”)', { timeout: 60_000 });
    expect(await count(page)).toBe(0);
    await expect.poll(() => heldCopies(page), { timeout: 30_000 }).toEqual([[NAMES, 1]]);

    await reloadSettled(page);
    // The reloaded page says what waits and for which scan, and lets it be discarded.
    await expect(notice(page)).toContainText(`Session work is waiting for its scan: 1 measurement on ${NAMES}`, { timeout: 30_000 });
    await expect(notice(page).getByRole('button', { name: 'Discard this work' })).toBeVisible();

    // Another scan opening places nothing and keeps the copy.
    await open(page, [b]);
    await expect(notice(page)).toContainText(`Session work was not placed: 1 measurement on ${NAMES}`, { timeout: 30_000 });
    expect(await count(page)).toBe(0);

    // Its own scan opening offers it; nothing is placed before the click.
    await dropBytes(page, a.bytes, a.name);
    await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 90_000 });
    await expect(notice(page)).toContainText(`This scan matches session work kept for it: 1 measurement on ${NAMES}`, { timeout: 30_000 });
    expect(await count(page)).toBe(0);
    await notice(page).getByRole('button', { name: 'Restore previous work' }).click();
    await expect.poll(() => count(page), { timeout: 30_000 }).toBe(1);
    await expect.poll(() => heldCopies(page), { timeout: 30_000 }).toEqual([]);

    // The restored distance is where it was measured, on the scan it was measured on.
    const again = await save(page);
    expect(worldOf(again, id)).toEqual(worldOf(saved, id));
    const picked = (again.measurements.find((m) => m.id === id)!.pickLayers ?? []).map((l) => again.projectFrame?.layers.find((r) => r.layerId === l)?.sourceName);
    expect(picked).toEqual(['geom-a.las']);
    await page.context().close();
  });

  test('held work found after a reload can be discarded from the notice', async ({ browser }, info) => {
    const f = await geomFixtures();
    const a = { bytes: f.geomA, name: 'geom-a.las' };
    const b = { bytes: f.geomB, name: 'geom-b.las' };
    const saved = await twoScanSession(browser, info, a, b);
    const page = await freshPage(browser, info);
    await open(page, [b]);
    await importSession(page, saved);
    await expect.poll(() => heldCopies(page), { timeout: 60_000 }).toEqual([[NAMES, 1]]);
    // A key press starts the regular save. It leaves the waiting work in its one copy.
    await page.keyboard.press('Shift');
    await page.waitForTimeout(3000);
    await reloadSettled(page);
    await notice(page).getByRole('button', { name: 'Discard this work' }).click();
    await expect.poll(() => heldCopies(page), { timeout: 30_000 }).toEqual([]);
    await reloadSettled(page);
    await page.waitForTimeout(3000);
    await expect(notice(page)).toHaveCount(0);
    await page.context().close();
  });

  test('a streamed open offers the held work', async ({ browser }, info) => {
    const f = await geomFixtures();
    const a = { bytes: f.geomA, name: 'geom-a.las' };
    const b = { bytes: f.geomB, name: 'geom-b.las' };
    const copc = { bytes: new Uint8Array(readFileSync(COPC_FIXTURE)), name: 'terrain-access-utm.copc.laz' };

    // What a session records of the stream: its name, count, extents and origin.
    const author = await freshPage(browser, info);
    await dropBytes(author, copc.bytes, copc.name);
    await expect(author.locator('.olv-empty')).toBeHidden({ timeout: 60_000 });
    await waitForLoadIdle(author);
    const onStream = await save(author);
    const s = onStream.scanSummary!;
    await author.context().close();

    // A two-scan session whose first scan is that file, opened whole when it was saved.
    const saved = await twoScanSession(browser, info, a, b);
    const owner = saved.measurements[0]!.owner!.layerId!;
    const session: Session = {
      ...saved,
      measurements: [{ ...saved.measurements[0]!, points: [[1, 1, 1], [3, 2, 1]], owner: { layerId: owner, frame: 'source-local' }, pickLayers: [owner] }],
      projectFrame: {
        projectOrigin: saved.projectFrame!.projectOrigin,
        layers: saved.projectFrame!.layers.map((l): Layer => (l.layerId !== owner ? l : {
          layerId: owner,
          sourceFingerprint: ['f', s.fileName, String(s.sourcePoints), s.width.toFixed(6), s.depth.toFixed(6), s.height.toFixed(6), s.epsg ?? '', s.crs ?? ''].join('\0'),
          sourceName: s.fileName,
          sourceOrigin: onStream.origin,
          sourceToProject: [0, 0, 0],
          upAxis: 'z',
        })),
      },
    };

    const page = await freshPage(browser, info);
    await open(page, [b]);
    await importSession(page, session);
    await expect(lastToast(page)).toContainText(`waiting for its scan (“${s.fileName}”)`, { timeout: 60_000 });
    expect(await count(page)).toBe(0);

    // The stream opens: the work is not placed, the source question is asked.
    await dropBytes(page, copc.bytes, copc.name);
    const dialog = page.locator('.olv-confirm-body');
    await expect(dialog).toContainText('It cannot be confirmed that this is the same file', { timeout: 90_000 });
    expect(await count(page)).toBe(0);
    await page.getByRole('button', { name: 'Reapply', exact: true }).click();
    await expect.poll(() => count(page), { timeout: 30_000 }).toBe(1);
    await expect(lastToast(page)).toContainText(`from the session onto the streamed scan “${s.fileName}”`);

    // Where it was recorded: one metre in from the stream's origin.
    const again = await save(page);
    const m = again.measurements[0]!;
    const world = m.points.map((p) => p.map((c, k) => Math.round((c + again.origin[k]!) * 1e6) / 1e6));
    expect(world).toEqual([[1, 1, 1], [3, 2, 1]].map((p) => p.map((c, k) => Math.round((c + onStream.origin[k]!) * 1e6) / 1e6)));
    expect(m.owner).toBeUndefined();
    await page.context().close();
  });
});
