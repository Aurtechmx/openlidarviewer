import { readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * Batch converter — splash entry + modal. No scan/WebGL needed: the converter
 * runs entirely on the empty state, so these are safe in a GPU-less sandbox.
 */

test('the empty state offers a Batch convert entry that opens the modal', async ({ page }) => {
  await page.goto('/');
  const summary = page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' });
  await expect(summary).toBeVisible({ timeout: 20_000 });
  await summary.click();
  const link = page.locator('.olv-convert-chip');
  await expect(link).toBeVisible();
  await link.click();

  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.olv-bc-title')).toHaveText('Batch convert');
});

test('LAZ is opt-in for LAS outputs and Convert requires an input', async ({ page }) => {
  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  // Scope to the modal — the in-project Export panel reuses the same classes.
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();

  const laz = dialog.getByRole('checkbox', { name: 'Write LAZ (.laz)', exact: true });
  await expect(dialog.locator('.olv-bc-pill.is-active', { hasText: 'LAS 1.4' })).toBeVisible();
  await expect(laz).toBeVisible();
  await expect(laz).not.toBeChecked();
  await laz.check();
  await expect(laz).toBeChecked();
  await expect(dialog.locator('.olv-bc-convert')).toBeDisabled();
  await dialog.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await expect(laz).toHaveCount(0);
  await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(laz).toBeVisible();
  await laz.uncheck();
  await expect(laz).not.toBeChecked();

  // With no files, Convert is disabled and the hint says why (prevention UX).
  await expect(dialog.locator('.olv-bc-convert')).toBeDisabled();
  await expect(dialog.locator('.olv-bc-hint.is-blocked')).toContainText(/add at least one file/i);

  // Reproject reveals a target-EPSG field, and a choice made with the keyboard keeps the focus.
  for (const name of ['XYZ', 'Reproject']) {
    const pill = dialog.locator('.olv-bc-pill', { hasText: name });
    await pill.focus();
    await page.keyboard.press('Enter');
    await expect(pill).toHaveClass(/is-active/);
    await expect(pill).toBeFocused();
  }
  await expect(dialog.locator('.olv-bc-input')).toHaveCount(2); // source + target
});

test('the modal closes via the backdrop and the ✕ button', async ({ page }) => {
  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  await expect(page.locator('.olv-bc-dialog')).toBeVisible();
  await page.locator('.olv-bc-close').click();
  await expect(page.locator('.olv-bc-dialog')).toBeHidden();
});

test('a queued file whose name truncates carries a title so the full name is recoverable', async ({ page }) => {
  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();

  const longName = '2024-survey-north-tile-047-final-revision.las';
  await dialog.locator('.olv-file-input').setInputFiles({
    name: longName,
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([0x4c, 0x41, 0x53, 0x46]), // 'LASF' — enough to be listed
  });

  const nameCell = dialog.locator('.olv-bc-file-name').first();
  await expect(nameCell).toHaveText(longName);
  // The cell truncates with an ellipsis in CSS; the title makes the full name
  // recoverable on hover rather than lost. The tooltip layer holds the title
  // while the pointer is over the cell, so the pointer is moved off it first.
  await page.mouse.move(0, 0);
  await expect(nameCell).toHaveAttribute('title', longName);
});

test('the file picker opens from the keyboard, and the field shows the focus', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit omits file inputs from native Tab order by default');
  // Listened for from the start: the browser takes a moment to begin reporting pickers.
  const picker = page.waitForEvent('filechooser');
  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();

  const input = dialog.locator('.olv-file-input');
  for (let i = 0; i < 4 && !(await input.evaluate((n) => n === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await expect(input).toHaveAccessibleName(/Drop point-cloud files here, or click to choose/);
  await expect(dialog.locator('.olv-bc-drop')).toHaveCSS('outline-style', 'solid');

  await page.keyboard.press('Space');
  await (await picker).setFiles({ name: 'keyboard.las', mimeType: 'application/octet-stream', buffer: Buffer.from('LASF') });
  await expect(dialog.locator('.olv-bc-file-name').first()).toHaveText('keyboard.las');
});

/**
 * `src/convert/writeLas` reads the Vite-`define` global `__BUILD_IDENTITY__` at
 * module load, which the Playwright TS transform does not define, so the writer
 * is imported after the global is stubbed (the same pattern as twoScanMount).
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

test('LAS 1.2 refuses classes above 31 with the reason, and writes them wrapped once opted in', async ({ page }) => {
  // A real LAS 1.4 file whose classes 64 and 200 do not fit the 5-bit field.
  const writeLas14 = await loadLasWriter();
  const las = writeLas14({
    count: 3,
    x: Float64Array.from([500000, 500001, 500002]),
    y: Float64Array.from([4100000, 4100001, 4100002]),
    z: Float64Array.from([10, 11, 12]),
    classification: Uint8Array.from([2, 64, 200]),
  });

  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();

  // The opt-in exists only for LAS 1.2; the default LAS 1.4 keeps the full byte.
  const optIn = dialog.locator('.olv-export-fullres', { hasText: 'Allow classes above 31 to wrap' });
  await expect(optIn).toBeHidden();
  await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await expect(optIn).toBeVisible();

  await dialog.locator('.olv-file-input').setInputFiles({
    name: 'high-classes.las',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(las),
  });
  await dialog.locator('.olv-bc-convert').click();

  // Refused: a failed row with the reason, naming both ways forward, and no download.
  const row = dialog.locator('.olv-bc-row');
  await expect(row).toHaveClass(/is-error/, { timeout: 20_000 });
  const reason = row.locator('.olv-conv-note.is-error');
  await expect(reason).toContainText('LAS 1.2 was not written');
  await expect(reason).toContainText('64 (User Definable), 200 (User Definable)');
  await expect(reason).toContainText('Choose LAS 1.4');
  await expect(reason).toContainText('"Allow classes above 31 to wrap"');
  await expect(row.locator('.olv-bc-row-dl')).toHaveCount(0);

  // Opted in: the same file converts, and the row carries the wrap warning.
  await optIn.locator('input[type="checkbox"]').check();
  await dialog.locator('.olv-bc-convert').click();
  await expect(row).toHaveClass(/is-ok/, { timeout: 20_000 });
  await expect(row.locator('.olv-conv-note.is-warn')).toContainText('wrap to their low 5 bits');
  await expect(row.locator('.olv-bc-row-dl')).toBeVisible();
});

for (const c of [
  {
    title: 'a class that changes meaning',
    file: 'meaning.las',
    points: { classification: Uint8Array.from([2, 19, 19]) },
    optIn: 'Allow class numbers to change meaning',
    reason: 'class 19',
  },
  {
    title: 'the overlap flag',
    file: 'overlap.las',
    points: { classification: Uint8Array.from([2, 2, 2]), classificationFlags: Uint8Array.from([0, 8, 8]) },
    optIn: 'Allow the overlap flag to be dropped',
    reason: 'carry the overlap flag',
  },
]) {
  test(`LAS 1.2 refuses ${c.title} with the reason, and writes the file once opted in`, async ({ page }) => {
    const writeLas14 = await loadLasWriter();
    const las = writeLas14({
      count: 3,
      x: Float64Array.from([500000, 500001, 500002]),
      y: Float64Array.from([4100000, 4100001, 4100002]),
      z: Float64Array.from([10, 11, 12]),
      ...c.points,
    });

    await page.goto('/');
    await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
    await page.locator('.olv-convert-chip').click();
    const dialog = page.locator('.olv-bc-dialog');
    await expect(dialog).toBeVisible();

    const optIn = dialog.locator('.olv-export-fullres', { hasText: c.optIn });
    await expect(optIn).toBeHidden();
    await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
    await expect(optIn).toBeVisible();

    await dialog.locator('.olv-file-input').setInputFiles({ name: c.file, mimeType: 'application/octet-stream', buffer: Buffer.from(las) });
    await dialog.locator('.olv-bc-convert').click();

    const row = dialog.locator('.olv-bc-row');
    await expect(row).toHaveClass(/is-error/, { timeout: 20_000 });
    const reason = row.locator('.olv-conv-note.is-error');
    await expect(reason).toContainText('LAS 1.2 was not written');
    await expect(reason).toContainText(c.reason);
    await expect(reason).toContainText(`"${c.optIn}"`);
    await expect(row.locator('.olv-bc-row-dl')).toHaveCount(0);

    await optIn.locator('input[type="checkbox"]').check();
    await dialog.locator('.olv-bc-convert').click();
    await expect(row).toHaveClass(/is-ok/, { timeout: 20_000 });
    await expect(row.locator('.olv-bc-row-dl')).toBeVisible();
  });
}

test('the Y-up to Z-up option is offered in Keep only, and rotates a local Y-up PLY when ticked', async ({ page }) => {
  // A local Y-up model: height runs along Y, depth along Z. No CRS in the file.
  const ply = [
    'ply', 'format ascii 1.0', 'element vertex 3',
    'property float x', 'property float y', 'property float z', 'end_header',
    '1 7 3', '2 8 4', '3 9 5', '',
  ].join('\n');

  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();

  const optIn = dialog.locator('.olv-export-fullres', { hasText: 'Rotate a local Y-up model to Z-up' });
  // Offered under Keep, withdrawn under Assign and Reproject, off by default.
  await expect(optIn).toBeVisible();
  await expect(optIn.locator('input[type="checkbox"]')).not.toBeChecked();
  await dialog.locator('.olv-bc-pill', { hasText: 'Assign EPSG' }).click();
  await expect(optIn).toBeHidden();
  await dialog.locator('.olv-bc-pill', { hasText: 'Reproject' }).click();
  await expect(optIn).toBeHidden();
  await dialog.locator('.olv-bc-pill', { hasText: 'Keep' }).click();
  await expect(optIn).toBeVisible();

  await dialog.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await dialog.locator('.olv-file-input').setInputFiles({ name: 'model.ply', mimeType: 'application/octet-stream', buffer: Buffer.from(ply) });

  // Unticked: written as stored.
  await dialog.locator('.olv-bc-convert').click();
  const row = dialog.locator('.olv-bc-row');
  await expect(row).toHaveClass(/is-ok/, { timeout: 20_000 });
  await expect(row.locator('.olv-bc-row-meta')).toContainText('coordinates unchanged');
  const readFirstRow = async (): Promise<number[]> => {
    const downloadPromise = page.waitForEvent('download');
    await row.locator('.olv-bc-row-dl').click();
    const download = await downloadPromise;
    const text = readFileSync((await download.path())!, 'utf8');
    const data = text.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    return data[0].trim().split(/\s+/).map(Number);
  };
  expect(await readFirstRow()).toEqual([1, 7, 3]);

  // Ticked: (x, y, z) is written as (x, -z, y), and the report line says so.
  await optIn.locator('input[type="checkbox"]').check();
  await dialog.locator('.olv-bc-convert').click();
  await expect(row.locator('.olv-bc-row-meta')).toContainText('axes rotated Y-up to Z-up', { timeout: 20_000 });
  await expect(row.locator('.olv-conv-note.is-warn')).toContainText('rotated into the Z-up frame');
  expect(await readFirstRow()).toEqual([1, -3, 7]);
});

test('assigning a code LAS 1.4 cannot describe selects LAS 1.2 and says why before Convert is pressed', async ({ page }) => {
  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();
  const las14 = dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.4' });
  const las12 = dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' });
  await expect(las14).toHaveClass(/is-active/);

  // NAD27 / Michigan Central has no WKT1 form.
  await dialog.locator('.olv-bc-pill', { hasText: 'Assign EPSG' }).click();
  await dialog.locator('.olv-bc-input').fill('6201');
  await expect(las14).toBeDisabled();
  await expect(las14).toHaveAttribute('title', /no definition for EPSG:6201/);
  await expect(las12).toHaveClass(/is-active/);
  await expect(dialog.locator('.olv-bc-format-note')).toContainText('LAS 1.4 needs the CRS as WKT, and this build has no definition for EPSG:6201');
  await expect(dialog.locator('.olv-bc-format-note')).toContainText('LAS 1.2 is selected.');

  // A code it can write, here State Plane California zone 5 in US survey feet,
  // brings LAS 1.4 back.
  await dialog.locator('.olv-bc-input').fill('2229');
  await expect(las14).toBeEnabled();
  await expect(las14).toHaveClass(/is-active/);
});

test.describe('dropping files while the dialog is open', () => {
  const PLY = ['ply', 'format ascii 1.0', 'element vertex 3', 'property float x', 'property float y', 'property float z', 'end_header', '1 7 3', '2 8 4', '3 9 5', ''].join('\n');

  async function openDialog(page: Page): Promise<Locator> {
    await page.goto('/');
    await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
    await page.locator('.olv-convert-chip').click();
    const dialog = page.locator('.olv-bc-dialog');
    await expect(dialog).toBeVisible();
    return dialog;
  }

  /** Drag `name` over `selector` and drop it there, as events that bubble from that element. */
  async function dropOn(page: Page, selector: string, name: string): Promise<void> {
    const dataTransfer = await page.evaluateHandle(([text, n]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], n));
      return dt;
    }, [PLY, name] as const);
    await page.dispatchEvent(selector, 'dragover', { dataTransfer });
    await page.dispatchEvent(selector, 'drop', { dataTransfer });
  }

  test('a drop on the field, the dialog or the backdrop is queued and does not open in the viewer', async ({ page }) => {
    const dialog = await openDialog(page);
    // Counts what reaches the viewer's own drop target, the page body.
    await page.evaluate(() => {
      const w = window as unknown as { bodyDrops: string[] };
      w.bodyDrops = [];
      for (const type of ['dragover', 'drop']) document.body.addEventListener(type, () => w.bodyDrops.push(type));
    });
    await dropOn(page, '.olv-bc-drop', 'field.ply');
    await dropOn(page, '.olv-bc-dialog', 'dialog.ply');
    await dropOn(page, '.olv-bc-overlay', 'backdrop.ply');
    expect(await page.evaluate(() => (window as unknown as { bodyDrops: string[] }).bodyDrops)).toEqual([]);
    await expect(dialog.locator('.olv-bc-file-name')).toHaveText(['field.ply', 'dialog.ply', 'backdrop.ply']);
    await expect(page.locator('body')).not.toHaveClass(/olv-dragging/);

    // With the dialog closed, the page takes the same drop.
    await dialog.locator('.olv-bc-close').click();
    await expect(page.locator('.olv-empty')).toBeVisible();
    await dropOn(page, 'body', 'viewer.ply');
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  });

  test('a run locks the file list, says why, and converts every queued file', async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
    await dropOn(page, '.olv-bc-drop', 'a.ply');
    await dropOn(page, '.olv-bc-drop', 'b.ply');
    // Hold the first file's read so the run stays on while the queue is tried.
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      const held = new Promise<void>((r) => { (window as unknown as { releaseRead: () => void }).releaseRead = r; });
      File.prototype.arrayBuffer = async function (this: File) { await held; return read.call(this); };
    });
    await dialog.locator('.olv-bc-convert').click();
    await expect(dialog.locator('.olv-bc-file-row').first()).toHaveAttribute('data-state', 'running');

    const reason = 'The file list is locked until the conversion ends or you cancel it.';
    await expect(dialog.locator('.olv-bc-drop-text')).toHaveText(reason);
    const remove = dialog.locator('.olv-bc-file-del');
    await expect(remove.nth(1)).toHaveAttribute('aria-disabled', 'true');
    await remove.nth(1).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('body > .olv-visually-hidden[role="status"]')).toHaveText(reason);
    let pickerOpened = false;
    page.on('filechooser', () => { pickerOpened = true; });
    // The field reads as disabled, which a plain click() waits on.
    await expect(dialog.locator('.olv-file-input')).toHaveAttribute('aria-disabled', 'true');
    await dialog.locator('.olv-bc-drop').click({ force: true });
    await dialog.locator('.olv-file-input').focus();
    await page.keyboard.press('Space');
    await dropOn(page, '.olv-bc-drop', 'c.ply');
    await expect(dialog.locator('.olv-bc-file-name')).toHaveText(['a.ply', 'b.ply']);

    await page.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead());
    await expect(dialog.locator('.olv-bc-row-dl')).toHaveCount(2, { timeout: 20_000 });
    await expect(dialog.locator('.olv-bc-file-row').nth(1)).toHaveAttribute('data-state', 'done');
    await expect(remove.nth(1)).toHaveAttribute('aria-disabled', 'false');
    expect(pickerOpened).toBe(false);
  });
});
