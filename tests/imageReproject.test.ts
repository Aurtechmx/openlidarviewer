/**
 * imageReproject.test.ts: an image in another CRS is reprojected onto the
 * scan's CRS by inverse mapping with nearest-neighbour sampling, lands where
 * the transformed coordinates say, and is refused with a reason when the CRS
 * pair, the datum or the transform does not allow it.
 */
import { describe, it, expect } from 'vitest';
import proj4 from 'proj4';
import { placeImage, planImageReprojection, type ScanFrame } from '../src/app/imageLayerPlacement';
import { reprojectImage } from '../src/app/imageReproject';
import { epsgToProj4 } from '../src/convert/epsg';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';
import type { Affine, DecodedImage } from '../src/io/geotiffRead';

const info = (epsg: number | undefined, isGeographic = false): CrsInfo =>
  ({ source: 'geotiff', name: epsg ? `EPSG:${epsg}` : 'Custom grid', epsg, linearUnit: isGeographic ? 'degree' : 'metre', linearUnitToMetres: 1, isGeographic }) as unknown as CrsInfo;
const resolved = (epsg: number | undefined, isGeographic = false) => resolvedFromCrsInfo(info(epsg, isGeographic), 'las-vlr');

/** Each pixel carries its own column and row in red and green, opaque. */
function coded(width: number, height: number, transform: Affine): DecodedImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) rgba.set([c, r, 7, 255], (r * width + c) * 4);
  }
  return { width, height, rgba, transform };
}

const fwd = (from: number, to: number, x: number, y: number): [number, number] => proj4(epsgToProj4(from)!, epsgToProj4(to)!).forward([x, y]) as [number, number];

/** The output pixel under a map point, by the output's own north-up affine. */
function pixelAt(img: DecodedImage, x: number, y: number): number[] {
  const t = img.transform!;
  const col = Math.floor((x - t.c) / t.a);
  const row = Math.floor((y - t.f) / t.e);
  const i = (row * img.width + col) * 4;
  return Array.from(img.rgba.subarray(i, i + 4));
}

const ok = async (img: DecodedImage, from: number, to: number) => {
  const out = await reprojectImage(img, from, to, { yieldToPage: async () => undefined });
  if (!out || !out.ok) throw new Error(out ? out.reason : 'stale');
  return out;
};

// 0.0002 degree pixels; lon -111 is column 50.5, lat 37 is row 40.5.
const GEO: Affine = { a: 0.0002, b: 0, c: -111.0101, d: 0, e: -0.0002, f: 37.0081 };

describe('planImageReprojection', () => {
  it('plans a geographic or projected image onto a projected scan', () => {
    expect(planImageReprojection(info(4326, true), resolved(32612))).toEqual({ ok: true, from: 4326, to: 32612 });
    expect(planImageReprojection(info(32611), resolved(32612))).toEqual({ ok: true, from: 32611, to: 32612 });
  });

  it('refuses with a plain reason when it cannot reproject', () => {
    const reason = (p: ReturnType<typeof planImageReprojection>) => (p.ok ? null : p.reason);
    expect(reason(planImageReprojection(info(undefined), resolved(32612)))).toMatch(/image coordinate reference system has no EPSG code/);
    expect(reason(planImageReprojection(info(32612), null))).toMatch(/scan coordinate reference system has no EPSG code/);
    expect(reason(planImageReprojection(info(2180), resolved(32633)))).toMatch(/no definition for EPSG:2180/);
    expect(reason(planImageReprojection(info(32612), resolved(4326, true)))).toMatch(/geographic coordinates/);
    expect(reason(planImageReprojection(info(4978), resolved(32612)))).toMatch(/geocentric/);
    // NAD27 has no datum grids here, and OLV carries no NAD83 to NAD83(2011) transformation: no shift is invented.
    expect(reason(planImageReprojection(info(26712), resolved(32612)))).toMatch(/datum transformation between NAD27 and WGS84/);
    expect(planImageReprojection(info(26912), resolved(32612))).toEqual({ ok: true, from: 26912, to: 32612 });
    expect(reason(planImageReprojection(info(26912), resolved(6341)))).toMatch(/transformation between NAD83 and NAD83\(2011\)/);
    expect(reason(planImageReprojection(info(26912), resolved(6350)))).toMatch(/transformation between NAD83 and NAD83\(2011\)/);
    expect(planImageReprojection(info(26911), resolved(26912))).toEqual({ ok: true, from: 26911, to: 26912 });
    // Krovak's datum family is not catalogued, so the need for a shift cannot be checked.
    expect(reason(planImageReprojection(info(5514), resolved(32633)))).toMatch(/datum of EPSG:5514 is not known/);
  });

  it('marks a CRS mismatch as one to plan, and keeps the same-frame refusals', () => {
    const scan: ScanFrame = { crs: resolved(32612), sourceOrigin: [500000, 4100000, 0], layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 0, sceneMaxZ: 1 };
    const p = placeImage(GEO, 100, 80, info(4326, true), scan);
    expect(p.ok).toBe(false);
    expect(!p.ok && p.crsDiffers).toBe(true);
    expect(!p.ok && p.reason).toMatch(/The image is in EPSG:4326 and the scan in EPSG:32612/);
    const y = placeImage(GEO, 100, 80, info(4326, true), { ...scan, upAxis: 'y' });
    expect(!y.ok && y.crsDiffers).toBeFalsy();
  });
});

describe('reprojectImage', () => {
  it('puts a WGS 84 image on UTM 12N where the transformed coordinates say', async () => {
    const src = coded(100, 80, GEO);
    const out = await ok(src, 4326, 32612);
    // lon -111, lat 37 on the central meridian of zone 12: E 500000, N 4094872.37.
    expect(pixelAt(out.image, 500000, 4094872.37)).toEqual([50, 40, 7, 255]);
    // Source pixel centres land on output pixels of the same colour.
    for (const [c, r] of [[0, 0], [99, 0], [0, 79], [99, 79], [31, 62], [77, 5]] as const) {
      const [x, y] = fwd(4326, 32612, GEO.c + (c + 0.5) * GEO.a, GEO.f + (r + 0.5) * GEO.e);
      expect(pixelAt(out.image, x, y)).toEqual([c, r, 7, 255]);
    }
    // About the source resolution: the same pixel count within a few per cent.
    expect(out.image.width * out.image.height).toBeGreaterThan(100 * 80 * 0.95);
    expect(out.image.width * out.image.height).toBeLessThan(100 * 80 * 1.1);
    expect(out.note).toMatch(/nearest-neighbour resampling moves each pixel by up to half a pixel/);
  });

  it('leaves the output outside the rotated footprint transparent', async () => {
    // Six degrees off the zone 11 central meridian the footprint turns by about 3.6 degrees.
    const out = await ok(coded(100, 80, GEO), 4326, 32611);
    expect(out.image.rgba[3]).toBe(0);
    expect(out.image.rgba[(out.image.width - 1) * 4 + 3]).toBe(0);
    const t = out.image.transform;
    const mid = pixelAt(out.image, t.c + (out.image.width / 2) * t.a, t.f + (out.image.height / 2) * t.e);
    expect(mid[3]).toBe(255);
  });

  it('moves an image across the UTM 11N / 12N zone boundary', async () => {
    // lon -114 lies 3 degrees from both central meridians: E mirrors about 500000, N is unchanged.
    const [e11, n11] = fwd(4326, 32611, -114, 37);
    const T: Affine = { a: 2, b: 0, c: e11 - 101, d: 0, e: -2, f: n11 + 81 };
    const out = await ok(coded(120, 90, T), 32611, 32612);
    // (e11, n11) is the centre of column 50, row 40.
    expect(pixelAt(out.image, 1_000_000 - e11, n11)).toEqual([50, 40, 7, 255]);
    for (const [c, r] of [[0, 0], [119, 89], [10, 70], [100, 3]] as const) {
      const [x, y] = fwd(32611, 32612, T.c + (c + 0.5) * T.a, T.f + (r + 0.5) * T.e);
      expect(pixelAt(out.image, x, y)).toEqual([c, r, 7, 255]);
    }
  });

  it('gives the same pixels for the identity case', async () => {
    const T: Affine = { a: 0.5, b: 0, c: 500000, d: 0, e: -0.5, f: 4100040 };
    const src = coded(64, 48, T);
    const out = await ok(src, 32612, 32612);
    expect([out.image.width, out.image.height]).toEqual([64, 48]);
    expect(out.image.transform.a).toBeCloseTo(0.5, 9);
    expect(out.image.transform.c).toBeCloseTo(500000, 6);
    expect(out.image.transform.f).toBeCloseTo(4100040, 6);
    expect(Array.from(out.image.rgba)).toEqual(Array.from(src.rgba));
  });

  it('refuses when the transform fails or the output is above the cap', async () => {
    // Latitude 90 has no Web Mercator northing.
    const polar = coded(10, 10, { a: 0.1, b: 0, c: 10, d: 0, e: -0.1, f: 90 });
    const bad = await reprojectImage(polar, 4326, 3857, { yieldToPage: async () => undefined });
    expect(bad && !bad.ok && bad.reason).toMatch(/could not be transformed from EPSG:4326 to EPSG:3857/);
    const big = await reprojectImage(coded(100, 80, GEO), 4326, 32612, { maxPixels: 1000, yieldToPage: async () => undefined });
    expect(big && !big.ok && big.reason).toMatch(/above the 1,000 pixel limit/);
    const none = await reprojectImage({ ...coded(4, 4, GEO), transform: null }, 4326, 32612);
    expect(none && !none.ok && none.reason).toMatch(/no georeferencing/);
  });

  it('works in bounded slices and stops when the request goes stale', async () => {
    let yields = 0;
    const out = await reprojectImage(coded(100, 80, GEO), 4326, 32612, { slicePixels: 500, yieldToPage: async () => void yields++ });
    expect(out?.ok).toBe(true);
    expect(yields).toBeGreaterThan(5);
    const stale = await reprojectImage(coded(100, 80, GEO), 4326, 32612, { slicePixels: 500, yieldToPage: async () => undefined, stale: () => true });
    expect(stale).toBeNull();
  });
});
