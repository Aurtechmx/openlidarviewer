/**
 * XYZ / CSV loader.
 *
 * Reads a plain-text point cloud: one point per line. A file whose first
 * record holds a comma is read as CSV: fields keep their positions, so
 * an empty field is a missing value, never a reason to shift the next column
 * into its place, and a double-quoted field may hold a comma. Any other file
 * is split on whitespace.
 *
 * Columns: x, y, z, then r, g, b when the first data line has six or more
 * values. A file read by position with four or more columns whose first
 * column is a whole number (no decimal point) that starts at 0 or 1 and
 * counts up by 1 on every row, over at least three rows, has that column
 * read as a point id: x, y and z come from columns 2 to 4 and r, g, b from 5
 * to 7, with a load warning. One row that breaks the count, or one record
 * skipped for an unreadable x, y or z (not one skipped for its extra fields),
 * leaves the whole file read from columns 1 to 3. So does a colour in
 * columns 4 to 6 (whole numbers from 0 to 255 on every row, or values from 0
 * to 1 on every row), unless columns 5 to 7 hold one as well: the file is read
 * as x, y, z, r, g, b, with a load warning. A header row naming the columns (`x,y,z,r,g,b,intensity`) or the
 * `# columns:` comment OLV writes overrides that, and is how an `intensity`
 * and a `classification` column are found. An `intensity_normalised` column
 * is intensity that stays marked as a display mapping. A classification
 * column is read when every value is a whole number from 0 to 255 (an empty
 * one is class 0); otherwise it is left out with a load warning. OLV's
 * `classification_origin` column and `# classification:` notes keep classes
 * marked derived, cleared or edited by hand. Colour is 0-255 unless every value is at or below 1 and
 * some value has a fraction or is written with a decimal point (`1.0`), which
 * is read as 0-1 colour. Whole values of only 0 and 1 stay bytes. A comment
 * before the data settles it either way: `# colour: 0-255`, which OLV's XYZ
 * export writes, or `# colour: 0-1`. A line before the data is a header
 * row when it names x, y and z or holds no number at all. A header reads
 * `elevation`, `height`, `altitude`, `elev`, `alt` and `h` as z, `easting`,
 * `lon`/`longitude`/`long`/`lng` and `e` as x, `northing`, `lat`/`latitude`
 * and `n` as y, in any case, with or without quotes.
 * An exact x, y or z wins over an alias, and the single letters come last; a
 * header with two columns left for one axis refuses the load. x and y are
 * chosen as a pair: a complete projected pair (x and y, easting and northing)
 * before a complete lon and lat pair, which comes before e and n. The columns
 * of the other kind left unread are named in a load warning. An angle beside a
 * projected coordinate with no complete pair of either kind (`lon,northing`)
 * refuses the load. Names are split on the line's own separator: comma,
 * semicolon, tab or whitespace. A tab-separated header keeps a name with a
 * space whole (`Point ID`), and the records under it are then split on tabs.
 * A leading tab in a tab-separated header is an unnamed first column. A record
 * with an empty field between tabs (a leading tab included) is split at each
 * tab when that gives no more fields than the header names, or than the first
 * record with no empty field, and at runs of tabs when that gives exactly as
 * many, as a file that lines its columns up with tabs does. A record that
 * fits neither, after no earlier one settled the reading, is refused, and so
 * is a file whose records all have an empty field and that has no header.
 * The names may sit in a comment: a `#`, `//`, `%` or `;` line before
 * the data is a declaration when it holds only names, one per field of the
 * first record (`//X Y Z R G B`, `# id x y z`). Prose comments are not. A list
 * of names that is not used is named in a load warning. A `;` line of names
 * with `;` between them (`;x;y;z`) is a header whose first name is empty when
 * the records have a column for it, and `;2;3` is a record with no x.
 * Reading by position is only for a file that declares nothing. A header
 * with as many fields as the first data line (or no more, when
 * separated) that cannot be mapped refuses the load and names the
 * columns it found: one that names some of x, y and z but not all three, one
 * whose coordinate names carry a unit that is not read (`x_ft`, mixed units,
 * a unit on only some axes), and one that names no axis but has an id,
 * index, name, class, time, intensity or colour column among its first
 * three. A `# columns:` comment that lists names and cannot be mapped is
 * refused the same way, and so is a mapped header whose names reach past the
 * fields of the first record. A header of names this reader does not know at
 * all (`_e _n _h`) is skipped and the file read by position, with a load
 * warning that names the header; so is a line of names whose count differs
 * from the data.
 * x, y and z that all name metres (`easting_m`, `Z (m)`) or US survey feet
 * (`x_usft`) are mapped by their stems, and the unit is recorded with the
 * column names as its source; no value is converted (see `columnUnit`).
 * A whitespace title that names axes (`Profile x y`) over data with as many
 * fields is refused the same way, as it cannot be told from such a header.
 * One word that is also a column name does not make a title a header
 * (`Red Rock Canyon`, `Name of site`): the line needs two coordinate words,
 * or column words only. Such a title over as many fields is read as a title,
 * with a load warning.
 * The first content
 * line is a title, not a record, when its first field starts with a letter
 * (`Site A 2023`; `nan` and `inf` are values) and it does not name x, y and z.
 * A title does not stand in for the header row: a header on the line after it
 * is still read (`Site Alpha`, then `z,y,x`). Any other record whose x, y or
 * z is empty or not a number is skipped, and the load warning lists its
 * line. So is a record of a comma-separated file that has more fields than the
 * header or, with no header, than the first record, when a comma inside a number
 * (`100,75`, `1,250.5`) or a name may have moved a value that is read (see
 * `wideRecords.ts`). Any other
 * record with more fields is read from the left: with only words in the fields
 * too many, as a remark gives, nothing is said, and with a number there the load
 * warning lists its line. In a file separated by spaces the line is listed when
 * all its fields are values. Empty fields at the end do not count. An empty or
 * `nan` colour or intensity is marked unavailable for that point, not read as 0.
 * An intensity that is not a whole number from 0 to 65535 is kept as measured
 * beside the 16-bit display store.
 *
 * Comment lines (starting with `#`) are skipped. The `# crs: EPSG:<code>`
 * comment in a file OLV exported (opened by `# OpenLiDARViewer ASC export` or
 * `# OpenLiDARViewer XYZ export`) gives the horizontal CRS, and a
 * `# vertical-crs: EPSG:<code>` comment the vertical one, and a
 * `# vertical-unit:` comment the declared unit of the heights, datum or not,
 * and a `# vertical-axis: down` comment that z is a depth
 * (see `textVerticalUnit.ts`). With no code, a `# horizontal-unit:` comment, or
 * a `# crs:` comment that is the name OLV gives local coordinates in metres or
 * feet, gives the unit of x and y and no georeference. Coordinates may be
 * large (survey eastings/northings), so the same float64 coordinate bridge
 * used for LAS is applied here.
 *
 * The file is streamed line-by-line through {@link readTextLines} — the whole
 * file is never held as one string, so a very large text cloud stays within a
 * bounded memory footprint.
 */

import { scannerTextLayout } from './scannerLayouts';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, PointCloud, type CloudMetadata } from '../model/PointCloud';
import { sanitizeAndRecenter, withLoadWarning } from './sanitizeCloud';
import { readTextLines } from './textChunkReader';
import { crsFromEpsg, metresPerLinearUnit, resolveVerticalUnit, verticalDatumLabel, verticalUnitFields, type CrsInfo } from './crs';
import { columnNamesCrs, isLinearUnitKnown, unitColumnsWords } from '../geo/CoordinateTypes';
import { LOCAL_UNIT_NAMES, type LocalLinearUnit } from '../geo/CrsOverrideStore';
import { knownVerticalCrs } from '../geo/height';
import { UNIT_FACTORS } from '../units/units';
import { isDepthAxisLine, readHorizontalUnitComment, readVerticalUnitComment, verticalUnitCommentAssumed } from './textVerticalUnit';
import { LoadError } from './loadErrors';
import { pcdIntensityStore } from './pcdIntensity';
import type { SourceIntensityFacts } from './sourceSpectral';
import { isGeographicEpsg } from '../convert/epsg';
import type { ProgressUpdate } from './loadProgress';
import { largestCoordinates, isStatedStepLine, statedFloat32Step, statedSteps } from './statedSourceStep';
import { mixedSelection, readXyzSelectionLine, repeatedRows, selectionRows, type InheritedSelection, type SelectionRows } from './olvSelection';
import { CLASS_ORIGIN_UNKNOWN_NOTE } from '../export/clearedClassNote';
import { EXT_WITHHELD_BIT } from '../lasSemantics';
import { legacyNormalisedIntensity } from './olvDeclaration';
import { filledCount, holdsSplitNumber, lineList, LISTED_LINES, semicolonSeparated, splitCsv, splitTabs, splitWhitespace, unquote } from './delimitedText';
import { ColumnKinds, widerOf, type ReadColumns, type RowWidth } from './wideRecords';

/** Field separators that keep field positions. Null: runs of whitespace. */
type Separator = ',' | ';' | '\t' | null;

/** Split a line of fields by its separator. */
function splitBy(line: string, sep: Separator): string[] {
  if (sep === ',' || sep === ';') return splitCsv(line, sep);
  return sep === '\t' ? splitTabs(line) : splitWhitespace(line);
}

/**
 * A field as a number: NaN when it is absent, empty or not a number. `Number('')`
 * is 0, so an empty field must be caught before the conversion.
 */
function num(field: string | undefined): number {
  if (field === undefined || field === '') return NaN;
  return Number(field);
}

/** True when a field states a missing value: empty, or `nan` as OLV writes it. */
function isMissing(field: string | undefined): boolean {
  return field === undefined || field === '' || /^nan$/i.test(field);
}

/** A value written as a word: `nan`, `inf` or `infinity` in any case. */
const NUMBER_WORD = /^(nan|inf|infinity)$/i;

/**
 * True when a field starts with a letter and is not a value written as a word,
 * as the first field of a title line such as `Site A 2023` does. No number
 * starts with a letter, so `1e5`, `-3.2` and `+4` never count.
 */
function startsWithWord(field: string | undefined): boolean {
  return field !== undefined && /^\p{L}/u.test(field) && !NUMBER_WORD.test(field);
}

/** True when every field is empty, a number, or a value written as a word. */
function allValues(fields: readonly string[]): boolean {
  return fields.length > 0 && fields.every((f) => f === '' || Number.isFinite(num(f)) || NUMBER_WORD.test(f));
}

/**
 * True when a line that starts with a word is a record and not a title: three or
 * more of its fields are numbers, `nan`, `inf` or empty, and not all are empty.
 */
function wordThenValues(fields: readonly string[]): boolean {
  const values = fields.filter((f) => f === '' || Number.isFinite(num(f)) || NUMBER_WORD.test(f));
  return values.length >= 3 && values.some((f) => f !== '');
}

/** True when a line that starts with `;` is a record whose first field is empty (`;2;3`), and not a comment. */
function emptyFirstField(line: string): boolean {
  if (!line.startsWith(';')) return false;
  const fields = splitCsv(line, ';');
  return fields.length >= 3 && allValues(fields) && fields.some((f) => f !== '');
}

/** The number of names in a header, a trailing empty one (a trailing comma) not counted. */
function fieldCount(names: readonly string[]): number {
  return names.length > 0 && names[names.length - 1] === '' ? names.length - 1 : names.length;
}

/** The records with more fields than the width they are held to. */
interface WideRows { count: number; readonly lines: number[]; readonly than: Set<RowWidth['of']> }
const wideRows = (): WideRows => ({ count: 0, lines: [], than: new Set() });

function noteWide(rows: WideRows, line: number, width: RowWidth): void {
  rows.count++;
  rows.than.add(width.of);
  if (rows.lines.length < LISTED_LINES) rows.lines.push(line);
}

/** Column positions the loader reads. -1: the file has no such column. */
interface ColumnMap {
  x: number; y: number; z: number;
  r: number; g: number; b: number;
  intensity: number;
  classification: number;
  /** OLV's CSV `classification_origin` column: source, edited, cleared or derived:<method>, the last two with an optional `+edited`. */
  classOrigin: number;
  /** The `withheld` column of an OLV XYZ or CSV: 1 for a Withheld point, else 0. */
  withheld: number;
}

/**
 * Header names, compared in lower case. A name with a unit in it
 * (`altitude_ft`, `elevation_m`) is not here: see {@link unitSuffixed}.
 */
const COLUMN_ALIASES: Readonly<Record<string, keyof ColumnMap>> = {
  x: 'x', y: 'y', z: 'z',
  easting: 'x', northing: 'y', lon: 'x', longitude: 'x', long: 'x', lng: 'x', lat: 'y', latitude: 'y',
  elevation: 'z', height: 'z', altitude: 'z', elev: 'z', alt: 'z',
  e: 'x', n: 'y', h: 'z',
  r: 'r', g: 'g', b: 'b', red: 'r', green: 'g', blue: 'b',
  intensity: 'intensity',
  // OLV names a display-normalised intensity so; it is read as intensity and
  // stays marked normalised (see `normalisedIntensityName`).
  intensity_normalised: 'intensity', intensity_normalized: 'intensity', intensity_display: 'intensity',
  classification: 'classification', classification_origin: 'classOrigin', withheld: 'withheld',
};

/** Intensity column names that mark the values as a display mapping, not measured. */
const NORMALISED_INTENSITY_NAMES: ReadonlySet<string> = new Set(['intensity_normalised', 'intensity_normalized', 'intensity_display']);

/**
 * Rank of a column name: lower wins. An exact x, y or z beats an alias, and
 * easting/northing beat lon/lat, so `lat,lon,easting,northing` reads metres.
 * The single letters e, n and h come last: they are read only where no longer
 * name claims the axis. `intensity_display` is read where the file has no
 * other intensity column.
 */
const AXIS_RANK: Readonly<Record<string, number>> = {
  x: 0, y: 0, z: 0, easting: 1, northing: 1, lon: 2, longitude: 2, long: 2, lng: 2, lat: 2, latitude: 2,
  e: 3, n: 3, h: 3,
  intensity_display: 2,
};

/**
 * The best-ranked column for each name a header holds, axis by axis. Used to
 * count the axes a line names and to find two columns at one rank; x and y are
 * then chosen as a pair by {@link namedColumns}.
 */
function rankedColumns(names: readonly string[]): ColumnMap {
  const m: ColumnMap = { x: -1, y: -1, z: -1, r: -1, g: -1, b: -1, intensity: -1, classification: -1, classOrigin: -1, withheld: -1 };
  const rank: Partial<Record<keyof ColumnMap, number>> = {};
  names.forEach((raw, i) => {
    const name = raw.trim().toLowerCase();
    const key = COLUMN_ALIASES[name];
    if (!key) return;
    const r = AXIS_RANK[name] ?? 1;
    if (m[key] === -1 || r < rank[key]!) { m[key] = i; rank[key] = r; }
  });
  return m;
}

/**
 * The columns of a scanner text file with a header. A plain X Y Z header leaves
 * the fields after it to the order the extension gives, and every row must then
 * have that width. Any other header states its own columns (width 0).
 */
function scannerColumns(layout: readonly string[], names: readonly string[], columns: ColumnMap): { map: ColumnMap; width: number } {
  const plain = fieldCount(names) === 3 && columns.x === 0 && columns.y === 1 && columns.z === 2;
  return plain ? { map: rankedColumns(layout), width: layout.length } : { map: columns, width: 0 };
}

/** What a header leaves unread: a lone `I`, or a channel the extension promises. Null when nothing is. */
function unnamedChannel(layout: readonly string[] | null, names: readonly string[], columns: ColumnMap): string | null {
  const shown = names.filter((n) => n !== '').join(', ');
  const missing = [
    ...(layout?.includes('intensity') && columns.intensity < 0 ? ['intensity'] : []),
    ...(layout?.includes('r') && columns.r < 0 ? ['red, green and blue'] : []),
  ];
  if (missing.length > 0) return `The header (${shown}) names no ${missing.join(' and no ')} column, so none was read.`;
  const lone = names.find((n) => n.trim().toLowerCase() === 'i');
  return lone !== undefined && columns.intensity < 0
    ? `Column ${names.indexOf(lone) + 1} (${lone}) was not read. If it holds intensity, name it intensity.`
    : null;
}

/** Longitude and latitude names: their values are angles, not distances. */
const ANGULAR_NAMES: ReadonlySet<string> = new Set(['lon', 'longitude', 'long', 'lng', 'lat', 'latitude']);

type PairKind = 'projected' | 'angular';

/** The columns chosen for x and y, and the columns of the other kind left unread. */
interface HorizontalPair {
  readonly x: number;
  readonly y: number;
  /** The kind of a complete pair, or null when the header has none. */
  readonly kind: PairKind | null;
  /** Columns of the other kind that were not read. */
  readonly unused: readonly number[];
  /** An angle and a projected coordinate with no complete pair of either kind: [angle, projected]. */
  readonly mixed: readonly [number, number] | null;
}

/**
 * x and y chosen as a pair, never one axis from each kind. A complete projected
 * pair (x and y, easting and northing) wins over a complete longitude and
 * latitude pair, which wins over the single letters e and n. With no complete
 * pair, an angle beside a projected coordinate is reported as mixed.
 */
function horizontalPair(names: readonly string[]): HorizontalPair {
  const best: Record<PairKind, { x: number; y: number; rx: number; ry: number }> = {
    projected: { x: -1, y: -1, rx: 0, ry: 0 },
    angular: { x: -1, y: -1, rx: 0, ry: 0 },
  };
  names.forEach((raw, i) => {
    const name = raw.trim().toLowerCase();
    const axis = COLUMN_ALIASES[name];
    if (axis !== 'x' && axis !== 'y') return;
    const b = best[ANGULAR_NAMES.has(name) ? 'angular' : 'projected'];
    const r = AXIS_RANK[name] ?? 1;
    if (axis === 'x' && (b.x === -1 || r < b.rx)) { b.x = i; b.rx = r; }
    if (axis === 'y' && (b.y === -1 || r < b.ry)) { b.y = i; b.ry = r; }
  });
  const p = best.projected;
  const a = best.angular;
  const projected = p.x >= 0 && p.y >= 0;
  const angular = a.x >= 0 && a.y >= 0;
  const lettersOnly = projected && /^[en]$/i.test(names[p.x]!.trim()) && /^[en]$/i.test(names[p.y]!.trim());
  const kind: PairKind | null = projected && !(lettersOnly && angular) ? 'projected' : angular ? 'angular' : null;
  if (kind) {
    const chosen = best[kind];
    const other = best[kind === 'projected' ? 'angular' : 'projected'];
    return { x: chosen.x, y: chosen.y, kind, unused: [other.x, other.y].filter((i) => i >= 0), mixed: null };
  }
  if (p.x >= 0 && a.y >= 0) return { x: -1, y: -1, kind: null, unused: [], mixed: [a.y, p.x] };
  if (a.x >= 0 && p.y >= 0) return { x: -1, y: -1, kind: null, unused: [], mixed: [a.x, p.y] };
  // One kind, one axis (or none): the better-ranked column, as before.
  const pick = (pi: number, pr: number, ai: number, ar: number): number => (pi >= 0 && (ai < 0 || pr <= ar) ? pi : ai);
  return { x: pick(p.x, p.rx, a.x, a.rx), y: pick(p.y, p.ry, a.y, a.ry), kind: null, unused: [], mixed: null };
}

/** Every column position a header names, whether or not x, y and z are all there. */
function namedColumns(names: readonly string[]): ColumnMap {
  const m = rankedColumns(names);
  const pair = horizontalPair(names);
  m.x = pair.x;
  m.y = pair.y;
  return m;
}

/** The refusal for an angle paired with a projected coordinate, or null. */
function mixedPairRefusal(names: readonly string[]): string | null {
  const mixed = horizontalPair(names).mixed;
  if (!mixed) return null;
  const shown = names.map((n) => n.trim());
  return `The header pairs ${shown[mixed[0]]}, an angle, with ${shown[mixed[1]]}, a projected coordinate (found: ${shown.filter((n) => n !== '').join(', ')}). x and y must both be angles or both be projected. Name a complete pair: lon and lat, or easting and northing.`;
}

/**
 * The load warning for a header whose x and y left a coordinate of the other
 * kind unread (`easting,northing,lon,lat`, or `lon,lat,easting`), or null.
 */
function pairNote(names: readonly string[]): string | null {
  const pair = horizontalPair(names);
  if (pair.kind == null || pair.unused.length === 0) return null;
  const shown = names.map((n) => n.trim());
  const read = `x and y were read from ${shown[pair.x]} and ${shown[pair.y]}.`;
  if (pair.unused.length === 2) return `${read} ${shown[pair.unused[0]!]} and ${shown[pair.unused[1]!]} were not read.`;
  return `${read} ${shown[pair.unused[0]!]} was not read: no column pairs with it.`;
}

/**
 * The refusal for a header in which two columns claim one of x, y and z at
 * the same rank (`z,z`, `elevation,height`), or null.
 */
function axisClash(names: readonly string[]): string | null {
  const keys = names.map((raw) => raw.trim().toLowerCase());
  const keep = rankedColumns(names);
  for (const axis of ['x', 'y', 'z'] as const) {
    if (keep[axis] < 0) continue;
    const best = AXIS_RANK[keys[keep[axis]]!] ?? 1;
    const claim = keys.flatMap((k, i) => (COLUMN_ALIASES[k] === axis && (AXIS_RANK[k] ?? 1) === best ? [i] : []));
    if (claim.length < 2) continue;
    const which = claim.map((i) => `${names[i]!.trim()} in column ${i + 1}`).join(' and ');
    const found = names.map((n) => n.trim()).join(', ');
    return `The header has more than one ${axis} column: ${which} (found: ${found}). Rename or remove one of them.`;
  }
  return null;
}

/** The columns a header names, or null unless it names x, y and z. */
function declaredColumns(raw: readonly string[], layout: readonly string[] | null): ColumnMap | null {
  // x, y and z that all name one unit (`easting_m`) are mapped by their stems.
  const names = columnUnit(raw)?.stems ?? raw;
  const m = namedColumns(names);
  if (m.x < 0 || m.y < 0 || m.z < 0 || axisClash(names) || mixedPairRefusal(names)) return null;
  // Only a scanner layout that declares intensity gives a lone "I" that
  // meaning. In general XYZ or CSV input it may be a row index.
  if (layout?.includes('intensity') && m.intensity < 0) {
    const indices = names.flatMap((name, i) => name.trim().toLowerCase() === 'i' ? [i] : []);
    if (indices.length === 1) m.intensity = indices[0];
  }
  // Colour needs all three channels.
  if (m.r < 0 || m.g < 0 || m.b < 0) m.r = m.g = m.b = -1;
  return m;
}

/** Unit words a column name may end in, with the label each is reported under. */
const UNIT_LABELS: Readonly<Record<string, string>> = {
  m: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm',
  ft: 'ft', feet: 'ft', foot: 'ft',
  usft: 'usft', us_ft: 'usft', ftus: 'usft', sft: 'usft',
  km: 'km', cm: 'cm', mm: 'mm', yd: 'yd', yard: 'yd', yards: 'yd', in: 'in', inch: 'in', inches: 'in',
  deg: 'deg', degree: 'deg', degrees: 'deg', dd: 'deg', rad: 'rad',
};
const UNIT_WORDS = Object.keys(UNIT_LABELS).sort((p, q) => q.length - p.length).join('|');
const AXIS_WORDS = Object.keys(COLUMN_ALIASES)
  .filter((k) => ['x', 'y', 'z'].includes(COLUMN_ALIASES[k]!))
  .sort((p, q) => q.length - p.length)
  .join('|');
/** An axis name followed by a unit: `x_ft`, `easting_m`, `X(m)`, `z [m]`, `alt-ft`. */
const UNIT_SUFFIXED = new RegExp(
  `^(${AXIS_WORDS})(?:[\\s_.-]+(${UNIT_WORDS})|[\\s_.-]*[([{]\\s*(${UNIT_WORDS})\\s*[)\\]}])$`,
);
/** A field that is only a unit in brackets, as `[m]` in the whitespace header `x [m] y [m]`. */
const BRACKETED_UNIT = new RegExp(`^[([{](${UNIT_WORDS})[)\\]}]$`, 'i');

/** The axis, stem and unit label of a name such as `elevation_ft`, or null. No value is converted. */
function unitSuffixed(raw: string): { axis: 'x' | 'y' | 'z'; stem: string; unit: string } | null {
  const m = UNIT_SUFFIXED.exec(raw.trim().toLowerCase());
  if (!m) return null;
  return { axis: COLUMN_ALIASES[m[1]!] as 'x' | 'y' | 'z', stem: m[1]!, unit: UNIT_LABELS[m[2] ?? m[3]!]! };
}

/** The unit labels a column name may declare, with the unit each is recorded as. */
const READ_UNITS: Readonly<Record<string, 'metre' | 'us-survey-foot'>> = { m: 'metre', usft: 'us-survey-foot' };

/** The unit x, y and z name together, the names with each stem in place of its name, and the x, y and z names. */
interface ColumnUnit {
  readonly unit: 'metre' | 'us-survey-foot';
  readonly stems: readonly string[];
  readonly columns: readonly [string, string, string];
}

/**
 * The unit of a header whose x, y and z names all carry one unit read from a
 * name, metres (`easting_m`) or US survey feet (`x_usft`), or null. Every
 * axis must carry it, no other column may name an axis, and x and y must be
 * projected names: a length unit on longitude or latitude is not read. Bare
 * `ft` is not read, as the international and the US survey foot share it.
 */
function columnUnit(names: readonly string[]): ColumnUnit | null {
  const at: Partial<Record<'x' | 'y' | 'z', number>> = {};
  let unit: string | null = null;
  for (let i = 0; i < names.length; i++) {
    const lower = names[i]!.trim().toLowerCase();
    if (['x', 'y', 'z'].includes(COLUMN_ALIASES[lower] ?? '')) return null;
    const u = unitSuffixed(names[i]!);
    if (!u) continue;
    if (at[u.axis] !== undefined || ANGULAR_NAMES.has(u.stem) || (unit !== null && u.unit !== unit)) return null;
    unit = u.unit;
    at[u.axis] = i;
  }
  const read = unit !== null ? READ_UNITS[unit] : undefined;
  if (!read || at.x === undefined || at.y === undefined || at.z === undefined) return null;
  const stems = names.map((n) => unitSuffixed(n)?.stem ?? n);
  const shown = (i: number): string => names[i]!.trim();
  return { unit: read, stems, columns: [shown(at.x), shown(at.y), shown(at.z)] };
}

/** Whitespace header fields with a bracketed unit joined to the name before it. */
function joinBracketedUnits(tok: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tok) {
    if (out.length > 0 && BRACKETED_UNIT.test(t)) out[out.length - 1] += ` ${t}`;
    else out.push(t);
  }
  return out;
}

/** Names of a column of point numbers, compared as `NOT_COORDINATES` is. */
const POINT_NUMBERS: readonly string[] = [
  'id', 'pointid', 'ptid', 'pid', 'fid', 'oid', 'objectid', 'gid', 'uid', 'point', 'pt',
  'index', 'idx', 'pointindex', 'number', 'pointnumber', 'pointno', 'no', 'nr', 'num',
];

/**
 * Column names that are not coordinates, compared in lower case with spaces,
 * `_`, `-` and `.` removed. Reading a file by position under a header that puts
 * one of these in its first three columns would make it x, y or z.
 */
const NOT_COORDINATES: ReadonlySet<string> = new Set([
  ...POINT_NUMBERS, 'name', 'pointname', 'label', 'code', 'station',
  'class', 'classification', 'classcode', 'time', 'gpstime', 'timestamp', 'datetime', 'date',
  'intensity', 'r', 'g', 'b', 'red', 'green', 'blue', 'rgb', 'color', 'colour',
]);

/** Coordinate words this reader does not map, used only to tell a header from a title and to see whether names stand in place. */
const UNMAPPED_COORDINATE_WORDS: ReadonlyMap<string, string> = new Map([['east', 'x'], ['north', 'y'], ['up', 'z']]);

/** A name with spaces, `_`, `-` and `.` removed, in lower case. */
function bareName(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_.-]/g, '');
}

/** How many words of a line are coordinate words, and how many are column words of any kind. */
function columnWords(names: readonly string[]): { coordinates: number; known: number } {
  let coordinates = 0;
  let known = 0;
  for (const raw of names) {
    const lower = raw.trim().toLowerCase();
    const axis = ['x', 'y', 'z'].includes(COLUMN_ALIASES[lower] ?? '') || unitSuffixed(raw) !== null || UNMAPPED_COORDINATE_WORDS.has(lower);
    if (axis) coordinates++;
    if (axis || COLUMN_ALIASES[lower] !== undefined || NOT_COORDINATES.has(bareName(raw))) known++;
  }
  return { coordinates, known };
}

/**
 * True when a line of words has the shape of a header row and not of a title:
 * every word is a column word, or two or more are coordinate words. The words
 * `Red Rock Canyon` and `Name of site` are titles; `id east north up` is a
 * header.
 */
function headerShaped(names: readonly string[]): boolean {
  const { coordinates, known } = columnWords(names);
  return coordinates >= 2 || known === names.length;
}

/**
 * True when a comment is a list of columns and not prose: three coordinate
 * words, two with at most one unknown word, or column words only.
 */
function listsColumns(names: readonly string[]): boolean {
  const { coordinates, known } = columnWords(names);
  if (known === names.length) return coordinates > 0 || known > 2;
  return coordinates > 2 || (coordinates === 2 && known === names.length - 1);
}

/** True when x, y and z are named at these places, the first three in that order if none are given, with a unit or without. */
function namesInPlace(names: readonly string[], at: readonly number[] = [0, 1, 2]): boolean {
  return mixedPairRefusal(names) === null && (['x', 'y', 'z'] as const).every((axis, i) => {
    const name = (names[at[i]!] ?? '').trim().toLowerCase();
    return (unitSuffixed(name)?.axis ?? COLUMN_ALIASES[name] ?? UNMAPPED_COORDINATE_WORDS.get(name)) === axis;
  });
}

/** The first three names that are not coordinates. */
function leadingNonCoordinates(names: readonly string[]): string[] {
  return names.slice(0, 3).map((n) => n.trim()).filter((n) => NOT_COORDINATES.has(bareName(n)));
}

/** `a`, `a and b`, `a, b and c`. */
function wordList(items: readonly string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const NAME_AXES = 'name the columns x, y and z (or easting, northing, elevation)';
const NAME_THEM = `N${NAME_AXES.slice(1)}.`;
const NAME_OR_REORDER = `N${NAME_AXES.slice(1)}, or put x, y and z first with no column before them.`;

/**
 * The advice for longitude and latitude columns named with a degree suffix
 * (`lon_deg`, `lat_deg`), or null. Degrees are what lon and lat hold, so the
 * fix is the name, not a conversion.
 */
function degreeRename(cols: ReadonlyArray<{ name: string; axis: 'x' | 'y' | 'z'; unit: string }>): string | null {
  if (cols.length === 0 || !cols.every((u) => u.unit === 'deg' && u.axis !== 'z')) return null;
  const to = cols.map((u) => (u.axis === 'x' ? 'lon' : 'lat'));
  return `Rename ${wordList(cols.map((u) => u.name))} to ${wordList(to)}.`;
}

const UNIT_RULE = 'A unit in a column name is read only when x, y and z all name the same unit, metres (m) or US survey feet (usft).';

/**
 * Why the units of the coordinate names in a header that names no plain axis
 * are not read, and what to do. In order: degrees, mixed units, bare feet, a
 * unit on only some axes, a length unit on longitude or latitude, and any
 * other unit.
 */
function unitRefusalText(cols: ReadonlyArray<{ name: string; axis: 'x' | 'y' | 'z'; stem: string; unit: string }>): { how: string; why: string } {
  const units = [...new Set(cols.map((u) => u.unit))];
  const how = units.length > 1 ? `different units (${units.join(', ')})` : `a unit (${units[0]})`;
  const rename = degreeRename(cols);
  if (rename) return { how, why: `Degrees in a column name are not read. ${rename} Name the height column z or elevation.` };
  if (units.some((u) => u === 'deg' || u === 'rad')) return { how, why: `Degrees in a column name are not read. ${NAME_THEM}` };
  if (units.length > 1) return { how, why: `${UNIT_RULE} No value is converted. Convert the values to one unit, then name x, y and z with it.` };
  if (units[0] === 'ft') {
    const x = cols.find((u) => u.axis === 'x')?.stem ?? 'x';
    return { how, why: `ft can be the international foot or the US survey foot, so the unit is not read. Name US survey feet usft (${x}_usft), or convert the values to metres and name them with m.` };
  }
  if (new Set(cols.map((u) => u.axis)).size < 3) return { how, why: `${UNIT_RULE} Name all three with one unit, or ${NAME_AXES}.` };
  if (cols.some((u) => ANGULAR_NAMES.has(u.stem))) return { how, why: `Longitude and latitude are angles, so a length unit on them is not read. ${NAME_THEM}` };
  return { how, why: `${UNIT_RULE} No value is converted. Convert the values to metres or US survey feet, then name the columns with that unit.` };
}

/**
 * The refusal for a list of column names that cannot be mapped to x, y and z
 * and must not be read by position, or null. In order: two columns for one
 * axis; coordinate names that carry a unit that is not read (`x_ft`, or a
 * unit on only some axes); some of x, y and z but not all three; and no axis
 * at all with a column that is not a coordinate (an id, a class, a colour)
 * among the first three. Reading any of these by position would put the
 * wrong column into x, y or z. x, y and z that all name metres or US survey
 * feet are mapped (see {@link columnUnit}).
 */
function headerRefusal(names: readonly string[]): string | null {
  if (columnUnit(names)) return null;
  const clash = axisClash(names);
  if (clash) return clash;
  const mixed = mixedPairRefusal(names);
  if (mixed) return mixed;
  const m = namedColumns(names);
  const axes = (['x', 'y', 'z'] as const);
  const named = axes.filter((a) => m[a] >= 0);
  if (named.length === 3) return null;
  const shown = names.map((n) => n.trim());
  const found = `(found: ${shown.filter((n) => n !== '').join(', ')})`;
  const withUnit = shown.flatMap((n) => { const u = unitSuffixed(n); return u ? [{ name: n, ...u }] : []; });
  if (named.length === 0) {
    if (withUnit.length > 0) {
      const { how, why } = unitRefusalText(withUnit);
      return `The header names ${wordList(withUnit.map((u) => u.name))} with ${how} ${found}. ${why}`;
    }
    const other = leadingNonCoordinates(names);
    if (other.length === 0) return null;
    return `The header names no x, y or z column, and ${wordList(other)} ${other.length > 1 ? 'are not coordinates' : 'is not a coordinate'} ${found}. ${NAME_OR_REORDER}`;
  }
  const missingAxes = axes.filter((a) => m[a] < 0);
  const missing = missingAxes.map((a) => (a === 'z' ? 'height' : a));
  const unitHits = withUnit.filter((u) => missingAxes.includes(u.axis));
  const unitCols = unitHits.map((u) => u.name);
  const namedAs = named.map((a) => names[m[a]]!.trim());
  const rename = degreeRename(unitHits);
  let fix: string;
  if (rename) {
    fix = `${wordList(unitCols)} ${unitCols.length > 1 ? 'have' : 'has'} a unit, which is not read. ${rename}`;
  } else if (unitCols.length > 0) {
    fix = `${wordList(unitCols)} ${unitCols.length > 1 ? 'have' : 'has'} a unit and ${wordList(namedAs)} ${namedAs.length > 1 ? 'do' : 'does'} not. ${UNIT_RULE} Name all three with one unit, or none.`;
  } else {
    // Some of x, y and z are named, so the columns are not in x, y, z order: only naming them helps.
    fix = missing.length === 1 && missing[0] === 'height' ? 'Name the height column z or elevation.' : NAME_THEM;
  }
  return `The header names ${namedAs.join(' and ')} but no ${missing.join(' or ')} column ${found}. ${fix}`;
}

/**
 * True when a whitespace first line that starts with a word may still be a
 * header: it names two or more of x, y and z, an exact x, y or z, an axis
 * with a unit (`x_ft`), or a column that is not a coordinate among its first
 * three (`point_id east north`). One height word alone (`Site elevation
 * survey`) is a title.
 */
function titleMayBeHeader(names: readonly string[]): boolean {
  // A lone e, n or h is a word in a title (`Plot N h`), not an axis.
  const m = rankedColumns(names.filter((n) => !/^[enh]$/i.test(n.trim())));
  if ((['x', 'y', 'z'] as const).filter((a) => m[a] >= 0).length >= 2) return true;
  if (names.some((n) => unitSuffixed(n) !== null)) return true;
  // One word that is also a column name (`Red Rock Canyon`, `Name of site`,
  // `x marks spot`) does not make a title a header: the line needs the shape.
  const hint = leadingNonCoordinates(names).length > 0 || names.some((n) => /^[xyz]$/i.test(n.trim()));
  return hint && headerShaped(names);
}

/** Most step statements kept from the headers of an appended file. */
const MAX_STEP_LINES = 128;
/** Most comments above the data that list columns and map no x, y and z, each checked at the first record. */
const MAX_UNMAPPED_COMMENTS = 16;
const OLV_HEADER = /^#\s*OpenLiDARViewer (ASC|XYZ) export\s*$/;

/**
 * The selection of an OLV XYZ whose parts may have been appended to one file:
 * the first part's selection (`first`, null when it states none), the
 * selection of each part that starts with an OLV header or selection line
 * after rows of data, and the rows of each part. Parts that state different
 * selections (one stating none included), or a part with more rows than it
 * says it wrote (rows appended with no header), give the mixed history with
 * every count unknown, whatever the order of the parts. Parts that all state
 * one selection keep it, even when together they hold more rows than it wrote
 * (one export joined to itself); the caller notes that with `repeatedRows`.
 */
function appendedXyzSelection(
  first: InheritedSelection | null,
  later: readonly (InheritedSelection | null)[],
  rows: readonly number[],
): { readonly selection: InheritedSelection | null; readonly mixedParts: boolean } | null {
  const parts = [first, ...later];
  const keys = new Set(parts.map((h) => JSON.stringify(h)));
  const tooMany = parts.some((h, i) => h !== null && h.keptPoints !== null && (rows[i] ?? 0) > h.keptPoints);
  if (keys.size <= 1 && !tooMany) return first ? { selection: first, mixedParts: false } : null;
  const kinds = new Set(parts.map((h) => h?.pointKind ?? null));
  const kind = !tooMany && kinds.size === 1 ? [...kinds][0]! : null;
  return { selection: mixedSelection(kind), mixedParts: true };
}
/** Added to the warning about a first record wider than the header when a comma may stand inside its numbers. */
const SPLIT_HINT = ' If the numbers have a comma inside (100,75 or 1,250.5), each one is split in two and read in the wrong columns. Write them without one.';
const CRS_COMMENT = /^#\s*crs:\s*(?:EPSG:(\d{1,6})\s*$)?/;
/** The named local units, and the unit of a `# crs:` line that is exactly the name OLV gives local coordinates in one. */
const LOCAL_UNITS = Object.keys(LOCAL_UNIT_NAMES) as LocalLinearUnit[];
function localUnitNamed(line: string): number | undefined {
  const name = /^#\s*crs:(.*)$/.exec(line)?.[1]!.trim();
  const unit = LOCAL_UNITS.find((u) => LOCAL_UNIT_NAMES[u] === name);
  return unit && metresPerLinearUnit(unit);
}
/** The header lines of an OLV point list that tell how its intensity was written (see `legacyNormalisedIntensity`). */
const INTENSITY_COMMENT = /^#\s*(?:intensity|Conversion event spectral-reduced):/;
const VERTICAL_CRS_COMMENT = /^#\s*vertical-crs:\s*EPSG:(\d{1,6})\s*$/;
const COLUMNS_COMMENT = /^#\s*columns:\s*(\S.*)$/i;
/** A `//`, `%` or `;` comment marker, as CloudCompare, MATLAB and some survey tools write before column names. */
const OTHER_COMMENT = /^(?:\/\/+|%+|;+)\s*/;
/** A `# key: value` comment: a statement about the file, never a line of column names. */
const DIRECTIVE_COMMENT = /^#+\s*[\p{L}][\p{L}\p{N} _-]*:/u;

/**
 * The names in a `# columns:` value. A leading count (`3 (x y z)`, `3: x y z`)
 * is not a name, and a bracket pair around the whole list is dropped.
 */
function columnsList(value: string): string {
  let s = value.trim().replace(/^\d+\s*[:=-]?\s*(?=\D)/, '');
  const wrapped = /^[([{](.*)[)\]}]$/.exec(s);
  if (wrapped && !/[()[\]{}]/.test(wrapped[1]!)) s = wrapped[1]!;
  return s;
}

/**
 * A comment line split into names on its own separator, `split` before units are
 * joined. A text that starts with `;` is a list whose first name is empty.
 */
function commentNames(text: string): { names: string[]; split: string[]; sep: Separator } {
  const sep: Separator = text.includes(',') ? ',' : text.includes('\t') ? '\t' : semicolonSeparated(text) || text.startsWith(';') ? ';' : null;
  const split = splitBy(text, sep).map(unquote);
  return { names: sep === null ? joinBracketedUnits(split) : split, split, sep };
}

/** What a list of names maps, to tell two declarations apart: the same columns read the same way. */
function mappingKey(names: readonly string[], map: ColumnMap): string {
  return JSON.stringify([names.length, map]);
}

/** How a column map reads the rows: the position of each value, the kind of the x and y pair, and whether intensity is normalised. */
interface ColumnMeaning {
  readonly map: ColumnMap;
  readonly kind: PairKind | null;
  readonly normalised: boolean;
}

function columnMeaning(map: ColumnMap, names: readonly string[] | null): ColumnMeaning {
  const intensityName = names && map.intensity >= 0 ? (names[map.intensity] ?? '').trim().toLowerCase() : '';
  return { map, kind: names ? horizontalPair(names).kind : null, normalised: NORMALISED_INTENSITY_NAMES.has(intensityName) };
}

/**
 * Whether a later declaration reads the rows differently from the one in
 * force: a value the first reads is at another position, a position is read
 * as another value, or x and y or intensity mean something else. A value the
 * later one does not name, or names where the first reads nothing, is not a
 * difference.
 */
function meaningDiffers(active: ColumnMeaning, later: ColumnMeaning): boolean {
  const keys = Object.keys(active.map) as (keyof ColumnMap)[];
  for (const k of keys) {
    const a = active.map[k];
    const b = later.map[k];
    if (a >= 0 && b >= 0 && a !== b) return true;
    if (b >= 0 && keys.some((o) => o !== k && active.map[o] === b)) return true;
  }
  if (active.kind && later.kind && active.kind !== later.kind) return true;
  return active.map.intensity >= 0 && later.map.intensity >= 0 && active.normalised !== later.normalised;
}

/** The mapping a comment line of names declares, or null when it is prose, metadata or names that map no x, y and z. */
function commentMapping(text: string, layout: readonly string[] | null): string | null {
  const { names, split } = commentNames(text.replace(/^;+/, ''));
  if (names.length < 2 || split.some((t) => Number.isFinite(num(t)))) return null;
  const declared = declaredColumns(names, layout);
  return declared ? mappingKey(names, declared) : null;
}

/** True when a comment lists columns that map no x, y and z (`# y_ft x_ft z_ft`, `# north east up`). */
function listsUnmappedColumns(text: string): boolean {
  const { names, split } = commentNames(text.replace(/^;+/, ''));
  return names.length > 1 && split.every((t) => !Number.isFinite(num(t))) && listsColumns(names);
}
/** OLV's XYZ note for classes the heuristic classifier made, with its method when named. */
const DERIVED_CLASS_COMMENT = /^#\s*classification:\s*DERIVED\b(?:\s*\(heuristic [^,)]*,\s*([^\s,)]+@[^\s,)]+))?/;
/** OLV's XYZ note for source classes cleared in the viewer. */
const CLEARED_CLASS_COMMENT = /^#\s*classification:\s*CLEARED\b/;
/** OLV's XYZ note for classes edited by hand in the viewer. */
const EDITED_CLASS_COMMENT = /^#\s*classification:\s*EDITED\b/;
/** OLV's XYZ note for Fill unclassified: the producer classes were kept, only the gaps derived. */
const FILLED_CLASS_COMMENT = /^#\s*classification:\s*FILLED\b/;
/** OLV's XYZ note for source codes of unknown origin (changed in OpenLiDARViewer, not known how). */
const ORIGIN_UNKNOWN_CLASS_COMMENT = /^#\s*classification:\s*ORIGIN UNKNOWN\b/;
/** OLV's XYZ note for derived codes made before the coordinate system of the scan was changed. */
const FRAME_REPLACED_CLASS_COMMENT = /^#\s*classification:\s*FRAME REPLACED\b/;
/**
 * A `classification_origin` value: `source`, `edited`, `cleared`, `derived` or
 * `derived:<method>`, where `cleared` and `derived` may end in `+edited`.
 * `derived` may also take `+filled` (before any `+edited`): Fill unclassified
 * kept the producer classes and derived only the gaps. It may end in
 * `+frame-replaced`: derived before the coordinate system changed. `unknown` (or
 * `unknown+edited`) is for codes of unknown origin: never read as source.
 */
const CLASS_ORIGIN_VALUE = /^(?:(edited)|(unknown)(\+edited)?|(source|cleared|derived)(?::(\S+?))?(\+filled)?(\+edited)?(\+frame-replaced)?)$/i;

/** Where reopened classes came from, as the file states it, and whether they were edited by hand. */
interface ClassOrigin { readonly state: 'source' | 'cleared' | 'derived'; readonly method?: string; readonly filled?: boolean; readonly edited?: boolean; readonly originUnknown?: boolean; readonly frameReplaced?: boolean }

/** The class notes one part of an XYZ states: the file, or a part appended after rows of data. */
interface PartNotes { stated: ClassOrigin | null; edited: boolean; filled: boolean; unknown: boolean; replaced: boolean; noted: boolean }

const emptyNotes = (): PartNotes => ({ stated: null, edited: false, filled: false, unknown: false, replaced: false, noted: false });

/** Read one comment line into a part's class notes; true when it is a class note. */
function readClassNote(line: string, p: PartNotes): boolean {
  const derivedM = DERIVED_CLASS_COMMENT.exec(line);
  if (derivedM) p.stated = { state: 'derived', ...(derivedM[1] ? { method: derivedM[1] } : {}) };
  else if (CLEARED_CLASS_COMMENT.test(line)) p.stated = { state: 'cleared' };
  else if (EDITED_CLASS_COMMENT.test(line)) p.edited = true;
  else if (FILLED_CLASS_COMMENT.test(line)) p.filled = true;
  else if (ORIGIN_UNKNOWN_CLASS_COMMENT.test(line)) p.unknown = true;
  else if (FRAME_REPLACED_CLASS_COMMENT.test(line)) p.replaced = true;
  else return false;
  p.noted = true;
  return true;
}

/** A class note line, as {@link readClassNote} reads one. */
const isClassNote = (line: string): boolean => readClassNote(line, emptyNotes());

/**
 * The origin one part's notes state. Every part is OLV-written (it starts at
 * an OLV header, selection or class note line), and OLV notes every origin
 * but the producer's classes, so a part with no note holds source classes.
 */
function partOrigin(p: PartNotes): ClassOrigin {
  if (p.unknown) return { state: 'source', originUnknown: true, ...(p.edited ? { edited: true } : {}) };
  const base: ClassOrigin = p.stated ?? { state: 'source' };
  return { ...base, ...(base.state === 'derived' && p.filled ? { filled: true } : {}), ...(p.edited ? { edited: true } : {}), ...(base.state === 'derived' && p.replaced ? { frameReplaced: true } : {}) };
}

/**
 * The origin of an XYZ made of appended parts (`cat a.xyz b.xyz`): any part of
 * unknown origin makes the whole unknown, then derived wins over cleared over
 * source. Filled only when every part is the same fill. `mixed` names the
 * parts' origins when they differ.
 */
function combinePartOrigins(parts: readonly ClassOrigin[]): { origin: ClassOrigin; mixed: string[] | null } {
  const word = (o: ClassOrigin): string => (o.originUnknown ? 'unknown' : `${o.state}${o.filled ? ' (filled)' : ''}`);
  const words = [...new Set(parts.map(word))];
  const edited = parts.some((o) => o.edited === true);
  const pick = parts.find((o) => o.originUnknown) ?? parts.find((o) => o.state === 'derived') ?? parts.find((o) => o.state === 'cleared') ?? parts[0]!;
  const origin: ClassOrigin = {
    state: pick.state,
    ...(pick.method ? { method: pick.method } : {}),
    ...(pick.originUnknown ? { originUnknown: true } : {}),
    ...(words.length === 1 && pick.filled ? { filled: true } : {}),
    ...(edited ? { edited: true } : {}),
    ...(parts.some((o) => o.frameReplaced) ? { frameReplaced: true } : {}),
  };
  return { origin, mixed: words.length > 1 ? words : null };
}

/** The origin a `classification_origin` value states, or null when it is not one. */
function classOriginOf(value: string): ClassOrigin | null {
  const m = CLASS_ORIGIN_VALUE.exec(value);
  if (!m) return null;
  if (m[1]) return { state: 'source', edited: true };
  if (m[2]) return { state: 'source', originUnknown: true, ...(m[3] ? { edited: true } : {}) };
  // A `source` base takes no `+edited`: that file writes `edited`.
  const state = m[4]!.toLowerCase() as ClassOrigin['state'];
  if (state === 'source' && (m[5] || m[6] || m[7])) return null;
  if (state !== 'derived' && (m[6] || m[8])) return null;
  return { state, ...(m[5] ? { method: m[5] } : {}), ...(m[6] ? { filled: true } : {}), ...(m[7] ? { edited: true } : {}), ...(m[8] ? { frameReplaced: true } : {}) };
}

/** Written by OLV's XYZ export: colour values are whole 0-255 numbers. */
const BYTE_COLOUR_COMMENT = /^#\s*colou?r:\s*0-255\s*$/i;
/** Colour values are 0-1 fractions, whole 0 and 1 included. */
const UNIT_COLOUR_COMMENT = /^#\s*colou?r:\s*0-1\s*$/i;

/**
 * Load a `.xyz` / `.csv` point cloud into a `PointCloud`.
 *
 * @param buffer     Raw file bytes.
 * @param name       Display name (defaults to `"cloud.xyz"`).
 * @param onProgress Optional staged-progress callback for the chunked decode.
 */
export function loadXyz(
  buffer: ArrayBuffer,
  name = 'cloud.xyz',
  onProgress?: (u: ProgressUpdate) => void,
): Promise<PointCloud> {
  return new Promise((resolve) => resolve(loadXyzSync(buffer, name, onProgress)));
}

const ESRI_GRID_REFUSAL =
  'This file is an ESRI ASCII raster grid (ncols/nrows header), not a point list. Open it in a GIS as a raster.';
const GRASS_GRID_REFUSAL =
  'This file is a GRASS ASCII raster grid (north/south/east/west header), not a point list. Open it in a GIS as a raster.';

/** Number of leading content lines inspected for a raster header. */
const GRID_HEAD_LINES = 8;

type GridKind = 'esri' | 'grass' | null;

/**
 * Classifies the leading content lines. ESRI ASCII grid: `ncols` and `nrows`,
 * `cellsize` or `dx` with `dy`, and an `xll`/`yll` corner or centre key, in any
 * order and case. GRASS ASCII raster: `north:`, `south:`, `east:`, `west:` plus
 * `rows:` and `cols:`.
 */
function gridHeaderKind(lines: readonly string[]): GridKind {
  const has = (re: RegExp): boolean => lines.some((l) => re.test(l));
  const key = (k: string): boolean => has(new RegExp(`^${k}\\s+\\S`, 'i'));
  if (
    key('ncols') &&
    key('nrows') &&
    (key('cellsize') || (key('dx') && key('dy'))) &&
    has(/^[xy]ll(corner|center)\s+\S/i)
  ) {
    return 'esri';
  }
  const g = (k: string): boolean => has(new RegExp(`^${k}\\s*:\\s*\\S`, 'i'));
  if (g('north') && g('south') && g('east') && g('west') && g('rows') && g('cols')) return 'grass';
  return null;
}

function refuseGrid(lines: readonly string[]): void {
  const kind = gridHeaderKind(lines);
  if (kind === 'esri') throw new LoadError('unsupported-format', ESRI_GRID_REFUSAL, undefined, { userFacing: true });
  if (kind === 'grass') throw new LoadError('unsupported-format', GRASS_GRID_REFUSAL, undefined, { userFacing: true });
}

/** A whole number written without a decimal point or exponent. */
const WHOLE_NUMBER = /^[+-]?\d+$/;

/** Rows a first column must count up over before it is read as a point id. */
const ID_MIN_ROWS = 3;

const ID_COLUMN_WARNING =
  'The first column starts at 0 or 1 and counts up by 1 on every row, so it was read as a point id; x, y and z come from columns 2 to 4. If the first column is x, add a first line that names the columns, such as "x y z intensity", and open the file again.';

const COUNTED_X_WARNING =
  'The first column starts at 0 or 1 and counts up by 1 on every row, but columns 4 to 6 hold colour values on every row, so the file was read as x, y, z, red, green, blue. If the first column is a point id, add a first line that names the columns, such as "id x y z", and open the file again.';

/**
 * Reads the file. With `leadingId`, a file read by position takes x, y and z
 * from columns 2 to 4 (and colour from 5 to 7), as when the first pass found
 * the first column to start at 0 or 1 and count up by 1 on every row (see
 * `idRun` below).
 */
function loadXyzSync(
  buffer: ArrayBuffer,
  name: string,
  onProgress?: (u: ProgressUpdate) => void,
  leadingId = false,
): PointCloud {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const rgb: number[] = [];
  const intensities: number[] = [];
  // Per point: ATTR_COLOUR_INVALID / ATTR_INTENSITY_INVALID for a missing value.
  const invalid: number[] = [];
  let colorMax = 0;
  // Set by a `# colour: 0-255` or `# colour: 0-1` comment; otherwise values
  // all at or below 1, some of them fractional or written with a decimal
  // point, are read as 0-1 colour.
  let byteColour = false;
  let unitColour = false;
  let fractionalColour = false;

  // The first eight content lines decide whether this is a raster grid header.
  const head: string[] = [];

  let lineNo = 0;
  // Decided by the first point line (a header or title line before it does not count). A comma or
  // semicolon keeps field positions; tabs do only under a tab-separated header with a space in a name.
  let sep: Separator | undefined;
  let tabData = false;
  // Decided by a header or `# columns:` comment, else by the first data line.
  let columns: ColumnMap | null = null;
  const layout = scannerTextLayout(name);
  let layoutWidth = 0;
  // A file read by position with four or more columns: whether its first
  // column is a whole number that starts at 0 or 1 and counts up by 1 on
  // every row read so far.
  // A row that breaks the count, or a record with an unreadable coordinate, ends
  // the run, and the whole file keeps the reading from columns 1 to 3.
  // `notByte` and `notUnit` hold a bit per column (tok index 3 to 6) with a
  // value on some row that is not a whole number from 0 to 255, or not from 0 to 1.
  let idRun: { next: number; rows: number; notByte: number; notUnit: number } | null = null;
  let idBroken = false;
  let seenData = false;
  let seenHeaderRow = false;
  // The names of the header row that was mapped, to check against the first record.
  let mappedHeader: string[] | null = null;
  // A names-only line that cannot be mapped (see headerRefusal): refused if the data has as many fields
  // (at least as many for a separated line, which cannot be a title).
  // `unsure`: it stands under more than one line of title.
  let partialHeader: { names: string[]; strict: boolean; refusal: string; fromTitle: boolean; unsure: boolean } | null = null;
  let titleAbove = false;
  // A names-only line that was skipped: a title, or a header of names this reader does not know.
  let skippedNames: { names: string[]; title: boolean } | null = null;
  // The last comment line before the data, without its marker: a header when it holds only names.
  let commentHeader: string | null = null;
  // The last comment line of names that maps x, y and z. It holds until the
  // first record: a metadata or prose comment after it does not clear it.
  let namedComment: string | null = null;
  // The comment lines that list columns and map no x, y and z, the last one at the end. They hold as long.
  const unmappedComments = new Set<string>();
  // What holds for those lists at the first record. `rule`: the rule of a list that stands alone, when no line
  // gave the columns or a comment did that may be prose. `report`: a load warning. `ignore`: nothing is said.
  let otherLists: 'rule' | 'report' | 'ignore' = 'rule';
  // The separator of the header row that was mapped.
  let headerSep: Separator = null;
  // The first column declaration in a comment (names or `# columns:`), to refuse one that differs.
  let commentDeclaration: { key: string; line: number; text: string } | null = null;
  const declareInComment = (key: string, n: number, text: string): void => {
    if (commentDeclaration && commentDeclaration.key !== key) {
      throw new LoadError(
        'malformed-file',
        `Lines ${commentDeclaration.line} and ${n} name the columns in two different ways ("${commentDeclaration.text}" and "${text}"). Keep the one that matches the data.`,
        undefined,
        { userFacing: true },
      );
    }
    commentDeclaration ??= { key, line: n, text };
  };
  const noteComment = (text: string | null, n: number): void => {
    commentHeader = text;
    const key = text === null ? null : commentMapping(text, layout);
    if (key === null) {
      if (text !== null && listsUnmappedColumns(text)) {
        unmappedComments.delete(text);
        unmappedComments.add(text);
        if (unmappedComments.size > MAX_UNMAPPED_COMMENTS) unmappedComments.delete(unmappedComments.values().next().value!);
      }
      return;
    }
    declareInComment(key, n, text!);
    namedComment = text;
  };
  const headerWarnings: string[] = [];
  // The columns of a file that names none: those the extension gives, else x y z, then r g b
  // when the record has them, each one column on after a point id.
  const byPosition = (fields: readonly string[]): ColumnMap => {
    if (layout) return rankedColumns(layout);
    const at = leadingId ? 1 : 0;
    const colour = fields.length >= at + 6 && [3, 4, 5].every((i) => isMissing(fields[at + i]) || Number.isFinite(num(fields[at + i])));
    return { x: at, y: at + 1, z: at + 2, r: colour ? at + 3 : -1, g: colour ? at + 4 : -1, b: colour ? at + 5 : -1, intensity: -1, classification: -1, classOrigin: -1, withheld: -1 };
  };
  const readByPosition = layout ? `The columns were read in the order of the file extension (${layout.join(', ')}).` : 'The columns were read by position.';
  const howRead = (): string => (columns && declaredNames ? `The columns were read as the ${mappedHeader ? 'line' : 'comment'} (${declaredNames.filter((t) => t !== '').join(', ')}) names them.` : readByPosition);
  // A refusal for names of x, y and z in place behind a point number. It is lifted when the first column counts up.
  let heldRefusal: string | null = null;
  const malformed = (message: string): LoadError => new LoadError('malformed-file', message, undefined, { userFacing: true });
  /**
   * Refuses the load for column names that map no x, y and z. Names under lines
   * of title or before another comment (`unsure`) give a load warning when they
   * name x, y and z in the columns these are read from.
   */
  const refuseNames = (names: readonly string[], refusal: string, unsure: boolean): void => {
    const numbersFirst = POINT_NUMBERS.includes(bareName(names[0] ?? '')) && namesInPlace(names.slice(1));
    const inPlace = columns ? namesInPlace(names, [columns.x, columns.y, columns.z]) : leadingId ? numbersFirst : namesInPlace(names);
    // A list that names the same places as the line that gave the columns leaves the positions right.
    if ((unsure || columns) && inPlace) headerWarnings.push(`${refusal} ${howRead()}`);
    else if (unsure && numbersFirst && !leadingId) heldRefusal = refusal;
    else throw malformed(refusal);
  };
  /**
   * Called at the first record for a comment of names it is not read by. Column
   * names that map no x, y and z refuse the load when one stands for each field
   * (see refuseNames). Otherwise a load warning says that the names were not used.
   */
  const reportUnusedNames = (names: readonly string[], named: ColumnMap | null, fields: readonly string[], whole: boolean, last: boolean, n: number): void => {
    const shown = names.filter((t) => t !== '');
    let why: string;
    if (named) {
      const read = byPosition(fields);
      const agrees = (Object.keys(named) as (keyof ColumnMap)[]).every((k) => (named[k] >= 0 ? named[k] === read[k] : read[k] < 0 || read[k] >= names.length));
      const plain = names.length === 3 && named.x === 0 && named.y === 1 && named.z === 2;
      // `//X Y Z` over x y z r g b: the order read by position holds every field.
      const everyField = agrees && Object.values(read).filter((i) => i >= 0).length === fieldCount(fields);
      // Prose that holds x, y and z in place says nothing else, and a point id or an extension has its own order.
      if (!whole && (everyField || ((plain || agrees) && (leadingId || layout || columnWords(names).known < names.length)))) return;
      why = whole ? `does not fit the first record (line ${n})` : '';
    } else if (whole) {
      if (!titleMayBeHeader(names) && !headerShaped(names)) return;
      const refusal = headerRefusal(names);
      // The words of any other comment may be prose, so only a list of columns refuses the load.
      const header = last && titleMayBeHeader(names);
      const { coordinates, known } = columnWords(names);
      if (refusal && otherLists === 'rule' && (header || (coordinates > 0 && known === names.length) || (listsColumns(names) && titleMayBeHeader(names)))) {
        refuseNames(names, refusal, !header);
        return;
      }
      if (refusal) {
        headerWarnings.push(`${refusal} ${howRead()}`);
        return;
      }
      why = 'names no x, y or z column';
    } else {
      if (!listsColumns(names)) return;
      why = '';
    }
    const count = fieldCount(fields);
    headerWarnings.push(
      `The comment that names the columns (${shown.join(', ')}) ${why || `has ${shown.length} names but the first record has ${count} ${count === 1 ? 'field' : 'fields'}`}, so it was not used. ${howRead()}`,
    );
  };
  // Lines that are neither empty nor comments, counted from the top.
  let contentLines = 0;
  // Comments before the first content line, where OLV writes its header.
  let leadingComments = true;
  let olvHeader = false;
  const intensityComments: string[] = [];
  let crsEpsg: number | null = null;
  let crsSeen = false;
  let verticalEpsg: number | null = null;
  let verticalUnit: number | undefined;
  let verticalUnitAssumed = false;
  let depthAxis = false;
  // Metres per unit of local x and y: by the name in the crs line, and by the horizontal-unit line.
  let namedLocalUnit: number | undefined;
  let horizontalUnit: number | undefined;
  // Records skipped for a missing or unreadable coordinate.
  const badLines: number[] = [];
  let badCount = 0;
  // The fields of the header, or of the first record when that has more, and
  // the records with values past them: skipped when a comma inside a value may
  // have moved one that is read, read from the left otherwise (wideRecords.ts).
  let width: RowWidth | null = null;
  // The first record's width when it is more than its header's. It holds under a repeated header too.
  let raised: RowWidth | null = null;
  let headerWidth = 0;
  // The fields of the records above a repeated header that names at least two fewer. One
  // field more cannot be told from a number split at its decimal comma.
  let above = 0;
  const split = wideRows();
  const wide = wideRows();
  const kinds = new ColumnKinds();
  let readColumns: ReadColumns | null = null;
  // The number of points some programs write on a line of its own above the data.
  let countLine = false;
  let missingColour = 0;
  let colourBeyondByte = 0;
  let missingIntensity = 0;
  const classes: number[] = [];
  // The flag byte of each row, from the `withheld` column, and the first line where it is not 0 or 1.
  const withheldMarks: number[] = [];
  let badWithheld: number | null = null;
  let missingClass = 0;
  // The first value that is not a whole number from 0 to 255: the column is then not read as classification.
  let badClass: { line: number; value: string } | null = null;
  // Stated by an XYZ `# classification:` note or by the CSV `classification_origin` column.
  let commentOrigin: ClassOrigin | null = null;
  let commentEdited = false;
  let commentFilled = false;
  let commentUnknown = false;
  const columnOrigins = new Map<string, ClassOrigin>();
  // The selection the rows of an OLV CSV state, checked on every row (olvSelection.ts).
  let csvSelection: SelectionRows | null = null;
  // The selection an OLV XYZ states in its structured comment line.
  let xyzSelection: InheritedSelection | null = null;
  // An OLV XYZ appended after rows of data (`cat a.xyz b.xyz`) starts a part
  // with its own header and selection line; each later part's selection, null
  // when it states none, and the rows of every part, the first included.
  const laterParts: Array<InheritedSelection | null> = [];
  const partRows: number[] = [0];
  let openPart: { selection: InheritedSelection | null } | null = null;
  // The class notes of each part appended after rows of data. A part, for
  // its selection and its notes alike, starts at an OLV header, selection or
  // class note line after rows of data: an appended OLV export.
  const laterNotes: PartNotes[] = [];
  // The lines of every OLV header that state the step of the source's coordinates.
  const stepLines: string[] = [];
  const noteStep = (line: string): void => {
    const text = line.replace(/^#+\s*/, '');
    if (stepLines.length < MAX_STEP_LINES && isStatedStepLine(text)) stepLines.push(text);
  };
  let openNotes: PartNotes | null = null;
  const firstNotes: PartNotes = emptyNotes();
  // Other comment lines after rows of data: the rows after them may come from
  // another file, so the origin the file states is not known to hold for them.
  let pendingForeign: number | null = null;
  const foreignLines: number[] = [];
  let foreignCount = 0;
  const notePart = (line: string, n: number): void => {
    const sel = readXyzSelectionLine(line);
    if (sel === null && !OLV_HEADER.test(line) && !isClassNote(line)) {
      if (openPart === null) pendingForeign ??= n;
      return;
    }
    openPart ??= { selection: null };
    openNotes ??= emptyNotes();
    if (sel && openPart.selection === null) openPart.selection = sel;
  };
  // The declarations of an OLV part appended after rows of data, read as the
  // first part's are: the first of each under its product line. The file is
  // refused when one differs from the value the first part declared.
  let laterHeader: { crs: boolean; vertical: boolean; unit: boolean; horizontal: boolean } | null = null;
  // The vertical axis of an OLV part appended after rows of data, compared at its first record.
  let openAxis: { line: number; down: boolean } | null = null;
  const checkLaterAxis = (): void => {
    const { line, down } = openAxis!;
    openAxis = null;
    const word = (d: boolean): string => (d ? 'down (depths)' : 'up (heights)');
    if (down !== depthAxis) refuseLaterPart(line, 'vertical axis', word(down), word(depthAxis), 'height references');
  };
  const refuseLaterPart = (n: number, what: string, later: string, first: string, kind: string): never => {
    throw new LoadError(
      'malformed-file',
      `Line ${n} declares the ${what} ${later}, but an earlier part of the file declares ${first}. The parts declare different ${kind}. Split the file and open each part on its own.`,
      undefined,
      { userFacing: true },
    );
  };
  const unitText = (toMetres: number, assumed: boolean): string =>
    `${Number.isNaN(toMetres) ? 'a unit that cannot be read' : `${toMetres} m per unit`}${assumed ? ' (assumed)' : ''}`;
  const checkLaterPartReference = (line: string, n: number): void => {
    if (OLV_HEADER.test(line)) {
      laterHeader = { crs: false, vertical: false, unit: false, horizontal: false };
      openAxis = { line: n, down: false };
      openIntensity = { comments: [], noteLine: n, columnLine: null };
      return;
    }
    if (!laterHeader) return;
    if (openAxis && isDepthAxisLine(line)) openAxis = { line: n, down: true };
    if (openIntensity && INTENSITY_COMMENT.test(line)) {
      if (openIntensity.comments.length === 0) openIntensity.noteLine = n;
      openIntensity.comments.push(line);
    }
    const crsM = CRS_COMMENT.exec(line);
    if (crsM && !laterHeader.crs) {
      laterHeader.crs = true;
      const code = crsM[1] ? Number(crsM[1]) : null;
      if (crsSeen && code !== crsEpsg) {
        const show = (c: number | null): string => (c == null ? 'no EPSG code' : `EPSG:${c}`);
        refuseLaterPart(n, 'coordinate system', show(code), show(crsEpsg), 'coordinate systems');
      }
    }
    const xyUnit = laterHeader.horizontal ? undefined : localUnitNamed(line) ?? readHorizontalUnitComment(line);
    if (xyUnit !== undefined) {
      laterHeader.horizontal = true;
      const first = horizontalUnit ?? namedLocalUnit;
      if (first !== undefined && !Object.is(xyUnit, first)) {
        refuseLaterPart(n, 'horizontal unit', unitText(xyUnit, false), unitText(first, false), 'horizontal units');
      }
    }
    const vM = VERTICAL_CRS_COMMENT.exec(line);
    if (vM && !laterHeader.vertical) {
      laterHeader.vertical = true;
      const code = Number(vM[1]);
      if (verticalEpsg != null && code !== verticalEpsg) {
        refuseLaterPart(n, 'vertical coordinate system', `EPSG:${code}`, `EPSG:${verticalEpsg}`, 'height references');
      }
    }
    const unit = laterHeader.unit ? undefined : readVerticalUnitComment(line);
    if (unit !== undefined) {
      laterHeader.unit = true;
      const assumed = verticalUnitCommentAssumed(line);
      const first = verticalUnit;
      const same = first !== undefined && (Number.isNaN(unit) ? Number.isNaN(first) : unit === first) && assumed === verticalUnitAssumed;
      if (first !== undefined && !same) {
        refuseLaterPart(n, 'height unit', unitText(unit, assumed), unitText(first, verticalUnitAssumed), 'height references');
      }
    }
  };
  // Whether the intensity column named in `names`, under a header with `comments`, holds a display mapping.
  const intensityMapped = (names: readonly string[], comments: readonly string[]): boolean =>
    columnMeaning(columns!, names).normalised || legacyNormalisedIntensity(comments.join('\n'), true);
  // The intensity lines of an OLV part appended after rows of data, compared at its first record.
  let openIntensity: { comments: string[]; noteLine: number; columnLine: number | null } | null = null;
  const checkLaterIntensity = (): void => {
    const later = openIntensity!;
    openIntensity = null;
    if (later.columnLine === null || !declaredNames || !columns || columns.intensity < 0) return;
    const first = intensityMapped(declaredNames, intensityComments);
    const second = intensityMapped(declaredNames, later.comments);
    if (first === second) return;
    const show = (mapped: boolean): string => (mapped ? 'as normalised for display' : 'as measured');
    refuseLaterPart(second ? later.noteLine : later.columnLine, 'intensity', show(second), `it ${show(first)}`, 'kinds of intensity');
  };
  // A `# columns:` line or a header row after rows of data is checked against
  // the columns in force: the rows after it are read with those columns.
  // The names of a comment leave out the point number in column 1, so each stands one column on.
  let numbered = false;
  // The first line after rows of data that lists columns and maps no x, y and z.
  let laterUnread: string | null = null;
  const oneOn = (m: ColumnMap): ColumnMap => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'number' && v >= 0 ? v + 1 : v])) as unknown as ColumnMap;
  const checkLaterColumns = (names: readonly string[], n: number, shown: string): void => {
    const own = declaredColumns(names, layout);
    const later = own && numbered ? oneOn(own) : own;
    if (!later && listsColumns(names)) {
      laterUnread ??= `Line ${n} lists columns (${names.join(', ')}) that are not read as x, y and z. The rows under it were read with the columns of the rows above it.`;
    }
    if (!later || !columns) return;
    const mapped = layoutWidth ? scannerColumns(layout!, names, later).map : later;
    if (!meaningDiffers(columnMeaning(columns, declaredNames), columnMeaning(mapped, names))) return;
    throw new LoadError(
      'malformed-file',
      `Line ${n} names the columns in a different order or with a different meaning ("${shown}") from the columns the rows above it were read with. Split the file so each part has one column layout.`,
      undefined,
      { userFacing: true },
    );
  };
  // The rows under a repeated header are held to its fields.
  const holdTo = (names: readonly string[], raw: number): void => {
    if (!declaredColumns(names, layout)) return;
    const header: RowWidth = { raw, filled: filledCount(names), of: 'the header' };
    above = Math.max(above, width!.filled);
    if (above < header.filled + 2) above = 0;
    width = raised ? widerOf(header, raised) : header;
  };
  let unreadOrigin: string | null = null;
  // Some intensity is not a whole number from 0 to 65535, so the 16-bit
  // store cannot hold every measured value.
  let intensityBeyondStore = false;
  // Tabs: the column count a header declares, else that of the first complete
  // record of values, tells a tab that separates two columns from tabs that
  // only line the columns up (see tabRecordFields).
  let declaredWidth: number | null = null;
  let dataWidth: number | null = null;
  let tabMode: 'tabs' | 'padding' | null = null;
  // The names the columns were mapped from, by a header row, a comment or a `# columns:` line.
  let declaredNames: string[] | null = null;
  // Records with an empty field between tabs, read before anything settles the reading.
  const heldTabRecords: Array<{ raw: string; n: number }> = [];

  /**
   * The fields of a record that holds a tab, or null when the record is held
   * until a later one settles how to read it. The raw line is split, so a
   * leading tab (an empty first field) still counts. When no field is empty,
   * splitting at each tab and at runs of whitespace agree, and the record is
   * read as before. When one is, the record is split at each tab if that gives
   * no more fields than the width, and at runs of tabs if that gives exactly
   * the width; otherwise as earlier records of the file were, and refused if
   * none were.
   */
  const tabRecordFields = (raw: string, line: string, n: number, tok: string[]): string[] | null => {
    const tabs = splitTabs(raw);
    if (!tabs.includes('')) {
      if (dataWidth == null && tabs.length >= 3 && allValues(tabs)) {
        dataWidth = tabs.length;
        for (const held of heldTabRecords.splice(0)) onLine(held.raw, held.n, true);
      }
      return tok;
    }
    const ws = splitWhitespace(line);
    const width = declaredWidth ?? dataWidth;
    if (width == null) {
      if (!allValues(ws)) return tok;
      heldTabRecords.push({ raw, n });
      return null;
    }
    const tabFit = tabs.length <= width && (tabData || !tabs.some((f) => /\s/.test(f)));
    const verdict = tabFit ? 'tabs' : ws.length === width ? 'padding' : tabMode;
    if (verdict == null) {
      const against = declaredWidth != null ? `the ${width} header names` : `the ${width}-field records before it`;
      throw new LoadError(
        'malformed-file',
        `Line ${n} has an empty field between two tabs and fits neither reading of ${against}: split at each tab it has ${tabs.length} fields, split at runs of tabs it has ${ws.length}. Correct the line, or give every column a name.`,
        undefined,
        { userFacing: true },
      );
    }
    tabMode ??= verdict;
    return verdict === 'tabs' ? tabs : ws;
  };

  /** A comment above the data split into names, and the fields of the first record they stand over. */
  const listOver = (text: string, line: string, tok: string[]) => {
    const { names: all, split, sep: cSep } = commentNames(text);
    const spaced = cSep === '\t' && sep === null && line.includes('\t') && all.some((n) => /\s/.test(n));
    const fields = spaced ? splitTabs(line) : tok;
    const count = fieldCount(fields);
    const onePerField = (list: readonly string[]): boolean => list.length === fields.length || list.length === count;
    // `;x;y;z` has an empty first name when the records have one more column and the first holds a
    // row number or a label. Otherwise its `;` is a comment marker.
    const marked = text.startsWith(';');
    const unmarked = marked ? all.slice(all.findIndex((t) => t !== '')) : all;
    const rowIndex = sep === ';' && all.length === count && (WHOLE_NUMBER.test(fields[0]!) || startsWithWord(fields[0]))
      && !NOT_COORDINATES.has(bareName(unmarked[0] ?? ''));
    const names = rowIndex ? all : unmarked;
    const isList = names.length > 1 && split.every((t) => !Number.isFinite(num(t)));
    return { all, names, cSep, spaced, fields, count, marked, onePerField, whole: onePerField(names), isList, named: isList ? declaredColumns(names, layout) : null };
  };

  const holdsPoint = (fields: readonly string[]): boolean =>
    (columns ? [columns.x, columns.y, columns.z] : [0, 1, 2]).every((i) => Number.isFinite(num(fields[i])));

  const onLine = (raw: string, n: number, replay = false): void => {
    const line = raw.trim();
    if (line === '') return;
    // A `//`, `%` or `;` line before the data is a comment, as CloudCompare
    // and MATLAB write their column names.
    const marker = seenData || emptyFirstField(line) ? null : OTHER_COMMENT.exec(line);
    if (marker) {
      const text = line.slice(marker[0].length);
      // `;x;y;z` may be a header whose first name is empty: the first record tells.
      noteComment(/^;+[^;\s]/.test(line) && semicolonSeparated(text) ? line : text, n);
      return;
    }
    if (line.startsWith('#')) {
      if (seenData) {
        checkLaterPartReference(line, n);
        if (laterHeader) noteStep(line);
        const laterCols = COLUMNS_COMMENT.exec(line);
        if (laterCols) {
          const names = joinBracketedUnits(columnsList(laterCols[1]!).split(/[\s,;]+/).filter((t) => t.length > 0).map(unquote));
          checkLaterColumns(names, n, names.join(' '));
          if (openIntensity && (declaredColumns(names, layout)?.intensity ?? -1) >= 0) openIntensity.columnLine = n;
          holdTo(names, names.length);
        } else if (!DIRECTIVE_COMMENT.test(line)) {
          const text = line.replace(/^#+\s*/, '');
          if (commentMapping(text, layout) !== null || listsUnmappedColumns(text)) {
            const { names } = commentNames(text);
            checkLaterColumns(names, n, text);
            holdTo(names, names.length);
          }
        }
        notePart(line, n);
        if (openNotes) readClassNote(line, openNotes);
        return;
      }
      readClassNote(line, firstNotes);
      noteComment(DIRECTIVE_COMMENT.test(line) ? null : line.replace(/^#+\s*/, ''), n);
      if (leadingComments && OLV_HEADER.test(line)) olvHeader = true;
      if (olvHeader) noteStep(line);
      if (olvHeader && INTENSITY_COMMENT.test(line)) intensityComments.push(line);
      // The first of each, as the writer puts them right after its product
      // line; a later provenance line may name the source CRS.
      const crsM = CRS_COMMENT.exec(line);
      if (crsM && olvHeader && !crsSeen) { crsSeen = true; crsEpsg = crsM[1] ? Number(crsM[1]) : null; namedLocalUnit = localUnitNamed(line); }
      if (olvHeader) horizontalUnit ??= readHorizontalUnitComment(line);
      const vM = VERTICAL_CRS_COMMENT.exec(line);
      if (vM && olvHeader && verticalEpsg == null) verticalEpsg = Number(vM[1]);
      if (olvHeader && verticalUnit === undefined) {
        verticalUnit = readVerticalUnitComment(line);
        if (verticalUnit !== undefined) verticalUnitAssumed = verticalUnitCommentAssumed(line);
      }
      const colM = COLUMNS_COMMENT.exec(line);
      if (colM) {
        const names = joinBracketedUnits(columnsList(colM[1]!).split(/[\s,;]+/).filter((t) => t.length > 0).map(unquote));
        // A list of names is a declaration: it is mapped or the load is
        // refused, never read by position. A line of numbers only
        // (`# columns: 4`) names nothing and declares nothing.
        if (names.some((t) => !Number.isFinite(num(t)))) {
          const declared = declaredColumns(names, layout);
          if (!declared) {
            const refusal = headerRefusal(names)
              ?? `The "# columns:" line does not name x, y and z (found: ${names.join(', ')}). N${NAME_AXES.slice(1)} in that line.`;
            throw new LoadError('malformed-file', refusal, undefined, { userFacing: true });
          }
          declareInComment(mappingKey(names, declared), n, names.join(' '));
          columns = declared;
          declaredWidth = names.length;
          declaredNames = names;
          otherLists = 'ignore';
        }
      }
      const derivedM = DERIVED_CLASS_COMMENT.exec(line);
      if (derivedM) commentOrigin = { state: 'derived', ...(derivedM[1] ? { method: derivedM[1] } : {}) };
      else if (CLEARED_CLASS_COMMENT.test(line)) commentOrigin = { state: 'cleared' };
      else if (EDITED_CLASS_COMMENT.test(line)) commentEdited = true;
      else if (FILLED_CLASS_COMMENT.test(line)) commentFilled = true;
      else if (ORIGIN_UNKNOWN_CLASS_COMMENT.test(line)) commentUnknown = true;
      if (olvHeader && isDepthAxisLine(line)) depthAxis = true;
      if (olvHeader && xyzSelection === null) xyzSelection = readXyzSelectionLine(line);
      if (BYTE_COLOUR_COMMENT.test(line)) byteColour = true;
      else if (UNIT_COLOUR_COMMENT.test(line)) unitColour = true;
      return;
    }
    if (!replay) {
      leadingComments = false;
      contentLines++;
      if (head.length < GRID_HEAD_LINES) {
        head.push(line);
        refuseGrid(head);
      }
    }

    // It is no record, and the names above it stay those of the data.
    if (!seenData && !countLine && /^\d+$/.test(line)) {
      countLine = true;
      return;
    }

    if (sep === undefined || sep === null) {
      let own: Separator = line.includes(',') ? ',' : semicolonSeparated(line) || emptyFirstField(line) ? ';' : tabData && line.includes('\t') ? '\t' : null;
      // `1 2 3 wall,left`: the comma stands in a remark when only the spaces give a record.
      if ((own === ',' || own === ';') && own !== headerSep && holdsPoint(splitWhitespace(line)) && !holdsPoint(splitBy(line, own))) own = null;
      // After records between spaces a comma may stand in a remark: it separates only a line that is a record that way alone.
      if (sep === undefined || !seenData || (own !== null && !holdsPoint(splitWhitespace(line)) && holdsPoint(splitBy(line, own)))) sep = own;
    }
    let tok = splitBy(line, sep);
    if ((sep === null || sep === '\t') && raw.includes('\t')) {
      const fields = tabRecordFields(raw, line, n, tok);
      if (fields === null) return;
      tok = fields;
    }
    const map = columns;
    let x = num(tok[map ? map.x : 0]);
    let y = num(tok[map ? map.y : 1]);
    let z = num(tok[map ? map.z : 2]);
    // A comment line before the data is a declaration when it holds only
    // names, one per field of the first record (`# id x y z`,
    // `//X Y Z R G B`). It is mapped or refused like a header row. A list
    // with the separator of the data (`# northing,easting,elevation`) is
    // mapped over a first record with more or fewer fields too, and so is one
    // that leaves out a point number. Prose is left alone, and other names over
    // another number of fields are reported (see reportUnusedNames).
    // A comment of names that maps x, y and z comes first, then one that lists
    // other columns, then the last comment, whatever comments follow it.
    const pendingComment = seenData ? null : namedComment ?? [...unmappedComments].pop() ?? commentHeader;
    const lastComment = commentHeader;
    let examined: string | null = null;
    if (!seenData && !columns && !partialHeader && pendingComment !== null) {
      examined = pendingComment;
      const { all, names, cSep, spaced, fields, count, marked, onePerField, whole, isList, named } = listOver(pendingComment, line, tok);
      const namesNumber = names[0] === '' || POINT_NUMBERS.includes(bareName(names[0] ?? ''));
      // Column names that leave out the point number are one fewer than the fields.
      const behindNumber = leadingId && !namesNumber && names.length + 1 === count && columnWords(names).known === names.length;
      if (isList && (whole || behindNumber || (cSep !== null && cSep === sep))) {
        // Only x, y and z in that order: read by position, which finds a colour in columns 4 to 6 as well.
        const inOrder = named !== null && names.length === 3 && named.x === 0 && named.y === 1 && named.z === 2;
        const mapped = whole || !inOrder ? named : null;
        const fewer = !whole && names.length < filledCount(fields) && !namesNumber;
        const oneOnward = leadingId && (fewer || behindNumber);
        const declared = mapped && oneOnward ? oneOn(mapped) : mapped;
        const at = declared && [declared.x, declared.y, declared.z].map((i) => num(fields[i]));
        // A first record with a nan or empty x, y or z is a record of these columns too. It is skipped
        // below, and the names stay in force for the rows after it.
        const fits = declared !== null && (at!.every((v) => Number.isFinite(v)) || allValues(fields));
        if (declared && fits) {
          columns = declared;
          numbered = oneOnward;
          declaredWidth = names.length;
          declaredNames = numbered ? ['', ...names] : names;
          const written = names.filter((t) => t !== '');
          otherLists = columnWords(written).known < written.length ? 'rule' : 'report';
          if (fewer && !leadingId) idRun = { next: NaN, rows: 0, notByte: 0, notUnit: 0 };
          skippedNames = null;
          [x, y, z] = at as [number, number, number];
          if (spaced) { tabData = true; sep = '\t'; tok = fields; }
          // An empty last field is a missing value or the end of the line, so the record has room for the empty name or not.
          if (marked && sep === ';' && onePerField(all)) {
            headerWarnings.push(`The line that names the columns starts with a semicolon. Its names were matched from column ${names[0] === '' ? 2 : 1} on.`);
          }
        }
      }
      if (isList && !columns && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        reportUnusedNames(names, named, fields, whole, pendingComment === commentHeader && names.length === fields.length, n);
      }
      commentHeader = null;
      // A title or a count before the first record leaves the names in force.
      if (columns || (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) namedComment = null;
    }
    // Every other comment that lists columns and maps no x, y and z is held to the same rule as one that stands
    // alone, unless the columns came from a comment of column names only or from a line above the data that may
    // be a title: then one with a name for each field is reported.
    if (!seenData && unmappedComments.size > 0 && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      for (const text of otherLists === 'ignore' ? [] : unmappedComments) {
        if (text === examined) continue;
        const { names, fields, whole } = listOver(text, line, tok);
        if (otherLists === 'report' && !whole) continue;
        reportUnusedNames(names, null, fields, whole, text === lastComment && names.length === fields.length, n);
      }
      unmappedComments.clear();
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      // A header row mapped by name over records with fewer fields than the
      // names reach would read every coordinate from a missing field.
      if (!seenData && columns && mappedHeader && tok.length <= Math.max(columns.x, columns.y, columns.z) && tok.every((t) => Number.isFinite(num(t)))) {
        const names = mappedHeader.filter((n) => n !== '');
        throw new LoadError(
          'malformed-file',
          `The header has ${names.length} names (${names.join(', ')}) but the first record (line ${n}) has ${tok.length} ${tok.length === 1 ? 'field' : 'fields'}. Give every column a name, or remove the names that have no column.`,
          undefined,
          { userFacing: true },
        );
      }
      if (seenData) {
        // A header row repeated with the same columns is skipped as a record.
        // A comment marker before the names is no part of them, but a `;` before the names of a table may be its empty first name.
        const marker = declaredNames?.[0] === '' && line.startsWith(';') ? null : OTHER_COMMENT.exec(line);
        const text = marker ? line.slice(marker[0].length) : line;
        const rowSep: Separator = text.includes(',') ? ',' : text.includes('\t') ? '\t' : semicolonSeparated(text) || text.startsWith(';') ? ';' : null;
        const names = splitBy(rowSep === '\t' && !marker ? raw : text, rowSep).map(unquote);
        if (names.length > 1 && names.every((t) => !Number.isFinite(num(t)))) {
          const later = rowSep === null ? joinBracketedUnits(names) : names;
          checkLaterColumns(later, n, line);
          holdTo(later, rowSep === '\t' ? raw.split('\t').length : later.length);
        }
        badCount++;
        if (badLines.length < LISTED_LINES) badLines.push(n);
        return;
      }
      // Before any data, a line that is not a point (a header row, a title)
      // does not decide the separator: the next line does again.
      sep = undefined;
      commentHeader = null;
      // Names are split on the line's own separator. A tab-separated line
      // keeps a name with a space in it whole (`Point ID`), and the records
      // under it are then split on tabs too. A whitespace header may write a
      // unit as its own field: `x [m] y [m] z [m]`.
      const nameSep: Separator = line.includes(',') ? ',' : line.includes('\t') ? '\t' : semicolonSeparated(line) ? ';' : null;
      // A tab line is split from the raw line: a leading tab is an unnamed first column.
      const split = splitBy(nameSep === '\t' ? raw : line, nameSep).map(unquote);
      const names = nameSep === null ? joinBracketedUnits(split) : split;
      if (nameSep === '\t' && names.some((n) => /\s/.test(n))) tabData = true;
      const namesOnly = names.length > 1 && split.every((t) => !Number.isFinite(num(t)));
      if (namesOnly && !mappedHeader) headerWidth = nameSep === '\t' ? raw.split('\t').length : names.length;
      // The first content line may be a title when it starts with a word. A
      // separated line is never a title for the refusal below.
      const wordFirst = contentLines === 1 && startsWithWord(tok[0]);
      // A line before any data is a header row when it names x, y and z.
      // Lines of title above it, and names this reader does not know, do not take its place.
      const named = !mappedHeader ? declaredColumns(names, layout) : null;
      if (named) {
        seenHeaderRow = true;
        columns = named;
        otherLists = nameSep === null && columnWords(names).known < names.length ? 'report' : 'ignore';
        mappedHeader = names;
        headerSep = nameSep;
        declaredWidth = fieldCount(names);
        declaredNames = names;
        partialHeader = null;
        skippedNames = null;
        return;
      }
      // A later line of names replaces a refusal held from a first line that
      // may have been a title (`Red Rock Canyon`, then `id x_ft y_ft z_ft`).
      if (namesOnly && partialHeader?.fromTitle && !wordFirst) partialHeader = null;
      // A line of names only that cannot be mapped and must not be read by
      // position (see headerRefusal) is held: it is a header when the first
      // data line has as many fields (at least as many when separated, so a
      // trailing comma does not hide it), and the load is refused then.
      // A title (`x marks the spot`) is not.
      if (!mappedHeader && !partialHeader && namesOnly) {
        const title = wordFirst && nameSep === null;
        const refusal = title && !titleMayBeHeader(names) ? null : headerRefusal(names);
        if (refusal) {
          partialHeader = { names, strict: nameSep !== null, refusal, fromTitle: title, unsure: titleAbove };
          skippedNames = null;
          // As below: a first line starting with a word may be a title, which leaves the header row free.
          if (!wordFirst) seenHeaderRow = true;
          return;
        }
      }
      // The first content line is a title when it starts with a word, with
      // or without a number in it (`Site A 2023`, `Site Alpha`). A title does
      // not take the header row's place, so a header on the next line is
      // still read.
      if (wordFirst) {
        // Under a comment that names the columns it is a record when it holds their values.
        if ((namedComment !== null || columns) && (wordThenValues(tok) || wordThenValues(splitWhitespace(line)))) {
          badCount++;
          badLines.push(n);
          return;
        }
        if (namesOnly) skippedNames = { names, title: nameSep === null };
        return;
      }
      // Otherwise a line before any data with no number in any field is a
      // header row of column names this reader does not know. A line that
      // mixes numbers with an empty or unreadable field is a damaged
      // record, counted like any other.
      const valueWords = allValues(tok) && tok.some((t) => NUMBER_WORD.test(t));
      if (!seenHeaderRow && !valueWords && tok.every((t) => !Number.isFinite(num(t)))) {
        // One word is a line of title, which leaves the header row free.
        seenHeaderRow = namesOnly;
        titleAbove = true;
        if (namesOnly) skippedNames = { names, title: false };
        return;
      }
      badCount++;
      if (badLines.length < LISTED_LINES) badLines.push(n);
      return;
    }

    if (!seenData) {
      const own: RowWidth = { raw: sep === '\t' ? raw.split('\t').length : tok.length, filled: filledCount(tok), of: 'the first record' };
      // The words of a title name no columns.
      const unread = partialHeader?.fromTitle || skippedNames?.title ? null : partialHeader ?? skippedNames;
      const names = declaredNames ?? unread?.names;
      const header: RowWidth | null = names ? { raw: Math.max(names.length, mappedHeader || !declaredNames ? headerWidth : 0), filled: filledCount(names), of: 'the header' } : null;
      width = header ? widerOf(header, own) : own;
      if (header && width !== header) raised = width;
      // A comma-separated line may end with an empty field; it is not a column.
      const fields = sep !== null && tok.length > 0 && tok[tok.length - 1] === '' ? tok.length - 1 : tok.length;
      const countOf = (names: readonly string[]): number => (names.length > 0 && names[names.length - 1] === '' ? names.length - 1 : names.length);
      const shown = (names: readonly string[]): string => names.filter((n) => n !== '').join(', ');
      const splitHint = (named: number): string => (sep === ',' && fields > named && holdsSplitNumber(tok) ? SPLIT_HINT : '');
      const fromTheLeft = (named: number): string => `The names were matched to the columns from the left.${splitHint(named)}`;
      if (partialHeader && (partialHeader.strict ? tok.length >= partialHeader.names.length : tok.length === partialHeader.names.length)) {
        refuseNames(partialHeader.names, partialHeader.refusal, partialHeader.unsure);
        partialHeader = null;
      }
      // The order of the extension holds for a record of its width.
      const scanner = layout && columns && declaredNames && (tok.length === layout.length || fields === layout.length) ? scannerColumns(layout, declaredNames, columns) : null;
      if (scanner) columns = scanner.map;
      if (scanner?.width) {
        layoutWidth = scanner.width;
      } else if (columns && mappedHeader) {
        const have = countOf(mappedHeader);
        if (have !== fields) {
          // `X Y Z` over six or more numeric fields: the unnamed columns 4 to 6
          // are colour, as they are in a file with no header.
          const xyzOnly = have === 3 && columns.x === 0 && columns.y === 1 && columns.z === 2 && columns.intensity < 0 && columns.classification < 0;
          // An extension with intensity in column 4 has its colour there only in a record with no room for both.
          const colour = xyzOnly && (layout?.[3] === 'intensity' ? fields === 6 : tok.length >= 6) && [3, 4, 5].every((i) => isMissing(tok[i]) || Number.isFinite(num(tok[i])));
          if (colour) columns = { ...columns, r: 3, g: 4, b: 5 };
          // Three numbers with decimal commas fill six fields as well.
          const pairs = sep === ',' && [0, 2, 4].every((i) => holdsSplitNumber(tok.slice(i, i + 2)));
          headerWarnings.push(
            `The header has ${have} names (${shown(mappedHeader)}) but the first record has ${fields} fields. ${colour ? `Columns 4 to 6 were read as red, green and blue.${pairs ? SPLIT_HINT : ''}` : fromTheLeft(have)}`,
          );
        }
      } else if (columns && declaredNames && fields !== countOf(declaredNames)) {
        headerWarnings.push(
          `The line that names the columns has ${countOf(declaredNames)} names (${shown(declaredNames)}) but the first record has ${fields} fields. ${fromTheLeft(countOf(declaredNames))}`,
        );
      } else if (!columns) {
        const READ_BY_POSITION = leadingId ? 'The columns were read by position.' : 'Columns 1 to 3 were read as x, y and z.';
        const unfitNames = (n: readonly string[]): string => `The line of names (${shown(n)}) has ${countOf(n)} names but the first record has ${fields} fields, so it was not read as column names. ${READ_BY_POSITION}`;
        if (partialHeader) {
          headerWarnings.push(unfitNames(partialHeader.names));
        } else if (skippedNames && skippedNames.title) {
          // Three words over three columns may be a title or a header this reader does not know.
          const n = skippedNames.names;
          if (n.length === fields) {
            headerWarnings.push(`The first line (${n.join(' ')}) names no x, y or z column and was read as a title. ${READ_BY_POSITION}`);
          } else if (listsColumns(n)) {
            headerWarnings.push(unfitNames(n));
          }
        } else if (skippedNames) {
          const n = skippedNames.names;
          const count = countOf(n) === fields ? '' : ` and has ${countOf(n)} names where the first record has ${fields} fields`;
          headerWarnings.push(`The header (${shown(n)}) names no x, y or z column${count}. ${READ_BY_POSITION}${splitHint(countOf(n))}`);
        }
      }
      const unnamed = columns && declaredNames ? unnamedChannel(layout, declaredNames, columns) : null;
      if (unnamed) headerWarnings.push(unnamed);
    }
    // A headerless .xyzi or .xyzrgb-family file declares its own order.
    // X values that run 0, 1, 2 stay X and are not read as point numbers.
    if (layout && !columns && !seenData) {
      columns = rankedColumns(layout);
      layoutWidth = layout.length;
    }
    if (layoutWidth) {
      // An empty last attribute is a missing value if its delimiter is
      // required for the row width. Ignore only a surplus trailing delimiter.
      const fields = sep !== null && tok.length > layoutWidth && tok[tok.length - 1] === '' ? tok.length - 1 : tok.length;
      if (fields !== layoutWidth) {
        throw new LoadError('malformed-file',
          `Line ${n} has ${fields} fields. This file extension expects ${layoutWidth} (${layout!.join(', ')}). Add a header that names the columns if their order differs.`,
          undefined, { userFacing: true });
      }
    }
    const filled = width && tok.length > width.filled ? filledCount(tok) : 0;
    if (width && filled > width.filled && filled !== above) {
      const beyond = (sep === '\t' ? raw.split('\t').length : tok.length) - width.raw;
      // A value under an unnamed last column of the header may be the end of a split number.
      const extra = width.of === 'the header' ? filled - width.filled : Math.min(filled - width.filled, beyond);
      const { x, y, z, r, g, b, intensity, classification, withheld } = columns!;
      readColumns ??= { coordinates: [x, y, z], others: [r, g, b, intensity, classification, withheld] };
      if (sep === ',' && kinds.mayBeCut(tok, readColumns, width.filled, extra)) {
        noteWide(split, n, width);
        // It stands for one row of a point id, which counts on behind it.
        if (idRun) {
          if (WHOLE_NUMBER.test(tok[0]!) && Number(tok[0]) === idRun.next) idRun.rows++;
          idRun.next++;
        }
        return;
      }
      // Between spaces, text at the end of a line may hold any number of words.
      const isNumber = (f: string): boolean => f !== '' && Number.isFinite(num(f));
      if (extra > 0 && (sep === null ? tok.every((f) => isMissing(f) || isNumber(f)) : tok.slice(width.filled).some(isNumber))) noteWide(wide, n, width);
    } else if (sep === ',') {
      kinds.learn(tok);
    }
    if (!columns) {
      columns = byPosition(tok);
      // This row's x, y and z were read from columns 1 to 3 before the columns were set.
      if (leadingId) [x, y, z] = [num(tok[1]), num(tok[2]), num(tok[3])];
      else if (!seenData) idRun = { next: NaN, rows: 0, notByte: 0, notUnit: 0 };
    }
    const c: ColumnMap = columns;
    if (idRun && !idBroken) {
      const id = WHOLE_NUMBER.test(tok[0]!) ? Number(tok[0]) : NaN;
      // Point numbering starts at 0 or 1; a run from any other value (such as
      // 1 m stations 1000, 1001, 1002) stays a coordinate.
      if (Number.isSafeInteger(id) && (idRun.rows === 0 ? id === 0 || id === 1 : id === idRun.next) && Number.isFinite(num(tok[3]))) {
        idRun.next = id + 1;
        idRun.rows++;
        for (let i = 3; i <= 6; i++) {
          const v = num(tok[i]);
          if (!(Number.isInteger(v) && v >= 0 && v <= 255)) idRun.notByte |= 1 << i;
          if (!(v >= 0 && v <= 1)) idRun.notUnit |= 1 << i;
        }
      } else {
        idBroken = true;
      }
    }
    if (!seenData && sep === ',' && mappedHeader) csvSelection = selectionRows(mappedHeader);
    if (csvSelection) csvSelection.add(tok);
    seenData = true;
    if (openPart) { laterParts.push(openPart.selection); partRows.push(0); openPart = null; pendingForeign = null; }
    if (openNotes) { laterNotes.push(openNotes); openNotes = null; }
    if (openIntensity) checkLaterIntensity();
    if (openAxis) checkLaterAxis();
    if (pendingForeign !== null) {
      foreignCount++;
      if (foreignLines.length < LISTED_LINES) foreignLines.push(pendingForeign);
      pendingForeign = null;
    }
    partRows[partRows.length - 1]!++;

    xs.push(x);
    ys.push(y);
    zs.push(z);
    let flags = 0;

    if (c.r >= 0) {
      const r = num(tok[c.r]);
      const g = num(tok[c.g]);
      const b = num(tok[c.b]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        rgb.push(r, g, b);
        // A colour outside 0 to 255 is none, so it takes no part in choosing the scale of the others.
        const inScale = Math.min(r, g, b) >= 0 && Math.max(r, g, b) <= 255;
        if (inScale) colorMax = Math.max(colorMax, r, g, b);
        if (inScale && !fractionalColour && (!(Number.isInteger(r) && Number.isInteger(g) && Number.isInteger(b))
          || tok[c.r]!.includes('.') || tok[c.g]!.includes('.') || tok[c.b]!.includes('.'))) fractionalColour = true;
      } else {
        rgb.push(0, 0, 0);
        flags |= ATTR_COLOUR_INVALID;
        missingColour++;
      }
    }
    if (c.intensity >= 0) {
      const v = num(tok[c.intensity]);
      if (Number.isFinite(v)) {
        if (!Number.isInteger(v) || v < 0 || v > 65535) intensityBeyondStore = true;
        intensities.push(v);
      } else {
        intensities.push(NaN);
        flags |= ATTR_INTENSITY_INVALID;
        missingIntensity++;
      }
    }
    if (c.classification >= 0) {
      const f = tok[c.classification];
      if (isMissing(f)) {
        classes.push(0);
        missingClass++;
      } else {
        const v = num(f);
        if (Number.isInteger(v) && v >= 0 && v <= 255) classes.push(v);
        else {
          classes.push(0);
          badClass ??= { line: n, value: f! };
        }
      }
    }
    if (c.withheld >= 0) {
      const v = num(tok[c.withheld]);
      if (v !== 0 && v !== 1) badWithheld ??= n;
      withheldMarks.push(v === 1 ? EXT_WITHHELD_BIT : 0);
    }
    if (c.classOrigin >= 0) {
      const f = tok[c.classOrigin];
      if (!isMissing(f) && !columnOrigins.has(f!)) {
        const o = classOriginOf(f!);
        if (o) columnOrigins.set(f!, o);
        else unreadOrigin ??= f!;
      }
    }
    // Only a colour or intensity value can be missing, so a plain x y z
    // file keeps no flags. The columns are fixed once data starts.
    if (c.r >= 0 || c.intensity >= 0) invalid.push(flags);
  };

  readTextLines(
    buffer,
    (raw) => {
      lineNo++;
      onLine(raw, lineNo);
    },
    {
      onProgress: onProgress
        ? (fraction) => onProgress({ stage: 'decoding', fraction })
        : undefined,
    },
  );

  if (heldTabRecords.length > 0) {
    throw new LoadError(
      'malformed-file',
      `Line ${heldTabRecords[0]!.n} has an empty field between two tabs, and nothing in the file shows whether its tabs separate columns or only line them up. Add a header row with one name per column, separated by single tabs.`,
      undefined,
      { userFacing: true },
    );
  }

  // A file read by position whose first column started at 0 or 1 and counted up by 1 on every row,
  // with no unreadable record: read again with x, y and z from columns 2 to 4.
  // The whole file is read once each way, so the two readings never mix.
  // A colour in columns 4 to 6 that columns 5 to 7 do not hold keeps the first reading, x y z r g b.
  const run = idRun as { rows: number; notByte: number; notUnit: number } | null;
  const colourFrom = (at: number): boolean => run !== null && ((run.notByte & (7 << at)) === 0 || (run.notUnit & (7 << at)) === 0);
  const counted = run !== null && !idBroken && badCount === 0 && run.rows >= ID_MIN_ROWS;
  const countedX = counted && colourFrom(3) && !colourFrom(4);
  if (counted && !countedX) {
    xs.length = 0; ys.length = 0; zs.length = 0;
    rgb.length = 0; intensities.length = 0; invalid.length = 0; classes.length = 0; withheldMarks.length = 0;
    return loadXyzSync(buffer, name, onProgress, true);
  }
  if (heldRefusal) throw malformed(heldRefusal);

  const count = xs.length;
  if (count === 0) {
    throw new Error(
      badCount > 0
        ? `XYZ file has no readable points: ${badCount.toLocaleString('en-US')} record${badCount === 1 ? '' : 's'} with an empty or unreadable coordinate (line${badCount === 1 ? '' : 's'} ${lineList(badLines, badCount)})`
        : 'XYZ file has no readable points',
    );
  }

  // Recentre via the float64 coordinate bridge so large survey coordinates
  // keep sub-metre precision.
  const global = new Float64Array(count * 3);
  // Longitude from -180 to 360 (both conventions) and latitude from -90 to 90.
  let degreeRange = true;
  for (let i = 0; i < count; i++) {
    global[i * 3] = xs[i];
    global[i * 3 + 1] = ys[i];
    global[i * 3 + 2] = zs[i];
    if (degreeRange && !(xs[i]! >= -180 && xs[i]! <= 360 && ys[i]! >= -90 && ys[i]! <= 90)) degreeRange = false;
  }
  // The coordinates now live in `global`; release the JS accumulator arrays so
  // they aren't held alongside the Float64 copy and the Float32 positions that
  // `recenter` is about to allocate. On the largest text files this removes a
  // full redundant copy from peak memory.
  xs.length = 0;
  ys.length = 0;
  zs.length = 0;

  const cols = columns as ColumnMap | null;
  let colors: Uint8Array | undefined;
  if (cols && cols.r >= 0) {
    // 0–1 colour when two of these hold: the file says so, every channel is
    // ≤ 1, some value has a fraction or a decimal point. Otherwise 0–255. Whole
    // values of only 0 and 1 are bytes, as every OLV export writes them.
    const normalized = !byteColour && (colorMax <= 1 ? unitColour || fractionalColour : unitColour && fractionalColour);
    colors = new Uint8Array(count * 3);
    for (let i = 0; i < count * 3; i++) {
      const v = Math.round(normalized ? rgb[i] * 255 : rgb[i]);
      if (v >= 0 && v <= 255) colors[i] = v;
      else {
        const p = Math.floor(i / 3);
        if ((invalid[p]! & ATTR_COLOUR_INVALID) === 0) colourBeyondByte++;
        invalid[p]! |= ATTR_COLOUR_INVALID;
      }
    }
  }
  // Colour now lives in the typed `colors` array; release the JS accumulator.
  rgb.length = 0;

  // Intensity: whole numbers from 0 to 65535 are the 16-bit store as read. Any
  // other value (a fraction, a negative, a value above 65535) is stored for
  // display the way PCD and PTX intensity is: a 0 to 1 range scaled x65535,
  // anything else rounded and clamped. The measured values are then kept in
  // `sourceIntensity`, so ASC and LAS 1.4 write them, and LAS 1.2 needs the
  // reduced-copy opt-in. No shift is applied to a signed range: every value
  // from 0 to 65535 keeps its own number in the display store.
  let intensity: Uint16Array | undefined;
  let sourceIntensity: Float64Array | undefined;
  let intensityFacts: SourceIntensityFacts | undefined;
  if (cols && cols.intensity >= 0) {
    if (intensityBeyondStore) {
      const store = pcdIntensityStore(Float64Array.from(intensities), 'ascii', 0);
      intensity = store.intensity;
      sourceIntensity = store.sourceIntensity;
      intensityFacts = store.facts;
    } else {
      intensity = Uint16Array.from(intensities);
    }
  }
  intensities.length = 0;

  // Classification: whole numbers 0 to 255, as a PLY or PCD class field is
  // read. Any other value keeps the whole column out of the classification.
  let classification: Uint8Array | undefined;
  const classWarnings: string[] = [];
  // Assigned inside the line callback, which the compiler does not follow.
  const firstBadClass = badClass as { line: number; value: string } | null;
  const statedOrigin = commentOrigin as ClassOrigin | null;
  if (cols && cols.classification >= 0) {
    if (firstBadClass) {
      classWarnings.push(`The classification column was not read: line ${firstBadClass.line} holds ${firstBadClass.value}, which is not a whole number from 0 to 255.`);
    } else {
      classification = Uint8Array.from(classes);
      if (missingClass > 0) {
        classWarnings.push(`${missingClass.toLocaleString('en-US')} point${missingClass === 1 ? ' has' : 's have'} an empty or nan classification, read as class 0 (never classified).`);
      }
    }
  }
  classes.length = 0;
  // A value other than 0 or 1 leaves the column unread.
  const withheldLine = badWithheld as number | null;
  const classificationFlags = cols && cols.withheld >= 0 && withheldLine === null ? Uint8Array.from(withheldMarks) : undefined;
  withheldMarks.length = 0;
  if (withheldLine !== null) classWarnings.push(`The withheld column was not read: line ${withheldLine} holds a value that is not 0 or 1. No point is marked Withheld.`);
  // The origin the file states: derived wins over cleared over source, so mixed rows never read as source.
  // An XYZ of appended parts states an origin per part (`combinePartOrigins`).
  const appended = laterNotes.length > 0 && columnOrigins.size === 0
    ? combinePartOrigins([firstNotes, ...laterNotes].map(partOrigin))
    : null;
  const origins = appended
    ? [appended.origin]
    : [...columnOrigins.values(), ...(statedOrigin ? [statedOrigin] : []), ...((commentUnknown as boolean) ? [{ state: 'source', originUnknown: true } as const] : [])];
  const origin: ClassOrigin | null = origins.find((o) => o.state === 'derived') ?? origins.find((o) => o.state === 'cleared') ?? origins[0] ?? null;
  // Edited by hand when any value or the XYZ note says so.
  const edited = (!appended && (commentEdited as boolean)) || origins.some((o) => o.edited === true);
  // Source codes with any row of unknown origin are of unknown origin as a whole.
  const originUnknown = origin?.state === 'source' && origins.some((o) => o.originUnknown === true);
  // Fill unclassified: the XYZ note, or `+filled` on the derived rows. Only
  // when every row is a producer class kept (`source`) or a filled gap: rows
  // of a whole-scan derive, cleared rows or rows of unknown origin mean the
  // producer classes were not kept throughout. A CSV may state the origin of
  // each row: `source` for the producer classes kept and
  // `derived:<method>+filled` for the gaps, one method throughout.
  const keptOrFilled = (o: ClassOrigin): boolean => (o.state === 'source' && !o.originUnknown) || (o.state === 'derived' && o.filled === true);
  const filled = origin?.state === 'derived' && (appended ? appended.origin.filled === true : (commentFilled as boolean) || (origins.some((o) => o.filled === true) && origins.every(keptOrFilled)));
  const perRowFill = filled && columnOrigins.size > 1 && new Set([...columnOrigins.values()].filter((o) => o.state === 'derived').map((o) => o.method ?? '')).size === 1
    && [...columnOrigins.values()].every((o) => (o.state === 'source' && !o.edited && !o.originUnknown) || (o.state === 'derived' && o.filled === true));
  if (classification && columnOrigins.size > 1 && !perRowFill) {
    const marked = originUnknown ? 'of unknown origin' : `${(origin?.state ?? 'source')}${filled ? ' (filled)' : ''}`;
    classWarnings.push(`The classification_origin column holds more than one value (${[...columnOrigins.keys()].join(', ')}); the classes are marked ${marked}${edited ? ' and edited' : ''}.`);
  }
  if (classification && appended?.mixed) {
    const marked = originUnknown ? 'of unknown origin' : (origin?.state ?? 'source');
    classWarnings.push(`The appended parts of this file state different class origins (${appended.mixed.join(', ')}); the classes are marked ${marked}${edited ? ' and edited' : ''}.`);
  }
  // Rows after a comment no OLV export writes there may have been appended
  // from another file: the origin the file states is not known to hold for them.
  if (classification && foreignCount > 0 && columnOrigins.size === 0 && [firstNotes, ...laterNotes].some((p) => p.noted)) {
    const marked = originUnknown ? 'of unknown origin' : `${(origin?.state ?? 'source')}${filled ? ' (filled)' : ''}`;
    classWarnings.push(
      `${foreignCount === 1 ? 'A comment line' : 'Comment lines'} after rows of data (line${foreignCount === 1 ? '' : 's'} ${lineList(foreignLines, foreignCount)}) ${foreignCount === 1 ? 'does' : 'do'} not start an OpenLiDARViewer export, so the rows after ${foreignCount === 1 ? 'it' : 'them'} may have been appended from another file. ` +
      `The classes are marked ${marked}${edited ? ' and edited' : ''}, as the file states, but that is not known to hold for those rows.`,
    );
  }
  const unread = unreadOrigin as string | null;
  if (classification && unread !== null) {
    classWarnings.push(`The classification_origin value "${unread}" was not read; it is not source, edited, cleared, derived or unknown.`);
  }
  if (classification && originUnknown) classWarnings.push(CLASS_ORIGIN_UNKNOWN_NOTE);
  // An intensity named as normalised is a display mapping, not a measurement.
  const normalisedIntensity = cols !== null && cols.intensity >= 0 && intensityMapped(declaredNames ?? [], intensityComments);

  // The mask only when a point has a missing value in a channel that is kept.
  const kept = (colors ? ATTR_COLOUR_INVALID : 0) | (intensity ? ATTR_INTENSITY_INVALID : 0);
  let attributeInvalid: Uint8Array | undefined;
  if ((colors && missingColour + colourBeyondByte > 0) || (intensity && missingIntensity > 0)) {
    attributeInvalid = new Uint8Array(count);
    for (let i = 0; i < count; i++) attributeInvalid[i] = invalid[i] & kept;
  }
  invalid.length = 0;

  const note = declaredNames ? pairNote(declaredNames) : null;
  const warnings: string[] = [...(leadingId ? [ID_COLUMN_WARNING] : countedX ? [COUNTED_X_WARNING] : []), ...(note ? [note] : []), ...headerWarnings, ...(laterUnread ? [laterUnread] : []), ...classWarnings];
  if (badCount > 0) {
    warnings.push(
      `${badCount.toLocaleString('en-US')} record${badCount === 1 ? ' was' : 's were'} skipped for an empty or unreadable x, y or z (line${badCount === 1 ? '' : 's'} ${lineList(badLines, badCount)}).`,
    );
  }
  const moreFields = ({ lines, count, than }: WideRows): string =>
    `more fields than ${[...than].join(' or ')} (line${count === 1 ? '' : 's'} ${lineList(lines, count)})`;
  if (split.count > 0) {
    warnings.push(`${split.count.toLocaleString('en-US')} record${split.count === 1 ? ' was' : 's were'} skipped for ${moreFields(split)}. A comma inside a number (100,75 or 1,250.5) or a name puts values in the wrong columns. Write them without one.`);
  }
  if (wide.count > 0) {
    warnings.push(`${wide.count.toLocaleString('en-US')} record${wide.count === 1 ? ' has' : 's have'} ${moreFields(wide)}. The columns were read from the left.`);
  }
  if (colors && missingColour > 0) {
    warnings.push(`${missingColour.toLocaleString('en-US')} point${missingColour === 1 ? ' has' : 's have'} an empty or nan colour, marked unavailable.`);
  }
  if (colourBeyondByte > 0) {
    warnings.push(`${colourBeyondByte.toLocaleString('en-US')} point${colourBeyondByte === 1 ? ' has' : 's have'} a colour outside 0 to 255, marked unavailable.`);
  }
  if (intensity && missingIntensity > 0) {
    warnings.push(`${missingIntensity.toLocaleString('en-US')} point${missingIntensity === 1 ? ' has' : 's have'} an empty or nan intensity, marked unavailable.`);
  }
  if (intensityFacts) {
    const parts = [
      intensityFacts.scale !== 1 ? 'a 0 to 1 range is shown scaled x65535' : '',
      intensityFacts.clamped > 0 ? `${intensityFacts.clamped.toLocaleString('en-US')} clamped to 0 to 65535` : '',
      intensityFacts.rounded > 0 ? `${intensityFacts.rounded.toLocaleString('en-US')} rounded` : '',
    ].filter(Boolean);
    warnings.push(`Some intensity values are not whole numbers from 0 to 65535 (${parts.join('; ')}). The display uses the 16-bit values; ASC and LAS 1.4 exports write the ${normalisedIntensity ? 'values as read' : 'measured values'}.`);
  }

  // The line reader already refuses a non-numeric x/y/z, so this is the shared
  // policy standing behind it rather than a second filter: it computes the
  // floored-min origin the survivors deserve and recentres in float64.
  const clean = sanitizeAndRecenter(global, { colors, intensity, sourceIntensity, classification, classificationFlags, attributeInvalid });

  let metadata: CloudMetadata | undefined = textHeaderCrs({
    epsg: crsEpsg, verticalEpsg, verticalUnit, assumed: verticalUnitAssumed, depthAxis, localUnit: statedLocalUnit(crsEpsg, namedLocalUnit, horizontalUnit),
  });
  if (Number.isNaN(horizontalUnit)) warnings.push('The horizontal-unit line was not read: it does not name metres, international feet or US survey feet.');
  // The unit on its own line wins, as in a LAS file. The writers never state two that differ.
  const vCodeUnit = knownVerticalCrs(verticalEpsg ?? undefined)?.metresPerUnit;
  if (metadata && vCodeUnit !== undefined && verticalUnit !== undefined && Math.abs(vCodeUnit - verticalUnit) > 1e-9) {
    warnings.push(`The vertical-crs line declares EPSG:${verticalEpsg} in ${unitWords(vCodeUnit)}, but the vertical-unit line declares ${unitWords(verticalUnit)}. The heights are read in ${unitWords(verticalUnit)}.`);
  }
  // x, y and z that all name one unit: the unit, from the column names.
  const namedUnit = declaredNames ? columnUnit(declaredNames) : null;
  if (namedUnit) metadata = withColumnUnit(metadata, namedUnit, { epsg: crsEpsg, verticalEpsg, verticalUnit, fromUnitLine: horizontalUnit !== undefined });
  // x and y named as longitude and latitude, with values that can be degrees:
  // a unit fact for the writers. The CRS and the datum stay as read.
  const pair = declaredNames ? horizontalPair(declaredNames) : null;
  if (pair?.kind === 'angular' && degreeRange) {
    const names = declaredNames!.map((n) => n.trim());
    metadata = { ...metadata, horizontalUnit: { unit: 'degree', basis: 'column-names', columns: [names[pair.x]!, names[pair.y]!] } };
  } else if (pair?.kind === 'angular') {
    const names = declaredNames!.map((n) => n.trim());
    warnings.push(`The ${names[pair.x]} and ${names[pair.y]} columns hold values outside -180 to 360 and -90 to 90, so they are not read as degrees. They are read as given, with no unit.`);
  }
  if (normalisedIntensity && clean.attributes.intensity) {
    // The per-scan mapping is not in the file; the values stay a display mapping.
    metadata = { ...metadata, intensityNormalisation: { rescaled: true, scans: [] } };
  }
  if (intensityFacts && clean.attributes.sourceIntensity) {
    metadata = { ...metadata, spectral: { ...metadata?.spectral, intensity: intensityFacts } };
  }
  for (const w of [...warnings, clean.warning]) metadata = withLoadWarning(metadata, w);
  // Kept apart from this file's own counts: the reopened file is the current basis.
  const rowSelection = (csvSelection as SelectionRows | null)?.result() ?? null;
  const xyzHistory = rowSelection ? null : appendedXyzSelection(xyzSelection as InheritedSelection | null, laterParts, partRows);
  if ((rowSelection && rowSelection.distinct > 1) || xyzHistory?.mixedParts) {
    metadata = withLoadWarning(metadata, 'The rows state different earlier selections, as when exports are appended to one file. Their counts are not added: the source count of these points is unknown.');
  }
  const shared = rowSelection?.selection ?? xyzHistory?.selection ?? null;
  // One selection over more rows than it wrote: the parts may repeat.
  const repeat = shared ? repeatedRows(shared, partRows.reduce((s, r) => s + r, 0), rowSelection?.repeats ?? null) : null;
  if (repeat) metadata = withLoadWarning(metadata, repeat.warning);
  const inherited = repeat?.selection ?? shared;
  if (inherited) metadata = { ...metadata, inheritedSelection: inherited };
  const stated = statedSteps(stepLines);
  if (stated.length > 0) metadata = { ...metadata, sourceFloat32: statedFloat32Step(stated, metadata?.crs, largestCoordinates(global)) };

  const cloud = new PointCloud({
    positions: clean.positions,
    colors: clean.attributes.colors,
    intensity: clean.attributes.intensity,
    sourceIntensity: clean.attributes.sourceIntensity,
    classification: clean.attributes.classification,
    classificationFlags: clean.attributes.classificationFlags,
    attributeInvalid: clean.attributes.attributeInvalid,
    origin: clean.origin,
    sourceFormat: 'xyz',
    name,
    decodedPointCount: count,
    metadata,
  });
  // Classes read from the point list are the file's own. The file may say
  // they were cleared or derived in OLV, or edited by hand there, and that is kept.
  if (cloud.classification && origin && origin.state !== 'source') cloud.setClassificationState(origin.state, origin.method, undefined, filled ? { filled: true } : undefined);
  // Codes derived before a change of coordinate system stay out of terrain.
  if (cloud.classificationIsDerived && (origins.some((o) => o.frameReplaced) || (!appended && firstNotes.replaced))) cloud.markClassFrameReplaced();
  if (cloud.classification && edited) cloud.markClassesEdited();
  if (cloud.classification && originUnknown) cloud.markClassOriginUnknown();
  return cloud;
}

/** A unit in words, by its metres per unit. */
function unitWords(toMetres: number): string {
  if (!(Number.isFinite(toMetres) && toMetres > 0)) return 'a unit that cannot be read';
  if (toMetres === 1) return 'metres';
  if (toMetres === UNIT_FACTORS.M_PER_FT) return 'international feet';
  if (toMetres === UNIT_FACTORS.M_PER_US_FT) return 'US survey feet';
  return `${toMetres} m per unit`;
}

/**
 * The metadata with the unit x, y and z name together. A crs line keeps its
 * CRS when its unit agrees; one in another unit, or in degrees, a
 * horizontal-unit or vertical-unit line in another unit, and, with no
 * vertical-unit line, a vertical-crs line whose code is in another unit refuse
 * the load, as the file then states two units for the same values. With no crs line the unit is recorded as a
 * local frame whose source is the column names. No value is converted.
 */
function withColumnUnit(
  metadata: CloudMetadata | undefined,
  named: ColumnUnit,
  h: { readonly epsg: number | null; readonly verticalEpsg: number | null; readonly verticalUnit: number | undefined; readonly fromUnitLine: boolean },
): CloudMetadata | undefined {
  const toMetres = metresPerLinearUnit(named.unit);
  const given = `The column names ${unitColumnsWords(named.columns)} give ${unitWords(toMetres)}`;
  const refuse = (line: string, declared: string): never => {
    throw new LoadError('malformed-file', `${given}, but the ${line} line declares ${declared}. Correct the column names or the ${line} line.`, undefined, { userFacing: true });
  };
  const crs = metadata?.crs;
  if (crs?.localFrame) {
    if (crs.linearUnitToMetres !== toMetres) refuse(h.fromUnitLine ? 'horizontal-unit' : 'crs', unitWords(crs.linearUnitToMetres));
  } else if (crs) {
    const code = h.epsg != null ? `EPSG:${h.epsg}` : crs.name;
    if (crs.isGeographic) refuse('crs', `${code} in degrees`);
    if (isLinearUnitKnown(crs) && crs.linearUnitToMetres !== toMetres) refuse('crs', `${code} in ${unitWords(crs.linearUnitToMetres)}`);
  }
  if (h.verticalUnit !== undefined && h.verticalUnit !== toMetres) refuse('vertical-unit', unitWords(h.verticalUnit));
  const codeUnit = knownVerticalCrs(h.verticalEpsg ?? undefined)?.metresPerUnit;
  if (h.verticalUnit === undefined && codeUnit !== undefined && codeUnit !== toMetres) refuse('vertical-crs', `EPSG:${h.verticalEpsg} in ${unitWords(codeUnit)}`);
  if (crs && !crs.localFrame && !crs.horizontalUnresolved) return metadata;
  return { ...metadata, crs: columnNamesCrs(named.unit, named.columns) };
}

/**
 * The unit an OLV header states for x and y, checked against its crs line.
 * Undefined when it states none or one that cannot be read. Two units for the
 * same values refuse the load.
 */
function statedLocalUnit(epsg: number | null, named: number | undefined, line: number | undefined): LocalLinearUnit | undefined {
  if (line !== undefined && !Number.isNaN(line)) {
    const crs = epsg != null && epsg > 0 ? crsFromEpsg(epsg, { isGeographic: isGeographicEpsg(epsg) }) : null;
    const differs = crs ? crs.isGeographic || (isLinearUnitKnown(crs) && crs.linearUnitToMetres !== line) : named !== undefined && named !== line;
    if (differs) {
      const declared = `${crs ? `EPSG:${epsg}` : 'local coordinates'} in ${crs?.isGeographic ? 'degrees' : unitWords(crs?.linearUnitToMetres ?? named!)}`;
      throw new LoadError('malformed-file', `The crs line declares ${declared}, but the horizontal-unit line declares ${unitWords(line)}. Correct one of the two lines.`, undefined, { userFacing: true });
    }
  }
  const toMetres = Number.isNaN(line) ? named : line ?? named;
  return LOCAL_UNITS.find((u) => metresPerLinearUnit(u) === toMetres);
}

/**
 * The CRS an OLV point-list export states in its header comments, labelled as
 * read from that header. With no EPSG code it is the unit of local coordinates,
 * with no georeference; with only a height unit the horizontal system stays
 * unknown, and it is undefined when the header states none. A stated
 * vertical unit is a declared unit, with or without a vertical CRS; it is
 * resolved against the vertical code the way a LAS VerticalUnitsGeoKey is.
 */
function textHeaderCrs(h: {
  readonly epsg: number | null;
  readonly verticalEpsg: number | null;
  readonly localUnit: LocalLinearUnit | undefined;
  readonly verticalUnit: number | undefined;
  readonly assumed: boolean;
  readonly depthAxis: boolean;
}): CloudMetadata | undefined {
  const { epsg, verticalEpsg, localUnit, verticalUnit, assumed, depthAxis } = h;
  const known = epsg != null && epsg > 0;
  if (!known && !localUnit && verticalUnit === undefined && !depthAxis) return undefined;
  const base: CrsInfo = known
    ? crsFromEpsg(epsg, { isGeographic: isGeographicEpsg(epsg), ...(verticalEpsg != null ? { verticalEpsg } : {}) })
    : localUnit ? localTextCrs(localUnit, verticalEpsg) : { source: 'text-header', name: 'Unknown CRS', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: false, horizontalUnresolved: true };
  const crs: CrsInfo = {
    ...base,
    ...(verticalUnit !== undefined ? verticalUnitFields(resolveVerticalUnit({ toMetres: verticalUnit }, base.verticalEpsg)) : {}),
    // Kept as a note: the unit was assumed from the horizontal unit of the
    // file this one was converted from, not declared there.
    ...(verticalUnit !== undefined && assumed ? { verticalUnitNote: 'Height unit assumed from the horizontal unit of the file this was converted from; that file declared none.' } : {}),
    ...(depthAxis ? { verticalAxisDown: true } : {}),
    textHeader: true,
  };
  return { crs };
}

/** Local coordinates in a unit the header states, with the vertical code it states beside it. */
function localTextCrs(unit: LocalLinearUnit, verticalEpsg: number | null): CrsInfo {
  const verticalDatum = verticalEpsg != null ? verticalDatumLabel(verticalEpsg) : undefined;
  return {
    source: 'text-header',
    name: LOCAL_UNIT_NAMES[unit],
    linearUnit: unit,
    linearUnitToMetres: metresPerLinearUnit(unit),
    isGeographic: false,
    localFrame: true,
    ...(verticalDatum ? { verticalEpsg: verticalEpsg!, verticalDatum, ...verticalUnitFields(resolveVerticalUnit(undefined, verticalEpsg!)) } : {}),
  };
}
