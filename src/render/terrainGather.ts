/**
 * terrainGather.ts
 *
 * The positions buffer terrain analysis runs on: every static layer that may
 * join a combined estimate plus the resident streaming nodes, inside the clip
 * box when one is on, strided to a point budget and normalised into the Z-up
 * survey frame. `Viewer.gatherTerrainPositions` binds its cloud registry,
 * streaming state and clip to a {@link TerrainGatherScene} and keeps the
 * decline reason this walk reports.
 */

import type { PointCloud } from '../model/PointCloud';
import type { DecodedChunk } from '../io/copc/copcChunkDecode';
import type { LayerSpatialTransform } from '../geo/ProjectSpatialFrame';
import type { ClipBox } from './clip/clipBox';
import {
  analysisClassification, gatherClassOrigin, gatherGroundFacts, integrableEntries, noLayerCombines,
  type GatherGroundSource, type IntegrableEntry,
} from './integrableClouds';
import {
  sampleStridedTerrain, clipDeclineReason, clipLayersLeftOut,
  type KeyedTerrainStreamBuffer,
  type TerrainStreamBuffer,
  type TerrainWithheldOutcome,
} from './terrainStreamSample';
import type { ClassOrigin } from '../model/PointCloud';
import { settleTerrainGatherFrame, unprovenFrameReasonFor, type TerrainGatherSource, type TerrainUpAxisBasis } from '../terrain/gatherUpAxis';

/** What {@link gatherTerrainScene} returns for a scene with points to analyse. */
export type TerrainGather = {
  positions: Float32Array;
  classification?: Uint8Array;
  /**
   * True unless some contributing SOURCE file classifies points as ground.
   * The review panel keys its ground-source label off this, so ground the
   * viewer worked out for itself is never presented as a producer's survey
   * classification — including when the file carries a classification array
   * that classifies nothing (all class 0, "created, never classified").
   */
  groundIsDerived: boolean;
  /** Some static source's ground is not the producer's; whether the static sources' ground is the producer's (unset when none gives ground). */
  nonProducerGround?: boolean; groundFromProducer?: boolean; sourceEpochs?: Readonly<Record<string, number>>; // the class epoch of each loaded layer read
  /** Where the classes read came from. Unset when none were read. */
  classOrigin?: ClassOrigin;
  residentOnly: boolean;
  sampled: boolean;
  totalPoints: number;
  /**
   * `'z'` when every contributing source is z-up BY SPEC (LAS/LAZ/XYZ/E57/…
   * statics, COPC/EPT streams) so scan-shape detection can skip its up-axis
   * guess; `undefined` when any phone-scan format (PLY/OBJ/glTF) contributes
   * and the frame is genuinely ambiguous. v0.4.5 — see scanShape.ts header.
   */
  verticalAxisHint?: 'z';
  /**
   * The frame the SOURCE was in, before normalisation. The caller needs it to
   * rotate the recentre origin the same way — terrain reads the origin's
   * second component as a northing, so an origin left in the source frame
   * would georeference a correctly-rotated surface to the wrong place.
   */
  sourceUpAxis?: 'z' | 'y';
  /** What settled `sourceUpAxis`: a format specification, a CRS, or detection from the points. */
  upAxisBasis?: TerrainUpAxisBasis;
} & TerrainWithheldOutcome;

/** One layer of the scene, as the Viewer's cloud registry holds it. */
export interface TerrainGatherEntry extends IntegrableEntry {
  readonly cloud: PointCloud;
  readonly placement?: LayerSpatialTransform | null;
}

/** The scene a terrain gather reads. Accessors are read at the point the walk needs them. */
export interface TerrainGatherScene {
  readonly clouds: ReadonlyMap<string, TerrainGatherEntry>;
  /** The class epoch of a static layer when gathered. */
  readonly classEpoch: (id: string) => number;
  /** The resolved CRS (override applied) when wired, else the declared one. */
  readonly crsOf: (cloud: PointCloud) => TerrainGatherSource['crs'];
  /** Whether the streaming layer may join `staticCount` static layers. */
  readonly streamingMayCombine: (staticCount: number) => boolean;
  /** Resident streaming nodes in arrival order, each with its octree key. */
  readonly residentNodes: () => Iterable<{ readonly decoded: DecodedChunk; readonly key: string }>;
  /** The open streaming source, credited on each streamed buffer. */
  readonly streamingSource: () => object | undefined;
  readonly hasStreaming: () => boolean;
  readonly clip: () => ClipBox | null;
  /** Whether every known octree node is resident. */
  readonly fullyResident: () => boolean;
  /** Records why the gather declined. */
  readonly decline: (reason: string) => void;
}

/**
 * Gather a flattened (x,y,z interleaved) positions buffer from all
 * loaded static clouds plus resident streaming nodes, for terrain
 * analysis, only the points an active clip box keeps. Optionally strided down to at most `maxPoints` so a
 * multi-million-point cloud can be analysed synchronously without
 * freezing the UI; the stride is honest because the resulting coverage
 * and confidence reflect exactly the points passed in. Returns null
 * when nothing is loaded. v0.4.0.
 */
export function gatherTerrainScene(scene: TerrainGatherScene, maxPoints: number): TerrainGather | null {
  // Track each buffer's classification alongside it (when the cloud carries
  // an index-aligned class channel) so terrain analysis can drop vegetation
  // and buildings before contouring.
  const staticBuffers: TerrainStreamBuffer[] = [];
  const streamingBuffers: KeyedTerrainStreamBuffer[] = [];
  let staticPoints = 0;
  let streamingPoints = 0;
  let anyClass = false;
  // The ground is the producer's only when every static source whose class 2
  // enters the run (inside the clip, when one is on) is the producer's as
  // delivered. A stream's ground is not counted.
  const ground: GatherGroundSource[] = [];
  const staticSources: TerrainGatherSource[] = [];
  const alignedClass = (
    cls: ArrayLike<number> | null | undefined,
    pos: Float32Array,
  ): ArrayLike<number> | undefined =>
    cls?.length === pos.length / 3 ? cls : undefined;
  // Match the picker: only visible, unlocked clouds contribute to the surface.
  for (const [id, { cloud, placement }] of integrableEntries(scene.clouds)) {
    if (cloud.positions && cloud.positions.length > 0) {
      const cls = analysisClassification(cloud, cloud.positions.length);
      if (cls) anyClass = true;
      staticBuffers.push({ pos: cloud.positions, cls, flags: cloud.classificationFlags, placement, source: cloud });
      ground.push({ cloud, cls, id, epoch: scene.classEpoch(id) });
      staticPoints += cloud.positions.length / 3;
      // Resolved CRS (override applied) when wired, else the declared one; layerPoints reads a local PLY/OBJ's own axis.
      staticSources.push({ format: cloud.sourceFormat, crs: scene.crsOf(cloud), layerPoints: cloud.positions });
    }
  }
  // Terrain is the estimator with the most to lose from a frame it cannot
  // vouch for: a surface averaged across two unrelated frames looks like a
  // surface. The stream joins only on the terms a static cloud would meet.
  const streamOk = scene.streamingMayCombine(staticBuffers.length);
  for (const { decoded, key } of streamOk ? scene.residentNodes() : []) {
    if (decoded.positions && decoded.positions.length > 0) {
      const cls = alignedClass(decoded.classification, decoded.positions);
      if (cls) anyClass = true;
      streamingBuffers.push({ key, pos: decoded.positions, cls, flags: decoded.classificationFlags, source: scene.streamingSource() });
      streamingPoints += decoded.positions.length / 3;
    }
  }
  const totalPoints = staticPoints + streamingPoints;
  if (totalPoints === 0) { if (noLayerCombines(scene.clouds.values())) scene.decline(unprovenFrameReasonFor([...scene.clouds.values()].filter((e) => e.mesh.visible && !e.locked).map((e) => e.compatibility))); return null; }

  // Subsample deterministically: static clouds keep their stable Map order and
  // streaming nodes are ordered by octree key, so the same resident set yields
  // the same points regardless of decode/network arrival timing — the exported
  // grade and contour geometry must not drift run-to-run. Striding happens
  // inside so a multi-million-point cloud is never copied whole.
  const sampled = sampleStridedTerrain(staticBuffers, streamingBuffers, totalPoints, maxPoints, anyClass, { clip: scene.clip(), onClipEmpty: (cause) => { scene.decline(clipDeclineReason(cause, clipLayersLeftOut(scene.clouds.values(), staticBuffers.length, scene.hasStreaming() && !streamOk))); } });
  if (!sampled) return null;
  const { clipGround, ...sample } = sampled;
  // `residentOnly` means a PARTIAL stream — only some octree nodes are
  // resident, so the surface assessment must stay a "Preview". Previously
  // this was hard-wired true for ANY streaming scan, so a fully-streamed COPC
  // could NEVER earn a real grade. Now it reflects actual coverage: once every
  // known octree node is resident (the working set spans the whole cloud), the
  // sample is spatially complete and the analysis reports full coverage. A
  // stride is still applied (`sampled`), but that's a representative subsample
  // of the WHOLE extent, not a partial one.
  // A partial stream reports resident-only whether or not a static cloud sits
  // beside it: the static half being complete does not complete the streaming
  // half. It clears only once every known octree node is resident,
  // i.e. the working set spans the whole cloud.
  const residentOnly = streamingPoints > 0 && !scene.fullyResident();
  // Normalise the buffer into the canonical Z-up survey frame BEFORE anything
  // reads it: nine modules under `src/terrain` index positions as X/Y
  // horizontal, Z elevation, and rotating once here keeps the analysis, the
  // core-cache fingerprints and the exporters correct with no changes of
  // their own. Metadata decides the axis (a format specification, else the
  // CRS); only a PLY or OBJ with no CRS is decided by detection, on its own
  // points. A frame that cannot be settled (glTF under a CRS, a Y-up layer
  // beside Z-up layers) declines with the reason the runner shows.
  const frame = settleTerrainGatherFrame(staticSources, streamingPoints > 0, sample.positions);
  if (frame && !frame.ok) scene.decline(frame.reason);
  if (!frame?.ok) return null;
  return {
    // positions, classification, sampled and the Withheld outcome.
    ...sample,
    ...gatherGroundFacts(ground, clipGround),
    ...gatherClassOrigin(ground, streamingBuffers.some((b) => b.cls !== undefined)),
    residentOnly,
    totalPoints,
    sourceUpAxis: frame.up,
    upAxisBasis: frame.basis,
    // Always 'z': the buffer above is canonical now, so scan-shape detection
    // has nothing left to guess at.
    verticalAxisHint: 'z',
  };
}
