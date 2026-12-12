import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gotoSettled, openToolPage, waitForLoadIdle } from './helpers';
import { wktForEpsg } from '../../src/io/epsgWkt';
import { buildSpectralLas, type SpectralPoint } from '../helpers/spectralLas';

/**
 * A session's work returns without a question only onto the file it was saved
 * on. The revision keeps the name, size, bounds, count and sampled bytes of
 * the original; each case opens in its own browser context.
 */

test.setTimeout(120_000);

type Note = { title: string; worldPosition?: { z: number }; sourceRecord?: { basis: string; fileName?: string; sha256?: string; elevation?: number } };
type Saved = Record<string, unknown> & { scanSummary: { sha256?: string }; annotations: Note[] };

const SIDE = 70;
const NOTE_INDEX = 2450;
const points = (z: (i: number) => number): SpectralPoint[] => Array.from({ length: SIDE * SIDE }, (_, i) => ({
  x: 500010 + (i % SIDE), y: 4100010 + Math.floor(i / SIDE), z: z(i), rgb: [257, 257, 257],
}));
const ground = (i: number): number => (i === 0 ? 20 : i === 1 ? 60 : 33.528);
const las = (z: (i: number) => number): Buffer => Buffer.from(buildSpectralLas(7, points(z), wktForEpsg(32612)!));
const ORIGINAL = las(ground);
const REVISED = las((i) => ground(i) - (i >= 2000 && i < 3000 ? 1 : 0));
const SHIFTED = las((i) => ground(i) + 2);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

async function open(page: Page, buffer: Buffer): Promise<void> {
  await gotoSettled(page, '/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles({ name: 'survey.las', mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await waitForLoadIdle(page);
}

async function save(page: Page): Promise<Saved> {
  await openToolPage(page, 'Measure');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.olv-mp-action', { hasText: 'Save session' }).click(),
  ]);
  return JSON.parse(readFileSync((await download.path())!, 'utf8')) as Saved;
}

async function drop(page: Page, session: object): Promise<void> {
  await waitForLoadIdle(page);
  const dt = await page.evaluateHandle((t) => {
    const d = new DataTransfer();
    d.items.add(new File([t], 'notes.olvsession'));
    return d;
  }, JSON.stringify(session));
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

const dialog = (page: Page) => page.locator('.olv-confirm-body');
const toast = (page: Page) => page.getByText(/Session restored/).first();

/** The session saved on the original file, with one note on a surveyed return. */
async function sessionOnOriginal(page: Page): Promise<Saved> {
  await open(page, ORIGINAL);
  const s = await save(page);
  expect(s.scanSummary.sha256).toBe(sha(ORIGINAL));
  const p = points(ground)[NOTE_INDEX];
  const [ox, oy, oz] = s.origin as [number, number, number];
  s.annotations = [{
    id: 'note-1', title: 'Ground note', type: 'note', createdAt: 1, updatedAt: 1,
    localPosition: { x: p.x - ox, y: p.y - oy, z: p.z - oz }, worldPosition: { x: p.x, y: p.y, z: p.z },
  } as unknown as Note];
  return s;
}

test('identical, revised, shifted and digest-less restores', async ({ browser, baseURL }) => {
  const fresh = async (): Promise<Page> => (await browser.newContext({ baseURL, acceptDownloads: true })).newPage();
  const author = await fresh();
  const session = await sessionOnOriginal(author);
  await author.context().close();

  // The same bytes restore directly.
  const same = await fresh();
  await open(same, ORIGINAL);
  await drop(same, session);
  await expect(toast(same)).toBeVisible({ timeout: 20_000 });
  await expect(dialog(same)).toHaveCount(0);
  const again = await save(same);
  expect(again.annotations[0].sourceRecord).toBeUndefined();
  expect(again.annotations[0].worldPosition?.z).toBeCloseTo(33.528, 3);
  await same.context().close();

  // A revision with the same sampled identity asks, and a refusal applies nothing.
  const revised = await fresh();
  await open(revised, REVISED);
  await drop(revised, session);
  await expect(dialog(revised)).toContainText('The file contents differ', { timeout: 20_000 });
  await expect(dialog(revised)).toContainText(sha(ORIGINAL).slice(0, 12));
  await expect(dialog(revised)).toContainText('“Ground note”: recorded at 33.528; nearest open point in plan 32.528');
  await revised.getByRole('button', { name: 'Do not apply' }).click();
  await expect(revised.getByText(/Session not applied\. The open file is not confirmed/).first()).toBeVisible();
  expect((await save(revised)).annotations).toHaveLength(0);

  // Reapplied, the note keeps its elevation and its source, and the next save holds both.
  await drop(revised, session);
  await revised.getByRole('button', { name: 'Reapply', exact: true }).click({ timeout: 20_000 });
  await expect(toast(revised)).toBeVisible();
  const kept = await save(revised);
  expect(kept.scanSummary.sha256).toBe(sha(REVISED));
  expect(kept.annotations[0].worldPosition?.z).toBeCloseTo(33.528, 3);
  expect(kept.annotations[0].sourceRecord).toMatchObject({ basis: 'differs', fileName: 'survey.las', sha256: sha(ORIGINAL) });
  expect(kept.annotations[0].sourceRecord?.elevation).toBeCloseTo(33.528, 3);
  await openToolPage(revised, 'Annotate');
  await expect(revised.locator('.olv-ap-row', { hasText: 'Ground note' })).toContainText('Other revision');
  await revised.context().close();

  // The next restore on that revision is direct and the label stays.
  const next = await fresh();
  await open(next, REVISED);
  await drop(next, kept);
  await expect(toast(next)).toBeVisible({ timeout: 20_000 });
  expect((await save(next)).annotations[0].sourceRecord).toEqual(kept.annotations[0].sourceRecord);
  await next.context().close();

  // The shifted survey is refused.
  const shifted = await fresh();
  await open(shifted, SHIFTED);
  await drop(shifted, session);
  await expect(shifted.getByText(/was not applied/).first()).toBeVisible({ timeout: 20_000 });
  expect((await save(shifted)).annotations).toHaveLength(0);
  await shifted.context().close();

  // A session with no digest cannot be confirmed, even on the same bytes.
  const old = await fresh();
  await open(old, ORIGINAL);
  const { sha256: _none, ...summary } = session.scanSummary;
  await drop(old, { ...session, scanSummary: summary });
  await expect(dialog(old)).toContainText('It cannot be confirmed that this is the same file: the session holds no whole-file SHA-256 of its source.', { timeout: 20_000 });
  await old.getByRole('button', { name: 'Reapply', exact: true }).click();
  await expect(toast(old)).toBeVisible();
  expect((await save(old)).annotations[0].sourceRecord).toMatchObject({ basis: 'unconfirmed' });
  await old.context().close();
});
