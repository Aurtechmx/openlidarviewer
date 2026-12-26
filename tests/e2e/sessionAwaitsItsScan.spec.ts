import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropDenseGridUtmLas, dropTinyPly, gotoSettled, openToolPage, reloadSettled, type MeasureTestApi, waitForLoadIdle } from './helpers';

/**
 * A session dropped while another scan is open waits for its own scan and is
 * applied when that scan opens. A session the user imports while that waiting
 * session is still being applied is the newer request: the older one changes
 * nothing and asks nothing when it resumes.
 */

type Api = MeasureTestApi & { getMeasurementCount: () => number };
type Saved = { measurements: Array<Record<string, unknown> & { name: string }>; annotations: unknown[]; views: unknown[]; unitSystem: string };
type Hooks = { __hashing?: boolean; __releaseHash?: () => void; __readingNew?: boolean };

async function openTiny(page: Page): Promise<void> {
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await page.waitForTimeout(800);
}

async function saveSession(page: Page): Promise<Saved> {
  await openToolPage(page, 'Measure');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.olv-mp-action', { hasText: 'Save session' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.olvsession$/);
  const path = await download.path();
  if (!path) throw new Error('session download produced no local path');
  return JSON.parse(readFileSync(path, 'utf8')) as Saved;
}

const measurementCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.getMeasurementCount());

/** A session saved over tiny.ply holding one distance. */
async function sessionOverTiny(page: Page): Promise<Saved> {
  await gotoSettled(page, '/?test=1');
  await openTiny(page);
  await openToolPage(page, 'Measure');
  await page.evaluate(() => {
    const a = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    a.setMeasureKind('distance');
    a.placeMeasurementPoint({ x: 0, y: 0, z: 0 });
    a.placeMeasurementPoint({ x: 1, y: 0.5, z: 0.25 });
  });
  await expect.poll(() => measurementCount(page)).toBe(1);
  await page.keyboard.press('Escape');
  return saveSession(page);
}

async function dropSession(page: Page, session: unknown, name: string): Promise<void> {
  const dt = await page.evaluateHandle(({ json, name }) => {
    const d = new DataTransfer();
    d.items.add(new File([json], name));
    return d;
  }, { json: JSON.stringify(session), name });
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

/** Another scan open: the dense grid, which is not the session's scan. */
async function openWrongScan(page: Page): Promise<void> {
  await reloadSettled(page);
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  await waitForLoadIdle(page);
}

/**
 * Hold the hash of `tiny.ply` until released. The offer of the waiting session
 * is checked against that hash, and so is a session dropped meanwhile.
 */
async function holdScanHash(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Hooks;
    const post = Worker.prototype.postMessage as (...args: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]): void {
      const message = args[0] as { type?: string; file?: File } | null;
      if (message?.type !== 'digest' || message.file?.name !== 'tiny.ply') return post.apply(this, args);
      w.__hashing = true;
      w.__releaseHash = () => post.apply(this, args);
    };
    const read = File.prototype.text;
    File.prototype.text = function (this: File): Promise<string> {
      if (this.name === 'revised.olvsession') w.__readingNew = true;
      return read.call(this);
    };
  });
}

/** Open the waiting session's scan, and import `newer` while the older session is being checked against it. */
async function importWhileOlderIsChecked(page: Page, newer: unknown): Promise<void> {
  await dropTinyPly(page);
  await page.waitForFunction(() => (window as unknown as Hooks).__hashing === true, undefined, { timeout: 20_000 });
  await dropSession(page, newer, 'revised.olvsession');
  await page.waitForFunction(() => (window as unknown as Hooks).__readingNew === true, undefined, { timeout: 20_000 });
  await page.evaluate(() => (window as unknown as Hooks).__releaseHash!());
}

const replaceDialog = (page: Page) => page.getByRole('dialog', { name: 'Replace the current work?' });

test('a session dropped on another scan is applied when its own scan opens', async ({ page }) => {
  test.setTimeout(160_000);
  const file = await sessionOverTiny(page);
  const waiting = { ...file, measurements: [{ ...file.measurements[0]!, name: 'Waiting survey' }] };
  await openWrongScan(page);
  await waitForLoadIdle(page);
  await dropSession(page, waiting, 'waiting.olvsession');
  await expect(page.getByText(/It will be applied when “tiny\.ply” opens\./).last()).toBeVisible({ timeout: 15_000 });
  expect(await measurementCount(page)).toBe(0);

  await dropTinyPly(page);
  await expect.poll(() => measurementCount(page), { timeout: 30_000 }).toBe(1);
  await expect(page.getByText(/(Session|Evidence) restored/).last()).toBeVisible({ timeout: 15_000 });

  const after = await saveSession(page);
  expect(after.measurements.map((m) => m.name)).toEqual(['Waiting survey']);
});

test('the latest imported session is the one the viewer saves after an older restore resumes', async ({ page }) => {
  test.setTimeout(160_000);
  const file = await sessionOverTiny(page);
  const orig = file.measurements[0]!;
  const newer = { ...file, measurements: [{ ...orig, name: 'Revised survey' }, { ...orig, id: 'revised-extra', name: 'Revised extra' }] };
  const older = { ...file, measurements: [{ ...orig, name: 'Old survey' }] };
  await openWrongScan(page);
  await holdScanHash(page);
  await dropSession(page, older, 'older.olvsession');
  await expect(page.getByText(/It will be applied when/).last()).toBeVisible({ timeout: 15_000 });
  await importWhileOlderIsChecked(page, newer);
  await expect.poll(() => measurementCount(page), { timeout: 18_000 }).toBe(2);
  await page.waitForTimeout(1600);
  const asked = await replaceDialog(page).isVisible();
  if (asked) await replaceDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  const after = await saveSession(page);
  expect(after.measurements.map((m) => m.name)).toEqual(['Revised survey', 'Revised extra']);
  expect(asked).toBe(false);
});

test('a revised empty session stays empty after an older restore resumes', async ({ page }) => {
  test.setTimeout(160_000);
  const file = await sessionOverTiny(page);
  const orig = file.measurements[0]!;
  const newer = { ...file, annotations: [], views: [], measurements: [], unitSystem: 'imperial' };
  const older = { ...file, measurements: [{ ...orig, name: 'Old survey' }] };
  await openWrongScan(page);
  await holdScanHash(page);
  await dropSession(page, older, 'older.olvsession');
  await expect(page.getByText(/It will be applied when/).last()).toBeVisible({ timeout: 15_000 });
  await importWhileOlderIsChecked(page, newer);
  await expect(page.getByText(/Session restored.*0 items/).last()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1600);
  const asked = await replaceDialog(page).isVisible();
  if (asked) await replaceDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  const after = await saveSession(page);
  expect(after.measurements).toEqual([]);
  expect(asked).toBe(false);
});
