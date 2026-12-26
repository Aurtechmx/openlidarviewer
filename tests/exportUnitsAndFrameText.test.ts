/**
 * Export text and metadata that must match what is written: the native GeoJSON
 * README line, the local-frame wording, the contour interval key in metres.
 */
import { describe, it, expect } from 'vitest';
import {
  nativeGeojsonDesc,
  NATIVE_GEOJSON_GEOGRAPHIC_DESC,
  NATIVE_GEOJSON_UNIDENTIFIED_CRS_DESC,
} from '../src/terrain/export/contourDeliverableBuild';
import { buildExportSummary } from '../src/export/exportSummary';
import { footprintCrsRefusal } from '../src/export/scanFootprint';
import {
  buildExportProvenance,
  provenanceJson,
  processingManifestFromProvenance,
} from '../src/terrain/export/exportProvenance';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

describe('native GeoJSON README line', () => {
  it('says no crs member is written for a named CRS with no EPSG code', () => {
    expect(nativeGeojsonDesc(false, true, undefined, false)).toBe(NATIVE_GEOJSON_UNIDENTIFIED_CRS_DESC);
  });
  it('keeps the default text when a crs member is written', () => {
    expect(nativeGeojsonDesc(false, true, undefined, true)).toBeNull();
  });
  it('does not call a geographic CRS projected', () => {
    expect(nativeGeojsonDesc(false, true, undefined, true, true)).toBe(NATIVE_GEOJSON_GEOGRAPHIC_DESC);
    expect(NATIVE_GEOJSON_GEOGRAPHIC_DESC).not.toMatch(/projected|survey grid/);
  });
});

describe('a declared local frame in Export mode', () => {
  it('names the frame on the summary CRS line', () => {
    const s = buildExportSummary({ pointCount: 10, format: 'las', crsMode: 'keep', crsLabel: null, localFrameName: 'Site grid 7' });
    expect(s.crsLabel).toBe('Local frame Site grid 7');
    expect(s.lines.join('\n')).toContain('CRS: local frame Site grid 7, kept');
  });
  it('names the frame in the Scan area reason and does not ask to set a CRS', () => {
    const r = footprintCrsRefusal({ kind: 'local', confidence: 'high', userConfirmed: false, localFrameName: 'Site grid 7' });
    expect(r).toContain('local frame Site grid 7');
    expect(r).not.toContain('no known coordinate system');
    expect(r).not.toContain('Set the coordinate system');
  });
  it('keeps the unknown-CRS reason for a local frame with no name', () => {
    expect(footprintCrsRefusal({ kind: 'local', confidence: 'high', userConfirmed: false })).toContain('no known coordinate system');
  });
});

function result(): AnalyseContoursResult {
  return {
    dtm: { crs: 'EPSG:2229', verticalDatum: 'EPSG:6360', coverageMode: 'full', meanConfidence: 80 },
    intervalM: 1,
    model: { crs: 'EPSG:2229', verticalDatum: 'EPSG:6360', intervalM: 1, contourStyle: 'smooth', coverageMode: 'full' },
    quality: {
      readiness: 'ready', exportReadiness: 'available',
      crsKnown: true, datumKnown: true, coverageMode: 'full', reasons: [], exportReasons: [],
    },
    cellMetrics: { meanDensity: 4.2, boundaryMeasuredRatio: 0.02 },
    cellStatusTally: { measured: 90, interpolated: 5, lowConfidence: 0, edgeRisk: 0, empty: 5, total: 100 },
    generationParams: { interpolation: 'geodesic', contourStyle: 'smooth', smoothing: true, despike: true, aggregation: 'median' },
  } as unknown as AnalyseContoursResult;
}
const BASE = { basename: 'site', generatedAt: '2026-06-05T00:00:00.000Z', softwareVersion: '9.9.9', metricVersion: 'v0.4.1' } as const;
const US_FT = 1200 / 3937;

describe('contour interval keys', () => {
  it('holds metres in contourIntervalM on a US survey foot scan', () => {
    const j = provenanceJson(buildExportProvenance(result(), { ...BASE, verticalUnitToMetres: US_FT }));
    // 1 ftUS = 1200/3937 m = 0.3048006096 m.
    expect(j.contourIntervalM as number).toBeCloseTo(0.3048006096, 9);
    expect(j.contourInterval).toBe(1);
    expect(j.contourIntervalUnit).toBe('ft');
  });
  it('keeps the value on a metre scan', () => {
    const j = provenanceJson(buildExportProvenance(result(), { ...BASE, verticalUnitToMetres: 1 }));
    expect(j.contourIntervalM).toBe(1);
    expect(j.contourInterval).toBe(1);
  });
  it('writes no metre value when the vertical unit is unknown', () => {
    const j = provenanceJson(buildExportProvenance(result(), { ...BASE, verticalUnitToMetres: null }));
    expect(j.contourIntervalM).toBeNull();
    expect(j.contourInterval).toBe(1);
  });
  it('names the unit beside the interval in the processing step', () => {
    const p = buildExportProvenance(result(), { ...BASE, verticalUnitToMetres: US_FT, contourMethod: 'contour@1' });
    const op = processingManifestFromProvenance(p).ops.find((o) => o.method === 'contour@1');
    expect(op?.params).toMatchObject({ interval: 1, intervalUnit: 'ft' });
    expect(op?.params).not.toHaveProperty('intervalM');
  });
});
