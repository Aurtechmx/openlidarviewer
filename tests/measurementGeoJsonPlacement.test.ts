/**
 * Where a measurement GeoJSON places its geometry, checked the way a GIS reader
 * would read the file.
 *
 * What these tests would catch:
 *  - A parcel or transect across the 180° meridian written as one shape whose
 *    longitudes run the long way round (359.98° wide), so a reader puts the
 *    prime meridian inside the parcel and the surveyed ground outside it.
 *  - A small parcel (millimetres to centimetres a side) whose area was lost or
 *    reversed in the shoelace sum on absolute degrees, so it was written with
 *    null geometry as "collinear" or with a clockwise exterior.
 *  - Heights of a source on the 3D geographic EPSG:4979 dropped to 2D because
 *    the height axis is part of that CRS and not a separate vertical CRS.
 */

import { describe, it, expect } from 'vitest';
import { measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import { crsFromWkt } from '../src/io/crs';
import { loadXyz } from '../src/io/loadXyz';
import { resolvedFromCrsInfo, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { GeoExportContext } from '../src/app/reportExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';

const UP: Vec3 = [0, 0, 1];

type Feature = { geometry: { type: string; coordinates: unknown } | null; properties: Record<string, unknown> };

function exportWith(crs: ResolvedCrs, origin: Vec3, ms: Measurement[]): { features: Feature[]; [k: string]: unknown } {
  const geo: GeoExportContext = { origin, crsName: crs.name, name: 'scan.las', crs };
  const r = geoJsonLonLat(geo, 'z');
  if ('refused' in r) throw new Error(r.refused);
  const ctx: MeasurementExportContext = {
    toOutput: (p) => [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]],
    up: UP, unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
    geographic: crs.kind === 'geographic', crsName: crs.name, lonLat: r.lonLat,
  };
  return JSON.parse(measurementsToGeoJSON(ms, ctx));
}

/** Even-odd point-in-polygon on the written coordinates, as a Cartesian reader does it. */
function inside(ring: number[][], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Twice the signed area of a ring, exact, on the written 1e-8 degree grid. */
function exactTwiceArea(ring: number[][]): bigint {
  const q = ring.map(([x, y]) => [BigInt(Math.round(x * 1e8)), BigInt(Math.round(y * 1e8))]);
  let a = 0n;
  for (let i = 0; i < q.length - 1; i++) a += q[i][0] * q[i + 1][1] - q[i + 1][0] * q[i][1];
  return a;
}

// ── 16. The 180° meridian ──────────────────────────────────────────────────

const WGS84_GEOGRAPHIC: ResolvedCrs = {
  kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};
const LAT0 = 10;
/** Local points for a geographic scan, origin at (0°, 10°N). */
const at = (lon: number, lat: number, z = 0): Vec3 => [lon, lat - LAT0, z];
const ORIGIN_10N: Vec3 = [0, LAT0, 0];

const FIELD_CCW: Measurement = {
  id: 'field-ccw', kind: 'area', name: 'Field', closed: true,
  points: [at(179.99, 10), at(-179.99, 10), at(-179.99, 10.01), at(179.99, 10.01)],
};
const FIELD_CW: Measurement = { ...FIELD_CCW, id: 'field-cw', points: FIELD_CCW.points.slice().reverse() };
const TRANSECT: Measurement = { id: 'transect', kind: 'distance', name: 'Transect', points: [at(179.99, 10.005), at(-179.99, 10.005)] };

describe('a measurement across the 180° meridian', () => {
  it.each([['counterclockwise', FIELD_CCW], ['clockwise', FIELD_CW]])(
    'drawn %s, no reader puts the prime meridian inside it: it is two parts split at 180°',
    (_order, field) => {
      const f = exportWith(WGS84_GEOGRAPHIC, ORIGIN_10N, [field]).features[0];
      expect(f.geometry!.type).toBe('MultiPolygon');
      const [east, west] = (f.geometry!.coordinates as number[][][][]).map((p) => p[0])
        .sort((a, b) => b[0][0] - a[0][0]);
      expect(inside(east, 179.995, 10.005)).toBe(true);
      expect(inside(west, -179.995, 10.005)).toBe(true);
      for (const ring of [east, west]) {
        expect(inside(ring, 0, 10.005)).toBe(false);
        expect(exactTwiceArea(ring) > 0n).toBe(true);
      }
      expect(f.properties.geometry_withheld).toBeUndefined();
      expect(f.properties.geometry_note).toMatch(/180° meridian/);
      // The record itself stays: identity and its source heights.
      expect(f.properties.id).toBe(field.id);
      expect(f.properties.elevations_source).toHaveLength(4);
    },
  );

  it('a transect across it is not drawn through Greenwich: it is split at 180°', () => {
    const f = exportWith(WGS84_GEOGRAPHIC, ORIGIN_10N, [TRANSECT]).features[0];
    expect(f.geometry!.type).toBe('MultiLineString');
    const parts = f.geometry!.coordinates as number[][][];
    for (const line of parts) {
      for (let i = 1; i < line.length; i++) expect(Math.abs(line[i][0] - line[i - 1][0])).toBeLessThanOrEqual(180);
    }
    expect(parts).toEqual([[[179.99, 10.005], [180, 10.005]], [[-180, 10.005], [-179.99, 10.005]]]);
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(f.properties.geometry_note).toMatch(/180° meridian/);
  });

  it('two half-fields drawn up to +180° and from -180° export normally', () => {
    const east: Measurement = {
      id: 'east', kind: 'area', name: 'East half', closed: true,
      points: [at(179.99, 10), at(180, 10), at(180, 10.01), at(179.99, 10.01)],
    };
    const west: Measurement = {
      id: 'west', kind: 'area', name: 'West half', closed: true,
      points: [at(-180, 10), at(-179.99, 10), at(-179.99, 10.01), at(-180, 10.01)],
    };
    const [e, w] = exportWith(WGS84_GEOGRAPHIC, ORIGIN_10N, [east, west]).features;
    const er = (e.geometry!.coordinates as number[][][])[0];
    const wr = (w.geometry!.coordinates as number[][][])[0];
    expect(inside(er, 179.995, 10.005)).toBe(true);
    expect(inside(er, 0, 10.005)).toBe(false);
    expect(inside(wr, -179.995, 10.005)).toBe(true);
    expect(inside(wr, 0, 10.005)).toBe(false);
    expect(e.properties.geometry_withheld).toBeUndefined();
    expect(w.properties.geometry_withheld).toBeUndefined();
  });

  it('an ordinary field near 110°W exports normally', () => {
    const near: Measurement = {
      id: 'near', kind: 'area', name: 'Field', closed: true,
      points: [at(-110.01, 10), at(-109.99, 10), at(-109.99, 10.01), at(-110.01, 10.01)],
    };
    const f = exportWith(WGS84_GEOGRAPHIC, ORIGIN_10N, [near]).features[0];
    const ring = (f.geometry!.coordinates as number[][][])[0];
    expect(inside(ring, -110, 10.005)).toBe(true);
    expect(inside(ring, 0, 10.005)).toBe(false);
    expect(exactTwiceArea(ring) > 0n).toBe(true);
  });
});

// ── 17. Small polygons on a UTM scan ───────────────────────────────────────

const utm = (epsg: number, name: string): ResolvedCrs => ({
  kind: 'projected', name, epsg, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
});
const PLACEMENTS: ReadonlyArray<readonly [string, ResolvedCrs, Vec3]> = [
  ['UTM 17N at E 500000, N 3200000', utm(32617, 'WGS 84 / UTM zone 17N'), [500_000, 3_200_000, 10]],
  ['UTM 33N at E 300000, N 5000000', utm(32633, 'WGS 84 / UTM zone 33N'), [300_000, 5_000_000, 10]],
  ['UTM 35N at E 500000, N 7800000 (about 70°N)', utm(32635, 'WGS 84 / UTM zone 35N'), [500_000, 7_800_000, 10]],
  ['UTM 56S at E 330000, N 6250000', utm(32756, 'WGS 84 / UTM zone 56S'), [330_000, 6_250_000, 10]],
];
const SIDES = [0.005, 0.01, 0.02, 0.04, 1];

function square(side: number, clockwise: boolean): Measurement {
  const ccw: Vec3[] = [[0, 0, 0], [side, 0, 0], [side, side, 0], [0, side, 0]];
  return { id: `sq-${side}-${clockwise ? 'cw' : 'ccw'}`, kind: 'area', name: 'Square', closed: true, points: clockwise ? ccw.slice().reverse() : ccw };
}

describe('small squares on a millimetre UTM scan', () => {
  it.each(PLACEMENTS)('%s: every square from 5 mm to 1 m has a counterclockwise exterior', (_label, crs, origin) => {
    const areas = SIDES.flatMap((s) => [square(s, false), square(s, true)]);
    const outlines = areas.map((a): Measurement => ({ ...a, id: `${a.id}-outline`, kind: 'polyline' }));
    const fc = exportWith(crs, origin, [...areas, ...outlines]);
    for (let i = 0; i < areas.length; i++) {
      const f = fc.features[i];
      const outline = fc.features[areas.length + i].geometry!.coordinates as number[][];
      // The outline through the same vertices has four distinct written corners.
      expect(new Set(outline.map((q) => q.join(','))).size).toBe(4);
      expect(f.properties.geometry_withheld, `${f.properties.id}`).toBeUndefined();
      const ring = (f.geometry!.coordinates as number[][][])[0];
      expect(ring[0]).toEqual(ring[ring.length - 1]);
      expect(exactTwiceArea(ring) > 0n, `${f.properties.id} counterclockwise`).toBe(true);
      // The ring is the outline's own written corners, nothing moved.
      expect(new Set(ring.slice(0, -1).map((q) => q.join(',')))).toEqual(new Set(outline.map((q) => q.join(','))));
    }
  });

  it('a truly collinear control still has no polygon', () => {
    const line: Measurement = {
      id: 'collinear', kind: 'area', name: 'Straight', closed: true,
      points: [[0, 0, 0], [0.01, 0.01, 0], [0.02, 0.02, 0], [0.03, 0.03, 0]],
    };
    for (const [, crs, origin] of PLACEMENTS) {
      const f = exportWith(crs, origin, [line]).features[0];
      expect(f.geometry).toBeNull();
      expect(f.properties.geometry_withheld).toMatch(/no plan area/);
    }
  });
});

// ── 18. EPSG:4979 heights ──────────────────────────────────────────────────

const WKT2_4979 = 'GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]],'
  + 'PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]],CS[ellipsoidal,3],'
  + 'AXIS["geodetic latitude (Lat)",north,ORDER[1],ANGLEUNIT["degree",0.0174532925199433]],'
  + 'AXIS["geodetic longitude (Lon)",east,ORDER[2],ANGLEUNIT["degree",0.0174532925199433]],'
  + 'AXIS["ellipsoidal height (h)",up,ORDER[3],LENGTHUNIT["metre",1]],ID["EPSG",4979]]';
const WKT2_4326 = 'GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]],'
  + 'PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]],CS[ellipsoidal,2],'
  + 'AXIS["geodetic latitude (Lat)",north,ORDER[1],ANGLEUNIT["degree",0.0174532925199433]],'
  + 'AXIS["geodetic longitude (Lon)",east,ORDER[2],ANGLEUNIT["degree",0.0174532925199433]],ID["EPSG",4326]]';

const fromWkt = (wkt: string): ResolvedCrs => resolvedFromCrsInfo(crsFromWkt(wkt), 'las-vlr')!;
async function fromXyzHeader(code: number, extra = ''): Promise<ResolvedCrs> {
  const text = `# OpenLiDARViewer ASC export\n# crs: EPSG:${code}\n${extra}-111 34 100\n-110.999 34.001 112.5\n`;
  const bytes = new TextEncoder().encode(text);
  const cloud = await loadXyz(bytes.buffer.slice(0) as ArrayBuffer);
  return resolvedFromCrsInfo(cloud.metadata!.crs ?? undefined, 'las-vlr')!;
}

const GEO_ORIGIN: Vec3 = [-111, 34, 100];
const LINE: Measurement = { id: 'line', kind: 'distance', name: 'Line', points: [[0, 0, 0], [0.001, 0.001, 12.5]] };

describe('a source on the 3D geographic EPSG:4979', () => {
  it.each([
    ['LAS WKT2 with an ellipsoidal height axis in metres', async () => fromWkt(WKT2_4979)],
    ['the viewer\'s own XYZ header', async () => fromXyzHeader(4979)],
  ])('%s writes its heights as the third ordinate, in vertex order', async (_k, make) => {
    const crs = await make();
    expect(crs.epsg).toBe(4979);
    const fc = exportWith(crs, GEO_ORIGIN, [LINE]);
    const coords = fc.features[0].geometry!.coordinates as number[][];
    expect(coords).toEqual([[-111, 34, 100], [-110.999, 34.001, 112.5]]);
    expect(fc.features[0].properties.elevations_source).toEqual([100, 112.5]);
    expect(fc.coordinate_note).toMatch(/metres above the WGS 84 ellipsoid \(EPSG:4979\)/);
    expect(fc.vertical_reference).toMatchObject({ elevations_source_datum: 'EPSG:4979', elevations_source_unit: 'metre' });
  });

  it.each([
    ['LAS WKT2', async () => fromWkt(WKT2_4326)],
    ['XYZ header', async () => fromXyzHeader(4326)],
  ])('an EPSG:4326 control from %s stays 2D and keeps the source heights', async (_k, make) => {
    const fc = exportWith(await make(), GEO_ORIGIN, [LINE]);
    expect(fc.features[0].geometry!.coordinates).toEqual([[-111, 34], [-110.999, 34.001]]);
    expect(fc.features[0].properties.elevations_source).toEqual([100, 112.5]);
    expect(fc.coordinate_note).toMatch(/2D/);
  });

  it.each([
    ['a 2D coordinate system under code 4979', WKT2_4979.replace('CS[ellipsoidal,3]', 'CS[ellipsoidal,2]').replace(/,AXIS\["ellipsoidal height \(h\)",up,ORDER\[3\],LENGTHUNIT\["metre",1\]\]/, '')],
    ['a height axis in feet', WKT2_4979.replace('LENGTHUNIT["metre",1]],ID', 'LENGTHUNIT["foot",0.3048]],ID')],
    ['a downward axis', WKT2_4979.replace('(h)",up', '(h)",down')],
    ['a height axis with no unit', WKT2_4979.replace(',ORDER[3],LENGTHUNIT["metre",1]]', ',ORDER[3]]')],
    ['three axes and no height axis', WKT2_4979.replace('(h)",up', '(h)",east')],
  ])('stays 2D for %s', (_k, wkt) => {
    const fc = exportWith(fromWkt(wkt), GEO_ORIGIN, [LINE]);
    expect((fc.features[0].geometry!.coordinates as number[][])[0]).toHaveLength(2);
    expect(fc.features[0].properties.elevations_source).toEqual([100, 112.5]);
  });

  it('stays 2D when the header states a vertical unit other than metres', async () => {
    const crs = await fromXyzHeader(4979, '# vertical unit: 0.3048\n');
    const fc = exportWith({ ...crs, verticalUnitToMetres: 0.3048 }, GEO_ORIGIN, [LINE]);
    expect((fc.features[0].geometry!.coordinates as number[][])[0]).toHaveLength(2);
  });

  it('stays 2D when a separate vertical CRS names another datum', () => {
    const fc = exportWith({ ...fromWkt(WKT2_4979), verticalDatum: 'EGM96', verticalEpsg: 5773, verticalUnitToMetres: 1 }, GEO_ORIGIN, [LINE]);
    expect((fc.features[0].geometry!.coordinates as number[][])[0]).toHaveLength(2);
  });
});
