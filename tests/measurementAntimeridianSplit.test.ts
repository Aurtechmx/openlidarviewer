/**
 * Measurement lines across the 180° meridian.
 *
 * A line whose edge crosses ±180° is written as a MultiLineString split at the
 * meridian (RFC 7946 section 3.1.9) in the GeoJSON, and as a MultiGeometry of
 * LineStrings in the KML. The end points at ±180° are interpolated along the
 * short way; the measured values stay as measured. A polygon across the
 * meridian keeps null geometry and its reason.
 */

import { describe, it, expect } from 'vitest';
import {
  measurementsToGeoJSON,
  ANTIMERIDIAN_WITHHELD,
  type MeasurementExportContext,
  type GeoJsonLonLat,
} from '../src/export/measurementExport';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { splitAtAntimeridian, unwrapLongitudes } from '../src/geo/antimeridian';
import type { Measurement, Vec3 } from '../src/render/measure/types';

type Feature = { geometry: { type: string; coordinates: unknown } | null; properties: Record<string, unknown> };

const identity = (p: readonly [number, number, number]): [number, number, number] => [p[0], p[1], p[2]];

function lonLat(withAltitude: boolean, sourceHeights = false): GeoJsonLonLat {
  return {
    map: identity,
    withAltitude,
    altitudeNote: '',
    datumCaveat: null,
    ...(sourceHeights ? { sourceHeights: { verticalDatum: null, unit: 'metre' } } : {}),
  };
}

function features(ms: Measurement[], withAltitude = false, sourceHeights = false): Feature[] {
  const ctx: MeasurementExportContext = {
    toOutput: (p) => [p[0], p[1], p[2]],
    up: [0, 0, 1],
    unitToMetres: 1,
    verticalUnitToMetres: 1,
    unitsVerified: true,
    lonLat: lonLat(withAltitude, sourceHeights),
  };
  return (JSON.parse(measurementsToGeoJSON(ms, ctx)) as { features: Feature[] }).features;
}

const line = (id: string, points: Vec3[], kind: Measurement['kind'] = 'distance'): Measurement =>
  ({ id, kind, name: id, points });

describe('shared antimeridian helpers', () => {
  it('unwraps each step the short way and keeps the first longitude', () => {
    expect(unwrapLongitudes([[179.5, 10, 0], [-179.5, 10, 0], [-178, 11, 0]]))
      .toEqual([[179.5, 10, 0], [180.5, 10, 0], [182, 11, 0]]);
    expect(unwrapLongitudes([[-179.5, 10, 0], [179.5, 10, 0]])).toEqual([[-179.5, 10, 0], [-180.5, 10, 0]]);
    expect(unwrapLongitudes([[10, 1, 0], [20, 2, 0]])).toEqual([[10, 1, 0], [20, 2, 0]]);
  });

  it('the contour splitter splits an unwrapped measurement edge at +180', () => {
    expect(splitAtAntimeridian(unwrapLongitudes([[179.5, 10, 100], [-179.5, 10, 200]]))).toEqual([
      [[179.5, 10, 100], [180, 10, 150]],
      [[-180, 10, 150], [-179.5, 10, 200]],
    ]);
  });
});

describe('measurement GeoJSON: a line across the 180° meridian', () => {
  it('a 2-vertex line from 179.5° to -179.5° at 10°N is a MultiLineString split at 180°', () => {
    const [f] = features([line('t', [[179.5, 10, 0], [-179.5, 10, 0]])]);
    expect(f.geometry).toEqual({
      type: 'MultiLineString',
      coordinates: [[[179.5, 10], [180, 10]], [[-180, 10], [-179.5, 10]]],
    });
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(f.properties.geometry_note).toMatch(/180° meridian/);
    // The measured value is the one taken in the source frame, unchanged.
    expect(f.properties.length_m).toBe(359);
  });

  it('with heights written, the end points at 180° carry interpolated heights', () => {
    const [f] = features([line('t', [[179.5, 10, 100], [-179.5, 10, 200]])], true);
    expect(f.geometry).toEqual({
      type: 'MultiLineString',
      coordinates: [[[179.5, 10, 100], [180, 10, 150]], [[-180, 10, 150], [-179.5, 10, 200]]],
    });
  });

  it('a westward line starts with -180° and continues from +180°', () => {
    const [f] = features([line('t', [[-179.5, 10, 0], [179.5, 10, 0]])]);
    expect(f.geometry).toEqual({
      type: 'MultiLineString',
      coordinates: [[[-179.5, 10], [-180, 10]], [[180, 10], [179.5, 10]]],
    });
  });

  it('a polyline keeps every measured vertex and interpolates latitude at the crossing', () => {
    const [f] = features([line('p', [[178, 0, 0], [179.5, 0, 0], [-179.5, 2, 0], [-178, 2, 0]], 'polyline')]);
    expect(f.geometry).toEqual({
      type: 'MultiLineString',
      coordinates: [[[178, 0], [179.5, 0], [180, 1]], [[-180, 1], [-179.5, 2], [-178, 2]]],
    });
  });

  it('elevations_source lists the measured vertices and the note says the end points are added', () => {
    const [f] = features([line('t', [[179.5, 10, 100], [-179.5, 10, 200]])], false, true);
    expect(f.properties.elevations_source).toEqual([100, 200]);
    expect(f.properties.geometry_note).toMatch(/elevations_source/);
  });

  it('a line that does not cross stays a LineString with no note', () => {
    const [f] = features([line('t', [[179.5, 10, 0], [179.9, 10, 0]])]);
    expect(f.geometry).toEqual({ type: 'LineString', coordinates: [[179.5, 10], [179.9, 10]] });
    expect(f.properties.geometry_note).toBeUndefined();
  });

  it('a line from a vertex on 180° to the west side is one LineString', () => {
    const [f] = features([line('t', [[180, 10, 0], [-179.5, 10, 0]])]);
    expect(f.geometry).toEqual({ type: 'LineString', coordinates: [[-180, 10], [-179.5, 10]] });
    expect(f.properties.geometry_withheld).toBeUndefined();
  });

  it('a polygon across the meridian still has null geometry with the existing reason', () => {
    const area: Measurement = {
      id: 'a', kind: 'area', name: 'a', closed: true,
      points: [[179.99, 10, 0], [-179.99, 10, 0], [-179.99, 10.01, 0], [179.99, 10.01, 0]],
    };
    const [f] = features([area]);
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toBe(ANTIMERIDIAN_WITHHELD);
    expect(f.properties.geometry_note).toBeUndefined();
  });
});

describe('measurement KML: a line across the 180° meridian', () => {
  function kml(ms: Measurement[], over: Partial<KmlExportInput> = {}): string {
    return buildKml({
      annotations: [], measurements: ms, viewpoints: [], crsName: 'WGS 84', unitLabel: 'm', up: [0, 0, 1],
      unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum: null, toLonLat: identity, notSurveyGradeNote: 'Estimates only.',
      ...over,
    });
  }
  const lineStrings = (text: string): string[] =>
    [...text.matchAll(/<LineString>[\s\S]*?<coordinates>([^<]+)<\/coordinates>/g)].map((m) => m[1]);

  it('clamped, the line is a MultiGeometry of two LineStrings split at 180°', () => {
    const text = kml([line('t', [[179.5, 10, 0], [-179.5, 10, 0]])]);
    expect(text).toContain('<MultiGeometry>');
    expect(lineStrings(text)).toEqual(['179.5,10 180,10', '-180,10 -179.5,10']);
    expect(text).toMatch(/180° meridian/);
  });

  it('with absolute altitude, the end points at 180° carry interpolated altitudes', () => {
    const text = kml([line('t', [[179.5, 10, 100], [-179.5, 10, 200]])], { verticalDatum: 'EPSG:5773' });
    expect(lineStrings(text)).toEqual(['179.5,10,100 180,10,150', '-180,10,150 -179.5,10,200']);
  });

  it('a polygon across the meridian still draws no shape', () => {
    const area: Measurement = {
      id: 'a', kind: 'area', name: 'a', closed: true,
      points: [[179.99, 10, 0], [-179.99, 10, 0], [-179.99, 10.01, 0], [179.99, 10.01, 0]],
    };
    const text = kml([area]);
    expect(text).not.toMatch(/<(Polygon|LineString|MultiGeometry)>/);
    expect(text).toMatch(/crosses the 180° meridian/);
  });
});
