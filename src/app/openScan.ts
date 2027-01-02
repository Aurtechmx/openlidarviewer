/**
 * openScan.ts — the open/load pipeline lifted out of main.ts.
 *
 * `openScan` is the SINGLE router every file entering the app passes through
 * (drop zone, Open picker, Measurements Import, sampled catalog loads). It
 * splits three ways: an `.olvsession` is a saved analysis, not a scan, so it
 * routes to the session loader; a COPC file takes the streaming pipeline; every
 * other format takes the static loader, then the whole post-load orchestration
 * runs — attach the cloud, reveal the dock / nav, and populate the Inspector.
 *
 * The two genuinely pure decisions the pipeline makes are extracted as
 * {@link layerChipCount} and {@link shouldResetSavedWork} so they are
 * Node-testable without a Viewer or the DOM. Everything else is imperative view
 * orchestration, driven through a structural {@link OpenScanDeps} of accessor
 * functions closing over the shell's services rather than the Viewer class —
 * the same seam `sessionIo` and the render hosts use. `main.ts` keeps a thin
 * `handleFile` delegate that binds its running state to these deps. Part of the
 * v0.6 decomposition (see `docs/architecture/architecture-map.md`).
 */

import { isGzipHead, isTarHead, isZipScanCandidate } from '../io/gzipMagic';
import { takeReloadBudget } from './fullFileActions';
import { classCountSampleOf, legendProvenance } from './classLegendRefresh';
import { sourcePositions } from '../model/pointFrames';
import { isReviewPackageFile, isSessionFile, isTileIndexFile } from '../io/sessionFile';
import { scanFactsFromStatic } from './sessionScanFacts';
import { offerSessionAwaitingScan, pendingSessionWaits, readSessionEdits, sessionRestoreOvertaken, sessionRestoreSince, sessionWorkWaits, takePendingSessionRestore } from './pendingSessionRestore';
import { noteOpeningMode } from './viewLayerColors';
import { applyImportedCredits } from '../io/sessionCredits';
import { adoptMemoryCopy } from './memoryCopies';
export { clearPendingSessionRestore, forgetSessionUpAxes, heldSessionClassChanges, heldSessionClip, heldSessionColours, heldSessionWork, pendingSessionWaits, sessionSaveRefusal, snapshotRefusal } from './pendingSessionRestore';
// The shell binds held work to the recovery journal and to a streamed open through this.
export { heldWorkRecovery } from './heldWorkRecoveryDeps';
import { whileSceneWhole } from './sceneWhole';
// The shell lets the recovery journal write during the steps this names.
export { sceneIsWhole } from './sceneWhole';
import { rememberCloudFile } from '../io/sourceFiles';
import { holdCloudStorage, holdStoredScan, releaseStoredScan, type StoreScan } from '../io/storedScans';
export { sourceDigestReady } from '../io/sourceFiles';
import { detectCopc } from '../io/copc/copcDetect';
import { formatProgress, loadStageLabel, LOAD_STAGES } from '../io/loadProgress';
import { loadContextFacts, streamingContextFacts } from '../io/loadScope';
import { sniffFormat } from '../io/sniffFormat';
import { describeLoadError, graphicsReady, LoadError } from '../io/loadErrors';
import { localFileUnreadable } from '../io/noReadablePoints';
import { LoadCancelledError } from '../io/loadFile';
import type { StoredView } from './appContext';
import type { ReplaceOutcome, ReplaceRequest } from './discardGuard';
import { HEADER_PEEK_BYTES, openLocalHeavyLas, describeHeavyRefusal } from './openLocalHeavyLas';
import { fileSourceFingerprint } from '../io/sourceFingerprint';
import { noteSince, settleReplacedWork, workInScene, type OpenStreamingDeps, type ReplaceDecision } from './openStreaming';
import { settleStreamBeside, staticOwnersOf, staticWorkScope } from './heavyReplace';
import { pickedScanId, pickedScanIsOpen } from './measurementOwnership';
import { terrainExportOrigin } from './projectFrame';
import type { HeavyLasBridgeDeps } from './heavyLasTypes';
import type { HeldPreviewWork } from './previewWork';
import { isPreviewRecord, streamRecordOf } from '../io/previewRecord';
import type { SessionLayerRecord } from '../io/sessionFrame';
import { availableModes } from '../render/colorModes';
import { recommendColorMode } from '../render/colorModeRecommend';
import { increment as recordUsage } from '../diagnostics/usageCounters';

import type { LoadResult, LoadCallbacks, LoadOptions } from '../io/loadFile';
import type { ColorMode } from '../render/colorModes';
import type { PointCloud } from '../model/PointCloud';
import type { ShareState } from '../io/shareState';
import type { ViewStateBundle } from '../io/viewState';
import type { ClassScope } from '../render/class/classScope';
import type { AnalysisRow } from '../analysis/ModuleApi';
import type { Viewer } from '../render/Viewer';
import type { Inspector } from '../ui/Inspector';
import type { ClassCountSample } from '../ui/ClassLegendPanel';
import type { ExportPanel } from '../ui/ExportPanel';
import type { ToolDock } from '../ui/toolDock';
import type { NavBar } from '../ui/NavBar';
import type { DebugOverlay } from '../ui/DebugOverlay';
import type { DropZone, LoadContext } from '../ui/DropZone';
import { announceProjectReady } from '../ui/ProjectCard';
import { openLayerRecord, openStreamScan } from './sessionViewFrame';
import { restoreEmptyStateAfterStream } from '../ui/streamingScanReveal';
import type { Stage } from '../ui/Stage';
import type { ScanService } from './ScanService';
import type { LayerService } from './LayerService';
import type { LayerIdentityService } from './layerIdentityService';
import type { InspectorCardRefreshers } from './inspectorCardRefreshers';
import type { CrsCoordinator } from './crsCoordinator';
import type { ViewBookmarksService } from './viewBookmarks';
import { loadPreviewCloud, loadLoadDiagnostics, loadGunzipFile, loadScanStore, loadUnzipScan, loadUntarScan } from '../lazyChunks';
import { prefetchDigestWhenIdle } from './sourceDigestPrefetch';
import type { PreviewCloudHandle, PreviewCloudViewer } from './previewCloud';
import type { PreviewChunk } from '../io/loadLas';
import { PREVIEW_MAX_POINTS } from '../render/previewLimits';
import { timeToNextDraw } from '../render/drawSignal';
import { isTiffHead } from '../io/tiffSignature';
import { labelOverlayCap } from '../render/measure/labelOverlayCap';

/**
 * The Layers chip names the FILE, so it shows the file total (the same count
 * DETAIL renders as "loaded / total"), not the strided display subset — kept
 * consistent with the Scan Report's file-scale Point Count. Use the header /
 * source total only when it is present AND larger than the display cloud (a
 * budget-capped load); otherwise the display count already is the file count.
 */
export function layerChipCount(
  originalPointCount: number | undefined,
  displayPointCount: number,
): number {
  return originalPointCount && originalPointCount > displayPointCount
    ? originalPointCount
    : displayPointCount;
}

/**
 * The clip box and the point filters on screen in `current` that are not those of
 * `before`, or null when there are none. A box that was only turned on or off
 * is the same box.
 */
export function clipAndFiltersSince(before: ViewStateBundle | undefined, current: ViewStateBundle | undefined): ViewStateBundle | null {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const boxOf = (s: ViewStateBundle | undefined): unknown => s?.clip && [s.clip.box, s.clip.mode];
  const set = (part: 'elevation' | 'intensity') => { const w = current?.pointFilters?.[part]; return w && !same(w, before?.pointFilters?.[part]) ? { [part]: w } : {}; };
  const pointFilters = { ...set('elevation'), ...set('intensity') };
  const clip = current?.clip && !same(boxOf(current), boxOf(before)) ? current.clip : undefined;
  if (!clip && Object.keys(pointFilters).length === 0) return null;
  return { ...(clip ? { clip } : {}), ...(Object.keys(pointFilters).length > 0 ? { pointFilters } : {}) };
}

/**
 * A fresh project resets saved work; an additive open keeps the layer that is
 * still on screen. True only when this is the first (or only) loaded cloud —
 * `tests/additiveOpenKeepsWork.test.ts` pins the additive side of this.
 */
export function shouldResetSavedWork(loadedCloudCount: number): boolean {
  return loadedCloudCount <= 1;
}

/**
 * The running-app seam `openScan` writes through. Accessors are functions, not
 * snapshots, so the lazily-bound Viewer and the mutable load flags are read at
 * call time — exactly as the inline version read the shell's module-level
 * `let`s. The two heavy runtime actions (the static source load, the COPC
 * stream open) are passed in so this module stays free of the loader / boot
 * graph and the decision logic above can be tested without them.
 */
export interface OpenScanDeps {
  /** Resolves once the lazily-loaded Viewer chunk is in place — awaited before any `getViewer()`. */
  readonly viewerReady: Promise<unknown>;
  /** The live Viewer (a late-bound `let` in the shell). */
  getViewer: () => Viewer;
  /** Route an `.olvsession` to the session loader (the shell's `importSession`). */
  importSession: (file: File, opts?: { reapply?: boolean; awaiting?: number; since?: number; sessionViews?: ReadonlySet<StoredView> }) => Promise<unknown>;
  /**
   * Restore session work an earlier import held for a scan that was not open,
   * when it belongs to the layer with this viewer id (just opened).
   */
  restoreHeldWork?: (viewerId: string) => Promise<unknown>;
  /** True while a load is in flight — the one-load-at-a-time guard. */
  isLoading: () => boolean;
  /** Claim / release the load flag. Claimed synchronously; released in `finally`. */
  setLoading: (loading: boolean) => void;
  /** Fire a toast, optionally with one action button. */
  showToast: (
    message: string,
    action?: { readonly label: string; readonly onClick: () => void },
  ) => void;
  /** The drop-zone status surface. */
  dropZone: Pick<
    DropZone,
    'setOpening' | 'setCancelHandler' | 'setProgress' | 'setPreload' | 'setError'
  > & Partial<Pick<DropZone, 'finish' | 'operation' | 'setFileContext' | 'setStageProgress' | 'setCancelled'>>;
  /** Open a local COPC file through the streaming pipeline (wraps the range source + `openStreamingCopc`). */
  openLocalCopc: (file: File, signal: AbortSignal) => Promise<void>;
  /** Load a dropped / opened file through the static loader (wraps `new LocalFileSource(file).load(...)`). */
  loadLocalSource: (
    file: File,
    callbacks: LoadCallbacks,
    options: LoadOptions,
  ) => Promise<LoadResult>;
  /** The device's safe render budget (`deviceCapsValue.renderBudget`). */
  readonly renderBudget: number;
  /** Phone-class device — tighter budget + touch hints. */
  isPhone: () => boolean;
  /**
   * Phone or tablet by input device, whatever the window size. Feeds the load
   * plan's memory band, which must agree with the render budget the device
   * was given at startup. Defaults to `isPhone` for a caller that has no
   * device signal.
   */
  isTouchFirst?: () => boolean;
  /** Builds the stand-in a load shows while its chunks decode; tests inject a fake. */
  startPreviewCloud?: typeof import('./previewCloud').startPreviewCloud;
  /** Reported device memory in GB, or undefined when the browser withholds it. */
  deviceMemoryGB: () => number | undefined;
  /** Hide the empty-state placeholder once a scan renders. */
  stage: Pick<Stage, 'hideEmptyState' | 'showEmptyState'>;
  /** Tear down any open streaming scan (a static load replaces it; a failed streaming open tidies up). */
  closeStreaming: () => void;
  /** A streaming open ended before anything attached: hide and reset its panel, leaving the open scene's cards alone. */
  abandonStreamingOpen?: () => void;
  /** Ask before a static scan that replaces an open stream discards the work on it. */
  replaceGuard?: (req: ReplaceRequest) => Promise<ReplaceOutcome>;
  /** Drop the replaced scene's clip box and point filters. */
  retireSceneState?: () => void;
  /** The clip box and the point filters on screen, and the call that puts them back. */
  captureViewState?: () => ViewStateBundle;
  applyViewState?: (state: ViewStateBundle) => void;
  /** Show the Clip panel over the open scan. */
  showClipPanel?: () => void;
  /** Active-scan selection + lookup. */
  scans: Pick<ScanService, 'setActive' | 'activeId'>;
  /**
   * The session's layer-identity owner. On load, the freshly attached cloud is
   * bound to a stable, name-independent id from its SOURCE facts; the work
   * stores are wired so new measurements/annotations record which layer they
   * belong to once more than one is open.
   */
  layerIdentity: Pick<LayerIdentityService, 'bindOnLoad' | 'ensureStoresWired' | 'stableIdFor'> & Partial<Pick<LayerIdentityService, 'recordFor'>>;
  /** The Inspector panel. */
  inspector: Inspector;
  /** The Output panel — owns the image-export / report gating. */
  exportPanel: Pick<ExportPanel, 'setImageExportEnabled' | 'setImageExportAvailability'>;
  /** Provenance / dataset-intelligence card refreshers. */
  inspectorCards: Pick<
    InspectorCardRefreshers,
    'refreshProvenance' | 'refreshDatasetIntelligenceFromStaticCloud'
  >;
  /** CRS detection for the freshly loaded static cloud. */
  crsCoordinator: Pick<CrsCoordinator, 'refreshCrsForStaticCloud'> & Partial<Pick<CrsCoordinator, 'streamSceneChanged'>>;
  /** The tool dock. */
  dock: ToolDock;
  /** The navigation bar. */
  navBar: NavBar;
  /** Saved-view store — cleared only on a fresh project. */
  bookmarks: Pick<ViewBookmarksService, 'clear' | 'names'> & Partial<Pick<ViewBookmarksService, 'count' | 'get' | 'remove' | 'restore' | 'setScanResolver'>>;
  /** CRS-mismatch flag refresh across layers. */
  layerService: Pick<LayerService, 'refreshCrsFlags'> & Partial<Pick<LayerService, 'followScene' | 'releaseClip' | 'keepClip'>>;
  /** Record the per-layer visibility intent for a freshly attached cloud. */
  setLayerVisible: (id: string, visible: boolean) => void;
  /** Retain the source File so the Export panel can offer a full-resolution re-decode. */
  rememberSourceFile: (id: string, file: File) => void;
  /** Retain whether the display cloud was reduced from the source. */
  rememberReduced: (id: string, reduced: boolean) => void;
  /** Re-render the annotations panel from the viewer's store. */
  refreshAnnotationPanel: () => void;
  /** Record the active colour mode chosen for this load (the shell's `currentColorMode`). */
  setCurrentColorMode: (mode: ColorMode) => void;
  /** Lazily import the display-profile card applier. */
  loadApplyDisplayProfile: () => Promise<{
    applyDisplayProfile: (cloud: PointCloud, target: Inspector) => void;
  }>;
  /** Run the analysis modules over a cloud for the Scan Report. */
  runModules: (cloud: PointCloud, scope?: ClassScope, isCurrent?: () => boolean) => Promise<AnalysisRow[]>;
  /** Derive the active class scope for the report. */
  currentClassScope: (cloud: PointCloud) => ClassScope;
  /** Pre-warm the lazy Visual Export Studio chunk. */
  prewarmExportStudio: () => void;
  /** A share link's pending view state, if this page opened via one. */
  getPendingShareState: () => ShareState | null;
  /** Consume the pending share state so it applies at most once. */
  clearPendingShareState: () => void;
  /** Restore a shared view onto the freshly loaded scan. */
  applyShareState: (state: ShareState, cloud: PointCloud) => void;
  /** Embedded / minimal-UI mode — suppresses the project + instant-answer cards. */
  readonly bareMode: boolean;
  /** Show the post-load project summary card. */
  showProjectCard: (cloud: PointCloud, originalPointCount: number) => void;
  /** Hide the project summary card, which describes the scan opened before this one. */
  hideProjectCard?: () => void;
  /** Reveal the Analyse panel for the loaded scan. */
  revealAnalysePanel: (name: string) => void;
  /** Surface the instant analysis-on-drop entry point. */
  showInstantAnswer: (name: string) => void;
  /** Repopulate the classification legend from the cloud's per-point class buffer. */
  refreshClassLegend: (
    classification?: ArrayLike<number>,
    sample?: ClassCountSample,
    provenance?: string,
  ) => void;
  /** `?debug=1` — console diagnostics + overlay telemetry. */
  readonly debug: boolean;
  /** `?benchmark=1` — emit a benchmark result on load. */
  readonly benchmark: boolean;
  /** The developer diagnostics overlay, or null when it hasn't loaded. */
  getDebugOverlay: () => Pick<DebugOverlay, 'setTelemetry' | 'setBenchmark'> | null;
  /**
   * The streaming open collaborators, read at call time. An out-of-core LAS
   * commits a streaming scan, so it reveals the same surfaces the COPC / EPT /
   * tileset opens do, through their shared helpers. A getter, not a snapshot:
   * `openStreamingDeps` is constructed after `openScanDeps` in the shell.
   */
  getStreamingDeps: () => OpenStreamingDeps;
  /** Open a GeoTIFF as an image layer over the scan. */
  openImageLayer?: (file: File) => Promise<void>;
  /** Open a review package in the review panel; the scene is not changed. */
  openReviewPackage?: (file: File) => Promise<void>;
  /** List the tiles of a local index; the scene is not changed. */
  openTileIndex?: (file: File) => Promise<void>;
}

/** Load a dropped or sampled File: parse, render, and populate the Inspector. */
export async function openScan(file: File, deps: OpenScanDeps): Promise<void> {
  // SINGLE ROUTER for every file that enters the app (drop zone, Open picker,
  // Measurements Import). It splits three ways: an `.olvsession` is a saved
  // analysis (→ the one session loader), a COPC file streams, everything else
  // takes the static loader. The one-load-at-a-time guard below now covers ALL
  // three — including the session reroute, which used to run AHEAD of it.
  //
  // One load at a time. The shared parse worker decodes a single file; a second
  // load started mid-flight would hijack the first one's worker. The session
  // reroute sits under this guard too: an embed `load-file` is wrapped as a File
  // whose NAME the host controls (main.ts), so a `x.olvsession` name could
  // otherwise reach the session loader unthrottled and stack repeated restores.
  if (deps.isLoading()) {
    deps.showToast('Already loading: cancel the current load first.');
    return;
  }
  // Claim the flag SYNCHRONOUSLY — the `await`s below yield to the event loop,
  // and a second drop in that window used to pass the `loading` guard too
  // (TOCTOU). Every return path from here on releases it.
  deps.setLoading(true);
  // An `.olvsession` is a saved analysis, not a scan: route it to the one
  // session loader (never the cloud worker) and release the flag in its own
  // finally — the session path has no cancel / progress affordance, so it does
  // not share the cloud path's dropzone setup below.
  if (isSessionFile(file.name)) {
    deps.dropZone.setOpening(`Opening ${file.name}…`);
    const op = deps.dropZone.operation;
    try {
      await deps.importSession(file);
    } finally {
      deps.setLoading(false);
      // setError ends the operation, so a session error stays on screen.
      if (deps.dropZone.operation === op) deps.dropZone.setProgress(null);
    }
    return;
  }
  // A review package opens in its panel; scans open from there, one at a time.
  if (deps.openReviewPackage && isReviewPackageFile(file.name)) {
    try {
      await deps.openReviewPackage(file);
    } finally {
      deps.setLoading(false);
    }
    return;
  }
  // A tile index lists scans; one of its tiles opens from there.
  if (deps.openTileIndex && isTileIndexFile(file.name)) {
    try {
      await deps.openTileIndex(file);
    } finally {
      deps.setLoading(false);
    }
    return;
  }
  // A TIFF is an image, not a scan: it opens as an image layer over the scan.
  // The name decides, so other files show the opening status without a read first.
  if (deps.openImageLayer && /\.tiff?$/i.test(file.name)) {
    let head: ArrayBuffer;
    try {
      head = await file.slice(0, 4).arrayBuffer();
    } catch (err) {
      deps.setLoading(false);
      deps.dropZone.setError(localFileUnreadable(file.name, err).message);
      return;
    }
    if (isTiffHead(new Uint8Array(head))) {
      try {
        await deps.viewerReady;
        await deps.openImageLayer(file);
      } finally {
        deps.setLoading(false);
      }
      return;
    }
  }
  const controller = new AbortController();
  // A reload can open a stored file again while its old layer is closed.
  holdStoredScan(file, controller);
  // A reload at higher density hands this open a raised budget; any other open uses the device's.
  const reloadBudget = takeReloadBudget(file);
  const renderBudget = reloadBudget ?? deps.renderBudget;
  // A reload replaces a loaded layer, so it never routes out of core: a file too
  // large to read whole is read again by ranges at the raised budget.
  const reloading = reloadBudget !== null;
  let preview: PreviewCloudHandle | null = null;
  // Whether a streaming scan was already on screen when this open began.
  //
  // The failure path tidies a streaming scan this open put there, and that
  // tidy-up used to run for every failure: dropping an unparseable LAS while a
  // COPC or out-of-core scan was open closed the working scan for a candidate
  // that never arrived. Predicting the attach with a flag set before the call
  // has the same hole, because a throw from inside the heavy bridge leaves the
  // flag set for a scan it never attached. This observes instead: only a scan
  // that was NOT there when the open began can belong to the open.
  let hadStreamingOnEntry = false;
  // Work placed on the preview of a large file, held while no scan it belongs to is open.
  let previewWork: HeldPreviewWork | null = null;
  /** The preview this open showed has come down, and no scan has taken its place. */
  let previewEnded = false;
  // Blue blinking "Opening …" — the prominent first feedback, matching the
  // catalog status vocabulary so device and public-dataset loads read the same.
  // The load's staged progress (decoding / uploading / rendering) supersedes it.
  deps.dropZone.setOpening(`Opening ${file.name}…`, file.name);
  // The status updates below carry this open's id, so one that lands after
  // the open has ended cannot draw over the next.
  const op = deps.dropZone.operation;
  const showFacts = (facts: LoadContext): void =>
    deps.dropZone.setFileContext?.(facts, op);
  deps.dropZone.setCancelHandler(() => controller.abort());
  try {
    // ensure the lazy-loaded Viewer is ready before touching it.
    await deps.viewerReady;
    // A graphics backend that cannot start is reported as that, before the
    // file is read, so a decode never runs into a renderer that is not there.
    await graphicsReady(deps.getViewer().ready, controller.signal);
    recordScanOfViews(deps);
    hadStreamingOnEntry = deps.getViewer().hasStreamingCloud;
    // One read of the file's first 64 KiB serves every prefix consumer on
    // this path: the COPC sniff here (589 bytes), the heavy peek (64 KiB) and
    // the loader's preflight (16 KiB). They used to read the same prefix three
    // times, sequentially, on the main thread. The range-source module for
    // COPC is part of the lazy COPC chunk.
    let headSlice = await file.slice(0, HEADER_PEEK_BYTES).arrayBuffer();
    const droppedName = file.name;
    // Set once a scan is taken out of an archive, so an archive inside it is not opened.
    let fromArchive = false;
    // An archive past the in-memory limit unpacks into browser storage and opens
    // from there (scanStore.ts). This open holds the stored file until it ends;
    // the layer or stream it became holds it from then on.
    const store: StoreScan = async (request, lastModified) => {
      const text = `Unpacking ${request.kind === 'gzip-tar' ? droppedName : request.name} into browser storage…`;
      const { signal } = controller;
      const show = (fraction?: number): void => {
        if (signal.aborted) return;
        if (deps.dropZone.setStageProgress) deps.dropZone.setStageProgress(text, fraction, { op, stage: 'unpacking' });
        else deps.dropZone.setProgress(text, fraction);
      };
      show();
      return (await loadScanStore()).storeArchivedScan(request, { signal, onProgress: show, holder: controller, lastModified });
    };
    // A .las.gz opens as the LAS it holds (gunzipFile.ts), read from its own head.
    // A .tar.gz opens as the one scan its tar holds (untarScan.ts), read as it
    // decompresses so only the scan is kept, with the .tar.gz name as its source.
    if (isGzipHead(headSlice)) {
      const inner = await whileSceneWhole(async () => (await loadGunzipFile()).gunzipLasOrTar(file, { signal: controller.signal, store }));
      if (inner === 'tar') {
        file = await whileSceneWhole(async () => (await loadUntarScan()).scanFromTarGz(file, { archiveName: droppedName, signal: controller.signal, store }));
        fromArchive = true;
      } else {
        file = inner;
      }
      headSlice = await file.slice(0, HEADER_PEEK_BYTES).arrayBuffer();
    } else if (isZipScanCandidate(file.name, headSlice)) {
      // A .zip opens as the one scan it holds (unzipScan.ts), under the inner name.
      file = await whileSceneWhole(async () => (await loadUnzipScan()).scanFromZip(file, { store }));
      headSlice = await file.slice(0, HEADER_PEEK_BYTES).arrayBuffer();
      fromArchive = true;
    }
    if (!fromArchive && isTarHead(headSlice)) {
      // A tar opens as the one scan it holds (untarScan.ts), under the inner
      // name, with the dropped file's name recorded as its source.
      file = await whileSceneWhole(async () => (await loadUntarScan()).scanFromTar(file, { archiveName: droppedName, signal: controller.signal }));
      headSlice = await file.slice(0, HEADER_PEEK_BYTES).arrayBuffer();
    }
    if (detectCopc(headSlice).isCopc) {
      showFacts(streamingContextFacts('copc'));
      await deps.openLocalCopc(file, controller.signal);
      return;
    }
    // The CRS identity's content fingerprint: this head plus one tail slice,
    // hashed while the file decodes. Never a whole-file read.
    const sourceDigest = fileSourceFingerprint(file, headSlice);
    // A large uncompressed LAS whose whole-file load would exceed the memory
    // ceiling is built into an out-of-core OPFS tile store and streamed, rather
    // than materialised as one ArrayBuffer. The bridge reads only the header
    // first and decides. It returns `attached` when a streaming scan is on
    // screen and `cancelled` when the user stopped; `not-heavy` means the file
    // was never routed out of core, so the whole-file loader below takes it
    // unchanged. But a `heavy: true` `unavailable` / `refused` / `failed` means
    // the file IS heavy and the out-of-core path could not run: the whole-file
    // loader would face the same too-large allocation, so this REFUSES with a
    // named reason instead of falling through into an out-of-memory crash.
    let streamed = false;
    /** The preview or the finished scan was on screen. */
    let shown = false;
    const heavy = reloading ? { status: 'not-heavy' as const } : await openLocalHeavyLas(file, controller.signal, {
      viewerReady: deps.viewerReady,
      getViewer: deps.getViewer,
      isPhone: deps.isTouchFirst ?? deps.isPhone,
      renderBudget,
      deviceMemoryGB: deps.deviceMemoryGB,
      dock: deps.dock,
      inspector: deps.inspector,
      navBar: deps.navBar,
      stage: deps.stage,
      body:
        typeof document !== 'undefined' && document.body
          ? document.body
          : { classList: { add: () => {} } },
      // A preview that comes down over an empty viewer takes the chrome its
      // attach revealed with it and shows the empty state again.
      restoreEmptyState: () => restoreEmptyStateAfterStream({
        dock: deps.dock,
        inspector: deps.inspector,
        navBar: deps.navBar,
        body: typeof document !== 'undefined' && document.body ? document.body : { classList: { remove: () => {} } },
        stage: deps.stage,
      }),
      setPhase: (phase) => {
        // Called only once the file is routed out of core, so the scope is known.
        if (!streamed) {
          streamed = true;
          const format = sniffFormat(headSlice, file.name);
          showFacts(streamingContextFacts(format === 'unknown' ? undefined : format));
        }
        if (deps.dropZone.setStageProgress) deps.dropZone.setStageProgress(phase, undefined, { op, stage: phase });
        else deps.dropZone.setProgress(phase);
      },
      debug: deps.debug,
      streaming: deps.getStreamingDeps(),
      stableLayerId: (id) => deps.layerIdentity.stableIdFor(id),
      sourceDigest,
      streamOpened: () => { shown = true; deps.layerService.refreshCrsFlags(); }, streamClosed: () => { deps.layerService.followScene?.(); deps.crsCoordinator.streamSceneChanged?.(); },
      savedViews: savedViewsOf(deps.bookmarks),
    }, { head: headSlice });
    previewWork = 'previewWork' in heavy ? heavy.previewWork ?? null : null;
    if (heavy.status === 'attached') {
      deps.dropZone.setCancelHandler(null);
      // The settle only drives the drop zone's exit; a failure there leaves nothing to undo.
      finishLoad(deps).catch(() => false);
      return;
    }
    previewEnded = shown;
    // No room for the index: the loader below opens a stratified sample of the
    // whole file by ranged reads, as an ordinary scan, and says so once it is open.
    const sample = heavy.status === 'sample' ? heavy : null;
    if (heavy.status === 'cancelled') {
      deps.dropZone.setCancelHandler(null);
      showCancelled(deps);
      return;
    }
    // A CONFIRMED-heavy file whose out-of-core index could not be built must NOT
    // reach the whole-file loader. Surface the named reason on the drop zone the
    // same way a load failure is surfaced, and stop. `not-heavy` (and a
    // defensive `heavy: false`) still falls through to the loader below.
    if (heavy.status !== 'not-heavy' && heavy.status !== 'sample' && heavy.heavy) {
      deps.dropZone.setCancelHandler(null);
      deps.dropZone.setProgress(null);
      const message = describeHeavyRefusal(heavy);
      if (deps.debug) {
        console.error('OpenLiDARViewer — heavy LAS refused (out-of-core unavailable)', heavy);
      }
      deps.dropZone.setError(message);
      return;
    }
    // Phones get a tighter point budget — limited GPU memory and fill-rate.
    // The dropped file is wrapped in a LocalFileSource — the source
    // abstraction; v0.3 streaming sources slot in beside it.
    const result = await whileSceneWhole(() => deps.loadLocalSource(
      file,
      {
        onProgress: (u) => {
          if (controller.signal.aborted === true) return;
          if (!deps.dropZone.setStageProgress) {
            deps.dropZone.setProgress(formatProgress(u), u.fraction);
            return;
          }
          // Reading the file is not the import: its fraction fills the bar but
          // not the busy scan's trail, which follows the decode.
          deps.dropZone.setStageProgress(formatProgress(u), u.fraction, {
            op,
            stage: u.stage,
            steps: LOAD_STAGES,
            announce: loadStageLabel(u.stage),
            trail: u.stage !== 'reading-file',
          });
        },
        onPreload: (lines, meta) => {
          if (meta && deps.dropZone.setFileContext) showFacts(loadContextFacts(meta));
          else deps.dropZone.setPreload(lines);
        },
        onPreviewChunk: (chunk) => {
          if (controller.signal.aborted) return;
          if (preview) return preview.append(chunk);
          deps.stage.hideEmptyState();
          preview = (deps.startPreviewCloud ?? deferredPreviewCloud)(deps.getViewer(), chunk, renderBudget);
        },
      },
      {
        // The point budget is the device's safe render budget — full on a
        // capable machine, reduced on a weak one to keep the GPU stable.
        budget: renderBudget,
        // What the stand-in can actually draw, so the decode hands back a
        // sample of that size instead of every record it places.
        previewBudget: Math.max(1, Math.min(renderBudget, PREVIEW_MAX_POINTS)),
        isMobile: (deps.isTouchFirst ?? deps.isPhone)(),
        deviceMemoryGB: deps.deviceMemoryGB(),
        signal: controller.signal,
        head: headSlice,
        rangedSample: sample !== null || reloading,
      },
    ));
    const later = await attachStaticCloud(result, { file, signal: controller.signal, preview, sourceDigest, replaced: sample?.replaced, previewWork }, deps);
    const remark = previewWork?.remark();
    previewWork = null;
    previewEnded = false;
    // In one message, since a second one takes the place of the first.
    const said = [...(sample && !controller.signal.aborted ? [sample.notice(result.cloud.pointCount, result.originalPointCount, result.cloud.decodedPointCount), remark] : []), later].filter((s) => s);
    if (said.length > 0) deps.showToast(said.join(' '));
  } catch (err) {
    deps.dropZone.setCancelHandler(null);
    if (preview) takeDownPreview(deps, preview);
    // The gzip and tar readers reject a cancelled open with the signal's AbortError.
    if (err instanceof LoadCancelledError || (controller.signal.aborted && (err as { name?: unknown } | null)?.name === 'AbortError')) {
      // A cancelled load is a quiet no-op — no error toast, nothing was added.
      showCancelled(deps);
      // A COPC open shows its panel before its first read; with no stream
      // behind it the panel comes down. A stream that was already open keeps its panel.
      if (!deps.getViewer().hasStreamingCloud) deps.abandonStreamingOpen?.();
    } else {
      // The toast shows a clear, categorised message; the raw error still
      // reaches the console for developers under ?debug=1.
      if (deps.debug) console.error('OpenLiDARViewer — load error', err);
      deps.dropZone.setError(describeLoadError(err), err instanceof LoadError ? err.report : undefined);
      // Tidy a streaming scan that appeared during this open and no other. One
      // that was already on screen belongs to the project, not to the
      // candidate, and closing it would destroy working state for a file that
      // never arrived.
      if (!hadStreamingOnEntry && deps.getViewer().hasStreamingCloud) deps.closeStreaming();
      // One that never attached showed only its panel; closing would also
      // clear the cards of a static scan that is still open.
      else if (!deps.getViewer().hasStreamingCloud) deps.abandonStreamingOpen?.();
    }
  } finally {
    // The preview came down with no scan in its place: say where its work is.
    const kept = [previewWork?.notice(), previewEnded ? clipOfEndedPreview(deps) : null].filter((s) => s);
    if (kept.length > 0) deps.showToast(kept.join(' '));
    releaseStoredScan(file, controller);
    deps.setLoading(false);
  }
}

/**
 * A clip box set on a preview is held for the file. A filter window set on a
 * preview that was the whole scene goes, so the next scan is not drawn through
 * it. A sample of the same file keeps both. Returns what to tell the user, or
 * null.
 */
function clipOfEndedPreview(deps: OpenScanDeps): string | null {
  const viewer = deps.getViewer();
  const kept = deps.layerService.releaseClip?.() ?? null;
  if (viewer.clouds().length === 0 && !viewer.hasStreamingCloud) deps.retireSceneState?.();
  return kept;
}

/** The saved-view list as the preview's work reads and restores it, when the store has those calls. */
function savedViewsOf(b: OpenScanDeps['bookmarks'] | undefined): HeavyLasBridgeDeps['savedViews'] {
  if (!b?.count || !b.get || !b.restore) return undefined;
  const { count, get, restore } = b;
  return { list: () => Array.from({ length: count() }, (_, i) => get(i)).filter((v) => v !== undefined), restore };
}

/** Give each view saved from here on the record of the scan it is made on (`StoredView.scan`). */
function recordScanOfViews(deps: OpenScanDeps): void {
  const viewer = deps.getViewer();
  const layer = (id: string | null | undefined): SessionLayerRecord | null => (id ? openLayerRecord(viewer, deps.layerIdentity, id) : null);
  deps.bookmarks.setScanResolver?.((layerId) => {
    if (layerId !== undefined) return layer(viewer.clouds().find((i) => deps.layerIdentity.stableIdFor(i) === layerId));
    if (viewer.streamingCloud) return openStreamScan(viewer.streamingCloud) ?? undefined;
    return deps.scans.activeId ? layer(deps.scans.activeId) : undefined;
  });
}

/** Hide the status for a cancelled open, saying so politely where supported. */
function showCancelled(deps: OpenScanDeps): void {
  if (deps.dropZone.setCancelled) deps.dropZone.setCancelled();
  else deps.dropZone.setProgress(null);
}

/**
 * Start the stand-in through its lazy chunk. Chunks that arrive before the
 * module lands are held and replayed in order; a dispose that lands first
 * drops them and never builds the layer.
 */
export function deferredPreviewCloud(
  viewer: PreviewCloudViewer,
  first: PreviewChunk,
  renderBudget: number,
  load: typeof loadPreviewCloud = loadPreviewCloud,
): PreviewCloudHandle {
  let inner: PreviewCloudHandle | null = null;
  let held: PreviewChunk[] | null = [first];
  void load().then(({ startPreviewCloud }) => {
    if (!held) return;
    const [head, ...rest] = held;
    held = null;
    inner = startPreviewCloud(viewer, head, renderBudget);
    for (const chunk of rest) inner.append(chunk);
  }).catch(() => { held = null; });
  return {
    append(chunk) {
      if (held) held.push(chunk);
      else inner?.append(chunk);
    },
    dispose() {
      held = null;
      inner?.dispose();
      inner = null;
    },
  };
}

/**
 * Remove a stand-in a load put up before it failed or was cancelled, and put
 * the empty state back when nothing else is on screen.
 */
function takeDownPreview(deps: OpenScanDeps, preview: PreviewCloudHandle): void {
  preview.dispose();
  const viewer = deps.getViewer();
  if (viewer.clouds().length === 0 && !viewer.hasStreamingCloud) deps.stage.showEmptyState();
}

/** What an attach needs to know about where its cloud came from. */
export interface AttachedCloudSource {
  /**
   * The file the cloud decoded from, retained so the Export panel can offer a
   * full-resolution re-decode. Null when no single file stands behind the
   * cloud: a tileset merges many separately fetched tiles, and there is no one
   * body to decode again.
   */
  readonly file: File | null;
  /** The cancel signal, checked once more before the commit boundary. */
  readonly signal: AbortSignal;
  /**
   * The stand-in on screen, with the camera already fitted to it. The commit
   * disposes it right after the add and keeps the pose rather than framing a
   * second time.
   */
  readonly preview?: PreviewCloudHandle | null;
  /** The source's content fingerprint, stamped on the cloud before its CRS resolves. */
  readonly sourceDigest?: Promise<string | null>;
  /** The answer to the replace question and the work it covers, when the open already asked it. */
  readonly replaced?: ReplaceDecision | null;
  /** Work placed on the preview this cloud replaces, held until it is placed on the cloud. */
  readonly previewWork?: HeldPreviewWork | null;
}

/**
 * Put a decoded cloud in the scene and bring the session up around it.
 *
 * Everything from the GPU attach to the last panel reveal, shared by every
 * static open rather than owned by the file path that happened to be written
 * first. The caller keeps the load flag, the progress surface and the error
 * classification; this owns what happens once a decode has produced a
 * LoadResult, including the commit boundary where Cancel is retired.
 *
 * Throws LoadCancelledError when the load was cancelled while the decode was
 * finishing, which is the caller's cue to leave the scene as it stood.
 *
 * Returns what to tell the user about work placed on a replaced stream after
 * the replace question, or null.
 */
export async function attachStaticCloud(
  result: LoadResult,
  source: AttachedCloudSource,
  deps: OpenScanDeps,
): Promise<string | null> {
  const viewer = deps.getViewer();
  await viewer.ready;

  // NB: static layers are ADDITIVE — dropping/opening a second scan keeps the
  // first as a separate layer (the LAYERS panel lists each with its own ✕ to
  // free it). We deliberately do NOT clear prior static clouds here: an
  // earlier "free the previous scan on re-open" optimisation mistook the
  // retained layer for a leak and silently broke multi-scan loading. GPU for
  // multiple layers is intended; the user releases a layer via its ✕, which
  // routes through removeCloud() and frees the same buffers. (Streaming opens
  // remain exclusive and still call clearOpenStaticLayers below.)

  // The card describes the scan opened before this one; this scan raises its own.
  deps.hideProjectCard?.();
  deps.dropZone.setProgress(formatProgress({ stage: 'uploading' }), undefined, { stage: 'uploading', steps: LOAD_STAGES });
  // The content fingerprint was hashed while the file decoded. It is awaited
  // after the "Preparing display" line is written, so a slow digest never
  // holds the decode's last line on screen ahead of the attach.
  if (source.sourceDigest) result.cloud.sourceDigest = (await source.sourceDigest) ?? null;
  // PAINT YIELD. Without it, everything from here to the progress teardown
  // runs in ONE task: the "Preparing display" and "Rendering" lines were written and
  // cleared without the browser ever painting them, and the user watched the
  // last decode line freeze through the whole GPU attach. `setTimeout`, not
  // `requestAnimationFrame`, which resumes inside the same frame's rendering
  // steps and so still lands before paint (same reason as
  // terrainAnalysisRunner's pre-compute yield). The yield goes BEFORE
  // `hideEmptyState` so the frame it buys shows the empty state the user is
  // already looking at, not a blank stage with no cloud in it yet.
  await new Promise((resolve) => setTimeout(resolve, 0));
  // A project imported before this scan opened may hold its credit.
  // An editable copy keeps the credit of the scan it was made from.
  adoptMemoryCopy(result.cloud, source.file);
  applyImportedCredits([result.cloud]);
  // A static load replaces any open streaming scan once the replacement
  // exists. A failed or cancelled parse above leaves the current scene as it
  // stood. The abort check sits AHEAD of the first scene change
  // because the yield above is a real task boundary: a Cancel click queued
  // during the decode's tail is dispatched inside it, and hiding the empty
  // state on the way out of a cancelled load would strand the user on a blank
  // stage (nothing outside `resetToEmptyState` puts it back).
  if (source.signal.aborted) throw new LoadCancelledError();
  const uploadStartedAt = performance.now();
  // The add runs while any stream is attached. An allocation failure
  // throws here with the stream, the active scan, the measurements, the
  // annotations and the camera as they were, and openScan's catch reports it
  // over the scene the user has. For this one call the stream's resident
  // nodes and the new cloud are both in memory; the stream's point budget
  // caps that overlap.
  // A static scan opened over a stream replaces it, and its measurements and
  // annotations belong to the stream: ask before they are lost. With static
  // layers beside the stream only the stream's work is at risk, so the
  // question counts that work alone and Replace removes only what it counted.
  const staticOwners = staticOwnersOf(viewer.clouds(), (cloudId) => deps.layerIdentity.stableIdFor(cloudId));
  const beside = viewer.clouds().length > 0;
  const scope = beside ? staticWorkScope(viewer, staticOwners) : undefined;
  const ask = async (): Promise<ReplaceDecision> => {
    const seen = workInScene(viewer, deps.bookmarks);
    return { outcome: (await deps.replaceGuard?.({ kind: 'scan', name: result.cloud.name, ...(scope ? { scope } : {}) })) ?? 'none', name: result.cloud.name, seen, replacesScene: true, ...(beside ? { beside: staticOwners } : {}) };
  };
  const replaced = !viewer.hasStreamingCloud ? null : source.replaced ?? (await ask());
  // A Cancel clicked while the question settled (a snapshot or a session save
  // runs after Replace is chosen) stops the open before the scene changes.
  if (replaced?.outcome === 'cancel' || source.signal.aborted) throw new LoadCancelledError();
  // A layer can have been removed while the question settled.
  const prior = viewer.clouds();
  const recommended = recommendColorMode(result.cloud); // coloured once, in this mode (see below)
  readSessionEdits();
  const id = viewer.addCloud(result.cloud, recommended.mode);
  source.preview?.dispose();
  let later: string | null = null, noteStays = false;
  if (viewer.hasStreamingCloud) {
    // addCloud sized walk speed, clip planes, point attenuation and the orbit
    // pivot over the stream as well. Close the stream, then size them again
    // for the static clouds that remain.
    deps.closeStreaming();
    // A stream that was the whole scene is replaced, and its clip box and
    // filters go with it; static layers beside it keep theirs. Work on it, and
    // work an Undo brings back, names no scan and is not work of the scan that
    // opens.
    const scene = { bookmarks: deps.bookmarks, refreshViewsUI: () => deps.inspector.setViews(deps.bookmarks.names()), retireSceneState: deps.retireSceneState, dropLasso: deps.getStreamingDeps().dropLasso };
    if (replaced?.beside) {
      later = settleStreamBeside(viewer, replaced, prior.map((cloudId) => deps.layerIdentity.stableIdFor(cloudId)), scene);
      noteStays = prior.length === 0 && noteSince(viewer.annotate, replaced.seen);
    } else if (replaced) {
      noteStays = settleReplacedWork({ getViewer: () => viewer, ...scene, showToast: (m) => { later = m; } }, replaced);
    }
    // A clip box on that stream is held for its file when a layer beside it stays.
    later = [later, deps.layerService.releaseClip?.()].filter((s) => s).join(' ') || null;
    viewer.reconfigureForClouds();
  }
  deps.stage.hideEmptyState();
  // COMMIT BOUNDARY. The cloud is in the scene and nothing below rolls that
  // back, so cancelling is no longer a thing this load can honour: retire the
  // control rather than leave a button that would abandon a half-revealed
  // scan with no layer row and no Close. Retiring it here also closes the
  // window the second paint yield would otherwise open. Idempotent with the
  // teardown's own clear.
  deps.dropZone.setCancelHandler(null);
  const gpuUploadMs = performance.now() - uploadStartedAt;
  deps.scans.setActive(id);
  // Bind this cloud to a stable, name-independent identity from its SOURCE
  // facts (declared count + tolerant extents + CRS), so ownership survives a
  // rename, a duplicate filename, and a reopen at a different stride; then wire
  // the work stores — once — so new measurements/annotations record their
  // owning layer as soon as a second layer joins. Additive: a single-layer
  // scene keeps its exact byte shape, because the provider returns no owner.
  deps.layerIdentity.bindOnLoad(id, { ...scanFactsFromStatic(result.cloud), origin: result.cloud.sourceOrigin }, result.cloud.name, prior);
  deps.layerIdentity.ensureStoresWired(
    [viewer.measure, viewer.annotate],
    () => deps.scans.activeId,
    () => viewer.clouds().length,
  );
  // Measurements placed while one layer was open belong to that layer. Record
  // it now, before the active layer changes, so their export does not borrow
  // this one's frame.
  const soleId = prior.length === 1 ? deps.layerIdentity.stableIdFor(prior[0]!) : null;
  if (soleId) { viewer.measure.claimUnowned(soleId); viewer.annotate.claimUnowned(soleId); }
  // Each picked point, and each note, records the layer it landed on, once two
  // layers are open. The stream of a large LAS or LAZ counts as one, and a pick
  // on its preview is always recorded: that work moves when the preview ends.
  const layerOf = (c: unknown): string | null => {
    const open = viewer.clouds();
    const stream = streamRecordOf(c);
    if (stream) return open.length > 0 || isPreviewRecord((c as { id: string }).id) ? stream.layerId : null;
    return open.length > (streamRecordOf(viewer.streamingCloud) ? 0 : 1) ? deps.layerIdentity.stableIdFor(open.find((i) => viewer.getCloud(i) === c) ?? '') : null;
  };
  viewer.measure.setLayerResolver(layerOf, (c) => pickedScanId(viewer, (i) => deps.layerIdentity.stableIdFor(i), c));
  viewer.layerSourceId = (c) => deps.layerIdentity.stableIdFor(viewer.clouds().find((i) => viewer.getCloud(i) === c) ?? '');
  viewer.annotate.setLayerResolver(layerOf);
  viewer.annotate.setLayerPresence((c) => pickedScanIsOpen(viewer, c));
  // A freshly opened scan has no terrain analysis yet — drop any prior grid so
  // the Coverage colour chip starts disabled until this scan is analysed.
  viewer.setCoverageGrid(null);
  deps.inspector.setCoverageAvailable(false);
  // Retain the source file + whether the display cloud was reduced, so the
  // Export panel can offer a full-resolution re-decode.
  if (source.file) { deps.rememberSourceFile(id, source.file); rememberCloudFile(result.cloud, source.file, sourcePositions(result.cloud)); holdCloudStorage(result.cloud); prefetchDigestWhenIdle(result.cloud); }
  deps.rememberReduced(id, result.downsampled);
  // Local-first counter — categorical source format only; never the file name.
  try { recordUsage('scan-open', result.cloud.sourceFormat); }
  catch (err) { if (deps.debug) console.warn('[usage] recordUsage threw', err); }
  // Provenance fingerprint — pure metadata classification, surfaced in
  // the Inspector's "Provenance" section. Wrapped because a malformed
  // input shape would have aborted the rest of the post-load setup
  // (including the navBar reveal further down).
  try { deps.inspectorCards.refreshProvenance(result.cloud, id); }
  catch (err) { if (deps.debug) console.warn('[provenance] refreshProvenance threw', err); }
  // CRS — detected from the loaded cloud's metadata, merged with any
  // persisted user override. Wrapped because a malformed cloud
  // shape shouldn't break the rest of the load.
  try { deps.crsCoordinator.refreshCrsForStaticCloud(result.cloud); }
  catch (err) { if (deps.debug) console.warn('[crs] refreshCrsForStaticCloud threw', err); }

  // Only a fresh project resets saved work; an additive open keeps the layer
  // that is still on screen. tests/additiveOpenKeepsWork.test.ts pins this.
  // A session imported before any scan was open is applied again after the
  // pause, matched and rebased onto this scan, so its restored work is not cleared.
  // The reset runs before the pause below, in the task that put the scan in
  // the scene: a key pressed while the scan appears is handled in that pause,
  // and a view it saves belongs to this scan.
  const freshProject = shouldResetSavedWork(viewer.clouds().length);
  if (freshProject && !pendingSessionWaits()) { deps.bookmarks.clear(); if (!noteStays) viewer.annotate.reset(); }
  deps.dropZone.setProgress(formatProgress({ stage: 'rendering' }), undefined, { stage: 'rendering', steps: LOAD_STAGES });
  // Second paint yield, same reason as the one above the GPU attach: framing
  // and the first colour pass are synchronous, so "Rendering" needs a frame
  // to reach the screen. No abort check here on purpose. This is past the
  // commit boundary, where Cancel was retired: throwing would leave the cloud
  // in the scene with the reveal below unrun, so there would be no layer row
  // to remove it by and no Close in the dock.
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Close scan, live while a second scan opens, can take this one down in that pause.
  if (!viewer.clouds().includes(id)) throw new LoadCancelledError();
  const renderStartedAt = performance.now();
  // A freshly opened scan starts in the orbit overview, then glides in.
  viewer.setMode('orbit');
  if (!source.preview) viewer.frameAll();
  // Framing is synchronous and draws nothing; the first drawn frame is
  // measured separately, one animation frame after the loop next renders.
  const framingMs = performance.now() - renderStartedAt;
  const firstDraw = deps.debug || deps.benchmark ? timeToNextDraw(renderStartedAt) : undefined;

  // Colour the fresh scan by the mode its attributes best support (RGB →
  // classification → intensity → elevation), gated so it never picks a mode
  // the cloud can't render, nor an RGB array too uniform to read. The rail
  // syncs off `mode` below, so this seam keeps render and chips in step.
  const mode = recommended.mode;
  deps.setCurrentColorMode(mode);
  viewer.setColorMode(id, mode);
  noteOpeningMode(result.cloud, mode);

  // ── CRITICAL UI REVEAL — runs BEFORE any inspector / module setup ────
  // The dock backend indicator + NavBar (Orbit/Walk/Fly mode switcher
  // + speed slider) must reveal even if a downstream inspector call
  // throws. Without this ordering, a failure in `runModules` or
  // `inspector.setReport` left the user with a rendered scan they
  // couldn't navigate around, and the backend indicator stuck at
  // "initialising…". Critical reveal first, decorations second.
  deps.dock.setBackend(viewer.activeBackend());
  // Reveal the dock at attach. It stays hidden
  // through the empty state so eight dimmed tools don't clutter the
  // primary CTA on mobile.
  deps.dock.setEmpty(false);
  deps.inspector.setEmpty(false);
  deps.dock.setMeasureEnabled(true);
  deps.dock.setInspectEnabled(true);
  deps.dock.setProbeEnabled(true);
  deps.dock.setAnnotateEnabled(true);
  deps.dock.setCloseEnabled(true);
  deps.dock.setShareEnabled?.(true); // a file-opened scan is what a view link restores onto
  deps.navBar.element.classList.remove('olv-hidden');
  deps.navBar.setMode('orbit');
  deps.navBar.flashHelp();
  document.body.classList.add('olv-has-scan');
  if (deps.isPhone()) deps.navBar.flashTouchHint();
  else deps.navBar.flashFirstUseHint();

  // The waiting session stays marked through the pause above, so a session save
  // made in it is refused like one made before the scan was opened.
  const pendingSession = takePendingSessionRestore();
  // Its place in the order of session imports, so one the user makes meanwhile wins.
  const reapplySince = sessionRestoreSince();
  // Placed once the layer has its place in the project frame. A waiting session
  // clears the scene while it is applied, so the work follows it.
  const placePreviewWork = (): void => {
    if (!source.previewWork || !viewer.clouds().includes(id)) return;
    const shared = viewer.layerProjectOffset?.(id) ?? null;
    source.previewWork.placeOn({
      layerId: deps.layerIdentity.stableIdFor(id),
      origin: terrainExportOrigin(result.cloud.sourceOrigin, shared),
      frame: shared || viewer.clouds().length > 1 ? 'project' : 'source-local',
      scan: openLayerRecord(viewer, deps.layerIdentity, id),
    });
    deps.refreshAnnotationPanel();
  };
  deps.refreshAnnotationPanel();

  // ── Inspector setup — wrapped in defensive try/catches so a single
  //    failing analysis module or inspector call can't abort the rest.
  //    Each isolated block restores its own slice; the navigation
  //    above remains usable even if every block below fails.
  try {
    // The Layers chip names the FILE, so it shows the file total (the same
    // count DETAIL renders as "loaded / total"), not the strided display
    // subset — consistent with the Scan Report's file-scale Point Count.
    const layerCount = layerChipCount(result.originalPointCount, result.cloud.pointCount);
    // The stable id rides along so the Layers panel can persist a group's
    // membership under an identity that still names this scan next session;
    // a layer the registry refused a binding carries null and is left out.
    deps.inspector.addCloud(id, result.cloud.name, layerCount, result.cloud.metadata?.crs?.name ?? null, deps.layerIdentity.stableIdFor(id));
    deps.setLayerVisible(id, true);
    deps.layerService.refreshCrsFlags();
    // The reason travels with the mode so the rail can say why a scan opened
    // in it (e.g. Class passed over on a barely-classified tile).
    deps.inspector.setColorModes(availableModes(result.cloud), mode, recommended.reason);
    deps.inspector.setDetail(result.cloud.pointCount, result.originalPointCount);
    deps.inspector.setElevationExtent(viewer.elevationExtent());
    deps.inspector.setIntensityExtent(viewer.intensityExtent());
    deps.inspectorCards.refreshDatasetIntelligenceFromStaticCloud(result.cloud);
    // v0.5.7 capability-driven card: derive the display profile from the
    // loaded scan and surface the declared-by-the-file provenance (E57 olv:
    // block, headline) + hide the CRS section for local-frame scans. Loaded
    // lazily (via lazyChunks) so displayProfile + scanCapability stay out of
    // the eager startup shell / index bundle budget. Additive; a no-op on the
    // geo path.
    {
      const profileCloud = result.cloud;
      const targetId = id;
      void deps.loadApplyDisplayProfile()
        .then(({ applyDisplayProfile }) => {
          if (deps.scans.activeId !== targetId) return; // scan changed while we waited
          applyDisplayProfile(profileCloud, deps.inspector);
        })
        // The card is additive and no-op on absence; a chunk-load or
        // derivation failure must not surface as an unhandled rejection (the
        // enclosing try/catch is synchronous and won't catch this promise).
        .catch((err) => {
          if (deps.debug) console.warn('[inspector] display-profile card threw', err);
        });
    }
  } catch (err) {
    if (deps.debug) console.warn('[inspector] cloud + details setup threw', err);
  }
  if (!pendingSession) placePreviewWork();
  // Scan Report — deferred off the attach path (v0.5.3). The health-check
  // module walks EVERY point several times (duplicate-point set, median/MAD
  // sorts, outlier + finite scans): ~3 s of the attach long-task on a
  // multi-million-point cloud, blocking first paint and first input after
  // "rendering…" clears. Run it when the main thread goes idle instead —
  // the report card fills in a beat later, navigation is live immediately.
  // The cloud-id guard drops the stale result if the user swapped scans
  // before idle arrived or mid-run (the run yields between checks and modules).
  {
    const reportForId = id;
    const fillReport = (): void => {
      if (deps.scans.activeId !== reportForId) return; // scan changed while we waited
      try {
        deps.inspector.setReport(deps.runModules(result.cloud, deps.currentClassScope(result.cloud), () => deps.scans.activeId === reportForId));
      } catch (err) {
        if (deps.debug) console.warn('[inspector] runModules + setReport threw', err);
      }
    };
    type RIC = (cb: () => void, opts?: { timeout?: number }) => number;
    const rIC = (window as unknown as { requestIdleCallback?: RIC }).requestIdleCallback;
    if (typeof rIC === 'function') rIC(fillReport, { timeout: 1500 });
    else setTimeout(fillReport, 200);
  }
  try {
    // The list shows what is stored: an additive open keeps the saved views,
    // and a fresh project cleared them above.
    deps.inspector.setViews(deps.bookmarks.names());
  } catch (err) {
    if (deps.debug) console.warn('[inspector] setViews threw', err);
  }
  // Visual Export Studio — a scan is now loaded; turn on the image-
  // export buttons so the user can capture it. Pre-warm the lazy Studio
  // chunk in the background so the first export click feels instant
  // instead of waiting on the ~7 KB gzip fetch + parse. Pure fire-and-
  // forget; we don't await the result.
  try {
    deps.exportPanel.setImageExportEnabled(true);
    // Per-mode gating — disable buttons whose mode the loaded cloud can't
    // satisfy (Normal map on a LAZ, etc.) so the user sees the constraint
    // before clicking rather than as a post-click error toast.
    deps.exportPanel.setImageExportAvailability(viewer.availableImageExportModes());
  } catch (err) {
    if (deps.debug) console.warn('[inspector] setImageExportEnabled threw', err);
  }
  deps.prewarmExportStudio();

  // A share link, if one opened this page, restores its view onto this scan.
  const pending = deps.getPendingShareState();
  if (pending) {
    try {
      deps.applyShareState(pending, result.cloud);
    } catch (err) {
      if (deps.debug) console.warn('[share] applyShareState threw', err);
    }
    deps.clearPendingShareState();
  }

  // The waiting session is matched against this scan and rebased once. On a
  // refusal its toast says why, and the work restored in the session's own
  // frame is removed rather than left misplaced on this scan. A session the
  // user imported meanwhile owns the scene, so nothing is cleared.
  // The scan is usable while the session is checked: work the user places
  // meanwhile is theirs, so a refusal removes only what the session restored.
  if (pendingSession && freshProject) {
    const restoredM = new Set(viewer.measure.getMeasurements().map((m) => m.id));
    const restoredA = new Set(viewer.annotate.getAnnotations().map((a) => a.id));
    const listed = savedViewsOf(deps.bookmarks);
    const restoredV = new Set(listed?.list());
    const asOpened = deps.captureViewState?.();
    void deps.importSession(pendingSession, { reapply: true, since: reapplySince, ...(listed ? { sessionViews: restoredV } : {}) }).then((ok) => {
      if (ok !== false || deps.scans.activeId !== id || sessionRestoreOvertaken(reapplySince)) return;
      const placedSince = viewer.measure.drafting || viewer.measure.getMeasurements().some((m) => !restoredM.has(m.id))
        || viewer.annotate.getAnnotations().some((a) => !restoredA.has(a.id));
      if (placedSince) {
        for (const m of restoredM) viewer.measure.removeMeasurement(m);
        for (const a of restoredA) viewer.annotate.remove(a);
        // The removed annotations were in the session's frame: no undo brings them back.
        viewer.annotate.resetHistory();
      } else {
        viewer.measure.reset(); viewer.annotate.reset();
      }
      if (listed) listed.restore(listed.list().filter((v) => !restoredV.has(v)));
      else deps.bookmarks.clear();
      deps.inspector.setViews(deps.bookmarks.names());
      const userSet = clipAndFiltersSince(asOpened, deps.captureViewState?.());
      // A clip box set on this scan, or on its preview, is not the session's.
      const putClipBack = deps.layerService.keepClip?.();
      deps.retireSceneState?.();
      putClipBack?.();
      // That also hid the Clip panel and the filter ranges, and the scan is open.
      deps.showClipPanel?.();
      deps.inspector.setElevationExtent(viewer.elevationExtent());
      deps.inspector.setIntensityExtent(viewer.intensityExtent());
      if (userSet) deps.applyViewState?.(userSet);
      deps.refreshAnnotationPanel();
    }).then(placePreviewWork, placePreviewWork).then(() => {
      // Work held for this scan from elsewhere is not in that session's file.
      if (sessionWorkWaits() && deps.scans.activeId === id) void deps.restoreHeldWork?.(id);
    });
  }

  // A session refused because another scan was open is offered to this one,
  // alone or beside others, through the same import and match a dropped
  // session meets: it applies here only if this is its scan.
  const offered = pendingSession ? null : offerSessionAwaitingScan(deps.importSession);

  // Work an earlier import held because its scan was not open is placed on
  // this scan when it maps to it. A waiting session is applied first, and does
  // not hold all of it.
  if (!pendingSession && sessionWorkWaits()) {
    if (offered) void offered.then(() => { if (sessionWorkWaits()) void deps.restoreHeldWork?.(id); });
    else void deps.restoreHeldWork?.(id);
  }

  // The render-quality controls reflect the viewer's state — EDL defaults
  // depend on the GPU backend, known only once `viewer.ready` resolved.
  try {
    deps.inspector.syncRendering({
      pointSize: viewer.pointSize,
      edlEnabled: viewer.edlEnabled,
      edlStrength: viewer.edlStrength,
      pointSizeMode: viewer.pointSizeMode,
      antialiasing: viewer.antialiasing,
      twoFingerTwistEnabled: viewer.twoFingerTwistEnabled,
  splatMode: viewer.splatMode,
  labelOverlayCap: labelOverlayCap(),
    });
  } catch (err) {
    if (deps.debug) console.warn('[inspector] syncRendering threw', err);
  }

  // Reveal the Analyse panel now there's a scan to analyse. v0.4.0.
  deps.revealAnalysePanel(result.cloud.name);

  // Instant analysis-on-drop — surface the most relevant analysis one click
  // away (terrain / volume / floor plan / before-after), nothing uploaded.
  // Skipped in bare/embedded mode, which has no panels to drive.
  if (!deps.bareMode) deps.showInstantAnswer(result.cloud.name);

  // Classification legend (v0.4.1) — populate from the cloud's per-point
  // class buffer when present, then show. A scan with no classification
  // channel renders the panel's empty state. DISPLAY-ONLY; the all-visible
  // default mask is applied so nothing is hidden on load.
  try {
    // Counts come from the points actually loaded, so hand the legend the
    // loaded-versus-declared basis: a strided load labels them as a sample.
    deps.refreshClassLegend(result.cloud.classification, { ...classCountSampleOf(result.cloud), scan: id }, legendProvenance(result.cloud));
  } catch (err) {
    if (deps.debug) console.warn('[class-legend] refresh threw', err);
  }

  // Developer diagnostics — the merged telemetry feeds the debug console
  // block, the performance overlay, and (under ?benchmark=1) a benchmark.
  // The formatters ride their own chunk; a normal session never loads them.
  if ((deps.debug || deps.benchmark) && result.telemetry) {
    const telemetry = { ...result.telemetry, gpuUploadMs, framingMs };
    const cloud = result.cloud;
    void loadLoadDiagnostics().then((m) => m.reportLoadDiagnostics(deps, cloud, telemetry, firstDraw));
  }
  deps.dropZone.setCancelHandler(null);
  const settled = finishLoad(deps);
  // The "Project ready" card shares the top-centre lane with the load toast,
  // so it is raised once the toast has settled away. A newer load that took
  // the toast over during the settle drops this card, and so does a picking
  // tool armed meanwhile: arming one hides the card, so that tool keeps the lane.
  if (!deps.bareMode) {
    const { cloud, originalPointCount } = result;
    announceProjectReady(cloud.name, cloud.pointCount, originalPointCount);
    void settled.then((done) => {
      const v = deps.getViewer();
      const armed = v.measureMode || v.inspectMode || v.probeMode || v.annotateMode;
      if (done && !armed) deps.showProjectCard(cloud, originalPointCount);
    });
  }
  return later;
}

/**
 * A load that succeeded: let the toast's busy scan settle before it hides.
 * Resolves `true` once the toast has left the lane, `false` if a later state
 * change took it over first.
 */
function finishLoad(deps: Pick<OpenScanDeps, 'dropZone'>): Promise<boolean> {
  if (deps.dropZone.finish) return deps.dropZone.finish();
  deps.dropZone.setProgress(null);
  return Promise.resolve(true);
}
