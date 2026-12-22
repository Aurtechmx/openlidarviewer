import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type Worker } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { closeScanFromDock } from './helpers';

/**
 * A Draco-compressed PNTS tile opens with the decoder that ships in the app.
 * The page runs under its real Content-Security-Policy here (the production
 * preview), so this also shows the PNTS Draco chunk loads and its decoder
 * compiles and runs under it, and that loading it asks nothing of any other
 * origin. The fixture is written by scripts/gen-pnts-draco-fixture.mjs.
 */

const fixture = (): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL('../fixtures/tiny-draco.pnts', import.meta.url))));

test('a Draco-compressed PNTS tile opens, states its position step and requests nothing from another origin', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  const scripts: string[] = [];
  const policy: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (/^(data|blob):/.test(url)) return;
    if (new URL(url).origin !== origin) foreign.push(url);
    if (r.resourceType() === 'script' || url.endsWith('.js')) scripts.push(new URL(url).pathname);
  });
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) policy.push(m.text()); });
  await page.goto('/?test=1');
  const before = scripts.length;
  await dropBytes(page, fixture(), 'tiny-draco.pnts');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.olv-empty')).toBeHidden();
  await expect(page.locator('.olv-toast-error')).toHaveCount(0);

  const card = page.locator('.olv-project-card');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.olv-pc-row', { hasText: 'Points' }).locator('.olv-pc-value')).toHaveText('64');
  const step = card.locator('.olv-pc-row', { hasText: 'Draco position step' }).locator('.olv-pc-value');
  await expect(step).toHaveText(`${(3.5 / 16383).toPrecision(3)} m`);

  // The PNTS Draco decode arrives as its own chunk once the tile is dropped.
  expect(scripts.slice(0, before).some((p) => /pntsDracoDecode/.test(p))).toBe(false);
  expect(scripts.slice(before).some((p) => /pntsDracoDecode/.test(p))).toBe(true);
  expect(foreign).toEqual([]);
  expect(policy).toEqual([]);
});

test('a PNTS tile whose Draco header disagrees with POINTS_LENGTH is refused', async ({ page }) => {
  await page.goto('/?test=1');
  const bytes = fixture();
  // The stream starts after the 28-byte header and the feature-table JSON;
  // its int32 point count sits 11 bytes in.
  const ftJsonLength = new DataView(bytes.buffer).getUint32(12, true);
  new DataView(bytes.buffer).setInt32(28 + ftJsonLength + 11, 0x01000000, true);
  await dropBytes(page, bytes, 'bad-count-draco.pnts');
  const toast = page.locator('.olv-toast');
  await expect(toast).toHaveClass(/olv-toast-error/, { timeout: 20_000 });
  // A malformed file shows the general reason; the unit tests hold the detail.
  await expect(toast).toContainText('could not be read');
  await expect(page.locator('.olv-layer')).toHaveCount(0);
});

/**
 * Serve a tileset whose tile is the Draco fixture. The host is a public name,
 * as in tilesetOpen.spec.ts, and nothing leaves the route handler. With `child`
 * the root has one child tile, served once `child` resolves.
 */
async function serveDracoTileset(page: Page, child?: Promise<void>): Promise<string> {
  const base = 'https://tiles.example.com/draco';
  const files = new Map<string, { contentType: string; body: Uint8Array }>([
    [`${base}/tileset.json`, {
      contentType: 'application/json',
      body: new TextEncoder().encode(JSON.stringify({
        asset: { version: '1.1' },
        geometricError: 10,
        root: {
          // The fixture spans 3.5 x 3.5 x 0.315 m from the origin.
          boundingVolume: { box: [1.75, 1.75, 0.16, 2, 0, 0, 0, 2, 0, 0, 0, 0.5] },
          geometricError: 1,
          refine: 'ADD',
          content: { uri: 'root.pnts' },
          ...(child
            ? {
                children: [{
                  boundingVolume: { box: [1.75, 1.75, 0.16, 2, 0, 0, 0, 2, 0, 0, 0, 0.5] },
                  geometricError: 0,
                  content: { uri: 'child.pnts' },
                }],
              }
            : {}),
        },
      })),
    }],
    [`${base}/root.pnts`, { contentType: 'application/octet-stream', body: fixture() }],
    [`${base}/child.pnts`, { contentType: 'application/octet-stream', body: fixture() }],
  ]);
  await page.route('**://tiles.example.com/**', async (route) => {
    if (route.request().url().endsWith('/child.pnts')) await child;
    const file = files.get(route.request().url());
    if (!file) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({
      status: 200,
      contentType: file.contentType,
      headers: { 'access-control-allow-origin': '*' },
      body: Buffer.from(file.body),
    });
  });
  return `${base}/tileset.json`;
}

test('a streamed Draco tile decodes in a worker, and the worker closes with the scan', async ({ page }) => {
  test.setTimeout(90_000);
  const entry = await serveDracoTileset(page);
  const workers: string[] = [];
  const closed: string[] = [];
  page.on('worker', (w) => {
    workers.push(new URL(w.url()).pathname);
    w.on('close', () => closed.push(new URL(w.url()).pathname));
  });
  // The page's own resource timeline lists only what the main thread fetched.
  // Its default 250 entries fill before a scan opens, so it is enlarged first.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await page.locator('.olv-url-input').fill(entry);
  await page.locator('.olv-url-btn').click();
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });

  // The tile's position step reaches the Scan Report from the worker's decode.
  const report = page.locator('.olv-report');
  await expect(report).toContainText(`${(3.5 / 16383).toPrecision(3)} m, largest of the tiles decoded so far`, { timeout: 40_000 });
  await expect(page.locator('.olv-toast-error')).toHaveCount(0);

  // The decode ran in the Draco worker. The main thread fetched the worker
  // client and none of the decoder chunks (the decode step, and the chunk the
  // embedded decoder binary is bundled into).
  const dracoWorker = (p: string) => /pntsDracoWorker(?!Client)/.test(p);
  expect(workers.filter(dracoWorker)).toHaveLength(1);
  const pageScripts = await page.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname),
  );
  expect(pageScripts.some((p) => /pntsDracoWorkerClient/.test(p))).toBe(true);
  expect(pageScripts.filter((p) => /pntsDracoDecode|dracoDecoder|dracoQuantization/.test(p))).toEqual([]);

  // Closing the scan closes the layer's worker.
  await closeScanFromDock(page);
  await expect.poll(() => closed.filter(dracoWorker).length, { timeout: 15_000 }).toBe(1);
});

test('a Draco worker that dies is replaced, and the next tile decodes in the new one', async ({ page }) => {
  test.setTimeout(90_000);
  let serveChild = (): void => {};
  const entry = await serveDracoTileset(page, new Promise((resolve) => (serveChild = resolve)));
  const workers: Worker[] = [];
  page.on('worker', (w) => { if (/pntsDracoWorker(?!Client)/.test(w.url())) workers.push(w); });
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.goto('/');
  await page.locator('.olv-url-input').fill(entry);
  await page.locator('.olv-url-btn').click();
  await expect(page.locator('.olv-report')).toContainText('largest of the tiles decoded so far', { timeout: 40_000 });
  expect(workers).toHaveLength(1);

  // An error nothing catches ends the worker while it holds no tile.
  const closed = workers[0].waitForEvent('close');
  await workers[0].evaluate(() => { setTimeout(() => { throw new Error('stopped by the test'); }, 0); });
  await closed;
  serveChild();
  await expect.poll(() => workers.length, { timeout: 30_000 }).toBe(2);

  // The child tile reaches the scan, and the page never loaded the decoder.
  const points = page
    .locator('.olv-streaming-panel .olv-streaming-row')
    .filter({ has: page.locator('.olv-streaming-key', { hasText: /^Points$/ }) });
  await expect(points).toContainText('128 / Unknown', { timeout: 30_000 });
  const pageScripts = await page.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname),
  );
  expect(pageScripts.filter((p) => /pntsDracoDecode|dracoDecoder|dracoQuantization/.test(p))).toEqual([]);
  await expect(page.locator('.olv-toast-error')).toHaveCount(0);
});
