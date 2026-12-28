import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { openToolPage } from './helpers';
import { hasFileStorage, holdFirstIndexBuild, lasGrid, littleMemory } from './largeLas';
import { isBenignPageError } from './pageErrors';
import { noteRow, notesOf, placeNote, savedNotes } from './placeNote';

/**
 * A note placed on the preview of a large LAS is kept when the open is
 * cancelled, and when the page is reloaded while the index is built. It is back
 * at its survey position once the file is opened again and confirmed. The page is
 * told it has almost no device memory, so a small file takes the route of a large
 * one, and the first index build of the tab waits until the open is cancelled,
 * so the preview stays on screen.
 */

const TITLE = 'Placed on the preview';

test('a note placed on the preview of a large LAS is back after a cancel and a second open', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  await littleMemory(page);
  await holdFirstIndexBuild(page);
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  test.skip(!(await hasFileStorage(page)), 'this browser gives the page no private file storage for the stream index');
  const bytes = await lasGrid(240);

  await dropBytes(page, bytes, 'large.las');
  const progress = page.locator('.olv-toast-text');
  await expect(progress).toContainText('Preview sample, building the full index', { timeout: 60_000 });
  await placeNote(page, TITLE);

  await page.getByRole('button', { name: 'Cancel loading' }).click();
  const message = page.locator('.olv-lasso-toast.olv-visible');
  await expect(message).toContainText('1 annotation placed on the preview of “large.las” is kept', { timeout: 30_000 });
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  const placed = await savedNotes(page);
  expect(placed).toHaveLength(1);

  await dropBytes(page, bytes, 'large.las');
  await expect(page.locator('.olv-confirm-body')).toContainText('It cannot be confirmed that this is the same file', { timeout: 90_000 });
  await page.getByRole('button', { name: 'Reapply', exact: true }).click();
  await openToolPage(page, 'Annotate');
  await expect(noteRow(page, TITLE)).toBeVisible({ timeout: 30_000 });
  await expect(progress).toBeHidden();
  expect(await savedNotes(page)).toEqual(placed);
  expect(errors).toEqual([]);
});

/** The session document of the stored copy of work on a preview; null while there is none. */
const storedPreviewWork = (page: Page): Promise<string | null> =>
  page.evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        const open = indexedDB.open('olv-recovery', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('entries', { keyPath: 'key' });
        open.onsuccess = () => {
          const get = open.result.transaction('entries', 'readonly').objectStore('entries').getAll();
          get.onsuccess = () => {
            open.result.close();
            resolve((get.result as Array<{ heldWork?: true; json: string }>).find((e) => e.heldWork)?.json ?? null);
          };
        };
        open.onerror = () => resolve(null);
      }),
  );

test('a note placed on the preview of a large LAS is offered back after a reload during the index build', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  await littleMemory(page);
  await holdFirstIndexBuild(page);
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  test.skip(!(await hasFileStorage(page)), 'this browser gives the page no private file storage for the stream index');
  const bytes = await lasGrid(240);

  await dropBytes(page, bytes, 'large.las');
  const progress = page.locator('.olv-toast-text');
  await expect(progress).toContainText('Preview sample, building the full index', { timeout: 60_000 });
  await placeNote(page, TITLE);
  await expect.poll(() => storedPreviewWork(page), { timeout: 20_000 }).not.toBeNull();
  await expect(progress).toContainText('Preview sample, building the full index');
  const placed = notesOf((await storedPreviewWork(page))!);
  expect(placed.map(([title]) => title)).toEqual([TITLE]);

  await page.reload();
  const notice = page.locator('.olv-recovery-notice');
  await expect(notice).toContainText('Session work is waiting for its scan: 1 annotation on large.las', { timeout: 20_000 });
  await dropBytes(page, bytes, 'large.las');
  await notice.getByRole('button', { name: 'Restore previous work' }).click({ timeout: 90_000 });
  await expect(page.locator('.olv-confirm-body')).toContainText('It cannot be confirmed that this is the same file', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Reapply', exact: true }).click();
  await openToolPage(page, 'Annotate');
  await expect(noteRow(page, TITLE)).toHaveCount(1, { timeout: 30_000 });
  await expect(progress).toBeHidden();
  expect(await savedNotes(page)).toEqual(placed);
  await expect.poll(() => storedPreviewWork(page), { timeout: 20_000 }).toBeNull();
  expect(errors).toEqual([]);
});
