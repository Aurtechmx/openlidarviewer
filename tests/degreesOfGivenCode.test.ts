/**
 * degreesOfGivenCode.test.ts: a code the user gives for a source whose record
 * does not name it says whether x and y are degrees, in every mode. The record
 * of the source says so for its own code only. Degrees are written at 1e-7
 * steps under the geographic GeoKey, since 0.001 of a degree is up to 111 m.
 * The Export tab and the batch dialog write the same file for one request.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { las14Availability } from '../src/convert/las14Availability';
import { sourceInEffect } from '../src/convert/sourceInEffect';
import type { ConvertFormat, ConvertOptions, ConvertReport } from '../src/convert/types';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import type { PointCloud } from '../src/model/PointCloud';
import { runBatchDialog, typeEpsg } from './helpers/batchDialogHarness';
import { memoryPort } from './helpers/crsTestKit';
import { exportStatus, installFakeDom, panelFor, pickFormat, pressExport, settleTicks, type FakeEl } from './helpers/exportPanelHarness';
import { geoKeysOf, placedLas, storedPlaces, type LasRecord, type Place3 } from './helpers/placedLas';

const written = vi.hoisted(() => [] as { readonly name: string; readonly bytes: Uint8Array }[]);
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<typeof import('../src/io/download')>()),
  downloadBytes: (name: string, bytes: Uint8Array) => { written.push({ name, bytes }); }, triggerDownload: () => {},
}));
beforeEach(() => { written.length = 0; });

const DEGREES: readonly Place3[] = [[-111.5012345, 40.5012345, 100.5], [-111.5009876, 40.5019999, 101.25], [-111.4998765, 40.5023456, 102]];
const METRES: readonly Place3[] = [[457632.5, 4483374.25, 100.5], [457732.5, 4483374.25, 101.5], [457632.5, 4483474.25, 102.5]];

const GEOGCS = 'GEOGCS["Site geographic",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';
const HEIGHTS = 'VERT_CS["Site heights",VERT_DATUM["Site heights",2005],UNIT["metre",1],AXIS["Up",UP]]';
const GRID = `PROJCS["County grid",${GEOGCS},PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-111],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1]]`;

interface Scan { readonly name: string; readonly bytes: Uint8Array; readonly places: readonly Place3[] }
const list = (lines: string, places: readonly Place3[]): Scan =>
  ({ name: 'terrain.xyz', bytes: new TextEncoder().encode(`${lines}${places.map((p) => p.join(' ')).join('\n')}\n`), places });
const las = (record: LasRecord, places: readonly Place3[]): Scan =>
  ({ name: 'terrain.las', bytes: placedLas(places, record, places === DEGREES ? 1e-7 : 0.001), places });
const HEADER = '# OpenLiDARViewer XYZ export\n';
const HEIGHT_LINE = '# vertical-unit: EPSG:9001 metre\n';

/** A scan with no EPSG code for its coordinates, and why LAS 1.4 is refused with EPSG:4326 as the source and target code, or null. */
const IN_METRES = 'EPSG:4326 is defined in degrees, but the source gives its coordinates in metres.';
const UNCODED: readonly (readonly [string, Scan, string | null])[] = [
  ['a point list with a height unit only', list(HEADER + HEIGHT_LINE, DEGREES), null],
  ['a point list with longitude and latitude columns and a height unit', list(`${HEADER}# columns: lon lat z\n${HEIGHT_LINE}`, DEGREES), null],
  ['GeoKeys with heights only', las({ keys: [[4096, 5703], [4099, 9001]] }, DEGREES), null],
  ['GeoKeys that name a grid and no unit', las({ keys: [[1024, 1], [3072, 32767], [3073, 'County grid'], [4099, 9001]] }, DEGREES), null],
  ['a geographic WKT', las({ wkt: `COMPD_CS["Site",${GEOGCS},${HEIGHTS}]` }, DEGREES), null],
  ['a WKT of a grid in metres', las({ wkt: GRID }, METRES), IN_METRES],
  ['GeoKeys of a grid in metres that name EPSG:4326 as its base', las({ keys: [[1024, 1], [2048, 4326], [3072, 32767], [3076, 9001]] }, METRES), IN_METRES],
];

const open = (scan: Scan): Promise<PointCloud> => decodeFull(scan.bytes.slice().buffer as ArrayBuffer, scan.name);
function inspected(cloud: PointCloud): ResolvedCrs | null {
  const service = new CrsService(memoryPort());
  service.resolveForScan({ name: cloud.name, detected: cloud.metadata?.crs ?? undefined, source: 'las-vlr' });
  return service.current();
}

type Request = Pick<ConvertOptions, 'crsMode' | 'sourceEpsg' | 'targetEpsg'>;
const REQUESTS = [['Reproject with one code for source and target', 'reproject'], ['Assign', 'assign']] as const;
const giving = (mode: 'reproject' | 'assign', code: number): Request => ({ crsMode: mode, targetEpsg: code, ...(mode === 'reproject' ? { sourceEpsg: code } : {}) });

/** One export, asked as the Export tab asks for it and as the batch dialog does: both give the same bytes, .prj, warnings and refusal. */
function exported(cloud: PointCloud, format: ConvertFormat, request: Request) {
  const options = { format, ...request, allowSpectralLoss: true };
  const tab = convertCloud(cloud, { ...options, resolvedSourceCrs: inspected(cloud), sourceEpsgReplaces: true });
  const batch = convertCloud(cloud, options);
  const said = (report: ConvertReport): string[] => report.log.filter((l) => l.level !== 'info').map((l) => l.message);
  expect(said(tab.report)).toEqual(said(batch.report));
  expect(tab.file).toEqual(batch.file);
  return { file: batch.file, said: said(batch.report), refused: refusalOf(batch.report) };
}
/** Why no file was written, or null when one was. */
const refusalOf = (report: ConvertReport): string | null => report.log.find((l) => l.level === 'error')?.message ?? null;
const rowsOf = (bytes: Uint8Array): string[] =>
  new TextDecoder().decode(bytes).split('\n').filter((l) => /^-?\d/.test(l)).map((l) => l.split(' ').slice(0, 3).join(' '));
const rowsAt = (places: readonly Place3[], decimals: number): string[] => places.map(([x, y, z]) => `${x.toFixed(decimals)} ${y.toFixed(decimals)} ${z.toFixed(3)}`);
/** The largest distance in x or y between the points of a LAS file and the places they were at. */
const moved = (bytes: Uint8Array, places: readonly Place3[]): number =>
  Math.max(...storedPlaces(bytes).flatMap((p, i) => [Math.abs(p[0] - places[i]![0]), Math.abs(p[1] - places[i]![1])]));

describe.each(UNCODED)('%s', (_name, scan, refused14) => {
  it.each(REQUESTS)('%s: EPSG:4326 makes x and y degrees', async (_request, mode) => {
    const cloud = await open(scan);
    const text = exported(cloud, 'xyz', giving(mode, 4326));
    expect(rowsOf(text.file!.bytes)).toEqual(rowsAt(scan.places, 7));
    expect(text.file!.prj).toMatch(/^GEOGCS\["WGS 84"/);
    const { file } = exported(cloud, 'las', giving(mode, 4326));
    expect(geoKeysOf(file!.bytes)!.slice(0, 2)).toEqual([[1024, 2], [2048, 4326]]);
    expect(moved(file!.bytes, scan.places)).toBeLessThan(1e-7);
    const copy = await decodeFull(file!.bytes.slice().buffer as ArrayBuffer, 'copy.las');
    expect(copy.metadata?.crs).toMatchObject({ epsg: 4326, isGeographic: true });
  });

  it.each(REQUESTS)('%s: EPSG:32612 makes x and y lengths', async (_request, mode) => {
    const cloud = await open(scan);
    expect(rowsOf(exported(cloud, 'xyz', giving(mode, 32612)).file!.bytes)).toEqual(rowsAt(scan.places, 3));
    const { file } = exported(cloud, 'las', giving(mode, 32612));
    expect(geoKeysOf(file!.bytes)!.slice(0, 2)).toEqual([[1024, 1], [3072, 32612]]);
    const copy = await decodeFull(file!.bytes.slice().buffer as ArrayBuffer, 'copy.las');
    expect(copy.metadata?.crs).toMatchObject({ epsg: 32612, isGeographic: false });
  });

  it('LAS 1.4 with EPSG:4326 as the source and target code holds degrees, or is refused for the unit the source gives', async () => {
    const cloud = await open(scan);
    const { file, refused } = exported(cloud, 'las14', giving('reproject', 4326));
    const source = sourceInEffect(inspected(cloud), 4326, true, () => scan.places === DEGREES);
    const ahead = las14Availability({ mode: 'reproject', sourceEpsg: source.epsg, sourceWkt: source.crs?.wkt ?? null, targetEpsg: 4326, sourceCrs: source.crs });
    if (refused14 === null) {
      expect(refused).toBeNull();
      expect(ahead).toEqual({ ok: true });
      expect(moved(file!.bytes, scan.places)).toBeLessThan(1e-7);
      expect(new TextDecoder().decode(file!.bytes)).toContain('GEOGCS["WGS 84"');
    } else {
      expect(refused).toContain(`LAS 1.4 was not written. ${refused14}`);
      expect(ahead).toMatchObject({ ok: false, message: expect.stringContaining(refused14) });
    }
  });
});

it('a geographic WKT that is given a projected code is said to give degrees', async () => {
  const said = 'EPSG:32612 is defined in metres, but the source gives its coordinates in degrees.';
  const cloud = await open(UNCODED[4]![1]);
  expect(exported(cloud, 'las', giving('reproject', 32612)).said).toContain(`No horizontal unit is written. ${said}`);
  expect(exported(cloud, 'las14', giving('reproject', 32612)).refused).toContain(`LAS 1.4 was not written. ${said}`);
  const text = exported(cloud, 'xyz', giving('reproject', 32612));
  expect(text.file!.prj).toBeUndefined();
  expect(text.said).toContain(`EPSG:32612 recorded in the file header only; no .prj written. ${said}`);
});

describe('a code that is neither a geographic nor a projected system', () => {
  const RECORDS = 'and a point cloud export records a geographic or projected horizontal CRS.';
  it.each([
    [5498, `it is a compound (horizontal + vertical) CRS, ${RECORDS}`],
    [5703, `it is a vertical CRS, ${RECORDS}`],
    [5800, `it is an engineering (local) CRS, ${RECORDS}`],
    [9999, 'it is not in the built-in registry'],
  ])('EPSG:%i is refused in both modes, since it does not say whether x and y are degrees', async (code, reason) => {
    for (const scan of [list('', DEGREES), UNCODED[0]![1], UNCODED[2]![1]]) {
      const cloud = await open(scan);
      for (const format of ['xyz', 'las'] as const) {
        expect(exported(cloud, format, giving('reproject', code)).refused).toContain(`EPSG:${code} was not exported: ${reason}`);
        expect(exported(cloud, format, giving('assign', code)).refused).toContain(`EPSG:${code} was not assigned: ${reason}`);
      }
    }
  });

  it('is refused in the place of the code of the scan too', async () => {
    const cloud = await open(las({ keys: [[1024, 2], [2048, 4269]] }, DEGREES));
    const { file, report } = convertCloud(cloud, { format: 'xyz', ...giving('reproject', 5498), allowSpectralLoss: true, resolvedSourceCrs: inspected(cloud), sourceEpsgReplaces: true });
    expect(file).toBeNull();
    expect(refusalOf(report)).toContain(`EPSG:5498 was not exported: it is a compound (horizontal + vertical) CRS, ${RECORDS}`);
  });
});

describe('the record of the source for its own code', () => {
  /** The scan, the GeoKeys of the model and the code, and the decimals of x and y. */
  const CODED: readonly (readonly [string, Scan, number, readonly (readonly [number, number])[], number])[] = [
    ['EPSG:4326 as a geographic system', las({ keys: [[1024, 2], [2048, 4326]] }, DEGREES), 4326, [[1024, 2], [2048, 4326]], 7],
    ['EPSG:4326 in the projected key over values that fit degrees', las({ keys: [[1024, 1], [3072, 4326]] }, DEGREES), 4326, [[1024, 2], [2048, 4326]], 7],
    ['a list that names EPSG:4326', list(`${HEADER}# crs: EPSG:4326\n`, DEGREES), 4326, [[1024, 2], [2048, 4326]], 7],
    ['EPSG:32612', las({ keys: [[1024, 1], [3072, 32612], [3076, 9001]] }, METRES), 32612, [[1024, 1], [3072, 32612]], 3],
  ];
  it.each(CODED)('%s is written as the record gives it', async (_name, scan, code, keys, decimals) => {
    const cloud = await open(scan);
    for (const request of [{ crsMode: 'keep' }, { crsMode: 'reproject', targetEpsg: code }, giving('reproject', code), giving('assign', code)] as const) {
      expect(rowsOf(exported(cloud, 'xyz', request).file!.bytes)).toEqual(rowsAt(scan.places, decimals));
      expect(geoKeysOf(exported(cloud, 'las', request).file!.bytes)!.slice(0, 2)).toEqual(keys);
    }
  });

  it('EPSG:32612 in a geographic record stays in degrees in every mode, and LAS 1.4 is refused for the unit of the code', async () => {
    const said = 'EPSG:32612 is defined in metres, but the source gives its coordinates in degrees.';
    const cloud = await open(las({ keys: [[1024, 2], [3072, 32612], [4099, 9001]] }, DEGREES));
    for (const request of [{ crsMode: 'keep' }, giving('reproject', 32612), giving('assign', 32612)] as const) {
      expect(geoKeysOf(exported(cloud, 'las', request).file!.bytes)).toEqual([[1024, 2], [2048, 32612], [4099, 9001]]);
      expect(String(exported(cloud, 'las14', request).refused)).toContain(`LAS 1.4 was not written. ${said}`);
    }
    const ahead = las14Availability({ mode: 'assign', sourceEpsg: 32612, sourceWkt: null, targetEpsg: 32612, sourceCrs: inspected(cloud) });
    expect(ahead).toMatchObject({ ok: false, message: expect.stringContaining(said) });
  });
});

it.each([
  ['degrees', 'xyz', DEGREES], ['metres', 'xyz', METRES], ['degrees', 'asc', DEGREES], ['metres', 'asc', METRES],
] as const)('a list in %s with no coordinate system, kept as %s, says so in the same words from both', async (_values, format, places) => {
  const { file } = exported(await open(list('', places)), format, { crsMode: 'keep' });
  expect(new TextDecoder().decode(file!.bytes).split('\n')[1]).toBe('# crs: none recorded');
});

describe('the batch dialog and the Export tab', () => {
  const UTM_FILE = las({ keys: [[1024, 1], [3072, 32612], [3076, 9001], [4099, 9001]] }, METRES);
  const heightsOnly = UNCODED[2]![1];
  beforeAll(() => { installFakeDom(); });

  async function batch(format: string, files: readonly (readonly [string, Scan])[]) {
    const run = await runBatchDialog({ format, mode: 'Reproject', source: 4326, target: 4326 }, files.map(([name, scan]) => [name, scan.bytes]));
    expect(run.states, run.said).toEqual(files.map(() => 'done'));
    return run.produced;
  }

  it('a folder with a list in degrees and a UTM file comes out in EPSG:4326 with every point of the list in its place', async () => {
    const files = [['terrain.xyz', UNCODED[0]![1]], ['utm.las', UTM_FILE]] as const;
    for (const format of ['LAS 1.2', 'LAS 1.4']) {
      const [terrain, utm] = await batch(format, files);
      expect(moved(terrain!.bytes, DEGREES), format).toBeLessThan(1e-7);
      expect(storedPlaces(utm!.bytes)[0]![0], format).toBeCloseTo(-111.5, 2);
    }
    const [text] = await batch('XYZ', files.slice(0, 1));
    expect(rowsOf(text!.bytes)).toEqual(rowsAt(DEGREES, 7));
  });

  it('a LAS file that states its heights only gives the same points and GeoKeys in both', async () => {
    const [fromBatch] = await batch('LAS 1.2', [['terrain.las', heightsOnly]]);
    const cloud = await open(heightsOnly);
    const root: FakeEl = await panelFor(cloud, { getResolvedSourceCrs: () => inspected(cloud) });
    pickFormat(root, 'LAS 1.2');
    pickFormat(root, 'Reproject');
    typeEpsg(root.findByClass('olv-bc-field'), 'Source EPSG', 4326);
    typeEpsg(root.findByClass('olv-bc-field'), 'Target EPSG', 4326);
    await settleTicks();
    await pressExport(root);
    const fromTab = written.find((w) => w.name.endsWith('.las'));
    expect(fromTab, exportStatus(root).textContent).toBeDefined();
    expect(geoKeysOf(fromTab!.bytes)).toEqual([[1024, 2], [2048, 4326], [4096, 5703], [4099, 9001]]);
    expect(geoKeysOf(fromBatch!.bytes)).toEqual(geoKeysOf(fromTab!.bytes));
    expect(storedPlaces(fromBatch!.bytes)).toEqual(storedPlaces(fromTab!.bytes));
    expect(moved(fromTab!.bytes, DEGREES)).toBeLessThan(1e-7);
  });
});
