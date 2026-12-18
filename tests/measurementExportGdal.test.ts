/**
 * Measurement CSV, GeoJSON and site KML written through the app's export
 * actions in four published frames (tests/fixtures/measurement-export), then
 * read back by check.py with GDAL's LIBKML driver and pyproj:
 *
 *   - a 100 to 200 ftUS height labels its value in the unit it is written in;
 *   - a height in a degree frame writes no horizontal_m, or a geodesic one;
 *   - site KML area and volume polygons keep their altitude mode in GDAL;
 *   - an area across the 180° meridian reads back as a valid MultiPolygon of
 *     two parts, from the GeoJSON and the KML;
 *   - an area round the North Pole reads back as a valid Polygon closed along
 *     180° and 90°N, from the GeoJSON and the KML.
 *
 * GDAL, LIBKML and pyproj are required: a missing one fails this file.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { crsFromWkt } from '../src/io/crs';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { measureUnitFrameOf } from '../src/app/measurementExportFrame';
import { exportSiteKml } from '../src/app/kmlActions';
import { exportMeasurementsFile } from '../src/app/measurementExportActions';
import { resolveExportDigests } from '../src/export/exportDigests';
import * as kml from '../src/export/kmlExport';
import * as measurement from '../src/export/measurementExport';
import { GDAL_PYTHON, requireGdalTools } from './helpers/requireGdal';

const HAVE = requireGdalTools(['gdalinfo', 'python3 osgeo.gdal + numpy', 'python3 pyproj', 'GDAL LIBKML driver']);
const FIXTURES = resolve(__dirname, 'fixtures/measurement-export');
const out = mkdtempSync(join(tmpdir(), 'olv-measure-export-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

type Vec3 = [number, number, number];
const up: Vec3 = [0, 0, 1];
const stop = (message: string): never => { throw new Error(message); };

async function writeExports(name: string): Promise<void> {
  const wkt = readFileSync(join(FIXTURES, `${name}.wkt`), 'utf8');
  const crs = resolvedFromCrsInfo(crsFromWkt(wkt), 'las-vlr');
  if (!crs) throw new Error(`${name}.wkt did not resolve to a CRS`);
  const spatial = spatialContextFrom(crs);
  const frame = measureUnitFrameOf(spatial);
  const geographic = spatial.isGeographic;
  const geo = { origin: geographic ? [-110, 32, 100] : [500000, 3500000, 100], crs, crsName: crs.name, name };
  const square: Vec3[] = [[0, 0, 20], [10, 0, 20], [10, 10, 20], [0, 10, 20]];
  const measurements = geographic
    ? [{ id: 'H', name: 'Height', kind: 'height', points: [[0, 0, 0], [0.001, 0, 100]] }]
    : [{ id: 'L', name: 'Line', kind: 'polyline', points: square.slice(0, 2) },
      { id: 'A', name: 'Area', kind: 'area', closed: true, points: square },
      { id: 'V', name: 'Volume', kind: 'volume', closed: true, points: square }];
  const deps = {
    geo: () => geo, hasViewer: () => true, upAxis: () => 'z', worldUp: () => up,
    measurements: () => measurements, annotations: () => [], viewpoints: () => [],
    crsCurrent: () => crs, isGeographic: () => geographic, unitToMetres: () => frame.unitToMetres,
    scanExtent: () => null, scanHullPositions: () => null, baseName: (n: string) => n,
    setError: stop, refuse: stop, notify: () => {},
    activeClassificationEpoch: () => 0, appVersion: '0.7.2-alpha.1', now: () => '2026-12-11T00:00:00Z',
    measure: { ...frame, getMeasurements: () => measurements, worldUp: up, geographicCrs: frame.geographic },
    downloadText: (filename: string, text: string) => writeFileSync(join(out, filename), text),
    loadKmlExport: async () => ({ ...kml, resolveExportDigests }),
    loadMeasurementExport: async () => measurement,
  };
  // The action dependency types are wide; this fixture supplies what they read.
  await exportSiteKml(deps as never);
  if (geographic) {
    await exportMeasurementsFile('csv', deps as never);
    await exportMeasurementsFile('geojson', deps as never);
  }
}

describe.skipIf(!HAVE)('measurement exports read back with GDAL LIBKML and pyproj', () => {
  it('check.py passes on the CSV, GeoJSON and site KML of all four frames', async () => {
    for (const name of ['feet', 'metres', 'egm96', 'navd88']) await writeExports(name);
    const run = spawnSync(GDAL_PYTHON, ['-I', join(FIXTURES, 'check.py'), out], { encoding: 'utf8' });
    expect(run.stdout, run.stderr).toContain('Failed assertions: 0');
    expect(run.stdout).not.toMatch(/^FAIL /m);
    expect(run.status).toBe(0);
  }, 60_000);

  it('an area across the 180° meridian reads back as two valid polygons covering it', () => {
    const square: Vec3[] = [[179.9, 10, 0], [-179.9, 10, 0], [-179.9, 10.2, 0], [179.9, 10.2, 0]];
    const ms = [{ id: 'A', name: 'Area', kind: 'area', closed: true, points: square }] as never;
    const map = (p: readonly number[]): Vec3 => [p[0], p[1], p[2]];
    writeFileSync(join(out, 'am.geojson'), measurement.measurementsToGeoJSON(ms, {
      toOutput: map, up, unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
      lonLat: { map, withAltitude: false, altitudeNote: '', datumCaveat: null },
    }));
    writeFileSync(join(out, 'am.kml'), kml.buildKml({
      annotations: [], measurements: ms, viewpoints: [], crsName: 'WGS 84', unitLabel: 'm', up,
      unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum: null, toLonLat: map, notSurveyGradeNote: '',
    }));
    const script = [
      'import sys', 'from osgeo import ogr', 'ogr.UseExceptions()',
      'for name in ("am.geojson", "am.kml"):',
      '    ds = ogr.Open(sys.argv[1] + "/" + name)',  // kept open while its layer is read
      '    f = ds.GetLayer(0).GetNextFeature()',
      '    g = f.GetGeometryRef()',
      '    parts = [g.GetGeometryRef(i) for i in range(g.GetGeometryCount())]',
      '    print(name, g.GetGeometryName(), g.IsValid(), len(parts), "%.12f" % sum(p.GetArea() for p in parts), g.GetEnvelope())',
    ].join('\n');
    const run = spawnSync(GDAL_PYTHON, ['-I', '-c', script, out], { encoding: 'utf8' });
    expect(run.stdout.trim().split('\n'), run.stderr).toEqual([
      'am.geojson MULTIPOLYGON True 2 0.040000000000 (-180.0, 180.0, 10.0, 10.2)',
      'am.kml MULTIPOLYGON True 2 0.040000000000 (-180.0, 180.0, 10.0, 10.2)',
    ]);
  });

  it('an area round the North Pole reads back as one valid polygon closed along 180° and 90°N', () => {
    const square: Vec3[] = [[1, 1, 0], [-1, 1, 0], [-1, -1, 0], [1, -1, 0]];
    const ms = [{ id: 'P', name: 'Pole', kind: 'area', closed: true, points: square }] as never;
    // Local x/y round the pole, longitude by bearing.
    const polar = (p: readonly number[]): Vec3 => [(Math.atan2(p[1], p[0]) * 180) / Math.PI, 90 - Math.hypot(p[0], p[1]), p[2]];
    writeFileSync(join(out, 'pole.geojson'), measurement.measurementsToGeoJSON(ms, {
      toOutput: (p) => [p[0], p[1], p[2]], up, unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
      lonLat: { map: polar, withAltitude: false, altitudeNote: '', datumCaveat: null },
    }));
    writeFileSync(join(out, 'pole.kml'), kml.buildKml({
      annotations: [], measurements: ms, viewpoints: [], crsName: 'WGS 84', unitLabel: 'm', up,
      unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum: null, toLonLat: polar, notSurveyGradeNote: '',
    }));
    const script = [
      'import sys', 'from osgeo import ogr', 'ogr.UseExceptions()',
      'for name in ("pole.geojson", "pole.kml"):',
      '    ds = ogr.Open(sys.argv[1] + "/" + name)',  // kept open while its layer is read
      '    f = ds.GetLayer(0).GetNextFeature()',
      '    g = f.GetGeometryRef()',
      '    r = g.GetGeometryRef(0)',
      '    pts = [r.GetPoint_2D(i) for i in range(r.GetPointCount())]',
      '    print(name, g.GetGeometryName(), g.IsValid(), (180.0, 90.0) in pts, (-180.0, 90.0) in pts, "%.7f" % g.GetArea(), g.GetEnvelope())',
    ].join('\n');
    const run = spawnSync(GDAL_PYTHON, ['-I', '-c', script, out], { encoding: 'utf8' });
    expect(run.stdout.trim().split('\n'), run.stderr).toEqual([
      'pole.geojson POLYGON True True True 509.1168816 (-180.0, 180.0, 88.58578644, 90.0)',
      'pole.kml POLYGON True True True 509.1168816 (-180.0, 180.0, 88.58578644, 90.0)',
    ]);
  });
});
