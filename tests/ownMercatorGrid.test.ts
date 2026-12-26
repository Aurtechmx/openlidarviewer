/**
 * A Mercator grid with parameters of its own, and the Caspian Sea grid
 * (EPSG:3388), are measured only where the grid scale at the scan is within 1%
 * of true scale, in length and in area. Northings and scales are from PROJ
 * 9.8.1 (`proj -S`).
 */
import { describe, expect, it } from 'vitest';
import { CrsService, datasetIdentity } from '../src/geo/CrsService';
import { isWorldMapGrid, mercatorGridOfCrs } from '../src/geo/CrsValidation';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { elevationWorkflowRefusal, horizontalGroundRefusal, spatialContextFrom } from '../src/geo/SpatialContext';
import { crsFromEpsg, crsFromGeoTiff, crsFromWkt, type CrsInfo } from '../src/io/crs';
import { PointCloud } from '../src/model/PointCloud';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEptMetadata } from '../src/io/ept/eptDetect';
import { EptStreamingPointCloud } from '../src/render/streaming/EptStreamingPointCloud';
import { PreviewCloudSource } from '../src/io/heavy/OlvTileSource';
import { readLasFileHeader } from '../src/io/lasRecordWalk';
import { writeLas14 } from '../src/convert/writeLas';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { probeReferenceGrid } from '../src/io/referenceGrid';
import { asciiGrid, fileOf } from './helpers/elevationTiff';

const GEOG = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';
const merc = (name: string, latTs: number, fn: number, unit = 'UNIT["metre",1]', lon = 10): string =>
  `PROJCS["${name}",${GEOG},PROJECTION["Mercator_2SP"],PARAMETER["standard_parallel_1",${latTs}],PARAMETER["central_meridian",${lon}],PARAMETER["false_easting",500000],PARAMETER["false_northing",${fn}],${unit},AXIS["Easting",EAST],AXIS["Northing",NORTH]]`;

/** A 100 by 100 unit scan with its south edge at `north`. */
const scan = (crs: CrsInfo, north: number): PointCloud => new PointCloud({
  positions: new Float32Array([0, 0, 1, 100, 0, 2, 0, 100, 3]), origin: [500000, north, 0],
  sourceFormat: 'las', name: 'site.las', metadata: { crs } as PointCloud['metadata'],
});
const contextOf = (crs: CrsInfo, north: number) => spatialContextFrom(scan(crs, north).metadata!.crs);
const reason = (grid: string): string => `${grid} grid units are not ground metres (the scale grows with latitude), so horizontal lengths, areas, slopes and volumes are refused.`;

/** Writes the GeoKeys of a user-defined projected CRS; a number with a fraction or outside a short goes to the doubles. */
function geoKeys(shorts: Record<number, number>, doubles: Record<number, number>, ascii: Record<number, string> = {}): CrsInfo {
  const entries: number[][] = [];
  const values: number[] = [];
  let text = '';
  for (const [id, v] of Object.entries(shorts)) entries.push([+id, 0, 1, v]);
  for (const [id, v] of Object.entries(doubles)) { entries.push([+id, 34736, 1, values.length]); values.push(v); }
  for (const [id, v] of Object.entries(ascii)) { entries.push([+id, 34737, v.length + 1, text.length]); text += `${v}|`; }
  entries.sort((a, b) => a[0]! - b[0]!);
  const dir = new Uint16Array([1, 1, 0, entries.length, ...entries.flat()]);
  return crsFromGeoTiff(new Uint8Array(dir.buffer), Uint8Array.from(text, (c) => c.charCodeAt(0)), new Uint8Array(Float64Array.from(values).buffer));
}
const KEYS = { 1024: 1, 1025: 1, 2048: 4326, 3072: 32767, 3074: 32767, 3075: 7, 3076: 9001 };
const keyed = (latTs: number, fn: number, shorts: Record<number, number> = {}, doubles: Record<number, number> = {}): CrsInfo =>
  geoKeys({ ...KEYS, ...shorts }, { 3078: latTs, 3080: 10, 3082: 500000, 3083: fn, ...doubles });

/** The scan's northing, the CRS, and the grid scale there. */
const OFF: ReadonlyArray<readonly [string, CrsInfo, number, string]> = [
  ['its own central meridian, scale 1.995 at latitude 60', crsFromWkt(merc('unnamed', 0, 0)), 8362698, 'Mercator'],
  ['its own true-scale latitude, scale 0.971', crsFromWkt(merc('Site grid', 60, -6000000)), -1917875, 'Mercator'],
  ['its own false northing, scale 1.0098 in length and 1.0196 in area', crsFromWkt(merc('Site grid', 0, 50000)), 937400, 'Mercator'],
  ['US survey feet, scale 0.971', crsFromWkt(merc('Site grid', 60, -19685000, 'UNIT["US survey foot",0.304800609601219]')), -6292230, 'Mercator'],
  ['a user-defined GeoTIFF Mercator with no citation', keyed(60, -6000000), -1917875, 'Mercator'],
  ['a user-defined GeoTIFF Mercator with a scale factor', geoKeys(KEYS, { 3080: 10, 3083: 50000, 3092: 1 }), 1386830, 'Mercator'],
  ['EPSG:3388 at latitude 45.5, scale 1.060', crsFromEpsg(3388), 4220103, 'Caspian Sea Mercator'],
  ['EPSG:3388 at latitude 36, scale 0.919', crsFromEpsg(3388), 3182147, 'Caspian Sea Mercator'],
];
const WITHIN: ReadonlyArray<readonly [string, CrsInfo, number]> = [
  ['a site grid at its true-scale latitude, scale 0.997', crsFromWkt(merc('Site grid', 60, -6000000)), -1819238],
  ['a site grid near the equator, scale 1.0003', crsFromWkt(merc('Site grid', 0, 50000, undefined, 104)), 199289],
  ['the same in US survey feet', crsFromWkt(merc('Site grid', 60, -19685000, 'UNIT["US survey foot",0.304800609601219]')), -5968618],
  ['a user-defined GeoTIFF Mercator', keyed(60, -6000000), -1819238],
  ['EPSG:3388 at latitude 42, scale 1.000', crsFromEpsg(3388), 3819897],
];

describe('a Mercator grid of its own', () => {
  it.each(OFF)('%s is refused at the scan', (_label, crs, north, grid) => {
    const ctx = contextOf(crs, north);
    expect(ctx.horizontalMetricRefused).toBe(true);
    expect(ctx.verticalMetricRefused).toBe(false);
    expect(horizontalGroundRefusal(ctx)).toBe(reason(grid));
    expect(elevationWorkflowRefusal(ctx)).toBe(reason(grid));
  });

  it.each(WITHIN)('%s is measured', (_label, crs, north) => {
    const ctx = contextOf(crs, north);
    expect(ctx.horizontalMetricRefused).toBe(false);
    expect(horizontalGroundRefusal(ctx)).toBeNull();
    expect(elevationWorkflowRefusal(ctx)).toBeNull();
    expect(isWorldMapGrid(resolvedFromCrsInfo(scan(crs, north).metadata!.crs ?? undefined, 'las-vlr')!)).toBe(false);
  });

  it('with no position, or parameters that cannot be read, is refused', () => {
    expect(horizontalGroundRefusal(spatialContextFrom(crsFromWkt(merc('Site grid', 60, -6000000))))).toBe(reason('Mercator'));
    expect(horizontalGroundRefusal(spatialContextFrom(crsFromEpsg(3388)))).toBe(reason('Caspian Sea Mercator'));
    // A double that lies outside the parameter array, a unit the size is not known in, and no ellipsoid.
    const cut = geoKeys({ ...KEYS, 3078: 60 }, { 3083: -6000000 });
    const grads = keyed(60, -6000000, { 2054: 9105 });
    const none = keyed(60, -6000000, { 2048: 32767 });
    for (const crs of [cut, grads, none]) expect(horizontalGroundRefusal(contextOf(crs, -1819238))).toBe(reason('Mercator'));
  });

  it('reads the ellipsoid the GeoKeys define', () => {
    const own = keyed(60, -6000000, { 2048: 32767, 2050: 32767, 2056: 32767 }, { 2057: 6378137, 2059: 298.257223563 });
    expect(contextOf(own, -1819238).horizontalMetricRefused).toBe(false);
    expect(contextOf(own, -1917875).horizontalMetricRefused).toBe(true);
  });
});

describe('controls', () => {
  it.each([3000, 3001, 3002, 5641])('EPSG:%i, made for one area, is measured at any position', (epsg) => {
    expect(contextOf(crsFromEpsg(epsg), 100).horizontalMetricRefused).toBe(false);
    expect(horizontalGroundRefusal(contextOf(crsFromEpsg(epsg), 100))).toBeNull();
  });

  it('a user-defined GeoTIFF transverse Mercator is measured', () => {
    expect(contextOf(geoKeys({ ...KEYS, 3075: 1 }, { 3080: 10, 3083: 0, 3092: 0.9996 }), 6650000).horizontalMetricRefused).toBe(false);
  });

  it('World Mercator stays refused on the equator', () => {
    expect(mercatorGridOfCrs(scan(crsFromEpsg(3395), 0).metadata!.crs)).toBe('World Mercator');
  });
});

describe('a CRS chosen in the Inspector', () => {
  const store = { get: () => undefined, set: () => {}, clear: () => {} };
  const choose = (north: number) => {
    const svc = new CrsService(store as never);
    const cloud = scan(crsFromEpsg(32639), north);
    svc.resolveForScan({ name: cloud.name, detected: cloud.metadata!.crs ?? undefined, source: 'las-vlr', identity: datasetIdentity(cloud) });
    return svc.setOverride({ override: { epsg: 3388, kind: 'projected' }, detected: cloud.metadata!.crs, source: 'las-vlr', persist: false } as never);
  };
  it('EPSG:3388 is checked at the scan', () => {
    expect(mercatorGridOfCrs(choose(4220103))).toBe('Caspian Sea Mercator');
    expect(mercatorGridOfCrs(choose(3819897))).toBeNull();
  });
});

describe('the general citation (GeoKey 1026)', () => {
  const name = (shorts: Record<number, number>, ascii: Record<number, string>): string => geoKeys(shorts, {}, ascii).name;
  const GEOGRAPHIC = { 1024: 2, 2048: 32767 };

  it('names a geographic CRS that has no code and no citation of its own', () => {
    expect(name(GEOGRAPHIC, { 1026: 'Survey datum 1950' })).toBe('Survey datum 1950');
    expect(name({ 1024: 1, 3072: 32767 }, { 1026: 'Mine grid' })).toBe('Mine grid');
  });

  it('is below a citation of the CRS and below a code', () => {
    expect(name(GEOGRAPHIC, { 1026: 'General', 2049: 'Own datum' })).toBe('Own datum');
    expect(name({ 1024: 2, 2048: 4326 }, { 1026: 'General' })).toBe('EPSG:4326');
    expect(name({ 1024: 1, 3072: 32613 }, { 1026: 'General' })).toBe('WGS 84 / UTM zone 13N (EPSG:32613)');
  });

  it('is one line of plain text of bounded length', () => {
    expect(name(GEOGRAPHIC, { 1026: 'Mine\r\n\u0007 grid\t2' })).toBe('Mine grid 2');
    const long = name(GEOGRAPHIC, { 1026: 'x'.repeat(5000) });
    expect(long).toBe(`${'x'.repeat(119)}…`);
    expect(name(GEOGRAPHIC, { 1026: ' \n ' })).toBe('Unknown CRS');
  });
});

describe('the scale check of sources that are not opened whole', () => {
  const NEAR = merc('Site grid', 0, 50000);
  const FAR = merc('Site grid', 60, 0);
  const verdicts = async (of: (wkt: string) => Promise<CrsInfo | null | undefined>): Promise<unknown[]> =>
    [(await of(NEAR))?.mercatorScale, (await of(FAR))?.mercatorScale];

  it('EPT reads the northing of its conforming bounds', async () => {
    const dir = join(__dirname, 'fixtures', 'ept-tiny');
    const parsed = parseEptMetadata(readFileSync(join(dir, 'ept.json'), 'utf8'));
    if (!parsed.isEpt) throw new Error('fixture failed to parse');
    const transport = { fetchText: async (url: string) => readFileSync(join(dir, url.replace(/^fixture:\/\/ept-tiny\//, '')), 'utf8'), fetchBytes: async () => { throw new Error('no tile is read here'); } };
    expect(await verdicts(async (srs) => {
      const cloud = await EptStreamingPointCloud.open({ ...parsed.metadata, srs, srsCodes: undefined }, 'fixture://ept-tiny/', 'ept', transport as never);
      return cloud.crs();
    })).toEqual(['within-limit', 'off-scale']);
  });

  it('the preview of a large LAS reads the northing of its extent', async () => {
    const sample = { origin: [500000, 500000, 0], localMin: [0, 0, 0], localMax: [100, 100, 10], pointCount: 1, schema: { hasGps: false, hasRgb: false } };
    expect(await verdicts(async (wkt) => new PreviewCloudSource({ id: 'p', name: 'p', sample: sample as never, crs: crsFromWkt(wkt) }).crs()))
      .toEqual(['within-limit', 'off-scale']);
  });

  it('the header of a LAS read record by record reads the northing of its bounds', async () => {
    const y = 500000;
    const xyz = { count: 2, x: Float64Array.of(500000, 500010), y: Float64Array.of(y, y + 10), z: Float64Array.of(1, 2) };
    const crsOf = async (wkt: string): Promise<CrsInfo | null> =>
      (await readLasFileHeader(new File([writeLas14(xyz as GlobalPoints, { epsg: null, wkt } as never) as Uint8Array<ArrayBuffer>], 'a.las'))).header.crs;
    expect(await verdicts(crsOf)).toEqual(['within-limit', 'off-scale']);
    expect(mercatorGridOfCrs(await crsOf(NEAR))).toBeNull();
    expect(mercatorGridOfCrs(await crsOf(FAR))).toBe('Mercator');
  });

  it('a reference grid reads the northing of its cells', async () => {
    const refused = async (wkt: string): Promise<string | null> => {
      const probe = await probeReferenceGrid([fileOf('dem.asc', asciiGrid([[3, 4], [1, 2]])), fileOf('dem.prj', wkt)]);
      return horizontalGroundRefusal(probe.context);
    };
    expect(await refused(merc('Site grid', 0, 0))).toBeNull();
    expect(await refused(FAR)).toBe(reason('Mercator'));
  });
});
