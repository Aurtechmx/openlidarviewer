/** The hold-out is scored on the raster the surface was delivered on. */
import { describe, expect, it } from 'vitest';
import { analyseContours, type AnalyseContoursParams } from '../src/terrain/contour/analyseContours';
import { AREA_MARGIN_CELLS, workingExtent } from '../src/terrain/ground/areaReport';
import { DtmSurfaceModel } from '../src/terrain/validate/dtmSurfaceModel';
import { holdoutValidateDtm } from '../src/terrain/validate/holdoutRmse';
import { validationDeliverableJson } from '../src/terrain/export/contourDeliverableJson';
import { buildExportProvenance } from '../src/terrain/export/exportProvenance';

interface P { x: number; y: number; z: number }
const metric: AnalyseContoursParams = {
  cellSizeM: 1, verticalAxis: 'z', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, crs: 'EPSG:26912', verticalDatum: 'NAVD88',
  trustGroundClassification: true, interpolation: 'geodesic',
};

const points: P[] = [];
for (let y = -2; y < 18; y++) for (let x = -2; x < 18; x++) for (const dy of [0.25, 0.75]) for (const dx of [0.25, 0.75]) {
  points.push({ x: x + dx, y: y + dy, z: Math.fround(0.04 * y + ((x + 20) % 4 < 2 ? 0.9 : 0)) });
}
const key = (x: number, y: number): string => `${x},${y}`;

function area(x0: number) {
  const extent = { minH1: x0, minH2: 0, maxH1: x0 + 16, maxH2: 16 };
  const result = analyseContours(points, {
    ...metric, intervalM: 1, classification: new Uint8Array(points.length).fill(2), gridExtent: extent,
    areaReport: {
      ring: Float64Array.of(x0, 0, x0 + 16, 0, x0 + 16, 16, x0, 16),
      inside: Uint8Array.from(points, (p) => Number(p.x >= x0 && p.x < x0 + 16 && p.y >= 0 && p.y < 16)),
      marginCells: AREA_MARGIN_CELLS, edgeTolerance: 1e-8,
    },
  });
  const w = workingExtent(extent, 1, AREA_MARGIN_CELLS);
  const grid = { originH1: w.minH1, originH2: w.minH2, cols: Math.floor(w.maxH1 - w.minH1) + 1, rows: Math.floor(w.maxH2 - w.minH2) + 1, cellSizeM: 1 };
  return { result, grid };
}

describe('a drawn area scores its hold-out on its own raster', () => {
  it.each([[0, 0.1575106], [0.125, 0.1711183]])('grid at x = %s', (x0, expected) => {
    const { result, grid } = area(x0);
    const samples = result.validation.samples!;
    expect(samples).toHaveLength(207);
    expect(result.validation.uncoveredCount).toBe(0);
    const held = new Set(samples.map((s) => key(s.h1!, s.h2!)));
    expect(samples.every((s) => s.h1! >= x0 && s.h1! < x0 + 16)).toBe(true);

    const model = new DtmSurfaceModel({ grid, aggregation: 'median', interpolation: 'geodesic', despike: false, verticalUnitToMetres: 1, horizontalUnitToMetres: 1 });
    model.fit(points.filter((p) => !held.has(key(p.x, p.y))));
    const byKey = new Map(points.map((p) => [key(p.x, p.y), p]));
    let ss = 0;
    for (const s of samples) {
      const p = byKey.get(key(s.h1!, s.h2!))!;
      const r = p.z - model.predict(p.x, p.y)!;
      expect(s.absError).toBeCloseTo(Math.abs(r), 10);
      ss += r * r;
    }
    const rmse = Math.sqrt(ss / samples.length);
    expect(rmse).toBeCloseTo(expected, 6);
    // The panel, the confidence tolerance and both export records carry that one figure.
    expect(result.validation.rmse).toBeCloseTo(rmse, 10);
    expect(result.quality.holdoutRmseM).toBe(result.validation.rmse);
    expect(result.reliabilitySplit!.measured.tolerance).toBe(result.validation.rmse);
    if (result.confidenceCalibrationApplied) expect(result.confidenceToleranceM).toBe(result.validation.rmse);
    expect(validationDeliverableJson(result.validation).rmse).toBe(result.validation.rmse);
    expect(buildExportProvenance(result, { verticalUnitToMetres: 1 }).accuracy!.rmseZM).toBe(result.accuracyStandards.rmseZM);
    expect(result.accuracyStandards.rmseZM).toBeCloseTo(rmse, 2);
  });

  it('leaves the spatial-block estimate separate', () => {
    const { result } = area(0);
    expect(result.blockedAccuracy).not.toBeNull();
    expect(result.blockedAccuracy!.rmse).not.toBeCloseTo(result.validation.rmse, 4);
  });
});

it('a whole scan whose raster starts at the ground bounds keeps its figures', () => {
  const ground = new Uint8Array(points.length).fill(1);
  const result = analyseContours(points, { ...metric, intervalM: 1, classification: new Uint8Array(points.length).fill(2) });
  const alone = holdoutValidateDtm(points, ground, {
    cellSizeM: 1, seed: 1, aggregation: 'median', despike: false, interpolation: 'geodesic', verticalUnitToMetres: 1, horizontalUnitToMetres: 1,
    collectSamples: true, reclassifyGround: (p) => new Uint8Array(p.length).fill(1), reclassificationKind: 'fixed-source-classification',
  });
  expect(result.validation.rmse).toBe(alone.rmse);
  expect(result.validation.samples!.map((s) => s.absError)).toEqual(alone.samples!.map((s) => s.absError));
});

it('a held-out return outside the delivered raster has no residual', () => {
  const ground = new Uint8Array(points.length).fill(1);
  const r = holdoutValidateDtm(points, ground, { cellSizeM: 1, seed: 1, aggregation: 'median', despike: false, grid: { originH1: 0, originH2: 0, cols: 10, rows: 10 }, collectSamples: true });
  expect(r.uncoveredCount).toBeGreaterThan(0);
  expect(r.samples!.every((s) => s.h1! >= 0 && s.h1! < 10 && s.h2! >= 0 && s.h2! < 10)).toBe(true);
});
