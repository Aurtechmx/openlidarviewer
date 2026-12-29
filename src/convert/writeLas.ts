/**
 * writeLas.ts — minimal, correct binary LAS writers (1.2 and 1.4).
 *
 * `writeLas` writes LAS 1.2 with a Public Header Block, an optional
 * GeoKeyDirectory VLR that records the EPSG code, and point records in the
 * smallest legacy point format that carries the cloud's attributes:
 *
 *   format 0  x y z intensity return/class source-id
 *   format 1  + GPS time
 *   format 2  + RGB
 *   format 3  + GPS time + RGB
 *
 * `writeLas14` writes LAS 1.4 with the extended point record formats —
 * format 6 (no colour), 7 (RGB) or 8 (RGB and near-infrared). The extended records carry the FULL
 * 8-bit classification, where the legacy formats keep only its low 5 bits
 * (`class & 0x1f`, so 64 wraps to 0 rather than stopping at 31); this is
 * also the record family COPC requires, so the 1.4 writer is the foundation
 * for future COPC output.
 *
 * Both writers quantise coordinates as
 * `int32 = round((global - offset) / scale)`. By default the offset is the
 * per-axis floor of the data minimum and the scale is mm for projected data
 * (0.001) or ~1e-7° for geographic, so the integer grid stays well inside int32
 * range while preserving the source precision. A caller may instead supply the
 * source file's own scale and offset (`quantisation`), which are used when they
 * are valid and every coordinate fits int32 under them.
 *
 * Pure data — no DOM. Returns the LAS file as bytes.
 */

import { roundLegacyAngle } from './conversionEvents';
import { asciiFold } from '../export/safeText';
import type { GlobalPoints } from './globalPoints';
import { resolveVerticalGeoKeys } from '../terrain/export/demGeoTiff';
import { globalBounds } from './globalPoints';
import {
  float32HalfSpacing,
  isValidQuantisation,
  quantisationFitsInt32,
  roundHalfAwayFromZero,
  type Quantisation,
} from './lasQuantisation';
import { BUILD_IDENTITY, treeMarker, type BuildIdentity } from '../build/buildIdentity';
import { SCAN_ANGLE_EXTENDED_UNIT_DEG } from '../io/lasDecodeShared';
import { compoundWkt, isUsableWkt, wktForEpsg } from '../io/epsgWkt';
import { extraBytesRecordForRecords } from '../io/lasExtraBytes';
import { CLASS_LOOKUP_RECORD_ID, encodeClassLookup, type ClassLookupEntry } from '../io/lasClassLookup';
import { epsgCrsKind, isGeoTiffEpsgCode } from './epsg';
import { definitionForStatedUnit, type StatedHorizontalUnit } from './epsgUnitConflict';

const HEADER_SIZE = 227; // LAS 1.2 public header block
const HEADER_SIZE_14 = 375; // LAS 1.4 public header block (R15)
const VLR_HEADER_SIZE = 54;
const EVLR_HEADER_SIZE = 60;
/** Largest VLR payload: the record-length field is a uint16. */
const VLR_PAYLOAD_MAX = 0xffff;
const RECORD_LEN: Record<number, number> = { 0: 20, 1: 28, 2: 26, 3: 34 };
const RECORD_LEN_14: Record<number, number> = { 6: 30, 7: 36, 8: 38 };
/** Global-encoding bit 4 — declares the CRS VLR is OGC WKT (LAS 1.4 §2.2). */
const GLOBAL_ENCODING_WKT = 0x10;
/**
 * Global-encoding bit 0 — GPS Time Type. Set ⇒ the `gpsTime` field is Adjusted
 * Standard GPS Time; clear ⇒ GPS Week Time (the obsolete pre-2011 convention).
 * Every COPC / 3DEP / modern LAS source this app reads uses Adjusted Standard,
 * so writing the bit clear (the old default) mislabelled the time semantics.
 */
const GLOBAL_ENCODING_GPS_STANDARD = 0x1;
/**
 * Global-encoding bit 3: the return numbers in the records were generated, not
 * measured (LAS 1.3 and 1.4). LAS 1.2 has no such bit.
 */
const GLOBAL_ENCODING_SYNTHETIC_RETURNS = 0x8;

export interface WriteLasOptions {
  /** EPSG to record in a GeoKeyDirectory VLR. Omitted → no CRS VLR. */
  readonly epsg?: number | null;
  /** Whether the EPSG is a geographic (lat/lon) CRS — picks model type + scale. */
  readonly isGeographic?: boolean;
  /**
   * With no EPSG code to write, record the unit and the heights all the same,
   * under the GeoTIFF value for a user-defined system. The caller sets it for a
   * source that they describe on their own (`unitsHoldWithoutCode`).
   */
  readonly systemWithoutCode?: boolean;
  /**
   * GeoTIFF linear-unit code for a projected CRS (9001 metre, 9002 foot,
   * 9003 US survey foot). Written as ProjLinearUnitsGeoKey so a reader knows
   * the unit even when the EPSG alone is ambiguous. Ignored for geographic.
   */
  readonly linearUnitCode?: number | null;
  /** Vertical (height) datum EPSG (e.g. 5703 NAVD88) → VerticalCSTypeGeoKey. */
  readonly verticalEpsg?: number | null;
  /**
   * GeoTIFF unit code for the VERTICAL axis (9001 metre / 9002 ft / 9003 US
   * ft), independent of the horizontal one. No convert mode moves Z, so this
   * is the SOURCE's vertical unit; null/absent omits VerticalUnitsGeoKey
   * rather than guessing — a wrong vertical unit relabels every elevation by
   * 3.28×.
   */
  readonly verticalUnitCode?: number | null;
  /** Quantisation scale per axis. Defaults: projected 0.001, geographic 1e-7. */
  readonly scale?: [number, number, number];
  /**
   * A scale and offset to write instead of deriving them, normally the source
   * file's own. Used only when both are finite, every scale is positive and
   * every coordinate quantises into int32 under them; otherwise the derived
   * quantisation applies, so a bad value can never produce an overflowed file.
   * Takes precedence over `scale`. See `planQuantisation` for when a caller
   * may supply it.
   */
  readonly quantisation?: Quantisation;
  /**
   * Whether the written `gpsTime` is Adjusted Standard GPS Time (sets
   * global-encoding bit 0). Defaults to `true` — the convention of every modern
   * source this app reads. Set `false` only for genuine legacy GPS Week Time.
   * No effect when the chosen point format carries no GPS time.
   */
  readonly gpsStandardTime?: boolean;
  /**
   * Free-text provenance/caveat note to embed as a LASF_Spec Text Area
   * Description VLR (user id `LASF_Spec`, record id 3 — the LAS spec's
   * plain-text "description of the file content" slot). The converter uses it
   * to stamp an APPROXIMATE-datum caveat INTO the file, so the disclosure
   * travels with the coordinates instead of living only in the UI report: a
   * reprojection across a grid-less/identity datum pair is proj4's honest
   * best-effort, but the metres-to-tens-of-metres approximation must not vanish
   * once the file leaves the app. Written verbatim (folded to 7-bit ASCII, the
   * VLR text encoding) and NUL-terminated. Empty/absent ⇒ no VLR, so the
   * exact-transform path stays byte-clean.
   */
  readonly description?: string | null;
  /**
   * Provenance lines (source SHA-256, CRS origin) appended to the same Text
   * Area Description, one per line after the datum note. Present ⇒ the VLR
   * description field reads `OpenLiDARViewer provenance`.
   */
  readonly provenance?: readonly string[] | null;
  /**
   * When the file is written, for the header's creation day and year (UTC).
   * Absent ⇒ both stay 0, which the specification allows, so the same points
   * give byte-identical output.
   */
  readonly createdAt?: Date | null;
  /**
   * Classification Lookup entries to write as a LASF_Spec record 0 VLR, the
   * producer's descriptions of its class numbers. The caller decides which
   * entries still apply (`classLookupPlan.ts`). Empty or absent writes none.
   */
  readonly classLookup?: readonly ClassLookupEntry[] | null;
}

/** Header creation day of year (1-366) and year in UTC, or 0 and 0 without a date. */
export function lasCreationDate(d: Date | null | undefined): { day: number; year: number } {
  if (!d || !Number.isFinite(d.getTime())) return { day: 0, year: 0 };
  const year = d.getUTCFullYear();
  const day = Math.floor((Date.UTC(year, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(year, 0, 1)) / 86_400_000) + 1;
  return { day, year };
}

/** LAS 1.4 options: everything LAS 1.2 takes, plus the OGC WKT CRS payload. */
export interface WriteLas14Options extends WriteLasOptions {
  /**
   * OGC WKT describing the CRS, normally the source file's own. LAS 1.4 R15
   * requires the CRS as WKT for point formats 6-10, flagged by global-encoding
   * bit 4. A usable WKT given here is written as is; otherwise the writer
   * builds one for `epsg` from the verified definitions in `io/epsgWkt.ts`
   * (with the vertical CRS as a compound when a vertical code is written).
   * When neither yields a definition for a georeferenced output the writer
   * throws {@link LasCrsError} instead of writing GeoKeys under a clear bit 4,
   * which strict readers report as a file with no CRS.
   */
  readonly wkt?: string | null;
  /**
   * What is stated of these coordinates besides their code: degrees or a unit,
   * 'unknown' when the source states none that can be used. A WKT is built from
   * `epsg` only when the code is defined in that unit.
   */
  readonly stated?: StatedHorizontalUnit | null;
  /**
   * Set global-encoding bit 3: the return numbers written were generated. The
   * caller decides from the source's own declaration or from the step that
   * made the return numbers; the writer never copies a source's word.
   */
  readonly syntheticReturnNumbers?: boolean;
}

/** Thrown by {@link writeLas14} when a georeferenced output has no WKT it can write. */
export class LasCrsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LasCrsError';
  }
}

/** How the LAS 1.4 writer records the CRS, or why it cannot. */
export type Las14CrsPlan =
  | {
      readonly ok: true;
      /** The WKT written, or null for an output with no CRS at all. */
      readonly wkt: string | null;
      /** `source`: the caller's WKT; `constructed`: built from `epsg`; `none`: no CRS. */
      readonly origin: 'source' | 'constructed' | 'none';
      /** True when the constructed WKT is a compound of the horizontal and vertical CRS. */
      readonly compound: boolean;
      /** True when the WKT is too long for a VLR and goes in an extended VLR. */
      readonly evlr: boolean;
      /** True when a WKT was given but was not usable, so one was built from `epsg`. */
      readonly sourceWktRejected: boolean;
    }
  | {
      readonly ok: false;
      /** `no-definition`: no WKT is held for the code; `other`: any other refusal. */
      readonly reason: 'no-definition' | 'other';
      readonly message: string;
      /** The reason alone, without the statement that nothing was written. */
      readonly detail: string;
    };

/** The vertical CRS code and unit code the GeoKey VLR records for these options. */
export function writtenVertical(opts: WriteLasOptions): { code: number | null; unit: number | null } {
  const keys = buildVerticalGeoKeys(opts);
  return {
    code: keys.find(([id]) => id === 4096)?.[1] ?? null,
    unit: keys.find(([id]) => id === 4099)?.[1] ?? null,
  };
}

const UNIT_LABEL: Record<number, string> = { 9001: 'metres', 9002: 'feet', 9003: 'US survey feet' };
export const unitLabel = (code: number | null): string => (code != null ? UNIT_LABEL[code] ?? `unit ${code}` : 'an unknown unit');

/** The GeoTIFF unit code of the horizontal axes, 'degree' for a geographic CRS, or null when not known. */
function horizontalUnit(opts: WriteLasOptions, epsg: number | null): number | 'degree' | null {
  if (opts.isGeographic === true) return 'degree';
  if (opts.linearUnitCode != null && opts.linearUnitCode > 0) return opts.linearUnitCode;
  const info = epsgCrsKind(epsg);
  if (info.kind === 'geographic') return 'degree';
  if (info.kind !== 'projected') return null;
  return info.unit === 'metre' ? 9001 : info.unit === 'foot' ? 9002 : info.unit === 'us-survey-foot' ? 9003 : null;
}

const COMPOUND_ROOT = /^(COMPD_CS|COMPOUNDCRS)\s*\[/i;

/** True for a source WKT that LAS 1.4 writes as it is, its vertical part included. */
export function isCompoundSourceWkt(wkt: string | null | undefined): boolean {
  return isUsableWkt(wkt) && COMPOUND_ROOT.test(wkt.trim());
}

const LAS12_ALTERNATIVE = ' Choose LAS 1.2, which records it as GeoTIFF keys.';

/**
 * Decide the OGC WKT a LAS 1.4 file carries. Pure, so the converter can refuse
 * with a clear message before any bytes are produced; {@link writeLas14} runs
 * the same plan and throws on a refusal.
 *
 * Readers such as PDAL take the whole CRS from the WKT when bit 4 is set and
 * ignore the GeoKeys, so the WKT must carry the vertical CRS as well:
 *   - a source compound WKT is kept as it is;
 *   - a horizontal WKT (the source's WKT1, else the stored one for `epsg`) is
 *     combined with the stored VERT_CS of the vertical code the GeoKeys
 *     record, which is in the unit of the heights (5703 in US survey feet is
 *     6360);
 *   - a vertical code with no stored VERT_CS is refused, since the WKT would
 *     drop its datum and unit;
 *   - a code whose own unit is not the one the source states is refused, since
 *     the WKT would contradict the coordinates;
 *   - a height unit with no vertical datum is written only when it is the
 *     unit a WKT reader assumes for Z (the horizontal linear unit, or metres
 *     under a geographic CRS); otherwise refused, because no datum is invented
 *     and the heights would be read in the wrong unit.
 * The vertical GeoKeys are still written beside the WKT, with the same code.
 */
export function planLas14Crs(opts: WriteLas14Options): Las14CrsPlan {
  const epsg = opts.epsg != null && Number.isInteger(opts.epsg) && opts.epsg > 0 ? opts.epsg : null;
  const given = opts.wkt != null && opts.wkt.trim().length > 0;
  const usable = given && isUsableWkt(opts.wkt);
  const fit = (wkt: string, origin: 'source' | 'constructed', compound: boolean): Las14CrsPlan => ({
    ok: true, wkt, origin, compound, evlr: utf8(wkt).length + 1 > VLR_PAYLOAD_MAX, sourceWktRejected: given && !usable,
  });
  const refuse = (message: string, reason: 'no-definition' | 'other' = 'other'): Las14CrsPlan =>
    ({ ok: false, reason, detail: message, message: `LAS 1.4 was not written. ${message}` });

  // The source WKT is kept as written: names in it may hold any Unicode
  // character, and the record stores them as UTF-8.
  const source = usable ? (opts.wkt as string).trim() : null;
  if (source != null && COMPOUND_ROOT.test(source)) return fit(source, 'source', true);
  const { wkt: stored, conflict } = definitionForStatedUnit(wktForEpsg(epsg), epsg, opts.stated ?? {});
  const horizontal = source ?? stored;
  if (horizontal == null) {
    if (conflict != null) {
      return refuse(
        `${conflict} A WKT for the code would state a unit the source does not. ` +
          'Assign the EPSG code of the CRS the coordinates are in, or choose LAS 1.2, which records the code as GeoTIFF keys.',
      );
    }
    if (epsg != null) {
      return refuse(
        'Point formats 6 to 10 require the coordinate system as OGC WKT, ' +
          `and this build has no verified WKT definition for EPSG:${epsg}` +
          `${given ? ' (the WKT the source carried is not a usable definition)' : ''}.` +
          (isGeoTiffEpsgCode(epsg)
            ? ' Choose LAS 1.2, which records the EPSG code as GeoTIFF keys, or reproject to a CRS this build defines.'
            : ' Reproject to a CRS this build defines.'),
        'no-definition',
      );
    }
    if (given) {
      return refuse(
        'The WKT the source carried is not a usable coordinate-system definition, ' +
          'and no EPSG code identifies the CRS, so no valid WKT record can be written. Assign the EPSG code of the CRS, ' +
          'or export without a CRS.',
      );
    }
    return { ok: true, wkt: null, origin: 'none', compound: false, evlr: false, sourceWktRejected: false };
  }
  const origin = source != null ? 'source' : 'constructed';

  const vertical = writtenVertical(opts);
  if (vertical.code != null) {
    // A source WKT2 horizontal cannot take a WKT1 VERT_CS; the stored WKT1 for
    // the same code can.
    const compound = compoundWkt(horizontal, vertical.code) ?? (stored != null ? compoundWkt(stored, vertical.code) : null);
    if (compound == null) {
      return refuse(
        `The heights are in vertical CRS EPSG:${vertical.code}, and this build cannot write that vertical CRS into the file's WKT, ` +
          'so a reader of the WKT would lose the vertical datum and unit.' + LAS12_ALTERNATIVE,
      );
    }
    return fit(compound, compound.includes(horizontal) ? origin : 'constructed', true);
  }
  if (vertical.unit != null) {
    const h = horizontalUnit(opts, epsg);
    const assumed = h === 'degree' ? 9001 : h;
    if (assumed !== vertical.unit) {
      return refuse(
        `The heights are declared in ${unitLabel(vertical.unit)} with no vertical datum. A WKT cannot state a vertical unit ` +
          `without a vertical CRS, and a reader of it would take the heights in ${h === 'degree' ? 'metres' : unitLabel(h)}.` +
          LAS12_ALTERNATIVE,
      );
    }
  }
  return fit(horizontal, origin, false);
}

const UTF8 = new TextEncoder();

/** `text` as UTF-8 bytes. */
function utf8(text: string): Uint8Array {
  return UTF8.encode(text);
}

/**
 * Write `text` into a fixed-width char field as UTF-8, NUL-padded. Text longer
 * than the field is cut at the last whole character that fits, so no character
 * is split or replaced. ASCII text is written byte for byte.
 */
function writeFixedString(bytes: Uint8Array, offset: number, len: number, text: string): void {
  const encoded = utf8(text);
  let end = Math.min(len, encoded.length);
  // A UTF-8 continuation byte is 10xxxxxx: step back to a character start.
  if (end < encoded.length) while (end > 0 && (encoded[end] & 0xc0) === 0x80) end--;
  bytes.set(encoded.subarray(0, end), offset);
  bytes.fill(0, offset + end, offset + len);
}

/** Generating Software is a 32-byte char field (LAS 1.2 §2.1, 1.4 §2.2). */
const GENERATING_SOFTWARE_BYTES = 32;

/** The product half of the field, kept whatever else has to go. */
const PRODUCT_NAME = 'OpenLiDARViewer';

/**
 * Compose the Generating Software string for the 32-byte header field.
 *
 * A LAS file that says only `'OpenLiDARViewer converter'` cannot answer which
 * build produced it, while every other export can. The field is fixed-width, so
 * the identity is composed longest-first and each candidate is accepted only if
 * it fits whole:
 *
 *   `OpenLiDARViewer 0.6.2 a1b2c3d`        → release and commit
 *   `OpenLiDARViewer 0.6.2`                → release only
 *   `OpenLiDARViewer`                      → product only
 *
 * A prefix of a commit hash names a build that does not exist, so the commit is
 * dropped entire rather than truncated — and an unresolved commit (the literal
 * `'unknown'`, see buildIdentity.ts) is never written at all. `writeFixedString`
 * would happily cut mid-token; nothing reaches it that has not already fit.
 *
 * A dirty tree is carried as `+dirty` (the same marker `buildIdentityLabel`
 * uses) and, when that does not fit, the COMMIT goes with it. Trimming the
 * marker alone would leave `… 0.6.2 a1b2c3d`, which asserts the file came from
 * that commit when it came from an edited tree — a shorter lie, still a lie.
 */
export function composeGeneratingSoftware(
  id: Pick<BuildIdentity, 'version' | 'commit' | 'dirty'> = BUILD_IDENTITY,
): string {
  const hasCommit = id.commit.length > 0 && id.commit !== 'unknown';
  const commit = hasCommit ? `${id.commit}${treeMarker(id)}` : null;
  const candidates = [
    commit ? `${PRODUCT_NAME} ${id.version} ${commit}` : null,
    `${PRODUCT_NAME} ${id.version}`,
    PRODUCT_NAME,
  ];
  for (const c of candidates) {
    if (c != null && c.length <= GENERATING_SOFTWARE_BYTES) return c;
  }
  return PRODUCT_NAME;
}

/** The Generating Software string THIS build writes into every LAS it emits. */
export function lasGeneratingSoftware(): string {
  return composeGeneratingSoftware();
}

// ── helpers shared by the 1.2 and 1.4 writers ───────────────────────────────

/**
 * Quantisation: offset = floor(min). Scale defaults to mm for projected,
 * ~1e-7° for geographic. The scale is then widened per axis if the extent
 * would otherwise push the int32 grid past its range — this guarantees no
 * coordinate overflow regardless of CRS guess or dataset size (LAS stores
 * X/Y/Z as signed int32, max ≈ 2.147e9; we keep a safety margin at 2.0e9).
 */
export function deriveQuantisation(
  g: GlobalPoints,
  geo: boolean,
  wantScale?: [number, number, number],
  supplied?: Quantisation,
): {
  min: [number, number, number];
  max: [number, number, number];
  scale: [number, number, number];
  offset: [number, number, number];
} {
  const { min, max } = globalBounds(g);
  if (isValidQuantisation(supplied) && g.count > 0 && quantisationFitsInt32(min, max, supplied)) {
    return snappedBounds(min, max, [...supplied.scale], [...supplied.offset]);
  }
  const want = wantScale ?? (geo ? [1e-7, 1e-7, 0.001] : [0.001, 0.001, 0.001]);
  const scale: [number, number, number] = [0, 1, 2].map((a) => {
    const range = max[a] - min[a];
    const needed = range > 0 ? range / 2.0e9 : 0;
    return Math.max(want[a], needed);
  }) as [number, number, number];
  const offset: [number, number, number] = [
    Math.floor(min[0]),
    Math.floor(min[1]),
    Math.floor(min[2]),
  ];
  return snappedBounds(min, max, scale, offset);
}

/**
 * Header bounds must describe the file's CONTENT, i.e. the coordinates a
 * reader reconstructs from the quantised int32 records — not the raw input
 * doubles. Quantisation is monotone (round of a shifted/scaled value), so
 * the extremes survive: snap min/max through the same round-trip the point
 * records take. Raw doubles in the header made strict validators (lasinfo,
 * PDAL) flag points "outside the header bounds" by up to half a scale step.
 */
function snappedBounds(
  min: [number, number, number],
  max: [number, number, number],
  scale: [number, number, number],
  offset: [number, number, number],
): {
  min: [number, number, number];
  max: [number, number, number];
  scale: [number, number, number];
  offset: [number, number, number];
} {
  const snap = (v: number, a: number): number =>
    offset[a] + roundHalfAwayFromZero((v - offset[a]) / scale[a]) * scale[a];
  const qMin: [number, number, number] = [snap(min[0], 0), snap(min[1], 1), snap(min[2], 2)];
  const qMax: [number, number, number] = [snap(max[0], 0), snap(max[1], 1), snap(max[2], 2)];
  return { min: qMin, max: qMax, scale, offset };
}

/**
 * Build the GeoKey entries for a GeoKeyDirectory VLR, keyId-ascending, all
 * SHORT (tiffTag 0, count 1). Returns [] when no CRS can be tagged this way:
 * GeoKey values are uint16, so only EPSG codes that fit can be recorded — a
 * larger code (e.g. some ESRI codes) would corrupt to a wrong CRS, so we omit
 * the VLR rather than write a lie. The caller surfaces a warning.
 */
/**
 * The vertical GeoKeys alone (VerticalCSType + VerticalUnits). A horizontal-only
 * WKT — what `wktForEpsg` produces, and what most source WKTs are — carries no
 * vertical axis, so LAS 1.4 pairs it with these rather than dropping them: a
 * file that declared neither datum nor unit left foot heights on NAVD88 to be
 * read as metres, 3.28× wrong with the provenance gone. No horizontal key is
 * emitted here, so the WKT stays the sole authority on the horizontal frame.
 */
function buildVerticalGeoKeys(opts: WriteLasOptions): Array<[number, number]> {
  const v = opts.verticalEpsg;
  const unit = opts.verticalUnitCode != null && opts.verticalUnitCode > 0 ? opts.verticalUnitCode : null;
  // A vertical unit declared without a vertical CRS is still the unit of the
  // Z values; dropping it would leave a reader to borrow the horizontal unit.
  if (!isGeoTiffEpsgCode(v)) return unit != null ? [[4099, unit]] : [];
  // Beside a coded system, readers (PDAL, GDAL) take the Z unit from the
  // VerticalCSType code and ignore VerticalUnits, so the code written is the one
  // in the unit of the Z values: 5703 with US survey feet is written as 6360.
  const res = resolveVerticalGeoKeys(v, unit, { allowDepth: true });
  switch (res.status) {
    case 'written':
      return [[4096, res.epsg], [4099, res.unitCode]];
    case 'conflict':
      // The code names another unit than the Z values: keep the unit only.
      return [[4099, res.unitCode]];
    case 'omitted':
      if (res.reason === 'no-code-in-unit') return [[4099, res.unitCode as number]];
      // No unit to check the code against, or a code outside the checked
      // table: the source's own declaration passes through unchanged.
      return unit != null ? [[4096, v], [4099, unit]] : [[4096, v]];
    default:
      return [];
  }
}

/** The GeoTIFF value of a model type or a projected system that no code defines. */
const USER_DEFINED = 32767;
const METRE = 9001;

function buildGeoKeys(opts: WriteLasOptions, geo: boolean): Array<[number, number]> {
  const geoKeys: Array<[number, number]> = [];
  if (isGeoTiffEpsgCode(opts.epsg)) {
    geoKeys.push(
      [1024, geo ? 2 : 1], // GTModelType: geographic / projected
      [geo ? 2048 : 3072, opts.epsg], // Geographic/ProjectedCSType
    );
  } else if (opts.systemWithoutCode === true && !geo) {
    // Without a code, PDAL and GDAL read x and y as metres under the projected
    // model type, whatever 3076 states, and they read the vertical code (4096).
    // Under the user-defined model type they read 3076 and 4099 as written, and
    // they do not read 4096.
    if (opts.linearUnitCode === METRE) geoKeys.push([1024, 1], [3072, USER_DEFINED]);
    else geoKeys.push([1024, USER_DEFINED]);
  }
  if (geoKeys.length > 0) {
    if (!geo && opts.linearUnitCode != null && opts.linearUnitCode > 0) {
      geoKeys.push([3076, opts.linearUnitCode]); // ProjLinearUnits (metre/foot/US ft)
    }
    // VerticalUnits is the SOURCE's vertical unit, never derived from the
    // horizontal: no convert mode moves Z, so after a horizontal reprojection
    // to metres a foot-height source still carries foot Z values — the old
    // "match the horizontal, else metres" rule stamped those as metres.
    // Unknown ⇒ omit the key rather than guess.
    geoKeys.push(...buildVerticalGeoKeys(opts));
  }
  // With neither a unit nor heights the user-defined model type says nothing.
  return geoKeys.length > 1 ? geoKeys : [];
}

/** Write a GeoKeyDirectory VLR (header + payload) starting at byte `p`. */
function writeGeoKeyVlr(
  view: DataView,
  bytes: Uint8Array,
  p: number,
  geoKeys: ReadonlyArray<[number, number]>,
): void {
  const geoKeyDataBytes = 8 + geoKeys.length * 8;
  view.setUint16(p, 0, true); // reserved
  writeFixedString(bytes, p + 2, 16, 'LASF_Projection');
  view.setUint16(p + 18, 34735, true); // record id: GeoKeyDirectoryTag
  view.setUint16(p + 20, geoKeyDataBytes, true); // record length after header
  writeFixedString(bytes, p + 22, 32, 'GeoKeyDirectoryTag');
  p += VLR_HEADER_SIZE;
  // GeoKey header: dirVersion=1, revision=1, minorRevision=0, numKeys. LAS
  // 1.4 R16 fixes this record's header at 1,1,0 ("wMinorRevision = 0; //
  // Always"), unlike a GeoTIFF with vertical keys, which declares 1,1,1.
  view.setUint16(p, 1, true);
  view.setUint16(p + 2, 1, true);
  view.setUint16(p + 4, 0, true);
  view.setUint16(p + 6, geoKeys.length, true);
  // Each key entry: keyId, tiffTagLocation=0 (SHORT), count=1, value.
  for (let k = 0; k < geoKeys.length; k++) {
    const eo = p + 8 + k * 8;
    view.setUint16(eo, geoKeys[k][0], true);
    view.setUint16(eo + 2, 0, true);
    view.setUint16(eo + 4, 1, true);
    view.setUint16(eo + 6, geoKeys[k][1] & 0xffff, true);
  }
}

/**
 * LASF_Spec Text Area Description (record id 3) — the LAS spec's free-text
 * "description of the file content" VLR (user id `LASF_Spec`). It is the
 * standard slot for a human-readable note about a file, which is where the
 * converter records an APPROXIMATE-datum caveat so a reader (lasinfo, PDAL)
 * surfaces it.
 */
const TEXT_AREA_DESCRIPTION_RECORD_ID = 3;

/**
 * The Text Area Description payload to actually write, or null to omit the VLR.
 * NUL-terminated ASCII like the WKT VLR; a note too long for the uint16 VLR
 * length field is dropped WHOLE rather than truncated, because a half-sentence
 * caveat can read as a milder claim than the truth. None of the converter's
 * caveats come close to the limit — guarded anyway.
 */
function textAreaPayload(description: string | null | undefined): string | null {
  if (description == null) return null;
  const ascii = asciiFold(description).trim();
  if (ascii.length === 0) return null;
  if (ascii.length + 1 > 0xffff) return null;
  return ascii;
}

/** The Text Area text and its VLR description label: the datum note, then any provenance lines. */
function textArea(opts: WriteLasOptions): { text: string | null; label: string } {
  const lines = opts.provenance?.length ? [opts.description?.trim() ?? '', ...opts.provenance].filter((l) => l !== '') : null;
  return lines
    ? { text: textAreaPayload(lines.join('\n')), label: 'OpenLiDARViewer provenance' }
    : { text: textAreaPayload(opts.description), label: 'OpenLiDARViewer datum note' };
}

/**
 * Write a LASF_Spec Text Area Description VLR (header + NUL-terminated payload)
 * starting at byte `p`. `text` is already folded to ASCII by {@link
 * textAreaPayload}, so the `& 0x7f` here is a no-op guard, and the trailing NUL
 * is the buffer's zero-init (exactly like the OGC WKT VLR).
 */
function writeTextAreaVlr(view: DataView, bytes: Uint8Array, p: number, text: string, label = 'OpenLiDARViewer datum note'): void {
  view.setUint16(p, 0, true); // reserved
  writeFixedString(bytes, p + 2, 16, 'LASF_Spec'); // user id
  view.setUint16(p + 18, TEXT_AREA_DESCRIPTION_RECORD_ID, true); // record id 3
  view.setUint16(p + 20, text.length + 1, true); // record length after header (+NUL)
  writeFixedString(bytes, p + 22, 32, label);
  for (let i = 0; i < text.length; i++) {
    bytes[p + VLR_HEADER_SIZE + i] = text.charCodeAt(i) & 0x7f;
  }
}

/** The Classification Lookup payload to write, or null for none. */
function classLookupPayload(opts: WriteLasOptions): Uint8Array | null {
  return opts.classLookup && opts.classLookup.length > 0 ? encodeClassLookup(opts.classLookup) : null;
}

/** Write a LASF_Spec Classification Lookup VLR (record id 0) starting at byte `p`. */
function writeClassLookupVlr(view: DataView, bytes: Uint8Array, p: number, payload: Uint8Array): void {
  view.setUint16(p, 0, true); // reserved
  writeFixedString(bytes, p + 2, 16, 'LASF_Spec');
  view.setUint16(p + 18, CLASS_LOOKUP_RECORD_ID, true);
  view.setUint16(p + 20, payload.length, true);
  writeFixedString(bytes, p + 22, 32, 'Classification');
  bytes.set(payload, p + VLR_HEADER_SIZE);
}

/**
 * Write scale, offset, and max/min bounds — bytes 131–226, identical layout
 * in every LAS version (bounds are stored MAX-then-MIN per axis).
 */
function writeScaleOffsetBounds(
  view: DataView,
  scale: [number, number, number],
  offset: [number, number, number],
  min: [number, number, number],
  max: [number, number, number],
): void {
  view.setFloat64(131, scale[0], true);
  view.setFloat64(139, scale[1], true);
  view.setFloat64(147, scale[2], true);
  view.setFloat64(155, offset[0], true);
  view.setFloat64(163, offset[1], true);
  view.setFloat64(171, offset[2], true);
  view.setFloat64(179, max[0], true);
  view.setFloat64(187, min[0], true);
  view.setFloat64(195, max[1], true);
  view.setFloat64(203, min[1], true);
  view.setFloat64(211, max[2], true);
  view.setFloat64(219, min[2], true);
}

/**
 * The return number a record holds for stored value `r`, the same clamp both
 * record writers apply: a value below 1 is raised to 1 (the converter warns
 * about it) and one above the field's range `max` is clamped to `max` (LAS 1.2
 * refuses that unless the request allows it).
 */
function writtenReturn(r: number, max: number): number {
  return Math.min(max, Math.max(1, r));
}

/**
 * Highest return number and number of returns a LAS 1.2 record is written
 * with. Its fields have 3 bits, but LAS 1.2 defines a pulse of at most five
 * returns, so a higher value is written as 5 (the converter refuses that unless
 * the request allows it, and records it).
 */
const LEGACY_RETURN_MAX = 5;

/** Highest return number and number of returns the four bits of an extended record hold. */
const EXTENDED_RETURN_MAX = 15;

/**
 * Count points per return number into `slots` header counts. Each count holds
 * the points whose actual return number is exactly that number, so a reader of
 * the header and a reader of the records agree for every return the field can
 * hold. A return above `fieldMax` is written clamped and is counted only when
 * `countClamped` is set: LAS 1.2 leaves it out, so a sixth return written as 5
 * is never folded into count 5. LAS 1.4 has 15 counts for its 15 returns. A
 * missing attribute writes return 1 everywhere.
 */
function tallyByReturn(
  g: Pick<GlobalPoints, 'count' | 'returnNumber'>,
  slots: number,
  fieldMax: number,
  countClamped: boolean,
): Uint32Array {
  const byReturn = new Uint32Array(slots);
  if (g.returnNumber) {
    for (let i = 0; i < g.count; i++) {
      const actual = Math.max(1, g.returnNumber[i]);
      if (actual > fieldMax && !countClamped) continue;
      const r = writtenReturn(actual, fieldMax);
      if (r <= slots) byReturn[r - 1]++;
    }
  } else {
    byReturn[0] = g.count;
  }
  return byReturn;
}

/** Choose the point format from the attributes present. */
export function pickPointFormat(g: GlobalPoints): 0 | 1 | 2 | 3 {
  const color = g.colors != null;
  const gps = g.gpsTime != null;
  if (color && gps) return 3;
  if (color) return 2;
  if (gps) return 1;
  return 0;
}

/** Serialise `g` to a LAS 1.2 file. */
export function writeLas(g: GlobalPoints, opts: WriteLasOptions = {}): Uint8Array {
  const fmt = pickPointFormat(g);
  const recLen = RECORD_LEN[fmt];
  const n = g.count;

  const geo = opts.isGeographic === true;
  const geoKeys = buildGeoKeys(opts, geo);
  const geoKeyDataBytes = geoKeys.length > 0 ? 8 + geoKeys.length * 8 : 0;
  const geoKeyVlrBytes = geoKeyDataBytes > 0 ? VLR_HEADER_SIZE + geoKeyDataBytes : 0;
  // Optional provenance/caveat VLR (Text Area Description) — the CRS GeoKey VLR
  // stays first so readers that assume the GeoKeys lead still find them.
  const { text: descText, label: descLabel } = textArea(opts);
  const descVlrBytes = descText != null ? VLR_HEADER_SIZE + descText.length + 1 : 0;
  const lookup = classLookupPayload(opts);
  const lookupVlrBytes = lookup ? VLR_HEADER_SIZE + lookup.length : 0;
  const vlrCount = (geoKeys.length > 0 ? 1 : 0) + (descText != null ? 1 : 0) + (lookup ? 1 : 0);
  const pointDataOffset = HEADER_SIZE + geoKeyVlrBytes + descVlrBytes + lookupVlrBytes;
  const total = pointDataOffset + n * recLen;

  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  const { min, max, scale, offset } = deriveQuantisation(g, geo, opts.scale, opts.quantisation);

  // ── Public Header Block ────────────────────────────────────────────────
  writeFixedString(bytes, 0, 4, 'LASF');
  view.setUint16(4, 0, true); // file source id
  // Global encoding bit 0 = GPS Time Type: set ⇒ Adjusted Standard GPS Time
  // (the modern default), clear ⇒ GPS Week Time. Only meaningful when this
  // format actually carries GPS time (1 / 3).
  const gpsStd12 = g.gpsTime != null && (opts.gpsStandardTime ?? true);
  view.setUint16(6, gpsStd12 ? GLOBAL_ENCODING_GPS_STANDARD : 0, true);
  // 8..23 Project ID GUID — left zero.
  view.setUint8(24, 1); // version major
  view.setUint8(25, 2); // version minor (LAS 1.2)
  writeFixedString(bytes, 26, 32, 'OpenLiDARViewer');
  writeFixedString(bytes, 58, GENERATING_SOFTWARE_BYTES, lasGeneratingSoftware());
  const created = lasCreationDate(opts.createdAt);
  view.setUint16(90, created.day, true); // file creation day of year (0 without a date)
  view.setUint16(92, created.year, true); // file creation year
  view.setUint16(94, HEADER_SIZE, true); // header size
  view.setUint32(96, pointDataOffset, true); // offset to point data
  view.setUint32(100, vlrCount, true); // number of VLRs
  view.setUint8(104, fmt); // point data record format
  view.setUint16(105, recLen, true); // point data record length
  view.setUint32(107, n >>> 0, true); // legacy number of point records

  // Legacy number of points by return (5 x uint32): exact counts of returns 1 to 5.
  const byReturn = tallyByReturn(g, 5, LEGACY_RETURN_MAX, false);
  for (let r = 0; r < 5; r++) view.setUint32(111 + r * 4, byReturn[r], true);

  writeScaleOffsetBounds(view, scale, offset, min, max);

  // ── GeoKeyDirectory VLR (CRS) ──────────────────────────────────────────
  if (geoKeys.length > 0) {
    writeGeoKeyVlr(view, bytes, HEADER_SIZE, geoKeys);
  }
  // ── Text Area Description VLR (datum caveat), after the GeoKeys ─────────
  if (descText != null) {
    writeTextAreaVlr(view, bytes, HEADER_SIZE + geoKeyVlrBytes, descText, descLabel);
  }
  // ── Classification Lookup VLR, after the description ──────────────────
  if (lookup) writeClassLookupVlr(view, bytes, HEADER_SIZE + geoKeyVlrBytes + descVlrBytes, lookup);

  // ── Point records ──────────────────────────────────────────────────────
  const sx = scale[0];
  const sy = scale[1];
  const sz = scale[2];
  for (let i = 0; i < n; i++) {
    const rp = pointDataOffset + i * recLen;
    view.setInt32(rp, roundHalfAwayFromZero((g.x[i] - offset[0]) / sx), true);
    view.setInt32(rp + 4, roundHalfAwayFromZero((g.y[i] - offset[1]) / sy), true);
    view.setInt32(rp + 8, roundHalfAwayFromZero((g.z[i] - offset[2]) / sz), true);
    view.setUint16(rp + 12, g.intensity ? g.intensity[i] : 0, true);
    // return bits: return number (1–5) | number of returns (1–5)
    const rn = g.returnNumber ? writtenReturn(g.returnNumber[i], LEGACY_RETURN_MAX) : 1;
    const rc = g.returnCount ? writtenReturn(g.returnCount[i], LEGACY_RETURN_MAX) : 1;
    view.setUint8(
      rp + 14,
      (rn & 0x07) | ((rc & 0x07) << 3) | (bit(g.scanDirection, i) << 6) | (bit(g.edgeOfFlightLine, i) << 7),
    );
    // The legacy class byte is the class in bits 0 to 4 with Synthetic,
    // Key-Point and Withheld above it, so writing `class & 0x1f` alone erased
    // all three. Classes above 31 cannot be represented here and wrap; the
    // caller refuses such a write unless it was opted in (legacyClassGuard.ts).
    const cls = g.classification ? g.classification[i] & 0x1f : 0;
    const f = g.classificationFlags ? g.classificationFlags[i] : 0;
    view.setUint8(
      rp + 15,
      cls | ((f & 0x1) << 5) | ((f & 0x2) << 5) | ((f & 0x4) << 5),
    );
    view.setInt8(rp + 16, scanAngleRank(g.scanAngle, i)); // whole degrees
    view.setUint8(rp + 17, g.userData ? g.userData[i] : 0);
    view.setUint16(rp + 18, g.pointSourceId ? g.pointSourceId[i] : 0, true);
    if (fmt === 1 || fmt === 3) {
      view.setFloat64(rp + 20, g.gpsTime ? g.gpsTime[i] : 0, true);
    }
    if (fmt === 2 || fmt === 3) writeRgb(view, fmt === 2 ? rp + 20 : rp + 28, g, i);
  }

  return bytes;
}

/**
 * One point's RGB: the stored 16-bit values when held, else 8 to 16 bit via
 * x257 (v<<8 | v), which the reader's high-byte narrowing undoes exactly.
 */
function writeRgb(view: DataView, at: number, g: GlobalPoints, i: number): void {
  for (let c = 0; c < 3; c++) {
    view.setUint16(at + c * 2, g.rgb16 ? g.rgb16[i * 3 + c] : g.colors ? g.colors[i * 3 + c] * 257 : 0, true);
  }
}

/** One flag bit (0 or 1) from an optional per-point array. */
function bit(a: Uint8Array | undefined, i: number): number {
  return a && a[i] !== 0 ? 1 : 0;
}

/** Legacy scan angle rank: whole degrees, int8, clamped to -90..90. */
function scanAngleRank(a: Float32Array | undefined, i: number): number {
  if (!a || !Number.isFinite(a[i])) return 0;
  return Math.max(-90, Math.min(90, roundLegacyAngle(a[i])));
}

/** Highest extended scan angle, in 0.006 degree steps: 180 degrees. */
const EXTENDED_ANGLE_MAX = 30000;

/** Extended scan angle: degrees → int16 in 0.006° steps, clamped to ±30000. */
function scanAngleExtended(a: Float32Array | undefined, i: number): number {
  if (!a || !Number.isFinite(a[i])) return 0;
  return Math.max(-EXTENDED_ANGLE_MAX, Math.min(EXTENDED_ANGLE_MAX, roundHalfAwayFromZero(a[i] / SCAN_ANGLE_EXTENDED_UNIT_DEG)));
}

/** What the extended scan angle field changes in `count` angles. */
export interface ExtendedAngleChanges {
  /** Angles written as another multiple of 0.006 degrees than the value held. */
  readonly stepped: number;
  /** Angles beyond 180 degrees, written as 180. */
  readonly clipped: number;
  /** Every angle is a whole degree, so rounding the written one gives it back. */
  readonly whole: boolean;
}

/** Count the angles a LAS 1.4 write changes by more than the 32-bit value they are held in allows for. */
export function countExtendedAngleChanges(a: Float32Array | undefined, count: number): ExtendedAngleChanges {
  let stepped = 0;
  let clipped = 0;
  let whole = true;
  for (let i = 0; a && i < count; i++) {
    const v = a[i];
    if (!Number.isFinite(v)) continue;
    if (!Number.isInteger(v)) whole = false;
    if (Math.abs(roundHalfAwayFromZero(v / SCAN_ANGLE_EXTENDED_UNIT_DEG)) > EXTENDED_ANGLE_MAX) clipped++;
    else if (Math.abs(scanAngleExtended(a, i) * SCAN_ANGLE_EXTENDED_UNIT_DEG - v) > float32HalfSpacing(v) + 1e-12) stepped++;
  }
  return { stepped, clipped, whole };
}

/** Points among the first `count` with a return number or number of returns above 15. */
export function countExtendedReturnClamp(returnNumber: Uint8Array | undefined, returnCount: Uint8Array | undefined, count: number): number {
  let n = 0;
  if (returnNumber || returnCount) {
    for (let i = 0; i < count; i++) if ((returnNumber?.[i] ?? 0) > EXTENDED_RETURN_MAX || (returnCount?.[i] ?? 0) > EXTENDED_RETURN_MAX) n++;
  }
  return n;
}

/**
 * Choose the LAS 1.4 extended point format. GPS time is built into the
 * extended record: 8 with near-infrared, 7 with RGB, 6 without either.
 */
export function pickPointFormat14(g: GlobalPoints): 6 | 7 | 8 {
  if (g.nir != null) return 8;
  return g.colors != null ? 7 : 6;
}

/** Extra Bytes per point `g` carries, 0 when none or when they do not divide evenly. */
function extraBytesWidth(g: GlobalPoints): number {
  const e = g.extraBytes;
  if (!e || g.count === 0 || e.length % g.count !== 0) return 0;
  const width = e.length / g.count;
  return RECORD_LEN_14[8] + width <= 0xffff ? width : 0;
}

/** Serialise `g` to a LAS 1.4 file (point format 6, 7 or 8). */
export function writeLas14(g: GlobalPoints, opts: WriteLas14Options = {}): Uint8Array {
  const fmt = pickPointFormat14(g);
  const extra = extraBytesWidth(g);
  const recLen = RECORD_LEN_14[fmt] + extra;
  const n = g.count;
  const geo = opts.isGeographic === true;

  // CRS: OGC WKT, required for point formats 6-10 (LAS 1.4 R15). The payload
  // is null-terminated UTF-8, hence the +1. A WKT too long for the uint16 VLR
  // length goes in an extended VLR after the points instead.
  const plan = planLas14Crs(opts);
  if (!plan.ok) throw new LasCrsError(plan.message);
  const wkt = plan.wkt;
  const wktInEvlr = wkt != null && plan.evlr;
  // With a WKT, the GeoKey VLR carries ONLY the vertical keys: LAS 1.4 permits
  // both VLRs to coexist, and a horizontal-only WKT would otherwise take the
  // vertical datum and unit down with it (see buildVerticalGeoKeys).
  const geoKeys = wkt == null ? buildGeoKeys(opts, geo) : buildVerticalGeoKeys(opts);
  const geoKeyDataBytes = geoKeys.length > 0 ? 8 + geoKeys.length * 8 : 0;
  // The WKT is written as UTF-8 and NUL-terminated; the record length counts
  // encoded bytes, not characters.
  const wktBytes = wkt != null ? utf8(wkt) : null;
  const wktDataBytes = wktBytes != null ? wktBytes.length + 1 : 0;
  const wktVlrBytes = wkt != null && !wktInEvlr ? VLR_HEADER_SIZE + wktDataBytes : 0;
  const wktEvlrBytes = wktInEvlr ? EVLR_HEADER_SIZE + wktDataBytes : 0;
  const geoKeyVlrBytes = geoKeys.length > 0 ? VLR_HEADER_SIZE + geoKeyDataBytes : 0;
  // Optional provenance/caveat VLR (Text Area Description), placed after the CRS
  // VLR(s) so nothing that navigates by the leading WKT/GeoKey VLR is disturbed.
  const { text: descText, label: descLabel } = textArea(opts);
  const descVlrBytes = descText != null ? VLR_HEADER_SIZE + descText.length + 1 : 0;
  // Declared ranges are computed again over the records written: a clip or a
  // sample keeps the parent's descriptor, whose ranges describe the parent.
  const extraRecord = extra > 0 && g.extraBytesRecord
    ? extraBytesRecordForRecords(g.extraBytesRecord, g.extraBytes!, extra, n)
    : undefined;
  const extraVlrBytes = extraRecord ? VLR_HEADER_SIZE + extraRecord.length : 0;
  const lookup = classLookupPayload(opts);
  const lookupVlrBytes = lookup ? VLR_HEADER_SIZE + lookup.length : 0;
  const vlrCount =
    (wktVlrBytes > 0 ? 1 : 0) + (geoKeys.length > 0 ? 1 : 0) + (descText != null ? 1 : 0) + (extraRecord ? 1 : 0) + (lookup ? 1 : 0);
  const pointDataOffset = HEADER_SIZE_14 + wktVlrBytes + geoKeyVlrBytes + descVlrBytes + extraVlrBytes + lookupVlrBytes;
  const evlrOffset = pointDataOffset + n * recLen;
  const total = evlrOffset + wktEvlrBytes;

  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  const { min, max, scale, offset } = deriveQuantisation(g, geo, opts.scale, opts.quantisation);

  // ── Public Header Block (375 bytes) ────────────────────────────────────
  writeFixedString(bytes, 0, 4, 'LASF');
  view.setUint16(4, 0, true); // file source id
  // Global encoding: bit 4 declares the CRS record is OGC WKT — required by the
  // spec for point formats 6+, and set only when a WKT record is written.
  // Bit 0 = GPS Time Type: declare Adjusted Standard GPS Time (the modern
  // convention) unless a caller opts out. Formats 6+ always have the field, but
  // points that hold no time write 0 there, and 0 is no time of either kind,
  // so the bit stays clear, as in LAS 1.2.
  const gpsBit14 = g.gpsTime != null && (opts.gpsStandardTime ?? true) ? GLOBAL_ENCODING_GPS_STANDARD : 0;
  // Bit 3 declares generated return numbers, when the caller says they are.
  const syntheticBit = opts.syntheticReturnNumbers === true ? GLOBAL_ENCODING_SYNTHETIC_RETURNS : 0;
  view.setUint16(6, (wkt != null ? GLOBAL_ENCODING_WKT : 0) | gpsBit14 | syntheticBit, true);
  // 8..23 Project ID GUID — left zero.
  view.setUint8(24, 1); // version major
  view.setUint8(25, 4); // version minor (LAS 1.4)
  writeFixedString(bytes, 26, 32, 'OpenLiDARViewer');
  writeFixedString(bytes, 58, GENERATING_SOFTWARE_BYTES, lasGeneratingSoftware());
  const created = lasCreationDate(opts.createdAt);
  view.setUint16(90, created.day, true); // file creation day of year (0 without a date)
  view.setUint16(92, created.year, true); // file creation year
  view.setUint16(94, HEADER_SIZE_14, true); // header size
  view.setUint32(96, pointDataOffset, true); // offset to point data
  view.setUint32(100, vlrCount, true); // number of VLRs
  view.setUint8(104, fmt); // point data record format
  view.setUint16(105, recLen, true); // point data record length
  // Legacy point count + legacy by-return (bytes 107–135): the spec REQUIRES
  // zero for point formats 6+ — readers must use the uint64 extended fields.
  // (Already zero from the ArrayBuffer init; written out for the audit trail.)
  view.setUint32(107, 0, true);
  for (let r = 0; r < 5; r++) view.setUint32(111 + r * 4, 0, true);

  writeScaleOffsetBounds(view, scale, offset, min, max);

  // 227 start-of-waveform (f64) stays zero (no waveforms). 235 first-EVLR
  // offset (u64) and 243 EVLR count (u32) are set only for an oversized WKT.
  if (wktInEvlr) {
    view.setBigUint64(235, BigInt(evlrOffset), true);
    view.setUint32(243, 1, true);
  }
  view.setBigUint64(247, BigInt(n), true); // extended number of point records
  const byReturn = tallyByReturn(g, 15, 15, true); // 15 × uint64 extended by-return
  for (let r = 0; r < 15; r++) view.setBigUint64(255 + r * 8, BigInt(byReturn[r]), true);

  // ── VLR: OGC WKT, or GeoKeyDirectory alone for a file with no WKT ───────
  if (wkt != null && !wktInEvlr) {
    const p = HEADER_SIZE_14;
    view.setUint16(p, 0, true); // reserved
    writeFixedString(bytes, p + 2, 16, 'LASF_Projection');
    view.setUint16(p + 18, 2112, true); // record id: OGC Coordinate System WKT
    view.setUint16(p + 20, wktDataBytes, true); // record length after header
    writeFixedString(bytes, p + 22, 32, 'OGC Coordinate System WKT');
    // Payload: UTF-8; the trailing NUL terminator is the buffer's zero-init.
    bytes.set(wktBytes!, p + VLR_HEADER_SIZE);
  }
  if (geoKeys.length > 0) {
    // Placed after the WKT VLR when both are present.
    writeGeoKeyVlr(view, bytes, HEADER_SIZE_14 + wktVlrBytes, geoKeys);
  }
  // ── Text Area Description VLR (datum caveat), after the CRS VLR(s) ──────
  if (descText != null) {
    writeTextAreaVlr(view, bytes, HEADER_SIZE_14 + wktVlrBytes + geoKeyVlrBytes, descText, descLabel);
  }
  // ── Extra Bytes description (LASF_Spec record 4), copied as stored ─────
  if (extraRecord) {
    const p = HEADER_SIZE_14 + wktVlrBytes + geoKeyVlrBytes + descVlrBytes;
    writeFixedString(bytes, p + 2, 16, 'LASF_Spec');
    view.setUint16(p + 18, 4, true);
    view.setUint16(p + 20, extraRecord.length, true);
    writeFixedString(bytes, p + 22, 32, 'Extra Bytes');
    bytes.set(extraRecord, p + VLR_HEADER_SIZE);
  }
  // ── Classification Lookup (LASF_Spec record 0), last of the VLRs ───────
  if (lookup) writeClassLookupVlr(view, bytes, HEADER_SIZE_14 + wktVlrBytes + geoKeyVlrBytes + descVlrBytes + extraVlrBytes, lookup);

  // ── Point records (extended layout, 30/36/38 bytes) ───────────────────────
  const sx = scale[0];
  const sy = scale[1];
  const sz = scale[2];
  for (let i = 0; i < n; i++) {
    const rp = pointDataOffset + i * recLen;
    view.setInt32(rp, roundHalfAwayFromZero((g.x[i] - offset[0]) / sx), true);
    view.setInt32(rp + 4, roundHalfAwayFromZero((g.y[i] - offset[1]) / sy), true);
    view.setInt32(rp + 8, roundHalfAwayFromZero((g.z[i] - offset[2]) / sz), true);
    view.setUint16(rp + 12, g.intensity ? g.intensity[i] : 0, true);
    // return bits: return number (1–15, bits 0–3) | number of returns (bits 4–7)
    const rn = g.returnNumber ? writtenReturn(g.returnNumber[i], EXTENDED_RETURN_MAX) : 1;
    const rc = g.returnCount ? writtenReturn(g.returnCount[i], EXTENDED_RETURN_MAX) : 1;
    view.setUint8(rp + 14, (rn & 0x0f) | ((rc & 0x0f) << 4));
    // class flags (0-3) | scanner channel (4-5) | scan direction (6) |
    // edge of flight line (7). Absent fields write 0.
    view.setUint8(
      rp + 15,
      (g.classificationFlags ? g.classificationFlags[i] & 0x0f : 0) |
        ((g.scannerChannel ? g.scannerChannel[i] & 0x03 : 0) << 4) |
        (bit(g.scanDirection, i) << 6) |
        (bit(g.edgeOfFlightLine, i) << 7),
    );
    // FULL 8-bit classification — the extended record's whole reason to
    // exist here: LAS 1.2's 5-bit field wraps class 64/200 to 0/8.
    view.setUint8(rp + 16, g.classification ? g.classification[i] : 0);
    view.setUint8(rp + 17, g.userData ? g.userData[i] : 0);
    // Scan angle: the model holds degrees; the extended record an int16 in
    // 0.006° units (±30000 = ±180°). 0 when the source carried none.
    view.setInt16(rp + 18, scanAngleExtended(g.scanAngle, i), true);
    view.setUint16(rp + 20, g.pointSourceId ? g.pointSourceId[i] : 0, true);
    view.setFloat64(rp + 22, g.gpsTime ? g.gpsTime[i] : 0, true);
    if (fmt !== 6) writeRgb(view, rp + 30, g, i);
    if (g.nir) view.setUint16(rp + 36, g.nir[i], true);
    if (extra > 0) bytes.set(g.extraBytes!.subarray(i * extra, (i + 1) * extra), rp + RECORD_LEN_14[fmt]);
  }

  // ── EVLR: OGC WKT too long for a VLR (record length is a uint64 here) ──
  if (wkt != null && wktInEvlr) {
    const p = evlrOffset;
    view.setUint16(p, 0, true); // reserved
    writeFixedString(bytes, p + 2, 16, 'LASF_Projection');
    view.setUint16(p + 18, 2112, true); // record id: OGC Coordinate System WKT
    view.setBigUint64(p + 20, BigInt(wktDataBytes), true);
    writeFixedString(bytes, p + 28, 32, 'OGC Coordinate System WKT');
    bytes.set(wktBytes!, p + EVLR_HEADER_SIZE);
  }

  return bytes;
}
