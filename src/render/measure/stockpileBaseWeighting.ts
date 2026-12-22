/**
 * stockpileBaseWeighting.ts
 *
 * How far uneven point density moves the lowest-ground base of a lasso volume.
 *
 * The base is a low percentile of the POINT heights, so on sloping ground a
 * side sampled more densely draws it toward its own height. The equal-area
 * base is the same percentile with the footprint counted by area: a point
 * weighs the footprint area of its plan cell over the number of points in that
 * cell. With even sampling the two agree to within sampling noise.
 *
 * The result is a notice beside the volume. It changes neither the base nor
 * the volume, and neither base is taken as the true ground.
 */
import { clippedCellArea, type Vec2 } from './stockpileAreaGrid';
import { EQUAL_AREA_MIN_FILL_SHARE } from './volumeSupportRules';

/** Most plan cells along the longer side of the footprint. */
const MAX_SIDE = 32;
/** Fewest points a cell holds on average, so a sparse footprint gets fewer cells. */
const MIN_PER_CELL = 8;
/** Height bins of one histogram pass; two passes resolve the range to about 1 in 4e9. */
const BINS = 65536;
/** Standard errors of a sample percentile the two bases must differ by. */
const SAMPLING_SE = 4;

/** The points inside a footprint: plan position and height, in one frame. */
export interface FootprintPoints {
  readonly xs: ArrayLike<number>;
  readonly ys: ArrayLike<number>;
  readonly zs: ArrayLike<number>;
}

/** The footprint area each point stands for: `perPoint[cellOf[i]]`, summing to `total`. */
interface AreaWeights {
  readonly cellOf: Uint32Array;
  readonly perPoint: Float64Array;
  readonly total: number;
}

/** The area weights of the points, or null when there is no point or the footprint has no extent. */
function areaWeights({ xs, ys }: FootprintPoints, polygon: ReadonlyArray<Vec2>): AreaWeights | null {
  const n = xs.length;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of polygon) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const w = x1 - x0, h = y1 - y0;
  if (n === 0 || !(w > 0) || !(h > 0) || !Number.isFinite(w * h)) return null;

  const cell = Math.max(Math.max(w, h) / MAX_SIDE, Math.sqrt((w * h * MIN_PER_CELL) / n));
  const nx = Math.max(1, Math.ceil(w / cell)), ny = Math.max(1, Math.ceil(h / cell));
  const cellOf = new Uint32Array(n);
  const count = new Uint32Array(nx * ny);
  for (let i = 0; i < n; i++) {
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((xs[i] - x0) / cell)));
    const iy = Math.min(ny - 1, Math.max(0, Math.floor((ys[i] - y0) / cell)));
    const c = iy * nx + ix;
    cellOf[i] = c;
    count[c]++;
  }

  const perPoint = new Float64Array(nx * ny);
  let total = 0;
  for (let c = 0; c < count.length; c++) {
    if (count[c] === 0) continue;
    const cx = x0 + (c % nx) * cell, cy = y0 + Math.floor(c / nx) * cell;
    const area = clippedCellArea(polygon, cx, cy, cx + cell, cy + cell);
    perPoint[c] = area / count[c];
    total += area;
  }
  return total > 0 ? { cellOf, perPoint, total } : null;
}

/** The height of the point that holds the `percentile` of the total weight. */
function weightedPercentile(zs: ArrayLike<number>, { cellOf, perPoint, total }: AreaWeights, percentile: number): number {
  const n = zs.length;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    if (zs[i] < lo) lo = zs[i];
    if (zs[i] > hi) hi = zs[i];
  }
  // Without a sort: a histogram over the height range, then a second one over
  // the bin that holds the percentile.
  const target = percentile * total;
  let below = 0;
  for (let pass = 0; pass < 2 && hi > lo; pass++) {
    const hist = new Float64Array(BINS);
    const lowest = new Float64Array(BINS).fill(Infinity);
    const highest = new Float64Array(BINS).fill(-Infinity);
    const k = BINS / (hi - lo);
    for (let i = 0; i < n; i++) {
      const z = zs[i];
      if (z < lo || z > hi) continue;
      const b = Math.min(BINS - 1, Math.floor((z - lo) * k));
      hist[b] += perPoint[cellOf[i]];
      if (z < lowest[b]) lowest[b] = z;
      if (z > highest[b]) highest[b] = z;
    }
    let found = -1;
    for (let b = 0; b < BINS; b++) {
      if (highest[b] < lowest[b]) continue;
      found = b;
      if (below + hist[b] >= target) break;
      below += hist[b];
    }
    lo = lowest[found];
    hi = highest[found];
  }
  return lo;
}

/** The share of the weight below `z`, and up to and including it; each point weighs 1 without `w`. */
function rankOf(zs: ArrayLike<number>, z: number, w?: AreaWeights): { readonly under: number; readonly upTo: number } {
  let under = 0, at = 0;
  for (let i = 0; i < zs.length; i++) {
    if (zs[i] > z) continue;
    const share = w ? w.perPoint[w.cellOf[i]] : 1;
    if (zs[i] < z) under += share;
    else at += share;
  }
  const total = w ? w.total : zs.length;
  return { under: under / total, upTo: (under + at) / total };
}

/**
 * The equal-area base, when it differs materially from `base`, the point
 * percentile the volume was measured on; undefined otherwise. Every
 * coordinate must be finite. Material means both:
 *
 * - the difference over the covered area is more than
 *   {@link EQUAL_AREA_MIN_FILL_SHARE} of the fill;
 * - each base ranks further from `percentile` in the other's distribution
 *   than {@link SAMPLING_SE} standard errors of a sample percentile,
 *   sqrt(p(1 - p) / n). Below that, the scatter of evenly spread points, or
 *   the step between two scan lines, explains the difference.
 */
export function densityShiftedBase(
  points: FootprintPoints,
  polygon: ReadonlyArray<Vec2>,
  percentile: number,
  volume: { readonly base: number; readonly coveredArea: number; readonly fill: number },
): number | undefined {
  if (!(volume.fill > 0)) return undefined;
  const weights = areaWeights(points, polygon);
  if (!weights) return undefined;
  const { zs } = points;
  const equal = weightedPercentile(zs, weights, percentile);
  if (!(Math.abs(equal - volume.base) * volume.coveredArea > EQUAL_AREA_MIN_FILL_SHARE * volume.fill)) return undefined;
  const noise = SAMPLING_SE * Math.sqrt((percentile * (1 - percentile)) / zs.length);
  const beyondNoise = (r: { readonly under: number; readonly upTo: number }): boolean =>
    r.upTo < percentile - noise || r.under > percentile + noise;
  return beyondNoise(rankOf(zs, equal)) && beyondNoise(rankOf(zs, volume.base, weights)) ? equal : undefined;
}
