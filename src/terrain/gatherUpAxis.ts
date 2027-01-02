/**
 * gatherUpAxis.ts — the vertical axis of the terrain gather.
 *
 * Terrain reads a position buffer as X and Y horizontal, Z elevation, so the
 * gather settles the buffer's up axis once, before anything reads it. The rule
 * is the per-layer one every consumer shares (`src/geo/frame/layerUpFrame.ts`;
 * measurement, the converter and navigation read it too): metadata decides the
 * axes whenever it can, and the scan's shape decides nothing for georeferenced
 * data.
 *
 * - Survey formats and COPC/EPT streams are Z-up by specification.
 * - A PLY or OBJ under an established horizontal CRS is taken to store easting,
 *   northing and height in X, Y and Z. It is never rotated: a surveyed facade
 *   can look like a Y-up model, and rotating it would analyse the wall as the
 *   ground.
 * - A glTF or GLB under a CRS is declined. glTF is Y-up by specification, so
 *   its Y is a height and cannot be read as a northing.
 * - A glTF or GLB with no CRS is Y-up by specification and is rotated into
 *   Z-up. Its point layout is not consulted: a wall stored Y-up is a wall.
 * - A PLY or OBJ with no CRS has the axis the user chose, else the one its
 *   points show, else Y (`model/meshUp.ts`). Y-up points are rotated into Z-up,
 *   and the runner states that they were.
 *
 * Each layer's frame is settled on its own before the layers are combined.
 * Layers whose up axes differ describe no single surface, and the gather
 * declines rather than reading one axis from their union.
 *
 * It also holds the one rule for how many loaded points each gathered point
 * stands for, which terrain, space and object densities all read. Under a clip
 * box the gather stands for the points the clip kept. Withheld points the
 * gather read and left out count as read, so an unstrided read scales by 1.
 *
 * Pure: no DOM, no three.js.
 */

import type { CrsInfo } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { sceneUpAxisPolicy, type SourceFormat } from '../io/sniffFormat';
import { hasHorizontalCrs, resolveLayerUpFrame, type LayerUpAxis } from '../geo/frame/layerUpFrame';
import { yUpToCanonicalZUp } from './canonicalFrame';

/** One static cloud in the gather: its format and the CRS the app resolved for it. */
export interface TerrainGatherSource {
  readonly format: SourceFormat;
  /** The resolved CRS (override applied) when the app has one, else the declared one. */
  readonly crs: CrsInfo | ResolvedCrs | null | undefined;
  /** The axis the user chose, and the one the points show, for a PLY or OBJ with no CRS (`meshUpOf`). */
  readonly chosen?: LayerUpAxis;
  readonly detected?: LayerUpAxis;
}

/** What settled the gather's up axis. */
export type TerrainUpAxisBasis = 'specification' | 'crs' | 'chosen' | 'detected' | 'explicit';

export type TerrainGatherFrame =
  | { readonly ok: true; readonly up: 'z' | 'y'; readonly basis: TerrainUpAxisBasis }
  | { readonly ok: false; readonly reason: string };

export { hasHorizontalCrs };

/** How every decline below opens: the gather declines on behalf of terrain analysis. */
const TERRAIN_DECLINE_LEAD = 'Terrain analysis did not run. ';

/** The two mixed-frame declines share their opening clause with the report's wording. */
const MIXED_MESH_HEAD =
  'A mesh layer with no coordinate system is read as Y-up, and the other visible layers are Z-up';
const MIXED_GLTF_HEAD = 'A glTF or GLB layer is Y-up by specification, and the other visible layers are Z-up';
/** How terrain analysis ends a mixed-frame decline. */
const TERRAIN_MIXED_TAIL = ', so together they describe no single surface. Hide or lock one side, then run.';
/**
 * How the space and object report ends it. The report has no surface and no
 * run; choosing an option under "Treat scan as" routes the scan again, which
 * gathers afresh, so that is the step after hiding or locking a layer.
 */
const REPORT_MIXED_TAIL =
  ', so they are not in one frame. Hide or lock one side, then choose an option under "Treat scan as" again.';

/**
 * The decline when several visible, unlocked layers would be combined and none
 * of them has proven it shares a frame with the others, so nothing gathers.
 */
export const UNPROVEN_FRAME_REASON =
  'Terrain analysis combines every visible, unlocked layer, and these layers have not proven they share a frame. Hide or lock all but one layer, then run.';
/**
 * The decline when the shown layers overlay in plan but their heights are not
 * proven to share a vertical datum (every one is horizontal-only), so a
 * terrain surface would mix heights on different references.
 */
export const UNPROVEN_HEIGHTS_REASON =
  'Terrain analysis combines every visible, unlocked layer. These layers share a horizontal CRS, but their vertical datum is not declared on every one (see Layer Health), so their heights are not combined. Hide or lock all but one layer, then run.';

/** Why several shown layers do not gather, from the compatibility of each. */
export function unprovenFrameReasonFor(compatibilities: readonly (string | undefined)[]): string {
  return compatibilities.length > 0 && compatibilities.every((c) => c === 'horizontal-only') ? UNPROVEN_HEIGHTS_REASON : UNPROVEN_FRAME_REASON;
}

/** How the space and object report states {@link UNPROVEN_FRAME_REASON}. */
const REPORT_UNPROVEN_FRAME =
  'The visible layers have not proven they share a frame, so they are not measured together. Hide or lock all but one layer, then choose an option under "Treat scan as" again.';

const REPORT_UNPROVEN_HEIGHTS =
  'The visible layers share a horizontal CRS, but their vertical datum is not declared on every one, so they are not measured together. Hide or lock all but one layer, then choose an option under "Treat scan as" again.';

/**
 * A decline's cause as the space and object report states it: without the
 * terrain lead, and with a mixed-frame or unproven-frame decline's terrain
 * ending replaced by the report's. Other text is returned as it is.
 */
export function gatherDeclineCause(reason: string): string {
  if (reason === UNPROVEN_FRAME_REASON) return REPORT_UNPROVEN_FRAME;
  if (reason === UNPROVEN_HEIGHTS_REASON) return REPORT_UNPROVEN_HEIGHTS;
  const cause = reason.startsWith(TERRAIN_DECLINE_LEAD) ? reason.slice(TERRAIN_DECLINE_LEAD.length) : reason;
  return cause.endsWith(TERRAIN_MIXED_TAIL) ? cause.slice(0, -TERRAIN_MIXED_TAIL.length) + REPORT_MIXED_TAIL : cause;
}

/** The decline for a local mesh that reads as Y-up beside Z-up layers. */
export const MIXED_FRAME_REASON = TERRAIN_DECLINE_LEAD + MIXED_MESH_HEAD + TERRAIN_MIXED_TAIL;

/** The decline for a glTF or GLB layer, Y-up by specification, beside Z-up layers. */
export const MIXED_GLTF_FRAME_REASON = TERRAIN_DECLINE_LEAD + MIXED_GLTF_HEAD + TERRAIN_MIXED_TAIL;

/**
 * Settle the up axis of a gathered sample and normalise it to Z-up in place.
 * `positions` is the gather's own strided copy; it is rotated only when every
 * contributing layer is Y-up. Returns null for an empty gather.
 */
export function settleTerrainGatherFrame(
  sources: ReadonlyArray<TerrainGatherSource>,
  hasStreaming: boolean,
  positions: Float32Array,
): TerrainGatherFrame | null {
  const policy = sceneUpAxisPolicy(sources.map((s) => s.format), hasStreaming);
  if (policy === null) return null;
  if (policy.kind === 'z') return { ok: true, up: 'z', basis: 'specification' };
  // Settle each layer through the shared per-layer rule
  // (`geo/frame/layerUpFrame.ts`), then compare. Streams are Z-up by
  // specification.
  let hasZ = hasStreaming;
  let yBySpec = false;
  let yMesh = false;
  const bases = new Set<TerrainUpAxisBasis>();
  for (const s of sources) {
    const f = resolveLayerUpFrame(s);
    if (!f.ok) return { ok: false, reason: `${TERRAIN_DECLINE_LEAD}${f.reason}` };
    bases.add(f.basis);
    if (f.axis === 'z') hasZ = true;
    else if (f.basis === 'specification') yBySpec = true;
    else yMesh = true;
  }
  const hasY = yBySpec || yMesh;
  // Layers with different up axes are two frames; their union describes no surface.
  if (hasY && hasZ) return { ok: false, reason: yBySpec ? MIXED_GLTF_FRAME_REASON : MIXED_FRAME_REASON };
  // The least certain basis among the layers is the one stated.
  const basis = (['explicit', 'detected', 'chosen', 'crs'] as const).find((b) => bases.has(b)) ?? 'specification';
  if (hasY) {
    yUpToCanonicalZUp(positions);
    return { ok: true, up: 'y', basis };
  }
  return { ok: true, up: 'z', basis };
}

/**
 * The line the Analyse panel shows when the gathered points were rotated or
 * their up axis was read from the point layout; null otherwise.
 */
export function gatherUpAxisNote(basis: TerrainUpAxisBasis | undefined, up: 'z' | 'y' | undefined): string | null {
  if (basis === 'specification' && up === 'y') {
    return 'glTF is Y-up by specification, so this mesh was rotated to Z-up, (x, y, z) to (x, -z, y), for this analysis. Its stored coordinates are unchanged.';
  }
  if (basis !== 'detected' && basis !== 'chosen' && basis !== 'explicit') return null;
  const why = basis === 'chosen'
    ? 'This mesh has no coordinate system, and you chose its up axis'
    : basis === 'detected'
      ? 'This mesh has no coordinate system, so its up axis was read from the point layout'
      : 'This mesh has no coordinate system and its points do not show an up axis clearly, so the rule for its format was used';
  return up === 'y'
    ? `${why}: it reads as Y-up and was rotated to Z-up, (x, y, z) to (x, -z, y), for this analysis. ${basis === 'chosen' ? '' : 'Choose the other axis under Coordinate system if this is wrong, or assign a CRS if its X, Y and Z are easting, northing and height.'}`.trimEnd()
    : `${why}: it reads as Z-up and was analysed as stored.`;
}

/** The gather fields the rule reads. `clip` is present only when a clip box was on. */
export interface GatherCounts {
  readonly totalPoints: number;
  readonly clip?: { readonly kept: number };
  readonly withheldExcludedCount?: number;
}

/** The loaded points a gather stands for: under a clip, only the ones it kept. */
export function gatherSourceCount(gathered: Pick<GatherCounts, 'totalPoints' | 'clip'>): number {
  return gathered.clip?.kept ?? gathered.totalPoints;
}

/**
 * Source points per analysed point. At least 1, and exactly 1 for a missing or
 * non-finite source count or an empty sample, so a degenerate gather never
 * yields 0, NaN or Infinity.
 */
export function gatherSampleScale(
  analysed: number,
  sourceCount: number | null | undefined,
  withheldExcludedCount = 0,
): number {
  if (sourceCount == null || !Number.isFinite(sourceCount) || !(analysed > 0)) return 1;
  const withheld = Number.isFinite(withheldExcludedCount) && withheldExcludedCount > 0 ? withheldExcludedCount : 0;
  return Math.max(1, sourceCount / (analysed + withheld));
}

/**
 * The source count a report measured on `analysed` gathered points passes on,
 * so that its own scale (source over measured) equals {@link gatherSampleScale}.
 * An unstrided read returns `analysed` itself, so it is not called a subset.
 */
export function gatherReportSourceCount(analysed: number, gathered: GatherCounts): number {
  const scale = gatherSampleScale(analysed, gatherSourceCount(gathered), gathered.withheldExcludedCount);
  return scale > 1 ? Math.round(analysed * scale) : analysed;
}
