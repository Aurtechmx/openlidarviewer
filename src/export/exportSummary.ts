/**
 * exportSummary.ts
 *
 * The pure "what you'll get" core for point-cloud export — the single source of
 * truth behind the live summary line the Export panel and the splash
 * BatchConverter both show BEFORE a write runs. Given the active scan's facts
 * (point count, chosen format, CRS handling, classification provenance, whether
 * the loaded view is decimated), it computes an estimated file size, a CRS
 * label, a classification note, and the prevention warnings — so the user sees
 * exactly what is about to leave the app and is never surprised by a 2 GB
 * download or by shipping heuristic classes as if they were survey-grade.
 *
 * Honesty: every size is an ESTIMATE and labelled as one; LAZ is a compressed
 * RANGE (we can't know the exact ratio without encoding); ASCII formats are
 * flagged approximate. Warnings name the real consequence, never blame the user.
 *
 * Pure: no DOM, no three.js, no I/O. Deterministic. Mirrors the point-format
 * selection in writeLas.ts so the byte model tracks what is actually written.
 */

import type { ConvertFormat, CrsMode } from '../convert/types';
import { CONVERT_FORMATS } from '../convert/types';
import { formatByteSize } from '../io/formatByteSize';
import { truncatedBasisLine, truncationOf, type Truncation } from '../io/truncation';
import {
  fullResWouldDropClassEdits,
  FULL_RES_CLASS_EDITS_REFUSAL,
} from './fullResClassGuard';
import type { LegacyClassWrapNote } from '../convert/legacyClassGuard';
import { CLASSES_EDITED_IN_VIEWER_TEXT, CLEARED_CLASS_NOTE } from './clearedClassNote';

/** Where the active classification came from. */
export type ClassificationProvenance = 'none' | 'source' | 'cleared' | 'derived';

export interface ExportSummaryInput {
  /** Points that will be written (full-res count when `fullRes`, else loaded). */
  readonly pointCount: number;
  readonly format: ConvertFormat;
  /** Cloud carries RGB (drives PDRF 7/2/3 vs 6/0/1 → record length). */
  readonly hasRgb?: boolean;
  /** Cloud carries GPS time (drives LAS 1.2 PDRF 1/3). */
  readonly hasGpsTime?: boolean;
  readonly crsMode: CrsMode;
  /** Human CRS label when known (e.g. "EPSG:32612 — WGS 84 / UTM 12N"). */
  readonly crsLabel?: string | null;
  /** Name of the local frame the file declares (LOCAL_CS), when it has no CRS label. */
  readonly localFrameName?: string | null;
  /** The CRS or frame named above has no EPSG code, so LAS 1.2 does not hold it. */
  readonly crsUncoded?: boolean;
  /** The file has a CRS record, or the Inspector a CRS, that gives no horizontal CRS to write. */
  readonly crsUnusable?: boolean;
  /** Target EPSG for assign/reproject. */
  readonly targetEpsg?: number | null;
  /** True when a real OGC WKT is available (LAS 1.4 `keep` prefers it). */
  readonly hasWkt?: boolean;
  readonly classification?: ClassificationProvenance;
  /** Source codes of unknown origin: named so, never as from the source. */
  readonly classOriginUnknown?: boolean;
  /** The producer's classes with hand edits made in the viewer (`producerClassesEditedInViewer`). */
  readonly classEditedInViewer?: boolean;
  /** User toggle — write the classification channel, or omit it. Default true. */
  readonly includeClassification?: boolean;
  /** The loaded view is a reduced/decimated subset of the source. */
  readonly viewDecimated?: boolean;
  /** User ticked "convert at full resolution". */
  readonly fullRes?: boolean;
  /**
   * Convert at full resolution can read the whole source file again (a local
   * file). Only then does a reduced view's note say to tick it. A stream has no
   * file to read in full, so its note states the reduced view and nothing more.
   */
  readonly wholeFileReread?: boolean;
  /** The source's declared point count; a full-resolution export writes this many. */
  readonly sourcePointCount?: number | null;
  /**
   * The active cloud carries in-session classification edits (manual reclassify)
   * that live only in the display-resolution buffer. A full-resolution export
   * re-decodes the original file and would silently drop them.
   */
  readonly hasClassEdits?: boolean;
  /** Compression is Gzip: gzip the LAS output to `.las.gz` (LAS formats only). */
  readonly gzip?: boolean;
  /** Compression is LAZ: write the LAS output as `.laz` (LAS formats only). */
  readonly laz?: boolean;
  /**
   * What the LAS 1.2 write gate says about the classes above 31 this cloud
   * carries, from `previewLegacyClassWrap`. The gate's own sentences are passed
   * in because the class tables that name the codes stay out of the eager
   * shell. Null or absent when no class wraps, or when the classes are not
   * resident (a streaming scan), in which case the write gate still decides.
   */
  readonly legacyClassWrap?: LegacyClassWrapNote | null;
  /** User ticked the LAS 1.2 opt-in that writes such classes wrapped. */
  readonly allowLegacyClassWrap?: boolean;
  /**
   * An active clip box: how many of the loaded points it keeps, of how many.
   * The export writes only those. A display-resolution export writes exactly
   * `kept`; a full-resolution one keeps about `kept / total` of the source,
   * which is an estimate and says so.
   */
  readonly clip?: { readonly kept: number; readonly total: number } | null;
  /**
   * A clip box is on but its kept count is not known (a streamed scan, whose
   * points load as the view moves). `pointCount` is then only the loaded
   * total, so the summary states no count and no size.
   */
  readonly clipNotCounted?: boolean;
  /** The source file held fewer records than it declares; null or absent for a complete read. */
  readonly truncation?: Truncation | null;
  /**
   * The converter's warning for acquisition fields the source carries and this
   * export writes as 0, because the points do not hold them and the export does
   * not read the source again. Null or absent when nothing is written as 0.
   */
  readonly acquisitionNotRead?: string | null;
  /** The source's 32-bit coordinate step as the file states it; null or absent when there is none to state. */
  readonly sourceStep?: string | null;
}

export interface ExportWarning {
  readonly level: 'info' | 'warn' | 'error';
  readonly message: string;
}

export interface ExportSummary {
  readonly pointCountLabel: string;
  readonly formatLabel: string;
  /** "~310 MiB", a LAZ range "~26–45 MiB", or "" when no points. */
  readonly sizeLabel: string;
  /** Midpoint size estimate in bytes, or null when not estimable. */
  readonly sizeBytesEst: number | null;
  /** True when the size is a coarse approximation (ASCII / LAZ range). */
  readonly sizeApproximate: boolean;
  readonly crsLabel: string;
  /** "Classification included (derived by the viewer)" etc., or null when there's none. */
  readonly classificationLabel: string | null;
  readonly warnings: readonly ExportWarning[];
  /** The composed single-line summary, facts joined with " · ". */
  readonly line: string;
  /**
   * The same facts as short separate lines, for the Export panel: points and
   * size, format, CRS action, the classification note, the point basis, and the
   * step of 32-bit source coordinates.
   * Empty when there is nothing to export (`line` then says why).
   */
  readonly lines: readonly string[];
  /** Which points the export holds: "Point basis: full file (N points)" or the display sample. */
  readonly basisLabel: string;
  /** The clip box keeps no points, so there is nothing to write. */
  readonly clipKeepsNone: boolean;
  /** The point count is an estimate (a clipped full-resolution export). */
  readonly pointCountApproximate: boolean;
}

/** Public header block sizes (a fixed allowance; VLRs are negligible here). */
const LAS12_HEADER = 227;
const LAS14_HEADER = 375;
/** Nominal bytes/point for ASCII output at default (mm) precision — approximate. */
const ASCII_BYTES_PER_POINT = 34;
/**
 * LAZ size as a share of the equivalent LAS: LASzip states 7% to 20%. An
 * airborne scan with up to 8 returns and GPS time wrote at 18.9%.
 */
const LAZ_RATIO_LO = 1 / 14;
const LAZ_RATIO_HI = 1 / 5;
/** Typical gzip compression of a binary LAS (container gzip, not LAZ). */
const GZIP_RATIO_LO = 0.25;
const GZIP_RATIO_HI = 0.5;
/** Above this, a download is "large" and worth a heads-up. */
const LARGE_FILE_BYTES = 1.5 * 1024 ** 3;

/** Record length for a binary LAS write, mirroring writeLas.ts format picking. */
function lasBytesPerPoint(format: 'las' | 'las14', hasRgb: boolean, hasGps: boolean): number {
  if (format === 'las14') return hasRgb ? 36 : 30; // PDRF 7 / 6
  if (hasRgb && hasGps) return 34; // PDRF 3
  if (hasRgb) return 26; // PDRF 2
  if (hasGps) return 28; // PDRF 1
  return 20; // PDRF 0
}

/** The CRS action as one line: "CRS: CH1903+ / LV95, kept", "CRS: reproject to EPSG:4326". */
function crsLineFor(i: ExportSummaryInput): string {
  const epsg = i.targetEpsg ? `EPSG:${i.targetEpsg}` : null;
  switch (i.crsMode) {
    case 'assign':
      return epsg ? `CRS: assign ${epsg}, coordinates unchanged` : 'CRS: assign an EPSG code (none entered)';
    case 'reproject':
      return epsg ? `CRS: reproject to ${epsg}` : 'CRS: reproject (no target chosen)';
    case 'keep':
    default: {
      const named = i.crsLabel || (i.localFrameName ? `local frame ${i.localFrameName}` : null);
      if (!named) return i.crsUnusable ? 'CRS: none (no usable horizontal CRS)' : 'CRS: none (local coordinates)';
      return `CRS: ${named}, ${i.crsUncoded && i.format === 'las' ? 'not written (LAS 1.2 records a CRS by EPSG code only)' : 'kept'}`;
    }
  }
}

function crsLabelFor(i: ExportSummaryInput): string {
  const epsg = i.targetEpsg ? `EPSG:${i.targetEpsg}` : null;
  switch (i.crsMode) {
    case 'assign':
      return epsg ? `Assign ${epsg}` : 'Assign EPSG (choose a code)';
    case 'reproject':
      return epsg ? `Reproject → ${epsg}` : 'Reproject (choose a target)';
    case 'keep':
    default:
      if (i.crsLabel) return i.crsLabel;
      return i.localFrameName ? `Local frame ${i.localFrameName}` : 'Local: no CRS';
  }
}

/** The summary's note when the export writes a reduced display view. */
export const REDUCED_VIEW_NOTE = 'Exporting the reduced display view, not every point.';

/** The summary's first line when a clip is on and its kept count is not known. */
export const CLIP_NOT_COUNTED = 'Clipped: the kept-point count is known only once the file is written';
const CLIP_NOT_COUNTED_BASIS = 'Point basis: display sample, clipped';
/** The same line when the view is not reduced: every point is held, so the clip is of the whole file. */
const CLIP_NOT_COUNTED_FULL_BASIS = 'Point basis: full file, clipped';

/**
 * Compute the export summary. Returns labels + warnings; does not write anything.
 */
export function buildExportSummary(input: ExportSummaryInput): ExportSummary {
  const spec = CONVERT_FORMATS[input.format];
  const src = input.sourcePointCount ?? null;
  const fullFile = input.fullRes === true && src !== null && src > 0;
  const clip = input.clip && input.clip.total > 0 ? input.clip : null;
  const clipKeepsNone = input.clip != null && input.clip.kept === 0;
  const notCounted = input.clipNotCounted === true && input.clip == null && input.fullRes !== true;
  // A clipped full-resolution export keeps about the clip's share of the
  // source: the clip was counted on the loaded points, not on every return.
  const approximate = fullFile && clip !== null;
  const n = clipKeepsNone
    ? 0
    : Math.max(0, Math.floor(fullFile ? (clip ? roundEstimate((clip.kept / clip.total) * src) : src) : input.pointCount));
  const trunc = truncationOf({ metadata: { truncation: input.truncation ?? undefined } });
  const basisLabel = notCounted
    ? (input.viewDecimated === true || trunc ? CLIP_NOT_COUNTED_BASIS : CLIP_NOT_COUNTED_FULL_BASIS)
    : trunc && !clip
    ? truncatedBasisLine(trunc, n, input.viewDecimated === true && !fullFile)
    : approximate
    ? `Point basis: full file, clipped (about ${n.toLocaleString('en-US')} of ${src.toLocaleString('en-US')} points)`
    : input.viewDecimated || fullFile ? pointBasisLine(fullFile, n, src) : pointBasisLine(true, n, null);
  const hasRgb = input.hasRgb === true;
  const hasGps = input.hasGpsTime === true;
  const includeClass = input.includeClassification !== false;
  const provenance = input.classification ?? 'none';
  // Compression applies only to the binary LAS writers (it takes their bytes).
  const isLas = input.format === 'las' || input.format === 'las14';
  const laz = input.laz === true && isLas;
  const gzip = input.gzip === true && isLas && !laz;

  // ── size estimate ────────────────────────────────────────────────────────
  // `sizeBytesEst` is the FILE estimate (compressed when applicable);
  // `rawBytesEst` is the UNCOMPRESSED working size built in memory — the figure
  // the memory/large-file warning keys on, since compression happens after the
  // full buffer exists in RAM.
  let sizeBytesEst: number | null = null;
  let rawBytesEst = 0;
  let sizeApproximate = false;
  let sizeLabel = '';
  if (n > 0 && !notCounted) {
    if (input.format === 'las14' || input.format === 'las') {
      const header = input.format === 'las14' ? LAS14_HEADER : LAS12_HEADER;
      rawBytesEst = header + n * lasBytesPerPoint(input.format, hasRgb, hasGps);
      if (laz) {
        // LASzip compression of the same records: a RANGE, as it depends on the data.
        const lo = rawBytesEst * LAZ_RATIO_LO;
        const hi = rawBytesEst * LAZ_RATIO_HI;
        sizeBytesEst = (lo + hi) / 2;
        sizeApproximate = true;
        sizeLabel = `~${formatByteSize(lo)}–${formatByteSize(hi)}`;
      } else if (gzip) {
        // Compressed container — report a range, like LAZ.
        sizeBytesEst = (rawBytesEst * GZIP_RATIO_LO + rawBytesEst * GZIP_RATIO_HI) / 2;
        sizeApproximate = true;
        sizeLabel = `~${formatByteSize(rawBytesEst * GZIP_RATIO_LO)}–${formatByteSize(rawBytesEst * GZIP_RATIO_HI)}`;
      } else {
        sizeBytesEst = rawBytesEst;
        sizeLabel = `~${formatByteSize(rawBytesEst)}`;
      }
    } else {
      // XYZ / ASC — ASCII, genuinely variable with coordinate magnitude.
      rawBytesEst = n * ASCII_BYTES_PER_POINT;
      sizeBytesEst = rawBytesEst;
      sizeApproximate = true;
      sizeLabel = `~${formatByteSize(rawBytesEst)}`;
    }
  }

  // ── classification note ──────────────────────────────────────────────────
  let classificationLabel: string | null = null;
  // Only the LAS formats carry a class field. XYZ and ASC write coordinates
  // (and colour or intensity), so a class note there would claim data the file
  // does not hold.
  const writesClasses = input.format === 'las' || input.format === 'las14';
  if (provenance !== 'none') {
    if (!writesClasses) {
      classificationLabel = `Classification not written (${spec.label} has no class column)`;
    } else if (!includeClass) {
      classificationLabel = 'Classification omitted';
    } else if (provenance === 'derived') {
      // No figure here: the run's support score is a heuristic rule fit, not a
      // probability, and a percentage beside the codes would read as accuracy.
      classificationLabel = 'Classification included (derived by the viewer)';
    } else {
      const what = provenance === 'cleared' ? CLEARED_CLASS_NOTE
        : provenance === 'source' && input.classOriginUnknown === true ? 'origin unknown'
        : provenance === 'source' && input.classEditedInViewer === true ? CLASSES_EDITED_IN_VIEWER_TEXT
        : provenance;
      classificationLabel = `Classification included (${what})`;
    }
  }

  // ── warnings (prevention) ────────────────────────────────────────────────
  const warnings: ExportWarning[] = [];
  if ((input.crsMode === 'assign' || input.crsMode === 'reproject') && !input.targetEpsg) {
    warnings.push({
      level: 'error',
      message:
        input.crsMode === 'reproject'
          ? 'Choose a target EPSG to reproject into before exporting.'
          : 'Enter the EPSG code to assign before exporting.',
    });
  }
  if (writesClasses && includeClass && provenance === 'cleared') {
    warnings.push({ level: 'warn', message: `Classification: ${CLEARED_CLASS_NOTE}. Restore earlier classes to write the classes held before the clear.` });
  }
  if (writesClasses && includeClass && provenance === 'derived') {
    warnings.push({
      level: 'warn',
      message:
        'This writes the DERIVED (heuristic) classification, which is not survey-grade. ' +
        'Validate it before anyone relies on it, or omit it below.',
    });
  }
  if (
    fullResWouldDropClassEdits({
      fullRes: input.fullRes === true,
      includeClassification: includeClass,
      hasClassEdits: input.hasClassEdits === true,
    })
  ) {
    // Escalated from a warning to an ERROR: this export is refused at the write
    // gate (fullResClassGuard), so the preview must read as blocked, not merely
    // cautioned. Same wording as the enforcement.
    warnings.push({ level: 'error', message: FULL_RES_CLASS_EDITS_REFUSAL });
  }
  // The LAS 1.2 write gate (convertCloud) refuses classes above 31 unless the
  // user opts in, so the preview reads as blocked, or as the wrap warning once
  // opted in. Nothing is said when no class wraps: there is no loss to report.
  const wrap = input.legacyClassWrap;
  if (includeClass && input.format === 'las' && wrap) {
    warnings.push(
      input.allowLegacyClassWrap
        ? { level: 'warn', message: wrap.warning }
        : { level: 'error', message: wrap.refusal },
    );
  }
  if (input.acquisitionNotRead && (input.format === 'las' || input.format === 'las14')) {
    warnings.push({ level: 'warn', message: input.acquisitionNotRead });
  }
  // No CRS note for LAS 1.4: the writer always records the CRS as OGC WKT
  // (built from the EPSG code when the source has no WKT) or refuses the export.
  if (input.viewDecimated && !input.fullRes) {
    // Informational, not a warning: exporting the display view is the default
    // behaviour of the panel. The second sentence says how to change it, and
    // only when a full-resolution re-read of the whole file exists.
    warnings.push({
      level: 'info',
      message: input.wholeFileReread === true
        ? `${REDUCED_VIEW_NOTE} Tick "convert at full resolution" to write the whole scan.`
        : REDUCED_VIEW_NOTE,
    });
  }
  // Keyed on the UNCOMPRESSED size: even a small .gz/.laz output builds the full
  // buffer in memory first, so that is the honest memory-pressure figure.
  if (rawBytesEst > LARGE_FILE_BYTES) {
    warnings.push({
      level: 'warn',
      message: `Large scan (~${formatByteSize(rawBytesEst)} uncompressed): the export may take a while and use significant memory.`,
    });
  }

  if (clipKeepsNone) {
    warnings.unshift({ level: 'error', message: 'Move or resize the clip box, or turn the clip off, to export points.' });
  }

  // ── composed one-liner ───────────────────────────────────────────────────
  const pointCountLabel = notCounted ? CLIP_NOT_COUNTED : `${approximate ? 'about ' : ''}${n.toLocaleString('en-US')} point${n === 1 ? '' : 's'}`;
  const crsLabel = crsLabelFor(input);
  const formatLabel = laz ? `${spec.label} (.laz)` : gzip ? `${spec.label} (.gz)` : spec.label;
  const parts = [pointCountLabel, formatLabel];
  if (sizeLabel) parts.push(sizeLabel);
  parts.push(crsLabel);
  if (classificationLabel) parts.push(classificationLabel);
  const line = clipKeepsNone ? 'The clip keeps no points.' : n > 0 ? parts.join(' · ') : 'Open a scan to export.';
  const lines = clipKeepsNone || n === 0
    ? []
    : [
      sizeLabel ? `${pointCountLabel}, ${sizeLabel}` : pointCountLabel,
      `Format: ${formatLabel}`,
      crsLineFor(input),
      ...(classificationLabel ? [classificationLabel] : []),
      basisLabel,
      ...(input.sourceStep ? [input.sourceStep] : []),
    ];

  return {
    pointCountLabel,
    formatLabel,
    sizeLabel,
    sizeBytesEst,
    sizeApproximate,
    crsLabel,
    classificationLabel,
    warnings,
    line,
    lines,
    basisLabel,
    clipKeepsNone,
    pointCountApproximate: approximate,
  };
}

/** An estimate shown as one: three significant figures (82,557,113 → 82,600,000). */
function roundEstimate(v: number): number {
  if (!(v >= 1000)) return Math.round(v);
  const k = 10 ** (Math.floor(Math.log10(v)) - 2);
  return Math.round(v / k) * k;
}

// ─── Display-sample disclosure ──────────────────────────────────────────────
// A large scan is reduced for display, and an export that is not re-decoded at
// full resolution writes that reduced set. Nothing in such a file says it is a
// sample unless the export states it, so the converter carries this record into
// the file's provenance and its name, and the Export panel into its status.

/** How many points the export holds, out of how many the source declared. */
export interface DisplaySample {
  /** Points in the display sample (before any clip). */
  readonly held: number;
  /** The source's declared point count, or null when the source declared none. */
  readonly source: number | null;
}

/** The counts a cloud carries about itself (a structural slice of PointCloud). */
export interface SampleCounts {
  readonly pointCount: number;
  readonly declaredPointCount?: number;
  readonly sourceDeclaredPointCount?: number;
}

/** Filename suffix for a display-sample export, before the extension. */
export const DISPLAY_SAMPLE_SUFFIX = '-sample';

/** The sample record for a reduced cloud's export. */
export function displaySampleOf(cloud: SampleCounts): DisplaySample {
  const declared = cloud.sourceDeclaredPointCount ?? cloud.declaredPointCount;
  const source = declared !== undefined && Number.isFinite(declared) && declared > cloud.pointCount ? declared : null;
  return { held: cloud.pointCount, source };
}

const count = (n: number): string => n.toLocaleString('en-US');

/**
 * The Export panel status suffix for a display-sample export. It names Convert
 * at full resolution only when that can read the whole file again
 * (`wholeFileReread`); a stream has no such file, so the suffix stops at the sample.
 */
export function displaySampleStatus(s: DisplaySample, wholeFileReread: boolean): string {
  const of = s.source !== null ? ` of ${count(s.source)} source points` : '';
  return wholeFileReread
    ? ` · display sample${of}; tick Convert at full resolution to export every point`
    : ` · display sample${of}`;
}

/** "Point basis: full file (N points)" or "Point basis: display sample (n of N points)". */
export function pointBasisLine(fullFile: boolean, held: number, declared: number | null): string {
  if (fullFile) return `Point basis: full file (${count(held)} points)`;
  return declared !== null && declared > held
    ? `Point basis: display sample (${count(held)} of ${count(declared)} points)`
    : `Point basis: display sample (${count(held)} points)`;
}
