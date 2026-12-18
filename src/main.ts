import { autoloadRefusal, parseEmbedConfig } from './ui/embedConfig'; // First: it imports the frame guard, so a page framed by an untrusted site gets a notice and the app does not start.
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import './styles';
import type { Viewer } from './render/Viewer';
import { floorPlanPositions } from './app/floorPlanPositions';
import { isMobileDevice, isTouchFirstDevice } from './ui/isMobileDevice';
import { Stage, UrlFieldMessage } from './ui/Stage';
import { DropZone } from './ui/DropZone';
import { Inspector } from './ui/Inspector';
import { ThemeToggle } from './ui/ThemeToggle';
import { mountHeaderControls, mountQualityControl } from './ui/headerControls';
import { ToolDock } from './ui/toolDock';
import { revealStreamingScanChrome } from './ui/streamingScanReveal';
import { createCompassController } from './ui/compassController';
import { NavBar } from './ui/NavBar';
import { createNavBarWiring } from './ui/navBarWiring';
import { ProjectCard } from './ui/ProjectCard';
import {
  wireMeasureBarClearance, appToast } from './ui/panelChrome';
import {
  applyTheme,
  readPersistedTheme,
  writePersistedTheme,
  isKnownThemeName, normalizeThemeName,
  type ThemeName,
} from './ui/themes';
import type { ShortcutSheet } from './ui/ShortcutSheet';
import type { TourHandle } from './ui/onboarding/bootTour';
import { createTourLauncher } from './app/tourLauncher';
import { actionsForLayout, findDuplicateIds, type Action } from './ui/actionRegistry';
import { runSceneTool, type SceneTool } from './app/toggleTool';
import type { SessionIoDeps } from './app/sessionIo';
import type { SessionSnapshotDeps } from './app/sessionSnapshot';
import { openScan, clearPendingSessionRestore, heldSessionClassChanges, heldSessionWork, heldWorkRecovery, sessionSaveRefusal, snapshotRefusal, sourceDigestReady, type OpenScanDeps } from './app/openScan';
import { compareLoadedLayers as runCompareLoadedLayers, compareSuggestionAllowed, refreshCompareRefusal } from './app/compareExport';
import {
  openStreamingCopc as runOpenStreamingCopc,
  handleRemoteEpt as runHandleRemoteEpt,
  isEptUrl, isTilesetEntryUrl, isAbortError, linkAbortSignals,
  publishStreamingDetail,
  type OpenStreamingDeps,
} from './app/openStreaming';
import {
  generateReportPdf as runGenerateReportPdf, runReportExport, ownershipOf, ownershipViewOf, handOverLayerWork,
  exportGeoContext as runExportGeoContext,
  type GeoExportContext,
  type ReportExportDeps,
} from './app/reportExport';
import { WorkflowController, WORKFLOW_RECORDER_ENABLED, createWorkflowRecording } from './ui/WorkflowController';
import type { WorkflowConfigPanel } from './ui/WorkflowConfigPanel';
import { RecommendedViewChip } from './ui/RecommendedViewChip';
import { recommendCameraPreset, flatnessFromBounds, describeProjectSize } from './render/camera/recommendView';
import type { WorkflowEvent } from './render/workflow/workflowRecorder';
import { matchesShortcut } from './render/workflow/workflowConfig';
import { LassoVolumeTool, armLasso, disarmLasso, type LassoArmingDeps, disarmReclassifyOffPage, toolModeChanged, lassoPendingSave, showLassoResult, toggleLasso, rearmLasso, simplifyLasso, lassoEmptyReasonText, lassoShapeProblemText, lassoPillLabel, type LassoPendingSave } from './ui/LassoVolumeTool';
import {
  downloadBytes as downloadFileBytes, downloadSpreadsheetCsv, downloadText,
} from './io/download';
import { noteEdit, withSuppressed } from './ui/undoRouter';
// The Measurements panel is lazy-mounted on the first scan load (never in the
// empty-state shell); its whole mount lifecycle lives in `measurePanelMount.ts`,
// which pulls the panel class through `loadMeasurePanel()` inside `ensure()`.
import { clearJobDetails, createMeasurePanelMount, createAnalyseProfileVisibility, mountClip, leaveClipPage, sheetAnnotations, sheetMeasurements, verticalUnitDeclared } from './app/measurePanelMount';
import { createProcessStudioFromShell, productsMadeByRun } from './app/processStudioMount';
import { readTerrainComputePath } from './app/terrainComputePath';
import { lazyCoordinateHud } from './app/coordinateHudLazy';
import { ICON_LASSO } from './render/measure/measureIcons';
// Workflow presets (v0.4.5) — pure table + matcher; applied through the
// Viewer's existing setters in the Inspector callback below.
import { AnnotationPanel } from './ui/AnnotationPanel';
// AnalysePanel is lazy-mounted on first scan load (v0.6 P1): only the TYPE is
// imported here (erased at compile time — pulls nothing into the shell), and the
// class itself arrives through `loadAnalysePanel()` (see lazyChunks import below)
// inside `ensureAnalysePanel()`.
import type { AnalysePanel } from './ui/AnalysePanel';
import { ClassLegendPanel } from './ui/ClassLegendPanel';
import type { ReclassifyUi } from './ui/reclassifyUi';
import { countClasses } from './render/class/classHistogram';
import { activeClassesHandEdited, activeScanHasClassEdits, afterClassEdit, seedClassLegend, editedStaticLayerNames, layerRemovalClassEditsLine, legendProvenance, classEditEndsLabRuns, noteClassificationEdited, noteClassEditOnPanel, noteFrameChangeOnPanel, staticClassEditWork, wireFrameChange } from './app/classLegendRefresh';
import type { ClassifyActionsDeps } from './app/classifyActions';
import { basisStreamOf, buildExportHealth, densityStoryFields, footprintAreaM2, storyClassification, storyCoverageFields, streamIsReducedView, type ScanStoryInputs } from './intelligence/scanStory';
import { fullScope, scopeFrom, scopeStamp, type ClassScope } from './render/class/classScope';
import { classificationLabel } from './render/pointInfo';
// ObjectPanel is lazy-mounted on first scan load (v0.6 P1, step 2): only the
// TYPE is imported here (erased at compile time — pulls nothing into the shell),
// and the class itself arrives through `loadObjectPanel()` (see lazyChunks import
// above) inside `ensureObjectPanel()`.
import type { ObjectPanel } from './ui/ObjectPanel';
import type { MobileSheet } from './ui/MobileSheet';
import type { WorkspaceMode } from './ui/workspace/DesktopWorkspace';
import type { WorkspaceShell } from './app/workspace/workspaceShell';
import { createScanRouteCoordinator, routeUnitFrame, reportScanLeftOut, type SpaceExportContext } from './app/scanRouteCoordinator';
import { TERRAIN_METRIC_VERSION } from './terrain/datasetIntelligence';
import { ExportPanel, exportClassFacts, exportLayerHooks, pointExportRefusalOf, streamedFileHeld } from './ui/ExportPanel';
import { lonLatMapContext, declaredLocalFrameName } from './export/lonLatMapper';
import { runFindingsExport, measurementGeoJsonButton, writeScanScopedExport, spaceContextStillCurrent, SPACE_CONTEXT_MOVED, SESSION_EXPORT_SCAN_CHANGED_REFUSAL, sessionSavedNotice, sessionSavedWorkFromText } from './export/exportScanIdentity';
import {
  crsIsKnown, georefKnown,
  exportScanFootprintKml,
  exportSiteKml,
  scanFootprintStatus,
  siteKmlStatus,
  type KmlActionDeps,
} from './app/kmlActions';
import { makeExportCrsResolver, makeStreamingCrsResolver, resolvedExportCrs } from './app/exportCrsResolver';
import { createInspectorVisualCoordinator } from './app/inspectorVisualCoordinator';
import type { MeasurementExportActionDeps } from './app/measurementExportActions';
import { exportImageAction, runPointExport } from './app/exportImageAction';
// Two-epoch change detection is loaded on demand (it pulls the terrain
// ground-filter + rasteriser): see compareLoadedLayers' dynamic import.
import { planInstantAnswer, sameSourcePair } from './intelligence/instantAnswer';
import { decodeFull } from './convert/decodeFull';
import { chunkFailureNote, createHelpOverlayLazy, createLazySingleton, createLazySurfaceLoader, buttonLazyTrigger, dialogOpen, retryableOnce, mountPanelOnce } from './app/helpOverlayLazy';
import {
  buildViewerKeyBindings,
  installKeyDispatch, endSpaceHold, undoLastEdit, redoLastEdit, deleteSelectedAnnotation, type EditHistoryDeps,
  type GlobalActionHandlers,
  type KeyBindingDeps,
  workflowChordConflict,
} from './ui/keyBindings';
import { LoadCancelledError, LoadError, warmParseWorker } from './io/loadFile';
import { LocalFileSource } from './io/LocalFileSource';
import { deviceCaps } from './render/deviceProfile';
// `startEmbedBridge` is only wired in `?embed=1` mode.
// Lazy-loaded so the bridge code never enters the bundle for the typical
// non-iframe page load (the dominant traffic pattern).
import { encodeShareState, decodeShareState } from './io/shareState';
import type { ShareState } from './io/shareState';
// The diagnostics runtime (DebugOverlay + streamingBenchmark + the
// instrumented range source) loads only when `?debug=1` or `?benchmark=1`
// is set — see `loadDiagnostics()` below. The types stay reachable for the
// variable annotations.
import type { StreamingBenchmark } from './render/streaming/streamingBenchmark';
import type { DebugOverlay, StreamingDebugStats } from './ui/DebugOverlay';
// Type-only: the overlay itself rides a lazy chunk (loadColorbarOverlay).
import type { ColorbarOverlay } from './ui/ColorbarOverlay';
import { estimateDecodedBytes, estimateGpuBytes } from './render/streaming/streamingBudget';
import { streamedSpectral, streamingHasGpsTime } from './render/streaming/StreamingSource';
import { activeSpatialUpAxis, layerUpFrameOf, reexpressElevationFilter } from './app/layerUpFrames';
// The PLY/OBJ/XYZ/CSV encoders load on first export (`loadExporters`).
// Only the tiny file-router predicate is eager; the (large) serializer/parser
// is dynamically imported in exportSession/importSession so it stays off the
// initial bundle.
// The view-state seam is eager but weightless: pure capture/apply
// orchestration with type-only imports (no session parser, no three.js), so
// saveCurrentView/applyView can run synchronously from a keystroke while the
// ordering contract (camera LAST) stays unit-testable outside this bootstrap.
import type { ViewStateBundle } from './io/viewState';
import { createViewStateCoordinator, saveViewWithNotice } from './app/viewStateCoordinator';
import { loadPrefs, savePrefs, labelOverlayCap, setLabelOverlayCap } from './prefs';
import { applyNavPrefsChange, navigationPrefs, restoreNavPrefs } from './render/navPrefsWiring';
import { makeNavPaletteActions } from './app/navPaletteActions';
import type { AnalysisRow, RunOptions } from './analysis/ModuleApi';
import {
  availableModes,
  defaultMode,
  colorblindSafeClasses,
} from './render/colorModes';
import type { ColorMode } from './render/colorModes';
import type { PointCloud } from './model/PointCloud';
import { validateRemoteCopcUrl } from './io/range/RangeSource';
import type { RangeSource } from './io/range/RangeSource';
import type { CopcWorkerClient } from './io/copc/worker/copcWorkerClient';
import type { EptLaszipWorkerClient } from './io/ept/worker/eptLaszipWorkerClient';
import type { StreamingPanel } from './ui/StreamingPanel';
import { createStreamingUiCoordinator } from './app/streamingUiCoordinator';
// The COPC/streaming `import()` split points live in `lazyChunks.ts` — a
// module excluded from the live-build source-transform so Vite can still see the
// dynamic-import specifiers and emit the chunks (see lazyChunks.ts).
import {
  loadStreamingPointCloud, loadStoreJanitor,
  loadCopcWorkerClient,
  loadEptLaszipWorkerClient,
  loadTestSeamMount,
  loadStreamingColors,
  loadLocalFileRangeSource,
  loadHttpRangeSource,
  loadEpt,
  loadExporters,
  loadExportStudio,
  loadReportEngine,
  loadDebugOverlay,
  loadTour,
  loadStreamingBenchmark,
  loadInstrumentedRangeSource,
  loadViewer, loadDeviceNotice, loadMeasurementExportActions,
  loadBatchConverter,
  loadSpaceReportPdf,
  loadFloorPlan,
  loadPlanetaryComputerCatalog,
  loadRgbAutoNormalize,
  loadEmbedBridge,
  loadLasLoader,
  loadReclassifyUi, loadClassifyActions,
  loadContextMenu,
  loadWorkflowConfigPanel,
  loadCommandPalette,
  loadShortcutSheet,
  loadMeasurementExport,
  loadMeasurementReport, loadAreaAnalysis,
  loadKmlExport,
  loadConfirmFullExport, loadCloseScanGuard, loadDiscardGuard, loadStreamCropExport,
  loadFloorPlanConfidence,
  loadFullCloudGradeAction,
  loadSession,
  loadExportProvenance,
  loadApplyDisplayProfile,
  loadColorbarOverlay,
  loadAnalysePanel,
  loadObjectPanel,
  loadTilesetOpen,
  loadActionRegistry,
  loadToolLauncher, loadActiveToolStatus,
  loadWorkspaceShell,
  loadStockpilePresenter, loadSessionIo, loadAnalysisModules, loadRecovery, loadSessionSnapshot, loadRemoteDeepLink, loadSnapshotAction, loadModal, loadImageLayerWiring, loadReviewPackageWiring, loadGroundPointsWiring, loadCheckpointWiring, loadFlightPathWiring,
} from './lazyChunks';
// Local-first usage counter. Categorical event counts only; stays in
// localStorage; never transmitted. The `?notelemetry=1` URL flag suppresses
// every `increment()` call structurally.
import {
  increment as recordUsage,
  isSuppressed as usageIsSuppressed,
} from './diagnostics/usageCounters';
import { captureProvenance } from './diagnostics/captureProvenance';
import type { CaptureType } from './diagnostics/provenance';
// CatalogPanel renders the empty-state "verified public LiDAR" picker.
// The picker carries a curated dropdown of direct EPT URLs (each probed
// at build time) and routes the selected URL into the existing streaming
// pipeline via handleRemoteUrl(). No catalog query, no geocoder, no
// bbox-vs-COPC mismatch — the previous TNM Products API path was
// removed in v0.3.6 because TNM doesn't surface COPC URLs anywhere.
import { CatalogPanel, buildCuratedDemoSample } from './ui/CatalogPanel';
// CRS detection + override — feeds the Inspector's Coordinate System
// section. Static clouds carry `metadata.crs` (CrsInfo from src/io/crs);
// streaming clouds expose `.crs()` returning the same shape.
import type { StreamingReportCloud } from './app/streamingScanReport'; import { runStreamingModules, preloadStreamingReport } from './app/streamingReportSeam';
import { CrsService, datasetIdentity } from './geo/CrsService';
import { groundMetresPermitted, resolvedHorizontalUnitToMetres, verticalMetresPerUnit, volumeClaimRefusal, volumeUnitCaveat, type SpatialContext } from './geo/SpatialContext';
// Shared vertical-unit labeller (already eager via terrainAnalysisRunner) —
// feeds the colorbar legend's elevation unit from the resolved CRS.
import { verticalUnitLabel } from './units/units';
import { createInspectorCardRefreshers } from './app/inspectorCardRefreshers';
import { consumeStaleReloadNotice, guardUserSave, installChunkFailureNet, installStaleChunkRecovery, makeAmbiguousChunkHandler, makeStaleWithWorkHandler, reportChunkFailure, setChunkFailureSurface } from './app/staleChunkReload';
import { createCrsCoordinator } from './app/crsCoordinator';
import { remoteCopcName, describeRemoteCopcError } from './app/remoteSourceNaming';
import { deriveVolumeRecord, formatVolumeNumber } from './render/measure/measureDerivations';
import { serviceWorkerUrl } from './app/swUrl';
import { createTerrainAnalysisRunner, terrainBlockReason } from './app/terrainAnalysisRunner';
import { placedWorldOrigin } from './terrain/canonicalFrame';
import { createAppRuntime } from './app/AppRuntime';
import { createLayerService } from './app/LayerService';
import { createViewBookmarks } from './app/viewBookmarks';
import { carryClassFilter, createScanService, survivorAfterRemoval, refreshActiveLayerSurfaces, refreshStreamSurfaces } from './app/ScanService';
import { createScanRouteService } from './app/ScanRouteService';
import { createProjectFrameService, projectFrameInputFrom, sessionImportOrigins, terrainExportAnchor, terrainExportOrigin, terrainRunReads } from './app/projectFrame';

/**
 * The centralised CRS service. Owns the active scan's resolved CRS
 * plus pub/sub for consumers. Direct subscribers today: the lasso
 * volume gate (`crsService.validation()`) and the inspector
 * (`crsService.subscribe(...)`, wired right after the Inspector is
 * constructed). The InspectTool's coordinate context still goes
 * through a separate push because it needs the cloud `origin`
 * alongside the CRS — that pair has no other natural home.
 */
const crsService = new CrsService();
import { createPcCatalogOpener } from './app/pcCatalogOpen';

// A pointer to the open-source repository for anyone who opens the console on
// the live site. The deployed bundle is compact-transformed; the readable source — and
// the full documentation — live on GitHub.
console.log(
  `%cOpenLiDARViewer%c v${__APP_VERSION__} — open source under the AGPL-3.0-only license.\n` +
    `View the source and docs on GitHub: https://github.com/aurtechmx/openlidarviewer`,
  'font-weight:600;color:#22dcff',
  'color:#9aa3ad',
);

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('OpenLiDARViewer: #app mount point not found');

// v0.3.9 theme system — apply the user's persisted choice as early as
// possible so first paint matches their preference. Done BEFORE any
// component mounts so the empty-state hero, dropzone, and toolDock
// all render under the right palette.
let currentTheme: ThemeName = readPersistedTheme();
applyTheme(document.body, currentTheme);

// v0.4.3 — the theme control is now a single shape-morphing button in the
// top-right header (ThemeToggle.ts). It's constructed after the Stage so it
// can mount into the top bar; `setTheme` keeps it in sync when the theme is
// changed from anywhere else (command palette, workflow replay).
let themeToggle: ThemeToggle | null = null;

function setTheme(name: ThemeName): void {
  if (name === currentTheme) {
    // Even on a no-op palette change, keep the header button's icon in
    // sync — the call may come from an external surface that set its own
    // state independently.
    themeToggle?.setTheme(name);
    return;
  }
  currentTheme = name;
  applyTheme(document.body, name);
  writePersistedTheme(name);
  themeToggle?.setTheme(name);
}

/** The embed configuration parsed from the URL — the documented embed API. */
const embedConfig = parseEmbedConfig(window.location.search);
/** True in embed mode (`?embed=1`) — strips the top bar, enables the bridge. */
const embed = embedConfig.embed;
/** True when the dock and panels are hidden — embed mode or `?ui=minimal`. */
const bareMode = embed || embedConfig.uiMinimal;
const urlParams = new URLSearchParams(window.location.search);
/** `?debug=1` (or just `?debug`) shows the performance overlay and telemetry. */
const debug = urlParams.has('debug');
/** `?benchmark=1` emits a structured benchmark result for each file load. */
const benchmark = urlParams.has('benchmark');
/**
 * `?test=1` opens `window.__OLV_TEST_API__`, a programmatic seam for
 * Playwright. The canvas → raycast → measurement
 * commit path is flaky in headless CI (WebGL 2 fallback, no real
 * picking precision), which is why `measure.spec.ts` has had a
 * `test.fixme` annotation for several releases. The seam exposes a
 * minimal API that bypasses the raycast and pushes a world-space
 * point directly into `MeasureController.addPoint`. The URL flag only
 * arms a seam the `__OLV_TEST_SEAM__` build constant compiled in; a
 * shipped build has no seam for the flag to arm.
 */
const testApi = urlParams.has('test');

// The Quick demos surface only the public streaming demo — a real
// ~1.8 GB COPC from Entwine's public data bucket (range-served +
// CORS-open). The viewer only fetches the resident set the camera needs,
// typically tens of MB before first frame, so this is the lowest-friction
// way for a new visitor to see streaming in action without uploading or
// hosting anything.
//
// The previous "Tiny demo LAS" and "Tiny demo PLY" entries were removed —
// at ~18 and ~10 points respectively they opened as nearly-empty
// black-canvas projects that first-time users mistook for a broken viewer
// rather than a deliberate "single-pixel fixture" surface. They survive
// in `samples/tiny.{las,ply}` for automated tests but are no longer
// surfaced as user-facing entry points.
// No bundled "demo" sample. The start screen's only streaming entry points are
// the curated public-LiDAR picker (CURATED_LOCATIONS) and the open-from-URL
// field. Each curated record carries its publisher and licence identity, and
// says `unknown` where this tree records none. The previous Entwine "Public
// streaming demo" pointed at a bucket with no stated licence, so it was removed.

// The "Try a sample scan" ghost button under the primary CTA — one
// curated location built from its catalog record and exposed as the
// one-click demo path. Same approval gate + streaming path as the
// curated picker; only the entry point is promoted.
const DEMO_SAMPLE = buildCuratedDemoSample();

/**
 * Public-LiDAR picker for the empty-state. The picker is a curated
 * dropdown of direct EPT URLs — every entry is probed at build time and
 * the URL handed back to handleRemoteUrl() on click. The previous
 * bbox-query path against USGS TNM Products was removed because TNM
 * does not surface COPC URLs in its public inventory.
 */
// Each accepted open takes ownership (setLoading below), so a catalog pick still signing drops its late result.
const pcOpener = createPcCatalogOpener({ sign: async (href, signal) => (await loadPlanetaryComputerCatalog()).signAssetUrl(href, fetch, signal), isLoading: () => loading, openUrl: (url) => handleRemoteUrl(url), markLoaded: () => catalogPanel.markLoaded(), showError: (m) => dropZone.setError(m), onCrsRecordFailed: (err) => { if (debug) console.warn('[crs] PC catalogue EPSG record failed', err); } });
const catalogPanel = new CatalogPanel({
  suppressed: usageIsSuppressed(),
  onPickUrl: (url: string, _displayName: string, usageCategory: string) => {
    // The panel computes the counter's suffix from the record it picked,
    // so a European COPC tile is not filed as a US EPT dataset. The URL
    // itself never leaves the device.
    recordUsage('scan-open', usageCategory);
    handleRemoteUrl(url).then(
      // Success transition: clear the "Opening …" pulse once the scan attaches,
      // so the catalog status doesn't keep pulsing after a successful load.
      () => catalogPanel.markLoaded(),
      (err) => {
        const msg = err instanceof Error ? err.message : 'Failed to open the dataset.';
        // Surface the failure in BOTH the drop zone and the catalog's own status
        // — the catalog is what the user is looking at, so a blocked remote fetch
        // no longer reads as an endless "Opening …".
        dropZone.setError(msg);
        catalogPanel.showOpenError(`Couldn't open the dataset: ${msg}`);
      },
    );
  },
  // Pre-warm the streaming chunks when the user changes the dropdown
  // selection. By the time they click Open the EPT / COPC chunks are
  // usually already cached — cuts ~200–800 ms off perceived first-paint
  // because the chunk download hides behind think-time.
  onPickIntent: (url: string) => prewarmForUrl(url),
  // Planetary Computer STAC item (app/pcCatalogOpen.ts): records the item's catalogue EPSG, SAS-signs, opens.
  onPickPcItem: (item) => { recordUsage('scan-open', 'pc-stac'); return pcOpener.pick(item); },
});

// Onboarding tour, offered from the splash chip and the command
// palette, imposed never. Deferred: the chunk boots on first start or
// replay (app/tourLauncher.ts); boot logic lives in ui/onboarding/bootTour.ts.
const tour: TourHandle = createTourLauncher(loadTour, { show: (message, action) => showLassoToast(message, action) });

const runtime = createAppRuntime();
const stage = new Stage(app, {
  embed,
  demoSample: DEMO_SAMPLE,
  onSample: loadFromUrl,
  onStartTour: () => tour.start(),
  onOpenFile: (file) => void handleFile(file),
  // Return the promise so Stage's inline error handler can show a
  // contextual, plain-English message under the URL input + offer a Retry
  // banner. The dropZone error toast still fires as a backup channel
  // because it remains visible after the empty state hides.
  // The Stage's Cancel-button signal is threaded through so its abort
  // actually reaches the in-flight fetches (Fix: it used to be dropped).
  onOpenUrl: (url, signal) => handleRemoteUrl(url, signal).catch((err) => {
    const message = err instanceof Error ? err.message : 'Failed to open the URL.';
    dropZone.setError(message);
    // Re-throw so Stage's inline branch sees the error too.
    throw err instanceof Error ? err : new Error(message);
  }),
  catalogPanel: catalogPanel.root,
  onBatchConvert: () => void openBatchConverter(),
});

themeToggle = mountHeaderControls(stage, {
  initialTheme: currentTheme,
  onThemeChange: (name) => setTheme(name),
});

/**
 * Lazily build (once) and open the batch format converter. Its chunk carries
 * the conversion engine + proj4, so it only downloads when the user asks for
 * it — never on initial load.
 */
let batchConverter: { open: () => void } | null = null;
async function openBatchConverter(): Promise<void> {
  if (!batchConverter) {
    const { BatchConverter } = await loadBatchConverter();
    batchConverter = new BatchConverter(document.body);
  }
  batchConverter.open();
}
/**
 * The Viewer is lazy-imported so three.js stays out of the initial shell, and
 * the import does not start at module evaluation: the shell paints without it,
 * the idle pre-warm starts it on a capable connection, and every scan-open
 * path calls `ensureViewer()` before touching it. `viewer` is treated as
 * non-null throughout the rest of main.ts; UI handlers that could fire pre-init
 * operate against an empty state where the calls are no-ops.
 *
 * The cast through `unknown` is the documented escape hatch: TS cannot see that
 * `ensureViewer()` resolves before any user-driven scan-open at runtime, but it does.
 */
let viewer: Viewer = null as unknown as Viewer;
// Recover from a stale lazy chunk after a deploy (staleChunkReload.ts): one guarded reload with nothing open; with a scan open the user is told and asked. The dialog's own chunk may be gone too, so the browser's confirm stands in, and a yes flushes the recovery journal first.
const chunkSurface = { showToast: (m: string, a?: { label: string; onClick: () => void }) => appToast().show(m, a), confirmReload: async (title: string, message: string) => { const ok = await loadModal().then((m) => m.openConfirm({ title, message, confirmLabel: 'Reload page', cancelLabel: 'Keep working' })).catch(() => window.confirm(`${title}\n\n${message}`)); if (ok) await recovery?.snapshotNow().catch(() => false); return ok; } };
const { importOrReload, reloadNow } = installStaleChunkRecovery({ onOffline: (msg) => appToast().show(msg), hasOpenWork: () => loading || (viewerReady && hasScan()) || !!heldSessionWork() || viewBookmarks.savedViews.length > 0, onStaleWithWork: makeStaleWithWorkHandler(chunkSurface), onAmbiguous: makeAmbiguousChunkHandler(chunkSurface) });
setChunkFailureSurface({ ...chunkSurface, reload: reloadNow }); installChunkFailureNet(window, chunkSurface.showToast); const staleReloadNotice = consumeStaleReloadNotice(); if (staleReloadNotice) appToast().show(staleReloadNotice); // the net is the last resort for a load no caller reports
let startViewer: () => void = () => {};
const viewerStarted = new Promise<void>((resolve) => { startViewer = resolve; });
/** Start the Viewer import if it has not started, and hand back the shared promise. */
const ensureViewer = (): Promise<Viewer> => { startViewer(); return viewerLoaded; };
// The rail's chunk is fetched beside the Viewer's, in the full app only.
const workspaceShellChunk = bareMode ? null : viewerStarted.then(loadWorkspaceShell);
const viewerLoaded: Promise<Viewer> = viewerStarted.then(async () => {
  // WebKit/iOS: navigator.gpu is present but requestAdapter() -> null; probe (started beside the chunk fetch; a throw
  // resolves null) so the renderer picks WebGL 2 instead of throwing on the first scan open.
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu, adapter = typeof gpu?.requestAdapter === 'function' ? (async () => { try { return await gpu.requestAdapter(); } catch { return null; } })() : null;
  const { Viewer: ViewerCtor, chooseRenderBackendForPage } = await importOrReload(loadViewer);
  viewer = new ViewerCtor(stage.canvas, (await chooseRenderBackendForPage(adapter ? { requestAdapter: () => adapter } : gpu, location.search)) === 'webgl2');
  // Feed the export adapter the RESOLVED CRS per cloud, so a rejected/local
  // override never reaches the ortho .prj (C10). Rule lives in the app module.
  viewer.setExportCrsResolver(makeExportCrsResolver({
    current: () => crsService.current(),
    resolveForCloud: (cloud) =>
      crsService.resolveFor({ name: cloud.name, detected: cloud.metadata?.crs ?? undefined, source: 'las-vlr', identity: datasetIdentity(cloud) }),
    activeCloud: () => (scans.activeId ? viewer!.getCloud(scans.activeId) ?? null : null),
  }));
  viewer.setResolvedActiveCrs(makeStreamingCrsResolver(() => viewer!.streamingCloud, crsService)); // the stream's own CRS
  return viewer;
});

// ── Lasso volume tool — 3D volumetric pick via freehand draw ────────────
//
// Press `L` to arm the tool. Draw a freehand shape over the canvas; the points
// inside the projected shape are selected, on whichever selection basis is
// armed. On pointer-up the pipeline computes cut / fill / footprint and
// surfaces it, with its basis, in a quick toast. `L` or `Escape` disarms.
/**
 * The most recent lasso volume result, retained so the toast's "Save"
 * button can promote it into the Measurements list. Cleared when the
 * user dismisses the highlight (Esc / Clear) or starts a fresh lasso.
 */
let pendingLassoSave: LassoPendingSave | null = null;

const lassoVolumeTool = new LassoVolumeTool(stage.canvas, {
  onCommit: async (lasso, basis) => {
    if (!viewer) return;
    // The ONE await, before any state is staged, so a second commit cannot stage
    // its own `pendingLassoSave` mid-flight. It cannot throw: `onCommit` is typed
    // void, so a rejection would float and cost the measurement, not just the band.
    const armed = lassoVolumeTool.armToken, band = await loadStockpilePresenter().catch(() => null);
    if (lassoVolumeTool.armToken !== armed) return; // cancelled, re-armed or the scene closed meanwhile
    // Native→metre factor for the source CRS (feet for a state-plane-feet
    // cloud), reused below for the m³/m² readout and the stockpile band.
    const ctx = crsService.context(), lin = ctx.linearUnitToMetres;
    // Whether that factor is real or an assumed 1: an unknown CRS still yields
    // lin = 1 for display, but its points/m² density is then an assumption the
    // stockpile grade must not claim. One context answers both questions.
    const densityUnitKnown = ctx.linearUnitKnown;
    const vert = verticalMetresPerUnit(ctx, 'horizontal') ?? lin;
    // Thinned in screen space first, so the result and the saved Volume share one ring with editable handles.
    let empty: Parameters<typeof lassoEmptyReasonText>[0] = 'too-few';
    const out = viewer.computeLassoVolume(simplifyLasso(lasso), 0.05, lin, densityUnitKnown, vert, basis, (r) => { empty = r; });
    if (out === null) {
      pendingLassoSave = null;
      showLassoToast(lassoEmptyReasonText(empty)); // says why: a filter, Withheld or noise, the basis, or too few points
      return;
    }
    // Highlight the selected points so the user has visible proof of
    // life. Auto-disarm the tool — single-shot pattern returns the
    // user to navigation/orbit immediately, which is what non-
    // technical users expect after seeing a result. They can re-arm
    // by clicking the Lasso button or pressing L again.
    viewer.setSelectionHighlight(out.selectionByCloudId);
    disarmLasso(lassoArming);
    // The lasso result is in the source CRS's native linear units. Convert to
    // metres before stamping m³ / m² — areas by lin², volumes by lin³ — the
    // same factor the measure tool uses. (The CRS gate below still blocks
    // geographic / unknown; this corrects the projected-feet case it lets
    // through.)
    // Volume factor is linear²·vertical, matching the measure tool and the
    // exports. Plain lin³ applied the HORIZONTAL unit to the vertical axis.
    const lin2 = lin * lin, vol = lin2 * vert;
    // The canonical lasso result, built once in the stockpile chunk: Save
    // stores it and the toast's volume clause is formatted from it.
    const ps = deriveVolumeRecord(out.result, out.referenceZ, out.volumeMethod), stock = band?.lassoStockpileResult(ps, out.stockpileInputs, vol);
    // Stage the result for the toast's Save button. The polygon3D
    // is the convex-hull footprint at the integration reference
    // plane — saving promotes it to a regular Volume measurement.
    pendingLassoSave = lassoPendingSave(out, stock?.record ?? ps);
    const budgetCaption = (out.budget.downsample ? ` · sampled ${(out.budget.coverageFraction * 100).toFixed(0)}%` : '') + (out.selectionRestrictedByVisibility ? ' · visible points only' : '');
    // CRS gate — a geographic or unknown CRS makes a cubic-metre headline
    // misleading: replace the metrics line with the caveat and refuse a Save
    // button (project / confirm a CRS first). A local frame converts by its
    // declared unit, and with no declared unit its volume is refused too.
    const crsVerdict = crsService.validation(), volumeRefused = volumeClaimRefusal(ctx, crsVerdict);
    if (volumeRefused) {
      showLassoToast(
        `Volume can't be claimed in this CRS: ${volumeRefused}`,
        { label: 'Learn why', onClick: () => helpOverlay.openTopic('export-trust') }, // Help explains the unit gate
      );
      pendingLassoSave = null;
      return;
    }
    // One short line with Save, Details (the full breakdown) and Measure again, or Top view after an oblique draw.
    const crsCaveat = volumeUnitCaveat(ctx), again = () => rearmLasso(lassoArming, hasScan, showToolHint);
    showLassoResult(showLassoToast, { headline: stock?.headline ?? `Volume · net ${formatVolumeNumber(out.result.net * vol)} m³`, brief: stock?.brief, footprintAreaM2: out.result.footprintArea * lin2,
      selectedCount: out.selectedCount, streamed: out.stockpileInputs.options.streamingContributed, hullFootprint: out.footprintBasis === 'convex-hull', budgetCaption, crsCaveat, clause: out.selectionBasis.clause, suffix: stock?.suffix ?? '' },
    { save: pendingLassoSave && crsVerdict.canSaveMeasurement ? saveLassoVolumeIfPending : undefined, again, topView: stock?.oblique ? () => { navWiring.applyCameraPreset('top'); again(); } : undefined });
  },
  onCancel: () => {
    disarmLasso(lassoArming, { clearHighlight: true, clearPending: true });
    showLassoToast('Lasso cancelled: back to navigation.');
  },
  checkCrossing: true, onShapeProblem: (problem) => showLassoToast(lassoShapeProblemText(problem)),
});

/**
 * Promote the most recent lasso volume into the Measurements list as
 * a regular Volume measurement. No-op when nothing is pending.
 *
 * The id of the created measurement is captured so the toast can
 * confirm the save and the workflow recorder (if armed) can log it
 * with the measurement id.
 */
function saveLassoVolumeIfPending(): void {
  if (!viewer || !pendingLassoSave) return;
  // Re-check CRS at save time. If the user opened the CRS override
  // panel between the lasso commit and clicking Save and switched to
  // geographic / unknown, the original toast's gate would no longer
  // hold — block the save and tell them why.
  const crsVerdict = crsService.validation();
  if (!crsVerdict.canSaveMeasurement) {
    pendingLassoSave = null;
    showLassoToast(
      `Can't save volume: ${crsVerdict.reason} ${crsVerdict.suggestion}`,
    );
    return;
  }
  const payload = pendingLassoSave;
  const id = viewer.measure.addLassoVolumeMeasurement({
    polygon: payload.polygon.map((p) => [p[0], p[1], p[2]] as [number, number, number]),
    volume: payload.volume,
    residentOnly: payload.residentOnly,
  });
  pendingLassoSave = null;
  if (id) {
    showLassoToast('Saved to Measurements list.');
  } else {
    showLassoToast('Lasso volume could not be saved: try drawing the shape again.');
  }
}

// ── Lasso volume button in the measure dock ──────────────────────────────
// Placed at the end of the measure-kind row, paired with Volume. The
// button is a second input method for Volume — not a separate
// measurement kind. The tooltip explicitly tells users how to exit
// (Esc) and the auto-disarm-on-commit returns them to navigation
// immediately so re-orbiting after a measurement requires zero extra
// clicks. Persistence into the Measurements list + PDF reports is the
// next focused cut.
let lassoButton: HTMLButtonElement | null = null; let refreshActivePill = (): void => {};
function syncLassoButton(): void {
  if (!lassoButton) return;
  lassoButton.classList.toggle('olv-mkind-active', lassoVolumeTool.enabled); refreshActivePill();
}
/** Every arm and disarm goes through these, so the overlay, the viewer mode and the button never disagree. */
const lassoArming: LassoArmingDeps = { tool: lassoVolumeTool, viewer: () => viewer, syncButton: syncLassoButton, clearPending: () => { pendingLassoSave = null; } };
void viewerLoaded.then((v) => {
  v.onToolModeChange = (prev, next) => toolModeChanged(prev, next, { disarmVolume: () => { disarmLasso(lassoArming, { clearHighlight: 'if-armed' }); }, disarmReclassify: () => { reclassifyUi?.disarm(); } });
  lassoButton = v.measure.addAuxKindButton(
    'Lasso volume',
    'Draw a freeform shape on the canvas to measure the volume of every 3D point inside.\n' +
      '• Click again or press Esc to return to navigation.\n' +
      '• To keep the result, click "Save to session" on the result toast, or run "Save last lasso volume" from the command palette.',
    () => toggleLasso(lassoArming, hasScan, showToolHint),
    // Gestalt proximity: Lasso renders directly AFTER the Volume
    // button in the kind row, so the eye reads it as a sibling
    // input method for the Volume kind rather than a 10th
    // measurement kind.
    'volume',
    ICON_LASSO,
    'Lasso · freeform volume',
  );
});

// Hold-Space re-orient, measure polygon keys, and the universal Esc "exit the
// active tool" fallback were all in a window keydown listener here. They now
// live as declarative bindings (priorities 100/110/120) in the single dispatch
// table installed below (see `installKeyDispatch`), so precedence across every
// shortcut is one ordered list rather than fragile listener-registration order.

// Releasing Space resumes the modal tool after a hold-Space re-orient.
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && endSpaceHold() && (viewer?.toolActive || viewer?.toolMode === 'lasso')) viewer.setToolPaused(false); // only after a Space hold paused it
}, runtime.lifetime);

// Blur (Cmd-Tab away while holding Space, etc.) must also resume the tool, or it
// would stay stuck in the paused/navigation state.
window.addEventListener('blur', () => viewer?.setToolPaused(false), runtime.lifetime);

// Right-click the 3-D canvas for a small navigation context menu. The menu UI
// is lazy-loaded on first use, so it stays out of the startup shell. Only armed
// once a scan is loaded — otherwise the browser's native menu is left alone.
stage.canvas.addEventListener('contextmenu', (e) => {
  if (!viewer || !scans.activeId) return;
  e.preventDefault();
  const rect = stage.canvas.getBoundingClientRect();
  const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  const v = viewer;
  // Reading `.showSceneMenu` off the awaited module (not passing
  // `loadContextMenu` straight through) is what makes a stale-chunk resolve
  // to `undefined` throw here and reach the toast, instead of silently
  // succeeding with nothing to call.
  void createLazySurfaceLoader({ show: showLassoToast })(async () => (await loadContextMenu()).showSceneMenu, 'context menu').then((show) => {
    show?.(e.clientX, e.clientY, navWiring.sceneMenuView(v), ndcX, ndcY); // undefined: already reported; right-click again to retry.
  });
});

// The on-canvas ViewCube: on by default with a scan open (off on phones until
// asked), placed top-right clear of the right rail; "Toggle compass" in the
// palette and `?viewcube=1|0` override. Life cycle: ui/compassController.ts.
let compassFailureSaid = false; const compass = createCompassController({
  host: () => stage.overlay, urlParams, onView: (view, o) => navWiring.callbacks.onStandardView(view, o), // same path (and Plan View rule) as the NavBar buttons
  onOrient: (_t, o) => navWiring.onOrientView(o.dir), onHome: () => navWiring.callbacks.onReset(),
  cardinalsAreGeographic: () => crsIsKnown(crsService.current()), northFrame: () => crsService.context(), // local scans show truthful view names; the north face states true north
  onLoadFailed: (explicit) => { if (explicit || !compassFailureSaid) reportChunkFailure('The view cube'); compassFailureSaid = true; }, // refresh retries on many events: said once unless asked for
});
void viewerLoaded.then((v) => compass.attachViewer(v));

// v0.5.3 — PWA: register the offline service worker. Production + secure-context
// only, and skipped under `?test=1` so it never interferes with e2e or dev. The
// worker (public/sw.js) caches only the same-origin app shell; it leaves every
// cross-origin dataset fetch alone, so the local-first, no-upload model holds.
if (
  import.meta.env.PROD &&
  !urlParams.has('test') &&
  !navigator.webdriver && // never register under automation (Playwright/Selenium e2e)
  'serviceWorker' in navigator &&
  window.isSecureContext
) {
  window.addEventListener('load', () => {
    // Resolved against the page URL, not the origin root — the app deploys
    // under sub-paths (GitHub Pages) where '/sw.js' would 404. See swUrl.ts.
    navigator.serviceWorker.register(serviceWorkerUrl(window.location.href)).catch(() => {
      /* offline support is best-effort — a registration failure must not break the app */
    });
  });
}

// Lasso toggle (`L`) and the Smart camera presets (`T` / `O` / `P`) were a
// window keydown listener here. They are now bindings 200 / 210 in the dispatch
// table below. `I` / iso stays deliberately UNbound to a camera preset — bare
// `I` belongs solely to the Inspect tool (binding 612), the collision fixed in
// v0.4.3.

/** The app's one toast; see `appToast`. */
const showLassoToast = appToast().show; const showToolHint = appToast().hint; const saveSessionFromUser = guardUserSave(exportSession, showLassoToast); // the close and replace guards keep the rejecting one and say it themselves

/** Input-aware mobile check — drives the touch hint and the tighter point budget. */
function isPhone(): boolean { return isMobileDevice(); }

// The previously-loaded scan's label, so a 2nd drop's instant answer can name
// both epochs in its before/after offer.
let _lastInstantScanLabel: string | undefined;

/**
 * Instant analysis-on-drop: the moment a scan lands, surface the single most
 * relevant analysis one click away — terrain grade, volume, floor plan, or
 * (with a second scan) a before/after difference — all without an upload. The
 * routing is the pure `planInstantAnswer`; this only wires the chosen action to
 * the existing analysis cores. (Object/interior scans are already auto-analysed
 * by the scan-route coordinator; this still announces them and offers the next step.)
 */
function showInstantAnswer(scanLabel: string): void {
  const answer = planInstantAnswer({
    cloudCount: viewer.clouds().length, compareReady: !sameSourcePair(viewer.clouds(), sourceFileById) && compareSuggestionAllowed(crsService, viewer.clouds().map((id) => viewer.getCloud(id))),
    scanShape: captureProvenance.verdict(),
    scanLabel, priorScanLabel: _lastInstantScanLabel,
    crsKnown: crsIsKnown(crsService.current()), localFrameName: declaredLocalFrameName(crsService.current()),
  });
  _lastInstantScanLabel = scanLabel; if (!answer) return; // two scans that cannot support a comparison get no prompt
  showLassoToast(answer.message, {
    label: answer.actionLabel,
    onClick: () => {
      switch (answer.action) {
        case 'terrain':
          // Ensure the (lazy) panel is mounted before expanding + running, so
          // the busy state and result have somewhere to land.
          analyseExpanded = true; workspaceShell?.openAnalysePage('terrain');
          void ensureAnalysePanel().then((p) => {
            p.expand();
            void terrainRunner.run();
          });
          break;
        case 'compare':
          compareLoadedLayers();
          break;
        case 'volume':
          armLasso(lassoArming);
          break;
        case 'floorplan':
          // Ensure the (lazy) Object panel is mounted before revealing it, so
          // there is somewhere for the floor-plan controls to land. Track the
          // desired visibility too, so a mount still in flight replays it.
          objectDesiredVisible = true;
          void ensureObjectPanel().then((p) => p.setVisible(true));
          break;
      }
    },
  });
}

/** `navigator.deviceMemory` in GB, when the browser reports it. */
function deviceMemoryGB(): number | undefined {
  const m = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return typeof m === 'number' && m > 0 ? m : undefined;
}

/**
 * The device's capability tier and safe render budget, computed once at
 * startup from device signals only: window size at load time is not one.
 */
const deviceCapsValue = deviceCaps({
  deviceMemoryGB: deviceMemoryGB(),
  hardwareConcurrency: navigator.hardwareConcurrency,
  isMobile: isTouchFirstDevice(),
});


// The composition root owns the shared app state. v0.6 migrates main.ts's
// module-level mutables onto it one cluster at a time: the layer/comparison
// cluster (visibility intent, solo, last comparison) and the active-scan
// selection. The `layers`/`scan` locals are terse handles onto those clusters;
// mutating their fields writes through to the context.
const layers = runtime.context.layers;
const viewBookmarks = runtime.context.viewBookmarks;
const bookmarks = createViewBookmarks(runtime.context);
const scans = createScanService({ getViewer: () => viewer, context: runtime.context });
const routing = createScanRouteService(runtime.context);
// The project's shared spatial frame. LayerService reseeds it from the loaded
// layer set on every change; consumers read it through `runtime.context`.
const projectFrame = createProjectFrameService(runtime.context);
/** Each layer's explicit show/hide intent (solo overrides this without mutating it). */
const layerVisible = layers.visible;
/** True while a file load is in flight — one load at a time (see `handleFile`). */
let loading = false;

/** The active colour mode — tracked so a share link can record it. */
let currentColorMode: ColorMode | undefined;
/** The colour mode active just before the confidence overlay was turned on, so
 *  toggling the overlay off returns to exactly where the user was. */
let confidenceColorPrev: ColorMode | undefined;

/** True once the renderer backend has finished initialising. */
let viewerReady = false;
/** The `?debug=1` / `?benchmark=1` performance overlay, when one is shown. */
let debugOverlay: DebugOverlay | null = null;

/** The live colorbar legend overlay (lazy chunk) — null until first needed. */
let colorbarOverlay: ColorbarOverlay | null = null;
/** In-flight guard so a burst of refreshes fetches the overlay chunk once. */
let colorbarOverlayLoading = false;

/**
 * Refresh the on-screen colorbar legend from the Viewer's active colour
 * context. The Viewer fires `onColorContextChanged` on every mode / trim /
 * cloud / unit change (static AND streaming paths), and the streaming
 * node-ready hook re-calls this as the cloud-global ranges converge; the
 * overlay itself no-ops when the spec is unchanged, so frequent calls are
 * free. The overlay chunk is fetched on the FIRST continuous-scalar mode
 * only — an RGB-only session never downloads it.
 */
function refreshColorbarOverlay(): void {
  if (!viewerReady) return;
  const active = viewer.activeColorbar();
  if (!active) {
    colorbarOverlay?.update(null);
    return;
  }
  if (!colorbarOverlay) {
    if (colorbarOverlayLoading) return;
    colorbarOverlayLoading = true;
    void loadColorbarOverlay()
      .then((mod) => {
        colorbarOverlay = new mod.ColorbarOverlay();
        stage.overlay.append(colorbarOverlay.element);
        // Re-read the CURRENT spec — the mode may have changed while the
        // chunk was in flight, and stale legends are worse than none.
        colorbarOverlay.update(viewer.activeColorbar());
      })
      .catch((err) => {
        // A missing legend must never break the session; allow a retry on
        // the next colour change.
        colorbarOverlayLoading = false;
        console.warn('[colorbar] overlay chunk failed to load:', err);
      });
    return;
  }
  colorbarOverlay.update(active);
}

/** The COPC decode worker client — created lazily on the first COPC open. */
let copcDecoder: CopcWorkerClient | null = null;
/** The EPT laszip decode worker client — created lazily on the first EPT laszip open. */
let eptLaszipDecoder: EptLaszipWorkerClient | null = null;
/** Active streaming benchmark collector — non-null only under `?benchmark=1`. */
let streamingBenchmark: StreamingBenchmark | null = null;
/** Latched once the coarse view first finishes loading, per streaming session. */
let coarseStableFired = false;

/**
 * The lazily-loaded diagnostics runtime — the `?debug=1` overlay, the
 * streaming benchmark collector, and the instrumented range source. Loaded
 * once on first need (the URL flag setup or the first benchmarked scan
 * open) and cached for the rest of the session.
 */
interface DiagnosticsRuntime {
  DebugOverlay: typeof import('./ui/DebugOverlay').DebugOverlay;
  StreamingBenchmark: typeof import('./render/streaming/streamingBenchmark').StreamingBenchmark;
  formatStreamingBenchmark: typeof import('./render/streaming/streamingBenchmark').formatStreamingBenchmark;
  InstrumentedRangeSource: typeof import('./io/range/InstrumentedRangeSource').InstrumentedRangeSource;
}
let diagnostics: DiagnosticsRuntime | null = null;
// One load for every caller; the next call retries a failed one.
const loadDiagnostics = retryableOnce(async (): Promise<DiagnosticsRuntime> => {
  const [overlayMod, benchMod, instrMod] = await Promise.all([
    loadDebugOverlay(),
    loadStreamingBenchmark(),
    loadInstrumentedRangeSource(),
  ]);
  diagnostics = {
    DebugOverlay: overlayMod.DebugOverlay,
    StreamingBenchmark: benchMod.StreamingBenchmark,
    formatStreamingBenchmark: benchMod.formatStreamingBenchmark,
    InstrumentedRangeSource: instrMod.InstrumentedRangeSource,
  };
  return diagnostics;
});

/**
 * A viewer state decoded from a `#s=` share link, applied once the next scan
 * loads. A share link carries no scan data — the recipient opens the scan and
 * the saved view is restored on top.
 */
let pendingShareState: ShareState | null = (() => {
  const hash = window.location.hash;
  return hash.startsWith('#s=') ? decodeShareState(hash.slice(3)) : null;
})();

// The point-filter windows the user has set, tracked so a saved `.olvsession`
// round-trips them (see the `pointFilters` block in serializeSession). Null =
// no filter. Cleared on the empty state.
let activeElevFilter: [number, number] | null = null;
let activeIntenFilter: [number, number] | null = null;
// Viewer visual state <-> Inspector controls, and the one-shot seeding of the
// streaming filter extents, live in `src/app/inspectorVisualCoordinator.ts`.
// The shell hands it read and write ports on the lazy Viewer (thunks, so no
// top-level `viewer.*` dereference), the Inspector surfaces it projects into,
// and the colour-mode record + preference persistence it must keep in step.
const visuals = createInspectorVisualCoordinator({
  source: {
    edlPresetId: () => viewer.edlPresetId,
    pointSize: () => viewer.pointSize,
    pointSizeMode: () => viewer.pointSizeMode,
    skyPresetId: () => viewer.skyPresetId,
    heightPercentileTrim: () => viewer.heightPercentileTrim,
    rgbAppearancePresetId: () => viewer.rgbAppearancePresetId,
    rgbAppearance: () => viewer.rgbAppearance,
    streamingActive: () => viewer.isStreamingActive(),
    edlEnabled: () => viewer.edlEnabled,
    edlStrength: () => viewer.edlStrength,
    antialiasing: () => viewer.antialiasing,
    twoFingerTwistEnabled: () => viewer.twoFingerTwistEnabled,
    splatMode: () => viewer.splatMode,
    labelOverlayCap: () => labelOverlayCap(),
    hasStreamingCloud: () => viewer.hasStreamingCloud,
    elevationExtent: () => viewer.elevationExtent(),
    intensityExtent: () => viewer.intensityExtent(),
  },
  sink: {
    setEdlPreset: (id) => viewer.setEdlPreset(id),
    setPointSize: (size) => viewer.setPointSize(size),
    setPointSizeMode: (mode) => viewer.setPointSizeMode(mode),
    setSky: (id) => viewer.setSky(id),
    setHeightPercentileTrim: (trim) => viewer.setHeightPercentileTrim(trim),
    applyRgbAppearancePreset: (id) => viewer.applyRgbAppearancePreset(id),
    setRgbAppearance: (a) => viewer.setRgbAppearance(a),
    setColorMode: (id, mode) => viewer.setColorMode(id, mode),
    setStreamingColorMode: (mode) => viewer.setStreamingColorMode(mode),
  },
  view: {
    syncVisuals: (state) => inspector.syncVisuals(state),
    setAdvancedWbVisible: (v) => inspector.setAdvancedWbVisible(v),
    syncRendering: (state) => inspector.syncRendering(state),
    setElevationExtent: (e) => inspector.setElevationExtent(e),
    setIntensityExtent: (e) => inspector.setIntensityExtent(e),
  },
  activeScanId: () => scans.activeId,
  colorMode: { get: () => currentColorMode, set: (mode) => { currentColorMode = mode; } },
  afterColorModeChange: syncColorModeForActive,
  onPreferenceChanged: persistPrefs,
});

const layerService = createLayerService({
  getViewer: () => viewer,
  getInspector: () => inspector,
  context: runtime.context,
  refreshCompass: () => compass.refresh(),
  projectFrame, onVisibilityApplied: () => { routeCoordinator.remeasureForLayers(); workspaceShell?.refreshAnalyse(); }, // a shown or hidden layer can change what the space report and the terrain run read
  resolveCrs: (name, detected, identity) => crsService.resolveFor({ name, detected: detected ?? undefined, source: 'las-vlr', identity }), identityUnverified: (c) => crsService.correctionUnverified(c), // a layer whose file could not be identified is not approved
});

const inspector = new Inspector({
  onAddDataset: () => stage.promptAddDataset(),
  onColorMode: (mode) => {
    currentColorMode = mode;
    if (scans.activeId) viewer.setColorMode(scans.activeId, mode);
    // Keep the analyse-panel confidence toggle in sync when colour changes from
    // the rail instead of the toggle. Null-safe: the panel is lazy-mounted and
    // `hydrateAnalysePanel()` re-derives this from `currentColorMode` on mount.
    analysePanel?.setConfidenceColorActive(mode === 'confidence');
    // Workflow rail (v0.4.5): a colour-mode change can enter/leave a preset.
    visuals.syncVisuals();
  },
  onHeightPercentileTrim: (trim) => {
    viewer.setHeightPercentileTrim(trim);
    visuals.syncVisuals();
  },
  onProjectSharedElevation: (on) => {
    viewer.setProjectSharedElevation(on);
    syncProjectElevationScale();
  }, sunShadingHost: () => (viewerReady ? { viewer, crs: crsService, activeId: () => scans.activeId } : null),
  onElevationFilter: (range) => {
    viewer.setElevationFilter(range ?? undefined);
    activeElevFilter = range;
  },
  onIntensityFilter: (range) => {
    viewer.setIntensityFilter(range ?? undefined);
    activeIntenFilter = range;
  },
  onPointSize: (size) => {
    viewer.setPointSize(size);
    visuals.syncVisuals();
    persistPrefs();
  },
  onToggleVisible: (id, visible) => layerService.setVisible(id, visible),
  onRemove: (id) => removeCloud(id), removalClassEditsLine: (id) => layerRemovalClassEditsLine(id, viewer),
  onToggleSolo: (id) => layerService.toggleSolo(id), onActivate: activateLayer,
  onToggleLock: (id, locked) => { viewer.setCloudLocked(id, locked); routeCoordinator.remeasureForLayers(); workspaceShell?.refreshAnalyse(); }, // a locked layer leaves the space report's gather and the terrain run
  onCompareLayers: compareLoadedLayers,
  onExportDifference: () => inspector.compareDifference.download(downloadText),
  compareScene: { slot: layers, ids: () => viewer.clouds(), lookup: (id) => viewer.getCloud(id), stableIdFor: (id) => runtime.layerIdentity.stableIdFor(id), inputKeyFor: (id) => { const c = viewer.getCloud(id); return c ? JSON.stringify([crsService.resolveFor({ name: c.name, detected: c.metadata?.crs ?? undefined, source: 'las-vlr', identity: datasetIdentity(c) }), viewer.classificationEpoch(id), crsService.correctionUnverified(c)]) : ''; } },
  onSaveView: saveCurrentView,
  onApplyView: (index) => applyView(index),
  onRenameView: (index, name) => {
    bookmarks.rename(index, name);
    inspector.setViews(bookmarks.names());
  },
  onDeleteView: (index) => {
    bookmarks.remove(index);
    inspector.setViews(bookmarks.names());
  },
  onEdlToggle: (on) => {
    viewer.setEdlEnabled(on);
    persistPrefs();
  },
  onEdlStrength: (strength) => {
    viewer.setEdlStrength(strength);
    persistPrefs();
  },
  onPointSizeMode: (mode) => {
    viewer.setPointSizeMode(mode);
    visuals.syncVisuals();
    persistPrefs();
  },
  onAntialiasing: (on) => {
    viewer.setAntialiasing(on);
    persistPrefs();
  },
  onLabelOverlayCap: (cap) => {
    setLabelOverlayCap(cap);
    visuals.syncRendering();
    persistPrefs();
  },
  onTwoFingerTwist: (on) => {
    viewer.setTwoFingerTwistEnabled(on);
    visuals.syncRendering();
    persistPrefs();
  },
  onNavigationPrefsChange: (prefs) => applyNavPrefsChange(prefs, viewer, persistPrefs),
  // Visuals Studio — Visuals Studio.
  onRgbAppearancePreset: (id) => visuals.applyRgbAppearancePreset(id), anyScanHasRgb: () => viewerReady && viewer.clouds().some((id) => viewer.getCloud(id)?.colors != null),
  onEdlPreset: (id) => visuals.applyEdlPreset(id),
  onSkyPreset: (id) => visuals.applySky(id),
  onWhiteBalance: (temperature, tint) => visuals.setWhiteBalance(temperature, tint),
  onAutoBalance: () => {
    // Auto-normalize against the active cloud's RGB. No-op when the
    // active cloud has no RGB. Lazy-import keeps the analyser out of
    // the startup chunk.
    const id = scans.activeId;
    if (!id) return;
    const cloud = viewer.getCloud(id);
    if (!cloud || !cloud.colors) return;
    void loadRgbAutoNormalize().then(({ rgbAutoNormalize }) => {
      if (scans.activeId !== id) return; // scan changed while we waited
      const suggestion = rgbAutoNormalize({ colorsU8: cloud.colors!, invalid: cloud.attributeInvalid });
      if (!suggestion) return;
      visuals.applyRgbAppearance(suggestion.settings);
    });
  },
  onSplatMode: (id) => {
    viewer.setSplatMode(id);
    visuals.syncRendering();
    persistPrefs();
  },
  // Workflow presets (v0.4.5) — fan one pure bundle out through the
  // EXISTING setters, then re-sync every Inspector surface the bundle
  // touched. No new rendering machinery: the preset module is a table.
  onOpenDatasetStory: () => void ensureActionRegistry().then((r) => r.find((a) => a.id === 'story.dataset')?.run()),
  onTerrainWorkflowPreset: (id) => visuals.applyWorkflowPreset(id),
  referencePlane: {
    viewer: () => viewer,
    canvas: stage.canvas,
    context: () => crsService.context(),
    sceneOrigin: () => sessionIoDeps.exportOrigin(), // placement-aware: a placed layer is local to the project origin
    toast: showLassoToast, hasScan: () => viewerReady && hasScan(),
    crs: crsService,
  },
});

// v0.4.3 — the header theme toggle was constructed with the persisted
// theme as its initial state, so the correct icon is already lit on first
// paint; no extra sync call is needed here.

// v0.3.9 — the inspector's CRS section now subscribes to the central
// CrsService. When a scan loads, the service broadcasts the resolved
// CRS and the inspector renders the override panel + label; when the
// scan closes, the service broadcasts `null` and the inspector
// restores its placeholder. This retires the duplicated push from
// `refreshCrsForStaticCloud` / `closeScan` — there's now exactly one
// write path for the CRS section, and `CrsService.current()` is the
// single source of truth.
crsService.subscribe((resolved) => {
  if (resolved) inspector.setCrs(resolved, crsService.overrideSaveState()); else inspector.clearCrs(); // a local override says whether it is saved yet
  inspector.compareDifference.dropStale(); // a comparison read the CRS before this
});

// Inspector load-time card refreshers (Provenance + Dataset Intelligence) and
// the CRS coordinator (resolve + per-scan refresh + override handling) are
// extracted into `src/app/`. They read the lazy `viewer` and the `scans.activeId`
// selection through getters so no top-level `viewer.*` dereference is
// introduced here — `viewer` is null until its chunk resolves.
const inspectorCards = createInspectorCardRefreshers(inspector, () => crsService.context(), () => !!analysePanel?.runStaleReason()); // an out-of-date terrain result leaves the card
const crsCoordinator = createCrsCoordinator({
  crsService,
  getViewer: () => viewer,
  isViewerReady: () => viewerReady,
  getActiveId: () => scans.activeId,
  debug, onOverrideApplied: () => { layerService.refreshCrsFlags(); layerService.applyVisibility(); workspaceShell?.refreshAnalyse(); terrainRunner.refreshRunRefusal(); refreshCompareRefusal(); }, notify: (m, a) => appToast().show(m, a), showSuggestion: (s, a) => inspector.setCrsSuggestion(s, a), showIdentityCheck: (c, a) => inspector.setCrsIdentityCheck(c, a), onFrameChange: [(src) => inspectorCards.refreshDatasetIntelligenceForFrame(src), () => routeCoordinator.remeasureForFrame(), (src) => projectCard.remeasure(src)], // a new CRS on the scan re-measures the summaries built under the old one, each on its own
});

// v0.3.9 — workflow recorder. The host owns the controller so it can
// capture from every action handler in one place and dispatch back
// through the same handlers on replay.
//
// Gated on WORKFLOW_RECORDER_ENABLED (see WorkflowController.ts). The controller
// is always constructed so the `capture()` calls below stay valid; the badge,
// shortcut and palette entries come only when the flag is on.
const workflowController = new WorkflowController(showLassoToast, () => toggleWorkflowRecord());
// The one scene-tool command every entry point runs (dock, key, palette, launcher).
function runTool(tool: SceneTool): void {
  runSceneTool({ viewer: () => { clipFlow.dismissCard(); return viewer; }, workflow: workflowController, toggleClip: () => clipPanel.toggleEnabled(), openPage: (page) => workspaceShell?.openToolPage(page) }, tool);
}
if (WORKFLOW_RECORDER_ENABLED) {
  // The recorder badge is always present when enabled; the heavier settings
  // popup is lazy-loaded on first open (v0.5.2 — keeps it out of the eager
  // index bundle). The dynamic import is routed through `lazyChunks` so the
  // obfuscator can't scramble the specifier into a live-only 404, the failure
  // mode that previously forced this panel eager.
  stage.overlay.append(workflowController.badge);
}
// Lazy holder for the settings popup. Its `setConfig` only syncs the popup's
// own form fields, so a session restored before the popup is ever opened keeps
// `pendingWorkflowConfig` and applies it when (if) the popup first loads; the
// functional config goes to `workflowController.setConfig` eagerly regardless.
let workflowConfigPanel: WorkflowConfigPanel | null = null;
let pendingWorkflowConfig: Parameters<typeof workflowController.setConfig>[0] | undefined;
// One load for every caller; the next call retries a failed one.
const ensureWorkflowConfigPanel = retryableOnce(() => loadWorkflowConfigPanel().then(({ WorkflowConfigPanel }) => {
  const panel = new WorkflowConfigPanel({ chordConflict: workflowChordConflict });
  stage.overlay.append(panel.element);
  panel.onChange((cfg) => {
    workflowController.setConfig(cfg);
    persistPrefs();
  });
  if (pendingWorkflowConfig !== undefined) panel.setConfig(pendingWorkflowConfig);
  workflowConfigPanel = panel;
  return panel;
}));

/** Start and stop, shared by the palette, the shortcut and the badge. */
const { start: startWorkflowRecording, toggle: toggleWorkflowRecord } = createWorkflowRecording(workflowController, showLassoToast);

// v0.3.9 — command palette (Cmd-K / Ctrl-K). The host owns the
// registry so every action stays close to the handler that powers
// the corresponding tool dock / Inspector / keyboard surface — no
// duplicate truth.
// The command palette opens on Cmd/Ctrl-K only: lazy, with the lazy registry it lists; a chunk-load failure reports through the toast instead of an unhandled rejection.
const commandPaletteSingleton = createLazySingleton(async () => {
  const { CommandPalette } = await loadCommandPalette();
  const palette = new CommandPalette();
  palette.setActions(await ensureActionRegistry());
  stage.overlay.append(palette.element); // mounted once its actions arrive, so a failed registry leaves nothing behind
  return palette;
}, 'command palette', { show: showLassoToast }, buttonLazyTrigger(() => dock.dock.querySelector<HTMLButtonElement>('.olv-tool-command')));
function openCommandPalette(): void {
  void commandPaletteSingleton.ensure((p) => p.toggle());
}

// A dismissible "recommended view" chip surfaced after a scan loads.
const recommendedViewChip = new RecommendedViewChip();
stage.overlay.append(recommendedViewChip.element);

// v0.3.9 — keyboard shortcut sheet (open via `?`). Reads the same
// action registry as the palette so adding a new action makes it
// discoverable in both surfaces without a second touch.
// The shortcut sheet is only ever shown on a `?` press (or the "Show keyboard shortcuts" action), lazy-loaded on first use. Same lazy-singleton pattern as the command palette above; `ensureShortcutSheet` keeps its non-optional return type for `helpActions.ts`, so a failed load rejects (after already reporting via the toast) rather than resolving to nothing. `onReady` is threaded through to `.ensure()` so a successful "Try again" retry actually opens/toggles the sheet, not just pre-warms the cache.
const shortcutSheetSingleton = createLazySingleton(async () => {
  const [{ ShortcutSheet }, actions] = await Promise.all([loadShortcutSheet(), ensureActionRegistry()]);
  const sheet = new ShortcutSheet();
  stage.overlay.append(sheet.element);
  sheet.setActions(actions);
  return sheet;
}, 'shortcut sheet', { show: showLassoToast });
function ensureShortcutSheet(onReady?: (sheet: ShortcutSheet) => void): Promise<ShortcutSheet> {
  return shortcutSheetSingleton.ensure(onReady).then((sheet) => {
    if (sheet) return sheet;
    throw new Error('Could not load the shortcut sheet.');
  });
}

/**
 * Replay-time dispatcher — routes a recorded event back through the
 * same handlers the user originally hit. Defined as a top-level
 * helper so the workflow controller and the command palette
 * "Replay workflow" action can share it.
 */
function dispatchWorkflowEvent(event: WorkflowEvent): void {
  switch (event.type) {
    case 'camera-preset':
      navWiring.applyCameraPreset(event.name as 'top' | 'iso' | 'oblique' | 'planar');
      break;
    case 'frame-all':
      navWiring.frameAll();
      break;
    case 'theme':
      // Retired names (light) open their successor; setTheme keeps the header toggle in sync.
      if (isKnownThemeName(event.name)) setTheme(normalizeThemeName(event.name));
      break;
    case 'tool': {
      const desired = event.on;
      if (event.tool === 'measure' && viewer.measureMode !== desired) {
        viewer.setMeasureMode(desired);
      } else if (event.tool === 'inspect' && viewer.inspectMode !== desired) {
        viewer.setInspectMode(desired);
      } else if (event.tool === 'annotate' && viewer.annotateMode !== desired) {
        viewer.setAnnotateMode(desired);
      }
      break;
    }
  }
}

/** Deps for the lazy whole-scan class actions (classify, fill, clear, restore). */
const classifyDeps = (): ClassifyActionsDeps => ({
  viewer, activeId: () => scans.activeId, crsService, toast: showLassoToast, legend: classLegendPanel,
  afterDerive: () => { processStudio.refresh(); void showReclassifyUi(); classLegendPanel.refreshFrameStale(); }, // new classes change what's producible
});
const runDeriveClassification = async (): Promise<void> => { workspaceShell?.openClassesPage(); await (await loadClassifyActions()).runDeriveClassification(classifyDeps()); };
const runFillUnclassified = async (): Promise<void> => { workspaceShell?.openClassesPage(); await (await loadClassifyActions()).runFillUnclassified(classifyDeps()); };

/**
 * Gather the facts the fitness-for-use synthesis ({@link buildScanStory} /
 * {@link buildExportHealth}) reduces, from whatever the active scan already
 * exposes. Defensive throughout: any missing piece simply yields a thinner —
 * but never wrong — story, so the card/health surfaces work pre-analysis too.
 */
function buildCurrentStoryInputs(): ScanStoryInputs {
  const cloud = scans.activeCloud();
  const streaming = viewer.streamingCloud;
  let facts: ReturnType<typeof analysePanel.storyFacts> = null;
  // Null-safe: the panel is lazy-mounted, so a story built before the first scan
  // (or before its chunk resolves) simply has no analysis facts yet.
  try { facts = analysePanel?.storyFacts() ?? null; } catch { /* not analysed */ }
  let di: ReturnType<() => typeof inspector.datasetIntelligence> | null = null;
  try { di = inspector.datasetIntelligence; } catch { /* no intelligence yet */ }

  let pointCount: number | undefined;
  let areaM2: number | undefined;
  // Footprint area in m², but only when the CRS's linear unit is known.
  // `footprintAreaM2` fails closed on an unknown unit — which would report a raw
  // span² as metres — so the Story / Health omit the area rather than claim a
  // wrong one; a foot-CRS scan otherwise reads ~10.76x too large.
  const areaCrs = crsService.current();
  // The resolved CRS is the FALLBACK for georef; when this scan was analysed, the
  // authoritative quality.crsKnown / quality.datumKnown from storyFacts wins, so
  // the Story / Health never disagree with the panel's own CRS / Datum chips.
  let metaCrsKnown: boolean | undefined;
  let metaDatumKnown: boolean | undefined;
  let classification: ScanStoryInputs['classification'];
  try {
    if (cloud) {
      const b = cloud.bounds();
      areaM2 = footprintAreaM2(b.max[0] - b.min[0], b.max[1] - b.min[1], areaCrs);
      pointCount = cloud.pointCount;
      // The RESOLVED CRS, not the file's declaration: a CRS the user assigns
      // in the Coordinate system section (or a declared one they reject) has
      // to show here without reopening the file. A scan with an empty WKT
      // record otherwise stayed "Unknown" after the user assigned EPSG:5514,
      // and a declaration overridden to local coordinates stayed "Known".
      ({ crsKnown: metaCrsKnown, datumKnown: metaDatumKnown } = georefKnown(areaCrs));
      classification = storyClassification(cloud);
    } else if (streaming) {
      // Tight data AABB, not the octree cube — the cube overstates footprint
      // area (and understates density) for a partial-footprint scan.
      const lb = streaming.dataBounds();
      areaM2 = footprintAreaM2(lb[3] - lb[0], lb[4] - lb[1], areaCrs);
      pointCount = streaming.sourcePointCount ?? undefined;
      // The resolved CRS carries the streamed source's own declaration (COPC
      // VLRs / EPT srs), its vertical datum included, or the user's override.
      ({ crsKnown: metaCrsKnown, datumKnown: metaDatumKnown } = georefKnown(areaCrs));
      // Don't claim producer classification a streaming scan may not carry —
      // read the actual availability instead of hardcoding 'source'.
      classification = streaming.availableColorModes().includes('classification') ? 'source' : 'none';
    }
  } catch { /* a partial story is fine */ }

  return {
    pointCount,
    areaM2,
    surfaceTier: facts?.surfaceTier,
    products: facts?.products, dataAreaM2: facts?.dataAreaM2, dataAreaScanCount: facts?.dataAreaScanCount, terrainExportReadiness: facts?.exportReadiness, terrainBasisNote: facts?.basisNote, terrainBasisHold: facts?.basisHold, terrainBasisTruncatedScans: facts?.basisTruncatedScans, terrainBasisStream: basisStreamOf(cloud, streaming, !!viewer.streamingDecoder && viewer.clouds().length === 0), terrainStaleNote: facts?.staleNote, terrainVerdictNote: facts?.verdictNote, noContourReason: facts?.noContourReason,
    ...densityStoryFields(di?.density),
    groundVisibility: di?.groundVisibility.bucket,
    ...storyCoverageFields(di?.coverage.bucket, cloud, streaming, facts?.runCoverage),
    crsKnown: facts?.crsKnown ?? metaCrsKnown, localFrameName: declaredLocalFrameName(areaCrs),
    datumKnown: facts?.datumKnown ?? metaDatumKnown,
    classification,
    classConfidence: cloud?.classMark.support ?? null, // the active scan's own derive figure
  };
}

// The navigation bar's handlers, and the Plan-view state they share.
const navWiring = createNavBarWiring({
  getViewer: () => viewer,
  getNavBar: () => navBar,
  toast: showLassoToast, capture: (event) => workflowController.capture(event),
});
// The action registry is built on the first surface that needs it (palette,
// sheet, a Dataset Story click) from the lazy `actionDefinitions` chunk; a
// duplicate id is a copy-paste bug and throws on that first build. The next
// call retries a failed build.
const ensureActionRegistry = retryableOnce((): Promise<Action[]> => loadActionRegistry().then(({ buildActionRegistry }) => {
    const actions = buildActionRegistry({
  getViewer: () => viewer,
  getTour: () => tour,
  workflowController,
  lassoVolumeTool,
  compass,
  bookmarks,
  showLassoToast, showToolHint, // the hint shows a chosen tool's guidance ahead of passive phone notices
  setTheme,
  syncLassoButton, hasPendingLassoSave: () => pendingLassoSave !== null, saveLassoVolume: saveLassoVolumeIfPending,
  runDeriveClassification,
  runFillUnclassified,
  runTool,
  openToolPage: (p) => workspaceShell?.openToolPage(p), buildCurrentStoryInputs,
  startWorkflowRecording,
  dispatchWorkflowEvent,
  ensureWorkflowConfigPanel,
  ensureShortcutSheet: () => ensureShortcutSheet((sheet) => sheet.open()), // wrapped so a "Try again" retry opens the sheet too
  hasScan: () => viewerReady && hasScan(),
  saveSnapshot, copyShareLink, shareBlocked: () => !dock.isEnabled('tool.share'), exportSession: saveSessionFromUser, handleFile, openScan: () => stage.promptAddDataset(), openStartControl: (kind) => stage.openStartControl(kind), exportReport: () => exportReportPdf(null), createReviewPackage: () => loadReviewPackageWiring().then((m) => m.createReviewPackage(reviewShell())), exportGroundPoints: () => loadGroundPointsWiring().then((m) => m.exportGroundPoints({ activeCloud: () => scans.activeCloud() ?? null, stableIdFor: (c) => { const id = viewer.clouds().find((v) => viewer.getCloud(v) === c); return id ? runtime.layerIdentity.stableIdFor(id) : null; }, sourceIdentity: sessionIoDeps.sourceIdentity, toast: showLassoToast })), checkpointCompare: () => void loadCheckpointWiring().then((m) => m.openCheckpointCheck({ input: () => ensureAnalysePanel().then((p) => p.flowPulseInput()), toast: showLassoToast })), flightPath: () => void loadFlightPathWiring().then((m) => { flightPathModule = m; m.openFlightPath({ viewer, activeScanId: () => scans.activeId, crsService, toast: showLassoToast }); }),
  terrainAnalysisEntry: {
    showAnalyseMode: () => showWorkspaceMode('analyse'), showPage: (page) => workspaceShell?.openAnalysePage(page),
    showPanel: () => ensureAnalysePanel().then((p) => { p.setVisible(true); return { hasResult: p.currentResultForProvenance() != null, held: p.currentResult() != null, otherScan: p.runIsForOtherScan() ? p.resultRef()?.filename ?? '' : null, flowInput: p.flowPulseInput(), terrainAccessInput: p.terrainAccessInput() }; }),
    run: () => terrainRunner.run(),
  }, observatoryEntry: { showAnalyseMode: () => showWorkspaceMode('analyse'), scans, crs: crsService, buildTag: __APP_VERSION__, overlayHost: () => viewer.derivedLayerHost() },
  showTouchGestures: () => navBar.flashTouchHint(),
  saveCurrentView,
  applyView,
  ...makeNavPaletteActions({ viewer, inspector, persist: persistPrefs, toast: showLassoToast }),
  planView: navWiring,
});
    const dupes = findDuplicateIds(actions);
    if (dupes.length > 0) throw new Error(`Command palette: duplicate action ids: ${dupes.join(', ')}`);
    return actionsForLayout(actions, { bare: bareMode, measurements: embedConfig.forceMeasurements, annotations: embedConfig.forceAnnotations });
}));

// Cmd-K / Ctrl-K (palette, binding 300) and bare `?` (shortcut sheet, binding
// 400) were window keydown listeners here. They are now in the dispatch table
// below. The sheet's priority (400) beats the `?` help overlay (614), which is
// exactly the precedence the old registration order produced.

// Cmd-Shift-U / Ctrl-Shift-U toggles workflow recording. When idle,
// start a recording; when recording, stop and immediately download
// the workflow file. Replay is reachable via the command palette.
//
// Why U? The original Cmd/Ctrl-Shift-R collided with the browser's
// hard-refresh — recording a workflow reloaded the page. Surveying
// Cmd/Ctrl-Shift-<letter> across Chrome / Firefox / Safari / Edge,
// nearly every letter is taken: A (tab search), B (bookmarks bar),
// C (inspect element), D (bookmark tabs), G (find previous),
// H (home/history), I/J/K (devtools), M (responsive/profile),
// N (incognito — reserved), O (bookmark manager), P (private window),
// R (hard refresh), S (screenshot), T (reopen tab — reserved),
// V (paste-match-style), W (close window — reserved, cannot be
// intercepted), Y (Firefox downloads), Z (our own redo). U is unbound
// in Chrome, Firefox and Safari; Edge's Ctrl-Shift-U (Read Aloud) is
// page-interceptable, so our preventDefault() wins. No in-app binding
// uses U, bare or modified. e.code === 'KeyU' keeps the chord
// layout-independent (Shift can change e.key on some layouts).
// v0.4.5 — the listener is only installed when WORKFLOW_RECORDER_ENABLED
// is true (it currently is not; see WorkflowController.ts). With the flag
// off the chord falls through untouched to the browser, exactly as if the
// feature never existed.
// The start/stop chord is user-configurable (default ⌘/Ctrl+Shift+U) via the
// recorder settings popup; the handler reads the live config each press, so a
// rebind takes effect with no re-binding. A text field with focus suppresses
// it (so capturing a new chord in the settings popup never also toggles). It is
// now binding 500 in the dispatch table below, gated on WORKFLOW_RECORDER_ENABLED.

// ── The single declarative keyboard-shortcut dispatcher ───────────────────
// One ordered table, one non-capture window keydown listener. Precedence is the
// explicit `priority` on each binding, not the order five separate listeners
// happened to register in. The global-action handlers (undo/redo, A/M/I/V, the
// `?` help overlay, Delete) are wired only by the full (non-embed) app after the
// viewer loads, so this slot stays null in embed mode — exactly as `bindShortcuts`
// was never called there. The five formerly-unconditional listeners (Space,
// measure, Esc, L, T/O/P, ⌘K, `?` sheet, workflow) are installed here at module
// eval, so their embed + pre-scan availability is unchanged; component listeners
// (Viewer Esc, NavController, Lasso) still register later and fire independently.
let globalActionHandlers: GlobalActionHandlers | null = null;
const keyBindingDeps: KeyBindingDeps = {
    isToolActive: () => !!viewer?.toolActive, toolMode: () => viewer?.toolMode ?? 'none',
    setToolPaused: (paused) => viewer?.setToolPaused(paused),
    isMeasureMode: () => !!viewer?.measureMode, isKeyMoveMode: () => viewer?.navMode === 'walk' || viewer?.navMode === 'fly',
    isDrafting: () => !!viewer?.measure.drafting,
    measureFinish: () => viewer?.measure.finishCurrent(),
    measureUndoPoint: () => viewer?.measure.undoLastPoint(),
    onEscape: () => {
      let handled = reclassifyUi?.disarm() === true; // a separately owned lasso
      if (disarmLasso(lassoArming, { clearHighlight: true })) handled = true;
      if (viewer?.measureMode && viewer.measure.dropDraft()) return true; // the first Esc clears an open draft; handled, so the viewer's own Esc keeps the tool
      if (viewer?.measureMode) {
        viewer.setMeasureMode(false); handled = true;
      }
      if (handled) showLassoToast('Back to navigation.'); else if (!viewer?.toolActive) return workspaceShell?.focus.escape(); // Focus mode last
    },
    toggleLasso: () => toggleLasso(lassoArming, hasScan, showToolHint), lassoArmed: () => lassoVolumeTool.enabled || reclassifyUi?.armed() === true,
    setCameraPreset: (preset) => { if (hasScan()) { const fired = navWiring.applyCameraPreset(preset); if (fired) workflowController.capture({ type: 'camera-preset', name: preset }); return fired; } showLassoToast('Open a scan first.'); return false; }, // tells Plan View too
    toast: (message) => showLassoToast(message),
    openCommandPalette: openCommandPalette,
    toggleShortcutSheet: () => void ensureShortcutSheet((sheet) => sheet.toggle()).catch(() => {}), // already reported via the toast
    workflowRecorderEnabled: WORKFLOW_RECORDER_ENABLED,
    matchesWorkflowShortcut: (e) => matchesShortcut(e, workflowController.config.shortcut),
    toggleWorkflowRecord: toggleWorkflowRecord,
    toggleReferencePlane: () => inspector.referencePlane?.toggle(),
    globalActions: () => globalActionHandlers,
};
stage.addTeardown(installKeyDispatch(buildViewerKeyBindings(keyBindingDeps), keyBindingDeps, { dialogOpen })); // viewer keys wait while a dialog is open

/** Helper: type-guard a string before passing to the typed Viewer setter. */

const helpOverlay = createHelpOverlayLazy(stage.overlay, { getActions: () => ensureActionRegistry(), toast: { show: showLassoToast }, trigger: buttonLazyTrigger(() => dock.dock.querySelector<HTMLButtonElement>('.olv-tool-help')) }); // lazy chunk, see helpOverlayLazy.ts

const dock = new ToolDock({
  onFrameAll: () => navWiring.callbacks.onReset(),
  onSnapshot: () => void saveSnapshot(),
  onShare: () => copyShareLink(),
  onMeasureToggle: () => { runTool('measure'); },
  onInspectToggle: () => { runTool('inspect'); },
  onProbeToggle: () => viewer.setProbeMode(!viewer.probeMode),
  onAnnotateToggle: () => { runTool('annotate'); },
  onAnalyseToggle: () => {
    // Re-open (or hide) the terrain analysis panel; opening takes over from an
    // Object panel that demoted it. Lazy-mount aware: the panel may not exist
    // yet, so the toggle reads the tracked desired-visibility and mounts on demand.
    const show = !dock.isAnalyseActive(); // the button follows the mode shown
    // A manual toggle is a user override: stop auto-rerouting so a late streaming node cannot move the panel.
    routing.pin();
    analyseDesiredVisible = show;
    analyseProfileVisibility.clear(); // explicit toggle overrides a pending restore
    if (show) {
      showWorkspaceMode('analyse');
      void ensureAnalysePanel().then((p) => p.setVisible(true));
      // Opening Analyse demotes the Object panel: track the intent so a still-mounting one replays hidden.
      objectDesiredVisible = false;
      objectPanel?.setVisible(false);
    } else {
      // Hiding: no need to construct just to hide — no-op when not yet mounted.
      analysePanel?.setVisible(false);
    }
    dock.setAnalyseActive(show);
  },
  onHelp: () => helpOverlay.open(),
  onCommandPalette: openCommandPalette,
  onClose: () => { requestCloseScan().catch(() => { closeGuard = null; showLassoToast('Could not close the scan. Try again.'); }); },
});
// Start the dock hidden — the empty state shows no scan-dependent tools.
// `setEmpty(false)` is called from every successful attach path.
dock.setEmpty(true);
// Same contract for the Inspector — hide its 13 collapsed sections + the
// always-visible Point Size / EDL controls until a scan actually attaches.
inspector.setEmpty(true);

// Navigation bar; the opening fit keeps the scan above its mode triangle.
const navBar = new NavBar(navWiring.callbacks, { frameAllButton: bareMode });
void viewerLoaded.then((v) => v.setFramingReserve(() => navBar.framingReservePx()));
const projectCard = new ProjectCard();

// The streaming-COPC panel (phase, live status, controls), its quality
// setting, the status poll and the full-cloud grade live on the streaming UI
// coordinator in `src/app/streamingUiCoordinator.ts`; the Viewer stays the
// renderer. The shell registers the readers that share each poll tick below.
const streamingUi = createStreamingUiCoordinator({
  renderer: {
    setStreamingColorMode: (mode) => viewer.setStreamingColorMode(mode),
    setStreamingQuality: (q, mobile) => viewer.setStreamingQuality(q, mobile),
    pauseStreaming: () => viewer.pauseStreaming(),
    resumeStreaming: () => viewer.resumeStreaming(),
    clearStreamingCache: () => viewer.clearStreamingCache(),
    streamingCloud: () => viewer.streamingCloud,
    streamingScheduler: () => viewer.streamingScheduler,
  },
  isPhone,
  getViewer: () => viewer,
  gradeContext: () => crsService.context(), // the resolved frame, not the file's claim
  loadGrade: loadFullCloudGradeAction,
  debug,
});
const streamingPanel: StreamingPanel = streamingUi.panel;

// --- Lazy Measurements-panel mount (index-trim) -------------------------------
// The Measurements panel is constructed on the FIRST scan load, not at boot, so
// its whole profile-as-deliverable chain (profileSampler / profileSummary /
// civilProfileStats) stays out of the empty-state shell — no measurement can
// exist before a scan opens. The mount lifecycle (single-flight lazy construct,
// DOM hook, tracked desired-visible / geographic-notice intent, refresh) lives in
// `measurePanelMount.ts`; the shell keeps only thin call sites through it. Its
// deps are accessor thunks — `viewer` resolves from a lazy chunk and `exportPanel`
// is built below, so both are read only at call time (after a scan opens).
const measureMount = createMeasurePanelMount({
  getViewer: () => viewer,
  crsService,
  getExportPanel: () => exportPanel,
  exportSession: saveSessionFromUser, handleFile, toast: showLassoToast, onRenamed: () => clipFlow.onMeasurementsChanged(),
  recordUsage, getScanBaseName: () => activeScanName(),
  workbenchStage: stage,
  onWorkbenchClose: () => analyseProfileVisibility.restore(),
  areaAnalysis: { runner: () => terrainRunner, showPanel: () => { analyseExpanded = true; workspaceShell?.openAnalysePage('terrain'); return ensureAnalysePanel().then((p) => { p.setVisible(true); p.expand(); return p; }); } }, onUseAsClip: (id) => clipFlow.isolate(id), terrainFor: (m) => { const r = analysePanel?.resultRef(); const ok = !!r?.fresh && !!r.scanId && ownershipOf(m, ownershipViewOf(viewer, runtime.layerIdentity.stableIdFor, r.scanId)).kind === 'own'; return ok ? { result: r!.result, sceneUpAxis: r!.sceneUpAxis, worldOrigin: r!.worldOrigin } : null; },
});
// Save the AnalysePanel's visibility when a profile hides it, and restore that
// exact state on the workbench close (kind-change fires on open, not on close).
const analyseProfileVisibility = createAnalyseProfileVisibility({
  getDesired: () => analyseDesiredVisible,
  setDesired: (v) => { analyseDesiredVisible = v; },
  setPanelVisible: (v) => analysePanel?.setVisible(v),
  setDockActive: (v) => dock.setAnalyseActive(v),
});
/** Refresh the Measurements panel's contents and visibility (thin delegate). */
const refreshMeasurePanel = (): void => { measureMount.refresh(); refreshToolLauncher(); clipFlow.onMeasurementsChanged(); };

// B2 (v0.4.5) — feed the measure stack the active scan's render-units to metres
// seam (`crsService.context()`); render space keeps each scan's source units.
// Work taken on another open layer reads out in THAT layer's units and frame
// verdicts (measureLayerUnits). Deferred behind viewerLoaded: `viewer` is null
// until the lazy chunk resolves, and subscribe fires synchronously.
void viewerLoaded.then(() => {
  const measureUnits = measureMount.bindUnitFrames({ activeId: () => scans.activeId, clouds: () => viewer.clouds(), cloud: (id) => viewer.getCloud(id), stableIdFor: runtime.layerIdentity.stableIdFor, onUpAxisMoved: () => reexpressElevationFilter({ active: () => activeElevFilter, extent: () => viewer.elevationExtent(), seedExtent: (e) => inspector.setElevationExtent(e), apply: (r) => viewer.setElevationFilter(r), notify: (m) => appToast().show(m) }) }); scans.onActiveChange(() => { viewer.alignUpToLayer(scans.activeId); inspector.setActiveLayer(scans.activeId); layerService.refreshIntensityExtent(); routeCoordinator.remeasureForClip(); }); // navigation up, the marked layer row and the scene-wide intensity range follow the active layer; a clip change made while another layer was active re-measures the space report
  crsService.subscribe(() => {
    // One context for the active scan: measure scale, trust grade, geographic
    // refusal and the colorbar unit all read it.
    const ctx = crsService.context();
    measureUnits.onCrsChange();
    measureMount.setGeographicNotice(ctx.horizontalMetricRefused, ctx.verticalMetricRefused);
    // Colorbar legend — same context, `'horizontal-when-known'` policy: an
    // explicit vertical unit wins, else the horizontal one WHEN really declared
    // (an unknown CRS reports a pass-through 1 that must not read as metres).
    // `verticalUnitLabel` returns 'units' for odd factors; that is not a unit,
    // so it maps to null and the legend shows bare numbers (honesty rule).
    const vToM = verticalMetresPerUnit(ctx, 'horizontal-when-known');
    const vLabel = vToM != null ? verticalUnitLabel(vToM) : 'units';
    viewer.setElevationUnit(vLabel === 'units' ? null : vLabel);
  });
});
// The Annotations panel lists placed annotations; the controller drives it.
const annotationPanel = new AnnotationPanel({
  onActivate: (id) => viewer.jumpToAnnotation(id),
  onEdit: (id, x, y) => viewer.annotate.beginEdit(id, x, y),
  onDelete: (id) => viewer.annotate.remove(id),
  onClearAll: () => viewer.annotate.clear(),
  onHover: (id) => viewer.annotate.hover(id),
  onSetIssueStatus: (id, status) => viewer.annotate.setIssueStatus(id, status),
});

// The Analyse panel surfaces terrain readiness (ground confidence, DTM
// quality, contour readiness) and contour export. v0.4.0. The heavy
// pipeline is dynamic-imported on demand so it stays out of the initial
// bundle; the panel only runs when the user clicks "Run terrain analysis".
let lastCloudName = 'contours'; const activeScanName = (): string => baseName(scans.activeCloud()?.name ?? lastCloudName); // exports name the active scan, not the last one opened
const analysedScanName = (): string => { const read = viewer ? terrainExportAnchor(viewer, scans.activeCloud(), terrainRunReads(analysePanel?.currentResult())).analysedName : null; return read ? baseName(read) : activeScanName(); }; // terrain exports name the scan the run read when the active scan was hidden, locked or isolated away
// The terrain-analysis orchestration (the async run path, the A-1
// stale-result token guard, the fingerprint cache, and the worker offload)
// lives in `src/app/terrainAnalysisRunner.ts`. The runner owns its own run
// state (run token, in-flight AbortController, cache-clear fn) and is wired
// up just below, once `analysePanel` exists. The panel callbacks reference
// `terrainRunner` lazily — they only fire on user input, long after the
// runner is constructed.
// --- Lazy Analyse-panel mount (v0.6 P1) ---------------------------------------
// The Analyse panel is constructed on the FIRST scan load, not at boot, so its
// whole terrain-assessment DOM-builder chain stays out of the empty-state shell.
// Until then `analysePanel` is a null sentinel: every call site is null-guarded
// (or routes through `ensureAnalysePanel()`), and the synchronous scan-route
// pass that runs during reveal records its intent in the tracking vars below so
// `hydrateAnalysePanel()` can replay it the instant the panel mounts.
let analysePanel: AnalysePanel = null as unknown as AnalysePanel;
// Desired panel state, mirrored so a panel mounted a beat AFTER the scan route
// was computed (the dynamic import resolves later) replays the correct state.
let analyseDesiredVisible = false;
let analyseExpanded = false;
let analyseScanTypeArgs: Parameters<AnalysePanel['setScanType']> | null = null;

/**
 * Construct the Analyse panel with the SAME callbacks the eager version used.
 * Split out only so the (large) opts object keeps a shallow indentation; called
 * exactly once, from `ensureAnalysePanel()`.
 */
function newAnalysePanel(
  Ctor: Awaited<ReturnType<typeof loadAnalysePanel>>['AnalysePanel'],
): AnalysePanel {
  return new Ctor({
    onRun: () => void terrainRunner.run(),
    onScanTypeChange: (override) => routeCoordinator.setTypeOverride(override),
    onSelectInterval: (m) => void terrainRunner.run(m),
    // Side-effect-free contour rebuild at the dialog's chosen FINAL interval, over
    // the SAME cached terrain core the runner uses — never mutates the panel.
    buildResultAtInterval: (m) => terrainRunner.buildResultAtInterval(m),
    // Same cached-core rebuild, generalised with the contour shape-style picker so
    // an export reflects the user's chosen interval AND line shape.
    buildResultForExport: (opts) => terrainRunner.buildResultForExport(opts),
    getExportBasename: analysedScanName, getAnnotations: (scanId) => sheetAnnotations(viewer, ownershipViewOf(viewer, runtime.layerIdentity.stableIdFor, scanId)), getSheetMeasurements: (scanId) => sheetMeasurements(viewer, ownershipViewOf(viewer, runtime.layerIdentity.stableIdFor, scanId)), getActiveScanId: () => scans.activeExportTargetId(), getFeatureCloud: (id) => viewer.getCloud(id) ?? null, getStreamClassProvenance: (id) => (viewer.streamingCloud?.id === id ? 'source' : undefined), activeClassificationEpoch: () => { const id = scans.activeId; return id ? viewer.classificationEpoch(id) : 0; }, crsRevision: () => crsService.crsRevision(), classificationEpochOf: (id) => viewer.classificationEpoch(id), activeClassCodeChanges: () => (scans.activeId ? viewer.classCodeChanges(scans.activeId) : 0), classCodeChangesOf: (id) => viewer.classCodeChanges(id), clipKey: () => terrainRunner.clipKey(), onStaleChange: () => { terrainRunner.refreshDatasetStory(analysePanel); exportPanel.refresh(); processStudio.refresh(); }, onAnalyseClipBox: () => void loadAreaAnalysis().then(({ analyseClipBox }) => analyseClipBox({ getViewer: () => viewer, crsService, runner: () => terrainRunner, showPanel: () => ensureAnalysePanel(), toast: showLassoToast })).catch(() => showLassoToast('The clip box analysis could not load. Reload the page and try again.')), getDerivedLayerHost: () => viewer.derivedLayerHost(),
    // Terrain Intelligence Report (v0.4.5): hand the report the Inspector
    // card's CURRENT Dataset Intelligence summary so the PDF's bucket labels
    // are the card's own strings (null when the card is empty — the report
    // then omits those rows rather than re-deriving them).
    getDatasetIntelligence: () => inspector.datasetIntelligence,
    // Confidence overlay (v0.4.5): the coverage tile's "Colour 3D by confidence"
    // link switches the loaded cloud to the colourblind-safe 'confidence' colour
    // mode — the same DTM-confidence grid the tile renders — and re-syncs the
    // Inspector's COLOR BY rail so the matching chip lights up. Guarded on a
    // grid existing (the link only renders after an analysis, but the scan may
    // have been closed since).
    onColorByConfidence: () => {
      if (!scans.activeId || !viewer.hasCoverageGrid()) return;
      const cloud = viewer.getCloud(scans.activeId);
      if (!cloud) return;
      // Toggle: if the confidence overlay is already on, clicking again restores
      // the colour mode that was active before it (RGB on a coloured scan), so the
      // button is always a round trip — the user is never stranded in yellow.
      if (currentColorMode === 'confidence') {
        const restore = confidenceColorPrev ?? defaultMode(cloud);
        currentColorMode = restore;
        viewer.setColorMode(scans.activeId, restore);
        inspector.setColorModes(availableModes(cloud), restore);
        visuals.syncVisuals();
        analysePanel?.setConfidenceColorActive(false);
        return;
      }
      confidenceColorPrev = currentColorMode ?? defaultMode(cloud);
      currentColorMode = 'confidence';
      viewer.setColorMode(scans.activeId, 'confidence');
      inspector.setColorModes(availableModes(cloud), 'confidence');
      visuals.syncVisuals();
      analysePanel?.setConfidenceColorActive(true);
      // The 3D overlay tints each point by the trust of the ground beneath it.
      // Points cluster over MEASURED ground, so a surface that is largely
      // interpolated still paints mostly "strong" in 3D — the interpolated share
      // sits in point-sparse voids that have little to colour. Say so, and point
      // the user at the 2D Coverage tile, which shows every cell. Only caption
      // when interpolation is a meaningful share, so a clean scan stays quiet.
      const summary = viewer.coverageGridCellSummary();
      if (summary && summary.interpFrac >= 0.2) {
        const pct = Math.round(summary.interpFrac * 100);
        showLassoToast(
          `Confidence colour shows ground-survey trust under each point. ${pct}% of the ` +
            `surface is interpolated and holds few points, so the 3D view looks mostly strong. ` +
            `The 2D Coverage tile shows the full per-cell map.`,
        );
      }
    },
    getMapContext: () => {
      const cloud = scans.activeCloud();
      // Streamed COPC / EPT scans never enter `viewer.getCloud` — their
      // recentre offset lives on the streaming source (`renderOrigin`) and
      // their CRS on `crs()`. Fall back to those when no static cloud is
      // active, so a contour export from a streamed scan keeps its world
      // origin and EPSG stamp instead of silently degrading to local frame.
      const streaming = cloud ? null : viewer.streamingCloud;
      // The gather folds every mounted layer's placement in, so a multi-layer
      // analysis is in the PROJECT frame, which the active layer's own origin
      // does not name. When the contributing layers disagree, or the active scan
      // is not one of them, publish no origin: serializeContours then omits the
      // CRS stamp rather than georeferencing to the wrong one.
      const anchor = terrainExportAnchor(viewer, cloud, terrainRunReads(analysePanel?.currentResult())); // from the layers the held result's run read, not what is shown now
      const origin = anchor.placed ? (cloud ? terrainExportOrigin(cloud.origin, viewer.layerProjectOffset(scans.activeId ?? '')) : streaming?.renderOrigin) : undefined; // less the placement the gather folded in
      const cur = crsService.current();
      // The ONE context for this export, so sheet, DXF and GeoJSON describe one
      // frame. `cur` survives only where the RESOLVED object is itself needed
      // (the lon/lat converter) and for `linearUnit`, where "no scan yet" and
      // "unknown CRS" differ and the context collapses them.
      const ctx = crsService.context();
      // Canonicalise the origin for a Y-up scan so exporters place the rotated DTM right (#5).
      const upAxis = terrainRunner.getLastSourceUpAxis();
      const placedOrigin = placedWorldOrigin(origin, upAxis);
      return {
        // All three axes: contour serialization shifts elevations by `z` so
        // exported contour levels read in real-world (e.g. orthometric) height
        // rather than the recentred local frame.
        worldOrigin: placedOrigin
          ? { x: placedOrigin[0], y: placedOrigin[1], z: placedOrigin[2] }
          : null,
        title: `${analysedScanName()}: Contours`,
        sheet: 'letter',
        isGeographic: ctx.isGeographic, sceneUpAxis: upAxis, layerUpFrame: cloud ? layerUpFrameOf(crsService, cloud, true) : null,
        crs: cur, wkt: cur?.wkt ?? null, // ACTIVE resolved CRS (override applied); Local → no WKT, never the rejected declared one (1A)
        // The resolved CRS's linear unit (same seam every other unit consumer
        // reads) so a foot-based CRS stamps DXF $INSUNITS = feet and the SVG
        // scale note says ft — and a local/unresolved frame stamps an honest
        // "unitless" rather than asserting metres. Undefined before a CRS resolves
        // ⇒ serializeContours keeps its standing metre default.
        linearUnit: cur?.linearUnit,
        resolvedUnitToMetres: resolvedHorizontalUnitToMetres(ctx, terrainRunner.getLastGroundUnitToMetres()), // RESOLVED, not declared
        resolvedCrsLabel: cur ? (cur.epsg != null ? `EPSG:${cur.epsg}` : cur.name ?? null) : null,
        // Source frame → WGS 84 lon/lat, from the resolved CRS and origin the rest of
        // this context uses; absent when it cannot be converted. Anchored at the
        // scan's origin, which the converter probes: (0,0) fails every UTM grid.
        // TWO of them, named for the frame they ACCEPT — contours arrive in world,
        // extraction render-local; one name served both, landing footprints at 0,0.
        ...lonLatMapContext(cur ?? null, origin ?? null, anchor),
        // Metres per source VERTICAL (Z) unit: the CRS's own vertical factor when
        // it declares one, else the horizontal linear factor when the frame is
        // actually resolved (GeoTIFF default: vertical follows the model's linear
        // unit — so a metre CRS reads "m", a foot CRS "ft"). A local / unknown
        // frame (linearUnit 'unknown') leaves this undefined so the deliverable
        // elevation unit + the contour interval / relief show an honest
        // "unverified" unit rather than a false metre. The complete deliverable,
        // and the Analyse panel's readiness / recommend / map-sheet notes, read this.
        verticalUnitToMetres: verticalMetresPerUnit(ctx, 'horizontal-when-known'), verticalUnitDeclared: verticalUnitDeclared(ctx, cur),
      };
    },
  });
}

/**
 * Construct + mount the Analyse panel exactly once, pulling its chunk through
 * `loadAnalysePanel()`. Idempotent and memoised: concurrent first-mounts share
 * the single in-flight promise, the next call retries a failed load, and the
 * double-construct guard means only one panel is ever built. After
 * construction it inserts into the DOM (desktop left column, or the mobile
 * sheet when that layout is active) and hydrates the tracked state.
 */
const ensureAnalysePanel = retryableOnce(() => loadAnalysePanel().then(({ AnalysePanel: Ctor }) =>
  mountPanelOnce(analysePanel, () => (analysePanel = newAnalysePanel(Ctor)), mountAnalysePanelElement, hydrateAnalysePanel)));

/**
 * Replay the tracked Analyse-panel state onto the freshly-mounted panel — the
 * "Treat as" control, visibility, expand state, and confidence-colour toggle —
 * so a panel that mounted a beat after the scan route was computed shows exactly
 * what the route asked for. Called once from `ensureAnalysePanel()`.
 */
function hydrateAnalysePanel(): void {
  if (!analysePanel) return;
  if (analyseScanTypeArgs) analysePanel.setScanType(...analyseScanTypeArgs);
  terrainRunner.refreshDatasetStory(analysePanel);
  analysePanel.setVisible(analyseDesiredVisible); if (analyseExpanded) analysePanel.expand();
  analysePanel.setConfidenceColorActive(currentColorMode === 'confidence');
  analysePanel.setClipScopeNote(terrainRunner.clipNote());
}

// Classification legend — one row per ASPRS class present in the scan, with a
// colour swatch (matching "colour by class"), a live "shown" point count, and a
// visibility checkbox. DISPLAY ONLY: a change applies the 256-entry mask to the
// GPU and re-renders the legend; it does NOT scope metrics/analysis. v0.4.1.
// The streaming cloud whose header report is currently shown, kept so a later
// class-filter toggle can re-stamp the not-class-scoped sentinel without
// re-deriving it from scratch. Null for static scans / the empty state.
let lastStreamingReportCloud: StreamingReportCloud | null = null;

const classLegendPanel = new ClassLegendPanel(); classLegendPanel.setClassifyActions({ autoClassify: () => void runDeriveClassification(), fillUnclassified: () => void runFillUnclassified() }); classLegendPanel.setHandEditedQuery(() => activeClassesHandEdited(scans.activeId, viewer)); classLegendPanel.setFrameStaleQuery(() => (scans.activeId ? viewer?.getCloud(scans.activeId)?.derivedClassificationFrameInvalid === true : false)); // derived under a frame since changed // the hint's next step and the Data tab's Auto-classify; the Data tab states hand edits

// Process Studio + tool preflight — fail-closed readiness over the Phase-1/2 services. Every live read (and its fail-closed default) is assembled in processStudioMount; these thunks only defer them, so no `viewer.*` deref runs at module top level.
const processStudio = createProcessStudioFromShell({
  getViewer: () => viewer, getActiveCloud: () => scans.activeCloud(), getActiveLayerId: () => scans.activeExportTargetId(),
  crsService, classLegend: classLegendPanel,
  resolveLayerCrs: (name, detected, identity) => crsService.resolveFor({ name, detected: detected ?? undefined, source: 'las-vlr', identity }),
  soloLayer: (id) => { layerService.soloOnly(id); showLassoToast('Only the active layer is showing. Turn the others back on in the Data tab.'); }, soloAvailable: () => layerService.buildLayerInfos().filter((i) => i.visible).length > 1, classifyScan: () => { void runDeriveClassification(); },
  focusCrs: () => { inspector.focusCrsOverride(); }, focusLayers: () => { inspector.focusLayers(); }, addDataset: () => { stage.promptAddDataset(); }, runIsForOtherScan: () => analysePanel?.runIsForOtherScan() === true, runIsStale: () => analysePanel?.runIsStale() === true, runNoContourReason: () => analysePanel?.runNoContourReason() ?? null,
});

// Manual classification-edit panel — lazy-loaded below the legend on first
// classification. `showReclassifyUi()` on availability; `hideReclassifyUi()` on detach.
let reclassifyUi: ReclassifyUi | null = null;
// Concurrent first mounts share one load, so only one panel is ever created; the next call retries a failed load.
const mountReclassifyUi = retryableOnce(async () => {
  const { createReclassifyUi } = await loadReclassifyUi();
  const ui = createReclassifyUi({
    canvas: stage.canvas,
    getViewer: () => viewer,
    getActiveId: () => scans.activeId, onArmedChange: () => refreshActivePill(),
    onToast: showLassoToast,
    onAutoClassify: async () => (await loadClassifyActions()).runDeriveClassification(classifyDeps()), subscribeRunStatus: (fn) => { void loadClassifyActions().then((m) => m.onClassifyStatus(fn)); }, // a refusal shows beside the button; a run from anywhere shows on it
    onFillUnclassified: async () => (await loadClassifyActions()).runFillUnclassified(classifyDeps()), onCancelClassify: () => { void loadClassifyActions().then((m) => m.cancelClassify()); }, onShowClassColours: () => { inspector.chooseColorMode('classification'); }, classColoursShown: () => currentColorMode === 'classification',
    onReclassified: (cls) => afterClassEdit(classLegendPanel, cls), presentClasses: () => classLegendPanel.classSummary().map((c) => c.code), pointFormat: () => scans.activeCloud()?.metadata?.pointFormat, classifierFrame: () => crsService.context(),
  });
  classLegendPanel.element.append(ui.element); // rides with the legend onto the Classes page
  reclassifyUi = ui; crsService.subscribe(() => ui.refresh()); // the caption names steps the frame lets run
});
let reclassifyNote: HTMLElement | null = null; async function showReclassifyUi(): Promise<void> {
  if (reclassifyUi) { reclassifyUi.setVisible(true); reclassifyUi.refresh(); return; }
  reclassifyNote?.remove(); reclassifyNote = null;
  try { await mountReclassifyUi(); } catch { classLegendPanel.element.append(reclassifyNote = chunkFailureNote({ key: 'class-editing', what: 'Class editing', retry: () => void showReclassifyUi() })); return; } // on the page: a toast would go while the controls stay missing
  // Cast: TS can't see the load reassign the outer `let` across the await.
  (reclassifyUi as ReclassifyUi | null)?.setVisible(true);
}
function hideReclassifyUi(): void { reclassifyUi?.setVisible(false); }

classLegendPanel.onChange((visibility) => {
  viewer.applyClassVisibility(visibility);
  // Re-run the scan report so its class-dependent figures (count, density,
  // coverage) and their honesty stamps update live with the filter. Guarded so
  // a metrics failure never blocks the GPU mask the user just toggled.
  try {
    refreshScopedReport();
  } catch (err) {
    if (debug) console.warn('[class-legend] scoped report refresh threw', err);
  }
});
classLegendPanel.onPaletteChange((on) => {
  // The colourblind toggle also re-themes the categorical status dots (Dataset
  // Intelligence tier dots + confidence chip) via a body class.
  document.body.classList.toggle('olv-cvd', on);
  // Persist the choice and recolour any classification view in place. Only the
  // classification pass reads the class palette; the legend repaints its own swatches.
  persistPrefs();
  if (currentColorMode === 'classification') {
    if (scans.activeId) viewer.setColorMode(scans.activeId, 'classification');
    if (viewer.hasStreamingCloud) viewer.setStreamingColorMode('classification');
  }
  analysePanel?.refreshForPalette(); // coverage tile follows the colourblind preference, live
});

/**
 * Re-render the Inspector's scan report under the current class filter. Routes
 * to the static module path (re-runs `runModules` with the derived scope) or
 * the streaming header path (re-stamps the not-class-scoped sentinel), matching
 * however the active scan was opened.
 */
function refreshScopedReport(): void {
  // Keep the point-inspector's copy / JSON scope stamp in lockstep with the
  // live filter — a point copied while filtering must carry the scope.
  syncInspectClassScope();
  if (viewer.isStreamingActive()) {
    const cloud = lastStreamingReportCloud;
    if (cloud) {
      inspector.setReport(
        runStreamingModules(cloud, crsService.context(), classLegendPanel.getVisibility().isFiltered()),
      );
    }
    return;
  }
  const cloud = scans.activeCloud();
  if (cloud) inspector.setReport(runModules(cloud, currentClassScope(cloud)));
}
// Streaming node-ready: fold each newly-decoded node's classification into the
// legend so a class first seen at depth appears as a new row. The session ledger
// counts each node id once, so an evicted node that streams back in is not added
// twice. The legend keeps its current visibility (default visible, but left
// hidden if the user isolated a class), so a late arrival never re-reveals points.
// Deferred: `viewer` is null until the lazy Viewer chunk resolves, so this hook
// must be attached inside viewerLoaded (a top-level `viewer.*` write throws at
// module load and breaks startup — caught by lint:main-deferral).
void viewerLoaded.then(() => {
  viewer.onStreamingNodeClasses = (nodeId, classes) => {
    const fresh = runtime.streamingClasses.record(nodeId, classes);
    if (!fresh) return; // already counted this session: an evicted node re-decoded
    if (!classLegendPanel.hasClasses()) {
      classLegendPanel.setClasses(fresh, undefined, viewer.streamingCloud?.pointFormat); // clears the streaming flag, re-set next; a COPC declares its format
      classLegendPanel.setStreamingMode(true);
      if (classLegendPanel.hasClasses()) classLegendPanel.show();
    } else classLegendPanel.mergeClasses(fresh);
    // A late-arriving class can change the present-class total, so refresh the
    // inspector's scope stamp ("k of M classes") to keep M accurate.
    syncInspectClassScope(); processStudio.refreshOnClassCodes(classLegendPanel.presentCodes()); // and the Quality checks, once a new class code arrives
  };
  // Re-evaluate the scan-type routing as the streaming cloud fills in. The
  // open-time `revealAnalysePanel` runs when only a sparse coarse level may be
  // resident, so a 360 house can read as terrain early; once enough geometry
  // has streamed in, re-classify and re-route (only if the verdict changes).
  // Debounced + growth-gated so a burst of node-ready events can't thrash.
  // Colour-context changes (mode / trim / cloud / unit, static AND
  // streaming) drive the live colorbar legend through one seam.
  viewer.onColorContextChanged = refreshColorbarOverlay;
  viewer.onStreamingNodeReady = () => {
    // Seed the elevation + intensity filter controls once the first node is
    // resident (idempotent + guarded, so it runs a single time per streaming
    // scan). Fixes the streaming filter controls staying hidden.
    visuals.seedStreamingFilterExtents();
    // The cloud-global colour ranges reseed as coarser nodes arrive
    // (StreamingRenderer.onNodeReady) — keep the legend's window in step.
    // The overlay no-ops on an unchanged spec, so this per-node call is free.
    refreshColorbarOverlay();
    // A manual (non-auto) "Treat as" choice pins the routing exactly like the
    // "Run terrain anyway" override — a late streaming node must not flip it.
    routeCoordinator.onStreamingNodeReady(); compass.refresh(); exportPanel.refreshSummarySoon(); terrainRunner.onStreamingNodeReady(); // the cube, the Export count and the Dataset Story follow the nodes
  };
  // GPU render-stage failures (shader-compile / pipeline-creation) surface on the
  // WebGPU device's uncaptured-error channel AFTER decode + attach resolved; without
  // this hook the canvas stays blank with no reason shown. Route it to both surfaces
  // a scan can be opened from (drop-zone toast, catalog status line). De-duplicated
  // inside the Viewer, so this fires once per distinct error. WebGL context loss and
  // restore reach the same toast through the device-notice binder, which also shows the one-time software renderer notice.
  void loadDeviceNotice().then((m) => m.bindDeviceNotices(document, dropZone, appToast().show)).catch(() => {});
  viewer.onGpuError = (message) => {
    const friendly = `The GPU couldn't render this scan (${message}). Try a smaller scan, reload the page, or update your browser/GPU drivers.`;
    dropZone.setError(friendly);
    catalogPanel.showOpenError(friendly);
  };
});

// The last non-terrain analysis the ObjectPanel rendered lives on the route
// coordinator (`routeCoordinator.spaceExport()`), captured so the panel's export
// buttons build from the SAME positions + metrics + unit factor that produced
// the on-screen numbers. Null while terrain / empty.

// The routing gather that fills `lastSpaceExport` is capped at 60 k points —
// plenty for classification + metrics, far too sparse for tracing 2–5 cm wall
// cells on a multi-room scan (the wall-height slice of a 60 k sample of a
// 400 m² interior leaves ~1 return per wall cell and the plan fragments).
// Floor-plan extraction therefore re-gathers at the terrain-analysis budget;
// the routing snapshot stays as the metrics source AND the fallback when the
// fresh gather fails (e.g. mid-stream).
/** Live identity for the space-export freshness check. */
const spaceCtxCurrent = (c: SpaceExportContext): boolean =>
  spaceContextStillCurrent(c, { targetId: scans.activeExportTargetId(), crsRevision: crsService.crsRevision(), clipKey: terrainRunner.clipKey() }) && routeCoordinator.spaceExport() === c; // and still the report on screen: hiding or locking its scan drops it

const FLOORPLAN_GATHER_POINTS = 300_000;

/**
 * Floor-plan extraction DEFAULTS plumbed into both export paths (PDF report +
 * standalone SVG sheet) so the two NEVER diverge. These are the v0.4.6 knobs
 * the pipeline exposes — the adaptive wall-band toggle and the axis-snap
 * policy — pinned here at sane defaults:
 *   - `adaptiveBand: true` — re-centre the wall slice on the detected
 *     wall-evidence z-peak so countertop / industrial scans whose walls sit
 *     outside the standard 0.7–1.8 m band still slice correctly; the fixed
 *     band is kept when no clear peak is found (so normal rooms are unchanged).
 *   - `snapMode` left at the module default ('auto' — snap only on a genuinely
 *     bimodal ~90° direction histogram).
 * v0.4.7: the ObjectPanel now exposes a compact "Floor plan options" control
 * (Walls Auto/Square/As-is → snap auto/strong/off, plus an Adaptive-height
 * toggle). Both callers spread this defaults object FIRST and then the panel's
 * live `objectPanel.floorPlanOptions()` selection, so user choices win while
 * the defaults still seed an export taken before any interaction. Because both
 * paths spread the same panel object, the report PDF's embedded plan and the
 * standalone sheet stay extracted with identical settings by construction.
 */
const FLOORPLAN_OPTIONS = {
  adaptiveBand: true,
} as const;

/** Densest available positions for floor-plan extraction (fallback: ctx). */
// --- Lazy Object/Space-panel mount (v0.6 P1, step 2) --------------------------
// Object-scan panel — shown instead of terrain analysis for compact 3-D scans
// (phone scans of objects / rooms). "Run anyway" reveals + runs the terrain
// pipeline if the shape detector misjudged the scan. Constructed on the FIRST
// scan load, not at boot, so its DOM-builder chain — and the `scanTypeControl`
// it shares only with the (now-lazy) Analyse panel — stay out of the empty-state
// shell. Until then `objectPanel` is a null sentinel: every call site is
// null-guarded (or routes through `ensureObjectPanel()`), and the synchronous
// scan-route pass records its intent in the tracking vars below so
// `hydrateObjectPanel()` can replay it the instant the panel mounts.
let objectPanel: ObjectPanel = null as unknown as ObjectPanel;
// Desired panel state, mirrored so a panel mounted a beat AFTER the scan route
// was computed (the dynamic import resolves later) replays the correct state.
let objectDesiredVisible = false;
let objectScanTypeArgs: Parameters<ObjectPanel['setScanType']> | null = null;
// The last content the route asked the panel to render (showSpace / showObject),
// captured verbatim so a panel that mounts after the route ran shows the same
// report — not a stale empty state. Null before any non-terrain route.
let objectContent:
  | { readonly kind: 'space'; readonly args: Parameters<ObjectPanel['showSpace']> }
  | { readonly kind: 'object'; readonly args: Parameters<ObjectPanel['showObject']> }
  | null = null;

/**
 * Construct the Object/Space panel with the SAME callbacks the eager version
 * used. Split out only so the (large) opts object keeps a shallow indentation;
 * called exactly once, from `ensureObjectPanel()`.
 */
function newObjectPanel(
  Ctor: Awaited<ReturnType<typeof loadObjectPanel>>['ObjectPanel'],
): ObjectPanel {
  return new Ctor({
    onRunTerrainAnyway: () => {
    // "Run terrain contours anyway" is the explicit, equivalent twin of the
    // "Treat as: Terrain" override — route both through the same path so the
    // control, the panels, and the streaming pin stay in sync.
    routeCoordinator.setTypeOverride('terrain');
  },
  onScanTypeChange: (override) => routeCoordinator.setTypeOverride(override),
  // Build + download the one-page Space / Object report (lazy pdf-lib). For an
  // interior scan, the density-derived floor-plan sketch is embedded too. The
  // small dedicated provenance is built inside buildSpaceReportPdf from these
  // exact inputs, so the PDF can never disagree with the panel.
  onExportReport: async () => {
    const ctx = routeCoordinator.spaceExport();
    if (!ctx) return;
    const { buildSpaceReportPdf, sheetStyle, exportLocale } = await loadSpaceReportPdf();
    if (!spaceCtxCurrent(ctx)) throw new Error(SPACE_CONTEXT_MOVED);
    let floorPlan = null;
    if (ctx.spaceKind === 'interior') {
      const { extractFloorPlan } = await loadFloorPlan();
      // A SECOND await, and the gather below reads live state, so the check is
      // owed again here: guarding only the first one left the same window open.
      if (!spaceCtxCurrent(ctx)) throw new Error(SPACE_CONTEXT_MOVED);
      // Fresh dense gather: the 60 k routing snapshot is too sparse for wall
      // tracing (see FLOORPLAN_GATHER_POINTS).
      floorPlan = extractFloorPlan(floorPlanPositions(viewer, ctx, FLOORPLAN_GATHER_POINTS), {
        upAxis: ctx.upAxis,
        unitToMetres: ctx.unitToMetres, verticalUnitToMetres: ctx.verticalUnitToMetres, unitKnown: ctx.unitKnown,
        maxSamples: FLOORPLAN_GATHER_POINTS,
        ...FLOORPLAN_OPTIONS,
        // User-tunable wall-snapping + adaptive-band selections from the panel
        // (defaults mirror FLOORPLAN_OPTIONS); spread last so they win.
        ...objectPanel.floorPlanOptions(),
      });
    }
    const bytes = await buildSpaceReportPdf({
      space: ctx.space,
      object: ctx.object,
      name: ctx.basename, combinedWith: ctx.combinedWith,
      softwareVersion: __APP_VERSION__,
      metricVersion: TERRAIN_METRIC_VERSION,
      generatedAt: new Date(),
      unitToMetres: ctx.unitToMetres, coverageNote: ctx.coverageNote, truncation: ctx.truncation,
      floorPlan,
      // The embedded plan's dimension line follows the live measurement unit
      // system, exactly like the standalone SVG sheet below; the language is the one chosen beside the button.
      unitSystem: viewer.measure.unitSystem, locale: exportLocale(),
    }, { style: sheetStyle() });
    if (!spaceCtxCurrent(ctx)) throw new Error(SPACE_CONTEXT_MOVED); downloadFileBytes(`${ctx.basename}-space-report.pdf`, bytes, 'application/pdf'); // the build is an await too: a CRS change during it re-measured the panel
  },
  // Build + download the interior-only floor plan as a standalone SVG sheet.
  // v0.4.5: real wall-extraction pipeline (wall-band slice → density mask →
  // vectorised walls), labelled with its honest basis by the renderer itself.
  // Dimension / scale-bar units follow the live measurement unit system.
  onExportFloorPlan: async () => {
    const ctx = routeCoordinator.spaceExport();
    if (!ctx || ctx.spaceKind !== 'interior') return;
    const { extractFloorPlan, floorPlanSvg, sheetStyle, exportLocale } = await loadFloorPlan();
    if (!spaceCtxCurrent(ctx)) throw new Error(SPACE_CONTEXT_MOVED);
    // Fresh dense gather: the 60 k routing snapshot is too sparse for wall
    // tracing (see FLOORPLAN_GATHER_POINTS).
    const plan = extractFloorPlan(floorPlanPositions(viewer, ctx, FLOORPLAN_GATHER_POINTS), {
      upAxis: ctx.upAxis,
      unitToMetres: ctx.unitToMetres, verticalUnitToMetres: ctx.verticalUnitToMetres, unitKnown: ctx.unitKnown,
      maxSamples: FLOORPLAN_GATHER_POINTS,
      ...FLOORPLAN_OPTIONS,
      // User-tunable wall-snapping + adaptive-band selections from the panel
      // (defaults mirror FLOORPLAN_OPTIONS); spread last so they win.
      ...objectPanel.floorPlanOptions(),
    });
    const svg = floorPlanSvg(plan, { title: ctx.basename, unitSystem: viewer.measure.unitSystem, linearUnit: ctx.space?.linearUnit, style: sheetStyle(), locale: exportLocale() });
    downloadFileBytes(`${ctx.basename}-floorplan.svg`, new TextEncoder().encode(svg), 'image/svg+xml');
    // Surface a one-glance confidence read in the panel. Computed here, inside
    // the already-loaded lazy floor-plan chunk, so the panel needs only the
    // plain struct (no heavy floor-plan code in its bundle).
    const { floorPlanConfidence } = await loadFloorPlanConfidence();
    objectPanel.showFloorPlanSummary(floorPlanConfidence(plan));
  },
  });
}

/**
 * Construct + mount the Object panel exactly once, pulling its chunk through
 * `loadObjectPanel()`. Idempotent and memoised: concurrent first-mounts share
 * the single in-flight promise, the next call retries a failed load, and the
 * double-construct guard means only one panel is ever built. After
 * construction it inserts into the DOM (desktop left column, or the mobile
 * sheet when that layout is active) and hydrates the tracked state. Mirrors
 * `ensureAnalysePanel`.
 */
const ensureObjectPanel = retryableOnce(() => loadObjectPanel().then(({ ObjectPanel: Ctor }) =>
  mountPanelOnce(objectPanel, () => (objectPanel = newObjectPanel(Ctor)), mountObjectPanelElement, hydrateObjectPanel)));

/**
 * Replay the tracked Object-panel state onto the freshly-mounted panel — the
 * "Treat as" control, the last space/object report content, and visibility — so
 * a panel that mounted a beat after the scan route was computed shows exactly
 * what the route asked for. Called once from `ensureObjectPanel()`.
 */
function hydrateObjectPanel(): void {
  if (!objectPanel) return;
  if (objectScanTypeArgs) objectPanel.setScanType(...objectScanTypeArgs);
  if (objectContent) {
    if (objectContent.kind === 'space') objectPanel.showSpace(...objectContent.args);
    else objectPanel.showObject(...objectContent.args);
  }
  objectPanel.setVisible(objectDesiredVisible);
}

// Terrain-analysis runner — extracted into `src/app/`. Constructed here, after
// `analysePanel`, so the panel/object-panel callbacks above (which fire only on
// user input) can drive it. Reads the lazy `viewer` and the `scans.activeId`
// selection through getters so no top-level `viewer.*` dereference is added.
let phoneSheet: MobileSheet | null = null;
const terrainRunner = createTerrainAnalysisRunner({
  getViewer: () => viewer,
  getScanFacts: () => processStudio.facts(),
  // The panel is lazy-mounted (ensureAnalysePanel), so the runner reads it
  // through a getter — never captures the boot-time null sentinel. Every runner
  // entry point (onRun / onSelectInterval callbacks, the "run anyway" hatches)
  // fires only after the panel has mounted, so this always resolves non-null.
  getAnalysePanel: () => analysePanel,
  getActiveId: () => scans.activeExportTargetId(), runCrsRefusal: () => terrainBlockReason(viewer, scans.activeCloud(), crsService), // streaming leaves activeId null; a run reading another scan in another CRS is refused
  crsService, buildStoryInputs: buildCurrentStoryInputs, getRecoverySource: (id) => (reducedById.get(id) === true ? (sourceFileById.get(id) ?? null) : null),
  // When a terrain analysis lands, adopt its DTM-confidence grid on the Viewer
  // so the 3D "Coverage" colour mode (and its colourblind-safe "Confidence"
  // twin) can tint the cloud by trust, and enable the (until-now disabled)
  // gated colour chips. The grid the colour modes sample is exactly the
  // per-cell confidence the dashed-contour evidence uses.
  onResult: (result) => {
    const d = result.dtm;
    viewer.setCoverageGrid({
      confidence: d.confidence,
      coverage: d.coverage,
      cols: d.cols,
      rows: d.rows,
      cellSizeM: d.cellSizeM,
      originH1: d.originH1,
      originH2: d.originH2,
    });
    inspector.setCoverageAvailable(true); exportPanel.refreshHealth(); // the run's analysed basis and read layers are in place now
    processStudio.markProduced(productsMadeByRun(result)); // the DTM, and the contours only when lines were drawn
    // Fold the run's measured facts into the Dataset Intelligence card: the
    // walked count the terrain report's "Analysed points" row prints, the
    // engine coverage mode, the mean cell confidence and the ground-return
    // share — so card and PDF agree and no row shows a header constant as a
    // measurement. The stale-result guard skips closed/replaced scans.
    inspectorCards.noteTerrainRun({ ...result, analysedPointCount: analysePanel?.currentAnalysedBasis()?.analysedPointCount }); // the report's analysed basis, not the ground returns
    // Fold the run's ENGINE-DERIVED terrain complexity (the VRM/TPI summary
    // computed alongside the core, off the interactive path) into the card:
    // the band label replaces the header-time heuristic and the numeric
    // median + IQR with window and units rides as the row's hover detail. A
    // run that measured nothing (null summary/band) leaves the row honest.
    const cx = result.drawnArea ? null : result.complexity;
    inspectorCards.noteTerrainComplexity(
      cx && cx.band ? { bucket: cx.band, label: cx.bandLabel, detail: cx.detail } : null,
    );
    // On a phone the sheet sits at 'peek', so the verdict lands below the fold.
    // Open it at the top of its page, where the verdict leads (no-op on desktop).
    phoneSheet?.revealResult('analyse', '.olv-ws-task');
  },
});

// A class edit stales the terrain cache, any on-screen grade and the legend
// counts; `noteClassificationEdited` drops the cache, caveats the result and
// recounts. An undo of a first attach also returns the legend to empty.
void viewerLoaded.then((v) => {
  v.onClassificationEdited = (id) => { inspector.compareDifference.dropStale(); noteClassificationEdited({
    classification: v.getCloud(id)?.classification, provenance: legendProvenance(v.getCloud(id)), mark: v.getCloud(id)?.classMark, active: id === scans.activeId, scan: id,
    legend: classLegendPanel,
    clearTerrainCache: () => terrainRunner.abortAndClearCache({ keepResult: !classEditEndsLabRuns(analysePanel, id), editedScan: id }), // an edit on a scan the held result did not read keeps that result whole
    noteStale: (m) => noteClassEditOnPanel(analysePanel, id, m), // caveats a result whose run read the edited scan; re-keys the Feature candidates either way
  });
  if (id === scans.activeId) { if (!v.getCloud(id)?.classification) refreshClassLegend(); syncColorModeForActive(); } // the Class chip follows codes appearing (a first derive) or going; the colours stay the user's choice
  reclassifyUi?.refresh(); processStudio.refresh(); exportPanel.refresh(); if (id === scans.activeId) refreshScopedReport(); inspectorCards.refreshTerrainFreshness(); }; // the Scan Report's class line and the card follow the edit
});

// Per-cloud source files + reduced flags, so the Export panel can re-decode a
// local file at full resolution (the viewer keeps only the display-reduced
// cloud for large scans). Streamed/remote scans have no entry here.
const sourceFileById = new Map<string, File>();
const reducedById = new Map<string, boolean>();

// In-project "Export / Convert" panel — converts the open cloud to LAS / XYZ
// / ASC with the same CRS options as the splash batch converter. The engine
// (proj4) is imported lazily on Export, so this panel adds nothing heavy.
// Streaming export snapshot — the Convert lane exports the resident (decoded-
// so-far) points of a streaming scan. Building it concatenates every frontier
// node, so it is materialised only at the actual Export click: the panel's live
// summary reads the allocation-free `summaryInfo`, and the pending check uses
// `exportFrontierPointTotal`, so nothing else reaches here. It is deliberately
// NOT memoised — the old resident-count key returned a stale coarse snapshot
// when the frontier changed composition (parent → children) at the same total
// count. A fresh snapshot is always the current frontier.
function streamingExportCloud(): PointCloud | null {
  // `viewer` is null until the lazy Viewer chunk resolves; guard the deref.
  const sc = viewer?.streamingCloud;
  if (!sc) return null;
  return viewer.snapshotResidentCloud();
}

/** Origin + CRS + name for the active scan; the rules live in `src/app/reportExport.ts`. */
function exportGeoContext(): GeoExportContext { return runExportGeoContext(reportExportDeps); }
/** The active scan's resolved up-axis (`app/layerUpFrames.ts`), the per-layer rule every lon/lat, footprint and frame gate shares. */
const activeUpAxis = () => activeSpatialUpAxis({ activeCloud: () => scans.activeCloud(), streaming: () => !!viewer?.streamingCloud, crs: crsService });

/**
 * The running-app seam the two KML products write through (see
 * `src/app/kmlActions.ts`). Accessors, not snapshots, so the lazily-bound Viewer
 * and the current CRS are read at call time.
 */
const kmlDeps: KmlActionDeps = {
  hasViewer: () => Boolean(viewer),
  geo: exportGeoContext,
  crsCurrent: () => crsService.current(),
  upAxis: activeUpAxis, isGeographic: () => crsService.context().horizontalMetricRefused, verticalRefused: () => crsService.context().verticalMetricRefused, // RESOLVED axis and frame permissions
  annotations: () => viewer?.annotate.getAnnotations() ?? [],
  measurements: () => viewer?.measure.getMeasurements() ?? [], layerCount: () => viewer?.clouds().length ?? 0, sceneOffset: () => (scans.activeId ? viewer?.layerProjectOffset(scans.activeId) ?? null : null), measurementOwnership: () => (viewer ? ownershipViewOf(viewer, runtime.layerIdentity.stableIdFor, scans.activeId) : { layers: [], activeViewerId: null }),
  viewpoints: () => viewBookmarks.savedViews.map((v) => ({ name: v.name, position: v.pose.position, target: v.pose.target })),
  worldUp: () => viewer.measure.worldUp,
  unitToMetres: () => viewer.measure.unitToMetres,
  // Static: the bounds of the points actually loaded. Streaming: the LAS header
  // extent, which the source DECLARES and can be wider than the nodes fetched so
  // far — different claims, so the basis travels into the file. So does the
  // up-axis: X/Y is the horizontal plane only in a Z-up frame, and the footprint
  // gate refuses the rest. Streaming COPC/EPT are LAS-derived, hence Z-up.
  scanExtent: () => {
    const c = scans.activeCloud();
    if (c) {
      const b = c.bounds();
      return {
        extent: { minX: b.min[0], minY: b.min[1], maxX: b.max[0], maxY: b.max[1] },
        basis: 'the resident points', upAxis: activeUpAxis(),
      };
    }
    const b = viewer?.streamingCloud?.dataBounds();
    if (!b) return null;
    return {
      extent: { minX: b[0], minY: b[1], maxX: b[3], maxY: b[4] },
      basis: 'the declared header extent', upAxis: 'z',
    };
  },
  // Resident points for the convex-hull outline: a Z-up static cloud only.
  // Streaming and Y-up read null and keep the declared-extent rectangle.
  scanHullPositions: () =>
    ((c) => (c && activeUpAxis() === 'z' ? c.positions : null))(scans.activeCloud()),
  baseName: (name) => baseName(name),
  downloadText: (filename, text) => downloadText(filename, text),
  setError: (message) => dropZone.setError(message),
  loadKmlExport,
};

// Bind the measurement-export orchestration to the live measure state, the
// resolved export frame, and the lazy serializers (see measurementExportActions).
const measurementExportActionDeps = (v: Viewer): MeasurementExportActionDeps => ({
  measure: v.measure,
  geo: exportGeoContext,
  layers: { view: v, stableIdFor: runtime.layerIdentity.stableIdFor }, frameSource: { activeId: () => scans.activeId, activeGeo: exportGeoContext, activeUpAxis, cloud: (id) => v.getCloud(id), classificationEpoch: (id) => v.classificationEpoch(id), crs: crsService }, refuse: (m) => dropZone.setError(m), upAxis: activeUpAxis,
  baseName,
  downloadText,
  downloadCsv: downloadSpreadsheetCsv,
  loadMeasurementExport,
  loadMeasurementReport,
  activeClassificationEpoch: () => (scans.activeId ? v.classificationEpoch(scans.activeId) : 0),
  appVersion: __APP_VERSION__,
  now: () => new Date().toISOString(),
});

const exportPanel = new ExportPanel({
  exportHealth: (opts) => (hasScan() ? buildExportHealth({ ...buildCurrentStoryInputs(), pointExportFullRead: opts?.pointExportFullRead === true }) : null),
  onExport: (format) => runPointExport(format, { activeCloud: () => scans.activeCloud(), activeId: () => scans.activeId, view: () => viewer ?? null, clipOffset: () => (scans.activeId ? viewer.layerProjectOffset(scans.activeId) : null), crs: () => crsService.current(), isGeographic: () => crsService.context().isGeographic, baseName }, { loadExporters, download: downloadFileBytes, progress: dropZone }),
  onExportImage: (mode) =>
    exportImageAction(mode, {
      getViewer: () => viewer,
      getProgress: () => dropZone,
      scans,
      baseName,
      currentClassScopeStamp,
      withoutReferencePlane: (render) => inspector.referencePlane?.without(render) ?? render(),
    }),
  // A PDF report from the live scan state, annotations and measurements; the
  // `src/report/` module and pdf-lib load on the first click (reportExport.ts).
  onExportReport: (templateId) => exportReportPdf(templateId),
  // Allocation-free summary for the live panel — NEVER snapshots the streaming
  // resident set (that ~150 MB materialization is deferred to the Export click
  // via getCloud below). Reads scalar facts (resident count, colour/CRS
  // capabilities) plus a static cloud's class buffer by reference, never a copy.
  summaryInfo: () => {
    // `viewer` is null until the lazy Viewer chunk resolves, and ExportPanel's
    // constructor calls this (via _renderSummary) during startup — before that.
    // Optional-chain both derefs, exactly like isReduced / streamingExportCloud;
    // an explicit `viewer == null` check would trip TS2367 (viewer is typed
    // non-null via a cast). No viewer ⇒ nothing exportable yet.
    const rc = resolvedExportCrs(crsService.current()); // panel==writer CRS label
    if (scans.activeId != null) {
      const c = viewer?.getCloud(scans.activeId);
      if (!c) return null;
      return {
        pointCount: c.pointCount,
        hasRgb: c.colors != null,
        hasGpsTime: c.gpsTime != null,
        crsName: rc.name,
        hasWkt: rc.wkt != null,
        ...exportClassFacts(c),
      };
    }
    const sc = viewer?.streamingCloud;
    if (!sc) return null;
    return {
      // The frontier total, not the resident total: an export drops ancestor
      // nodes that have a resident descendant, so counting every resident point
      // promised roughly twice the points and bytes the write delivered.
      pointCount: viewer.exportFrontierPointTotal(),
      hasRgb: sc.availableColorModes().includes('rgb'),
      // Only what THIS source's metadata establishes; see streamingHasGpsTime.
      hasGpsTime: streamingHasGpsTime(sc),
      crsName: rc.name,
      hasWkt: rc.wkt != null,
      // Streaming classification is read straight from the source records — a
      // decode never derives it — so it is 'source' when the schema carries it.
      classProvenance: sc.availableColorModes().includes('classification') ? 'source' : 'none', spectral: streamedSpectral(sc),
    };
  },
  getCloud: () => (scans.activeId ? viewer.getCloud(scans.activeId) ?? null : streamingExportCloud()),
  // Resolved source CRS (override applied), so a convert/export uses the CRS the
  // user chose, not the file's rejected declared one (blocker #2D). Same authority
  // the Inspector and Studio read (C7).
  getResolvedSourceCrs: () => crsService.current(),
  // Pending = a streaming cloud is attached but its export frontier is still
  // empty. Read the allocation-free frontier count rather than materialising a
  // snapshot just to test it for null.
  isStreamingPending: () => viewer?.streamingCloud != null && viewer.exportFrontierPointTotal() === 0, streamCrop: { sourceTotal: () => (viewer && viewer.clouds().length === 0 && ((viewer.streamingCloud?.kind === 'copc' && viewer.streamingDecoder) || streamedFileHeld(viewer.streamingCloud)) ? viewer.streamingCloud!.sourcePointCount : null), wholeFile: () => viewer?.streamingCloud?.kind === 'tiles', read: (c, signal, progress) => loadStreamCropExport().then((m) => (viewer?.streamingCloud?.kind === 'tiles' ? m.readStreamFileCrop : m.readStreamCrop)(viewer, c, signal, progress)) }, // full resolution of a streamed COPC inside the clip box, or of a LAS or LAZ streamed from disk read again from its file (app/streamCropExport.ts)
  getActiveClip: () => viewer.getClip(), getActiveClipOffset: () => (scans.activeId ? viewer.layerProjectOffset(scans.activeId) : null), getActiveScanId: () => scans.activeExportTargetId(), runAction: (id) => ensureActionRegistry().then((r) => r.find((a) => a.id === id)?.run()),
  ...exportLayerHooks({ scans: { get activeId() { return scans.activeId; }, setActive: activateLayer }, viewer: () => viewer, sourceFiles: sourceFileById, reduced: reducedById, reopen: handleFile, removeLayer: removeCloud, notify: showLassoToast, findingsRevision: (id) => exportPanel.findingsLedger()?.revisionFor(id) ?? 0, inCompare: (id) => inspector.compareDifference.involves(id), handOver: (from, to) => handOverLayerWork(runtime.layerIdentity, viewer, from, to, inspector) }),
  hasClassEdits: () => activeScanHasClassEdits(scans.activeId, viewer), pointExportRefusal: () => pointExportRefusalOf(viewer?.streamingCloud, scans.activeId),
  // A streaming snapshot exports only resident points, so it is a reduced subset
  // until the whole cloud lands, by the same test as the story's scope (a
  // preview sample never lands), flagged so the status reads "reduced view".
  isReduced: () => {
    if (scans.activeId != null) return reducedById.get(scans.activeId) === true;
    // `viewer` is null until the lazy Viewer chunk resolves, and ExportPanel's
    // constructor calls this (via _renderFullResRow) during startup — before
    // that. Optional-chain the deref: with no viewer there is no streaming
    // cloud, so nothing is a reduced view yet. (An explicit `viewer == null`
    // check would trip TS2367 since `viewer` is typed non-null via a cast.)
    return streamIsReducedView(viewer?.streamingCloud);
  },
  getFullCloud: async (purpose) => {
    const f = scans.activeId ? sourceFileById.get(scans.activeId) : null;
    if (!f) return null;
    // Full-resolution re-decode reads the whole file into memory and expands it
    // into typed attribute arrays — several × the file size at peak. A user can
    // preview a multi-GB scan fine, then crash the tab on full-res export, so
    // confirm before decoding a large source. The confirm pulls the dialog +
    // byte formatter, so it's lazy-loaded here (full-res export is a deliberate
    // action) to keep it out of the eager startup chunk. Declining aborts.
    const { readFullExportSource } = await loadConfirmFullExport(); // refuses over the whole-file cap before reading
    const buffer = await readFullExportSource(f, purpose);
    return buffer ? decodeFull(buffer, f.name) : null;
  },
  // Called synchronously while the ExportPanel builds its Products lane — which
  // happens before the lazy `viewer` chunk resolves, so it must tolerate a null
  // viewer (return 0) instead of dereferencing it and crashing app init.
  measurementCount: () => (viewer ? viewer.measure.getMeasurements().length : 0),
  // Measurement deliverables — orchestration lives in measurementExportActions.
  exportMeasurements: async (format) => {
    if (!viewer) return;
    await (await loadMeasurementExportActions()).exportMeasurementsFile(format, measurementExportActionDeps(viewer));
  },
  exportIntegrityReport: async () => {
    if (!viewer) return;
    await (await loadMeasurementExportActions()).exportMeasurementIntegrityReport(measurementExportActionDeps(viewer));
  },
  collectMeasurementFindings: async () => {
    if (!viewer) return [];
    return (await loadMeasurementExportActions()).collectMeasurementFindings(measurementExportActionDeps(viewer));
  },
  activeFindingsTargetId: () => scans.activeExportTargetId(), // ledger owner
  exportFindingsReport: (findings, isCurrent) => (viewer ? runFindingsExport(loadMeasurementExportActions, measurementExportActionDeps(viewer), findings, isCurrent) : Promise.resolve('stale' as const)),
  exportKml: () => void exportSiteKml(kmlDeps),
  kmlStatus: () => siteKmlStatus(kmlDeps),
  exportScanFootprint: () => void exportScanFootprintKml(kmlDeps),
  scanFootprintStatus: () => scanFootprintStatus(kmlDeps), measurementGeoJsonStatus: ((read) => () => read(viewer ? measurementExportActionDeps(viewer) : null))(measurementGeoJsonButton(loadMeasurementExportActions, () => exportPanel.refresh())),
});

// Drive the Export panel's Coordinate-System auto-collapse from the CRS service:
// an ungeoreferenced (local / unknown) scan has no real-world CRS to keep /
// assign / reproject, so the step collapses to a one-line note. A georeferenced
// scan behaves exactly as before. Fires on every resolve / override change, plus
// once here to seed the initial (no-scan ⇒ collapsed) state.
wireFrameChange({
  crsService,
  onResolved: (resolved) => { exportPanel.setCrsKnown(crsIsKnown(resolved), declaredLocalFrameName(resolved)); if (resolved) { processStudio.refresh(); processStudio.panel.show(); } else { processStudio.clearProduced(); processStudio.panel.hide(); } }, // reveal on scan load, hide + reset produced on close
  cancelFullCloudGrade: () => streamingUi.cancelGrade(),
  invalidate: () => viewer?.invalidateDerivedClassificationsForFrame() ?? [], filled: (id) => viewer?.getCloud(id)?.classMark.filled === true,
  clearTerrainCache: () => terrainRunner.abortAndClearCache(), endLabRuns: () => terrainRunner.endLabRuns(), frame: () => crsService.context(),
  noteStale: (m, ids) => noteFrameChangeOnPanel(analysePanel, ids, m), restate: () => analysePanel?.restateStaleNotice(), announce: showLassoToast, refreshClasses: () => classLegendPanel.refreshFrameStale(), // the derived-class notice only on a run that read one of those scans; the frame notice otherwise
});
exportPanel.setCrsKnown(crsIsKnown(crsService.current()), declaredLocalFrameName(crsService.current()));

// Clip box: an axis-aligned box the viewer renders through (a GPU per-point keep test in the
// size graph) and draws in the scene, with an exact CPU kept-count; the panel, the Box → clip flow
// and their viewer wiring are built in clipMount.ts over the pure `clipBox` core.
const { clipPanel, clipFlow } = mountClip({ overlay: stage.overlay, viewer: () => viewer, ready: () => viewerReady, toast: showLassoToast, workflow: workflowController, sceneOrigin: () => sessionIoDeps.exportOrigin(), handleHost: stage.overlay,
  activeId: () => scans.activeId, onActiveChange: (fn) => scans.onActiveChange(fn), activeLayerId: () => (scans.activeId ? runtime.layerIdentity.stableIdFor(scans.activeId) : null), revealScene: () => workspaceShell?.revealScene(),
  openPage: (p, o) => workspaceShell?.openToolPage(p, o), measurePanel: () => measureMount.panel, deleteMeasurement: (id) => measureMount.deleteMeasurement(id), crs: crsService, emptyView: { classes: { isFiltered: () => classLegendPanel.getVisibility().isFiltered(), showAll: () => classLegendPanel.applyFilter([]) }, ranges: { elevation: () => activeElevFilter !== null, intensity: () => activeIntenFilter !== null, clear: () => { inspector.restoreElevationFilter(null); inspector.restoreIntensityFilter(null); } }, scans: { showAll: () => { for (const id of viewer.clouds()) layerService.setVisible(id, true); } } } });
clipPanel.subscribe(() => { analysePanel?.setClipScopeNote(terrainRunner.clipNote()); inspectorCards.refreshTerrainFreshness(); }); // every clip change, restore and scan close: the Terrain page says what a run reads and marks a result from another clip stale

// The Tools tab held only the Clip box until a tool had been used, so it could
// not say what the tab was for. This card (lazy chunk) lists the tools from the
// action registry with their keys, and the counts the measurement controller and
// the annotation store already hold. It owns no tool state and no count.
const toolLauncherHost = document.createElement('div');
let toolLauncherCard: { readonly element: HTMLElement; refresh: () => void } | null = null;
const refreshToolLauncher = (): void => { workspaceShell?.sync(); toolLauncherCard?.refresh(); };
let toolLauncherFilling = false; async function fillToolLauncher(): Promise<void> {
  if (toolLauncherFilling || toolLauncherCard) return; toolLauncherFilling = true;
  const chunk = await loadToolLauncher().catch(() => null); toolLauncherFilling = false;
  if (!chunk) { toolLauncherHost.replaceChildren(chunkFailureNote({ key: 'tools', what: 'Tools', retry: () => void fillToolLauncher() })); return; }
  toolLauncherCard = chunk.createToolLauncher({
    getActions: () => ensureActionRegistry(),
    counts: () => ({
      measurements: viewerReady ? viewer.measure.getMeasurements().length : 0,
      annotations: viewerReady ? viewer.annotate.getAnnotations().length : 0,
    }),
    resume: (id) => workspaceShell?.resumeToolPage(id) ?? false,
    disabledReason: () => (viewerReady && hasScan() ? null : 'Load a scan to use the tools.'),
    stateOf: (id) => (id === 'tool.clip' && clipPanel.enabled ? `On · ${clipPanel.mode === 'keep-inside' ? 'Keep inside' : 'Keep outside'}` : workspaceShell?.toolRowState(id) ?? null),
  });
  clipPanel.subscribe(() => toolLauncherCard?.refresh()); toolLauncherHost.replaceChildren(toolLauncherCard.element);
}

// ── Scan-type routing ────────────────────────────────────────────────────────
// The route (terrain / interior / object), its streaming re-evaluation and the
// settled one-shot live in `src/app/scanRouteCoordinator.ts` over narrow ports.
// The shell supplies geometry, frame facts, the composed verdict store, and a
// view that records each panel's intent so a panel mounted a beat later (the
// dynamic import resolves after the route ran) replays exactly what the route
// asked for; `hydrate{Analyse,Object}Panel()` read those tracking vars.
const routeCoordinator = createScanRouteCoordinator({
  routing,
  geometry: {
    gatherForRouting: (maxPoints) => viewer.gatherTerrainPositions(maxPoints), declineReason: () => viewer.terrainGatherDecline, leftOut: () => reportScanLeftOut(viewer, scans.activeExportTargetId(), layers), sourceOf: (id) => viewer.getCloud(id) ?? (viewer.streamingCloud?.id === id ? viewer.streamingCloud : null), ownSource: () => ((id) => (id ? viewer.getCloud(id) ?? (viewer.streamingCloud?.id === id ? viewer.streamingCloud : null) : null))(scans.activeExportTargetId()), gatherKey: () => [...viewer.clouds(), viewer.streamingCloud?.id ?? ''].filter((id) => id && viewer.gatherReads(id)).join('|'), // why the gather declined the frame or leaves the scan out (hidden, isolated away, locked), for an empty report
    residentPointTotal: () => viewer.residentPointTotal(),
    // A STREAMING COPC/EPT carries its colours in the streamed nodes, not the
    // static `activeCloud.colors`; ask the streaming cloud first.
    hasRgb: () => {
      const streamingCloud = viewer.streamingCloud;
      if (streamingCloud) return streamingCloud.availableColorModes().includes('rgb');
      const activeCloud = scans.activeCloud();
      return !!(activeCloud && activeCloud.colors && activeCloud.colors.length > 0);
    },
  },
  frame: {
    ...routeUnitFrame(() => crsService.context(), () => crsService.current()),
    exportTargetId: () => scans.activeExportTargetId(), crsRevision: () => crsService.crsRevision(), clipKey: () => terrainRunner.clipKey(),
    basename: activeScanName, layerName: (id) => ((n) => (n ? baseName(n) : null))(viewer.getCloud(id)?.name ?? (viewer.streamingCloud?.id === id ? viewer.streamingCloud.name : null)), truncation: () => scans.activeCloud()?.metadata?.truncation ?? null,
  },
  verdict: {
    get: () => captureProvenance.verdict(),
    set: (v) => captureProvenance.setVerdict(v),
  },
  view: {
    setObjectScanType: (args) => {
      objectScanTypeArgs = [...args]; objectPanel?.setScanType(...objectScanTypeArgs);
    },
    setAnalyseScanType: (args) => {
      analyseScanTypeArgs = [...args];
      analysePanel?.setScanType(...analyseScanTypeArgs);
      if (analysePanel) terrainRunner.refreshDatasetStory(analysePanel);
    },
    showSpace: (...args) => {
      objectContent = { kind: 'space', args };
      objectPanel?.showSpace(...args);
    },
    showObject: (...args) => {
      objectContent = { kind: 'object', args };
      objectPanel?.showObject(...args);
    },
    setObjectVisible: (visible) => { objectDesiredVisible = visible; objectPanel?.setVisible(visible); },
    setAnalyseVisible: (visible) => {
      analyseDesiredVisible = visible;
      analyseProfileVisibility.clear(); // the route owns panel state; drop any restore
      analysePanel?.setVisible(visible);
    },
    setDockAnalyse: (enabled, active) => { dock.setAnalyseEnabled(enabled); dock.setAnalyseActive(active); },
    // The explicit "run terrain anyway" hatch: mount the panel (if the import is
    // still in flight), expand it out of its collapsed chip, then run.
    expandAnalyseAndRunTerrain: () => {
      analyseExpanded = true;
      void ensureAnalysePanel().then((p) => { p.expand(); void terrainRunner.run(); });
    },
  },
  // `?debug` only: the raw scan-shape signals, so a misroute can be diagnosed
  // against real numbers instead of guessed at.
  log: debug ? (line) => console.info(line) : undefined,
}); clipPanel.subscribe(() => routeCoordinator.remeasureForClip()); // a clip change measures the space or object report on screen again

/**
 * Reveal the Analyse + Export panels and seed the export basename. Called
 * from every load path — static files AND streaming COPC/EPT — so the terrain
 * and format tools surface regardless of how the scan was opened. v0.4.0.
 *
 * Auto-detects the scan shape: any NON-TERRAIN scan — a compact 3-D object OR
 * an interior space (a room / 360 / multi-room house) — gets the space/object
 * analysis instead of terrain contours, and terrain is demoted behind a "run
 * anyway" affordance. Routing is on `nonTerrain`, not just the legacy `kind`,
 * and re-evaluates as a streaming cloud fills in (see `applyScanRoute`).
 */
// Set once the mobile bottom-sheet is wired (full app only). Lets the scan
// lifecycle (reveal / reset) re-evaluate whether the phone sheet should show,
// without main.ts holding a direct reference to the sheet instance.
let syncMobileSheet: (() => void) | null = null;
// The desktop rail and its route (workspaceShell.ts), set once the lazy Viewer
// resolves. Presentation only: it changes which panel shows, never a tool.
let workspaceShell: WorkspaceShell | null = null;
const showWorkspaceMode = (m: WorkspaceMode): void => { workspaceShell?.showMode(m); workspaceShell?.revealRail(); };

// Set once the desktop left-panel column (and mobile sheet) are built (full app
// only). Lets the lazily-mounted Analyse panel insert itself into the DOM in its
// canonical spot the instant its chunk resolves — the column is built before any
// scan (thus before the panel exists), so it can't be appended eagerly. The
// closure routes into the mobile sheet's Analyse slot when that layout is active,
// else between the class-legend and export panels in the left column. Null in
// bare/embed mode (no column), where the panel simply stays detached as before.
let mountAnalysePanelElement: ((el: HTMLElement) => void) | null = null;
// Same seam for the (also lazy) Object panel — inserts it just before the
// class-legend panel in the left column, or into the mobile Analyse slot (after
// the Analyse panel) when that layout is active. Null in bare/embed mode.
let mountObjectPanelElement: ((el: HTMLElement) => void) | null = null;

function revealAnalysePanel(name: string, settled = true): void {
  lastCloudName = baseName(name); recovery?.onSourceLoaded();
  exportPanel.setVisible(true);
  exportPanel.refresh();
  // Reveal the clip control and seed its box from this scan's bounds (disabled
  // until the user enables it). Skip the reseed when the viewer already holds
  // a clip — a session restore may have landed one before the scan revealed,
  // and fitToScan() applies with the panel's own (disabled) flag, which would
  // replace the restored clip with "disabled, full-bounds", destroying it.
  clipPanel.setVisible(true);
  if (!viewer.getClip()) { clipPanel.fitToScan(); leaveClipPage(workspaceShell?.router); } // a fresh scan: and off a Clip page left open
  // Fresh scan → clear any prior override + verdict so the open-time route is
  // authoritative and streaming re-routes can fire again. The manual "Treat as"
  // override is per-session-per-scan: a new scan returns to auto-detection,
  // and any settled soft-commit from the previous scan is forgotten.
  // `settled` = the geometry is fully loaded at open time (every static path).
  // Streaming callers pass false: their open-time verdict runs on a sparse
  // coarse frame, so the "Treat as" commit waits for the settle one-shot.
  routeCoordinator.beginScan(settled);
  // Mount the Analyse + Object panels on this scan load (v0.6 P1 lazy seam). The
  // route above ran synchronously against the not-yet-mounted panels, recording
  // their intent in the tracking vars; once each chunk resolves the panel
  // constructs, mounts, and `hydrate{Analyse,Object}Panel()` replays that intent.
  // Fire-and-forget: nothing here awaits the panels.
  void ensureAnalysePanel();
  void ensureObjectPanel();
  // Mount the Measurements panel on this scan load too — its profile chain stays
  // out of the empty-state shell, and the panel is ready before the user can
  // place a measurement (the Viewer chunk is itself still resolving here).
  void measureMount.ensure();
  // A scan is now loaded — let the phone sheet show (no-op on desktop).
  syncMobileSheet?.();
}

/**
 * Populate + reveal (or empty-state) the classification legend for the active
 * scan. Pass the cloud's per-point classification buffer when present, or
 * `undefined` when the cloud carries no classification channel. DISPLAY-ONLY:
 * the legend's fresh state is all-visible, so the GPU mask is applied as a
 * no-op identity mask to keep the unfiltered experience unchanged. v0.4.1.
 */
function refreshClassLegend(classification?: ArrayLike<number>, sample?: Parameters<ClassLegendPanel['setClasses']>[1], provenance?: string): void {
  seedClassLegend(classLegendPanel, classification, sample, provenance); // the layer's own provenance, before Process Studio reads it below
  // Apply the (all-visible) mask so a previously-filtered scan can't leak its
  // hidden classes onto the freshly loaded one. No-op for the common case.
  viewer.applyClassVisibility(classLegendPanel.getVisibility());
  // The legend reveals even for a class-less scan (empty state = entry to Classify); Process Studio too.
  classLegendPanel.show();
  processStudio.refresh(); // pick up class-derived facts once classification is known
  void showReclassifyUi();
  // Reset the inspector's copy/JSON scope stamp — the fresh legend is
  // all-visible, so this clears any stamp left by a prior filtered scan.
  syncInspectClassScope();
}

// Every listener-binding that synchronously dereferences `viewer.*` must
// wait until the lazy-loaded Viewer chunk has resolved. The handlers
// themselves are fine to define eagerly (they only fire on user input,
// which comes long after the Viewer is up); only the binding calls need
// to be deferred.
void viewerLoaded.then(() => {
  viewer.setNavListeners({
    onModeChange: navWiring.navModeChanged, onReset: navWiring.noteFrameAll, // R frames all, which ends Plan View
    onPointerLockChange: (locked) => navBar.setLocked(locked), keysBlocked: dialogOpen, // the camera keys wait behind an open dialog
    onToggleHelp: () => { if (!dialogOpen()) navBar.toggleHelp(); }, // H leaves the navigation help alone behind an open dialog
  });
  // The hand tool (v0.5.5 P1) is flag-gated (?handPan=off). The flag lives
  // in the lazy Viewer chunk (devFlags must stay out of the startup shell),
  // so the NavBar learns about it here, once the Viewer has resolved —
  // before any scan load reveals the NavBar.
  navBar.setPanAvailable(viewer.handPanEnabled);
  viewer.setMeasureListeners({
    onModeChange: (active) => {
      dock.setMeasureActive(active);
      // Hide the "click to look around" prompt — a picking tool owns the clicks.
      navBar.setMeasuring(viewer.measureMode || viewer.inspectMode || viewer.annotateMode);
      // The summary card and the tool hint share the top-centre slot.
      if (active) projectCard.hide(); else measureMount.leftProfile(); // leaving Measure with no dock gives Analyse back
      refreshMeasurePanel();
    },
  });
  viewer.setInspectListeners({
    onModeChange: (active) => {
      dock.setInspectActive(active);
      navBar.setMeasuring(viewer.measureMode || viewer.inspectMode || viewer.annotateMode);
      if (active) projectCard.hide(); refreshToolLauncher();
    },
  });
  viewer.setProbeListeners({
    onModeChange: (active) => {
      dock.setProbeActive(active); refreshActivePill(); refreshToolLauncher(); // the pill shows the probe with a Cancel
      // The probe keeps navigation live, so the "look around" prompt stays.
      if (active) projectCard.hide();
    },
    // The persistent corner coordinate HUD reads the same hovered point the probe
    // resolves, and renders the CRS/unit/frame-honest banner from cursorReadout.
    onHoverInfo: lazyCoordinateHud({
      mount: (el) => stage.overlay.append(el),
      activeCrs: () => crsService.current() ?? undefined,
      upAxis: activeUpAxis,
    }),
  });
  viewer.setAnnotateListeners({
    onModeChange: (active) => {
      dock.setAnnotateActive(active);
      navBar.setMeasuring(viewer.measureMode || viewer.inspectMode || viewer.annotateMode);
      if (active) projectCard.hide();
      refreshAnnotationPanel(); refreshToolLauncher();
    },
  });
  viewer.measure.setOnChange(refreshMeasurePanel);
  // Profile kind is a cross-section workflow: hide the Analyse panel (its state
  // saved for the workbench close to restore) and bring Measurements forward.
  viewer.measure.setOnKindChange((kind) => { clipFlow.dismissCard(); // a new kind starts a new measurement
    if (kind === 'profile') { analyseProfileVisibility.hideForProfile(); measureMount.showDesired(); } else measureMount.leftProfile();
  });
  // Persist the unit choice whenever it changes.
  viewer.measure.setOnUnitChange(persistPrefs);
  viewer.annotate.setEditSuppressor(withSuppressed); viewer.annotate.setOnChange(() => {
    refreshAnnotationPanel();
    // Mark the annotation stack as most-recently-edited so a global Undo
    // targets it (suppressed while the router itself replays an undo/redo).
    noteEdit('annotation');
  });

  // Provenance override: when the user picks a capture type from the dropdown
  // in the Inspector's Provenance section, record it on the shared store. The
  // panel re-renders through the store's listener, and the report PDF and the
  // image exports read the same override, so a correction reaches every surface.
  inspector.setOnProvenanceOverride((type: CaptureType) => {
    captureProvenance.setOverride(type);
  });
  // CRS override picker — persists to localStorage via CrsOverrideStore,
  // re-resolves against the active scan, and refreshes the Inspector
  // so the new label + warning state appear immediately.
  inspector.setOnCrsOverride(crsCoordinator.handleCrsOverride);

  // Apply any preferences saved in a previous session, once the GPU backend
  // has initialised (so a saved EDL choice overrides the backend's default
  // gate). A `.catch` is paired with `.then` so a GPU-init rejection — the
  // Viewer's `.ready` now propagates one instead of silently leaving the
  // canvas blank — doesn't surface as an unhandled-promise warning. The
  // Viewer itself has already logged the failure via `console.error`.
  void viewer.ready.then(() => {
    viewerReady = true;
    // Backend chip is created with placeholder text "initialising…" — replace
    // it the moment the renderer settles so the empty-state UI doesn't show
    // the placeholder forever. Per-load callers still re-set this to handle
    // the (extremely rare) backend swap mid-session.
    try { dock.setBackend(viewer.activeBackend()); }
    catch (err) { if (debug) console.warn('[dock] setBackend post-ready threw', err); }
    // The performance control's position comes first; a saved user
    // preference, applied immediately after, still wins.
    mountPerformanceControl();
    applyPrefs();
    // If the browser advertised WebGPU but the renderer settled on the
    // WebGL 2 fallback, surface a one-shot console note so a user who
    // expected WebGPU performance can see why their FPS is lower. The
    // dock backend label already shows the active backend, but a quiet
    // diagnostic helps when someone reports a perf surprise. Logged
    // once per session, never sent anywhere.
    if (
      viewer.activeBackend() === 'webgl2' &&
      typeof navigator !== 'undefined' &&
      'gpu' in navigator &&
      navigator.gpu !== undefined &&
      navigator.gpu !== null
    ) {
      recordUsage('error', 'webgpu-fallback');
      console.info(
        'OpenLiDARViewer: WebGPU was available but the renderer is using the WebGL 2 ' +
          'fallback (typically a driver/feature-gap or a one-off adapter failure). ' +
          'Try reloading the tab if you expected WebGPU performance.',
      );
    }
    // Pre-warm the lazy load chunks once the GPU backend is ready.
    // First-file-drop is the most painful "did the app freeze?" moment;
    // this moves the ~200–500 ms chunk fetch + parse off the critical path
    // so a user who opens the app and immediately drops a file sees the
    // parser run instantly. Idle-callback so the prewarm doesn't compete
    // with the renderer's first frames; falls back to setTimeout on
    // browsers without rIC. Scheduled at boot, below, since the pre-warm is
    // now what starts the Viewer import on a capable connection.
  }).catch(() => {
    // The GPU init failure has already been logged by the Viewer's own
    // `.catch`. Swallow here so the browser's unhandled-rejection
    // listener doesn't fire — the canvas is already blank, and a
    // duplicate error in the console doesn't add information.
  });
});

const dropZone = new DropZone(document.body, (file) => handleFile(file), prewarmLoaders);
stage.overlay.append(dropZone.toast);

// The Playwright seam under `?test=1`. `__OLV_TEST_SEAM__` (vite.config.ts) is
// true for the dev server and an OLV_TEST_SEAM=1 build (playwright.config.ts);
// any other build drops this block, so a shipped artifact has no API surface.
// The seam drives a measurement without the raycast headless CI cannot do.
if (__OLV_TEST_SEAM__ && testApi) {
  void loadTestSeamMount().then(({ mountTestSeam }) => mountTestSeam({
    getViewer: ensureViewer,
    getActiveScanId: () => scans.activeId, isLoading: () => loading,
    showReclassify: () => showReclassifyUi(),
    refreshReclassify: () => reclassifyUi?.refresh(), activeGeo: () => ({ ...exportGeoContext(), epsg: crsService.context().epsg ?? null }), reloadLayer: (id, budget) => exportPanel.reloadLayer(id, budget),
  }));
}

// The nav bar is core interaction — shown in embed mode too. Hidden until a
// scan is loaded. The touch hint rides alongside it (phones only via CSS).
navBar.element.classList.add('olv-hidden');
stage.overlay.append(navBar.element, navBar.prompt, navBar.touchHint);

// Overlay wiring synchronously reads `viewer.measureElements`,
// `viewer.inspectElements`, etc. — defer the whole block until the lazy
// Viewer chunk has resolved. The DOM elements the user can interact with
// before this resolves (start screen empty state, sample buttons, URL
// field, drop zone) are all owned by Stage / DropZone and don't depend on
// the Viewer.

void viewerLoaded.then(() => {
  if (!bareMode) {
    // The tool overlays go in first so the panels paint above them.
    stage.overlay.append(viewer.measureElements.overlay);
    stage.overlay.append(viewer.measureElements.hint);
    stage.overlay.append(viewer.inspectElements.overlay);
    stage.overlay.append(viewer.inspectElements.hint);
    stage.overlay.append(viewer.annotateElements.overlay);
    stage.overlay.append(viewer.annotateElements.hint); void loadActiveToolStatus().then((m) => { const pill = m.wireActiveToolIndicator({ viewer: () => viewer, clipEnabled: () => clipPanel.enabled, lasso: () => (lassoVolumeTool.enabled ? { key: 'lasso', label: lassoPillLabel(lassoVolumeTool.selectionBasis), pausable: true, cancel: () => { disarmLasso(lassoArming, { clearHighlight: true }); } } : reclassifyUi?.armed() ? { key: 'reclassify', label: reclassifyUi.pillLabel(), cancel: () => { reclassifyUi?.disarm(); } } : null), mount: stage.overlay, onMoveView: (on) => navBar.setMoveViewOffered(on), watch: [viewer.measureElements.hint, viewer.inspectElements.hint, viewer.annotateElements.hint] }); refreshActivePill = pill.refresh; stage.addTeardown(pill.dispose); }).catch((err: unknown) => { if (debug) console.warn('[activeToolStatus] chunk load failed', err); });
    // Right context rail — one coherent column: the Streaming card (only while a
    // COPC streams) above the Inspector, in normal vertical flow rather than a
    // fixed 50vh absolute split. The rail owns the collapse + wheel containment.
    const rightRail = document.createElement('div');
    rightRail.className = 'olv-right-rail';
    rightRail.id = 'olv-right-rail';
    rightRail.append(streamingPanel.element, inspector.element);
    stage.overlay.append(rightRail);
    // Rail, phone sheet, Tools route and Results shelf: workspaceShell.ts, a lazy
    // chunk that lands before the Viewer. Nothing below appends to the overlay.
    void workspaceShellChunk?.then(({ mountWorkspaceShell }) => {
      const shell = mountWorkspaceShell({
        overlay: stage.overlay,
        addTeardown: (fn) => stage.addTeardown(fn),
        rightRail,
        inspector,
        classLegend: classLegendPanel,
        annotation: annotationPanel.element,
        toolLauncher: toolLauncherHost,
        clip: clipPanel.element,
        processStudio: processStudio.panel.element, studio: processStudio, runAction: (id) => void ensureActionRegistry().then((r) => r.find((a) => a.id === id)?.run()),
        showTerrain: () => ensureAnalysePanel().then((p) => p.setVisible(true)), showObjects: () => ensureObjectPanel().then((p) => { objectDesiredVisible = true; p.setVisible(true); }),
        export: exportPanel,
        measureHint: viewer.measureElements.hint, dock: dock.dock,
        overlayTail: [dock.dock, dock.backend, projectCard.element, viewer.inspectElements.card,
          viewer.annotateElements.editor, viewer.probeElements.readout, inspector.sheetToggle],
        analysePanel: () => analysePanel, objectPanel: () => objectPanel,
        results: { viewer, identity: runtime.layerIdentity, scans, terrainRunner },
        measurePanel: () => measureMount.panel, setMeasureMountElement: (fn) => measureMount.setMountElement(fn),
        hasScan, crsService, toast: showLassoToast, noShownScanReason: () => terrainBlockReason(viewer, scans.activeCloud(), crsService), // a run's CRS refusal blocks the Terrain row too
        onModeChange: refreshToolLauncher, onRoute: (r) => { const onClip = r.mode === 'work' && r.page === 'clip'; clipPanel.setPageOpen(onClip); clipFlow.setPageOpen(onClip); disarmReclassifyOffPage(r, reclassifyUi, showLassoToast); },
    });
    void fillToolLauncher(); // fills its host when the chunk lands
    workspaceShell = shell;
    phoneSheet = shell.mobileSheet;
    syncMobileSheet = shell.applyMobileSheet;
    mountAnalysePanelElement = shell.mountAnalysePanel; mountObjectPanelElement = shell.mountObjectPanel;
    // If either panel mounted before this wiring ran, place it now.
    if (analysePanel) mountAnalysePanelElement(analysePanel.element);
    if (objectPanel) mountObjectPanelElement(objectPanel.element);
    });

    // The help overlay lazy-mounts itself on first Help press (helpOverlayLazy.ts).

    // Global keyboard shortcuts — single-key tool access, suppressed while
    // typing. Only wired for the full app, never the minimal embed view: this
    // populates the dispatch table's `globalActions` slot (null until now, so
    // embed leaves these keys unbound). A tool shortcut needs a loaded scan and
    // is inert behind any open dialog, Help included.
    const toolsReady = (): boolean => { if (!hasScan() && !dialogOpen()) showLassoToast('Open a scan first.'); return hasScan() && !dialogOpen(); };
    const editHistory: EditHistoryDeps = { viewer: () => viewer, activeId: () => scans.activeId, blocked: dialogOpen, refreshClassUi: () => reclassifyUi?.refresh(), toast: showLassoToast };
    globalActionHandlers = {
      onAnnotate: () => { if (toolsReady()) runTool('annotate'); },
      onMeasure: () => { if (toolsReady()) runTool('measure'); },
      onInspect: () => { if (toolsReady()) runTool('inspect'); }, onProbe: () => { if (toolsReady()) viewer.setProbeMode(!viewer.probeMode); },
      onSaveView: () => {
        if (!dialogOpen()) saveViewWithNotice({ hasScan: () => viewerReady && hasScan(), saveCurrentView, bookmarks, showLassoToast });
      },
      onDeleteSelection: () => { deleteSelectedAnnotation({ annotate: () => viewer.annotate, blocked: dialogOpen, otherToolActive: () => viewer.measureMode || viewer.inspectMode || lassoVolumeTool.enabled || !!reclassifyUi?.armed(), toast: showLassoToast }); },
      onToggleHelp: () => helpOverlay.toggle(),
      onUndo: () => { undoLastEdit(editHistory); },
      onRedo: () => { redoLastEdit(editHistory); },
    };
  } else {
    // Bare mode (embed / ?ui=minimal): the dock and panels are hidden, but
    // ?measurements=1 / ?annotations=1 can each surface one tool's layer. The
    // left column is created on demand so a single forced tool still gets it.
    let bareLeftPanels: HTMLDivElement | null = null;
    const ensureBareLeftPanels = (): HTMLDivElement => {
      if (!bareLeftPanels) {
        bareLeftPanels = document.createElement('div');
        bareLeftPanels.className = 'olv-left-panels';
        stage.overlay.append(bareLeftPanels);
      }
      return bareLeftPanels;
    };
    if (embedConfig.forceMeasurements) {
      stage.overlay.append(viewer.measureElements.overlay, viewer.measureElements.hint);
      // The Measurements panel is lazy-mounted; bare mode has no left-column
      // `mountMeasurePanelElement`, so append its element directly once the chunk
      // resolves. Wire the toolbar-overlap guard on the column up front (same as
      // the full app's ?measurements=1 path) so it holds regardless of order.
      const col = ensureBareLeftPanels();
      stage.addTeardown(wireMeasureBarClearance(viewer.measureElements.hint, col));
      void measureMount.ensure().then((p) => col.append(p.element));
    }
    if (embedConfig.forceAnnotations) {
      stage.overlay.append(
        viewer.annotateElements.overlay,
        viewer.annotateElements.hint,
        viewer.annotateElements.editor,
      );
      ensureBareLeftPanels().append(annotationPanel.element);
    }
  }
});

// the cross-frame control bridge is now lazy-loaded.
// `?embed=1` is a minority of traffic; non-embed loads should not pay
// the ~5 KB embed-bridge cost.
async function startEmbedBridgeLazy(): Promise<typeof import('./ui/embedBridge')> {
  return loadEmbedBridge();
}

if (embed) {
  // Commands come from a same-origin or deployer-listed parent only (src/ui/embedPolicy.ts).
  startEmbedBridgeLazy().then((m) => m.startEmbedBridge({
    onLoadFile: (buffer, fileName) => void handleFile(new File([buffer], fileName)),
    onJumpCamera: (camera) => viewer.applyCameraState(camera),
    onToggleLayer: (id, visible) => { viewer.setCloudVisible(id, visible); routeCoordinator.remeasureForLayers(); workspaceShell?.refreshAnalyse(); },
    onFocusAnnotation: (id) => viewer.jumpToAnnotation(id),
  }, m.embedBridgeOptionsFromUrl(window.location.search))).catch((e: unknown) => console.warn(e));
}

// `?autoload=sample:<id>`: no built-in sample ships, so the request is refused.
const autoloadRefused = autoloadRefusal(window.location.search, []);
if (autoloadRefused) dropZone.setError(autoloadRefused);

// `?copc=<url>` deep link (COPC / EPT / 3D Tiles). The lazy gate validates it
// and asks the user to confirm the host before any fetch; Cancel stays idle.
// Being async, it also runs after module evaluation (no TDZ on prewarm state).
const copcUrlParam = urlParams.get('copc');
if (copcUrlParam) void (async () => {
  const d = await (await loadRemoteDeepLink()).confirmDeepLinkedRemote(copcUrlParam);
  if (d.kind === 'open') handleRemoteUrl(d.url).catch(() => { /* shown by the handler */ });
  else if (d.kind === 'invalid') dropZone.setError(d.reason); })();

// The developer performance overlay — surfaced only by `?debug=1` or
// `?benchmark=1`. It polls the viewer for live frame stats on a throttled
// cadence; the load path feeds it telemetry and any benchmark result.
if (debug || benchmark) {
  // The diagnostics chunk is fetched only when one of the flags is set —
  // it never weighs on a normal-session bundle.
  void loadDiagnostics().then((d) => {
    debugOverlay = new d.DebugOverlay(() => ({
      backend: viewerReady ? viewer.activeBackend() : null,
      stats: viewerReady ? viewer.frameStats() : null,
      streaming: streamingDebugSample(),
      terrainCompute: readTerrainComputePath(),
    }), () => (viewerReady ? viewer.streamingScheduler?.diagnostics() ?? null : null));
    stage.overlay.append(debugOverlay.element);
    debugOverlay.start();
  });
}

/** Sample live COPC streaming counters for the debug overlay, or null. */
function streamingDebugSample(): StreamingDebugStats | null {
  // Returns null before the lazy Viewer chunk has resolved — the debug
  // overlay polls on a timer from the moment it starts, which can fire
  // before `viewer` is non-null.
  if (!viewerReady) return null;
  const cloud = viewer.streamingCloud;
  const scheduler = viewer.streamingScheduler;
  if (!cloud || !scheduler) return null;
  const counts = cloud.counts();
  const stats = scheduler.stats();
  const cs = scheduler.cacheStats();
  const sample: StreamingDebugStats = {
    knownNodes: counts.known,
    visibleNodes: stats.visible,
    queuedNodes: stats.queued,
    loadingNodes: stats.loading,
    residentNodes: counts.resident,
    displayedPoints: cloud.residentPointCount,
    sourcePoints: cloud.sourcePointCount,
    cacheBytes: cs.byteSize,
    decodedBytes: estimateDecodedBytes(cloud.residentPointCount),
    gpuBytes: estimateGpuBytes(cloud.residentPointCount, viewer.streamingUploadedAttributes), gpuAttributes: viewer.streamingUploadedAttributes,
    schedulerMs: stats.lastTickMs,
    cacheHits: cs.hits,
    cacheMisses: cs.misses,
    cacheEvictions: cs.evictions,
  };
  if (streamingBenchmark) {
    sample.thrashEvents = streamingBenchmark.thrashEvents;
    const tier = streamingBenchmark.tierCounters();
    sample.nodesReady = tier.nodesReady;
    sample.nodesEvicted = tier.nodesEvicted;
    const recent = streamingBenchmark.recentSchedulerTickStats(60);
    if (recent.count > 0) {
      sample.schedulerRecent = {
        count: recent.count,
        p50: recent.p50,
        p95: recent.p95,
        max: recent.max,
      };
    }
    // Metered-commit backlog. Left absent in the default immediate mode, where
    // no upload queue runs and the driver never records a pass — so the overlay
    // shows this line only once metering is actually committing.
    const up = streamingBenchmark.uploadCounters();
    if (up.committedPerFrame.count > 0 || up.pendingNodes > 0) {
      sample.commitPending = up.pendingNodes;
      sample.commitPendingBytes = up.pendingBytes;
      sample.nodesCommitted = up.nodesCommitted;
    }
  }
  return sample;
}

/**
 * Run every registered validation module and flatten the rows. The optional
 * `scope` is threaded into each module so class-dependent figures honour the
 * visible-class subset; when omitted (or full) the output is byte-identical to
 * the unscoped path.
 */
function runModules(cloud: PointCloud, scope?: ClassScope, isCurrent?: () => boolean): Promise<AnalysisRow[]> {
  const options: RunOptions = { spatialContext: crsService.context(), ...(scope ? { scope } : {}) }; // resolved ctx honours override
  return loadAnalysisModules().then((m) => m.runAnalysisModules(cloud, { ...options, drawPrecision: m.drawPrecisionViewFor(viewer, scans.activeId, cloud) }, isCurrent, undefined, (rows) => { if (scans.activeCloud() === cloud) inspector.setReport(rows); }));
}

/**
 * Derive the class scope for the active static cloud from the legend's
 * visibility and the classes actually present in the cloud. Returns `fullScope`
 * when there's no classification channel or nothing is filtered — so the
 * report renders exactly as it did before class scoping existed.
 */
function currentClassScope(cloud: PointCloud): ClassScope {
  const cls = cloud.classification;
  if (!cls || cls.length === 0 || !classLegendPanel.hasClasses()) return fullScope();
  const visibility = classLegendPanel.getVisibility();
  if (!visibility.isFiltered()) return fullScope();
  const present = [...countClasses(cls).keys()];
  return scopeFrom(visibility.visibleCodes(), present, classificationLabel, cloud.metadata?.pointFormat);
}

/**
 * Derive the active class scope from the legend alone — works for both static
 * and streaming scans because it reads the legend's present-class roster
 * rather than a resident classification array (a streaming scan has none).
 * Returns `fullScope` when no classification channel exists or nothing is
 * filtered, so every export / copy path that consumes this stays
 * byte-identical to the pre-feature output when no class is hidden.
 */
function currentClassScopeFromLegend(): ClassScope {
  if (!classLegendPanel.hasClasses()) return fullScope();
  const visibility = classLegendPanel.getVisibility();
  if (!visibility.isFiltered()) return fullScope();
  const present = classLegendPanel.presentCodes();
  if (present.length === 0) return fullScope();
  return scopeFrom(visibility.visibleCodes(), present, classificationLabel);
}

/**
 * The current class-scope stamp string — `''` when the view is full /
 * unfiltered. Fed to the point-inspector (copy + JSON) and the export
 * surfaces so a copied / exported artifact made while filtering is
 * self-describing.
 */
function currentClassScopeStamp(): string {
  return scopeStamp(currentClassScopeFromLegend(), classLegendPanel.nameOf);
}

/**
 * Push the current class-scope stamp into the point-inspector. Called after
 * every legend change and on scan load / close so a point copied while a
 * filter is active carries the filter it was taken under (and an unfiltered
 * copy stays byte-identical to before).
 */
function syncInspectClassScope(): void {
  viewer.setInspectClassScopeStamp(currentClassScopeStamp());
}

/** The file name without its extension. */
function baseName(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * pre-warm the Studio chunk after a cloud finishes loading. The
 * fetch + parse happens in the background while the user is exploring the
 * scene, so the first Image-export click immediately runs the export
 * instead of waiting on the chunk. Idempotent — the dynamic import is
 * cached after the first call, so re-firing is free.
 */
let _studioPrewarmed = false;
async function prewarmExportStudio(): Promise<void> {
  if (_studioPrewarmed) return;
  _studioPrewarmed = true;
  try {
    await loadExportStudio();
  } catch {
    // Pre-warm is best-effort; an actual export click will retry the import
    // and surface the error there if it persists.
    _studioPrewarmed = false;
  }
}

/**
 * pre-warm the heaviest LOAD chunks on app idle so the first
 * file-drop runs the parser without waiting ~200-500 ms for the lazy
 * `loadLas` + `loadStreamingPointCloud` + `loadCopcWorkerClient` chunks
 * to download and parse. The chunks ARE the COPC streaming pipeline plus
 * the static LAS/LAZ reader — together they cover ~85% of the formats
 * users open. Other format loaders (PCD, PTX, PTS, GLTF) stay strictly
 * lazy because their on-disk frequency is low.
 *
 * Scheduling: `requestIdleCallback` so the warm doesn't compete with the
 * renderer's first frames; falls back to a 1.5 s `setTimeout` on browsers
 * that don't support rIC (Safari < 17). Idempotent — each load chunk's
 * dynamic import is cached, so re-firing is free.
 */
/**
 * Immediate pre-warm for a known-imminent open. Triggered when the
 * curated-dataset dropdown changes — the user has signalled intent,
 * we have think-time before the explicit Open click, so fire every
 * chunk that the streaming path will need behind the user's
 * decision-making instead of waiting for the click. URL-pattern
 * dispatch keeps the EPT-only and COPC-only chunks separated;
 * the chunks are idempotent, so re-firing on click is free.
 */
function prewarmForUrl(url: string): void {
  // Force the idle-time pre-warm to fire immediately rather than
  // waiting on requestIdleCallback. Cold-start tabs may not yet
  // have produced an idle window when the picker is opened.
  if (!_loadersPrewarmed) {
    _loadersPrewarmed = true;
    void loadStreamingPointCloud().catch(() => { _loadersPrewarmed = false; }); void preloadStreamingReport().catch(() => { /* swallow — the report call retries */ });
    void loadCopcWorkerClient()
      .then(({ CopcWorkerClient }) => {
        if (!copcDecoder) copcDecoder = new CopcWorkerClient();
      })
      .catch(() => { /* swallow — actual COPC open retries */ });
  }
  // EPT path lazy-imports a separate chunk; pull it in too if the
  // URL looks like an `ept.json` manifest.
  const isEpt = /(?:^|\/)ept\.json(?:\?|#|$)/i.test(url);
  if (isEpt) {
    void loadEpt().catch(() => { /* swallow — open() retries */ });
  }
}

/**
 * Best-effort "is the user on a metered / data-saving connection?" check.
 * Returns false when the Network Information API is unavailable (Safari /
 * Firefox) so capable connections still benefit. Used to gate the heavy
 * Viewer (three.js) idle pre-warm off cellular budgets.
 */
function _isDataSaver(): boolean {
  try {
    const conn = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (!conn) return false;
    if (conn.saveData) return true;
    const et = conn.effectiveType;
    return et === 'slow-2g' || et === '2g' || et === '3g';
  } catch {
    return false;
  }
}

let _loadersPrewarmed = false;
/** Warm the lazy chunks the first scan-open needs; idempotent, safe from both the idle scheduler and drag-intent. */
function prewarmLoaders(): void {
  if (_loadersPrewarmed) return;
  _loadersPrewarmed = true;
  void loadStreamingPointCloud().catch(() => { _loadersPrewarmed = false; });
  // COPC decode worker + its laz-perf WASM (~150-400 ms worker boot), off the first open's critical path.
  void loadCopcWorkerClient()
    .then(({ CopcWorkerClient }) => {
      if (!copcDecoder) copcDecoder = new CopcWorkerClient();
    })
    .catch(() => { /* swallow — actual COPC open retries */ });
  // Static LAS/LAZ loader (the "drop a non-COPC LAZ" path).
  void loadLasLoader().catch(() => { /* swallow */ }); void preloadStreamingReport().catch(() => { /* swallow: the report call retries */ }); void loadStoreJanitor().then((m) => m.runStartupOocJanitor()).catch(() => { /* swallow — the next start retries */ });
  // The Viewer chunk pulls in three.js / WebGPU (~800 KB) — warm it too, skipping under Save-Data / 2G-3G.
  if (!_isDataSaver()) {
    void ensureViewer().catch(() => { /* swallow — open() retries */ }); warmParseWorker(); // and the shared parse worker's script
  }
}

/** Schedule {@link prewarmLoaders} for the next idle window; drag-intent calls it directly for immediacy. */
function schedulePrewarm(): void {
  if (_loadersPrewarmed) return;
  type RIC = (cb: () => void, opts?: { timeout?: number }) => number;
  const rIC = (window as unknown as { requestIdleCallback?: RIC }).requestIdleCallback;
  if (typeof rIC === 'function') {
    rIC(prewarmLoaders, { timeout: 2000 });
  } else {
    setTimeout(prewarmLoaders, 1500);
  }
}
schedulePrewarm();

/**
 * Assemble + render a PDF report from the live state — a thin caller over the
 * extracted `src/app/reportExport.ts`. The metadata assembly, provenance
 * fingerprint, template normalisation and download live in that module, along with
 * the pure `reportPointCount` (file-scale honesty) and `isNonTerrainVerdict`
 * (capture lens) decisions; here we bind the shell's running state through
 * `reportExportDeps`.
 */
function generateReportPdf(templateId: string): Promise<readonly string[]> {
  return runGenerateReportPdf(templateId, reportExportDeps);
}
/** The report export with its progress toast and partial-PDF warning; `null` takes the default template. */
function exportReportPdf(templateId: string | null): Promise<void> {
  return runReportExport(templateId, { generate: generateReportPdf, dropZone, sourceDigestReady: () => sourceDigestReady(scans.activeCloud()), loadReportEngine });
}

/**
 * Push the Viewer's current render-quality state into the Inspector chips.
 * Used by callbacks that change a single chip's state but want every chip
 * — including the touch-model chip's active class — to re-sync.
 */
/**
 * Re-sync the colour-mode chip rail to whatever the active cloud is
 * actually rendering as. Called after Visuals Studio RGB ops because
 * `Viewer._ensureRgbColorMode` may have flipped the cloud into RGB
 * mode silently; without this re-sync the Inspector chip would lag
 * behind the renderer.
 */
function syncColorModeForActive(): void {
  if (!scans.activeId) return;
  const cloud = viewer.getCloud(scans.activeId);
  if (!cloud) return;
  const mode = viewer.colorModeOf(scans.activeId);
  if (!mode) return;
  if (mode !== currentColorMode) currentColorMode = mode;
  inspector.setColorModes(availableModes(cloud), currentColorMode);
}

/**
 * Surface the project-shared elevation toggle only when ≥2 layers share the
 * project frame, and mirror its current on/off state. Called after the cloud
 * set changes so opening or closing a second scan updates the control.
 */
function syncProjectElevationScale(): void {
  inspector.setProjectSharedElevationAvailable(
    viewer.projectSharedElevationRange() != null,
    viewer.projectSharedElevation,
  );
}

/** Read the current viewer settings and persist them for the next session. */
function persistPrefs(): void {
  savePrefs({
    pointSize: viewer.pointSize,
    edlEnabled: viewer.edlEnabled,
    edlStrength: viewer.edlStrength,
    pointSizeMode: viewer.pointSizeMode,
    splatMode: viewer.splatMode,
    antialiasing: viewer.antialiasing,
    unitSystem: viewer.measure.unitSystem,
    touchModel: viewer.twoFingerTwistEnabled ? 'standard' : 'advanced',
    colorblindSafeClasses: colorblindSafeClasses(),
    workflow: workflowController.config,
    navigation: navigationPrefs(),
    labelOverlayCap: labelOverlayCap(),
  });
}

/** Mount the Speed ↔ Quality performance control and apply its stored position.
 *  Runs before `applyPrefs`, so a saved Eye Dome Lighting / antialiasing
 *  preference still wins; the control writes prefs back on every user change. */
function mountPerformanceControl(): void {
  mountQualityControl(stage, { toast: { show: (m, a) => appToast().show(m, a) },
    getViewer: () => viewer, getStreamingQuality: () => streamingUi.quality(),
    device: () => ({ tier: deviceCapsValue.tier, isMobile: isPhone(), backend: viewer.activeBackend() }),
    onStreamingQuality: (q) => streamingUi.noteQualityFromControl(q),
    onUserChange: () => { visuals.syncRendering(); persistPrefs(); }, precision: { viewer: () => viewer, activeId: () => scans.activeId, activeCloud: () => scans.activeCloud(), context: () => crsService.context() },
  });
}

/** Apply preferences saved in a previous session; each key applies only if it was stored. */
function applyPrefs(): void {
  const p = loadPrefs();
  if (p.pointSize !== undefined) viewer.setPointSize(p.pointSize);
  if (p.edlEnabled !== undefined) viewer.setEdlEnabled(p.edlEnabled);
  if (p.edlStrength !== undefined) viewer.setEdlStrength(p.edlStrength);
  if (p.pointSizeMode !== undefined) viewer.setPointSizeMode(p.pointSizeMode);
  if (p.splatMode !== undefined) viewer.setSplatMode(p.splatMode);
  if (p.antialiasing !== undefined) viewer.setAntialiasing(p.antialiasing);
  if (p.unitSystem !== undefined) viewer.measure.setUnitSystem(p.unitSystem);
  if (p.touchModel !== undefined) {
    viewer.setTwoFingerTwistEnabled(p.touchModel === 'standard');
  }
  if (p.colorblindSafeClasses !== undefined) {
    classLegendPanel.setColorblindSafe(p.colorblindSafeClasses);
    document.body.classList.toggle('olv-cvd', p.colorblindSafeClasses);
  }
  if (p.workflow !== undefined) {
    workflowController.setConfig(p.workflow);
    // Remember the popup's display config; apply it now if the popup is already
    // loaded, otherwise `ensureWorkflowConfigPanel` applies it on first open.
    pendingWorkflowConfig = p.workflow;
    if (workflowConfigPanel) workflowConfigPanel.setConfig(p.workflow);
  }
  if (p.navigation !== undefined) restoreNavPrefs(p.navigation, viewer, inspector);
  if (p.labelOverlayCap !== undefined) setLabelOverlayCap(p.labelOverlayCap);
}

// Provenance + Dataset Intelligence load-time card refreshers live in
// `src/app/inspectorCardRefreshers.ts` (wired as `inspectorCards`). CRS
// resolution + per-scan refresh + override handling live in
// `src/app/crsCoordinator.ts` (wired as `crsCoordinator`). Both are extracted
// from main.ts unchanged; CRS state is owned by `crsService` (declared near the
// imports) with the coordinator holding only the per-scan override-store key.

/** Refresh the Annotations panel's contents and visibility. */
function refreshAnnotationPanel(): void {
  annotationPanel.update(viewer.annotate.getSummaries());
  annotationPanel.setVisible(viewer.annotateMode || viewer.annotate.getAnnotations().length > 0);
  refreshToolLauncher();
  // Keep the Export panel's Site-KML enablement in sync — annotations alone can
  // make a KML worth exporting, not only measurements.
  exportPanel.refresh();
}

/** Whether a scan is currently loaded — gates the tool keyboard shortcuts. */
function hasScan(): boolean {
  return viewerReady && (viewer.clouds().length > 0 || viewer.hasStreamingCloud);
}

/**
 * Restorable view state — a thin caller over the extracted
 * `src/app/viewStateCoordinator.ts`. The ONE capture path, the ONE ordered
 * apply path (camera strictly last, via `io/viewState.ts`) and the saved-view
 * operations built on them live there, bound to the shell's services through
 * this deps object. `main.ts` keeps the five delegates the panels, the action
 * registry and the session / streaming modules already reference by name.
 */
const viewStateCoordinator = createViewStateCoordinator({
  getViewer: () => viewer,
  inspector,
  classLegend: classLegendPanel,
  clipPanel,
  bookmarks,
  hasScan,
  getActiveScanId: () => scans.activeId,
  getPointFilters: () => ({ elevation: activeElevFilter, intensity: activeIntenFilter }),
  onElevationFilterRestored: (range) => { activeElevFilter = range; },
  onIntensityFilterRestored: (range) => { activeIntenFilter = range; },
});

function captureViewState(): ViewStateBundle { return viewStateCoordinator.capture(); }

function applyViewState(vs: ViewStateBundle): void { navWiring.restoreCamera(() => viewStateCoordinator.apply(vs)); }

function saveCurrentView(): void { viewStateCoordinator.saveCurrentView(); }

function refreshViewsUI(): void { viewStateCoordinator.refreshViewsUi(); }

function applyView(index: number): void { navWiring.restoreCamera(() => viewStateCoordinator.applyView(index)); }

/**
 * Copy a link that reproduces the current view — camera, colour mode, point
 * sizing, and the selected annotation — to the clipboard. No scan data is
 * encoded; the recipient opens the same scan and the view is restored on top.
 * True when the clipboard took the link; every entry (dock, palette) gets the toast.
 */
async function copyShareLink(): Promise<boolean> {
  const state: ShareState = {
    camera: viewer.getCameraState(),
    pointSize: viewer.pointSize,
    pointSizeMode: viewer.pointSizeMode,
  };
  if (currentColorMode) state.colorMode = currentColorMode;
  const selected = viewer.annotate.selectedId;
  if (selected) state.selectedAnnotation = selected;
  let encoded: string;
  try { encoded = encodeShareState(state); } catch (err) { showLassoToast(`Could not make a view link. ${err instanceof Error ? err.message : ''}`.trim()); return false; }
  const link = `${window.location.origin}${window.location.pathname}#s=${encoded}`;
  try {
    await navigator.clipboard.writeText(link);
    showLassoToast('View link copied. It restores the camera and colour settings on the same scan file.');
    return true;
  } catch {
    // Clipboard unavailable (e.g. an insecure context) — leave the state in
    // the address bar so the user can still copy the link from there.
    window.location.hash = `s=${encoded}`;
    showLassoToast('Copying was blocked. The link is in the address bar.');
    return false;
  }
}

/** Restore a decoded share-link state onto the freshly loaded scan. */
function applyShareState(state: ShareState, cloud: PointCloud): void {
  if (state.pointSize !== undefined) viewer.setPointSize(state.pointSize);
  const psm = state.pointSizeMode;
  if (psm === 'adaptive' || psm === 'fixed' || psm === 'density') viewer.setPointSizeMode(psm);
  if (state.colorMode && scans.activeId) {
    const modes = availableModes(cloud);
    if (modes.includes(state.colorMode as ColorMode)) {
      currentColorMode = state.colorMode as ColorMode;
      viewer.setColorMode(scans.activeId, currentColorMode);
      inspector.setColorModes(modes, currentColorMode);
    }
  }
  // The camera tween runs last, so it wins over the load-time framing.
  if (state.camera) viewer.applyCameraState(state.camera);
  // `select` is a safe no-op when the annotation is not in this scan.
  if (state.selectedAnnotation) viewer.annotate.select(state.selectedAnnotation);
}

/**
 * Export the inspection session — measurements, annotations and saved views —
 * as JSON. The whole inspection state round-trips, so a review can be closed
 * and reopened without loss.
 *
 * The writer loads lazily and the session reads mutable scan/viewer state, so
 * writeScanScopedExport loads first, snapshots once with no await, and writes
 * only while the requested scan stays active (else refuses, never splices).
 */
async function exportSession(): Promise<boolean> {
  const refused = sessionSaveRefusal(viewerReady ? { hasScan: !!scans.activeExportTargetId(), heldWork: !!heldSessionWork(), savedViews: viewBookmarks.savedViews.length } : { hasScan: false, heldWork: false, savedViews: 0 }); if (refused) { showLassoToast(refused); return false; }
  const withheld: string[] = []; let written: ReturnType<typeof sessionSavedWorkFromText> | null = null; return writeScanScopedExport({ // work left out of the file is said on the saved notice: a second toast would replace it
    requestedScanId: scans.activeExportTargetId(), // streaming leaves activeId null
    activeScanId: () => scans.activeExportTargetId(),
    refuse: () => showLassoToast(SESSION_EXPORT_SCAN_CHANGED_REFUSAL),
    // Both lazy imports resolve before any state is read; their exports spread into one deps object.
    load: async () => ({ ...(await sessionIoDeps.sourceIdentity?.hashForSave().then((s) => { if (s) withheld.push(s); return {}; }, () => ({}))), ...(await loadSession()), ...(await loadExportProvenance()), ...(await loadSessionSnapshot()) }),
    write: (json) => { downloadText(`${baseName(viewer.streamingCloud?.name ?? scans.activeCloud()?.name ?? 'openlidarviewer')}.olvsession`, json); showLassoToast(sessionSavedNotice(written ?? sessionSavedWorkFromText(json), editedStaticLayerNames(viewer).length > 0, withheld.join(' '))); },
    serialize: (m) => m.serializeActiveSession(m, { ...sessionSnapshotDeps, classChanges: true, onWithheld: (sentence) => { withheld.push(sentence); }, onWritten: (w) => { written = w; } }),
  });
}
let flightPathModule: Awaited<ReturnType<typeof loadFlightPathWiring>> | null = null;
const sessionSnapshotDeps: SessionSnapshotDeps = {
  getViewer: () => viewer, activeCloud: () => scans.activeCloud(), analysedResult: () => analysePanel?.currentResultForProvenance() ?? null,
  verticalUnitToMetres: () => verticalMetresPerUnit(crsService.context(), 'horizontal-when-known') ?? null,
  captureViewState, savedViews: () => viewBookmarks.savedViews, origin: () => exportGeoContext().origin,
  referencePlane: () => inspector.referencePlane?.sessionState(), flightPath: () => flightPathModule?.flightPathForSession() ?? undefined,
  crs: () => crsService.current(), ownershipView: () => ownershipViewOf(viewer, runtime.layerIdentity.stableIdFor, scans.activeId), layerGroups: () => inspector.layerGroupsForSession(), appVersion: __APP_VERSION__,
  heldWork: heldSessionWork, heldClassChanges: heldSessionClassChanges, projectFrame: (force) => projectFrameInputFrom({ frame: projectFrame.frame, layerIds: layerService.buildLayerInfos().map((i) => i.id), cloud: (id) => viewer?.getCloud(id), record: (id) => runtime.layerIdentity.recordFor(id), placement: layerService.placementOf }, force) };

/**
 * Session import — a thin caller over the extracted `src/app/sessionIo.ts`.
 * Binds the shell's running state to the module's deps; the parse / verify /
 * rebase / apply logic and the pure `ScanFacts` adapter live in that module.
 */
const sessionIoDeps: SessionIoDeps = {
  get viewerReady() { return ensureViewer(); },
  getViewer: () => viewer,
  loadSession,
  appVersion: __APP_VERSION__,
  getActiveScanId: () => scans.activeId,
  getActiveLayerId: () => (scans.activeId ? runtime.layerIdentity.stableIdFor(scans.activeId) : null),
  getActiveCloud: () => scans.activeCloud(),
  ...sessionImportOrigins({ frame: () => projectFrame.frame, activeId: () => (scans.activeCloud() ? scans.activeId : null), viewerIds: () => viewer?.clouds() ?? [], stableIdFor: (v) => runtime.layerIdentity.stableIdFor(v), cloud: (v) => viewer?.getCloud(v), placement: layerService.placementOf, fallback: () => exportGeoContext().origin, record: (v) => runtime.layerIdentity.recordFor(v), crs: crsService, streaming: () => viewer?.streamingCloud ?? null, progress: () => dropZone }),
  bookmarks,
  setInspectorViews: (names) => inspector.setViews(names),
  restoreLayerGroups: (groups) => inspector.restoreLayerGroups(groups),
  refreshMeasurePanel,
  refreshAnnotationPanel,
  applyViewState,
  restoreReferencePlane: (settings) => void inspector.referencePlane?.restore(settings),
  restoreFlightPath: (data) => void loadFlightPathWiring().then((m) => { flightPathModule = m; m.restoreFlightPathFromSession({ viewer, activeScanId: () => scans.activeId, crsService, toast: showLassoToast }, data); }), setCrsOverride: (args) => crsService.setOverride(args), currentCrs: () => crsService.current(), classifierFrame: () => crsService.context(),
  showToast: showLassoToast, openScanPicker: () => stage.promptAddDataset(), // synchronous, so a phone keeps the tap's user gesture for the picker
  setDropError: (message) => dropZone.setError(message), confirmReplace: (req) => requestReplace(req), currentViews: () => viewBookmarks.savedViews,
};

async function importSession(file: File, opts: { skipScanConfirm?: boolean; reapply?: boolean; awaiting?: number; since?: number } = {}): Promise<boolean> {
  return loadSessionIo().then((mod) => mod.importSession(file, opts, sessionIoDeps)).catch((err) => { sessionIoDeps.setDropError(err instanceof Error ? err.message : 'Could not load the session importer.'); return false; }); // chunk-load failure reports via setDropError, never an unhandled rejection
}

/**
 * Open/load pipeline — a thin caller over the extracted `src/app/openScan.ts`.
 * Binds the shell's running state to the module's deps; the three-way router
 * (session / COPC / static), the post-load orchestration and the pure
 * `layerChipCount` / `shouldResetSavedWork` decisions live in that module.
 */
const openScanDeps: OpenScanDeps = {
  get viewerReady() { return ensureViewer(); },
  getViewer: () => viewer, openReviewPackage: (f) => loadReviewPackageWiring().then((m) => m.openReviewPackageFile(f, reviewShell())), openImageLayer: (f) => loadImageLayerWiring().then((m) => m.imageLayers({ viewer, activeScanId: () => scans.activeId, crsService, inspector, toast: showLassoToast, frameBox: navWiring.frameBox }).open(f)),
  importSession, restoreHeldWork: (v) => loadSessionIo().then((m) => m.restoreHeldSessionWork(sessionIoDeps, runtime.layerIdentity.stableIdFor(v))).catch(() => 0),
  isLoading: () => loading,
  setLoading: (v) => { loading = v; if (v) pcOpener.claimOpen(); },
  showToast: showLassoToast,
  dropZone,
  openLocalCopc: async (fileToOpen, signal) => {
    const { LocalFileRangeSource } = await loadLocalFileRangeSource();
    await openStreamingCopc(new LocalFileRangeSource(fileToOpen), fileToOpen.name, signal);
  },
  loadLocalSource: (fileToLoad, callbacks, options) => new LocalFileSource(fileToLoad).load(callbacks, options),
  renderBudget: deviceCapsValue.renderBudget,
  isPhone,
  isTouchFirst: isTouchFirstDevice,
  deviceMemoryGB,
  stage,
  closeStreaming, abandonStreamingOpen, retireSceneState, replaceGuard: (req) => requestReplace(req),
  scans,
  layerIdentity: runtime.layerIdentity,
  inspector,
  exportPanel,
  inspectorCards,
  crsCoordinator,
  dock,
  navBar,
  bookmarks,
  layerService,
  setLayerVisible: (id, visible) => { layerVisible.set(id, visible); },
  rememberSourceFile: (id, sourceFile) => { sourceFileById.set(id, sourceFile); },
  rememberReduced: (id, reduced) => { reducedById.set(id, reduced); },
  refreshAnnotationPanel,
  setCurrentColorMode: (mode) => { currentColorMode = mode; },
  loadApplyDisplayProfile,
  runModules,
  currentClassScope,
  prewarmExportStudio: () => { void prewarmExportStudio(); },
  getPendingShareState: () => pendingShareState, clearPendingShareState: () => { pendingShareState = null; },
  getStreamingDeps: () => openStreamingDeps,
  applyShareState,
  bareMode,
  showProjectCard, hideProjectCard: () => projectCard.hide(),
  revealAnalysePanel,
  showInstantAnswer,
  refreshClassLegend,
  debug,
  benchmark,
  getDebugOverlay: () => debugOverlay,
};

/** Load a File in place: the rail keeps its mode; the load status shows on the stage. */
function handleFile(file: File): Promise<void> { return openScan(file, openScanDeps); } function reviewShell() { return { get viewer() { return viewer; }, imageLayer: { held: () => loadImageLayerWiring().then((m) => m.heldImageLayers()), open: (f: File, o: number) => loadImageLayerWiring().then((m) => m.imageLayers({ viewer, activeScanId: () => scans.activeId, crsService, inspector, toast: showLassoToast, frameBox: navWiring.frameBox }).open(f, o)) }, stableIdFor: (v: string) => runtime.layerIdentity.stableIdFor(v), sourceIdentity: sessionIoDeps.sourceIdentity, toast: showLassoToast, applyView, handleFile, importSession: (f: File) => importSession(f), heldComparison: () => inspector.compareDifference.current(), setBusy: (t: string | null) => dropZone.setProgress(t), measurementFigure: (id: string) => loadMeasurementExportActions().then((m) => m.collectMeasurementFindings(measurementExportActionDeps(viewer), id)), report: (deliver: (b: Blob, n: string) => void) => loadReportEngine().then((e) => runGenerateReportPdf(e.DEFAULT_TEMPLATE_ID, reportExportDeps, deliver)), sessionJson: async (): Promise<string | { refused: string }> => { const refused = sessionSaveRefusal({ hasScan: !!scans.activeExportTargetId(), heldWork: !!heldSessionWork(), savedViews: viewBookmarks.savedViews.length }); if (refused) return { refused }; await sessionIoDeps.sourceIdentity?.hashForSave().catch(() => null); const m = { ...(await loadSession()), ...(await loadExportProvenance()), ...(await loadSessionSnapshot()) }; return m.serializeActiveSession(m, { ...sessionSnapshotDeps, classChanges: true }); } }; }

/**
 * Remote / streaming opens — thin callers over the extracted
 * `src/app/openStreaming.ts`. `openStreamingDeps` binds the shell's running
 * state (the load flag, the streaming-session decode workers / benchmark, the
 * quality preset) and its view collaborators to the module's accessors; the
 * COPC + EPT open pipelines, and the pure `isEptUrl` / `isAbortError` /
 * `linkAbortSignals` decisions, live in that module.
 */
const openStreamingDeps: OpenStreamingDeps = {
  loadStreamingPointCloud, restoreHeldWork: () => heldWorkRecovery(sessionIoDeps).onStreamOpened(),
  loadCopcWorkerClient,
  loadStreamingColors,
  loadEptLaszipWorkerClient,
  loadEpt,
  loadDiagnostics,
  get viewerReady() { return ensureViewer(); },
  getViewer: () => viewer,
  isLoading: () => loading,
  setLoading: (v) => { loading = v; if (v) pcOpener.claimOpen(); },
  getStreamingBenchmark: () => streamingBenchmark,
  setStreamingBenchmark: (b) => { streamingBenchmark = b; },
  setCoarseStableFired: (v) => { coarseStableFired = v; },
  getCopcDecoder: () => copcDecoder,
  setCopcDecoder: (d) => { copcDecoder = d; },
  getEptLaszipDecoder: () => eptLaszipDecoder,
  setEptLaszipDecoder: (d) => { eptLaszipDecoder = d; },
  getStreamingQuality: () => streamingUi.quality(),
  setLastStreamingReportCloud: (c) => { lastStreamingReportCloud = c; processStudio.refresh(); },
  debug,
  benchmark,
  showToast: showLassoToast,
  dropZone,
  stage,
  inspector,
  exportPanel,
  streamingPanel,
  classLegendPanel,
  inspectorCards,
  crsCoordinator,
  bookmarks,
  isPhone,
  closeStreaming, abandonStreamingOpen, resolvedCrs: () => crsService.current(),
  clearOpenStaticLayers, retireSceneState, replaceGuard: (req) => requestReplace(req),
  resetStreamState,
  startStreamingStatusPolling: () => streamingUi.startPolling(), resetStreamingUiForScan: () => streamingUi.resetForScan(),
  revealStreamingChrome: () => revealStreamingScanChrome({
    dock, inspector, navBar, backend: viewer.activeBackend(), body: document.body,
  }),
  revealAnalysePanel,
  prewarmExportStudio: () => { void prewarmExportStudio(); },
  prewarmForUrl,
  refreshViewsUI,
  hideReclassifyUi,
  syncInspectClassScope,
  runStreamingModules: (cloud, classFilterActive) => runStreamingModules(cloud, crsService.context(), classFilterActive),
};

/**
 * Report / geo-context export — thin callers over the extracted
 * `src/app/reportExport.ts`. `reportExportDeps` binds the shell's running state
 * (the lazy Viewer, the active-scan seam, the resolved CRS and the class-scope
 * stamp) to the module's accessors, and the capture fingerprint comes from the
 * shared `captureProvenance` store. The PDF assembly and the origin/CRS
 * resolution, plus the pure `effectiveCrsName` / `reportPointCount` /
 * `isNonTerrainVerdict` decisions, live in that module.
 */
const reportExportDeps: ReportExportDeps = {
  get viewerReady() { return ensureViewer(); },
  getViewer: () => viewer,
  scans, measurementOwnership: () => ownershipViewOf(viewer, runtime.layerIdentity.stableIdFor, scans.activeId),
  crsCurrent: () => crsService.current(),
  classScopeStamp: currentClassScopeStamp,
  baseName, loadReportEngine,
  dropZone, debug,
  // A fresh terrain result fills the Technical Report's Terrain analysis section.
  terrainResult: () => analysePanel?.currentResultForProvenance() ?? null, terrainAnalysedBasis: () => analysePanel?.currentAnalysedBasis() ?? null,
};

/**
 * Open a COPC scan from any range-readable source — a local file or a remote
 * HTTP URL — through the streaming pipeline. A thin caller over
 * `src/app/openStreaming.ts`; the local-file and remote-COPC paths both route
 * here so the metadata read / attach / reveal happens in one place.
 */
function openStreamingCopc(
  range: RangeSource,
  displayName: string,
  signal: AbortSignal,
): Promise<void> {
  return runOpenStreamingCopc(range, displayName, signal, openStreamingDeps);
}

/**
 * the remote-URL router. Dispatches to the EPT handler when the
 * URL is an `ept.json` entry-point, otherwise routes to COPC. This is the
 * single seam every URL-loading code path goes through (the dropzone's
 * onOpenUrl callback, the `?copc=` query-param bootstrap, the embed-bridge
 * url-open message). Keeps format dispatch in one place, so a new format is
 * one branch here rather than a change at every URL entry point.
 */
async function handleRemoteUrl(url: string, signal?: AbortSignal): Promise<void> {
  pcOpener.claimOpen(); // take ownership before any await (the 3D Tiles chunk), so a pending catalog pick stops now
  // EPT detection is URL-pattern only (no network, no schema fetch), so routing is synchronous and a
  // malformed URL still surfaces an error toast when the EPT or Viewer chunks aren't reachable.
  if (isEptUrl(url)) return runHandleRemoteEpt(url, signal, openStreamingDeps);
  // 3D Tiles is a streaming open, so it takes `openStreamingDeps`. The tileset
  // is a `TilesetStreamingSource`, whose nodes the scheduler admits and evicts
  // like COPC and EPT ones; it is not read once and merged into a static layer.
  if (isTilesetEntryUrl(url)) {
    return (await loadTilesetOpen()).openRemoteTileset(url, signal, openStreamingDeps);
  }
  return handleRemoteCopc(url, signal);
}

/**
 * Open a remote COPC scan over HTTP range requests. The host must allow
 * cross-origin requests and serve byte ranges — `HttpRangeSource.probe()`
 * checks both up front, so a misconfigured host fails fast with a precise
 * reason rather than a stalled load.
 */
async function handleRemoteCopc(url: string, signal?: AbortSignal): Promise<void> {
  if (loading) {
    showLassoToast('Already loading: cancel the current load first.');
    return;
  }
  // Claim the flag SYNCHRONOUSLY. Every await below yields to the event
  // loop, and a second open started in that window used to pass the
  // `loading` guard too (TOCTOU). The `finally` below is the only reset.
  loading = true; pcOpener.claimOpen();
  const controller = new AbortController();
  // Compose the Stage URL-field Cancel (outer signal) with the progress
  // toast's Cancel (this controller): either abort cancels the load.
  const unlinkAbort = linkAbortSignals(signal, controller);
  try {
    // URL validation is pure — run it before awaiting the lazy Viewer so a
    // malformed URL always surfaces an error toast, even if the Viewer chunk
    // hasn't loaded yet or the GPU backend can't initialise.
    const check = validateRemoteCopcUrl(url);
    if (!check.ok) throw new LoadError('unsupported-format', `${check.reason} Enter an https:// URL to a COPC (.copc.laz) file.`, undefined, { userFacing: true });
    // Fire the streaming-chunk pre-warm immediately — these dynamic
    // imports are independent of `viewerLoaded` and the HEAD probe, and
    // each one is a separate HTTP fetch. Parallelising them with the
    // probe shaves the smaller of the two latencies off cold-start
    // (often 100–300 ms). The chunks are idempotent / cached, so the
    // real `await Promise.all([loadStreamingPointCloud(), …])` inside
    // `openStreamingCopc` typically resolves instantly by the time
    // we reach it.
    prewarmForUrl(url);

    // The actual streaming open touches viewer state — defer until the lazy
    // Viewer chunk is up.
    await ensureViewer();
    // Blue blinking "Opening …" (by dataset name) — the same prominent indicator
    // device files show, so a public/streaming open reads identically. Staged
    // progress from the streaming pipeline supersedes it once bytes arrive.
    dropZone.setOpening(`Opening ${remoteCopcName(url)}…`);
    dropZone.setCancelHandler(() => controller.abort());
    // The remote range source is part of the lazy COPC chunk.
    const { HttpRangeSource } = await loadHttpRangeSource();
    const range = new HttpRangeSource(url);
    // A HEAD probe for range support runs before the streaming UI appears, so
    // a host that cannot stream reports a precise reason instead of stalling.
    await range.probe(controller.signal);
    if (controller.signal.aborted) throw new LoadCancelledError();
    // Prior-scene teardown is transactional (gate F4): openStreamingCopc defers
    // it to attachStreamingCloud (build replacement, then detach prior) — a
    // malformed COPC that fails to open leaves the scene intact, as local does.
    await openStreamingCopc(range, remoteCopcName(url), controller.signal);
    visuals.resetStreamingFilterSeed(); // fresh scan re-seeds its own filter extents
    dropZone.setCancelHandler(null);
    dropZone.setProgress(null);
  } catch (err) {
    dropZone.setCancelHandler(null);
    // See the EPT handler: AbortError = Stage URL-field Cancel — a user
    // decision, not a load failure.
    if (err instanceof LoadCancelledError || isAbortError(err)) {
      dropZone.setProgress(null);
      if (!viewer.hasStreamingCloud) abandonStreamingOpen(); // the panel went up before the first read
    } else {
      if (debug) console.error('OpenLiDARViewer — remote COPC error', err);
      recordUsage('error', 'load');
      const message = describeRemoteCopcError(err, url); dropZone.setError(message);
      // Transactional: a failed open left the prior scene untouched, so keep it. With no stream
      // behind it only the panel comes down (a URL refused before the Viewer exists has none).
      if (viewer && !viewer.hasStreamingCloud) abandonStreamingOpen();
      throw new UrlFieldMessage(message, { cause: err }); // the Stage field shows it inline with Retry
    }
  } finally {
    unlinkAbort();
    loading = false;
  }
}

/** A streaming open ended before anything attached: hide and reset its panel and drop its benchmark, leaving the open scene's cards alone. */
function abandonStreamingOpen(): void {
  streamingUi.endSession(); streamingBenchmark = null; coarseStableFired = false;
}
/** Close a streaming scan: stop polling, detach, restore the static panel. */
function closeStreaming(): void {
  // A new streaming scan must re-seed its filter controls from its own data.
  visuals.resetStreamingFilterSeed();
  runtime.streamingClasses.reset(); // a node id is unique only within its own source
  // Finalize the benchmark (if any) before tearing the session down — we
  // want the final cache snapshot and peak resident counters to be observed.
  // The post-session report is logged only under `?benchmark=1`; `?debug=1`
  // alone uses the collector solely for the live overlay readout.
  if (streamingBenchmark) {
    const result = streamingBenchmark.finalize();
    // The diagnostics runtime is already loaded at this point (the same
    // session that created the benchmark above also loaded the formatter).
    if (benchmark && diagnostics) {
      const text = diagnostics.formatStreamingBenchmark(result);
      console.log(
        '%cOpenLiDARViewer — streaming benchmark',
        'font-weight:600;color:#22dcff',
        '\n' + text,
      );
      debugOverlay?.setBenchmark('streaming benchmark\n' + text);
    }
    streamingBenchmark = null;
    coarseStableFired = false;
  }
  if (copcDecoder) copcDecoder.onDecodeMs = undefined;
  // Stop the status poll and any grade, hide the panel, then tell the shelf.
  streamingUi.endSession();
  viewer.detachStreamingCloud(); scans.syncActive();
  // Return the Inspector to its static layout — un-hide every section
  // and clear the streaming-mode positioning class.
  try { inspector.setStreamingMode(false); }
  catch (err) { if (debug) console.warn('[inspector] setStreamingMode(false) threw', err); }
  try { exportPanel.setStreamingMode(false); }
  catch (err) { if (debug) console.warn('[exportPanel] setStreamingMode(false) threw', err); }
  try { inspector.clearDatasetIntelligence(); }
  catch (err) { if (debug) console.warn('[inspector] clearDatasetIntelligence threw', err); }
  inspector.element.classList.remove('olv-hidden');
}

/**
 * True when at least one resident node sits at or below `minDepth` in
 * the streaming octree. Used by the benchmark to gate the
 * coarse-stable marker so a "first scheduler idle" event at depth 0
 * doesn't masquerade as "first usable view".
 *
 * Iterates the octree's node list; the inner loop short-circuits on
 * the first hit, so worst case is `nodes.length` per poll (~250 ms
 * cadence) for the brief window between idle and refinement.
 *
 * The cloud's structural type is inlined here so this helper stays
 * decoupled from the concrete `StreamingSource` import — the actual
 * runtime shape is the COPC + EPT octree's shared `nodes()` surface.
 */
function hasResidentAtDepth(
  cloud: {
    readonly octree: {
      nodes: () => readonly { state: string; record: { key: { depth: number } } }[];
    };
  },
  minDepth: number,
): boolean {
  for (const node of cloud.octree.nodes()) {
    if (node.state === 'resident' && node.record.key.depth >= minDepth) return true;
  }
  return false;
}

// The readers of each streaming poll tick: they all see the one snapshot the
// panel was drawn from, so residency, the settle one-shot and the benchmark
// never read different instants.
streamingUi.onTick(({ cloud, scheduler, counts, diagnostics: diag }) => {
  // Same tick's counters; residency is source-vs-resident, not readiness.
  publishStreamingDetail(inspector, cloud, debug);
  if (diag.readinessPhase === 'settled') {
    // First settled current-view verdict: the scan route's one-shot
    // re-evaluation on the resident view, not the whole source (depth gate and
    // spend-on-landed-verdict live on the coordinator).
    routeCoordinator.onStreamingSettled({
      hierarchyDepth: cloud.octree.nodes().length > 0 ? cloud.maxDepth() : 0,
      residentPointCount: cloud.residentPointCount,
      residentAtDepth: (depth) => hasResidentAtDepth(cloud, depth),
    });
  }
  // Benchmark sampling — only when collecting. The 250 ms cadence catches
  // scheduler-tick samples through the onTick hook, not here; this loop is
  // for state-snapshot metrics (resident counts, cache outcomes, peaks).
  if (streamingBenchmark) {
    const cacheStats = scheduler.cacheStats();
    streamingBenchmark.recordCacheSnapshot({
      hits: cacheStats.hits,
      misses: cacheStats.misses,
      evictions: cacheStats.evictions,
    });
    streamingBenchmark.recordResident(
      cloud.residentPointCount,
      scheduler.pointBudget,
    );
    streamingBenchmark.recordResidentBytes(estimateGpuBytes(cloud.residentPointCount, viewer.streamingUploadedAttributes));
    // Coarse stable: the first poll at which the scheduler has settled
    // AND the resident set has meaningful coverage — i.e. spans at
    // least one refinement level beyond the root. On a slow link the
    // scheduler often reaches steady state at depth 0 (root only)
    // before the user moves; firing then would report "coarse stable
    // = first scheduler idle" instead of "first usable view", and
    // every benchmark across machines would look identical because
    // the depth-0 root takes roughly the same time everywhere.
    //
    // The guard caps at the deepest depth the hierarchy actually
    // exposes: large datasets must reach depth 2 before the marker
    // fires; tiny datasets whose entire hierarchy is depth 0–1 still
    // fire the marker once they reach their own max depth. Otherwise
    // small COPCs (test fixtures, small drone surveys) would never
    // mark coarse-stable, leaving the benchmark output with a
    // permanent em-dash placeholder.
    const targetDepth = Math.min(2, cloud.octree.nodes().length > 0 ? cloud.maxDepth() : 0);
    if (
      !coarseStableFired &&
      counts.resident > 0 &&
      counts.loading === 0 &&
      counts.queued === 0 &&
      hasResidentAtDepth(cloud, targetDepth)
    ) {
      streamingBenchmark.recordCoarseStable();
      coarseStableFired = true;
    }
  }
});

/** Reveal the "Project ready" summary card for a freshly opened scan. */
function showProjectCard(cloud: PointCloud, totalCount: number): void {
  const b = cloud.bounds(); const sizeIn = (f: SpatialContext) => describeProjectSize(b.min, b.max, { upAxis: f.upAxis, linearUnitKnown: groundMetresPermitted(f), linearUnitToMetres: f.linearUnitToMetres, verticalUnitToMetres: verticalMetresPerUnit(f, 'horizontal') ?? undefined, verticalUnitInvalid: f.verticalScaleState === 'invalid' });
  const c = crsService.context();
  // Suggest the camera preset best suited to the scan: a dismissible chip,
  // accepted in one click or ignored (it auto-hides). It shares the top-centre
  // lane with the card, so it waits for the card's own dismissal rather than
  // covering it. One lane, one owner.
  const rec = recommendCameraPreset({
    hasRgb: cloud.colors !== undefined,
    hasClassification: cloud.classification !== undefined,
    flatness: flatnessFromBounds(b.min, b.max, c.upAxis),
  });
  projectCard.show({
    name: cloud.name,
    format: cloud.sourceFormat, interpretationLevel: cloud.metadata?.interpretationLevel, truncation: cloud.metadata?.truncation,
    shownCount: cloud.pointCount,
    totalCount,
    ...sizeIn(c), source: cloud, remeasure: () => sizeIn(crsService.context()), // the Size row follows a CRS change while the card is up
    hasRgb: cloud.colors !== undefined,
    hasIntensity: cloud.intensity !== undefined,
    hasClassification: cloud.classification !== undefined,
    onDismiss: () => recommendedViewChip.show(rec, () => viewer.setCameraPreset(rec.preset)),
  });
}

/** Fetch a built-in sample (a local static file — no upload) and load it. */
async function loadFromUrl(url: string, name: string): Promise<void> {
  pcOpener.claimOpen(); // take ownership before the viewer and sample fetch, so a pending catalog pick stops now
  await ensureViewer();
  // Remote COPC / EPT URLs route through the streaming pipeline: a
  // `fetch().blob()` against a 1+ GB COPC would pull the whole file before
  // showing a point. The dispatch matches `handleRemoteUrl`'s contract, so the
  // sample button can carry a real public COPC URL like the URL field does.
  const looksLikeRemoteStream =
    /^https?:\/\//i.test(url) &&
    (/\.copc\.laz$/i.test(url) || /\/ept\.json(?:\?|#|$)/i.test(url));
  if (looksLikeRemoteStream) {
    return handleRemoteUrl(url).catch((err) => {
      dropZone.setError(
        err instanceof Error ? err.message : `Failed to stream ${name}.`,
      );
    });
  }
  dropZone.setProgress(`Loading ${name}…`);
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load sample: ${name}`);
    const blob = await response.blob();
    await handleFile(new File([blob], name));
  } catch (err) {
    dropZone.setError(err instanceof Error ? err.message : 'Failed to load the sample');
  }
}

/**
 * Tear the session down to the empty state. Shared by removing the last cloud
 * and by the Close action: clears tools, measurements, saved views, and the
 * panels, then shows the empty state so another scan can be loaded.
 */
/** The open scene closed or was replaced: its clip box and point filters go with it. The next reveal fits the clip to the new scan. */
function retireSceneState(): void {
  disarmLasso(lassoArming, { clearHighlight: true, clearPending: true }); // the lasso and its waiting result were on the scene that is going
  clipPanel.setVisible(false); clipFlow.reset(); // hiding the clip panel also clears the active clip
  viewer.setElevationFilter(undefined); inspector.setElevationExtent(null); activeElevFilter = null;
  viewer.setIntensityFilter(undefined); inspector.setIntensityExtent(null); activeIntenFilter = null;
  visuals.resetStreamingFilterSeed(); clearJobDetails(); // the next sheet and session must not carry this scene's client
}
function resetToEmptyState(): void {
  lastCloudName = 'contours'; analyseProfileVisibility.clear(); viewer.setMeasureMode(false); // drop the saved Analyse state first: turning a tool off must not bring it back
  viewer.setInspectMode(false); viewer.annotate.closeEditor(); viewer.setAnnotateMode(false); // the card closes with the scan, unasked
  viewer.clearMeasurements(); clearPendingSessionRestore();
  // No scan open → take the compass down (nothing to orient).
  compass.refresh();
  retireSceneState();
  // Hide + clear the Analyse panel so it doesn't linger with stale terrain
  // results after the scan is closed. v0.4.0. Null-safe (lazy-mounted); also
  // reset the tracked desired state so a fresh open starts hidden/collapsed.
  if (analysePanel) {
    analysePanel.update(null);
    analysePanel.setVisible(false);
  }
  analyseDesiredVisible = false;
  analyseExpanded = false;
  // Hide the Space / Object (non-terrain) panel too — it was added after this
  // reset path and a closed 360 / object scan would otherwise leave its report
  // lingering over the empty state. v0.4.3. Null-safe: the panel is lazy-mounted,
  // so a reset before any scan simply has nothing to clear. Drop the tracked
  // content + desired state so a fresh open starts hidden with no stale report.
  objectPanel?.setVisible(false);
  objectDesiredVisible = false;
  objectContent = null;
  // Hide the Measurements panel and drop its tracked desired state so a fresh
  // open starts hidden. Null-safe: the panel is lazy-mounted, so a reset before
  // any scan simply has nothing to clear.
  measureMount.hide();
  // No scan → hide the phone bottom-sheet (no-op on desktop).
  syncMobileSheet?.();
  // Abort any in-flight terrain compute (worker job + its reply) so a result
  // for the now-closed scan can never land on the panel, and drop every cached
  // terrain core so a stale core can't be served for a different scan and
  // memory stays bounded. Guarded inside the runner: the cache chunk is only
  // loaded after the first Analyse run, and before that there is nothing to
  // clear — so this never eagerly pulls the heavy analysis chunk.
  terrainRunner.abortAndClearCache();
  // Drop the DTM-confidence grid and disable the Coverage colour chip — the
  // grid belongs to the now-closed scan, so the 3D coverage mode must not tint
  // a different cloud with stale trust.
  viewer.setCoverageGrid(null);
  inspector.setCoverageAvailable(false);
  // Hide + clear the class legend (and Process Studio) so neither lingers with a
  // stale scan after close. v0.4.1.
  classLegendPanel.setClasses(new Map());
  runtime.streamingClasses.reset(); // no scan, so no streamed class tally either
  classLegendPanel.hide();
  hideReclassifyUi();
  // Clear the inspector's copy/JSON scope stamp now there's no active filter.
  syncInspectClassScope();
  lastStreamingReportCloud = null;
  // Cancel any pending scan-type re-route + reset its state so a timer can't
  // fire against the now-closed scan, and the next open routes from scratch.
  routeCoordinator.reset(); // also drops the space-export context that outlived its scan
  exportPanel.setVisible(false);
  sourceFileById.clear();
  reducedById.clear();
  dock.setMeasureEnabled(false);
  dock.setInspectEnabled(false);
  dock.setProbeEnabled(false);
  dock.setAnnotateEnabled(false);
  dock.setAnalyseEnabled(false);
  dock.setCloseEnabled(false);
  // Hide the dock entirely while back in the empty state. This
  // pairs with `setEmpty(false)` on every attach path.
  dock.setEmpty(true);
  inspector.setEmpty(true);
  inspector.clear();
  captureProvenance.clear();
  // `crsService.clear()` broadcasts `null` to the inspector via its
  // subscription, which restores the CRS placeholder.
  crsCoordinator.clearDatasetKey();
  crsService.clear();
  // Clear the point inspector's coordinate context so a future Inspect
  // click on a different scan doesn't compute against the previous
  // scan's origin / CRS.
  if (viewerReady) {
    try { viewer.setInspectCoordinateContext({}); }
    catch { /* defensive */ }
  }
  // Visual Export Studio — no scan loaded, no source to render. The
  // buttons go back to disabled with their "load a scan first" hint so the
  // user can't fire an export against nothing.
  exportPanel.setImageExportEnabled(false);
  stage.showEmptyState();
  navBar.element.classList.add('olv-hidden');
  // Reset the NavBar mode to 'orbit'. The "Click the scan to look around"
  // prompt is gated on the mode being walk/fly + cursor-not-locked; if a
  // user closes a project while in walk/fly mode, the prompt sticks around
  // and floats over the empty-state Open-a-scan UI (visibly covering the
  // QUICK DEMOS section). Resetting to orbit hides it via `_render`.
  navBar.setMode('orbit');
  navWiring.resetPlanView();
  navBar.hideTouchHint();
  projectCard.hide();
  // Hides the phone-only View launcher; the sheet is closed by clear().
  document.body.classList.remove('olv-has-scan');
  scans.clear();
  bookmarks.clear();
  viewer.annotate.reset();
  refreshMeasurePanel();
  refreshAnnotationPanel();
}

/** Compare elevation over the chosen Before/After pair (app/compareExport.ts). */
function compareLoadedLayers(): void { runCompareLoadedLayers({ inspector, viewer, crsService }); }

function activateLayer(id: string): void { if (scans.activeId === id) { return; } scans.setActive(id); const c = scans.activeCloud(); if (c) carryClassFilter(classLegendPanel, () => refreshActiveLayerSurfaces({ refreshCrs: (cl) => crsCoordinator.refreshCrsForStaticCloud(cl), refreshProvenance: (cl, layerId) => inspectorCards.refreshProvenance(cl, layerId), refreshDatasetIntelligence: (cl) => inspectorCards.refreshDatasetIntelligenceFromStaticCloud(cl), refreshClassLegend, syncColorMode: syncColorModeForActive, setDetail: (shown, total) => inspector.setDetail(shown, total), setReport: (cl) => inspector.setReport(runModules(cl, currentClassScope(cl))), refreshDatasetStory: () => { if (analysePanel) terrainRunner.refreshDatasetStory(analysePanel); } }, c, id), showLassoToast); } // a static layer became the active scan: its CRS (so the measure units), cards, class legend, colour chips, point count and Scan Report
function removeCloud(id: string): void {
  const next = survivorAfterRemoval(viewer.clouds(), id, scans.activeId); crsCoordinator.forgetLayer(viewer.getCloud(id)); viewer.removeCloud(id); // removing the active layer promotes a survivor
  inspector.removeCloud(id);
  sourceFileById.delete(id);
  reducedById.delete(id);
  layerVisible.delete(id);
  if (layers.solo === id) layers.solo = null;
  if (next && next !== scans.activeId) activateLayer(next); else scans.clearIf(id); inspector.compareDifference.dropStale(); // a comparison on this scan goes with it
  captureProvenance.clearIf(id); exportPanel.forgetFindingsFor(id); // a removed scan's saved findings go with it
  if (viewer.clouds().length === 0 && !viewer.hasStreamingCloud) resetToEmptyState(); // a stream opened beside the static layers stays
  else {
    layerService.refreshCrsFlags(); terrainRunner.releaseClosedScanLayers(); // a contour layer of the removed scan goes, even when the active scan stayed
    layerService.applyVisibility();
    inspector.setElevationExtent(viewer.elevationExtent()); inspector.setIntensityExtent(viewer.intensityExtent());
    syncProjectElevationScale(); const sc = viewer.streamingCloud; if (viewer.clouds().length === 0 && sc) refreshStreamSurfaces({ refreshCrs: (s) => crsCoordinator.refreshCrsForStreamingCloud(s as unknown as Parameters<typeof crsCoordinator.refreshCrsForStreamingCloud>[0]), refreshProvenance: (s) => inspectorCards.refreshProvenanceFromStreaming(s), refreshDatasetIntelligence: () => inspector.clearDatasetIntelligence() /* the removed layer's card; an out-of-core source, the one stream that opens beside static layers, has none of its own */, streamClasses: () => runtime.streamingClasses.aggregate(), reseedLegend: (classes) => { classLegendPanel.setClasses(classes, undefined, sc.pointFormat); classLegendPanel.setStreamingMode(true); if (classLegendPanel.hasClasses()) { classLegendPanel.show(); } else { classLegendPanel.hide(); } viewer.applyClassVisibility(classLegendPanel.getVisibility()); syncInspectClassScope(); }, refreshReport: refreshScopedReport, refreshDatasetStory: () => { if (analysePanel) terrainRunner.refreshDatasetStory(analysePanel); } }, sc); // the stream is the whole scene again: its CRS, cards, legend and report
  }
}

function resetStreamState(): void {
  lastStreamingReportCloud = null; // a streaming swap never reaches `closeStreaming`
  runtime.streamingClasses.reset(); // node ids are unique only within one source
}
/**
 * Free every open static cloud (GPU buffers, source-file and reduced-flag map
 * entries) before a new scan takes over, so the prior cloud cannot leak on a
 * reopen (`scans.activeId` is overwritten). The caller adds the replacement.
 */
function clearOpenStaticLayers(): void {
  resetStreamState();
  for (const id of viewer.clouds()) {
    viewer.removeCloud(id);
    inspector.removeCloud(id);
    sourceFileById.delete(id);
    reducedById.delete(id);
    scans.clearIf(id);
  }
  layerVisible.clear();
  layers.solo = null;
  scans.syncActive();
}

function closeScan(): void { // the guarded entry is requestCloseScan
  if (viewer.hasStreamingCloud) closeStreaming();
  for (const id of viewer.clouds()) {
    viewer.removeCloud(id);
    inspector.removeCloud(id);
  }
  layerVisible.clear();
  layers.solo = null; recovery?.clear();
  resetToEmptyState();
}
const requestReplace = (req: import('./app/discardGuard').ReplaceRequest): Promise<import('./app/discardGuard').ReplaceOutcome> => loadDiscardGuard().then((m) => m.requestReplace(req, { work: discardableWork, saveSession: exportSession, snapshot: async () => (await recovery?.snapshotNow()) === true, notify: showLassoToast })); let closeGuard: Promise<() => Promise<boolean>> | null = null; const requestCloseScan = (): Promise<boolean> => (closeGuard ??= loadCloseScanGuard().then((m) => m.createCloseScanGuard({ close: closeScan, saveSession: exportSession, onSaveFailed: () => showLassoToast('Session not saved. The scan is still open.'), notify: showLassoToast, work: discardableWork }))).then((g) => g());
function discardableWork() {
  return ({ measurements: viewerReady ? viewer.measure.getMeasurements().length : 0, annotations: viewerReady ? viewer.annotate.getAnnotations().length : 0, views: viewBookmarks.savedViews.length, ...staticClassEditWork(viewer), results: workspaceShell?.readyResultCount() ?? 0, draft: viewerReady && viewer.annotate.hasUnsavedEdit });
}

/** Save the current view as a PNG (`app/snapshotAction.ts`, a lazy chunk). */
async function saveSnapshot(): Promise<void> {
  const refused = snapshotRefusal(!!scans.activeExportTargetId()); if (refused) { showLassoToast(refused); return; }
  const onError = (message: string): void => dropZone.setError(message);
  const deps = {
    viewer,
    classScopeStamp: currentClassScopeStamp,
    referencePlaneNote: () => inspector.referencePlane?.figureNote() ?? null,
    onError, toast: showLassoToast, baseName: () => baseName(viewer.streamingCloud?.name ?? scans.activeCloud()?.name ?? 'openlidarviewer'),
  };
  await loadSnapshotAction().then((m) => m.saveSnapshot(deps), () => onError('Could not save the view'));
}

// Root owner (docs/disposal-contracts.md): a non-persisted pagehide releases these, newest first.
runtime.lifetime.own({
  stage: () => stage.dispose(), 'nav bar': () => navBar.dispose(),
  viewer: () => { debugOverlay?.stop(); viewer?.dispose(); },
  'decode workers': () => { copcDecoder?.dispose(); eptLaszipDecoder?.dispose(); },
  'streaming session': () => streamingUi.endSession(),
  'reference plane': () => inspector.referencePlane?.dispose(),
}, window);
// Crash/reload recovery (src/app/recovery): journals the Save session JSON, never the cloud.
let recovery: import('./app/recovery/recoveryController').RecoveryHandle | null = null;
if (!bareMode) void loadRecovery().then((m) => { recovery = m.startRecovery({ lifetime: runtime.lifetime, isLoading: () => loading, heldWork: heldWorkRecovery(sessionIoDeps), restore: (json) => importSession(new File([json], 'recovery.olvsession')),
  serialize: async () => (scans.activeExportTargetId() ? (await loadSessionSnapshot()).serializeActiveSession({ ...(await loadSession()), ...(analysePanel?.currentResultForProvenance() ? await loadExportProvenance() : {}) }, sessionSnapshotDeps) : null) }); }, () => {});
