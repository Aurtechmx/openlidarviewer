/**
 * rasterWindowGdal.test.ts: windows read by `openRaster` equal the same windows
 * read by GDAL, sample for sample, with the same validity, from a local file
 * and over HTTP ranges. The files are written here by GDAL in the layouts,
 * sample types, codecs, predictors and byte orders the reader accepts, with
 * internal masks, NoData, alpha, missing blocks and overviews.
 *
 * JPEG and WebP blocks go through the browser's decoder in the app. Here GDAL's
 * own JPEG and WebP drivers decode each block, so these cases check how blocks
 * are found and put together, not the picture decoder.
 *
 * GDAL with its Python bindings is required (tests/helpers/requireGdal.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GDAL_PYTHON, gdalPythonEnv, requireGdalTools } from './helpers/requireGdal';
import { rangeServer } from './helpers/tiledTiff';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { HttpRangeSource } from '../src/io/range/HttpRangeSource';
import type { TileImageDecoder } from '../src/io/geotiffRead';
import { openRaster, type RasterSamples } from '../src/io/rasterWindow';

const HAS_GDAL = requireGdalTools(['python3 osgeo.gdal + numpy']);

const SCRIPT = `
import json, sys
import numpy as np
from osgeo import gdal, osr
gdal.UseExceptions()
out = sys.argv[1]
W, H = 300, 220
yy, xx = np.mgrid[0:H, 0:W]
base = xx * 7 + yy * 13
TYPES = {'uint8': (gdal.GDT_Byte, np.uint8), 'uint16': (gdal.GDT_UInt16, np.uint16), 'int16': (gdal.GDT_Int16, np.int16), 'float32': (gdal.GDT_Float32, np.float32)}
WINDOWS = [(0, 0, 300, 220), (60, 60, 9, 9), (127, 0, 2, 220), (250, 190, 50, 30), (299, 219, 1, 1), (3, 100, 200, 1)]

def data(kind, bands):
    planes = []
    for b in range(bands):
        if kind == 'uint8': a = (base + b * 40) % 251
        elif kind == 'uint16': a = (base * 11 + b * 900) % 65000
        elif kind == 'int16': a = (base * 11 + b * 900) % 60000 - 30000
        else: a = base * 0.37 - 500 + b
        planes.append(a.astype(TYPES[kind][1]))
    return np.stack(planes)

def make(name, kind, bands, opts, nodata=None, mask=False, alpha=False, holes=False, overviews=None, nan=False, sparse=False, config={}):
    path = out + '/' + name + '.tif'
    for k, v in config.items(): gdal.SetConfigOption(k, v)
    d = data(kind, bands)
    if nodata is not None and nodata < 65536: d[:, 50:90, 40:100] = nodata
    if holes: d[0, 5:9, 5:9] = nodata
    if nan: d[0, 10:20, 100:140] = np.nan
    if alpha: d[-1] = np.where((xx + yy) % 6 == 0, 0, 200 if kind == 'uint8' else 60000)
    driver = gdal.GetDriverByName('GTiff')
    if mask: gdal.SetConfigOption('GDAL_TIFF_INTERNAL_MASK', 'YES')
    ds = driver.Create(path, W, H, bands, TYPES[kind][0], opts)
    srs = osr.SpatialReference(); srs.ImportFromEPSG(32612)
    ds.SetProjection(srs.ExportToWkt())
    ds.SetGeoTransform([500000, 2, 0.5, 4100000, 0.25, -2])
    for b in range(bands):
        if nodata is not None: ds.GetRasterBand(b + 1).SetNoDataValue(nodata)
    if mask: ds.CreateMaskBand(gdal.GMF_PER_DATASET)
    if sparse: ds.WriteRaster(0, 0, 128, 220, d[:, :, :128].tobytes())
    else: ds.WriteRaster(0, 0, W, H, d.tobytes())
    if mask: ds.GetRasterBand(1).GetMaskBand().WriteArray(np.where((xx // 3 + yy) % 4 == 0, 0, 255).astype(np.uint8))
    ds = None
    if overviews:
        ds = gdal.Open(path, gdal.GA_Update); ds.BuildOverviews('AVERAGE', overviews); ds = None
    for k in config: gdal.SetConfigOption(k, None)
    gdal.SetConfigOption('GDAL_TIFF_INTERNAL_MASK', None)
    ds = gdal.Open(path)
    levels = [None] + list(range(ds.GetRasterBand(1).GetOverviewCount()))
    case = {'name': name, 'kind': kind, 'bands': bands, 'windows': []}
    for level in levels:
        def band(b):
            r = ds.GetRasterBand(b + 1)
            return r if level is None else r.GetOverview(level)
        lw, lh = band(0).XSize, band(0).YSize
        for x, y, w, h in WINDOWS:
            if level is not None:
                x, y = min(x, lw - 1), min(y, lh - 1)
                w, h = min(w, lw - x), min(h, lh - y)
            s = np.stack([band(b).ReadAsArray(x, y, w, h) for b in range(bands)])
            ok = np.ones((h, w), bool)
            # The alpha band holds no value of its own.
            colour = s[:-1] if alpha else s
            if nodata is not None and nodata < 65536: ok &= ~np.all(colour == np.array(nodata, s.dtype), axis=0)
            if kind == 'float32': ok &= np.all(np.isfinite(colour), axis=0)
            # With NoData set, GDAL's mask band leaves the alpha band out.
            if alpha: ok &= s[-1] != 0
            if mask: ok &= band(0).GetMaskBand().ReadAsArray(x, y, w, h) != 0
            stored = np.ones((h, w), bool)
            if sparse:
                stored = np.broadcast_to(np.arange(x, x + w) < 128, (h, w))
                ok &= stored
            f = '%s-%d' % (name, len(case['windows']))
            s.astype('<' + s.dtype.str[1:]).tofile(out + '/' + f + '.samples')
            ok.astype(np.uint8).tofile(out + '/' + f + '.valid')
            stored.astype(np.uint8).tofile(out + '/' + f + '.stored')
            case['windows'].append({'file': f, 'size': [lw, lh], 'window': [x, y, w, h]})
    cases.append(case)

cases = []
T = ['TILED=YES', 'BLOCKXSIZE=64', 'BLOCKYSIZE=64']
S = ['TILED=NO', 'BLOCKYSIZE=17']
for layout, L in (('tiles', T), ('strips', S)):
    for codec, C in (('none', []), ('lzw', ['COMPRESS=LZW']), ('deflate', ['COMPRESS=DEFLATE']), ('packbits', ['COMPRESS=PACKBITS'])):
        make('%s-%s-uint8-rgb' % (layout, codec), 'uint8', 3, L + C + ['PHOTOMETRIC=RGB'])
        make('%s-%s-float32' % (layout, codec), 'float32', 1, L + C, nodata=-9999, nan=True)
    for kind in ('uint8', 'uint16', 'int16'):
        make('%s-deflate-p2-%s' % (layout, kind), kind, 1, L + ['COMPRESS=DEFLATE', 'PREDICTOR=2'], nodata=0)
    make('%s-lzw-p3' % layout, 'float32', 1, L + ['COMPRESS=LZW', 'PREDICTOR=3'])
    make('%s-planar' % layout, 'uint16', 4, L + ['INTERLEAVE=BAND', 'COMPRESS=LZW', 'PREDICTOR=2'], nodata=7, holes=True)
    make('%s-big-endian' % layout, 'float32', 1, L + ['ENDIANNESS=BIG'], nodata=-9999)
    make('%s-big-endian-p2' % layout, 'int16', 2, L + ['ENDIANNESS=BIG', 'COMPRESS=DEFLATE', 'PREDICTOR=2'])
    make('%s-bigtiff' % layout, 'uint16', 1, L + ['BIGTIFF=YES'])
    make('%s-mask' % layout, 'uint8', 3, L + ['PHOTOMETRIC=RGB', 'COMPRESS=DEFLATE'], mask=True, overviews=[2, 4])
    make('%s-alpha' % layout, 'uint8', 4, L + ['PHOTOMETRIC=RGB', 'ALPHA=YES', 'COMPRESS=LZW'], alpha=True)
for kind in ('uint8', 'uint16'):
    make('alpha-nodata-' + kind, kind, 4, T + ['PHOTOMETRIC=RGB', 'ALPHA=YES', 'COMPRESS=DEFLATE'], nodata=0, holes=True, alpha=True)
make('one-strip', 'float32', 1, ['TILED=NO', 'BLOCKYSIZE=220'], nodata=-9999)
make('overviews', 'float32', 1, T + ['COMPRESS=DEFLATE', 'PREDICTOR=3'], nodata=-9999, overviews=[2, 4])
make('sparse', 'uint8', 1, T + ['SPARSE_OK=TRUE'], sparse=True)
# GDAL fills a missing block with NoData, clamped to the sample type.
make('sparse-nodata', 'float32', 1, T + ['SPARSE_OK=TRUE'], nodata=-9999, sparse=True)
make('sparse-nodata-int16', 'int16', 2, T + ['SPARSE_OK=TRUE', 'ENDIANNESS=BIG'], nodata=-32768, sparse=True)
for k, v in enumerate((float('nan'), float('-inf'), -1.797e308)): make('sparse-nodata-float-%d' % k, 'float32', 1, T + ['SPARSE_OK=TRUE'], nodata=v, sparse=True)
make('sparse-nodata-nan-3', 'float32', 3, T + ['SPARSE_OK=TRUE', 'COMPRESS=DEFLATE'], nodata=float('nan'), sparse=True)
make('sparse-nodata-inf-int16', 'int16', 1, T + ['SPARSE_OK=TRUE'], nodata=float('inf'), sparse=True)
make('sparse-nodata-outside', 'uint16', 1, T + ['SPARSE_OK=TRUE'], nodata=70000, sparse=True)
for k, v in enumerate((-3.4028234663852886e+38, float(np.float32(-3.40282e+38)))): make('lowest-%d' % k, 'float32', 1, T, nodata=v)
make('jpeg-ycbcr', 'uint8', 3, ['TILED=YES', 'BLOCKXSIZE=128', 'BLOCKYSIZE=128', 'COMPRESS=JPEG', 'PHOTOMETRIC=YCBCR', 'JPEG_QUALITY=90'])
make('jpeg-grey-strips', 'uint8', 1, ['TILED=NO', 'BLOCKYSIZE=112', 'COMPRESS=JPEG'])
if 'WEBP' in gdal.GetDriverByName('GTiff').GetMetadataItem('DMD_CREATIONOPTIONLIST'):
    make('webp', 'uint8', 3, ['TILED=YES', 'BLOCKXSIZE=128', 'BLOCKYSIZE=128', 'COMPRESS=WEBP', 'WEBP_LOSSLESS=YES'])
json.dump(cases, open(out + '/cases.json', 'w'))
`;

const UNPACK = `
import sys
import numpy as np
from osgeo import gdal
gdal.UseExceptions()
gdal.FileFromMemBuffer('/vsimem/b', sys.stdin.buffer.read())
a = gdal.Open('/vsimem/b').ReadAsArray()
a = a[None] if a.ndim == 2 else a
if a.shape[0] == 1: a = np.repeat(a, 3, 0)
if a.shape[0] == 3: a = np.concatenate([a, np.full_like(a[:1], 255)])
sys.stdout.buffer.write(np.array(a.shape[1:], '<u4').tobytes() + a.transpose(1, 2, 0).tobytes())
`;

interface Case {
  readonly name: string;
  readonly kind: 'uint8' | 'uint16' | 'int16' | 'float32';
  readonly bands: number;
  readonly windows: ReadonlyArray<{ readonly file: string; readonly size: [number, number]; readonly window: [number, number, number, number] }>;
}
const ARRAYS = { uint8: Uint8Array, uint16: Uint16Array, int16: Int16Array, float32: Float32Array };

const decoded = new Map<string, { width: number; height: number; data: Uint8ClampedArray }>();
const gdalDecoder: TileImageDecoder = async (bytes) => {
  const key = Buffer.from(bytes).toString('base64');
  let tile = decoded.get(key);
  if (!tile) {
    const r = spawnSync(GDAL_PYTHON, ['-I', '-c', UNPACK], { input: bytes, env: gdalPythonEnv(), maxBuffer: 1 << 26 });
    if (r.status !== 0) throw new Error(r.stderr.toString());
    const out = new Uint8Array(r.stdout);
    const [height, width] = new Uint32Array(out.slice(0, 8).buffer);
    tile = { width: width!, height: height!, data: new Uint8ClampedArray(out.slice(8)) };
    decoded.set(key, tile);
  }
  return tile;
};

describe.skipIf(!HAS_GDAL)('raster windows against GDAL', () => {
  let dir = '';
  let cases: Case[] = [];
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'olv-raster-window-'));
    writeFileSync(join(dir, 'make.py'), SCRIPT);
    const r = spawnSync(GDAL_PYTHON, ['-I', join(dir, 'make.py'), dir], { encoding: 'utf8', env: gdalPythonEnv() });
    if (r.status !== 0) throw new Error(r.stderr);
    cases = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as Case[];
  }, 120_000);
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const bytesOf = (file: string): Uint8Array<ArrayBuffer> => new Uint8Array(readFileSync(join(dir, file)));

  it.each(['a local file', 'HTTP ranges'])('reads the samples and validity GDAL reads, from %s', async (from) => {
    expect(cases.length).toBeGreaterThanOrEqual(40);
    let windows = 0;
    for (const c of cases) {
      const file = bytesOf(`${c.name}.tif`);
      const source = from === 'a local file'
        ? new ArrayBufferRangeSource(file.buffer, c.name)
        : new HttpRangeSource('https://example.org/image.tif', { fetchImpl: rangeServer(() => file, { etag: () => '"1"' }), requireContentRange: true });
      const raster = await openRaster(source, undefined, { tileDecoder: gdalDecoder, metadataReadBytes: from === 'a local file' ? 0 : 65536 });
      expect(raster.metadata.sampleType, c.name).toBe(c.kind);
      expect(raster.metadata.samplesPerPixel, c.name).toBe(c.bands);
      expect(raster.metadata.transform, c.name).toEqual({ a: 2, b: 0.5, c: 500000, d: 0.25, e: -2, f: 4100000 });
      expect(raster.metadata.crs?.epsg, c.name).toBe(32612);
      for (const { file: f, size, window: [col, row, width, height] } of c.windows) {
        const label = `${c.name} ${size.join(' x ')} at ${[col, row, width, height].join()}`;
        const image = raster.metadata.images.find((i) => i.width === size[0] && i.height === size[1]);
        expect(image, label).toBeDefined();
        const w = await raster.readRasterWindow({ ifd: image!.ifd, col, row, width, height });
        const want = new ARRAYS[c.kind](bytesOf(`${f}.samples`).buffer) as RasterSamples;
        const stored = bytesOf(`${f}.stored`);
        const n = width * height;
        w.samples.forEach((s, b) => {
          let wrong = 0;
          for (let i = 0; i < n; i++) if (!Object.is(s[i], want[b * n + i]) && !(Number.isNaN(s[i]!) && Number.isNaN(want[b * n + i]!))) wrong++;
          expect(wrong, `${label} band ${b}`).toBe(0);
        });
        expect(Buffer.compare(Buffer.from(w.valid), Buffer.from(bytesOf(`${f}.valid`))), `${label} validity`).toBe(0);
        expect(w.absent ? Array.from(w.absent, (x) => 1 - x) : null, `${label} stored`).toEqual(stored.includes(0) ? Array.from(stored) : null);
        windows++;
      }
      await raster.close();
    }
    expect(windows).toBeGreaterThan(cases.length * 5);
  }, 120_000);
});
