/**
 * src/geo/height.ts
 *
 * An explicit vertical value type. The point of this module is to stop a height
 * travelling through the pipeline as a bare number whose unit and datum are only
 * implied by the field name it lands in. A horizontal conversion must not pass Z
 * through and let a downstream field call it `altMetres`; a height carried here
 * states what reference surface it is measured from, and admits `'unknown'` when
 * the datum is undeclared rather than borrowing one.
 *
 * Pure and dependency-free: no DOM, no three.js, no proj4, no CRS types. It
 * classifies a vertical datum into a coarse reference class and labels a height
 * honestly. The reference classification deliberately mirrors the identity
 * resolution in `model/layerCompatibility.ts` (EPSG-first, then a small explicit
 * name map) so the two never disagree about what "NAVD88" is — but it lives here,
 * one layer down, so the inspector, exporters and terrain tools can all reach a
 * single honest answer instead of re-deriving the reference three ways.
 */

import { UNIT_FACTORS } from '../units/units';
import { EPSG_DEPTH_CODES, EPSG_VERTICAL_NAME_QUALIFIERS, EPSG_VERTICAL_NAMES } from './epsgVerticalNameTable';
import { nameQualifiers, verticalNameKey, withoutGeoidModel, type NameQualifiers } from './verticalNames';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The reference surface a height is measured from.
 *
 * `ellipsoidal` — height above the reference ellipsoid (GNSS / WGS 84 3D). NOT a
 *                 sea-level elevation: it differs from one by the geoid
 *                 separation, tens of metres in places.
 * `orthometric` — height above a vertical datum's reference surface (approximately
 *                 mean sea level): NAVD88, EGM2008/EGM96 geoid heights, ODN, etc.
 * `depth` — a downward axis (e.g. MSL depth); positive values go below the
 *           reference surface.
 * `local` — the dataset's own local frame; not tied to a geodetic datum.
 * `unknown` — no vertical datum is declared, so the reference is genuinely not
 *             known. Never silently upgraded to orthometric or ellipsoidal.
 */
export type VerticalReference =
  | 'ellipsoidal'
  | 'orthometric'
  | 'depth'
  | 'local'
  | 'unknown';

/**
 * A height as an explicit value + optional metres scale + reference.
 *
 * `value` is the magnitude in the source's own vertical unit — NOT assumed to be
 * metres. `metresPerUnit` is the scale that converts `value` to metres when the
 * source declared a vertical unit; `undefined` means the vertical scale is
 * unknown, which is the honest state for a file that carried no vertical unit and
 * must not be read as "metres". `reference` is the datum class above.
 *
 * The unit is carried as a metres-per-unit factor rather than a unit token to
 * match how the CRS layer already represents a distinct vertical unit
 * (`ResolvedCrs.verticalUnitToMetres`), so a height built from a CRS and the CRS
 * itself can never diverge about the vertical scale.
 */
export interface HeightValue {
  readonly value: number;
  readonly metresPerUnit?: number;
  readonly reference: VerticalReference;
}

// ─────────────────────────────────────────────────────────────────────────────
// Construction
// ─────────────────────────────────────────────────────────────────────────────

/** Build a {@link HeightValue}. `metresPerUnit` omitted ⇒ vertical scale unknown. */
export function makeHeight(
  value: number,
  reference: VerticalReference,
  metresPerUnit?: number,
): HeightValue {
  return metresPerUnit === undefined
    ? { value, reference }
    : { value, metresPerUnit, reference };
}

/**
 * The height in metres, or `undefined` when the vertical scale is unknown.
 *
 * Honest by construction: a height whose source never declared a vertical unit
 * has no metres value, and this returns `undefined` rather than treating the raw
 * magnitude as metres. A non-finite scale is likewise `undefined`.
 */
export function heightInMetres(h: HeightValue): number | undefined {
  if (h.metresPerUnit === undefined || !Number.isFinite(h.metresPerUnit)) return undefined;
  return h.value * h.metresPerUnit;
}

// ─────────────────────────────────────────────────────────────────────────────
// Reference classification
// ─────────────────────────────────────────────────────────────────────────────

/** One vertical CRS the app recognises by EPSG code. */
export interface KnownVerticalCrs {
  /** Short label shown in the strip, Inspector and reports. */
  readonly label: string;
  /** Which way the axis points: up from the surface, or down. */
  readonly axis: 'height' | 'depth';
  /** Metres per axis unit, from the EPSG definition. */
  readonly metresPerUnit: number;
}

const FT = UNIT_FACTORS.M_PER_FT;
const FT_US = UNIT_FACTORS.M_PER_US_FT;

/**
 * Orthometric (height or depth from a level surface) vertical CRSs by EPSG
 * code, with the axis unit each code defines. Codes, names and units are
 * those of the EPSG dataset (proj.db). The strip, the Inspector and Measure
 * all read this one table through {@link knownVerticalCrs}, so they cannot
 * disagree about whether a declared code is recognised.
 */
const KNOWN_VERTICAL_CRS: Readonly<Record<number, KnownVerticalCrs>> = {
  5703: { label: 'NAVD88', axis: 'height', metresPerUnit: 1 },
  6360: { label: 'NAVD88 height (ftUS)', axis: 'height', metresPerUnit: FT_US },
  8228: { label: 'NAVD88 height (ft)', axis: 'height', metresPerUnit: FT },
  6357: { label: 'NAVD88 depth', axis: 'depth', metresPerUnit: 1 },
  6358: { label: 'NAVD88 depth (ftUS)', axis: 'depth', metresPerUnit: FT_US },
  7968: { label: 'NGVD29 height (m)', axis: 'height', metresPerUnit: 1 },
  5702: { label: 'NGVD29 height (ftUS)', axis: 'height', metresPerUnit: FT_US },
  6359: { label: 'NGVD29 depth (ftUS)', axis: 'depth', metresPerUnit: FT_US },
  5701: { label: 'ODN (Newlyn)', axis: 'height', metresPerUnit: 1 },
  5714: { label: 'MSL height', axis: 'height', metresPerUnit: 1 },
  8050: { label: 'MSL height (ft)', axis: 'height', metresPerUnit: FT },
  8052: { label: 'MSL height (ftUS)', axis: 'height', metresPerUnit: FT_US },
  5715: { label: 'MSL depth', axis: 'depth', metresPerUnit: 1 },
  8051: { label: 'MSL depth (ft)', axis: 'depth', metresPerUnit: FT },
  8053: { label: 'MSL depth (ftUS)', axis: 'depth', metresPerUnit: FT_US },
  3855: { label: 'EGM2008 height', axis: 'height', metresPerUnit: 1 },
  5773: { label: 'EGM96 height', axis: 'height', metresPerUnit: 1 },
  5798: { label: 'EGM84 height', axis: 'height', metresPerUnit: 1 },
  6647: { label: 'CGVD2013', axis: 'height', metresPerUnit: 1 },
  5705: { label: 'Baltic 1977', axis: 'height', metresPerUnit: 1 },
  5612: { label: 'Baltic 1977 depth', axis: 'depth', metresPerUnit: 1 },
  5728: { label: 'LN02 height', axis: 'height', metresPerUnit: 1 },
  5621: { label: 'EVRF2007 height', axis: 'height', metresPerUnit: 1 },
};

/** The recognised vertical CRS for an EPSG code, or `undefined`. */
export function knownVerticalCrs(epsg: number | undefined): KnownVerticalCrs | undefined {
  return epsg === undefined ? undefined : KNOWN_VERTICAL_CRS[epsg];
}

/**
 * Codes that share one datum and axis direction and differ only in axis unit,
 * per the EPSG dataset. Every such group of the dataset is listed.
 */
const SAME_DATUM_VARIANTS: readonly (readonly number[])[] = [
  [5703, 6360, 8228], // NAVD88 height: m, ftUS, ft
  [6357, 6358], // NAVD88 depth: m, ftUS
  [7968, 5702], // NGVD29 height: m, ftUS
  [5714, 8050, 8052], // MSL height: m, ft, ftUS
  [5715, 8051, 8053], // MSL depth: m, ft, ftUS
  [10918, 10919], // COH88 2025 (NAVD88) height: m, ftUS
  [7962, 5754], // Poolbeg height: m, ft(Br36)
  [5736, 5704], // Yellow Sea 1956 height and its deprecated duplicate
  [5789, 5614], // KOC WD depth: m, ft
  [8378, 8897], // EPSG example wellbore depth: m, ft
];

/**
 * Codes found where a vertical CRS code belongs, with the height CRS they
 * stand for. GeoTIFF 1.0 lists the EPSG datum codes 5101 to 5106 as vertical
 * CS codes, so older files carry them in VerticalCSTypeGeoKey (4096), and
 * some WKT writers put the datum's code on the CRS.
 */
const DATUM_CODE_TO_CRS: Readonly<Record<number, number>> = {
  5100: 5714, // Mean Sea Level
  5101: 5701, // Ordnance Datum Newlyn
  5102: 7968, // NGVD29
  5103: 5703, // NAVD88
  5104: 5736, // Yellow Sea 1956
  5105: 5705, // Baltic 1977
  5106: 5611, // Caspian Sea
  5171: 5773, // EGM96 geoid
  1027: 3855, // EGM2008 geoid
  5203: 5798, // EGM84 geoid
  5030: 4979, // the WGS 84 ellipsoid, a GeoTIFF 1.0 code
};

/**
 * One code for every spelling of a vertical datum and axis direction: unit
 * variants (5703, 6360, 8228) and datum codes (5103) give the same number.
 * Two codes name one vertical reference when this value is equal.
 */
export function verticalDatumFamily(epsg: number): number {
  const crs = DATUM_CODE_TO_CRS[epsg] ?? epsg;
  return SAME_DATUM_VARIANTS.find((g) => g.includes(crs))?.[0] ?? crs;
}

/**
 * The code on the same datum and axis as `epsg` whose unit is
 * `metresPerUnit`, or undefined when the table has no such variant. 5703
 * (NAVD88, metres) with a US survey foot unit gives 6360.
 */
export function sameDatumVariantInUnit(epsg: number | undefined, metresPerUnit: number): number | undefined {
  if (epsg === undefined) return undefined;
  const group = SAME_DATUM_VARIANTS.find((g) => g.includes(epsg)) ?? [epsg];
  return group.find((c) => {
    const k = KNOWN_VERTICAL_CRS[c];
    return k !== undefined && Math.abs(k.metresPerUnit - metresPerUnit) < 1e-12;
  });
}

/** Orthometric (height-above-datum) vertical CRS codes. */
const ORTHOMETRIC_EPSG: ReadonlySet<number> = new Set(
  Object.entries(KNOWN_VERTICAL_CRS).filter(([, v]) => v.axis === 'height').map(([k]) => Number(k)),
);

/** Depth (downward) vertical CRS codes: every one of the EPSG dataset. */
const DEPTH_EPSG: ReadonlySet<number> = new Set(EPSG_DEPTH_CODES);

/**
 * Ellipsoidal-height vertical CRS codes. Deliberately narrow, like the RFC-7946
 * allow-list in `terrain/contour/geojsonContours.ts`: EPSG:4979 is WGS 84 3D
 * (geographic lat/lon + ellipsoidal height). A guess in the permissive direction
 * is what puts a height tens of metres out, so free-text "ellipsoid" is not
 * accepted here.
 */
const ELLIPSOIDAL_EPSG: ReadonlySet<number> = new Set([
  4979, // WGS 84 (3D) — ellipsoidal height
]);

/** Whether a code names ellipsoidal height: EPSG:4979, or a GeoTIFF 1.0 ellipsoid code (5001 to 5035). */
export function isEllipsoidalCode(code: number): boolean {
  return ELLIPSOIDAL_EPSG.has(code) || (code >= 5001 && code <= 5035);
}

/** Whether a code that is not a vertical CRS still names a vertical reference: a datum code or an ellipsoid. */
export function isVerticalReferenceCode(code: number): boolean {
  return code in DATUM_CODE_TO_CRS || isEllipsoidalCode(code);
}

/**
 * Known vertical-datum names → EPSG. The same small, explicit map
 * `model/layerCompatibility.ts` uses, so a datum that arrives as a catalog name
 * ("NAVD88") and one that arrives as a code ("EPSG:5703") resolve to one identity.
 */
const NAME_TO_EPSG: Readonly<Record<string, number>> = {
  // Every label the table prints reads back to its own code.
  ...Object.fromEntries(Object.entries(KNOWN_VERTICAL_CRS).map(([code, v]) => [v.label.toLowerCase(), Number(code)])),
  navd88: 5703,
  'navd 88': 5703,
  'odn (newlyn)': 5701,
  odn: 5701,
  'msl height': 5714,
  'msl depth': 5715,
  'egm2008 height': 3855,
  'egm96 height': 5773,
  cgvd2013: 6647,
  'cgvd2013(cgg2013)': 6647,
  'baltic 1977': 5705,
  'egm84 height': 5798,
  evrf2007: 5621,
};

/** Known datum names, longest first, so a match takes the most specific. */
const NAMES_BY_LENGTH: readonly string[] = Object.keys(NAME_TO_EPSG).sort((a, b) => b.length - a.length);

/**
 * Linear units a citation may name after the datum. A unit says nothing about
 * which reference surface the datum is, so carrying one does not change it.
 */
const CITATION_UNITS = new Set([
  'm', 'metre', 'metres', 'meter', 'meters',
  'ft', 'foot', 'feet', 'ftus', 'usft', 'us-ft', 'ift',
]);

/** The US survey foot in words, which is three tokens of a citation and one unit. */
const SPELLED_US_FOOT = /\bu\.?s\.?[ -]survey[ -](?:foot|feet)\b/g;

/**
 * Whether the qualifiers a citation carries after its datum name are the
 * harmless kind.
 *
 * A WKT citation states the datum and then its axis, its realisation and its
 * unit: "NAVD88 height - Geoid12B (m)". Those describe the SAME datum, so the
 * name still identifies it. Anything else does not: "NAVD88 local adjustment"
 * and "NAVD88-derived local datum" name a DIFFERENT vertical reference derived
 * from that one, and "NAVD88? uncertain" declares doubt. Accepting the datum
 * for those would assert a geodetic identity the source did not, so they stay
 * unresolved and travel as free text.
 *
 * `axisWord` is the axis the resolved code actually has, so a citation whose
 * axis contradicts its datum ("NAVD88 depth") is refused too.
 */
function qualifiersAreHarmless(rest: string, axisWord: 'height' | 'depth'): boolean {
  if (rest === '') return true;
  // Detach dashes so "-derived" reads as its own word rather than a separator.
  const tokens = rest.replace(/-/g, ' - ').split(/\s+/).filter((t) => t !== '');
  for (const t of tokens) {
    if (t === '-' || t === axisWord) continue;
    // A realisation: geoid12b, geoid18, geoid2012.
    if (/^geoid[a-z0-9]*$/.test(t)) continue;
    // A parenthesised unit, whole or split across tokens by the parentheses.
    const unit = /^\(?([a-z-]+)\)?$/.exec(t);
    if (unit && CITATION_UNITS.has(unit[1])) continue;
    return false;
  }
  return true;
}

/** A declared vertical datum, however the source spelled it. */
export interface VerticalDatumRef {
  /** Vertical CRS EPSG code, when declared. Authoritative. */
  readonly verticalEpsg?: number;
  /** Vertical datum as a name ("NAVD88") or code string ("EPSG:5703"). */
  readonly verticalDatum?: string;
}

/** Resolve a datum ref to its EPSG code, or `undefined` when none is recoverable. */
/**
 * The EPSG code a declared vertical datum resolves to, from an explicit code, a
 * known datum name, or an `EPSG:nnnn` string. Exported because the code is the
 * only identity that separates two datums sharing a reference surface, and a
 * caller comparing frames needs that separation rather than the surface class.
 */
export function resolveVerticalEpsg(d: VerticalDatumRef): number | undefined {
  if (d.verticalEpsg !== undefined && Number.isFinite(d.verticalEpsg) && d.verticalEpsg > 0) {
    return d.verticalEpsg;
  }
  const raw = d.verticalDatum?.trim().toLowerCase().replace(/\s+/g, ' ').replace(SPELLED_US_FOOT, 'ftus');
  if (!raw) return undefined;
  const viaName = NAME_TO_EPSG[raw];
  if (viaName !== undefined) return viaName;
  const viaCode = /^epsg:(\d{4,6})$/.exec(raw) ?? /^(\d{4,6})$/.exec(raw);
  if (viaCode) return Number(viaCode[1]);
  // A datum read from a WKT citation carries its qualifiers: a USGS tile states
  // "NAVD88 height - Geoid12B (m)", which is the same datum the exact table
  // holds under "navd88". Matching only whole strings classified that as
  // unknown, so a profile sheet printed "datum unknown" for a scan whose
  // terrain report printed the datum on the same session. The name must open
  // the string, end on a word boundary, and be followed only by qualifiers that
  // describe that same datum; the longest name wins ("msl depth" before "msl").
  for (const name of NAMES_BY_LENGTH) {
    if (!raw.startsWith(name)) continue;
    const next = raw.charAt(name.length);
    if (next !== '' && /[a-z0-9]/.test(next)) continue;
    const code = NAME_TO_EPSG[name];
    const axisWord = DEPTH_EPSG.has(code) ? 'depth' : 'height';
    if (qualifiersAreHarmless(raw.slice(name.length).trim(), axisWord)) return code;
    return undefined;
  }
  return undefined;
}

/** A generated table of `code:value,value` entries. */
const readCodeTable = (table: string): [number, string[]][] => table.split(/\s/).map((entry) => {
  const [code, values] = entry.split(':');
  return [Number(code), values.split(',')];
});

let familiesByName: ReadonlyMap<string, readonly number[]> | null = null;

/**
 * The vertical references ({@link verticalDatumFamily}) an EPSG or Esri name
 * stands for. A height and a depth can share a datum name, and the Esri name
 * "Baltic" begins the EPSG names of several datums.
 */
function familiesNamed(name: string): readonly number[] {
  if (!familiesByName) {
    const index = new Map<string, number[]>();
    for (const [code, keys] of readCodeTable(EPSG_VERTICAL_NAMES)) {
      const family = verticalDatumFamily(code);
      for (const key of keys) index.set(key, [...new Set([...(index.get(key) ?? []), family])]);
    }
    familiesByName = index;
  }
  const key = verticalNameKey(name);
  // "MLLW" is the name of 5866, MLLW depth, with its axis left out.
  return key === '' ? [] : familiesByName.get(key) ?? familiesByName.get(`${key}depth`) ?? [];
}

/**
 * The EPSG code a datum NAME states on its own, by the EPSG and Esri names of
 * the vertical CRSs or the short table, with a geoid clause set aside: "NAVD88
 * via Geoid09" is NAVD88 (5703), "NAP height" is 5709. A depth is given only
 * for a name that says depth. Undefined for a name that is not a known datum or
 * that carries any other qualifier ("NAVD88 local adjustment").
 */
export function verticalCodeOfName(name: string): number | undefined {
  const depth = /depth/i.test(name);
  const datum = withoutGeoidModel(name);
  for (const text of [name, datum]) {
    const families = familiesNamed(text).filter((family) => DEPTH_EPSG.has(family) === depth);
    if (families.length === 1) return families[0];
  }
  return resolveVerticalEpsg({ verticalDatum: datum });
}

let qualifiersByCode: ReadonlyMap<number, readonly string[]> | null = null;

/** The geoid models, numbers and qualifying words in the EPSG names of a vertical code. */
export function epsgNameQualifiers(code: number): readonly string[] {
  qualifiersByCode ??= new Map(readCodeTable(EPSG_VERTICAL_NAME_QUALIFIERS));
  return qualifiersByCode.get(verticalDatumFamily(code)) ?? [];
}

/**
 * Whether a name is the name of another vertical reference than its code:
 * "EGM96 height" with 3855, "NAP height" with 5703. A datum with the geoid model
 * of its code ("CGVD2013 via CGG2013a" with 9245) agrees with it.
 */
export function nameContradictsCode(name: string, code: number): boolean {
  const family = verticalDatumFamily(code);
  const full = familiesNamed(name);
  if (full.length > 0) return !full.includes(family);
  const datum = withoutGeoidModel(name);
  const known = resolveVerticalEpsg({ verticalDatum: datum });
  const named = [...familiesNamed(datum), ...(known === undefined ? [] : [verticalDatumFamily(known)])];
  if (named.length === 0 || named.includes(family)) return false;
  const ofCode = epsgNameQualifiers(code);
  return !nameQualifiers(name).models.some((m) => ofCode.includes(m));
}

/**
 * The numbers and words a name states that the EPSG names of its code do not:
 * "NAVD88 height (epoch 2022)" with 5703 states 22, "RH2000 height" with 5613
 * states nothing more. The word "ellipsoidal" is expected of an ellipsoidal code.
 */
export function statedBeyondCode(name: string, code: number): Pick<NameQualifiers, 'numbers' | 'words'> {
  const known = epsgNameQualifiers(code);
  const { numbers, words } = nameQualifiers(name);
  if (isEllipsoidalCode(code)) return { numbers: [], words: words.filter((w) => w !== 'ellipsoidal') };
  return { numbers: numbers.filter((n) => !known.includes(n)), words: words.filter((w) => !known.includes(w)) };
}

/** Whether a name states a number or a word that its code does not, so the code's own label cannot stand for it. */
export function saysMoreThanCode(name: string | undefined, code: number | undefined): boolean {
  if (!name || code === undefined) return false;
  const { numbers, words } = statedBeyondCode(name, code);
  return numbers.length > 0 || words.length > 0;
}

/**
 * Classify a declared vertical datum into its reference surface.
 *
 * EPSG-first, name second — the same precedence as the layer-compatibility key.
 * A datum that is present but unrecognised (an EPSG code or free-text name not in
 * the tables) resolves to `'unknown'`, NOT to a guessed orthometric height: the
 * honest statement is that its reference is not known here. Never returns
 * `'local'`, which is a property of the coordinate frame, not of a datum.
 */
export function verticalReferenceFromDatum(d: VerticalDatumRef): VerticalReference {
  const code = resolveVerticalEpsg(d);
  if (code === undefined) return 'unknown';
  if (DEPTH_EPSG.has(code)) return 'depth';
  if (ELLIPSOIDAL_EPSG.has(code)) return 'ellipsoidal';
  if (ORTHOMETRIC_EPSG.has(code)) return 'orthometric';
  return 'unknown';
}

// ─────────────────────────────────────────────────────────────────────────────
// Honest labelling
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A short label for a height with this reference, suitable as a readout row
 * heading. The `unknown` case is the one that matters: it says the datum is
 * unknown rather than printing "Elevation", which asserts a sea-level datum the
 * source never carried.
 */
export function heightLabel(reference: VerticalReference): string {
  switch (reference) {
    case 'ellipsoidal':
      return 'Ellipsoidal height';
    case 'orthometric':
      return 'Elevation';
    case 'depth':
      return 'Depth';
    case 'local':
      return 'Height (local frame)';
    case 'unknown':
      return 'Height (datum unknown)';
  }
}

/**
 * A one-line explanation of what a height with this reference is measured from,
 * for a tooltip or a report line. Plain and factual: the unknown case states the
 * consequence (not tied to a known reference) rather than implying one.
 */
export function heightReferenceNote(
  reference: VerticalReference,
  /** The declared vertical datum's name; an orthometric note names it when given. */
  datumName?: string | null,
): string {
  const named = typeof datumName === 'string' ? datumName.trim() : '';
  switch (reference) {
    case 'ellipsoidal':
      return 'Height above the reference ellipsoid (GNSS / WGS 84). Not a sea-level elevation.';
    case 'orthometric':
      return named === ''
        ? 'Height above the vertical datum reference surface (approximately mean sea level).'
        : `Height above the vertical datum reference surface (${named}).`;
    case 'depth':
      return 'Depth below the vertical datum reference surface.';
    case 'local':
      return 'Height in the dataset local frame; not tied to a geodetic datum.';
    case 'unknown':
      return 'The vertical datum is not known here, so this height is not tied to a known reference.';
  }
}

// ── Height unit wording ────────────────────────────────────────────────────
// The words a height carries when it cannot be stated in metres although the
// horizontal unit is known. The on-screen Scan Report (`heightScale`), the
// streamed extent rows and the PDF dataset summary all print these, so the
// surfaces agree word for word.

/** Why a height is not in metres: no vertical unit, or a declared one that is unusable. */
export type HeightUnitGap = 'vertical-unit-not-declared' | 'vertical-unit-invalid';

/** The suffix after the number, leading space included. */
export const HEIGHT_UNIT_GAP_SUFFIX: Readonly<Record<HeightUnitGap, string>> = {
  'vertical-unit-not-declared': ' source units (vertical unit not declared)',
  'vertical-unit-invalid': ' source units (declared vertical unit is invalid)',
};

/** Appended to a Height figure when noise classes 7 and 18 sit inside the extent. */
export const HEIGHT_INCLUDES_NOISE_SUFFIX = ' (includes noise classes 7 and 18)';

/** Whether any counted point carries a noise class (7 Low Point, 18 High Noise). */
export function hasNoiseClassPoints(
  classification: ArrayLike<number>,
  count: number,
): boolean {
  const n = Math.min(count, classification.length);
  for (let i = 0; i < n; i++) {
    const c = classification[i] & 0xff;
    if (c === 7 || c === 18) return true;
  }
  return false;
}

/**
 * Classify a declared vertical factor. `undefined` means no vertical unit was
 * declared; a declared factor that is zero, negative or non-finite is invalid.
 * Mirrors `verticalScaleKnown` in the spatial context.
 */
export function heightUnitGapOf(verticalUnitToMetres: number | undefined): HeightUnitGap | null {
  if (verticalUnitToMetres === undefined) return 'vertical-unit-not-declared';
  return Number.isFinite(verticalUnitToMetres) && verticalUnitToMetres > 0 ? null : 'vertical-unit-invalid';
}
