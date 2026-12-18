/**
 * imageLayerGdaService.test.ts: an image in GDA94 MGA zone 56 is drawn on a
 * GDA2020 MGA zone 56 scan, and the reverse, where PROJ puts it, and the layer
 * info names EPSG:8048 next to the resampling note.
 *
 * PROJ 9.8.1, PROJ_NETWORK=OFF, no grids installed (EPSG:8048 is used):
 *   echo 334368 6250948 | cs2cs -d 4 EPSG:28356 EPSG:7856  ->  334368.4778 6250949.4153
 *   echo 334368 6250948 | cs2cs -d 4 EPSG:7856 EPSG:28356  ->  334367.5222 6250946.5847
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ScanFrame } from '../src/app/imageLayerPlacement';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';

const rows: Array<{ state: { placed: boolean; reason: string | null; detail?: string } | null }> = [];
const previews: string[] = [];
vi.mock('../src/ui/imageLayerRow', () => ({
  buildImageLayerRow: () => {
    const row = { state: null };
    rows.push(row);
    return { element: { remove: () => undefined }, setState: (s: never) => (row.state = s), setPosition: () => undefined };
  },
  openImagePreview: (_name: string, _img: unknown, reason: string) => previews.push(reason),
}));

const info = (epsg: number): CrsInfo =>
  ({ source: 'geotiff', name: `EPSG:${epsg}`, epsg, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }) as unknown as CrsInfo;
// 0.25 m pixels, 41 a side; the centre of pixel (20, 20) is E 334368, N 6250948.
const MGA = { a: 0.25, b: 0, c: 334368 - 5.125, d: 0, e: -0.25, f: 6250948 + 5.125 };
const file = vi.hoisted(() => ({ crs: null as unknown }));
vi.mock('../src/io/geotiffRead', () => ({
  GeoTiffError: class extends Error {},
  readGeoTiffInfo: async () => ({ width: 41, height: 41, transform: MGA, crs: file.crs }),
  decodeGeoTiff: async () => {
    const rgba = new Uint8ClampedArray(41 * 41 * 4);
    for (let i = 0; i < 41 * 41; i++) rgba.set([i % 41, Math.floor(i / 41), 7, 255], i * 4);
    return { width: 41, height: 41, rgba, transform: MGA };
  },
}));

const { createImageLayerService } = await import('../src/app/imageLayerService');
const reprojectModule = '../src/app/imageReproject';

describe('image layer service between GDA94 and GDA2020', () => {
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
    overlay = { show: vi.fn(), setVisible: vi.fn(), setOpacity: vi.fn(), setDrawOrder: vi.fn(), dispose: vi.fn() };
  });

  const check = async (from: number, to: number, e: number, n: number) => {
    file.crs = info(from);
    frame = { crs: resolvedFromCrsInfo(info(to), 'las-vlr'), sourceOrigin: [334000, 6250000, 0], layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 0, sceneMaxZ: 10 };
    await service().open(new File([], 'mga.tif'));
    expect(previews).toEqual([]);
    expect(overlay.show).toHaveBeenCalledTimes(1);
    const shown = overlay.show.mock.calls[0]![0];
    // Top-left corner: the source corner moved by PROJ's shift, in scene coordinates, to the millimetre.
    const [tl] = shown.corners;
    expect(Math.abs(tl[0] - (MGA.c + e - 334368 - 334000))).toBeLessThan(0.001);
    expect(Math.abs(tl[1] - (MGA.f + n - 6250948 - 6250000))).toBeLessThan(0.001);
    // The PROJ point lies in the centre pixel of the drawn image.
    const col = Math.floor((e - 334000 - tl[0]) / 0.25);
    const row = Math.floor((tl[1] - (n - 6250000)) / 0.25);
    const i = (row * shown.width + col) * 4;
    expect(Array.from(shown.rgba.subarray(i, i + 4))).toEqual([20, 20, 7, 255]);
    expect(rows[0]!.state).toMatchObject({ placed: true });
    const detail = rows[0]!.state!.detail!;
    expect(detail).toMatch(new RegExp(`reprojected from EPSG:${from} to EPSG:${to}; nearest-neighbour resampling moves each pixel by up to half a pixel`));
    expect(detail).toMatch(/moved between GDA94 and GDA2020 by EPSG:8048 GDA94 to GDA2020 \(1\), the conformal 7-parameter Helmert with a stated accuracy of 0\.01 m; the distortion model is not applied/);
  };

  it('draws a GDA94 MGA 56 image on a GDA2020 MGA 56 scan', async () => {
    await check(28356, 7856, 334368.4778, 6250949.4153);
  });

  it('draws a GDA2020 MGA 56 image on a GDA94 MGA 56 scan', async () => {
    await check(7856, 28356, 334367.5222, 6250946.5847);
  });
});
