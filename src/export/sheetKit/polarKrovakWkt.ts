/**
 * polarKrovakWkt.ts: the PROJ definition of a polar stereographic or Krovak
 * East North CRS, read from its WKT.
 *
 * proj4's WKT parser reads these methods with a wrong angle or point, so the
 * parameters are read here and written as a definition string, which proj4
 * projects in agreement with PROJ 9.8.1. Every parameter the method needs has
 * to be in the WKT, once and under a name listed here; a parameter this file
 * does not know, a pole that does not match its latitude or axes in another
 * orientation give no definition.
 *
 * Krovak is read in its East North form only. In the south and west orientated
 * form the WKT does not say which of southing and westing a scan's X holds.
 */
import { collectWktNodes, parseWkt, wktChildNodes, wktFirstNumber, wktNodeName, type WktNode } from '../../io/wktParser';

/** A projection definition in metres, and the metres in one unit of the CRS. */
export interface WktDefinition {
  readonly def: string;
  readonly toMetre: number;
}

type ParamKey = 'lat' | 'parallel' | 'lon' | 'scale' | 'fe' | 'fn' | 'azimuth' | 'xScale' | 'yScale' | 'rotation';
type Params = Partial<Record<ParamKey, number>>;

const plain = (s: string | undefined): string => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Parameter names, WKT1 (GDAL and ESRI) then WKT2, lower case with punctuation removed. */
const PARAMS = new Map<string, ParamKey>([
  ['latitudeoforigin', 'lat'], ['latitudeofcenter', 'lat'],
  ['standardparallel1', 'parallel'], ['pseudostandardparallel1', 'parallel'],
  ['centralmeridian', 'lon'], ['longitudeofcenter', 'lon'],
  ['scalefactor', 'scale'], ['falseeasting', 'fe'], ['falsenorthing', 'fn'],
  ['azimuth', 'azimuth'], ['xscale', 'xScale'], ['yscale', 'yScale'], ['xyplanerotation', 'rotation'],
  ['latitudeofnaturalorigin', 'lat'], ['latitudeofprojectioncentre', 'lat'],
  ['latitudeofstandardparallel', 'parallel'], ['latitudeofpseudostandardparallel', 'parallel'],
  ['longitudeofnaturalorigin', 'lon'], ['longitudeoforigin', 'lon'],
  ['scalefactoratnaturalorigin', 'scale'], ['scalefactoronpseudostandardparallel', 'scale'],
  ['colatitudeofconeaxis', 'azimuth'],
]);

const POLAR_METHODS: readonly string[] = [
  'polarstereographic', 'polarstereographicvarianta', 'polarstereographicvariantb',
  'stereographic', 'stereographicnorthpole', 'stereographicsouthpole',
];
const KROVAK_METHODS: readonly string[] = ['krovak', 'krovaknorthorientated'];

const DEG = Math.PI / 180;
/** Slack in degrees on an angle a WKT writes rounded. */
const ANGLE_EPS = 1e-6;
const near = (a: number | undefined, b: number, eps = ANGLE_EPS): boolean => a !== undefined && Math.abs(a - b) <= eps;
/** Whether two directions in degrees are the same modulo a full turn. */
const sameTurn = (a: number, b: number): boolean => Math.abs(((((a - b) % 360) + 540) % 360) - 180) <= ANGLE_EPS;

/**
 * The definition of the polar stereographic or Krovak CRS in `wkt`; null when
 * it is one of those and cannot be read without a guess; undefined when it is
 * neither.
 */
export function polarOrKrovakDefinition(wkt: string): WktDefinition | null | undefined {
  const root = parseWkt(wkt);
  if (!root) return undefined;
  const projected = collectWktNodes(root).filter((n) => /^(PROJCS|PROJCRS|PROJECTEDCRS)$/.test(n.keyword));
  const crs = projected[0];
  if (!crs) return undefined;
  const wkt1 = crs.keyword === 'PROJCS';
  const conversion = wkt1 ? crs : child(crs, 'CONVERSION');
  const methodNode = conversion && child(conversion, 'PROJECTION', 'METHOD');
  const method = plain(methodNode && wktNodeName(methodNode));
  const polar = POLAR_METHODS.includes(method);
  if (!polar && !KROVAK_METHODS.includes(method)) return undefined;
  // An unterminated node is cut-off text. An EXTENSION can hold a definition of its own.
  if (!conversion || crs.end === null || projected.length > 1 || child(crs, 'EXTENSION')) return null;

  const base = child(crs, 'GEOGCS', 'BASEGEOGCRS', 'BASEGEODCRS');
  const ellipsoid = base && readEllipsoid(base);
  const toMetre = linearUnit(crs);
  if (!ellipsoid || toMetre === null) return null;
  // An angle with no unit of its own is in the base CRS's, which has to be the degree.
  const baseAngle = base && child(base, 'UNIT', 'ANGLEUNIT');
  if (baseAngle && !near(wktFirstNumber(baseAngle), DEG, 1e-9)) return null;
  const p = readParams(conversion, toMetre);
  if (!p) return null;

  const def = polar ? polarDefinition(method, wkt1, crs, p) : krovakDefinition(method, wkt1, crs, p, ellipsoid);
  if (def === null) return null;
  return { def: `${def} +a=${ellipsoid.a} +${ellipsoid.rf === 0 ? `b=${ellipsoid.a}` : `rf=${ellipsoid.rf}`} +units=m +no_defs`, toMetre };
}

/** Keys set in `p` are `required` and nothing outside `required` and `optional`. */
function hasOnly(p: Params, required: readonly ParamKey[], optional: readonly ParamKey[] = []): boolean {
  return required.every((k) => p[k] !== undefined)
    && (Object.keys(p) as ParamKey[]).every((k) => required.includes(k) || optional.includes(k));
}

function polarDefinition(method: string, wkt1: boolean, crs: WktNode, p: Params): string | null {
  let pole: number, size: string;
  if (method === 'polarstereographicvariantb' || method === 'stereographicnorthpole' || method === 'stereographicsouthpole') {
    // PROJ does not read the variant B name in WKT1, nor the ESRI pole names in WKT2.
    if (wkt1 === (method === 'polarstereographicvariantb') || !hasOnly(p, ['parallel', 'lon', 'fe', 'fn'], ['scale'])) return null;
    // The standard parallel sets the scale, so a scale factor beside it has to be 1.
    if (p.scale !== undefined && p.scale !== 1) return null;
    pole = Math.sign(p.parallel!);
    if (method === 'stereographicnorthpole' && pole !== 1) return null;
    if (method === 'stereographicsouthpole' && pole !== -1) return null;
    size = `+lat_ts=${p.parallel}`;
  } else if (method === 'polarstereographic') {
    // WKT1 writes both variants under one name: at the pole the latitude is the origin, elsewhere the standard parallel.
    if (!wkt1 || !hasOnly(p, ['lat', 'lon', 'fe', 'fn'], ['scale'])) return null;
    pole = Math.sign(p.lat!);
    const atPole = near(Math.abs(p.lat!), 90);
    if (!atPole && p.scale !== undefined && p.scale !== 1) return null;
    size = atPole ? `+k_0=${p.scale ?? 1}` : `+lat_ts=${p.lat}`;
  } else {
    if (!hasOnly(p, ['lat', 'lon', 'scale', 'fe', 'fn']) || !near(Math.abs(p.lat!), 90)) return null;
    pole = Math.sign(p.lat!);
    size = `+k_0=${p.scale}`;
  }
  if (pole === 0 || Math.abs(p.parallel ?? p.lat!) > 90 + ANGLE_EPS || !(p.scale === undefined || p.scale > 0)) return null;
  if (!polarAxes(axesOf(crs), pole, p.lon!, wkt1)) return null;
  return `+proj=stere +lat_0=${90 * pole} ${size} +lon_0=${p.lon} +x_0=${p.fe} +y_0=${p.fn}`;
}

/**
 * Whether the axes are the easting and northing of the polar grid, in either
 * order. Both point away from the pole, so their names tell them apart, and
 * the meridian WKT2 gives each has to be the one its name runs along. A WKT2
 * written by PROJ from a PROJ string or WKT1 gives the meridians of a grid
 * with central meridian 0 at any central meridian, so those pass too. Both
 * axes have to follow the same one of the two.
 */
function polarAxes(axes: readonly WktNode[], pole: number, lon0: number, wkt1: boolean): boolean {
  if (axes.length === 0) return wkt1;
  const outward = pole > 0 ? 'SOUTH' : 'NORTH';
  const seen = new Set<'E' | 'N'>();
  let centrals = [lon0, 0];
  for (const a of axes) {
    const name = plain(wktNodeName(a));
    const kind = /^(e|x|ex|easting|eastingx|eastinge)$/.test(name) ? 'E' : /^(n|y|ny|northing|northingy|northingn)$/.test(name) ? 'N' : null;
    if (!kind) return false;
    const dir = directionOf(a);
    const meridian = child(a, 'MERIDIAN');
    if (meridian) {
      const unit = child(meridian, 'UNIT', 'ANGLEUNIT');
      const at = wktFirstNumber(meridian);
      if (dir !== outward || at === undefined || (unit && !near(wktFirstNumber(unit), DEG, 1e-9))) return false;
      const fromCentral = kind === 'E' ? 90 : pole > 0 ? 180 : 0;
      centrals = centrals.filter((c) => sameTurn(at, c + fromCentral));
      if (centrals.length === 0) return false;
    } else if (![outward, 'UNKNOWN', 'UNSPECIFIED', 'OTHER', kind === 'E' ? 'EAST' : 'NORTH'].includes(dir)) {
      return false;
    }
    seen.add(kind);
  }
  return axes.length === 2 && seen.size === 2;
}

function krovakDefinition(method: string, wkt1: boolean, crs: WktNode, p: Params, ellipsoid: Ellipsoid): string | null {
  if (wkt1 !== (method === 'krovak')) return null;
  if (!hasOnly(p, ['lat', 'parallel', 'lon', 'scale', 'fe', 'fn', 'azimuth'], ['xScale', 'yScale', 'rotation'])) return null;
  // proj4 and PROJ both hold the Bessel ellipsoid, the cone axis and the pseudo standard parallel fixed.
  if (!near(ellipsoid.a, 6377397.155, 1e-3) || !near(ellipsoid.rf, 299.1528128)) return null;
  if (!near(p.lat, 49.5) || !near(p.azimuth, 30.2881397527778) || !near(p.parallel, 78.5) || !(p.scale! > 0) || p.lon === 0) return null;
  const axes = axesOf(crs).map(directionOf);
  const eastNorth = axes.length === 2 && axes.includes('EAST') && axes.includes('NORTH');
  // ESRI states the orientation in three parameters and writes no axes.
  const esri = p.xScale !== undefined || p.yScale !== undefined || p.rotation !== undefined;
  const esriEastNorth = p.xScale === -1 && p.yScale === 1 && p.rotation === 90;
  if (esri ? !esriEastNorth || (axes.length > 0 && !eastNorth) : !eastNorth) return null;
  return `+proj=krovak +lat_0=${p.lat} +lon_0=${p.lon} +k_0=${p.scale} +x_0=${p.fe} +y_0=${p.fn}`;
}

interface Ellipsoid { readonly a: number; readonly rf: number }

/** The semi-major axis in metres and the inverse flattening (0 on a sphere). */
function readEllipsoid(base: WktNode): Ellipsoid | null {
  const nodes = collectWktNodes(base).filter((n) => n.keyword === 'SPHEROID' || n.keyword === 'ELLIPSOID');
  if (nodes.length !== 1) return null;
  const [a, rf] = nodes[0]!.children.flatMap((c) => (c.type === 'number' ? [c.value] : []));
  const unit = child(nodes[0]!, 'LENGTHUNIT', 'UNIT');
  const k = unit ? wktFirstNumber(unit) : 1;
  if (a === undefined || rf === undefined || k === undefined || !(a * k > 0) || !(rf === 0 || rf > 1)) return null;
  return { a: a * k, rf };
}

/** Metres in one unit of the grid: the CRS's own unit, or the one all its axes give. */
function linearUnit(crs: WktNode): number | null {
  const units = [crs, ...axesOf(crs)].flatMap((n) => wktChildNodes(n).filter((c) => c.keyword === 'UNIT' || c.keyword === 'LENGTHUNIT'));
  const factors = new Set(units.map((u) => wktFirstNumber(u)));
  const [k] = factors;
  return factors.size === 1 && k !== undefined && Number.isFinite(k) && k > 0 ? k : null;
}

/** The parameters in degrees, metres and plain numbers; null on one that is unknown, repeated or not a number. */
function readParams(conversion: WktNode, toMetre: number): Params | null {
  const out: Params = {};
  for (const n of wktChildNodes(conversion)) {
    if (n.keyword !== 'PARAMETER') continue;
    const key = PARAMS.get(plain(wktNodeName(n)));
    const value = wktFirstNumber(n);
    if (!key || out[key] !== undefined || value === undefined || !Number.isFinite(value)) return null;
    const unit = child(n, 'UNIT', 'ANGLEUNIT', 'LENGTHUNIT', 'SCALEUNIT');
    const k = unit ? wktFirstNumber(unit) : undefined;
    if (unit && !(k !== undefined && k > 0)) return null;
    if (key === 'fe' || key === 'fn') out[key] = value * (k ?? toMetre);
    else if (key === 'lat' || key === 'parallel' || key === 'lon' || key === 'azimuth') out[key] = k === undefined || near(k, DEG, 1e-9) ? value : (value * k) / DEG;
    else out[key] = value * (k ?? 1);
  }
  return out;
}

function child(node: WktNode, ...keywords: readonly string[]): WktNode | undefined {
  return wktChildNodes(node).find((n) => keywords.includes(n.keyword));
}

const axesOf = (crs: WktNode): WktNode[] => wktChildNodes(crs).filter((n) => n.keyword === 'AXIS');

/** An axis's direction word, upper case. */
function directionOf(axis: WktNode): string {
  for (const c of axis.children) if (c.type === 'keyword') return c.value.toUpperCase();
  return '';
}
