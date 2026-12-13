/**
 * The Measurements GeoJSON button reads its ready state by the steps the
 * export runs at click time. With several scans open the file is written in
 * the frame of the scan the measurements were taken on, so the active scan's
 * CRS must not grey out (or enable) the button on its own. A Y-up frame is
 * refused by the export, so the button says so before the click.
 */

import { describe, it, expect } from 'vitest';
import { exportMeasurementsFile, measurementGeoJsonStatus, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import { measurementGeoJsonButton } from '../src/export/exportScanIdentity';
import * as serializers from '../src/export/measurementExport';
import { geoContextForCloud } from '../src/app/reportExport';
import { CrsService } from '../src/geo/CrsService';
import { LONLAT_UNSUPPORTED_CRS, resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { CrsInfo } from '../src/io/crs';
import type { Measurement } from '../src/render/measure/types';
import type { PointCloud } from '../src/model/PointCloud';
import type { SpatialUpAxis } from '../src/geo/SpatialContext';

const UTM12: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false };
// NAD83 / California zone 5 (ftUS): the lon/lat resolver has no definition for it.
const CA5: CrsInfo = { source: 'wkt', name: 'NAD83 / California zone 5 (ftUS)', epsg: 2229, linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937, isGeographic: false };

interface Scan { id: string; stable: string; file: string; crs: CrsInfo }
const U: Scan = { id: 'u', stable: 'layer-u', file: 'utm.las', crs: UTM12 };
const F: Scan = { id: 'f', stable: 'layer-f', file: 'ca5.las', crs: CA5 };

function world(scans: readonly Scan[], active: string, upAxis: SpatialUpAxis = 'z') {
  const svc = new CrsService({ get: () => undefined, set: () => undefined, clear: () => undefined });
  const byId = new Map(scans.map((s) => [s.id, s]));
  const clouds = new Map(scans.map((s) => [s.id, {
    name: s.file, sourceOrigin: [500_000, 4_000_000, 0] as [number, number, number], pointCount: 10, metadata: { crs: s.crs }, sourceFormat: 'las',
  } as unknown as PointCloud]));
  const a = byId.get(active)!;
  svc.resolveForScan({ name: a.file, detected: a.crs, source: 'las-vlr' });
  const files: string[] = [];
  const refusals: string[] = [];
  const dist = (id: string, s: Scan): Measurement => ({ id, name: `Distance ${id}`, kind: 'distance', points: [[0, 0, 0], [10, 0, 0]], pickLayers: [s.stable], owner: { layerId: s.stable, frame: 'project' } });
  const make = (ms: Measurement[]): MeasurementExportActionDeps => ({
    measure: {
      getMeasurements: () => ms, worldUp: [0, 0, 1], unitToMetres: svc.context().linearUnitToMetres, verticalUnitToMetres: svc.context().linearUnitToMetres,
      crsKnown: svc.context().linearUnitKnown, geographicCrs: svc.context().isGeographic,
    },
    geo: () => geoContextForCloud(clouds.get(active)!, svc.current()),
    upAxis: () => upAxis,
    layers: {
      stableIdFor: (id) => byId.get(id)?.stable ?? null,
      view: { clouds: () => scans.map((s) => s.id), getCloud: (id) => clouds.get(id) as never, layerProjectOffset: () => null },
    },
    frameSource: {
      activeId: () => active,
      activeGeo: () => geoContextForCloud(clouds.get(active)!, svc.current()),
      activeUpAxis: () => upAxis,
      cloud: (id) => clouds.get(id),
      classificationEpoch: () => 0,
      crs: svc,
    },
    refuse: (m) => refusals.push(m),
    baseName: (n) => n.replace(/\.[^.]+$/, ''),
    downloadText: (name) => files.push(name),
    loadMeasurementExport: async () => ({ ...serializers, resolveExportDigests: async () => ({ sourceSha256: null, sourceSha256Note: 'none', crsOrigin: null } as never) }),
    loadMeasurementReport: async () => ({}) as never,
    activeClassificationEpoch: () => 0,
    appVersion: 'test',
    notify: () => undefined,
    now: () => '2026-12-09T00:00:00Z',
  });
  return { make, dist, files, refusals };
}

describe('Measurements GeoJSON button status follows the export', () => {
  it('is ready when the active scan is EPSG:2229 and the measurements are on the loaded UTM scan', async () => {
    const w = world([U, F], 'f');
    const deps = w.make([w.dist('m', U)]);
    // The active scan's CRS alone would refuse (the earlier button state).
    expect(resolveLocalToLonLat(deps.geo().crs ?? null, deps.geo().origin).ok).toBe(false);
    expect(measurementGeoJsonStatus(deps)).toEqual({ ready: true, reason: '' });
    await exportMeasurementsFile('geojson', deps);
    expect(w.refusals).toEqual([]);
    expect(w.files).toEqual(['utm-measurements.geojson']);
  });

  it('gives the lon/lat reason when the active scan is UTM and the measurements are on the EPSG:2229 scan', async () => {
    const w = world([U, F], 'u');
    const deps = w.make([w.dist('m', F)]);
    expect(measurementGeoJsonStatus(deps)).toEqual({ ready: false, reason: LONLAT_UNSUPPORTED_CRS });
    await exportMeasurementsFile('geojson', deps);
    expect(w.files).toEqual([]);
    expect(w.refusals[0]).toContain(LONLAT_UNSUPPORTED_CRS);
  });

  it('gives the up-axis reason for a Y-up scan, which the export refuses', async () => {
    const w = world([U], 'u', 'y');
    const deps = w.make([w.dist('m', U)]);
    const s = measurementGeoJsonStatus(deps);
    expect(s.ready).toBe(false);
    await exportMeasurementsFile('geojson', deps);
    expect(w.files).toEqual([]);
    expect(w.refusals[0]).toContain(s.reason);
  });

  it('is ready for one UTM scan, and with no measurements', () => {
    const w = world([U], 'u');
    expect(measurementGeoJsonStatus(w.make([w.dist('m', U)]))).toEqual({ ready: true, reason: '' });
    expect(measurementGeoJsonStatus(w.make([]))).toEqual({ ready: true, reason: '' });
  });

  it('does not show a refusal toast while reading the status', () => {
    const w = world([U, F], 'u');
    // A measurement naming a scan that is no longer open: the export refuses for CSV too.
    const gone: Measurement = { ...w.dist('m', U), pickLayers: ['layer-gone'], owner: { layerId: 'layer-gone', frame: 'project' } };
    expect(measurementGeoJsonStatus(w.make([gone]))).toEqual({ ready: true, reason: '' });
    expect(w.refusals).toEqual([]);
  });

  it('counts as ready until the lazy check has loaded, then redraws and uses it', async () => {
    const w = world([U, F], 'u');
    const deps = w.make([w.dist('m', F)]);
    let redraws = 0;
    const read = measurementGeoJsonButton(async () => ({ measurementGeoJsonStatus }), () => redraws++);
    expect(read(null)).toEqual({ ready: true, reason: '' });
    expect(read(deps)).toEqual({ ready: true, reason: '' });
    await Promise.resolve();
    await Promise.resolve();
    expect(redraws).toBe(1);
    expect(read(deps)).toEqual({ ready: false, reason: LONLAT_UNSUPPORTED_CRS });
  });
});
