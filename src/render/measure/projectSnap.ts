/**
 * projectSnap.ts
 *
 * Snapping and support grading in the PROJECT frame, across every eligible
 * layer.
 *
 * Measurement vertices live in the project frame, but each layer's positions
 * stay in its own source-local frame and reach the project frame through a
 * translation (the layer placement). The grid index built by
 * {@link buildPointSnapIndex} is therefore kept per layer, over the layer's
 * untouched positions, and the frame change happens at the query boundary:
 * the query is mapped into the layer's frame (`query - offset`, in float64),
 * the layer's index answers, and the hit is mapped back (`local + offset`).
 * Nothing is copied or re-quantised, so a large offset costs no float32
 * precision and a placement change only swaps an offset; the grid is reused.
 *
 * Grids are cached by the identity of the positions array, so adding a layer
 * builds one grid, and a visibility, lock or placement change builds none.
 * Each grid leaves out the layer's Withheld points (`withheldPolicy.ts`), so a
 * snap and the support grade read the same points as terrain, volumes and
 * profiles; a different flags array for the same positions rebuilds the grid.
 *
 * The layer set is pulled lazily from a provider on the first query after
 * {@link ProjectSnapIndex.invalidate}; callers invalidate on the events that
 * change it. Results do not depend on load order or on which layer is active:
 * ties resolve by layer id, then point index, and support counts are sums.
 */

import type { PointCloud } from '../../model/PointCloud';
import { sourcePositions } from '../../model/pointFrames';
import {
  buildPointSnapIndex,
  countPointsWithinRadius,
  isOnMeasuredReturn,
  POINT_PREFERENCE_MARGIN,
  snapBest,
  snapToNearestPoint,
  type PointSnapIndex,
  type Segments,
  type SnapResult,
  type Vec3,
} from './snap';
import { BOX_EDGES, boxCorners, boxFromCorners } from './geometry';
import type { Measurement } from './types';
import type { Vec3 as Point3 } from '../navMath';

/** The camera fields the snap radius reads; either projection. */
interface SnapCamera {
  readonly isPerspectiveCamera?: boolean;
  readonly isOrthographicCamera?: boolean;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly fov?: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly zoom?: number;
}

/**
 * A screen-space radius of `px` as a world distance at `query`, on a view
 * `h` CSS px high: by depth under a perspective camera, and one scale at
 * every depth under an orthographic one. 0 (no snap) for any other camera.
 */
export function snapWorldRadius(query: Vec3, cam: SnapCamera, h: number, px: number): number {
  if (cam.isOrthographicCamera) return (px * ((cam.top ?? 0) - (cam.bottom ?? 0))) / (cam.zoom || 1) / h;
  if (!cam.isPerspectiveCamera) return 0;
  const depth = Math.hypot(query[0] - cam.position.x, query[1] - cam.position.y, query[2] - cam.position.z);
  return (px * 2 * depth * Math.tan(((cam.fov ?? 0) * Math.PI) / 360)) / h;
}

/**
 * The edges the overlay draws for `m`, as polylines for geometry snap: an
 * Area or Volume ring with its closing side, a box's twelve edges and a
 * height's two legs, rather than the stored points.
 */
export function measurementSnapEdges(m: Measurement, up: Point3): Point3[][] {
  const p = m.points;
  if (m.kind === 'box' && p.length >= 2) {
    const c = boxCorners(boxFromCorners(p[0], p[1]), up);
    return BOX_EDGES.map(([a, b]) => [c[a], c[b]]);
  }
  if (m.kind === 'height' && p.length >= 2) {
    const [a, b] = p;
    const rise = (b[0] - a[0]) * up[0] + (b[1] - a[1]) * up[1] + (b[2] - a[2]) * up[2];
    return [[a, [b[0] - rise * up[0], b[1] - rise * up[1], b[2] - rise * up[2]], b]];
  }
  if ((m.kind === 'area' || m.kind === 'volume') && p.length >= 3) return [[...p, p[0]]];
  return [p];
}

/** One layer offered for snapping: its source-local xyz and placement offset. */
export interface SnapLayerSource {
  readonly id: string;
  readonly local: Float32Array;
  /** Source-local to project translation (zero for an unplaced layer). */
  readonly offset: Vec3;
  /** The layer holds voxel centroids of a reduced display sample, not returns. */
  readonly reduced?: boolean;
  /** The layer's classification-flags channel; its Withheld points are not snapped to. */
  readonly flags?: ArrayLike<number>;
}

/** A snap hit with the layer it came from (`position` is in the project frame). */
export type ProjectSnapResult = SnapResult & { layerId: string };

/** Per-vertex support signals, as consumed by the measurement trust grade. */
export interface VertexSupport {
  snappedToPoint: boolean;
  pointsWithinRadius: number;
  /**
   * The vertex sits only on points of a voxel-reduced layer: a centroid of the
   * display sample, not a return. False when a whole layer has a point there.
   */
  onReducedSample: boolean;
}

/** An offered layer with its grid. */
export interface ReadyLayer {
  readonly id: string;
  readonly index: PointSnapIndex;
  readonly offset: Vec3;
  readonly reduced: boolean;
}

export class ProjectSnapIndex {
  private _layers: ReadyLayer[] | null = null;
  private _provider: (() => readonly SnapLayerSource[]) | null = null;
  private readonly _grids = new WeakMap<Float32Array, { readonly flags: ArrayLike<number> | undefined; readonly index: PointSnapIndex }>();
  private _warmQueued = false;
  private _warming = false;

  /**
   * @param defer Optional task scheduler. When given, grids for newly offered
   *   layers are built one per task while warming is on (see
   *   {@link setWarming}), so the build runs between frames instead of inside
   *   the first click that needs it.
   */
  private readonly _defer: ((task: () => void) => void) | undefined;

  constructor(defer?: (task: () => void) => void) {
    this._defer = defer;
  }

  /** Set where the eligible layers come from (visible, unlocked, static). */
  setProvider(provider: (() => readonly SnapLayerSource[]) | null): void {
    this._provider = provider;
    this.invalidate();
  }

  /** The eligible layer set, a visibility/lock state or a placement changed. */
  invalidate(): void {
    this._layers = null;
    this._queueWarm();
  }

  /**
   * Build missing grids ahead of need, one per deferred task, only while on.
   * The measure tool turns it on while it is open, so a scan nobody measures
   * never pays for a grid. A query still builds any grid it finds missing, so
   * results never depend on this.
   */
  setWarming(on: boolean): void {
    this._warming = on;
    this._queueWarm();
  }

  private _queueWarm(): void {
    if (!this._warming || !this._defer || !this._provider || this._warmQueued) return;
    this._warmQueued = true;
    this._defer(() => this._warmStep());
  }

  /** Build at most one missing grid, then yield and continue with the next. */
  private _warmStep(): void {
    this._warmQueued = false;
    if (!this._warming) return;
    const missing = (this._provider?.() ?? []).find(
      (src) => src.local.length >= 3 && !this._hasGrid(src),
    );
    if (!missing) return;
    this._gridFor(missing);
    this._warmQueued = true;
    this._defer?.(() => this._warmStep());
  }

  /** True when a layer with points is offered, without building any grid. */
  get offered(): boolean {
    return (this._provider?.() ?? []).some((src) => src.local.length >= 3);
  }

  /** True when at least one layer has points to snap to. */
  get available(): boolean {
    return this._ready().length > 0;
  }

  /** Nearest real return across all layers within `maxDistance` of `query`. */
  nearest(query: Vec3, maxDistance: number): ProjectSnapResult | null {
    let best: ProjectSnapResult | null = null;
    for (const layer of this._ready()) {
      const hit = snapToNearestPoint(layer.index, toLayer(query, layer.offset), maxDistance);
      if (!hit) continue;
      if (best === null || hit.distance < best.distance) {
        const p = hit.position;
        best = {
          ...hit,
          position: [p[0] + layer.offset[0], p[1] + layer.offset[1], p[2] + layer.offset[2]],
          layerId: layer.id,
        };
      }
    }
    return best;
  }

  /**
   * Closest snap of any kind: a real return from any layer, or constructed
   * geometry from existing measurements. A real return wins a near-tie, the
   * same rule {@link snapBest} applies within one cloud.
   */
  best(segments: Segments, query: Vec3, maxDistance: number, up?: Vec3): SnapResult | null {
    const geometry = snapBest(EMPTY_GRID, segments, query, maxDistance, up);
    const point = this.nearest(query, maxDistance);
    if (!point) return geometry;
    if (!geometry) return point;
    return point.distance <= geometry.distance + POINT_PREFERENCE_MARGIN ? point : geometry;
  }

  /** The offered layers whose id is in `only`, or every offered layer when `only` is not given. */
  supporting(only: ReadonlySet<string> | null = null): readonly ReadyLayer[] {
    const layers = this._ready();
    return only ? layers.filter((layer) => only.has(layer.id)) : layers;
  }

  /**
   * Support under one vertex by the points of `layers`: whether it sits on a
   * real return (within half a nominal point spacing) and how many returns lie
   * within four spacings. A layer's spacing is its own grid cell size, so each
   * layer is judged on its own density; the counts add. A layer with no usable
   * cell size (one point, no extent) keeps the single-layer behaviour when it
   * is the only layer, and otherwise contributes only when the vertex sits on
   * its point.
   */
  support(p: Vec3, layers: readonly ReadyLayer[] = this._ready()): VertexSupport {
    let snapped = false;
    let onWhole = false;
    let within = 0;
    for (const layer of layers) {
      const q = toLayer(p, layer.offset);
      const idx = layer.index;
      const useGrid = Number.isFinite(idx.cellSize) && idx.cellSize > 0;
      // On a real return by the bounded local-spacing rule, per layer.
      const onPoint = isOnMeasuredReturn(idx, q);
      if (onPoint) snapped = true;
      if (onPoint && !layer.reduced) onWhole = true;
      if (useGrid) within += countPointsWithinRadius(idx, q, idx.cellSize * 4);
      else if (layers.length === 1) within += idx.count;
      else if (onPoint) within += 1;
    }
    return { snappedToPoint: snapped, pointsWithinRadius: within, onReducedSample: snapped && !onWhole };
  }

  private _ready(): ReadyLayer[] {
    if (this._layers) return this._layers;
    const out: ReadyLayer[] = [];
    for (const src of this._provider?.() ?? []) {
      if (src.local.length < 3) continue;
      out.push({ id: src.id, index: this._gridFor(src), offset: src.offset, reduced: src.reduced === true });
    }
    // Id order makes cross-layer ties independent of load order.
    out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this._layers = out;
    return out;
  }

  private _hasGrid(src: SnapLayerSource): boolean {
    const held = this._grids.get(src.local);
    return held !== undefined && held.flags === src.flags;
  }

  /** The layer's grid, built when missing or when its flags array changed. */
  private _gridFor(src: SnapLayerSource): PointSnapIndex {
    const held = this._grids.get(src.local);
    if (held !== undefined && held.flags === src.flags) return held.index;
    const index = buildPointSnapIndex(src.local, src.flags);
    this._grids.set(src.local, { flags: src.flags, index });
    return index;
  }
}

const EMPTY_GRID = buildPointSnapIndex(new Float32Array(0));

function toLayer(q: Vec3, off: Vec3): Vec3 {
  return off[0] === 0 && off[1] === 0 && off[2] === 0 ? q : [q[0] - off[0], q[1] - off[1], q[2] - off[2]];
}

/** The slice of a viewer layer entry that decides snap eligibility. */
export interface SnapLayerEntry {
  readonly cloud: PointCloud;
  readonly mesh: { readonly visible: boolean };
  readonly locked?: boolean;
  readonly placement?: { readonly sourceToProject: Vec3 } | null;
}

/**
 * Layers offered to snapping: visible, unlocked static layers with their
 * project-frame offset. A streaming scan has no resident array, so it turns
 * snapping off for the whole scene.
 */
export function eligibleSnapLayers(
  entries: Iterable<readonly [string, SnapLayerEntry]>,
  streaming: boolean,
): SnapLayerSource[] {
  const out: SnapLayerSource[] = [];
  if (streaming) return out;
  for (const [id, e] of entries) {
    if (!e.mesh.visible || e.locked) continue;
    out.push({
      id, local: sourcePositions(e.cloud), offset: e.placement?.sourceToProject ?? [0, 0, 0],
      reduced: e.cloud.pointReduction === 'voxel-centroids',
      flags: e.cloud.classificationFlags,
    });
  }
  return out;
}
