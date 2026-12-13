/**
 * Site KML writes geographic coordinates at 8 decimals, the GeoJSON writer's
 * precision, so a small parcel with a measurable plan area stays a Polygon.
 * A collinear ring is still withheld, the exterior ring is counterclockwise,
 * and a reversed ring keeps each altitude on its own vertex.
 */
import { describe, it, expect } from 'vitest';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { measurementsToGeoJSON, signedLonLatRingArea } from '../src/export/measurementExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';

const LAT0 = 32.22;
const LON0 = -110.95;
const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
const toLonLat = (p: readonly [number, number, number]): [number, number, number] => [LON0 + p[0] / M_PER_DEG_LON, LAT0 + p[1] / M_PER_DEG_LAT, p[2]];

function kml(measurements: Measurement[], verticalDatum?: string): string {
  const input: KmlExportInput = {
    annotations: [], measurements, viewpoints: [], crsName: 'test', unitLabel: 'm', up: [0, 0, 1],
    unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum, toLonLat, notSurveyGradeNote: 'n',
  };
  return buildKml(input);
}

function ringOf(text: string): number[][] {
  const c = /<LinearRing>[\s\S]*?<coordinates>([^<]+)<\/coordinates>/.exec(text);
  if (!c) throw new Error('no ring');
  return c[1].trim().split(/\s+/).map((t) => t.split(',').map(Number));
}

const SQUARE: Vec3[] = [[0, 0, 100], [0.25, 0, 101], [0.25, 0.25, 102], [0, 0.25, 103]];

describe('KML small parcels', () => {
  it('keeps a 0.25 m square parcel as a Polygon clamped to ground', () => {
    const m: Measurement = { id: 'a', name: 'parcel', kind: 'area', closed: true, points: SQUARE };
    const text = kml([m]);
    expect(text).toContain('<Polygon>');
    const ring = ringOf(text);
    expect(ring).toHaveLength(5);
    expect(new Set(ring.slice(0, 4).map((q) => q.join(','))).size).toBe(4);
    expect(signedLonLatRingArea(ring.slice(0, 4))).toBeGreaterThan(0);
  });

  it('matches the GeoJSON writer on the same parcel', () => {
    const m: Measurement = { id: 'a', name: 'parcel', kind: 'area', closed: true, points: SQUARE };
    const fc = JSON.parse(measurementsToGeoJSON([m], {
      toOutput: (p) => [p[0], p[1], p[2]], up: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, crsName: 'test',
      unitsVerified: true, lonLat: { map: (p) => toLonLat(p), withAltitude: false, altitudeNote: 'n', datumCaveat: null },
    }));
    expect(fc.features[0].geometry.coordinates[0]).toEqual(ringOf(kml([m])));
  });

  it('still withholds a collinear ring', () => {
    const line: Measurement = {
      id: 'c', name: 'collinear', kind: 'area', closed: true,
      points: [[0, 0, 0], [0.25, 0, 0], [0.5, 0, 0], [0.75, 0, 0]],
    };
    const text = kml([line]);
    expect(text).not.toContain('<Polygon>');
    expect(text).toMatch(/no plan area/);
  });

  it('reverses a clockwise ring with each altitude kept on its vertex', () => {
    const cw: Measurement = { id: 'r', name: 'cw', kind: 'area', closed: true, points: SQUARE.slice().reverse() };
    const ring = ringOf(kml([cw], 'EPSG:5773'));
    expect(signedLonLatRingArea(ring.slice(0, 4))).toBeGreaterThan(0);
    const expected = SQUARE.map((p) => toLonLat(p));
    for (const q of ring.slice(0, 4)) {
      const v = expected.find((e) => Math.abs(e[0] - q[0]) < 1e-8 && Math.abs(e[1] - q[1]) < 1e-8);
      expect(v).toBeDefined();
      expect(q[2]).toBe(v![2]);
    }
  });

  it('writes coordinates near zero in plain decimals', () => {
    const near: Measurement = { id: 'z', name: 'z', kind: 'distance', points: [[0, 0, 0], [1, 1, 0]] };
    const input: KmlExportInput = {
      annotations: [], measurements: [near], viewpoints: [], crsName: 'test', unitLabel: 'm', up: [0, 0, 1],
      unitToMetres: 1, verticalUnitToMetres: 1, toLonLat: (p) => [p[0] * 5e-8, p[1] * 5e-7, p[2]], notSurveyGradeNote: 'n',
    };
    const coords = /<LineString>[\s\S]*?<coordinates>([^<]+)<\/coordinates>/.exec(buildKml(input))![1].trim();
    expect(coords).toBe('0,0 0.00000005,0.0000005');
  });
});
