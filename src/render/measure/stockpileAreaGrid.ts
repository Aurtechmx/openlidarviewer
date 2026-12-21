/**
 * stockpileAreaGrid.ts — AREA-weighted stockpile volume (method
 * `olv.volume.stockpile-area-grid`).
 *
 * The legacy estimator (`volumeCutFill`) integrates V = A·mean(height over the
 * N points inside the footprint). That weights each POINT equally, so a denser
 * region of the cloud counts for more horizontal area than a sparse one — it is
 * unbiased only when point sampling is spatially uniform, which real scans are
 * not (density gradients, overlap, occlusion, missing patches). See the bias
 * characterised in `tests/volumeSyntheticTruth.test.ts`.
 *
 * This module integrates over horizontal AREA instead:
 *
 *   V_fill = Σ_c A_c · max(0, z_surf,c − z_base,c)
 *   V_cut  = Σ_c A_c · max(0, z_base,c − z_surf,c)
 *
 * where each cell `c` of a regular horizontal grid contributes its polygon-clipped
 * area A_c and a robust (median) surface height from the points that fall in it.
 * Every cell counts once, regardless of how many points sampled it, so a density
 * difference between cells does not weight the result. Within a cell it can
 * still bias it: the median is the area-average height only when the points
 * are spread evenly over the cell or the surface is flat inside it
 * (tests/stockpileWithinCellSampling.test.ts). Over a curved cell the median
 * reads the surface along the level line through the cell, high on a cap and
 * low in a bowl; the curvature term (v6) takes the local quadratic surface out
 * of the heights before the median and adds back its mean over the cell
 * (tests/stockpileCurvatureTerm.test.ts). A step or crease inside a cell is not
 * quadratic and keeps its bias. Cells with too little support are NOT
 * interpolated to zero — they are recorded as unobserved and reduce the reported
 * coverage, so a footprint with a hole cannot masquerade as a full measurement.
 *
 * Pure, deterministic, no DOM. Operates in the source linear unit of the input
 * coordinates; `linearUnitToMetres` converts the reported volume/area to
 * metres/m³ so a foot-unit and a metre representation of the same pile agree.
 *
 * SCOPE: this is the analytically-verified integration core. Uncertainty is
 * reported as an explicit, deliberately INCOMPLETE model (a surface-noise term
 * only); see {@link StockpileAreaGridResult} and
 * docs/validation/volume-band-curvature-results.json for its measured coverage.
 */

import { anchoredShoelace } from './polygonHygiene';
import { methodRef, methodTag } from '../../science/methodRegistry';

/**
 * The method tag stamped on every result, DERIVED from METHOD_REGISTRY rather
 * than written out. The registry moved this estimator to v2 (concave-footprint
 * cell exclusion, tilted base evaluated at each clipped cell centroid) while
 * three literals here still read `@1`, so a v2 figure carried v1 provenance,
 * which the registry entry states does not mean the same thing. Deriving it
 * means the next version bump reaches the results instead of stopping at the
 * registry.
 */
const METHOD: StockpileAreaGridMethod = methodTag(
  methodRef('olv.volume.stockpile-area-grid'),
) as StockpileAreaGridMethod;

/** The registered id with whatever version the registry currently declares. */
export type StockpileAreaGridMethod = `olv.volume.stockpile-area-grid@${number}`;

export interface AreaGridPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Points packed as interleaved x,y,z (`xyz.length >= 3·count`). Lets a caller
 * with millions of points avoid one JS object per point.
 */
export interface PackedAreaGridPoints {
  readonly xyz: Float64Array;
  readonly count: number;
}

/** A 2D footprint vertex in the same frame as the points. */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/** The base surface the pile sits on. */
export type StockpileBase =
  /** A single base elevation for the whole footprint. */
  | { readonly kind: 'constant'; readonly zM: number }
  /** A tilted plane z = a·x + b·y + c (coefficients in the source frame). */
  | { readonly kind: 'plane'; readonly a: number; readonly b: number; readonly c: number };

export interface StockpileAreaGridInput {
  /** Cloud points inside or near the footprint, projected to (x, y) + height z. */
  readonly points: ReadonlyArray<AreaGridPoint> | PackedAreaGridPoints;
  /** The stockpile footprint, in placement order, same 2D frame as the points. */
  readonly polygon: ReadonlyArray<Vec2>;
  /** The base surface (constant elevation or a fitted plane). */
  readonly base: StockpileBase;
  /**
   * Grid cell size in the source unit. When omitted, derived from the point
   * spacing (see {@link deriveCellSize}), which is deterministic and never taken
   * from viewport/zoom state.
   */
  readonly cellSizeM?: number;
  /** Minimum points in a cell for its surface to be trusted. Default 1. */
  readonly minSupportPerCell?: number;
  /** Metres per source linear unit, for the reported figures. Default 1. */
  readonly linearUnitToMetres?: number;
  /** Optional deterministic bounds on the derived cell size, in source units. */
  readonly minCellSizeM?: number;
  readonly maxCellSizeM?: number;
  /** Max cells across the grid before it is coarsened, so a huge footprint at a
   *  fine resolution cannot allocate without bound. Default 1e6. */
  readonly maxCells?: number;
  /**
   * The caller already kept only points inside `polygon` (as `volumeCutFill`
   * does), so the per-point polygon test can be skipped. Default false.
   */
  readonly pointsInsideFootprint?: boolean;
  /**
   * Fill cells without support by interpolating the covered cell surfaces
   * (inverse-distance weighting over the nearest covered cells), but only
   * where the cell centre lies inside the convex extent of the covered cell
   * centres. A cell of the last column or row that the footprint's bounding
   * box cuts thinner than the point spacing counts when the centroid of its
   * part inside the footprint is less than one cell from that extent. Cells outside are never
   * extrapolated: they are excluded and their area reported. Default false.
   */
  readonly interpolateGaps?: boolean;
  /**
   * With `interpolateGaps`: when the share of the footprint that would be
   * interpolated exceeds this fraction, the interpolated heights are not
   * computed (the caller withholds such a volume anyway). The interpolated
   * and excluded shares are still reported; fill/cut then cover observed
   * cells only. Default: no limit.
   */
  readonly maxInterpolatedFraction?: number;
}

/** Per-cell record kept for coverage accounting and diagnostics. */
export interface StockpileCell {
  readonly ix: number;
  readonly iy: number;
  /** Polygon-clipped horizontal area of the cell, source-unit². */
  readonly areaSrc: number;
  /**
   * Surface height of the cell, source unit; NaN when unsupported: the median
   * of the cell heights with the local quadratic part of the surface removed,
   * plus that part's mean over the cell (see {@link curvatureZ}).
   */
  readonly surfaceZ: number;
  /** Points that fell in the cell. */
  readonly support: number;
  /** Local surface spread (NMAD of the detrended cell heights, or of the raw heights where the cell's range holds its height), source unit; 0 when <2 points. */
  readonly spread: number;
  /**
   * The curvature term: surfaceZ minus the plain median of the cell heights,
   * source unit. Negative on a cap, positive in a bowl, 0 on a plane and for
   * an unsupported cell.
   */
  readonly curvatureZ: number;
}

export interface StockpileAreaGridResult {
  /** Method id + version, for provenance. */
  readonly method: StockpileAreaGridMethod;
  /** Fill (above base) volume in m³, over SUPPORTED area only. */
  readonly fillM3: number;
  /** Cut (below base) volume in m³, over supported area only. */
  readonly cutM3: number;
  /** Net = fill − cut, m³. */
  readonly netM3: number;
  /** Resolved cell size (source unit) and whether it was derived or given. */
  readonly cellSizeM: number;
  readonly cellSizeDerived: boolean;
  /** Total footprint area, m². */
  readonly polygonAreaM2: number;
  /** Area with sufficient support, m². */
  readonly supportedAreaM2: number;
  /** Area observed with no/low support, m² (footprint minus supported). */
  readonly unobservedAreaM2: number;
  /** supportedArea / polygonArea, 0..1. */
  readonly supportFraction: number;
  /**
   * Supported area whose surface rests on a SINGLE return, m².
   *
   * Such a cell has no estimable spread — `nmad` answers 0 below two values,
   * and that 0 means "not measurable", not "no scatter". In
   * {@link surfaceTermM3} it takes the pooled per-point variance of the cells
   * holding two or more returns. Reported so a caller can say how much of the
   * figure stands on one point each.
   */
  readonly singleReturnAreaM2: number;
  /** singleReturnArea / supportedArea, 0..1. */
  readonly singleReturnFraction: number;
  /**
   * Coverage verdict from the support fraction:
   *   'measured'  — high coverage, the headline volume stands;
   *   'preview'   — moderate gaps, treat as low-confidence;
   *   'refused'   — severe gaps, no headline volume should be shown.
   */
  readonly coverage: 'measured' | 'preview' | 'refused';
  /**
   * Uncertainty is an explicit INCOMPLETE model: `surfaceTermM3` is the 1σ of
   * the volume from independent height noise in the cell medians, interpolated
   * cells included through their weights. It does NOT include a base-surface
   * term, spatially correlated noise, the error of the curvature term's
   * Hessian, or the discretisation error of a median over a stepped or creased
   * cell, so it is not a total 1σ.
   */
  readonly uncertaintyModel: 'incomplete';
  readonly surfaceTermM3: number;
  readonly cells: readonly StockpileCell[];
  /** Footprint area whose surface was interpolated, m² (0 unless `interpolateGaps`). */
  readonly interpolatedAreaM2: number;
  /** interpolatedArea / polygonArea, 0..1. */
  readonly interpolatedFraction: number;
  /**
   * Unsupported footprint area left out of the volume, m²: every gap when
   * interpolation is off, otherwise only gaps outside the covered extent.
   */
  readonly excludedAreaM2: number;
  /** excludedArea / polygonArea, 0..1. */
  readonly excludedFraction: number;
}

const DEFAULT_MIN_CELL = 0.05;
const DEFAULT_MAX_CELL = 50;
const DEFAULT_MAX_CELLS = 1_000_000;
const SPACING_MULTIPLIER = 2.5;
/** Coverage thresholds on the supported-area fraction. */
const MEASURED_MIN = 0.9;
const PREVIEW_MIN = 0.6;

/** Absolute polygon area (shoelace), source-unit². */
function polygonArea(poly: ReadonlyArray<Vec2>): number {
  const n = poly.length;
  if (n < 3) return 0;
  return Math.abs(anchoredShoelace(n, (i) => poly[i].x, (i) => poly[i].y));
}

/**
 * A defensible cell size from the point spacing: mean nearest-neighbour spacing
 * is approximated as sqrt(footprintArea / N) (exact for a uniform grid of N
 * points over the area), scaled up so a cell holds a few points, then clamped.
 * Deterministic and unit-aware; never derived from viewport state.
 */
export function deriveCellSize(
  polygonAreaSrc: number,
  pointCount: number,
  minCell = DEFAULT_MIN_CELL,
  maxCell = DEFAULT_MAX_CELL,
): number {
  if (!(polygonAreaSrc > 0) || pointCount < 1) return maxCell;
  const spacing = Math.sqrt(polygonAreaSrc / pointCount);
  return Math.max(minCell, Math.min(maxCell, spacing * SPACING_MULTIPLIER));
}

/** Median of a numeric array (mutates a copy). Empty → NaN. */
function median(values: Float64Array): number {
  if (values.length === 0) return Number.NaN;
  const s = Float64Array.from(values).sort();
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** NMAD (1.4826 × median absolute deviation). <2 values → 0. */
function nmad(values: Float64Array, med: number): number {
  if (values.length < 2) return 0;
  const dev = values.map((v) => Math.abs(v - med));
  return 1.4826 * median(dev);
}

/**
 * Normal-noise constants for the variance of a cell MEDIAN estimated from the
 * cell's NMAD, indexed by the cell's point count n (index 0 unused).
 *
 *   MEDIAN_VAR_FACTOR[n] = n · Var(median of n) / σ²
 *   NMAD_SQ_FACTOR[n]    = E[NMAD²] / σ²
 *
 * for n independent N(0, σ²) heights, the median taken as the mean of the two
 * middle values when n is even. Var(median) is then estimated without bias as
 * MEDIAN_VAR_FACTOR[n] · NMAD² / (NMAD_SQ_FACTOR[n] · n). Both columns are
 * Monte Carlo means over 10⁶ samples per n (relative standard error about
 * 0.2%); tests/stockpileMedianVarianceConstants.test.ts recomputes them. Above
 * the table the large-sample limits π/2 and 1 apply.
 */
const MEDIAN_VAR_FACTOR: readonly number[] = [
  0, 1, 1.0011, 1.349, 1.194, 1.4334, 1.2861, 1.4721, 1.3485, 1.4955, 1.386,
  1.5099, 1.4118, 1.5198, 1.4317, 1.5285, 1.4483, 1.5319, 1.4606, 1.5364, 1.4639,
  1.5384, 1.4779, 1.5434, 1.4846, 1.5425, 1.4894, 1.5421, 1.4963, 1.5481, 1.4983,
  1.5504, 1.5012, 1.5527, 1.507, 1.5535, 1.5104, 1.5501, 1.5101, 1.5553, 1.5135,
];
const NMAD_SQ_FACTOR: readonly number[] = [
  0, 0, 1.0979, 0.7607, 0.7168, 0.907, 0.866, 0.9475, 0.9203, 0.9661, 0.9481,
  0.9739, 0.9604, 0.9801, 0.9686, 0.9838, 0.9751, 0.9865, 0.9801, 0.9888, 0.9825,
  0.9897, 0.9854, 0.9915, 0.9877, 0.9921, 0.9882, 0.9923, 0.9896, 0.9929, 0.9906,
  0.9928, 0.9916, 0.9938, 0.9922, 0.9943, 0.9928, 0.9951, 0.9927, 0.9951, 0.9936,
];

/** n · Var(median of n) / σ² for normal heights; see {@link MEDIAN_VAR_FACTOR}. */
export function medianVarianceFactor(n: number): number {
  return n < MEDIAN_VAR_FACTOR.length ? MEDIAN_VAR_FACTOR[n] : Math.PI / 2;
}

/** E[NMAD²] / σ² for n normal heights (n ≥ 2); see {@link NMAD_SQ_FACTOR}. */
export function nmadSquaredFactor(n: number): number {
  return n < NMAD_SQ_FACTOR.length ? NMAD_SQ_FACTOR[n] : 1;
}

/** Sutherland–Hodgman clip of `subject` against one axis-aligned half-plane. */
function clipHalfPlane(
  subject: ReadonlyArray<Vec2>,
  inside: (p: Vec2) => boolean,
  intersect: (a: Vec2, b: Vec2) => Vec2,
): Vec2[] {
  const out: Vec2[] = [];
  const n = subject.length;
  if (n === 0) return out;
  for (let i = 0; i < n; i++) {
    const cur = subject[i];
    const prev = subject[(i + n - 1) % n];
    const curIn = inside(cur);
    const prevIn = inside(prev);
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur));
      out.push(cur);
    } else if (prevIn) {
      out.push(intersect(prev, cur));
    }
  }
  return out;
}

/**
 * The area of `poly` clipped to the axis-aligned cell rectangle
 * [xmin,xmax]×[ymin,ymax], via Sutherland–Hodgman against the four edges. The
 * rectangle is the CONVEX clip window, so an arbitrary (even concave) footprint
 * clips correctly. Returns the clipped area in source-unit².
 */
function clipCellPolygon(
  poly: ReadonlyArray<Vec2>,
  xmin: number,
  ymin: number,
  xmax: number,
  ymax: number,
): Vec2[] {
  let p: Vec2[] = [...poly];
  const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  // x >= xmin
  p = clipHalfPlane(p, (q) => q.x >= xmin, (a, b) => lerp(a, b, (xmin - a.x) / (b.x - a.x)));
  // x <= xmax
  p = clipHalfPlane(p, (q) => q.x <= xmax, (a, b) => lerp(a, b, (xmax - a.x) / (b.x - a.x)));
  // y >= ymin
  p = clipHalfPlane(p, (q) => q.y >= ymin, (a, b) => lerp(a, b, (ymin - a.y) / (b.y - a.y)));
  // y <= ymax
  p = clipHalfPlane(p, (q) => q.y <= ymax, (a, b) => lerp(a, b, (ymax - a.y) / (b.y - a.y)));
  return p;
}

/**
 * The area of `poly` clipped to the axis-aligned cell rectangle
 * [xmin,xmax]×[ymin,ymax], via Sutherland–Hodgman against the four edges. The
 * rectangle is the CONVEX clip window, so an arbitrary (even concave) footprint
 * clips correctly. Returns the clipped area in source-unit².
 */
export function clippedCellArea(
  poly: ReadonlyArray<Vec2>,
  xmin: number,
  ymin: number,
  xmax: number,
  ymax: number,
): number {
  return polygonArea(clipCellPolygon(poly, xmin, ymin, xmax, ymax));
}

/**
 * Centroid of a simple polygon (signed-area weighted formula). Falls back to
 * the plain vertex average for a degenerate (near-zero-area, e.g. collinear)
 * polygon, where the area-weighted formula divides by ~0.
 */
/** Largest distance between two vertices of a small polygon. */
function longestExtent(poly: ReadonlyArray<Vec2>): number {
  let d2 = 0;
  for (let i = 0; i < poly.length; i++)
    for (let j = i + 1; j < poly.length; j++) {
      const dx = poly[i].x - poly[j].x, dy = poly[i].y - poly[j].y;
      if (dx * dx + dy * dy > d2) d2 = dx * dx + dy * dy;
    }
  return Math.sqrt(d2);
}

function polygonCentroid(poly: ReadonlyArray<Vec2>): Vec2 {
  const n = poly.length;
  if (n === 0) return { x: 0, y: 0 };
  if (n === 1) return poly[0];
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const cross = poly[j].x * poly[i].y - poly[i].x * poly[j].y;
    a += cross;
    cx += (poly[j].x + poly[i].x) * cross;
    cy += (poly[j].y + poly[i].y) * cross;
  }
  a *= 0.5;
  if (Math.abs(a) < 1e-12) {
    let sx = 0, sy = 0;
    for (const v of poly) { sx += v.x; sy += v.y; }
    return { x: sx / n, y: sy / n };
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

/**
 * Point-in-polygon test (ray-crossing / even-odd rule). Boundary-touching
 * points may resolve either way, which is immaterial here — they belong to
 * whichever adjacent cell binning is consistent for the bbox pre-filter.
 */
function pointInPolygon(poly: ReadonlyArray<Vec2>, x: number, y: number): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersects = (yi > y) !== (yj > y) &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Flag every grid cell a footprint edge can pass through. Each edge is walked
 * in quarter-cell steps and the cell under each step plus its eight neighbours
 * is flagged, so the marking is conservative: a flagged cell may be interior
 * (it is then clipped exactly anyway), an unflagged cell is never crossed.
 */
function markBoundaryCells(
  poly: ReadonlyArray<Vec2>,
  xmin: number,
  ymin: number,
  cell: number,
  nx: number,
  ny: number,
): Uint8Array {
  const out = new Uint8Array(nx * ny);
  const mark = (x: number, y: number): void => {
    const ix = Math.floor((x - xmin) / cell);
    const iy = Math.floor((y - ymin) / cell);
    for (let dy = -1; dy <= 1; dy++) {
      const yy = iy + dy;
      if (yy < 0 || yy >= ny) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = ix + dx;
        if (xx >= 0 && xx < nx) out[yy * nx + xx] = 1;
      }
    }
  };
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(len / (cell * 0.25)));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      mark(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    }
  }
  return out;
}

/** Convex hull (monotone chain), counter-clockwise, no collinear points. */
function convexHull(pts: ReadonlyArray<Vec2>): Vec2[] {
  if (pts.length < 3) return [...pts];
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Vec2, a: Vec2, b: Vec2): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Vec2[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Point inside (or on) a counter-clockwise convex polygon. */
function insideConvex(hull: ReadonlyArray<Vec2>, x: number, y: number): boolean {
  const n = hull.length;
  for (let i = 0; i < n; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % n];
    if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < -1e-12) return false;
  }
  return true;
}

/** Distance from (x, y) to a counter-clockwise convex polygon; 0 inside or on it. */
function distanceToConvex(hull: ReadonlyArray<Vec2>, x: number, y: number): number {
  if (insideConvex(hull, x, y)) return 0;
  let best = Infinity;
  const n = hull.length;
  for (let i = 0; i < n; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % n];
    const ex = b.x - a.x, ey = b.y - a.y;
    const len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * ex + (y - a.y) * ey) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - (a.x + t * ex), y - (a.y + t * ey)));
  }
  return best;
}

/** The eight grid directions searched by {@link idwFill}. */
const OCTANT_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1],
];

/**
 * Chebyshev distance (in cells) up to which a gap is filled by the exact
 * square-ring search; deeper gaps use the eight-direction search. The ring
 * search costs O(r) per gap here (two ring perimeters), so the cap bounds it
 * by a constant and keeps the whole fill O(nx·ny).
 */
const RING_SEARCH_MAX = 8;

/**
 * Inverse-distance-weighted surface for every unsupported cell of an `nx×ny`
 * grid whose covered cells hold a finite `surf` value (NaN elsewhere). Cells
 * are addressed by integer (ix, iy); d is the Euclidean distance between cell
 * centres in cell units and every weight is w = 1/d². Estimator
 * (olv.volume.stockpile-area-grid v4), with r(g) the Chebyshev distance from
 * gap g to the nearest covered cell (exact, by multi-source 8-connected BFS):
 *
 *   • r(g) ≤ RING_SEARCH_MAX (near a covered cell — almost every gap in a
 *     real scan): S(g) = every covered cell at Chebyshev distance r(g) or
 *     r(g)+1 from g, i.e. the nearest square ring holding any covered cell
 *     plus one more, so a single neighbour never decides a cell alone.
 *   • r(g) > RING_SEARCH_MAX (deep inside a large void): S(g) = along each of
 *     the 8 grid directions (±x, ±y, both diagonals) the first covered cell
 *     met walking outward from g, plus the BFS-nearest covered cell when it
 *     is not on one of those rays (ties broken by the fixed BFS order), so
 *     S(g) is never empty. This is an octant search: it brackets the void
 *     from every side instead of enumerating O(r²) ring cells.
 *
 *   ẑ(g) = Σ_{c∈S(g)} z_c / d²(g,c)  /  Σ_{c∈S(g)} 1 / d²(g,c)
 *
 * Every term is an observed surface; the caller fills only cells inside the
 * convex extent of the covered centres (no extrapolation) and never zero-fills.
 * Cost O(nx·ny): one BFS, eight linear sweeps that carry "the last covered
 * cell seen", and a constant-bounded ring sum. Widening rings for every gap
 * would cost O(K·R²) for a void of K cells and radius R.
 */
function idwFill(
  surf: Float64Array,
  nx: number,
  ny: number,
  onTerm?: (gap: number, cell: number, w: number) => void,
): Float64Array {
  const n = nx * ny;
  const out = new Float64Array(n).fill(Number.NaN);
  // Nearest covered cell and Chebyshev distance by multi-source BFS.
  const src = new Int32Array(n).fill(-1);
  const dist = new Int32Array(n);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (Number.isFinite(surf[i])) { src[i] = i; queue[tail++] = i; }
  while (head < tail) {
    const i = queue[head++];
    const ix = i % nx, iy = (i / nx) | 0;
    for (let oy = -1; oy <= 1; oy++) {
      const jy = iy + oy;
      if (jy < 0 || jy >= ny) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const jx = ix + ox;
        if ((ox === 0 && oy === 0) || jx < 0 || jx >= nx) continue;
        const j = jy * nx + jx;
        if (src[j] >= 0) continue;
        src[j] = src[i];
        dist[j] = dist[i] + 1;
        queue[tail++] = j;
      }
    }
  }

  // Near gaps: the exact two-ring search, bounded by RING_SEARCH_MAX.
  let deep = false;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(surf[i]) || src[i] < 0) continue;
    const r0 = dist[i];
    if (r0 > RING_SEARCH_MAX) { deep = true; continue; }
    const gx = i % nx, gy = (i / nx) | 0;
    let wSum = 0, zSum = 0;
    for (let r = r0; r <= r0 + 1; r++) {
      for (let jy = gy - r; jy <= gy + r; jy++) {
        if (jy < 0 || jy >= ny) continue;
        const edge = jy === gy - r || jy === gy + r;
        for (let jx = gx - r; jx <= gx + r; jx += edge ? 1 : 2 * r) {
          if (jx < 0 || jx >= nx) continue;
          const z = surf[jy * nx + jx];
          if (!Number.isFinite(z)) continue;
          const w = 1 / ((jx - gx) ** 2 + (jy - gy) ** 2);
          wSum += w;
          zSum += w * z;
          onTerm?.(i, jy * nx + jx, w);
        }
      }
    }
    if (wSum > 0) out[i] = zSum / wSum;
  }
  if (!deep) return out;

  // Deep gaps: eight-direction (octant) search.
  const wSum = new Float64Array(n);
  const zSum = new Float64Array(n);
  const near = new Int32Array(n);
  const isDeep = (i: number): boolean => src[i] >= 0 && dist[i] > RING_SEARCH_MAX && !Number.isFinite(surf[i]);
  const addTerm = (i: number, j: number): void => {
    const dx = (i % nx) - (j % nx);
    const dy = ((i / nx) | 0) - ((j / nx) | 0);
    const w = 1 / (dx * dx + dy * dy);
    wSum[i] += w;
    zSum[i] += w * surf[j];
    onTerm?.(i, j, w);
  };
  for (const [dx, dy] of OCTANT_DIRS) {
    // near[i] = first covered cell strictly beyond i in direction (dx, dy).
    const y0 = dy > 0 ? ny - 1 : 0, y1 = dy > 0 ? -1 : ny, ys = dy > 0 ? -1 : 1;
    const x0 = dx > 0 ? nx - 1 : 0, x1 = dx > 0 ? -1 : nx, xs = dx > 0 ? -1 : 1;
    for (let iy = y0; iy !== y1; iy += ys) {
      for (let ix = x0; ix !== x1; ix += xs) {
        const jx = ix + dx, jy = iy + dy;
        let v = -1;
        if (jx >= 0 && jx < nx && jy >= 0 && jy < ny) {
          const j = jy * nx + jx;
          v = Number.isFinite(surf[j]) ? j : near[j];
        }
        const i = iy * nx + ix;
        near[i] = v;
        if (v >= 0 && isDeep(i)) addTerm(i, v);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (!isDeep(i)) continue;
    // The BFS-nearest cell lies on a ray from i only when its offset is axial
    // or diagonal, and then it is the first covered cell on that ray.
    const s = src[i];
    const dx = Math.abs((i % nx) - (s % nx));
    const dy = Math.abs(((i / nx) | 0) - ((s / nx) | 0));
    if (!(dx === 0 || dy === 0 || dx === dy)) addTerm(i, s);
    if (wSum[i] > 0) out[i] = zSum[i] / wSum[i];
  }
  return out;
}

/**
 * Cells (Chebyshev distance) over which an anchor's quadratic model is used.
 * Two reaches every cell of a whole-cell footprint from the anchors one cell
 * in from its edge, and the thin last column and row the bounding box cuts.
 */
const MODEL_REACH = 2;

/** A covered cell awaiting its curvature-corrected height. */
interface SupportedCell {
  /** Index into the result's cell list. */
  readonly at: number;
  readonly ix: number;
  readonly iy: number;
  readonly areaSrc: number;
  /** A whole grid cell inside the footprint (its clipped area is the full square). */
  readonly full: boolean;
  /** Centroid of the cell's part inside the footprint. */
  readonly cx: number;
  readonly cy: number;
  /** Second central moments of that part per unit area, source-unit². */
  readonly mxx: number;
  readonly mxy: number;
  readonly myy: number;
  /** Plain median of the cell heights. */
  readonly rawZ: number;
}

/** Centroid and second central moments per unit area of a simple polygon. */
function regionMoments(poly: ReadonlyArray<Vec2>): { cx: number; cy: number; mxx: number; mxy: number; myy: number } {
  const c = polygonCentroid(poly);
  const n = poly.length;
  let a = 0, ixx = 0, ixy = 0, iyy = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const x0 = poly[j].x - c.x, y0 = poly[j].y - c.y;
    const x1 = poly[i].x - c.x, y1 = poly[i].y - c.y;
    const cr = x0 * y1 - x1 * y0;
    a += cr;
    ixx += cr * (x0 * x0 + x0 * x1 + x1 * x1);
    iyy += cr * (y0 * y0 + y0 * y1 + y1 * y1);
    ixy += cr * (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0);
  }
  a *= 0.5;
  if (Math.abs(a) < 1e-12) return { cx: c.x, cy: c.y, mxx: 0, mxy: 0, myy: 0 };
  return { cx: c.x, cy: c.y, mxx: ixx / (12 * a), mxy: ixy / (24 * a), myy: iyy / (12 * a) };
}

/** Largest point count over the supported cells. */
function maxSupport(supported: ReadonlyArray<SupportedCell>, cellStart: Int32Array, nx: number): number {
  let m = 0;
  for (const c of supported) {
    const k = c.iy * nx + c.ix;
    m = Math.max(m, cellStart[k + 1] - cellStart[k]);
  }
  return m;
}

/**
 * The local quadratic surface at every grid cell from the plain medians of
 * whole cells: the centred differences
 *
 *   gx  = (m[i+1,j] - m[i-1,j]) / (2 s),  gy likewise,
 *   Hxx = (m[i+1,j+1] - 2 m[i,j+1] + m[i-1,j+1]
 *          + m[i+1,j-1] - 2 m[i,j-1] + m[i-1,j-1]) / (2 s^2),  Hyy likewise,
 *   Hxy = (m[i+1,j+1] - m[i+1,j-1] - m[i-1,j+1] + m[i-1,j-1]) / (4 s^2),
 *
 * at each cell whose 3 x 3 block is nine whole covered cells, the anchor of
 * the model, which is q(p) = g.(p - p_a) + 1/2 (p - p_a)^T H (p - p_a) about
 * the anchor's centre p_a. None of the differences reads the anchor's own
 * median: a Hessian that did would move with that median's sampling error and
 * correct the same cell by it. The medians of a curved cell share one offset
 * to first order, which the differences cancel. Every other cell within
 * MODEL_REACH cells (Chebyshev distance) of an anchor takes the model of the
 * nearest one (fixed breadth-first order); `src` names it, -1 beyond that
 * reach, where the gradient and Hessian are 0 and the curvature term
 * vanishes. A Taylor model is a statement about the neighbourhood it was
 * taken from, so it is not carried across the grid.
 */
function cellQuadratics(
  supported: ReadonlyArray<SupportedCell>,
  nx: number,
  ny: number,
  s: number,
): { gx: Float64Array; gy: Float64Array; xx: Float64Array; xy: Float64Array; yy: Float64Array; src: Int32Array } {
  const n = nx * ny;
  const m = new Float64Array(n).fill(Number.NaN);
  for (const c of supported) if (c.full) m[c.iy * nx + c.ix] = c.rawZ;
  const xx = new Float64Array(n), xy = new Float64Array(n), yy = new Float64Array(n);
  const gx = new Float64Array(n), gy = new Float64Array(n);
  const src = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  const s2 = s * s;
  for (let iy = 1; iy < ny - 1; iy++) {
    for (let ix = 1; ix < nx - 1; ix++) {
      const k = iy * nx + ix;
      let ok = true;
      for (let oy = -1; oy <= 1 && ok; oy++)
        for (let ox = -1; ox <= 1 && ok; ox++) ok = Number.isFinite(m[k + oy * nx + ox]);
      if (!ok) continue;
      xx[k] = (m[k + nx + 1] - 2 * m[k + nx] + m[k + nx - 1] + m[k - nx + 1] - 2 * m[k - nx] + m[k - nx - 1]) / (2 * s2);
      yy[k] = (m[k + nx + 1] - 2 * m[k + 1] + m[k - nx + 1] + m[k + nx - 1] - 2 * m[k - 1] + m[k - nx - 1]) / (2 * s2);
      xy[k] = (m[k + nx + 1] - m[k - nx + 1] - m[k + nx - 1] + m[k - nx - 1]) / (4 * s2);
      gx[k] = (m[k + 1] - m[k - 1]) / (2 * s);
      gy[k] = (m[k + nx] - m[k - nx]) / (2 * s);
      src[k] = k;
      queue[tail++] = k;
    }
  }
  const reach = new Int32Array(n);
  while (head < tail) {
    const i = queue[head++];
    if (reach[i] >= MODEL_REACH) continue;
    const ix = i % nx, iy = (i / nx) | 0;
    for (let oy = -1; oy <= 1; oy++) {
      const jy = iy + oy;
      if (jy < 0 || jy >= ny) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const jx = ix + ox;
        if ((ox === 0 && oy === 0) || jx < 0 || jx >= nx) continue;
        const j = jy * nx + jx;
        if (src[j] >= 0) continue;
        src[j] = src[i];
        reach[j] = reach[i] + 1;
        xx[j] = xx[src[i]];
        xy[j] = xy[src[i]];
        yy[j] = yy[src[i]];
        gx[j] = gx[src[i]];
        gy[j] = gy[src[i]];
        queue[tail++] = j;
      }
    }
  }
  return { gx, gy, xx, xy, yy, src };
}

/**
 * The anchor whose model a covered cell uses: the cell itself when it is an
 * anchor, otherwise the nearest anchor (Euclidean, then fixed row order) at
 * Chebyshev distance exactly MODEL_REACH. An anchor one cell away reads this
 * cell's median in its differences, so its Hessian would move with that
 * median's sampling error. -1 when there is none.
 */
function ownFreeAnchor(src: Int32Array, k: number, nx: number, ny: number): number {
  if (src[k] === k) return k;
  if (src[k] < 0) return -1;
  const ix = k % nx, iy = (k / nx) | 0;
  const r = MODEL_REACH;
  let best = -1, bestD = Infinity;
  for (let jy = iy - r; jy <= iy + r; jy++) {
    if (jy < 0 || jy >= ny) continue;
    for (let jx = ix - r; jx <= ix + r; jx++) {
      if (jx < 0 || jx >= nx) continue;
      if (Math.max(Math.abs(jx - ix), Math.abs(jy - iy)) !== r) continue;
      const j = jy * nx + jx;
      if (src[j] !== j) continue;
      const d = (jx - ix) ** 2 + (jy - iy) ** 2;
      if (d < bestD) { bestD = d; best = j; }
    }
  }
  return best;
}

/**
 * The Hessian averaged over the anchors within Chebyshev distance `r` of each
 * anchor (the anchor included), for the interpolated cells.
 */
function smoothedHessian(
  quad: { xx: Float64Array; xy: Float64Array; yy: Float64Array; src: Int32Array },
  nx: number,
  ny: number,
  r: number,
): { xx: Float64Array; xy: Float64Array; yy: Float64Array } {
  const n = nx * ny;
  const xx = new Float64Array(n), xy = new Float64Array(n), yy = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    if (quad.src[k] !== k) continue;
    const ix = k % nx, iy = (k / nx) | 0;
    let cnt = 0, sxx = 0, sxy = 0, syy = 0;
    for (let jy = Math.max(0, iy - r); jy <= Math.min(ny - 1, iy + r); jy++) {
      for (let jx = Math.max(0, ix - r); jx <= Math.min(nx - 1, ix + r); jx++) {
        const j = jy * nx + jx;
        if (quad.src[j] !== j) continue;
        cnt++;
        sxx += quad.xx[j];
        sxy += quad.xy[j];
        syy += quad.yy[j];
      }
    }
    xx[k] = sxx / cnt;
    xy[k] = sxy / cnt;
    yy[k] = syy / cnt;
  }
  return { xx, xy, yy };
}

function baseZ(base: StockpileBase, x: number, y: number): number {
  return base.kind === 'constant' ? base.zM : base.a * x + base.b * y + base.c;
}

/**
 * Integrate the stockpile volume by area-weighted cells. See the module header.
 */
export function stockpileAreaGrid(input: StockpileAreaGridInput): StockpileAreaGridResult {
  const unit = input.linearUnitToMetres && input.linearUnitToMetres > 0 ? input.linearUnitToMetres : 1;
  const minSupport = Math.max(1, Math.floor(input.minSupportPerCell ?? 1));
  const minCell = input.minCellSizeM ?? DEFAULT_MIN_CELL;
  const maxCell = input.maxCellSizeM ?? DEFAULT_MAX_CELL;
  const maxCells = input.maxCells ?? DEFAULT_MAX_CELLS;
  const polyAreaSrc = polygonArea(input.polygon);

  // Footprint bounding box.
  let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
  for (const v of input.polygon) {
    if (v.x < xmin) xmin = v.x;
    if (v.y < ymin) ymin = v.y;
    if (v.x > xmax) xmax = v.x;
    if (v.y > ymax) ymax = v.y;
  }
  const emptyResult = (): StockpileAreaGridResult => ({
    method: METHOD,
    fillM3: 0, cutM3: 0, netM3: 0,
    cellSizeM: input.cellSizeM ?? maxCell, cellSizeDerived: input.cellSizeM == null,
    polygonAreaM2: polyAreaSrc * unit * unit,
    supportedAreaM2: 0, unobservedAreaM2: polyAreaSrc * unit * unit, supportFraction: 0,
    singleReturnAreaM2: 0, singleReturnFraction: 0,
    coverage: 'refused', uncertaintyModel: 'incomplete', surfaceTermM3: 0, cells: [],
    interpolatedAreaM2: 0, interpolatedFraction: 0,
    excludedAreaM2: polyAreaSrc * unit * unit, excludedFraction: polyAreaSrc > 0 ? 1 : 0,
  });
  if (!(polyAreaSrc > 0) || !Number.isFinite(xmin)) return emptyResult();

  // Uniform read access to either point representation.
  const packed = 'xyz' in input.points ? input.points : null;
  const objs = packed ? null : (input.points as ReadonlyArray<AreaGridPoint>);
  const pointCount = packed ? packed.count : objs!.length;
  const px = (i: number): number => (packed ? packed.xyz[i * 3] : objs![i].x);
  const py = (i: number): number => (packed ? packed.xyz[i * 3 + 1] : objs![i].y);
  const pz = (i: number): number => (packed ? packed.xyz[i * 3 + 2] : objs![i].z);
  let cell = input.cellSizeM ?? deriveCellSize(polyAreaSrc, pointCount, minCell, maxCell);
  const cellDerived = input.cellSizeM == null;
  // A caller-supplied cell size of zero is not nullish, so it survived the
  // `??` above and then made the coarsening loop below multiply zero by two
  // forever. A size that is not a positive finite number describes no grid.
  if (!(cell > 0) || !Number.isFinite(cell)) return emptyResult();
  // Coarsen deterministically if the grid would exceed the cell budget.
  const spanX = xmax - xmin;
  const spanY = ymax - ymin;
  const cellsAt = (c: number): number => (Math.ceil(spanX / c) + 1) * (Math.ceil(spanY / c) + 1);
  // The budget is a memory bound and `maxCell` is a resolution preference, so
  // the budget wins. Guarding the loop with `cell < maxCell` defeated it in
  // exactly the case it exists for: `deriveCellSize` already clamps to
  // `maxCell`, so on a large footprint the loop never ran and the grid
  // allocated the full `nx*ny` — 16 million cells on a 200 km square, on the
  // main thread. Coarsening past the preferred maximum is the lesser answer.
  while (cellsAt(cell) > maxCells) cell *= 2;

  const nx = Math.max(1, Math.ceil(spanX / cell));
  const ny = Math.max(1, Math.ceil(spanY / cell));

  // Bin points into cells by counting sort: one cell index per point, then
  // every cell's heights and positions contiguous in Float64Arrays. No
  // per-cell or per-point JS objects, so memory is ~28 bytes per point.
  const pointCell = new Int32Array(pointCount);
  const cellStart = new Int32Array(nx * ny + 1);
  for (let i = 0; i < pointCount; i++) {
    pointCell[i] = -1;
    const x = px(i), y = py(i);
    if (x < xmin || x > xmax || y < ymin || y > ymax) continue;
    // The bounding-box test above is a cheap pre-filter only; a concave
    // footprint can have bbox-inside points that sit outside the actual
    // polygon (e.g. in the notch of an L-shape), which would otherwise
    // corrupt the surface of whichever cell they land in.
    if (!input.pointsInsideFootprint && !pointInPolygon(input.polygon, x, y)) continue;
    const ix = Math.min(nx - 1, Math.floor((x - xmin) / cell));
    const iy = Math.min(ny - 1, Math.floor((y - ymin) / cell));
    const k = iy * nx + ix;
    pointCell[i] = k;
    cellStart[k + 1]++;
  }
  for (let k = 0; k < nx * ny; k++) cellStart[k + 1] += cellStart[k];
  const binned = new Float64Array(cellStart[nx * ny]);
  const binnedX = new Float64Array(cellStart[nx * ny]);
  const binnedY = new Float64Array(cellStart[nx * ny]);
  {
    const cursor = cellStart.slice(0, nx * ny);
    for (let i = 0; i < pointCount; i++) {
      const k = pointCell[i];
      if (k >= 0) {
        const at = cursor[k]++;
        binned[at] = pz(i);
        binnedX[at] = px(i);
        binnedY[at] = py(i);
      }
    }
  }
  const heightsOf = (k: number): Float64Array => binned.subarray(cellStart[k], cellStart[k + 1]);

  const cells: StockpileCell[] = [];
  /** Unsupported cells inside the footprint, with their clipped centroid. */
  const gaps: Array<{ ix: number; iy: number; areaSrc: number; cx: number; cy: number; mxx: number; mxy: number; myy: number; short: boolean }> = [];
  let fillSrc = 0;
  let cutSrc = 0;
  let supportedAreaSrc = 0;
  let singleReturnAreaSrc = 0;
  // Covered cells for the surface term: grid index, clipped area (m²), point
  // count and NMAD (m). The variance is summed once gap filling has said how
  // much interpolated area each covered cell's median also carries.
  const termCell: number[] = [];
  const termArea: number[] = [];
  const termSupport: number[] = [];
  const termSpread: number[] = [];
  const supported: SupportedCell[] = [];

  // Cells a footprint edge can touch are clipped exactly; every other cell is
  // wholly inside or wholly outside, decided by its centre. Clipping every
  // cell against a many-vertex lasso was O(cells x vertices) with allocation.
  const boundary = markBoundaryCells(input.polygon, xmin, ymin, cell, nx, ny);

  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const cx0 = xmin + ix * cell;
      const cy0 = ymin + iy * cell;
      const cx1 = Math.min(cx0 + cell, xmax);
      const cy1 = Math.min(cy0 + cell, ymax);
      let clipped: ReadonlyArray<Vec2>;
      let areaSrc: number;
      if (boundary[iy * nx + ix] === 1) {
        clipped = clipCellPolygon(input.polygon, cx0, cy0, cx1, cy1);
        areaSrc = polygonArea(clipped);
      } else if (pointInPolygon(input.polygon, (cx0 + cx1) / 2, (cy0 + cy1) / 2)) {
        clipped = [{ x: cx0, y: cy0 }, { x: cx1, y: cy0 }, { x: cx1, y: cy1 }, { x: cx0, y: cy1 }];
        areaSrc = (cx1 - cx0) * (cy1 - cy0);
      } else {
        continue;
      }
      if (areaSrc <= 0) continue; // cell outside the footprint
      const hs = heightsOf(iy * nx + ix);
      if (hs.length < minSupport) {
        // Observed-but-unsupported: recorded, NOT interpolated to zero.
        cells.push({ ix, iy, areaSrc, surfaceZ: Number.NaN, support: hs.length, spread: 0, curvatureZ: 0 });
        const c = regionMoments(clipped);
        // A part of a cell inside the footprint that is thinner than the point
        // spacing the cell size is derived from can hold no point at all: the
        // last column and row, which end at the footprint's bounding box, and
        // any cell a slanted or lasso edge cuts to a thin piece. Its mean
        // width is its area over its longest extent.
        const spacing = cell / SPACING_MULTIPLIER;
        const short = Math.min(cx1 - cx0, cy1 - cy0) < spacing
          || (boundary[iy * nx + ix] === 1 && areaSrc < spacing * longestExtent(clipped));
        gaps.push({ ix, iy, areaSrc, cx: c.cx, cy: c.cy, mxx: c.mxx, mxy: c.mxy, myy: c.myy, short });
        continue;
      }
      // A linear base plane's mean over a region equals the plane evaluated
      // at the region's centroid. For a boundary cell the clipped polygon
      // (not the full grid-cell square) IS the region actually inside the
      // footprint, so the base must be sampled at ITS centroid — the plain
      // cell-centre is only correct for a full interior cell, where the two
      // coincide. The same centroid and the region's second moments about it
      // carry the curvature term (below).
      const full = areaSrc >= cell * cell * (1 - 1e-9);
      const mom = full
        ? { cx: (cx0 + cx1) / 2, cy: (cy0 + cy1) / 2, mxx: (cell * cell) / 12, mxy: 0, myy: (cell * cell) / 12 }
        : regionMoments(clipped);
      supportedAreaSrc += areaSrc;
      // A cell holding ONE return has no spread to estimate: `nmad` answers 0
      // for fewer than two values, and 0 is not "no scatter", it is "not
      // measurable". Such a cell takes that single z as its surface and claims
      // the whole cell's area at that height; in the surface term it takes the
      // pooled per-point variance of the multi-return cells (below). The
      // volume, the support fraction and the coverage verdict do not depend
      // on it. The single-return area is reported so a caller can say how much
      // of the figure stands on one return each. Demoting such a footprint was
      // tried and reverted: a thinly sampled half of a pile is a density
      // difference between cells, which this method exists to be invariant to,
      // and a test said so.
      if (hs.length < 2) singleReturnAreaSrc += areaSrc;
      termCell.push(iy * nx + ix);
      termArea.push(areaSrc * unit * unit);
      termSupport.push(hs.length);
      termSpread.push(0);
      supported.push({ at: cells.length, ix, iy, areaSrc, full, ...mom, rawZ: median(hs) });
      cells.push({ ix, iy, areaSrc, surfaceZ: Number.NaN, support: hs.length, spread: 0, curvatureZ: 0 });
    }
  }

  // Curvature term. The median of a cell's heights is its area-mean height
  // only when the surface is linear inside the cell: over a curved cell it
  // reads the surface along the level line through the cell, not over the
  // whole cell (high on a cap, low in a bowl). With H the local Hessian (see
  // cellQuadratics) and d the offset from the centroid of the cell's part
  // inside the footprint, each cell takes the median of z - 1/2 d^T H d and
  // adds back that quadratic's mean over the part, 1/2 (Hxx Mxx + 2 Hxy Mxy +
  // Hyy Myy) with M the part's second moments per unit area. For a noise-free
  // quadratic surface the result is the area mean of a whole cell whatever the
  // point layout; on a plane it is the plain median. The spread is
  // taken from the same detrended heights, or from the raw heights where the
  // range of the cell's heights holds the result. The linear part stays in the
  // heights: removing it with a gradient from neighbouring medians added
  // more sampling error than it took out.
  const quad = cellQuadratics(supported, nx, ny, cell);
  const anchorX = (a: number): number => xmin + ((a % nx) + 0.5) * cell;
  const anchorY = (a: number): number => ymin + (((a / nx) | 0) + 0.5) * cell;
  const detrended = new Float64Array(maxSupport(supported, cellStart, nx));
  /** Lowest and highest point height of each covered cell, by supported index. */
  const cellLo = new Float64Array(supported.length);
  const cellHi = new Float64Array(supported.length);
  for (let t = 0; t < supported.length; t++) {
    const c = supported[t];
    const k = c.iy * nx + c.ix;
    const from = cellStart[k], to = cellStart[k + 1];
    const a = ownFreeAnchor(quad.src, k, nx, ny);
    const hxx = a < 0 ? 0 : quad.xx[a], hxy = a < 0 ? 0 : quad.xy[a], hyy = a < 0 ? 0 : quad.yy[a];
    const d = detrended.subarray(0, to - from);
    for (let i = from; i < to; i++) {
      const dx = binnedX[i] - c.cx, dy = binnedY[i] - c.cy;
      d[i - from] = binned[i] - 0.5 * (hxx * dx * dx + 2 * hxy * dx * dy + hyy * dy * dy);
    }
    const med = median(d);
    // The area mean of a cell lies between the lowest and highest surface in
    // it, and the cell's points sample that surface, so the result is held to
    // the range of the cell's own heights. Where the surface is smooth the
    // term is far inside that range; next to a step or a crease the quadratic
    // model of the neighbouring medians does not describe the cell, and the
    // range keeps it from moving the cell past what its points show.
    let lo = Infinity, hi = -Infinity;
    for (let i = from; i < to; i++) {
      if (binned[i] < lo) lo = binned[i];
      if (binned[i] > hi) hi = binned[i];
    }
    const modelled = med + 0.5 * (hxx * c.mxx + 2 * hxy * c.mxy + hyy * c.myy);
    const z = Math.min(hi, Math.max(lo, modelled));
    // Where the range holds the cell, the quadratic model does not describe
    // it, so its heights minus that model are not scatter about the surface:
    // the spread comes from the cell's own heights.
    const spread = z === modelled && lo < hi ? nmad(d, med) : nmad(binned.subarray(from, to), c.rawZ);
    cellLo[t] = lo;
    cellHi[t] = hi;
    const dz = z - baseZ(input.base, c.cx, c.cy);
    if (dz >= 0) fillSrc += c.areaSrc * dz;
    else cutSrc += c.areaSrc * -dz;
    termSpread[t] = spread * unit;
    cells[c.at] = { ix: c.ix, iy: c.iy, areaSrc: c.areaSrc, surfaceZ: z, support: to - from, spread, curvatureZ: z - c.rawZ };
  }

  // Gap filling. Interpolated cells add volume but never support: the
  // coverage verdict and the support fraction stay statements about what was
  // observed, and the interpolated share is reported beside them.
  let interpolatedAreaSrc = 0;
  let excludedAreaSrc = 0;
  /** Interpolated area (m²) each covered cell's median carries, by grid index. */
  let carried: Float64Array | null = null;
  if (input.interpolateGaps && gaps.length > 0) {
    const surf = new Float64Array(nx * ny).fill(Number.NaN);
    const centres: Vec2[] = [];
    for (const c of cells) {
      if (Number.isFinite(c.surfaceZ)) {
        surf[c.iy * nx + c.ix] = c.surfaceZ;
        centres.push({ x: xmin + (c.ix + 0.5) * cell, y: ymin + (c.iy + 0.5) * cell });
      }
    }
    const hull = convexHull(centres);
    // Pass 1 (cheap): which gaps lie inside the convex extent of the covered
    // cell centres. Only those may be filled; the rest are excluded as outside
    // the scan. A gap whose part inside the footprint is thinner than the
    // point spacing (cell / SPACING_MULTIPLIER), in the last column or row or
    // cut by a slanted or lasso edge, can hold no point even inside dense
    // coverage. Its full cell's centre can lie past the covered cells, so the
    // centre test counted it as outside the scan. Such a sliver is read at
    // the centroid of its part inside the footprint and counts as inside
    // when that point is less than one cell from the hull. A full cell
    // beyond the last covered cell is still excluded.
    const fillable: number[] = [];
    let fillableAreaSrc = 0;
    const reach = cell * (1 - 1e-6);
    for (let k = 0; k < gaps.length; k++) {
      const g = gaps[k];
      const within = g.short
        ? distanceToConvex(hull, g.cx, g.cy) < reach
        : insideConvex(hull, xmin + (g.ix + 0.5) * cell, ymin + (g.iy + 0.5) * cell);
      if (hull.length < 3 || !within) {
        excludedAreaSrc += g.areaSrc;
      } else {
        fillable.push(k);
        fillableAreaSrc += g.areaSrc;
      }
    }
    interpolatedAreaSrc = fillableAreaSrc;
    const limit = input.maxInterpolatedFraction;
    // A result whose interpolated share exceeds the caller's withhold limit is
    // withheld whatever the interpolated heights are, so they are not
    // computed: the shares are reported, the volume covers observed cells only.
    const skip = limit != null && polyAreaSrc > 0 && fillableAreaSrc / polyAreaSrc > limit;
    if (!skip && fillable.length > 0) {
      // An interpolated height is a weighted mean of covered medians, so its
      // area joins theirs in the surface term: the weights are kept per gap.
      const tGap: number[] = [];
      const tCell: number[] = [];
      const tW: number[] = [];
      const est = idwFill(surf, nx, ny, (g, c, w) => { tGap.push(g); tCell.push(c); tW.push(w); });
      // Each covered cell's height is its area mean; the gap's area mean
      // differs from it by the local quadratic model at the gap, from the
      // gap's nearest anchor a: q(p_g) - q(p_c) + 1/2 tr(H (M_g - M_c)). The
      // terms enter with the weights of the heights, so the gradient part is
      // g.(p_g - weighted centroid of the cells used): near 0 for a gap
      // surrounded evenly, and the slope across the offset for a gap on the
      // rim of a mound, which would otherwise take the height of cells further
      // up the slope. The Hessian here is the mean over the anchors within two
      // cells of a: the quadratic part reaches cells up to three cells away,
      // where a single stencil's noise would outweigh the curvature.
      const gapAt = new Int32Array(nx * ny).fill(-1);
      for (const k of fillable) if (gaps[k].short) gapAt[gaps[k].iy * nx + gaps[k].ix] = k;
      const supAt = new Int32Array(nx * ny).fill(-1);
      for (let t = 0; t < supported.length; t++) supAt[supported[t].iy * nx + supported[t].ix] = t;
      const smooth = smoothedHessian(quad, nx, ny, 2);
      const shift = new Float64Array(nx * ny);
      const shiftW = new Float64Array(nx * ny);
      const gapLo = new Float64Array(nx * ny).fill(Infinity);
      const gapHi = new Float64Array(nx * ny).fill(-Infinity);
      for (let t = 0; t < tGap.length; t++) {
        const kg = gapAt[tGap[t]];
        const ks = supAt[tCell[t]];
        const a = quad.src[tGap[t]];
        if (kg < 0 || ks < 0 || a < 0) continue;
        const g = gaps[kg], c = supported[ks];
        const ax = anchorX(a), ay = anchorY(a);
        const gx = quad.gx[a], gy = quad.gy[a];
        const hxx = smooth.xx[a], hxy = smooth.xy[a], hyy = smooth.yy[a];
        const q = (x: number, y: number): number => {
          const dx = x - ax, dy = y - ay;
          return gx * dx + gy * dy + 0.5 * (hxx * dx * dx + 2 * hxy * dx * dy + hyy * dy * dy);
        };
        const d = q(g.cx, g.cy) - q(c.cx, c.cy)
          + 0.5 * (hxx * (g.mxx - c.mxx) + 2 * hxy * (g.mxy - c.mxy) + hyy * (g.myy - c.myy));
        shift[tGap[t]] += tW[t] * d;
        shiftW[tGap[t]] += tW[t];
        gapLo[tGap[t]] = Math.min(gapLo[tGap[t]], cellLo[ks]);
        gapHi[tGap[t]] = Math.max(gapHi[tGap[t]], cellHi[ks]);
      }
      const gapAreaM2 = new Float64Array(nx * ny);
      for (const k of fillable) {
        const g = gaps[k];
        const gi = g.iy * nx + g.ix;
        // Held to the heights of the points it is interpolated from, as a
        // covered cell is held to its own: across a crease the model of the
        // neighbouring medians can run past anything the scan shows.
        const z = shiftW[gi] > 0
          ? Math.min(gapHi[gi], Math.max(gapLo[gi], est[gi] + shift[gi] / shiftW[gi]))
          : est[gi];
        const dz = z - baseZ(input.base, g.cx, g.cy);
        if (dz >= 0) fillSrc += g.areaSrc * dz;
        else cutSrc += g.areaSrc * -dz;
        if (Number.isFinite(z)) gapAreaM2[gi] = g.areaSrc * unit * unit;
      }
      const wSum = new Float64Array(nx * ny);
      for (let t = 0; t < tGap.length; t++) wSum[tGap[t]] += tW[t];
      carried = new Float64Array(nx * ny);
      for (let t = 0; t < tGap.length; t++) {
        const g = tGap[t];
        if (gapAreaM2[g] > 0) carried[tCell[t]] += gapAreaM2[g] * (tW[t] / wSum[g]);
      }
    }
  } else {
    for (const g of gaps) excludedAreaSrc += g.areaSrc;
  }

  // Surface term. Each covered cell's median has variance
  // v_n · NMAD² / (d_n · n) (see MEDIAN_VAR_FACTOR), unbiased for independent
  // normal heights. A cell holding one return has no spread of its own; it
  // takes the pooled per-point variance of the cells holding two or more,
  // mean(NMAD² / d_n). The volume is linear in the medians, so
  // σ_V² = Σ_c (A_c + interpolated area carried by c)² · Var(median_c).
  let pooledNum = 0;
  let pooledCount = 0;
  for (let t = 0; t < termCell.length; t++) {
    const n = termSupport[t];
    if (n >= 2) {
      pooledNum += (termSpread[t] * termSpread[t]) / nmadSquaredFactor(n);
      pooledCount++;
    }
  }
  const pooledVarM2 = pooledCount > 0 ? pooledNum / pooledCount : 0;
  let surfaceVarM6 = 0;
  for (let t = 0; t < termCell.length; t++) {
    const n = termSupport[t];
    const varMedian = n >= 2
      ? (medianVarianceFactor(n) * termSpread[t] * termSpread[t]) / (nmadSquaredFactor(n) * n)
      : pooledVarM2;
    const coef = termArea[t] + (carried ? carried[termCell[t]] : 0);
    surfaceVarM6 += coef * coef * varMedian;
  }

  const polygonAreaM2 = polyAreaSrc * unit * unit;
  const supportedAreaM2 = supportedAreaSrc * unit * unit;
  const singleReturnAreaM2 = singleReturnAreaSrc * unit * unit;
  const singleReturnFraction = supportedAreaM2 > 0 ? Math.min(1, singleReturnAreaM2 / supportedAreaM2) : 0;
  const supportFraction = polygonAreaM2 > 0 ? Math.min(1, supportedAreaM2 / polygonAreaM2) : 0;

  // Coverage stays a statement about AREA OBSERVED, deliberately. Demoting a
  // sparse-but-complete footprint would contradict the property this method
  // exists for: a density difference between cells must not move the answer,
  // and a thinly sampled half of a pile is exactly that difference. The
  // single-return share is reported beside the surface term.
  const coverage: StockpileAreaGridResult['coverage'] =
    supportFraction >= MEASURED_MIN ? 'measured' : supportFraction >= PREVIEW_MIN ? 'preview' : 'refused';
  const unitVol = unit * unit * unit;

  return {
    method: METHOD,
    fillM3: fillSrc * unitVol,
    cutM3: cutSrc * unitVol,
    netM3: (fillSrc - cutSrc) * unitVol,
    cellSizeM: cell,
    cellSizeDerived: cellDerived,
    polygonAreaM2,
    supportedAreaM2,
    unobservedAreaM2: Math.max(0, polygonAreaM2 - supportedAreaM2),
    supportFraction,
    singleReturnAreaM2,
    singleReturnFraction,
    coverage,
    uncertaintyModel: 'incomplete',
    surfaceTermM3: Math.sqrt(surfaceVarM6),
    cells,
    interpolatedAreaM2: interpolatedAreaSrc * unit * unit,
    interpolatedFraction: polyAreaSrc > 0 ? Math.min(1, interpolatedAreaSrc / polyAreaSrc) : 0,
    excludedAreaM2: excludedAreaSrc * unit * unit,
    excludedFraction: polyAreaSrc > 0 ? Math.min(1, excludedAreaSrc / polyAreaSrc) : 0,
  };
}
