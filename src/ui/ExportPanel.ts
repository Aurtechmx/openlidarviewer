/**
 * ExportPanel.ts — in-project "Export to other formats".
 *
 * A collapsible left panel (same shell as the Analyse/Measure panels) that
 * converts the currently-open cloud to LAS / XYZ / ASC with the same CRS
 * choices as the batch converter (keep / assign / reproject). It mounts on
 * every scan load, so the heavy engine (proj4) is imported lazily on Export
 * rather than at module load.
 *
 * Reuses the converter's pill/field classes (`olv-bc-*`) for visual
 * consistency with the splash batch converter.
 */

import { cloudFileOf } from '../io/sourceFiles';
import { cloudFitsDegrees, streamFitsDegrees, type StreamExtent } from '../io/possibleDegrees';
import { RELOAD_ADVICE } from '../io/loadErrors';
import { showBusyScan } from './busyScan';

/** Only the clip limits a point-cloud write; the class filter does not. */
export const EXPORT_BUTTON_TOOLTIP =
  'Write the open scan in the chosen format. An active clip limits which points are written; the class filter does not.';
/** The status line before an export, and after the format moves on from the last one. */
const STATUS_IDLE = 'Export the open scan to another format.';
/** Said wherever a LAS export reads the source file again for its stored values. */
const SOURCE_REREAD_NOTE = 'This export reads the source file again for its stored 16-bit RGB, NIR, extra bytes or acquisition fields.';
import type { ExportHealth } from '../intelligence/scanStory';
import type { FullReadPurpose } from '../convert/confirmFullExport';
import { calmHealthRows, renderExportHealthPanel } from './scanStoryViews';
import { keepFocus } from './keepFocus';
import { createPressGuard, type PressGuard } from './pressGuard';
import { el, optInRow } from './dom';
import { buildExportRail, type ExportRail } from './export/exportRail';
import { chunkFailureText, chunkReloadAction, classifyLoadError, clearChunkFailure, countChunkFailure, OFFLINE_CHUNK_MESSAGE } from '../app/staleChunkReload';
import { conversionNotes, exportedLine } from './conversionNotes';
import { notableEntries, warningSummary } from '../convert/conversionEvents';
import { downloadBytes } from '../io/download';
import { loadConvertEngine, loadExportLosses, loadFindingsPanel, loadLazWriter, loadLegacyClassGuard, loadSessionFindings } from '../lazyChunks';
import { createLas14Check, formatAfterLas14Block } from './las14Check';
import {
  CONVERT_FORMATS,
  type LasCompression,
  Y_UP_TO_Z_UP_HINT,
  Y_UP_TO_Z_UP_OPT_IN,
  type ConvertFormat,
  type CrsMode,
  type ConvertOptions,
  type ConvertReport,
} from '../convert/types';
import type { LegacyClassWrapNote } from '../convert/legacyClassGuard';
import type { CrsInfo } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, countAttributeInvalid, type PointCloud, type SourceFloat32Step } from '../model/PointCloud';
import { inheritSource } from '../model/sourceCredit';
import { countNoDataTime, GPS_TIME_VALID_FIELD } from '../io/lasExtraBytes';
import { gzipConvertedFile, gzipAvailable } from '../convert/gzip';
import { epsgFieldProblem, geocentricReprojectProblem, parseEpsgField, unresolvedReprojectProblem } from '../convert/epsg';
import { reprojectUnitProblem, sourceInEffect, typedCodeReplaces, type SourceInEffect } from '../convert/sourceInEffect';
import { buildExportSummary, CLIP_NOT_COUNTED, displaySampleOf, displaySampleStatus, type ClassificationProvenance, type ExportSummaryInput } from '../export/exportSummary';
import { CLASS_ORIGIN_UNKNOWN_NOTE, CLASSES_EDITED_IN_VIEWER_LABEL, CLEARED_CLASS_NOTE } from '../export/clearedClassNote';
import { crsHorizontalPhrase, crsOriginOf, declaredCrsOrigin } from '../science/crsOrigin';
import {
  armReloadBudget,
  disarmReloadBudget,
  fullDecodeRefusal,
  layerFacts,
  reloadStampChanges,
  type FullFileLayerFacts,
  type ReloadStamp,
} from '../app/fullFileActions';
import { pointBasisOfCloud } from '../export/exportProvenanceLines';
import {
  classificationDiffersFromSource,
  classesChangedInApp,
  classesHandEdited,
  classesHandEditedInSession,
  evaluateFullResClassExport,
  producerClassesEditedInViewer,
  FULL_RES_CLASS_EDITS_MID_EXPORT_REFUSAL,
} from '../export/fullResClassGuard';
import { needsNativeChannels, withNativeChannels, NATIVE_CHANNELS_MISMATCH } from '../convert/nativeChannels';
import { acquisitionForTarget, acquisitionNotHeld, acquisitionNotReadEvent, streamedAcquisition, type AcquisitionField, type AcquisitionSource } from '../convert/acquisitionFields';
import { ownName, statesCrs, uncodedSystem, type SourceCrs } from '../convert/crsStatement';
import { recordsNotReadLines, RGB_DEPTH_UNKNOWN_LOSS, spectralLosses, spectralLossSentence, SPECTRAL_LOSS_OPT_IN, storedChannelsHeld, type StoredColumns, validityUnconfirmedPanelLine, validityUnconfirmedShown } from '../convert/spectralLoss';
import { streamedSpectral, type SourceSpectral } from '../io/sourceSpectral';
import { truncatedBasisLine, truncationOf, type Truncation } from '../io/truncation';
import { sourceStepLine } from '../io/sourceCoordinateStep';
import { collectForOpenScan, findingsScanOpen, sameExportTarget, EXPORT_SCAN_CHANGED_REFUSAL } from '../export/exportScanIdentity';
import { prepareExportScope } from '../render/clip/clipExportScope';
import type { ClipBox } from '../render/clip/clipBox';
import { clipOn, clipScope, clipStatusText, subscribeClipScope } from '../render/clip/clipScope';
import { editableCopyOffer, type EditableCopyControl, type EditableCopyHost } from './editableCopyControls';
import type { ExportFormat } from '../io/exporters';
import type { ExportMode } from '../export/types';
import { buildExportDeliverables, type ExportDeliverables } from './export/exportDeliverables';
import { LegacyOptIns } from './export/legacyOptIns';
import type { ExportLosses, ExportLossRequest } from './export/exportLosses';
import type { AsciiColumns } from '../convert/conversionEvents';
import type { ReportFinding } from '../render/measure/reportManifest';
import type { SessionFindings } from '../render/measure/sessionFindings';
import type { MountedFindingsPanel } from './findingsPanel';
import { buildReportSigningControls } from './reportSigningControls';
import { CREATE_REVIEW_PACKAGE, OPEN_REVIEW_PACKAGE, OPEN_SESSION, REPORT_SERIES, SAVE_SESSION, SAVE_SESSION_HINT } from './actionNames';

const NO_TERRAIN_RESULT = 'Run a terrain analysis first.';
const TERRAIN_LANE_WAITING = `DEM package (ZIP), Contour map sheet (PDF) and Contour map (PNG) show here once a terrain run exists. ${NO_TERRAIN_RESULT}`;
// The files this tab does not make, and where each one is made.
const MADE_ELSEWHERE = 'Other files are made in Analyse: the Drainage sheet (PDF) and package in Flow Pulse, the Terrain Access package in Terrain Access, and the Space report (PDF), Object report (PDF) and Floor plan preview (interior scans) in Objects & Space. A profile sheet comes from Export PDF on a profile in Measure.';
/** Why the measurement deliverables are inert: shown as the group hint AND each button's tooltip. */
const NO_MEASUREMENTS_HINT = 'Unavailable: no measurements yet. Place measurements, then export them as open vector formats.';

/**
 * Shown once, in place of the LAS 1.2 class-wrap preview, when the chunk that
 * carries it fails to load. Exported so the unit test can assert the exact
 * wording rather than a substring.
 */
export const WRAP_PREVIEW_LOAD_FAILED =
  'Couldn’t load the class-wrap preview: retrying. Export still checks your classes.';

/**
 * Lightweight, allocation-free description of the exportable cloud, used to
 * render the live summary/enablement WITHOUT materializing the point buffers.
 * For a streaming scan, building the actual export cloud snapshots every
 * resident node into a fresh PointCloud (~150 MB at 5M points with common
 * attributes) — far too heavy to run on every option toggle. This carries the
 * scalar facts the summary needs, plus a static cloud's class buffer by
 * reference; the full cloud is built once, on Export.
 */
export interface ExportCloudSummary {
  /** Points that WILL export (resident count for streaming; full count static). */
  pointCount: number;
  hasRgb: boolean;
  hasGpsTime: boolean;
  crsName: string | null;
  hasWkt: boolean;
  /**
   * Classification provenance as scalar metadata, so the class row can render
   * without materializing a streaming snapshot to inspect a `PointCloud`.
   */
  classProvenance: ClassificationProvenance;
  /** Source codes of unknown origin (`ClassMark.originUnknown`): not described as from the source file. */
  classOriginUnknown?: boolean;
  /** The producer's classes with hand edits made in the viewer (`producerClassesEditedInViewer`). */
  classEditedInViewer?: boolean;
  /**
   * The resident class buffer, by reference and never copied, so the LAS 1.2
   * preview can find classes above 31. Absent for a streaming scan, whose
   * classes are not resident; the write gate still judges those.
   */
  classification?: Uint8Array | null;
  /** Which columns the loaded points hold. Absent for a streaming scan, whose chunks can differ. */
  columns?: Omit<AsciiColumns, 'count'> & StoredColumns;
  /** Source values the 8-bit display colours cannot hold. */
  spectral?: SourceSpectral;
  /** Acquisition fields the source format carries and the loaded points do not hold. */
  acquisitionNotHeld?: readonly AcquisitionField[];
  /** What a streamed source says about those fields, for the notice's advice. Absent for a loaded file. */
  acquisitionSource?: AcquisitionSource;
  /** The source file held fewer records than it declares; null for a complete read. */
  truncation?: Truncation | null;
  /** The step of 32-bit source coordinates. */
  sourceFloat32?: SourceFloat32Step;
  /** What the columns and the values of the active scan say of degrees, for the source of an export. */
  xyDegrees?: XyDegrees;
}

/** Whether x and y of a scan are degrees, as far as its columns and values tell. */
export interface XyDegrees {
  /** The columns of the file are named longitude and latitude. */
  readonly named: boolean;
  /** Most points fit longitude and latitude (`mostlyDegrees`). A function: the points are read only when a CRS record needs it. */
  readonly fit: () => boolean;
}

/** What a stream crop gives the panel: the cropped cloud with its scope and basis lines, or why nothing is written. */
export type StreamCropOutcome =
  | { readonly cloud: PointCloud; readonly scopeNote: string; readonly pointBasis: string; readonly scopeBasis: NonNullable<ConvertOptions['scopeBasis']> }
  | { readonly refusal: string };

/**
 * A materialized cloud's classification facts for {@link ExportCloudSummary}:
 * where the classes came from, and the buffer itself by reference, plus the
 * source values the colours cannot hold and any truncation of the source.
 * Shared with the host's `summaryInfo` so both describe a static cloud the
 * same way.
 */
export function exportClassFacts(
  cloud: PointCloud,
): Pick<ExportCloudSummary, 'classProvenance' | 'classOriginUnknown' | 'classEditedInViewer' | 'classification' | 'columns' | 'spectral' | 'acquisitionNotHeld' | 'truncation' | 'sourceFloat32' | 'xyDegrees'> {
  return {
    classProvenance: cloud.classificationProvenance,
    ...(cloud.classificationProvenance === 'source' && cloud.classMark.originUnknown === true ? { classOriginUnknown: true } : {}),
    ...(producerClassesEditedInViewer(cloud) ? { classEditedInViewer: true } : {}),
    classification: cloud.classification,
    columns: cloud,
    spectral: withIntensityMissing(cloud),
    acquisitionNotHeld: acquisitionNotHeld(cloud),
    truncation: truncationOf(cloud),
    sourceFloat32: cloud.metadata?.sourceFloat32,
    xyDegrees: { named: cloud.metadata?.horizontalUnit?.unit === 'degree', fit: () => cloudFitsDegrees(cloud) },
  };
}

/** What a streamed source holds that its display sample does not, for the export summary. */
export function streamedExportFacts(source: Parameters<typeof streamedSpectral>[0] & { readonly sourceFloat32?: SourceFloat32Step } & StreamExtent): Pick<ExportCloudSummary, 'spectral' | 'acquisitionNotHeld' | 'acquisitionSource' | 'sourceFloat32' | 'xyDegrees'> {
  const acquisitionSource = streamedAcquisition(source);
  return {
    spectral: streamedSpectral(source), acquisitionNotHeld: acquisitionNotHeld({ metadata: acquisitionSource }), acquisitionSource, sourceFloat32: source.sourceFloat32,
    // A stream has no named columns, and its extent stands for its points.
    xyDegrees: { named: false, fit: () => streamFitsDegrees(source) },
  };
}

/** What a typed source code belongs to: the scan in view. The preview of a large LAS or LAZ and its finished index hold one File and are one scan. */
export function typedCodeScan(activeId: string | null, stream: { readonly id: string } | null | undefined): unknown {
  return stream && stream.id === activeId ? cloudFileOf(stream) ?? activeId : activeId;
}

const missingCounts = new WeakMap<PointCloud, { intensity: number; colour: number; time: number; timeUnknown: number }>();

/**
 * The cloud's source facts with the counts of points whose intensity, colour
 * or GPS time is missing, or whose GPS time is flagged not known, which a LAS
 * 1.2 export cannot mark. Counted once per cloud.
 */
function withIntensityMissing(cloud: PointCloud): SourceSpectral | undefined {
  const source = cloud.metadata?.spectral;
  const mask = cloud.attributeInvalid;
  if (!cloud.intensity && !cloud.colors && !cloud.gpsTime) return source;
  if (!mask && !(cloud.gpsTime && cloud.extraBytes)) return source;
  let missing = missingCounts.get(cloud);
  if (missing === undefined) {
    missing = {
      intensity: cloud.intensity && mask ? countAttributeInvalid(mask, ATTR_INTENSITY_INVALID, cloud.pointCount) : 0,
      colour: cloud.colors && mask ? countAttributeInvalid(mask, ATTR_COLOUR_INVALID, cloud.pointCount) : 0,
      time: cloud.gpsTime && mask ? countAttributeInvalid(mask, ATTR_TIME_INVALID, cloud.pointCount) : 0,
      timeUnknown: countNoDataTime(cloud, cloud.pointCount, ATTR_TIME_INVALID, source?.validityNotFlag?.includes(GPS_TIME_VALID_FIELD) === true),
    };
    missingCounts.set(cloud, missing);
  }
  if (missing.intensity === 0 && missing.colour === 0 && missing.time === 0 && missing.timeUnknown === 0) return source;
  return {
    ...source,
    ...(missing.intensity > 0 ? { intensityMissing: missing.intensity } : {}),
    ...(missing.colour > 0 ? { colourMissing: missing.colour } : {}),
    ...(missing.time > 0 ? { timeMissing: missing.time } : {}),
    ...(missing.timeUnknown > 0 ? { timeUnknown: missing.timeUnknown } : {}),
  };
}

/** The review block's content as one string: verdict, rows and items. Null when there is none. */
function healthKey(h: ExportHealth | null): string | null {
  if (!h) return null;
  const rows = h.rows.map((r) => `${r.label}|${r.value}|${r.tier}|${r.restatesItem ? 1 : 0}`);
  const items = h.items.map((i) => `${i.text}|${i.wrong ? 1 : 0}|${i.remedy ?? ''}`);
  return [h.verdict, ...rows, ...items].join('\n');
}

/** Fallback: derive a summary from an already-materialized cloud (no host summaryInfo). */
function cloudToSummary(cloud: PointCloud | null): ExportCloudSummary | null {
  if (!cloud) return null;
  const crs = cloud.metadata?.crs ?? null;
  return {
    pointCount: cloud.pointCount,
    hasRgb: cloud.colors != null,
    hasGpsTime: cloud.gpsTime != null,
    crsName: crs?.name ?? null,
    hasWkt: crs?.wkt != null,
    ...exportClassFacts(cloud),
  };
}

export interface ExportPanelCallbacks {
  /**
   * The canonical export-health model for the active scan, or null when none is
   * exportable. The panel RENDERS this; it never re-derives readiness from its
   * own fields, so the block and the palette's health check cannot disagree.
   */
  exportHealth?: (opts?: { readonly pointExportFullRead?: boolean }) => ExportHealth | null;
  /**
   * Lightweight summary of the exportable cloud for the live panel, or null when
   * no scan is exportable. MUST NOT materialize streaming buffers. When omitted,
   * the panel falls back to `getCloud()` (which may allocate) for compatibility.
   */
  summaryInfo?: () => ExportCloudSummary | null;
  /** Return the loaded (display-resolution) cloud, or null when none is active. */
  getCloud: () => PointCloud | null;
  /**
   * The active scan's RESOLVED source CRS (CRS authority, override applied), or
   * null for a local / code-less scan. Passed to the converter as the
   * authoritative source CRS so a user override wins over the file's declared
   * `metadata.crs` — a rejected CRS can never reproject or tag the output
   * (blocker #2D). Omitted → the converter falls back to the detected metadata.
   */
  getResolvedSourceCrs?: () => CrsInfo | ResolvedCrs | null;
  /** Whether a full-resolution re-decode of the source is possible (local file). */
  hasFullSource: () => boolean;
  /** Whether the loaded cloud is a reduced subset of the source. */
  isReduced: () => boolean;
  /** Per-layer facts for the "Export all N points" action; null when the layer is unknown. */
  layerSource?: (id: string) => { cloud: PointCloud; file: File | null; reduced: boolean; hasClassEdits: boolean; classCauses?: { edited: boolean; derived: boolean; readFromFile?: boolean }; inCompare?: boolean } | null;
  /** Make a layer the active scan, so the panel exports it. */
  activateLayer?: (id: string) => void;
  /** Open a layer's source file again at `budget` points and drop the old layer. */
  reloadLayer?: (id: string, budget: number) => Promise<void>;
  /** Show a short message to the user. */
  notify?: (message: string) => void;
  /**
   * Re-decode the original file at full resolution. Only call when `hasFullSource()`.
   * `purpose` says why, for the large-file confirm; omitted, it is a full-resolution export.
   */
  getFullCloud: (purpose?: FullReadPurpose) => Promise<PointCloud | null>;
  /**
   * Whether the active cloud has in-session classification edits (manual
   * reclassify) that live only in the display-resolution buffer. Drives the
   * full-resolution disclosure — a full-res export re-decodes the original file
   * and drops them.
   */
  hasClassEdits?: () => boolean;
  /** A number that changes with every edit of the active cloud's classes, undo and redo too. */
  classRevision?: () => number;
  /** Whether the active cloud's points were reclassified by hand in this session (see `classesHandEdited`). */
  classesHandEdited?: () => boolean;
  /** Count of placed measurements — drives the Products lane's enablement. */
  measurementCount?: () => number;
  /** Export the placed measurements to an open format (GeoJSON / CSV). */
  exportMeasurements?: (format: 'geojson' | 'csv') => void;
  /**
   * Export an integrity report (JSON): the placed measurements as
   * findings, stamped with dataset provenance + the classification epoch + a
   * verifiable content digest. Wired alongside {@link exportMeasurements}.
   */
  exportIntegrityReport?: () => void;
  /**
   * Convert the placed measurements into report findings for the findings
   * ledger. Async because the converter lives in a lazy chunk. Wiring this AND
   * {@link exportFindingsReport} mounts the durable findings ledger under the
   * Measurements group.
   */
  collectMeasurementFindings?: () => Promise<readonly ReportFinding[]>;
  /**
   * The scan the findings ledger belongs to. The ledger outlives a re-render by
   * design, so without an owner a finding measured on one scan could be
   * exported into a report stamped with another scan's identity.
   */
  activeFindingsTargetId?: () => string | null;
  /** Export the curated findings ledger as the signed integrity report (JSON). */
  exportFindingsReport?: (
    findings: readonly ReportFinding[],
    /** Whether the scan the findings belong to is still active; checked after any load. */
    isCurrent: () => boolean,
  ) => Promise<'done' | 'stale'>;
  /**
   * Export a site KML (annotations + measurements + viewpoints) for
   * a KML viewer or GIS software. Wired only when the host can supply a lat/lon transform.
   */
  exportKml?: () => void;
  /**
   * Whether a KML export is possible right now, with a reason when not.
   * KML needs a georeferenced scan (it places features on a lat/lon map) and
   * at least one annotation or measurement to carry.
   */
  kmlStatus?: () => { ready: boolean; reason: string };
  /**
   * Export the scanned area as a KML polygon (the outline, a convex hull, of
   * the scan's points, reprojected to lon/lat; a streamed scan gets its
   * bounding rectangle). Carries no features, so it is available on a
   * georeferenced scan with nothing measured yet.
   */
  exportScanFootprint?: () => void;
  /**
   * Whether the footprint export is possible right now, with a reason when not.
   * The reason is the user-facing refusal from the CRS gate, so it explains what
   * to fix rather than restating that the button is off.
   */
  scanFootprintStatus?: () => { ready: boolean; reason: string };
  /**
   * Whether the measurements can be written as GeoJSON (WGS 84 lon/lat),
   * with the lon/lat refusal when not. CSV does not depend on it.
   */
  measurementGeoJsonStatus?: () => { ready: boolean; reason: string };
  /** The active clip box, if any — when enabled, the cloud export is restricted to it. */
  getActiveClip?: () => ClipBox | null;
  /**
   * The active layer's source-local to project-local offset, or null when it
   * is unplaced. The clip box is in the project frame, so the export places
   * each point by this before testing it.
   */
  getActiveClipOffset?: () => readonly [number, number, number] | null;
  /**
   * Which scan the panel is exporting, as the shell's own active-scan id (null
   * for a streaming scan). Read once before the export's first await and again
   * before the bytes are written: a full-resolution re-decode takes seconds
   * off-thread and nothing stops the user opening another scan meanwhile, which
   * would otherwise write one scan's points under another's name and CRS. When
   * omitted the panel cannot make that comparison and exports as before.
   */
  getActiveScanId?: () => string | null;
  /** What a typed source code belongs to (`typedCodeScan`). Absent: the active scan id. */
  typedCodeScan?: () => unknown;
  /**
   * Whether a streaming scan is attached but has no resident points to export
   * yet. Lets the gate say "still streaming in" instead of the misleading
   * "open a scan first" during the brief window before the first node lands.
   */
  isStreamingPending?: () => boolean;
  /**
   * The sentence saying why the scan in view has no points to write, or null.
   * When set, the summary shows it and Export writes nothing and says it.
   */
  pointExportRefusal?: () => string | null;
  /**
   * Full resolution for a streamed COPC scan: every point inside a keep-inside
   * clip box, read from the file. `sourceTotal` is the file's point count
   * when such a scan is open, else null; `read` resolves to the cropped cloud with its scope and basis lines,
   * or to the sentence saying why nothing is written. Omitted, a streamed scan
   * exports its display sample only.
   */
  streamCrop?: {
    sourceTotal(): number | null;
    /** True for a LAS or LAZ streamed from disk: every point is read, the clip box optional. */
    wholeFile?(): boolean;
    /** The stream's points read against those its file declares or holds; null when it was read whole. */
    truncation?(): Truncation | null;
    read(clip: ClipBox | null, signal: AbortSignal, onProgress: (text: string) => void): Promise<StreamCropOutcome>;
  };
  /** Opening the clip of a streamed COPC scan as a loaded scan, offered under Convert at full resolution. */
  editableCopy?: EditableCopyHost;
  /** Export the active cloud to a point-cloud file format (ply / obj / xyz / csv). */
  onExport?: (format: ExportFormat) => void | PromiseLike<unknown>;
  /** Render the live scan in one Visual Export Studio mode and download a PNG. */
  onExportImage?: (mode: ExportMode) => void | PromiseLike<unknown>;
  /** Generate a PDF report from the live scan using the named template. */
  onExportReport?: (templateId: string) => void | PromiseLike<unknown>;
  /**
   * Run a registry action by id, as the command palette does. The Session
   * row's Save session and Open session run `session.export` and
   * `session.open` through it; the row is shown only when this is wired.
   * `null` loads what the actions need and runs nothing. The panel asks for
   * that the first time it is shown, so a later press runs its action at once
   * and Open session can still show its file picker for that press. A
   * returned promise that rejects is reported under the row.
   */
  runAction?: (id: SessionActionId | null) => void | PromiseLike<unknown>;
}

/** The registry actions the Session row runs. */
type SessionActionId = 'session.export' | 'session.open' | 'review.create' | 'review.open' | 'export.groundPoints' | 'export.reportSeries';

/** A product the Products lane can mark with {@link ExportPanel.select}. */
type ExportProduct = 'measurements' | 'findings' | 'terrain-dem' | 'contours' | 'contours-png';

/** The terrain lane's products: the DEM package, the contour map sheet PDF and its PNG. */
export type TerrainLaneKind = 'dem' | 'contours' | 'contours-png';

/** The terrain lane: whether a result exists, and the export run by its owner. */
/** A terrain lane run: started, or refused with the reason to show. */
export type TerrainLaneOutcome = { readonly ok: boolean; readonly reason?: string };

export interface TerrainExportsLane {
  ready(): boolean;
  /** Whether one product can run, and why not; `note` states an option in force on it. Absent means it can. */
  status?(kind: TerrainLaneKind): { readonly ready: boolean; readonly reason: string; readonly note?: string };
  /**
   * Run one product. `btn` is the pressed button, for the busy state. A
   * refusal comes back with its reason; nothing returned means it started.
   */
  run(kind: TerrainLaneKind, btn?: HTMLButtonElement): TerrainLaneOutcome | Promise<TerrainLaneOutcome> | void;
}

/** Re-exported: the scope step the conversion and quick exports share owns it. */
export { clipFrameOffset } from '../render/clip/clipExportScope';

/** Thrown when a findings chunk resolves undefined. */
const FINDINGS_LOAD_FAILED = 'Saved findings could not load.';

/** The summary of an open scan that holds no points yet. */
export const WAITING_FOR_POINTS = 'Waiting for the first points to load.';
/** A file streamed from disk whose File is no longer held: its tile store holds none of the stored attributes, and the file cannot be read again. */
export const STREAMED_FROM_DISK_NO_EXPORT = 'This streamed scan no longer holds its source file, so its points cannot be read again for export. Open the file again to export it.';

/**
 * Why the scan in view has no points the Convert export can write, or null.
 * A file streamed from disk (its preview sample or its built index) is a tile
 * store with no resident snapshot, so nothing would be written.
 */
export function pointExportRefusalOf(stream: { readonly kind: string } | null | undefined, activeScanId: string | null): string | null {
  return activeScanId == null && stream?.kind === 'tiles' && !streamedFileHeld(stream) ? STREAMED_FROM_DISK_NO_EXPORT : null;
}

/** Whether `stream` is a LAS or LAZ file streamed from disk whose File is still held, so its export can read the file again. */
export function streamedFileHeld(stream: { readonly kind: string } | null | undefined): boolean {
  return stream?.kind === 'tiles' && cloudFileOf(stream) !== undefined;
}
/** The Gzip choice's hint: the viewer opens a `.las.gz` again (gunzipFile.ts); other tools need the LAS extracted. */
export const GZIP_HINT = 'Gzip the LAS to a smaller .las.gz. The viewer opens it again as it is; for PDAL or las2las, extract the LAS first.';
/** The LAZ choice's hint (lazWrite.ts): the LAS file's records, header fields and VLRs, LASzip-compressed. */
export const LAZ_HINT = 'Write a .laz: the same point records, header fields and CRS records as the LAS, with LASzip compression. The viewer and other LAZ readers open it.';
/** The Compression row's choices, in order. */
const COMPRESSION_CHOICES: readonly { readonly value: LasCompression; readonly label: string; readonly tip: string }[] = [
  { value: 'none', label: 'None', tip: 'Write the LAS file uncompressed.' },
  { value: 'laz', label: 'LAZ (.laz)', tip: 'Compress the point records with LASzip and write a .laz.' },
  { value: 'gzip', label: 'Gzip (.las.gz)', tip: 'Gzip the whole LAS file to a .las.gz.' },
];
/** The "what you'll get" line is the export stop's fact line. */
const SUMMARY_CLASS = 'olv-export-summary';

export class ExportPanel {
  readonly element: HTMLElement;
  /** The moved deliverables (formats / image / report), or null when not wired. */
  private readonly _deliverables: ExportDeliverables | null;
  private readonly _formatRow: HTMLElement;
  private readonly _crsLabel: HTMLElement;
  private readonly _crsRow: HTMLElement;
  private readonly _crsExtra: HTMLElement;
  private readonly _crsLocalNote: HTMLElement;
  private readonly _exportBtn: HTMLButtonElement;
  /**
   * The footer that sticks to the bottom of the panel's scroll area: the
   * selected format and the points it writes (or why Export is unavailable),
   * the Export button, the run's status and its Cancel.
   */
  private readonly _goBar: HTMLElement;
  /** The footer's line; a visual echo of the summary, hidden from assistive tech. */
  private readonly _goScope: HTMLElement;
  /** What the footer line says while Export is available. */
  private _goScopeText = '';
  private readonly _status: HTMLElement;
  /** Whether the status is the refusal of a write in the format it was asked for. */
  private _formatRefused = false;
  private readonly _fullResRow: HTMLElement;
  /** One control for every redraw of the row: a button drawn anew would lose the keyboard focus. */
  private _copyOffer: EditableCopyControl | null = null;
  private readonly _compressRow: HTMLElement;
  private readonly _classRow: HTMLElement;
  /** The LAS 1.2 opt-in boxes, shown once a refusal or the wrap preview names one. */
  private readonly _legacy: LegacyOptIns;
  private readonly _summary: HTMLElement;
  private readonly _summaryNote: HTMLElement;
  private readonly _products: HTMLElement;
  /** The report signing block, built on first render and reused after. */
  private _signing: HTMLElement | null = null;
  /** The export-health block at the top of the panel; empty when no scan is exportable. */
  private readonly _health: HTMLElement;
  private readonly _rail: ExportRail;
  private readonly _cb: ExportPanelCallbacks;
  /**
   * The session findings ledger, owned here and rendered by the findings panel.
   * Both the store and the panel live in a lazy chunk (kept out of the index
   * bundle, which sits at its budget ceiling): the first Products render with the
   * findings callbacks wired imports them and mounts into `_findingsSlot`, and
   * the reference persists across re-renders.
   */
  private _findings: SessionFindings | null = null;
  private _findingsPanel: MountedFindingsPanel | null = null;
  private _findingsMountStarted = false;
  /** The current render's slot; what an import settles into, since a render replaces the one before. */
  private _findingsSlot: HTMLElement | null = null;
  private _findingsNote: HTMLElement | null = null;
  private readonly _findingsWatchers = new Set<() => void>();
  private _terrainExports: TerrainExportsLane | null = null;
  /** Why the last Session row press ran nothing, shown under the row; empty when it ran. */
  private _sessionNote = '';
  private _sessionNoteEl: HTMLElement | null = null;
  /** Whether the Session row's actions were asked to load (see `runAction(null)`). */
  private _actionsPrefetched = false;
  private _selected: ExportProduct | null = null;
  /** The scan the mark was set for; a different active scan drops it. */
  private _selectedScan: string | null = null;

  // LAS 1.4 is the converter's lead format (see CONVERT_FORMATS ordering) —
  // default the panel to it so the pill selection matches the recommended choice.
  private _format: ConvertFormat = 'las14';
  /**
   * Why LAS 1.4 cannot be written for the CRS this export would carry, or null
   * when it can. While set, the LAS 1.4 pill is disabled and LAS 1.2 is the
   * format, so the default path does not fail after Export is pressed.
   */
  private _las14Block: string | null = null;
  /** True while LAS 1.2 stands in for a LAS 1.4 default; a pill click clears it. */
  private _formatAutoSwitched = false;
  private readonly _las14 = createLas14Check((block) => this._applyLas14(block));
  /** A redraw asked for while a control of the panel is held down waits for its click. */
  private readonly _press: PressGuard;
  private _crsMode: CrsMode = 'keep';
  private _targetEpsg = '';
  private _sourceEpsg = '';
  /** The scan `_sourceEpsg` was typed for. */
  private _sourceEpsgFor: unknown = null;
  /** What the source line and field were drawn for. */
  private _crsExtraOf: { readonly scan: unknown; readonly known: string | null } = { scan: null, known: null };
  private _fullRes = false;
  /** A streamed scan is open (`setStreamingMode`): its clip has no kept count. */
  private _streaming = false;
  /** Stops a running stream crop read; set only while one runs. */
  private _cropAbort: AbortController | null = null;
  private readonly _cropCancel = el('button', {
    className: 'olv-lt-quiet olv-export-crop-cancel olv-hidden', type: 'button', text: 'Cancel', ariaLabel: 'Cancel reading the clip box from the file',
  }) as HTMLButtonElement;
  /** Compress the LAS output to `.laz` or `.las.gz` (binary LAS formats only). */
  private _compression: LasCompression = 'none';
  /** Write the classification channel (false ⇒ omitted as class 0). */
  private _includeClass = true;
  /**
   * Write a reduced copy (see `allowSpectralLoss`); shown only while one would
   * be written. Cleared when the format or the scan changes.
   */
  private _allowSpectralLoss = false;
  private readonly _spectralRow: HTMLElement;
  private readonly _spectralBox: HTMLInputElement;
  private readonly _spectralHint = el('span', { className: 'olv-export-fullres-hint' });
  /** The format and scan the reduced copy box was last shown for. */
  private _spectralFor: string | null = null;
  /** What a check or a refusal for {@link _spectralFor} named that only the reduced copy box allows. */
  private _spectralNamed: string | null = null;
  /**
   * The format and scan whose re-read for stored values gave nothing (the
   * confirm was cancelled, or the records did not match). Until either
   * changes, the box shows what a reduced copy loses, and ticked, the next
   * export writes that copy without reading again.
   */
  private _rereadFailedFor: string | null = null;
  /**
   * Rotate a local Y-up model to Z-up (`axisHandling: 'y-up-to-z-up'`). Off by
   * default, offered only while the scan has no CRS, and cleared when one is
   * resolved: coordinates under a CRS are always written as stored.
   */
  private _rotateYUp = false;
  private readonly _axisRow: HTMLElement;
  /** The information-loss block, fetched when the panel is first shown. */
  private _losses: ExportLosses | null = null;
  private _lossesRequested = false;
  private readonly _lossSlot = el('div', { className: 'olv-hidden' });
  /** The request the ticked loss boxes were given for. */
  private _approvedFor: { readonly key: string; readonly crs?: string; readonly codes?: string; readonly list?: string } | null = null;
  /** Every warning of the last export, in the export step. */
  private readonly _notes: HTMLElement;
  /**
   * The LAS 1.2 class-wrap preview, fetched on first use because it names
   * classes from tables kept out of the eager shell. Null until it arrives.
   */
  private _wrapPreview: ((c: Uint8Array | null | undefined) => LegacyClassWrapNote | null) | null = null;
  private _wrapPreviewRequested = false;
  /** The last fetch attempt failed — surfaced once, then cleared on retry. */
  private _wrapPreviewFailed = false;
  private _busy = false;
  /** The scan the status line and its notes are about (`typedCodeScan`). */
  private _statusOf: unknown = null;
  /** The active clip box keeps no points: Export stays off until it keeps some. */
  private _clipEmpty = false;
  /**
   * Whether the active scan carries a real-world CRS (projected / geographic).
   * When false the Coordinate-System step is collapsed — a local-coordinate scan
   * has no real-world CRS to keep / assign / reproject, so the converter forces
   * 'keep' and shows a one-line note instead of the three pills.
   */
  private _crsKnown = true;
  private _localFrameName: string | null = null;
  /**
   * Whether the Products section is expanded. Open by default: measurements and
   * the map outlines are primary outputs of a session, and a collapsed lane made
   * them read as an appendix to the point-cloud converter. Held on the instance
   * so a `refresh()` re-render does not fold the section back up under the user.
   */
  private _productsOpen = true;

  constructor(callbacks: ExportPanelCallbacks) {
    this._cb = callbacks;
    this.element = el('section', { className: 'olv-export-panel' });
    this._press = createPressGuard(this.element);

    const title = el('div', {
      className: 'olv-panel-title olv-panel-title-ico',
      unsafeHtml:
        '<svg viewBox="0 0 24 24" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" ' +
        'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>' +
        '<path d="M12 4v10"/><path d="M8 10l4 4 4-4"/></svg>' +
        '<span>Export / Convert</span>',
    });
    const chevron = el('span', { className: 'olv-chevron', text: '▾' });
    const collapseBtn = el('button', { className: 'olv-collapse-toggle', title: 'Collapse this panel' });
    collapseBtn.setAttribute('type', 'button');
    collapseBtn.setAttribute('aria-label', 'Collapse Export panel');
    collapseBtn.append(chevron);
    const head = el('div', { className: 'olv-panel-head' });
    head.append(title, collapseBtn);
    const toggle = () => this.element.classList.toggle('olv-collapsed');
    collapseBtn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
    // Toggle on a click anywhere in the head EXCEPT the collapse button (which
    // handles itself + stops propagation). `title` now holds an icon + a
    // <span>, so a click lands on those children — match any descendant of the
    // title, not just the title node itself, or the head row never expands.
    head.addEventListener('click', (e) => {
      const node = e.target as Node;
      if (e.target === head || title.contains(node)) toggle();
    });

    this._formatRow = el('div', { className: 'olv-bc-pills' });
    this._crsLabel = this._label('Coordinate system');
    this._crsRow = el('div', { className: 'olv-bc-pills' });
    this._crsExtra = el('div', { className: 'olv-bc-crs-extra' });
    this._crsLocalNote = el('p', { className: 'olv-export-crs-note', text: crsLocalNoteText(false) });
    this._crsLocalNote.style.display = 'none';
    this._axisRow = optInRow(Y_UP_TO_Z_UP_OPT_IN, Y_UP_TO_Z_UP_HINT, (on) => {
      this._rotateYUp = on;
      this._syncCrsLocalNote();
    });
    this._axisRow.style.display = 'none';
    this._fullResRow = el('div', { className: 'olv-export-fullres' });
    this._compressRow = el('div', { className: 'olv-export-fullres' });
    this._classRow = el('div', { className: 'olv-export-fullres' });
    // The wrap tick flips the live preview from the refusal to the warning.
    this._legacy = new LegacyOptIns(() => this._renderSummary());
    // Built like the wrap row, so the box can be cleared when the format or scan changes.
    this._spectralRow = el('div', { className: 'olv-export-fullres' });
    const spectralLabel = el('label', { className: 'olv-export-fullres-label' });
    const spectralBox = el('input', { className: 'olv-export-fullres-box', type: 'checkbox' }) as HTMLInputElement;
    spectralBox.addEventListener('change', () => { this._allowSpectralLoss = spectralBox.checked; this._renderSummary(); });
    this._spectralBox = spectralBox;
    spectralLabel.append(spectralBox, el('span', { text: SPECTRAL_LOSS_OPT_IN }));
    this._spectralRow.append(spectralLabel, this._spectralHint);
    this._notes = el('div', { className: 'olv-export-notes' });
    // The live "what you'll get" line — size, CRS, classification, before any write.
    this._summary = el('div', { className: SUMMARY_CLASS, text: '' });
    // The note is a sibling, not a tail on the summary line: the neutral
    // "what you'll get" facts stay readable while the caveat keeps its level.
    this._summaryNote = el('p', { className: 'olv-export-summary-note olv-hidden', text: '' });
    this._summaryNote.id = 'olv-export-summary-note';
    this._exportBtn = el('button', {
      className: 'olv-bc-convert olv-export-btn olv-lt-beam', type: 'button', text: 'Export',
      title: EXPORT_BUTTON_TOOLTIP,
    }) as HTMLButtonElement;
    this._exportBtn.addEventListener('click', () => void this._export());
    // The line under the summary describes the button: while the CRS step is
    // incomplete it is the reason Export cannot run.
    this._exportBtn.setAttribute('aria-describedby', 'olv-export-summary-note');
    this._status = el('p', { className: 'olv-export-status', text: STATUS_IDLE });
    // Announce the outcome when it appears; the warnings list sits under it.
    this._status.setAttribute('role', 'status');
    this._cropCancel.addEventListener('click', () => this._cropAbort?.abort());
    this._goScope = el('p', { className: 'olv-export-go-scope', text: '' });
    this._goScope.setAttribute('aria-hidden', 'true');
    this._goBar = el('div', { className: 'olv-export-go-bar' }, [this._goScope, this._exportBtn, this._status, this._cropCancel]);
    // The collapsed "Products" lane — derived artifacts (measurements today;
    // rasters / report / session to follow) kept out of the primary save flow.
    this._products = el('div', { className: 'olv-export-products' });
    this._health = el('div', { className: 'olv-export-health' });

    const body = el('div', { className: 'olv-export-body' });
    // The point-cloud export is one track, in the order it is worked through.
    this._rail = buildExportRail({
      // Readiness before the controls: what limits the claim is the first thing
      // an export surface should say, not something to find afterwards.
      check: [this._health],
      format: [this._label('Point cloud'), this._formatRow, this._compressRow],
      options: [
        this._crsLabel,
        this._crsRow,
        this._crsExtra,
        this._crsLocalNote,
        this._axisRow,
        this._fullResRow,
        this._classRow,
        ...this._legacy.rows,
        this._spectralRow,
      ],
      go: [this._summary, this._summaryNote, this._lossSlot, this._notes],
    });
    // The footer follows the rail, so it sticks to the bottom of the scroll
    // area until the export step is in view and then rests under it.
    body.append(this._rail.element, this._goBar, this._products);

    // The Output Center's deliverables — point-cloud formats, image export, PDF
    // report — moved here from the Inspector so every export lives in one place.
    // Wired only when the host supplies the callbacks; the controller drives the
    // load-time gating.
    if (callbacks.onExport && callbacks.onExportImage && callbacks.onExportReport) {
      this._deliverables = buildExportDeliverables({
        onExport: callbacks.onExport,
        onExportImage: callbacks.onExportImage,
        onExportReport: callbacks.onExportReport,
      });
      body.append(this._deliverables.element);
    } else {
      this._deliverables = null;
    }

    this.element.append(head, body);
    this.element.classList.add('olv-collapsed');
    this.setVisible(false);

    this._renderFormatPills();
    this._renderCrsPills();
    this._renderCrsExtra();
    this._renderFullResRow();
    this._renderCompressRow();
    this._renderClassRow();
    this._renderSummary();
    this._renderProducts();
    subscribeClipScope(() => this._redrawPart(() => { this._renderHealth(); this._renderFullResRow(); this._renderSummary(); }));
  }

  setVisible(on: boolean): void {
    this.element.style.display = on ? '' : 'none';
    if (on) void this._loadLosses();
    // The first time the Session row can be seen, load what its actions need,
    // so a press runs them at once. A failure here is quiet: a press tries
    // again and says why under the row.
    if (on && !this._actionsPrefetched && this._cb.runAction) {
      this._actionsPrefetched = true;
      try {
        asThenable(this._cb.runAction(null))?.then(undefined, () => { this._actionsPrefetched = false; });
      } catch {
        this._actionsPrefetched = false;
      }
    }
  }

  /** Fetch the information-loss block. A failed fetch leaves the export as it is and is tried again when the panel is next shown. */
  private async _loadLosses(): Promise<void> {
    if (this._lossesRequested) return;
    this._lossesRequested = true;
    try {
      const { ExportLosses } = await loadExportLosses();
      this._losses = new ExportLosses({ onChange: () => this._renderSummary(), onCheck: () => void this._export(true) });
      this._lossSlot.replaceChildren(this._losses.element);
      this._renderSummary();
    } catch {
      this._lossesRequested = false;
    }
  }

  /** Everything a loss list, and a tick that allows a loss, belongs to. */
  private _lossKey(): string {
    const keep = this._crsMode === 'keep';
    return JSON.stringify([
      this._optInKey(), this._crsMode, keep ? null : parseEpsg(this._targetEpsg), this._crsMode === 'reproject' ? parseEpsg(this._typedSource()) : null,
      this._fullRes && this._fullAvailable(), this._includeClass, this._rotateYUp, this._compression, this._cb.hasClassEdits?.() ?? false, clipOn() && (this._cb.getActiveClip?.() ?? null),
      this._cb.classRevision?.() ?? null,
    ]);
  }

  /** The source coordinate system in use, as one string; undefined while no list is shown for it. */
  private _crsState(): string | undefined {
    return this._losses ? JSON.stringify(this._cb.getResolvedSourceCrs?.() ?? null) : undefined;
  }

  /** Untick the boxes that allow a loss when what they were ticked for has changed. */
  private _syncApprovals(info: ExportCloudSummary | null, wrap: LegacyClassWrapNote | null): void {
    const state = {
      key: this._lossKey(),
      crs: this._crsState(),
      // The refusal states the wrapped codes and their count. Undefined while nothing can say.
      codes: this._wrapPreview && info?.classification ? wrap?.refusal ?? '' : undefined,
      list: info ? this._losses?.approvalState(this._lossRequest(info, wrap)) : undefined,
    };
    const before = this._approvedFor;
    this._approvedFor = state;
    // A part that has just become known is not a change.
    const same = (a?: string, b?: string): boolean => a === undefined || b === undefined || a === b;
    if (before === null || (before.key === state.key && same(before.crs, state.crs) && same(before.codes, state.codes) && same(before.list, state.list))) return;
    const ticked = this._legacy.clearTicks() || this._allowSpectralLoss;
    this._clearSpectralTick();
    if (ticked) this._losses?.approvalsCleared();
  }

  /**
   * The facts and the request a loss list is made from, as they stand. After a
   * second read of the source that gave nothing, the list in view is the one
   * of the reduced copy, ticked or not; a `pressed` export is held to the list
   * of what it does: write that copy, or read the source again.
   */
  private _lossRequest(info: ExportCloudSummary, wrap: LegacyClassWrapNote | null, pressed = false): ExportLossRequest {
    const full = this._fullRes && this._fullAvailable();
    const otherPoints = full || this._cropActive();
    const skips = pressed ? this._skipsReread() : this._rereadFailedFor === this._optInKey();
    const rereads = otherPoints || (this._rereadsSource(this._cb.hasFullSource() ? this._cb.getCloud() : null, this._format) && !skips);
    const resolver = this._cb.getResolvedSourceCrs;
    const target = parseEpsg(this._targetEpsg);
    const source = this._source();
    return {
      facts: {
        pointCount: info.pointCount, hasRgb: info.hasRgb, hasClassification: info.classProvenance !== 'none',
        // A scan with no known CRS resolves to a record that states none.
        hasCrs: resolver ? statesCrs(resolver()) : info.crsName !== null || info.hasWkt,
        columns: info.columns, wrappedClasses: this._wrapPreview && info.classification ? wrap?.points ?? 0 : null,
        spectral: info.spectral, acquisitionNotHeld: info.acquisitionNotHeld, truncation: info.truncation,
      },
      request: {
        format: this._format, crsMode: this._crsMode, includeClassification: this._includeClass, rereads, otherPoints,
        ...(source.epsg !== null && target != null ? { movesPoints: source.epsg !== target } : {}),
        ...(typedCodeReplaces(source) ? { replacesCrs: true } : {}),
        countsOpen: otherPoints || info.columns === undefined || clipOn() !== null,
        sample: !otherPoints && this._cb.isReduced() ? { held: info.pointCount, source: this._sourceCount() } : null,
      },
      // A list counted in the loaded points ends when their number changes.
      key: `${this._lossKey()}|${this._crsState()}|${otherPoints ? '' : info.pointCount}|${rereads}`,
    };
  }

  /** Draw the loss list for the scan and the options as they stand; hidden when nothing can be exported. */
  private _renderLosses(info: ExportCloudSummary | null, blocked: string | null, wrap: LegacyClassWrapNote | null = null): void {
    this._lossSlot.classList.toggle('olv-hidden', info === null || this._losses === null);
    if (!info || !this._losses) return;
    this._losses.show({
      ...this._lossRequest(info, wrap),
      busy: this._busy,
      blocked: this._clipEmpty ? 'The clip keeps no points.' : blocked,
    });
  }

  /** The active cloud's summary, its loss request and what its classes lose, for a request made with no render since the last change. */
  private _lossNow(): { readonly info: ExportCloudSummary | null; readonly wrap: LegacyClassWrapNote | null; readonly request: ExportLossRequest | null } {
    const info = this._cb.summaryInfo ? this._cb.summaryInfo() : cloudToSummary(this._cb.getCloud());
    const wrap = info && this._writesLegacyClasses(info) ? this._wrapPreview?.(info.classification) ?? null : null;
    return { info, wrap, request: info && this._losses ? this._lossRequest(info, wrap, true) : null };
  }

  /** Whether LAS 1.2 would write a classification the cloud has. */
  private _writesLegacyClasses(info: ExportCloudSummary): boolean {
    return this._format === 'las' && this._includeClass && info.classProvenance !== 'none';
  }

  /** Bring into view the box of every loss a check or a withheld export found. */
  private _nameBoxes(optInKey: string, report: ConvertReport): void {
    if (this._optInKey() !== optInKey || !this._losses) return;
    const { flags, reduced } = this._losses.boxesFor(report);
    this._legacy.noteFlags(optInKey, flags);
    if (reduced !== null) this._spectralNamed = reduced;
  }

  /** Enable or disable the image-export + report buttons as a group (see the deliverables). */
  setImageExportEnabled(enabled: boolean): void {
    this._deliverables?.setImageExportEnabled(enabled);
  }

  /** Per-mode availability override for the image-export buttons (see the deliverables). */
  setImageExportAvailability(
    availability: ReadonlyMap<ExportMode, { readonly available: boolean; readonly reason?: string }>,
  ): void {
    this._deliverables?.setImageExportAvailability(availability);
  }

  /**
   * Hide the point-cloud file-format quick export while a streaming scan is
   * active — a streaming cloud has no resident file to write those formats from.
   * Image export and the PDF report stay available (they render the live view).
   */
  setStreamingMode(streaming: boolean): void {
    this._streaming = streaming;
    if (this._deliverables) this._deliverables.formatSection.style.display = streaming ? 'none' : '';
  }

  /**
   * Render the export-health block from the canonical model. Empty when the
   * host supplies no health callback or no scan is exportable, so the panel
   * reads exactly as before for a host that does not wire it.
   */
  /** The health model, told whether the point export reads every point in the clip box from the stream. */
  private _currentHealth(): ExportHealth | null {
    const pointExportFullRead = this._cropActive() && clipOn() === 'keep-inside';
    return this._cb.exportHealth?.({ pointExportFullRead }) ?? null;
  }

  private _renderHealth(health: ExportHealth | null = this._currentHealth()): void {
    this._health.replaceChildren();
    this._healthKey = healthKey(health);
    this._rail.setCheck(health ? health.verdict : null);
    if (!health) return;
    // The sample item's fix is the full-resolution box below: one click ticks it.
    const canFullRes = this._fullAvailable() && (this._cb.isReduced() || this._streamCropAvailable());
    // An active clip limits what the point-cloud export writes, so the scope says so.
    const clip = clipScope();
    const block = renderExportHealthPanel(health, {
      fullResolution: canFullRes ? () => this._useFullRes() : undefined,
      scope: clip ? clipStatusText(clip) : this._clipNotCounted() ? CLIP_NOT_COUNTED : undefined,
    });
    this._health.append(block);
    // Only the rows with nothing to act on fold behind Details.
    this._rail.setCheck(health.verdict, calmHealthRows(block));
  }

  /** The "Export all N points" facts for a layer, read through this panel's callbacks. */
  fullFileFacts(id: string): FullFileLayerFacts | null {
    const src = this._cb.layerSource?.(id) ?? null;
    return src ? layerFacts({ id, ...src, includeClassification: this._includeClass, findings: this._findings?.countFor(id) ?? 0 }) : null;
  }

  /** Reload a layer at a raised budget, through the host's open path. */
  reloadLayer(id: string, budget: number): Promise<void> {
    return this._cb.reloadLayer?.(id, budget) ?? Promise.resolve();
  }

  /** Show a message through the host. */
  notify(message: string): void {
    this._cb.notify?.(message);
  }

  /**
   * Open on a layer with Convert at full resolution ticked. A refusal (class
   * edits, memory) is shown in the status before any decode starts.
   */
  preselectFullResolution(id: string, refusal?: string): void {
    this._cb.activateLayer?.(id);
    this.refresh();
    if (this._fullAvailable() && (this._cb.isReduced() || this._streamCropAvailable())) this._useFullRes();
    if (refusal) this._setStatus(refusal, 'error');
  }

  /**
   * A clip is on over a streamed scan, whose points load as the view moves, so
   * no kept count exists for it. A static scan's count only lags the debounce,
   * so it is never "not counted". A scan whose points cannot be exported
   * writes no file, so no count is promised for it.
   */
  private _clipNotCounted(): boolean {
    return this._streaming && clipOn() !== null && clipScope() === null && !this._cb.hasFullSource()
      && (this._cb.pointExportRefusal?.() ?? null) === null;
  }

  /**
   * Whether the export reads the streamed file: at full resolution, or always
   * for a LAS or LAZ streamed from disk, whose tile store holds no values to write.
   */
  private _cropActive(): boolean {
    return this._streamCropAvailable() && (this._fullRes || this._cb.streamCrop?.wholeFile?.() === true);
  }

  /** Whether a streamed scan is open that can be read again from its file. */
  private _streamCropAvailable(): boolean {
    return !this._cb.hasFullSource() && (this._cb.streamCrop?.sourceTotal() ?? null) !== null;
  }

  /** Whether a full-resolution export is possible: a local file, or a streamed COPC scan inside the clip box. */
  private _fullAvailable(): boolean {
    return this._cb.hasFullSource() || this._streamCropAvailable();
  }

  /** The active cloud's declared source count, when it declared more than it holds. */
  private _sourceCount(): number | null {
    if (!this._cb.hasFullSource()) return null;
    const c = this._cb.getCloud();
    const d = c ? c.sourceDeclaredPointCount ?? c.declaredPointCount : undefined;
    return c && d !== undefined && d > c.pointCount ? d : null;
  }

  /** Tick Convert at full resolution and put focus on it. */
  private _useFullRes(): void {
    this._fullRes = true;
    this._renderFullResRow();
    this._renderSummary();
    this._renderHealth();
    this._fullResRow.querySelector<HTMLInputElement>('.olv-export-fullres-box')?.focus();
  }

  /** Re-read the point count and size line only. */
  refreshSummary(): void {
    this._renderSummary();
  }

  private _summaryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The content the health block was last built from, so a tick rebuilds it only when that changes. */
  private _healthKey: string | null = null;

  /**
   * Re-read the summary at most every 600 ms: called for every streamed node,
   * since the count it states is the resident frontier, which grows as they
   * arrive. The last call always lands. The review block is rebuilt too when
   * its content changed, so its scan scope follows the point basis once every
   * record is resident.
   */
  refreshSummarySoon(): void {
    if (this._summaryTimer !== null) return;
    this._summaryTimer = setTimeout(() => {
      this._summaryTimer = null;
      this._renderSummary();
      const health = this._currentHealth();
      if (healthKey(health) !== this._healthKey) this._redrawPart(() => this._renderHealth(health));
    }, 600);
  }

  /**
   * Rebuild the health block alone. A terrain run's analysed basis (a sample
   * of a fully loaded scan) lands after its result, so the host calls this
   * once the run is complete and the Terrain products row reads that basis.
   */
  refreshHealth(): void {
    this._redrawPart(() => this._renderHealth());
  }

  /** Re-evaluate the full-resolution availability for the active cloud. */
  refresh(): void {
    this._press.run(() => this._redraw());
  }

  private _redraw(): void {
    this._dropOtherScanStatus();
    this._renderFormatPills();
    this._renderHealth();
    this._renderFullResRow();
    this._renderCompressRow();
    this._renderClassRow();
    this._renderSummary();
    this._renderProducts();
  }

  /** Draw `part` now, or the whole panel after the click when a control of it is held down. */
  private _redrawPart(part: () => void): void {
    this._press.run(part, () => this._redraw());
  }

  /**
   * Tell the panel whether the active scan has a real-world CRS (projected /
   * geographic). When `false` the Coordinate-System step collapses: the Keep /
   * Assign EPSG / Reproject pills + any EPSG fields are hidden, the mode is
   * forced back to 'keep' (a local scan can only be kept), and a one-line note
   * explains why. When `true` the step behaves exactly as before. The format
   * conversion (LAS / XYZ / ASC) and full-resolution behaviour are
   * untouched either way.
   */
  setCrsKnown(known: boolean, localFrameName: string | null = null): void {
    this._dropOtherScanStatus();
    this._crsKnown = known;
    this._localFrameName = known ? null : localFrameName;
    if (!known && this._crsMode !== 'keep') {
      // A local scan cannot assign / reproject — reset to keep so an export can't
      // carry a stale mode from a previously-loaded georeferenced scan.
      this._crsMode = 'keep';
      this._renderCrsPills();
      this._renderCrsExtra();
    } else if (this._crsMode === 'reproject' && (this._crsExtraOf.scan !== this._typedCodeScan() || this._crsExtraOf.known !== this._knownSourceCrs())) {
      // Drawn again only when the scan or its CRS has changed, so a field being typed in is kept.
      this._renderCrsExtra();
    }
    this._renderCrsStep();
    this._syncLas14();
    this._redrawPart(() => { this._renderCompressRow(); this._renderSummary(); });
  }

  /**
   * Check whether LAS 1.4 can carry the CRS this export would write, and move
   * the format to LAS 1.2 (with the reason shown) when it cannot. The check
   * runs the writer's own CRS plan, loaded on demand.
   */
  private _syncLas14(): void {
    const mode = this._crsKnown ? this._crsMode : 'keep';
    const source = this._source();
    const request = {
      mode,
      sourceEpsg: source.epsg,
      sourceWkt: source.crs?.wkt ?? null,
      targetEpsg: parseEpsg(this._targetEpsg),
      sourceCrs: source.crs,
      lonLat: this._xyDegrees()?.named === true,
    };
    const outEpsg = mode === 'keep' ? request.sourceEpsg : request.targetEpsg;
    this._las14.run(mode !== 'keep' && outEpsg == null ? null : request);
  }

  private _applyLas14(block: string | null): void {
    this._las14Block = block;
    const next = formatAfterLas14Block(this._format, block, this._formatAutoSwitched);
    this._dropNotesFor(next.format);
    ({ format: this._format, autoSwitched: this._formatAutoSwitched } = next);
    this.refresh();
  }

  /** Settles when the latest LAS 1.4 availability check has been applied. */
  whenLas14Checked(): Promise<void> {
    return this._las14.settled();
  }

  /** Show or collapse the Coordinate-System step per the known-CRS signal. */
  private _renderCrsStep(): void {
    const collapsed = !this._crsKnown;
    this._crsLabel.style.display = collapsed ? 'none' : '';
    this._crsRow.style.display = collapsed ? 'none' : '';
    this._crsExtra.style.display = collapsed ? 'none' : '';
    this._crsLocalNote.style.display = collapsed ? '' : 'none';
    // The axis rotation is for local models only; a resolved CRS clears it.
    if (!collapsed && this._rotateYUp) {
      this._rotateYUp = false;
      const box = this._axisRow.querySelector<HTMLInputElement>('input');
      if (box) box.checked = false;
    }
    this._syncCrsLocalNote();
    this._axisRow.style.display = collapsed ? '' : 'none';
  }

  private _syncCrsLocalNote(): void {
    const unread = this._cb.summaryInfo?.()?.spectral?.recordsNotRead?.includes('crs') === true;
    this._crsLocalNote.textContent = crsLocalNoteText(this._rotateYUp, this._localFrameName, unread, this._crsKnown ? null : this._source().own);
  }

  /**
   * Full-resolution checkbox. The viewer reduces large scans for display, so
   * this re-decodes the original file to convert every point. It's only
   * available for local files (a streamed/remote scan has no full source to
   * re-read) and only useful when the loaded view is actually reduced.
   */
  private _renderFullResRow(): void {
    keepFocus(this._fullResRow, () => this._drawFullResRow());
  }

  private _drawFullResRow(): void {
    const crop = this._streamCropAvailable();
    const available = this._cb.hasFullSource() || crop;
    const reduced = this._cb.isReduced();
    // The toggle is only meaningful when there's a local source AND the loaded
    // view was actually reduced. Otherwise force it off so it can't carry a
    // stale `checked` across cloud switches (which would re-decode pointlessly).
    // A streamed COPC scan is read again only inside the clip box, which also
    // brings the stored values the display drops, so it is offered either way.
    const usable = available && (reduced || crop);
    if (!usable) this._fullRes = false;

    const label = el('label', { className: 'olv-export-fullres-label' });
    const box = el('input', { className: 'olv-export-fullres-box', type: 'checkbox' }) as HTMLInputElement;
    box.checked = this._fullRes;
    box.disabled = !usable;
    box.addEventListener('change', () => { this._fullRes = box.checked; this._renderFullResRow(); this._renderSummary(); this._renderHealth(); });
    label.append(box, el('span', { text: 'Convert at full resolution' }));

    let hint: string;
    if (!available) hint = 'Full-resolution re-read isn’t available for this scan (no local file, or a stream other than COPC).';
    // A streamed file that was not read whole gives no export, and the summary says why.
    else if (crop && this._cb.streamCrop?.truncation?.()) hint = '';
    // Without a Keep inside clip box there is nothing to read again: one line
    // says so, and none once ticked, since the summary then says it.
    else if (crop && clipOn() !== 'keep-inside') hint = this._fullRes ? '' : 'Needs a Keep inside clip box.';
    else if (crop) hint = this._fullRes ? '' : 'Tick this to read every point inside the clip box from the file.';
    else if (reduced) {
      hint = 'The loaded view is reduced for display: tick this to convert every point (slower).';
      if (this._cb.getCloud()?.pointReduction === 'voxel-centroids') {
        hint += ' Without it, each point written is the average of the points near it, not a point of the file.';
      }
    }
    else hint = 'The loaded scan is already full resolution.';

    const drawn = [label, ...(hint ? [el('span', { className: 'olv-export-fullres-hint', text: hint })] : [])];
    const host = this._cb.editableCopy;
    const copy = host?.offered() ? (this._copyOffer ??= editableCopyOffer(host)) : null;
    copy?.refresh();
    if (copy && this._fullResRow.lastElementChild === copy.element) {
      // The control stays in the page, and with it the focus.
      while (this._fullResRow.firstElementChild !== copy.element) this._fullResRow.firstElementChild!.remove();
      this._fullResRow.prepend(...drawn);
    } else this._fullResRow.replaceChildren(...drawn, ...(copy ? [copy.element] : []));
  }

  /**
   * The Compression row, for the binary LAS writers only: XYZ and ASC are
   * text, so the row is hidden for them and a choice does not carry over.
   * LAZ compresses the written LAS records with LASzip (lazWrite.ts) in a
   * worker. Gzip wraps the written LAS bytes into a `.las.gz`, which the
   * viewer opens again as it is, and is offered where the platform provides
   * `CompressionStream`.
   */
  private _renderCompressRow(): void {
    keepFocus(this._compressRow, () => this._drawCompressRow());
  }

  private _drawCompressRow(): void {
    this._compressRow.replaceChildren();
    const isLas = this._format === 'las' || this._format === 'las14';
    if (!isLas || (this._compression === 'gzip' && !gzipAvailable())) this._compression = 'none';
    this._compressRow.classList.toggle('olv-hidden', !isLas);
    if (!isLas) return;

    const pills = el('div', { className: 'olv-bc-pills' });
    pills.setAttribute('role', 'group');
    pills.setAttribute('aria-label', 'Compression');
    for (const { value, label, tip } of COMPRESSION_CHOICES) {
      const pill = el('button', {
        className: `olv-bc-pill${this._compression === value ? ' is-active' : ''}`,
        text: label,
        tip,
        type: 'button',
      }) as HTMLButtonElement;
      pill.setAttribute('aria-pressed', String(this._compression === value));
      if (value === 'gzip' && !gzipAvailable()) {
        pill.disabled = true;
        pill.classList.add('is-disabled');
      } else {
        pill.addEventListener('click', () => {
          this._compression = value;
          this._renderCompressRow();
          this._renderSummary();
        });
      }
      pills.append(pill);
    }
    const hint = this._compression === 'laz' ? LAZ_HINT
      : this._compression === 'gzip' ? GZIP_HINT
      : gzipAvailable() ? '' : 'Gzip isn’t available in this browser.';
    this._compressRow.append(
      el('span', { className: 'olv-export-fullres-label', text: 'Compression' }),
      pills,
      ...(hint ? [el('span', { className: 'olv-export-fullres-hint', text: hint })] : []),
    );
  }

  /** Whether the active cloud's source codes are of unknown origin. */
  private _classOriginUnknown(): boolean {
    return (this._cb.summaryInfo?.() ?? cloudToSummary(this._cb.getCloud()))?.classOriginUnknown === true;
  }

  /** Whether the active cloud's codes are the producer's classes with hand edits made in the viewer. */
  private _classEditedInViewer(): boolean {
    return (this._cb.summaryInfo?.() ?? cloudToSummary(this._cb.getCloud()))?.classEditedInViewer === true;
  }

  /** Where the active cloud's classification came from. */
  private _classProvenance(): ClassificationProvenance {
    // Read the allocation-free summary — materializing a streaming snapshot just
    // to inspect its classification (which the class row is rendered from on
    // panel construction) concatenated every resident node into a PointCloud
    // before the user pressed Export. Fall back to a materialized cloud only
    // when the host provides no summary.
    const summary = this._cb.summaryInfo?.() ?? cloudToSummary(this._cb.getCloud());
    return summary?.classProvenance ?? 'none';
  }

  /**
   * Classification guard. Shown only when the cloud carries a classification.
   * For a DERIVED (heuristic) classification the row reads honestly — "not
   * survey-grade" — and the checkbox lets the user omit it from the written
   * file rather than ship a guess as if it were a producer classification.
   */
  private _renderClassRow(): void {
    keepFocus(this._classRow, () => this._drawClassRow());
  }

  private _drawClassRow(): void {
    this._classRow.replaceChildren();
    const provenance = this._classProvenance();
    if (provenance === 'none') {
      this._includeClass = true; // no class to omit — never carry a stale opt-out
      return;
    }
    const label = el('label', { className: 'olv-export-fullres-label' });
    const box = el('input', { className: 'olv-export-fullres-box', type: 'checkbox' }) as HTMLInputElement;
    // Only the LAS formats have a class field. For XYZ and ASC the box shows
    // what is written (no classes) and stays off; the choice made for LAS is
    // kept for when a LAS format is picked again.
    const writesClasses = this._format === 'las' || this._format === 'las14';
    box.checked = writesClasses && this._includeClass;
    box.disabled = !writesClasses;
    box.addEventListener('change', () => { this._includeClass = box.checked; this._renderSummary(); });
    label.append(box, el('span', { text: 'Include classification' }));

    const hint = !writesClasses
      ? `${CONVERT_FORMATS[this._format].label} has no class column, so classes are not written.`
      : provenance === 'derived'
      ? 'Derived (heuristic), not survey-grade. Untick to omit it from the file.'
      : provenance === 'cleared' ? `Cleared: ${CLEARED_CLASS_NOTE}.`
      : this._classOriginUnknown() ? CLASS_ORIGIN_UNKNOWN_NOTE
      : this._classEditedInViewer() ? `${CLASSES_EDITED_IN_VIEWER_LABEL}.` : 'From the source file.';
    this._classRow.append(label, el('span', { className: 'olv-export-fullres-hint', text: hint }));
  }

  /**
   * Whether a LAS export of `cloud` reads the source file again for its stored
   * 16-bit RGB, NIR or extra bytes. Only a whole local file is read again.
   */
  private _rereadsSource(cloud: PointCloud | null, format: string): boolean {
    return cloud != null && needsNativeChannels(cloud, format) && this._cb.hasFullSource() && !this._cb.isReduced();
  }

  /** The format and scan a tick of an opt-in box, or a failed re-read, belongs to. */
  private _optInKey(): string {
    return `${this._format}|${this._cb.getActiveScanId?.() ?? ''}`;
  }

  /** Whether the next export writes the reduced copy without reading the source again. */
  private _skipsReread(): boolean {
    return this._allowSpectralLoss && this._rereadFailedFor === this._optInKey();
  }

  /** Clear the reduced copy tick, and forget a failed re-read, when `key` is another format or scan. */
  private _syncSpectral(key: string): void {
    if (key === this._spectralFor) return;
    this._spectralFor = key;
    this._clearSpectralTick();
    this._rereadFailedFor = null;
    this._spectralNamed = null;
  }

  private _clearSpectralTick(): void {
    this._allowSpectralLoss = false;
    this._spectralBox.checked = false;
  }

  /**
   * Whether the export writes from the source records, which hold the stored
   * channels and Extra Bytes. A whole local file is re-read at export, unless
   * that read already gave nothing for this format and scan. A stream crop
   * reads them from the file too.
   */
  private _writesStoredChannels(): boolean {
    const fell = this._rereadFailedFor === this._optInKey();
    return (this._cb.hasFullSource() && (this._fullRes || (!fell && !this._cb.isReduced()))) || (this._cropActive());
  }

  /**
   * Name the source values this export would not carry, beside the box that
   * allows it. True when the export reads the source file again for them.
   */
  private _renderSpectralRow(source: SourceSpectral | undefined, notHeld: readonly AcquisitionField[] = [], columns?: StoredColumns): boolean {
    // A tick allows a reduced copy in one format of one scan; another asks again.
    const shownFor = this._optInKey();
    this._syncSpectral(shownFor);
    const fell = this._rereadFailedFor === shownFor;
    const local = this._cb.hasFullSource();
    const reread = this._writesStoredChannels();
    // The re-read also brings the acquisition fields the display load left out.
    // They are listed here only once a re-read gave nothing; an export that
    // never reads again names them in the summary, and is not refused for them.
    const acquisition = fell && !this._fullRes ? acquisitionForTarget(notHeld, this._format) : [];
    const losses = spectralLosses(source, storedChannelsHeld(columns, reread, source), this._format, acquisition);
    const readsAgain = !this._fullRes && this._rereadsSource(local ? this._cb.getCloud() : null, this._format);
    // After a re-read that gave nothing, an unticked export reads the source
    // again; before one, it is refused for the values listed. A stream's RGB
    // depth is known only once the crop is read, so that loss alone may not refuse.
    const outcome = fell && readsAgain
      ? 'Ticked, the export writes this copy without reading the source file again. Unticked, it reads the source file again.'
      : losses.length === 1 && losses[0] === RGB_DEPTH_UNKNOWN_LOSS
        ? 'Unticked, the export is refused if the points read hold more than 8 bits of RGB detail.'
        : 'Unticked, the export is refused.';
    this._spectralRow.classList.toggle('olv-hidden', losses.length === 0 && this._spectralNamed === null);
    this._spectralHint.textContent = losses.length > 0 ? `${spectralLossSentence(losses)} ${outcome}` : this._spectralNamed ?? '';
    return readsAgain && !this._skipsReread();
  }

  /** Recompute the live "what you'll get" line from the active cloud + options. */
  private _renderSummary(): void {
    // Prefer the allocation-free summary; only fall back to getCloud() (which can
    // materialize a streaming snapshot) when no host summaryInfo is wired. This
    // keeps the live summary off the heavy path — the snapshot is built on Export.
    const info: ExportCloudSummary | null = this._cb.summaryInfo
      ? this._cb.summaryInfo()
      : cloudToSummary(this._cb.getCloud());
    // The class wrap preview means something only while LAS 1.2 would write a
    // classification the cloud has.
    const legacyClasses = info != null && this._writesLegacyClasses(info);
    // Snapshot BEFORE `_legacyClassWrap` runs below: a fresh attempt clears
    // this flag as part of starting itself, so reading it afterwards would
    // only ever see that fresh (unset) state, never the failure that made
    // THIS render happen.
    const wrapPreviewLoadFailed = legacyClasses && this._wrapPreviewFailed;
    const legacyClassWrap = legacyClasses ? this._legacyClassWrap(info.classification) : null;
    this._syncApprovals(info, legacyClassWrap);
    // A LAS 1.2 box shows once a refusal names it, or the wrap box once the
    // preview does; a tick from another format or scan is cleared here.
    this._legacy.render(this._optInKey(), { writesClasses: legacyClasses, wrapPreviewed: legacyClassWrap != null });
    const rereads = this._renderSpectralRow(info?.spectral, info?.acquisitionNotHeld, info?.columns);
    const formatLabel = CONVERT_FORMATS[this._format].label;
    if (!info) {
      this._summary.textContent = '';
      this._summaryNote.textContent = '';
      this._summaryNote.classList.add('olv-hidden');
      this._goScopeText = '';
      this._syncExportButton(null);
      this._renderLosses(null, null);
      return;
    }
    const refusal = this._cb.pointExportRefusal?.() ?? null;
    if (refusal) {
      this._clipEmpty = false;
      this._summary.className = SUMMARY_CLASS;
      this._summary.replaceChildren(el('span', { className: 'olv-export-summary-line', text: refusal }));
      this._summaryNote.textContent = '';
      this._summaryNote.className = 'olv-export-summary-note olv-hidden';
      this._goScopeText = formatLabel;
      this._syncExportButton(refusal);
      this._renderLosses(null, null);
      return;
    }
    // An active clip limits what either export writes: the loaded points it
    // keeps, or (at full resolution) about its share of the source's points.
    const clip = clipScope();
    // In `info`, a CRS that is neither projected nor geographic has no name, and a CRS without a name has a placeholder. LAS 1.2 holds an EPSG code only.
    const own = this._crsMode === 'keep' ? this._source().own : null;
    const uncoded = own !== null && own.epsg == null;
    const system = uncoded ? uncodedSystem(own) : null;
    const unusable = system === 'not-identified' || system === 'set-unusable';
    const unnamed = uncoded && typeof system === 'object' && system !== null && ownName(own) === null ? system.name : null;
    const input: ExportSummaryInput = {
      pointCount: clip ? clip.kept : info.pointCount,
      clip,
      clipNotCounted: this._clipNotCounted(),
      truncation: info.truncation ?? null,
      format: this._format,
      hasRgb: info.hasRgb,
      hasGpsTime: info.hasGpsTime,
      crsMode: this._crsMode,
      crsLabel: unusable ? null : unnamed ?? info.crsName ?? (own && isGeocentric(own) ? own.name : null),
      localFrameName: system === 'none' ? null : this._localFrameName,
      crsUncoded: uncoded,
      crsUnusable: unusable,
      targetEpsg: parseEpsg(this._targetEpsg),
      hasWkt: info.hasWkt,
      classification: this._classProvenance(),
      classOriginUnknown: this._classOriginUnknown(),
      classEditedInViewer: this._classEditedInViewer(),
      includeClassification: this._includeClass,
      viewDecimated: this._cb.isReduced(),
      fullRes: this._fullRes && this._fullAvailable(),
      // A stream crop reads only the clip box, so only a local file is a whole-file re-read.
      wholeFileReread: this._cb.hasFullSource(),
      sourcePointCount: this._sourceCount(),
      hasClassEdits: this._cb.hasClassEdits?.() ?? false,
      gzip: this._compression === 'gzip',
      laz: this._compression === 'laz',
      legacyClassWrap,
      allowLegacyClassWrap: this._legacy.wrapAllowed,
      // Named before writing when the export will not read these fields again.
      acquisitionNotRead: rereads || (this._fullRes && this._fullAvailable())
        ? null
        : acquisitionNotReadEvent(acquisitionForTarget(info.acquisitionNotHeld ?? [], this._format), info.pointCount, info.acquisitionSource)?.message ?? null,
      sourceStep: info.sourceFloat32
        ? sourceStepLine(info.sourceFloat32, this._source().crs)?.text ?? null
        : null,
    };
    const s = buildExportSummary(input);
    // The CRS step's own reason leads, so the line under the summary is the
    // one the Export button names as its description.
    const crsBlock = s.clipKeepsNone ? null : this._crsBlock();
    const note = crsBlock
      ? { level: 'error' as const, message: crsBlock }
      : wrapPreviewLoadFailed
      ? { level: 'warn' as const, message: WRAP_PREVIEW_LOAD_FAILED }
      : s.warnings.find((w) => w.level === 'error') ??
        s.warnings.find((w) => w.level === 'warn') ??
        s.warnings.find((w) => w.level === 'info');
    // A scan is open but holds no points yet (a stream before its first node):
    // "Open a scan to export" would say the opposite of what is on screen.
    // One fact per line in the panel's own type: a joined line wrapped mid-phrase.
    const lines = this._cropActive()
      ? streamCropSummary(clipOn(), CONVERT_FORMATS[this._format].label, this._cb.streamCrop?.wholeFile?.() === true, this._cb.streamCrop?.truncation?.())
      : input.pointCount === 0 && !clip && this._cb.isStreamingPending?.() ? [WAITING_FOR_POINTS] : s.lines.length > 0 ? s.lines : [s.line];
    // A streamed source's validity fields not yet confirmed as flags: their missing-sample count is unknown.
    // Only LAS 1.4 from the source records writes the field itself. A full
    // decode of a local file reads the fields a sampled load left unconfirmed.
    const fieldKept = this._format === 'las14' && this._writesStoredChannels();
    const fullDecode = this._fullRes && this._cb.hasFullSource();
    const unconfirmed = validityUnconfirmedShown(info.spectral, fullDecode).map((f) => validityUnconfirmedPanelLine(f, fieldKept));
    const unread = recordsNotReadLines(info.spectral, this._includeClass && (this._format === 'las' || this._format === 'las14')).map((l) => `${l}.`);
    this._summary.replaceChildren(...[...lines, ...unconfirmed, ...unread].map((text) => el('span', { className: 'olv-export-summary-line', text })));
    // Nothing to write while the clip keeps no points; a run in progress keeps its own lock.
    this._clipEmpty = s.clipKeepsNone;
    this._goScopeText = lines.length > 0 ? `${formatLabel} · ${lines[0]}` : formatLabel;
    this._syncExportButton(crsBlock, rereads);
    this._renderLosses(info, crsBlock, legacyClassWrap);
    this._summary.className = SUMMARY_CLASS;
    this._summaryNote.textContent = note ? note.message : '';
    this._summaryNote.className = note
      ? `olv-export-summary-note is-${note.level}`
      : 'olv-export-summary-note olv-hidden';
  }

  /**
   * The Export button's state. Disabled while a run is in progress or the clip
   * keeps no points; marked unavailable (aria-disabled, still focusable) while
   * the CRS step is incomplete, with the reason in the line under the summary,
   * which describes the button, and in its title. The export makes the same
   * checks again when pressed.
   */
  private _syncExportButton(crsBlock: string | null, rereads = false): void {
    const btn = this._exportBtn;
    btn.disabled = this._busy || this._clipEmpty;
    const blocked = crsBlock !== null && !this._busy && !this._clipEmpty;
    btn.setAttribute('aria-disabled', String(blocked));
    const reason = this._clipEmpty
      ? 'The clip keeps no points. Move or resize the clip box, or turn the clip off.'
      : blocked ? crsBlock : null;
    btn.title = reason ?? (rereads ? `${EXPORT_BUTTON_TOOLTIP} ${SOURCE_REREAD_NOTE}` : EXPORT_BUTTON_TOOLTIP);
    // The footer line gives the reason while Export is unavailable.
    this._goScope.textContent = reason ?? this._goScopeText;
    this._goScope.classList.toggle('is-blocked', reason !== null);
  }

  /**
   * What the LAS 1.2 write gate will say about the resident classes. The first
   * call fetches the guard and renders again once it arrives; until then, and
   * for a scan whose classes are not resident, the preview says nothing and
   * the write gate still decides.
   *
   * A failed fetch re-renders too, showing the honest "could not load" state
   * `_renderSummary` reads from `_wrapPreviewFailed` (snapshotted there before
   * this method runs). The request flag stays SET through that one render —
   * the render this method's own catch triggers — and is only cleared once it
   * returns, so a chunk that keeps failing cannot retry itself in a tight
   * synchronous loop; a LATER, separately-triggered render is what retries.
   */
  private _legacyClassWrap(classification: Uint8Array | null | undefined): LegacyClassWrapNote | null {
    if (!classification) return null;
    if (this._wrapPreview) return this._wrapPreview(classification);
    if (!this._wrapPreviewRequested) {
      this._wrapPreviewRequested = true;
      this._wrapPreviewFailed = false;
      loadLegacyClassGuard()
        .then((m) => {
          this._wrapPreview = m.previewLegacyClassWrap;
          this._renderSummary();
        })
        .catch(() => {
          this._wrapPreviewFailed = true;
          this._renderSummary();
          this._wrapPreviewRequested = false;
        });
    }
    return null;
  }

  /**
   * The "Products" section: the artifacts derived from a scan (measurements as
   * open vector formats, the integrity report, the map outlines) as opposed to
   * the point-cloud file the panel's primary flow writes.
   *
   * It used to be a one-line text toggle over a collapsed strip of small pills,
   * which put a session's actual deliverables below the fold and made them read
   * like an appendix. It is now a titled section, open by default, with each
   * product a full-width button under a group label and a line saying what the
   * file contains or why it is unavailable. Renders nothing when the host wires
   * no product callbacks.
   */
  /**
   * Re-render the products. The signing block is moved back in, not rebuilt.
   * A control of the list that had keyboard focus gets it back.
   */
  private _renderProducts(): void {
    keepFocus(this._products, () => this._renderProductList(), '.olv-export-product-group');
  }

  private _renderProductList(): void {
    this._products.replaceChildren();
    // The Products section carries two independent lanes: the measurement
    // deliverables (which need the measure surface wired) and the map outlines
    // (the Site KML and the Scan-area polygon). The scan-area polygon is derived
    // from the loaded cloud's footprint, so it does not depend on a measurement
    // ever being placed — nor on the measurement export being wired. Render the
    // section whenever EITHER lane has a host callback, so the always-available
    // scan-area control surfaces even when no measurement tool is in play.
    const hasMeasureLane = Boolean(this._cb.exportMeasurements);
    const hasMapLane = Boolean(this._cb.exportKml || this._cb.exportScanFootprint);
    const terrain = this._terrainExports;
    const runAction = this._cb.runAction;
    if (!hasMeasureLane && !hasMapLane && !terrain && !runAction) return;
    // Defensive: this runs during construction, before the host's lazy viewer
    // resolves. A callback that throws (e.g. dereferencing a not-yet-ready
    // viewer) must degrade to 0, never take down panel/app init.
    let count = 0;
    try {
      count = this._cb.measurementCount?.() ?? 0;
    } catch {
      count = 0;
    }

    const head = el('button', {
      className: 'olv-export-products-head',
      type: 'button',
      tip: 'Show or hide the list of exportable products for this scan.',
    });
    const chevron = el('span', { className: 'olv-export-products-chevron', text: '▾' });
    head.append(el('span', { text: 'Products' }), chevron);
    const content = el('div', { className: 'olv-export-products-body' });
    const applyOpen = (): void => {
      head.setAttribute('aria-expanded', this._productsOpen ? 'true' : 'false');
      content.classList.toggle('olv-hidden', !this._productsOpen);
      chevron.classList.toggle('is-closed', !this._productsOpen);
    };
    applyOpen();
    head.addEventListener('click', () => {
      this._productsOpen = !this._productsOpen;
      applyOpen();
    });

    if (hasMeasureLane) {
      const measureRow = el('div', { className: 'olv-export-product-actions' });
      // GeoJSON is lon/lat by definition: the same CRS gate as the KML buttons.
      const geoStatus = this._cb.measurementGeoJsonStatus ? this._readStatus(this._cb.measurementGeoJsonStatus) : { ready: true, reason: '' };
      ([['geojson', 'GeoJSON'], ['csv', 'CSV']] as const).forEach(([fmt, label]) => {
        const lonLatOk = fmt === 'csv' || geoStatus.ready;
        measureRow.append(
          this._productButton(
            label,
            count > 0 && lonLatOk,
            () => this._cb.exportMeasurements?.(fmt),
            count > 0 && !lonLatOk ? geoStatus.reason || 'Needs a georeferenced scan.' : NO_MEASUREMENTS_HINT,
            `Save the measurements you placed as ${label}.`,
          ),
        );
      });
      // Integrity report (JSON) — the same measurements, stamped
      // with provenance + a verifiable content digest (catches accidental/casual
      // edits; not a cryptographic signature). The honest deliverable.
      if (this._cb.exportIntegrityReport) {
        const btn = this._productButton(
          'Report with verification checksum',
          count > 0,
          () => this._cb.exportIntegrityReport?.(),
          NO_MEASUREMENTS_HINT,
          'Save the measurements with a verification checksum (a SHA-256 digest). The digest alone cannot prove who made the file; turn on signing below to add a signature.',
        );
        btn.setAttribute('data-testid', 'export-integrity-report');
        // One signing block for the panel's life, so a refresh keeps its state.
        this._signing ??= buildReportSigningControls();
        measureRow.append(btn, this._signing);
      }
      const measurePlural = count === 1 ? '' : 's';
      content.append(
        this._productGroup(
          'Measurements',
          measureRow,
          count === 0
            ? NO_MEASUREMENTS_HINT
            : `${count} measurement${measurePlural} ready to export.`,
          'measurements',
        ),
      );
      // The durable findings ledger: curate the results worth keeping (each with
      // its band and caveats), then export the whole ledger as the same signed
      // integrity report. Mounted only when the host wires both halves, and lazily
      // (the panel + store are a separate chunk). An already-mounted panel is
      // re-attached to the fresh slot so its ledger survives a re-render.
      // Shown under the rule its sibling deliverables use: once a measurement
      // exists, or once the ledger already holds something. An empty ledger
      // beside an empty measurement list offered three inert controls.
      const ledgerHasEntries = (this._findings?.all.length ?? 0) > 0;
      if (this._cb.collectMeasurementFindings && this._cb.exportFindingsReport && (count > 0 || ledgerHasEntries)) {
        const slot = el('div', { className: 'olv-findings-slot' });
        content.append(this._productGroup('Saved findings', slot, undefined, 'findings'));
        this._findingsSlot = slot;
        if (this._findingsPanel) {
          slot.append(this._findingsPanel.element);
        } else if (this._findingsNote) {
          // Only the button retries: a re-render must not start another import.
          slot.append(this._findingsNote);
        } else {
          this._mountFindingsLedger();
        }
      }
    }

    // The map lane: everything that lands in KML viewers and GIS software as lon/lat.
    // Each entry is offered only when the host wires it, and each carries its
    // own readiness because they gate on different things: the site file needs
    // features to place, the outline needs only a known coordinate system.
    const mapRow = el('div', { className: 'olv-export-product-actions' });
    const mapHints: string[] = [];
    if (this._cb.exportKml) {
      const status = this._readStatus(this._cb.kmlStatus);
      mapRow.append(
        this._productButton(
          'Site KML',
          status.ready,
          () => this._cb.exportKml?.(),
          status.reason || 'Needs a georeferenced scan.',
          "Open the scan's bounding rectangle, notes and measurements in Google Earth.",
        ),
      );
      mapHints.push(
        status.ready
          ? "Site KML: the scan's bounding rectangle, plus annotations, measurements and saved views."
          : `Site KML: ${status.reason || 'needs a georeferenced scan.'}`,
      );
    }
    if (this._cb.exportScanFootprint) {
      const status = this._readStatus(this._cb.scanFootprintStatus);
      const btn = this._productButton(
        'Scan area (KML polygon)',
        status.ready,
        () => this._cb.exportScanFootprint?.(),
        status.reason || 'Needs a scan with a known coordinate system.',
        'Save the ground area the scan covers, as one polygon for a map.',
      );
      btn.setAttribute('data-testid', 'export-scan-footprint');
      mapRow.append(btn);
      mapHints.push(
        status.ready
          ? "Scan area: the outline of the scan's points, as a lon/lat polygon. A streamed scan gets its bounding rectangle."
          : `Scan area: ${status.reason || 'needs a scan with a known coordinate system.'}`,
      );
    }
    if (mapHints.length > 0) {
      content.append(this._productGroup('Google Earth', mapRow, mapHints.join(' ')));
    }

    // The terrain lane: the Analyse panel's own DEM package and contour map
    // sheet, run by the panel that holds the result. Shown once a result exists;
    // before that, one line says what it will hold and why it is empty.
    let ready = false;
    if (terrain) {
      try { ready = terrain.ready(); } catch { ready = false; }
      if (ready) {
        content.append(
          this._terrainProduct(terrain, 'dem', 'Terrain surface', 'DEM package (ZIP)', 'terrain-dem',
            'Save the elevation rasters with their metadata sheet.'),
          this._terrainProduct(terrain, 'contours', 'Contours', 'Contour map sheet (PDF)', 'contours',
            'Open the map sheet dialog for the contours.'),
          this._terrainProduct(terrain, 'contours-png', 'Contour map image', 'Contour map (PNG)', 'contours-png',
            'Save the contour map as an image, in the sheet style last chosen.'),
        );
      }
    }
    if (!ready) content.append(this._productGroup('Terrain', el('div'), TERRAIN_LANE_WAITING));
    content.append(el('p', { className: 'olv-export-fullres-hint', text: MADE_ELSEWHERE }));
    // The session file holds annotations and saved views too, so it is offered
    // here as well as on the Measurements panel, which shows only once there
    // is a measurement. Both buttons run the palette's own actions.
    if (runAction) {
      const sessionRow = el('div', { className: 'olv-export-product-actions' });
      // Why the last press ran nothing; kept across a re-render, cleared by the next press.
      const note = el('span', { className: 'olv-export-fullres-hint', text: this._sessionNote });
      note.setAttribute('role', 'status');
      this._sessionNoteEl = note;
      const say = (text: string): void => {
        this._sessionNote = text;
        if (this._sessionNoteEl) this._sessionNoteEl.textContent = text;
      };
      const sessionButton = (id: SessionActionId, label: string, tip: string): HTMLButtonElement => {
        const btn = this._productButton(label, true, () => {
          say('');
          const failed = (err: unknown): void => say(sessionActionFailure(label, err));
          try {
            asThenable(runAction(id))?.then(undefined, failed);
          } catch (err) {
            failed(err);
          }
        }, undefined, tip);
        btn.setAttribute('data-action', id);
        return btn;
      };
      sessionRow.append(
        sessionButton('session.export', SAVE_SESSION, SAVE_SESSION_HINT),
        sessionButton('session.open', OPEN_SESSION, 'Open a saved .olvsession beside the same scan file.'),
        sessionButton('review.create', CREATE_REVIEW_PACKAGE, 'Package findings, saved views, the report and files for someone to review.'),
        sessionButton('review.open', OPEN_REVIEW_PACKAGE, 'Open an .olvreview package to read its report and findings.'),
      );
      content.append(this._productGroup('Report series', el('div', { className: 'olv-export-product-actions' }, [
        sessionButton('export.reportSeries', REPORT_SERIES, 'One PDF with a page for each finding or zone summary you choose, previewed before it is saved.'),
      ])));
      const groundRow = el('div', { className: 'olv-export-product-actions' }, [
        sessionButton('export.groundPoints', 'Ground points (CSV)', 'Select ground returns one per grid cell from the scan file and save them as CSV with metadata.'),
      ]);
      content.append(this._productGroup('Ground points', groundRow));
      const group = this._productGroup('Session', sessionRow);
      group.append(note);
      content.append(group);
    }
    this._products.append(head, content);
    if (this._selected && (this._cb.getActiveScanId?.() ?? null) !== this._selectedScan) this._selected = null;
    if (this._selected) this._markSelected(this._selected, false);
  }

  /**
   * Wire the terrain lane. `ready` says whether a result exists; `run` hands the
   * export to the panel that holds it. Set by the workspace shell.
   */
  setTerrainExports(t: TerrainExportsLane | null): void {
    this._terrainExports = t;
    // The health block's terrain row reads the same run.
    this._redrawPart(() => { this._renderHealth(); this._renderProducts(); });
  }

  /**
   * Open the Products lane with one product marked and its first action
   * focused. Returns false when that product is not offered right now.
   */
  select(product: ExportProduct): boolean {
    this._productsOpen = true;
    this._selected = product;
    this._selectedScan = this._cb.getActiveScanId?.() ?? null;
    this._renderProducts();
    return this._markSelected(product, true);
  }

  private _markSelected(product: ExportProduct | null, focus: boolean): boolean {
    let found = false;
    for (const g of Array.from(this._products.querySelectorAll<HTMLElement>('.olv-export-product-group'))) {
      const on = g.dataset.product === product;
      g.classList.toggle('is-selected', on);
      if (on) g.setAttribute('aria-current', 'true');
      else g.removeAttribute('aria-current');
      if (on && focus) {
        found = true;
        g.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus({ preventScroll: true });
        g.scrollIntoView?.({ block: 'nearest' });
      } else if (on) found = true;
    }
    return found;
  }

  /** The findings ledger once it exists, by reference. Read only. */
  findingsLedger(): SessionFindings | null {
    return this._findings;
  }

  /** Told when the findings ledger is built and whenever it changes. */
  watchFindings(fn: () => void): () => void {
    this._findingsWatchers.add(fn);
    return () => { this._findingsWatchers.delete(fn); };
  }

  /**
   * Read a readiness callback without letting it break the render. Same reason
   * as the measurement count above: this runs during construction, before the
   * host's lazy viewer exists, so a dereference in the host must degrade to "not
   * ready" rather than take down app init.
   */
  private _readStatus(
    fn: (() => { ready: boolean; reason: string }) | undefined,
  ): { ready: boolean; reason: string } {
    try {
      return fn?.() ?? { ready: false, reason: '' };
    } catch {
      return { ready: false, reason: '' };
    }
  }

  /** One labelled product group: label, its stacked actions, one line of hint. */
  /**
   * Lazily import the findings store + panel (kept out of the index bundle) and
   * mount them into `slot`. Guarded so the dynamic import fires once; if the
   * Products lane re-renders before the chunk resolves, the panel lands in the
   * latest slot via the re-attach path above. Callbacks are re-read from `_cb`
   * at mount time, so this stays correct if the host rewires them.
   */
  private _mountFindingsLedger(): void {
    if (this._findingsMountStarted) return;
    this._findingsMountStarted = true;
    void Promise.all([loadFindingsPanel(), loadSessionFindings()]).then(
      ([panelMod, findingsMod]) => {
        // A chunk the stale-deploy recovery defaulted out resolves undefined.
        if (!panelMod || !findingsMod) throw new Error(FINDINGS_LOAD_FAILED);
        const { buildFindingsPanel } = panelMod;
        const { SessionFindings } = findingsMod;
        clearChunkFailure('saved-findings');
        this._findings = new SessionFindings();
        const notify = (): void => { for (const fn of [...this._findingsWatchers]) fn(); };
        this._findings.subscribe(notify);
        notify();
        this._findingsPanel = buildFindingsPanel({
          findings: this._findings,
          // Bind the ledger to the scan BEFORE anything is added to or read from
          // it. A report describes one dataset, so a ledger holding another
          // scan's numbers has no honest representation in it.
          collectMeasurements: () => {
            this._retargetFindings();
            const collect = this._cb.collectMeasurementFindings;
            if (!collect) return Promise.resolve([]);
            return collectForOpenScan(this._findings?.ownerId ?? null, this._activeFindingsId, collect);
          },
          exportReport: async (live) => {
            // Captured at click time: the owner and a copy of its findings.
            const owner = this._findings?.ownerId ?? null;
            const f = [...live];
            const refuse = (): 'refused' => {
              // The active scan changed since the list was shown. Its own
              // findings are now on screen and the previous scan's are kept, so
              // refuse rather than sign them as this scan's.
              this._setStatus(
                'Report not written. The active scan changed, so the panel now shows this scan\'s '
                + 'saved findings. The other scan\'s findings are kept. Review and export again.',
                'error',
              );
              this._findingsPanel?.refresh();
              return 'refused';
            };
            if (this._retargetFindings() > 0 || f.length === 0) return refuse();
            const run = this._cb.exportFindingsReport;
            if (!run) return 'failed';
            const isCurrent = (): boolean => findingsScanOpen(owner, this._activeFindingsId);
            if ((await run(f, isCurrent)) === 'stale') {
              this._retargetFindings();
              return refuse();
            }
            return 'downloaded';
          },
        });
        // The lane may have re-rendered while the chunk loaded: land in its slot now.
        this._findingsSlot?.append(this._findingsPanel.element);
      },
    ).catch((err: unknown) => {
      // Offline or a failed chunk: say so in the slot and let the user retry.
      // Anything else is a bug; log it, and drop a half-built ledger so a retry
      // does not leave a second store subscribed beside the first.
      console.error('[ExportPanel] saved findings did not mount', err);
      this._findingsMountStarted = false;
      if (this._findingsPanel) return;
      this._findings = null;
      const chunk = err instanceof Error && (err.message === FINDINGS_LOAD_FAILED || classifyLoadError(err) === 'stale-chunk');
      if (countChunkFailure('saved-findings') > 1) {
        const again = el('p', { className: 'olv-findings-load-failed olv-export-fullres-hint', text: `${chunkFailureText('Saved findings')} ` });
        const reload = chunkReloadAction();
        if (reload) {
          const b = el('button', { className: 'olv-bc-pill olv-export-product-btn', text: reload.label, title: RELOAD_ADVICE }) as HTMLButtonElement;
          b.type = 'button';
          b.addEventListener('click', reload.onClick);
          again.append(b);
        }
        this._findingsNote = again;
        this._findingsSlot?.append(again);
        return;
      }
      const note = el('p', {
        className: 'olv-findings-load-failed olv-export-fullres-hint',
        text: chunk ? 'Saved findings could not load. Check the connection and try again. ' : 'Saved findings could not load. ',
      });
      const retry = el('button', { className: 'olv-bc-pill olv-export-product-btn', text: 'Try again', tip: 'Load saved findings again' }) as HTMLButtonElement;
      retry.type = 'button';
      retry.addEventListener('click', () => { note.remove(); this._findingsNote = null; this._mountFindingsLedger(); });
      note.append(retry);
      this._findingsNote = note;
      this._findingsSlot?.append(note);
    });
  }

  /**
   * Re-bind the findings ledger to the active scan. Returns how many findings
   * were discarded because they belonged to another scan (0 in the normal case,
   * so an idle call is free).
   */
  /** Drop the saved findings kept for a scan that has been removed. */
  forgetFindingsFor(scanId: string): void {
    this._findings?.forget(scanId);
  }

  private readonly _activeFindingsId = (): string | null => this._cb.activeFindingsTargetId?.() ?? null;

  private _retargetFindings(): number {
    if (!this._findings) return 0;
    return this._findings.retarget(this._activeFindingsId());
  }

  /**
   * One terrain lane product. A product that cannot run is disabled and says
   * why, on hover and under the button; a refusal at click time writes its
   * reason in the same place and to the polite live region, so a press never
   * ends in silence.
   */
  private _terrainProduct(
    terrain: TerrainExportsLane,
    kind: TerrainLaneKind,
    groupLabel: string,
    label: string,
    product: ExportProduct,
    enabledTitle: string,
  ): HTMLElement {
    const noResult = NO_TERRAIN_RESULT;
    let status: { readonly ready: boolean; readonly reason: string; readonly note?: string };
    try {
      status = terrain.status?.(kind) ?? { ready: true, reason: '' };
    } catch {
      status = { ready: false, reason: noResult };
    }
    const note = status.note ?? '';
    const row = el('div', { className: 'olv-export-product-actions' });
    const hint = el('span', { className: 'olv-export-fullres-hint', text: status.ready ? note : status.reason });
    hint.setAttribute('role', 'status');
    const show = (outcome: TerrainLaneOutcome | void): void => {
      if (outcome && !outcome.ok) {
        const reason = outcome.reason || noResult;
        hint.textContent = reason;
        btn.title = reason;
      } else {
        hint.textContent = note;
      }
    };
    const btn = this._productButton(label, status.ready, () => {
      hint.textContent = note;
      const outcome = terrain.run(kind, btn);
      // The map sheet decides after its chunk loads; the refusal still lands here.
      if (outcome && 'then' in outcome) void outcome.then(show, () => show({ ok: false, reason: noResult }));
      else show(outcome);
    }, status.reason || noResult, enabledTitle);
    row.append(btn);
    const group = this._productGroup(groupLabel, row, undefined, product);
    group.append(hint);
    return group;
  }

  private _productGroup(label: string, actions: HTMLElement, hint?: string, product?: ExportProduct): HTMLElement {
    const group = el('div', { className: 'olv-export-product-group' });
    if (product) group.dataset.product = product;
    group.append(this._label(label), actions);
    if (hint) {
      group.append(el('span', { className: 'olv-export-fullres-hint', text: hint }));
    }
    return group;
  }

  /**
   * One product action. Carries the converter's pill treatment so the border,
   * hover and type match every other button in the panel; the extra class makes
   * it a full-width, left-aligned row so a stack of them stays scannable.
   */
  private _productButton(
    label: string,
    enabled: boolean,
    onClick: () => void,
    reason?: string,
    enabledTitle?: string,
  ): HTMLButtonElement {
    const btn = el('button', {
      className: 'olv-bc-pill olv-export-product-btn',
      type: 'button',
      text: label,
    }) as HTMLButtonElement;
    btn.disabled = !enabled;
    // A disabled product says WHY on hover: the group hint below the row carries
    // the same sentence, but a user who reaches for the button first would
    // otherwise get an inert control with no explanation.
    // An enabled product says what it writes, in the same place the disabled
    // one says why it cannot: the group hint below reads as a caption for the
    // row, so a reader reaching for one button had nothing under the pointer.
    if (!enabled && reason) btn.title = reason;
    else if (enabled && enabledTitle) btn.title = enabledTitle;
    else btn.title = `${label}: export this product for the current scan.`;
    btn.addEventListener('click', () => {
      // The shelf's mark is for one hand-off: using any product ends it.
      if (this._selected) { this._selected = null; this._markSelected(null, false); }
      onClick();
    });
    return btn;
  }

  private _label(text: string): HTMLElement {
    return el('div', { className: 'olv-bc-section-label', text });
  }

  private _renderFormatPills(): void {
    keepFocus(this._formatRow, () => this._drawFormatPills());
  }

  private _drawFormatPills(): void {
    this._formatRow.replaceChildren();
    (Object.keys(CONVERT_FORMATS) as ConvertFormat[]).forEach((fmt) => {
      const spec = CONVERT_FORMATS[fmt];
      const pill = el('button', {
        className: `olv-bc-pill${this._format === fmt ? ' is-active' : ''}`,
        text: spec.label,
        type: 'button',
      }) as HTMLButtonElement;
      pill.setAttribute('aria-pressed', String(this._format === fmt));
      if (fmt === 'las14' && this._las14Block != null) {
        pill.disabled = true;
        pill.classList.add('is-disabled');
        pill.title = this._las14Block;
        pill.setAttribute('aria-describedby', 'olv-export-las14-note');
      } else {
        pill.addEventListener('click', () => {
          // The check may have ruled LAS 1.4 out while the button was held down; the redraw that waits gives the reason.
          if (fmt === 'las14' && this._las14Block != null) return;
          this._dropNotesFor(fmt);
          this._format = fmt;
          this._formatAutoSwitched = false;
          this._renderFormatPills();
          this._renderCompressRow();
          this._renderClassRow();
          this._renderSummary();
        });
      }
      this._formatRow.append(pill);
    });
    if (this._las14Block != null) {
      const note = el('p', { className: 'olv-export-laz-note', text: `${this._las14Block} LAS 1.2 is selected.` });
      note.id = 'olv-export-las14-note';
      this._formatRow.append(note);
    }
  }

  private _renderCrsPills(): void {
    keepFocus(this._crsRow, () => this._drawCrsPills());
  }

  private _drawCrsPills(): void {
    this._crsRow.replaceChildren();
    const modes: { mode: CrsMode; label: string; tip: string }[] = [
      { mode: 'keep', label: 'Keep', tip: 'Write the file with its existing CRS unchanged.' },
      { mode: 'assign', label: 'Assign EPSG', tip: 'Label the file with an EPSG code without changing any coordinates.' },
      { mode: 'reproject', label: 'Reproject', tip: 'Transform horizontal X/Y coordinates into a different CRS before writing the file. Z and its vertical reference are unchanged.' },
    ];
    modes.forEach(({ mode, label, tip }) => {
      const pill = el('button', {
        className: `olv-bc-pill${this._crsMode === mode ? ' is-active' : ''}`,
        text: label,
        type: 'button',
        tip,
      });
      pill.setAttribute('aria-pressed', String(this._crsMode === mode));
      pill.addEventListener('click', () => {
        this._crsMode = mode;
        this._renderCrsPills();
        this._renderCrsExtra();
        this._syncLas14();
        this._renderSummary();
      });
      this._crsRow.append(pill);
    });
  }

  private _renderCrsExtra(): void {
    this._crsExtra.replaceChildren();
    if (this._crsMode === 'keep') return;
    if (this._crsMode === 'reproject') {
      // A scan with a known CRS states it; the field is there only to override it.
      const known = this._knownSourceCrs();
      this._crsExtraOf = { scan: this._typedCodeScan(), known };
      const line = known ? el('p', { className: 'olv-export-crs-source', text: this._sourceText(known) }) : null;
      if (line) this._crsExtra.append(line);
      this._crsExtra.append(this._field(known ? 'Override source EPSG (optional)' : 'Source EPSG (optional)', this._typedSource(), (v) => {
        this._sourceEpsg = v;
        this._sourceEpsgFor = this._typedCodeScan();
        if (line && known) line.textContent = this._sourceText(known);
        this._syncLas14();
        this._renderSummary();
      }));
    }
    this._crsExtra.append(this._field('Target EPSG', this._targetEpsg, (v) => { this._targetEpsg = v; this._syncLas14(); this._renderSummary(); }));
  }

  /** The text of the source field. It is about the scan it was typed for, so another scan starts with an empty field. */
  private _typedSource(): string {
    return this._sourceEpsgFor === this._typedCodeScan() ? this._sourceEpsg : '';
  }

  private _typedCodeScan(): unknown {
    return (this._cb.typedCodeScan ?? this._cb.getActiveScanId)?.() ?? null;
  }

  /** The system the source coordinates are read in, as the export passes it to the converter: in Reproject a typed code replaces the scan's own. */
  private _source(): SourceInEffect {
    const own = this._cb.getResolvedSourceCrs ? this._cb.getResolvedSourceCrs() : this._cb.getCloud()?.metadata?.crs;
    return sourceInEffect(own, this._crsMode === 'reproject' ? parseEpsg(this._typedSource()) : null, true, () => this._xyDegrees()?.fit() ?? true);
  }

  /** What the active scan says of degrees; absent for a stream whose extent is not known. */
  private _xyDegrees(): XyDegrees | undefined {
    return (this._cb.summaryInfo ? this._cb.summaryInfo() : cloudToSummary(this._cb.getCloud()))?.xyDegrees;
  }

  /** The source line, for a scan whose own CRS reads `known`. */
  private _sourceText(known: string): string {
    const { epsg, replaced } = this._source();
    return replaced === null ? `Source: ${known}.` : `Source: EPSG:${epsg} as typed, in place of ${known}.`;
  }

  /** The scan's own CRS and where it came from, or null when it has no EPSG code. */
  private _knownSourceCrs(): string | null {
    const r = this._source().own;
    if (!r || r.epsg == null) return null;
    const origin = 'confidence' in r ? crsOriginOf(r) : crsOriginOf(declaredCrsOrigin(r));
    return crsHorizontalPhrase(origin);
  }

  /**
   * Why Export cannot run yet for the CRS step, or null: the same checks the
   * export itself makes before writing.
   */
  private _crsBlock(): string | null {
    if (!this._crsKnown || this._crsMode === 'keep') return null;
    const problem = this._epsgProblem();
    if (problem) return problem;
    if (parseEpsg(this._targetEpsg) != null) return null;
    return this._crsMode === 'reproject'
      ? 'Choose a target EPSG to reproject into before exporting.'
      : 'Enter the EPSG code to assign before exporting.';
  }

  /** Why the EPSG codes of the CRS step cannot be used, or null. */
  private _epsgProblem(): string | null {
    if (this._crsMode === 'keep') return null;
    const target = epsgFieldProblem(this._targetEpsg, 'target');
    if (target || this._crsMode === 'assign') return target;
    const source = this._source();
    const to = parseEpsg(this._targetEpsg);
    return epsgFieldProblem(this._typedSource(), 'source') ??
      geocentricReprojectProblem(String(source.epsg ?? ''), this._targetEpsg) ??
      unresolvedReprojectProblem(source.epsg, to) ??
      reprojectUnitProblem(source, to, this._xyDegrees()?.named === true);
  }

  private _field(label: string, value: string, onInput: (v: string) => void): HTMLElement {
    const wrap = el('label', { className: 'olv-bc-field' });
    const input = el('input', { className: 'olv-bc-input', type: 'text' }) as HTMLInputElement;
    input.inputMode = 'numeric';
    input.placeholder = 'EPSG code';
    input.value = value;
    input.addEventListener('input', () => onInput(input.value.trim()));
    wrap.append(el('span', { className: 'olv-bc-field-label', text: label }), input);
    return wrap;
  }

  /** The outcome of an export or a check is about one scan: with another in view, the idle line stands. */
  private _dropOtherScanStatus(): void {
    if (!this._busy && this._statusOf !== this._typedCodeScan()) this._setStatus(STATUS_IDLE);
  }

  private _setStatus(text: string, level: 'info' | 'warn' | 'error' = 'info'): void {
    this._statusOf = this._typedCodeScan();
    this._status.textContent = text;
    this._status.className = `olv-export-status is-${level}`;
    // The warning list and the refusal belong to one outcome; a new status replaces them.
    this._showNotes(null);
    this._formatRefused = false;
  }

  /** Show why the write in the chosen format was refused. */
  private _refuseFormat(text: string, level: 'warn' | 'error' = 'error'): void {
    this._setStatus(text, level);
    this._formatRefused = true;
  }

  /**
   * Clear the last conversion's warnings or refusal when the format moves to
   * `next`: they describe the format it was for. A refusal for another reason
   * (memory, class edits, a changed scan, no connection) holds for any format
   * and stays.
   */
  private _dropNotesFor(next: ConvertFormat): void {
    if (next === this._format) return;
    if (this._notes.children.length > 0 || this._formatRefused) this._setStatus(STATUS_IDLE);
  }

  private _showNotes(notes: HTMLElement | null): void {
    this._notes.replaceChildren(...(notes ? [notes] : []));
  }

  /**
   * Read the clip box from the streamed file, with its progress in the status
   * line and a Cancel button beside it. Null when nothing is to be written:
   * the status then says why.
   */
  private async _readStreamCrop(
    hooks: NonNullable<ExportPanelCallbacks['streamCrop']>,
    clip: ClipBox | null,
  ): Promise<Exclude<StreamCropOutcome, { refusal: string }> | null> {
    const abort = new AbortController();
    this._cropAbort = abort;
    this._cropCancel.classList.remove('olv-hidden');
    this._setStatus(this._cb.streamCrop?.wholeFile?.() ? 'Reading the points from the file.' : 'Reading the clip box from the file.', 'info');
    try {
      const outcome = await hooks.read(clip, abort.signal, (text) => { if (!abort.signal.aborted) this._setStatus(text, 'info'); });
      if (abort.signal.aborted) {
        this._setStatus('Export cancelled. Nothing was written.', 'warn');
        return null;
      }
      if ('refusal' in outcome) {
        this._setStatus(outcome.refusal, 'error');
        return null;
      }
      return outcome;
    } catch (err) {
      if (abort.signal.aborted) {
        this._setStatus('Export cancelled. Nothing was written.', 'warn');
        return null;
      }
      throw err;
    } finally {
      this._cropAbort = null;
      this._cropCancel.classList.add('olv-hidden');
    }
  }

  /** Write the export, or with `checkOnly` list what it would lose and write nothing. */
  private async _export(checkOnly = false): Promise<void> {
    if (this._busy) return;
    const refusal = this._cb.pointExportRefusal?.() ?? null;
    if (refusal) {
      this._setStatus(`${refusal} Nothing was written.`, 'warn');
      return;
    }
    if (this._clipEmpty) {
      this._setStatus('The clip keeps no points. Move or resize the clip box, or turn the clip off, to export.', 'warn');
      return;
    }
    // Existence check via the lightweight summary so opening the panel / pressing
    // export doesn't materialize a streaming snapshot before we've committed to it.
    const exportable = this._cb.summaryInfo
      ? this._cb.summaryInfo() != null
      : this._cb.getCloud() != null;
    if (!exportable) {
      this._setStatus(
        this._cb.isStreamingPending?.()
          ? 'The scan is still streaming in: try export again once points appear.'
          : 'Open a scan first, then export.',
        'warn',
      );
      return;
    }
    const target = parseEpsg(this._targetEpsg);
    const epsgProblem = this._epsgProblem();
    if (epsgProblem) {
      this._setStatus(epsgProblem, 'warn');
      return;
    }
    if (this._crsMode !== 'keep' && target == null) {
      this._setStatus('Enter the target EPSG code first.', 'warn');
      return;
    }

    const wholeFileReread = this._cb.hasFullSource();
    const useFull = this._fullRes && wholeFileReread;
    // A streamed COPC scan at full resolution: every point inside the clip box, read from the file.
    const streamCrop = this._cropActive() ? this._cb.streamCrop! : null;
    // Refuse — never silently discard. A full-resolution export re-decodes the
    // original file and cannot carry in-session classification edits (they are
    // keyed by display-point index; the re-decode has no stable mapping back).
    // Block the write and steer the user to a lossless path instead of shipping
    // a file that quietly drops their edits.
    const classGate = evaluateFullResClassExport({
      fullRes: useFull || streamCrop !== null,
      includeClassification: this._includeClass,
      hasClassEdits: this._cb.hasClassEdits?.() ?? false,
    });
    if (!classGate.allowed) {
      this._setStatus(classGate.reason ?? 'Export refused.', 'error');
      return;
    }

    // Snapshot the export's inputs BEFORE the first await. The clip box decides
    // which points reach the file, and the user can drag or disable it while the
    // decode runs — reading it afterwards would filter the export by a box that
    // was never part of the request. `scanId` is the identity re-verified below.
    const clip = this._cb.getActiveClip?.() ?? null;
    const clipOffset = this._cb.getActiveClipOffset?.() ?? null;
    // A stream crop never builds the display sample: its cloud comes from the file.
    const displayOrigin = streamCrop ? null : this._cb.getCloud()?.sourceOrigin ?? null;
    const scanId = this._cb.getActiveScanId?.() ?? null;
    // The loaded cloud names the source File the digest is computed from. It is
    // taken with `scanId` so the digest belongs to the scan being exported.
    let digestKey: object = streamCrop ? {} : this._cb.getCloud() ?? {};
    // Snapshot the resolved source CRS with the other request inputs, so the
    // whole export — the converted data, its metadata, and the ASCII `.prj`
    // sidecar — describes ONE frame even if the user changes the CRS picker
    // mid-decode. `resolvedCrsGetter === undefined` means no resolver is wired
    // (legacy/pure caller → declared-metadata fallback); a wired getter returning
    // `null` is an explicit Local/no-CRS resolution and must NOT fall back to A.
    const resolvedCrsGetter = this._cb.getResolvedSourceCrs;
    const resolvedSourceCrs = resolvedCrsGetter ? resolvedCrsGetter() : undefined;
    // The remaining request options, frozen here for the same reason. Only the
    // Export BUTTON is disabled during the run: the format pills, CRS pills,
    // both checkboxes and the EPSG inputs stay live, and every one of these was
    // read after the multi-second full-resolution decode. Changing the format
    // mid-decode wrote a different container than the one asked for; flipping
    // `crsMode` from reproject to keep silently dropped the transformation; and
    // re-ticking "include classification" after the class gate had already
    // passed produced exactly the file that gate exists to refuse.
    const format = this._format;
    const crsMode = this._crsMode;
    const sourceEpsg = crsMode === 'reproject' ? parseEpsg(this._typedSource()) : null;
    const includeClass = this._includeClass;
    // A tick given for another request is cleared before it is read.
    const now = this._lossNow();
    this._syncApprovals(now.info, now.wrap);
    const losses = this._losses;
    const lossKey = now.request?.key ?? '';
    const lossPolicy = now.request ? losses?.policy(now.request, checkOnly) : undefined;
    const saveList = !checkOnly && losses?.save === true;
    const optInKey = this._optInKey();
    const legacyAllowances = this._legacy.allowances(optInKey);
    // The reduced copy tick too: one given for another format or scan, with no
    // render since the change, is cleared here rather than read.
    this._syncSpectral(optInKey);
    const allowSpectralLoss = this._allowSpectralLoss && this._spectralFor === optInKey;
    // After a re-read that gave nothing, a ticked box writes the reduced copy
    // without reading again; unticked, the source is read again.
    const skipReread = allowSpectralLoss && this._rereadFailedFor === optInKey;
    // Display orientation never reaches the converter: only this explicit
    // request rotates axes, and only for a scan with no CRS.
    const axisHandling = this._rotateYUp && !this._crsKnown ? 'y-up-to-z-up' : 'preserve';
    const compression = this._compression;

    this._busy = true;
    this._rail.setRunning(true);
    this._exportBtn.disabled = true;
    this._renderSummary();
    showBusyScan(this._exportBtn, useFull ? 'Re-decoding…' : streamCrop ? 'Reading…' : 'Exporting…');
    try {
      let crop: Exclude<StreamCropOutcome, { refusal: string }> | null = null;
      if (streamCrop) {
        const outcome = await this._readStreamCrop(streamCrop, clip);
        if (!outcome) return;
        crop = outcome;
        digestKey = crop.cloud;
      }
      // Full resolution re-decodes the original file; otherwise convert the
      // loaded (display-resolution) cloud.
      // The full re-decode reads the loaded layer's own file, so it keeps the layer's credit.
      const loadedCloud = crop ? null : this._cb.getCloud();
      const fullCloud = useFull ? await this._cb.getFullCloud() : null;
      const sourceCloud = crop ? crop.cloud : useFull ? (fullCloud && loadedCloud ? inheritSource(fullCloud, loadedCloud) : fullCloud) : loadedCloud;
      // LAS output of a whole local file takes the stored RGB and NIR from a re-read.
      const reread = !useFull && !skipReread && this._rereadsSource(sourceCloud, format);
      if (reread) showBusyScan(this._exportBtn, 'Reading the source file again…');
      const native = reread ? await this._cb.getFullCloud('stored-values') : null;
      if (!sourceCloud) {
        // Name the full-resolution read only when one was tried.
        this._setStatus(useFull ? 'Could not read the source at full resolution.' : 'Could not build the points to export from this scan. Nothing was written.', 'error');
        return;
      }
      // A re-decode that had to stride is a sample: never written as the full file.
      const shortfall = useFull ? fullDecodeRefusal(sourceCloud) : null;
      if (shortfall) {
        this._setStatus(shortfall, 'error');
        return;
      }
      // The decode is over — prove the export still describes what was asked for
      // before any bytes are written. Nothing disables the scan list or the
      // reclassify tools while a multi-second full-res decode runs off-thread, so
      // both facts the gate above depends on can have moved underneath it. The
      // class gate is re-taken rather than re-implemented: an edit made during the
      // decode flips exactly the input it already reads.
      if (!sameExportTarget(this._cb.getActiveScanId?.() ?? null, scanId)) {
        this._setStatus(EXPORT_SCAN_CHANGED_REFUSAL, 'error');
        return;
      }
      // Judges the request that was MADE (`includeClass`), against the edit
      // state as it stands NOW — that live term is the fact the guard watches.
      const classGateAfter = evaluateFullResClassExport({
        fullRes: useFull || crop !== null,
        includeClassification: includeClass,
        hasClassEdits: this._cb.hasClassEdits?.() ?? false,
      });
      if (!classGateAfter.allowed) {
        this._setStatus(FULL_RES_CLASS_EDITS_MID_EXPORT_REFUSAL, 'error');
        return;
      }
      const withNative = native ? withNativeChannels(sourceCloud, native) : null;
      if (reread) {
        // A read that gave nothing (the confirm was cancelled, or its records
        // do not match the loaded points) writes nothing. The box comes into
        // view listing every value a reduced copy loses, and only a tick given
        // after this read writes that copy: one given before allowed less.
        this._rereadFailedFor = withNative ? null : optInKey;
        if (!withNative) this._clearSpectralTick();
        this._renderSummary();
        if (!withNative) {
          this._refuseFormat(rereadGaveNothing(native != null), native ? 'error' : 'warn');
          return;
        }
      }
      // Without the full-resolution re-decode a reduced scan exports its display
      // sample; the file's provenance, its name and the status all say so.
      const displaySample = !useFull && !crop && this._cb.isReduced() ? displaySampleOf(sourceCloud) : null;
      showBusyScan(this._exportBtn, checkOnly ? 'Checking…' : 'Exporting…');
      // A full-resolution re-decode reads the same File as the captured cloud.
      const { convertCloud, resolveExportDigests } = await loadConvertEngine();
      const digests = await resolveExportDigests({ key: digestKey, streamed: false }, resolvedSourceCrs);
      // The converter load and the hashing both yield, so the scan can change
      // here too. Check again before anything is converted or written.
      if (!sameExportTarget(this._cb.getActiveScanId?.() ?? null, scanId)) {
        this._setStatus(EXPORT_SCAN_CHANGED_REFUSAL, 'error');
        return;
      }
      // One more await stands between the gate above and the write below, so
      // the same gate is taken again on the far side of it. An edit landing in
      // that window would otherwise reach the file unjudged.
      if (!evaluateFullResClassExport({
        fullRes: useFull || crop !== null,
        includeClassification: includeClass,
        hasClassEdits: this._cb.hasClassEdits?.() ?? false,
      }).allowed) {
        this._setStatus(FULL_RES_CLASS_EDITS_MID_EXPORT_REFUSAL, 'error');
        return;
      }
      // Respect an active clip: export only the points inside (or outside) the
      // box the user had set when they pressed Export (captured above).
      // The same scope step the quick-format buttons take.
      // A stream crop holds only the points inside the box already; its scope line counts the file's points.
      const { cloud, scopeNote } = crop
        ? { cloud: sourceCloud, scopeNote: crop.scopeNote }
        : prepareExportScope(withNative ?? sourceCloud, { clip, clipOffset, displayOrigin });
      const options: ConvertOptions = {
        digests,
        format,
        crsMode,
        targetEpsg: target,
        sourceEpsg,
        // The field is an override: a code typed over the scan's own takes its place.
        sourceEpsgReplaces: true,
        // Resolved source CRS (override applied) is authoritative — the file's
        // declared metadata.crs is provenance only, so a rejected/local override
        // never tags or reprojects the output (blocker #2D). undefined when the
        // host wires no resolver, which keeps the detected-metadata fallback.
        // The request-time snapshot (not a fresh call) keeps the whole export
        // on one frame.
        resolvedSourceCrs,
        omitClassification: !includeClass,
        ...legacyAllowances,
        allowSpectralLoss,
        axisHandling,
        scopeNote,
        // The counts the selection history states: the scan the clip was taken from, or a stream crop's file count.
        scopeBasis: crop ? crop.scopeBasis : withNative ?? sourceCloud,
        displaySample,
        // Read from the loaded cloud, so a truncated file is named as truncated;
        // a full-resolution re-decode holds every record the file yields.
        pointBasis: crop ? crop.pointBasis : pointBasisOfCloud(sourceCloud, useFull ? false : this._cb.isReduced()),
        // Source codes count as edited only while hand edits are still applied (the class edit history).
        classesEdited: crop ? classesChangedInApp(crop.cloud) : loadedCloud?.classificationProvenance === 'source' ? classesChangedInApp(loadedCloud) : (this._cb.hasClassEdits?.() ?? false),
        // Session hand edits live in the loaded codes only, so a re-read source never has them.
        classesHandEdited: !useFull && !crop && (this._cb.classesHandEdited?.() ?? false),
        createdAt: new Date(),
        ...(lossPolicy ? { lossPolicy } : {}),
      };
      const { file, report } = convertCloud(cloud, options);
      const sha256 = options.digests?.sourceSha256 ?? null;
      // A check, and an export withheld for its losses, leave the full list in view.
      if (losses && (report.checked || report.withheld)) {
        losses.keep(lossKey, report, cloud.pointCount, sha256);
        this._nameBoxes(optInKey, report);
      }
      const companion = (written: { filename: string; bytes: Uint8Array } | null): string => (saveList && losses ? losses.saveCompanion({
        report, options, compression, sha256, file: written, sourcePoints: cloud.pointCount,
        scope: scopeNote || (useFull ? 'Every point of the source file' : options.pointBasis ?? 'The loaded points'),
      }) : '');
      if (report.checked) {
        const line = this._lossNow().request?.key === lossKey ? losses!.checkedLine(report) : 'The request changed during the check. Check again. Nothing was written.';
        this._setStatus(line, report.losses?.length ? 'warn' : 'info');
      } else if (file) {
        // Compress the written LAS to `.laz` or `.las.gz` when requested (binary LAS only).
        const isLas = format === 'las' || format === 'las14';
        let out = file;
        if (isLas && compression === 'laz') {
          showBusyScan(this._exportBtn, 'Compressing to LAZ…');
          out = await (await loadLazWriter()).lazConvertedFile(file);
        } else if (isLas && compression === 'gzip') {
          out = await gzipConvertedFile(file, true);
        }
        if (!sameExportTarget(this._cb.getActiveScanId?.() ?? null, scanId)) {
          this._setStatus(EXPORT_SCAN_CHANGED_REFUSAL, 'error');
          return;
        }
        downloadBytes(out.filename, out.bytes, out.mime);
        if (!crop) this._cb.editableCopy?.noteExport?.(report.pointCount);
        // ASCII: also emit the `.prj` sidecar the converter built from the same
        // request-time snapshot, so the sidecar and the data never name different frames.
        if ((format === 'xyz' || format === 'asc') && file.prj) {
          downloadBytes(file.filename.replace(/\.[^.]+$/, '.prj'), new TextEncoder().encode(file.prj), 'text/plain');
        }
        const listNote = companion(out);
        const sampleNote = displaySample ? displaySampleStatus(displaySample, wholeFileReread) : '';
        const clipNote = scopeNote ? ` · ${scopeNote}` : '';
        const entries = notableEntries(report);
        const hasWarning = entries.some((l) => l.level === 'warn');
        this._setStatus(
          entries.length > 0
            ? exportedLine(report.pointCount, entries.length, warningSummary(entries), `${sampleNote}${clipNote}`, report.crsNote) + listNote
            : `Exported ${report.pointCount.toLocaleString('en-US')} points${sampleNote}${clipNote} · ${report.crsNote}${listNote}`,
          hasWarning || sampleNote ? 'warn' : 'info',
        );
        this._showNotes(conversionNotes(report));
        const list = losses?.written(report, cloud.pointCount);
        if (list) this._notes.append(list);
      } else {
        const err = report.log.find((l) => l.level === 'error');
        // The boxes a LAS 1.2 refusal names come into view, for the format and
        // scan it was given for; a change since then has cleared them.
        if (err && this._optInKey() === optInKey) {
          if (format === 'las') this._legacy.noteRefusal(optInKey, err.message);
          if (err.message.includes(`"${SPECTRAL_LOSS_OPT_IN}"`)) this._spectralNamed ??= 'Allows the values the last export was refused for. Unticked, the export is refused.';
          this._renderSummary();
        }
        this._refuseFormat((err ? err.message : 'Export failed.') + companion(null));
      }
    } catch (err) {
      // Offline, a converter that was never cached cannot load; say that plainly.
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false && classifyLoadError(err) === 'stale-chunk';
      this._setStatus(offline ? `Export failed. ${OFFLINE_CHUNK_MESSAGE}` : `Export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      this._busy = false;
      this._rail.setRunning(false);
      this._exportBtn.disabled = this._clipEmpty;
      this._exportBtn.textContent = 'Export';
      this._renderSummary();
    }
  }
}

const parseEpsg = parseEpsgField;

/** `value` as a promise when it is one, so a rejection can be caught. */
function asThenable(value: unknown): PromiseLike<unknown> | null {
  return value != null && typeof (value as PromiseLike<unknown>).then === 'function' ? value as PromiseLike<unknown> : null;
}

/** Why a Session row press ran nothing: the part that runs it could not load, or the action failed. */
function sessionActionFailure(label: string, err: unknown): string {
  if (classifyLoadError(err) === 'stale-chunk') return chunkFailureText(label);
  const why = err instanceof Error && err.message ? ` ${err.message}` : '';
  return `${label} did not complete.${why}`;
}

/**
 * The status after a re-read for the stored values gave nothing: the large
 * file confirm was cancelled, or (`mismatch`) the records it read do not match
 * the loaded points. Nothing was written; it says what the user can do next.
 */
function rereadGaveNothing(mismatch: boolean): string {
  const next = `Tick "${SPECTRAL_LOSS_OPT_IN}" to write a reduced copy, or export again to read the source file again.`;
  return mismatch
    ? `${NATIVE_CHANNELS_MISMATCH} The file was not written. ${next}`
    : `The source file was not read again for its stored values. The file was not written. ${next}`;
}

/** Why a file streamed from disk that was not read whole gives no export, and what to do. `readStreamFileCrop` refuses it in the same terms. */
function truncatedReadLines(t: Truncation): string[] {
  const [read, declared] = [t.read.toLocaleString('en-US'), t.declared.toLocaleString('en-US')];
  const none = 'Nothing can be exported at full resolution: ';
  return t.lowCount
    ? [`${none}the header declares ${read} point${t.read === 1 ? '' : 's'}, but the file holds ${t.atLeast ? 'at least ' : ''}${declared}.`, 'Correct the point count in the header and open the file again.']
    : [`${none}the file holds ${read} of the ${declared} points its header declares.`, 'Open a complete copy of the file, or open this one in full to export it with the shortfall recorded.'];
}

/** The summary lines of a streamed export at full resolution: what the read will take, what it needs first, or why there is none. */
function streamCropSummary(mode: 'keep-inside' | 'keep-outside' | null, format: string, wholeFile = false, cut: Truncation | null = null): string[] {
  if (wholeFile && cut) return [...truncatedReadLines(cut), truncatedBasisLine(cut, cut.read, false)];
  if (wholeFile) {
    const which = mode === 'keep-inside' ? 'Every point inside the clip box' : mode === 'keep-outside' ? 'Every point outside the clip box' : 'Every point of the file';
    return [`Format: ${format}`, `${which}, read again from the file in parts`, mode ? 'Point basis: full file, clipped' : 'Point basis: full file'];
  }
  if (mode === null) return ['Turn on a Keep inside clip box: full resolution of a streamed scan reads only the points inside it.'];
  if (mode === 'keep-outside') return ['Set the clip box to Keep inside: full resolution of a streamed scan reads only the points inside it.'];
  return [`Format: ${format}`, 'Every point inside the clip box, counted as it is read from the file', 'Point basis: full file, clipped'];
}

const isGeocentric = (crs: SourceCrs): boolean => ('kind' in crs ? crs.kind === 'geocentric' : crs.geocentric === true);

/** What is true of a CRS that is neither projected nor geographic; null for a scan with no CRS record. */
function otherCrsLead(crs: SourceCrs | null): string | null {
  if (crs && isGeocentric(crs)) {
    const named = crs.epsg != null || ownName(crs) !== null ? `, ${crs.name},` : '';
    return `The CRS of this scan${named} is geocentric: X, Y and Z are measured from the Earth's centre.`;
  }
  const system = uncodedSystem(crs);
  if (typeof system === 'object') return `The file records ${system.name.startsWith('unnamed') ? 'an' : 'the'} ${system.name}, with no tie to the Earth.`;
  switch (system) {
    case 'set-local': return 'This scan is set to local coordinates in the Inspector.';
    case 'set-unusable': return `The CRS set in the Inspector cannot be used: ${crs?.name}.`;
    case 'not-identified': return 'The file has a CRS record, and no horizontal CRS could be identified in it.';
    default: return null;
  }
}

/** The note shown in place of the CRS step for a scan whose CRS is neither projected nor geographic. `crs`: its record, which says more than `localFrameName`. */
export function crsLocalNoteText(rotateYUp: boolean, localFrameName: string | null = null, recordsNotRead = false, crs: SourceCrs | null = null): string {
  const lead = otherCrsLead(crs) ?? (localFrameName && !crs
    ? `The file records the local frame ${localFrameName}, with no tie to the Earth.`
    : recordsNotRead ? 'No CRS was found in the header records that could be read.' : 'No CRS recorded in the file.');
  return rotateYUp
    ? `${lead} The Y-up model is rotated to Z-up as requested below; the file and the report record the rotation.`
    : `${lead} The export applies no shift and no reprojection.`;
}

/** The app state {@link exportLayerHooks} reads. */
export interface ExportLayerState {
  readonly scans: { readonly activeId: string | null; setActive(id: string): void };
  readonly viewer: () => {
    getCloud(id: string): PointCloud | null | undefined;
    classificationEpoch(id: string): number;
    /** Edits that changed the codes since load; a frame change alone does not count. */
    classCodeChanges(id: string): number;
    clouds(): readonly string[];
  } | null | undefined;
  readonly sourceFiles: ReadonlyMap<string, File>;
  readonly reduced: ReadonlyMap<string, boolean>;
  /** The app's open path for a file. */
  readonly reopen: (file: File) => Promise<void>;
  /** Remove a layer from the scene. */
  readonly removeLayer: (id: string) => void;
  readonly notify: (message: string) => void;
  /** Revision of the findings kept for a layer; it changes when one is added, edited or deleted. */
  readonly findingsRevision?: (id: string) => number;
  /** The shown compare difference was computed on this layer. */
  readonly inCompare?: (id: string) => boolean;
  /**
   * Give the reloaded layer `to` the identity (and the work) of `from`, the
   * same source it replaces. False when the identity cannot be handed over;
   * the replacement is then refused rather than leaving the work ownerless.
   */
  readonly handOver?: (from: string, to: string) => boolean;
}

/** The panel's per-layer callbacks: `hasFullSource`, `activateLayer`, `layerSource`, `reloadLayer`, `notify` and `classesHandEdited`. */
export function exportLayerHooks(state: ExportLayerState): Pick<ExportPanelCallbacks, 'hasFullSource' | 'activateLayer' | 'layerSource' | 'reloadLayer' | 'notify' | 'classesHandEdited'> {
  return {
    hasFullSource: () => state.scans.activeId != null && state.sourceFiles.has(state.scans.activeId),
    classesHandEdited: () => {
      const id = state.scans.activeId;
      const viewer = state.viewer();
      const cloud = id != null ? viewer?.getCloud(id) : null;
      if (id == null || !viewer || !cloud) return false;
      return classesHandEdited(cloud);
    },
    activateLayer: (id) => state.scans.setActive(id),
    // The open path takes the raised budget for this file (takeReloadBudget).
    // The old layer is dropped only if, once the reopened layer is in, the old
    // one is still the same cloud, file and class state the reload started from.
    reloadLayer: async (id, budget) => {
      const file = state.sourceFiles.get(id);
      if (!file) return;
      const stampOf = (layer: string): ReloadStamp => {
        const viewer = state.viewer();
        const cloud = viewer?.getCloud(layer) ?? null;
        return {
          cloud,
          file: state.sourceFiles.get(layer) ?? null,
          epoch: viewer?.classificationEpoch(layer) ?? 0,
          provenance: cloud?.classificationProvenance ?? null,
          findings: state.findingsRevision?.(layer) ?? 0,
        };
      };
      const stamp = stampOf(id);
      const before = new Set(state.viewer()?.clouds() ?? []);
      armReloadBudget(file, budget);
      try {
        await state.reopen(file);
      } catch {
        // Reported below with the other incomplete outcomes.
      } finally {
        disarmReloadBudget();
      }
      // A cancelled, failed or refused open adds no layer. Only a single new
      // layer read from the same file can replace the old one.
      const added = (state.viewer()?.clouds() ?? []).filter((c) => !before.has(c));
      if (added.length !== 1 || state.sourceFiles.get(added[0]) !== file) {
        state.notify('The reload did not complete. The layer is unchanged.');
        return;
      }
      const changes = reloadStampChanges(stamp, stampOf(id));
      if (changes.length === 0) {
        // The replacement is the same source (the same File, at the same
        // origin), so it takes the original's identity before the original
        // goes: work owned by the original stays owned, and work taken on the
        // copy while it loaded moves over with it.
        const fresh = added[0];
        const so = (layer: string): readonly number[] | undefined => state.viewer()?.getCloud(layer)?.sourceOrigin;
        const a = so(id);
        const b = so(fresh);
        const sameOrigin = !!a && !!b && a.every((c, k) => c === b[k]);
        if (state.handOver && !(sameOrigin && state.handOver(id, fresh))) {
          state.removeLayer(fresh);
          state.scans.setActive(id);
          state.notify('The reload was refused: the reloaded copy could not be confirmed as the same source, so the original layer and its work are kept.');
          return;
        }
        state.removeLayer(id);
        return;
      }
      // Replacing now would discard what happened to the layer during the
      // reload. The original stays as it is. The new copy is closed when it
      // holds nothing of the user's, and kept alongside when it does.
      const fresh = added[0];
      const freshCloud = state.viewer()?.getCloud(fresh);
      const freshEdited = !!freshCloud
        && (classificationDiffersFromSource(freshCloud.classificationProvenance ?? 'none', state.viewer()?.classificationEpoch(fresh) ?? 0)
          || (state.findingsRevision?.(fresh) ?? 0) > 0);
      if (!state.viewer()?.getCloud(id)) {
        state.notify('The layer was closed while it reloaded, so the reloaded copy stays.');
        return;
      }
      const why = `The reload was refused: ${changes.join(' and ')} while it ran.`;
      if (freshEdited) {
        state.notify(`${why} The reloaded copy was kept beside it.`);
        return;
      }
      state.removeLayer(fresh);
      state.scans.setActive(id);
      state.notify(`${why} The original layer and its edits are kept, and the reloaded copy was closed.`);
    },
    notify: (message) => state.notify(message),
    layerSource: (id) => {
      const viewer = state.viewer();
      const cloud = viewer?.getCloud(id);
      if (!viewer || !cloud) return null;
      return {
        cloud,
        file: state.sourceFiles.get(id) ?? null,
        reduced: state.reduced.get(id) === true,
        hasClassEdits: classificationDiffersFromSource(cloud.classificationProvenance ?? 'none', viewer.classificationEpoch(id)),
        classCauses: {
          // Hand edits to the source classes still applied, from the class edit history.
          edited: cloud.classificationProvenance === 'source' && classesHandEditedInSession(cloud),
          derived: !['source', 'none'].includes(cloud.classificationProvenance ?? 'none'),
          // A frame change moves the epoch but leaves the file's codes as they were.
          ...(cloud.classificationProvenance === 'derived' && viewer.classCodeChanges(id) === 0 ? { readFromFile: true } : {}),
        },
        inCompare: state.inCompare?.(id) ?? false,
      };
    },
  };
}
