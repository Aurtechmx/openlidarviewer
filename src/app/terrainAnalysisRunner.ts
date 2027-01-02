// Terrain-analysis orchestration — extracted from main.ts.
//
// `run()` drives the confidence-aware terrain pipeline on the loaded scan and
// updates the Analyse panel. The async path is fully race-guarded: each run
// claims a monotonic token + snapshots the active dataset, and bails after
// every await if a newer run started, the scan changed/closed, or the panel
// was hidden — only the winning run touches the UI (the A-1 stale-result
// guard). The heavy core is cached by a content+params fingerprint and computed
// off the main thread in a worker (with a safe main-thread fallback).
//
// The three pieces of mutable run state (the token, the in-flight
// AbortController, and the lazily-captured cache-clear fn) belong together with
// the runner, so they are encapsulated here. `abortAndClearCache()` exposes the
// teardown the reset-to-empty path needs without reaching into that state.
//
// Stateful collaborators that change over the app's lifetime — the lazy
// `viewer` and the `activeId` selection — are read through getters so the
// runner always sees current values without a top-level `viewer.*` dereference
// in main.ts.
import type { ScientificReceipt } from '../science/scientificReceipt';
import type { Viewer } from '../render/Viewer';
import type { ComputeCoreAsyncFn } from '../terrain/contour/terrainCoreCache';
import { ProcessService } from '../process/ProcessService';
import type { ProductId, ScanFacts } from '../process/ProcessPlan';
import type { AuthorizationCheck } from '../process/ProcessService';
import { yUpOriginToCanonicalZUp } from '../terrain/canonicalFrame';
import { gatherSampleScale, gatherSourceCount, gatherUpAxisNote, UNPROVEN_FRAME_REASON, unprovenFrameReasonFor } from '../terrain/gatherUpAxis';
import type { AnalysePanel } from '../ui/AnalysePanel';
import { captureTerrainRunReads, recordTerrainRunReads, terrainRunCrsRefusal } from './projectFrame';
import { layerIdentityRefusal } from './layerFrames';
import type { PointCloud } from '../model/PointCloud';
import { terrainClipKey, terrainClipNote, type TerrainClipNote } from './terrainClip';
// Shell-resident already (ExportPanel renders Export Health, main builds the
// story inputs), so reading the Dataset Story here adds no chunk weight.
import { buildScanStory, streamFullyLoaded, type ScanStoryInputs } from '../intelligence/scanStory';
import { renderDatasetStoryCard } from '../ui/scanStoryViews';
import type { CrsService } from '../geo/CrsService';

/**
 * What this runner needs from the CRS service: the resolved CRS and the one
 * spatial context every metric reads. Asking for the two members it uses rather
 * than the whole class keeps the dependency honest — and lets a test double be
 * type-checked against the real shape instead of cast past the compiler, which
 * is how a double last fell silently behind this interface.
 *
 * A full `CrsService` satisfies this, so no caller changes.
 */
export type TerrainCrsFacts = Pick<CrsService, 'current' | 'context' | 'crsRevision'>;
// The one spatial context this pipeline reads its unit / datum / axis facts
// from, plus the named vertical-fallback policy that replaces the local
// `verticalUnitToMetres ?? linearUnitToMetres` chains.
import { elevationWorkflowRefusal, verticalMetresPerUnit, type SpatialContext } from '../geo/SpatialContext';
import { withoutBaseCode } from '../convert/baseCode';
import { isGeographicEpsg } from '../convert/epsg';
import { mostlyDegrees } from '../io/possibleDegrees';
import { declaredLocalFrameName } from '../export/lonLatMapper';
import { runGroundIsProducer } from '../terrain/ground/terrainExecution';
import { analysedBasisOf, fileTotalOf, readScansOf, withUpAxis, areaBasisLine, clipBasisText, areaIncompleteText, WITHHELD_RECOVERY_STATUS, type AnalysedArea, type AnalysedBasis } from '../terrain/export/analysedBasis';
import type {
  AnalyseContoursResult,
  TerrainCore,
  TerrainCoreParams,
} from '../terrain/contour/analyseContours';
import type { TerrainCoreSource } from '../terrain/contour/terrainCoreCache';
import type { ContourShapeStyle } from '../terrain/contour/contourShapeStyle';
import type { ContourGeneralizeMode } from '../terrain/contour/terrainAwareTolerance';
// TYPE-ONLY: the service and the overlay it builds both load lazily, so
// neither this import nor the runner widens the startup shell chunk.
import type { ContourLayerService } from './contourLayerService';
import type { DerivedLayer, DerivedLayerStore } from '../model/DerivedLayer';
import type { DerivedLayersList } from '../ui/DerivedLayersList';
import {
  loadTerrainCoreCache, loadTerrainCoreStore,
  loadComputeTerrainCoreAsync,
  loadContourLayerService,
  loadContourOverlay,
  loadDerivedLayer,
  loadDerivedLayersList,
  loadDerivedLayerReceipt,
  loadWithheldAwareTerrainGather,
  invalidateCheckpointReview,
  invalidateFlowOverlay,
  invalidateTerrainAccessOverlay,
  invalidateObservatoryOverlay,
  replaceImageLayer,
  replaceFlightPath,
} from '../lazyChunks';
// Tiny pure constant (no heavy terrain code rides along) — the unit-aware
// cell floor must agree with the metres-per-degree scale the pipeline uses.
import {
  METRES_PER_DEGREE,
  TerrainRefusalError,
  webMercatorRefusal,
  webMercatorNote,
  webMercatorScaleBound,
  type WebMercatorScaleBound,
} from '../terrain/ground/horizontalScale';
import { analysisInputsOf, recordAnalysisInputs } from '../io/streamedClouds';
import { exceedsWholeFileCap } from '../io/loadPlan';
import { truncationOf } from '../io/truncation';
import { coarserFloat32Step } from '../io/sourceFloat32';
import { passesPrecisionBudget, sourceCoordinateStep, sourceStepNote, type SourceCoordinateStep } from '../io/sourceCoordinateStep';
import type { SourceFloat32Step } from '../model/PointCloud';
// Honest vertical-unit label for the Contour Studio launch frame (feet vs metres).
import { verticalUnitLabel } from '../units/units';
// The in-memory Float32 precision policy the Contour Studio deliverables gate on.
import { scanPrecisionPermit } from './scanPrecision';
import { overlayRegistry } from './overlayRegistry';
import { onTerrainSurfacesChanged } from './results/resultSignals';
import { CONTOUR_LAYER_DEFAULTS } from '../model/contourLayerStyle';
import { TerrainRequests, type TerrainRequest } from './terrainRequests';
import { recordAreaRun, type AreaReread, type AreaRunFacts } from '../terrain/export/areaRunFacts';
import type { PrecisionPermit } from '../geo/inMemoryPrecision';
import type { TerrainWithheldOutcome } from '../render/terrainStreamSample';
import { chunkFailureText, classifyLoadError, OFFLINE_CHUNK_MESSAGE } from './staleChunkReload';

/**
 * Derive the interval-INDEPENDENT core params (cell size + resolved CRS / datum)
 * from the gathered positions, exactly as {@link TerrainAnalysisRunner.run}
 * does. Factored out so the PDF export's interval re-pick produces a
 * byte-identical fingerprint and therefore HITS the same cached core instead of
 * recomputing the heavy half. Exported for the unit tests (pure).
 *
 * `getWorldOriginY` lazily supplies the active cloud's render-recentre offset
 * on the second horizontal axis (world Y), or null when unknown. Only invoked
 * for a GEOGRAPHIC frame — there the local Y axis is latitude minus that
 * offset, so `originY + localCentreY` recovers the grid-centre LATITUDE the
 * cos φ corrections need. Projected frames never touch it.
 */
/**
 * Mint the frame's authorizer: a token from the state the frame was built on,
 * verified at export against the state the scan is in then, so a change
 * between the two caps the export. The verifying service is rebuilt only when
 * the facts object itself changes, so repeated clicks on an unchanged scan
 * re-plan nothing.
 */
/**
 * Why the gather read nothing when loaded scans are open but none is both shown
 * and unlocked; null otherwise. The gather reads a stream only when it is open
 * alone.
 */
export function noShownScanReason(viewer: Pick<Viewer, 'clouds' | 'isCloudVisible' | 'isCloudLocked'>): string | null {
  const ids = viewer.clouds();
  if (ids.length === 0) return null;
  if (ids.some((id) => viewer.isCloudVisible(id) && !viewer.isCloudLocked(id))) return null;
  if (ids.length > 1) {
    return 'Every open scan is hidden or locked out of picking. Show and unlock one in Data, then run terrain analysis.';
  }
  const hidden = !viewer.isCloudVisible(ids[0]);
  const locked = viewer.isCloudLocked(ids[0]);
  if (hidden && locked) return 'The open scan is hidden and locked out of picking. Show and unlock it in Data, then run terrain analysis.';
  if (hidden) return 'The open scan is hidden. Show it in Data, then run terrain analysis.';
  return 'The open scan is locked out of picking. Unlock it in Data, then run terrain analysis.';
}

/**
 * Why a terrain run would be refused now: no shown, unlocked scan; a shown
 * layer whose stored correction is pending or cannot be verified; several
 * shown layers of which none may be combined; or layers the run would read
 * that disagree on their coordinate system. The runner refuses with the same
 * reason and the Analyse home's Terrain row states it, so the Terrain page
 * never reads Ready above a refusal.
 */
export function terrainBlockReason(
  viewer: Parameters<typeof noShownScanReason>[0] & Parameters<typeof terrainRunCrsRefusal>[0] & { cloudCompatibility?(id: string): string | undefined },
  active: Parameters<typeof terrainRunCrsRefusal>[1],
  crs: Parameters<typeof terrainRunCrsRefusal>[2],
): string | null {
  const noShown = noShownScanReason(viewer);
  if (noShown) return noShown;
  const shown = viewer.clouds().filter((id) => viewer.isCloudVisible(id) && !viewer.isCloudLocked(id));
  const shownClouds = shown.map((id) => viewer.getCloud(id)).filter((c): c is PointCloud => c !== undefined);
  const identity = layerIdentityRefusal(crs, shownClouds, 'run terrain analysis again');
  if (identity) return identity;
  if (shown.length > 1 && !shown.some((id) => viewer.gatherReads(id))) {
    return unprovenFrameReasonFor(shown.map((id) => viewer.cloudCompatibility?.(id)));
  }
  return terrainRunCrsRefusal(viewer, active, crs);
}

function authorizerFor(
  frameFacts: ScanFacts | null,
  frameService: ProcessService,
  getScanFacts?: () => ScanFacts | null,
): (product: 'contours' | 'dtm') => { product: 'contours' | 'dtm'; token: unknown; verify: (t: unknown, p: ProductId) => AuthorizationCheck } {
  let cachedFacts: ScanFacts | null = frameFacts;
  let cachedService = frameService;
  return (product) => {
    const live = getScanFacts?.() ?? null;
    if (live !== cachedFacts) {
      cachedFacts = live;
      cachedService = live ? ProcessService.fromFacts([live]) : frameService;
    }
    return {
      product,
      token: frameService.authorize(product),
      verify: (t, p) => cachedService.verifyAuthorization(t, p),
    };
  };
}

const webMercatorBounds = new WeakMap<TerrainCoreParams, WebMercatorScaleBound>();

/** The Web Mercator scale bound `deriveCoreParams` took for `params`, or undefined when the frame is not Web Mercator. */
export function webMercatorBoundFor(params: TerrainCoreParams): WebMercatorScaleBound | undefined {
  return webMercatorBounds.get(params);
}

/**
 * The analysis cell for a horizontal extent, in source units: about 256 cells
 * across, and never under 0.25 m.
 */
export function terrainCellSize(extent: number, metresPerUnit: number): number {
  return Math.max(0.25 / metresPerUnit, Math.max(extent, 1 / metresPerUnit) / 256);
}

export function deriveCoreParams(
  positions: Float32Array,
  classification: Uint8Array | undefined,
  crsService: TerrainCrsFacts,
  totalPoints?: number,
  residentOnly = false,
  getWorldOriginY?: () => number | null,
  withheld?: TerrainWithheldOutcome,
): TerrainCoreParams {
  const n = positions.length / 3;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  // ONE spatial context for this derivation. Every frame fact below — the
  // geographic flag, the horizontal factor, the vertical factor, the datum, the
  // CRS label and both EPSG codes — is read off it, so the params handed to the
  // terrain core cannot disagree with each other about the same scan.
  const ctx = crsService.context();
  // The shared elevation-workflow gate. Every terrain product (analysis,
  // contours, DEM export, flow, access) is built from the core these params
  // key, so a frame refused here is refused for all of them.
  const frameRefusal = elevationWorkflowRefusal(ctx, { webMercatorGroundScale: true });
  if (frameRefusal !== null) throw new TerrainRefusalError(frameRefusal);
  const isGeographic = ctx.isGeographic;
  // A Web Mercator grid is converted with the WGS 84 ground scale at the scan's
  // latitude, which needs the scan's position: the world northing of the grid
  // is the origin plus the local Y. The coordinates and the georeference stay
  // in Web Mercator; only the metric figures use the factor. Beyond the error
  // one factor can stand for, the run is refused with the reason.
  let webMercator: WebMercatorScaleBound | undefined;
  if (ctx.metricValidity === 'grid-only') {
    const originY = getWorldOriginY?.();
    if (originY == null || !Number.isFinite(originY) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
      throw new TerrainRefusalError(
        'This scan is Web Mercator and its position cannot be read, so its ground scale cannot be taken. Reopen the scan, or reproject it to a local metric CRS such as UTM.',
      );
    }
    webMercator = webMercatorScaleBound(originY + minY, originY + maxY);
    const scaleRefusal = webMercatorRefusal(webMercator);
    if (scaleRefusal !== null) throw new TerrainRefusalError(scaleRefusal);
  }
  // Aim for a grid ~256 cells across, clamped to a sane floor. The floor is
  // 0.25 METRES expressed in SOURCE units — the old raw `0.25` was unit-blind:
  // on a geographic (degree) CRS it forced 0.25° ≈ 28 km cells, collapsing any
  // scan under ~64° of extent to 1–2 cells. Degrees
  // divide by metres-per-degree; feet by metres-per-foot; metres unchanged.
  //
  // This reads the declared factor WITHOUT the `linearUnitKnown` gate, on
  // purpose. A cell size is grid geometry, not a metric claim: the floor only
  // has to keep the raster self-consistent with the coordinates it is built
  // over. The metric claims downstream (densities, areas, volumes) are the ones
  // that gate on the context's `metricClaimsPermitted`.
  let metresPerUnit: number;
  if (isGeographic) {
    metresPerUnit = METRES_PER_DEGREE;
  } else if (webMercator) {
    metresPerUnit = webMercator.groundPerGrid * (ctx.linearUnitToMetres > 0 ? ctx.linearUnitToMetres : 1);
  } else if (ctx.linearUnitToMetres > 0) {
    metresPerUnit = ctx.linearUnitToMetres;
  } else {
    metresPerUnit = 1;
  }
  const cellSizeM = terrainCellSize(Math.max(maxX - minX, maxY - minY), metresPerUnit);
  // Grid-centre latitude for the pipeline's cos φ east–west corrections.
  // Local render space subtracts the cloud's world origin, so add it back.
  // Every loader recentres (a file that needed none carries a KNOWN [0,0,0]
  // origin), so a missing origin means unknown, never zero: reading it as 0
  // put a 45° scan at the equator. Null for projected frames and for an
  // unknown origin; the core then warns and withholds metre geometry.
  const originY = isGeographic ? getWorldOriginY?.() : null;
  const latitudeDeg =
    isGeographic && originY != null && Number.isFinite(originY)
      && Number.isFinite(minY) && Number.isFinite(maxY)
      ? originY + (minY + maxY) / 2
      : null;
  // A geographic code in a projected record can be the base of its projection:
  // the products of a grid in metres then carry the name and no code.
  const inQuestion = ctx.kind === 'projected' && ctx.epsg != null && isGeographicEpsg(ctx.epsg) ? crsService.current() : null;
  const system = inQuestion && withoutBaseCode(inQuestion, () => {
    const north = getWorldOriginY?.() ?? 0;
    return mostlyDegrees(n, (i, out) => { out[1] = north + positions[i * 3 + 1]; });
  });
  const crsName = ctx.kind === 'projected' || ctx.kind === 'geographic' ? system?.name ?? ctx.crsName : null;
  // Stride honesty: the gather caps huge clouds (≤ 300 k points), so per-cell
  // densities — and the USGS QL graded from them — must be scaled back up by
  // scan-points-per-analysed-point or a stride-50 gather reads 50× too sparse.
  // ≥ 1 always (an un-strided gather scales by exactly 1); guarded against a
  // zero/absent count so a degenerate gather can never produce 0/NaN/Infinity.
  // Withheld points the gather read and left out count as read, not unread, so
  // an unstrided read with Withheld records scales by exactly 1.
  const samplePointScale = gatherSampleScale(n, totalPoints, withheld?.withheldExcludedCount);
  const params: TerrainCoreParams = {
    cellSizeM,
    crs: crsName,
    // A declared local frame (LOCAL_CS / ENGCRS) is named in the texts, not called unknown.
    localFrameName: crsName == null ? declaredLocalFrameName(crsService.current()) : null,
    // Numeric codes travel beside the label so no export ever recovers a code
    // from display prose again.
    horizontalEpsg: (system ?? ctx).epsg ?? null,
    verticalEpsg: ctx.verticalEpsg ?? null,
    isGeographic,
    latitudeDeg,
    // Elevation converts by the Z-axis's OWN unit when the file declares one
    // (e.g. feet height over a metre grid); otherwise it follows the horizontal
    // unit — the GeoTIFF default that vertical units track the model's units.
    // Same reasoning as the cell floor: the raster has to be internally
    // consistent, so the unconditional GeoTIFF fallback is the right policy
    // HERE, and it is named rather than re-spelled as a `??` chain.
    verticalUnitToMetres: verticalMetresPerUnit(ctx, 'horizontal') ?? 1,
    // Web Mercator: ground metres per grid unit at the scan's latitude, so
    // slopes, areas and densities are ground figures. Otherwise the CRS's unit.
    horizontalUnitToMetres: webMercator ? webMercator.groundPerGrid * ctx.linearUnitToMetres : ctx.linearUnitToMetres,
    // The two FACTS beside the two FACTORS. The factors above are the GeoTIFF
    // geometry policy and are never undefined; the core derived "resolved" from
    // their finiteness, so on a scan with no CRS (placeholder factor 1) every
    // unit-withholding branch was unreachable from here: the panel captioned
    // source-unit residuals "m", the ASPRS fields were populated, and the metre
    // grid ladder was applied to raw coordinates. These read the claim policy.
    verticalScaleKnown: verticalMetresPerUnit(ctx, 'horizontal-when-known') !== undefined,
    horizontalScaleKnown: ctx.linearUnitKnown,
    verticalDatum: ctx.verticalDatum ?? null,
    classification,
    samplePointScale,
    residentOnly,
    // What the gather did with Withheld points, stamped on the DTM by the core
    // and keyed into the cache so a switched policy never reuses a stale core.
    ...(withheld
      ? {
        withheldExcluded: withheld.withheldExcluded,
        withheldExcludedCount: withheld.withheldExcludedCount,
      }
      : {}),
  };
  if (webMercator) webMercatorBounds.set(params, webMercator);
  return params;
}

export interface TerrainAnalysisRunnerDeps {
  /** Returns the lazy Viewer instance (null-typed until its chunk resolves). */
  getViewer: () => Viewer;
  /**
   * Returns the Analyse panel the winning run updates. A GETTER, not the panel
   * itself, because the panel is lazy-mounted on first scan load — the runner is
   * constructed at boot (before the panel exists) and must read the live
   * reference, not a captured null sentinel. Every `run()` entry point fires only
   * after the panel has mounted, so it resolves non-null when a run touches it.
   */
  getAnalysePanel: () => AnalysePanel;
  /** The active static cloud id, snapshotted per run for the stale-result guard. */
  getActiveId: () => string | null;
  /** Why the run must not start (the scan it reads has another CRS than the active scan), or null. */
  runCrsRefusal?: () => string | null;
  /** The centralised CRS service — feeds the resolved CRS into the analysis. */
  crsService: TerrainCrsFacts;
  /**
   * Fired with the winning run's result right after it lands on the panel. The
   * host uses it to wire post-analysis state that lives outside the panel — e.g.
   * adopting the DTM-confidence grid on the Viewer so the "Coverage" colour mode
   * becomes available. Never fired for a stale / aborted run.
   */
  onResult?: (result: AnalyseContoursResult) => void;
  /**
   * The active scan's facts as Process Studio evaluates them, or null when no
   * signal is available. The contour frame reads its coverage and its
   * capability verdicts from these, so the launcher, the workspace claim and
   * the export permit resolve from the facts the studio shows. Optional: a
   * caller without a studio falls back to the grid's own coverage flag.
   */
  getScanFacts?: () => ScanFacts | null;
  /**
   * The canonical story inputs for the active scan, or nothing when the host
   * does not offer them. The runner reduces them with `buildScanStory` and
   * hands the card to the panel, so the Dataset Story is reachable beside the
   * work instead of only through a command-palette modal. The runner never
   * builds or reinterprets an input: it passes what the host gathered.
   */
  buildStoryInputs?: () => ScanStoryInputs;
  /**
   * Resolve the original File behind a static cloud, when one is retained
   * (openScan.ts keeps one per loaded local file so the Export panel can offer
   * a full-resolution re-decode; a streamed/remote scan has none). Returning
   * non-null is also the runner's signal that the cloud was reduced at load,
   * since the host returns null for a cloud it never downsampled, so the runner
   * never re-decodes a file that already gathers in full. Optional: a host
   * that never wires this simply never attempts the recovery gather, and a
   * cloud with withheldExcluded === null keeps reporting "not recorded" as it
   * does today.
   */
  getRecoverySource?: (id: string) => File | null;
}

/** Points read from the source inside a drawn area, ready to analyse (see app/areaAnalysis.ts). */
export interface AreaTerrainRun {
  /** Render-local, as the stream's own nodes are. */
  readonly xyz: Float32Array;
  /** The whole run's settings: grid, classes, units and frame facts. */
  readonly coreParams: TerrainCoreParams;
  readonly basis: AnalysedArea;
  /** CRS revision the settings were taken under; a change since drops the run. */
  readonly crsRevision: number;
  readonly signal: AbortSignal;
  /** The request the click made; absent for a caller that takes its place here. */
  readonly request?: TerrainRequest;
  /** Reads the same points again for the sensitivity runs and a review package, or throws when they differ. */
  readonly reread?: AreaReread;
  /** What the exported receipt states about this run. */
  readonly receipt?: AreaRunFacts;
  /** The clip box the area was read from ({@link terrainClipKey}); absent for a drawn polygon. */
  readonly clipKey?: string;
}

export interface TerrainAnalysisRunner {
  /** Take an analysis click's place in the order. */
  ticket(): number;
  /** Make an area click the current request, stopping the one before; null when a newer one is. */
  beginArea(ticket: number): TerrainRequest | null;
  /**
   * Analyse a drawn area's points and put the result on the panel. Resolves
   * true when it landed; on a cancel, a failure or a newer run the panel keeps
   * the result it had. Later interval picks and exports reuse its core.
   */
  runArea(area: AreaTerrainRun): Promise<boolean>;
  /**
   * Run the confidence-aware terrain pipeline on the loaded scan and update
   * the Analyse panel. Points are gathered (and strided if huge) from the
   * Viewer; the analysis is synchronous but yields once so the busy state
   * paints, and is fully guarded so a failure never breaks the shell.
   */
  run(intervalM?: number): Promise<void>;
  /**
   * Build a fresh contour result at a chosen interval for the PDF export WITHOUT
   * touching the visible panel/result. Reuses the SAME cached-core path as
   * {@link run} (`getOrComputeCoreAsync` → cache hit → `contoursFromCore`), so a
   * re-pick on the open scan never recomputes the heavy half. Throws when no
   * scan is loaded. Has no side effects on the panel.
   */
  buildResultAtInterval(intervalM: number): Promise<AnalyseContoursResult>;
  /**
   * The contours derived-layer service, or null before the first analysis has
   * drawn one. The UI reads it to drive the layer's visibility, opacity and
   * style; it is created lazily so the overlay chunk (and three) never loads for
   * a session that never analyses terrain.
   */
  getContourLayers(): ContourLayerService | null;
  /**
   * Told whenever a derived layer is added, changed or removed, and once when
   * the shared store is first built. Returns an unsubscribe.
   */
  subscribeDerivedLayers(fn: () => void): () => void;
  /**
   * Build a fresh contour result at a chosen interval AND shape style for an
   * export ONLY, over the SAME cached core path as {@link run}. Generalises
   * {@link buildResultAtInterval} with the contour-shape-style picker; a cache
   * hit means only the cheap contour stage reruns. No panel side effects.
   */
  buildResultForExport(opts: {
    intervalM: number;
    shapeStyle: ContourShapeStyle;
    /** Per-purpose generalization tolerance (cells) for the 'generalized' style. */
    generalizeToleranceCells?: number;
  }): Promise<AnalyseContoursResult>;
  /**
   * The up-axis of the RAW scene frame the last analysed/exported scan was
   * gathered in — the gather's own `sourceUpAxis`, cached so the map-sheet
   * export can rotate an annotation's local position into the SAME canonical
   * frame the contours were built in (a Y-up mesh's contours are rotated; its
   * annotations must be too). Defaults to 'z' before any gather. Reading the
   * actual gather value, not the source format, is deliberate: a Z-up-authored
   * mesh is detected as Z-up here but the format table would call it Y-up.
   */
  getLastSourceUpAxis(): 'z' | 'y';
  /**
   * Ground metres per grid unit the last Web Mercator analysis used, or null
   * when the last run was not Web Mercator (or none ran). Exports and labs
   * convert horizontal distances with it so they agree with the analysis.
   */
  getLastGroundUnitToMetres(): number | null;
  /**
   * Abort any in-flight compute and drop every cached terrain core. Called
   * from the reset-to-empty path so a result for the now-closed scan can never
   * land on the panel and cached cores stay bounded. Guarded: the cache chunk
   * is only loaded after the first run, and before that there is nothing to
   * clear — so this never eagerly pulls the heavy analysis chunk.
   *
   * `keepResult`: for a class edit on a scan the held terrain result did not
   * read. That result is still current, so everything built on it stays: its
   * committed core, its contour layer and Contours in 3D controls, the Flow
   * Pulse run and Terrain Access route (see {@link endLabRuns}) and the
   * Observatory overlay. Only the contour layer of `editedScan` goes.
   */
  abortAndClearCache(opts?: { readonly keepResult?: boolean; readonly editedScan?: string }): void;
  /**
   * End the Flow Pulse run, the Terrain Access route, the checkpoint review
   * and the contour layers: their Results entries go and their 3D layers are
   * released, with the Observatory's result. The image layers and the flight
   * path are placed again in the frame that applies. For a change that leaves the held terrain result out of date for good, such as a
   * coordinate system change.
   */
  endLabRuns(): void;
  /** Mount the Dataset Story card on the panel from the host's story inputs; a no-op without them. */
  refreshDatasetStory(panel: AnalysePanel): void;
  /**
   * Called on each streamed node. Rebuilds the panel's Dataset Story when the
   * stream in view becomes fully loaded, so its next step matches the Export
   * review's. Other ticks do nothing.
   */
  onStreamingNodeReady(): void;
  /** The clip a whole-scan run would read through now, as a key ('' for none); results are stamped with it. */
  clipKey(): string;
  /** What the Terrain page says, and offers, about the clip now on; null when none is. */
  clipNote(): TerrainClipNote | null;
  /** End the contour layer of a scan that is no longer open, its controls, and the Observatory result of a layer that closed or moved. Call after a single scan is removed. */
  releaseClosedScanLayers(): void;
  /**
   * The layers' frames changed (a digest settled, failed or was confirmed, or
   * a CRS was chosen): a run refusal shown under the Run button is checked
   * again, and replaced or cleared when it no longer holds.
   */
  refreshRunRefusal(): void;
}

/**
 * Attempt the Withheld-aware recovery gather (L26) over `file`: re-decode it
 * at full resolution and rasterise the recovered sample into a `TerrainCore`,
 * exactly as {@link gatherWithheldAwareTerrainCore} does. Returns `null` on
 * any refusal, never throws: an unreadable File handle (revoked, or a
 * transient read failure) is refused the same way an oversized or
 * unparseable source already is, so the caller can fall back to the
 * display-derived core with "not recorded" unchanged.
 *
 * `signal` is the run's OWN AbortController, the same one a superseded run or
 * a closed scan already aborts. Passing it through is what lets the existing
 * analysis-cancellation discipline reach the re-decode. `computeCore` is the
 * run's terrain worker bridge, so the recovered core is computed off the main
 * thread like any other.
 */
async function recoverWithheldAwareCore(
  file: File,
  coreParams: TerrainCoreParams,
  computeCore: ComputeCoreAsyncFn,
  signal: AbortSignal,
): Promise<TerrainCore | null> {
  try {
    const { gatherWithheldAwareTerrainCore, WITHHELD_GATHER_MAX_SOURCE_BYTES } = await loadWithheldAwareTerrainGather();
    // The gather refuses `buffer.byteLength` over this ceiling; checking
    // `file.size` first refuses an oversized source before it is read at all.
    // The whole-file cap holds here too, whatever the gather ceiling is set to.
    if (signal.aborted || exceedsWholeFileCap(file.size) || file.size > WITHHELD_GATHER_MAX_SOURCE_BYTES) return null;
    // An abort during the read is caught by the gather, which refuses an
    // aborted signal before it decodes anything.
    const buffer = await file.arrayBuffer();
    const recovered = await gatherWithheldAwareTerrainCore(buffer, file.name, coreParams, { signal, computeCore });
    return recovered?.core ?? null;
  } catch {
    return null;
  }
}

/**
 * The vertical-unit label for the contour layer controls, or null when the
 * scan declares no unit: the horizontal factor stands in only when it is known.
 */
export function contourLayerVerticalUnitLabel(ctx: SpatialContext): string | null {
  const scale = verticalMetresPerUnit(ctx, 'horizontal-when-known') ?? null;
  return scale != null ? verticalUnitLabel(scale) : null;
}

/**
 * Build the terrain-analysis runner. Behaviour — including ordering, the A-1
 * stale-result guard, the fingerprint cache, and the worker offload — is
 * identical to the original `runTerrainAnalysis` in main.ts; only the run-state
 * and the lazy-collaborator references moved behind this factory.
 */
/** Why an interval pick or an export re-run of a drawn area is refused once its core is gone. */
export const AREA_CORE_GONE = 'The scan changed since this area was analysed. Run Analyse this area again.';

/** Said at the contour controls while the layer is held. */
export const CONTOUR_HELD_NOTE = 'Hidden in 3D while the terrain result is out of date or another scan is active. Your choice here applies when the result is current on its scan again.';

type TerrainGather = NonNullable<ReturnType<Viewer['gatherTerrainPositions']>>;

/** A drawn-area run in the shape the viewer's gather returns, so the rest of a run reads one thing. */
function gatheredFromArea(area: AreaTerrainRun): TerrainGather {
  return {
    positions: area.xyz,
    classification: area.coreParams.classification as Uint8Array | undefined,
    groundIsDerived: true, // as the gather states it for any stream
    ...(area.coreParams.classification ? { classOrigin: 'unknown' as const } : {}),
    residentOnly: false,
    sampled: false,
    totalPoints: area.basis.pointsUsed,
    sourceUpAxis: 'z',
    verticalAxisHint: 'z',
    withheldExcluded: true,
    withheldExcludedCount: area.basis.withheldExcluded,
    // Read from the file, so no loaded scan's class edits reach it.
    sourceEpochs: {},
  };
}

/** The analysed basis of a drawn-area run. */
function areaBasisOf(area: AreaTerrainRun, declaredPointCount: number | null): AnalysedBasis {
  return {
    analysedPointCount: area.basis.pointsUsed,
    declaredPointCount,
    coverage: 'sampled',
    loadStride: null,
    ...(area.basis.withheldExcluded > 0 ? { withheldExcludedCount: area.basis.withheldExcluded } : {}),
    area: area.basis,
  };
}

/** The status for a failed run. A failed code chunk is no fault of the scan, and running again will not help. */
export function terrainFailureStatus(err: unknown, online: boolean): string {
  if (classifyLoadError(err) !== 'stale-chunk') return `Analysis failed: ${err instanceof Error ? err.message : String(err)}`;
  return online ? `Terrain analysis did not run. ${chunkFailureText('A part of the app')}` : OFFLINE_CHUNK_MESSAGE;
}

export function createTerrainAnalysisRunner(
  deps: TerrainAnalysisRunnerDeps,
): TerrainAnalysisRunner {
  const {
    getViewer, getAnalysePanel, getActiveId, crsService, onResult, getScanFacts, buildStoryInputs,
    getRecoverySource, runCrsRefusal,
  } = deps;

  /**
   * Refresh the panel's Dataset Story from the current inputs. Called when a
   * scan is gathered for a run and again once the result lands, because the
   * analysis is itself one of the story's inputs. Guarded: a story is a summary,
   * and a failure to summarise must never cost the user their analysis.
   */
  function refreshDatasetStory(panel: AnalysePanel): void {
    if (!buildStoryInputs) return;
    try {
      panel.setDatasetStory(renderDatasetStoryCard(buildScanStory(buildStoryInputs())));
    } catch (err) {
      console.warn('OpenLiDARViewer: Dataset Story not rendered.', err);
    }
  }

  // Whether each stream was fully loaded at its last node-ready tick. Weak, so
  // a closed stream is not held.
  const storyStreamLoaded = new WeakMap<object, boolean>();
  function onStreamingNodeReady(): void {
    const stream = getViewer()?.streamingCloud;
    if (!stream) return;
    const loaded = streamFullyLoaded(stream);
    if (loaded === (storyStreamLoaded.get(stream) ?? false)) return;
    storyStreamLoaded.set(stream, loaded);
    const panel = getAnalysePanel();
    if (panel) refreshDatasetStory(panel);
  }

  // Monotonic token for terrain-analysis runs. `run` is async (lazy chunk
  // import + a paint yield), so rapid interval clicks can overlap and resolve
  // out of order, and a run can still be in flight when the scan is closed or
  // swapped. Each invocation captures the token + active dataset at start and
  // bails after every await if a newer run started, the dataset changed, or
  // the panel was closed — only the winning run touches the panel.
  const requests = new TerrainRequests();
  // The result now on the panel; the late contour layer of an earlier one is not drawn.
  let landed: AnalyseContoursResult | null = null;
  // Captured once the terrain-core-cache chunk has loaded (first run), so
  // dataset close / new-cloud load can drop cached cores WITHOUT eagerly
  // pulling the heavy analysis chunk. Null until the first analysis happens —
  // before that there is nothing cached to clear anyway.
  let clearTerrainCoreCacheFn: (() => void) | null = null;
  // The core the last WINNING run() committed to the panel, and the identity
  // it was committed for. An export/report build reuses it verbatim when the
  // identity still matches, rather than re-deriving a core through the
  // fingerprint cache, which, keyed on the DISPLAY-gather's params, can never
  // hit a recovered core (its params carry a different withheldExcluded/
  // classification/points). Without this, an export after a recovered run
  // would silently rebuild from the display sample and disagree with what the
  // user just saw. Cleared by abortAndClearCache, so a classification edit
  // (which calls it) can never leave a stale core behind here either. An edit
  // on a scan this core did not read keeps it, since the core is still true.
  let lastCommittedCore: { core: TerrainCore; datasetId: string | null; crsRevision: number; area: AreaTerrainRun | null; clipKey?: string; groundUnitToMetres: number | null; sourceStep?: SourceCoordinateStep } | null = null;
  // The clip a whole-scan gather reads through now; a result is stamped with the one it ran under.
  const clipKeyNow = (): string => terrainClipKey(getViewer()?.getClip?.());
  // The persistent tier is armed once per session; a platform without OPFS
  // arms a tier whose every lookup misses. A failed arm is forgotten, so the
  // next run tries again; until then the cores are computed, not read back.
  let persistenceArmed: Promise<void> | null = null;
  const armTerrainCorePersistence = (): Promise<void> =>
    (persistenceArmed ??= loadTerrainCoreStore()
      .then((m) => m.armTerrainCorePersistence())
      .catch((err: unknown) => {
        persistenceArmed = null;
        console.warn('OpenLiDARViewer: on-device terrain core cache not armed; the next run tries again.', err);
      }));
  // AbortController for the in-flight terrain-core compute (worker or
  // fallback). A newer run, an interval re-pick, or a dataset close aborts the
  // previous controller so a superseded worker job is cancelled and its reply
  // dropped. Null when no run is in flight.
  let terrainAbort: AbortController | null = null;

  // ── contours as a derived LAYER in the 3D scene ──────────────────────────
  // Owned here rather than in the composition root because this is where the
  // contour model is produced, and because both the store and the service are
  // three-free — the overlay class (and with it three/webgpu) arrives through a
  // lazy import, so nothing here widens the startup shell.
  let contourLayers: ContourLayerService | null = null;
  // The shared derived-layer store and the Layers-panel section that lists it.
  // Both are built once, lazily, alongside the first product's service, so every
  // derived layer (contours today; more as each is routed through the store) is
  // listed and toggled in one place rather than through a per-product control.
  let derivedStore: DerivedLayerStore | null = null;
  const derivedListeners = new Set<() => void>();
  const notifyDerived = (): void => { for (const fn of [...derivedListeners]) fn(); };
  let derivedList: DerivedLayersList | null = null;

  /** The contour derived-layer service, or null before the first analysis. */
  const getContourLayers = (): ContourLayerService | null => contourLayers;

  // The contour layer follows the terrain result it was drawn from, as the lab
  // overlays do: hidden while that result is not current on the active scan
  // (its clip changed, or another scan is active), shown again as it was once
  // the result is current. A class edit on the analysed scan does not hold the
  // layer: abortAndClearCache ends the lab runs and releases it. `heldContour`
  // is the scan whose layer is held; `heldContourOn` the user's choice, which
  // the controls show and a saved session keeps, and which applies once the
  // hold ends. One test for
  // the hold and the Results row: both read "not current on the active scan",
  // so the signal (held, current) moves whenever the hold should.
  let heldContour: string | null = null;
  let heldContourOn = false;
  // The scan whose contour layer is on its way to the scene, or null once
  // something that ends its layer came first.
  let landingContours: string | null = null;
  /** The scan whose contour layer the held result's state hides, or null. */
  function contourHoldScan(): string | null {
    const panel = getAnalysePanel();
    const scan = panel?.resultRef?.()?.scanId ?? null;
    if (!scan || !contourLayers?.layerFor(scan)) return null;
    return panel.runIsForOtherScan?.() || panel.runStaleReason?.() ? scan : null;
  }
  /** End the hold, giving the layer back the user's choice. */
  function releaseContourHold(): void {
    const was = heldContour;
    heldContour = null;
    if (was && heldContourOn) contourLayers?.setVisible(was, true);
  }
  /** Whether a scan is still open: a loaded scan, or the streamed one, which the loaded-scan registry leaves out. */
  function scanIsOpen(scanId: string): boolean {
    const viewer = getViewer();
    return !!viewer && (!!viewer.getCloud(scanId) || viewer.streamingCloud?.id === scanId);
  }
  /**
   * End the contour layer of a scan that was closed while another stays open:
   * its record, its hold, and the panel's Contours in 3D controls. Closing the
   * last scan ends it through abortAndClearCache. True when a layer went.
   */
  function releaseClosedContourLayer(): boolean {
    const scan = derivedStore?.list().find((l) => l.type === 'contours')?.sourceScanIds[0];
    if (!contourLayers || !scan || scanIsOpen(scan)) return false;
    if (heldContour === scan) heldContour = null;
    contourLayers.removeForScan(scan);
    getAnalysePanel()?.setContourLayerControls(null);
    return true;
  }
  function restateContourHold(): void {
    if (!contourLayers) return;
    const closed = releaseClosedContourLayer();
    const scan = contourHoldScan();
    if (scan === heldContour) {
      if (closed) notifyDerived();
      return;
    }
    releaseContourHold();
    if (scan) {
      heldContourOn = contourLayers.layerFor(scan)?.visible ?? false;
      heldContour = scan;
      if (heldContourOn) contourLayers.setVisible(scan, false);
    }
    // The controls' note follows the hold even when no record moved.
    notifyDerived();
  }
  onTerrainSurfacesChanged(restateContourHold);
  /** What the controls show for a layer: the user's choice while it is held. */
  const contourChoice = (layer: DerivedLayer): boolean =>
    layer.sourceScanIds[0] === heldContour ? heldContourOn : layer.visible;
  /** Why a held layer's switch does not draw it, or null when it is not held. */
  const contourHeldNote = (scanId: string | undefined): string | null =>
    scanId && scanId === heldContour ? CONTOUR_HELD_NOTE : null;
  /** Drop the contour layers and the panel's Contours in 3D controls. */
  function releaseContourLayers(): void {
    heldContour = null;
    landingContours = null;
    if (!contourLayers) return;
    contourLayers.clearAll();
    getAnalysePanel()?.setContourLayerControls(null);
  }

  /**
   * Draw (or regenerate) the contour layer for the scan that produced `result`.
   *
   * Every failure path is swallowed deliberately: a scene overlay is an ADDITION
   * to a successful analysis, so a lazy-chunk failure or a missing cloud must
   * leave the analysis, the panel and the export exactly as they are.
   */
  /**
   * The scan's vertical-unit label for the layer controls, or null when the file
   * declares none — the fail-honest rule the metric readouts already follow.
   */
  function layerVerticalUnitLabel(): string | null {
    return contourLayerVerticalUnitLabel(crsService.context());
  }

  /**
   * Route a Layers-list visibility change to the service that owns the layer's
   * geometry. The store holds display state, but each product's service is what
   * mirrors it onto the scene, so a generic control dispatches by type. Contours
   * are the only routed product today; another is added here as it joins the
   * store, and a layer with no service yet updates its record only.
   */
  function applyDerivedVisibility(layer: DerivedLayer, visible: boolean): void {
    if (layer.type === 'contours' && contourLayers) {
      const scanId = layer.sourceScanIds[0];
      // A held layer stays hidden; the choice applies once its result is current.
      if (scanId && scanId === heldContour) { heldContourOn = visible; notifyDerived(); return; }
      if (scanId) contourLayers.setVisible(scanId, visible);
      return;
    }
    derivedStore?.setVisible(layer.id, visible);
  }

  /** Opacity counterpart of {@link applyDerivedVisibility}. */
  function applyDerivedOpacity(layer: DerivedLayer, opacity: number): void {
    if (layer.type === 'contours' && contourLayers) {
      const scanId = layer.sourceScanIds[0];
      if (scanId) contourLayers.setOpacity(scanId, opacity);
      return;
    }
    derivedStore?.setOpacity(layer.id, opacity);
  }

  /**
   * List the contour layer in the Created layers checkboxes. The derived-layer
   * record stays the one source of visibility; a store change re-renders the
   * list and the Analyse checkbox together.
   */
  function registerContourOverlay(store: DerivedLayerStore): void {
    const current = (): DerivedLayer | undefined => store.list().find((l) => l.type === 'contours');
    overlayRegistry.register({
      id: 'contours',
      label: 'Contours',
      // A layer whose scan was closed is not offered, even before it is released.
      isAvailable: () => { const scan = current()?.sourceScanIds[0]; return !!scan && scanIsOpen(scan); },
      // While held, the user's choice: what the box shows and a saved session keeps.
      get: () => { const layer = current(); return layer ? contourChoice(layer) : false; },
      note: () => contourHeldNote(current()?.sourceScanIds[0]),
      set: (visible) => {
        const layer = current();
        if (layer) applyDerivedVisibility(layer, visible);
      },
    });
    derivedListeners.add(() => {
      const layer = current();
      if (layer) getAnalysePanel().syncContourVisible(contourChoice(layer));
      overlayRegistry.changed();
    });
  }

  async function showContourLayer(
    result: AnalyseContoursResult,
    scanId: string | null,
    upAxis: 'z' | 'y',
  ): Promise<void> {
    if (!scanId) return;
    landingContours = scanId;
    try {
      // No lines were drawn, so there is no layer to list or draw. An earlier
      // run's contours for this scan go too, or the list would show stale lines.
      if (result.model.features.length === 0) {
        // The layer belongs to the result the panel holds; this one drew none.
        heldContour = null;
        contourLayers?.clearAll();
        getAnalysePanel().setContourLayerControls(null);
        return;
      }
      const viewer = getViewer();
      // The scan the run analysed must still be the open one: a loaded scan by
      // its id, or the streamed scan, which is not in the loaded-scan registry.
      // The layer needs nothing else from it. The contour model comes from the
      // gather, which returns a stream's resident nodes render-local and
      // unmoved, as the scene draws them, so it is placed with no offset
      // exactly as a loaded scan's is.
      if (!viewer.getCloud(scanId) && viewer.streamingCloud?.id !== scanId) return;
      if (!contourLayers) {
        const [
          { createContourLayerService },
          { DerivedLayerStore },
          { ContourOverlay },
          { createDerivedLayersList },
        ] = await Promise.all([
          loadContourLayerService(),
          loadDerivedLayer(),
          loadContourOverlay(),
          loadDerivedLayersList(),
        ]);
        // ONE store, shared by every product's service and the Layers-panel
        // list, so a layer is listed the moment its service registers it.
        const store = new DerivedLayerStore();
        derivedStore = store;
        store.subscribe(notifyDerived);
        registerContourOverlay(store);
        contourLayers = createContourLayerService({
          host: viewer.derivedLayerHost(),
          store,
          makeOverlay: (host) => new ContourOverlay(host),
        });
        // The list reads the store; its controls route back to the owning
        // service, which updates the store AND the drawn geometry. A store
        // notification then re-renders the row, so the two cannot drift.
        derivedList = createDerivedLayersList({
          store,
          onSetVisible: (layer, visible) => applyDerivedVisibility(layer, visible),
          onSetOpacity: (layer, opacity) => applyDerivedOpacity(layer, opacity),
        });
        getAnalysePanel().setDerivedLayersList(derivedList.element);
      }
      // The digest identifies the RUN reproducibly: the record's fingerprint
      // covers the scientific content only — not build, not time — so two runs
      // over the same data agree even though their timestamps differ. The
      // timestamp below is therefore a display field of the receipt, not an
      // input to its identity. A receipt failure must not cost the user their
      // layer, so it degrades to no digest rather than throwing.
      let receipt: ScientificReceipt | null = null;
      try {
        const { buildDerivedLayerReceipt } = await loadDerivedLayerReceipt();
        receipt = buildDerivedLayerReceipt({ result, generatedAt: new Date() });
      } catch (err) {
        console.warn('OpenLiDARViewer: contour layer receipt not built.', err);
      }
      if (landed !== result || landingContours !== scanId) return;
      landingContours = null;
      // The record carries the user's choice into the new run, not the hold.
      releaseContourHold();
      contourLayers.show({
        scanId,
        model: result.model,
        // The gather's own up axis, not the format: a PLY or OBJ under a CRS is
        // gathered Z-up and unrotated, and a mesh with no CRS is detected.
        upAxis,
        // NO offset. The contour model is built from `gatherTerrainPositions`,
        // which returns one assembled sample with every layer placement already
        // folded in — the PROJECT frame, which the scene draws at its own
        // origin. Adding a cloud origin here would translate the contours by it
        // a second time and float them off their terrain. (The overlay still
        // accepts an origin, for a future product whose model is source-local.)
        renderOrigin: null,
        // Coverage honesty travels with the layer: a resident-only gather is a
        // partial view, and the record must say so rather than imply the whole scan.
        coverage: result.dtm.coverageMode === 'full' && !result.drawnArea ? 'full' : 'sampled',
        // The layer carries the receipt digest for the analysis that produced
        // it, so "what made this, and was it allowed to claim it" travels with
        // the layer rather than only with an export. Built through the same
        // provenance path the exported files use, so a layer and a file can
        // never disagree about the same run.
        provenanceDigest: receipt?.digest ?? null,
        evidenceExploratory: receipt?.evidenceGrade !== 'validated',
      });
      // Hand the panel a live view of the layer. Every handler returns what the
      // service ACTUALLY applied, so a control re-reads the record rather than
      // assuming its own click won — the drawn state and the UI cannot drift.
      const svc = contourLayers;
      const layer = svc.layerFor(scanId);
      const styleNum = (k: string, fallback: number): number => {
        const v = layer?.style[k];
        return typeof v === 'number' ? v : fallback;
      };
      const styleBool = (k: string, fallback: boolean): boolean => {
        const v = layer?.style[k];
        return typeof v === 'boolean' ? v : fallback;
      };
      // A result already not current when its lines land is held at once.
      restateContourHold();
      getAnalysePanel().setContourLayerControls({
        visible: layer ? contourChoice(layer) : true,
        opacity: layer?.opacity ?? CONTOUR_LAYER_DEFAULTS.opacity,
        indexEmphasis: styleBool('indexEmphasis', CONTOUR_LAYER_DEFAULTS.indexEmphasis),
        heightOffset: styleNum('heightOffset', CONTOUR_LAYER_DEFAULTS.heightOffset),
        // Same vertical-unit policy the panel's other readouts use: an
        // undeclared unit prints no label rather than implying metres.
        verticalUnitLabel: layerVerticalUnitLabel(),
        // Contours of a stream that has not all arrived cover its resident
        // nodes only: the layer says so in the terrain result's own sentence.
        ...(result.dtm.coverageMode === 'resident-only' ? { partialStream: true } : {}),
        onVisible: (next) => {
          if (scanId === heldContour) { heldContourOn = next; notifyDerived(); return next; }
          return svc.setVisible(scanId, next)?.visible ?? null;
        },
        onOpacity: (next) => svc.setOpacity(scanId, next)?.opacity ?? null,
        onIndexEmphasis: (next) => {
          const v = svc.setIndexEmphasis(scanId, next)?.style.indexEmphasis;
          return typeof v === 'boolean' ? v : null;
        },
        onHeightOffset: (next) => {
          const v = svc.setHeightOffset(scanId, next)?.style.heightOffset;
          return typeof v === 'number' ? v : null;
        },
        heldNote: () => contourHeldNote(scanId),
      });
    } catch (err) {
      console.warn('OpenLiDARViewer: contour layer not drawn.', err);
    }
  }

  // The last gather's raw-scene up-axis, cached so the map-sheet export can plot
  // annotation markers in the same canonical frame the contours were built in.
  // Updated by every run() and export build (a scan's frame is interval- and
  // style-independent, so the last gather always describes the current scan).
  let lastSourceUpAxis: 'z' | 'y' = 'z';
  let lastGroundUnitToMetres: number | null = null;

  // The active cloud's world-origin Y (the render-recentre offset), so a
  // geographic scan's grid-centre LATITUDE can be recovered from the local
  // bbox (local Y = latitude − origin). Static clouds carry `origin`;
  // streamed COPC/EPT scans keep it on the streaming source — the same two
  // seams the contour-export map context reads. Null when unknown (local Y
  // is then treated as absolute latitude). Passed as a THUNK so
  // deriveCoreParams only reads it for geographic frames, and read
  // identically by run() and the export builders so the core-cache
  // fingerprint never forks.
  // Takes the axis the gather ACTUALLY applied (its `sourceUpAxis` result) so
  // the origin and the points can never rotate differently — a second, separate
  // derivation of the frame is exactly how the two would drift apart.
  const worldOriginY = (sourceUpAxis: 'z' | 'y' | undefined) => (): number | null => {
    const viewer = getViewer();
    const id = getActiveId();
    const sourceOrigin =
      (id ? viewer.getCloud(id)?.sourceOrigin : null) ??
      viewer.streamingCloud?.renderOrigin ??
      null;
    if (!sourceOrigin) return null;
    // The gathered positions are in the PROJECT frame, with each layer's
    // placement already folded in. The matching origin is the project's, which
    // is the layer's source origin less its placement offset; adding the layer's
    // own origin to project-local coordinates would count the offset twice.
    const placement = id ? viewer.layerProjectOffset(id) : null;
    const origin = placement
      ? [sourceOrigin[0] - placement[0], sourceOrigin[1] - placement[1], sourceOrigin[2] - placement[2]]
      : sourceOrigin;
    // The gather rotates a Y-up buffer into the canonical Z-up frame, so the
    // origin has to make the same trip. Terrain reads this as the NORTHING that
    // drives the geographic cos φ scale; a Y-up source's northing is its −Z, and
    // leaving it as the source's Y would scale a correctly-rotated surface by a
    // latitude taken from an elevation.
    const canonical =
      sourceUpAxis === 'y'
        ? yUpOriginToCanonicalZUp([origin[0], origin[1], origin[2]])
        : origin;
    return Number.isFinite(canonical[1]) ? canonical[1] : null;
  };

  // The worker-backed compute both core paths hand the fingerprint cache.
  const viaWorker = (
    compute: (
      p: Float32Array, n: number, c: TerrainCoreParams,
      cls?: TerrainCoreParams['classification'], s?: AbortSignal,
    ) => Promise<TerrainCore>,
    signal: AbortSignal,
    apart?: (p: Float32Array, c: TerrainCoreParams, s?: AbortSignal) => Promise<TerrainCore>,
  ): ComputeCoreAsyncFn => (input, params, own) =>
    own && apart ? apart(input as Float32Array, params, own) : compute(input as Float32Array, (input as Float32Array).length / 3, params, params.classification, signal);

  // The interval-independent core params for a gather; run() and the export
  // builder derive them identically so the core-cache fingerprint never forks.
  const coreParamsOf = (gathered: NonNullable<ReturnType<Viewer['gatherTerrainPositions']>>) =>
    deriveCoreParams(
      gathered.positions,
      gathered.classification,
      crsService,
      // Under a clip the points the analysed ones stand for are the ones it kept.
      gatherSourceCount(gathered),
      gathered.residentOnly,
      worldOriginY(gathered.sourceUpAxis),
      gathered,
    );

  /**
   * The active scan's in-memory Float32 precision permit, or null when nothing
   * is loaded. Reads the SAME two seams as `worldOriginY` — a static cloud's
   * `sourceOrigin` + `bounds()`, else the streaming source's `renderOrigin` +
   * `dataBounds()` — because those are the origin and the residual set each
   * shape actually holds. `dataBounds` rather than `localBounds`: the latter is
   * the octree root cube, which would report a reach the data never occupies.
   */
  const framePrecision = (): PrecisionPermit | null => {
    const viewer = getViewer();
    const id = getActiveId();
    return scanPrecisionPermit({
      cloud: id ? viewer.getCloud(id) : null,
      streaming: viewer.streamingCloud,
      crs: crsService.current(),
      // The reach the ACCUMULATOR sees. The buffers every measurement reads are
      // project-local, so a layer mounted away from the project origin
      // quantises on a coarser grid than its own extent implies, and the permit
      // described the unplaced frame. Null for an unplaced layer, which is the
      // previous reading exactly.
      projectOffset: id ? viewer.layerProjectOffset(id) : null,
    });
  };

  /**
   * Resolve the interval-independent core for `coreParams`: the Withheld-
   * aware recovery first when the display gather could not say "excluded" or
   * read voxel centroids rather than the file's records, falling back to the cached or computed core over `positions`, the
   * display sample, on any refusal. `compute` is the run's terrain worker
   * bridge and builds either core. Shared by run() and buildResultForExport
   * so an export can never disagree with the analysis the user saw about
   * which points a DTM rests on.
   */
  async function resolveTerrainCore(
    coreParams: TerrainCoreParams,
    datasetId: string | null,
    signal: AbortSignal,
    compute: ComputeCoreAsyncFn,
    positions: Float32Array,
    clipped = false,
  ): Promise<{ core: TerrainCore; recovered: boolean }> {
    // The recovery re-reads the whole file, which a clip box would not limit.
    // A voxel-reduced cloud carries flags, so its gather can say "excluded",
    // but its classes are each centroid's first member's: the file's own
    // records still give the better ground.
    const voxelReduced = datasetId ? getViewer()?.getCloud(datasetId)?.pointReduction === 'voxel-centroids' : false;
    if ((coreParams.withheldExcluded === null || voxelReduced) && !clipped) {
      const recoveryFile = getRecoverySource?.(datasetId ?? '') ?? null;
      if (recoveryFile) {
        const recoveredCore = await recoverWithheldAwareCore(recoveryFile, coreParams, compute, signal);
        if (recoveredCore) return { core: recoveredCore, recovered: true };
      }
    }
    const { getOrComputeCoreAsync } = await loadTerrainCoreCache();
    return { core: await getOrComputeCoreAsync(positions, coreParams, compute, signal), recovered: false };
  }

  // Whether the last result to land came from a drawn area. Outlives its core:
  // a class edit, a CRS change, another layer or a closed scan takes the core
  // away, and nothing may then stand the display's points in for the area's.
  // Only a whole-scan run that lands clears it.
  let areaShown = false;

  /** True when a re-run of the shown area cannot be one; says so and marks the shown result out of date. */
  function refuseLostArea(expected: AreaTerrainRun | null): boolean {
    const now = committedArea();
    if (!areaShown || (now !== null && (expected === null || now.basis === expected.basis))) return false;
    const panel = getAnalysePanel();
    // The stale notice belongs to a result; a closed scan's panel holds none.
    if (panel.resultRef?.()) panel.setStaleNotice(AREA_CORE_GONE);
    else panel.setStatus(AREA_CORE_GONE);
    return true;
  }

  /** The drawn area behind the result on the panel, while its scan and frame are still the live ones. */
  function committedArea(): AreaTerrainRun | null {
    const c = lastCommittedCore;
    return c && c.datasetId === getActiveId() && c.crsRevision === crsService.crsRevision() ? c.area : null;
  }

  /** The core of a drawn-area run. Never the fingerprint cache, whose key only samples the points. */
  async function areaCore(area: AreaTerrainRun, compute: ComputeCoreAsyncFn): Promise<TerrainCore> {
    const { registerCoreInputs, recordDtmRebuild } = await loadTerrainCoreCache();
    const core = await compute(area.xyz, area.coreParams);
    const { coreParams, reread } = area;
    recordAreaRun(core.dtm, area.receipt, reread);
    if (reread) {
      recordDtmRebuild(core.dtm, {
        params: coreParams,
        prepare: async (signal) => {
          const { xyz } = await reread(signal);
          const apart = await loadComputeTerrainCoreAsync();
          return async (params, s) => (await apart.computeTerrainCoreApart(xyz, params, s)).dtm;
        },
      });
    }
    const incomplete = areaIncompleteText(area.basis);
    return registerCoreInputs(
      incomplete ? { ...core, coreWarnings: [incomplete, ...core.coreWarnings] } : core,
      area.xyz,
    );
  }

  /** Per axis, the coarsest step of 32-bit source coordinates among the scans a gather read; `pos` is its points. */
  function sourceFloat32Read(gathered: TerrainGather, pos: Float32Array, area: AreaTerrainRun | null): SourceFloat32Step | undefined {
    const viewer = getViewer();
    const ids = area ? [] : gathered.sourceEpochs ? Object.keys(gathered.sourceEpochs) : [getActiveId() ?? ''];
    const streamed = area !== null || !gathered.sourceEpochs || ids.length === 0 || analysisInputsOf(pos)?.streamed === true;
    return ids.reduce<SourceFloat32Step | undefined>(
      (a, id) => coarserFloat32Step(a, viewer.getCloud(id)?.metadata?.sourceFloat32),
      streamed ? viewer.streamingCloud?.sourceFloat32 : undefined,
    );
  }

  /**
   * The coarsest axis of that step in the run's units, or undefined when it is
   * within the budget the terrain products are held to. The loss is in the
   * file, so it caps the result and refuses nothing.
   */
  function coarseSourceStep(coarsest: SourceFloat32Step | undefined, gathered: TerrainGather, params: TerrainCoreParams): SourceCoordinateStep | undefined {
    if (!coarsest) return undefined;
    const step = sourceCoordinateStep(coarsest, {
      geographic: params.isGeographic === true,
      horizontalToMetres: params.horizontalScaleKnown ? params.horizontalUnitToMetres ?? null : null,
      verticalToMetres: params.verticalScaleKnown ? params.verticalUnitToMetres ?? null : null,
      upAxis: gathered.sourceUpAxis === 'y' ? 'y' : 'z',
    });
    return passesPrecisionBudget(step) ? step : undefined;
  }

  /** Tag a result with the drawn area and the coarse source step behind it, keeping its recorded inputs. */
  function tagRun(result: AnalyseContoursResult, area: AreaTerrainRun | null, sourceStep: SourceCoordinateStep | undefined): AnalyseContoursResult {
    if (!area && !sourceStep) return result;
    const tagged = {
      ...result,
      ...(area ? { drawnArea: true } : {}),
      ...(sourceStep ? { sourceStep, warnings: [sourceStepNote(sourceStep), ...(result.warnings ?? [])] } : {}),
    };
    recordAnalysisInputs(tagged, analysisInputsOf(result));
    return tagged;
  }

  function beginArea(ticket: number): TerrainRequest | null {
    const request = requests.begin(ticket);
    if (request && terrainAbort) {
      // The run it replaces leaves the busy state to its successor, which shows its own progress.
      terrainAbort.abort();
      terrainAbort = null;
      const panel = getAnalysePanel();
      panel?.setBusy(false);
      panel?.setStatus('Analysis stopped: an area analysis was started.');
    }
    return request;
  }

  async function runArea(area: AreaTerrainRun): Promise<boolean> {
    await run(undefined, area);
    return lastCommittedCore?.area?.basis === area.basis;
  }

  async function run(intervalM?: number, area?: AreaTerrainRun): Promise<void> {
    // An interval pick re-contours the result on the panel. When that came from
    // a drawn area, a new gather would replace it with the display's points.
    const repick = !area && intervalM !== undefined;
    if (repick && refuseLostArea(null)) return;
    const reArea = repick ? committedArea() : null;
    const reCore = reArea ? lastCommittedCore?.core ?? null : null;
    const areaRun = area ?? reArea;
    const viewer = getViewer();
    // The panel is lazy-mounted; every run() caller fires post-mount, so this
    // resolves to the live panel. Read once so the whole run (and its isStale
    // closure) uses one stable reference.
    const analysePanel = getAnalysePanel();
    // The reason the Terrain row and badge show (terrainBlockReason), checked
    // before the gather so the click states the same refusal, not the gather's
    // own decline for the same layers.
    shownRefusal = null;
    const blocked = runCrsRefusal?.() ?? null;
    if (blocked) { showRefusal(analysePanel, blocked); return; }
    const gathered = areaRun ? gatheredFromArea(areaRun) : viewer.gatherTerrainPositions();
    // What the run reads, taken now: a scan closed or hidden during the compute still names the export.
    const runReads = gathered?.sourceEpochs ? captureTerrainRunReads(Object.keys(gathered.sourceEpochs), viewer) : null;
    // Their counts and metadata too, so the analysed basis is stated as read, whatever closes before the result lands.
    const readLayers = new Map(Object.keys(gathered?.sourceEpochs ?? {}).map((id) => {
      const c = viewer.getCloud(id);
      return [id, c ? { pointCount: c.pointCount, declaredPointCount: c.declaredPointCount, metadata: c.metadata } : undefined] as const;
    }));
    if (!gathered) {
      // Nothing gathers because nothing is loaded, because no open scan is
      // both shown and unlocked, or because several visible layers would be
      // combined without a proven shared frame; the status names which, so
      // the way out is clear. A frame the gather could not settle (glTF under
      // a CRS, a Y-up mesh beside Z-up layers) says why first.
      analysePanel.setStatus(
        viewer.terrainGatherDecline ?? noShownScanReason(viewer) ?? runCrsRefusal?.() ?? (viewer.clouds().length > 1
          ? UNPROVEN_FRAME_REASON
          : 'Load a scan first, then run terrain analysis.'),
      );
      return;
    }
    const pos = gathered.positions;
    const float32Read = sourceFloat32Read(gathered, pos, areaRun);
    // The run takes its CRS, units and datum from the active scan: refuse it
    // when the scan it reads is another one in another CRS.
    const crsRefusal = runCrsRefusal?.() ?? null;
    if (crsRefusal) { showRefusal(analysePanel, crsRefusal); return; }
    // Remember the frame this scan was gathered in — the map-sheet export reads
    // it to place annotation markers (see getLastSourceUpAxis).
    if (gathered.sourceUpAxis) lastSourceUpAxis = gathered.sourceUpAxis;
    // A scan is open and gathers: the story can be read now, before any
    // analysis, and is refreshed once the result lands.
    refreshDatasetStory(analysePanel);
    // Claim a token + snapshot the dataset identity for this run. After every
    // await we re-check these: a newer run (token mismatch), a different/closed
    // scan (activeId changed), or a hidden panel means this result is stale and
    // must not touch the UI — the newer run (or the reset) owns it now.
    const request = area?.request ?? requests.begin();
    if (!request?.isCurrent()) return;
    const runDatasetId = getActiveId();
    // The FRAME the core is computed in. `deriveCoreParams` reads the spatial
    // context below and bakes its unit and datum facts into the run, so a CRS
    // change mid-run means the finished result describes a frame the app has
    // replaced. Without this term the result still landed, and the panel then
    // stamped it with the CURRENT revision — a result computed under one frame,
    // recorded as current under another, and passed by the freshness gate.
    const runCrsRevision = crsService.crsRevision();
    // The clip the points were gathered through. A drawn polygon is read from
    // the file and owes nothing to the clip; the clip box read from the file
    // carries the clip it was read for.
    const runClipKey = areaRun ? areaRun.clipKey : clipKeyNow();
    // A stopped request stays current until a newer one begins, so its own
    // signal is read too: a cache read can return after the stop.
    const isStale = (): boolean =>
      area?.signal.aborted === true
      || request.signal.aborted
      || !request.isCurrent()
      || getActiveId() !== runDatasetId
      || crsService.crsRevision() !== runCrsRevision
      || (runClipKey !== undefined && clipKeyNow() !== runClipKey)
      || !analysePanel.isVisible();
    /**
     * Bail on a stale run, releasing the busy state when nothing else owns it.
     *
     * `isStale` folds three situations together, and only ONE of them has a
     * successor: a newer token means another run is in flight and will clear
     * the flag itself. A hidden panel or a swapped scan leaves no successor at
     * all, so a bare `return` stranded `setBusy(true)` forever — the Run button
     * stayed disabled reading "Analysing…", and `setBusy` is the only writer of
     * `disabled` in the tree, so nothing downstream (not even a scan close)
     * could release it. Hiding the panel mid-run is one click, and the core
     * runs off-thread for seconds, so the window is wide.
     *
     * It does not restore the previous result: `update()` re-binds the result
     * to the CURRENT scan, which on the swapped-scan arm would relabel an old
     * result as belonging to a new dataset.
     */
    const bail = (): boolean => {
      if (!isStale() && (!reArea || committedArea()?.basis === reArea.basis)) return false;
      // A newer token means a successor run is in flight and owns every piece
      // of panel state, including the busy flag. Touch nothing.
      if (!request.isCurrent()) return true;
      analysePanel.setBusy(false);
      if (reArea) { refuseLostArea(reArea); return true; }
      if (area) return true; // the panel still shows the result it had; the area action says what happened
      // Still the same scan, so the panel is just hidden: say why it stopped.
      // When the scan itself went away the reset owns the panel copy, and
      // `update(null)` puts its own prompt back.
      if (getActiveId() === runDatasetId) analysePanel.setStatus('Analysis stopped.');
      return true;
    };
    // Abort any prior in-flight compute (a superseded run / interval re-pick) so
    // its worker job is cancelled and its reply dropped, then claim a fresh one.
    terrainAbort?.abort();
    const abort = new AbortController();
    terrainAbort = abort;
    area?.signal.addEventListener('abort', () => abort.abort(), { once: true });
    // A drawn-area run shows its own progress, and re-contouring one is quick: both leave the result up.
    if (!areaRun) analysePanel.setBusy(true);
    // Let the "Analysing…" state paint before the synchronous compute.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (bail()) return;
    try {
      // The terrain "core" (classification → ground → DTM → validation →
      // calibration → gate → quality → surface) depends only on the points +
      // interval-INDEPENDENT params, so it is cached by a fingerprint of the
      // cloud content + those params. The first run computes it; an interval
      // change (or a re-opened panel, or a re-run on the same scan) reuses it and
      // only the cheap contour stage reruns. The cache rides the same lazy chunk
      // as the analysis pipeline, so there is no extra dynamic import.
      const { contoursFromCore, clearTerrainCoreCache, lastTerrainCoreSource } =
        await loadTerrainCoreCache();
      await armTerrainCorePersistence();
      // The worker-backed async compute bridge: it runs the heavy core OFF the
      // main thread in a dedicated worker, with a SAFE main-thread fallback if the
      // worker can't load. Lazily imported alongside the cache chunk; importing it
      // never constructs a Worker (the client is itself dynamic-imported on use).
      const { computeTerrainCoreAsync, computeTerrainCoreApart, getLastTerrainComputePath } =
        await loadComputeTerrainCoreAsync();
      // Remember the clear fn so dataset close / new-cloud load can drop cached
      // cores without re-importing this heavy chunk.
      clearTerrainCoreCacheFn = clearTerrainCoreCache;
      if (bail()) return;
      // Interval-independent (cacheable) core params. The fingerprint cache keys
      // a core by the cloud content + exactly these, so re-picking an interval
      // hits the cache instead of recomputing the heavy half. Feeds the active
      // scan's resolved CRS + vertical datum into the analysis so the readiness
      // gate and export honesty reflect a georeferenced file.
      const coreParams = areaRun?.coreParams ?? coreParamsOf(gathered);
      const sourceStep = coarseSourceStep(float32Read, gathered, coreParams);
      const mercator = webMercatorBoundFor(coreParams);
      lastGroundUnitToMetres = mercator?.groundPerGrid ?? null;
      // Withheld-aware recovery (L26): the display gather above stamped
      // withheldExcluded === null when some contributing buffer carried no
      // flags channel, and a voxel-downsampled cloud holds centroids rather
      // than the file's records. resolveTerrainCore re-decodes that cloud's
      // original File and
      // rasterises over THAT instead, when the host can resolve one. Snapshot
      // (runDatasetId/runCrsRevision, captured above) → Await (the re-decode,
      // cancelled by the same abort.signal a superseded run already aborts) →
      // Revalidate (bail(), right below) → Commit (used below only if it wins
      // the race). Any refusal falls back to the display-derived core.
      const compute = viaWorker(computeTerrainCoreAsync, abort.signal, computeTerrainCoreApart);
      let resolved: { core: TerrainCore; recovered: boolean };
      if (reCore) resolved = { core: reCore, recovered: false };
      else if (area) resolved = { core: await areaCore(area, compute), recovered: false };
      else resolved = await resolveTerrainCore(coreParams, runDatasetId, abort.signal, compute, pos, gathered.clip !== undefined);
      const { core, recovered: withheldRecovered } = resolved;
      if (bail()) return;
      const coreSource: TerrainCoreSource | null = withheldRecovered || areaRun ? null : lastTerrainCoreSource();
      // Cheap interval-dependent stage: contours → stitch → style → labels.
      const result = tagRun(contoursFromCore(core, { intervalM, levelOriginZ: analysePanel.levelOriginZ?.() }), areaRun, sourceStep);
      // Final guard before touching the panel: a newer run, a swapped/closed
      // scan, or a hidden panel means this result lost the race — drop it and
      // leave the busy/skeleton state to whoever owns it now.
      if (bail()) return;
      analysePanel.setBusy(false);
      // The stamp comes FROM the computation. Manufacturing it in the panel from
      // whatever was live at land time is how a superseded frame got recorded as
      // current in the first place.
      landed = result;
      analysePanel.update(result, { targetId: runDatasetId, crsRevision: runCrsRevision, ...(runClipKey !== undefined ? { clipKey: runClipKey } : {}), ...(gathered.sourceEpochs ? { sourceEpochs: gathered.sourceEpochs } : {}) });
      recordTerrainRunReads(result, runReads);
      // Remembered so an export/report build for this SAME dataset+CRS reuses
      // this exact core (recovered or not) instead of re-deriving one through
      // the fingerprint cache, which is keyed on the display gather's params
      // and can never hit a recovered core's different ones.
      // A drawn area keeps its settings but not its points: the core is all an interval pick needs.
      lastCommittedCore = { core, datasetId: runDatasetId, crsRevision: runCrsRevision, area: areaRun ? { ...areaRun, xyz: new Float32Array(0) } : null, ...(runClipKey !== undefined ? { clipKey: runClipKey } : {}), groundUnitToMetres: mercator?.groundPerGrid ?? null, ...(sourceStep ? { sourceStep } : {}) };
      areaShown = areaRun !== null;
      refreshDatasetStory(analysePanel);
      // A rotated glTF, or a mesh whose up axis was read from the point layout,
      // is stated beside whatever else the status line says about this run.
      const upAxisNote = gatherUpAxisNote(gathered.upAxisBasis, gathered.sourceUpAxis);
      const scaleNote = webMercatorNote(mercator);
      // A run limited by the clip box says so beside whatever else it says.
      const clipNote = gathered.clip ? `Terrain analysis ${clipBasisText(gathered.clip)}.` : null;
      const status = (text: string | null): void => {
        const line = [text, upAxisNote, scaleNote, clipNote].filter((t): t is string => t !== null).join(' ');
        if (line !== '') analysePanel.setStatus(line);
      };
      if (areaRun) {
        status(`${areaBasisLine(areaRun.basis)}.`);
      } else if (withheldRecovered) {
        // The recovered core went through the worker bridge too. Its
        // main-thread fallback only runs under the sync-fallback ceiling, and a
        // recovered sample is normally far above it, so a failed worker makes
        // the recovery refuse and the display core take over instead.
        status(WITHHELD_RECOVERY_STATUS);
      } else if (coreSource === 'restored') {
        status(
          'Terrain core restored from the on-device cache. The analysed points, the classification, the parameters and the method versions all matched.',
        );
      } else if (getLastTerrainComputePath() === 'fallback') {
        // The worker died and the core was small enough to rescue inline. The
        // result is real, but the page blocked while it ran, so say so rather
        // than let a successful-looking analysis hide a broken worker.
        status(
          'Computed on the main thread because the analysis worker was unavailable; the page may have paused. Reload to restore the worker.',
        );
      } else {
        status(null);
      }
      // Contour Studio launcher: hand the panel the CRS frame facts (projected
      // vs geographic, vertical unit known) that live here on the CRS service.
      // The panel lazily loads the launcher (adapter + render), computes the
      // launch state from this result, and gates the contour export controls
      // behind it — keeping Contour Studio out of the eager shell (§26.1).
      const ctx = crsService.context();
      // The vertical UNIT is known when the CRS actually declared a linear/
      // vertical unit scale — NOT when the vertical DATUM is known (datum ≠
      // unit: foot data can have a known datum). Carry the REAL scale + label so
      // Contour Studio labels a foot interval "ft", never "m". Unknown unit →
      // the launcher caps to exploratory and claims no metric-supported interval.
      // Claim policy, not geometry policy: under 'horizontal' an unresolved
      // frame returned the placeholder 1 and the launcher labelled a scan with
      // no CRS as having a known vertical unit.
      const vScale = verticalMetresPerUnit(ctx, 'horizontal-when-known') ?? null;
      const vUnitKnown = vScale != null;
      // The scan's facts, as Process Studio states them. Coverage comes from
      // here and not from the grid: `result.dtm.coverageMode` is a grid-extent
      // flag that reads 'full' for a strided static read, which is exactly the
      // read the launcher, the claim line and the permit must call 'sampled'.
      // Whether this run's ground is the producer's class 2 as delivered, from
      // what the core executed and what the gather vouches for. The DTM
      // verdict, the launcher and the review row all read this one fact, so
      // SMRF ground beside producer class 2 is never called classified ground.
      const producerGround = runGroundIsProducer(result.execution?.ground.source, result.generationParams?.despike, gathered.groundIsDerived);
      const runGroundSource = result.execution?.ground.source === 'none' ? undefined : result.execution?.ground.source;
      // Kept per live facts object, so the export check re-plans only when they change.
      let liveFacts: ScanFacts | null = null;
      let runFacts: ScanFacts | null = null;
      const scanFacts = (): ScanFacts | null => {
        const f = getScanFacts?.() ?? null;
        if (!f) return null;
        if (f !== liveFacts) {
          liveFacts = f;
          // A drawn area was read from the file: nothing in it is still streaming,
          // and it is part of the scan however much of the scan is resident.
          const ground = { groundClassified: producerGround, ...(runGroundSource ? { groundSource: runGroundSource } : {}), ...(sourceStep ? { sourceStepNote: sourceStepNote(sourceStep) } : {}) };
          runFacts = areaRun ? { ...f, ...ground, kind: 'static', coverage: 'sampled', drawnArea: true, ...(areaRun.basis.imported ? { importedArea: true } : {}) } : { ...f, ...ground };
        }
        return runFacts;
      };
      const facts = scanFacts();
      const svc = facts ? ProcessService.fromFacts([facts]) : null;
      const verdict = (product: 'contours' | 'dtm') => {
        const c = svc?.capability(product);
        return c ? { readiness: c.readiness, reasonCode: c.reasonCode, reason: c.reason } : undefined;
      };
      analysePanel.setContourFrame({
        // Streaming and still refining: the facts say so directly. Without
        // facts the grid's own resident-only flag is the fallback it always was.
        streaming: facts ? facts.kind === 'streaming' && facts.coverage !== 'full' : result.dtm.coverageMode === 'resident-only',
        coverage: areaRun ? 'sampled' : facts?.coverage,
        capabilities: svc ? { contours: verdict('contours'), dtm: verdict('dtm') } : undefined,
        // Points the analysis actually read, against the total the FILE
        // declares — not the count the viewer holds, which on a display sample
        // is the same number on both sides and states nothing.
        // The up axis the gather settled, and on what, rides on the basis so every export states it.
        analysedBasis: ((b) => (b ? withUpAxis(b, gathered.sourceUpAxis, gathered.upAxisBasis) : b))(areaRun ? areaBasisOf(areaRun, viewer.streamingCloud?.sourcePointCount ?? null) : facts
          ? ((c, ids, streamed) => {
            const streamCut = truncationOf({ metadata: { truncation: viewer.streamingCloud?.truncation ?? undefined } });
            const streamTotal = streamCut ? fileTotalOf({ declaredPointCount: streamCut.declared, metadata: { truncation: streamCut } }) : undefined;
            // Every scan the run read, so a multi-scan run is set against their combined total,
            // and a run that read one scan other than the active one against that scan's.
            const scans = readScansOf(ids.map((id) => readLayers.get(id) ?? viewer.getCloud(id)),
              streamed ? { declaredPointCount: streamTotal === undefined ? viewer.streamingCloud?.sourcePointCount ?? null : streamTotal } : null,
              !gathered.sourceEpochs || (c ? ids.includes(getActiveId() ?? '') : streamed));
            // The source interpretation of the scan read: the active scan's, else the one other
            // scan's, else none for several scans or a stream.
            const level = !scans || scans.activeRead ? (c ? c.metadata?.interpretationLevel ?? null : undefined)
              : ids.length === 1 && !streamed ? (readLayers.get(ids[0]) ?? viewer.getCloud(ids[0]))?.metadata?.interpretationLevel ?? null : null;
            // A truncated active scan read alone: its points read, so a run on all of them is told from one on a sample.
            const cut = c ? truncationOf(c) : streamCut;
            // A truncated stream read alone with every point on screen states the truncated file, as a loaded one does.
            const basisFacts = !c && !scans && cut && gathered.totalPoints >= cut.read ? { ...facts, coverage: 'partial' as const } : facts;
            return analysedBasisOf(basisFacts, pos.length / 3, c ? fileTotalOf(c) : streamTotal, level, gathered.totalPoints, gathered.withheldExcludedCount, gathered.clip, scans, cut?.read);
          })(viewer.getCloud(getActiveId() ?? ''), Object.keys(gathered.sourceEpochs ?? {}), !!analysisInputsOf(pos)?.streamed)
          : undefined),
        // The token is minted on the facts this frame was built from and
        // verified at export against the facts the scan has then, so an edit
        // between the two caps the export to exploratory.
        authorizeFor: svc ? authorizerFor(facts, svc, scanFacts) : undefined,
        crsProjected: ctx.kind === 'projected',
        crsKind: ctx.kind,
        verticalUnitsKnown: vUnitKnown,
        verticalUnitToMetres: vUnitKnown ? vScale : null,
        verticalUnitLabel: vUnitKnown ? verticalUnitLabel(vScale) : null,
        groundIsDerived: !producerGround,
        ...(gathered.classOrigin ? { classOrigin: gathered.classOrigin } : {}),
        // Loaded points the run gathered from, every contributing scan together.
        ...(areaRun ? {} : { gatheredPointCount: gathered.totalPoints }),
        ...(gathered.nonProducerGround ? { nonProducerGround: true } : {}),
        ...(gathered.groundFromProducer !== undefined ? { groundFromProducer: gathered.groundFromProducer } : {}),
        // What the Float32 position buffer can still resolve at this extent.
        // Read from the same seams `worldOriginY` uses, so the precision term
        // and the latitude recovery can never disagree about which frame the
        // scan is in. A refused permit blocks every registered deliverable.
        precision: framePrecision(),
      });
      // The frame carries the analysed basis, which grades a sampled scan's
      // deliverables as Preview, so the story is built again on it.
      refreshDatasetStory(analysePanel);
      // Hand the fresh result to the host AFTER the panel adopts it, so any
      // post-analysis wiring (e.g. the Viewer's coverage colour grid) sees the
      // same winning result the panel shows.
      onResult?.(result);
      // Draw the contours as a derived LAYER in the 3D scene. Fire-and-forget:
      // the overlay chunk loads lazily, and a scene overlay must never delay or
      // fail the analysis that produced it — a throw here would turn a
      // successful analysis into a reported failure.
      void showContourLayer(result, runDatasetId, gathered.sourceUpAxis ?? 'z');
    } catch (err) {
      // A stale run must not clobber the winning run's busy flag or status.
      if (bail()) return;
      // An aborted run was superseded on purpose (newer run / interval re-pick /
      // dataset close) — the winning run owns the panel state, so stay quiet.
      if (abort.signal.aborted) return;
      console.error('OpenLiDARViewer: terrain analysis failed.', err);
      analysePanel.setBusy(false);
      const msg = err instanceof Error ? err.message : String(err);
      // A refusal for the frame or scale is a decision, not a fault: it says the run did not happen.
      analysePanel.setStatus(err instanceof TerrainRefusalError ? `Terrain analysis did not run. ${msg}` : terrainFailureStatus(err, typeof navigator === 'undefined' || navigator.onLine !== false));
    } finally {
      // Release the controller reference if it is still ours (a newer run swaps
      // in its own). Leaves an aborted controller in place for the winner.
      if (terrainAbort === abort) terrainAbort = null;
    }
  }

  async function buildResultForExport(opts: {
    intervalM: number;
    shapeStyle?: ContourShapeStyle;
    generalizeToleranceCells?: number;
    generalizeMode?: ContourGeneralizeMode;
  }): Promise<AnalyseContoursResult> {
    const viewer = getViewer();
    if (refuseLostArea(null)) throw new TerrainRefusalError(AREA_CORE_GONE);
    const areaRun = committedArea();
    const reCore = areaRun ? lastCommittedCore?.core ?? null : null;
    const activeId = getActiveId();
    const crsRev = crsService.crsRevision();
    // The core the last winning run() committed for this EXACT dataset, CRS and
    // clip. It needs no gather, so an export still builds after the analysed
    // scan is hidden or locked (the gather reads only visible, unlocked layers).
    const heldCore = lastCommittedCore
      && lastCommittedCore.datasetId === activeId
      && lastCommittedCore.crsRevision === crsRev
      && (lastCommittedCore.clipKey === undefined || lastCommittedCore.clipKey === clipKeyNow())
      ? lastCommittedCore.core
      : null;
    const gathered = areaRun ? gatheredFromArea(areaRun) : (reCore ?? heldCore) ? null : viewer.gatherTerrainPositions();
    if (!gathered && !(reCore ?? heldCore)) throw new Error(viewer.terrainGatherDecline ?? 'No scan loaded to build contours from.');
    const heldStep = lastCommittedCore?.sourceStep;
    const pos = gathered?.positions;
    const float32Read = gathered && pos ? sourceFloat32Read(gathered, pos, areaRun) : undefined;
    // Same frame capture as run() — an export from an interval re-pick keeps the
    // annotation markers aligned with the contours it just built.
    if (gathered?.sourceUpAxis) lastSourceUpAxis = gathered.sourceUpAxis;
    // Same cached-core path the run() loop uses. Because deriveCoreParams
    // reproduces the run's fingerprint exactly, an already-analysed scan HITS
    // the LRU cache here and no worker job is started — only the cheap
    // interval-dependent contour stage reruns (now also re-picking the contour
    // shape style). We deliberately do NOT touch the panel or the run token:
    // this is a side-effect-free build for an export only.
    const { contoursFromCore } = await loadTerrainCoreCache();
    const { computeTerrainCoreAsync, computeTerrainCoreApart } = await loadComputeTerrainCoreAsync();
    // Reuse the core the last winning run() committed for this EXACT dataset
    // and CRS, whole: the fingerprint cache below is keyed on the display
    // gather's params and can never hit a recovered core's different ones
    // (different withheldExcluded/classification/points), so without this an
    // export built right after a recovered run would silently disagree with
    // the analysis the user just saw. A classification edit on a scan the core
    // read invalidates lastCommittedCore (abortAndClearCache), so it can never
    // go stale here.
    const noAbort = new AbortController().signal;
    if (areaRun && refuseLostArea(areaRun)) throw new TerrainRefusalError(AREA_CORE_GONE);
    const params = reCore ?? heldCore ? null : areaRun?.coreParams ?? coreParamsOf(gathered!);
    const sourceStep = params ? coarseSourceStep(float32Read, gathered!, params) : heldStep;
    const core = reCore ?? heldCore ?? (await resolveTerrainCore(
        params!,
        activeId,
        // No abort here: a cache miss (scan analysed under a different fingerprint)
        // computes once; the export awaits it. There is no superseding run to cancel.
        noAbort,
        viaWorker(computeTerrainCoreAsync, noAbort, computeTerrainCoreApart),
        pos!,
        gathered!.clip !== undefined,
      )).core;
    return tagRun(contoursFromCore(core, {
      intervalM: opts.intervalM,
      levelOriginZ: getAnalysePanel().levelOriginZ?.(),
      shapeStyle: opts.shapeStyle,
      generalizeToleranceCells: opts.generalizeToleranceCells,
      generalizeMode: opts.generalizeMode,
    }), areaRun, sourceStep);
  }

  // Back-compat shim: the interval-only builder is the export builder with the
  // default shape style (the on-screen contour shape).
  async function buildResultAtInterval(intervalM: number): Promise<AnalyseContoursResult> {
    return buildResultForExport({ intervalM });
  }

  function endLabRuns(): void {
    // No-ops when a lab's chunk was never loaded this session.
    invalidateFlowOverlay();
    invalidateTerrainAccessOverlay();
    invalidateCheckpointReview();
    // The contours were drawn from the same result, so they end with the runs.
    releaseContourLayers();
    // The Observatory's overlay and runner: a no-op before its chunk ever loads.
    invalidateObservatoryOverlay();
    // Drawn against the active scan's frame, so both are placed again or hidden with the reason.
    replaceImageLayer();
    replaceFlightPath();
  }

  function abortAndClearCache(opts?: { readonly keepResult?: boolean; readonly editedScan?: string }): void {
    requests.clear();
    // Abort any in-flight terrain compute (worker job + its reply) so a result
    // for the now-closed scan can never land on the panel.
    terrainAbort?.abort();
    terrainAbort = null;
    // Drop every cached terrain core so a stale core can't be served for a
    // different scan and memory stays bounded. Guarded: the cache chunk is only
    // loaded after the first run, and before that there is nothing to clear —
    // so this never eagerly pulls the heavy analysis chunk.
    clearTerrainCoreCacheFn?.();
    // A class edit on a scan the held result did not read leaves that result
    // current, so everything built on it stays: its committed core (it was
    // built only from scans the edit did not touch, and its dataset, CRS and
    // clip checks still apply), its ground scale, the Flow Pulse run and
    // Terrain Access route, the Observatory overlay, and its contour layer
    // with the panel's Contours in 3D controls. Only the edited scan's own
    // contour layer goes, since it was drawn from the classes before the edit.
    if (opts?.keepResult) {
      // An aborted run may have set the scale for its own gather.
      lastGroundUnitToMetres = lastCommittedCore?.groundUnitToMetres ?? null;
      if (opts.editedScan) {
        contourLayers?.removeForScan(opts.editedScan);
        if (heldContour === opts.editedScan) heldContour = null;
        if (landingContours === opts.editedScan) landingContours = null;
      }
      return;
    }
    lastGroundUnitToMetres = null;
    // A classification edit calls this without changing dataset id or CRS
    // revision, the two fields buildResultForExport checks, so the
    // remembered core must be dropped explicitly, or an export after the
    // edit would reuse a core built from the pre-edit classes.
    lastCommittedCore = null;
    // The other callers (every scan closing, a CRS change that left derived
    // classes stale, a class edit on a scan the held result read) end the
    // lab runs built on that result.
    endLabRuns();
    // Same set of events end the relevance of any on-screen contour layer:
    // its scan closed, its CRS changed, or the classification of a scan the
    // held result read was edited. `contourLayers` lives in this closure (it
    // is only built lazily, on the first Analyse run), so the cleanup is a
    // direct call rather than a cross-module registry — a no-op before the
    // first contour layer is ever drawn.
    //
    // The panel's own "Contours in 3D" toggle row (visible/opacity/index
    // emphasis) is separate DOM from the generic derived-layers list and is
    // not reached by clearAll() — it referenced a layer that no longer
    // exists, so it is cleared too. That row exists only once a contour
    // layer was built, and the Analyse panel mounts lazily, so a scan closed
    // before any contour was drawn has neither to clear.
    releaseContourLayers();
  }

  function getLastSourceUpAxis(): 'z' | 'y' {
    return lastSourceUpAxis;
  }

  /** The run refusal now under the Run button, or null once anything else replaced it. */
  let shownRefusal: string | null = null;
  function showRefusal(panel: { setStatus(text: string): void }, text: string): void {
    shownRefusal = text;
    panel.setStatus(text);
  }
  function refreshRunRefusal(): void {
    if (shownRefusal === null) return;
    const panel = getAnalysePanel();
    const now = runCrsRefusal?.() ?? null;
    if (now === shownRefusal) return;
    shownRefusal = now;
    panel?.setStatus(now ?? '');
  }

  function getLastGroundUnitToMetres(): number | null {
    return lastGroundUnitToMetres;
  }

  return {
    run: (intervalM) => run(intervalM),
    ticket: () => requests.ticket(),
    beginArea,
    runArea,
    buildResultAtInterval,
    buildResultForExport,
    abortAndClearCache,
    endLabRuns,
    refreshDatasetStory,
    onStreamingNodeReady,
    getLastSourceUpAxis,
    getLastGroundUnitToMetres,
    getContourLayers,
    subscribeDerivedLayers: (fn) => { derivedListeners.add(fn); return () => { derivedListeners.delete(fn); }; },
    clipKey: clipKeyNow,
    clipNote: () => terrainClipNote(getViewer()),
    releaseClosedScanLayers: () => {
      if (landingContours !== null && !scanIsOpen(landingContours)) landingContours = null;
      restateContourHold();
      invalidateObservatoryOverlay(true);
    },
    refreshRunRefusal,
  };
}
