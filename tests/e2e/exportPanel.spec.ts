import { test, expect, type Page, type Locator } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { assignScanCrs, dropDenseGridPly, dropTerrainAccessUtmLas, showWorkspaceMode } from './helpers';
import { dropBytes, geomFixtures } from './geomFixtures';
import { loadLas } from '../../src/io/loadLas';
import { readZipDirectory, readZipEntry } from '../../src/io/zipRead';
import { buildSourceLas, parseLasRecords, spreadRecords } from '../helpers/sourceLasQuantisation';

/**
 * In-project Export / Convert panel — converts the open cloud to another
 * format. Needs a loaded scan (WebGL), so it runs where a GPU context exists.
 */

/**
 * Load a scan via `drop`, switch to the Output workspace mode, and return the
 * Export panel expanded (panels mount collapsed).
 */
async function openExportPanel(page: Page, drop: (page: Page) => Promise<void>, crs = false): Promise<Locator> {
  await page.goto('/?test=1');
  await drop(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  if (crs) await assignScanCrs(page);
  // The Export panel lives in the Output workspace mode.
  await showWorkspaceMode(page, 'output');

  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) {
    await panel.locator('.olv-panel-head').click();
  }
  return panel;
}

test('after a scan loads, the Export panel offers formats and exports a file', async ({ page }) => {
  const panel = await openExportPanel(page, dropDenseGridPly);

  // LAS active by default. LAZ is a compression of the LAS formats, so it has
  // no format pill and the Compression row offers it.
  await expect(panel.locator('.olv-bc-pill.is-active', { hasText: 'LAS' })).toBeVisible();
  await expect(panel.locator('.olv-bc-pills').first().locator('.olv-bc-pill', { hasText: 'LAZ' })).toHaveCount(0);
  const compress = panel.locator('.olv-export-fullres', { hasText: 'Compression' });
  await expect(compress).toBeVisible();
  await expect(compress.locator('.olv-bc-pill')).toHaveText(['None', 'LAZ (.laz)', 'Gzip (.las.gz)']);

  // Full-resolution toggle is present. The small test grid isn't reduced, so
  // the box is disabled with an honest "already full resolution" note. Target it
  // by accessible name — the export panel reuses the `olv-export-fullres-*`
  // classes across the full-res / compress / classification option rows.
  await expect(panel.getByRole('checkbox', { name: 'Convert at full resolution' })).toBeVisible();
  await expect(panel.locator('.olv-export-fullres-hint', { hasText: /full resolution/i })).toBeVisible();

  // Pick XYZ (small text output) and export → a download fires. Text output
  // cannot be compressed, so the Compression row goes.
  await panel.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await expect(compress).toBeHidden();
  const downloadPromise = page.waitForEvent('download', (d) => /\.xyz$/i.test(d.suggestedFilename()));
  // The converter's own Export button (the deliverables moved here from the
  // Inspector also carry `.olv-export-btn`, so target the converter class).
  await panel.locator('.olv-bc-convert').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.xyz$/);

  // Status confirms the export and reports points.
  await expect(panel.locator('.olv-export-status')).toContainText(/points|Exported/i);
});

test('a choice made with the keyboard keeps the focus on the button that was pressed', async ({ page }) => {
  const panel = await openExportPanel(page, dropDenseGridPly, true);
  for (const [name, key] of [['LAS 1.2', 'Enter'], ['LAZ (.laz)', 'Space'], ['Reproject', 'Enter'], ['Keep', 'Space'], ['XYZ', 'Enter']] as const) {
    const pill = panel.locator('.olv-bc-pill').getByText(name, { exact: true }).first();
    await pill.focus();
    await page.keyboard.press(key);
    await expect(pill).toHaveAttribute('aria-pressed', 'true');
    await expect(pill).toBeFocused();
  }
});

// The build gives the readers this constant; the test runs them from source.
(globalThis as Record<string, unknown>).__OLV_DEV_FLAGS__ ??= false;

/** Each point of a LAS or LAZ file in millimetres, sorted, so two files compare whatever their record order. */
async function pointsOf(bytes: Uint8Array, kind: 'las' | 'laz'): Promise<string[]> {
  const cloud = await loadLas(new Uint8Array(bytes).buffer, kind, `site.${kind}`, 1);
  return Array.from({ length: cloud.pointCount }, (_, i) => cloud.worldXYZ(i).map((v) => Math.round(v * 1000)).join(' ')).sort();
}

test('an export compressed as LAZ holds every point of the scan', async ({ page }) => {
  test.setTimeout(90_000);
  const { geomA } = await geomFixtures();
  const panel = await openExportPanel(page, (p) => dropBytes(p, geomA, 'site.las'));
  const laz = panel.locator('.olv-export-fullres', { hasText: 'Compression' }).locator('.olv-bc-pill', { hasText: 'LAZ (.laz)' });
  await laz.click();
  await expect(laz).toHaveAttribute('aria-pressed', 'true');
  const [download] = await Promise.all([page.waitForEvent('download'), panel.locator('.olv-bc-convert').click()]);
  expect(download.suggestedFilename()).toMatch(/\.laz$/);
  const written = readFileSync((await download.path())!);
  expect(written.length).toBeLessThan(geomA.length / 2);
  const source = await pointsOf(geomA, 'las');
  expect(source).toHaveLength(30_351);
  expect(await pointsOf(written, 'laz')).toEqual(source);
});

test('Ground points (CSV) writes one ground return of the file per grid cell', async ({ page }) => {
  test.setTimeout(90_000);
  const panel = await openExportPanel(page, dropTerrainAccessUtmLas);
  await panel.getByRole('button', { name: 'Ground points (CSV)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ground points' });
  await expect(dialog.getByRole('button', { name: 'Save ZIP' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Preview selection' }).click();
  await expect(dialog.locator('.olv-ground-summary')).toContainText('Ground (class 2): 900.', { timeout: 30_000 });
  await expect(dialog.locator('.olv-ground-summary')).toContainText('Spacing: 2 m.');
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Save ZIP' }).click()]);
  expect(download.suggestedFilename()).toBe('terrain-access-utm-ground-points.zip');
  await expect(dialog).toHaveCount(0);

  const zip = new Blob([new Uint8Array(readFileSync((await download.path())!))]);
  const files = new Map<string, Uint8Array>();
  for (const e of await readZipDirectory(zip)) files.set(e.name, await readZipEntry(zip, e));
  expect([...files.keys()].sort()).toEqual(['README.md', 'ground-points.csv', 'metadata.json']);
  const csv = files.get('ground-points.csv')!;
  const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
  const source = readFileSync(fileURLToPath(new URL('../fixtures/terrain-access-utm.las', import.meta.url)));
  const about = JSON.parse(new TextDecoder().decode(files.get('metadata.json')));
  expect(about.csv.sha256).toBe(sha(csv));
  expect(about.source.sha256).toBe(sha(source));
  expect(about.selection.spacing.value).toBe(2);

  const [head, ...lines] = new TextDecoder().decode(csv).trimEnd().split('\n');
  expect(head).toBe('x,y,z');
  const rows = lines.map((l) => l.split(',').map(Number));
  const [ox, oy] = about.selection.gridOrigin.survey.map(Number);
  const cell = (x: number, y: number): string => `${Math.floor((x - ox) / 2 + 1e-6)} ${Math.floor((y - oy) / 2 + 1e-6)}`;
  const inFile = await pointsOf(source, 'las');
  const occupied = new Set(inFile.map((p) => { const [x, y] = p.split(' ').map((v) => Number(v) / 1000); return cell(x!, y!); }));
  // One row in each occupied cell, and every row is a point of the file.
  expect(new Set(rows.map(([x, y]) => cell(x!, y!)))).toEqual(occupied);
  expect(rows).toHaveLength(occupied.size);
  const known = new Set(inFile);
  expect(rows.filter((row) => !known.has(row.map((v) => Math.round(v * 1000)).join(' ')))).toEqual([]);
});

test('the scan report is written on the paper and orientation chosen beside its button', async ({ page }) => {
  test.setTimeout(120_000);
  await openExportPanel(page, dropTerrainAccessUtmLas);
  const button = page.getByRole('button', { name: 'Scan report (PDF)', exact: true });
  if (!(await button.isVisible())) await page.locator('summary', { hasText: 'PDF report' }).click();
  await expect(button).toBeEnabled({ timeout: 20_000 });
  for (const [paper, orientation, width, height] of [['a3', 'landscape', 1190.55, 841.89], ['letter', 'portrait', 612, 792]] as const) {
    await page.getByRole('combobox', { name: 'PDF report paper size' }).selectOption(paper);
    await page.getByRole('combobox', { name: 'PDF report orientation' }).selectOption(orientation);
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), button.click()]);
    const pdf = await PDFDocument.load(readFileSync((await download.path())!));
    expect(pdf.getPageCount()).toBeGreaterThan(0);
    for (const p of pdf.getPages()) {
      const size = p.getSize();
      expect(Math.abs(size.width - width), `${paper} width`).toBeLessThan(1);
      expect(Math.abs(size.height - height), `${paper} height`).toBeLessThan(1);
    }
    await expect(button).toBeEnabled({ timeout: 20_000 });
  }
});

test('a scan with no CRS cannot select LAS 1.4 and states why', async ({ page }) => {
  const panel = await openExportPanel(page, dropDenseGridPly);
  await expect(panel.locator('.olv-bc-pill', { hasText: 'LAS 1.4' })).toBeDisabled();
  await expect(panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('#olv-export-las14-note')).toContainText('require a coordinate system');
});

/**
 * `src/convert/writeLas` reads the Vite-`define` global `__BUILD_IDENTITY__` at
 * module load, which the Playwright TS transform does not define, so the writer
 * is imported after the global is stubbed — same pattern as
 * `tests/e2e/batchConverter.spec.ts` and `twoScanMount.spec.ts`.
 */
async function loadLasWriter(): Promise<typeof import('../../src/convert/writeLas').writeLas14> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test',
    commit: 'unknown',
    dirty: false,
    builtAt: '1970-01-01T00:00:00.000Z',
  };
  return (await import('../../src/convert/writeLas')).writeLas14;
}

/** Drop raw bytes as a named file onto the app, the same synthesised-DataTransfer path every drop test uses. */
async function dropLasBytes(page: Page, bytes: Uint8Array, name: string): Promise<void> {
  const dataTransfer = await page.evaluateHandle(
    ({ b, n }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(b)], n));
      return dt;
    },
    { b: [...bytes], n: name },
  );
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

/**
 * Read each point's classification straight out of a written LAS file, masked
 * to the legacy 5-bit field the way a real LAS 1.2 reader would — proving what
 * actually landed on disk rather than trusting the app's own status line.
 */
async function readLegacyClasses(filePath: string, count: number): Promise<number[]> {
  const { parseLasHeader } = await import('../../src/io/lasHeader');
  const bytes = readFileSync(filePath);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const header = parseLasHeader(buffer);
  const view = new DataView(buffer);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const rp = header.offsetToPointData + i * header.pointDataRecordLength;
    out.push(view.getUint8(rp + 15) & 0x1f);
  }
  return out;
}

/**
 * LAS 1.2 class-wrap opt-in — the in-project Export panel's counterpart to
 * `batchConverter.spec.ts`'s equivalent test. A real LAS 1.4 source (classes 64
 * and 200, which do not fit the legacy 5-bit field) is loaded as the ACTIVE
 * scan rather than queued in the batch modal, driving the panel's own gate.
 */
test('Export panel: LAS 1.2 class-wrap opt-in previews, refuses, then writes wrapped', async ({ page }) => {
  const writeLas14 = await loadLasWriter();
  const { legacyClassWrapRefusal, legacyClassWrapWarning, countLegacyClassWrap } =
    await import('../../src/convert/legacyClassGuard');

  const classes = [2, 64, 200];
  const las = writeLas14({
    count: classes.length,
    x: Float64Array.from([0, 1, 2]),
    y: Float64Array.from([0, 1, 0]),
    z: Float64Array.from([0, 0, 1]),
    classification: Uint8Array.from(classes),
  });

  const panel = await openExportPanel(page, (p) => dropLasBytes(p, las, 'high-classes.las'), true);
  // Wait for the classification to actually be attached — a scan-independent
  // row that shows whenever the cloud carries a classification, regardless of
  // format — before touching the format pills, so a slower engine's decode
  // can't leave the LAS 1.2 click racing an empty `summaryInfo()`.
  await expect(panel.getByRole('checkbox', { name: 'Include classification' })).toBeVisible({ timeout: 20_000 });

  // The opt-in exists only for LAS 1.2; the default LAS 1.4 keeps the full byte.
  const optIn = panel.locator('.olv-export-fullres', { hasText: 'Allow classes above 31 to wrap' });
  await expect(optIn).toBeHidden();
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();

  // The live preview states the same refusal the write gate would give,
  // fetched from the same shared constant the unit test pins, and the box it
  // names comes into view with it.
  const wrap = countLegacyClassWrap(Uint8Array.from(classes));
  const refusal = legacyClassWrapRefusal(wrap);
  await expect(panel.locator('.olv-export-summary-note')).toHaveText(refusal, { timeout: 10_000 });
  await expect(optIn).toBeVisible();

  // Refused without the opt-in: the status carries the refusal, and no file
  // reaches the browser's download queue.
  let downloadFired = false;
  page.once('download', () => { downloadFired = true; });
  await panel.locator('.olv-bc-convert').click();
  await expect(panel.locator('.olv-export-status')).toHaveText(refusal, { timeout: 10_000 });
  expect(downloadFired, 'a file was written despite the refusal').toBe(false);

  // Opt in: the same file converts, and the written classes read back wrapped
  // to their low 5 bits — 64 as 0, 200 as 8 — exactly as the hint documents.
  await optIn.locator('input[type="checkbox"]').check();
  const downloadPromise = page.waitForEvent('download');
  await panel.locator('.olv-bc-convert').click();
  const download = await downloadPromise;
  await expect(panel.locator('.olv-export-status')).toContainText('with 1 warning');
  await expect(panel.locator('.olv-conv-note')).toHaveText(legacyClassWrapWarning(wrap.points));

  const path = await download.path();
  if (!path) throw new Error('download produced no local path');
  const written = await readLegacyClasses(path, classes.length);
  expect(written).toEqual(classes.map((c) => c & 0x1f));
});

/**
 * LAS 1.2 class reinterpretation opt-in. Class 10 is Rail in a LAS 1.4 source
 * and reserved in LAS 1.2, so the number would be written with another
 * meaning. The write is refused with LAS 1.2 still selected, and writes the
 * number unchanged once its own opt-in is ticked.
 */
test('Export panel: LAS 1.2 refuses a class that changes meaning, then writes it once allowed', async ({ page }) => {
  const writeLas14 = await loadLasWriter();
  const { LEGACY_CLASS_REINTERPRETATION_OPT_IN } = await import('../../src/convert/types');

  const classes = [2, 10, 10];
  const las = writeLas14({
    count: classes.length,
    x: Float64Array.from([0, 1, 2]),
    y: Float64Array.from([0, 1, 0]),
    z: Float64Array.from([0, 0, 1]),
    classification: Uint8Array.from(classes),
  });

  const panel = await openExportPanel(page, (p) => dropLasBytes(p, las, 'rail.las'), true);
  await expect(panel.getByRole('checkbox', { name: 'Include classification' })).toBeVisible({ timeout: 20_000 });

  // The box stays hidden until the refusal names it.
  const optIn = panel.locator('.olv-export-fullres', { hasText: LEGACY_CLASS_REINTERPRETATION_OPT_IN });
  await expect(optIn).toBeHidden();
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(optIn).toBeHidden();

  let downloadFired = false;
  page.once('download', () => { downloadFired = true; });
  await panel.locator('.olv-bc-convert').click();
  const status = panel.locator('.olv-export-status');
  await expect(status).toContainText('LAS 1.2 was not written', { timeout: 10_000 });
  await expect(status).toContainText('class 10');
  await expect(status).toContainText(LEGACY_CLASS_REINTERPRETATION_OPT_IN);
  await expect(status).toContainText('Choose LAS 1.4');
  await expect(panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' })).toHaveClass(/is-active/);
  expect(downloadFired, 'a file was written despite the refusal').toBe(false);
  await expect(optIn).toBeVisible();

  await optIn.locator('input[type="checkbox"]').check();
  const downloadPromise = page.waitForEvent('download');
  await panel.locator('.olv-bc-convert').click();
  const download = await downloadPromise;
  await expect(status).toContainText('with 1 warning');
  await expect(panel.locator('.olv-conv-note')).toContainText(/^Class 10 \(2 points\)/);

  const path = await download.path();
  if (!path) throw new Error('download produced no local path');
  expect(await readLegacyClasses(path, classes.length)).toEqual(classes);
});

/**
 * The wrap opt-in row shows only while the preview or a refusal names it. For
 * a cloud whose classes all already fit, neither does: the row stays hidden,
 * the live preview says nothing about wrapping and the plain export proceeds
 * unchanged. Pinned in Node by `tests/exportPanelLegacyClassWrap.test.ts`
 * ("classes all fit" / "stays hidden for LAS 1.2 when every class fits");
 * this is its live-browser counterpart.
 */
test('Export panel: a scan whose classes stay at or below 31 exports unchanged, opt-in untouched', async ({ page }) => {
  const writeLas14 = await loadLasWriter();
  const las = writeLas14({
    count: 4,
    x: Float64Array.from([0, 1, 2, 3]),
    y: Float64Array.from([0, 1, 0, 1]),
    z: Float64Array.from([0, 0, 1, 1]),
    classification: Uint8Array.from([0, 2, 6, 31]),
  });

  const panel = await openExportPanel(page, (p) => dropLasBytes(p, las, 'low-classes.las'));
  await expect(panel.getByRole('checkbox', { name: 'Include classification' })).toBeVisible({ timeout: 20_000 });

  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  const optIn = panel.locator('.olv-export-fullres', { hasText: 'Allow classes above 31 to wrap' });
  await expect(optIn).toBeHidden();
  const optInBox = optIn.locator('input[type="checkbox"]');
  await expect(optInBox).not.toBeChecked();

  // The preview never mentions wrapping — there is nothing to wrap.
  await expect(panel.locator('.olv-export-summary-note')).not.toContainText(/wrap|above 31|5-bit|5 bits/i);

  const downloadPromise = page.waitForEvent('download');
  await panel.locator('.olv-bc-convert').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.las$/);
  await expect(panel.locator('.olv-export-status')).not.toContainText(/refused|not written/i);
  await expect(optIn).toBeHidden();
});

/**
 * No classification at all: there is nothing for a legacy write to wrap
 * regardless of format, so the row stays hidden for every format.
 */
test('Export panel: a scan with no classification shows no wrap checkbox for any format', async ({ page }) => {
  // dropDenseGridPly carries RGB only, no classification channel
  const panel = await openExportPanel(page, dropDenseGridPly);
  await expect(panel.getByRole('checkbox', { name: 'Include classification' })).toHaveCount(0);

  const optIn = panel.locator('.olv-export-fullres', { hasText: 'Allow classes above 31 to wrap' });
  await expect(optIn).toBeHidden();
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(optIn).toBeHidden();
});

/**
 * A source LAS with a 1 cm scale and its own offset exports from the panel with
 * the same scale, offset and integer records. The source is built byte by byte
 * outside the app, so the comparison is against the source's integers.
 */
for (const pill of ['LAS 1.4', 'LAS 1.2']) {
  test(`Export panel: ${pill} keeps the source scale, offset and integer records`, async ({ page }) => {
    const scale: [number, number, number] = [0.01, 0.01, 0.01];
    const offset: [number, number, number] = [500000, 4100000, 100];
    const records = spreadRecords(500, 200, scale);
    const source = new Uint8Array(buildSourceLas({ version: '1.4', scale, offset, records }));

    const panel = await openExportPanel(page, (p) => dropLasBytes(p, source, 'cm-scale.las'), true);
    await expect(panel.getByRole('checkbox', { name: 'Include classification' })).toBeVisible({ timeout: 20_000 });
    await panel.locator('.olv-bc-pill', { hasText: pill }).click();

    const downloadPromise = page.waitForEvent('download');
    await panel.locator('.olv-bc-convert').click();
    const download = await downloadPromise;
    const path = await download.path();
    if (!path) throw new Error('download produced no local path');

    const out = parseLasRecords(new Uint8Array(readFileSync(path)));
    expect(out.scale).toEqual(scale);
    expect(out.offset).toEqual(offset);
    expect(out.count).toBe(records.length);
    expect(Array.from(out.records)).toEqual(records.flat());
    expect(out.vlrText).toContain('Scale/offset: kept from source');
  });
}

test('Export panel: LAS 1.2 refuses to drop the overlap flag, then writes once allowed', async ({ page }) => {
  const writeLas14 = await loadLasWriter();
  const { LEGACY_OVERLAP_DROP_OPT_IN } = await import('../../src/convert/types');
  const las = writeLas14({
    count: 3,
    x: Float64Array.from([0, 1, 2]),
    y: Float64Array.from([0, 1, 0]),
    z: Float64Array.from([0, 0, 1]),
    classification: Uint8Array.from([2, 2, 2]),
    classificationFlags: Uint8Array.from([0, 8, 8]),
  });

  const panel = await openExportPanel(page, (p) => dropLasBytes(p, las, 'overlap.las'), true);
  await expect(panel.getByRole('checkbox', { name: 'Include classification' })).toBeVisible({ timeout: 20_000 });
  const optIn = panel.locator('.olv-export-fullres', { hasText: LEGACY_OVERLAP_DROP_OPT_IN });
  await expect(optIn).toBeHidden();
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(optIn).toBeHidden();

  let downloadFired = false;
  page.once('download', () => { downloadFired = true; });
  await panel.locator('.olv-bc-convert').click();
  const status = panel.locator('.olv-export-status');
  await expect(status).toContainText('LAS 1.2 was not written', { timeout: 10_000 });
  await expect(status).toContainText('2 points carry the overlap flag');
  await expect(status).toContainText(LEGACY_OVERLAP_DROP_OPT_IN);
  expect(downloadFired, 'a file was written despite the refusal').toBe(false);
  await expect(optIn).toBeVisible();

  await optIn.locator('input[type="checkbox"]').check();
  const downloadPromise = page.waitForEvent('download');
  await panel.locator('.olv-bc-convert').click();
  const download = await downloadPromise;
  expect(await download.path()).toBeTruthy();
});

test('Export panel: a malformed target EPSG is refused with a message, not cut down', async ({ page }) => {
  const writeLas14 = await loadLasWriter();
  const las = writeLas14(
    {
      count: 3,
      x: Float64Array.from([500000, 500001, 500002]),
      y: Float64Array.from([4100000, 4100001, 4100000]),
      z: Float64Array.from([0, 0, 1]),
    },
    { epsg: 32614 },
  );
  const panel = await openExportPanel(page, (p) => dropLasBytes(p, las, 'utm.las'));
  const assign = panel.locator('.olv-bc-pill', { hasText: 'Assign EPSG' });
  await expect(assign).toBeVisible({ timeout: 20_000 });
  await assign.click();
  await panel.locator('.olv-bc-field', { hasText: 'Target EPSG' }).locator('input').fill('4326junk');

  let downloadFired = false;
  page.once('download', () => { downloadFired = true; });
  // The button is marked unavailable with the reason, and still refuses when pressed.
  const exportBtn = panel.locator('.olv-bc-convert');
  await expect(exportBtn).toHaveAttribute('aria-disabled', 'true');
  await expect(exportBtn).toHaveAttribute('title', 'The target EPSG must be a whole number such as 32614, or EPSG:32614.');
  await exportBtn.click({ force: true });
  await expect(panel.locator('.olv-export-status')).toHaveText('The target EPSG must be a whole number such as 32614, or EPSG:32614.');
  expect(downloadFired, 'a file was written despite the refusal').toBe(false);
});
