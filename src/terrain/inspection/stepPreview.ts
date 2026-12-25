/**
 * stepPreview.ts: an optional search for sudden height steps and single high or
 * low cells between measured terrain cells.
 *
 * A step is the edge between the middle two of four measured cells in a line
 * whose height difference is over a floor and over a multiple of the larger
 * difference beside it. Edges next to each other on one grid break form a run.
 * A single cell is judged by the spike test of the ground core against its
 * eight measured neighbours.
 *
 * The caller states both thresholds; there is no default. The search changes no
 * height. A terrace, a wall or a kerb gives the same candidates as an error in
 * the data.
 *
 * Pure: no DOM, no three.js.
 */
import { isolatedCells, type IsolatedCell } from '../ground/isolatedCells';
import { LIVE_SUPPORT } from '../ground/supportMasks';

export interface StepThresholds {
  /** Height difference in metres a candidate must be over. */
  readonly floorM: number;
  /** Multiple of the larger neighbouring difference a step must be over. */
  readonly ratio: number;
}

export interface StepGrid {
  readonly z: Float32Array;
  readonly coverage: Uint8Array;
  readonly selection: Uint8Array | null;
  readonly cols: number;
  readonly rows: number;
  /** Metres per unit of the heights. */
  readonly verticalUnitToMetres: number;
}

/**
 * Edges in line on one grid break. On axis `east` the heights change from west
 * to east: `at` is the column west of the break and `from` to `to` are rows. On
 * axis `north` they change from south to north: `at` is the row south of the
 * break and `from` to `to` are columns.
 */
export interface StepRun {
  readonly axis: 'east' | 'north';
  readonly at: number;
  readonly from: number;
  readonly to: number;
  readonly edges: number;
  /** Smallest and largest height change across the run in metres, east or north side minus the other. */
  readonly minChangeM: number;
  readonly maxChangeM: number;
}

export interface StepPreview {
  readonly thresholds: StepThresholds;
  readonly edges: number;
  readonly runs: readonly StepRun[];
  readonly cells: readonly IsolatedCell[];
}

/** Why the search cannot run with these values, or null. */
export function stepThresholdProblem(t: { readonly floorM: number; readonly ratio: number }): string | null {
  if (!Number.isFinite(t.floorM) || t.floorM <= 0) return 'Enter a height floor above 0 m.';
  if (!Number.isFinite(t.ratio) || t.ratio < 1) return 'Enter a ratio of 1 or more.';
  return null;
}

export function findSteps(grid: StepGrid, thresholds: StepThresholds): StepPreview {
  const problem = stepThresholdProblem(thresholds);
  if (problem) throw new RangeError(problem);
  const { cols, rows, z, verticalUnitToMetres: factor } = grid;
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError('The vertical unit has no known size in metres.');
  const measured = new Uint8Array(cols * rows);
  for (let i = 0; i < measured.length; i++) {
    if (grid.coverage[i] === LIVE_SUPPORT.measured && Number.isFinite(z[i]) && (grid.selection === null || grid.selection[i] === 1)) measured[i] = 1;
  }
  const { floorM, ratio } = thresholds;
  const runs: StepRun[] = [];
  let edges = 0;
  /** `lines` breaks to scan along `step`; `length` cells across them along `across`. */
  const scan = (axis: StepRun['axis'], breaks: number, step: number, length: number, across: number): void => {
    for (let at = 1; at <= breaks - 3; at++) {
      let run: { from: number; min: number; max: number } | null = null;
      const close = (to: number): void => {
        if (!run) return;
        runs.push({ axis, at, from: run.from, to, edges: to - run.from + 1, minChangeM: run.min, maxChangeM: run.max });
        run = null;
      };
      for (let k = 0; k < length; k++) {
        const b = at * step + k * across;
        const a = b - step;
        const c = b + step;
        const d = c + step;
        const change = (z[c]! - z[b]!) * factor;
        const beside = Math.max(Math.abs(z[b]! - z[a]!), Math.abs(z[d]! - z[c]!)) * factor;
        const hit = measured[a] === 1 && measured[b] === 1 && measured[c] === 1 && measured[d] === 1
          && Math.abs(change) > floorM && Math.abs(change) > ratio * beside;
        if (!hit) {
          close(k - 1);
          continue;
        }
        edges++;
        run = run ? { from: run.from, min: Math.min(run.min, change), max: Math.max(run.max, change) } : { from: k, min: change, max: change };
      }
      close(length - 1);
    }
  };
  scan('east', cols, 1, rows, cols);
  scan('north', rows, cols, cols, 1);
  const cells = isolatedCells(z, measured, cols, rows, { floorM, verticalUnitToMetres: factor });
  return { thresholds: { floorM, ratio }, edges, runs, cells };
}
