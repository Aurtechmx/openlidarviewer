import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { showWorkspaceMode } from './helpers';
import { wktForEpsg } from '../../src/io/epsgWkt';
import { buildReturnSource, readReturnLas, recordsWithReturn, sourceRgb } from '../helpers/returnMetadataLas';

/**
 * Acquisition fields and return metadata through the Export panel. An
 * uncoloured point format 6 source and a matched format 7 source with stored
 * RGB are opened, exported, and the downloads read with a byte reader
 * independent of the app.
 */

test.setTimeout(90_000);

const WKT = wktForEpsg(32613)!;
const INSTRUMENT = { scanAngle: [1000, -2000, 3000], channel: [1, 2, 3], edge: [1, 0, 1] };
const format6 = Buffer.from(buildReturnSource({ returns: 3, wkt: WKT, pdrf: 6, instrument: INSTRUMENT }));
const format7 = Buffer.from(buildReturnSource({ returns: 3, wkt: WKT, pdrf: 7, instrument: INSTRUMENT }));

async function openAndExport(page: Page, name: string, buffer: Buffer): Promise<Locator> {
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  return panel;
}

async function downloaded(page: Page, click: () => Promise<void>): Promise<Uint8Array> {
  const pending = page.waitForEvent('download', { timeout: 30_000 });
  await click();
  return new Uint8Array(readFileSync((await (await pending).path())!));
}

for (const c of [{ name: 'format6.las', buffer: format6, pdrf: 6 }, { name: 'format7.las', buffer: format7, pdrf: 7 }]) {
  test(`a LAS 1.4 export of ${c.name} keeps all five acquisition fields`, async ({ page }) => {
    const panel = await openAndExport(page, c.name, c.buffer);
    await expect(panel.locator('.olv-bc-pill', { hasText: 'LAS 1.4' })).toHaveClass(/is-active/);
    const bytes = await downloaded(page, () => panel.locator('.olv-bc-convert').click());
    const out = readReturnLas(bytes);
    await expect(panel.locator('.olv-export-status')).toContainText('Exported 3 points');
    expect(out.version).toBe('1.4');
    expect(out.pdrf).toBe(c.pdrf);
    expect(out.records.map((p) => p.scanAngle)).toEqual([1000, -2000, 3000]);
    expect(out.records.map((p) => p.channel)).toEqual([1, 2, 3]);
    expect(out.records.map((p) => p.edge)).toEqual([1, 0, 1]);
    expect(out.records.map((p) => p.userData)).toEqual([10, 11, 12]);
    expect(out.records.map((p) => p.scanDirection)).toEqual([0, 1, 0]);
    expect(out.text).not.toContain('acquisition-not-read');
    if (c.pdrf === 7) {
      // The stored 16-bit RGB of the control is kept beside the fields.
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const at = dv.getUint32(96, true);
      for (let i = 0; i < 3; i++) {
        expect([0, 1, 2].map((k) => dv.getUint16(at + i * 36 + 30 + k * 2, true))).toEqual(sourceRgb(i));
      }
    }
  });
}

test('a LAS 1.2 export runs the downgrade checks on the fields read again', async ({ page }) => {
  const { LEGACY_ACQUISITION_LOSS_OPT_IN } = await import('../../src/convert/types');
  const panel = await openAndExport(page, 'format6.las', format6);
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await panel.locator('.olv-bc-convert').click();
  const status = panel.locator('.olv-export-status');
  await expect(status).toContainText('LAS 1.2 was not written', { timeout: 20_000 });
  await expect(status).toContainText('scanner channel');
  const optIn = panel.locator('.olv-export-fullres', { hasText: LEGACY_ACQUISITION_LOSS_OPT_IN });
  await optIn.locator('input[type="checkbox"]').check();
  const out = readReturnLas(await downloaded(page, () => panel.locator('.olv-bc-convert').click()));
  expect(out.version).toBe('1.2');
  expect(out.records.map((p) => p.scanAngle)).toEqual([6, -12, 18]);
  expect(out.records.map((p) => p.userData)).toEqual([10, 11, 12]);
  expect(out.records.map((p) => p.edge)).toEqual([1, 0, 1]);
  expect(out.records.map((p) => p.scanDirection)).toEqual([0, 1, 0]);
});

test('LAS 1.2 header counts are exact for 5 returns, and 7 returns are refused until clamped to 5', async ({ page }) => {
  const { LEGACY_RETURN_CLAMP_OPT_IN } = await import('../../src/convert/types');
  const five = await openAndExport(page, 'five.las', Buffer.from(buildReturnSource({ returns: 5, wkt: WKT })));
  await five.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  const exact = readReturnLas(await downloaded(page, () => five.locator('.olv-bc-convert').click()));
  expect(exact.records.map((p) => p.returnNumber)).toEqual([1, 2, 3, 4, 5]);
  exact.legacyBins.forEach((count, k) => expect(count).toBe(recordsWithReturn(exact, k + 1)));

  const panel = await openAndExport(page, 'seven.las', Buffer.from(buildReturnSource({ returns: 7, wkt: WKT })));
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  await panel.locator('.olv-bc-convert').click();
  const status = panel.locator('.olv-export-status');
  await expect(status).toContainText('LAS 1.2 was not written', { timeout: 20_000 });
  await expect(status).toContainText('7 points have a return number or number of returns above 5');
  await panel.locator('.olv-export-fullres', { hasText: LEGACY_RETURN_CLAMP_OPT_IN }).locator('input[type="checkbox"]').check();
  const out = readReturnLas(await downloaded(page, () => panel.locator('.olv-bc-convert').click()));
  expect(out.records.map((p) => p.returnNumber)).toEqual([1, 2, 3, 4, 5, 5, 5]);
  // Returns 6 and 7 are written as 5 and counted in none of the five.
  expect(out.legacyBins).toEqual([1, 1, 1, 1, 1]);
  await expect(panel.locator('.olv-conv-note', { hasText: 'written clamped to 5' })).toBeVisible();
});

test('a LAS 1.4 export keeps the declaration that return numbers were generated', async ({ page }) => {
  const panel = await openAndExport(page, 'derived.las', Buffer.from(buildReturnSource({ returns: 3, wkt: WKT, synthetic: true })));
  const out = readReturnLas(await downloaded(page, () => panel.locator('.olv-bc-convert').click()));
  expect(out.globalEncoding).toBe(0x19);
  await panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' }).click();
  const legacy = readReturnLas(await downloaded(page, () => panel.locator('.olv-bc-convert').click()));
  expect(legacy.globalEncoding & 0x08).toBe(0);
  await expect(panel.locator('.olv-conv-note', { hasText: 'generated, not measured' })).toBeVisible();
});
