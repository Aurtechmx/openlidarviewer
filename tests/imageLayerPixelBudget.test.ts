/**
 * imageLayerPixelBudget.test.ts: the pixel budget for image layers holds when
 * a layer is reprojected again for a new scan CRS, a layer decoded larger than
 * the reprojection source cap is not reprojected, and two opens in progress
 * cannot both pass the budget. A copy the scan no longer uses is dropped.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ScanFrame } from '../src/app/imageLayerPlacement';
import type { ImageTilesDeps } from '../src/app/imageTiles';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';

const rows: Array<{ state: { placed: boolean; reason: string | null } | null; opts: { onRemove: () => void } }> = [];
vi.mock('../src/ui/imageLayerRow', () => ({
  buildImageLayerRow: (opts: { onRemove: () => void }) => {
    const row = { state: null, opts };
    rows.push(row);
    return { element: { remove: () => undefined }, setState: (s: never) => (row.state = s), setPosition: () => undefined };
  },
  openImagePreview: () => undefined,
}));

const info = (epsg: number): CrsInfo =>
  ({ source: 'geotiff', name: `EPSG:${epsg}`, epsg, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }) as unknown as CrsInfo;
// 1 m pixels in UTM 12N, inside the scan around E 500000, N 4094000.
const UTM = { a: 1, b: 0, c: 499950, d: 0, e: -1, f: 4094040 };
const file = vi.hoisted(() => ({ width: 100, height: 80 }));
vi.mock('../src/io/geotiffRead', () => ({
  GeoTiffError: class extends Error {},
  readGeoTiffInfo: async () => ({ width: file.width, height: file.height, transform: UTM, crs: info(32612) }),
  decodeGeoTiff: async () => {
    // The overlay is a stand-in, so a large image needs no pixels behind it
    // unless it is reprojected.
    const n = file.width * file.height;
    const rgba = new Uint8ClampedArray(n <= 100_000 ? n * 4 : 4);
    if (n <= 100_000) for (let i = 0; i < n; i++) rgba.set([i % 251, 3, 7, 255], i * 4);
    return { width: file.width, height: file.height, rgba, transform: UTM };
  },
}));

const { createImageLayerService } = await import('../src/app/imageLayerService');
const reprojectModule = '../src/app/imageReproject';

const crs = (epsg: number) => resolvedFromCrsInfo(info(epsg), 'las-vlr');
const settle = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('image layer pixel budget', () => {
  let frame: ScanFrame;
  let toasts: string[];
  let made: Array<{ show: ReturnType<typeof vi.fn>; setVisible: ReturnType<typeof vi.fn>; setOpacity: ReturnType<typeof vi.fn>; setDrawOrder: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }>;
  const service = (totalPixels?: number) =>
    createImageLayerService({
      ...(totalPixels === undefined ? {} : { totalPixels }),
      overlayHost: () => ({}) as never,
      loadOverlay: async () => ({
        ImageLayerOverlay: function () {
          const o = { show: vi.fn(), setVisible: vi.fn(), setOpacity: vi.fn(), setDrawOrder: vi.fn(), dispose: vi.fn() };
          made.push(o);
          return o;
        } as never,
      }),
      loadReproject: () => import(/* @vite-ignore */ reprojectModule),
      scanFrame: () => frame,
      slot: () => ({ append: () => undefined }) as never,
      frameBox: () => undefined,
      toast: (m) => toasts.push(m),
    });

  beforeEach(() => {
    rows.length = 0;
    toasts = [];
    made = [];
    file.width = 100;
    file.height = 80;
    frame = { crs: crs(32612), sourceOrigin: [500000, 4094000, 0], layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 0, sceneMaxZ: 10 };
  });

  it('hides a layer whose copy reprojected for a new scan CRS would pass the budget, naming the pixel counts', async () => {
    const s = service(12_000);
    await s.open(new File([], 'a.tif'));
    expect(rows[0]!.state).toMatchObject({ placed: true });
    frame = { ...frame, crs: crs(32611) };
    s.replace();
    await settle();
    const reason = rows[0]!.state!.reason ?? '';
    expect(rows[0]!.state!.placed).toBe(false);
    expect(reason).toMatch(/^The image is not drawn: reprojected to EPSG:32611, the image layers would hold [\d,]+ pixels, over the 12,000 kept for images\. Remove a layer to draw it\.$/);
    const held = Number(reason.match(/hold ([\d,]+) pixels/)![1]!.replace(/,/g, ''));
    expect(held).toBeGreaterThan(12_000);
    expect(made[0]!.show).toHaveBeenCalledTimes(1);
  });

  it('draws the reprojected copy once another layer is removed', async () => {
    const s = service(30_000);
    await s.open(new File([], 'a.tif'));
    await s.open(new File([], 'b.tif'));
    frame = { ...frame, crs: crs(32611) };
    s.replace();
    await settle();
    expect(rows.map((r) => r.state!.placed)).toEqual([true, false]);
    rows[0]!.opts.onRemove();
    await settle();
    expect(rows[1]!.state).toMatchObject({ placed: true, reason: null });
  });

  it('does not reproject a layer decoded above the reprojection source cap', async () => {
    file.width = 4096;
    file.height = 2049;
    const s = service();
    await s.open(new File([], 'big.tif'));
    expect(rows[0]!.state).toMatchObject({ placed: true });
    frame = { ...frame, crs: crs(32611) };
    s.replace();
    await settle();
    expect(rows[0]!.state!.placed).toBe(false);
    expect(rows[0]!.state!.reason).toBe(
      'The image is not reprojected to EPSG:32611: it holds 8,392,704 pixels, over the 8,388,608 that are reprojected. Remove it and open it again to draw it reprojected.',
    );
  });

  it('refuses the second of two opens in progress that together pass the budget', async () => {
    const s = service(12_000);
    await Promise.all([s.open(new File([], 'a.tif')), s.open(new File([], 'b.tif'))]);
    expect(s.current().map((l) => l.file.name)).toEqual(['a.tif']);
    expect(toasts).toEqual(['b.tif is not opened: the image layers would hold 16,000 pixels, over the 12,000 kept for images. Remove a layer to open it.']);
  });

  it('drops the reprojected copy when the scan returns to the image CRS, so its pixels count no more', async () => {
    // The copy's size, read from the refusal when only the source fits.
    const probe = service(8_000);
    await probe.open(new File([], 'p.tif'));
    frame = { ...frame, crs: crs(32611) };
    probe.replace();
    await settle();
    const copy = Number(rows[0]!.state!.reason!.match(/hold ([\d,]+) pixels/)![1]!.replace(/,/g, '')) - 8_000;
    expect(copy).toBeGreaterThan(0);
    probe.remove();
    rows.length = 0;
    frame = { ...frame, crs: crs(32612) };
    // Room for two sources, or one source and its copy, never all three.
    const s = service(Math.max(16_000, 8_000 + copy));
    await s.open(new File([], 'a.tif'));
    frame = { ...frame, crs: crs(32611) };
    s.replace();
    await settle();
    expect(rows[0]!.state).toMatchObject({ placed: true, reason: null });
    frame = { ...frame, crs: crs(32612) };
    s.replace();
    await settle();
    await s.open(new File([], 'b.tif'));
    expect(toasts).toEqual([]);
    expect(s.current().map((l) => l.file.name)).toEqual(['a.tif', 'b.tif']);
  });

  it('gives the windows of other layers what the images drawn whole leave, opens in progress counted', async () => {
    let given: ImageTilesDeps | null = null;
    const s = createImageLayerService({
      totalPixels: 30_000,
      overlayHost: () => ({}) as never,
      loadOverlay: async () => ({ ImageLayerOverlay: function () { return { show: vi.fn(), setVisible: vi.fn(), setOpacity: vi.fn(), setDrawOrder: vi.fn(), dispose: vi.fn() }; } as never }),
      loadReproject: () => import(/* @vite-ignore */ reprojectModule),
      scanFrame: () => frame,
      slot: () => ({ append: () => undefined }) as never,
      frameBox: () => undefined,
      toast: (m) => toasts.push(m),
      tiles: {
        load: async () => ({ createImageTiles: (d) => { given = d; return { open: async () => { throw new Error('unreachable'); }, discard: () => undefined, add: () => undefined, usage: () => undefined } as never; } }),
        onDrawnFrame: () => () => undefined,
      },
    });
    await s.openRemote('https://example.org/a.tif', new AbortController().signal);
    expect(given!.layerPixels).toBe(32 * 1024 * 1024);
    expect(given!.totalPixels()).toBe(30_000);
    expect(given!.otherPixels()).toBe(0);
    await s.open(new File([], 'a.tif'));
    expect(given!.otherPixels()).toBe(8_000);
    await s.open(new File([], 'b.tif'));
    expect(given!.otherPixels()).toBe(16_000);
    s.remove();
    expect(given!.otherPixels()).toBe(0);
  });

  it('releases the pixels held for an open that stops', async () => {
    const s = service(12_000);
    const first = s.open(new File([], 'a.tif'));
    s.remove();
    await first;
    await s.open(new File([], 'b.tif'));
    expect(s.current().map((l) => l.file.name)).toEqual(['b.tif']);
    expect(toasts).toEqual([]);
  });
});
