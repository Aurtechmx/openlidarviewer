/**
 * localFrameCrsFiles.test.ts: with no world origin the scan read is not placed,
 * so the contour PNG, the contour map sheet (Classic and styled, in every
 * language) and the terrain report state the horizontal CRS as the source CRS,
 * not placed (local frame), as the DEM README does. A placed export keeps the
 * plain CRS.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { PDFPage } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import type { ContourExportPermit } from '../src/export/contourExportPermit';
import { notPlacedProvenance, provenanceLines, type ExportProvenance } from '../src/terrain/export/exportProvenance';
import { mapSheetFacts, type MapSheetInput } from '../src/render/measure/mapSheetPdf';
import { buildTerrainReportContent, type TerrainReportContentOptions } from '../src/terrain/export/terrainReportContent';
import { localizeTerrainReport } from '../src/terrain/export/localizeTerrainReport';
import { reportWords } from '../src/terrain/export/reportWords';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { EXPORT_LANGUAGES } from '../src/i18n/languages';
import type { ExportLocale } from '../src/i18n/exportLocale';
import { MAP_STATES, mapInput } from './helpers/mapSheetStates';
import { REPORT_OPTS, terrainState } from './helpers/terrainReportStates';

const hoisted = vi.hoisted(() => ({
  pngProvenance: [] as unknown[],
  sheetInputs: [] as unknown[],
  reportOpts: [] as unknown[],
}));

vi.mock('../src/io/download', () => ({
  triggerDownload: () => {},
  downloadBytes: () => {},
}));
vi.mock('../src/export/sheetKit/svgRaster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/export/sheetKit/svgRaster')>()),
  // Drawing needs a browser; the provenance it stamps is what is checked.
  contourMapPng: async (_svg: unknown, provenance: unknown) => {
    hoisted.pngProvenance.push(provenance);
    return { blob: new Blob([]), filename: 'x.png' };
  },
}));
vi.mock('../src/render/measure/mapSheetStyled', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/render/measure/mapSheetStyled')>();
  return {
    ...real,
    buildContourSheetPdf: (input: unknown, opts?: unknown) => {
      hoisted.sheetInputs.push(input);
      return real.buildContourSheetPdf(input as never, opts as never);
    },
  };
});
vi.mock('../src/render/measure/terrainReportPdf', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/render/measure/terrainReportPdf')>()),
  buildTerrainReportPdf: async (_r: unknown, opts: unknown) => {
    hoisted.reportOpts.push(opts);
    return new Uint8Array();
  },
}));

import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import { buildMapSheet } from '../src/ui/mapSheetBuild';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });
beforeEach(() => {
  hoisted.pngProvenance.length = 0;
  hoisted.sheetInputs.length = 0;
  hoisted.reportOpts.length = 0;
});

const NOT_PLACED = /^source CRS (.+), not placed \(local frame\)$/;
const horizontalLine = (p: ExportProvenance): string =>
  provenanceLines(p).find((l) => l.startsWith('Horizontal CRS'))!.replace(/^Horizontal CRS\s+/, '');
const grantedPermit = { ok: true, decision: {} } as unknown as ContourExportPermit;
const FOREIGN: ExportLocale[] = EXPORT_LANGUAGES.map((l) => l.id).filter((l) => l !== 'en')
  .flatMap((lang) => (['point', 'comma'] as const).map((numberStyle) => ({ lang, numberStyle }) as ExportLocale));

function hill(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x++) for (let y = 0; y <= 30; y++) {
    const dx = x - 15, dy = y - 15;
    pts.push({ x, y, z: 6 * Math.exp(-(dx * dx + dy * dy) / 200) });
  }
  return pts;
}
const hillResult = () => analyseContours(hill(), { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703' });

interface PanelInternals {
  _exportContourFormat(fmt: string, btn?: unknown, extra?: unknown): Promise<void>;
  _exportTerrainReport(btn: unknown): Promise<void>;
}
async function panel(worldOrigin: { x: number; y: number; z?: number } | null): Promise<PanelInternals> {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const p = new AnalysePanel({
    getActiveScanId: () => 'scan-a',
    getExportBasename: () => 'scan-a',
    getMapContext: () => ({ worldOrigin, linearUnit: 'metre' as const }),
  });
  p.update(hillResult());
  return p as unknown as PanelInternals;
}

describe('the contour PNG', () => {
  it('in the local frame stamps the CRS as the source, not placed', async () => {
    await (await panel(null))._exportContourFormat('png', undefined, { permit: grantedPermit });
    expect(hoisted.pngProvenance).toHaveLength(1);
    const p = hoisted.pngProvenance[0] as ExportProvenance;
    expect(p.notPlaced).toBe(true);
    expect(horizontalLine(p)).toBe('source CRS EPSG:32610, not placed (local frame)');
  });

  it('placed keeps the plain CRS', async () => {
    await (await panel({ x: 500000, y: 4100000, z: 10 }))._exportContourFormat('png', undefined, { permit: grantedPermit });
    const p = hoisted.pngProvenance[0] as ExportProvenance;
    expect(p.notPlaced).toBeUndefined();
    expect(horizontalLine(p)).toBe('EPSG:32610');
  });
});

describe('the contour map sheet', () => {
  const placed = (MAP_STATES.provenance!.provenance)!;
  const local = notPlacedProvenance(placed);

  it('prints the CRS as the source, not placed, in the local frame and plain when placed', () => {
    expect(mapSheetFacts(mapInput({ provenance: local, worldOrigin: null }), 0).crs).toBe('source CRS EPSG:32612, not placed (local frame)');
    expect(mapSheetFacts(mapInput({ provenance: placed }), 0).crs).toBe('EPSG:32612');
  });

  it('is built from a provenance that carries the flag exactly when there is no world origin', async () => {
    const env = {
      mapContext: () => ({ linearUnit: 'metre' as const }),
      basename: () => 'scan-a',
      analysedBasis: null,
      groundIsDerived: true,
      digests: async () => ({ sourceSha256: null, sourceSha256Note: null }) as never,
      refusal: () => null,
    };
    const choices = (worldOrigin: { x: number; y: number } | null) => ({
      title: '', preparedBy: '', notes: '', sheet: 'letter' as const, orientation: 'portrait' as const, style: 'classic' as const,
      filename: 'sheet', worldOrigin, generatedAt: new Date('2026-12-01T00:00:00Z'),
      annotations: null, measurements: null, permit: grantedPermit, purpose: null,
    });
    const result = hillResult();
    expect((await buildMapSheet(env, result, choices(null))).ok).toBe(true);
    expect((await buildMapSheet(env, result, choices({ x: 500000, y: 4100000 }))).ok).toBe(true);
    const [localIn, placedIn] = hoisted.sheetInputs as MapSheetInput[];
    expect(localIn!.provenance!.notPlaced).toBe(true);
    expect(mapSheetFacts(localIn!, 0).crs).toBe('source CRS EPSG:32610, not placed (local frame)');
    expect(placedIn!.provenance!.notPlaced).toBeUndefined();
    expect(mapSheetFacts(placedIn!, 0).crs).toBe('EPSG:32610');
  }, 60_000);

  it('the styled sheet keeps the fact in every language', async () => {
    const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));
    const { buildContourSheetPdf } = await import('../src/render/measure/mapSheetStyled');
    const squash = (s: string): string => s.replace(/\s+/g, '');
    for (const locale of FOREIGN.filter((l) => l.numberStyle === 'point')) {
      const texts: string[] = [];
      const original = PDFPage.prototype.drawText;
      const spy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: Parameters<PDFPage['drawText']>[1]) {
        texts.push(t);
        return original.call(this, t, o);
      });
      const missed: string[] = [];
      try {
        await buildContourSheetPdf(mapInput({ provenance: local, worldOrigin: null, style: 'light', locale }), { loadFont });
      } finally {
        spy.mockRestore();
      }
      const words = mapSheetWords(locale, (m) => missed.push(m));
      const said = words.translate('source CRS EPSG:32612, not placed (local frame)');
      expect(missed, locale.lang).toEqual([]);
      expect(said).not.toContain('not placed');
      expect(said).toContain('EPSG:32612');
      expect(squash(texts.join('')), locale.lang).toContain(squash(said));
    }
  }, 120_000);
});

describe('the terrain report', () => {
  const opts = (o: Partial<TerrainReportContentOptions> = {}): TerrainReportContentOptions => ({ ...REPORT_OPTS, ...o });
  const row = (c: ReturnType<typeof buildTerrainReportContent>, label: string): string =>
    c.sections.flatMap((s) => s.rows).find((r) => r.label === label)!.value;
  const line = (lines: readonly string[], key: string): string => lines.find((l) => l.startsWith(key))!.replace(new RegExp(`^${key}\\s+`), '');

  it('in the local frame names the CRS as the source, not placed, in its row and its provenance', () => {
    const c = buildTerrainReportContent(terrainState(), opts({ notPlaced: true }));
    expect(row(c, 'Horizontal CRS')).toBe('source CRS EPSG:32610, not placed (local frame)');
    expect(line(c.provenanceLines, 'Horizontal CRS')).toBe('source CRS EPSG:32610, not placed (local frame)');
    expect(line(c.provenanceLines, 'CRS origin')).toMatch(NOT_PLACED);
  });

  it('placed keeps the plain CRS', () => {
    const c = buildTerrainReportContent(terrainState(), opts());
    expect(row(c, 'Horizontal CRS')).toBe('EPSG:32610');
    expect(c.provenanceLines.join('\n')).not.toContain('not placed');
  });

  it('keeps the fact in every language and number style', () => {
    const c = buildTerrainReportContent(terrainState(), opts({ notPlaced: true }));
    for (const locale of FOREIGN) {
      const { content: t, missed } = localizeTerrainReport(c, locale);
      expect(missed, `${locale.lang} ${locale.numberStyle}`).toBeNull();
      const w = reportWords(locale);
      const said = w.say('X_crsNotPlaced', { u_c: 'EPSG:32610' });
      expect(said).not.toContain('not placed');
      expect(t.sections.flatMap((s) => s.rows).some((r) => r.value === said), locale.lang).toBe(true);
      expect(t.provenanceLines.some((l) => l.endsWith(said)), locale.lang).toBe(true);
      // The CRS origin row is rebuilt in the language and wrapped the same way.
      const origin = t.provenanceLines.find((l) => l.startsWith(w.say('kCrsOrigin')))!;
      const head = w.say('X_crsNotPlaced', { u_c: '\u0000' }).split('\u0000')[0]!;
      expect(origin, locale.lang).toContain(head);
    }
  });

  it('a placed report in another language has no not-placed wording', () => {
    const c = buildTerrainReportContent(terrainState(), opts());
    const w = reportWords({ lang: 'es', numberStyle: 'point' });
    const head = w.say('X_crsNotPlaced', { u_c: '\u0000' }).split('\u0000')[0]!;
    const t = localizeTerrainReport(c, { lang: 'es', numberStyle: 'point' }).content;
    expect(t.provenanceLines.join('\n')).not.toContain(head);
  });

  it('is asked for the not-placed wording exactly when there is no world origin', async () => {
    await (await panel(null))._exportTerrainReport(new FakeEl('button'));
    await (await panel({ x: 500000, y: 4100000, z: 10 }))._exportTerrainReport(new FakeEl('button'));
    expect((hoisted.reportOpts as TerrainReportContentOptions[]).map((o) => o.notPlaced)).toEqual([true, false]);
  });
});
