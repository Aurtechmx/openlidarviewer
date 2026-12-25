import { test, expect, type Locator, type Page } from '@playwright/test';
import { analysisRecordFile, type AnalysisRecord } from '../../src/review/analysisRecords';
import { buildReviewPackage } from '../../src/review/buildPackage';
import { terrainFindingRecord, zoneRecord } from '../helpers/analysisRecords';
import { geomFixtures, dropBytes } from './geomFixtures';
import { firePaletteAction, openAnalysePanel } from './helpers';

/**
 * Structured records in a review package. A terrain finding and a zone summary
 * read from a package show as text and open nothing. The ZIP button, the
 * preview of what the summary holds and the format 1 copy button stay readable
 * and on screen in a 320 px wide page, in every theme and with long texts.
 * Long names and digests wrap inside the panel.
 */

test('terrain finding and zone summary records show as text, and one that contradicts itself is named', async ({ page }) => {
  const { sourceId, viewId, findingId } = terrainFindingRecord();
  const made = [terrainFindingRecord(), zoneRecord()].map(analysisRecordFile);
  const base = analysisRecordFile({ ...zoneRecord(), id: 'zone-summary-2' });
  const wrong: AnalysisRecord = JSON.parse(new TextDecoder().decode(base.file.bytes));
  Object.assign(wrong.payload, { selected: 11 });
  const records = [...made, { entry: base.entry, file: { ...base.file, bytes: new TextEncoder().encode(JSON.stringify(wrong)) } }];
  const { blob } = await buildReviewPackage({
    title: 'Ridge review', createdAt: '2026-12-14T10:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' }, project: {},
    files: records.map((r) => r.file), analysisRecords: records.map((r) => r.entry), scans: [],
    views: [{ id: viewId!, title: 'North face', sourceIds: [sourceId], sessionView: null }],
    findings: [{ id: findingId!, title: 'Sparse slope', sourceId, viewId: viewId!, attachments: [] }],
    sources: [{ id: sourceId, name: 'ridge.las', sha256: null, sha256Note: 'not computed' }],
  });
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await dropBytes(page, new Uint8Array(await blob.arrayBuffer()), 'ridge.olvreview');
  const review = page.locator('.olv-review-panel');
  await expect(review).toContainText('Analysis records (archived)', { timeout: 60_000 });
  const record = (name: string): Locator => review.locator('.olv-review-source', { has: page.getByText(name, { exact: true }) });
  await expect(record('Terrain record')).toContainText('Scan: ridge.las. Finding: Sparse slope. Saved view: North face.');
  await expect(record('Terrain record')).toContainText('Reason: long interpolation.');
  await expect(record('Terrain record')).toContainText('Grid columns 10 to 14, rows 8 to 11 from the south.');
  await expect(record('Zone summary')).toContainText('Cells selected by their centre: 10. Measured: 5. Interpolated: 3. No height: 2.');
  await expect(record('Zone summary')).toContainText('Measured heights (5 cells): 2.000 to 9.000 m, mean 5.000 m.');
  await expect(record('zone-summary (zone-summary-2)')).toContainText('Not shown.');
  await expect(record('zone-summary (zone-summary-2)').getByRole('listitem')).toHaveCount(0);
  for (const name of ['Terrain record', 'Zone summary']) await expect(record(name).getByRole('button')).toHaveCount(0);
  await expect(page.locator('.olv-layer')).toHaveCount(0);
});

test('long names and digests wrap inside the panel on a 375 px page', async ({ page }) => {
  const { sourceId, viewId, findingId } = terrainFindingRecord();
  const digest = 'ab12cd34'.repeat(8);
  const record = analysisRecordFile(zoneRecord());
  const { blob } = await buildReviewPackage({
    title: `Review_${digest}`, createdAt: '2026-12-14T10:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' }, project: { 'Prepared by': digest },
    files: [record.file], analysisRecords: [record.entry], scans: [],
    views: [{ id: viewId!, title: `View_${digest}`, sourceIds: [sourceId], sessionView: null }],
    findings: [{ id: findingId!, title: `Finding_${digest}`, note: digest, sourceId, viewId: viewId!, attachments: [] }],
    sources: [{ id: sourceId, name: `${digest}.copc.laz`, sha256: null, sha256Note: 'not computed' }],
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await dropBytes(page, new Uint8Array(await blob.arrayBuffer()), 'long.olvreview');
  const body = page.locator('.olv-review-panel .olv-review-body');
  await expect(body).toContainText('Analysis records (archived)', { timeout: 60_000 });
  // A check that differs lists both digests in one line.
  await body.getByRole('listitem').first().evaluate((e, d) => { e.textContent = `support mask: ${d} stated, ${d} here`; }, digest);
  const wide = await body.evaluate((b) => [b, ...b.querySelectorAll('*')].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => `${e.tagName} ${e.className}`));
  expect(wide).toEqual([]);
  // Short words are left whole.
  const button = body.getByRole('button', { name: 'Open my copy' });
  expect((await button.boundingBox())!.height).toBeLessThan(60);
  await page.screenshot({ path: test.info().outputPath('long-names.png') });
});

const THEMES = [[], ['olv-theme-field'], ['olv-theme-high-contrast']];
/** About twice the longest English text, as some translations are. */
const longer = (l: Locator): Promise<void> => l.evaluate((e) => { e.textContent = `${e.textContent} ${e.textContent}`; });

/** Lowest contrast between the text of `l` and the flat colours painted behind it. */
const contrastOf = (l: Locator): Promise<number> => l.evaluate((e) => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const back: string[] = [];
  for (let n: Element | null = e; n; n = n.parentElement) back.unshift(getComputedStyle(n).backgroundColor);
  const luminance = (): number => {
    const [r, gr, b] = [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * gr! + 0.0722 * b!;
  };
  for (const c of back) { g.fillStyle = c; g.fillRect(0, 0, 1, 1); }
  const behind = luminance();
  g.fillStyle = getComputedStyle(e).color;
  g.fillRect(0, 0, 1, 1);
  const text = luminance();
  return (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05);
});

async function readableInEveryTheme(page: Page, what: string, l: Locator): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((on) => {
      document.body.classList.remove('olv-theme-field', 'olv-theme-high-contrast');
      document.body.classList.add(...on);
    }, theme);
    await l.scrollIntoViewIfNeeded();
    const at = `${what} ${theme[0] ?? 'default theme'}`;
    await expect.poll(() => contrastOf(l), { message: `${at}: contrast` }).toBeGreaterThanOrEqual(4.5);
    const size = await l.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const x = r.x + r.width / 2;
      const y = Math.min(r.y + r.height / 2, innerHeight - 2);
      const top = document.elementFromPoint(x, y);
      return { left: r.left, right: r.right, page: innerWidth, clipped: e.scrollWidth > e.clientWidth + 1, onTop: top !== null && (e.contains(top) || top.contains(e)) };
    });
    expect(size.left, at).toBeGreaterThanOrEqual(0);
    expect(size.right, at).toBeLessThanOrEqual(size.page);
    expect({ clipped: size.clipped, onTop: size.onTop }, at).toEqual({ clipped: false, onTop: true });
  }
}

test('the ZIP button, the summary preview and the format 1 copy fit a 320 px page in every theme with long texts', async ({ page }) => {
  test.setTimeout(240_000);
  const desktop = page.viewportSize()!;
  // 1280 px at 400 % zoom.
  const zoomed = { width: 320, height: 640 };
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomA, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
  await firePaletteAction(page, 'compare with checkpoints', 'Compare with checkpoints');
  const dialog = page.getByRole('dialog');
  const rows = Array.from({ length: 20 }, (_, i) => `cp${i},${500005.5 + (i % 5) * 4},${4000012.5 + Math.floor(i / 5) * 3},100.1,independent,Gravel car park beside the old quarry entrance`);
  await dialog.getByLabel('Checkpoint file', { exact: true }).setInputFiles({ name: 'checks.csv', mimeType: 'text/csv', buffer: Buffer.from(['id,x,y,z,usage,stratum', ...rows].join('\n')) });
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  const zip = dialog.locator('button', { hasText: 'Save CSV and summary (ZIP)' });
  await expect(zip).toBeEnabled({ timeout: 30_000 });
  await page.setViewportSize(zoomed);
  await longer(zip);
  await readableInEveryTheme(page, 'ZIP button', zip);
  await page.setViewportSize(desktop);
  await page.keyboard.press('Escape');

  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  await make.getByRole('checkbox', { name: 'Checkpoint summary' }).check({ timeout: 30_000 });
  const holds = make.getByRole('region', { name: 'What the checkpoint summary holds' });
  const names = holds.getByRole('checkbox');
  await names.check();
  await expect(holds).toContainText('Gravel car park beside the old quarry entrance (20): RMSE');
  await page.setViewportSize(zoomed);
  const figures = holds.locator('.olv-review-dialog-note', { hasText: 'Terrain minus survey' });
  await longer(figures);
  await readableInEveryTheme(page, 'summary figures', figures);
  await readableInEveryTheme(page, 'stratum names', holds.locator('label span'));
  await page.setViewportSize(desktop);
  await make.getByRole('checkbox', { name: 'Scan report (PDF)' }).uncheck();
  await make.getByRole('button', { name: 'Create package' }).click();

  const panel = page.locator('.olv-review-panel');
  await expect(panel).toContainText('Analysis records (archived)', { timeout: 60_000 });
  await page.setViewportSize(zoomed);
  const foot = panel.locator('.olv-review-foot button');
  await expect(foot).toHaveCount(3);
  for (let i = 0; i < 3; i++) await longer(foot.nth(i));
  for (let i = 0; i < 3; i++) await readableInEveryTheme(page, `footer button ${i + 1}`, foot.nth(i));
  const boxes = await foot.evaluateAll((all) => all.map((b) => b.getBoundingClientRect()).map((r) => [r.left, r.top, r.right, r.bottom] as const));
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) expect(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], 'the footer buttons overlap').toBe(true);
  }
});
