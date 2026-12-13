/**
 * groundMethodComparison.ts
 *
 * Two ground traces along one profile line: the file's class 2 returns, and the
 * SMRF filter run on the same returns without any class labels. Both are the
 * median of the accepted returns per cell of one shared grid, read along the
 * row of cells the line runs through. An empty cell has no height: neither
 * trace is interpolated, and the two are differenced only where both have a
 * ground return.
 *
 * Coordinates are the section's own: distance along the line, offset from it,
 * height. Pure: no DOM, no three.js.
 */
import type { TerrainPoint } from '../TerrainContracts';
import { classifyGroundSmrf, type GroundFilterParams, type GroundFilterResult } from './groundFilter';
import { rasterizeDtm } from './rasterizeDtm';
import { LIVE_DTM_AGGREGATION } from './liveDtmConstants';
import { resolveGroundFilterParams } from '../contour/analyseContours';
import { COMPARISON_WINDOW_CELLS } from './groundComparisonGrid';

export interface GroundComparisonRequest {
  /** Distance along the line, offset from it, height, per eligible return. */
  readonly xyz: Float32Array;
  /** 1 where the file labels the return class 2. Never read by the filter. */
  readonly publisherGround: Uint8Array;
  readonly lineLength: number;
  /** Cell size in horizontal source units. */
  readonly cellSize: number;
  readonly horizontalUnitToMetres: number;
  readonly verticalUnitToMetres: number;
}

/** One station per cell along the line. NaN is no ground return in the cell. */
export interface GroundComparisonTraces {
  readonly chainage: Float64Array;
  /** Where the first station's cell begins along the line; each cell follows the one before. */
  readonly firstEdge: number;
  readonly publisher: Float64Array;
  readonly olv: Float64Array;
  /** The filter settings that ran, in source units. */
  readonly settings: GroundFilterParams;
  readonly aggregation: string;
  readonly returns: number;
  readonly publisherReturns: number;
  readonly olvReturns: number;
}

function toPoints(xyz: Float32Array): TerrainPoint[] {
  const points: TerrainPoint[] = new Array(xyz.length / 3);
  for (let i = 0; i < points.length; i++) points[i] = { x: xyz[i * 3]!, y: xyz[i * 3 + 1]!, z: xyz[i * 3 + 2]! };
  return points;
}

/** The pipeline's own SMRF settings for this grid. */
export function comparisonFilterParams(r: Omit<GroundComparisonRequest, 'xyz' | 'publisherGround' | 'lineLength'>): GroundFilterParams {
  return resolveGroundFilterParams({
    cellSizeM: r.cellSize,
    horizontalUnitToMetres: r.horizontalUnitToMetres,
    verticalUnitToMetres: r.verticalUnitToMetres,
    ground: { maxWindowCells: COMPARISON_WINDOW_CELLS },
  }, 'z');
}

/** SMRF over geometry alone. It takes no labels, so none can reach it. */
export function geometryOnlyGround(points: readonly TerrainPoint[], params: GroundFilterParams): GroundFilterResult {
  return classifyGroundSmrf(points, params);
}

export function compareGroundMethods(r: GroundComparisonRequest): GroundComparisonTraces {
  const points = toPoints(r.xyz);
  if (r.publisherGround.length !== points.length) {
    throw new RangeError(`compareGroundMethods: ${r.publisherGround.length} labels for ${points.length} returns`);
  }
  const settings = comparisonFilterParams(r);
  const gf = geometryOnlyGround(points, settings);
  const options = {
    grid: { originH1: gf.originH1, originH2: gf.originH2, cols: gf.cols, rows: gf.rows, cellSizeM: gf.cellSizeM },
    aggregation: LIVE_DTM_AGGREGATION,
    verticalAxis: 'z' as const,
  };
  const publisherGrid = rasterizeDtm(points, r.publisherGround, options);
  const olvGrid = rasterizeDtm(points, gf.isGround, options);
  if (publisherGrid.z.length !== gf.cols * gf.rows || olvGrid.z.length !== gf.cols * gf.rows) {
    throw new RangeError('compareGroundMethods: the grid is too large');
  }

  const row = Math.floor((0 - gf.originH2) / gf.cellSizeM);
  const inGrid = row >= 0 && row < gf.rows;
  // Columns whose centre lies on the line; the middle of a line shorter than a cell.
  const first = Math.max(0, Math.ceil((0 - gf.originH1) / gf.cellSizeM - 0.5));
  const last = Math.min(gf.cols - 1, Math.floor((r.lineLength - gf.originH1) / gf.cellSizeM - 0.5));
  const cols: number[] = [];
  for (let c = first; c <= last; c++) cols.push(c);
  const mid = Math.floor((r.lineLength / 2 - gf.originH1) / gf.cellSizeM);
  if (cols.length === 0 && mid >= 0 && mid < gf.cols) cols.push(mid);

  const at = (z: Float32Array, c: number): number => (inGrid ? z[row * gf.cols + c]! : Number.NaN);
  return {
    chainage: Float64Array.from(cols, (c) => Math.min(r.lineLength, Math.max(0, gf.originH1 + (c + 0.5) * gf.cellSizeM))),
    firstEdge: gf.originH1 + (cols[0] ?? 0) * gf.cellSizeM,
    publisher: Float64Array.from(cols, (c) => at(publisherGrid.z, c)),
    olv: Float64Array.from(cols, (c) => at(olvGrid.z, c)),
    settings,
    aggregation: LIVE_DTM_AGGREGATION,
    returns: points.length,
    publisherReturns: publisherGrid.analyzedPointCount,
    olvReturns: olvGrid.analyzedPointCount,
  };
}
