/**
 * Areas and volumes across the 180° meridian.
 *
 * A ring whose edge crosses ±180° is written as a MultiPolygon split at the
 * meridian (RFC 7946 section 3.1.9) in the GeoJSON, and as a MultiGeometry of
 * Polygons in the KML. Each part is closed and counterclockwise, its vertices
 * at the meridian sit at exactly +180 or -180, and the parts add up to the
 * ring. The measured values stay as measured. A ring that spans 360° of
 * longitude without encircling a pole, or one that collapses once written,
 * keeps null geometry and its reason. Rings round a pole are in
 * measurementPoleAreas.test.ts.
 */

import { describe, it, expect } from 'vitest';
import { measurementsToGeoJSON, ANTIMERIDIAN_WITHHELD, type MeasurementExportContext } from '../src/export/measurementExport';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';

type Feature = { geometry: { type: string; coordinates: unknown } | null; properties: Record<string, unknown> };
type Map3 = (p: readonly [number, number, number]) => [number, number, number];

const identity: Map3 = (p) => [p[0], p[1], p[2]];
/** Local points in degrees with continuous longitude. */
const unwrapped: Map3 = (p) => [p[0] > 180 ? p[0] - 360 : p[0], p[1], p[2]];
/** Local points as degree offsets from (lon0, 10°N). */
const from = (lon0: number): Map3 => (p) => [((lon0 + p[0] + 540) % 360) - 180, 10 + p[1], p[2]];

function features(ms: Measurement[], map: Map3 = identity, withAltitude = false, sourceHeights = false): Feature[] {
  const ctx: MeasurementExportContext = {
    toOutput: (p) => [p[0], p[1], p[2]], up: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
    lonLat: { map, withAltitude, altitudeNote: '', datumCaveat: null, ...(sourceHeights ? { sourceHeights: { verticalDatum: null, unit: 'metre' } } : {}) },
  };
  return (JSON.parse(measurementsToGeoJSON(ms, ctx)) as { features: Feature[] }).features;
}

const kml = (ms: Measurement[], over: Partial<KmlExportInput> = {}): string => buildKml({
  annotations: [], measurements: ms, viewpoints: [], crsName: 'WGS 84', unitLabel: 'm', up: [0, 0, 1], unitToMetres: 1,
  verticalUnitToMetres: 1, verticalDatum: null, toLonLat: identity, notSurveyGradeNote: 'Estimates only.', ...over,
});
const kmlRings = (text: string): number[][][] =>
  [...text.matchAll(/<LinearRing>[\s\S]*?<coordinates>([^<]+)<\/coordinates>/g)].map((m) =>
    m[1].trim().split(/\s+/).map((t) => t.split(',').map(Number)));
const rings = (f: Feature): number[][][] => (f.geometry!.coordinates as number[][][][]).map((p) => p[0]);
const ring = (id: string, points: Vec3[], kind: Measurement['kind'] = 'area'): Measurement => ({ id, kind, name: id, closed: true, points });

/** Signed planar area of a closed ring, longitudes west of 0 moved by +360. */
function area(r: number[][]): number {
  const xs = r.map((q) => (q[0] < 0 ? q[0] + 360 : q[0]) - 180);
  let a = 0;
  for (let i = 0; i < r.length - 1; i++) a += xs[i] * (r[i + 1][1] - 10) - xs[i + 1] * (r[i][1] - 10);
  return a / 2;
}

/** Each part closed, counterclockwise, less than 180° wide, its meridian vertices exactly at ±180; returns the areas. */
function partAreas(polys: number[][][]): number[] {
  for (const r of polys) {
    expect(r[0]).toEqual(r[r.length - 1]);
    expect(area(r)).toBeGreaterThan(0);
    expect(Math.max(...r.map((q) => q[0])) - Math.min(...r.map((q) => q[0]))).toBeLessThanOrEqual(180);
    for (const q of r) if (Math.abs(Math.abs(q[0]) - 180) < 1e-6) expect(Math.abs(q[0])).toBe(180);
  }
  return polys.map(area).sort((a, b) => a - b);
}

// 179.9° to -179.9° (180.1° unwrapped), 10°N to 10.2°N: 0.04 square degrees.
const SQUARE: Vec3[] = [[179.9, 10, 0], [-179.9, 10, 0], [-179.9, 10.2, 0], [179.9, 10.2, 0]];
const SLOPED: Vec3[] = [[179.9, 10, 100], [-179.9, 10, 200], [-179.9, 10.2, 200], [179.9, 10.2, 100]];
// A band from 0° east to 360° and back, 10°N to 11°N, crossing 180° twice.
const WIDE: Vec3[] = [[0, 10, 0], [90, 10, 0], [180.5, 10, 0], [270, 10, 0], [360, 10, 0], [360, 11, 0], [270, 11, 0], [180.5, 11, 0], [90, 11, 0], [0, 11, 0]];

describe('measurement GeoJSON: an area across the 180° meridian', () => {
  it.each([['counterclockwise', SQUARE], ['clockwise', SQUARE.slice().reverse()]])('a square drawn %s is two parts that add up to it', (_k, points) => {
    const [f] = features([ring('sq', points)]);
    expect(f.geometry!.type).toBe('MultiPolygon');
    expect(partAreas(rings(f))).toEqual([0.02, 0.02].map((a) => expect.closeTo(a, 12)));
    expect(rings(f).flatMap((r) => r.slice(0, -1).map((q) => q.join(','))).sort()).toEqual(
      ['-179.9,10', '-179.9,10.2', '-180,10', '-180,10.2', '179.9,10', '179.9,10.2', '180,10', '180,10.2']);
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(f.properties.geometry_note).toMatch(/180° meridian.*interpolated.*measured values are unchanged/s);
  });

  it('the measured values are the ones written for the same ring away from the meridian', () => {
    const local: Vec3[] = [[0, 0, 5], [0.2, 0, 6], [0.2, 0.2, 7], [0, 0.2, 8]];
    const [across] = features([ring('v', local, 'volume')], from(179.9), false, true);
    const [away] = features([ring('v', local, 'volume')], from(20), false, true);
    expect([across.geometry!.type, away.geometry!.type]).toEqual(['MultiPolygon', 'Polygon']);
    const { geometry_note: note, ...rest } = across.properties;
    expect(note).toMatch(/elevations_source/);
    expect(rest).toEqual(away.properties);
  });

  it('a C whose two prongs cross the meridian is three parts', () => {
    const c: Vec3[] = [[181, 10, 0], [181, 13, 0], [179.5, 13, 0], [179.5, 12, 0], [180.5, 12, 0], [180.5, 11, 0], [179.5, 11, 0], [179.5, 10, 0]];
    expect(partAreas(rings(features([ring('c', c)], unwrapped)[0]))).toEqual([0.5, 0.5, 2.5].map((a) => expect.closeTo(a, 9)));
  });

  it('a notch with its tip on 180° splits the east side into two parts that touch there', () => {
    const notch: Vec3[] = [[179.9, 10, 0], [180.1, 10, 0], [180.1, 10.2, 0], [180, 10.3, 0], [180.1, 10.4, 0], [179.9, 10.4, 0]];
    expect(partAreas(rings(features([ring('n', notch)], unwrapped)[0]))).toEqual([0.005, 0.025, 0.04].map((a) => expect.closeTo(a, 9)));
  });

  it('with heights written, the vertices at 180° carry interpolated heights', () => {
    const at180 = rings(features([ring('h', SLOPED)], identity, true)[0]).flatMap((r) => r.slice(0, -1)).filter((q) => Math.abs(q[0]) === 180);
    expect(at180.map((q) => q[2])).toEqual([150, 150, 150, 150]);
  });

  it('a ring that spans 360° of longitude, and one that collapses once written, keep null geometry with their reasons', () => {
    const [wide] = features([ring('wide', WIDE)], unwrapped);
    expect(wide.geometry).toBeNull();
    expect(wide.properties.geometry_withheld).toBe(ANTIMERIDIAN_WITHHELD);
    expect(ANTIMERIDIAN_WITHHELD).toMatch(/spans 360° of longitude/);
    const [thin] = features([ring('thin', [[179.999999999, 10, 0], [-179.999999999, 10, 0], [-179.999999999, 10.1, 0], [179.999999999, 10.1, 0]])]);
    expect(thin.geometry).toBeNull();
    expect(thin.properties.geometry_withheld).toMatch(/no plan area/);
  });
});

describe('measurement KML: an area across the 180° meridian', () => {
  it('clamped, a square is a MultiGeometry of the two Polygons the GeoJSON writes', () => {
    const text = kml([ring('sq', SQUARE.slice().reverse())]);
    expect(text).toContain('<MultiGeometry>');
    expect(text).toMatch(/180° meridian/);
    expect(partAreas(kmlRings(text))).toHaveLength(2);
    expect(kmlRings(text)).toEqual(rings(features([ring('sq', SQUARE.slice().reverse())])[0]));
  });

  it('with absolute altitude, the vertices at 180° carry interpolated altitudes', () => {
    const rs = kmlRings(kml([ring('h', SLOPED, 'volume')], { verticalDatum: 'EPSG:5773' }));
    expect(rs.flatMap((r) => r.slice(0, -1)).filter((q) => Math.abs(q[0]) === 180).map((q) => q[2])).toEqual([150, 150, 150, 150]);
  });

  it('a ring that spans 360° of longitude draws no shape and says why', () => {
    const text = kml([ring('wide', WIDE)], { toLonLat: unwrapped });
    expect(text).not.toMatch(/<(Polygon|LineString|MultiGeometry)>/);
    expect(text).toMatch(/spans 360° of longitude/);
  });
});
