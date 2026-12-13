import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { showWorkspaceMode } from './helpers';
import { wktForEpsg } from '../../src/io/epsgWkt';
import { buildReturnSource, readReturnLas, type ReturnRead } from '../helpers/returnMetadataLas';

/**
 * LAS 1.2 defines a pulse of at most five returns. Through the Export panel
 * and Batch convert, a LAS 1.2 export of a point whose return number or number
 * of returns is above 5 is refused, the opt-in writes both clamped to 5 and
 * records it, and LAS 1.4 keeps every original return field. Full pulses of 5
 * to 8 returns and isolated first returns of pulses of 5 to 7 are checked, and
 * each download is read with a byte reader independent of the app.
 */

test.setTimeout(90_000);

const WKT = wktForEpsg(32613)!;
const OPT_IN = 'Allow returns above 5 to be clamped';

const CASES = [
  { file: 'five.las', returns: 5, firstOnly: false, over: 0 },
  { file: 'six.las', returns: 6, firstOnly: false, over: 6 },
  { file: 'seven.las', returns: 7, firstOnly: false, over: 7 },
  { file: 'eight.las', returns: 8, firstOnly: false, over: 8 },
  { file: 'first-of-five.las', returns: 5, firstOnly: true, over: 0 },
  { file: 'first-of-six.las', returns: 6, firstOnly: true, over: 1 },
  { file: 'first-of-seven.las', returns: 7, firstOnly: true, over: 1 },
] as const;

type Case = (typeof CASES)[number];

const bytesOf = (c: Case): Buffer => Buffer.from(buildReturnSource({ returns: c.returns, wkt: WKT, firstOnly: c.firstOnly }));
const sourceReturns = (c: Case): number[] => Array.from({ length: c.firstOnly ? 1 : c.returns }, (_, i) => i + 1);
const refusalCount = (c: Case): string => `${c.over} point${c.over === 1 ? ' has' : 's have'} a return number or number of returns above 5`;

async function downloaded(page: Page, click: () => Promise<void>): Promise<ReturnRead> {
  const pending = page.waitForEvent('download', { timeout: 30_000 });
  await click();
  return readReturnLas(new Uint8Array(readFileSync((await (await pending).path())!)));
}

function expectKept(c: Case, out: ReturnRead): void {
  expect(out.records.map((p) => p.returnNumber)).toEqual(sourceReturns(c));
  expect(out.records.map((p) => p.returnCount)).toEqual(sourceReturns(c).map(() => c.returns));
}

function expectClamped(c: Case, out: ReturnRead): void {
  expect(out.version).toBe('1.2');
  expect(out.records.map((p) => p.returnNumber)).toEqual(sourceReturns(c).map((r) => Math.min(5, r)));
  expect(out.records.every((p) => p.returnCount === 5)).toBe(true);
  // The five header counts hold the actual returns 1 to 5, each once.
  expect(out.legacyBins).toEqual(c.firstOnly ? [1, 0, 0, 0, 0] : [1, 1, 1, 1, 1]);
  expect(out.text).toContain(`returns above 5 clamped to 5 on ${c.over} point`);
  expect(out.text).toContain('so return 6 of 7 reads as 5 of 5');
}

async function openPanel(page: Page, c: Case): Promise<Locator> {
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles({ name: c.file, mimeType: 'application/octet-stream', buffer: bytesOf(c) });
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  return panel;
}

async function openBatch(page: Page): Promise<Locator> {
  await page.goto('/');
  await page.locator('.olv-empty-formats-summary', { hasText: 'Compatible data' }).click();
  await page.locator('.olv-convert-chip').click();
  const dialog = page.locator('.olv-bc-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

for (const c of CASES) {
  test(`Export panel: ${c.file} in LAS 1.4 and LAS 1.2`, async ({ page }) => {
    const panel = await openPanel(page, c);
    const convert = () => panel.locator('.olv-bc-convert').click();
    await expect(panel.locator('.olv-bc-pill', { hasText: 'LAS 1.4' })).toHaveClass(/is-active/);
    const modern = await downloaded(page, convert);
    expect(modern.version).toBe('1.4');
    expectKept(c, modern);

    await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
    const optIn = panel.locator('.olv-export-fullres', { hasText: OPT_IN });
    if (c.over === 0) {
      const legacy = await downloaded(page, convert);
      expect(legacy.version).toBe('1.2');
      expectKept(c, legacy);
      await expect(optIn).toBeHidden();
      return;
    }
    await convert();
    const status = panel.locator('.olv-export-status');
    await expect(status).toContainText('LAS 1.2 was not written', { timeout: 20_000 });
    await expect(status).toContainText(refusalCount(c));
    await expect(status).toContainText('Choose LAS 1.4');
    await expect(status).toContainText(`"${OPT_IN}"`);
    await optIn.locator('input[type="checkbox"]').check();
    expectClamped(c, await downloaded(page, convert));
    await expect(panel.locator('.olv-conv-note', { hasText: 'written clamped to 5' })).toBeVisible();
  });

  test(`Batch convert: ${c.file} in LAS 1.4 and LAS 1.2`, async ({ page }) => {
    const dialog = await openBatch(page);
    await dialog.locator('.olv-file-input').setInputFiles({ name: c.file, mimeType: 'application/octet-stream', buffer: bytesOf(c) });
    const row = dialog.locator('.olv-bc-row');
    const download = () => row.locator('.olv-bc-row-dl').click();

    await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.4' }).click();
    await dialog.locator('.olv-bc-convert').click();
    await expect(row).toHaveClass(/is-ok/, { timeout: 20_000 });
    const modern = await downloaded(page, download);
    expect(modern.version).toBe('1.4');
    expectKept(c, modern);

    await dialog.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
    await dialog.locator('.olv-bc-convert').click();
    if (c.over === 0) {
      await expect(row).toHaveClass(/is-ok/, { timeout: 20_000 });
      const legacy = await downloaded(page, download);
      expect(legacy.version).toBe('1.2');
      expectKept(c, legacy);
      return;
    }
    await expect(row).toHaveClass(/is-error/, { timeout: 20_000 });
    const reason = row.locator('.olv-conv-note.is-error');
    await expect(reason).toContainText('LAS 1.2 was not written');
    await expect(reason).toContainText(refusalCount(c));
    await expect(reason).toContainText('Choose LAS 1.4');
    await expect(reason).toContainText(`"${OPT_IN}"`);
    await expect(row.locator('.olv-bc-row-dl')).toHaveCount(0);

    await dialog.locator('.olv-export-fullres', { hasText: OPT_IN }).locator('input[type="checkbox"]').check();
    await dialog.locator('.olv-bc-convert').click();
    await expect(row).toHaveClass(/is-ok/, { timeout: 20_000 });
    await expect(row.locator('.olv-conv-note.is-warn')).toContainText('written clamped to 5');
    expectClamped(c, await downloaded(page, download));
  });
}
