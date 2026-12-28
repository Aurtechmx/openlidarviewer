/**
 * las12RecordWithoutCode.test.ts: the coordinate record of a LAS 1.2 file
 * written from a source that gives no EPSG code. The record names no system, so
 * a reader takes x and y for lengths on the ground and z for heights. Each
 * source is opened from bytes, exported, and the file is opened again: the copy
 * states no length and no height that the source withholds, and no other unit.
 * The units are also read with PDAL when `pdal` is on PATH; those cases are
 * reported as skipped otherwise.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { lasToLaz } from '../src/convert/lazWrite';
import type { ConvertReport } from '../src/convert/types';
import { CrsService } from '../src/geo/CrsService';
import { spatialContextFrom, verticalMetresPerUnit } from '../src/geo/SpatialContext';
import { UNIT_FACTORS } from '../src/units/units';
import type { PointCloud } from '../src/model/PointCloud';
import { memoryPort } from './helpers/crsTestKit';
import { buildLas } from './helpers/rawLas';

type Keys = readonly (readonly [number, number | string])[];
/** The bytes of a source: a LAS 1.2 with GeoKeys, a LAS 1.4 with a WKT, or a point list. */
type Source = { readonly keys: Keys; readonly at?: Place } | { readonly wkt: string; readonly at?: Place } | { readonly list: string };
type Place = readonly [number, number];

const SITE: Place = [500_000, 60_000];
/** 59.9 N 10.75 E in Web Mercator, where 100 units are 50.18 m on the ground. */
const OSLO: Place = [1_196_684.5, 8_379_889.5];
/** 0.9 N 10.75 E: a Mercator is within 1% of true scale here. */
const EQUATOR: Place = [1_196_684.5, 100_000.5];
const EARTH_CENTRED: Place = [3_148_000.5, 598_000.5];

const US_FOOT = UNIT_FACTORS.M_PER_US_FT;
const [METRES, FEET, US_FEET] = ['UNIT["metre",1]', 'UNIT["foot",0.3048]', 'UNIT["US survey foot",0.304800609601219]'] as const;
const NAD83 = 'GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';
const WGS84 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]';
const county = (unit: string): string =>
  `PROJCS["County grid",${NAD83},PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",40],PARAMETER["central_meridian",-111.5],PARAMETER["scale_factor",0.9999],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],${unit}]`;
const mercator = `PROJCS["Site Mercator",${WGS84},PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",0],PARAMETER["scale_factor",1],PARAMETER["false_easting",10],PARAMETER["false_northing",0],${METRES}]`;
const heights = (name: string, unit: string, axis: 'UP' | 'DOWN' = 'UP', code = ''): string =>
  `VERT_CS["${name}",VERT_DATUM["${name}",2005],${unit},AXIS["Up",${axis}]${code && `,AUTHORITY["EPSG","${code}"]`}]`;
const compound = (horizontal: string, vertical: string): string => `COMPD_CS["Site",${horizontal},${vertical}]`;
const site2 = (unit: string): string =>
  `PROJCRS["Site grid",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",ELLIPSOID["GRS 1980",6378137,298.257222101,LENGTHUNIT["metre",1]]]],CONVERSION["Site",METHOD["Transverse Mercator"],PARAMETER["Latitude of natural origin",40],PARAMETER["Longitude of natural origin",-111.5],PARAMETER["Scale factor at natural origin",0.9999],PARAMETER["False easting",500000],PARAMETER["False northing",0]],CS[Cartesian,2],AXIS["easting",east],AXIS["northing",north],${unit}]`;

const UTM_ROWS = '457632.986 4483374.791 100.5\n457732.986 4483374.791 101.5\n457632.986 4483474.791 102.5\n';
const DEGREE_ROWS = '-111.5012345 40.5012345 100.5\n-111.5009876 40.5019999 101.25\n-111.4998765 40.5023456 102\n';
const list = (lines: string, rows: string): Source => ({ list: `# OpenLiDARViewer XYZ export\n${lines}${rows}` });

function lasBytes(source: Exclude<Source, { list: string }>): Uint8Array {
  const at = source.at ?? SITE;
  const vlrs: { userId: string; recordId: number; data: Uint8Array }[] = [];
  const add = (recordId: number, data: Uint8Array): void => { vlrs.push({ userId: 'LASF_Projection', recordId, data }); };
  if ('wkt' in source) add(2112, new TextEncoder().encode(`${source.wkt}\0`));
  else {
    let text = '';
    const words = [1, 1, 0, source.keys.length];
    for (const [id, value] of source.keys) {
      if (typeof value === 'number') words.push(id, 0, 1, value);
      else { words.push(id, 34737, value.length + 1, text.length); text += `${value}|`; }
    }
    add(34735, new Uint8Array(Uint16Array.from(words).buffer));
    if (text) add(34737, new TextEncoder().encode(`${text}\0`));
  }
  const v14 = 'wkt' in source;
  return buildLas({ version: v14 ? '1.4' : '1.2', pdrf: v14 ? 6 : 3, globalEncoding: v14 ? 16 : 0, points: [{ cls: 2 }, { cls: 2 }, { cls: 2 }], vlrs, offset: [at[0], at[1], 100] });
}

const open = (bytes: Uint8Array, name: string): Promise<PointCloud> => decodeFull(bytes.slice().buffer as ArrayBuffer, name);
const openSource = (source: Source): Promise<PointCloud> =>
  'list' in source ? open(new TextEncoder().encode(source.list), 'site.xyz') : open(lasBytes(source), 'site.las');

/** Keep as LAS 1.2 from the Export tab, which passes the coordinate system of the Inspector, and from the batch dialog, which passes none. */
function keptAsLas12(cloud: PointCloud): { readonly file: Uint8Array; readonly said: readonly string[]; readonly report: ConvertReport } {
  const service = new CrsService(memoryPort());
  service.resolveForScan({ name: cloud.name, detected: cloud.metadata?.crs ?? undefined, source: 'las-vlr' });
  const tab = convertCloud(cloud, { format: 'las', crsMode: 'keep', resolvedSourceCrs: service.current(), sourceEpsgReplaces: true, allowSpectralLoss: true, lossPolicy: {} });
  const batch = convertCloud(cloud, { format: 'las', crsMode: 'keep', allowSpectralLoss: true, lossPolicy: {} });
  const said = tab.report.log.map((l) => l.message);
  expect(tab.file, said.join(' ')).not.toBeNull();
  expect(batch.file!.bytes).toEqual(tab.file!.bytes);
  return { file: tab.file!.bytes, said, report: tab.report };
}

/** The GeoKeys of a LAS 1.2 file, or null when it has no such record. */
function keysOf(bytes: Uint8Array): [number, number][] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = view.getUint16(94, true);
  for (let n = view.getUint32(100, true); n > 0; n--) {
    if (view.getUint16(at + 18, true) === 34735) {
      return Array.from({ length: view.getUint16(at + 60, true) }, (_, k) => [view.getUint16(at + 62 + k * 8, true), view.getUint16(at + 68 + k * 8, true)]);
    }
    at += 54 + view.getUint16(at + 20, true);
  }
  return null;
}

/** What the app measures of a scan: metres per unit of x and y and of the heights, null where it withholds them. */
function measured(cloud: PointCloud): { readonly lengths: number | null; readonly heights: number | null } {
  const ctx = spatialContextFrom(cloud.metadata?.crs);
  return {
    lengths: ctx.metricClaimsPermitted ? ctx.linearUnitToMetres : null,
    heights: ctx.verticalMetricRefused ? null : verticalMetresPerUnit(ctx, 'horizontal-when-known') ?? null,
  };
}

const HAS_PDAL = spawnSync('sh', ['-c', 'command -v pdal']).status === 0;
let dir = '';
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'olv-las12-record-')); });
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

interface PdalCrs { readonly type: string; readonly id?: { readonly code: number }; readonly components?: readonly PdalCrs[]; readonly coordinate_system?: { readonly axis: readonly { readonly unit: string | { readonly name: string } }[] } }

/** The names of the units PDAL reads for x and y and for the heights, and the EPSG code of the heights; null for one it does not know. */
function pdalReads(bytes: Uint8Array): { readonly horizontal: string | null; readonly heights: string | null; readonly verticalEpsg: number | null } {
  const file = join(dir, 'copy.las');
  writeFileSync(file, bytes);
  const crs = (JSON.parse(execFileSync('pdal', ['info', '--metadata', file], { encoding: 'utf8' })) as { metadata: { srs: { json: PdalCrs } } }).metadata.srs.json;
  const unitOf = (part: PdalCrs | undefined): string | null => {
    const unit = part?.coordinate_system!.axis[0]!.unit;
    const named = typeof unit === 'object' ? unit.name : unit;
    return named === undefined || named === 'unknown' ? null : named;
  };
  const parts = crs.components ?? [crs];
  const vertical = parts.find((c) => c.type === 'VerticalCRS');
  return { horizontal: unitOf(parts.find((c) => c.type !== 'VerticalCRS')), heights: unitOf(vertical), verticalEpsg: vertical?.id?.code ?? null };
}
const UNIT_NAMES: Readonly<Record<number, string>> = { 9001: 'metre', 9002: 'foot', 9003: 'US survey foot' };

const NO_SYSTEM = 'The LAS 1.2 output records a coordinate system by its EPSG code only, and the source gives none: the file is written without a coordinate system.';
const NO_UNIT = 'The file does not state the horizontal unit of the source.';

// PDAL 2.10.2 (`pdal info --metadata`) and GDAL 3.13.3 (the same keys in a
// GeoTIFF) read the units of these records as they stand. Beside 1024 = 1 and
// 3072 = 32767 both read x and y in metres, whatever 3076 states, and the
// vertical code. Beside 1024 = 32767 they read 3076 and 4099, and no 4096.
const RECORDS: readonly (readonly [string, Source, Keys])[] = [
  ['a WKT1 grid in metres', { wkt: county(METRES) }, [[1024, 1], [3072, 32767], [3076, 9001]]],
  ['a WKT1 grid in feet', { wkt: county(FEET) }, [[1024, 32767], [3076, 9002]]],
  ['a WKT1 grid in US survey feet', { wkt: county(US_FEET) }, [[1024, 32767], [3076, 9003]]],
  ['a WKT2 grid in US survey feet', { wkt: site2('LENGTHUNIT["US survey foot",0.304800609601219]') }, [[1024, 32767], [3076, 9003]]],
  ['a grid in US survey feet with NAVD88 heights in US survey feet', { wkt: compound(county(US_FEET), heights('NAVD88 height (ftUS)', US_FEET, 'UP', '6360')) }, [[1024, 32767], [3076, 9003], [4096, 6360], [4099, 9003]]],
  ['a grid in metres with NAVD88 heights in metres', { wkt: compound(county(METRES), heights('NAVD88 height', METRES, 'UP', '5703')) }, [[1024, 1], [3072, 32767], [3076, 9001], [4096, 5703], [4099, 9001]]],
  ['a grid in metres with NAVD88 heights in US survey feet', { wkt: compound(county(METRES), heights('NAVD88 height (ftUS)', US_FEET, 'UP', '6360')) }, [[1024, 1], [3072, 32767], [3076, 9001], [4096, 6360], [4099, 9003]]],
  ['a grid in metres with heights in US survey feet and no vertical code', { wkt: compound(county(METRES), heights('Site heights', US_FEET)) }, [[1024, 1], [3072, 32767], [3076, 9001], [4099, 9003]]],
  ['a grid in feet with heights in metres and no vertical code', { wkt: compound(county(FEET), heights('Site heights', METRES)) }, [[1024, 32767], [3076, 9002], [4099, 9001]]],
  ['GeoKeys of a user-defined grid in US survey feet', { keys: [[1024, 1], [3072, 32767], [3073, 'County grid ftUS'], [3076, 9003], [4096, 6360], [4099, 9003]] }, [[1024, 32767], [3076, 9003], [4096, 6360], [4099, 9003]]],
  ['the record this app writes in US survey feet', { keys: [[1024, 32767], [3076, 9003], [4096, 6360], [4099, 9003]] }, [[1024, 32767], [3076, 9003], [4096, 6360], [4099, 9003]]],
  ['the record this app writes in metres', { keys: [[1024, 1], [3072, 32767], [3076, 9001], [4096, 5703], [4099, 9001]] }, [[1024, 1], [3072, 32767], [3076, 9001], [4096, 5703], [4099, 9001]]],
  ['a Mercator grid within 1% of true scale', { wkt: mercator, at: EQUATOR }, [[1024, 1], [3072, 32767], [3076, 9001]]],
  ['GeoKeys with heights only', { keys: [[4096, 5703], [4099, 9001]] }, [[1024, 32767], [4096, 5703], [4099, 9001]]],
  ['GeoKeys with a height unit only', { keys: [[4099, 9003]] }, [[1024, 32767], [4099, 9003]]],
  ['a WKT of a vertical system only', { wkt: heights('NAVD88 height', METRES, 'UP', '5703') }, [[1024, 32767], [4096, 5703], [4099, 9001]]],
  ['a point list with a height unit only', list('# vertical-unit: EPSG:9001 metre\n', UTM_ROWS), [[1024, 32767], [4099, 9001]]],
];

describe('a source without an EPSG code whose lengths and heights the app measures', () => {
  it.each(RECORDS)('%s: the copy reads as the source does', async (_name, source, keys) => {
    const cloud = await openSource(source);
    const { file, said } = keptAsLas12(cloud);
    expect(keysOf(file)).toEqual(keys);
    for (const copy of [await open(file, 'copy.las'), await open(lasToLaz(file), 'copy.laz')]) {
      expect(measured(copy)).toEqual(measured(cloud));
      expect(copy.metadata?.crs?.epsg).toBeUndefined();
    }
    expect(said).not.toContain(NO_SYSTEM);
    expect(said).not.toContain(NO_UNIT);
  });
});

describe('what PDAL reads in a file from a source without an EPSG code', () => {
  /** One source for each different record. */
  const EACH = RECORDS.filter(([, , keys], i) => RECORDS.findIndex(([, , other]) => String(other) === String(keys)) === i);
  it.skipIf(!HAS_PDAL).each(EACH)('%s: the units of the record, and beside metres its vertical CRS', async (_name, source, keys) => {
    const valueOf = (key: number): number | null => (keys.find(([id]) => id === key)?.[1] as number | undefined) ?? null;
    const named = (key: number): string | null => UNIT_NAMES[valueOf(key) ?? 0] ?? null;
    expect(pdalReads(keptAsLas12(await openSource(source)).file)).toEqual({
      horizontal: named(3076), heights: named(4099), verticalEpsg: valueOf(3076) === 9001 ? valueOf(4096) : null,
    });
  });
});

describe('a source without an EPSG code that the app does not measure, or measures otherwise', () => {
  const GEOCENTRIC = `GEOCCS["Site geocentric",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],${METRES},AXIS["X",OTHER],AXIS["Y",EAST],AXIS["Z",NORTH]]`;
  const GEOCENTRIC_2 = 'GEODCRS["Site geocentric",DATUM["WGS 84",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]],CS[Cartesian,3],AXIS["(X)",geocentricX],AXIS["(Y)",geocentricY],AXIS["(Z)",geocentricZ],LENGTHUNIT["metre",1]]';
  const WEB = `PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",${WGS84},PROJECTION["Mercator_Auxiliary_Sphere"],PARAMETER["False_Easting",0],PARAMETER["False_Northing",0],PARAMETER["Central_Meridian",0],PARAMETER["Standard_Parallel_1",0],PARAMETER["Auxiliary_Sphere_Type",0],UNIT["Meter",1]]`;
  /** A system derived from Web Mercator, and one under a keyword of its own: the reader knows neither type, and reads the unit. */
  const DERIVED = 'DERIVEDPROJCRS["Site derived grid",BASEPROJCRS["WGS 84 / Pseudo-Mercator",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]]],CONVERSION["Popular Visualisation Pseudo-Mercator",METHOD["Popular Visualisation Pseudo Mercator",ID["EPSG",1024]],PARAMETER["False easting",0],PARAMETER["False northing",0]]],DERIVINGCONVERSION["Site",METHOD["Affine parametric transformation",ID["EPSG",9624]],PARAMETER["A0",0],PARAMETER["B0",0]],CS[Cartesian,2],AXIS["(E)",east],AXIS["(N)",north],LENGTHUNIT["metre",1]]';
  const OWN_ROOT = `SITE_GRID["Site grid",${US_FEET}]`;
  /** The source, what the app measures of it, and the lines of the log on what the file does not state. */
  const NONE: readonly (readonly [string, Source, { readonly lengths: number | null; readonly heights: number | null }, readonly string[]])[] = [
    ['a geocentric WKT1', { wkt: GEOCENTRIC, at: EARTH_CENTRED }, { lengths: null, heights: null }, [NO_UNIT]],
    ['a geocentric WKT2', { wkt: GEOCENTRIC_2, at: EARTH_CENTRED }, { lengths: null, heights: null }, [NO_UNIT]],
    ['geocentric GeoKeys', { keys: [[1024, 3], [2048, 32767], [2049, 'Site geocentric'], [2052, 9001]], at: EARTH_CENTRED }, { lengths: null, heights: null }, [NO_UNIT]],
    ['Web Mercator by its Esri WKT', { wkt: WEB, at: OSLO }, { lengths: null, heights: 1 }, [NO_UNIT]],
    ['Web Mercator with heights in US survey feet', { wkt: compound(WEB, heights('Site heights', US_FEET)), at: OSLO }, { lengths: null, heights: US_FOOT }, [NO_UNIT, 'The source gives its heights in US survey feet, which the file does not state.', 'The source gives the vertical datum name "Site heights", which the file does not state.']],
    ['a Mercator grid with parameters of its own', { wkt: mercator, at: OSLO }, { lengths: null, heights: 1 }, [NO_UNIT]],
    ['Mercator GeoKeys', { keys: [[1024, 1], [2048, 32767], [3072, 32767], [3074, 32767], [3075, 7], [3076, 9001]], at: OSLO }, { lengths: null, heights: 1 }, [NO_UNIT]],
    ['a depth axis in the WKT', { wkt: compound(county(METRES), heights('Chart datum', METRES, 'DOWN')) }, { lengths: 1, heights: null }, [NO_UNIT, 'The source gives its heights in metres, which the file does not state.', 'The source gives the vertical datum name "Chart datum" and the depth axis, which the file does not state.']],
    ['a depth axis over a height code', { wkt: compound(county(METRES), heights('NAVD88 height', METRES, 'DOWN', '5703')) }, { lengths: 1, heights: null }, [NO_UNIT, 'The source gives its heights in metres, which the file does not state.', 'The source gives the vertical CRS EPSG:5703 and the depth axis, which the file does not state.']],
    ['a depth code', { wkt: compound(county(METRES), heights('NAVD88 depth', METRES, 'DOWN', '6357')) }, { lengths: 1, heights: null }, [NO_UNIT, 'The source gives its heights in metres, which the file does not state.', 'The source gives the vertical CRS EPSG:6357, which the file does not state.']],
    ['a depth named in the GeoKeys', { keys: [[1024, 1], [3072, 32767], [3076, 9003], [4097, 'Chart datum depth'], [4099, 9003]] }, { lengths: US_FOOT, heights: null }, [NO_UNIT, 'The source gives its heights in US survey feet, which the file does not state.', 'The source gives the vertical datum name "Chart datum depth" and the depth axis, which the file does not state.']],
    ['a depth named in GeoKeys that hold heights only', { keys: [[4097, 'Chart datum depth'], [4099, 9001]] }, { lengths: null, heights: null }, ['The source gives its heights in metres, which the file does not state.', 'The source gives the vertical datum name "Chart datum depth" and the depth axis, which the file does not state.']],
    ['a system derived from Web Mercator', { wkt: DERIVED, at: OSLO }, { lengths: null, heights: 1 }, [NO_UNIT]],
    ['a system derived from Web Mercator, with NAVD88 heights', { wkt: compound(DERIVED, heights('NAVD88 height', METRES, 'UP', '5703')), at: OSLO }, { lengths: null, heights: 1 }, [NO_UNIT, 'The source gives its heights in metres, which the file does not state.', 'The source gives the vertical CRS EPSG:5703, which the file does not state.']],
    ['a WKT of a type of its own', { wkt: OWN_ROOT }, { lengths: null, heights: US_FOOT }, [NO_UNIT]],
    ['a point list with a horizontal unit only, which is a local frame', list('# horizontal-unit: EPSG:9003 US survey foot\n', UTM_ROWS), { lengths: US_FOOT, heights: US_FOOT }, [NO_UNIT]],
    ['longitude and latitude columns with a height unit', list('# columns: lon lat z\n# vertical-unit: EPSG:9001 metre\n', DEGREE_ROWS), { lengths: null, heights: 1 }, ['The source gives its heights in metres, which the file does not state.']],
  ];

  it.each(NONE)('%s: the copy has no record and is not measured', async (_name, source, reading, notStated) => {
    const cloud = await openSource(source);
    expect(measured(cloud)).toEqual(reading);
    const { file, said, report } = keptAsLas12(cloud);
    for (const copy of [await open(file, 'copy.las'), await open(lasToLaz(file), 'copy.laz')]) {
      expect(measured(copy)).toEqual({ lengths: null, heights: null });
      expect(copy.metadata?.crs).toBeUndefined();
    }
    expect(keysOf(file)).toBeNull();
    // The messages of a file without a record, and no other line on what it states.
    expect(said.filter((m) => m.startsWith('The LAS 1.2 output records') || m.endsWith('does not state.') || m === NO_UNIT)).toEqual([NO_SYSTEM, ...notStated]);
    const codes = report.losses!.map((l) => l.fieldCode);
    expect(codes).toContain('crs.record.omitted');
    expect(codes.includes('crs.unit.omitted')).toBe(notStated.includes(NO_UNIT));
  });
});
