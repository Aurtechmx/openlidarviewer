/**
 * imageTileMemory.test.ts: the memory a window read really holds, against the
 * bytes the scheduler reserves for it. Every allocation of 64 KiB or more is
 * followed by full collections and a count of the array buffers still alive.
 * Textures and the picture decoder's own memory are outside this count.
 */
import { describe, it, expect } from 'vitest';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { deflateSync } from 'node:zlib';
import { drawWindows, tiledImageInfo } from '../src/io/rasterDisplay';
import { windowPeakBytes } from '../src/io/imageTileProtocol';
import { openRaster } from '../src/io/rasterWindow';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { plainTiff } from './helpers/plainTiff';
import { tiledTiff, type TiledTiffSpec } from './helpers/tiledTiff';

setFlagsFromString('--expose_gc');
const collect = runInNewContext('gc') as () => void;
const LARGE = 64 * 1024;
const KINDS = ['Uint8Array', 'Uint8ClampedArray', 'Uint16Array', 'Int16Array', 'Int32Array', 'Uint32Array', 'Float32Array'] as const;

/** Run `work` and return its result with the most array buffer bytes alive at once beyond those before it. */
async function measured<T>(work: () => Promise<T>): Promise<{ value: T; peak: number }> {
  const alive = (): number => {
    // Dead buffers are freed on another thread, so one collection can still count them.
    let bytes = Infinity;
    for (let same = 0; same < 2;) {
      collect();
      const { arrayBuffers } = process.memoryUsage();
      same = arrayBuffers < bytes ? 0 : same + 1;
      bytes = arrayBuffers;
    }
    return bytes;
  };
  const before = alive();
  let peak = 0;
  const global = globalThis as unknown as Record<string, new (...a: never[]) => ArrayBufferView>;
  const real = KINDS.map((k) => global[k]!);
  KINDS.forEach((k, i) => {
    const watched: (typeof real)[number] = new Proxy(real[i]!, {
      construct(target, args, by) {
        const made = Reflect.construct(target, args, by === watched ? target : by) as ArrayBufferView;
        if (typeof args[0] === 'number' && made.byteLength >= LARGE) peak = Math.max(peak, alive() - before);
        return made;
      },
    });
    global[k] = watched;
  });
  try {
    const value = await work();
    return { value, peak: Math.max(peak, alive() - before) };
  } finally {
    KINDS.forEach((k, i) => { global[k] = real[i]!; });
  }
}

describe('the memory of a read', () => {
  const noise = (x: number, y: number): number => (Math.imul(x * 73856093, 1) ^ Math.imul(y * 19349663, 1)) & 255;
  const cases: Array<[string, TiledTiffSpec, number]> = [
    ['one window of an uncompressed tile', { width: 512, height: 512, tile: 512, value: noise }, 1],
    ['four windows of an uncompressed tile', { width: 1024, height: 1024, tile: 1024, value: noise }, 4],
    ['one window of a Deflate tile with a mask', { width: 1024, height: 1024, tile: 1024, value: noise, visible: (x) => x > 9, deflate: true }, 1],
    ['four windows of a 16-bit Deflate tile with alpha and a mask', { width: 1024, height: 1024, tile: 1024, bits: 16, value: (x, y) => noise(x, y) * 200, alpha: () => 65535, visible: (x) => x > 9, deflate: true }, 4],
  ];

  it.each(cases)('stays within the bytes reserved for %s', async (_name, spec, count) => {
    const raster = await openRaster(new ArrayBufferRangeSource(tiledTiff(spec).bytes.buffer, 'a.tif'));
    const info = tiledImageInfo(raster, true);
    const side = Math.min(512, spec.width);
    const windows = [[0, 0], [side, 0], [0, side], [side, side]].slice(0, count).map(([col, row]) => ({ ifd: 0, col: col!, row: row!, width: side, height: side }));
    const reserved = windowPeakBytes(info, info.levels[0]!, windows);
    const { value, peak } = await measured(() => drawWindows(raster, windows, null));
    expect(value).toHaveLength(count);
    expect(peak).toBeLessThanOrEqual(reserved);
    expect(peak).toBeGreaterThan(reserved / 3);
    await raster.close();
  });

  it.each([1, 3])('stays within the bytes reserved for %i windows of strips fetched together', async (count) => {
    const { bytes } = plainTiff({
      width: 24_000, height: 64, block: { rows: 1 }, spp: 3, photometric: 2, compression: 8,
      blocks: Array.from({ length: 64 }, (_, y) => deflateSync(Uint8Array.from({ length: 24_000 * 3 }, (_v, x) => noise(x, y)))),
      maskBlocks: Array.from({ length: 64 }, () => new Uint8Array(3000).fill(0x7f)),
    });
    const raster = await openRaster(new ArrayBufferRangeSource(bytes.buffer, 'a.tif'), undefined, { joinReads: true });
    const info = tiledImageInfo(raster, true);
    const windows = Array.from({ length: count }, (_, i) => ({ ifd: 0, col: i * 512, row: 0, width: 512, height: 64 }));
    const reserved = windowPeakBytes(info, info.levels[0]!, windows);
    const { peak } = await measured(() => drawWindows(raster, windows, null));
    expect(peak).toBeLessThanOrEqual(reserved);
    expect(peak).toBeGreaterThan(reserved / 5);
    await raster.close();
  });

  it('stays within the bytes reserved for a window of an overview with the tiles of the full mask fetched together', async () => {
    const { bytes } = tiledTiff({ width: 4096, height: 4096, tile: 256, value: () => 9, visible: (x) => x > 9, overviews: [16], maskOverviews: false });
    const raster = await openRaster(new ArrayBufferRangeSource(bytes.buffer, 'a.tif'), undefined, { joinReads: true });
    const info = tiledImageInfo(raster, true);
    const level = info.levels[1]!;
    const windows = [{ ifd: level.ifd, col: 0, row: 0, width: 256, height: 256 }];
    // The mask tiles kept for later windows are counted apart.
    const reserved = windowPeakBytes(info, level, windows) + info.keptBytes;
    const { peak } = await measured(() => drawWindows(raster, windows, null));
    expect(peak).toBeLessThanOrEqual(reserved);
    expect(peak).toBeGreaterThan(reserved / 3);
    await raster.close();
  });
});
