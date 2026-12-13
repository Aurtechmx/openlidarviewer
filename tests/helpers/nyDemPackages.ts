/**
 * DEM packages built from the New York ground windows in
 * tests/fixtures/dem-ny-windows (credits in its README), plus four controls
 * on window NVA22001:
 *
 *   control-repeat  the same export again
 *   control-origin  the world Z origin raised 1 m
 *   control-datum   vertical CRS EPSG:5714 instead of 5703, no source WKT
 *   control-values  the grid values raised 1 m, origin unchanged
 *
 * control-origin and control-values deliver the same DTM GeoTIFF bytes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { rasterizeDtm } from '../../src/terrain/ground/rasterizeDtm';
import { assembleDemPackage } from '../../src/terrain/export/demPackage';
import type { AnalyseContoursResult } from '../../src/terrain/contour/analyseContours';
import { demResultFor } from './demPackageFixture';

export interface NyWindow {
  readonly id: string;
  readonly e: number;
  readonly n: number;
  readonly ground: ReadonlyArray<readonly [number, number, number]>;
}

export interface NyPackage {
  readonly name: string;
  readonly window: NyWindow;
  /** Placed lower-left corner. */
  readonly x: number;
  readonly y: number;
  readonly verticalEpsg: number;
  /** Package entries by file name. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  /** Point mean per cell, north-first, or null for a cell with no points. */
  readonly pointMeans: ReadonlyArray<number | null>;
}

export const NY_WINDOWS: readonly NyWindow[] = JSON.parse(
  readFileSync(resolve(__dirname, '../fixtures/dem-ny-windows/windows.json'), 'utf8'),
);

/** The source compound WKT: NAD83(2011) / UTM 18N + NAVD88 height. */
const WKT = 'COMPD_CS["NAD83(2011) / UTM zone 18N + NAVD88 height",PROJCS["NAD83(2011) / UTM zone 18N",'
  + 'GEOGCS["NAD83(2011)",DATUM["NAD83_National_Spatial_Reference_System_2011",SPHEROID["GRS 1980",6378137,298.257222101]],'
  + 'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],'
  + 'PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-75],PARAMETER["scale_factor",0.9996],'
  + 'PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","6347"]],'
  + 'VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["metre",1],AUTHORITY["EPSG","5703"]]]';

const Z_ORIGIN = 100;

function pointMeans(w: NyWindow, x: number, y: number): Array<number | null> {
  const cells: number[][] = [[], [], [], []];
  for (const [e, n, z] of w.ground) {
    const col = Math.floor(e - x);
    const row = 1 - Math.floor(n - y); // north-first
    if (col >= 0 && col < 2 && row >= 0 && row < 2) cells[row * 2 + col].push(z);
  }
  return cells.map((c) => (c.length ? c.reduce((a, b) => a + b, 0) / c.length : null));
}

function files(result: AnalyseContoursResult, options: Parameters<typeof assembleDemPackage>[1]): Map<string, Uint8Array> {
  return new Map(assembleDemPackage(result, options).entries.map((e) => [e.name, e.bytes]));
}

export function buildNyPackages(): NyPackage[] {
  const out: NyPackage[] = [];
  for (const w of NY_WINDOWS) {
    const x = 2 * Math.floor(w.e / 2);
    const y = 2 * Math.floor(w.n / 2);
    const points = w.ground.map(([e, n, h]) => ({ x: e - x, y: n - y, z: h - Z_ORIGIN }));
    const grid = { originH1: 0, originH2: 0, cols: 2, rows: 2, cellSizeM: 1 };
    const dtm = rasterizeDtm(points, new Uint8Array(points.length).fill(1), { grid, aggregation: 'mean' });
    const result = demResultFor({ ...grid, ...dtm });
    Object.assign(result.dtm, { crs: 'EPSG:6347', horizontalEpsg: 6347, verticalEpsg: 5703, verticalDatum: 'NAVD88' });
    const opts = {
      basename: 'terrain', worldOrigin: { x, y, z: Z_ORIGIN }, wkt: WKT, linearUnit: 'metre' as const,
      verticalUnitToMetres: 1, generationDateIso: '2026-12-11T00:00:00.000Z',
    };
    const means = pointMeans(w, x, y);
    const add = (name: string, r: AnalyseContoursResult, o: typeof opts | Record<string, unknown>, verticalEpsg: number, shift = 0) =>
      out.push({ name, window: w, x, y, verticalEpsg, files: files(r, o as typeof opts),
        pointMeans: means.map((m) => (m == null ? null : m + shift)) });
    add(w.id, result, opts, 5703);
    if (w.id === 'NVA22001') {
      add('control-repeat', result, opts, 5703);
      add('control-origin', result, { ...opts, worldOrigin: { x, y, z: Z_ORIGIN + 1 } }, 5703, 1);
      add('control-datum', { ...result, dtm: { ...result.dtm, verticalEpsg: 5714, verticalDatum: 'MSL height' } },
        { ...opts, wkt: undefined }, 5714);
      add('control-values', { ...result, dtm: { ...result.dtm, z: result.dtm.z.map((v) => v + 1) } }, opts, 5703, 1);
    }
  }
  return out;
}

export function readmeSurfaceDigest(pkg: NyPackage): string {
  const text = new TextDecoder().decode(pkg.files.get('terrain-README.txt'));
  const m = /Surface digest olv-dem-surface\/2 ([0-9a-f]{64})/.exec(text);
  if (!m) throw new Error(`${pkg.name}: README has no surface digest`);
  return m[1];
}
