/**
 * rasterLimits.test.ts: what a GeoTIFF can make the reader hold or request:
 * pictures larger than their block, long block tables, and strips or tiles
 * read one by one from a web address. Also NoData in Float32 and in blocks the
 * file leaves out, on every path that reads it.
 */
import { describe, it, expect } from 'vitest';
import { decodeGeoTiff, readGeoTiffInfo, type TileImageDecoder } from '../src/io/geotiffRead';
import { drawWindow, drawWindows, tiledImageInfo } from '../src/io/rasterDisplay';
import { openRaster, type OpenRasterOptions } from '../src/io/rasterWindow';
import { windowPeakBytes, type TileMessage, type TileReply } from '../src/io/imageTileProtocol';
import { createImageTileHost } from '../src/io/imageTileHost';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { RangeSource } from '../src/io/range/RangeSource';
import { jpegOfSize, plainTiff, webpOfSize, type PlainTiffSpec } from './helpers/plainTiff';
import { rangeServer, tiledTiff, type TiledTiffSpec } from './helpers/tiledTiff';

const LOWEST = -3.4028234663852886e38;
/** The Float32 nearest to -3.40282e38. */
const SIX_DIGITS = Math.fround(-3.40282e38);

const f32 = (values: ArrayLike<number>): Uint8Array => new Uint8Array(Float32Array.from(values).buffer);
const open = (bytes: Uint8Array, options?: OpenRasterOptions) => openRaster(new ArrayBufferRangeSource(bytes.slice().buffer, 'a.tif'), undefined, options);
const whole = async (bytes: Uint8Array<ArrayBuffer>, tileDecoder?: TileImageDecoder) => {
  const blob = new Blob([bytes]);
  return decodeGeoTiff(blob, await readGeoTiffInfo(blob), tileDecoder ? { tileDecoder } : {});
};
const alphas = (rgba: Uint8ClampedArray): number[] => Array.from({ length: rgba.length / 4 }, (_, i) => rgba[i * 4 + 3]!);

function recorded(bytes: Uint8Array): { source: RangeSource; reads: Array<[number, number]> } {
  const inner = new ArrayBufferRangeSource(bytes.slice().buffer, 'a.tif');
  const reads: Array<[number, number]> = [];
  return { reads, source: { id: () => 'a', kind: () => inner.kind(), size: () => inner.size(), readRange: (o, l, s) => (reads.push([o, l]), inner.readRange(o, l, s)) } };
}

describe('Float32 NoData', () => {
  const near = Math.fround(-3.4028232e38);
  const file = (noData: string, pixels: readonly number[]): Uint8Array<ArrayBuffer> =>
    plainTiff({ width: pixels.length, height: 1, block: { rows: 1 }, bits: 32, format: 3, noData, blocks: [f32(pixels)] }).bytes;

  it.each<[text: string, pixels: number[], shown: number[]]>([
    // The nearest Float32 is the stored one, and is not the lowest.
    ['-3.40282001837565598e+38', [SIX_DIGITS, 5, 9, LOWEST], [0, 1, 1, 1]],
    ['-3.402820018375656e+38', [SIX_DIGITS, 5, 9, LOWEST], [0, 1, 1, 1]],
    // Six digits are the short form of the lowest Float32 and have a Float32 of their own.
    ['-3.40282e+38', [SIX_DIGITS, 5, 9, LOWEST, near], [0, 1, 1, 0, 1]],
    ['-3.4028234663852886e+38', [LOWEST, 5, 9, SIX_DIGITS, near], [0, 1, 1, 1, 1]],
    ['-3.4028235e+38', [LOWEST, 5, 9, SIX_DIGITS], [0, 1, 1, 1]],
    ['-3.402e+38', [LOWEST, 5, 9, SIX_DIGITS], [0, 1, 1, 1]],
    ['-3.403e+38', [LOWEST, 5, 9, SIX_DIGITS], [0, 1, 1, 1]],
    ['3.40282e+38', [-SIX_DIGITS, 5, 9, -LOWEST, LOWEST], [0, 1, 1, 0, 1]],
    ['-3.4011e+38', [Math.fround(-3.4011e38), 5, 9, LOWEST], [0, 1, 1, 1]],
    ['-9999.9', [Math.fround(-9999.9), 5, 9, -9999], [0, 1, 1, 1]],
  ])('hides the pixels the text %s stands for, and no other, on every path', async (text, pixels, shown) => {
    const bytes = file(text, pixels);
    const n = pixels.length;
    const raster = await open(bytes);
    const window = { ifd: 0, col: 0, row: 0, width: n, height: 1 };
    expect(Array.from((await raster.readRasterWindow(window)).valid)).toEqual(shown);
    const drawn = await drawWindow(raster, window, null);
    const image = await whole(bytes);
    for (const { rgba, stretch } of [drawn, image]) {
      expect(alphas(rgba)).toEqual(shown.map((v) => v * 255));
      const kept = pixels.filter((_, i) => shown[i]);
      expect(stretch!.low).toBeGreaterThanOrEqual(Math.min(...kept));
      expect(stretch!.high).toBeLessThanOrEqual(Math.max(...kept));
    }
  });
});

describe('blocks the file leaves out', () => {
  // Three tiles: one of values, two not stored.
  const sparse = (o: Partial<PlainTiffSpec>, stored: Uint8Array): Uint8Array<ArrayBuffer> =>
    plainTiff({ width: 768, height: 256, block: { tile: 256 }, blocks: [new Uint8Array(0), stored, new Uint8Array(0)], ...o }).bytes;
  const values = f32(Array.from({ length: 65536 }, (_, i) => 200 + (i % 100)));
  const tile = (col: number) => ({ ifd: 0, col, row: 0, width: 256, height: 256 });

  it('reads them as NoData, so they are transparent and stay out of the stretch', async () => {
    const bytes = sparse({ bits: 32, format: 3, noData: '-9999' }, values);
    const raster = await open(bytes);
    const all = { ifd: 0, col: 0, row: 0, width: 768, height: 256 };
    const drawn = await drawWindow(raster, all, null);
    const image = await whole(bytes);
    for (const { rgba, stretch } of [drawn, image]) {
      expect(stretch).toEqual({ low: expect.closeTo(200, 0) as number, high: expect.closeTo(299, 0) as number });
      expect([rgba[3], rgba[256 * 4 + 3], rgba[512 * 4 + 3]]).toEqual([0, 255, 0]);
    }
    const w = await raster.readRasterWindow(all);
    expect([w.samples[0]![0], w.valid[0], w.absent![0], w.samples[0]![256], w.valid[256], w.absent![256]]).toEqual([-9999, 0, 1, 200, 1, 0]);
  });

  it('takes no stretch from them when they are the first window drawn', async () => {
    const raster = await open(sparse({ bits: 32, format: 3, noData: '-9999' }, values));
    const [first, second] = await drawWindows(raster, [tile(0), tile(256)], null);
    expect(first!.stretch).toBeNull();
    expect(second!.stretch!.high - second!.stretch!.low).toBeGreaterThan(90);
  });

  it.each<[text: string, missing: number]>([
    ['nan', NaN],
    ['NaN', NaN],
    ['-1.#IND', NaN],
    ['1.#QNAN', NaN],
    ['inf', Infinity],
    ['-Infinity', -Infinity],
    ['-1.#INF', -Infinity],
    // Past the range of a Float32.
    ['-1.797e308', -Infinity],
    ['-1.7976931348623157e+308', -Infinity],
    ['-3.403e+38', -Infinity],
  ])('hides them in a Float32 image whose NoData is %s, and takes no stretch from them', async (noData, missing) => {
    const bytes = sparse({ bits: 32, format: 3, noData }, values);
    const raster = await open(bytes);
    const all = { ifd: 0, col: 0, row: 0, width: 768, height: 256 };
    for (const { rgba, stretch } of [await drawWindow(raster, all, null), await whole(bytes)]) {
      expect([rgba[3], rgba[256 * 4 + 3], rgba[512 * 4 + 3]]).toEqual([0, 255, 0]);
      expect(stretch!.low).toBeGreaterThanOrEqual(200);
    }
    const [first, second] = await drawWindows(raster, [tile(0), tile(256)], null);
    expect(first!.stretch).toBeNull();
    expect(second!.stretch!.low).toBeGreaterThanOrEqual(200);
    const w = await raster.readRasterWindow(all);
    expect([w.samples[0]![0], w.valid[0], w.valid[256]]).toEqual([missing, 0, 1]);
  });

  it.each<[string, Partial<PlainTiffSpec>, number, number]>([
    ['8-bit NoData nan', { noData: 'nan' }, 0, 255],
    ['8-bit NoData inf', { noData: 'inf' }, 255, 255],
    ['8-bit NoData 7', { noData: '7' }, 7, 0],
    ['8-bit without NoData', {}, 0, 255],
    // The value is clamped to the sample type, as GDAL fills such a block, and is then not NoData.
    ['8-bit NoData -9999', { noData: '-9999' }, 0, 255],
    ['8-bit NoData 300', { noData: '300' }, 255, 255],
  ])('draws %s', async (_name, o, sample, alpha) => {
    const bytes = sparse(o, new Uint8Array(65536).fill(90));
    const raster = await open(bytes);
    expect((await raster.readRasterWindow(tile(0))).samples[0]![0]).toBe(sample);
    expect((await drawWindow(raster, tile(0), null)).rgba[3]).toBe(alpha);
    expect((await whole(bytes)).rgba[3]).toBe(alpha);
  });
});

describe('the size of a JPEG or WebP picture', () => {
  const read = async (o: Partial<PlainTiffSpec>, block: Uint8Array, picture: readonly [number, number], blocks = 1) => {
    let calls = 0;
    const decoder: TileImageDecoder = async () => {
      calls++;
      return { width: picture[0], height: picture[1], data: new Uint8ClampedArray(picture[0] * picture[1] * 4).fill(50) };
    };
    const { bytes } = plainTiff({ width: 256, height: 256, block: { tile: 256 }, compression: 7, blocks: new Array<Uint8Array>(blocks).fill(block), ...o });
    const run = async (work: () => Promise<unknown>) => work().then(() => 'read', (e: Error) => e.message);
    const size = { width: o.width ?? 256, height: o.height ?? 256 };
    const results = [
      await run(async () => (await open(bytes, { tileDecoder: decoder })).readRasterWindow({ ifd: 0, col: 0, row: 0, ...size })),
      await run(() => whole(bytes, decoder)),
    ];
    expect(results[1]).toBe(results[0]);
    return { result: results[0]!, calls };
  };
  const webp = { compression: 50001, photometric: 2, spp: 3 };

  it.each<[string, Partial<PlainTiffSpec>, (w: number, h: number) => Uint8Array]>([
    ['JPEG', {}, (w, h) => jpegOfSize(w, h)],
    ['JPEG with its size in the shared tables', { jpegTables: jpegOfSize(4096, 4096).subarray(0, 17) }, () => Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)],
    ['JPEG with fill bytes and other segments first', {}, (w, h) => jpegOfSize(w, h, undefined, Uint8Array.of(0xff, 0xe0, 0, 4, 0xff, 0xc0, 0xff, 0xff))],
    ['JPEG with a second frame header', {}, (w, h) => { const b = jpegOfSize(256, 256); const c = jpegOfSize(w, h); return Uint8Array.of(...b.subarray(0, 15), ...c.subarray(2)); }],
    ['lossy WebP', webp, (w, h) => webpOfSize('VP8 ', w, h)],
    ['lossless WebP', webp, (w, h) => webpOfSize('VP8L', w, h)],
    ['extended WebP', webp, (w, h) => webpOfSize('VP8X', w, h)],
  ])('refuses a %s block larger than its tile before it is decoded', async (_name, o, make) => {
    const { result, calls } = await read(o, make(4096, 4096), [4096, 4096]);
    expect(result).toMatch(/holds a picture of 4096 x 4096 pixels, larger than its 256 x 256 block/);
    expect(calls).toBe(0);
  });

  it.each<[string, Partial<PlainTiffSpec>, Uint8Array, readonly [number, number]]>([
    ['a JPEG of the tile size', {}, jpegOfSize(256, 256), [256, 256]],
    ['a lossy WebP of the tile size', webp, webpOfSize('VP8 ', 256, 256), [256, 256]],
    ['a lossless WebP of the tile size', webp, webpOfSize('VP8L', 256, 256), [256, 256]],
    ['an extended WebP of the tile size', webp, webpOfSize('VP8X', 256, 256), [256, 256]],
    ['a JPEG padded to 16 pixels', { width: 250, height: 250, block: { rows: 250 } }, jpegOfSize(256, 256), [256, 256]],
    // The last strip can keep the full strip height.
    ['a JPEG strip stored at RowsPerStrip rows', { width: 256, height: 100, block: { rows: 128 } }, jpegOfSize(256, 128), [256, 128]],
  ])('reads %s', async (_name, o, block, picture) => {
    expect(await read(o, block, picture)).toEqual({ result: 'read', calls: 2 });
  });

  it('refuses a strip whose picture is far taller than the image, whatever RowsPerStrip says', async () => {
    const { result, calls } = await read({ width: 8000, height: 1, block: { rows: 8000 } }, jpegOfSize(8000, 8000), [1, 1]);
    expect(result).toMatch(/holds a picture of 8000 x 8000 pixels/);
    expect(calls).toBe(0);
  });

  it.each([['JPEG', {}, Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4)], ['WebP', webp, new Uint8Array(40)]] as const)('refuses a %s block that states no size', async (name, o, block) => {
    const { result, calls } = await read(o, block, [256, 256]);
    expect(result).toBe(`A ${name} tile in the image could not be decoded.`);
    expect(calls).toBe(0);
  });

  it('refuses shared JPEG tables over 64 KiB, and ignores them in a file that is not JPEG', async () => {
    const jpegTables = new Uint8Array(70_000);
    const { bytes } = plainTiff({ width: 256, height: 256, block: { tile: 256 }, compression: 7, jpegTables, blocks: [jpegOfSize(256, 256)] });
    await expect(open(bytes)).rejects.toThrow(/JPEG tables are over 64 KiB/);
    await expect(readGeoTiffInfo(new Blob([bytes]))).rejects.toThrow(/JPEG tables are over 64 KiB/);
    const plain = recorded(plainTiff({ width: 256, height: 256, block: { tile: 256 }, jpegTables, blocks: [new Uint8Array(65536)] }).bytes);
    await openRaster(plain.source);
    expect(plain.reads.reduce((n, [, l]) => n + l, 0)).toBeLessThan(2000);
  });
});

describe('block tables', () => {
  it('reads only the entries the image needs', async () => {
    const t = plainTiff({ width: 512, height: 256, block: { tile: 256 }, blocks: [new Uint8Array(65536).fill(3), new Uint8Array(65536).fill(4)], spareEntries: 500_000 });
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source);
    expect(a.reads.reduce((n, [, l]) => n + l, 0)).toBeLessThan(2000);
    const w = await raster.readRasterWindow({ ifd: 0, col: 255, row: 0, width: 2, height: 1 });
    expect(Array.from(w.samples[0]!)).toEqual([3, 4]);
    expect(Array.from((await whole(t.bytes)).rgba.subarray(255 * 4, 257 * 4))).toEqual([3, 3, 3, 255, 4, 4, 4, 255]);
  });

  it('counts the planes and the rows of a last short strip', async () => {
    const blocks = Array.from({ length: 9 }, (_, i) => new Uint8Array(i % 3 === 2 ? 4 : 8).fill(i + 1));
    const t = plainTiff({ width: 4, height: 5, block: { rows: 2 }, spp: 3, photometric: 2, planar: true, blocks, spareEntries: 1000 });
    const { rgba } = await whole(t.bytes);
    expect([0, 2, 4].map((y) => Array.from(rgba.subarray(y * 16, y * 16 + 3)))).toEqual([[1, 4, 7], [2, 5, 8], [3, 6, 9]]);
  });

  it('still refuses a table shorter than the image', async () => {
    const t = plainTiff({ width: 512, height: 256, block: { tile: 256 }, blocks: [new Uint8Array(65536)] });
    await expect(whole(t.bytes)).rejects.toThrow('The image block table is shorter than the image.');
  });

  it('refuses a remote file with more metadata than the limit given', async () => {
    const t = plainTiff({ width: 16, height: 20_000, block: { rows: 1 }, blocks: Array.from({ length: 20_000 }, () => Uint8Array.of(1)) });
    await expect(open(t.bytes, { maxMetadataBytes: 100_000 })).rejects.toThrow('The TIFF metadata is too large.');
    await expect(open(t.bytes, { maxMetadataBytes: 200_000 })).resolves.toBeTruthy();
  });
});

describe('strips and tiles read from a web address', () => {
  const [W, H] = [3000, 512];
  const row = (y: number, bytes = W * 3): Uint8Array => Uint8Array.from({ length: bytes }, (_, i) => (i * 7 + y * 13) % 251);
  const rows = (o: Partial<PlainTiffSpec> = {}) => plainTiff({ width: W, height: H, block: { rows: 1 }, spp: 3, photometric: 2, blocks: Array.from({ length: H }, (_, y) => row(y)), ...o });
  const joined = { joinReads: true } as const;

  it('joins neighbouring one-row strips into few reads and draws the same pixels', async () => {
    const t = rows();
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source, undefined, joined);
    a.reads.length = 0;
    const window = { ifd: 0, col: 100, row: 128, width: 512, height: 256 };
    const drawn = await drawWindow(raster, window, null);
    expect(a.reads).toEqual([[t.offsets[128], 256 * W * 3]]);
    expect(drawn).toEqual(await drawWindow(await open(t.bytes), window, null));
  });

  it('reads the strips of a group once for all its windows, a few MiB at a time', async () => {
    const wide = plainTiff({ width: 30_000, height: 256, block: { rows: 1 }, spp: 3, photometric: 2, blocks: Array.from({ length: 256 }, (_, y) => row(y, 90_000)) });
    const a = recorded(wide.bytes);
    const raster = await openRaster(a.source, undefined, joined);
    a.reads.length = 0;
    const windows = [0, 512, 1024].map((col) => ({ ifd: 0, col, row: 0, width: 512, height: 256 }));
    const drawn = await drawWindows(raster, windows, null);
    expect(a.reads).toHaveLength(6);
    expect(Math.max(...a.reads.map(([, n]) => n))).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(a.reads.reduce((n, [, l]) => n + l, 0)).toBe(256 * 90_000);
    expect(drawn).toEqual(await drawWindows(await open(wide.bytes), windows, null));
  });

  it('joins across a few spare bytes, not across a longer gap or a strip left out', async () => {
    const reads = async (o: Partial<PlainTiffSpec>): Promise<number> => {
      const a = recorded(rows(o).bytes);
      const raster = await openRaster(a.source, undefined, joined);
      a.reads.length = 0;
      await drawWindow(raster, { ifd: 0, col: 0, row: 0, width: 512, height: 256 }, null);
      return a.reads.length;
    };
    expect(await reads({ gap: 8 })).toBe(1);
    expect(await reads({ gap: 4096 })).toBe(256);
    expect(await reads({ blocks: Array.from({ length: H }, (_, y) => (y === 9 ? new Uint8Array(0) : row(y))) })).toBe(2);
  });

  it('joins the strips of an internal mask', async () => {
    const maskBlocks = Array.from({ length: H }, (_, y) => new Uint8Array(W / 8).fill(y % 2 ? 0xff : 0x0f));
    const t = rows({ maskBlocks });
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source, undefined, joined);
    a.reads.length = 0;
    const window = { ifd: 0, col: 0, row: 0, width: 512, height: 256 };
    const drawn = await drawWindow(raster, window, null);
    expect(a.reads).toHaveLength(2);
    expect(drawn).toEqual(await drawWindow(await open(t.bytes), window, null));
  });

  it('decodes table entries that name the same stored bytes, each from bytes no predictor has changed', async () => {
    const t = plainTiff({ width: 300, height: 256, block: { rows: 1 }, predictor: 2, blocks: Array.from({ length: 256 }, (_, y) => row(y, 300)) });
    const v = new DataView(t.bytes.buffer);
    // Entry 5 names strip 3.
    for (let p = 10; p < 10 + v.getUint16(8, true) * 12; p += 12) if (v.getUint16(p, true) === 273) v.setUint32(v.getUint32(p + 8, true) + 20, t.offsets[3]!, true);
    const window = { ifd: 0, col: 0, row: 0, width: 300, height: 256 };
    expect(await drawWindow(await open(t.bytes, joined), window, null)).toEqual(await drawWindow(await open(t.bytes), window, null));
  });

  it('names the bytes of a joined read, so they are reserved, and reads local files strip by strip', async () => {
    const { bytes } = rows();
    const remote = tiledImageInfo(await open(bytes, joined), true).levels[0]!;
    expect(remote.joinedReadBytes).toBeGreaterThanOrEqual(256 * W * 3);
    expect(remote.joinedReadBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(tiledImageInfo(await open(bytes), true).levels[0]).not.toHaveProperty('joinedReadBytes');
    const tiles = plainTiff({ width: 512, height: 256, block: { tile: 256 }, blocks: [new Uint8Array(65536), new Uint8Array(65536)] });
    expect(tiledImageInfo(await open(tiles.bytes, joined), true).levels[0]).not.toHaveProperty('joinedReadBytes');
  });

  const ask = async (bytes: Uint8Array<ArrayBuffer>, source: 'url' | 'file'): Promise<{ reply: TileReply; reads: number }> => {
    const reads: Array<[number, number]> = [];
    const reply = await new Promise<TileReply>((resolve) => {
      const send = createImageTileHost((r) => resolve(r), { fetchImpl: rangeServer(() => bytes, { reads, etag: () => '"1"' }) });
      const from = source === 'url' ? { url: 'https://example.org/a.tif' } : { file: new File([bytes], 'a.tif') };
      send({ id: 1, kind: 'open', session: 's', source: from } as TileMessage);
    });
    return { reply, reads: reads.length };
  };

  it.each([403, 404])('answers a remote image whose host refuses its bytes with %i as a refusal', async (status) => {
    const fetchImpl = (async (_url: string, init?: RequestInit) =>
      init?.method === 'HEAD'
        ? new Response(null, { status: 200, headers: { 'accept-ranges': 'bytes', 'content-length': '5000' } })
        : new Response(null, { status })) as typeof fetch;
    const reply = await new Promise<TileReply>((resolve) => {
      createImageTileHost(resolve, { fetchImpl })({ id: 1, kind: 'open', session: 's', source: { url: 'https://example.org/a.tif' } });
    });
    expect(reply).toMatchObject({ ok: false, code: 'http-status' });
  });

  it('refuses at open a remote image whose tiles would take thousands of requests for one window', async () => {
    const one = plainTiff({ width: 256, height: 256, block: { tile: 1 }, blocks: Array.from({ length: 65536 }, () => Uint8Array.of(1)) });
    const { reply } = await ask(one.bytes, 'url');
    expect(reply).toMatchObject({ ok: false, code: 'file' });
    expect((reply as { error: string }).error).toMatch(/blocks of 1 x 1 pixels.*Store it in tiles of 256 or 512 pixels/);
    expect((await ask(one.bytes, 'file')).reply.ok).toBe(true);
  });

  it('opens one-row strips in five planes, and 16-pixel tiles, from a web address', async () => {
    const planes = plainTiff({ width: 600, height: 300, block: { rows: 1 }, spp: 5, planar: true, blocks: Array.from({ length: 1500 }, () => new Uint8Array(600)) });
    expect((await ask(planes.bytes, 'url')).reply.ok).toBe(true);
    const tiles = plainTiff({ width: 320, height: 320, block: { tile: 16 }, blocks: Array.from({ length: 400 }, () => new Uint8Array(256)) });
    expect((await ask(tiles.bytes, 'url')).reply.ok).toBe(true);
  });
});

describe('an internal mask read from a web address', () => {
  // The overviews have no mask of their own, so they take the full-resolution one.
  const file = (o: Partial<TiledTiffSpec> = {}) =>
    tiledTiff({ width: 2048, height: 2048, tile: 256, value: (x, y) => (x * 7 + y * 13) % 251, visible: (x, y) => (x >> 5) % 3 !== 0 && y > 40, maskOverviews: false, overviews: [2, 4, 8], ...o });
  const remote = async (bytes: Uint8Array) => {
    const { source, reads } = recorded(bytes);
    const raster = await openRaster(source, undefined, { joinReads: true });
    reads.length = 0;
    return { raster, reads };
  };
  const coarsest = (raster: Awaited<ReturnType<typeof open>>, side = 256) => ({ ifd: raster.metadata.images.at(-1)!.ifd, col: 0, row: 0, width: side, height: side });

  it('joins the mask tiles under a window of an overview, and keeps them for the next window', async () => {
    const t = file();
    const { raster, reads } = await remote(t.bytes);
    const window = coarsest(raster);
    const drawn = await drawWindow(raster, window, null);
    expect(reads).toHaveLength(2);
    expect(reads[1]).toEqual([t.maskTiles[0], 64 * t.maskTileBytes]);
    expect(drawn).toEqual(await drawWindow(await open(t.bytes), window, null));
    expect(alphas(drawn.rgba)).toContain(0);
    reads.length = 0;
    expect(await drawWindow(raster, window, null)).toEqual(drawn);
    expect(reads).toHaveLength(1);
  });

  it('reads again no mask tile it has kept', async () => {
    const t = file();
    const { raster, reads } = await remote(t.bytes);
    await drawWindow(raster, { ifd: 0, col: 256, row: 0, width: 256, height: 256 }, null);
    reads.length = 0;
    await drawWindow(raster, coarsest(raster), null);
    expect(reads.slice(1)).toEqual([[t.maskTiles[0], t.maskTileBytes], [t.maskTiles[2], 62 * t.maskTileBytes]]);
  });

  it('reserves the bytes of a joined read of the mask, and of none for a mask tile read alone', async () => {
    const { raster } = await remote(file().bytes);
    const info = tiledImageInfo(raster, true);
    expect(info.levels[0]).not.toHaveProperty('joinedReadBytes');
    const last = info.levels.at(-1)!;
    expect(last.joinedReadBytes).toBeGreaterThanOrEqual(64 * 8192);
    expect(last.joinedReadBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
    const { joinedReadBytes, ...alone } = last;
    expect(windowPeakBytes(info, last, [{ width: 256, height: 256 }]) - windowPeakBytes(info, alone, [{ width: 256, height: 256 }])).toBe(joinedReadBytes);
  });

  // 64 x 64 mask tiles lie under one window of the last overview.
  const many = { width: 1024, height: 1024, tile: 16, overviews: [2, 4] };

  it('applies a mask of thousands of tiles that follow each other', async () => {
    const t = file(many);
    const { raster, reads } = await remote(t.bytes);
    expect(tiledImageInfo(raster, true).levels.map((l) => l.maskNotApplied)).toEqual([undefined, undefined, undefined]);
    const drawn = await drawWindow(raster, coarsest(raster), null);
    expect(reads).toHaveLength(2);
    expect(drawn).toEqual(await drawWindow(await open(t.bytes), coarsest(raster), null));
  });

  it('draws an overview without the mask, with the reason, when one window would take thousands of requests for it', async () => {
    const t = file({ ...many, gap: 100 });
    const { raster, reads } = await remote(t.bytes);
    const { levels } = tiledImageInfo(raster, true);
    expect(levels.map((l) => l.maskNotApplied)).toEqual([undefined, undefined, 'One window would take over 1,280 requests for the image mask.']);
    expect(levels.map((l) => l.maskBlockBytes > 0)).toEqual([true, true, false]);
    const drawn = await drawWindow(raster, coarsest(raster), null);
    expect(new Set(alphas(drawn.rgba))).toEqual(new Set([255]));
    expect(reads.length).toBeLessThanOrEqual(256);
    // A local file has no such limit.
    const local = await open(t.bytes);
    expect(tiledImageInfo(local, true).levels.at(-1)).not.toHaveProperty('maskNotApplied');
    expect(alphas((await drawWindow(local, coarsest(local), null)).rgba)).toContain(0);
  });

  it('refuses an image whose own mask would take thousands of requests for one window', async () => {
    const t = file({ width: 256, height: 256, overviews: [], maskTile: 4, gap: 100 });
    const { raster } = await remote(t.bytes);
    expect(() => tiledImageInfo(raster, true)).toThrow('The image mask is stored in blocks of 4 x 4 pixels, so each part of the image would take thousands of requests. Store it in tiles of 256 or 512 pixels.');
    expect(tiledImageInfo(await open(t.bytes), true).levels).toHaveLength(1);
  });

  it('draws a size that is not a multiple of the reduction as the local file is drawn', async () => {
    const t = file({ width: 1501, height: 1203, tile: 64, overviews: [3, 7] });
    const { raster, reads } = await remote(t.bytes);
    const local = await open(t.bytes);
    for (const l of tiledImageInfo(raster, true).levels) {
      for (let row = 0; row < l.height; row += l.tileHeight) {
        for (let col = 0; col < l.width; col += l.tileWidth) {
          const w = { ifd: l.ifd, col, row, width: Math.min(l.tileWidth, l.width - col), height: Math.min(l.tileHeight, l.height - row) };
          reads.length = 0;
          expect(await drawWindow(raster, w, null)).toEqual(await drawWindow(local, w, null));
          expect(Math.max(...reads.map(([, n]) => n))).toBeLessThanOrEqual(l.joinedReadBytes!);
        }
      }
    }
  });
});
