/**
 * lonLatStrayOrigin.test.ts: a scan whose origin is outside the UTM zone while
 * its points are inside. The origin of a LAS whose first record is 0 0 0 is 0,0,
 * and the origin of a COPC is the centre of its cube, which such a point widens.
 * Positions are from PROJ 9.8.1, cs2cs EPSG:32612 to EPSG:4326.
 */
import { describe, expect, it } from 'vitest';
import { drawnSearchAreas } from '../src/app/drawnSearchAreas';
import { exportScanFootprintKml, exportSiteKml, scanFootprintStatus, siteKmlStatus, type KmlActionDeps } from '../src/app/kmlActions';
import { exportMeasurementsFile, measurementGeoJsonStatus, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import { terrainExportPlace } from '../src/app/projectFrame';
import { LonLatConversionError, LONLAT_SHARED_FRAME, lonLatMapContext, resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

const utm = (epsg: number): ResolvedCrs => ({
  kind: 'projected', name: `EPSG:${epsg}`, epsg, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false,
});
/** Flagstaff, Arizona. */
const SITE = [440_830.678, 3_895_416.142] as const;
const LON = -111.65;
const LAT = 35.2;
const ZERO = [0, 0, 0] as const;
/** The local extent of a scan with a row of zeros beside points at the site. */
const WITH_ZERO = { minX: 0, minY: 0, maxX: 440_900, maxY: 3_895_500 };
const OUTSIDE = /^Easting 0, northing 0 is outside the UTM grid range/;

describe('a scan with points in the zone and its origin outside', () => {
  it.each([
    ['a LAS whose first record is 0 0 0', 32612, ZERO, WITH_ZERO, SITE, LON, LAT],
    ['the same scan on NAD83', 26912, ZERO, WITH_ZERO, SITE, LON, LAT],
    ['the same scan on NAD83(2011)', 6341, ZERO, WITH_ZERO, SITE, LON, LAT],
    ['a COPC whose cube a zero point widens', 32612, [1_947_758, 1_947_758, 0], { minX: -1_947_758, minY: -1_947_758, maxX: -1_506_858, maxY: 1_947_742 }, SITE, LON, LAT],
    ['such a COPC on ETRS89', 25833, [3_350_000, 3_350_000, 0], { minX: -3_350_000, minY: -3_350_000, maxX: -2_957_900, maxY: 2_470_100 }, [392_000, 5_820_000], 13.4082754, 52.5193953],
    ['a scan with one point far past the grid', 32612, [50_220_000, 50_220_000, 0], { minX: -49_779_200, minY: -46_324_600, maxX: 49_780_000, maxY: 49_780_000 }, SITE, LON, LAT],
  ] as const)('places the points of %s', (_case, epsg, origin, extent, point, lon, lat) => {
    const r = resolveLocalToLonLat(utm(epsg), origin, extent);
    expect(r.ok ? '' : r.reason).toBe('');
    if (!r.ok) return;
    const at = (x: number, y: number) => r.map([x - origin[0], y - origin[1], 0]);
    expect(at(point[0], point[1])[0]).toBeCloseTo(lon, 6);
    expect(at(point[0], point[1])[1]).toBeCloseTo(lat, 6);
    expect(() => at(0, 0)).toThrow(LonLatConversionError);
    expect(() => at(0, 0)).toThrow(OUTSIDE);
  });

  it('is refused when no place in its extent can be in the zone', () => {
    const r = resolveLocalToLonLat(utm(32612), ZERO, { minX: 0, minY: 0, maxX: 80, maxY: 60 });
    expect(r.ok ? 'placed' : r.reason).toMatch(OUTSIDE);
    const feet = resolveLocalToLonLat(utm(32612), [1_443_566, 12_775_565, 0], { minX: 0, minY: 0, maxX: 3_000, maxY: 3_000 });
    expect(feet.ok ? 'placed' : feet.reason).toMatch(/^Northing 12775565 is outside/);
  });

  it('converts for the contour and footprint exports, in the scan and the world frame', () => {
    const c = lonLatMapContext(utm(32612), ZERO, { extent: WITH_ZERO });
    expect(c.lonLatRefusal).toBeUndefined();
    expect(c.localToLonLat!([SITE[0], SITE[1], 0])[0]).toBeCloseTo(LON, 6);
    expect(c.worldToLonLat!([SITE[0], SITE[1], 0])[1]).toBeCloseTo(LAT, 6);
    // The longitude a contour is cut at runs on from the data, not from the origin.
    expect(c.localToLonLat!.continuous!([SITE[0], SITE[1], 0])[0]).toBeCloseTo(LON, 6);
  });
});

describe('a longitude and latitude scan whose origin is not where its points lie', () => {
  const geographic = (epsg: number): ResolvedCrs => ({
    kind: 'geographic', name: `EPSG:${epsg}`, epsg, linearUnit: 'unknown', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false,
  });
  /** A COPC cube is as wide as its longest side, here the relief in metres, so its centre is half of that past the corner, in degrees. */
  const cubeOf = (lon: number, lat: number, relief: number): { origin: [number, number, number]; extent: { minX: number; minY: number; maxX: number; maxY: number } } => {
    const origin: [number, number, number] = [Math.floor(lon + relief / 2), Math.floor(lat + relief / 2), 0];
    return { origin, extent: { minX: lon - origin[0], minY: lat - origin[1], maxX: lon + 0.02 - origin[0], maxY: lat + 0.02 - origin[1] } };
  };

  it.each([4326, 4269, 6318])('places the points of EPSG:%i when the centre of the cube is at latitude 186', (epsg) => {
    const { origin, extent } = cubeOf(-117.46, 36.14, 300);
    expect(origin.slice(0, 2)).toEqual([32, 186]);
    const r = resolveLocalToLonLat(geographic(epsg), origin, extent);
    expect(r.ok ? '' : r.reason).toBe('');
    if (!r.ok) return;
    const [lon, lat] = r.map([-117.45 - origin[0], 36.15 - origin[1], 0]);
    expect(lon).toBeCloseTo(-117.45, 9);
    expect(lat).toBeCloseTo(36.15, 9);
  });

  it('states the transformation that holds where the points lie', () => {
    // The centre of this cube is in northern Canada; the scan is in Hawaii, in the area of EPSG:1252.
    const { origin, extent } = cubeOf(-155.6, 19.5, 100);
    const r = resolveLocalToLonLat(geographic(4269), origin, extent);
    const alone = resolveLocalToLonLat(geographic(4269), [-155.59, 19.51, 0]);
    expect(r.ok && r.datumCaveat).toContain('EPSG:1252');
    expect(r.ok && r.datumCaveat).toBe(alone.ok && alone.datumCaveat);
  });

  it('is refused when no point can be a longitude and latitude', () => {
    const r = resolveLocalToLonLat(geographic(4326), [500_000, 4_000_000, 0], { minX: 0, minY: 0, maxX: 80, maxY: 60 });
    expect(r.ok ? 'placed' : r.reason).toMatch(/4000000, outside -90 to 90/);
  });
});

describe('the place a terrain export is anchored at', () => {
  const extent = { minX: 0, minY: 0, maxX: 80, maxY: 60 };

  it('is the scan origin less its placement, with the extent moved along', () => {
    const p = terrainExportPlace({ placed: true }, { origin: [500_000, 4_400_000, 10] }, null, [30, -40, 5], extent);
    expect(p.origin).toEqual([499_970, 4_400_040, 5]);
    expect(p.scanOrigin).toEqual(p.origin);
    expect(p.extent).toEqual({ minX: 30, minY: -40, maxX: 110, maxY: 20 });
  });

  it('keeps the scan origin apart when it may not place the export', () => {
    const p = terrainExportPlace({ placed: false }, { origin: [500_000, 4_400_000, 10] }, null, null, extent);
    expect([p.origin, p.scanOrigin, p.extent]).toEqual([undefined, [500_000, 4_400_000, 10], extent]);
  });

  it('is the render origin of a streamed scan', () => {
    const p = terrainExportPlace({ placed: true }, null, { renderOrigin: [1, 2, 3] }, [9, 9, 9], extent);
    expect([p.origin, p.extent]).toEqual([[1, 2, 3], extent]);
  });
});

describe('a scan in a frame shared with others', () => {
  it('is told to open on its own only when that leads to an export', () => {
    expect(lonLatMapContext(utm(32612), null, { sharedFrame: true, scanOrigin: ZERO, extent: WITH_ZERO }).lonLatRefusal).toBe(LONLAT_SHARED_FRAME);
    expect(lonLatMapContext(utm(32612), null, { sharedFrame: true, scanOrigin: ZERO, extent: { minX: 0, minY: 0, maxX: 80, maxY: 60 } }).lonLatRefusal).toMatch(OUTSIDE);
  });
});

/** The state the KML exports read, for a scan with a row of zeros. */
function kml(over: Partial<KmlActionDeps> = {}) {
  const files = new Map<string, string>();
  const errors: string[] = [];
  const deps = {
    hasViewer: () => true,
    geo: () => ({ origin: ZERO, crsName: 'EPSG:32612', name: 'pad.xyz' }),
    crsCurrent: () => utm(32612),
    upAxis: () => 'z',
    annotations: () => [],
    measurements: () => [],
    viewpoints: () => [{ name: 'View 1', position: [SITE[0], SITE[1], 50], target: [SITE[0], SITE[1], 0] }],
    worldUp: () => [0, 0, 1],
    unitToMetres: () => 1,
    scanExtent: () => ({ extent: WITH_ZERO, basis: 'the resident points', upAxis: 'z' }),
    scanHullPositions: () => null,
    baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
    downloadText: (name: string, text: string) => { files.set(name, text); },
    setError: (m: string) => { errors.push(m); },
    loadKmlExport: () => import('../src/export/kmlExport'),
    ...over,
  } as unknown as KmlActionDeps;
  return { deps, files, errors };
}

describe('the KML exports of a scan with a row of zeros', () => {
  it('write the site file, with its views in place', async () => {
    const { deps, files, errors } = kml();
    expect(siteKmlStatus(deps)).toEqual({ ready: true, reason: '' });
    await exportSiteKml(deps);
    expect(errors).toEqual([]);
    expect([...files.values()].join('')).toContain('<longitude>-111.65</longitude><latitude>35.2</latitude>');
  });

  it('refuse the scan area, whose outline runs through that row', async () => {
    const { deps, files, errors } = kml();
    expect(scanFootprintStatus(deps)).toEqual({ ready: true, reason: '' });
    await exportScanFootprintKml(deps);
    expect(files.size).toBe(0);
    expect(errors.join('')).toContain('Easting 0, northing 0 is outside the UTM grid range');
    expect(errors.join('')).not.toContain("this scan's coordinates");
  });

  it('name the up axis first when it is not known', () => {
    // A height read as the northing under a southern code is no place in the zone.
    const over = { crsCurrent: () => utm(28355), geo: () => ({ origin: [600_000, 120, -5_600_010], crsName: '', name: 'a.glb' }), upAxis: () => 'unknown', scanExtent: () => ({ extent: { minX: 0, minY: 0, maxX: 9, maxY: 9 }, basis: 'the resident points', upAxis: 'unknown' }) } as never;
    expect(siteKmlStatus(kml(over).deps).reason).toMatch(/up-axis/);
    expect(scanFootprintStatus(kml(over).deps).reason).toMatch(/up-axis|up axis/);
  });
});

describe('the drawn search areas of a scan with a row of zeros', () => {
  it('has the area drawn at the site', () => {
    const [x, y] = SITE;
    const r = drawnSearchAreas({
      hasViewer: () => true,
      geo: () => ({ name: 'pad.xyz', origin: ZERO, crsName: null }),
      crsCurrent: () => utm(32612),
      measurements: () => [{ id: 'a', kind: 'area', name: 'Pad', closed: true, points: [[x, y, 0], [x + 200, y, 0], [x + 200, y + 200, 0], [x, y + 200, 0]] }],
      layerCount: () => 1,
      upAxis: () => 'z',
      onDrawnFrame: () => () => {},
    } as never);
    expect(r.refusals).toEqual([]);
    expect(r.areas[0]!.bbox[0]).toBeCloseTo(LON, 4);
    expect(r.areas[0]!.bbox[1]).toBeCloseTo(LAT, 4);
  });
});

describe('the measurement GeoJSON of a scan with a row of zeros', () => {
  const deps = (points: readonly (readonly number[])[], over: object = {}) => {
    const files: string[] = [];
    const refused: string[] = [];
    const measure = {
      getMeasurements: () => [{ id: 'd', kind: 'distance', name: 'Distance 1', points }],
      worldUp: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
    };
    const d = {
      measure, geo: () => ({ origin: ZERO, crsName: 'EPSG:32612', name: 'pad.xyz', crs: utm(32612) }), upAxis: () => 'z',
      baseName: (n: string) => n.replace(/\.[^.]+$/, ''), downloadText: (_n: string, t: string) => { files.push(t); }, refuse: (m: string) => { refused.push(m); },
      loadMeasurementExport: () => import('../src/export/measurementExport'), loadMeasurementReport: () => import('../src/export/measurementReport'),
      activeClassificationEpoch: () => 0, appVersion: 'test', now: () => '2026-01-01T00:00:00Z', ...over,
    } as unknown as MeasurementExportActionDeps;
    return { d, files, refused };
  };

  it('writes a distance taken at the site', async () => {
    const { d, files, refused } = deps([[SITE[0], SITE[1], 0], [SITE[0] + 5, SITE[1], 0]]);
    expect(measurementGeoJsonStatus(d)).toEqual({ ready: true, reason: '' });
    await exportMeasurementsFile('geojson', d);
    expect(refused).toEqual([]);
    const at = JSON.parse(files[0]!).features[0].geometry.coordinates[0] as number[];
    expect(at[0]).toBeCloseTo(LON, 6);
    expect(at[1]).toBeCloseTo(LAT, 6);
  });

  it('greys the button out for a distance in a site frame', () => {
    expect(measurementGeoJsonStatus(deps([[1, 2, 0], [5, 2, 0]]).d)).toEqual({ ready: false, reason: expect.stringMatching(OUTSIDE) });
  });

  it('names the up axis first when it is not known', () => {
    const { d } = deps([[0, 0, 0], [5, 0, 0]], { upAxis: () => 'unknown', geo: () => ({ origin: [600_000, 120, -5_600_010], crsName: '', name: 'a.glb', crs: utm(28355) }) });
    expect(measurementGeoJsonStatus(d).reason).toMatch(/up-axis/);
  });
});
