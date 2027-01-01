import { chromium, test, expect, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { firePaletteAction, openToolPage } from './helpers';
import { isBenignPageError } from './pageErrors';
import { noteRow, placeNote, savedNotes } from './placeNote';
import { skipPointDraws } from './largeLas';
import { openReducedLas } from './reducedLas';
import { openReviewPackage } from '../../src/review/openPackage';

/**
 * A review package made from a scan with one finding opens in a fresh page:
 * the panel lists the finding, the included scan is checked and opened from
 * the package, and the finding is back at the survey position it was placed.
 * The same holds for a large LAS streamed from disk, and on a page served over
 * plain HTTP, where the browser offers no digest of its own.
 */

const TITLE = 'Pit edge';

/** Opens a small LAS as a layer. */
async function openLayer(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await dropBytes(page, (await geomFixtures()).geomA, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
}

async function sendAndOpen(page: Page, browser: Browser, options: BrowserContextOptions, url: string, openScan = openLayer): Promise<void> {
  const errors: string[] = [];
  const watch = (p: Page): void => { p.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); }); };
  watch(page);
  await openScan(page, url);
  await placeNote(page, TITLE);
  const placed = await savedNotes(page);
  expect(placed).toHaveLength(1);

  await firePaletteAction(page, 'create review package', 'Create review package');
  const dialog = page.getByRole('dialog', { name: 'Create review package' });
  await expect(dialog.getByRole('checkbox', { name: `Include ${TITLE}` })).toBeChecked({ timeout: 30_000 });
  await dialog.getByRole('checkbox', { name: /^Scan files \(1, / }).check();
  await dialog.getByRole('button', { name: 'Create package' }).click();

  const preview = page.locator('.olv-review-panel');
  const refused = page.locator('.olv-lasso-toast', { hasText: 'The review package could not be made' });
  await expect(preview.or(refused)).toContainText('Preview of', { timeout: 60_000 });
  await expect(preview).toContainText('Findings (1)');
  const download = page.waitForEvent('download');
  await preview.getByRole('button', { name: /^Download/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.olvreview$/);
  const bytes = new Uint8Array(readFileSync((await file.path())!));

  const context = await browser.newContext(options);
  const fresh = await context.newPage();
  watch(fresh);
  if (openScan !== openLayer) await skipPointDraws(fresh);
  await fresh.goto(url);
  await expect(fresh.locator('.olv-empty-title')).toBeVisible();
  await dropBytes(fresh, bytes, file.suggestedFilename());
  const review = fresh.locator('.olv-review-panel');
  await expect(review).toContainText('Findings (1)', { timeout: 60_000 });
  await expect(review.locator('.olv-review-finding')).toContainText(TITLE);
  await expect(fresh.locator('.olv-layer')).toHaveCount(0);

  await review.getByRole('button', { name: 'Open included scan' }).click();
  await expect(review.locator('.olv-review-status')).toHaveText('Same file: the SHA-256 matches the package. Opened.', { timeout: 60_000 });
  await expect(fresh.locator('.olv-layer')).toHaveCount(1);
  await openToolPage(fresh, 'Annotate');
  await expect(noteRow(fresh, TITLE)).toBeVisible({ timeout: 30_000 });
  expect(await savedNotes(fresh)).toEqual(placed);
  expect(errors).toEqual([]);
  await context.close();
}

test('a review package opened in a fresh page opens its scan and restores the finding', async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  const { baseURL, storageState, viewport } = info.project.use;
  await sendAndOpen(page, browser, { baseURL, storageState, viewport }, '/?test=1');
});

test('a large LAS with a long file name, streamed from disk, is packaged with the finding on it', async ({ page, browser }, info) => {
  test.setTimeout(240_000);
  const { baseURL, storageState, viewport } = info.project.use;
  await sendAndOpen(page, browser, { baseURL, storageState, viewport }, '/?test=1', async (p) => {
    // The page is told it has almost no device memory, so the file takes the route of a large one.
    // The picture of this package is not read here; the other tests draw theirs.
    await skipPointDraws(p);
    await openReducedLas(p, 120_000, 0.001, 'harbour-survey-2026-block-07-tile-0394-0399-classified.las');
    const hasOpfs = await p.evaluate(() => navigator.storage?.getDirectory?.().then(() => true, () => false) ?? false);
    test.skip(!hasOpfs, 'this browser gives the page no private file storage for the stream index');
    await expect(p.locator('.olv-ws-tab[data-mode="output"], .olv-msheet-tab[data-tab="output"]').filter({ visible: true }).first()).toBeVisible({ timeout: 90_000 });
    await expect(p.locator('.olv-toast-text')).toBeHidden({ timeout: 90_000 });
    await expect(p.locator('.olv-layer')).toHaveCount(0);
  });
});

test('a review package is made, checked and opened on a page served over plain HTTP', async ({ baseURL }, info) => {
  // Only Chromium takes the flag that maps the host name.
  test.skip(info.project.name !== 'deterministic', 'the host mapping is a Chromium flag');
  test.setTimeout(150_000);
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP 10.9.9.9 localhost'] });
  try {
    const options = { storageState: info.project.use.storageState, viewport: { width: 1280, height: 720 } };
    const page = await (await browser.newContext(options)).newPage();
    const url = `http://10.9.9.9:${new URL(baseURL!).port}/?test=1`;
    await page.goto(url);
    expect(await page.evaluate(() => [isSecureContext, typeof crypto.subtle])).toEqual([false, 'undefined']);
    await sendAndOpen(page, browser, options, url);
  } finally {
    await browser.close();
  }
});

/** Orange pixels of the packaged picture: the flight path is the only orange in the scene, and JPEG dulls a thin line. */
const pathPixels = (page: Page, bytes: Uint8Array): Promise<number> => page.evaluate(async (b64) => {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const g = canvas.getContext('2d')!;
  g.drawImage(image, 0, 0);
  const d = g.getImageData(0, 0, image.width, image.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i]! - d[i + 2]! > 60) n++;
  return n;
}, Buffer.from(bytes).toString('base64'));

test('the job details and the flight path can be left out of the session and the picture', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/?test=1');
  const scan = (await geomFixtures()).geomPlane;
  const open = async (): Promise<void> => {
    await dropBytes(page, scan, 'plane.las');
    await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  };
  await open();
  const saved = page.waitForEvent('download');
  await firePaletteAction(page, 'save session', 'Save session');
  const session = JSON.parse(readFileSync((await (await saved).path())!, 'utf8')) as Record<string, unknown>;
  Object.assign(session, {
    job: { project: 'Quay 7', client: 'Harbour Trust' },
    flightPath: { name: 'run3.csv', runs: [[500002, 4000002, 101, 500038, 4000028, 101], [500002, 4000028, 101, 500038, 4000002, 101]], skipped: 0, skippedLines: [] },
  });
  await page.goto('/?test=1');
  await open();
  await dropBytes(page, new TextEncoder().encode(JSON.stringify(session)), 'saved.olvsession');
  // Restoring shows two messages, and either can be the last. The path is on the scan when its dialog names it.
  await expect(page.getByText(/^(Session restored|run3\.csv: 4 positions)/).first()).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    await firePaletteAction(page, 'flight path', 'Show flight path');
    await expect(page.locator('.olv-flight-path-dialog [role="status"]')).toContainText('run3.csv: 4 positions in 2 parts, drawn in file order.', { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await page.locator('.olv-modal-actions button', { hasText: 'Close' }).click();

  const make = async (leaveOut: boolean) => {
    await firePaletteAction(page, 'create review package', 'Create review package');
    const dialog = page.getByRole('dialog', { name: 'Create review package' });
    const boxes = [dialog.getByRole('checkbox', { name: 'Job details (project and client)' }), dialog.getByRole('checkbox', { name: 'Flight path (run3.csv, 4 positions)' })];
    for (const b of boxes) await expect(b).toBeChecked({ timeout: 30_000 });
    const holds = dialog.getByText(/^The saved session is included/);
    await expect(holds).toContainText('It also holds the job details (project and client) and the flight path run3.csv with its 4 positions.');
    if (leaveOut) for (const b of boxes) await b.uncheck();
    if (leaveOut) await expect(holds).not.toContainText('It also holds');
    await dialog.getByRole('checkbox', { name: /^Picture of the current view/ }).check();
    await dialog.getByRole('button', { name: 'Create package' }).click();
    const preview = page.locator('.olv-review-panel');
    await expect(preview).toContainText('Preview of', { timeout: 60_000 });
    const text = await preview.innerText();
    const download = page.waitForEvent('download');
    await preview.getByRole('button', { name: /^Download/ }).click();
    const bytes = readFileSync((await (await download).path())!);
    await preview.getByRole('button', { name: /^Close/ }).first().click();
    await expect(preview).toHaveCount(0);
    const picture = await (await openReviewPackage(new Blob([bytes]))).readArtifact('views/overview.jpg');
    if (!picture.ok) throw new Error(picture.message);
    return { text, raw: bytes.toString('latin1'), orange: await pathPixels(page, picture.bytes) };
  };

  const without = await make(true);
  expect(without.text).toContain('The job details are left out: project and client.');
  expect(without.text).toContain('The flight path run3.csv is left out of the session and of the picture.');
  for (const t of ['Harbour Trust', 'Quay 7', 'run3.csv']) expect(without.raw).not.toContain(t);
  const kept = await make(false);
  expect(kept.text).toContain('It also holds the job details (project and client) and the flight path run3.csv with its 4 positions.');
  expect(kept.raw).toContain('Harbour Trust');
  expect(without.orange).toBe(0);
  expect(kept.orange).toBeGreaterThan(100);
});
