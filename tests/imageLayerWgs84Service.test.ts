/**
 * imageLayerWgs84Service.test.ts: a NAD83 UTM 4N image in Hawaii is drawn on a
 * WGS 84 UTM 4N scan where PROJ puts it, and an ETRS89 UTM 32N image on a
 * WGS 84 UTM 32N scan; the layer info names the EPSG transformation to WGS 84
 * and its published accuracy next to the resampling note.
 *
 * The PROJ 9.8.1 answers (PROJ_NETWORK=OFF, no grids) are in
 * validation/external-oracles/datum-wgs84/references/datum-to-wgs84.json:
 *   EPSG:26904 (618000, 2357000)  ->  lon -157.862294172692, lat 21.311056323827
 *   EPSG:25832 (500000, 5540000)  ->  lon 9, lat 50.01231551973
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import proj4 from 'proj4';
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
// 0.25 m pixels, 41 a side; the centre of pixel (20, 20) is on (file.e, file.n).
const file = vi.hoisted(() => ({ crs: null as unknown, e: 0, n: 0 }));
const affine = () => ({ a: 0.25, b: 0, c: file.e - 5.125, d: 0, e: -0.25, f: file.n + 5.125 });
vi.mock('../src/io/geotiffRead', () => ({
  GeoTiffError: class extends Error {},
  readGeoTiffInfo: async () => ({ width: 41, height: 41, transform: affine(), crs: file.crs }),
  decodeGeoTiff: async () => {
    const rgba = new Uint8ClampedArray(41 * 41 * 4);
    for (let i = 0; i < 41 * 41; i++) rgba.set([i % 41, Math.floor(i / 41), 7, 255], i * 4);
    return { width: 41, height: 41, rgba, transform: affine() };
  },
}));

const { createImageLayerService } = await import('../src/app/imageLayerService');
const reprojectModule = '../src/app/imageReproject';

describe('image layer service between a datum and WGS 84', () => {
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

  const check = async (from: number, to: number, e0: number, n0: number, lon: number, lat: number, zone: number): Promise<string> => {
    file.crs = info(from);
    file.e = e0;
    file.n = n0;
    const origin: [number, number, number] = [Math.round(e0 / 1000) * 1000, Math.round(n0 / 1000) * 1000, 0];
    frame = { crs: resolvedFromCrsInfo(info(to), 'las-vlr'), sourceOrigin: origin, layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 0, sceneMaxZ: 10 };
    await service().open(new File([], 'image.tif'));
    expect(previews).toEqual([]);
    expect(overlay.show).toHaveBeenCalledTimes(1);
    const shown = overlay.show.mock.calls[0]![0];
    const [e, n] = proj4(`+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs`).forward([lon, lat]) as [number, number];
    // Top-left corner: the source corner moved by PROJ's shift, in scene coordinates, to the millimetre.
    const [tl] = shown.corners;
    expect(Math.abs(tl[0] - (e0 - 5.125 + e - e0 - origin[0]))).toBeLessThan(0.001);
    expect(Math.abs(tl[1] - (n0 + 5.125 + n - n0 - origin[1]))).toBeLessThan(0.001);
    const col = Math.floor((e - origin[0] - tl[0]) / 0.25);
    const row = Math.floor((tl[1] - (n - origin[1])) / 0.25);
    const i = (row * shown.width + col) * 4;
    expect(Array.from(shown.rgba.subarray(i, i + 4))).toEqual([20, 20, 7, 255]);
    expect(rows[0]!.state).toMatchObject({ placed: true });
    const detail = rows[0]!.state!.detail!;
    expect(detail).toMatch(new RegExp(`reprojected from EPSG:${from} to EPSG:${to}; nearest-neighbour resampling moves each pixel by up to half a pixel`));
    return detail;
  };

  it('draws a NAD83 UTM 4N image in Hawaii on a WGS 84 UTM 4N scan by EPSG:1252', async () => {
    const detail = await check(26904, 32604, 618000, 2357000, -157.862294172692, 21.311056323827, 4);
    expect(detail).toMatch(/datum transformation between NAD83 and WGS 84: NAD83 to WGS 84 \(3\) \(EPSG:1252\), a geocentric translation with a published accuracy of 4 m; approximate positions \(up to 4 m\)$/);
  });

  it('draws an ETRS89 UTM 32N image on a WGS 84 UTM 32N scan by EPSG:1149', async () => {
    const detail = await check(25832, 32632, 500000, 5540000, 9, 50.01231551973, 32);
    expect(detail).toMatch(/datum transformation between ETRS89 and WGS 84: ETRS89 to WGS 84 \(1\) \(EPSG:1149\), a null transformation with a published accuracy of 1 m, so the longitude and latitude are unchanged/);
  });
});
