/**
 * imageTileScheduler.test.ts: large images drawn in windows. The reader, the
 * worker's message host, its client and the scheduler run together over real
 * GeoTIFF bytes; only the scene is a recorder.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { ImageTileWorkerClient } from '../src/io/imageTileWorkerClient';
import { residentBytes, type TileMessage, type TileSource, type TileWindow } from '../src/io/imageTileProtocol';
import type { Stretch } from '../src/io/geotiffRead';
import { ImageTileScheduler, TILE_BUDGET_BYTES, type TileLayer, type TileStatus } from '../src/app/imageTileScheduler';
import { tiledImageInfo } from '../src/io/rasterDisplay';
import type { OpenRaster } from '../src/io/rasterWindow';
import { inlineWorker, mapCamera, RecordingSurface, turns, until } from './helpers/imageTileHarness';
import { rangeServer, tiledTiff, type TiledTiff, type TiledTiffSpec } from './helpers/tiledTiff';

const value = (x: number, y: number): number => (x * 7 + y * 13) % 251;
const spec: TiledTiffSpec = { width: 2048, height: 1024, tile: 256, value };
const plain = tiledTiff(spec);
const deep = tiledTiff({ ...spec, bits: 16, value: (x, y) => 1000 + x * 4 + y });

/** The file as a File that lists the ranges read from it. */
function recordedFile(t: TiledTiff): { file: File; reads: Array<[number, number]> } {
  const file = new File([t.bytes], 'big.tif');
  const reads: Array<[number, number]> = [];
  const slice = file.slice.bind(file);
  file.slice = (from = 0, to = file.size) => {
    reads.push([from, to - from]);
    return slice(from, to);
  };
  return { file, reads };
}

interface Rig {
  scheduler: ImageTileScheduler;
  layer: TileLayer;
  surface: RecordingSurface;
  worker: ReturnType<typeof inlineWorker>;
  status: () => TileStatus;
  statuses: TileStatus[];
  events: { changed: number; nothing: number };
  look: (cx: number, cy: number, w: number, h: number, scale?: number) => void;
  settled: () => Promise<void>;
}

const LIMITS = { layers: 4, layerPixels: 32 * 2 ** 20, totalPixels: () => 64 * 2 ** 20, otherPixels: () => 0 };
const open: Rig[] = [];
afterEach(() => {
  for (const r of open.splice(0)) r.layer.close();
});

async function rig(source: TileSource, o: { size?: [number, number]; budgetBytes?: number; layerPixels?: number; fetchImpl?: typeof fetch } = {}): Promise<Rig> {
  const worker = inlineWorker(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {});
  const scheduler = new ImageTileScheduler(() => new ImageTileWorkerClient(() => worker.worker), {
    ...LIMITS,
    ...(o.budgetBytes ? { budgetBytes: o.budgetBytes } : {}),
    ...(o.layerPixels ? { layerPixels: o.layerPixels } : {}),
  });
  const opened = await scheduler.open(source);
  const surface = new RecordingSurface();
  const statuses: TileStatus[] = [];
  const events = { changed: 0, nothing: 0 };
  const layer = scheduler.add(opened.session, opened.info, surface, {
    status: (s) => statuses.push(s),
    changed: () => { events.changed++; layer.close(); },
    nothingToStretch: () => { events.nothing++; },
  });
  const [w, h] = o.size ?? [2048, 1024];
  // One scene unit per pixel, north up.
  layer.place([[0, h], [w, h], [w, 0], [0, 0]], 0);
  const r: Rig = {
    scheduler, layer, surface, worker, statuses, events,
    status: () => statuses.at(-1)!,
    look: (cx, cy, vw, vh, scale) => {
      surface.view = mapCamera(cx, h - cy, vw, vh, scale);
      scheduler.update();
    },
    settled: () => until(() => scheduler.usage().reads === 0 && statuses.length > 0 && r.status().ready + r.status().failed === r.status().wanted),
  };
  open.push(r);
  return r;
}

const imageBlocks = (t: TiledTiff, reads: ReadonlyArray<readonly [number, number]>): number[] => reads.map(([o]) => t.imageTiles.indexOf(o)).filter((k) => k >= 0);
type WindowsMessage = TileMessage & { kind: 'windows' };
const readsAsked = (w: ReturnType<typeof inlineWorker>): WindowsMessage[] => w.sent.filter((m): m is WindowsMessage => m.kind === 'windows');
/** Every window asked for, with the stretch sent along. */
const windowsAsked = (w: ReturnType<typeof inlineWorker>): Array<{ window: TileWindow; stretch: Stretch | null }> => readsAsked(w).flatMap((m) => m.windows.map((window) => ({ window, stretch: m.stretch })));

describe('reading only what is in view', () => {
  it('reads four blocks for a view of 2 x 2 windows, two more after a pan of one window, and none for a pan back', async () => {
    const t = tiledTiff({ ...spec, visible: (x, y) => (x + y) % 11 !== 0 });
    const { file, reads } = recordedFile(t);
    const r = await rig({ file });
    expect(imageBlocks(t, reads)).toEqual([]);
    reads.length = 0;
    r.look(512, 512, 512, 512);
    await r.settled();
    expect(imageBlocks(t, reads).sort((a, b) => a - b)).toEqual([9, 10, 17, 18]);
    expect(reads.map(([o]) => t.maskTiles.indexOf(o)).filter((k) => k >= 0).sort((a, b) => a - b)).toEqual([9, 10, 17, 18]);
    expect(reads).toHaveLength(8);
    reads.length = 0;
    r.look(768, 512, 512, 512);
    await r.settled();
    expect(imageBlocks(t, reads).sort((a, b) => a - b)).toEqual([11, 19]);
    reads.length = 0;
    r.look(512, 512, 512, 512);
    await r.settled();
    expect(reads).toEqual([]);
    expect(r.surface.shown.size).toBe(6);
  });

  it('draws the pixels of the file at their place in it, the same from HTTP ranges as from a local file', async () => {
    const t = tiledTiff({ ...spec, visible: (x, y) => (x + y) % 11 !== 0 });
    const local = await rig({ file: new File([t.bytes], 'a.tif') });
    const remote = await rig({ url: 'https://example.org/a.tif' }, { fetchImpl: rangeServer(() => t.bytes, { etag: () => '"1"' }) });
    for (const r of [local, remote]) {
      r.look(1800, 200, 700, 500);
      await r.settled();
    }
    expect([...remote.surface.held.keys()].sort()).toEqual([...local.surface.held.keys()].sort());
    for (const [key, d] of local.surface.held) {
      expect(remote.surface.held.get(key)!.rgba).toEqual(d.rgba);
      const [col, row] = [Math.round(d.span.u0 * 2048), Math.round(d.span.v0 * 1024)];
      for (const [x, y] of [[0, 0], [d.width - 1, 0], [17, 200], [d.width - 1, d.height - 1]] as const) {
        const v = value(col + x, row + y);
        expect(Array.from(d.rgba.subarray((y * d.width + x) * 4, (y * d.width + x) * 4 + 4))).toEqual([v, v, v, (col + x + row + y) % 11 !== 0 ? 255 : 0]);
      }
    }
  });

  it('runs at most two reads at once, for all layers together', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') });
    let most = 0;
    r.surface.onPresent = () => { most = Math.max(most, r.scheduler.usage().reads); };
    r.worker.hold();
    r.look(1024, 512, 2048, 1024);
    await turns();
    expect(windowsAsked(r.worker)).toHaveLength(2);
    r.worker.release();
    await r.settled();
    expect(most).toBeLessThanOrEqual(2);
    expect(r.surface.held.size).toBe(32);
  });

  it('reads a large tile once for all its windows in view, and draws them at their place', async () => {
    const big: TiledTiffSpec = { width: 4500, height: 4096, tile: 2048, value };
    const t = tiledTiff(big);
    const { file, reads } = recordedFile(t);
    const r = await rig({ file }, { size: [4500, 4096] });
    reads.length = 0;
    r.look(2048, 2048, 1600, 1000);
    await r.settled();
    // Four tiles meet in the middle of this view.
    expect(imageBlocks(t, reads).sort((a, b) => a - b)).toEqual([0, 1, 3, 4]);
    expect(readsAsked(r.worker)).toHaveLength(4);
    expect(r.surface.shown.size).toBe(8);
    for (const d of r.surface.held.values()) {
      expect([d.width, d.height]).toEqual([512, 512]);
      const [col, row] = [Math.round(d.span.u0 * 4500), Math.round(d.span.v0 * 4096)];
      for (const [x, y] of [[0, 0], [511, 0], [100, 300], [511, 511]] as const) expect(d.rgba[(y * 512 + x) * 4]).toBe(value(col + x, row + y));
    }
    expect(r.scheduler.usage().bytes).toBe(r.surface.bytes());
  });

  it('keeps reading windows together while one of them is in view, and stops when none is', async () => {
    const r = await rig({ file: new File([tiledTiff({ width: 4096, height: 2048, tile: 2048, value }).bytes], 'a.tif') }, { size: [4096, 2048] });
    r.worker.hold();
    r.look(1024, 1024, 1000, 1000);
    await turns();
    expect(readsAsked(r.worker).map((m) => m.windows.length)).toEqual([4]);
    r.look(1536, 1024, 1000, 1000);
    await turns();
    expect(r.worker.sent.some((m) => m.kind === 'cancel')).toBe(false);
    r.look(3500, 1024, 100, 100);
    await turns();
    expect(r.worker.sent.some((m) => m.kind === 'cancel')).toBe(true);
    r.worker.release();
    await r.settled();
    expect([...r.surface.held.keys()].every((k) => /^0\/6\//.test(k))).toBe(true);
  });

  it('asks for each window once while the camera moves', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') });
    for (let i = 0; i < 12; i++) {
      r.look(512 + i, 512, 512, 512);
      await turns(1);
    }
    await r.settled();
    const asked = windowsAsked(r.worker).map((m) => JSON.stringify(m.window));
    expect(new Set(asked).size).toBe(asked.length);
  });
});

describe('memory', () => {
  it('stays within its budget over a long pan, releases the windows wanted longest ago, and counts what is held', async () => {
    const budgetBytes = 8 * 2 ** 20;
    const r = await rig({ file: new File([plain.bytes], 'a.tif') }, { budgetBytes });
    for (let x = 256; x <= 1792; x += 256) {
      r.look(x, 512, 512, 512);
      await r.settled();
      expect(r.scheduler.usage().bytes).toBe(r.surface.bytes());
    }
    expect(r.scheduler.usage().peakBytes).toBeLessThanOrEqual(budgetBytes);
    expect(r.scheduler.usage().peakBytes).toBeGreaterThan(budgetBytes / 2);
    expect(r.surface.held.size).toBeLessThan(32);
    expect(r.surface.held.has('0/7/1/0')).toBe(true);
    expect(r.surface.held.has('0/0/1/0')).toBe(false);
    expect(TILE_BUDGET_BYTES).toBe(128 * 2 ** 20);
  });

  it('draws a coarser version when the wanted one does not fit, and says so when none does', async () => {
    const t = tiledTiff({ ...spec, overviews: [2] });
    const one = residentBytes(256, 256);
    // Room for the 8 windows at half size and a read, not for the 32 at full size.
    const r = await rig({ file: new File([t.bytes], 'a.tif') }, { budgetBytes: one * 10 });
    r.look(1024, 512, 2048, 1024);
    await r.settled();
    expect(r.status().level!.width).toBe(1024);
    expect(r.surface.held.size).toBe(8);
    const small = await rig({ file: new File([plain.bytes], 'b.tif') }, { budgetBytes: one * 10 });
    small.look(1024, 512, 2048, 1024);
    expect(small.status()).toMatchObject({ problem: 'detail', wanted: 0 });
    expect(small.surface.held.size).toBe(0);
    small.look(512, 512, 512, 512);
    await small.settled();
    expect(small.status()).toMatchObject({ problem: null, ready: 4 });
  });

  it('leaves no part of the last view on screen when no version fits the next one', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') }, { budgetBytes: residentBytes(256, 256) * 10 });
    r.look(512, 512, 512, 512);
    await r.settled();
    expect(r.surface.shown.size).toBe(4);
    r.look(1024, 512, 2048, 1024);
    expect(r.status().problem).toBe('detail');
    expect(r.surface.shown.size).toBe(0);
    const reads = r.worker.sent.length;
    r.look(512, 512, 512, 512);
    await r.settled();
    expect(r.surface.shown.size).toBe(4);
    expect(r.worker.sent).toHaveLength(reads);
  });

  it.each([1, 2, 3, 4])('draws %i layers of tiles of 4096 pixels within the budget, at every zoom and over a corner of four tiles', async (count) => {
    // Three bands stored with Deflate at half size: 48 MiB for a decoded tile. No pixel is read here.
    const [side, tile] = [16384, 4096];
    const image = (ifd: number, s: number) => ({ ifd, width: s, height: s, tiled: true, blockWidth: tile, blockHeight: tile, blockBytes: tile * tile * 3, largestStoredBlock: (tile * tile * 3) / 2, compression: 8, maskBlockBytes: 0 });
    const metadata = { width: side, height: side, transform: null, crs: null, samplesPerPixel: 3, bytesPerSample: 1, sampleType: 'uint8', maskCacheBytes: 0, images: [1, 2, 4, 8, 16].map((s, i) => image(i, side / s)) };
    const info = tiledImageInfo({ metadata } as unknown as OpenRaster, true);
    const scheduler = new ImageTileScheduler(() => ({
      failed: false,
      open: async () => info,
      windows: async (_session: string, windows: readonly TileWindow[]) => windows.map((w) => ({ rgba: new Uint8ClampedArray(w.width * w.height * 4), stretch: null })),
      stretch: async () => null,
      close: () => undefined,
      dispose: () => undefined,
    }), LIMITS);
    const layers: Array<{ layer: TileLayer; surface: RecordingSurface; status: () => TileStatus }> = [];
    for (let i = 0; i < count; i++) {
      const opened = await scheduler.open({ url: 'https://example.org/a.tif' });
      const surface = new RecordingSurface();
      let last: TileStatus | null = null;
      const layer = scheduler.add(opened.session, opened.info, surface, { status: (s) => { last = s; }, changed: () => undefined, nothingToStretch: () => undefined });
      layer.place([[0, side], [side, side], [side, 0], [0, 0]], 0);
      layers.push({ layer, surface, status: () => last! });
    }
    for (const centre of [side / 2, side / 2 + tile / 2]) {
      for (const across of [side, 6000, 1600, 400, 16]) {
        for (const l of layers) l.surface.view = mapCamera(centre, side - centre, across, across / 1.6, 1600 / across);
        scheduler.update();
        await until(() => scheduler.usage().reads === 0);
        for (const l of layers) {
          const s = l.status();
          expect(s).toMatchObject({ problem: null, ready: s.wanted, failed: 0 });
          expect(l.surface.shown.size).toBeGreaterThanOrEqual(s.wanted);
          const wanted = 2 ** Math.max(0, Math.floor(Math.log2(across / 1600)));
          expect(side / s.level!.width).toBeLessThanOrEqual(wanted * (count > 2 ? 4 : 2));
          if (across <= 400) expect(s.level!.width).toBe(side);
        }
      }
    }
    expect(scheduler.usage().peakBytes).toBeLessThanOrEqual(TILE_BUDGET_BYTES);
    for (const l of layers) l.layer.close();
    expect(scheduler.usage().bytes).toBe(0);
  });

  it('finds room for the first stretch of an image beside layers that fill their share', async () => {
    const image = (ifd: number, side: number, tile: number, bytes: number) => ({ ifd, width: side, height: side, tiled: true, blockWidth: tile, blockHeight: tile, blockBytes: tile * tile * bytes, largestStoredBlock: 2 ** 19, compression: 8, maskBlockBytes: 0 });
    const infoOf = (bytesPerSample: number, sampleType: string, images: Array<ReturnType<typeof image>>) =>
      tiledImageInfo({ metadata: { width: images[0]!.width, height: images[0]!.height, transform: null, crs: null, samplesPerPixel: 3, bytesPerSample, sampleType, maskCacheBytes: 0, images } } as unknown as OpenRaster, true);
    const plainImage = infoOf(1, 'uint8', [image(0, 8192, 512, 3), image(1, 4096, 512, 3), image(2, 2048, 512, 3), image(3, 1024, 512, 3)]);
    // The first stretch comes from the full image, whose one tile takes 48 MiB; the view needs its overview in small tiles.
    const deepImage = infoOf(4, 'float32', [image(0, 700, 2048, 12), image(1, 350, 128, 12)]);
    let info = plainImage;
    const scheduler = new ImageTileScheduler(() => ({
      failed: false,
      open: async () => info,
      windows: async (_session: string, windows: readonly TileWindow[]) => windows.map((w) => ({ rgba: new Uint8ClampedArray(w.width * w.height * 4), stretch: null })),
      stretch: async () => ({ low: 1, high: 2 }),
      close: () => undefined,
      dispose: () => undefined,
    }), LIMITS);
    const layers: Array<{ layer: TileLayer; surface: RecordingSurface; status: () => TileStatus }> = [];
    const add = async (side: number): Promise<void> => {
      const opened = await scheduler.open({ url: 'https://example.org/a.tif' });
      const surface = new RecordingSurface();
      let last: TileStatus | null = null;
      const layer = scheduler.add(opened.session, opened.info, surface, { status: (s) => { last = s; }, changed: () => undefined, nothingToStretch: () => undefined });
      layer.place([[0, side], [side, side], [side, 0], [0, 0]], 0);
      layers.push({ layer, surface, status: () => last! });
    };
    for (let i = 0; i < 3; i++) {
      await add(8192);
      layers[i]!.surface.view = mapCamera(1024, 768, 2048, 1536);
    }
    scheduler.update();
    await until(() => scheduler.usage().reads === 0);
    info = deepImage;
    await add(700);
    layers[3]!.surface.view = mapCamera(350, 350, 700, 700, 0.5);
    scheduler.update();
    await until(() => scheduler.usage().reads === 0);
    for (const l of layers) expect(l.status()).toMatchObject({ problem: null, ready: l.status().wanted });
    expect(layers[3]!.status()).toMatchObject({ stretch: { low: 1, high: 2 }, wanted: 4 });
    // With the stretch read, its room goes to the windows again.
    scheduler.update();
    await until(() => scheduler.usage().reads === 0);
    expect(layers[0]!.status()).toMatchObject({ level: { ifd: 0 }, wanted: 12, ready: 12 });
    expect(scheduler.usage().peakBytes).toBeLessThanOrEqual(TILE_BUDGET_BYTES);
    for (const l of layers) l.layer.close();
  });

  it('counts the mask blocks the worker keeps from the first read until the image is closed', async () => {
    const t = tiledTiff({ ...spec, visible: (x) => x > 40 });
    const kept = 32 * t.maskTileBytes;
    const budgetBytes = kept + residentBytes(256, 256) * 8;
    const r = await rig({ file: new File([t.bytes], 'a.tif') }, { budgetBytes });
    expect(r.scheduler.usage().bytes).toBe(0);
    for (const x of [512, 1024, 1536]) {
      r.look(x, 512, 512, 512);
      await r.settled();
      expect(r.scheduler.usage().bytes).toBe(r.surface.bytes() + kept);
    }
    expect(r.scheduler.usage().peakBytes).toBeLessThanOrEqual(budgetBytes);
    r.layer.close();
    expect(r.scheduler.usage().bytes).toBe(0);
  });

  it('refuses an image when four of its windows and a read do not fit the budget', async () => {
    const scheduler = new ImageTileScheduler(() => new ImageTileWorkerClient(() => inlineWorker().worker), { ...LIMITS, budgetBytes: residentBytes(256, 256) * 4 });
    await expect(scheduler.open({ file: new File([plain.bytes], 'a.tif') })).rejects.toMatchObject({ code: 'file', message: expect.stringContaining('Store it in tiles of 256 or 512 pixels') });
  });

  it('keeps to the pixel cap of a layer', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') }, { layerPixels: 5 * 65536 });
    for (const x of [512, 1024, 1536]) {
      r.look(x, 512, 512, 512);
      await r.settled();
      expect(r.layer.pixels()).toBeLessThanOrEqual(5 * 65536);
    }
    r.look(1024, 512, 1024, 512);
    expect(r.status().problem).toBe('detail');
  });

  it('shares the budget between layers, and gives it back when one closes', async () => {
    const worker = inlineWorker();
    const one = residentBytes(256, 256);
    const scheduler = new ImageTileScheduler(() => new ImageTileWorkerClient(() => worker.worker), { ...LIMITS, budgetBytes: one * 14 });
    const add = async (): Promise<{ layer: TileLayer; surface: RecordingSurface; status: () => TileStatus }> => {
      const opened = await scheduler.open({ file: new File([plain.bytes], 'a.tif') });
      const surface = new RecordingSurface();
      let last: TileStatus | null = null;
      const layer = scheduler.add(opened.session, opened.info, surface, { status: (s) => { last = s; }, changed: () => undefined, nothingToStretch: () => undefined });
      layer.place([[0, 1024], [2048, 1024], [2048, 0], [0, 0]], 0);
      surface.view = mapCamera(512, 512, 1024, 512);
      return { layer, surface, status: () => last! };
    };
    const a = await add();
    scheduler.update();
    await until(() => a.surface.shown.size === 8);
    const b = await add();
    b.surface.view = mapCamera(512, 512, 512, 512);
    scheduler.update();
    expect(a.status().problem).toBe('detail');
    await until(() => b.surface.shown.size === 4);
    expect(scheduler.usage().peakBytes).toBeLessThanOrEqual(one * 14);
    b.layer.close();
    expect(b.surface.held.size).toBe(0);
    scheduler.update();
    await until(() => a.surface.shown.size === 8);
    a.layer.close();
    expect(scheduler.usage()).toMatchObject({ bytes: 0, reads: 0, windows: 0 });
    expect(worker.live).toBe(false);
  });
});

describe('overtaken, failed and closed reads', () => {
  it('drops the answers of windows the view has left, and draws nothing out of date', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') });
    r.worker.hold();
    r.look(256, 256, 512, 512);
    await turns();
    const before = r.scheduler.usage().bytes;
    expect(before).toBeGreaterThan(0);
    r.look(1792, 768, 512, 512);
    // Two reads the view has left keep their memory reserved until they are answered.
    expect(r.scheduler.usage()).toMatchObject({ bytes: before, reads: 2 });
    expect(r.worker.sent.filter((m) => m.kind === 'cancel')).toHaveLength(2);
    r.worker.release();
    await r.settled();
    expect(r.surface.puts.sort()).toEqual(['0/6/2/0', '0/6/3/0', '0/7/2/0', '0/7/3/0']);
  });

  it('releases everything on close, and a late answer draws nothing', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') });
    r.look(512, 512, 512, 512);
    await r.settled();
    r.worker.hold();
    r.look(1024, 512, 512, 512);
    await turns();
    const puts = r.surface.puts.length;
    r.layer.close();
    expect(r.surface.held.size).toBe(0);
    r.worker.release();
    await turns();
    expect(r.surface.puts).toHaveLength(puts);
    expect(r.scheduler.usage()).toMatchObject({ bytes: 0, reads: 0, windows: 0 });
    expect(r.worker.live).toBe(false);
  });

  it('hides an image that has no place in the scan and holds nothing for it', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') });
    r.look(512, 512, 512, 512);
    await r.settled();
    r.layer.unplace();
    expect(r.surface.held.size).toBe(0);
    expect(r.scheduler.usage().bytes).toBe(0);
    const sent = r.worker.sent.length;
    r.scheduler.update();
    await turns();
    expect(r.worker.sent).toHaveLength(sent);
  });

  it('reads nothing for a hidden layer', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') });
    r.layer.setVisible(false);
    r.look(512, 512, 512, 512);
    await turns();
    expect(windowsAsked(r.worker)).toEqual([]);
    r.layer.setVisible(true);
    r.scheduler.update();
    await r.settled();
    expect(r.surface.shown.size).toBe(4);
  });

  it('marks a damaged window, leaves it until it is asked for again, and draws the others', async () => {
    const t = tiledTiff(spec);
    // Tile 10 runs past the end of the file.
    const v = new DataView(t.bytes.buffer);
    for (let p = 10; p < 10 + v.getUint16(8, true) * 12; p += 12) if (v.getUint16(p, true) === 324) v.setUint32(v.getUint32(p + 8, true) + 40, t.bytes.length - 5, true);
    const r = await rig({ file: new File([t.bytes], 'a.tif') });
    r.look(512, 512, 512, 512);
    await r.settled();
    expect(r.status()).toMatchObject({ wanted: 4, ready: 3, failed: 1, failure: 'file' });
    expect(r.surface.marks).toMatchObject([{ key: '0/2/1/0', state: 'failed' }]);
    r.look(513, 512, 512, 512);
    await r.settled();
    const asked = (): number => windowsAsked(r.worker).filter((m) => m.window.col === 512 && m.window.row === 256).length;
    expect(asked()).toBe(1);
    r.layer.retry();
    r.scheduler.update();
    await r.settled();
    expect(asked()).toBe(2);
  });

  it('gives up the whole layer when the remote file changes, and draws nothing of the new version', async () => {
    let etag = '"1"';
    const other = tiledTiff({ ...spec, value: () => 9 });
    const r = await rig({ url: 'https://example.org/a.tif' }, { fetchImpl: rangeServer(() => (etag === '"1"' ? plain.bytes : other.bytes), { etag: () => etag }) });
    r.look(512, 512, 512, 512);
    await r.settled();
    const puts = r.surface.puts.length;
    etag = '"2"';
    r.look(1536, 512, 512, 512);
    await until(() => r.events.changed > 0);
    await turns();
    expect(r.events.changed).toBe(1);
    expect(r.surface.puts).toHaveLength(puts);
    expect(r.surface.held.size).toBe(0);
    expect(r.worker.live).toBe(false);
  });

  it('says so when the worker stops, and a new image starts a new one', async () => {
    const workers: Array<ReturnType<typeof inlineWorker>> = [];
    const scheduler = new ImageTileScheduler(() => {
      workers.push(inlineWorker());
      return new ImageTileWorkerClient(() => workers.at(-1)!.worker);
    }, LIMITS);
    const opened = await scheduler.open({ file: new File([plain.bytes], 'a.tif') });
    const statuses: TileStatus[] = [];
    const surface = new RecordingSurface();
    const layer = scheduler.add(opened.session, opened.info, surface, { status: (s) => statuses.push(s), changed: () => undefined, nothingToStretch: () => undefined });
    layer.place([[0, 1024], [2048, 1024], [2048, 0], [0, 0]], 0);
    surface.view = mapCamera(512, 512, 512, 512);
    workers[0]!.hold();
    scheduler.update();
    workers[0]!.crash();
    await until(() => statuses.at(-1)?.problem === 'stopped');
    expect(scheduler.usage()).toMatchObject({ bytes: 0, reads: 0 });
    const again = await scheduler.open({ file: new File([plain.bytes], 'b.tif') });
    expect(workers).toHaveLength(2);
    scheduler.close(again.session);
    expect(workers[1]!.live).toBe(false);
  });

  it('closes an image whose open is stopped, and ends the worker', async () => {
    const worker = inlineWorker();
    const scheduler = new ImageTileScheduler(() => new ImageTileWorkerClient(() => worker.worker), LIMITS);
    const stop = new AbortController();
    const opening = scheduler.open({ file: new File([plain.bytes], 'a.tif') }, stop.signal);
    stop.abort();
    await expect(opening).rejects.toMatchObject({ code: 'aborted' });
    expect(worker.live).toBe(false);
  });
});

describe('changing resolution', () => {
  it('keeps the drawn version until the next one is complete, and never shows two over each other', async () => {
    const t = tiledTiff({ ...spec, overviews: [2] });
    const r = await rig({ file: new File([t.bytes], 'a.tif') });
    r.look(1024, 512, 2048, 1024, 0.5);
    await r.settled();
    expect([...r.surface.shown].every((k) => k.startsWith('1/'))).toBe(true);
    const seen: string[] = [];
    r.surface.onPresent = () => seen.push([...new Set([...r.surface.shown].map((k) => k.split('/')[0]))].join());
    r.worker.hold();
    r.look(1024, 512, 1024, 512, 1);
    await turns();
    expect([...r.surface.shown].every((k) => k.startsWith('1/')) && r.surface.shown.size > 0).toBe(true);
    r.worker.release();
    await r.settled();
    expect([...r.surface.shown].every((k) => k.startsWith('0/'))).toBe(true);
    expect(new Set(seen)).toEqual(new Set(['1', '0']));
    expect(r.surface.marks).toEqual([]);
  });

  it('marks the windows still loading', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') });
    r.worker.hold();
    r.look(512, 512, 512, 512);
    await turns();
    expect(r.surface.marks.map((m) => m.state)).toEqual(['pending', 'pending', 'pending', 'pending']);
    r.worker.release();
    await r.settled();
    expect(r.surface.marks).toEqual([]);
  });
});

describe('stretch', () => {
  const stretches = (r: Rig): Array<Stretch | null> => windowsAsked(r.worker).map((m) => m.stretch);

  it('takes one stretch from an overview before the first window and keeps it over a pan', async () => {
    const t = tiledTiff({ ...spec, bits: 16, value: (x, y) => 1000 + x * 4 + y, overviews: [4] });
    const r = await rig({ file: new File([t.bytes], 'a.tif') });
    r.look(512, 512, 512, 512);
    await r.settled();
    const first = r.status().stretch!;
    r.look(1536, 512, 512, 512);
    await r.settled();
    expect(r.status().stretch).toEqual(first);
    expect(new Set(stretches(r).map((s) => JSON.stringify(s)))).toEqual(new Set([JSON.stringify(first)]));
    // The overview spans the whole image: the windows in view hold nothing under 2280.
    expect(first.low).toBeLessThan(2000);
    expect(first.high).toBeGreaterThan(1000 + 8000);
  });

  it('takes it from the first window that shows a value when no overview is small enough', async () => {
    const r = await rig({ file: new File([deep.bytes], 'a.tif') });
    r.look(512, 512, 512, 512);
    await r.settled();
    const first = r.status().stretch!;
    // One window was read before the stretch was known, the rest with it.
    expect(stretches(r).filter((s) => s === null)).toHaveLength(1);
    expect(stretches(r).slice(1)).toEqual([first, first, first]);
  });

  it('changes only when asked, and then draws every window in view again with the new one', async () => {
    const r = await rig({ file: new File([deep.bytes], 'a.tif') });
    r.look(512, 512, 512, 512);
    await r.settled();
    const first = r.status().stretch!;
    r.look(1536, 512, 512, 512);
    await r.settled();
    r.layer.restretch();
    await until(() => r.status().stretch!.low !== first.low);
    await r.settled();
    const second = r.status().stretch!;
    expect(second.low).toBeGreaterThan(1000 + 1280 * 4);
    expect(second.high).toBeLessThan(1000 + 1792 * 4 + 1024);
    expect(r.surface.shown.size).toBe(4);
    expect([...r.surface.shown].every((k) => k.endsWith('/1'))).toBe(true);
    // Returning draws the earlier windows with the new stretch too.
    r.look(512, 512, 512, 512);
    await r.settled();
    expect(stretches(r).at(-1)).toEqual(second);
  });

  it('keeps the stretch when the view shows no value', async () => {
    const t = tiledTiff({ ...spec, bits: 16, value: (x) => 100 + x, visible: (x) => x < 1024 });
    const r = await rig({ file: new File([t.bytes], 'a.tif') });
    r.look(512, 512, 512, 512);
    await r.settled();
    const first = r.status().stretch;
    r.look(1536, 512, 512, 512);
    await r.settled();
    r.layer.restretch();
    await until(() => r.events.nothing > 0);
    expect(r.status().stretch).toEqual(first);
  });

  it('does not stretch 8-bit images', async () => {
    const r = await rig({ file: new File([plain.bytes], 'a.tif') });
    r.look(512, 512, 512, 512);
    await r.settled();
    r.layer.restretch();
    await turns();
    expect(r.worker.sent.some((m) => m.kind === 'stretch')).toBe(false);
    expect(r.status().stretch).toBeNull();
  });
});

describe('ImageTileWorkerClient', () => {
  it('refuses requests after the worker stopped, and reports what is waiting', async () => {
    const w = inlineWorker();
    const client = new ImageTileWorkerClient(() => w.worker);
    w.hold();
    const opening = client.open('s', { file: new File([plain.bytes], 'a.tif') });
    expect(client.pending).toBe(1);
    const failed = expect(opening).rejects.toMatchObject({ code: 'worker' });
    w.crash();
    await failed;
    expect(client).toMatchObject({ pending: 0, failed: true });
    await expect(client.open('s', { file: new File([], 'a.tif') })).rejects.toMatchObject({ code: 'worker' });
    client.dispose();
  });

  it('passes a refused file through with its reason', async () => {
    const w = inlineWorker();
    const client = new ImageTileWorkerClient(() => w.worker);
    await expect(client.open('s', { file: new File(['not a tiff, only text'], 'a.tif') })).rejects.toMatchObject({ code: 'file' });
    await expect(client.windows('none', [{ ifd: 0, col: 0, row: 0, width: 1, height: 1 }], null)).rejects.toMatchObject({ code: 'file', message: 'The image is closed.' });
    client.dispose();
    expect(w.live).toBe(false);
  });
});

vi.setConfig({ testTimeout: 20_000 });
