/**
 * scanStory.ts
 *
 * The "fitness-for-use" synthesis engine — ONE source of truth that turns the
 * scattered honesty signals a loaded scan already produces (terrain assessment,
 * dataset intelligence, classification state, georeferencing, capture
 * provenance) into two plain, render-ready views:
 *
 *   - {@link buildScanStory}  → the Dataset Story card: what the scan IS, how
 *     good it is, the single biggest limiter, what it's best for, what to use
 *     with caution, what isn't established, and the one next step.
 *   - {@link buildExportHealth} → the Export Health Check: a pre-hand-off summary
 *     of exactly what is about to leave the app (scope, source-vs-derived
 *     classification, CRS, datum, density, product readiness) with a single
 *     ready / caution / blocked verdict and an actionable blocker list.
 *
 * Both are pure reductions over a plain {@link ScanStoryInputs} — the caller
 * pre-flattens the runtime types (terrainAssessment, datasetIntelligence,
 * classificationCoverage, metadata) into facts, so this module stays free of
 * the engine, the DOM, and three.js, and is exhaustively unit-testable.
 *
 * Honesty contract: nothing here upgrades a verdict. Unknown stays unknown,
 * unmeasured stays unmeasured, and derived classification is never presented as
 * a producer's. The story can only ever be as confident as its inputs.
 */

import type {
  DensityBasis,
  DensityBucket,
  GroundVisibilityBucket,
  CoverageBucket,
} from '../terrain/datasetIntelligence';
import { isLinearUnitKnown, type ResolvedCrs } from '../geo/CoordinateTypes';
import { refusesHorizontalGround, validateCrsForMeasurement } from '../geo/CrsValidation';
import { derivedSupportText } from '../render/class/classifyCopy';
import { producerClassesEditedInViewer, type ClassOriginFacts } from '../model/PointCloud';
import { CLASSES_EDITED_IN_VIEWER_LABEL } from '../export/clearedClassNote';
import { areaWords, RESIDENT_SET_REASON, type BasisHold } from '../terrain/export/analysedBasis';
import { truncationOf, type Truncation } from '../io/truncation';

/** Surface-quality / fitness tier, mirroring terrainAssessment's axis. */
export type FitnessTier = 'Good' | 'Preview' | 'Limited' | 'Blocked' | 'Unknown';

/** One graded terrain/inspection product (Profiles, DTM export, …). */
export interface StoryProduct {
  readonly label: string;
  readonly status: 'Ready' | 'Preview' | 'Blocked';
}

/** The flattened facts the synthesis reduces. Every field optional — a partial
 *  scan still tells a partial, honest story. */
export interface ScanStoryInputs {
  /** Capture-type label from provenance, e.g. "Aerial / airborne ALS". */
  readonly captureLabel?: string;
  /** Source point count (the whole cloud, not the resident subset). */
  readonly pointCount?: number;
  /** Bounding-box area in m² (NaN/absent ⇒ omitted from the headline). */
  readonly areaM2?: number;
  /**
   * Area the data covers in m², from the terrain grid (covered cells × cell
   * area). Absent when no analysis has run; the headline then states the
   * bounding box alone.
   */
  readonly dataAreaM2?: number;
  /**
   * Scans the terrain run read together, when more than one. The data area
   * then covers all of them, while the point count and bounding box are the
   * active scan's, so the headline states the two apart.
   */
  readonly dataAreaScanCount?: number;
  /** Surface-quality verdict from terrainAssessment. */
  readonly surfaceTier?: FitnessTier;
  /** The terrain/inspection product grades (the bestFor / caution / not split). */
  readonly products?: readonly StoryProduct[];
  /** Dataset-intelligence buckets. */
  readonly density?: DensityBucket;
  /**
   * Which measure the density tier came from. A flat scan is tiered on points
   * per m², so the row is named for that rather than claiming pts/m³. Absent
   * reads as volumetric, the historical behaviour.
   */
  readonly densityBasis?: DensityBasis;
  readonly groundVisibility?: GroundVisibilityBucket;
  readonly coverageMode?: CoverageBucket | 'unknown';
  /**
   * The streamed source's hierarchy is whole and every record it declares is
   * now resident while the coverage is still 'resident-only': the terrain
   * result read part of the stream and the rest loaded after it. The items then ask for a re-run, not
   * for more streaming (see {@link storyCoverageFields}).
   */
  readonly streamComplete?: boolean;
  /**
   * The point export reads every point inside a Keep inside clip box from the
   * streamed file (Convert at full resolution ticked): the point export is not
   * limited to the streamed-in part, though terrain products still are.
   */
  readonly pointExportFullRead?: boolean;
  /**
   * The active scan is a truncated file: it holds fewer records than its header
   * declares. Its figures describe the points read, not a sample, so the scope
   * names the truncated file (see {@link storyCoverageFields}).
   */
  readonly coverageTruncated?: boolean;
  /** The truncated file is a stream from disk, which gives no point export. */
  readonly truncatedStream?: boolean;
  /** Georeferencing knowledge. */
  readonly crsKnown?: boolean;
  readonly datumKnown?: boolean;
  /**
   * The local frame the scan declares (a WKT LOCAL_CS or ENGCRS name), read
   * only when `crsKnown` is false: the coordinate system is then a local frame
   * with no tie to the Earth, not unknown.
   */
  readonly localFrameName?: string | null;
  /**
   * Classification provenance + (for derived) its 0..1 confidence. `edited`:
   * the producer's classes with hand edits made in the viewer (see
   * {@link storyClassification}).
   */
  readonly classification?: 'none' | 'source' | 'edited' | 'cleared' | 'derived' | 'unknown';
  readonly classConfidence?: number | null;
  /**
   * Export readiness of the latest terrain run, as the Analyse panel states it
   * on the analysed basis. Absent before a run. Terrain products are not
   * export-ready here while the panel says Preview.
   */
  readonly terrainExportReadiness?: 'Ready' | 'Preview' | 'Blocked';
  /**
   * The panel's reason when the analysed basis alone (a sample, a drawn area)
   * holds an otherwise Ready run at Preview. Listed as an item to review.
   */
  readonly terrainBasisNote?: string;
  /** What part of the scan that basis read (a drawn area, a clip box, a truncated file, a sample). */
  readonly terrainBasisHold?: BasisHold;
  /** With an 'area' hold: the outline came from a boundary file and was not drawn. */
  readonly terrainAreaImported?: boolean;
  /**
   * The truncated scans the latest terrain run read, by name. When the active
   * scan is complete, a truncated basis is another scan's, so the story names
   * it as the run's basis and the active scan keeps its own scope.
   */
  readonly terrainBasisTruncatedScans?: readonly string[];
  /**
   * The analysed scan is streamed: 'copc' when Export can read every point
   * inside a clip box from it at full resolution, 'other' for any other
   * stream. Absent for a loaded scan. See {@link basisStreamOf}.
   */
  readonly terrainBasisStream?: 'copc' | 'other';
  /**
   * Why the latest terrain run is out of date (the classes, the coordinate
   * system or the clip box changed after it ran), or absent while it is
   * current. Its exports wait for a new run, so the Story recommends none of
   * its products and the review lists this on any scope.
   */
  readonly terrainStaleNote?: string;
  /**
   * Why the latest run's terrain verdict sits below Good when the panel names
   * one cause for it: ground from the SMRF filter, not the producer's class 2,
   * or the quality gate's own Preview cause. The same wording the Terrain panel
   * and the report give; absent otherwise.
   */
  readonly terrainVerdictNote?: string;
  /** The step of 32-bit source coordinates caps the surface at Preview. */
  readonly sourceStepCap?: boolean;
  /**
   * Why the latest current terrain run drew no contour lines, or absent when it
   * drew some. Its contour sheet and PNG are refused, so the review names the
   * DEM as the only terrain product ready and lists this reason.
   */
  readonly noContourReason?: string;
}

/** The terrain report's Best for uses on a Preview surface, as Story labels. */
export const PREVIEW_BEST_FOR: readonly string[] = ['Profile review', 'Measurement', 'Terrain inspection'];

/** The same uses when the surface is capped by the step of 32-bit source coordinates: measurement is not one of them. */
export const STEP_BEST_FOR: readonly string[] = ['Profile review', 'Terrain inspection'];

/** The terrain report's Best for use on a Limited surface, as a Story label. */
export const LIMITED_BEST_FOR: readonly string[] = ['Visual inspection only'];

/** The Dataset Story — render-ready. */
export interface ScanStory {
  readonly headline: string;
  readonly assessment: FitnessTier;
  readonly primaryLimiter: string;
  /** Why the terrain verdict sits where it does, as the Terrain panel states it; absent when there is none. */
  readonly verdictCause?: string;
  readonly bestFor: readonly string[];
  readonly useCaution: readonly string[];
  readonly notRecommended: readonly string[];
  readonly notEstablished: readonly string[];
  readonly nextStep: string;
}

/** Export Health verdict + the per-axis rows the panel renders. */
export type HealthVerdict = 'ready' | 'caution' | 'blocked';
export type HealthTier = 'good' | 'caution' | 'blocked' | 'info';

export interface ExportHealthRow {
  readonly label: string;
  readonly value: string;
  readonly tier: HealthTier;
  /** An item's sentence already states this row's fact, so the panel leaves the row out. */
  readonly restatesItem?: boolean;
}

/**
 * One thing to review before hand-off, with its fix in the same line. `wrong`
 * marks a condition that makes the export itself wrong (a failed gate); every
 * other item only limits what the export can be used for.
 */
export interface ExportHealthItem {
  readonly text: string;
  readonly wrong: boolean;
  /** The in-panel control that fixes it, when there is one. */
  readonly remedy?: 'full-resolution';
}

export interface ExportHealth {
  readonly verdict: HealthVerdict;
  readonly rows: readonly ExportHealthRow[];
  /** Actionable "double-check this before hand-off" lines (caution/blocked only). */
  readonly blockers: readonly string[];
  /** The same lines with their tone; `blockers` is their text. */
  readonly items: readonly ExportHealthItem[];
}

/** What the story reads off a stream: its point counts, and whether its hierarchy is whole. */
export type StreamCounts = {
  readonly residentPointCount: number;
  readonly sourcePointCount: number | null;
  readonly octree: { readonly isComplete: boolean };
  /** Set when the stream's file was not read whole (`StreamingSource.truncation`). */
  readonly truncation?: Truncation | null;
};

/**
 * The coverage a streamed scan's story states. The dataset summary marks a
 * stream 'resident-only' when it attaches and does not revisit it. Once its
 * hierarchy is whole and every record the source declares is resident
 * ({@link streamFullyLoaded}), the scope is the full cloud. The export
 * panel's reduced-view check ({@link streamIsReducedView}) uses the same test,
 * so its point basis reads "full file" only then.
 */
export function storyCoverage(
  bucket: CoverageBucket | undefined,
  stream: StreamCounts | null | undefined,
): CoverageBucket | undefined {
  if (bucket !== 'resident-only' || !stream) return bucket;
  return streamFullyLoaded(stream) ? 'full' : bucket;
}

/**
 * The stream's hierarchy is whole and every record it declares is resident.
 * A terrain run is stamped 'resident-only' unless its hierarchy is whole, so a
 * re-run can only clear that stamp when this is true. A preview sample shown
 * while a file's index builds is never whole. False when the total is unknown.
 */
export function streamFullyLoaded(stream: StreamCounts | null | undefined): boolean {
  if (!stream || !stream.octree.isComplete) return false;
  const total = stream.sourcePointCount;
  return total !== null && Number.isFinite(total) && total > 0 && stream.residentPointCount >= total;
}

/**
 * The export panel's reduced-view check for a streamed scan with no active
 * static cloud. A stream is reduced until {@link streamFullyLoaded}, so a
 * preview sample or a partly streamed cloud reads "display sample", as the
 * story's scope does. False when no stream is attached.
 */
export function streamIsReducedView(stream: StreamCounts | null | undefined): boolean {
  return stream != null && !streamFullyLoaded(stream);
}

/**
 * The story coverage for the scan in view. An active static cloud keeps the
 * summary's bucket as it is; only a streamed scan is read by its resident count.
 * A terrain result computed on part of a stream (`runCoverage` 'resident-only')
 * keeps the scope at 'resident-only' after the rest streams in, so the story
 * still says the result needs a re-run.
 */
export function storyCoverageFor(
  bucket: CoverageBucket | undefined,
  activeCloud: object | null | undefined,
  stream: StreamCounts | null | undefined,
  runCoverage?: CoverageBucket,
): CoverageBucket | undefined {
  if (activeCloud) return bucket;
  return runCoverage === 'resident-only' ? 'resident-only' : storyCoverage(bucket, stream);
}

/**
 * The story's coverage fields for the scan in view: {@link storyCoverageFor},
 * plus `streamComplete` when a terrain run on part of a stream is still on
 * screen after the whole stream has loaded ({@link streamFullyLoaded}).
 */
export function storyCoverageFields(
  bucket: CoverageBucket | undefined,
  activeCloud: object | null | undefined,
  stream: StreamCounts | null | undefined,
  runCoverage?: CoverageBucket,
): Pick<ScanStoryInputs, 'coverageMode' | 'streamComplete' | 'coverageTruncated' | 'truncatedStream'> {
  const coverageMode = storyCoverageFor(bucket, activeCloud, stream, runCoverage);
  const complete = !activeCloud && coverageMode === 'resident-only' && streamFullyLoaded(stream);
  // The summary files a truncated file under 'sampled' (or 'display-sample'
  // when also reduced for display); the cloud itself says it is truncated.
  const truncated = activeCloud ? truncationOf(activeCloud as Parameters<typeof truncationOf>[0]) !== null : !!stream?.truncation;
  return { coverageMode, ...(complete ? { streamComplete: true } : {}), ...(truncated ? { coverageTruncated: true, ...(activeCloud ? {} : { truncatedStream: true }) } : {}) };
}

/**
 * The active scan is a truncated file, from its load. The basis of the latest
 * run does not decide it: that run may have read a truncated scan beside the
 * active one, or in its place (see {@link runReadTruncatedScan}).
 */
function truncatedScan(i: ScanStoryInputs): boolean {
  return i.coverageMode !== 'resident-only' && i.coverageTruncated === true;
}

/** The latest run's basis is a truncated file and the active scan is not: the run read another, truncated scan. */
function runReadTruncatedScan(i: ScanStoryInputs): boolean {
  return i.terrainBasisHold === 'truncated' && i.coverageTruncated !== true;
}

/** The run's truncated basis, naming the truncated scans it read when they are known. */
function truncatedRunNote(names: readonly string[] = []): string {
  const what = names.length > 1 ? `truncated files, ${names.join(' and ')}` : names.length === 1 ? `a truncated file, ${names[0]}` : 'a truncated file';
  return `The latest terrain run read ${what}: only the points read from ${names.length > 1 ? 'them' : 'it'} are available, so a whole-dataset result is not claimed.`;
}

/** A truncated file reduced for display: a sample of the points read. */
const TRUNCATED_DISPLAY_SAMPLE = 'Truncated file, display sample';

/** The scope line by what the source really is: only a stream "streams". */
export function scopeItem(mode: ScanStoryInputs['coverageMode'], streamComplete?: boolean, truncated = false, truncatedStream = false): string {
  if (truncated && truncatedStream) return 'Truncated file: figures describe the points read, and no points can be exported at full resolution.';
  if (truncated && mode === 'display-sample') return `${TRUNCATED_DISPLAY_SAMPLE}: tick Convert at full resolution to write every point read.`;
  if (truncated) return 'Truncated file: only the points read are written. Open the complete file for the whole dataset.';
  if (mode === 'resident-only' && streamComplete) {
    return 'Terrain result covers the streamed-in part only: run Analyse again now that the full cloud is loaded.';
  }
  if (mode === 'resident-only') return 'Streamed-in part only: let the full cloud stream in before hand-off.';
  if (mode === 'display-sample') return 'Display sample: tick Convert at full resolution to write every point.';
  return 'Sampled analysis: figures describe a sample of the points, not every point.';
}

// ── small local formatters (kept here so the module is dependency-light) ──────

function formatCount(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return 'unknown count';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M points`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K points`;
  return `${Math.round(n)} points`;
}

function formatArea(m2: number | undefined): string | null {
  if (m2 === undefined || !Number.isFinite(m2) || m2 <= 0) return null;
  if (m2 >= 1_000_000) return `${(m2 / 1_000_000).toFixed(2)} km²`;
  if (m2 >= 10_000) return `${(m2 / 10_000).toFixed(2)} ha`;
  // Below 10 m² a whole-metre round loses the figure (a 0.33 m² object scan
  // read "0 m²"), so keep two significant figures there.
  if (m2 < 10) return `${m2.toLocaleString('en-US', { maximumSignificantDigits: 2 })} m²`;
  return `${Math.round(m2)} m²`;
}

/**
 * Footprint area in square metres, or `undefined` when it cannot be claimed.
 *
 * `spanX`/`spanY` are horizontal extents in the source CRS's linear unit. The
 * area is returned only when that unit is known: an unknown unit would report a
 * raw span² as if it were metres — a foot grid reads ~10.76x too large — so
 * this fails closed and the caller shows no area rather than a wrong one. A
 * frame whose X and Y are not ground metres (a Web or World Mercator grid, a
 * geocentric frame) states no area either.
 */
export function footprintAreaM2(
  spanX: number,
  spanY: number,
  crs: ResolvedCrs | { readonly linearUnit: string; readonly linearUnitToMetres?: number } | null | undefined,
): number | undefined {
  if (!crs || !isLinearUnitKnown(crs)) return undefined;
  if ('kind' in crs && refusesHorizontalGround(validateCrsForMeasurement(crs).validity)) return undefined;
  const toM = crs.linearUnitToMetres ?? 1;
  const area = spanX * spanY * toM * toM;
  return Number.isFinite(area) && area > 0 ? area : undefined;
}

// ── Dataset Story ─────────────────────────────────────────────────────────────

/**
 * Pick the SINGLE biggest thing holding the scan back, in severity order, so the
 * card leads with the one fact that most shapes how the scan can be used. Order
 * matters: a streaming preview dominates (everything below it is provisional),
 * then ground/density (terrain reliability), then georeferencing (export only).
 */
function primaryLimiter(i: ScanStoryInputs): string {
  if (i.terrainStaleNote) return i.terrainStaleNote;
  if (i.surfaceTier === 'Blocked') return 'Surface quality: no usable bare-earth model';
  // A drawn-area run read every point inside the area from the source: the
  // area is its limit, and more streaming does not change it.
  if (i.coverageMode === 'resident-only' && i.terrainBasisHold === 'area') return i.terrainBasisNote ?? areaWords(DRAWN_AREA_LIMITER, i.terrainAreaImported === true);
  if (i.coverageMode === 'resident-only') return 'Partial coverage: the analysis is a streaming preview';
  if (truncatedScan(i)) {
    return i.coverageMode === 'display-sample'
      ? `${TRUNCATED_DISPLAY_SAMPLE}: figures describe a sample of the points read`
      : 'Truncated file: figures describe the points read, not the whole file';
  }
  if (i.coverageMode === 'sampled') return 'Sampled analysis: figures describe a sample of the points';
  if (i.coverageMode === 'display-sample') return 'Display sample: figures describe a sample of the file';
  // Another scan the run read is truncated: the run's basis, named, not the active scan's.
  if (runReadTruncatedScan(i)) return truncatedRunNote(i.terrainBasisTruncatedScans);
  // The analysed basis (a clip box, a drawn area, a resident streaming set) holds the run at Preview.
  if (i.terrainBasisNote) return i.terrainBasisNote;
  if (i.groundVisibility === 'poor' || i.groundVisibility === 'fair') {
    return 'Ground visibility: bare earth is partly obscured';
  }
  if (i.density === 'sparse') return 'Low point density';
  if (i.terrainVerdictNote && i.surfaceTier !== undefined && i.surfaceTier !== 'Unknown') return i.terrainVerdictNote;
  if (i.surfaceTier === 'Limited' || i.surfaceTier === 'Preview') {
    return 'Surface quality: below export grade';
  }
  if (i.crsKnown === false) return localFrame(i) ? `Local frame ${localFrame(i)}: exports cannot be georeferenced` : 'No coordinate system: exports cannot be georeferenced';
  if (i.datumKnown === false) return 'Vertical datum unknown';
  if (i.surfaceTier === 'Good') return 'None: full quality within its capture limits';
  return 'Not yet analysed';
}

/** The limiter when a drawn-area run on a streamed scan states no basis reason of its own. */
const DRAWN_AREA_LIMITER = 'Drawn area only: the analysis read the drawn area, not the whole scan';

/** The region a drawn-area or clip-box run measured, as the headline names it. */
function drawnRegion(i: ScanStoryInputs): string | null {
  if (i.terrainBasisHold === 'area') return areaWords('drawn area', i.terrainAreaImported === true);
  return i.terrainBasisHold === 'clip' ? 'clip box' : null;
}

/** On a streamed scan a drawn-area run read every point in the area: streaming limits only point exports. */
const DRAWN_AREA_EXPORT_ITEM = 'Drawn area only: the terrain products cover the drawn area, not the whole scan.';
const STREAMED_TERRAIN_ITEM = 'Terrain products cover the streamed-in part only: let the full cloud stream in and run Analyse again before hand-off.';
const STREAMED_POINT_EXPORT_ITEM = 'Point exports of this scan hold the streamed-in points only: let the full cloud stream in before a point export.';

/** The step that lifts a truncated file: the missing records are not in it. */
const TRUNCATED_NEXT_STEP = 'Open the complete file, then run Analyse on it for a whole-dataset result.';

/** The step that lifts a run held by another scan's truncated file, naming that scan when it is known. */
function truncatedRunStep(names: readonly string[] = []): string {
  return `Open the complete ${names.length > 0 ? names.join(' and ') : 'file'}, then run Analyse again for a whole-dataset result.`;
}

/** The one most-useful next action, derived from the primary limiter. */
function nextStep(i: ScanStoryInputs): string {
  if (i.terrainStaleNote) return 'Run Analyse again to bring the terrain result up to date.';
  if (i.surfaceTier === 'Blocked') return 'Re-capture or densify: the current surface has too little bare earth.';
  if (i.coverageMode === 'resident-only' && i.terrainBasisHold === 'area') return basisNextStep(i);
  if (i.coverageMode === 'resident-only' && i.streamComplete) return 'Run Analyse again now that the full cloud is loaded.';
  if (i.coverageMode === 'resident-only') return 'Let the full cloud stream in, then re-run the analysis for a settled result.';
  if (truncatedScan(i)) return TRUNCATED_NEXT_STEP;
  if (i.coverageMode === 'sampled') return 'Run terrain on a smaller tile so every point is read.';
  if (i.coverageMode === 'display-sample') return 'Convert to COPC/EPT, or open a smaller tile, so every point is read.';
  if (runReadTruncatedScan(i)) return truncatedRunStep(i.terrainBasisTruncatedScans);
  if (i.terrainBasisNote) return basisNextStep(i);
  if (i.groundVisibility === 'poor' || i.groundVisibility === 'fair') {
    return 'Capture more exposed ground, or validate the surface against control points.';
  }
  if (i.density === 'sparse') return 'Use a denser capture if you need reliable terrain products.';
  if (i.crsKnown === false) {
    return localFrame(i)
      ? 'Assign a coordinate system tied to the Earth to enable georeferenced export.'
      : 'Set the coordinate system to enable georeferenced export.';
  }
  if (i.datumKnown === false) return 'Provide the vertical datum before any survey hand-off.';
  return 'Validate against ground control before any survey-grade use.';
}

/**
 * The step that lifts a run held at Preview by its analysed basis. A streamed
 * scan stays a resident set on any re-run, so only a file read whole lifts it.
 * A loaded scan is lifted by a run with no clip box. A truncated basis has its
 * own step before this: the active scan's file, or another scan the run read.
 */
function basisNextStep(i: ScanStoryInputs): string {
  const stream = i.terrainBasisStream
    ?? (i.terrainBasisHold === 'area' ? 'copc' : i.terrainBasisNote === RESIDENT_SET_REASON ? 'other' : undefined);
  if (stream === 'copc') return 'Export the area you need at full resolution, then open that file and run Analyse on it for a result on every point.';
  if (stream === 'other') return 'Open a tile small enough to load whole, then run Analyse on it for a result on every point.';
  if (i.terrainBasisHold === 'clip') return 'Run Analyse on the whole scan, with no clip box, for a whole-dataset result.';
  return 'Run terrain on a smaller tile so every point is read.';
}

/**
 * {@link ScanStoryInputs.terrainBasisStream} for the scan in view: undefined
 * when a loaded scan is active or nothing streams. `fullResolutionRead`: the
 * stream's decoder is open and no loaded scan sits beside it, as the Export
 * tab requires for a full-resolution read.
 */
export function basisStreamOf(
  activeCloud: object | null | undefined,
  stream: { readonly kind: string } | null | undefined,
  fullResolutionRead: boolean,
): ScanStoryInputs['terrainBasisStream'] {
  if (activeCloud || !stream) return undefined;
  return stream.kind === 'copc' && fullResolutionRead ? 'copc' : 'other';
}

/** The declared local frame's name when the coordinate system is not known, else null. */
function localFrame(i: ScanStoryInputs): string | null {
  return i.crsKnown === false && i.localFrameName ? i.localFrameName : null;
}

/** Things this viewer never establishes, named so they are not assumed. */
function notEstablished(i: ScanStoryInputs): string[] {
  const out = ['Vertical accuracy (never measured in-app)'];
  if (i.crsKnown === false) out.push(localFrame(i) ? `Georeferencing (local frame ${localFrame(i)})` : 'Coordinate system (CRS)');
  if (i.datumKnown === false) out.push('Vertical datum');
  return out;
}

/**
 * The story's density fields from a Dataset Intelligence reading. Kept here so
 * the bucket and the measure behind it always travel together — a tier shown
 * without its basis is what lets a pts/m² number get labelled "volumetric".
 */
export function densityStoryFields(
  density: { readonly bucket: DensityBucket; readonly basis: DensityBasis } | undefined,
): Pick<ScanStoryInputs, 'density' | 'densityBasis'> {
  if (!density) return {};
  return { density: density.bucket, densityBasis: density.basis };
}

export function buildScanStory(i: ScanStoryInputs): ScanStory {
  // The bounding box is not the area the data covers (a diagonal strip fills a
  // fraction of its box), so it is named; the grid's covered area leads when known.
  const box = formatArea(i.areaM2);
  const data = formatArea(i.dataAreaM2);
  const captureLabel = i.captureLabel ?? 'Point cloud';
  // A run over several scans measured its data area over all of them; the box
  // and count are the active scan's, so the two are stated apart and labelled.
  const together = data && (i.dataAreaScanCount ?? 1) > 1;
  // A run on a drawn area or a clip box measured that region only: stated apart too.
  const region = data && !together ? drawnRegion(i) : null;
  const area = data && !together && !region
    ? `${data} data area${box ? ` (${box} bounding box)` : ''}`
    : box ? `${box} bounding box` : null;
  const label = together ? `${captureLabel} (active scan)` : captureLabel;
  const own = area
    ? `${label}: ${area}, ${formatCount(i.pointCount)}`
    : `${label}: ${formatCount(i.pointCount)}`;
  const headline = together ? `${own}; ${data} data area across the ${i.dataAreaScanCount} scans analysed together`
    : region ? `${own}; ${data} data area in the ${region} analysed` : own;

  const products = i.products ?? [];
  // An out-of-date run's grades describe the scan as it was, and its exports
  // wait for a new run, so none of its products is recommended.
  const stale = !!i.terrainStaleNote;
  const ready = stale ? [] : products.filter((p) => p.status === 'Ready').map((p) => p.label);
  // With no Ready product, a Preview or Limited surface still has the uses the
  // terrain report's Best for row names, so the Story and the report give one
  // answer. Use with caution still lists the products as preliminary, as the
  // report does. A surface capped by the source step always takes them, so both
  // name its uses in the same words.
  const reportBestFor = i.sourceStepCap ? STEP_BEST_FOR : i.surfaceTier === 'Preview' ? PREVIEW_BEST_FOR : i.surfaceTier === 'Limited' ? LIMITED_BEST_FOR : null;
  const bestFor = (ready.length === 0 || i.sourceStepCap) && !stale && reportBestFor && products.length > 0
    ? reportBestFor
    : ready;
  const useCaution = stale ? [] : products.filter((p) => p.status === 'Preview').map((p) => p.label);
  const notRecommended = products.filter((p) => p.status === 'Blocked').map((p) => p.label);
  // A failed surface stays Blocked; any other verdict is not known until the run is current.
  const assessment = stale && i.surfaceTier !== 'Blocked' ? 'Unknown' : i.surfaceTier ?? 'Unknown';

  return {
    headline,
    assessment,
    primaryLimiter: primaryLimiter(i),
    ...(i.terrainVerdictNote && !stale && assessment !== 'Unknown' && assessment !== 'Good' ? { verdictCause: i.terrainVerdictNote } : {}),
    bestFor,
    useCaution,
    notRecommended,
    notEstablished: notEstablished(i),
    nextStep: nextStep(i),
  };
}

/**
 * A loaded cloud's classification as the Story and Health read it: source
 * codes of unknown origin are `unknown`, and the producer's classes edited by
 * hand in the viewer (this session, or an earlier one the file records) are
 * `edited`, never `source`.
 */
export function storyClassification(
  cloud: ClassOriginFacts & { readonly classificationProvenance: 'none' | 'source' | 'cleared' | 'derived' },
): NonNullable<ScanStoryInputs['classification']> {
  if (cloud.classificationProvenance === 'source' && cloud.classMark?.originUnknown === true) return 'unknown';
  return producerClassesEditedInViewer(cloud) ? 'edited' : cloud.classificationProvenance;
}

// ── Export Health Check ───────────────────────────────────────────────────────

/** Worst tier wins → verdict. */
function verdictOf(rows: readonly ExportHealthRow[]): HealthVerdict {
  if (rows.some((r) => r.tier === 'blocked')) return 'blocked';
  if (rows.some((r) => r.tier === 'caution')) return 'caution';
  return 'ready';
}

export function buildExportHealth(i: ScanStoryInputs): ExportHealth {
  const rows: ExportHealthRow[] = [];

  // Scope — what slice of the cloud the figures describe.
  let scope: { value: string; tier: HealthTier };
  const truncated = truncatedScan(i);
  // A clipped full-resolution read of a stream: the point export holds every point in the box, unless the file was not read whole.
  const pointFullRead = i.coverageTruncated !== true && i.coverageMode === 'resident-only' && !i.streamComplete
    && i.pointExportFullRead === true && i.terrainBasisHold !== 'area';
  if (truncated) {
    scope = { value: i.coverageMode === 'display-sample' ? TRUNCATED_DISPLAY_SAMPLE : 'Truncated file', tier: 'caution' };
  } else if (i.coverageMode === 'full') {
    scope = { value: 'Full cloud', tier: 'good' };
  } else if (pointFullRead) {
    scope = { value: 'Full file, clipped', tier: 'good' };
  } else if (i.coverageMode === 'resident-only') {
    // Once the rest has loaded, only the terrain run is partial.
    scope = { value: i.streamComplete ? 'Terrain run on part of the stream' : 'Resident preview', tier: 'caution' };
  } else if (i.coverageMode === 'sampled') {
    scope = { value: 'Sampled', tier: 'caution' };
  } else if (i.coverageMode === 'display-sample') {
    scope = { value: 'Display sample of the file', tier: 'caution' };
  } else {
    scope = { value: 'Unknown', tier: 'info' };
  }
  rows.push({ label: 'Scan scope', value: scope.value, tier: scope.tier });

  // Classification — source vs derived is the trust line the reviewer cares about.
  if (i.classification === 'derived') {
    const pct =
      typeof i.classConfidence === 'number' && Number.isFinite(i.classConfidence)
        ? ` · ${derivedSupportText(i.classConfidence)}`
        : '';
    rows.push({ label: 'Classification', value: `Derived${pct || ' (heuristic)'}`, tier: 'caution' });
  } else if (i.classification === 'source') {
    rows.push({ label: 'Classification', value: 'Source (producer)', tier: 'good' });
  } else if (i.classification === 'edited') {
    // No longer the producer's classes as delivered: the report and the written file say the same.
    rows.push({ label: 'Classification', value: CLASSES_EDITED_IN_VIEWER_LABEL, tier: 'caution' });
  } else if (i.classification === 'cleared') {
    rows.push({ label: 'Classification', value: 'Cleared in viewer', tier: 'caution' });
  } else if (i.classification === 'unknown') {
    // Changed in an earlier OpenLiDARViewer build without saying how: not the producer's.
    rows.push({ label: 'Classification', value: 'Origin unknown (changed in OpenLiDARViewer)', tier: 'caution' });
  } else {
    rows.push({ label: 'Classification', value: 'None', tier: 'info' });
  }

  // Georeferencing.
  let crsRow: ExportHealthRow;
  if (i.crsKnown === false) {
    crsRow = { label: 'Coordinate system', value: localFrame(i) ? `Local frame (${localFrame(i)})` : 'Unknown', tier: 'caution' };
  } else if (i.crsKnown === true) {
    crsRow = { label: 'Coordinate system', value: 'Known', tier: 'good' };
  } else {
    crsRow = { label: 'Coordinate system', value: '—', tier: 'info' };
  }
  let datumRow: ExportHealthRow;
  if (i.datumKnown === false) {
    datumRow = { label: 'Vertical datum', value: 'Unknown', tier: 'caution' };
  } else if (i.datumKnown === true) {
    datumRow = { label: 'Vertical datum', value: 'Known', tier: 'good' };
  } else {
    datumRow = { label: 'Vertical datum', value: '—', tier: 'info' };
  }
  rows.push(crsRow, datumRow);

  // Density.
  if (i.density && i.density !== 'unknown') {
    const label = i.density.replace('-', ' ');
    rows.push({
      label: i.densityBasis === 'areal' ? 'All-point density (per m²)' : 'All-point density (per m³)',
      value: label.charAt(0).toUpperCase() + label.slice(1),
      tier: i.density === 'sparse' ? 'caution' : 'good',
    });
  }

  // Terrain-product readiness — the surface verdict in export terms.
  // A good surface on part of the scan is still not a whole-dataset product.
  const partial = truncated || i.coverageMode === 'resident-only' || i.coverageMode === 'sampled' || i.coverageMode === 'display-sample';
  // The run's own readiness: a run on a sample of a fully loaded scan is a
  // preview, as the Analyse panel says, though the scope above reads full.
  const runPreview = i.terrainExportReadiness !== undefined && i.terrainExportReadiness !== 'Ready';
  const exportReady = i.surfaceTier === 'Good' && !partial && !runPreview;
  // An out-of-date run is neither export-ready nor a preview: its exports wait for a new run.
  const stale = !!i.terrainStaleNote && i.surfaceTier !== 'Blocked';
  // A run that drew no contour lines has no contour sheet or PNG to export: only its DEM is ready.
  const noLines = !stale && i.surfaceTier !== 'Blocked' ? i.noContourReason : undefined;
  const demOnly = exportReady && !!noLines;
  let tprTier: HealthTier;
  if (stale || demOnly) {
    tprTier = 'caution';
  } else if (exportReady) {
    tprTier = 'good';
  } else if (i.surfaceTier === 'Blocked') {
    tprTier = 'blocked';
  } else if (i.surfaceTier === undefined || i.surfaceTier === 'Unknown') {
    tprTier = 'info';
  } else {
    tprTier = 'caution';
  }
  let tprValue: string;
  if (stale) {
    tprValue = 'Out of date';
  } else if (demOnly) {
    tprValue = 'DEM only';
  } else if (exportReady) {
    tprValue = 'Export-ready';
  } else if (i.surfaceTier === 'Blocked') {
    tprValue = 'Blocked';
  } else if (i.surfaceTier === undefined || i.surfaceTier === 'Unknown') {
    tprValue = 'Not analysed';
  } else {
    tprValue = 'Preview only';
  }
  rows.push({ label: 'Terrain products', value: tprValue, tier: tprTier });

  // Actionable items: the caution/blocked rows phrased as a checklist, each
  // with its fix. Only a failed gate makes the export wrong; the rest limit it.
  const items: ExportHealthItem[] = [];
  const limit = (text: string): void => { items.push({ text, wrong: false }); };
  // A drawn-area run on a streamed scan: the area, not streaming, limits the terrain products.
  const areaRun = i.coverageMode === 'resident-only' && i.terrainBasisHold === 'area';
  if (areaRun) {
    if (!i.streamComplete) limit(STREAMED_POINT_EXPORT_ITEM);
    limit(i.terrainBasisNote ?? areaWords(DRAWN_AREA_EXPORT_ITEM, i.terrainAreaImported === true));
  } else if (pointFullRead) {
    // Only a terrain run on the streamed-in part is still partial.
    if (i.surfaceTier !== undefined && i.surfaceTier !== 'Unknown' && i.surfaceTier !== 'Blocked') limit(STREAMED_TERRAIN_ITEM);
  } else if (scope.tier === 'caution') {
    items.push({
      text: scopeItem(i.coverageMode, i.streamComplete, truncated, i.truncatedStream),
      wrong: false,
      ...(i.coverageMode === 'display-sample' ? { remedy: 'full-resolution' as const } : {}),
    });
  }
  // A different fact from the scope, so it is listed on any scope.
  if (i.terrainStaleNote) limit(i.terrainStaleNote);
  if (runReadTruncatedScan(i)) {
    // Another scan the run read is truncated: a fact about that scan, so it is named on any scope.
    limit(truncatedRunNote(i.terrainBasisTruncatedScans));
  } else if (i.terrainBasisNote && scope.tier !== 'caution') {
    // The scope item already names a partial load; the basis note names a sample of a full one.
    limit(i.terrainBasisNote);
  }
  if (i.terrainVerdictNote && !stale) limit(i.terrainVerdictNote);
  if (noLines) limit(noLines);
  if (i.classification === 'derived') limit('Classification is heuristic: validate it before relying on it.');
  if (i.crsKnown === false) limit(`${localFrame(i) ? `Local frame ${localFrame(i)}` : 'No coordinate system'}: the file keeps its coordinates but cannot be georeferenced.`);
  if (i.datumKnown === false) limit('Vertical datum unknown: heights are not tied to a datum.');
  if (i.density === 'sparse') limit('Sparse points: terrain products will be coarse.');
  if (i.surfaceTier === 'Blocked') {
    items.push({ text: 'Surface quality gate failed: terrain products cannot be exported.', wrong: true });
  }

  // The scope item states a partial scope, and with it that the terrain
  // products describe only that part; those rows add nothing to the sentence.
  const scopeStated = scope.tier === 'caution' && !(areaRun && i.streamComplete);
  // The items above already say there is no coordinate system or no vertical
  // datum, so the matching Unknown rows would say it a second time.
  const restated = (r: ExportHealthRow): boolean =>
    (scopeStated && (r.label === 'Scan scope' || (r.label === 'Terrain products' && partial && !areaRun && r.value === 'Preview only')))
    || (r === crsRow && i.crsKnown === false)
    || (r === datumRow && i.datumKnown === false);
  const shownRows = rows.map((r) => (restated(r) ? { ...r, restatesItem: true } : r));
  return { verdict: verdictOf(rows), rows: shownRows, blockers: items.map((x) => x.text), items };
}
