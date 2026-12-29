/**
 * src/geo/CoordinateTypes.ts
 *
 * Shared type contracts for the CRS + coordinate-conversion seam. Sits
 * one layer above the raw `CrsInfo` extracted by `src/io/crs.ts` and
 * carries the additional fields the rest of the platform needs:
 * confidence, source-of-truth, the optional user override, and a
 * stable shape the converter / inspector / report engine all key
 * against.
 *
 * Pure types — no DOM, no proj4. Runs unchanged in Node tests.
 */

import type { CrsInfo, CrsLinearUnit } from '../io/crs';
import { LOCAL_UNIT_NAMES } from './CrsOverrideStore';
import type { MercatorScaleVerdict } from './mercatorScale';
import { UNIT_FACTORS } from '../units/units';

// ─────────────────────────────────────────────────────────────────────────────
// CRS classification
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The coarse shape of a coordinate system. The viewer treats each
 * differently for measurement, display, and conversion purposes.
 *
 * `local` — the dataset has no CRS, coordinates are in arbitrary units
 *           (phone scans, raw scanner output). Cannot be reprojected.
 * `projected` — metric coordinates on a plane (UTM, state plane).
 *               Distances are trustworthy; conversion to lat/lon is
 *               well-defined.
 * `geographic` — lat/lon in degrees. Distances need projection to be
 *                metric-accurate; conversion to a projected CRS is
 *                well-defined.
 * `geocentric` — Earth-centred Cartesian X/Y/Z (EPSG:4978 and kin). The CRS
 *                identity is kept, but X/Y are not a ground plane and Z is
 *                not elevation, so every metric, terrain and elevation gate
 *                refuses it.
 * `unknown` — the CRS detector found no metadata.
 */
export type CrsKind = 'local' | 'projected' | 'geographic' | 'geocentric' | 'unknown';

/**
 * Where the CRS metadata came from. Surfaced in the Inspector so the
 * user can judge how much to trust the detection, and recorded in the
 * report's Methods appendix.
 *
 * `las-vlr` — LAS/LAZ georeference VLR (WKT or GeoTIFF).
 * `las-evlr` — the same record read from a LAS 1.4 extended VLR (EVLR).
 * `copc-meta` — COPC info VLR (LAS-VLR-equivalent on COPC files).
 * `ept-srs` — EPT manifest `srs.wkt` field.
 * `catalog-tile` — the frame a catalogue source's product specification
 *                   states, for a tile that carries no CRS record.
 * `e57-header`: the root `coordinateMetadata` declaration of an E57 file.
 * `user-override` — User explicitly chose a CRS in the override panel.
 * `format-specification`: the file declares no CRS, and its format
 *                           specification fixes the unit: glTF 2.0 and ASTM
 *                           E2807 (E57) give coordinates in metres. A local
 *                           frame in metres, with no georeference.
 * `column-names`: the file declares no CRS, and its x, y and z column names
 *                 all name one unit (`easting_m`, `x_usft`). A local frame
 *                 in that unit, with no georeference.
 * `default-assumption` — None of the above; the viewer is operating
 *                         on the documented default for the source
 *                         format (rare, last-resort path).
 */
export type CrsSource =
  | 'las-vlr'
  | 'las-evlr'
  | 'copc-meta'
  | 'ept-srs'
  // A 3D Tiles `region` bounding volume, which the spec fixes as EPSG:4979.
  // It is the only in-spec place a tileset states a frame; a box- or
  // sphere-bounded tileset declares none and must not be given one.
  | 'tileset-region'
  | 'catalog-tile'
  // The `# crs:` header comment of a point list OLV exported.
  | 'text-header'
  // The root `coordinateMetadata` declaration of an E57 file (ASTM E2807).
  | 'e57-header'
  | 'user-override'
  | 'format-specification'
  | 'column-names'
  | 'default-assumption';

/**
 * Confidence in the detected CRS. Drives the safety-warning text in
 * the Inspector and the visibility of the override prompt.
 *
 * `high` — VLR or manifest carried a complete WKT + EPSG code that
 *          parsed cleanly.
 * `medium` — Only one of (EPSG code, recognisable WKT name) was
 *            present; the other had to be inferred.
 * `low` — Metadata was incomplete or ambiguous (EPSG missing, WKT
 *         truncated, conflicting axes). The Inspector should prompt
 *         for confirmation before any conversion is performed.
 * `none` — No CRS metadata at all. `kind` will be `'unknown'`.
 */
export type CrsConfidence = 'high' | 'medium' | 'low' | 'none';

// ─────────────────────────────────────────────────────────────────────────────
// Resolved CRS — the shape the rest of the platform consumes
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A CRS, resolved against all available signals. This is the single
 * shape the inspector, point-inspector, report engine, session
 * encoder, and the converter all key against.
 *
 * Build one with `resolveCrs(detected, override?, formatHint?)` from
 * `CrsService.ts`. Consumers should NEVER assemble a `ResolvedCrs`
 * by hand — the rules for combining detection + override + format-
 * default belong in one place.
 */
export interface ResolvedCrs {
  readonly kind: CrsKind;
  /**
   * Human-readable label. For projected/geographic CRSs this is the
   * EPSG-derived name where available, otherwise the WKT name, with
   * `EPSG:<code>` as a last-resort fallback. For local datasets this
   * is `'Local coordinates (no CRS)'`.
   */
  readonly name: string;
  /**
   * EPSG code when known. Absent for local-coordinate datasets and
   * for datasets whose WKT didn't yield a recognisable EPSG.
   */
  readonly epsg?: number;
  readonly linearUnit: CrsLinearUnit;
  readonly linearUnitToMetres: number;
  readonly source: CrsSource;
  /** The catalogue assertion behind a `catalog-tile` source, e.g. "swisstopo LV95". */
  readonly assertedBy?: string;
  readonly confidence: CrsConfidence;
  /**
   * Whether the user has explicitly confirmed or overridden this CRS.
   * Drives the persistence layer (the override flag is round-tripped
   * via the session encoder) and the "override active" Inspector
   * warning.
   */
  readonly userConfirmed: boolean;
  /**
   * Original WKT if the source carried one. Kept so the Inspector
   * can offer a "show raw WKT" disclosure for users who need to
   * audit the detection.
   */
  readonly wkt?: string;
  /** Vertical (height) datum EPSG, when the source declares one. */
  readonly verticalEpsg?: number;
  /** See `CrsInfo.verticalEpsgFromName`: the file gives a vertical name and no code for it. */
  readonly verticalEpsgFromName?: true;
  /** Human label for the vertical datum (name or `EPSG:<code>`); undefined = unknown. */
  readonly verticalDatum?: string;
  /** See `CrsInfo.verticalGeoid`: the geoid model named beside the vertical datum. */
  readonly verticalGeoid?: string;
  /** See `CrsInfo.verticalReferenceConflict`: the vertical name and code state different references. */
  readonly verticalReferenceConflict?: string;
  /** Set when the vertical axis is declared DOWN (a depth axis). See `CrsInfo.verticalAxisDown`. */
  readonly verticalAxisDown?: boolean;
  /**
   * Horizontal geodetic datum name (e.g. "NAD83(2011)", "WGS 84", "ETRS89"),
   * resolved consistently across every path: a WKT-declared datum always wins,
   * the curated registry fills the gap by EPSG, and `undefined` is an honest
   * "unknown". The single source of truth so the inspector, reports, and
   * epoch-comparison never infer the datum three different ways.
   */
  readonly horizontalDatum?: string;
  /**
   * The declared name of a local / engineering CRS read from the source WKT.
   * Absent for the generic local case (`localCrs()`, a user's "local" choice).
   */
  readonly localFrameName?: string;
  /**
   * Z-axis unit conversion to metres, when the source declares a vertical unit
   * distinct from the horizontal one. Absent ⇒ use {@link linearUnitToMetres}
   * (the GeoTIFF default: vertical units follow the model's linear units).
   */
  readonly verticalUnitToMetres?: number;
  /**
   * Linear unit token of the Z axis, carried beside {@link verticalUnitToMetres}
   * when the source declared one. Independent of {@link linearUnit}: a metre
   * grid with NAVD88 heights in US survey feet keeps `'us-survey-foot'` here.
   */
  readonly verticalLinearUnit?: CrsLinearUnit;
  /** See `CrsInfo.linearUnitByFactor`: a valid non-named horizontal unit, converted by its factor. */
  readonly linearUnitByFactor?: true;
  /** See `CrsInfo.linearUnitNote`: why the horizontal unit reads as it does, or why it is withheld. */
  readonly linearUnitNote?: string;
  /** See `CrsInfo.projLinearUnitsKey`: the unit key of the file, for the code the file gives. */
  readonly projLinearUnitsKey?: CrsLinearUnit;
  /** See `CrsInfo.projLinearUnitsKeyMetres`: the size of that unit when it is neither metres nor feet. */
  readonly projLinearUnitsKeyMetres?: number;
  /** See `CrsInfo.mercatorScale`: the scale of a Mercator grid at the scan. */
  readonly mercatorScale?: MercatorScaleVerdict;
  /** With source `format-specification`: the format whose specification gives the metres. */
  readonly formatSpecification?: MetreFormatSpecification;
  /** With source `column-names`: the x, y and z column names that state the unit. */
  readonly unitColumns?: readonly string[];
}

/** The formats whose specification gives coordinates in metres. */
type MetreFormatSpecification = 'glTF' | 'E57';

/** Shown, without its full stop, for a file whose header records were not all read. */
export const CRS_RECORDS_NOT_READ = "The source file's header counts more records than could be read, so a coordinate system record may be missing unless that count is too high";

/**
 * The CRS of a glTF/GLB or E57 file that declares none: local coordinates in
 * metres, as the format specification states (glTF 2.0: "The units for all
 * linear distances are meters"; ASTM E2807 defines Cartesian coordinates in
 * metres). No code, no WKT and no georeference; the user can pick another.
 */
export function formatSpecificationCrs(format: MetreFormatSpecification): CrsInfo {
  return {
    source: 'format-specification',
    name: LOCAL_UNIT_NAMES.metre,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    // The specification fixes every axis, Z included, so heights are metres too.
    verticalLinearUnit: 'metre',
    verticalUnitToMetres: 1,
    isGeographic: false,
    localFrame: true,
    formatSpecification: format,
  };
}

/**
 * The CRS of a point list that declares none and whose x, y and z column names
 * all name one unit (`easting_m`, `x_usft`): local coordinates in that unit,
 * horizontal and vertical. No code and no georeference; no value is converted.
 */
export function columnNamesCrs(unit: 'metre' | 'us-survey-foot', columns: readonly [string, string, string]): CrsInfo {
  const toMetres = unit === 'metre' ? 1 : UNIT_FACTORS.M_PER_US_FT;
  return {
    source: 'column-names',
    name: LOCAL_UNIT_NAMES[unit],
    linearUnit: unit,
    linearUnitToMetres: toMetres,
    verticalLinearUnit: unit,
    verticalUnitToMetres: toMetres,
    isGeographic: false,
    localFrame: true,
    unitColumns: columns,
  };
}

/** The column names of a `column-names` CRS as words: `easting_m, northing_m and elevation_m`. */
export function unitColumnsWords(columns: readonly string[]): string {
  return columns.length < 2 ? columns.join('') : `${columns.slice(0, -1).join(', ')} and ${columns[columns.length - 1]}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Unit-integrity predicate — the single fail-closed gate
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Whether a CRS declares a REAL linear unit — the canonical fail-closed gate
 * every metric-claiming seam shares (measure tool, lasso density, streaming and
 * scan reports, full-cloud grade, epoch compare). A metre / foot / us-survey-
 * foot CRS is known, and so is a valid declared length the source names by
 * factor (`linearUnitByFactor`, e.g. centimetres); a null/undefined CRS, one
 * carrying `linearUnit: 'unknown'` with no declared factor (the inert
 * `linearUnitToMetres: 1` placeholder), or one with no `linearUnit`
 * field at all is NOT — so the caller withholds the "m" / "pts/m²" claim rather
 * than stamping raw source units as metres. The `!== undefined` arm keeps a
 * missing unit on the fail-closed side, matching the streaming-extent / scan-
 * report gates whose CRS type leaves `linearUnit` optional.
 *
 * Structurally typed so every CRS shape (ResolvedCrs, CrsInfo, metadata.crs)
 * passes without a cast. Pure — no DOM, no proj4, no three.
 */
export function isLinearUnitKnown(
  crs: { readonly linearUnit?: string; readonly linearUnitByFactor?: boolean; readonly linearUnitToMetres?: number } | null | undefined,
): boolean {
  const unit = crs?.linearUnit;
  if (unit === undefined) return false;
  if (unit !== 'unknown') return true;
  // A valid declared length that is not one of the named units (a centimetre
  // or kilometre grid): known by its own factor, never by the placeholder 1.
  const f = crs?.linearUnitToMetres;
  return crs?.linearUnitByFactor === true && f !== undefined && Number.isFinite(f) && f > 0;
}

/**
 * Whether `v` is a whole number in the EPSG code range 1024 to 99999, the
 * range the WKT reader accepts an authority code from (`io/crs.ts`). Codes
 * outside it name no EPSG CRS, so a CRS record carrying one is not applied.
 */
export function isEpsgCodeInRange(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1024 && v <= 99999;
}

// ─────────────────────────────────────────────────────────────────────────────
// Point shapes — every coordinate the platform talks about
// ─────────────────────────────────────────────────────────────────────────────

/** A 3-D point. The semantics depend on which space it's in. */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A geographic point — degrees + elevation in metres. */
export interface GeographicPoint {
  readonly lat: number;
  readonly lon: number;
  /** Elevation in metres. Optional because not every conversion produces one. */
  readonly elevation?: number;
}

/** A 3-D AABB. Same x/y/z semantics as the points it bounds. */
export interface Bounds3 {
  readonly min: Vec3;
  readonly max: Vec3;
}

// ─────────────────────────────────────────────────────────────────────────────
// Bridges — how to bring an existing CrsInfo into the ResolvedCrs world
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Translate the existing `CrsInfo` (LAS/LAZ-flavored, extracted by
 * `src/io/crs.ts`) into a `ResolvedCrs`. The conversion is
 * mechanical — no inference, no override, no confidence-mixing.
 * Higher layers (`CrsService.ts`) combine multiple sources and
 * decide the final confidence.
 *
 * Returns `null` when `info` is `undefined` so callers can chain it
 * without a guard.
 */
export function resolvedFromCrsInfo(
  info: CrsInfo | undefined,
  source: CrsSource,
): ResolvedCrs | null {
  if (!info) return null;
  let kind: CrsKind = info.isGeographic ? 'geographic' : 'projected';
  if (info.geocentric) kind = 'geocentric';
  if (info.localFrame) kind = 'local';
  if (info.horizontalUnresolved) kind = 'unknown';
  // Confidence: EPSG + WKT = high, EPSG OR a recognisable name = medium.
  // The CrsInfo always has a `name`, so the discriminator is EPSG.
  // A unit a format specification gives is stated, not read from the file,
  // and a writer can break the specification: medium, not high.
  let confidence: CrsConfidence;
  if (info.formatSpecification || info.unitColumns || info.source === 'text-header') {
    confidence = 'medium';
  } else if (typeof info.epsg === 'number' && info.wkt) {
    confidence = 'high';
  } else if (typeof info.epsg === 'number' || info.name.startsWith('EPSG:')) {
    confidence = 'medium';
  } else {
    confidence = 'low';
  }
  return {
    kind,
    name: info.name,
    epsg: info.epsg,
    linearUnit: info.linearUnit,
    linearUnitToMetres: info.linearUnitToMetres,
    ...(info.linearUnitByFactor ? { linearUnitByFactor: true as const } : {}),
    ...(info.linearUnitNote ? { linearUnitNote: info.linearUnitNote } : {}),
    ...(info.projLinearUnitsKey ? { projLinearUnitsKey: info.projLinearUnitsKey } : {}),
    ...(info.projLinearUnitsKeyMetres ? { projLinearUnitsKeyMetres: info.projLinearUnitsKeyMetres } : {}),
    ...(info.mercatorScale ? { mercatorScale: info.mercatorScale } : {}),
    // A LAS CRS read from an EVLR is labelled as such, not as a header VLR,
    // and a catalogue assertion as the catalogue's, not the file's. An E57
    // declaration and a point list comment are named as such, not as a VLR.
    source: info.formatSpecification ? 'format-specification' : info.unitColumns ? 'column-names' : info.catalogue ? 'catalog-tile' : info.textHeader ? 'text-header' : info.e57Header ? 'e57-header' : source === 'las-vlr' && info.record === 'evlr' ? 'las-evlr' : source,
    assertedBy: info.catalogue,
    confidence,
    userConfirmed: false,
    wkt: info.wkt,
    verticalEpsg: info.verticalEpsg,
    ...(info.verticalEpsgFromName ? { verticalEpsgFromName: true as const } : {}),
    verticalDatum: info.verticalDatum,
    ...(info.verticalGeoid ? { verticalGeoid: info.verticalGeoid } : {}),
    ...(info.verticalReferenceConflict ? { verticalReferenceConflict: info.verticalReferenceConflict } : {}),
    verticalUnitToMetres: info.verticalUnitToMetres,
    ...(info.verticalLinearUnit !== undefined ? { verticalLinearUnit: info.verticalLinearUnit } : {}),
    ...(info.verticalAxisDown ? { verticalAxisDown: true } : {}),
    // The WKT-declared datum (realization-preserving). CrsService fills the
    // registry fallback by EPSG when this is absent — kept out of here to avoid
    // a CoordinateTypes → CrsRegistry import cycle.
    horizontalDatum: info.horizontalDatum,
    // A frame a format specification states is not a named frame: two phone
    // scans in it are not thereby in one frame.
    // Nor is a unit the column names or a point list header state.
    ...(info.localFrame && !info.formatSpecification && !info.unitColumns && info.source !== 'text-header' ? { localFrameName: info.name } : {}),
    ...(info.formatSpecification ? { formatSpecification: info.formatSpecification } : {}),
    ...(info.unitColumns ? { unitColumns: info.unitColumns } : {}),
  };
}

/**
 * The comparison key for a named local / engineering frame. Names are compared
 * case-insensitively with whitespace collapsed. A shared key is never proof of
 * a shared frame; a different key is proof of a different one.
 */
export function localFrameKey(name: string): string {
  return `local:${name.trim().replace(/\s+/g, ' ').toLowerCase()}`;
}

/**
 * A `ResolvedCrs` for the explicit local-coordinates case. Returned
 * for phone scans, raw scanner output, and any dataset that
 * deliberately has no CRS.
 */
export function localCrs(): ResolvedCrs {
  return {
    kind: 'local',
    name: 'Local coordinates (no CRS)',
    linearUnit: 'unknown',
    linearUnitToMetres: 1,
    source: 'default-assumption',
    confidence: 'high', // we're explicitly saying "this has no CRS"
    userConfirmed: false,
  };
}

/**
 * A `ResolvedCrs` for the explicit unknown case. Returned when no
 * detection signal was available and no user override is in place.
 * Distinct from `localCrs()`: this is "we don't know yet", while
 * `localCrs()` is "we explicitly have no CRS".
 */
export function unknownCrs(): ResolvedCrs {
  return {
    kind: 'unknown',
    name: 'CRS unknown',
    linearUnit: 'unknown',
    linearUnitToMetres: 1,
    source: 'default-assumption',
    confidence: 'none',
    userConfirmed: false,
  };
}
