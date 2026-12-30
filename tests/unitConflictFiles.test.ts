/**
 * unitConflictFiles.test.ts: the files that hold coordinates as the source gives
 * them, for a scan whose file states another unit than the definition of its
 * EPSG code. A reader that places the numbers by the code puts them elsewhere,
 * so the contours in the source CRS carry no crs member and no code in their
 * name, and every file that names the code names both units beside it.
 */
import { readGeoTiffInfo } from '../src/io/geotiffRead';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { runBatch } from '../src/convert/convertRunner';
import type { ConvertOptions } from '../src/convert/types';
import type { ContourExportPermit } from '../src/export/contourExportPermit';
import { resolveExportDigests } from '../src/export/exportDigests';
import { measurementCsvProvenance } from '../src/export/exportProvenanceLines';
import { makeLocalToLonLat } from '../src/export/lonLatMapper';
import { CrsService } from '../src/geo/CrsService';
import { exportCloudBytesWithDigests, pointCsvProvenanceWithDigests } from '../src/io/exporters';
import { loadXyz } from '../src/io/loadXyz';
import { crsOriginOf } from '../src/science/crsOrigin';
import { changeRasterSidecars } from '../src/terrain/change/changeRaster';
import { buildGroundPointsOutput, selectGroundPoints } from '../src/terrain/export/groundPointsExport';
import { localizedCrsOrigin } from '../src/terrain/export/localizeTerrainReport';
import { reportWords } from '../src/terrain/export/reportWords';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import { memoryPort } from './helpers/crsTestKit';
import { validatedDecision } from './helpers/exportDecisions';
import { WKT1_2227 } from './helpers/wkt2227';
import { extractEntry, jsonOf, textOf } from './helpers/zipReader';
import { lasOf, METRE, opened, panelOf, SF_2227, SF_FT, SF_M, SF_YARD, US_FOOT, utm10, type CrsRecord, type Scan, type XY } from './support/unitConflictScans';

const hoisted = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob, name: string) => { hoisted.files.push({ blob, name }); }, downloadBytes: () => {} }));

beforeAll(() => { installAnalysePanelDom({ ns: true }); });
beforeEach(() => { hoisted.files.length = 0; });

const BOTH_UNITS = 'EPSG:26910 is defined in metres, but the source gives its coordinates in US survey feet';
const BY_WKT: CrsRecord = { wkt: utm10(US_FOOT) };
const BY_KEY: CrsRecord = { keys: [[1024, 1], [3072, 26910], [3076, 9003]] };
/** A unit the file gives by its size, which has no name here: in a WKT, and by the code of a unit key. */
const YARD: CrsRecord = { wkt: utm10('UNIT["yard",0.9144]') };
const YARD_KEY: CrsRecord = { keys: [[1024, 1], [3072, 26910], [3076, 9096]] };
const CONFLICTS: readonly (readonly [string, CrsRecord])[] = [['a WKT in US survey feet', BY_WKT], ['a unit key of US survey feet', BY_KEY]];
/** The same numbers under the same code, in a file whose unit is that of the code. */
const AGREES: readonly (readonly [string, CrsRecord])[] = [
  ['a WKT in metres', { wkt: utm10(METRE) }], ['a unit key of metres', { keys: [[1024, 1], [3072, 26910], [3076, 9001]] }], ['no unit key', { keys: [[1024, 1], [3072, 26910]] }],
];

const permit = { ok: true, decision: validatedDecision() } as unknown as ContourExportPermit;
interface Exports {
  _exportContourFormat(fmt: string, btn?: unknown, extra?: unknown): Promise<void>;
  _exportCompletePackage(permit: unknown, intent: unknown): Promise<void>;
  _exportDemPackage(btn: unknown): Promise<void>;
}
const exportsOf = async (scan: Scan): Promise<Exports> => await panelOf(scan) as unknown as Exports;
/** The one file an export of the panel downloads. */
async function saved(run: Promise<void>): Promise<{ readonly name: string; readonly bytes: Uint8Array; readonly text: string }> {
  hoisted.files.length = 0;
  await run;
  expect(hoisted.files).toHaveLength(1);
  const { blob, name } = hoisted.files[0]!;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { name, bytes, text: new TextDecoder().decode(bytes) };
}
const contours = async (scan: Scan, fmt: 'geojson-native' | 'dxf' | 'svg') => saved((await exportsOf(scan))._exportContourFormat(fmt, undefined, { permit }));
const packaged = async (scan: Scan) => saved((await exportsOf(scan))._exportCompletePackage(permit, { shapeStyle: 'smooth', methodTag: 'x', purpose: 'presentation-map' }));
const dem = async (scan: Scan) => saved((await exportsOf(scan))._exportDemPackage(new FakeEl('button')));

interface NativeContours {
  readonly crs?: { readonly properties: { readonly name: string } };
  readonly metadata: { readonly horizontalCrs: string; readonly warnings: readonly string[]; readonly crsOrigin: Record<string, unknown> };
  readonly features: readonly { readonly geometry: { readonly coordinates: readonly (readonly number[])[] } }[];
}
/** The README line of one file in the package. */
const readmeLine = (zip: Uint8Array, file: string): string => textOf(zip, 'site_README.txt').split('\n').find((l) => l.startsWith(`  ${file}: `))!;

/** The raster names no horizontal code, and stands at the coordinates of the source. */
const expectNoCode = async (zip: Uint8Array, name: string): Promise<void> => {
  const info = await readGeoTiffInfo(new Blob([extractEntry(zip, name)! as BlobPart]));
  expect(info.crs?.epsg ?? null, name).toBeNull();
  expect(Math.abs(info.transform!.c - SF_FT[0]), name).toBeLessThan(100);
};

describe('contours in the source CRS of a scan whose unit is not that of its code', () => {
  it.each(CONFLICTS)('%s: no crs member, no code in the name, both units in the metadata, unchanged coordinates', async (_name, record) => {
    const file = await contours(await opened(record, SF_FT), 'geojson-native');
    expect(file.name).toBe('site-native.geojson');
    const json = JSON.parse(file.text) as NativeContours;
    expect(json).not.toHaveProperty('crs');
    expect(json.metadata.horizontalCrs).toBe('NAD83 / UTM zone 10N (EPSG:26910)');
    expect(json.metadata.warnings).toContain(`No crs member is written: ${BOTH_UNITS}.`);
    expect(json.metadata.crsOrigin.unitConflict).toBe(`${BOTH_UNITS}.`);
    // The same vertices as under the code alone, in the numbers of the source.
    const alone = JSON.parse((await contours(await opened({ keys: [[1024, 1], [3072, 26910]] }, SF_FT), 'geojson-native')).text) as NativeContours;
    expect(json.features.map((f) => f.geometry)).toEqual(alone.features.map((f) => f.geometry));
    const [x, y] = json.features[0]!.geometry.coordinates[0]!;
    expect(Math.abs(x! - SF_FT[0])).toBeLessThan(60);
    expect(Math.abs(y! - SF_FT[1])).toBeLessThan(60);
  });

  it.each([['a WKT', YARD], ['a unit key', YARD_KEY]])('a unit given by its size in %s: the same, and the size is named', async (_name, record) => {
    const file = await contours(await opened(record, SF_YARD), 'geojson-native');
    expect(file.name).toBe('site-native.geojson');
    const json = JSON.parse(file.text) as NativeContours;
    expect(json).not.toHaveProperty('crs');
    expect(json.metadata.warnings).toContain('No crs member is written: EPSG:26910 is defined in metres, but the source gives its coordinates in a unit of 0.9144 m.');
  });

  it.each(CONFLICTS)('%s: the same in Complete (ZIP), and its README names the system and both units', async (_name, record) => {
    const zip = (await packaged(await opened(record, SF_FT))).bytes;
    const json = jsonOf<NativeContours>(zip, 'site_Contours_SourceCRS.geojson');
    expect(json).not.toHaveProperty('crs');
    expect(json.metadata.warnings).toContain(`No crs member is written: ${BOTH_UNITS}.`);
    expect(readmeLine(zip, 'site_Contours_SourceCRS.geojson')).toBe(
      `  site_Contours_SourceCRS.geojson: The same lines in the coordinates of the source. No crs member is written: ${BOTH_UNITS}. Not RFC 7946.`,
    );
    for (const raster of ['site_DTM.tif', 'site_Support.tif']) {
      expect(readmeLine(zip, raster)).toContain(` No horizontal CRS key is written: ${BOTH_UNITS}. Confirm the unit of the source before you assign one.`);
      await expectNoCode(zip, raster);
      expect(new TextDecoder('latin1').decode(extractEntry(zip, raster)!)).toContain(BOTH_UNITS);
    }
    expect(textOf(zip, 'site_Provenance.json')).toContain(BOTH_UNITS);
  }, 60_000);

  it.each(AGREES)('%s: the crs member, the code in the name and no word of a conflict', async (_name, record) => {
    const scan = await opened(record, SF_FT);
    const file = await contours(scan, 'geojson-native');
    expect(file.name).toBe('site-native-EPSG26910.geojson');
    expect((JSON.parse(file.text) as NativeContours).crs!.properties.name).toBe('urn:ogc:def:crs:EPSG::26910');
    const zip = (await packaged(scan)).bytes;
    expect((await readGeoTiffInfo(new Blob([extractEntry(zip, 'site_DTM.tif')! as BlobPart]))).crs?.epsg).toBe(26910);
    expect(jsonOf<NativeContours>(zip, 'site_Contours_SourceCRS.geojson').crs!.properties.name).toBe('urn:ogc:def:crs:EPSG::26910');
    expect(readmeLine(zip, 'site_Contours_SourceCRS.geojson')).toContain('declared with the pre-RFC crs member');
    for (const text of [file.text, textOf(zip, 'site_README.txt'), textOf(zip, 'site_Provenance.json'), (await dem(scan)).text]) {
      expect(text).not.toMatch(/is defined in metres|unitConflict/);
    }
  }, 60_000);
});

describe('a unit whose factor is written with few decimals', () => {
  it.each([
    ['a US survey foot of 0.3048006 m under EPSG:2227', { wkt: WKT1_2227.replace(/UNIT\["US survey foot".*?\]\]/, 'UNIT["US survey foot",0.3048006,AUTHORITY["EPSG","9003"]]') }, SF_2227, 2227],
    ['a US survey foot of 0.304801 m under EPSG:2227', { wkt: WKT1_2227.replace(/UNIT\["US survey foot".*?\]\]/, 'UNIT["Foot_US",0.304801]') }, SF_2227, 2227],
    ['a metre of 0.9999999 m under EPSG:26910', { wkt: utm10('UNIT["metre",0.9999999]') }, SF_M, 26910],
  ] as readonly (readonly [string, CrsRecord, XY, number])[])('%s: the files are those of a scan whose unit is that of the code', async (_name, record, at, epsg) => {
    const scan = await opened(record, at);
    const file = await contours(scan, 'geojson-native');
    expect(file.name).toBe(`site-native-EPSG${epsg}.geojson`);
    expect((JSON.parse(file.text) as NativeContours).crs!.properties.name).toBe(`urn:ogc:def:crs:EPSG::${epsg}`);
    const xyz = new TextDecoder().decode(await exportCloudBytesWithDigests(scan.cloud, 'xyz', false, { crs: scan.service.current()! }));
    expect(xyz.split('\n')).toContain(`# crs: EPSG:${epsg}`);
    expect(file.text + xyz).not.toMatch(/ is defined in |unitConflict/);
  });
});

describe('every other file that names the code beside coordinates of the source names both units', () => {
  it.each(CONFLICTS)('%s: contour DXF and SVG', async (_name, record) => {
    const scan = await opened(record, SF_FT);
    for (const fmt of ['dxf', 'svg'] as const) expect((await contours(scan, fmt)).text, fmt).toContain(BOTH_UNITS);
  });

  it.each([
    [...CONFLICTS[0]!, 'GeoTIFF CRS', 'Assign every GeoTIFF in this folder the horizontal CRS in site-chm.prj, which states the unit of the source.'],
    [...CONFLICTS[1]!, '.prj', 'Confirm the unit of the source before you assign one.'],
  ] as const)('%s: DEM (ZIP)', async (_name, record, label, end) => {
    const zip = (await dem(await opened(record, SF_FT))).bytes;
    const readme = textOf(zip, 'site-README.txt').replace(/\n {17}/g, ' ');
    const line = readme.split('\n').find((l) => l.startsWith(`  ${label} `)) ?? '';
    expect(line).toContain(`No .tif file here carries a horizontal CRS key: ${BOTH_UNITS}. ${end}`);
    for (const raster of ['site-dtm.tif', 'site-dsm.tif', 'site-chm.tif']) await expectNoCode(zip, raster);
    // Six bands, which the image reader does not open: the ProjectedCSType entry is looked for in the bytes.
    const entry = String.fromCharCode(0x00, 0x0c, 0, 0, 1, 0, 26910 & 0xff, 26910 >> 8);
    const latin = (name: string, from: Uint8Array): boolean => new TextDecoder('latin1').decode(extractEntry(from, name)!).includes(entry);
    expect(latin('site_evidence.tif', zip)).toBe(false);
    expect(latin('site_evidence.tif', (await dem(await opened(AGREES[0]![1], SF_FT))).bytes)).toBe(true);
  }, 60_000);

  it.each(CONFLICTS)('%s: point XYZ, and the text beside a point CSV and a measurement CSV', async (_name, record) => {
    const { cloud, service } = await opened(record, SF_FT);
    const crs = service.current()!;
    const xyz = new TextDecoder().decode(await exportCloudBytesWithDigests(cloud, 'xyz', false, { crs }));
    expect(xyz.split('\n').filter((l) => l.startsWith('#')).join('\n')).toContain(BOTH_UNITS);
    expect(await pointCsvProvenanceWithDigests(cloud, { crs })).toContain(BOTH_UNITS);
    expect(measurementCsvProvenance({ generatedAt: '2026-12-01T00:00:00Z', source: 'site.las', crsName: crs.name, crs }, { pointBasis: 'x', classesEdited: false })).toContain(BOTH_UNITS);
  });

  it('ground points', async () => {
    // The unit key withholds the unit, and the grid needs one, so only the WKT gives a file.
    for (const [record, conflict] of [[BY_WKT, true], [AGREES[0]![1], false]] as const) {
      const selection = await selectGroundPoints({ file: new File([lasOf(record, SF_FT) as BlobPart], 'site.las'), spacing: 1 });
      const out = await buildGroundPointsOutput({
        selection, frame: 'survey', sourceName: 'site.las', sourceSha256: null, createdAt: '2026-12-01T00:00:00.000Z', software: { app: 'OpenLiDARViewer', version: '0', commit: 'test' },
      });
      expect((out.metadata.limitations as string[]).includes(`${BOTH_UNITS}.`)).toBe(conflict);
      expect(out.readme.includes(`- ${BOTH_UNITS}.`)).toBe(conflict);
    }
  });

  it('the metadata beside the difference raster of a comparison', async () => {
    for (const [record, conflict] of [[BY_WKT, true], [AGREES[0]![1], false]] as const) {
      const { service } = await opened(record, SF_FT);
      const { prj, metadata } = changeRasterSidecars({ crs: service.current()!, valueUnit: 'metre', beforeScan: 'a.las', afterScan: 'b.las', nodata: -9999 });
      expect(prj).toMatch(record === BY_WKT ? /US survey foot/ : /UNIT\["metre"/);
      expect(metadata.split('\n').includes(`Unit: ${BOTH_UNITS}. The .prj states the unit of the source.`)).toBe(conflict);
    }
  });
});

describe('the text header of the points, which a reader takes the CRS from', () => {
  const converted = (scan: Scan, opts: Partial<ConvertOptions>): Uint8Array => {
    const { file, report } = convertCloud(scan.cloud, { format: 'xyz', crsMode: 'keep', resolvedSourceCrs: scan.service.current()!, allowSpectralLoss: true, ...opts });
    expect(file, report.log.map((l) => l.message).join(' ')).not.toBeNull();
    return file!.bytes;
  };
  const pointFiles = async (scan: Scan): Promise<(readonly [string, Uint8Array])[]> => [
    ['XYZ', await exportCloudBytesWithDigests(scan.cloud, 'xyz', false, { crs: scan.service.current()! })],
    ['Keep as XYZ', converted(scan, {})],
    ['Keep as ASC', converted(scan, { format: 'asc' })],
  ];
  const stated = (text: string): string[] => text.split('\n').map((l) => l.replace(/^# /, '')).filter((l) => /^(crs|horizontal-unit|vertical-crs): /.test(l));
  /** The file opened again as a scan of its own: its first point and the CRS the service gives it. */
  async function reopened(bytes: Uint8Array) {
    const cloud = await loadXyz(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'again.xyz');
    const service = new CrsService(memoryPort());
    service.resolveForScan({ name: 'again.xyz', detected: cloud.metadata?.crs ?? undefined, source: 'las-vlr' });
    const at = [cloud.origin[0] + cloud.positions[0]!, cloud.origin[1] + cloud.positions[1]!] as const;
    return { at, origin: cloud.origin, crs: service.current() };
  }

  it.each([
    ['a WKT in US survey feet', BY_WKT, SF_FT, ['crs: NAD83 / UTM zone 10N', 'horizontal-unit: EPSG:9003 US survey foot (1200/3937 m)'], 'us-survey-foot'],
    ['a unit key of US survey feet, which the reader does not take', BY_KEY, SF_FT, ['crs: NAD83 / UTM zone 10N'], 'unknown'],
    ['a WKT in yards, which no header line can state', YARD, SF_YARD, ['crs: NAD83 / UTM zone 10N'], 'unknown'],
    ['a unit key of yards, which the reader does not take', YARD_KEY, SF_YARD, ['crs: NAD83 / UTM zone 10N'], 'unknown'],
  ] as const)('%s: names the system without its code, and the reopened file is not placed by it', async (_name, record: CrsRecord, at: XY, lines, unit) => {
    for (const [name, bytes] of await pointFiles(await opened(record, at))) {
      const again = await reopened(bytes);
      expect(again.at[0], name).toBeCloseTo(at[0] + 10, 2);
      expect(again.at[1], name).toBeCloseTo(at[1] + 20, 2);
      expect(makeLocalToLonLat(again.crs, again.origin), name).toBeNull();
      expect(again.crs?.epsg ?? null, name).toBeNull();
      expect(again.crs?.linearUnit ?? 'unknown', name).toBe(unit);
      expect(stated(new TextDecoder().decode(bytes)), name).toEqual(lines);
    }
  });

  /** A code OLV has no name for, with the unit of the file in the place of the last word. */
  const words = (unit: string, epsg = 2227): string => `crs: EPSG:${epsg} is defined in US survey feet, but the source gives its coordinates in ${unit}`;
  const keyed = (epsg: number, unit: number): CrsRecord => ({ keys: [[1024, 1], [3072, epsg], [3076, unit]] });
  const UNNAMED: readonly (readonly [string, CrsRecord, readonly string[]])[] = [
    ['EPSG:2227 with a unit key of metres', keyed(2227, 9001), [words('metres')]],
    ['EPSG:2227 with a unit key of international feet', keyed(2227, 9002), [words('feet')]],
    ['EPSG:2272 with a unit key of international feet', keyed(2272, 9002), [words('feet', 2272)]],
    ['a WKT of EPSG:2227 in metres that gives no name', { wkt: WKT1_2227.replace(/^PROJCS\["[^"]*"/, 'PROJCS["unnamed"').replace(/UNIT\["US survey foot".*?\]\]/, METRE) }, [words('metres'), 'horizontal-unit: EPSG:9001 metre']],
  ];

  it.each(UNNAMED)('%s: a system without a name is given by its code and both units in words, and does not place the reopened file', async (_name, record, lines) => {
    const scan = await opened(record, SF_2227);
    for (const [name, bytes] of await pointFiles(scan)) {
      expect(stated(new TextDecoder().decode(bytes)), name).toEqual(lines);
      const again = await reopened(bytes);
      expect(again.crs?.epsg ?? null, name).toBeNull();
      expect(makeLocalToLonLat(again.crs, again.origin), name).toBeNull();
      // A unit withheld from the measurements of the scan is not given to the reopened file.
      expect(again.crs?.linearUnit ?? 'unknown', name).toBe(scan.service.current()!.linearUnit);
    }
    expect(stated(await pointCsvProvenanceWithDigests(scan.cloud, { crs: scan.service.current()! }))).toEqual(lines);
  });

  it('gives the same line once the code of the file is set in the Inspector', async () => {
    const scan = await opened(keyed(2227, 9001), SF_2227);
    scan.service.setOverride({ override: { epsg: 2227, kind: 'projected' }, detected: scan.detected, source: 'las-vlr' });
    for (const [name, bytes] of await pointFiles(scan)) expect(stated(new TextDecoder().decode(bytes)), name).toEqual([words('metres')]);
  });

  it('keeps the code of the heights', async () => {
    const compound = `COMPD_CS["NAD83 / UTM zone 10N + NAVD88 height",${utm10(US_FOOT)},VERT_CS["NAVD88 height (ftUS)",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["US survey foot",0.304800609601219,AUTHORITY["EPSG","9003"]],AUTHORITY["EPSG","6360"]]]`;
    for (const [name, bytes] of await pointFiles(await opened({ wkt: compound }, SF_FT))) {
      expect(stated(new TextDecoder().decode(bytes)).slice(1), name).toEqual(['horizontal-unit: EPSG:9003 US survey foot (1200/3937 m)', 'vertical-crs: EPSG:6360']);
      expect((await reopened(bytes)).crs?.verticalEpsg, name).toBe(6360);
    }
  });

  it('keeps the code where the unit is that of the code, and where Assign states it', async () => {
    for (const [, record] of AGREES) {
      for (const [name, bytes] of await pointFiles(await opened(record, SF_M))) expect(stated(new TextDecoder().decode(bytes)), name).toEqual(['crs: EPSG:26910']);
    }
    const assigned = converted(await opened(BY_WKT, SF_M), { crsMode: 'assign', targetEpsg: 26910 });
    expect(stated(new TextDecoder().decode(assigned))).toEqual(['crs: EPSG:26910']);
  });

  it('is the same in the text beside a point CSV', async () => {
    const { cloud, service } = await opened(BY_WKT, SF_FT);
    expect(stated(await pointCsvProvenanceWithDigests(cloud, { crs: service.current()! }))).toEqual(['crs: NAD83 / UTM zone 10N', 'horizontal-unit: EPSG:9003 US survey foot (1200/3937 m)']);
  });

  it.each([
    ['a WKT in US survey feet', BY_WKT, SF_FT, /^PROJCS\["NAD83 \/ UTM zone 10N".*UNIT\["US survey foot"/s, `The crs line of the file gives no EPSG code for the coordinates. ${BOTH_UNITS}.`, 'crs: NAD83 / UTM zone 10N'],
    ['a unit key of US survey feet', BY_KEY, SF_FT, null, `The crs line of the file gives no EPSG code for the coordinates, and no .prj is written. ${BOTH_UNITS}.`, 'crs: NAD83 / UTM zone 10N'],
    ['a unit key of yards', YARD_KEY, SF_YARD, null, 'The crs line of the file gives no EPSG code for the coordinates, and no .prj is written. EPSG:26910 is defined in metres, but the source gives its coordinates in a unit of 0.9144 m.', 'crs: NAD83 / UTM zone 10N'],
    ['EPSG:2227 with a unit key of metres', keyed(2227, 9001), SF_2227, null, `The crs line of the file gives no EPSG code for the coordinates, and no .prj is written. ${words('metres').slice(5)}.`, words('metres')],
  ] as const)('%s: the converter says so, in the panel and in a batch', async (_name, record: CrsRecord, at: XY, prj, message, line) => {
    const scan = await opened(record, at);
    const one = convertCloud(scan.cloud, { format: 'xyz', crsMode: 'keep', resolvedSourceCrs: scan.service.current()!, allowSpectralLoss: true });
    if (prj) expect(one.file!.prj).toMatch(prj);
    else expect(one.file!.prj).toBeUndefined();
    expect(one.report.log.filter((l) => l.level === 'warn').map((l) => l.message)).toContain(message);
    expect(one.report.log.map((l) => l.message).join('\n')).not.toMatch(/recorded in the file header only|the name is not written/);
    const bytes = lasOf(record, at);
    const [row] = await runBatch(
      [{ name: 'site.las', sizeBytes: bytes.length, bytes: async () => bytes.slice().buffer as ArrayBuffer }],
      { format: 'xyz', crsMode: 'keep', allowSpectralLoss: true }, async () => scan.cloud,
    );
    expect(stated(new TextDecoder().decode(row!.file!.bytes))[0]).toBe(line);
    expect(new TextDecoder().decode(row!.file!.bytes)).toContain(message.split('. ').at(-1)!.slice(0, -1));
  });
});

describe('the CRS origin line', () => {
  it.each([
    ['es', 'EPSG:26910 está definido en metros, pero la fuente da sus coordenadas en pies topográficos de EE. UU.'],
    ['pt', 'EPSG:26910 é definido em metros, mas a fonte dá suas coordenadas em pés topográficos dos EUA'],
    ['fr', 'EPSG:26910 est défini en mètres, mais la source donne ses coordonnées en pieds topographiques américains'],
    ['de', 'EPSG:26910 ist in Metern definiert, die Quelle gibt ihre Koordinaten aber in US-Vermessungsfuß an'],
    ['en', BOTH_UNITS],
  ] as const)('of a terrain report in the export language, %s', async (lang, text) => {
    const { service } = await opened(BY_WKT, SF_FT);
    expect(localizedCrsOrigin(crsOriginOf(service.current()), reportWords({ lang, numberStyle: 'point' }))).toContain(text);
  });

  it('of a yard, whose size is written with the decimal mark of the language', async () => {
    const { service } = await opened(YARD, SF_YARD);
    const origin = crsOriginOf(service.current());
    expect(localizedCrsOrigin(origin, reportWords({ lang: 'en', numberStyle: 'point' }))).toContain('in a unit of 0.9144 m');
    expect(localizedCrsOrigin(origin, reportWords({ lang: 'de', numberStyle: 'comma' }))).toContain('in einer Einheit von 0,9144 m');
  });

  it('of a converted file says nothing of the unit of a code that a typed one replaces', async () => {
    const metresUnder2227 = { wkt: WKT1_2227.replace(/UNIT\["US survey foot".*?\]\]/, METRE) };
    const { cloud, service } = await opened(metresUnder2227, SF_M);
    const own = service.current()!;
    const digests = await resolveExportDigests(undefined, own);
    const header = (opts: Partial<Parameters<typeof convertCloud>[1]>): string => {
      const { file, report } = convertCloud(cloud, { format: 'xyz', crsMode: 'keep', resolvedSourceCrs: own, digests, allowSpectralLoss: true, ...opts });
      expect(file, report.log.map((l) => l.message).join(' ')).not.toBeNull();
      return new TextDecoder().decode(file!.bytes).split('\n').filter((l) => l.startsWith('#')).join('\n');
    };
    expect(header({})).toContain('EPSG:2227 is defined in US survey feet, but the source gives its coordinates in metres');
    const typed = header({ crsMode: 'reproject', sourceEpsg: 26910, sourceEpsgReplaces: true, targetEpsg: 4326 });
    expect(typed).toContain('EPSG:26910');
    expect(typed).not.toContain('is defined in');
  });
});
