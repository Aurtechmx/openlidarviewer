/**
 * crsOrigin.ts — where an export's coordinate system came from, for export
 * provenance.
 *
 * The record is copied from the resolved CRS (`CrsService.current()`); nothing
 * is recomputed. `source` is the resolved CRS's own token (`las-vlr`,
 * `las-evlr`, `user-override`, ...), with a catalogue assertion's label
 * appended (`catalog-tile (swisstopo LV95)`). Every field is `'unknown'` when no CRS was
 * resolved.
 *
 * Pure data: no DOM and no I/O.
 */

import { ownCodeUnitConflict, type RecordUnit } from '../convert/epsgUnitConflict';
import { knownVerticalCrs } from '../geo/height';
import type { CrsKind, CrsSource } from '../geo/CoordinateTypes';

export interface CrsOriginRecord {
  readonly source: string;
  readonly name: string;
  readonly epsg: string;
  readonly verticalDatum: string;
  readonly verticalSource: string;
  /** The unit of the code and the unit the source states, as a sentence, where they are not the same. */
  readonly unitConflict?: string;
}

/** The fields of a resolved CRS the record reads (structural). */
export interface CrsOriginInput extends Partial<RecordUnit> {
  readonly source: string;
  readonly name: string;
  readonly epsg?: number;
  readonly verticalEpsg?: number;
  readonly verticalDatum?: string;
  /** Geoid model the source names beside the datum; the DEM exports write it. */
  readonly verticalGeoid?: string;
  readonly assertedBy?: string;
  /** The resolved CRS's kind; `local` and `unknown` name no known horizontal system. */
  readonly kind?: CrsKind;
}

/**
 * The origin of a CRS the file itself declared (the batch converter has no
 * resolver): its `source` token names how the file carried it. Null when the
 * file declared none.
 */
export function declaredCrsOrigin(
  crs: ({ readonly source: string; readonly name: string; readonly epsg?: number; readonly verticalEpsg?: number; readonly verticalDatum?: string } & Partial<RecordUnit>) | null | undefined,
): CrsOriginInput | null {
  // Local metres a format specification states is not a CRS the file declared.
  if (!crs || crs.source === 'format-specification') return null;
  const { linearUnit, linearUnitToMetres, linearUnitByFactor, projLinearUnitsKey, projLinearUnitsKeyMetres } = crs;
  return {
    linearUnit, linearUnitToMetres, linearUnitByFactor, projLinearUnitsKey, projLinearUnitsKeyMetres,
    // A unit the column names or a point list header state is named as such, not as a CRS record.
    source: crs.source === 'column-names' || crs.source === 'text-header' ? crs.source : `file-${crs.source}`,
    name: crs.name,
    ...(crs.epsg !== undefined ? { epsg: crs.epsg } : {}),
    ...(crs.verticalEpsg !== undefined ? { verticalEpsg: crs.verticalEpsg } : {}),
    ...(crs.verticalDatum !== undefined ? { verticalDatum: crs.verticalDatum } : {}),
  };
}

export function crsOriginOf(resolved: CrsOriginInput | null | undefined): CrsOriginRecord {
  const u = 'unknown';
  if (!resolved) return { source: u, name: u, epsg: u, verticalDatum: u, verticalSource: u };
  const vertical = resolved.verticalEpsg != null ? `EPSG:${resolved.verticalEpsg}` : resolved.verticalDatum;
  const source = resolved.assertedBy ? `${resolved.source} (${resolved.assertedBy})` : resolved.source;
  const unitConflict = ownCodeUnitConflict(resolved);
  return {
    source,
    name: resolved.name,
    epsg: resolved.epsg != null ? `EPSG:${resolved.epsg}` : u,
    verticalDatum: vertical ?? u,
    verticalSource: vertical ? source : u,
    ...(unitConflict ? { unitConflict } : {}),
  };
}

/**
 * Plain words for each CRS source token: every `CrsSource` in
 * `geo/CoordinateTypes.ts`, and the `file-<kind>` tokens of a CRS the file
 * declared to the batch converter (`declaredCrsOrigin`).
 */
const RESOLVED_SOURCE_WORDS: Readonly<Record<CrsSource, string>> = {
  'las-vlr': 'the georeference record in the file (LAS VLR)',
  'las-evlr': 'the extended georeference record in the file (LAS EVLR)',
  'copc-meta': 'the COPC metadata in the file',
  'ept-srs': 'the EPT manifest',
  'tileset-region': 'the region bounding volume of the 3D Tiles tileset',
  'catalog-tile': 'the catalogue entry',
  'text-header': 'the header comment lines of the file',
  'e57-header': 'the coordinate metadata in the E57 file',
  'user-override': 'the CRS set in the app',
  'format-specification': 'the format specification (local metres, no georeference)',
  'column-names': 'the coordinate column names in the file (a unit only, no georeference)',
  'default-assumption': 'the default for the format',
};
/** Every source kind a record can carry: a resolved `CrsSource`, or a `file-<kind>` the file declared. */
export type CrsSourceKind = CrsSource | 'file-wkt' | 'file-geotiff' | 'file-epsg';

const SOURCE_WORDS: Readonly<Record<CrsSourceKind, string>> = {
  ...RESOLVED_SOURCE_WORDS,
  'file-wkt': 'the WKT in the file',
  'file-geotiff': 'the GeoTIFF keys in the file',
  'file-epsg': 'the EPSG code in the file',
};

/** True when `kind` is a source kind with plain words. */
export function isCrsSourceKind(kind: string): kind is CrsSourceKind {
  return Object.prototype.hasOwnProperty.call(SOURCE_WORDS, kind);
}

/** A source token split into its kind and the catalogue label it carries, if any. */
export function splitCrsSource(source: string): { kind: string; label: string | null } {
  const m = /^(\S+) \((.*)\)$/.exec(source);
  return m ? { kind: m[1]!, label: m[2]! } : { kind: source, label: null };
}

/** "the catalogue entry (swisstopo LV95), not the file" or "the georeference record in the file (LAS VLR)". */
function sourcePhrase(source: string): string {
  const { kind, label } = splitCrsSource(source);
  const words = isCrsSourceKind(kind) ? SOURCE_WORDS[kind] : kind;
  if (kind === 'catalog-tile') return `${words}${label ? ` (${label})` : ''}, not the file`;
  return label ? `${words} (${label})` : words;
}

/** "CH1903+ / LV95 (EPSG:2056)", "EPSG:2056", or null when neither is known. */
export function crsNameAndCode(name: string, code: string): string | null {
  const n = name === 'unknown' ? null : name;
  const c = code === 'unknown' ? null : code;
  // A resolved name can already carry its code ("UTM 15N (EPSG:6344)").
  if (n && c && n !== c) return n.includes(c) ? n : `${n} (${c})`;
  return n ?? c;
}
const crsNamed = (name: string, code: string): string => crsNameAndCode(name, code) ?? 'unknown';

/** The sources that state a unit and no coordinate system. */
const UNIT_ONLY_SOURCES: ReadonlySet<string> = new Set<CrsSource>(['format-specification', 'column-names', 'text-header', 'default-assumption']);

/**
 * The horizontal system a README and a passport state for a resolved CRS, or
 * null when it names none. `known` is false for local coordinates and for a
 * source that gives only a unit; a code makes it known whatever its source.
 */
export function horizontalStatement(crs: CrsOriginInput | null | undefined): { readonly name: string; readonly known: boolean } | null {
  const o = crsOriginOf(crs);
  const name = crsNameAndCode(o.name, o.epsg);
  if (!crs || name === null) return null;
  return { name, known: crs.epsg != null || (crs.kind !== 'local' && crs.kind !== 'unknown' && !UNIT_ONLY_SOURCES.has(crs.source)) };
}

/**
 * The vertical datum the passport states: the one the README's CRS origin
 * line names ("vertical datum NAVD88 (EPSG:5703)"), or 'unknown' when the
 * record declares none, as the README then says "vertical datum not declared".
 */
export function passportVerticalDatum(origin: CrsOriginRecord | undefined): { verticalDatum: string; verticalDatumKnown: boolean } {
  const datum = origin?.verticalDatum;
  if (!datum || datum === 'unknown') return { verticalDatum: 'unknown', verticalDatumKnown: false };
  return { verticalDatum: verticalDatumNamed(datum), verticalDatumKnown: true };
}

/** A CRS named as the source of a local-frame file, not the frame it is placed in. */
export function sourceCrsNotPlacedText(v: string): string {
  return `source CRS ${v}, not placed (local frame)`;
}

/** A vertical datum named as the source of recentred local-frame heights, as the Contour_Report says it. */
export function datumNotPlacedText(v: string): string {
  return `heights recentred in the local frame (source: ${v})`;
}

/** The recorded vertical datum with its known name: "LN02 height (EPSG:5728)", or the record's text as it is. */
export function verticalDatumNamed(verticalDatum: string): string {
  const code = /^EPSG:(\d+)$/.exec(verticalDatum);
  const label = code ? knownVerticalCrs(Number(code[1]))?.label : undefined;
  return label ? `${label} (${verticalDatum})` : verticalDatum;
}

/**
 * Where an export's CRS came from, as one plain sentence without a key:
 * "CH1903+ / LV95 (EPSG:2056) from the catalogue entry (swisstopo LV95), not
 * the file; vertical datum LN02 height (EPSG:5728) from the same entry". A
 * code in another unit than the coordinates is followed by both units.
 *
 * The one wording every writer that prints a CRS source uses; `crsOriginLine`
 * adds the "CRS origin:" key. The record's fields stay as they are for the
 * machine-readable copies (JSON, PNG keywords).
 */
export function crsSourceSentence(o: CrsOriginRecord): string {
  return `${crsHorizontalPhrase(o)}; ${crsOriginVerticalPhrase(o)}${o.unitConflict ? `; ${o.unitConflict.replace(/\.$/, '')}` : ''}`;
}

/** The horizontal half of {@link crsSourceSentence}: "CH1903+ / LV95 (EPSG:2056) from the catalogue entry (swisstopo LV95), not the file". */
export function crsHorizontalPhrase(o: CrsOriginRecord): string {
  if (o.source !== 'unknown') return `${crsNamed(o.name, o.epsg)} from ${sourcePhrase(o.source)}`;
  return o.name === 'unknown' && o.epsg === 'unknown' ? 'unknown' : `${crsNamed(o.name, o.epsg)}, source not recorded`;
}

/**
 * The vertical half of the origin line: "vertical datum NAVD88 (EPSG:5703)
 * from the same source", or "vertical datum not declared" when the record
 * names no datum. Text only; the record keeps its 'unknown' fields.
 */
export function crsOriginVerticalPhrase(o: CrsOriginRecord): string {
  if (o.verticalDatum === 'unknown') return 'vertical datum not declared';
  const datum = verticalDatumNamed(o.verticalDatum);
  const same = o.verticalSource === o.source;
  const from = same
    ? (splitCrsSource(o.source).kind === 'catalog-tile' ? 'the same entry' : 'the same source')
    : o.verticalSource === 'unknown' ? 'a source not recorded' : sourcePhrase(o.verticalSource);
  return `vertical datum ${datum} from ${from}`;
}

/** One README / description line naming the CRS origin: "CRS origin: <crsSourceSentence>". */
export function crsOriginLine(o: CrsOriginRecord): string {
  return `CRS origin: ${crsSourceSentence(o)}`;
}

