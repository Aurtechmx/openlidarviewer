/**
 * terrainExportUpAxis.test.ts
 *
 * Terrain exports record the up axis the analysis used and what decided it:
 * metadata (the format specification or the CRS), the point layout, or the
 * glTF specification with the rotation to Z-up. The line is carried on the
 * analysed basis and printed by the shared provenance, so the DEM README, the
 * provenance lines (terrain report footer, DXF and SVG stamps), the contour
 * deliverable README and the map sheet all state it.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFPage } from 'pdf-lib';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { buildContourSheetPdf } from '../src/render/measure/mapSheetStyled';
import { settleTerrainGatherFrame } from '../src/terrain/gatherUpAxis';
import { analysedBasisOf, upAxisLine, withUpAxis, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { buildDemReadme, type DemReadmeOptions } from '../src/terrain/export/demPackage';
import { buildExportProvenance, provenanceLines } from '../src/terrain/export/exportProvenance';
import { buildContourPackageManifest } from '../src/terrain/contourStudio/contourPackageManifest';
import { mapSheetFacts, type MapSheetInput } from '../src/render/measure/mapSheetPdf';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { SourceFormat } from '../src/io/sniffFormat';
import type { CrsInfo } from '../src/io/crs';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A gently sloping Z-up terrain patch. */
function terrain(): Float32Array {
  const r = rng(11);
  const out: number[] = [];
  for (let i = 0; i < 6000; i++) {
    const x = r() * 60;
    const y = r() * 60;
    out.push(x, y, 0.05 * x + 0.5 * Math.sin(y / 9) + r() * 0.05);
  }
  return Float32Array.from(out);
}

/**
 * A model the shape detector reads as Y-up: a flat, filled surface lying in
 * X-Z (40 m by 30 m, 0.3 m of relief in Y), as a Y-up mesh stores its ground.
 */
function yUpTerrain(): Float32Array {
  const r = rng(7);
  const out: number[] = [];
  for (let i = 0; i < 6000; i++) out.push(r() * 40, r() * 0.3, r() * 30);
  return Float32Array.from(out);
}

const UTM13N: CrsInfo = {
  source: 'wkt',
  wkt: 'PROJCS["WGS 84 / UTM zone 13N",AUTHORITY["EPSG","32613"]]',
  name: 'WGS 84 / UTM zone 13N',
  epsg: 32613,
  linearUnit: 'metre',
  linearUnitToMetres: 1,
  isGeographic: false,
} as CrsInfo;

const Z = new Float32Array([10, 20, 30, 40]);
const COV = new Uint8Array([2, 2, 1, 0]);

function result(): AnalyseContoursResult {
  return {
    dtm: {
      z: Z, coverage: COV, cols: 2, rows: 2, cellSizeM: 1,
      originH1: 0, originH2: 0, crs: 'EPSG:32613', verticalDatum: 'EPSG:5703',
      coverageMode: 'full', meanConfidence: 82,
    },
    intervalM: 1,
    model: { intervalM: 1, bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, lines: [] },
    accuracyStandards: {
      rmseZM: 0.14, nvaM: 0.27, vvaM: 0.3, pointDensityPerM2: 4.2,
      densityReferenceFloorsMet: ['QL2'], densityReferenceNote: 'ref',
    },
    quality: {
      readiness: 'ready', exportReadiness: 'available',
      crsKnown: true, datumKnown: true, coverageMode: 'full', reasons: [], exportReasons: [],
    },
    qualityScore: { score: 85 },
    cellMetrics: { meanDensity: 4.2, boundaryMeasuredRatio: 0.02 },
    cellStatusTally: { measured: 90, interpolated: 5, lowConfidence: 0, edgeRisk: 0, empty: 5, total: 100 },
    generationParams: { interpolation: 'geodesic', contourStyle: 'smooth', smoothing: true, despike: true, aggregation: 'median' },
    warnings: [],
  } as unknown as AnalyseContoursResult;
}

const README_OPTS: Omit<DemReadmeOptions, 'result'> = {
  basename: 'site',
  isGeographic: false,
  boundsMinX: 600000, boundsMinY: 4000000, boundsMaxX: 600002, boundsMaxY: 4000002,
  generationDateIso: '2026-06-05T00:00:00.000Z',
  softwareName: 'OpenLiDARViewer',
  softwareVersion: '9.9.9',
  metricVersion: 'v0.4.1',
};

/** Settle a gather the way the viewer does, then record its frame on the run's basis. */
function basisFor(format: SourceFormat, crs: CrsInfo | null, points: Float32Array, mesh: { detected?: 'y' | 'z'; chosen?: 'y' | 'z' } = {}): AnalysedBasis {
  const frame = settleTerrainGatherFrame([{ format, crs, ...mesh }], false, points);
  if (!frame || !frame.ok) throw new Error('gather declined');
  return withUpAxis(analysedBasisOf({ coverage: 'full', pointCount: 6000 }, 6000, 6000), frame.up, frame.basis);
}

const CASES: ReadonlyArray<readonly [string, () => AnalysedBasis, string]> = [
  ['a Z-up LAS with CRS metadata', () => basisFor('las', UTM13N, terrain()), 'Z (from metadata: format specification)'],
  ['a PLY under a CRS', () => basisFor('ply', UTM13N, terrain()), 'Z (from metadata: coordinate system)'],
  ['a Y-up PLY with no CRS', () => basisFor('ply', null, yUpTerrain(), { detected: 'y' }), 'Y, rotated to Z for analysis (detected from point layout)'],
  ['a PLY turned by the user', () => basisFor('ply', null, yUpTerrain(), { chosen: 'y' }), 'Y, rotated to Z for analysis (chosen by the user)'],
  ['a PLY whose points show no axis', () => basisFor('ply', null, yUpTerrain()), 'Y, rotated to Z for analysis (rule for the format; the points do not show it)'],
  ['a glTF with no CRS', () => basisFor('gltf', null, terrain()), 'Y, rotated to Z for analysis (from metadata: glTF specification)'],
];

describe('terrain exports record the up axis', () => {
  for (const [name, basis, line] of CASES) {
    it(`${name}: the DEM README and the provenance lines state "${line}"`, () => {
      const b = basis();
      expect(upAxisLine(b)).toBe(line);
      const readme = buildDemReadme({ result: result(), ...README_OPTS, analysedBasis: b });
      expect(readme).toMatch(new RegExp(`Up axis\\s+${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      const p = buildExportProvenance(result(), { verticalUnitToMetres: 1, analysedBasis: b });
      expect(provenanceLines(p).some((l) => /^Up axis\s/.test(l) && l.endsWith(line))).toBe(true);
    });
  }

  it('the contour deliverable README states it under Analysis', () => {
    const b = basisFor('ply', null, yUpTerrain(), { detected: 'y' });
    const m = buildContourPackageManifest({
      projectName: 'site',
      decision: { status: 'validated' } as never,
      available: {
        pdf: false, analyticalGeojson: true, cartographicGeojson: false, nativeGeojson: false, cartographicDxf: false,
        dtm: false, hillshade: false, support: false, uncertainty: false, validationJson: false, provenanceJson: false, studioJson: false,
      },
      analysis: { basis: 'x', readiness: 'Ready', readinessReason: '', interval: '1 m', upAxis: upAxisLine(b) ?? undefined },
      provenance: { crs: 'EPSG:32613', verticalDatum: 'EPSG:5703', horizontalUnit: 'm', verticalUnit: 'm', software: 'OpenLiDARViewer', softwareVersion: '9.9.9' },
      citation: 'c',
    });
    expect(m.readme).toContain('  Up axis: Y, rotated to Z for analysis (detected from point layout)');
  });

  it('the map sheet facts carry it', () => {
    const b = basisFor('gltf', null, terrain());
    const p = buildExportProvenance(result(), { verticalUnitToMetres: 1, analysedBasis: b });
    const facts = mapSheetFacts({ model: result().model, provenance: p } as never, 0);
    expect(facts.upAxis).toBe('Y, rotated to Z for analysis (from metadata: glTF specification)');
  });

  it('a basis with no recorded frame prints no up-axis line', () => {
    const b = analysedBasisOf({ coverage: 'full', pointCount: 6000 }, 6000, 6000);
    expect(upAxisLine(b)).toBeNull();
    const p = buildExportProvenance(result(), { verticalUnitToMetres: 1, analysedBasis: b });
    expect(provenanceLines(p).some((l) => l.startsWith('Up axis'))).toBe(false);
  });
});

describe('the map sheet draws the up axis', () => {
  const FONT_DIR = join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts');
  const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(FONT_DIR, n)));

  async function drawnTexts(style: 'classic' | 'light', locale?: { lang: 'es'; numberStyle: 'comma' | 'point' }): Promise<string[]> {
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 40; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 100 + 0.4 * x + 2 * Math.sin(y / 5) });
    const r = analyseContours(pts, { cellSizeM: 1, crs: 'EPSG:32612', verticalDatum: 'EPSG:5703' } as never);
    const provenance = buildExportProvenance(r, { verticalUnitToMetres: 1, analysedBasis: basisFor('ply', null, yUpTerrain(), { detected: 'y' }) });
    const out: string[] = [];
    const orig = PDFPage.prototype.drawText;
    const spy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, text: string, o?: unknown) {
      out.push(text);
      return orig.call(this, text, o as never);
    });
    try {
      await buildContourSheetPdf({
        model: r.model, labels: r.labels, worldOrigin: { x: 412000, y: 4501000, z: 0 }, provenance,
        crs: 'WGS 84 / UTM zone 12N', verticalDatum: 'NAVD88', linearUnit: 'metre',
        readiness: 'previewOnly', title: 'Site', generatedAt: new Date('2026-11-20T12:00:00Z'), sheet: 'letter', orientation: 'landscape', style, ...(locale ? { locale } : {}),
      } as MapSheetInput, { loadFont });
    } finally {
      spy.mockRestore();
    }
    return out;
  }

  it('on the Classic sheet, as a title-block row', async () => {
    const t = await drawnTexts('classic');
    expect(t).toContain('Up axis');
    expect(t).toContain('Y, rotated to Z for analysis (detected from point layout)');
  }, 120_000);

  it('on the Light sheet, under the analysed basis', async () => {
    const t = (await drawnTexts('light')).join(' ');
    expect(t).toMatch(/Up axis: Y, rotated to Z for/);
  }, 120_000);

  it('on a Spanish Light sheet, with the label and the axis value translated', async () => {
    const t = (await drawnTexts('light', { lang: 'es', numberStyle: 'point' })).join(' ');
    expect(t).toMatch(/Eje vertical: Y, girado a Z para/);
    expect(t).not.toMatch(/Up axis:/);
  }, 120_000);
});
