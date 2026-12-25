import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { COPC_FIXTURE } from './streamingFixtures';
import { isBenignPageError } from './pageErrors';
import { loadLas } from '../../src/io/loadLas';
import { gotoSettled, reloadSettled, openClassesPage, openClipAdvanced, openToolPage, placeTestDistance, showWorkspaceMode, waitForCameraSettled, waitForLoadIdle } from './helpers';

/**
 * An editable copy of the clip of a streamed COPC scan: the committed COPC
 * (900 points on a 1 m grid) is streamed, a Keep inside box takes a 17 x 17
 * block, and Open editable copy replaces the stream with those 289 points as a
 * loaded scan. Its classes can be edited, the edit is in the exported LAS, and
 * the session file says that the copy was not saved. A cancel at either
 * question leaves the stream and its work in place. A session made on a copy
 * that was not saved is restored by the steps its notice gives: open the scan
 * the copy was made from, then make the copy again.
 */

test.setTimeout(150_000);

const COPY = 'terrain-access-utm-clip.las';
interface Seam {
  reclassifyLasso: (lasso: ReadonlyArray<{ x: number; y: number }>, cls: number) => number;
}

async function openStream(page: Page, errors: string[]): Promise<void> {
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  await gotoSettled(page, '/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 60_000 });
  await waitForLoadIdle(page);
}

async function clipBlock(page: Page): Promise<void> {
  await openToolPage(page, 'Clip box');
  const panel = page.locator('.olv-clip-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  await panel.locator('label', { hasText: 'Clip the scan to this box' }).click();
  await panel.getByRole('button', { name: 'Fit to scan' }).click();
  await openClipAdvanced(panel);
  for (const [label, v] of [['X max', 8], ['X min', -8], ['Y max', 8], ['Y min', -8], ['Z max', 1000], ['Z min', -1000]] as const) {
    const input = panel.getByLabel(label, { exact: true });
    await input.fill(String(v));
    await input.press('Enter');
  }
}

const question = (page: Page) => page.getByRole('dialog', { name: 'Open an editable copy?' });
const openCopy = (page: Page) => page.locator('.olv-class-panel').getByRole('button', { name: 'Open editable copy' });

test('opens the clip as a loaded scan, keeps an edited class in its export, and offers to save the copy', async ({ page }) => {
  const errors: string[] = [];
  await openStream(page, errors);
  await clipBlock(page);
  await openClassesPage(page);
  await expect(page.locator('.olv-class-panel .olv-cl-editnote')).toBeVisible();
  await openCopy(page).click();
  await expect(question(page)).toContainText('The clip box keeps about');
  await expect(question(page)).toContainText('of memory');
  await expect(question(page)).toContainText('belong to the scan being replaced');
  await expect(question(page)).toContainText('The copy exists only in memory until you save it.');
  await question(page).getByRole('button', { name: 'Open copy' }).click();

  await expect(page.locator('.olv-lasso-toast-msg')).toContainText(`Opened 289 points as ${COPY}. It exists only in memory until you save it.`, { timeout: 60_000 });
  await expect(page.locator('.olv-streaming-panel')).toBeHidden();
  await waitForLoadIdle(page);
  await waitForCameraSettled(page);
  await openClassesPage(page);
  await expect(page.locator('.olv-class-panel .olv-cl-editnote')).toBeHidden();
  const unsaved = page.locator('.olv-copy-unsaved');
  await expect(unsaved).toContainText('exists only in memory');

  // The session says that the copy was not saved.
  await placeOnCopy(page);
  await openToolPage(page, 'Measure');
  const [sessionFile] = await Promise.all([page.waitForEvent('download'), page.locator('.olv-mp-action', { hasText: 'Save session' }).click()]);
  const session = JSON.parse(readFileSync((await sessionFile.path())!, 'utf8')) as { scanSummary: { fileName: string; unsavedCopyOf?: string; unsavedCopyBox?: number[] } };
  expect(session.scanSummary).toMatchObject({ fileName: COPY, unsavedCopyOf: 'terrain-access-utm.copc.laz', unsavedCopyBox: [-8, -8, -1000, 8, 8, 1000] });

  // Save copy writes the copy as it was opened.
  await openClassesPage(page);
  const [copyFile] = await Promise.all([page.waitForEvent('download'), unsaved.getByRole('button', { name: 'Save copy' }).click()]);
  expect(copyFile.suggestedFilename()).toBe(COPY);
  await expect(unsaved).toBeHidden();
  await expect(page.locator('.olv-class-panel')).toBeFocused();
  const read = async (path: string) => {
    const b = readFileSync(path);
    return loadLas(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, 'las', COPY, 1);
  };
  const opened = await read((await copyFile.path())!);
  expect(opened.pointCount).toBe(289);
  expect(opened.classification!.includes(17)).toBe(false);

  const size = page.viewportSize()!;
  const changed = await page.evaluate(([w, h]) => (window as unknown as { __OLV_TEST_API__: Seam }).__OLV_TEST_API__
    .reclassifyLasso([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], 17), [Math.round(size.width * 0.5), size.height] as const);
  expect(changed).toBeGreaterThan(0);
  await showWorkspaceMode(page, 'output');
  const exp = page.locator('.olv-export-panel');
  await expect(exp).toBeVisible({ timeout: 20_000 });
  if (await exp.evaluate((el) => el.classList.contains('olv-collapsed'))) await exp.locator('.olv-panel-head').click();
  await expect(exp.getByRole('button', { name: 'Open editable copy' })).toHaveCount(0);
  await exp.locator('.olv-bc-pill', { hasText: 'LAS 1.4' }).click();
  const [exported] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), exp.locator('.olv-bc-convert').click()]);
  const edited = await read((await exported.path())!);
  expect(edited.pointCount).toBe(289);
  expect([...edited.classification!].filter((c) => c === 17)).toHaveLength(changed);
  expect(errors).toEqual([]);
});

/** A two-point distance on the open scan through the test API. */
async function placeOnCopy(page: Page): Promise<void> {
  await openToolPage(page, 'Measure');
  await placeTestDistance(page);
}

test('a cancel at either question keeps the stream and its measurement', async ({ page }) => {
  const errors: string[] = [];
  await openStream(page, errors);
  await placeOnCopy(page);
  await clipBlock(page);

  // The Export panel offers the same copy beside the clip export.
  await showWorkspaceMode(page, 'output');
  const exp = page.locator('.olv-export-panel');
  await expect(exp).toBeVisible({ timeout: 20_000 });
  if (await exp.evaluate((el) => el.classList.contains('olv-collapsed'))) await exp.locator('.olv-panel-head').click();
  await exp.getByRole('button', { name: 'Open editable copy' }).click();
  await question(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(question(page)).toBeHidden();
  await expect(exp.getByRole('button', { name: 'Open editable copy' })).toBeFocused();

  await openClassesPage(page);
  await openCopy(page).focus();
  await page.keyboard.press('Enter');
  await question(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(question(page)).toBeHidden();
  await expect(openCopy(page)).toBeFocused();
  await openCopy(page).click();
  await question(page).getByRole('button', { name: 'Open copy' }).click();
  const replace = page.getByRole('dialog', { name: 'Replace the open scan?' });
  await expect(replace).toContainText(`Opening ${COPY} replaces the open scan and discards 1 measurement`, { timeout: 60_000 });
  await replace.getByRole('button', { name: 'Cancel', exact: true }).click();
  await waitForLoadIdle(page);

  await expect(page.locator('.olv-streaming-panel')).toContainText('terrain-access-utm');
  await expect(page.locator('.olv-class-panel .olv-cl-editnote')).toBeVisible();
  await expect(page.locator('.olv-copy-unsaved')).toBeHidden();
  await openToolPage(page, 'Measure');
  await expect(page.locator('.olv-mp-row')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('says what is needed when no clip box is on, and opens nothing', async ({ page }) => {
  const errors: string[] = [];
  await openStream(page, errors);
  await openClassesPage(page);
  await expect(page.locator('.olv-class-panel .olv-copy-hint')).toHaveText('Needs a Keep inside clip box.');
  await openCopy(page).click();
  await expect(page.locator('.olv-lasso-toast-msg')).toContainText('An editable copy holds the points inside a clip box. Turn on a clip box around the part you need.', { timeout: 20_000 });
  await expect(question(page)).toBeHidden();
  await expect(page.locator('.olv-class-panel .olv-cl-editnote')).toBeVisible();
  expect(errors).toEqual([]);
});

/** Open the committed COPC as a stream on the page as it is. */
async function openParent(page: Page): Promise<void> {
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 60_000 });
  await waitForLoadIdle(page);
}

async function makeCopy(page: Page): Promise<void> {
  await clipBlock(page);
  await openClassesPage(page);
  await openCopy(page).click();
  await question(page).getByRole('button', { name: 'Open copy' }).click();
  await expect(page.locator('.olv-copy-unsaved')).toBeVisible({ timeout: 60_000 });
  await waitForLoadIdle(page);
}

async function dropSession(page: Page, text: string): Promise<void> {
  const dt = await page.evaluateHandle((t) => {
    const d = new DataTransfer();
    d.items.add(new File([t], 'copy.olvsession'));
    return d;
  }, text);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

const toast = (page: Page) => page.locator('.olv-lasso-toast-msg');
const HOW = 'make the copy again from terrain-access-utm.copc.laz with the same clip box: X -8 to 8, Y -8 to 8, Z -1000 to 1000 in the Advanced fields of the Clip box page.';

/** A session holding one distance, saved on a copy that was not saved. */
async function sessionOnCopy(page: Page, errors: string[]): Promise<string> {
  await openStream(page, errors);
  await makeCopy(page);
  await placeOnCopy(page);
  await openToolPage(page, 'Measure');
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('.olv-mp-action', { hasText: 'Save session' }).click()]);
  return readFileSync((await file.path())!, 'utf8');
}

test('a session of an unsaved copy is restored by opening the scan it was made from and making the copy again', async ({ page }) => {
  const errors: string[] = [];
  const session = await sessionOnCopy(page, errors);
  const points = (JSON.parse(session) as { measurements: Array<{ points: number[][] }> }).measurements[0]!.points;

  await reloadSettled(page);
  await waitForLoadIdle(page);
  await dropSession(page, session);
  await expect(toast(page)).toContainText(HOW, { timeout: 30_000 });

  // The scan opens without a question, and the work waits off the scene.
  await openParent(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(toast(page)).toContainText('The imported session waits for its scan.');
  await expect(toast(page)).toContainText(HOW);
  await openToolPage(page, 'Measure');
  await expect(page.locator('.olv-mp-row')).toHaveCount(0);

  await makeCopy(page);
  await openToolPage(page, 'Measure');
  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 30_000 });
  const [again] = await Promise.all([page.waitForEvent('download'), page.locator('.olv-mp-action', { hasText: 'Save session' }).click()]);
  const saved = JSON.parse(readFileSync((await again.path())!, 'utf8')) as { scanSummary: { fileName: string }; measurements: Array<{ points: number[][] }> };
  expect(saved.scanSummary.fileName).toBe(COPY);
  expect(saved.measurements.map((m) => m.points)).toEqual([points]);
  expect(errors).toEqual([]);
});

test('a session of an unsaved copy dropped on the scan it was made from says how to make the copy again', async ({ page }) => {
  const errors: string[] = [];
  const session = await sessionOnCopy(page, errors);
  await reloadSettled(page);
  await waitForLoadIdle(page);
  await openParent(page);
  await dropSession(page, session);
  await expect(toast(page)).toContainText('so it was not applied.', { timeout: 30_000 });
  await expect(toast(page)).toContainText(HOW);
  await makeCopy(page);
  await openToolPage(page, 'Measure');
  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 30_000 });
  expect(errors).toEqual([]);
});
