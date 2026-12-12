/**
 * angularExportPrecision.test.ts
 *
 * A point list whose header names longitude and latitude holds degrees even
 * when no CRS is declared. Every route that writes x and y must keep them at
 * 1e-7 degree: two points 1e-5 degree apart were written at 3 decimals and
 * merged into one. Each of the seven routes is written and read back as
 * numbers, beside an EPSG:4326 control. The CRS stays unknown: no datum is
 * assigned, and the LAS file carries no CRS record.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { convertCloud } from '../src/convert/convertCloud';
import { exportCloudBytes, type ExportFormat } from '../src/io/exporters';
import type { PointCloud } from '../src/model/PointCloud';

function buf(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

const SOURCE = [[-105.123451, 39.765431, 125.25], [-105.123441, 39.765441, 126.5]];
const ROWS = SOURCE.map((p) => p.join(','));
const NAMED_NO_CRS = `lon,lat,z\n${ROWS.join('\n')}\n`;
const EPSG_4326 = `# OpenLiDARViewer XYZ export\n# crs: EPSG:4326\n# columns: x y z\n${SOURCE.map((p) => p.join(' ')).join('\n')}\n`;

/** The x, y and z of each record in a written text file, read as numbers. */
function readText(text: string, format: string): number[][] {
  let lines = text.split('\n');
  if (format === 'ply') lines = lines.slice(lines.indexOf('end_header') + 1);
  if (format === 'obj') lines = lines.filter((l) => l.startsWith('v ')).map((l) => l.slice(2));
  return lines
    .filter((l) => l.trim() !== '' && !l.startsWith('#'))
    .map((l) => l.trim().split(/[\s,]+/).slice(0, 3).map(Number))
    .filter((p) => p.length === 3 && p.every((v) => Number.isFinite(v)));
}

/** The x, y and z of each LAS record from its header scale and offset, and the X/Y scale. */
function readLas(bytes: Uint8Array): { points: number[][]; xyScale: [number, number]; hasCrsRecord: boolean } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataOffset = v.getUint32(96, true);
  const recordLength = v.getUint16(105, true);
  const count = v.getUint32(107, true);
  const scale = [0, 1, 2].map((a) => v.getFloat64(131 + a * 8, true));
  const offset = [0, 1, 2].map((a) => v.getFloat64(155 + a * 8, true));
  const points = Array.from({ length: count }, (_, i) => [0, 1, 2].map((a) => v.getInt32(dataOffset + i * recordLength + a * 4, true) * scale[a]! + offset[a]!));
  const hasCrsRecord = new TextDecoder('latin1').decode(bytes.subarray(0, dataOffset)).includes('LASF_Projection');
  return { points, xyScale: [scale[0]!, scale[1]!], hasCrsRecord };
}

interface Route { readonly name: string; readonly write: (cloud: PointCloud, resolvedIsGeographic: boolean) => number[][] }

const decoder = new TextDecoder();
const converterText = (format: 'xyz' | 'asc') => (cloud: PointCloud): number[][] => {
  const { file, report } = convertCloud(cloud, { format, crsMode: 'keep' });
  expect(file, JSON.stringify(report.log)).not.toBeNull();
  return readText(decoder.decode(file!.bytes), format);
};
const onScreen = (format: ExportFormat) => (cloud: PointCloud, resolvedIsGeographic: boolean): number[][] =>
  readText(decoder.decode(exportCloudBytes(cloud, format, resolvedIsGeographic)), format);

const ROUTES: readonly Route[] = [
  { name: 'Converter XYZ', write: converterText('xyz') },
  { name: 'Converter ASC', write: converterText('asc') },
  {
    name: 'Converter LAS 1.2',
    write: (cloud) => {
      const { file, report } = convertCloud(cloud, { format: 'las', crsMode: 'keep' });
      expect(file, JSON.stringify(report.log)).not.toBeNull();
      const las = readLas(file!.bytes);
      expect(las.xyScale[0]).toBeLessThanOrEqual(1e-7);
      expect(las.xyScale[1]).toBeLessThanOrEqual(1e-7);
      return las.points;
    },
  },
  { name: 'Points on screen XYZ', write: onScreen('xyz') },
  { name: 'Points on screen CSV', write: onScreen('csv') },
  { name: 'Points on screen PLY', write: onScreen('ply') },
  { name: 'Points on screen OBJ', write: onScreen('obj') },
];

function expectSource(got: number[][], label: string): void {
  expect(got.length, label).toBe(2);
  got.forEach((p, i) => {
    expect(Math.abs(p[0]! - SOURCE[i]![0]!), `${label} point ${i} x ${p[0]}`).toBeLessThanOrEqual(1e-7);
    expect(Math.abs(p[1]! - SOURCE[i]![1]!), `${label} point ${i} y ${p[1]}`).toBeLessThanOrEqual(1e-7);
    expect(Math.abs(p[2]! - SOURCE[i]![2]!), `${label} point ${i} z ${p[2]}`).toBeLessThanOrEqual(1e-3);
  });
  expect(got[0]![0] !== got[1]![0] || got[0]![1] !== got[1]![1], `${label}: the two points stay distinct`).toBe(true);
}

describe('longitude and latitude columns with no CRS', () => {
  it('load as degrees, with the CRS left unknown', async () => {
    const cloud = await loadXyz(buf(NAMED_NO_CRS));
    expect(cloud.metadata?.crs ?? null).toBeNull();
    expect(cloud.metadata?.horizontalUnit).toEqual({ unit: 'degree', basis: 'column-names', columns: ['lon', 'lat'] });
  });

  for (const route of ROUTES) {
    it(`keep 1e-7 degree through ${route.name}`, async () => {
      const cloud = await loadXyz(buf(NAMED_NO_CRS));
      // The viewer's resolved CRS for a file with none is not geographic.
      expectSource(route.write(cloud, false), route.name);
    });
  }

  it('write no CRS record into the LAS file', async () => {
    const cloud = await loadXyz(buf(NAMED_NO_CRS));
    const { file } = convertCloud(cloud, { format: 'las', crsMode: 'keep' });
    expect(readLas(file!.bytes).hasCrsRecord).toBe(false);
  });
});

describe('the EPSG:4326 control', () => {
  for (const route of ROUTES) {
    it(`keeps 1e-7 degree through ${route.name}`, async () => {
      const cloud = await loadXyz(buf(EPSG_4326));
      expect(cloud.metadata?.crs?.epsg).toBe(4326);
      expectSource(route.write(cloud, true), route.name);
    });
  }
});

describe('when the columns are not read as degrees', () => {
  it('lon and lat holding values outside degree range carry no degree unit', async () => {
    const cloud = await loadXyz(buf('lon,lat,z\n500000,4400000,125\n'));
    expect(cloud.metadata?.horizontalUnit).toBeUndefined();
  });

  it('easting and northing read before lon and lat carry no degree unit', async () => {
    const cloud = await loadXyz(buf('lon,lat,easting,northing,z\n-105.1,39.7,500000,4400000,125\n'));
    expect(cloud.metadata?.horizontalUnit).toBeUndefined();
  });

  it('lon and lat read beside one unpaired easting carry the degree unit', async () => {
    const cloud = await loadXyz(buf('easting,lon,lat,z\n500000,-105.1,39.7,125\n'));
    expect(cloud.metadata?.horizontalUnit?.columns).toEqual(['lon', 'lat']);
  });

  it('a file with no names carries no degree unit, whatever its values', async () => {
    const cloud = await loadXyz(buf(ROWS.join('\n')));
    expect(cloud.metadata?.horizontalUnit).toBeUndefined();
  });
});
