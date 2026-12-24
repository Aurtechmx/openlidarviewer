/**
 * esriPrj.ts: the coordinate system in a .prj file as Esri software and GDAL
 * write it, and whether it is one that is stated elsewhere by its EPSG code.
 *
 * The file holds a projected system, then a comma and a vertical one:
 * `PROJCS[...],VERTCS[...]`. It gives no EPSG codes, and it names projections,
 * datums and units in its own way. `compareProjectedDefinitions` therefore sets
 * the values of two definitions against each other: the projection and its
 * parameters, the ellipsoid, the prime meridian, the angular unit and the
 * datum. Names of systems take no part.
 *
 * Pure: no DOM.
 */
import { crsFromWkt, type CrsInfo } from './crs';
import type { FrameComparison } from '../model/layerCompatibility';
import { collectWktNodes, parseWkt, wktChildNodes, wktFirstNumber, wktNodeName, type WktNode } from './wktParser';

const isVertical = (n: WktNode): boolean => /^(VERTCS|VERT_CS|VERTCRS|VERTICALCRS)$/.test(n.keyword);
const nameOf = (n: WktNode): string => (wktNodeName(n) ?? '').toLowerCase();
const parameterOf = (n: WktNode, name: string): number | undefined => {
  const p = wktChildNodes(n).find((c) => c.keyword === 'PARAMETER' && nameOf(c) === name);
  return p && wktFirstNumber(p);
};

/** Most definitions read after the coordinate system. Each one reads the rest of the text again. */
const MAX_TRAILING = 8;

/** The coordinate system of a .prj file, its vertical system included, or why the text cannot be used. */
export function crsFromPrj(text: string): CrsInfo | { readonly refusal: string } {
  const root = parseWkt(text);
  if (root?.end == null) return crsFromWkt(text);
  let vertical: { readonly node: WktNode; readonly wkt: string } | null = null;
  let rest = text.slice(root.end).replaceAll('\0', '').trim();
  let count = 0;
  while (rest !== '') {
    count++;
    const next = rest.replace(/^,\s*/, '');
    const node = count > MAX_TRAILING ? null : parseWkt(next);
    // METADATA gives the area of use, which defines nothing.
    if (next === rest || node?.start !== 0 || node.end === null || !(isVertical(node) || node.keyword === 'METADATA')) {
      return { refusal: 'It holds text after the coordinate system that cannot be read.' };
    }
    if (isVertical(node)) {
      if (vertical || collectWktNodes(root).some(isVertical)) return { refusal: 'It states two vertical coordinate systems.' };
      vertical = { node, wkt: next.slice(0, node.end) };
    }
    rest = next.slice(node.end).trim();
  }
  if (!vertical) return crsFromWkt(text.slice(0, root.end));
  const shift = parameterOf(vertical.node, 'vertical_shift') ?? 0;
  if (shift !== 0) return { refusal: `Its vertical coordinate system shifts its heights by ${shift} (Vertical_Shift), which is not applied here.` };
  return crsFromWkt(`COMPD_CS["${wktNodeName(root) ?? ''} + ${wktNodeName(vertical.node) ?? ''}",${text.slice(root.start, root.end)},${vertical.wkt}]`);
}

/** Datums by the name in an OGC definition and the name Esri software gives them, both without case and punctuation. */
const DATUMS: ReadonlyArray<readonly [ogc: string, esri: string]> = [
  ['wgs1984', 'wgs1984'],
  ['worldgeodeticsystem1972', 'wgs1972'],
  ['northamericandatum1927', 'northamerican1927'],
  ['northamericandatum1983', 'northamerican1983'],
  ['nad83highaccuracyreferencenetwork', 'northamerican1983harn'],
  ['nad83nationalspatialreferencesystem2007', 'nad1983nsrs2007'],
  ['nad83nationalspatialreferencesystem2011', 'nad19832011'],
  ['nad83nationalspatialreferencesystempa11', 'nad1983pa11'],
  ['nad83continuouslyoperatingreferencestation1996', 'nad1983cors96'],
  ['nad83canadianspatialreferencesystem', 'northamerican1983csrs'],
  ['europeanterrestrialreferencesystem1989', 'etrs1989'],
  ['europeandatum1950', 'european1950'],
  ['ordnancesurveyofgreatbritain1936', 'osgb1936'],
  ['reseaugeodesiquefrancais1993v1', 'rgf1993'],
  ['geocentricdatumofaustralia1994', 'gda1994'],
  ['geocentricdatumofaustralia2020', 'gda2020'],
  ['newzealandgeodeticdatum1949', 'newzealand1949'],
  ['newzealandgeodeticdatum2000', 'nzgd2000'],
  ['japanesegeodeticdatum2000', 'jgd2000'],
  ['japanesegeodeticdatum2011', 'jgd2011'],
  ['sistemadereferenciageocentricoparalasamericas2000', 'sirgas2000'],
  ['southamericandatum1969', 'southamerican1969'],
  ['hartebeesthoek94', 'hartebeesthoek1994'],
];
const plain = (name: string): string => name.replace(/^D_/i, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const datumKey = (name: string): string | undefined => DATUMS.find((names) => names.includes(name))?.[0];

function compareDatums(a: string, b: string): FrameComparison {
  if (a !== '' && a === b) return 'same';
  const [x, y] = [datumKey(a), datumKey(b)];
  if (x === undefined || y === undefined) return 'unproven';
  return x === y ? 'same' : 'different';
}

interface Definition {
  readonly method: string;
  readonly values: ReadonlyMap<string, number>;
  readonly datum: string;
  readonly ellipsoid: readonly [semiMajor: number, inverseFlattening: number];
  /** Prime meridian and angular unit. */
  readonly angles: readonly [meridian: number, unit: number];
}

const METHODS: Readonly<Record<string, 'tm' | 'lcc' | 'albers' | 'stereo'>> = {
  transverse_mercator: 'tm', gauss_kruger: 'tm',
  lambert_conformal_conic: 'lcc', lambert_conformal_conic_1sp: 'lcc', lambert_conformal_conic_2sp: 'lcc',
  albers: 'albers', albers_conic_equal_area: 'albers',
  oblique_stereographic: 'stereo', double_stereographic: 'stereo',
};
const RENAMED: Readonly<Record<string, string>> = { latitude_of_center: 'latitude_of_origin', longitude_of_center: 'central_meridian' };

/** The defining values of a WKT1 projected system, in one form for both ways of writing it, or null when it is not one read here. */
function definitionOf(wkt: string): Definition | null {
  const root = parseWkt(wkt);
  const crs = root?.keyword === 'COMPD_CS' ? wktChildNodes(root)[0] : root;
  if (crs?.keyword !== 'PROJCS') return null;
  const parts = wktChildNodes(crs);
  // An EXTENSION replaces the definition beside it.
  if (parts.some((n) => n.keyword === 'EXTENSION')) return null;
  const child = (of: WktNode | undefined, keyword: string): WktNode | undefined => of && wktChildNodes(of).find((n) => n.keyword === keyword);
  const base = child(crs, 'GEOGCS');
  const datum = child(base, 'DATUM');
  const ellipsoid = child(datum, 'SPHEROID')?.children.flatMap((c) => (c.type === 'number' ? [c.value] : []));
  const [meridian, unit] = (['PRIMEM', 'UNIT'] as const).map((k) => child(base, k)).map((n) => n && wktFirstNumber(n));
  const projection = child(crs, 'PROJECTION');
  const method = projection && METHODS[nameOf(projection)];
  if (!method || !datum || ellipsoid?.length !== 2 || meridian === undefined || unit === undefined) return null;
  const values = new Map<string, number>();
  for (const p of parts) {
    if (p.keyword !== 'PARAMETER') continue;
    const name = RENAMED[nameOf(p)] ?? nameOf(p);
    const value = wktFirstNumber(p);
    if (value === undefined || values.has(name)) return null;
    values.set(name, value);
  }
  if (method === 'lcc' || method === 'albers') {
    const [first, second] = [values.get('standard_parallel_1'), values.get('standard_parallel_2')];
    if (first !== undefined && second !== undefined) {
      // The two parallels are given in either order, and beside them a scale of one says nothing.
      values.set('standard_parallel_1', Math.min(first, second)).set('standard_parallel_2', Math.max(first, second));
      if (values.get('scale_factor') === 1) values.delete('scale_factor');
    } else if (first !== undefined) {
      // One parallel is the latitude of origin, given twice.
      if (first !== values.get('latitude_of_origin')) return null;
      values.delete('standard_parallel_1');
      if (!values.has('scale_factor')) values.set('scale_factor', 1);
    }
  }
  return { method, values, datum: plain(wktNodeName(datum) ?? ''), ellipsoid: [ellipsoid[0]!, ellipsoid[1]!], angles: [meridian, unit] };
}

/** Equal to one part in 10^10: the digits the two ways of writing a definition share. */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-10 * Math.max(1, Math.abs(a), Math.abs(b));
/** EPSG gives a false easting or northing to three decimals, where ArcGIS writes all its digits. */
const nearValue = (name: string, a: number, b: number): boolean => near(a, b) || (name.startsWith('false_') && Math.abs(a - b) <= 0.0005);

/**
 * Whether two WKT1 texts define one projected system. `different` is returned
 * only for a value that differs in two definitions laid out alike, or for two
 * datums known by name; anything not known here is `unproven`. The linear unit
 * is not compared: the reader of the coordinates holds its factor.
 */
export function compareProjectedDefinitions(a: string, b: string): FrameComparison {
  const [x, y] = [definitionOf(a), definitionOf(b)];
  if (!x || !y || x.method !== y.method || x.values.size !== y.values.size || ![...x.values.keys()].every((k) => y.values.has(k))) return 'unproven';
  if (!x.angles.every((v, i) => near(v, y.angles[i]!))) return 'unproven';
  if (![...x.values].every(([k, v]) => nearValue(k, v, y.values.get(k)!)) || !x.ellipsoid.every((v, i) => near(v, y.ellipsoid[i]!))) return 'different';
  return compareDatums(x.datum, y.datum);
}
