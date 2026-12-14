/**
 * groundGrid.test.ts: exact, order-independent one-per-cell ground selection.
 */
import { describe, it, expect } from 'vitest';
import {
  AxisWriter,
  decimalOf,
  defaultOrigin,
  floorDiv,
  formatDecimal,
  GroundGridSelector,
  OccupiedCellCounter,
  spacingForBudget,
  spacingInRecordUnits,
  wholeQuotient,
} from '../src/terrain/export/groundGrid';

/** Seeded generator, so the shuffles repeat. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('exact decimals', () => {
  it('reads numbers as the decimal they print as', () => {
    expect(decimalOf(0.01)).toEqual({ digits: 1n, scale: 2 });
    expect(decimalOf(1e-7)).toEqual({ digits: 1n, scale: 7 });
    expect(decimalOf(431000)).toEqual({ digits: 431000n, scale: 0 });
    expect(decimalOf(2.5e21)).toEqual({ digits: 2500000000000000000000n, scale: 0 });
    expect(decimalOf(-12.5)).toEqual({ digits: -125n, scale: 1 });
  });

  it('divides exactly where floating point does not', () => {
    expect(Math.floor(0.3 / 0.1)).toBe(2);
    expect(wholeQuotient(decimalOf(0.3), decimalOf(0.1))).toBe(3n);
    expect(wholeQuotient(decimalOf(0.1), decimalOf(0.001))).toBe(100n);
    expect(wholeQuotient(decimalOf(0.3), decimalOf(0.25))).toBeNull();
  });

  it('prints with a fixed number of decimals', () => {
    expect(formatDecimal(12345n, 2)).toBe('123.45');
    expect(formatDecimal(5n, 3)).toBe('0.005');
    expect(formatDecimal(-5n, 3)).toBe('-0.005');
    expect(formatDecimal(7n, 0)).toBe('7');
  });
});

describe('AxisWriter', () => {
  it('writes integer × scale + offset with no rounding', () => {
    const w = new AxisWriter({ scale: 0.01, offset: 400000 });
    expect(w.format(123456)).toBe('401234.56');
    expect(w.decimals).toBe(2);
  });

  it('keeps an offset with more decimals than the scale', () => {
    const w = new AxisWriter({ scale: 0.001, offset: 0.0005 });
    expect(w.format(1)).toBe('0.0015');
  });

  it('writes local = survey - origin exactly, and survey coordinates back', () => {
    const w = new AxisWriter({ scale: 0.001, offset: 5_123_000 }, 1_000_000);
    expect(w.format(1_234_567)).toBe('234.567');
    expect(w.survey(1_234_567)).toBe('5124234.567');
    expect(w.format(999_999)).toBe('-0.001');
  });
});

describe('floorDiv', () => {
  it('matches exact integer floor division where Math.floor(a / b) can be wrong', () => {
    const r = rng(7);
    for (let n = 0; n < 20000; n++) {
      const b = 1 + Math.floor(r() * 2 ** 25);
      const a = Math.floor((r() - 0.5) * 2 ** 40);
      const q = floorDiv(a, b);
      expect(BigInt(q)).toBe(BigInt(a) >= 0n ? BigInt(a) / BigInt(b) : -((-BigInt(a) + BigInt(b) - 1n) / BigInt(b)));
    }
  });
});

describe('spacingInRecordUnits', () => {
  const q = { scale: 0.01, offset: 0 };
  it('converts a spacing to whole record units', () => {
    expect(spacingInRecordUnits(2, q, q)).toEqual({ ok: true, sx: 200, sy: 200 });
    expect(spacingInRecordUnits(0.1, { scale: 0.001, offset: 0 }, { scale: 0.001, offset: 0 })).toEqual({ ok: true, sx: 100, sy: 100 });
  });
  it('refuses a spacing that is not a whole number of steps, zero, or too large', () => {
    expect(spacingInRecordUnits(0.3, { scale: 0.25, offset: 0 }, { scale: 0.25, offset: 0 }).ok).toBe(false);
    expect(spacingInRecordUnits(0, q, q).ok).toBe(false);
    expect(spacingInRecordUnits(1e6, q, q).ok).toBe(false);
  });
});

describe('GroundGridSelector', () => {
  const grid = { sx: 100, sy: 100, ox: 0, oy: 0 };

  it('puts a return on a cell edge in the upper cell', () => {
    const g = new GroundGridSelector(grid);
    g.add(0, 100, 0, 5);
    expect(g.rows()[0]).toMatchObject({ i: 1, j: 0 });
    const h = new GroundGridSelector(grid);
    h.add(0, 99, 99, 5);
    expect(h.rows()[0]).toMatchObject({ i: 0, j: 0 });
  });

  it('keeps the return nearest the cell centre', () => {
    const g = new GroundGridSelector(grid);
    g.add(0, 10, 10, 1);
    g.add(1, 49, 52, 2);
    g.add(2, 90, 90, 3);
    expect(g.rows()).toEqual([{ index: 1, X: 49, Y: 52, Z: 2, i: 0, j: 0 }]);
    expect(g.eligibleCount).toBe(3);
  });

  it('breaks an equal distance by the lower record index, whatever order they arrive in', () => {
    const a = new GroundGridSelector(grid);
    a.add(9, 40, 50, 1);
    a.add(4, 60, 50, 2);
    const b = new GroundGridSelector(grid);
    b.add(4, 60, 50, 2);
    b.add(9, 40, 50, 1);
    expect(a.rows()[0]!.index).toBe(4);
    expect(b.rows()[0]!.index).toBe(4);
  });

  it('keeps the lower index among duplicate horizontal positions', () => {
    const g = new GroundGridSelector(grid);
    g.add(3, 50, 50, 7);
    g.add(1, 50, 50, 8);
    expect(g.rows()[0]).toMatchObject({ index: 1, Z: 8 });
  });

  it('writes rows by cell row, then cell column', () => {
    const g = new GroundGridSelector(grid);
    g.add(0, 150, 150, 0);
    g.add(1, 50, 150, 0);
    g.add(2, 150, 50, 0);
    g.add(3, 50, 50, 0);
    expect(g.rows().map((r) => [r.i, r.j])).toEqual([
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]);
  });

  it('selects the same records in the same order for any record order or chunking', () => {
    const r = rng(42);
    const pts = Array.from({ length: 5000 }, (_, index) => ({
      index,
      X: 1_000_000 + Math.floor(r() * 20_000),
      Y: 2_000_000 + Math.floor(r() * 20_000),
      Z: Math.floor(r() * 1000),
    }));
    // Some exact duplicates and points on cell edges.
    for (let k = 0; k < 200; k++) pts.push({ ...pts[k]!, index: 5000 + k });
    for (let k = 0; k < 100; k++) pts.push({ index: 5200 + k, X: 1_000_000 + 300 * k, Y: 2_000_000 + 300 * k, Z: 0 });
    const minX = Math.min(...pts.map((p) => p.X));
    const minY = Math.min(...pts.map((p) => p.Y));
    const { ox, oy } = defaultOrigin(minX, minY, 300, 300);
    const run = (order: typeof pts) => {
      const g = new GroundGridSelector({ sx: 300, sy: 300, ox, oy });
      for (const p of order) g.add(p.index, p.X, p.Y, p.Z);
      return g.rows();
    };
    const base = run(pts);
    const shuffled = [...pts];
    for (let k = shuffled.length - 1; k > 0; k--) {
      const m = Math.floor(r() * (k + 1));
      [shuffled[k], shuffled[m]] = [shuffled[m]!, shuffled[k]!];
    }
    expect(run(shuffled)).toEqual(base);
    expect(run([...pts].reverse())).toEqual(base);
  });

  it('refuses a return below the origin', () => {
    const g = new GroundGridSelector({ sx: 100, sy: 100, ox: 1000, oy: 1000 });
    expect(() => g.add(0, 999, 1000, 0)).toThrow(/outside the grid/);
  });
});

describe('budget', () => {
  it('counts occupied cells per spacing in one pass and picks the smallest that fits', () => {
    const grids = [100, 200, 500].map((s) => ({ sx: s, sy: s, ...defaultOrigin(0, 0, s, s) }));
    const c = new OccupiedCellCounter(grids);
    for (let x = 0; x < 1000; x += 50) for (let y = 0; y < 1000; y += 50) c.add(x, y);
    expect(c.counts()).toEqual([100, 25, 4]);
    expect(spacingForBudget([1, 2, 5], c.counts(), 30)).toBe(2);
    expect(spacingForBudget([1, 2, 5], c.counts(), 3)).toBeNull();
  });

  it('matches the selector count for each spacing', () => {
    const r = rng(3);
    const pts = Array.from({ length: 3000 }, () => [Math.floor(r() * 10_000), Math.floor(r() * 10_000)] as const);
    for (const s of [100, 250, 1000]) {
      const g = new GroundGridSelector({ sx: s, sy: s, ox: 0, oy: 0 });
      const c = new OccupiedCellCounter([{ sx: s, sy: s, ox: 0, oy: 0 }]);
      pts.forEach(([x, y], i) => {
        g.add(i, x, y, 0);
        c.add(x, y);
      });
      expect(c.counts()[0]).toBe(g.selectedCount);
    }
  });
});

describe('OccupiedCellCounter cap', () => {
  it('stops counting a spacing once it passes the cap and reads cap + 1 for it', () => {
    const c = new OccupiedCellCounter([{ sx: 1, sy: 1, ox: 0, oy: 0 }, { sx: 100, sy: 100, ox: 0, oy: 0 }], 5);
    for (let k = 0; k < 50; k++) c.add(k, 0);
    expect(c.counts()).toEqual([6, 1]);
  });
});
