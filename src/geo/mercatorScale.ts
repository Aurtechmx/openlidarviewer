/**
 * mercatorScale.ts
 *
 * The scale of a normal Mercator grid at a scan's northings, against the limit
 * terrain on Web Mercator uses (`groundScaleLimit.ts`). A site grid may be
 * drawn on a Mercator of its own, with a true-scale latitude near the site; at
 * another latitude its metre is not a ground metre.
 *
 * On an ellipsoid of semi-major axis a and eccentricity e, with scale k0 on
 * the equator:
 *
 *   northing:  N = FN + a k0 ln( tan(pi/4 + phi/2) ((1 - e sin phi)/(1 + e sin phi))^(e/2) )
 *   scale:     k = k0 sqrt(1 - e^2 sin^2 phi) / cos phi, the same in every direction
 *   k0 of a grid true to scale at phi1:  cos phi1 / sqrt(1 - e^2 sin^2 phi1)
 *
 * Tests compare the scale with PROJ 9.8.1.
 */
import { collectWktNodes, parseWkt, wktChildNodes, wktFirstNumber, wktNodeName, type WktNode } from '../io/wktParser';
import { groundScaleError, groundScaleWithin } from './groundScaleLimit';

/** What the grid scale of a normal Mercator depends on. */
export interface MercatorDefinition {
  /** Semi-major axis, metres. */
  readonly a: number;
  /** First eccentricity squared; 0 on a sphere. */
  readonly e2: number;
  /** Grid scale on the equator. */
  readonly k0: number;
  /** False northing, metres. */
  readonly falseNorthing: number;
}

/**
 * Whether the grid scale at a scan is within the limit. 'unchecked': the file
 * states a Mercator and its parameters or the scan's position do not settle it.
 */
export type MercatorScaleVerdict = 'unchecked' | 'within-limit' | 'off-scale';

/** The CRS facts the check reads; `CrsInfo` and `ResolvedCrs` both hold them. */
export interface MercatorScaleFacts {
  readonly epsg?: number;
  readonly name: string;
  readonly wkt?: string;
  readonly linearUnitToMetres: number;
  readonly mercatorScale?: MercatorScaleVerdict;
  readonly geoKeyMercator?: MercatorDefinition;
}

const DEG = Math.PI / 180;
const plain = (s: string | undefined): string => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** The equator's scale for a grid true to scale at `latDeg`, times a stated scale factor. */
export function equatorScale(e2: number, latDeg: number, factor = 1): number {
  const s = Math.sin(latDeg * DEG);
  return (factor * Math.cos(latDeg * DEG)) / Math.sqrt(1 - e2 * s * s);
}

/** First eccentricity squared from an inverse flattening, which is 0 on a sphere. */
export const eccentricitySquared = (rf: number): number => (rf === 0 ? 0 : (2 - 1 / rf) / rf);

/** The definition when every number in it can be used, else null. Web Mercator's sphere is refused: its latitudes are not the sphere's. */
export function usableMercator(d: MercatorDefinition): MercatorDefinition | null {
  const ok = d.a > 0 && d.e2 >= 0 && d.e2 < 1 && d.k0 > 0 && [d.a, d.k0, d.falseNorthing].every(Number.isFinite);
  return ok && !(d.a === 6378137 && d.e2 === 0) ? d : null;
}

/** Pulkovo 1942 / Caspian Sea Mercator (EPSG:3388): Krassowsky 1940, true to scale at 42 degrees north. */
const CASPIAN_E2 = eccentricitySquared(298.3);
const CASPIAN: MercatorDefinition = { a: 6378245, e2: CASPIAN_E2, k0: equatorScale(CASPIAN_E2, 42), falseNorthing: 0 };

/** Whether `crs` is the Caspian Sea Mercator, by its code or its name. */
export const isCaspianMercator = (crs: Pick<MercatorScaleFacts, 'epsg' | 'name'>): boolean =>
  crs.epsg === 3388 || /caspian[ _]sea[ _]mercator/i.test(crs.name);

const child = (node: WktNode, ...keywords: readonly string[]): WktNode | undefined =>
  wktChildNodes(node).find((n) => keywords.includes(n.keyword));

/** Parameter names of WKT1, Esri WKT and WKT2 that set a normal Mercator, lower case and without punctuation. */
const PARAMS: Readonly<Record<string, 'lat' | 'parallel' | 'lon' | 'scale' | 'fe' | 'fn'>> = {
  latitudeoforigin: 'lat', latitudeofnaturalorigin: 'lat',
  standardparallel1: 'parallel', latitudeof1ststandardparallel: 'parallel',
  centralmeridian: 'lon', longitudeofnaturalorigin: 'lon', longitudeoforigin: 'lon',
  scalefactor: 'scale', scalefactoratnaturalorigin: 'scale',
  falseeasting: 'fe', falsenorthing: 'fn',
};

/**
 * The normal Mercator a WKT states: its definition, null when it is one whose
 * scale cannot be read without a guess, undefined when it is not one. The
 * transverse and oblique methods are not normal Mercators.
 */
export function mercatorOfWkt(wkt: string, unitToMetres: number): MercatorDefinition | null | undefined {
  const root = parseWkt(wkt);
  const crs = root && collectWktNodes(root).find((n) => /^(PROJCS|PROJCRS|PROJECTEDCRS)$/.test(n.keyword));
  if (!crs) return undefined;
  const conversion = crs.keyword === 'PROJCS' ? crs : child(crs, 'CONVERSION');
  const methodNode = conversion && child(conversion, 'PROJECTION', 'METHOD');
  const method = plain(methodNode && wktNodeName(methodNode));
  if (!conversion || !method.startsWith('mercator')) return undefined;
  // Variant C has another origin, and a Mercator method not listed here has rules of its own.
  if (!/^mercator([12]sp|variant[ab]|spherical)?$/.test(method) || crs.end === null || child(crs, 'EXTENSION')) return null;
  const nodes = collectWktNodes(crs);
  // A northing counted southwards, and an angle that is not in degrees, are left alone.
  if (nodes.some((n) => n.keyword === 'AXIS' && n.children.some((c) => c.type === 'keyword' && c.value.toUpperCase() === 'SOUTH'))) return null;
  const base = child(crs, 'GEOGCS', 'BASEGEOGCRS', 'BASEGEODCRS');
  const angle = base && child(base, 'UNIT', 'ANGLEUNIT');
  if (angle && !(Math.abs((wktFirstNumber(angle) ?? 0) - DEG) < 1e-9)) return null;

  const ellipsoid = nodes.find((n) => n.keyword === 'SPHEROID' || n.keyword === 'ELLIPSOID');
  const [axis, rf] = ellipsoid?.children.flatMap((c) => (c.type === 'number' ? [c.value] : [])) ?? [];
  if (!ellipsoid || axis === undefined || rf === undefined || !(rf === 0 || rf > 1)) return null;
  const axisUnit = child(ellipsoid, 'LENGTHUNIT', 'UNIT');
  // The spherical method on an ellipsoid takes a radius the text does not give.
  if (method === 'mercatorspherical' && rf !== 0) return null;

  const p: Partial<Record<(typeof PARAMS)[string], number>> = {};
  for (const n of wktChildNodes(conversion)) {
    if (n.keyword !== 'PARAMETER') continue;
    const key = PARAMS[plain(wktNodeName(n))];
    const value = wktFirstNumber(n);
    if (!key || p[key] !== undefined || value === undefined || !Number.isFinite(value)) return null;
    const unit = child(n, 'LENGTHUNIT', 'ANGLEUNIT', 'SCALEUNIT', 'UNIT');
    const k = unit && wktFirstNumber(unit);
    if (key === 'fe' || key === 'fn') p[key] = value * (k ?? unitToMetres);
    else if (k !== undefined && Math.abs(k - (key === 'scale' ? 1 : DEG)) > 1e-9) return null;
    else p[key] = value;
  }
  if ((p.lat ?? 0) !== 0) return null;
  const e2 = eccentricitySquared(rf);
  return usableMercator({
    a: axis * ((axisUnit && wktFirstNumber(axisUnit)) ?? 1),
    e2,
    k0: equatorScale(e2, p.parallel ?? 0, p.scale),
    falseNorthing: p.fn ?? 0,
  });
}

/** Grid scale at a northing in metres. */
export function mercatorScaleAt(d: MercatorDefinition, northing: number): number {
  const e = Math.sqrt(d.e2);
  const t = Math.exp((northing - d.falseNorthing) / (d.a * d.k0));
  let phi = 2 * Math.atan(t) - Math.PI / 2;
  for (let i = 0; i < 12; i++) {
    const es = e * Math.sin(phi);
    phi = 2 * Math.atan(t * ((1 + es) / (1 - es)) ** (e / 2)) - Math.PI / 2;
  }
  const s = Math.sin(phi);
  return (d.k0 * Math.sqrt(1 - d.e2 * s * s)) / Math.cos(phi);
}

/** The verdict over a northing range in metres. The scale is least on the equator and grows from it, so the ends and the equator hold the largest errors. */
export function mercatorScaleVerdict(d: MercatorDefinition, yMin: number, yMax: number): MercatorScaleVerdict {
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return 'unchecked';
  const [lo, hi] = [Math.min(yMin, yMax), Math.max(yMin, yMax)];
  const at = lo < d.falseNorthing && hi > d.falseNorthing ? [lo, d.falseNorthing, hi] : [lo, hi];
  const within = at.every((y) => {
    const ground = 1 / mercatorScaleAt(d, y);
    const w = groundScaleWithin(groundScaleError(1, ground, ground));
    return w.length && w.area;
  });
  return within ? 'within-limit' : 'off-scale';
}

/** The Mercator `crs` states by its GeoKeys, WKT or code; see {@link mercatorOfWkt} for null and undefined. */
export function mercatorDefinitionOf(crs: MercatorScaleFacts): MercatorDefinition | null | undefined {
  if (crs.geoKeyMercator) return crs.geoKeyMercator;
  // Most WKT names another method, and is not parsed for this.
  const read = crs.wkt && /(?:PROJECTION|METHOD)\s*\[\s*"Mercator/i.test(crs.wkt) ? mercatorOfWkt(crs.wkt, crs.linearUnitToMetres) : undefined;
  if (read !== undefined) return read;
  if (isCaspianMercator(crs)) return CASPIAN;
  return crs.mercatorScale !== undefined ? null : undefined;
}

/**
 * `crs` with the verdict for a scan whose northings run from `yMin` to `yMax`
 * in the CRS's own unit. A CRS that is not a normal Mercator, or whose scale
 * cannot be read, comes back as it is.
 */
export function withMercatorScale<C extends MercatorScaleFacts>(crs: C, yMin: number, yMax: number): C {
  const d = mercatorDefinitionOf(crs);
  if (!d) return crs;
  const mercatorScale = mercatorScaleVerdict(d, yMin * crs.linearUnitToMetres, yMax * crs.linearUnitToMetres);
  return mercatorScale === crs.mercatorScale ? crs : { ...crs, mercatorScale };
}
