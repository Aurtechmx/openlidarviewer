/**
 * stockpileMedianVarianceConstants.test.ts: the surface term of
 * olv.volume.stockpile-area-grid v5 (unchanged in v6).
 *
 * Recomputes the tabulated normal-noise constants (n · Var(median of n) / σ²
 * and E[NMAD²] / σ²) from a seeded Monte Carlo run, and checks the term on two
 * hand-worked grids: a single-return cell takes the pooled per-point variance,
 * and an interpolated cell adds its area to the covered cells by its
 * inverse-distance weights.
 */
import { describe, it, expect } from 'vitest';
import {
  stockpileAreaGrid,
  medianVarianceFactor,
  nmadSquaredFactor,
  type AreaGridPoint,
} from '../src/render/measure/stockpileAreaGrid';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

function medianOf(a: Float64Array): number {
  const s = Float64Array.from(a).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

describe('normal-noise constants for the variance of a cell median', () => {
  it('match a seeded Monte Carlo recomputation', () => {
    const r = rng(20261218);
    const gauss = (): number => {
      const u = Math.max(1e-12, r());
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
    };
    const reps = 60000;
    for (const n of [2, 3, 4, 6, 7, 12, 25, 40]) {
      let sm = 0, sm2 = 0, sd2 = 0;
      const x = new Float64Array(n);
      const dev = new Float64Array(n);
      for (let k = 0; k < reps; k++) {
        for (let i = 0; i < n; i++) x[i] = gauss();
        const med = medianOf(x);
        for (let i = 0; i < n; i++) dev[i] = Math.abs(x[i] - med);
        const nmad = 1.4826 * medianOf(dev);
        sm += med;
        sm2 += med * med;
        sd2 += nmad * nmad;
      }
      const varMed = sm2 / reps - (sm / reps) ** 2;
      // Relative standard error about 0.6% at 60 000 draws; 4% is over 6 of them.
      expect(Math.abs(n * varMed / medianVarianceFactor(n) - 1)).toBeLessThan(0.04);
      expect(Math.abs(sd2 / reps / nmadSquaredFactor(n) - 1)).toBeLessThan(0.04);
    }
  });

  it('take the large-sample limits above the table', () => {
    expect(medianVarianceFactor(41)).toBeCloseTo(Math.PI / 2, 12);
    expect(nmadSquaredFactor(41)).toBe(1);
    expect(medianVarianceFactor(1)).toBe(1);
  });
});

/** Three heights 1, 1.25, 1.5 at fixed spots in cell (ix, iy) of a 1 m grid: median 1.25, NMAD 1.4826 x 0.25. */
function threeIn(ix: number, iy: number): AreaGridPoint[] {
  return [
    { x: ix + 0.3, y: iy + 0.3, z: 1 },
    { x: ix + 0.5, y: iy + 0.6, z: 1.25 },
    { x: ix + 0.7, y: iy + 0.4, z: 1.5 },
  ];
}
const NMAD3 = 1.4826 * 0.25;
const VAR3 = (medianVarianceFactor(3) * NMAD3 * NMAD3) / (nmadSquaredFactor(3) * 3);

describe('surface term of the area grid', () => {
  it('gives a single-return cell the pooled per-point variance', () => {
    const points = [...threeIn(0, 0), { x: 1.5, y: 0.5, z: 1.2 }];
    const g = stockpileAreaGrid({
      points,
      polygon: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 0, y: 1 }],
      base: { kind: 'constant', zM: 0 },
      cellSizeM: 1,
    });
    expect(g.singleReturnAreaM2).toBeCloseTo(1, 12);
    const pooled = (NMAD3 * NMAD3) / nmadSquaredFactor(3);
    expect(g.surfaceTermM3).toBeCloseTo(Math.sqrt(VAR3 + pooled), 12);
  });

  it('carries an interpolated cell into the covered cells by its weights', () => {
    const points: AreaGridPoint[] = [];
    for (let iy = 0; iy < 3; iy++) {
      for (let ix = 0; ix < 3; ix++) if (ix !== 1 || iy !== 1) points.push(...threeIn(ix, iy));
    }
    const g = stockpileAreaGrid({
      points,
      polygon: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 3 }, { x: 0, y: 3 }],
      base: { kind: 'constant', zM: 0 },
      cellSizeM: 1,
      interpolateGaps: true,
    });
    expect(g.interpolatedAreaM2).toBeCloseTo(1, 12);
    // The centre takes the 8 neighbours at w = 1 (edge) and 1/2 (corner),
    // a weight sum of 6: each edge cell carries 1/6 of it, each corner 1/12.
    const edge = 1 + 1 / 6;
    const corner = 1 + 1 / 12;
    expect(g.surfaceTermM3).toBeCloseTo(Math.sqrt(VAR3 * (4 * edge * edge + 4 * corner * corner)), 12);
  });
});
