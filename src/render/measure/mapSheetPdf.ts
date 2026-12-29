/**
 * mapSheetPdf.ts
 *
 * A printable, standards-aware contour MAP SHEET — the deliverable a surveyor
 * hands a client. Vector contours (index bold + labelled, intermediate hairline,
 * lighter on sparse measured ground, dashed where interpolated) over a clean
 * sheet, wrapped in a cartographic collar: a coordinate graticule with UTM-style
 * tick labels, a round scale bar, a north arrow, a legend that explains the line
 * types, and a title block carrying the CRS, vertical datum, map scale, date,
 * and the accuracy block with an honest readiness note. That block is NOT a
 * standards determination: the NVA and VVA figures apply the ASPRS 2014
 * formulas to internally withheld ground points rather than independent survey
 * checkpoints, and the density line names
 * which USGS 3DEP nominal-pulse-density floor the measured GROUND-return density
 * clears, as context. Calling it "validated ASPRS / USGS 3DEP accuracy" claimed
 * a conformance assessment nothing here performs.
 *
 * Pure: pdf-lib only (no DOM / canvas), so it produces bytes anywhere and is
 * unit-testable. pdf-lib is imported here so the whole module lands in its own
 * lazy chunk. The caller triggers the download.
 */

import { INPUT_NOT_RECORDED_NOTE, sourceSha256Text } from '../../science/exportDigestRecord';
import { crsOriginLine } from '../../science/crsOrigin';
import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont, type PDFPage } from 'pdf-lib';
import { verticalSuffixFromLabel } from '../../units/units';
import { metresPerLinearUnit } from '../../io/crs';
import {
  contourLineKind,
  modelLengthShares,
  type ContourFeatureModel,
  type ContourFeature,
  type ContourLengthShares,
  type ContourLineKind,
} from '../../terrain/contour/contourFeatureModel';
import type { Annotation, AnnotationType } from '../annotate/types';
import { buildAnnotationReport, type AnnotationReportRow } from './annotationReportTable';
import { trueNorthLines } from './format';
import {
  projectAnnotationToPage,
  type SceneUpAxis,
} from './annotationMapProjection';
import { decimalsForInterval, type ContourLabel } from '../../terrain/contour/labelPlacement';
import { placeContourLabels } from '../../terrain/contourStudio/contourLabelEngine';
import { contourShapeStyleLabel } from '../../terrain/contour/contourShapeStyle';
import { CONTOUR_SHARE_BASIS, contourShareParts } from '../../terrain/contour/evidenceGrade';
import type { DemAccuracyStandards } from '../../terrain/quality/demAccuracyStandards';
import { horizontalCrsText, verticalDatumText, type ExportProvenance } from '../../terrain/export/exportProvenance';
import { accuracyNoteFor, densityRefNoteFor, isSampledBasis, upAxisLine } from '../../terrain/export/analysedBasis';
import { compactCredit } from '../../model/sourceCredit';
import { generatedFrom } from '../../i18n/generatedText';
import {
  fitTransform,
  niceStep,
  gridTicks,
  scaleBar,
  mapScaleRatio,
  formatScaleTick,
  tickDecimals,
  type Box,
} from '../../terrain/contour/mapSheetLayout';
import { evidenceNote, evidenceStatus } from '../../validation/exportEvidenceNote';
import { winAnsiSafe } from '../../winAnsiText';
import type { ClaimId } from '../../validation/evidenceRegistry';
import type { SheetBackground, SheetStyle } from '../../export/sheetKit/tokens';
import { noteFit } from '../../export/sheetKit/primitives';
import type { SheetReliefInput } from '../../export/sheetKit/contourSheetModel';
import type { SheetMeasurement } from '../../export/sheetKit/sheetMeasurement';
import type { SheetTrueNorth } from '../../export/sheetKit/trueNorth';
import type { ExportLocale } from '../../i18n/exportLocale';

/**
 * The claim a crisp contour map sheet stands on (§19): CONTOURS, whose E4 rests
 * on the analytical geometry. A generalised or smoothed sheet stands on
 * CONTOURS-CARTOGRAPHIC instead ({@link mapSheetClaim}), as the GeoJSON and
 * DXF exports do.
 */
export const MAP_SHEET_CLAIM: ClaimId = 'CONTOURS';

/** The claim for a sheet drawn in `style`, with the purpose's generalisation. */
export function mapSheetClaim(
  style: string | null | undefined,
  purpose: Pick<MapSheetPurpose, 'generalizeToleranceCells' | 'cartographicSmoothing'> | null | undefined,
): ClaimId {
  if (style !== 'crisp') return 'CONTOURS-CARTOGRAPHIC';
  if (purpose && (purpose.generalizeToleranceCells > 0 || purpose.cartographicSmoothing)) return 'CONTOURS-CARTOGRAPHIC';
  return MAP_SHEET_CLAIM;
}

/**
 * The evidence-gate note for the map sheet, DERIVED from the one gate (never
 * asserted). Pure + exported so the collar wording can be asserted without
 * rendering a PDF. Defaults to the CONTOURS claim; a caller may pass another id
 * for a differently-sourced sheet.
 */
export function mapSheetEvidenceNote(claimId: string = MAP_SHEET_CLAIM): string {
  return evidenceNote(claimId);
}

/**
 * The compact collar line drawn on the sheet — "Evidence: exploratory export"
 * etc. Concise so it fits the title-block strip; the full sentence is available
 * via {@link mapSheetEvidenceNote} for anywhere with room.
 */
export function mapSheetEvidenceLine(claimId: string = MAP_SHEET_CLAIM): string {
  const status = evidenceStatus(claimId);
  if (status === 'validated') {
    // Name the property that is validated. For the contour map sheet that is the
    // GEOMETRY (cross-implementation position agreement), not source provenance
    // (measured/interpolated, carried per segment) nor DTM absolute accuracy —
    // a generic "validated export" would imply every field is certified. For any
    // other claim, state that it meets its required level without over-claiming.
    if (claimId === MAP_SHEET_CLAIM) {
      return 'Evidence: contour geometry validated at its required level (cross-implementation); provenance and DTM accuracy not certified by it.';
    }
    return 'Evidence: validated; meets its required evidence level (not survey-grade).';
  }
  if (status === 'refused') return 'Evidence: export not permitted at current evidence level.';
  return 'Evidence: exploratory export - below required evidence level.';
}

export type SheetSize = 'letter' | 'a4' | 'a3';
export type SheetOrientation = 'portrait' | 'landscape';
/** What a sheet may be asked for: an orientation, or the one that draws the larger map. */
export type SheetOrientationChoice = SheetOrientation | 'auto';
export type SheetReadiness = 'ready' | 'previewOnly' | 'blocked';

/**
 * Purpose-driven product facts a map sheet DOCUMENTS (v0.5.9 §6.2). When present
 * on {@link MapSheetInput}, the sheet gains a purpose line, a "This deliverable"
 * settings box and (when {@link appendixRequired}) an internal-validation
 * appendix — so two purposes produce visibly different sheets. These are
 * PRESENTATION/product defaults only: nothing here raises an evidence level,
 * hides a warning, or bypasses a gate (§6.3). Absent ⇒ the sheet is byte-for-byte
 * the pre-purpose output.
 */
export interface MapSheetPurpose {
  /** Human label ("Engineering Plan"). */
  readonly label: string;
  /** One-line purpose statement. */
  readonly statement: string;
  readonly analytical: boolean;
  readonly cartographic: boolean;
  readonly cartographicSmoothing: boolean;
  /** Generalization tolerance (cells): ε = tolerance × cell. 0 = exact. */
  readonly generalizeToleranceCells: number;
  readonly indexEvery: number;
  /** Only index contours are labelled on the map. */
  readonly labelsIndexOnly: boolean;
  readonly hillshade: boolean;
  readonly hypsometricTint: boolean;
  readonly allowExploratory: boolean;
  readonly completePackage: boolean;
  /** Draw the internal-validation appendix section. */
  readonly appendixRequired: boolean;
}

export interface MapSheetInput {
  readonly model: ContourFeatureModel;
  readonly labels: ReadonlyArray<ContourLabel>;
  /** Cell size (source units) — only used for a provenance note. */
  readonly cellSizeM?: number;
  /**
   * Add to local coords to recover world coords. `x`/`y` georeference the
   * graticule; `z` (the dropped vertical origin) is added back to DISPLAYED
   * contour-elevation labels so a recentred scan reads real heights (e.g.
   * +210..+450 m) instead of the recentred-negative local frame — the same
   * additive restore the measurement and vector-export paths already apply. Map
   * GEOMETRY (x/y, the graticule) stays in the local frame; only the label
   * VALUE is shifted. Absent/zero `z` ⇒ labels read the local frame unchanged.
   */
  readonly worldOrigin?: { readonly x: number; readonly y: number; readonly z?: number } | null;
  readonly crs?: string | null;
  readonly verticalDatum?: string | null;
  /**
   * Resolved linear unit of a projected CRS. The map frame's ground coordinates
   * are in SOURCE units, so the scale bar must label them in the right unit — a
   * foot-based CRS reads "ft", not "m". Omitted ⇒ the standing metre default.
   */
  readonly linearUnit?: 'metre' | 'foot' | 'us-survey-foot' | 'unknown';
  readonly accuracy?: DemAccuracyStandards | null;
  readonly readiness?: SheetReadiness;
  readonly title?: string;
  readonly preparedBy?: string;
  /** Free-text "Project / Notes" block printed under the identity column. */
  readonly notes?: string;
  /** Collects a line for each typed field the sheet shortened to fit; the export dialog shows them. */
  readonly fitNotes?: string[];
  readonly sheet?: SheetSize;
  readonly orientation?: SheetOrientationChoice;
  /** Light only: the page background. Omitted is the style's tinted paper. */
  readonly background?: SheetBackground;
  readonly generatedAt?: Date;
  /**
   * The unified export provenance. When supplied, the title block SOURCES its
   * CRS, vertical datum, contour style, accuracy, export-readiness verdict and
   * generation date FROM IT — so the map sheet can never drift from the GeoJSON
   * / DXF / SVG / DEM exports of the same scan. The layout is unchanged; only
   * the strings are single-sourced. Falls back to the discrete fields when
   * absent (back-compat).
   */
  readonly provenance?: ExportProvenance;
  /**
   * Opt-in: draw the placed annotations on the sheet (numbered markers on the
   * map + a description table in the top-right collar). Default OFF, so a sheet
   * built without this flag is byte-for-byte the pre-annotation output.
   */
  readonly includeAnnotations?: boolean;
  /**
   * The placed annotations, in list order (the marker index is the 1-based list
   * position, matching the panel and the description table). Only read when
   * {@link includeAnnotations} is true and the list is non-empty.
   */
  readonly annotations?: ReadonlyArray<Annotation>;
  /**
   * The RAW scene's up-axis, so an annotation's `localPosition` is rotated into
   * the SAME canonical frame the contour geometry lives in before it is plotted.
   * This MUST be the gather's `sourceUpAxis` (not the source format's nominal
   * axis) — see the frame reasoning in `annotationMapProjection.ts`. Defaults to
   * 'z' (the survey formats a georeferenced sheet is built from).
   */
  readonly sceneUpAxis?: SceneUpAxis;
  /**
   * The active Contour Studio purpose + its deliverable facts. When present the
   * sheet documents them (purpose line, settings box, optional validation
   * appendix) and the on-map label mode honours {@link MapSheetPurpose.labelsIndexOnly}.
   * Absent ⇒ the sheet is byte-for-byte the pre-purpose output (index-only
   * labels), so non-Studio callers are unaffected.
   */
  readonly purpose?: MapSheetPurpose | null;
  /**
   * Sheet style. Light and Dark draw the styled sheet (mapSheetStyled.ts);
   * Classic, or no style, draws this module's sheet, byte for byte as before.
   * Read by `buildContourSheetPdf`; `buildMapSheetPdf` always draws Classic.
   */
  readonly style?: SheetStyle;
  /** The analysed terrain grid, for the styled sheet's relief and footprint. Ignored by Classic. */
  readonly relief?: SheetReliefInput | null;
  /**
   * True north at the map centre, as an angle from grid north, clockwise
   * positive, or why it is not given. When absent a georeferenced styled sheet
   * draws a grid-north arrow; with a reason it prints that too. Left null for a
   * Y-up scan, whose +Y is not grid north (sheetInputs.ts).
   */
  readonly trueNorth?: SheetTrueNorth | null;
  /**
   * Measurements to draw on a Light or Dark sheet, numbered, with a table in
   * the side panel giving each one's figure and support grade as the Measure
   * panel words them. Ignored by Classic.
   */
  readonly measurements?: readonly SheetMeasurement[] | null;
  /**
   * Language and number style of a Light or Dark sheet; absent is English with
   * point decimals. Ignored by Classic, which is in English.
   */
  readonly locale?: ExportLocale;
  /** Told of a sentence that has no translation, which a test turns into a failure. */
  readonly onUntranslated?: (text: string) => void;
}

/**
 * Distance of Classic's outer neatline from the page edge, points: outside the
 * grid labels and the footer, so no rule crosses them, and inside what desktop
 * printers can reach.
 */
const NEATLINE = 20;

const SHEET_PT: Record<SheetSize, readonly [number, number]> = {
  letter: [612, 792],
  a4: [595.28, 841.89],
  a3: [841.89, 1190.55],
};

const INK = rgb(0.12, 0.14, 0.18);
const DIM = rgb(0.42, 0.46, 0.52);
const FRAME = rgb(0.2, 0.22, 0.26);
const SEPIA = rgb(0.36, 0.24, 0.13);
const SEPIA_INDEX = rgb(0.24, 0.14, 0.05);
// A lighter sepia for contours below the solid threshold: sparse measured ground
// stays continuous in it (it is measured, just thinly), interpolated support is
// dashed in it, and gap (unsupported) runs stay broken — the strongest "do not
// trust this line" signal.
const SEPIA_LIGHT = rgb(0.58, 0.47, 0.36);
const WHITE = rgb(1, 1, 1);

/**
 * Marker fill per annotation type. Chosen to read as a distinct inspection layer
 * OVER the sepia contour ink (cool/saturated dots against warm hairlines), and
 * to keep the four types tellable apart at print size. The description table
 * carries the type name too, so colour is a reinforcement, not the only cue.
 */
const ANNOTATION_COLORS: Record<AnnotationType, ReturnType<typeof rgb>> = {
  note: rgb(0.20, 0.40, 0.78),
  info: rgb(0.10, 0.52, 0.55),
  warning: rgb(0.85, 0.53, 0.10),
  issue: rgb(0.74, 0.16, 0.12),
};

/**
 * One place that maps a contour feature's index/basis to its drawn style, so the
 * plotting loop and the legend swatches can never disagree. Honest by
 * construction: a MEASURED line is full-ink and continuous; SPARSE measured
 * ground is a thinner, lighter continuous line; an INTERPOLATED line is dashed;
 * a low-confidence GAP is dotted and faint. INDEX contours carry weight and stay
 * the map's structural skeleton: sparse index ground is a lighter ink, an
 * interpolated index run a long dash that still reads as one line.
 */
export interface ContourDrawStyle {
  readonly color: ReturnType<typeof rgb>;
  readonly width: number;
  readonly dash: number[] | null;
  readonly opacity: number;
}
export function contourDrawStyle(isIndex: boolean, basis: ContourLineKind): ContourDrawStyle {
  if (isIndex) {
    const w = 1.2;
    if (basis === 'measured') return { color: SEPIA_INDEX, width: w, dash: null, opacity: 1 };
    if (basis === 'sparse') return { color: SEPIA_INDEX, width: w * 0.92, dash: null, opacity: 0.72 };
    if (basis === 'interpolated') return { color: SEPIA_INDEX, width: w * 0.92, dash: [w * 4, w * 1.6], opacity: 0.72 };
    return { color: SEPIA_INDEX, width: w * 0.92, dash: [w * 1.6, w * 2.2], opacity: 0.6 };
  }
  const w = 0.55;
  if (basis === 'measured') return { color: SEPIA, width: w, dash: null, opacity: 1 };
  if (basis === 'sparse') return { color: SEPIA_LIGHT, width: w * 0.82, dash: null, opacity: 0.9 };
  if (basis === 'interpolated') return { color: SEPIA_LIGHT, width: w * 0.92, dash: [3, 1.8], opacity: 0.9 };
  return { color: SEPIA_LIGHT, width: w * 0.82, dash: [1.4, 2.4], opacity: 0.6 };
}

/**
 * The readiness note printed in the title block. Pure and exported so it can be
 * asserted without rendering a PDF. Per project stance, this NEVER makes a bare
 * affirmative survey-grade claim: the 'ready' state states the validation fact
 * without calling it survey-grade or a certification, and the preview state is
 * already negated.
 */
export function readinessNote(readiness: SheetReadiness): string {
  return readiness === 'ready'
    ? 'Checked against internal hold-out ground: not field accuracy, not a survey certification.'
    : 'PREVIEW - not survey-grade until validated against control.';
}

/**
 * Greedy word-wrap a string to a maximum width, capped at `maxLines`. The width
 * measurer is injected (so the function is pure and unit-testable without a
 * PDF). When the text overruns `maxLines`, the last kept line is truncated and
 * an ellipsis appended so a long note degrades gracefully instead of
 * overflowing the title strip. A single word wider than the line is hard-cut.
 */
export function wrapTextToWidth(
  textStr: string,
  maxWidthPt: number,
  fontSizePt: number,
  measure: (s: string, size: number) => number,
  maxLines = 3,
): string[] {
  const words = textStr.trim().split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0 || maxWidthPt <= 0 || maxLines <= 0) return [];
  const fits = (s: string): boolean => measure(s, fontSizePt) <= maxWidthPt;
  const lines: string[] = [];
  let line = '';
  let truncated = false;
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (fits(candidate)) {
      line = candidate;
      continue;
    }
    // Candidate overruns. Commit the current line first.
    if (line) {
      lines.push(line);
      line = '';
      if (lines.length >= maxLines) { truncated = true; break; }
    }
    // The word alone fits on a fresh line — carry it forward.
    if (fits(word)) {
      line = word;
      continue;
    }
    // A single word wider than the line: hard-cut it to what fits.
    let chunk = '';
    for (const ch of word) {
      if (fits(chunk + ch)) chunk += ch;
      else break;
    }
    line = chunk || word.slice(0, 1);
  }
  if (line && lines.length < maxLines) lines.push(line);
  else if (line) truncated = true;

  // If anything was dropped, ellipsise the final kept line so the overrun reads
  // as deliberate truncation rather than silently vanishing.
  if (truncated && lines.length > 0) {
    const i = lines.length - 1;
    let last = lines[i];
    while (last.length > 0 && !fits(`${last}…`)) last = last.slice(0, -1);
    lines[i] = `${last}…`;
  }
  return lines;
}

/**
 * The scale-bar ground unit + per-label divisor for a given total ground length
 * and the map's SOURCE linear unit. Pure and exported so the label-vs-value
 * contract can be asserted without rendering a PDF.
 *
 * The map frame is drawn in the CRS's source units, so the bar's `totalGround`
 * is in those units. A foot CRS labels feet plainly with no km grouping — the
 * bar must never read "1 km" for what is really 1000 ft. Metres (the standing
 * default for an omitted / metre / unknown unit) group up to km past 1000.
 */
export function scaleBarUnit(
  totalGround: number,
  linearUnit: MapSheetInput['linearUnit'],
): { unit: string; divisor: number } {
  const isFootUnit = linearUnit === 'foot' || linearUnit === 'us-survey-foot';
  if (isFootUnit) return { unit: 'ft', divisor: 1 };
  // An unresolved frame is not metres. It also cannot be grouped into km:
  // dividing by 1000 only means anything once the unit is known, so an unknown
  // unit keeps its own magnitude and says so.
  if (linearUnit !== 'metre') return { unit: 'units', divisor: 1 };
  const groupKm = totalGround >= 1000;
  return { unit: groupKm ? 'km' : 'm', divisor: groupKm ? 1000 : 1 };
}

/**
 * Where to start a label of width `w` drawn at `angle` so its middle lands on
 * (`px`, `py`): PDF text turns about its own origin, so the start is the
 * anchor less half the width along the baseline and `lift` (the glyphs'
 * mid-height) across it.
 */
export function rotatedLabelOrigin(px: number, py: number, w: number, lift: number, angle: number): [number, number] {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [px - (c * w) / 2 + s * lift, py - (s * w) / 2 - c * lift];
}

/**
 * The plain linear-unit label for the SOURCE units the map is drawn in.
 * Single-sourced so the scale bar and the notes never disagree about the unit.
 *
 * A non-georeferenced scan used to be treated as metric here, so the sheet read
 * "0.5 m" rather than a hedged form. That put a metre claim on the same page as
 * "Horizontal CRS: not georeferenced". An unresolved frame now reads 'units'.
 */
/**
 * The title-block scale value. A 1:N ratio needs the ground unit in metres; with
 * no resolved linear unit there is no honest N, so none is printed.
 */
export function mapScaleLabel(scaleN: number, linearUnit: MapSheetInput['linearUnit']): string {
  if (linearUnit == null || linearUnit === 'unknown') return 'units unknown';
  return scaleN > 0 ? `1:${scaleN.toLocaleString('en-US')}` : '—';
}

/** A drawn line of the sheet's right-hand accuracy column, baseline `y`. */
export interface AccuracyColumnLine { readonly text: string; readonly y: number; readonly size: number }

/**
 * Lay out the right-hand accuracy column: the optional sample note on its own
 * row, then one row per `[label, value, shortLabel?]`. A row that is wider than
 * the column is retried with its short label, then wrapped to two lines, so no
 * line leaves the column. `bottomY` is the baseline of the last line.
 */
export function layoutAccuracyColumn(
  rows: ReadonlyArray<readonly [string, string, string?]>,
  opts: {
    readonly topY: number;
    readonly colW: number;
    readonly sampleNote: string | null;
    readonly measure: (s: string, size: number) => number;
  },
): { readonly lines: AccuracyColumnLine[]; readonly bottomY: number } {
  const lines: AccuracyColumnLine[] = [];
  const size = 7.5;
  let y = opts.topY - 34;
  if (opts.sampleNote) {
    lines.push({ text: opts.sampleNote, y: opts.topY - 27, size: 5.5 });
    y = opts.topY - 41;
  }
  let bottomY = y;
  for (const [label, value, shortLabel] of rows) {
    let parts = [`${label}:  ${value}`];
    if (opts.measure(parts[0], size) > opts.colW && shortLabel) parts = [`${shortLabel}:  ${value}`];
    if (opts.measure(parts[0], size) > opts.colW) parts = wrapTextToWidth(parts[0], opts.colW, size, opts.measure, 2);
    parts.forEach((t, i) => {
      bottomY = y - i * 8.5;
      lines.push({ text: t, y: bottomY, size });
    });
    y -= 12 + (parts.length - 1) * 8.5;
  }
  return { lines, bottomY };
}

/**
 * The sheet's contour share, split by basis and named by what it is measured by
 * (contour length, not grid cells), e.g. "4% interpolated · 45% sparse ground
 * (by contour length)": the panel's wording. Packed into at most two lines of
 * `maxWidthPt`, breaking only between parts so a figure never leaves its noun.
 */
export function contourShareSheetLines(
  shares: ContourLengthShares,
  maxWidthPt: number,
  fontSizePt: number,
  measure: (s: string, size: number) => number,
): string[] {
  if (!Number.isFinite(shares.interpolated)) return ['Contour shares not measured (no contours)'];
  const parts = contourShareParts(shares);
  const pieces = parts.map((p, i) => (i < parts.length - 1 ? `${p} ·` : `${p} ${CONTOUR_SHARE_BASIS}`));
  const lines: string[] = [];
  for (const piece of pieces) {
    const last = lines.at(-1);
    if (last !== undefined && measure(`${last} ${piece}`, fontSizePt) <= maxWidthPt) lines[lines.length - 1] = `${last} ${piece}`;
    else lines.push(piece);
  }
  if (lines.length <= 2 && lines.every((l) => measure(l, fontSizePt) <= maxWidthPt)) return lines;
  return wrapTextToWidth(pieces.join(' '), maxWidthPt, fontSizePt, measure, 2);
}

export function mapLinearUnitLabel(linearUnit: MapSheetInput['linearUnit']): string {
  if (linearUnit === 'foot' || linearUnit === 'us-survey-foot') return 'ft';
  return linearUnit === 'metre' ? 'm' : 'units';
}

/**
 * The Project / Notes text a sheet prints: what the user typed. The note the
 * dialog suggests ("Contours from <scan> · interval · CRS") is left off, since
 * the sheet's data rows state the interval and the CRS.
 */
export function printedNotes(notes: string | null | undefined): string {
  const text = (notes ?? '').trim();
  return generatedFrom(text)?.interval !== undefined ? '' : text;
}

/** Keep every drawn string WinAnsi-encodable (StandardFonts throw otherwise). */
const safe = winAnsiSafe;

/** Build the map-sheet PDF and return its bytes. */
export async function buildMapSheetPdf(input: MapSheetInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  // Accessibility metadata. `showInWindowTitleBar` sets the ViewerPreferences
  // DisplayDocTitle flag so a screen reader / PDF viewer announces the sheet
  // title rather than the raw filename; setLanguage tags the document language.
  // (A full tagged-structure tree is out of reach with this PDF library; these
  // are the honest, supported accessibility hooks — see ReportPdfRenderer.)
  doc.setTitle(input.title ?? 'Contour Map', { showInWindowTitleBar: true });
  doc.setLanguage('en-US');
  doc.setAuthor('OpenLiDARViewer');
  // The title block has no room for the digests, so the Info dictionary
  // carries them.
  if (input.provenance) {
    const p = input.provenance;
    doc.setSubject(`Source SHA-256: ${sourceSha256Text(p)}; Input SHA-256: ${p.analysisInputSha256 ?? INPUT_NOT_RECORDED_NOTE}; ${crsOriginLine(p.crsOrigin)}${p.notPlaced ? '; not placed (local frame)' : ''}`);
  }
  // Pin the document's Info-dictionary dates. pdf-lib defaults CreationDate and
  // ModDate to the wall clock at `create()`, so two otherwise-identical sheets
  // built either side of a second boundary embed different timestamps and cease
  // to be byte-identical — a real determinism hole the visible `generatedAt`
  // stamp (title block) never covered. Sourcing both from the same generatedAt
  // makes a build with a fixed date reproducible and matches the printed stamp.
  const stamp = input.generatedAt ?? new Date();
  doc.setCreationDate(stamp);
  doc.setModificationDate(stamp);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const size = input.sheet ?? 'letter';
  const orient = input.orientation ?? 'portrait';
  let [PW, PH] = SHEET_PT[size];
  if (orient === 'landscape') [PW, PH] = [PH, PW];
  const page = doc.addPage([PW, PH]);

  const M = 36;
  const TB = 132; // title-block strip height at the bottom
  const gap = 8;
  const frame = { x: M, y: M + TB + gap, w: PW - 2 * M, h: PH - 2 * M - TB - gap };

  const text = (s: string, x: number, y: number, sz: number, f: PDFFont = font, c = INK): void => {
    page.drawText(safe(s), { x, y, size: sz, font: f, color: c });
  };
  const rightText = (s: string, xRight: number, y: number, sz: number, f: PDFFont = font, c = INK): void => {
    text(s, xRight - f.widthOfTextAtSize(safe(s), sz), y, sz, f, c);
  };

  const bbox = input.model.bbox;
  // ── map frame ────────────────────────────────────────────────────────────
  page.drawRectangle({ x: frame.x, y: frame.y, width: frame.w, height: frame.h, borderColor: FRAME, borderWidth: 1, color: WHITE });

  if (!bbox || input.model.features.length === 0) {
    text('No contours to map.', frame.x + 12, frame.y + frame.h - 20, 11, font, DIM);
  } else {
    drawMap(page, PH, frame, bbox, input, font, bold);
  }

  // ── title block ──────────────────────────────────────────────────────────
  drawTitleBlock(page, PW, M, TB, frame, bbox, input, font, bold, text, rightText);

  // ── neatlines ────────────────────────────────────────────────────────────
  // A double map-frame border (a hairline just outside the 1pt frame) and an
  // outer sheet neatline around the whole printable area — the finished-map
  // convention that reads as a deliverable rather than a screenshot.
  page.drawRectangle({ x: frame.x - 3, y: frame.y - 3, width: frame.w + 6, height: frame.h + 6, borderColor: FRAME, borderWidth: 0.4 });
  page.drawRectangle({ x: M - NEATLINE, y: M - NEATLINE, width: PW - 2 * (M - NEATLINE), height: PH - 2 * (M - NEATLINE), borderColor: FRAME, borderWidth: 0.6 });

  // ── purpose (Contour Studio deliverable) ───────────────────────────────────
  // Gated on the optional purpose facts: absent ⇒ nothing drawn and no page
  // added, so a non-Studio sheet is byte-for-byte the pre-purpose output. When
  // present, a compact purpose line sits in the empty bottom-left footer (mirror
  // of the software credit on the right), and a dedicated appendix page carries
  // the purpose statement, the "This deliverable" settings box and — when the
  // purpose requires it — the internal-validation appendix.
  const purpose = input.purpose;
  if (purpose) {
    text(`Deliverable - ${purpose.label}`, M, M - 9, 6, bold, DIM);
    drawPurposeAppendix(doc, purpose, input, font, bold);
  }

  return doc.save();
}

/** One line of the validation appendix and how it is weighted. */
interface AppendixLine {
  readonly text: string;
  /** `warn` for a caution, `dim` for a quiet pass, `ink` otherwise. */
  readonly tone: 'warn' | 'dim' | 'ink';
}

/** What a setting decides; the styled page groups the settings by it. */
export type SettingGroup = 'line' | 'labels' | 'appearance';

/** What the purpose appendix page states, before any drawing. */
export interface PurposeAppendixContent {
  readonly title: string;
  readonly statement: string;
  readonly settings: ReadonlyArray<readonly [key: string, value: string, group: SettingGroup]>;
  /** The internal-validation lines, or null when the purpose does not require them. */
  readonly validation: readonly AppendixLine[] | null;
}

/**
 * The purpose appendix content. Documents WHAT the chosen purpose applied so
 * two purposes produce visibly different deliverables: the purpose statement,
 * a "This deliverable" settings list (geometry, generalization, labels,
 * appearance) and, when {@link MapSheetPurpose.appendixRequired},
 * the internal-validation lines.
 *
 * Honesty (§6.3): every string here records a PRESENTATION/product default or
 * the sheet's EXISTING internal validation state. Nothing raises an evidence
 * level, asserts survey certification, or changes a gate decision; the appendix
 * even says so in words.
 */
export function purposeAppendixContent(
  purpose: MapSheetPurpose,
  input: MapSheetInput,
  drawn?: { readonly hillshade: boolean; readonly tint: boolean; readonly linesOnly?: boolean; readonly labelsIndexOnly?: boolean },
): PurposeAppendixContent {
  const onOff = (b: boolean): string => (b ? 'on' : 'off');
  let geometry: string;
  if (purpose.analytical && purpose.cartographic) geometry = 'analytical + cartographic';
  else if (purpose.analytical) geometry = 'analytical (exact)';
  else if (purpose.cartographic) geometry = 'cartographic';
  else geometry = 'none';
  const less = input.provenance?.contourLinesSimplifiedLess ?? 0;
  const generalization =
    purpose.generalizeToleranceCells > 0
      ? `tolerance ${purpose.generalizeToleranceCells} x cell (Douglas-Peucker)${less > 0 ? `; lines simplified less: ${less}` : ''}`
      : 'exact, no generalization';
  const settings: Array<readonly [string, string, SettingGroup]> = [
    ['Geometry', geometry, 'line'],
    ['Cartographic smoothing', onOff(purpose.cartographicSmoothing), 'line'],
    ['Generalization', generalization, 'line'],
    ['Contour index interval', indexSpacingText(purpose.indexEvery, input), 'labels'],
    ['Labels', (drawn?.labelsIndexOnly ?? purpose.labelsIndexOnly) ? 'index only' : 'all contours', 'labels'],
    // The Classic sheet draws no raster and says so. A styled sheet states
    // what it drew, whatever the purpose's own setting.
    ['Hillshade', drawn
      ? (drawn.hillshade ? 'drawn on this sheet (four-light, north-west key)' : drawn.linesOnly ? 'not drawn (lines only)' : 'not drawn (no terrain grid supplied)')
      : `${onOff(purpose.hillshade)} (documented; raster not rendered on this sheet)`, 'appearance'],
    ['Hypsometric tint', drawn
      ? (drawn.tint ? 'drawn on this sheet (faint elevation tint)' : 'not drawn')
      : `${onOff(purpose.hypsometricTint)} (documented; raster not rendered on this sheet)`, 'appearance'],
    // The purpose's export toggles (exploratory output allowed, complete
    // package) are not printed: on a sheet they read as quality claims.
  ];
  // HONESTY (§6.3): the validation lines record the sheet's INTERNAL validation
  // state, the same evidence-ladder verdict every export of this scan carries.
  // They are explicitly NOT a survey certification and do NOT raise the
  // evidence level. The disclaimer leads so it can never read as a certification.
  // The short readiness and evidence lines are not repeated here: sheet one of
  // every sheet that carries this appendix prints them (the Classic title
  // block, the styled notice), and the full evidence sentence follows.
  let validation: AppendixLine[] | null = null;
  if (purpose.appendixRequired) {
    const sheetClaim = mapSheetClaim(input.model.contourStyle, purpose);
    validation = [
      { text: 'This appendix records OpenLiDARViewer\'s internal validation state for this surface. It is not a survey certification and does not raise the evidence level of this deliverable.', tone: 'warn' },
      { text: mapSheetEvidenceNote(sheetClaim), tone: evidenceStatus(sheetClaim) === 'validated' ? 'ink' : 'warn' },
    ];
  }
  return { title: `Deliverable - ${purpose.label}`, statement: purpose.statement, settings, validation };
}

/** `1st`, `2nd`, `3rd`, `4th`, `11th`, `21st`: the English ordinal of `n`. */
function englishOrdinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`;
}

/**
 * The index spacing as a reader takes it: "every 5th contour (25 m)", the
 * height between index contours from the interval drawn. Without a verified
 * vertical unit or a known interval the height is left out, not guessed.
 */
export function indexSpacingText(indexEvery: number, input: Pick<MapSheetInput, 'provenance' | 'model'>): string {
  const every = `every ${englishOrdinal(indexEvery)} contour`;
  const prov = input.provenance;
  const interval = prov?.contourIntervalM ?? input.model.intervalM;
  const suffix = verticalSuffixFromLabel(prov?.verticalUnitLabel ?? prov?.contourIntervalUnit ?? prov?.complexity?.zUnit);
  if (interval == null || !Number.isFinite(interval) || !(interval > 0) || suffix === verticalSuffixFromLabel(null)) return every;
  return `${every} (${Number((indexEvery * interval).toFixed(6))}${suffix})`;
}

/** The Classic purpose appendix page, drawn from {@link purposeAppendixContent}. */
function drawPurposeAppendix(
  doc: PDFDocument,
  purpose: MapSheetPurpose,
  input: MapSheetInput,
  font: PDFFont,
  bold: PDFFont,
): void {
  const content = purposeAppendixContent(purpose, input);
  const size = input.sheet ?? 'letter';
  const orient = input.orientation ?? 'portrait';
  let [PW, PH] = SHEET_PT[size];
  if (orient === 'landscape') [PW, PH] = [PH, PW];
  const page = doc.addPage([PW, PH]);
  const M = 36;
  const text = (s: string, x: number, y: number, sz: number, f: PDFFont = font, c = INK): void => {
    page.drawText(safe(s), { x, y, size: sz, font: f, color: c });
  };

  // Outer neatline, the same finished-sheet convention as page 1.
  page.drawRectangle({ x: M - NEATLINE, y: M - NEATLINE, width: PW - 2 * (M - NEATLINE), height: PH - 2 * (M - NEATLINE), borderColor: FRAME, borderWidth: 0.6 });

  let y = PH - M - 20;
  // ── header + purpose statement ─────────────────────────────────────────────
  text(content.title, M, y, 15, bold);
  page.drawLine({ start: { x: M, y: y - 6 }, end: { x: PW - M, y: y - 6 }, thickness: 0.8, color: FRAME });
  y -= 22;
  const wrapW = PW - 2 * M;
  const measure = (s: string, sz: number): number => font.widthOfTextAtSize(safe(s), sz);
  for (const ln of wrapTextToWidth(content.statement, wrapW, 9, measure, 3)) {
    text(ln, M, y, 9, font, DIM);
    y -= 12;
  }
  y -= 14;

  // ── "This deliverable" settings box ────────────────────────────────────────
  const boxTop = y;
  const rowH = 15;
  const boxH = 24 + content.settings.length * rowH;
  page.drawRectangle({ x: M, y: boxTop - boxH, width: PW - 2 * M, height: boxH, color: WHITE, borderColor: FRAME, borderWidth: 0.6 });
  text('This deliverable', M + 10, boxTop - 16, 10, bold, SEPIA_INDEX);
  page.drawLine({ start: { x: M + 10, y: boxTop - 20 }, end: { x: PW - M - 10, y: boxTop - 20 }, thickness: 0.5, color: FRAME });
  let ry = boxTop - 36;
  for (const [k, v] of content.settings) {
    text(k, M + 12, ry, 8, bold, DIM);
    text(v, M + 190, ry, 8, font, INK);
    ry -= rowH;
  }
  y = boxTop - boxH - 20;

  // ── internal-validation appendix (only when the purpose requires it) ───────
  if (content.validation) {
    text('Validation appendix', M, y, 12, bold);
    page.drawLine({ start: { x: M, y: y - 5 }, end: { x: PW - M, y: y - 5 }, thickness: 0.6, color: FRAME });
    y -= 22;
    const warn = rgb(0.6, 0.2, 0.1);
    const tone = { warn, dim: DIM, ink: INK } as const;
    for (const ln of content.validation) {
      for (const w of wrapTextToWidth(ln.text, wrapW, 9, measure, 4)) {
        text(w, M, y, 9, font, tone[ln.tone]);
        y -= 12;
      }
      y -= 6;
    }
  }
}

/** Contours + graticule + scale bar + north arrow inside the map frame. */
function drawMap(
  page: PDFPage,
  PH: number,
  frame: { x: number; y: number; w: number; h: number },
  bbox: Box,
  input: MapSheetInput,
  font: PDFFont,
  bold: PDFFont,
): void {
  // Small inset so contours don't touch the frame border.
  const pad = 6;
  const inner = { x: frame.x + pad, y: frame.y + pad, w: frame.w - 2 * pad, h: frame.h - 2 * pad };
  const t = fitTransform(bbox, inner);
  // world/local point → y-up page point.
  const pageX = (wx: number): number => t.ox + (wx - bbox.minX) * t.scale;
  const pageY = (wy: number): number => t.oy + (wy - bbox.minY) * t.scale;
  // pdf-lib drawSvgPath places (0,0) at options.{x,y} with +y DOWN, so a y-up
  // page point py is written as the svg-y (PH - py) with the origin at (0, PH).
  const svgY = (py: number): number => PH - py;

  // ── graticule ────────────────────────────────────────────────────────────
  const origin = input.worldOrigin ?? { x: 0, y: 0 };
  const worldMinX = bbox.minX + origin.x;
  const worldMaxX = bbox.maxX + origin.x;
  const worldMinY = bbox.minY + origin.y;
  const worldMaxY = bbox.maxY + origin.y;
  const stepX = niceStep(worldMaxX - worldMinX, 5);
  const stepY = niceStep(worldMaxY - worldMinY, 5);
  const labelGrid = input.worldOrigin != null;
  // Only a truly georeferenced scan has a real easting/northing and a grid
  // north. When it isn't, the graticule labels drop the "E"/"N" suffix (the
  // numbers are local-frame coordinates) and the "Grid N" arrow is replaced by
  // an explicit "local grid up" note: claiming a direction on ungeoreferenced
  // data would be an overclaim.
  const prov = input.provenance;
  const georef = prov
    ? prov.crsKnown
    : input.crs != null && input.crs.trim() !== '' && !/not\s*georef/i.test(input.crs);

  const ticksX = gridTicks(worldMinX, worldMaxX, stepX)
    .map((w) => ({ w, px: pageX(w - origin.x) }))
    .filter((tk) => tk.px >= inner.x && tk.px <= inner.x + inner.w);
  const ticksY = gridTicks(worldMinY, worldMaxY, stepY)
    .map((w) => ({ w, py: pageY(w - origin.y) }))
    .filter((tk) => tk.py >= inner.y && tk.py <= inner.y + inner.h);

  // Interior graticule as faint tick-crosses at each grid intersection — the
  // survey-sheet convention that reads position without a heavy grid obscuring
  // the terrain.
  for (const tx of ticksX) {
    for (const ty of ticksY) {
      page.drawLine({ start: { x: tx.px - 2.5, y: ty.py }, end: { x: tx.px + 2.5, y: ty.py }, thickness: 0.3, color: FRAME, opacity: 0.5 });
      page.drawLine({ start: { x: tx.px, y: ty.py - 2.5 }, end: { x: tx.px, y: ty.py + 2.5 }, thickness: 0.3, color: FRAME, opacity: 0.5 });
    }
  }
  // Edge ticks + coordinate labels (top edge for eastings, left edge for northings).
  // A sub-unit grid step keeps the decimals it needs so labels never repeat.
  const decX = tickDecimals(stepX);
  const decY = tickDecimals(stepY);
  for (const tx of ticksX) {
    page.drawLine({ start: { x: tx.px, y: frame.y }, end: { x: tx.px, y: frame.y + 6 }, thickness: 0.5, color: FRAME });
    page.drawLine({ start: { x: tx.px, y: frame.y + frame.h }, end: { x: tx.px, y: frame.y + frame.h - 6 }, thickness: 0.5, color: FRAME });
    if (labelGrid) {
      const s = `${tx.w.toFixed(decX)}${georef ? 'E' : ''}`;
      page.drawText(safe(s), { x: tx.px - font.widthOfTextAtSize(s, 6) / 2, y: frame.y + frame.h + 5, size: 6, font, color: DIM });
    }
  }
  for (const ty of ticksY) {
    page.drawLine({ start: { x: frame.x, y: ty.py }, end: { x: frame.x + 6, y: ty.py }, thickness: 0.5, color: FRAME });
    page.drawLine({ start: { x: frame.x + frame.w, y: ty.py }, end: { x: frame.x + frame.w - 6, y: ty.py }, thickness: 0.5, color: FRAME });
    if (labelGrid) {
      const s = `${ty.w.toFixed(decY)}${georef ? 'N' : ''}`;
      // Read bottom to top, inside the outer neatline and the printable area.
      page.drawText(safe(s), { x: frame.x - 5, y: ty.py - font.widthOfTextAtSize(s, 6) / 2, size: 6, font, color: DIM, rotate: degrees(90) });
    }
  }

  // ── contours (intermediate first, index on top so structure never hides) ──
  const drawFeature = (f: ContourFeature): void => {
    if (f.coordinates.length < 2) return;
    let d = '';
    for (let i = 0; i < f.coordinates.length; i++) {
      const [wx, wy] = f.coordinates[i];
      d += `${i === 0 ? 'M' : 'L'}${pageX(wx).toFixed(2)} ${svgY(pageY(wy)).toFixed(2)} `;
    }
    if (f.closed) d += 'Z';
    const st = contourDrawStyle(f.isIndex, contourLineKind(f));
    const opts: Parameters<PDFPage['drawSvgPath']>[1] = {
      x: 0, y: PH, borderColor: st.color, borderWidth: st.width, borderOpacity: st.opacity,
    };
    if (st.dash) opts.borderDashArray = st.dash;
    page.drawSvgPath(d, opts);
  };
  for (const f of input.model.features) if (!f.isIndex) drawFeature(f);
  for (const f of input.model.features) if (f.isIndex) drawFeature(f);

  // ── index-contour elevation labels ───────────────────────────────────────
  // Placed by the print-aware §17 engine: upright, on the straightest supported
  // run of each index contour, collision-avoided, and never stamped on an
  // unsupported (gap) span. Values carry the vertical-origin add-back so a
  // recentred scan reads real heights (geometry stays local; only the VALUE
  // shifts) at the interval's own precision. Falls back to the pre-placed
  // `input.labels` only if the engine has no geometry to work from.
  const labelOz = input.worldOrigin?.z ?? 0;
  const labelDecimals = decimalsForInterval(input.provenance?.contourIntervalM ?? input.model.intervalM);
  const sz = 6.5;
  const extent = Math.max(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY) || 1;
  const engineLabels = input.model.features.length
    ? placeContourLabels(input.model.features, {
        page: { minX: bbox.minX, minY: bbox.minY, maxX: bbox.maxX, maxY: bbox.maxY },
        minStraightLen: extent * 0.03,
        maxCurvature: 0.5,
        edgeMargin: extent * 0.015,
        labelHeight: (sz + 2) / t.scale,
        // A bold digit at 6.5 pt is 3.6 pt wide; the rest covers the white
        // knock-out drawn round each label, so no knock-out hides another.
        charWidth: 4.1 / t.scale,
        minFeatureLenForScale: extent * 0.04,
        // Honour the purpose's label mode: 'index only' (the default and the
        // pre-purpose behaviour) or every contour when the purpose labels all.
        indexOnly: input.purpose?.labelsIndexOnly ?? true,
        maxLabels: 60,
        // Repeat labels along each index contour (~every 28% of the map extent)
        // so a long line reads its height wherever the eye lands — the printed
        // topo-sheet convention.
        repeatEveryLen: extent * 0.28,
        formatValue: (v) => (v + labelOz).toFixed(labelDecimals),
      }).labels
    : [];
  const drawn = engineLabels.length
    ? engineLabels.map((l) => ({ x: l.x, y: l.y, angle: l.angle, text: l.text }))
    : input.labels.map((l) => {
        let deg = (l.angleRad * 180) / Math.PI;
        if (deg > 90) deg -= 180;
        else if (deg < -90) deg += 180;
        return { x: l.x, y: l.y, angle: (deg * Math.PI) / 180, text: (l.value + labelOz).toFixed(labelDecimals) };
      });
  for (const lab of drawn) {
    const px = pageX(lab.x);
    const py = pageY(lab.y);
    if (px < inner.x || px > inner.x + inner.w || py < inner.y || py > inner.y + inner.h) continue;
    const s = lab.text;
    const w = bold.widthOfTextAtSize(s, sz);
    // Knock-out sized to the ROTATED text's footprint so a steep label is never
    // clipped by an axis-aligned box (a diagonal number needs both extents).
    const bw = Math.abs(w * Math.cos(lab.angle)) + Math.abs(sz * Math.sin(lab.angle)) + 3;
    const bh = Math.abs(w * Math.sin(lab.angle)) + Math.abs(sz * Math.cos(lab.angle)) + 2;
    page.drawRectangle({ x: px - bw / 2, y: py - bh / 2, width: bw, height: bh, color: WHITE, opacity: 0.82 });
    const [ox, oy] = rotatedLabelOrigin(px, py, w, sz / 2 - 1, lab.angle);
    page.drawText(s, { x: ox, y: oy, size: sz, font: bold, color: SEPIA_INDEX, rotate: degrees((lab.angle * 180) / Math.PI) });
  }

  // ── orientation (top-right inside frame) ─────────────────────────────────
  if (georef) {
    // Page-up is the grid's +Y axis. With the angle of true north at the map
    // centre the arrow is turned by it (clockwise positive) and labelled
    // "True N" with that angle; without it the arrow points up and says "Grid N",
    // with the reason under it when one is given.
    const conv = input.trueNorth && Number.isFinite(input.trueNorth.convergenceDeg)
      ? input.trueNorth.convergenceDeg
      : null;
    const labelSize = 7;
    const captionSize = 5.5;
    const northLabel = conv == null ? 'Grid N' : 'True N';
    const captions = conv == null ? trueNorthLines(input.trueNorth).map(safe) : [safe(`${Math.abs(conv).toFixed(2)}\u00b0 ${conv >= 0 ? 'E' : 'W'} of grid N`)];
    const boxW = Math.max(30, ...captions.map((c) => font.widthOfTextAtSize(c, captionSize) + 8));
    const nx = frame.x + frame.w - 7 - boxW / 2;
    const ny = frame.y + frame.h - 30;
    const boxH = 40 + (captions.length > 0 ? 8 : 0) + (captions.length > 1 ? 7 : 0);
    page.drawRectangle({ x: nx - boxW / 2, y: ny + 18 - boxH, width: boxW, height: boxH, color: WHITE, opacity: 0.82 });
    // Arrow points relative to (nx, ny), turned about (nx, ny + 4) when true north is known.
    const a = (-(conv ?? 0) * Math.PI) / 180;
    const pt = (px: number, py: number): string => {
      if (conv == null) return `${nx + px} ${PH - (ny + py)}`;
      const dy = py - 4;
      return `${nx + px * Math.cos(a) - dy * Math.sin(a)} ${PH - (ny + 4 + px * Math.sin(a) + dy * Math.cos(a))}`;
    };
    page.drawSvgPath(`M ${pt(0, 14)} L ${pt(-5, -6)} L ${pt(0, -2)} L ${pt(5, -6)} Z`, {
      x: 0, y: PH, color: INK, borderColor: INK, borderWidth: 0.5,
    });
    page.drawText(northLabel, { x: nx - bold.widthOfTextAtSize(northLabel, labelSize) / 2, y: ny - 18, size: labelSize, font: bold, color: INK });
    captions.forEach((c, i) => {
      page.drawText(c, { x: nx - font.widthOfTextAtSize(c, captionSize) / 2, y: ny - 26 - i * 7, size: captionSize, font, color: DIM });
    });
  } else {
    // Ungeoreferenced: the sheet's +Y IS up (pageY maps world +Y to page +Y),
    // but that is a LOCAL grid axis, not a compass bearing. State it explicitly
    // rather than leave the corner blank or imply north.
    const gx = frame.x + frame.w - 62;
    const gy = frame.y + frame.h - 12;
    page.drawRectangle({ x: gx - 6, y: gy - 24, width: 66, height: 30, color: WHITE, opacity: 0.82 });
    page.drawSvgPath(`M ${gx} ${PH - (gy + 3)} L ${gx - 3.5} ${PH - (gy - 8)} L ${gx + 3.5} ${PH - (gy - 8)} Z`, {
      x: 0, y: PH, color: DIM, borderColor: DIM, borderWidth: 0.4,
    });
    page.drawLine({ start: { x: gx, y: gy - 8 }, end: { x: gx, y: gy - 18 }, thickness: 0.5, color: DIM });
    page.drawText('local grid up', { x: gx + 8, y: gy - 8, size: 5.5, font: bold, color: DIM });
    page.drawText('true north unknown', { x: gx + 8, y: gy - 16, size: 5.5, font, color: DIM });
  }

  // ── scale bar (bottom-left inside frame) ─────────────────────────────────
  const bar = scaleBar(t.scale, 150);
  if (bar.barPt > 0) {
    const bx = frame.x + 12;
    const by = frame.y + 14;
    page.drawRectangle({ x: bx - 6, y: by - 9, width: bar.barPt + 40, height: 26, color: WHITE, opacity: 0.85 });
    const segPt = bar.barPt / bar.segments;
    for (let i = 0; i < bar.segments; i++) {
      page.drawRectangle({ x: bx + i * segPt, y: by, width: segPt, height: 4, color: i % 2 === 0 ? INK : WHITE, borderColor: INK, borderWidth: 0.5 });
    }
    // Scale-bar ground unit follows the map's SOURCE linear unit (see
    // scaleBarUnit): a foot CRS reads "ft", never the metre default or a bogus
    // "km" for 1000 ft.
    const { unit, divisor: scl } = scaleBarUnit(bar.totalGround, input.linearUnit);
    for (let i = 0; i <= bar.segments; i++) {
      const v = (bar.segGround * i) / scl;
      const lbl = formatScaleTick(v);
      page.drawText(safe(lbl), { x: bx + i * segPt - font.widthOfTextAtSize(lbl, 6) / 2, y: by + 6, size: 6, font, color: INK });
    }
    page.drawText(unit, { x: bx + bar.barPt + 4, y: by, size: 6, font, color: DIM });
  }

  // ── annotations (opt-in) ─────────────────────────────────────────────────
  // Drawn LAST so the markers and their table sit above the contours, and only
  // when the caller opted in AND there is something to draw — so a sheet built
  // without annotations emits exactly the operations it did before this feature.
  if (input.includeAnnotations && input.annotations && input.annotations.length > 0) {
    drawAnnotationLayer(page, frame, inner, bbox, t, input.annotations, input.sceneUpAxis ?? 'z', font, bold);
  }
}

/**
 * The annotation inspection layer: a numbered marker on the map for each
 * annotation that falls within the map extent, plus a description table in the
 * top-right collar. The marker index is the annotation's 1-based list position,
 * so a marker and its table row always carry the same number.
 *
 * Coordinate frame: `projectAnnotationToPage` converts each annotation's raw
 * scene position into the map (contour) frame before projecting — see
 * annotationMapProjection.ts. Off-map annotations are not drawn on the map but
 * are STILL listed in the table (with a footnote), so the table stays complete.
 */
function drawAnnotationLayer(
  page: PDFPage,
  frame: { x: number; y: number; w: number; h: number },
  inner: { x: number; y: number; w: number; h: number },
  bbox: Box,
  t: { ox: number; oy: number; scale: number },
  annotations: ReadonlyArray<Annotation>,
  sceneUpAxis: SceneUpAxis,
  font: PDFFont,
  bold: PDFFont,
): void {
  // One content model for the table (buildAnnotationReport) — complete by
  // construction (one row per annotation, note summarised + flagged, no
  // coordinate emitted). The markers reuse the SAME 1-based index.
  const report = buildAnnotationReport(annotations, {});
  let offMapCount = 0;
  annotations.forEach((a, i) => {
    const index = i + 1;
    const p = projectAnnotationToPage(a.localPosition, sceneUpAxis, bbox, t);
    if (!p.insideBbox || p.pageX < inner.x || p.pageX > inner.x + inner.w || p.pageY < inner.y || p.pageY > inner.y + inner.h) {
      offMapCount++;
      return;
    }
    drawMarker(page, p.pageX, p.pageY, index, ANNOTATION_COLORS[a.type], bold);
  });
  drawAnnotationTable(page, frame, report.header, report.rows, offMapCount, font, bold);
}

/**
 * One numbered marker: a white halo disc for legibility over the contour ink, a
 * filled type-coloured dot, and the index in a small knock-out box beside it so
 * the number reads whatever the dot sits on.
 */
function drawMarker(
  page: PDFPage,
  px: number,
  py: number,
  index: number,
  color: ReturnType<typeof rgb>,
  bold: PDFFont,
): void {
  // A waypoint dot that reads over contour ink and belongs to this sepia sheet:
  // a soft halo lifts it off the graticule, a fine sepia keyline (not a stark
  // white one) rings the type-coloured disc so it reads as drawn INTO the map,
  // and the index sits in a tight knock-out to the upper-right in the same
  // sepia the index-contour labels use. drawEllipse's x/yScale are the radii and
  // the centre stays exactly (px, py) — the placement the projection guarantees.
  page.drawEllipse({ x: px, y: py, xScale: 5, yScale: 5, color: WHITE, opacity: 0.92 });
  page.drawEllipse({ x: px, y: py, xScale: 3.1, yScale: 3.1, color, borderColor: SEPIA_INDEX, borderWidth: 0.5 });
  const label = String(index);
  const sz = 6.5;
  const w = bold.widthOfTextAtSize(label, sz);
  const lx = px + 5.2;
  const ly = py + 1.6;
  page.drawRectangle({ x: lx - 1.2, y: ly - 1.4, width: w + 2.4, height: sz + 0.8, color: WHITE, opacity: 0.9 });
  page.drawText(label, { x: lx, y: ly, size: sz, font: bold, color: SEPIA_INDEX });
}

/**
 * The description table in the top-right collar. Rows are SUMMARISED but never
 * silently dropped: the height is fitted by shrinking the row pitch within
 * reason, and if the list still overflows the sheet the overflow is called out
 * with a note recommending a larger sheet size — the surveyor-sheet rule that a
 * deliverable must recommend a better area rather than hide rows.
 */
function drawAnnotationTable(
  page: PDFPage,
  frame: { x: number; y: number; w: number; h: number },
  header: string,
  rows: ReadonlyArray<AnnotationReportRow>,
  offMapCount: number,
  font: PDFFont,
  bold: PDFFont,
): void {
  const pad = 8;
  const boxW = Math.min(190, frame.w * 0.42);
  const rightX = frame.x + frame.w - pad;
  const leftX = rightX - boxW;
  // The box TOP sits below both orientation indicators (the north-arrow box
  // bottoms out at frame top − 52; the ungeoreferenced "local grid up" note at
  // frame top − 36), so the table never collides with the corner. Everything
  // flows downward from here.
  const boxTop = frame.y + frame.h - 54;
  const headSz = 8;
  const rowSz = 6.5;
  const headerBaseline = boxTop - 12;
  // Available vertical run from the header down to a margin above the scale bar.
  const avail = headerBaseline - (frame.y + 28);
  let footNote: string;
  if (offMapCount > 0) {
    const plural = offMapCount === 1 ? '' : 's';
    footNote = `${offMapCount} annotation${plural} outside the map extent - listed, not plotted.`;
  } else {
    footNote = '';
  }
  const footLines = footNote ? 1 : 0;
  const noteRun = rowSz + 4;
  // Fit the row pitch: start roomy, shrink toward a floor so more rows fit before
  // we ever recommend a bigger sheet — a surveyor sheet must not silently drop a
  // row. Only when even the floor pitch overflows do we show a "+N more" note
  // and recommend a larger sheet size.
  const minPitch = 7.5;
  const maxPitch = 10;
  let pitch = maxPitch;
  const rowsRun = (): number => rows.length * pitch + footLines * noteRun;
  while (pitch > minPitch && rowsRun() > avail) pitch -= 0.5;
  const fitRows = Math.max(0, Math.floor((avail - footLines * noteRun) / pitch));
  const shown = Math.min(rows.length, Math.max(1, fitRows));
  const overflowed = shown < rows.length;
  const overflowRun = overflowed ? noteRun : 0;

  // Background box sized to exactly what is drawn (header + shown rows + notes).
  const bodyBottom = headerBaseline - 6 - shown * pitch - overflowRun - footLines * noteRun;
  const boxBottom = bodyBottom - 2;
  page.drawRectangle({
    x: leftX - 4, y: boxBottom, width: boxW + 8, height: boxTop - boxBottom,
    color: WHITE, opacity: 0.9, borderColor: FRAME, borderWidth: 0.5,
  });

  // Header set in the sheet's index sepia over a sepia hairline, so the legend
  // reads as part of the sheet's cartographic type rather than a bolted-on panel.
  page.drawText(safe(header), { x: leftX, y: headerBaseline, size: headSz, font: bold, color: SEPIA_INDEX });
  page.drawLine({
    start: { x: leftX, y: headerBaseline - 3 }, end: { x: rightX, y: headerBaseline - 3 },
    thickness: 0.6, color: SEPIA_INDEX,
  });

  let y = headerBaseline - 12;
  // A colour swatch leads each row, in that annotation's own type colour — the
  // same disc drawn on the map. Legend and map become one system: a reader ties
  // a row to its marker by matching colour and number, not by hunting position.
  const dotX = leftX + 2.4;
  const indexX = leftX + 9;
  const typeX = indexX + bold.widthOfTextAtSize('88', rowSz) + 4;
  const descX = typeX + font.widthOfTextAtSize('warning', rowSz) + 5;
  const descMax = rightX - descX;
  for (let i = 0; i < shown; i++) {
    const r = rows[i];
    // swatch · index (sepia bold) · type (dim) · "Title - note", clipped to the edge.
    page.drawEllipse({
      x: dotX, y: y + rowSz * 0.34, xScale: 2.3, yScale: 2.3,
      color: ANNOTATION_COLORS[r.type], borderColor: SEPIA_INDEX, borderWidth: 0.4,
    });
    page.drawText(safe(`${r.index}`), { x: indexX, y, size: rowSz, font: bold, color: SEPIA_INDEX });
    page.drawText(safe(r.type), { x: typeX, y, size: rowSz, font, color: DIM });
    const desc = r.note ? `${r.title} - ${r.note}` : r.title;
    const clipped = clipToWidth(desc, descMax, rowSz, (s, sc) => font.widthOfTextAtSize(safe(s), sc));
    page.drawText(safe(clipped), { x: descX, y, size: rowSz, font, color: INK });
    y -= pitch;
  }
  if (overflowed) {
    const more = rows.length - shown;
    page.drawText(
      safe(`+${more} more not shown - increase the sheet size to print the full list.`),
      { x: leftX, y: y - 2, size: rowSz, font: bold, color: rgb(0.6, 0.2, 0.1) },
    );
    y -= noteRun;
  }
  if (footNote) {
    page.drawText(safe(footNote), { x: leftX, y: y - 2, size: rowSz, font, color: DIM });
  }
}

/** Hard-clip a single line to a max width, appending "…" when it is cut. */
function clipToWidth(
  s: string,
  maxW: number,
  sz: number,
  measure: (s: string, sz: number) => number,
): string {
  if (maxW <= 0) return '';
  if (measure(s, sz) <= maxW) return s;
  let out = s;
  while (out.length > 0 && measure(`${out}…`, sz) > maxW) out = out.slice(0, -1);
  return out.length > 0 ? `${out}…` : '';
}

/** Title block with CRS, datum, scale, accuracy, legend, and provenance. */
/**
 * The title-block facts of a sheet as text: reference frame, interval, scale,
 * hold-out accuracy rows, readiness and evidence. Shared by the Classic title
 * block and the styled side panel so the two can never word a fact differently.
 * `mapScale` is the map's page points per source unit (0 when nothing is drawn).
 */
export interface MapSheetFacts {
  readonly sheetClaim: ClaimId;
  readonly crs: string;
  /** False when {@link crs} states that there is none, rather than naming one. */
  readonly crsNamed: boolean;
  readonly datum: string;
  /** False when {@link datum} states that it is unknown, rather than naming one. */
  readonly datumNamed: boolean;
  readonly generated: string;
  /** The label of the map's linear unit: "m", "ft" for either foot, or "units". */
  readonly unit: string;
  readonly interval: string;
  /** The vertical unit as the interval prints it: " m", " ft", or a hedge when unverified. */
  readonly verticalSuffix: string;
  /** The resolved vertical unit, or null when it is unverified. */
  readonly verticalUnit: string | null;
  readonly scaleLabel: string;
  /** N of the 1:N scale; 0 when no map is drawn, null when the units are unknown. */
  readonly scaleN: number | null;
  readonly preparedBy: string;
  readonly styleLabel: string;
  readonly analysedBasis: string | null;
  /** The up axis the analysis used and what settled it, or null when none was recorded. */
  readonly upAxis: string | null;
  /** True when {@link analysedBasis} already says the points are a sample of the source. */
  readonly basisStatesSample: boolean;
  readonly accuracyHeading: string;
  readonly accuracyRows: ReadonlyArray<readonly [string, string, string?]>;
  readonly accuracySampleNote: string | null;
  readonly readiness: SheetReadiness;
  readonly readinessNote: string;
  readonly evidenceLine: string;
  readonly evidenceValidated: boolean;
}

export function mapSheetFacts(input: MapSheetInput, mapScale: number): MapSheetFacts {
  const sheetClaim = mapSheetClaim(input.model.contourStyle, input.purpose);
  const prov = input.provenance;
  const crs = prov ? horizontalCrsText(prov) : (input.crs ?? 'not georeferenced');
  const datum = prov ? verticalDatumText(prov) : (input.verticalDatum ?? '—');
  const generated = prov
    ? prov.generated.slice(0, 16).replace('T', ' ') + ' UTC'
    : (input.generatedAt ?? new Date()).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const intervalValue = prov?.contourIntervalM ?? input.model.intervalM;
  // A contour interval is an ELEVATION spacing, so it takes the vertical
  // label, never the horizontal one. Routing it through the horizontal helper
  // printed "5 m" while this sheet's own notes said "(vertical unit
  // unverified)" for the same number.
  const verticalLabel = prov?.verticalUnitLabel ?? prov?.contourIntervalUnit ?? prov?.complexity?.zUnit;
  const verticalSuffix = verticalSuffixFromLabel(verticalLabel);
  const interval =
    intervalValue != null && Number.isFinite(intervalValue)
      ? `${intervalValue}${verticalSuffix}`
      : '—';
  // World-unit→metres factor so the 1:N ratio stays a TRUE dimensionless ratio
  // on a foot CRS (the map is drawn in source units). Unknown prints no ratio.
  // Same factor the panels read from `CrsInfo.linearUnitToMetres`.
  const worldUnitToMetres = input.linearUnit ? metresPerLinearUnit(input.linearUnit) : 1;
  const scaleN = mapScale > 0 ? Math.round(mapScaleRatio(mapScale, worldUnitToMetres)) : 0;
  // Honest stamp of the shape style applied to the plotted contours, sourced
  // from the unified provenance so it matches every other export of the same
  // run. Without provenance the only style available is the one the view holds
  // now, which is not necessarily the one this geometry was produced with: a
  // sheet plotting cartographic contours read "Generalized" while the terrain
  // report for the same run recorded "Smooth". The fallback therefore says
  // where its value came from rather than presenting it as the recorded style.
  const styleLabel = prov
    ? prov.contourStyleLabel
    : `${contourShapeStyleLabel(input.model.contourStyle)} (current view, not recorded)`;
  // Hold-out figures from a sampled or unvalidated surface are a preview, not
  // a survey accuracy statement.
  const accuracyHeading =
    prov && (densityRefNoteFor(prov.accuracy) != null || prov.exportReadiness !== 'Ready')
      ? 'Hold-out check (preview)'
      : 'Internal hold-out check';
  // ' m' is unconditional and correct here: these figures are metres by
  // construction (a hold-out residual times the resolved vertical factor), and
  // the provenance withholds the whole accuracy block when no vertical scale
  // resolved, so an unverified frame reaches this formatter with nulls.
  const fmtM = (v: number | null | undefined): string => (v != null && Number.isFinite(v) ? `${v.toFixed(2)} m` : '—');
  // Accuracy rows, single-sourced from provenance when present (its accuracy
  // block is null when the run measured none, in which case every figure reads
  // '—' rather than a fabricated zero).
  const accuracyRows: Array<[string, string, string?]> = prov
    ? [
        // "-style (hold-out)" / "(estimated)": the printed sheet must carry
        // the same qualifiers as the Analyse-panel preview of these rows:
        // hold-out figures, not independent-checkpoint assessments.
        ['NVA-style (95%, hold-out)', fmtM(prov.accuracy?.nvaM)],
        ['VVA-style (95th pct, hold-out)', fmtM(prov.accuracy?.vvaM)],
        ['RMSEz (hold-out)', fmtM(prov.accuracy?.rmseZM)],
        // Named for the quantity it measures. "USGS density ref" alone read as a
        // pulse-density grade, which this is not: the 3DEP floors are nominal
        // PULSE density and this figure is measured GROUND-RETURN density. The
        // technical report for the same scan refuses to grade its all-returns
        // density against these floors, so an unqualified row here put two of
        // this session's own documents in apparent disagreement.
        [
          'Ground-return density ref',
          prov.accuracy && prov.accuracy.usgsDensityReferenceFloor !== 'none'
            ? `>= USGS ${prov.accuracy.usgsDensityReferenceFloor}`
            : densityRefNoteFor(prov.accuracy) ?? '—',
          'Ground density ref',
        ],
      ]
    : (() => {
        const a = input.accuracy ?? null;
        return [
          ['NVA-style (95%, hold-out)', fmtM(a?.nvaM)],
          ['VVA-style (95th pct, hold-out)', fmtM(a?.vvaM)],
          ['RMSEz (hold-out)', fmtM(a?.rmseZM)],
          [
            'Ground-return density ref',
            a && a.densityReferenceFloorsMet.length > 0 ? `>= USGS ${a.densityReferenceFloorsMet[0]}` : '—',
          ],
        ] as Array<[string, string, string?]>;
      })();
  // Export-readiness verdict, single-sourced from the unified provenance so the
  // sheet's readiness note can't disagree with the other exports. Maps the
  // provenance verdict (Ready / Preview / Blocked) onto the note vocabulary.
  let readiness: SheetReadiness;
  if (prov) {
    if (prov.exportReadiness === 'Ready') readiness = 'ready';
    else if (prov.exportReadiness === 'Blocked') readiness = 'blocked';
    else readiness = 'previewOnly';
  } else {
    readiness = input.readiness ?? 'previewOnly';
  }
  return {
    sheetClaim,
    crs,
    crsNamed: prov ? prov.crsKnown : input.crs != null,
    datum,
    datumNamed: prov ? prov.datumKnown : input.verticalDatum != null,
    generated,
    unit: mapLinearUnitLabel(input.linearUnit),
    interval,
    verticalSuffix,
    verticalUnit: verticalSuffix === verticalSuffixFromLabel(null) ? null : verticalLabel ?? null,
    scaleLabel: mapScaleLabel(scaleN, input.linearUnit),
    scaleN: input.linearUnit == null || input.linearUnit === 'unknown' ? null : scaleN,
    preparedBy: input.preparedBy ?? '—',
    styleLabel,
    analysedBasis: prov ? prov.analysedBasisLine : null,
    upAxis: upAxisLine(prov?.analysedBasis),
    basisStatesSample: prov ? isSampledBasis(prov.analysedBasis) : false,
    accuracyHeading,
    accuracyRows,
    accuracySampleNote: accuracyNoteFor(prov?.accuracy),
    readiness,
    readinessNote: readinessNote(readiness),
    evidenceLine: mapSheetEvidenceLine(sheetClaim),
    evidenceValidated: evidenceStatus(sheetClaim) === 'validated',
  };
}

function drawTitleBlock(
  page: PDFPage,
  PW: number,
  M: number,
  TB: number,
  frame: { x: number; y: number; w: number; h: number },
  bbox: Box | null,
  input: MapSheetInput,
  font: PDFFont,
  bold: PDFFont,
  text: (s: string, x: number, y: number, sz: number, f?: PDFFont, c?: ReturnType<typeof rgb>) => void,
  rightText: (s: string, xRight: number, y: number, sz: number, f?: PDFFont, c?: ReturnType<typeof rgb>) => void,
): void {
  const mapScale =
    bbox && frame.w > 0 ? fitTransform(bbox, { x: frame.x + 6, y: frame.y + 6, w: frame.w - 12, h: frame.h - 12 }).scale : 0;
  const facts = mapSheetFacts(input, mapScale);
  const topY = M + TB;
  page.drawLine({ start: { x: M, y: topY }, end: { x: PW - M, y: topY }, thickness: 1, color: FRAME });

  // Three ruled columns: identity | legend | survey accuracy. The separators
  // fix the boundaries so no column's text can bleed into the next (the PREVIEW
  // verdict and the interpolated-% line used to overlap on a letter sheet).
  const mxx = M + (PW - 2 * M) * 0.46; // legend column start
  const rcx = M + (PW - 2 * M) * 0.72; // survey-accuracy column start
  page.drawLine({ start: { x: mxx - 10, y: topY - 6 }, end: { x: mxx - 10, y: M + 4 }, thickness: 0.4, color: FRAME, opacity: 0.55 });
  page.drawLine({ start: { x: rcx - 10, y: topY - 6 }, end: { x: rcx - 10, y: M + 4 }, thickness: 0.4, color: FRAME, opacity: 0.55 });

  // Single-source the title-block strings from the unified provenance when it is
  // supplied, so the sheet's CRS / datum / interval / style / accuracy / date /
  // export-readiness can never drift from the other exports of the same scan. The
  // layout is untouched — only the values are sourced from `p`.
  const prov = input.provenance;

  // Left column — identity + reference frame.
  const lx = M + 4;
  // The title must not collide with the Legend column (which starts at the
  // 0.46 fraction). A long filename is shrunk to fit, then ellipsised at the
  // floor size — so it degrades gracefully instead of running over the legend.
  const titleMaxW = M + (PW - 2 * M) * 0.46 - lx - 12;
  // A "<scan> — Contours" title too long for the floor size drops its suffix
  // before anything is cut: the sheet names its contours in the rows below.
  const fullTitle = input.title ?? 'Contour Map';
  const titleHead = fullTitle.split(': ')[0];
  const titleStr = bold.widthOfTextAtSize(safe(fullTitle), 9) > titleMaxW && titleHead !== fullTitle ? titleHead : fullTitle;
  let titleSize = 14;
  while (titleSize > 9 && bold.widthOfTextAtSize(safe(titleStr), titleSize) > titleMaxW) {
    titleSize -= 0.5;
  }
  let titleDraw = titleStr;
  if (bold.widthOfTextAtSize(safe(titleDraw), titleSize) > titleMaxW) {
    // One line: what does not fit ends in "...", and the dialog says so.
    const first = wrapTextToWidth(titleStr, titleMaxW, titleSize, (s, sz) => bold.widthOfTextAtSize(safe(s), sz), 1)[0] ?? titleStr;
    let cut = [...first.trimEnd()];
    while (cut.length > 1 && bold.widthOfTextAtSize(safe(`${cut.join('').trimEnd()}...`), titleSize) > titleMaxW) cut.pop();
    titleDraw = `${cut.join('').trimEnd()}...`;
    if (input.title != null) noteFit(input.fitNotes, 'Title', titleDraw);
  }
  text(titleDraw, lx, topY - 16, titleSize, bold);
  // Rule under the title — the finished-sheet convention that anchors the block.
  page.drawLine({
    start: { x: lx, y: topY - 21 },
    end: { x: lx + Math.max(60, bold.widthOfTextAtSize(safe(titleDraw), titleSize)), y: topY - 21 },
    thickness: 0.8, color: FRAME,
  });
  const rows: Array<[string, string]> = [
    ['Horizontal CRS', facts.crs],
    ['Vertical datum', facts.datum],
    ['Contour interval', facts.interval],
    ['Approx. scale', facts.scaleLabel],
    ['Generated', facts.generated],
    ['Prepared by', facts.preparedBy],
    ...(facts.upAxis ? [['Up axis', facts.upAxis] as [string, string]] : []),
  ];
  // A seventh row (the up axis) tightens the spacing so the rows still end
  // above the Project / Notes block at topY - 110.
  const rowStep = rows.length > 6 ? 11 : 13;
  const valueMaxW = mxx - 10 - (lx + 86) - 2;
  rows.forEach((r, i) => {
    const y = topY - 34 - i * rowStep;
    text(r[0], lx, y, 7.5, bold, DIM);
    let size = 7.5;
    while (size > 5 && font.widthOfTextAtSize(safe(r[1]), size) > valueMaxW) size -= 0.5;
    text(r[1], lx + 86, y, size, font, INK);
  });

  // Middle column — legend (mxx defined with the column separators above).
  // Project / Notes — a small wrapped block UNDER the identity rows (which end
  // at topY-99) and LEFT of the legend column (mxx), so it never collides with
  // either. Width is bounded by the legend column start; lines are capped so
  // long text truncates inside the 132pt strip rather than overflowing it.
  const notes = printedNotes(input.notes);
  if (notes) {
    const notesX = lx;
    const notesMaxW = Math.max(60, mxx - lx - 10);
    text('Project / Notes', notesX, topY - 110, 6, bold, DIM);
    const noteLines = wrapTextToWidth(
      notes,
      notesMaxW,
      6.5,
      (s, sz) => font.widthOfTextAtSize(safe(s), sz),
      2,
    );
    noteLines.forEach((ln, i) => text(ln, notesX, topY - 120 - i * 8.5, 6.5, font, INK));
  }
  text('Legend', mxx, topY - 16, 9, bold);
  page.drawLine({ start: { x: mxx, y: topY - 21 }, end: { x: mxx + 26, y: topY - 21 }, thickness: 0.6, color: FRAME });
  const sample = (y: number, label: string, st: ContourDrawStyle): void => {
    const opts: Parameters<PDFPage['drawLine']>[0] = {
      start: { x: mxx, y: y + 2 }, end: { x: mxx + 26, y: y + 2 },
      thickness: st.width, color: st.color, opacity: st.opacity,
    };
    if (st.dash) opts.dashArray = st.dash;
    page.drawLine(opts);
    text(label, mxx + 32, y, 7, font, INK);
  };
  // Swatches drawn from the SAME contourDrawStyle the map plots, so the legend
  // can never describe a line weight/tint the sheet doesn't use.
  sample(topY - 31, 'Index contour', contourDrawStyle(true, 'measured'));
  sample(topY - 41.5, 'Intermediate contour', contourDrawStyle(false, 'measured'));
  sample(topY - 52, 'Sparse ground (measured)', contourDrawStyle(false, 'sparse'));
  sample(topY - 62.5, 'Interpolated', contourDrawStyle(false, 'interpolated'));
  sample(topY - 73, 'Low-confidence gap', contourDrawStyle(false, 'gap'));
  // The share line names each swatch's share apart. One "interpolated or
  // uncertain" figure counted every line below the solid threshold, and a
  // measured cell grades below it whenever it holds fewer ground returns than
  // the scene's typical cell: on a drone strip it printed 49% while a few
  // percent of the cells were interpolated. Unmeasured (no contour length) is
  // said plainly rather than collapsed to a fabricated 0%.
  const shareLines = contourShareSheetLines(
    modelLengthShares(input.model),
    rcx - 10 - mxx - 4,
    6.5,
    (s, sz) => font.widthOfTextAtSize(safe(s), sz),
  );
  shareLines.forEach((ln, i) => text(ln, mxx, topY - 84 - i * 7.5, 6.5, font, DIM));
  const styleLabel = facts.styleLabel;
  text(`Contour style: ${styleLabel}`, mxx, topY - 99, 6.5, font, DIM);
  // What the sheet was built from, as the provenance states it: a display
  // sample says so on the sheet, not only in the sidecar JSON. Up to four lines:
  // a streamed basis ("284,517 of 15,680,312 points (analysed subsample of the
  // resident streaming set, 2,276,133 resident); whole-dataset support not
  // claimed") ran past three and lost the caveat that is the point of the line.
  if (prov) {
    const basisMaxW = Math.max(60, rcx - 10 - mxx - 4);
    wrapTextToWidth(`Analysed basis: ${prov.analysedBasisLine}`, basisMaxW, 6, (t, sz) => font.widthOfTextAtSize(safe(t), sz), 4)
      .forEach((ln, i) => text(ln, mxx, topY - 110 - i * 7, 6, font, DIM));
  }

  // Right column — accuracy + readiness + provenance.
  const rxr = PW - M - 4;
  const accHeading = facts.accuracyHeading;
  rightText(accHeading, rxr, topY - 16, 9, bold);
  page.drawLine({ start: { x: rxr - bold.widthOfTextAtSize(accHeading, 9), y: topY - 21 }, end: { x: rxr, y: topY - 21 }, thickness: 0.6, color: FRAME });
  const aRows = facts.accuracyRows;
  const accCol = layoutAccuracyColumn(aRows, {
    topY,
    colW: rxr - rcx,
    sampleNote: facts.accuracySampleNote,
    measure: (t, sz) => font.widthOfTextAtSize(safe(t), sz),
  });
  accCol.lines.forEach((ln) => rightText(ln.text, rxr, ln.y, ln.size, font, ln.size < 7 ? DIM : INK));
  const readiness = facts.readiness;
  // Export-readiness + evidence verdict, wrapped WITHIN the accuracy column
  // (rcx..rxr) so the honest PREVIEW / exploratory banner can never bleed into
  // the legend column. Both stay the SAME central-gate strings every other
  // export stamps, so a printed sheet can never read as a validated deliverable.
  const warn = rgb(0.6, 0.2, 0.1);
  const rcw = rxr - rcx;
  const measure = (s: string, sz: number): number => font.widthOfTextAtSize(safe(s), sz);
  const boldMeasure = (s: string, sz: number): number => bold.widthOfTextAtSize(safe(s), sz);
  const note = facts.readinessNote;
  const noteWrapped = wrapTextToWidth(note, rcw, 6.5, boldMeasure, 3);
  const noteTopY = Math.min(topY - 84, accCol.bottomY - 11);
  noteWrapped.forEach((ln, i) => rightText(ln, rxr, noteTopY - i * 8, 6.5, bold, readiness === 'ready' ? INK : warn));
  const evLine = facts.evidenceLine;
  const evColor = facts.evidenceValidated ? DIM : warn;
  const evWrapped = wrapTextToWidth(evLine, rcw, 6, measure, 3);
  const evStartY = noteTopY - noteWrapped.length * 8 - 5;
  evWrapped.forEach((ln, i) => rightText(ln, rxr, evStartY - i * 8, 6, font, evColor));
  rightText('OpenLiDARViewer - terrain analysis', rxr, M - 9, 6, font, DIM);
  if (prov?.sourceCredit) {
    const credit = safe(`Source credit: ${compactCredit(prov.sourceCredit)}`);
    const size = Math.max(3.6, Math.min(5.5, (5.5 * (PW - 2 * M)) / font.widthOfTextAtSize(credit, 5.5)));
    wrapTextToWidth(credit, PW - 2 * M, size, (t, sz) => font.widthOfTextAtSize(safe(t), sz), 2)
      .forEach((ln, i) => text(ln, M, M - 16 - i * (size + 1), size, font, DIM));
  }
  // Which build drew this sheet. Every other provenance-bearing export carries
  // it; the sheet did not, so a printed map could not be traced to the code
  // that produced it — the question that sent one back for a second look. It
  // sits centred on the footer baseline between the deliverable label and the
  // software credit, and is drawn only when it fits between them, so a long
  // build string cannot collide with either.
  if (prov?.build) {
    const buildStr = safe(prov.build);
    const w = font.widthOfTextAtSize(buildStr, 5.5);
    const leftEdge = M + (input.purpose ? bold.widthOfTextAtSize(safe(`Deliverable - ${input.purpose.label}`), 6) : 0);
    const rightEdge = rxr - font.widthOfTextAtSize('OpenLiDARViewer - terrain analysis', 6);
    const centre = (leftEdge + rightEdge) / 2 - w / 2;
    if (centre > leftEdge + 8 && centre + w < rightEdge - 8) {
      text(buildStr, centre, M - 9, 5.5, font, DIM);
    }
  }
}
