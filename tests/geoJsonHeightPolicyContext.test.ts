/**
 * The GeoJSON height rule reads the shared spatial context for the vertical
 * reference. A height is written only for WGS 84 ellipsoidal heights in metres
 * on an upward axis, with the horizontal datum unchanged.
 */

import { describe, it, expect } from 'vitest';
import { geoJsonHeightPolicy } from '../src/app/measurementExportActions';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

const UTM12: ResolvedCrs = {
  kind: 'projected',
  name: 'WGS 84 / UTM zone 12N',
  epsg: 32612,
  linearUnit: 'metre',
  linearUnitToMetres: 1,
  source: 'las-vlr',
  confidence: 'high',
  userConfirmed: false,
};

const GEOGRAPHIC = (epsg: number, extra: Partial<ResolvedCrs> = {}): ResolvedCrs => ({
  kind: 'geographic',
  name: epsg === 4979 ? 'WGS 84 (3D)' : 'WGS 84',
  epsg,
  linearUnit: 'unknown',
  linearUnitToMetres: Number.NaN,
  source: 'las-vlr',
  confidence: 'high',
  userConfirmed: false,
  ...extra,
});

const WKT_3D = (heightAxis: string): string =>
  'GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563]],'
  + 'CS[ellipsoidal,3],'
  + 'AXIS["latitude",north,ANGLEUNIT["degree",0.0174532925199433]],'
  + 'AXIS["longitude",east,ANGLEUNIT["degree",0.0174532925199433]],'
  + `${heightAxis}]`;

describe('GeoJSON height policy from the shared spatial context', () => {
  it('writes heights for an explicit EPSG:4979 vertical CRS in metres', () => {
    const p = geoJsonHeightPolicy({ ...UTM12, verticalEpsg: 4979, verticalUnitToMetres: 1 }, null);
    expect(p.withAltitude).toBe(true);
    expect(p.sourceHeights.verticalDatum).toBe('EPSG:4979');
    expect(p.sourceHeights.unit).toMatch(/m/);
  });

  it('writes heights for the 3D geographic EPSG:4979 CRS itself', () => {
    const p = geoJsonHeightPolicy(GEOGRAPHIC(4979), null);
    expect(p.withAltitude).toBe(true);
    expect(p.sourceHeights.verticalDatum).toBe('EPSG:4979');
  });

  it('writes heights for EPSG:4979 with a stated upward metre axis', () => {
    const wkt = WKT_3D('AXIS["ellipsoidal height (h)",up,LENGTHUNIT["metre",1]]');
    expect(geoJsonHeightPolicy(GEOGRAPHIC(4979, { wkt }), null).withAltitude).toBe(true);
  });

  it('writes 2D positions for EPSG:4326, which carries no height', () => {
    const p = geoJsonHeightPolicy(GEOGRAPHIC(4326), null);
    expect(p.withAltitude).toBe(false);
    expect(p.note).toMatch(/declares no vertical datum/);
  });

  it('writes 2D positions for EPSG:4979 when the height axis is ambiguous', () => {
    const noUnit = WKT_3D('AXIS["ellipsoidal height (h)",up]');
    const down = WKT_3D('AXIS["ellipsoidal depth",down,LENGTHUNIT["metre",1]]');
    const feet = WKT_3D('AXIS["ellipsoidal height (h)",up,LENGTHUNIT["foot",0.3048]]');
    for (const wkt of [noUnit, down, feet]) {
      const p = geoJsonHeightPolicy(GEOGRAPHIC(4979, { wkt }), null);
      expect(p.withAltitude).toBe(false);
      expect(p.note).toMatch(/height axis is not stated as metres up/);
    }
    expect(geoJsonHeightPolicy(GEOGRAPHIC(4979, { verticalAxisDown: true }), null).withAltitude).toBe(false);
  });

  it('writes 2D positions for an EPSG:4979 vertical CRS on a downward axis or in feet', () => {
    const down = geoJsonHeightPolicy({ ...UTM12, verticalEpsg: 4979, verticalUnitToMetres: 1, verticalAxisDown: true }, null);
    expect(down.withAltitude).toBe(false);
    expect(down.note).toMatch(/not stated as metres up/);
    const feet = geoJsonHeightPolicy({ ...UTM12, verticalEpsg: 4979, verticalUnitToMetres: 0.3048 }, null);
    expect(feet.withAltitude).toBe(false);
  });

  it('writes 2D positions when the horizontal datum was substituted', () => {
    const caveat = 'NAD83 was read as WGS 84 with no datum shift.';
    expect(geoJsonHeightPolicy({ ...UTM12, verticalEpsg: 4979, verticalUnitToMetres: 1 }, caveat).withAltitude).toBe(false);
    expect(geoJsonHeightPolicy(GEOGRAPHIC(4979), caveat).withAltitude).toBe(false);
  });

  it('does not take an orthometric vertical CRS as ellipsoidal', () => {
    const p = geoJsonHeightPolicy({ ...UTM12, verticalEpsg: 5703, verticalDatum: 'NAVD88', verticalUnitToMetres: 1 }, null);
    expect(p.withAltitude).toBe(false);
    expect(p.note).toMatch(/NAVD88/);
  });
});
