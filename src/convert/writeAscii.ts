/**
 * writeAscii.ts — XYZ and ASC text writers for the converter.
 *
 * Both write global coordinates one point per line. XYZ stays
 * round-trippable with the existing `loadXyz` reader (3 or 6 columns: x y z
 * and optional r g b). ASC writes x y z plus intensity when present, with a
 * short comment header that records the CRS so the georeference travels with
 * the file even though ASCII has no formal CRS slot. `loadXyz` reads that
 * header back: the `# crs:` and `# vertical-crs:` codes, the
 * `# horizontal-unit:` and `# vertical-unit:` lines (see `src/io/textVerticalUnit.ts`), the `# columns:`
 * list that places the intensity, and the `# colour: 0-255` line that marks
 * XYZ colour as whole byte values.
 *
 * Pure data — no DOM.
 */

import type { GlobalPoints } from './globalPoints';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID } from '../model/PointCloud';
import { singleLine } from '../export/safeText';
import { StringLineSink, Utf8ChunkSink, type LineSink } from '../io/textChunks';
import { DEPTH_AXIS_LINE, horizontalUnitComment, verticalUnitComment } from '../io/textVerticalUnit';
import { metresPerLinearUnit } from '../io/crs';
import { localUnitOf, ownName, type SourceCrs } from './crsStatement';
import { statesDepthAxis } from './crsRecord';
import { isWithheld, withheldCount } from '../science/withheldPolicy';
import { ownCodeUnitConflict } from './epsgUnitConflict';
import { isLocalLinearUnit, type LocalLinearUnit } from '../geo/CrsOverrideStore';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { spatialContextFrom, verticalMetresPerUnit } from '../geo/SpatialContext';
import { knownVerticalCrs } from '../geo/height';

function fmt(v: number, precision: number): string {
  return v.toFixed(precision);
}

/**
 * Decimals for the HORIZONTAL axes. Three is millimetres in a projected CRS and
 * about 110 m in a geographic one, so a reprojected WGS84 export was snapping
 * every point to a lattice roughly 55 m across. Seven decimals is ~1.1 cm at the
 * equator, the survey convention — and the same rule `src/io/exporters.ts` and
 * `src/convert/writeLas.ts` already apply. Z is unaffected: a height is a linear unit even
 * when the horizontal frame is degrees.
 */
function horizontalPrecision(precision: number, geographic?: boolean): number {
  // max, not a swap: a caller asking for MORE decimals must not be reduced.
  return geographic === true ? Math.max(precision, 7) : precision;
}

/**
 * The `# datum-transform:` header comment an APPROXIMATE reproject stamps into
 * an ASCII file, or null when there is nothing to disclose. Mirrors the LAS
 * Text Area Description VLR: a degenerate/identity datum leg is proj4's honest
 * best-effort, but the metres-to-tens-of-metres approximation must ride WITH
 * the coordinates, not stay in the UI report. The caller supplies the full
 * note (e.g. `APPROXIMATE — …`); ASCII text is UTF-8, so its glyphs are kept
 * verbatim (unlike the 7-bit LAS VLR).
 */
function datumTransformComment(note: string | null | undefined): string | null {
  const t = note?.trim();
  return t ? `# datum-transform: ${singleLine(t)}` : null;
}

/**
 * The `# crs:` comment both ASCII writers put in their header. It names the
 * CRS only; whether the coordinates changed is said by the conversion-event
 * lines that follow (an explicit axis rotation records one).
 */
export function crsComment(epsg: number | null | undefined, crsName: string | null | undefined): string {
  if (epsg != null) return `# crs: EPSG:${epsg}`;
  if (crsName) return `# crs: ${singleLine(crsName)}`;
  return '# crs: none recorded';
}

/**
 * The `# vertical-crs:` comment, or null with no code. Written only for a code
 * whose unit is the unit the heights are in, so a reader can take it as stated.
 */
function verticalCrsComment(verticalEpsg: number | null | undefined): string | null {
  return verticalEpsg != null ? `# vertical-crs: EPSG:${verticalEpsg}` : null;
}

/** The `# horizontal-unit:` comment for local x and y, or null when a code states the system or no unit is known. */
function horizontalComment(epsg: number | null | undefined, unit: LocalLinearUnit | null | undefined): string | null {
  return epsg == null && unit != null ? horizontalUnitComment(metresPerLinearUnit(unit)) : null;
}

/** The CRS facts an OLV XYZ header states. */
export type XyzCrs = {
  readonly epsg?: number | null;
  readonly crsName?: string | null;
  /** The unit of x and y in a local frame, or under a code that is not written. Not written beside a code. */
  readonly localUnit?: LocalLinearUnit | null;
  readonly verticalEpsg?: number | null;
  /** Metres per unit of the heights when the source declares their unit; see {@link AscOptions.verticalUnitToMetres}. */
  readonly verticalUnitToMetres?: number | null;
  /** True when that unit was assumed from the source horizontal unit, not declared. */
  readonly verticalUnitAssumed?: boolean;
  /** True when z is a depth, positive down: the `# vertical-axis: down` line says so. */
  readonly verticalAxisDown?: boolean;
  /** True when x and y are longitude and latitude and no code says so: the `# columns:` line names them. */
  readonly degreeAxes?: boolean;
};

/**
 * The machine-readable header of an OLV XYZ file: the product line, the
 * `# crs:` line, and the `# horizontal-unit:`, `# vertical-crs:`,
 * `# vertical-unit:` and `# vertical-axis:` lines when known. `loadXyz` reads the CRS back only under the product line.
 */
export function xyzCrsHeaderLines(crs: XyzCrs): string[] {
  const lines = ['# OpenLiDARViewer XYZ export', crsComment(crs.epsg, crs.crsName)];
  const horizontal = horizontalComment(crs.epsg, crs.localUnit);
  if (horizontal) lines.push(horizontal);
  const vertical = verticalCrsComment(crs.verticalEpsg);
  if (vertical) lines.push(vertical);
  const unit = verticalUnitComment(crs.verticalUnitToMetres, crs.verticalUnitAssumed === true);
  if (unit) lines.push(unit);
  if (crs.verticalAxisDown) lines.push(DEPTH_AXIS_LINE);
  return lines;
}

/**
 * What the header states when x and y are in another unit than their code, or
 * null when the two agree. A reader takes the values in the unit of any code it
 * finds, so the header holds no code in a form it would read. It gives the name
 * of the system or, without a name, the code and both units in words. The unit
 * has its own line when the scan is measured in it. A unit that only a unit key
 * gives is not used for measurements and gets no line here.
 */
export function headerWithoutCode(crs: SourceCrs | null | undefined): Pick<XyzCrs, 'epsg' | 'crsName' | 'localUnit'> | null {
  const conflict = ownCodeUnitConflict(crs);
  if (crs == null || conflict === null) return null;
  return { epsg: null, crsName: ownName(crs) ?? conflict.replace(/\.$/, ''), localUnit: isLocalLinearUnit(crs.linearUnit) ? crs.linearUnit : null };
}

/**
 * The {@link XyzCrs} for a source CRS whose coordinates are written as they
 * are. The vertical code is written only when the code's own unit is the unit
 * the heights are in, and only beside a horizontal code. The height unit line
 * is written only when the source declares the unit: a unit borrowed from the
 * horizontal one stays unwritten, so the reopened file says it is assumed. A
 * CRS that is unknown or local with no name gives `none recorded`, with the unit
 * of a local frame on its own line. {@link headerWithoutCode} says when a code
 * is left out.
 */
export function xyzCrsOf(crs: ResolvedCrs | null | undefined): XyzCrs {
  if (!crs) return { epsg: null, crsName: null };
  const ctx = spatialContextFrom(crs);
  const known = ctx.kind === 'projected' || ctx.isGeographic || ctx.kind === 'geocentric';
  const epsg = known ? crs.epsg ?? null : null;
  const crsName = epsg != null ? null : known ? crs.name : crs.localFrameName ?? null;
  const vCode = epsg != null ? crs.verticalEpsg : undefined;
  const vCodeUnit = knownVerticalCrs(vCode)?.metresPerUnit;
  const zUnit = verticalMetresPerUnit(ctx, 'horizontal-when-known');
  const verticalEpsg = vCode != null && vCodeUnit !== undefined && zUnit !== undefined && Math.abs(vCodeUnit - zUnit) < 1e-12 ? vCode : null;
  const verticalUnitToMetres = ctx.verticalScaleState === 'invalid' ? Number.NaN : verticalMetresPerUnit(ctx, 'none') ?? null;
  return { epsg, crsName, localUnit: localUnitOf(crs), verticalEpsg, verticalUnitToMetres, ...(statesDepthAxis(crs, verticalEpsg) ? { verticalAxisDown: true } : {}), ...headerWithoutCode(crs) };
}

/** Emit the XYZ file, one line at a time, to `sink`. The single place its rows are formatted. */
/** The flags of the points when one of them is Withheld, which the `withheld` column then marks 1 and the others 0. */
function withheldFlags(g: GlobalPoints): ArrayLike<number> | null {
  const flags = g.classificationFlags;
  return flags && flags.length >= g.count && withheldCount(flags.subarray(0, g.count)) > 0 ? flags : null;
}

function emitXyz(
  sink: LineSink,
  g: GlobalPoints,
  precision: number,
  geographic: boolean | undefined,
  datumNote: string | null | undefined,
  provenance: readonly string[] | null | undefined,
  crs: XyzCrs | undefined,
): void {
  if (crs) for (const l of xyzCrsHeaderLines(crs)) sink.line(l);
  const note = datumTransformComment(datumNote);
  if (note) sink.line(note);
  for (const l of provenance ?? []) sink.line(`# ${singleLine(l)}`);
  const c = g.colors;
  // Colour is written as whole 0-255 values. Saying so keeps a file whose
  // values are all 0 or 1 from being read back as 0-1 colour.
  if (c) sink.line('# colour: 0-255');
  const flags = withheldFlags(g);
  if (crs?.degreeAxes || flags) sink.line(`# columns: ${crs?.degreeAxes ? 'lon lat' : 'x y'} z${c ? ' r g b' : ''}${flags ? ' withheld' : ''}`);
  const h = horizontalPrecision(precision, geographic);
  for (let i = 0; i < g.count; i++) {
    const base = `${fmt(g.x[i], h)} ${fmt(g.y[i], h)} ${fmt(g.z[i], precision)}`;
    const mark = flags ? ` ${isWithheld(flags[i]!) ? 1 : 0}` : '';
    if (c) {
      // A colour the source flags invalid is unavailable, not a measured value.
      sink.line(g.attributeInvalid && (g.attributeInvalid[i] & ATTR_COLOUR_INVALID) !== 0
        ? `${base} nan nan nan${mark}`
        : `${base} ${c[i * 3]} ${c[i * 3 + 1]} ${c[i * 3 + 2]}${mark}`);
    } else {
      sink.line(base + mark);
    }
  }
}

/**
 * Write space-delimited `x y z` (+ `r g b` when the cloud has colour). A
 * non-empty `datumNote` prepends a `# datum-transform:` comment; `loadXyz`
 * skips `#` lines, so the note never corrupts the point list. When `crs` is
 * given, a product line and a `# crs:` line open the file. Every line, the
 * last included, ends in a newline; nothing written is an empty string.
 */
export function writeXyz(
  g: GlobalPoints,
  precision = 3,
  geographic?: boolean,
  datumNote?: string | null,
  provenance?: readonly string[] | null,
  crs?: XyzCrs,
): string {
  const sink = new StringLineSink();
  emitXyz(sink, g, precision, geographic, datumNote, provenance, crs);
  return sink.text();
}

/** {@link writeXyz} as UTF-8 byte chunks, so a large cloud never builds one huge string. */
export function writeXyzBytes(
  g: GlobalPoints,
  precision = 3,
  geographic?: boolean,
  datumNote?: string | null,
  provenance?: readonly string[] | null,
  crs?: XyzCrs,
  chunkChars?: number,
): Uint8Array {
  const sink = new Utf8ChunkSink(chunkChars);
  emitXyz(sink, g, precision, geographic, datumNote, provenance, crs);
  return sink.bytes();
}

export interface AscOptions {
  /** The intensity written is a display mapping, not a measurement. */
  normalisedIntensity?: boolean;
  precision?: number;
  crsName?: string | null;
  epsg?: number | null;
  /** The unit of x and y in a local frame, written as a `# horizontal-unit:` line when there is no code. */
  localUnit?: LocalLinearUnit | null;
  /** Vertical CRS code of the heights, written as a `# vertical-crs:` comment. */
  verticalEpsg?: number | null;
  /**
   * Metres per unit of the heights, only when the source declares their unit
   * (with or without a vertical CRS), written as a `# vertical-unit:` line.
   * Null or absent: no unit was declared, and no line is written. Not finite
   * and positive: a declared unit that cannot be read, and the line says so.
   */
  verticalUnitToMetres?: number | null;
  /** True when that unit was assumed from the source horizontal unit, not declared. */
  verticalUnitAssumed?: boolean;
  /** See {@link XyzCrs.verticalAxisDown}. */
  verticalAxisDown?: boolean;
  /** True when the output frame is geographic (lon/lat degrees). */
  geographic?: boolean;
  /**
   * Full APPROXIMATE-datum note (e.g. `APPROXIMATE — …`) for a reproject whose
   * datum leg is only best-effort. Emitted as a `# datum-transform:` comment
   * beside the `# crs:` line; absent/empty ⇒ no line (the exact path stays
   * byte-clean).
   */
  datumNote?: string | null;
  /** See {@link XyzCrs.degreeAxes}. */
  degreeAxes?: boolean;
  /** Provenance lines (software, source file and SHA-256, CRS origin, point basis, class edits), each written as a `#` comment. */
  provenance?: readonly string[] | null;
}

/** Emit the ASC file, one line at a time, to `sink`. The single place its rows are formatted. */
function emitAsc(sink: LineSink, g: GlobalPoints, opts: AscOptions): void {
  const precision = opts.precision ?? 3;
  const h = horizontalPrecision(precision, opts.geographic);
  const hasI = g.intensity != null;
  sink.line('# OpenLiDARViewer ASC export');
  sink.line(crsComment(opts.epsg, opts.crsName));
  const unitOfXY = horizontalComment(opts.epsg, opts.localUnit);
  if (unitOfXY) sink.line(unitOfXY);
  const verticalComment = verticalCrsComment(opts.verticalEpsg);
  if (verticalComment) sink.line(verticalComment);
  const unitComment = verticalUnitComment(opts.verticalUnitToMetres, opts.verticalUnitAssumed === true);
  if (unitComment) sink.line(unitComment);
  if (opts.verticalAxisDown) sink.line(DEPTH_AXIS_LINE);
  const datumComment = datumTransformComment(opts.datumNote);
  if (datumComment) sink.line(datumComment);
  for (const l of opts.provenance ?? []) sink.line(`# ${singleLine(l)}`);

  const it = g.intensity;
  // The measured values, when the 16-bit store changes one; written in the
  // shortest form that reads back as the same number.
  const measured = it && g.sourceIntensity && g.sourceIntensity.length >= g.count ? g.sourceIntensity : undefined;
  const flags = withheldFlags(g);
  const field = opts.normalisedIntensity ? ' intensity_normalised' : ' intensity';
  sink.line(`# columns: ${opts.degreeAxes ? 'lon lat' : 'x y'} z${hasI ? field : ''}${flags ? ' withheld' : ''}`);
  for (let i = 0; i < g.count; i++) {
    const base = `${fmt(g.x[i], h)} ${fmt(g.y[i], h)} ${fmt(g.z[i], precision)}`;
    const mark = flags ? ` ${isWithheld(flags[i]!) ? 1 : 0}` : '';
    if (!it) {
      sink.line(base + mark);
      continue;
    }
    const missing = (g.attributeInvalid && (g.attributeInvalid[i] & ATTR_INTENSITY_INVALID) !== 0) || (measured && !Number.isFinite(measured[i]));
    sink.line(`${base} ${missing ? 'nan' : measured ? String(measured[i]) : it[i]}${mark}`);
  }
}

/**
 * Write ASC: a `# crs:` / `# columns:` comment header, then `x y z`
 * (+ `intensity` when present). The header lets a reader recover the CRS that
 * ASCII otherwise can't carry.
 */
export function writeAsc(g: GlobalPoints, opts: AscOptions = {}): string {
  const sink = new StringLineSink();
  emitAsc(sink, g, opts);
  return sink.text();
}

/** {@link writeAsc} as UTF-8 byte chunks, so a large cloud never builds one huge string. */
export function writeAscBytes(g: GlobalPoints, opts: AscOptions = {}, chunkChars?: number): Uint8Array {
  const sink = new Utf8ChunkSink(chunkChars);
  emitAsc(sink, g, opts);
  return sink.bytes();
}
