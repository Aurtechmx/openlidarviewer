/**
 * The New York DEM packages (tests/fixtures/dem-ny-windows) read back with
 * three tools that share no code with the writer:
 *
 *   - gdalinfo: placement, NoData, horizontal and vertical EPSG, band unit;
 *   - Python osgeo.gdal + NumPy (scripts/dem-band-compare.py, run with -I):
 *     every cell of every DTM and DSM raster, GeoTIFF and ASCII grid, against
 *     the mean of the ground points in that cell;
 *   - PROJ projinfo: the unit of each vertical EPSG written agrees with the
 *     raster's VerticalUnitsGeoKey.
 *
 * GDAL is required. A missing tool fails this file (tests/helpers/requireGdal.ts).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildZip } from '../src/convert/zipStore';
import { assembleDemPackage } from '../src/terrain/export/demPackage';
import { noiseScene, LONE_NOISE, LOW_NOISE, OPEN_NOISE, ROOF_NOISE } from './helpers/noiseSurfaceScene';
import { GDAL_PYTHON, requireGdalTools } from './helpers/requireGdal';
import { GEOKEY, readGeoTiff } from './helpers/geoTiffReader';
import { buildNyPackages, readmeSurfaceDigest } from './helpers/nyDemPackages';

const HAVE = requireGdalTools(['gdalinfo', 'gdallocationinfo', 'projinfo', 'python3 osgeo.gdal + numpy']);
const PACKAGES = buildNyPackages();
const dir = mkdtempSync(join(tmpdir(), 'olv-dem-gdal-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const zipPath = new Map<string, string>();
for (const pkg of PACKAGES) {
  const file = join(dir, `${pkg.name}.zip`);
  writeFileSync(file, buildZip([...pkg.files].map(([name, bytes]) => ({ name, bytes }))));
  zipPath.set(pkg.name, file);
}
const raster = (name: string, file: string): string => `/vsizip/${zipPath.get(name)}/${file}`;

interface GdalInfo {
  size: [number, number];
  geoTransform: number[];
  coordinateSystem?: { wkt: string };
  bands: Array<{ noDataValue?: number; unit?: string }>;
}
const gdalinfo = (path: string): GdalInfo => JSON.parse(execFileSync('gdalinfo', ['-json', path], { encoding: 'utf8' }));

/** The EPSG code of the last ID[...] inside a WKT2 node, e.g. VERTCRS. */
function wktEpsg(wkt: string, node: 'PROJCRS' | 'VERTCRS'): number | null {
  const at = wkt.indexOf(`${node}[`);
  if (at < 0) return null;
  let depth = 0; let end = at;
  for (let i = wkt.indexOf('[', at); i < wkt.length; i++) {
    if (wkt[i] === '[') depth++;
    else if (wkt[i] === ']' && --depth === 0) { end = i; break; }
  }
  const ids = [...wkt.slice(at, end).matchAll(/ID\["EPSG",(\d+)\]/g)];
  return ids.length ? Number(ids[ids.length - 1][1]) : null;
}

describe.skipIf(!HAVE)('gdalinfo reads what the package states', () => {
  for (const pkg of PACKAGES) {
    for (const product of ['dtm', 'dsm', 'chm'] as const) {
      it(`${pkg.name} ${product}.tif`, () => {
        const info = gdalinfo(raster(pkg.name, `terrain-${product}.tif`));
        expect(info.size).toEqual([2, 2]);
        expect(info.geoTransform).toEqual([pkg.x, 1, 0, pkg.y + 2, 0, -1]);
        expect(info.bands[0].noDataValue).toBe(-9999);
        expect(info.bands[0].unit).toBe('metre');
        const wkt = info.coordinateSystem!.wkt;
        expect(wktEpsg(wkt, 'PROJCRS')).toBe(6347);
        expect(wktEpsg(wkt, 'VERTCRS')).toBe(product === 'chm' ? null : pkg.verticalEpsg);
      });
    }
  }
});

describe.skipIf(!HAVE)('osgeo.gdal and NumPy compare every cell', () => {
  it('every DTM and DSM raster, GeoTIFF and ASCII grid, matches the point means', () => {
    const cases = PACKAGES.flatMap((pkg) => (['dtm', 'dsm'] as const).flatMap((product) => {
      // The fixture has no surface tops, so its DSM is NoData everywhere.
      const expected = product === 'dtm' ? pkg.pointMeans : pkg.pointMeans.map(() => null);
      const rows = [expected.slice(0, 2), expected.slice(2, 4)];
      return (['tif', 'asc'] as const).map((ext) => ({
        path: raster(pkg.name, `terrain-${product}.${ext}`),
        expected: rows,
        tolerance: ext === 'tif' ? 1e-4 : 5.5e-4,
        geotransform: [pkg.x, 1, 0, pkg.y + 2, 0, -1],
        nodata: -9999,
      }));
    }));
    const file = join(dir, 'cases.json');
    writeFileSync(file, JSON.stringify(cases));
    const run = spawnSync(GDAL_PYTHON, ['-I', resolve(__dirname, '../scripts/dem-band-compare.py'), file], { encoding: 'utf8' });
    const report = JSON.parse(run.stdout || '{}');
    expect(report.problems ?? [run.stderr], run.stderr).toEqual([]);
    expect(report.cells).toBe(cases.length * 4);
    expect(run.status).toBe(0);
  });
});

describe.skipIf(!HAVE)('PROJ agrees with the vertical unit key', () => {
  const UNIT_NAME: Record<number, string> = { 9001: 'metre', 9002: 'foot', 9003: 'US survey foot' };
  const written = new Map<number, number>();
  for (const pkg of PACKAGES) {
    for (const product of ['dtm', 'dsm']) {
      const tif = readGeoTiff(pkg.files.get(`terrain-${product}.tif`)!);
      const code = tif.geoKeys.get(GEOKEY.VerticalCSType);
      if (typeof code === 'number') written.set(code, tif.geoKeys.get(GEOKEY.VerticalUnits) as number);
    }
  }
  it('the fixture writes both vertical CRSs', () => {
    expect([...written.keys()].sort()).toEqual([5703, 5714]);
  });
  for (const [epsg, unitCode] of written) {
    it(`EPSG:${epsg} is a height in ${UNIT_NAME[unitCode]}`, () => {
      const json = JSON.parse(execFileSync('projinfo', ['-q', '-o', 'PROJJSON', `EPSG:${epsg}`], { encoding: 'utf8' }));
      expect(json.type).toBe('VerticalCRS');
      const axis = json.coordinate_system.axis[0];
      expect(axis.direction).toBe('up');
      const unit = typeof axis.unit === 'string' ? axis.unit : axis.unit.name;
      expect(unit).toBe(UNIT_NAME[unitCode]);
    });
  }
});

describe.skipIf(!HAVE)('the review controls, read with GDAL', () => {
  const cells = (name: string): number[] => {
    const py = 'import sys,json;from osgeo import gdal;gdal.UseExceptions();'
      + 'print(json.dumps(gdal.Open(sys.argv[1]).ReadAsArray().flatten().tolist()))';
    return JSON.parse(execFileSync(GDAL_PYTHON, ['-I', '-c', py, raster(name, 'terrain-dtm.tif')], { encoding: 'utf8' }));
  };
  const digest = (name: string): string => readmeSurfaceDigest(PACKAGES.find((p) => p.name === name)!);
  it('origin +1 m raises every cell 1 m and moves the digest', () => {
    const base = cells('NVA22001');
    cells('control-origin').forEach((v, i) => expect(v - base[i]).toBeCloseTo(1, 4));
    expect(digest('control-origin')).not.toBe(digest('NVA22001'));
  });
  it('values +1 m reads the same as origin +1 m and shares its digest', () => {
    expect(cells('control-values')).toEqual(cells('control-origin'));
    expect(digest('control-values')).toBe(digest('control-origin'));
  });
  it('datum 5714 keeps the cells and moves the digest', () => {
    expect(cells('control-datum')).toEqual(cells('NVA22001'));
    expect(digest('control-datum')).not.toBe(digest('NVA22001'));
  });
  it('repeat keeps cells and digest', () => {
    expect(cells('control-repeat')).toEqual(cells('NVA22001'));
    expect(digest('control-repeat')).toBe(digest('NVA22001'));
  });
});

describe.skipIf(!HAVE)('GDAL reads the surfaces written without noise', () => {
  it('gives the roof height, the open ground and NoData in both formats, and every return by default', () => {
    const r = noiseScene([ROOF_NOISE, OPEN_NOISE, LONE_NOISE, LOW_NOISE]);
    const read = (surfacePolicy: 'all-returns' | 'exclude-noise-7-18') => {
      const { entries } = assembleDemPackage(r, {
        basename: 'p', worldOrigin: { x: 500000, y: 4000000, z: 7 }, verticalUnitToMetres: 1, linearUnit: 'metre', surfacePolicy,
      });
      const file = join(dir, `noise-${surfacePolicy}.zip`);
      writeFileSync(file, buildZip(entries));
      return Object.fromEntries(['dsm.tif', 'dsm.asc', 'chm.tif', 'chm.asc'].map((n) => [n, [[10.75, 10.75], [2.75, 2.75], [15.75, 15.75]].map(([x, y]) => {
        const out = execFileSync('gdallocationinfo', ['-geoloc', '-valonly', `/vsizip/${file}/p-${n}`, String(500000 + x!), String(4000000 + y!)], { encoding: 'utf8' });
        return Number(out.trim());
      })]));
    };
    const free = [[110, 107, -9999], [3, 0, -9999]];
    const all = [[147, 137, 127], [40, 30]];
    const kept = read('all-returns');
    const left = read('exclude-noise-7-18');
    for (const ext of ['tif', 'asc']) {
      expect(left[`dsm.${ext}`]).toEqual(free[0]);
      expect(left[`chm.${ext}`]).toEqual(free[1]);
      expect(kept[`dsm.${ext}`]).toEqual(all[0]);
      expect(kept[`chm.${ext}`]!.slice(0, 2)).toEqual(all[1]);
    }
  });
});
