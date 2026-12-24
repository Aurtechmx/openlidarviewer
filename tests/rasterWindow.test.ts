/**
 * rasterWindow.test.ts: windows of a GeoTIFF read over a range source: the
 * exact rectangle, the raw samples and validity, the blocks read, and the
 * requests that are refused.
 */
import { describe, it, expect } from 'vitest';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { HttpRangeSource } from '../src/io/range/HttpRangeSource';
import type { RangeSource } from '../src/io/range/RangeSource';
import { decodeGeoTiff, GeoTiffError, readGeoTiffInfo } from '../src/io/geotiffRead';
import { openRaster, RASTER_MASK_CACHE_BYTES, RASTER_WINDOW_MAX_BYTES, type OpenRaster } from '../src/io/rasterWindow';
import { drawWindow, drawWindows, tiledImageInfo } from '../src/io/rasterDisplay';
import { writeGeoTiff } from '../src/terrain/export/demGeoTiff';
import { rangeServer, tiledTiff, type TiledTiffSpec } from './helpers/tiledTiff';

const value = (x: number, y: number): number => (x * 7 + y * 13) % 251;
const spec: TiledTiffSpec = { width: 100, height: 70, tile: 32, value, transform: [2, 0.5, 500, 0.25, -2, 900], epsg: 32612 };

/** A source over `bytes` that lists the ranges read. */
function recorded(bytes: Uint8Array): { source: RangeSource; reads: Array<[number, number]>; closed: () => number } {
  const inner = new ArrayBufferRangeSource(bytes.slice().buffer, 'test.tif');
  const reads: Array<[number, number]> = [];
  let closed = 0;
  return {
    reads,
    closed: () => closed,
    source: {
      id: () => 'test.tif',
      kind: () => inner.kind(),
      size: () => inner.size(),
      readRange: (o, l, s) => {
        reads.push([o, l]);
        return inner.readRange(o, l, s);
      },
      close: async () => { closed++; },
    } as RangeSource,
  };
}

describe('openRaster', () => {
  it('reads the directories once and returns frozen metadata and a session identifier', async () => {
    const t = tiledTiff({ ...spec, overviews: [2] });
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source);
    const opened = a.reads.length;
    expect(a.reads.every(([o]) => o < t.imageTiles[0]!)).toBe(true);
    await raster.readRasterWindow({ ifd: 0, col: 0, row: 0, width: 10, height: 10 });
    expect(a.reads.slice(opened)).toEqual([[t.imageTiles[0], t.tileBytes]]);
    const m = raster.metadata;
    expect(m).toMatchObject({ width: 100, height: 70, sampleType: 'uint8', bytesPerSample: 1, lossless: true, alphaBand: null, tiled: true });
    expect(m.images.map((i) => [i.ifd, i.width, i.height, i.blockWidth, i.blockHeight])).toEqual([[0, 100, 70, 32, 32], [1, 50, 35, 32, 32]]);
    expect(Object.isFrozen(m) && Object.isFrozen(m.images) && Object.isFrozen(m.images[0]) && Object.isFrozen(m.transform)).toBe(true);
    expect((await openRaster(recorded(t.bytes).source)).id).not.toBe(raster.id);
  });

  it('fetches the directories of a remote file in few requests when asked to read ahead', async () => {
    const t = tiledTiff(spec);
    const reads: Array<[number, number]> = [];
    const http = new HttpRangeSource('https://example.org/a.tif', { fetchImpl: rangeServer(() => t.bytes, { reads }) });
    await openRaster(http, undefined, { metadataReadBytes: 65536 });
    expect(reads.length).toBeLessThanOrEqual(2);
  });

  it('stops at an aborted signal', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(openRaster(recorded(tiledTiff(spec).bytes).source, stop.signal)).rejects.toThrow();
  });
});

describe('readRasterWindow', () => {
  it('returns exactly the rectangle asked for, across tiles and at the clipped edge', async () => {
    const raster = await openRaster(recorded(tiledTiff(spec).bytes).source);
    for (const [col, row, width, height] of [[0, 0, 100, 70], [31, 31, 2, 2], [60, 40, 40, 30], [99, 69, 1, 1], [5, 0, 1, 70]] as const) {
      const w = await raster.readRasterWindow({ ifd: 0, col, row, width, height });
      expect([w.col, w.row, w.width, w.height]).toEqual([col, row, width, height]);
      expect(w.samples[0]).toBeInstanceOf(Uint8Array);
      expect(Array.from(w.samples[0]!)).toEqual(Array.from({ length: width * height }, (_, i) => value(col + (i % width), row + Math.floor(i / width))));
      // Pixel corners: the window's own origin through the image transform.
      expect(w.transform).toEqual({ a: 2, b: 0.5, c: 500 + 2 * col + 0.5 * row, d: 0.25, e: -2, f: 900 + 0.25 * col - 2 * row });
      expect(w.valid.every((x) => x === 1)).toBe(true);
      expect(w.absent).toBeNull();
    }
  });

  it('scales the transform of an overview by its own ratio on each axis', async () => {
    const raster = await openRaster(recorded(tiledTiff({ ...spec, width: 101, height: 70, overviews: [2] }).bytes).source);
    const w = await raster.readRasterWindow({ ifd: 1, col: 10, row: 5, width: 4, height: 4 });
    const [sx, sy] = [101 / 51, 2];
    expect(w.transform!.a).toBeCloseTo(2 * sx, 12);
    expect(w.transform!.e).toBeCloseTo(-2 * sy, 12);
    expect(w.transform!.c).toBeCloseTo(500 + 2 * sx * 10 + 0.5 * sy * 5, 9);
  });

  it('reads only the tiles the window meets, and each mask tile once', async () => {
    const visible = (x: number, y: number): boolean => (x + y) % 5 !== 0;
    const t = tiledTiff({ ...spec, visible });
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source);
    a.reads.length = 0;
    const w = await raster.readRasterWindow({ ifd: 0, col: 30, row: 30, width: 4, height: 1 });
    expect(a.reads.sort((p, q) => p[0] - q[0])).toEqual([
      [t.imageTiles[0], t.tileBytes], [t.imageTiles[1], t.tileBytes],
      [t.maskTiles[0], t.maskTileBytes], [t.maskTiles[1], t.maskTileBytes],
    ]);
    expect(Array.from(w.valid)).toEqual([30, 31, 32, 33].map((x) => (visible(x, 30) ? 1 : 0)));
    a.reads.length = 0;
    await raster.readRasterWindow({ ifd: 0, col: 30, row: 31, width: 4, height: 1 });
    expect(a.reads).toHaveLength(2);
  });

  it('reads the rows asked for from the one strip of an exported elevation grid, and compares NoData as stored', async () => {
    const [cols, rows] = [50, 40];
    const values = Float32Array.from({ length: cols * rows }, (_, i) => (i === 0 ? 0 : 100 + i / 8));
    const coverage = new Uint8Array(cols * rows).fill(1);
    coverage[21 * cols + 3] = 0;
    // The writer stores rows from the north; its input starts at the south.
    const bytes = writeGeoTiff({ values, coverage, cols, rows, cellSize: 1, xllCorner: 500000, yllCorner: 4000000, epsg: 32613, band: 'float32' } as never);
    const a = recorded(bytes);
    const raster = await openRaster(a.source);
    expect(raster.metadata).toMatchObject({ sampleType: 'float32', tiled: false });
    a.reads.length = 0;
    const w = await raster.readRasterWindow({ ifd: 0, col: 2, row: 17, width: 5, height: 3 });
    expect(a.reads.map(([, n]) => n)).toEqual([cols * 4 * 3]);
    const all = await raster.readRasterWindow({ ifd: 0, col: 0, row: 0, width: cols, height: rows });
    const flipped = (x: number, y: number): number => (rows - 1 - y) * cols + x;
    for (let y = 0; y < 3; y++) for (let x = 0; x < 5; x++) {
      const k = flipped(2 + x, 17 + y);
      expect(w.valid[y * 5 + x]).toBe(coverage[k]);
      if (coverage[k]) expect(w.samples[0]![y * 5 + x]).toBe(values[k]);
    }
    expect(w.valid.includes(0)).toBe(true);
    // A stored zero is a value.
    expect(all.samples[0]![flipped(0, 0)]).toBe(0);
    expect(all.valid[flipped(0, 0)]).toBe(1);
  });

  it('marks pixels of a block the file leaves out as absent and not valid', async () => {
    const t = tiledTiff(spec);
    const v = new DataView(t.bytes.buffer);
    // Clear the offset and count of tile 1.
    for (let p = 10; p < 10 + v.getUint16(8, true) * 12; p += 12) {
      const tag = v.getUint16(p, true);
      if (tag === 324 || tag === 325) v.setUint32(v.getUint32(p + 8, true) + 4, 0, true);
    }
    const raster = await openRaster(recorded(t.bytes).source);
    const w = await raster.readRasterWindow({ ifd: 0, col: 30, row: 0, width: 4, height: 1 });
    expect(Array.from(w.absent!)).toEqual([0, 0, 1, 1]);
    expect(Array.from(w.valid)).toEqual([1, 1, 0, 0]);
    expect(Array.from(w.samples[0]!)).toEqual([value(30, 0), value(31, 0), 0, 0]);
    expect((await raster.readRasterWindow({ ifd: 0, col: 0, row: 0, width: 4, height: 1 })).absent).toBeNull();
  });

  it('leaves the alpha band out of the NoData test, as the drawn pixels do', async () => {
    const t = tiledTiff({ ...spec, value: (x, y) => (y < 30 ? 0 : 1 + ((x + y) % 200)), alpha: (x) => (x < 90 ? 255 : 0), noData: 0 });
    const raster = await openRaster(recorded(t.bytes).source);
    expect(raster.metadata.alphaBand).toBe(1);
    const all = { ifd: 0, col: 0, row: 0, width: 100, height: 70 };
    const want = Array.from({ length: 7000 }, (_, i) => (Math.floor(i / 100) >= 30 && i % 100 < 90 ? 1 : 0));
    for (const bands of [undefined, [0, 1], [1, 0], [0]]) expect(Array.from((await raster.readRasterWindow({ ...all, ...(bands ? { bands } : {}) })).valid)).toEqual(want);
    const drawn = await drawWindow(raster, all, null);
    expect(Array.from({ length: 7000 }, (_, i) => (drawn.rgba[i * 4 + 3] ? 1 : 0))).toEqual(want);
    // The alpha band alone holds a value wherever it is not transparent.
    expect(Array.from((await raster.readRasterWindow({ ...all, bands: [1] })).valid)).toEqual(Array.from({ length: 7000 }, (_, i) => (i % 100 < 90 ? 1 : 0)));
  });

  it('refuses a window outside the image, a fractional one, an unknown image and unknown bands', async () => {
    const a = recorded(tiledTiff(spec).bytes);
    const raster = await openRaster(a.source);
    a.reads.length = 0;
    const base = { ifd: 0, col: 0, row: 0, width: 10, height: 10 };
    for (const bad of [{ col: -1 }, { col: 91 }, { row: 61 }, { width: 0 }, { height: 71 }, { col: 0.5 }, { width: Number.NaN }, { col: Number.MAX_SAFE_INTEGER }]) {
      await expect(raster.readRasterWindow({ ...base, ...bad })).rejects.toThrow('The window lies outside the image.');
    }
    await expect(raster.readRasterWindow({ ...base, ifd: 4 })).rejects.toThrow('no image in directory 4');
    for (const bands of [[], [1], [0, 0], [-1]]) await expect(raster.readRasterWindow({ ...base, bands })).rejects.toThrow('bands');
    expect(a.reads).toEqual([]);
  });

  it('refuses a window over the sample limit before reading', async () => {
    const t = tiledTiff({ ...spec, width: 40, height: 40 });
    const v = new DataView(t.bytes.buffer);
    // Declare a very large image over the same table.
    for (let p = 10; p < 10 + v.getUint16(8, true) * 12; p += 12) if ([256, 257].includes(v.getUint16(p, true))) v.setUint32(p + 8, 40000, true);
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source);
    a.reads.length = 0;
    await expect(raster.readRasterWindow({ ifd: 0, col: 0, row: 0, width: 40000, height: 40000 })).rejects.toThrow(`${RASTER_WINDOW_MAX_BYTES / 1048576} MiB`);
    await expect(raster.readRasterWindow({ ifd: 0, col: 39000, row: 39000, width: 1, height: 1 })).rejects.toThrow('block table is shorter');
    expect(a.reads).toEqual([]);
  });

  it('fails on a short read', async () => {
    const t = tiledTiff(spec);
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source);
    (a.source as { readRange: unknown }).readRange = async (_o: number, l: number) => new ArrayBuffer(l - 1);
    await expect(raster.readRasterWindow({ ifd: 0, col: 0, row: 0, width: 1, height: 1 })).rejects.toThrow('ended before all the data');
  });

  it('refuses a block that lies past the end of the file', async () => {
    const t = tiledTiff(spec);
    const raster = await openRaster(recorded(t.bytes.slice(0, t.bytes.length - 1)).source);
    await expect(raster.readRasterWindow({ ifd: 0, col: 99, row: 69, width: 1, height: 1 })).rejects.toThrow('past its end');
    await expect(raster.readRasterWindow({ ifd: 0, col: 0, row: 0, width: 1, height: 1 })).resolves.toBeTruthy();
  });

  it('stops a read on abort and on close, closes its source once, and refuses later reads', async () => {
    const t = tiledTiff(spec);
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source);
    const inner = a.source.readRange;
    let release: () => void = () => undefined;
    (a.source as { readRange: unknown }).readRange = async (o: number, l: number, s?: AbortSignal) => {
      await new Promise<void>((r) => { release = r; });
      return inner(o, l, s);
    };
    const all = { ifd: 0, col: 0, row: 0, width: 100, height: 70 };
    const stop = new AbortController();
    const first = raster.readRasterWindow(all, stop.signal);
    stop.abort();
    release();
    await expect(first).rejects.toThrow();
    const second = raster.readRasterWindow(all);
    const closing = raster.close();
    release();
    await expect(second).rejects.toThrow();
    await closing;
    await raster.close();
    expect(a.closed()).toBe(1);
    await expect(raster.readRasterWindow(all)).rejects.toBeInstanceOf(GeoTiffError);
  });
});

describe('drawWindow', () => {
  it('draws the same pixels as the whole image with the same stretch', async () => {
    const t = tiledTiff({ ...spec, bits: 16, value: (x, y) => 1000 + x * 40 + y * 3, visible: (x, y) => x % 9 !== 4 || y % 7 !== 2 });
    const blob = new Blob([t.bytes]);
    const whole = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
    const raster = await openRaster(recorded(t.bytes).source);
    const [col, row, width, height] = [20, 25, 50, 33];
    const { rgba, stretch } = await drawWindow(raster, { ifd: 0, col, row, width, height }, whole.stretch!);
    expect(stretch).toEqual(whole.stretch);
    for (let y = 0; y < height; y++) {
      const at = ((row + y) * whole.width + col) * 4;
      expect(rgba.subarray(y * width * 4, (y + 1) * width * 4)).toEqual(whole.rgba.subarray(at, at + width * 4));
    }
    // Without a stretch to use, the window gives its own.
    expect((await drawWindow(raster, { ifd: 0, col, row, width, height }, null)).stretch).not.toEqual(whole.stretch);
  });
});

describe('windows for drawing', () => {
  const infoOf = (block: readonly [number, number], side: readonly [number, number], tiled = true) => {
    const image = { ifd: 0, width: side[0], height: side[1], tiled, blockWidth: block[0], blockHeight: block[1], blockBytes: block[0] * block[1], largestStoredBlock: 100, compression: 5, maskBlockBytes: 0 };
    return tiledImageInfo({ metadata: { width: side[0], height: side[1], transform: null, crs: null, samplesPerPixel: 1, bytesPerSample: 1, sampleType: 'uint8', maskCacheBytes: 0, images: [image] } } as unknown as OpenRaster, true).levels[0];
  };

  it.each([
    ['small tiles joined', [64, 64], [9000, 9000], [256, 256], [256, 256], 16],
    ['tiles as they are', [512, 256], [9000, 9000], [512, 256], [512, 256], 1],
    ['large tiles in equal parts', [4096, 1024], [9000, 9000], [512, 512], [4096, 1024], 1],
    ['a tile of an uneven size', [1040, 1040], [9000, 9000], [260, 260], [1040, 1040], 1],
    ['a tile no equal parts fit', [601, 601], [9000, 9000], [512, 512], [601, 601], 4],
    ['a tile larger than the image', [4096, 4096], [700, 300], [512, 300], [700, 300], 1],
    ['wide strips', [20000, 17], [20000, 9000], [512, 272], [20000, 272], 16],
    ['one strip', [3000, 2000], [3000, 2000], [512, 512], [3000, 2000], 1],
  ] as const)('cuts %s', (_name, block, side, window, group, blocks) => {
    expect(infoOf(block, side)).toMatchObject({ tileWidth: window[0], tileHeight: window[1], groupWidth: group[0], groupHeight: group[1], groupBlocks: blocks });
  });

  it('leaves out an image with a block over 64 MiB', () => {
    expect(infoOf([9000, 9000], [9000, 9000], false)).toBeUndefined();
  });

  it('draws windows of one tile from one read, with one stretch for all of them', async () => {
    const t = tiledTiff({ width: 700, height: 700, tile: 1024, bits: 16, value: (x, y) => 500 + x * 20 + y, visible: (x, y) => (x + y) % 7 !== 0 });
    const a = recorded(t.bytes);
    const raster = await openRaster(a.source);
    a.reads.length = 0;
    const windows = [[0, 0], [512, 0], [0, 512], [512, 512]].map(([col, row]) => ({ ifd: 0, col: col!, row: row!, width: col ? 188 : 512, height: row ? 188 : 512 }));
    const drawn = await drawWindows(raster, windows, null);
    expect(a.reads.map(([o]) => o)).toEqual([t.imageTiles[0], t.maskTiles[0]]);
    expect(drawn[0]!.stretch).not.toBeNull();
    for (const [i, w] of windows.entries()) {
      const alone = await drawWindow(raster, w, drawn[0]!.stretch);
      expect(drawn[i]).toEqual(alone);
    }
  });

  it('draws the windows of a wide single strip as the whole image shows them', async () => {
    const [cols, rows] = [1100, 700];
    const values = Float32Array.from({ length: cols * rows }, (_, i) => (i * 7919) % 1000);
    const bytes = writeGeoTiff({ values, coverage: new Uint8Array(cols * rows).fill(1), cols, rows, cellSize: 1, xllCorner: 500000, yllCorner: 4000000, epsg: 32613, band: 'float32' } as never);
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
    const whole = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
    const raster = await openRaster(recorded(bytes).source);
    const l = tiledImageInfo(raster, true).levels[0]!;
    const windows = [];
    for (let row = 0; row < rows; row += l.tileHeight) for (let col = 0; col < cols; col += l.tileWidth) windows.push({ ifd: 0, col, row, width: Math.min(l.tileWidth, cols - col), height: Math.min(l.tileHeight, rows - row) });
    expect(windows).toHaveLength(6);
    const drawn = await drawWindows(raster, windows, whole.stretch!);
    for (const [i, w] of windows.entries()) {
      for (let y = 0; y < w.height; y++) {
        const at = ((w.row + y) * cols + w.col) * 4;
        expect(Buffer.compare(Buffer.from(drawn[i]!.rgba.subarray(y * w.width * 4, (y + 1) * w.width * 4)), Buffer.from(whole.rgba.subarray(at, at + w.width * 4)))).toBe(0);
      }
    }
  });

  it('names the mask bytes kept between reads, up to 4 MiB', async () => {
    const visible = (x: number): boolean => x > 3;
    const t = tiledTiff({ ...spec, visible, overviews: [2] });
    // 4 x 3 mask tiles of the full image and 2 x 2 of its overview.
    expect((await openRaster(recorded(t.bytes).source)).metadata.maskCacheBytes).toBe(16 * t.maskTileBytes);
    expect((await openRaster(recorded(tiledTiff(spec).bytes).source)).metadata.maskCacheBytes).toBe(0);
    const big = tiledTiff({ width: 8192, height: 6144, tile: 2048, value: () => 1, visible });
    expect((await openRaster(recorded(big.bytes).source)).metadata.maskCacheBytes).toBe(RASTER_MASK_CACHE_BYTES);
  });
});
