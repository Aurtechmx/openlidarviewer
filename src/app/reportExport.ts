/**
 * reportExport.ts — the report / geo-context export orchestration lifted out of
 * main.ts.
 *
 * Two functions live here: {@link generateReportPdf}, which assembles and renders
 * the multi-page PDF report from the live scan state (metadata, annotations,
 * measurements, unit system + provenance fingerprint), and {@link exportGeoContext},
 * which resolves the origin + CRS + name for the ACTIVE scan — static OR streaming
 * — so the Products-lane exporters (measurements / integrity report / KML) place
 * local points back into the source frame. Both read the same active-scan seam and
 * the same resolved CRS the rest of the shell uses.
 *
 * The genuinely pure decisions the extraction exposes are free functions so they
 * are Node-testable without a Viewer, the report engine or the DOM:
 * {@link effectiveCrsName} (the CRS-label honesty rule — only a projected /
 * geographic CRS names the frame, so a post-override label can't confidently place
 * an export in the CRS the user rejected), {@link reportPointCount} (the file-scale
 * honesty rule the PDF's Point Count follows — the declared total over the strided
 * display subset, the same rule as the Layers chip's `layerChipCount`) and
 * {@link isNonTerrainVerdict} (the capture-lens predicate that rules out an aerial
 * density guess for a compact object / interior, re-exported from
 * `diagnostics/captureProvenance`). Everything else is imperative orchestration,
 * driven through a structural {@link ReportExportDeps} of accessor functions
 * closing over the shell's services rather than the Viewer class — the same seam
 * `openScan` and `openStreaming` use. The heavy report engine (pdf-lib) is passed
 * in as a lazy loader so this module stays free of the boot graph, and the capture
 * fingerprint is read from the shared `diagnostics/captureProvenance` store so the
 * PDF cannot state a capture type the Inspector contradicts. `main.ts` keeps thin
 * `generateReportPdf` / `exportGeoContext` delegates that bind its running state
 * to these deps. Part of the v0.6 decomposition
 * (see `docs/architecture/architecture-map.md`).
 */

import { meshUpOf, type MeshUpSource } from '../model/meshUp';
import { singleLine } from '../export/safeText';
import { scanReportOrientation, scanReportPaper } from '../export/scanReportOrientation';
import { sheetStyle } from '../render/measure/mapSheetExportOptions';
import { chunkFailureText, classifyLoadError } from './staleChunkReload';
import { activeScanPositionSteps, float32SourceOf } from './measurementPositionSteps';
import { pointBasisLine } from '../export/exportSummary';
import { producerClassesEditedInViewer } from '../export/fullResClassGuard';
import { interpretationLevelText, sourceInterpretationOf, type SourceInterpretationRecord } from '../science/sourceInterpretation';
import { footprintMetres } from '../report/reportFootprint';
import type { Footprint } from '../report/reportFootprint';
import { horizontalGroundRefusal, spatialContextFrom } from '../geo/SpatialContext';
import { hasNoiseClassPoints } from '../geo/height';
import { layerUpFrameFromContext, upFrameRefusal } from '../geo/frame/layerUpFrame';
import { increment as recordUsage } from '../diagnostics/usageCounters';
import { captureProvenance, isNonTerrainVerdict } from '../diagnostics/captureProvenance';
import { triggerDownload } from '../io/download';
import { withoutBaseCode } from '../convert/baseCode';
import { cloudFitsDegrees, scanFitsDegrees, streamFitsDegrees } from '../io/possibleDegrees';
import { cloudFileOf } from '../io/sourceFiles';
import { archiveNameOf } from '../io/archiveSource';

import type { MetadataInputs, ReportProvenanceFingerprint } from '../report';
import type { TerrainSummaryFacts } from '../report/ReportMetadataSection';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import type { ScanQualityFacts } from '../report/ReportScanQuality';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { ClassSample, PointCloud } from '../model/PointCloud';
import type { Viewer } from '../render/Viewer';
import type { DropZone } from '../ui/DropZone';
import type { ScanService } from './ScanService';
import type { loadReportEngine } from '../lazyChunks';
import { streamingFormatToken, type StreamingSource } from '../render/streaming/StreamingSource';
import { classificationCoverage } from '../render/class/classificationCoverage';
import { cloudClassShareBasis, cloudHeldPoints, namesItsPoints, unclassifiedShare } from '../model/classShareBasis';
import { truncationCountUnknown, truncationNote, truncationOf, truncationText, type Truncation } from '../io/truncation';
import { annotationsOwnedByActive, measurementsOwnedByActive, type OwnershipView } from './measurementOwnership';
import { withholdUnresolvedUp } from './layerUpFrames';
import { measurementRowText } from './measureResultModel';
import { analysedBasisLine, type AnalysedBasis } from '../terrain/export/analysedBasis';

/** Re-exported so the shell wires report and KML ownership from one import. */
export { itemsOnClosedScans, ownershipOf, ownershipViewOf, handOverLayerWork, releaseOpenStreamMarks } from './measurementOwnership';

// ─────────────────────────────────────────────────────────────────────────────
// Pure decisions the extraction exposes — decidable without a Viewer, the report
// engine or the DOM, so `tests/reportExport.test.ts` pins each one directly.
// ─────────────────────────────────────────────────────────────────────────────

/** `{ sourceArchive }` when the scan was read from inside a ZIP or tar archive, to spread into the metadata. */
function archiveField(cloud: object): { sourceArchive?: string } {
  const archive = archiveNameOf(cloudFileOf(cloud));
  return archive ? { sourceArchive: archive } : {};
}

/**
 * The CRS label to STAMP on an export, or undefined for none. Only a projected or
 * geographic CRS names the frame the coordinates live in; a local-coordinate (or
 * absent) CRS yields undefined so nothing false is stamped.
 *
 * The label must come from the RESOLVED CRS — the same one every conversion, unit
 * factor and validation gate uses — not from the raw source metadata. After a user
 * override (the picker exists precisely because files declare wrong CRSs), the
 * source label names the CRS the user rejected: a KML whose coordinates were
 * converted under the override then carried metadata naming the old CRS would place
 * confidently in the wrong frame — worse than no label. The raw source name stays
 * available on the cloud for provenance.
 *
 * The geographic code of a projected record is left out when it is the base of
 * the projection; `fitDegrees` says whether the coordinates fit degrees.
 */
export function effectiveCrsName(crs: ResolvedCrs | null, fitDegrees?: () => boolean): string | undefined {
  return crs && (crs.kind === 'projected' || crs.kind === 'geographic')
    ? withoutBaseCode(crs, fitDegrees).name
    : undefined;
}

/** The report's CRS rows: name, linear unit, and the heights' unit when it differs from the grid's. */
export function crsMetadataRows(
  crs: ResolvedCrs | null,
  label: string | undefined,
): Pick<MetadataInputs, 'crsName' | 'crsUnit' | 'crsVerticalUnit'> {
  if (!label) return {};
  const v = spatialContextFrom(crs).verticalLinearUnit;
  const other = v !== undefined && v !== 'unknown' && v !== crs?.linearUnit;
  return { crsName: label, crsUnit: crs?.linearUnit, ...(other ? { crsVerticalUnit: v } : {}) };
}

/**
 * The FILE-scale point count the PDF's "Point Count" reports. The loader strides
 * huge clouds for display, so the in-memory `pointCount` is the rendered subset —
 * the client PDF must describe the FILE, so use the declared total (and the density
 * that follows from it) when striding reduced the in-memory count. Mirrors the
 * Layers chip's `layerChipCount` and the Scan Report panel; the two must agree.
 */
export function reportPointCount(
  declaredPointCount: number | undefined,
  renderedPointCount: number,
): number {
  return declaredPointCount !== undefined && declaredPointCount > renderedPointCount
    ? declaredPointCount
    : renderedPointCount;
}

/**
 * Re-exported from `diagnostics/captureProvenance`, which owns the shared capture
 * verdict and applies this predicate to it. Kept on this module's surface because
 * the capture lens is one of the pure decisions the report extraction exposes.
 */
export { isNonTerrainVerdict };

/**
 * The extent-carrying subset of {@link MetadataInputs}, mapped from a
 * {@link Footprint}. A confirmed footprint carries metre extents + a pts·m⁻²
 * density (byte-identical to the historical build). An unconfirmed footprint
 * carries the RAW source-unit spans, a NaN density (so the density row / QL
 * grading is omitted), and the `extentUnitStatus: 'unknown'` flag that makes the
 * dataset summary print a "units unconfirmed — extents in source units" warning
 * instead of a metre label.
 */
export function footprintToMetadataExtent(
  fp: Footprint,
): Pick<MetadataInputs, 'width' | 'depth' | 'height' | 'density' | 'extentUnitStatus' | 'extentUnitRefusal' | 'heightUnitGap'> {
  if (fp.unitStatus === 'confirmed') {
    // The height has its own unit: metres only when a valid vertical unit is
    // declared, otherwise the source span and the reason it is not metres.
    return fp.heightUnitGap === null
      ? { width: fp.widthMetres, depth: fp.depthMetres, height: fp.heightMetres, density: fp.densityPerM2 }
      : {
          width: fp.widthMetres,
          depth: fp.depthMetres,
          height: fp.heightSourceUnits,
          heightUnitGap: fp.heightUnitGap,
          density: fp.densityPerM2,
        };
  }
  return {
    width: fp.widthSourceUnits,
    depth: fp.depthSourceUnits,
    height: fp.heightSourceUnits,
    density: Number.NaN,
    extentUnitStatus: 'unknown',
    ...(fp.refusalReason ? { extentUnitRefusal: fp.refusalReason } : {}),
  };
}

/**
 * The scan's lowest and highest elevation in the source frame (local bounds
 * plus the source origin), in the unit the report prints Height in: metres when
 * the footprint converted Height to metres, raw source units otherwise. The
 * elevation axis is Z for Z-up formats and Y for Y-up meshes.
 */
export function sourceElevationRange(
  b: { readonly min: readonly number[]; readonly max: readonly number[] },
  origin: readonly number[] | undefined,
  zUp: boolean,
  fp: Footprint,
  verticalUnitToMetres: number | undefined,
): { min: number; max: number } | undefined {
  const axis = zUp ? 2 : 1;
  // Without the origin the source frame is unknown, so nothing is stated.
  const o = origin?.[axis];
  if (o === undefined) return undefined;
  const min = b.min[axis]! + o;
  const max = b.max[axis]! + o;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined;
  const toMetres = fp.unitStatus === 'confirmed' && fp.heightUnitGap === null ? (verticalUnitToMetres as number) : 1;
  return { min: min * toMetres, max: max * toMetres };
}

/**
 * The extent block of the PDF's scan metadata for one static cloud: footprint,
 * height and elevation range along the layer's own up axis.
 *
 * The axis comes from the per-layer rule (`geo/frame/layerUpFrame.ts`) with the
 * layer's RESOLVED CRS, not from the source format: a PLY or OBJ under a
 * horizontal CRS stores easting, northing and height in X, Y and Z, so its
 * footprint is X by Y and its height the Z span, where a local mesh keeps the
 * Y-up reading. A layer with no up axis (glTF under a CRS) states no depth,
 * height, density or elevation, and carries the reason instead.
 */
export function staticScanExtent(
  cloud: Pick<PointCloud, 'sourceFormat' | 'sourceOrigin'> & MeshUpSource,
  crs: ResolvedCrs | null,
  fileN: number | null,
  bounds: { readonly min: readonly number[]; readonly max: readonly number[] },
): {
  extent: ReturnType<typeof footprintToMetadataExtent>;
  elevationRange: { min: number; max: number } | undefined;
  upAxisRefusal: string | undefined;
} {
  const ctx = spatialContextFrom(crs);
  const upFrame = layerUpFrameFromContext(cloud.sourceFormat, ctx, meshUpOf(cloud));
  const upAxisRefusal = upFrameRefusal(upFrame) ?? undefined;
  const zUp = upFrame.ok && upFrame.axis === 'z';
  const b = bounds;
  const fp = footprintMetres({
    extentX: b.max[0] - b.min[0], extentY: b.max[1] - b.min[1], extentZ: b.max[2] - b.min[2],
    pointCount: fileN,
    linearUnitToMetres: ctx.linearUnitToMetres,
    verticalUnitToMetres: ctx.verticalUnitToMetres,
    linearUnitKnown: ctx.linearUnitKnown,
    horizontalRefusal: horizontalGroundRefusal(ctx) ?? undefined,
    zUp,
  });
  const extent = footprintToMetadataExtent(fp);
  if (upAxisRefusal) {
    return { extent: { ...extent, depth: Number.NaN, height: Number.NaN, density: Number.NaN }, elevationRange: undefined, upAxisRefusal };
  }
  return {
    extent,
    elevationRange: sourceElevationRange(b, cloud.sourceOrigin, zUp, fp, ctx.verticalUnitToMetres),
    upAxisRefusal: undefined,
  };
}

/**
 * Origin + resolved CRS + name for ONE static cloud: the frame its measurements
 * and points are placed back into. {@link exportGeoContext} calls it for the
 * active scan; the measurement export calls it for the scan a measurement was
 * taken on, so a non-active owner is described by its own CRS, not the active
 * scan's.
 */
export function geoContextForCloud(c: PointCloud, crs: ResolvedCrs | null): GeoExportContext {
  const declared = c.declaredPointCount;
  const coverageNote = truncationNote(c);
  const basis = coverageNote ? 'partial' : declared != null && declared > c.pointCount ? 'sampled' : declared != null ? 'full' : null;
  return {
    origin: c.sourceOrigin, crsName: effectiveCrsName(crs, () => cloudFitsDegrees(c)), name: c.name, crs, source: { key: c, streamed: false },
    interpretation: { ...sourceInterpretationOf(c.metadata?.interpretationLevel ?? null, basis), coverageNote },
  };
}

/**
 * Origin + CRS + name for the ACTIVE scan, static OR streaming — the frame the
 * Products-lane exporters place local points back into.
 */
export interface GeoExportContext {
  origin: readonly [number, number, number];
  crsName: string | undefined;
  name: string | null;
  /** Probe interpretation level and data basis of the active scan, for export provenance. */
  interpretation?: SourceInterpretationRecord;
  /** The resolved CRS the frame came from (`ReportExportDeps.crsCurrent`), for export provenance. */
  crs?: ResolvedCrs | null;
  /** The scan the export describes, for the source-file digest. */
  source?: { readonly key: object; readonly streamed: boolean };
}

/**
 * The running-app seam the report / geo-context exports write through. Accessors
 * are functions, not snapshots, so the lazily-bound Viewer and the resolved CRS
 * are read at call time — exactly as the inline versions read the shell's
 * `viewer` / `crsService`. The capture fingerprint comes from the shared
 * `diagnostics/captureProvenance` store instead of a dep. The report engine
 * (which pulls pdf-lib) is passed as a lazy loader so this module stays free of the
 * boot graph and the pure decisions above can be tested without it.
 */
export interface ReportExportDeps {
  /** Resolves once the lazily-loaded Viewer chunk is in place — awaited before any `getViewer()`. */
  readonly viewerReady: Promise<unknown>;
  /** The live Viewer (a late-bound `let` in the shell). */
  getViewer: () => Viewer;
  /** Active-scan selection + lookup. */
  scans: Pick<ScanService, 'activeId' | 'activeCloud'>;
  /** The resolved CRS for the active scan (the shell's `crsService.current()`), or null. */
  crsCurrent: () => ResolvedCrs | null;
  /** The current class-scope stamp — disclosed on the PDF when a filter narrows the view. */
  classScopeStamp: () => string;
  /** A file name without its extension (the shell's `baseName`). */
  baseName: (name: string) => string;
  /** Lazily import the report engine (pdf-lib + the pure builders). */
  loadReportEngine: typeof loadReportEngine;
  /** The drop-zone status surface — carries a partial-render warning. */
  dropZone: Pick<DropZone, 'setError'>;
  /** `?debug=1` — console diagnostics for the wrapped, defensive blocks. */
  readonly debug: boolean;
  /**
   * The open layers and the active scan, so the report holds only the
   * measurements the active scan owns. Omitted: no layer is known, so only a
   * measurement that records no scan is the active scan's.
   */
  readonly measurementOwnership?: () => OwnershipView;
  /**
   * Loads the measurement export and gives its reader of the files that can
   * hold the placed measurements. The report names them for work picked across
   * scans, which it leaves out, and names none when this is omitted or fails.
   */
  readonly loadMeasurementFormats?: () => Promise<() => readonly string[]>;
  /**
   * The current terrain analysis result, or null when none is on screen or it
   * is stale. Its figures fill the Technical Report's Terrain analysis section.
   */
  readonly terrainResult?: () => AnalyseContoursResult | null;
  /** The analysed basis of that result, so the report states the map sheet's basis. */
  readonly terrainAnalysedBasis?: () => AnalysedBasis | null;
}

/**
 * The Terrain analysis section's facts from a result: the hold-out RMSEz (null
 * when the vertical scale did not resolve), the relief of the ground cells in
 * metres, the measured share of covered cells, and the points read.
 */
export function terrainSummaryFacts(
  r: AnalyseContoursResult,
  cloud: { readonly pointCount: number; readonly declaredPointCount?: number } | null,
  basis?: AnalysedBasis | null,
): TerrainSummaryFacts {
  const t = r.cellStatusTally;
  const covered = t.measured + t.interpolated + t.lowConfidence + t.edgeRisk;
  // The range is over the DTM cells, in the source vertical unit.
  const toM = r.verticalScaleResolved ? r.dtm.verticalUnitToMetres ?? null : null;
  return {
    rmseZM: r.accuracyStandards.rmseZM,
    reliefM: toM != null && r.elevationRangeM > 0 ? r.elevationRangeM * toM : null,
    measuredOfCovered: covered > 0 ? t.measured / covered : null,
    analysedPointCount: r.dtm.analyzedPointCount,
    ...(basis ? { analysedBasisLine: analysedBasisLine(basis) } : {}),
    ...(cloud ? { loadedPointCount: cloud.pointCount } : {}),
    ...(cloud?.declaredPointCount !== undefined ? { declaredPointCount: cloud.declaredPointCount } : {}),
  };
}

/**
 * Origin + CRS + name for the ACTIVE scan, static OR streaming. The Products-
 * lane exporters (measurements / integrity report / KML) place local points
 * back into the source frame by adding the cloud origin — but streaming clouds
 * aren't tracked by `scans.activeId`, so reading only the static cloud left them
 * exporting at RENDER-frame coordinates (off by the whole `renderOrigin`) with
 * no CRS. This resolves the origin from the streaming source's `renderOrigin`
 * when no static cloud is active.
 */
export function exportGeoContext(deps: ReportExportDeps): GeoExportContext {
  const viewer = deps.getViewer();
  // The label comes from the RESOLVED CRS, the same rule every export path uses.
  // The label comes ONLY from the RESOLVED CRS. It must NOT fall back to the
  // file's declared metadata name: when the user resolved the scan to Local /
  // no-CRS, `effectiveCrsName` is undefined, and the report then states local /
  // unknown honestly rather than resurrecting the rejected source CRS (1B). A
  // streaming scan reaches the resolved authority now that EPT publishes its CRS
  // to CrsService on commit (blocker 2). Source A, when wanted, belongs only in a
  // field explicitly labelled source-declared, never in the active CRS label.
  const crs = deps.crsCurrent();
  if (deps.scans.activeId) {
    const c = viewer.getCloud(deps.scans.activeId);
    // SOURCE frame (float64-transform.md step 2): sessions save + import here.
    if (c) return geoContextForCloud(c, crs);
  }
  const sc = viewer.streamingCloud;
  if (sc) {
    return { origin: sc.renderOrigin, crsName: effectiveCrsName(crs, () => streamFitsDegrees(sc)), name: sc.name, crs, source: { key: sc, streamed: true }, interpretation: { ...sourceInterpretationOf(undefined, 'resident-only'), ...(sc.truncation ? { coverageNote: truncationText(sc.truncation) } : {}) } };
  }
  return { origin: [0, 0, 0], crsName: undefined, name: null };
}

/** What the report says of a file that was not read whole. A header that declares too few points does not declare the points the file holds, and a file cut inside a block header declares no total. `stated` is the count beside it when that is a preview sample's, not the points read. */
function truncationRows(t: Truncation | null | undefined, stated?: number | null): Pick<MetadataInputs, 'coverageNote' | 'declaredPointCount'> {
  return t ? { coverageNote: truncationText(t), ...(t.lowCount || truncationCountUnknown(t) || (stated != null && stated !== t.read) ? {} : { declaredPointCount: t.declared }) } : {};
}

/**
 * Assemble + render a PDF report from the live state.
 * Lazy-loads the report engine (which pulls pdf-lib) on first call.
 * Returns a Promise so the caller can surface errors via toast/alert.
 *
 * Pulls the active streaming OR static cloud's metadata, the current
 * annotations + measurements + unit system, and assembles a
 * `ReportInputs`. Visuals + technical notes are queued for a UI-coupled
 * follow-up (the user will pre-render image exports + type notes via a
 * follow-on Studio-panel dialog). The engineering-
 * inspection template renders cleanly without visuals.
 */
/**
 * The classification facts the dataset-summary row states beyond presence:
 * the share of ASPRS 0/1 codes (same rule as the on-screen scan report and the
 * Classify gate) and whether the viewer derived the classification. The share
 * is counted on the held points. The flag says when they are a display sample
 * of the file, and the basis names all the points read of a truncated file
 * held whole.
 */
export function classificationShare(cloud: {
  readonly classification?: ArrayLike<number> | null;
  readonly classSample?: ClassSample;
  readonly pointCount: number;
  readonly declaredPointCount?: number;
  readonly metadata?: { readonly truncation?: Truncation } | null;
  readonly classificationIsDerived?: boolean;
  readonly classificationProvenance?: string;
  readonly classMark?: { readonly originUnknown?: boolean };
  readonly derivedMethod?: string;
}): Pick<MetadataInputs, 'unclassifiedFraction' | 'unclassifiedOfDisplaySample' | 'unclassifiedBasis' | 'classificationDerived' | 'classificationCleared' | 'classificationOriginUnknown' | 'classificationMethod'> {
  if (!cloud.classification || !(cloud.pointCount > 0)) return {};
  const { unclassified } = classificationCoverage(cloud.classification, cloud.pointCount);
  // On a reduced load the share is stated from the decoded records' classes
  // while they are unedited (classShareBasis.ts), and names that basis. The
  // loaded display sample is named by the flag below instead.
  const basis = cloudClassShareBasis(cloud);
  return {
    unclassifiedFraction: basis?.fromSample ? unclassifiedShare(basis) : unclassified / cloud.pointCount,
    ...(namesItsPoints(basis) ? { unclassifiedBasis: basis.phrase } : {}),
    unclassifiedOfDisplaySample: cloudHeldPoints(cloud) === 'sample',
    ...(cloud.classificationIsDerived ? { classificationDerived: true, classificationMethod: cloud.derivedMethod === undefined ? undefined : singleLine(cloud.derivedMethod) } : {}),
    ...(cloud.classificationProvenance === 'cleared' ? { classificationCleared: true } : {}),
    ...(cloud.classificationProvenance === 'source' && cloud.classMark?.originUnknown ? { classificationOriginUnknown: true } : {}),
  };
}

/**
 * Assemble, render and download the report. Resolves with the names of the
 * sections the engine dropped (empty when the PDF is whole); the caller tells
 * the user, once the progress toast is out of the way.
 */
export async function generateReportPdf(
  templateId: string | null,
  deps: ReportExportDeps,
  /** Where the PDF goes, with the scan it describes; a download by default. */
  deliver: (blob: Blob, fileName: string, scan: object) => void = triggerDownload,
  /** Called in the same task that copies the measurements and annotations. */
  onCapture?: () => void,
): Promise<readonly string[]> {
  // the report flow needs the Viewer state; ensure it's loaded.
  await deps.viewerReady;
  onCapture?.();
  const viewer = deps.getViewer();
  // ONE request, captured from here to the engine load below with no await in
  // between: the source, its frame and metadata, the capture fingerprint, the
  // owned measurements and annotations (deep-copied) and the units. Loading the
  // engine, hashing the source and rendering all yield, and another scan can
  // open or become active meanwhile; nothing after the first await reads the
  // live app, so the PDF describes the scan that was active at the click, or
  // the stream when no scan is loaded in full. The one exception is the list of
  // files that can hold work picked across scans. A stream beside the active
  // scan is left out.
  const staticCloud = deps.scans.activeCloud() ?? undefined;
  const streamingCloud = staticCloud ? null : viewer.streamingCloud;
  if (!streamingCloud && !staticCloud) {
    throw new Error('Load a scan first.');
  }

  // Build the MetadataInputs the composer + dataset-summary section need.
  //
  // CRS authority: the report's spatial context, unit gate and stamped CRS row
  // all read the RESOLVED active CRS (the same `crsService.current()` the
  // measurement exports and the site KML use), never the file's declared
  // metadata. A user CRS/unit override is thereby honoured in the PDF, and a
  // scan resolved to Local / no-CRS states local/unknown honestly rather than
  // resurrecting the rejected source CRS. `effectiveCrsName` keeps the stamped
  // label to a frame that actually names coordinates (projected/geographic).
  const activeCrs = deps.crsCurrent();
  const activeCrsLabel = effectiveCrsName(activeCrs, () => scanFitsDegrees(streamingCloud ? null : staticCloud, streamingCloud));
  const crsRows = crsMetadataRows(activeCrs, activeCrsLabel);
  // The producer's classes, edited by hand in the viewer, are not stated as the producer's.
  const classesEditedInViewer = producerClassesEditedInViewer(staticCloud);
  let metadata: MetadataInputs;
  let exportFileStem: string;
  if (streamingCloud) {
    // `dataBounds` (tight data AABB), NOT `localBounds` (the octree cube): the
    // cube inflates height ~7× and, for a partial footprint, deflates density.
    const b = streamingCloud.dataBounds();
    // ONE spatial context for this report, built here at the export boundary
    // from the RESOLVED active CRS: the footprint's unit gate, both scale
    // factors, and the CRS row printed in the Methods appendix all read it, so
    // the file cannot state one unit and measure in another — and an override is
    // honoured rather than the streaming source declaration.
    //
    // Footprint + density in metres / pts·m⁻², not raw CRS units (see
    // reportFootprint): a foot-CRS scan would otherwise overstate the headline
    // area ~10.76× and be graded against the wrong USGS Quality Level. FAIL
    // CLOSED on an unconfirmed unit: an unknown-unit CRS carries the inert
    // placeholder factor, so the context's `linearUnitKnown` gates whether the
    // report may claim metres at all — otherwise the extents are emitted in
    // source units with no density and a "units unconfirmed" warning row.
    const ctx = spatialContextFrom(activeCrs);
    const fp = footprintMetres({
      extentX: b[3] - b[0], extentY: b[4] - b[1], extentZ: b[5] - b[2],
      pointCount: streamingCloud.sourcePointCount,
      linearUnitToMetres: ctx.linearUnitToMetres,
      verticalUnitToMetres: ctx.verticalUnitToMetres,
      linearUnitKnown: ctx.linearUnitKnown,
      horizontalRefusal: horizontalGroundRefusal(ctx) ?? undefined,
      // COPC and EPT are Z-up by spec.
      zUp: true,
    });
    const ext = footprintToMetadataExtent(fp);
    const elevationRange = sourceElevationRange({ min: [b[0], b[1], b[2]], max: [b[3], b[4], b[5]] }, streamingCloud.renderOrigin, true, fp, ctx.verticalUnitToMetres);
    const modes = streamingCloud.availableColorModes();
    // Streaming-preview accounting — how much of the cloud is resident at
    // export time. Surfaced as a "Loaded" row so the PDF discloses that a
    // mid-stream report describes the full cloud but inspected only the
    // resident subset. counts().known is the total known node count.
    const nodeCounts = streamingCloud.counts();
    metadata = {
      fileName: streamingCloud.name,
      ...archiveField(streamingCloud),
      format: streamingFormatToken(streamingCloud.kind),
      sourcePointCount: streamingCloud.sourcePointCount,
      ...ext,
      hasRgb: modes.includes('rgb'),
      hasIntensity: modes.includes('intensity'),
      hasClassification: modes.includes('classification'),
      streamingResident: {
        points: streamingCloud.residentPointCount,
        nodes: nodeCounts.resident,
        totalNodes: nodeCounts.known,
      },
      ...truncationRows(streamingCloud.truncation, streamingCloud.sourcePointCount),
      ...(elevationRange ? { elevationRange } : {}),
      ...crsRows,
      // Class-filter honesty — when a filter narrows the live view, disclose
      // it so the PDF's full-cloud figures aren't read as filter-scoped.
      ...(deps.classScopeStamp() ? { classScopeNote: deps.classScopeStamp() } : {}),
    };
    exportFileStem = deps.baseName(streamingCloud.name);
  } else if (staticCloud) {
    const b = staticCloud.bounds();
    // File-scale honesty: the loader strides huge clouds for display, so
    // `pointCount` is the rendered subset. The client PDF must describe the
    // FILE — use the declared total (and the density that follows from it) when
    // striding reduced the in-memory count, matching the Scan Report panel.
    // A TRUNCATED file is different: the body held fewer records than the
    // header declares, so the bounds describe only the points read. Pairing the
    // declared total with those bounds would inflate the density, so the read
    // count drives density + footprint and the report states it as partial.
    const trunc = truncationOf(staticCloud);
    const fileN = trunc ? trunc.read : reportPointCount(staticCloud.declaredPointCount, staticCloud.pointCount);
    // Same one-context rule as the streaming path above — RESOLVED active CRS,
    // not the file's declared metadata, so an override drives the report's units.
    // Footprint + density in metres / pts·m⁻² (see reportFootprint): a foot-CRS
    // scan would otherwise overstate area ~10.76× and be graded against the
    // wrong USGS Quality Level. FAIL CLOSED on an unconfirmed unit — see the
    // streaming path above.
    const { extent: ext, elevationRange, upAxisRefusal } = staticScanExtent(staticCloud, activeCrs, fileN, b);
    metadata = {
      fileName: staticCloud.name,
      ...archiveField(staticCloud),
      format: staticCloud.metadata?.interpretationLevel
        ? `${staticCloud.sourceFormat.toUpperCase()} (${interpretationLevelText(staticCloud.metadata.interpretationLevel)}, read from content)`
        : staticCloud.sourceFormat.toUpperCase(),
      sourcePointCount: fileN,
      ...ext,
      hasRgb: !!staticCloud.colors,
      hasIntensity: !!staticCloud.intensity,
      hasClassification: !!staticCloud.classification,
      ...classificationShare(staticCloud),
      ...(classesEditedInViewer ? { classificationHandEdited: true } : {}),
      ...(staticCloud.classification && hasNoiseClassPoints(staticCloud.classification, staticCloud.pointCount) ? { heightIncludesNoise: true } : {}),
      ...(elevationRange ? { elevationRange } : {}),
      ...(upAxisRefusal ? { upAxisRefusal } : {}),
      ...crsRows,
      // Class-filter honesty — when a filter narrows the live view, disclose
      // it so the PDF's full-cloud figures aren't read as filter-scoped.
      ...(deps.classScopeStamp() ? { classScopeNote: deps.classScopeStamp() } : {}),
      ...truncationRows(trunc),
      // The report states the file's total, but analysed figures read what is held.
      ...(!trunc ? { pointBasis: fileN > staticCloud.pointCount ? pointBasisLine(false, staticCloud.pointCount, fileN) : pointBasisLine(true, fileN, null) } : {}),
      // The elevation range is read off the held points, a sample of the file.
      ...(!trunc && elevationRange && fileN > staticCloud.pointCount ? { elevationBasis: 'display sample' } : {}),
    };
    exportFileStem = deps.baseName(staticCloud.name);
  } else {
    throw new Error('Load a scan first.');
  }
  // The digest is hashed from the source captured above, the one the rest of
  // the report describes.
  const digestSource = { key: (streamingCloud ?? staticCloud)!, streamed: !!streamingCloud };

  // The capture-type fingerprint the Inspector's Provenance card is showing,
  // read from the shared store rather than re-classified here. Re-classifying
  // let the PDF and the panel state opposite capture types for the same scan:
  // only this site passed the shape router's verdict, so a compact object read
  // "Ground-based scan" here and "Drone-mounted LiDAR" in the panel. The store
  // also carries the user's capture-type override, so a corrected type reaches
  // the deliverable instead of stopping at the panel.
  //
  // Wrapped because a throw must not sink the whole PDF. The section renders
  // "No provenance fingerprint available" when the fingerprint is undefined.
  // A stream open beside loaded scans has its own entry in the store, so the
  // active scan's is asked for by id.
  let provenanceFp: ReportProvenanceFingerprint | undefined;
  try {
    const f = captureProvenance.fingerprint(staticCloud ? deps.scans.activeId : null);
    if (f) {
      provenanceFp = {
        label: f.label,
        confidence: f.confidence,
        signals: f.signals,
        bounds: f.bounds.map((b) => ({ label: b.label, value: b.value, source: b.source })),
        disclaimer: f.disclaimer,
      };
    }
  } catch (err) {
    if (deps.debug) console.warn('[report] captureProvenance.fingerprint threw', err);
  }
  // The Scan QA facts, built from what the loaded cloud proves: the
  // georeferencing verdict from the RESOLVED active CRS (so a user override is
  // honoured, exactly as the stamped CRS row is), how the classification arose,
  // and which attributes the cloud carries. The same source the rest of the
  // report describes: a streamed scan's facts come from what its source
  // declares (see streamedScanQualityFacts).
  let scanQualityFacts: ScanQualityFacts | undefined;
  if (streamingCloud) {
    scanQualityFacts = streamedScanQualityFacts(streamingCloud, activeCrsLabel ?? null, activeCrs?.verticalDatum ?? null);
  } else if (staticCloud) {
    const hasClassification = staticCloud.classification !== undefined;
    scanQualityFacts = {
      crsKnown: activeCrsLabel !== undefined,
      datumKnown: activeCrs?.verticalDatum != null,
      crsName: activeCrsLabel ?? null,
      datumName: activeCrs?.verticalDatum ?? null,
      hasClassification,
      classificationDerived: hasClassification && staticCloud.classificationIsDerived,
      classificationCleared: staticCloud.classificationProvenance === 'cleared',
      classificationOriginUnknown: staticCloud.classificationProvenance === 'source' && staticCloud.classMark.originUnknown === true,
      classificationHandEdited: classesEditedInViewer,
      attributes: [
        { name: 'RGB colour', present: staticCloud.colors !== undefined },
        { name: 'Intensity', present: staticCloud.intensity !== undefined },
        { name: 'Classification', present: hasClassification },
        { name: 'GPS time', present: staticCloud.gpsTime !== undefined },
      ],
    };
  }
  // The report describes the ACTIVE scan and converts with its units, frame and
  // permissions, so it holds only the measurements that scan owns. Another
  // scan's measurement (or one whose scan is closed or unrecorded) is withheld,
  // and the Measurements section states why, rather than being printed through
  // this scan's conversion factor.
  // A measurement on a layer with no resolved up axis (a glTF under a CRS) has
  // no vertical to print any figure along; it is withheld with the reason.
  const ownership = deps.measurementOwnership ? deps.measurementOwnership() : { layers: [], activeViewerId: deps.scans.activeId ?? null };
  const notes = annotationsOwnedByActive(viewer.annotate.getAnnotations(), ownership);
  const placed = viewer.measure.getMeasurements().map((m) => ({ ...m }));
  const upRefusals = new Map(placed.map((m) => [m.id, viewer.measure.unitFrameOf?.(m).upRefusal]));
  const ownedBy = (fileFormats?: () => readonly string[]) =>
    withholdUnresolvedUp(measurementsOwnedByActive(placed, ownership, fileFormats), (m) => upRefusals.get(m.id));
  const owned = ownedBy();
  // The Technical Report's terrain section, from the analysis on screen (static scans only).
  const terrain = staticCloud ? deps.terrainResult?.() ?? null : null;
  const captured = {
    scanQualityFacts,
    ...(terrain && staticCloud ? { terrainSummaryFacts: terrainSummaryFacts(terrain, staticCloud, deps.terrainAnalysedBasis?.()) } : {}),
    subtitle: metadata.fileName,
    visuals: [],          // user-pre-rendered Studio exports
    // Labelled with the system the report states for the scan. A note stores
    // the system name its scan had when the note was placed.
    annotations: notes.own.map((a) => ({ ...structuredClone(a), crs: activeCrsLabel })),
    annotationsWithheld: notes.withheld,
    measurements: owned.own.map((m) => structuredClone(m)),
    measurementsWithheld: owned.withheld,
    // Each row as the Measurements panel prints it, so the PDF and the panel
    // agree to the character (decimals, units, bearings, refusals and a
    // volume's base level).
    measurementValues: new Map((viewer.measure.getSummaries?.() ?? []).map((s) => [s.id, measurementRowText(s)])),
    unitSystem: viewer.measure.unitSystem,
    // Render-units → metres, the SAME factor the live measure readouts apply
    // (B2, v0.4.5) — so the report PDF's measurement values agree with the
    // panel to the digit on foot-based CRSs.
    unitToMetres: viewer.measure.unitToMetres,
    // Scene up-axis and vertical factor, so the PDF matches the live tool on a
    // Y-up scan and a compound CRS (M6) — the same inputs the panel derives its
    // readouts from, now that the report shares measurementMetrics.
    // The owning layer's own up (every measurement here is the active scan's),
    // so a Z-up survey's heights survive a Y-up scan being open beside it.
    worldUp: viewer.measure.upFor?.(owned.own[0]) ?? viewer.measure.worldUp,
    verticalToMetres: viewer.measure.verticalUnitToMetres,
    // The SAME rule the CSV / GeoJSON exports use for `unitsVerified`. The
    // factor above is an inert 1 when this is false, so without it the PDF
    // printed source-unit numbers as metres. A geographic frame is never
    // verified: no scalar turns degrees into metres.
    unitsVerified: viewer.measure.crsKnown && !viewer.measure.geographicCrs,
    // The flag the live Measure tool refuses on, so the PDF withholds the same
    // grades, angles and lengths the panel marks as not distances.
    geographicCrs: viewer.measure.geographicCrs,
    // No local vertical (geocentric, depth-down): heights are withheld too.
    verticalRefused: viewer.measure.verticalRefused === true,
    // A declared vertical unit that cannot be read: no height prints as metres.
    verticalScaleInvalid: viewer.measure.verticalUnitInvalid === true,
    // A figure below the step the active scan holds positions at is withheld.
    positionSteps: activeScanPositionSteps(deps.scans.activeId ? viewer.layerProjectOffset?.(deps.scans.activeId) ?? null : null, float32SourceOf(staticCloud, streamingCloud)),
    provenance: provenanceFp,
    // The file's own declared source metadata (E57 today) — verbatim,
    // rendered by the report's "Declared source metadata" section under the
    // "declared by the file, not verified" disclosure. Undefined (streaming
    // sources, metadata-less files) omits the section entirely.
    sourceMetadata: staticCloud?.metadata?.sourceMetadata,
  };

  const layout = { style: sheetStyle(), orientation: scanReportOrientation(), paper: scanReportPaper() };

  // The measurement export knows which files can hold work picked across scans,
  // and is loaded for such work alone. None is named once a scan of the capture
  // is closed.
  const across = placed.some((m) => (m.pickLayers?.length ?? 0) > 1);
  const [report, fileFormats] = await Promise.all([deps.loadReportEngine(), across ? deps.loadMeasurementFormats?.().catch(() => undefined) : undefined]);
  const measurementsWithheld = fileFormats && ownership.layers.every((l) => l.stream || viewer.getCloud(l.viewerId))
    ? ownedBy(fileFormats).withheld : owned.withheld;
  metadata = { ...metadata, digests: await report.resolveExportDigests(digestSource, activeCrs) };
  // Derive the cover title from the actual template so each template
  // produces a distinct, recognisable PDF. The user-reported bug — "all
  // reports show the same export" — was driven by a hardcoded
  // `title: 'Scan Report'` that made the cover identical across every
  // template choice. Pulling `label` off `getReportTemplate(templateId)`
  // gives "Survey Summary" or "Technical Report" as appropriate. The
  // dataset name moves into the subtitle so both axes (template type,
  // source scan) are surfaced on the cover.
  //
  // v0.5.5 P12 — legacy ids (engineering-inspection, qa-validation,
  // terrain-review, technical-documentation, scan-acceptance) normalise
  // to the nearest current template, so an id carried in old UI state or
  // an external caller keeps working; the export filename follows the
  // NORMALISED id.
  const validatedTemplateId =
    (templateId === null ? null : report.normalizeReportTemplateId(templateId)) ?? report.DEFAULT_TEMPLATE_ID;
  const template = report.getReportTemplate(validatedTemplateId);
  const coverTitle = template?.label ?? 'Scan Report';
  // The scan report follows the session's sheet style: Light and Dark take the sheet themes, Classic its own.
  const { style, orientation, paper } = layout;
  const branding = style === 'classic' ? undefined : { theme: style === 'dark' ? 'sheet-dark' as const : 'sheet-light' as const };
  const composed = report.composeReportInputs({ ...captured, measurementsWithheld, ...(branding ? { branding } : {}), templateId: validatedTemplateId, title: coverTitle, metadata });
  // Letter portrait unless landscape, A4 or A3 was picked beside the template.
  const inputs = {
    ...composed,
    ...(orientation === 'landscape' ? { orientation: 'landscape' as const } : {}),
    ...(paper !== 'letter' ? { paper } : {}),
  };

  const result = await report.generateReport(inputs);
  // The download filename now mirrors the template choice so the
  // user's Downloads folder distinguishes a Survey Summary from an
  // Engineering Inspection at a glance.
  deliver(result.blob, `${exportFileStem}-${validatedTemplateId}.pdf`, digestSource.key);
  // Per-section render failures are caught by the engine's isolation pass and
  // surfaced as a `failedSections` list: the PDF still ships but misses those
  // sections. The caller warns once its progress toast is gone.
  return result.failedSections;
}

/** What the report run needs from the shell beside the assembly deps. */
export interface ReportRunDeps {
  /** The assembly above, bound to the shell's state; injected so the run is testable. */
  readonly generate: (templateId: string | null) => Promise<readonly string[]>;
  readonly dropZone: Pick<DropZone, 'setProgress' | 'setError'>;
  /** True when the active scan's source checksum is already known, so the toast need not say it is waiting for one. */
  readonly sourceDigestReady: () => boolean;
  /** Lazily import the report engine, for the default template id the usage counter records when none is named. */
  readonly loadReportEngine: ReportExportDeps['loadReportEngine'];
}

/**
 * The report export as the Export panel and the command palette run it: a
 * progress toast while the lazy engine loads and the PDF renders, the usage
 * counter on success, and a warning that names the sections a partial PDF
 * lacks. The warning is shown after the progress toast is cleared, since
 * clearing progress also clears whatever message the toast holds. `null`
 * takes the default template.
 */
export async function runReportExport(templateId: string | null, deps: ReportRunDeps): Promise<void> {
  deps.dropZone.setProgress(deps.sourceDigestReady() ? 'Generating report…' : 'Generating report: checking the source file first…');
  try {
    // Called at once: the report is of the scan that is active now.
    const failed = await deps.generate(templateId);
    recordUsage('report', templateId ?? (await deps.loadReportEngine()).DEFAULT_TEMPLATE_ID);
    deps.dropZone.setProgress(null);
    if (failed.length > 0) {
      recordUsage('error', 'report:partial');
      deps.dropZone.setError(
        `Report saved without these sections: ${failed.join(', ')}. `
          + 'Check the affected inputs for unusual characters and export again.',
      );
    }
  } catch (err) {
    recordUsage('error', 'report');
    console.error('[report]', err);
    deps.dropZone.setError(classifyLoadError(err) === 'stale-chunk' ? chunkFailureText('The report') : `Report generation failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * The Scan QA facts for a streamed scan. A streaming source holds no attribute
 * arrays for the whole file, so each attribute is read from what the source
 * declares: RGB, intensity and classification from the colour modes it offers
 * (a LAS header or `ept.json` schema), GPS time from its own answer. Two
 * exceptions are left out of the list rather than guessed: GPS time when the
 * source cannot say, and colour on a 3D Tiles tileset whose loaded tiles carry
 * none (a tileset states colour per tile). How the stored codes arose is read
 * from the source's declaration (`StreamingSource.classOrigin`) with the rules
 * a whole-file load applies; a source that could not read it states nothing.
 */
function streamedScanQualityFacts(
  stream: Pick<StreamingSource, 'kind' | 'availableColorModes' | 'hasGpsTime' | 'residentPointCount' | 'sourcePointCount' | 'classOrigin'>,
  crsName: string | null,
  datumName: string | null,
): ScanQualityFacts {
  const modes = stream.availableColorModes();
  const tileset = stream.kind === '3dtiles';
  const rgb = modes.includes('rgb');
  const hasClassification = modes.includes('classification');
  const origin = stream.classOrigin;
  const unknown = origin?.state === 'source' && origin.originUnknown === true;
  return {
    crsKnown: crsName !== null,
    datumKnown: datumName !== null,
    crsName,
    datumName,
    hasClassification,
    classificationDerived: hasClassification && origin?.state === 'derived',
    classificationCleared: origin?.state === 'cleared',
    classificationOriginUnknown: unknown,
    classificationHandEdited: origin?.state === 'source' && !unknown && origin.edited === true,
    attributes: [
      ...(rgb || !tileset ? [{ name: 'RGB colour', present: rgb }] : []),
      { name: 'Intensity', present: modes.includes('intensity') },
      { name: 'Classification', present: hasClassification },
      ...(stream.hasGpsTime ? [{ name: 'GPS time', present: stream.hasGpsTime() }] : []),
    ],
    streamed: {
      loadedPoints: stream.residentPointCount,
      declaredPoints: stream.sourcePointCount,
      colourFromLoadedTiles: tileset,
      ...(origin !== undefined ? { classOriginRead: true } : {}),
    },
  };
}
