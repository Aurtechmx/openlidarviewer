/**
 * imageLayerWindows.test.ts: image layers read and drawn in windows, from the
 * open to the row in the Layers section: a large local file, an image from a
 * web address, and what is refused, hidden, removed or left out of a package.
 * The reader, worker host, scheduler and overlay are the app's own.
 */
import { beforeAll, describe, it, expect, vi } from 'vitest';
import { Matrix4, type Object3D } from 'three/webgpu';
import { createImageLayerService, IMAGE_LAYER_MAX, IMAGE_LAYER_MAX_SIDE } from '../src/app/imageLayerService';
import { createImageTiles, type ImageTiles } from '../src/app/imageTiles';
import { TILE_BUDGET_BYTES } from '../src/app/imageTileScheduler';
import type { ScanFrame } from '../src/app/imageLayerPlacement';
import { ImageTileWorkerClient } from '../src/io/imageTileWorkerClient';
import { ImageLayerOverlay } from '../src/render/ImageLayerOverlay';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { inlineWorker, mapCamera, turns, until } from './helpers/imageTileHarness';
import { rangeServer, tiledTiff, type TiledTiffSpec } from './helpers/tiledTiff';

const crs = (epsg: number) =>
  resolvedFromCrsInfo({ source: 'geotiff', name: `EPSG:${epsg}`, epsg, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as unknown as CrsInfo, 'las-vlr');
const value = (x: number, y: number): number => (x + y * 3) % 251;
/** One tile over the longest side drawn whole. 1 m pixels from E 500000, N 4000256. */
const wide: TiledTiffSpec = { width: IMAGE_LAYER_MAX_SIDE + 256, height: 256, tile: 256, value, transform: [1, 0, 500000, 0, -1, 4000256], epsg: 32612 };
const wideFile = tiledTiff(wide);
const small = tiledTiff({ ...wide, width: 300, height: 256 });
const fileOf = (t: { bytes: Uint8Array<ArrayBuffer> }, name: string): File => new File([t.bytes], name);
const never = (): AbortSignal => new AbortController().signal;

const button = (root: FakeEl, text: string): FakeEl | undefined => root.find((e) => e.tagName === 'button' && e.ownText === text);
const part = (root: FakeEl, cls: string): FakeEl => root.querySelector(`.${cls}`)!;

function app(o: { fetchImpl?: typeof fetch; tiles?: boolean; totalPixels?: number; budgetBytes?: number; scanBounds?: readonly [number, number, number, number] } = {}) {
  const slot = new FakeEl('div');
  const scene: Object3D[] = [];
  const toasts: string[] = [];
  const boxes: number[][] = [];
  const frames = new Set<() => void>();
  const workers: Array<ReturnType<typeof inlineWorker>> = [];
  let tiles: ImageTiles | null = null;
  let requested = 0;
  const state = { frame: { crs: crs(32612), sourceOrigin: [500000, 4000000, 0], layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 0, sceneMaxZ: 10 } as ScanFrame | null };
  const service = createImageLayerService({
    overlayHost: () => ({ add: (x: Object3D) => scene.push(x), remove: (x: Object3D) => scene.splice(scene.indexOf(x), 1), requestFrame: () => { requested++; } }) as never,
    loadOverlay: async () => ({ ImageLayerOverlay }),
    loadReproject: () => import('../src/app/imageReproject'),
    scanFrame: () => state.frame,
    scanWorldBounds: () => o.scanBounds ?? null,
    slot: () => slot as unknown as HTMLElement,
    frameBox: (...b) => boxes.push(b),
    toast: (m) => toasts.push(m),
    ...(o.totalPixels ? { totalPixels: o.totalPixels } : {}),
    ...(o.tiles === false
      ? {}
      : {
          tiles: {
            load: async () => ({
              createImageTiles: (d) => (tiles = createImageTiles({ ...d, ...(o.budgetBytes ? { budgetBytes: o.budgetBytes } : {}) }, () => {
                workers.push(inlineWorker(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}));
                return new ImageTileWorkerClient(() => workers.at(-1)!.worker);
              })),
            }),
            onDrawnFrame: (f) => {
              frames.add(f);
              return () => frames.delete(f);
            },
          },
        }),
  });
  /** Draw a frame looking straight down on a box of scene units. */
  const look = (cx: number, cy: number, w: number, h: number, scale = 1): void => {
    const c = mapCamera(cx, cy, w, h);
    for (const group of scene.filter((s) => s.name === 'olv-image-tiles')) {
      const overlayCamera = { projectionMatrix: new Matrix4().fromArray(Array.from(c.viewProjection)), matrixWorldInverse: new Matrix4() };
      group.children[0]!.onBeforeRender({ domElement: { clientWidth: w * scale, clientHeight: h * scale } } as never, null as never, overlayCamera as never, null as never, null as never, null as never);
    }
    for (const f of [...frames]) f();
  };
  const rows = (): FakeEl[] => slot.children;
  const usage = () => tiles!.usage();
  const loaded = (): Promise<void> => until(() => usage().reads === 0 && rows().every((r) => !(r.querySelector('.olv-image-layer-status')?.textContent ?? '').startsWith('Loading')));
  return { service, state, scene, toasts, boxes, frames, workers, look, rows, usage, loaded, requested: () => requested, shown: () => scene.flatMap((s) => s.children).filter((c) => c.name === 'olv-image-tile' && c.visible).length };
}

beforeAll(() => installLiveFakeDom());

describe('a large local file', () => {
  it('opens in windows with its row, frames the image, and reads only what is in view', async () => {
    const a = app();
    await a.service.open(fileOf(wideFile, 'wide.tif'), 0.5);
    expect(a.toasts).toEqual([]);
    expect(a.rows()).toHaveLength(1);
    expect(a.rows()[0]!.textContent).toContain('8,448 × 256 px');
    expect(a.boxes[0]!.slice(0, 4)).toEqual([0, 0, 8448, 256]);
    a.look(256, 128, 512, 256);
    await a.loaded();
    expect(a.shown()).toBe(2);
    expect(part(a.rows()[0]!, 'olv-image-layer-detail').textContent).toContain('drawn in windows at full detail');
    expect(part(a.rows()[0]!, 'olv-image-layer-note').hidden).toBe(true);
    expect(a.service.current().map((l) => [l.file.name, l.opacity])).toEqual([['wide.tif', 0.5]]);
  });

  it('keeps a small tiled file on the path that draws it whole', async () => {
    const a = app();
    await a.service.open(fileOf(small, 'small.tif'));
    expect(a.workers).toHaveLength(0);
    expect(a.scene.map((s) => s.name)).toEqual(['olv-image-layer']);
    expect(button(a.rows()[0]!, 'Retry')).toBeUndefined();
  });

  it('releases its textures, reads, worker and frame listener on Remove', async () => {
    const a = app();
    await a.service.open(fileOf(wideFile, 'wide.tif'));
    a.look(256, 128, 512, 256);
    await a.loaded();
    expect(a.usage().bytes).toBeGreaterThan(0);
    button(a.rows()[0]!, 'Remove')!.fire('click');
    expect(a.usage()).toMatchObject({ bytes: 0, reads: 0, windows: 0 });
    expect(a.scene).toEqual([]);
    expect(a.rows()).toEqual([]);
    expect(a.frames.size).toBe(0);
    expect(a.workers[0]!.live).toBe(false);
  });

  it('hides with the reason when the scan changes to another CRS, is not reprojected, and returns', async () => {
    const a = app();
    await a.service.open(fileOf(wideFile, 'wide.tif'));
    a.look(256, 128, 512, 256);
    await a.loaded();
    const frame = a.state.frame!;
    a.state.frame = { ...frame, crs: crs(32613) };
    a.service.replace();
    expect(part(a.rows()[0]!, 'olv-image-layer-note').textContent).toContain('An image drawn in windows is not reprojected.');
    expect(a.usage().bytes).toBe(0);
    expect(a.shown()).toBe(0);
    a.state.frame = frame;
    a.service.replace();
    a.look(256, 128, 512, 256);
    await a.loaded();
    expect(a.shown()).toBe(2);
  });

  it('draws with the images drawn whole, in open order, and Show hides it without a read', async () => {
    const a = app();
    await a.service.open(fileOf(wideFile, 'wide.tif'));
    await a.service.open(fileOf(small, 'small.tif'));
    a.look(256, 128, 512, 256);
    await a.loaded();
    const [group, whole] = a.scene;
    const quad = group!.children.find((c) => c.name === 'olv-image-tile')!;
    expect(quad.renderOrder).toBeLessThan(whole!.renderOrder);
    const show = a.rows()[1]!.find((e) => e.attrs['aria-label'] === 'Show wide.tif') as FakeEl & { checked: boolean };
    show.checked = false;
    show.fire('change');
    expect(group!.visible).toBe(false);
    const sent = a.workers[0]!.sent.length;
    a.look(4000, 128, 512, 256);
    await turns();
    expect(a.workers[0]!.sent).toHaveLength(sent);
  });

  it('explains how to supply an image too large to reproject or stored in strips', async () => {
    const a = app();
    a.state.frame = { ...a.state.frame!, crs: crs(32613) };
    await a.service.open(fileOf(wideFile, 'wide.tif'));
    expect(a.toasts[0]).toContain('An image this large is drawn only in the scan’s own coordinate system: supply a tiled GeoTIFF in EPSG:32613.');
    expect(a.rows()).toEqual([]);
  });

  it('offers Retry for windows that could not be read, and Restretch for 16-bit images only', async () => {
    const t = tiledTiff({ ...wide, bits: 16, value: (x) => 100 + x });
    const v = new DataView(t.bytes.buffer);
    for (let p = 10; p < 10 + v.getUint16(8, true) * 12; p += 12) if (v.getUint16(p, true) === 324) v.setUint32(v.getUint32(p + 8, true) + 4, t.bytes.length - 5, true);
    const a = app();
    await a.service.open(fileOf(t, 'deep.tif'));
    a.look(256, 128, 512, 256);
    await a.loaded();
    const row = a.rows()[0]!;
    expect(part(row, 'olv-image-layer-status').textContent).toContain('1 of 2 windows in view could not be read and are hatched.');
    expect(button(row, 'Retry')!.hidden).toBe(false);
    expect(part(row, 'olv-image-layer-detail').textContent).toMatch(/drawn from [\d.]+ \(black\) to [\d.]+ \(white\)/);
    expect(button(row, 'Restretch')!.disabled).toBe(false);
    a.look(2000, 128, 200, 200);
    await a.loaded();
    expect(button(row, 'Retry')!.hidden).toBe(true);
    const b = app();
    await b.service.open(fileOf(wideFile, 'wide.tif'));
    expect(button(b.rows()[0]!, 'Restretch')).toBeUndefined();
  });

  it('says that the values could not be read when Restretch fails, and keeps the stretch', async () => {
    const t = tiledTiff({ ...wide, bits: 16, value: (x) => 100 + x });
    const v = new DataView(t.bytes.buffer);
    for (let p = 10; p < 10 + v.getUint16(8, true) * 12; p += 12) if (v.getUint16(p, true) === 324) v.setUint32(v.getUint32(p + 8, true) + 4, t.bytes.length - 5, true);
    const a = app();
    await a.service.open(fileOf(t, 'deep.tif'));
    a.look(256, 128, 512, 256);
    await a.loaded();
    const row = a.rows()[0]!;
    const drawn = part(row, 'olv-image-layer-detail').textContent;
    button(row, 'Restretch')!.fire('click');
    await until(() => a.toasts.length > 0);
    expect(a.toasts).toEqual(['deep.tif: the values in view could not be read. The stretch is unchanged.']);
    expect(part(row, 'olv-image-layer-detail').textContent).toBe(drawn);
  });

  it('reads again at Retry although the camera is still and no frame is drawn', async () => {
    const t = tiledTiff(wide);
    const v = new DataView(t.bytes.buffer);
    for (let p = 10; p < 10 + v.getUint16(8, true) * 12; p += 12) if (v.getUint16(p, true) === 324) v.setUint32(v.getUint32(p + 8, true) + 4, t.bytes.length - 5, true);
    const a = app();
    await a.service.open(fileOf(t, 'damaged.tif'));
    a.look(256, 128, 512, 256);
    await a.loaded();
    const row = a.rows()[0]!;
    const sent = a.workers[0]!.sent.length;
    const frames = a.requested();
    button(row, 'Retry')!.fire('click');
    expect(part(row, 'olv-image-layer-status').textContent).toBe('Loading the image for this view.');
    expect(a.workers[0]!.sent).toHaveLength(sent + 1);
    expect(a.requested()).toBeGreaterThan(frames);
    await a.loaded();
    expect(part(row, 'olv-image-layer-status').textContent).toContain('1 of 2 windows in view could not be read');
  });

  it('asks for no frame while the camera is still but for rounding, with every window drawn or one failed', async () => {
    const damaged = tiledTiff(wide);
    const v = new DataView(damaged.bytes.buffer);
    for (let p = 10; p < 10 + v.getUint16(8, true) * 12; p += 12) if (v.getUint16(p, true) === 324) v.setUint32(v.getUint32(p + 8, true) + 4, damaged.bytes.length - 5, true);
    for (const t of [wideFile, damaged]) {
      const a = app();
      await a.service.open(fileOf(t, 'wide.tif'));
      a.look(256, 128, 512, 256);
      await a.loaded();
      const frames = a.requested();
      for (let i = 1; i < 6; i++) a.look(256 + i * 1e-10, 128, 512, 256);
      expect(a.requested()).toBe(frames);
      a.look(1000, 128, 512, 256);
      expect(a.requested()).toBeGreaterThan(frames);
    }
  });

  it('says nothing of loading while Show is off', async () => {
    const a = app();
    await a.service.open(fileOf(wideFile, 'wide.tif'));
    a.look(256, 128, 512, 256);
    const row = a.rows()[0]!;
    const show = row.find((e) => e.attrs['aria-label'] === 'Show wide.tif') as FakeEl & { checked: boolean };
    expect(part(row, 'olv-image-layer-status').textContent).toBe('Loading the image for this view.');
    show.checked = false;
    show.fire('change');
    expect(part(row, 'olv-image-layer-status').textContent).toBe('');
    await turns();
    a.look(256, 128, 512, 256);
    await turns();
    expect(part(row, 'olv-image-layer-status').textContent).toBe('');
    show.checked = true;
    show.fire('change');
    a.look(256, 128, 512, 256);
    await a.loaded();
    expect(a.shown()).toBe(2);
  });

  it('stops an open in progress when the layers are removed', async () => {
    const a = app();
    const opening = a.service.open(fileOf(wideFile, 'wide.tif'));
    await turns(2);
    a.service.remove();
    await opening;
    expect(a.rows()).toEqual([]);
    expect(a.scene).toEqual([]);
    expect(a.workers.every((w) => !w.live)).toBe(true);
  });
});

describe('a large local file in large tiles', () => {
  const [width, height] = [8448, 4096];
  const built = new Map<number, ReturnType<typeof tiledTiff>>();
  const big = (tile: number): ReturnType<typeof tiledTiff> => {
    const t = built.get(tile) ?? tiledTiff({ width, height, tile, value, overviews: [2, 4], transform: [1, 0, 500000, 0, -1, 4000000 + height], epsg: 32612 });
    built.set(tile, t);
    return t;
  };

  it.each([[2048, 1], [2048, 2], [4096, 1], [4096, 2]])('with tiles of %i px and %i open is drawn at every zoom, where tiles meet too', async (tile, open) => {
    const a = app();
    const t = big(tile);
    for (let i = 0; i < open; i++) await a.service.open(fileOf(t, `big${i}.tif`));
    // Units across the view, and the reduction to draw at 1600 device pixels across.
    for (const [across, most] of [[8448, 4], [3200, 2], [1600, 1], [100, 1], [4, 1]] as const) {
      a.look(4096, height / 2, across, across / 1.6, 1600 / across);
      await a.loaded();
      for (const row of a.rows()) {
        expect(part(row, 'olv-image-layer-status').textContent).toBe('');
        const detail = part(row, 'olv-image-layer-detail').textContent;
        const ratio = detail.includes('at full detail') ? 1 : Number(/at 1:(\d+)/.exec(detail)![1]);
        expect(ratio).toBeLessThanOrEqual(most);
      }
    }
    expect(a.usage().peakBytes).toBeLessThanOrEqual(TILE_BUDGET_BYTES);
  }, 90_000);

  it('is drawn from an overview when a corner of four windows does not fit the memory at any resolution', async () => {
    const a = app({ budgetBytes: 20 * 2 ** 20 });
    await a.service.open(fileOf(big(4096), 'big.tif'));
    expect(a.toasts).toEqual([]);
    expect(a.workers).toHaveLength(1);
    expect(a.rows()[0]!.textContent).toContain('4,224 × 2,048 px (overview)');
    expect(a.workers.every((w) => !w.live)).toBe(true);
  }, 90_000);

  it('is drawn from an overview when four such layers would leave each other no room for a corner of four windows', async () => {
    // Room for one layer over a corner with a read, not for four.
    const a = app({ budgetBytes: 48 * 2 ** 20 });
    for (let i = 0; i < IMAGE_LAYER_MAX; i++) await a.service.open(fileOf(big(4096), `big${i}.tif`));
    a.look(4096, height / 2, 100, 100, 10);
    await a.loaded();
    expect(a.toasts).toEqual([]);
    expect(a.rows()).toHaveLength(IMAGE_LAYER_MAX);
    for (const row of a.rows()) {
      expect(row.textContent).not.toContain('Not drawn');
      expect(row.textContent).toContain('4,224 × 2,048 px (overview)');
    }
  }, 90_000);

  it('is drawn from its overview when windows could not show the whole image, and in windows when there is no overview', async () => {
    // Room for the four windows around a corner, not for the 4,224 x 512 px of the overview.
    const budgetBytes = 16 * 2 ** 20;
    const long: TiledTiffSpec = { ...wide, height: 1024, tile: 1024, transform: [1, 0, 500000, 0, -1, 4001024] };
    const a = app({ budgetBytes });
    await a.service.open(fileOf(tiledTiff({ ...long, overviews: [2] }), 'long.tif'));
    expect(a.rows()[0]!.textContent).toContain('4,224 × 512 px (overview)');
    expect(a.workers.every((w) => !w.live)).toBe(true);
    const b = app({ budgetBytes });
    await b.service.open(fileOf(tiledTiff(long), 'long.tif'));
    b.look(4224, 512, 8448, 1024);
    expect(part(b.rows()[0]!, 'olv-image-layer-status').textContent).toContain('Zoom in');
    b.look(1024, 512, 500, 500);
    await b.loaded();
    expect(part(b.rows()[0]!, 'olv-image-layer-status').textContent).toBe('');
    expect(b.shown()).toBe(4);
  });
});

describe('an image from a web address', () => {
  const address = 'https://user:secret@data.example.org/private/key123/a.tif?token=abc#part';

  it('is named by its host alone, is left out of the files held, and is listed as left out', async () => {
    const a = app({ fetchImpl: rangeServer(() => small.bytes, { etag: () => '"1"' }) });
    expect(await a.service.openRemote(address, never())).toEqual({ ok: true, name: 'Image from data.example.org', apart: null });
    a.look(150, 128, 300, 256);
    await a.loaded();
    expect(a.shown()).toBe(2);
    expect(a.rows()[0]!.textContent).not.toMatch(/secret|key123|token|abc|private|part/);
    expect(a.service.current()).toEqual([]);
    expect(a.service.remoteNames()).toEqual(['Image from data.example.org']);
    a.service.remove();
    expect(a.service.remoteNames()).toEqual([]);
  });

  it('says that it lies outside the scan, in the message and in the result', async () => {
    const a = app({ fetchImpl: rangeServer(() => small.bytes), scanBounds: [510300, 4000000, 510400, 4000256] });
    const got = await a.service.openRemote(address, never());
    expect(got).toMatchObject({ ok: true, apart: expect.stringMatching(/^outside the scan’s extent, 10.* km away$/) });
    expect(a.toasts).toEqual([expect.stringContaining('check its georeferencing')]);
    expect(a.boxes).toEqual([]);
  });

  it('says that the version cannot be verified when the host names none', async () => {
    const a = app({ fetchImpl: rangeServer(() => small.bytes) });
    await a.service.openRemote(address, never());
    expect(part(a.rows()[0]!, 'olv-image-layer-detail').textContent).toContain('file version not verifiable');
  });

  it.each([
    ['ignores ranges', rangeServer(() => small.bytes, { status: () => 200 }), /range|partial/],
    ['hides Content-Range', rangeServer(() => small.bytes, { exposeRange: false }), /Access-Control-Expose-Headers/],
    ['does not have the file', rangeServer(() => small.bytes, { status: () => 404 }), /^data\.example\.org refused the request/],
    ['cannot be reached', (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch, /CORS/],
    ['serves something else', rangeServer(() => new TextEncoder().encode('<html>not an image</html>')), /TIFF/],
  ])('is refused with the reason, and nothing of the address, when the host %s', async (_name, fetchImpl, reason) => {
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true, advanceTimeDelta: 200 });
    try {
      const a = app({ fetchImpl });
      const got = await a.service.openRemote(address, never());
      expect(got).toMatchObject({ ok: false });
      const text = (got as { reason: string }).reason;
      expect(text).toMatch(reason);
      expect(text).not.toMatch(/secret|key123|token|private/);
      expect(a.rows()).toEqual([]);
      expect(a.workers.every((w) => !w.live)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is refused without a scan, in another CRS, and above the number of layers', async () => {
    const fetchImpl = rangeServer(() => small.bytes, { etag: () => '"1"' });
    const a = app({ fetchImpl });
    const frame = a.state.frame!;
    a.state.frame = null;
    expect(await a.service.openRemote(address, never())).toMatchObject({ ok: false, reason: 'No scan is open to place the image against.' });
    a.state.frame = { ...frame, crs: crs(32613) };
    expect(await a.service.openRemote(address, never())).toMatchObject({ ok: false, reason: expect.stringContaining('A remote image is not reprojected') });
    expect(a.workers.every((w) => !w.live)).toBe(true);
    a.state.frame = frame;
    for (let i = 0; i < IMAGE_LAYER_MAX; i++) expect(await a.service.openRemote(address, never())).toMatchObject({ ok: true });
    expect(await a.service.openRemote(address, never())).toMatchObject({ ok: false, reason: expect.stringContaining('at most 4 image layers') });
  });

  it('is not opened when it is stopped, and leaves no worker', async () => {
    const serve = rangeServer(() => small.bytes, { etag: () => '"1"' });
    let asked = 0;
    const slow = (async (url: string, init?: RequestInit) => {
      asked++;
      await new Promise<void>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error)));
      return serve(url, init);
    }) as typeof fetch;
    const a = app({ fetchImpl: slow });
    const stop = new AbortController();
    const opening = a.service.openRemote(address, stop.signal);
    await until(() => asked === 1);
    stop.abort();
    expect(await opening).toBeNull();
    await turns();
    expect(a.rows()).toEqual([]);
    expect(a.workers.every((w) => !w.live)).toBe(true);
  });

  it('is removed with a message when the file on the host changes, and is not requested again', async () => {
    let etag = '"1"';
    const urls: string[] = [];
    const wideRemote = app({ fetchImpl: rangeServer(() => wideFile.bytes, { etag: () => etag, urls }) });
    await wideRemote.service.openRemote(address, never());
    wideRemote.look(256, 128, 512, 256);
    await wideRemote.loaded();
    etag = '"2"';
    wideRemote.look(4000, 128, 512, 256);
    await until(() => wideRemote.rows().length === 0);
    expect(wideRemote.toasts.at(-1)).toBe('Image from data.example.org: the file changed after it was opened, so the layer was removed. Open it again to draw the new version.');
    expect(wideRemote.scene).toEqual([]);
    const asked = urls.length;
    wideRemote.service.replace();
    await turns();
    expect(urls).toHaveLength(asked);
  });

  it.each([[403], [404]])('says that the host refused, not that it was out of reach, when it answers %i after the open', async (code) => {
    let status = 206;
    const a = app({ fetchImpl: rangeServer(() => wideFile.bytes, { etag: () => '"1"', status: () => status }) });
    await a.service.openRemote(address, never());
    a.look(256, 128, 512, 256);
    await a.loaded();
    status = code;
    a.look(2000, 128, 512, 256);
    await a.loaded();
    const text = part(a.rows()[0]!, 'olv-image-layer-status').textContent;
    expect(text).toMatch(/^3 of 3 windows in view could not be read and are hatched\. data\.example\.org refused the request\./);
    expect(text).toContain('link may have expired');
    expect(text).not.toMatch(/CORS|secret|key123|token/);
    status = 206;
    button(a.rows()[0]!, 'Retry')!.fire('click');
    await a.loaded();
    expect(part(a.rows()[0]!, 'olv-image-layer-status').textContent).toBe('');
  });

  it('sends no credentials and no referrer', async () => {
    const inits: RequestInit[] = [];
    const a = app({ fetchImpl: rangeServer(() => small.bytes, { etag: () => '"1"', inits }) });
    await a.service.openRemote('https://data.example.org/a.tif', never());
    expect(inits.length).toBeGreaterThan(0);
    for (const i of inits) expect(i).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
  });

  it('is not available without the window reader', async () => {
    expect(await app({ tiles: false }).service.openRemote(address, never())).toMatchObject({ ok: false });
  });
});
