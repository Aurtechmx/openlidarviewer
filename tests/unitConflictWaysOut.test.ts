/**
 * unitConflictWaysOut.test.ts: a scan whose file states another unit than the
 * definition of its EPSG code. No longitude and latitude export places it, and
 * the refusal gives a way out for each case: the code is right, or the unit is.
 * Reproject refuses such a scan too, and one whose source code is typed in
 * another unit than the file states. Each way is followed here with the reader,
 * the CRS service, the converter and the KML writer, and the scan it leads to
 * lies where PROJ 9.8.1 has the points (`cs2cs`, PROJ_NETWORK=OFF).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { crsIsKnown, exportScanFootprintKml, scanFootprintStatus, siteKmlStatus, type KmlActionDeps } from '../src/app/kmlActions';
import { convertCloud } from '../src/convert/convertCloud';
import { ownCodeUnitConflict } from '../src/convert/epsgUnitConflict';
import { reprojectUnitProblem, sourceInEffect } from '../src/convert/sourceInEffect';
import type { ConvertOptions } from '../src/convert/types';
import { lonLatCrsRefusal, LONLAT_UNSUPPORTED_CRS, resolveLocalToLonLat } from '../src/export/lonLatMapper';
import { listCrsEntries } from '../src/geo/CrsRegistry';
import { CrsService } from '../src/geo/CrsService';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { loadLas } from '../src/io/loadLas';
import { loadXyz } from '../src/io/loadXyz';
import { loadKmlExport } from '../src/lazyChunks';
import { runBatchDialog, typeEpsg } from './helpers/batchDialogHarness';
import { memoryPort } from './helpers/crsTestKit';
import { exportStatus, installFakeDom, panelFor, pickFormat, pressExport, settleTicks } from './helpers/exportPanelHarness';
import { placedLas } from './helpers/placedLas';
import { lasOf, type CrsRecord } from './support/unitConflictScans';

const written = vi.hoisted(() => [] as { readonly name: string; readonly bytes: Uint8Array }[]);
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<typeof import('../src/io/download')>()),
  downloadBytes: (name: string, bytes: Uint8Array) => { written.push({ name, bytes }); }, triggerDownload: () => {},
}));
beforeEach(() => { written.length = 0; });

type Keys = readonly (readonly [number, number])[];

const NAD83 = 'GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';
const utm15 = (unit: string, epsg = 26915): string =>
  `PROJCS["NAD83 / UTM zone 15N",${NAD83},PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-93],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],${unit},AUTHORITY["EPSG","${epsg}"]]`;
const california3 = (unit: string): string =>
  `PROJCS["NAD83 / California zone 3 (ftUS)",${NAD83},PROJECTION["Lambert_Conformal_Conic_2SP"],PARAMETER["standard_parallel_1",38.4333333333333],PARAMETER["standard_parallel_2",37.0666666666667],PARAMETER["latitude_of_origin",36.5],PARAMETER["central_meridian",-120.5],PARAMETER["false_easting",6561666.667],PARAMETER["false_northing",1640416.667],${unit},AUTHORITY["EPSG","2227"]]`;
const METRE = 'UNIT["metre",1]';
const US_FOOT = 'UNIT["US survey foot",0.304800609601219]';
const withHeights = (horizontal: string, unit = METRE): string => `COMPD_CS["Site",${horizontal},VERT_CS["Site heights",VERT_DATUM["Site heights",2005],${unit},AXIS["Up",UP]]]`;

/** A LAS 1.2 with GeoKeys, or a LAS 1.4 with a WKT, whose first point is at `at`. */
const las = (record: CrsRecord, at: readonly [number, number]): Uint8Array => lasOf(record, [at[0] - 10, at[1] - 20]);

/** A file as the app opens it, with the code the Inspector can set on it. */
async function opened(bytes: Uint8Array, name = 'site.las') {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const cloud = name.endsWith('.xyz') ? await loadXyz(buffer, name) : await loadLas(buffer, 'las', name);
  const detected = cloud.metadata?.crs ?? undefined;
  const service = new CrsService(memoryPort());
  service.resolveForScan({ name, detected, source: 'las-vlr' });
  return {
    name, cloud, crs: (): ResolvedCrs => service.current()!,
    set: (epsg: number, kind: 'projected' | 'geographic' = 'projected'): void => {
      service.setOverride({ override: { epsg, kind }, detected, source: 'las-vlr' });
    },
  };
}
type Scan = Awaited<ReturnType<typeof opened>>;

/** Longitude and latitude of the first point as an export writes them, or the refusal. */
function placed({ cloud, crs }: Scan): readonly [number, number] | string {
  const mapper = resolveLocalToLonLat(crs(), cloud.origin);
  if (!mapper.ok) return mapper.reason;
  const [lon, lat] = mapper.map([cloud.positions[0], cloud.positions[1], cloud.positions[2]]);
  return [lon, lat];
}

function expectAt(scan: Scan, [lon, lat]: readonly [number, number]): void {
  const at = placed(scan);
  expect(at, String(at)).toHaveLength(2);
  // 1e-6 of a degree is 11 cm of latitude; the file stores centimetres.
  expect(at[0]).toBeCloseTo(lon, 6);
  expect(at[1]).toBeCloseTo(lat, 6);
}

/** The window a conversion is asked for in. The Export tab passes the system in effect, and its source code replaces that of the file. */
type Window = 'Export tab' | 'batch dialog';

/** The bytes the converter writes for the export that a refusal names. */
function exportedAs(way: string, { cloud, crs }: Scan, from: Window = 'Export tab'): Uint8Array {
  const code = /^Assign EPSG:(\d+)/.exec(way)?.[1];
  const how: ConvertOptions = code
    ? { crsMode: 'assign', targetEpsg: Number(code), format: way.endsWith(' as XYZ') ? 'xyz' : 'las' }
    : { crsMode: 'keep', format: way === 'Keep as LAS 1.2' ? 'las' : (() => { throw new Error(`no such export: ${way}`); })() };
  const { file, report } = convertCloud(cloud, { ...how, ...(from === 'Export tab' ? { resolvedSourceCrs: crs() } : {}), allowSpectralLoss: true });
  expect(file, `${way}: ${report.log.map((l) => l.message).join(' ')}`).not.toBeNull();
  return file!.bytes;
}

/** The scan area export of a scan: the message or the file. */
async function scanArea({ name, cloud, crs }: Scan): Promise<{ readonly status: string; readonly errors: string[]; readonly files: string[] }> {
  const [errors, files] = [[] as string[], [] as string[]];
  const { min, max } = cloud.bounds();
  const deps: KmlActionDeps = {
    hasViewer: () => true, geo: () => ({ origin: cloud.origin, crsName: crs().name, name }), crsCurrent: crs, upAxis: () => 'z',
    annotations: () => [], measurements: () => [], viewpoints: () => [], worldUp: () => [0, 0, 1], unitToMetres: () => 1,
    scanExtent: () => ({ extent: { minX: min[0], minY: min[1], maxX: max[0], maxY: max[1] }, basis: 'the resident points', upAxis: 'z' }),
    scanHullPositions: () => null, baseName: (n) => n.replace(/\.[^.]+$/, ''), downloadText: (_n, text) => files.push(text), setError: (m) => errors.push(m), loadKmlExport,
  };
  await exportScanFootprintKml(deps);
  expect(siteKmlStatus(deps)).toEqual(scanFootprintStatus(deps));
  return { status: scanFootprintStatus(deps).reason, errors, files };
}

const ELSEWHERE = 'reproject the scan to WGS 84 with PROJ, GDAL or PDAL, then open the result.';
const IN_THE_INSPECTOR = 'set the coordinate system the points are in, in the Inspector. If it is not listed there, reproject the scan from that system with PROJ, GDAL or PDAL.';

/** 93 W 42 N: E 500000.000 N 4649776.225 in EPSG:26915. */
const IOWA = [500_000, 4_649_776.22] as const;
const IOWA_LON_LAT = [-93, 42] as const;
/** 122.4 W 37.77 N: E 552842.740 N 4180466.012 m in EPSG:26910, E 6012526.733 N 2108410.947 US survey feet in EPSG:2227. */
const SAN_FRANCISCO_M = [552_842.74, 4_180_466.01] as const;
const SAN_FRANCISCO_FT = [6_012_526.73, 2_108_410.95] as const;
const SAN_FRANCISCO_LON_LAT = [-122.4, 37.77] as const;

/** Files that give metres under a code in feet, with the export that writes the unit of the code, and the refusal of each. */
const METRES_UNDER_FEET: readonly (readonly [string, CrsRecord, string])[] = [
  ['LAS 1.2 with GeoKeys', { keys: [[1024, 1], [3072, 2227], [3076, 9001]] }, 'Keep as LAS 1.2'],
  ['LAS 1.4 with a WKT', { wkt: california3(METRE) }, 'Assign EPSG:2227'],
];
const refusedUnderFeet = (way: string): string =>
  'EPSG:2227 is defined in US survey feet, but the source gives its coordinates in metres. '
  + `If the code is right, export with ${way}, reproject that file to WGS 84 with PROJ, GDAL or PDAL, then open the result. If the unit is right, ${IN_THE_INSPECTOR}`;

describe('the code of the file is right: points in feet under a code in feet, and a record that gives metres', () => {
  // PDAL 2.10.2 reads such a file in the metres it states, at 70.47 W 41.09 N (GeoKeys) or 126.98 W 40.54 N (WKT), and the exported one at 122.4 W 37.77 N.
  it.each(METRES_UNDER_FEET)('%s: the export that the refusal names gives the same points in the unit of the code', async (_name, record, way) => {
    const first = ({ cloud: { origin, positions } }: Scan): number[] => [0, 1, 2].map((i) => Number((origin[i]! + positions[i]!).toFixed(2)));
    const scan = await opened(las(record, SAN_FRANCISCO_FT));
    expect(placed(scan)).toBe(refusedUnderFeet(way));
    const again = await opened(exportedAs(way, scan));
    expect(again.crs()).toMatchObject({ epsg: 2227, linearUnit: 'us-survey-foot' });
    expect(ownCodeUnitConflict(again.crs())).toBeNull();
    expect(first(again)).toEqual(first(scan));
    // OLV holds no definition in feet, so that file is reprojected elsewhere, and the result is placed.
    expect(placed(again)).toBe(LONLAT_UNSUPPORTED_CRS);
    expectAt(await opened(las({ keys: [[1024, 2], [2048, 4326]] }, SAN_FRANCISCO_LON_LAT)), SAN_FRANCISCO_LON_LAT);
  });
});

describe('the code of the file is right: points in metres under a code in metres, and a record that gives another unit', () => {
  const FILES: readonly (readonly [string, CrsRecord, string, string])[] = [
    ['LAS 1.2 with GeoKeys in US survey feet and no height unit', { keys: [[1024, 1], [3072, 26915], [3076, 9003]] }, 'US survey feet', 'Keep as LAS 1.2'],
    ['LAS 1.2 with GeoKeys in feet and heights in metres', { keys: [[1024, 1], [3072, 26915], [3076, 9002], [4099, 9001]] }, 'feet', 'Assign EPSG:26915'],
    ['LAS 1.2 with GeoKeys in yards and no height unit', { keys: [[1024, 1], [3072, 26915], [3076, 9096]] }, 'a unit of 0.9144 m', 'Keep as LAS 1.2'],
    ['LAS 1.2 with GeoKeys in a unit of their own size and heights in metres', { keys: [[1024, 1], [3072, 26915], [3076, 32767], [4099, 9001]], doubles: [[3077, 0.9144]] }, 'a unit of 0.9144 m', 'Assign EPSG:26915'],
    ['LAS 1.4 with a WKT in US survey feet', { wkt: utm15(US_FOOT) }, 'US survey feet', 'Assign EPSG:26915'],
    ['LAS 1.4 with a WKT in yards', { wkt: utm15('UNIT["yard",0.9144]') }, 'a unit of 0.9144 m', 'Assign EPSG:26915 as XYZ'],
    ['LAS 1.2 with GeoKeys in US survey feet and a height unit that cannot be read', { keys: [[1024, 1], [3072, 26915], [3076, 9003], [4099, 9095]] }, 'US survey feet', 'Assign EPSG:26915 as XYZ'],
    ['LAS 1.4 with a WKT in US survey feet and heights in metres', { wkt: withHeights(utm15(US_FOOT)) }, 'US survey feet', 'Assign EPSG:26915'],
    ['LAS 1.4 with a WKT in US survey feet and heights in yards', { wkt: withHeights(utm15(US_FOOT), 'UNIT["yard",0.9144]') }, 'US survey feet', 'Assign EPSG:26915 as XYZ'],
  ];

  it.each(FILES)('%s: the export that the refusal names writes a file that is placed', async (_name, record, unit, way) => {
    const scan = await opened(las(record, IOWA));
    const refusal = `EPSG:26915 is defined in metres, but the source gives its coordinates in ${unit}. If the code is right, export with ${way} and open that file. If the unit is right, ${ELSEWHERE}`;
    // The code of the file set in the Inspector leaves the unit of the file, so both states are refused alike.
    for (const inTheInspector of [false, true]) {
      if (inTheInspector) scan.set(26915);
      expect(placed(scan)).toBe(refusal);
      expect(lonLatCrsRefusal(scan.crs())).toBe(refusal);
      const again = await opened(exportedAs(way, scan), way.endsWith('XYZ') ? 'site.xyz' : 'site.las');
      expect(again.crs()).toMatchObject({ epsg: 26915, linearUnit: 'metre' });
      expectAt(again, IOWA_LON_LAT);
    }
  });

  it.each(FILES)('%s: Reproject refuses the scan, names the same export and takes the file it writes', async (_name, record, unit, way) => {
    const scan = await opened(las(record, IOWA));
    const toDegrees = ({ cloud, crs }: Scan) => convertCloud(cloud, { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326, resolvedSourceCrs: crs(), allowSpectralLoss: true });
    const refused = toDegrees(scan);
    expect(refused.file).toBeNull();
    expect(refused.report.log.at(-1)!.message).toContain(
      `EPSG:26915 is defined in metres, but the source gives its coordinates in ${unit}. If the code is right, export with ${way} and reproject that file.`,
    );
    const again = await opened(exportedAs(way, scan), way.endsWith('XYZ') ? 'site.xyz' : 'site.las');
    const moved = toDegrees(again);
    expect(moved.file, moved.report.log.map((l) => l.message).join(' ')).not.toBeNull();
    expectAt(await opened(moved.file!.bytes, 'site.xyz'), IOWA_LON_LAT);
  });

  it('the scan area is refused in those words, and written for the file that the export leads to', async () => {
    const scan = await opened(las(FILES[0][1], IOWA));
    const before = await scanArea(scan);
    expect(before.status).toBe(placed(scan));
    expect(before.errors).toEqual([`Scan area export stopped. ${before.status}`]);
    expect(before.files).toEqual([]);
    const after = await scanArea(await opened(exportedAs('Keep as LAS 1.2', scan)));
    expect(after).toMatchObject({ status: '', errors: [] });
    const [lon, lat] = /<coordinates>\s*([-\d.]+),([-\d.]+)/.exec(after.files[0])!.slice(1).map(Number);
    expect(Math.abs(lon - IOWA_LON_LAT[0])).toBeLessThan(2e-5);
    expect(Math.abs(lat - IOWA_LON_LAT[1])).toBeLessThan(2e-5);
  });
});

describe('the unit of the file is right', () => {
  it.each([
    ['LAS 1.2 with GeoKeys', { keys: [[1024, 1], [3072, 26910], [3076, 9003]] }, 'Keep as LAS 1.2'],
    ['LAS 1.4 with a WKT', { wkt: utm15(US_FOOT, 26910) }, 'Assign EPSG:26910'],
  ] as readonly (readonly [string, CrsRecord, string])[])('points in feet under a code in metres, %s: no system of the Inspector places them, and a file reprojected elsewhere is placed', async (_name, record, way) => {
    const scan = await opened(las(record, SAN_FRANCISCO_FT));
    expect(placed(scan)).toBe(
      `EPSG:26910 is defined in metres, but the source gives its coordinates in US survey feet. If the code is right, export with ${way} and open that file. If the unit is right, ${ELSEWHERE}`,
    );
    // Every system the Inspector offers is in metres or degrees.
    for (const { epsg, kind } of listCrsEntries()) {
      scan.set(epsg, kind);
      const at = placed(scan);
      if (typeof at === 'string') continue;
      expect(Math.hypot(at[0] - SAN_FRANCISCO_LON_LAT[0], at[1] - SAN_FRANCISCO_LON_LAT[1]), `EPSG:${epsg}`).toBeGreaterThan(1);
    }
    expectAt(await opened(las({ keys: [[1024, 2], [2048, 4326]] }, SAN_FRANCISCO_LON_LAT)), SAN_FRANCISCO_LON_LAT);
  });

  it.each(METRES_UNDER_FEET)('points in metres under a code in feet, %s: the system set in the Inspector places them', async (_name, record, way) => {
    const scan = await opened(las(record, SAN_FRANCISCO_M));
    expect(placed(scan)).toBe(refusedUnderFeet(way));
    expect(lonLatCrsRefusal(scan.crs())).toBe(refusedUnderFeet(way));
    scan.set(26910);
    expectAt(scan, SAN_FRANCISCO_LON_LAT);
    expect((await scanArea(scan)).files).toHaveLength(1);
    // The Inspector does not list the zone of the code in metres (EPSG:26943), so the text has another way as well.
    expect(listCrsEntries().map((e) => e.epsg)).not.toContain(26943);
  });
});

describe('a unit given by its factor', () => {
  it('is refused under a code in another unit where the scan was read as metres', async () => {
    // 93 W 42 N in yards; read as metres the numbers are a place at 92.4 W 45.9 N.
    const scan = await opened(las({ wkt: utm15('UNIT["yard",0.9144]') }, [546_806.65, 5_085_057.11]));
    expect(scan.crs()).toMatchObject({ linearUnit: 'unknown', linearUnitByFactor: true, linearUnitToMetres: 0.9144 });
    expect(String(placed(scan))).toMatch(/^EPSG:26915 is defined in metres, but the source gives its coordinates in a unit of 0\.9144 m\. /);
  });

  it.each([
    [METRE, utm15], ['UNIT["Meter",1.0000000001]', utm15], ['UNIT["unit",1]', utm15],
    [US_FOOT, california3], ['UNIT["Foot_US",0.3048006096]', california3], ['UNIT["unit",0.3048006096]', california3],
    ['UNIT["foot",0.3048]', (unit: string) => utm15(unit, 2222)], ['UNIT["unit",0.30480000001]', (unit: string) => utm15(unit, 2222)],
    // The factor as files round it, to six or seven decimals.
    ['UNIT["US survey foot",0.3048006,AUTHORITY["EPSG","9003"]]', california3], ['UNIT["Foot_US",0.304801]', california3],
    ['UNIT["metre",0.9999999]', utm15], ['UNIT["metre",1.0000001]', utm15],
  ] as readonly (readonly [string, (unit: string) => string])[])('is no conflict when it is the unit of the code within rounding: %s', async (unit, wkt) => {
    const scan = await opened(las({ wkt: wkt(unit) }, IOWA));
    expect(ownCodeUnitConflict(scan.crs())).toBeNull();
    expect(reprojectUnitProblem(sourceInEffect(scan.crs(), null, false, () => false), 4326)).toBeNull();
    // EPSG:2227 and EPSG:2222 are in feet, and have no definition here.
    if (wkt === utm15) expectAt(scan, IOWA_LON_LAT);
    else expect(placed(scan)).toBe(LONLAT_UNSUPPORTED_CRS);
  });

  it.each([
    ['UNIT["foot",0.3048]', california3, 'feet'],
    ['UNIT["US survey foot",0.3048006]', (unit: string) => utm15(unit, 2222), 'a unit of 0.3048006 m'],
    ['UNIT["Clarke\'s foot",0.3047972654]', (unit: string) => utm15(unit, 2222), 'a unit of 0.3047972654 m'],
    ['UNIT["German legal metre",1.0000135965]', utm15, 'a unit of 1.0000135965 m'],
  ] as readonly (readonly [string, (unit: string) => string, string])[])('is a conflict when it is another unit close to that of the code: %s', async (unit, wkt, named) => {
    const scan = await opened(las({ wkt: wkt(unit) }, IOWA));
    for (const text of [ownCodeUnitConflict(scan.crs()), reprojectUnitProblem(sourceInEffect(scan.crs(), null, false, () => false), 4326)]) {
      expect(text).toContain(`but the source gives its coordinates in ${named}.`);
    }
    if (wkt === utm15) expect(placed(scan)).toContain(`but the source gives its coordinates in ${named}.`);
  });
});

type XY = readonly [number, number];
type SourceFile = readonly [name: string, bytes: Uint8Array];
/** A file with its first point at `at`; `heights`: its record has the unit of the heights as well. */
type FileAt = (at: XY, heights?: boolean) => SourceFile;
const three = ([x, y]: XY): (readonly [number, number, number])[] => {
  const step = Math.abs(x) < 180 ? 1e-4 : 10;
  return [[x, y, 100], [x + step, y, 101], [x, y + step, 102]];
};
const lasWith = (record: (heights: boolean) => CrsRecord): FileAt => (at, heights = false) => {
  const { keys, wkt } = record(heights);
  return ['site.las', placedLas(three(at), wkt === undefined ? { keys: keys! } : { wkt }, Math.abs(at[0]) < 180 ? 1e-7 : 0.001)];
};
const withKeys = (...keys: Keys): FileAt => lasWith((heights) => ({ keys: heights ? [...keys, [4099, 9001]] : keys }));
const withWkt = (wkt: string): FileAt => lasWith((heights) => ({ wkt: heights ? withHeights(wkt) : wkt }));
const listWith = (...lines: string[]): FileAt => (at, heights = false) => ['site.xyz', new TextEncoder().encode(
  ['# OpenLiDARViewer XYZ export', ...lines, ...(heights ? ['# vertical-unit: EPSG:9001 metre'] : []), ...three(at).map((p) => p.join(' '))].join('\n'),
)];

/** A reprojection as the window asks for it: the file, or why there is none. The Export tab closes its CRS step for a scan with no system. */
function reprojected(from: Window, { cloud, crs }: Scan, sourceEpsg: number | undefined, targetEpsg: number): Uint8Array | string {
  if (from === 'Export tab' && !crsIsKnown(crs())) return 'the CRS step is closed';
  const { file, report } = convertCloud(cloud, {
    format: 'xyz', crsMode: 'reproject', sourceEpsg, targetEpsg, allowSpectralLoss: true,
    ...(from === 'Export tab' ? { resolvedSourceCrs: crs(), sourceEpsgReplaces: true } : {}),
  });
  return file?.bytes ?? report.log.at(-1)!.message;
}

/** 15 E 45 N: E 500000.000 N 4982950.400 in EPSG:32633. */
const ISTRIA = [500_000, 4_982_950.4] as const;
const ISTRIA_LON_LAT = [15, 45] as const;

const ADD_UNIT = 'add a vertical unit to the source file, open it again and ';
const IN_DEGREES = 'give a source EPSG in degrees.';
const OTHER_PROGRAM = 'reproject with PROJ, GDAL or PDAL: OLV holds source definitions in metres and degrees only.';
const BOTH: readonly Window[] = ['Export tab', 'batch dialog'];
const TAB: readonly Window[] = ['Export tab'];

interface Contradicted {
  readonly file: FileAt;
  /** The source code typed; undefined for the code of the file. */
  readonly typed?: number;
  /** The windows that refuse it: the batch dialog reads a file in its own code. */
  readonly windows: readonly Window[];
  readonly gives: string;
  /** The step for each half, and whether the second one asks for the unit of the heights as well where the target is projected. */
  readonly ifCode: string;
  readonly ifUnit: string;
  readonly heights?: boolean;
  /** The first point where the code is right and where the unit is; null where that half is no case of this file. */
  readonly code: XY | null;
  readonly unit: XY | null;
  readonly place?: XY;
}

const DEGREES_OF = (epsg: number): string => `EPSG:${epsg} is defined in metres, but the source gives its coordinates in degrees.`;
const UNREAD = 'but the source does not confirm that unit: the unit it declares differs or cannot be read.';
const inspector = (epsg: number): string => `set EPSG:${epsg} in the Inspector and reproject in the Export tab.`;
const outside = (epsg: number): string => `reproject with PROJ, GDAL or PDAL, with EPSG:${epsg} as the source.`;
const overDegrees = { typed: 26915, gives: DEGREES_OF(26915), ifCode: inspector(26915), ifUnit: IN_DEGREES, heights: true, code: IOWA, unit: IOWA_LON_LAT };

const CONTRADICTED: readonly (readonly [string, Contradicted])[] = [
  ['a geographic code', { ...overDegrees, file: withKeys([1024, 2], [2048, 4326]), windows: TAB }],
  ['a geographic code in a WKT', { ...overDegrees, file: withWkt(`${NAD83.slice(0, -1)},AUTHORITY["EPSG","4269"]]`), windows: TAB }],
  ['a geographic system with no code', { ...overDegrees, file: withKeys([1024, 2]), windows: BOTH }],
  ['a geographic WKT with no code', { ...overDegrees, file: withWkt(NAD83), windows: BOTH }],
  ['the code itself in a geographic record', { ...overDegrees, file: withKeys([1024, 2], [3072, 26915]), typed: undefined, windows: BOTH, ifUnit: 'give a source EPSG in degrees in the Export tab.' }],
  ['the code itself in a geographic record with the unit of the heights', {
    ...overDegrees, file: withKeys([1024, 2], [3072, 26915], [4099, 9001]), typed: undefined, windows: BOTH,
    ifCode: 'export with Assign EPSG:26915 as XYZ and reproject that file.', ifUnit: 'give a source EPSG in degrees in the Export tab.', heights: false,
  }],
  ['the code itself in a geographic record with a unit that cannot be read', {
    ...overDegrees, file: withKeys([1024, 2], [3072, 26915], [3076, 32767]), typed: undefined, windows: BOTH, ifCode: outside(26915), ifUnit: 'give a source EPSG in degrees in the Export tab.',
  }],
  ['a code that the Inspector does not list over a geographic one', {
    ...overDegrees, file: withKeys([1024, 2], [2048, 4326]), typed: 32633, windows: TAB, gives: DEGREES_OF(32633), ifCode: outside(32633), code: ISTRIA, unit: ISTRIA_LON_LAT, place: ISTRIA_LON_LAT,
  }],
  ['another code with US survey feet and no height unit', {
    file: withKeys([1024, 1], [3072, 26912], [3076, 9003]), typed: 26915, windows: TAB, gives: 'EPSG:26915 is defined in metres, but the source gives its coordinates in US survey feet.',
    ifCode: inspector(26915), ifUnit: OTHER_PROGRAM, code: IOWA, unit: IOWA,
  }],
  ['a unit that cannot be read under a code in metres', {
    file: withKeys([1024, 1], [3076, 32767]), typed: 26915, windows: BOTH, gives: `EPSG:26915 is defined in metres, ${UNREAD}`, ifCode: inspector(26915), ifUnit: OTHER_PROGRAM, code: IOWA, unit: IOWA,
  }],
  ['a unit that cannot be read under a code in degrees', {
    file: withKeys([1024, 1], [3076, 32767]), typed: 4326, windows: BOTH, gives: `EPSG:4326 is defined in degrees, ${UNREAD}`, ifCode: outside(4326), ifUnit: OTHER_PROGRAM, code: IOWA_LON_LAT, unit: IOWA,
  }],
  ['a foot of its own under a code in metres', {
    file: withKeys([1024, 1], [3076, 9095]), typed: 26915, windows: BOTH, gives: 'EPSG:26915 is defined in metres, but the source gives its coordinates in a unit of 0.3048007491 m.',
    ifCode: inspector(26915), ifUnit: OTHER_PROGRAM, code: IOWA, unit: IOWA,
  }],
  ['a foot of its own under a code in degrees', {
    file: withKeys([1024, 1], [3076, 9095]), typed: 4326, windows: BOTH, gives: 'EPSG:4326 is defined in degrees, but the source gives its coordinates in a unit of 0.3048007491 m.',
    ifCode: outside(4326), ifUnit: OTHER_PROGRAM, code: IOWA_LON_LAT, unit: IOWA,
  }],
  ['a unit that cannot be read beside the code in degrees of the file', {
    file: withKeys([1024, 1], [2048, 4326], [3076, 32767]), typed: 4326, windows: BOTH, gives: `EPSG:4326 is defined in degrees, ${UNREAD}`, ifCode: outside(4326), ifUnit: OTHER_PROGRAM, code: IOWA_LON_LAT, unit: IOWA,
  }],
  ['metres beside the base code of a projection it does not name', {
    file: withKeys([1024, 1], [3072, 4326], [3076, 9001]), typed: 4326, windows: BOTH, gives: 'EPSG:4326 is defined in degrees, but the source gives its coordinates in metres.',
    ifCode: outside(4326), ifUnit: 'give a source EPSG in metres.', heights: true, code: null, unit: IOWA,
  }],
  ['a geographic code and the unit of the heights', {
    ...overDegrees, file: withKeys([1024, 2], [2048, 4326], [4099, 9001]), windows: TAB, ifCode: 'export with Assign EPSG:26915 and reproject that file.', heights: false,
  }],
  ['a geographic system with no code and heights in yards', {
    ...overDegrees, file: withWkt(withHeights(NAD83, 'UNIT["yard",0.9144]')), windows: BOTH, ifCode: 'export with Assign EPSG:26915 as XYZ and reproject that file.', heights: false,
  }],
  ['metres and no code under a code in degrees', {
    file: withKeys([1024, 1], [3076, 9001]), typed: 4326, windows: BOTH, gives: 'EPSG:4326 is defined in degrees, but the source gives its coordinates in metres.',
    ifCode: 'export with Assign EPSG:4326 and reproject that file.', ifUnit: 'give a source EPSG in metres.', code: IOWA_LON_LAT, unit: IOWA,
  }],
];

/**
 * What comes of a step that a refusal names, done to a file with its first
 * point at `at`: the reprojected file, or why there is none. Null where the
 * step is to reproject in another program.
 */
async function done(step: string, { file, typed }: Pick<Contradicted, 'file' | 'typed'>, at: XY, from: Window, target: number): Promise<Uint8Array | string | null> {
  if (step.startsWith('reproject with PROJ, GDAL or PDAL')) return null;
  const [name, bytes] = file(at, step.startsWith(ADD_UNIT));
  const scan = await opened(bytes, name);
  const set = /^set EPSG:(\d+) in the Inspector and reproject in the Export tab\.$/.exec(step);
  if (set) {
    expect(listCrsEntries().map((e) => e.epsg)).toContain(Number(set[1]));
    scan.set(Number(set[1]));
    return reprojected('Export tab', scan, undefined, target);
  }
  const way = /^export with (.+) and reproject that file\.$/.exec(step)?.[1];
  if (way) {
    const again = await opened(exportedAs(way, scan, from), way.endsWith('XYZ') ? 'site.xyz' : 'site.las');
    // The source field of the Export tab is empty for another scan; that of the batch dialog keeps its code.
    return reprojected(from, again, from === 'Export tab' ? undefined : typed, target);
  }
  const give = /give a source EPSG in (degrees|metres)( in the Export tab)?\.$/.exec(step);
  expect(give, `no such step: ${step}`).not.toBeNull();
  return reprojected(give![2] ? 'Export tab' : from, scan, give![1] === 'degrees' ? 4326 : 26915, target);
}

/** A step ends at the place of the points: it leads to no second refusal and to no other place. */
async function expectEnds(step: string, file: Pick<Contradicted, 'file' | 'typed'>, at: XY, from: Window, target: number, place: XY): Promise<void> {
  const made = await done(step, file, at, from, target);
  if (made === null) return;
  expect(typeof made, `${step} leads to: ${String(made).slice(0, 300)}`).toBe('object');
  expectAt(await opened(made as Uint8Array, 'site.xyz'), place);
}

/** The steps a refusal of Reproject names: for a code that is right and for a unit that is, or the only one. */
const stepsOf = (refusal: string): string[] => (/ If the code is right, (.+?\.) If the unit is right, (.+)$/.exec(refusal) ?? / so (.+)$/.exec(refusal) ?? []).slice(1);

describe('Reproject with a source code in another unit than the file states', () => {
  describe.each(CONTRADICTED)('%s', (_name, c) => {
    // A geographic target and a projected one: only the second gives heights with no unit one.
    const targets = c.typed === 4326 ? [3857] : [4326, 3857];
    const runs = c.windows.flatMap((from) => targets.map((target) => [from, target] as const));

    it.each(runs)('%s, target EPSG:%i: each step that the refusal names ends at the place of the points', async (from, target) => {
      const ifUnit = (c.heights && target === 3857 ? ADD_UNIT : '') + c.ifUnit;
      for (const [half, at] of [['code', c.code], ['unit', c.unit]] as const) {
        if (at === null) continue;
        const [name, bytes] = c.file(at);
        const refusal = String(reprojected(from, await opened(bytes, name), c.typed, target));
        await expectEnds(stepsOf(refusal)[half === 'code' ? 0 : 1], c, at, from, target, c.place ?? IOWA_LON_LAT);
        expect(refusal).toBe(`Reproject refused: ${c.gives} If the code is right, ${c.ifCode} If the unit is right, ${ifUnit}`);
      }
    });
  });

  it.each([
    ['no code', ['# columns: lon lat z'], 26915, ['batch dialog'], IN_DEGREES, false],
    ['the code itself', ['# columns: lon lat z', '# crs: EPSG:26915'], undefined, BOTH, 'give a source EPSG in degrees in the Export tab.', true],
    ['a geographic code', ['# columns: lon lat z', '# crs: EPSG:4326'], 26915, TAB, IN_DEGREES, true],
  ] as [string, string[], number | undefined, Window[], string, boolean][])('columns of longitude and latitude and %s: no code in metres can be right, and the one step named works', async (_name, lines, typed, windows, step, heights) => {
    const file = listWith(...lines);
    for (const from of windows) for (const target of [4326, 3857]) {
      const [name, bytes] = file(IOWA_LON_LAT);
      const refusal = String(reprojected(from, await opened(bytes, name), typed, target));
      for (const named of stepsOf(refusal)) await expectEnds(named, { file, typed }, IOWA_LON_LAT, from, target, IOWA_LON_LAT);
      expect(refusal).toBe(`Reproject refused: ${DEGREES_OF(26915)} Its columns are longitude and latitude, so ${(heights && target === 3857 ? ADD_UNIT : '') + step}`);
    }
  });
});

describe('the windows', () => {
  beforeAll(() => { installFakeDom(); });
  const refusal = `Reproject refused: ${DEGREES_OF(26915)} If the code is right, ${inspector(26915)} If the unit is right, ${IN_DEGREES}`;

  it('the Export tab says it, and reprojects the scan once its code is set in the Inspector', async () => {
    const [name, bytes] = withKeys([1024, 2], [2048, 4326])(IOWA);
    const scan = await opened(bytes, name);
    const root = await panelFor(scan.cloud, { getResolvedSourceCrs: scan.crs });
    pickFormat(root, 'Reproject');
    typeEpsg(root.findByClass('olv-bc-field'), 'Override source EPSG', 26915);
    typeEpsg(root.findByClass('olv-bc-field'), 'Target EPSG', 4326);
    await settleTicks();
    await pressExport(root);
    expect(exportStatus(root).textContent).toBe(refusal);
    expect(written).toEqual([]);
    scan.set(26915);
    await pressExport(root);
    expect(written, exportStatus(root).textContent).toHaveLength(1);
    expectAt(await opened(written[0].bytes, written[0].name), IOWA_LON_LAT);
  });

  it('the batch dialog says it for a file with no code, and the steps it names work', async () => {
    const files = [['wkt.las', withWkt(NAD83)(IOWA)[1]], ['columns.xyz', listWith('# columns: lon lat z')(IOWA_LON_LAT)[1]]] as const;
    const refused = await runBatchDialog({ format: 'LAS 1.2', mode: 'Reproject', source: 26915, target: 4326 }, files);
    expect(refused.states).toEqual(['failed', 'failed']);
    expect(refused.said).toContain(refusal);
    expect(refused.said).toContain(`Reproject refused: ${DEGREES_OF(26915)} Its columns are longitude and latitude, so ${IN_DEGREES}`);
    const again = await runBatchDialog({ format: 'LAS 1.2', mode: 'Reproject', source: 4326, target: 3857 }, [files[1]]);
    expect(again.states, again.said).toEqual(['done']);
    expectAt(await opened(again.produced[0].bytes), IOWA_LON_LAT);
  });
});
