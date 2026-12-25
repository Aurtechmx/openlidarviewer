/**
 * The scale of a normal Mercator grid at a northing, against PROJ 9.8.1
 * (`proj -S`), and the shared 1% limit it is held to.
 */
import { describe, expect, it } from 'vitest';
import {
  eccentricitySquared, equatorScale, mercatorDefinitionOf, mercatorOfWkt, mercatorScaleAt, mercatorScaleVerdict,
  withMercatorScale, type MercatorDefinition,
} from '../src/geo/mercatorScale';
import { groundScaleError, groundScaleWithin } from '../src/geo/groundScaleLimit';
import { WEB_MERCATOR_MAX_AREA_ERROR, WEB_MERCATOR_MAX_SCALE_ERROR } from '../src/terrain/ground/horizontalScale';

const grid = (a: number, rf: number, latTs: number, k: number, falseNorthing: number): MercatorDefinition => {
  const e2 = eccentricitySquared(rf);
  return { a, e2, k0: equatorScale(e2, latTs, k), falseNorthing };
};
const CASPIAN = grid(6378245, 298.3, 42, 1, 0);
const SITE = grid(6378137, 298.257223563, 0, 1, 50000);
const TRUE_AT_60 = grid(6378137, 298.257223563, 60, 1, -6000000);

/** Northing in metres and meridional scale printed by `proj -S -f %.6f`. */
const PROJ: ReadonlyArray<readonly [string, MercatorDefinition, number, number]> = [
  ['+lat_ts=42 +ellps=krass at 36', CASPIAN, 3182147.685468, 0.918893],
  ['+lat_ts=42 +ellps=krass at 41.6', CASPIAN, 3775607.506064, 0.993801],
  ['+lat_ts=42 +ellps=krass at 42', CASPIAN, 3819897.852038, 1],
  ['+lat_ts=42 +ellps=krass at 42.3', CASPIAN, 3853299.947123, 1.00473],
  ['+lat_ts=42 +ellps=krass at 45.5', CASPIAN, 4220103.906925, 1.06004],
  ['+lat_ts=42 +ellps=krass at 47', CASPIAN, 4399262.278811, 1.08934],
  ['+k=1 +y_0=50000 +datum=WGS84 at 0', SITE, 50000, 1],
  ['+k=1 +y_0=50000 +datum=WGS84 at 1.35', SITE, 199289.271288, 1.00028],
  ['+k=1 +y_0=50000 +datum=WGS84 at 8', SITE, 937521.12664, 1.00976],
  ['+k=1 +y_0=50000 +datum=WGS84 at 12', SITE, 1386830.206626, 1.02219],
  ['+lat_ts=60 +y_0=-6000000 +datum=WGS84 at 59', TRUE_AT_60, -1917875.543085, 0.970852],
  ['+lat_ts=60 +y_0=-6000000 +datum=WGS84 at 60.1', TRUE_AT_60, -1796956.039933, 1.00303],
  ['+k=0.997 +y_0=900000 +ellps=bessel at -7', grid(6377397.155, 299.1528128, 0, 0.997, 900000), 126423.667713, 1.00444],
];

describe('the scale of a normal Mercator grid', () => {
  it.each(PROJ)('+proj=merc %s agrees with PROJ', (_label, d, northing, k) => {
    expect(Math.abs(mercatorScaleAt(d, northing) - k)).toBeLessThan(6e-6);
  });
});

describe('the limit', () => {
  it('is the one terrain on Web Mercator uses', () => {
    expect(groundScaleWithin({ length: WEB_MERCATOR_MAX_SCALE_ERROR, area: WEB_MERCATOR_MAX_AREA_ERROR })).toEqual({ length: true, area: true });
    expect(groundScaleWithin({ length: 0.0101, area: 0.0101 })).toEqual({ length: false, area: false });
    expect(groundScaleWithin({ length: NaN, area: NaN })).toEqual({ length: false, area: false });
  });

  it('counts an area error as about twice a length error', () => {
    const e = groundScaleError(1, 1 / 1.00976, 1 / 1.00976);
    expect(e.length).toBeCloseTo(0.00976, 6);
    expect(e.area).toBeCloseTo(0.01962, 4); // PROJ areal scale 1.01962
  });

  it('holds the whole northing range, not its middle', () => {
    expect(mercatorScaleVerdict(CASPIAN, 3775607, 3853300)).toBe('off-scale'); // areal 0.987639 at 41.6
    expect(mercatorScaleVerdict(CASPIAN, 3819897, 3853300)).toBe('within-limit'); // areal 1.00949 at 42.3
    expect(mercatorScaleVerdict(CASPIAN, 4220000, 4221000)).toBe('off-scale');
  });

  it('refuses a scan at latitude 8, where the length passes and the area does not', () => {
    expect(mercatorScaleVerdict(SITE, 937000, 937521)).toBe('off-scale');
    expect(mercatorScaleVerdict(SITE, 199000, 199289)).toBe('within-limit');
  });

  it('checks the equator when the range crosses it', () => {
    const low = grid(6378137, 298.257223563, 9, 1, 0); // scale 0.9877 on the equator, 1 at latitude 9
    expect(mercatorScaleVerdict(low, -997000, 997000)).toBe('off-scale');
    expect(mercatorScaleVerdict(low, 990000, 997000)).toBe('within-limit');
  });

  it('gives no verdict without a position', () => {
    expect(mercatorScaleVerdict(SITE, NaN, 0)).toBe('unchecked');
    expect(mercatorScaleVerdict(SITE, 0, Infinity)).toBe('unchecked');
  });
});

/** The same grid as projinfo 9.8.1 writes it, in metres and in US survey feet. */
const GEOG1 = 'GEOGCS["unknown",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';
const GDAL_M = `PROJCS["unknown",${GEOG1},PROJECTION["Mercator_2SP"],PARAMETER["standard_parallel_1",60],PARAMETER["central_meridian",10],PARAMETER["false_easting",500000],PARAMETER["false_northing",-6000000],UNIT["metre",1],AXIS["Easting",EAST],AXIS["Northing",NORTH]]`;
const GDAL_FT = GDAL_M.replace('500000', '1640416.66666667').replace('-6000000', '-19685000').replace('UNIT["metre",1]', 'UNIT["US survey foot",0.304800609601219]');
const ESRI = `PROJCS["unknown",${GEOG1},PROJECTION["Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",-6000000.0],PARAMETER["Central_Meridian",10.0],PARAMETER["Standard_Parallel_1",60.0],UNIT["Meter",1.0]]`;
const WKT2_FT = 'PROJCRS["unknown",BASEGEOGCRS["unknown",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]]],CONVERSION["unknown",METHOD["Mercator (variant B)",ID["EPSG",9805]],PARAMETER["Latitude of 1st standard parallel",60,ANGLEUNIT["degree",0.0174532925199433]],PARAMETER["Longitude of natural origin",10,ANGLEUNIT["degree",0.0174532925199433]],PARAMETER["False easting",1640416.66666667,LENGTHUNIT["US survey foot",0.304800609601219]],PARAMETER["False northing",-19685000,LENGTHUNIT["US survey foot",0.304800609601219]]],CS[Cartesian,2],AXIS["(E)",east,ORDER[1],LENGTHUNIT["US survey foot",0.304800609601219]],AXIS["(N)",north,ORDER[2],LENGTHUNIT["US survey foot",0.304800609601219]]]';

describe('the definition a WKT states', () => {
  it.each([
    ['GDAL WKT1', GDAL_M, 1], ['GDAL WKT1 in feet', GDAL_FT, 0.304800609601219], ['Esri WKT', ESRI, 1], ['WKT2 in feet', WKT2_FT, 0.304800609601219],
  ])('%s', (_label, wkt, unit) => {
    const d = mercatorOfWkt(wkt, unit)!;
    expect(d.falseNorthing).toBeCloseTo(-6000000, 2);
    expect(mercatorScaleAt(d, -1917875.543085)).toBeCloseTo(0.970852, 5);
  });

  it.each([
    ['a latitude of origin off the equator', GDAL_M.replace('PARAMETER["central_meridian",10]', 'PARAMETER["central_meridian",10],PARAMETER["latitude_of_origin",5]')],
    ['a parameter it does not know', GDAL_M.replace('"central_meridian"', '"azimuth"')],
    ['a parameter given twice', GDAL_M.replace('"central_meridian"', '"standard_parallel_1"')],
    ['a value that is not a number', GDAL_M.replace('PARAMETER["standard_parallel_1",60]', 'PARAMETER["standard_parallel_1",x]')],
    ['variant C', GDAL_M.replace('Mercator_2SP', 'Mercator_Variant_C')],
    ['a Mercator method it does not know', GDAL_M.replace('Mercator_2SP', 'Mercator (1SP) (Spherical)')],
    ['an angle in grads', GDAL_M.replace('0.0174532925199433', '0.015707963267949')],
    ['northings counted southwards', GDAL_M.replace('NORTH', 'SOUTH')],
    ['no ellipsoid', GDAL_M.replace(/SPHEROID\[[^\]]*\]/, 'EXTENSION["x","y"]')],
    ['the sphere of Web Mercator', GDAL_M.replace('298.257223563', '0')],
    ['text that is cut off', GDAL_M.slice(0, -1)],
  ])('%s leaves the scale unknown', (_label, wkt) => {
    expect(mercatorOfWkt(wkt, 1)).toBeNull();
  });

  it.each(['Transverse_Mercator', 'Hotine_Oblique_Mercator', 'Lambert_Conformal_Conic_2SP'])('%s is not a normal Mercator', (method) => {
    const wkt = GDAL_M.replace('Mercator_2SP', method);
    expect(mercatorOfWkt(wkt, 1)).toBeUndefined();
    const crs = { name: 'x', wkt, linearUnitToMetres: 1 };
    expect(mercatorDefinitionOf(crs)).toBeUndefined();
    expect(withMercatorScale(crs, 0, 1)).toBe(crs);
  });
});
