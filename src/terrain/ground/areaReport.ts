/**
 * areaReport.ts
 *
 * Reports only the inside of a drawn area. The ground filter and the void fill
 * run over the area and a margin around it; everything reported afterwards
 * (cells, counts, validation, surfaces) is the area's alone.
 *
 * Rule. A cell is reported when the polygon reaches it. A reported cell on the
 * edge keeps the height of all its ground returns, as the same cell of a wider
 * run would. Point counts and validation take points inside the polygon only.
 *
 * Pure: no DOM, no three.js, no I/O.
 */

import type { TerrainPoint } from '../TerrainContracts';
import type { DtmGrid } from './cellConfidence';
import type { DemRaster } from './rasterizeDtm';
import type { GridExtent, VerticalAxis } from './groundFilter';
import { DEFAULT_MAX_WINDOW_CELLS, openingLadderReachCells, SLOPE_TOLERANCE_REACH_CELLS } from './groundReach';
import { GEODESIC_FILL_RADIUS_CELLS } from './geodesicFill';
import { IDW_FILL_RADIUS_CELLS } from './idwFill';
import { DESPIKE_RADIUS_CELLS } from './despike';
import { axisGetters } from './axisGetters';
import { boxReachesRing } from '../../model/planRing';
import { boxReachesRingAmong, edgesAcross, EDGE_TEST_CEILING } from '../../model/planEdgeIndex';

/** The drawn area a core reports, in the points' own horizontal coordinates. */
export interface AreaReport {
  /** Open ring, interleaved, as the points are. */
  readonly ring: Float64Array;
  /** Distance from an edge within which a point counts as on it. */
  readonly edgeTolerance: number;
  /** 1 where the point is inside the polygon, 0 where it is margin; index-aligned with the points. */
  readonly inside: Uint8Array;
  /** Whole cells of margin laid round the reported grid. */
  readonly marginCells: number;
}

/**
 * Cells from a void to the farthest measured cell its filled height can read.
 * The geodesic fill blends measured cells inside its window, and the path
 * costs it walks are taken from a first IDW fill of the same radius, so a
 * cell at the window's edge carries heights from a further radius out. The
 * IDW fill, when asked for, searches its own radius. The coverage footprint
 * (a closing by 8 cells, reading 16) stays inside either.
 */
export const VOID_FILL_REACH_CELLS = Math.max(2 * GEODESIC_FILL_RADIUS_CELLS, IDW_FILL_RADIUS_CELLS);

/**
 * Cells from a reported cell to the farthest cell that can change its ground
 * returns, height or coverage, at this largest window: the opening ladder, the
 * point test's slope, the despike's neighbourhood, then the void fill over
 * cells that each carry those. Not bounded by it: the nearest-cell fill of
 * empty cells before the filter, the despike's 2 % cap and the geodesic search
 * budget, which count the whole grid, and a gap the measured cells enclose,
 * which is judged on the whole grid.
 */
export function areaReachCells(maxWindowCells: number): number {
  return openingLadderReachCells(maxWindowCells) + SLOPE_TOLERANCE_REACH_CELLS + DESPIKE_RADIUS_CELLS + VOID_FILL_REACH_CELLS;
}

/**
 * Cells of margin a run reads, read as a distance from the polygon and laid
 * round the grid as whole cells. The reach is a square of cells round a
 * reported cell, and the read is a band of one distance round the polygon,
 * so the band takes the square's corner: the reach, one cell for the width of
 * the reported cell itself and one for the edge tolerance and rounding, both
 * well under a cell, times the square root of 2.
 */
export function areaMarginCells(maxWindowCells: number): number {
  return Math.ceil(Math.SQRT2 * (areaReachCells(maxWindowCells) + 2));
}

/** Cells of margin an area run reads at the pipeline's largest window. */
export const AREA_MARGIN_CELLS = areaMarginCells(DEFAULT_MAX_WINDOW_CELLS);

/** Columns or rows over a length, as the ground filter counts them. */
export const gridSpan = (length: number, cell: number): number => Math.max(1, Math.floor(length / cell) + 1);

/** The reported extent grown by the margin, on the same grid lines. */
export function workingExtent(e: GridExtent, cell: number, marginCells: number): GridExtent {
  const grow = marginCells * cell;
  // Half a cell past the last line, so rounding cannot add or drop a column.
  const last = (min: number, max: number): number => min + (gridSpan(max - min, cell) - 0.5 + marginCells) * cell;
  return { minH1: e.minH1 - grow, minH2: e.minH2 - grow, maxH1: last(e.minH1, e.maxH1), maxH2: last(e.minH2, e.maxH2) };
}

/** Where the reported grid sits in the working grid. */
interface AreaWindow {
  readonly offset: number;
  readonly cols: number;
  readonly rows: number;
  readonly workCols: number;
  readonly originH1: number;
  readonly originH2: number;
  /** 1 where the polygon reaches the reported cell. */
  readonly mask: Uint8Array;
}

export function areaWindow(e: GridExtent, cell: number, report: AreaReport): AreaWindow {
  const cols = gridSpan(e.maxH1 - e.minH1, cell);
  const rows = gridSpan(e.maxH2 - e.minH2, cell);
  const mask = new Uint8Array(cols * rows);
  const pad = report.edgeTolerance;
  // Above the ceiling each row tests the edges at its own level, which gives the same cells.
  const byRow = cols * rows * (report.ring.length / 2) > EDGE_TEST_CEILING;
  for (let r = 0; r < rows; r++) {
    const y = e.minH2 + r * cell;
    const across = byRow ? edgesAcross(report.ring, y - 3 * pad, y + cell + 3 * pad) : null;
    for (let c = 0; c < cols; c++) {
      const x = e.minH1 + c * cell;
      const box = [x, y, x + cell, y + cell] as const;
      if (across ? boxReachesRingAmong(report.ring, box, pad, across) : boxReachesRing(report.ring, box, pad)) mask[r * cols + c] = 1;
    }
  }
  return { offset: report.marginCells, cols, rows, workCols: cols + 2 * report.marginCells, originH1: e.minH1, originH2: e.minH2, mask };
}

const workIndex = (w: AreaWindow, i: number): number =>
  (Math.floor(i / w.cols) + w.offset) * w.workCols + (i % w.cols) + w.offset;

/** The window's part of a working grid, with `empty` where the polygon does not reach. */
export function cropCells<T extends Float32Array | Uint8Array | Uint32Array>(source: T, w: AreaWindow, empty: number): T {
  const out = new (source.constructor as new (n: number) => T)(w.mask.length);
  for (let i = 0; i < out.length; i++) out[i] = w.mask[i] === 1 ? source[workIndex(w, i)] : empty;
  return out;
}

/** Median ground-return count over the area's measured cells, or undefined when it has none. */
export function areaMedianCount(counts: Uint32Array, w: AreaWindow): number | undefined {
  const c = cropCells(counts, w, 0).filter((n) => n > 0).sort();
  if (c.length === 0) return undefined;
  const mid = c.length >> 1;
  return c.length % 2 === 1 ? c[mid] : (c[mid - 1] + c[mid]) / 2;
}

/** Area cells the despike emptied. */
export function areaDespiked(before: DemRaster, after: DemRaster, w: AreaWindow): number {
  const a = cropCells(before.counts, w, 0);
  const b = cropCells(after.counts, w, 0);
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] > 0 && b[i] === 0) n++;
  return n;
}

const NO_RETURNS = /grid cells hold no ground returns$/;

/** The working DTM cut to the area. `points` is the area's ground-return count. */
export function cropDtm(dtm: DtmGrid, w: AreaWindow, points: { readonly source: number; readonly analyzed: number }): DtmGrid {
  if (dtm.cols === 0) return dtm;
  const coverage = cropCells(dtm.coverage, w, 0);
  const confidence = cropCells(dtm.confidence, w, 0);
  const counts = cropCells(dtm.counts, w, 0);
  let sum = 0;
  let covered = 0;
  let reached = 0;
  let bare = 0;
  for (let i = 0; i < coverage.length; i++) {
    if (w.mask[i] === 1) { reached++; if (counts[i] === 0) bare++; }
    if (coverage[i] > 0) { sum += confidence[i]; covered++; }
  }
  const fmt = (n: number): string => n.toLocaleString('en-US');
  const warnings = dtm.warnings.filter((t) => !NO_RETURNS.test(t));
  if (bare > 0) warnings.push(`${fmt(bare)} of ${fmt(reached)} grid cells hold no ground returns`);
  return {
    ...dtm,
    selection: w.mask,
    z: cropCells(dtm.z, w, Number.NaN),
    confidence,
    coverage,
    counts,
    interpDistanceCells: cropCells(dtm.interpDistanceCells, w, Number.POSITIVE_INFINITY),
    ...(dtm.verticalDispersion ? { verticalDispersion: cropCells(dtm.verticalDispersion, w, Number.NaN) } : {}),
    cols: w.cols,
    rows: w.rows,
    originH1: w.originH1,
    originH2: w.originH2,
    sourcePointCount: points.source,
    analyzedPointCount: points.analyzed,
    meanConfidence: covered > 0 ? sum / covered : Number.NaN,
    warnings,
  };
}

/** The flags of `subset`, an ordered subset of `points` by reference. */
export function subsetFlags(points: ReadonlyArray<TerrainPoint>, flags: Uint8Array, subset: ReadonlyArray<TerrainPoint>): Uint8Array {
  const out = new Uint8Array(subset.length);
  let i = 0;
  for (let j = 0; j < subset.length; j++) {
    while (points[i] !== subset[j]) i++;
    out[j] = flags[i++];
  }
  return out;
}

/** Ground returns the area holds: offered to the raster, finite, and judged ground. */
export function areaGroundCounts(
  points: ReadonlyArray<TerrainPoint>, inside: Uint8Array, isGround: Uint8Array, axis: VerticalAxis,
): { readonly source: number; readonly analyzed: number; readonly ground: number } {
  const { getH1, getH2, getV } = axisGetters(axis);
  let source = 0;
  let analyzed = 0;
  let ground = 0;
  for (let i = 0; i < points.length; i++) {
    if (inside[i] !== 1) continue;
    source++;
    if (Number.isFinite(getH1(points[i]) + getH2(points[i]) + getV(points[i]))) analyzed++;
    if (isGround[i] === 1) ground++;
  }
  return { source, analyzed, ground };
}
