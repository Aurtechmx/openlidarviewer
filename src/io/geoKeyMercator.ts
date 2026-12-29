/**
 * geoKeyMercator.ts
 *
 * The normal Mercator a user-defined GeoTIFF projected CRS states by its
 * coordinate transformation keys. A conversion given only as a code in
 * ProjectionGeoKey (3074) is not looked up.
 */
import { eccentricitySquared, equatorScale, usableMercator, type MercatorDefinition } from '../geo/mercatorScale';

/** One GeoKey directory entry. */
export interface GeoKeyEntry {
  readonly tag: number;
  readonly count: number;
  readonly value: number;
}

const PROJ_COORD_TRANS = 3075;
const CT_MERCATOR = 7;
const TAG_DOUBLE_PARAMS = 34736;

const GEODETIC_CRS = 2048, GEODETIC_DATUM = 2050, LINEAR_UNITS = 2052, ANGULAR_UNITS = 2054, ELLIPSOID = 2056;
const SEMI_MAJOR = 2057, SEMI_MINOR = 2058, INVERSE_FLATTENING = 2059;
const STD_PARALLEL_1 = 3078, FALSE_NORTHING = 3083, SCALE_AT_ORIGIN = 3092;
/** Keys that move the origin off the equator or restate the false northing: read only when absent or zero. */
const OTHER_ORIGINS = [3081, 3085, 3087, 3089, 3091];
/** Spheres, by their code as a geographic CRS, a datum or an ellipsoid. */
const SPHERES: ReadonlySet<number> = new Set([4035, 4047, 4048, 4052, 4053, 4055, 6035, 6047, 6048, 6052, 6053, 6055, 7035, 7048, 7052, 7057, 7059]);
/** WGS 84, standing in for any named ellipsoid of the Earth: they differ by less than 0.02% in size. */
const WGS84 = { a: 6378137, rf: 298.257223563 };

const real = (e: GeoKeyEntry | undefined): number | undefined =>
  e && e.tag === 0 && e.value > 0 && e.value !== 32767 ? e.value : undefined;

/** The number key `id` holds in the double parameters: undefined when the key is absent, NaN when it cannot be read. */
export function geoKeyDouble(keys: ReadonlyMap<number, GeoKeyEntry>, doubles: Uint8Array | null, id: number): number | undefined {
  const e = keys.get(id);
  if (!e) return undefined;
  if (e.tag !== TAG_DOUBLE_PARAMS || e.count < 1 || !doubles || (e.value + 1) * 8 > doubles.byteLength) return NaN;
  return new DataView(doubles.buffer, doubles.byteOffset, doubles.byteLength).getFloat64(e.value * 8, true);
}

/** The Mercator the keys state, null when it is one whose scale cannot be read, undefined when it is not one. `unitToMetres` is the unit of the grid. */
export function mercatorOfGeoKeys(
  keys: ReadonlyMap<number, GeoKeyEntry>,
  doubles: Uint8Array | null,
  unitToMetres: number,
): MercatorDefinition | null | undefined {
  if (real(keys.get(PROJ_COORD_TRANS)) !== CT_MERCATOR) return undefined;
  const num = (id: number): number | undefined => geoKeyDouble(keys, doubles, id);
  if (OTHER_ORIGINS.some((id) => (num(id) ?? 0) !== 0)) return null;
  const [linear, angular] = [real(keys.get(LINEAR_UNITS)), real(keys.get(ANGULAR_UNITS))];
  if ((linear !== undefined && linear !== 9001) || (angular !== undefined && angular !== 9102)) return null;

  const named = [GEODETIC_CRS, GEODETIC_DATUM, ELLIPSOID].map((id) => real(keys.get(id)));
  const [a, b, inverse] = [num(SEMI_MAJOR), num(SEMI_MINOR), num(INVERSE_FLATTENING)];
  let axis = a, e2: number;
  if (a !== undefined) {
    if (inverse !== undefined) e2 = inverse === 0 || inverse > 1 ? eccentricitySquared(inverse) : NaN;
    else e2 = b === undefined ? NaN : 1 - (b * b) / (a * a);
  } else {
    if (named.some((c) => c !== undefined && SPHERES.has(c)) || !named.some((c) => c !== undefined)) return null;
    axis = WGS84.a;
    e2 = eccentricitySquared(WGS84.rf);
  }
  const falseNorthing = (num(FALSE_NORTHING) ?? 0) * unitToMetres;
  return usableMercator({ a: axis ?? NaN, e2, k0: equatorScale(e2, num(STD_PARALLEL_1) ?? 0, num(SCALE_AT_ORIGIN) ?? 1), falseNorthing });
}
