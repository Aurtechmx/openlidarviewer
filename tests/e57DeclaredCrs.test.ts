/**
 * The root `coordinateMetadata` of an E57 becomes the cloud's CRS: recognised
 * WKT resolves as LAS WKT does and reaches LAS 1.2 and 1.4 exports, an
 * unrecognised declaration is kept verbatim and unresolved, and a file that
 * declares nothing stays local metres.
 */
import { describe, it, expect } from 'vitest';
import { loadE57 } from '../src/io/loadE57';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import type { PointCloud } from '../src/model/PointCloud';
import { buildE57 } from './helpers/e57Writer';
import type { E57ScanSpec } from './helpers/e57Writer';

function utmWkt(zone: 12 | 13): string {
  return (
    `PROJCS["WGS 84 / UTM zone ${zone}N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,` +
    'AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],' +
    'UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]],' +
    'PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],' +
    `PARAMETER["central_meridian",${zone === 12 ? -111 : -105}],PARAMETER["scale_factor",0.9996],` +
    'PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1,AUTHORITY["EPSG","9001"]],' +
    `AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","326${zone}"]]`
  );
}

const station = (): E57ScanSpec => ({
  name: 'station',
  fields: [
    { name: 'cartesianX', type: 'float', values: [500100.25, 500102.5, 500104.75] },
    { name: 'cartesianY', type: 'float', values: [4400100.5, 4400101, 4400103.25] },
    { name: 'cartesianZ', type: 'float', values: [1500.5, 1501.25, 1502] },
  ],
});

async function reopen(cloud: PointCloud, format: 'las' | 'las14'): Promise<PointCloud> {
  const { file, report } = convertCloud(cloud, { format });
  expect(report.ok).toBe(true);
  const bytes = file!.bytes as Uint8Array;
  return loadLas(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'las', `out.${format}.las`);
}

describe('E57 declared CRS', () => {
  for (const zone of [12, 13] as const) {
    const epsg = 32600 + zone;

    it(`UTM ${zone}N WKT resolves to EPSG:${epsg} in metres`, async () => {
      const cloud = await loadE57(buildE57({ scans: [station()], coordinateMetadata: utmWkt(zone) }), `zone${zone}.e57`);
      const crs = cloud.metadata?.crs;
      expect(crs?.epsg).toBe(epsg);
      expect(crs?.source).toBe('wkt');
      expect(crs?.linearUnit).toBe('metre');
      expect(crs?.isGeographic).toBe(false);
      expect(crs?.formatSpecification).toBeUndefined();
      expect(crs?.wkt).toBe(utmWkt(zone));
    });

    for (const format of ['las', 'las14'] as const) {
      it(`UTM ${zone}N: ${format === 'las' ? 'LAS 1.2' : 'LAS 1.4'} export reopens as EPSG:${epsg}`, async () => {
        const cloud = await loadE57(buildE57({ scans: [station()], coordinateMetadata: utmWkt(zone) }), `zone${zone}.e57`);
        const back = await reopen(cloud, format);
        expect(back.metadata?.crs?.epsg).toBe(epsg);
      });
    }
  }

  it('reads a declaration written as escaped text, not CDATA', async () => {
    const cloud = await loadE57(
      buildE57({ scans: [station()], coordinateMetadata: utmWkt(13), coordinateMetadataEncoding: 'escaped' }),
      'escaped.e57',
    );
    expect(cloud.metadata?.crs?.epsg).toBe(32613);
  });

  it('reads an EPSG reference', async () => {
    const cloud = await loadE57(buildE57({ scans: [station()], coordinateMetadata: 'EPSG:32612' }), 'code.e57');
    expect(cloud.metadata?.crs?.epsg).toBe(32612);
    expect(cloud.metadata?.crs?.linearUnit).toBe('metre');
  });

  it('keeps an unrecognised declaration verbatim and unresolved, never local metres', async () => {
    const text = 'site grid 7, see survey control sheet';
    const cloud = await loadE57(buildE57({ scans: [station()], coordinateMetadata: text }), 'unknown.e57');
    const crs = cloud.metadata?.crs;
    expect(crs?.wkt).toBe(text);
    expect(crs?.epsg).toBeUndefined();
    expect(crs?.horizontalUnresolved).toBe(true);
    expect(crs?.linearUnit).toBe('unknown');
    expect(crs?.formatSpecification).toBeUndefined();
  });

  it('blank control: a file that declares nothing stays local metres', async () => {
    for (const coordinateMetadata of [undefined, '', '   ']) {
      const cloud = await loadE57(buildE57({ scans: [station()], coordinateMetadata }), 'blank.e57');
      const crs = cloud.metadata?.crs;
      expect(crs?.formatSpecification).toBe('E57');
      expect(crs?.localFrame).toBe(true);
      expect(crs?.linearUnit).toBe('metre');
      expect(crs?.epsg).toBeUndefined();
    }
  });
});
