/**
 * sessionIo.ts — the session-restore orchestration lifted out of main.ts.
 *
 * `importSession` reads a saved `.olvsession`, verifies its stored scan
 * fingerprint against the loaded cloud, rebases its geometry into that cloud's
 * frame and applies the restored measurements / annotations / views / CRS /
 * camera. The pure halves it leans on already live in `../io/session`
 * (`parseSession`, `rebaseSessionGeometry`, `matchSessionToScan`) and are unit
 * tested there; the apply step is parameterised through {@link SessionIoDeps}
 * so the whole restore drives from plain fakes. The `ScanFacts` adapter
 * (`scanFactsFromStreaming` / `scanFactsFromStatic`) that used to live here
 * moved to `./sessionScanFacts` — `openScan.ts` calls it synchronously on every scan
 * load, so it stays eager, while this module (session-file import — a
 * deliberate, occasional user action) does not; both names are re-exported
 * here unchanged. `main.ts` calls in through `loadSessionIo()` (v0.7 shell
 * headroom), binding its own running state to the deps only once the module
 * resolves.
 *
 * Part of the v0.6 decomposition (see `docs/architecture/architecture-map.md`).
 */

import type { MeshUpChoice } from '../model/meshUp';
import { isCopyParent, unsavedCopiesOf, unsavedCopyNotes } from './memoryCopies';
import { openLayersOf, rememberSessionCredits, restoreSessionCredits } from '../io/sessionCredits';
import { setJobDetails } from '../model/deliverableFields';
import { restoreSheetStyle } from '../export/sheetKit/sessionStyle';
import { heldCutAxes, sessionUpAxisNote } from './sessionUpAxisNote';
import type { LayerUpFrame } from '../geo/frame/layerUpFrame';
import type { Viewer } from '../render/Viewer';
import type { WorkplaneSettings } from '../model/workplaneSettings';
import type { PointCloud } from '../model/PointCloud';
import type { ViewBookmarksService } from './viewBookmarks';
import type { CrsService } from '../geo/CrsService';
import type { ClassifierFrame } from '../render/class/classifyOffer';
import { isLinearUnitKnown, resolvedFromCrsInfo, type ResolvedCrs } from '../geo/CoordinateTypes';
import { isLocalLinearUnit, type LocalLinearUnit } from '../geo/CrsOverrideStore';
import { metresPerLinearUnit } from '../io/crs';
import { epsgCrsKind, type EpsgCrsKind } from '../convert/epsg';
import type { ViewStateBundle } from '../io/viewState';
import type { ViewLayerColor } from '../io/viewDisplay';
import { inOpeningMode, sourceOf } from './viewLayerColors';
import { isExportStale, staleExportReason } from '../export/exportStaleness';
import { summarizeMeasurementTrust } from '../render/measure/measurementTrust';
import type {
  DeclaredSpatialFacts,
  InspectionSession,
  RebasedSessionGeometry,
  RebaseTarget,
  ScanFacts,
  ScanMatch,
  SessionFlightPath,
  SessionLayerGroup,
  SessionScanSummary,
  SessionSpatialClaims,
  SessionSpatialVerdict,
} from '../io/session';
import type { WorkOwnership } from '../model/workOwnership';
import type { LiveLayerEvidence, PersistedLayerMatch, SessionLayerMapping, UnplacedGroupMember } from '../io/sessionOwnership';
import {
  loadHeldWorkRestore,
  loadViewLayerMatch,
  loadSessionSourceGate,
  loadSessionOwnership,
  loadVerifySessionManifest,
} from '../lazyChunks';
import {
  scanFactsFromStreaming,
  scanFactsFromStatic,
  declaredSpatialFromStreaming,
  declaredSpatialFromStatic,
  sessionSpatialClaimsOf,
  type StreamingScanSource,
  type StaticScanCloud,
} from './sessionScanFacts';
import { formatBytesIn } from '../io/formatByteSize';
import {
  coversHeldView,
  askForSessionRestore,
  beginSessionCheck,
  beginUserSessionImport,
  countedWork,
  editedSessionWaiting,
  forgetSessionEdits,
  heldSessionClassChanges,
  heldSessionColours,
  heldSessionWork,
  heldSessionClip,
  heldViewOnEach,
  holdSessionClassChanges,
  holdSessionClip,
  holdSessionColours,
  holdImportedSessionWork,
  heldWorkReplacedBy,
  holdSessionWork,
  inWords,
  keepSessionForItsScan,
  markPendingSessionRestore, pendingSessionWaits,
  markSessionWorkPlaced,
  putSessionFiles,
  replaceWaitingSessions,
  sessionAwaitsScan,
  sessionEditsOf,
  sessionRestoreOvertaken,
  sessionRestoreQuestionOpen,
  sessionRestoreSince,
  waitingSessionText,
  type SessionEdits,
} from './pendingSessionRestore';
import { sessionApplied } from './sessionApplied';
import { followWaitingWork } from './waitingWorkEdits';
import { heldWorkToJson } from './heldWorkDoc';
import { itemsInOtherState } from './recovery/recoveryJournal';
import type { SavedView } from '../io/session';
import type { ClipBox } from '../render/clip/clipBox';
import type { ReplaceOutcome, ReplaceRequest } from './discardGuard';
import type { ToastAction } from '../ui/panelChrome';
import { OPEN_SCAN } from '../ui/actionNames';
import type { StoredView } from './appContext';
import type { Measurement } from '../render/measure/types';
import type { Annotation } from '../render/annotate/types';
import { checkFor, checkSource, type SourceCheck } from '../io/sessionSourceIdentity';
import type { SessionSourceDeps } from './projectFrame';
import { overlayRegistry } from './overlayRegistry';
import { peekCloudUpAxisIndex } from '../render/layerUpRegistry';
import { classFrameKey, restoreClassChangesDetailed } from './session/classChanges';
import { isPreviewRecord, streamRecordOf } from '../io/previewRecord';
import { matchedScanOf, sameFileMatch, type MatchedScan } from './sessionMatchedScan';
import { factsOfFingerprintKey } from '../model/layerFingerprintKey';
import { activeLoadedRecords, isSummaryScan, olderStreamWork, openStreamScan, sameFile, sceneShiftOf, summaryRecordOf, type DrawnScan } from './sessionViewFrame';
import { ownByStream, ownerIdsOf } from './measurementOwnership';
import { clearedShape } from './layerLeaves';
import { heldViewLayers, listedView, recordBase, sameOrigin, shiftAnnotation, shiftClip, shiftMeasurement, shiftSavedView, streamedBesideLayers, withSavedViews, type HeldSessionWork, type HeldView, type PlacedView, type SessionLayerRecord } from '../io/sessionFrame';

// Re-exported so `sessionIo`'s public API is unchanged — `openScan.ts` reads
// `scanFactsFromStatic` off `./sessionScanFacts` directly (the hot scan-open path
// must not pull in the rest of this module), but existing importers of these
// names off `sessionIo` (tests, `layerIdentityService`'s doc comment) keep
// working exactly as before.
export {
  scanFactsFromStreaming,
  scanFactsFromStatic,
  declaredSpatialFromStreaming,
  declaredSpatialFromStatic,
};
export type { StreamingScanSource, StaticScanCloud };

/**
 * Whole-file byte ceiling for a `.olvsession`, checked on the File's size BEFORE
 * it is read. A shared session is untrusted input, and `parseSession` runs
 * `JSON.parse` over the entire text — an unbounded file can exhaust memory
 * before the parser's per-dimension caps ever apply (and before the try/catch
 * can surface it). An inspection session is analysis metadata, not the scan, so
 * even a rich Evidence Capsule is a few MB and a session of 20,000 measurements
 * is about 7 MB; 64 MiB is far above any real session while bounding the
 * parse (`JSON.parse` of a file of near-empty records costs roughly ten times
 * its size in heap). Over-limit is rejected onto the drop zone.
 */
export const MAX_SESSION_BYTES = 64 * 1024 * 1024;

/** The pure session functions `importSession` resolves lazily (from `../io/session`). */
export interface SessionModule {
  parseSession: (text: string) => InspectionSession;
  rebaseSessionGeometry: (
    session: InspectionSession,
    cloudOrigin: readonly [number, number, number],
    target?: RebaseTarget,
  ) => RebasedSessionGeometry;
  matchSessionToScan: (
    summary: SessionScanSummary | undefined,
    loaded: ScanFacts,
    storedOrigin?: readonly [number, number, number] | null,
  ) => ScanMatch;
  /** The origin the session stored for its summary's scan. */
  sessionScanOrigin?: (session: InspectionSession) => readonly [number, number, number] | null;
  detectSessionSpatialConflict: (
    claims: SessionSpatialClaims,
    declared: DeclaredSpatialFacts,
  ) => SessionSpatialVerdict;
  /** An id no other measurement has. */
  freshMeasurementId?: () => string;
}

/**
 * The running-app seam `importSession` writes through. Accessors are functions,
 * not snapshots, so a mid-import scan swap is seen (the restore re-reads the
 * viewer and active scan after every `await`, exactly as the inline version did
 * against the module-level `let`s).
 */
export interface SessionIoDeps {
  /** Resolves once the lazily-loaded Viewer chunk is in place — awaited before any `getViewer()`. */
  readonly viewerReady: Promise<unknown>;
  /** The live Viewer (a late-bound `let` in the shell). */
  getViewer: () => Viewer;
  /** The dynamic import of the pure session functions (`loadSession` in the shell). */
  loadSession: () => Promise<SessionModule>;
  /** The producing build's version string, for the stale-export disclosure (`__APP_VERSION__`). */
  readonly appVersion: string;
  /** The active scan id, or null when none is loaded. */
  getActiveScanId: () => string | null;
  /**
   * The stable LAYER-IDENTITY id of the active scan (resolved from its source
   * facts through the identity registry), or null when it carries no proven
   * identity. This is the owner restored work is attributed to — never the
   * scan/viewer id, which is not stable across a close and reopen.
   */
  getActiveLayerId: () => string | null;
  /** The active static cloud, or null (streaming / no scan). */
  getActiveCloud: () => PointCloud | null;
  /** The source-frame origin the session's geometry is rebased against (`exportGeoContext().origin`). */
  exportOrigin: () => readonly [number, number, number];
  /** The scene origin of the open layer with this stable id, or null when it is not open. */
  layerOrigin?: (layerId: string) => readonly [number, number, number] | null;
  /** The live project origin, or null when no project frame is set. */
  projectOrigin?: () => readonly [number, number, number] | null;
  /** Whole-file source checks. Absent: the source is not checked. */
  readonly sourceIdentity?: SessionSourceDeps;
  /** The active scan's resolved up frame (`app/layerUpFrames.ts`), or null when none is open. */
  activeUpFrame?: () => LayerUpFrame | null;
  /**
   * The open static layers with the source evidence their ids are bound on.
   * Present: saved layer ids are mapped onto these before anything is placed.
   */
  liveLayers?: () => readonly LiveLayerEvidence[];
  /** The stable layer id of an open scan by viewer id, so class changes find the copy they were saved from. */
  layerStableId?: (viewerId: string) => string | null;
  /** Saved-view store: `restore` replaces the list, `names` feeds the Inspector. */
  bookmarks: Pick<ViewBookmarksService, 'restore' | 'names'> & Partial<Pick<ViewBookmarksService, 'scanOf'>>;
  /** Push the restored view names into the Inspector panel. */
  setInspectorViews: (names: string[]) => void;
  /**
   * Restore the Layers panel's group arrangement. The records name their
   * members by stable layer id, so the panel re-attaches each group to the
   * scans that are actually open and keeps the rest waiting for the next save.
   */
  restoreLayerGroups: (groups: readonly SessionLayerGroup[]) => void;
  /** Set the up axes a session saved for PLY and OBJ files with no coordinate system. */
  restoreUpChoices?: (choices: readonly MeshUpChoice[]) => void;
  /** Re-apply the reference plane a session saved. Optional: an older host has none. */
  restoreReferencePlane?: (settings: WorkplaneSettings) => void;
  /** Draw the flight path a session saved, or remove the one held (null). Optional: an older host has none. */
  restoreFlightPath?: (data: SessionFlightPath | null) => Promise<string> | void;
  /** Re-render the measurements panel from the viewer's store. */
  refreshMeasurePanel: () => void;
  /** Re-render the annotations panel from the viewer's store. */
  refreshAnnotationPanel: () => void;
  /**
   * Apply a global view-state bundle through the shared, camera-last path.
   * `layerId`, `clipLayerId`: the open layers the camera and the clip box are
   * on; the streamed or active scan when null.
   */
  applyViewState: (vs: ViewStateBundle, layerId?: string | null, clipLayerId?: string | null) => void;
  /** Bring back the colour modes of open layers. Absent: those of a layer opened after an import are not applied. */
  restoreLayerColors?: (layers: readonly ViewLayerColor[]) => void;
  /** Restore the author's CRS override (`crsService.setOverride`). */
  setCrsOverride: (args: Parameters<CrsService['setOverride']>[0]) => ResolvedCrs | null;
  /** Place the open layers again after a coordinate system changed. The work on a layer that moves follows it (`layerWorkMove.ts`). */
  refreshLayerFrames?: () => void;
  /** Take the clip box and the point filters of a waiting session out of the scene with its work. */
  retireSceneState?: () => void;
  /** Read the clip box before that. The result puts back one set on an open scan (`LayerService.keepClip`). */
  keepClip?: () => (() => void) | null;
  /**
   * The active scan's CRS before the restore (`crsService.current()`). The
   * notice says when the restore changed it. Absent: the scan's own declared
   * CRS stands in for it when the record is complete.
   */
  currentCrs?: () => ResolvedCrs | null;
  /** The open stream's own CRS, which is not the active scan's beside a loaded one. Absent: {@link currentCrs}. */
  streamCrs?: () => ResolvedCrs | null;
  /** The classifier's facts about the frame in force (`crsService.context()`), for the class restore notice. */
  classifierFrame?: () => ClassifierFrame | null;
  /**
   * Ask before the file replaces measurements, annotations or saved views that
   * are already open. Absent: nothing is asked.
   */
  confirmReplace?: (req: ReplaceRequest) => Promise<ReplaceOutcome>;
  /** The saved views now open, for telling whether the file adds anything. */
  currentViews?: () => readonly StoredView[];
  /** Fire a toast, optionally with one action button or a short list of them. */
  showToast: (message: string, action?: ToastAction | readonly ToastAction[]) => void;
  /**
   * Open the scan file picker. The chosen file goes through the normal open
   * path, where a session waiting for that scan applies. Absent: the notice
   * offers no picker action.
   */
  openScanPicker?: () => void;
  /** Surface a fatal import error on the drop zone. */
  setDropError: (message: string) => void;
  /** Told after an import put its work on the page. */
  onRestored?: () => void;
}

/** What a refused session waits for, and what the user can do about an open scan of its file name. */
function refusedNext(want: string | undefined, on: MatchedScan | null): string {
  const { named, openName = want, namesakes = 0 } = on ?? { named: null };
  if (named === 'inactive' && openName) return `“${openName}” is open but is not the active scan. Make it the active scan, then import the session again.`;
  if (named === 'copies' && openName) return `“${openName}” is open more than once. Make the copy it belongs to the active scan, then import the session again.`;
  if (!want) return 'It will be applied when its source scan opens.';
  if (named === 'other-file') return `${namesakes > 1 ? 'The open files named' : 'The open'} “${want}” ${namesakes > 1 ? 'are different files' : 'is a different file'}. The session will be applied when its own “${want}” opens.`;
  return `It will be applied when “${want}” opens.`;
}

/** Said when an edited session is refused after another took its place. */
const NOT_KEPT = 'A session imported since waits for its scan, so this one is not kept, and the edits made to it are lost.';

/** Said when a session of one waiting scan takes the place of another. */
const replacedSession = (s: { readonly name: string; readonly edited: boolean } | null): string => (!s ? ''
  : ` “${s.name}”, imported earlier and still waiting for its scan, was replaced${s.edited ? ', and the edits made to it are lost. Import it again to restore it without them.' : '. Import it again to restore it.'}`);

/**
 * Whether a save of this scene writes a project frame, which is when work on
 * it is `project` work: every open layer has a proven identity, and either two
 * or more are open or the one open layer is still placed off its own origin.
 * A lone layer in its own frame is saved without one, so its work is
 * `source-local`.
 */
function savesProjectFrame(
  openCount: number,
  live: readonly LiveLayerEvidence[],
  layerOrigin: SessionIoDeps['layerOrigin'],
): boolean {
  if (openCount === 0 || live.length !== openCount) return false;
  if (live.length >= 2) return true;
  const so = live[0]!.sourceOrigin;
  const o = layerOrigin?.(live[0]!.layerId) ?? null;
  return !!so && !!o && o.some((c, k) => c !== so[k]);
}

/** `live` with the layer `id` first. Of the open copies of one file, `mapSessionLayers` takes the first. */
export const layerFirst = (live: readonly LiveLayerEvidence[], id: string | null): readonly LiveLayerEvidence[] =>
  [...live.filter((l) => l.layerId === id), ...live.filter((l) => l.layerId !== id)];

/**
 * The live layers with their whole-file digests. Only the layers in `hash` are
 * hashed: those in the frame of a saved layer that records a digest to compare.
 */
async function withDigests(live: readonly LiveLayerEvidence[], hash: ReadonlySet<string>, deps: SessionIoDeps): Promise<readonly LiveLayerEvidence[]> {
  if (!deps.sourceIdentity || hash.size === 0) return live;
  const out: LiveLayerEvidence[] = [];
  for (const l of live) {
    if (!hash.has(l.layerId)) { out.push(l); continue; }
    const d = await deps.sourceIdentity.digest(l.layerId);
    out.push(d.sha256 ? { ...l, sha256: d.sha256 } : l);
  }
  return out;
}

/** How a stream was confirmed as the session's source without a whole-file hash. */
function remoteBasisNote(checks: readonly SourceCheck[]): string {
  const basis = checks.find((c) => c.verdict === 'same' && c.basis)?.basis;
  return basis ? ` Source confirmed without asking: ${basis}.` : '';
}

/** What a session's summary records of its source, for the check. */
function savedSourceOf(summary: SessionScanSummary | undefined): Parameters<typeof checkSource>[1] {
  const remote = summary?.sourceAddress && summary.contentFingerprint
    ? { address: summary.sourceAddress, headFingerprint: summary.contentFingerprint, ...(summary.strongEtag ? { etag: summary.strongEtag } : {}) }
    : undefined;
  return { name: summary?.fileName, sha256: summary?.sha256, ...(remote ? { remote } : {}) };
}

/** The axis heights on an open layer are read along: its resolved one, or `recorded` while the layer is not open. */
function openUpAxis(deps: SessionIoDeps, layerId: string | undefined, recorded: 'y' | 'z'): 'y' | 'z' {
  const viewer = deps.getViewer();
  // Work that names no layer is placed on the active scan.
  const id = layerId === undefined ? deps.getActiveScanId() : viewer.clouds().find((v) => deps.layerStableId?.(v) === layerId);
  const cloud = id ? viewer.getCloud(id) : undefined;
  if (!cloud) return recorded;
  return peekCloudUpAxisIndex(cloud) === 2 ? 'z' : 'y';
}

/** Compare every saved layer that maps to an open one with that file. */
async function frameChecks(
  layers: ReadonlyArray<{ readonly layerId: string; readonly sourceName: string; readonly sha256?: string }>,
  mapping: SessionLayerMapping,
  identity: SessionSourceDeps,
): Promise<SourceCheck[]> {
  const checks: SourceCheck[] = [];
  for (const l of layers) {
    const m = mapping.byId.get(l.layerId);
    if (m?.kind === 'resolved') checks.push(checkSource(m.liveId, { name: l.sourceName, sha256: l.sha256 }, await identity.digest(m.liveId)));
  }
  return checks;
}

/** Every layer id held work names, as owner or pick layer. */
function heldLayerIds(held: { measurements: readonly Measurement[]; annotations: readonly Annotation[] }): Set<string> {
  const ids = new Set<string>();
  for (const m of held.measurements) for (const id of [m.owner?.layerId, ...(m.pickLayers ?? [])]) if (id) ids.add(id);
  for (const a of held.annotations) if (a.owner?.layerId) ids.add(a.owner.layerId);
  return ids;
}

/** The file names of the scans held work waits for, as the file recorded them. */
function unmatchedNames(
  held: { measurements: readonly Measurement[]; annotations: readonly Annotation[] },
  frame: InspectionSession['projectFrame'],
  mapping: SessionLayerMapping | null,
  kind: PersistedLayerMatch['kind'],
  viewLayers: readonly string[] = [],
): string[] {
  if (!frame || !mapping) return [];
  const ids = new Set([...heldLayerIds(held), ...viewLayers]);
  const names = frame.layers
    .filter((l) => l.sourceName !== '' && ids.has(l.layerId) && [...mapping.byId].some(([saved, m]) => m.kind === kind && (saved === l.layerId || `${saved}~unmatched` === l.layerId)))
    .map((l) => `“${l.sourceName}”`);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** What the restore says about group members it could not put in their groups. */
function unplacedGroupNote(unplaced: ReadonlyMap<string, UnplacedGroupMember>): string {
  const of = (reason: UnplacedGroupMember['reason']): UnplacedGroupMember[] => [...unplaced.values()].filter((m) => m.reason === reason);
  const named = (list: readonly UnplacedGroupMember[]): string => {
    const names = [...new Set(list.filter((m) => m.name !== '').map((m) => `“${m.name}”`))].sort((a, b) => a.localeCompare(b));
    return names.length > 0 ? ` (${names.join(', ')})` : '';
  };
  const missing = of('missing');
  const ambiguous = of('ambiguous');
  const m = missing.length;
  const a = ambiguous.length;
  return (m > 0
    ? ` ${plural(m, 'layer group member')} ${m === 1 ? 'is' : 'are'} waiting for ${m === 1 ? 'its scan' : 'their scans'}${named(missing)}: `
      + `open ${m === 1 ? 'it' : 'them'} and import the session again. Saving the session keeps ${m === 1 ? 'it' : 'them'}.`
    : '')
    + (a > 0
      ? ` ${plural(a, 'layer group member')}${named(ambiguous)} ${a === 1 ? 'matches' : 'match'} more than one open scan, `
        + `so ${a === 1 ? 'it was' : 'they were'} not added to ${a === 1 ? 'its group' : 'their groups'}. Saving the session keeps ${a === 1 ? 'it' : 'them'}.`
      : '');
}

/** `views` under free names: one that `before` or an earlier view has gets a number, as in "Slope (2)". */
function withFreeNames(views: readonly StoredView[], before: readonly { readonly name: string }[]): StoredView[] {
  const used = new Set(before.map((v) => v.name));
  return views.map((v) => {
    let { name } = v;
    for (let n = 2; used.has(name); n++) name = `${v.name} (${n})`;
    used.add(name);
    return name === v.name ? v : { ...v, name };
  });
}

const byId = <T extends { id: string }>(items: readonly T[]): T[] => [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/**
 * Whether the file holds exactly the work already open, so importing it
 * discards nothing. Any difference at all counts as different.
 */
export function sameSessionWork(
  open: { measurements: readonly { id: string }[]; annotations: readonly { id: string }[]; views: readonly StoredView[] },
  file: { measurements: readonly { id: string }[]; annotations: readonly { id: string }[]; views: readonly { name: string; camera: unknown }[] },
): boolean {
  if (open.measurements.length !== file.measurements.length || open.annotations.length !== file.annotations.length || open.views.length !== file.views.length) return false;
  if (JSON.stringify(byId(open.measurements)) !== JSON.stringify(byId(file.measurements))) return false;
  if (JSON.stringify(byId(open.annotations)) !== JSON.stringify(byId(file.annotations))) return false;
  return open.views.every((v, i) => !v.state && v.name === file.views[i]!.name && JSON.stringify(v.pose) === JSON.stringify(file.views[i]!.camera));
}

/**
 * The ids of the held items that `session` holds in another state, as before a
 * rename. The held work is read as a file is, so equal items compare equal.
 * Held work that cannot be read counts as another state.
 */
function heldInOtherState(session: InspectionSession, parse: SessionModule['parseSession']): ReadonlySet<unknown> {
  const held = heldSessionWork();
  if (!held) return new Set();
  const itemsOf = ({ origin, projectFrame, measurements, annotations }: InspectionSession): string => JSON.stringify({ origin, projectFrame, measurements, annotations });
  try {
    return new Set(itemsInOtherState(itemsOf(parse(heldWorkToJson(held))), itemsOf(session)));
  } catch {
    return new Set([...held.measurements, ...held.annotations].map((x) => x.id));
  }
}

/** The longest CRS name the restore notice prints; a session is untrusted input. */
const CRS_NOTICE_NAME_MAX = 80;

const CRS_UNIT_WORDS: Readonly<Record<string, string>> = {
  metre: 'metres',
  foot: 'international feet',
  'us-survey-foot': 'US survey feet',
};

/**
 * The sentence naming the coordinate system a session applied: the CRS the
 * service resolved and its unit, whether or not it has an EPSG code. A local
 * choice with a declared unit says so; one without says no unit.
 */
export function appliedCrsSentence(crs: ResolvedCrs, scan = 'this scan'): string {
  const raw = (crs.name ?? '').replace(/\s+/g, ' ').trim();
  const name = raw.length > CRS_NOTICE_NAME_MAX ? `${raw.slice(0, CRS_NOTICE_NAME_MAX - 1)}…` : raw;
  const unit = CRS_UNIT_WORDS[crs.linearUnit] ?? 'linear unit not declared';
  // A local choice in a declared unit already names it ("Local coordinates in
  // metres (no CRS)").
  const label = crs.kind === 'local' && CRS_UNIT_WORDS[crs.linearUnit] !== undefined && name.includes(unit)
    ? name
    : crs.kind === 'local'
    ? `${name || 'Local coordinates'} (no EPSG code; ${unit})`
    : `${name || (crs.epsg != null ? `EPSG:${crs.epsg}` : 'an unnamed coordinate system')}${crs.epsg != null && !name.includes(String(crs.epsg)) ? ` [EPSG:${crs.epsg}]` : ''} (${unit})`;
  return `This session set the coordinate system to ${label}. It applies to ${scan} for now and is not saved on this device.`;
}

/**
 * The unit of a session's local CRS to restore: one of the three units the
 * picker offers, and only when the factor recorded with it is that unit's. A
 * local frame without one, or with a factor that does not match its unit,
 * restores without a unit, so its metric figures stay withheld.
 */
function sessionLocalUnit(crs: ResolvedCrs): LocalLinearUnit | undefined {
  const u = crs.linearUnit;
  return isLocalLinearUnit(u) && Math.abs(metresPerLinearUnit(u) - crs.linearUnitToMetres) < 1e-12 ? u : undefined;
}

/**
 * Whether two resolved CRSs mean the same coordinates: kind, code and linear
 * unit. The source and the name may differ (a format specification's metres
 * and the user's local metres are one frame).
 */
function sameActiveCrs(a: ResolvedCrs | null, b: ResolvedCrs): boolean {
  if (!a) return false;
  const unit = (c: ResolvedCrs): string => (isLinearUnitKnown(c) ? `${c.linearUnit}:${c.linearUnitToMetres}` : 'none');
  return a.kind === b.kind && a.epsg === b.epsg && unit(a) === unit(b);
}

/** A CRS named for a notice: its name, capped, with its EPSG code when the name lacks it. */
function noticeCrsLabel(name: string | undefined, epsg: number | undefined): string {
  const raw = (name ?? '').replace(/\s+/g, ' ').trim();
  const capped = raw.length > CRS_NOTICE_NAME_MAX ? `${raw.slice(0, CRS_NOTICE_NAME_MAX - 1)}…` : raw;
  if (!capped) return epsg != null ? `EPSG:${epsg}` : 'an unnamed coordinate system';
  return epsg != null && !capped.includes(String(epsg)) ? `${capped} [EPSG:${epsg}]` : capped;
}

/**
 * The sentence for a session CRS of another kind than the scan's declared
 * CRS: both are named, and the scan's is the one in use.
 */
function kindConflictSentence(
  scan: { readonly name?: string; readonly epsg?: number; readonly isGeographic?: boolean; readonly geocentric?: boolean } | undefined,
  session: ResolvedCrs,
  /** The kind the EPSG table gives the session's code. */
  tableKind: EpsgCrsKind,
): string {
  const scanKind = scan?.geocentric ? 'geocentric' : scan?.isGeographic ? 'geographic' : 'projected';
  const lead = `This session's coordinate system, ${noticeCrsLabel(session.name, session.epsg)} (${session.kind}), was not applied ` +
    `because the scan declares a ${scanKind} one, ${noticeCrsLabel(scan?.name, scan?.epsg)}, which stays in use.`;
  if (tableKind === session.kind) return lead;
  // Why no action is offered: the code is not of the kind the session names.
  if (tableKind === 'unknown') {
    return `${lead} EPSG:${session.epsg} is not in the EPSG tables this app holds, so its kind cannot be checked.`;
  }
  return `${lead} EPSG:${session.epsg} is ${tableKind === 'engineering' ? 'an' : 'a'} ${tableKind} CRS, not a ${session.kind} one.`;
}

/**
 * Import an inspection session: restore measurements, annotations and views.
 * `skipScanConfirm` is set only by the "Apply anyway" action after a partial
 * scan-identity match, so the same restore re-runs past the confirmation gate.
 * `reapply` is set when a session imported before any scan was open is applied
 * again onto the scan that has just opened: the work in the viewer is that
 * session's own, so nothing is asked.
 */

/** Said when a user import would stack its question over an automatic restore's. */
const QUESTION_OPEN = 'Session not imported because a question about another session is open. Answer it, then import this session again.';

export async function importSession(
  file: File,
  /**
   * `reapply`: the session restored with no scan open, matched to the scan
   * that opened; `since` is its place in the order of session events, read
   * when it was taken (`sessionRestoreSince`). `awaiting`: a session refused on
   * another scan, offered to the scan that opened (the value is the offer's
   * `since`, see `keepSessionForItsScan`). `again`: the open layers were
   * placed elsewhere in the scene while the import was checked, so it runs
   * once more against where they are. `sessionViews`: the saved views the
   * waiting session put in the list, read when its scan opened. A view saved
   * since is the user's.
   */
  opts: { skipScanConfirm?: boolean; reapply?: boolean; awaiting?: number; since?: number; again?: boolean; keepFlightPath?: boolean; sessionViews?: ReadonlySet<StoredView> },
  deps: SessionIoDeps,
): Promise<boolean> {
  // Set once the session's work is in the scene, so a later failure still reports it applied.
  let applied = false;
  // Set once the scene is this import's.
  let placing = false;
  // Held work this session left is for the stream that is open.
  let placeOnStream = false;
  // An offer (a waiting session tried on a scan that opened) and a reapply are
  // automatic restores, the user's older requests. A session the user imports
  // since and that places its work overtakes them: from then on they change
  // nothing and say nothing. Checked after every step that yields, and last
  // just before the scene changes.
  const offer = opts.awaiting !== undefined;
  const automatic = offer || !!opts.reapply;
  const since = opts.awaiting ?? (opts.reapply ? opts.since : undefined);
  const overtaken = (): boolean => since !== undefined && sessionRestoreOvertaken(since);
  const sessionViews = opts.sessionViews ?? new Set(deps.currentViews?.() ?? []);
  // One session question at a time. An automatic restore asks only once the
  // user's imports have finished; a user import that would ask, or place its
  // work, while an automatic restore's question is open is refused, so the
  // answer to that question is never ignored.
  const endUserImport = automatic ? null : beginUserSessionImport();
  const endCheck = automatic ? beginSessionCheck(file) : null;
  const ask = <T>(question: () => Promise<T>): Promise<T | null> => (automatic ? askForSessionRestore(since, question) : question());
  const questionOpenElsewhere = (): boolean => !automatic && sessionRestoreQuestionOpen();
  // Keep the session for its own scan, with this import to offer it through
  // when a scan opens. An offer refused on a scan the user never picked
  // returns this without a word.
  // The name of another session it took the place of is left for the message.
  let tookPlaceOf: { readonly name: string; readonly edited: boolean } | null = null;
  const takePlace = (inScene: boolean, take: () => string | null): void => {
    const edited = editedSessionWaiting(file, { inScene, checked: false }) !== null;
    const name = take();
    if (name) tookPlaceOf = { name, edited };
  };
  const keepForItsScan = (): false => {
    takePlace(true, () => keepSessionForItsScan(file, since, (f, o) => importSession(f, o, deps), text || undefined));
    return false;
  };
  // A session that waited is applied with the edits made to its work, also through Apply anyway.
  const waited = automatic || !!opts.skipScanConfirm;
  const edits: SessionEdits | null = waited ? sessionEditsOf(file) : null;
  // On a refusal that does not keep the session, one with edits is kept: its file does not hold them.
  const keepEdits = (): string => {
    if (!edits) return '';
    keepForItsScan();
    return sessionAwaitsScan(file) ? ` The session waits for its scan. Your edits are kept with it.${replacedSession(tookPlaceOf)}`
      : ` ${NOT_KEPT}`;
  };
  // Set once the scan the import is checked against is known: whether another took its place.
  let scanSwapped = (): boolean => false;
  // A session the user imports asks before it takes the place of one that waits with edits. False on Cancel,
  // and when a scan opened while the question was open.
  const mayReplaceEdited = async (inScene: boolean): Promise<boolean> => {
    const other = automatic || !deps.confirmReplace ? null : editedSessionWaiting(edits ? file : null, { inScene, checked: true });
    if (!other) return true;
    if (questionOpenElsewhere()) {
      deps.showToast(QUESTION_OPEN);
      return false;
    }
    if (await deps.confirmReplace!({ kind: 'import', name: file.name, waiting: other.name }) === 'cancel') {
      deps.showToast('Session not imported. Your current work is unchanged.');
      return false;
    }
    if (!scanSwapped()) return true;
    deps.showToast('Session not applied: the active scan changed while it was importing.' + keepEdits());
    return false;
  };
  // The text of the file, for telling this session from another that waits.
  let text = '';
  // The coordinate-system disclosure, held until the final toast: the toast host
  // shows one message at a time, so a notice shown earlier is replaced by the
  // restore toast before it can be read.
  let crsNotice: { readonly text: string; readonly action?: { readonly label: string; readonly onClick: () => void } } | null = null;
  try {
    // A shared `.olvsession` is untrusted; reject an over-large file up front,
    // before it is read, so `JSON.parse` of the whole text can't exhaust memory.
    // This is the whole-file ceiling; the parser's per-dimension caps (item
    // counts, per-measurement points) bound the rest once the JSON is in hand.
    if (file.size > MAX_SESSION_BYTES) {
      throw new Error(
        `This session file is too large (${formatBytesIn(file.size, 'MiB', 0)}; ` +
          `limit ${formatBytesIn(MAX_SESSION_BYTES, 'MiB', 0)}).`,
      );
    }
    // The session path's imports are light (no three.js), so a session restore
    // can finish before the lazily-imported Viewer chunk resolves — leaving
    // `viewer` as its null sentinel. Await viewerReady so every `viewer.*`
    // access below is safe (measure/annotate are built in the Viewer ctor, so
    // no GPU backend is needed — just a non-null instance).
    await deps.viewerReady;
    const viewer = deps.getViewer();
    const { parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict, sessionScanOrigin, freshMeasurementId } =
      await deps.loadSession();
    // The text of a session that waits was read at its import; the file can be moved or changed since.
    text = (waited ? waitingSessionText(file) : undefined) ?? await file.text();
    if (overtaken()) return false;
    // Lazy: the ownership resolver lives off the index chunk — session restore is
    // on-demand, so its cost belongs on the restore path, not the initial load.
    const parsed = parseSession(text);
    const ownershipModule = await loadSessionOwnership();
    const owned = ownershipModule.ownedByPicks(parsed);
    const session = edits ? edits(owned) : owned;
    if (overtaken()) return false;
    // If an older build wrote this session, a newer one may grade or label the
    // scan differently — surface that so the user can re-save. Absent stamp
    // (pre-v6 file) reads as "an earlier version".
    if (isExportStale(session.software, deps.appVersion)) {
      const note = staleExportReason(session.software, deps.appVersion);
      // Said when the file was dropped; not again each time a scan is offered it.
      if (note && !offer) deps.showToast(note);
    }
    // Session vertices are LOCAL to the origin of the scan they were captured
    // against. Imported onto a DIFFERENT loaded cloud (a different floored
    // origin), they must be rebased into that cloud's frame or they land
    // displaced by the two origins' difference — and a later export would
    // compound the error by adding the new origin. With no cloud loaded there
    // is nothing to rebase against; keep the verbatim geometry (the missing-
    // scan toast below already tells the user to drop the scan).
    const haveCloud = viewer.clouds().length > 0 || viewer.hasStreamingCloud;
    // The scan an offer was made to has closed meanwhile: the session waits on.
    if (offer && !haveCloud) return keepForItsScan();
    // Edited work goes on its scan only: on an empty viewer the session would wait again, read from its file.
    if (edits && !haveCloud) {
      deps.showToast('Session not applied: no scan is open.' + keepEdits());
      return false;
    }
    // A session CRS of another kind than the scan's own declared CRS. It
    // refuses the session's CRS, never its work: the work restores under the
    // scan's CRS and the notice offers the session's.
    let kindConflict = false;
    // Capture the scan this import matches against, re-checked before we attach
    // state. A session restore routes ahead of the loading guard, so a scan
    // swapped in mid-import must not inherit another scan's measurements.
    const targetId = deps.getActiveScanId();
    const targetStreamingCloud = viewer.streamingCloud;
    const targetStaticCloud = targetId ? viewer.getCloud(targetId) : undefined;
    const targetChanged = (): boolean =>
      deps.getActiveScanId() !== targetId ||
      viewer.streamingCloud !== targetStreamingCloud ||
      (targetId ? viewer.getCloud(targetId) : undefined) !== targetStaticCloud;
    scanSwapped = targetChanged;
    const want = session.scanSummary?.fileName;
    const savedOrigin = sessionScanOrigin?.(session);
    const judge = (facts: ScanFacts): ScanMatch =>
      sameFileMatch(matchSessionToScan(session.scanSummary, facts, savedOrigin), session.scanSummary, facts, savedOrigin, facts.origin ?? viewer.streamingCloud?.renderOrigin);
    // The saved layer ids are this file's page's ids, not this page's. Each
    // layer the file's project frame records is matched to an open layer on its
    // source evidence (fingerprint, file origin, axis, EPSG) before anything is
    // checked or placed. A frame layer that is matched is a verified scan of
    // this session, a stronger check than the one summary scan below.
    // The restored work waits off the scene while its source is checked. The
    // scan is usable meanwhile, so anything on the scene when the work is
    // placed was put there by the user since, and is kept beside it.
    const clearedForReapply = !!(opts.reapply && haveCloud && deps.sourceIdentity);
    if (clearedForReapply && !opts.again) {
      // A shape begun while the file is read has its points on the open scan.
      if (viewer.measure.drafting) viewer.measure.loadKeepingDraft([]);
      else viewer.measure.reset();
      // Not a reset, which drops the bytes of attached files.
      viewer.annotate.loadAnnotations([]);
    }
    const liveNow = haveCloud ? layerFirst(deps.liveLayers?.() ?? [], deps.getActiveLayerId()) : [];
    // An offer is checked on the evidence already in hand before any file is
    // hashed: a frame record with a candidate among the open layers, an open
    // layer in the frame of a record whose digest could match it under another
    // name, or a summary that is not a clear conflict with the matched scan.
    // Only open layers in such a frame are ever hashed.
    const needDigest = session.projectFrame ? ownershipModule.layersNeedingDigest(session.projectFrame.layers, liveNow) : new Set<string>();
    // Open layers a group member's source record could match by digest only.
    const groupDigest = ownershipModule.layersNeedingDigest(ownershipModule.groupMemberSources(session.layerGroups), liveNow);
    let hashLayers = true;
    if (offer) {
      const cheapFrame = session.projectFrame ? ownershipModule.mapSessionLayers(session.projectFrame, liveNow) : null;
      const frameMayMatch = needDigest.size > 0 || (!!cheapFrame && [...cheapFrame.byId.values()].some((m) => m.kind !== 'missing'));
      const candidate = matchedScanOf(viewer, deps, judge, want);
      const summaryMayMatch = !!candidate && candidate.match.verdict !== 'conflict';
      if (!frameMayMatch && !summaryMayMatch) return keepForItsScan();
      hashLayers = frameMayMatch;
    }
    const live = haveCloud
      ? await (hashLayers ? withDigests(liveNow, new Set([...needDigest, ...groupDigest]), deps) : Promise.resolve(liveNow)).then((l) => (deps.liveLayers ? l : null))
      : null;
    if (overtaken()) return false;
    const frameMapping: SessionLayerMapping | null = live && session.projectFrame
      ? ownershipModule.mapSessionLayers(session.projectFrame, live)
      : null;
    // Work on a large LAS or LAZ streamed from disk names that stream's record.
    // It is held, and placed once its file is open, through the source question
    // held work asks. An open stream that answers to a record is a scan of the session,
    // and so is one whose sample was saved as a layer.
    const streamRecords = (session.projectFrame?.layers ?? []).filter((l) => isPreviewRecord(l.layerId));
    const openStreamRecord = streamRecordOf(viewer.streamingCloud);
    const heldRestore = viewer.streamingCloud && session.projectFrame && (streamRecords.length > 0 || openStreamRecord) ? await loadHeldWorkRestore() : null;
    const layerMatch = haveCloud && [session, ...session.views].some((v) => v.display?.layers) ? await loadViewLayerMatch() : null;
    if (overtaken()) return false;
    const openRecords = heldRestore && viewer.streamingCloud ? heldRestore.streamRecordsFor(
      { upAxis: session.upAxis, projectOrigin: session.projectFrame!.projectOrigin, layers: session.projectFrame!.layers, measurements: [], annotations: [] },
      viewer.streamingCloud, openStreamRecord?.sourceOrigin ?? deps.exportOrigin(), matchSessionToScan) : [];
    const onStream = openRecords.some((l) => isPreviewRecord(l.layerId));
    const frameVerified = !!frameMapping && [...frameMapping.byId.values()].some((m) => m.kind === 'resolved');
    // Guard the rebase: a session's geometry is local to the scan it was
    // captured over, so realigning it onto the loaded cloud is only correct when
    // that IS its scan. Compare the session's stored fingerprint (built the same
    // way exportSession writes it) against the loaded scan. A clear conflict is
    // refused rather than silently realigned onto the wrong scan; a partial
    // match asks the user to confirm before anything is applied.
    let scanMatch: ScanMatch | undefined;
    let sourceChecks: readonly SourceCheck[] = [];
    const streamedSummary = streamedBesideLayers(session);
    const summaryRecord = summaryRecordOf(session);
    const summaryLayer = (summaryRecord && frameMapping?.byId.get(summaryRecord.layerId)) ?? null;
    const matched = haveCloud
      ? matchedScanOf(viewer, deps, judge, want, frameVerified ? (summaryLayer?.kind === 'resolved' ? summaryLayer.liveId : null) : undefined)
      : null;
    const on = matched?.scan ?? null;
    // The layer that scan is, and the origin it is drawn from. A stream is read through the active layer's, as its own services are.
    const anchorId = on?.cloud ? on.layerId ?? (on.viewerId === targetId ? deps.getActiveLayerId() : null) : deps.getActiveLayerId();
    const anchorAt = (): readonly [number, number, number] => (on?.cloud && on.layerId && on.viewerId !== targetId ? deps.layerOrigin?.(on.layerId) : null) ?? deps.exportOrigin();
    if (haveCloud) {
      const loadedFacts = on?.facts;
      // An offer refused on any scan but the one its session names keeps it
      // quietly; on that one the user was told to expect it, so the refusal
      // is said as for a session dropped there.
      const quiet = offer && !(want && loadedFacts?.fileName && want.toLowerCase() === loadedFacts.fileName.toLowerCase());
      let match: ScanMatch | undefined;
      if (loadedFacts) {
        match = matched!.match;
        // A verified frame places the work even when the summary scan is not
        // the active one, so its files are checked in that case too.
        if (deps.sourceIdentity && (frameVerified || match.verdict !== 'conflict')) {
          sourceChecks = frameVerified && frameMapping && session.projectFrame
            ? await frameChecks(session.projectFrame.layers, frameMapping, deps.sourceIdentity)
            : [checkSource(null, savedSourceOf(session.scanSummary), on!.primary || on!.layerId ? await deps.sourceIdentity.digest(on!.primary ? null : on!.layerId) : { sha256: null, note: null, name: on!.facts.fileName })];
          if (overtaken()) return false;
          // The same bytes are the same scan, whatever the file is now called.
          if (!frameVerified && sourceChecks[0]?.verdict === 'same') match = { ...match, verdict: 'strong' };
        }
        scanMatch = match;
        if (match.verdict === 'conflict' && !frameVerified && !onStream) {
          const why = match.reasons[0] ?? 'its scan fingerprint does not match';
          if (!(await mayReplaceEdited(true))) return false;
          // Kept for its own scan: each scan that opens is offered it through
          // this same match. A scan offered it that is not its own says nothing.
          keepForItsScan();
          if (offer) return false;
          deps.showToast(
            `This session was captured over a different scan (${why}), so it was not applied. ` +
              (edits && !sessionAwaitsScan(file) ? NOT_KEPT : refusedNext(want, matched)) + unsavedCopyNotes(session) + replacedSession(tookPlaceOf),
          );
          return false;
        }
        if (match.verdict === 'partial' && !opts.skipScanConfirm && !frameVerified && !onStream) {
          if (quiet) return keepForItsScan();
          // Not a clear conflict, but not a confirmed match — don't touch the
          // scene until the user opts in. "Apply anyway" re-imports with the
          // check skipped, so the same restore proceeds on their confirmation.
          const why = match.reasons[0] ?? '';
          const whyDetail = why ? ` (${why})` : '';
          // A clip box around the whole scan gives a copy of the same extents: the session waits for the copy the note asks for.
          const copyNote = want?.toLowerCase() === loadedFacts.fileName?.toLowerCase() ? '' : unsavedCopyNotes(session);
          if (copyNote && !(await mayReplaceEdited(true))) return false;
          if (copyNote) keepForItsScan();
          deps.showToast(
            `This session's scan couldn't be fully verified${whyDetail}. ` +
              'Applying it may place its measurements on the wrong scan.' + copyNote + (keepEdits() || replacedSession(tookPlaceOf)),
            // A user import from here on: the scene may hold work placed since
            // the scan opened, so it asks before replacing it, as a dropped session does.
            { label: 'Apply anyway', onClick: () => void importSession(file, offer || opts.reapply ? { skipScanConfirm: true } : { ...opts, skipScanConfirm: true }, deps) },
          );
          return false;
        }
      }
      // Roadmap P1 #5 — validate the session's spatial FRAME here, in the SAME
      // preflight as the scan-identity match and BEFORE any state is attached. A
      // session whose extents match the scan (so `matchSessionToScan` returned
      // strong/partial, not conflict) can still declare a divergent up-axis, unit
      // or CRS — a Z-up survey re-exported Y-up keeps identical extents. Rebasing
      // geometry is TRANSLATION only, never rotation or rescale, so attaching a
      // session under the wrong frame lands every measurement silently wrong.
      // Detect the conflict against the FILE's own declaration and refuse the
      // whole restore, exactly as the identity `conflict` verdict does above,
      // rather than mutating the scene and disclosing after the fact. (The
      // "Apply anyway" path overrides identity CONFIDENCE only; a spatial-frame
      // conflict is a harder, different failure and is never waved through.)
      const declaredSpatial = on?.declared ?? {};
      // The session states the axis of its active layer. The scan its summary
      // names beside layers is a LAS or LAZ streamed from disk, so Z-up.
      const claimed = detectSessionSpatialConflict(
        sessionSpatialClaimsOf(streamedSummary ? { ...session, upAxis: 'z' } : session),
        declaredSpatial,
      );
      // The coordinate system is that of the summary's scan. While that scan is not open it is not applied, so it conflicts with nothing.
      const summaryClosed = frameVerified && match?.verdict !== 'strong' && !opts.skipScanConfirm && (summaryRecord
        ? summaryLayer?.kind === 'missing' && !openRecords.some((l) => l.layerId === summaryRecord.layerId)
        : streamedBesideLayers(session) && !viewer.streamingCloud);
      const spatial = summaryClosed ? { ...claimed, conflicts: claimed.conflicts.filter((c) => c.field === 'axis') } : claimed;
      // A persisted EXPLICIT user CRS override on a STRONGLY matched same scan is
      // the one case where a source-vs-session CRS (and its horizontal unit)
      // difference is EXPECTED, not corruption: the picker exists precisely so a
      // user can correct a file's declared CRS, and exportSession stores that
      // choice to round-trip it without re-prompting. Recognise it narrowly —
      // strong identity, an explicit user-override the user confirmed, and a
      // structurally usable override (local, or projected/geographic with a
      // finite EPSG) — and let a crs/unit conflict through. An UP-AXIS conflict is
      // a different, harder failure (a CRS picker never rotates geometry) and is
      // NEVER waved through. A KIND conflict (the user's projected or
      // geographic CRS over a file that declares another kind) is not a
      // refusal of the session: its CRS is not applied, the work is, and the
      // notice offers the session's CRS. Every other case keeps the existing
      // hard refusal.
      const persistedOverride =
        match?.verdict === 'strong' &&
        !!session.crs &&
        session.crs.userConfirmed === true &&
        session.crs.source === 'user-override' &&
        (session.crs.kind === 'local' ||
          ((session.crs.kind === 'projected' || session.crs.kind === 'geographic') &&
            Number.isFinite(session.crs.epsg)));
      kindConflict = spatial.conflicts.some((c) => c.field === 'kind');
      if (spatial.conflicts.some((c) => c.field !== 'kind')) {
        const axisConflict = spatial.conflicts.some((c) => c.field === 'axis');
        if (!(persistedOverride && !axisConflict)) {
          if (quiet) return keepForItsScan();
          const why = spatial.conflicts.map((c) => c.reason).join('; ');
          deps.showToast(
            `This session's spatial metadata conflicts with this scan (${why}), so it was not applied. ` +
              `The scan's own frame is kept; load the session on its own scan to restore it.${keepEdits()}`,
          );
          return false;
        }
      }
    }
    // A file with no project frame describes one scan, the one the summary
    // check just matched to an open one; the one id it names is that
    // layer's. Then every saved id is rewritten to the open layer it maps to,
    // and work naming a layer that is not open (or is open more than once) is
    // held back, unplaced, to be written into the next save.
    const scanVerified = scanMatch?.verdict === 'strong' || (scanMatch?.verdict === 'partial' && !!opts.skipScanConfirm);
    const mapping = frameMapping
      ?? (live && !session.projectFrame && scanVerified && anchorId
        ? ownershipModule.mapSingleScanSession(session, anchorId)
        : null);
    // The file was accepted for the work it holds on the open stream, and its
    // coordinate system, view and axes are those of another scan.
    // A sample of the open file is no other scan.
    const otherScan = onStream && !frameVerified && !scanVerified && !openRecords.some((l) => isSummaryScan(session, l));
    let work = haveCloud && viewer.clouds().length === 0 && scanVerified ? ownershipModule.withoutSingleScanMarks(session)
      : frameMapping && live ? ownershipModule.alignStreamRecords(session, frameMapping, live) : session;
    let held: { measurements: Measurement[]; annotations: Annotation[] } = { measurements: [], annotations: [] };
    let waiting = 0;
    let ambiguous = 0;
    const ambiguousIds = new Set<string>();
    if (!haveCloud && streamRecords.length > 0) {
      const part = ownershipModule.partitionHeldWork(session, new Map(streamRecords.map((l) => [l.layerId, 'missing' as const])));
      work = { ...session, measurements: part.measurements, annotations: part.annotations };
      held = part.held;
      waiting = part.missing;
    }
    // The scan the summary names, as it is drawn here: the open stream, or the layer it maps to.
    const streamAt = openStreamRecord?.sourceOrigin ?? deps.exportOrigin();
    const drawnId = summaryLayer?.kind === 'resolved' ? summaryLayer.liveId : scanVerified ? anchorId : null;
    const drawnAt = drawnId ? deps.layerOrigin?.(drawnId) : null;
    const drawn: DrawnScan | null = !haveCloud ? null
      : viewer.streamingCloud && ((scanVerified && !on?.cloud) || (openStreamRecord && isSummaryScan(session, openStreamRecord))) ? { scene: streamAt, file: streamAt }
      : drawnAt ? { scene: drawnAt, file: live?.find((l) => l.layerId === drawnId)?.sourceOrigin ?? drawnAt } : null;
    // The scan of each view: the one it names, else the one the summary is of.
    // A file that records neither says nothing of where its streamed scan is.
    const frameLayers = session.projectFrame?.layers ?? [];
    const recordById = new Map(frameLayers.map((l) => [l.layerId, l]));
    const isHere = (l: SessionLayerRecord): boolean => mapping?.byId.get(l.layerId)?.kind === 'resolved';
    // An older file names the scan of no view. Layers of one frame share its numbers, so an open one takes the views of a closed one.
    const unnamed = summaryRecord
      ? (isHere(summaryRecord) || streamedSummary ? undefined : frameLayers.find((l) => isHere(l) && !isPreviewRecord(l.layerId) && between(recordBase(l), recordBase(summaryRecord)).every((c) => c === 0))) ?? summaryRecord
      : streamedSummary ? undefined : frameLayers.length === 1 ? frameLayers[0] : frameLayers.find(isHere) ?? frameLayers.find((l) => !isPreviewRecord(l.layerId));
    const layerScan = (id: string | null): SessionLayerRecord | null | undefined => (id ? deps.bookmarks.scanOf?.(id) : undefined);
    const streamScan = openStreamScan(viewer.streamingCloud) ?? undefined;
    // The layers of each display record, as the open layers they are.
    const displays = layerMatch?.sessionDisplays(session, {
      live: live ?? [], stream: streamScan ?? null, recordOf: layerScan,
      summaryScan: !scanVerified ? null : drawn?.scene === streamAt && viewer.streamingCloud ? streamScan : layerScan(drawnId),
    });
    let waitingViews: HeldView[] = [];
    const placedViews: HeldView[] = [];
    const listedViews: PlacedView[] = [];
    let viewsLost = 0;
    let boxesLost = 0;
    for (const { layerId, clipLayerId, ...stated } of session.views.map((v, index) => ({ ...v, importedFrom: v.importedFrom ?? [{ file, index }] }))) {
      const whole: SavedView = displays && stated.display ? { ...stated, display: displays(stated.display).display } : stated;
      // A clip box on another scan than the camera is read through the record of that scan.
      const box = clipLayerId && clipLayerId !== layerId ? recordById.get(clipLayerId) : undefined;
      const { clip, ...bare } = whole;
      const view: SavedView = box ? bare : whole;
      const boxMatch = box && mapping?.byId.get(box.layerId);
      const boxAt = boxMatch?.kind === 'resolved' ? deps.layerOrigin?.(boxMatch.liveId) : null;
      const boxScan = boxMatch?.kind === 'resolved' ? layerScan(boxMatch.liveId) : null;
      const onStreamToo = box && isPreviewRecord(box.layerId) && openStreamRecord && sameFile(box, openStreamRecord) ? openStreamRecord : null;
      const boxTo = boxAt ?? onStreamToo?.sourceOrigin;
      /** The view as the list holds it, its clip box on the scan that is on. */
      const list = (v: PlacedView): void => {
        if (!box || !clip) listedViews.push(v);
        else if (!haveCloud) listedViews.push({ ...v, clip, clipScans: [box] });
        else if (boxTo) listedViews.push({ ...v, clip: shiftClip(clip, between(recordBase(box), boxTo)), clipScans: [boxScan ?? onStreamToo].filter((s) => s != null) });
        else { boxesLost++; listedViews.push(v); }
      };
      const own = layerId ? recordById.get(layerId) : undefined;
      const r = own ?? unnamed;
      const from = own ? recordBase(own) : streamedSummary ? session.scanSummary?.streamOrigin ?? r?.sourceOrigin : r ? recordBase(r) : session.origin;
      const move = (to: readonly [number, number, number] | null | undefined): SavedView => (from && to ? shiftSavedView(view, between(from, to)) : view);
      const m = r && mapping?.byId.get(r.layerId);
      const at = m?.kind === 'resolved' ? deps.layerOrigin?.(m.liveId) : null;
      /** The view as it is held for a scan of that record, with its clip box recorded on the scan the box is on. */
      const heldFor = (l: SessionLayerRecord): HeldView => ({ layerId: l.layerId, view: { ...move(l.sourceOrigin), ...(box && clip ? { clip: shiftClip(clip, between(recordBase(box), box.sourceOrigin)), clipLayerId: box.layerId } : {}) } });
      if (haveCloud && box && !boxTo && r) {
        // A view waits until each scan it is on is open.
        waitingViews.push(heldFor(r));
      } else if (r && at && m?.kind === 'resolved') {
        list({ ...move(at), scan: layerScan(m.liveId) });
        placedViews.push({ layerId: r.layerId, view: move(r.sourceOrigin) });
      } else if (drawn && (!own || (own === summaryRecord && m?.kind !== 'ambiguous' && drawn.scene !== streamAt))) {
        list({ ...shiftSavedView(view, between(from ?? drawn.file, drawn.scene)), scan: drawn.scene === streamAt ? streamScan : layerScan(drawnId) });
        if (r) placedViews.push({ layerId: r.layerId, view: move(r.sourceOrigin) });
      } else if (r && (haveCloud || isPreviewRecord(r.layerId))) waitingViews.push(heldFor(r));
      else if (haveCloud && streamedSummary) viewsLost++;
      else {
        list(haveCloud ? { ...move(anchorAt()), scan: viewer.streamingCloud && !on?.cloud ? streamScan : layerScan(anchorId) } : { ...view, scan: r });
        // The view may be held for its scan already: it is not held beside its copy here.
        if (!haveCloud) placedViews.push(...(r ? [r] : (heldSessionWork()?.layers ?? []).filter((l) => isSummaryScan(session, l))).map(heldFor));
      }
    }
    // A view placed from one record of a file is not held for another record of it.
    placedViews.push(...placedViews.flatMap((p) => heldViewOnEach(p, frameLayers, heldSessionWork()?.layers ?? [], sameFile).slice(1)));
    const viewsWait = waitingViews.length > 0;
    // The coordinate system and the filters are the summary's scan's too.
    const summaryAway = haveCloud && !drawn && (streamedSummary || !!summaryRecord);
    // The up axis, the reference plane and the flight path are drawn and read over the active loaded scan, else over the streamed one.
    // They are restored only when the file recorded them for that scan.
    const setUpOn = activeLoadedRecords(session);
    const isActiveLayer = (r: SessionLayerRecord): boolean => { const m = mapping?.byId.get(r.layerId); return m?.kind === 'resolved' && m.liveId === deps.getActiveLayerId(); };
    const overActive = setUpOn
      ? viewer.clouds().length > 0 && (setUpOn.length > 0 ? setUpOn.some(isActiveLayer) : sameOrigin(session.origin, deps.exportOrigin()))
      : !summaryAway && !(on && !on.cloud && viewer.clouds().length > 0);
    // The camera and the clip box each belong to the scan recorded for them, else to the summary's.
    // When that scan is a closed layer, the summary's scan or an open layer in the same frame gives the same place.
    const placeOf = (id: string | undefined): ScenePlace | { readonly away: string } | null => {
      const r = haveCloud && id ? recordById.get(id) : undefined;
      if (!r) return null;
      const from = recordBase(r);
      const onLayer = (l: SessionLayerRecord): ScenePlace | null => { const m = mapping?.byId.get(l.layerId); return m?.kind === 'resolved' && deps.layerOrigin?.(m.liveId) ? { liveId: m.liveId, from } : null; };
      const own = onLayer(r);
      if (own) return own;
      if (openStreamRecord && sameFile(r, openStreamRecord)) return { liveId: null, from };
      const shared = summaryRecord && !summaryAway && !streamedSummary && between(from, recordBase(summaryRecord)).every((c) => c === 0);
      if (shared) return null;
      const near = isPreviewRecord(r.layerId) ? undefined : frameLayers.find((l) => !isPreviewRecord(l.layerId) && sameOrigin(recordBase(l), from) && onLayer(l));
      return (near && onLayer(near)) ?? { away: r.sourceName };
    };
    const cameraPlace = session.camera ? placeOf(session.cameraLayerId) : null;
    const clipPlace = session.clip ? placeOf(session.clipLayerId) : null;
    // An older file does not say which work beside a streamed scan is on it.
    const older = haveCloud && streamedSummary && !session.scanSummary?.streamOrigin
      ? olderStreamWork(work, frameLayers.filter((l) => !isPreviewRecord(l.layerId)), drawn?.scene === streamAt ? streamAt : null, (l) => {
        const m = l ? mapping?.byId.get(l.layerId) : null;
        const [at, from] = !l ? [anchorAt(), session.origin] : [m?.kind === 'resolved' ? deps.layerOrigin?.(m.liveId) : null, recordBase(l)];
        return !!at && between(at, from).every((c) => c === 0);
      })
      : null;
    if (older) work = older.work;
    if (mapping && live) {
      const liveIds = new Set(live.map((l) => l.layerId));
      work = ownershipModule.remapSessionLayerIds(work, mapping, liveIds);
      // The single scan's own id anchors its work in the session's one frame.
      if (!session.projectFrame && anchorId && [...mapping.byId.values()].some((m) => m.kind === 'resolved')) work = { ...work, layerId: anchorId };
      const unresolved = new Map<string, 'missing' | 'ambiguous'>();
      for (const [savedId, m] of mapping.byId) {
        if (m.kind !== 'resolved') unresolved.set(liveIds.has(savedId) ? `${savedId}~unmatched` : savedId, m.kind);
      }
      // Of a view on two scans, one may be open: its record names the open layer, as in the remapped frame.
      const heldId = (id: string): string => { const m = mapping.byId.get(id); return m?.kind === 'resolved' ? m.liveId : unresolved.has(`${id}~unmatched`) ? `${id}~unmatched` : id; };
      // The frame states a record of a streamed file at the origin of its open sample.
      const restated = new Map(work.projectFrame?.layers.map((l) => [l.layerId, l.sourceOrigin]));
      const toHeld = (id: string): [number, number, number] => { const o = recordById.get(id)!.sourceOrigin; return between(o, restated.get(heldId(id)) ?? o); };
      waitingViews = waitingViews.map(({ layerId, view }) => {
        const box = view.clipLayerId;
        return { layerId: heldId(layerId), view: { ...shiftSavedView(view, toHeld(layerId), toHeld(box ?? layerId)), ...(box ? { clipLayerId: heldId(box) } : {}) } };
      });
      const part = ownershipModule.partitionHeldWork(work, unresolved);
      work = { ...work, measurements: part.measurements, annotations: part.annotations };
      held = part.held;
      waiting = part.missing;
      ambiguous = part.ambiguous;
      for (const [id, kind] of unresolved) if (kind === 'ambiguous') ambiguousIds.add(id);
    }
    // Where every open layer is drawn from as the work is moved to it.
    const framesNow = (): string => JSON.stringify([anchorAt(), (deps.liveLayers?.() ?? []).map((l) => deps.layerOrigin?.(l.layerId) ?? null)]);
    const movedAgainst = haveCloud ? framesNow() : '';
    let geo: RebasedSessionGeometry = haveCloud
      ? rebaseSessionGeometry(work, anchorAt(), { layerOrigin: deps.layerOrigin, projectOrigin: deps.projectOrigin?.() ?? null, sceneShift: drawn ? sceneShiftOf(session, drawn) : null })
      : {
          measurements: work.measurements,
          annotations: work.annotations,
          views: work.views,
          camera: session.camera,
          clip: session.clip,
          delta: [0, 0, 0] as const,
          unrebased: [] as readonly string[],
          refused: [] as readonly string[],
        };
    /** The move of what is on `place` into the open scene, where its layer is drawn at this moment. */
    const moveTo = (place: ScenePlace): [number, number, number] => between(place.from, place.liveId === null ? streamAt : deps.layerOrigin!(place.liveId)!);
    const cameraIn = (): SavedView['camera'] | undefined => (cameraPlace && 'liveId' in cameraPlace ? shiftSavedView({ name: '', camera: session.camera! }, moveTo(cameraPlace)).camera
      : cameraPlace || summaryAway ? undefined : geo.camera);
    const clipIn = (): ClipBox | undefined => (clipPlace && 'liveId' in clipPlace ? shiftClip(session.clip!, moveTo(clipPlace)) : clipPlace || summaryAway ? undefined : geo.clip);
    geo = { ...geo, views: listedViews, camera: cameraIn(), clip: clipIn() };
    if (older) {
      if (openStreamRecord && viewer.clouds().length > 0) ownByStream(older.onStream, openStreamRecord.layerId);
      geo = { ...geo, annotations: [...geo.annotations, ...older.onStream] };
    }
    // Work recorded on a file that is not confirmed to be the open one is
    // applied only on the user's word, and keeps its original source.
    const unconfirmed = [...geo.measurements, ...geo.annotations].filter((x) => checkFor(x, sourceChecks) !== null);
    if (unconfirmed.length > 0 && deps.sourceIdentity) {
      const unmoved = new Set(geo.unrebased);
      const originOf = (x: Annotation | Measurement): readonly [number, number, number] => {
        const id = x.owner?.layerId;
        const own = !id ? null
          : unmoved.has(x.id) ? live?.find((l) => l.layerId === id)?.sourceOrigin
          : x.owner!.frame === 'project' ? deps.layerOrigin?.(id) : null;
        return own ?? anchorAt();
      };
      // A layer can have another up axis than the active layer of the session.
      const axisOf = (x: Annotation | Measurement): 'y' | 'z' => {
        const axis = live?.find((l) => l.layerId === x.owner?.layerId)?.upAxis;
        return openUpAxis(deps, x.owner?.layerId, axis === 'y' || axis === 'z' ? axis : session.upAxis);
      };
      const axes = new Set(unconfirmed.map(axisOf));
      const identity = deps.sourceIdentity;
      if (!opts.skipScanConfirm && questionOpenElsewhere()) {
        deps.showToast(QUESTION_OPEN);
        return false;
      }
      const ok = opts.skipScanConfirm || await ask(() => identity.confirm({ checks: sourceChecks, items: unconfirmed, originOf, upAxis: axes.size === 1 ? [...axes][0]! : session.upAxis }));
      if (ok === null || overtaken()) return false;
      if (!ok) {
        if (offer) return keepForItsScan();
        deps.showToast('Session not applied. The open file is not confirmed as its source, and the session file is unchanged.' + keepEdits());
        return false;
      }
      const { labelWork } = await loadSessionSourceGate();
      if (overtaken()) return false;
      geo = {
        ...geo,
        measurements: geo.measurements.flatMap((m) => labelWork([m], sourceChecks, originOf, axisOf(m))),
        annotations: geo.annotations.flatMap((a) => labelWork([a], sourceChecks, originOf, axisOf(a))),
      };
    }
    // The scan could have been swapped in under us since we matched (this import
    // routes ahead of the loading guard). Refuse to attach the session's state
    // to a scan it was never matched against. (mirrors the 1723/1808 guard.)
    //
    // The ownership migrator is a lazy import that yields, so it is loaded here,
    // before the one check that guards every mutation below. The check also
    // covers a scene that was empty when the import started: a scan opened
    // since then was never matched or rebased against, so the import starts
    // over and matches against it.
    // Lazy: the ownership migrator lives off the index chunk — session restore is
    // on-demand, so its cost belongs on the restore path, not the initial load.
    const { migrateSessionOwnership } = ownershipModule;
    if (overtaken()) return false;
    if (targetChanged()) {
      if (!haveCloud) return importSession(file, opts, deps);
      // The next scan to open is offered it again.
      if (offer) return keepForItsScan();
      deps.showToast('Session not applied: the active scan changed while it was importing.' + keepEdits());
      return false;
    }
    if (!(await mayReplaceEdited(false))) return false;
    // The file is parsed, matched and rebased by here, so a bad file has
    // changed nothing. If it would replace work already open, ask first; the
    // CRS override below is the first change.
    if (deps.confirmReplace && !opts.reapply) {
      if (questionOpenElsewhere()) {
        deps.showToast(QUESTION_OPEN);
        return false;
      }
      const confirmReplace = deps.confirmReplace;
      // Read when asked: an automatic restore may first wait for the user's imports.
      const outcome = await ask(() => confirmReplace({
        kind: 'import',
        name: file.name,
        // The work in the scene is that of a session waiting for its scan.
        ...(!haveCloud && pendingSessionWaits() ? { noSave: true } : {}),
        // The text in an open note card is in neither.
        identical: !viewer.annotate.hasUnsavedEdit && sameSessionWork(
          { measurements: viewer.measure.getMeasurements(), annotations: viewer.annotate.getAnnotations(), views: deps.currentViews?.() ?? [] },
          geo,
        ),
        held: heldWorkReplacedBy(session, heldInOtherState(session, parseSession)),
        // A save with a streamed scan alone leaves held work out, as one with no scan does.
        ...(viewer.clouds().length > 0 ? {} : { noScan: true }),
      }));
      if (outcome === null || overtaken()) return false;
      if (outcome === 'cancel') {
        deps.showToast('Session not imported. Your current work is unchanged.' + keepEdits());
        return false;
      }
      if (targetChanged()) {
        if (offer) return keepForItsScan();
        deps.showToast('Session not applied: the active scan changed while it was importing.' + keepEdits());
        return false;
      }
    }
    // The scene is this import's from here. A session the user imported
    // replaces any session still waiting; either kind overtakes an older
    // automatic restore still running.
    if (questionOpenElsewhere()) {
      deps.showToast(QUESTION_OPEN);
      return false;
    }
    // A coordinate system picked meanwhile can place a layer elsewhere in the scene.
    if (haveCloud && framesNow() !== movedAgainst) return importSession(file, { ...opts, again: true, sessionViews }, deps);
    placing = true;
    if (automatic) markSessionWorkPlaced(); else takePlace(false, () => replaceWaitingSessions(text));
    rememberSessionCredits(session.sourceCredits);
    restoreSessionCredits(session.sourceCredits, openLayersOf(viewer));
    // Commit the author's CRS override HERE — after every preflight and the
    // active-scan guard, but BEFORE any state that derives physical units is
    // hydrated — so measurements/reporting never render under source CRS A and
    // then flip to B. The frame was already validated (or waved through as an
    // explicit persisted override) in the preflight, so a divergent up-axis has
    // already refused. A projected/geographic override needs its EPSG; a local
    // override is epsg-less by definition (the old `epsg != null` gate dropped a
    // saved "Local coordinates" choice, so it never round-tripped — C4); an
    // unknown CRS still leaves the file's own. The override is restored through
    // CrsService.setOverride() by KIND + EPSG only: the service canonicalises the
    // resolved CRS, so a hand-edited session cannot install arbitrary serialized
    // WKT/unit as trusted state. `detected` is the ACTIVE scan's own declared CRS
    // — the streaming source's `crs()` when streaming, so compound/vertical
    // metadata reconstruction is not lost to `undefined`.
    // A CRS is restored only when the file records it as a choice the user
    // confirmed (`userConfirmed` with source `user-override`): a session is
    // untrusted input, and a CRS it merely names would otherwise rescale every
    // measurement made under it. A catalogue-asserted or file-derived CRS is not
    // the user's choice, so it is never restored as one; the scan's own record
    // resolves it again on open. The restored override applies for this app
    // session only (`persist: false`): it is written to the device's CRS store
    // only when the user keeps it, through the toast action below or the
    // Inspector. When it changes the scan's CRS or unit the user is told.
    const sessionCrs = session.crs;
    let crsApplied = false;
    if (
      sessionCrs && !otherScan && !summaryAway &&
      sessionCrs.userConfirmed === true &&
      sessionCrs.source === 'user-override' &&
      (sessionCrs.kind === 'local' ||
        ((sessionCrs.kind === 'projected' || sessionCrs.kind === 'geographic') &&
          sessionCrs.epsg != null))
    ) {
      const of = on?.cloud ?? viewer.streamingCloud ?? undefined;
      const several = viewer.clouds().length + (viewer.streamingCloud ? 1 : 0) > 1;
      const localUnit = sessionCrs.kind === 'local' ? sessionLocalUnit(sessionCrs) : undefined;
      const override = {
        override: { epsg: sessionCrs.epsg ?? null, kind: sessionCrs.kind, ...(localUnit ? { localUnit } : {}) },
        detected: on?.crs,
        source: 'user-override' as const,
        ...(several && of ? { target: of, ...(on?.cloud ? {} : { streamed: true }) } : {}),
      };
      const declared = on?.declared ?? {};
      // The action applies the session's CRS the way an Inspector pick does.
      const applySessionCrs = (): void => {
        const open = on?.cloud ? viewer.clouds().some((id) => viewer.getCloud(id) === on.cloud) : viewer.streamingCloud === targetStreamingCloud;
        if (!open || !(several || deps.getActiveScanId() === targetId)) return;
        deps.setCrsOverride({ ...override, persist: true });
        deps.refreshLayerFrames?.();
      };
      if (kindConflict) {
        // The action is offered only when the EPSG table gives the code the
        // session's kind: applied otherwise, it would store an unknown CRS for
        // the scan, which every later open would then show.
        const tableKind = epsgCrsKind(sessionCrs.epsg).kind;
        crsNotice = {
          text: ` ${kindConflictSentence(override.detected, sessionCrs, tableKind)}`,
          ...(tableKind === sessionCrs.kind ? { action: { label: 'Use session CRS', onClick: applySessionCrs } } : {}),
        };
      }
      // What the service actually applied, not what the file claims: the notice
      // names this, and nothing is claimed when nothing was applied (null).
      // The CRS in use before the restore, so the notice can say whether the
      // restore changed it.
      const inUse = on && !on.cloud ? deps.streamCrs ?? deps.currentCrs : !on || on.viewerId === targetId ? deps.currentCrs : undefined;
      const before = inUse ? inUse()
        : typeof override.detected?.isGeographic === 'boolean' ? resolvedFromCrsInfo(override.detected, 'las-vlr') : undefined;
      const appliedCrs = kindConflict ? null : deps.setCrsOverride({ ...override, persist: false });
      crsApplied = appliedCrs !== null;
      // A local choice matches the file only when the file declares neither a
      // code nor a linear unit: a declared unit with no EPSG is still a
      // coordinate system the session has replaced. A code matches only with
      // its kind: the same code applied as another kind (a file whose GeoKeys
      // contradict their code) is a changed CRS, and the user is told.
      const sameAsFile =
        sessionCrs.kind === 'local'
          ? declared.epsg === undefined && (localUnit
            ? declared.linearUnit === localUnit && declared.linearUnitToMetres === metresPerLinearUnit(localUnit)
            : declared.linearUnitToMetres === undefined
              && (declared.linearUnit === undefined || declared.linearUnit === 'unknown'))
          : declared.epsg === sessionCrs.epsg &&
            (declared.kind === undefined || declared.kind === (appliedCrs?.kind ?? sessionCrs.kind)) &&
            (declared.linearUnitToMetres === undefined || declared.linearUnitToMetres === sessionCrs.linearUnitToMetres);
      // Against the CRS in use before, when it is known: a restore that changes
      // the active CRS says so, and one that changes nothing stays quiet (a
      // GLB's specification metres and a session's local metres are the same).
      // The file's declaration decides only when that CRS is not known.
      const unchanged = before !== undefined && appliedCrs ? sameActiveCrs(before, appliedCrs) : sameAsFile;
      if (!unchanged && appliedCrs) {
        // Only for the scan it was applied to, which is named when a loaded and a streamed scan are open.
        const named = viewer.streamingCloud && viewer.clouds().length > 0 ? on?.facts.fileName : undefined;
        crsNotice = { text: ` ${appliedCrsSentence(appliedCrs, named)}`, action: { label: 'Keep', onClick: applySessionCrs } };
      }
      // A local unit the session names but could not restore is said, not dropped in silence.
      const droppedUnit = sessionCrs.kind === 'local' && !localUnit ? CRS_UNIT_WORDS[sessionCrs.linearUnit] : undefined;
      if (droppedUnit !== undefined) {
        const clause = ` This session's unit for local coordinates, ${droppedUnit}, was not restored because the factor saved with it ` +
          `(${Number(sessionCrs.linearUnitToMetres.toPrecision(6))} m per unit) does not match that unit, so metric figures stay withheld.`;
        crsNotice = crsNotice ? { ...crsNotice, text: `${crsNotice.text}${clause}` } : { text: clause };
      }
    }

    // Before the measurements load, so each is cut along the axis it was taken on.
    if (session.upChoices) deps.restoreUpChoices?.(session.upChoices);

    // Import-side ownership resolution (#22). Work restored from a session must
    // carry the identity of the layer it belongs to among whatever is open now,
    // not the saved file's layer id. `matchSessionToScan` above already refused
    // an import whose scan does not match the loaded one, so the active layer IS
    // the owner of every item the file left unowned; resolve it from source facts
    // (never the scan/viewer id) and stamp it. This only fills ownership the file
    // omitted — declared owners are left exactly as written — and it records
    // metadata about which frame the coordinates are already in, so it moves no
    // geometry. When the active layer carries no proven identity, the work is
    // left unattributed rather than given a guessed owner (fail closed).
    const ownership = migrateSessionOwnership(work, {
      loadedLayerId: anchorId ?? undefined,
    });
    const measureOwners = new Map<string, WorkOwnership>();
    for (const m of ownership.measurements) if (m.owner) measureOwners.set(m.id, m.owner);
    const annotationOwners = new Map<string, WorkOwnership>();
    // With several scans, the active one is no evidence of where a note with no
    // recorded owner was placed, so such a note stays unowned. A file of one
    // scan, matched to the active one, leaves no doubt.
    const severalScans = (viewer.clouds().length > 1 && (!!session.projectFrame || !scanVerified)) || (session.projectFrame?.layers.length ?? 0) > 1;
    const guessed = new Set(severalScans ? ownership.inferredAnnotationIds : []);
    for (const a of ownership.annotations) if (a.owner && !guessed.has(a.id)) annotationOwners.set(a.id, a.owner);
    // Owners that name an open layer are restated the way this scene
    // holds work on that layer, so the next save writes a file the next import
    // reads back in the same place. Only after the ids were mapped: an owner
    // that was never matched is left exactly as the file wrote it.
    let ownedMeasurements: Measurement[] = geo.measurements.map((m) =>
      m.owner || !measureOwners.has(m.id) ? m : { ...m, owner: measureOwners.get(m.id) },
    );
    let ownedAnnotations: Annotation[] = geo.annotations.map((a) =>
      a.owner || !annotationOwners.has(a.id) ? a : { ...a, owner: annotationOwners.get(a.id) },
    );
    if (mapping && live && haveCloud) {
      const unrebased = new Set(geo.unrebased);
      const evidence = new Map(live.map((l) => [l.layerId, l]));
      const exportOrigin = anchorAt();
      const normalized = ownershipModule.normalizeRestoredOwners(
        ownedMeasurements,
        ownedAnnotations,
        (id, owner) => (unrebased.has(id) ? 'source' : owner.frame === 'project' ? 'layer' : 'export'),
        session.upAxis,
        {
          liveIds: new Set(evidence.keys()),
          hasProjectFrame: savesProjectFrame(viewer.clouds().length, live, deps.layerOrigin),
          layerOrigin: (id) => deps.layerOrigin?.(id) ?? null,
          exportOrigin: [exportOrigin[0], exportOrigin[1], exportOrigin[2]],
          sourceOrigin: (id) => evidence.get(id)?.sourceOrigin ?? null,
        },
      );
      ownedMeasurements = normalized.measurements;
      ownedAnnotations = normalized.annotations;
    }
    // The work of a file that describes the open stream alone is that stream's, beside static layers too.
    if (openStreamRecord && drawn?.scene === streamAt && viewer.clouds().length > 0 && !session.projectFrame && !streamedBesideLayers(session)) {
      const move = between(anchorAt(), streamAt);
      ownedMeasurements = ownedMeasurements.map((m) => shiftMeasurement(m, move, session.upAxis));
      ownedAnnotations = ownedAnnotations.map((a) => shiftAnnotation(a, move));
      ownByStream([...ownedMeasurements, ...ownedAnnotations], openStreamRecord.layerId);
    }
    const placedIds = new Set([...ownedMeasurements.map((m) => m.id), ...ownedAnnotations.map((a) => a.id)]);
    const placedSince = <T extends { id: string }>(list: () => readonly T[]): T[] => (clearedForReapply ? list().filter((x) => !placedIds.has(x.id)) : []);
    const drawnMeasurements = placedSince(() => viewer.measure.getMeasurements());
    const drawnAnnotations = placedSince(() => viewer.annotate.getAnnotations());
    const listed = [...ownedMeasurements, ...drawnMeasurements];
    const open = viewer.measure.openShape;
    viewer.measure.loadMeasurements(listed);
    // The shape being drawn goes on. It gets another id when it is a measurement of the file that Undo opened again.
    if (open) viewer.measure.loadMeasurements(listed, session.measurements.some((m) => m.id === open.id) ? { ...open, id: freshMeasurementId!() } : open);
    // Profiles and volumes cut along an up axis the reopened layer no longer
    // resolves to are re-cut along its frame, or withheld with the reason.
    const recut = viewer.measure.recutDerived?.() ?? { recut: 0, withheld: 0 };
    const axisNote = sessionUpAxisNote({ recorded: session.upFrame, formatAxis: session.upAxis, live: haveCloud && !otherScan && overActive && (setUpOn || !on?.cloud || on.viewerId === targetId) ? deps.activeUpFrame?.() ?? null : null, recut });
    if (waited) putSessionFiles(file);
    viewer.annotate.loadAnnotations([...ownedAnnotations, ...drawnAnnotations]);
    applied = true;
    forgetSessionEdits(file);
    // Work that names a scan not open here is kept, unplaced, with the frame
    // records it is read through, and written back by the next save. A file
    // with no project frame is one frame at its origin, so its held work gets
    // records at that origin. Work it marks as project-frame cannot be placed
    // in any frame (the file does not say where that frame was) and is
    // reported as not restored.
    const heldFrame = work.projectFrame;
    let frameless = 0;
    let framelessHeld = 0;
    if (!heldFrame) {
      const placeable = <T extends { owner?: WorkOwnership }>(x: T): boolean => x.owner?.frame !== 'project';
      const kept = { measurements: held.measurements.filter(placeable), annotations: held.annotations.filter(placeable) };
      framelessHeld = kept.measurements.length + kept.annotations.length;
      frameless = held.measurements.length + held.annotations.length - framelessHeld;
      held = kept;
    }
    const heldBefore = heldSessionWork();
    // The bytes of files attached to held notes stay when another scan clears the scene.
    viewer.annotate.heldAttachments ??= () => (heldSessionWork()?.annotations ?? []).flatMap((a) => a.attachments ?? []);
    // A held view that this import places in the list is still found by the files it was read from.
    for (const h of heldBefore?.views ?? []) {
      const [own] = placedViews.find((p) => coversHeldView(p, h))?.view.importedFrom ?? [];
      const at = own ? listedViews.findIndex((v) => v.importedFrom?.some((o) => o.file === own.file && o.index === own.index)) : -1;
      if (at < 0 || !h.view.importedFrom) continue;
      const known = listedViews[at]!.importedFrom!;
      listedViews[at] = { ...listedViews[at]!, importedFrom: [...known, ...h.view.importedFrom.filter((o) => !known.some((k) => k.file === o.file && k.index === o.index))] };
    }
    if (held.measurements.length + held.annotations.length > 0 || viewsWait) {
      const named = heldLayerIds(held);
      for (const v of waitingViews) for (const id of heldViewLayers(v)) named.add(id);
      holdImportedSessionWork({
        upAxis: session.upAxis,
        projectOrigin: heldFrame ? heldFrame.projectOrigin : [session.origin[0], session.origin[1], session.origin[2]],
        layers: heldFrame ? heldFrame.layers.filter((l) => named.has(l.layerId)) : ownershipModule.framelessHeldRecords(work, named),
        // Held work moves between frame records before it is placed; its
        // stored heights move only along the axis they were cut along.
        measurements: heldCutAxes(held.measurements, session.upFrame, session.layerId ?? null),
        annotations: held.annotations,
        ...(viewsWait ? { views: waitingViews } : {}),
      }, placedIds, placedViews);
    } else {
      holdImportedSessionWork(null, placedIds, placedViews);
    }
    const replaced = replacedHeldWork(heldBefore, heldSessionWork(), placedIds, placedViews);
    placeOnStream = openRecords.length > 0 || (!!openStreamRecord && !!heldSessionWork()?.layers.some((l) => isPreviewRecord(l.layerId) && sameFile(l, openStreamRecord)));
    // With no scan open the work waits, in the session's own frame, for its
    // scan; the next fresh open applies this file again onto that scan.
    // A file that holds work on a streamed large file alone is all held already.
    const allHeld = streamRecords.length > 0 && session.projectFrame!.layers.length === streamRecords.length && work.measurements.length + work.annotations.length + listedViews.length === 0;
    // The clip box, reference plane and flight path of a file that is applied again wait for that: the scan that opens may be another.
    const appliedAgain = !haveCloud && !allHeld;
    let restoredViews: readonly StoredView[] = [];
    const copies = unsavedCopiesOf(session);
    const otherViews = (): StoredView[] => (deps.currentViews?.() ?? []).filter((v) => !restoredViews.includes(v));
    let waitingWork: ReturnType<typeof followWaitingWork> | undefined;
    markPendingSessionRestore(haveCloud || allHeld ? null : file, {
      text,
      work: {
        counts: () => waitingWork!.counts(),
        placed: (since) => waitingWork!.placed(since),
        files: () => waitingWork!.files(viewer.annotate.attachments),
        edits: () => {
          // A card left open is saved first, as when a preview ends.
          viewer.annotate.settleCard?.(() => true);
          return waitingWork!.edits();
        },
      },
      ...(copies.length > 0 ? { copy: {
        isParent: (name, fingerprint) => copies.some((c) => isCopyParent(c, name, fingerprint)), note: unsavedCopyNotes(session), retry: (f, o) => importSession(f, o, deps),
      } } : {}),
      takeOut: () => {
        for (const m of viewer.measure.getMeasurements().filter((x) => placedIds.has(x.id))) viewer.measure.removeMeasurement(m.id);
        const notes = viewer.annotate.getAnnotations().filter((x) => placedIds.has(x.id));
        for (const a of notes) viewer.annotate.remove(a.id);
        // The removed annotations were in the session's frame: no undo brings them back.
        if (notes.length > 0) viewer.annotate.resetHistory();
        deps.bookmarks.restore(otherViews());
        deps.setInspectorViews(deps.bookmarks.names());
        const putClipBack = deps.keepClip?.();
        deps.retireSceneState?.();
        putClipBack?.();
        deps.refreshMeasurePanel();
        deps.refreshAnnotationPanel();
      },
    });
    // v7 — a view may carry a display bundle beyond its camera; hydrate it
    // into the in-memory shape so restoring by name reapplies the lot. A
    // v6 file's views have no bundle fields, so `buildViewState` returns
    // undefined and they stay exactly the camera-only bookmarks they were.
    // Views of a file accepted for its streamed work alone go beside the open ones.
    if (otherScan) {
      if (geo.views.length > 0) deps.bookmarks.restore(withSavedViews(deps.currentViews?.() ?? [], listedViews));
    } else {
      const ofSession = listedViews.map(listedView);
      // A view saved while the source was checked is kept after them.
      const mine = clearedForReapply ? (deps.currentViews?.() ?? []).filter((v) => !sessionViews.has(v)) : [];
      deps.bookmarks.restore([...ofSession, ...withFreeNames(mine, ofSession)]);
    }
    restoredViews = [...deps.currentViews?.() ?? []];
    if (!haveCloud && !allHeld) waitingWork = followWaitingWork(file, session, placedIds, () => ({ measurements: viewer.measure.getMeasurements(), annotations: viewer.annotate.getAnnotations(), views: deps.currentViews?.() ?? [] }));
    deps.setInspectorViews(deps.bookmarks.names());
    // Groups are additive within v8: a file written before the field existed
    // carries none, and the panel is left exactly as the user arranged it.
    // Members are read through the id mapping, or matched on the source each
    // group records, so they name the open layers; a member that is not open
    // (or is open twice) keeps its saved id and record for the next save.
    const groups = session.layerGroups && live
      ? ownershipModule.resolveLayerGroups(session.layerGroups, mapping, live, session.projectFrame?.layers)
      : null;
    if (groups) deps.restoreLayerGroups(groups.groups);
    else if (work.layerGroups) deps.restoreLayerGroups(work.layerGroups);
    // A view setting, additive within v8: absent leaves the plane as it is.
    if (session.referencePlane && !otherScan && overActive && !appliedAgain) deps.restoreReferencePlane?.(session.referencePlane);
    // The flight path shown at export time, additive within v8: absent leaves
    // the view with no path, except on an automatic restore, where a path held
    // now was opened after the user's import. Drawn against the active scan
    // once the lazily-loaded flight path module resolves.
    const flightPath = appliedAgain ? undefined : session.flightPath;
    const flightPathDrawn = (flightPath || (!automatic && !opts.keepFlightPath)) && !otherScan && overActive
      ? Promise.resolve(deps.restoreFlightPath?.(flightPath ?? null)).catch(() => `The flight path “${session.flightPath?.name}” was not restored: part of the viewer could not be loaded.`)
      : null;
    // The job's fields, additive within v8. The session's own job, or none: a
    // sheet must not carry the client of the work that was open before.
    setJobDetails(session.job ?? {});
    // The sheet style shown when the file was saved, for this page only. A file without one leaves the style as it is.
    if (session.sheetStyle) restoreSheetStyle(session.sheetStyle);
    // Overlays are rebuilt by re-running their analysis; the saved shown or
    // hidden state is applied when each one is next generated. A file
    // without the field clears any earlier preference.
    overlayRegistry.restore(session.overlayVisibility);
    deps.refreshMeasurePanel();
    deps.refreshAnnotationPanel();
    // The scan the work of a saved layer went on: its class changes go there too.
    const workPlacedOn = (savedId: string | undefined): string | null => {
      if (!frameMapping) return on?.viewerId ?? null;
      const m = savedId === undefined ? undefined : frameMapping.byId.get(savedId);
      return m?.kind === 'resolved' ? viewer.clouds().find((v) => deps.layerStableId?.(v) === m.liveId) ?? null : null;
    };
    // A loaded scan's class changes, onto the scan they match and no other
    // (`session/classChanges.ts`). Before the view state, so the saved class
    // filter finds the restored classes. With no scan open they wait with the
    // rest of the session for the reapply.
    // Changes for a scan that is not open are held, like the rest of the work
    // on it: offered to each scan that opens and written back by the next save.
    // Without a file hash, an entry fits only the scan the summary names, and only when that name is unique in the file.
    // A scan saved alone has a layer id and no frame.
    const uniqueSummary = session.projectFrame?.layers.filter((l) => isSummaryScan(session, l)).length === 1;
    const classes = haveCloud
      ? restoreClassChangesDetailed(viewer, session.classChanges, { activeId: on ? on.viewerId : viewer.streamingCloud ? null : targetId, confirmed: scanVerified,
        confirmedEntry: (entry) => entry.fileName === session.scanSummary?.fileName && (session.projectFrame
          ? uniqueSummary && !!summaryRecord && (entry.layerId === summaryRecord.layerId || (!entry.layerId && session.projectFrame.layers.length === 1))
          : session.classChanges!.layers.filter((e) => e.fileName === entry.fileName).length === 1),
        frame: classFrameKey(deps.currentCrs?.() ?? null), classifierFrame: deps.classifierFrame?.() ?? null, stableIdFor: deps.layerStableId, placedOn: workPlacedOn })
      : { note: '', unopened: [] };
    holdSessionClassChanges(classes.unopened);
    const classNote = classes.note;

    // The unit system on screen when the file was saved, so its figures read as they did.
    if (session.unitSystem !== viewer.measure.unitSystem) viewer.measure.setUnitSystem?.(session.unitSystem);

    // Apply the optional GLOBAL state when present — through the SAME
    // applyViewState path a named view restore uses (the extraction that
    // replaced the old inline field-by-field block here). Each field is
    // independently guarded so a partial file (e.g. a camera but no render
    // settings) restores what's there without assuming the rest, and the
    // camera is applied LAST so nothing re-frames after it. A v1 / v2 file
    // has none of these — fall through to the existing behaviour.
    // The coordinate system can place the layers elsewhere in the scene. The
    // work in the scene moves with them; the camera and the clip box of the
    // file are moved here, before they are shown.
    let shapeNote = '';
    if (crsApplied && deps.refreshLayerFrames) {
      const from = drawnId ? deps.layerOrigin?.(drawnId) : null;
      const drawing = viewer.measure.drafting;
      deps.refreshLayerFrames();
      // Said here again: the final toast takes the place of the one that says it.
      if (drawing && !viewer.measure.drafting) shapeNote = ` ${clearedShape('scans that moved apart')}`;
      const to = drawnId ? deps.layerOrigin?.(drawnId) : null;
      if (from && to && !(viewer.streamingCloud && drawn?.scene === streamAt)) {
        const d = between(from, to);
        geo = { ...geo, camera: geo.camera && shiftSavedView({ name: '', camera: geo.camera }, d).camera, clip: geo.clip && shiftClip(geo.clip, d) };
      }
      geo = { ...geo, camera: cameraIn(), clip: clipIn() };
    }
    // A layer that is not open is named in the notice and left out here. What
    // was clear on the scan of the summary says nothing of another scan.
    const shown = session.display && displays ? displays(session.display) : null;
    const display = shown ? { ...shown.display, layers: shown.display.layers?.filter((l) => !shown.missing.includes(l.source)) } : session.display;
    let colourNote = '';
    if (shown && shown.missing.length > 0 && !otherScan) {
      const closed = layerMatch!.closedSources(session.display!.layers!.map((l) => l.source), { live: live ?? [], stream: streamScan ?? null });
      const [waits, unclear] = [true, false].map((is) => shown.missing.filter((s) => closed.includes(s) === is).map((s) => s.sourceName));
      colourNote = (waits!.length > 0 ? ` ${layerMatch!.waitingColourNote(waits!)}` : '') + (unclear!.length > 0 ? ` ${layerMatch!.unmatchedColourNote(unclear!)}` : '');
    }
    const summaryLayerId = viewer.streamingCloud && drawn?.scene === streamAt ? null : drawnId;
    if (!otherScan) deps.applyViewState({
      render: session.render,
      colorMode: session.colorMode,
      ...(summaryAway ? {} : { classFilter: session.classFilter, pointFilters: session.pointFilters }),
      clip: haveCloud ? geo.clip : undefined,
      camera: geo.camera,
      display: display && summaryAway ? { ...display, cleared: [] } : display,
    }, cameraPlace && 'liveId' in cameraPlace ? cameraPlace.liveId : summaryLayerId, clipPlace && 'liveId' in clipPlace ? clipPlace.liveId : summaryLayerId);
    // The rest of a session that waits for its scan is applied again, colours and all.
    if (!otherScan) holdSessionColours((haveCloud || allHeld) && session.display?.layers ? session.display.layers.filter((l) => !shown || shown.missing.includes(l.source)) : []);

    // The clip box of a layer that is not open is written back by the next save. One that left the scene with its scan stays held when the session has none.
    // With no scan open, the box of a file that is not applied again is put in the scene when its scan opens.
    const clipRecord = session.clipLayerId ? recordById.get(session.clipLayerId) : undefined;
    const clipOn = !session.clip || appliedAgain ? undefined
      : clipPlace && 'away' in clipPlace ? clipRecord : !haveCloud ? clipRecord ?? summaryRecord : !clipPlace && summaryAway ? summaryRecord : undefined;
    const clipFrom = clipOn && clipOn !== clipRecord && streamedSummary ? session.scanSummary?.streamOrigin : undefined;
    if (!otherScan && (clipOn || !heldSessionClip()?.fromScene)) holdSessionClip(clipOn ? { clip: clipFrom ? shiftClip(session.clip!, between(clipFrom, recordBase(clipOn))) : session.clip!, on: live?.some((l) => l.layerId === clipOn.layerId) ? { ...clipOn, layerId: `${clipOn.layerId}~unmatched` } : clipOn, ...(haveCloud ? {} : { onOpen: true }) } : null);

    // Honest disclosure: the session carries the saved analysis, not the scan
    // itself (a point cloud can't travel in the file). If its scan isn't
    // loaded, the restored measurements/annotations have nothing to sit on —
    // say so and point the user at the file to drop, rather than restoring onto
    // an empty scene silently.
    const restored =
      geo.measurements.length + geo.annotations.length + geo.views.length;
    // Counted apart: held work of a streamed large file is placed when it opens, with no second import.
    const streamNow = openRecords.length > 0 ? openRecords : streamRecords.filter((l) => !ambiguousIds.has(l.layerId));
    const onRecord = (x: { owner?: WorkOwnership }): boolean => streamNow.some((l) => l.layerId === x.owner?.layerId);
    const viewOnStream = (v: HeldView): boolean => heldViewLayers(v).every((id) => streamNow.some((l) => l.layerId === id));
    const viewsOnStream = waitingViews.filter(viewOnStream).length;
    const streamed = { m: held.measurements.filter(onRecord).length, a: held.annotations.filter(onRecord).length, v: viewsOnStream };
    const heldOn = new Set([...heldLayerIds(held), ...waitingViews.flatMap(heldViewLayers)]);
    const streamWaits = streamed.m + streamed.a + streamed.v;
    const twice = (id: string | undefined): boolean => id !== undefined && ambiguousIds.has(id);
    const streamedTwice = [...held.measurements, ...held.annotations].filter((x) => onRecord(x) && twice(x.owner?.layerId)).length;
    const viewsTwice = waitingViews.filter((v) => heldViewLayers(v).some(twice) && !viewOnStream(v)).length;
    ambiguous += viewsTwice - streamedTwice;
    waiting += waitingViews.length - viewsOnStream - viewsTwice - (streamed.m + streamed.a - streamedTwice);
    // An open file of the same name did not match, so opening "it" again places nothing.
    const openNames = new Set([...(live ?? []).map((l) => factsOfFingerprintKey(l.fingerprint)?.fileName), openStreamRecord?.sourceName]);
    const unopened = new Map(frameLayers.filter((l) => mapping?.byId.get(l.layerId)?.kind === 'missing').map((l) => [live?.some((x) => x.layerId === l.layerId) ? `${l.layerId}~unmatched` : l.layerId, l.sourceName]));
    const differs = (ids: readonly (string | undefined)[]): string | undefined => ids.map((id) => unopened.get(id ?? '')).find((n) => n !== undefined && openNames.has(n));
    const mismatched = [...held.measurements.map((m) => ({ on: onRecord(m), ids: [m.owner?.layerId, ...(m.pickLayers ?? [])] })), ...held.annotations.map((a) => ({ on: onRecord(a), ids: [a.owner?.layerId] })), ...waitingViews.map((v) => ({ on: viewOnStream(v), ids: heldViewLayers(v) }))]
      .filter((x) => !(x.on && openRecords.length > 0) && !x.ids.some(twice)).flatMap((x) => { const name = differs(x.ids); return name ? [{ on: x.on, name }] : []; });
    waiting -= mismatched.filter((x) => !x.on).length;
    const asked = streamNow.filter((l) => openRecords.length > 0 || !openNames.has(l.sourceName));
    const onAsked = (x: { owner?: WorkOwnership }): boolean => asked.some((l) => l.layerId === x.owner?.layerId);
    const askedWork = [held.measurements.filter(onAsked).length, held.annotations.filter(onAsked).length, waitingViews.filter((v) => viewOnStream(v) && asked.some((l) => l.layerId === v.layerId)).length] as const;
    const streamWaiting = askedWork[0] + askedWork[1] + askedWork[2];
    const countedStream = countedWork(...askedWork);
    const streamFiles = [...new Set(asked.filter((l) => heldOn.has(l.layerId)).map((l) => `“${l.sourceName}”`))];
    const streamNames = streamFiles.join(' and ');
    const mismatchNote = mismatched.length > 0 ? ` ${plural(mismatched.length, 'item')} ${mismatched.length === 1 ? 'was' : 'were'} made on ${inWords([...new Set(mismatched.map((x) => `“${x.name}”`))])}, and the open file of that name does not match, so ${mismatched.length === 1 ? 'it was' : 'they were'} not placed.`
      + (haveCloud && viewer.clouds().length === 0 ? '' : ` Saving the session keeps ${mismatched.length === 1 ? 'it' : 'them'}.`) : '';
    const replacedNote = replacedSession(tookPlaceOf) + (replaced.count > 0 ? ` ${plural(replaced.count, 'item')} of an earlier session${replaced.names.length > 0 ? `, waiting for ${inWords(replaced.names.map((n) => `“${n}”`))},` : ''} ${replaced.count === 1 ? 'was' : 'were'} left out: this session replaced ${replaced.count === 1 ? 'it' : 'them'}.` : '');
    const waitingFor = unmatchedNames({ measurements: held.measurements.filter((x) => !onRecord(x)), annotations: held.annotations.filter((x) => !onRecord(x)) }, work.projectFrame, mapping, 'missing', waitingViews.filter((v) => !viewOnStream(v)).flatMap(heldViewLayers)).filter((n) => !openNames.has(n.slice(1, -1)));
    const wantFile = want;
    // The reference plane and the flight path that were left out, and which of them belong to the summary's scan, as its view does.
    const drawnParts = haveCloud && (otherScan || !overActive) ? [session.referencePlane && 'reference plane', session.flightPath && 'flight path'].filter((x): x is string => !!x) : [];
    const drawnWithSummary = !setUpOn && (summaryAway || (otherScan && wantFile)) ? drawnParts : [];
    const otherScanNote = otherScan && wantFile ? ` Its ${inWords(['view', 'coordinate system', ...drawnWithSummary])} are those of “${wantFile}”, so they were not applied.` : '';
    const summaryParts = summaryAway ? [
      session.camera && !cameraPlace && 'camera', session.clip && !clipPlace && 'clip box',
      session.crs?.userConfirmed === true && session.crs.source === 'user-override' && 'coordinate system',
      (session.classFilter?.length || session.pointFilters) && 'filters', ...drawnWithSummary,
    ].filter((x): x is string => !!x) : [];
    // A sample of the streamed file may be drawn from another origin, so an older file cannot be read through it.
    const again = openNames.has(session.scanSummary?.fileName)
      ? 'The open layer of that name does not show it. Open the full file, then import the session again.' : 'Open it, then import the session again.';
    const oneOf = summaryParts.length === 1 && summaryParts[0] !== 'filters';
    const notApplied = (parts: readonly string[], file: string, one = parts.length === 1): string =>
      (parts.length > 0 ? ` Its ${inWords(parts)} ${one ? 'is that' : 'are those'} of “${file}”, so ${one ? 'it was' : 'they were'} not applied.` : '');
    // The camera and the clip box by the scan each is on, when that scan is not open.
    const awayOn = new Map<string, string[]>();
    for (const [place, part] of [[cameraPlace, 'camera'], [clipPlace, 'clip box']] as const) if (place && 'away' in place) awayOn.set(place.away, [...awayOn.get(place.away) ?? [], part]);
    const setUpFile = setUpOn ? setUpOn[0]?.sourceName : session.scanSummary?.fileName;
    const drawnNote = drawnWithSummary.length > 0 || drawnParts.length === 0 ? '' : setUpFile !== undefined ? notApplied(drawnParts, setUpFile)
      : ` Its ${inWords(drawnParts)} ${drawnParts.length === 1 ? 'was' : 'were'} not applied: the session does not record the scan ${drawnParts.length === 1 ? 'it is' : 'they are'} on.`;
    const cameraNote = (otherScan ? '' : notApplied(summaryParts, session.scanSummary?.fileName ?? '', oneOf) + [...awayOn].map(([file, parts]) => notApplied(parts, file)).join('')) + drawnNote
      + (boxesLost > 0 ? ` The clip ${boxesLost === 1 ? 'box of 1 saved view was' : `boxes of ${boxesLost} saved views were`} not restored: ${boxesLost === 1 ? 'its scan is' : 'their scans are'} not open.` : '');
    const lost = viewsLost + (older?.closed ?? 0);
    const unsure = older ? older.unsure.measurements + older.unsure.annotations : 0;
    const viewsLostNote = (lost > 0 ? ` ${countedWork(0, older?.closed ?? 0, viewsLost)} ${lost === 1 ? 'was' : 'were'} not restored: the session does not record where “${session.scanSummary!.fileName}” is. ${again}` : '')
      + (unsure > 0 ? ` ${countedWork(older!.unsure.measurements, older!.unsure.annotations, 0)} ${unsure === 1 ? 'was' : 'were'} not restored: the session does not record whether ${unsure === 1 ? 'it was' : 'they were'} made on “${session.scanSummary!.fileName}” or on a layer beside it. Open the scans that were open when it was saved, in the same order, then import it again.` : '');
    // When the user reached here via "Apply anyway", record that the restore
    // proceeded on an unverified scan match rather than a confirmed one.
    const appliedNote = (opts.skipScanConfirm ? ' Applied despite an unverified scan match.' : '')
      + (unconfirmed.length > 0 ? ` ${plural(unconfirmed.length, 'item')} reapplied from a source that is not confirmed as the open file.` : '')
      + remoteBasisNote(sourceChecks);
    // Said when a restored measurement has other coordinates than the file
    // states, because its scan is drawn from another origin here.
    const inFile = new Map(session.measurements.map((m) => [m.id, m.points]));
    const rebased = haveCloud && ownedMeasurements.some((m) => m.points.some((p, i) => p.some((c, k) => c !== inFile.get(m.id)?.[i]?.[k])));
    const frameNote = rebased && !otherScan
      ? ' Its measurements were realigned to the loaded scan’s origin.'
      : '';
    // Work the file marks as placed in a project frame it does not record is
    // left out, because there is no way to tell where that frame was anchored.
    const refusedCount = geo.refused.length;
    const refusedNote = otherScanNote + cameraNote + colourNote + viewsLostNote + (refusedCount > 0
      ? ` ${refusedCount} item${refusedCount === 1 ? ' was' : 's were'} not restored: ` + (session.projectFrame
        ? 'the session’s project frame has no record of the scan they were placed on.'
        : 'the session does not record the multi-scan project frame they were placed in.')
      : '')
      + (frameless > 0
        ? ` ${frameless} item${frameless === 1 ? ' was' : 's were'} not restored: the session names several scans `
          + 'but records no project frame to tell them apart.'
        : '')
      + (framelessHeld > 0
        ? ` ${framelessHeld} item${framelessHeld === 1 ? ' names' : 's name'} several scans and the session records no project frame `
          + `to tell them apart, so ${framelessHeld === 1 ? 'it was' : 'they were'} not placed. Saving the session keeps `
          + (framelessHeld === 1 ? 'it.' : 'them.')
        : '')
      + mismatchNote + replacedNote
      + (streamWaiting > 0
        ? openRecords.length > 0
          ? ` ${countedStream} ${streamWaiting === 1 ? 'goes' : 'go'} on ${streamNames} once it is confirmed as the same file.`
          : ` ${countedStream} ${streamWaiting === 1 ? 'waits' : 'wait'} for ${streamNames}: open ${streamFiles.length > 1 ? 'each' : 'it'} to place ${streamWaiting === 1 ? 'it' : 'them'}.`
        : '')
      + (heldFrame && waiting > 0
        ? ` ${waiting} item${waiting === 1 ? ' is' : 's are'} waiting for ${waiting === 1 ? 'its scan' : 'their scans'}`
          + (waitingFor.length > 0 ? ` (${waitingFor.join(', ')})` : '')
          + `: open ${waitingFor.length > 1 ? 'each' : 'it'} to place ${waiting === 1 ? 'it' : 'them'}.`
          // A session of a streamed scan alone has no layer record to write held work beside.
          + (haveCloud && viewer.clouds().length === 0 ? '' : ` Saving the session keeps ${waiting === 1 ? 'it' : 'them'}.`)
          + (haveCloud ? unsavedCopyNotes(session, (c) => waitingFor.includes(`“${c.fileName}”`)) : '')
        : '')
      + (heldFrame && ambiguous > 0
        ? ` ${ambiguous} item${ambiguous === 1 ? ' names a scan' : 's name scans'} that more than one open scan matches, `
          + `so ${ambiguous === 1 ? 'it was' : 'they were'} not placed. Saving the session keeps `
          + (ambiguous === 1 ? 'it.' : 'them.')
        : '')
      + (groups ? unplacedGroupNote(groups.unplaced) : '');
    // Evidence Capsule: lead with the honesty roll-up when the shared session
    // carries graded measurements — the recipient sees the trust picture, not
    // just a count.
    const evidence = summarizeMeasurementTrust(geo.measurements.map((m) => m.trust));
    const lead = evidence.total > 0 ? `Evidence restored: ${evidence.line}.` : null;
    // Verify the embedded processing manifest and disclose one integrity line.
    // This never rejects the session (an absent, legacy, or tampered manifest
    // still restores every measurement) — it only appends to the disclosure.
    // Lazily loaded so the hash-chain verifier (canonicalize + sha256) stays
    // out of the eager boot shell — session import is already an async action.
    // The restore is already committed above: bookmarks, the view state and the
    // measurements are in place. This await is a lazy chunk import, and a chunk
    // that will not load (offline, evicted, blocked) rejects. Letting it reach
    // the outer catch reported "Could not import the session" over a session
    // that had in fact been restored, which is the one thing the comment above
    // says this step must never do. A disclosure that cannot be computed is
    // left off the line instead.
    let manifestSuffix = '';
    try {
      const { verifySessionManifest, sessionManifestNote } = await loadVerifySessionManifest();
      const manifestNote = sessionManifestNote(verifySessionManifest(session.processingManifest));
      if (manifestNote) manifestSuffix = ` ${manifestNote}`;
    } catch {
      // Nothing to report: the disclosure is an addition to the toast, and the
      // session it would have described is already restored.
    }
    const crsNote = crsNotice?.text ?? '';
    // Items the reader could not restore, one sentence each.
    const loadNote = (session.loadNotes ?? []).map((n) => ` ${n}`).join('');
    // The toast shows one message, so the line of the flight path goes in this one.
    // While the session waits for its scan nothing is drawn, and nothing is said.
    const flightPathLine = haveCloud ? await flightPathDrawn : null;
    const flightPathNote = flightPathLine ? ` ${flightPathLine}` : '';
    if (wantFile && !haveCloud) {
      // The text names the scan and says it can be opened, not only dropped:
      // a phone cannot drop a file. "Open scan" opens the same picker the
      // empty state does, so the chosen file takes the normal open path.
      const base = lead
        ? `${lead} Open or drop “${wantFile}” to view this evidence on its scan.`
        : `Session restored. Open or drop “${wantFile}” to view its scan.`;
      // Opening the scan is what the notice waits for, so it is the bright
      // button even when the coordinate system action stands before it.
      const pick: ToastAction | undefined = deps.openScanPicker ? { label: OPEN_SCAN, onClick: deps.openScanPicker, primary: true } : undefined;
      const actions = [crsNotice?.action, pick].filter((a): a is ToastAction => a !== undefined);
      deps.showToast(`${base}${unsavedCopyNotes(session)}${crsNote}${replacedNote}${loadNote}${manifestSuffix}`, actions.length > 0 ? actions : undefined);
    } else if (lead) {
      const text = `${lead}${crsNote}${frameNote}${axisNote}${refusedNote}${loadNote}${classNote}${flightPathNote}${appliedNote}${shapeNote}${manifestSuffix}`;
      if (crsNotice) deps.showToast(text, crsNotice.action); else deps.showToast(text);
    } else {
      const text =
        (restored === 0 && streamWaits > 0 ? 'Session read.' : `Session restored: ${restored} item${restored === 1 ? '' : 's'} (measurements, annotations, views).`) +
        `${crsNote}${frameNote}${axisNote}${refusedNote}${loadNote}${classNote}${flightPathNote}${appliedNote}${shapeNote}${manifestSuffix}`;
      if (crsNotice) deps.showToast(text, crsNotice.action); else deps.showToast(text);
    }
  } catch (err) {
    const why = err instanceof Error ? err.message : 'Could not import the session';
    const kept = applied || (overtaken() && !placing) ? '' : keepEdits();
    deps.setDropError(kept ? why.replace(/\.?$/, '.') + kept : why);
  } finally {
    endCheck?.();
    endUserImport?.();
  }
  // Its question waits for the user's imports to finish, so it is asked after this one has.
  if (applied && placeOnStream) await (await loadHeldWorkRestore()).restoreHeldWorkOntoStream(deps);
  if (applied) { deps.onRestored?.(); sessionApplied(file); }
  return applied;
}

/**
 * What an import takes out of the held work: the items an earlier import left
 * waiting that it neither placed (`placed`) nor holds again (`held`).
 */
function replacedHeldWork(before: HeldSessionWork | null, held: HeldSessionWork | null, placed: ReadonlySet<string>, placedViews: readonly HeldView[]): { readonly count: number; readonly names: readonly string[] } {
  const items = [...(before?.measurements ?? []), ...(before?.annotations ?? [])].filter((x) => !placed.has(x.id) && ![...(held?.measurements ?? []), ...(held?.annotations ?? [])].some((h) => h.id === x.id));
  const file = (id: string | undefined, of: HeldSessionWork | null): string => of?.layers.find((l) => l.layerId === id)?.sourceName ?? '';
  const kept = [...(held?.views ?? []).map((v) => ({ v, file: file(v.layerId, held) })), ...placedViews.map((v) => ({ v, file: null }))];
  // A view held again is read by the ids of its own file: the same scan file is the same record, for the camera and for the clip box.
  const asIn = (k: HeldView, v: HeldView): HeldView => {
    const [mine, theirs] = [k.view.clipLayerId, v.view.clipLayerId];
    const oneBox = mine !== undefined && theirs !== undefined && file(mine, held) !== '' && file(mine, held) === file(theirs, before);
    return { layerId: v.layerId, view: oneBox ? { ...k.view, clipLayerId: theirs } : k.view };
  };
  const views = (before?.views ?? []).filter((v) => !kept.some((k) => (k.file === null || k.file === file(v.layerId, before)) && coversHeldView(asIn(k.v, v), v)));
  const names = [...items.map((x) => file(x.owner?.layerId, before)), ...views.map((v) => file(v.layerId, before))].filter((n) => n !== '');
  return { count: items.length + views.length, names: [...new Set(names)] };
}

/** The open layer the camera or the clip box of a file is on, null for the open stream, and the origin it is local to in the file. */
interface ScenePlace {
  readonly liveId: string | null;
  readonly from: readonly [number, number, number];
}

/** The move from coordinates local to `from` to coordinates local to `to`. */
const between = (from: readonly [number, number, number], to: readonly [number, number, number]): [number, number, number] =>
  [from[0] - to[0], from[1] - to[1], from[2] - to[2]];

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Where held work is read from and written back to. The page's own held work
 * by default; a copy kept in the recovery journal is restored through its own.
 */
export interface HeldWorkSlot {
  get(): HeldSessionWork | null;
  /** The work still held after a restore; null when none is left. */
  set(work: HeldSessionWork | null): void;
}

/** The held work of this page (`pendingSessionRestore.ts`). */
export const PAGE_HELD_WORK: HeldWorkSlot = { get: heldSessionWork, set: holdSessionWork };

/** The ids of the measurements and annotations in the scene, or of those `of` keeps. */
export const idsInScene = (viewer: Pick<Viewer, 'measure' | 'annotate'>, of: (x: Measurement | Annotation) => boolean = () => true): ReadonlySet<string> =>
  new Set([...viewer.measure.getMeasurements(), ...viewer.annotate.getAnnotations()].filter(of).map((x) => x.id));

/**
 * `held` without what a session writes from the scene, and with `views` as its
 * views. An item in the scene on a scan that is not open is not written, so its
 * held copy stays. Returns `held` itself when nothing goes.
 */
export function stillHeld(deps: SessionIoDeps, held: HeldSessionWork, views: readonly HeldView[] = held.views ?? []): HeldSessionWork {
  const viewer = deps.getViewer();
  const open = new Set([...(deps.liveLayers?.() ?? []).map((l) => l.layerId), streamRecordOf(viewer.streamingCloud)?.layerId]);
  const here = idsInScene(viewer, (x) => ownerIdsOf(x).every((id) => open.has(id)));
  const rest = { measurements: held.measurements.filter((m) => !here.has(m.id)), annotations: held.annotations.filter((a) => !here.has(a.id)) };
  if (rest.measurements.length === held.measurements.length && rest.annotations.length === held.annotations.length && views.length === (held.views?.length ?? 0)) return held;
  const named = new Set([...heldLayerIds(rest), ...views.flatMap(heldViewLayers)]);
  return { ...held, layers: held.layers.filter((l) => named.has(l.layerId)), ...rest, views: views.length > 0 ? views : undefined };
}

/**
 * Put the views held for `records` back in the saved-view list, moved to the
 * open scans `scanOf` gives. Returns how many it added to the list, and the
 * views still held. A view the list already has is not added or counted.
 */
export function restoreHeldViews(deps: SessionIoDeps, held: HeldSessionWork, records: readonly SessionLayerRecord[], scanOf: (id: string) => OpenScan | null): { readonly count: number; readonly rest: readonly HeldView[] } {
  const all = held.views ?? [];
  const mine = deps.currentViews ? placeHeldViews(held, records, scanOf) : [];
  if (!deps.currentViews || mine.length === 0) return { count: 0, rest: all };
  const before = deps.currentViews();
  const after = withSavedViews(before, mine.map((m) => m.placed));
  deps.bookmarks.restore(after);
  deps.setInspectorViews(deps.bookmarks.names());
  // A placed view is in the list: added to it, or the same as a view already there. Only the added ones are counted.
  const taken = new Set(mine.map((m) => m.view));
  return { count: after.length - before.length, rest: all.filter((v) => !taken.has(v)) };
}

/** An open scan: the origin it is drawn from, and the record its saved views keep. */
export interface OpenScan {
  readonly origin: readonly [number, number, number];
  readonly scan: SessionLayerRecord | null | undefined;
}

/** The held views on one of `records`, as they go on the open scans. A view whose clip box is on another scan waits until that one is open too. */
export function placeHeldViews(held: HeldSessionWork, records: readonly SessionLayerRecord[], scanOf: (id: string) => OpenScan | null): Array<{ readonly view: HeldView; readonly placed: PlacedView }> {
  const recordOf = new Map(held.layers.map((l) => [l.layerId, l]));
  return (held.views ?? []).flatMap((view) => {
    const ids = heldViewLayers(view);
    if (!ids.some((id) => records.some((r) => r.layerId === id))) return [];
    const [on, clipOn] = ids.map((id) => { const r = recordOf.get(id); const at = r && scanOf(id); return at ? { at, move: between(r.sourceOrigin, at.origin) } : null; });
    if (!on || clipOn === null) return [];
    const { clipLayerId: _box, ...placed } = shiftSavedView(view.view, on.move, clipOn?.move);
    return [{ view, placed: { ...placed, scan: on.at.scan, ...(clipOn ? { clipScans: clipOn.at.scan ? [clipOn.at.scan] : [] } : {}) } }];
  });
}

/** The open scan a held record is of: the layer it maps to, else the open stream of the same file. */
export function openScanOf(deps: SessionIoDeps, held: HeldSessionWork, mapping: SessionLayerMapping | null, id: string): OpenScan | null {
  const m = mapping?.byId.get(id);
  const at = m?.kind === 'resolved' ? deps.layerOrigin?.(m.liveId) : null;
  if (at && m?.kind === 'resolved') return { origin: [at[0]!, at[1]!, at[2]!], scan: deps.bookmarks.scanOf?.(m.liveId) };
  const r = held.layers.find((l) => l.layerId === id);
  const stream = streamRecordOf(deps.getViewer().streamingCloud);
  return r && stream && isPreviewRecord(id) && sameFile(r, stream) ? { origin: stream.sourceOrigin, scan: stream } : null;
}

/** What a restore of held work says it placed. Work from a streamed large file or a removed layer (`fromScene`) did not come from a session. */
export function restoredSentence(from: readonly SessionLayerRecord[], n: { readonly measurements: number; readonly annotations: number; readonly views: number }, onto: string, fromScene: readonly string[] = []): string {
  const work = countedWork(n.measurements, n.annotations, n.views);
  if (from.every((r) => isPreviewRecord(r.layerId) || fromScene.includes(r.layerId))) return work ? `Put back ${work} on ${onto}.` : `The saved views kept for ${onto} are already in the list.`;
  return `Restored ${plural(n.measurements, 'measurement')} and ${plural(n.annotations, 'annotation')} from the session onto ${onto}.`
    + (n.views > 0 ? ` ${plural(n.views, 'saved view')} ${n.views === 1 ? 'was' : 'were'} restored too.` : '');
}

/**
 * Offer the class changes held for a scan that was not open to the scans open
 * now, after the scan `openedLayerId` opened. The match is the session
 * import's own: the file's SHA-256, the loaded point count, the load basis and
 * the loaded points. A held entry is applied, or refused with its reason, once
 * a scan with its SHA-256 is open, and leaves the held store either way; the
 * rest stay held. The opened file is hashed first, since the match needs its
 * digest. Says what it did in a toast, and nothing when no entry found its file.
 */
async function offerHeldClassChanges(deps: SessionIoDeps, openedLayerId: string | null): Promise<void> {
  const entries = heldSessionClassChanges();
  if (entries.length === 0) return;
  try {
    await deps.viewerReady;
    if (openedLayerId && deps.sourceIdentity) await deps.sourceIdentity.digest(openedLayerId);
    // An import or a reset may have replaced what is held meanwhile.
    if (heldSessionClassChanges() !== entries) return;
    const viewer = deps.getViewer();
    if (viewer.clouds().length === 0) return;
    const result = restoreClassChangesDetailed(viewer, { version: 1, layers: entries }, {
      activeId: null, confirmed: false, frame: classFrameKey(deps.currentCrs?.() ?? null), classifierFrame: deps.classifierFrame?.() ?? null, stableIdFor: deps.layerStableId, reoffer: true,
    });
    holdSessionClassChanges(result.unopened);
    // The edit itself reaches the legend, the filter and the colours as a live edit does.
    if (result.note) deps.showToast(result.note.trim());
  } catch {
    // The held changes stay held; a failed offer never blocks the open.
  }
}

/**
 * Put the colour mode an import held for a scan on that scan, once it opens:
 * the layer `openedLayerId`, or the open stream when null. The scan is matched
 * as the layers of the session were. A layer already drawn in another mode than
 * it opened in keeps it.
 */
export async function offerHeldColours(deps: SessionIoDeps, openedLayerId: string | null): Promise<void> {
  const held = heldSessionColours();
  if (held.length === 0 || !deps.restoreLayerColors) return;
  try {
    const [{ matchViewLayers }, own] = await Promise.all([loadViewLayerMatch(), loadSessionOwnership(), deps.viewerReady]);
    const sources = held.map((l) => l.source);
    const liveNow = deps.liveLayers?.() ?? [];
    const live = await withDigests(liveNow, own.layersNeedingDigest(sources, liveNow), deps);
    // Another scan took its colours, or a later restore changed what waits.
    if (heldSessionColours() !== held) return await offerHeldColours(deps, openedLayerId);
    const viewer = deps.getViewer();
    const stream = openStreamScan(viewer.streamingCloud);
    const opened = openedLayerId ?? stream?.layerId;
    const at = matchViewLayers(sources, live, stream).findIndex((id) => id !== null && id === opened);
    if (at < 0) return;
    const viewerId = openedLayerId ? viewer.clouds().find((v) => deps.layerStableId?.(v) === openedLayerId) : undefined;
    const untouched = openedLayerId
      ? viewerId !== undefined && inOpeningMode(viewer, viewerId)
      : viewer.activeColorMode() === viewer.streamingCloud?.defaultColorMode();
    const { source, colorMode } = held[at]!;
    if (untouched) deps.restoreLayerColors([{ source: openedLayerId ? { ...source, layerId: openedLayerId } : sourceOf(stream!), colorMode }]);
    // That restore drops what waits; the other layers still wait.
    holdSessionColours(held.filter((_, i) => i !== at));
  } catch {
    // The colours are a display setting: a failed offer leaves the scan as it opened.
  }
}

/**
 * Restore held session work onto a scan opened after the import.
 *
 * `openedLayerId` is the stable id of the layer that has just opened. The held
 * records are mapped onto the open layers under the import's own rule (exact
 * fingerprint, file origin, axis and EPSG), and an item is restored only when
 * every layer it names maps to an open layer and one of them is the opened
 * one. Restored items are rebased and restated exactly as the import places
 * them, and leave the held store with every item on an open scan that the
 * scene has already; the rest stay held, to be written back by the next save.
 * Returns how many items were restored.
 */
export async function restoreHeldSessionWork(deps: SessionIoDeps, openedLayerId: string | null, slot: HeldWorkSlot = PAGE_HELD_WORK): Promise<number> {
  // Class changes held for a scan ride with the held work, and are offered to
  // the scan that opened first: they do not depend on any item being held.
  if (slot === PAGE_HELD_WORK) {
    await offerHeldClassChanges(deps, openedLayerId);
    if (openedLayerId) await offerHeldColours(deps, openedLayerId);
  }
  const held = slot.get();
  if (!held || !openedLayerId || !deps.liveLayers) return 0;
  // An automatic restore: a session import that places its work meanwhile overtakes it.
  const since = sessionRestoreSince();
  const [{ rebaseSessionGeometry }, own] = await Promise.all([deps.loadSession(), loadSessionOwnership(), deps.viewerReady]);
  // Another import or a reset may have replaced the held work meanwhile.
  if (slot.get() !== held) return 0;
  const liveNow = layerFirst(deps.liveLayers(), openedLayerId);
  const live = await withDigests(liveNow, own.layersNeedingDigest(held.layers, liveNow), deps);
  if (slot.get() !== held || !live.some((l) => l.layerId === openedLayerId)) return 0;
  const frame = { projectOrigin: held.projectOrigin, layers: held.layers };
  const mapping = own.mapSessionLayers(frame, live);
  const targets = held.layers.filter((l) => {
    const m = mapping.byId.get(l.layerId);
    return m?.kind === 'resolved' && m.liveId === openedLayerId;
  });
  const target = targets[0];
  if (!target) return 0;
  const viewer = deps.getViewer();
  const liveIds = new Set(live.map((l) => l.layerId));
  const session: InspectionSession = {
    app: 'OpenLiDARViewer', kind: 'measurement-session', version: 8, upAxis: held.upAxis,
    origin: [held.projectOrigin[0], held.projectOrigin[1], held.projectOrigin[2]], unitSystem: viewer.measure.unitSystem,
    views: [], measurements: [...held.measurements], annotations: [...held.annotations], projectFrame: frame,
  };
  const work = own.remapSessionLayerIds(own.alignStreamRecords(session, mapping, live), mapping, liveIds);
  const unresolved = new Map<string, 'missing' | 'ambiguous'>();
  for (const [savedId, m] of mapping.byId) {
    if (m.kind !== 'resolved') unresolved.set(liveIds.has(savedId) ? `${savedId}~unmatched` : savedId, m.kind);
  }
  const part = own.partitionHeldWork(work, unresolved);
  // Only work on the scan that has just opened, and never over an item already in the scene.
  const takenIds = idsInScene(viewer);
  const onOpened = (x: { id: string; owner?: WorkOwnership; pickLayers?: readonly string[] }): boolean =>
    !takenIds.has(x.id) && (x.owner?.layerId === openedLayerId || (x.pickLayers ?? []).includes(openedLayerId));
  const framesNow = (): string => JSON.stringify([deps.exportOrigin(), (deps.liveLayers?.() ?? []).map((l) => deps.layerOrigin?.(l.layerId) ?? null)]);
  const movedAgainst = framesNow();
  const geo = rebaseSessionGeometry(
    { ...work, measurements: part.measurements.filter(onOpened), annotations: part.annotations.filter(onOpened) },
    deps.exportOrigin(),
    { layerOrigin: deps.layerOrigin, projectOrigin: deps.projectOrigin?.() ?? null },
  );
  const unrebased = new Set(geo.unrebased);
  const evidence = new Map(live.map((l) => [l.layerId, l]));
  const exportOrigin = deps.exportOrigin();
  let placed = own.normalizeRestoredOwners(
    geo.measurements,
    geo.annotations,
    (id, owner) => (unrebased.has(id) ? 'source' : owner.frame === 'project' ? 'layer' : 'export'),
    held.upAxis,
    {
      liveIds,
      hasProjectFrame: savesProjectFrame(viewer.clouds().length, live, deps.layerOrigin),
      layerOrigin: (id) => deps.layerOrigin?.(id) ?? null,
      exportOrigin: [exportOrigin[0], exportOrigin[1], exportOrigin[2]],
      sourceOrigin: (id) => evidence.get(id)?.sourceOrigin ?? null,
    },
  );
  const scanOf = (id: string): OpenScan | null => openScanOf(deps, held, mapping, id);
  const heldViews = placeHeldViews(held, targets, scanOf).length;
  const restored = placed.measurements.length + placed.annotations.length + heldViews;
  if (restored === 0) {
    slot.set(stillHeld(deps, held));
    return 0;
  }
  if (deps.sourceIdentity) {
    // Overtaken by an import, or the scan closed, while a file was read or a question was open: the work stays held.
    const movedOn = (): boolean => sessionRestoreOvertaken(since) || slot.get() !== held || !deps.liveLayers?.().some((l) => l.layerId === openedLayerId);
    const checks = await frameChecks(held.layers, mapping, deps.sourceIdentity);
    if (movedOn()) return 0;
    // A scan opened meanwhile can move the project origin the work was rebased onto.
    if (framesNow() !== movedAgainst) return await restoreHeldSessionWork(deps, openedLayerId, slot);
    const items = [...placed.measurements, ...placed.annotations].filter((x) => checkFor(x, checks) !== null);
    if (items.length > 0) {
      const originOf = (x: Annotation | Measurement): readonly [number, number, number] =>
        (x.owner?.layerId ? deps.layerOrigin?.(x.owner.layerId) : null) ?? [exportOrigin[0], exportOrigin[1], exportOrigin[2]];
      const axisOf = (x: Annotation | Measurement): 'y' | 'z' => openUpAxis(deps, x.owner?.layerId, held.upAxis);
      const axes = new Set(items.map(axisOf));
      const identity = deps.sourceIdentity;
      // Asked as an automatic restore's question, so a user import waits for it rather than asking over it.
      const ok = await askForSessionRestore(since, () => identity.confirm({ checks, items, originOf, upAxis: axes.size === 1 ? [...axes][0]! : held.upAxis }));
      if (!ok || movedOn()) return 0;
      const { labelWork } = await loadSessionSourceGate();
      // A coordinate system picked meanwhile can place a layer elsewhere in the scene.
      if (slot.get() !== held) return 0;
      if (framesNow() !== movedAgainst) return await restoreHeldSessionWork(deps, openedLayerId, slot);
      placed = {
        ...placed,
        measurements: placed.measurements.flatMap((m) => labelWork([m], checks, originOf, axisOf(m))),
        annotations: placed.annotations.flatMap((a) => labelWork([a], checks, originOf, axisOf(a))),
      };
    }
  }
  let recut = { recut: 0, withheld: 0 };
  // A shape being drawn and a note card open on another scan go on.
  if (placed.measurements.length > 0) {
    viewer.measure.loadKeepingDraft([...viewer.measure.getMeasurements(), ...placed.measurements]);
    recut = viewer.measure.recutDerived?.() ?? recut;
  }
  if (placed.annotations.length > 0) viewer.annotate.loadKeepingCard([...viewer.annotate.getAnnotations(), ...placed.annotations]);
  // The rest stay held exactly as they were, with the records they name.
  const views = restoreHeldViews(deps, held, targets, scanOf);
  const rest = stillHeld(deps, held, views.rest);
  slot.set(rest);
  deps.refreshMeasurePanel();
  deps.refreshAnnotationPanel();
  const left = rest.measurements.length + rest.annotations.length + views.rest.length;
  deps.showToast(
    restoredSentence(targets, { measurements: placed.measurements.length, annotations: placed.annotations.length, views: views.count }, `“${target.sourceName || 'the opened scan'}”`, held.fromScene)
      + (left > 0 ? ` ${plural(left, 'item')} ${left === 1 ? 'is' : 'are'} still waiting for another scan.` : '')
      + sessionUpAxisNote({ recorded: undefined, formatAxis: held.upAxis, live: null, recut }),
  );
  return restored;
}
