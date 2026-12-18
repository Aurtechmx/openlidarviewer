/**
 * Site KML polygon winding.
 *
 * What these tests would catch:
 *  - A parcel drawn clockwise written as a clockwise ring, although KML readers
 *    fill a polygon's front face from counterclockwise order and the GeoJSON
 *    export of the same parcel is already counterclockwise.
 *  - A reversed ring whose altitudes no longer sit on their own vertices.
 */

import { describe, it, expect } from 'vitest';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Measurement, Vec3 } from '../src/render/measure/types';

const UTM12: ResolvedCrs = {
  kind: 'projected', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};
const ORIGIN: Vec3 = [400_000, 3_800_000, 100];

// 20 m by 10 m: 200 m².
const CCW: Vec3[] = [[0, 0, 1], [20, 0, 2], [20, 10, 3], [0, 10, 4]];
const parcel = (id: string, points: Vec3[]): Measurement => ({ id, kind: 'area', name: id, closed: true, points });

function input(ms: Measurement[], over: Partial<KmlExportInput> = {}): KmlExportInput {
  const r = resolveLocalToLonLat(UTM12, ORIGIN);
  if (!r.ok) throw new Error(r.reason);
  return {
    annotations: [], measurements: ms, viewpoints: [], crsName: UTM12.name, unitLabel: 'm', up: [0, 0, 1],
    unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum: null, toLonLat: r.map, notSurveyGradeNote: 'Estimates only.',
    ...over,
  };
}

function rings(kml: string): number[][][] {
  return [...kml.matchAll(/<LinearRing>[\s\S]*?<coordinates>([^<]+)<\/coordinates>/g)].map((m) =>
    m[1].trim().split(/\s+/).map((t) => t.split(',').map(Number)));
}

function twiceArea(ring: number[][]): number {
  const [ox, oy] = ring[0];
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    a += (ring[i][0] - ox) * (ring[i + 1][1] - oy) - (ring[i + 1][0] - ox) * (ring[i][1] - oy);
  }
  return a;
}

const corners = (ring: number[][]): string[] => ring.slice(0, -1).map((q) => q.slice(0, 2).join(',')).sort();

describe('site KML polygon winding', () => {
  it('writes the same parcel drawn either way as a counterclockwise ring with the same footprint', () => {
    const kml = buildKml(input([parcel('parcel-ccw', CCW), parcel('parcel-cw', CCW.slice().reverse())]));
    const [a, b] = rings(kml);
    expect(kml).toContain('<altitudeMode>clampToGround</altitudeMode>');
    expect(twiceArea(a)).toBeGreaterThan(0);
    expect(twiceArea(b)).toBeGreaterThan(0);
    expect(corners(a)).toEqual(corners(b));
    expect(a[0]).toEqual(a[a.length - 1]);
    expect(b[0]).toEqual(b[b.length - 1]);
  });

  it('puts a clockwise-drawn 3D parcel with absolute altitude counterclockwise, each altitude on its own vertex', () => {
    // EGM96 metres: KML absolute, so altitudes are written.
    const abs = buildKml(input([parcel('parcel-cw', CCW.slice().reverse())], { verticalDatum: 'EPSG:5773' }));
    expect(abs).toContain('<altitudeMode>absolute</altitudeMode>');
    const [ring] = rings(abs);
    expect(ring.every((q) => q.length === 3)).toBe(true);
    expect(twiceArea(ring)).toBeGreaterThan(0);
    // Back in drawn-ccw order, so altitudes 1..4 follow their own corners.
    expect(ring.map((q) => q[2])).toEqual([101, 102, 103, 104, 101]);
    const ccw = rings(buildKml(input([parcel('parcel-ccw', CCW)], { verticalDatum: 'EPSG:5773' })))[0];
    expect(ring).toEqual(ccw);
    // Clamped: no altitude is written, and the plan is the same.
    const clamped = rings(buildKml(input([parcel('parcel-cw', CCW.slice().reverse())])))[0];
    expect(clamped.every((q) => q.length === 2)).toBe(true);
    expect(corners(clamped)).toEqual(corners(ring));
    expect(twiceArea(clamped)).toBeGreaterThan(0);
  });
});

// ── The 180° meridian ──────────────────────────────────────────────────────

const WGS84: ResolvedCrs = {
  kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};
const at = (lon: number, lat: number): Vec3 => [lon, lat - 10, 0];

function geoKml(ms: Measurement[], over: Partial<KmlExportInput> = {}): string {
  const r = resolveLocalToLonLat(WGS84, [0, 10, 0]);
  if (!r.ok) throw new Error(r.reason);
  return buildKml(input(ms, { crsName: WGS84.name, geographic: true, toLonLat: r.map, ...over }));
}

/** Each placemark's name, and whether it carries any geometry. */
function placemarks(kml: string): { name: string; drawn: boolean; text: string }[] {
  return [...kml.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)].map((m) => ({
    name: /<name>([^<]*)<\/name>/.exec(m[1])![1],
    drawn: /<(Polygon|LineString)>/.test(m[1]),
    text: m[1],
  }));
}

const FIELD: Vec3[] = [at(179.99, 10), at(-179.99, 10), at(-179.99, 10.01), at(179.99, 10.01)];

describe('site KML across the 180° meridian', () => {
  it.each([
    ['field drawn counterclockwise', parcel('field', FIELD)],
    ['field drawn clockwise', parcel('field', FIELD.slice().reverse())],
  ])('%s: the placemark draws two counterclockwise rings split at 180°', (_k, m) => {
    for (const over of [{}, { verticalDatum: 'EPSG:5773' }]) {
      const kml = geoKml([m], over);
      const [p] = placemarks(kml);
      expect(p.name).toBe('field');
      expect(p.text).toContain('<MultiGeometry>');
      expect(p.text).toMatch(/crosses the 180° meridian/);
      const rs = rings(kml);
      expect(rs).toHaveLength(2);
      for (const r of rs) {
        expect(twiceArea(r)).toBeGreaterThan(0);
        expect(r[0]).toEqual(r[r.length - 1]);
      }
      expect(rs.flatMap(corners).sort()).toEqual([
        '-179.99,10', '-179.99,10.01', '-180,10', '-180,10.01', '179.99,10', '179.99,10.01', '180,10', '180,10.01',
      ]);
    }
  });

  it.each([
    ['east to west', [at(179.99, 10.005), at(-179.99, 10.005)], ['179.99,10.005 180,10.005', '-180,10.005 -179.99,10.005']],
    ['west to east', [at(-179.99, 10.005), at(179.99, 10.005)], ['-179.99,10.005 -180,10.005', '180,10.005 179.99,10.005']],
  ])('a transect drawn %s is drawn in two parts split at 180°', (_k, points, expected) => {
    const m = { id: 't', kind: 'distance', name: 'transect', points } as Measurement;
    const [p] = placemarks(geoKml([m]));
    expect(p.name).toBe('transect');
    expect(p.text).toContain('<MultiGeometry>');
    expect([...p.text.matchAll(/<coordinates>([^<]+)<\/coordinates>/g)].map((c) => c[1])).toEqual(expected);
    expect(p.text).toMatch(/crosses the 180° meridian/);
  });

  it('two half-fields ending at +180° and -180°, and an ordinary field near 110°W, are drawn', () => {
    const east = parcel('east', [at(179.99, 10), at(180, 10), at(180, 10.01), at(179.99, 10.01)]);
    const west = parcel('west', [at(-180, 10), at(-179.99, 10), at(-179.99, 10.01), at(-180, 10.01)]);
    const near = parcel('near', [at(-110.01, 10), at(-109.99, 10), at(-109.99, 10.01), at(-110.01, 10.01)]);
    const ps = placemarks(geoKml([east, west, near]));
    expect(ps.map((p) => p.drawn)).toEqual([true, true, true]);
    expect(ps.some((p) => /180° meridian/.test(p.text))).toBe(false);
    for (const r of rings(geoKml([east, west, near]))) expect(twiceArea(r)).toBeGreaterThan(0);
  });
});
