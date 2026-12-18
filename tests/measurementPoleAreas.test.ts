/**
 * Areas and volumes whose boundary encircles a pole.
 *
 * A ring that winds once round the Earth's axis is written cut at the 180°
 * meridian and closed along ±180° and the latitude of the pole it encloses
 * (90° or -90°), in the GeoJSON as a Polygon (a MultiPolygon when the ring
 * crosses 180° more than once) and in the KML as Polygons. Every ring is
 * closed and counterclockwise, inside -180 to 180 and -90 to 90, and carries
 * a note that the edges along 180° and the pole are added. The measured values
 * are the ones written for the same ring away from the pole. A ring whose pole
 * is not decided keeps null geometry and its reason.
 */

import { describe, it, expect } from 'vitest';
import { measurementsToGeoJSON, POLE_RING_WITHHELD, type MeasurementExportContext } from '../src/export/measurementExport';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';

type Feature = { geometry: { type: string; coordinates: unknown } | null; properties: Record<string, unknown> };
type Map3 = (p: readonly [number, number, number]) => [number, number, number];

const identity: Map3 = (p) => [p[0], p[1], p[2]];
const deg = (r: number): number => (r * 180) / Math.PI;
/** Local x/y round the North Pole, longitude by bearing. */
const north: Map3 = (p) => [deg(Math.atan2(p[1], p[0])), 90 - Math.hypot(p[0], p[1]), p[2]];
/** Local x/y round the South Pole, longitude by bearing. */
const south: Map3 = (p) => [deg(Math.atan2(p[1], p[0])), -90 + Math.hypot(p[0], p[1]), p[2]];
/** The local point that {@link north} places at a longitude and latitude. */
const at = (lon: number, lat: number, z = 0): Vec3 => [(90 - lat) * Math.cos((lon * Math.PI) / 180), (90 - lat) * Math.sin((lon * Math.PI) / 180), z];
/** Local points as degree offsets from (20°E, 10°N). */
const away: Map3 = (p) => [20 + p[0], 10 + p[1], p[2]];

function features(ms: Measurement[], map: Map3, withAltitude = false, sourceHeights = false): Feature[] {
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
const ring = (id: string, points: Vec3[], kind: Measurement['kind'] = 'area'): Measurement => ({ id, kind, name: id, closed: true, points });

/** The exterior rings of a Polygon or MultiPolygon. */
function rings(f: Feature): number[][][] {
  const g = f.geometry!;
  return g.type === 'Polygon' ? [(g.coordinates as number[][][])[0]] : (g.coordinates as number[][][][]).map((p) => p[0]);
}

/** Signed planar area of a closed ring in longitude/latitude. */
function shoelace(r: number[][]): number {
  let a = 0;
  for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
  return a / 2;
}

/** Each ring closed, counterclockwise, no repeated vertex, inside the lon/lat range; returns the sorted areas. */
function validAreas(rs: number[][][]): number[] {
  for (const r of rs) {
    expect(r.length).toBeGreaterThanOrEqual(4);
    expect(r[0]).toEqual(r[r.length - 1]);
    const open = r.slice(0, -1).map((q) => `${q[0]},${q[1]}`);
    expect(new Set(open).size).toBe(open.length);
    for (const q of r) {
      expect(Math.abs(q[0])).toBeLessThanOrEqual(180);
      expect(Math.abs(q[1])).toBeLessThanOrEqual(90);
    }
    expect(shoelace(r)).toBeGreaterThan(0);
  }
  return rs.map(shoelace).sort((a, b) => a - b);
}

// A square of side 2 round the pole: every vertex 2^0.5 degrees from it.
const SQUARE: Vec3[] = [[1, 1, 0], [-1, 1, 0], [-1, -1, 0], [1, -1, 0]];
// A diamond with one vertex on the 180° meridian, 1 degree from the pole.
const DIAMOND: Vec3[] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
// Round the North Pole near 80°N, crossing 180° three times: east at 80°N,
// back west at 82°N, east again at 84°N. 3300 square degrees lie between it
// and the pole: 3280 in one part and a 10 by 2 degree part east of 180°.
const WIGGLE: Vec3[] = [
  at(150, 80), at(-170, 80), at(-170, 82), at(170, 82), at(170, 84), at(-150, 84), at(-60, 80), at(60, 80),
];
// Round the North Pole with vertices at 10°S and 10°N.
const EQUATOR: Vec3[] = [at(0, -10), at(90, 10), at(180, -10), at(-90, 10)];

describe('measurement GeoJSON: an area round a pole', () => {
  it.each([['counterclockwise', SQUARE], ['clockwise', SQUARE.slice().reverse()]])('a square round the North Pole drawn %s is one polygon closed along 180° and 90°N', (_k, points) => {
    const [f] = features([ring('sq', points)], north);
    expect(f.geometry!.type).toBe('Polygon');
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(360 * Math.SQRT2, 5)]);
    expect(r).toContainEqual([180, 90]);
    expect(r).toContainEqual([-180, 90]);
    expect(r.slice(0, -1).filter((q) => Math.abs(q[0]) === 180 && q[1] < 90).map((q) => q[0]).sort()).toEqual([-180, 180]);
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(f.properties.geometry_note).toMatch(/encircles the North Pole.*latitude 90°.*not a measured boundary.*measured values are unchanged/s);
  });

  it('a square round the South Pole is one polygon closed along 180° and 90°S', () => {
    const [f] = features([ring('sq', SQUARE)], south);
    expect(f.geometry!.type).toBe('Polygon');
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(360 * Math.SQRT2, 5)]);
    expect(r).toContainEqual([180, -90]);
    expect(r).toContainEqual([-180, -90]);
    expect(Math.max(...r.map((q) => q[1]))).toBeCloseTo(-90 + Math.SQRT2, 7);
    expect(f.properties.geometry_note).toMatch(/encircles the South Pole.*latitude -90°/s);
  });

  it('a vertex on the 180° meridian is kept at 180° and the ring stays one polygon', () => {
    for (const [map, lat] of [[north, 90], [south, -90]] as const) {
      const [f] = features([ring('d', DIAMOND)], map);
      expect(f.geometry!.type).toBe('Polygon');
      const [r] = rings(f);
      expect(validAreas([r])).toEqual([expect.closeTo(360, 6)]);
      expect(r).toContainEqual([180, lat - Math.sign(lat)]);
      expect(r).toContainEqual([-180, lat - Math.sign(lat)]);
    }
  });

  it('a ring that crosses 180° three times is a MultiPolygon of the cap and the part east of 180°', () => {
    const [f] = features([ring('w', WIGGLE)], north);
    expect(f.geometry!.type).toBe('MultiPolygon');
    expect(validAreas(rings(f))).toEqual([20, 3280].map((a) => expect.closeTo(a, 6)));
    expect(rings(f)[0].length < rings(f)[1].length ? rings(f)[0] : rings(f)[1]).toHaveLength(5);
    expect(f.properties.geometry_note).toMatch(/North Pole/);
  });

  it('the measured values are the ones written for the same ring away from the pole', () => {
    const local: Vec3[] = [[1, 1, 5], [-1, 1, 6], [-1, -1, 7], [1, -1, 8]];
    for (const kind of ['area', 'volume'] as const) {
      const [pole] = features([ring('v', local, kind)], north, false, true);
      const [off] = features([ring('v', local, kind)], away, false, true);
      expect([pole.geometry!.type, off.geometry!.type]).toEqual(['Polygon', 'Polygon']);
      const { geometry_note: note, ...rest } = pole.properties;
      expect(note).toMatch(/elevations_source lists the measured vertices only/);
      expect(rest).toEqual(off.properties);
    }
  });

  it('with heights written, the vertices at 180° and at the pole carry heights from the boundary', () => {
    const sloped: Vec3[] = [[1, 1, 100], [-1, 1, 200], [-1, -1, 200], [1, -1, 100]];
    const [r] = rings(features([ring('h', sloped)], north, true)[0]);
    expect(r.every((q) => q.length === 3 && Number.isFinite(q[2]))).toBe(true);
    expect(r.slice(0, -1).filter((q) => Math.abs(q[0]) === 180).map((q) => q[2])).toEqual([200, 200, 200, 200]);
  });

  it('a ring round a pole with vertices on both sides of the equator keeps null geometry and says why', () => {
    const [f] = features([ring('eq', EQUATOR)], north);
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toBe(POLE_RING_WITHHELD);
    expect(f.properties.area_m2 ?? f.properties.area).not.toBeNull();
  });
});

describe('measurement KML: an area round a pole', () => {
  it('clamped, a square round each pole is the Polygon the GeoJSON writes, with the note', () => {
    for (const map of [north, south]) {
      const text = kml([ring('sq', SQUARE)], { toLonLat: map });
      expect(text).not.toContain('<MultiGeometry>');
      expect(kmlRings(text)).toEqual(rings(features([ring('sq', SQUARE)], map)[0]));
      expect(validAreas(kmlRings(text))).toEqual([expect.closeTo(360 * Math.SQRT2, 5)]);
      expect(text).toMatch(/encircles the (North|South) Pole.*not a measured boundary/s);
    }
  });

  it('with absolute altitude, the vertices at 180° and at the pole carry altitudes', () => {
    const sloped: Vec3[] = [[1, 1, 100], [-1, 1, 200], [-1, -1, 200], [1, -1, 100]];
    const [r] = kmlRings(kml([ring('h', sloped, 'volume')], { toLonLat: north, verticalDatum: 'EPSG:5773' }));
    expect(r.slice(0, -1).filter((q) => Math.abs(q[0]) === 180).map((q) => q[2])).toEqual([200, 200, 200, 200]);
  });

  it('a ring that crosses 180° three times is a MultiGeometry of two Polygons', () => {
    const text = kml([ring('w', WIGGLE)], { toLonLat: north });
    expect(text).toContain('<MultiGeometry>');
    expect(validAreas(kmlRings(text))).toEqual([20, 3280].map((a) => expect.closeTo(a, 6)));
  });

  it('a ring whose pole is not decided draws no shape and says why', () => {
    const text = kml([ring('eq', EQUATOR)], { toLonLat: north });
    expect(text).not.toMatch(/<(Polygon|LineString|MultiGeometry)>/);
    expect(text).toContain(POLE_RING_WITHHELD);
  });
});
