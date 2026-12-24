/**
 * zoneSummary.test.ts
 *
 * The cells a zone counts and their figures: the worked 3 by 2 grid, the edge
 * rule, an empty zone, the review payload, and random zones against a count
 * made cell by cell with another inside test.
 */
import { describe, it, expect } from 'vitest';
import { summariseZone, type ZoneGrid } from '../src/terrain/ground/zoneSummary';
import { zoneGeometrySha256, zoneSummaryPayload } from '../src/terrain/export/zoneSummaryPayload';
import type { AnalysedArea, AnalysedBasis } from '../src/terrain/export/analysedBasis';

const NONE = Number.NaN;
/** South-first rows [10, 20, 30] and [40, missing, 60]; only 20 is interpolated. */
const WORKED: ZoneGrid = {
  z: Float32Array.of(10, 20, 30, 40, NONE, 60), coverage: Uint8Array.of(2, 1, 2, 2, 0, 2), cols: 3, rows: 2, cellSizeM: 1, originH1: 0, originH2: 0,
};
type Ring = ReadonlyArray<readonly [number, number]>;
const RECT: Ring = [[0, 0], [2.1, 0], [2.1, 2], [0, 2]];
const AT0 = [0, 0, 0] as const;

describe('the worked grid', () => {
  for (const [name, ring] of [['as drawn', RECT], ['reversed', [...RECT].reverse()]] as const) {
    it(`counts four centres, ${name}`, () => {
      const s = summariseZone(WORKED, ring, 1e-6, AT0);
      expect(s).toEqual({
        selected: 4, measured: 2, interpolated: 1, missing: 1, validFraction: 0.75,
        allValid: { count: 3, min: 10, max: 40, mean: 70 / 3 },
        measuredOnly: { count: 2, min: 10, max: 40, mean: 25 },
      });
    });
  }

  it('adds the third column once its centres are inside', () => {
    expect(summariseZone(WORKED, [[0, 0], [2.6, 0], [2.6, 2], [0, 2]], 1e-6, AT0)).toMatchObject({ selected: 6, measured: 4, interpolated: 1, missing: 1 });
  });

  it('includes a centre on the edge, and within the tolerance of it', () => {
    const to = (x: number): Ring => [[0, 0], [x, 0], [x, 2], [0, 2]];
    expect(summariseZone(WORKED, to(2.5), 1e-6, AT0).selected).toBe(6);
    expect(summariseZone(WORKED, to(2.5 - 0.004), 0.005, AT0).selected).toBe(6);
    expect(summariseZone(WORKED, to(2.5 - 0.006), 0.005, AT0).selected).toBe(4);
  });

  it('gives an empty zone zero counts and no figures', () => {
    const empty = { count: 0, min: null, max: null, mean: null };
    expect(summariseZone(WORKED, [[0.6, 0.6], [0.9, 0.6], [0.9, 0.9]], 1e-6, AT0)).toEqual({
      selected: 0, measured: 0, interpolated: 0, missing: 0, validFraction: null, allValid: empty, measuredOnly: empty,
    });
    // A zone over missing cells alone has a fraction of 0 and still no heights.
    expect(summariseZone(WORKED, [[1.1, 1.1], [1.9, 1.1], [1.9, 1.9], [1.1, 1.9]], 1e-6, AT0)).toEqual({
      selected: 1, measured: 0, interpolated: 0, missing: 1, validFraction: 0, allValid: empty, measuredOnly: empty,
    });
  });

  it('refuses a cell with support and no height, and a code the grid does not use', () => {
    expect(() => summariseZone({ ...WORKED, z: Float32Array.of(NONE, 20, 30, 40, NONE, 60) }, RECT, 1e-6, AT0)).toThrow(/cell 0 .*no finite height/);
    expect(() => summariseZone({ ...WORKED, z: Float32Array.of(10, Infinity, 30, 40, NONE, 60) }, RECT, 1e-6, AT0)).toThrow(RangeError);
    expect(() => summariseZone({ ...WORKED, coverage: Uint8Array.of(3, 1, 2, 2, 0, 2) }, RECT, 1e-6, AT0)).toThrow(/support code 3/);
    // Outside the zone neither is read.
    expect(summariseZone({ ...WORKED, z: Float32Array.of(10, 20, NONE, 40, NONE, 60) }, RECT, 1e-6, AT0).selected).toBe(4);
    expect(() => summariseZone({ ...WORKED, rows: 3 }, RECT, 1e-6, AT0)).toThrow(/cells/);
  });

  it('gives absolute heights at a survey origin, and the same cells', () => {
    const [ox, oy, oz] = [500_000, 4_649_000, 1234.5];
    const s = summariseZone(WORKED, RECT.map(([x, y]) => [x + ox, y + oy] as const), 0.0005, [ox, oy, oz]);
    expect(s).toMatchObject({ selected: 4, measured: 2, interpolated: 1, missing: 1 });
    expect(s.measuredOnly).toEqual({ count: 2, min: 1244.5, max: 1274.5, mean: 1259.5 });
    expect(s.allValid.mean).toBeCloseTo(1234.5 + 70 / 3, 9);
  });

  it('a height of zero is a height', () => {
    expect(summariseZone({ ...WORKED, z: Float32Array.of(0, 0, 0, 0, NONE, 0) }, RECT, 1e-6, AT0).allValid).toEqual({ count: 3, min: 0, max: 0, mean: 0 });
  });
});

describe('against a cell-by-cell count', () => {
  /** Inside by winding number, from the side of each edge a point is on; no shared code with the summary. */
  const inside = (ring: Ring, x: number, y: number): boolean => {
    let turns = 0;
    let [ax, ay] = ring.at(-1)!;
    for (const [bx, by] of ring) {
      const left = (bx - ax) * (y - ay) - (x - ax) * (by - ay);
      if (ay <= y && by > y && left > 0) turns++;
      else if (ay > y && by <= y && left < 0) turns--;
      ax = bx;
      ay = by;
    }
    return turns !== 0;
  };

  it('agrees for random grids and star-shaped zones, few vertices and many', () => {
    let seed = 99;
    const rnd = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    let cells = 0;
    for (let k = 0; k < 24; k++) {
      const big = k === 23; // 63 million edge tests cell by cell, above the ceiling
      const [cols, rows, vertices] = big ? [257, 240, 1024] : [10 + Math.floor(rnd() * 40), 10 + Math.floor(rnd() * 40), 3 + Math.floor(rnd() * 30)];
      const cell = 0.25 + rnd();
      const origin = [300_000 + Math.floor(rnd() * 4e5), 1e6 + Math.floor(rnd() * 8e6), rnd() * 3000] as const;
      const grid: ZoneGrid = { z: new Float32Array(cols * rows), coverage: new Uint8Array(cols * rows), cols, rows, cellSizeM: cell, originH1: -rnd() * 20, originH2: rnd() * 20 };
      for (let i = 0; i < cols * rows; i++) {
        grid.coverage[i] = Math.floor(rnd() * 3);
        grid.z[i] = grid.coverage[i] === 0 ? NONE : (rnd() - 0.5) * 100;
      }
      const cx = grid.originH1 + (cols * cell) / 2, cy = grid.originH2 + (rows * cell) / 2;
      const ring: Ring = Array.from({ length: vertices }, (_, i) => {
        const r = (0.3 + 0.7 * rnd()) * 0.5 * Math.min(cols, rows) * cell;
        const a = (2 * Math.PI * i) / vertices;
        return [origin[0] + cx + r * Math.cos(a), origin[1] + cy + r * Math.sin(a)] as const;
      });
      const got = summariseZone(grid, ring, 1e-7, origin);
      const want = { selected: 0, measured: 0, interpolated: 0, missing: 0 };
      const all: number[] = [];
      const measured: number[] = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (!inside(ring, origin[0] + grid.originH1 + (c + 0.5) * cell, origin[1] + grid.originH2 + (r + 0.5) * cell)) continue;
        const i = r * cols + c;
        want.selected++;
        const z = grid.z[i]! + origin[2];
        if (grid.coverage[i] === 0) { want.missing++; continue; }
        all.push(z);
        if (grid.coverage[i] === 2) { want.measured++; measured.push(z); } else want.interpolated++;
      }
      expect(got).toMatchObject(want);
      expect(want.selected).toBeGreaterThan(0);
      for (const [h, list] of [[got.allValid, all], [got.measuredOnly, measured]] as const) {
        expect(h.count).toBe(list.length);
        if (list.length === 0) continue;
        expect(h.min).toBe(list.reduce((a, b) => Math.min(a, b)));
        expect(h.max).toBe(list.reduce((a, b) => Math.max(a, b)));
        // Summed as whole millionths, which add without rounding.
        const exact = Number(list.reduce((a, z) => a + BigInt(Math.round(z * 1e6)), 0n)) / 1e6 / list.length;
        expect(Math.abs(h.mean! - exact)).toBeLessThan(1e-6);
      }
      cells += want.selected;
    }
    expect(cells).toBeGreaterThan(15_000);
  }, 120_000);
});

const area = { polygon: RECT, edgeTolerance: 1e-6, complete: true, pastSource: false } as unknown as AnalysedArea;
const basis = { coverage: 'sampled', area } as unknown as AnalysedBasis;

describe('the review payload', () => {
  const base = { summary: summariseZone(WORKED, RECT, 1e-6, AT0), basis, gridId: 'grid-1', units: 'm', receiptSha256: 'a'.repeat(64) };

  it('holds the closed set of fields and nothing else', () => {
    const p = zoneSummaryPayload(base);
    expect(Object.keys(p).sort()).toEqual([
      'allValid', 'complete', 'coverage', 'geometrySha256', 'gridId', 'interpolated', 'measured', 'measuredOnly', 'methodVersion', 'missing',
      'pastSource', 'receiptSha256', 'rule', 'selected', 'units', 'validFraction', 'zoneId',
    ]);
    expect(p).toMatchObject({ rule: 'center-included-v1', methodVersion: 1, coverage: 'sampled', complete: true, pastSource: false, units: 'm', selected: 4, validFraction: 0.75 });
    expect(p.zoneId).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  });

  it('carries an incomplete or overreaching area as such', () => {
    const p = zoneSummaryPayload({ ...base, basis: { ...basis, area: { ...area, complete: false, pastSource: true } } });
    expect(p).toMatchObject({ complete: false, pastSource: true });
  });

  it('names the outline by its points and edge rule', () => {
    const sha = zoneGeometrySha256(RECT, 1e-6);
    expect(zoneSummaryPayload(base).geometrySha256).toBe(sha);
    expect(zoneSummaryPayload(base).zoneId).toBe(`zone-${sha.slice(0, 16)}`);
    expect(zoneGeometrySha256(RECT, 2e-6)).not.toBe(sha);
    expect(zoneGeometrySha256([...RECT.slice(0, 3), [0, 2.0000001]], 1e-6)).not.toBe(sha);
  });

  it('refuses a basis that is not of an area', () => {
    expect(() => zoneSummaryPayload({ ...base, basis: { ...basis, area: undefined } })).toThrow(/area/);
  });
});
