/**
 * lassoVolumeCompute.ts — the lasso-volume walk, lifted out of the Viewer.
 *
 * This is the orchestration that sits between a screen-space lasso and
 * `volumeFromLassoWithFootprint`: count candidates, pick a stride, walk each
 * static cloud and each resident streaming node, pack the selected points, and
 * assemble the result with its honesty caveats.
 *
 * It takes a HOST rather than the Viewer, the same shape that worked for the
 * export adapter. The Viewer supplies a projector it built from its camera, so
 * nothing here imports three.js: the module stays inside the layer-boundaries
 * rule and is unit-testable without a WebGL context, which the method was not
 * while it lived on the class.
 *
 * The per-cloud walk stays separate from the streaming walk because static
 * clouds report per-cloud indices to the highlight pipeline and streaming ones
 * do not. Both feed ONE pooled candidate set before the depth test runs, so a
 * layer can hide another layer; a per-source depth buffer could not see that.
 *
 * The walk runs in passes. The screen pass takes the points whose projection
 * falls inside the drawn shape, and sets the base height the footprint is laid
 * at. The volume integrates that footprint in plan, so the footprint pass then
 * takes the points that stand over it, and those are what is measured: in a
 * perspective view, ground raised above the base near the footprint's edge
 * projects outside the drawn shape, and a screen pick would leave that part of
 * the footprint without points. The footprint is laid again at the base of the
 * points over it while that base still moves. Without an unprojector, or with
 * a shape that cannot be laid as a footprint, the screen pick is measured over
 * its own convex hull; with fewer than three points over the footprint, the
 * screen pick is measured over the drawn footprint.
 */

import type { PointCloud } from '../../model/PointCloud';
import { sourcePositions } from '../../model/pointFrames';
import type { LayerSpatialTransform } from '../../geo/ProjectSpatialFrame';
import { accumulatorOffset } from '../layerPlacement';
import type { VolumeBudgetDecision } from './volumeBudget';
import { decideVolumeBudget } from './volumeBudget';
import {
  lassoReferenceHeight,
  overFootprint,
  selectByLassoWithDepth,
  selectOverFootprint,
  usableFootprint,
  volumeFromLassoWithFootprint,
} from './lassoVolume';
import type { LassoFootprintBasis } from './lassoVolume';
import { viewOffNadirDeg, type LassoUnprojector } from './lassoProjector';
import type {
  LassoSelectionWithDepth,
  ScreenProjector,
  SelectionVisibilityFilters,
  Vec2,
} from './lassoVolume';
import type { Vec3 } from '../navMath';
import { isWithheld } from '../../science/withheldPolicy';
import type { VolumeWithheldCounts } from './types';
import { labelsReliable, reductionFields, type CloudReduction } from './volumeReduction';
/** A resident streaming node as the lasso walk needs to see it. */
export interface StreamingLassoPart {
  /** The node's decoded positions, render-local — which is world for a stream. */
  readonly positions: Float32Array;
  /**
   * What this node currently SHOWS, for a given walk stride. Taken as a
   * function of the stride because the walk chooses it from the point budget
   * after the parts are assembled, and `acceptIndex` reads the node's own
   * buffer rather than the strided copy.
   */
  filters(stride: number): SelectionVisibilityFilters | null;
  /** The node's own per-point flag bytes, or absent when it carries none. */
  readonly flags?: Uint8Array;
  /** The node's own ASPRS classification codes, or absent when it carries none. */
  readonly classification?: Uint8Array;
}

/** A resident node as the parts builder needs to read it. */
export interface StreamingChunkView {
  readonly positions: Float32Array;
  readonly classification?: Uint8Array;
  readonly intensity?: Uint16Array;
  readonly classificationFlags?: Uint8Array;
  /** Missing-sample bits per point; the intensity filter never passes a missing intensity. */
  readonly attributeInvalid?: Uint8Array;
}

/**
 * Pair every resident node with the filters that decide what it shows.
 *
 * Built here rather than at the call site so the positions and the filters
 * cannot drift apart: a node's `acceptIndex` reads that node's own
 * classification, and indexing two lists separately is how one node's points
 * end up judged by another node's attributes.
 *
 * `clipKeep` is applied to the node's RENDER-LOCAL coordinates unchanged. A
 * streaming mesh sits at the scene origin, so those are the world coordinates
 * three.js clips against, unlike a static layer, which is source-local plus its
 * placement and needs the offset folded in first. It is a predicate or null
 * rather than a box plus a flag, so there is no shape in which a clip is
 * "enabled" and the test that implements it is missing.
 */
export function streamingLassoParts(
  chunks: ReadonlyArray<StreamingChunkView>,
  clipKeep: ((x: number, y: number, z: number) => boolean) | null,
  acceptFor: (chunk: StreamingChunkView) => ((index: number) => boolean) | null,
): StreamingLassoPart[] {
  return chunks.map((chunk) => ({
    positions: chunk.positions,
    flags: chunk.classificationFlags,
    classification: chunk.classification,
    filters: (stride: number) => lassoVisibilityFilters(clipKeep, acceptFor(chunk), stride),
  }));
}

/**
 * Drop the points a layer is not currently showing, from a selection that
 * carries its projection.
 *
 * All four arrays compact together: the depth test reads `indices`,
 * `screenX`, `screenY` and `depth` by one running offset, so dropping a hidden
 * point from one alone would pair the survivors with another point's screen
 * position. In place, so the hot path allocates nothing.
 */
function applyVisibility(
  raw: LassoSelectionWithDepth,
  positions: Float32Array,
  filters: SelectionVisibilityFilters | null,
): LassoSelectionWithDepth {
  const keep = filters?.keepPoint;
  const accept = filters?.acceptIndex;
  if (!keep && !accept) return raw;
  const { indices, screenX, screenY, depth } = raw;
  let w = 0;
  for (let r = 0; r < raw.count; r++) {
    const pi = indices[r];
    if (keep && !keep(positions[pi * 3], positions[pi * 3 + 1], positions[pi * 3 + 2])) continue;
    if (accept && !accept(pi)) continue;
    indices[w] = pi; screenX[w] = screenX[r]; screenY[w] = screenY[r]; depth[w] = depth[r];
    w++;
  }
  return { indices, screenX, screenY, depth, count: w };
}

/**
 * Drop the points the producer marked Withheld from a selection, in place,
 * the way the terrain gather does (`sampleStridedTerrain`): scientific
 * processing leaves them out (`withheldPolicy.ts`), Overlap and every other
 * marking are read as normal. `flags` indexes the source's OWN buffer, so the
 * walk's strided index is multiplied back by `stride` first.
 *
 * Returns the compacted selection and the number dropped, or `null` when the source has no flags channel
 * that lines up with its points: the count is then unknown, not zero, and
 * nothing is dropped. A voxel-reduced cloud lands here, because its centroids
 * carry no flags, and none are invented for them.
 */
export function dropWithheld(
  sel: LassoSelectionWithDepth,
  flags: Uint8Array | undefined,
  pointCount: number,
  stride: number,
): { readonly sel: LassoSelectionWithDepth; readonly dropped: number | null } {
  if (!flags || flags.length !== pointCount) return { sel, dropped: null };
  const step = Math.max(1, Math.floor(stride));
  const { indices, screenX, screenY, depth } = sel;
  let w = 0;
  for (let r = 0; r < sel.count; r++) {
    const pi = indices[r];
    if (isWithheld(flags[pi * step])) continue;
    indices[w] = pi; screenX[w] = screenX[r]; screenY[w] = screenY[r]; depth[w] = depth[r];
    w++;
  }
  return { sel: { indices, screenX, screenY, depth, count: w }, dropped: sel.count - w };
}

/**
 * Drop the points in an ASPRS noise class (7 low noise, 18 high noise) from a
 * selection, in place. `classification` indexes the source's OWN buffer, so
 * the walk's strided index is multiplied back by `stride`. A missing or
 * misaligned channel drops nothing, so an unclassified source reads as before.
 */
export function dropNoise(
  sel: LassoSelectionWithDepth,
  classification: ArrayLike<number> | undefined,
  pointCount: number,
  stride: number,
): { readonly sel: LassoSelectionWithDepth; readonly dropped: number } {
  if (!alignedClasses(classification, pointCount)) return { sel, dropped: 0 };
  const codes = classification as ArrayLike<number>;
  const step = Math.max(1, Math.floor(stride));
  const { indices, screenX, screenY, depth } = sel;
  let w = 0;
  for (let r = 0; r < sel.count; r++) {
    const pi = indices[r];
    if (isNoiseClass(codes[pi * step])) continue;
    indices[w] = pi;
    screenX[w] = screenX[r];
    screenY[w] = screenY[r];
    depth[w] = depth[r];
    w++;
  }
  return { sel: { indices, screenX, screenY, depth, count: w }, dropped: sel.count - w };
}

import { alignedClasses, isNoiseClass } from '../../terrain/ground/classificationFilter';
import { describeLassoSelectionBasis, rejectOccluded } from './lassoOcclusion';
import type { LassoDepthField, LassoSelectionBasis, OcclusionOutcome } from './lassoOcclusion';
export type { LassoSelectionBasis } from './lassoOcclusion';
export { makeLassoProjector, makeLassoUnprojector } from './lassoProjector';
// Re-exported through this cluster so the Viewer keeps one import for the
// whole lasso walk rather than gaining an edge per helper.
export { sourcePositions } from '../../model/pointFrames';

/**
 * Pair a clip-box test with a per-point accept, or null when neither hides
 * anything and the walk should skip the filter entirely.
 *
 * `clipKeep` is called with PROJECT-frame coordinates, because that is the
 * frame the clip box is defined in and the frame the walk's placed copy is
 * already in — no offset is re-applied.
 *
 * `accept` is called with an index into the cloud's OWN buffer. The walk's
 * indices address its strided copy, so `stride` undoes that here rather than
 * at each call site, where getting it wrong would accept the wrong points
 * silently.
 */
export function lassoVisibilityFilters(
  clipKeep: ((x: number, y: number, z: number) => boolean) | null,
  accept: ((index: number) => boolean) | null,
  stride: number,
): SelectionVisibilityFilters | null {
  if (!clipKeep && !accept) return null;
  const step = Math.max(1, Math.floor(stride));
  return {
    keepPoint: clipKeep ?? undefined,
    acceptIndex: accept ? (i) => accept(i * step) : undefined,
  };
}


/**
 * A strided copy of an interleaved xyz buffer, keeping every `stride`-th
 * point. Used when the adaptive budget downsamples a heavy workload.
 * O(n / stride) on the source length; allocates one new array. Indices are
 * remapped back to source space by the caller so the highlight pipeline still
 * points at real per-cloud points.
 *
 * Moved here with the walk: it was module-local in the Viewer and had no other
 * caller.
 */
export function stridePositions(src: Float32Array, stride: number): Float32Array {
  if (stride <= 1) return src;
  const points = Math.floor(src.length / 3);
  const kept = Math.floor(points / stride);
  const out = new Float32Array(kept * 3);
  for (let i = 0; i < kept; i++) {
    const srcIdx = i * stride * 3;
    out[i * 3] = src[srcIdx];
    out[i * 3 + 1] = src[srcIdx + 1];
    out[i * 3 + 2] = src[srcIdx + 2];
  }
  return out;
}

/**
 * A strided copy, with the layer's Float64 placement folded into every kept
 * point so both the selection (projected against the shared-frame camera) and
 * the packed volume points are in the project frame. Identity placement makes
 * this exactly {@link stridePositions}: `stride <= 1` returns `src` untouched
 * (no allocation, byte-identical) and a real stride adds an offset of zero —
 * so the lasso stays a provable no-op while mounting is disabled.
 */
export function stridePlacedPositions(
  src: Float32Array,
  stride: number,
  placement?: LayerSpatialTransform | null,
): Float32Array {
  const [dx, dy, dz] = accumulatorOffset(placement);
  const identity = dx === 0 && dy === 0 && dz === 0;
  if (stride <= 1 && identity) return src;
  const step = Math.max(1, stride);
  const points = Math.floor(src.length / 3);
  const kept = stride <= 1 ? points : Math.floor(points / stride);
  const out = new Float32Array(kept * 3);
  for (let i = 0; i < kept; i++) {
    const srcIdx = i * step * 3;
    out[i * 3] = src[srcIdx] + dx;
    out[i * 3 + 1] = src[srcIdx + 1] + dy;
    out[i * 3 + 2] = src[srcIdx + 2] + dz;
  }
  return out;
}

/**
 * A layer's points in the PROJECT-LOCAL frame: the cloud's source-local buffer
 * with its Float64 placement folded in, optionally strided.
 *
 * The cloud-taking form of {@link stridePlacedPositions}, and the one call
 * sites should reach for. Passing `cloud.positions` and the placement as two
 * separate arguments is how a layer gets placed twice or not at all; passing
 * the cloud lets the accessor own the pairing, and names the frame the result
 * is in at the call site.
 *
 * Identity placement with `stride <= 1` returns the source buffer itself, so
 * this is byte-identical to a raw read in the shipped single-layer
 * configuration and allocates nothing.
 */
export function copyPlacedPositions(
  cloud: PointCloud,
  stride: number,
  placement?: LayerSpatialTransform | null,
): Float32Array {
  return stridePlacedPositions(sourcePositions(cloud), stride, placement);
}

/** A layer as this walk needs to see it. */
export interface LassoCloudEntry {
  readonly cloud: PointCloud;
  /** Float64 placement into the shared project frame; null/absent = identity. */
  readonly placement?: LayerSpatialTransform | null;
}

/**
 * What the walk needs from the Viewer.
 *
 * Deliberately narrow: a projector, the layers that may take part, the
 * streaming position arrays, and one predicate. Everything else the method
 * used to reach for (canvas, camera, scene) is resolved by the caller before
 * it gets here.
 */
export interface LassoVolumeHost {
  /** Screen projector built from the live camera. Returns null behind the near/far planes. */
  readonly project: ScreenProjector;
  /**
   * Inverse of `project` onto a horizontal plane, so the drawn lasso can be the
   * volume's footprint, measured from the points that stand over it in plan.
   * Omitted falls back to the selection's convex hull over the screen pick.
   */
  readonly unprojectToHeight?: LassoUnprojector;
  /** Layers eligible to contribute, already filtered for visibility and lock. */
  readonly integrable: ReadonlyArray<readonly [string, LassoCloudEntry]>;
  /**
   * Drawn, locked layers, which never contribute. Read only when the walk
   * finds too few points, to tell a shape over a locked scan from an empty one.
   */
  readonly locked?: ReadonlyArray<readonly [string, LassoCloudEntry]>;
  /**
   * Resident streaming nodes, each paired with the filters that decide what it
   * SHOWS, or an empty array when nothing streams.
   *
   * Positions and filters travel together rather than as two parallel lists,
   * because the only thing keeping two lists aligned would be the order a map
   * happened to iterate in.
   *
   * A node's positions are render-local, and a streaming mesh sits at the scene
   * origin, so render-local IS the world frame the clipping planes are given to
   * three.js in. No offset is re-applied — which is also why this is a separate
   * entry from {@link visibilityFor}, whose static buffers are source-local
   * plus placement.
   */
  readonly streamingParts: ReadonlyArray<StreamingLassoPart>;
  /** Whether this cloud was reduced to fit the device budget. */
  wasReduced(cloud: PointCloud): boolean;
  /**
   * How this cloud was reduced, when it was. A voxel reduction holds centroids
   * whose class and flags are not the points' own; a stride keeps original
   * records. When a host supplies no answer, a reduced cloud is read as voxel
   * centroids, the conservative case.
   */
  reductionOf?(cloud: PointCloud): CloudReduction | undefined;
  /**
   * The clip box and class/elevation/intensity filters that decide what this
   * layer currently SHOWS, or null when nothing is hiding anything.
   *
   * A MEASUREMENT must not be taken over points the user cannot see, for the
   * same reason an edit must not rewrite them (reclassify-invisible-points,
   * Critical) — and more so, because a measurement is a claim about the scene
   * on screen. Clip a stockpile away from the road cut behind it, lasso the
   * pile, and the clipped-away low returns still set the reference percentile
   * and inflate the fill, with nothing in the result saying so.
   *
   * `positions` passed to `keepPoint` are in the PROJECT frame, already
   * placed, which is the frame the clip box is defined in. The index handed to
   * `acceptIndex` is the index into the cloud's OWN buffer, so the walk undoes
   * its stride first.
   */
  visibilityFor(entry: LassoCloudEntry, stride: number): SelectionVisibilityFilters | null;
  /** The scan's up axis, for the footprint hull and the reference plane. */
  readonly worldUp: Vec3;
}

export interface LassoVolumeComputeInput {
  readonly host: LassoVolumeHost;
  readonly lasso: ReadonlyArray<Vec2>;
  readonly referencePercentile: number;
  /**
   * Which selection basis to measure on. Defaults to `'through-surfaces'`,
   * which is what every lasso volume taken before this existed was measured on:
   * a default that changed would give a stored measurement a different value on
   * re-run without anything in the file saying why.
   */
  readonly basis?: LassoSelectionBasis;
  /**
   * Keep points the producer marked Withheld. Default false: a volume is
   * scientific processing, which leaves them out (`withheldPolicy.ts`).
   */
  readonly includeWithheld?: boolean;
  /**
   * Told why when the walk returns null, so the caller can say what to do
   * next instead of one generic line. The output type stays as it is.
   */
  readonly onEmpty?: (reason: LassoEmptyReason) => void;
}

/**
 * Why a lasso found fewer than three points: a filter or the clip box hid
 * them, only Withheld or noise points were inside, the visible-surface basis
 * left the rest out as hidden behind nearer surfaces, the points inside are
 * on a locked layer, or there were simply too few. The toast for each is `lassoEmptyReasonText` (LassoVolumeTool.ts).
 */
export type LassoEmptyReason = 'hidden' | 'withheld-or-noise' | 'occluded' | 'locked' | 'too-few';

/** What the occlusion decision did, for the caller to state alongside the figure. */
export interface LassoSelectionBasisReport {
  /** The basis asked for. */
  readonly requested: LassoSelectionBasis;
  /** The basis actually measured on — `through-surfaces` when no tolerance could be estimated. */
  readonly effective: LassoSelectionBasis;
  /** Present when occlusion was requested: why it did or did not run. */
  readonly outcome?: OcclusionOutcome;
  /** Candidates the polygon accepted before the depth test. */
  readonly candidateCount: number;
  /** Candidates the depth test rejected as hidden. 0 when it did not run. */
  readonly occludedCount: number;
  /** Depth-buffer cell size in screen pixels. 0 when the test did not run. */
  readonly cellSizePx: number;
  /** Accepted depth spread behind a cell's nearest point, cloud units. 0 when it did not run. */
  readonly depthTolerance: number;
  /**
   * The clause a toast, panel or report states the basis with. Built here so
   * every surface that shows a lasso figure says the same thing about it.
   */
  readonly clause: string;
}

/** The host's answer for `cloud`, or the conservative one when it gives none. */
function reductionFor(host: LassoVolumeHost, cloud: PointCloud): CloudReduction | undefined {
  if (host.reductionOf) return host.reductionOf(cloud);
  return host.wasReduced(cloud)
    ? { mode: 'voxel-centroids', resident: cloud.pointCount, declared: cloud.declaredPointCount ?? cloud.pointCount }
    : undefined;
}

export interface LassoVolumeComputeOutput {
  readonly selectedPositions: Float32Array;
  readonly selectedCount: number;
  readonly selectionByCloudId: Map<string, ReadonlyArray<number>>;
  readonly budget: VolumeBudgetDecision;
  readonly anySourceReduced: boolean;
  /** How far the view leaned from straight down at the lasso's centre, in degrees; absent without an unprojector. */
  readonly viewOffNadirDeg?: number;
  /**
   * True when at least one selected point came from a streaming source. The
   * completeness of a streaming source is a property of the transfer, not of
   * the footprint, so a caller that states an authority has to know whether
   * the figure rests on one at all.
   */
  readonly streamingContributed: boolean;
  /**
   * Whether the clip box or a visibility filter held candidates back, so the
   * figure describes the visible subset rather than everything inside the
   * drawn shape. A viewer who clipped deliberately wants exactly that; one who
   * forgot a class was hidden needs telling.
   */
  readonly selectionRestrictedByVisibility: boolean;
  readonly polygon3D: ReadonlyArray<[number, number, number]>;
  readonly referenceZ: number;
  /** Whether the footprint is the drawn lasso or the convex-hull fallback. */
  readonly footprintBasis?: LassoFootprintBasis;
  readonly result: ReturnType<typeof volumeFromLassoWithFootprint>['result'];
  readonly selectionBasis: LassoSelectionBasisReport;
  /** Source, Withheld-excluded and analysed point counts for this walk. */
  readonly withheld: VolumeWithheldCounts;
}

/** The drawn, locked layers of `clouds`, for {@link LassoVolumeHost.locked}. */
export function drawnLockedEntries<E extends { readonly mesh: { readonly visible: boolean }; readonly locked?: boolean }>(
  clouds: ReadonlyMap<string, E>,
): Array<readonly [string, E]> {
  return [...clouds].filter(([, e]) => e.mesh.visible && e.locked === true);
}

/** Whether the shape holds at least three shown points of a drawn, locked layer. */
function lockedLayerInside(
  host: LassoVolumeHost,
  lasso: ReadonlyArray<{ x: number; y: number }>,
  stride: number,
): boolean {
  let inside = 0;
  for (const [, entry] of host.locked ?? []) {
    const positions = copyPlacedPositions(entry.cloud, stride, entry.placement);
    const raw = selectByLassoWithDepth({ positions, lasso, project: host.project });
    if (raw.count === 0) continue;
    inside += applyVisibility(raw, positions, host.visibilityFor(entry, stride)).count;
    if (inside >= 3) return true;
  }
  return false;
}

/** How one pass of the walk picks candidates from a source's strided copy. */
type LassoPicker = (positions: Float32Array) => LassoSelectionWithDepth;

/** A pass's depth-test candidates, with where each one stands. */
interface LassoDepthPool extends LassoDepthField {
  /** x,y,z of each candidate, in the frame the walk picked in. */
  readonly xyz: Float32Array;
}

/** How a pass treats what it picks. */
interface LassoPassOptions {
  readonly basis: LassoSelectionBasis;
  readonly excludeWithheld: boolean;
  /** Keep the depth-test candidates and where they stand, for a later pass's occluders. */
  readonly keepPool?: boolean;
  /** Surfaces that join the depth test without being measured. */
  readonly occluders?: LassoDepthField;
}

/** What one pass of the walk measured, and what it held back on the way. */
interface LassoPass {
  /** The selected points, packed x,y,z. */
  readonly selectedPositions: Float32Array;
  readonly totalSelected: number;
  readonly selectionByCloudId: Map<string, ReadonlyArray<number>>;
  /** Whether a streaming node supplied a selected point. */
  readonly streamingContributed: boolean;
  readonly anySourceReduced: boolean;
  readonly reductions: ReadonlyArray<CloudReduction | undefined>;
  /** Whether the clip box or a visibility filter held any candidate back. */
  readonly anyHidden: boolean;
  /** Points the visibility filters held back, and points the Withheld or noise drop removed (for the empty reason). */
  readonly hiddenCount: number;
  readonly droppedCount: number;
  /** Candidates that reached the depth test. */
  readonly candidateCount: number;
  readonly sourceCount: number;
  readonly withheldDropped: number;
  /** False as soon as one contributing source has no flags channel: its Withheld count is then unknown. */
  readonly withheldKnown: boolean;
  readonly noiseDropped: number;
  /** The depth test's verdict was applied. */
  readonly occlusionApplied: boolean;
  readonly occlusionOutcome?: OcclusionOutcome;
  readonly cellSizePx: number;
  readonly depthTolerance: number;
  /** The depth-test candidates, when asked for and the depth test ran. */
  readonly pool?: LassoDepthPool;
}

/**
 * One pass of the walk: pick each source's candidates, drop what is hidden,
 * Withheld or noise, run the depth test over everything pooled, and pack what
 * survives.
 *
 * Occluders join the depth test without being measured: a footprint pass
 * hands in the screen pass's candidates that stand outside the footprint, so a
 * surface the drawn shape shows in front of a footprint point still hides it.
 */
function walkLasso(host: LassoVolumeHost, stride: number, pick: LassoPicker, opts: LassoPassOptions): LassoPass {
  const { excludeWithheld, occluders } = opts;
  const selectionByCloudId = new Map<string, ReadonlyArray<number>>();
  let anySourceReduced = false;
  const reductions: Array<CloudReduction | undefined> = [];
  /** Whether the clip box or a visibility filter held any candidate back. */
  let anyHidden = false;
  /** Points the visibility filters held back, and points the Withheld or noise drop removed (for the empty reason). */
  let hiddenCount = 0;
  let droppedCount = 0;

  // Every source's candidates are gathered BEFORE anything is rejected. The
  // depth buffer has to be one buffer over all of them: a building in one layer
  // hides the ground in another, and a per-source buffer would never see that.
  const parts: Array<{ readonly id: string | null; readonly positions: Float32Array; readonly sel: LassoSelectionWithDepth }> = [];
  let candidateCount = 0;
  // Withheld points leave at the input, before the depth buffer and the
  // estimators see them. `withheldKnown` turns false as soon as one
  // contributing source has no flags channel: its count is then unknown.
  let withheldDropped = 0;
  let withheldKnown = true;
  let sourceCount = 0;
  let noiseDropped = 0;
  const takeWithheld = (
    sel: LassoSelectionWithDepth,
    flags: Uint8Array | undefined,
    points: number,
    classification: Uint8Array | undefined,
  ): LassoSelectionWithDepth => {
    sourceCount += sel.count;
    const before = sel.count;
    let kept = sel;
    if (excludeWithheld) {
      const out = dropWithheld(sel, flags, points, stride);
      if (out.dropped === null) withheldKnown = false;
      else withheldDropped += out.dropped;
      kept = out.sel;
    }
    const noise = dropNoise(kept, classification, points, stride);
    noiseDropped += noise.dropped;
    droppedCount += before - noise.sel.count;
    return noise.sel;
  };

  // Static clouds, walked independently so per-cloud indices can go back to
  // the highlight pipeline.
  for (const [id, entry] of host.integrable) {
    const positions = copyPlacedPositions(entry.cloud, stride, entry.placement);
    const raw = pick(positions);
    if (raw.count === 0) continue;
    // Hidden points leave before anything is measured or pooled into the depth
    // buffer, so neither the volume nor the occlusion test can see them.
    const visible = applyVisibility(raw, positions, host.visibilityFor(entry, stride));
    hiddenCount += raw.count - visible.count;
    if (visible.count === 0) continue;
    if (visible.count < raw.count) anyHidden = true;
    // A voxel-reduced cloud's points are centroids, which have no flags of
    // their own and the first class of their group: its Withheld and noise counts are
    // unknown whatever arrays it holds. A strided cloud keeps its records.
    const reduction = reductionFor(host, entry.cloud);
    const trusted = labelsReliable(reduction);
    const flags = trusted ? entry.cloud.classificationFlags : undefined;
    const classes = trusted ? entry.cloud.classification : undefined;
    const sel = takeWithheld(visible, flags, entry.cloud.pointCount, classes);
    if (sel.count === 0) continue;
    if (reduction) anySourceReduced = true;
    reductions.push(reduction);
    parts.push({ id, positions, sel });
    candidateCount += sel.count;
  }

  // Streaming clouds contribute to the volume but not to the highlight: the
  // streaming renderer owns its own colour buffers, so per-mesh indexing is a
  // separate piece of work.
  for (const part of host.streamingParts) {
    const src = part.positions;
    const positions = stride === 1 ? src : stridePositions(src, stride);
    const raw = pick(positions);
    if (raw.count === 0) continue;
    // The same rule the static layers get: a clip box or a class filter that
    // hides a point hides it from the measurement too. Leaving this out meant a
    // clip bound the static layers and not a resident stream.
    const visible = applyVisibility(raw, positions, part.filters(stride));
    hiddenCount += raw.count - visible.count;
    if (visible.count === 0) continue;
    if (visible.count < raw.count) anyHidden = true;
    const sel = takeWithheld(visible, part.flags, src.length / 3, part.classification);
    if (sel.count === 0) continue;
    parts.push({ id: null, positions, sel });
    candidateCount += sel.count;
  }

  // The depth test, over the pooled candidates and then any occluders. `keep`
  // is indexed by the same running offset the parts were appended at.
  let keep: Uint8Array | null = null;
  let occlusionOutcome: OcclusionOutcome | undefined;
  let cellSizePx = 0;
  let depthTolerance = 0;
  let pool: LassoDepthPool | undefined;
  if (opts.basis === 'occluded-excluded' && candidateCount > 0) {
    const extra = occluders?.count ?? 0;
    const screenX = new Float64Array(candidateCount + extra);
    const screenY = new Float64Array(candidateCount + extra);
    const depth = new Float64Array(candidateCount + extra);
    let off = 0;
    for (const part of parts) {
      screenX.set(part.sel.screenX.subarray(0, part.sel.count), off);
      screenY.set(part.sel.screenY.subarray(0, part.sel.count), off);
      depth.set(part.sel.depth.subarray(0, part.sel.count), off);
      off += part.sel.count;
    }
    if (occluders && extra > 0) {
      screenX.set(occluders.screenX.subarray(0, extra), off);
      screenY.set(occluders.screenY.subarray(0, extra), off);
      depth.set(occluders.depth.subarray(0, extra), off);
    }
    const decision = rejectOccluded({ screenX, screenY, depth, count: candidateCount + extra });
    occlusionOutcome = decision.outcome;
    cellSizePx = decision.cellSizePx;
    depthTolerance = decision.depthTolerance;
    if (decision.applied) keep = decision.keep;
    if (opts.keepPool) pool = { screenX, screenY, depth, count: candidateCount, xyz: new Float32Array(candidateCount * 3) };
  }

  const subsetParts: Float32Array[] = [];
  let totalSelected = 0;
  let base = 0;
  // Streaming parts carry a null id; a part that survives the depth test is a
  // streaming contribution to the figure.
  let streamingContributed = false;
  for (const part of parts) {
    const { sel, positions, id } = part;
    // Kept indices, in the source array's own space.
    const kept: number[] = [];
    for (let i = 0; i < sel.count; i++) {
      if (keep === null || keep[base + i] === 1) kept.push(sel.indices[i]);
      if (pool) {
        const idx = sel.indices[i];
        const o = (base + i) * 3;
        pool.xyz[o] = positions[idx * 3];
        pool.xyz[o + 1] = positions[idx * 3 + 1];
        pool.xyz[o + 2] = positions[idx * 3 + 2];
      }
    }
    base += sel.count;
    if (kept.length === 0) continue;
    if (id !== null) {
      // Strided indices are in the reduced array's space; translate back so the
      // highlight lights up the right points in the source cloud.
      selectionByCloudId.set(id, stride === 1 ? kept : kept.map((i) => i * stride));
    } else {
      streamingContributed = true;
    }
    totalSelected += kept.length;
    const packed = new Float32Array(kept.length * 3);
    for (let i = 0; i < kept.length; i++) {
      const idx = kept[i];
      packed[i * 3] = positions[idx * 3];
      packed[i * 3 + 1] = positions[idx * 3 + 1];
      packed[i * 3 + 2] = positions[idx * 3 + 2];
    }
    subsetParts.push(packed);
  }

  let len = 0;
  for (const p of subsetParts) len += p.length;
  const selectedPositions = new Float32Array(len);
  let off = 0;
  for (const p of subsetParts) {
    selectedPositions.set(p, off);
    off += p.length;
  }

  return {
    selectedPositions, totalSelected, selectionByCloudId, streamingContributed, anySourceReduced, reductions,
    anyHidden, hiddenCount, droppedCount, candidateCount, sourceCount, withheldDropped, withheldKnown, noiseDropped,
    occlusionApplied: keep !== null, occlusionOutcome, cellSizePx, depthTolerance, pool,
  };
}

/** The candidates of `pool` that stand outside a footprint, as occluders for a pass over it. */
function occludersOutside(pool: LassoDepthPool, over: (x: number, y: number, z: number) => boolean): LassoDepthField {
  const screenX = new Float64Array(pool.count);
  const screenY = new Float64Array(pool.count);
  const depth = new Float64Array(pool.count);
  let n = 0;
  for (let i = 0; i < pool.count; i++) {
    if (over(pool.xyz[i * 3], pool.xyz[i * 3 + 1], pool.xyz[i * 3 + 2])) continue;
    screenX[n] = pool.screenX[i];
    screenY[n] = pool.screenY[i];
    depth[n] = pool.depth[i];
    n++;
  }
  return { screenX, screenY, depth, count: n };
}

/**
 * Most passes over the footprint. The first lays it at the screen pick's base.
 * The points over it can have a slightly different base, so each later pass
 * lays it again at the base of the points the last one measured, and a pass
 * that leaves the base unchanged ends the loop. In a near-vertical view the
 * footprint's edge moves by millimetres between passes, so the cap only ends
 * the loop on an unusual shape; the last footprint is then measured as laid.
 */
const FOOTPRINT_PASSES = 3;

/**
 * Run the walk. Returns null when there is nothing trustworthy to report:
 * a degenerate lasso, or fewer than three points selected.
 */
export function computeLassoVolume(
  input: LassoVolumeComputeInput,
): LassoVolumeComputeOutput | null {
  const { host, lasso, referencePercentile } = input;
  const requestedBasis: LassoSelectionBasis = input.basis ?? 'through-surfaces';
  if (lasso.length < 3) { input.onEmpty?.('too-few'); return null; }

  // Count candidates BEFORE walking (every static cloud plus every resident
  // streaming node) so the budget can decide whether to stride or walk
  // exhaustively. The decision rides on the result so the caption can say the
  // walk was sampled, and at what share.
  let candidatePointCount = 0;
  for (const [, entry] of host.integrable) candidatePointCount += entry.cloud.pointCount;
  for (const part of host.streamingParts) candidatePointCount += part.positions.length / 3;

  const budget = decideVolumeBudget({
    candidatePointCount,
    // Footprint area isn't known until selection, so the density branch sits
    // out. The ceiling branch still fires on cloud size, which is the bigger
    // lever in practice.
    footprintAreaM2: 0,
  });
  const stride = budget.stride;
  const excludeWithheld = !input.includeWithheld;

  // The screen pass: the points whose projection falls inside the drawn shape.
  const screen = walkLasso(
    host, stride, (positions) => selectByLassoWithDepth({ positions, lasso, project: host.project }),
    { basis: requestedBasis, excludeWithheld, keepPool: host.unprojectToHeight !== undefined },
  );
  if (screen.totalSelected < 3) {
    if (input.onEmpty) {
      const reason: LassoEmptyReason = screen.candidateCount >= 3 ? 'occluded'
        : screen.hiddenCount > 0 && screen.hiddenCount >= screen.droppedCount ? 'hidden'
          : screen.droppedCount > 0 ? 'withheld-or-noise' : 'too-few';
      input.onEmpty(reason === 'too-few' && lockedLayerInside(host, lasso, stride) ? 'locked' : reason);
    }
    return null;
  }

  // The drawn lasso on the plane at a height, or null where a vertex cannot be laid.
  const unproject = host.unprojectToHeight;
  const layLasso = unproject
    ? (refZ: number): Array<[number, number, number]> | null => {
      const out: Array<[number, number, number]> = [];
      for (const p of lasso) {
        const w = unproject(p.x, p.y, refZ);
        if (!w) return null;
        out.push(w);
      }
      return out;
    }
    : undefined;

  // The volume integrates the footprint in plan, so it is measured from the
  // points that stand over it. A camera ray through the drawn shape leaves the
  // footprint's column as it rises, so the screen pick misses raised ground at
  // the edge, and those cells would read as outside the scan. Fewer than three
  // points over the footprint, or a footprint that cannot be laid, keeps the
  // screen pick.
  let pass = screen;
  let footprint: ReadonlyArray<Vec3> | null = null;
  if (layLasso) {
    let refZ = lassoReferenceHeight(screen.selectedPositions, host.worldUp, referencePercentile);
    for (let i = 0; i < FOOTPRINT_PASSES; i++) {
      const laid = usableFootprint(layLasso(refZ), host.worldUp);
      if (laid === null) break;
      const next = walkLasso(
        host, stride, (positions) => selectOverFootprint(positions, laid, host.worldUp, host.project),
        {
          basis: requestedBasis,
          excludeWithheld,
          occluders: screen.pool && occludersOutside(screen.pool, overFootprint(laid, host.worldUp)),
        },
      );
      if (next.totalSelected < 3) break;
      pass = next;
      footprint = laid;
      const base = lassoReferenceHeight(next.selectedPositions, host.worldUp, referencePercentile);
      if (base === refZ) break;
      refZ = base;
    }
  }
  const measuredFootprint = footprint;

  const occlusionApplied = pass.occlusionApplied;
  const selectionBasis: LassoSelectionBasisReport = {
    requested: requestedBasis,
    effective: occlusionApplied ? 'occluded-excluded' : 'through-surfaces',
    outcome: pass.occlusionOutcome,
    candidateCount: pass.candidateCount,
    occludedCount: pass.candidateCount - pass.totalSelected,
    cellSizePx: pass.cellSizePx,
    depthTolerance: pass.depthTolerance,
    clause: describeLassoSelectionBasis(
      occlusionApplied ? 'occluded-excluded' : 'through-surfaces',
      pass.occlusionOutcome,
    ),
  };

  const { selectedPositions, totalSelected } = pass;
  // The buffer holds ONLY selected points, so the index list is 0..N-1.
  const allIndices = new Array<number>(totalSelected);
  for (let i = 0; i < totalSelected; i++) allIndices[i] = i;

  const lassoOut = volumeFromLassoWithFootprint({
    positions: selectedPositions,
    selected: allIndices,
    referencePercentile,
    // The footprint hull and the reference plane are defined against this; a
    // Y-up scan measured without it gets a side elevation for a plan area.
    up: host.worldUp,
    // The footprint the points were picked over; else the drawn lasso on the
    // plane at the reference height, or, without an unprojector, the hull.
    footprint: measuredFootprint ? () => measuredFootprint : layLasso,
  });

  // How far the view leaned from straight down at the lasso's centre: the
  // toast warns when an oblique view biases the footprint.
  let cx = 0, cy = 0;
  for (const p of lasso) { cx += p.x; cy += p.y; }
  const viewOffNadir = host.unprojectToHeight && lasso.length > 0
    ? viewOffNadirDeg(host.unprojectToHeight, cx / lasso.length, cy / lasso.length, lassoOut.referenceZ, host.worldUp)
    : undefined;

  return {
    selectedPositions,
    selectedCount: totalSelected,
    ...(viewOffNadir !== undefined ? { viewOffNadirDeg: viewOffNadir } : {}),
    selectionByCloudId: pass.selectionByCloudId,
    budget,
    anySourceReduced: pass.anySourceReduced,
    streamingContributed: pass.streamingContributed,
    selectionRestrictedByVisibility: pass.anyHidden,
    polygon3D: lassoOut.polygon3D as ReadonlyArray<[number, number, number]>,
    referenceZ: lassoOut.referenceZ,
    footprintBasis: lassoOut.footprintBasis,
    result: lassoOut.result,
    selectionBasis,
    withheld: {
      source: pass.sourceCount,
      excluded: !excludeWithheld ? 0 : pass.withheldKnown ? pass.withheldDropped : 'unknown',
      analysed: totalSelected,
      ...(pass.noiseDropped > 0 ? { noiseExcluded: pass.noiseDropped } : {}),
      ...reductionFields(pass.reductions),
    },
  };
}
