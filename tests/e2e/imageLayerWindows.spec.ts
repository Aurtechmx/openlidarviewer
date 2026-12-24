import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { firePaletteAction, waitForCameraSettled, waitForLoadIdle } from './helpers';
import { tiledTiff, type TiledTiffSpec } from '../helpers/tiledTiff';

/**
 * A GeoTIFF over the size of one texture is drawn in windows of the tiles in
 * view. The image here is a checkerboard whose cells do not line up with the
 * windows. It is turned 8 degrees and lies north of the scan.
 */

interface Api {
  getCameraPose(): { position: number[]; target: number[] };
  applyCameraPose(p: { position: [number, number, number]; target: [number, number, number] }): void;
  projectToClient(p: { x: number; y: number; z: number }): { x: number; y: number } | null;
  rendererMemory(): { textures: number; attributes: number };
}
const PX = 0.01;
const [COS, SIN] = [Math.cos(Math.PI / 22.5), Math.sin(Math.PI / 22.5)];
/** The image's top-left corner in scene units, and its map position: the scan's origin is E 500000, N 4000000. */
const [X0, Y0] = [-20, 45];
const CELL = 100;
const GREYS = [200, 90];
const wide: TiledTiffSpec = {
  width: 8448,
  height: 1024,
  tile: 256,
  value: (x, y) => GREYS[(Math.floor(x / CELL) + Math.floor(y / CELL)) % 2]!,
  transform: [PX * COS, PX * SIN, 500000 + X0, PX * SIN, -PX * COS, 4000000 + Y0],
  epsg: 32613,
};
/** Scene position of an image pixel corner. */
const at = (col: number, row: number): [number, number] => [X0 + PX * (COS * col + SIN * row), Y0 + PX * (SIN * col - COS * row)];

const row = (page: Page, name: string) => page.locator('.olv-image-layer', { hasText: name });
const memory = (page: Page) => page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.rendererMemory());

const imageWorkers = (page: Page): number => page.workers().filter((w) => w.url().includes('imageTileWorker')).length;

/**
 * Look down on image pixel (col, row) from `height` scene units. The pose read
 * back differs from the one asked for in the last digits on every frame, so
 * the wait allows a tenth of a millimetre.
 */
async function lookAt(page: Page, col: number, r: number, height: number): Promise<void> {
  await lookDown(page, at(col, r), height);
}

async function lookDown(page: Page, [x, y]: readonly [number, number], height: number): Promise<void> {
  await page.evaluate(({ x: px, y: py, h }) => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.applyCameraPose({ position: [px, py - h / 100, h], target: [px, py, 0] }), { x, y, h: height });
  await expect.poll(() => page.evaluate(({ px, py, h }) => {
    const p = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.getCameraPose();
    return Math.max(...[px, py - h / 100, h].map((v, i) => Math.abs(p.position[i]! - v)), ...[px, py, 0].map((v, i) => Math.abs(p.target[i]! - v)));
  }, { px: x, py: y, h: height }), { timeout: 30_000 }).toBeLessThan(1e-4);
}

async function openScan(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomA, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await waitForLoadIdle(page);
  await waitForCameraSettled(page);
}

/** Answers https://data.example.org by range with `bytes`, or with `refuse()` when it gives a status. Returns the requests seen. */
async function serve(page: Page, bytes: Uint8Array, refuse: () => number | null = () => null): Promise<string[]> {
  const asked: string[] = [];
  await page.context().route('https://data.example.org/**', async (route) => {
    const headers = await route.request().allHeaders();
    asked.push(`${route.request().method()} ${headers.range ?? ''}`);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range, if-match', 'access-control-expose-headers': 'Content-Range, Accept-Ranges, Content-Length, ETag', 'accept-ranges': 'bytes', etag: '"1"' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const status = refuse();
    if (status !== null) return route.fulfill({ status, headers: cors });
    if (route.request().method() === 'HEAD') return route.fulfill({ status: 200, headers: { ...cors, 'content-length': String(bytes.length) } });
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(headers.range ?? '')!.map(Number) as [number, number, number];
    return route.fulfill({ status: 206, headers: { ...cors, 'content-range': `bytes ${from}-${to}/${bytes.length}` }, body: Buffer.from(bytes.subarray(from, to + 1)) });
  });
  return asked;
}

async function openRemote(page: Page): Promise<void> {
  await firePaletteAction(page, 'remote image', 'Open remote image layer');
  await page.getByRole('textbox', { name: 'Web address of the GeoTIFF' }).fill('https://data.example.org/ortho.tif');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(row(page, 'Image from data.example.org')).toBeVisible({ timeout: 30_000 });
}

/** The canvas alone, as RGBA, at scene points on the image plane. */
async function colours(page: Page, points: ReadonlyArray<readonly [number, number]>): Promise<number[][]> {
  const shot = await canvasShot(page);
  return page.evaluate(async ({ b64, points, z }) => {
    const api = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
    const rect = document.querySelector('canvas.olv-canvas')!.getBoundingClientRect();
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const k = bmp.width / rect.width;
    return points.map(([x, y]) => {
      const s = api.projectToClient({ x, y, z })!;
      return Array.from(g.getImageData(Math.floor((s.x - rect.x) * k), Math.floor((s.y - rect.y) * k), 1, 1).data.subarray(0, 3));
    });
  }, { b64: shot.toString('base64'), points, z: Z });
}

/** Waits until every window in view is drawn. */
async function loaded(page: Page, name: string): Promise<void> {
  await expect(row(page, name).locator('.olv-image-layer-detail')).toContainText('drawn in windows at', { timeout: 30_000 });
  await expect(row(page, name).locator('.olv-image-layer-status')).toHaveText('', { timeout: 30_000 });
}

/** The height the viewer gives the image: the scan spans 0.5 to 1 in scene units, and the image lies 1 % of that span below it. */
const Z = 0.5 - 0.01 * 0.5;

/** The canvas without the panels over it. */
async function canvasShot(page: Page): Promise<Buffer> {
  await page.evaluate(() => {
    document.body.style.visibility = 'hidden';
    (document.querySelector('canvas.olv-canvas') as HTMLElement).style.visibility = 'visible';
  });
  const shot = await page.locator('canvas.olv-canvas').screenshot();
  await page.evaluate(() => {
    document.body.style.visibility = '';
    (document.querySelector('canvas.olv-canvas') as HTMLElement).style.visibility = '';
  });
  return shot;
}

/**
 * Compares the canvas with the image. Every screen pixel inside the image's
 * outline and away from a cell border must show its cell's grey, so a gap
 * between windows, a window out of place and a pixel not drawn all count.
 */
async function compare(page: Page): Promise<{ compared: number; wrong: number; first: string }> {
  const shot = await canvasShot(page);
  // The camera looks almost straight down, so a plane point reaches the screen by a projective map fixed by four points.
  const known = [[0, 0], [wide.width, 0], [wide.width, wide.height], [0, wide.height]].map(([c, r]) => ({ c: c!, r: r!, p: at(c!, r!) }));
  return page.evaluate(
    async ({ b64, known, z, size, cell, greys }) => {
      const api = (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__;
      const rect = document.querySelector('canvas.olv-canvas')!.getBoundingClientRect();
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bmp.width, bmp.height);
      const g = canvas.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      const { data } = g.getImageData(0, 0, bmp.width, bmp.height);
      const k = bmp.width / rect.width;
      // Screen to image pixel: eight unknowns, solved by elimination from the four corners.
      const m = known.flatMap(({ c, r, p }) => {
        const s = api.projectToClient({ x: p[0]!, y: p[1]!, z })!;
        const [x, y] = [((s.x - rect.x) * k) / 1000, ((s.y - rect.y) * k) / 1000];
        return [[x, y, 1, 0, 0, 0, -c * x, -c * y, c], [0, 0, 0, x, y, 1, -r * x, -r * y, r]];
      });
      for (let i = 0; i < 8; i++) {
        const pivot = m.slice(i).reduce((best, row, j) => (Math.abs(row[i]!) > Math.abs(m[best]![i]!) ? i + j : best), i);
        [m[i], m[pivot]] = [m[pivot]!, m[i]!];
        for (let j = 0; j < 8; j++) {
          if (j === i) continue;
          const f = m[j]![i]! / m[i]![i]!;
          for (let q = i; q < 9; q++) m[j]![q]! -= f * m[i]![q]!;
        }
      }
      const h = m.map((row, i) => row[8]! / row[i]!);
      const toImage = (x: number, y: number): [number, number] => {
        const w = h[6]! * x + h[7]! * y + 1;
        return [(h[0]! * x + h[1]! * y + h[2]!) / w, (h[3]! * x + h[4]! * y + h[5]!) / w];
      };
      let compared = 0;
      let wrong = 0;
      let first = '';
      for (let y = 0; y < bmp.height; y++) {
        for (let x = 0; x < bmp.width; x++) {
          const [c, r] = toImage((x + 0.5) / 1000, (y + 0.5) / 1000);
          const [c2, r2] = toImage((x + 1.5) / 1000, (y + 0.5) / 1000);
          const edge = 3 * Math.max(1, Math.hypot(c2 - c, r2 - r));
          if (c < edge || r < edge || c > size[0]! - edge || r > size[1]! - edge) continue;
          const [ic, ir] = [Math.floor(c / cell), Math.floor(r / cell)];
          if (Math.min(c - ic * cell, (ic + 1) * cell - c, r - ir * cell, (ir + 1) * cell - r) < edge) continue;
          const want = greys[(ic + ir) % 2]!;
          const o = (y * bmp.width + x) * 4;
          compared += 1;
          if (Math.max(...[0, 1, 2].map((i) => Math.abs(data[o + i]! - want))) > 1) {
            wrong += 1;
            first ||= `screen ${x}, ${y}: ${data[o]},${data[o + 1]},${data[o + 2]}, wanted ${want} (image ${c.toFixed(1)}, ${r.toFixed(1)})`;
          }
        }
      }
      return { compared, wrong, first };
    },
    { b64: shot.toString('base64'), known, z: Z, size: [wide.width, wide.height], cell: CELL, greys: GREYS },
  );
}

test('a large tiled image pans without seams, and closing it releases its textures, buffers and worker', async ({ page }) => {
  test.setTimeout(240_000);
  await openScan(page);
  const before = await memory(page);
  await dropBytes(page, tiledTiff(wide).bytes, 'wide.tif');
  await expect(row(page, 'wide.tif')).toContainText('8,448 × 1,024 px', { timeout: 60_000 });
  await expect(row(page, 'wide.tif')).toContainText('drawn in windows');

  // Each step moves the window edges to another part of a screen pixel.
  for (let i = 0; i < 6; i++) {
    await lookAt(page, 1200 + i * 910.37, 500 + i * 7.3, 5 + i * 1.7);
    await loaded(page, 'wide.tif');
    const seen = await compare(page);
    expect(seen.compared).toBeGreaterThan(50_000);
    expect(seen, `step ${i}: ${seen.first}`).toMatchObject({ wrong: 0 });
  }
  const open = await memory(page);
  expect(open.textures).toBeGreaterThan(before.textures + 4);
  expect(imageWorkers(page)).toBe(1);

  await row(page, 'wide.tif').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.olv-image-layer')).toHaveCount(0);
  await expect.poll(() => memory(page)).toEqual(before);
  await expect.poll(() => imageWorkers(page)).toBe(0);
});

test('an image from a web address is requested only after Open, by range, and is named by its host', async ({ page }) => {
  test.setTimeout(180_000);
  const { bytes } = tiledTiff({ ...wide, width: 1024, height: 512, transform: [0.05, 0, 500000, 0, -0.05, 4000025] });
  const asked = await serve(page, bytes);
  await openScan(page);
  await firePaletteAction(page, 'remote image', 'Open remote image layer');
  const field = page.getByRole('textbox', { name: 'Web address of the GeoTIFF' });
  await expect(field).toBeFocused();
  await field.fill('https://192.168.0.5/ortho.tif');
  await page.keyboard.press('Enter');
  await expect(page.locator('.olv-remote-image-status')).toContainText('private');
  await field.fill('https://data.example.org/key123/ortho.tif?token=abc');
  await page.waitForTimeout(300);
  expect(asked).toEqual([]);
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  const layer = row(page, 'Image from data.example.org');
  await expect(layer).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.olv-remote-image-dialog')).toHaveCount(0);
  await loaded(page, 'Image from data.example.org');
  expect(asked.filter((a) => a.startsWith('GET')).every((a) => /bytes=\d+-\d+/.test(a))).toBe(true);
  const kept = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage, page: document.body.textContent }));
  expect(kept).not.toMatch(/key123|token=abc/);
  await layer.getByRole('button', { name: 'Remove' }).click();
  const total = asked.length;
  await page.waitForTimeout(500);
  expect(asked).toHaveLength(total);
});

const picture = JSON.parse(readFileSync('tests/fixtures/image-tiles/cells.json', 'utf8')) as { width: number; height: number; cell: number; transform: number[]; files: Record<string, number[][]> };

for (const name of ['jpeg-ycbcr-1024.tif', 'webp-rgba-256.tif']) {
  test(`${name}: the browser draws the colours GDAL reads, and leaves transparent parts open`, async ({ page }) => {
    test.setTimeout(180_000);
    await serve(page, readFileSync(`tests/fixtures/image-tiles/${name}`));
    await openScan(page);
    const { cell, width, height, transform: t } = picture;
    const middle = (col: number, r: number): [number, number] => [t[0]! - 500000 + t[1]! * col, t[3]! - 4000000 + t[5]! * r];
    const cells = picture.files[name]!;
    const points = cells.map((_, i) => middle(((i % (width / cell)) + 0.5) * cell, (Math.floor(i / (width / cell)) + 0.5) * cell));
    const view = async (): Promise<number[][]> => {
      await lookDown(page, middle(width / 2, height / 2), 22);
      return colours(page, points);
    };
    const open = await view();
    await openRemote(page);
    await lookDown(page, middle(width / 2, height / 2), 22);
    await loaded(page, 'Image from data.example.org');
    const drawn = await view();
    const off = cells.map(([r, g, b, a = 255], i) => Math.max(...(a === 0 ? open[i]! : [r!, g!, b!]).map((v, k) => Math.abs(v - drawn[i]![k]!))));
    expect(cells.some((c) => c[3] === 0)).toBe(name.startsWith('webp'));
    expect(Math.max(...off), `differences by cell: ${off.join(' ')}`).toBeLessThanOrEqual(2);
  });
}

test('a host that starts to refuse is named as the cause, and Retry reads again without a camera move', async ({ page }) => {
  test.setTimeout(180_000);
  // The whole image is drawn from an overview, so a closer one needs windows not read yet.
  const { bytes } = tiledTiff({ ...wide, overviews: [4, 8] });
  let status: number | null = null;
  const asked = await serve(page, bytes, () => status);
  await openScan(page);
  await openRemote(page);
  const layer = row(page, 'Image from data.example.org');
  await lookAt(page, 4224, 512, 90);
  await expect(layer.locator('.olv-image-layer-detail')).toContainText('drawn in windows at 1:', { timeout: 30_000 });
  await loaded(page, 'Image from data.example.org');
  status = 403;
  await lookAt(page, 1200, 500, 5);
  await expect(layer.locator('.olv-image-layer-status')).toContainText('data.example.org refused the request.', { timeout: 30_000 });
  await expect(layer.locator('.olv-image-layer-status')).not.toContainText('CORS');
  status = null;
  await waitForCameraSettled(page);
  const before = asked.length;
  // Read in the same turn as the click, before any frame can be drawn.
  const said = await layer.evaluate((el) => {
    [...el.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!.click();
    return el.querySelector('.olv-image-layer-status')!.textContent;
  });
  expect(said).toBe('Loading the image for this view.');
  await loaded(page, 'Image from data.example.org');
  expect(asked.length).toBeGreaterThan(before);
  await expect(layer.locator('.olv-image-layer-detail')).toContainText('at full detail');
});

test('the remote image dialog and the layer row fit a phone', async ({ page }) => {
  test.setTimeout(120_000);
  await openScan(page);
  await page.setViewportSize({ width: 375, height: 740 });
  await firePaletteAction(page, 'remote image', 'Open remote image layer');
  const dialog = page.getByRole('dialog', { name: 'Open remote image layer' });
  await expect(dialog).toBeVisible();
  for (const part of [dialog, dialog.getByRole('textbox'), dialog.getByRole('button', { name: 'Open', exact: true })]) {
    const box = (await part.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect(box.y + box.height).toBeLessThanOrEqual(740);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
