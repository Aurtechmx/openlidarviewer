/**
 * Report series: saved findings become one PDF with a page for each. The pages
 * are seen before the file is saved, the file holds the choices made, and the
 * camera, clip box, notes and undo history are the same afterwards, also when
 * the pages are stopped or cannot be drawn.
 */
import { test, expect, type Page } from '@playwright/test';
import { copyFileSync, readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { dropDenseGridUtmLas, firePaletteAction, openAnalysePanel, openClipAdvanced, openToolPage, waitForCameraSettled } from './helpers';
import { placeNote } from './placeNote';
import { pdfText } from './pdfText';
import { boundaryText } from '../helpers/boundaryGeoJson';
import { denseGround, multiNodeCopc } from '../helpers/multiNodeCopc';

const dialog = (page: Page) => page.locator('.olv-modal', { has: page.locator('.olv-series-dialog') });
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const row = (page: Page, title: string) => dialog(page).locator('.olv-series-item', { hasText: title });
const status = (page: Page) => dialog(page).locator('.olv-series-status');

type Api = { getCameraPose: () => unknown; getClipState: () => unknown; getMeasurementCount: () => number };
/**
 * What a series must leave as it is. The orbit controls rewrite the camera
 * position at every frame and move its last digits on their own, so positions
 * are read to a billionth of a unit.
 */
const sceneState = (page: Page) => page.evaluate(() => {
  const api = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
  const canvas = document.querySelector<HTMLCanvasElement>('.olv-canvas')!;
  return {
    pose: JSON.stringify(api.getCameraPose(), (_key, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : v)), clip: api.getClipState(), measurements: api.getMeasurementCount(), canvas: [canvas.width, canvas.height],
    notes: [...document.querySelectorAll('.olv-anno-panel .olv-ap-row')].map((r) => [r.className, r.textContent]),
  };
});

/** Open a scan in metres with a known vertical system. */
async function openScan(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await waitForCameraSettled(page);
}
/** Two notes at two places; the tool is put away after each, as its button would switch it off for the next. */
async function placeNotes(page: Page): Promise<void> {
  for (const title of ['Slope crack', 'Loose block']) {
    await placeNote(page, title);
    await page.keyboard.press('Escape');
  }
  await waitForCameraSettled(page);
}
async function openSeries(page: Page): Promise<void> {
  await firePaletteAction(page, 'report series', 'Report series (PDF)');
  await expect(dialog(page)).toBeVisible({ timeout: 20_000 });
}
const ready = (page: Page) => expect(button(page, 'Export PDF')).toBeEnabled({ timeout: 90_000 });
async function save(page: Page): Promise<{ bytes: Buffer; name: string }> {
  const download = page.waitForEvent('download');
  await button(page, 'Export PDF').click();
  const file = await download;
  const path = (await file.path())!;
  // The files are kept for looking at when a folder is named for them.
  if (process.env.OLV_SERIES_OUT) copyFileSync(path, `${process.env.OLV_SERIES_OUT}/${file.suggestedFilename()}`);
  return { bytes: readFileSync(path), name: file.suggestedFilename() };
}

test('two saved notes become a map to scale and a picture, in the order chosen, and the scene stays as it was', async ({ page }) => {
  test.setTimeout(240_000);
  await openScan(page);
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
  await placeNotes(page);
  const before = await sceneState(page);

  await openSeries(page);
  await expect(dialog(page).locator('.olv-series-item')).toHaveCount(2);
  // By keyboard: the second note goes first, and the focus stays on the row that moved.
  await row(page, 'Loose block').getByRole('button', { name: 'Move Loose block earlier' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page).locator('.olv-series-item').first()).toContainText('Loose block');
  await expect(row(page, 'Loose block').getByRole('button', { name: 'Move Loose block later' })).toBeFocused();
  await row(page, 'Loose block').getByRole('combobox').selectOption({ label: 'View when it was placed' });
  await dialog(page).getByLabel('Title', { exact: true }).fill('Quarry visit');
  await ready(page);
  await expect(status(page)).toHaveText(/^2 pages for 2 items, about \d+ MiB of memory to make\.$/);
  await expect(dialog(page).locator('.olv-pdfp-page')).toContainText('2');

  const { bytes, name } = await save(page);
  expect(name).toBe('Quarry-visit.pdf');
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2);
  const text = await pdfText(bytes);
  expect(text.indexOf('Loose block')).toBeLessThan(text.indexOf('Slope crack'));
  for (const part of ['1 / 2', '2 / 2', 'Not to scale. Do not measure distances on this page.', 'dense-grid-utm.las', 'Perspective view, not to scale', 'Map in plan, from the analysed ground surface']) expect(text).toContain(part);
  expect(text).toMatch(/1:\d/);
  // Coordinates and dates were not asked for.
  expect(text).not.toMatch(/500.?00\d\.\d\d|Last edited/);

  await button(page, 'Close').click();
  await expect(dialog(page)).toBeHidden();
  await waitForCameraSettled(page);
  expect(await sceneState(page)).toEqual(before);
  // The last step that can be undone is still the second note.
  await page.locator('body').press('ControlOrMeta+KeyZ');
  await expect(page.locator('.olv-anno-panel .olv-ap-row')).toHaveCount(1);
});

test('stopping the pages, or a picture that fails, makes no file and leaves the scene as it was', async ({ page }) => {
  test.setTimeout(240_000);
  await openScan(page);
  await placeNotes(page);
  await openToolPage(page, 'Clip box');
  const clip = page.locator('.olv-clip-panel');
  await clip.locator('label', { hasText: 'Clip the scan to this box' }).click();
  await openClipAdvanced(clip);
  await waitForCameraSettled(page);
  const before = await sceneState(page);
  expect((before.clip as { clip: unknown }).clip).not.toBeNull();
  // Each picture leaves the canvas through toBlob or a 2-D copy's toBlob; the switch holds or fails it there.
  await page.evaluate(() => {
    const w = window as unknown as { pictures: 'hold' | 'fail' | 'draw'; held: Array<() => void> };
    w.pictures = 'hold';
    w.held = [];
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, ...rest) {
      if (w.pictures === 'fail') { done(null); return; }
      if (w.pictures === 'hold') { w.held.push(() => { toBlob.call(this, done, ...rest); }); return; }
      toBlob.call(this, done, ...rest);
    };
  });
  const downloads: string[] = [];
  page.on('download', (d) => { downloads.push(d.suggestedFilename()); });

  await openSeries(page);
  await page.waitForFunction(() => (window as unknown as { held: unknown[] }).held.length > 0, undefined, { timeout: 60_000 });
  await button(page, 'Stop').click();
  await page.evaluate(() => { const w = window as unknown as { pictures: string; held: Array<() => void> }; w.pictures = 'fail'; for (const go of w.held.splice(0)) go(); });
  await expect(dialog(page).locator('.olv-series-reason')).toHaveText('Stopped. Press Make pages to go on.', { timeout: 30_000 });
  await expect(button(page, 'Export PDF')).toBeDisabled();

  await button(page, 'Make pages').click();
  await expect(dialog(page).locator('.olv-series-reason')).toContainText('could not be drawn', { timeout: 60_000 });
  await expect(button(page, 'Export PDF')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await waitForCameraSettled(page);
  expect(await sceneState(page)).toEqual(before);
  expect(downloads).toEqual([]);

  // The same choice works once pictures can be drawn, and the page says that a clip box hides points.
  await page.evaluate(() => { (window as unknown as { pictures: string }).pictures = 'draw'; });
  await openSeries(page);
  await ready(page);
  const text = await pdfText((await save(page)).bytes);
  expect(text).toContain('A clip box or a point filter was on');
  await button(page, 'Close').click();
  await waitForCameraSettled(page);
  expect(await sceneState(page)).toEqual(before);
});

/** Holds every picture where it leaves the canvas, until `letGo`. */
const holdPictures = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { hold: boolean; held: Array<() => void> };
  w.hold = true;
  w.held = [];
  const toBlob = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (done, ...rest) {
    if (w.hold) w.held.push(() => { toBlob.call(this, done, ...rest); }); else toBlob.call(this, done, ...rest);
  };
});
const letGo = (page: Page) => page.evaluate(() => { const w = window as unknown as { hold: boolean; held: Array<() => void> }; w.hold = false; for (const go of w.held.splice(0)) go(); });
const pictureHeld = (page: Page) => page.waitForFunction(() => (window as unknown as { held: unknown[] }).held.length > 0, undefined, { timeout: 60_000 });
const canvasSize = (page: Page) => page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>('.olv-canvas')!; return [c.width, c.height]; });

test('the view keeps its size when the dialog is closed during a picture and opened again', async ({ page }) => {
  test.setTimeout(240_000);
  await openScan(page);
  await placeNote(page, 'Slope crack');
  await page.keyboard.press('Escape');
  await waitForCameraSettled(page);
  const before = await canvasSize(page);
  await holdPictures(page);
  await openSeries(page);
  await pictureHeld(page);
  expect(await canvasSize(page)).not.toEqual(before);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await openSeries(page);
  // Time for the second build to ask for its picture while the first is still held.
  await page.waitForTimeout(3000);
  expect(await page.evaluate(() => (window as unknown as { held: unknown[] }).held.length)).toBe(1);
  await letGo(page);
  await ready(page);
  await button(page, 'Close').click();
  await expect.poll(() => canvasSize(page), { timeout: 10_000 }).toEqual(before);
});

test('a window resized during a picture gives the view its new size afterwards', async ({ page }) => {
  test.setTimeout(240_000);
  await openScan(page);
  await placeNote(page, 'Slope crack');
  await page.keyboard.press('Escape');
  await waitForCameraSettled(page);
  await holdPictures(page);
  await openSeries(page);
  await pictureHeld(page);
  await page.setViewportSize({ width: 1000, height: 640 });
  await page.waitForTimeout(500);
  await letGo(page);
  await ready(page);
  await button(page, 'Close').click();
  // The view draws at the screen's pixel ratio, up to 1.5.
  const ratio = await page.evaluate(() => Math.min(window.devicePixelRatio, 1.5));
  await expect.poll(() => page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>('.olv-canvas')!; return [c.width / c.clientWidth, c.height / c.clientHeight].map((r) => Math.round(r * 100) / 100); }), { timeout: 30_000 }).toEqual([ratio, ratio]);
});

test('a recorded view of a streamed scan shows the same points wherever the live camera looks', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles((await multiNodeCopc(undefined, denseGround())).file);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await waitForCameraSettled(page);
  await placeNote(page, 'Overview');
  await page.keyboard.press('Escape');
  await waitForCameraSettled(page);
  // The drawn pixels of each picture, read where it leaves its canvas.
  await page.evaluate(() => {
    const w = window as unknown as { lit: number[] };
    w.lit = [];
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, type, ...rest) {
      if (type === 'image/png' || type === undefined) {
        const d = this.getContext('2d')!.getImageData(0, 0, this.width, this.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (Math.max(d[i]!, d[i + 1]!, d[i + 2]!) > 50) n++;
        w.lit.push(n);
      }
      toBlob.call(this, done, type, ...rest);
    };
  });
  const lit = async (): Promise<number> => {
    await page.evaluate(() => { (window as unknown as { lit: number[] }).lit = []; });
    await openSeries(page);
    await ready(page);
    await button(page, 'Close').click();
    await waitForCameraSettled(page);
    return page.evaluate(() => (window as unknown as { lit: number[] }).lit[0]!);
  };
  type Pose = { position: number[]; target: number[] };
  type Camera = { getCameraPose: () => Pose; applyCameraPose: (p: Pose) => void; };
  const here = await lit();
  expect(here).toBeGreaterThan(500);
  const pose = await page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Camera }).__OLV_TEST_API__.getCameraPose());
  // Look on past the scan, so none of it is on screen.
  await page.evaluate((was) => {
    const d = [0, 1, 2].map((i) => was.position[i]! - was.target[i]!);
    (window as unknown as { __OLV_TEST_API__: Camera }).__OLV_TEST_API__.applyCameraPose({ ...was, target: was.position.map((v, i) => v + d[i]!) });
  }, pose);
  // The look target changes only when the turn ends, several drawn frames later.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Camera }).__OLV_TEST_API__.getCameraPose().target), { timeout: 30_000 }).not.toEqual(pose.target);
  await waitForCameraSettled(page);
  const away = await lit();
  if (process.env.OLV_SERIES_OUT) console.log(JSON.stringify({ here, away }));
  expect(away / here).toBeGreaterThan(0.95);
  expect(away / here).toBeLessThan(1.05);
});

test('fits a phone, with every control named and large enough to press', async ({ page }) => {
  test.setTimeout(180_000);
  await openScan(page);
  await placeNotes(page);
  await openSeries(page);
  await page.setViewportSize({ width: 375, height: 812 });
  const wide = await dialog(page).evaluate((d) => [...d.querySelectorAll<HTMLElement>('.olv-series-dialog *')].filter((e) => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className || e.tagName));
  expect(wide).toEqual([]);
  const move = (await row(page, 'Loose block').getByRole('button', { name: 'Move Loose block earlier' }).boundingBox())!;
  expect(Math.min(move.width, move.height)).toBeGreaterThanOrEqual(44);
  await expect(dialog(page).getByRole('tab', { name: 'Preview' })).toBeVisible();
  const unnamed = await dialog(page).evaluate((d) => [...d.querySelectorAll<HTMLInputElement>('input, select, button')].filter((e) => e.offsetParent && !(e.getAttribute('aria-label') || e.labels?.length || e.textContent?.trim())).length);
  expect(unnamed).toBe(0);
});

test('the zone summary of a boundary run is a page of its own, and is offered unticked to a review package', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles((await multiNodeCopc(undefined, denseGround())).file);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await firePaletteAction(page, 'analyze by boundary', 'Analyse by boundary');
  const boundary = page.locator('.olv-modal', { has: page.locator('.olv-boundary-dialog') });
  const [x, y, w] = [500_854, 4_649_854, 12];
  const ring = [[x, y], [x + w, y], [x + w, y + w], [x, y + w]] as const;
  await boundary.locator('input[type="file"]').setInputFiles({ name: 'field.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(boundaryText(ring, 32613, 'Field')) });
  await boundary.getByRole('button', { name: 'Run analysis', exact: true }).click();
  await expect(boundary.locator('[role="status"]')).toContainText('Field is analysed.', { timeout: 60_000 });
  const cells = /Cells\s+([\d,]+)/.exec(await boundary.locator('.olv-boundary-table').innerText())![1]!;
  await boundary.getByRole('button', { name: 'Close', exact: true }).click();
  await placeNote(page, 'Corner post');
  await page.keyboard.press('Escape');

  await openSeries(page);
  await expect(row(page, 'Zone: Field')).toBeVisible();
  await row(page, 'Corner post').getByRole('checkbox').uncheck();
  await ready(page);
  const { bytes } = await save(page);
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  const text = await pdfText(bytes);
  for (const part of ['Field', 'Zone summary, from the analysed ground surface', 'Cells inside', cells, 'Outline of the zone', '1 / 1']) expect(text).toContain(part);
  await button(page, 'Close').click();

  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  const zone = make.getByRole('checkbox', { name: /^Zone summary \(Field\)/ });
  await expect(zone).toBeVisible();
  await expect(zone).not.toBeChecked();
  await zone.check();
  await expect(make.getByRole('region', { name: 'What the zone summary holds' })).toContainText(cells);
});

test('two saved views with one name are told apart, and each can be chosen', async ({ page }) => {
  test.setTimeout(120_000);
  await openScan(page);
  await placeNote(page, 'Slope crack');
  await page.keyboard.press('Escape');
  await waitForCameraSettled(page);
  const names = page.locator('.olv-view-name');
  await page.locator('body').press('v');
  await page.locator('body').press('v');
  await expect(page.locator('.olv-view-row')).toHaveCount(2);
  await page.evaluate(() => { (document.querySelector('.olv-views')!.closest('details') as HTMLDetailsElement).open = true; });
  for (const i of [0, 1]) {
    await names.nth(i).fill('Pier');
    await names.nth(i).press('Enter');
  }
  await openSeries(page);
  const choice = row(page, 'Slope crack').getByRole('combobox');
  await expect(choice.locator('option', { hasText: 'Pier' })).toHaveText(['Saved view: Pier (1 of 2 with this name)', 'Saved view: Pier (2 of 2 with this name)']);
  for (const label of ['Saved view: Pier (1 of 2 with this name)', 'Saved view: Pier (2 of 2 with this name)']) {
    await choice.selectOption({ label });
    await expect(choice.locator('option:checked')).toHaveText(label);
    await ready(page);
  }
});
