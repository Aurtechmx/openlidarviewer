/**
 * One far-edge rule for fixed grids. A point exactly on the grid's far edge
 * belongs to the last cell in the DTM, the DSM, the hold-out check, the
 * surface model's predict and the ground filter's frame; a point beyond it is
 * outside everywhere.
 */
import { describe, it, expect } from 'vitest';
import { rasterizeDtm } from '../src/terrain/ground/rasterizeDtm';
import { buildDsm } from '../src/terrain/surface/buildDsm';
import { holdoutValidateDtm } from '../src/terrain/validate/holdoutRmse';
import { DtmSurfaceModel } from '../src/terrain/validate/dtmSurfaceModel';
import { groundFromTrustedClassification } from '../src/terrain/ground/groundFilter';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';

const grid = { originH1: 0, originH2: 0, cols: 2, rows: 1, cellSizeM: 1 };
const edge: TerrainPoint[] = [{ x: 1.5, y: 0.5, z: 10 }, { x: 2, y: 0.5, z: 30 }];

describe('a point on the far edge of a fixed grid', () => {
  it('is in the last cell for both the DTM median and the DSM max', () => {
    const dtm = rasterizeDtm(edge, new Uint8Array(edge.length).fill(1), { grid, aggregation: 'median' });
    const dsm = buildDsm(edge, { grid });
    expect(dtm.z[1]).toBe(20);
    expect(dsm.z[1]).toBe(30);
    expect(dsm.z[1]).toBeGreaterThanOrEqual(dtm.z[1]);
  });

  it('is outside both when it lies beyond the edge', () => {
    const beyond: TerrainPoint[] = [{ x: 1.5, y: 0.5, z: 10 }, { x: 2.01, y: 0.5, z: 30 }];
    const dtm = rasterizeDtm(beyond, new Uint8Array(beyond.length).fill(1), { grid, aggregation: 'median' });
    const dsm = buildDsm(beyond, { grid });
    expect(dtm.z[1]).toBe(10);
    expect(dsm.z[1]).toBe(10);
  });

  it('has a prediction in the surface model and a residual in the hold-out check', () => {
    const plane: TerrainPoint[] = [{ x: 0.5, y: 0.5, z: 10 }, { x: 1.5, y: 0.5, z: 10 }];
    for (let i = 0; i < 10; i++) plane.push({ x: 2, y: 0.5, z: 10 });
    const model = new DtmSurfaceModel({ grid, despike: false });
    model.fit(plane);
    expect(model.predict(2, 0.5)).toBe(10);
    expect(model.predict(2.01, 0.5)).toBeNull();
    const r = holdoutValidateDtm(plane, new Uint8Array(plane.length).fill(1), {
      cellSizeM: 1, seed: 1, holdoutFraction: 0.5, aggregation: 'median', despike: false,
      grid: { originH1: 0, originH2: 0, cols: 2, rows: 1 }, collectSamples: true,
    });
    expect(r.uncoveredCount).toBe(0);
    expect(r.samples!.some((s) => s.h1 === 2)).toBe(true);
    expect(r.samples!.filter((s) => s.h1 === 2).every((s) => s.absError === 0)).toBe(true);
  });

  it('is not clamped into the ground filter frame when it lies beyond a fixed extent', () => {
    const pts: TerrainPoint[] = [{ x: 0.5, y: 0.5, z: 1 }, { x: 9, y: 0.5, z: 5 }];
    const r = groundFromTrustedClassification(pts, { cellSizeM: 1, gridExtent: { minH1: 0, minH2: 0, maxH1: 1.5, maxH2: 0.5 } });
    expect(r.cols).toBe(2);
    expect(Array.from(r.hadData)).toEqual([1, 0]);
  });
});
