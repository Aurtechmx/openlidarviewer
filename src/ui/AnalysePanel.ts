/**
 * AnalysePanel.ts
 *
 * The Analyse panel surfaces terrain readiness and contour/DEM export for
 * a loaded scan. It exposes the validated data pipeline conservatively and
 * fitness-for-use — never survey-grade.
 *
 * A plain-DOM panel mirroring MeasurePanel/AnnotationPanel: a `readonly
 * element`, a callbacks object, `update()`, and `setVisible()`. It reads
 * top-down:
 *
 *   1. Terrain Assessment hero — surface-quality status · score, the headline
 *      reason, export readiness, then a "Recommended workflow" checklist (each
 *      supported workflow graded ✓ / ⚠ / ✕ from the two axes — the upgrade over
 *      the old Best for / Caution / Not for prose), a collapsed "Why? — what's
 *      holding this back" details when the surface is not fully-good, and the
 *      supporting metrics behind the verdict.
 *   2. Details expander (collapsed) — the honesty status chips
 *      (Coverage / DTM / CRS / Datum / Export), DTM & contour readiness,
 *      recommended grid + interval, and coverage & confidence metrics
 *      (mean confidence, vertical RMSE, NVA / VVA, USGS 3DEP Quality
 *      Level). Jargon abbreviations carry plain-language hover tooltips.
 *   3. Surface models — hypsometric / hillshade previews.
 *   4. Contour & DEM exports — gated by the DTM quality gate.
 *   5. A NOT_SURVEY_GRADE footer.
 *
 * Mounted in `main.ts` next to the Measurements and Annotations panels.
 */

import { RELOAD_ADVICE, chunkFailureText, classifyLoadError, reportChunkFailure } from '../app/staleChunkReload';
import { chunkFailureNote } from './chunkFailureNote';
import { blockedCiClause } from '../terrain/validate/holdoutCiText';
import type { LocalToLonLatSourceZ } from '../export/lonLatMapper';
import { terrainExportDigests, terrainSourceDigestReady, withSourcesOf, type TerrainExportDigests } from '../export/terrainExportDigests';
import type { SourceInterpretationRecord } from '../science/sourceInterpretation';
import { labInputCoverageOf, labSourceInterpretation } from '../process/flowTerrainCaveat';
import type { BusyScanController } from './busyScan';
import { RUN_CARD_CLASS, showRunCard, terrainRunTrack, showBusyScan, clearBusyScan, createBusyScan, createBusyScanController } from './runCard';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import { aboveGroundSurfaceFromAnalysis, type AboveGroundSurface } from '../simulation/terrainAccess/aboveGroundSurface';
import { createInspectionLauncher, type InspectionLauncher } from './terrainInspectionLauncher';
import { inspectionInputProblem } from '../terrain/inspection/eligibility';
import type { SensitivityMemberGrid, runDemSensitivity as RunDemSensitivity } from '../terrain/export/demSensitivity';
import { SurfaceTiles } from './analyseSurfaceTiles';
// TYPE-ONLY: `SceneOverlayHost` names only `THREE.Object3D`-shaped methods, so
// importing it as a type never pulls three.js into this panel's own chunk —
// the same discipline `contourLayerService.ts` uses for `ContourOverlay`.
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
import type { FlowScanPickTarget } from '../app/fieldSimulation/flowScanPick';

export type { ContourLayerControls } from './contourLayerCard';
import type { ContourLayerCard, ContourLayerControls } from './contourLayerCard';
import {
  ANALYSE_LABELS,
  GRADE_MEANING,
  METRIC_TOOLTIPS,
  blockedRmseHint,
  NOT_SURVEY_GRADE,
  describeIntervalOption,
  formatHonestValue,
  intervalOptionUnit,
  NO_CONTOUR_LINES,
} from '../terrain/contour/contourCopy';
import { triggerDownload } from '../io/download';
// Colourblind-safe twin of the coverage tile: same confidence buckets on the
// Cividis palette, so a colour-vision-deficient viewer isn't left with the
// green/yellow/red ramp. Selected when the colourblind-safe palette is active.
import { contourShareCaption } from '../terrain/contour/evidenceGrade';
import {
  computeTerrainReadiness,
  readinessCardParts,
  type ReadinessIndicator,
} from '../terrain/contour/terrainReadiness';
// Contour serialisers + the unified provenance builder are LAZY (v0.5.4):
// only export/report actions (already async) reach them, so they ride their
// own chunk via lazyChunks instead of the eager index. Type-only imports
// below are erased at compile time and pull nothing in.
import type { ContourFormat } from '../terrain/contour/contourDownload';
import type { DxfLinearUnit } from '../terrain/contour/dxfContours';
import {
  CONTOUR_SHAPE_STYLES,
  defaultContourShapeStyle,
  GENERALIZE_EPS_CELLS,
  SIMPLIFIED_LESS_WARNING,
  type ContourShapeStyle,
} from '../terrain/contour/contourShapeStyle';
import type { ContourGeneralizeMode } from '../terrain/contour/terrainAwareTolerance';
import {
  loadMapSheetLanguage, loadMapSheetBuild,
  loadSvgSheet, loadSheetInputs,
  loadSvgRaster,
  loadDemPackage,
  loadTerrainReportPdf,
  loadContourDownload,
  loadExportProvenance,
  loadContourDeliverableBuild,
  loadContourStudioMount,
  loadContourLayerCard,
  loadContourExportAdapter,
  loadRangeWorkbenchMount,
  loadFeatureCandidatesMount,
} from '../lazyChunks';
import {
  organizedRangeFor,
  subscribeOrganizedRange,
  type OrganizedLayerEntry,
} from '../model/organizedRangeLink';
import type { MountedRangeWorkbench } from './rangeWorkbenchMount';
import type { MountedFeatureCandidates } from './featureCandidatesMount';
import type { PointCloud } from '../model/PointCloud';
import type { MapSheetChoices, MapSheetEnv, MapSheetMade } from './mapSheetBuild';
import { openSheetPreviewDialog, pendingLine, sameBytes, type SheetBuild } from './sheetPreview';
import type { SheetMeasurement } from '../export/sheetKit/sheetMeasurement';
import type { RecordUnit } from '../convert/epsgUnitConflict';
/** ExportPanel's TerrainLaneKind, restated to keep the edge out; a type test keeps them equal. */
export type TerrainLaneKind = 'dem' | 'contours' | 'contours-png';
import type { SheetSize, SheetOrientationChoice, MapSheetPurpose } from '../render/measure/mapSheetPdf';
import type { Annotation } from '../render/annotate/types';
import type { SheetBackground } from '../export/sheetKit/tokens';
import {
  SHEET_OPTIONS,
  STYLE_OPTIONS,
  setSheetStyle,
  measurementsOptionState,
  optionCheck,
  sheetStyle,
  type SheetStyleChoice,
  ORIENTATION_OPTIONS, BACKGROUND_HINT, mapSheetBackground,
  defaultMapTitle,
  mapNotes,
  mapPreparedBy,
  defaultMapFilename,
  annotationsOptionState,
  keepMapSheetPaper,
  mapSheetPaper,
  preparedByMemory,
} from './mapSheetFields';
import { setStreamingScopeBannerShown, TERRAIN_METRIC_VERSION } from '../terrain/datasetIntelligence';
import { GROUND_FROM_SMRF_NOTE, PARTIAL_STREAM_REASON, scanScopeOf, scopeForSampledBasis, sourceStepNote, terrainAssessment, type SupportingMetric } from '../terrain/contour/terrainAssessment';
import { recommendedWorkflows } from '../terrain/contour/recommendedWorkflow';
import { terrainProducts } from '../terrain/contour/terrainProducts';
import type { FitnessTier, StoryProduct } from '../intelligence/scanStory';
import { collapsibleSection } from './collapsibleSection';
import { explainLimitations } from '../terrain/contour/whyNotReasons';
import {
  renderTerrainProducts,
  renderWorkflowCard,
  renderWhyDetails,
  renderWhyLists,
} from './workflowCardRender';
import type {
  LaunchFrameContext,
  ContourStudioExportProduct,
  ContourExportIntent,
} from './contourStudioMount';
import type {
  ContourExportFrameFacts,
  ContourExportPermit,
} from '../export/contourExportPermit';
import { permitStamp } from '../export/permitStamp';
import { analysedEveryPointRead, assessmentOnBasis, basisHoldOf, type BasisHold, densityRefBasisFlags, densityRefNoteFor, densityReferenceFloorFor, isSampledBasis, previewReasons, readyStep, runPointBasis, truncatedScanNames, type AnalysedBasis } from '../terrain/export/analysedBasis';
import {
  analysisFreshnessBreach, classCodeStamp, frameMovedSince,
  FRESHNESS_REFUSALS,
  FRESHNESS_STANDING,
  staleNoticeFor,
  type FreshnessBreach,
  type AnalysisFreshnessStamp,
} from '../science/analysisFreshness';
import {
  sameExportTarget,
} from '../export/exportScanIdentity';
import type { ExportPermitStamp } from '../terrain/export/exportProvenance';
import type { ContourExportAdapter, ContourExportDecision, ContourExportHost } from './contourExportAdapter';
import type { SpaceKind } from '../terrain/scanShape';
import type { ScanTypeOverride } from '../terrain/scanRoute';
import type { DatasetIntelligence } from '../terrain/datasetIntelligence';
import {
  createScanTypeControl,
  type ScanTypeControl,
  type ScanTypeDisabledReasons,
} from './scanTypeControl';
import { buildScanFitness, fitnessVerticalRmse, INTERNAL_CONSISTENCY_CAVEAT, LOADED_PART, type FitnessInputs } from '../terrain/quality/scanFitness';
import { fitnessIcon, fitnessToneGlyph } from './fitnessIcons';
import { cloudClassShareBasis, namesItsPoints, unclassifiedShare } from '../model/classShareBasis';

/** Callbacks the host (main.ts) provides. */
/** What the last terrain run says about itself, beside Process Studio's readiness. */
export interface RunUsability {
  readonly tier: 'Good' | 'Preview' | 'Limited' | 'Blocked';
  readonly verdict: string;
}

/** A section of the panel a host can show as its own page. */
export type AnalysePart = 'contours' | 'range' | 'features';

export interface AnalysePanelCallbacks {
  /** Run (or re-run) terrain analysis on the loaded scan. */
  onRun?: () => void;
  /** Read every point inside a keep-inside clip box from the open COPC file and analyse them. */
  onAnalyseClipBox?: () => void; onInspectTerrain?: () => void;
  /** The clip a whole-scan run would read through now, as a key ('' for none). Omitted ⇒ ''. */
  clipKey?: () => string;
  /** The fact the held result is stale against changed (a clip, class or frame change, or back to current), or a DEM package option the Export tab states changed: rebuild the Dataset Story and refresh Export. */
  onStaleChange?: () => void;
  /** The user forced a scan type via the "Treat as" override. */
  onScanTypeChange?: (override: ScanTypeOverride) => void;
  /** Re-run the analysis at a chosen contour interval (metres). */
  onSelectInterval?: (intervalM: number) => void;
  /**
   * Build a fresh contour result at a chosen interval for the PDF export ONLY,
   * without mutating the visible panel/result. Implemented by the host over the
   * same cached terrain core the runner uses, so re-picking the deliverable
   * interval is cheap (cache hit) and has no panel side effects. When omitted,
   * the dialog falls back to the current result and disables the interval picker.
   */
  buildResultAtInterval?: (intervalM: number) => Promise<AnalyseContoursResult>;
  /**
   * Build a fresh contour result at a chosen interval AND shape style for an
   * export ONLY, over the same cached terrain core, without mutating the visible
   * panel/result. Generalises {@link buildResultAtInterval} with the contour
   * shape-style picker. When omitted, exports use the on-screen model as-is and
   * the style picker cannot regenerate.
   */
  buildResultForExport?: (opts: {
    intervalM: number;
    shapeStyle: ContourShapeStyle;
    /** Per-purpose generalization tolerance (cells) for the 'generalized' style. */
    generalizeToleranceCells?: number;
    /** Per-purpose generalization mode (uniform | terrain-aware). */
    generalizeMode?: ContourGeneralizeMode;
  }) => Promise<AnalyseContoursResult>;
  /** Optional basename for downloaded files (e.g. the scan name). */
  getExportBasename?: () => string;
  /**
   * The shell's active-scan id (null for a streaming scan). Stamped onto each
   * result in {@link AnalysePanel.update} and compared again at export time.
   *
   * A terrain result is only cleared when the session resets, so opening a
   * SECOND scan additively leaves the first scan's contours, DEM and report on
   * screen while `getMapContext` / `getExportBasename` have already moved to the
   * new scan. Exporting then writes A's geometry with B's world origin, CRS,
   * linear unit and filename — no timing involved, it reproduces every time.
   * With this wired the panel refuses instead. When omitted the panel cannot
   * tell the two apart and behaves as before.
   */
  getActiveScanId?: () => string | null;
  /** Classification edit epoch for the active cloud, and for any loaded scan a run read (a run over several scans reads each). Omitted ⇒ treated as 0. Then their class code edits, the epoch less a frame change's bumps; omitted ⇒ any epoch move reads as a class edit. */
  activeClassificationEpoch?: () => number; classificationEpochOf?: (id: string) => number; activeClassCodeChanges?: () => number; classCodeChangesOf?: (id: string) => number;
  /** Active spatial-frame revision (CrsService). Omitted ⇒ treated as 0. */
  crsRevision?: () => number;
  /**
   * The loaded cloud for a scan, or null. The panel offers the feature-candidate
   * review launcher when the cloud carries a classification; the (lazy) review
   * surface reads the building- and wire-classified points itself. Omitted in
   * embeds with no feature review. The story facts read the truncated scans a run read from it.
   */
  getFeatureCloud?: (scanId: string) => PointCloud | null;
  /** 'source' when the scan is a stream: its classes come from the file, which the app cannot edit while streaming. */
  getStreamClassProvenance?: (scanId: string) => 'source' | undefined;
  /**
   * Switch the 3D viewer's colour mode to the colourblind-safe 'confidence'
   * trust overlay — the SAME per-cell confidence + strong/moderate/weak
   * buckets as the coverage tile's legend, rendered on Cividis stops. Wired
   * by the host to the Viewer + the Inspector's COLOR BY chip rail; when
   * omitted the coverage tile simply renders no link (e.g. an embed without
   * a colour-mode rail).
   */
  onColorByConfidence?: () => void;
  /**
   * The Inspector's Dataset Intelligence summary for the loaded scan, or null
   * when the card is empty. Read at Terrain Intelligence Report export time so
   * the PDF's Dataset Statistics section carries the SAME bucket labels
   * (density / complexity / ground visibility / metric stability) the card
   * shows. When omitted or null the report simply skips those rows.
   */
  getDatasetIntelligence?: () => DatasetIntelligence | null;
  /**
   * The annotations placed on the scan `scanId` names (never another open
   * scan's), in the Annotations panel's order, for the (opt-in) annotation layer
   * on the map sheet. The marker index is the 1-based position in this list.
   * Omitted / empty ⇒ the sheet's annotation checkbox is disabled and no layer
   * is drawn.
   */
  getAnnotations?: (scanId: string | null) => ReadonlyArray<Annotation>;
  /** Measurements on the analysed scan, for the map sheet; see app/sheetMeasurements.ts. */
  getSheetMeasurements?: (scanId: string | null) => readonly SheetMeasurement[];
  /**
   * Scene membership for a DERIVED LAYER overlay — `viewer.derivedLayerHost()`
   * verbatim. Read once by {@link AnalysePanel.flowPulseInput} so the Flow
   * Pulse Lab can draw its 3D accumulation/path/catchment overlay through the
   * same seam contours use. Omitted ⇒ that overlay is simply not offered; the
   * Lab's own 2D result grid still carries every interaction.
   */
  getDerivedLayerHost?: () => SceneOverlayHost | null;
  /**
   * The viewer and canvas, for the Flow Pulse Lab's Pick on the scan control.
   * Omitted: cells are picked on the Lab's own map only.
   */
  getScanPickTarget?: () => FlowScanPickTarget | null;
  /** Context for the printable map sheet (world origin, title block fields). */
  getMapContext?: () => {
    /**
     * Load-time recentring origin (world = local + origin). `z` is optional:
     * when the host supplies it, contour exports also shift elevations into
     * the world vertical frame; without it only x/y are registered.
     */
    worldOrigin?: { x: number; y: number; z?: number } | null;
    title?: string;
    preparedBy?: string;
    sheet?: 'letter' | 'a4' | 'a3';
    /** True when the horizontal CRS is geographic (degree cells). */
    isGeographic?: boolean;
    /** Render-local and world (origin-restored) lon/lat mappers, or the refusal; see lonLatMapContext. */
    localToLonLat?: LocalToLonLatSourceZ;
    worldToLonLat?: LocalToLonLatSourceZ;
    lonLatRefusal?: string;
    /** Metres per source unit, from the RESOLVED frame; undefined when unknown. */
    resolvedUnitToMetres?: number;
    /** The resolved frame's label, for provenance. Never the declared one. */
    resolvedCrsLabel?: string | null;
    /** CRS WKT for the DEM export's .prj sidecar, when known. */
    wkt?: string | null;
    /**
     * Resolved linear unit of the horizontal CRS, when known. Drives the DXF
     * `$INSUNITS` header and the SVG scale note so a foot-based CRS stamps
     * feet (and an unresolved frame stamps honest "unitless") instead of the
     * metre default. Omitted ⇒ serializeContours' standing metre assumption.
     */
    linearUnit?: DxfLinearUnit;
    /**
     * Metres per source VERTICAL (Z) unit, when the frame resolves one — the
     * CRS's own vertical factor when declared, else the horizontal linear factor
     * for a resolved frame (so a metre CRS reads 'm', a foot CRS 'ft'). Drives
     * the complete-deliverable elevation unit, the recommended contour interval,
     * the relief / contour readiness figures, and the map-sheet interval note.
     * Absent / non-finite (local / unknown / geographic frame) ⇒ the value is
     * shown in an honest "unverified" form, NEVER falsely asserted as metres.
     */
    verticalUnitToMetres?: number | null;
    /** False when that unit is read from the horizontal one. The DXF is then 2D. */
    verticalUnitDeclared?: boolean;
    crs?: (import('../science/crsOrigin').CrsOriginInput & Partial<RecordUnit>) | null; // resolved CRS, for the CRS-origin record and the unit the file states
    /**
     * The RAW scene up-axis of the loaded scan — the gather's own `sourceUpAxis`
     * — so the map sheet can rotate an annotation's local position into the same
     * canonical frame the contours were built in. 'z' for the survey formats a
     * georeferenced sheet is built from; 'y' for a Y-up phone-scan mesh. Omitted
     * ⇒ the sheet's 'z' default (identity), correct for every georeferenced case.
     */
    sceneUpAxis?: 'z' | 'y';
    /** The active layer's resolved up frame, for feature extraction (`layerUpFrame.ts`). */
    layerUpFrame?: import('../geo/frame/layerUpFrame').LayerUpFrame | null;
  };
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts: { className?: string; text?: string; title?: string } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts.className) node.className = opts.className;
  if (opts.text) node.textContent = opts.text;
  if (opts.title) node.title = opts.title;
  return node;
}

/** A small section divider label. */
function section(text: string): HTMLElement {
  return el('div', { className: 'olv-analyse-section', text });
}

/**
 * The panel's resting status line: what it says with no result. The panel
 * only shows with a scan open, so the line points at Run rather than asking
 * for a file, without repeating the button label. Named once because
 * `update(null)` has to put it BACK. Without that, the status kept whatever the
 * last run wrote, so closing a scan left the panel reading "Analysing…" over an empty state.
 */
const IDLE_STATUS = 'No terrain result yet. Use Run to check whether this scan can support a terrain surface.';

/** The quiet action that reads a keep-inside clip box from the open COPC file. */
export const CLIP_FROM_FILE_LABEL = 'Analyse the clip box from the file';

/**
 * What the Terrain page shows while a clip box is on (`app/terrainClip.ts`
 * writes it): the sentence on what a run reads, and whether the clip box can
 * be read from the file instead.
 */
export interface ClipScopeNote {
  readonly text: string;
  readonly fromFile: boolean;
}

/** Resting tooltip for the DEM button; swapped for the reason when disabled. */
export const DEM_BUTTON_TITLE =
  'Download elevation grids for GIS or CAD: bare ground (DTM), top surface (DSM) and canopy height (CHM), as GeoTIFF and ASCII Grid, with a metadata sheet.';

/** Resting tooltip for the terrain report button; swapped for the reason when disabled. */
const REPORT_BUTTON_TITLE =
  'Download a one-page terrain report: assessment, coverage, accuracy, recommended workflows and which products you can take away';

// The MAP PDF dialog opens on the sheet size and orientation last exported on
// this device, else on the paper of the browser's region (mapSheetKept.ts); the
// options module keeps typed Prepared by and Notes for this tab.
type MapSheetStyleChoice = SheetStyleChoice;

/** Whether a terrain product can run from the Export mode, and why not. */
export interface TerrainProductStatus { readonly ready: boolean; readonly reason: string; /** An option in force on a ready product. */ readonly note?: string }
/** What happened when the Export mode asked for a terrain product. */
export type TerrainProductOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const NO_TERRAIN_RESULT = 'Run a terrain analysis first.';

/** The map sheet's own code failed, which is not a choice the user still has to make. */
const MAP_SHEET_LOAD_FAILED = `The map sheet could not load, so nothing was exported. ${RELOAD_ADVICE}`;

/** Shown when the map sheet cannot start from the Export mode. */
const MAP_SHEET_OPEN_STUDIO =
  'Choose a purpose in Contour Studio on the Contours page, then export the PDF there.';

/**
 * Why the contour exports are disabled for this result, in the words the
 * export note uses, or null when they can run.
 */
function contourExportBlockReason(r: AnalyseContoursResult): string | null {
  if (r.quality.exportReadiness === 'blocked') {
    return `Export disabled: ${r.quality.reasons[0] ?? 'DTM quality check not met.'}`;
  }
  if (r.model.features.length === 0) return NO_CONTOUR_LINES;
  return null;
}

/**
 * Why the run drew no contour lines (the gate's relief sentence, else the
 * export sentence), as the launcher says it. Null when lines were drawn.
 */
function noLinesReason(r: AnalyseContoursResult): string | null {
  return r.model.features.length === 0 ? r.quality.noContourReason ?? NO_CONTOUR_LINES : null;
}

/**
 * Whether the frame has no longitude and latitude conversion, with the reason.
 * Null when it has one, or when the host gives no map context to judge by.
 */
export function lonLatRefusedFor(
  ctx: { readonly worldToLonLat?: unknown; readonly lonLatRefusal?: string } | undefined,
): { readonly reason: string | null } | null {
  return ctx && !ctx.worldToLonLat ? { reason: ctx.lonLatRefusal ?? null } : null;
}

/** Shown when a new analysis replaced the one a map sheet press was for. */
const ANALYSIS_CHANGED = 'The analysis changed. Press again.';

/** The panel's quick-export style, as the export adapter sets it. */
interface ContourStyleSnapshot {
  readonly style: ContourShapeStyle;
  readonly tol: number | undefined;
  readonly mode: ContourGeneralizeMode | undefined;
}

// The contour shape style is remembered on the panel instance (so it drives all
// exports), but the MAP-PDF dialog also seeds from the panel's current choice.

/** Chip labels said in full: ground returns only; the empty share names its base, the drawn area or the survey. */
export const pillLabel = (label: string, ofSelection: boolean): string =>
  label === 'Empty cells' ? `Empty cells (of ${ofSelection ? 'selected' : 'survey'} area)` : label === 'Ground density' ? 'Ground point density' : label;

/** What a 0 to 100 chip scores, on hover. */
export const PILL_TIP: Readonly<Record<string, string>> = {
  'DTM quality': 'DTM quality (0 to 100): composite surface quality score of the terrain model.',
  'Ground density': 'Ground returns per m² over measured and interpolated cells, not all points.',
};

/** The density hint's stride note, on the basis the run's uniform-stride caveat names. */
export const densityStrideNote = (warnings: readonly string[]): string => (warnings.some((w) => w.includes('uniform-stride assumption'))
  ? ' Density is scaled from the analysed subsample to all loaded points (uniform-stride assumption).' : '');

/**
 * The held result with the export's contour style in its generation record, by
 * analyseContours' own rules. The DEM rasters do not depend on the style, so the
 * DEM export does not regenerate (a fresh gather fails on a hidden or locked layer).
 * The copy keeps the run's recorded inputs, so its source digest and credits come from the scans the run read.
 */
export function withExportContourStyle(r: AnalyseContoursResult, style: ContourShapeStyle, tol: number | undefined): AnalyseContoursResult {
  if (r.generationParams.contourStyle === style) return r;
  const generalizeToleranceCells = style === 'generalized' ? (tol ?? GENERALIZE_EPS_CELLS) : null;
  // The count and its warning describe the lines of the run's own style.
  const warnings = r.warnings.filter((w) => !w.startsWith(SIMPLIFIED_LESS_WARNING));
  return withSourcesOf(r, { ...r, warnings, generationParams: { ...r.generationParams, contourStyle: style, generalizeToleranceCells, contourLinesSimplifiedLess: undefined, smoothing: style !== 'crisp' } });
}

/**
 * Whether ground was provided by the file: class 2 among the analysed codes and
 * the producer's codes as delivered (`PointCloud.producerClassesIntact`). Derived or
 * cleared codes, codes of unknown origin and producer classes edited by hand
 * in the viewer are not provided. (Excluded vegetation/building/noise returns
 * say nothing about ground.)
 */
export function providedGroundClass(
  r: Pick<AnalyseContoursResult, 'groundClassPresent'>,
  producerClasses: boolean,
): boolean {
  return r.groundClassPresent === true && producerClasses;
}

export class AnalysePanel {
  /** The panel element — append to the stage overlay (see main.ts). */
  readonly element: HTMLElement;
  private readonly _cb: AnalysePanelCallbacks;
  private readonly _fitnessRow: HTMLElement;
  /** The verdict's validation detail and notes, after the host's links. */
  private readonly _fitnessMore: HTMLElement;
  private readonly _readinessRow: HTMLElement;
  private readonly _recommendRow: HTMLElement;
  private readonly _qualityRow: HTMLElement;
  private readonly _assessmentRow: HTMLElement;
  private readonly _scoreRow: HTMLElement;
  private readonly _surfaceRow: HTMLElement; private readonly _inspection: InspectionLauncher;
  private readonly _validationRow: HTMLElement;
  private readonly _body: HTMLElement;
  private _result: AnalyseContoursResult | null = null;
  /**
   * The scan `_result` was computed on, stamped when the result lands. The
   * result outlives an additive scan open (only a session reset clears it), so
   * this is what tells an export that the analysis on screen and the map context
   * it would be stamped with come from two different scans.
   */
  private _resultScanId: string | null = null;
  /** The result's scan name, captured with it, so selecting another scan cannot relabel it. */
  private _resultName: string | null = null;
  /** State the on-screen result was computed under; gates every export. */
  private _resultStamp: AnalysisFreshnessStamp | null = null;
  /** Told after every `update`, for readers that list results (the Results shelf). */
  private readonly _resultListeners = new Set<() => void>();
  /** The "Colour 3D by confidence" toggle button + its current on/off state, so
   *  its label always shows the way back to the original colour. */
  private _confidenceColorBtn?: HTMLButtonElement;
  private _confidenceColorActive = false;
  /** The raster and relief preview tiles, rendered from the analysis result. */
  private readonly _surfaceTiles: SurfaceTiles;
  /** Status line shown while no analysis has run / while computing. */
  private readonly _status: HTMLElement;
  /**
   * Classification-edit staleness caveat over the rendered result — see
   * {@link setStaleNotice}. Same `.olv-caveat` honesty primitive as the
   * MeasurePanel's geographic-CRS notice, so "trust this less" reads the
   * same everywhere.
   */
  private readonly _staleNotice: HTMLElement;
  /** {@link ClipScopeNote}, under the Run button while a clip box is active. */
  private readonly _clipScopeNote: HTMLElement;
  private readonly _clipScopeText: HTMLElement;
  private readonly _clipFromFile: HTMLButtonElement;
  private _clipScopeShown = false;
  private _clipNoteKey = '';
  private _clipFromFileShown = false;
  /** The fact the stale notice was set for, so it is kept, restated or cleared as that fact moves. */
  private _noticeAbout: FreshnessBreach = null;
  /** The run/re-run button. */
  private readonly _runBtn: HTMLButtonElement;
  /** Everything that only makes sense once an analysis result exists. */
  private readonly _resultsRegion: HTMLElement;
  /** Export note + legend (the raw export row is retired; see `_buildExportRow`). */
  private readonly _exportNote: HTMLElement;
  private readonly _exportButtons: HTMLButtonElement[] = [];
  /**
   * Contour Studio launcher slot + the gated deliverable container. v0.5.9 §3:
   * the crowded panel no longer shows the contour export controls inline. It
   * shows a noticed "Terrain Products" launcher; the export controls live in
   * `_contourDeliverable`, hidden until the launcher's action is invoked.
   */
  private readonly _rangeLauncher: HTMLElement;
  private readonly _rangeWorkbench: HTMLElement;
  private _rangeMounted: MountedRangeWorkbench | null = null;
  private _rangeLayerId: string | null = null;
  private _rangeToken = 0;
  private _rangeUnsubscribe: (() => void) | null = null;
  private readonly _featureLauncher: HTMLElement;
  private readonly _featureReview: HTMLElement;
  private _featureMounted: MountedFeatureCandidates | null = null;
  private _featureScanId: string | null = null;
  /** Classification epoch and CRS revision the feature workspace was built at. */
  private _featureEpoch = -1;
  private _featureCrsRev = -1;
  private _featureToken = 0;
  private readonly _contourLauncher: HTMLElement;
  /**
   * Sections a host can show as task pages of their own: the terrain products
   * (Contour Studio and the layer controls), the Range workbench and the
   * feature candidates. Each is a live node this panel keeps filling wherever
   * it sits; {@link restoreParts} puts them back in place.
   */
  private readonly _parts: Readonly<Record<AnalysePart, HTMLElement>>;
  private readonly _contoursEmpty: HTMLElement;
  private readonly _links: HTMLElement;
  /** The causes and fixes, when a host shows its own "What's holding this back" disclosure. */
  private readonly _whySlot = el('div', { className: 'olv-analyse-why-hosted' });
  private _whyHosted = false;
  /** The standing suitability footer, hidden while the Notes state the accuracy basis. */
  private _footer: HTMLElement | null = null;
  private _partsListener: (() => void) | null = null;
  /** True between `setBusy(true)` and `setBusy(false)`. */
  private _busy = false;
  /** Set while the held result belongs to another scan: the status line it had, for its return. */
  private _foreignHeld: { readonly status: string; readonly statusShown: boolean } | null = null;
  /** The last run's own usability: its surface tier and the fitness verdict line. */
  private _runUsability: RunUsability | null = null;
  /** Host for the 3D contour derived-layer controls; empty until a layer is drawn. */
  private readonly _contourLayerControls: HTMLElement;
  private _contourCard: ContourLayerCard | null = null;
  private _contourCardToken = 0;
  /** A visibility change that arrived while the card was loading. */
  private _contourVisibleLate: boolean | null = null;
  /** Mount point for the generic derived-layers list (built by the runner). */
  private readonly _datasetStoryHost: HTMLElement;
  private _datasetStoryOpen = false;
  private _storyKey = 'null'; // the stale fact, and the frame when it moved, the mounted Dataset Story was built under
  private readonly _derivedLayersHost: HTMLElement;
  private readonly _contourDeliverable: HTMLElement;
  /** Monotonic token so a slow lazy launcher load can't mount a stale result. */
  private _contourToken = 0;
  /** The frame Contour Studio was last mounted on; its analysed basis stamps every export. */
  private _contourFrame: LaunchFrameContext | null = null;
  /**
   * Maps each Contour Studio export product to the real, honesty-gated exporter
   * button built in `_buildExportRow`. The Studio's premium export section is the
   * single visible surface; dispatching a product clicks its backing button so
   * all existing guards, provenance, and busy-state logic are reused verbatim.
   */
  private readonly _studioExportBtns = new Map<ContourStudioExportProduct, HTMLButtonElement>();
  /**
   * The contour shape style applied to the quick GeoJSON / SVG / DXF exports.
   * The Export-Contours (map PDF) dialog overrides it per-export; there is no
   * panel-level picker — style is chosen in that dialog.
   */
  private _contourStyle: ContourShapeStyle = defaultContourShapeStyle;
  /**
   * Per-purpose generalization tolerance (cells) adopted from the active Contour
   * Studio export intent, threaded into `buildResultForExport` so each purpose's
   * 'generalized' export simplifies at its own bounded strength. Undefined means
   * "use the default tolerance" (the manual map-PDF style picker never sets it).
   */
  private _contourGeneralizeToleranceCells: number | undefined = undefined;
  /**
   * Per-purpose generalization mode adopted from the active Contour Studio export
   * intent: 'uniform' or 'terrain-aware'. Threaded into `buildResultForExport`
   * beside the tolerance. Undefined means "uniform" (the manual style picker
   * never sets it, so its exports are byte-unchanged).
   */
  private _contourGeneralizeMode: ContourGeneralizeMode | undefined = undefined;
  /**
   * The §19 export permit for the pending map-sheet PDF. The map PDF export runs
   * asynchronously through a dialog, so the permit minted at click time is
   * stashed here and read by `_buildAndDownloadMapPdf`, which refuses to write
   * when it is null or not granted. Cleared after each PDF export attempt.
   */
  private _contourPdfPermit: ContourExportPermit | null = null;
  /**
   * The active purpose's deliverable facts for the pending map-sheet PDF. Stashed
   * at Studio 'pdf' click time (alongside the permit) and read by
   * `_buildAndDownloadMapPdf` so the sheet documents the chosen purpose. Null for
   * any non-Studio export path, keeping that sheet byte-identical. Cleared after
   * each attempt.
   */
  private _contourPdfPurpose: MapSheetPurpose | null = null;
  /** The button the Export mode pressed, for the dialog to return focus to. */
  private _lanePdfTrigger: HTMLButtonElement | null = null;
  /**
   * The quick-export style before an Export mode map sheet adopted the Studio's
   * starting intent. Put back when that dialog closes without writing.
   */
  private _lanePdfStyleRestore: ContourStyleSnapshot | null = null;
  /** Whether a map sheet dialog is open; a second one would share its permit. */
  private _mapPdfDialogOpen = false;
  /** DEM raster export — gated only on a result existing, not the contour gate. */
  private _demButton!: HTMLButtonElement;
  /**
   * Terrain Intelligence Report (PDF) — the client-facing deliverable. Like the
   * DEM button it is gated only on a result existing (NOT the contour gate): the
   * report honestly shows the verdicts + which products are Available / Preview /
   * Blocked, so it is valuable for a preview/blocked scan too.
   */
  private _reportButton!: HTMLButtonElement;
  /** One-line honesty caveat shown under the DEM button for non-full/preview data. */
  private _demNote!: HTMLElement;
  /** "Include sensitivity" for the DEM package. Off by default: it costs three more terrain runs. */
  private _demSensitivityCheck!: HTMLInputElement;
  /** Progress, cancel outcome or failure of the sensitivity runs. Hidden when empty. */
  private _demSensitivityStatus!: HTMLElement;
  /** Stops the sensitivity runs of the export in progress. Hidden when none runs. */
  private _demSensitivityCancel!: HTMLButtonElement;
  private _demSensitivityAbort: AbortController | null = null;
  /** "Include attention" for the DEM package. Off by default: it adds about a third to the export time. */
  private _demAttentionCheck!: HTMLInputElement;
  /** The DEM package options box; Contour Studio shows it under DEM (ZIP). */
  private _demOptions!: HTMLElement;
  private readonly _legend: HTMLElement;
  /** The always-visible minimal "Planned" section. */
  private readonly _roadmap: HTMLElement;
  /**
   * Cancels the relief tile's pending rAF repaint, if one is scheduled. Set
   * while the interactive hillshade has a frame queued; cleared once it runs.
   * Re-rendering the surface row (which detaches the old tile) and hiding the
   * panel both invoke it so a queued frame can't paint a removed canvas.
   */
  private _reliefRepaintCancel: (() => void) | null = null;
  /** The "Treat as" override control — also reachable from the Object/Space
   *  panel, wired through the host to the same per-session override state. */
  private readonly _scanTypeControl: ScanTypeControl;

  constructor(callbacks: AnalysePanelCallbacks = {}) {
    this._cb = callbacks;
    this._surfaceTiles = new SurfaceTiles({
      cb: callbacks,
      getResult: () => this._result, getScanId: () => this._resultScanId,
      setConfidenceColorButton: (btn) => {
        this._confidenceColorBtn = btn;
        this._applyConfidenceColorLabel();
      },
    });
    this.element = el('section', { className: 'olv-analyse-panel' });
    this._scanTypeControl = createScanTypeControl({
      onChange: (o) => this._cb.onScanTypeChange?.(o),
    });

    // Collapsible head (same pattern as the Measurements panel) so the
    // panel is an opt-in chip, not an always-open wall on the left edge.
    const title = el('div', { className: 'olv-analyse-title olv-panel-title', text: 'Analyse' });
    const chevron = el('span', { className: 'olv-chevron', text: '▾' });
    const collapseBtn = el('button', { className: 'olv-collapse-toggle', title: 'Collapse this panel' });
    collapseBtn.setAttribute('type', 'button');
    collapseBtn.setAttribute('aria-label', 'Collapse Analyse panel');
    collapseBtn.append(chevron);
    const head = el('div', { className: 'olv-panel-head' });
    head.append(title, collapseBtn);
    const toggleCollapsed = () => this.element.classList.toggle('olv-collapsed');
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCollapsed();
    });
    head.addEventListener('click', (e) => {
      if (e.target === head || e.target === title) toggleCollapsed();
    });

    const subtitle = el('p', { className: 'olv-analyse-sub', text: ANALYSE_LABELS.contours });
    const runBtn = el('button', {
      className: 'olv-analyse-run',
      text: 'Run terrain analysis',
      title: 'Classify ground, build the digital terrain model (DTM), validate it, and check contour readiness',
    });
    runBtn.addEventListener('click', () => {
      runBtn.blur();
      this._cb.onRun?.();
    });
    this._runBtn = runBtn;
    this._status = el('p', {
      className: 'olv-analyse-status',
      text: IDLE_STATUS,
    });
    // The status line is the only running commentary for a long analysis, so
    // assistive tech hears each stage and the final verdict. `el()` has no
    // role/aria props, so the attributes are set directly.
    this._status.setAttribute('role', 'status');
    this._status.setAttribute('aria-live', 'polite');
    this._clipScopeText = el('span', { className: 'olv-analyse-clip-scope-text' });
    this._clipFromFile = el('button', {
      className: 'olv-lt-quiet olv-analyse-clip-file olv-hidden',
      text: CLIP_FROM_FILE_LABEL,
      title: 'Read every point inside the clip box from the COPC file, not only the loaded ones, and analyse them',
    }) as HTMLButtonElement;
    this._clipFromFile.type = 'button';
    this._clipFromFile.addEventListener('click', () => this._cb.onAnalyseClipBox?.());
    this._clipScopeNote = el('div', { className: 'olv-caveat olv-analyse-clip-scope olv-hidden' });
    this._clipScopeNote.append(this._clipScopeText, this._clipFromFile);
    this._assessmentRow = el('div', { className: 'olv-analyse-assessment' });
    this._scoreRow = el('div', { className: 'olv-analyse-score' });
    this._surfaceRow = el('div', { className: 'olv-analyse-surface' }); this._inspection = createInspectionLauncher({ refusal: () => this.inspectionRefusal(), open: () => this._cb.onInspectTerrain?.() });
    this._fitnessRow = el('div', { className: 'olv-analyse-fitness' });
    this._fitnessMore = el('div', { className: 'olv-analyse-fitness-more' });
    this._readinessRow = el('div', { className: 'olv-analyse-readiness' });
    this._recommendRow = el('div', { className: 'olv-analyse-recommend-box' });
    this._qualityRow = el('div', { className: 'olv-analyse-quality' });
    this._validationRow = el('div', { className: 'olv-analyse-validation' });
    this._body = el('div', { className: 'olv-analyse-body' });
    // Build the export buttons (populates `_studioExportBtns` + `_exportButtons`);
    // the returned row is intentionally not mounted — the Contour Studio workspace
    // owns the visible export section and dispatches to these backing buttons.
    this._buildExportRow();
    this._exportNote = el('p', { className: 'olv-analyse-export-note' });
    this._legend = this._buildLegend();
    this._roadmap = this._buildRoadmap();

    // Contour Studio launcher + gated deliverable (v0.5.9 §3). The deliverable is
    // revealed only when the launcher action fires; the Contour Studio workspace
    // (mounted lazily into this container) now owns the single premium export
    // section. The old raw "Contour export" button row is retired — its buttons
    // are still built (below) but kept detached as the backing click-targets the
    // Studio export section dispatches to, so every exporter's guards, provenance
    // and busy-state are reused verbatim rather than re-implemented.
    // Structured data (v0.6.6). A context-sensitive launcher for the Range
    // Frame Workbench: rendered ONLY when the active layer actually carries an
    // acquisition grid, and mounted from its own lazy chunk. It sits OUTSIDE
    // `_resultsRegion` because a scanner grid exists the moment the file is
    // decoded and has nothing to do with whether a terrain analysis has run.
    this._rangeLauncher = el('div', { className: 'olv-analyse-range-launcher' });
    this._rangeWorkbench = el('div', { className: 'olv-analyse-range-workbench olv-hidden' });

    // Feature candidates (v0.6.8). A context-sensitive launcher for the
    // candidate-review surface, rendered ONLY when the active scan carries
    // building- or wire-classified points, and mounted from its own lazy chunk.
    this._featureLauncher = el('div', { className: 'olv-analyse-feature-launcher' });
    this._featureReview = el('div', { className: 'olv-analyse-feature-review olv-hidden' });

    this._contourLauncher = el('div', { className: 'olv-analyse-contour-launcher' });
    this._contourLayerControls = el('div', { className: 'olv-analyse-layer-controls olv-contour3d olv-hidden' });
    this._datasetStoryHost = el('div', { className: 'olv-analyse-story' });
    this._derivedLayersHost = el('div', { className: 'olv-analyse-derived-layers' });
    this._contourDeliverable = el('div', {
      className: 'olv-analyse-contour-deliverable olv-hidden',
    });
    // Re-surface the DEM honesty caveat under the Studio export section. The
    // Contour Studio workspace is prepended into this container at mount time, so
    // this note sits BELOW it; `_renderExportGate` fills + shows it whenever a
    // preview/partial DEM is exportable, keeping the one-line caveat visible in
    // the UI (not only in the exported README).
    // Both nodes move into Contour Studio when it mounts: the note into its
    // Claim line, the options under its DEM (ZIP) button.
    this._contourDeliverable.append(this._demNote, this._buildDemSensitivityControl());

    // Everything that needs a result lives in one region we show/hide.
    this._resultsRegion = el('div', { className: 'olv-analyse-results' });
    // The detailed metrics and the surface models live behind a collapsed
    // "Evidence" expander so the
    // Terrain Assessment hero leads and the panel reads top-down: verdict →
    // (details on demand) → surface models → exports. Native <details> keeps it
    // keyboard-accessible with no JS.
    const details = el('details', { className: 'olv-analyse-details' });
    const summary = el('summary', { className: 'olv-analyse-details-summary', text: 'Evidence' });
    details.append(
      summary,
      this._scoreRow,
      section('DTM & contour readiness'),
      this._readinessRow,
      this._recommendRow,
      this._qualityRow,
      section('Surface models'),
      this._surfaceRow,
      this._legend,
      this._body,
    );

    // Sits at the TOP of the results region so a stale verdict can never be
    // read as current before the caveat is seen (see setStaleNotice).
    this._staleNotice = el('div', {
      className: 'olv-caveat olv-analyse-stale-notice olv-hidden',
    });

    // Terrain Products (Contour Studio launcher + gated deliverable) leads the
    // results as its own surface — the deliverable entry point is no longer
    // buried below the metrics and surface models. The launcher card carries its
    // own "Terrain Products" eyebrow; this wrapper just groups + spaces it. Only
    // the stale caveat outranks it, so a stale verdict is never read as current.
    const terrainProducts = el('div', { className: 'olv-analyse-products' });
    terrainProducts.append(
      this._contourLauncher,
      this._contourLayerControls,
      this._derivedLayersHost,
      this._contourDeliverable,
    );
    this._contoursEmpty = el('p', {
      className: 'olv-analyse-part-empty',
      text: 'Contours come from a terrain run. Run terrain analysis first.',
    });
    // Links to the pages a host splits out; empty until a host fills it.
    this._links = el('div', { className: 'olv-analyse-links' });
    const group = (className: string, ...nodes: HTMLElement[]): HTMLElement => {
      const g = el('div', { className });
      g.append(...nodes);
      return g;
    };
    this._parts = {
      contours: group('olv-analyse-part olv-analyse-part-contours', this._contoursEmpty, terrainProducts),
      range: group('olv-analyse-part olv-analyse-part-range', this._rangeLauncher, this._rangeWorkbench),
      features: group('olv-analyse-part olv-analyse-part-features', this._featureLauncher, this._featureReview),
    };
    // How the run works: the planned capabilities and the scan-type override.
    const method = el('details', { className: 'olv-analyse-method' });
    method.append(el('summary', { className: 'olv-analyse-method-summary', text: 'Method' }), this._roadmap, this._scanTypeControl.element);

    // The verdict leads (after a stale caveat), then the host's next step,
    // then the verdict's own detail.
    this._resultsRegion.append(
      this._staleNotice,
      this._fitnessRow,
      this._links,
      this._parts.contours,
      this._fitnessMore,
      this._assessmentRow, this._inspection.element,
      details,
    );

    this.element.append(
      head,
      subtitle,
      this._datasetStoryHost,
      this._runBtn,
      this._clipScopeNote,
      this._status,
      this._parts.range,
      this._parts.features,
      this._resultsRegion,
      method,
      (this._footer = el('p', { className: 'olv-analyse-footer', text: NOT_SURVEY_GRADE })),
    );
    this._resultsRegion.style.display = 'none';
    // Start collapsed — the panel earns its height only after the user
    // runs an analysis.
    this.element.classList.add('olv-collapsed');
    this.setVisible(false);

    // The registry is written where a layer is mounted and dropped, both behind
    // lazy boundaries, so the panel subscribes rather than being pushed to from
    // the startup shell. Reading it once here covers the case where the layer
    // was mounted before this panel was.
    this._rangeUnsubscribe = subscribeOrganizedRange(() => this._refreshRangeLauncher());
    this._refreshRangeLauncher();
    this._refreshFeatureLauncher();
  }

  /**
   * Show, replace, or remove the Range Frame Workbench launcher for whichever
   * layer is active.
   *
   * The gate is the presence of an acquisition grid on that layer and nothing
   * else. No grid means no card at all — not a disabled one — so the panel
   * carries no entry point to a surface that would have nothing to show.
   */
  private _refreshRangeLauncher(): void {
    const layerId = this._cb.getActiveScanId?.() ?? null;
    const entry: OrganizedLayerEntry | null = organizedRangeFor(layerId);
    if (!entry) {
      this._teardownRange();
      return;
    }
    if (this._rangeLayerId === entry.layerId && this._rangeMounted) return;
    this._teardownRange();
    this._rangeLayerId = entry.layerId;
    const token = ++this._rangeToken;
    void loadRangeWorkbenchMount()
      .then((m) => {
        if (token !== this._rangeToken) return;
        this._rangeMounted = m.mountRangeWorkbench({
          set: entry.set,
          layerId: entry.layerId,
          recordPosition: entry.recordPosition,
          upAxis: entry.upAxis,
          launcherHost: this._rangeLauncher,
          workbenchHost: this._rangeWorkbench,
          onLaunch: () => this._rangeWorkbench.classList.remove('olv-hidden'),
        });
        this._partsListener?.();
      })
      .catch(() => {
        // The note counts as a launcher, so the row stays listed and opens to the reason.
        if (token !== this._rangeToken) return;
        this._rangeLauncher.replaceChildren(chunkFailureNote({ key: 'range-frames', what: 'Range frames', retry: () => this._refreshRangeLauncher() }));
        this._partsListener?.();
      });
  }

  private _teardownRange(): void {
    this._rangeToken++;
    this._rangeMounted?.dispose();
    this._rangeMounted = null;
    this._rangeLayerId = null;
    this._rangeLauncher.replaceChildren();
    this._rangeWorkbench.replaceChildren();
    this._rangeWorkbench.classList.add('olv-hidden');
    this._partsListener?.();
  }

  /**
   * Show, replace, or remove the feature-candidate launcher for whichever scan
   * is active. Gated on the host returning extraction input — a scan with no
   * building- or wire-classified points shows no launcher.
   */
  /** Provenance of the active scan's classification, or undefined when unknown. */
  /**
   * Whether the active scan's classes are the producer's as delivered: its
   * loaded cloud's, or a stream's from its file. False whenever another scan
   * in the run gave ground that is not the producer's.
   */
  private _activeProducerClasses(): boolean {
    const scanId = this._cb.getActiveScanId?.() ?? null;
    if (!scanId || this._contourFrame?.nonProducerGround === true) return false;
    // The run's own answer, from the ground it analysed, so this row and the
    // Contour Studio review agree whichever scan is active.
    const run = this._contourFrame?.groundFromProducer;
    if (run !== undefined) return run;
    const cloud = this._cb.getFeatureCloud?.(scanId);
    if (cloud) return cloud.producerClassesIntact;
    return this._cb.getStreamClassProvenance?.(scanId) === 'source';
  }

  private _refreshFeatureLauncher(): void {
    const scanId = this._cb.getActiveScanId?.() ?? null;
    const cloud = scanId ? this._cb.getFeatureCloud?.(scanId) ?? null : null;
    // Gate cheaply on the presence of a classification — the specific
    // building/wire scan is the lazy surface's job, not a per-refresh cost.
    if (!scanId || !cloud || !cloud.classification) {
      this._teardownFeatures();
      return;
    }
    // The mount SNAPSHOTS the extraction input, and building candidates are
    // keyed on ASPRS class 6, so a reclassification changes the candidate set
    // outright. Keying on the scan alone left the pre-edit footprints on screen
    // and exportable — the terrain result goes stale on the same event, this did
    // not. The CRS revision counts too: the mount also captures the frame's
    // converter and metric scale.
    const epoch = this._cb.activeClassificationEpoch?.() ?? 0;
    const crsRev = this._cb.crsRevision?.() ?? 0;
    if (
      this._featureScanId === scanId
      && this._featureEpoch === epoch
      && this._featureCrsRev === crsRev
      && this._featureMounted
    ) return;
    this._teardownFeatures();
    this._featureScanId = scanId;
    this._featureEpoch = epoch;
    this._featureCrsRev = crsRev;
    const token = ++this._featureToken;
    void loadFeatureCandidatesMount()
      .then((m) => {
        if (token !== this._featureToken) return;
        const fctx = this._cb.getMapContext?.() ?? {};
        this._featureMounted = m.mountFeatureCandidates({
          cloud,
          // The SAME source-frame -> WGS 84 converter the RFC 7946 contour
          // GeoJSON uses, origin restore included. Footprints wrote their
          // render-local coordinates under a georeferenced label; they now take
          // the seam that already exists, and refuse where it refuses.
          // Extraction runs on the RECENTRED buffer, so it needs the local converter.
          toLonLat: fctx.localToLonLat ?? null,
          lonLatRefusal: fctx.lonLatRefusal ?? null,
          // The RESOLVED frame, so a user CRS correction reaches the metric
          // twins and the provenance label instead of the file's declaration.
          unitToMetres: fctx.resolvedUnitToMetres,
          // A conductor's sag and fit residual are VERTICAL magnitudes. A
          // compound CRS states the vertical unit separately, and scaling them
          // by the horizontal factor printed a true 1.50 m sag as 4.92 m beside
          // a span that was correct, which made the pair look self-consistent.
          verticalUnitToMetres: fctx.verticalUnitToMetres ?? undefined,
          crsLabel: fctx.resolvedCrsLabel ?? null,
          // X/Y is the horizontal plane only in a Z-up frame; the extraction's
          // 2D coordinates go to a mapper with that contract.
          upAxis: fctx.sceneUpAxis ?? 'unknown',
          upFrame: fctx.layerUpFrame ?? null,
          launcherHost: this._featureLauncher,
          reviewHost: this._featureReview,
          onLaunch: () => this._featureReview.classList.remove('olv-hidden'),
        });
        this._partsListener?.();
      })
      .catch(() => {
        if (token !== this._featureToken) return;
        this._featureLauncher.replaceChildren(chunkFailureNote({ key: 'feature-candidates', what: 'Feature candidates', retry: () => this._refreshFeatureLauncher() }));
        this._partsListener?.();
      });
  }

  private _teardownFeatures(): void {
    this._featureToken++;
    this._featureMounted?.dispose();
    this._featureMounted = null;
    this._featureScanId = null;
    this._featureLauncher.replaceChildren();
    this._featureReview.replaceChildren();
    this._featureReview.classList.add('olv-hidden');
    this._partsListener?.();
  }

  /** The live section behind a page. Moving it elsewhere keeps it updating. */
  part(name: AnalysePart): HTMLElement {
    return this._parts[name];
  }

  /** True when the section has something to show (a launcher mounted). */
  hasPart(name: AnalysePart): boolean {
    if (name === 'contours') return true;
    return (name === 'range' ? this._rangeLauncher : this._featureLauncher).childElementCount > 0;
  }

  /** Put every section back in its place inside this panel. */
  restoreParts(): void {
    this._resultsRegion.insertBefore(this._parts.contours, this._links.nextSibling);
    this.element.insertBefore(this._parts.range, this._resultsRegion);
    this.element.insertBefore(this._parts.features, this._resultsRegion);
  }

  /**
   * The last run's usability, or null before a run. Null once another scan is
   * active, since the run's tier and verdict describe a different scan.
   */
  runUsability(): RunUsability | null {
    return this._result && !this.runIsForOtherScan() ? this._runUsability : null;
  }

  /** True when the panel holds a result built on a scan other than the active one. */
  runIsForOtherScan(): boolean { return this._freshnessBreach() === 'scan'; }
  runIsStale(): boolean { return this._freshnessBreach() !== null; } // a held result whose exports wait for a new run: another scan, or its classes, frame or clip changed
  /** Why the result cannot be inspected, or null when it can. */ inspectionRefusal(): string | null { const b = this._freshnessBreach(); if (!this._result) return NO_TERRAIN_RESULT; return b === null ? inspectionInputProblem(this._result.dtm) : FRESHNESS_STANDING[b]; }
  runStaleReason(): string | null { const b = this._freshnessBreach(); return b === null || b === 'scan' ? null : FRESHNESS_STANDING[b]; } // why a run on this scan waits for a new one; null when current or on another scan

  /** Why the last run on this scan drew no contour lines, or null when it drew some or none is held. */
  runNoContourReason(): string | null {
    return this._result && !this.runIsForOtherScan() ? noLinesReason(this._result) : null;
  }

  /**
   * The DTM and contour verdicts the last run was built on. Undefined before a
   * run. Once the result is stale (classes, CRS or clip changed) they are
   * marked stale: the home then reads the live scan, capped at the run's
   * verdict, so a stale Review run never reads Ready. Undefined once another
   * scan is active, since the run's verdict describes a different scan.
   */
  runCapabilities(): (LaunchFrameContext['capabilities'] & { readonly stale?: boolean }) | undefined {
    const caps = this._result ? this._contourFrame?.capabilities : undefined;
    const breach = caps ? this._freshnessBreach() : null;
    if (breach === 'scan') return undefined;
    return caps && breach !== null ? { ...caps, stale: true } : caps;
  }

  /** The slot a host fills with links to the pages it splits out. */
  linksHost(): HTMLElement {
    return this._links;
  }

  /**
   * For a host with its own "What's holding this back" disclosure: the run's
   * causes and fixes go in the returned element, and the panel drops its own.
   */
  hostWhy(): HTMLElement {
    if (!this._whyHosted) {
      this._whyHosted = true;
      if (this._result) this._renderAssessment();
    }
    return this._whySlot;
  }

  /** Called when the Range or feature section appears or goes. */
  setPartsListener(fn: (() => void) | null): void {
    this._partsListener = fn;
  }

  /** Drop the registry subscription. Call when the panel is discarded. */
  destroy(): void {
    this._teardownFeatures();
    this._rangeUnsubscribe?.();
    this._rangeUnsubscribe = null;
    this._teardownRange();
  }

  private _runLabel(): string {
    return this._result ? 'Re-run analysis' : 'Run terrain analysis';
  }

  /**
   * While the held result belongs to another scan, the panel reads as it does
   * with no result: its verdict, products and readiness are hidden and the run
   * button runs terrain. The result is kept, and it shows again when its scan
   * is active again.
   */
  syncForeignScan(): void {
    const r = this._result; // the Studio's GeoJSON reason names the step that works with the layers as they are now
    if (r) void loadContourStudioMount().then((m) => m.refreshContourStudioRefusals(r, () => lonLatRefusedFor(this._cb.getMapContext?.()))).catch(() => undefined);
    const foreign = !!this._result && this.runIsForOtherScan();
    if (foreign === (this._foreignHeld !== null)) return;
    if (foreign) {
      // A run in progress owns the status line; once it ends the line is its own.
      this._foreignHeld = this._busy
        ? { status: '', statusShown: false }
        : { status: this._status.textContent ?? '', statusShown: this._status.style.display !== 'none' };
      if (!this._busy) {
        this._status.textContent = IDLE_STATUS;
        this._status.style.display = '';
      }
    } else {
      const held = this._foreignHeld!;
      this._foreignHeld = null;
      if (!this._busy) {
        this._status.textContent = held.status;
        this._status.style.display = held.statusShown ? '' : 'none';
      }
    }
    this._resultsRegion.style.display = foreign ? 'none' : '';
    // The run's causes and fixes sit in the hosted Why slot, outside the results region.
    this._whySlot.hidden = foreign;
    this._runBtn.textContent = foreign ? 'Run terrain analysis' : this._runLabel();
    this._runBtn.classList.toggle('is-rerun', !foreign);
    if (!foreign) this.restateStaleNotice(); // the result's scan is back: its caveat names the fact that stands now
  }

  /** Three shimmer placeholder cards while the analysis computes; the emblem waits in the middle one. */
  private _showSkeleton(): void {
    const card = () => el('div', { className: 'olv-analyse-ready is-skeleton' });
    this._readinessRow.replaceChildren(card(), card(), card());
    this._readinessRow.children[1].append(createBusyScan({ variant: 'emblem' }));
  }

  /** Show a transient status (e.g. "Analysing…"). */
  setStatus(text: string): void {
    this._status.textContent = text;
    this._status.style.display = '';
  }

  /** Whether a run is computing now. */
  busy(): boolean {
    return this._busy;
  }

  /** Toggle the busy state: disables the run button and shows the run card. */
  setBusy(busy: boolean, text = 'Analysing terrain'): void {
    this._runBtn.disabled = busy;
    if (this._busy !== busy) {
      this._busy = busy;
      this._partsListener?.(); // the host's home shows the run in progress
    }
    if (busy) {
      this._status.style.display = '';
      showRunCard(this._status, text, { track: terrainRunTrack() });
      this._showSkeleton();
    } else {
      // The card goes whole; a status written since the run began stays.
      if (this._status.querySelectorAll(`.${RUN_CARD_CLASS}`).length > 0) this._status.replaceChildren();
      clearBusyScan(this._readinessRow);
      if (this._result) this._renderReadiness(); // the skeleton took its place
    }
  }

  /**
   * Say what a run does with the clip now on (null: none is), offer the file
   * read where it applies, and mark a result stale that ran under another clip.
   */
  setClipScopeNote(note: ClipScopeNote | null): void {
    const key = note ? `${note.text}|${note.fromFile}` : '';
    if (this._clipNoteKey !== key) {
      this._clipNoteKey = key;
      this._clipScopeShown = note !== null;
      this._clipScopeNote.classList.toggle('olv-hidden', note === null);
      if (note) this._clipScopeText.textContent = note.text;
      this._clipFromFileShown = note?.fromFile === true && this._cb.onAnalyseClipBox !== undefined;
      this._clipFromFile.classList.toggle('olv-hidden', !this._clipFromFileShown);
    }
    this.restateStaleNotice();
  }

  /** Whether the clip-scope note is showing. */
  clipScopeNoteShown(): boolean {
    return this._clipScopeShown;
  }

  /** Whether the note offers to analyse the clip box from the file. */
  clipFromFileShown(): boolean {
    return this._clipFromFileShown;
  }

  /** Show (or clear, with `null`) the stale caveat over the result (no-op with none; a fresh {@link update} clears it). `about`: the fact a caveat set while another scan is active speaks to. */
  setStaleNotice(text: string | null, about?: FreshnessBreach): void {
    const show = text != null && this._result != null;
    const now = this._freshnessBreach(); this._noticeAbout = show ? (now === 'scan' ? about ?? now : now) : null;
    this._staleNotice.textContent = show ? text : '';
    this._staleNotice.classList.toggle('olv-hidden', !show); this._inspection.refresh();
    if (text != null) this._refreshFeatureLauncher(); // a class edit can change the Feature candidates (class 6 at mount); a clear leaves them, so a new run does not churn them
    this._restateStory();
  }

  private _restateStory(): void { const k = this._storyKeyNow(); if (k !== this._storyKey) { this._storyKey = k; this._cb.onStaleChange?.(); } } // rebuild the Dataset Story when the stale fact, or the frame it reads, moved since it was built
  private _storyKeyNow(): string { const rev = this._cb.crsRevision?.() ?? 0; return `${this._freshnessBreach()}${frameMovedSince(this._resultStamp, rev) ? `|${rev}` : ''}`; } // each frame change rebuilds, whatever fact is named

  /** Bring the stale caveat in line with the fact the result is stale against now (see {@link staleNoticeFor}). */
  restateStaleNotice(): void {
    const text = staleNoticeFor(this._freshnessBreach(), { text: this._staleNotice.textContent ?? '', about: this._noticeAbout });
    if (text !== undefined) this.setStaleNotice(text); else this._restateStory();
  }

  /** Re-key the Feature candidates to the active scan's classes, for a class edit the held result did not read. */
  refreshFeatures(): void { this._refreshFeatureLauncher(); }

  /**
   * The CURRENT analysis result, or null when none has run (or the scan was
   * cleared). Exposed for the session exporter: the `.olvsession` embeds the
   * verify-only processing manifest derived from this result's provenance, and
   * main.ts owns the session-export flow while this panel owns the result —
   * a read-only accessor is the narrowest seam between the two.
   */
  currentResult(): AnalyseContoursResult | null {
    return this._result;
  }

  /**
   * The result only when it may be ATTRIBUTED — null when the export gate
   * would refuse it. Distinct from {@link currentResult}, which reports what is
   * on screen: the panel deliberately keeps a result when another scan becomes
   * active, and refusing an export must not discard the user's work.
   *
   * The two were the same accessor and the session manifest read it, so saving
   * scan B embedded scan A's processing manifest beside B's own scan summary —
   * a provenance record describing inputs that did not produce the session it
   * travels in. The same applies to a same-scan result gone stale through a
   * classification edit or a CRS change. A session with no manifest is honest;
   * one with the wrong manifest is not.
   *
   * Any export that stamps provenance must read THIS one.
   */
  /**
   * The result on the panel by reference, the scan it was computed on, whether
   * it is still fresh, and the scene up-axis its grid is drawn in. Read only;
   * for the Results shelf, which lists results without exporting them.
   */
  resultRef(): { readonly result: AnalyseContoursResult; readonly scanId: string | null; readonly sources: readonly string[] | null; readonly fresh: boolean; readonly filename: string | null; readonly sceneUpAxis: 'z' | 'y' | null; readonly worldOrigin: { readonly x: number; readonly y: number } | null; readonly wkt?: string | null; readonly crs?: (Partial<RecordUnit> & { readonly epsg?: number }) | null } | null {
    if (!this._result) return null;
    return {
      result: this._result,
      scanId: this._resultScanId,
      sources: ((e) => (e ? Object.keys(e) : null))(this._resultStamp?.sourceEpochs), // the loaded scans the run read; null when not recorded
      fresh: this._freshnessBreach() === null,
      filename: this._resultName,
      sceneUpAxis: this._cb.getMapContext?.()?.sceneUpAxis ?? null,
      worldOrigin: this._cb.getMapContext?.()?.worldOrigin ?? null,
      wkt: this._cb.getMapContext?.()?.wkt ?? null,
      crs: this._cb.getMapContext?.()?.crs ?? null,
    };
  }

  /**
   * Whether one of the panel's own exports can run from elsewhere (the Export
   * mode's terrain lane), and the panel's own words for why not.
   */
  exportProductStatus(kind: TerrainLaneKind): TerrainProductStatus {
    const r = this._result;
    if (!r) return { ready: false, reason: NO_TERRAIN_RESULT };
    const breach = this._freshnessBreach();
    if (breach !== null) return { ready: false, reason: FRESHNESS_STANDING[breach] };
    const btn = this._studioExportBtns.get(kind === 'dem' ? 'package' : 'pdf');
    if (kind !== 'dem') {
      const blocked = contourExportBlockReason(r);
      if (blocked) return { ready: false, reason: blocked };
    }
    if (!btn || btn.disabled) {
      return { ready: false, reason: btn?.title || NO_TERRAIN_RESULT };
    }
    const note = kind === 'dem' ? this._surfaceTiles.demNoise.exportNote(r) : '';
    return { ready: true, reason: '', ...(note ? { note } : {}) };
  }

  /**
   * Run one of the panel's own exports from elsewhere (the Export mode's
   * terrain lane). The DEM package goes through its backing button. The map
   * sheet goes through the Contour Studio export adapter with the Studio's
   * starting intent, so it carries the permit, purpose and provenance a Studio
   * export of the same scan carries. `srcBtn` is the button the user pressed;
   * it shows the busy or blocked state. Refusals say why.
   */
  exportProduct(
    kind: TerrainLaneKind,
    srcBtn?: HTMLButtonElement,
  ): TerrainProductOutcome | Promise<TerrainProductOutcome> {
    const breach = this._freshnessBreach();
    if (breach !== null && this._result) return { ok: false, reason: FRESHNESS_REFUSALS[breach] };
    const status = this.exportProductStatus(kind);
    if (!status.ready) return { ok: false, reason: status.reason };
    if (kind === 'dem') {
      // Run on the button pressed, not the detached backing one, so busy and failure reach the lane.
      return this._exportDemPackage(srcBtn ?? this._demButton).then(
        (): TerrainProductOutcome => ({ ok: true }),
        (err: unknown): TerrainProductOutcome => ({ ok: false, reason: classifyLoadError(err) === 'stale-chunk' ? chunkFailureText('DEM export') : 'DEM export failed. Try again.' }),
      );
    }
    return this._laneStudioExport(kind === 'contours-png' ? 'png' : 'pdf', srcBtn);
  }

  /**
   * The map sheet PDF or the contour map PNG from the Export mode's terrain
   * lane, run as the Studio product with the Studio's starting intent, so it
   * passes the same permit and carries the same purpose and provenance as a
   * Studio export of the same scan. The PDF opens its dialog; the PNG writes.
   */
  private _laneStudioExport(product: 'pdf' | 'png', srcBtn?: HTMLButtonElement): Promise<TerrainProductOutcome> | TerrainProductOutcome {
    const pending = this._lanePending.get(product);
    if (pending) return pending;
    const result = this._result;
    const ctx = this._contourFrame;
    if (!result || !ctx) return { ok: false, reason: MAP_SHEET_OPEN_STUDIO };
    const btn = srcBtn ?? this._studioExportBtns.get(product);
    if (!btn) return { ok: false, reason: MAP_SHEET_OPEN_STUDIO };
    const before = this._styleSnapshot();
    const run = loadContourStudioMount()
      .then(async ({ defaultContourExport }): Promise<TerrainProductOutcome> => {
        // A newer result or frame landed while the chunk loaded: export nothing
        // for the previous run, and say so.
        if (this._result !== result || this._contourFrame !== ctx) return { ok: false, reason: ANALYSIS_CHANGED };
        const { intent, frame } = defaultContourExport(result, ctx);
        if (product === 'pdf') {
          this._lanePdfTrigger = btn;
          this._lanePdfStyleRestore = before;
        }
        const decision = await this._handleContourStudioExport(product, btn, intent, frame);
        // The dialog takes both when it opens; nothing else may inherit them.
        this._lanePdfTrigger = null;
        this._lanePdfStyleRestore = null;
        if (decision?.ok) return { ok: true };
        this._restoreStyle(before);
        if (!decision) return { ok: false, reason: MAP_SHEET_OPEN_STUDIO };
        return { ok: false, reason: decision.reasons[0] ?? MAP_SHEET_OPEN_STUDIO };
      })
      .catch((err: unknown): TerrainProductOutcome => {
        // eslint-disable-next-line no-console
        console.error('OpenLiDARViewer: contour export from the Export mode could not start.', err);
        return { ok: false, reason: MAP_SHEET_LOAD_FAILED };
      })
      .finally(() => { this._lanePending.delete(product); });
    this._lanePending.set(product, run);
    return run;
  }
  /** The Export mode's press while its chunk loads, per product, so a second press joins it. */
  private readonly _lanePending = new Map<'pdf' | 'png', Promise<TerrainProductOutcome>>();

  private _styleSnapshot(): ContourStyleSnapshot {
    return { style: this._contourStyle, tol: this._contourGeneralizeToleranceCells, mode: this._contourGeneralizeMode };
  }

  private _restoreStyle(s: ContourStyleSnapshot): void {
    this._contourStyle = s.style;
    this._contourGeneralizeToleranceCells = s.tol;
    this._contourGeneralizeMode = s.mode;
  }

  /** Subscribe to result changes (a new result, a cleared one). Returns an unsubscribe. */
  subscribeResult(fn: () => void): () => void {
    this._resultListeners.add(fn);
    return () => { this._resultListeners.delete(fn); };
  }

  currentResultForProvenance(): AnalyseContoursResult | null {
    return this._freshnessBreach() === null ? this._result : null;
  }

  /** The analysed basis of the fresh result, the one the map sheet and DEM package state. */
  currentAnalysedBasis(): AnalysedBasis | null {
    return this.currentResultForProvenance() ? this._contourFrame?.analysedBasis ?? null : null;
  }

  /**
   * The analysed DTM with the frame facts a flow run needs to size its cells,
   * or null when no fresh result is on the panel. Read through the provenance
   * accessor for the same reason an export is: a simulation record names its
   * input, and a stale surface would be named as the current one.
   */
  flowPulseInput(): {
    readonly result: AnalyseContoursResult;
    readonly isGeographic: boolean;
    readonly worldOriginY: number | null;
    readonly worldOriginX: number | null;
    readonly worldOriginZ: number | null;
    readonly wkt: string | null;
    readonly crsName: string | null;
    readonly linearUnit: DxfLinearUnit | null;
    readonly resolvedUnitToMetres: number | null;
    /** Metres per Z unit, or null when the height unit is not known, and whether the scan states one. */
    readonly verticalUnitToMetres: number | null; readonly verticalUnitDeclared: boolean | undefined;
    readonly layerId: string | null;
    readonly filename: string | null;
    readonly sceneUpAxis: 'z' | 'y' | null;
    readonly overlayHost: SceneOverlayHost | null;
    readonly scanPick: FlowScanPickTarget | null;
    /** Probe interpretation level and data basis of the analysed scan, for export provenance. */
    readonly sourceInterpretation: SourceInterpretationRecord;
    readonly exportDigests: TerrainExportDigests;
    readonly isStale: () => boolean;
  } | null {
    const result = this.currentResultForProvenance();
    if (!result) return null;
    const ctx = this._cb.getMapContext?.() ?? {};
    // The SAME freshness question `currentResultForProvenance` already answers
    // for `result` itself — re-asked live, at the moment of a click, rather
    // than cached at open time, so a path or a catchment traced from a stale
    // field is refused instead of drawn as current (§18).
    const scanId = this._resultScanId;
    return {
      result,
      isGeographic: ctx.isGeographic ?? false,
      worldOriginY: ctx.worldOrigin?.y ?? null,
      // Same `worldOrigin` the DEM package and map sheet already use — the X
      // and Z components the export's real corner and the result grid's real
      // elevation readout need.
      worldOriginX: ctx.worldOrigin?.x ?? null,
      worldOriginZ: ctx.worldOrigin?.z ?? null,
      wkt: ctx.wkt ?? null,
      crsName: ctx.resolvedCrsLabel ?? null,
      linearUnit: ctx.linearUnit ?? null,
      resolvedUnitToMetres: ctx.resolvedUnitToMetres ?? null,
      verticalUnitToMetres: ctx.verticalUnitToMetres ?? null, verticalUnitDeclared: ctx.verticalUnitDeclared,
      layerId: scanId,
      filename: this._resultName,
      sceneUpAxis: ctx.sceneUpAxis ?? null,
      overlayHost: this._cb.getDerivedLayerHost?.() ?? null,
      scanPick: this._cb.getScanPickTarget?.() ?? null,
      sourceInterpretation: labSourceInterpretation(this._contourFrame?.analysedBasis, result.dtm.coverageMode),
      exportDigests: () => terrainExportDigests(this._cb, result),
      isStale: () => this._freshnessBreach() !== null || this._resultScanId !== scanId,
    };
  }

  /**
   * The analysed DTM and its horizontal scale for a Terrain Access run, or
   * null when no fresh result is on the panel. Mirrors {@link flowPulseInput}
   * exactly — the same provenance accessor, the same live staleness check,
   * the same geographic-latitude derivation — because both simulations read
   * the identical analysed surface and must agree about what is fresh.
   */
  terrainAccessInput(): {
    readonly dtm: AnalyseContoursResult['dtm'];
    readonly inputCoverage: 'sampled' | undefined;
    readonly scale: { readonly isGeographic: boolean; readonly latitudeDeg: number | null; readonly unitToMetres: number; readonly resolved: boolean };
    readonly verticalScaleResolved: boolean;
    /** The same run's noise-free DSM as an above-ground surface bound to its DTM, or null when the run kept none. */
    readonly dsm: AboveGroundSurface | null;
    readonly worldOriginX: number | null;
    readonly worldOriginY: number | null;
    readonly worldOriginZ: number | null;
    readonly wkt: string | null;
    readonly crsName: string | null;
    readonly linearUnit: DxfLinearUnit | null;
    readonly layerId: string | null;
    readonly filename: string | null;
    readonly sceneUpAxis: 'z' | 'y' | null;
    readonly overlayHost: SceneOverlayHost | null;
    /** Probe interpretation level and data basis of the analysed scan, for export provenance. */
    readonly sourceInterpretation: SourceInterpretationRecord;
    readonly exportDigests: TerrainExportDigests;
    readonly isStale: () => boolean;
  } | null {
    const result = this.currentResultForProvenance();
    if (!result) return null;
    const ctx = this._cb.getMapContext?.() ?? {};
    const scanId = this._resultScanId;
    const dtm = result.dtm; // the held grid itself: Results and the workspace name the surface by it
    const isGeographic = ctx.isGeographic ?? false;
    const worldOriginY = ctx.worldOrigin?.y ?? null;
    const latitudeDeg = isGeographic && worldOriginY != null
      ? worldOriginY + dtm.originH2 + (dtm.rows / 2) * dtm.cellSizeM
      : null;
    const latitudeKnown = latitudeDeg != null && Number.isFinite(latitudeDeg);
    return {
      dtm, inputCoverage: labInputCoverageOf(dtm, this._contourFrame?.analysedBasis),
      scale: {
        isGeographic,
        latitudeDeg: latitudeKnown ? latitudeDeg : null,
        unitToMetres: ctx.resolvedUnitToMetres ?? 1,
        resolved: result.horizontalScaleResolved && (!isGeographic || latitudeKnown),
      },
      verticalScaleResolved: result.verticalScaleResolved,
      dsm: aboveGroundSurfaceFromAnalysis(dtm, result.surface?.obstructionGrid ?? result.surface?.dsmGrid, result.surface?.obstructionBasis),
      // Same load-time recentring origin the DEM package and Flow Pulse's
      // result grid already read, for the elevation readout's real z and the
      // export package's real corner.
      worldOriginX: ctx.worldOrigin?.x ?? null,
      worldOriginY,
      worldOriginZ: ctx.worldOrigin?.z ?? null,
      wkt: ctx.wkt ?? null,
      crsName: ctx.resolvedCrsLabel ?? null,
      linearUnit: ctx.linearUnit ?? null,
      layerId: scanId,
      filename: this._resultName,
      sceneUpAxis: ctx.sceneUpAxis ?? null,
      overlayHost: this._cb.getDerivedLayerHost?.() ?? null,
      sourceInterpretation: labSourceInterpretation(this._contourFrame?.analysedBasis, result.dtm.coverageMode),
      exportDigests: () => terrainExportDigests(this._cb, result),
      isStale: () => this._freshnessBreach() !== null || this._resultScanId !== scanId,
    };
  }

  /** Re-render from a fresh analysis result (or clear when null). */
  update(
    result: AnalyseContoursResult | null,
    /**
     * The dataset and frame the COMPUTATION ran under, supplied by the runner.
     *
     * Reading these from live state at land time was wrong: a CRS change while
     * the core ran off-thread meant the result was computed under one revision
     * and stamped with the next, so the freshness gate passed a result whose
     * frame the app had already replaced. Omitted by callers with no computation
     * behind them, which fall back to live state as before.
     */
    computed?: { readonly targetId: string | null; readonly crsRevision: number; readonly clipKey?: string; readonly sourceEpochs?: Readonly<Record<string, number>> },
  ): void {
    this._result = result;
    // Bind the result to the scan it was computed on. The runner only lands a
    // result while its own dataset guard still holds, so the active id here IS
    // the id the analysis ran against.
    this._resultScanId = result ? computed?.targetId ?? this._cb.getActiveScanId?.() ?? null : null;
    this._resultName = result ? this._cb.getExportBasename?.() ?? null : null;
    // Mint the freshness stamp with the result. Scan identity alone let an
    // edited classification or a changed CRS through behind a caveat.
    this._resultStamp = result
      ? {
          targetId: this._resultScanId,
          classificationEpoch: this._cb.activeClassificationEpoch?.() ?? 0,
          crsRevision: computed?.crsRevision ?? this._cb.crsRevision?.() ?? 0,
          coverageMode: result.dtm.coverageMode,
          ...(computed?.clipKey !== undefined ? { clipKey: computed.clipKey } : {}), sourceEpochs: computed?.sourceEpochs, ...classCodeStamp(computed?.sourceEpochs, this._cb),
        }
      : null;
    // Any update supersedes a pending staleness caveat: a fresh result was
    // computed against the edited classes, and a clear removes the result
    // the caveat was about.
    this.setStaleNotice(null);
    this._foreignHeld = null;
    this._whySlot.hidden = false;
    const has = !!result;
    this._status.style.display = has ? 'none' : '';
    this._resultsRegion.style.display = has ? '' : 'none';
    this._contoursEmpty.hidden = has;
    // Once results exist the button is a quiet "Re-run", not the loud
    // primary action — visual weight follows importance.
    this._runBtn.textContent = this._runLabel();
    this._runBtn.classList.toggle('is-rerun', has);
    if (!has) {
      // No result: clear the launcher and re-hide the deliverable so a stale
      // contour export UI can never linger after the scan is cleared. Bumping
      // the token cancels any in-flight lazy launcher mount.
      this._contourToken++;
      this._contourLauncher.replaceChildren();
      this._contourDeliverable.classList.add('olv-hidden');
      // Put the resting prompt and the enabled button back. The status line is
      // shown again just above, so leaving the last run's text there surfaced
      // "Analysing…" on a panel with no scan; and `setBusy` is the only other
      // writer of `disabled`, so a run that never reached its release left the
      // control dead for the session.
      this._status.textContent = IDLE_STATUS;
      clearBusyScan(this._readinessRow);
      this._runBtn.disabled = false;
      this._busy = false;
      // Drop the map tiles too: they hold the cleared result.
      this._renderSurface();
      this._notifyResult();
      return;
    }
    this._renderFitness();
    this._renderAssessment();
    this._renderScore();
    this._renderReadiness();
    this._renderRecommend();
    this._renderQualityReasons();
    this._renderValidation();
    this._renderSurface();
    this._renderBody();
    this._renderExportGate(); this._inspection.refresh();
    this._notifyResult();
  }

  private _notifyResult(): void {
    for (const fn of [...this._resultListeners]) {
      try { fn(); } catch { /* a reader never breaks the panel */ }
    }
  }

  /**
   * Supply the reference-frame facts (from the terrain runner, which owns the
   * CRS service) and (re)mount the Contour Studio launcher. The launcher, its
   * state adapter, and its strings live behind a lazy chunk (v0.5.9 §26.1), so
   * this kicks off a dynamic import and mounts the result asynchronously; a
   * monotonic token drops a stale mount if the scan changed meanwhile.
   *
   * The launcher replaces the always-visible contour export section: the export
   * controls stay hidden in `_contourDeliverable` until the user clicks the
   * launcher's action. `null` (or no current result) clears the launcher.
   * Honesty-first: label + enabled state come from the computed launch state.
   */
  /**
   * Show (or clear) the controls for the CONTOURS derived layer drawn in the 3D
   * scene. Passing null hides the group — there is no layer to drive, so an
   * inert control would imply one exists.
   *
   * The panel owns no layer state: every control reports the user's intent and
   * re-reads what the service actually applied, so the record stays the single
   * source of truth and the UI can never drift from what is drawn.
   */
  /**
   * Mount the generic derived-layers list (the runner builds it against the
   * shared store). Idempotent: a second call replaces the mounted element, so a
   * re-init cannot stack two lists.
   */
  setDerivedLayersList(element: HTMLElement): void {
    this._derivedLayersHost.replaceChildren(element);
  }

  /**
   * Mount (or clear) the Dataset Story card, built by the host from the
   * canonical story inputs. The card is a collapsible section at the top of the
   * panel rather than a modal, so the fitness read stays available beside the
   * work instead of interrupting it; it starts collapsed so a panel the user
   * opened to run an analysis still leads with the run control.
   *
   * Idempotent: a second call replaces the mounted card, so a re-render cannot
   * stack two stories. Passing null removes the section entirely, because an
   * empty story frame would imply facts that are not there.
   */
  setDatasetStory(element: HTMLElement | null): void {
    this._storyKey = this._storyKeyNow(); this.syncForeignScan(); // the story reads the stale fact that stands now and the active scan, which the result body follows
    this._refreshRangeLauncher(); this._refreshFeatureLauncher(); // so do these, which a layer switch reaches only through here
    if (!element) {
      this._datasetStoryHost.replaceChildren();
      return;
    }
    const open = this._datasetStoryOpen;
    const section = collapsibleSection('Dataset Story', element, { open });
    // Remember the disclosure across re-renders, so a story that refreshes on a
    // new run does not close itself under a reader who had opened it.
    section.addEventListener('toggle', () => { this._datasetStoryOpen = section.open; });
    this._datasetStoryHost.replaceChildren(section);
  }

  /** Follow a visibility change made from another control (the Created layers list). */
  syncContourVisible(visible: boolean): void {
    this._contourVisibleLate = visible;
    this._contourCard?.syncVisible(visible);
  }

  /** Show the Contours in 3D card for a drawn layer, or remove it with `null`. */
  setContourLayerControls(controls: ContourLayerControls | null): void {
    const host = this._contourLayerControls;
    const token = ++this._contourCardToken; // a newer call supersedes a pending mount
    host.replaceChildren();
    this._contourCard = null;
    this._contourVisibleLate = null;
    if (!controls) {
      host.classList.add('olv-hidden');
      return;
    }
    void loadContourLayerCard()
      .then((m) => {
        if (token !== this._contourCardToken) return;
        host.classList.remove('olv-hidden');
        this._contourCard = m.mountContourLayerCard(host, controls, PARTIAL_STREAM_REASON);
        // A change made from the Created layers list while the card loaded.
        if (this._contourVisibleLate !== null) this._contourCard.syncVisible(this._contourVisibleLate);
      })
      .catch(() => {
        if (token !== this._contourCardToken) return;
        host.classList.remove('olv-hidden');
        host.replaceChildren(chunkFailureNote({
          key: 'contour-layer-card',
          what: 'The Contours in 3D controls',
          retry: () => this.setContourLayerControls(controls),
        }));
      });
  }

  setContourFrame(ctx: LaunchFrameContext | null): void {
    const token = ++this._contourToken; // any new call supersedes a pending mount
    this._contourFrame = ctx; this._surfaceTiles.demNoise.setClassOrigin(ctx?.classOrigin ?? null);
    // The assessment's Scan scope reads the frame's coverage, and the frame
    // usually lands after the result, so it is redrawn with the other rows.
    if (this._result) { this._renderFitness(); this._renderAssessment(); this._renderValidation(); this._renderExportGate(); }
    this._contourLauncher.replaceChildren();
    // Always re-hide first: opening the deliverable is an explicit user action,
    // and a fresh frame must not leak the previous scan's open panel.
    this._contourDeliverable.classList.add('olv-hidden');
    const result = this._result;
    if (!ctx || !result) return;
    void loadContourStudioMount()
      .then((m) => {
        // Drop if a newer frame/result landed while the chunk loaded.
        if (token !== this._contourToken || this._result !== result) return;
        m.mountContourStudio({
          result,
          ctx,
          launcherHost: this._contourLauncher,
          deliverableHost: this._contourDeliverable,
          claimNote: this._demNote,
          demOptions: this._demOptions,
          lonLatRefused: lonLatRefusedFor(this._cb.getMapContext?.()),
          onLaunch: () => this._contourDeliverable.classList.remove('olv-hidden'),
          onExport: (product, btn, intent, frame) =>
            this._handleContourStudioExport(product, btn, intent, frame, true),
        });
      })
      .catch(() => {
        // The status line above reads as complete, so the missing exports are said here.
        if (token !== this._contourToken || this._result !== result) return;
        this._contourLauncher.replaceChildren(chunkFailureNote({
          key: 'contour-studio',
          what: 'Contour Studio',
          firstText: 'Contour Studio could not load, so contour exports are unavailable. Your results are kept.',
          retry: () => this.setContourFrame(ctx),
        }));
      });
  }

  /**
   * Run the real, honesty-gated exporter behind a Contour Studio export product.
   * The Studio workspace owns the visible premium export section; each product
   * routes to the SAME exporter the panel uses, so every guard (blocked-export
   * refusal), provenance stamp and unit handling is reused — no export logic is
   * duplicated. `srcBtn` (the clicked Studio button) shows the busy state, so a
   * long export reads as in-progress on the button the user actually pressed.
   */
  private _handleContourStudioExport(
    product: ContourStudioExportProduct,
    srcBtn: HTMLButtonElement,
    intent: ContourExportIntent,
    frame: ContourExportFrameFacts,
    sayLoadFailure = false,
  ): Promise<ContourExportDecision | null> {
    // The export orchestration (permit gate, dispatch, busy/blocked state) lives
    // in ContourExportAdapter, loaded LAZILY: the permit resolver pulls the
    // evidence registry, so keeping it out of the eager panel holds that whole
    // chain out of the startup shell (§26.1). The Studio is already lazy, so the
    // chunk is loadable by the time a user can click an export.
    return loadContourExportAdapter()
      .then(({ ContourExportAdapter }) => {
        if (!this._contourExportAdapter) {
          const host: ContourExportHost = {
            setContourStyle: (style, generalizeToleranceCells, generalizeMode) => {
              this._contourStyle = style;
              this._contourGeneralizeToleranceCells = generalizeToleranceCells;
              this._contourGeneralizeMode = generalizeMode;
            },
            exportVector: (fmt, opts) => this._exportContourFormat(fmt, undefined, opts),
            openMapPdf: (permit, intent) => {
              this._contourPdfPermit = permit;
              // Stash the purpose deliverable facts so the async map-sheet build
              // documents the chosen purpose (presentation only; the permit is
              // the sole gate). Field-compatible with MapSheetPurpose.
              this._contourPdfPurpose = intent.deliverable;
              // What the backing button's click does, without the click: the
              // dialog returns focus to the button actually pressed.
              const backing = this._studioExportBtns.get('pdf');
              if (backing && !backing.disabled) this._openMapPdfDialog(this._lanePdfTrigger ?? backing);
            },
            exportDemPackage: (stamp) => this._exportDemPackage(this._demButton, stamp),
            exportCompletePackage: (permit, intent) => this._exportCompletePackage(permit, intent),
            exportTerrainReport: (stamp) => this._exportTerrainReport(this._reportButton, stamp),
          };
          this._contourExportAdapter = new ContourExportAdapter(host);
        }
        return this._contourExportAdapter.handle(product, srcBtn, intent, frame);
      })
      .catch((err: unknown) => {
        // The lane's caller has a hint of its own for a null; the Studio button has none.
        console.error('OpenLiDARViewer: contour export did not run.', err);
        if (sayLoadFailure && classifyLoadError(err) === 'stale-chunk') reportChunkFailure('Contour export');
        return null;
      });
  }
  private _contourExportAdapter: ContourExportAdapter | null = null;

  /**
   * Composite terrain quality score — a single 0–100 number with its band and
   * a quiet weighted breakdown of the six signals it draws on. Sits above the
   * verdict chips: a glance-level summary, with the gate deciding export.
   */
  /**
   * The single top-level verdict (Good / Preview /
   * Limited / Blocked), sitting above every detailed metric so a non-specialist
   * reads the bottom line first: status + folded score, why, what it is good
   * for, what to be cautious about, what it is NOT for, and the real supporting
   * metrics behind it (each colour-coded by its own rating).
   */
  private _renderAssessment(): void {
    this._assessmentRow.replaceChildren();
    this._whySlot.replaceChildren();
    if (!this._result) return;
    const a = assessmentOnBasis(terrainAssessment(this._result), this._contourFrame?.analysedBasis, this._result.dtm.coverageMode);
    const tier = a.status.toLowerCase(); // good | preview | limited | blocked
    this._assessmentRow.className = `olv-analyse-assessment is-${tier}`;

    // The surface-quality verdict + score + per-dimension breakdown now lead the
    // panel in the Data Fitness scorecard (_renderFitness) — the single
    // authoritative headline. This assessment block no longer repeats that hero;
    // it carries only the things the scorecard doesn't: the Export-readiness
    // axis, the per-deliverable Terrain Products list, the "Why?" causes, and the
    // full metric breakdown. (The exact 0–100 score stays reachable in the
    // collapsed Details disclosure below.)

    // EXPORT READINESS is the SECOND, distinct axis — surface quality gated by
    // a known CRS + vertical datum. Rendered on its own line with its reason so
    // a datum-less but clean scan reads "Surface quality: Good · Export
    // readiness: Preview — vertical datum unknown". Colour reuses the rating
    // tokens (good / moderate / blocked), never a new hardcoded colour.
    const shown = { tier: a.exportReadiness, reason: a.exportReason };
    let exportTier: 'good' | 'blocked' | 'preview';
    if (shown.tier === 'Ready') {
      exportTier = 'good';
    } else if (shown.tier === 'Blocked') {
      exportTier = 'blocked';
    } else {
      exportTier = 'preview';
    }
    const exportLine = el('div', { className: `olv-analyse-assess-export is-${exportTier}` });
    exportLine.append(
      el('span', { className: 'olv-analyse-assess-export-label', text: 'Export readiness' }),
      el('span', { className: 'olv-analyse-assess-export-verdict', text: shown.tier }),
    );
    if (shown.reason) {
      exportLine.append(
        el('span', { className: 'olv-analyse-assess-export-reason', text: `(${shown.reason})` }),
      );
    }
    this._assessmentRow.append(exportLine);

    // Terrain Products (v0.4.5) — the per-deliverable status list the user
    // reads first: one row per product, Ready ✓ / Preview ⚠ / Blocked ✕ with
    // its one-line reason. A pure VIEW over the same graded workflow rows —
    // `terrainProducts` renames the grades and selects assessment-minted
    // reason strings, minting nothing — so the list can never disagree with
    // the checklist below it. The full "Recommended workflow" checklist stays
    // available, collapsed, for anyone who wants the verb-level detail.
    const workflows = recommendedWorkflows(a, this._result.quality, {
      linesDrawn: this._result.model.features.length > 0,
    });
    // Pass the verdict reason so products held back by that SAME surface reason
    // don't repeat it on every row (it is already shown once on the verdict);
    // only a product-specific reason renders, and then collapsed behind a toggle.
    this._assessmentRow.append(renderTerrainProducts(terrainProducts(a, workflows), a.reason));
    const workflowDetail = el('details', { className: 'olv-analyse-workflow-details' });
    workflowDetail.append(
      el('summary', {
        className: 'olv-analyse-workflow-details-summary',
        text: 'Workflow detail',
      }),
      renderWorkflowCard(workflows),
    );
    this._assessmentRow.append(workflowDetail);

    // Why? — what's holding this back. Shown only when the surface is not
    // fully-good (Surface Quality below Good, or Export Readiness below Ready):
    // a collapsed details with the honest causes (each with its figure) AND the
    // concrete fixes. When everything is green there is nothing to explain, so
    // the helper returns null and we render nothing.
    const notFullyGood = a.status !== 'Good' || a.exportReadiness !== 'Ready';
    if (notFullyGood) {
      // One disclosure: the host's, when it has one, else the panel's own.
      const limitations = explainLimitations(this._result, { localFrameName: this._result.dtm?.localFrameName });
      const why = this._whyHosted ? renderWhyLists(limitations) : renderWhyDetails(limitations);
      if (why) (this._whyHosted ? this._whySlot : this._assessmentRow).append(why);
    }

    // Supporting metrics — each metric is a pill whose colour comes from its own
    // honest rating (good / fair / poor / unknown), never from the overall
    // status, so a single weak signal stays visible at a glance.
    //
    // DENSITY REDUCTION: instead of one flat 9-pill
    // pile, the chips are tiered. A small PRIMARY row of the 2–3 decisive chips
    // (DTM quality + Coverage + the worst-rated remaining signal) is ALWAYS
    // visible; the FULL nine, grouped into Coverage / Surface / Accuracy /
    // Georef clusters, live in an "All metrics" <details> that defaults
    // collapsed (see _syncMetricsDisclosure).
    // Nothing is hidden from a trust decision — the verdict, export readiness,
    // terrain products and the "Why?" causes all stay always-visible above this;
    // only the full numeric breakdown is tiered behind one keyboard-accessible
    // disclosure, with the headline numbers promoted into the primary row.
    // A display sample or a truncated file is not a full read, whatever the grid's extent says.
    const basis = this._contourFrame?.analysedBasis;
    const scope = scanScopeOf(basis);
    const metrics = scopeForSampledBasis(a.supportingMetrics, scope !== null, scope ?? undefined,
      isSampledBasis(basis) || this._result.dtm.coverageMode === 'sampled');
    const [primary, stats] = this._renderAssessMetrics(metrics);
    this._assessmentRow.append(primary, stats);

    // Derived complexity: one block, visible at rest. The plain result and its
    // density-reliability caveat lead; the VRM / TPI statistics (window, radius,
    // confidence), as the analysis chunk formatted them, sit in a closed
    // disclosure under it.
    const cx = this._result.complexity;
    if (cx?.band) {
      const block = el('div', { className: 'olv-analyse-derived' });
      block.append(el('div', { className: 'olv-analyse-derived-value', text: `Derived complexity: ${cx.bandLabel}.` }));
      const caveat = cx.warnings.find((w) => w.includes('reliability threshold'));
      if (caveat) block.append(el('div', { className: 'olv-caveat olv-analyse-derived-caveat', text: caveat }));
      const figures = el('details', { className: 'olv-analyse-derived-stats' });
      figures.append(
        el('summary', { className: 'olv-analyse-assess-metrics-summary', text: 'Complexity statistics' }),
        this._hint(el('div', { className: 'olv-analyse-derived-detail', text: cx.detail }),
          'Confidence (0 to 100) is confidence in the complexity class.'),
      );
      block.append(figures);
      this._assessmentRow.append(block);
    }
  }

  /**
   * Render the supporting-metrics block: an always-visible primary row of the
   * decisive chips plus a grouped, collapsible "All metrics" disclosure holding
   * the full nine in Coverage / Surface / Accuracy / Georef clusters. Pure DOM
   * grouping — every chip the assessment minted is still present and reachable;
   * the disclosure only tiers the full set behind a default-collapsed expander
   * so the panel reads less dense at a glance. Returns the primary row and the
   * disclosure as siblings, so the primary row is never inside a closed details.
   */
  private _renderAssessMetrics(metrics: ReadonlyArray<SupportingMetric>): [HTMLElement, HTMLElement] {
    // Surface model stats are secondary to the verdict and the products, so the
    // whole block sits behind one disclosure; the chips are all still here.
    const wrap = el('details', { className: 'olv-analyse-assess-metricwrap' });
    wrap.append(el('summary', { className: 'olv-analyse-assess-metrics-summary', text: 'Surface model stats' }));
    const byLabel = new Map(metrics.map((m) => [m.label, m] as const));

    const pill = (m: SupportingMetric): HTMLElement => {
      const p = el('div', { className: `olv-analyse-assess-metric is-${m.rating}` });
      p.append(
        el('span', { className: 'olv-analyse-assess-metric-label', text: pillLabel(m.label, this._result?.cellStatusTally?.domain === 'selection') }),
        el('span', { className: 'olv-analyse-assess-metric-value', text: m.value }),
      );
      const tip = PILL_TIP[m.label];
      return tip ? this._hint(p, tip) : p;
    };

    // ── PRIMARY (always visible): the decisive few ────────────────────────
    // DTM quality is the headline number; Coverage frames everything else. The
    // third slot is the single most concerning remaining signal — the worst-
    // rated chip among the rest (poor > fair > unknown > good) — so whatever is
    // actually dragging this surface down is never buried behind the disclosure.
    const ratingRank: Record<SupportingMetric['rating'], number> = {
      poor: 0,
      fair: 1,
      unknown: 2,
      good: 3,
    };
    const primaryLabels = new Set(['DTM quality', 'Scan scope']);
    const rest = metrics.filter((m) => !primaryLabels.has(m.label));
    const worst = rest
      .slice()
      .sort((x, y) => ratingRank[x.rating] - ratingRank[y.rating])[0];
    if (worst) primaryLabels.add(worst.label);
    const primary = el('div', { className: 'olv-analyse-assess-metrics is-primary' });
    for (const label of ['DTM quality', 'Scan scope', worst?.label]) {
      const m = label ? byLabel.get(label) : undefined;
      if (m) primary.append(pill(m));
    }
    // The row is returned beside the disclosure, not inside it, so it renders
    // at rest.

    // ── ALL METRICS (grouped, progressive disclosure) ─────────────────────
    // Four meaningful clusters instead of a flat pile. Demote the Georef cluster
    // header note when both georef chips read "unknown" (not informative beyond
    // the export-readiness line already shown above) — the chips still render,
    // just flagged so the always-"unknown" pair never masquerades as signal.
    const clusters: Array<{ name: string; labels: string[] }> = [
      { name: 'Coverage', labels: ['Scan scope', 'Empty cells', 'Interpolation'] },
      { name: 'Surface', labels: ['Ground density', 'DTM quality', 'Boundary share'] },
      { name: 'Accuracy', labels: ['Vertical RMSE'] },
      { name: 'Georef', labels: ['CRS', 'Vertical datum'] },
    ];
    const details = el('details', { className: 'olv-analyse-assess-metrics-all' });
    details.append(
      el('summary', {
        className: 'olv-analyse-assess-metrics-summary',
        text: 'All metrics',
      }),
    );
    // The chips already in the primary row above are not repeated here.
    for (const cluster of clusters) {
      const present = cluster.labels
        .filter((l) => !primaryLabels.has(l))
        .map((l) => byLabel.get(l))
        .filter((m): m is SupportingMetric => m != null);
      if (present.length === 0) continue;
      const allUnknown = present.every((m) => m.rating === 'unknown');
      const group = el('div', {
        className: `olv-analyse-assess-metricgroup${allUnknown ? ' is-uninformative' : ''}`,
      });
      group.append(
        el('div', { className: 'olv-analyse-assess-metricgroup-name', text: cluster.name }),
      );
      const row = el('div', { className: 'olv-analyse-assess-metrics' });
      for (const m of present) row.append(pill(m));
      group.append(row);
      details.append(group);
    }
    // Collapsed by default (see _syncMetricsDisclosure); every chip stays in the DOM.
    this._syncMetricsDisclosure(details);
    wrap.append(details);
    return [primary, wrap];
  }

  /**
   * The deep "All metrics" disclosure (Coverage / Surface / Accuracy / Georef
   * clusters) defaults COLLAPSED — the decisive chips above it (DTM quality,
   * Coverage, Interpolation) carry the headline, so first-glance load stays low
   * and the full breakdown is one click away. Honesty-first: nothing is removed
   * from the DOM, only the default open-state, so every chip stays reachable.
   */
  private _syncMetricsDisclosure(details: HTMLDetailsElement): void {
    details.open = false;
  }

  private _renderScore(): void {
    this._scoreRow.replaceChildren();
    const qs = this._result?.qualityScore;
    if (!qs) return;
    // Honesty parity with the headline verdict: when the assessment tier is
    // `preview` (score computed on a partial / coarse streaming sample), this
    // DETAILS number is provisional too. Mark it with the same tilde the
    // verdict uses and tag the band "· preview" so the expanded breakdown can
    // never read as a settled, full-cloud grade while the hero above it says
    // "Preview · ~54/100". A non-preview score keeps the exact number.
    const isPreview = terrainAssessment(this._result!).status.toLowerCase() === 'preview';
    const approx = isPreview ? '~' : '';
    // The single fitness verdict (Good / Preview / Limited / Blocked) lives in the
    // hero above. This breakdown must NOT assert a second, competing adjective:
    // the 0–100 band ("good" ≥60) and the gate-driven fitness status judge
    // different things, so stamping "good" next to a "Limited" hero reads as a
    // contradiction on the same number. Label this neutrally as the composite
    // score; the tier still drives the colour, and the preview tilde is kept.
    const bandText = isPreview ? 'Composite score · preview' : 'Composite score';
    const head = el('div', { className: 'olv-analyse-score-head' });
    head.append(
      el('span', { className: `olv-analyse-score-num is-${qs.band}`, text: `${approx}${qs.score}` }),
      el('span', { className: 'olv-analyse-score-of', text: '/ 100' }),
      el('span', { className: `olv-analyse-score-band is-${qs.band}`, text: bandText }),
    );
    if (isPreview) {
      head.title = this._result!.dtm.coverageMode === 'resident-only'
        ? 'Provisional: scored on the streamed-in part so far. Let the full cloud stream in, then re-run for a settled score.'
        : 'Provisional: scored on a preview-grade surface. Re-run on the full cloud for a settled score.';
    }
    this._scoreRow.append(head);
    // The six weighted COMPONENTS (Coverage / Confidence / Validation / Density /
    // Edge / Ground) are the same axes the Data Fitness scorecard above already
    // shows as plain-language traffic-light rows — so the bar breakdown is no
    // longer rendered here. This drill-down keeps only the single composite
    // number; the scorecard owns the per-dimension view.
  }

  /**
   * Surface models — above-ground height (DSM − DTM), slope distribution, and
   * a north-up hillshade preview the user can export as a PNG.
   */
  /**
   * Re-render the surface tiles in place — used when the app-wide colourblind-
   * safe palette toggles, so the coverage tile swaps between the green/yellow/red
   * ramp and its Cividis twin without a re-analysis. No-op with no result;
   * leaves staleness, scan binding and the run button untouched (unlike update).
   */
  refreshForPalette(): void {
    if (this._result) this._renderSurface();
  }

  private _renderSurface(): void {
    // Drop any frame the previous relief tile queued: the tile it would paint
    // is about to be detached by replaceChildren().
    this._reliefRepaintCancel?.();
    this._reliefRepaintCancel = null;
    this._surfaceRow.replaceChildren();
    const r = this._result;
    if (!r?.surface) {
      this._surfaceTiles.clear();
      return;
    }
    const mounted = this._surfaceTiles.render(r);
    this._surfaceRow.append(...mounted.elements);
    this._reliefRepaintCancel = mounted.cancelRepaint;
  }

  /** Reflect whether the confidence overlay is currently active on the toggle
   *  button — label flips to "Show original colour" and a pressed state shows.
   *  Called by the host when the overlay is toggled (here or via COLOR BY). */
  setConfidenceColorActive(active: boolean): void {
    this._confidenceColorActive = active;
    this._applyConfidenceColorLabel();
  }

  private _applyConfidenceColorLabel(): void {
    const btn = this._confidenceColorBtn;
    if (!btn) return;
    btn.textContent = this._confidenceColorActive
      ? 'Show original colour'
      : 'Colour 3D by confidence';
    btn.classList.toggle('olv-chip-active', this._confidenceColorActive);
    btn.setAttribute('aria-pressed', this._confidenceColorActive ? 'true' : 'false');
  }

  private _renderReadiness(): void {
    this._readinessRow.replaceChildren();
    if (!this._result) return;
    // Thread the source vertical-unit scale so the contour-readiness value /
    // relief carry the CRS's real unit (or an honest "unverified") instead of a
    // hard-coded metre.
    const readiness = computeTerrainReadiness(this._result, {
      verticalUnitToMetres: this._cb.getMapContext?.()?.verticalUnitToMetres,
    });
    for (const ind of [
      readiness.groundConfidence,
      readiness.dtmQuality,
      readiness.contourReadiness,
    ]) {
      this._readinessRow.append(this._readinessCard(ind));
    }
  }

  private _readinessCard(ind: ReadinessIndicator): HTMLElement {
    const card = el('div', { className: `olv-analyse-ready is-${ind.rating}` });

    // Right column: a big tabular figure with the unit set as a subscript,
    // and a colour-coded rating pill (the rating word stays for colourblind
    // safety, no longer relying on hue alone). A long, word-y unit is demoted
    // off the narrow subscript and onto the detail line (see readinessCardParts).
    const { num, unitText, detailText } = readinessCardParts(ind.value, ind.detail);

    // Left column: label over the supporting line.
    const main = el('div', { className: 'olv-analyse-ready-main' });
    main.append(
      el('div', { className: 'olv-analyse-ready-label', text: ind.label }),
      el('div', { className: 'olv-analyse-ready-detail', text: detailText }),
    );

    const figure = el('div', {
      className: `olv-analyse-ready-figure${/\d/.exec(num) ? '' : ' is-text'}`,
    });
    figure.append(el('span', { className: 'olv-analyse-ready-value', text: num }));
    if (unitText) figure.append(el('span', { className: 'olv-analyse-ready-unit', text: unitText }));

    const side = el('div', { className: 'olv-analyse-ready-side' });
    side.append(
      figure,
      el('span', {
        className: 'olv-analyse-ready-rating',
        text: ind.rating === 'unavailable' ? 'N/A' : ind.rating,
      }),
    );

    card.append(main, side);
    return card;
  }

  setVisible(on: boolean): void {
    // Hiding the panel mid-drag: drop any queued relief repaint so it can't
    // fire against a tile that's no longer on screen.
    if (!on) {
      this._reliefRepaintCancel?.();
      this._reliefRepaintCancel = null;
    }
    this.element.style.display = on ? '' : 'none';
  }

  /** Whether the panel is currently shown (not display:none). */
  isVisible(): boolean {
    return this.element.style.display !== 'none';
  }

  /**
   * Programmatically expand the panel out of its collapsed-chip state. The
   * panel is constructed collapsed (it earns its height only once the user
   * wants terrain), but when the host routes here by FORCING terrain over a
   * non-terrain detection it must expand — otherwise the busy state, the
   * result, and the "Treat as" control (the way back to the Space/Object
   * panel) are all hidden under the chip and the hand-off reads as the panel
   * simply shutting down.
   */
  expand(): void {
    this.element.classList.remove('olv-collapsed');
  }

  /**
   * Story-relevant facts from the CURRENT terrain assessment — the surface tier,
   * the per-product Ready/Preview/Blocked grades, and the AUTHORITATIVE
   * georeferencing knowledge (the same `quality.crsKnown` / `quality.datumKnown`
   * the panel's own CRS / Datum chips render) — for the Dataset Story / Export
   * Health synthesis. Returns null when no analysis has run, or when the run
   * was built on another scan, so the story degrades to "not yet analysed"
   * rather than fabricating a verdict, and the caller falls back to the active
   * scan's own resolved CRS for georef.
   */
  storyFacts(): {
    surfaceTier: FitnessTier;
    products: StoryProduct[];
    /** Left out when the coordinate system changed since the run: the caller then reads the one in force. */
    crsKnown?: boolean;
    datumKnown?: boolean;
    dataAreaM2?: number; dataAreaScanCount?: number; // the scans that data area covers, from the run's own basis
    exportReadiness: 'Ready' | 'Preview' | 'Blocked';
    basisNote?: string; basisHold?: BasisHold; basisImported?: true; basisTruncatedScans?: readonly string[]; // what part of the scan the basis read; the truncated scans the run read, by name
    staleNote?: string; noContourReason?: string; // why a current run drew no contour lines
    verdictNote?: string; // the terrain verdict's cause as the panel states it: SMRF ground, the source coordinate step, or the gate's own Preview cause
    sourceStepCap?: true; // the step of 32-bit source coordinates caps the surface at Preview
    runCoverage: AnalyseContoursResult['dtm']['coverageMode'];
  } | null {
    if (!this._result || this.runIsForOtherScan()) return null;
    const breach = this._freshnessBreach(); // a stale run's exports are refused, so the review must not call it ready
    const raw = terrainAssessment(this._result);
    const a = assessmentOnBasis(raw, this._contourFrame?.analysedBasis, this._result.dtm.coverageMode);
    const workflows = recommendedWorkflows(a, this._result.quality, {
      linesDrawn: this._result.model.features.length > 0,
    });
    const products: StoryProduct[] = terrainProducts(a, workflows).map((p) => {
      let status: StoryProduct['status'];
      if (p.status === 'ready') {
        status = 'Ready';
      } else if (p.status === 'preview') {
        status = 'Preview';
      } else {
        status = 'Blocked';
      }
      return { label: p.label, status };
    });
    const tier: FitnessTier =
      a.status === 'Good' || a.status === 'Preview' || a.status === 'Limited' || a.status === 'Blocked'
        ? a.status
        : 'Unknown';
    return {
      surfaceTier: tier,
      products,
      // The readiness the panel shows, so the Export tab cannot call it export-ready.
      exportReadiness: breach !== null ? 'Blocked' : a.exportReadiness,
      ...(breach !== null ? { staleNote: FRESHNESS_STANDING[breach] } : ((n) => (n ? { noContourReason: n } : {}))(noLinesReason(this._result))), ...(a.exportReadiness !== raw.exportReadiness ? { basisNote: a.exportReason, basisHold: basisHoldOf(this._contourFrame?.analysedBasis) } : ((h) => (h === 'area' || h === 'clip' ? { basisHold: h } : {}))(basisHoldOf(this._contourFrame?.analysedBasis))), ...(this._contourFrame?.analysedBasis?.area?.imported ? { basisImported: true as const } : {}), // why a stale run's exports wait; the sample note apart; a drawn area or clip box is named on any grade
      basisTruncatedScans: truncatedScanNames(Object.keys(this._resultStamp?.sourceEpochs ?? {}).map((id) => this._cb.getFeatureCloud?.(id))), // a scan closed since the run is not named
      // A run on part of a stream stays a streaming preview after the rest arrives.
      runCoverage: this._result.dtm.coverageMode,
      ...(this._result.execution?.ground.source === 'smrf'
        ? { verdictNote: GROUND_FROM_SMRF_NOTE }
        : a.status === 'Preview' && this._result.quality.readiness === 'previewOnly' && a.reason.startsWith('Preview only: ') ? { verdictNote: a.reason }
        : a.status === 'Preview' && this._result.sourceStep ? { verdictNote: sourceStepNote(this._result.sourceStep) } : {}),
      ...(a.status === 'Preview' && this._result.sourceStep ? { sourceStepCap: true as const } : {}),
      ...(frameMovedSince(this._resultStamp, this._cb.crsRevision?.() ?? 0) ? {} : { crsKnown: !!this._result.quality.crsKnown, datumKnown: !!this._result.quality.datumKnown }), // the frame in force, also when another stale fact is named first
      // The area the data covers: the grid's covered cells times the cell area,
      // stated only on a projected frame whose unit resolved (degree cells are not square).
      ...((m) => (m?.resolvedUnitToMetres != null && !m.isGeographic && this._result.horizontalScaleResolved
        ? { dataAreaM2: this._result.cellMetrics.footprintCellCount * (this._result.dtm.cellSizeM * m.resolvedUnitToMetres) ** 2, dataAreaScanCount: this._contourFrame?.analysedBasis?.scanCount }
        : {}))(this._cb.getMapContext?.()),
    };
  }

  /** Reflect the host's override + the effective route in the "Treat as"
   *  control, so the terrain panel can also force Object / Interior / Auto.
   *  `disabled` greys out segments detection has ruled out, with reasons. */
  setScanType(
    override: ScanTypeOverride,
    effective: SpaceKind | null,
    disabled?: ScanTypeDisabledReasons,
    detectionCommitted?: boolean,
  ): void {
    this._scanTypeControl.set(override, effective, disabled, detectionCommitted);
    // Opening a scan routes through here, and the active layer is what the
    // launcher is gated on, so this is where a newly opened structured file
    // gets its entry point.
    this._refreshRangeLauncher();
    this._refreshFeatureLauncher();
  }

  /**
   * Attach a "what this means" hover hint to a metric node, matching the
   * affordance the Inspector's DatasetIntelligenceCard uses on its rows:
   * the plain-language string becomes the `title` attribute and the cursor
   * turns to `help` so users see more info is one hover away. Additive and
   * accessible — never changes the displayed value.
   */
  private _hint<T extends HTMLElement>(node: T, tooltip: string): T {
    node.title = tooltip;
    node.style.cursor = 'help';
    return node;
  }

  private _renderValidation(): void {
    this._validationRow.replaceChildren();
    const v = this._result?.validation;
    if (!v) return;
    // Every figure on this row is a hold-out residual, and a residual is only in
    // metres when the frame stated a vertical scale. Without one the analysis
    // leaves the residuals in the source Z unit, so the caption must too — a
    // scanner-unit number captioned "m" is the failure this row used to ship.
    const zUnit = this._result?.verticalScaleResolved === false ? 'source Z units' : 'm';
    const rmse = formatHonestValue({
      value: Number.isFinite(v.rmse) ? v.rmse : null,
      units: zUnit,
      // The report knows why it has no figure — too few ground returns, an
      // invalid parameter, or a requested train-only classification that could
      // not be produced. Guessing one reason here printed a false explanation
      // for the other three.
      reasonWhenAbsent: v.unavailableReason ?? 'Not enough ground points to cross-validate.',
    });
    const cal = this._result?.confidenceOrdering;
    let calText: string;
    if (cal?.assessable) {
      calText = cal.orderingConsistent
        ? 'Confidence ordering is consistent with held-out error.'
        : 'Warning: confidence does not track error here.';
    } else {
      calText = 'Confidence ordering not assessable on this scan.';
    }
    this._validationRow.append(
      this._hint(
        el('div', { className: 'olv-analyse-rmse', text: `Vertical RMSE: ${rmse.text}` }),
        METRIC_TOOLTIPS.rmse,
      ),
      el('div', { className: 'olv-analyse-cal', text: calText }),
    );

    // Standards expression — NVA (95% conf), VVA (95th pct), and which published
    // USGS 3DEP nominal-pulse-density reference floors the observed ground-return
    // density clears (density only; no quality-level determination).
    const std = this._result?.accuracyStandards;
    if (std) {
      const fmtM = (n: number | null): string => (n != null && Number.isFinite(n) ? `${n.toFixed(2)}\u00a0m` : '—');
      if (std.nvaM != null || std.vvaM != null) {
        // "-style (hold-out)": the figures use the ASPRS 2014 FORMULAS on
        // internally withheld points, not independent checkpoints — the
        // label must not claim a checkpoint assessment (see the tooltips).
        this._validationRow.append(this._hint(
          el('div', {
            className: 'olv-analyse-strata',
            text: `NVA-style ${fmtM(std.nvaM)} · VVA-style ${fmtM(std.vvaM)} (95%, hold-out)`,
          }),
          `${METRIC_TOOLTIPS.nva} ${METRIC_TOOLTIPS.vva}`,
        ));
      }
      if (densityReferenceFloorFor(std.densityReferenceFloorsMet, this._contourFrame?.analysedBasis, this._result?.dtm.coverageMode)) {
        // A strided gather scales the density up; the hint says so on the caveat's basis.
        const strideNote = densityStrideNote(this._result?.warnings ?? []);
        // A density REFERENCE, not a quality-level grade: ground-return density
        // is not a nominal-pulse-density determination. The chip names the 3DEP
        // density floor cleared as context; the tooltip states the boundary.
        this._validationRow.append(this._hint(
          el('div', {
            className: 'olv-analyse-ql',
            text: `USGS density ref: ≥ ${densityReferenceFloorFor(std.densityReferenceFloorsMet, this._contourFrame?.analysedBasis, this._result?.dtm.coverageMode)} floor`,
          }),
          std.densityReferenceNote + strideNote,
        ));
      }
    }

    // Stratified RMSE — only shown when more than one stratum clears a minimum
    // sample count (a 1–2 point stratum gives a noisy RMSE with no confidence
    // cue), since a lone stratum just restates the overall figure above.
    const MIN_STRATUM_SAMPLES = 5;
    const fmtR = (n: number): string => (Number.isFinite(n) ? n.toFixed(2) : '—');
    const slopeParts = (v.perSlopeBand ?? [])
      .filter((b) => b.count >= MIN_STRATUM_SAMPLES)
      .map((b) => `${b.band} ${fmtR(b.rmse)}`);
    if (slopeParts.length > 1) {
      this._validationRow.append(el('div', {
        className: 'olv-analyse-strata',
        text: `RMSE by slope: ${slopeParts.join(' · ')}\u00a0${zUnit}`,
      }));
    }
    const zoneParts = (v.perZone ?? [])
      .filter((z) => z.count >= MIN_STRATUM_SAMPLES)
      .map((z) => `${z.zone} ${fmtR(z.rmse)}`);
    if (zoneParts.length > 1) {
      this._validationRow.append(el('div', {
        className: 'olv-analyse-strata',
        text: `RMSE by zone: ${zoneParts.join(' · ')}\u00a0${zUnit}`,
      }));
    }

    // Measured-cell empirical reliability with its diagnostic Wilson interval, kept distinct from
    // interpolated model support (Phase 4). Only shown with enough measured
    // held-out points; a small sample gives a wide, uninformative interval.
    const rel = this._result?.reliabilitySplit;
    if (rel && rel.measured.n >= MIN_STRATUM_SAMPLES && Number.isFinite(rel.measured.reliability)) {
      const pct = (x: number): string => `${Math.round(x * 100)}%`;
      const m = rel.measured;
      this._validationRow.append(this._hint(
        el('div', {
          className: 'olv-analyse-reliability',
          text: `Measured reliability: ${pct(m.reliability)} (diagnostic interval ${pct(m.ciLow)}–${pct(m.ciHigh)}; held the true share in 350 of 600 held-out synthetic trials) at |Δz|\u00a0≤\u00a0${fmtR(m.tolerance)}\u00a0${zUnit}`,
        }),
        'Of the held-out ground points on measured cells, the share whose height came within the tolerance. The interval is a diagnostic: a Wilson interval set at a nominal 95% and computed at the effective sample size of the spatially correlated residuals. On synthetic test scenes it held the true share in 350 of 600 held-out trials (58%), because variation in residual scale across a whole scan does not show within one scan. Void-filled cells are model support, not measured reliability.',
      ));
    }
    // Spatially-blocked hold-out RMSE. NOT a like-for-like contrast with the
    // random hold-out above: that one re-runs ground classification on the
    // training points only, while this one scores against the whole-cloud
    // classification, so the two differ in treatment as well as in geometry.
    // The copy says so rather than attributing the gap to the geometry alone.
    const blocked = this._result?.blockedAccuracy;
    if (blocked && blocked.n > 0 && Number.isFinite(blocked.rmse)) {
      this._validationRow.append(this._hint(
        el('div', {
          className: 'olv-analyse-blocked',
          text: `Blocked RMSE: ${fmtR(blocked.rmse)}\u00a0${zUnit} (${blockedCiClause(blocked, fmtR, '–')})`,
        }),
        blockedRmseHint(v.classificationScope, blocked.classificationScope),
      ));
    }
  }

  private _renderBody(): void {
    this._body.replaceChildren();
    if (!this._result) return;
    this._body.append(
      el('div', { className: 'olv-analyse-caption', text: contourShareCaption(this._result.model) }),
    );
    if (this._result.excludedByClassification > 0) {
      this._body.append(
        el('div', {
          className: 'olv-analyse-caption is-dim',
          text: `Excluded ${this._result.excludedByClassification.toLocaleString('en-US')} classified vegetation/building/noise return(s) before ground filtering.`,
        }),
      );
    }
  }

  /**
   * Refuse an export whose result belongs to a scan that is no longer active,
   * and say so on the panel. Returns true when the caller must write nothing.
   *
   * Every terrain deliverable mixes the result (computed on one scan) with the
   * host's live map context and basename (read from whatever is active now), so
   * a result that outlived its scan would be published in the wrong frame under
   * the wrong name. Refusing is deliberate over silently clearing the result:
   * the analysis is the user's work and re-running it is their call, so the
   * panel keeps it on screen and explains why it cannot be exported.
   *
   * Called at the head of every export path AND again after any regeneration
   * await, since a scan can be opened while contours are being rebuilt.
   */
  /**
   * Which fact the on-screen result is stale against, or null when current.
   * One computation, shared by the export gate and {@link currentResult}, so a
   * consumer cannot accidentally read a result the gate would have refused.
   */
  private _freshnessBreach(): FreshnessBreach {
    if (!this._result || !this._cb.getActiveScanId) return null;
    return analysisFreshnessBreach(
      this._resultStamp,
      {
        targetId: this._cb.getActiveScanId(),
        classificationEpoch: this._cb.activeClassificationEpoch?.() ?? 0,
        crsRevision: this._cb.crsRevision?.() ?? 0,
        clipKey: this._cb.clipKey?.() ?? '', sourceEpoch: this._cb.classificationEpochOf, classificationCodes: this._cb.activeClassCodeChanges?.(), sourceCodes: this._cb.classCodeChangesOf,
      },
      sameExportTarget,
    );
  }

  private _refuseForeignScanExport(): boolean {
    const breach = this._freshnessBreach();
    if (breach === null) return false;
    this.setStaleNotice(FRESHNESS_REFUSALS[breach]);
    return true;
  }

  /**
   * Resolve the full analysis result to serialize for a contour export at the
   * panel's current shape style. Reuses the on-screen result when the style
   * already matches (no recompute); otherwise regenerates from the cached core at
   * the model's interval + the selected style, without touching the visible
   * panel. Returning the whole result (not just the model) lets the caller derive
   * the unified export provenance from the SAME result it serialises.
   */
  /**
   * World elevation of the local Z = 0 plane: the same map-context origin the
   * map sheet adds back to its contour labels (null when the layers share no
   * single origin), so contour levels land on round world elevations.
   */
  levelOriginZ(): number | null {
    return this._cb.getMapContext?.()?.worldOrigin?.z ?? null;
  }

  private async _resultForExport(): Promise<AnalyseContoursResult> {
    const r = this._result!;
    const style = this._contourStyle;
    // A run that drew no lines has nothing to restyle; regenerating would turn
    // its empty model's placeholder interval 0 into a stated interval.
    if (style === r.model.contourStyle || !this._cb.buildResultForExport || r.model.features.length === 0) {
      return r;
    }
    return this._cb.buildResultForExport({
      // A regeneration re-runs the pipeline, so it takes the interval that was
      // REQUESTED. Feeding back the emitted (possibly thinned) spacing would
      // coarsen the export away from the contours on screen.
      intervalM: r.requestedIntervalM ?? r.model.intervalM,
      shapeStyle: style,
      generalizeToleranceCells: this._contourGeneralizeToleranceCells,
      generalizeMode: this._contourGeneralizeMode,
    });
  }

  /**
   * Serialize + download the contours in one vector format. Extracted so both
   * the (detached) backing button and the Studio export section can drive it and
   * await completion. When `btn` is supplied its busy state is toggled; the guard
   * still refuses a blocked export so no misleading file is ever written.
   */
  private async _exportContourFormat(
    fmt: ContourFormat | 'png',
    btn?: HTMLButtonElement,
    provenanceExtra?: {
      contourMethod?: string;
      deliverablePurpose?: string;
      permit?: ContourExportPermit | null;
    },
  ): Promise<void> {
    // §19 ENFORCEMENT: a contour file requires a GRANTED evidence permit minted
    // by resolveContourExportPermit. No permit (or a blocked one) ⇒ write nothing.
    // This replaces the old ad-hoc `exportReadiness === 'blocked'` check with the
    // single authoritative gate, so no serialize path can bypass the registry.
    const permit = provenanceExtra?.permit ?? null;
    if (!permit?.ok) {
      // eslint-disable-next-line no-console
      console.warn(
        'OpenLiDARViewer: contour export refused: no granted evidence permit.',
      );
      return;
    }
    if (!this._result || this._result.model.features.length === 0) {
      return;
    }
    if (this._refuseForeignScanExport()) return;
    // Both frame inputs are read HERE, before the regeneration await below: the
    // rebuild can take seconds and the host's map context follows the ACTIVE
    // scan, so reading it afterwards would georeference these contours with
    // whatever scan the user opened meanwhile.
    const basename = this._cb.getExportBasename?.() ?? 'contours';
    const mapCtx = this._cb.getMapContext?.();
    const label = btn?.textContent ?? '';
    if (btn) {
      btn.disabled = true;
      showBusyScan(btn, '…');
    }
    try {
      // Regenerate at the selected shape style (cache hit; reuses the on-screen
      // result when the style already matches), then serialize with the unified
      // provenance derived from that SAME result.
      const result = await this._resultForExport();
      const [{ serializeContours, triggerBrowserDownload }, { buildExportProvenance, contourArtifactClaims, notPlacedProvenance }] =
        await Promise.all([loadContourDownload(), loadExportProvenance()]);
      // Re-verify after the regeneration: the captured context is the right one
      // for `basename`/`mapCtx`, but a scan opened during the rebuild is not one
      // this file may describe.
      if (this._refuseForeignScanExport()) return;
      const provenance = buildExportProvenance(result, {
        digests: await terrainExportDigests(this._cb, result),
        basename,
        generatedAt: new Date(),
        softwareVersion: __APP_VERSION__,
        metricVersion: TERRAIN_METRIC_VERSION,
        // Contour Studio purpose provenance: the geometry method actually
        // exported (analytical vs generalized) + the purpose that chose it.
        contourMethod: provenanceExtra?.contourMethod,
        deliverablePurpose: provenanceExtra?.deliverablePurpose,
        // The resolved vertical scale, so the provenance and the features state
        // one unit. Undefined still means unknown, as an unresolved frame must.
        verticalUnitToMetres: mapCtx?.verticalUnitToMetres ?? null,
        // §19: stamp the evidence-gate permit that authorised this file, so the
        // artifact records the decision (validated / exploratory + watermark).
        exportPermit: permitStamp(permit),
        analysedBasis: this._contourFrame?.analysedBasis ?? null,
        // Class 2 the run cannot vouch for is not called trusted.
        groundIsDerived: this._contourFrame?.groundIsDerived !== false,
        // What the file actually contains: the geometry AND the surface it was
        // cut from. The evidence resolves to whichever is weaker.
        evidenceClaimIds: contourArtifactClaims(result),
      });
      // World-frame registration: the analysis runs in the cloud's recentred
      // LOCAL frame, so exports must add the load-time origin back (the same
      // `worldOrigin` the DEM package and map sheet already use). When the host
      // can't supply one, serializeContours omits the CRS stamp rather than
      // georeferencing local coordinates.
      const worldOrigin = mapCtx?.worldOrigin ?? null;
      // The SVG follows the sheet style last chosen for the map PDF (Light by
      // default), with the analysed grid as its relief.
      // The PNG is that SVG sheet drawn to pixels.
      const svgLike = fmt === 'svg' || fmt === 'png';
      const svgSheet = svgLike ? await (await loadSvgSheet()).buildSvgSheet(sheetStyle(), result.dtm) : null;
      // True north under the arrow, by the map sheet's rule.
      const trueNorth = svgLike && result.dtm ? (await loadSheetInputs()).sheetTrueNorth(result.dtm, result.model.bbox, worldOrigin, mapCtx?.sceneUpAxis ?? 'z', mapCtx?.wkt ?? null, mapCtx?.crs) : null;
      const file = serializeContours(result.model, svgLike ? 'svg' : fmt, {
          svgSheet,
          trueNorth,
          basename,
          labels: result.labels,
          provenance,
          worldOrigin,
          // Resolved CRS unit → DXF $INSUNITS + the SVG scale note, so a
          // foot-based CRS stamps feet instead of the metre default.
          linearUnit: mapCtx?.linearUnit, linearUnitToMetres: mapCtx?.resolvedUnitToMetres, isGeographic: mapCtx?.isGeographic, verticalUnitDeclared: mapCtx?.verticalUnitDeclared,
          toLonLat: mapCtx?.worldToLonLat, lonLatRefusal: mapCtx?.lonLatRefusal,
        });
      if (fmt === 'png') {
        const { contourMapPng } = await loadSvgRaster();
        // The PNG's text stamp states the frame its SVG was drawn in.
        const png = await contourMapPng(file, worldOrigin ? provenance : notPlacedProvenance(provenance), basename, __APP_VERSION__);
        triggerDownload(png.blob, png.filename);
      } else {
        triggerBrowserDownload(file);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('OpenLiDARViewer: contour export failed.', err);
      // Rethrow (R3 fix): the real UI path is ContourExportAdapter._busy,
      // which flashes a visible "Export failed" state on the Studio button the
      // user actually pressed. Swallowing here left every failure silent.
      throw err;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = label;
      }
    }
  }

  private _buildExportRow(): HTMLElement {
    const row = el('div', { className: 'olv-analyse-export' });
    const formats: ContourFormat[] = ['geojson', 'geojson-native', 'svg', 'dxf'];
    // Both GeoJSON frames are offered side by side: the standard one for
    // anything that reads RFC 7946, the native one for GIS that wants the
    // survey grid. Labelling them apart is the point — the failure mode is
    // loading the wrong frame without noticing.
    const LABEL: Record<ContourFormat, string> = {
      geojson: 'GEOJSON (WGS 84)',
      'geojson-native': 'GEOJSON (SOURCE CRS)',
      svg: 'SVG',
      dxf: 'DXF',
    };
    for (const fmt of formats) {
      const btn = el('button', {
        className: 'olv-analyse-dl', text: LABEL[fmt],
        title: `Download the contour lines as ${LABEL[fmt]}, at the interval the run used.`,
      });
      // Detached backing target (see class doc) — no Studio caller to flash a
      // failure on, so swallow here; `_exportContourFormat` already logs.
      btn.addEventListener('click', () => { void this._exportContourFormat(fmt, btn).catch(() => {}); });
      this._exportButtons.push(btn);
      this._studioExportBtns.set(fmt, btn);
      row.append(btn);
    }
    // Printable map sheet — the field deliverable (contours + collar + accuracy).
    // Clicking opens a pre-export dialog (title-block fields + interval +
    // filename) rather than exporting immediately.
    const mapBtn = el('button', {
      className: 'olv-analyse-dl', text: 'Contour map sheet (PDF)',
      title: 'Open the map-sheet dialog: title block, interval and filename, then a printable PDF.',
    });
    mapBtn.addEventListener('click', () => this._openMapPdfDialog(mapBtn));
    this._exportButtons.push(mapBtn);
    this._studioExportBtns.set('pdf', mapBtn);
    row.append(mapBtn);

    // DEM package — the georeferenced raster deliverable (DTM + DSM + CHM as
    // ASCII Grid + GeoTIFF + metadata). Deliberately NOT pushed onto
    // `_exportButtons`: the raster is valid bare-earth data regardless of
    // whether the *contour* quality gate is satisfied, so it stays enabled
    // whenever an analysis exists. It carries an accent style to read as the
    // primary "take the data with you" action.
    this._demButton = el('button', { className: 'olv-analyse-dl is-primary', text: 'DEM (ZIP)' });
    this._demButton.title = DEM_BUTTON_TITLE;
    // Detached backing target (see class doc) — no Studio caller to flash a
    // failure on, so swallow here; `_exportDemPackage` already logs.
    this._demButton.addEventListener('click', () => { void this._exportDemPackage(this._demButton).catch(() => {}); });
    this._studioExportBtns.set('package', this._demButton);
    row.append(this._demButton);

    // Terrain Intelligence Report — the one-click, client-facing deliverable that
    // assembles the assessment, coverage, accuracy, workflows, warnings and
    // available products into one sectioned PDF. A primary-ish action distinct
    // from the contour/DEM/map exports. Deliberately NOT pushed onto
    // `_exportButtons`: like the DEM, it stays enabled whenever an analysis
    // exists — it honestly reports a preview/blocked scan rather than hiding it.
    this._reportButton = el('button', {
      className: 'olv-analyse-dl is-primary',
      text: 'Terrain report (PDF)',
    });
    this._reportButton.title = REPORT_BUTTON_TITLE;
    // Detached backing target (see class doc) — no Studio caller to flash a
    // failure on, so swallow here; `_exportTerrainReport` already logs.
    this._reportButton.addEventListener('click', () => { void this._exportTerrainReport(this._reportButton).catch(() => {}); });
    this._studioExportBtns.set('report', this._reportButton);
    row.append(this._reportButton);

    // Honesty caveat for the DEM export — the raster stays usable for partial /
    // preview data, but the user is told one line up front (the README carries
    // the full disclosure). Empty + hidden until _renderExportGate fills it.
    this._demNote = el('p', { className: 'olv-analyse-dem-note' });
    this._demNote.style.display = 'none';
    // NOTE: _demNote is mounted into `_contourDeliverable` (below the Studio
    // export section), not this detached row — see the constructor.
    return row;
  }

  /**
   * The DEM package's "Include sensitivity" option, its help, its progress
   * line and its cancel button. Unchecked by default.
   */
  private _buildDemSensitivityControl(): HTMLElement {
    const box = el('div', { className: 'olv-analyse-dem-sensitivity' });
    const label = el('label', { className: 'olv-analyse-layer-toggle' });
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = false;
    label.append(check, el('span', { text: 'Include sensitivity' }));
    label.title = 'Members that match the canonical settings add no spread.';
    const help = el('p', {
      className: 'olv-analyse-dem-option-help',
      text: 'How much the height changes across the recorded terrain settings. Runs the terrain model three more times.',
    });
    const status = el('p', { className: 'olv-analyse-dem-note' });
    status.setAttribute('role', 'status');
    status.style.display = 'none';
    const cancel = el('button', { className: 'olv-analyse-dl', text: 'Cancel' });
    cancel.title = 'Stop the sensitivity runs. Nothing is downloaded.';
    cancel.style.display = 'none';
    cancel.addEventListener('click', () => this._demSensitivityAbort?.abort());
    this._demSensitivityCheck = check;
    this._demSensitivityStatus = status;
    this._demSensitivityCancel = cancel;
    const attention = document.createElement('input');
    attention.type = 'checkbox';
    attention.checked = false;
    this._demAttentionCheck = attention;
    const attentionLabel = el('label', { className: 'olv-analyse-layer-toggle' });
    attentionLabel.append(attention, el('span', { text: 'Include attention' }));
    const attentionHelp = el('p', {
      className: 'olv-analyse-dem-option-help',
      text: 'Where the surface most needs a check, and why. Level 0 means no reason was found, not that the surface is verified.',
    });
    box.append(
      el('div', { className: 'olv-analyse-dem-options-head', text: 'DEM (ZIP) options' }),
      label, help, attentionLabel, attentionHelp, ...this._surfaceTiles.demNoise.elements, status, cancel,
    );
    this._demOptions = box;
    return box;
  }

  /** The busy scan on the DEM package button while an export runs. */
  private _demScan: BusyScanController | null = null;

  private _setDemSensitivityStatus(text: string): void {
    this._demSensitivityStatus.textContent = text;
    this._demSensitivityStatus.style.display = text ? '' : 'none';
  }

  /** Run the recorded ensemble for this result, with progress and cancel. */
  private async _runDemSensitivity(
    r: AnalyseContoursResult,
    run: typeof RunDemSensitivity,
  ): Promise<SensitivityMemberGrid[]> {
    const abort = new AbortController();
    this._demSensitivityAbort = abort;
    this._demSensitivityCancel.style.display = '';
    try {
      return await run(
        r.dtm,
        (k, of) => {
          this._setDemSensitivityStatus(k === 0 ? 'Sensitivity: reading the area again.' : `Sensitivity: running member ${k} of ${of}.`);
          // Member k is running, so k - 1 are done.
          this._demScan?.setProgress(Math.max(0, k - 1) / of);
        },
        abort.signal,
      );
    } catch (err) {
      if (abort.signal.aborted) throw err;
      // An AbortError the user did not ask for: a newer analysis or a closed
      // scan stopped the terrain runs. Reported as a failure, not a cancel.
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('the terrain runs were stopped by a newer analysis or a closed scan');
      }
      throw err;
    } finally {
      this._demSensitivityAbort = null;
      this._demSensitivityCancel.style.display = 'none';
    }
  }

  /** Build and download the georeferenced DEM package (lazy raster writers). */
  private async _exportDemPackage(
    btn: HTMLButtonElement,
    exportPermit?: ExportPermitStamp | null,
  ): Promise<void> {
    let r = this._result;
    if (!r) return;
    if (this._refuseForeignScanExport()) return;
    const label = btn.textContent ?? 'DEM (ZIP)';
    btn.disabled = true;
    // The trail follows the sensitivity members when that option runs.
    const scan = createBusyScanController();
    btn.replaceChildren(scan.element, '…');
    this._demScan = scan;
    // Frame + name captured before the writer chunk loads, so the raster and its
    // .prj / README describe the scan this result came from.
    const ctx = this._cb.getMapContext?.() ?? {};
    const basename = this._cb.getExportBasename?.() ?? 'terrain';
    const surfacePolicy = this._surfaceTiles.demNoise.policyFor(r);
    const frame = this._contourFrame; const dtm = r.dtm;
    try {
      const { buildDemPackage, runDemSensitivity, localFrameReasonFor } = await loadDemPackage();
      let sensitivityGrids: SensitivityMemberGrid[] | null = null;
      let outcome = '';
      this._setDemSensitivityStatus('');
      if (this._demSensitivityCheck?.checked) {
        try {
          sensitivityGrids = await this._runDemSensitivity(r, runDemSensitivity);
          this._setDemSensitivityStatus('');
          outcome = 'Sensitivity raster included in the DEM package.';
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            this._setDemSensitivityStatus('Sensitivity cancelled. Nothing was downloaded.');
            return;
          }
          // eslint-disable-next-line no-console
          console.error('OpenLiDARViewer: DEM sensitivity failed.', err);
          const msg = err instanceof Error ? err.message : String(err);
          this._setDemSensitivityStatus('');
          outcome = `Sensitivity raster not included: ${msg}. The rest of the DEM package was exported.`;
        }
        // The runs take seconds; re-check the scan before the package is written.
        if (this._refuseForeignScanExport()) return;
      }
      r = withExportContourStyle(r, this._contourStyle, this._contourGeneralizeToleranceCells); // rasters as held; README names the selected style
      const digests = await terrainExportDigests(this._cb, r);
      if (this._refuseForeignScanExport()) return;
      if (this._result?.dtm !== dtm) { this._setDemSensitivityStatus('The terrain result changed before the DEM package was written. Export it again.'); return; }
      const bytes = buildDemPackage(r, {
        digests,
        // Same resolved scale as the GeoJSON / DXF / sheet / report.
        verticalUnitToMetres: ctx.verticalUnitToMetres ?? null,
        worldOrigin: ctx.worldOrigin ?? null, localFrameReason: localFrameReasonFor(ctx.lonLatRefusal),
        basename,
        wkt: ctx.wkt ?? null, verticalGeoid: ctx.crs?.verticalGeoid ?? null,
        isGeographic: ctx.isGeographic ?? false,
        // Resolved linear unit so a foot-based CRS labels the README's cell
        // size / bounds / elevation as feet instead of the metre default.
        linearUnit: ctx.linearUnit,
        // A valid unit the token cannot name converts ground distances by its factor.
        horizontalUnitToMetres: ctx.resolvedUnitToMetres ?? null,
        // Generation parameters (interpolation / smoothing / despike) are derived
        // from the actual run inside buildDemPackage via result.generationParams,
        // so the README can never drift from what produced the raster.
        generationDateIso: new Date().toISOString(),
        softwareName: 'OpenLiDARViewer',
        softwareVersion: __APP_VERSION__,
        metricVersion: TERRAIN_METRIC_VERSION,
        // The §19 evidence-gate permit the Studio resolved for this raster (DTM
        // claim), stamped into the README's provenance. null via the direct
        // convenience button, which keeps its own availability.
        exportPermit: exportPermit ?? null,
        analysedBasis: frame?.analysedBasis ?? null,
        groundIsDerived: frame?.groundIsDerived !== false,
        sensitivityGrids,
        attention: this._demAttentionCheck?.checked === true,
        surfacePolicy, classOrigin: frame?.classOrigin ?? null,
      });
      triggerDownload(new Blob([bytes as BlobPart], { type: 'application/zip' }), this._surfaceTiles.demNoise.zipName(basename, surfacePolicy));
      this._setDemSensitivityStatus(outcome);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('OpenLiDARViewer: DEM export failed.', err);
      // Rethrow (R3 fix) — see `_exportContourFormat` for why.
      throw err;
    } finally {
      this._demScan = null;
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  /**
   * Build + download the complete deliverable ZIP (curated contours + DTM +
   * provenance + README + SHA256SUMS), gated by the resolved permit. The contour
   * geometry is regenerated at the SELECTED PURPOSE's style (Survey Review = exact
   * analytical; a cartographic purpose = generalized at its tolerance), so the
   * bundle matches the chosen purpose and stamps the geometry method + purpose;
   * the permit decision + stamp travel into every file's provenance.
   */
  private async _exportCompletePackage(
    permit: ContourExportPermit,
    intent: ContourExportIntent,
  ): Promise<void> {
    if (!permit.ok || !this._result) return;
    if (this._refuseForeignScanExport()) return;
    // Captured before the regeneration + writer awaits below (which are seconds
    // of work), so the bundle's origin, unit and filename belong to the scan the
    // contours were computed on.
    const ctx = this._cb.getMapContext?.() ?? {};
    const basename = this._cb.getExportBasename?.() ?? 'contours';
    try {
      // Regenerate the bundled geometry at the SELECTED PURPOSE's style + tolerance
      // (Survey Review = exact analytical; a cartographic purpose = generalized at
      // its tolerance), so the Complete ZIP matches the purpose the user chose and
      // is labelled analytical/cartographic by its actual style.
      // Regeneration is what makes the stamped method/purpose truthful: without it
      // we fall back to the on-screen result, whose style may not match the intent.
      const canRegen = !!this._cb.buildResultForExport;
      const result = canRegen
        ? await this._cb.buildResultForExport!({
            // Requested, not emitted — see `_resultForExport`.
            intervalM: this._result.requestedIntervalM ?? this._result.model.intervalM,
            shapeStyle: intent.shapeStyle,
            generalizeToleranceCells: intent.generalizeToleranceCells,
          })
        : this._result;
      const { buildContourDeliverableFromResultAsync, exportLocale, localFrameReasonFor } = await loadContourDeliverableBuild();
      // Same re-verification as the vector exports: a scan opened during the
      // rebuild means this bundle is no longer the one the user is looking at.
      if (this._refuseForeignScanExport()) return;
      const bytes = await buildContourDeliverableFromResultAsync(result, {
        digests: await terrainExportDigests(this._cb, result), sheetStyle: sheetStyle(), locale: exportLocale(),
        decision: permit.decision,
        basename,
        worldOrigin: ctx.worldOrigin ?? null,
        linearUnit: ctx.linearUnit, linearUnitToMetres: ctx.resolvedUnitToMetres, verticalUnitDeclared: ctx.verticalUnitDeclared,
        toLonLat: ctx.worldToLonLat, lonLatRefusal: ctx.lonLatRefusal, localFrameReason: localFrameReasonFor(ctx.lonLatRefusal),
        // Real elevation-axis unit when the CRS declares one; undefined ⇒ the
        // README honestly reports the vertical unit as unknown (never the plan unit).
        verticalUnitToMetres: ctx.verticalUnitToMetres, verticalGeoid: ctx.crs?.verticalGeoid ?? null,
        isGeographic: ctx.isGeographic ?? false,
        softwareVersion: __APP_VERSION__,
        metricVersion: TERRAIN_METRIC_VERSION,
        generatedAt: new Date(),
        exportPermit: permitStamp(permit),
        analysedBasis: this._contourFrame?.analysedBasis ?? null,
        groundIsDerived: this._contourFrame?.groundIsDerived !== false,
        // Stamp the geometry method + purpose so the bundle self-describes what it
        // holds — but ONLY when we regenerated at the intent's style, so a fallback
        // to the on-screen result never stamps a method that mismatches the bytes.
        // The geometry role is labelled by the actual result style regardless.
        contourMethod: canRegen ? intent.methodTag : null,
        deliverablePurpose: canRegen ? intent.purpose : null,
      });
      triggerDownload(
        new Blob([bytes as BlobPart], { type: 'application/zip' }),
        `${basename}-contour-deliverable.zip`,
      );
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('OpenLiDARViewer: complete deliverable export failed.', err);
      // Rethrow (R3 fix) — see `_exportContourFormat` for why. No local `btn`
      // here; ContourExportAdapter._busy owns the restore + failure flash on
      // the Studio button, exactly as it does for the other three products.
      throw err;
    }
  }

  /**
   * Build and download the one-click Terrain Intelligence Report (lazy pdf-lib).
   * It assembles the on-screen verdicts, coverage, accuracy, workflows, warnings
   * and available products into a sectioned PDF — NO new analysis — and stamps
   * the unified provenance (so it matches every other export of this scan).
   * Filename: `<basename>-terrain-report.pdf`.
   */
  private async _exportTerrainReport(
    btn: HTMLButtonElement,
    exportPermit?: ExportPermitStamp | null,
  ): Promise<void> {
    const r = this._result;
    if (!r) return;
    if (this._refuseForeignScanExport()) return;
    const label = btn.textContent ?? 'Terrain report (PDF)';
    btn.disabled = true;
    showBusyScan(btn, '…');
    // Name + frame read before the pdf-lib chunk loads, so the report's header
    // describes the scan its verdicts were computed on.
    const basename = this._cb.getExportBasename?.() ?? 'terrain';
    const mapCtx = this._cb.getMapContext?.() ?? {};
    // The Inspector card's summary belongs to the same snapshot. It was read
    // inside the builder call, i.e. AFTER the chunk await, so a scan swap while
    // pdf-lib loaded gave this scan's verdicts the other scan's Dataset
    // Statistics — the two facts above were hoisted and this one was not.
    const intelligence = this._cb.getDatasetIntelligence?.() ?? null;
    try {
      const { buildTerrainReportPdf, exportLocale } = await loadTerrainReportPdf();
      // At the selected export style, the field the map sheet also reads, so
      // both documents state one contour style (cache hit; core unchanged).
      const rep = await this._resultForExport();
      if (this._refuseForeignScanExport()) return;
      // The renderer assembles the content from the SAME result the panel shows,
      // stamping the unified provenance via these options — so the report's
      // header / footer (CRS, datum, verdicts, accuracy, date) can never drift
      // from the GeoJSON / DXF / map sheet / DEM exports of this scan.
      const bytes = await buildTerrainReportPdf(rep, {
        digests: await terrainExportDigests(this._cb, rep),
        // The same resolved scale the GeoJSON, DXF and map sheet stamp, so the
        // report's vertical figures are labelled from one answer.
        verticalUnitToMetres: mapCtx?.verticalUnitToMetres ?? null,
        basename,
        generatedAt: new Date(),
        softwareVersion: __APP_VERSION__,
        metricVersion: TERRAIN_METRIC_VERSION,
        // The Inspector card's bucket summary as it stood when the export began
        // — the report's Dataset Statistics rows must be the card's own
        // strings, never a re-derivation that could disagree with the screen.
        intelligence,
        // The §19 evidence-gate permit the Studio resolved for this report (DTM
        // claim), stamped into the provenance footer. null via the direct
        // convenience button, which keeps its own availability.
        exportPermit: exportPermit ?? null,
        analysedBasis: this._contourFrame?.analysedBasis ?? null,
        // Class 2 the run cannot vouch for is not reported as trusted.
        groundIsDerived: this._contourFrame?.groundIsDerived !== false,
        // The source horizontal unit so the Footprint (extent) reads the CRS's
        // real unit ('ft' / 'degrees') instead of a hard-coded metre.
        linearUnit: mapCtx.linearUnit,
        isGeographic: mapCtx.isGeographic,
        // No world origin: the scan read is not placed, as in the contour files.
        notPlaced: mapCtx.worldOrigin == null,
      }, { style: sheetStyle(), locale: exportLocale() });
      triggerDownload(new Blob([bytes as BlobPart], { type: 'application/pdf' }), `${basename}-terrain-report.pdf`);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('OpenLiDARViewer: terrain report export failed.', err);
      // Rethrow (R3 fix) — see `_exportContourFormat` for why.
      throw err;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  /**
   * Open the pre-export MAP PDF dialog: an accessible modal that lets the user
   * edit the title-block fields, the FINAL contour interval, and the output
   * filename (all pre-filled from the scan), while the measured/accuracy fields
   * stay AUTO + LOCKED. On Export it (optionally) regenerates the contour model
   * at the chosen interval from the cached core — without mutating the panel —
   * then builds + downloads the PDF.
   */
  private _openMapPdfDialog(triggerBtn: HTMLButtonElement): void {
    // The dialog owns the permit and purpose minted for it from here on, so a
    // second Export in the same dialog keeps them and no other dialog or path
    // can take them. A press while a dialog is open mints nothing new.
    const permit = this._contourPdfPermit;
    const purpose = this._contourPdfPurpose;
    const styleBefore = this._lanePdfStyleRestore;
    this._contourPdfPermit = null;
    this._contourPdfPurpose = null;
    this._lanePdfStyleRestore = null;
    if (this._mapPdfDialogOpen) {
      if (styleBefore) this._restoreStyle(styleBefore);
      return;
    }
    const r = this._result;
    // Same hard guard as the export itself — a blocked / empty result never
    // reaches the dialog. Refuse before the dialog rather than after the user
    // fills the title block when the result came from another scan: the
    // pre-filled fields come from the ACTIVE scan, so the sheet would document
    // a scan it does not plot.
    if (
      !r || r.model.features.length === 0 || r.quality.exportReadiness === 'blocked'
      || this._refuseForeignScanExport()
    ) {
      if (styleBefore) this._restoreStyle(styleBefore);
      return;
    }

    const ctx = this._cb.getMapContext?.() ?? {};
    const basename = this._cb.getExportBasename?.() ?? 'contours';
    // Two different quantities: what the contours on the sheet ARE spaced at,
    // and what was asked for. The sheet's note describes the first; the picker
    // and the "did it change" test are about the request.
    const requestedInterval = r.requestedIntervalM ?? r.model.intervalM;
    const currentStyle = r.model.contourStyle;
    const canRegen = typeof this._cb.buildResultForExport === 'function';
    // Capture one timestamp so the LOCKED "Generated" value the user sees equals
    // the one printed on the sheet.
    const generatedAt = new Date();

    // ── editable fields ──────────────────────────────────────────────────────
    let fieldSeq = 0;
    const nextId = (): string => `olv-mappdf-${++fieldSeq}`;
    const field = (labelText: string, control: HTMLElement, hint?: string): HTMLElement => {
      const id = nextId();
      control.id = id;
      const lab = el('label', { className: 'olv-modal-label', text: labelText });
      lab.setAttribute('for', id);
      const wrap = el('div', { className: 'olv-modal-field' });
      wrap.append(lab, control);
      if (hint) wrap.append(el('p', { className: 'olv-modal-hint', text: hint }));
      return wrap;
    };

    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'olv-modal-input';
    titleInput.value = defaultMapTitle({ title: ctx.title, basename });

    const preparedInput = document.createElement('input');
    preparedInput.type = 'text';
    preparedInput.className = 'olv-modal-input';
    const prepared = mapPreparedBy();
    preparedInput.value = prepared.shown;
    preparedInput.placeholder = 'Name or organisation (optional)';
    // Kept on this device only while ticked, as the profile dialog keeps its people.
    const preparedKept = preparedByMemory(prepared.shown);
    const rememberBox = document.createElement('input');
    rememberBox.type = 'checkbox';
    rememberBox.checked = preparedKept.remembered;
    // Not printed on the sheet: ticking it leaves the preview and Export as they are.
    rememberBox.dataset.spIgnore = '';

    const notesInput = document.createElement('textarea');
    notesInput.className = 'olv-modal-input olv-modal-textarea';
    notesInput.rows = 3;
    // The interval is a source VERTICAL-unit value: labelled from the CRS as it is
    // when asked, so a foot / unresolved frame never seeds a false 'm'.
    const notes = mapNotes(this._resultScanId, basename, r.model, () => (this._cb.getMapContext?.() ?? ctx).verticalUnitToMetres);
    notesInput.value = notes.shown;

    const paper = mapSheetPaper();
    const sheetSel = document.createElement('select');
    sheetSel.className = 'olv-modal-input';
    for (const opt of SHEET_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.value === paper.sheet) o.selected = true;
      sheetSel.append(o);
    }

    const sheetStyleSel = document.createElement('select');
    sheetStyleSel.className = 'olv-modal-input';
    for (const opt of STYLE_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.value === sheetStyle()) o.selected = true;
      sheetStyleSel.append(o);
    }

    const backgroundSel = mapSheetBackground(sheetStyleSel, paper.background);
    const languageSlot = el('div'); loadMapSheetLanguage().then((m) => languageSlot.append(m.mapSheetLanguage(sheetStyleSel)), () => languageSlot.remove());
    const orientSel = document.createElement('select');
    orientSel.className = 'olv-modal-input';
    for (const opt of ORIENTATION_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.value === paper.orientation) o.selected = true;
      orientSel.append(o);
    }

    const intervalSel = document.createElement('select');
    intervalSel.className = 'olv-modal-input';
    // The options are in the scan's source vertical unit: feet on a foot scan.
    const intervalUnit = intervalOptionUnit(ctx.verticalUnitToMetres);
    for (const opt of r.gate.options) {
      const o = document.createElement('option');
      o.value = String(opt.intervalM);
      o.textContent = describeIntervalOption(opt, intervalUnit);
      o.disabled = !opt.supported;
      if (opt.intervalM === requestedInterval) o.selected = true;
      intervalSel.append(o);
    }
    // Without a regeneration callback we cannot change the interval honestly —
    // lock the picker to the current deliverable so the file matches the panel.
    if (!canRegen) {
      intervalSel.disabled = true;
      intervalSel.title = 'Locked to the current deliverable so the exported file matches the panel.';
    }

    // Contour shape style — seeded from the panel's current choice; drives the
    // shape of the plotted contours on the sheet.
    const styleSel = document.createElement('select');
    styleSel.className = 'olv-modal-input';
    for (const opt of CONTOUR_SHAPE_STYLES) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      o.title = opt.description;
      if (opt.value === this._contourStyle) o.selected = true;
      styleSel.append(o);
    }
    if (!canRegen) {
      styleSel.disabled = true;
      styleSel.title = 'Locked to the current deliverable so the exported file matches the panel.';
    }
    // The picker above shows the style the Export mode's starting intent chose.
    // The sheet is built from the picker, so the panel's quick-export style goes
    // back to what it was now; only a written sheet changes it.
    if (styleBefore) this._restoreStyle(styleBefore);

    const filenameInput = document.createElement('input');
    filenameInput.type = 'text';
    filenameInput.className = 'olv-modal-input';
    filenameInput.value = defaultMapFilename(basename);

    // Annotations opt-in. Default OFF (a plain sheet unless asked for) and
    // DISABLED when the scan carries none, so the option is discoverable but
    // clearly unavailable — the enable/label logic is the pure
    // `annotationsOptionState` so the dialog and its unit tests agree.
    // The checkbox count, the list and the markers are one collection: the
    // analysed scan's annotations, read once here.
    const sheetAnns = this._cb.getAnnotations?.(this._resultScanId) ?? [];
    const annoState = annotationsOptionState(sheetAnns.length);
    // Default ON when the scan actually has annotations, so a map sheet includes
    // them without the user hunting for the toggle — the reported "annotations
    // missing from the map sheet" was this box sitting unchecked. A scan with no
    // annotations keeps the clean, byte-reproducible sheet: the option is
    // disabled there, so `!disabled` leaves it off and unchanged. Measurements likewise.
    const annoCheck = optionCheck(annoState);
    const sheetMs = this._cb.getSheetMeasurements?.(this._resultScanId) ?? [];
    const measState = measurementsOptionState(sheetMs.length), measCheck = optionCheck(measState);

    const preparedField = field('Prepared by', preparedInput);
    const rememberLabel = el('label', { className: 'olv-pe-check' });
    rememberLabel.append(rememberBox, 'Remember on this device');
    preparedField.append(rememberLabel);
    const editable = el('div', { className: 'olv-modal-grid' });
    editable.append(
      field('Title', titleInput),
      preparedField,
      field('Project / Notes', notesInput, 'Free text printed on the sheet. Left as suggested, it is not printed: the data rows already state the interval and CRS.'),
      field('Sheet style', sheetStyleSel, 'Light and Dark draw shaded relief under the contours. Classic draws the lines only.'),
      languageSlot, field('Background', backgroundSel, BACKGROUND_HINT), field('Paper', sheetSel),
      field(
        'Contour interval',
        intervalSel,
        canRegen
          ? 'The final interval for this deliverable.'
          : 'Interval regeneration unavailable: using the current contours.',
      ),
    );
    // The rest folds under one line, as the measured figures do below; the preview shows the page they make.
    const more = el('details', { className: 'olv-modal-details' });
    const moreGrid = el('div', { className: 'olv-modal-grid' });
    more.append(el('summary', { className: 'olv-modal-summary', text: 'More options' }), moreGrid);
    moreGrid.append(
      field('Orientation', orientSel),
      field(
        'Contour style',
        styleSel,
        canRegen
          ? 'The line shape for the plotted contours.'
          : 'Style regeneration unavailable: using the current contours.',
      ),
      field('File name', filenameInput, 'A single .pdf is added on download.'),
      field(annoState.label, annoCheck, annoState.hint),
      field(measState.label, measCheck, measState.hint),
    );

    // ── locked / auto section (read-only) ────────────────────────────────────
    const a = r.accuracyStandards;
    const fmtM = (v: number | null | undefined): string =>
      v != null && Number.isFinite(v) ? `${v.toFixed(2)} m` : '—';
    const lockedRows: Array<[string, string]> = [
      ['Horizontal CRS', r.model.crs ?? 'not georeferenced'],
      ['Vertical datum', r.model.verticalDatum ?? '—'],
      ['NVA-style (95%, hold-out)', fmtM(a?.nvaM)],
      ['VVA-style (95th pct, hold-out)', fmtM(a?.vvaM)],
      ['RMSEz', fmtM(a?.rmseZM)],
      // A density REFERENCE, not a quality-level grade; withheld on a sample.
      [
        'USGS density ref',
        ((f) => (f ? `≥ ${f} floor` : densityRefNoteFor(densityRefBasisFlags(this._contourFrame?.analysedBasis, r.dtm.coverageMode)) ?? '—'))(densityReferenceFloorFor(a?.densityReferenceFloorsMet, this._contourFrame?.analysedBasis, r.dtm.coverageMode)),
      ],
      ['Approx. scale', 'auto: a round scale that fits the sheet'],
      ['Generated', generatedAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'],
    ];
    // The measured rows fold under one line; the sheet and its preview print them all.
    const locked = el('details', { className: 'olv-modal-details olv-modal-locked' });
    locked.append(el('summary', { className: 'olv-modal-summary', text: 'Technical details' }));
    const lockedGrid = el('div', { className: 'olv-modal-locked-grid' });
    for (const [k, v] of lockedRows) {
      lockedGrid.append(
        el('span', { className: 'olv-modal-locked-k', text: k }),
        el('span', { className: 'olv-modal-locked-v', text: v }),
      );
    }
    locked.append(
      lockedGrid,
      el('p', {
        className: 'olv-modal-locked-note',
        text: 'These are measured from the scan and not editable.',
      }),
    );

    const body = el('div', { className: 'olv-modal-form' });
    body.append(editable, more, locked);

    // ── actions ──────────────────────────────────────────────────────────────
    const errLine = el('p', { className: 'olv-modal-error' });
    errLine.style.display = 'none';
    const cancelBtn = el('button', {
      className: 'olv-modal-btn olv-modal-cancel',
      text: 'Cancel',
      title: 'Close this dialog without generating the PDF.',
    });
    cancelBtn.setAttribute('type', 'button');
    const exportBtn = el('button', {
      className: 'olv-modal-btn olv-modal-cta',
      text: 'Export PDF',
      title: 'Save the sheet shown in the preview.',
    });
    exportBtn.setAttribute('type', 'button');
    // What limits this sheet, beside Export: why it is a preview, or the standing suitability statement.
    const rawFit = terrainAssessment(r);
    const fit = assessmentOnBasis(rawFit, this._contourFrame?.analysedBasis, r.dtm.coverageMode);
    const limits = fit.exportReadiness === 'Ready' ? [] : previewReasons(rawFit.exportReadiness, fit, r.dtm.coverageMode, this._contourFrame?.analysedBasis);
    const limitLine = el('p', { className: 'olv-modal-limit', text: limits.length > 0 ? `This sheet is a preview, not survey-grade. ${[...limits, readyStep(rawFit.exportReadiness, fit, r.dtm.coverageMode, this._contourFrame?.analysedBasis)].join(' ').trim()}` : NOT_SURVEY_GRADE });
    // While Export waits for the page, the line beside it says so (sheetPreview.ts).
    const pending = pendingLine();
    const footer = el('div', { className: 'olv-modal-actions' });
    footer.append(limitLine, errLine, pending.element, cancelBtn, exportBtn);

    // ── preview: the sheet as Export saves it (sheetPreview.ts) ──────────────
    // Every page carries the dialog's one generated time, so the same choices
    // make the same bytes; Export builds once more and saves the page on
    // screen only when the scan still makes it.
    const fileOf = new WeakMap<SheetBuild, string>();
    const makeSheet = async (): Promise<SheetBuild | string> => {
      const chosenInterval = Number(intervalSel.value), chosenStyle = styleSel.value as ContourShapeStyle;
      // Regenerate ONLY when the interval OR the shape style changed AND a
      // builder exists, from the cached core, without touching the visible result.
      const result = canRegen && Number.isFinite(chosenInterval) && (chosenInterval !== requestedInterval || chosenStyle !== currentStyle)
        ? await this._cb.buildResultForExport!({ intervalM: chosenInterval, shapeStyle: chosenStyle }) : r;
      const fitNotes: string[] = [];
      const made = await this._buildMapPdf(result, {
        title: titleInput.value, preparedBy: preparedInput.value, notes: notes.print(notesInput.value, result.model),
        sheet: sheetSel.value as SheetSize, orientation: orientSel.value as SheetOrientationChoice, style: sheetStyleSel.value as MapSheetStyleChoice,
        background: backgroundSel.value as SheetBackground,
        filename: filenameInput.value, worldOrigin: ctx.worldOrigin ?? null, generatedAt,
        // A disabled checkbox can never be checked, so a scan with no annotations always exports the plain sheet.
        annotations: annoCheck.checked ? sheetAnns : null, measurements: measCheck.checked ? sheetMs : null, permit, purpose,
      }, fitNotes);
      if (!made.ok) return made.reason;
      const b: SheetBuild = { bytes: made.bytes, notes: fitNotes };
      fileOf.set(b, made.fileName);
      return b;
    };
    let busy = false;
    let closed = false;
    exportBtn.disabled = true;
    this._mapPdfDialogOpen = true;
    const { handle, preview } = openSheetPreviewDialog({
      title: 'Contour map sheet (PDF)', settings: body, footer, returnFocusTo: triggerBtn, name: 'Contour map sheet', build: makeSheet, delayMs: 800,
      onChange: () => { exportBtn.disabled = busy || !preview.current(); },
      // Why no page can be made is said beside Export as well as in place of the page.
      onReason: (why) => { errLine.textContent = why ?? ''; errLine.style.display = why ? '' : 'none'; },
      onPending: pending.say,
      explain: (err) => (err instanceof Error && err.name === 'TerrainRefusalError' ? err.message : `The PDF could not be made, so nothing was saved. ${RELOAD_ADVICE}`),
      onClose: () => { closed = true; this._mapPdfDialogOpen = false; },
    });

    cancelBtn.addEventListener('click', () => handle.close());

    exportBtn.addEventListener('click', () => {
      const shown = preview.current();
      const fileName = shown ? fileOf.get(shown) : undefined;
      if (busy || !shown || !fileName) return;
      void (async (): Promise<void> => {
        errLine.style.display = 'none';
        busy = true;
        exportBtn.disabled = true;
        cancelBtn.disabled = true;
        const restoreLabel = exportBtn.textContent ?? 'Export PDF';
        // The first export of a file waits for its source checksum; say so.
        showBusyScan(exportBtn, terrainSourceDigestReady(this._cb) ? 'Exporting…' : 'Checking the source file…');
        const stop = (reason: string | null): void => {
          // Nothing was written: keep the dialog open, say why, and keep none
          // of the entered values as if the sheet had been exported.
          if (reason) { errLine.textContent = reason; errLine.style.display = ''; }
          busy = false;
          cancelBtn.disabled = false;
          exportBtn.textContent = restoreLabel;
          exportBtn.disabled = !preview.current();
        };
        try {
          const again = await makeSheet();
          // Closed while the sheet was checked: the user changed their mind.
          if (closed) return;
          if (typeof again === 'string') { stop(again); return; }
          if (!sameBytes(again.bytes, shown.bytes)) {
            stop('The contours changed since this page was made. Check the new page, then export.');
            preview.changed();
            preview.showPreview();
            return;
          }
          triggerDownload(new Blob([shown.bytes as BlobPart], { type: 'application/pdf' }), fileName);
          // Remember the chosen style as the default for subsequent quick exports.
          // A manual pick uses the default generalization tolerance, so clear any
          // per-purpose tolerance a prior Studio export had adopted.
          this._contourStyle = styleSel.value as ContourShapeStyle;
          this._contourGeneralizeToleranceCells = undefined;
          // Remember the user's choices: the paper on this device, the rest for this tab.
          prepared.keep(preparedInput.value);
          preparedKept.keep(preparedInput.value, rememberBox.checked);
          keepMapSheetPaper({ sheet: sheetSel.value as SheetSize, orientation: orientSel.value as SheetOrientationChoice, background: backgroundSel.value as SheetBackground });
          setSheetStyle(sheetStyleSel.value as MapSheetStyleChoice);
          notes.keep(notesInput.value);
          handle.close();
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error('OpenLiDARViewer: map sheet export failed.', err);
          stop(err instanceof Error && err.name === 'TerrainRefusalError' ? err.message : `The PDF could not be made, so nothing was saved. ${RELOAD_ADVICE}`);
        }
      })();
    });
  }

  /** The contour map sheet's bytes, for the dialog's preview and Export (mapSheetBuild.ts). */
  private async _buildMapPdf(result: AnalyseContoursResult, opts: MapSheetChoices, fitNotes?: string[]): Promise<MapSheetMade> {
    return (await loadMapSheetBuild()).buildMapSheet(this._mapSheetEnv(), result, opts, fitNotes);
  }

  private readonly _mapSheetEnv = (): MapSheetEnv => ({
    mapContext: () => this._cb.getMapContext?.(), basename: () => this._cb.getExportBasename?.(), digests: (res) => terrainExportDigests(this._cb, res),
    analysedBasis: this._contourFrame?.analysedBasis ?? null, groundIsDerived: this._contourFrame?.groundIsDerived !== false,
    refusal: () => (this._refuseForeignScanExport() ? ((b) => (b ? FRESHNESS_REFUSALS[b] : true))(this._freshnessBreach()) : null),
  });

  /** What maps of the current result state and draw, for pages made outside this panel. Null with no current result. */
  mapSheetSource(): { readonly result: AnalyseContoursResult; readonly env: MapSheetEnv; readonly frame: LaunchFrameContext | null } | null {
    const result = this.currentResultForProvenance();
    return result && { result, env: this._mapSheetEnv(), frame: this._contourFrame };
  }

  /**
   * A minimal "Planned" section — a quiet tag row of upcoming capabilities.
   * No per-item explanations, no badges, not interactive (so there are no
   * dead buttons), and short enough not to read as an itemised spec.
   */
  private _buildRoadmap(): HTMLElement {
    const wrap = el('div', { className: 'olv-analyse-roadmap' });
    wrap.append(section('Planned'));
    const tags = el('div', { className: 'olv-analyse-plan' });
    // Only what the app does not do. Scans that are not in a common frame are
    // not registered to each other or reprojected, and the mount refuses a CRS
    // mismatch (see KNOWN_LIMITATIONS).
    for (const item of [
      'Scan-to-scan registration',
      'Cross-CRS reprojection to a common frame',
    ]) {
      tags.append(el('span', { className: 'olv-analyse-plan-tag', text: item }));
    }
    wrap.append(tags);
    return wrap;
  }

  /**
   * The verdict-led "Data Fitness" scorecard: ONE plain verdict + a six-row
   * traffic-light scorecard (friendly metaphor icon + shape-distinct tone glyph
   * + plain summary) + the caveats, shown open by default. Sourced from the same result
   * the panel already computes — no new analysis.
   */
  private _renderFitness(): void {
    this._fitnessRow.replaceChildren();
    this._fitnessMore.replaceChildren();
    const r = this._result;
    this._runUsability = null;
    this._footer?.classList.remove('olv-hidden');
    setStreamingScopeBannerShown(false);
    if (!r) {
      this._partsListener?.();
      return;
    }
    const a = terrainAssessment(r);
    const t = r.cellStatusTally;
    const covered = t.measured + t.interpolated + t.lowConfidence + t.edgeRisk;
    const densityFloor = densityReferenceFloorFor(r.accuracyStandards.densityReferenceFloorsMet, this._contourFrame?.analysedBasis, r.dtm.coverageMode);
    const hasClass = providedGroundClass(r, this._activeProducerClasses());
    // Whether the source linear unit is confirmed — the same gate every other
    // unit consumer applies (`isLinearUnitKnown`, which the resolved factor in
    // the map context is set from; a centimetre grid is known by its factor). An unknown-unit or
    // CRS-less scan carries the inert placeholder factor 1, so the density
    // (pts/m²) and vertical-accuracy (m) verdicts would silently assert metres;
    // pass the flag so scanFitness holds those metric claims and discloses the
    // assumption instead of stamping a bare "pts/m²" / "m".
    const unitKnown = this._cb.getMapContext?.()?.resolvedUnitToMetres != null;
    // What the grade ran on. The grid's coverageMode reads 'full' whenever the
    // grid spans the extent, but the gather strides a large cloud down to a
    // sample first; the core records that stride as its density-scaling
    // warning, and the ground filter's analysed count (+ the returns it
    // excluded by class) is the size of that sample.
    const strided = r.warnings.some((w) => w.includes('uniform-stride assumption'));
    const scanId = this._cb.getActiveScanId?.() ?? null;
    const featureCloud = scanId ? this._cb.getFeatureCloud?.(scanId) ?? null : null;
    // A run over other scans or under a clip states its own loaded total and
    // shares; the active scan's would describe points the run did not read.
    const run = runPointBasis(this._contourFrame, featureCloud?.pointCount ?? null);
    const residentPointCount = run ? run.loadedPointCount : featureCloud?.pointCount ?? null;
    // On a reduced load the share comes from the decoded records' classes while
    // they are unedited, on a truncated file from all the points read, and
    // names its basis (classShareBasis.ts).
    const shares = !run && featureCloud && r.unclassifiedFraction != null ? cloudClassShareBasis(featureCloud) : null;
    // Mean analysed returns per MEASURED cell, from the grid's own per-cell
    // counts (unscaled). Gates the median/mean regularity readout.
    let countSum = 0;
    for (let i = 0; i < r.dtm.counts.length; i++) if (r.dtm.coverage[i] === 2) countSum += r.dtm.counts[i];
    const meanCountsPerMeasuredCell =
      r.cellMetrics.measuredCellCount > 0 ? countSum / r.cellMetrics.measuredCellCount : null;
    const inputs: FitnessInputs = {
      status: a.status,
      score: a.scoreKnown ? a.score : null,
      crsKnown: !!r.quality.crsKnown,
      datumKnown: !!r.quality.datumKnown,
      crsName: r.dtm.crs,
      datumName: r.dtm.verticalDatum,
      measuredFraction: covered > 0 ? t.measured / covered : null,
      groundDensityPerM2: Number.isFinite(r.cellMetrics.meanDensity) ? r.cellMetrics.meanDensity : null,
      medianGroundDensityPerM2: Number.isFinite(r.cellMetrics.medianDensity) ? r.cellMetrics.medianDensity : null,
      // Withheld when the vertical scale did not resolve: the residuals are then
      // in source Z units, and the 'm' below would mislabel them.
      verticalRmse: fitnessVerticalRmse(r),
      verticalScaleResolved: r.verticalScaleResolved,
      notSurveyGrade: true,
      unit: 'm',
      unitToMetres: 1,
      unitKnown,
      // The measured share of ASPRS 0/1 returns, not the mere presence of the
      // attribute. A raw airborne tile carries a code on every point and is
      // still almost entirely code 1; reporting 0 there stamped a green
      // "0% unclassified" on a scan that was 95% unclassified.
      unclassifiedFraction: namesItsPoints(shares) ? unclassifiedShare(shares) : r.unclassifiedFraction,
      unclassifiedBasis: run ? run.sharePhrase : shares?.phrase ?? null,
      hasGroundClass: hasClass,
      // The run's own ground fact, so the verdict never reads Ready under a Review DTM.
      groundIsDerived: this._contourFrame?.groundIsDerived === true, groundSource: r.execution?.ground.source === 'smrf' ? 'smrf' : r.execution?.ground.source === 'class-2' ? 'class-2' : undefined,
      coverageMode: r.dtm.coverageMode,
      densityReferenceFloor: densityFloor,
      densityOnSample: isSampledBasis(this._contourFrame?.analysedBasis) || r.dtm.coverageMode === 'sampled', densityOnArea: this._contourFrame?.analysedBasis?.area != null, areaImported: this._contourFrame?.analysedBasis?.area?.imported != null, densityOnTruncated: analysedEveryPointRead(this._contourFrame?.analysedBasis),
      // The result does not carry the strided sample size itself, so the row
      // states the ground returns the DTM analysed and the resident count.
      gradedBasis: {
        sampled: strided,
        gradedPointCount: null,
        analysedGroundCount: r.dtm.analyzedPointCount,
        residentPointCount,
        clipKeptPointCount: run?.clip?.kept ?? null,
        areaPointsRead: this._contourFrame?.analysedBasis?.area?.pointsInside ?? null,
        truncatedPointsRead: analysedEveryPointRead(this._contourFrame?.analysedBasis) ? this._contourFrame?.analysedBasis?.readPointCount ?? null : null,
      },
      meanCountsPerMeasuredCell,
      assessmentLimiters: a.limiters,
      // A run with no lines is ready for the DEM only, as Contours and Map sheet are blocked.
      noLinesReason: noLinesReason(r),
      exportReady: assessmentOnBasis(a, this._contourFrame?.analysedBasis, r.dtm.coverageMode).exportReadiness === 'Ready',
    };
    const f = buildScanFitness(inputs);
    this._runUsability = { tier: a.status, verdict: f.verdict };
    this._partsListener?.(); // the host's status follows the run's own verdict

    const hero = el('div', { className: `olv-fit-verdict is-${f.overallTone}${f.provisional ? ' is-provisional' : ''}` });
    hero.append(el('span', { className: 'olv-fit-verdict-text', text: f.verdict }));
    // A streaming run's verdict states the streamed-in scope; the Dataset Intelligence card reads this.
    setStreamingScopeBannerShown(f.verdict.toLowerCase().includes(LOADED_PART));
    if (f.tierBadge) hero.append(el('span', { className: 'olv-fit-badge', text: f.tierBadge }));
    this._fitnessRow.append(hero);

    // The per-dimension checks are supporting evidence for the verdict above,
    // so they sit behind one disclosure and the page leads with the verdict,
    // the products and Why?. Every row stays in the DOM.
    const checks = el('details', { className: 'olv-fit-checks' });
    const grid = el('div', { className: 'olv-fit-grid' });
    for (const d of f.dimensions) {
      const row = el('div', { className: `olv-fit-row is-${d.tone}` });
      const ico = el('span', { className: 'olv-fit-ico' });
      ico.innerHTML = fitnessIcon(d.key);
      const tone = el('span', { className: 'olv-fit-tone' });
      if (!d.ungraded) tone.innerHTML = fitnessToneGlyph(d.tone); // a figure stated without a grade carries no rating mark
      row.append(
        ico,
        el('span', { className: 'olv-fit-label', text: d.label }),
        tone,
        el('span', { className: 'olv-fit-sum', text: d.summary }),
      );
      this._hint(row, d.hint ?? d.summary);
      grid.append(row);
    }
    checks.append(
      el('summary', { className: 'olv-fit-caveats-summary', text: `Validation detail (${f.dimensions.length} checks)` }),
      grid,
      this._validationRow,
    );
    this._fitnessMore.append(checks);

    if (f.caveats.length > 0) {
      // Open by default: these notes carry the internal-consistency, datum and
      // CRS statements, which would otherwise be visible nowhere at rest. The
      // reader can still collapse the block.
      const notes = el('details', { className: 'olv-fit-caveats' });
      notes.open = true;
      notes.append(
        el('summary', {
          className: 'olv-fit-caveats-summary',
          text: `Notes (${f.caveats.length})`,
        }),
      );
      for (const c of f.caveats) {
        notes.append(el('div', { className: 'olv-fit-caveat', text: c }));
      }
      this._fitnessMore.append(notes);
    }
    // The Notes state the accuracy basis beside the RMSE; the standing footer
    // would say the same a third time, so it steps back while they show.
    // Exports keep their own suitability wording.
    this._footer?.classList.toggle('olv-hidden', f.caveats.includes(INTERNAL_CONSISTENCY_CAVEAT));
  }


  private _renderRecommend(): void {
    const r = this._result!;
    const g = r.gridRecommendation;
    const line = (text: string) => el('div', { className: 'olv-analyse-reco', text });
    // Withheld when no linear unit resolved: the grid ladder is in metres, so
    // any number would be chosen for a site of the wrong size.
    if (g === null) {
      this._recommendRow.replaceChildren(line('No grid recommendation: confirm the source CRS first (the ladders are in metres).'));
      return;
    }
    // The grid comes from a metre ladder fed converted extents: metres always.
    this._recommendRow.replaceChildren(line(`Recommended grid: ${g.cellSizeM} m`));
    // The interval is the gate's, the figure the readiness card shows and the
    // run uses, in the scan's vertical unit (a foot scan adds metres, as the
    // Studio does). The grid recommender's own metre-ladder interval is a
    // different rule and read "0.5 m" under a "1 ft" card. When the gate offers
    // no interval, the quality reasons say why.
    const rec = r.gate.recommendedM;
    if (rec == null) return;
    const vm = this._cb.getMapContext?.()?.verticalUnitToMetres;
    const unit = intervalOptionUnit(vm);
    const metres = unit === 'ft' && vm != null ? ` (${Number.parseFloat((rec * vm).toFixed(3))} m)` : '';
    this._recommendRow.append(line(`Recommended contour interval: ${rec} ${unit}${metres}`));
  }

  private _renderQualityReasons(): void {
    this._qualityRow.replaceChildren();
    for (const reason of this._result!.quality.reasons) {
      this._qualityRow.append(el('div', { className: 'olv-analyse-reason', text: reason }));
    }
  }


  /** Enable/disable export by the quality gate; set the note + legend. */
  private _renderExportGate(): void {
    const r = this._result!;
    const e = r.quality.exportReadiness;
    const hasFeatures = r.model.features.length > 0;
    const blocked = e === 'blocked' || !hasFeatures;
    for (const b of this._exportButtons) b.disabled = blocked;
    // The DEM raster export is independent of the contour gate — it only needs
    // a surface to exist: covered DTM cells, or measured tops with no ground.
    const hasDtm = r.dtm.coverage.some((c) => c !== 0);
    const hasDem = hasDtm || (r.surface?.dsm?.coveredCells ?? 0) > 0;
    this._demButton.disabled = !hasDem;
    // The Intelligence Report is gated the same way as the DEM — it only needs an
    // analysis to summarise; it honestly reports a preview/blocked verdict.
    this._reportButton.disabled = !hasDtm;
    this._reportButton.title = hasDtm
      ? REPORT_BUTTON_TITLE
      : 'No covered DTM cells to report on';
    this._demButton.title = hasDem
      ? DEM_BUTTON_TITLE
      : 'No terrain or surface cells to export';
    // Show the verdict written into the exported DEM, including the analysis point budget.
    const coverageMode = r.dtm.coverageMode;
    const rawAssessment = terrainAssessment(r);
    const assessment = assessmentOnBasis(rawAssessment, this._contourFrame?.analysedBasis, coverageMode);
    const demNoteApplies = hasDem && (coverageMode !== 'full' || assessment.exportReadiness !== 'Ready');
    // v0.5.5 P12 — the DEM caveat and the contour preview caveat used to
    // render as two ADJACENT banners with overlapping content ("Preliminary
    // DEM — …" stacked directly above "Preview export — not survey-grade
    // …"). When BOTH apply, they merge into one consolidated caveat that
    // states both facts; each still renders alone when only one applies.
    // No disclosed information is removed — only the duplicate framing.
    const previewNoteApplies = assessment.exportReadiness === 'Preview' && hasFeatures;
    const merged = demNoteApplies && previewNoteApplies;
    if (demNoteApplies) {
      // One short line in Contour Studio's Claim: what the exports are, why,
      // and that the README says so. It states its own limit rather than
      // relying on the claim's wording, and a blocked surface is not a preview.
      const lead = assessment.exportReadiness === 'Blocked'
        ? 'The surface did not pass its quality check, so DEM exports are not for terrain products.'
        : `${merged ? 'Contour and DEM' : 'DEM'} exports are previews, not survey-grade.`;
      this._demNote.textContent = [
        lead,
        ...previewReasons(rawAssessment.exportReadiness, assessment, coverageMode, this._contourFrame?.analysedBasis),
        readyStep(rawAssessment.exportReadiness, assessment, coverageMode, this._contourFrame?.analysedBasis),
        'The README states this too.',
      ].filter(Boolean).join(' ');
      this._demNote.style.display = '';
    } else {
      this._demNote.textContent = '';
      this._demNote.style.display = 'none';
    }
    this._legend.style.display = hasFeatures ? '' : 'none';
    const blockedReason = contourExportBlockReason(r);
    if (blockedReason) {
      this._exportNote.textContent = blockedReason;
    } else if (e === 'previewOnly' && !merged) {
      this._exportNote.textContent = 'Preview export: not survey-grade (see the reasons above).';
    } else {
      this._exportNote.textContent = '';
    }
  }

  private _buildLegend(): HTMLElement {
    const legend = el('div', { className: 'olv-analyse-legend' });
    (['solid', 'dashed', 'gap'] as const).forEach((grade) => {
      legend.append(
        el('div', {
          className: `olv-analyse-legend-item is-${grade}`,
          text: `${grade}: ${GRADE_MEANING[grade]}`,
        }),
      );
    });
    legend.append(el('div', {
      className: 'olv-analyse-legend-item',
      text: 'Sparse ground: measured, but with fewer ground returns than a typical cell. Interpolated: filled from nearby ground. Gap: too little support to trust.',
    }));
    return legend;
  }
}
