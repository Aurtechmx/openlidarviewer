/**
 * Measurement exports keep values and key names in step.
 *
 * - With the scale unverified, a `_source` key holds the source's own value.
 *   A 100 to 200 US survey foot height wrote vertical_source = 30.48 (metres
 *   under a source-unit name); it now writes 100.
 * - In a degree frame a height keeps its vertical change and writes no
 *   horizontal_m, which was 0.001 (degrees read as metres).
 */
import { describe, expect, it } from 'vitest';
import type { Measurement, MeasurementKind, Vec3 } from '../src/render/measure/types';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { IDENTITY_LONLAT } from './helpers/geoJsonLonLat';

const UP: Vec3 = [0, 0, 1];
const FT_US = 1200 / 3937;
const mk = (id: string, kind: MeasurementKind, points: Vec3[]): Measurement => ({ id, kind, name: id, points } as Measurement);

function csvRows(text: string): Record<string, string>[] {
  const [head, ...rows] = text.split('\n').filter(Boolean);
  const cols = head.split(',');
  return rows.map((r) => Object.fromEntries(r.split(',').map((c, i) => [cols[i], c])));
}

const FT_CTX: MeasurementExportContext = {
  toOutput: (p) => [p[0], p[1], p[2]], lonLat: IDENTITY_LONLAT, up: UP,
  unitToMetres: FT_US, verticalUnitToMetres: FT_US, crsName: 'local feet', unitsVerified: false,
};

describe('unverified scale: _source keys hold source values', () => {
  const height = mk('h', 'height', [[0, 0, 100], [0, 0, 200]]);
  const slope = mk('s', 'slope', [[0, 0, 100], [30, 40, 200]]);
  const dist = mk('d', 'distance', [[0, 0, 0], [30, 40, 0]]);

  it('CSV: a 100 to 200 ft height is 100 source units, not 30.48', () => {
    const [h, s, d] = csvRows(measurementsToCsv([height, slope, dist], FT_CTX));
    expect(Number(h.vertical_source)).toBe(100);
    expect(Number(s.rise_source)).toBe(100);
    expect(Number(s.run_source)).toBe(50);
    expect(Number(d.length_source)).toBe(50);
  });

  it('GeoJSON: the same values under the same keys', () => {
    const fc = JSON.parse(measurementsToGeoJSON([height, slope], FT_CTX));
    expect(fc.features[0].properties.vertical_source).toBe(100);
    expect(fc.features[1].properties.rise_source).toBe(100);
  });

  it('a verified scale still converts to metres', () => {
    const [h] = csvRows(measurementsToCsv([height], { ...FT_CTX, unitsVerified: true }));
    expect(Number(h.vertical_m)).toBeCloseTo(30.48, 2);
  });
});

describe('degree frame: a height keeps its vertical figure only', () => {
  const height = mk('h', 'height', [[-75.0, 41.0, 100], [-74.999, 41.0, 112]]);
  const DEG: MeasurementExportContext = {
    toOutput: (p) => [p[0], p[1], p[2]], lonLat: IDENTITY_LONLAT, up: UP,
    unitToMetres: 1, verticalUnitToMetres: 1, crsName: 'WGS 84', geographic: true, unitsVerified: true,
  };

  it('CSV writes vertical_m and leaves horizontal_m empty', () => {
    const [h] = csvRows(measurementsToCsv([height], DEG));
    expect(Number(h.vertical_m)).toBe(12);
    expect(h.horizontal_m).toBe('');
  });

  it('site KML writes the vertical change and no horizontal_m', () => {
    const input: KmlExportInput = {
      annotations: [], measurements: [height], viewpoints: [], crsName: 'WGS 84', unitLabel: 'm', up: UP,
      unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum: null, geographic: true,
      toLonLat: (p) => [p[0], p[1], p[2]], notSurveyGradeNote: 'Estimates only.',
    };
    const kml = buildKml(input);
    expect(kml).toMatch(/vertical_m=12\b/);
    expect(kml).not.toMatch(/horizontal_m=/);
  });
});
