/**
 * Groups of flagged terrain cells, the profile line proposed through one, and
 * the optional step search.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATTENTION_REASON_CODE as RC } from '../src/terrain/export/demAttention';
import { filterGroups, groupAt, groupAttention, inspectedMask, type GroupTable } from '../src/terrain/inspection/attentionGroups';
import { cellAt, groupSection, sectionProblem, stepCell, stepSection } from '../src/terrain/inspection/section';
import { STEP_PREVIEW_METHOD } from '../src/terrain/inspection/saveFinding';
import { findSteps, stepThresholdProblem, type StepGrid } from '../src/terrain/inspection/stepPreview';

const all = (t: GroupTable) => Array.from({ length: t.count }, (_, k) => groupAt(t, k));

/** Rows are written south first. Each cell is `level` + reason letter, or `.` for level 0. */
function drawn(lines: readonly string[], over: { coverage?: Uint8Array; residual?: Float32Array; selection?: Uint8Array; z?: Float32Array } = {}) {
  const cells = lines.map((l) => l.trim().split(/\s+/));
  const rows = cells.length;
  const cols = cells[0]!.length;
  const n = cols * rows;
  const level = new Uint8Array(n);
  const reason = new Uint8Array(n);
  const codes: Record<string, number> = { i: RC.LONG_INTERPOLATION, s: RC.LOW_SUPPORT, r: RC.RECONSTRUCTION_RESIDUAL, u: RC.UNRESOLVED };
  cells.flat().forEach((t, k) => {
    if (t === '.') return;
    level[k] = t === '?u' ? 255 : Number(t[0]);
    reason[k] = codes[t[1]!]!;
  });
  const coverage = over.coverage ?? new Uint8Array(n).fill(2);
  const mask = inspectedMask(coverage, over.z ?? new Float32Array(n), over.selection ?? null);
  return { cols, rows, ...groupAttention({ level, reason }, { cols, rows, coverage, residual: over.residual ?? new Float32Array(n).fill(NaN) }, mask) };
}

describe('groups of flagged cells', () => {
  it('join along edges and not at corners', () => {
    const g = drawn(['1s . 1s', '. 1s .', '1s 1s .']);
    expect(all(g.table).map((x) => [x.key, x.cells])).toEqual([[4, 3], [0, 1], [2, 1]]);
    expect([...g.labels]).toEqual([2, 0, 3, 0, 1, 0, 1, 1, 0]);
  });

  it('keep neighbours with another reason apart', () => {
    const g = drawn(['1s 1i 1s']);
    expect(all(g.table).map((x) => [x.key, x.reason])).toEqual([[0, RC.LOW_SUPPORT], [1, RC.LONG_INTERPOLATION], [2, RC.LOW_SUPPORT]]);
  });

  it('leave cells with no level out', () => {
    const g = drawn(['1s ?u 1s', '?u ?u ?u']);
    expect(all(g.table).map((x) => x.key)).toEqual([0, 2]);
    expect(g.labels[1]).toBe(0);
  });

  it('report bounds, counts, the highest level and the largest residual', () => {
    const coverage = Uint8Array.of(2, 1, 2, 2, 2, 1, 2, 2);
    const residual = Float32Array.of(NaN, NaN, 0.25, 9, NaN, NaN, 0.5, 9);
    const g = drawn(['. 1s 2s .', '. 1s 3s .'], { coverage, residual });
    expect(all(g.table)).toEqual([{
      key: 1, focus: 6, bounds: [1, 0, 2, 1], reason: RC.LOW_SUPPORT, levelCounts: [2, 1, 1], peak: 3, cells: 4, measured: 2, interpolated: 2, maxResidual: 0.5,
    }]);
  });

  it('take the lowest index among the cells at the highest level as the focus', () => {
    const g = drawn(['1s 1s 1s', '1s 3s 3s', '3s 1s 1s']);
    expect(groupAt(g.table, 0)).toMatchObject({ key: 0, focus: 4 });
  });

  it('are ordered by highest level, then size, then key', () => {
    const g = drawn(['1s 1s 1s . 2s', '. . . . .', '2s . 3s . 2i', '. . . . 2i']);
    expect(all(g.table).map((x) => x.key)).toEqual([12, 14, 4, 10, 0]);
  });

  it('follow a long winding group', () => {
    const across = new Array<string>(20).fill('1s').join(' ');
    const [atEnd, atStart] = [19, 0].map((at) => Array.from({ length: 20 }, (_, c) => (c === at ? '1s' : '.')).join(' '));
    const lines = [across, atEnd!, across, atStart!, across, atEnd!, across, atStart!, across];
    const g = drawn(lines);
    expect(g.table.count).toBe(1);
    expect(groupAt(g.table, 0)).toMatchObject({ key: 0, bounds: [0, 0, 19, 8], cells: 5 * 20 + 4 });
  });

  it('use only cells with a written height inside the selected area', () => {
    const z = Float32Array.of(1, NaN, 1, 1);
    const g = drawn(['1s 1s 1s 1s'], { z, selection: Uint8Array.of(1, 1, 1, 0) });
    expect(all(g.table).map((x) => [x.key, x.cells])).toEqual([[0, 1], [2, 1]]);
  });

  it('a filter hides groups and changes none', () => {
    const g = drawn(['1s . 2i . 3s']);
    const before = [...g.table.ints];
    expect(filterGroups(g.table, { minPeak: 1, reason: null })).toEqual([0, 1, 2]);
    expect(filterGroups(g.table, { minPeak: 2, reason: null })).toEqual([0, 1]);
    expect(filterGroups(g.table, { minPeak: 1, reason: RC.LOW_SUPPORT })).toEqual([0, 2]);
    expect([...g.table.ints]).toEqual(before);
    expect(() => groupAt(g.table, 3)).toThrow(/no group/);
  });
});

describe('the proposed profile line', () => {
  const grid = { cols: 20, rows: 12 };
  const at = (c: number, r: number): number => r * 20 + c;
  it.each([
    ['a tall group: east to west', [5, 2, 6, 9], at(6, 4), { from: [3, 4], to: [8, 4] }],
    ['a wide group: south to north', [5, 4, 12, 5], at(7, 5), { from: [7, 2], to: [7, 7] }],
    ['equal sides: east to west', [5, 4, 6, 5], at(5, 5), { from: [3, 5], to: [8, 5] }],
    ['the grid edge clips it', [0, 0, 0, 3], at(0, 1), { from: [0, 1], to: [2, 1] }],
  ] as const)('%s', (_n, bounds, focus, want) => {
    expect(groupSection({ bounds, focus }, grid)).toEqual(want);
  });

  it('crosses a step at the middle of its run', () => {
    const run = { axis: 'east', at: 9, from: 2, to: 7, edges: 6, minChangeM: 1, maxChangeM: 1 } as const;
    expect(stepCell(run)).toEqual([9, 4]);
    expect(stepSection(run, grid)).toEqual({ from: [7, 4], to: [12, 4] });
    expect(stepSection({ ...run, axis: 'north', at: 5 }, grid)).toEqual({ from: [4, 3], to: [4, 8] });
  });

  it('names why two ends cannot be used', () => {
    expect(sectionProblem({ from: [0, 0], to: [1, 0] }, grid)).toBeNull();
    expect(sectionProblem({ from: [0, 0], to: [20, 0] }, grid)).toMatch(/Columns run from 0 to 19/);
    expect(sectionProblem({ from: [0.5, 0], to: [2, 0] }, grid)).toMatch(/Columns run/);
    expect(sectionProblem({ from: [3, 3], to: [3, 3] }, grid)).toMatch(/same cell/);
    expect(cellAt(at(6, 4), 20)).toEqual([6, 4]);
  });
});

const FIXTURES = join('validation', 'cross-implementation', 'raster-matrix', 'fixtures');

/** An ASCII grid, with its rows put south first. */
function ascii(name: string): StepGrid {
  const lines = readFileSync(join(FIXTURES, name), 'utf8').trim().split('\n');
  const head = new Map(lines.slice(0, 6).map((l) => l.trim().split(/\s+/) as [string, string]));
  const cols = Number(head.get('ncols'));
  const rows = Number(head.get('nrows'));
  const noData = Number(head.get('NODATA_value'));
  const z = new Float32Array(cols * rows);
  const coverage = new Uint8Array(cols * rows);
  lines.slice(6).forEach((l, r) => l.trim().split(/\s+/).forEach((t, c) => {
    const i = (rows - 1 - r) * cols + c;
    const v = Number(t);
    z[i] = v === noData ? NaN : v;
    coverage[i] = v === noData ? 0 : 2;
  }));
  return { z, coverage, selection: null, cols, rows, verticalUnitToMetres: 1 };
}

describe('the step search', () => {
  const T = { floorM: 0.5, ratio: 5 };
  /** Index of (column, file row); file rows run from the north. */
  const cell = (g: StepGrid, col: number, row: number): number => (g.rows - 1 - row) * g.cols + col;

  it('is a method of its own', () => {
    expect(STEP_PREVIEW_METHOD).toEqual({ id: 'olv.terrain.step-preview', version: 1 });
  });

  it('finds 336 edges in seven runs on the terrace, and nothing on the other 23 grids', () => {
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith('.asc'));
    expect(files).toHaveLength(24);
    const found: Record<string, [number, number, number]> = {};
    for (const f of files) {
      const g = ascii(f);
      const before = g.z.slice();
      const p = findSteps(g, T);
      expect(g.z, f).toEqual(before);
      if (p.edges + p.cells.length > 0) found[f] = [p.edges, p.runs.length, p.cells.length];
    }
    expect(found).toEqual({ 'terrace-step.asc': [336, 7, 0] });
  });

  it('finds one 48-edge run where columns 32 to 63 are 1 m higher', () => {
    const g = ascii('flat-plane.asc');
    expect([g.cols, g.rows]).toEqual([64, 48]);
    for (let r = 0; r < 48; r++) for (let c = 32; c < 64; c++) g.z[cell(g, c, r)]! += 1;
    const p = findSteps(g, T);
    expect(p).toEqual({ thresholds: T, edges: 48, runs: [{ axis: 'east', at: 31, from: 0, to: 47, edges: 48, minChangeM: 1, maxChangeM: 1 }], cells: [] });
  });

  it('finds the two single cells and no step', () => {
    const g = ascii('flat-plane.asc');
    const high = cell(g, 9, 10);
    const low = cell(g, 22, 22);
    g.z[high]! += 2;
    g.z[low]! -= 2;
    const before = g.z.slice();
    const p = findSteps(g, T);
    expect(p.edges).toBe(0);
    expect(p.cells).toEqual([{ cell: low, offsetM: -2 }, { cell: high, offsetM: 2 }]);
    expect(g.z).toEqual(before);
  });

  it('finds nothing across a column without data', () => {
    const g = ascii('flat-plane.asc');
    for (let r = 0; r < 48; r++) {
      g.z[cell(g, 25, r)] = NaN;
      g.coverage[cell(g, 25, r)] = 0;
    }
    expect(findSteps(g, T)).toEqual({ thresholds: T, edges: 0, runs: [], cells: [] });
  });

  const line = (z: number[], over: Partial<StepGrid> = {}): StepGrid => ({
    z: Float32Array.from(z), coverage: new Uint8Array(z.length).fill(2), selection: null, cols: z.length, rows: 1, verticalUnitToMetres: 1, ...over,
  });
  it('needs a change over the floor and over the ratio, not equal to them', () => {
    const edges = (z: number[], t = T, over = {}): number => findSteps(line(z, over), t).edges;
    expect(edges([0, 0, 0.5, 0.5])).toBe(0);
    expect(edges([0, 0, 0.75, 0.75])).toBe(1);
    expect(edges([0, 0.25, 1.5, 1.5])).toBe(0);
    expect(edges([0, 0.25, 1.75, 1.75])).toBe(1);
    expect(edges([0, 0, 1.5, 1.5], T, { verticalUnitToMetres: 0.3048 })).toBe(0);
    expect(edges([0, 0, 2, 2], T, { verticalUnitToMetres: 0.3048 })).toBe(1);
  });
  it('uses measured cells of the selected area only', () => {
    expect(findSteps(line([0, 0, 1, 1], { coverage: Uint8Array.of(2, 2, 2, 1) }), T).edges).toBe(0);
    expect(findSteps(line([0, 0, 1, 1], { selection: Uint8Array.of(0, 1, 1, 1) }), T).edges).toBe(0);
  });
  it('splits a run at a gap and runs along both axes', () => {
    const cols = 5;
    const z = new Float32Array(25);
    for (let c = 0; c < cols; c++) for (let r = 2; r < 5; r++) z[r * cols + c] = -3;
    const coverage = new Uint8Array(25).fill(2);
    coverage[2 * cols + 2] = 1;
    const p = findSteps({ z, coverage, selection: null, cols, rows: 5, verticalUnitToMetres: 1 }, T);
    expect(p.runs.map((r) => [r.axis, r.at, r.from, r.to, r.minChangeM])).toEqual([['north', 1, 0, 1, -3], ['north', 1, 3, 4, -3]]);
  });

  it('has no default thresholds and refuses ones that cannot be used', () => {
    expect(stepThresholdProblem({ floorM: 0, ratio: 5 })).toMatch(/floor/);
    expect(stepThresholdProblem({ floorM: NaN, ratio: 5 })).toMatch(/floor/);
    expect(stepThresholdProblem({ floorM: 0.5, ratio: 0.9 })).toMatch(/ratio/);
    expect(stepThresholdProblem(T)).toBeNull();
    expect(() => findSteps(line([0, 0, 1, 1]), { floorM: -1, ratio: 5 })).toThrow(/floor/);
    expect(() => findSteps(line([0, 0, 1, 1], { verticalUnitToMetres: NaN }), T)).toThrow(/vertical unit/);
  });
});
