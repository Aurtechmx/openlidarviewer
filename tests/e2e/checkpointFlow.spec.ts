import { chromium, test, expect, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { assignScanCrs, firePaletteAction, openAnalysePanel } from './helpers';
import { isBenignPageError } from './pageErrors';

/**
 * Checkpoints against the terrain of a scan with known heights: a share and an
 * accuracy figure from 20 independent checkpoints, the CSV and the ZIP saved
 * from one comparison, and the summary in a review package that a fresh page
 * shows as text without opening a scan. A new terrain analysis of the same
 * scan ends the comparison, and a page served over plain HTTP can compare.
 */

/** `n` independent checkpoints on the flat ground at height 100, 0.1 m high, and one control point. */
function checkpointCsv(n: number): string {
  const rows = Array.from({ length: n }, (_, i) => `cp${i + 1},${500005.5 + (i % 5) * 4},${4000012.5 + Math.floor(i / 5) * 3},100.1,independent,Car park`);
  return ['id,x,y,z,usage,stratum', ...rows, 'gcp1,500005.5,4000012.5,100,control,'].join('\n') + '\n';
}

async function savedBy(page: Page, button: Locator): Promise<{ name: string; bytes: Buffer }> {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), button.click()]);
  return { name: d.suggestedFilename(), bytes: readFileSync((await d.path())!) };
}

async function filesOf(bytes: Buffer): Promise<Map<string, string>> {
  const { readZipDirectory, readZipEntry } = await import('../../src/io/zipRead');
  const blob = new Blob([new Uint8Array(bytes)]);
  const out = new Map<string, string>();
  for (const e of await readZipDirectory(blob)) out.set(e.name, new TextDecoder().decode(await readZipEntry(blob, e)));
  return out;
}

async function analyse(page: Page): Promise<void> {
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
}

async function openScanAndAnalyse(page: Page, url = '/?test=1'): Promise<void> {
  await page.goto(url);
  await dropBytes(page, (await geomFixtures()).geomA, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await analyse(page);
}

/** Open the check and compare 20 checkpoints. Returns the open dialog. */
async function compareTwenty(page: Page): Promise<Locator> {
  await firePaletteAction(page, 'compare with checkpoints', 'Compare with checkpoints');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Checkpoint file', { exact: true }).setInputFiles({ name: 'checks.csv', mimeType: 'text/csv', buffer: Buffer.from(checkpointCsv(20)) });
  await dialog.getByLabel(/^Tolerance in m/).fill('0.15');
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(dialog).toContainText('Within ±0.15 m: 20 of the 20 independent checkpoints on the terrain.', { timeout: 30_000 });
  return dialog;
}

/** Whether the review package dialog offers the checkpoint summary. */
async function summaryOffered(page: Page): Promise<boolean> {
  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  await expect(make.getByRole('checkbox', { name: 'Scan report (PDF)' })).toBeVisible({ timeout: 30_000 });
  const offered = await make.getByRole('checkbox', { name: 'Checkpoint summary' }).isVisible();
  await page.keyboard.press('Escape');
  await expect(make).toHaveCount(0);
  return offered;
}

test('checkpoints give one set of counts on screen, in both saves and in a review package', async ({ page, browser }, info) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  const watch = (p: Page): void => { p.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); }); };
  watch(page);
  const scan = (await geomFixtures()).geomA;
  await page.goto('/?test=1');
  await dropBytes(page, scan, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });

  await firePaletteAction(page, 'compare with checkpoints', 'Compare with checkpoints');
  const dialog = page.getByRole('dialog');
  const zipButton = dialog.getByRole('button', { name: 'Save CSV and summary (ZIP)' });
  await expect(zipButton).toBeDisabled({ timeout: 30_000 });
  await expect(zipButton).toHaveAttribute('title', 'Press Compare first');
  const choose = (n: number) => dialog.getByLabel('Checkpoint file', { exact: true }).setInputFiles({ name: 'checks.csv', mimeType: 'text/csv', buffer: Buffer.from(checkpointCsv(n)) });
  const compare = dialog.getByRole('button', { name: 'Compare', exact: true });

  await choose(19);
  await dialog.getByLabel(/^Tolerance in m/).fill('0.15');
  await compare.click();
  await expect(dialog).toContainText('Within ±0.15 m: 19 of the 19 independent checkpoints on the terrain.');
  await expect(dialog).toContainText('No accuracy figure');

  await choose(20);
  await expect(zipButton).toBeDisabled();
  await compare.click();
  await expect(dialog).toContainText('Within ±0.15 m: 20 of the 20 independent checkpoints on the terrain.');
  await expect(dialog).toContainText('Terrain minus survey over 20 checkpoints: RMSE 0.100 m');

  // Both saves, and a phone-width layout that keeps them on screen.
  const csv = await savedBy(page, dialog.getByRole('button', { name: 'Save results CSV' }));
  expect(csv.name).toBe('geom-a-checkpoints.csv');
  expect(csv.bytes.toString('utf8')).not.toContain('schema_version');
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  for (const b of [compare, zipButton]) {
    await b.scrollIntoViewIfNeeded();
    const box = (await b.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  await page.setViewportSize(wide);
  await zipButton.focus();
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.keyboard.press('Enter')]);
  expect(d.suggestedFilename()).toBe('geom-a-checkpoints-v2.zip');
  await expect(dialog.getByRole('status', { name: 'Checkpoint status' })).toHaveText('ZIP saved.');
  await expect(dialog.getByRole('status', { name: 'Checkpoint status' })).toBeInViewport();
  const files = await filesOf(readFileSync((await d.path())!));
  expect([...files.keys()]).toEqual(['checkpoint-v2.csv', 'summary.json']);
  expect(files.get('checkpoint-v2.csv')!.trimEnd().split('\n')).toHaveLength(22);
  const summary = JSON.parse(files.get('summary.json')!) as Record<string, unknown>;
  expect(summary).toMatchObject({
    schemaVersion: 2, sourceId: `sha256:${createHash('sha256').update(scan).digest('hex')}`, crs: 'WGS 84 / UTM zone 13N (EPSG:32613)', unit: 'm', tolerance: 0.15,
    counts: { total: 21, otherInGrid: 1, declaredInGrid: 20, returnedDeclared: 20, missingDeclared: 0, withinTolerance: 20, reportedRows: 20 },
  });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // The package: unticked by default, previewed, then format 2 with a format 1 copy.
  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  const tick = make.getByRole('checkbox', { name: 'Checkpoint summary' });
  await expect(tick).not.toBeChecked({ timeout: 30_000 });
  await tick.check();
  const holds = make.getByRole('region', { name: 'What the checkpoint summary holds' });
  await expect(holds).toContainText('Within ±0.15 m: 20 of 20.');
  await expect(holds).toContainText('stratum-1 (20)');
  await expect(holds.getByRole('checkbox', { name: 'Include stratum names (Car park)' })).not.toBeChecked();
  await make.getByRole('checkbox', { name: 'Scan report (PDF)' }).uncheck();
  await make.getByRole('button', { name: 'Create package' }).click();
  const preview = page.locator('.olv-review-panel');
  await expect(preview).toContainText('Analysis records (archived)', { timeout: 60_000 });
  await expect(preview).toContainText('The format 1 copy leaves out: Checkpoint summary (geom-a.las).');
  const packed = await savedBy(page, preview.getByRole('button', { name: 'Download package' }));
  const copy = await savedBy(page, preview.getByRole('button', { name: 'Download format 1 copy' }));
  const inside = await filesOf(packed.bytes);
  expect(JSON.parse(inside.get('review.json')!)).toMatchObject({ version: 2, analysisRecords: [{ kind: 'checkpoint-summary' }] });
  const record = inside.get('analysis/checkpoint-summary-1.json')!;
  expect(record).not.toContain('Car park');
  expect(record).not.toContain('cp1"');
  expect(JSON.parse(record)).toMatchObject({ payload: { terrainId: summary.terrainId, comparisonId: summary.comparisonId, counts: summary.counts } });
  expect(JSON.parse((await filesOf(copy.bytes)).get('review.json')!)).toMatchObject({ version: 1, project: { 'Not in this copy': 'Checkpoint summary (geom-a.las)' } });

  const context = await browser.newContext({ baseURL: info.project.use.baseURL, storageState: info.project.use.storageState, viewport: info.project.use.viewport });
  const fresh = await context.newPage();
  watch(fresh);
  for (const [file, shown] of [[packed, true], [copy, false]] as const) {
    await fresh.goto('/?test=1');
    await expect(fresh.locator('.olv-empty-title')).toBeVisible();
    await dropBytes(fresh, new Uint8Array(file.bytes), file.name);
    const review = fresh.locator('.olv-review-panel');
    await expect(review).toContainText('Whole-file SHA-256 recorded', { timeout: 60_000 });
    if (shown) await expect(review).toContainText('Within ±0.15 m: 20 of 20.');
    else await expect(review).toContainText('Not in this copy: Checkpoint summary (geom-a.las)');
    await expect(review.getByText('Analysis records (archived)')).toHaveCount(shown ? 1 : 0);
    await expect(fresh.locator('.olv-layer')).toHaveCount(0);
  }
  await context.close();
  expect(errors).toEqual([]);
});

test('a new terrain analysis of the same scan ends the comparison and its saves', async ({ page }) => {
  test.setTimeout(240_000);
  const downloads: string[] = [];
  page.on('download', (d) => { downloads.push(d.suggestedFilename()); });
  await openScanAndAnalyse(page);
  const dialog = await compareTwenty(page);

  // The dialog covers the panel, so the run is started from the page.
  const run = page.locator('.olv-analyse-run');
  await run.evaluate((b) => { (b as HTMLButtonElement).click(); });
  const status = dialog.getByRole('status', { name: 'Checkpoint status' });
  const CHANGED = 'The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.';
  await expect(async () => {
    await dialog.getByRole('button', { name: 'Save CSV and summary (ZIP)' }).click();
    await expect(status).toContainText(CHANGED, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  const before = downloads.length;
  await expect(dialog.getByRole('button', { name: 'Save results CSV' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(dialog).toContainText(CHANGED);
  await expect(dialog.getByRole('button', { name: 'Save CSV and summary (ZIP)' })).toBeDisabled();
  expect(downloads).toHaveLength(before);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await summaryOffered(page)).toBe(false);

  // Compared again on the new terrain, then run under another coordinate system.
  await compareTwenty(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await summaryOffered(page)).toBe(true);
  await assignScanCrs(page, '32614');
  expect(await summaryOffered(page)).toBe(false);
  await analyse(page);
  await expect(run).toBeEnabled({ timeout: 60_000 });
  expect(await summaryOffered(page)).toBe(false);
});

test('checkpoints are compared and saved on a page served over plain HTTP', async ({ baseURL }, info) => {
  // Only Chromium takes the flag that maps the host name.
  test.skip(info.project.name !== 'deterministic', 'the host mapping is a Chromium flag');
  test.setTimeout(120_000);
  // A plain HTTP page on another host than localhost is not a secure context.
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP 10.9.9.9 localhost'] });
  try {
    const context = await browser.newContext({ storageState: info.project.use.storageState as string | undefined, viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
    await openScanAndAnalyse(page, `http://10.9.9.9:${new URL(baseURL!).port}/?test=1`);
    expect(await page.evaluate(() => [isSecureContext, typeof crypto.randomUUID])).toEqual([false, 'undefined']);
    const dialog = await compareTwenty(page);
    expect((await savedBy(page, dialog.getByRole('button', { name: 'Save CSV and summary (ZIP)' }))).name).toBe('geom-a-checkpoints-v2.zip');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
