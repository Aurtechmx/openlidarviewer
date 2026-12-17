/**
 * A vertical line written with heights is a valid 3D LineString: its two
 * positions share lon/lat and differ in height. Without heights it is written
 * as a Point at its one lon/lat, and identical 3D positions are withheld.
 */
import { describe, it, expect } from 'vitest';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import { measurementsToGeoJSON, collapsedGeometryReason, type MeasurementExportContext } from '../src/export/measurementExport';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Measurement, Vec3 } from '../src/render/measure/types';

const WGS84_3D: ResolvedCrs = {
  kind: 'geographic', name: 'WGS 84 (3D)', epsg: 4979, linearUnit: 'unknown', linearUnitToMetres: Number.NaN,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};
const WGS84_2D: ResolvedCrs = { ...WGS84_3D, name: 'WGS 84', epsg: 4326 };
const ORIGIN: Vec3 = [-110.95, 32.22, 100];

function ctxFor(crs: ResolvedCrs): MeasurementExportContext {
  const placement = geoJsonLonLat({ origin: ORIGIN, crsName: crs.name, name: 'survey.las', crs }, 'z');
  if ('refused' in placement) throw new Error(placement.refused);
  return {
    toOutput: (p) => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]],
    up: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true, crsName: crs.name,
    lonLat: placement.lonLat, geographic: true,
  };
}

const VERTICAL: Vec3[] = [[0, 0, 0], [0, 0, 12.5]];

describe('3D GeoJSON keeps vertical lines', () => {
  it('writes the 12.5 m vertical segment as a LineString Z on an EPSG:4979 survey', () => {
    for (const kind of ['height', 'distance', 'polyline'] as const) {
      const m: Measurement = { id: kind, name: kind, kind, points: VERTICAL };
      const f = JSON.parse(measurementsToGeoJSON([m], ctxFor(WGS84_3D))).features[0];
      expect(f.geometry).not.toBeNull();
      expect(f.geometry.type).toBe('LineString');
      expect(f.geometry.coordinates).toEqual([[-110.95, 32.22, 100], [-110.95, 32.22, 112.5]]);
      expect(f.properties.geometry_withheld).toBeUndefined();
    }
  });

  it('still writes a sloped line with both 3D positions', () => {
    const m: Measurement = { id: 's', name: 's', kind: 'distance', points: [[0, 0, 0], [0.0001, 0.0001, 5]] };
    const f = JSON.parse(measurementsToGeoJSON([m], ctxFor(WGS84_3D))).features[0];
    expect(f.geometry.coordinates).toEqual([[-110.95, 32.22, 100], [-110.9499, 32.2201, 105]]);
  });

  it('writes the vertical segment as a Point when positions are 2D', () => {
    const m: Measurement = { id: 'v', name: 'v', kind: 'height', points: VERTICAL };
    const f = JSON.parse(measurementsToGeoJSON([m], ctxFor(WGS84_2D))).features[0];
    expect(f.geometry).toEqual({ type: 'Point', coordinates: [-110.95, 32.22] });
    expect(f.properties.geometry_withheld).toBeUndefined();
  });

  it('withholds identical 3D positions', () => {
    const m: Measurement = { id: 'p', name: 'p', kind: 'distance', points: [[0, 0, 0], [0, 0, 0.00001]] };
    const f = JSON.parse(measurementsToGeoJSON([m], ctxFor(WGS84_3D))).features[0];
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toMatch(/single position/);
  });

  it('compares every written ordinate for lines and only lon/lat for 2D lines', () => {
    expect(collapsedGeometryReason('LineString', [[1, 2, 3], [1, 2, 3]])).toMatch(/single position/);
    expect(collapsedGeometryReason('LineString', [[1, 2, 3], [1, 2, 4]])).toBeNull();
    expect(collapsedGeometryReason('LineString', [[1, 2], [1, 2]])).toMatch(/single longitude\/latitude/);
    expect(collapsedGeometryReason('LineString', [[1, 2], [1, 2.00000001]])).toBeNull();
  });

  it('keeps a vertical wall withheld as a Polygon with heights written', () => {
    const wall: Measurement = { id: 'w', name: 'w', kind: 'area', closed: true, points: [[0, 0, 0], [0.0001, 0, 0], [0.0001, 0, 5], [0, 0, 5]] };
    const f = JSON.parse(measurementsToGeoJSON([wall], ctxFor(WGS84_3D))).features[0];
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toMatch(/no plan area/);
  });
});
