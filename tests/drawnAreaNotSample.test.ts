/**
 * A drawn-area run reads every point inside the area. Its exports withhold the
 * density reference as a sample run does, but they give the drawn area as the
 * reason, not a sample of the points.
 */
import { describe, it, expect } from 'vitest';
import { ACCURACY_AREA_NOTE, DENSITY_REF_AREA_NOTE, DENSITY_REF_SAMPLE_NOTE, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { buildExportProvenance, provenanceLines } from '../src/terrain/export/exportProvenance';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { mapSheetFacts } from '../src/render/measure/mapSheetPdf';
import { reportWords } from '../src/terrain/export/reportWords';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

function result(): AnalyseContoursResult {
  return {
    dtm: { crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', coverageMode: 'full', meanConfidence: 82 },
    intervalM: 1,
    model: { crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', intervalM: 1, contourStyle: 'smooth', coverageMode: 'full', features: [] },
    accuracyStandards: { rmseZM: 0.14, nvaM: 0.27, vvaM: 0.3, pointDensityPerM2: 5.45, densityReferenceFloorsMet: ['QL2'], densityReferenceNote: 'ref' },
    quality: { readiness: 'ready', exportReadiness: 'available', crsKnown: true, datumKnown: true, coverageMode: 'full', reasons: [], exportReasons: [] },
    qualityScore: { score: 85 },
    cellMetrics: { meanDensity: 5.45, boundaryMeasuredRatio: 0.02 },
    cellStatusTally: { measured: 90, interpolated: 5, lowConfidence: 0, edgeRisk: 0, empty: 5, total: 100 },
    generationParams: { interpolation: 'geodesic', contourStyle: 'smooth', smoothing: true, despike: true, aggregation: 'median' },
    warnings: [],
  } as unknown as AnalyseContoursResult;
}
const OPTS = { basename: 'site', generatedAt: '2026-06-05T00:00:00.000Z', softwareVersion: '9.9.9', metricVersion: 'v0.4.1', verticalUnitToMetres: 1 } as const;

// A clip-box run: 86,967 points inside, 86,967 used.
const area = {
  name: 'Polygon 1', polygon: [[0, 0], [9, 0], [9, 9]], pointsInside: 86_967, pointsUsed: 86_967, withheldExcluded: 0,
  excludedClasses: [7], edgeTolerance: 0.0005, gridOrigin: [0, 0], cellSize: 0.25, nodesRequired: 1, nodesRead: 1,
  marginPoints: 700, marginCells: 40, marginDistance: 10, source: { name: 'autzen.copc.laz', digest: null, pointCount: 10_653_336 },
  bounds: [0, 0, 9, 9], pastSource: false, complete: true, problems: [],
} as unknown as NonNullable<AnalysedBasis['area']>;
const AREA: AnalysedBasis = { analysedPointCount: 86_967, declaredPointCount: 10_653_336, coverage: 'sampled', loadStride: null, area };
const SAMPLE: AnalysedBasis = { analysedPointCount: 86_967, declaredPointCount: 10_653_336, coverage: 'sampled', loadStride: null };

describe('a drawn-area run in the exports', () => {
  it('provenance names the drawn area, not a sample', () => {
    const p = buildExportProvenance(result(), { ...OPTS, analysedBasis: AREA });
    expect(p.accuracy?.usgsDensityReferenceFloor).toBe('none');
    expect(p.accuracy?.accuracyOnSample).toBeUndefined();
    expect(p.accuracy?.accuracyOnArea).toBe(true);
    const text = provenanceLines(p).join('\n');
    expect(text).toContain(DENSITY_REF_AREA_NOTE);
    expect(text).not.toContain(DENSITY_REF_SAMPLE_NOTE);
  });

  it('the map sheet names the drawn area in its density row and note', () => {
    const prov = buildExportProvenance(result(), { ...OPTS, analysedBasis: AREA });
    const facts = mapSheetFacts({ model: result().model, labels: [], provenance: prov } as never, 1000);
    const density = facts.accuracyRows.find(([label]) => label === 'Ground-return density ref')!;
    expect(density[1]).toBe(DENSITY_REF_AREA_NOTE);
    expect(facts.accuracySampleNote).toBe('Figures are from the drawn area only');
    expect(facts.accuracyHeading).toBe('Hold-out check (preview)');
  });

  it('the terrain report names the drawn area, in every language', () => {
    const c = buildTerrainReportContent(result(), { ...OPTS, analysedBasis: AREA } as never);
    const rows = c.sections.flatMap((s) => s.rows);
    const at = rows.findIndex((r) => r.label === 'USGS density reference');
    expect(rows[at]!.value).toBe(DENSITY_REF_AREA_NOTE);
    // The row's words are in every catalog. (A drawn-area basis line is not
    // yet translated as a whole sentence, so such a report still falls back to
    // English; that is a separate gap.)
    const want = { es: 'no se indica para un área dibujada', pt: 'não informado para uma área desenhada', fr: 'non indiqué pour une zone dessinée', de: 'bei einer gezeichneten Fläche nicht angegeben' } as const;
    const sheetDensity = { es: 'no se indica para un área dibujada', pt: 'não indicado para uma área desenhada', fr: 'non indiqué pour une zone dessinée', de: 'bei einer gezeichneten Fläche nicht angegeben' } as const;
    const sheetNote = { es: 'Las cifras provienen solo del área dibujada', pt: 'Os valores vêm só da área desenhada', fr: 'Les valeurs proviennent de la seule zone dessinée', de: 'Die Werte stammen nur aus der gezeichneten Fläche' } as const;
    for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
      expect(reportWords({ lang, numberStyle: 'point' }).translate(DENSITY_REF_AREA_NOTE), lang).toBe(want[lang]);
      const sheet = mapSheetWords({ lang, numberStyle: 'point' });
      expect(sheet.translate(DENSITY_REF_AREA_NOTE), lang).toBe(sheetDensity[lang]);
      expect(sheet.translate(ACCURACY_AREA_NOTE), lang).toBe(sheetNote[lang]);
    }
  });

  it('a sample run keeps the sample wording', () => {
    const p = buildExportProvenance(result(), { ...OPTS, analysedBasis: SAMPLE });
    expect(p.accuracy?.accuracyOnSample).toBe(true);
    expect(p.accuracy?.accuracyOnArea).toBeUndefined();
    expect(provenanceLines(p).join('\n')).toContain(DENSITY_REF_SAMPLE_NOTE);
  });
});
