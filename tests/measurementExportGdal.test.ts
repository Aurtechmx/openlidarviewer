/**
 * Measurement CSV, GeoJSON and site KML written through the app's export
 * actions in four published frames (tests/fixtures/measurement-export), then
 * read back by check.py with GDAL's LIBKML driver and pyproj:
 *
 *   - a 100 to 200 ftUS height labels its value in the unit it is written in;
 *   - a height in a degree frame writes no horizontal_m, or a geodesic one;
 *   - site KML area and volume polygons keep their altitude mode in GDAL.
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
});
