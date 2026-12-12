/**
 * A truncated file read in full is not a sample, and a drawn-area run is not
 * the full cloud. The Integrity row, the density reference and the accuracy
 * note name the basis the run actually had.
 */
import { describe, it, expect } from 'vitest';
import { type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { buildExportProvenance, provenanceLines } from '../src/terrain/export/exportProvenance';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { mapSheetFacts } from '../src/render/measure/mapSheetPdf';
import { reportWords } from '../src/terrain/export/reportWords';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { buildScanFitness, type FitnessInputs } from '../src/terrain/quality/scanFitness';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

function result(): AnalyseContoursResult {
  return {
    dtm: { crs: 'EPSG:6346', verticalDatum: 'EPSG:5703', coverageMode: 'full', meanConfidence: 82 },
    intervalM: 1,
    model: { crs: 'EPSG:6346', verticalDatum: 'EPSG:5703', intervalM: 1, contourStyle: 'smooth', coverageMode: 'full', features: [] },
    accuracyStandards: { rmseZM: 0.14, nvaM: 0.27, vvaM: 0.3, pointDensityPerM2: 7.1, densityReferenceFloorsMet: ['QL2'], densityReferenceNote: 'ref' },
    quality: { readiness: 'ready', exportReadiness: 'available', crsKnown: true, datumKnown: true, coverageMode: 'full', reasons: [], exportReasons: [] },
    qualityScore: { score: 85 },
    cellMetrics: { meanDensity: 7.1, boundaryMeasuredRatio: 0.02 },
    cellStatusTally: { measured: 90, interpolated: 5, lowConfidence: 0, edgeRisk: 0, empty: 5, total: 100 },
    generationParams: { interpolation: 'geodesic', contourStyle: 'smooth', smoothing: true, despike: true, aggregation: 'median' },
    warnings: [],
  } as unknown as AnalyseContoursResult;
}
const OPTS = { basename: 'site', generatedAt: '2026-06-05T00:00:00.000Z', softwareVersion: '9.9.9', metricVersion: 'v0.4.1', verticalUnitToMetres: 1 } as const;

// Header 180,000 records, body 120,000.
const TRUNC_ALL: AnalysedBasis = { analysedPointCount: 120_000, declaredPointCount: 180_000, coverage: 'partial', loadStride: null, readPointCount: 120_000 };
const TRUNC_SAMPLE: AnalysedBasis = { ...TRUNC_ALL, analysedPointCount: 60_000, residentPointCount: 120_000 };
const SAMPLE: AnalysedBasis = { analysedPointCount: 60_000, declaredPointCount: 180_000, coverage: 'sampled', loadStride: 3 };
const FULL: AnalysedBasis = { analysedPointCount: 180_000, declaredPointCount: 180_000, coverage: 'full', loadStride: null };

const DENSITY = {
  all: 'not stated on a truncated file',
  sample: 'not stated on a sample of a truncated file',
};
const NOTE = {
  all: 'Figures are from the points read of a truncated file',
  sample: 'Figures are from a sample of the points read of a truncated file',
};

const sheet = (b: AnalysedBasis) => {
  const prov = buildExportProvenance(result(), { ...OPTS, analysedBasis: b });
  const facts = mapSheetFacts({ model: result().model, labels: [], provenance: prov } as never, 1000);
  return { prov, density: facts.accuracyRows.find(([label]) => label === 'Ground-return density ref')![1], note: facts.accuracySampleNote, heading: facts.accuracyHeading };
};
const reportDensity = (b: AnalysedBasis) =>
  buildTerrainReportContent(result(), { ...OPTS, analysedBasis: b } as never).sections.flatMap((s) => s.rows).find((r) => r.label === 'USGS density reference')!.value;

describe('density reference and accuracy note on a truncated file', () => {
  it('name the truncated file when every point read was analysed', () => {
    const s = sheet(TRUNC_ALL);
    expect(s.prov.accuracy?.usgsDensityReferenceFloor).toBe('none');
    expect(s.density).toBe(DENSITY.all);
    expect(s.note).toBe(NOTE.all);
    expect(s.heading).toBe('Hold-out check (preview)');
    const text = provenanceLines(s.prov).join('\n');
    expect(text).toContain(DENSITY.all);
    expect(text).not.toContain('not stated on a sample');
    expect(reportDensity(TRUNC_ALL)).toBe(DENSITY.all);
  });

  it('keep sample wording that names the truncated file when a sample of the points read was analysed', () => {
    const s = sheet(TRUNC_SAMPLE);
    expect(s.density).toBe(DENSITY.sample);
    expect(s.note).toBe(NOTE.sample);
    expect(provenanceLines(s.prov).join('\n')).toContain(DENSITY.sample);
    expect(reportDensity(TRUNC_SAMPLE)).toBe(DENSITY.sample);
  });

  it('keep the plain sample wording on a sample of a complete file', () => {
    const s = sheet(SAMPLE);
    expect(s.density).toBe('not stated on a sample');
    expect(s.note).toBe('Figures are from a sample of the points');
    expect(reportDensity(SAMPLE)).toBe('not stated on a sample');
  });

  it('keep the density floor on a full read', () => {
    const s = sheet(FULL);
    expect(s.density).toBe('>= USGS QL2');
    expect(s.note).toBeNull();
  });

  it('are in every export language', () => {
    for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
      const r = reportWords({ lang, numberStyle: 'point' });
      const m = mapSheetWords({ lang, numberStyle: 'point' });
      for (const text of [DENSITY.all, DENSITY.sample]) {
        expect(r.translate(text), `${lang} report: ${text}`).toBeTruthy();
        expect(m.translate(text), `${lang} sheet: ${text}`).toBeTruthy();
      }
      for (const text of [NOTE.all, NOTE.sample]) expect(m.translate(text), `${lang} sheet: ${text}`).toBeTruthy();
    }
  });
});

const fitness = (over: Partial<FitnessInputs>) => buildScanFitness({
  status: 'Good', score: 80, crsKnown: true, datumKnown: true, measuredFraction: 0.95,
  groundDensityPerM2: 5, medianGroundDensityPerM2: 5, verticalRmse: 0.1, notSurveyGrade: true,
  unclassifiedFraction: 0.01, hasGroundClass: true, coverageMode: 'full', ...over,
} as FitnessInputs).dimensions.find((d) => d.key === 'integrity')!.summary;

describe('the Integrity row', () => {
  it('names the drawn area and the points read from the source', () => {
    const s = fitness({ gradedBasis: { sampled: false, gradedPointCount: null, areaPointsRead: 225_994 } });
    expect(s).toBe('Graded on the drawn area only (225,994 points read from the source).');
  });

  it('names a sample of the drawn area when the run strided it', () => {
    const s = fitness({ gradedBasis: { sampled: true, gradedPointCount: null, analysedGroundCount: 40_000, areaPointsRead: 225_994 } });
    expect(s).toBe('Graded on a sample of the drawn area (225,994 points read from the source).');
  });

  it('names the truncated file when every point read was graded', () => {
    const s = fitness({ gradedBasis: { sampled: false, gradedPointCount: null, truncatedPointsRead: 120_000 } });
    expect(s).toBe('Graded on the 120,000 points read of a truncated file.');
  });

  it('keeps the sample wording on a strided cloud', () => {
    const s = fitness({ gradedBasis: { sampled: true, gradedPointCount: null, analysedGroundCount: 195_496, residentPointCount: 992_580 } });
    expect(s).toBe('Graded on a sample of the loaded cloud: 195,496 ground returns analysed (992,580 points resident).');
  });

  it('says the full cloud only when the run read it', () => {
    expect(fitness({ gradedBasis: { sampled: false, gradedPointCount: null } })).toBe('Graded on the full cloud.');
  });
});
