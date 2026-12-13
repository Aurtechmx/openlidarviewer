/**
 * planFrame.ts
 *
 * The plan frame of the returns a run read: their bounds, the grid a run with
 * no ground still needs for its tops, and the cells that hold returns and
 * ground (`groundEvidence.ts`).
 *
 * Pure: no DOM, no three.js, no I/O.
 */

import type { TerrainPoint } from '../TerrainContracts';
import type { GroundEvidence } from '../groundEvidence';
import type { GridExtent, GroundFilterResult, VerticalAxis } from './groundFilter';
import { axisGetters } from './axisGetters';

/** Plan bounds of the finite points, or null when there are none. */
export function finitePlanBounds(points: ReadonlyArray<TerrainPoint>, axis: VerticalAxis): GridExtent | null {
  const { getH1, getH2, getV } = axisGetters(axis);
  let minH1 = Infinity, minH2 = Infinity, maxH1 = -Infinity, maxH2 = -Infinity;
  for (const p of points) {
    const h1 = getH1(p), h2 = getH2(p);
    if (!Number.isFinite(h1) || !Number.isFinite(h2) || !Number.isFinite(getV(p))) continue;
    if (h1 < minH1) minH1 = h1;
    if (h2 < minH2) minH2 = h2;
    if (h1 > maxH1) maxH1 = h1;
    if (h2 > maxH2) maxH2 = h2;
  }
  return minH1 <= maxH1 ? { minH1, minH2, maxH1, maxH2 } : null;
}

/**
 * A ground result with no ground in it, put on a real grid. With no ground
 * candidate the filter has no frame, so the tops would have no grid either;
 * this gives both the plan bounds of the points read, or the run's own extent.
 */
export function frameGroundless(gf: GroundFilterResult, extent: GridExtent | null, cellSizeM: number): GroundFilterResult {
  if (gf.cols > 0 || !extent) return gf;
  const cols = Math.max(1, Math.floor((extent.maxH1 - extent.minH1) / cellSizeM) + 1);
  const rows = Math.max(1, Math.floor((extent.maxH2 - extent.minH2) / cellSizeM) + 1);
  const n = cols * rows;
  return {
    ...gf, cols, rows, cellSizeM, originH1: extent.minH1, originH2: extent.minH2,
    groundSurface: new Float32Array(n).fill(Number.NaN), hadData: new Uint8Array(n), objectCells: new Uint8Array(n),
  };
}

/** Largest grid held as a bitmap; a wider one (a stray outlier) uses a set. */
const BITMAP_CELLS = 1 << 26;

function cellSet(cells: number): { add(i: number): void; has(i: number): boolean } {
  if (cells > BITMAP_CELLS) return new Set<number>();
  const bits = new Uint8Array(cells);
  return { add: (i) => { bits[i] = 1; }, has: (i) => bits[i] === 1 };
}

export function measureGroundEvidence(
  points: ReadonlyArray<TerrainPoint>,
  classes: ArrayLike<number> | undefined,
  ground: ReadonlyArray<TerrainPoint>,
  isGround: ArrayLike<number>,
  opts: { readonly axis: VerticalAxis; readonly cellSize: number; readonly cellMetres: number | null; readonly sampled: boolean; readonly groundInside?: ArrayLike<number> },
): GroundEvidence {
  const { getH1, getH2, getV } = axisGetters(opts.axis);
  const bounds = finitePlanBounds(points, opts.axis);
  const base = { cellSize: opts.cellSize, cellMetres: opts.cellMetres, sampled: opts.sampled };
  if (!bounds) return { returns: 0, class2Returns: null, unclassifiedReturns: null, occupiedCells: 0, groundCells: 0, ...base };
  const cols = Math.floor((bounds.maxH1 - bounds.minH1) / opts.cellSize) + 1;
  const rows = Math.floor((bounds.maxH2 - bounds.minH2) / opts.cellSize) + 1;
  const cellOf = (p: TerrainPoint): number =>
    Math.floor((getH2(p) - bounds.minH2) / opts.cellSize) * cols + Math.floor((getH1(p) - bounds.minH1) / opts.cellSize);
  const cls = classes?.length === points.length ? classes : undefined;
  const occupied = cellSet(cols * rows);
  let returns = 0, class2 = 0, unclassified = 0, occupiedCells = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Number.isFinite(getH1(p)) || !Number.isFinite(getH2(p)) || !Number.isFinite(getV(p))) continue;
    returns++;
    if (cls) {
      if (cls[i] === 2) class2++;
      else if (cls[i] === 0 || cls[i] === 1) unclassified++;
    }
    const c = cellOf(p);
    if (!occupied.has(c)) { occupied.add(c); occupiedCells++; }
  }
  const supported = cellSet(cols * rows);
  let groundCells = 0;
  for (let i = 0; i < ground.length; i++) {
    if (isGround[i] !== 1 || opts.groundInside?.[i] === 0) continue;
    const p = ground[i];
    if (!Number.isFinite(getH1(p)) || !Number.isFinite(getH2(p)) || !Number.isFinite(getV(p))) continue;
    const c = cellOf(p);
    if (occupied.has(c) && !supported.has(c)) { supported.add(c); groundCells++; }
  }
  return { returns, class2Returns: cls && class2 > 0 ? class2 : null, unclassifiedReturns: cls ? unclassified : null, occupiedCells, groundCells, ...base };
}
