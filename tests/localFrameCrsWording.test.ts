/**
 * localFrameCrsWording.test.ts: a scan that declares a named local frame (a WKT
 * LOCAL_CS or ENGCRS such as 'Site grid 7') has a coordinate system with no tie
 * to the Earth. The terrain run, its readiness reason, its warnings, the
 * Why? causes, the terrain report and the load prompt say so; none of them
 * calls the CRS unknown. A scan with no CRS keeps the unknown wording.
 */
import { describe, expect, it } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { terrainAssessment } from '../src/terrain/contour/terrainAssessment';
import { explainLimitations } from '../src/terrain/contour/whyNotReasons';
import { deriveReadiness } from '../src/terrain/quality/readinessEngine';
import { evaluateDtmQuality, type DtmQualityInput } from '../src/terrain/quality/dtmQualityGate';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { localizeTerrainReport } from '../src/terrain/export/localizeTerrainReport';
import { planInstantAnswer } from '../src/intelligence/instantAnswer';
import { deriveCoreParams } from '../src/app/terrainAnalysisRunner';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { CrsService } from '../src/geo/CrsService';
import { gaussianHill } from './fixtures/terrainScenes';
import { REPORT_OPTS } from './helpers/terrainReportStates';

const NAME = 'Site grid 7';
const LOCAL_CS: ResolvedCrs = {
  kind: 'local', name: NAME, localFrameName: NAME, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high',
} as ResolvedCrs;
const UNKNOWN = /CRS unknown|\(CRS\) is unknown/;

const run = (localFrameName?: string) =>
  analyseContours(gaussianHill({ amplitude: 12 }), { cellSizeM: 2, crs: null, verticalDatum: null, ...(localFrameName ? { localFrameName } : {}) });

describe('a declared local frame is named, not called unknown', () => {
  it('the terrain run names the frame in its warnings, readiness and Why? causes', () => {
    const r = run(NAME);
    const a = terrainAssessment(r);
    expect(r.warnings.join('\n')).not.toMatch(UNKNOWN);
    expect(r.warnings).toContain(`Local frame ${NAME}: exports are not georeferenced until a CRS is assigned`);
    expect(r.model.warnings.join('\n')).not.toMatch(UNKNOWN);
    expect(a.exportReason).not.toMatch(UNKNOWN);
    expect(a.exportReason).toContain(`not georeferenced (local frame ${NAME})`);
    const causes = explainLimitations(r).causes.map((c) => c.text);
    expect(causes).toContain(`The coordinate system is the local frame ${NAME}, with no tie to the Earth.`);
    expect(causes.join('\n')).not.toMatch(UNKNOWN);
  });

  it('a run with no CRS keeps the unknown wording', () => {
    const r = run();
    expect(r.warnings.join('\n')).toMatch(/CRS unknown/);
    expect(terrainAssessment(r).exportReason).toMatch(/CRS unknown/);
    expect(explainLimitations(r).causes.map((c) => c.text)).toContain('The coordinate system (CRS) is unknown.');
  });

  it('the readiness engine and the quality gate name the frame in the export gap', () => {
    const v = deriveReadiness({ surfaceTier: 'Good', surfaceReason: '', crsKnown: false, datumKnown: true, localFrameName: NAME });
    expect(v.reason).toContain(`not georeferenced (local frame ${NAME})`);
    expect(v.reason).not.toMatch(UNKNOWN);
    const input: DtmQualityInput = {
      tally: { total: 100, measured: 100, interpolated: 0, empty: 0, edgeRisk: 0, lowConfidence: 0, outsideCoverage: 0 } as never,
      meanCellConfidence: 90, holdoutRmseM: 0.05, holdoutValidated: true, groundPointRatio: 0.5, coverageMode: 'full',
      crs: null, localFrameName: NAME, verticalDatum: 'EPSG:5703', recommendedIntervalM: 1,
    };
    const q = evaluateDtmQuality(input);
    expect(q.exportReasons).toEqual([`not georeferenced (local frame ${NAME})`]);
  });

  it('the terrain report names the frame in every language', () => {
    const content = buildTerrainReportContent(run(NAME), { ...REPORT_OPTS, digests: null });
    const text = (c: typeof content): string => [
      ...c.sections.flatMap((s) => s.rows.map((x) => x.value)), ...c.warnings, ...c.howToImprove, ...c.provenanceLines,
    ].join('\n');
    expect(text(content)).not.toMatch(UNKNOWN);
    expect(content.warnings).toContain(`The coordinate system is the local frame ${NAME}, with no tie to the Earth.`);
    for (const lang of ['pt', 'fr', 'de'] as const) {
      expect(localizeTerrainReport(content, { lang, numberStyle: 'comma' }).missed, lang).toBeNull();
    }
    const es = localizeTerrainReport(content, { lang: 'es', numberStyle: 'point' });
    expect(es.missed).toBeNull();
    expect(text(es.content)).toContain(`El sistema de coordenadas es el marco local ${NAME}, sin vínculo con la Tierra.`);
    expect(text(es.content)).toContain(`sin georreferencia (marco local ${NAME})`);
    expect(text(es.content)).toContain(`Marco local ${NAME}: las exportaciones no están georreferenciadas`);
  });

  it('the terrain runner passes the declared frame name to the core', () => {
    const crs = { current: () => LOCAL_CS, context: () => spatialContextFrom(LOCAL_CS) } as unknown as CrsService;
    const pts = Float32Array.from([0, 0, 0, 10, 0, 1, 0, 10, 1, 10, 10, 2]);
    const p = deriveCoreParams(pts, undefined, crs);
    expect(p.crs).toBeNull();
    expect(p.localFrameName).toBe(NAME);
  });

  it('the load prompt names the frame', () => {
    const a = planInstantAnswer({ cloudCount: 1, scanShape: 'terrain', crsKnown: false, localFrameName: NAME });
    expect(a?.message).toBe(`Terrain scan ready, local frame ${NAME}: not georeferenced. Nothing uploaded.`);
    expect(planInstantAnswer({ cloudCount: 1, scanShape: 'terrain', crsKnown: false })?.message).toMatch(/CRS unknown/);
  });
});
