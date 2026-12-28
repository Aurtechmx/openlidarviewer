/**
 * baseCodeOutputs.test.ts: a LAS record that calls itself projected and gives
 * only a geographic code names the base of its projection. No output states
 * that code, or a definition made from it, for coordinates in metres.
 *
 * The converter's own files are in geoKeyNonProjectedCode.test.ts. Here: the
 * terrain products, the labels of the exports, the quick exports, the placed
 * image, the ground points, the difference rasters, and LAS 1.4.
 */
import { describe, expect, it } from 'vitest';
import { codeOrName, makeExportCrsResolver, makeStreamingCrsResolver, resolvedExportCrs, viewedExportCrs } from '../src/app/exportCrsResolver';
import { effectiveCrsName, geoContextForCloud } from '../src/app/reportExport';
import { deriveCoreParams } from '../src/app/terrainAnalysisRunner';
import { baseCodeOf, withoutBaseCode } from '../src/convert/baseCode';
import { convertCloud, convertCloudForDownload } from '../src/convert/convertCloud';
import { definitionConflict } from '../src/convert/epsgUnitConflict';
import { writeLas } from '../src/convert/writeLas';
import { resolvedFromCrsInfo, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { crsFromEpsg, crsFromGeoTiff, type CrsInfo } from '../src/io/crs';
import { exportCloudBytesWithDigests, pointCsvProvenanceWithDigests } from '../src/io/exporters';
import { loadXyz } from '../src/io/loadXyz';
import { PointCloud } from '../src/model/PointCloud';
import { exportDigests } from '../src/science/exportDigestRecord';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { changeRasterSidecars } from '../src/terrain/change/changeRaster';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import { buildGroundPointsOutput, selectGroundPoints } from '../src/terrain/export/groundPointsExport';
import { readZipDirectory, readZipEntry } from '../src/io/zipRead';
import { geoKeyPayload, memoryPort } from './helpers/crsTestKit';

type Keys = readonly (readonly [number, number])[];
const read = (keys: Keys): CrsInfo => crsFromGeoTiff(geoKeyPayload(keys), null, null);
const resolved = (crs: CrsInfo): ResolvedCrs => resolvedFromCrsInfo(crs, 'las-vlr')!;

/** Records that state a length for x and y beside the base code. */
const IN_METRES: readonly (readonly [string, Keys])[] = [
  ['2048 and a unit', [[1024, 1], [2048, 4269], [3076, 9001]]],
  ['2048 beside a user-defined 3072', [[1024, 1], [2048, 4269], [3072, 32767], [3076, 9001]]],
];
/** Records that leave the unit open: only the values tell. */
const OPEN: readonly (readonly [string, Keys])[] = [
  ['2048 and no unit', [[1024, 1], [2048, 4269], [3072, 32767]]],
  ['3072 and a unit', [[1024, 1], [3072, 4269], [3076, 9001]]],
  ['3072 and no unit', [[1024, 1], [3072, 4269]]],
];
const ALL = [...IN_METRES, ...OPEN];
const GRID: [number, number, number] = [500000, 4100000, 10];
const DEGREES: [number, number, number] = [-117.5, 36.5, 10];

function cloudAt(origin: [number, number, number], crs: CrsInfo): PointCloud {
  const step = origin === GRID ? 1 : 1e-5;
  const p: number[] = [];
  for (let i = 0; i < 400; i++) p.push((i % 20) * step, Math.floor(i / 20) * step, (i % 7) * 0.1);
  return new PointCloud({ positions: Float32Array.from(p), origin, sourceFormat: 'las', name: 'grid.las', metadata: { crs } });
}

describe('the base code of a projected record', () => {
  it.each(IN_METRES)('is found by the unit the record states (%s)', (_what, keys) => {
    expect(baseCodeOf(read(keys))).toBe(4269);
    expect(baseCodeOf(resolved(read(keys)), () => { throw new Error('the values are not asked for'); })).toBe(4269);
  });

  it.each(OPEN)('is found by the values when the record states none (%s)', (_what, keys) => {
    expect(baseCodeOf(read(keys), () => false)).toBe(4269);
    expect(baseCodeOf(read(keys), () => true)).toBeNull();
    expect(baseCodeOf(read(keys))).toBeNull();
  });

  it('is not a projected code, the code of a geographic record, or one beside a WKT', () => {
    const out = (): boolean => false;
    expect(baseCodeOf(crsFromEpsg(26911), out)).toBeNull();
    expect(baseCodeOf(crsFromEpsg(4269, { isGeographic: true }), out)).toBeNull();
    expect(baseCodeOf({ ...read(IN_METRES[0]![1]), wkt: 'PROJCS["site"]' }, out)).toBeNull();
    expect(baseCodeOf(read([[1024, 1], [2048, 4269], [3072, 26911], [3076, 9001]]), out)).toBeNull();
  });

  it('is left out of the record, with the name, the unit and the heights kept', () => {
    const named = { ...read([[1024, 1], [2048, 4269], [3076, 9001], [4096, 5703], [4099, 9001]]), name: 'NAD83 / County grid (EPSG:4269)' };
    expect(withoutBaseCode(named)).toMatchObject({ epsg: undefined, name: 'NAD83 / County grid', linearUnit: 'metre', verticalEpsg: 5703 });
    expect(withoutBaseCode(read(IN_METRES[0]![1])).name).toBe('Unknown CRS');
    const utm = crsFromEpsg(26911);
    expect(withoutBaseCode(utm)).toBe(utm);
  });

  it('has no definition for coordinates in a length', () => {
    expect(definitionConflict(4269, { unit: 'metre' })).toBe('EPSG:4269 is defined in degrees, but the source gives its coordinates in metres.');
    expect(definitionConflict(4269, { unit: 'unknown', metres: 0.01 })).toBe('EPSG:4269 is defined in degrees, but the source gives its coordinates in a unit of 0.01 m.');
    for (const silent of [{}, { unit: null }, { unit: 'unknown' as const }, { unit: 'unknown' as const, geographic: true }]) expect(definitionConflict(4269, silent)).toBeNull();
    expect(definitionConflict(26911, { unit: 'metre' })).toBeNull();
    expect(definitionConflict(2229, { unit: 'metre' })).toContain('EPSG:2229 is defined in US survey feet');
  });
});

describe('the terrain products', () => {
  const points = (origin: [number, number, number]): Float32Array => cloudAt(origin, crsFromEpsg(26911)).positions as Float32Array;
  const params = (crs: CrsInfo, origin: [number, number, number]) => {
    const svc = new CrsService(memoryPort());
    svc.resolveForScan({ name: 'grid.las', detected: crs, source: 'las-vlr' });
    return deriveCoreParams(points(origin), undefined, svc, undefined, false, () => origin[1]);
  };

  it.each(ALL)('carry no code for a grid in metres (%s)', (_what, keys) => {
    expect(params(read(keys), GRID)).toMatchObject({ horizontalEpsg: null, crs: 'Unknown CRS' });
  });

  it('keep the code of a grid that has one, and of values that fit degrees', () => {
    expect(params(crsFromEpsg(26911), GRID).horizontalEpsg).toBe(26911);
    expect(params(crsFromEpsg(4269, { isGeographic: true }), DEGREES).horizontalEpsg).toBe(4269);
    for (const [, keys] of OPEN) expect(params(read(keys), DEGREES)).toMatchObject({ horizontalEpsg: 4269, crs: 'EPSG:4269' });
  });

  it('are packed with no projection file and no horizontal code in the rasters', async () => {
    const result = analyseContours(points(GRID), { ...params(read(IN_METRES[0]![1]), GRID), intervalM: 0.5 } as Parameters<typeof analyseContours>[1]);
    const zip = buildDemPackage(result, { basename: 'dem', worldOrigin: { x: GRID[0], y: GRID[1], z: GRID[2] }, linearUnit: 'metre', verticalUnitToMetres: 1, isGeographic: false });
    const entries = await readZipDirectory(new Blob([zip as Uint8Array<ArrayBuffer>]));
    expect(entries.map((e) => e.name).filter((n) => n.endsWith('.prj'))).toEqual([]);
    const readme = new TextDecoder().decode(await readZipEntry(new Blob([zip as Uint8Array<ArrayBuffer>]), entries.find((e) => /readme/i.test(e.name))!));
    expect(readme).not.toContain('4269');
  });
});

describe('the label an export carries', () => {
  it.each(IN_METRES)('has no code when the record states metres (%s)', (_what, keys) => {
    expect(effectiveCrsName(resolved(read(keys)))).toBe('Unknown CRS');
  });

  it.each(ALL)('has no code for a scan in metres (%s)', (_what, keys) => {
    expect(geoContextForCloud(cloudAt(GRID, read(keys)), resolved(read(keys))).crsName).toBe('Unknown CRS');
  });

  it('keeps the code of values that fit degrees', () => {
    for (const [, keys] of OPEN) expect(geoContextForCloud(cloudAt(DEGREES, read(keys)), resolved(read(keys))).crsName).toBe('EPSG:4269');
  });
});

describe('the name the terrain and field exports give the scan in view', () => {
  it.each(ALL)('has no code for a scan in metres (%s)', (_what, keys) => {
    const crs = resolved(read(keys));
    const cloud = cloudAt(GRID, read(keys));
    expect(codeOrName(crs, cloud, null)).toBe('Unknown CRS');
    expect(codeOrName({ ...crs, name: 'County grid (EPSG:4269)' }, cloud, null)).toBe('County grid');
    expect(viewedExportCrs(crs, cloud, null)).toMatchObject({ epsg: null, name: 'Unknown CRS' });
  });

  it('keeps a projected code, and the code of values that fit degrees', () => {
    const utm = crsFromEpsg(26911);
    expect(codeOrName(resolved(utm), cloudAt(GRID, utm), null)).toBe('EPSG:26911');
    for (const [, keys] of OPEN) expect(codeOrName(resolved(read(keys)), cloudAt(DEGREES, read(keys)), null)).toBe('EPSG:4269');
    expect(codeOrName(null, null, null)).toBeNull();
  });
});

describe('the quick XYZ export', () => {
  it.each(ALL)('states no code for a scan in metres, and is read back as no degrees (%s)', async (_what, keys) => {
    const bytes = await exportCloudBytesWithDigests(cloudAt(GRID, read(keys)), 'xyz', false, { crs: resolved(read(keys)) });
    const text = new TextDecoder().decode(bytes);
    expect(text).toMatch(/^# crs: Unknown CRS$/m);
    expect(text).not.toMatch(/^# crs: .*4269/m);
    const again = await loadXyz(bytes.slice().buffer as ArrayBuffer, 'grid.xyz');
    expect(again.metadata?.crs?.epsg).toBeUndefined();
    expect(again.metadata?.crs?.isGeographic ?? false).toBe(false);
  });
});

describe('the CRS origin line', () => {
  const ORIGIN = 'CRS origin: Unknown CRS from the georeference record in the file (LAS VLR); vertical datum not declared';
  it.each(ALL)('gives no code for a scan in metres (%s)', async (_what, keys) => {
    const crs = resolved(read(keys));
    const cloud = cloudAt(GRID, read(keys));
    for (const format of ['xyz', 'ply', 'obj'] as const) {
      expect(new TextDecoder('latin1').decode(await exportCloudBytesWithDigests(cloud, format, false, { crs })), format).toContain(ORIGIN);
    }
    expect(await pointCsvProvenanceWithDigests(cloud, { crs })).toContain(ORIGIN);
    for (const format of ['xyz', 'las'] as const) {
      const { file } = convertCloud(cloud, { format, resolvedSourceCrs: crs, digests: exportDigests(null, crs) });
      expect(new TextDecoder('latin1').decode(file!.bytes), format).toContain(ORIGIN);
    }
  });

  it('keeps the code of values that fit degrees, and a projected one', async () => {
    const utm = crsFromEpsg(26911);
    for (const [crs, at, code] of [...OPEN.map(([, keys]) => [read(keys), DEGREES, 4269] as const), [utm, GRID, 26911] as const]) {
      const file = new TextDecoder().decode(await exportCloudBytesWithDigests(cloudAt(at, crs), 'xyz', false, { crs: resolved(crs) }));
      expect(file).toMatch(new RegExp(`^# CRS origin: .*EPSG:${code}`, 'm'));
    }
  });
});

describe('the placed image', () => {
  it.each(ALL)('has no code for a scan in metres, and layers still share their key (%s)', (_what, keys) => {
    const cloud = cloudAt(GRID, read(keys));
    const rc = makeExportCrsResolver({ current: () => resolved(read(keys)), resolveForCloud: () => resolved(read(keys)), activeCloud: () => cloud })(cloud);
    expect(rc).toMatchObject({ epsg: null, name: 'Unknown CRS', key: 'epsg:4269', wkt: null });
  });

  it.each(ALL)('has none for a stream in metres (%s)', (_what, keys) => {
    const svc = new CrsService(memoryPort());
    const stream = { name: 'grid.copc.laz', kind: 'copc' as const, crs: () => read(keys), dataBounds: () => [500000, 4100000, 0, 500100, 4100100, 5] };
    expect(makeStreamingCrsResolver(() => stream as never, svc)()).toMatchObject({ epsg: null, name: 'Unknown CRS' });
  });

  it('keeps a projected code and the code of a geographic scan', () => {
    expect(resolvedExportCrs(resolved(crsFromEpsg(26911)))).toMatchObject({ epsg: 26911 });
    expect(resolvedExportCrs(resolved(crsFromEpsg(4269, { isGeographic: true })))).toMatchObject({ epsg: 4269 });
  });
});

describe('the difference raster', () => {
  const common = { ncols: 2, nrows: 1, cellSizeM: 1, xllCorner: 500000, yllCorner: 4100000, valueUnit: 'm' } as unknown as Omit<Parameters<typeof changeRasterSidecars>[0], 'crs'>;
  it('is refused where only a base code would place it', () => {
    expect(() => changeRasterSidecars({ ...common, crs: { kind: 'projected', name: 'EPSG:4269', epsg: 4269, linearUnit: 'metre' } }))
      .toThrow('Difference raster not written: EPSG:4269 is defined in degrees, but the source gives its coordinates in metres. A .prj for the code would misplace the grid.');
  });
});

describe('the ground points', () => {
  it('name the system without the base code', async () => {
    const n = 200;
    const at = (f: (i: number) => number): Float64Array => Float64Array.from({ length: n }, (_, i) => f(i));
    const bytes = writeLas({ count: n, x: at((i) => 500000 + (i % 20)), y: at((i) => 4100000 + Math.floor(i / 20)), z: at(() => 10), classification: new Uint8Array(n).fill(2) }, { epsg: 26911, isGeographic: false, linearUnitCode: 9001 });
    // 3072 = 26911 becomes 2048 = 4269: the record keeps its order and its unit.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let changed = 0;
    for (let i = 227; i + 8 <= 1200 && i + 8 <= bytes.byteLength; i++) {
      if (view.getUint16(i, true) !== 3072 || view.getUint16(i + 2, true) !== 0 || view.getUint16(i + 4, true) !== 1 || view.getUint16(i + 6, true) !== 26911) continue;
      view.setUint16(i, 2048, true);
      view.setUint16(i + 6, 4269, true);
      changed++;
    }
    expect(changed).toBe(1);
    const selection = await selectGroundPoints({ file: new File([bytes as Uint8Array<ArrayBuffer>], 'grid.las'), spacing: 5 });
    const out = await buildGroundPointsOutput({ selection, frame: 'survey', sourceName: 'grid.las', sourceSha256: null, sourceSha256Note: 'not computed', createdAt: '2026-12-27T00:00:00.000Z', software: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'test' } });
    const blob = new Blob([(out as { zip: Uint8Array<ArrayBuffer> }).zip]);
    const texts = await Promise.all((await readZipDirectory(blob)).filter((e) => /\.(json|md)$/.test(e.name)).map(async (e) => new TextDecoder().decode(await readZipEntry(blob, e))));
    expect(texts.length).toBe(2);
    for (const t of texts) expect(t).not.toContain('4269');
  });
});

describe('LAS 1.4', () => {
  it.each(ALL)('is refused for download as for a scan with no CRS (%s)', (_what, keys) => {
    const { file, report } = convertCloudForDownload(cloudAt(GRID, read(keys)), { format: 'las14', crsMode: 'keep', resolvedSourceCrs: resolved(read(keys)) });
    expect(file).toBeNull();
    expect(report.log.map((l) => l.message).join('\n')).toContain('This scan has no known CRS.');
  });
});
