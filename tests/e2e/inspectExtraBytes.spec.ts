import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { buildSyntheticCopc } from '../fixtures/copc/synthCopc';
import { wktForEpsg } from '../../src/io/epsgWkt';
import { SURVEY_FIELDS, SURVEY_WIDTH, descriptors, surveyExtra, surveyLas } from '../helpers/scalarFieldsLas';
import { dropBytes } from './geomFixtures';
import { framedScanCentre, waitForCameraSettled, waitForLoadIdle } from './helpers';

/**
 * The Inspect card reads the Extra Bytes of the picked record from the file: a
 * LAS record, a LAZ chunk through the decode worker, and a COPC node. The
 * record is known from the Index row, so each value is checked against the
 * formula its record was written with.
 */

/** Open a scan, turn Inspect on and click until a point is picked. */
async function pick(page: Page, bytes: Uint8Array, name: string): Promise<Locator> {
  await page.goto('/?test=1');
  await dropBytes(page, bytes, name);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 60_000 });
  await waitForLoadIdle(page);
  await waitForCameraSettled(page);
  await page.locator('.olv-tool', { hasText: 'Inspect' }).click();
  const card = page.locator('.olv-inspect-card');
  const canvas = page.locator('canvas').first();
  const box = (await canvas.boundingBox())!;
  const centre = await framedScanCentre(page);
  const steps = [0, 12, -12, 24, -24, 36, -36];
  let n = 0;
  await expect.poll(async () => {
    const d = steps[n++ % steps.length]!;
    await canvas.click({ position: { x: centre.x - box.x + d, y: centre.y - box.y + d } });
    return card.isVisible();
  }, { timeout: 60_000 }).toBe(true);
  return card;
}

/** The value beside a label of the card. */
async function row(card: Locator, label: string): Promise<string> {
  const value = card.locator('.olv-inspect-row').filter({ has: card.page().locator('.olv-inspect-row-label', { hasText: new RegExp(`^${label}`) }) });
  await expect(value).toHaveCount(1, { timeout: 60_000 });
  return (await value.locator('.olv-inspect-row-value').textContent()) ?? '';
}

const index = async (card: Locator): Promise<number> => Number((await row(card, 'Index')).replace(/,/g, ''));

async function expectSurveyFields(card: Locator): Promise<void> {
  const i = await index(card);
  expect(await row(card, 'amplitude')).toBe(String(i / 100));
  expect(await row(card, 'HeightAboveGround')).toBe(String(i / 4));
  await expect(card.locator('.olv-inspect-field-note')).toHaveText(['Producer\'s text: echo amplitude [dB]', 'Unit not stated']);
}

test('a LAS point lists its Extra Bytes fields', async ({ page }) => {
  test.setTimeout(180_000);
  const card = await pick(page, surveyLas(5000), 'survey.las');
  await expectSurveyFields(card);
});

test('a LAZ point lists the fields of its own record', async ({ page }) => {
  test.setTimeout(180_000);
  const card = await pick(page, readFileSync(new URL('../fixtures/validity-flags-pdrf7.laz', import.meta.url)), 'flags.laz');
  const i = await index(card);
  expect(await row(card, 'intensity_valid \\(validity field\\)')).toBe(i % 5 === 0 ? '0' : '1');
  expect(await row(card, 'gps_time_valid \\(validity field\\)')).toBe([1020, 1117, 1214, 1311, 1408].includes(i) ? '7' : i % 17 === 7 ? '0' : '1');
});

test('a COPC point lists the fields of its own record', async ({ page }) => {
  test.setTimeout(180_000);
  const card = await pick(page, await surveyCopc(), 'survey.copc.laz');
  await expectSurveyFields(card);
});

test('a file with no Extra Bytes shows no such section', async ({ page }) => {
  test.setTimeout(180_000);
  const card = await pick(page, surveyLas(5000, { record: null, width: 0, extra: () => new Uint8Array(0) }), 'plain.las');
  expect(await index(card)).toBeGreaterThanOrEqual(0);
  await expect(card.locator('.olv-inspect-fields')).toHaveCount(0);
});

test('Copy can be clicked on a card with many fields', async ({ page }) => {
  test.setTimeout(180_000);
  const fields = Array.from({ length: 14 }, (_, i) => ({ type: 7, name: `long_producer_field_name_${i}`, description: 'x'.repeat(32) }));
  const card = await pick(page, surveyLas(5000, { record: descriptors(fields), width: 112, extra: () => new Uint8Array(112).fill(255) }), 'many.las');
  await expect(card).toContainText('2 more fields are not listed. Copy has them all.', { timeout: 60_000 });
  // The click fails when the tool dock covers the button.
  await card.locator('.olv-inspect-copy').click({ timeout: 20_000 });
  await expect(card.locator('.olv-inspect-copied')).toBeVisible();
  expect(await card.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
});

/** One COPC node of 3,600 records on a 0.5 m grid, as a real LAZ chunk. */
async function surveyCopc(): Promise<Uint8Array> {
  // The package exports no path to its compressor, so its files are named directly.
  const laz = (file: string): Promise<Record<string, (...args: never[]) => unknown>> => import(new URL(`../../node_modules/las-laz-js/src/laz/${file}`, import.meta.url).href);
  const side = 60;
  const length = 30 + SURVEY_WIDTH;
  const raw = new Uint8Array(side * side * length);
  const v = new DataView(raw.buffer);
  for (let i = 0; i < side * side; i++) {
    const p = i * length;
    [48_500 + (i % side) * 50, 48_500 + Math.floor(i / side) * 50, 5_000 + (i % 7)].forEach((n, k) => v.setInt32(p + k * 4, n, true));
    raw[p + 14] = 0x11;
    raw[p + 16] = 2;
    raw.set(surveyExtra(i), p + 30);
  }
  const { lazVlrFor } = await laz('LazVlr.js');
  const { createChunkCompressor } = await laz('compressChunk.js');
  const { vlr } = (lazVlrFor as unknown as (f: number, l: number, c: number) => { vlr: unknown })(6, length, 50_000);
  const compress = (createChunkCompressor as unknown as (vlr: unknown, l: number) => (r: Uint8Array, start: number, count: number) => Uint8Array)(vlr, length);
  const chunk = compress(raw, 0, side * side);
  const { buffer } = buildSyntheticCopc({
    pointFormat: 6, pointRecordLength: length, scale: [0.01, 0.01, 0.01], offset: [500_000, 4_100_000, 0],
    center: [500_500, 4_100_500, 50], halfsize: 64, headerMin: [500_485, 4_100_485, 50], headerMax: [500_515, 4_100_515, 50.06],
    nodes: [{ key: [0, 0, 0, 0], pointCount: side * side, byteSize: chunk.length }],
    extraBytesVlr: descriptors(SURVEY_FIELDS), wkt: wktForEpsg(32613)!, globalEncoding: 0x10,
  });
  const out = new Uint8Array(buffer);
  // Every VLR precedes the points, so the one node starts at the offset to point data.
  out.set(chunk, new DataView(out.buffer).getUint32(96, true));
  return out;
}
