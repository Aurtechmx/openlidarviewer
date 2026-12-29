/**
 * heightsOnlyRecord.test.ts: a record that holds heights only says nothing of
 * x and y. A code given for source and target then stands for them: LAS 1.4
 * gets the WKT of the code and a text file its .prj. A record that states
 * another unit, or one that cannot be read, still stops both.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { las14Availability } from '../src/convert/las14Availability';
import { sourceInEffect } from '../src/convert/sourceInEffect';
import type { ConvertFormat, ConvertOptions, ConvertReport } from '../src/convert/types';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { exportCloudBytes } from '../src/io/exporters';
import type { PointCloud } from '../src/model/PointCloud';
import { runBatchDialog, typeEpsg } from './helpers/batchDialogHarness';
import { memoryPort } from './helpers/crsTestKit';
import { exportStatus, installFakeDom, panelFor, pickFormat, pressExport, settleTicks } from './helpers/exportPanelHarness';
import { geoKeysOf, placedLas, type LasRecord, type Place3 } from './helpers/placedLas';

const written = vi.hoisted(() => [] as { readonly name: string; readonly bytes: Uint8Array }[]);
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<typeof import('../src/io/download')>()),
  downloadBytes: (name: string, bytes: Uint8Array) => { written.push({ name, bytes }); }, triggerDownload: () => {},
}));
beforeEach(() => { written.length = 0; });

const METRES: readonly Place3[] = [[457632.5, 4483374.25, 100.5], [457732.5, 4483374.25, 101.5], [457632.5, 4483474.25, 102.5]];
const DEGREES: readonly Place3[] = [[-111.5012345, 40.5012345, 100.5], [-111.5009876, 40.5019999, 101.25], [-111.4998765, 40.5023456, 102]];

type File3 = readonly [name: string, bytes: Uint8Array];
const las = (record: LasRecord, places = METRES): File3 => ['terrain.las', placedLas(places, record, places === DEGREES ? 1e-7 : 0.001)];
const list = (lines: string, places = METRES): File3 =>
  ['terrain.xyz', new TextEncoder().encode(`# OpenLiDARViewer XYZ export\n${lines}\n${places.map((p) => p.join(' ')).join('\n')}\n`)];
const HEIGHT_LINE = '# vertical-unit: EPSG:9001 metre';
const HEIGHT_KEYS = [[4096, 5703], [4099, 9001]] as const;
const HEIGHT_WKT = 'VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["metre",1],AXIS["Up",UP],AUTHORITY["EPSG","5703"]]';

const open = ([name, bytes]: File3): Promise<PointCloud> => decodeFull(bytes.slice().buffer as ArrayBuffer, name);
function inspected(cloud: PointCloud): ResolvedCrs | null {
  const service = new CrsService(memoryPort());
  service.resolveForScan({ name: cloud.name, detected: cloud.metadata?.crs ?? undefined, source: 'las-vlr' });
  return service.current();
}
/** Reproject with one code for source and target, asked as the Export tab asks for it and as the batch dialog does: both give the same. */
function givenCode(cloud: PointCloud, format: ConvertFormat, code: number) {
  const options: ConvertOptions = { format, crsMode: 'reproject', sourceEpsg: code, targetEpsg: code, allowSpectralLoss: true };
  const said = (report: ConvertReport): string[] => report.log.filter((l) => l.level !== 'info').map((l) => l.message);
  const tab = convertCloud(cloud, { ...options, resolvedSourceCrs: inspected(cloud), sourceEpsgReplaces: true });
  const batch = convertCloud(cloud, options);
  expect(said(tab.report)).toEqual(said(batch.report));
  expect(tab.file).toEqual(batch.file);
  return { file: batch.file, said: said(batch.report) };
}
/** Whether the Export panel offers LAS 1.4 for the same request. */
function offered(cloud: PointCloud, code: number) {
  const source = sourceInEffect(inspected(cloud), code, true, () => false);
  return las14Availability({ mode: 'reproject', sourceEpsg: source.epsg, sourceWkt: source.crs?.wkt ?? null, targetEpsg: code, sourceCrs: source.crs, lonLat: cloud.metadata?.horizontalUnit?.unit === 'degree' });
}
const textOf = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes);

const HEIGHTS_ONLY: readonly (readonly [string, File3, number | undefined])[] = [
  ['a point list with a height unit', list(HEIGHT_LINE), undefined],
  ['a height unit key', las({ keys: [[4099, 9001]] }), undefined],
  ['a vertical code and its unit', las({ keys: HEIGHT_KEYS }), 5703],
  ['heights under the projected model type', las({ keys: [[1024, 1], [3072, 32767], ...HEIGHT_KEYS] }), 5703],
  ['heights under the user-defined model type', las({ keys: [[1024, 32767], ...HEIGHT_KEYS] }), 5703],
  ['heights beside the base code of a projection it does not describe', las({ keys: [[1024, 1], [2048, 4326], ...HEIGHT_KEYS] }), 5703],
  ['a WKT of a vertical system', las({ wkt: HEIGHT_WKT }), 5703],
];

describe.each(HEIGHTS_ONLY)('%s', (_name, file, verticalEpsg) => {
  // Beside a code in feet a WKT needs the vertical system to say that the heights are metres.
  const codes = [[32612, 'WGS 84 / UTM zone 12N', 'metre'], ...(verticalEpsg === undefined ? [] : [[2229, 'NAD83 / California zone 5 (ftUS)', 'us-survey-foot']])] as [number, string, string][];
  it.each(codes)('gets the definition of EPSG:%i in LAS 1.4 and beside a text file', async (code, name, unit) => {
    const cloud = await open(file);
    expect(offered(cloud, code)).toEqual({ ok: true });
    const las14 = givenCode(cloud, 'las14', code);
    expect(las14.file, las14.said.join(' ')).not.toBeNull();
    const copy = await decodeFull(las14.file!.bytes.slice().buffer as ArrayBuffer, 'copy.las');
    expect(copy.metadata?.crs).toMatchObject({ epsg: code, linearUnit: unit, isGeographic: false, verticalLinearUnit: 'metre' });
    expect(copy.metadata?.crs?.verticalEpsg).toBe(verticalEpsg);
    expect(copy.metadata?.crs?.wkt).toContain(`PROJCS["${name}"`);
    const text = givenCode(cloud, 'xyz', code);
    expect(text.file!.prj).toMatch(/^PROJCS\[/);
    expect(text.file!.prj).toContain(`PROJCS["${name}"`);
    expect(text.said.filter((l) => l.includes('.prj'))).toEqual([]);
  });
});

const FEET = 'EPSG:32612 is defined in metres, but the source gives its coordinates in US survey feet.';
const UNREADABLE = 'EPSG:32612 is defined in metres, but the source does not confirm that unit: the unit it declares differs or cannot be read.';
const ANGLES = 'EPSG:32612 is defined in metres, but the source gives its coordinates in degrees.';
const STATED: readonly (readonly [string, File3, string])[] = [
  ['a point list with a horizontal unit', list(`# horizontal-unit: EPSG:9003 US survey foot\n${HEIGHT_LINE}`), FEET],
  ['a unit key in US survey feet', las({ keys: [[1024, 1], [3072, 32767], [3076, 9003], ...HEIGHT_KEYS] }), FEET],
  ['a unit key that cannot be read', las({ keys: [[1024, 1], [3072, 32767], [3076, 9095], ...HEIGHT_KEYS] }), UNREADABLE],
  ['a unit key beside no other key of x and y', las({ keys: [[3076, 9095], [4099, 9001]] }), UNREADABLE],
  ['the code with another unit key', las({ keys: [[1024, 1], [3072, 32612], [3076, 9003], ...HEIGHT_KEYS] }), UNREADABLE],
  ['the code with a unit key that cannot be read', las({ keys: [[1024, 1], [3072, 32612], [3076, 9095], ...HEIGHT_KEYS] }), UNREADABLE],
  ['a base code with a unit key', las({ keys: [[1024, 1], [3072, 4326], [3076, 9001], ...HEIGHT_KEYS] }), UNREADABLE],
  ['columns named longitude and latitude', list(`# columns: lon lat z\n${HEIGHT_LINE}`, DEGREES), ANGLES],
  ['a geographic model type', las({ keys: [[1024, 2], ...HEIGHT_KEYS] }), ANGLES],
  ['a geocentric model type', las({ keys: [[1024, 3], [4099, 9001]] }), UNREADABLE],
  ['a compound WKT whose horizontal part cannot be read', las({ wkt: `COMPD_CS["Site",PROJ["Site"],${HEIGHT_WKT}]` }), UNREADABLE],
];

describe('a record that states x and y beside the heights', () => {
  it.each(STATED)('%s stops LAS 1.4 and the .prj', async (_name, file, reason) => {
    const cloud = await open(file);
    const las14 = givenCode(cloud, 'las14', 32612);
    expect(las14.file).toBeNull();
    expect(las14.said.at(-1)).toContain(`LAS 1.4 was not written. ${reason}`);
    expect(offered(cloud, 32612)).toMatchObject({ ok: false, message: expect.stringContaining(reason) });
    const text = givenCode(cloud, 'xyz', 32612);
    expect(text.file!.prj).toBeUndefined();
    expect(text.said.at(-1)).toBe(`EPSG:32612 recorded in the file header only; no .prj written. ${reason}`);
  });
});

describe('Keep as text over values that fit degrees', () => {
  const rowsOf = (bytes: Uint8Array): string[] => textOf(bytes).split('\n').filter((l) => /^-?\d/.test(l)).map((l) => l.split(/[ ,]/).slice(0, 2).join(' '));
  const at = (places: readonly Place3[], decimals: number): string[] => places.map(([x, y]) => `${x.toFixed(decimals)} ${y.toFixed(decimals)}`);
  it.each([
    ['GeoKeys with heights only', { keys: HEIGHT_KEYS }],
    ['a WKT of a vertical system', { wkt: HEIGHT_WKT }],
    ['a compound WKT whose horizontal part cannot be read', { wkt: `COMPD_CS["Site",PROJ["Site"],${HEIGHT_WKT}]` }],
    ['a text that is no WKT', { wkt: 'site grid 7' }],
  ] as const)('%s: no record says what x and y are, so 7 decimals are kept', async (_name, record) => {
    for (const [places, decimals] of [[DEGREES, 7], [METRES, 3]] as const) {
      const cloud = await open(las(record, places));
      const tab = convertCloud(cloud, { format: 'xyz', crsMode: 'keep', allowSpectralLoss: true, resolvedSourceCrs: inspected(cloud) });
      const batch = convertCloud(cloud, { format: 'xyz', crsMode: 'keep', allowSpectralLoss: true });
      expect(rowsOf(batch.file!.bytes)).toEqual(at(places, decimals));
      expect(tab.file!.bytes).toEqual(batch.file!.bytes);
      expect(batch.report.log.some((l) => l.message.includes('the values fit longitude and latitude'))).toBe(places === DEGREES);
      // The .prj carries the record as it stands, so the message does not say that no CRS is written.
      const why = batch.report.log.map((l) => l.message).find((m) => m.includes('the values fit longitude and latitude')) ?? '';
      expect([why.includes('No CRS is written'), why.includes('of x and y that can be read')]).toEqual([false, places === DEGREES]);
      expect(rowsOf(exportCloudBytes(cloud, 'csv', false))).toEqual(at(places, decimals));
    }
  });
});

describe('Keep as text over values that fit degrees, with no record at all', () => {
  it('says that no CRS is written, and writes none', async () => {
    const cloud = await open(las(null, DEGREES));
    const { file, report } = convertCloud(cloud, { format: 'xyz', crsMode: 'keep', allowSpectralLoss: true });
    expect(report.log.map((l) => l.message)).toContainEqual(expect.stringMatching(/: the source states no coordinate system or unit, and the values fit longitude and latitude\. No CRS is written\.$/));
    expect(file!.prj).toBeUndefined();
  });
});

describe('the dialogs', () => {
  beforeAll(() => { installFakeDom(); });
  it('both write LAS 1.4 for a file with heights only and one code for source and target', async () => {
    const [, bytes] = HEIGHTS_ONLY[2]![1];
    const batch = await runBatchDialog({ format: 'LAS 1.4', mode: 'Reproject', source: 32612, target: 32612 }, [['terrain.las', bytes], ['terrain.xyz', HEIGHTS_ONLY[0]![1][1]]]);
    expect(batch.states, batch.said).toEqual(['done', 'done']);
    for (const { bytes: made } of batch.produced) expect(textOf(made)).toContain('PROJCS["WGS 84 / UTM zone 12N"');

    const cloud = await open(HEIGHTS_ONLY[2]![1]);
    const root = await panelFor(cloud, { getResolvedSourceCrs: () => inspected(cloud) });
    pickFormat(root, 'Reproject');
    typeEpsg(root.findByClass('olv-bc-field'), 'Source EPSG', 32612);
    typeEpsg(root.findByClass('olv-bc-field'), 'Target EPSG', 32612);
    await settleTicks();
    pickFormat(root, 'LAS 1.4');
    await settleTicks();
    await pressExport(root);
    const made = written.find((w) => w.name.endsWith('.las'));
    expect(made, exportStatus(root).textContent).toBeDefined();
    expect(textOf(made!.bytes)).toContain('COMPD_CS["WGS 84 / UTM zone 12N + NAVD88 height"');
    expect(geoKeysOf(made!.bytes)).toEqual(geoKeysOf(batch.produced[0]!.bytes));
  });
});
