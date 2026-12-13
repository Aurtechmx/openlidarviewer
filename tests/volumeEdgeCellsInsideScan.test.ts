/**
 * volumeEdgeCellsInsideScan.test.ts
 *
 * A Volume polygon drawn fully inside dense scan coverage has nothing outside
 * the scan. The grid steps from the polygon's lower-left corner, so its last
 * row and column end in cells narrower than one step, and a sliver narrower
 * than the 5 cm point spacing can hold no point. Such a cell, whose centre
 * lies outside the convex hull of the covered cell centres, is not counted as
 * outside the scan.
 *
 * Fixture (in local metres): a 5 cm
 * grid over 0..20 x 0..10 m at z = 100, with a 4 x 4 m block whose top is at
 * z = 102 over [8,12] x [3,7] and its walls. Polygon (6,1)-(14,1)-(14,9)-(6,9), base 100.
 * Analytic fill: 4 x 4 x 2 = 32 m3. Independent check (python3 -I, laspy):
 * 38,557 points inside the polygon, the polygon at least 1 m inside the scan
 * edge on every side, so no part of it is outside the scan.
 */
import { describe, expect, it } from 'vitest';
import { volumeCutFill } from '../src/render/measure/volume';
import { stockpileAreaGrid } from '../src/render/measure/stockpileAreaGrid';

function slab(): Float32Array {
  const s = 0.05;
  const t: number[] = [];
  for (let i = 0; i <= 400; i++)
    for (let j = 0; j <= 200; j++) {
      const x = Math.round(i * s * 1e6) / 1e6, y = Math.round(j * s * 1e6) / 1e6;
      const top = x > 8 - 1e-9 && x < 12 + 1e-9 && y > 3 - 1e-9 && y < 7 + 1e-9;
      t.push(x, y, top ? 102 : 100);
    }
  // The block's four walls, z 100.05..101.95 every 5 cm.
  for (let k = 1; k < 40; k++) {
    const z = Math.round((100 + k * s) * 1e6) / 1e6;
    for (let i = 0; i <= 80; i++) {
      const u = Math.round(i * s * 1e6) / 1e6;
      t.push(8 + u, 3, z, 8 + u, 7, z, 8, 3 + u, z, 12, 3 + u, z);
    }
  }
  return Float32Array.from(t);
}

const POLY = [
  [6, 1, 100], [14, 1, 100], [14, 9, 100], [6, 9, 100],
] as const;

describe('a polygon inside dense coverage has no area outside the scan', () => {
  it('volume: nothing left out, fill near the analytic 32 m3', () => {
    const r = volumeCutFill({ polygon: POLY.map((p) => [...p]) as never, referenceZ: 100, positions: slab() });
    // The app's count: points on the far edges (x = 14, y = 9) are not inside.
    expect(r.pointsInPolygon).toBe(38_236);
    expect(r.excludedFraction).toBe(0);
    expect(r.fill).toBeGreaterThan(31.8);
    expect(r.fill).toBeLessThan(32.2);
  });

  it('grid: a sliver too thin to hold a point is filled, not left out', () => {
    // Unit cells with one point per cell centre over 0..10 x 0..10, polygon
    // 0..9.3 x 0..9.3: the last row and column are 0.3-wide slivers that hold
    // no point. They lie inside the scan, so they are interpolated.
    const xyz: number[] = [];
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) xyz.push(i + 0.5, j + 0.5, 1);
    const g = stockpileAreaGrid({
      points: { xyz: Float64Array.from(xyz), count: 100 },
      polygon: [{ x: 0, y: 0 }, { x: 9.3, y: 0 }, { x: 9.3, y: 9.3 }, { x: 0, y: 9.3 }],
      base: { kind: 'constant', zM: 0 },
      cellSizeM: 1,
      interpolateGaps: true,
    });
    expect(g.excludedFraction).toBe(0);
    expect(g.fillM3).toBeCloseTo(9.3 * 9.3, 6);
  });

  it('grid: a gap a full cell or more beyond the covered cells is still left out', () => {
    // Points cover x < 6 only; the polygon runs to x = 10. Columns 6..9 are
    // outside the scan and stay excluded (4 of 10 columns).
    const xyz: number[] = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 10; j++) xyz.push(i + 0.5, j + 0.5, 1);
    const g = stockpileAreaGrid({
      points: { xyz: Float64Array.from(xyz), count: xyz.length / 3 },
      polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      base: { kind: 'constant', zM: 0 },
      cellSizeM: 1,
      interpolateGaps: true,
    });
    expect(g.excludedFraction).toBeCloseTo(0.4, 9);
  });
});

/** Flat grid over 0..20 x 0..10 m at z = 100 with the given point spacing. */
function flat(s: number): Float32Array {
  const t: number[] = [];
  const nx = Math.round(20 / s), ny = Math.round(10 / s);
  for (let i = 0; i <= nx; i++)
    for (let j = 0; j <= ny; j++) t.push(Math.round(i * s * 1e6) / 1e6, Math.round(j * s * 1e6) / 1e6, 100);
  return Float32Array.from(t);
}

/** A square of the given side centred at (10, 5), rotated by deg degrees. */
function rotatedSquare(side: number, deg: number): number[][] {
  const a = (deg * Math.PI) / 180, h = side / 2;
  return [[-h, -h], [h, -h], [h, h], [-h, h]].map(([u, v]) => [
    10 + u * Math.cos(a) - v * Math.sin(a), 5 + u * Math.sin(a) + v * Math.cos(a), 100,
  ]);
}

describe('a rotated polygon inside dense coverage has no area outside the scan', () => {
  // Cells cut by a slanted edge can hold a part thinner than the point
  // spacing with no point in it; those parts lie inside the scan.
  const cases: Array<[number, number, number]> = [
    [0.1, 6, 15], [0.25, 3, 15], [0.25, 6, 30], [0.25, 6, 45], [0.1, 6, 30],
  ];
  for (const [s, side, deg] of cases) {
    it(`${s * 100} cm spacing, ${side} m square rotated ${deg} degrees`, () => {
      const r = volumeCutFill({ polygon: rotatedSquare(side, deg) as never, referenceZ: 100, positions: flat(s) });
      expect(r.excludedFraction).toBe(0);
    });
  }
  it('a lasso (a 64-vertex circle of radius 3 m) at 25 cm spacing', () => {
    const ring = Array.from({ length: 64 }, (_, k) => {
      const a = (2 * Math.PI * k) / 64;
      return [10 + 3 * Math.cos(a), 5 + 3 * Math.sin(a), 100];
    });
    const r = volumeCutFill({ polygon: ring as never, referenceZ: 100, positions: flat(0.25) });
    expect(r.excludedFraction).toBe(0);
  });
});
