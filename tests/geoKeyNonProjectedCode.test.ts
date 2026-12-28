/**
 * A projected CRS whose code the EPSG table says is not projected gets no
 * unit, and no override can make it one.
 *
 * GeoKeys with model type 1 (projected) and ProjectedCRSGeoKey 3072 holding
 * the geographic code 4326 or 4269, or the vertical code 5703, plus
 * ProjLinearUnitsGeoKey 3076=9001, resolved to a projected CRS in metres and
 * passed as safe-metric: degrees read as metres. The unit is now withheld with
 * a note. An override that names a code with a kind the table contradicts
 * resolves to an unknown CRS even when the file names the same kind.
 *
 * Model type 1 with only GeodeticCRSGeoKey 2048 and a 3076 is left as it was:
 * the 3076 is an explicit declaration there.
 *
 * The file writers take the kind of the code from the EPSG table: a scan whose
 * 3072 holds 4326 is written as one whose 2048 holds it.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { las14Availability } from '../src/convert/las14Availability';
import { hasLossLabel } from '../src/convert/lossText';
import type { ConvertFormat, ConvertOptions } from '../src/convert/types';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { exportCloudBytesWithDigests } from '../src/io/exporters';
import { parseLasHeader } from '../src/io/lasHeader';
import { loadXyz } from '../src/io/loadXyz';
import { PointCloud } from '../src/model/PointCloud';
import { geoKeyPayload as geoKeys, memoryPort } from './helpers/crsTestKit';
import { crsFromEpsg, crsFromGeoTiff, crsFromWkt, type CrsInfo } from '../src/io/crs';

const read = (keys: readonly (readonly [number, number])[]) => crsFromGeoTiff(geoKeys(keys), null, null);

function open(detected: CrsInfo): CrsService {
  const svc = new CrsService(memoryPort());
  svc.resolveForScan({ name: 'f.las', detected, source: 'las-vlr' });
  return svc;
}

describe('3072 holding a code the table says is not projected', () => {
  it.each([
    [4326, 'a geographic CRS'],
    [4269, 'a geographic CRS'],
    [5703, 'a vertical CRS'],
  ])('model type 1 + 3072=%i + 3076=9001 withholds the unit', (epsg, what) => {
    const crs = read([[1024, 1], [3072, epsg], [3076, 9001]]);
    expect(crs.isGeographic).toBe(false);
    expect(crs.linearUnit).toBe('unknown');
    expect(crs.linearUnitToMetres).toBe(1);
    expect(crs.linearUnitNote).toBe(`ProjectedCRSGeoKey (3072) holds EPSG:${epsg}, ${what}, not a projected one; the linear unit is withheld`);
    const svc = open(crs);
    expect(svc.validation().validity).not.toBe('safe-metric');
    expect(svc.validation().canSaveMeasurement).toBe(false);
    expect(svc.context().metricClaimsPermitted).toBe(false);
  });

  it('the same without a 3076 has no unit either, and says why', () => {
    const crs = read([[1024, 1], [3072, 4326]]);
    expect(crs.linearUnit).toBe('unknown');
    expect(crs.linearUnitNote).toContain('holds EPSG:4326, a geographic CRS');
  });

  it('a projected code in 3072 is unchanged', () => {
    const crs = read([[1024, 1], [3072, 32612], [3076, 9001]]);
    expect(crs.linearUnit).toBe('metre');
    expect(crs.linearUnitNote).toBeUndefined();
  });

  it('model type 1 + 2048=4326 + 3076=9001 (no 3072) is left as it was', () => {
    const crs = read([[1024, 1], [2048, 4326], [3076, 9001]]);
    expect(crs.linearUnit).toBe('metre');
    expect(open(crs).validation().validity).toBe('safe-metric');
  });
});

describe('an override whose kind the table contradicts resolves unknown', () => {
  it('a confirmed "projected 4269" on a file that also says projected 4269', () => {
    const file = read([[1024, 1], [2048, 4269], [3076, 9001]]);
    const svc = open(file);
    svc.setOverride({ override: { epsg: 4269, kind: 'projected' }, detected: file, source: 'user-override' });
    const crs = svc.current()!;
    expect(crs.kind).toBe('unknown');
    expect(crs.name).toBe('EPSG:4269 (the code is a geographic CRS, not projected)');
    expect(crs.epsg).toBeUndefined();
    expect(svc.context().metricClaimsPermitted).toBe(false);
    expect(svc.validation().validity).not.toBe('safe-metric');
  });

  it('a confirmed "projected 5703" on a file whose 3072 holds 5703', () => {
    const file = read([[1024, 1], [3072, 5703], [3076, 9001]]);
    const svc = open(file);
    svc.setOverride({ override: { epsg: 5703, kind: 'projected' }, detected: file, source: 'user-override', persist: false });
    expect(svc.current()!.kind).toBe('unknown');
    expect(svc.current()!.name).toBe('EPSG:5703 (the code is a vertical CRS, not projected)');
  });

  it('a session "projected 6349" (a compound code) on a stream that declares 6349', () => {
    const file = crsFromEpsg(6349);
    const svc = open(file);
    svc.setOverride({ override: { epsg: 6349, kind: 'projected' }, detected: file, source: 'user-override', persist: false });
    expect(svc.current()!.kind).toBe('unknown');
    expect(svc.current()!.name).toBe('EPSG:6349 (the code is a compound CRS, not projected)');
  });

  it('a confirmed pick the table agrees with is unchanged', () => {
    const file = read([[1024, 1], [3072, 32612], [3076, 9001]]);
    const svc = open(file);
    svc.setOverride({ override: { epsg: 32612, kind: 'projected' }, detected: file, source: 'user-override' });
    expect(svc.current()!.kind).toBe('projected');
    expect(svc.current()!.linearUnit).toBe('metre');
    expect(svc.context().metricClaimsPermitted).toBe(true);
  });
});

describe('the writers of a scan in degrees whose geographic code stands in 3072', () => {
  type Keys = readonly (readonly [number, number])[];
  const cloudOf = (crs: CrsInfo | undefined, origin: [number, number, number] = [-117.1234567, 36.7654321, 10]): PointCloud =>
    new PointCloud({ positions: Float32Array.from([0, 0, 0, 0.0012345, 0.0023456, 1]), origin, sourceFormat: 'las', name: 'degrees.las', metadata: { crs } });
  const text = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes);
  const FORMATS: readonly ConvertFormat[] = ['xyz', 'asc', 'las', 'las14'];
  const QUICK = ['xyz', 'csv', 'ply', 'obj'] as const;
  /** What a file states and holds, without its log: the bytes, and the .prj beside a text file. */
  const written = (crs: CrsInfo, format: ConvertFormat, more: Partial<ConvertOptions> = {}): { text: string; prj?: string } => {
    const { file, report } = convertCloud(cloudOf(crs), { format, ...more });
    expect(report.ok, `${format} ${JSON.stringify(report.log)}`).toBe(true);
    return { text: text(file!.bytes), prj: file!.prj };
  };
  /** The quick buttons of the app: the resolved CRS decides, and says whether it is geographic. */
  const quick = async (crs: CrsInfo, format: (typeof QUICK)[number], origin?: [number, number, number]): Promise<string> => {
    const resolved = resolvedFromCrsInfo(crs, 'las-vlr')!;
    return text(await exportCloudBytesWithDigests(cloudOf(crs, origin), format, resolved.kind === 'geographic', { crs: resolved }));
  };
  const rows = (file: string): string[] => file.split('\n').filter((l) => /^(v )?-?\d/.test(l) || /^(x|lon),/.test(l));

  const PAIRS: readonly (readonly [string, Keys, Keys])[] = [
    ['model type 1', [[1024, 1], [3072, 4326], [4099, 9001]], [[1024, 2], [2048, 4326], [4099, 9001]]],
    ['no model type', [[3072, 4326], [4099, 9001]], [[1024, 2], [2048, 4326], [4099, 9001]]],
    ['a unit key in metres', [[1024, 1], [3072, 4326], [3076, 9001], [4099, 9001]], [[1024, 2], [2048, 4326], [4099, 9001]]],
    ['the code in 2048 too', [[1024, 1], [2048, 4326], [3072, 4326], [4099, 9001]], [[1024, 2], [2048, 4326], [4099, 9001]]],
    ['NAD83', [[1024, 1], [3072, 4269], [4099, 9001]], [[1024, 2], [2048, 4269], [4099, 9001]]],
  ];

  it.each(PAIRS)('converts it as the record whose 2048 holds the code (%s)', (_what, inProjected, inGeographic) => {
    for (const format of FORMATS) {
      expect(written(read(inProjected), format), format).toEqual(written(read(inGeographic), format));
      const resolved = resolvedFromCrsInfo(read(inProjected), 'las-vlr');
      expect(written(read(inProjected), format, { resolvedSourceCrs: resolved }), format).toEqual(written(read(inGeographic), format));
    }
  });

  it('writes 7 decimals in XYZ and ASC', () => {
    const crs = read([[1024, 1], [3072, 4326], [4099, 9001]]);
    for (const format of ['xyz', 'asc'] as const) expect(rows(written(crs, format).text)[0], format).toBe('-117.1234567 36.7654321 10.000');
  });

  it('writes a LAS scale of 1e-7 and the geographic keys', () => {
    const { file } = convertCloud(cloudOf(read([[1024, 1], [3072, 4326], [4099, 9001]])), { format: 'las' });
    const header = parseLasHeader(file!.bytes.slice().buffer as ArrayBuffer);
    expect(header.scale).toEqual([1e-7, 1e-7, 0.001]);
    expect(header.crs).toMatchObject({ epsg: 4326, isGeographic: true });
  });

  it('keeps the decimals of every point when one lies out of the range of degrees', async () => {
    const crs = read([[1024, 1], [3072, 4326], [4099, 9001]]);
    const cloud = new PointCloud({ positions: Float32Array.from([0, 0, 0, 0, 100, 0]), origin: [-117.1234567, 36.7654321, 10], sourceFormat: 'las', name: 'stray.las', metadata: { crs } });
    expect(rows(text(convertCloud(cloud, { format: 'xyz' }).file!.bytes))[0]).toBe('-117.1234567 36.7654321 10.000');
    expect(rows(text(await exportCloudBytesWithDigests(cloud, 'ply', false, { crs: resolvedFromCrsInfo(crs, 'las-vlr')! })))[0]).toMatch(/^-117\.1234567 36\.7654321 10\.000/);
  });

  it.each(PAIRS)('gives the quick exports their decimals and the CSV its axis names (%s)', async (_what, inProjected, inGeographic) => {
    for (const format of QUICK) expect(rows(await quick(read(inProjected), format)), format).toEqual(rows(await quick(read(inGeographic), format)));
    expect(rows(await quick(read(inProjected), 'csv'))).toEqual(['lon,lat,z', '-117.1234567,36.7654321,10.000', '-117.1222222,36.7677777,11.000']);
  });

  it('gives a code on its own, as an E57 header holds it, the same decimals once it is resolved', async () => {
    const crs = { ...crsFromEpsg(4326), e57Header: true as const, verticalLinearUnit: 'metre' as const, verticalUnitToMetres: 1 };
    const resolved = resolvedFromCrsInfo(crs, 'las-vlr')!;
    expect(resolved.source).toBe('e57-header');
    expect(rows(written(crs, 'xyz', { resolvedSourceCrs: resolved }).text)[0]).toBe('-117.1234567 36.7654321 10.000');
    expect(rows(await quick(crs, 'xyz'))[0]).toBe('-117.1234567 36.7654321 10.000');
  });

  it('keeps LAS 1.4 available, as for the record whose 2048 holds the code', () => {
    const resolved = resolvedFromCrsInfo(read([[1024, 1], [3072, 4326], [4099, 9001]]), 'las-vlr');
    expect(las14Availability({ mode: 'keep', sourceEpsg: 4326, sourceWkt: null, targetEpsg: null, sourceCrs: resolved })).toEqual({ ok: true });
  });

  it('keeps the fine decimals of degrees when the geographic code is the base of a projection with no unit', async () => {
    // Model type 1 with 2048 alone names the base CRS; the values fit degrees and no key says otherwise.
    const base = read([[1024, 1], [2048, 4326], [4099, 9001]]);
    expect(rows(written(base, 'xyz').text)[0]).toBe('-117.1234567 36.7654321 10.000');
    expect(rows(await quick(base, 'xyz'))[0]).toBe('-117.1234567 36.7654321 10.000');
    const why = 'X and Y are written at 1e-7 steps: EPSG:4326 is not a projected CRS, the source gives no unit that can be used, and the values fit longitude and latitude.';
    expect(convertCloud(cloudOf(base), { format: 'xyz' }).report.log.map((l) => l.message)).toContain(why);
    const las = convertCloud(cloudOf(base), { format: 'las' });
    expect(las.report.log.map((l) => l.message)).toContain(why);
    expect(parseLasHeader(las.file!.bytes.slice().buffer as ArrayBuffer).scale).toEqual([1e-7, 1e-7, 0.001]);
    const projected = convertCloud(cloudOf(base, [500000.1234, 4100000.5678, 10]), { format: 'xyz' });
    expect(rows(text(projected.file!.bytes))[0]).toBe('500000.123 4100000.568 10.000');
  });

  it('leaves a projected record as it is', async () => {
    const at: [number, number, number] = [500000.1234, 4100000.5678, 10];
    const wkt = 'PROJCS["Site grid",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]],PROJECTION["Transverse_Mercator"],UNIT["metre",1]]';
    for (const crs of [read([[1024, 1], [3072, 32612], [3076, 9001]]), read([[1024, 1], [2048, 4326], [3072, 32612], [3076, 9001]]), read([[1024, 1], [2048, 4326], [3076, 9001]]), crsFromWkt(wkt)]) {
      const { file } = convertCloud(cloudOf(crs, at), { format: 'xyz' });
      expect(rows(text(file!.bytes))[0], crs.name).toBe('500000.123 4100000.568 10.000');
      for (const format of QUICK) expect(rows(await quick(crs, format, at)).join(' '), `${crs.name} ${format}`).toMatch(/500000\.123[ ,]4100000\.568[ ,]/);
    }
    const { file } = convertCloud(cloudOf(read([[1024, 1], [3072, 32612], [3076, 9001]]), at), { format: 'las' });
    expect(parseLasHeader(file!.bytes.slice().buffer as ArrayBuffer)).toMatchObject({ scale: [0.001, 0.001, 0.001], crs: { epsg: 32612, isGeographic: false } });
  });

  it('writes an assigned code in degrees as degrees, whichever key of the scan holds it', () => {
    for (const keys of [[[1024, 1], [2048, 4326]], [[1024, 1], [2048, 4326], [4099, 9001]], [[1024, 1], [3072, 4326], [4099, 9001]], [[1024, 2], [2048, 4326], [4099, 9001]]] as Keys[]) {
      const as = (format: ConvertFormat): Uint8Array => {
        const { file, report } = convertCloud(cloudOf(read(keys)), { format, crsMode: 'assign', targetEpsg: 4326 });
        expect(report.ok, `${format} ${JSON.stringify(report.log)}`).toBe(true);
        return file!.bytes;
      };
      const what = JSON.stringify(keys);
      for (const format of ['xyz', 'asc'] as const) expect(rows(text(as(format)))[0], `${format} ${what}`).toMatch(/^-117\.1234567 36\.7654321 10\.000/);
      expect(parseLasHeader(as('las').slice().buffer as ArrayBuffer), what).toMatchObject({ scale: [1e-7, 1e-7, 0.001], crs: { epsg: 4326, isGeographic: true } });
    }
  });
});

describe('the writers of a scan whose coordinates are no degrees and whose record gives a geographic code', () => {
  type Keys = readonly (readonly [number, number])[];
  const HEIGHTS: Keys = [[4096, 5703], [4099, 9001]];
  const RECORDS: readonly (readonly [string, Keys])[] = [
    ['2048 and a unit', [[1024, 1], [2048, 4269], [3076, 9001], ...HEIGHTS]],
    ['2048 beside a user-defined 3072', [[1024, 1], [2048, 4269], [3072, 32767], [3076, 9001], ...HEIGHTS]],
    ['2048 and no unit', [[1024, 1], [2048, 4269], [3072, 32767], ...HEIGHTS]],
    ['3072 and a unit', [[1024, 1], [3072, 4269], [3076, 9001], ...HEIGHTS]],
    ['3072 and no unit', [[1024, 1], [3072, 4269], ...HEIGHTS]],
  ];
  const cloudOf = (crs: CrsInfo | undefined, origin: [number, number, number] = [500000.1234, 4100000.5678, 10]): PointCloud =>
    new PointCloud({ positions: Float32Array.from([0, 0, 0, 10, 20, 1]), origin, sourceFormat: 'las', name: 'grid.las', metadata: { crs } });
  const text = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes);
  const convert = (crs: CrsInfo, format: ConvertFormat, more: Partial<ConvertOptions> = {}) =>
    convertCloud(cloudOf(crs), { format, resolvedSourceCrs: resolvedFromCrsInfo(crs, 'las-vlr'), ...more });

  it.each(RECORDS)('writes no definition and no code beside XYZ and ASC (%s)', async (_what, keys) => {
    for (const format of ['xyz', 'asc'] as const) {
      const { file, report } = convert(read(keys), format);
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(file!.prj, format).toBeUndefined();
      expect(text(file!.bytes), format).toMatch(/\n?500000\.123 4100000\.568 10\.000/);
      expect(text(file!.bytes), format).not.toMatch(/^# crs: .*4269/m);
      expect(report.crsNote).toContain('no horizontal CRS identified');
      expect(report.log.map((l) => l.message)).toContain('The source gives EPSG:4269, which is defined in degrees, and its coordinates are not degrees: the code is not written.');
      // Opened again, the coordinates are not taken for degrees.
      const again = await loadXyz(file!.bytes.slice().buffer as ArrayBuffer, `grid.${format}`);
      expect(again.metadata?.crs?.isGeographic ?? false).toBe(false);
      expect(again.metadata?.crs?.epsg).toBeUndefined();
    }
  });

  it.each(RECORDS)('writes no horizontal system in LAS, and says that it is left out (%s)', (_what, keys) => {
    const crs = read(keys);
    for (const format of ['las', 'las14'] as const) {
      const { file, report } = convert(crs, format);
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      const header = parseLasHeader(file!.bytes.slice().buffer as ArrayBuffer);
      expect(header.scale, format).toEqual([0.001, 0.001, 0.001]);
      expect(header.crs?.epsg, format).toBeUndefined();
      expect(header.crs?.isGeographic ?? false, format).toBe(false);
      expect(text(file!.bytes), format).not.toContain('GEOGCS');
      expect(report.crsNote, format).toContain('no horizontal CRS identified');
    }
  });

  /** The GeoKeys of a LAS 1.2 file. */
  const keysOf = (bytes: Uint8Array): [number, number][] => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(100, true) === 0 || view.getUint16(227 + 18, true) !== 34735) return [];
    return Array.from({ length: view.getUint16(281 + 6, true) }, (_, k) => [view.getUint16(289 + k * 8, true), view.getUint16(295 + k * 8, true)]);
  };

  it('keeps the unit, the height unit and the vertical CRS in LAS 1.2 under the code for a user-defined system', () => {
    const feet = read([[1024, 1], [2048, 4269], [3076, 9003], [4096, 6360], [4099, 9003]]);
    const { file, report } = convert(feet, 'las');
    expect(keysOf(file!.bytes)).toEqual([[1024, 32767], [3076, 9003], [4096, 6360], [4099, 9003]]);
    const crs = parseLasHeader(file!.bytes.slice().buffer as ArrayBuffer).crs!;
    expect(crs).toMatchObject({ linearUnit: 'us-survey-foot', isGeographic: false, verticalEpsg: 6360, verticalLinearUnit: 'us-survey-foot' });
    expect(crs.epsg).toBeUndefined();
    expect(report.log.map((l) => l.message)).toContain(
      'The LAS 1.2 output records a coordinate system by its EPSG code only, and the source gives no other: the file states x and y in US survey feet, heights in US survey feet and the vertical CRS EPSG:6360, and no coordinate system.',
    );
    // The height unit alone.
    expect(keysOf(convert(read([[1024, 1], [2048, 4269], [3072, 32767], [4099, 9001]]), 'las').file!.bytes)).toEqual([[1024, 32767], [4099, 9001]]);
    // Nothing to hold, so no record.
    expect(keysOf(convert(read([[1024, 1], [2048, 4269], [3072, 32767]]), 'las').file!.bytes)).toEqual([]);
  });

  it('names the units and heights LAS 1.2 leaves out for degrees and for local coordinates', () => {
    const degrees: CrsInfo = { source: 'wkt', name: 'Site geographic', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true, verticalLinearUnit: 'us-survey-foot', verticalUnitToMetres: 1200 / 3937, verticalEpsg: 6360 };
    const local: CrsInfo = { source: 'wkt', name: 'Plant grid', linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937, isGeographic: false, localFrame: true, verticalLinearUnit: 'us-survey-foot', verticalUnitToMetres: 1200 / 3937 };
    for (const [crs, at, unit] of [[degrees, [-117.5, 36.5, 10], false], [local, [100, 200, 10], true]] as const) {
      const { file, report } = convertCloud(cloudOf(crs, [...at]), { format: 'las', lossPolicy: {} });
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(keysOf(file!.bytes), crs.name).toEqual([]);
      const said = report.log.map((l) => l.message);
      expect(said, crs.name).toContain('The LAS 1.2 output records a coordinate system by its EPSG code only, and the source gives none: the file is written without a coordinate system.');
      expect(said, crs.name).toContain('The source gives its heights in US survey feet, which the file does not state.');
      expect(said.includes('The file does not state the horizontal unit of the source.'), crs.name).toBe(unit);
      expect(said.includes('The source gives the vertical CRS EPSG:6360, which the file does not state.'), crs.name).toBe(!unit);
      const codes = report.losses!.map((l) => l.fieldCode);
      expect(codes, crs.name).toEqual(expect.arrayContaining(['crs.record.omitted', 'crs.vertical.assumed']));
      expect(codes.includes('crs.unit.omitted'), crs.name).toBe(unit);
    }
  });

  it.each(RECORDS)('lists the code left out, and writes nothing when losses are refused (%s)', (_what, keys) => {
    // With no name and no heights the code is all the record gives.
    const crs = read(keys.filter(([key]) => key < 4096));
    for (const format of ['las', 'las14', 'xyz', 'asc'] as const) {
      const { report } = convert(crs, format, { lossPolicy: {} });
      expect(report.losses!.filter((l) => l.fieldCode === 'crs.code.omitted'), format)
        .toMatchObject([{ kind: 'dropped', count: 1, countBasis: 'file', certainty: 'known', reversible: false, remedy: 'keep-source' }]);
      const strict = convert(crs, format, { lossPolicy: { strict: true } });
      expect(strict.file, format).toBeNull();
      expect(strict.report.withheld!.map((w) => w.fieldCode), format).toContain('crs.code.omitted');
      expect(convert(crs, format, { lossPolicy: {}, crsMode: 'assign', targetEpsg: 26911 }).report.losses?.map((l) => l.fieldCode) ?? [], format).not.toContain('crs.code.omitted');
    }
    expect(hasLossLabel('crs.code.omitted')).toBe(true);
  });

  it('does not say that the source gives no code, nor that a file with no name names the system', () => {
    const crs = read(RECORDS[0]![1]);
    const log = (format: ConvertFormat, more: Partial<ConvertOptions> = {}): string[] => convert(crs, format, more).report.log.map((l) => l.message);
    expect(log('las')).toContain('The LAS 1.2 output records a coordinate system by its EPSG code only, and the source gives no other: the file states x and y in metres, heights in metres and the vertical CRS EPSG:5703, and no coordinate system.');
    expect(log('las14')).toContain('The source gives neither another EPSG code nor a WKT: the file is written without a coordinate system.');
    expect(log('xyz')).toContain('The file does not state the horizontal unit of the source.');
  });

  it.each(RECORDS)('lists the code as replaced when another is assigned or typed as the source (%s)', (_what, keys) => {
    const crs = read(keys);
    const BASE = 'EPSG:4269, the geographic CRS the source gives as the base of its projection, is replaced by';
    for (const [more, message] of [
      [{ crsMode: 'assign', targetEpsg: 26911 }, `${BASE} NAD83 / UTM zone 11N without moving points.`],
      [{ crsMode: 'reproject', sourceEpsg: 26911, targetEpsg: 4326 }, `${BASE} the source code given, NAD83 / UTM zone 11N.`],
    ] as const) {
      const { report } = convert(crs, 'las', { ...more, lossPolicy: {} });
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(report.log.map((l) => l.message)).toContain(message);
      expect(report.losses!.filter((l) => l.fieldCode === 'crs.replaced')).toMatchObject([{ kind: 'reinterpreted', certainty: 'known', reversible: false }]);
      expect(report.losses!.map((l) => l.fieldCode)).not.toContain('crs.code.omitted');
    }
    // The base code itself, assigned, takes the place of the unit alone.
    const { report } = convert(crs, 'las', { crsMode: 'assign', targetEpsg: 4269, lossPolicy: {} });
    const unit = report.log.filter((l) => l.message.startsWith('The horizontal unit the source states is replaced by that of '));
    expect(unit).toHaveLength(crs.linearUnit === 'metre' ? 1 : 0);
    expect(report.losses!.some((l) => l.fieldCode === 'crs.replaced')).toBe(unit.length > 0);
  });

  it('says before the export that LAS 1.4 has no definition for a code in degrees beside a unit in metres', () => {
    const sourceCrs = resolvedFromCrsInfo(read(RECORDS[0]![1]), 'las-vlr');
    const can = las14Availability({ mode: 'keep', sourceEpsg: 4269, sourceWkt: null, targetEpsg: null, sourceCrs });
    expect(can).toMatchObject({ ok: false, message: expect.stringContaining('EPSG:4269 is defined in degrees, but the source gives its coordinates in metres.') });
  });

  it.each(RECORDS)('gives the quick exports 3 decimals and the CSV its x and y (%s)', async (_what, keys) => {
    const resolved = resolvedFromCrsInfo(read(keys), 'las-vlr')!;
    for (const format of ['xyz', 'csv', 'ply', 'obj'] as const) {
      const out = text(await exportCloudBytesWithDigests(cloudOf(read(keys)), format, false, { crs: resolved }));
      expect(out, format).toMatch(/500000\.123[ ,]4100000\.568[ ,]/);
      expect(out, format).not.toMatch(/^lon,/m);
    }
  });

  it('keeps the name the record gives the system, without the code', () => {
    const named: CrsInfo = { ...read(RECORDS[0]![1]), name: 'NAD83 / County grid (EPSG:4269)' };
    const { file, report } = convert(named, 'xyz');
    expect(text(file!.bytes)).toMatch(/^# crs: NAD83 \/ County grid$/m);
    expect(report.crsNote).toContain('kept NAD83 / County grid, no EPSG code');
    expect(file!.prj).toBeUndefined();
  });

  it('asks for the source code of a reprojection, and takes the one given', () => {
    const crs = read(RECORDS[0]![1]);
    const refused = convert(crs, 'xyz', { crsMode: 'reproject', targetEpsg: 26912 });
    expect(refused.file).toBeNull();
    expect(refused.report.log.at(-1)!.message).toContain('EPSG:4269 is defined in degrees, but the source gives its coordinates in metres.');
    const moved = convert(crs, 'xyz', { crsMode: 'reproject', sourceEpsg: 26911, targetEpsg: 4269 });
    expect(moved.report.ok, JSON.stringify(moved.report.log)).toBe(true);
    expect(text(moved.file!.bytes)).toMatch(/\n?-116\.99999\d\d 37\.0/);
  });

  it('leaves the record as it is when the code is assigned', () => {
    const { file, report } = convertCloud(cloudOf(read(RECORDS[0]![1]), [-117, 36, 10]), { format: 'xyz', crsMode: 'assign', targetEpsg: 4269 });
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    expect(text(file!.bytes)).toMatch(/^# crs: EPSG:4269$/m);
    expect(file!.prj).toContain('GEOGCS');
  });
});
