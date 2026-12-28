/**
 * mapSheetBuild.ts: the contour map sheet's PDF, from an analysis result and
 * the map sheet dialog's choices. The dialog shows these bytes in its preview
 * and saves the same bytes (sheetPreview.ts); AnalysePanel supplies what only
 * it knows about the analysed scan.
 */
import type { Annotation } from '../render/annotate/types';
import type { SheetMeasurement } from '../export/sheetKit/sheetMeasurement';
import type { SheetStyleChoice } from '../export/sheetKit/sessionStyle';
import type { SheetBackground } from '../export/sheetKit/tokens';
import type { MapSheetInput, MapSheetPurpose, SheetOrientationChoice, SheetSize } from '../render/measure/mapSheetPdf';
import type { ContourExportPermit } from '../export/contourExportPermit';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import type { AnalysedBasis } from '../terrain/export/analysedBasis';
import type { RecordUnit } from '../convert/epsgUnitConflict';
import type { ExportDigests } from '../science/exportDigestRecord';
import { loadExportProvenance, loadMapSheetPdf, loadSheetInputs } from '../lazyChunks';
import { permitStamp } from '../export/permitStamp';
import { TERRAIN_METRIC_VERSION } from '../terrain/datasetIntelligence';
import { ensurePdfExtension, sanitizeMapFilename } from '../render/measure/mapSheetExportOptions';

/** Shown in the map sheet dialog when no granted evidence permit reached it. */
export const MAP_SHEET_NO_PERMIT =
  'Map sheet withheld. It needs an evidence permit, which Contour Studio grants. '
  + 'Open Contour Studio on the Contours page, choose a purpose, then export the PDF there.';

/** What the dialog chose for one sheet. */
export interface MapSheetChoices {
  readonly title: string;
  readonly preparedBy: string;
  readonly notes: string;
  readonly sheet: SheetSize;
  readonly orientation: SheetOrientationChoice;
  /** Light, Dark or Classic. */
  readonly style: SheetStyleChoice;
  /** The Light sheet's page background; the other styles ignore it. */
  readonly background?: SheetBackground;
  readonly filename: string;
  readonly worldOrigin: { x: number; y: number; z?: number } | null;
  readonly generatedAt: Date;
  /** Draw the (opt-in) annotation layer on the sheet. */
  readonly annotations: ReadonlyArray<Annotation> | null;
  readonly measurements: readonly SheetMeasurement[] | null;
  /** The §19 permit minted for this dialog, or null when none reached it. */
  readonly permit: ContourExportPermit | null;
  /** The Studio purpose facts minted with it; null keeps the plain sheet. */
  readonly purpose: MapSheetPurpose | null;
}

/** What only the panel knows about the analysed scan. */
export interface MapSheetEnv {
  readonly mapContext: () => {
    readonly linearUnit?: MapSheetInput['linearUnit'];
    readonly sceneUpAxis?: MapSheetInput['sceneUpAxis'];
    readonly verticalUnitToMetres?: number | null;
    /** The resolved CRS's WKT; true north is read from it when OLV holds no definition for the code. */
    readonly wkt?: string | null;
    /** The resolved CRS, for the unit the file states beside its code. */
    readonly crs?: (Partial<RecordUnit> & { readonly epsg?: number }) | null;
  } | undefined;
  readonly basename: () => string | undefined;
  readonly analysedBasis: AnalysedBasis | null;
  /** The frame's `groundIsDerived`: class 2 the run cannot vouch for is not called trusted. */
  readonly groundIsDerived: boolean;
  readonly digests: (r: AnalyseContoursResult) => Promise<ExportDigests>;
  /** Why the analysed scan can no longer be exported: a reason, true when refused without one, null when it can be. */
  readonly refusal: () => string | true | null;
}

/** The sheet's bytes and file name, or why none was made. */
export type MapSheetMade =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly fileName: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Build the printable contour map sheet (lazy pdf-lib). `fitNotes` collects a
 * line for each typed field the sheet shortened to fit.
 */
export async function buildMapSheet(env: MapSheetEnv, result: AnalyseContoursResult, opts: MapSheetChoices, fitNotes?: string[]): Promise<MapSheetMade> {
  const made = await mapSheetInput(env, result, opts, fitNotes);
  if (!made.ok) return made;
  const { buildContourSheetPdf } = await loadMapSheetPdf();
  return { ok: true, bytes: await buildContourSheetPdf(made.input), fileName: ensurePdfExtension(sanitizeMapFilename(opts.filename)) };
}

/** Everything the sheet states and draws, or why the evidence permit or the scan on screen does not allow one. */
export async function mapSheetInput(
  env: MapSheetEnv, result: AnalyseContoursResult, opts: MapSheetChoices, fitNotes?: string[],
): Promise<{ readonly ok: true; readonly input: MapSheetInput } | { readonly ok: false; readonly reason: string }> {
  // §19 ENFORCEMENT: the map sheet is a gated contour deliverable. It is only
  // reachable via the Studio 'pdf' product, which stashes a granted permit; a
  // null / blocked permit means write nothing (defensive: matches the vector
  // and package paths so no PDF escapes the gate).
  // The dialog took both when it opened, so a later export can never inherit
  // a stale purpose and a second Export in the same dialog keeps its permit.
  const permit = opts.permit;
  const purpose = opts.purpose;
  if (!permit?.ok) {
    // eslint-disable-next-line no-console
    console.warn('OpenLiDARViewer: map sheet export refused: no granted evidence permit.');
    return { ok: false, reason: MAP_SHEET_NO_PERMIT };
  }
  // The dialog can sit open for minutes and its Export can regenerate the
  // contours, so the scan is checked again here, right before the sheet is
  // built, not only when the dialog was opened.
  const refused = env.refusal();
  if (refused) return { ok: false, reason: refused === true ? MAP_SHEET_NO_PERMIT : refused };
  // Resolved linear unit so the sheet's scale bar + 1:N ratio honour a foot
  // CRS (the map is drawn in source units) instead of the metre default. Read
  // the map context ONCE, before the pdf chunks load; it also supplies the
  // scene up-axis the annotation markers are rotated by.
  const mapCtx = env.mapContext();
  const linearUnit = mapCtx?.linearUnit;
  const sheetBasename = env.basename() ?? undefined;
  // Only when opted in; the up-axis is the gather's own (annotationMapProjection.ts).
  const annotations = opts.annotations ?? [];
  const sceneUpAxis = mapCtx?.sceneUpAxis ?? 'z';
  const { exportLocale } = await loadMapSheetPdf();
  // The styled sheets draw the analysed grid under the contours. Every style
  // draws a true-north arrow on a projected Z-up scan.
  const { relief, trueNorth } = (await loadSheetInputs()).styledSheetInputs(opts.style, result.dtm, result.model.bbox, opts.worldOrigin, sceneUpAxis, mapCtx?.wkt ?? null, mapCtx?.crs);
  const { buildExportProvenance, contourArtifactClaims, notPlacedProvenance } = await loadExportProvenance();
  // The unified provenance, from the SAME result the sheet plots.
  const built = buildExportProvenance(result, {
    digests: await env.digests(result),
    basename: sheetBasename,
    generatedAt: opts.generatedAt,
    softwareVersion: __APP_VERSION__,
    metricVersion: TERRAIN_METRIC_VERSION,
    // The resolved vertical scale, which this call omitted. Without it the
    // title block hedged "10 (vertical unit unverified)" while the notes line
    // ten rows below on the SAME sheet read "interval 10 m": the sheet
    // hedging and asserting the unit at once, which is precisely the drift
    // the comment above says this shared provenance prevents.
    verticalUnitToMetres: mapCtx?.verticalUnitToMetres ?? null,
    // Stamp the permit into the sheet's provenance (title-block honesty).
    exportPermit: permitStamp(permit),
    analysedBasis: env.analysedBasis,
    groundIsDerived: env.groundIsDerived,
    // A map sheet plots the contours over the DTM; it claims no more than the
    // weaker of the two.
    evidenceClaimIds: contourArtifactClaims(result),
  });
  // No world origin: the sheet is drawn in the local frame, so its title block
  // names the scan's CRS as the source, not placed.
  const provenance = opts.worldOrigin ? built : notPlacedProvenance(built);
  const input: MapSheetInput = {
    model: result.model,
    labels: result.labels,
    worldOrigin: opts.worldOrigin,
    provenance,
    crs: result.model.crs,
    verticalDatum: result.model.verticalDatum,
    linearUnit,
    accuracy: result.accuracyStandards,
    // The map sheet is a georeferenced deliverable, so its readiness note
    // reflects EXPORT readiness (surface quality gated by a known CRS +
    // datum): a clean surface with an unknown datum prints PREVIEW, not a
    // validated note. 'available' → 'ready' for the note's vocabulary.
    readiness:
      result.quality.exportReadiness === 'available' ? 'ready' : result.quality.exportReadiness,
    title: opts.title.trim() || undefined,
    preparedBy: opts.preparedBy.trim() || undefined,
    notes: opts.notes.trim() || undefined,
    fitNotes,
    sheet: opts.sheet,
    orientation: opts.orientation,
    background: opts.style === 'light' ? opts.background : undefined,
    generatedAt: opts.generatedAt,
    includeAnnotations: opts.annotations !== null,
    annotations,
    sceneUpAxis,
    // Purpose deliverable facts (Studio path) so the sheet renders purpose-
    // specific content. Null on any other path ⇒ byte-identical sheet.
    purpose,
    style: opts.style, locale: exportLocale(),
    measurements: opts.measurements,
    relief,
    trueNorth,
  };
  return { ok: true, input };
}
