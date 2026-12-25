/**
 * Longitude and latitude that nothing in the source names keep their decimals
 * on every point export, and a file written from named lon/lat columns says so,
 * so a second export keeps them too.
 */
import { describe, expect, it } from 'vitest';
import { canBeDegrees } from '../src/io/possibleDegrees';
import { loadXyz } from '../src/io/loadXyz';
import { convertCloud } from '../src/convert/convertCloud';
import { exportCloudBytes, exportCloudBytesWithDigests } from '../src/io/exporters';
import { unknownCrs, localCrs } from '../src/geo/CoordinateTypes';

const N = 400;
const rows = Array.from({ length: N }, (_, i) => `${(-105.1234567 + (i % 20) * 1e-5).toFixed(7)},${(40.1234567 + Math.floor(i / 20) * 1e-5).toFixed(7)},1600.000`);
const text = (header: string): string => `${header ? `${header}\n` : ''}${rows.join('\n')}\n`;
const open = (t: string, name = 'list.csv') => loadXyz(new TextEncoder().encode(t).buffer as ArrayBuffer, name);
const distinct = (t: string): number => new Set(t.split('\n').filter((l) => /^-?\d/.test(l)).map((l) => l.split(/[ ,]+/).slice(0, 2).join(' '))).size;
const said = (b: Uint8Array): string => new TextDecoder().decode(b);

describe('canBeDegrees', () => {
  const at = (pts: number[][]) => (i: number, out: number[]): void => { out[0] = pts[i]![0]!; out[1] = pts[i]![1]!; };
  it('needs values in range and at least one finer than 0.001', () => {
    expect(canBeDegrees(1, at([[-105.1234567, 40.1234567]]))).toBe(true);
    expect(canBeDegrees(2, at([[1.234, 5.6], [2, 3.001]]))).toBe(false);
    expect(canBeDegrees(2, at([[10.12345, 20], [500000.1, 20]]))).toBe(false);
    expect(canBeDegrees(1, at([[10.12345, 90.5]]))).toBe(false);
    expect(canBeDegrees(0, at([]))).toBe(false);
    expect(canBeDegrees(1, at([[NaN, 1.23456]]))).toBe(false);
  });
});

describe('longitude and latitude nothing names', () => {
  for (const header of ['', 'x,y,z']) {
    it(`keeps every position in each format (header "${header}")`, async () => {
      const cloud = await open(text(header));
      for (const format of ['xyz', 'asc'] as const) {
        const out = convertCloud(cloud, { format });
        expect(distinct(said(out.file!.bytes)), format).toBe(N);
        expect(out.report.log.some((l) => l.message.includes('fit longitude and latitude'))).toBe(true);
      }
      for (const format of ['xyz', 'csv', 'ply'] as const) expect(distinct(said(exportCloudBytes(cloud, format, false))), format).toBe(N);
    });
  }
  it('keeps every position when a CRS record names no horizontal system', async () => {
    const cloud = await open(text(''));
    const crs = { ...unknownCrs(), kind: 'projected' as const };
    for (const format of ['xyz', 'csv', 'ply'] as const) expect(distinct(said(await exportCloudBytesWithDigests(cloud, format, false, { crs }))), format).toBe(N);
  });
  it('states the wider LAS step when x spans more than 200 units', async () => {
    const wide = Array.from({ length: 30 }, (_, i) => `${(-179.9123456 + i * 12.3456789).toFixed(7)},${(-60.1234567 + i * 4.1234567).toFixed(7)},10.000`);
    const out = convertCloud(await open(`${wide.join('\n')}\n`), { format: 'las' });
    const line = out.report.log.find((l) => l.message.includes('fit longitude and latitude'))?.message ?? '';
    expect(line).toMatch(/^X is written at 1\.\d+e-7 steps and Y at 1e-7 steps:/);
    const named = convertCloud(await open(`lon,lat,z\n${wide.join('\n')}\n`), { format: 'las' });
    expect(named.report.log.some((l) => /^X is written at 1\.\d+e-7 degree steps and Y at 1e-7 degree steps because the source names them/.test(l.message))).toBe(true);
  });
  it('keeps 3 decimals for a scan whose system is known to be local', async () => {
    const cloud = await open(text(''));
    for (const format of ['xyz', 'csv', 'ply', 'obj'] as const) {
      const positions = async (crs: ReturnType<typeof unknownCrs>): Promise<number> =>
        distinct(said(await exportCloudBytesWithDigests(cloud, format, false, { crs })).replace(/^v /gm, ''));
      expect(await positions(localCrs()), format).toBeLessThan(10);
      expect(await positions(unknownCrs()), format).toBe(N);
    }
  });
  it('keeps 3 decimals for a mesh, whose axes are lengths', async () => {
    const mesh = await open(text(''));
    Object.defineProperty(mesh, 'sourceFormat', { value: 'obj' });
    expect(distinct(said(exportCloudBytes(mesh, 'xyz', false)))).toBeLessThan(10);
  });
});

describe('named longitude and latitude, exported twice', () => {
  it('names the columns in the file, so the second export keeps every position', async () => {
    const cloud = await open(text('lon,lat,z'));
    for (const format of ['xyz', 'asc'] as const) {
      const first = said(convertCloud(cloud, { format }).file!.bytes);
      expect(first).toMatch(/# columns: lon lat z\n/);
      const again = await open(first, `list.${format}`);
      expect(again.metadata?.horizontalUnit?.unit).toBe('degree');
      expect(distinct(said(convertCloud(again, { format }).file!.bytes))).toBe(N);
    }
    const quick = said(exportCloudBytes(cloud, 'xyz', false, undefined, undefined, undefined, { epsg: null, crsName: null }));
    expect((await open(quick, 'quick.xyz')).metadata?.horizontalUnit?.unit).toBe('degree');
  });
});

describe('PLY and OBJ name the height unit no code states', () => {
  it('for heights in US survey feet beside a metre CRS', async () => {
    const cloud = await open(text(''));
    const crs = { ...unknownCrs(), kind: 'projected' as const, epsg: 32613, name: 'WGS 84 / UTM zone 13N', linearUnit: 'metre' as const, verticalUnitToMetres: 1200 / 3937 };
    for (const [format, lead] of [['ply', 'comment '], ['obj', '# ']] as const) {
      expect(said(await exportCloudBytesWithDigests(cloud, format, false, { crs })), format).toContain(`${lead}vertical-unit: EPSG:9003 US survey foot`);
      expect(said(await exportCloudBytesWithDigests(cloud, format, false, { crs: unknownCrs() })), format).not.toContain('vertical-unit');
    }
  });
});
