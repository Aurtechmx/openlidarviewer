import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { placeProfile, waitForLoadIdle, type MeasureTestApi } from './helpers';
import { COPC_FIXTURE, openEptFixture, routeEptFixture } from './streamingFixtures';

/**
 * The ground comparison from the Profile Workbench: a streamed COPC scan read
 * from its file, local and remote; the refusals for EPT and for a depth axis;
 * and a drawn comparison taken down when its unit changes.
 */
async function drawProfile(page: Page): Promise<void> {
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await expect(page.locator('.olv-measure-bar')).toBeVisible();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__?: MeasureTestApi }).__OLV_TEST_API__!;
    api.setMeasureKind('profile');
    api.placeMeasurementPoint({ x: -8, y: 0, z: -13 });
    api.placeMeasurementPoint({ x: 8, y: 0, z: -13 });
    api.finishMeasurement?.();
  });
  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 5_000 });
}

async function compare(page: Page) {
  await page.locator('.olv-mp-chart-wrap').first().click();
  const panel = page.locator('.olv-workbench');
  await expect(panel.locator('.olv-workbench-detail-row').first()).toBeVisible({ timeout: 15_000 });
  await panel.getByRole('button', { name: 'Compare ground methods' }).click();
  return panel;
}

async function expectReadFromFile(page: Page): Promise<void> {
  await drawProfile(page);
  const panel = await compare(page);
  await expect(panel.locator('.olv-workbench-status')).toContainText('Both ground lines are drawn', { timeout: 60_000 });
  await expect(panel).toContainText(/every return read from the COPC file, (\d+) of \1 nodes/);
}

test('a local streamed COPC is compared on every return around the line', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await expectReadFromFile(page);
});

test('a remote streamed COPC is compared the same way', async ({ page }) => {
  const bytes = readFileSync(COPC_FIXTURE);
  await page.route('https://fixtures.olv.example/**', async (route) => {
    const range = /bytes=(\d+)-(\d+)/.exec(route.request().headers().range ?? '');
    const headers: Record<string, string> = {
      'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'accept-ranges': 'bytes', etag: '"fixture"',
      'access-control-expose-headers': 'Content-Range, Content-Length, Accept-Ranges, ETag', 'content-type': 'application/octet-stream',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (!range) return route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(bytes.length) }, body: route.request().method() === 'HEAD' ? '' : bytes });
    const start = Number(range[1]);
    const end = Math.min(bytes.length - 1, Number(range[2]));
    return route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${bytes.length}` }, body: bytes.subarray(start, end + 1) });
  });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?test=1');
  await page.locator('.olv-url-input').fill('https://fixtures.olv.example/terrain.copc.laz');
  await page.locator('.olv-url-btn').click();
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await expectReadFromFile(page);
});

test('an EPT scan says why it cannot be compared and what to open', async ({ page }) => {
  await routeEptFixture(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?test=1');
  await openEptFixture(page);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await drawProfile(page);
  const panel = await compare(page);
  await expect(panel.locator('.olv-workbench-status')).toContainText('streamed from EPT', { timeout: 15_000 });
  await expect(panel.locator('.olv-workbench-status')).toContainText('Open a COPC, LAS or LAZ file');
});

/** A flat 60 × 60 grid of class 2 returns in UTM, on the given vertical CRS. */
async function dropClassedLas(page: Page, verticalEpsg: number): Promise<void> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= { version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z' };
  const { writeLas14 } = await import('../../src/convert/writeLas');
  const { wktForEpsg } = await import('../../src/io/epsgWkt');
  const N = 60;
  const x = Float64Array.from({ length: N * N }, (_, k) => 500_000 + (Math.floor(k / N) * 10) / (N - 1));
  const y = Float64Array.from({ length: N * N }, (_, k) => 4_000_000 + ((k % N) * 10) / (N - 1));
  const z = Float64Array.from({ length: N * N }, (_, k) => 100 + (k % 2) * 0.01);
  let wkt = wktForEpsg(26912)!;
  if (verticalEpsg === 6357) {
    wkt = `COMPD_CS["UTM 12N + NAVD88 depth",${wkt},VERT_CS["NAVD88 depth",VERT_DATUM["North American Vertical Datum 1988",2005,AUTHORITY["EPSG","5103"]],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Depth",DOWN],AUTHORITY["EPSG","6357"]]]`;
  }
  const bytes = writeLas14({ count: N * N, x, y, z, classification: new Uint8Array(N * N).fill(2) }, { wkt, epsg: 26912, linearUnitCode: 9001, verticalEpsg, verticalUnitCode: 9001 });
  const dt = await page.evaluateHandle((b) => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(b)], 'classed.las'));
    return d;
  }, [...bytes]);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

test('a depth axis is refused beside the control, and a positive-up one runs', async ({ page }) => {
  await placeProfile(page, (p) => dropClassedLas(p, 6357));
  let panel = await compare(page);
  await expect(panel.locator('.olv-workbench-status')).toContainText(/depth-positive-down/i, { timeout: 15_000 });
  await expect(panel).not.toContainText('Both ground lines are drawn');
  // The plot and its PNG are titled as depth, so the values are not read as elevations.
  await expect(panel.locator('.olv-workbench-detail-row', { hasText: 'Vertical axis' })).toContainText('Depth (m, down)');
  await expect(page.locator('.olv-mp-row').first()).toBeVisible();
  await placeProfile(page, (p) => dropClassedLas(p, 5703));
  panel = await compare(page);
  await expect(panel.locator('.olv-workbench-status')).toContainText('Both ground lines are drawn', { timeout: 60_000 });
  await expect(panel.locator('.olv-workbench-detail-row').first()).toContainText(/OLV minus publisher0\.00 m at (\d+) of \1 stations/);

  // A new corridor takes the drawn comparison down.
  const button = panel.getByRole('button', { name: 'Compare ground methods' });
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel(/^Corridor half-width/).first().evaluate((e: HTMLInputElement) => {
    e.value = '2';
    e.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(button).toHaveAttribute('aria-pressed', 'false', { timeout: 5_000 });
  await expect(panel.locator('.olv-workbench-status')).toContainText('The ground comparison was taken down');
  await expect(panel).not.toContainText('OLV minus publisher');
});

test('exports the relief PNG with its stages timed, and at native size', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/?test=1');
  await dropClassedLas(page, 5703);
  await expect(page.locator('.olv-empty').first()).toBeHidden();
  await page.locator('.olv-ws-tab[data-mode="analyse"]').first().evaluate((e: HTMLElement) => e.click());
  const run = page.locator('.olv-analyse-run').first();
  if (!(await run.isVisible())) await page.locator('.olv-ah-row[data-analysis="terrain"] .olv-ah-open').first().evaluate((e: HTMLElement) => e.click());
  await run.click();
  await expect(run).toHaveText('Re-run analysis', { timeout: 30_000 });
  // The tiles sit in a section that opens closed; its controls are driven directly.
  const press = (name: string): Promise<void> =>
    page.locator('.olv-analyse-surface-dl', { hasText: name }).evaluate((e: HTMLElement) => e.click());
  await page.locator('select[aria-label="Map to export"]').evaluate((e: HTMLSelectElement) => { e.value = 'relief'; });
  const save = page.waitForEvent('download', { timeout: 60_000 });
  await press('Export PNG');
  const size = (b: Buffer): [number, number] => [b.readUInt32BE(16), b.readUInt32BE(20)];
  const full = size(readFileSync((await (await save).path())!));
  expect(Math.max(...full)).toBe(2048);
  await expect(page.getByText('The PNG was handed to the browser to save.')).toBeAttached();
  const stages = await page.evaluate(() => performance.getEntriesByType('measure').filter((m) => m.name.startsWith('olv-png-')).map((m) => `${m.name} ${m.duration.toFixed(1)} ms`));
  expect(stages.map((s) => s.split(' ')[0])).toEqual(['olv-png-prepare', 'olv-png-encode', 'olv-png-handoff']);
  test.info().annotations.push({ type: 'png', description: `${full.join('x')} ${stages.join(', ')}` });

  // A browser that cannot encode the large image is reported, and the native size still saves.
  await page.evaluate(() => {
    const real = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb, ...rest) {
      if (this.width >= 2048 || this.height >= 2048) cb(null);
      else real.call(this, cb, ...rest);
    };
  });
  await press('Export PNG');
  await expect(page.getByText(/could not encode a .* image/)).toBeAttached();
  const again = page.waitForEvent('download', { timeout: 60_000 });
  await press('Export at native size');
  expect(Math.max(...size(readFileSync((await (await again).path())!)))).toBeLessThan(2048);
});
