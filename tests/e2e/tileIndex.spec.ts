import { test, expect as baseExpect, type Locator, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { firePaletteAction, waitForLoadIdle } from './helpers';
import { isBenignPageError } from './pageErrors';
import { noteRow, placeNote } from './placeNote';

/**
 * A local tile index: the tiles of a .vpc file are listed from their headers,
 * and one ready tile opens as the scan. Before that, nothing is requested from
 * the network, no whole file is read and no worker is given a message.
 */

/** The dialog and its reader load on first use, which a busy machine can take several seconds over. */
const expect = baseExpect.configure({ timeout: 30_000 });

const fixture = (name: string): Buffer => readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
const NORTH = fixture('terrain-access-utm.las'); // 900 points, EPSG:32613
const COPC = fixture('copc/terrain-access-utm.copc.laz'); // the same 900 points
const OTHER_ZONE = fixture('evlr-crs-utm15.las'); // 400 points, EPSG:6344
const PLAIN = fixture('tiny.las'); // 12 points, no coordinate system

interface Entry { readonly href: string; readonly properties?: Record<string, unknown>; readonly title?: string }
const manifest = (entries: Record<string, Entry>): Buffer => Buffer.from(JSON.stringify({
  type: 'FeatureCollection',
  features: Object.entries(entries).map(([id, e]) => ({ type: 'Feature', id, title: e.title, properties: e.properties ?? {}, assets: { data: { href: e.href } } })),
}));
const INDEX = manifest({
  north: { href: './north.las', properties: { 'pc:count': 900, 'proj:epsg': 32613, 'proj:bbox': [500000, 4100000, 198.802, 500029, 4100029, 201.198] } },
  nested: { href: 'tiles/nested.copc.laz' },
  zone15: { href: 'zone15.las' },
  recount: { href: 'recount.las', properties: { 'pc:count': 13 }, title: '<img src=x onerror="window.__olvInjected=1">' },
  remote: { href: 'https://example.com/remote.laz' },
  climb: { href: '%2e%2e/climb.las' },
});
const FILES: Record<string, Buffer> = { 'site.vpc': INDEX, 'north.las': NORTH, 'zone15.las': OTHER_ZONE, 'recount.las': PLAIN };

/** Count whole-file reads and worker messages, the two things a point decode needs. */
async function watchDecodes(page: Page): Promise<() => Promise<{ reads: number; messages: number }>> {
  await page.addInitScript(() => {
    const seen = { reads: 0, messages: 0 };
    (window as unknown as { __olvDecodes: typeof seen }).__olvDecodes = seen;
    const read = Blob.prototype.arrayBuffer;
    // A slice is a Blob, so only a read of a whole File is counted.
    File.prototype.arrayBuffer = function (this: File) { seen.reads++; return read.call(this); };
    const stream = Blob.prototype.stream;
    File.prototype.stream = function (this: File) { seen.reads++; return stream.call(this); };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) { seen.messages++; return (post as (...a: unknown[]) => void).apply(this, args); } as typeof post;
  });
  return () => page.evaluate(() => ({ ...(window as unknown as { __olvDecodes: { reads: number; messages: number } }).__olvDecodes }));
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  return errors;
}

async function dropFiles(page: Page, files: Record<string, Buffer>): Promise<void> {
  const dataTransfer = await page.evaluateHandle((list) => {
    const dt = new DataTransfer();
    for (const [name, b64] of list) dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name));
    return dt;
  }, Object.entries(files).map(([name, b]) => [name, b.toString('base64')] as const));
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

async function start(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

const dialogOf = (page: Page): Locator => page.getByRole('dialog', { name: 'Tile index' });
const row = (dialog: Locator, id: string): Locator => dialog.locator('.olv-ti-table tbody tr', { has: dialog.page().getByRole('button', { name: id, exact: true }) });
const pick = (dialog: Locator, id: string): Locator => dialog.getByRole('button', { name: id, exact: true });
const layers = (page: Page): Locator => page.locator('.olv-layer');

test('a dropped index lists its tiles from their headers, and one opens', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  const decodes = await watchDecodes(page);
  await start(page);
  // The dialog's own code is loaded first, so any later request is the index's doing.
  await firePaletteAction(page, 'tile index', 'Open tile index');
  const dialog = dialogOf(page);
  await expect(dialog.getByRole('status').first()).toHaveText('No index chosen.');
  await expect(dialog.getByRole('button', { name: 'Open tile' })).toBeDisabled();
  await page.waitForLoadState('networkidle');
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const before = await decodes();

  await dropFiles(page, FILES);
  await expect(dialog.getByRole('status').first()).toHaveText('1 of 6 tiles ready. 5 not ready.');
  for (const [id, state, points] of [
    ['north', 'Ready', '900'], ['nested', 'File missing', ''], ['zone15', 'Other coordinate system', '400'],
    ['recount', 'Differs from the index', '12'], ['remote', 'Reference refused', ''], ['climb', 'Reference refused', ''],
  ] as const) {
    await expect(row(dialog, id).locator('td')).toHaveText([state, points]);
  }
  await expect(dialog).toContainText('Ready: 1, from 1 file whose headers declare 900 points. Not ready: 5.');

  // Untrusted text stays text, and a refused reference offers no link.
  await pick(dialog, 'recount').click();
  await expect(dialog.locator('.olv-ti-facts')).toContainText('<img src=x onerror=');
  await expect(dialog.locator('.olv-ti-notes')).toContainText('the index states 13, the header 12');
  expect(await page.evaluate(() => (window as unknown as { __olvInjected?: number }).__olvInjected)).toBeUndefined();
  await pick(dialog, 'remote').click();
  await expect(dialog.getByRole('button', { name: /^Link/ })).toBeHidden();
  await expect(dialog.getByRole('button', { name: 'Open tile' })).toBeDisabled();
  await expect(dialog.locator('.olv-ti-why')).toContainText('Only a ready tile opens. The reference is an address');

  // A missing tile is linked by hand.
  await pick(dialog, 'nested').click();
  await dialog.getByLabel('File for the selected tile').setInputFiles({ name: 'moved.laz', mimeType: '', buffer: COPC });
  await expect(row(dialog, 'nested').locator('td')).toHaveText(['Ready', '900']);
  await expect(dialog.locator('.olv-ti-facts')).toContainText('moved.laz (linked by hand)');

  // Search, by state.
  await dialog.getByRole('searchbox').fill('refused');
  await expect(dialog.locator('.olv-ti-table tbody tr')).toHaveCount(2);
  await dialog.getByRole('searchbox').fill('');

  expect(requests).toEqual([]);
  expect(await decodes()).toEqual(before);
  await expect(layers(page)).toHaveCount(0);

  // The keyboard selects a tile, and its rectangle follows.
  await pick(dialog, 'north').focus();
  await page.keyboard.press('Enter');
  await expect(pick(dialog, 'north')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('.olv-ti-map rect.is-selected title')).toHaveText('north: Ready');
  await dialog.getByRole('button', { name: 'Open tile' }).click();
  await expect(dialog).toBeHidden();
  await expect(layers(page)).toHaveCount(1, { timeout: 60_000 });
  await expect(layers(page)).toContainText('north.las');
  const after = await decodes();
  expect(after.messages).toBeGreaterThan(before.messages);
  expect(requests.filter((u) => !u.startsWith(new URL(page.url()).origin) && !u.startsWith('blob:'))).toEqual([]);
  expect(errors).toEqual([]);
});

test('switching tiles goes through the close prompt, and declining keeps the scan and its note', async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await start(page);
  await dropFiles(page, { 'site.vpc': manifest({ a: { href: 'a.las' }, twin: { href: './a.las' }, b: { href: 'b.copc.laz' } }), 'a.las': NORTH, 'b.copc.laz': COPC });
  const dialog = dialogOf(page);
  await pick(dialog, 'a').click();
  await dialog.getByRole('button', { name: 'Open tile' }).click();
  await expect(layers(page)).toHaveCount(1, { timeout: 60_000 });
  await waitForLoadIdle(page);
  await placeNote(page, 'Kept note');

  await firePaletteAction(page, 'tile index', 'Open tile index');
  await expect(row(dialog, 'a').locator('td').first()).toHaveText('Ready, open');
  await expect(dialog.getByRole('status').first()).toHaveText('3 of 3 tiles ready.');
  // Both tiles that name the open file are open.
  await expect(row(dialog, 'twin').locator('td').first()).toHaveText('Ready, open');
  const open = dialog.getByRole('button', { name: 'Open tile' });
  for (const id of ['a', 'twin']) {
    await pick(dialog, id).click();
    await expect(dialog.locator('.olv-ti-why')).toHaveText('This tile is open.');
    await expect(open).toBeDisabled();
  }
  // A request on an unavailable button does nothing.
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('status').first()).toHaveText('3 of 3 tiles ready.');

  // Declined by keyboard, the focus comes back to the button.
  await pick(dialog, 'b').click();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('status').first()).toHaveText('b was not opened. The open scan was kept.');
  await expect(open).toBeFocused();
  await expect(open).toBeEnabled();
  await expect(layers(page)).toHaveCount(1);
  await expect(layers(page)).toContainText('a.las');
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(noteRow(page, 'Kept note')).toHaveCount(1);

  await firePaletteAction(page, 'tile index', 'Open tile index');
  await pick(dialog, 'b').click();
  await dialog.getByRole('button', { name: 'Open tile' }).click();
  await page.locator('.olv-modal .olv-confirm-ok').click();
  await expect(dialog).toBeHidden();
  // The open scan is b, and only b.
  await firePaletteAction(page, 'tile index', 'Open tile index');
  await expect(row(dialog, 'b').locator('td').first()).toHaveText('Ready, open', { timeout: 60_000 });
  await expect(row(dialog, 'a').locator('td').first()).toHaveText('Ready');
  await expect(noteRow(page, 'Kept note')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a tile whose file changes on disk is not opened, before or during the close prompt', async ({ page }, info) => {
  test.setTimeout(150_000);
  const root = info.outputPath('changing');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'site.vpc'), manifest({ a: { href: 'a.las' }, b: { href: 'b.las' }, c: { href: 'c.las' } }));
  writeFileSync(join(root, 'a.las'), NORTH);
  writeFileSync(join(root, 'b.las'), NORTH);
  writeFileSync(join(root, 'c.las'), NORTH);
  await start(page);
  await firePaletteAction(page, 'tile index', 'Open tile index');
  const dialog = dialogOf(page);
  await dialog.getByLabel('Folder that holds the index').setInputFiles(root);
  await expect(row(dialog, 'a').locator('td').first()).toHaveText('Ready');
  await pick(dialog, 'a').click();
  await dialog.getByRole('button', { name: 'Open tile' }).click();
  await expect(layers(page)).toHaveCount(1, { timeout: 60_000 });
  await waitForLoadIdle(page);
  await placeNote(page, 'Kept note');
  await firePaletteAction(page, 'tile index', 'Open tile index');

  const status = dialog.getByRole('status').first();
  /** Opening `id` was refused: the status fits what the row shows, and the scan is still a. */
  const refused = async (id: string): Promise<void> => {
    await expect(status).toHaveText(/The open scan was kept\.$/);
    const state = await row(dialog, id).locator('td').first().textContent();
    if (state === 'Unreadable') {
      await expect(status).toHaveText(`${id} was not opened. The file could not be read. It may have moved or changed; choose it again. The open scan was kept.`);
      await expect(row(dialog, id).locator('td').last()).toHaveText('');
    } else {
      await expect(status).toHaveText(`${id} changed after its header was read. The tile shows the new header; check it, then open it. The open scan was kept.`);
      await expect(row(dialog, id).locator('td').last()).toHaveText('12');
    }
    await expect(layers(page)).toHaveCount(1);
    await expect(layers(page)).toContainText('a.las');
  };
  await expect(status).toHaveText(/ready/);
  await pick(dialog, 'b').click();
  writeFileSync(join(root, 'b.las'), PLAIN);
  await dialog.getByRole('button', { name: 'Open tile' }).click();
  await refused('b');

  await pick(dialog, 'c').click();
  await dialog.getByRole('button', { name: 'Open tile' }).click();
  const accept = page.locator('.olv-modal .olv-confirm-ok');
  await expect(accept).toBeVisible();
  writeFileSync(join(root, 'c.las'), PLAIN);
  await accept.click();
  await refused('c');
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(noteRow(page, 'Kept note')).toHaveCount(1);
});

test('a close route that does not load keeps the scan, says so, and works on a second request', async ({ page, browserName }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await start(page);
  await dropFiles(page, { 'site.vpc': manifest({ a: { href: 'a.las' }, b: { href: 'b.las' } }), 'a.las': NORTH, 'b.las': PLAIN });
  const dialog = dialogOf(page);
  const open = dialog.getByRole('button', { name: 'Open tile' });
  await pick(dialog, 'a').click();
  await open.click();
  await expect(layers(page)).toHaveCount(1, { timeout: 60_000 });
  await waitForLoadIdle(page);
  const guard = /closeScanGuard/;
  let blocked = 0;
  await page.route(guard, (route) => { blocked++; return route.abort(); });
  await firePaletteAction(page, 'tile index', 'Open tile index');
  await pick(dialog, 'b').click();
  await open.click();
  const failed = 'The open scan could not be closed, so b was not opened. Try again. If that fails too, save your session and reload the page.';
  await expect(dialog.getByRole('status').first()).toHaveText(failed);
  expect(blocked).toBeGreaterThan(0);
  await expect(layers(page)).toContainText('a.las');
  await expect(open).toBeEnabled();
  expect(errors).toEqual([]);

  await page.unroute(guard);
  await open.click();
  // Some versions of Chromium and WebKit replay a failed import until the page is reloaded.
  // The dialog can close between the two reads; the next poll then sees it closed.
  const result = async (): Promise<string> => {
    if (!await dialog.isVisible()) return 'opened';
    return await dialog.getByRole('status').first().textContent({ timeout: 1000 }).catch(() => '') ?? '';
  };
  await expect.poll(result).toMatch(/^opened$|could not be closed/);
  if (browserName !== 'firefox' && await result() !== 'opened') {
    await expect(layers(page)).toContainText('a.las');
    return;
  }
  await expect(dialog).toBeHidden();
  await expect(layers(page)).toContainText('b.las', { timeout: 60_000 });
  await expect(layers(page)).toHaveCount(1);
});

test('a folder resolves nested tiles by path, and a second index is refused with the first kept', async ({ page }, info) => {
  test.setTimeout(90_000);
  const root = info.outputPath('survey');
  for (const [path, bytes] of [['site.vpc', INDEX], ['tiles/nested.copc.laz', COPC], ['north.las', NORTH], ['other/north.las', PLAIN]] as const) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }
  await start(page);
  await firePaletteAction(page, 'tile index', 'Open tile index');
  const dialog = dialogOf(page);
  await dialog.getByLabel('Folder that holds the index').setInputFiles(root);
  await expect(row(dialog, 'nested').locator('td')).toHaveText(['Ready', '900']);
  await expect(row(dialog, 'north').locator('td')).toHaveText(['Ready', '900']);
  // Two tiles hold the same bounds and points, in two files.
  await expect(dialog).toContainText('Ready: 2, from 2 files whose headers declare 1,800 points.');

  await dialog.getByLabel('Index and tile files').setInputFiles({ name: 'deep.vpc', mimeType: '', buffer: Buffer.from('['.repeat(100_000)) });
  await expect(dialog.getByRole('status').first()).toHaveText(/^deep\.vpc: The index nests more than 64 levels deep\..* The index shown is unchanged\.$/);
  await expect(row(dialog, 'nested').locator('td')).toHaveText(['Ready', '900']);
});

test('two tiles with one name, size, time and header open one after the other, also after the folder is chosen again', async ({ page }, info) => {
  test.setTimeout(150_000);
  const root = info.outputPath('twins');
  const recoded = Buffer.from(NORTH);
  recoded[recoded.length - 1] = recoded[recoded.length - 1]! ^ 1;
  for (const [path, bytes] of [['site.vpc', manifest({ a: { href: 'a/tile.las' }, b: { href: 'b/tile.las' } })], ['a/tile.las', NORTH], ['b/tile.las', recoded]] as const) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
    utimesSync(join(root, path), 1_700_000_000, 1_700_000_000);
  }
  await start(page);
  await firePaletteAction(page, 'tile index', 'Open tile index');
  const dialog = dialogOf(page);
  const choose = (): Promise<void> => dialog.getByLabel('Folder that holds the index').setInputFiles(root);
  const states = (): Locator => dialog.locator('.olv-ti-table tbody td:nth-child(2)');
  await choose();
  await expect(dialog).toContainText('Ready: 2, from 2 files whose headers declare 1,800 points.');
  await pick(dialog, 'a').click();
  await dialog.getByRole('button', { name: 'Open tile' }).click();
  await expect(layers(page)).toHaveCount(1, { timeout: 60_000 });
  await waitForLoadIdle(page);

  await firePaletteAction(page, 'tile index', 'Open tile index');
  await expect(states()).toHaveText(['Ready, open', 'Ready']);
  await choose();
  await expect(dialog.getByRole('status').first()).toHaveText('2 of 2 tiles ready.');
  await expect(states()).toHaveText(['Ready, open', 'Ready']);
  await pick(dialog, 'b').click();
  await dialog.getByRole('button', { name: 'Open tile' }).click();
  await expect(dialog).toBeHidden();
  await waitForLoadIdle(page);
  await firePaletteAction(page, 'tile index', 'Open tile index');
  await expect(states()).toHaveText(['Ready', 'Ready, open'], { timeout: 60_000 });
});

test('a long index shows 200 rows at a time, and fits a phone', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 375, height: 812 });
  await start(page);
  await dropFiles(page, { 'long.vpc': manifest(Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`tile-${i}-${'x'.repeat(40)}`, { href: i === 0 ? 'north.las' : `t${i}.las` }]))), 'north.las': NORTH });
  const dialog = dialogOf(page);
  const rows = dialog.locator('.olv-ti-table tbody tr');
  await expect(rows).toHaveCount(200);
  await dialog.getByRole('button', { name: 'Show more tiles' }).click();
  await expect(rows).toHaveCount(400);
  await expect(rows.nth(200).getByRole('button')).toBeFocused();
  await dialog.getByRole('button', { name: 'Show more tiles' }).click();
  await expect(rows).toHaveCount(450);
  await expect(dialog.getByRole('button', { name: 'Show more tiles' })).toBeHidden();
  const size = await dialog.evaluate((d) => ({
    over: d.scrollWidth - d.clientWidth, body: document.documentElement.scrollWidth - window.innerWidth,
    small: [...d.querySelectorAll<HTMLElement>('button')].filter((b) => b.offsetParent !== null && !b.classList.contains('olv-modal-x') && b.getBoundingClientRect().height < 43.5).map((b) => b.textContent),
  }));
  expect(size).toEqual({ over: 0, body: 0, small: [] });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
