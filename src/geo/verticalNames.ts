/**
 * src/geo/verticalNames.ts
 *
 * What the name of a vertical CRS states beside the datum: a geoid model, a
 * year or epoch, or a word such as "local" that makes it another reference.
 * Two names of one EPSG code are one reference when neither states more than
 * the EPSG names of that code do.
 *
 * Pure and import-free, so scripts/gen-epsg-crs-tables.mjs reads the EPSG names
 * with the same function the app reads a file's label with.
 */

/**
 * Geoid models by name: "Geoid12B", "GEOID 2012B", "via Geoid09",
 * "AUSGeoid2020", "PL-geoid2021", and the national series that do not carry
 * the word (OSGM15, CGG2013a, RAF20). A model needs a series name and a year,
 * so "NGF-IGN69" and "height above geoid" name none.
 */
const SERIES =
  'osgm|cgg|ht2|gcg|egg|nlgeo|hbg|href|swen|chgeo|gsigeo|jpgeo|italgeo|mapgeo|usgg|ggf|ggm|xgm|nkg|geoide-ar|ra(?:f|c|r|nc|ls|mg|ld|mart|gtbt|spm)';
const GEOID_MODEL = new RegExp(
  `(?:\\bvia\\s+)?\\(?\\b(?:((?:ksa|pl)-|[a-z]{1,8})?geoid[\\s-]*(?:model[\\s-]*)?|(${SERIES})[\\s-]?)((?:19|20)?\\d{2})([a-z]?)(?![a-z0-9])\\)?`,
  'gi',
);
/** The global gravity models, which are datums of their own (EGM96 height, 5773). */
const EGM = /\b(?:egm[\s-]?|earth gravit(?:y|ational) model (?:of )?)((?:19|20)?\d{2})(?!\d)/gi;

/** A prefix that names no series of its own: GEOID12B is also written USGEOID12B. */
const PLAIN_PREFIX = /^(?:us|usa|ngs|noaa)$/;

/** Underscores as spaces, and a space before "geoid" where a name runs into it ("NAVD88Geoid12B"). */
const spaced = (text: string): string => text.replace(/_/g, ' ').replace(/(\d)(?=geoid)/gi, '$1 ');

/** A model as printed, and as compared: "AUSGeoid2009" and "AUSGeoid09" are one model. */
interface GeoidModel {
  readonly label: string;
  readonly key: string;
}

function geoidModels(text: string): GeoidModel[] {
  return [...spaced(text).matchAll(GEOID_MODEL)].map(([, before = '', series, year, suffix]) => {
    const yy = year.slice(-2);
    if (series) return { label: `${series.toUpperCase()}${/\d$/.test(series) ? '_' : ''}${year}${suffix}`, key: `${series}${yy}${suffix}`.toLowerCase() };
    const prefix = PLAIN_PREFIX.test(before.toLowerCase()) ? '' : before;
    return {
      label: `${prefix.toUpperCase()}Geoid${prefix ? year : yy}${suffix.toUpperCase()}`,
      key: `${prefix}geoid${yy}${suffix}`.toLowerCase(),
    };
  });
}

/** The geoid model a datum name or citation states ("Geoid12B", "AUSGeoid2020"), or undefined. */
export function geoidModelIn(text: string | null | undefined): string | undefined {
  return text ? geoidModels(text)[0]?.label : undefined;
}

/** The global gravity model a name states ("EGM96"), or undefined. */
export function gravityModelIn(name: string): string | undefined {
  const [m] = spaced(name).matchAll(EGM);
  return m && `EGM${m[1]}`;
}

/** A name with its geoid clause set aside: "NAVD88 height - Geoid12B (m)" gives "NAVD88 height -  (m)". */
export function withoutGeoidModel(name: string): string {
  return spaced(name).replace(GEOID_MODEL, ' ');
}

/** Words that make a reference another one than the datum it names, by what they call it. */
const QUALIFYING_WORDS: readonly (readonly [string, RegExp])[] = [
  ['local', /\blocal\b/],
  ['adjusted', /\b(?:re)?adj(?:\.|\b|ust)/],
  ['derived', /\bderiv/],
  ['offset', /\boffset\b/],
  ['shifted', /\bshift/],
  ['scaled', /\bscaled\b/],
  ['corrected', /\bcorrect/],
  ['modified', /\bmodif/],
  ['custom', /\bcustom\b/],
  ['arbitrary', /\barbitrary\b/],
  ['assumed', /\bassumed\b/],
  ['approximate', /\bapprox/],
  ['uncertain', /\buncertain\b/],
  ['project', /\bproject\b/],
  ['site', /\bsite\b/],
  ['ellipsoidal', /\bellipsoid/],
  ['tidal', /\b(?:mean|zero|non)[\s-]?tid|\btide[\s-]?free\b/],
];

/** Parts of a name that say nothing of the vertical reference: codes, horizontal datums, the British foot. */
const NOT_VERTICAL = /epsg:\s*\d+|\bnad\s?(?:19)?(?:27|83)\b(?:\s?\([^()]*\)|\s(?:2011|harn|cors96|nsrs2007|pa11|ma11)\b)?(?:,?\s*epoch:?\s*\d{4}(?:\.\d+)?)?|\bwgs\s?(?:19)?84\b|\betrs\s?(?:19)?89\b|\bgda\s?(?:(?:19)?94|2020)\b|\butm\b(?:\s+zone)?(?:\s+\d{1,2}[ns]?\b)?|\(br\s?36\)/gi;

/**
 * What a name states beside its datum. Models are keys to compare; a year is two
 * digits, with the decimals of an epoch ("NAVD88 (2004.65)" states 04.65), and
 * any other number is as written ("NAVD88 + 100 m" states 100).
 */
export interface NameQualifiers {
  readonly models: readonly string[];
  readonly numbers: readonly string[];
  readonly words: readonly string[];
}

/** Words that do not tell one datum from another: the height axis, linear units, "of". */
const COMMON_WORDS = new Set([
  'height', 'heights', 'elevation', 'of', 'm', 'metre', 'metres', 'meter', 'meters',
  'ft', 'foot', 'feet', 'ftus', 'usft', 'ift', 'ftintl', 'us', 'survey', 'intl', 'international',
]);

/**
 * A vertical name in the form two spellings of it share: "NAVD_1988",
 * "NAVD 1988 height (m)" and "NAD83 / UTM zone 14N + NAVD_1988" are "navd1988".
 * "depth" is kept. Empty for a name of an axis or a unit alone.
 */
export function verticalNameKey(name: string): string {
  return spaced(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(NOT_VERTICAL, ' ')
    .split(/[\s\-/(),.:;&'"+[\]]+/).filter((word) => !COMMON_WORDS.has(word)).join('');
}

/** Distinct values in code unit order, the same in every locale. */
const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort((a, b) => Number(a > b) - Number(a < b));

/** A number of a name, a year by its last two digits: "88" and "1988" are 88, "2004.65" is 04.65, "100" is 100. */
function numberKey(number: string): string {
  const m = /^(?:(?:18|19|20)?(\d{2})|(?:18|19|20)(\d{2}(?:\.\d+)))$/.exec(number);
  return m ? m[1] ?? m[2].replace(/\.0+$/, '') : number;
}

/** The geoid models, numbers and qualifying words in a vertical CRS name. */
export function nameQualifiers(name: string): NameQualifiers {
  const text = spaced(name).replace(NOT_VERTICAL, ' ');
  const rest = withoutGeoidModel(text).replace(EGM, ' ').toLowerCase();
  const numbers = rest.match(/\d+(?:\.\d+)*/g) ?? [];
  return {
    models: sorted([
      ...geoidModels(text).map((m) => m.key),
      ...[...text.matchAll(EGM)].map((m) => `egm${m[1].slice(-2)}`),
    ]),
    numbers: sorted(numbers.map(numberKey)),
    words: QUALIFYING_WORDS.filter(([, pattern]) => pattern.test(rest)).map(([word]) => word),
  };
}
