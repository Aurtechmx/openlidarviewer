/**
 * watershedOutsideGrid.test.ts: every map frame is cropped to the analysed
 * grid, so no map shows ground past the grid's edge and no key needs to name
 * it. The cover carries no map: the site map on the next page shows the same
 * ground. Cells inside the grid with no data stay white, as the key's No data
 * says.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFPage, type PDFImage, type PDFPageDrawImageOptions, type PDFPageDrawRectangleOptions } from 'pdf-lib';
import { buildWatershedReportPdf } from '../src/export/watershedReport/watershedReportPdf';
import { OUTSIDE_GRID_HATCH, OUTSIDE_GRID_TINT } from '../src/export/watershedReport/outsideGrid';
import { buildFlowDrainageSheetPdf, type FlowDrainageSheetOptions } from '../src/export/flowDrainageSheetPdf';
import { catchmentFrom, pulseFrom } from '../src/simulation/flowPulse/flowPulseRunner';
import { RAINFALL_DEFAULT } from '../src/simulation/flowPulse/rationalDischarge';
import { t } from '../src/simulation/flowPulse/watershed/watershedStrings';
import { buildValley } from './support/watershedValley';
import { encodeStoredPng } from './support/storedPng';

const FONT_DIR = join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts');
const loadFont = async (name: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(FONT_DIR, name)));
const v = buildValley();
const raster = { grid: v.result.grid, coverage: v.dtm.coverage, filled: v.result.filled };
const KEY = t('en', 'map.legend.outsideGrid');

const isOutside = (r: number, g: number, b: number): boolean =>
  (r === OUTSIDE_GRID_TINT[0] && g === OUTSIDE_GRID_TINT[1] && b === OUTSIDE_GRID_TINT[2]) ||
  (r === OUTSIDE_GRID_HATCH[0] && g === OUTSIDE_GRID_HATCH[1] && b === OUTSIDE_GRID_HATCH[2]);

/** Each map image the build encodes, with how many of its pixels are the outside tint and how many plain white. */
interface Encoded { w: number; h: number; outside: number; white: number }
interface Drawn { page: PDFPage; texts: string[]; tints: number; images: Array<{ x: number; w: number }> }

async function build(run: (encode: (rgba: Uint8Array, w: number, h: number) => Promise<Uint8Array>) => Promise<Uint8Array>): Promise<{ encoded: Encoded[]; pages: Drawn[] }> {
  const encoded: Encoded[] = [];
  const encode = async (rgba: Uint8Array, w: number, h: number): Promise<Uint8Array> => {
    let outside = 0, white = 0;
    for (let o = 0; o < rgba.length; o += 4) {
      if (isOutside(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!)) outside++;
      else if (rgba[o] === 255 && rgba[o + 1] === 255 && rgba[o + 2] === 255) white++;
    }
    encoded.push({ w, h, outside, white });
    return encodeStoredPng(rgba, w, h);
  };
  const pages: Drawn[] = [];
  const at = (p: PDFPage): Drawn => {
    let d = pages.find((q) => q.page === p);
    if (!d) { d = { page: p, texts: [], tints: 0, images: [] }; pages.push(d); }
    return d;
  };
  const text = PDFPage.prototype.drawText;
  vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, s: string, o?: object) { at(this).texts.push(s); return text.call(this, s, o as never); });
  const rect = PDFPage.prototype.drawRectangle;
  vi.spyOn(PDFPage.prototype, 'drawRectangle').mockImplementation(function (this: PDFPage, o?: PDFPageDrawRectangleOptions) {
    const c = o?.color as { red: number; green: number; blue: number } | undefined;
    if (c && Math.round(c.red * 255) === OUTSIDE_GRID_TINT[0] && Math.round(c.green * 255) === OUTSIDE_GRID_TINT[1] && Math.round(c.blue * 255) === OUTSIDE_GRID_TINT[2] && (o?.width ?? 0) > 30) at(this).tints++;
    return rect.call(this, o as never);
  });
  const image = PDFPage.prototype.drawImage;
  vi.spyOn(PDFPage.prototype, 'drawImage').mockImplementation(function (this: PDFPage, img: PDFImage, o?: PDFPageDrawImageOptions) {
    at(this).images.push({ x: o?.x ?? 0, w: o?.width ?? 0 });
    return image.call(this, img, o as never);
  });
  await run(encode);
  vi.restoreAllMocks();
  return { encoded, pages };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('the frame past the grid', () => {
  it('is a cool grey tint with a darker hatch, apart from white, the shading, the fills and the water', () => {
    for (const c of [OUTSIDE_GRID_TINT, OUTSIDE_GRID_HATCH]) {
      expect(c).not.toEqual([255, 255, 255]);
      // Cool: blue at least as strong as red, unlike the warm hillshade.
      expect(c[2]).toBeGreaterThanOrEqual(c[0]);
    }
    expect(OUTSIDE_GRID_TINT[0]).toBeGreaterThan(OUTSIDE_GRID_HATCH[0] + 40);
  });

  for (const size of ['letter', 'a4'] as const) for (const orientation of ['portrait', 'landscape'] as const) {
    it(`watershed study, ${size} ${orientation}: no map shows ground past the grid and the cover has no map`, async () => {
      const { encoded, pages } = await build((encodePng) => buildWatershedReportPdf(v.model, { size, orientation, encodePng, loadFont, raster }));
      expect(encoded.length).toBeGreaterThan(0);
      expect(encoded.filter((e) => e.outside > 0)).toEqual([]);
      expect(pages.filter((p) => p.texts.join(' ').includes(KEY))).toEqual([]);
      expect(pages[0]!.images).toEqual([]);
    }, 240_000);
  }

  const outlet = v.model.sections[0]!.outlet;
  const o: FlowDrainageSheetOptions = {
    basename: 'valley', title: 'Valley test site', dtm: v.dtm, verticalToMetres: 1, rainfall: RAINFALL_DEFAULT, verticalUnitLabel: 'm',
    path: { cells: pulseFrom(v.result, 70 * 120 + 50) },
    catchment: { mask: catchmentFrom(v.result, outlet), outletCell: outlet },
    generationDateIso: '2026-11-07T00:00:00.000Z',
    build: { version: '0.0.0', commit: 'abcdef0', dirty: false, builtAt: '2026-11-07T00:00:00Z', node: 'v0', channel: 'dev' },
  };
  for (const size of ['letter', 'a4'] as const) for (const orientation of ['portrait', 'landscape'] as const) {
    it(`drainage sheet, ${size} ${orientation}: the drainage map's frame is the grid, with no tint past it and no key for one`, async () => {
      const { encoded, pages } = await build((encodePng) => buildFlowDrainageSheetPdf(v.result, o, { loadFont, encodePng, size, orientation }));
      const map = pages.find((p) => p.texts.includes('Flow lines, outlets and your selection'))!;
      expect(map).toBeDefined();
      expect(map.tints).toBe(0);
      expect(encoded.filter((e) => e.outside > 0)).toEqual([]);
      // A legend line is set a word at a time.
      expect(pages.some((p) => p.texts.join(' ').includes(KEY))).toBe(false);
    }, 240_000);
  }
});
