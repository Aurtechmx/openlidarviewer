/**
 * Reproducible terrain subsample for the streaming (COPC) path.
 *
 * Streaming nodes decode in network / worker order, so the Map that holds them
 * is in arrival order — nondeterministic. Applying one global stride counter
 * across that order made which points survived the ≤300k subsample depend on
 * timing, so re-loading the same cloud and re-running Analyse Terrain produced
 * different exported RMSEz / contour geometry each run.
 *
 * The fix is here: streaming buffers carry a stable octree node key and are
 * sorted by it before the stride walk, so the same resident set always yields
 * the same sampled points. Static clouds already iterate in a stable Map order,
 * so they keep their given order and lead the walk.
 */

import { recordAnalysisCredits, recordAnalysisInputs } from '../io/streamedClouds';
import type { LayerSpatialTransform } from '../geo/ProjectSpatialFrame';
import { accumulatorOffset } from './layerPlacement';
import { excludesWithheld, isWithheld } from '../science/withheldPolicy';
import type { ClipBox, ClipMode } from './clip/clipBox';

/**
 * Why a gather under a clip box has nothing to analyse. It opens with the
 * shared terrain lead, which the space and object report drops
 * (`gatherDeclineCause`), so that report states only the clip box cause.
 */
export const CLIP_KEEPS_NO_POINTS =
  'Terrain analysis did not run. The clip box keeps none of the loaded points. Move or resize the box, change which side it keeps, or turn the clip off.';

/**
 * The same, when hidden or locked layers were left out of the gather: the box
 * may keep their points, so the reason does not say it keeps none loaded.
 */
export const CLIP_KEEPS_NO_SHOWN_POINTS =
  'Terrain analysis did not run. The clip box keeps none of the loaded points of the shown, unlocked layers. Move or resize the box, change which side it keeps, turn the clip off, or show and unlock the layer you want analysed.';

/**
 * The same, when every layer is shown and unlocked but one of them is not
 * combined with the others (an unproven frame, or a stream beside static
 * layers), so the gather does not read it and the box may keep its points.
 */
export const CLIP_KEEPS_NO_COMBINED_POINTS =
  'Terrain analysis did not run. The clip box keeps none of the loaded points analysis reads. A shown layer is not combined with the others, so its points are not read. Move or resize the box, change which side it keeps, turn the clip off, or hide the other layers to analyse that layer alone.';

/**
 * Why the clip box was tested on fewer layers than are loaded: `none` when
 * the gather read every layer, `not-combined` when a shown, unlocked layer (or
 * the stream) was left out because it is not combined with the others, and
 * `hidden-or-locked` when the only layers left out are hidden or locked.
 */
export type ClipLayersLeftOut = 'none' | 'hidden-or-locked' | 'not-combined';

/**
 * The cause for {@link clipDeclineReason}: `entries` are the loaded static
 * layers, `read` how many of them the gather read, `streamLeftOut` whether an
 * open stream was not read.
 */
export function clipLayersLeftOut(
  entries: Iterable<{ readonly mesh: { readonly visible: boolean }; readonly locked?: boolean }>,
  read: number,
  streamLeftOut: boolean,
): ClipLayersLeftOut {
  let total = 0;
  let hiddenOrLocked = 0;
  for (const e of entries) {
    total++;
    if (!e.mesh.visible || e.locked) hiddenOrLocked++;
  }
  // A shown, unlocked layer or the stream left out may hold points in the box,
  // so it outranks a hidden or locked one.
  if (read < total - hiddenOrLocked || streamLeftOut) return 'not-combined';
  return hiddenOrLocked > 0 ? 'hidden-or-locked' : 'none';
}

/**
 * Why a gather under a clip box has nothing to analyse when the box keeps
 * points but the sampled ones are all marked Withheld. Same terrain lead.
 */
export const CLIP_KEEPS_ONLY_WITHHELD =
  'Terrain analysis did not run. The points the clip box keeps are marked Withheld, and Withheld points are left out of analysis. Move or resize the box, change which side it keeps, or turn the clip off.';

/** Why a gather under a clip box came out empty: the box kept no point, or the points it kept were Withheld. */
export type ClipEmptyCause = 'clip' | 'withheld';

/** The decline for an empty gather under a clip box, by which layers the gather left out. */
export function clipDeclineReason(cause: ClipEmptyCause, layersLeftOut: ClipLayersLeftOut = 'none'): string {
  if (cause === 'withheld') return CLIP_KEEPS_ONLY_WITHHELD;
  if (layersLeftOut === 'hidden-or-locked') return CLIP_KEEPS_NO_SHOWN_POINTS;
  return layersLeftOut === 'not-combined' ? CLIP_KEEPS_NO_COMBINED_POINTS : CLIP_KEEPS_NO_POINTS;
}

/** Whether `reason` is a clip decline that left layers out, so the box may still keep their points. */
export function clipDeclineLeftLayersOut(reason: string | null | undefined): boolean {
  return reason === CLIP_KEEPS_NO_SHOWN_POINTS || reason === CLIP_KEEPS_NO_COMBINED_POINTS;
}

/** How many loaded points a clip box kept for the sample, and which side of the box. */
export interface TerrainClipCount {
  readonly kept: number;
  readonly total: number;
  readonly mode: ClipMode;
  /** The buffers' `source` objects the box keeps any point of. */
  readonly keptSources?: readonly object[];
}

/** A cloud/node buffer contributing to the terrain subsample. */
export interface TerrainStreamBuffer {
  /** Local-space positions, length `3 · pointCount`. */
  pos: Float32Array;
  /** The layer the points belong to, whose source credit the sample takes. */
  source?: object;
  /** Optional index-aligned classification channel. */
  cls?: ArrayLike<number>;
  /**
   * Optional index-aligned classification-flag channel (the normalised nibble
   * the decoders produce). Absent means the flags were never decoded, which is
   * not the same as a file with no Withheld points.
   */
  flags?: ArrayLike<number>;
  /**
   * The layer's Float64 placement into the shared project frame, folded into
   * every point as it is copied. Null/absent reads as identity, so a lone layer
   * (and every layer while mounting is disabled) samples in its own frame,
   * byte-identically to the pre-fold walk.
   */
  placement?: LayerSpatialTransform | null;
}

/** A streaming-node buffer with the stable octree key it is sorted by. */
export interface KeyedTerrainStreamBuffer extends TerrainStreamBuffer {
  /** Deterministic octree node id (`"depth-x-y-z"`). */
  key: string;
}

/** The strided subsample: positions, optional class channel, and a sampled flag. */
export interface StridedTerrainSample {
  positions: Float32Array;
  classification?: Uint8Array;
  /** True when a stride > 1 was applied (a representative subsample, not all points). */
  sampled: boolean;
  /**
   * Whether Withheld points were left out. `true` only when the policy ran and
   * every contributing buffer carried a flags channel; `null` when any buffer
   * had none, since exclusion cannot be claimed over flags nobody read; `false`
   * only when the caller asked for Withheld points to be kept.
   */
  withheldExcluded: boolean | null;
  /** Sampled candidates dropped as Withheld. */
  withheldExcludedCount: number;
  /** Present when a clip box was on: the sample holds only points it keeps. */
  clip?: TerrainClipCount;
  /**
   * Present when a clip box was on: per static buffer, in the order given,
   * whether the clip keeps any of its class 2 points. Read over every kept
   * point, not the strided sample, so a stride cannot hide a tile's ground.
   */
  clipGround?: boolean[];
}

/** The gather's declaration about Withheld points and the clip, carried by every consumer of the sample. */
export type TerrainWithheldOutcome = Pick<StridedTerrainSample, 'withheldExcluded' | 'withheldExcludedCount' | 'clip'>;

/** How the gather treats points the producer marked Withheld. */
export interface TerrainSampleOptions {
  /** Keep Withheld points. Default false: scientific processing excludes them. */
  readonly includeWithheld?: boolean;
  /**
   * The active clip box, in the project frame the placed points are in. When
   * on, only the points it keeps are candidates: the stride is taken over them,
   * so the point budget is spent inside the clipped region.
   */
  readonly clip?: ClipBox | null;
  /**
   * Called when a clip box is on and the sample comes out empty, with the
   * cause: the box kept no point, or every point sampled inside it was Withheld.
   */
  readonly onClipEmpty?: (cause: ClipEmptyCause) => void;
}

/** ASPRS class 2, ground. */
const ASPRS_GROUND = 2;

/** A per-buffer test of whether the clip keeps a placed point; null when no clip is on. */
function clipTest(clip: ClipBox | null | undefined): ((x: number, y: number, z: number) => boolean) | null {
  if (!clip?.enabled) return null;
  const { min, max } = clip.box;
  const keepInside = clip.mode === 'keep-inside';
  return (x, y, z) => {
    // A point with no finite position is in no region, on either side of the box.
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) return false;
    const inside = x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2];
    return keepInside ? inside : !inside;
  };
}

/**
 * Build the strided terrain subsample from the resident buffers, invariant to
 * streaming arrival order.
 *
 * `totalPoints` is the point count across every buffer (static + streaming);
 * the stride is derived from it so a multi-million-point cloud is never copied
 * whole. Non-finite points are skipped but still advance the stride counter, so
 * the stride stays consistent across buffer boundaries. Returns `null` when no
 * finite point survives.
 */
export function sampleStridedTerrain(
  staticBuffers: ReadonlyArray<TerrainStreamBuffer>,
  streamingBuffers: ReadonlyArray<KeyedTerrainStreamBuffer>,
  totalPoints: number,
  maxPoints: number,
  anyClass: boolean,
  options: TerrainSampleOptions = {},
): StridedTerrainSample | null {
  // A budget or total we can't read can't be honoured. A negative `maxPoints`
  // in particular makes the stride collapse to 1 and would allocate the FULL
  // cloud — silently ignoring the very cap the caller asked for. Refuse rather
  // than over-allocate; a non-finite total has no sample size to derive.
  if (!Number.isFinite(totalPoints) || totalPoints <= 0) return null;
  if (!Number.isFinite(maxPoints) || maxPoints < 1) return null;

  // Static clouds keep their stable order; streaming nodes are ordered by their
  // octree key so arrival timing can't reshuffle the walk. The determinism only
  // holds if the keys are unique: two buffers sharing a key would both survive
  // the sort (its comparator returns 0 for equal keys, and a stable sort then
  // preserves arrival order) and each would contribute the SAME node's points,
  // double-counting it. A resident node maps to one octree id, so a duplicate is
  // a caller bug rather than a real second node; keep the first and drop the
  // rest, which makes the order a total function of the keys alone.
  const byKey = new Map<string, KeyedTerrainStreamBuffer>();
  for (const b of streamingBuffers) if (!byKey.has(b.key)) byKey.set(b.key, b);
  const sortedStreaming = [...byKey.values()].sort((a, b) => {
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return 0;
  });
  const buffers: TerrainStreamBuffer[] = [...staticBuffers, ...sortedStreaming];

  // Under a clip the candidates are the points it keeps. They are counted
  // first, so the stride (and with it the budget) is taken over them alone.
  // The same walk records which static buffers keep class 2 points.
  const keeps = clipTest(options.clip);
  let candidates = totalPoints;
  const clipGround: boolean[] = [];
  const keptSources = new Set<object>();
  if (keeps) {
    candidates = 0;
    buffers.forEach(({ pos, cls, placement, source }, b) => {
      const [dx, dy, dz] = accumulatorOffset(placement);
      const pts = (pos.length / 3) | 0;
      let ground = false;
      for (let i = 0; i < pts; i++) {
        if (!keeps(pos[i * 3] + dx, pos[i * 3 + 1] + dy, pos[i * 3 + 2] + dz)) continue;
        candidates++;
        if (source) keptSources.add(source);
        if (cls?.[i] === ASPRS_GROUND) ground = true;
      }
      if (b < staticBuffers.length) clipGround.push(ground);
    });
    if (candidates === 0) { options.onClipEmpty?.('clip'); return null; }
  }
  const stride = Math.max(1, Math.ceil(candidates / maxPoints));
  const cap = Math.ceil(candidates / stride);
  const positions = new Float32Array(cap * 3);
  // 255 = "no class channel" sentinel; terrain treats it as "keep".
  const classification = anyClass ? new Uint8Array(cap).fill(255) : undefined;
  const includeWithheld = options.includeWithheld ?? false;
  const excluding = excludesWithheld('scientific-processing', includeWithheld);
  let withheldExcludedCount = 0;
  let everyBufferFlagged = true;
  let gi = 0;
  let oi = 0;
  for (const { pos, cls, flags: rawFlags, placement } of buffers) {
    // Fold the layer's placement once per buffer, then add three scalars per
    // point. Identity placement is [0, 0, 0], so `x + 0` is the same finite
    // value written before the fold — the walk stays byte-identical while
    // mounting is off.
    const [dx, dy, dz] = accumulatorOffset(placement);
    const pts = (pos.length / 3) | 0;
    // A flags array that does not line up with the positions describes some
    // other set of points, so it is treated as absent rather than misread.
    const flags = rawFlags?.length === pts ? rawFlags : undefined;
    if (!flags) everyBufferFlagged = false;
    for (let i = 0; i < pts; i++) {
      // A point the clip drops is not a candidate and does not spend a turn.
      if (keeps && !keeps(pos[i * 3] + dx, pos[i * 3 + 1] + dy, pos[i * 3 + 2] + dz)) continue;
      if (gi++ % stride !== 0 || oi >= cap) continue;
      // Dropped after the stride test, so an excluded point still spends its
      // turn of the counter: the candidates sampled are the same with the
      // policy on or off, and the only difference is the Withheld ones.
      if (excluding && flags && isWithheld(flags[i])) {
        withheldExcludedCount++;
        continue;
      }
      const s = i * 3;
      const x = pos[s];
      const y = pos[s + 1];
      const z = pos[s + 2];
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        positions[oi * 3] = x + dx;
        positions[oi * 3 + 1] = y + dy;
        positions[oi * 3 + 2] = z + dz;
        // A class array shorter than its position array must leave the 255
        // "no class channel" sentinel standing: `cls[i]` would read undefined
        // and narrow to 0 on write — ASPRS "never classified", which terrain
        // treats as a real class rather than as absent.
        if (classification && cls) {
          const c = cls[i];
          if (c !== undefined) classification[oi] = c;
        }
        oi++;
      }
    }
  }
  if (oi === 0) {
    // Under a clip a point with no finite position is never a candidate, so a
    // kept box that yields nothing had every sampled point dropped as Withheld.
    if (keeps) options.onClipEmpty?.(withheldExcludedCount > 0 ? 'withheld' : 'clip');
    return null;
  }
  let sampledClassification: Uint8Array | undefined;
  if (classification) {
    sampledClassification = oi === cap ? classification : classification.subarray(0, oi);
  }
  const out = oi * 3 === positions.length ? positions : positions.subarray(0, oi * 3);
  recordAnalysisInputs(out, { files: staticBuffers.map((b) => b.pos), streamed: sortedStreaming.length > 0 });
  recordAnalysisCredits(out, buffers.map((b) => b.source));
  return {
    positions: out,
    classification: sampledClassification,
    sampled: stride > 1,
    withheldExcluded: withheldOutcome(excluding, everyBufferFlagged),
    withheldExcludedCount,
    ...(keeps && options.clip ? { clip: clipCount(candidates, totalPoints, options.clip.mode, [...keptSources]), clipGround } : {}),
  };
}

/**
 * The clip count. `keptSources` holds layer objects, so it is not enumerable:
 * a record or export that copies or serialises the count never carries them.
 */
function clipCount(kept: number, total: number, mode: ClipMode, keptSources: readonly object[]): TerrainClipCount {
  return Object.defineProperty({ kept, total, mode }, 'keptSources', { value: keptSources, enumerable: false });
}

/** The declaration a gather makes about Withheld points; see {@link StridedTerrainSample.withheldExcluded}. */
function withheldOutcome(excluding: boolean, everyBufferFlagged: boolean): boolean | null {
  if (!excluding) return false;
  return everyBufferFlagged ? true : null;
}
