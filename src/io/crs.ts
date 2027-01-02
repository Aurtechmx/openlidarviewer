/**
 * crs.ts
 *
 * Coordinate Reference System detection from LAS / LAZ / COPC variable-length
 * records (VLRs). Two on-disk encodings are supported, matching the LAS
 * specification:
 *
 *   1. OGC WKT (LAS 1.4 default and best for modern files) — VLR with
 *      User ID `LASF_Projection`, record ID 2112 (Coordinate System WKT).
 *      Payload is null-terminated ASCII. Record ID 2111 (Math Transform WKT)
 *      is a distinct, optional supplemental transform, NOT a coordinate
 *      system, and is never used as one here.
 *
 *   2. GeoTIFF tags (LAS 1.0–1.3, also LAS 1.4 when the global-encoding
 *      WKT bit is clear) — three VLRs:
 *        • 34735 GeoKeyDirectoryTag — uint16 array of geokey entries
 *        • 34736 GeoDoubleParamsTag — float64 array (referenced by keys)
 *        • 34737 GeoAsciiParamsTag  — ASCII chars (referenced by keys)
 *
 * Pure parser — no DOM, no three.js, no network. Operates on an ArrayBuffer
 * slice of the LAS file starting at the public header. Returns `null` when
 * no recognisable CRS VLR is present (a common case for older field exports
 * and raw drone captures).
 *
 * Research-grade scope (lazy chunk): extract a HUMAN-READABLE name, an EPSG
 * code when one can be regex-matched from the WKT, and the LINEAR UNIT
 * (metre / international foot / US survey foot) so measurements honour the
 * source datum. Reprojection between CRSs is explicitly out of scope —
 * users that need WGS84 conversion can use a downstream tool (proj4, GDAL).
 */

import {
  collectWktNodes,
  parseWkt,
  wktChildNodes,
  wktFirstNumber,
  wktNodeName,
  type WktNode,
} from './wktParser';
import { getCrsEntry } from '../geo/CrsRegistry';
import { epsgCrsKind } from '../convert/epsg';
import { isVerticalReferenceCode, knownVerticalCrs, nameContradictsCode, resolveVerticalEpsg, sameDatumVariantInUnit, saysMoreThanCode, verticalCodeOfName, verticalDatumFamily, verticalReferenceFromDatum } from '../geo/height';
import { geoidModelIn } from '../geo/verticalNames';
import type { MercatorDefinition, MercatorScaleVerdict } from '../geo/mercatorScale';
import { geoKeyDouble, mercatorOfGeoKeys, type GeoKeyEntry } from './geoKeyMercator';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

/** The linear unit a CRS measures coordinates in. */
export type CrsLinearUnit = 'metre' | 'foot' | 'us-survey-foot' | 'unknown';

/** GeoTIFF ProjLinearUnitsGeoKey codes — the standard linear-unit catalogue. */
const GEOTIFF_LINEAR_UNITS: Readonly<Record<number, CrsLinearUnit>> = {
  9001: 'metre',
  9002: 'foot',
  9003: 'us-survey-foot',
};

/** Metres in the other EPSG units of length, by code, to ten digits: they name a unit and convert no coordinate. */
const EPSG_LENGTHS: Readonly<Record<number, number>> = {
  // Millimetre, centimetre, kilometre and German legal metre.
  1025: 0.001, 1033: 0.01, 9036: 1000, 9031: 1.0000135965,
  // Fathom, nautical mile, statute mile, yard, chain and link.
  9014: 1.8288, 9030: 1852, 9093: 1609.344, 9096: 0.9144, 9097: 20.1168, 9098: 0.201168,
  // US survey chain, link and mile.
  9033: 20.11684023, 9034: 0.2011684023, 9035: 1609.347219,
  // Clarke's foot, yard, chain and link, and the Gold Coast foot.
  9005: 0.3047972654, 9037: 0.9143917962, 9038: 20.11661952, 9039: 0.2011661952, 9094: 0.3047997102,
  // British yard, foot, chain and link of Sears 1922, and the same truncated.
  9040: 0.9143984146, 9041: 0.3047994715, 9042: 20.11676512, 9043: 0.2011676512,
  9099: 0.914398, 9300: 0.3047993333, 9301: 20.116756, 9302: 0.20116756,
  // The same of Benoit 1895 A and B, and the British foot of 1865 and 1936.
  9050: 0.9143992, 9051: 0.3047997333, 9052: 20.1167824, 9053: 0.201167824,
  9060: 0.9143992043, 9061: 0.3047997348, 9062: 20.11678249, 9063: 0.2011678249,
  9070: 0.3048008333, 9095: 0.3048007491,
  // Indian foot and yard, and those of 1937, 1962 and 1975.
  9080: 0.3047995102, 9081: 0.30479841, 9082: 0.3047996, 9083: 0.3047995,
  9084: 0.9143985307, 9085: 0.91439523, 9086: 0.9143988, 9087: 0.9143985,
};

/** What we extract from the VLRs. All fields optional — a header may carry one and not others. */
export interface CrsInfo {
  /** Where the metadata came from — diagnostic, surfaced in the Scan Report. */
  readonly source: 'wkt' | 'geotiff' | 'epsg' | 'format-specification' | 'column-names' | 'text-header';
  /** Raw WKT string (when source is `wkt`) — kept so the UI can show it on request. */
  readonly wkt?: string;
  /** Best-effort human label, e.g. "WGS 84 / UTM zone 12N" or "EPSG:32612". */
  readonly name: string;
  /** EPSG code if one was regex-matched from the WKT or read directly from a GeoTIFF key. */
  readonly epsg?: number;
  /** Linear unit of the X / Y axes. Drives measurement-tool unit conversion. */
  readonly linearUnit: CrsLinearUnit;
  /** Linear-unit conversion to metres. 1 for metres, 0.3048 for international foot, etc. */
  readonly linearUnitToMetres: number;
  /**
   * Set when the horizontal unit is a valid length that is not metre, foot or
   * US survey foot (a centimetre, kilometre or yard grid): `linearUnit` is then
   * 'unknown' and `linearUnitToMetres` is the factor the source declares, which
   * converts every horizontal figure. Absent for a named unit, and for an
   * unknown one whose `linearUnitToMetres` is only the inert placeholder 1.
   */
  readonly linearUnitByFactor?: true;
  /**
   * Why the horizontal unit reads as it does, or why it is withheld. Set when
   * the unit's name disagrees with its factor, or is not one of the named
   * units; and when GeoKeys contradict the CRS code: a ProjLinearUnitsGeoKey
   * (3076) that names another unit than the EPSG code defines, or a
   * ProjectedCRSGeoKey (3072) holding a code the EPSG table says is not
   * projected. In those two cases `linearUnit` is 'unknown' with the
   * placeholder factor 1, so metric claims are withheld. The Inspector shows
   * the note.
   */
  readonly linearUnitNote?: string;
  /**
   * The unit GeoTIFF ProjLinearUnitsGeoKey (3076) declares, as the file states
   * it ('unknown' for one that is not metres, feet or US survey feet); absent
   * when the file has no 3076. Kept apart from `linearUnit`, and from
   * GeogLinearUnitsGeoKey (2052), so a CRS chosen for the file's code can be
   * checked against the unit key the file carries.
   */
  readonly projLinearUnitsKey?: CrsLinearUnit;
  /**
   * Metres in the unit of that key when it is another length than those three:
   * by its EPSG code, or by the size a unit of the file's own has in
   * ProjLinearUnitSizeGeoKey (3077). Absent when the key gives no size.
   */
  readonly projLinearUnitsKeyMetres?: number;
  /**
   * Set when the file declares no CRS and its format specification gives the
   * unit: local coordinates in metres (see `formatSpecificationCrs`). Not a
   * georeference, and not a named local frame.
   */
  readonly formatSpecification?: 'glTF' | 'E57';
  /**
   * Set when a point list declares no CRS and its x, y and z column names all
   * name one unit (`easting_m`, `x_usft`): the names, in column order of x, y
   * and z. Not a georeference, and not a named local frame.
   */
  readonly unitColumns?: readonly string[];
  /**
   * Whether the grid scale of a normal Mercator is within 1% of true scale at
   * the scan (`geo/mercatorScale.ts`). 'unchecked' until a position is known,
   * and where the file's GeoKeys state one that cannot be read.
   */
  readonly mercatorScale?: MercatorScaleVerdict;
  /** The normal Mercator the GeoKeys of a CRS with no projected code define. */
  readonly geoKeyMercator?: MercatorDefinition;
  /** Whether the CRS is geographic (lat/lon in degrees) vs projected (metres on a plane). */
  readonly isGeographic: boolean;
  /**
   * Vertical (height) datum EPSG code when the file declares one — e.g. 5703
   * (NAVD88), 5701 (ODN), 3855 (EGM2008). Absent when the source carries only
   * a horizontal CRS, which is the common case for raw captures.
   */
  readonly verticalEpsg?: number;
  /**
   * Set when a WKT names a vertical CRS and gives no EPSG code for it, so
   * {@link verticalEpsg} was read from the name. That match can be loose
   * ("NAVD88 surface model" reads as 5703), and then it does not show on its
   * own that two files share a datum.
   */
  readonly verticalEpsgFromName?: true;
  /**
   * Human label for the vertical datum (a known name, or `EPSG:<code>`).
   * `undefined` means the elevation datum is unknown — the terrain tools
   * surface that honestly rather than assuming one.
   */
  readonly verticalDatum?: string;
  /**
   * The geoid model the source names beside its vertical datum ("Geoid12B",
   * "AUSGeoid2020"), from the WKT name, a single WKT2 GEOIDMODEL, or the
   * GeoTIFF citation text.
   * Two NAVD88 files on different geoid models differ by up to decimetres.
   */
  readonly verticalGeoid?: string;
  /**
   * Set when a vertical CRS carries a name (a WKT name or a GeoTIFF citation)
   * and an EPSG code that state different references. This says what the name
   * and the code are, and a comparison of heights is refused. A vertical CRS
   * code is the one reported in {@link verticalEpsg}.
   */
  readonly verticalReferenceConflict?: string;
  /**
   * Linear unit of the Z (height) axis when the source declares one separately
   * — e.g. NAVD88 height in US survey feet over a state-plane grid in feet, or a
   * metre vertical CRS over a foot horizontal grid. Absent when the file gives
   * no vertical unit; callers then fall back to the horizontal `linearUnit`
   * (the GeoTIFF default: vertical units follow the model's linear units).
   */
  readonly verticalLinearUnit?: CrsLinearUnit;
  /**
   * Z-unit conversion to metres as the source declares it (1 metre, 0.3048
   * foot, 0.01 centimetre, 0.9144 yard, …). The factor, not the token, is the
   * physical scale: a valid length unit that is not one of the three named
   * units keeps its own factor with the token 'unknown'. Absent: no vertical
   * unit was declared. Present but not finite and positive: one was declared
   * and cannot be read, and no height is converted.
   */
  readonly verticalUnitToMetres?: number;
  /**
   * Set when the source declares a vertical unit that is not a length unit we
   * can read. The vertical unit is then 'unknown' and its factor non-finite,
   * so no height is converted.
   */
  readonly verticalUnitConflict?: string;
  /**
   * Set when a declared vertical unit overrides the unit the vertical EPSG
   * code defines (5703, metres, declared in US survey feet). The declared
   * unit is used.
   */
  readonly verticalUnitNote?: string;
  /**
   * Set to `'evlr'` when the record that decided the CRS was a LAS 1.4
   * extended VLR rather than a VLR in the header block. Absent for a VLR.
   */
  readonly record?: 'evlr';
  /**
   * Horizontal geodetic datum name as the WKT declares it — the GEOGCS/GEOGCRS
   * (geographic base) name, e.g. "NAD83", "NAD83(2011)", "WGS 84", "ETRS89".
   * This is the realization-PRESERVING name (NAD83(2011) ≠ NAD83 by ~1–2 m), so
   * it is the authoritative source for the resolved datum and must never be
   * downgraded to a registry generic. Absent when the source carried no WKT.
   */
  readonly horizontalDatum?: string;
  /**
   * Set when the WKT root, or a compound CRS's horizontal component, is a local
   * or engineering CRS (WKT1 `LOCAL_CS`, WKT2 `ENGCRS` / `ENGINEERINGCRS`). `name` then carries that CRS's own name. Two
   * local frames with different names are different frames; two with the same
   * name are not thereby proven to be the same one.
   */
  readonly localFrame?: true;
  /**
   * Set when no horizontal or local CRS could be identified in the WKT (empty,
   * malformed, or a compound / vertical CRS without a horizontal component).
   * The CRS then resolves as unknown, never as a projected frame.
   */
  readonly horizontalUnresolved?: true;
  /**
   * Set when the CRS is not from the file but asserted by a catalogue source's
   * product specification (`src/io/catalog/catalogueCrs.ts`); names the
   * assertion, e.g. "swisstopo LV95".
   */
  readonly catalogue?: string;
  /**
   * Set when the CRS was read from the `# crs:` header comment of a point list
   * OLV exported (XYZ or ASC). It names the source as that comment, not a LAS
   * record. With {@link source} 'text-header' the header states no code, only
   * the unit of local coordinates: no georeference, and not a named local frame.
   */
  readonly textHeader?: true;
  /**
   * Set when the CRS was read from an E57 file's root `coordinateMetadata`
   * declaration. It names the source as that header, not a LAS record.
   */
  readonly e57Header?: true;
  /**
   * Set when the CRS is geocentric (Earth-centred Cartesian X/Y/Z): a WKT1
   * GEOCCS, a WKT2 geodetic CRS with a Cartesian coordinate system, GeoTIFF
   * model type 3, or a known geocentric EPSG code. Its Z is not elevation and
   * its X/Y are not a ground plane, so no metric, terrain or elevation
   * workflow may read it as one.
   */
  readonly geocentric?: boolean;
  /**
   * Set when the vertical CRS's axis points DOWN (a depth axis, e.g. NAVD88
   * depth, MSL depth), whether a WKT AXIS[..., DOWN], or a WKT name or GeoTIFF
   * citation that says depth. An EPSG depth code is refused by the code itself.
   * Elevation workflows assume positive-up heights and refuse it.
   */
  readonly verticalAxisDown?: boolean;
}

/**
 * Geocentric (Earth-centred Cartesian) CRS codes. Not exhaustive: a code
 * outside this set is still recognised from its WKT or GeoTIFF model type.
 */
const GEOCENTRIC_EPSG: ReadonlySet<number> = new Set([
  4978, // WGS 84
  4328, // WGS 84 (geocentric, deprecated)
  4936, // ETRS89
  4919, // ITRF2000
  4896, // ITRF2005
  5332, // ITRF2008
  7789, // ITRF2014
  9988, // ITRF2020
]);

/** Whether `epsg` is a known geocentric CRS code. */
export function isGeocentricEpsg(epsg: number | undefined): boolean {
  return epsg !== undefined && GEOCENTRIC_EPSG.has(epsg);
}

/**
 * Label a vertical-datum EPSG code (known name, or `EPSG:<code>`). Returns
 * undefined for the placeholder codes that mean "no real datum" (0 / 32767),
 * so callers don't surface a bogus `EPSG:0` as a datum.
 */
export function verticalDatumLabel(epsg: number): string | undefined {
  if (!(epsg > 0) || epsg === 32767) return undefined;
  return knownVerticalCrs(epsg)?.label ?? `EPSG:${epsg}`;
}

/**
 * VLR header layout — fixed 54-byte preamble before each VLR payload. Used
 * by the parser to walk the VLR list.
 *
 *   u16 reserved
 *   u8[16] user id
 *   u16 record id
 *   u16 record length after header
 *   u8[32] description
 *
 * EVLRs (LAS 1.4 extended VLRs) share the layout but carry a u64 record
 * length, so their header is 60 bytes. They sit after the point data and are
 * read by `readEvlrProjectionRecords` with bounded range reads.
 */
const VLR_HEADER_BYTES = 54;
const VLR_USER_ID_OFFSET = 2;
const VLR_USER_ID_LENGTH = 16;
const VLR_RECORD_ID_OFFSET = 18;
const VLR_RECORD_LENGTH_OFFSET = 20;

/** The user ID every LAS georeference VLR uses. */
const CRS_USER_ID = 'LASF_Projection';
/**
 * OGC WKT record ID for the coordinate-system WKT — the ONLY authoritative CRS.
 * Record ID 2111 (Math Transform WKT) is a distinct, optional supplemental
 * transform per the LAS spec and is deliberately NOT read here: it is not a
 * coordinate system and must never stand in for one.
 */
const RECORD_ID_OGC_WKT_COORD = 2112;
/** GeoTIFF tag VLR record IDs. */
const RECORD_ID_GEOKEY_DIRECTORY = 34735;
const RECORD_ID_GEO_DOUBLE_PARAMS = 34736;
const RECORD_ID_GEO_ASCII_PARAMS = 34737;

/** GeoTIFF GeoKey IDs we care about. */
const GEOKEY_GT_MODEL_TYPE = 1024;       // projected (1) / geographic (2) / geocentric (3)
const GEOKEY_GT_CITATION = 1026;         // ASCII citation naming the CRS the file is in
const GEOKEY_GEODETIC_CRS = 2048;        // EPSG of a geographic CRS
const GEOKEY_GEODETIC_CITATION = 2049;   // ASCII citation
const GEOKEY_GEOGRAPHIC_LINEAR_UNITS = 2052;  // linear units of a geographic CRS
const GEOKEY_PROJECTED_CRS = 3072;       // EPSG of a projected CRS
const GEOKEY_PROJECTED_CITATION = 3073;  // ASCII citation
const GEOKEY_PROJ_LINEAR_UNITS = 3076;   // linear units of a projected CRS
const GEOKEY_PROJ_LINEAR_UNIT_SIZE = 3077;  // metres in a user-defined unit of a projected CRS
const GEOKEY_VERTICAL_CRS = 4096;        // EPSG of the vertical (height) CRS
const GEOKEY_VERTICAL_CITATION = 4097;   // ASCII citation for the vertical CRS
const GEOKEY_VERTICAL_UNITS = 4099;      // linear units of the vertical CRS

// ─────────────────────────────────────────────────────────────────────────────
// Parser entry point
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The LASF_Projection payloads a file carries, collected from its VLRs and
 * (LAS 1.4) its EVLRs. The first record of each kind wins: the VLRs are
 * collected first, so a VLR outranks an EVLR of the same record id.
 */
export interface ProjectionRecords {
  wkt: string | null;
  geokeys: Uint8Array | null;
  geoAscii: Uint8Array | null;
  geoDouble: Uint8Array | null;
  /** True when the held WKT record came from an EVLR. */
  wktFromEvlr?: boolean;
  /** True when the held GeoKeyDirectory record came from an EVLR. */
  geokeysFromEvlr?: boolean;
}

export function emptyProjectionRecords(): ProjectionRecords {
  return { wkt: null, geokeys: null, geoAscii: null, geoDouble: null };
}

/** Store one LASF_Projection payload unless a record of that id is already held. */
function addProjectionRecord(
  records: ProjectionRecords,
  recordId: number,
  payload: Uint8Array,
  fromEvlr = false,
): void {
  if (recordId === RECORD_ID_OGC_WKT_COORD) {
    // 2112 is the ONLY authoritative CRS WKT. 2111 (math transform) is a
    // supplemental parameter set, not a coordinate system, and must never
    // be substituted in when 2112 is absent: that would silently label
    // the file with a transform, not a CRS.
    if (records.wkt == null) {
      const text = readNullTerminatedBytes(payload);
      if (text.trim().length > 0) {
        records.wkt = text;
        if (fromEvlr) records.wktFromEvlr = true;
      }
    }
  } else if (recordId === RECORD_ID_GEOKEY_DIRECTORY) {
    if (records.geokeys == null) {
      records.geokeys = payload;
      if (fromEvlr) records.geokeysFromEvlr = true;
    }
  } else if (recordId === RECORD_ID_GEO_ASCII_PARAMS) {
    records.geoAscii ??= payload;
  } else if (recordId === RECORD_ID_GEO_DOUBLE_PARAMS) {
    records.geoDouble ??= payload;
  }
}

/**
 * Collect the LASF_Projection payloads from the VLR list starting at
 * `vlrStartOffset`. Every read is bounds-checked against the buffer, so a
 * short head slice or a malformed list stops the walk instead of throwing.
 */
export function collectVlrProjectionRecords(
  buffer: ArrayBuffer,
  vlrStartOffset: number,
  vlrCount: number,
  records: ProjectionRecords = emptyProjectionRecords(),
): ProjectionRecords {
  if (vlrCount === 0 || vlrStartOffset + VLR_HEADER_BYTES > buffer.byteLength) return records;
  const view = new DataView(buffer);
  let cursor = vlrStartOffset;
  for (let i = 0; i < vlrCount; i++) {
    if (cursor + VLR_HEADER_BYTES > buffer.byteLength) break;
    const userId = readAscii(view, cursor + VLR_USER_ID_OFFSET, VLR_USER_ID_LENGTH);
    const recordId = view.getUint16(cursor + VLR_RECORD_ID_OFFSET, true);
    const payloadLength = view.getUint16(cursor + VLR_RECORD_LENGTH_OFFSET, true);
    const payloadStart = cursor + VLR_HEADER_BYTES;
    if (payloadStart + payloadLength > buffer.byteLength) break;
    if (userId === CRS_USER_ID) {
      addProjectionRecord(records, recordId, new Uint8Array(buffer, payloadStart, payloadLength));
    }
    cursor = payloadStart + payloadLength;
  }
  return records;
}

/**
 * Turn collected LASF_Projection payloads into a CRS, or null when none of
 * them describes one.
 */
export function crsFromProjectionRecords(records: ProjectionRecords): CrsInfo | null {
  const crs = crsFromHeldRecords(records);
  if (!crs) return null;
  const fromEvlr = records.wkt ? records.wktFromEvlr : records.geokeysFromEvlr;
  return fromEvlr ? { ...crs, record: 'evlr' } : crs;
}

function crsFromHeldRecords(records: ProjectionRecords): CrsInfo | null {
  const { wkt: wktPayload, geokeys: geokeyBytes, geoAscii: geoAsciiBytes, geoDouble: geoDoubleBytes } = records;
  if (wktPayload) {
    const wktCrs = crsFromWkt(wktPayload);
    if (geokeyBytes == null) return wktCrs;
    // LAS 1.4 permits a WKT VLR and a GeoKeyDirectory VLR in the same file,
    // and this app's own 1.4 writer uses that: most WKT, including every WKT
    // `wktForEpsg` derives, describes the horizontal frame only, so the
    // vertical datum and vertical unit travel in the GeoKeys beside it.
    // Taking the WKT and dropping the GeoKeys threw both away, and a NAVD88
    // height in feet then read back as an undeclared unit the terrain tools
    // fall back to metres for: 3.28x wrong, provenance gone. The WKT stays
    // the sole authority on the horizontal frame and on any vertical axis it
    // does declare; only the vertical fields it leaves empty are filled here.
    const fromKeys = crsFromGeoTiff(geokeyBytes, geoAsciiBytes, geoDoubleBytes);
    const fromWkt = withDeclaredVerticalCode(wktCrs, fromKeys.verticalEpsg);
    // The keys' geoid model belongs to the keys' datum, so it is taken when the
    // WKT leaves the datum to the keys or both name one datum. So is a citation
    // that says more than the code ("NAVD88 local adjustment").
    const keysCode = fromKeys.verticalEpsg ?? (fromKeys.verticalDatum ? verticalEpsgFromName(fromKeys.verticalDatum) : undefined);
    const sameDatum = fromWkt.verticalEpsg != null && keysCode != null
      && verticalDatumFamily(fromWkt.verticalEpsg) === verticalDatumFamily(keysCode);
    const citationAdds = sameDatum && saysMoreThanCode(fromKeys.verticalDatum, keysCode) && !saysMoreThanCode(fromWkt.verticalDatum, keysCode);
    const wktNamesNone = fromWkt.verticalEpsg == null && fromWkt.verticalDatum == null;
    const conflict = fromWkt.verticalReferenceConflict ?? fromKeys.verticalReferenceConflict;
    const reference: Pick<CrsInfo, 'verticalDatum' | 'verticalGeoid' | 'verticalReferenceConflict' | 'verticalAxisDown'> = {
      ...(citationAdds ? { verticalDatum: fromKeys.verticalDatum } : {}),
      ...(!fromWkt.verticalGeoid && fromKeys.verticalGeoid && (sameDatum || fromWkt.verticalEpsg == null) ? { verticalGeoid: fromKeys.verticalGeoid } : {}),
      ...(conflict ? { verticalReferenceConflict: conflict } : {}),
      ...(wktNamesNone && fromKeys.verticalAxisDown ? { verticalAxisDown: true } : {}),
    };
    if (fromWkt.verticalEpsg != null && fromWkt.verticalLinearUnit != null) return { ...fromWkt, ...reference };
    const verticalEpsg = fromWkt.verticalEpsg ?? fromKeys.verticalEpsg;
    // A unit taken from the keys is checked against the vertical code that
    // will be reported, which may be the WKT's rather than the keys' own.
    const v: VerticalUnitResolution = fromWkt.verticalLinearUnit != null
      ? { unit: fromWkt.verticalLinearUnit, toMetres: fromWkt.verticalUnitToMetres, conflict: fromWkt.verticalUnitConflict, note: fromWkt.verticalUnitNote }
      : fromKeys.verticalUnitConflict || fromWkt.verticalEpsg == null
        ? { unit: fromKeys.verticalLinearUnit, toMetres: fromKeys.verticalUnitToMetres, conflict: fromKeys.verticalUnitConflict, note: fromKeys.verticalUnitNote }
        : resolveVerticalUnit(declaredVerticalUnitOf(fromKeys), verticalEpsg);
    const merged: CrsInfo = {
      ...fromWkt,
      verticalEpsg,
      verticalDatum: labelInUnit(fromWkt.verticalDatum ?? fromKeys.verticalDatum, verticalEpsg, v),
      ...reference,
      ...verticalUnitFields(v),
    };
    return merged;
  }
  if (geokeyBytes) return crsFromGeoTiff(geokeyBytes, geoAsciiBytes, geoDoubleBytes);
  return null;
}

/**
 * A WKT frame whose vertical code was read from the name alone, given the code
 * the GeoKeys declare beside it. The declared code is the one reported, and a
 * WKT name for another reference than that code is a conflict.
 */
function withDeclaredVerticalCode(fromWkt: CrsInfo, declared: number | undefined): CrsInfo {
  if (!fromWkt.verticalEpsgFromName || declared === undefined || fromWkt.verticalReferenceConflict) return fromWkt;
  if (epsgCrsKind(declared).kind !== 'vertical' && !isVerticalReferenceCode(declared)) return fromWkt;
  const { verticalEpsgFromName: _fromName, verticalEpsg, ...rest } = fromWkt;
  if (verticalDatumFamily(verticalEpsg!) === verticalDatumFamily(declared)) return { ...rest, verticalEpsg };
  const conflict = verticalNameConflict(fromWkt.verticalDatum, declared);
  return { ...rest, verticalEpsg: declared, ...(conflict ? { verticalReferenceConflict: conflict } : {}) };
}

/**
 * Walk the VLR list starting at `vlrStartOffset` and extract CRS info if
 * any LASF_Projection VLR is present. Returns `null` when no recognisable
 * CRS VLR is found, the buffer is short, or the VLR list is malformed.
 *
 * Defensive: every uint read is bounds-checked against the buffer length
 * so a malformed VLR can't crash the loader. Caller code can safely treat
 * `null` as "CRS unknown" and proceed with the load.
 *
 * WKT wins over GeoTIFF when both are present because LAS 1.4 mandates WKT
 * for modern files. EVLRs are not visible here; see `resolveLasCrs`.
 */
export function parseCrsFromVlrs(
  buffer: ArrayBuffer,
  vlrStartOffset: number,
  vlrCount: number,
): CrsInfo | null {
  if (vlrCount === 0) return null;
  return crsFromProjectionRecords(collectVlrProjectionRecords(buffer, vlrStartOffset, vlrCount));
}

// ─────────────────────────────────────────────────────────────────────────────
// LAS 1.4 extended VLRs
// ─────────────────────────────────────────────────────────────────────────────

/** EVLR header: u16 reserved, u8[16] user id, u16 record id, u64 length, u8[32] description. */
export const EVLR_HEADER_BYTES = 60;
const EVLR_RECORD_LENGTH_OFFSET = 20;
/**
 * Most EVLRs a CRS walk visits. Real files carry one to a handful; the cap
 * keeps a corrupt count from turning into thousands of reads.
 */
export const MAX_EVLRS_WALKED = 64;
/**
 * Largest LASF_Projection EVLR payload read. A CRS WKT is a few KiB at most;
 * anything larger is refused rather than read. Other EVLRs (waveforms,
 * indexes) are skipped by their header alone and never read.
 */
export const MAX_PROJECTION_EVLR_BYTES = 1 << 20;

/** Read `length` bytes at absolute file `offset`. May return fewer at EOF. */
export type ByteRangeReader = (offset: number, length: number) => Promise<ArrayBuffer>;

/**
 * Collect LASF_Projection payloads from the EVLRs of a LAS 1.4 file.
 *
 * Reads each 60-byte EVLR header, then the payload only for a
 * LASF_Projection record no larger than {@link MAX_PROJECTION_EVLR_BYTES}.
 * The walk stops at the file end, at {@link MAX_EVLRS_WALKED} records, or at
 * the first header that does not fit, so a truncated or corrupt EVLR block
 * yields what was read before it rather than an error.
 */
export async function readEvlrProjectionRecords(
  read: ByteRangeReader,
  fileSize: number,
  firstEvlrOffset: number,
  evlrCount: number,
  records: ProjectionRecords = emptyProjectionRecords(),
): Promise<ProjectionRecords> {
  if (!(evlrCount > 0) || !(firstEvlrOffset > 0) || !Number.isSafeInteger(firstEvlrOffset)) return records;
  let cursor = firstEvlrOffset;
  const count = Math.min(evlrCount, MAX_EVLRS_WALKED);
  for (let i = 0; i < count; i++) {
    if (cursor + EVLR_HEADER_BYTES > fileSize) break;
    const head = await read(cursor, EVLR_HEADER_BYTES);
    if (head.byteLength < EVLR_HEADER_BYTES) break;
    const view = new DataView(head);
    const userId = readAscii(view, VLR_USER_ID_OFFSET, VLR_USER_ID_LENGTH);
    const recordId = view.getUint16(VLR_RECORD_ID_OFFSET, true);
    const length64 = view.getBigUint64(EVLR_RECORD_LENGTH_OFFSET, true);
    const payloadStart = cursor + EVLR_HEADER_BYTES;
    if (length64 > BigInt(fileSize - payloadStart)) break;
    const length = Number(length64);
    if (userId === CRS_USER_ID && length > 0 && length <= MAX_PROJECTION_EVLR_BYTES) {
      const payload = await read(payloadStart, length);
      if (payload.byteLength < length) break;
      addProjectionRecord(records, recordId, new Uint8Array(payload, 0, length), true);
    }
    cursor = payloadStart + length;
  }
  return records;
}

/** LAS 1.4 header fields the EVLR walk needs. */
export interface LasEvlrLocation {
  readonly versionMinor: number;
  readonly evlrOffset?: number;
  readonly evlrCount?: number;
}

/**
 * Resolve a LAS/LAZ file's CRS from both its VLRs and, for LAS 1.4, its EVLRs.
 *
 * LAS 1.4 lets a writer put the coordinate-system record in either block, and
 * many current deliveries put the WKT in an EVLR after the point data. The
 * records are merged with the VLRs first, so for each record id a VLR outranks
 * an EVLR; the specification expects a single CRS record, so the two agreeing
 * is the normal case and the order only settles a malformed file. WKT then
 * outranks GeoKeys as for VLRs alone, whichever block each came from.
 *
 * `head` holds the file from byte 0 through at least the VLR block. EVLR bytes
 * are fetched through `read`, never by loading the whole file. A failed EVLR
 * read leaves the VLR result in place.
 */
export async function resolveLasCrs(
  head: ArrayBuffer,
  headerSize: number,
  vlrCount: number,
  location: LasEvlrLocation,
  read: ByteRangeReader,
  fileSize: number,
): Promise<CrsInfo | null> {
  const records = collectVlrProjectionRecords(head, headerSize, vlrCount);
  if (location.versionMinor >= 4 && (location.evlrCount ?? 0) > 0 && (location.evlrOffset ?? 0) > 0) {
    try {
      await readEvlrProjectionRecords(read, fileSize, location.evlrOffset!, location.evlrCount!, records);
    } catch {
      // An unreadable EVLR block leaves the CRS to the VLRs.
    }
  }
  return crsFromProjectionRecords(records);
}

/** Where a LAS public header places the CRS-bearing records. */
export interface LasCrsLocation extends LasEvlrLocation {
  readonly headerSize: number;
  readonly vlrCount: number;
  readonly offsetToPointData: number;
}

/** Bytes of the LAS 1.4 public header, which holds the EVLR offset and count. */
const LAS_14_PUBLIC_HEADER_BYTES = 375;
/**
 * Largest header-plus-VLR block read when resolving a CRS over a range source.
 * The VLR block of a real file is a few KiB; the cap bounds a corrupt offset.
 */
export const MAX_RANGE_VLR_BLOCK_BYTES = 4 << 20;

/**
 * Read the header fields a CRS walk needs from the start of a LAS/LAZ/COPC
 * file. Returns null when the bytes are too short or do not start with `LASF`.
 */
export function readLasCrsLocation(head: ArrayBuffer): LasCrsLocation | null {
  if (head.byteLength < 104) return null;
  const view = new DataView(head);
  if (readAscii(view, 0, 4) !== 'LASF') return null;
  const versionMinor = view.getUint8(25);
  let evlrOffset = 0;
  let evlrCount = 0;
  if (versionMinor >= 4 && head.byteLength >= 247) {
    const raw = view.getBigUint64(235, true);
    if (raw <= BigInt(Number.MAX_SAFE_INTEGER)) evlrOffset = Number(raw);
    evlrCount = view.getUint32(243, true);
  }
  return {
    versionMinor,
    headerSize: view.getUint16(94, true),
    offsetToPointData: view.getUint32(96, true),
    vlrCount: view.getUint32(100, true),
    evlrOffset,
    evlrCount,
  };
}

/**
 * Resolve a LAS/LAZ file's CRS through range reads alone: the public header,
 * the VLR block up to the point data (capped at
 * {@link MAX_RANGE_VLR_BLOCK_BYTES}), and for LAS 1.4 the EVLR walk of
 * {@link resolveLasCrs}. The point data is never read. A failed read or a
 * header that is not LAS resolves to null.
 */
export async function resolveLasCrsFromRange(
  read: ByteRangeReader,
  fileSize: number,
): Promise<CrsInfo | null> {
  try {
    const pub = await read(0, Math.min(fileSize, LAS_14_PUBLIC_HEADER_BYTES));
    const location = readLasCrsLocation(pub);
    if (!location) return null;
    const blockBytes = Math.min(fileSize, location.offsetToPointData, MAX_RANGE_VLR_BLOCK_BYTES);
    const head = blockBytes <= pub.byteLength ? pub : await read(0, blockBytes);
    return await resolveLasCrs(head, location.headerSize, location.vlrCount, location, read, fileSize);
  } catch {
    return null;
  }
}

/** A {@link ByteRangeReader} over bytes already in memory. */
export function bufferRangeReader(buffer: ArrayBuffer): ByteRangeReader {
  return (offset, length) =>
    Promise.resolve(buffer.slice(offset, Math.min(buffer.byteLength, offset + length)));
}

// ─────────────────────────────────────────────────────────────────────────────
// WKT path (preferred — LAS 1.4 default)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Trim wrapper whitespace and trailing NUL terminators of a text field read
 * from a file. A scan from the end, not /\0+$/, which retries from every NUL
 * of a run that is not at the end and so takes time in the square of the run.
 */
export function trimFieldText(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0) end -= 1;
  return text.slice(0, end).trim();
}

/** Most definitions read after the coordinate system. Each one reads the rest of the text again. */
const MAX_TRAILING = 8;
const VERTICAL_DEFINITION = /\b(?:VERT_CS|VERTCS|VERTCRS|VERTICALCRS)\s*[[(]/i;

/**
 * What a WKT holds after its first system. Esri software writes a compound
 * system as `PROJCS[...],VERTCS[...]`:
 * - `wkt`: the text to read. `joined` says it is the two systems put in one
 *   COMPD_CS; else it is the first system alone;
 * - `refusal`: why what follows cannot be used, with the height unit where a
 *   vertical system states one.
 */
export type TrailingSystems =
  | { readonly wkt: string; readonly joined: boolean }
  | { readonly refusal: string; readonly unit?: DeclaredVerticalUnit; readonly down?: boolean };

/** Read the systems after the first one of a WKT. See {@link TrailingSystems}. */
export function readTrailingSystems(text: string): TrailingSystems {
  const root = parseWkt(text);
  if (root?.end == null) return { wkt: text, joined: false };
  let vertical: { readonly node: WktNode; readonly wkt: string } | null = null;
  let rest = text.slice(root.end).replaceAll('\0', '').trim();
  const unreadable = { toMetres: Number.NaN };
  let count = 0;
  while (rest !== '') {
    count++;
    const next = rest.replace(/^,\s*/, '');
    const node = count > MAX_TRAILING ? null : parseWkt(next);
    // METADATA gives the area of use, which defines nothing.
    if (next === rest || node?.start !== 0 || node.end === null || !(isVerticalKeyword(node.keyword) || node.keyword === 'METADATA')) {
      return { refusal: 'It holds text after the coordinate system that cannot be read.', ...(vertical || VERTICAL_DEFINITION.test(rest) ? { unit: unreadable } : {}) };
    }
    if (isVerticalKeyword(node.keyword)) {
      if (vertical || collectWktNodes(root).some((n) => isVerticalKeyword(n.keyword))) return { refusal: 'It states two vertical coordinate systems.', unit: unreadable };
      vertical = { node, wkt: next.slice(0, node.end) };
    }
    rest = next.slice(node.end).trim();
  }
  const first = text.slice(root.start, root.end);
  if (!vertical) return { wkt: first, joined: false };
  const shift = wktChildNodes(vertical.node).find((n) => n.keyword === 'PARAMETER' && wktNodeName(n)?.toLowerCase() === 'vertical_shift');
  const by = (shift && wktFirstNumber(shift)) ?? 0;
  if (by !== 0) {
    return {
      refusal: `Its vertical coordinate system shifts its heights by ${by} (Vertical_Shift), which is not applied here.`,
      unit: verticalUnitClause(vertical.node) ?? unreadable,
      down: verticalAxisIsDown(vertical.node),
    };
  }
  return { wkt: `COMPD_CS["${wktNodeName(root) ?? ''} + ${wktNodeName(vertical.node) ?? ''}",${first},${vertical.wkt}]`, joined: true };
}

/**
 * WKT → {@link CrsInfo}. Tokenises the WKT into a `KEYWORD["name", child, …]`
 * AST (see {@link parseWkt}) and reads every field by STRUCTURE: the CRS name,
 * horizontal EPSG (`AUTHORITY["EPSG",…]` / `ID["EPSG",…]` on the CRS node
 * itself), linear unit + factor, geodetic datum, geographic-vs-projected kind,
 * and the compound-CRS horizontal slice. Structure is what lets the code tell a
 * CRS's own authority from one nested in a `UNIT` or `DATUM`, and keep a
 * compound's vertical clauses out of the horizontal read — the two failure
 * modes a flat regex cannot avoid.
 *
 * Resolution rules: a projected CRS with no UNIT clause of its own (a unit
 * inside its base GEOGCS, projection or parameters does not count) takes the
 * unit its EPSG code defines, or `unknown`, never an assumed metre; a unit is
 * read from its factor, not its name; and only the horizontal slice of a
 * compound CRS decides name / EPSG / unit. A vertical system written after the
 * horizontal one is read with it; one that cannot be used names no datum, and
 * its height unit is the one it states or is unreadable, never the horizontal.
 */
export function crsFromWkt(wkt: string): CrsInfo {
  const given = trimFieldText(wkt);
  const after = readTrailingSystems(given);
  const text = 'wkt' in after && after.joined ? after.wkt : given;

  // A BOUNDCRS (WKT2) is analysed as its SOURCECRS, the CRS the coordinates
  // are in. Its TARGETCRS and transformation carry their own units (the
  // target ellipsoid's metre), which must never be read as the data's unit.
  const parsed = parseWkt(text);
  const root = parsed ? sourceOfBoundCrs(parsed) : null;
  const nodes = root ? collectWktNodes(root) : [];

  // For a compound CRS (COMPD_CS / COMPOUNDCRS) the horizontal CRS and its
  // EPSG / unit live BEFORE the vertical block, so we analyse only the
  // horizontal slice for name / EPSG / unit. This stops the vertical CRS's
  // EPSG and metre UNIT from being mistaken for the horizontal ones. The slice
  // is every node that opens before the first vertical node — the structural
  // equivalent of the old "text before the first VERT_CS keyword".
  const verticalNode = nodes.find((n) => isVerticalKeyword(n.keyword));
  const vertStart = verticalNode ? verticalNode.start : Infinity;
  const horizNodes = nodes.filter((n) => n.start < vertStart);

  // The CRS name is the first NAMED horizontal CRS node (PROJCS / GEOGCS /
  // …); for a projected CRS that is the PROJCS, whose name wins over the nested
  // base GEOGCS. A compound with no inner named CRS falls back to its own
  // COMPD_CS name, which describes the whole compound.
  // The horizontal component, identified by structure: the root itself, or a
  // compound's first direct child that is a horizontal or local CRS. Never the
  // compound's own label and never a nested authority, so an engineering frame
  // inside COMPOUNDCRS keeps its own name and its local status.
  const compoundRoot = root != null && isCompoundKeyword(root.keyword);
  const horizComponent = root == null ? undefined
    : compoundRoot ? wktChildNodes(root).find((n) => isHorizontalCrsKeyword(n.keyword) || isLocalCrsKeyword(n.keyword))
    : root;
  const localNode = horizComponent && isLocalCrsKeyword(horizComponent.keyword) ? horizComponent : undefined;
  const localRoot = localNode !== undefined;
  const rawName =
    (localNode ? wktNodeName(localNode) : undefined)
    ?? firstName(horizNodes, isHorizontalCrsKeyword)
    ?? (root && isCompoundKeyword(root.keyword) ? wktNodeName(root) : undefined)
    ?? 'Unknown CRS';

  // Horizontal datum = the geographic base CRS's name (the GEOGCS / GEOGCRS /
  // BASEGEOGCRS node). For a projected CRS this is the nested base (e.g.
  // "NAD83"); for a geographic CRS it is the CRS itself. It preserves the datum
  // realization — "NAD83(2011)" stays distinct from "NAD83" (~1–2 m apart) — so
  // it is the precision-preserving source the resolver prefers over the generic
  // registry name.
  const horizontalDatum = firstName(horizNodes, isGeodeticBaseKeyword);

  // EPSG via the standard AUTHORITY / ID clause on the CRS node itself. LAS WKT
  // is permissive — AUTHORITY["EPSG","32612"] (WKT1) and ID["EPSG",32612]
  // (WKT2) are both read. Anchored on the horizontal CRS node so a nested
  // unit/datum authority, or a compound's vertical code, cannot win.
  const horizCrsNode = localNode ? undefined : horizNodes.find((n) => isHorizontalCrsKeyword(n.keyword));
  const epsg = horizCrsNode ? epsgFromNodeChildren(horizCrsNode) : undefined;

  // Linear units. A projected WKT typically contains TWO UNIT clauses:
  // an angular one inside the nested GEOGCS (e.g. degrees), then the
  // projected linear one at the top level (metres / feet / etc.). We need
  // the LAST one in the horizontal slice that is not inside the base GEOGCS,
  // the projection or its parameters (see lastLinearUnit). For geographic
  // CRSs the unit is degrees and the "linear" field falls back to 'unknown'.
  const projectedPresent = horizNodes.some((n) => isProjectedKeyword(n.keyword));
  // A geodetic root is geocentric (Cartesian X/Y/Z from the Earth's centre) or,
  // with an ellipsoidal CS, geographic. Read as projected, a geocentric CRS
  // passed every metric gate with a metre unit and its Z read as elevation.
  const geodeticNode = projectedPresent ? undefined : horizNodes.find((n) => isGeodeticKeyword(n.keyword));
  const geocentric = (geodeticNode !== undefined && isGeocentricNode(geodeticNode)) || isGeocentricEpsg(epsg);
  const isGeographic =
    !projectedPresent && !geocentric &&
    horizNodes.some((n) => isGeographicKeyword(n.keyword) || (isGeodeticKeyword(n.keyword) && csTypeOf(n) === 'ellipsoidal'));
  let linearUnit: CrsLinearUnit = 'unknown';
  let linearUnitToMetres = 1;
  let linearUnitByFactor = false;
  let linearUnitNote: string | undefined;
  if (!isGeographic) {
    // Scan ONLY the horizontal slice. A COMPD_CS's vertical block carries
    // its own UNIT (almost always metres); scanning the full text let that
    // vertical metre clause win over the horizontal one — e.g. a state-plane
    // CRS in US survey feet + NAVD88 metres parsed as metres.
    const projectedUnit = lastLinearUnit(horizNodes);
    if (projectedUnit) {
      const scale = projectedUnit.scale;
      if (Number.isFinite(scale) && scale > 0) {
        // The factor is the unit, as for a vertical unit: a name never
        // overrides it ("centimetre" is 0.01 m per unit, not a metre).
        const h = horizontalUnitOf(projectedUnit.name, scale);
        linearUnit = h.unit;
        linearUnitToMetres = h.toMetres;
        linearUnitByFactor = h.unit === 'unknown';
        linearUnitNote = h.note;
      }
    } else {
      // No UNIT clause is rare on a projected CRS. Take the unit its EPSG
      // code defines, or 'unknown' — never an assumed metre.
      linearUnit = impliedProjectedLinearUnit(epsg);
      linearUnitToMetres = metresPerLinearUnit(linearUnit);
    }
  }

  // Vertical CRS — present in a COMPD_CS / COMPOUNDCRS or a standalone
  // VERT_CS. The vertical block's own UNIT (when present) gives the Z-axis
  // unit, which can differ from the horizontal.
  const vert = verticalNode ? extractVerticalFromNode(verticalNode) : {};
  const unused = !verticalNode && 'refusal' in after ? after : undefined;
  const vUnit: VerticalUnitResolution = verticalNode ? resolveVerticalUnit(vert.unit, vert.epsg) : resolveVerticalUnit(unused?.unit, undefined);

  return {
    source: 'wkt',
    wkt: text,
    name: epsg ? `${rawName} (EPSG:${epsg})` : rawName,
    epsg,
    linearUnit,
    linearUnitToMetres,
    ...(linearUnitByFactor ? { linearUnitByFactor: true as const } : {}),
    ...(linearUnitNote ? { linearUnitNote } : {}),
    isGeographic,
    verticalEpsg: vert.epsg,
    ...(vert.fromName ? { verticalEpsgFromName: true as const } : {}),
    verticalDatum: labelInUnit(vert.name, vert.epsg, vUnit),
    ...(vert.geoid ? { verticalGeoid: vert.geoid } : {}),
    ...(vert.conflict ? { verticalReferenceConflict: vert.conflict } : {}),
    ...verticalUnitFields(vUnit),
    horizontalDatum,
    ...(geocentric ? { geocentric: true } : {}),
    ...(localRoot && !projectedPresent && !isGeographic && !geocentric ? { localFrame: true as const } : {}),
    // No horizontal or local CRS could be identified (empty, malformed, or a
    // compound or vertical CRS with no horizontal component).
    ...(!localRoot && !horizCrsNode ? { horizontalUnresolved: true as const } : {}),
    ...(unused?.down || (verticalNode && (verticalAxisIsDown(verticalNode) || namesDepth(vert.name))) ? { verticalAxisDown: true } : {}),
  };
}

/**
 * The height axis a geographic CRS defines in its own coordinate system (a 3D
 * geographic CRS such as EPSG:4979 has no separate vertical CRS):
 * - `not-stated`: the WKT has no `CS` clause and no `AXIS` clause, so it says
 *   nothing about a third axis either way;
 * - `two-dimensional`: its coordinate system has two axes, or its axes include
 *   no height;
 * - `height`: one axis points up or down, with its direction and its length
 *   unit in metres per unit (NaN when the axis carries no readable length unit);
 * - `unreadable`: the WKT does not parse, its horizontal CRS is not geographic,
 *   it declares three axes without a height axis, or more than one height axis.
 */
export type GeographicHeightAxis =
  | { readonly kind: 'not-stated' }
  | { readonly kind: 'two-dimensional' }
  | { readonly kind: 'height'; readonly direction: 'up' | 'down'; readonly toMetres: number }
  | { readonly kind: 'unreadable' };

/** Read the height axis of a geographic CRS from its WKT. See {@link GeographicHeightAxis}. */
export function geographicHeightAxis(wkt: string): GeographicHeightAxis {
  const parsed = parseWkt(trimFieldText(wkt));
  if (!parsed) return { kind: 'unreadable' };
  const root = sourceOfBoundCrs(parsed);
  const crs = isCompoundKeyword(root.keyword)
    ? wktChildNodes(root).find((n) => isHorizontalCrsKeyword(n.keyword))
    : root;
  if (!crs || !(isGeographicKeyword(crs.keyword) || (isGeodeticKeyword(crs.keyword) && csTypeOf(crs) === 'ellipsoidal'))) {
    return { kind: 'unreadable' };
  }
  const children = wktChildNodes(crs);
  const cs = children.find((n) => n.keyword === 'CS');
  const axes = children.filter((n) => n.keyword === 'AXIS');
  if (!cs && axes.length === 0) return { kind: 'not-stated' };
  const dims = cs ? wktFirstNumber(cs) : axes.length;
  if (dims === 2) return axes.length <= 2 ? { kind: 'two-dimensional' } : { kind: 'unreadable' };
  const direction = (axis: WktNode): string | undefined =>
    axis.children.find((c): c is { type: 'keyword'; value: string } => c.type === 'keyword')?.value.toLowerCase();
  const heights = axes.filter((a) => direction(a) === 'up' || direction(a) === 'down');
  if (heights.length === 0) return dims === undefined || dims < 3 ? { kind: 'two-dimensional' } : { kind: 'unreadable' };
  if (heights.length > 1 || dims !== 3) return { kind: 'unreadable' };
  const axis = heights[0];
  // The axis's own length unit; a CS-wide unit cannot serve both angles and a height.
  const unit = wktChildNodes(axis).find((n) => n.keyword === 'LENGTHUNIT' || n.keyword === 'UNIT');
  const scale = unit ? wktFirstNumber(unit) : undefined;
  const length = unit !== undefined && !NON_LENGTH_UNIT_NAME.test(wktNodeName(unit) ?? '') && scale !== undefined && Number.isFinite(scale) && scale > 0;
  return { kind: 'height', direction: direction(axis) as 'up' | 'down', toMetres: length ? scale : Number.NaN };
}

/** A horizontal raster sidecar must keep the actual projection and exclude absolute heights. */
export function rasterHorizontalWkt(wkt: string | null | undefined): string | null {
  if (!wkt) return null;
  const text = trimFieldText(wkt);
  const root = parseWkt(text);
  if (!root || root.start !== 0 || root.end !== text.length) return null;

  const isPlanarFrame = (node: WktNode): boolean => {
    const source = sourceOfBoundCrs(node);
    const cs = wktChildNodes(source).find((n) => n.keyword === 'CS');
    return (isHorizontalCrsKeyword(source.keyword) || isLocalCrsKeyword(source.keyword))
      && !isGeocentricNode(source)
      && (cs == null || wktFirstNumber(cs) === 2);
  };
  const horizontal = isCompoundKeyword(root.keyword)
    ? wktChildNodes(root).find(isPlanarFrame)
    : isPlanarFrame(root) ? root : null;
  return horizontal?.end == null ? null : text.slice(horizontal.start, horizontal.end);
}

/** Clauses that describe a CRS (codes, usage, remarks) without defining it. */
const NON_DEFINING_WKT_KEYWORDS: ReadonlySet<string> = new Set([
  'AUTHORITY', 'ID', 'USAGE', 'SCOPE', 'AREA', 'BBOX', 'VERTICALEXTENT', 'TEMPORALEXTENT', 'REMARK', 'CITATION', 'URI',
]);

/**
 * A comparable form of the horizontal CRS a WKT defines: its projection method,
 * parameters, datum, ellipsoid, prime meridian, units and axes, with spacing,
 * case, punctuation and number spelling normalised, and authority codes, usage
 * and remarks left out. Two CRSs that share a name but differ in any defining
 * value get different results. The result is `<layout>#<values>`: the layout
 * (keywords and parameter names) says whether two definitions can be compared
 * at all. A BOUNDCRS is read as its source CRS. Undefined when the WKT has no
 * horizontal component to compare.
 */
export function crsDefinitionKey(wkt: string | undefined): string | undefined {
  if (!wkt) return undefined;
  const parsed = parseWkt(trimFieldText(wkt));
  if (!parsed) return undefined;
  const root = sourceOfBoundCrs(parsed);
  const horizontal = isCompoundKeyword(root.keyword)
    ? wktChildNodes(root).find((n) => isHorizontalCrsKeyword(n.keyword) || isLocalCrsKeyword(n.keyword))
    : isHorizontalCrsKeyword(root.keyword) || isLocalCrsKeyword(root.keyword) ? root : undefined;
  if (!horizontal || horizontal.children.length === 0) return undefined;
  const text = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const canon = (n: WktNode): string => {
    const parts: string[] = [];
    for (const c of n.children) {
      if (c.type === 'node') {
        if (!NON_DEFINING_WKT_KEYWORDS.has(c.node.keyword)) parts.push(canon(c.node));
      } else if (c.type === 'number') {
        parts.push(String(Number(c.value.toPrecision(12))));
      } else {
        parts.push(text(c.value));
      }
    }
    return `${n.keyword}[${parts.join(',')}]`;
  };
  // The layout alone: clause keywords and parameter names, no values. Two
  // definitions are comparable only when their layouts agree; a WKT1 and a
  // WKT2 spelling of one CRS, or one missing a parameter, are not.
  const layout = (n: WktNode): string => {
    const parts: string[] = [];
    const name = n.keyword === 'PARAMETER' ? wktNodeName(n) : undefined;
    if (name !== undefined) parts.push(text(name));
    for (const c of n.children) {
      if (c.type === 'node' && !NON_DEFINING_WKT_KEYWORDS.has(c.node.keyword)) parts.push(layout(c.node));
    }
    return `${n.keyword}[${parts.join(',')}]`;
  };
  return `${layout(horizontal)}#${canon(horizontal)}`;
}

/**
 * The tree with every BOUNDCRS replaced by the CRS inside its SOURCECRS, so
 * nothing from a TARGETCRS or a transformation reaches the analysis. A BOUNDCRS
 * with no source CRS is kept with no children, so it resolves to nothing rather
 * than to its target.
 */
function sourceOfBoundCrs(node: WktNode): WktNode {
  if (node.keyword === 'BOUNDCRS') {
    const source = wktChildNodes(node).find((n) => n.keyword === 'SOURCECRS');
    const inner = source ? wktChildNodes(source)[0] : undefined;
    return inner ? sourceOfBoundCrs(inner) : { ...node, children: [] };
  }
  let changed = false;
  const children = node.children.map((c) => {
    if (c.type !== 'node') return c;
    const next = sourceOfBoundCrs(c.node);
    if (next !== c.node) changed = true;
    return next === c.node ? c : { ...c, node: next };
  });
  return changed ? { ...node, children } : node;
}

/**
 * Extract the vertical CRS name, EPSG code, geoid model and declared unit from
 * a VERT_CS node.
 *
 * The node's own AUTHORITY / ID (never a nested VERT_DATUM authority) is the
 * code when it names a vertical CRS: a name match can be loose, and "NAVD88
 * surface model" need not be NAVD88. Some writers put the DATUM code there
 * (5103 for NAVD88, 5171 for EGM96); that is not a vertical CRS, so the name
 * decides, and the code is used only when the name is not a known datum.
 * `fromName` marks a code that no code on the node supports.
 *
 * A code beside a known name for another reference ("EGM96 height" with 3855)
 * is a recorded conflict. A vertical CRS code is then the one reported, as GDAL
 * writes it.
 */
function extractVerticalFromNode(
  vert: WktNode,
): { epsg?: number; fromName?: boolean; name?: string; geoid?: string; conflict?: string; unit?: DeclaredVerticalUnit } {
  const name = wktNodeName(vert);
  const own = epsgFromNodeChildren(vert);
  const ownIsCrs = epsgCrsKind(own).kind === 'vertical';
  const named = name ? verticalEpsgFromName(name) : undefined;
  // Esri names 5706 (depth) "Caspian", which is also the datum of 5611 (height):
  // a name gives no height code to an axis that points down.
  const usable = named !== undefined && verticalAxisIsDown(vert) && verticalReferenceFromDatum({ verticalEpsg: named }) !== 'depth' ? undefined : named;
  const epsg = ownIsCrs ? own : usable ?? own;
  const fromName = epsg !== undefined && (own === undefined || verticalDatumFamily(own) !== verticalDatumFamily(epsg));
  // PROJ can list every geoid model a datum supports; only a single one says
  // which model the heights use, unless PROJ lists that one for every file.
  const models = wktChildNodes(vert).filter((n) => n.keyword === 'GEOIDMODEL');
  const model = models.length === 1 ? wktNodeName(models[0]) : undefined;
  const listed = model === 'OSGM15' || (model === 'GEOID18' && own === 10918);
  const geoid = geoidModelIn(name) ?? (listed ? undefined : geoidModelIn(model) ?? model);
  return { name, epsg, fromName, geoid, conflict: verticalNameConflict(name, own), unit: verticalUnitClause(vert) };
}

/**
 * How a vertical CRS name and the code beside it state different references,
 * or undefined. A datum code (5103) does not state an axis direction, so
 * "NAVD88 depth" does not contradict it.
 */
function verticalNameConflict(name: string | undefined, code: number | undefined): string | undefined {
  if (!name || code === undefined || !nameContradictsCode(name, code)) return undefined;
  const isCrs = epsgCrsKind(code).kind === 'vertical';
  if (!isCrs && (!isVerticalReferenceCode(code) || namesDepth(name))) return undefined;
  return `the vertical CRS is named "${name}" but its code is EPSG:${code}`;
}

/** Whether a vertical CRS name says its axis is a depth ("NAVD88 depth", "Caspian_depth"). */
function namesDepth(name: string | undefined): boolean {
  return name !== undefined && /\bdepth\b/i.test(name.replace(/_/g, ' '));
}

/**
 * The label of a vertical CRS whose declared unit has a code of its own (5703
 * in US survey feet is "NAVD88 height (ftUS)"). A name that says more than its
 * code ("NAVD88 local adjustment") is kept as written.
 */
function labelInUnit(name: string | undefined, code: number | undefined, unit: VerticalUnitResolution): string | undefined {
  return unit.datumLabel !== undefined && !saysMoreThanCode(name, code) ? unit.datumLabel : name;
}

/** Unit keywords a vertical CRS can carry. Only UNIT and LENGTHUNIT can be a length. */
const VERTICAL_UNIT_KEYWORDS: ReadonlySet<string> = new Set(['UNIT', 'LENGTHUNIT', 'ANGLEUNIT', 'SCALEUNIT', 'TIMEUNIT', 'PARAMETRICUNIT']);

/** Unit names that are not lengths, whatever their factor (a WKT1 UNIT clause has no type). */
const NON_LENGTH_UNIT_NAME = /degree|radian|\bgrad|\bgon\b|arc|second|minute|unity|parts per|ppm|percent/i;

/**
 * The vertical unit a vertical CRS node declares, as written: its name and its
 * metres-per-unit factor, read from the last unit clause in the node. Absent
 * when the node declares no unit. A clause that is not a length (an angular,
 * scale or time unit) or that carries no usable factor is returned with a
 * non-finite factor, so it reads as declared but invalid, never as absent.
 */
function verticalUnitClause(vert: WktNode): DeclaredVerticalUnit | undefined {
  let found: DeclaredVerticalUnit | undefined;
  for (const n of collectWktNodes(vert)) {
    if (!VERTICAL_UNIT_KEYWORDS.has(n.keyword)) continue;
    const name = wktNodeName(n);
    const scale = wktFirstNumber(n);
    const length = (n.keyword === 'UNIT' || n.keyword === 'LENGTHUNIT') && !NON_LENGTH_UNIT_NAME.test(name ?? '');
    found = { ...(name !== undefined ? { name } : {}), toMetres: length && scale !== undefined ? scale : Number.NaN };
  }
  return found;
}

/** Map a vertical-datum name to its EPSG code: an EPSG name, else a common datum the name contains. */
function verticalEpsgFromName(name: string): number | undefined {
  // The shared vertical CRS table first, so "NAVD88 depth" is 6357, not 5703.
  const known = resolveVerticalEpsg({ verticalDatum: name });
  if (known !== undefined && knownVerticalCrs(known)) return known;
  const named = verticalCodeOfName(name);
  if (named !== undefined && epsgCrsKind(named).kind === 'vertical') return named;
  const n = name.toLowerCase();
  // The loose matches below name height datums. A depth axis they do not know
  // is left to the node's own AUTHORITY.
  if (n.includes('depth')) return undefined;
  if (n.includes('navd88') || n.includes('navd 88')) return 5703;
  if (n.includes('egm2008')) return 3855;
  if (n.includes('egm96')) return 5773;
  if (n.includes('egm84')) return 5798;
  if (n.includes('odn') || n.includes('newlyn')) return 5701;
  if (n.includes('cgvd2013')) return 6647;
  if (n.includes('baltic')) return 5705;
  if (n.includes('mean sea level') || /\bmsl\b/.test(n)) return 5714;
  return undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// AST field derivation — keyword predicates + node readers
// ─────────────────────────────────────────────────────────────────────────────

/** The projected-CRS keywords (WKT1 `PROJCS`, WKT2 `PROJCRS`). */
function isProjectedKeyword(k: string): boolean {
  return k === 'PROJCS' || k === 'PROJCRS' || k === 'PROJECTEDCRS';
}

/** The geographic-CRS keywords (WKT1 `GEOGCS`, WKT2 `GEOGCRS`). */
function isGeographicKeyword(k: string): boolean {
  return k === 'GEOGCS' || k === 'GEOGCRS' || k === 'GEOGRAPHICCRS';
}

/**
 * The vertical-CRS keywords (WKT1 `VERT_CS`, WKT2 `VERTCRS` / `VERTICALCRS`,
 * and the ESRI-style WKT1 `VERTCS`). Missing one lets its UNIT be read as the
 * horizontal unit, since the horizontal slice ends where the vertical CRS starts.
 */
function isVerticalKeyword(k: string): boolean {
  return k === 'VERT_CS' || k === 'VERTCS' || k === 'VERTCRS' || k === 'VERTICALCRS';
}

/** The compound-CRS keywords (WKT1 `COMPD_CS`, WKT2 `COMPOUNDCRS`). */
function isCompoundKeyword(k: string): boolean {
  return k === 'COMPD_CS' || k === 'COMPOUNDCRS';
}

/** A local / engineering CRS root (WKT1 `LOCAL_CS`, WKT2 `ENGCRS` / `ENGINEERINGCRS`). */
function isLocalCrsKeyword(k: string): boolean {
  return k === 'LOCAL_CS' || k === 'ENGCRS' || k === 'ENGINEERINGCRS';
}

/** A horizontal CRS node — the one whose name and authority describe the frame. */
function isHorizontalCrsKeyword(k: string): boolean {
  return isProjectedKeyword(k) || isGeographicKeyword(k) || isGeodeticKeyword(k);
}

/**
 * The geodetic-CRS keywords whose coordinate system decides their shape: WKT1
 * `GEOCCS` (always geocentric) and WKT2 `GEODCRS` / `GEODETICCRS` (geocentric
 * with a Cartesian CS, geographic with an ellipsoidal one).
 */
function isGeodeticKeyword(k: string): boolean {
  return k === 'GEOCCS' || k === 'GEODCRS' || k === 'GEODETICCRS';
}

/** The `CS[<type>, n]` type of a WKT2 CRS node's own coordinate system, lowercased. */
function csTypeOf(node: WktNode): string | undefined {
  for (const c of node.children) {
    if (c.type !== 'node' || c.node.keyword !== 'CS') continue;
    const t = c.node.children[0];
    if (t?.type === 'keyword' || t?.type === 'string') return t.value.toLowerCase();
  }
  return undefined;
}

/** Whether a geodetic node is geocentric (GEOCCS, or a Cartesian GEODCRS). */
function isGeocentricNode(node: WktNode): boolean {
  if (node.keyword === 'GEOCCS') return true;
  return isGeodeticKeyword(node.keyword) && csTypeOf(node) === 'cartesian';
}

/** Whether a vertical CRS node declares a DOWN axis (a depth axis), as AXIS or as Esri's PARAMETER["Direction",-1]. */
function verticalAxisIsDown(vert: WktNode): boolean {
  return collectWktNodes(vert).some((n) =>
    (n.keyword === 'AXIS' && n.children.some((c) => c.type === 'keyword' && c.value.toLowerCase() === 'down'))
    || (n.keyword === 'PARAMETER' && wktNodeName(n)?.toLowerCase() === 'direction'
      && n.children.some((c) => c.type === 'number' && c.value < 0)),
  );
}

/**
 * The geodetic BASE node whose name is the horizontal datum. For a projected
 * CRS this is the nested `GEOGCS` / `BASEGEOGCRS`; for a geographic CRS it is
 * the CRS node itself.
 */
function isGeodeticBaseKeyword(k: string): boolean {
  return isGeographicKeyword(k) || k === 'BASEGEOGCRS';
}

/** The first node (document order) matching `pred` that carries a quoted name. */
function firstName(candidates: readonly WktNode[], pred: (k: string) => boolean): string | undefined {
  for (const n of candidates) {
    if (!pred(n.keyword)) continue;
    const name = wktNodeName(n);
    if (name !== undefined) return name;
  }
  return undefined;
}

/**
 * The EPSG code declared by a CRS node's OWN `AUTHORITY` / `ID` child — never a
 * nested unit/datum/spheroid authority (those are grandchildren, not direct
 * children). Both WKT1 `AUTHORITY["EPSG","32612"]` and WKT2 `ID["EPSG",32612]`
 * are read. Constrained to the EPSG range (1024-99999) so a stray number can't
 * pose as a code; the LAST qualifying child wins, matching well-formed WKT that
 * places the CRS's own authority last.
 */
function epsgFromNodeChildren(node: WktNode): number | undefined {
  let found: number | undefined;
  for (const child of wktChildNodes(node)) {
    if (child.keyword !== 'AUTHORITY' && child.keyword !== 'ID') continue;
    if (wktNodeName(child)?.toUpperCase() !== 'EPSG') continue;
    // The code is the clause's numeric argument. WKT1 quotes it ("32612"),
    // WKT2 does not (32612); the AST carries the former as a string child and
    // the latter as a number child, so read whichever is present.
    const code = firstNumericArg(child);
    if (code !== undefined && Number.isFinite(code) && code >= 1024 && code <= 99999) found = code;
  }
  return found;
}

/** The first numeric argument of a node — a number child, or a numeric string. */
function firstNumericArg(node: WktNode): number | undefined {
  for (const child of node.children) {
    if (child.type === 'number') return child.value;
    // Skip the leading name string ("EPSG"); a later numeric string is the code.
    if (child.type === 'string' && /^\d+$/.test(child.value.trim())) return Number(child.value);
  }
  return undefined;
}

/**
 * Clauses whose units are not the projected CRS's own: the base geographic CRS
 * (its angular unit, its ellipsoid's length unit), and the projection and its
 * parameters (a false easting in metres on a foot grid).
 */
const FOREIGN_UNIT_SCOPES: ReadonlySet<string> = new Set([
  'GEOGCS', 'GEOGCRS', 'GEOGRAPHICCRS', 'BASEGEOGCRS', 'BASEGEODCRS', 'PARAMETER', 'CONVERSION', 'PROJECTION',
]);

/**
 * The LAST linear unit clause among `candidates` (document order), returning
 * its name + scale. WKT1 `UNIT` and WKT2 `LENGTHUNIT` are read; `ANGLEUNIT` is
 * not. A node qualifies only when it has a quoted name and a numeric scale.
 * The caller passes the horizontal slice of a tree whose BOUNDCRS wrappers were
 * already reduced to their source CRS, so a target CRS's unit is never seen.
 * A unit inside a {@link FOREIGN_UNIT_SCOPES} clause is skipped: a WKT1 PROJCS
 * with no UNIT of its own otherwise took its GEOGCS degree as a linear unit.
 */
function lastLinearUnit(candidates: readonly WktNode[]): { name: string; scale: number } | undefined {
  const scopes = candidates.filter((n) => FOREIGN_UNIT_SCOPES.has(n.keyword));
  const inForeignScope = (n: WktNode): boolean =>
    scopes.some((s) => s.start < n.start && n.start < (s.end ?? Infinity));
  let result: { name: string; scale: number } | undefined;
  for (const n of candidates) {
    // WKT1 spells the unit `UNIT[...]`; WKT2 (ISO 19162, emitted by modern
    // GDAL/PDAL) spells the linear unit `LENGTHUNIT[...]`. Accept both — reading
    // only `UNIT` silently dropped a declared foot unit and defaulted to metre,
    // reporting every distance 3.28x too small on a WKT2 foot-CRS file.
    if (n.keyword !== 'UNIT' && n.keyword !== 'LENGTHUNIT') continue;
    if (inForeignScope(n)) continue;
    const name = wktNodeName(n);
    if (name === undefined) continue;
    const scale = wktFirstNumber(n);
    if (scale === undefined) continue;
    result = { name, scale };
  }
  return result;
}

/**
 * The horizontal unit of a WKT unit clause with a valid factor. The factor is
 * the unit: it is named metre, foot or US survey foot only when it is that
 * unit within 1e-9 m (writers emit the US survey foot at limited precision),
 * and then carries the exact factor. Any other factor keeps its declared value
 * with the token 'unknown', and is a valid unit (`linearUnitByFactor`). A name
 * is never matched as a substring ("centimetre" is not a metre), and a name
 * that spells a different named unit than its factor is noted, not obeyed.
 */
function horizontalUnitOf(name: string, scale: number): { unit: CrsLinearUnit; toMetres: number; note?: string } {
  const named = namedUnitForFactor(scale);
  const spelled = namedUnitForName(name);
  const note = spelled !== undefined && spelled !== named
    ? `Declared horizontal unit name "${name}" disagrees with its factor (${scale} m per unit); the factor is used`
    : named === undefined ? `Declared horizontal unit "${name}" is ${scale} m per unit` : undefined;
  return named
    ? { unit: named, toMetres: metresPerLinearUnit(named), ...(note ? { note } : {}) }
    : { unit: 'unknown', toMetres: scale, ...(note ? { note } : {}) };
}

// ─────────────────────────────────────────────────────────────────────────────
// GeoTIFF path (LAS 1.0–1.3 fallback)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GeoTIFF GeoKey directory layout — header (4 u16s) then n*4 u16 entries:
 *   header[0] = key revision (always 1)
 *   header[1] = key revision minor
 *   header[2] = minor revision
 *   header[3] = number of keys (n)
 *   entry: { keyId, tiffTag, count, valueOrOffset }
 * When tiffTag == 0, valueOrOffset IS the value (a SHORT).
 * When tiffTag == 34736 (GeoDoubleParams), valueOrOffset is an offset into
 *   the GeoDoubleParams float64 array, with `count` doubles.
 * When tiffTag == 34737 (GeoAsciiParams), valueOrOffset is an offset into
 *   the GeoAsciiParams ASCII array, with `count` chars.
 */
export function crsFromGeoTiff(
  geokeyBytes: Uint8Array,
  geoAsciiBytes: Uint8Array | null,
  geoDoubleBytes: Uint8Array | null,
): CrsInfo {
  const view = new DataView(
    geokeyBytes.buffer,
    geokeyBytes.byteOffset,
    geokeyBytes.byteLength,
  );

  // Each u16 entry is 2 bytes. Need at least 4 u16s (8 bytes) for the header.
  if (geokeyBytes.byteLength < 8) {
    return {
      source: 'geotiff',
      name: 'Unknown CRS (truncated GeoTIFF VLR)',
      linearUnit: 'unknown',
      linearUnitToMetres: 1,
      isGeographic: false,
    };
  }

  const numKeys = view.getUint16(6, true);
  const expectedBytes = 8 + numKeys * 8;
  if (geokeyBytes.byteLength < expectedBytes) {
    return {
      source: 'geotiff',
      name: 'Unknown CRS (truncated GeoTIFF keys)',
      linearUnit: 'unknown',
      linearUnitToMetres: 1,
      isGeographic: false,
    };
  }

  let modelType: number | undefined;
  let projectedCrs: number | undefined;
  let geodeticCrs: number | undefined;
  let gtCitationOffset: number | undefined;
  let gtCitationCount: number | undefined;
  let projectedCitationOffset: number | undefined;
  let projectedCitationCount: number | undefined;
  let geodeticCitationOffset: number | undefined;
  let geodeticCitationCount: number | undefined;
  let projLinearUnitCode: number | undefined;
  let geogLinearUnitCode: number | undefined;
  let verticalCrs: number | undefined;
  let verticalUnitCode: number | undefined;
  let verticalCitationOffset: number | undefined;
  let verticalCitationCount: number | undefined;
  const entries = new Map<number, GeoKeyEntry>();

  for (let i = 0; i < numKeys; i++) {
    const o = 8 + i * 8;
    const keyId = view.getUint16(o, true);
    const tiffTag = view.getUint16(o + 2, true);
    const count = view.getUint16(o + 4, true);
    const value = view.getUint16(o + 6, true);
    if (!entries.has(keyId)) entries.set(keyId, { tag: tiffTag, count, value });

    switch (keyId) {
      case GEOKEY_GT_MODEL_TYPE:           modelType = value; break;
      case GEOKEY_PROJECTED_CRS:           projectedCrs = value; break;
      case GEOKEY_GEODETIC_CRS:            geodeticCrs = value; break;
      case GEOKEY_GT_CITATION:
        if (tiffTag === RECORD_ID_GEO_ASCII_PARAMS) {
          gtCitationOffset = value;
          gtCitationCount = count;
        }
        break;
      case GEOKEY_PROJECTED_CITATION:
        if (tiffTag === RECORD_ID_GEO_ASCII_PARAMS) {
          projectedCitationOffset = value;
          projectedCitationCount = count;
        }
        break;
      case GEOKEY_GEODETIC_CITATION:
        if (tiffTag === RECORD_ID_GEO_ASCII_PARAMS) {
          geodeticCitationOffset = value;
          geodeticCitationCount = count;
        }
        break;
      case GEOKEY_PROJ_LINEAR_UNITS:
        projLinearUnitCode = value;
        break;
      case GEOKEY_GEOGRAPHIC_LINEAR_UNITS:
        geogLinearUnitCode = value;
        break;
      case GEOKEY_VERTICAL_CRS:
        verticalCrs = value;
        break;
      case GEOKEY_VERTICAL_UNITS:
        verticalUnitCode = value;
        break;
      case GEOKEY_VERTICAL_CITATION:
        if (tiffTag === RECORD_ID_GEO_ASCII_PARAMS) {
          verticalCitationOffset = value;
          verticalCitationCount = count;
        }
        break;
    }
  }

  // GeoTIFF codes 0 and 32767 are placeholders meaning "none" and
  // "user-defined": in both cases the file declared NO code, so surfacing one
  // invents an identity. `verticalDatumLabel` already rejects the same pair on
  // the vertical axis; the horizontal axis never got the check, and printed
  // `EPSG:32767` as though it were a real CRS.
  const realCode = (v: number | undefined): number | undefined =>
    v !== undefined && v > 0 && v !== 32767 ? v : undefined;
  const projected = realCode(projectedCrs);
  const geodetic = realCode(geodeticCrs);

  /*
   * GTModelTypeGeoKey (1024) is OPTIONAL — a GeographicTypeGeoKey on its own is
   * a legal georeference, and plenty of writers emit exactly that. Treating its
   * absence as "not geographic" made a lat/lon file resolve as PROJECTED with a
   * metre factor, which is not a labelling problem: the measurement guard reads
   * that kind, so distances computed over degrees were displayed in metres and
   * saved (0.001 deg of latitude is ~111 m).
   *
   * The kind is recoverable without key 1024, because the key that CARRIES the
   * code already states it: 3072 is ProjectedCSTypeGeoKey, 2048 is
   * GeographicTypeGeoKey. A projected CRS commonly names its base geographic
   * CRS in 2048 as well, so the projected key wins when both are present.
   */
  const epsg = projected ?? geodetic;
  // Model type 3 is geocentric; so is a geocentric code with no model type.
  const geocentric = modelType === 3 || (modelType === undefined && projected === undefined && isGeocentricEpsg(geodetic));
  const isGeographic =
    !geocentric && (modelType !== undefined
      ? modelType === 2
      : projected === undefined && geodetic !== undefined);
  const projectedCitation = readGeoTiffCitation(
    geoAsciiBytes,
    projectedCitationOffset,
    projectedCitationCount,
  );
  // GTCitationGeoKey (1026) is the citation for the CRS the file is in. libLAS
  // 1.2 writes a name there and leaves 3073 unset, so it is the only citation a
  // file like utm15.las carries. readGeoTiffCitation stops at the `|` GeoTIFF
  // terminator and returns undefined for an empty or whitespace-only run, so a
  // blank 1026 falls through to the names below.
  const gtCitation = readGeoTiffCitation(
    geoAsciiBytes,
    gtCitationOffset,
    gtCitationCount,
  );
  const citation = projectedCitation ?? readGeoTiffCitation(
    geoAsciiBytes,
    geodeticCitationOffset,
    geodeticCitationCount,
  );

  // GeogLinearUnitsGeoKey (2052) is the linear unit of a geographic or
  // geocentric CRS. A projected CRS's unit is ProjLinearUnitsGeoKey (3076)
  // alone: a 2229 file (US survey feet) with only 2052=9001 read as metres.
  const linearUnitCode = isGeographic || geocentric ? projLinearUnitCode ?? geogLinearUnitCode : projLinearUnitCode;
  const mappedUnit = linearUnitCode !== undefined ? GEOTIFF_LINEAR_UNITS[linearUnitCode] : undefined;
  // A declared but unsupported unit (9095 British foot, say) resolves to
  // 'unknown' so that unit checks refuse it.
  //
  // With no key at all, the unit is the one the EPSG code defines, not an
  // assumed metre: EPSG:2264 is in US survey feet. impliedProjectedLinearUnit
  // answers from the EPSG table, and 'unknown' for a code it cannot vouch for.
  //
  // A 3076 that names another unit than the projected code defines is a
  // contradiction no reader can settle (3072=2229 with 3076=9001 is either a
  // foot grid mislabelled metres or the reverse, 3.28x apart). The unit is
  // withheld and the note says why.
  const declaredButUnresolved = linearUnitCode !== undefined && mappedUnit === undefined;
  const code = isGeographic || geocentric ? undefined : epsgCrsKind(epsg);
  const codeUnit = code?.kind === 'projected' ? code.unit : null;
  let linearUnit: CrsLinearUnit;
  let linearUnitNote: string | undefined;
  // A 3072 that holds a code the table knows is not projected (4326, 4269,
  // the vertical 5703) names no projected CRS, so no unit is read for it: a
  // 3076=9001 beside it read degrees as metres.
  const codeNotProjected = code !== undefined && projected !== undefined && code.kind !== 'unknown' && code.kind !== 'projected';
  if (codeNotProjected) {
    linearUnit = 'unknown';
    linearUnitNote = `ProjectedCRSGeoKey (3072) holds EPSG:${epsg}, ${code.kind === 'engineering' ? 'an' : 'a'} ${code.kind} CRS, not a projected one; the linear unit is withheld`;
  } else if (mappedUnit !== undefined && codeUnit !== null && codeUnit !== mappedUnit) {
    linearUnit = 'unknown';
    linearUnitNote = unitKeyContradictionNote('ProjLinearUnitsGeoKey (3076)', mappedUnit, epsg, codeUnit);
  } else if (mappedUnit !== undefined) linearUnit = mappedUnit;
  else if (isGeographic || declaredButUnresolved) linearUnit = 'unknown';
  else linearUnit = impliedProjectedLinearUnit(epsg);
  const linearUnitToMetres = metresPerLinearUnit(linearUnit);

  // A citation only names THIS CRS when it is the projected one. GeoTIFF
  // citations are free text, and a projected file that carries only a
  // GeogCitation ("WGS 84") was taking it as the CRS's own name, so a UTM zone
  // 29N survey displayed as "WGS 84 (EPSG:32629)", which a reader is entitled
  // to read as EPSG:4326 and degrees. A geographic CRS is still free to use its
  // geographic citation, because there it does describe the CRS.
  //
  // Projected name precedence, highest first:
  //   1. ProjectedCSCitationGeoKey (3073), which by definition names this
  //      projected CRS;
  //   2. the curated registry label for the EPSG code, which carries the datum;
  //   3. wellKnownCrsName, the systematic WGS 84 UTM naming that covers every
  //      zone the registry does not list;
  //   4. GTCitationGeoKey (1026);
  //   5. the bare `EPSG:<code>`.
  //
  // 1026 ranks below both code-derived names because GTCitationGeoKey
  // guarantees only free text describing the CRS the file is in, not that the
  // text names the projected CRS: a 32615 file whose 1026 reads "NAD83" would
  // otherwise print a geographic datum name over a metre grid. A geographic
  // CRS takes its 2049 first, and 1026 only when it has no code: "NAD83" beside
  // 4326 may be another datum.
  //
  // A WKT VLR outranks all five: `parseCrsFromVlrs` takes the WKT name and
  // reads the GeoKeys only for vertical fields.
  const codeDerivedName =
    (isGeographic ? undefined : curatedProjectedName(epsg)) ?? wellKnownCrsName(epsg);
  const generalName = isGeographic && epsg !== undefined ? undefined : plainCitation(gtCitation);
  const baseName = (isGeographic ? citation : projectedCitation) ?? codeDerivedName ?? generalName;
  // A Mercator defined by parameters: its scale is checked at the scan's position.
  const mercator = projected === undefined && !isGeographic && !geocentric
    ? mercatorOfGeoKeys(entries, geoDoubleBytes, linearUnitToMetres) : undefined;
  let name: string;
  if (baseName === undefined) {
    name = epsg ? `EPSG:${epsg}` : 'Unknown CRS';
  } else if (epsg) {
    name = `${baseName} (EPSG:${epsg})`;
  } else {
    name = baseName;
  }

  // Vertical datum: a real EPSG (verticalDatumLabel rejects the 0 / 32767
  // placeholders), else fall back to the citation text when present.
  let verticalEpsg: number | undefined;
  let verticalDatum = verticalCrs != null ? verticalDatumLabel(verticalCrs) : undefined;
  const vCite = readGeoTiffCitation(geoAsciiBytes, verticalCitationOffset, verticalCitationCount);
  if (verticalDatum) {
    verticalEpsg = verticalCrs;
    // A citation that says more than the code ("NAVD88 local adjustment") is the label.
    if (saysMoreThanCode(vCite, verticalEpsg)) verticalDatum = vCite;
  } else if (vCite) verticalDatum = vCite;
  const verticalReferenceConflict = verticalNameConflict(vCite, verticalEpsg);
  // The code names the datum, not the geoid model; the citation may
  // ("NAVD88 - Geoid09 (Meters)"). A compound CRS states it in 1026.
  const verticalGeoid = verticalDatum ? geoidModelIn(vCite) ?? geoidModelIn(gtCitation) : undefined;

  // Vertical unit (VerticalUnitsGeoKey 4099). A recognised 4099 is used; with
  // no 4099 the unit the vertical EPSG code defines applies (6360 is NAVD88
  // in US survey feet). With neither it stays undefined so callers fall back
  // to the horizontal linear unit (the GeoTIFF default). A 4099 that
  // contradicts the code's own unit resolves to unknown and is reported.
  let declaredVerticalUnit: CrsLinearUnit | undefined;
  if (verticalUnitCode !== undefined) declaredVerticalUnit = GEOTIFF_LINEAR_UNITS[verticalUnitCode] ?? 'unknown';
  const vUnit = resolveVerticalUnit(declaredVerticalUnit, verticalEpsg);
  if (verticalEpsg !== undefined) verticalDatum = labelInUnit(verticalDatum, verticalEpsg, vUnit);

  return {
    source: 'geotiff',
    name,
    epsg,
    linearUnit,
    linearUnitToMetres,
    ...(linearUnitNote ? { linearUnitNote } : {}),
    ...(mercator !== undefined ? { mercatorScale: 'unchecked' as const } : {}),
    ...(mercator ? { geoKeyMercator: mercator } : {}),
    ...(projLinearUnitCode !== undefined ? projUnitKey(projLinearUnitCode, geoKeyDouble(entries, geoDoubleBytes, GEOKEY_PROJ_LINEAR_UNIT_SIZE)) : {}),
    isGeographic,
    verticalEpsg,
    verticalDatum,
    ...(verticalGeoid ? { verticalGeoid } : {}),
    ...(verticalReferenceConflict ? { verticalReferenceConflict } : {}),
    ...verticalUnitFields(vUnit),
    ...(namesDepth(vCite) ? { verticalAxisDown: true } : {}),
    ...(geocentric ? { geocentric: true } : {}),
  };
}

/** The unit of ProjLinearUnitsGeoKey (3076), by name or by size. `ownSize` is the size of a unit the file defines itself (32767). */
function projUnitKey(code: number, ownSize: number | undefined): Pick<CrsInfo, 'projLinearUnitsKey' | 'projLinearUnitsKeyMetres'> {
  const metres = code === 32767 ? ownSize : EPSG_LENGTHS[code];
  const size = metres !== undefined && Number.isFinite(metres) && metres > 0 ? metres : undefined;
  const named = GEOTIFF_LINEAR_UNITS[code] ?? (size && namedUnitForFactor(size));
  return named ? { projLinearUnitsKey: named } : { projLinearUnitsKey: 'unknown', ...(size ? { projLinearUnitsKeyMetres: size } : {}) };
}

/** A named linear unit as a unit note names it. */
const UNIT_WORDS: Readonly<Partial<Record<string, string>>> = {
  metre: 'metres',
  foot: 'international feet',
  'us-survey-foot': 'US survey feet',
};

/**
 * The note for a unit key that names another unit than the EPSG code defines:
 * `who` is the key as the note names it, `declared` its unit, `codeUnit` the
 * unit the code is defined in ('unknown' or 'other' for any unit that is not
 * metres or feet).
 */
export function unitKeyContradictionNote(who: string, declared: string, epsg: number | undefined, codeUnit: string): string {
  const other = 'a unit other than metres or feet';
  return `${who} declares ${UNIT_WORDS[declared] ?? other}, but EPSG:${epsg} is defined in ${UNIT_WORDS[codeUnit] ?? other}; the linear unit is withheld`;
}

/** Parameters for {@link crsFromEpsg}. */
export interface EpsgCrsParams {
  /** Vertical (height) datum EPSG, when the source declares one separately. */
  readonly verticalEpsg?: number;
  /** Whether the horizontal CRS is geographic (degrees). Default false. */
  readonly isGeographic?: boolean;
  /** Display name override. Default `EPSG:<code>`. */
  readonly name?: string;
  /**
   * Linear unit override. Default: the unit the projected code defines (see
   * {@link impliedProjectedLinearUnit}), 'unknown' when it is not one we know,
   * and 'unknown' for a geographic CRS.
   */
  readonly linearUnit?: CrsLinearUnit;
}

/**
 * Build a {@link CrsInfo} from EPSG codes alone — for sources that georeference
 * by authority code rather than by WKT or GeoTIFF tags (e.g. an EPT `ept.json`
 * `srs` with `horizontal` / `vertical` codes and no `wkt`). The vertical datum
 * is carried through identically to the GeoTIFF path (real code → known name or
 * `EPSG:<code>`; 0 / 32767 rejected), so a streamed dataset that declares its
 * datum by code surfaces it exactly like an uploaded file would.
 */
export function crsFromEpsg(horizontalEpsg: number, params: EpsgCrsParams = {}): CrsInfo {
  const isGeographic = params.isGeographic ?? false;
  const linearUnit: CrsLinearUnit =
    params.linearUnit ?? (isGeographic ? 'unknown' : impliedProjectedLinearUnit(horizontalEpsg));
  // verticalDatumLabel returns undefined for the placeholder codes (0 / 32767),
  // so a bogus vertical code never produces a datum or a verticalEpsg.
  const verticalDatum = params.verticalEpsg != null ? verticalDatumLabel(params.verticalEpsg) : undefined;
  const verticalEpsg = verticalDatum ? params.verticalEpsg : undefined;
  // The vertical code carries its own unit (6360 is NAVD88 in US survey feet).
  const vUnit = resolveVerticalUnit(undefined, verticalEpsg);
  return {
    source: 'epsg',
    name: params.name ?? `EPSG:${horizontalEpsg}`,
    epsg: horizontalEpsg,
    linearUnit,
    linearUnitToMetres: metresPerLinearUnit(linearUnit),
    isGeographic,
    verticalEpsg,
    verticalDatum,
    verticalLinearUnit: vUnit.unit,
    verticalUnitToMetres: vUnit.toMetres,
    ...(isGeocentricEpsg(horizontalEpsg) ? { geocentric: true } : {}),
  };
}

/**
 * The curated registry's label for a PROJECTED EPSG code, or undefined when the
 * code is unregistered or registered as geographic. `getCrsEntry` is the same
 * catalogue the CRS-override picker offers by name and `resolveHorizontalDatum`
 * reads for a GeoTIFF-keyed file's datum, so one code resolves to one name
 * across those seams. Its labels carry the datum ("NAD83 / UTM zone 15N"); a
 * zone name without one is ambiguous, because UTM zone 15N exists on NAD83,
 * WGS 84 and NAD27 alike.
 */
function curatedProjectedName(epsg: number | undefined): string | undefined {
  if (epsg === undefined) return undefined;
  const entry = getCrsEntry(epsg);
  return entry?.kind === 'projected' ? entry.label : undefined;
}

/**
 * The name a well-known EPSG code fully determines, or undefined.
 *
 * The WGS 84 UTM ranges are systematic (326zz is zone zz north, 327zz is zone
 * zz south), so the code names the CRS exactly, with no catalog and no
 * guesswork. This covers all 120 zones, including the ones the curated registry
 * does not list. Worth stating outright because the alternative was a writer's
 * free-text citation, which is how a projected scan came to be labelled with
 * its base geographic CRS.
 */
function wellKnownCrsName(epsg: number | undefined): string | undefined {
  if (epsg === undefined) return undefined;
  const zone = epsg % 100;
  if (zone < 1 || zone > 60) return undefined;
  const band = Math.floor(epsg / 100);
  if (band === 326) return `WGS 84 / UTM zone ${zone}N`;
  if (band === 327) return `WGS 84 / UTM zone ${zone}S`;
  return undefined;
}

function readGeoTiffCitation(
  asciiBytes: Uint8Array | null,
  offset: number | undefined,
  count: number | undefined,
): string | undefined {
  if (!asciiBytes || offset === undefined || count === undefined) return undefined;
  if (offset + count > asciiBytes.byteLength) return undefined;
  let s = '';
  for (let i = 0; i < count; i++) {
    const c = asciiBytes[offset + i];
    if (c === 0 || c === 0x7c) break; // GeoTIFF uses | as a citation separator
    s += String.fromCharCode(c);
  }
  return s.trim() || undefined;
}

/** Longest name taken from the general citation, in characters. */
const MAX_CITATION_NAME = 120;

/** The general citation as one line of plain text of bounded length: a writer can put any text there. */
function plainCitation(text: string | undefined): string | undefined {
  const line = text?.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim();
  if (!line) return undefined;
  return line.length > MAX_CITATION_NAME ? `${line.slice(0, MAX_CITATION_NAME - 1).trimEnd()}…` : line;
}

// ─────────────────────────────────────────────────────────────────────────────
// Units implied by an EPSG code
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The linear unit a projected EPSG code defines when the source states no unit
 * of its own, read from the EPSG table (`epsgCrsKind`, the same table the
 * override path reads): metre, international foot or US survey foot. A code
 * in any other unit, a code that is not projected, and a code the table does
 * not hold are 'unknown'. A code like 2264 (NAD83 / North Carolina ftUS) is
 * in US survey feet. No code is presumed metric. Web Mercator
 * (3857) and World Mercator (3395) are metres here; the measurement verdict
 * refuses their grid metres separately.
 */
export function impliedProjectedLinearUnit(epsg: number | undefined): CrsLinearUnit {
  const code = epsgCrsKind(epsg);
  if (code.kind !== 'projected') return 'unknown';
  switch (code.unit) {
    case 'metre':
    case 'foot':
    case 'us-survey-foot':
      return code.unit;
    default:
      return 'unknown';
  }
}

/** Map a metres-per-unit factor back to the unit token, or undefined if it is not one we name. */
function unitForMetresPerUnit(m: number): CrsLinearUnit | undefined {
  for (const u of ['metre', 'foot', 'us-survey-foot'] as const) {
    if (Math.abs(metresPerLinearUnit(u) - m) < 1e-12) return u;
  }
  return undefined;
}

/**
 * The named unit a declared factor IS, within the precision writers emit the
 * three named units at (1e-9 m, which still separates the two feet by 600x).
 * Undefined for any other factor: a centimetre, a yard or a kilometre is a
 * valid length unit, but not one of the three the app names.
 */
function namedUnitForFactor(m: number): CrsLinearUnit | undefined {
  for (const u of ['metre', 'foot', 'us-survey-foot'] as const) {
    if (Math.abs(metresPerLinearUnit(u) - m) < 1e-9) return u;
  }
  return undefined;
}

/**
 * The named unit a unit NAME spells, matched as a whole name so "centimetre"
 * or "kilometre" never reads as a metre. Used only to notice a name that
 * disagrees with its factor; the factor decides the unit.
 */
export function namedUnitForName(name: string | undefined): CrsLinearUnit | undefined {
  const n = (name ?? '').trim().toLowerCase().replaceAll('_', ' ');
  if (/^(us survey foot|us survey feet|foot us|ftus|us foot|us feet|survey foot)$/.test(n)) return 'us-survey-foot';
  if (/^(foot|feet|ft|international foot|international feet)$/.test(n)) return 'foot';
  if (/^(metre|meter|metres|meters|m)$/.test(n)) return 'metre';
  return undefined;
}

/**
 * A vertical unit as the source declares it: the name it gives (when any) and
 * its metres-per-unit factor exactly as written. A factor that is not finite
 * and positive marks a unit that was declared but cannot be read as a length.
 */
export interface DeclaredVerticalUnit {
  readonly name?: string;
  readonly toMetres: number;
}

/** Outcome of {@link resolveVerticalUnit}. */
export interface VerticalUnitResolution {
  readonly unit?: CrsLinearUnit;
  readonly toMetres?: number;
  /** Set when a declared unit could not be read as a length unit. */
  readonly conflict?: string;
  /** Set when a declared unit overrides the unit the vertical code defines, or its name disagrees with its factor. */
  readonly note?: string;
  /** Label of the same-datum code in the declared unit (6360 for 5703 in ftUS), when one is known. */
  readonly datumLabel?: string;
}

/**
 * Resolve the vertical unit from an explicitly declared unit (when any) and
 * the vertical EPSG code. A declared length unit is the unit, as GDAL and
 * libgeotiff read VerticalUnitsGeoKey: 5703 (NAVD88) with 4099 = 9003 is
 * NAVD88 height in US survey feet (EPSG:6360), the common encoding of it.
 * When it differs from the code's own unit, `note` records the override and
 * `datumLabel` names the same-datum variant in that unit if one is known.
 * With no declared unit, the code's own unit applies.
 *
 * A declaration is a unit token (a GeoKey code already mapped) or a name and
 * factor read from WKT. The FACTOR is the physical scale, as PROJ reads it:
 * a centimetre is 0.01 m per unit and a yard 0.9144, whatever the token. The
 * token is 'metre', 'foot' or 'us-survey-foot' only when the factor is that
 * unit; any other valid factor keeps its own value with the token 'unknown'.
 * A name that spells a different named unit than the factor ("metre" at
 * 0.3048) does not change the number: the factor is used and `note` says so.
 * A declaration that is not a length unit, or whose factor is missing, zero,
 * negative or non-finite, resolves to 'unknown' with a non-finite factor and
 * a `conflict`, which every vertical-scale gate reads as invalid. It is never
 * replaced by the code's unit or the horizontal unit: the source stated a
 * vertical unit, and stated it wrongly.
 */
export function resolveVerticalUnit(
  declared: CrsLinearUnit | DeclaredVerticalUnit | undefined,
  verticalEpsg: number | undefined,
): VerticalUnitResolution {
  const known = knownVerticalCrs(verticalEpsg);
  const implied = known ? unitForMetresPerUnit(known.metresPerUnit) : undefined;
  if (declared === undefined) {
    return implied ? { unit: implied, toMetres: known!.metresPerUnit } : {};
  }
  const d: DeclaredVerticalUnit = typeof declared === 'string'
    ? (declared === 'unknown' ? { toMetres: Number.NaN } : { toMetres: metresPerLinearUnit(declared) })
    : declared;
  if (!(Number.isFinite(d.toMetres) && d.toMetres > 0)) {
    const what = d.name ? `Declared vertical unit "${d.name}"` : 'Declared vertical unit';
    return {
      unit: 'unknown',
      toMetres: Number.NaN,
      conflict: `${what} is not a length unit that can be read`,
    };
  }
  const named = namedUnitForFactor(d.toMetres);
  const unit: CrsLinearUnit = named ?? 'unknown';
  const toMetres = named ? metresPerLinearUnit(named) : d.toMetres;
  const spelled = namedUnitForName(d.name);
  const notes: string[] = [];
  if (spelled !== undefined && spelled !== named) {
    notes.push(`Declared vertical unit name "${d.name}" disagrees with its factor (${d.toMetres} m per unit); the factor is used`);
  } else if (named === undefined) {
    notes.push(`Declared vertical unit${d.name ? ` "${d.name}"` : ''} is ${d.toMetres} m per unit`);
  }
  if (implied === undefined || implied === unit) return { unit, toMetres, ...(notes.length ? { note: notes.join('. ') } : {}) };
  const variant = sameDatumVariantInUnit(verticalEpsg, toMetres);
  notes.push(`Declared vertical unit (${named ?? `${toMetres} m per unit`}) overrides the unit of EPSG:${verticalEpsg} (${implied})`);
  return {
    unit,
    toMetres,
    note: notes.join('. '),
    ...(variant !== undefined ? { datumLabel: knownVerticalCrs(variant)!.label } : {}),
  };
}

/** The declared vertical unit a CrsInfo carries, for re-resolving against another vertical code. */
export function declaredVerticalUnitOf(crs: Pick<CrsInfo, 'verticalLinearUnit' | 'verticalUnitToMetres'>): DeclaredVerticalUnit | undefined {
  if (crs.verticalUnitToMetres !== undefined) return { toMetres: crs.verticalUnitToMetres };
  return crs.verticalLinearUnit === undefined ? undefined : crs.verticalLinearUnit === 'unknown' ? { toMetres: Number.NaN } : { toMetres: metresPerLinearUnit(crs.verticalLinearUnit) };
}

/** The CrsInfo vertical fields a {@link VerticalUnitResolution} sets. */
export function verticalUnitFields(v: VerticalUnitResolution): Pick<CrsInfo, 'verticalLinearUnit' | 'verticalUnitToMetres' | 'verticalUnitConflict' | 'verticalUnitNote'> {
  return {
    verticalLinearUnit: v.unit,
    verticalUnitToMetres: v.toMetres,
    ...(v.conflict ? { verticalUnitConflict: v.conflict } : {}),
    ...(v.note ? { verticalUnitNote: v.note } : {}),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Metres per one unit of a named CRS linear unit. The single mapping every
 * panel and deliverable uses (via `CrsInfo.linearUnitToMetres`), so a sheet
 * drawn in US survey feet converts with 1200/3937, never the international
 * 0.3048. An unknown unit maps to the inert 1 (see {@link toMetres}).
 */
export function metresPerLinearUnit(unit: CrsLinearUnit): number {
  switch (unit) {
    case 'metre': return 1;
    case 'foot': return 0.3048;
    case 'us-survey-foot': return 1200 / 3937;
    case 'unknown': return 1;
  }
}

function readAscii(view: DataView, offset: number, length: number): string {
  let s = '';
  for (let i = 0; i < length; i++) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.trim();
}

function readNullTerminatedBytes(bytes: Uint8Array): string {
  return decodeLasText(bytes);
}

const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });

/**
 * Text of a LAS record payload up to its first NUL. OGC WKT names may hold any
 * Unicode character and LAS writers store them as UTF-8, so the bytes are
 * decoded as UTF-8. A payload that is not valid UTF-8 comes from an older
 * single-byte writer and is read one byte per character, as before.
 */
export function decodeLasText(bytes: Uint8Array): string {
  let end = bytes.indexOf(0);
  if (end < 0) end = bytes.length;
  const body = bytes.subarray(0, end);
  try {
    return UTF8_STRICT.decode(body);
  } catch {
    let s = '';
    for (let i = 0; i < body.length; i++) s += String.fromCharCode(body[i]);
    return s;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Display + measurement helpers (used by UI + the scan-report card)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compact human label for a unit — for inspector + scan-report rows. Pass the
 * CRS's factor too, so a valid unit that is not one of the named three (a
 * centimetre or kilometre grid) reads by its size rather than as unknown.
 */
export function linearUnitLabel(unit: CrsLinearUnit, byFactor?: { readonly linearUnitByFactor?: boolean; readonly linearUnitToMetres?: number }): string {
  switch (unit) {
    case 'metre': return 'metres';
    case 'foot': return 'international ft';
    case 'us-survey-foot': return 'US survey ft';
    case 'unknown': {
      const f = byFactor?.linearUnitToMetres;
      return byFactor?.linearUnitByFactor === true && f !== undefined && Number.isFinite(f) && f > 0 ? `units of ${f} m` : 'unknown';
    }
  }
}

/**
 * Convert a measurement value from the source CRS's linear units to METRES.
 * Used by the measurement tool so a distance displayed as "15.25 m" is true
 * 15.25 metres regardless of whether the source is metres, intl ft or US ft.
 *
 * When the source unit is `unknown` we pass the value through unchanged — the
 * UI should annotate the value with "(unknown units)" in that case.
 */
export function toMetres(value: number, crs: CrsInfo | null): number {
  if (!crs) return value;
  return value * crs.linearUnitToMetres;
}
