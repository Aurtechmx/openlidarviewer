/**
 * World Mercator (EPSG:3395) and the other Mercator grids drawn for an ocean
 * or the whole world are conformal grids whose metre is not a ground metre:
 * 100 grid metres at 60° N are 50.1 m on the ground. They are refused like Web
 * Mercator, with a reason that names the grid. Mercator grids made for one
 * area, and transverse and oblique Mercator grids, keep measuring.
 *
 * WKT layouts, scale ranges and coordinates are from PROJ 9.8.1.
 */
import { describe, expect, it } from 'vitest';
import { validateCrsForMeasurement } from '../src/geo/CrsValidation';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { crsFromEpsg, crsFromWkt, type CrsInfo } from '../src/io/crs';
import {
  elevationWorkflowRefusal, horizontalGroundRefusal, resolvedHorizontalUnitToMetres, spatialContextFrom,
} from '../src/geo/SpatialContext';
import { deriveCoreParams } from '../src/app/terrainAnalysisRunner';
import { prepareEpochFrames } from '../src/app/epochFramePrep';
import { CrsService } from '../src/geo/CrsService';
import { workplaneUnits } from '../src/render/workplane/workplaneReadout';
import { extentRowFor } from '../src/ui/StreamingPanel';
import { reprojectGlobal } from '../src/convert/reproject';
import { convertCloud } from '../src/convert/convertCloud';
import { parseLasHeader } from '../src/io/lasHeader';
import { PointCloud } from '../src/model/PointCloud';

const byCode = (epsg: number | undefined, name = `EPSG:${epsg}`): ResolvedCrs => ({
  kind: 'projected', name, epsg, linearUnit: 'metre', linearUnitToMetres: 1,
  verticalUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false,
});
const byWkt = (wkt: string): ResolvedCrs => resolvedFromCrsInfo(crsFromWkt(wkt), 'las-vlr')!;

const WGS84 = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';
const ESRI_WGS84 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const merc1sp = (name: string, lon: number, k: number, fe = 0, fn = 0, end = ''): string =>
  `PROJCS["${name}",${WGS84},PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",${lon}],PARAMETER["scale_factor",${k}],PARAMETER["false_easting",${fe}],PARAMETER["false_northing",${fn}],UNIT["metre",1],AXIS["Easting",EAST],AXIS["Northing",NORTH]${end}]`;
const esriMerc = (name: string, lon: number, parallel: number, fe = 0, fn = 0, method = 'Mercator'): string =>
  `PROJCS["${name}",${ESRI_WGS84},PROJECTION["${method}"],PARAMETER["False_Easting",${fe}.0],PARAMETER["False_Northing",${fn}.0],PARAMETER["Central_Meridian",${lon}],PARAMETER["Standard_Parallel_1",${parallel}],UNIT["Meter",1.0]]`;
const wkt2Merc = (name: string, lon: number, k: number, fe = 0, fn = 0): string =>
  `PROJCRS["${name}",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]]],CONVERSION["c",METHOD["Mercator (variant A)",ID["EPSG",9804]],PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8801]],PARAMETER["Longitude of natural origin",${lon},ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8802]],PARAMETER["Scale factor at natural origin",${k},SCALEUNIT["unity",1],ID["EPSG",8805]],PARAMETER["False easting",${fe},LENGTHUNIT["metre",1],ID["EPSG",8806]],PARAMETER["False northing",${fn},LENGTHUNIT["metre",1],ID["EPSG",8807]]],CS[Cartesian,2],AXIS["(E)",east,ORDER[1],LENGTHUNIT["metre",1]],AXIS["(N)",north,ORDER[2],LENGTHUNIT["metre",1]]]`;

/** `wkt` on a sphere of radius `r` metres in place of the WGS 84 ellipsoid. */
const onSphere = (wkt: string, r: number): string => wkt.replace(/6378137(?:\.0)?,298\.257223563/, `${r},0`);
/** The spherical method of WKT2, which states no scale factor. */
const sphericalMerc = (name: string): string =>
  wkt2Merc(name, 0, 1).replace('Mercator (variant A)",ID["EPSG",9804]', 'Mercator (Spherical)",ID["EPSG",1026]')
    .replace(/PARAMETER\["Scale factor at natural origin".*?8805\]\],/, '');

/** Refused, by the grid named in the reason. The scale range over the area of use is in the label. */
const REFUSED: ReadonlyArray<readonly [string, ResolvedCrs, string]> = [
  ['EPSG:3395, scale 1.00 to 9.54', byCode(3395), 'World Mercator'],
  ['ESRI:54004 World_Mercator', byCode(54004), 'World Mercator'],
  ['ESRI:53004 Sphere_Mercator', byCode(53004), 'World Mercator'],
  ['EPSG:3832 PDC Mercator, scale 1.00 to 2.52', byCode(3832), 'PDC Mercator'],
  ['EPSG:3349, the deprecated code of 3832', byCode(3349), 'PDC Mercator'],
  ['EPSG:3994 Mercator 41, scale 0.83 to 1.51', byCode(3994), 'Mercator 41'],
  ['EPSG:3752, the deprecated code of 3994', byCode(3752), 'Mercator 41'],
  ['a name and no code', byCode(undefined, 'WGS 84 / World Mercator'), 'World Mercator'],
  ['a name with a height', byCode(undefined, 'WGS 84 / World Mercator + EGM2008 height'), 'World Mercator'],
  ['3395 as GDAL WKT1', byWkt(merc1sp('WGS 84 / World Mercator', 0, 1, 0, 0, ',AUTHORITY["EPSG","3395"]')), 'World Mercator'],
  ['3395 as Esri WKT', byWkt(esriMerc('WGS_1984_World_Mercator', 0, 0)), 'World Mercator'],
  ['3395 as WKT2', byWkt(wkt2Merc('WGS 84 / World Mercator', 0, 1)), 'World Mercator'],
  ['54004 as Esri WKT', byWkt(esriMerc('World_Mercator', 0, 0)), 'World Mercator'],
  ['53004 as Esri WKT', byWkt(esriMerc('Sphere_Mercator', 0, 0)), 'World Mercator'],
  ['3832 as Esri WKT', byWkt(esriMerc('WGS_1984_PDC_Mercator', 150, 0)), 'PDC Mercator'],
  ['3994 as Esri WKT', byWkt(esriMerc('WGS_1984_Mercator_41', 100, -41)), 'Mercator 41'],
  ['the World Mercator parameters under no name, WKT1', byWkt(merc1sp('unnamed', 0, 1)), 'World Mercator'],
  ['the World Mercator parameters under no name, Esri', byWkt(esriMerc('unnamed', 0, 0)), 'World Mercator'],
  ['the World Mercator parameters under no name, WKT2', byWkt(wkt2Merc('unknown', 0, 1)), 'World Mercator'],
  ['EPSG:3857', byCode(3857), 'Web Mercator'],
  ['3857 as Esri WKT', byWkt(esriMerc('WGS_1984_Web_Mercator_Auxiliary_Sphere', 0, 0, 0, 0, 'Mercator_Auxiliary_Sphere')), 'Web Mercator'],
  ['900913 by name', byCode(undefined, 'Google Maps Global Mercator'), 'Web Mercator'],
  ['102113 as Esri WKT', byWkt(esriMerc('WGS_1984_Web_Mercator', 0, 0)), 'Web Mercator'],
  ['no name, with a vertical CRS after it, Esri', byWkt(`COMPD_CS["unknown",${esriMerc('unknown', 0, 0)},VERTCS["unknown",VDATUM["unknown"],PARAMETER["Vertical_Shift",0.0],PARAMETER["Direction",1.0],UNIT["Meter",1.0]]]`), 'World Mercator'],
  ['no name, vertical CRS joined by a comma, Esri', byWkt(`${esriMerc('unknown', 0, 0)},VERTCS["EGM96_Geoid",VDATUM["EGM96_Geoid"],PARAMETER["Vertical_Shift",0.0],PARAMETER["Direction",1.0],UNIT["Meter",1.0]]`), 'World Mercator'],
  ['900913 as Esri WKT', byWkt(esriMerc('Google_Maps_Global_Mercator', 0, 0)), 'Web Mercator'],
  ['+proj=webmerc as Esri WKT', byWkt(esriMerc('unknown', 0, 0, 0, 0, 'Mercator_Auxiliary_Sphere')), 'Web Mercator'],
  ['+proj=webmerc as GDAL WKT1', byWkt(merc1sp('unknown', 0, 1, 0, 0, ',EXTENSION["PROJ4","+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs"]')), 'Web Mercator'],
  ['no name, sphere of radius 6378137, WKT1', byWkt(onSphere(merc1sp('unknown', 0, 1), 6378137)), 'Web Mercator'],
  ['no name, sphere of radius 6378137, Esri', byWkt(onSphere(esriMerc('unknown', 0, 0), 6378137)), 'Web Mercator'],
  ['no name, sphere of radius 6378137, WKT2', byWkt(onSphere(wkt2Merc('unknown', 0, 1), 6378137)), 'Web Mercator'],
  ['no name, sphere of radius 6371000', byWkt(onSphere(merc1sp('unknown', 0, 1), 6371000)), 'World Mercator'],
  ['IAU_2015:39990, Earth, as Esri WKT', byWkt(onSphere(esriMerc('Earth_2015_-_Sphere_Ocentric_Mercator', 0, 0, 0, 0, 'Mercator_Variant_A').replace('"Standard_Parallel_1",0', '"Scale_Factor",1.0'), 6378136.6)), 'World Mercator'],
  ['IAU_2015:39990, Earth, as WKT2', byWkt(onSphere(sphericalMerc('Earth (2015) - Sphere / Ocentric / Mercator'), 6378136.6)), 'World Mercator'],
  ['IAU_2015:30190, Moon, as GDAL WKT1', byWkt(onSphere(merc1sp('Moon (2015) - Sphere / Ocentric / Mercator', 0, 1), 1737400)), 'Mercator'],
  ['IAU_2015:30190, Moon, as Esri WKT', byWkt(onSphere(esriMerc('Moon_2015_-_Sphere_Ocentric_Mercator', 0, 0, 0, 0, 'Mercator_Variant_A').replace('"Standard_Parallel_1",0', '"Scale_Factor",1.0'), 1737400)), 'Mercator'],
  ['IAU_2015:49990, Mars, as WKT2', byWkt(onSphere(sphericalMerc('Mars (2015) - Sphere / Ocentric / Mercator'), 3396190)), 'Mercator'],
  ['a Web Mercator of Mars', byWkt(onSphere(esriMerc('Mars_2000_Web_Mercator', 0, 0, 0, 0, 'Mercator_Auxiliary_Sphere'), 3396190)), 'Mercator'],
];

describe('Mercator grids of an ocean or the world', () => {
  it.each(REFUSED)('%s is refused by name', (_label, crs, grid) => {
    expect(crs.kind).toBe('projected');
    const v = validateCrsForMeasurement(crs);
    expect(v.validity).toBe('grid-only');
    expect(v.canDisplayMetric).toBe(false);
    expect(v.canSaveMeasurement).toBe(false);
    expect(v.severity).toBe('block');
    expect(v.reason).toBe(`${grid} grid units are not ground metres (the scale grows with latitude), so horizontal lengths, areas, slopes and volumes are refused.`);
    const ctx = spatialContextFrom(crs);
    expect(ctx.horizontalMetricRefused).toBe(true);
    expect(ctx.verticalMetricRefused).toBe(false);
    expect(ctx.metricClaimsPermitted).toBe(false);
    expect(horizontalGroundRefusal(ctx)).toBe(v.reason);
    expect(elevationWorkflowRefusal(ctx)).toBe(v.reason);
  });
});

describe('what a refused grid is told to do', () => {
  const next = (crs: ResolvedCrs): string => validateCrsForMeasurement(crs).suggestion;

  it.each([3395, 3857])('EPSG:%i, which the Export panel can reproject', (epsg) => {
    expect(next(byCode(epsg))).toBe('Reproject to a conformal local CRS (UTM, state plane) before measuring.');
  });

  it.each([
    ['EPSG:3832', byCode(3832)], ['EPSG:3349', byCode(3349)], ['EPSG:3994', byCode(3994)], ['EPSG:3752', byCode(3752)],
    ['ESRI:54004', byCode(54004)], ['no code', byWkt(merc1sp('unnamed', 0, 1))],
    ['the Moon', byWkt(onSphere(merc1sp('Moon', 0, 1), 1737400))],
  ] as const)('%s, which it cannot, is sent to another tool', (_label, crs) => {
    expect(next(crs)).toBe('Reproject with PROJ, GDAL or PDAL to a conformal local CRS (UTM, state plane), then open the result.');
  });
});

const WGS84_TM = `PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",0],PARAMETER["scale_factor",1],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1]`;
/** Grids made for one area. The scale range over the area of use, from PROJ, is in the label. */
const MEASURED: ReadonlyArray<readonly [string, ResolvedCrs]> = [
  ['EPSG:3000 Segara / NEIEZ, Mercator A, 0.997 to 1.000', byCode(3000, 'Segara / NEIEZ')],
  ['EPSG:3001 Batavia / NEIEZ, Mercator A, 0.997 to 1.009', byCode(3001, 'Batavia / NEIEZ')],
  ['EPSG:3002 Makassar / NEIEZ, Mercator A, 0.997 to 1.004', byCode(3002, 'Makassar / NEIEZ')],
  ['EPSG:5329 Segara (Jakarta) / NEIEZ', byCode(5329, 'Segara (Jakarta) / NEIEZ')],
  ['EPSG:5330 Batavia (Jakarta) / NEIEZ', byCode(5330, 'Batavia (Jakarta) / NEIEZ')],
  ['EPSG:5331 Makassar (Jakarta) / NEIEZ', byCode(5331, 'Makassar (Jakarta) / NEIEZ')],
  ['EPSG:5641 Brazil Mercator, Mercator B, 0.999 to 1.007', byCode(5641, 'SIRGAS 2000 / Brazil Mercator')],
  ['EPSG:3388 Caspian Sea Mercator, Mercator B, 0.935 to 1.089', byCode(3388, 'Pulkovo 1942 / Caspian Sea Mercator')],
  ['NEIEZ as WKT1', byWkt(merc1sp('Batavia / NEIEZ', 110, 0.997, 3900000, 900000))],
  ['NEIEZ as WKT2', byWkt(wkt2Merc('Batavia / NEIEZ', 110, 0.997, 3900000, 900000))],
  ['NEIEZ as Esri WKT', byWkt(esriMerc('Batavia_NEIEZ', 110, 4.45405154589748, 3900000, 900000))],
  ['Brazil Mercator as Esri WKT', byWkt(esriMerc('SIRGAS_2000_Brazil_Mercator', -43, -2, 5000000, 10000000))],
  ['NEIEZ with a vertical CRS', byWkt(`COMPD_CS["site",${merc1sp('Batavia / NEIEZ', 110, 0.997, 3900000, 900000)},VERT_CS["Height",VERT_DATUM["Unknown",2005],UNIT["metre",1],AXIS["Up",UP]]]`)],
  ['a site grid on a Mercator with its own origin', byWkt(merc1sp('Site grid', 104, 1, 50000, 50000))],
  ['UTM', byCode(32632, 'WGS 84 / UTM zone 32N')],
  ['a transverse Mercator with every offset zero', byWkt(`PROJCS["Site grid",${WGS84},${WGS84_TM}]`)],
  ['LV95, WKT naming Swiss_Oblique_Cylindrical', byWkt(`PROJCS["CH1903+ / LV95",${WGS84},PROJECTION["Swiss_Oblique_Cylindrical"],PARAMETER["latitude_of_center",46.9524055555556],PARAMETER["central_meridian",7.43958333333333],PARAMETER["false_easting",2600000],PARAMETER["false_northing",1200000],UNIT["metre",1]]`)],
  ['LV03, WKT naming Hotine_Oblique_Mercator', byWkt(`PROJCS["CH1903 / LV03",${WGS84},PROJECTION["Hotine_Oblique_Mercator_Azimuth_Center"],PARAMETER["latitude_of_center",46.9524055555556],PARAMETER["longitude_of_center",7.43958333333333],PARAMETER["azimuth",90],PARAMETER["rectified_grid_angle",90],PARAMETER["scale_factor",1],PARAMETER["false_easting",600000],PARAMETER["false_northing",200000],UNIT["metre",1]]`)],
  ['Malaysian RSO', byCode(3375, 'GDM2000 / Peninsula RSO')],
  ['Alaska zone 1', byCode(26931, 'NAD83 / Alaska zone 1')],
  ['Cassini', byCode(3377, 'GDM2000 / Johor Grid')],
  ['New Zealand Transverse Mercator', byCode(2193, 'NZGD2000 / New Zealand Transverse Mercator 2000')],
];

describe('grids made for one area', () => {
  it.each(MEASURED)('%s measures', (_label, crs) => {
    const v = validateCrsForMeasurement(crs);
    expect(v.validity).toBe('safe-metric');
    expect(v.canSaveMeasurement).toBe(true);
    const ctx = spatialContextFrom(crs);
    expect(ctx.horizontalMetricRefused).toBe(false);
    expect(horizontalGroundRefusal(ctx)).toBeNull();
    expect(elevationWorkflowRefusal(ctx)).toBeNull();
  });
});

describe('what a World Mercator scan is refused, and what it keeps', () => {
  const ctx = spatialContextFrom(byCode(3395));

  it('terrain analysis does not run, and does not take the Web Mercator scale', () => {
    const points = Float32Array.from([0, 0, 1, 50, 50, 2]);
    expect(() => deriveCoreParams(points, undefined, { context: () => ctx } as never, undefined, false, () => 4_800_000))
      .toThrow(/^World Mercator grid units are not ground metres/);
    expect(resolvedHorizontalUnitToMetres(ctx, null)).toBeUndefined();
  });

  it('Compare refuses it', () => {
    const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
    const epoch = (name: string) => ({
      name, sourceFormat: 'las' as const, positions: new Float32Array([0, 0, 1, 1, 1, 1]),
      metadata: { crs: { ...crsFromEpsg(3395), verticalDatum: 'NAVD88', verticalEpsg: 5703, verticalUnitToMetres: 1 } },
    });
    const p = prepareEpochFrames(svc, epoch('a.las'), epoch('b.las'));
    expect(p.comparable).toBe(false);
    expect(p.frameRefusal).toMatch(/^World Mercator/);
  });

  it('the workplane and the extent row state source units by name, and keep the height in metres', () => {
    const u = workplaneUnits(ctx);
    expect(u.horizontal).toBe('units');
    expect(u.vertical).toBe('m');
    expect(u.note).toBe('World Mercator grid units are not ground metres, so the grid is in source units.');
    const row = extentRowFor(100, 100, 10, { ...crsFromEpsg(3395), verticalUnitToMetres: 1 } as CrsInfo);
    expect(row.value).toBe('100 (source units) × 100 (source units) × 10.0 m');
    expect(row.title).toMatch(/World Mercator/);
  });
});

describe('points in World Mercator are still converted and written', () => {
  // cs2cs: UTM 32N (600000, 6650000) is World Mercator (1201319.3446, 8357182.2170).
  const one = (x: number, y: number) => ({ count: 1, x: Float64Array.from([x]), y: Float64Array.from([y]), z: Float64Array.from([7]) });

  it('to and from UTM, as PROJ does', () => {
    const to = reprojectGlobal(one(600000, 6650000), 32632, 3395);
    expect(to.transformed).toBe(true);
    expect(to.datumCaveat).toBeNull();
    expect(to.points.x[0]).toBeCloseTo(1201319.344628442, 3);
    expect(to.points.y[0]).toBeCloseTo(8357182.217038881, 3);
    const back = reprojectGlobal(one(1201319.344628442, 8357182.217038881), 3395, 32632);
    expect(back.transformed).toBe(true);
    expect(back.points.x[0]).toBeCloseTo(600000, 3);
    expect(back.points.y[0]).toBeCloseTo(6650000, 3);
  });

  it('a World Mercator scan is exported to UTM, with the log a Web Mercator scan gets', () => {
    const toUtm = (epsg: number) => convertCloud(new PointCloud({
      positions: Float32Array.from([0.344628442, 0.217038881, 7]), origin: [1201319, 8357182, 0],
      sourceFormat: 'las', name: 'survey.las', metadata: { crs: crsFromEpsg(epsg) },
    }), { format: 'las', crsMode: 'reproject', targetEpsg: 32632 });
    const { file, report } = toUtm(3395);
    expect(report.crsNote).toBe('reprojected EPSG:3395 → EPSG:32632');
    expect(report.log.map((l) => l.message.replace('3395', '3857'))).toEqual(toUtm(3857).report.log.map((l) => l.message));
    const h = parseLasHeader(file!.bytes.slice().buffer as ArrayBuffer);
    expect(h.crs?.epsg).toBe(32632);
    expect(h.min[0]).toBeCloseTo(600000, 2);
    expect(h.min[1]).toBeCloseTo(6650000, 2);
  });

  it.each([3395, 3857])('a LAS written in EPSG:%i keeps its code, unit and coordinates', (epsg) => {
    const cloud = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 10, 20, 1]), origin: [1201319, 8357182, 0],
      sourceFormat: 'las', name: 'survey.las', metadata: { crs: crsFromEpsg(epsg) },
    });
    const { file, report } = convertCloud(cloud, { format: 'las', crsMode: 'keep' });
    expect(report.ok).toBe(true);
    const h = parseLasHeader(file!.bytes.slice().buffer as ArrayBuffer);
    expect(h.crs?.epsg).toBe(epsg);
    expect(h.crs?.linearUnit).toBe('metre');
    expect(h.min[0]).toBeCloseTo(1201319, 2);
    expect(h.max[1]).toBeCloseTo(8357202, 2);
  });
});
