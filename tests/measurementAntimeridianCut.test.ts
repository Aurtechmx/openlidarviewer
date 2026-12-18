/**
 * An area whose boundary crosses the 180° meridian by less than the written
 * precision is written as one polygon cut there, and says so: the GeoJSON
 * feature carries a geometry_note and the KML placemark the same text.
 */
import { describe, it, expect } from 'vitest';
import { measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { buildKml } from '../src/export/kmlExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';

type Feature = { geometry: { type: string; coordinates: number[][][] } | null; properties: Record<string, unknown> };
const identity = (p: readonly [number, number, number]): [number, number, number] => [p[0], p[1], p[2]];

// 179.9° east to 1e-9° past 180°, 10°N to 10.2°N: the part east of 180° rounds away.
const SLIVER: Vec3[] = [[179.9, 10, 0], [-179.999999999, 10, 0], [-179.999999999, 10.2, 0], [179.9, 10.2, 0]];
const ring = (points: Vec3[]): Measurement => ({ id: 'a', kind: 'area', name: 'a', closed: true, points });

function feature(sourceHeights = false): Feature {
  const ctx: MeasurementExportContext = {
    toOutput: (p) => [p[0], p[1], p[2]], up: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
    lonLat: { map: identity, withAltitude: false, altitudeNote: '', datumCaveat: null, ...(sourceHeights ? { sourceHeights: { verticalDatum: null, unit: 'metre' } } : {}) },
  };
  return (JSON.parse(measurementsToGeoJSON([ring(SLIVER)], ctx)) as { features: Feature[] }).features[0]!;
}

describe('an area across 180° that keeps one part once written', () => {
  it('GeoJSON writes one polygon with a note that it crosses 180° and may leave a part out', () => {
    const f = feature();
    expect(f.geometry!.type).toBe('Polygon');
    expect(f.geometry!.coordinates[0]!.every((q) => q[0] > 0)).toBe(true);
    expect(f.properties.geometry_note).toMatch(/crosses the 180° meridian.*one polygon cut there.*narrower than the written precision is left out/s);
  });

  it('with source heights, the note says elevations_source lists the measured vertices only', () => {
    expect(feature(true).properties.geometry_note).toMatch(/one polygon cut there.*elevations_source lists the measured vertices only/s);
  });

  it('KML states the same note', () => {
    const text = buildKml({
      annotations: [], measurements: [ring(SLIVER)], viewpoints: [], crsName: 'WGS 84', unitLabel: 'm', up: [0, 0, 1], unitToMetres: 1,
      verticalUnitToMetres: 1, verticalDatum: null, toLonLat: identity, notSurveyGradeNote: 'Estimates only.',
    });
    expect(text).toContain('<Polygon>');
    expect(text).not.toContain('<MultiGeometry>');
    expect(text).toMatch(/one polygon cut there/);
  });
});
