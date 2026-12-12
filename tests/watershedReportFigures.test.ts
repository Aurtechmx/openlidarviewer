/**
 * watershedReportFigures.test.ts: the watershed study's and the drainage
 * sheet's maps. The cover carries no map and keeps every line inside its
 * margins; every map page frame is cropped to the grid, sits inside the text
 * column, prints a two-figure scale and keeps its coordinate labels inside
 * the frame, at least two on each labelled edge.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWatershedReportPdf } from '../src/export/watershedReport/watershedReportPdf';
import { buildFlowDrainageSheetPdf, type FlowDrainageSheetOptions } from '../src/export/flowDrainageSheetPdf';
import { catchmentFrom, pulseFrom } from '../src/simulation/flowPulse/flowPulseRunner';
import { RAINFALL_DEFAULT } from '../src/simulation/flowPulse/rationalDischarge';
import { buildValley } from './support/watershedValley';
import { encodeStoredPng } from './support/storedPng';
import { drawnBoxes, outsideMargins, type DrawnBox, type DrawnRect } from './helpers/pdfDrawnBoxes';

const FONT_DIR = join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts');
const loadFont = async (name: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(FONT_DIR, name)));
const v = buildValley();
const raster = { grid: v.result.grid, coverage: v.dtm.coverage, filled: v.result.filled };

/** Map page frames: the heavier bordered rectangle round each map. */
const mapFrames = (rects: readonly DrawnRect[]): DrawnRect[] => rects.filter((r) => r.border === 0.8 && r.w > 100);
/** Significant figures of a printed denominator. */
const sigFigs = (s: string): number => s.replace(/\D/g, '').replace(/0+$/, '').length;

function checkMaps(boxes: readonly DrawnBox[], rects: readonly DrawnRect[]): void {
  const frames = mapFrames(rects);
  expect(frames.length).toBeGreaterThan(0);
  for (const f of frames) {
    // The text column starts 60 pt in, past the spine, and ends at the right margin.
    const W = f.page.getWidth();
    expect(f.x).toBeGreaterThanOrEqual(60 - 0.5);
    expect(f.x + f.w).toBeLessThanOrEqual(W - 30 + 0.5);
    // Nothing small sits in a 14 pt ring just outside the frame: the coordinate labels are inside it.
    const ring = boxes.filter((b) => b.page === f.page && !b.rotated && b.size <= 9.2 && b.text.trim() !== '').filter((b) => {
      const top = b.y + b.size * 0.7;
      const nearX = b.right > f.x - 14 && b.x < f.x + f.w + 14;
      const nearY = top > f.y - 14 && b.y < f.y + f.h + 14;
      const inside = b.x >= f.x - 0.5 && b.right <= f.x + f.w + 0.5 && b.y >= f.y - 0.5 && top <= f.y + f.h + 0.5;
      return nearX && nearY && !inside;
    });
    expect(ring.map((b) => `${b.text} at ${b.x.toFixed(1)},${b.y.toFixed(1)}`)).toEqual([]);
    // Each edge keeps at least two labelled ticks: the step widens until its labels fit.
    const inside = boxes.filter((b) => b.page === f.page && b.size <= 9.2 && /^-?[\d,.]+$/.test(b.text.trim()));
    expect(inside.filter((b) => b.y < f.y + 12 && b.x > f.x + 4).length).toBeGreaterThanOrEqual(2);
    expect(inside.filter((b) => b.x < f.x + 12 && b.y > f.y + 4).length).toBeGreaterThanOrEqual(2);
  }
  const ratios = boxes.map((b) => /^Scale 1:\s?([\d.,   ]+\d)/.exec(b.text)?.[1]).filter((s): s is string => s != null);
  expect(ratios.length).toBe(frames.length);
  for (const r of ratios) expect(sigFigs(r)).toBeLessThanOrEqual(2);
}

describe('watershed report figures', () => {
  for (const size of ['letter', 'a4'] as const) for (const orientation of ['portrait', 'landscape'] as const) {
    it(`keeps its maps in the text column on ${size} ${orientation}`, async () => {
      const { boxes, rects, result } = await drawnBoxes(() => buildWatershedReportPdf(v.model, { size, orientation, encodePng: encodeStoredPng, loadFont, raster }));
      expect(result.length).toBeGreaterThan(0);
      const cover = rects[0]!.page;
      // The cover has no map frame, and every line on it keeps the margins, a long build stamp included.
      expect(mapFrames(rects).filter((r) => r.page === cover)).toEqual([]);
      expect(outsideMargins(boxes.filter((b) => b.page === cover), { left: 56, right: 56, bottom: 12 })).toEqual([]);
      checkMaps(boxes, rects);
    }, 240_000);
  }
});

describe('drainage sheet figures', () => {
  const outlet = v.model.sections[0]!.outlet;
  const o: FlowDrainageSheetOptions = {
    basename: 'valley', title: 'Valley test site', dtm: v.dtm, verticalToMetres: 1, rainfall: RAINFALL_DEFAULT, verticalUnitLabel: 'm',
    path: { cells: pulseFrom(v.result, 70 * 120 + 50) },
    catchment: { mask: catchmentFrom(v.result, outlet), outletCell: outlet },
    generationDateIso: '2026-11-07T00:00:00.000Z',
    build: { version: '0.0.0', commit: 'abcdef0', dirty: false, builtAt: '2026-11-07T00:00:00Z', node: 'v0', channel: 'dev' },
  };
  for (const orientation of ['portrait', 'landscape'] as const) {
    it(`keeps its maps in the text column in ${orientation}`, async () => {
      const { boxes, rects } = await drawnBoxes(() => buildFlowDrainageSheetPdf(v.result, o, { loadFont, encodePng: encodeStoredPng, orientation }));
      const cover = rects[0]!.page;
      // The cover has no map frame, and every line on it keeps the margins, a long build stamp included.
      expect(mapFrames(rects).filter((r) => r.page === cover)).toEqual([]);
      expect(outsideMargins(boxes.filter((b) => b.page === cover), { left: 56, right: 56, bottom: 12 })).toEqual([]);
      checkMaps(boxes, rects);
    }, 240_000);
  }
});
