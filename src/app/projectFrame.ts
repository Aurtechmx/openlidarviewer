/**
 * projectFrame.ts — ownership of the project's shared spatial frame.
 *
 * Step 1 of the wiring plan in `docs/architecture/project-spatial-frame.md`.
 *
 * Every cloud is recentred about its OWN `floor(min)` origin, so two
 * georeferenced scans a kilometre apart both land near local zero and render
 * overlaid. This service owns the ONE origin every layer maps into, and derives
 * each layer's translation into it. It is pure state management — no scene, no
 * three.js — so the seed / recompute / clear behaviour is unit-tested directly;
 * mounting layers through the transforms is step 2.
 *
 * The degenerate case carries the compatibility guarantee: a single layer
 * anchors the frame at its own origin, so its transform is the identity and the
 * existing single-scan path is unchanged. That is what lets the frame be wired
 * in underneath the app before anything renders differently.
 *
 * Mixed CRS is flagged, never reprojected — reprojection stays a downstream
 * tool's job (PDAL / GDAL / proj4). A layer whose declared CRS disagrees with
 * the project's is excluded from the shared origin and mounts in its own frame,
 * so it sits where it always did rather than being asserted into a frame it
 * does not belong to.
 */

import { layerUpFrameOf, type LayerFrameCrs } from './layerUpFrames';
import type { LayerUpFrame } from '../geo/frame/layerUpFrame';
import type { PointCloud } from '../model/PointCloud';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { movedExtent, type AnchorStep, type DataExtent } from '../export/lonLatMapper';
import type { CrsService } from '../geo/CrsService';
import { layerIdentityRefusal, resolveLayers, type LayerFrameService } from './layerFrames';
import {
  chooseProjectOrigin,
  createProjectFrame,
  layerTransform,
  type ProjectSpatialFrame,
  type LayerSpatialTransform,
} from '../geo/ProjectSpatialFrame';
import { knownSha256Field } from '../io/sourceFiles';
import { unsavedCopyField } from './memoryCopies';
import { remoteIdentity, strongEtagOf } from '../io/remoteSourceIdentity';
import { sourceAddressIsPartial, sourceAddressOf } from '../model/sourceCredit';
import { loadSessionSourceGate } from '../lazyChunks';
import type { DigestProgressUi, OpenSource, SourceDecisionRequest } from './sessionSourceGate';
import type { LiveDigest } from '../io/sessionSourceIdentity';
import { isZUpFormat, type SourceFormat } from '../io/sniffFormat';
import type { SessionFrameInput } from '../io/sessionFrame';
import type { LiveLayerEvidence } from '../io/sessionOwnership';
import type { AppContext } from './appContext';

type Vec3 = readonly [number, number, number];

/** What a layer contributes to the frame. */
export interface ProjectFrameLayer {
  readonly id: string;
  /** The layer's own `floor(min)` origin, in source-CRS units (Float64). */
  readonly sourceOrigin: Vec3;
  /**
   * A label for the project's CRS, surfaced on the frame. This is presentation
   * only — it does NOT decide alignment (see {@link alignedToProject}).
   */
  readonly crsKey?: string | null;
  /**
   * False when this layer shares the horizontal frame but its VERTICAL
   * reference is unproven. Such a layer is placed in X/Y and is excluded from
   * choosing the project's Z origin. Omitted counts as verified, so callers
   * that predate the distinction behave as before.
   */
  readonly alignsVertically?: boolean;
  /**
   * False when the caller has determined this layer does not share the
   * project's coordinate frame.
   *
   * The decision lives with the caller on purpose. Comparing CRSs means
   * weighing the horizontal CRS *and* the vertical datum — heights do not align
   * across datums even when the horizontal frame matches — and the layer model's
   * `detectCrsMismatch` already implements exactly that rule for the layer
   * panel. Comparing horizontal keys here instead would let the panel flag a
   * pair as mismatched while the frame folds both their Z origins into one
   * anchor, so this module uses the same rule.
   *
   * Defaults to true, so a caller that has no CRS information at all still gets
   * a shared frame.
   */
  readonly alignedToProject?: boolean;
}

export interface ProjectFrameService {
  /** Add or replace a layer, then recompute the frame. */
  register(layer: ProjectFrameLayer): void;
  /**
   * Replace the whole layer set in one pass — the reconciliation the app drives
   * on every layer-set change. Preferred over register/unregister at call sites
   * that already know the full set, because it cannot leave a removed layer's
   * transform behind the way a missed `unregister` would.
   */
  reconcile(layers: readonly ProjectFrameLayer[]): void;
  /** Remove a layer (a no-op when absent), then recompute the frame. */
  unregister(id: string): void;
  /** Drop every layer and the frame (scan close / reset). */
  clear(): void;
  /** The shared frame, or null when no layer is registered. */
  readonly frame: ProjectSpatialFrame | null;
  /** A layer's transform into the frame, or null when it is not registered. */
  transformFor(id: string): LayerSpatialTransform | null;
  /** Layers excluded from the frame because their declared CRS disagrees. */
  readonly unaligned: string[];
  /** Registered layers that declared no CRS at all. */
  readonly unknownCrs: string[];
}

export function createProjectFrameService(context: AppContext): ProjectFrameService {
  const state = context.projectFrame;

  /**
   * The layers the current anchor was chosen from, as `id → source origin`.
   * Lets the anchor persist while it still describes the set (see below); a
   * layer re-registered at a different origin, or a wholesale set change,
   * no longer matches and re-anchors.
   */
  let anchoredFrom = new Map<string, string>();
  /** The origin those layers chose; outlives a pass in which none of them aligns. */
  let anchorOrigin: Vec3 | null = null;
  const originKey = (o: readonly [number, number, number]): string => `${o[0]},${o[1]},${o[2]}`;

  /**
   * The project's CRS LABEL: the most common key among the layers that belong to
   * the frame, ties broken by first registration. Presentation only — which
   * layers belong is the caller's decision (see `alignedToProject`).
   */
  function frameCrsLabel(aligned: readonly ProjectFrameLayer[]): string | null {
    const counts = new Map<string, number>();
    const firstSeen: string[] = [];
    for (const layer of aligned) {
      const key = layer.crsKey;
      if (!key) continue;
      if (!counts.has(key)) firstSeen.push(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    if (firstSeen.length === 0) return null;
    let best = firstSeen[0];
    for (const key of firstSeen) {
      if ((counts.get(key) ?? 0) > (counts.get(best) ?? 0)) best = key;
    }
    return best;
  }

  /** Rebuild the frame and every transform from the registered layers. */
  function recompute(): void {
    state.transforms.clear();
    state.unaligned = [];
    state.unknownCrs = [];

    if (state.sources.size === 0) {
      state.frame = null;
      anchoredFrom = new Map();
      anchorOrigin = null;
      return;
    }

    // Layers that anchored the current origin and are still open, unchanged —
    // aligned or not. A layer demoted out of the frame still carries work drawn
    // while it was placed against this origin, so its presence holds the origin
    // as long as it shares the frame's CRS (see `holders` below).
    const survivors = new Map<string, string>();
    for (const layer of state.sources.values()) {
      const key = originKey(layer.sourceOrigin);
      if (anchoredFrom.get(layer.id) === key) survivors.set(layer.id, key);
    }

    const aligned: ProjectFrameLayer[] = [];
    for (const layer of state.sources.values()) {
      // A layer with no declared CRS is still noted, because the UI discloses
      // it — but absence of evidence is not disagreement, so it stays in the
      // frame. Excluding it would mean two meshes from one capture (PLY/OBJ
      // declare no CRS) could never share a frame: the ordinary case.
      if (!layer.crsKey) state.unknownCrs.push(layer.id);
      if (layer.alignedToProject === false) state.unaligned.push(layer.id);
      else aligned.push(layer);
    }

    if (aligned.length === 0) {
      // Every layer disagrees with the project, so there is no shared frame to
      // anchor. Each still mounts in its own frame below.
      state.frame = null;
      anchoredFrom = survivors;
      for (const layer of state.sources.values()) {
        state.transforms.set(
          layer.id,
          layerTransform(createProjectFrame(layer.sourceOrigin), layer.sourceOrigin),
        );
      }
      return;
    }

    // The shared anchor is derived ONLY from layers that belong to the frame; a
    // foreign CRS's easting would otherwise drag the origin somewhere that
    // describes neither layer.
    //
    // The anchor persists while it still DESCRIBES this set — that is, while
    // some layer that has been in the frame is still here, unchanged, whether or
    // not it is still aligned. Layers are seeded
    // from their FILE origins, so recomputing the minimum on every change would
    // walk the anchor whenever a sibling closed, and nothing compensates the
    // camera for a rebase: already-mounted data would visibly jump for no
    // reason the user caused. A layer re-registered at a new origin, or a set
    // replaced wholesale, matches nothing and re-anchors as it should.
    //
    // A holder must share the frame's horizontal CRS. A layer demoted because
    // its CRS differs from the set that now defines the frame describes a
    // different coordinate system, so its origin would label one CRS's frame
    // with another's coordinates. Holders only count while their horizontal CRS
    // key equals the frame's; when none does, the set re-anchors. A demotion on
    // vertical grounds within the same CRS still holds the origin.
    const frameKey = frameCrsLabel(aligned);
    const holders = new Map<string, string>();
    for (const [id, key] of survivors) {
      if ((state.sources.get(id)?.crsKey ?? null) === frameKey) holders.set(id, key);
    }
    const stillDescribed = holders.size > 0 && anchorOrigin !== null;
    // X/Y and Z are anchored from DIFFERENT sets. Every aligned layer shares
    // the horizontal frame, so all of them may set the horizontal origin. Only
    // a vertically-verified layer may set the Z origin: a horizontal-only
    // layer is one we have explicitly said we cannot trust in height, and
    // letting it choose the datum that verified layers are then rebased onto
    // inverts the whole point of the distinction. With nothing verified, no
    // layer's Z is rebased at all, so the value falls back to the aligned set
    // and goes unused rather than being invented.
    const verticallyVerified = aligned.filter((l) => l.alignsVertically !== false);
    const zSource = verticallyVerified.length > 0 ? verticallyVerified : aligned;
    const horizontal = chooseProjectOrigin(aligned.map((l) => l.sourceOrigin));
    const vertical = chooseProjectOrigin(zSource.map((l) => l.sourceOrigin));
    const origin =
      stillDescribed && anchorOrigin
        ? anchorOrigin
        : ([horizontal[0], horizontal[1], vertical[2]] as Vec3);
    // Every layer that has shared the frame describes it from then on, so the
    // origin holds while ANY of them in the frame's CRS is still open. Closing the layer that
    // chose the minimum must not move the origin: measurements, annotations,
    // the clip box, saved views and the camera all stay in the project frame
    // and nothing rebases them. Only an empty set, a wholesale replace, or a
    // CRS change of the aligned set (no surviving holder in its CRS) re-anchors.
    anchoredFrom = new Map([
      ...(stillDescribed ? holders : []),
      ...aligned.map((l) => [l.id, originKey(l.sourceOrigin)] as const),
    ]);
    anchorOrigin = origin;
    state.frame = createProjectFrame(origin, { crs: frameKey ?? undefined });

    for (const layer of state.sources.values()) {
      // An unaligned layer is not reprojected, so it keeps its own frame: its
      // transform is the identity, leaving it exactly where it already was
      // rather than displaced by an offset computed in the wrong CRS.
      state.transforms.set(
        layer.id,
        state.unaligned.includes(layer.id)
          ? layerTransform(createProjectFrame(layer.sourceOrigin), layer.sourceOrigin)
          : layerTransform(state.frame, layer.sourceOrigin),
      );
    }
  }

  return {
    register(layer) {
      state.sources.set(layer.id, layer);
      recompute();
    },
    reconcile(layers) {
      state.sources.clear();
      for (const layer of layers) state.sources.set(layer.id, layer);
      recompute();
    },
    unregister(id) {
      if (state.sources.delete(id)) recompute();
    },
    clear() {
      state.sources.clear();
      recompute();
    },
    get frame() {
      return state.frame;
    },
    transformFor(id) {
      return state.transforms.get(id) ?? null;
    },
    get unaligned() {
      return state.unaligned;
    },
    get unknownCrs() {
      return state.unknownCrs;
    },
  };
}

/** What {@link projectFrameInputFrom} reads from the running app. */
export interface ProjectFrameSources {
  readonly frame: { readonly projectOrigin: readonly [number, number, number] } | null;
  readonly layerIds: readonly string[];
  cloud(id: string): { readonly sourceDigest?: string | null; readonly sourceOrigin?: readonly [number, number, number]; readonly sourceFormat: SourceFormat } | null | undefined;
  record(id: string): { readonly layerId: string; readonly fingerprint: string; readonly displayName: string } | null;
  placement(id: string): { readonly vertical: boolean } | null;
}

/**
 * The frame input for a session save: null unless every open static layer has
 * a source origin and a proven identity, and either two or more are open or
 * the one open layer is still placed in the project frame (its anchor closed,
 * the frame kept). A partial frame is never written; the single-origin reading
 * applies instead.
 *
 * Several layers that share no coordinate system are each drawn from their own
 * origin, and each is recorded in its own frame. No layer is placed then, so
 * the project origin places nothing; it is the first layer's here, and the
 * save states the origin of the active one.
 *
 * A lone placed layer's scene coordinates are local to its scene origin, so
 * that origin is written as the project origin. A horizontal-only placement
 * then carries a zero Z offset, exactly as the scene does.
 *
 * `'sources'` asks instead for the source identity of every open layer, with
 * no frame: what a session records for its layer groups' members.
 */
export function projectFrameInputFrom(src: ProjectFrameSources, force: boolean | 'sources' = false): SessionFrameInput | null {
  if (src.layerIds.length === 0) return null;
  if (force === 'sources') return { projectOrigin: [0, 0, 0], layers: layerSourceInputs(src) };
  // `force`: a save that carries held work needs records to read it through,
  // so a lone layer in its own frame is written as a frame of one, its origin
  // the project origin.
  if (!src.frame && !force && src.layerIds.length === 1) return null;
  let p = src.frame?.projectOrigin ?? src.cloud(src.layerIds[0]!)?.sourceOrigin ?? null;
  if (src.layerIds.length === 1) {
    const id = src.layerIds[0]!;
    const so = src.cloud(id)?.sourceOrigin;
    if (!so) return null;
    p = sceneOriginFor(p, so, src.placement(id));
    if (!force && p.every((c, i) => c === so[i])) return null;
  }
  if (!p) return null;
  const layers: SessionFrameInput['layers'][number][] = [];
  for (const id of src.layerIds) {
    const cloud = src.cloud(id);
    const record = src.record(id);
    if (!cloud?.sourceOrigin || !record) return null;
    const placement = src.placement(id);
    const o = cloud.sourceOrigin;
    layers.push({
      layerId: record.layerId,
      sourceFingerprint: record.fingerprint,
      ...(cloud.sourceDigest ? { contentFingerprint: cloud.sourceDigest } : {}),
      ...knownSha256Field(cloud),
      sourceName: record.displayName,
      ...unsavedCopyField(cloud),
      sourceOrigin: [o[0], o[1], o[2]],
      upAxis: isZUpFormat(cloud.sourceFormat) ? 'z' : 'y',
      placed: placement != null,
      placedVertically: placement?.vertical ?? true,
    });
  }
  return { projectOrigin: [p[0], p[1], p[2]], layers };
}

/**
 * The source identity of every open layer that has one (a proven identity and
 * a file origin), whatever frame the scene is in, each in its own frame. A
 * layer without one is left out, not written under facts it does not have.
 */
function layerSourceInputs(src: ProjectFrameSources): SessionFrameInput['layers'][number][] {
  const layers: SessionFrameInput['layers'][number][] = [];
  for (const id of src.layerIds) {
    const cloud = src.cloud(id);
    const record = src.record(id);
    if (!cloud?.sourceOrigin || !record) continue;
    const o = cloud.sourceOrigin;
    layers.push({
      layerId: record.layerId,
      sourceFingerprint: record.fingerprint,
      ...(cloud.sourceDigest ? { contentFingerprint: cloud.sourceDigest } : {}),
      ...knownSha256Field(cloud),
      sourceName: record.displayName,
      sourceOrigin: [o[0], o[1], o[2]],
      upAxis: isZUpFormat(cloud.sourceFormat) ? 'z' : 'y',
    });
  }
  return layers;
}

/**
 * The origin the active layer's scene coordinates are local to. An unplaced
 * layer is in its own file frame. A placed layer shares the project origin in
 * X/Y, and in Z only when its vertical datum is verified; otherwise its Z
 * stays on the file origin.
 */
export function sceneOriginFor(
  projectOrigin: readonly [number, number, number] | null | undefined,
  sourceOrigin: readonly [number, number, number],
  placement: { readonly vertical: boolean } | null,
): [number, number, number] {
  if (!projectOrigin || !placement) return [sourceOrigin[0], sourceOrigin[1], sourceOrigin[2]];
  return [projectOrigin[0], projectOrigin[1], placement.vertical ? projectOrigin[2] : sourceOrigin[2]];
}

/** What {@link layerSceneOrigin} reads from the running app. */
export interface LayerOriginSources {
  readonly projectOrigin: readonly [number, number, number] | null | undefined;
  readonly viewerIds: readonly string[];
  stableIdFor(viewerId: string): string | null;
  sourceOrigin(viewerId: string): readonly [number, number, number] | null | undefined;
  placement(viewerId: string): { readonly vertical: boolean } | null;
}

/** The scene origin of the open layer with stable id `layerId`, or null when it is not open. */
export function layerSceneOrigin(layerId: string, src: LayerOriginSources): [number, number, number] | null {
  const id = src.viewerIds.find((v) => src.stableIdFor(v) === layerId);
  const so = id ? src.sourceOrigin(id) : null;
  return id && so ? sceneOriginFor(src.projectOrigin, so, src.placement(id)) : null;
}

type V3 = readonly [number, number, number];

/** What {@link sessionImportOrigins} reads from the running app. */
export interface SessionImportSources {
  frame(): { readonly projectOrigin: V3 } | null;
  activeId(): string | null;
  viewerIds(): readonly string[];
  stableIdFor(viewerId: string): string | null;
  cloud(viewerId: string): {
    readonly sourceDigest?: string | null;
    readonly sourceOrigin?: V3;
    readonly sourceFormat?: SourceFormat;
    readonly metadata?: { readonly crs?: { readonly epsg?: number | null } | null } | null;
  } | null | undefined;
  placement(viewerId: string): { readonly vertical: boolean } | null;
  /** The scene origin when no static scan is active. */
  fallback(): V3;
  /** The identity record bound to a viewer id: stable id and fingerprint key. */
  record?(viewerId: string): { readonly layerId: string; readonly fingerprint: string } | null;
  /** The attached streaming source, or null, and the load toast, for the whole-file check. */
  streaming?(): { readonly name: string } | null;
  progress?(): DigestProgressUi;
  /** The CRS service, so the restore can state the active scan's resolved up frame. */
  crs?: LayerFrameCrs;
}

/**
 * The origins a session import rebases onto: the active layer's scene origin,
 * each open layer's scene origin by stable id, and the project origin.
 */
export function sessionImportOrigins(src: SessionImportSources): {
  exportOrigin: () => V3;
  layerOrigin: (layerId: string) => V3 | null;
  projectOrigin: () => V3 | null;
  liveLayers?: () => readonly LiveLayerEvidence[];
  activeUpFrame?: () => LayerUpFrame | null;
  sourceIdentity?: SessionSourceDeps;
  layerStableId: (viewerId: string) => string | null;
} {
  const layerSources = (): LayerOriginSources => ({
    projectOrigin: src.frame()?.projectOrigin,
    viewerIds: src.viewerIds(),
    stableIdFor: src.stableIdFor,
    sourceOrigin: (v) => src.cloud(v)?.sourceOrigin,
    placement: src.placement,
  });
  return {
    exportOrigin: () => {
      const id = src.activeId();
      const so = id ? src.cloud(id)?.sourceOrigin : null;
      return id && so ? sceneOriginFor(src.frame()?.projectOrigin, so, src.placement(id)) : src.fallback();
    },
    layerOrigin: (layerId) => layerSceneOrigin(layerId, layerSources()),
    projectOrigin: () => src.frame()?.projectOrigin ?? null,
    layerStableId: (viewerId) => src.stableIdFor(viewerId),
    ...(src.record ? { liveLayers: () => liveLayerEvidence(src) } : {}),
    ...(src.crs ? { activeUpFrame: () => activeUpFrameOf(src, src.crs!) } : {}),
    ...(src.progress ? { sourceIdentity: sessionSourceDeps(src, src.progress) } : {}),
  };
}

/** The whole-file checks around a session save and restore, over the running app. */
export interface SessionSourceDeps {
  /** The digest of an open layer's file, or with null of the active scan's. */
  digest(layerId: string | null): Promise<LiveDigest & { readonly name?: string }>;
  /** Hash every open file before a save; a sentence when one has no digest. */
  hashForSave(): Promise<string | null>;
  /** Ask before work is applied to a source that is not confirmed. */
  confirm(req: Omit<SourceDecisionRequest, 'cloud'>): Promise<boolean>;
}

function sessionSourceDeps(src: SessionImportSources, progress: () => DigestProgressUi): SessionSourceDeps {
  type Keyed = OpenSource & { readonly cloud: object | null };
  const staticSource = (v: string): Keyed | null => {
    const cloud = src.cloud(v) as (object & { readonly name?: string }) | null | undefined;
    return cloud ? { name: cloud.name ?? v, key: cloud, streamed: false, cloud } : null;
  };
  const active = (): Keyed | null => {
    const s = src.streaming?.() ?? null;
    if (s) return { name: s.name, key: s, streamed: true, cloud: null };
    const id = src.activeId();
    return id ? staticSource(id) : null;
  };
  const byLayer = (layerId: string | null): Keyed | null => {
    if (layerId === null) return active();
    const v = src.viewerIds().find((id) => src.stableIdFor(id) === layerId);
    return v ? staticSource(v) : null;
  };
  return {
    digest: async (layerId) => {
      const s = byLayer(layerId);
      if (!s) return { sha256: null, note: 'not available' };
      const d = await (await loadSessionSourceGate()).openSourceDigest(s, progress());
      const remote = s.streamed
        ? remoteIdentity(sourceAddressOf(s.key), (s.key as { readonly sourceDigest?: string | null }).sourceDigest, strongEtagOf(s.key), sourceAddressIsPartial(s.key))
        : null;
      return { ...d, name: s.name, ...(remote ? { remote } : {}) };
    },
    hashForSave: async () => {
      const streamed = src.streaming?.() ? active() : null;
      const open = [...(streamed ? [streamed] : []), ...src.viewerIds().map(staticSource)].filter((s): s is Keyed => s !== null);
      return (await loadSessionSourceGate()).hashForSave(open, progress());
    },
    confirm: async (req) => (await loadSessionSourceGate()).confirmSource({ ...req, cloud: (id) => (byLayer(id)?.cloud ?? null) as PointCloud | null }),
  };
}

/** The active scan's resolved up frame, or null when no static scan is active. */
function activeUpFrameOf(src: SessionImportSources, crs: LayerFrameCrs): LayerUpFrame | null {
  const id = src.activeId();
  const cloud = id ? src.cloud(id) : null;
  return cloud?.sourceFormat ? layerUpFrameOf(crs, cloud as PointCloud, true) : null;
}

/** Every open layer with a bound identity, with the source facts it is matched on. */
function liveLayerEvidence(src: SessionImportSources): LiveLayerEvidence[] {
  const out: LiveLayerEvidence[] = [];
  for (const v of src.viewerIds()) {
    const rec = src.record?.(v);
    const cloud = src.cloud(v);
    if (!rec || !cloud) continue;
    const so = cloud.sourceOrigin;
    out.push({
      layerId: rec.layerId,
      fingerprint: rec.fingerprint,
      ...(cloud.sourceDigest ? { contentFingerprint: cloud.sourceDigest } : {}),
      ...knownSha256Field(cloud),
      sourceOrigin: so ? [so[0], so[1], so[2]] : null,
      upAxis: cloud.sourceFormat && isZUpFormat(cloud.sourceFormat) ? 'z' : 'y',
      epsg: cloud.metadata?.crs?.epsg ?? null,
    });
  }
  return out;
}

/**
 * Which frame and which scan name a terrain export (DEM, contours, sheet)
 * describes. The export is anchored at the ACTIVE scan's origin and CRS, but the
 * terrain gather reads the visible, unlocked layers. With the active scan
 * hidden, locked or isolated away, the surface is another scan's, so the active
 * scan's origin must not place it and its name must not label it.
 *
 * The answer comes from the layers the RUN read, captured when its gather runs
 * ({@link captureTerrainRunReads}) and recorded with its result. Showing, hiding or locking a layer
 * after the run changes what the gather would read now, not what the held
 * surface is, so it must neither place that surface at another scan's origin
 * nor relabel a correct export. Live visibility is used only when no run
 * recorded its reads.
 * `Viewer` satisfies this interface.
 */
export interface TerrainAnchorViewer {
  terrainFrameIsSingleOrigin(anchor?: unknown, readIds?: readonly string[]): boolean;
  clouds(): string[];
  gatherReads(id: string): boolean;
  getCloud(id: string): { readonly name: string } | undefined;
}

export interface TerrainExportAnchor {
  /** The active scan's origin may place the export. */
  readonly placed: boolean;
  /** The layers read sit at different origins: the surface is in the project frame. */
  readonly sharedFrame: boolean;
  /** The layers read share one origin, but the active scan is not one of them. */
  readonly anchorNotAnalysed: boolean;
  /** With `anchorNotAnalysed`, where the scan analysed is now, which picks the step; else null. */
  readonly anchorStep: AnchorStep | null;
  /** When one static scan is read and it is not the active one, its name; else null. */
  readonly analysedName: string | null;
}

/**
 * What a terrain run read, captured when its gather runs: the layer ids, each
 * layer's name, and whether those layers shared one origin then. The names and
 * the frame outlive the layers, so closing or hiding a scan the run read, during
 * the compute or after it, does not rename the export after another scan or turn
 * the reason into the shared-frame one.
 */
export interface TerrainRunReads {
  readonly ids: readonly string[];
  readonly names: readonly (string | null)[];
  readonly singleOrigin: boolean;
}

/** The loaded layers each terrain result read, keyed weakly by the result. */
const runReads = new WeakMap<object, TerrainRunReads>();

/** The layers a terrain gather read, with their names and frame, taken right after the gather. */
export function captureTerrainRunReads(ids: readonly string[] | null | undefined, viewer: TerrainAnchorViewer | null | undefined): TerrainRunReads | null {
  if (!ids || !viewer) return null;
  // No loaded layer read (a drawn-area run reads the file): the frame is never consulted.
  if (ids.length === 0) return { ids: [], names: [], singleOrigin: true };
  return { ids: [...ids], names: ids.map((id) => viewer.getCloud(id)?.name ?? null), singleOrigin: viewer.terrainFrameIsSingleOrigin(undefined, ids) };
}

/** Record what a terrain run read (captured at its gather) against the result it produced. */
export function recordTerrainRunReads(result: object | null | undefined, reads: TerrainRunReads | null | undefined): void {
  if (result && reads) runReads.set(result, reads);
}

/** What the run behind `result` read, or null when none was recorded. */
export function terrainRunReads(result: object | null | undefined): TerrainRunReads | null {
  return (result && runReads.get(result)) ?? null;
}

/**
 * The anchor facts for the active cloud (null for a streamed scan). `run`:
 * what the held result's run read ({@link terrainRunReads}); null judges the
 * layers the gather reads now.
 */
export function terrainExportAnchor(viewer: TerrainAnchorViewer, active: unknown, run: TerrainRunReads | null = null): TerrainExportAnchor {
  if (!run) {
    const sharedFrame = !viewer.terrainFrameIsSingleOrigin();
    const placed = viewer.terrainFrameIsSingleOrigin(active);
    const read = viewer.clouds().filter((id) => viewer.gatherReads(id));
    const only = read.length === 1 ? viewer.getCloud(read[0]) : undefined;
    const analysedName = only && only !== active ? only.name : null;
    const anchorNotAnalysed = !sharedFrame && !placed;
    return { placed, sharedFrame, anchorNotAnalysed, anchorStep: anchorNotAnalysed ? 'run' : null, analysedName };
  }
  // A layer read and since closed: its frame is the one recorded at the run.
  const allLoaded = run.ids.every((id) => viewer.getCloud(id) !== undefined);
  const activeId = active == null ? null : viewer.clouds().find((id) => viewer.getCloud(id) === active) ?? null;
  const activeRead = activeId !== null && run.ids.includes(activeId);
  const sharedFrame = allLoaded ? !viewer.terrainFrameIsSingleOrigin(undefined, run.ids) : !run.singleOrigin;
  const placed = allLoaded ? viewer.terrainFrameIsSingleOrigin(active, run.ids) : run.singleOrigin && (active == null || activeRead);
  const analysedName = run.ids.length === 1 && !activeRead ? run.names[0] : null;
  const notRead = active != null && !activeRead;
  const anchorNotAnalysed = notRead ? !sharedFrame : !sharedFrame && !placed;
  return { placed, sharedFrame, anchorNotAnalysed, anchorStep: anchorNotAnalysed ? anchorStepFor(viewer, run.ids, allLoaded) : null, analysedName };
}

/** Where the scans a run read are now, against what a new run would read: the step that leads to a placed export. */
function anchorStepFor(viewer: TerrainAnchorViewer, runIds: readonly string[], allLoaded: boolean): AnchorStep {
  if (!allLoaded) return 'reopen';
  const readNow = viewer.clouds().filter((id) => viewer.gatherReads(id));
  if (runIds.some((id) => !readNow.includes(id))) return 'show';
  return readNow.some((id) => !runIds.includes(id)) ? 'hideOthers' : 'run';
}

/**
 * The world origin a placed terrain export is anchored at: the active scan's
 * origin less its offset into the project frame, which the gather folded into
 * the surface. A scan left on its own after the scan that set the project
 * origin was closed keeps that offset, so this is the project origin, the same
 * world place a session that opened only that file uses.
 */
export function terrainExportOrigin(origin: readonly number[], offset: readonly number[] | null): [number, number, number] {
  const d = offset ?? [0, 0, 0];
  return [origin[0] - d[0], origin[1] - d[1], origin[2] - d[2]];
}

/**
 * The origin and extent of the active scan, static or streamed, in the frame
 * of the surface. `origin` is there only when `anchor` lets it place the export.
 */
export function terrainExportPlace(
  anchor: { readonly placed: boolean },
  cloud: { readonly origin: readonly number[] } | null | undefined,
  streaming: { readonly renderOrigin: readonly [number, number, number] } | null | undefined,
  offset: readonly number[] | null,
  extent: DataExtent | null | undefined,
): { scanOrigin?: readonly [number, number, number]; origin?: readonly [number, number, number]; extent: DataExtent | null } {
  const scanOrigin = cloud ? terrainExportOrigin(cloud.origin, offset) : streaming?.renderOrigin;
  return { scanOrigin, origin: anchor.placed ? scanOrigin : undefined, extent: movedExtent(extent, cloud ? offset : null) };
}

/**
 * A terrain run takes every unit, datum and CRS fact from the ACTIVE scan's
 * CRS context. When the gather leaves the active scan out and a scan it reads
 * resolves to another CRS, the run would measure and stamp that surface in the
 * wrong CRS, unit or vertical datum, so it is refused. The reason says why the
 * active scan is left out and gives a step that leads to a run. Hidden, locked
 * or isolated away: make the scan to analyse the active scan. Shown and
 * unlocked: it is not combined with the other shown layers (not mounted in the
 * project frame, or not proven to share it), so making it active again changes
 * nothing, and hiding or locking the others analyses it alone.
 */
const RUN_LEFT_OUT = {
  away: ['The active scan is hidden, locked or isolated away', 'Make the scan to analyse the active scan, then run terrain analysis again.'],
  notCombined: ['The active scan is shown but not combined with the other shown layers', 'Hide or lock the other layers to analyse the active scan alone, then run terrain analysis again.'],
} as const;

/**
 * For each part of the CRS facts that can differ: what the scans read have,
 * and which of their values would then use the wrong one. A vertical part is
 * named only when the CRS and the unit are the same.
 */
const RUN_CRS_DIFFERS = {
  crsUnit: ['a different CRS and unit', 'figures', 'the wrong CRS and units'],
  crs: ['a different CRS', 'figures', 'the wrong CRS'],
  unit: ['a different unit', 'figures', 'the wrong units'],
  verticalDatum: ['the same CRS and unit but a different vertical datum', 'heights', 'the wrong vertical datum'],
  verticalUnit: ['the same CRS, unit and vertical datum but a different vertical unit', 'heights', 'the wrong vertical unit'],
} as const;

/** The CRS facts a terrain run takes from its context: CRS, unit, vertical datum and vertical unit, each as a comparable key. */
function runCrsParts(r: ResolvedCrs | null): readonly string[] {
  if (!r) return ['none', 'none', 'none', 'none'];
  return [
    JSON.stringify([r.kind, r.epsg ?? null, r.epsg == null ? r.name : null, r.wkt && r.epsg == null ? r.wkt : null]),
    JSON.stringify(r.linearUnitToMetres), JSON.stringify(r.verticalEpsg ?? null), JSON.stringify(r.verticalUnitToMetres ?? null),
  ];
}

/** Which part of the scans read differs from `want`, or null when none does. */
function runCrsDifference(want: readonly string[], read: ReadonlyArray<readonly string[]>): keyof typeof RUN_CRS_DIFFERS | null {
  const [crs, unit, datum, vertical] = want.map((part, i) => read.some((r) => r[i] !== part));
  if (crs || unit) return crs && unit ? 'crsUnit' : crs ? 'crs' : 'unit';
  return datum ? 'verticalDatum' : vertical ? 'verticalUnit' : null;
}

/** The step a run refused for combining layers in different frames gives. */
const RUN_MIXED_STEP = 'Hide or lock the layers in the other coordinate system, or correct their CRS, then run terrain analysis again.';

/**
 * Why a terrain run (or an export of its result) must not go ahead now, or
 * null. Every layer the gather reads is resolved on its own (bound override,
 * else a record stored under its SHA-256, else its declaration):
 *
 * - a layer whose stored correction is still pending (its digest is not known
 *   yet) holds the run until it settles, and one whose file could not be
 *   identified holds it until the checksum is retried or its CRS confirmed;
 * - when the active static scan is among them, they must all resolve to one
 *   frame, or the run would merge surveys in different CRS;
 * - when the gather leaves the active scan out, a layer it reads in another
 *   CRS than the active scan is refused, with the step that leads to a run.
 *
 * A streamed active scan is not judged.
 */
export function terrainRunCrsRefusal(
  viewer: Pick<TerrainAnchorViewer, 'clouds' | 'gatherReads'> & { getCloud(id: string): PointCloud | undefined; isCloudVisible(id: string): boolean; isCloudLocked(id: string): boolean },
  active: PointCloud | null,
  crs: Pick<CrsService, 'current'> & LayerFrameService,
): string | null {
  if (!active) return null;
  const ids = viewer.clouds();
  const read = ids.filter((id) => viewer.gatherReads(id)).map((id) => viewer.getCloud(id)).filter((c): c is PointCloud => c !== undefined);
  if (read.length === 0) return null;
  const pending = layerIdentityRefusal(crs, read, 'run terrain analysis again');
  if (pending) return pending;
  const parts = resolveLayers(crs, read).map(runCrsParts);
  const at = read.indexOf(active);
  if (at >= 0) {
    const differs = runCrsDifference(parts[at], parts);
    if (!differs) return null;
    const [has, what, wrong] = RUN_CRS_DIFFERS[differs];
    return `The layers the run would read have ${has}, so combined, their ${what} would use ${wrong}. ${RUN_MIXED_STEP}`;
  }
  const differs = runCrsDifference(runCrsParts(crs.current()), parts);
  if (!differs) return null;
  // Shown and unlocked yet not read: the gather keeps only the layers it may combine.
  const id = ids.find((k) => viewer.getCloud(k) === active);
  const [cause, step] = RUN_LEFT_OUT[id !== undefined && viewer.isCloudVisible(id) && !viewer.isCloudLocked(id) ? 'notCombined' : 'away'];
  const [has, what, wrong] = RUN_CRS_DIFFERS[differs];
  const one = read.length === 1;
  return `${cause}, and the ${one ? 'scan the run would read has' : 'scans the run would read have'} ${has}, so ${one ? 'its' : 'their'} ${what} would use ${wrong}. ${step}`;
}
