/**
 * An elevation raster beside a finished terrain. The terrain's own DEM package
 * is read back and gives no difference, a raster 1 m lower gives +1 m wherever
 * the camera is, one on another grid or in another system is refused with the
 * reason, and a cancelled read compares nothing, in the page and in the worker
 * that reads an ASCII grid. The file is never opened as a scan or an image.
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropBytes, geomFixtures } from './geomFixtures';
import { firePaletteAction, openAnalysePanel } from './helpers';
import { isBenignPageError } from './pageErrors';
import { COPC_FIXTURE } from './streamingFixtures';
import { boundaryText } from '../helpers/boundaryGeoJson';
import { elevationTiff } from '../helpers/elevationTiff';
import { NAVD88, UTM_13N } from '../helpers/esriWkt';
import { readGeoTiff } from '../helpers/geoTiffReader';
import { extractEntry, textOf } from '../helpers/zipReader';

const SURFACE = 'What the heights of the file show';
const STATUS = 'Reference terrain status';
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Open reference terrain' });
const status = (page: Page) => dialog(page).getByRole('status', { name: STATUS });
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const result = (page: Page) => dialog(page).getByRole('region', { name: 'Difference' });

interface Upload { readonly name: string; readonly mimeType: string; readonly buffer: Buffer }
const upload = (name: string, bytes: Uint8Array): Upload => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
const choose = (page: Page, ...files: Upload[]) => dialog(page).locator('input[type="file"]').setInputFiles(files);

async function analysedScan(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomAVert, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
}

async function openDialog(page: Page): Promise<void> {
  await firePaletteAction(page, 'open reference terrain', 'Open reference terrain');
  await expect(dialog(page)).toBeVisible({ timeout: 30_000 });
}

interface OwnRasters { readonly tif: Upload; readonly asc: Upload; readonly prj: Upload }

/** The rasters of the DEM package the page saves for the terrain on screen. */
async function ownRasters(page: Page): Promise<OwnRasters> {
  const [d] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.olv-export-product-btn')].find((b) => b.textContent === 'DEM package (ZIP)')!.click()),
  ]);
  const { readZipDirectory, readZipEntry } = await import('../../src/io/zipRead');
  const blob = new Blob([new Uint8Array(readFileSync((await d.path())!))]);
  const entries = await readZipDirectory(blob);
  const get = async (end: string): Promise<Upload> => {
    const e = entries.find((x) => x.name.endsWith(end))!;
    return upload(e.name.split('/').at(-1)!, await readZipEntry(blob, e));
  };
  return { tif: await get('-dtm.tif'), asc: await get('-dtm.asc'), prj: await get('-dtm.prj') };
}

/** The same grid as a raster of the page's own, with heights and place changed. */
function changed(own: Upload, o: { dz?: number; dx?: number; vertical?: number; horizontal?: number; pad?: number; items?: string } = {}): Upload {
  const t = readGeoTiff(new Uint8Array(own.buffer));
  const cell = t.pixelScale![0]!;
  const rows = Array.from({ length: t.height }, (_, r) => Array.from(t.samples.subarray(r * t.width, (r + 1) * t.width), (h) => (h === t.noData ? h : h + (o.dz ?? 0))));
  const pad = o.pad ?? 0;
  const empty = new Array<number>(t.width + 2 * pad).fill(t.noData!);
  const side = new Array<number>(pad).fill(t.noData!);
  const padded = [...new Array<number[]>(pad).fill(empty), ...rows.map((r) => [...side, ...r, ...side]), ...new Array<number[]>(pad).fill(empty)];
  return upload('lower.tif', elevationTiff({
    ...(o.items ? { items: o.items } : {}),
    rows: padded, rowsPerStrip: 7, noData: String(t.noData), horizontal: o.horizontal ?? 32613, vertical: o.vertical ?? 5703,
    place: [t.tiePoint![3]! + ((o.dx ?? 0) - pad) * cell, t.tiePoint![4]! - (t.height + pad) * cell, cell],
  }));
}

async function compare(page: Page): Promise<string> {
  await dialog(page).getByLabel(SURFACE).selectOption('dtm');
  await button(page, 'Compare').click();
  await expect(status(page)).toContainText('is compared', { timeout: 60_000 });
  return result(page).innerText();
}

type Pose = { position: number[]; target: number[] };
type TestApi = { __OLV_TEST_API__: { getCameraPose: () => Pose; applyCameraPose: (p: Pose) => void } };
const poseNow = (page: Page): Promise<Pose> => page.evaluate(() => (window as unknown as TestApi).__OLV_TEST_API__.getCameraPose());
async function moveCamera(page: Page): Promise<void> {
  const before = await poseNow(page);
  const step = Math.hypot(...before.position.map((v, i) => v - before.target[i]!)) / 3;
  const to = (p: number[]): number[] => [p[0]! + step, p[1]! + step, p[2]!];
  await page.evaluate((p) => (window as unknown as TestApi).__OLV_TEST_API__.applyCameraPose(p), { ...before, position: to(before.position), target: to(before.target) });
  // The target is written only when the glide ends, several drawn frames later.
  await expect.poll(async () => { const now = await poseNow(page); return Math.hypot(...now.target.map((v, i) => v - before.target[i]!)); }, { timeout: 30_000 }).toBeGreaterThan(step);
}

/** Hold the next read of file bytes until released. */
async function holdReads(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { releaseRead?: () => void };
    const original = Blob.prototype.arrayBuffer;
    let first = true;
    Blob.prototype.arrayBuffer = async function () {
      if (first) {
        first = false;
        await new Promise<void>((go) => { w.releaseRead = go; });
      }
      return original.call(this);
    };
  });
}
const held = (page: Page) => page.waitForFunction(() => typeof (window as unknown as { releaseRead?: () => void }).releaseRead === 'function');
const release = (page: Page) => page.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead());

test.describe('Open reference terrain', () => {
  test.slow();

  test('a terrain agrees with its own rasters, and a lower one gives the same +1 m from another view', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
    await analysedScan(page);
    const own = await ownRasters(page);

    await openDialog(page);
    await expect(status(page)).toHaveText('No file chosen.');
    await expect(button(page, 'Compare')).toBeDisabled();
    await choose(page, own.tif);
    await expect(status(page)).toHaveText(`${own.tif.name} is ready. No height has been read yet.`);
    const states = dialog(page).getByRole('region', { name: 'What the file states' });
    await expect(states).toContainText('GeoTIFF, float32 samples.');
    await expect(states).toContainText('32613');
    const blocks = dialog(page).getByRole('status', { name: 'What blocks the comparison' });
    await expect(blocks).toContainText('Surface:');
    await expect(button(page, 'Compare')).toBeDisabled();
    expect(await compare(page)).toContain('its support is unknown');
    await expect(status(page)).toContainText('mean difference 0.000 m over');
    await expect(blocks).toBeEmpty();

    // The text raster with its .prj, read in a worker.
    await choose(page, own.asc, own.prj);
    await expect(status(page)).toHaveText(`${own.asc.name} is ready. No height has been read yet.`);
    await compare(page);
    await expect(status(page)).toContainText('mean difference 0.000 m over');

    await choose(page, changed(own.tif, { dz: -1 }));
    await expect(status(page)).toHaveText('lower.tif is ready. No height has been read yet.');
    const first = await compare(page);
    await expect(status(page)).toContainText('mean difference 1.000 m over');
    const [saved] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), button(page, 'Save difference (ZIP)').click()]);
    expect(saved.suggestedFilename()).toBe('geom-a-minus-lower.zip');
    await expect(status(page)).toHaveText('Saved geom-a-minus-lower.zip.');
    const zip = new Uint8Array(readFileSync((await saved.path())!));
    const figures = JSON.parse(textOf(zip, 'figures.json'));
    expect(figures).toMatchObject({ terrain: { files: ['geom-a.las'], sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }, reference: { file: 'lower.tif', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }, coordinateSystem: { epsg: 32613 } });
    expect(figures.figures.all.mean).toBeCloseTo(1, 4);
    const raster = readGeoTiff(extractEntry(zip, 'difference.tif')!);
    const cells = Array.from(raster.samples).filter((v) => v !== raster.noData);
    expect(cells).toHaveLength(figures.cells.compared);
    for (const v of cells) expect(v).toBeCloseTo(1, 4);
    await button(page, 'Close').click();
    await expect(dialog(page)).toHaveCount(0);

    await moveCamera(page);
    await openDialog(page);
    await choose(page, changed(own.tif, { dz: -1 }));
    await expect(status(page)).toHaveText('lower.tif is ready. No height has been read yet.');
    expect(await compare(page)).toBe(first);
    await expect(page.locator('.olv-layer')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test('an ASCII grid with the .prj Esri software writes, one with no NODATA_value, and only the part under the terrain', async ({ page }) => {
    await analysedScan(page);
    const own = await ownRasters(page);
    const prj = upload(own.prj.name, new TextEncoder().encode(`${UTM_13N},${NAVD88}`));
    await openDialog(page);
    await choose(page, own.asc, prj);
    await expect(status(page)).toHaveText(`${own.asc.name} is ready. No height has been read yet.`);
    await expect(dialog(page).getByRole('region', { name: 'What the file states' })).toContainText('EPSG:5703');
    await expect(dialog(page).locator('.olv-reference-result')).toBeEmpty();
    expect(await compare(page)).toContain('Terrain built from:');
    await expect(status(page)).toContainText('mean difference 0.000 m over');
    const figures = (await status(page).innerText()).replace(own.asc.name, '');

    const unmarked = upload(own.asc.name, new TextEncoder().encode(own.asc.buffer.toString('latin1').replace(/^NODATA_value.*\n/im, '')));
    expect(unmarked.buffer.length).toBeLessThan(own.asc.buffer.length);
    await choose(page, unmarked, prj);
    await expect(status(page)).toContainText('is ready');
    await dialog(page).getByLabel(SURFACE).selectOption('dtm');
    await expect(dialog(page).getByRole('status', { name: 'What blocks the comparison' })).toContainText('Cells with no height:');
    await expect(button(page, 'Compare')).toBeDisabled();
    await dialog(page).getByLabel('How the file marks a cell with no height').selectOption({ label: '-9999 marks a cell with no height' });
    await compare(page);
    expect((await status(page).innerText()).replace(own.asc.name, '')).toBe(figures);

    await choose(page, changed(own.tif, { dz: -1, pad: 3 }));
    await expect(status(page)).toHaveText('lower.tif is ready. No height has been read yet.');
    await dialog(page).getByLabel('What to read').selectOption('crop');
    const read = await compare(page);
    await expect(status(page)).toContainText('mean difference 1.000 m over');
    expect(read).toContain('cells from column 3, row 3 of lower.tif');
  });

  test('a raster that does not match is refused with the reason', async ({ page }) => {
    await analysedScan(page);
    const own = await ownRasters(page);
    await openDialog(page);
    const blocks = dialog(page).getByRole('status', { name: 'What blocks the comparison' });
    for (const [file, reason] of [
      [changed(own.tif, { dx: 0.5 }), 'Cell edges:'],
      [changed(own.tif, { vertical: 5714 }), 'Height reference:'],
      [changed(own.tif, { horizontal: 32614 }), 'Coordinate system:'],
      [changed(own.tif, { items: '<Item name="SURFACE_POLICY">exclude-noise-7-18</Item>' }), 'Surface: The file states that its heights are from the top surface'],
      [upload('lower.tif', elevationTiff({ rows: [[1, 2], [3, 4]], horizontal: 32613, place: [readGeoTiff(new Uint8Array(own.tif.buffer)).tiePoint![3]!, readGeoTiff(new Uint8Array(own.tif.buffer)).tiePoint![4]! - 20, 10] })), 'it cannot be set'],
    ] as const) {
      await choose(page, file);
      await expect(status(page)).toHaveText('lower.tif is ready. No height has been read yet.');
      await dialog(page).getByLabel(SURFACE).selectOption('dtm');
      await expect(blocks).toContainText(reason);
      await expect(button(page, 'Compare')).toBeDisabled();
      expect(await button(page, 'Compare').getAttribute('title')).not.toBe('');
      await expect(dialog(page).locator('.olv-reference-result')).toBeEmpty();
    }
    await choose(page, upload('notes.asc', new TextEncoder().encode('not a grid\n')));
    await expect(status(page)).toContainText('notes.asc was not used.');
    await expect(button(page, 'Compare')).toBeDisabled();
    await expect(page.locator('.olv-layer')).toHaveCount(1);
  });

  test('a cancelled read compares nothing, and the same file can be compared after it', async ({ page }) => {
    await analysedScan(page);
    const own = await ownRasters(page);
    await openDialog(page);
    await choose(page, changed(own.tif, { dz: -1 }));
    await expect(status(page)).toHaveText('lower.tif is ready. No height has been read yet.');
    await dialog(page).getByLabel(SURFACE).selectOption('dtm');
    await holdReads(page);
    await button(page, 'Compare').click();
    await held(page);
    await expect(button(page, 'Cancel reading')).toBeFocused();
    await page.keyboard.press('Enter');
    await release(page);
    await expect(status(page)).toHaveText('Cancelled. Nothing was compared.');
    await expect(button(page, 'Compare')).toBeFocused();
    await expect(dialog(page).locator('.olv-reference-result')).toBeEmpty();
    await page.keyboard.press('Enter');
    await expect(status(page)).toContainText('mean difference 1.000 m over', { timeout: 60_000 });
  });

  test('cancelling ends the worker that reads an ASCII grid', async ({ page }) => {
    await analysedScan(page);
    const own = await ownRasters(page);
    await openDialog(page);
    const t = readGeoTiff(new Uint8Array(own.tif.buffer));
    const cell = t.pixelScale![0]!;
    // Nine million cells around the terrain, so the read is under way when it is cancelled.
    await page.evaluate(({ prj, x, y, cell: size }) => {
      const n = 3000;
      const line = `${new Array<string>(n).fill('1234.567').join(' ')}\n`;
      const header = `ncols ${n}\nnrows ${n}\nxllcorner ${x}\nyllcorner ${y}\ncellsize ${size}\nNODATA_value -9999\n`;
      const files = new DataTransfer();
      files.items.add(new File([header, ...new Array<string>(n).fill(line)], 'large.asc'));
      files.items.add(new File([prj], 'large.prj'));
      const input = document.querySelector<HTMLInputElement>('input[type="file"][accept*=".asc"]')!;
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    }, { prj: `${UTM_13N},${NAVD88}`, x: t.tiePoint![3]! - 100 * cell, y: t.tiePoint![4]! - (t.height + 100) * cell, cell });
    await expect(status(page)).toHaveText('large.asc is ready. No height has been read yet.');
    await dialog(page).getByLabel(SURFACE).selectOption('dtm');
    const started = page.waitForEvent('worker', { predicate: (w) => /referenceAscii/i.test(w.url()) });
    await button(page, 'Compare').click();
    const worker = await started;
    const ended = worker.waitForEvent('close');
    await expect(status(page)).toHaveText('Reading large.asc.');
    await button(page, 'Cancel reading').click();
    await ended;
    await expect(status(page)).toHaveText('Cancelled. Nothing was compared.');
    await expect(dialog(page).locator('.olv-reference-result')).toBeEmpty();
    await choose(page, own.asc, own.prj);
    await expect(status(page)).toContainText('is ready');
    await compare(page);
    await expect(status(page)).toContainText('mean difference 0.000 m over');
  });

  test('a terrain made from a part of the scan says so before a file is chosen', async ({ page }) => {
    await page.goto('/?test=1');
    await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
    await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
    await firePaletteAction(page, 'analyse by boundary', 'Analyse by boundary');
    const boundary = page.getByRole('dialog', { name: 'Analyse by boundary' });
    const [x, y] = [500_006.5, 4_100_006.5];
    await boundary.locator('input[type="file"]').setInputFiles(upload('pad.geojson', new TextEncoder().encode(boundaryText([[x, y], [x + 16, y], [x + 16, y + 16], [x, y + 16]], 32613))));
    await boundary.getByRole('button', { name: 'Run analysis', exact: true }).click();
    await expect(boundary.getByRole('status')).toContainText('North pad is analysed.', { timeout: 60_000 });
    await boundary.getByRole('button', { name: 'Close', exact: true }).last().click();
    await openDialog(page);
    await expect(status(page)).toHaveText('No file chosen.');
    await expect(dialog(page)).toContainText('Terrain points: Read from the source inside North pad: 256 points');
  });

  test('on a short phone the reason Compare waits is beside the button', async ({ page }) => {
    await analysedScan(page);
    const own = await ownRasters(page);
    await page.setViewportSize({ width: 360, height: 640 });
    await openDialog(page);
    await choose(page, changed(own.tif, { dx: 0.5 }));
    await expect(status(page)).toContainText('is ready');
    const why = dialog(page).locator('.olv-reference-why');
    await expect(why).toHaveText('Compare waits for: Surface, Cell edges. The reasons are listed above.');
    await expect(why).toBeInViewport({ ratio: 1 });
    await expect(button(page, 'Compare')).toBeInViewport({ ratio: 1 });
    await choose(page, own.tif);
    await expect(why).toHaveText('Compare waits for: Surface. The reasons are listed above.');
    await dialog(page).getByLabel(SURFACE).selectOption('dtm');
    await expect(why).toBeHidden();
    await expect(button(page, 'Compare')).toBeEnabled();
  });

  test('fits a phone, by keyboard, and gives the focus back', async ({ page }) => {
    await analysedScan(page);
    const own = await ownRasters(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const from = page.getByRole('button', { name: /^Theme:/ });
    await from.focus();
    await openDialog(page);
    await choose(page, own.tif);
    await expect(status(page)).toContainText('is ready');
    await dialog(page).getByLabel(SURFACE).selectOption('dtm');
    await button(page, 'Compare').focus();
    await page.keyboard.press('Enter');
    await expect(status(page)).toContainText('is compared', { timeout: 60_000 });
    const body = dialog(page).locator('.olv-reference-dialog');
    expect(await body.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    for (const name of ['Close', 'Cancel reading', 'Compare', 'Choose an elevation raster']) {
      const b = (await button(page, name).boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(390);
    }
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(from).toBeFocused();
  });
});
