/**
 * stockpileCurvatureTerm.test.ts: the curvature term of
 * olv.volume.stockpile-area-grid v6.
 *
 * The median of a cell's heights reads the surface along the level line
 * through the cell, so over a curved cell it is not the cell's area mean: high
 * on a cap, low in a bowl. The term takes out the local quadratic surface
 * before the median and adds back its mean over the cell. These checks hold
 * it to the area mean on smooth surfaces, to nothing on a plane, to each
 * cell's own heights at a step, and to the slope at a thin gap on the rim of a
 * mound. The scenes are seeded and none of them is a scene of either volume
 * band protocol.
 */
import { describe, it, expect } from 'vitest';
import { stockpileAreaGrid } from '../src/render/measure/stockpileAreaGrid';
import type { AreaGridPoint, StockpileAreaGridResult } from '../src/render/measure/stockpileAreaGrid';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const gauss = (r: () => number): number =>
  Math.sqrt(-2 * Math.log(Math.max(r(), 1e-12))) * Math.cos(2 * Math.PI * r());

type Surface = (x: number, y: number) => number;
const square = (h: number) => [{ x: -h, y: -h }, { x: h, y: -h }, { x: h, y: h }, { x: -h, y: h }];

/** One point jittered inside each `step` square of [-h, h]^2, height noise `sd`. */
function jittered(h: number, step: number, f: Surface, sd: number, seed: number): AreaGridPoint[] {
  const r = lcg(seed);
  const out: AreaGridPoint[] = [];
  const n = Math.round((2 * h) / step);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const x = -h + (i + r()) * step;
      const y = -h + (j + r()) * step;
      out.push({ x, y, z: f(x, y) + sd * gauss(r) });
    }
  return out;
}

/** Mean of f over the rectangle by a 20 x 20 midpoint rule. */
function areaMean(f: Surface, x0: number, y0: number, x1: number, y1: number): number {
  let s = 0;
  for (let i = 0; i < 20; i++)
    for (let j = 0; j < 20; j++) s += f(x0 + ((i + 0.5) * (x1 - x0)) / 20, y0 + ((j + 0.5) * (y1 - y0)) / 20);
  return s / 400;
}

/**
 * Summed area-weighted error of the whole cells against their area means, for
 * the corrected height and for the plain median (surfaceZ - curvatureZ).
 */
function wholeCellErrors(res: StockpileAreaGridResult, f: Surface, h: number): { corrected: number; plain: number; curvature: number } {
  const s = res.cellSizeM;
  let corrected = 0, plain = 0, curvature = 0;
  for (const c of res.cells) {
    if (!Number.isFinite(c.surfaceZ)) continue;
    const x0 = -h + c.ix * s, y0 = -h + c.iy * s;
    if (x0 + s > h || y0 + s > h) continue;
    const m = areaMean(f, x0, y0, x0 + s, y0 + s);
    corrected += c.areaSrc * (c.surfaceZ - m);
    plain += c.areaSrc * (c.surfaceZ - c.curvatureZ - m);
    curvature += c.areaSrc * c.curvatureZ;
  }
  return { corrected, plain, curvature };
}

describe('curvature term', () => {
  const cap: Surface = (x, y) => 3 - 0.15 * (x * x + y * y);
  const bowl: Surface = (x, y) => 0.5 + 0.15 * x * x + 0.06 * x * y + 0.1 * y * y;

  for (const [name, f, sign] of [['cap', cap, -1], ['bowl', bowl, 1]] as const) {
    it(`brings the whole cells of a ${name} to their area mean`, () => {
      let corrected = 0, plain = 0, curvature = 0;
      // 25 points in each 0.6 m cell, jittered one to a 0.12 m square, so the
      // spread of the medians stays well under the curvature offset.
      for (let t = 0; t < 20; t++) {
        const res = stockpileAreaGrid({ points: jittered(3, 0.12, f, 0.01, 40 + t), polygon: square(3), base: { kind: 'constant', zM: 0 }, cellSizeM: 0.6 });
        const e = wholeCellErrors(res, f, 3);
        corrected += e.corrected / 20;
        plain += e.plain / 20;
        curvature += e.curvature / 20;
      }
      // The plain median reads high on the cap and low in the bowl.
      expect(Math.sign(plain)).toBe(-sign);
      expect(Math.sign(curvature)).toBe(sign);
      expect(Math.abs(corrected)).toBeLessThan(0.25 * Math.abs(plain));
    });
  }

  it('leaves a plane sampled on a lattice exactly as the plain median has it', () => {
    const pts: AreaGridPoint[] = [];
    for (let i = 0; i < 40; i++)
      for (let j = 0; j < 40; j++) {
        const x = 0.125 + 0.25 * i, y = 0.125 + 0.25 * j;
        pts.push({ x, y, z: 1 + 0.1 * x - 0.05 * y });
      }
    const res = stockpileAreaGrid({
      points: pts,
      polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      base: { kind: 'constant', zM: 0 },
      cellSizeM: 1,
    });
    for (const c of res.cells) expect(Math.abs(c.curvatureZ)).toBeLessThan(1e-12);
    expect(res.fillM3).toBeCloseTo(125, 9);
  });

  it('keeps every cell inside its own heights at a step, so no cut appears', () => {
    const r = lcg(5);
    const pts: AreaGridPoint[] = [];
    for (let i = 0; i < 3000; i++) {
      const x = 10 * r(), y = 10 * r();
      pts.push({ x, y, z: x < 4.3 ? 0 : 2.5 });
    }
    const res = stockpileAreaGrid({
      points: pts,
      polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      base: { kind: 'constant', zM: 0 },
      interpolateGaps: true,
    });
    const s = res.cellSizeM;
    for (const c of res.cells) {
      if (!Number.isFinite(c.surfaceZ)) continue;
      const own = pts.filter((p) => Math.min(Math.floor(p.x / s), Math.ceil(10 / s) - 1) === c.ix
        && Math.min(Math.floor(p.y / s), Math.ceil(10 / s) - 1) === c.iy).map((p) => p.z);
      expect(c.surfaceZ).toBeGreaterThanOrEqual(Math.min(...own));
      expect(c.surfaceZ).toBeLessThanOrEqual(Math.max(...own));
    }
    expect(res.cutM3).toBe(0);
  });

  it('gives a thin gap on the rim of a mound the slope down to it', () => {
    // A 0.2 m column past x = 10 holds no point; plain inverse-distance
    // weighting gives it the height of the cells further up the slope.
    const f: Surface = (x, y) => 3 - 0.03 * ((x - 5) ** 2 + (y - 5) ** 2);
    const pts: AreaGridPoint[] = [];
    for (let i = 0; i < 40; i++)
      for (let j = 0; j < 41; j++) {
        const x = 0.125 + 0.25 * i, y = 0.125 + 0.25 * j;
        pts.push({ x, y, z: f(x, y) });
      }
    const res = stockpileAreaGrid({
      points: pts,
      polygon: [{ x: 0, y: 0 }, { x: 10.2, y: 0 }, { x: 10.2, y: 10.25 }, { x: 0, y: 10.25 }],
      base: { kind: 'constant', zM: 0 },
      cellSizeM: 1,
      interpolateGaps: true,
      pointsInsideFootprint: true,
    });
    let truth = 0;
    const N = 1000;
    for (let i = 0; i < N; i++)
      for (let j = 0; j < N; j++) truth += f(((i + 0.5) * 10.2) / N, ((j + 0.5) * 10.25) / N);
    truth *= (10.2 * 10.25) / (N * N);
    expect(res.interpolatedAreaM2).toBeGreaterThan(1.9);
    expect(Math.abs(res.fillM3 - truth)).toBeLessThan(0.02);
  });
});
