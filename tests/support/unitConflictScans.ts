/**
 * unitConflictScans.ts: scans whose EPSG code and unit agree or disagree, read
 * from LAS bytes and resolved by the CRS service, and the Analyse panel with
 * terrain and a map context as main.ts gives it for the active scan.
 */
import { deriveCoreParams } from '../../src/app/terrainAnalysisRunner';
import { CrsService } from '../../src/geo/CrsService';
import { loadLas } from '../../src/io/loadLas';
import { lonLatMapContext } from '../../src/export/lonLatMapper';
import { analyseContours } from '../../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../../src/terrain/TerrainContracts';
import { geoKeyPayload, memoryPort } from '../helpers/crsTestKit';
import { buildLas, type RawRecord } from '../helpers/rawLas';

export type XY = readonly [number, number];
/** The CRS record of a LAS file: GeoKeys in LAS 1.2, `doubles` for the keys whose value is a double, or a WKT in LAS 1.4. */
export interface CrsRecord { readonly keys?: readonly (readonly [number, number])[]; readonly doubles?: readonly (readonly [number, number])[]; readonly wkt?: string }

export const US_FOOT = 'UNIT["US survey foot",0.304800609601219,AUTHORITY["EPSG","9003"]]';
export const METRE = 'UNIT["metre",1,AUTHORITY["EPSG","9001"]]';
export const utm10 = (unit: string): string =>
  `PROJCS["NAD83 / UTM zone 10N",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-123],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],${unit},AUTHORITY["EPSG","26910"]]`;

/** 122.4 W 37.77 N in EPSG:26910, in metres, in US survey feet and in yards. */
export const SF_M: XY = [552_842.74, 4_180_466.01];
export const SF_FT: XY = [1_813_784.89, 13_715_412.24];
export const SF_YARD: XY = [604_596.17, 4_571_813.22];
/** The same place in EPSG:2227, in its US survey feet. */
export const SF_2227: XY = [6_012_526.73, 2_108_410.95];

/** The records of the VLR block that hold the CRS. */
export function crsVlrs({ keys, doubles, wkt }: CrsRecord): RawRecord[] {
  const record = (recordId: number, data: Uint8Array): RawRecord => ({ userId: 'LASF_Projection', recordId, data });
  if (wkt) return [record(2112, new TextEncoder().encode(`${wkt}\0`))];
  if (!doubles) return [record(34735, geoKeyPayload(keys!))];
  // A key of the double parameters holds their tag, a count of 1 and its place among them.
  const entries = [...keys!.map(([key, value]) => [key, 0, 1, value]), ...doubles.map(([key], place) => [key, 34736, 1, place])].sort((a, b) => a[0]! - b[0]!);
  return [
    record(34735, new Uint8Array(Uint16Array.from([1, 1, 0, entries.length, ...entries.flat()]).buffer)),
    record(34736, new Uint8Array(Float64Array.from(doubles, ([, value]) => value).buffer)),
  ];
}

/** The bytes of a LAS file with the record, whose first point is 10, 20 and 3 units from `at`. */
export function lasOf(crs: CrsRecord, at: XY): Uint8Array {
  const v14 = crs.wkt !== undefined;
  return buildLas({
    version: v14 ? '1.4' : '1.2', pdrf: v14 ? 6 : 3, globalEncoding: v14 ? 16 : 0,
    points: [{ cls: 2 }, { cls: 2 }, { cls: 2 }],
    vlrs: crsVlrs(crs),
    offset: [at[0], at[1], 200],
  });
}

/** A scan as the app opens it: its cloud and the CRS service that resolved it. */
export async function opened(record: CrsRecord, at: XY) {
  const bytes = lasOf(record, at);
  const cloud = await loadLas(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'las', 'site.las');
  const detected = cloud.metadata?.crs ?? undefined;
  const service = new CrsService(memoryPort());
  service.resolveForScan({ name: 'site.las', detected, source: 'las-vlr' });
  return { cloud, detected, service, at };
}
export type Scan = Awaited<ReturnType<typeof opened>>;

function hill(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x++) for (let y = 0; y <= 30; y++) pts.push({ x, y, z: 6 * Math.exp(-((x - 15) ** 2 + (y - 15) ** 2) / 200) });
  return pts;
}

/** A hill on the scan, analysed under the name and code the terrain run gives it, and the map context of main.ts. */
export function terrainOf({ cloud, service }: Scan) {
  const crs = service.current()!;
  const run = deriveCoreParams(cloud.positions, undefined, service, undefined, false, () => cloud.origin[1]);
  const result = analyseContours(hill(), { cellSizeM: 2, crs: run.crs ?? undefined, horizontalEpsg: run.horizontalEpsg ?? undefined });
  const [x, y, z] = cloud.origin;
  const context = () => ({
    worldOrigin: { x, y, z }, linearUnit: crs.linearUnit, sceneUpAxis: 'z' as const, isGeographic: false, crs, wkt: crs.wkt ?? null,
    ...lonLatMapContext(crs, cloud.origin),
  });
  return { result, context };
}

/** The Analyse panel with that terrain on the active scan. */
export async function panelOf(scan: Scan) {
  const { result, context } = terrainOf(scan);
  const { AnalysePanel } = await import('../../src/ui/AnalysePanel');
  const panel = new AnalysePanel({ getActiveScanId: () => 'a', getExportBasename: () => 'site', getMapContext: context as never });
  panel.update(result);
  return panel;
}
