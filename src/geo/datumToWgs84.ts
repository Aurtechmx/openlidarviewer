/**
 * datumToWgs84.ts: the EPSG transformation from a scan's geographic datum to
 * WGS 84 (EPSG:4326) that the KML and RFC 7946 GeoJSON exports apply, and
 * that an image layer reprojected between such a datum and WGS 84 takes
 * (`src/app/imageReproject.ts`).
 *
 * The operations are those PROJ 9.8.1 can use for the pair with network
 * access off and no grids installed (`projinfo -s EPSG:<source> -t EPSG:4326
 * --spatial-test intersects --summary`). For each point PROJ applies, among
 * the operations whose area of use (a latitude/longitude box) holds it, the
 * one with the best published accuracy, and on a tie the one with the smaller
 * area; {@link selectWgs84Transformation} does the same. A point outside every
 * box gets no transformation, as PROJ falls back to a ballpark offset of
 * unknown accuracy there. An operation PROJ lists that can never win (GDA94 to
 * WGS 84 (2), and the inverse of WGS 84 to GDA2020 (3), share the area and
 * accuracy of an earlier one) is left out.
 *
 * Most are null transformations in EPSG: PROJ gives them as `+proj=noop`, so
 * longitude and latitude are unchanged, and the published accuracy is the
 * difference from WGS 84 the EPSG registry allows for. NAD83 to WGS 84 (2) and
 * (3) are geocentric translations from GRS80 to the WGS 84 ellipsoid. None is
 * time-dependent, so no epoch enters. The committed PROJ answers are in
 * validation/external-oracles/datum-wgs84/references/datum-to-wgs84.json.
 */

/** A latitude/longitude box in degrees. `west > east` means it crosses 180 degrees. */
export interface AreaOfUse {
  readonly south: number;
  readonly west: number;
  readonly north: number;
  readonly east: number;
}

/** One EPSG transformation to WGS 84 (EPSG:4326). */
export interface Wgs84Transformation {
  /** EPSG code of the transformation. */
  readonly epsg: number;
  /** EPSG name of the transformation. */
  readonly name: string;
  /** EPSG code of the source geographic CRS. */
  readonly sourceEpsg: number;
  /** Published accuracy, metres. */
  readonly accuracyMetres: number;
  /** Area of use as PROJ's database gives it. */
  readonly area: AreaOfUse;
  /**
   * `null`: a null transformation. `geocentric-translation`: EPSG method 9603,
   * GRS80 geocentric plus `translation` (metres), back to geodetic on the
   * WGS 84 ellipsoid.
   */
  readonly method: 'null' | 'geocentric-translation';
  /** Geocentric X, Y and Z translations in metres; zero for a null transformation. */
  readonly translation: readonly [number, number, number];
}

const op = (
  epsg: number, name: string, sourceEpsg: number, accuracyMetres: number,
  south: number, west: number, north: number, east: number,
  translation?: readonly [number, number, number],
): Wgs84Transformation => ({
  epsg, name, sourceEpsg, accuracyMetres, area: { south, west, north, east },
  method: translation ? 'geocentric-translation' : 'null',
  translation: translation ?? [0, 0, 0],
});

/** The transformations to WGS 84 by source geographic CRS, in PROJ's order. */
export const WGS84_TRANSFORMATIONS: Readonly<Record<number, readonly Wgs84Transformation[]>> = {
  4269: [
    op(1188, 'NAD83 to WGS 84 (1)', 4269, 4, 23.81, -172.54, 86.46, -47.74),
    op(1252, 'NAD83 to WGS 84 (3)', 4269, 4, 15.56, -163.74, 25.58, -151.27, [1, 1, -1]),
    op(1251, 'NAD83 to WGS 84 (2)', 4269, 8, 51.3, 172.42, 54.34, -164.84, [-2, 0, 4]),
  ],
  6318: [op(9774, 'NAD83(2011) to WGS 84 (1)', 6318, 2, 14.92, 167.65, 74.71, -63.88)],
  4258: [op(1149, 'ETRS89 to WGS 84 (1)', 4258, 1, 33.26, -16.1, 84.73, 38.01)],
  4765: [op(15976, 'Slovenia 1996 to WGS 84 (1)', 4765, 1, 45.42, 13.38, 46.88, 16.61)],
  4283: [op(1150, 'GDA94 to WGS 84 (1)', 4283, 3, -60.55, 93.41, -8.47, 173.34)],
  7844: [op(8450, 'GDA2020 to WGS 84 (2)', 7844, 3, -60.55, 93.41, -8.47, 173.34)],
  4167: [op(1565, 'NZGD2000 to WGS 84 (1)', 4167, 1, -55.95, 160.6, -25.88, -171.2)],
  4171: [op(1671, 'RGF93 v1 to WGS 84 (1)', 4171, 1, 41.15, -9.86, 51.56, 10.38)],
};

/**
 * The shift to WGS 84 that a projected grid's own proj4 definition applies
 * (`+towgs84` in `src/convert/epsg.ts`), as the EPSG transformation with the
 * same parameters. proj4 applies it at every point, inside its area of use or
 * not. Name, accuracy and area are from PROJ 9.8.1 with the EPSG dataset
 * v12.029 (`projinfo -k operation EPSG:<code>`).
 */
export interface GridShift {
  /** EPSG code and name of the transformation. */
  readonly epsg: number;
  readonly name: string;
  /** Name of the grid's datum. */
  readonly datum: string;
  readonly method: '7-parameter Helmert shift' | 'geocentric translation';
  /** X, Y, Z in metres; rotations in arc-seconds (position vector); scale in parts per million. */
  readonly parameters: readonly [number, number, number, number, number, number, number];
  readonly accuracyMetres: number;
  /** The area the transformation is published for, in words and as its box. */
  readonly areaName: string;
  readonly area: AreaOfUse;
  /** A neighbour that uses the grid with another EPSG transformation. Its box overlaps `area`, so a point in both can be in either. */
  readonly neighbour?: { readonly areaName: string; readonly area: AreaOfUse };
}

/** The grids of `epsg.ts` whose definition holds a shift that is not zero, by projected EPSG code. */
export const GRID_SHIFTS: Readonly<Record<number, GridShift>> = {
  27700: {
    epsg: 1314, name: 'OSGB36 to WGS 84 (6)', datum: 'OSGB36', method: '7-parameter Helmert shift',
    parameters: [446.448, -125.157, 542.06, 0.15, 0.247, 0.842, -20.489], accuracyMetres: 2,
    areaName: 'Great Britain and the Isle of Man', area: { south: 49.79, west: -8.82, north: 60.94, east: 1.92 },
  },
  2056: {
    epsg: 1676, name: 'CH1903+ to WGS 84 (1)', datum: 'CH1903+', method: 'geocentric translation',
    parameters: [674.374, 15.056, 405.346, 0, 0, 0, 0], accuracyMetres: 1,
    areaName: 'Switzerland and Liechtenstein', area: { south: 45.81, west: 5.95, north: 47.81, east: 10.5 },
  },
  5514: {
    epsg: 1623, name: 'S-JTSK to WGS 84 (1)', datum: 'S-JTSK', method: '7-parameter Helmert shift',
    parameters: [570.8, 85.7, 462.8, 4.998, 1.587, 5.261, 3.56], accuracyMetres: 1,
    areaName: 'Czechia', area: { south: 48.58, west: 12.09, north: 51.06, east: 18.86 },
    // The area of S-JTSK to WGS 84 (4), EPSG:4836.
    neighbour: { areaName: 'Slovakia', area: { south: 47.73, west: 16.84, north: 49.61, east: 22.56 } },
  },
};

/**
 * The geographic CRS a code OLV resolves is based on, for the codes with a
 * transformation above, or null. The ranges follow `epsgDatumFamily`; the
 * oracle record checks each against PROJ. EPSG:3794 is on Slovenia 1996, an
 * ETRS89 realisation with its own transformation; EPSG:6349 is NAD83(2011)
 * plus NAVD88 height.
 */
export function geographicBaseEpsg(epsg: number): number | null {
  if (!Number.isInteger(epsg)) return null;
  if (epsg === 4269 || epsg === 5070 || (epsg >= 26901 && epsg <= 26923)) return 4269;
  if (epsg === 6318 || epsg === 6349 || epsg === 6350 || (epsg >= 6330 && epsg <= 6348)) return 6318;
  if (epsg === 4258 || epsg === 3035 || (epsg >= 25828 && epsg <= 25838)) return 4258;
  if (epsg === 4765 || epsg === 3794) return 4765;
  if (epsg === 4283 || epsg === 3577 || (epsg >= 28348 && epsg <= 28358)) return 4283;
  if (epsg === 7844 || (epsg >= 7846 && epsg <= 7859)) return 7844;
  if (epsg === 4167 || epsg === 2193) return 4167;
  if (epsg === 4171 || epsg === 2154) return 4171;
  return null;
}

/** Whether a longitude and latitude lie in an area of use. */
export function inArea(a: AreaOfUse, lon: number, lat: number): boolean {
  if (lat < a.south || lat > a.north) return false;
  return a.west <= a.east ? lon >= a.west && lon <= a.east : lon >= a.west || lon <= a.east;
}

const DEG = Math.PI / 180;

/** Box width in longitude times the difference of the sines of its latitudes: proportional to its area. */
function pseudoArea(a: AreaOfUse): number {
  const width = a.west <= a.east ? a.east - a.west : a.east + 360 - a.west;
  return width * (Math.sin(a.north * DEG) - Math.sin(a.south * DEG));
}

/**
 * The transformation PROJ applies to WGS 84 for a CRS at a point (longitude
 * and latitude on the source datum, degrees), or null when there is none.
 */
export function selectWgs84Transformation(epsg: number | undefined, lon: number, lat: number): Wgs84Transformation | null {
  if (epsg == null || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const base = geographicBaseEpsg(epsg);
  if (base == null) return null;
  let best: Wgs84Transformation | null = null;
  for (const t of WGS84_TRANSFORMATIONS[base] ?? []) {
    if (!inArea(t.area, lon, lat)) continue;
    if (!best || t.accuracyMetres < best.accuracyMetres
      || (t.accuracyMetres === best.accuracyMetres && pseudoArea(t.area) < pseudoArea(best.area))) best = t;
  }
  return best;
}

interface Ellipsoid { readonly a: number; readonly invF: number }
const GRS80: Ellipsoid = { a: 6378137, invF: 298.257222101 };
const WGS84: Ellipsoid = { a: 6378137, invF: 298.257223563 };

function geodeticToEcef(e: Ellipsoid, lonDeg: number, latDeg: number): [number, number, number] {
  const f = 1 / e.invF;
  const e2 = f * (2 - f);
  const lon = lonDeg * DEG;
  const lat = latDeg * DEG;
  const sl = Math.sin(lat);
  const n = e.a / Math.sqrt(1 - e2 * sl * sl);
  const cl = Math.cos(lat);
  return [n * cl * Math.cos(lon), n * cl * Math.sin(lon), n * (1 - e2) * sl];
}

function ecefToGeodetic(e: Ellipsoid, x: number, y: number, z: number): [number, number] {
  const f = 1 / e.invF;
  const e2 = f * (2 - f);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - e2));
  for (let k = 0; k < 10; k++) {
    const sl = Math.sin(lat);
    const n = e.a / Math.sqrt(1 - e2 * sl * sl);
    const next = Math.atan2(z + e2 * n * sl, p);
    if (Math.abs(next - lat) < 1e-15) { lat = next; break; }
    lat = next;
  }
  return [Math.atan2(y, x) / DEG, lat / DEG];
}

/**
 * Apply a transformation to longitude and latitude (degrees). A null
 * transformation returns them unchanged. A geocentric translation works at
 * height 0 and drops the height that comes back, as PROJ's push and pop of the
 * third coordinate do for a 2D point.
 */
export function applyWgs84Transformation(t: Wgs84Transformation, lon: number, lat: number): [number, number] {
  if (t.method === 'null') return [lon, lat];
  const [x, y, z] = geodeticToEcef(GRS80, lon, lat);
  const [tx, ty, tz] = t.translation;
  return ecefToGeodetic(WGS84, x + tx, y + ty, z + tz);
}

/**
 * The inverse of {@link applyWgs84Transformation}: longitude and latitude on
 * WGS 84 back to the source datum (degrees). A null transformation returns
 * them unchanged. A geocentric translation goes to WGS 84 geocentric at height
 * 0, subtracts the translation and comes back to geodetic on GRS80, dropping
 * the height as the forward does.
 */
export function invertWgs84Transformation(t: Wgs84Transformation, lon: number, lat: number): [number, number] {
  if (t.method === 'null') return [lon, lat];
  const [x, y, z] = geodeticToEcef(WGS84, lon, lat);
  const [tx, ty, tz] = t.translation;
  return ecefToGeodetic(GRS80, x - tx, y - ty, z - tz);
}
