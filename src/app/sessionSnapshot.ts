/**
 * sessionSnapshot.ts — the live session as `.olvsession` JSON.
 *
 * One writer for both Save session and the recovery journal, so the two can
 * never record different sessions. Loaded lazily; `main.ts` binds its running
 * state through {@link SessionSnapshotDeps}. The provenance builders are
 * optional: the recovery journal loads them only after an analysis exists.
 */
import { meshUpChoicesToSave, meshUpOf } from '../model/meshUp';
import { openLayersOf, sessionCreditsOf } from '../io/sessionCredits';
import { jobDetails } from '../model/deliverableFields';
import type { Viewer } from '../render/Viewer';
import type { PointCloud } from '../model/PointCloud';
import type { ViewStateBundle } from '../io/viewState';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { SavedView, SessionFlightPath, SessionLayerGroup, SessionScanSummary } from '../io/session';
import type { Measurement } from '../render/measure/types';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import type { StoredView } from './appContext';
import type { ClosedScan, SceneScans } from './sceneFollow';
import type { WorkplaneSettings } from '../model/workplaneSettings';
import { cloudFileOf, knownSha256Field } from '../io/sourceFiles';
import { archiveNameOf } from '../io/archiveSource';
import { unsavedCopyField } from './memoryCopies';
import { sourceAddressOf } from '../model/sourceCredit';
import { strongEtagOf } from '../io/remoteSourceIdentity';
import { isZUpFormat } from '../io/sniffFormat';
import { resolveLayerUpFrame } from '../geo/frame/layerUpFrame';
import { TERRAIN_METRIC_VERSION } from '../terrain/datasetIntelligence';
import { ownerIdsOf, partitionSessionWork, type OwnedItem, type OwnershipView } from './measurementOwnership';
import { isPreviewRecord, streamRecordOf } from '../io/previewRecord';
import type { ViewDisplay, ViewLayerColor } from '../io/viewDisplay';
import { buildSessionProjectFrame, carryHeldSessionWork, MAX_FRAME_LAYERS, recordBase, sameOrigin, shiftClip, shiftSavedView, type HeldSessionWork, type SessionFrameInput, type SessionLayerRecord, type SessionLayerSource, type SessionProjectFrame } from '../io/sessionFrame';
import { inWords, type HeldClip } from './pendingSessionRestore';
import { openStreamScan, sameFile } from './sessionViewFrame';
import { overlayRegistry } from './overlayRegistry';
import { volumeUnitFactorsOf, withVolumeUnits } from '../render/measure/volumeRecordCheck';
import { sheetStyle } from '../export/sheetKit/sessionStyle';
import { classChangesLeftOutOfLastSave, classChangesSavedSentence, classFrameKey, collectClassChanges, fitClassChangesToFile, noteClassChangeSave, type ClassChangeSaveOutcome } from './session/classChanges';
import { SESSION_FILE_MAX_BYTES, type SessionClassChange, type SessionClassChanges } from '../io/sessionClassChanges';

export type SessionWriterModules = typeof import('../io/session') &
  Partial<typeof import('../terrain/export/exportProvenance')>;

export interface SessionSnapshotDeps {
  getViewer(): Viewer;
  activeCloud(): PointCloud | null;
  /** The current analysis result, or null when none exists. */
  analysedResult(): AnalyseContoursResult | null;
  verticalUnitToMetres(): number | null;
  captureViewState(): ViewStateBundle;
  /** The scans the camera and the clip box are on, open or closed (`sceneFollow.ts`). Absent: the one the summary names. */
  sceneScans?(): SceneScans;
  savedViews(): readonly StoredView[];
  /** The scene frame origin (static cloud origin, else the streaming renderOrigin). */
  origin(): readonly [number, number, number];
  /** The active scan's resolved CRS. */
  crs(): ResolvedCrs | null | undefined;
  /** The open stream's own resolved CRS, for a file whose summary names the stream. Absent: {@link crs}. */
  streamCrs?(): ResolvedCrs | null | undefined;
  /** A loaded scan's own resolved CRS, active or not. Absent: a CRS set by hand is not reported as left out. */
  layerCrs?(cloud: PointCloud): ResolvedCrs;
  layerGroups(): SessionLayerGroup[];
  /** The reference plane's settings, or undefined when it was never used. */
  referencePlane?(): WorkplaneSettings | undefined;
  /** The flight path shown over the scan, or undefined when none is shown. */
  flightPath?(): SessionFlightPath | undefined;
  /**
   * The live project frame when two or more static layers share one, or the
   * one open layer is still placed in it: its origin and every layer's record
   * input. Null for a single unplaced scan, a streaming scene, or a layer with
   * no proven identity, where the single-origin reading applies exactly as before.
   * `force` asks for a frame of one for a lone layer in its own frame, so held
   * work has records to be read back through. `'sources'` asks for every open
   * layer's source identity whatever the frame, for the layer groups' members.
   */
  projectFrame?(force?: boolean | 'sources'): SessionFrameInput | null;
  /**
   * Work a session import could not place because its scan is not open (or is
   * open more than once). Written back with the records it is read through.
   */
  heldWork?(): HeldSessionWork | null;
  /** Class changes an import holds for a scan that is not open; written back while they wait. */
  heldClassChanges?(): readonly SessionClassChange[];
  /** Colour modes an import holds for scans that are not open; written back while they wait. */
  heldColours?(): readonly ViewLayerColor[];
  /** The clip box of a restored session whose layer is not open. */
  heldClip?(): HeldClip | null;
  /**
   * The open layers, for checking that saved work belongs to the scan being
   * saved. Absent: every item is written as recorded.
   */
  ownershipView?(): OwnershipView;
  /** Told when work was left out of the file, with the reason. */
  onWithheld?(message: string): void;
  /** What the file holds, counted as it is written; `classNote` only when class changes were collected. */
  onWritten?(work: { measurements: number; annotations: number; views: number; classNote?: string | null }): void;
  /**
   * Write the class changes of the loaded scans into the file. Set by Save
   * session; the recovery journal leaves it off, because it rewrites its entry
   * after every interaction and refuses an entry past its own size cap whole.
   * The object form narrows the two size limits, for tests.
   */
  readonly classChanges?: boolean | { readonly budgetChars?: number; readonly maxFileBytes?: number };
  readonly appVersion: string;
}

/**
 * The display record to write: the colour modes of the open layers, then those
 * held for scans that are not open. An open scan states its own mode, so none
 * held for it is written. When the open layers have no modes to write beside,
 * the held ones are left out, and the reason is given.
 */
function withHeldColours(display: ViewDisplay | undefined, scanOpen: boolean, deps: SessionSnapshotDeps): ViewDisplay | undefined {
  const open = display?.layers ?? [];
  const held = (deps.heldColours?.() ?? []).filter((h) => !open.some((l) => l.source.layerId === h.source.layerId || sameFile(l.source, h.source)));
  if (held.length === 0) return display;
  if (scanOpen && !display?.layers) {
    const names = [...new Set(held.map((h) => `“${h.source.sourceName}”`))];
    deps.onWithheld?.(`The colour ${names.length === 1 ? 'mode' : 'modes'} of ${names.join(' and ')} left out of the session: an open layer has no proven identity to record ${names.length === 1 ? 'it' : 'them'} beside.`);
    return display;
  }
  return { revision: 1, cleared: display?.cleared ?? [], layers: [...open, ...held].slice(0, MAX_FRAME_LAYERS) };
}

/**
 * The frame block to write, or undefined when there is none or it cannot be
 * built consistently. A frame that will not build is left out rather than
 * written wrong; the origin it would have named is still what `origin()` returns.
 * One layer writes a frame only while it is placed in it: an unplaced lone
 * scan keeps the single-origin byte shape. Layers that share no frame are each
 * recorded in their own, and the file's origin is the active one's.
 */
function liveProjectFrame(deps: SessionSnapshotDeps, force = false): SessionProjectFrame | undefined {
  const input = deps.projectFrame?.(force) ?? null;
  if (!input || input.layers.length === 0 || (!force && input.layers.length === 1 && !input.layers[0]!.placed)) return undefined;
  const apart = input.layers.length > 1 && !input.layers.some((l) => l.placed);
  try {
    return buildSessionProjectFrame(apart ? { ...input, projectOrigin: deps.origin() } : input);
  } catch {
    return undefined;
  }
}

/**
 * The groups with each member's source identity, so a fresh page can find the
 * same scans: the stable ids in `memberIds` are minted per page. A member
 * waiting for its scan keeps the record it came with; an open one gets its
 * layer's. A session with no grouped member is returned as it is, so its
 * shape does not change.
 */
function withMemberSources(groups: SessionLayerGroup[], deps: SessionSnapshotDeps): SessionLayerGroup[] {
  if (!groups.some((g) => g.memberIds.length > 0)) return groups;
  const open = new Map((deps.projectFrame?.('sources')?.layers ?? []).map((l) => [l.layerId, l]));
  return groups.map((g) => {
    const have = new Set((g.memberSources ?? []).map((s) => s.layerId));
    const added = g.memberIds.filter((id) => !have.has(id) && open.has(id)).map((id): SessionLayerSource => {
      const l = open.get(id)!;
      return {
        layerId: l.layerId,
        sourceFingerprint: l.sourceFingerprint,
        ...(l.contentFingerprint ? { contentFingerprint: l.contentFingerprint } : {}),
        ...(l.sha256 ? { sha256: l.sha256 } : {}),
        sourceName: l.sourceName,
        sourceOrigin: [l.sourceOrigin[0], l.sourceOrigin[1], l.sourceOrigin[2]],
        ...(l.crs ? { crs: l.crs } : {}),
        upAxis: l.upAxis,
      };
    });
    if (added.length === 0) return g;
    const at = new Map(g.memberIds.map((id, i) => [id, i]));
    const memberSources = [...(g.memberSources ?? []), ...added].sort((a, b) => at.get(a.layerId)! - at.get(b.layerId)!);
    return { ...g, memberSources };
  });
}

/** `{ sourceArchive }` when the scan was read from inside a ZIP or tar archive. */
function sourceArchiveField(cloud: object): { sourceArchive?: string } {
  const archive = archiveNameOf(cloudFileOf(cloud));
  return archive ? { sourceArchive: archive } : {};
}

function baseName(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** The address and strong ETag of a remote stream. */
const remoteSummary = (stream: object): { sourceAddress?: string; strongEtag?: string } => {
  const address = sourceAddressOf(stream);
  const etag = strongEtagOf(stream);
  return address && /^https?:/i.test(address) ? { sourceAddress: address, ...(etag ? { strongEtag: etag } : {}) } : {};
};

/** The facts a session stores about a streamed scan; `beside`: a static layer is open with it. */
function streamedSummary(streamingCloud: NonNullable<Viewer['streamingCloud']>, beside: boolean): SessionScanSummary {
  // Tight data AABB, not the octree cube. No summary without a source total.
  const b = streamingCloud.dataBounds();
  const crs = streamingCloud.crs();
  return {
    fileName: streamingCloud.name,
    ...sourceArchiveField(streamingCloud),
    ...(streamingCloud.sourceDigest ? { contentFingerprint: streamingCloud.sourceDigest } : {}),
    ...knownSha256Field(streamingCloud),
    ...remoteSummary(streamingCloud),
    sourcePoints: streamingCloud.sourcePointCount ?? 0,
    width: b[3] - b[0],
    depth: b[4] - b[1],
    height: b[5] - b[2],
    ...(beside ? { streamOrigin: [streamingCloud.renderOrigin[0], streamingCloud.renderOrigin[1], streamingCloud.renderOrigin[2]] } : {}),
    ...(crs ? { crs: crs.name, crsUnit: crs.linearUnit, ...(crs.epsg != null ? { epsg: crs.epsg } : {}) } : {}),
  };
}

/** The facts a session stores about a loaded scan. */
function staticSummary(cloud: NonNullable<ReturnType<Viewer['getCloud']>>): SessionScanSummary {
  const b = cloud.bounds();
  const crs = cloud.metadata?.crs;
  return {
    fileName: cloud.name,
    ...sourceArchiveField(cloud),
    ...unsavedCopyField(cloud),
    ...(cloud.sourceDigest ? { contentFingerprint: cloud.sourceDigest } : {}),
    sourcePoints: cloud.declaredPointCount ?? cloud.decodedPointCount ?? cloud.pointCount,
    width: b.max[0] - b.min[0],
    depth: b.max[1] - b.min[1],
    height: b.max[2] - b.min[2],
    ...(crs ? { crs: crs.name, crsUnit: crs.linearUnit, ...(crs.epsg != null ? { epsg: crs.epsg } : {}) } : {}),
    boundsMin: [cloud.sourceOrigin[0] + b.min[0], cloud.sourceOrigin[1] + b.min[1], cloud.sourceOrigin[2] + b.min[2]],
    ...knownSha256Field(cloud),
  };
}

/** The facts of every open scan, as a session saved over each would store them. */
export function openScanSummaries(viewer: Pick<Viewer, 'clouds' | 'getCloud' | 'streamingCloud'>): SessionScanSummary[] {
  const stream = viewer.streamingCloud;
  const loaded = viewer.clouds().flatMap((id) => viewer.getCloud(id) ?? []);
  return [...(stream && stream.sourcePointCount !== null ? [streamedSummary(stream, loaded.length > 0)] : []), ...loaded.map(staticSummary)];
}

/** Say which loaded scans have a CRS set by hand that is not in the file: it holds one, read as that of `named`, the scan its summary names. */
function sayCrsLeftOut(named: { readonly name: string }, viewer: Viewer, deps: SessionSnapshotDeps): void {
  const crsOf = deps.layerCrs;
  if (!crsOf || !deps.onWithheld) return;
  const left = viewer.clouds().flatMap((id) => viewer.getCloud(id) ?? []).filter((c) => c !== named && crsOf(c).source === 'user-override');
  if (left.length === 0) return;
  const names = [...new Set(left.map((c) => `“${c.name}”`))];
  deps.onWithheld(`The coordinate system${left.length === 1 ? '' : 's'} set for ${inWords(names)} left out of the session: a session holds the coordinate system of one scan, “${named.name}”.`);
}

/** Said when Save session leaves out an analysis history above the reader's 4 MB cap. */
export function analysisHistoryLeftOutSentence(scanName: string | null): string {
  const of = scanName ? ` for ${scanName}` : '';
  return `The analysis history${of} was too large to store in the session file: it is above 4 MB. To keep it, export the terrain results; their provenance records it.`;
}

export function serializeActiveSession(
  { serializeSession, sessionReopenProblem, withinManifestByteCap, buildExportProvenance, processingManifestFromProvenance }: SessionWriterModules,
  deps: SessionSnapshotDeps,
): string {
  const viewer = deps.getViewer();
  const cloud = deps.activeCloud() ?? undefined;
  // Streaming-only: no static cloud, but COPC/EPT are LAS-derived (Z-up) with a
  // renderOrigin frame; [0,0,0] + Y-up reopened the session displaced and mis-oriented.
  const upAxis: 'y' | 'z' = cloud ? (isZUpFormat(cloud.sourceFormat) ? 'z' : 'y') : viewer.streamingCloud ? 'z' : deps.heldWork?.()?.upAxis ?? 'y';
  // `upAxis` stays the format's axis, which reopening matches scans on. The
  // RESOLVED axis and its basis (a PLY under a CRS is Z-up) are recorded beside it.
  const resolvedUp = cloud?.sourceFormat ? resolveLayerUpFrame({ format: cloud.sourceFormat, crs: deps.crs(), ...meshUpOf(cloud) }) : null;
  const upFrame = resolvedUp ? { axis: resolvedUp.ok ? resolvedUp.axis : resolvedUp.drawAxis, basis: resolvedUp.basis } : undefined;

  const upChoices = meshUpChoicesToSave(viewer.clouds().map((id) => viewer.getCloud(id)));

  // v3 fields capture the full working state; optional fields are emitted only when meaningful.
  const streamingCloud = viewer.streamingCloud;
  /** The name of the scan an analysis reads: the loaded scan, also beside a stream. */
  const exportFileName = cloud?.name ?? streamingCloud?.name ?? null;

  let scanSummary: SessionScanSummary | undefined;
  let crs = deps.crs();
  const view = deps.ownershipView?.();
  const beside = view?.layers.some((l) => !l.stream) === true;
  if (streamingCloud && streamingCloud.sourcePointCount !== null) {
    scanSummary = streamedSummary(streamingCloud, beside);
    // The file holds one CRS, and it is read as that of the scan the summary names.
    crs = deps.streamCrs?.() ?? crs;
    sayCrsLeftOut(streamingCloud, viewer, deps);
  } else if (cloud) {
    scanSummary = staticSummary(cloud);
    sayCrsLeftOut(cloud, viewer, deps);
  }

  // v7 — the verify-only processing manifest, filled into the slot the schema
  // reserved. Derived from the CURRENT analysis result's provenance (the same
  // derivation every terrain export stamps), so a session saved after an
  // analysis carries the ordered, hash-chained record of the methods + final
  // parameters behind the on-screen numbers. No analysis (or no scan yet) → the
  // slot stays absent (serializeSession omits it), never an empty placeholder.
  let processingManifest: unknown;
  const analysed = deps.analysedResult();
  if (analysed && buildExportProvenance && processingManifestFromProvenance) {
    processingManifest = processingManifestFromProvenance(
      buildExportProvenance(analysed, {
        basename: exportFileName ? baseName(exportFileName) : null,
        generatedAt: new Date(), verticalUnitToMetres: deps.verticalUnitToMetres(),
        softwareVersion: deps.appVersion,
        metricVersion: TERRAIN_METRIC_VERSION,
      }), cloud?.organizedRange);
  }
  // The reader keeps no history above its byte cap, so one that large is left
  // out of the file and the save names the scan it belongs to.
  if (processingManifest != null && withinManifestByteCap && !withinManifestByteCap(processingManifest)) {
    processingManifest = undefined;
    deps.onWithheld?.(analysisHistoryLeftOutSentence(exportFileName));
  }

  // The GLOBAL live state and every saved view's bundle come from the same
  // capture path (captureViewState) — the extraction that replaced the old
  // inline field-by-field block here, so the export and the named views can
  // never record different notions of "the current state". Field-level
  // rationale (the v5 clip write-side fix, the hidden-codes contract, the
  // emit-only-when-set discipline) lives on captureViewState itself.
  const viewState = deps.captureViewState();
  // Work taken on a scan that is no longer open is never written under this
  // scan's name, origin and frame: it is left out, and the reason is given.
  const measured = viewer.measure.settledMeasurements?.() ?? viewer.measure.getMeasurements();
  const m = view ? partitionSessionWork(measured, view) : { keep: measured, leftOut: 0 };
  const a = view ? partitionSessionWork(viewer.annotate.getAnnotations(), view) : { keep: viewer.annotate.getAnnotations(), leftOut: 0 };
  if (m.leftOut + a.leftOut > 0) {
    const n = m.leftOut + a.leftOut;
    deps.onWithheld?.(`${n} measurement${n === 1 ? '' : 's'} or annotation${n === 1 ? '' : 's'} left out of the session: taken on a scan that is no longer open, so there is no frame to save ${n === 1 ? 'it' : 'them'} in.`);
  }
  // Work on the stream of a large LAS or LAZ is local to that stream. Beside
  // static layers it is written with the stream's own record, in no other
  // layer's frame; with the stream alone it names no layer, like the file.
  const streamRecord = view ? streamRecordOf(streamingCloud) : null;
  const naming = (all: boolean) => (x: OwnedItem): boolean => { const ids = ownerIdsOf(x); return ids.length > 0 && (all ? ids.every((id) => id === streamRecord?.layerId) : ids.includes(streamRecord?.layerId ?? '')); };
  const onStream = naming(true);
  // Points on the stream and on a static layer share no frame, so no record can hold both.
  const across = (x: OwnedItem): boolean => naming(false)(x) && !onStream(x);
  const noMarks = <T extends OwnedItem>(x: T): T => { const { owner: _owner, pickLayers: _picks, ...rest } = x; return rest as T; };
  // Each volume record carries the unit factors of the layer it is saved on,
  // so a reopen under other units can withhold its figures.
  const withUnits = (x: Measurement): Measurement => {
    if (x.kind !== 'volume' || !x.volume) return x;
    const units = volumeUnitFactorsOf(viewer.measure.unitFrameOf(x));
    return units ? { ...x, volume: withVolumeUnits(x.volume, units) } : x;
  };
  // A corridor read from the file is saved as the loaded points, with the read as history.
  let measurements = m.keep.map((x) => withUnits(x.profileProvenance?.fileRead ? viewer.measure.loadedProfile(x) : x));
  let annotations = a.keep;
  let streamed: HeldSessionWork | null = null;
  // A view of the streamed scan names no layer: the summary names that scan, and beside static layers its origin.
  const saved = deps.savedViews();
  const statics = view?.layers.filter((l) => !l.stream) ?? [];
  const activeId = statics.find((l) => l.viewerId === view!.activeViewerId)?.stableId;
  const openStream = openStreamScan(streamingCloud);
  // A record of the streamed file counts as the scan the summary names, at any density and from before a reopen: what is on it is moved to the open stream.
  const ofStream = (r: SessionLayerRecord | null | undefined): boolean => !!r && !!openStream && sameFile(r, openStream);
  // The view of any other scan than the open stream or the one open layer is written with a record.
  const elsewhere = (r: SessionLayerRecord | null | undefined): boolean => !!r && !ofStream(r) && (!!streamingCloud || r.layerId !== activeId);
  const o = deps.origin();
  // The scans the camera and the clip box on screen are on. A file keeps one scan for a box with corners on two.
  const onScreen = deps.sceneScans?.();
  // A camera or a clip box on a closed scan drawn from the active layer's origin has the same coordinates on that layer.
  const apartFromActive = (was: ClosedScan | undefined): ClosedScan | null => (was && (streamingCloud || !sameOrigin(was.at, o)) ? was : null);
  const [cameraWas, clipWas] = [apartFromActive(onScreen?.closed?.camera), apartFromActive(viewState.clip && onScreen?.closed?.clip)];
  const cameraOn = cameraWas ? cameraWas.record : onScreen?.camera;
  const clipOn = clipWas ? clipWas.record : viewState.clip && onScreen?.clip?.[0];
  // When the scene has no clip box that can be written, the held box of a layer that is not open is written, moved with its record.
  const heldClip = deps.heldClip?.() ?? null;
  const keptClip = viewState.clip && !(clipWas && !clipOn) ? null : heldClip;
  const apart = saved.some((v) => elsewhere(v.scan) || !!v.clipScans?.length) || elsewhere(cameraOn) || elsewhere(clipOn) || !!keptClip;
  if (streamRecord && !beside) {
    measurements = measurements.map((x) => (onStream(x) ? noMarks(x) : x));
    annotations = annotations.map((x) => (onStream(x) ? noMarks(x) : x));
  } else if (streamRecord) {
    const split = measurements.filter(across).length;
    if (split > 0) {
      measurements = measurements.filter((x) => !across(x));
      deps.onWithheld?.(`${split} measurement${split === 1 ? '' : 's'} left out of the session: ${split === 1 ? 'it has' : 'they have'} points on “${streamRecord.sourceName}” and on another open scan, and the two are not placed in one frame.`);
    }
    const owner = { layerId: streamRecord.layerId, frame: 'source-local' as const };
    streamed = {
      upAxis: 'z', projectOrigin: streamRecord.sourceOrigin, layers: [{ ...streamRecord, ...knownSha256Field(streamingCloud!) }],
      measurements: measurements.filter(onStream).map((x) => ({ ...noMarks(x), owner })),
      annotations: annotations.filter(onStream).map((x) => ({ ...x, owner })),
    };
    measurements = measurements.filter((x) => !onStream(x));
    annotations = annotations.filter((x) => !onStream(x));
  }
  // Held work goes back into the file with the records it is read through,
  // moved into this file's frame without moving in the world. With no scan
  // open, the frame holds the held records alone. With no frame to write it in
  // (an open layer has no proven identity) it cannot be written, and the user
  // is told rather than it vanishing.
  const held = deps.heldWork?.() ?? null;
  // Work stated in a project frame is read through the record of its layer, so the file holds one for a lone layer too.
  const framed = [...measurements, ...annotations].some((x) => x.owner?.frame === 'project');
  let projectFrame = liveProjectFrame(deps, held !== null || streamed !== null || apart || framed)
    ?? ((held || apart) && !viewer.streamingCloud && deps.projectFrame?.('sources') === null ? { projectOrigin: [o[0], o[1], o[2]] as const, layers: [] } : undefined);
  if (projectFrame) {
    const [sole, second] = projectFrame.layers;
    const recorded = new Set(projectFrame.layers.map((l) => l.layerId));
    // Work that names no scan is on the one static layer, and says so, so a reopen cannot read it as another scan's.
    const only = second ? undefined : sole?.layerId;
    // A measurement picked on one layer is that layer's, whichever was active when it was placed.
    const scanOf = (x: OwnedItem): string | undefined => {
      const [picked, another] = new Set(x.pickLayers ?? []);
      return picked && !another && recorded.has(picked) ? picked : x.owner?.layerId ?? only;
    };
    const named = <T extends OwnedItem>(x: T): T => {
      const layerId = scanOf(x);
      return !layerId || layerId === x.owner?.layerId ? x : { ...x, owner: { layerId, frame: x.owner?.frame ?? 'project' as const } };
    };
    measurements = measurements.map(named);
    annotations = annotations.map(named);
  }
  let heldViews: SavedView[] = [];
  const carry = (work: HeldSessionWork): void => {
    const carried = carryHeldSessionWork(projectFrame!, work);
    projectFrame = carried.frame;
    measurements = [...measurements, ...carried.measurements];
    annotations = [...annotations, ...carried.annotations];
    heldViews = [...heldViews, ...carried.views];
  };
  if (streamed) {
    if (projectFrame) carry(streamed);
    else {
      const n = streamed.measurements.length + streamed.annotations.length;
      if (n > 0) deps.onWithheld?.(`${n} item${n === 1 ? '' : 's'} on “${streamRecord!.sourceName}” left out of the session: another open scan has no proven identity to record ${n === 1 ? 'it' : 'them'} beside.`);
    }
  }
  /**
   * Record a closed scan in its own frame, so a reader does not put its work on
   * an open layer. A layer drawn from the project origin (`at`) is recorded in
   * the frame it shares with the open ones.
   */
  const recordClosed = (r: SessionLayerRecord, at?: readonly [number, number, number]): void => {
    if (!projectFrame || projectFrame.layers.some((l) => l.layerId === r.layerId || sameFile(l, r))) return;
    const { projectOrigin: p, layers } = projectFrame, s = r.sourceOrigin;
    const shared = !!at && sameOrigin(at, p) && !isPreviewRecord(r.layerId);
    projectFrame = { ...projectFrame, layers: [...layers, { ...r, sourceToProject: shared ? [s[0] - p[0], s[1] - p[1], s[2] - p[2]] : [0, 0, 0] }] };
  };
  for (const was of [cameraWas, clipWas]) if (was?.record && !ofStream(was.record)) recordClosed(was.record, was.at);
  if (keptClip) recordClosed(keptClip.on);
  if (held) {
    if (projectFrame) carry(held);
    else {
      const n = held.measurements.length + held.annotations.length + (held.views?.length ?? 0);
      // The file on screen as a stream or a preview is open, so the user is not asked to open it.
      const names = [...new Set(held.layers.filter((l) => !openStream || !sameFile(l, openStream)).map((l) => `“${l.sourceName}”`))].join(' and ');
      deps.onWithheld?.(`${n} item${n === 1 ? '' : 's'} waiting for ${n === 1 ? 'its scan' : 'their scans'} left out of the session: no open scan has a proven identity to record ${n === 1 ? 'it' : 'them'} against.${names ? ` Open ${names}, then save the session again.` : ''}`);
    }
  }
  /** The file's record of the scan `r`, added when the file has none. Only with a project frame. */
  const recorded = (r: SessionLayerRecord): SessionLayerRecord => {
    // A sample of a streamed file opened as a layer: what is on the stream is on that layer. A layer is known by its id, whatever density it is read at.
    const own = (isPreviewRecord(r.layerId) ? projectFrame!.layers.find((l) => !isPreviewRecord(l.layerId) && sameFile(l, r)) : undefined)
      ?? projectFrame!.layers.find((l) => l.layerId === r.layerId);
    if (own) return own;
    const at: SavedView = { name: '', camera: { position: [0, 0, 0], target: [0, 0, 0] } };
    const carried = carryHeldSessionWork(projectFrame!, { upAxis, projectOrigin: recordBase(r), layers: [r], measurements: [], annotations: [], views: [{ layerId: r.layerId, view: at }] });
    projectFrame = carried.frame;
    return carried.frame.layers.find((l) => l.layerId === carried.views[0]!.layerId)!;
  };
  /** The move from the scene to the file, for what is on the scan `r`. */
  const intoFile = (r: SessionLayerRecord, to: SessionLayerRecord): [number, number, number] => {
    const [from, at] = [recordBase(r), recordBase(to)];
    return [from[0] - at[0], from[1] - at[1], from[2] - at[2]];
  };
  /** The record for writing what is on the scan `r`. Null for the active layer, and when the file has no frame to hold a record. */
  const writtenWith = (r: SessionLayerRecord | null | undefined): SessionLayerRecord | null => (!r ? null : ofStream(r) ? openStream : elsewhere(r) && projectFrame ? recorded(r) : null);
  const unplaced: string[] = [];
  let noIdentity = false;
  let boxesOut = 0;
  /** The view in the file, read through the record of the scan its camera is on. None when the file cannot say which that is. */
  const withCamera = (v: StoredView): SavedView[] => {
    const plain: SavedView = { name: v.name, camera: v.pose, ...(v.state ?? {}) };
    if (v.scan === undefined) return [plain];
    const from = v.scan ? recordBase(v.scan) : o;
    const movedTo = (to: readonly number[]): SavedView => shiftSavedView(plain, [from[0]! - to[0]!, from[1]! - to[1]!, from[2]! - to[2]!]);
    if (ofStream(v.scan)) return [movedTo(openStream!.sourceOrigin)];
    if (v.scan && projectFrame) {
      const own = recorded(v.scan);
      return [{ ...movedTo(recordBase(own)), layerId: own.layerId }];
    }
    // With no frame in the file, a view is read from the file's one origin: that of the one layer, or of the active one.
    const open = statics.some((l) => l.stableId === (v.scan?.layerId ?? null));
    if (!streamingCloud && !projectFrame && open && (statics.length === 1 || from.every((c, k) => c === o[k]))) return [movedTo(o)];
    if (!v.scan) noIdentity = true;
    unplaced.push(v.scan?.sourceName ?? '');
    return [];
  };
  const listed = saved.flatMap((v): SavedView[] => {
    const [view] = withCamera(v.clipScans ? { ...v, state: { ...v.state, clip: undefined } } : v);
    const box = v.state?.clip;
    if (!view || !v.clipScans || !box) return view ? [view] : [];
    // The clip box is on another scan than the camera, and is written with the record of that scan.
    const [r] = v.clipScans;
    if (!r || !projectFrame) { boxesOut++; return [view]; }
    const own = recorded(r);
    return [{ ...view, clip: shiftClip(box, intoFile(r, own)), ...(own.layerId === view.layerId ? {} : { clipLayerId: own.layerId }) }];
  });
  const cameraRecord = writtenWith(cameraOn);
  const clipSource = clipOn ?? keptClip?.on ?? null;
  const clipRecord = keptClip && projectFrame ? recorded(keptClip.on) : writtenWith(clipSource);
  // When the file has no record of a closed scan, coordinates on that scan fit no scan the file names, so they are left out.
  const camera = cameraWas && !cameraRecord ? undefined : viewState.camera;
  const clipBox = keptClip ? (clipRecord ? keptClip.clip : undefined) : clipWas && !clipRecord ? undefined : viewState.clip;
  const noRecord = (name: string): string => `The clip box of “${name}” left out of the session: the file has no record of its scan to write it with.`;
  if (clipWas && !clipOn) deps.onWithheld?.('The clip box left out of the session: it is on a scan that is not open and could not be identified. Draw it again, then save the session again.');
  else if (clipWas && !clipRecord) deps.onWithheld?.(noRecord(clipOn!.sourceName));
  if (heldClip && clipBox !== heldClip.clip) {
    deps.onWithheld?.(clipBox ? `The clip box of “${heldClip.on.sourceName}” left out of the session: a session holds one clip box, and the open scan has its own.` : noRecord(heldClip.on.sourceName));
  }
  if (boxesOut > 0) {
    deps.onWithheld?.(`The clip ${boxesOut === 1 ? 'box of 1 saved view was' : `boxes of ${boxesOut} saved views were`} left out of the session: the file cannot say which scan ${boxesOut === 1 ? 'it is' : 'they are'} on.`);
  }
  if (unplaced.length > 0) {
    const names = [...new Set(unplaced)];
    const n = unplaced.length;
    const left = `${n} saved view${n === 1 ? '' : 's'} left out of the session: `;
    deps.onWithheld?.(noIdentity || (!projectFrame && statics.length > 0)
      ? `${left}a layer has no proven identity, so the file cannot say which scan ${n === 1 ? 'it was' : 'they were'} made on.`
      : `${left}made on ${names.map((x) => `“${x}”`).join(' and ')}, which ${names.length === 1 ? 'is' : 'are'} not open. Open ${names.length === 1 ? 'it' : 'them'}, then save the session again.`);
  }
  const views = [...listed, ...heldViews];
  const shownDisplay = keptClip && clipRecord && viewState.display ? { ...viewState.display, cleared: viewState.display.cleared.filter((c) => c !== 'clip') } : viewState.display;
  const display = withHeldColours(shownDisplay, !!(cloud ?? streamingCloud), deps);
  const layerGroups = withMemberSources(deps.layerGroups(), deps);
  const limits = typeof deps.classChanges === 'object' ? deps.classChanges : {};
  // The stable layer id tells two open copies of one file apart on a restore.
  const stableIds = new Map((deps.ownershipView?.().layers ?? []).map((l) => [l.viewerId, l.stableId]));
  const classes = deps.classChanges ? collectClassChanges(viewer, { frame: classFrameKey(deps.crs()), budgetChars: limits.budgetChars, stableIdFor: (id) => stableIds.get(id), held: deps.heldClassChanges?.() }) : null;
  const write = (block: SessionClassChanges | undefined): string => serializeSession({
    ...(block ? { classChanges: block } : {}),
    upAxis,
    ...(upFrame ? { upFrame } : {}),
    ...(upChoices.length > 0 ? { upChoices } : {}),
    // The frame every saved coordinate is local to. With two or more scans, or
    // one still placed in the project frame, that is the project frame, and
    // the origin comes from the frame block itself so the two can never
    // disagree. Otherwise it is the scene's single frame: the static cloud's
    // origin, else the streaming renderOrigin, else zero.
    origin: projectFrame ? [...projectFrame.projectOrigin] : [...deps.origin()],
    ...(projectFrame ? { projectFrame } : {}),
    unitSystem: viewer.measure.unitSystem,
    // v7 — a view with a captured bundle serialises it per-view; a camera-only
    // view (e.g. restored from a v6 file) spreads nothing and keeps its exact
    // v6 byte-shape.
    views,
    measurements,
    annotations,
    camera: cameraRecord && camera ? shiftSavedView({ name: '', camera }, intoFile(cameraOn!, cameraRecord)).camera : camera,
    ...(cameraRecord && cameraRecord !== openStream ? { cameraLayerId: cameraRecord.layerId } : {}),
    render: viewState.render,
    colorMode: viewState.colorMode,
    sheetStyle: sheetStyle(),
    scanSummary,
    classFilter: viewState.classFilter,
    ...(viewState.pointFilters ? { pointFilters: viewState.pointFilters } : {}),
    clip: clipRecord ? shiftClip(clipBox!, intoFile(clipSource!, clipRecord)) : clipBox,
    ...(clipRecord && clipRecord !== openStream ? { clipLayerId: clipRecord.layerId } : {}),
    ...(display ? { display } : {}),
    // v6 — stamp the producing app version so a later re-open can tell whether a
    // newer build would read the scan differently (see exportStaleness).
    software: deps.appVersion,
    // v7 — the reserved slot, filled above when an analysis exists; the
    // serializer omits it when undefined so no-analysis sessions keep their
    // byte-shape.
    processingManifest,
    // The resolved CRS (detection and any user override) of the scan the
    // summary names, so a re-open keeps the user's choice.
    crs: crs ?? undefined,
    layerGroups,
    referencePlane: deps.referencePlane?.(),
    flightPath: deps.flightPath?.(),
    job: jobDetails(),
    overlayVisibility: overlayRegistry.snapshot(),
    sourceCredits: sessionCreditsOf(openLayersOf(viewer)),
  });
  // Class data that would take the file past the size the reader opens is
  // left out, the fewest scans that have to go, and the save says which: the
  // rest of the session is still written.
  const fitted = classes ? fitClassChangesToFile(classes, write, limits.maxFileBytes) : null;
  const json = fitted ? fitted.json : write(undefined);
  const outcome: ClassChangeSaveOutcome | null = fitted ? fitted.outcome : null;
  // A file the reader would refuse is not written: the save fails with the
  // reader's reason before anything reports success.
  const reopen = sessionReopenProblem(json);
  if (reopen) {
    const path = json.length > SESSION_FILE_MAX_BYTES ? deps.flightPath?.() : undefined;
    const size = path?.runs.reduce((n, r) => n + r.length / 3, 0) ?? 0;
    throw new Error(`This session could not be saved, because it would not open again. ${reopen}${path ? ` The flight path “${path.name}” in it has ${size.toLocaleString('en-US')} positions.` : ''}`);
  }
  if (deps.classChanges) noteClassChangeSave(outcome);
  deps.onWritten?.({
    measurements: measurements.length, annotations: annotations.length, views: views.length,
    ...(outcome ? { classNote: classChangesSavedSentence(outcome, false) } : {}),
  });
  return json;
}

/**
 * The session for a review package. Colour modes and a clip box that wait for
 * a scan that is not open are not in it. `onLeftOut` gets one sentence for each
 * other thing a save would report as left out.
 */
export function serializePackagedSession(modules: SessionWriterModules, deps: SessionSnapshotDeps, onLeftOut: (sentence: string) => void): string {
  const json = serializeActiveSession(modules, { ...deps, classChanges: deps.classChanges ?? true, heldColours: undefined, heldClip: undefined, onWithheld: onLeftOut });
  const classes = classChangesSavedSentence({ stored: [], tooLarge: classChangesLeftOutOfLastSave() }, false);
  if (classes) onLeftOut(classes);
  return json;
}

/**
 * The session for the recovery journal, or null when there is none to store.
 *
 * While the preview of a large LAS or LAZ is up, this is the session of the
 * loaded layers alone, and with the preview alone there is none. The preview
 * states the points and extent of a sample, so an entry named after it would
 * match no scan once the file is open. The journal stores the work on it in a
 * copy of its own (`previewWorkOnScreen`).
 */
export function serializeForRecovery(modules: SessionWriterModules, deps: SessionSnapshotDeps): string | null {
  const viewer = deps.getViewer();
  const stream = viewer.streamingCloud;
  if (!stream || !isPreviewRecord(stream.id)) return serializeActiveSession(modules, deps);
  if (viewer.clouds().length === 0) return null;
  const own = streamRecordOf(stream)?.layerId;
  const onPreview = (r: SessionLayerRecord | null | undefined): boolean => !!r && r.layerId === own;
  const elsewhere = (on: readonly SessionLayerRecord[] | null | undefined): readonly SessionLayerRecord[] => (on ?? []).filter((r) => !onPreview(r));
  const view = deps.ownershipView?.();
  const { camera: cameraOn, clip: clipOn, closed } = deps.sceneScans?.() ?? {};
  // A box with a corner on a loaded layer belongs to that layer too; a scene has one set of coordinates.
  const clipStays = !clipOn?.length || elsewhere(clipOn).length > 0;
  return serializeActiveSession(modules, {
    ...deps,
    getViewer: () => Object.create(viewer, { streamingCloud: { value: null } }) as Viewer,
    ...(view ? { ownershipView: () => ({ ...view, layers: view.layers.filter((l) => !l.stream) }) } : {}),
    sceneScans: () => ({ camera: onPreview(cameraOn) ? undefined : cameraOn, clip: clipOn && elsewhere(clipOn), closed }),
    captureViewState: () => {
      const { camera, clip, display, ...state } = deps.captureViewState();
      const mode = view?.activeViewerId ? viewer.colorModeOf(view.activeViewerId) : undefined;
      const layers = display?.layers?.filter((l) => l.source.layerId !== own);
      return {
        ...state,
        ...(mode ? { colorMode: mode } : {}),
        ...(onPreview(cameraOn) ? {} : { camera }),
        ...(clipStays ? { clip } : {}),
        ...(display ? { display: { ...display, ...(layers ? { layers } : {}) } } : {}),
      };
    },
    savedViews: () => deps.savedViews().flatMap((v): StoredView[] => {
      if (onPreview(v.scan)) return [];
      if (!v.clipScans?.some(onPreview)) return [v];
      const clipScans = elsewhere(v.clipScans);
      return [clipScans.length > 0 ? { ...v, clipScans } : { ...v, state: { ...v.state, clip: undefined }, clipScans: undefined }];
    }),
  });
}
