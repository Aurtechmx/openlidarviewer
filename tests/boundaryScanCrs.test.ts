/**
 * boundaryScanCrs.test.ts: which scans take a boundary file, from the
 * coordinate system text a scan carries, through the reader and the service
 * the app uses.
 */
import { describe, it, expect } from 'vitest';
import { crsFromEpsg, crsFromWkt } from '../src/io/crs';
import { CrsService } from '../src/geo/CrsService';
import { boundaryTarget } from '../src/app/areaAnalysis';

const viewer = { streamingCloud: { kind: 'copc' }, streamingDecoder: {}, clouds: () => [] } as never;
const CODE = ',AUTHORITY["EPSG","32613"]';
const wkt1 = (name: string, base: string, datum: string, code = CODE): string => `PROJCS["${name}",GEOGCS["${base}",DATUM["${datum}",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-105.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]${code}]`;
const wkt2 = (base: string, frame: string): string => `PROJCRS["WGS 84 / UTM zone 13N",BASEGEOGCRS["${base}",${frame}],CONVERSION["UTM zone 13N",METHOD["Transverse Mercator",ID["EPSG",9807]],PARAMETER["Longitude of natural origin",-105,ANGLEUNIT["degree",0.0174532925199433]]],CS[Cartesian,2],AXIS["(E)",east],AXIS["(N)",north],LENGTHUNIT["metre",1],ID["EPSG",32613]]`;
const ENSEMBLE = 'ENSEMBLE["World Geodetic System 1984 ensemble",MEMBER["World Geodetic System 1984 (G2139)"],ELLIPSOID["WGS 84",6378137,298.257223563],ENSEMBLEACCURACY[2.0]]';
const ELLIPSOID = 'ELLIPSOID["WGS 84",6378137,298.257223563]';

function target(info: ReturnType<typeof crsFromWkt>) {
  const crs = new CrsService();
  crs.resolveForScan({ name: 'scan.copc.laz', detected: info, source: 'copc-meta' });
  return boundaryTarget(viewer, crs as never);
}

describe('a scan in a WGS 84 UTM zone', () => {
  const accepted: Array<[string, string]> = [
    ['OGC names', wkt1('WGS 84 / UTM zone 13N', 'WGS 84', 'WGS_1984')],
    ['Esri names', wkt1('WGS_1984_UTM_Zone_13N', 'GCS_WGS_1984', 'D_WGS_1984')],
    ['an Esri realization', wkt1('WGS_1984_UTM_Zone_13N', 'GCS_WGS_1984_(G1762)', 'D_WGS_1984_(G1762)')],
    ['a base system with no name', wkt1('WGS 84 / UTM zone 13N', 'unknown', 'WGS_1984')],
    ['neither base nor datum named', wkt1('WGS 84 / UTM zone 13N', 'unknown', 'Unknown based on WGS 84 ellipsoid')],
    ['WKT2 with a datum ensemble', wkt2('WGS 84', ENSEMBLE)],
    ['WKT2 with one realization', wkt2('WGS 84 (G2139)', `DATUM["World Geodetic System 1984 (G2139)",${ELLIPSOID}]`)],
    ['a compound with heights on another datum', `COMPD_CS["both",${wkt1('WGS 84 / UTM zone 13N', 'WGS 84', 'WGS_1984')},VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["metre",1],AUTHORITY["EPSG","5703"]]]`],
  ];
  for (const [what, wkt] of accepted) {
    it(`is accepted with ${what}`, () => { expect(target(crsFromWkt(wkt))).toMatchObject({ epsg: 32613, metresPerUnit: 1 }); });
  }
  it('is accepted from its code alone', () => { expect(target(crsFromEpsg(32613))).toMatchObject({ epsg: 32613 }); });
});

describe('a scan whose text does not state a WGS 84 UTM zone', () => {
  const refused: Array<[string, string, RegExp]> = [
    ['another datum under the zone\'s code', wkt1('NAD83 / UTM zone 13N', 'NAD83', 'North_American_Datum_1983'), /EPSG:32613, a WGS 84 UTM zone, but its text names the datum NAD83\. No datum shift/],
    ['a base system called unknown on another datum', wkt1('x', 'unknown', 'North_American_Datum_1983'), /names the datum North_American_Datum_1983\./],
    ['a WGS 84 name over another datum', wkt1('x', 'WGS 84', 'D_North_American_1983'), /names the datum D_North_American_1983\./],
    ['no name but another ellipsoid', wkt1('x', 'unknown', 'Unknown based on GRS80 ellipsoid'), /Unknown based on GRS80 ellipsoid/],
    ['WGS 72', wkt1('x', 'GCS_WGS_1972', 'D_WGS_1972'), /GCS_WGS_1972/],
    ['a sphere', wkt1('x', 'GCS_WGS_1984_Major_Auxiliary_Sphere', 'D_WGS_1984_Major_Auxiliary_Sphere'), /Sphere/],
    ['a zone\'s code on coordinates in feet', wkt1('x', 'WGS 84', 'WGS_1984').replace('UNIT["Meter",1.0]', 'UNIT["Foot_US",0.3048006096012192]'), /not in metres/],
    ['no code', wkt1('WGS_1984_UTM_Zone_13N', 'GCS_WGS_1984', 'D_WGS_1984', ''), /WGS_1984_UTM_Zone_13N, but gives no EPSG code\. If .* choose it under Override/],
    ['another system', wkt1('NAD83 / UTM zone 13N', 'NAD83', 'North_American_Datum_1983', ',AUTHORITY["EPSG","26913"]'), /This scan is in NAD83 \/ UTM zone 13N \(EPSG:26913\)\.$/],
  ];
  for (const [what, wkt, says] of refused) {
    it(`is refused: ${what}`, () => {
      const t = target(crsFromWkt(wkt));
      expect(t).toMatchObject({ code: 'frame.unsupported', refusal: expect.stringMatching(says) });
    });
  }
});
