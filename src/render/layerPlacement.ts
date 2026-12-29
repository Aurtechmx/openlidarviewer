/**
 * layerPlacement.ts — the fold operations for a layer's Float64 placement.
 *
 * Cross-layer placement (docs/architecture/float64-transform.md): the
 * cross-layer consumers — picking, terrain gather, lasso, profiles, volumes,
 * camera bounds — learn a layer's `sourceToProject` translation WITHOUT the
 * data ever moving. Each consumer folds the translation at its own boundary
 * using one of these helpers, so the fold is written once and the identity
 * case (a lone layer anchoring its own frame, and every layer while mounting
 * stays disabled) is checked once.
 *
 * Pure functions, no three.js, no DOM — Node-testable like the frame maths
 * they compose with.
 */
import type { LayerSpatialTransform } from '../geo/ProjectSpatialFrame';
import { resolveSceneOrigin } from '../io/coordinateBridge';
import type { LayerCompatibility } from '../model/layerCompatibility';

type Vec3 = readonly [number, number, number];
export interface Aabb {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
}

/**
 * Whether a transform moves anything. `null`/`undefined` reads as identity so
 * call sites can hold "no placement yet" without a sentinel object.
 */
export function isIdentityPlacement(
  t: LayerSpatialTransform | null | undefined,
): boolean {
  return (
    !t ||
    (t.sourceToProject[0] === 0 &&
      t.sourceToProject[1] === 0 &&
      t.sourceToProject[2] === 0)
  );
}

/**
 * A layer's cached source-local AABB, placed into the project frame. The
 * identity returns the SAME object (no allocation, bit-identical) — that is
 * what makes wiring this into the bounds path a provable no-op today.
 */
export function placeAabb(aabb: Aabb, t: LayerSpatialTransform | null | undefined): Aabb {
  if (isIdentityPlacement(t)) return aabb;
  const d = t!.sourceToProject;
  return {
    min: [aabb.min[0] + d[0], aabb.min[1] + d[1], aabb.min[2] + d[2]],
    max: [aabb.max[0] + d[0], aabb.max[1] + d[1], aabb.max[2] + d[2]],
  };
}

/**
 * A project-frame ray expressed in a layer's source-local frame, so picking
 * can run over the raw positions unchanged: transform the RAY down, pick,
 * then lift the hit back with {@link placePoint}. Directions are unaffected
 * by a translation, so only the ray origin moves. Identity returns the same
 * origin object.
 */
export function rayOriginToLayer(
  rayOrigin: Vec3,
  t: LayerSpatialTransform | null | undefined,
): Vec3 {
  if (isIdentityPlacement(t)) return rayOrigin;
  const d = t!.projectToSource;
  return [rayOrigin[0] + d[0], rayOrigin[1] + d[1], rayOrigin[2] + d[2]];
}

/** A source-local point lifted into the project frame. Identity: same object. */
export function placePoint(
  p: Vec3,
  t: LayerSpatialTransform | null | undefined,
): Vec3 {
  if (isIdentityPlacement(t)) return p;
  const d = t!.sourceToProject;
  return [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
}

/**
 * The per-layer offset a shared accumulator (terrain grid, lasso walk,
 * profile sampler, volume estimator) adds while iterating one layer's
 * points. Always a concrete tuple — hot loops read three scalars from it —
 * and [0,0,0] for the identity, so `x + off[0]` costs an add of zero rather
 * than a branch per point.
 */
const ZERO: Vec3 = [0, 0, 0];
export function accumulatorOffset(
  t: LayerSpatialTransform | null | undefined,
): Vec3 {
  return isIdentityPlacement(t) ? ZERO : t!.sourceToProject;
}

/** A layer as the scene's origin reads it. */
export interface DrawnLayerEntry {
  readonly cloud: { readonly sourceOrigin?: Vec3 | null };
  readonly placement?: LayerSpatialTransform | null;
  readonly compatibility?: LayerCompatibility;
}

/**
 * The origin a layer is drawn, picked and sampled from: its file origin less
 * its placement. A scene point of the layer plus this is its file coordinate.
 * Loaders floor file origins and the project origin is floored too, so the
 * subtraction is exact and layers in one frame give equal values.
 */
export function drawnOriginOf({ cloud, placement }: DrawnLayerEntry): [number, number, number] | null {
  const o = cloud.sourceOrigin;
  const d = accumulatorOffset(placement);
  return o ? [o[0] - d[0], o[1] - d[1], o[2] - d[2]] : null;
}

/**
 * The one origin every layer is drawn from, or null when they share none.
 *
 * Layers read from one file origin share it as they are. Layers read from
 * different ones share an origin only when each is `verified`, the verdict
 * that places a layer on x, y and z. A layer placed in x and y alone keeps its
 * own height origin, and equal ones do not make a shared height reference. A
 * stream, or a layer with no verdict yet, is not in the project frame.
 */
export function sharedDrawnOrigin(layers: readonly DrawnLayerEntry[]): [number, number, number] | null {
  const oneFileOrigin = resolveSceneOrigin(layers.map((l) => l.cloud.sourceOrigin)) !== null;
  return oneFileOrigin || layers.every((l) => l.compatibility === 'verified')
    ? resolveSceneOrigin(layers.map(drawnOriginOf))
    : null;
}

/**
 * Copy one layer's interleaved XYZ buffer into a shared accumulator at element
 * `off`, folding the layer's placement. An identity placement bulk-copies with
 * `set` (byte-for-byte, so a scene with nothing mounted assembles exactly the
 * pre-fold buffer); a real translation adds the offset per component. Returns
 * the next write offset so callers chain buffers without tracking lengths.
 */
export function placeBufferInto(
  dest: Float32Array,
  off: number,
  pos: Float32Array,
  placement: LayerSpatialTransform | null | undefined,
): number {
  const [dx, dy, dz] = accumulatorOffset(placement);
  if (dx === 0 && dy === 0 && dz === 0) {
    dest.set(pos, off);
  } else {
    for (let i = 0; i < pos.length; i += 3) {
      dest[off + i] = pos[i] + dx;
      dest[off + i + 1] = pos[i + 1] + dy;
      dest[off + i + 2] = pos[i + 2] + dz;
    }
  }
  return off + pos.length;
}

/** Sextuple bounds `[minX, minY, minZ, maxX, maxY, maxZ]`. */
export type BoundsSextuple = [number, number, number, number, number, number];

/**
 * Merge visible layers' cached AABBs into one bounds sextuple, folding each
 * layer's placement first. This is THE scene-bounds merge — camera framing
 * and the orbit clamp both call it, so the two can never disagree on where
 * the visible data sits. `streamingBounds` is a streaming source's own
 * sextuple (already in its render frame), merged as-is. Returns null when
 * nothing contributes.
 */
export function mergePlacedBounds(
  layers: Iterable<{
    readonly bounds: Aabb;
    readonly placement?: LayerSpatialTransform | null;
  }>,
  streamingBounds?: readonly number[] | null,
): BoundsSextuple | null {
  let any = false;
  const out: BoundsSextuple = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const layer of layers) {
    const b = placeAabb(layer.bounds, layer.placement);
    for (let a = 0; a < 3; a++) {
      if (b.min[a] < out[a]) out[a] = b.min[a];
      if (b.max[a] > out[a + 3]) out[a + 3] = b.max[a];
    }
    any = true;
  }
  if (streamingBounds && streamingBounds.length >= 6) {
    for (let a = 0; a < 3; a++) {
      if (streamingBounds[a] < out[a]) out[a] = streamingBounds[a];
      if (streamingBounds[a + 3] > out[a + 3]) out[a + 3] = streamingBounds[a + 3];
    }
    any = true;
  }
  return any ? out : null;
}

/**
 * Whether a terrain export may be anchored at one origin.
 *
 * The gather folds each contributor's project placement into its positions, so
 * a contributor carrying a non-identity placement puts the surface in the
 * PROJECT frame, whose origin is not the layer's. A lone contributor is always
 * anchorable: its placement is a pure translation in the one CRS the frame
 * shares, so the export is anchored at its origin less that placement (the
 * project origin, see `terrainExportOrigin`). With several contributors, true
 * only when none is placed and all share one source origin; the caller then
 * publishes no origin rather than a wrong one.
 */
export function contributorsShareOneOrigin(
  entries: ReadonlyArray<{
    readonly placement?: LayerSpatialTransform | null;
    readonly cloud: { readonly sourceOrigin?: readonly [number, number, number] | null };
  }>,
): boolean {
  if (entries.length === 1) return true;
  if (entries.some((e) => e.placement != null && !isIdentityPlacement(e.placement))) return false;
  const os = entries.map((e) => e.cloud.sourceOrigin)
    .filter((o): o is readonly [number, number, number] => Array.isArray(o));
  return os.every((o) => o[0] === os[0][0] && o[1] === os[0][1] && o[2] === os[0][2]);
}

/**
 * Whether the export anchor (the active scan) is one of the layers the gather
 * read. With the active scan hidden, locked or isolated away, the surface is
 * another scan's, so the active scan's origin and CRS must not place it.
 * A null anchor (streamed scan, or none) is not judged here.
 */
export function anchorIsContributor(entries: ReadonlyArray<{ readonly cloud: unknown }>, anchor: unknown): boolean {
  return anchor == null || entries.some((e) => e.cloud === anchor);
}

type ContributorEntry = Parameters<typeof contributorsShareOneOrigin>[0][number];

/**
 * Whether a terrain export may be anchored at `anchor`'s own origin, judged on
 * `entries`: the layers a run read, looked up by the ids it recorded (an id no
 * longer loaded is `undefined`). A layer read and since closed leaves the
 * frame unknown, so the answer is false.
 */
export function anchoredOnReadLayers(entries: ReadonlyArray<ContributorEntry | undefined>, anchor: unknown): boolean {
  const kept = entries.filter((e): e is ContributorEntry => e !== undefined);
  return kept.length === entries.length && contributorsShareOneOrigin(kept) && anchorIsContributor(kept, anchor);
}
