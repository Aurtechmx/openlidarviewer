/**
 * streamingPickSelection.ts
 *
 * Pure, three.js-free selection helper for picking against a set of resident
 * streaming nodes. The algorithm that decides which streaming-node point a
 * click lands on, and whether deeper refinement is still pending for the
 * picked node, is testable here in isolation from the Viewer's mesh-
 * lifecycle plumbing.
 *
 * Invariants enforced by this module (the hardening contract):
 *
 *   1. **Resident-only picks.** The caller is responsible for filtering to
 *      visible, resident nodes before calling `selectStreamingPick`. This
 *      module never sees a stale entry — that defence lives in the Viewer's
 *      pick loop (mesh-still-in-scene + map-still-paired checks) and is
 *      proven by the pick-prune test in `tests/streamingPicking.test.ts`.
 *
 *   2. **Angular-miss fairness.** Selection minimises perpendicular offset
 *      divided by distance along the ray, so a near point and a far point
 *      are judged by the same screen-space yardstick.
 *
 *   3. **Refinement consistency.** When the picked point came from a node
 *      shallower than the deepest currently-resident node, the result's
 *      `streamingRefining` flag is true — the inspector / probe surface this
 *      so the user knows a deeper sibling may snap in shortly.
 *
 *   4. **No silent stale picks.** If the caller hands an empty list, the
 *      result is `null`; the consumer treats that as "no pick", never as
 *      "still the previous pick". Combined with the Viewer-side prune-on-
 *      sighting behaviour, a click against an evicted node returns null
 *      rather than a position from the freed buffer.
 *
 * Used by `Viewer._pickStreamingDetailed`. The Viewer hands a pre-filtered
 * list of `{ positions, depth }` records (one per resident, visible node)
 * plus the ray; this returns the best hit + the refinement flag.
 */

import { nearestPointAlongRay, type Vec3 } from '../navMath';
import { renderLocalPositions } from '../../model/pointFrames';
import { isWithheld, readablePickAccept } from '../../science/withheldPolicy';

/** Whether a picked point is marked Withheld; false with no flags channel or no point. */
export function pickIsWithheld(flags: ArrayLike<number> | null | undefined, index: number | undefined): boolean {
  return !!flags && index !== undefined && index >= 0 && isWithheld(flags[index] ?? 0);
}

/**
 * The pick predicate for one buffer, shared by the static and streaming
 * picks: `accept` as given, and with `skipWithheld` (a measurement pick)
 * also refusing the buffer's Withheld points.
 */
export function pickAcceptFor(
  flags: ArrayLike<number> | null | undefined,
  accept: ((index: number) => boolean) | undefined,
  skipWithheld: boolean,
): ((index: number) => boolean) | undefined {
  return skipWithheld ? readablePickAccept(flags, accept) : accept;
}

/**
 * One resident streaming node's contribution to the pick pass — its decoded
 * position buffer and the octree depth of the node it came from. The Viewer
 * adds these in lockstep with `addStreamingMesh` and prunes them in lockstep
 * with `removeStreamingMesh`, so the pure selection algorithm here never
 * sees an entry that has been evicted from the scene.
 */
export interface StreamingPickNode {
  /** Interleaved xyz positions in render-space coordinates. */
  positions: Float32Array;
  /** Octree depth — used to flag refinement when a shallower node wins. */
  depth: number;
  /**
   * Per-point ASPRS class code, one entry per point (i.e. `positions.length / 3`
   * long). Threaded from the node's decoded chunk so the optional class filter
   * can skip hidden classes. Omitted when no class filter is active — on the
   * all-visible hot path the caller passes no `accept` predicate at all.
   */
  classification?: Uint8Array;
  /**
   * Per-point raw intensity, one entry per point. Threaded so the elevation /
   * intensity filters can reject hidden points from the pick (via
   * `acceptForNode`). `ArrayLike<number>` since decoded intensity is raw
   * `Uint16Array` while static clouds may hold `Float32Array`. Omitted when no
   * such filter is active or the node has no intensity channel.
   */
  intensity?: ArrayLike<number>;
  /** Per-point missing-sample bits, so the intensity filter never passes a missing intensity. */
  attributeInvalid?: ArrayLike<number>;
  /** Per-point classification flags, so a pick can leave Withheld points out. Absent when the node has none. */
  classificationFlags?: ArrayLike<number>;
}

/** The result of `selectStreamingPick` when a node was hit. */
export interface StreamingPickHit {
  /** Index of the winning node within the input array. */
  nodeIndex: number;
  /** Index of the winning point within that node's `positions`. */
  pointIndex: number;
  /** The winning point's xyz coordinates. */
  point: Vec3;
  /**
   * True when the picked node's depth is less than the deepest currently-
   * resident depth — a hint to the user that a deeper sibling is still
   * loading, so the pick may refine momentarily. False when the picked node
   * IS at the deepest resident depth, or when only one depth is resident.
   */
  streamingRefining: boolean;
}

/**
 * The same on-target threshold the Viewer's static-cloud pick uses: angular
 * miss (offset / along the ray) must be under this to accept a hit. Roughly
 * "~within 4° on screen". Centralised here so the two pick paths stay in
 * lockstep — a regression in one is mechanically prevented from drifting
 * out of step with the other.
 */
export const STREAMING_PICK_ANGULAR_TOLERANCE = 0.07;

/**
 * Pure selection: among the resident node entries, return the best on-target
 * hit (or null if none clears the angular tolerance), plus the
 * `streamingRefining` hint.
 *
 * The caller must have already filtered `nodes` down to visible + resident
 * entries (this module makes no assumptions about node-level visibility — that
 * lives in the Viewer's pick loop along with the mesh-parent check).
 *
 * The optional `acceptForNode` factory confines the pick to currently-visible
 * points — "you can't click a point you can't see". For each node it returns a
 * `(index) => boolean` predicate (or `undefined` for no filtering on that
 * node), which the Viewer builds from the active class / elevation / intensity
 * windows against that node's own buffers. Omit it on the all-visible hot path
 * so no per-point call is made and selection is byte-identical to unfiltered.
 *
 * With `skipWithheld`, each node's Withheld points (its `classificationFlags`)
 * are not candidates either, so the hit is the nearest point under the cursor
 * that is not Withheld, within the same angular tolerance.
 */
export function selectStreamingPick(
  nodes: readonly StreamingPickNode[],
  origin: Vec3,
  direction: Vec3,
  acceptForNode?: (node: StreamingPickNode) => ((index: number) => boolean) | undefined,
  skipWithheld = false,
): StreamingPickHit | null {
  if (nodes.length === 0) return null;

  let best:
    | { nodeIndex: number; pointIndex: number; point: Vec3; depth: number; score: number }
    | null = null;
  let maxResidentDepth = -1;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.depth > maxResidentDepth) maxResidentDepth = node.depth;
    // Per-node accept predicate (class + elevation + intensity), or undefined
    // for no filtering — in which case `nearestPointAlongRay` keeps its
    // untouched hot path.
    const accept = pickAcceptFor(node.classificationFlags, acceptForNode?.(node), skipWithheld);
    const hit = nearestPointAlongRay(renderLocalPositions(node), origin, direction, accept);
    if (!hit) continue;
    const score = hit.offset / hit.along;
    if (score >= STREAMING_PICK_ANGULAR_TOLERANCE) continue;
    if (best !== null && score >= best.score) continue;
    best = {
      nodeIndex: i,
      pointIndex: hit.index,
      point: hit.point,
      depth: node.depth,
      score,
    };
  }

  if (best === null) return null;
  return {
    nodeIndex: best.nodeIndex,
    pointIndex: best.pointIndex,
    point: best.point,
    streamingRefining: best.depth < maxResidentDepth,
  };
}
