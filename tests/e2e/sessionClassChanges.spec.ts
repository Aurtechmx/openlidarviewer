import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dropTinyLas, dropTinyPly, gotoSettled, openClassesPage, openToolPage, waitForLoadIdle } from './helpers';
import { wktForEpsg } from '../../src/io/epsgWkt';
import { buildSpectralLas, type SpectralPoint } from '../helpers/spectralLas';

/**
 * Class changes on a loaded scan are stored by Save session and come back when
 * the session is opened on the same file: a hand edit on a classified LAS, and
 * an Auto-classify result on a PLY with no classes. Onto a file with other
 * contents nothing is applied, the restore says why, and the changes are kept
 * for their own file. A session imported before any scan is open applies its
 * class changes when its scan opens.
 */

test.setTimeout(120_000);

const LEGEND = '.olv-class-panel';
const ROW = '.olv-cl-row';
const DERIVED = '.olv-cl-derived';

interface LayerClassState { name: string; classAt0: number; epoch: number; canUndo: boolean }
interface Seam {
  reclassifyLasso: (lasso: ReadonlyArray<{ x: number; y: number }>, cls: number) => number;
  layerClassStates: () => LayerClassState[];
}
interface SavedLayer { fileName: string; sha256?: string; points: number; state: string; method?: string; encoding: string; data: string; basis: { sampled: boolean; stride: number } }
type Saved = Record<string, unknown> & { version: number; classChanges?: { version: number; layers: SavedLayer[] } };

const states = (page: Page): Promise<LayerClassState[]> =>
  page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Seam }).__OLV_TEST_API__.layerClassStates());

/** Lasso the left part of the view to `cls` through the viewer's own screen-lasso path. */
async function lassoLeft(page: Page, cls: number): Promise<number> {
  const size = page.viewportSize()!;
  return page.evaluate(([w, h, c]) => {
    const api = (window as unknown as { __OLV_TEST_API__: Seam }).__OLV_TEST_API__;
    return api.reclassifyLasso([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], c);
  }, [Math.round(size.width * 0.55), size.height, cls] as const);
}

async function save(page: Page): Promise<Saved> {
  await openToolPage(page, 'Measure');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.olv-mp-action', { hasText: 'Save session' }).click(),
  ]);
  return JSON.parse(readFileSync((await download.path())!, 'utf8')) as Saved;
}

async function dropSession(page: Page, session: object): Promise<void> {
  await waitForLoadIdle(page);
  const dt = await page.evaluateHandle((t) => {
    const d = new DataTransfer();
    d.items.add(new File([t], 'classes.olvsession'));
    return d;
  }, JSON.stringify(session));
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

/** The legend's rows as text (class name and count), in order. */
async function legendRows(page: Page): Promise<string[]> {
  await openClassesPage(page);
  await expect(page.locator(`${LEGEND} ${ROW}`).first()).toBeVisible({ timeout: 20_000 });
  return (await page.locator(`${LEGEND} ${ROW}`).allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
}

async function runClassify(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(page.locator('.olv-palette')).toBeVisible();
  await page.locator('.olv-palette-input').fill('Auto-classify');
  await expect(page.locator('.olv-palette-row', { hasText: 'Auto-classify scan' })).toBeVisible();
  await page.locator('.olv-palette-input').press('Enter');
  await expect(page.locator('.olv-palette')).toBeHidden();
}

test('a hand edit on a classified LAS is saved in the session and returns after a reload', async ({ page }) => {
  await gotoSettled(page, '/?test=1');
  await dropTinyLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await waitForLoadIdle(page);
  const fileRows = await legendRows(page);

  expect(await lassoLeft(page, 6)).toBeGreaterThan(0);
  const editedRows = await legendRows(page);
  expect(editedRows).not.toEqual(fileRows);
  const edited = (await states(page))[0]!;
  expect(edited.epoch).toBeGreaterThan(0);

  const session = await save(page);
  await expect(page.getByText(/Class changes on tiny\.las are stored in it/).first()).toBeVisible({ timeout: 20_000 });
  expect(session.version).toBe(8);
  const layer = session.classChanges!.layers[0]!;
  expect(session.classChanges!.layers).toHaveLength(1);
  expect(layer).toMatchObject({ fileName: 'tiny.las', state: 'source', basis: { sampled: false, stride: 1 } });
  expect(layer.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(layer.method).toBeUndefined();

  // Reload: the scan opens with the file's classes again.
  await gotoSettled(page, '/?test=1');
  await dropTinyLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await waitForLoadIdle(page);
  expect(await legendRows(page)).toEqual(fileRows);
  expect((await states(page))[0]!.epoch).toBe(0);

  await dropSession(page, session);
  await expect(page.getByText(/Class changes restored on tiny\.las\./).first()).toBeVisible({ timeout: 20_000 });
  expect(await legendRows(page)).toEqual(editedRows);
  const back = (await states(page))[0]!;
  expect(back.classAt0).toBe(edited.classAt0);
  expect(back.epoch).toBeGreaterThan(0);
  // The restore is the scan's one undo step: the way back to the file's classes.
  expect(back.canUndo).toBe(true);
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeHidden();

  // Saved again, the restored classes are written exactly as they were.
  const again = await save(page);
  expect(again.classChanges!.layers[0]!.data).toBe(layer.data);
});

test('an Auto-classify result is saved in the session and returns marked as derived', async ({ page }) => {
  await gotoSettled(page, '/?test=1');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await openClassesPage(page);
  await expect(page.locator(LEGEND)).toBeVisible({ timeout: 20_000 });
  await runClassify(page);
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeVisible({ timeout: 20_000 });
  const derivedRows = await legendRows(page);
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toContainText('Ground support', { timeout: 20_000 });
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toContainText('Save session stores these classes when they fit in the file');
  const caption = (await page.locator(`${LEGEND} ${DERIVED}`).textContent())!.trim();

  const session = await save(page);
  await expect(page.getByText(/Class changes on tiny\.ply are stored in it/).first()).toBeVisible({ timeout: 20_000 });
  const layer = session.classChanges!.layers[0]!;
  expect(layer).toMatchObject({ fileName: 'tiny.ply', state: 'derived' });
  expect(layer.method).toMatch(/\S+@\S+/);

  await gotoSettled(page, '/?test=1');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await waitForLoadIdle(page);
  await openClassesPage(page);
  await expect(page.locator(`${LEGEND} ${ROW}`)).toHaveCount(0);

  await dropSession(page, session);
  await expect(page.getByText(/Class changes restored on tiny\.ply\./).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeVisible({ timeout: 20_000 });
  // The derived line and the stored support figure return; the run's other caveats are said to be gone.
  const restoredCaption = page.locator(`${LEGEND} ${DERIVED}`);
  await expect(restoredCaption).toContainText('Derived by Auto-classify');
  await expect(restoredCaption).toContainText(/Not survey-grade/);
  await expect(restoredCaption).toContainText(caption.match(/Ground support \d\.\d\d/)![0]);
  await expect(restoredCaption).toContainText('Restored from a session file. The caveats of the run that made them are not kept');
  expect(await legendRows(page)).toEqual(derivedRows);
  expect((await states(page))[0]).toMatchObject({ canUndo: true });
  // The next save still names the classifier behind the classes.
  expect((await save(page)).classChanges!.layers[0]!.method).toBe(layer.method);
});

const SIDE = 70;
const points = (z: (i: number) => number): SpectralPoint[] => Array.from({ length: SIDE * SIDE }, (_, i) => ({
  x: 500010 + (i % SIDE), y: 4100010 + Math.floor(i / SIDE), z: z(i), rgb: [257, 257, 257], cls: i % SIDE < 35 ? 2 : 5,
}));
const ground = (i: number): number => (i === 0 ? 20 : i === 1 ? 60 : 33.528);
const las = (z: (i: number) => number): Buffer => Buffer.from(buildSpectralLas(7, points(z), wktForEpsg(32612)!));
/** The same name, size, bounds, count and sampled bytes as ORIGINAL, with other contents. */
const ORIGINAL = las(ground);
const REVISED = las((i) => ground(i) - (i >= 2000 && i < 3000 ? 1 : 0));
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

async function openSurvey(page: Page, buffer: Buffer): Promise<void> {
  await gotoSettled(page, '/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles({ name: 'survey.las', mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await waitForLoadIdle(page);
}

test('class changes are not applied to a file with other contents, and the restore says why', async ({ browser, baseURL }) => {
  const fresh = async (): Promise<Page> => (await browser.newContext({ baseURL, acceptDownloads: true })).newPage();
  const author = await fresh();
  await openSurvey(author, ORIGINAL);
  expect(await lassoLeft(author, 6)).toBeGreaterThan(0);
  const session = await save(author);
  expect(session.classChanges!.layers[0]!.sha256).toBe(sha(ORIGINAL));
  await author.context().close();

  const other = await fresh();
  await openSurvey(other, REVISED);
  const fileRows = await legendRows(other);
  await dropSession(other, session);
  await expect(other.getByText(/Session restored/).first()).toBeVisible({ timeout: 20_000 });
  await expect(other.getByText(/Class changes on survey\.las were not restored because the open file is not the file they were made on/).first()).toBeVisible();
  expect(await legendRows(other)).toEqual(fileRows);
  expect((await states(other))[0]).toMatchObject({ epoch: 0, canUndo: false });
  // Nothing was applied. The changes wait for their own file, and the next save still holds them.
  await expect(other.getByText(/Class changes for a file that is not open are kept/).first()).toBeVisible();
  const kept = (await save(other)).classChanges!.layers;
  expect(kept).toHaveLength(1);
  expect(kept[0]).toEqual(session.classChanges!.layers[0]);
  await other.context().close();

  // The same bytes take them.
  const same = await fresh();
  await openSurvey(same, ORIGINAL);
  await dropSession(same, session);
  await expect(same.getByText(/Class changes restored on survey\.las\./).first()).toBeVisible({ timeout: 20_000 });
  expect((await states(same))[0]!.epoch).toBeGreaterThan(0);
  await same.context().close();
});

test('a session imported with no scan open applies its class changes when the scan opens', async ({ page }) => {
  await gotoSettled(page, '/?test=1');
  await dropTinyLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await waitForLoadIdle(page);
  expect(await lassoLeft(page, 6)).toBeGreaterThan(0);
  const edited = (await states(page))[0]!;
  const editedRows = await legendRows(page);
  const session = await save(page);

  // A fresh page: the session first, with nothing open, then its scan.
  await gotoSettled(page, '/?test=1');
  await dropSession(page, session);
  await expect(page.getByText(/Session restored/).first()).toBeVisible({ timeout: 20_000 });
  await dropTinyLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await expect(page.getByText(/Class changes restored on tiny\.las\./).first()).toBeVisible({ timeout: 30_000 });
  expect(await legendRows(page)).toEqual(editedRows);
  const back = (await states(page))[0]!;
  expect(back.classAt0).toBe(edited.classAt0);
  expect(back.epoch).toBeGreaterThan(0);
});
