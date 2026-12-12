import { readFileSync } from 'node:fs';
import { test, expect, type Page, type BrowserContext, type Route } from '@playwright/test';
import { COPC_FIXTURE } from './streamingFixtures';
import { dropDenseGridUtmLas, openToolPage, waitForLoadIdle } from './helpers';

/**
 * tests/e2e/catalogOpenOwnership.spec.ts
 *
 * A Planetary Computer pick signs its tile before it opens. A newer open
 * takes over while that signing is pending, and the older pick's late reply
 * must not reach the screen:
 *
 * - A late signed URL for result A, after result B opened, does not replace B
 *   and starts no request for A's tile.
 * - The same after a local file opened instead of B.
 * - A late signing failure for A, after B opened, shows no error toast.
 * - A signing failure for A while B is still streaming leaves B's progress
 *   toast and its Cancel button in place.
 *
 * The unit-level rules are pinned in tests/pcCatalogOpen.test.ts and
 * tests/openOwnership.test.ts. The catalogue, the signing endpoint and the
 * blob host are routed locally; no request reaches Planetary Computer.
 */

const ORIGIN = 'https://example.blob.core.windows.net';
const BYTES = readFileSync(COPC_FIXTURE);

const features = ['Denver A', 'Boulder B'].map((title, i) => ({
  type: 'Feature',
  id: `sample-${i}`,
  bbox: [-106, 39, -104, 41],
  properties: { title, datetime: '2019-08-15T00:00:00Z', 'proj:epsg': 26913 },
  geometry: { type: 'Polygon', coordinates: [[[-106, 39], [-104, 39], [-104, 41], [-106, 41], [-106, 39]]] },
  assets: { data: { href: `${ORIGIN}/tiles/${i}.copc.laz`, type: 'application/vnd.laszip' } },
}));
const hrefOf = (i: number): string => features[i]!.assets.data.href;

async function routeSearch(context: BrowserContext): Promise<void> {
  await context.route('**/api/stac/v1/search**', (r) => r.fulfill({ json: { type: 'FeatureCollection', features, links: [] } }));
}

/**
 * Hold every signing reply until the test releases it by href. A reply to a
 * request the page already aborted has nowhere to go, so its fulfil is dropped.
 */
async function holdSigning(context: BrowserContext, failFor: string | null = null) {
  const held = new Map<string, () => void>();
  await context.route('**/api/sas/v1/sign**', async (r) => {
    const href = new URL(r.request().url()).searchParams.get('href')!;
    await new Promise<void>((resolve) => held.set(href, resolve));
    const reply = href === failFor
      ? r.fulfill({ status: 503, body: 'Temporary local test failure' })
      : r.fulfill({ json: { href: `${href}?sig=fixture` } });
    await reply.catch(() => {});
  });
  return held;
}

/** Serve the COPC fixture with byte ranges for every tile. `hold` keeps one tile's range reads waiting. */
async function serveTiles(page: Page, hold?: { tile: string; until: Promise<void> }): Promise<void> {
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const headers: Record<string, string> = {
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'etag, content-range, content-length, accept-ranges',
      'accept-ranges': 'bytes',
      'content-type': 'application/octet-stream',
      etag: '"fixture"',
    };
    const req = route.request();
    if (req.method() === 'HEAD') {
      await route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(BYTES.length) } }).catch(() => {});
      return;
    }
    if (hold && req.url().includes(hold.tile)) await hold.until;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers()['range'] ?? '');
    if (!m) {
      await route.fulfill({ status: 200, body: BYTES, headers }).catch(() => {});
      return;
    }
    const from = Number(m[1]);
    const to = m[2] ? Math.min(Number(m[2]), BYTES.length - 1) : BYTES.length - 1;
    await route.fulfill({
      status: 206,
      body: BYTES.subarray(from, to + 1),
      headers: { ...headers, 'content-range': `bytes ${from}-${to}/${BYTES.length}` },
    }).catch(() => {});
  });
}

/** Search near Denver and return the two result rows. */
async function searchDenver(page: Page) {
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await page.locator('.olv-empty-formats-summary', { hasText: 'Search by location' }).click();
  const lat = page.locator('.olv-catalog-input').first();
  await lat.fill('39.74');
  await page.locator('.olv-catalog-input').nth(1).fill('-104.99');
  await page.locator('form').filter({ has: lat }).getByRole('button', { name: 'Search', exact: true }).click();
  const a = page.locator('.olv-catalog-result', { hasText: 'Denver A' });
  const b = page.locator('.olv-catalog-result', { hasText: 'Boulder B' });
  await expect(a).toBeVisible({ timeout: 12_000 });
  return { a, b };
}

/** The saved session's scan summary: what the open scan is. */
async function savedScan(page: Page): Promise<Record<string, unknown>> {
  await openToolPage(page, 'Measure');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.olv-mp-action', { hasText: 'Save session' }).click(),
  ]);
  return (JSON.parse(readFileSync((await download.path())!, 'utf8')) as { scanSummary: Record<string, unknown> }).scanSummary;
}

/** True when a HEAD request for tile A starts within the window. */
function tileARequested(page: Page): Promise<boolean> {
  return page.waitForRequest((r) => r.url().includes('/0.copc.laz') && r.method() === 'HEAD', { timeout: 3_500 })
    .then(() => true, () => false);
}

test('a late signed URL for an older result does not replace the newer result', async ({ page, context }) => {
  test.setTimeout(90_000);
  await routeSearch(context);
  await serveTiles(page);
  const held = await holdSigning(context);
  const { a, b } = await searchDenver(page);
  await a.click();
  await expect.poll(() => held.size).toBe(1);
  await b.click();
  await expect.poll(() => held.size).toBe(2);
  held.get(hrefOf(1))!();
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 25_000 });
  await waitForLoadIdle(page);
  const before = await savedScan(page);
  expect(String(before.sourceAddress)).toContain('/1.copc.laz');

  const requested = tileARequested(page);
  held.get(hrefOf(0))!();
  expect(await requested).toBe(false);
  await waitForLoadIdle(page);
  expect(await savedScan(page)).toEqual(before);
});

test('a late signed URL does not replace a local file opened meanwhile', async ({ page, context }) => {
  test.setTimeout(90_000);
  await routeSearch(context);
  await serveTiles(page);
  const held = await holdSigning(context);
  const { a } = await searchDenver(page);
  await a.click();
  await expect.poll(() => held.size).toBe(1);
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 25_000 });
  await waitForLoadIdle(page);
  const before = await savedScan(page);
  expect(before.fileName).toBe('dense-grid-utm.las');

  const requested = tileARequested(page);
  held.get(hrefOf(0))!();
  expect(await requested).toBe(false);
  await waitForLoadIdle(page);
  expect(await savedScan(page)).toEqual(before);
});

test('a late signing failure for an older result shows no error over the newer scan', async ({ page, context }) => {
  test.setTimeout(90_000);
  await routeSearch(context);
  await serveTiles(page);
  const held = await holdSigning(context, hrefOf(0));
  const { a, b } = await searchDenver(page);
  await a.click();
  await expect.poll(() => held.size).toBe(1);
  await b.click();
  await expect.poll(() => held.size).toBe(2);
  held.get(hrefOf(1))!();
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 25_000 });
  await waitForLoadIdle(page);
  const before = await savedScan(page);
  expect(String(before.sourceAddress)).toContain('/1.copc.laz');

  held.get(hrefOf(0))!();
  await page.waitForTimeout(750);
  await expect(page.locator('.olv-toast.olv-toast-error')).toBeHidden();
  expect(await savedScan(page)).toEqual(before);
});

test('a signing failure for an older result leaves the streaming result’s progress and Cancel', async ({ page, context }) => {
  test.setTimeout(90_000);
  await routeSearch(context);
  let releaseB!: () => void;
  const bReads = new Promise<void>((resolve) => { releaseB = resolve; });
  await serveTiles(page, { tile: '/1.copc.laz', until: bReads });
  const held = await holdSigning(context, hrefOf(0));
  const { a, b } = await searchDenver(page);
  await a.click();
  await expect.poll(() => held.size).toBe(1);
  await b.click();
  await expect.poll(() => held.size).toBe(2);
  held.get(hrefOf(1))!();
  // B is streaming: its range reads are held, so its progress toast and Cancel stay up.
  const cancel = page.locator('.olv-toast-cancel', { hasText: /^Cancel$/ });
  await expect(cancel).toBeVisible({ timeout: 25_000 });

  held.get(hrefOf(0))!();
  await page.waitForTimeout(750);
  await expect(page.locator('.olv-toast.olv-toast-error')).toBeHidden();
  await expect(cancel).toBeVisible();

  releaseB();
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 25_000 });
  await waitForLoadIdle(page);
  expect(String((await savedScan(page)).sourceAddress)).toContain('/1.copc.laz');
});
