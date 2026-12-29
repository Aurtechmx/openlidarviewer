/**
 * types.ts — shared contracts for the point-cloud format converter.
 *
 * Pure data: no DOM, no three.js, no I/O. The converter reuses the existing
 * loaders (`parseBuffer`) to read a file into a `PointCloud`, applies an
 * optional CRS step (assign or reproject), then writes one of the supported
 * output formats. Everything here is deterministic and unit-testable.
 */

import type { ConversionEvent } from './conversionEvents';
import type { LossDetail } from './lossDetails';
import type { LossBlock, LossPolicy } from './lossPolicy';
import type { ExportDigests } from '../science/exportDigestRecord';
import type { TransformProvenance } from './transformProvenance';
import type { CrsInfo } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { DisplaySample } from '../export/exportSummary';
import type { SelectionCountsCloud } from '../io/olvSelection';

/** Output formats the converter can write. */
export type ConvertFormat = 'las14' | 'las' | 'xyz' | 'asc';

/** Human-readable labels + file extensions for each output format. */
export const CONVERT_FORMATS: Record<
  ConvertFormat,
  { label: string; ext: string; binary: boolean }
> = {
  // LAS 1.4 (point formats 6/7) leads because it is the converter's default:
  // modern consumers all read 1.4 and the extended records keep the full
  // 8-bit classification. LAS 1.2 stays as an explicit legacy-tool choice —
  // its 5-bit classification field wraps classes above 31 (class & 31), so
  // such a write is refused unless `allowLegacyClassWrap` opts in.
  las14: { label: 'LAS 1.4', ext: 'las', binary: true },
  las: { label: 'LAS 1.2', ext: 'las', binary: true },
  xyz: { label: 'XYZ', ext: 'xyz', binary: false },
  asc: { label: 'ASC', ext: 'asc', binary: false },
};

/**
 * How a LAS output is compressed after it is written: `laz` writes the same
 * records with LASzip compression (`lazWrite.ts`), `gzip` wraps the file in a
 * `.las.gz` (`gzip.ts`). XYZ and ASC are written as they are.
 */
export type LasCompression = 'none' | 'laz' | 'gzip';

/** How the converter should treat the coordinate reference system. */
export type CrsMode =
  /** Leave coordinates and any source CRS tag untouched. */
  | 'keep'
  /** Write the chosen EPSG into the output without moving points. */
  | 'assign'
  /** Transform every point from the source CRS to the target EPSG. */
  | 'reproject';

/**
 * What the converter does with the source axes. `preserve` (the default)
 * writes the source coordinates as stored. `y-up-to-z-up` rotates a local
 * Y-up model into the Z-up frame, (x, y, z) to (x, -z, y), and is refused when
 * the export keeps or assigns a CRS or the source format is Z-up by
 * specification (see `axisHandling.ts`).
 */
export type AxisHandling = 'preserve' | 'y-up-to-z-up';

/** The label of the control that sets `axisHandling: 'y-up-to-z-up'`. */
export const Y_UP_TO_Z_UP_OPT_IN = 'Rotate a local Y-up model to Z-up';
/** The hint shown under that control. */
export const Y_UP_TO_Z_UP_HINT =
  'For a PLY, OBJ or glTF model with no CRS whose up axis is Y: writes (x, y, z) as (x, -z, y) and records the rotation in the file. Unticked, coordinates are written as stored.';

/** Options that drive a single conversion. */
export interface ConvertOptions {
  /** The output format to write. */
  readonly format: ConvertFormat;
  /** When the export is written, stamped in a LAS header. Absent ⇒ left unset (0). */
  readonly createdAt?: Date | null;
  /** CRS handling. Defaults to `keep`. */
  readonly crsMode?: CrsMode;
  /**
   * Source EPSG typed for a `reproject`. It is read for a scan with no resolved
   * or detected code, and for one that has a code only with
   * {@link sourceEpsgReplaces}. Ignored for `keep` and `assign`.
   */
  readonly sourceEpsg?: number | null;
  /**
   * True when `sourceEpsg` stands in the place of the scan's own code, as in
   * the Export panel. Absent, it is a fallback, as in the batch converter.
   */
  readonly sourceEpsgReplaces?: boolean;
  /**
   * The RESOLVED source CRS from the CRS authority (CrsService), honouring any
   * user override. When provided it is authoritative: `cloud.metadata.crs` is
   * treated as source-declared provenance only and is NOT consulted for the
   * conversion's source CRS, so a rejected or local override can never resurrect
   * the file's declared CRS into the output or a reprojection (blocker #2D).
   * `undefined` = no resolver in play (the pure convert path), which falls back
   * to the detected metadata. A resolved value with a null `epsg` is a local /
   * code-less frame — honoured as "no CRS", never back-filled from metadata.
   * Carries the full resolved CRS (epsg, WKT, horizontal + vertical units and
   * datum, name), so the output's CRS record, `.prj` WKT and unit metadata all
   * describe the resolved CRS rather than mixing a resolved EPSG with the
   * declared WKT/units (blocker 2).
   */
  readonly resolvedSourceCrs?: CrsInfo | ResolvedCrs | null;
  /** Target EPSG for `assign` (the tag to write) and `reproject` (the destination). */
  readonly targetEpsg?: number | null;
  /**
   * ASCII precision (decimal places) for XYZ / ASC. Defaults to 3 (mm).
   */
  readonly asciiPrecision?: number;
  /**
   * When true, the classification channel is omitted from the output (written
   * as class 0). The honesty guard for a derived/heuristic classification the
   * user does not want to ship as if it were authoritative.
   */
  readonly omitClassification?: boolean;
  /**
   * Source-file digest and CRS origin. LAS writes them into the Text Area
   * Description VLR; XYZ and ASC as `#` comment lines.
   */
  readonly digests?: ExportDigests | null;
  /** Which part of the scan was written, e.g. a clip; added to the provenance lines. */
  readonly scopeNote?: string | null;
  /**
   * The cloud a scoped export's points were taken from (the scan before the
   * clip or filter), whose counts the written selection history states. Absent:
   * the converted cloud itself.
   */
  readonly scopeBasis?: SelectionCountsCloud | null;
  /**
   * Set when the cloud is the reduced display sample rather than the whole
   * source. Adds a "Display sample" provenance line and a `-sample` filename
   * suffix. Absent for a full-resolution export.
   */
  readonly displaySample?: DisplaySample | null;
  /**
   * "Point basis: full file (N points)" or "Point basis: display sample (...)".
   * Absent: derived from `displaySample`, or the whole cloud as the full file.
   */
  readonly pointBasis?: string | null;
  /**
   * Whether the classification was edited in the app (edit epoch above 0, or
   * codes not from the source). Absent: read from the cloud's own provenance.
   */
  readonly classesEdited?: boolean | null;
  /**
   * Points were reclassified by hand in this session: any edit of source
   * codes, or an edit since the last clear, derive or restore of cleared or
   * derived codes (`classesHandEdited` in app/pointExportRequest.ts). A LAS
   * records it in its class-origin declaration. Absent: source codes count as
   * edited when `classesEdited` is true; cleared and derived codes do not.
   */
  readonly classesHandEdited?: boolean;
  /**
   * Write LAS 1.2 even when classes above 31 wrap into its 5-bit field. Off by
   * default, and such a write is refused: each wrapped class lands on another
   * valid class (33 reads back as 1, 64 as 0), so the file reads back with no
   * error. LAS 1.4 keeps the full byte and needs no opt-in.
   */
  readonly allowLegacyClassWrap?: boolean;
  /**
   * Write LAS 1.2 even when a return number or number of returns is above 5.
   * Off by default, and such a write is refused: LAS 1.2 defines at most five
   * returns per pulse, so both fields are written clamped to 5 and return 6 of
   * 7 reads back as 5 of 5; the file records it. LAS 1.4 holds up to 15 and
   * needs no opt-in.
   */
  readonly allowLegacyReturnClamp?: boolean;
  /**
   * Write LAS 1.2 even when a scan angle beyond 90 degrees is clipped or a
   * scanner channel is dropped. Off by default, and such a write is refused.
   * It allows these two losses and no other. LAS 1.4 keeps both.
   */
  readonly allowLegacyAcquisitionLoss?: boolean;
  /**
   * Write LAS 1.2 even when a class number means something different there
   * than in the source (class 10 is Rail in LAS 1.4 and reserved in LAS 1.2).
   * Off by default, and such a write is refused. It allows this loss and no
   * other. LAS 1.4 keeps the meaning.
   */
  readonly allowLegacyClassReinterpretation?: boolean;
  /**
   * Write LAS 1.2 even when points carry the LAS 1.4 overlap flag, which LAS
   * 1.2 has no place for. Off by default, and such a write is refused. It
   * allows this loss and no other. LAS 1.4 keeps the flag.
   */
  readonly allowLegacyOverlapDrop?: boolean;
  /**
   * Write a copy that lacks source NIR, stored RGB precision or waveform
   * references. Off by default, and such a write is refused with the losses named.
   */
  readonly allowSpectralLoss?: boolean;
  /**
   * Source axis handling. Absent or `preserve`: the source coordinates are
   * written as stored, whatever the scan's shape or the viewer's orientation.
   * `y-up-to-z-up` is the explicit rotation for a local Y-up model.
   */
  readonly axisHandling?: AxisHandling;
  /**
   * Information-loss checks (`lossPolicy.ts`). Present: the report lists every
   * change as data, and the checks can withhold the file before its bytes are
   * made. Absent: neither happens. It never allows a loss the options above
   * refuse.
   */
  readonly lossPolicy?: LossPolicy | null;
}

/**
 * The label of the control that sets `allowLegacyClassWrap`. The LAS 1.2
 * refusal names the control by this text, so the two cannot drift apart. It
 * lives here rather than beside the refusal because the Export panel is in the
 * eager shell and the refusal's class tables are not.
 */
export const LEGACY_CLASS_WRAP_OPT_IN = 'Allow classes above 31 to wrap';

/** The label of the control that sets `allowLegacyReturnClamp`. */
export const LEGACY_RETURN_CLAMP_OPT_IN = 'Allow returns above 5 to be clamped';
/** The hint shown under that control. */
export const LEGACY_RETURN_CLAMP_HINT =
  'LAS 1.2 defines at most 5 returns per pulse, so return 6 of 7 is written as 5 of 5. Unticked, such a file is refused.';

/** The label of the control that sets `allowLegacyAcquisitionLoss`. */
export const LEGACY_ACQUISITION_LOSS_OPT_IN = 'Allow scan angles to clip and scanner channels to be dropped';
/** The hint shown under that control. */
export const LEGACY_ACQUISITION_LOSS_HINT =
  'LAS 1.2 keeps scan angles from -90 to 90 degrees and has no scanner channel. Unticked, a file that would lose either is refused.';

/** The label of the control that sets `allowLegacyClassReinterpretation`. */
export const LEGACY_CLASS_REINTERPRETATION_OPT_IN = 'Allow class numbers to change meaning';
/** The hint shown under that control. */
export const LEGACY_CLASS_REINTERPRETATION_HINT =
  'Some class numbers mean different things in LAS 1.4 and LAS 1.2, so class 10 (Rail) is read as reserved. Unticked, such a file is refused.';

/** The label of the control that sets `allowLegacyOverlapDrop`. */
export const LEGACY_OVERLAP_DROP_OPT_IN = 'Allow the overlap flag to be dropped';
/** The hint shown under that control. */
export const LEGACY_OVERLAP_DROP_HINT =
  'LAS 1.2 has no overlap flag. The base class is written and the flag is lost. Unticked, such a file is refused.';

/** A single produced output file, ready to download. */
export interface ConvertedFile {
  /** Suggested filename including extension. */
  readonly filename: string;
  /** MIME type for the download. */
  readonly mime: string;
  /** The file bytes (binary formats) or UTF-8 text encoded to bytes. */
  readonly bytes: Uint8Array;
  /** XYZ / ASC only: WKT for a `.prj` sidecar, when a definition is known. */
  readonly prj?: string;
}

/** Severity of a line in the conversion log. */
export type LogLevel = 'info' | 'warn' | 'error';

/** One entry in a conversion's log. */
export interface LogEntry {
  readonly level: LogLevel;
  readonly message: string;
}

/** The outcome of converting one input cloud. */
export interface ConvertReport {
  /** Source filename. */
  readonly source: string;
  /** Whether a file was produced. */
  readonly ok: boolean;
  /** Points written (0 on failure). */
  readonly pointCount: number;
  /** The CRS handling actually applied, described for the log. */
  readonly crsNote: string;
  /** The EPSG code the source coordinates were read in: null when the source has none, absent when it was not read. */
  readonly sourceEpsg?: number | null;
  /** Per-conversion log lines. */
  readonly log: ReadonlyArray<LogEntry>;
  /**
   * What the conversion translated, carried unchanged under a different
   * meaning, dropped, clipped or rounded. The log, the panels and the written
   * file's text area all come from this list.
   */
  readonly events?: ReadonlyArray<ConversionEvent>;
  /**
   * Every change with its field, count and certainty, when the request had a
   * `lossPolicy` and the conversion got as far as the write.
   */
  readonly losses?: ReadonlyArray<LossDetail>;
  /** Why the information-loss checks withheld the file; absent when they did not. */
  readonly withheld?: ReadonlyArray<LossBlock>;
  /** The provenance record inside the file had no room for every line; present with `losses`. */
  readonly recordTrimmed?: { readonly eventsOmitted: number };
  /** The file was only checked, as the request asked: nothing was written and nothing failed. */
  readonly checked?: true;
  /**
   * Machine-readable provenance of the coordinate transform, present only in
   * `reproject` mode (the sole mode that runs `reprojectGlobal`) and on every
   * reproject outcome — applied, approximate, or skipped. It carries the
   * transform's accuracy (`accuracyMetres`), datum families, and source epoch.
   * Previously the reproject path discarded this; keeping it lets a consumer
   * read the transform's honest accuracy without parsing the log prose, and
   * complements the caveat now embedded in the deliverable itself.
   */
  readonly provenance?: TransformProvenance | null;
}
