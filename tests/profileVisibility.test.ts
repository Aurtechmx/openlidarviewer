/** Line of sight over one height grid: the named cases, the cap, and agreement with an exhaustive reference. */
import { describe, expect, it } from 'vitest';
import {
  baseElevation, SUPPORT_INTERPOLATED, SUPPORT_MASKED, SUPPORT_MEASURED, SUPPORT_MISSING,
  traceVisibility, VISIBILITY_CELL_CAP, visibilityState, type VisibilityRequest, type VisibilitySurface,
} from '../src/terrain/profileVisibility';
import { exhaustiveVisibility, type OracleCase } from './support/visibilityOracle';
import { mulberry32 } from './support/mulberry32';

function surface(cols: number, rows: number, z: number | ((col: number, row: number) => number), over: Partial<VisibilitySurface> = {}): VisibilitySurface {
  const heights = new Float32Array(cols * rows);
  for (let i = 0; i < heights.length; i++) heights[i] = typeof z === 'number' ? z : z(i % cols, Math.floor(i / cols));
  return {
    cols, rows, cellSize: 1, originX: 0, originY: 0, horizontalToMetres: 1, verticalToMetres: 1,
    heights, support: new Uint8Array(cols * rows).fill(SUPPORT_MEASURED), ...over,
  };
}

/** Two endpoints with 2 m offsets over a bare-earth level of 100 m. */
function request(s: VisibilitySurface, start: [number, number], end: [number, number], over: Partial<VisibilityRequest> = {}): VisibilityRequest {
  return {
    surface: s,
    start: { x: start[0], y: start[1], baseM: 100, offsetM: 2 },
    end: { x: end[0], y: end[1], baseM: 100, offsetM: 2 },
    ...over,
  };
}

const states = (r: ReturnType<typeof traceVisibility>): string[] => Array.from(r.contacts.state, visibilityState);

describe('named cases', () => {
  it('a level 100 m surface with two 2 m offsets clears by 2 m', () => {
    const r = traceVisibility(request(surface(10, 1, 100), [0.5, 0.5], [9.5, 0.5]));
    expect(r.status).toBe('clear');
    expect(r.reason).toBeNull();
    expect(r.complete).toBe(true);
    expect(r.lengthM).toBe(9);
    expect(r.minClearanceM).toBe(2);
    expect(r.contacts.cell).toHaveLength(10);
    expect(r.firstBlocker).toBeNull();
    expect(r.intervals).toEqual([{ fromM: 0, toM: 9, state: 'clear', minClearanceM: 2, gaps: [] }]);
  });

  it('a 103 m ridge blocks by 1 m and is the first blocker', () => {
    const r = traceVisibility(request(surface(10, 1, (c) => (c === 4 || c === 7 ? 103 : 100)), [0.5, 0.5], [9.5, 0.5]));
    expect(r.status).toBe('blocked');
    expect(r.minClearanceM).toBe(-1);
    expect(r.firstBlocker).toEqual({ cell: 4, col: 4, row: 0, enterM: 3.5, exitM: 4.5, clearanceM: -1, obstructionM: 103 });
    expect(r.intervals.map((i) => [i.fromM, i.toM, i.state, i.minClearanceM])).toEqual([
      [0, 3.5, 'clear', 2], [3.5, 4.5, 'blocked', -1], [4.5, 6.5, 'clear', 2], [6.5, 7.5, 'blocked', -1], [7.5, 9, 'clear', 2],
    ]);
  });

  it('a 102 m tangent grazes', () => {
    const r = traceVisibility(request(surface(10, 1, (c) => (c === 4 ? 102 : 100)), [0.5, 0.5], [9.5, 0.5]));
    expect(r.status).toBe('grazing');
    expect(r.minClearanceM).toBe(0);
    expect(r.firstBlocker).toBeNull();
    expect(r.intervals[1]).toEqual({ fromM: 3.5, toM: 4.5, state: 'grazing', minClearanceM: 0, gaps: [] });
  });

  it('the tie tolerance is 0.000001 m either side', () => {
    // Offsets carry the difference: the grid itself stores 32-bit heights.
    const at = (offsetM: number): string => {
      const s = surface(3, 1, 100);
      return traceVisibility({ surface: s, start: { x: 0.5, y: 0.5, baseM: 100, offsetM }, end: { x: 2.5, y: 0.5, baseM: 100, offsetM } }).status;
    };
    expect(at(0)).toBe('grazing');
    expect(at(0.0000009)).toBe('grazing');
    expect(at(0.0000011)).toBe('clear');
    const below = traceVisibility({
      surface: surface(3, 1, 100), start: { x: 0.5, y: 0.5, baseM: 99.9999989, offsetM: 0 }, end: { x: 2.5, y: 0.5, baseM: 99.9999989, offsetM: 0 },
    });
    expect(below.status).toBe('blocked');
  });

  it('a roof blocks on the top surface and not on bare earth', () => {
    const line = [[0.5, 0.5], [9.5, 0.5]] as const;
    const top = surface(10, 1, (c) => (c >= 4 && c <= 5 ? 106 : 100));
    expect(traceVisibility(request(surface(10, 1, 100), [...line[0]], [...line[1]])).status).toBe('clear');
    const r = traceVisibility(request(top, [...line[0]], [...line[1]]));
    expect(r.status).toBe('blocked');
    expect(r.firstBlocker).toMatchObject({ cell: 4, clearanceM: -4 });
  });

  it('a missing strip leaves the result unknown and says which kind of gap', () => {
    const codes = [SUPPORT_MISSING, SUPPORT_INTERPOLATED, SUPPORT_MASKED];
    const names = ['missing', 'interpolated', 'masked'];
    codes.forEach((code, k) => {
      const s = surface(10, 1, 100);
      s.support[6] = code;
      const r = traceVisibility(request(s, [0.5, 0.5], [9.5, 0.5]));
      expect(r.status).toBe('unknown');
      expect(r.reason).toBe('gap');
      expect(r.complete).toBe(true);
      expect(r.intervals.map((i) => i.state)).toEqual(['clear', 'unknown', 'clear']);
      expect(r.intervals[1]).toEqual({ fromM: 5.5, toM: 6.5, state: 'unknown', minClearanceM: null, gaps: [names[k]] });
      expect(r.contacts.clearanceM[6]).toBeNaN();
    });
  });

  it('a blocker decides the result over a gap; a gap decides it over a tie', () => {
    const tops = [100, 100, 102, 100, 100, 100, 100, 103, 100, 100];
    const s = surface(10, 1, (c) => tops[c]!);
    s.support[4] = SUPPORT_MISSING;
    expect(traceVisibility(request(s, [0.5, 0.5], [9.5, 0.5])).status).toBe('blocked');
    s.heights[7] = 100;
    expect(traceVisibility(request(s, [0.5, 0.5], [9.5, 0.5])).status).toBe('unknown');
  });

  it('a height that is not a finite number is a missing cell', () => {
    const s = surface(5, 1, 100);
    s.heights[2] = Number.NaN;
    const r = traceVisibility(request(s, [0.5, 0.5], [4.5, 0.5]));
    expect(r.status).toBe('unknown');
    expect(r.intervals[1]!.gaps).toEqual(['missing']);
  });

  it('reversed endpoints give the same cells, clearances and result', () => {
    const s = surface(12, 9, (c, r) => 99 + ((c * 7 + r * 3) % 5) * 0.75);
    const a = { x: 0.3, y: 0.8, baseM: 100, offsetM: 1.5 };
    const b = { x: 11.1, y: 8.2, baseM: 103, offsetM: 0.5 };
    const there = traceVisibility({ surface: s, start: a, end: b });
    const back = traceVisibility({ surface: s, start: b, end: a });
    expect(back.status).toBe(there.status);
    expect(back.lengthM).toBeCloseTo(there.lengthM, 12);
    const row = (t: typeof there, flip: boolean) => Array.from(t.contacts.cell, (cell, i) => ({
      cell, state: t.contacts.state[i],
      enter: flip ? t.lengthM - t.contacts.exitM[i]! : t.contacts.enterM[i]!,
      clearance: t.contacts.clearanceM[i]!,
    })).sort((p, q) => p.cell - q.cell);
    const x = row(there, false);
    const y = row(back, true);
    expect(y.map((k) => [k.cell, k.state])).toEqual(x.map((k) => [k.cell, k.state]));
    y.forEach((k, i) => {
      expect(k.enter).toBeCloseTo(x[i]!.enter, 9);
      expect(k.clearance).toBeCloseTo(x[i]!.clearance, 9);
    });
  });
});

describe('edges and corners', () => {
  it('a ray along a shared edge reads the cells on both sides', () => {
    const s = surface(4, 2, (c, r) => (r === 1 && c === 2 ? 103 : 100));
    const r = traceVisibility(request(s, [0.5, 1], [3.5, 1]));
    expect([...r.contacts.cell].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(r.status).toBe('blocked');
    expect(r.firstBlocker).toMatchObject({ cell: 6, enterM: 1.5, exitM: 2.5 });
  });

  it('an exact corner crossing reads all four cells, grouped at one distance', () => {
    const s = surface(2, 2, 100);
    s.heights[1] = 103; // touched at the corner only
    const r = traceVisibility(request(s, [0, 0], [2, 2]));
    expect(Array.from(r.contacts.cell)).toEqual([0, 1, 2, 3]);
    const half = Math.SQRT2;
    for (const i of [1, 2]) {
      expect(r.contacts.enterM[i]).toBeCloseTo(half, 12);
      expect(r.contacts.exitM[i]).toBe(r.contacts.enterM[i]);
    }
    expect(r.contacts.enterM[3]).toBe(r.contacts.enterM[1]);
    expect(r.status).toBe('blocked');
    expect(r.firstBlocker!.cell).toBe(1);
    expect(r.intervals.map((i) => i.state)).toEqual(['clear', 'blocked', 'clear']);
    expect(r.intervals[1]!.fromM).toBe(r.intervals[1]!.toM);
  });

  it('a corner touch no worse than its neighbours adds no interval', () => {
    const r = traceVisibility(request(surface(3, 3, 100), [0, 0], [3, 3]));
    expect(r.contacts.cell).toHaveLength(7);
    expect(r.intervals).toHaveLength(1);
  });

  it('of two cells entered together the lower clearance is the first blocker', () => {
    const tops = [[100, 100, 103, 100], [100, 100, 105, 100]];
    const s = surface(4, 2, (c, r) => tops[r]![c]!);
    expect(traceVisibility(request(s, [0.5, 1], [3.5, 1])).firstBlocker).toMatchObject({ cell: 6, clearanceM: -3 });
  });

  it('a line on the outer edge reads only the cells inside the grid', () => {
    const r = traceVisibility(request(surface(3, 2, 100), [0, 0], [3, 0]));
    expect(Array.from(r.contacts.cell)).toEqual([0, 1, 2]);
  });

  it('an endpoint 0.0000005 m off an edge counts as on it', () => {
    const r = traceVisibility(request(surface(4, 2, 100), [0.5, 1 + 5e-7], [3.5, 1 - 5e-7]));
    expect(r.contacts.cell).toHaveLength(8);
  });
});

describe('units and bases', () => {
  it('a grid in feet is read in metres', () => {
    const ft = 0.3048;
    const s = surface(10, 1, (c) => (c === 4 ? 330 : 320), { cellSize: 10, originX: 5000, originY: 200, horizontalToMetres: ft, verticalToMetres: ft });
    const baseM = baseElevation(s, 5005, 205)!;
    expect(baseM).toBeCloseTo(320 * ft, 12);
    const r = traceVisibility({ surface: s, start: { x: 5005, y: 205, baseM, offsetM: 2 }, end: { x: 5095, y: 205, baseM, offsetM: 2 } });
    expect(r.lengthM).toBeCloseTo(90 * ft, 12);
    expect(r.firstBlocker!.clearanceM).toBeCloseTo(2 - 10 * ft, 9);
    expect(r.firstBlocker!.enterM).toBeCloseTo(35 * ft, 9);
  });

  it('a base is the measured height of the cell under the point, and null elsewhere', () => {
    const s = surface(3, 1, (c) => 100 + c);
    s.support[1] = SUPPORT_INTERPOLATED;
    expect(baseElevation(s, 0.2, 0.5)).toBe(100);
    expect(baseElevation(s, 1.2, 0.5)).toBeNull();
    expect(baseElevation(s, 3, 1)).toBe(102); // the grid's far corner belongs to its last cell
    expect(baseElevation(s, 3.1, 0.5)).toBeNull();
    expect(baseElevation(s, -0.1, 0.5)).toBeNull();
  });

  it('a missing base leaves the result unknown and traces nothing', () => {
    const s = surface(5, 1, 100);
    const r = traceVisibility({ surface: s, start: { x: 0.5, y: 0.5, baseM: null, offsetM: 2 }, end: { x: 4.5, y: 0.5, baseM: 100, offsetM: 2 } });
    expect(r).toMatchObject({ status: 'unknown', reason: 'start-base', complete: false, startZM: null, endZM: 102, minClearanceM: null, firstBlocker: null });
    expect(r.contacts.cell).toHaveLength(0);
    expect(r.intervals).toEqual([{ fromM: 0, toM: 4, state: 'unknown', minClearanceM: null, gaps: ['unread'] }]);
    const e = traceVisibility({ surface: s, start: { x: 0.5, y: 0.5, baseM: 100, offsetM: 2 }, end: { x: 4.5, y: 0.5, baseM: null, offsetM: 2 } });
    expect(e.reason).toBe('end-base');
  });

  it('a surface that leaves returns out is never reported clear', () => {
    const line = [[0.5, 0.5], [9.5, 0.5]] as const;
    const clear = traceVisibility(request(surface(10, 1, 100), [...line[0]], [...line[1]], { surfaceLimited: true }));
    expect(clear).toMatchObject({ status: 'unknown', reason: 'surface-limited', complete: true, minClearanceM: 2 });
    expect(clear.intervals.map((i) => i.state)).toEqual(['clear']);
    const blocked = traceVisibility(request(surface(10, 1, (c) => (c === 3 ? 104 : 100)), [...line[0]], [...line[1]], { surfaceLimited: true }));
    expect(blocked.status).toBe('blocked');
  });
});

describe('ends', () => {
  it('a base that may be too low never gives blocked or grazing', () => {
    const over = (z: number, more: Partial<VisibilityRequest> = {}) => traceVisibility(request(surface(10, 1, (c) => (c === 3 ? z : 100)), [0.5, 0.5], [9.5, 0.5], { baseMayBeLow: true, ...more }));
    expect(over(103)).toMatchObject({ status: 'unknown', reason: 'base-limited', firstBlocker: { cell: 3, clearanceM: -1 } });
    expect(over(102)).toMatchObject({ status: 'unknown', reason: 'base-limited', firstBlocker: null });
    expect(over(100)).toMatchObject({ status: 'clear', reason: null });
    expect(over(100, { surfaceLimited: true }).reason).toBe('surface-limited');
    expect(over(100, { cellCap: 5 }).reason).toBe('cap');
  });

  it('a base on a shared edge reads the cell that starts there, at every edge the trace snaps to', () => {
    const s = surface(200, 1, (c) => 100 + c, { cellSize: 0.1, originX: 0.05, originY: 0 });
    const wrong: number[] = [];
    for (let k = 1; k <= 199; k++) if (baseElevation(s, 0.05 + k * 0.1, 0.05) !== 100 + k) wrong.push(k);
    expect(wrong).toEqual([]);
    expect(baseElevation(s, 0.05 + 7 * 0.1 - 0.00001, 0.05)).toBe(106);
    expect(baseElevation(s, 0.05 + 200 * 0.1, 0.05)).toBe(299); // the grid's far edge reads the last cell
  });
});

describe('refused input', () => {
  const ok = request(surface(5, 5, 100), [0.5, 0.5], [4.5, 4.5]);
  const bad: [string, VisibilityRequest][] = [
    ['equal endpoints', { ...ok, end: { ...ok.end, x: 0.5, y: 0.5 } }],
    ['an endpoint outside the grid', { ...ok, end: { ...ok.end, x: 5.5 } }],
    ['a coordinate that is not a number', { ...ok, start: { ...ok.start, x: Number.NaN } }],
    ['a negative offset', { ...ok, start: { ...ok.start, offsetM: -0.1 } }],
    ['an infinite offset', { ...ok, end: { ...ok.end, offsetM: Infinity } }],
    ['a zero cell size', { ...ok, surface: { ...ok.surface, cellSize: 0 } }],
    ['a unit scale that is not positive', { ...ok, surface: { ...ok.surface, verticalToMetres: 0 } }],
    ['a height array of the wrong length', { ...ok, surface: { ...ok.surface, heights: new Float32Array(3) } }],
  ];
  it.each(bad)('%s', (_name, r) => { expect(() => traceVisibility(r)).toThrow(RangeError); });
});

describe('the cell cap', () => {
  it('is one million cells', () => { expect(VISIBILITY_CELL_CAP).toBe(1_000_000); });

  it('reads exactly one million cells and stays complete', () => {
    const n = VISIBILITY_CELL_CAP;
    const r = traceVisibility(request(surface(n, 1, 100), [0.5, 0.5], [n - 0.5, 0.5]));
    expect(r.contacts.cell).toHaveLength(n);
    expect(r).toMatchObject({ status: 'clear', complete: true, reason: null });
  });

  it('stops past one million and reports an incomplete result', () => {
    const n = VISIBILITY_CELL_CAP + 1;
    const s = surface(n, 1, 100);
    const r = traceVisibility(request(s, [0.5, 0.5], [n - 0.5, 0.5]));
    expect(r.contacts.cell).toHaveLength(VISIBILITY_CELL_CAP);
    expect(r).toMatchObject({ status: 'unknown', reason: 'cap', complete: false });
    expect(r.intervals).toHaveLength(2);
    expect(r.intervals[1]).toEqual({ fromM: expect.closeTo(n - 1.5, 6), toM: n - 1, state: 'unknown', minClearanceM: null, gaps: ['unread'] });
    s.heights[10] = 110;
    expect(traceVisibility(request(s, [0.5, 0.5], [n - 0.5, 0.5]))).toMatchObject({ status: 'blocked', complete: false });
  });

  it('counts both sides of a shared edge', () => {
    const r = traceVisibility(request(surface(100, 2, 100), [0.5, 1], [99.5, 1], { cellCap: 101 }));
    expect(r.complete).toBe(false);
    expect(r.contacts.cell).toHaveLength(100);
  });
});

describe('agreement with an exhaustive reference', () => {
  const SEED = 20261223;
  const CASES = 4000;

  function randomCase(random: () => number, k: number): OracleCase {
    const int = (n: number): number => Math.floor(random() * n);
    const cols = 1 + int(12);
    const rows = 1 + int(12);
    // A quarter each: any position, on the lattice, along one grid line, on an exact diagonal.
    const kind = k % 4;
    const step = kind === 0 ? 1 : 4;
    const pick = (n: number): number => int((n * 4) / step + 1) * step;
    let start: [number, number] = [pick(cols), pick(rows)];
    let end: [number, number] = [pick(cols), pick(rows)];
    if (kind === 2) {
      if (random() < 0.5) end = [end[0], start[1]];
      else end = [start[0], end[1]];
    }
    if (kind === 3) {
      const reach = Math.min(cols * 4 - start[0], rows * 4 - start[1]);
      end = [start[0] + reach, start[1] + reach];
    }
    if (start[0] === end[0] && start[1] === end[1]) { start = [0, 0]; end = [cols * 4, rows * 4]; }
    if (random() < 0.5) [start, end] = [end, start];
    const top8 = Array.from({ length: cols * rows }, () => (random() < 0.06 ? null : 800 + int(24) - 12));
    const high = random() < 0.4 ? 14 : 0;
    return { cols, rows, start, end, startZ8: 800 + int(12) + high, endZ8: 800 + int(12) + high, top8 };
  }

  /** Trace one case, compare everything with the reference, and return the reference. */
  function compareCase(c: OracleCase, k: number, way: string): ReturnType<typeof exhaustiveVisibility> {
    const want = exhaustiveVisibility(c);
    // Half the cases sit on an offset origin in international feet with 2.5-unit cells.
    const scaled = k % 8 >= 4;
    const unit = scaled ? 0.3048 : 1;
    const cell = scaled ? 2.5 : 1;
    const [ox, oy] = scaled ? [1234.5, -77.25] : [0, 0];
    const heights = new Float32Array(c.top8.length);
    const support = new Uint8Array(c.top8.length);
    c.top8.forEach((t, i) => {
      heights[i] = t === null ? 100 : t / 8;
      support[i] = t === null ? [SUPPORT_MISSING, SUPPORT_INTERPOLATED, SUPPORT_MASKED][i % 3]! : SUPPORT_MEASURED;
    });
    const at = (p: readonly [number, number], z8: number) => ({ x: ox + (p[0] / 4) * cell, y: oy + (p[1] / 4) * cell, baseM: (z8 / 8) * unit, offsetM: 0 });
    const got = traceVisibility({
      surface: { cols: c.cols, rows: c.rows, cellSize: cell, originX: ox, originY: oy, horizontalToMetres: unit, verticalToMetres: unit, heights, support },
      start: at(c.start, c.startZ8), end: at(c.end, c.endZ8),
    });
    const label = `case ${k} ${way}: ${JSON.stringify(c)}`;
    const order = Array.from(got.contacts.cell, (_, i) => i).sort((a, b) => got.contacts.cell[a]! - got.contacts.cell[b]!);
    expect(order.map((i) => [got.contacts.cell[i], visibilityState(got.contacts.state[i]!)]), label)
      .toEqual(want.contacts.map((w) => [w.cell, w.state]));
    order.forEach((i, j) => {
      const w = want.contacts[j]!;
      expect(Math.abs(got.contacts.enterM[i]! / got.lengthM - w.enter.n / w.enter.d), label).toBeLessThan(1e-9);
      expect(Math.abs(got.contacts.exitM[i]! / got.lengthM - w.exit.n / w.exit.d), label).toBeLessThan(1e-9);
      if (w.clearance === null) expect(got.contacts.clearanceM[i], label).toBeNaN();
      else expect(Math.abs(got.contacts.clearanceM[i]! - w.clearance * unit), label).toBeLessThan(1e-9);
    });
    for (let i = 1; i < got.contacts.cell.length; i++) expect(got.contacts.enterM[i]!, label).toBeGreaterThanOrEqual(got.contacts.enterM[i - 1]!);
    expect(got.status, label).toBe(want.status);
    expect(got.firstBlocker?.cell ?? null, label).toBe(want.firstBlocker);
    for (const p of want.pieces) {
      const m = p.mid * got.lengthM;
      const over = got.intervals.filter((i) => i.fromM < m && m < i.toM);
      expect(over.map((i) => i.state), label).toEqual([p.state]);
    }
    return want;
  }

  it(`reads the same cells, entries, states and result on ${CASES} grids in both directions (seed ${SEED})`, () => {
    const random = mulberry32(SEED);
    const seen: Record<string, number> = {};
    const count = (what: string, when: boolean): void => { seen[what] = (seen[what] ?? 0) + (when ? 1 : 0); };
    for (let k = 0; k < CASES; k++) {
      const c = randomCase(random, k);
      const want = compareCase(c, k, 'forward');
      const back = compareCase({ ...c, start: c.end, end: c.start, startZ8: c.endZ8, endZ8: c.startZ8 }, k, 'reversed');
      expect(back.status, `case ${k}`).toBe(want.status);
      count(want.status, true);
      count('corner touch', want.contacts.some((w) => w.enter.n * w.exit.d === w.exit.n * w.enter.d));
      const along = (i: 0 | 1, n: number): boolean => c.start[i] === c.end[i] && c.start[i] % 4 === 0 && c.start[i] > 0 && c.start[i] < n * 4;
      count('shared edge', along(0, c.cols) || along(1, c.rows));
      count('masked or missing cell', want.contacts.some((w) => w.clearance === null));
    }
    // Every result and every kind of crossing occurs, so the agreement is not over one outcome.
    for (const s of ['clear', 'grazing', 'unknown', 'blocked', 'corner touch', 'shared edge', 'masked or missing cell']) expect(seen[s] ?? 0, s).toBeGreaterThan(20);
  });

  it('the exact corner and shared-edge cases really occur in the reference', () => {
    const r = exhaustiveVisibility({ cols: 2, rows: 2, start: [0, 0], end: [8, 8], startZ8: 816, endZ8: 816, top8: [800, 824, 800, 800] });
    expect(r.contacts.map((c) => c.cell)).toEqual([0, 1, 2, 3]);
    expect(r).toMatchObject({ status: 'blocked', firstBlocker: 1 });
  });
});

it('contact states read as words', () => {
  const s = surface(4, 1, (c) => [100, 102, 103, 100][c]!);
  s.support[3] = SUPPORT_MISSING;
  expect(states(traceVisibility(request(s, [0.5, 0.5], [3.5, 0.5])))).toEqual(['clear', 'grazing', 'blocked', 'unknown']);
});
