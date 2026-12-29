/**
 * imageLayerService.test.ts: opening a GeoTIFF over a scan draws it once,
 * places it again when the frame changes, hides it with the reason when the
 * frame stops matching, previews an image it cannot place, and removes cleanly.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ScanFrame } from '../src/app/imageLayerPlacement';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';
import { isTiffHead } from '../src/io/tiffSignature';

const rows: Array<{ state: unknown; removed: boolean; position: [number, number] | null; opts: Record<string, (...a: unknown[]) => void> }> = [];
const previews: string[] = [];
const previewNotes: string[][] = [];
vi.mock('../src/ui/imageLayerRow', () => ({
  buildImageLayerRow: (opts: Record<string, (...a: unknown[]) => void>) => {
    const row = { state: null as unknown, removed: false, position: null as [number, number] | null, opts };
    rows.push(row);
    return { element: { row: rows.length - 1, remove: () => (row.removed = true) }, setState: (s: unknown) => (row.state = s), setPosition: (k: number, n: number) => (row.position = [k, n]) };
  },
  openImagePreview: (_name: string, _img: unknown, reason: string, notes: string[]) => { previews.push(reason); previewNotes.push(notes); },
}));

const { createImageLayerService } = await import('../src/app/imageLayerService');

/** A 2 x 2 grey GeoTIFF, uncompressed, with a UTM tie point and EPSG key. */
function tinyGeoTiff(epsg: number): Blob {
  const entries: Array<[number, number, number[]]> = [
    [256, 3, [2]], [257, 3, [2]], [258, 3, [8]], [259, 3, [1]], [262, 3, [1]], [273, 4, [0]], [277, 3, [1]], [278, 3, [2]], [279, 4, [4]],
    [33550, 12, [1, 1, 0]], [33922, 12, [0, 0, 0, 500000, 4100002, 0]], [34735, 3, [1, 1, 0, 2, 1024, 0, 1, 1, 3072, 0, 1, epsg]],
  ];
  const size: Record<number, number> = { 3: 2, 4: 4, 12: 8 };
  const n = entries.length;
  const ifdAt = 8;
  let extra = ifdAt + 2 + n * 12 + 4;
  const blobs: Array<[number, Uint8Array]> = [];
  const dir = new DataView(new ArrayBuffer(2 + n * 12 + 4));
  dir.setUint16(0, n, true);
  entries.forEach(([tag, type, vals], i) => {
    const b = new Uint8Array(vals.length * size[type]!);
    const v = new DataView(b.buffer);
    vals.forEach((x, k) => (type === 3 ? v.setUint16(k * 2, x, true) : type === 4 ? v.setUint32(k * 4, x, true) : v.setFloat64(k * 8, x, true)));
    const p = 2 + i * 12;
    dir.setUint16(p, tag, true);
    dir.setUint16(p + 2, type, true);
    dir.setUint32(p + 4, vals.length, true);
    if (b.length <= 4) new Uint8Array(dir.buffer).set(b, p + 8);
    else {
      dir.setUint32(p + 8, extra, true);
      blobs.push([extra, b]);
      extra += b.length;
    }
  });
  const pixelsAt = extra;
  dir.setUint32(2 + 5 * 12 + 8, pixelsAt, true);
  const file = new Uint8Array(pixelsAt + 4);
  file.set([0x49, 0x49, 42, 0, ifdAt, 0, 0, 0]);
  file.set(new Uint8Array(dir.buffer), ifdAt);
  for (const [at, b] of blobs) file.set(b, at);
  file.set([10, 20, 30, 40], pixelsAt);
  return new File([file], 'ortho.tif');
}

/** `file` with a further directory: an internal mask of 3 x 3 pixels, which is not the image's size. */
async function withOtherSizeMask(file: Blob): Promise<File> {
  const head = new Uint8Array(await file.arrayBuffer());
  const v = new DataView(head.buffer);
  const n = v.getUint16(8, true);
  v.setUint32(8 + 2 + n * 12, head.length, true);
  const fields = [[254, 4], [256, 3], [257, 3], [262, 4]] as const;
  const dir = new DataView(new ArrayBuffer(2 + fields.length * 12 + 4));
  dir.setUint16(0, fields.length, true);
  fields.forEach(([tag, value], i) => {
    dir.setUint16(2 + i * 12, tag, true);
    dir.setUint16(4 + i * 12, 4, true);
    dir.setUint32(6 + i * 12, 1, true);
    dir.setUint32(10 + i * 12, value, true);
  });
  return new File([head, dir.buffer], 'ortho.tif');
}

const crs = (epsg: number) => resolvedFromCrsInfo({ source: 'epsg', name: `EPSG:${epsg}`, epsg, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as unknown as CrsInfo, 'las-vlr');

describe('image layer service', () => {
  let frame: ScanFrame | null;
  let bounds: [number, number, number, number] | null;
  let overlay: { show: ReturnType<typeof vi.fn>; setVisible: ReturnType<typeof vi.fn>; setOpacity: ReturnType<typeof vi.fn>; setDrawOrder: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> };
  const toasts: string[] = [];
  const framed: number[][] = [];
  const service = () =>
    createImageLayerService({
      overlayHost: () => ({ add: () => undefined, remove: () => undefined, requestFrame: () => undefined }) as never,
      loadOverlay: async () => ({ ImageLayerOverlay: function () { return overlay; } as never }),
      loadReproject: () => import('../src/app/imageReproject'),
      scanFrame: () => frame,
      scanWorldBounds: () => bounds,
      slot: () => ({ append: () => undefined }) as never,
      frameBox: (...b) => framed.push(b),
      toast: (m) => toasts.push(m),
    });

  beforeEach(() => {
    rows.length = 0;
    previews.length = 0;
    toasts.length = 0;
    framed.length = 0;
    frame = { crs: crs(32612), sourceOrigin: [500000, 4100000, 100], layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 0, sceneMaxZ: 10 };
    bounds = [500000, 4100000, 500050, 4100050];
    overlay = { show: vi.fn(), setVisible: vi.fn(), setOpacity: vi.fn(), setDrawOrder: vi.fn(), dispose: vi.fn() };
  });

  it('recognises TIFF and BigTIFF heads only', () => {
    expect(isTiffHead(Uint8Array.from([0x49, 0x49, 42, 0]))).toBe(true);
    expect(isTiffHead(Uint8Array.from([0x4d, 0x4d, 0, 43]))).toBe(true);
    expect(isTiffHead(Uint8Array.from([0x4c, 0x41, 0x53, 0x46]))).toBe(false);
  });

  it('draws the image at its place, frames it, and does not upload again for an unchanged frame', async () => {
    const s = service();
    await s.open(tinyGeoTiff(32612) as File);
    expect(overlay.show).toHaveBeenCalledTimes(1);
    const content = overlay.show.mock.calls[0]![0];
    expect(content.corners[0]).toEqual([0, 2]);
    expect(content.corners[2]).toEqual([2, 0]);
    expect(Array.from(content.rgba.subarray(0, 4))).toEqual([10, 10, 10, 255]);
    expect(framed).toHaveLength(1);
    s.replace();
    expect(overlay.show).toHaveBeenCalledTimes(1);
    frame = { ...frame!, layerOffset: [5, 0, 0] };
    s.replace();
    expect(overlay.show).toHaveBeenCalledTimes(2);
  });

  it('says in the row that an internal mask is not applied, and draws the image', async () => {
    const s = service();
    await s.open(await withOtherSizeMask(tinyGeoTiff(32612)));
    expect(overlay.show).toHaveBeenCalledTimes(1);
    expect((rows[0]!.state as { detail: string }).detail).toMatch(/, internal mask not applied \(The image mask is not the size of the image\)$/);
    await s.open(tinyGeoTiff(32612) as File);
    expect((rows[1]!.state as { detail: string }).detail).not.toContain('mask');
  });

  it('says that an image does not meet the scan, and leaves the camera on the scan', async () => {
    bounds = [506002, 4108002, 506050, 4108050];
    frame = { ...frame!, layerOffset: [5, 0, 0] };
    const s = service();
    await s.open(tinyGeoTiff(32612) as File);
    expect(overlay.show).toHaveBeenCalledTimes(1);
    expect(framed).toEqual([]);
    expect(toasts).toEqual(['ortho.tif lies outside the scan’s extent, 10.000 km away; check its georeferencing. Fit in its Layers row shows it.']);
    expect((rows[0]!.state as { detail: string }).detail).toContain('outside the scan’s extent, 10.000 km away');
    // The note follows the scan, and no message is given for an image that touches it.
    bounds = [500002, 4100002, 500050, 4100050];
    s.replace();
    expect((rows[0]!.state as { detail: string }).detail).not.toContain('outside');
    await s.open(tinyGeoTiff(32612) as File);
    expect(framed).toHaveLength(1);
    expect(toasts).toHaveLength(1);
  });

  it.each([['Web Mercator', 3857], ['World Mercator', 3395]])('gives no distance to a %s scan, whose grid metres are not ground metres', async (_name, epsg) => {
    frame = { ...frame!, crs: crs(epsg) };
    bounds = [506002, 4108002, 506050, 4108050];
    const s = service();
    await s.open(tinyGeoTiff(epsg) as File);
    expect(toasts).toEqual(['ortho.tif lies outside the scan’s extent; check its georeferencing. Fit in its Layers row shows it.']);
    expect((rows[0]!.state as { detail: string }).detail).toMatch(/outside the scan’s extent$/);
    expect(framed).toHaveLength(0);
  });

  it('hides the image with the reason when the frame stops matching', async () => {
    const s = service();
    await s.open(tinyGeoTiff(32612) as File);
    frame = { ...frame!, crs: crs(26712) };
    s.replace();
    expect(overlay.setVisible).toHaveBeenLastCalledWith(false);
    expect((rows[0]!.state as { placed: boolean; reason: string }).reason).toMatch(/datum transformation between WGS84 and NAD27/);
    frame = null;
    s.replace();
    expect((rows[0]!.state as { reason: string }).reason).toMatch(/No scan/);
  });

  it('says in the preview that a mask was not applied, and nothing without one', async () => {
    previewNotes.length = 0;
    const s = service();
    await s.open(await withOtherSizeMask(tinyGeoTiff(26712)));
    await s.open(tinyGeoTiff(26712) as File);
    expect(previewNotes).toEqual([['internal mask not applied (The image mask is not the size of the image)'], []]);
  });

  it('previews an image it cannot place, with the reason, and draws nothing', async () => {
    const s = service();
    await s.open(tinyGeoTiff(26712) as File);
    expect(previews).toHaveLength(1);
    expect(previews[0]).toMatch(/datum transformation between NAD27 and WGS84/);
    expect(overlay.show).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);
  });

  it('previews an image in the geocentric frame of the scan, and draws nothing', async () => {
    frame = { ...frame!, crs: resolvedFromCrsInfo({ source: 'epsg', name: 'EPSG:4978', epsg: 4978, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, geocentric: true } as unknown as CrsInfo, 'las-vlr') };
    const s = service();
    await s.open(tinyGeoTiff(4978) as File);
    expect(overlay.show).not.toHaveBeenCalled();
    expect(JSON.stringify(previews)).toContain('no map plane');
  });

  it('removes the layer and its row, and refuses a file that is not a GeoTIFF', async () => {
    const s = service();
    await s.open(tinyGeoTiff(32612) as File);
    rows[0]!.opts.onRemove!();
    expect(overlay.dispose).toHaveBeenCalledTimes(1);
    expect(rows[0]!.removed).toBe(true);
    await s.open(new File([new Uint8Array([0x49, 0x49, 42, 0, 1, 2])], 'broken.tif'));
    expect(toasts[0]).toMatch(/^broken\.tif: /);
  });
});

describe('image layer service with overlapping requests', () => {
  const frame: ScanFrame = { crs: crs(32612), sourceOrigin: [500000, 4100000, 100], layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 0, sceneMaxZ: 10 };
  type FakeOverlay = { show: ReturnType<typeof vi.fn>; setVisible: ReturnType<typeof vi.fn>; setOpacity: ReturnType<typeof vi.fn>; setDrawOrder: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> };
  let overlays: FakeOverlay[];
  let slot: unknown[];
  let loads: Array<() => void>;
  let toasts: string[];
  const service = (totalPixels?: number) =>
    createImageLayerService({
      ...(totalPixels === undefined ? {} : { totalPixels }),
      overlayHost: () => ({ add: () => undefined, remove: () => undefined, requestFrame: () => undefined }) as never,
      loadOverlay: () =>
        new Promise((resolve) => {
          loads.push(() =>
            resolve({
              ImageLayerOverlay: function () {
                const o = { show: vi.fn(), setVisible: vi.fn(), setOpacity: vi.fn(), setDrawOrder: vi.fn(), dispose: vi.fn() };
                overlays.push(o);
                return o;
              } as never,
            }),
          );
        }),
      loadReproject: () => import('../src/app/imageReproject'),
      scanFrame: () => frame,
      // Appending a row already in the slot moves it to the end, as in the DOM.
      slot: () => ({ append: (el: unknown) => { if (slot.includes(el)) slot.splice(slot.indexOf(el), 1); slot.push(el); } }) as never,
      frameBox: () => undefined,
      toast: (m) => toasts.push(m),
    });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const live = (): FakeOverlay[] => overlays.filter((o) => o.dispose.mock.calls.length === 0);

  beforeEach(() => {
    rows.length = 0;
    previews.length = 0;
    overlays = [];
    slot = [];
    loads = [];
    toasts = [];
  });
  const openNow = async (s: ReturnType<typeof service>, f: Blob, opacity?: number): Promise<void> => {
    const p = s.open(f as File, opacity);
    await settle();
    for (const go of loads.splice(0)) go();
    await p;
  };

  it('keeps both of two overlapping opens, drawn in the order they were opened', async () => {
    const s = service();
    const a = s.open(tinyGeoTiff(32612) as File, 0.3);
    const b = s.open(tinyGeoTiff(32612) as File, 0.7);
    await settle();
    // The second open finishes first; the first opened is still drawn under it.
    loads[1]!();
    await b;
    loads[0]!();
    await a;
    expect(s.current().map((l) => l.opacity)).toEqual([0.3, 0.7]);
    expect(rows.filter((r) => !r.removed)).toHaveLength(2);
    expect(live()).toHaveLength(2);
    const [second, first] = overlays;
    expect(first!.setDrawOrder).toHaveBeenLastCalledWith(0);
    expect(second!.setDrawOrder).toHaveBeenLastCalledWith(1);
    s.remove();
    expect(live()).toHaveLength(0);
    expect(rows.filter((r) => !r.removed)).toHaveLength(0);
  });

  it('leaves nothing behind when removed while the open is still loading', async () => {
    const s = service();
    const a = s.open(tinyGeoTiff(32612) as File);
    s.remove();
    await settle();
    for (const go of loads) go();
    await a;
    expect(rows.filter((r) => !r.removed)).toHaveLength(0);
    expect(slot).toHaveLength(0);
    expect(live()).toHaveLength(0);
    expect(s.current()).toEqual([]);
  });

  it('previews an image it cannot place while another open draws its own', async () => {
    const s = service();
    const a = s.open(tinyGeoTiff(26712) as File);
    const b = s.open(tinyGeoTiff(32612) as File);
    await settle();
    for (const go of loads) go();
    await Promise.all([a, b]);
    expect(previews).toHaveLength(1);
    expect(slot).toHaveLength(1);
    expect(rows.filter((r) => !r.removed)).toHaveLength(1);
    expect(live()).toHaveLength(1);
  });
  it('keeps a later open when the shown layer is removed with its own Remove button', async () => {
    const s = service();
    const x = s.open(tinyGeoTiff(32612) as File);
    await settle();
    for (const go of loads.splice(0)) go();
    await x;
    const y = s.open(tinyGeoTiff(32612) as File);
    rows[0]!.opts.onRemove!();
    await settle();
    for (const go of loads.splice(0)) go();
    await y;
    expect(rows[0]!.removed).toBe(true);
    expect(rows.filter((r) => !r.removed)).toHaveLength(1);
    expect(live()).toHaveLength(1);
  });

  it('keeps the shown layers when a further open fails', async () => {
    const s = service();
    const x = s.open(tinyGeoTiff(32612) as File);
    await settle();
    for (const go of loads.splice(0)) go();
    await x;
    const a = s.open(tinyGeoTiff(32612) as File);
    await settle();
    const b = s.open(new Blob([new Uint8Array([1, 2, 3, 4])]) as File);
    await b;
    for (const go of loads.splice(0)) go();
    await a;
    expect(rows.filter((r) => !r.removed)).toHaveLength(2);
    expect(rows[0]!.removed).toBe(false);
    expect(live()).toHaveLength(2);
  });

  it('lists the rows top first, says which is on top, and restacks after a Remove', async () => {
    const s = service();
    await openNow(s, tinyGeoTiff(32612));
    expect(rows[0]!.position).toEqual([1, 1]);
    await openNow(s, tinyGeoTiff(32612));
    await openNow(s, tinyGeoTiff(32612));
    // rows[2] is the last opened: listed first and drawn on top.
    expect((slot as Array<{ row: number }>).map((e) => e.row)).toEqual([2, 1, 0]);
    expect(rows.map((r) => r.position)).toEqual([[3, 3], [2, 3], [1, 3]]);
    expect(overlays.map((o) => o.setDrawOrder.mock.calls.at(-1)![0])).toEqual([0, 1, 2]);
    rows[1]!.opts.onRemove!();
    expect(overlays[1]!.dispose).toHaveBeenCalledTimes(1);
    expect(live()).toHaveLength(2);
    expect([rows[0]!.position, rows[2]!.position]).toEqual([[2, 2], [1, 2]]);
    expect(overlays[2]!.setDrawOrder).toHaveBeenLastCalledWith(1);
  });

  it('shows, hides and sets opacity on each layer from its own row', async () => {
    const s = service();
    await openNow(s, tinyGeoTiff(32612));
    await openNow(s, tinyGeoTiff(32612));
    rows[0]!.opts.onVisible!(false);
    rows[1]!.opts.onOpacity!(0.25);
    expect(overlays[0]!.setVisible).toHaveBeenLastCalledWith(false);
    expect(overlays[1]!.setVisible).toHaveBeenLastCalledWith(true);
    expect(overlays[1]!.setOpacity).toHaveBeenLastCalledWith(0.25);
    expect(overlays[0]!.setOpacity).not.toHaveBeenCalled();
    expect(s.current().map((l) => l.opacity)).toEqual([1, 0.25]);
  });

  it('refuses a fifth image layer with the reason, counting opens still loading', async () => {
    const s = service();
    for (let i = 0; i < 3; i++) await openNow(s, tinyGeoTiff(32612));
    const fourth = s.open(tinyGeoTiff(32612) as File);
    await s.open(tinyGeoTiff(32612) as File);
    expect(toasts).toEqual(['ortho.tif is not opened: at most 4 image layers are shown at once. Remove one to open another.']);
    await settle();
    for (const go of loads.splice(0)) go();
    await fourth;
    expect(live()).toHaveLength(4);
    rows[0]!.opts.onRemove!();
    await openNow(s, tinyGeoTiff(32612));
    expect(live()).toHaveLength(4);
    expect(toasts).toHaveLength(1);
  });

  it('refuses an image that would take the layers over the pixel budget, and opens it after a Remove', async () => {
    const s = service(10);
    await openNow(s, tinyGeoTiff(32612));
    await openNow(s, tinyGeoTiff(32612));
    await openNow(s, tinyGeoTiff(32612));
    expect(live()).toHaveLength(2);
    expect(toasts).toEqual(['ortho.tif is not opened: the image layers would hold 12 pixels, over the 10 kept for images. Remove a layer to open it.']);
    rows[0]!.opts.onRemove!();
    await openNow(s, tinyGeoTiff(32612));
    expect(live()).toHaveLength(2);
    expect(toasts).toHaveLength(1);
  });
});
