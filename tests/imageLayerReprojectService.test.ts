/**
 * imageLayerReprojectService.test.ts: an image in another CRS is drawn
 * reprojected onto the scan's CRS, says so in its layer info, is reprojected
 * again when the scan's CRS changes, and is refused with the reason when the
 * datum pair cannot be transformed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ScanFrame } from '../src/app/imageLayerPlacement';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';

const rows: Array<{ state: { placed: boolean; reason: string | null; detail?: string } | null; opts: { onRemove: () => void } }> = [];
const previews: string[] = [];
vi.mock('../src/ui/imageLayerRow', () => ({
  buildImageLayerRow: (opts: { onRemove: () => void }) => {
    const row = { state: null, opts };
    rows.push(row);
    return { element: { remove: () => undefined }, setState: (s: never) => (row.state = s), setPosition: () => undefined };
  },
  openImagePreview: (_name: string, _img: unknown, reason: string) => previews.push(reason),
}));

const info = (epsg: number, isGeographic = false): CrsInfo =>
  ({ source: 'geotiff', name: `EPSG:${epsg}`, epsg, linearUnit: isGeographic ? 'degree' : 'metre', linearUnitToMetres: 1, isGeographic }) as unknown as CrsInfo;
// 0.0002 degree pixels around lon -111, lat 37.
const GEO = { a: 0.0002, b: 0, c: -111.0101, d: 0, e: -0.0002, f: 37.0081 };
const file = vi.hoisted(() => ({ crs: null as unknown }));
vi.mock('../src/io/geotiffRead', () => ({
  GeoTiffError: class extends Error {},
  readGeoTiffInfo: async () => ({ width: 100, height: 80, transform: GEO, crs: file.crs }),
  decodeGeoTiff: async () => {
    const rgba = new Uint8ClampedArray(100 * 80 * 4);
    for (let i = 0; i < 100 * 80; i++) rgba.set([i % 100, Math.floor(i / 100), 7, 255], i * 4);
    return { width: 100, height: 80, rgba, transform: GEO };
  },
}));

const { createImageLayerService } = await import('../src/app/imageLayerService');
const reprojectModule = '../src/app/imageReproject';

const crs = (epsg: number) => resolvedFromCrsInfo(info(epsg), 'las-vlr');
const settle = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('image layer service across CRSs', () => {
  let frame: ScanFrame;
  let overlay: { show: ReturnType<typeof vi.fn>; setVisible: ReturnType<typeof vi.fn>; setOpacity: ReturnType<typeof vi.fn>; setDrawOrder: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> };
  const service = () =>
    createImageLayerService({
      overlayHost: () => ({}) as never,
      loadOverlay: async () => ({ ImageLayerOverlay: function () { return overlay; } as never }),
      loadReproject: () => import(/* @vite-ignore */ reprojectModule),
      scanFrame: () => frame,
      slot: () => ({ append: () => undefined }) as never,
      frameBox: () => undefined,
      toast: () => undefined,
    });

  beforeEach(() => {
    rows.length = 0;
    previews.length = 0;
    file.crs = info(4326, true);
    frame = { crs: crs(32612), sourceOrigin: [500000, 4094000, 0], layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 0, sceneMaxZ: 10 };
    overlay = { show: vi.fn(), setVisible: vi.fn(), setOpacity: vi.fn(), setDrawOrder: vi.fn(), dispose: vi.fn() };
  });

  it('draws a WGS 84 image reprojected onto a UTM scan, at its transformed place', async () => {
    const s = service();
    await s.open(new File([], 'geo.tif'));
    expect(previews).toEqual([]);
    expect(overlay.show).toHaveBeenCalledTimes(1);
    const shown = overlay.show.mock.calls[0]![0];
    // lon -111, lat 37 is E 500000, N 4094872.37: scene (0, 872.37) lies inside the drawn quad.
    const [tl, , br] = shown.corners;
    expect(tl[0]).toBeLessThan(0);
    expect(br[0]).toBeGreaterThan(0);
    expect(br[1]).toBeLessThan(872.37);
    expect(tl[1]).toBeGreaterThan(872.37);
    const col = Math.floor(((0 - tl[0]) / (br[0] - tl[0])) * shown.width);
    const row = Math.floor(((tl[1] - 872.37) / (tl[1] - br[1])) * shown.height);
    const i = (row * shown.width + col) * 4;
    expect(Array.from(shown.rgba.subarray(i, i + 4))).toEqual([50, 40, 7, 255]);
    expect(rows[0]!.state).toMatchObject({ placed: true });
    expect(rows[0]!.state!.detail).toMatch(/reprojected from EPSG:4326 to EPSG:32612; nearest-neighbour resampling moves each pixel by up to half a pixel/);
  });

  it('reprojects again when the scan CRS changes, and hides with the reason for a datum it cannot transform', async () => {
    const s = service();
    await s.open(new File([], 'geo.tif'));
    frame = { ...frame, crs: crs(32611) };
    s.replace();
    expect(rows[0]!.state).toMatchObject({ placed: false });
    await settle();
    expect(overlay.show).toHaveBeenCalledTimes(2);
    expect(rows[0]!.state!.detail).toMatch(/to EPSG:32611/);
    frame = { ...frame, crs: crs(26712) };
    s.replace();
    expect(rows[0]!.state!.reason).toMatch(/datum transformation between WGS84 and NAD27/);
  });

  it('reprojects each of two layers for a new scan CRS, and a removed one does not stop the other', async () => {
    const made: Array<typeof overlay> = [];
    const s = createImageLayerService({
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
      toast: () => undefined,
    });
    await s.open(new File([], 'a.tif'));
    await s.open(new File([], 'b.tif'));
    expect(made.map((o) => o.show.mock.calls.length)).toEqual([1, 1]);
    frame = { ...frame, crs: crs(32611) };
    s.replace();
    expect(rows.map((r) => r.state!.placed)).toEqual([false, false]);
    await settle();
    expect(made.map((o) => o.show.mock.calls.length)).toEqual([2, 2]);
    expect(rows.map((r) => r.state!.detail)).toEqual([expect.stringMatching(/to EPSG:32611/), expect.stringMatching(/to EPSG:32611/)]);
    frame = { ...frame, crs: crs(32612) };
    s.replace();
    rows[0]!.opts.onRemove();
    await settle();
    expect(made[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(made[0]!.show).toHaveBeenCalledTimes(2);
    expect(made[1]!.show).toHaveBeenCalledTimes(3);
    expect(s.current().map((l) => l.file.name)).toEqual(['b.tif']);
    frame = { ...frame, crs: crs(26712) };
    s.replace();
    expect(rows[1]!.state!.reason).toMatch(/WGS84 and NAD27/);
  });

  it('previews an image whose datum pair needs a shift OLV does not carry', async () => {
    file.crs = info(4267, true);
    const s = service();
    await s.open(new File([], 'nad27.tif'));
    expect(previews[0]).toMatch(/datum transformation between NAD27 and WGS84/);
    expect(overlay.show).not.toHaveBeenCalled();
  });
});
