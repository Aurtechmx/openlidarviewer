// CRS resolution + per-scan refresh — extracted from main.ts.
//
// Resolves a `CrsInfo` (LAS/LAZ VLR, COPC, or EPT) plus an optional persisted
// user override into a single `ResolvedCrs`, pushes it to the central
// `CrsService` and the point inspector, and handles user override picks.
//
// The only mutable state this owns is `_currentCrsDatasetKey` (the per-scan
// override-store key currently in scope), so it is encapsulated here behind a
// factory. Stateful collaborators that change over the app's lifetime —
// `viewer` (lazy, null until its chunk resolves), the `viewerReady` flag, and
// the `activeId` selection — are read through getters so the coordinator always
// sees current values without a top-level `viewer.*` dereference in main.ts.
import { chooseMeshUp, restoreMeshUpChoices, settleMeshUp, type MeshUpAxis, type MeshUpChoice, type MeshUpSource } from '../model/meshUp';
import { upAxisControlOf, upAxisNotice, type UpAxisControl, type UpAxisNotice, type UpAxisSection } from './upAxisControl';
import { layerUpFrameOf } from './layerUpFrames';
import type { PointCloud } from '../model/PointCloud';
import type { Viewer } from '../render/Viewer';
import { datasetIdentity, resolveLayerCrs, type OverrideSuggestion } from '../geo/CrsService';
import { upVectorOf } from '../geo/frame/layerUpFrame';
import type { CrsInfo } from '../io/crs';
import type { UnreadRecord } from '../io/sourceSpectral';
import { type CrsSource } from '../geo/CoordinateTypes';
import type { CrsService } from '../geo/CrsService';
import {
  keyForDataset as crsKeyForDataset,
  LOCAL_UNIT_NAMES,
  type LocalLinearUnit,
} from '../geo/CrsOverrideStore';
import { increment as recordUsage } from '../diagnostics/usageCounters';
import { cloudFileOf, onSourceDigestSettled } from '../io/sourceFiles';
import { retrySourceDigest } from './sourceDigestPrefetch';
import type { StreamingSourceKind } from '../render/streaming/StreamingSource';
import { crsSourceForKind, streamCrsOf } from './exportCrsResolver';
export { besideStreamLine } from './streamBesideText';

export interface CrsCoordinatorDeps {
  /** The centralised CRS service that owns the active scan's resolved CRS. */
  crsService: CrsService;
  /** Returns the lazy Viewer instance (null-typed until its chunk resolves). */
  getViewer: () => Viewer;
  /** Whether the Viewer chunk has resolved and is safe to dereference. */
  isViewerReady: () => boolean;
  /** The active static cloud id, or null when none / streaming. */
  getActiveId: () => string | null;
  /** Mirrors main.ts's `debug` flag for the diagnostic warning paths. */
  debug: boolean;
  /** Re-judge the open layers' shared frame after an override changes a layer's CRS. */
  onOverrideApplied?: () => void;
  /**
   * A layer's resolved frame changed without a user override: a stored
   * correction applied once its digest settled, or a pending one that could
   * not be computed. Re-judges compatibility, visibility and anything held
   * from the layers. Defaults to `onOverrideApplied`.
   */
  onLayerFramesChanged?: () => void;
  /**
   * Show a message with one action (the app toast). Used to offer a CRS that
   * was remembered for a file with this name but could not be verified as
   * belonging to this file, so it was not applied.
   */
  notify?: (message: string, action: { readonly label: string; readonly onClick: () => void }) => void;
  /**
   * The persistent surface for the same suggestion (the Inspector's Coordinate
   * system notice). Called with the pending suggestion after every resolve, and
   * with null once it is applied, dismissed, or the scan closes.
   */
  showSuggestion?: (suggestion: OverrideSuggestion | null, actions: CrsSuggestionActions) => void;
  /**
   * The persistent surface for an active local layer whose file could not be
   * identified while a stored correction could apply to it (the Inspector's
   * Coordinate system notice). Called after every resolve and digest change;
   * null hides it.
   */
  showIdentityCheck?: (check: CrsIdentityCheck | null, actions: CrsIdentityActions) => void;
  /** Hash a layer's source again after a failed digest. Defaults to `retrySourceDigest`. */
  retryDigest?: (cloud: object) => void;
  /**
   * The resolved frame changed: an override or "Use detected" on the active
   * scan, or another scan resolving. Called once per change of
   * `crsService.crsRevision()`, with the cloud the frame now belongs to, as its
   * opener passed it to `refreshCrsForStaticCloud` / `refreshCrsForStreamingCloud`.
   * A summary computed from that cloud under the old frame recomputes; one built
   * from another scan sees it is not its own. Not called when the scan closes.
   * Also called, with the stream, when a stream beside the loaded scans gets
   * another CRS, which is no new revision. One handler per summary; one that
   * throws does not stop the rest.
   */
  onFrameChange?: ReadonlyArray<(source: object) => void>;
}

/** An active layer whose file could not be identified. */
export interface CrsIdentityCheck {
  readonly name: string;
}

/** What the identity notice can do. */
export interface CrsIdentityActions {
  /** Compute the file checksum again. */
  readonly retry: () => void;
  /** Accept the file's declared CRS for this session. */
  readonly confirm: () => void;
}

/** What the persistent suggestion surface can do with the pending suggestion. */
export interface CrsSuggestionActions {
  /** Apply it to the active scan through the override path. No-op once stale. */
  readonly apply: () => void;
  /** Drop it without applying. */
  readonly dismiss: () => void;
}

export interface CrsCoordinator {
  /** The up axis of the active loaded scan for the Coordinate system section; null when the file or its CRS settles it. */
  upAxisSection(): UpAxisSection | null;
  /** What to say about the up axis of the scan just opened, with the other axis as an action; null when there is nothing to check. */
  newScanUpAxis(): UpAxisNotice | null;
  /** Take the up axes a session saved; when one moves the axis of an open scan, the results computed along the old axis are out of date. */
  restoreUpChoices(choices: readonly MeshUpChoice[]): void;
  /**
   * Resolve a `CrsInfo` (from LAS/LAZ VLR, COPC, or EPT) + an optional
   * persisted user override into a single `ResolvedCrs` for the Inspector.
   *
   * Rule of precedence:
   *  1. User override (when present and non-default) wins.
   *  2. Otherwise the detected `CrsInfo` is used.
   *  3. Otherwise we surface "unknown".
   */
  /** Refresh the Inspector's CRS section after a static-cloud load. */
  refreshCrsForStaticCloud(cloud: {
    readonly name: string;
    readonly origin?: readonly [number, number, number];
    /** The file's own frame — preferred over `origin` for the inspector
     * context (float64-transform.md step 2); the two are equal today. */
    readonly sourceOrigin?: readonly [number, number, number];
    readonly metadata?: { readonly crs?: CrsInfo | null };
    /** Source total + bounds, for telling two same-named datasets apart. */
    readonly sourceDeclaredPointCount?: number;
    readonly declaredPointCount?: number;
    readonly pointCount?: number;
    readonly bounds?: () => { readonly min: readonly number[]; readonly max: readonly number[] };
    /** Content fingerprint taken at open. */
    readonly sourceDigest?: string | null;
  }): void;
  /**
   * Refresh the Inspector's CRS section after a streaming-cloud open. Beside a
   * loaded scan the current CRS stays that scan's, and the subscribers are told
   * once, so what is shown about the stream reads its own CRS (`streamCrsOf`).
   */
  refreshCrsForStreamingCloud(cloud: {
    readonly name: string;
    readonly kind: StreamingSourceKind;
    readonly renderOrigin?: readonly [number, number, number];
    crs(): CrsInfo | undefined;
    /** Source total + bounds, for telling two same-named streams apart. */
    readonly sourcePointCount?: number | null;
    dataBounds?(): readonly number[] | null | undefined;
    localBounds?(): readonly number[] | null | undefined;
    /** Content fingerprint taken at open, and the catalogue item it was picked from. */
    readonly sourceDigest?: string | null;
    readonly catalogItem?: { readonly id: string; readonly bbox: readonly [number, number, number, number] } | null;
    /** The header records that could not be read (`CopcSource.recordsNotRead`). */
    readonly recordsNotRead?: readonly UnreadRecord[];
  }): void;
  /**
   * Tell the subscribers once. Call when the stream beside the loaded scans
   * closes, or when a loaded scan beside it closes while another stays active.
   * Does nothing when no such stream was open, or when all these scans are
   * closed.
   */
  streamSceneChanged(): void;
  /** Handle a user CRS override picked from the Inspector: it goes to the active loaded scan, else to the stream. */
  handleCrsOverride(override: {
    epsg: number | null;
    kind: 'projected' | 'geographic' | 'local' | 'detected';
    localUnit?: LocalLinearUnit;
  }): void;
  /**
   * Forget the dataset key currently in scope. Called from the reset-to-empty
   * path so a later override can't target a closed scan.
   */
  clearDatasetKey(): void;
  /** A static layer closed: drop what the CRS state holds for it. */
  forgetLayer(cloud: object | null | undefined): void;
  /** Accept `cloud`'s declared CRS although its file could not be identified. */
  confirmHeaderCrs(cloud: object): void;
  /** Compute `cloud`'s file checksum again after it failed. */
  retryIdentity(cloud: object): void;
}

type StreamedCloud = Parameters<CrsCoordinator['refreshCrsForStreamingCloud']>[0];

/**
 * Build the CRS coordinator. Behaviour is identical to the original top-level
 * functions in main.ts — only the `_currentCrsDatasetKey` state and the
 * stateful collaborator references moved behind this factory.
 */
export function createCrsCoordinator(deps: CrsCoordinatorDeps): CrsCoordinator {
  const { crsService, getViewer, isViewerReady, getActiveId, debug } = deps;

  /** The dataset key (per-scan key for the CRS override store) currently in scope. */
  let currentCrsDatasetKey: string | undefined;
  /**
   * The cloud the service's current CRS was resolved for, as the open or the
   * layer switch passed it. The override path re-resolves through the viewer's
   * copy and leaves this alone: the scan did not change, and the summaries were
   * built from the opener's object.
   */
  let currentSource: object | null = null;
  /** The static cloud last resolved, so a settled source digest can re-resolve it. */
  let currentStatic: Parameters<typeof resolveStatic>[0] | null = null;
  /** The streamed cloud last resolved (a local COPC file can carry a stored correction too). */
  let currentStreaming: Parameters<typeof resolveStreaming>[0] | null = null;
  /** The stream open beside a loaded scan, with its own CRS as its readers were last told of it. */
  let beside: { readonly stream: StreamedCloud; readonly frame: string } | null = null;
  const besideOf = (stream: StreamedCloud): NonNullable<typeof beside> => ({ stream, frame: JSON.stringify(streamCrsOf(crsService, stream)) });

  /** The active loaded scan, which the service describes while there is one; null when none is open. */
  function loadedScan(): PointCloud | null {
    const id = isViewerReady() ? getActiveId() : null;
    return id ? getViewer().getCloud(id) ?? null : null;
  }

  /**
   * Each open static layer's resolved frame as last judged, plus whether a
   * stored correction was still pending for it. A settled digest compares
   * against this to tell whether any layer, active or not, changed.
   */
  const judged = new WeakMap<object, string>();
  function layerFrameKey(cloud: Parameters<typeof resolveLayerCrs>[1]): string {
    const state = crsService.correctionPending(cloud) ? 'pending|' : crsService.correctionUnverified(cloud) ? 'unverified|' : '';
    return `${state}${JSON.stringify(resolveLayerCrs(crsService, cloud))}`;
  }
  /** The open loaded scans; none before the viewer is ready. */
  function openScans(): PointCloud[] {
    if (!isViewerReady()) return [];
    const viewer = getViewer() as Partial<Pick<Viewer, 'clouds' | 'getCloud'>> | null;
    if (typeof viewer?.clouds !== 'function' || typeof viewer.getCloud !== 'function') return [];
    const getCloud = viewer.getCloud.bind(viewer);
    return viewer.clouds().flatMap((id) => getCloud(id) ?? []);
  }
  /** Record every open layer's frame, except of those read from `except`; true when any differs from the last record. */
  function rejudgeLayers(except?: File): boolean {
    let changed = false;
    for (const cloud of openScans()) {
      if (except && cloudFileOf(cloud) === except) continue;
      // A choice of up axis held for the file applies from the moment the scan
      // is added, with its fingerprint, so taking it up here moves no axis.
      settleMeshUp(cloud);
      const key = layerFrameKey(cloud);
      if (judged.get(cloud) !== key) { changed = changed || judged.has(cloud); judged.set(cloud, key); }
    }
    return changed;
  }
  const layerFramesChanged = deps.onLayerFramesChanged ?? deps.onOverrideApplied;
  const streamFiles = new WeakSet<File>();

  // A source digest that settles (or fails) writes or deletes any override
  // waiting for it, lets the active local scan pick up the override stored for
  // exactly these bytes, and re-judges every open layer: a stored correction
  // for a layer that is not active changes which layers share a frame too.
  onSourceDigestSettled((file) => {
    // A session may have set a CRS for a loaded scan since the last check.
    // Record that first, so it is not taken for a change made by the checksum
    // of a streamed file.
    if (streamFiles.has(file)) rejudgeLayers(file);
    crsService.flushPendingOverrides();
    let changed = false;
    overriding = true;
    try {
      const active = currentSource;
      if (active && cloudFileOf(active)) {
        if (active === currentStatic) resolveStatic(currentStatic);
        else if (active === currentStreaming) resolveStreaming(currentStreaming);
      }
      changed = rejudgeLayers();
      if (changed) {
        // The active scan's revision may not have moved, but a result built
        // from the layers was computed under the old frames.
        crsService.noteLayerFramesChanged();
        layerFramesChanged?.();
      }
    } finally {
      releaseHeldFrameChange();
    }
    // The file of a stream beside the loaded scans is identified the same way.
    if (beside && besideOf(beside.stream).frame !== beside.frame) { crsService.announce(); followStream(); }
    publishIdentityCheck();
  });

  /** Push the active layer's identity check (or none) to the persistent surface. */
  function publishIdentityCheck(): void {
    if (!deps.showIdentityCheck) return;
    const cloud = currentSource;
    const unverified = cloud !== null && crsService.correctionUnverified(cloud);
    const name = (cloud as { name?: string } | null)?.name ?? 'this file';
    deps.showIdentityCheck(unverified ? { name } : null, {
      retry: () => { if (cloud) retryIdentity(cloud); },
      confirm: () => { if (cloud) confirmHeaderCrs(cloud); },
    });
  }

  function retryIdentity(cloud: object): void {
    (deps.retryDigest ?? retrySourceDigest)(cloud);
    publishIdentityCheck();
  }

  function confirmHeaderCrs(cloud: object): void {
    crsService.confirmHeaderCrs(cloud);
    if (rejudgeLayers()) {
      crsService.noteLayerFramesChanged();
      layerFramesChanged?.();
    }
    publishIdentityCheck();
  }

  // One subscription for everything computed from the active scan under its
  // frame. The service broadcasts on every resolution; only a revision change
  // is a new frame (see `wireFrameChange`, which gates the same way).
  const onFrameChange = deps.onFrameChange ?? [];
  // While a user override is being applied: the service broadcasts from inside
  // `setOverride`, before `onOverrideApplied` re-judges which layers share a
  // frame, and a summary that gathers would read the old flags. The change is
  // held and handed on once the override is applied in full.
  let overriding = false;
  let heldFrameChange = false;
  function releaseHeldFrameChange(): void {
    overriding = false;
    if (heldFrameChange) {
      heldFrameChange = false;
      runFrameHandlers();
    }
  }
  function runFrameHandlers(source: object | null = currentSource): void {
    if (!source || !crsService.current()) return;
    for (const handler of onFrameChange) {
      try {
        handler(source);
      } catch (err) {
        if (debug) console.warn('[crs] a scan summary did not follow the frame change', err);
      }
    }
  }
  /** Hand on a CRS change of the stream beside the loaded scans, which makes no new revision. */
  function followStream(): void {
    const now = beside && besideOf(beside.stream);
    if (!beside || !now || now.frame === beside.frame) return;
    beside = now;
    runFrameHandlers(now.stream);
  }
  if (onFrameChange.length > 0) {
    let seen = crsService.crsRevision();
    crsService.subscribe((resolved) => {
      followStream();
      const rev = crsService.crsRevision();
      if (rev === seen) return;
      seen = rev;
      if (!resolved || !currentSource) return;
      if (overriding) heldFrameChange = true;
      else runFrameHandlers();
    });
  }

  /**
   * Remember which dataset the override panel is editing. The CRS itself is
   * resolved by `crsService`; this coordinator used to run a second copy of
   * that logic which wrote `linearUnitToMetres: 1` for every projected
   * override, and ITS value is what reached the point inspector — so the
   * inspector and the measurement HUD disagreed by 3.28x on a foot-based scan
   * whose own CRS the user had merely confirmed. One resolver now.
   */
  function trackDataset(cloudName: string): void {
    currentCrsDatasetKey = crsKeyForDataset(cloudName);
  }

  /** Suggestions already offered, so re-resolving the same scan does not repeat the toast. */
  const offered = new Set<string>();

  /** Apply `s` only while it is still the pending suggestion for the active scan. */
  function applySuggestion(s: OverrideSuggestion): void {
    const now = crsService.overrideSuggestion();
    if (!now || now.datasetKey !== s.datasetKey || now.epsg !== s.epsg || now.kind !== s.kind) return;
    handleCrsOverride({ epsg: s.epsg, kind: s.kind, ...(s.localUnit ? { localUnit: s.localUnit } : {}) });
  }

  /** Push the pending suggestion (or none) to the persistent surface. */
  function publishSuggestion(): void {
    if (!deps.showSuggestion) return;
    const s = crsService.overrideSuggestion();
    deps.showSuggestion(s, {
      apply: () => { if (s) applySuggestion(s); },
      dismiss: () => {
        const now = crsService.overrideSuggestion();
        if (s && now && now.datasetKey === s.datasetKey && now.epsg === s.epsg && now.kind === s.kind) {
          crsService.dismissOverrideSuggestion();
        }
        publishSuggestion();
      },
    });
  }

  /**
   * Offer a remembered-but-unverified override for the active scan. Applying it
   * goes through `crsService.acceptOverrideSuggestion`, which records this
   * source's identity, then refreshes like any other override.
   */
  function offerSuggestion(identity: ReturnType<typeof datasetIdentity>): void {
    publishSuggestion();
    const s = crsService.overrideSuggestion();
    if (!s || !deps.notify) return;
    const token = `${s.datasetKey}|${s.kind}|${s.epsg}|${JSON.stringify(identity ? { ...identity, sha256: undefined } : null)}`;
    if (offered.has(token)) return;
    offered.add(token);
    const label = s.epsg !== null ? `EPSG:${s.epsg}` : s.localUnit ? LOCAL_UNIT_NAMES[s.localUnit] : 'Local coordinates';
    deps.notify(
      `A CRS (${label}) was remembered for a file with this name. It was not applied because this file could not be confirmed as the same source. Apply it to this file?`,
      {
        label: 'Apply',
        // Only while the same suggestion is still pending for the active scan.
        onClick: () => applySuggestion(s),
      },
    );
  }

  function refreshCrsForStaticCloud(cloud: Parameters<CrsCoordinator['refreshCrsForStaticCloud']>[0]): void {
    currentSource = cloud;
    currentStatic = cloud;
    currentStreaming = null;
    resolveStatic(cloud);
    afterRefresh();
  }

  /** The up axis of the active loaded scan, when it is the user's to choose. */
  function upAxisControl(): UpAxisControl | null {
    return currentStatic ? upAxisControlOf(currentStatic, crsService.current()) : null;
  }

  function upAxisSection(): UpAxisSection | null {
    const control = upAxisControl();
    return control && { ...control, choose: chooseUpAxis };
  }

  function chooseUpAxis(axis: MeshUpAxis | null): void {
    if (!currentStatic || !upAxisControl()) return;
    const scan = currentStatic as MeshUpSource;
    changeUpChoices(() => { chooseMeshUp(scan, axis); return true; });
  }

  /** The up axis each open scan resolves to. */
  function upAxes(): Map<object, string> {
    const scans = new Set([...(currentStatic ? [currentStatic as PointCloud] : []), ...openScans()]);
    return new Map([...scans].map((scan) => [scan, upVectorOf(layerUpFrameOf(crsService, scan, scan === currentStatic)).join()]));
  }

  /**
   * Change the choices of up axis; `change` says whether one differs. When the
   * axis of an open scan moves, results computed along the old one are out of
   * date, as after a CRS change. Otherwise only what names the choice is drawn again.
   */
  function changeUpChoices(change: () => boolean): void {
    const before = upAxes();
    if (!change()) return;
    if ([...upAxes()].some(([scan, axis]) => before.get(scan) !== axis)) crsService.noteLayerFramesChanged();
    else crsService.announce();
    layerFramesChanged?.();
  }

  function newScanUpAxis(): UpAxisNotice | null {
    const scan = currentStatic;
    const section = upAxisSection();
    // The button acts on the scan it was offered for.
    return section && upAxisNotice({ ...section, choose: (axis) => { if (currentStatic === scan) chooseUpAxis(axis); } });
  }

  function refreshCrsForStreamingCloud(cloud: StreamedCloud): void {
    const file = cloudFileOf(cloud);
    if (file) streamFiles.add(file);
    if (loadedScan()) {
      beside = besideOf(cloud);
      crsService.announce();
      return;
    }
    beside = null;
    currentSource = cloud;
    currentStreaming = cloud;
    currentStatic = null;
    resolveStreaming(cloud);
    afterRefresh();
  }

  function streamSceneChanged(): void {
    if (!beside) return;
    if (!getViewer().streamingCloud) beside = null;
    if (loadedScan()) crsService.announce();
  }

  /**
   * An open or a layer switch: a layer whose frame changed since it was last
   * judged (a digest settled while it was not active) re-judges the set.
   */
  function afterRefresh(): void {
    if (rejudgeLayers()) layerFramesChanged?.();
    publishIdentityCheck();
  }

  function resolveStatic(cloud: {
    readonly name: string;
    readonly origin?: readonly [number, number, number];
    readonly sourceOrigin?: readonly [number, number, number];
    readonly metadata?: { readonly crs?: CrsInfo | null };
    /** Source total + bounds, for telling two same-named datasets apart. */
    readonly sourceDeclaredPointCount?: number;
    readonly declaredPointCount?: number;
    readonly pointCount?: number;
    readonly bounds?: () => { readonly min: readonly number[]; readonly max: readonly number[] };
  }): void {
    trackDataset(cloud.name);
    const identity = datasetIdentity(cloud);
    // Publish to the central service so subscribers (today: the lasso
    // volume gate via `crsService.validation()`; tomorrow: the inspector
    // override panel via `crsService.subscribe`) see the same value
    // `resolveCloudCrs` produced. The detection signal is the loader's
    // VLR; any override has already been applied inside resolveCloudCrs.
    // The inspector listens via `crsService.subscribe` (wired at boot);
    // publishing here is the single notification path.
    const resolved = crsService.resolveForScan({
      name: cloud.name,
      detected: cloud.metadata?.crs ?? undefined,
      source: 'las-vlr',
      // Tells this dataset apart from an unrelated one of the same name before
      // a remembered override is applied to it.
      identity,
    });
    offerSuggestion(identity);
    // Push the origin + CRS into the point inspector so World + Lat/Lon
    // rows render against the loaded scan. Wrapped in a viewer-loaded
    // guard because the viewer chunk may still be loading the very first
    // time this fires.
    if (isViewerReady()) {
      try { getViewer().setInspectCoordinateContext({ origin: cloud.sourceOrigin ?? cloud.origin, crs: resolved }); }
      catch (err) { if (debug) console.warn('[crs] setInspectCoordinateContext (static) threw', err); }
    }
  }

  function resolveStreaming(cloud: {
    readonly name: string;
    readonly kind: StreamingSourceKind;
    readonly renderOrigin?: readonly [number, number, number];
    crs(): CrsInfo | undefined;
    /** Source total + bounds, for telling two same-named streams apart. */
    readonly sourcePointCount?: number | null;
    dataBounds?(): readonly number[] | null | undefined;
    localBounds?(): readonly number[] | null | undefined;
    readonly recordsNotRead?: readonly UnreadRecord[];
  }): void {
    const source: CrsSource = crsSourceForKind(cloud.kind);
    trackDataset(cloud.name);
    const identity = datasetIdentity(cloud);
    // Inspector listens via the boot-time `crsService.subscribe`; no
    // direct push needed.
    const resolved = crsService.resolveForScan({
      name: cloud.name,
      detected: cloud.crs(),
      source,
      // The static path already does this. Without it a remembered override
      // keyed on the filename reattaches to any same-named stream.
      identity,
      recordsNotRead: cloud.recordsNotRead?.includes('crs') === true,
    });
    offerSuggestion(identity);
    if (isViewerReady()) {
      try {
        getViewer().setInspectCoordinateContext({
          origin: cloud.renderOrigin,
          crs: resolved,
        });
      } catch (err) {
        if (debug) console.warn('[crs] setInspectCoordinateContext (streaming) threw', err);
      }
    }
  }

  function handleCrsOverride(override: {
    epsg: number | null;
    kind: 'projected' | 'geographic' | 'local' | 'detected';
    localUnit?: LocalLinearUnit;
  }): void {
    if (!currentCrsDatasetKey) return;
    overriding = true;
    try {
      applyOverride(override);
    } finally {
      releaseHeldFrameChange();
    }
  }

  function applyOverride(override: {
    epsg: number | null;
    kind: 'projected' | 'geographic' | 'local' | 'detected';
  }): void {
    // ONE writer: the override goes through `crsService.setOverride`, which
    // persists it, records the file's own declaration (`detectedEpsg`, the
    // guard that keeps a stored choice with its file), handles the
    // "reset to detected" sentinel by clearing, and re-resolves. This
    // coordinator used to write the store directly with its own copy of that
    // logic — the same split that once let two resolvers disagree about the
    // same scan's units.
    // It goes to the scan the card describes: the active loaded scan, else the
    // stream.
    const staticCloud = loadedScan();
    const streamingCloud = staticCloud ? null : getViewer().streamingCloud;
    const detected: CrsInfo | undefined = (staticCloud ? staticCloud.metadata?.crs : streamingCloud?.crs()) ?? undefined;
    const source: CrsSource = streamingCloud ? crsSourceForKind(streamingCloud.kind) : 'las-vlr';
    crsService.setOverride({ override, detected, source });
    // setOverride drops any pending suggestion; the refresh below re-publishes
    // only when it resolves another. Clear the notice now in case it does not.
    publishSuggestion();
    // Count a real override (projected / geographic / local); the 'detected'
    // command just clears, so it is not a chosen CRS to record.
    if (override.kind !== 'detected') {
      recordUsage('scan-open', `crs-override:${override.epsg ?? 'local'}`);
    }
    if (streamingCloud) {
      resolveStreaming(
        streamingCloud as {
          readonly name: string;
          readonly kind: StreamingSourceKind;
          crs(): CrsInfo | undefined;
        },
      );
    } else if (staticCloud) {
      resolveStatic(staticCloud);
    }
    deps.onOverrideApplied?.();
    rejudgeLayers();
    publishIdentityCheck();
  }

  function clearDatasetKey(): void {
    currentCrsDatasetKey = undefined;
    currentSource = null;
    currentStatic = null;
    currentStreaming = null;
    beside = null;
    deps.showSuggestion?.(null, { apply: () => {}, dismiss: () => {} });
    deps.showIdentityCheck?.(null, { retry: () => {}, confirm: () => {} });
  }

  function forgetLayer(cloud: object | null | undefined): void {
    if (!cloud) return;
    crsService.forgetLayer(cloud);
    judged.delete(cloud);
    if (currentStatic === cloud) currentStatic = null;
  }

  return {
    refreshCrsForStaticCloud,
    refreshCrsForStreamingCloud,
    streamSceneChanged,
    handleCrsOverride,
    upAxisSection,
    newScanUpAxis,
    restoreUpChoices: (choices) => changeUpChoices(() => restoreMeshUpChoices(choices)),
    clearDatasetKey,
    forgetLayer,
    confirmHeaderCrs,
    retryIdentity,
  };
}
