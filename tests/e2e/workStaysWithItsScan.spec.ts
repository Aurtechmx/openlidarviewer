/**
 * Notes stay with the scan they were placed on: when that scan is removed while
 * a large LAS is indexed beside it, and when a file that opened as a sample
 * opens in full after a reload.
 */
import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { openToolPage, showWorkspaceMode, suppressOnboardingTour } from './helpers';
import { hasFileStorage, holdFirstIndexBuild, lasGrid, lasScatter, littleMemory, skipPointDraws } from './largeLas';
import { isBenignPageError } from './pageErrors';
import { noteRow, placeNote, savedNotes } from './placeNote';

const layerRow = (page: Page, name: string) => page.locator('.olv-layers-section .olv-layer', { hasText: name });

async function start(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  await suppressOnboardingTour(page);
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  test.skip(!(await hasFileStorage(page)), 'this browser gives the page no private file storage for the stream index');
  return errors;
}

/** Open a scan small enough to be loaded, and wait for its layer row. */
async function openSmall(page: Page, bytes: Uint8Array, name: string): Promise<void> {
  await dropBytes(page, bytes, name);
  await expect(layerRow(page, name)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.olv-toast-text')).toBeHidden({ timeout: 60_000 });
}

test('a note stays with its scan when that scan is removed while a large LAS is indexed', async ({ page }) => {
  test.setTimeout(240_000);
  await littleMemory(page);
  await holdFirstIndexBuild(page);
  const errors = await start(page);
  const first = await lasGrid(30);
  await openSmall(page, first, 'first.las');
  await placeNote(page, 'On the first scan');
  const placed = await savedNotes(page);
  expect(placed).toHaveLength(1);

  await dropBytes(page, await lasGrid(240, 520_000, 4_020_000), 'large.las');
  await expect(page.locator('.olv-toast-text')).toContainText('Preview sample, building the full index', { timeout: 60_000 });
  await showWorkspaceMode(page, 'data');
  await layerRow(page, 'first.las').getByRole('button', { name: /^Remove/ }).click({ timeout: 20_000 });
  // The preview stays, so the scan on screen is not closed and nothing is asked.
  await expect(layerRow(page, 'first.las')).toHaveCount(0);
  await expect(page.locator('.olv-confirm-body')).toHaveCount(0);
  await expect(page.locator('.olv-lasso-toast')).toContainText('1 annotation on “first.las” is kept.');
  await page.getByRole('button', { name: 'Cancel loading' }).click();
  await expect(page.locator('.olv-empty-title')).toBeVisible({ timeout: 30_000 });

  // The note is not on the next scan, and a saved session keeps it at its own place.
  await openSmall(page, await lasGrid(30, 510_000, 4_010_000), 'next.las');
  await expect(noteRow(page, 'On the first scan')).toHaveCount(0);
  expect(await savedNotes(page)).toEqual(placed);
  await openSmall(page, first, 'first.las');
  await expect(noteRow(page, 'On the first scan')).toHaveCount(1);
  expect(await savedNotes(page)).toEqual(placed);
  expect(errors).toEqual([]);
});

/** The file names of the copies kept for recovery. */
const journal = (page: Page): Promise<string[]> =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const open = indexedDB.open('olv-recovery', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('entries', { keyPath: 'key' });
        open.onsuccess = () => {
          const get = open.result.transaction('entries', 'readonly').objectStore('entries').getAll();
          get.onsuccess = () => {
            open.result.close();
            resolve((get.result as Array<{ fileName?: string }>).flatMap((e) => e.fileName ?? []));
          };
        };
        open.onerror = () => resolve([]);
      }),
  );

test('a note on the sample of a large LAS is offered back when the file opens in full after a reload', async ({ page }) => {
  test.setTimeout(480_000);
  await littleMemory(page);
  await skipPointDraws(page);
  // The browser reports too little storage for the index until the reload.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('olv-test-storage-free') !== null) return;
    Object.defineProperty(navigator.storage, 'estimate', { value: async () => ({ quota: 1_000_000, usage: 0 }), configurable: true });
  });
  const errors = await start(page);
  // More points than this device draws at once, so the sample leaves some out.
  const survey = { name: 'survey.las', mimeType: 'application/octet-stream', buffer: Buffer.from(await lasScatter(1_300_000)) };
  const pick = (): Promise<void> => page.locator('.olv-file-input').first().setInputFiles(survey);
  await pick();
  await expect(page.locator('.olv-lasso-toast-msg')).toContainText('Opened an even sample of 650,000 of the 1.3 million points in survey.las', { timeout: 120_000 });
  await placeNote(page, 'On the sample');
  const placed = await savedNotes(page);
  expect(placed).toHaveLength(1);
  await expect.poll(() => journal(page), { timeout: 20_000 }).toEqual(['survey.las']);

  await page.evaluate(() => sessionStorage.setItem('olv-test-storage-free', '1'));
  await page.reload();
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await pick();
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('This file matches your unsaved work: 1 annotation on survey.las', { timeout: 240_000 });
  await expect(page.locator('.olv-streaming-panel')).toBeVisible({ timeout: 60_000 });
  await notice.getByRole('button', { name: 'Restore previous work' }).click();
  await openToolPage(page, 'Annotate');
  await expect(noteRow(page, 'On the sample')).toBeVisible({ timeout: 60_000 });
  expect(await savedNotes(page)).toEqual(placed);
  expect(errors).toEqual([]);
});
