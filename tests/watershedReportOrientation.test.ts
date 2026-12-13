/**
 * watershedReportOrientation.test.ts: the watershed study and the drainage
 * sheet built on it print in portrait, as before, or in landscape, with every
 * line of text inside the page margins and none drawn over another.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWatershedReportPdf } from '../src/export/watershedReport/watershedReportPdf';
import { buildFlowDrainageSheetPdf, type FlowDrainageSheetOptions } from '../src/export/flowDrainageSheetPdf';
import { catchmentFrom, pulseFrom } from '../src/simulation/flowPulse/flowPulseRunner';
import { RAINFALL_DEFAULT } from '../src/simulation/flowPulse/rationalDischarge';
import { buildValley } from './support/watershedValley';
import { encodeStoredPng } from './support/storedPng';
import { drawnBoxes, outsideMargins, overlappingText, pageSizes, type DrawnBox } from './helpers/pdfDrawnBoxes';

const FONT_DIR = join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts');
const loadFont = async (name: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(FONT_DIR, name)));
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex').slice(0, 16);

const v = buildValley();
const raster = { grid: v.result.grid, coverage: v.dtm.coverage, filled: v.result.filled };
/** The spine runs down the left edge; text in it is the page's own furniture. */
const inSpine = (b: DrawnBox): boolean => b.x < 34;
/** Map labels sit on the map and may touch each other; they are not body text. */
const MARGINS = { left: 0, right: 30, bottom: 12 };

describe('watershed report orientation', () => {
  it('prints portrait by default', async () => {
    const bytes = await buildWatershedReportPdf(v.model, { size: 'letter', encodePng: encodeStoredPng, loadFont, raster });
    expect(new Set((await pageSizes(bytes)).map(String))).toEqual(new Set(['612,792']));
    expect(sha(bytes)).toBe(PORTRAIT_LETTER);
  }, 240_000);

  for (const size of ['letter', 'a4'] as const) {
    it(`lays out on ${size} landscape with nothing outside the margins and no text over other text`, async () => {
      const { boxes, result } = await drawnBoxes(() => buildWatershedReportPdf(v.model, { size, orientation: 'landscape', encodePng: encodeStoredPng, loadFont, raster }));
      const want = size === 'a4' ? '841.89,595.28' : '792,612';
      expect(new Set((await pageSizes(result)).map(String))).toEqual(new Set([want]));
      expect(outsideMargins(boxes.filter((b) => !inSpine(b)), MARGINS)).toEqual([]);
      expect(overlappingText(boxes.filter((b) => !inSpine(b)))).toEqual([]);
    }, 240_000);
  }
});

describe('drainage sheet orientation', () => {
  const outlet = v.model.sections[0]!.outlet;
  const o: FlowDrainageSheetOptions = {
    basename: 'valley', title: 'Valley test site', dtm: v.dtm, verticalToMetres: 1, rainfall: RAINFALL_DEFAULT, verticalUnitLabel: 'm',
    path: { cells: pulseFrom(v.result, 70 * 120 + 50) },
    catchment: { mask: catchmentFrom(v.result, outlet), outletCell: outlet },
    generationDateIso: '2026-11-07T00:00:00.000Z',
    build: { version: '0.0.0', commit: 'abcdef0', dirty: false, builtAt: '2026-11-07T00:00:00Z', node: 'v0', channel: 'dev' },
  };
  it('prints letter landscape with its map, tables and traced path inside the margins', async () => {
    const { boxes, result } = await drawnBoxes(() => buildFlowDrainageSheetPdf(v.result, o, { loadFont, encodePng: encodeStoredPng, orientation: 'landscape' }));
    expect(new Set((await pageSizes(result)).map(String))).toEqual(new Set(['792,612']));
    expect(outsideMargins(boxes.filter((b) => !inSpine(b)), MARGINS)).toEqual([]);
    expect(overlappingText(boxes.filter((b) => !inSpine(b)))).toEqual([]);
  }, 240_000);
});

/** Taken when the quality page first named the basis of the ground density and Sinks counted the raw terrain. */
const PORTRAIT_LETTER = 'e2fea348bf596d41';
