/**
 * utmAcross180Exports.test.ts: the longitude and latitude exports of scans kept
 * in UTM zones 1 and 60, which meet at 180 degrees. A place on the far side has a
 * longitude inside -180 to 180, and a line or area over 180 is split there.
 * Positions are from PROJ 9.8.1, cs2cs from each code to EPSG:4326.
 */
import { describe, expect, it } from 'vitest';
import { drawnSearchAreas } from '../src/app/drawnSearchAreas';
import { exportScanFootprintKml, exportSiteKml, scanFootprintStatus, siteKmlStatus, type KmlActionDeps } from '../src/app/kmlActions';
import { exportMeasurementsFile, measurementGeoJsonStatus, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Measurement, Vec3 } from '../src/render/measure/types';

const utm = (epsg: number): ResolvedCrs => ({
  kind: 'projected', name: `EPSG:${epsg}`, epsg, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false,
});
type Place = readonly [epsg: number, x: number, y: number, lon: number, lat: number];
const SUVA: Place = [32701, 17_235, 7_988_335, 178.439998866, -18.140001486];
const LAKEBA: Place = [32760, 944_390, 7_980_375, -178.800007372, -18.220001065];
const PROVIDENIYA: Place = [32660, 969_249, 7_180_024, -173.230016246, 64.419998592];
/** The UTM point 0.0005 degrees west of 180, by zone. */
const CROSSING = [
  ['EPSG:32760, Taveuni', 32760, 819_651.69, 8_134_611.66],
  ['EPSG:32701, Taveuni', 32701, 180_241.66, 8_134_610.04],
  ['EPSG:32601, the Bering Sea', 32601, 332_677.309, 6_655_206.749],
] as const;

const line = (points: Vec3[]): Measurement => ({ id: 'd', kind: 'distance', name: 'Distance 1', points }) as Measurement;
const area = (points: Vec3[]): Measurement => ({ id: 'a', kind: 'area', name: 'Pad', closed: true, points }) as Measurement;
const SQUARE: Vec3[] = [[0, 0, 0], [40, 0, 0], [40, 40, 0], [0, 40, 0]];

/** Every export of a scan at `origin`, with the files and messages it gives. */
function scan(epsg: number, origin: readonly [number, number, number], measurements: readonly Measurement[] = []) {
  const files: string[] = [];
  const messages: string[] = [];
  const downloadText = (_name: string, text: string): void => { files.push(text); };
  const baseName = (n: string): string => n.replace(/\.[^.]+$/, '');
  const geo = () => ({ origin, crsName: `EPSG:${epsg}`, name: 'scan.las', crs: utm(epsg) });
  const kml = {
    hasViewer: () => true, geo, crsCurrent: () => utm(epsg), upAxis: () => 'z',
    annotations: () => [{ id: 'n', title: 'Note 1', type: 'note', createdAt: 0, updatedAt: 0, localPosition: { x: 0, y: 0, z: 0 } }],
    measurements: () => measurements, viewpoints: () => [], worldUp: () => [0, 0, 1], unitToMetres: () => 1, layerCount: () => 1,
    scanExtent: () => ({ extent: { minX: 0, minY: 0, maxX: 40, maxY: 40 }, basis: 'the resident points', upAxis: 'z' }),
    scanHullPositions: () => null, baseName, downloadText, setError: (m: string) => { messages.push(m); }, onDrawnFrame: () => () => {},
    loadKmlExport: () => import('../src/export/kmlExport'),
  } as unknown as KmlActionDeps;
  const geojson = {
    measure: { getMeasurements: () => measurements, worldUp: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true },
    geo, upAxis: () => 'z', baseName, downloadText, refuse: (m: string) => { messages.push(m); },
    loadMeasurementExport: () => import('../src/export/measurementExport'), loadMeasurementReport: () => import('../src/export/measurementReport'),
    activeClassificationEpoch: () => 0, appVersion: 'test', now: () => '2026-01-01T00:00:00Z',
  } as unknown as MeasurementExportActionDeps;
  return { kml, geojson, files, messages };
}

describe.each([['Suva in zone 1S', SUVA], ['Lakeba in zone 60S', LAKEBA], ['Provideniya in zone 60N', PROVIDENIYA]] as const)('%s', (_name, [epsg, x, y, lon, lat]) => {
  const open = (measurements: readonly Measurement[] = []) => scan(epsg, [x, y, 0], measurements);

  it('writes the note and the scan area at the place', async () => {
    const s = open();
    expect([siteKmlStatus(s.kml), scanFootprintStatus(s.kml)]).toEqual([{ ready: true, reason: '' }, { ready: true, reason: '' }]);
    await exportSiteKml(s.kml);
    await exportScanFootprintKml(s.kml);
    expect(s.messages).toEqual([]);
    expect(s.files).toHaveLength(2);
    for (const text of s.files) {
      const [first] = /<coordinates>\s*([^<\s]+)/.exec(text)!.slice(1).map((t) => t.split(',').map(Number));
      expect(first![0]).toBeCloseTo(lon, 6);
      expect(first![1]).toBeCloseTo(lat, 6);
    }
  });

  it('writes the measurement GeoJSON at the place, and has the drawn area to search for', async () => {
    const s = open([area(SQUARE)]);
    expect(measurementGeoJsonStatus(s.geojson)).toEqual({ ready: true, reason: '' });
    await exportMeasurementsFile('geojson', s.geojson);
    expect(s.messages).toEqual([]);
    const [at] = JSON.parse(s.files[0]!).features[0].geometry.coordinates[0] as number[][];
    expect(at![0]).toBeCloseTo(lon, 6);
    expect(at![1]).toBeCloseTo(lat, 6);
    const drawn = drawnSearchAreas(s.kml as never);
    expect(drawn.refusals).toEqual([]);
    expect(drawn.areas[0]!.bbox[0]).toBeCloseTo(lon, 4);
  });
});

describe.each(CROSSING)('a scan over 180 degrees in %s', (_name, epsg, x, y) => {
  const across: Vec3[] = [[-300, 0, 0], [500, 1, 0]];
  const over180 = (lons: readonly number[]): void => {
    expect(Math.max(...lons)).toBe(180);
    expect(Math.min(...lons)).toBe(-180);
    for (const l of lons) expect(180 - Math.abs(l)).toBeLessThan(0.02);
  };

  it('splits a distance at 180 in the GeoJSON and in the site KML', async () => {
    const s = scan(epsg, [x, y, 0], [line(across)]);
    await exportMeasurementsFile('geojson', s.geojson);
    await exportSiteKml(s.kml);
    expect(s.messages).toEqual([]);
    const { type, coordinates } = JSON.parse(s.files[0]!).features[0].geometry as { type: string; coordinates: number[][][] };
    expect([type, coordinates.length]).toEqual(['MultiLineString', 2]);
    over180(coordinates.flat().map((p) => p[0]!));
    const strings = [...s.files[1]!.matchAll(/<LineString>[\s\S]*?<coordinates>([^<]+)</g)].map((m) => m[1]!.trim().split(/\s+/).map((t) => Number(t.split(',')[0])));
    expect(strings).toHaveLength(2);
    over180(strings.flat());
  });

  it('splits an area at 180, and gives the reason where one is not split', async () => {
    const ring: Vec3[] = [[-300, 0, 0], [500, 0, 0], [500, 300, 0], [-300, 300, 0]];
    const s = scan(epsg, [x, y, 0], [area(ring)]);
    await exportMeasurementsFile('geojson', s.geojson);
    expect(s.messages).toEqual([]);
    const { type, coordinates } = JSON.parse(s.files[0]!).features[0].geometry as { type: string; coordinates: number[][][][] };
    expect([type, coordinates.length]).toEqual(['MultiPolygon', 2]);
    over180(coordinates.flat(2).map((p) => p[0]!));
    const drawn = drawnSearchAreas(s.kml as never);
    expect(drawn.areas).toEqual([]);
    expect(drawn.refusals.map((r) => r.refusal).join(' ')).toMatch(/crosses 180 degrees of longitude/);
  });
});
