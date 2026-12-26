import { readFileSync } from 'node:fs';
import { test, expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { COPC_FIXTURE } from './streamingFixtures';
import { assignScanCrs, closeScanFromDock, dropDenseGridUtmLas, dropTinyPly, firePaletteAction, useAdvancedInspector, waitForLoadIdle } from './helpers';
import { readZipDirectory, readZipEntry } from '../../src/io/zipRead';

/**
 * Find surveys for this area, against a catalogue served by the test. Every
 * request the page makes is recorded: none goes to the provider before Search,
 * those that go hold the listed box and dates and no vertex of the outline, and
 * none asks for a signed address before Open. A request to any other host ends
 * the test.
 */

const TILES = 'https://example.blob.core.windows.net';
const BYTES = readFileSync(COPC_FIXTURE);
const SIGNATURE = ['se=2030-01-01', ['sig', 'fixtureSignature'].join('=')].join('&');
const PROVIDER = 'https://planetarycomputer.microsoft.com';

/** A U open to the north. Each vertex has more decimals than the box sent, so one that left the page would show. */
const U: Array<[number, number]> = [
  [-105.0012345, 39.0012345], [-104.9012345, 39.0023456], [-104.9023456, 39.1012345], [-104.9312345, 39.1023456],
  [-104.9323456, 39.0312345], [-104.9712345, 39.0323456], [-104.9723456, 39.1034567], [-105.0023456, 39.1045678],
];
const BBOX = '-105.00235,39.00123,-104.90123,39.10457';
const DATETIME = '2020-05-01T00:00:00Z/2020-06-01T00:00:00Z';
const boundary = (ring = U) => ({
  name: 'north-field.geojson', mimeType: 'application/geo+json',
  buffer: Buffer.from(JSON.stringify({ type: 'Feature', properties: { name: 'North field' }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } })),
});

const rect = (w: number, s: number, e: number, n: number): number[][] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
function tile(id: string, b: [number, number, number, number], more: { rings?: number[][][] | null; datetime?: string } = {}) {
  return {
    type: 'Feature', id, collection: '3dep-lidar-copc', bbox: b,
    properties: { title: `Tile ${id}`, datetime: more.datetime ?? '2020-05-10T00:00:00Z', 'proj:epsg': 26913 },
    geometry: more.rings === null ? null : { type: 'Polygon', coordinates: more.rings ?? [rect(...b)] },
    assets: { data: { href: `${TILES}/tiles/${id}.copc.laz`, type: 'application/vnd.laszip' } },
  };
}
const INSIDE = tile('inside', [-104.99, 39.005, -104.98, 39.01]);
const FIRST = [
  INSIDE,
  tile('across', [-105.05, 39.01, -104.85, 39.02]),
  tile('notch', [-104.96, 39.05, -104.94, 39.09]),
  tile('next-day', [-104.99, 39.005, -104.98, 39.01], { datetime: '2020-06-01T00:00:00Z' }),
];
const SECOND = [
  INSIDE,
  tile('holed', [-105.1, 38.9, -104.8, 39.2], { rings: [rect(-105.1, 38.9, -104.8, 39.2), rect(-105.05, 38.95, -104.85, 39.15)] }),
  tile('unknown', [-104.99, 39.005, -104.98, 39.01], { rings: null }),
];

interface Traffic { readonly outside: Request[]; readonly signed: string[]; readonly searches: string[] }

/** Record every request of the page and answer those to the provider and the tile host. */
async function catalogue(context: BrowserContext, options: { failSigning?: number; hold?: Promise<void>; noNext?: boolean; pages?: number; answer?: (bbox: number[]) => object[] } = {}): Promise<Traffic> {
  const traffic: Traffic = { outside: [], signed: [], searches: [] };
  const local = (url: string): boolean => /^(blob:|data:)/.test(url) || ['localhost', '127.0.0.1'].includes(new URL(url).hostname);
  context.on('request', (r) => { if (!local(r.url())) traffic.outside.push(r); });
  await context.route((url) => !local(url.href), (r) => r.abort());
  let toFail = options.failSigning ?? 0;
  await context.route(`${PROVIDER}/api/stac/v1/search**`, async (r) => {
    const url = r.request().url();
    traffic.searches.push(url);
    const second = new URL(url).searchParams.has('token');
    if (options.hold) await options.hold;
    if (options.pages) await new Promise((later) => { setTimeout(later, 600); });
    const n = traffic.searches.length;
    const next = options.pages ? n < options.pages : !second && !options.noNext;
    const links = next ? [{ rel: 'next', href: `${url.replace(/&token=.*/, '')}&token=${n + 1}` }] : [];
    const features = options.answer?.(new URL(url).searchParams.get('bbox')!.split(',').map(Number)) ?? (second ? SECOND : FIRST);
    await r.fulfill({ json: { type: 'FeatureCollection', features, links } }).catch(() => {});
  });
  await context.route(`${PROVIDER}/api/sas/v1/sign**`, async (r) => {
    const href = new URL(r.request().url()).searchParams.get('href')!;
    traffic.signed.push(href);
    if (toFail-- > 0) await r.fulfill({ status: 503, body: 'Local test failure' });
    else await r.fulfill({ json: { href: `${href}?${SIGNATURE}` } });
  });
  await context.route(`${TILES}/**`, async (r) => {
    const headers: Record<string, string> = {
      'access-control-allow-origin': '*', 'access-control-expose-headers': 'etag, content-range, content-length, accept-ranges',
      'accept-ranges': 'bytes', 'content-type': 'application/octet-stream', etag: '"fixture"',
    };
    if (r.request().method() === 'HEAD') { await r.fulfill({ status: 200, headers: { ...headers, 'content-length': String(BYTES.length) } }).catch(() => {}); return; }
    const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? '');
    if (!m) { await r.fulfill({ status: 200, body: BYTES, headers }).catch(() => {}); return; }
    const from = Number(m[1]), to = m[2] ? Math.min(Number(m[2]), BYTES.length - 1) : BYTES.length - 1;
    await r.fulfill({ status: 206, body: BYTES.subarray(from, to + 1), headers: { ...headers, 'content-range': `bytes ${from}-${to}/${BYTES.length}` } }).catch(() => {});
  });
  return traffic;
}

const section = (page: Page) => page.locator('.olv-area-search-disclosure');
const button = (page: Page, name: string) => section(page).getByRole('button', { name, exact: true });
const rows = (page: Page) => section(page).locator('.olv-area-row');
const fact = (page: Page, name: string) => section(page).locator('dt', { hasText: new RegExp(`^${name}$`) }).locator('xpath=following-sibling::dd[1]');

async function openSection(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await section(page).locator('summary').click();
  await expect(button(page, 'Search')).toBeVisible();
}
async function fill(page: Page): Promise<void> {
  await section(page).locator('input[type="file"]').setInputFiles(boundary());
  await expect(section(page)).toContainText('North field: 8 vertices, kept on this device.');
  await page.getByLabel('Surveyed from').fill('2020-05-01');
  await page.getByLabel('Surveyed to').fill('2020-05-31');
}

test('sends the listed box and dates and nothing of the outline, and signs only on Open', async ({ page, context }) => {
  test.setTimeout(90_000);
  const traffic = await catalogue(context, { failSigning: 1 });
  await openSection(page);
  await expect(button(page, 'Search')).toBeDisabled();
  await fill(page);
  await expect(fact(page, 'Provider')).toContainText('planetarycomputer.microsoft.com');
  await expect(fact(page, 'Bounding box')).toHaveText('west -105.00235, south 39.00123, east -104.90123, north 39.10457 (degrees, WGS 84)');
  await expect(fact(page, 'Dates')).toHaveText(DATETIME);
  await expect(section(page)).toContainText('Nothing is sent before Search.');
  expect(traffic.outside.map((r) => r.url())).toEqual([]);

  await button(page, 'Search').click();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(0)).toContainText('Tile insideMeets the area');
  await expect(rows(page).nth(1)).toContainText('Tile acrossMeets the area');
  await expect(rows(page).nth(2)).toContainText('Unconfirmed: it states no usable outline');
  await expect(fact(page, 'Meet the area')).toHaveText('2');
  await expect(fact(page, 'Unconfirmed')).toHaveText('1');
  await expect(fact(page, 'In the box, clear of the area')).toHaveText('2');
  await expect(fact(page, 'Returned, but outside the dates')).toHaveText('1');
  await expect(section(page).locator('.olv-area-partial')).toBeHidden();

  // Two pages, each with the listed box and dates.
  expect(traffic.searches).toHaveLength(2);
  for (const url of traffic.searches) {
    const q = new URL(url).searchParams;
    expect(q.get('bbox')).toBe(BBOX);
    expect(q.get('datetime')).toBe(DATETIME);
  }
  expect(traffic.signed).toEqual([]);

  // The tile that does not open keeps its place, and opens on a second try.
  await rows(page).nth(1).getByRole('button', { name: 'Open Tile across' }).click();
  const again = rows(page).nth(1).getByRole('button', { name: 'Try again Tile across' });
  await expect(again).toBeVisible();
  await expect(rows(page).nth(1)).toContainText('HTTP 503');
  await expect(rows(page)).toHaveCount(3);
  await again.click();
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 25_000 });
  await waitForLoadIdle(page);
  expect(traffic.signed).toEqual([`${TILES}/tiles/across.copc.laz`, `${TILES}/tiles/across.copc.laz`]);

  // Every request that left the page, whole: address, headers and body.
  expect(traffic.outside.length).toBeGreaterThan(4);
  for (const r of traffic.outside) {
    const all = decodeURIComponent([r.url(), JSON.stringify(await r.allHeaders()), r.postData() ?? ''].join('\n'));
    for (const v of U.flat()) expect(all).not.toContain(String(Math.abs(v)));
    expect(all).not.toMatch(/north.?field/i);
    expect([PROVIDER, TILES]).toContain(new URL(r.url()).origin);
  }
  // The signed address is not written to the page's storage or its own address.
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, history.state]));
  expect(kept).not.toContain('sig=');
});

for (const width of [1280, 375, 320]) {
  test(`the drawing and the list follow each other by pointer and by keyboard, ${width} px wide`, async ({ page, context }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 812 });
    const traffic = await catalogue(context);
    await openSection(page);
    await fill(page);
    const box = section(page).locator('.olv-area-map-box');
    await expect(box).toBeHidden();
    await button(page, 'Search').click();
    await expect(rows(page)).toHaveCount(3);
    const drawing = section(page).getByRole('listbox', { name: 'Drawing of the searched area and the listed tiles' });
    await expect(drawing).toBeVisible();
    await expect(drawing.getByRole('option')).toHaveCount(3);
    await expect(box).toContainText(/The searched area and 3 listed tiles, north up\. No listed tile lies over parts of the area: north-west, north-east/);
    await expect(box).toContainText('Outlines do not show where a tile has points.');
    await expect(box).toContainText('Tile without a usable outline, drawn by its extent');
    const asked = traffic.outside.length;

    // The tile known by its extent has a dashed line, and the drawing keeps inside the page.
    const option = (id: string) => drawing.getByRole('option', { name: `Tile ${id}:` });
    const dash = (id: string): Promise<string> => option(id).locator('path').evaluate((p) => getComputedStyle(p).strokeDasharray);
    expect(await dash('unknown')).not.toBe('none');
    expect(await dash('inside')).toBe('none');
    const at = (await drawing.boundingBox())!;
    expect(at.x).toBeGreaterThanOrEqual(0);
    expect(at.x + at.width).toBeLessThanOrEqual(width + 0.5);

    // East of the area only one tile lies.
    await drawing.scrollIntoViewIfNeeded();
    const across = (await option('across').boundingBox())!;
    const spot = [across.x + across.width * 0.93, across.y + across.height / 2] as const;
    await page.mouse.move(...spot);
    await expect(rows(page).nth(1)).toHaveClass(/is-pointed/);
    await page.mouse.click(...spot);
    await expect(rows(page).nth(1)).toHaveAttribute('aria-current', 'true');
    await expect(option('across')).toHaveAttribute('aria-selected', 'true');
    await expect(box.locator('.olv-area-map-name')).toHaveText('Tile across: Meets the area');

    await rows(page).nth(0).hover();
    await expect(option('inside')).toHaveClass(/is-pointed/);
    await rows(page).nth(0).getByRole('button', { name: 'Open Tile inside' }).focus();
    await expect(option('inside')).toHaveAttribute('aria-selected', 'true');

    // From the row back to the drawing by Tab, through the tiles, and to the row again.
    await page.keyboard.press('Shift+Tab');
    for (let i = 0; i < 3 && !(await drawing.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press('Shift+Tab');
    await expect(drawing).toBeFocused();
    expect(await drawing.evaluate((e) => getComputedStyle(e).outlineStyle)).toBe('solid');
    await page.keyboard.press('End');
    await expect(option('unknown')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(rows(page).nth(2).getByRole('button', { name: 'Open Tile unknown' })).toBeFocused();
    await expect(rows(page).nth(2)).toHaveAttribute('aria-current', 'true');
    expect(traffic.outside).toHaveLength(asked);
    expect(traffic.signed).toEqual([]);
    if (process.env.OLV_SHOT) await box.screenshot({ path: `${process.env.OLV_SHOT}/map-${width}.png` });
    if (process.env.OLV_SHOT) await section(page).screenshot({ path: `${process.env.OLV_SHOT}/section-${width}.png` });
  });
}

test('works by keyboard: Search moves the focus to Cancel, and a late answer after Cancel is not shown', async ({ page, context }) => {
  let release!: () => void;
  const traffic = await catalogue(context, { hold: new Promise<void>((r) => { release = r; }), noNext: true });
  await openSection(page);
  await fill(page);
  await button(page, 'Search').focus();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Cancel search')).toBeFocused();
  await expect.poll(() => traffic.searches.length).toBe(1);
  await page.keyboard.press('Enter');
  await expect(button(page, 'Search')).toBeFocused();
  await expect(section(page)).toContainText('The search was cancelled.');
  release();
  await page.waitForTimeout(400);
  await expect(rows(page)).toHaveCount(0);
  await expect(section(page)).toContainText('The search was cancelled.');
  // The same search again is answered.
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(2);
});

test('a tile of the area list keeps opening while the point search is used, and its failure shows on its own row', async ({ page, context }) => {
  await catalogue(context, { noNext: true });
  let fail!: () => void;
  const held = new Promise<void>((r) => { fail = r; });
  await context.unroute(`${PROVIDER}/api/sas/v1/sign**`);
  await context.route(`${PROVIDER}/api/sas/v1/sign**`, async (r) => { await held; await r.fulfill({ status: 503, body: 'Local test failure' }); });
  await openSection(page);
  await fill(page);
  await button(page, 'Search').click();
  const row = rows(page).first();
  await row.getByRole('button').click();
  await expect(row.getByRole('button')).toHaveText('Opening…');
  await page.locator('.olv-pc-search-disclosure summary').click();
  await page.getByLabel('Latitude').fill('39.05');
  await page.getByLabel('Longitude').fill('-104.95');
  await page.locator('.olv-pc-search-disclosure').getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('.olv-catalog-result').first()).toBeVisible();
  await expect(row.getByRole('button')).toHaveText('Opening…');
  fail();
  await expect(row.getByRole('button')).toHaveText('Try again');
  await expect(row).toContainText('HTTP 503');
});

test('offline, the search says so and the page keeps working', async ({ page, context }) => {
  await catalogue(context);
  await context.unroute(`${PROVIDER}/api/stac/v1/search**`);
  await openSection(page);
  await fill(page);
  await button(page, 'Search').click();
  await expect(section(page)).toContainText(/internet|reach|offline|network/i);
  await expect(rows(page)).toHaveCount(0);
  await expect(button(page, 'Search')).toBeEnabled();
});

test('an area drawn on the open scan is searched for from the palette, in a dialog', async ({ page, context }) => {
  test.setTimeout(90_000);
  const traffic = await catalogue(context, { noNext: true });
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await firePaletteAction(page, 'find surveys', 'Find surveys for this area');
  const dialog = page.locator('.olv-modal', { has: section(page) });
  await expect(dialog).toBeVisible();
  await button(page, 'Use a drawn area').click();
  await expect(section(page)).toContainText('This scan has no closed area.');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: { setMeasureKind: (k: string) => void; placeMeasurementPoint: (p: object) => void; finishMeasurement: () => void } }).__OLV_TEST_API__;
    api.setMeasureKind('area');
    for (const [x, y] of [[0, 0], [20, 0], [10, 15]]) api.placeMeasurementPoint({ x, y, z: 0 });
    api.finishMeasurement();
  });
  await expect(page.locator('.olv-mp-row')).toHaveCount(1);
  await firePaletteAction(page, 'find surveys', 'Find surveys for this area');
  await button(page, 'Use a drawn area').click();
  await expect(section(page)).toContainText('3 vertices, kept on this device.');
  await expect(fact(page, 'Bounding box')).toContainText(/^west -10\d\.\d+, south 37\.\d+/);
  expect(traffic.outside).toHaveLength(0);
  await button(page, 'Search').click();
  await expect(section(page)).toContainText('No survey tile in this collection is known to meet the area.');
  expect(traffic.searches).toHaveLength(1);
});

interface AreaApi { setMeasureMode: (on: boolean) => void; setMeasureKind: (k: string) => void; placeMeasurementPoint: (p: object) => void; finishMeasurement: () => void; clearMeasurements: () => void }
/** Draw a closed area on the open scan. */
async function drawArea(page: Page, corners: number[][]): Promise<void> {
  await page.evaluate((at) => {
    const api = (window as unknown as { __OLV_TEST_API__: AreaApi }).__OLV_TEST_API__;
    api.setMeasureMode(true);
    api.setMeasureKind('area');
    for (const [x, y] of at) api.placeMeasurementPoint({ x, y, z: 0 });
    api.finishMeasurement();
  }, corners);
}
const find = (page: Page): Promise<void> => firePaletteAction(page, 'find surveys', 'Find surveys for this area');
async function openUtmScan(page: Page): Promise<void> {
  await useAdvancedInspector(page);
  await page.goto('/?test=1');
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await waitForLoadIdle(page);
}

test('a drawn area is dropped when its scan gets another coordinate system, its drawing goes, or the scan closes', async ({ page, context }) => {
  test.setTimeout(120_000);
  const traffic = await catalogue(context);
  await openUtmScan(page);
  await drawArea(page, [[-4, -4], [4, -4], [0, 4]]);
  const take = async (box: RegExp): Promise<void> => {
    await button(page, 'Use a drawn area').click();
    await expect(section(page)).toContainText('3 vertices, kept on this device.');
    await expect(fact(page, 'Bounding box')).toHaveText(box);
    await expect(button(page, 'Search')).toBeEnabled();
  };
  const dropped = async (): Promise<void> => {
    await expect(section(page)).toContainText('is out of date: the drawing, its scan or the scan\'s coordinate system changed.');
    await expect(fact(page, 'Bounding box')).toHaveText('Choose an area first.');
    await expect(button(page, 'Search')).toBeDisabled();
  };
  await find(page);
  await take(/^west 14\.9/);
  await page.keyboard.press('Escape');

  await assignScanCrs(page, '32613');
  await find(page);
  await dropped();
  await take(/^west -105\.0/);
  await page.keyboard.press('Escape');

  await page.evaluate(() => (window as unknown as { __OLV_TEST_API__: AreaApi }).__OLV_TEST_API__.clearMeasurements());
  await find(page);
  await dropped();
  await page.keyboard.press('Escape');

  await drawArea(page, [[-4, -4], [4, -4], [0, 4]]);
  await find(page);
  await take(/^west -105\.0/);
  await page.keyboard.press('Escape');
  await closeScanFromDock(page);
  await expect(page.locator('.olv-empty')).toBeVisible();
  await dropped();
  expect(traffic.outside).toHaveLength(0);
});

test('a tile found for a drawn area that does not open keeps the list, and opening it ends the area', async ({ page, context }) => {
  test.setTimeout(120_000);
  const traffic = await catalogue(context, { failSigning: 1, noNext: true, answer: (b) => [tile('here', b as [number, number, number, number])] });
  await openUtmScan(page);
  await drawArea(page, [[-4, -4], [4, -4], [0, 4]]);
  await find(page);
  await button(page, 'Use a drawn area').click();
  await button(page, 'Search').click();
  await expect(rows(page)).toHaveCount(1);
  await rows(page).getByRole('button', { name: 'Open Tile here' }).click();
  const again = rows(page).getByRole('button', { name: 'Try again Tile here' });
  await expect(again).toBeVisible();
  await expect(rows(page)).toContainText('HTTP 503');
  await expect(section(page)).toContainText('3 vertices, kept on this device.');
  await again.click();
  // The scan holds a drawing, so the page can ask before it is replaced.
  const replace = page.locator('.olv-modal .olv-confirm-ok');
  const opened = page.locator('.olv-streaming-panel').filter({ hasText: 'Current view ready' });
  await expect(replace.or(opened).first()).toBeVisible({ timeout: 40_000 });
  if (await replace.isVisible()) await replace.click();
  await expect(opened).toBeVisible({ timeout: 40_000 });
  await expect(page.locator('.olv-modal')).toHaveCount(0);
  expect(traffic.signed).toHaveLength(2);
  await find(page);
  await expect(section(page)).toContainText('is out of date');
  await expect(rows(page)).toHaveCount(0);
});

test('a search stops when its dialog is closed, and when the start screen gives way to a scan', async ({ page, context }) => {
  test.setTimeout(120_000);
  const traffic = await catalogue(context, { pages: 20 });
  const quiet = async (): Promise<void> => {
    const at = traffic.searches.length;
    expect(at).toBeLessThan(18);
    await page.waitForTimeout(2000);
    // The page that was on its way when the form closed can still be counted.
    expect(traffic.searches.length).toBeLessThanOrEqual(at + 1);
  };
  await openSection(page);
  await fill(page);
  await button(page, 'Search').click();
  await expect.poll(() => traffic.searches.length).toBeGreaterThanOrEqual(2);
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await quiet();
  await waitForLoadIdle(page);

  await find(page);
  await expect(section(page)).toContainText('The search was stopped.');
  traffic.searches.length = 0;
  await button(page, 'Search').click();
  await expect.poll(() => traffic.searches.length).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.olv-modal')).toHaveCount(0);
  await quiet();
  await find(page);
  await expect(section(page)).toContainText('The search was stopped.');
  await expect(button(page, 'Search')).toBeEnabled();
  await expect(rows(page)).toHaveCount(0);
});

/** Everything this origin has stored, as text: storage, databases, caches and, with `files`, private files. */
function storedText(page: Page, files: boolean): Promise<string> {
  return page.evaluate(async (withFiles) => {
    const out: string[] = [JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, history.state])];
    const text = async (v: unknown): Promise<string> => {
      if (v instanceof Blob) return v.text();
      if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return new TextDecoder('latin1').decode(v as ArrayBuffer);
      if (v && typeof v === 'object') return (await Promise.all(Object.entries(v).map(async ([k, x]) => `${k}:${await text(x)}`))).join('\n');
      return String(v);
    };
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open(name!); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      for (const store of db.objectStoreNames) {
        const all = await new Promise<unknown[]>((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
        out.push(`database ${name}/${store}`, await text(all));
      }
      db.close();
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const q of await cache.keys()) out.push(`cache ${name} ${q.url}`, await (await cache.match(q))!.text());
    }
    const walk = async (dir: FileSystemDirectoryHandle, at: string): Promise<void> => {
      for await (const [name, h] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        if (h.kind === 'directory') await walk(h as FileSystemDirectoryHandle, `${at}/${name}`);
        else out.push(`file ${at}/${name}`, await text(await (h as FileSystemFileHandle).getFile()));
      }
    };
    if (withFiles) await walk(await navigator.storage.getDirectory(), '');
    return out.join('\n');
  }, files);
}

test('the signed address stays out of the console, the page, its storage, and the files it saves', async ({ page, context, browserName }) => {
  test.setTimeout(150_000);
  const said: string[] = [];
  page.on('console', (m) => said.push(m.text()));
  page.on('pageerror', (e) => said.push(String(e)));
  const traffic = await catalogue(context, { noNext: true });
  const save = async (act: () => Promise<unknown>): Promise<Buffer> => {
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), act()]);
    return readFileSync((await d.path())!);
  };
  await openSection(page);
  // The workflow recorder runs through the search and the open.
  await page.keyboard.press('ControlOrMeta+Shift+KeyU');
  await expect(page.locator('.olv-workflow-badge')).toBeVisible();
  await fill(page);
  await button(page, 'Search').click();
  await rows(page).first().getByRole('button', { name: 'Open Tile inside' }).click();
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 40_000 });
  await waitForLoadIdle(page);
  // The tile was read by its signed address, so there is one to look for.
  expect(traffic.outside.some((r) => r.url().endsWith(`inside.copc.laz?${SIGNATURE}`))).toBe(true);

  const kept: Record<string, string> = {};
  await firePaletteAction(page, 'Blue theme', 'Blue theme');
  kept.workflow = (await save(() => page.keyboard.press('ControlOrMeta+Shift+KeyU'))).toString('latin1');
  kept.session = (await save(() => firePaletteAction(page, 'save session', 'Save session'))).toString('utf8');
  expect(kept.session).toContain('inside.copc.laz');

  await firePaletteAction(page, 'create review package', 'Create review package');
  const dialog = page.getByRole('dialog', { name: 'Create review package' });
  await dialog.getByRole('button', { name: 'Create package' }).click();
  const preview = page.locator('.olv-review-panel');
  await expect(preview).toContainText('Preview of', { timeout: 60_000 });
  const zip = new Blob([new Uint8Array(await save(() => preview.getByRole('button', { name: /^Download/ }).click()))]);
  const entries = await readZipDirectory(zip);
  expect(entries.map((e) => e.name)).toContain('review.json');
  for (const e of entries) kept[`review package ${e.name}`] = Buffer.from(await readZipEntry(zip, e)).toString('latin1');

  await firePaletteAction(page, 'Session log', 'Session log');
  kept.page = await page.content();
  kept.console = said.join('\n');
  // The WebKit test build has no private files: it refuses the page their folder.
  const files = await page.evaluate(() => navigator.storage.getDirectory().then(() => true, () => false));
  if (browserName !== 'webkit') expect(files).toBe(true);
  kept.storage = await storedText(page, files);
  for (const [where, text] of Object.entries(kept)) expect(text.includes('sig=') || text.includes('fixtureSignature'), where).toBe(false);

  // The reading of the stores finds a value in each kind of them.
  await page.evaluate(async (withFiles) => {
    localStorage.setItem('planted', 'in-storage');
    await (await caches.open('planted')).put('/planted', new Response('in-cache'));
    if (withFiles) {
      const file = await (await navigator.storage.getDirectory()).getFileHandle('planted', { create: true });
      const w = await file.createWritable();
      await w.write('in-file');
      await w.close();
    }
    await new Promise<void>((ok, no) => {
      const r = indexedDB.open('planted', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('s').put({ bytes: new TextEncoder().encode('in-database') }, 'k'); };
      r.onsuccess = () => { r.result.close(); ok(); };
      r.onerror = () => no(r.error);
    });
  }, files);
  const planted = await storedText(page, files);
  for (const v of ['in-storage', 'in-cache', 'in-database', ...(files ? ['in-file'] : [])]) expect(planted).toContain(v);
});

for (const width of [375, 320]) {
  test(`the dialog over an open scan fits a phone ${width} px wide`, async ({ page, context }) => {
    test.setTimeout(90_000);
    await catalogue(context);
    await page.goto('/?test=1');
    await dropTinyPly(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
    await waitForLoadIdle(page);
    await page.setViewportSize({ width, height: 700 });
    await find(page);
    const dialog = page.locator('.olv-modal', { has: section(page) });
    await fill(page);
    await button(page, 'Search').click();
    await expect(rows(page)).toHaveCount(3);
    const { wide, small } = await dialog.evaluate((d) => {
      const seen = [...d.querySelectorAll<HTMLElement>('*')].filter((e) => e.offsetParent).map((e) => ({ e, r: e.getBoundingClientRect() }));
      return {
        wide: seen.filter(({ r }) => r.right > innerWidth + 0.5 || r.left < -0.5).map(({ e }) => e.className),
        // The laid-out height: a pressed button is drawn at 97 % for a moment.
        small: seen.filter(({ e }) => e.closest('.olv-area-search') && e.matches('button, input, select') && e.offsetHeight < 44).map(({ e }) => e.className),
      };
    });
    expect({ wide, small }).toEqual({ wide: [], small: [] });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
}

test('fits a phone, with touch-sized controls', async ({ page, context }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await catalogue(context);
  await openSection(page);
  await fill(page);
  await button(page, 'Search').click();
  await expect(rows(page)).toHaveCount(3);
  const over = await section(page).evaluate((s) => {
    const wide = [...s.querySelectorAll<HTMLElement>('*')].filter((e) => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 0.5);
    return { page: document.documentElement.scrollWidth - innerWidth, wide: wide.map((e) => e.className) };
  });
  expect(over).toEqual({ page: 0, wide: [] });
  for (const name of ['Choose a boundary file', 'Use a drawn area', 'Search']) {
    // Firefox gives a height of 44 px as 43.9999993.
    expect((await button(page, name).boundingBox())!.height, name).toBeGreaterThanOrEqual(43.99);
  }
});
