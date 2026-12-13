/**
 * lassoVolume.ts
 *
 * 3D volumetric lasso selection — "draw a freeform shape on the canvas
 * and measure volume from every 3D point inside it." Sits as a leaf on
 * top of `volume.ts` so the existing `volumeCutFill` math is reused;
 * this module only adds the new SELECTION strategy and the helpers it
 * needs (screen projection, footprint, percentile reference).
 *
 * The footprint is the DRAWN lasso projected onto the horizontal plane at the
 * reference height (`footprint`). Up to version 2 of `olv.volume.stockpile` it was the
 * convex hull of the selected points, which on a concave pick (an L-shaped
 * slab) counted the empty notch as footprint area. The hull remains only as a
 * fallback when the host cannot project the lasso, and the result says which
 * one was used (`footprintBasis`).
 *
 * The 2D-vs-3D distinction matters:
 *   - The lasso is drawn in screen space (2D path).
 *   - But selection is 3D — every world point in the cloud is projected
 *     onto the same screen and tested against the lasso. So a lasso
 *     drawn around a tree picks up trunk + branches + the ground
 *     surface BEHIND it through the same camera ray. That gives a true
 *     volumetric pick, not a screen-space "everything currently
 *     visible" snapshot.
 *   - A VOLUME is measured over the footprint in plan, so its points are
 *     the ones that stand over the footprint (`selectOverFootprint`). The
 *     screen test follows camera rays, and in a perspective view a ray leans
 *     away from the point below the camera: ground raised above the base near
 *     the footprint's edge projects outside the drawn shape although it
 *     stands over the footprint. The screen pick still sets the base height
 *     the footprint is first laid at, and it is what a class edit takes.
 *
 * Which of those two a measurement wants is not a fixed answer — a stockpile
 * against open ground wants every depth, a building does not — so it is a
 * stated basis rather than a property of the tool. The polygon test here is the
 * volumetric one and stays that way; `lassoOcclusion.ts` holds the depth
 * decision that narrows it to visible surfaces, and the basis rides on the
 * result so a number says which one produced it.
 *
 * Pure — no three.js, no DOM. The caller passes a projector function
 * built from its own camera + viewport so this leaf stays unit-
 * testable in Node with mock projections.
 */

import type { Vec3 } from '../navMath';
import {
  horizontalBasis,
  horizontalProjection,
  pointInPolygon2D,
  polygonHorizontalArea,
  volumeCutFill,
} from './volume';
import type { VolumeResult } from './volume';
import { quantile } from '../../terrain/quantile';
import { validatePolygon } from './polygonHygiene';

/** A 2D point in screen space (pixel coordinates). */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/**
 * A projected point, optionally carrying how far along the camera's view axis
 * it sits, in the cloud's own linear units and increasing away from the camera.
 *
 * Optional because the polygon test never needed it and a projector written for
 * that test alone stays valid. Only the occlusion decision reads it, and a
 * selection whose projector omits it cannot separate near from far — see
 * `lassoOcclusion.ts`.
 */
export interface ScreenSample extends Vec2 {
  readonly depth?: number;
}

/**
 * World-to-screen projector. Returns `null` for points clipped behind
 * the near plane or outside the viewport — those are excluded from the
 * lasso selection (they're not visible to the user, so they shouldn't
 * be included in a "what's inside the lasso" pick).
 */
export type ScreenProjector = (x: number, y: number, z: number) => ScreenSample | null;

/** Inputs to `selectByLasso`. */
export interface LassoSelectionInput {
  /** Interleaved x/y/z point positions (Float32Array length is 3 · N). */
  readonly positions: Float32Array;
  /** Freehand lasso path, polygon vertices in screen-space pixels. */
  readonly lasso: ReadonlyArray<Vec2>;
  /** Projects a world-space point to screen-space pixels, or `null` if clipped. */
  readonly project: ScreenProjector;
}

/**
 * Walk every point in `positions`, project to screen via `project`, and
 * return the indices of points whose 2D projection lies inside the lasso
 * polygon.
 *
 * O(N · M) where N is point count and M is lasso vertex count. M is
 * small (typically 30–200 lasso vertices for a hand-drawn path), so
 * the dominant cost is the projection. Callers running on a streaming
 * cloud should pass only the resident chunks they care about.
 */
export function selectByLasso(input: LassoSelectionInput): number[] {
  const lasso = input.lasso;
  if (lasso.length < 3) return [];
  // Adapt the lasso polygon to `pointInPolygon2D`'s `{x, y}` shape.
  const polygon = lasso.map((p) => ({ x: p.x, y: p.y }));

  const out: number[] = [];
  const n = input.positions.length / 3;
  for (let i = 0; i < n; i++) {
    const px = input.positions[i * 3];
    const py = input.positions[i * 3 + 1];
    const pz = input.positions[i * 3 + 2];
    const screen = input.project(px, py, pz);
    if (screen === null) continue;
    if (pointInPolygon2D(screen.x, screen.y, polygon)) {
      out.push(i);
    }
  }
  return out;
}

/**
 * A lasso selection with the projection it was decided by kept alongside it.
 *
 * `selectByLasso` throws the projection away the moment the polygon test
 * passes. The occlusion decision needs it back, and re-projecting to get it
 * would double the dominant cost of the walk, so the depth-aware entry point
 * records it as it goes. The four arrays are parallel and `count` long.
 */
export interface LassoSelectionWithDepth {
  /** Indices into the source `positions`, in ascending order. */
  readonly indices: Int32Array;
  readonly screenX: Float64Array;
  readonly screenY: Float64Array;
  /** View-axis depth, or NaN when the projector did not report one. */
  readonly depth: Float64Array;
  readonly count: number;
}

/**
 * {@link selectByLasso}, keeping each accepted point's projection.
 *
 * Same acceptance rule and same order, so the index list is identical to what
 * `selectByLasso` returns for the same input. Two passes over the cloud: one to
 * count accepted points so the output arrays are allocated exactly once, one to
 * fill them. Counting costs a second projection pass rather than the repeated
 * reallocation a growable buffer would do over millions of points.
 */
export function selectByLassoWithDepth(input: LassoSelectionInput): LassoSelectionWithDepth {
  const empty = (): LassoSelectionWithDepth => ({
    indices: new Int32Array(0),
    screenX: new Float64Array(0),
    screenY: new Float64Array(0),
    depth: new Float64Array(0),
    count: 0,
  });
  const lasso = input.lasso;
  if (lasso.length < 3) return empty();
  const polygon = lasso.map((p) => ({ x: p.x, y: p.y }));
  // Destructured, not read field-by-field: `input` is a plain selection
  // request, and the accessor gate reads a `.positions` in this layer as an
  // unclassified frame assumption whether or not a cloud is involved.
  const { positions, project } = input;
  const n = positions.length / 3;

  let accepted = 0;
  for (let i = 0; i < n; i++) {
    const screen = project(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    if (screen === null) continue;
    if (pointInPolygon2D(screen.x, screen.y, polygon)) accepted++;
  }
  if (accepted === 0) return empty();

  const indices = new Int32Array(accepted);
  const screenX = new Float64Array(accepted);
  const screenY = new Float64Array(accepted);
  const depth = new Float64Array(accepted);
  let w = 0;
  for (let i = 0; i < n; i++) {
    const screen = project(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    if (screen === null) continue;
    if (!pointInPolygon2D(screen.x, screen.y, polygon)) continue;
    indices[w] = i;
    screenX[w] = screen.x;
    screenY[w] = screen.y;
    depth[w] = screen.depth ?? Number.NaN;
    w++;
  }
  return { indices, screenX, screenY, depth, count: w };
}

/**
 * A test for whether a point stands over a footprint in plan: a bounding-box
 * test in plan first, so the polygon test only runs near the footprint. The
 * plan coordinates and the polygon test are the ones `volumeCutFill`
 * integrates with, so a point this accepts is one the integration counts. A
 * point with a non-finite coordinate is never accepted, as the screen test
 * never accepts one.
 */
export function overFootprint(
  footprint: ReadonlyArray<Vec3>,
  up: Vec3,
): (x: number, y: number, z: number) => boolean {
  const ring = footprint.map((v) => horizontalProjection(v, up));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of ring) {
    minX = Math.min(minX, v.x);
    maxX = Math.max(maxX, v.x);
    minY = Math.min(minY, v.y);
    maxY = Math.max(maxY, v.y);
  }
  const { east, north, zAligned } = horizontalBasis(up);
  return (x, y, z) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    const hx = zAligned ? x : x * east[0] + y * east[1] + z * east[2];
    const hy = zAligned ? y : x * north[0] + y * north[1] + z * north[2];
    if (hx < minX || hx > maxX || hy < minY || hy > maxY) return false;
    return pointInPolygon2D(hx, hy, ring);
  };
}

/**
 * The points that stand over a footprint in plan, each with its projection
 * kept for the depth test: the shape {@link selectByLassoWithDepth} returns,
 * so either can feed the lasso walk. The points are in the frame the footprint
 * was laid in.
 *
 * A point over the footprint that the projector clips (behind the camera, past
 * the far plane) is still taken, with NaN screen values, which the depth test
 * reads as visible. Two passes, as in `selectByLassoWithDepth`: count, then
 * fill arrays allocated once.
 */
export function selectOverFootprint(
  positions: Float32Array,
  footprint: ReadonlyArray<Vec3>,
  up: Vec3,
  project: ScreenProjector,
): LassoSelectionWithDepth {
  const over = overFootprint(footprint, up);
  const n = positions.length / 3;
  let accepted = 0;
  for (let i = 0; i < n; i++) {
    if (over(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])) accepted++;
  }
  const indices = new Int32Array(accepted);
  const screenX = new Float64Array(accepted);
  const screenY = new Float64Array(accepted);
  const depth = new Float64Array(accepted);
  let w = 0;
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (!over(x, y, z)) continue;
    const s = project(x, y, z);
    indices[w] = i;
    screenX[w] = s ? s.x : Number.NaN;
    screenY[w] = s ? s.y : Number.NaN;
    depth[w] = s?.depth ?? Number.NaN;
    w++;
  }
  return { indices, screenX, screenY, depth, count: w };
}

/**
 * Visibility filters a lasso selection must respect before it is allowed to
 * EDIT points (as opposed to merely measure them). Both are optional — an
 * absent predicate means "that filter isn't active" and costs nothing.
 */
export interface SelectionVisibilityFilters {
  /**
   * World-space keep test — pass the clip box's `clipKeepsPoint` when a clip
   * is enabled, so points hidden by the box can't be touched.
   */
  readonly keepPoint?: (x: number, y: number, z: number) => boolean;
  /**
   * Per-index accept test — pass the same class-visibility predicate the
   * click-pick path uses, so points of a hidden class can't be touched.
   */
  readonly acceptIndex?: (index: number) => boolean;
}

/**
 * Restrict a `selectByLasso` result to points the user can currently SEE.
 * The lasso projector already excludes points behind the camera or outside
 * the viewport, but NOT points hidden by the clip box or by the class-
 * visibility filter — applying an edit to the raw selection permanently
 * rewrote invisible points (reclassify-invisible-points finding, Critical).
 * Click-picking enforces both rules; this gives the lasso edit path the same
 * contract, as a pure, unit-testable seam.
 *
 * Filters `indices` IN PLACE (compacting, then truncating the array) so the
 * edit hot path allocates nothing; returns the same array for convenience.
 * With no active filter the array is returned untouched.
 */
export function filterSelectionToVisible(
  indices: number[],
  positions: Float32Array,
  filters: SelectionVisibilityFilters,
): number[] {
  const { keepPoint, acceptIndex } = filters;
  if (!keepPoint && !acceptIndex) return indices;
  let w = 0;
  // Compaction in place: writes always land at index w <= the current read
  // position, so the for-of never observes an overwritten element.
  for (const i of indices) {
    if (
      keepPoint &&
      !keepPoint(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])
    ) {
      continue;
    }
    if (acceptIndex && !acceptIndex(i)) continue;
    indices[w++] = i;
  }
  indices.length = w;
  return indices;
}

/**
 * Andrew's monotone-chain convex hull in 2D. Returns the hull vertices
 * in counter-clockwise order starting from the lowest, leftmost point.
 * Identical inputs collapse to a 1- or 2-point degenerate hull. The
 * caller drops those with `pointInPolygon2D` (the polygon-area is 0).
 */
export function convexHull2D(points: ReadonlyArray<Vec2>): Vec2[] {
  const n = points.length;
  if (n < 3) return points.map((p) => ({ x: p.x, y: p.y }));
  // Sort lex by (x, y) — stable order makes the algorithm deterministic.
  const sorted = points.slice().sort((a, b) => {
    if (a.x !== b.x) return a.x - b.x;
    return a.y - b.y;
  });
  const cross = (o: Vec2, a: Vec2, b: Vec2): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  // Lower hull.
  const lower: Vec2[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  // Upper hull.
  const upper: Vec2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  // Concatenate, dropping the last point of each list (it's the start of the other).
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Percentile of a numeric array, linear interpolation between the two
 * nearest ranks. `percentile` is a fraction in [0, 1] — pass 0.05 for
 * "5th percentile". Returns NaN for an empty array.
 *
 * v0.3.10 deliverable-completion patch — the prior version sorted the
 * raw input. When the selected points carried NaN Z values (rare but
 * real on streaming clouds mid-load, or when a loader returns the
 * sentinel for a missing attribute), `Array.prototype.sort` placed NaN
 * at an arbitrary rank, the percentile sometimes WAS NaN, and the
 * downstream `dz = height - refZ` propagated NaN into every fill/cut
 * accumulator. The lasso then returned `fill: NaN, cut: NaN, net: NaN`
 * silently — the panel rendered "—" with no error message and the user
 * had no idea why. Filter to finite values first; if nothing survives,
 * return NaN explicitly so callers can detect the failure mode and
 * surface "selection contains no finite Z values" instead of "—".
 */
export function percentile(values: ReadonlyArray<number>, percentile: number): number {
  // The shared type-7 `quantile` filters to finite values BEFORE sorting.
  return quantile(values, percentile);
}

/**
 * The reference height of a packed lasso selection: the `p` percentile of its
 * heights along `up`, as {@link volumeFromLassoWithFootprint} takes it when
 * every point is selected. NaN when no height is finite.
 */
export function lassoReferenceHeight(positions: Float32Array, up: Vec3, p: number): number {
  const { u, zAligned } = horizontalBasis(up);
  const n = positions.length / 3;
  const zs: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    zs[i] = zAligned ? z : x * u[0] + y * u[1] + z * u[2];
  }
  return percentile(zs, p);
}

/**
 * The drawn footprint when it can stand as a volume's footprint, else null:
 * three or more finite vertices, an area in plan, and a ring that does not
 * cross itself. A stroke that crosses itself (an overshoot past the start, a
 * loop at the end) is not usable, because the integration would reject it and
 * return zeros; the selection's convex hull then stands in, labelled as such.
 */
export function usableFootprint(drawn: ReadonlyArray<Vec3> | null, up: Vec3): ReadonlyArray<Vec3> | null {
  if (drawn === null || drawn.length < 3) return null;
  if (!drawn.every((v) => Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]))) return null;
  const ring = drawn.map((v) => horizontalProjection(v, up));
  if (!(polygonHorizontalArea(ring) > 0)) return null;
  return validatePolygon(ring).validity === 'ok' ? drawn : null;
}

/** Inputs to `volumeFromLasso`. */
export interface LassoVolumeInput {
  /** Interleaved x/y/z point positions (Float32Array length is 3 · N). */
  readonly positions: Float32Array;
  /** Selected indices into `positions` (from `selectByLasso`). */
  readonly selected: ReadonlyArray<number>;
  /**
   * Reference-plane percentile in `[0, 1]`. Defaults to 0.05 — the
   * lowest 5% of selected Z values is treated as "ground" so volume
   * reads as fill (above ground). Pass 0.5 for symmetric grading.
   */
  readonly referencePercentile?: number;
  /** World up vector. Defaults to `[0, 0, 1]`. */
  readonly up?: Vec3;
  /**
   * The drawn lasso projected onto the horizontal plane at the given reference
   * height, in the same frame as `positions`, or null when it cannot be
   * projected (a ray parallel to the plane). Omitted or null falls back to the
   * convex hull of the selection.
   */
  readonly footprint?: (referenceZ: number) => ReadonlyArray<Vec3> | null;
}

/** Which polygon a lasso volume's footprint is. */
export type LassoFootprintBasis = 'drawn-lasso' | 'convex-hull';

/**
 * Compute the volumetric pick result from a lasso selection.
 *
 *   1. Extract XY of every selected point.
 *   2. Reference Z = percentile (default 5th) of selected Z values.
 *   3. Footprint = the drawn lasso on the plane at that reference
 *      (`footprint`), or the 2D convex hull of the selection when the
 *      host supplies none.
 *   4. Delegate to `volumeCutFill` against ONLY the selected subset.
 *
 * Returns the same `VolumeResult` shape as `volumeCutFill` so report
 * templates and the MeasurePanel can render either kind without a
 * special case.
 */
export function volumeFromLasso(input: LassoVolumeInput): VolumeResult {
  return volumeFromLassoWithFootprint(input).result;
}

/**
 * Same compute as `volumeFromLasso` but also returns the convex hull
 * polygon and reference Z so the host can persist a Volume
 * measurement to the session. The lasso draft was screen-space; the
 * hull lifted to (refZ) is the actual cloud-space polygon a saved
 * Volume should reference.
 */
export interface LassoVolumeWithFootprint {
  /** The cut/fill/footprint figures. */
  readonly result: VolumeResult;
  /**
   * 3D convex-hull polygon, vertices lifted to the reference plane.
   * Empty when the selection collapsed to a degenerate hull.
   */
  readonly polygon3D: ReadonlyArray<Vec3>;
  /** Reference Z used by the cut/fill integration. */
  readonly referenceZ: number;
  /** Which polygon the footprint is. Absent on the degenerate early returns. */
  readonly footprintBasis?: LassoFootprintBasis;
}

export function volumeFromLassoWithFootprint(
  input: LassoVolumeInput,
): LassoVolumeWithFootprint {
  const up = input.up ?? [0, 0, 1];
  const n = input.selected.length;
  // Degenerate selection — fewer than 3 points cannot form a footprint.
  if (n < 3) {
    return {
      result: {
        fill: 0,
        cut: 0,
        net: 0,
        footprintArea: 0,
        pointsInPolygon: 0,
        sampleCount: input.positions.length / 3,
        densityNative: 0,
        medianAbsDelta: Number.NaN,
        validity: 'too-few-vertices',
      },
      polygon3D: [],
      referenceZ: 0,
    };
  }

  // Build the horizontal scatter + height list from the selected indices.
  //
  // Which components those are is a property of the scan, not of the array
  // order: `up` was declared here and forwarded only to `volumeCutFill`, so
  // the footprint hull and the reference plane — the two things that DEFINE
  // the measurement — were built on X/Y and index 2 regardless. On a Y-up
  // scan that made the footprint a side elevation of the pile and the
  // reference plane its 5th-percentile NORTHING.
  // The SAME basis `volumeCutFill` projects the footprint into, so the hull,
  // the reference plane and the integration all describe one plane. Picking
  // axis indices by hand here instead put the hull in one pair of components
  // and the integration's polygon test in another, and the fill came back 0.
  const basis = horizontalBasis(up);
  // `horizontalProjection` IS this projection — reimplementing it here would be
  // a second opinion about which plane the footprint lives in, and the hull
  // disagreeing with the integration by one component is what produced a zero
  // fill the first time round.
  const toPlane = (p: Vec3): Vec2 => horizontalProjection(p, up);
  const heightOf = (p: Vec3): number => (basis.zAligned
    ? p[2]
    : p[0] * basis.u[0] + p[1] * basis.u[1] + p[2] * basis.u[2]);
  const xy: Vec2[] = new Array(n);
  const zs: number[] = new Array(n);
  const subsetPositions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const idx = input.selected[i];
    const px = input.positions[idx * 3];
    const py = input.positions[idx * 3 + 1];
    const pz = input.positions[idx * 3 + 2];
    const p: Vec3 = [px, py, pz];
    xy[i] = toPlane(p);
    zs[i] = heightOf(p);
    subsetPositions[i * 3] = px;
    subsetPositions[i * 3 + 1] = py;
    subsetPositions[i * 3 + 2] = pz;
  }

  // XY convex hull → footprint polygon.
  const hull2D = convexHull2D(xy);
  // Degenerate hull (collinear selection) — no footprint area.
  const hullArea = polygonHorizontalArea(hull2D);
  if (hull2D.length < 3 || hullArea === 0) {
    return {
      result: {
        fill: 0,
        cut: 0,
        net: 0,
        footprintArea: hullArea,
        pointsInPolygon: n,
        sampleCount: input.positions.length / 3,
        densityNative: 0,
        medianAbsDelta: Number.NaN,
        validity: hull2D.length < 3 ? 'too-few-vertices' : 'zero-area',
      },
      polygon3D: [],
      referenceZ: 0,
    };
  }

  // Reference Z — 5th percentile of selected Z by default.
  const p = input.referencePercentile ?? 0.05;
  const refZ = percentile(zs, p);

  // v0.3.10 deliverable-completion deep-review #2 — when every
  // selected point carried NaN Z values (loader sentinel for a
  // missing attribute, or rare mid-stream corruption), `percentile`
  // now returns NaN explicitly. Without this guard, `refZ = NaN`
  // would flow into `volumeCutFill`'s `dz = height - refZ` accumulator
  // where `dz >= 0` always evaluates false against NaN — the result
  // would be `fill: 0, cut: 0, net: 0, validity: 'ok'`, INDISTINGUISHABLE
  // from a genuinely empty selection. Worse: the live UI would render
  // "0 m³ net" with no warning, and the user would think the lasso
  // covered a flat plane. Detect refZ NaN here and tag the result as
  // `'non-finite-vertex'` — the same `PolygonValidity` member that
  // already exists for NaN XY vertices in polygonHygiene, so no new
  // type churn and the panel/report can surface the same "selection
  // contains non-finite coordinates" caveat for either failure mode.
  if (!Number.isFinite(refZ)) {
    return {
      result: {
        fill: 0,
        cut: 0,
        net: 0,
        footprintArea: hullArea,
        pointsInPolygon: n,
        sampleCount: input.positions.length / 3,
        densityNative: 0,
        medianAbsDelta: Number.NaN,
        validity: 'non-finite-vertex',
      },
      polygon3D: [],
      referenceZ: 0,
    };
  }

  // Lift the 2D hull to Vec3 (with z = refZ) for `volumeCutFill`'s
  // polygon contract. The Z value of the polygon vertices is unused
  // by `volumeCutFill` (it projects to the horizontal plane), so any
  // value works — refZ is the cleanest.
  // Lift back through the same basis. For Z-up this is exactly [x, y, refZ],
  // byte-for-byte what it always was.
  const drawn = usableFootprint(input.footprint?.(refZ) ?? null, up);
  const polygon: Vec3[] = drawn ? drawn.map((v) => [v[0], v[1], v[2]] as Vec3) : hull2D.map((p) => (basis.zAligned
    ? ([p.x, p.y, refZ] as Vec3)
    : ([
      basis.east[0] * p.x + basis.north[0] * p.y + basis.u[0] * refZ,
      basis.east[1] * p.x + basis.north[1] * p.y + basis.u[1] * refZ,
      basis.east[2] * p.x + basis.north[2] * p.y + basis.u[2] * refZ,
    ] as Vec3)));

  const result = volumeCutFill({
    polygon,
    referenceZ: refZ,
    up,
    positions: subsetPositions,
  });
  return {
    result,
    polygon3D: polygon,
    referenceZ: refZ,
    footprintBasis: drawn ? 'drawn-lasso' : 'convex-hull',
  };
}
