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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildZip } from '../src/convert/zipStore';
import { assembleDemPackage } from '../src/terrain/export/demPackage';
import { noiseScene, LONE_NOISE, LOW_NOISE, OPEN_NOISE, ROOF_NOISE } from './helpers/noiseSurfaceScene';
import { GDAL_PYTHON, gdalPythonEnv, requireGdalTools } from './helpers/requireGdal';
import { GEOKEY, readGeoTiff } from './helpers/geoTiffReader';
import { buildNyPackages, readmeSurfaceDigest } from './helpers/nyDemPackages';
import { fileOf } from './helpers/elevationTiff';
import { geoidPackage } from './helpers/geoidPackage';
import { readBack, roundTripPackages } from './helpers/referenceRoundTrip';
import { importReferenceGrid, probeReferenceGrid, type ReferenceGrid, type ReferenceImportOptions } from '../src/io/referenceGrid';
import { compareProjectedDefinitions } from '../src/io/esriPrj';
import { projectedWktCodes, wktForEpsg } from '../src/io/epsgWkt';
import { comparisonIssues, compareWithReference, type CurrentGrid } from '../src/terrain/change/referenceComparison';
import { readAsciiGrid } from '../src/io/asciiGridRead';

const HAVE = requireGdalTools(['gdalinfo', 'gdalsrsinfo', 'projinfo', 'python3 osgeo.gdal + numpy']);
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

describe.skipIf(!HAVE)('a geoid model in the vertical name', () => {
  const feet = 1200 / 3937;
  for (const [epsg, unit, unitName, label] of [[5703, 1, 'metre', 'NAVD88 height'], [6360, feet, 'US survey foot', 'NAVD88 height (ftUS)']] as const) {
    it(`EPSG:${epsg}: GDAL reads the codes and unit of the export without it, from the .tif and the .prj`, () => {
      const read = (folder: string, verticalDatum: string): string[] => {
        const files = geoidPackage({ verticalEpsg: epsg, verticalDatum }, unit);
        return ['terrain-dtm.tif', 'terrain-dtm.asc'].map((name) => {
          for (const n of [name, 'terrain-dtm.prj']) writeFileSync(join(dir, `${folder}-${n}`), files.get(n)!);
          const info = gdalinfo(join(dir, `${folder}-${name}`));
          if (name.endsWith('.tif')) expect(info.bands[0].unit).toBe(unitName);
          const { wkt } = info.coordinateSystem!;
          const unitOf = /LENGTHUNIT\["([^"]+)"/.exec(wkt.slice(wkt.indexOf('VERTCRS[')))![1];
          expect([wktEpsg(wkt, 'PROJCRS'), wktEpsg(wkt, 'VERTCRS'), unitOf], name).toEqual([32610, epsg, unitName]);
          return execFileSync('gdalsrsinfo', ['-o', 'wkt2', join(dir, `${folder}-terrain-dtm.prj`)], { encoding: 'utf8' });
        });
      };
      expect(read(`plain${epsg}`, label).join()).not.toMatch(/geoid ?12b/i);
      for (const wkt of read(`geoid${epsg}`, `${label} - Geoid12B`)) {
        expect(wkt).toMatch(/geoid ?12b/i);
        expect([wktEpsg(wkt, 'PROJCRS'), wktEpsg(wkt, 'VERTCRS')]).toEqual([32610, epsg]);
      }
    });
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
      // Read each cell's raw value with its mask, so a masked cell and a
      // measured zero stay apart whatever a command-line tool prints for them.
      const raw = execFileSync(GDAL_PYTHON, ['-I', '-c', `
from osgeo import gdal
from math import floor
import json, sys
gdal.UseExceptions()
result = {}
for name in ('dsm.tif', 'dsm.asc', 'chm.tif', 'chm.asc'):
    d = gdal.Open('/vsizip/' + sys.argv[1] + '/p-' + name)
    b = d.GetRasterBand(1)
    inv = gdal.InvGeoTransform(d.GetGeoTransform())
    cells = []
    for delta in (10.75, 2.75, 15.75):
        i, j = map(floor, gdal.ApplyGeoTransform(inv, 500000 + delta, 4000000 + delta))
        if not (0 <= i < d.RasterXSize and 0 <= j < d.RasterYSize):
            raise ValueError('Sample outside raster')
        value = float(b.ReadAsArray(i, j, 1, 1)[0, 0])
        mask = int(b.GetMaskBand().ReadAsArray(i, j, 1, 1)[0, 0])
        cells.append([value, b.GetNoDataValue(), mask])
    result[name] = cells
print(json.dumps(result, allow_nan=False))
`, file], { encoding: 'utf8', env: gdalPythonEnv() });
      const samples = JSON.parse(raw) as Record<string, [number, number | null, number][]>;
      return Object.fromEntries(Object.entries(samples).map(([name, cells]) => [name, cells.map(([value, noData, mask]) => {
        expect(noData).toBe(-9999);
        expect(mask === 0).toBe(value === noData);
        return value;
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

/** What GDAL reads of band 1: heights after scale and offset, south row first, null where its mask hides the cell. */
interface GdalGrid { readonly cells: ReadonlyArray<number | null>; readonly transform: readonly number[]; readonly epoch: number }
const GDAL_READ = `
import sys, json
from osgeo import gdal
gdal.UseExceptions()
out = []
for path in sys.argv[1:]:
    ds = gdal.Open(path)
    b = ds.GetRasterBand(1)
    a = b.ReadAsArray().astype('float64') * (b.GetScale() or 1) + (b.GetOffset() or 0)
    m = b.GetMaskBand().ReadAsArray()
    srs = ds.GetSpatialRef()
    cells = [None if not m[r][c] else float(a[r][c]) for r in range(ds.RasterYSize - 1, -1, -1) for c in range(ds.RasterXSize)]
    out.append({'cells': cells, 'transform': list(ds.GetGeoTransform()), 'epoch': srs.GetCoordinateEpoch() if srs else 0})
print(json.dumps(out))
`;
const python = (script: string, args: readonly string[]): string => execFileSync(GDAL_PYTHON, ['-I', '-c', script, ...args], { encoding: 'utf8', env: gdalPythonEnv() });
const gdalGrids = (paths: readonly string[]): GdalGrid[] => JSON.parse(python(GDAL_READ, paths)) as GdalGrid[];

function expectSameGrid(ours: ReferenceGrid, gdal: GdalGrid, what: string): void {
  const [x, dx, , yTop, , dy] = gdal.transform as [number, number, number, number, number, number];
  expect([ours.originX, ours.cellSize, ours.originY], what).toEqual([x, dx, yTop + ours.rows * dy]);
  expect([...ours.valid].map((v, i) => (v ? ours.heights[i] : null)), what).toEqual(gdal.cells);
}

describe.skipIf(!HAVE)('the reference terrain reader and GDAL read the same grid', () => {
  it('from every DTM a package holds, GeoTIFF and ASCII grid', async () => {
    const list = roundTripPackages();
    const cases = list.flatMap((p) => (['tif', 'asc'] as const).map((ext) => ({ p, ext, file: join(dir, `reference-${list.indexOf(p)}.${ext}`) })));
    for (const { p, ext, file } of cases) writeFileSync(file, p.files.get(`terrain-dtm.${ext}`)!);
    // GDAL's ASCII grid driver reads Float32 unless it is told otherwise.
    const read = JSON.parse(python(`import json, sys\nfrom osgeo import gdal\ngdal.SetConfigOption('AAIGRID_DATATYPE', 'Float64')\n${GDAL_READ}`, cases.map((c) => c.file))) as GdalGrid[];
    for (const [i, { p, ext }] of cases.entries()) expectSameGrid((await readBack(p, ext)).grid, read[i]!, `${p.name} ${ext}`);
    expect(cases.length).toBeGreaterThanOrEqual(8);
  });

  it('from files GDAL writes: scaled integers in tiles, an internal mask, a missing strip, an ASCII grid and an epoch', async () => {
    const names = ['scaled.tif', 'masked.tif', 'sparse.tif', 'epoch.tif', 'copy.asc'];
    const paths = names.map((n) => join(dir, n));
    python(`
import sys, numpy as np
from osgeo import gdal, osr
gdal.UseExceptions()
scaled, masked, sparse, epoch, copy = sys.argv[1:]
rows, cols = 37, 41
def create(path, kind, options, code=(32610, 5703), at=None):
    ds = gdal.GetDriverByName('GTiff').Create(path, cols, rows, 1, kind, options)
    ds.SetGeoTransform([600000.5, 0.5, 0, 4000100, 0, -0.5])
    srs = osr.SpatialReference()
    if len(code) == 2:
        v = osr.SpatialReference(); v.ImportFromEPSG(code[1])
        h = osr.SpatialReference(); h.ImportFromEPSG(code[0])
        srs.SetCompoundCS('both', h, v)
    else:
        srs.ImportFromEPSG(code[0])
    if at: srs.SetCoordinateEpoch(at)
    ds.SetProjection(srs.ExportToWkt()) if not at else ds.SetSpatialRef(srs)
    return ds
z = np.arange(rows * cols).reshape(rows, cols)
ds = create(scaled, gdal.GDT_Int16, ['TILED=YES', 'BLOCKXSIZE=16', 'BLOCKYSIZE=16', 'COMPRESS=DEFLATE', 'PREDICTOR=2'])
b = ds.GetRasterBand(1); b.SetNoDataValue(7); b.SetScale(0.25); b.SetOffset(-100); b.WriteArray((z - 500).astype('int16')); ds = None
gdal.SetConfigOption('GDAL_TIFF_INTERNAL_MASK', 'YES')
ds = create(masked, gdal.GDT_UInt16, ['COMPRESS=LZW', 'BLOCKYSIZE=5'])
ds.GetRasterBand(1).WriteArray(z.astype('uint16')); ds.CreateMaskBand(gdal.GMF_PER_DATASET)
ds.GetRasterBand(1).GetMaskBand().WriteArray(np.where(z % 3 == 0, 0, 255).astype('uint8')); ds = None
ds = create(sparse, gdal.GDT_Float32, ['SPARSE_OK=TRUE', 'BLOCKYSIZE=10'])
ds.GetRasterBand(1).WriteArray((z[:10] / 3 + 1).astype('float32'), 0, 0); ds = None
ds = create(epoch, gdal.GDT_Float32, [], (32610,), 2020.5)
ds.GetRasterBand(1).WriteArray(z.astype('float32')); ds = None
gdal.Translate(copy, gdal.Open(scaled), format='AAIGrid', unscale=True, outputType=gdal.GDT_Float64, creationOptions=['DECIMAL_PRECISION=3'], noData=-9999).FlushCache()
`, paths);
    const gdal = gdalGrids(paths);
    const ours = await Promise.all(paths.map(async (path) => {
      const files = [path, ...(path.endsWith('.asc') ? [path.replace(/asc$/, 'prj')] : [])];
      return importReferenceGrid(await probeReferenceGrid(files.map((f) => fileOf(f.split('/').at(-1)!, readFileSync(f)))), { readAscii: readAsciiGrid });
    }));
    for (const i of [0, 1, 3]) expectSameGrid(ours[i]!, gdal[i]!, names[i]!);
    // GDAL fills the strips the file leaves out with zero; here they hold no height.
    const strip = 41 * 10;
    expect(ours[2]!.provenance.absentCells).toBe(41 * 37 - strip);
    expect([...ours[2]!.heights].slice(-strip)).toEqual(gdal[2]!.cells.slice(-strip));
    expect(gdal[2]!.cells[0]).toBe(0);
    expect(ours[2]!.valid[0]).toBe(0);
    // The text holds quarters exactly.
    expect([ours[4]!.context.crsName, ours[4]!.context.verticalEpsg, ours[4]!.context.verticalUnitToMetres]).toEqual(['WGS_1984_UTM_Zone_10N', 5703, 1]);
    expect([...ours[4]!.heights]).toHaveLength(41 * 37);
    expect([...ours[4]!.valid].map((v, i) => (v ? ours[4]!.heights[i] : null))).toEqual(gdal[0]!.cells);
    expect([gdal[3]!.epoch, ours[3]!.coordinateEpoch]).toEqual([2020.5, 2020.5]);
    expect([ours[0]!.context.epsg, ours[0]!.context.verticalEpsg, ours[0]!.provenance.sampleType]).toEqual([32610, 5703, 'int16']);
  });
});

/** A terrain with the cells, heights and frame of a grid that was read. */
const terrainOf = (g: ReferenceGrid): CurrentGrid =>
  ({ ...g, z: g.heights, support: g.valid.map((v) => (v ? 2 : 0)), originZ: 0, surface: 'dtm' });
const openFiles = async (names: readonly string[], o: ReferenceImportOptions = {}): Promise<ReferenceGrid> =>
  importReferenceGrid(await probeReferenceGrid(names.map((n) => fileOf(n, readFileSync(join(dir, n))))), { readAscii: readAsciiGrid, surface: 'dtm', ...o });
const WRITE = `
import sys, numpy as np
from osgeo import gdal, osr
gdal.UseExceptions()
folder = sys.argv[1]
def create(name, code, cols, rows, place, options=()):
    ds = gdal.GetDriverByName('GTiff').Create(folder + '/' + name, cols, rows, 1, gdal.GDT_Float32, list(options))
    ds.SetGeoTransform(place)
    srs = osr.SpatialReference(); srs.SetFromUserInput(code); ds.SetSpatialRef(srs)
    return ds
def text(name, **options):
    gdal.Translate(folder + '/' + name + '.asc', folder + '/' + name + '.tif', format='AAIGrid', **options)
`;

describe.skipIf(!HAVE)('ASCII grids GDAL writes, compared with a terrain that states EPSG codes', () => {
  it.each([['metres on WGS 84', 'EPSG:32610+5703'], ['metres on NAD83', 'EPSG:26910+5703'], ['US survey feet', 'EPSG:2227+6360']])('%s: no difference from the GeoTIFF they were made from', async (_what, code) => {
    const name = `codes-${code.replace(/\W/g, '-')}`;
    python(`${WRITE}
ds = create('${name}.tif', '${code}', 3, 2, [600000, 2, 0, 4000004, 0, -2])
b = ds.GetRasterBand(1); b.SetNoDataValue(-3.4028234663852886e+38)
b.WriteArray(np.array([[3, 4, 5.25], [1, -3.4028234663852886e+38, 7]], dtype='float32')); ds = None
text('${name}')
`, [dir]);
    const [tif, asc] = [await openFiles([`${name}.tif`]), await openFiles([`${name}.asc`, `${name}.prj`])];
    // The .prj holds no code, and the vertical system stands after the projected one.
    expect(readFileSync(join(dir, `${name}.prj`), 'utf8')).toMatch(/^PROJCS\[.*\],VERTCS\[(?!.*(AUTHORITY|EPSG))/);
    expect([tif.context.epsg, asc.context.epsg]).toEqual([Number(/:(\d+)/.exec(code)![1]), undefined]);
    expect(comparisonIssues(terrainOf(tif), asc)).toEqual([]);
    expect(await compareWithReference(terrainOf(tif), asc)).toMatchObject({ state: 'ready', value: { cells: 6, compared: 5, missingInBoth: 1, all: { largestAbsolute: 0 } } });
  });

  it('the .prj form of every projected code is matched to its own code or left open, never called another system', () => {
    const codes = projectedWktCodes();
    const file = join(dir, 'codes.txt');
    writeFileSync(file, codes.join('\n'));
    const esri = JSON.parse(execFileSync(GDAL_PYTHON, ['-I', '-c', `
import sys, json
from osgeo import osr
osr.UseExceptions()
out = []
for code in open(sys.argv[1]).read().split():
    s = osr.SpatialReference(); s.ImportFromEPSG(int(code)); out.append(s.ExportToWkt(['FORMAT=WKT1_ESRI']))
print(json.dumps(out))
`, file], { encoding: 'utf8', env: gdalPythonEnv(), maxBuffer: 64 * 1024 * 1024 })) as string[];
    const verdicts = new Map(codes.map((code, i) => [code, compareProjectedDefinitions(wktForEpsg(code)!, esri[i]!)]));
    expect([...verdicts].filter(([, v]) => v === 'different')).toEqual([]);
    expect([...verdicts.values()].filter((v) => v === 'same').length).toBeGreaterThan(4500);
    const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    for (const code of [...range(32601, 32660), ...range(32701, 32760), ...range(26901, 26923), ...range(2225, 2230), ...range(6414, 6420), ...range(25829, 25837), 27700, 2154, 7856, 2193]) {
      expect(verdicts.get(code), `EPSG:${code}`).toBe('same');
    }
    // The neighbouring zone is another system.
    expect(compareProjectedDefinitions(wktForEpsg(32610)!, esri[codes.indexOf(32611)]!)).toBe('different');
  });

  it('a wide one whose first cells are nan, and one whose marker has fewer digits than its cells', async () => {
    python(`${WRITE}
ds = create('nan.tif', 'EPSG:32610+5703', 9000, 3, [600000, 1, 0, 4000003, 0, -1])
z = (np.arange(27000).reshape(3, 9000) / 7 + 100).astype('float32'); z[:, :5] = np.nan
b = ds.GetRasterBand(1); b.SetNoDataValue(float('nan')); b.WriteArray(z); ds = None
text('nan')
`, [dir]);
    const [tif, asc] = [await openFiles(['nan.tif']), await openFiles(['nan.asc', 'nan.prj'])];
    expect(asc.provenance.cellsWithHeight).toBe(3 * 8995);
    expect([...asc.valid]).toEqual([...tif.valid]);
    expect(Math.max(...asc.heights.map((h, i) => (asc.valid[i] ? Math.abs(h - tif.heights[i]!) : 0)))).toBeLessThan(1e-9);
    writeFileSync(join(dir, 'short.asc'), 'ncols 3\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 1\nNODATA_value -3.40282e+38\n-3.4028234663852886e+38 5 -3.402823e+38\n');
    const [gdal] = gdalGrids([join(dir, 'short.asc')]);
    const short = await openFiles(['short.asc']);
    expect(gdal!.cells).toEqual([null, 5, null]);
    expect([...short.valid].map((v, i) => (v ? short.heights[i] : null))).toEqual(gdal!.cells);
  });
});

describe.skipIf(!HAVE)('rasters larger than the terrain, against GDAL', () => {
  it('a small part of one 200,000 cells wide holds the heights GDAL reads there', async () => {
    const [col, row, side] = [150_100, 900, 200];
    python(`${WRITE}
ds = create('wide.tif', 'EPSG:32610+5703', 200000, 2000, [600000, 1, 0, 4002000, 0, -1], ['TILED=YES', 'COMPRESS=DEFLATE', 'SPARSE_OK=TRUE'])
z = np.arange(${side * side}).reshape(${side}, ${side}).astype('float32') / 4
ds.GetRasterBand(1).WriteArray(z, ${col}, ${row}); ds = None
`, [dir]);
    const part = await openFiles(['wide.tif'], { window: { col, row, width: side, height: side } });
    expect([part.originX, part.originY]).toEqual([600000 + col, 4002000 - row - side]);
    expect(part.provenance).toMatchObject({ cellsWithHeight: side * side, absentCells: 0 });
    expect(part.heights.every((h, i) => h === ((side - 1 - Math.floor(i / side)) * side + (i % side)) / 4)).toBe(true);
  });

  it('a raster of another cell size is compared after it was resampled as the refusal says', async () => {
    python(`${WRITE}
ds = create('coarse.tif', 'EPSG:32610+5703', 12, 12, [599990, 5, 0, 4000050, 0, -5])
ds.GetRasterBand(1).WriteArray(np.full((12, 12), 50, dtype='float32')); ds = None
`, [dir]);
    const coarse = await openFiles(['coarse.tif']);
    const [cols, rows, cellSize] = [40, 30, 0.6953125];
    const terrain: CurrentGrid = {
      ...terrainOf(coarse), cols, rows, cellSize, originX: 600001.37, originY: 4000002.91,
      z: new Float32Array(cols * rows).fill(51), support: new Uint8Array(cols * rows).fill(2),
    };
    const issues = comparisonIssues(terrain, coarse);
    expect(issues.map((i) => i.code)).toEqual(['grid.cell']);
    const [cell, x, y] = [.../cells of (\S+) with edges on X (\S+) and Y ([\d.]+)/.exec(issues[0]!.detail.slice(issues[0]!.detail.indexOf('Resample')))!].slice(1).map(Number) as [number, number, number];
    python(`import sys
from osgeo import gdal
gdal.UseExceptions()
folder, cell, x, y = sys.argv[1], *map(float, sys.argv[2:])
gdal.Warp(folder + '/resampled.tif', folder + '/coarse.tif', outputBounds=[x, y, x + ${cols} * cell, y + ${rows} * cell], width=${cols}, height=${rows}, resampleAlg='bilinear')
`, [dir, String(cell), String(x), String(y)]);
    expect(await compareWithReference(terrain, await openFiles(['resampled.tif']))).toMatchObject({ state: 'ready', value: { compared: cols * rows, all: { mean: 1, largestAbsolute: 1 } } });
  });
});
