/**
 * Analyse by boundary: a GeoJSON polygon placed on an open COPC scan. A refused
 * file leaves the scan as it is, the preview reads nothing, a run gives the same
 * figures wherever the camera is and whatever the display holds, and a cancelled
 * one keeps the result before it. A dropped file stays in the dialog, a file
 * chosen again is read again, and a scan that is replaced takes its preview and
 * figures with it.
 */
import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COPC_FIXTURE } from './streamingFixtures';
import { dropTinyLas, waitForCameraSettled } from './helpers';
import { boundaryText } from '../helpers/boundaryGeoJson';
import { multiNodeCopc, recordsInBox } from '../helpers/multiNodeCopc';

const OTHER_CRS = fileURLToPath(new URL('../fixtures/las-laspy/simple_with_page.copc.laz', import.meta.url));
const box = (x: number, y: number, w: number, h = w) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as const;
const geojson = (text: string, name = 'pad.geojson') => ({ name, mimeType: 'application/geo+json', buffer: Buffer.from(text) });
/** 16 m square well inside the fixture, whose points sit on a 1 m lattice from 500000, 4100000. */
const PAD = geojson(boundaryText(box(500_006.5, 4_100_006.5, 16), 32613));

const dialog = (page: Page) => page.locator('.olv-modal', { has: page.locator('.olv-boundary-dialog') });
const status = (page: Page) => dialog(page).locator('[role="status"]');
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const figures = (page: Page) => dialog(page).locator('.olv-boundary-table').innerText();

type FileInput = string | { name: string; mimeType: string; buffer: Buffer };
async function openScan(page: Page, path: FileInput = COPC_FIXTURE): Promise<void> {
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(path);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
}
async function command(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+KeyK');
  await page.locator('.olv-palette-input').fill('analyze by boundary');
  await expect(page.locator('.olv-palette-row').first()).toContainText('Analyse by boundary');
  await page.keyboard.press('Enter');
}
async function openDialog(page: Page): Promise<void> {
  await command(page);
  await expect(dialog(page)).toBeVisible();
}
const choose = (page: Page, file: ReturnType<typeof geojson>) => dialog(page).locator('input[type="file"]').setInputFiles(file);

/** Count reads of the open file, and hold the next one when asked. */
async function watchReads(page: Page, hold = false): Promise<void> {
  await page.evaluate((h) => {
    const w = window as unknown as { reads: number; releaseRead?: () => void };
    const original = Blob.prototype.arrayBuffer;
    let first = h;
    w.reads = 0;
    Blob.prototype.arrayBuffer = async function () {
      if (!(this instanceof File)) w.reads++;
      if (first && !(this instanceof File)) {
        first = false;
        await new Promise<void>((release) => { w.releaseRead = release; });
      }
      return original.call(this);
    };
  }, hold);
}
const reads = (page: Page) => page.evaluate(() => (window as unknown as { reads: number }).reads);
const held = (page: Page) => page.waitForFunction(() => typeof (window as unknown as { releaseRead?: () => void }).releaseRead === 'function');
const release = (page: Page) => page.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead());

/**
 * What a boundary file must leave alone: the scan's name, the camera and the
 * measurements. The orbit controls rewrite the camera position at every frame,
 * so positions are read to a billionth of a unit.
 */
const sceneState = (page: Page) => page.evaluate(() => {
  const api = (window as unknown as { __OLV_TEST_API__: { getCameraPose: () => unknown; getMeasurementCount: () => number } }).__OLV_TEST_API__;
  const rounded = JSON.stringify(api.getCameraPose(), (_key, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : v));
  return { title: document.title, pose: rounded, measurements: api.getMeasurementCount() };
});
type Pose = { position: number[]; target: number[] };
const poseNow = (page: Page): Promise<Pose> => page.evaluate(() => (window as unknown as { __OLV_TEST_API__: { getCameraPose: () => Pose } }).__OLV_TEST_API__.getCameraPose());
/** Pan the camera by a third of its distance to the target, and check that it went there and stayed. */
async function pan(page: Page): Promise<void> {
  const before = await poseNow(page);
  const step = Math.hypot(...before.position.map((v, i) => v - before.target[i]!)) / 3;
  const moved = (p: number[]): number[] => [p[0]! + step, p[1]! + step, p[2]!];
  const wanted = { ...before, position: moved(before.position), target: moved(before.target) };
  await page.evaluate((pose) => (window as unknown as { __OLV_TEST_API__: { applyCameraPose: (p: unknown) => void } }).__OLV_TEST_API__.applyCameraPose(pose), wanted);
  await expect(async () => {
    const now = await poseNow(page);
    for (const k of ['position', 'target'] as const) {
      expect(Math.hypot(...now[k].map((v, i) => v - wanted[k][i]!))).toBeLessThan(step / 100);
      expect(Math.hypot(...now[k].map((v, i) => v - before[k][i]!))).toBeGreaterThan(step);
    }
  }).toPass({ timeout: 30_000 });
}

/** Per-node control of reads of the open file, by where the node's chunk starts. Set up before the page loads. */
async function controlNodes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { nodes: { hold: number[]; fail: number[]; waiting: Array<() => void> } };
    w.nodes = { hold: [], fail: [], waiting: [] };
    const { slice, arrayBuffer } = Blob.prototype;
    const starts = new WeakMap<Blob, number>();
    Blob.prototype.slice = function (...a: Parameters<Blob['slice']>) {
      const part = slice.apply(this, a);
      if (this instanceof File) starts.set(part, a[0] ?? 0);
      return part;
    };
    Blob.prototype.arrayBuffer = async function () {
      const at = starts.get(this) ?? -1;
      if (w.nodes.fail.includes(at)) throw new Error('disk error');
      if (w.nodes.hold.includes(at)) await new Promise<void>((go) => { w.nodes.waiting.push(go); });
      return arrayBuffer.call(this);
    };
  });
}
type NodeRules = { hold?: number[]; fail?: number[]; release?: boolean };
const setNodes = (page: Page, rules: NodeRules) => page.evaluate((o) => {
  const n = (window as unknown as { nodes: { hold: number[]; fail: number[]; waiting: Array<() => void> } }).nodes;
  if (o.hold) n.hold = o.hold;
  if (o.fail) n.fail = o.fail;
  if (o.release) for (const go of n.waiting.splice(0)) go();
}, rules);

/** Drop files on an element, as a drag from a file manager does. Returns whether the page marks itself as a drop target on the way. */
async function dropOn(page: Page, selector: string, files: ReadonlyArray<ReturnType<typeof geojson>>): Promise<boolean> {
  const dataTransfer = await page.evaluateHandle((list) => {
    const dt = new DataTransfer();
    for (const f of list) dt.items.add(new File([f.text], f.name));
    return dt;
  }, files.map((f) => ({ name: f.name, text: f.buffer.toString() })));
  await page.dispatchEvent('body', 'dragover', { dataTransfer });
  await page.dispatchEvent(selector, 'dragover', { dataTransfer });
  const marked = await page.evaluate(() => document.body.classList.contains('olv-dragging'));
  await page.dispatchEvent(selector, 'drop', { dataTransfer });
  return marked;
}

/** The state once the camera's opening glide has ended. */
async function settledState(page: Page): Promise<Awaited<ReturnType<typeof sceneState>>> {
  await waitForCameraSettled(page);
  return sceneState(page);
}

test.describe('Analyse by boundary', () => {
  test.slow();

  test('a refused boundary names the fault and leaves the scan untouched', async ({ page }) => {
    await openScan(page);
    await openDialog(page);
    await expect(status(page)).toHaveText('No boundary chosen.');
    await expect(button(page, 'Run analysis')).toBeDisabled();
    await expect(button(page, 'Run analysis')).toHaveAttribute('title', 'Choose a boundary file first.');
    const before = await settledState(page);
    await watchReads(page);
    const [a, b, c, d] = box(500_006.5, 4_100_006.5, 16);
    await choose(page, geojson(boundaryText([a!, c!, b!, d!], 32613), 'bow.geojson'));
    await expect(status(page)).toContainText('bow.geojson was not used. Feature 1: the polygon crosses or touches itself: the edge from vertex 1 to vertex 2 meets the edge from vertex 3 to vertex 4.');
    await choose(page, geojson(boundaryText(box(400_000, 4_000_000, 50), 32613), 'far.geojson'));
    await expect(status(page)).toContainText('far.geojson was not used. The boundary does not overlap this scan.');
    await choose(page, geojson(boundaryText(box(500_000, 4_100_000, 20), 32614), 'zone.geojson'));
    await expect(status(page)).toContainText(/zone\.geojson was not used\..*zone 14N.*zone 13N/);
    await choose(page, geojson('{"type":"Point","coordinates":[-105,37]}', 'point.geojson'));
    await expect(status(page)).toContainText('point.geojson was not used.');
    await expect(button(page, 'Run analysis')).toBeDisabled();
    expect(await reads(page)).toBe(0);
    await button(page, 'Close').click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready');
    await expect(page.locator('.olv-empty')).toBeHidden();
    expect(await sceneState(page)).toEqual(before);
  });

  test('previews without reading, runs, and gives the same figures after the camera moves during a run', async ({ page }) => {
    await openScan(page);
    await openDialog(page);
    await watchReads(page, true);
    await choose(page, PAD);
    await expect(status(page)).toHaveText('North pad is ready to run. Nothing has been read from the scan yet.');
    const facts = dialog(page).locator('.olv-boundary-facts');
    await expect(facts).toContainText('4 vertices in the file, 4 on the scan\'s grid.');
    await expect(facts).toContainText('projected to EPSG:32613 (UTM zone 13N)');
    await expect(facts).toContainText('0.25 m');
    await expect(facts).toContainText('1 node, 900 points');
    await expect(facts).toContainText('The scan states no height unit');
    await expect(dialog(page).getByRole('img', { name: /Plan of North pad/ })).toBeVisible();
    expect(await reads(page)).toBe(0);

    await button(page, 'Run analysis').click();
    await held(page);
    await expect(button(page, 'Cancel run')).toBeFocused();
    await release(page);
    await expect(status(page)).toHaveText('North pad is analysed. Its terrain is on the Analyse panel.', { timeout: 60_000 });
    await expect(button(page, 'Run analysis')).toBeFocused();
    const first = await figures(page);
    // 64 by 64 cells of 0.25 m, one return on the lattice point nearest each fourth centre.
    expect(first).toMatch(/Cells\s+4,096/);
    expect(first).toMatch(/Measured\s+256/);
    await expect(dialog(page).locator('.olv-boundary-table')).toBeInViewport();
    expect(first).toMatch(/Mean\s+\d+\.\d{3} m\s+\d+\.\d{3} m/);

    await watchReads(page, true);
    await button(page, 'Run analysis').click();
    await held(page);
    await pan(page);
    await release(page);
    await expect(status(page)).toHaveText('North pad is analysed. Its terrain is on the Analyse panel.', { timeout: 60_000 });
    expect(await figures(page)).toBe(first);
    await button(page, 'Close').click();
    await expect(page.locator('.olv-analyse-status')).toContainText('Read from the source inside North pad: 256 points');
    // Nobody drew this area, so the panel does not say so.
    await expect(page.locator('.olv-analyse-panel')).toContainText(/boundary area/i);
    await expect(page.locator('.olv-analyse-panel')).not.toContainText(/drawn area/i);
  });

  test('gives the same figures on a file of many nodes, whatever part of it the display holds', async ({ page }) => {
    // Three terrain runs pass 90 s together where the page is drawn in software.
    test.setTimeout(420_000);
    const scan = await multiNodeCopc();
    const square = [500_838.5, 4_649_838.5, 45] as const;
    const inside = recordsInBox(scan.records, square);
    const withheld = inside.filter((r) => r.withheld).length;
    // The display never gets one of the nodes with the most points inside. One
    // held read leaves a slot free: on slow frames only two nodes load at once.
    const missing = scan.offsets.get('2-1-1-0')!;
    await controlNodes(page);
    await page.goto('/?test=1');
    await setNodes(page, { hold: [missing] });
    await page.locator('.olv-file-input').first().setInputFiles(scan.file);
    const panel = page.locator('.olv-streaming-panel');
    await expect(panel).toContainText('20 / 21 requested nodes resident', { timeout: 90_000 });
    // Reads that start later go through; the one the display waits for stays held.
    await setNodes(page, { hold: [] });
    await openDialog(page);
    await choose(page, geojson(boundaryText(box(...square), 32613, 'Cone')));
    await expect(status(page)).toContainText('Cone is ready to run');
    const run = async (): Promise<string> => {
      await button(page, 'Run analysis').click();
      await expect(status(page)).toHaveText('Cone is analysed. Its terrain is on the Analyse panel.', { timeout: 120_000 });
      return figures(page);
    };
    const first = await run();
    await expect(panel).toContainText('20 / 21 requested nodes resident');
    const counts = `Read from the source inside Cone: ${inside.length.toLocaleString('en-US')} points, ${(inside.length - withheld).toLocaleString('en-US')} used, ${withheld} Withheld left out`;
    await expect(page.locator('.olv-analyse-status')).toContainText(counts);

    await setNodes(page, { release: true });
    await expect(panel).toContainText('21 / 21 requested nodes resident', { timeout: 90_000 });
    expect(await run()).toBe(first);

    await watchReads(page, true);
    await button(page, 'Run analysis').click();
    await held(page);
    await pan(page);
    await release(page);
    await expect(status(page)).toHaveText('Cone is analysed. Its terrain is on the Analyse panel.', { timeout: 120_000 });
    expect(await figures(page)).toBe(first);
    await expect(page.locator('.olv-analyse-status')).toContainText(counts);
  });

  test('a node that cannot be read gives a partial summary that names it, and a later run a complete one', async ({ page }) => {
    test.setTimeout(300_000);
    const scan = await multiNodeCopc();
    await controlNodes(page);
    await openScan(page, scan.file);
    await openDialog(page);
    await choose(page, geojson(boundaryText(box(500_838.5, 4_649_838.5, 45), 32613, 'Cone')));
    await expect(status(page)).toContainText('Cone is ready to run');
    await setNodes(page, { fail: [scan.offsets.get('2-1-1-0')!] });
    await button(page, 'Run analysis').click();
    await expect(status(page)).toHaveText('Cone is analysed in part: some of the scan could not be read. The summary covers only what was read.', { timeout: 120_000 });
    await expect(dialog(page).getByRole('heading', { name: 'Partial summary' })).toBeVisible();
    await expect(dialog(page).getByRole('list', { name: 'Parts of the scan that were not read' }).getByRole('listitem')).toHaveText(['node 2-1-1-0 could not be read: disk error']);
    await expect(dialog(page)).toContainText(/\d+ of the \d+ nodes this boundary needs were read/);
    const partial = await figures(page);
    await setNodes(page, { fail: [] });
    await button(page, 'Run analysis').click();
    await expect(status(page)).toHaveText('Cone is analysed. Its terrain is on the Analyse panel.', { timeout: 120_000 });
    await expect(dialog(page).getByRole('list', { name: 'Parts of the scan that were not read' })).toHaveCount(0);
    expect(await figures(page)).not.toBe(partial);
  });

  test('a file dropped on the dialog is read there and never opened as a scan', async ({ page }) => {
    await openScan(page);
    await openDialog(page);
    const before = await settledState(page);
    expect(await dropOn(page, '.olv-boundary-dialog .olv-review-dialog-field', [PAD])).toBe(false);
    await expect(status(page)).toHaveText('North pad is ready to run. Nothing has been read from the scan yet.');
    await expect(dialog(page).locator('.olv-boundary-file-name')).toHaveText('pad.geojson');
    await dropOn(page, '.olv-boundary-dialog', [PAD, PAD]);
    await expect(status(page)).toHaveText('2 files were dropped and one is read at a time. Drop one.');
    await expect(button(page, 'Run analysis')).toBeDisabled();
    await dropOn(page, '.olv-modal', [geojson('LASF', 'other.las')]);
    await expect(status(page)).toContainText('other.las was not used.');
    await page.waitForTimeout(1000);
    await expect(page.locator('.olv-toast', { hasText: /geojson|other\.las/ })).toHaveCount(0);
    await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready');
    expect(await sceneState(page)).toEqual(before);
  });

  test('choosing the same file again reads it again', async ({ page, browserName }, info) => {
    await openScan(page);
    await openDialog(page);
    const path = info.outputPath('site.geojson');
    // In Chrome the browser itself decides whether a chosen file raises a change; the test tool's own setter always does.
    const pick = async (): Promise<void> => {
      if (browserName !== 'chromium') { await dialog(page).locator('input[type="file"]').setInputFiles(path); return; }
      const cdp = await page.context().newCDPSession(page);
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.olv-boundary-dialog input[type="file"]' });
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [path] });
      await cdp.detach();
    };
    writeFileSync(path, boundaryText(box(500_006.5, 4_100_006.5, 16), 32613, 'First'));
    await pick();
    await expect(status(page)).toContainText('First is ready to run');
    writeFileSync(path, boundaryText(box(500_010.5, 4_100_010.5, 8), 32613, 'Edited'));
    await pick();
    await expect(status(page)).toContainText('Edited is ready to run');
    await button(page, 'Run analysis').click();
    await expect(status(page)).toContainText('Edited is analysed.', { timeout: 60_000 });
    expect(await figures(page)).toMatch(/Cells\s+1,024/);
  });

  for (const shown of ['a preview', 'a finished summary']) {
    test(`replacing the scan clears ${shown} and says to open the dialog again`, async ({ page }) => {
      await openScan(page);
      await openDialog(page);
      await choose(page, PAD);
      await expect(status(page)).toContainText('is ready to run');
      if (shown === 'a finished summary') {
        await button(page, 'Run analysis').click();
        await expect(status(page)).toContainText('North pad is analysed.', { timeout: 60_000 });
      } else await button(page, 'Choose a GeoJSON file').focus();
      await dropTinyLas(page);
      await expect(status(page)).toHaveText(/^The scan was closed or replaced, or its coordinate system changed.*Close this dialog and open it again on the open scan\.$/, { timeout: 30_000 });
      await expect(dialog(page).locator('.olv-boundary-facts, .olv-boundary-table, .olv-boundary-figure')).toHaveCount(0);
      await expect(dialog(page).locator('.olv-boundary-file-name')).toHaveText('');
      for (const name of ['Run analysis', 'Choose a GeoJSON file']) {
        await expect(button(page, name)).toBeDisabled();
        await expect(button(page, name)).toHaveAttribute('title', 'Close this dialog and open it again on the open scan.');
      }
      await expect(button(page, 'Close')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog(page)).toBeHidden();
    });
  }

  test('a scan whose coordinate system uses Esri names takes a boundary', async ({ page }) => {
    const wkt = 'PROJCS["WGS_1984_UTM_Zone_13N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-105.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0],AUTHORITY["EPSG","32613"]]';
    await openScan(page, (await multiNodeCopc(wkt)).file);
    await openDialog(page);
    await choose(page, geojson(boundaryText(box(500_838.5, 4_649_838.5, 45), 32613, 'Cone')));
    await expect(status(page)).toContainText('Cone is ready to run');
  });

  test('Cancel and closing both stop the read and keep the result before it', async ({ page }) => {
    await openScan(page);
    await openDialog(page);
    await choose(page, PAD);
    await button(page, 'Run analysis').click();
    await expect(status(page)).toContainText('North pad is analysed.', { timeout: 60_000 });
    const before = await figures(page);
    await watchReads(page, true);
    await button(page, 'Run analysis').click();
    await held(page);
    await page.keyboard.press('Enter'); // Cancel run holds the focus.
    await release(page);
    await expect(status(page)).toHaveText('Analysis of North pad cancelled.');
    await expect(button(page, 'Run analysis')).toBeFocused();
    expect(await figures(page)).toBe(before);
    await watchReads(page, true);
    await page.keyboard.press('Enter');
    await held(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await release(page);
    await expect(page.locator('.olv-analyse-status')).toContainText('Read from the source inside North pad: 256 points');
  });

  test('a scan in another coordinate system is refused before the dialog', async ({ page }) => {
    await openScan(page, OTHER_CRS);
    await command(page);
    await expect(page.getByText(/A boundary file is placed on scans in a WGS 84 UTM zone/)).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
  });

  test('fits a phone, by keyboard alone, and gives the focus back', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openScan(page);
    // A control outside the dialog, focused before the palette opens.
    await page.evaluate(() => {
      const from = [...document.querySelectorAll('button')].find((e) => !e.disabled && e.checkVisibility())!;
      from.id = 'focus-from';
      from.focus();
    });
    await openDialog(page);
    await choose(page, PAD);
    await expect(status(page)).toContainText('is ready to run');
    const card = (await dialog(page).boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(390);
    const wide = await dialog(page).locator('.olv-boundary-dialog').evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(wide).toBeLessThanOrEqual(1);
    for (const name of ['Close', 'Run analysis']) {
      const b = (await button(page, name).boundingBox())!;
      expect(b.y + b.height).toBeLessThanOrEqual(844);
    }
    await button(page, 'Run analysis').focus();
    await page.keyboard.press('Enter');
    await expect(status(page)).toContainText('North pad is analysed.', { timeout: 60_000 });
    expect(await dialog(page).locator('.olv-boundary-dialog').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('#focus-from')).toBeFocused();
  });
});
