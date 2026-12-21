/**
 * gdaHelmert.test.ts: GDA94 to GDA2020 by EPSG:8048 matches PROJ 9.8.1 to the
 * millimetre, and an image moves between GDA94 and GDA2020 MGA zones where
 * PROJ puts it. NAD27, NAD83 against ETRS89 and NAD83 against NAD83(2011)
 * stay refused with their reasons.
 *
 * Reference values come from PROJ 9.8.1 with PROJ_NETWORK=OFF and no grids
 * installed, so the only usable operation is EPSG:8048 (`projinfo -s EPSG:4283
 * -t EPSG:7844 --spatial-test intersects` lists it first, at 0.01 m):
 *
 *   cs2cs -d 10 EPSG:4283 EPSG:7844   (and EPSG:7844 EPSG:4283)
 *   cs2cs -d 4 EPSG:283zz EPSG:78zz   (and EPSG:78zz EPSG:283zz)
 *
 * The geographic values agree with `cct -d 10` on the explicit pipeline from
 * `projinfo -o PROJ EPSG:8048` to every printed digit.
 */
import { describe, it, expect } from 'vitest';
import { gda2020ToGda94, gda94ToGda2020, GDA94_TO_GDA2020 } from '../src/geo/gdaHelmert';
import { planImageReprojection } from '../src/app/imageLayerPlacement';
import { reprojectImage } from '../src/app/imageReproject';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';
import type { Affine, DecodedImage } from '../src/io/geotiffRead';

/** Metres per degree of latitude, and of longitude at `lat`, near enough to read millimetres. */
const metres = (dLat: number, dLon: number, lat: number): number => Math.hypot(dLat * 111_000, dLon * 111_320 * Math.cos((lat * Math.PI) / 180));

// [name, GDA94 lat, lon, cs2cs EPSG:4283 EPSG:7844 lat, lon, cs2cs EPSG:7844 EPSG:4283 lat, lon]
const GEOGRAPHIC: readonly (readonly [string, number, number, number, number, number, number])[] = [
  ['Perth', -31.9505, 115.8605, -31.9504866068, 115.8605107054, -31.9505133932, 115.8604892946],
  ['Darwin', -12.4634, 130.8456, -12.4633861197, 130.8456087098, -12.4634138803, 130.8455912902],
  ['Sydney', -33.8688, 151.2093, -33.8687873169, 151.2093054298, -33.8688126831, 151.2092945702],
  ['Hobart', -42.8821, 147.3272, -42.8820870401, 147.3272048517, -42.8821129599, 147.3271951483],
  ['Adelaide', -34.9285, 138.6007, -34.9284864687, 138.6007072435, -34.9285135313, 138.6006927565],
];

// [zone, E, N, cs2cs EPSG:283zz EPSG:78zz E, N, cs2cs EPSG:78zz EPSG:283zz E, N]
const MGA: readonly (readonly [number, number, number, number, number, number, number])[] = [
  [50, 392307, 6464484, 392307.9962, 6464485.4953, 392306.0038, 6464482.5047], // Perth
  [52, 700592, 8621506, 700592.9576, 8621507.529, 700591.0424, 8621504.471], // Darwin
  [56, 334368, 6250948, 334368.4778, 6250949.4153, 334367.5222, 6250946.5847], // Sydney
  [55, 526720, 5252225, 526720.4018, 5252226.4376, 526719.5982, 5252223.5624], // Hobart
  [54, 280847, 6132257, 280847.6257, 6132258.5169, 280846.3743, 6132255.4831], // Adelaide
];

describe('GDA94 to GDA2020 by EPSG:8048', () => {
  it('carries the parameters PROJ gives for EPSG:8048', () => {
    expect(GDA94_TO_GDA2020).toMatchObject({
      epsg: 8048, accuracyMetres: 0.01,
      tx: 0.06155, ty: -0.01087, tz: -0.04019,
      rxArcsec: -0.0394924, ryArcsec: -0.0327221, rzArcsec: -0.0328979, scalePpm: -0.009994,
    });
  });

  it('matches PROJ to the millimetre in both directions across Australia', () => {
    let worst = 0;
    for (const [, lat, lon, fLat, fLon, rLat, rLon] of GEOGRAPHIC) {
      const [lonF, latF] = gda94ToGda2020(lon, lat);
      const [lonR, latR] = gda2020ToGda94(lon, lat);
      worst = Math.max(worst, metres(latF - fLat, lonF - fLon, lat), metres(latR - rLat, lonR - rLon, lat));
    }
    // PROJ prints 10 decimals of a degree, about 0.01 mm.
    expect(worst).toBeLessThan(0.001);
  });

  it('moves points by about 1.5 to 1.8 m, and back to where they started', () => {
    for (const [, lat, lon] of GEOGRAPHIC) {
      const [lon2, lat2] = gda94ToGda2020(lon, lat);
      const shift = metres(lat2 - lat, lon2 - lon, lat);
      expect(shift).toBeGreaterThan(1.4);
      expect(shift).toBeLessThan(1.9);
      const [lon3, lat3] = gda2020ToGda94(lon2, lat2);
      expect(metres(lat3 - lat, lon3 - lon, lat)).toBeLessThan(1e-6);
    }
  });
});

const info = (epsg: number, isGeographic = false): CrsInfo =>
  ({ source: 'geotiff', name: `EPSG:${epsg}`, epsg, linearUnit: isGeographic ? 'degree' : 'metre', linearUnitToMetres: 1, isGeographic }) as unknown as CrsInfo;
const resolved = (epsg: number) => resolvedFromCrsInfo(info(epsg), 'las-vlr');

describe('planImageReprojection between GDA94 and GDA2020', () => {
  it('plans MGA and geographic GDA94 against GDA2020 MGA', () => {
    expect(planImageReprojection(info(28356), resolved(7856))).toEqual({ ok: true, from: 28356, to: 7856 });
    expect(planImageReprojection(info(7856), resolved(28356))).toEqual({ ok: true, from: 7856, to: 28356 });
    expect(planImageReprojection(info(4283, true), resolved(7855))).toEqual({ ok: true, from: 4283, to: 7855 });
    expect(planImageReprojection(info(7844, true), resolved(28350))).toEqual({ ok: true, from: 7844, to: 28350 });
  });

  it('keeps the other datum pairs refused with their reasons', () => {
    const reason = (p: ReturnType<typeof planImageReprojection>) => (p.ok ? null : p.reason);
    expect(reason(planImageReprojection(info(26712), resolved(32612)))).toBe('This needs a datum transformation between NAD27 and WGS84 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(26912), resolved(25832)))).toBe('This needs a datum transformation between NAD83 and ETRS89 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(26912), resolved(6341)))).toBe('This needs a transformation between NAD83 and NAD83(2011) that OLV does not carry, so the image is not reprojected.');
  });
});

const PX = 0.25;
const SIDE = 41;
/** A coded image whose centre pixel (20, 20) is centred on (e, n). */
function codedAt(e: number, n: number): DecodedImage & { transform: Affine } {
  const half = (SIDE / 2) * PX;
  const transform: Affine = { a: PX, b: 0, c: e - half, d: 0, e: -PX, f: n + half };
  const rgba = new Uint8ClampedArray(SIDE * SIDE * 4);
  for (let r = 0; r < SIDE; r++) for (let c = 0; c < SIDE; c++) rgba.set([c, r, 7, 255], (r * SIDE + c) * 4);
  return { width: SIDE, height: SIDE, rgba, transform };
}

function pixelAt(img: DecodedImage, x: number, y: number): number[] {
  const t = img.transform!;
  const i = (Math.floor((y - t.f) / t.e) * img.width + Math.floor((x - t.c) / t.a)) * 4;
  return Array.from(img.rgba.subarray(i, i + 4));
}

describe('reprojectImage between GDA94 and GDA2020 MGA zones', () => {
  const run = async (img: DecodedImage, from: number, to: number) => {
    const out = await reprojectImage(img, from, to, { yieldToPage: async () => undefined });
    if (!out || !out.ok) throw new Error(out ? out.reason : 'stale');
    return out;
  };

  it('puts a GDA94 MGA image on GDA2020 MGA where PROJ puts it', async () => {
    for (const [zone, e, n, fe, fn] of MGA) {
      const src = codedAt(e, n);
      const out = await run(src, 28300 + zone, 7800 + zone);
      // The whole image moves by PROJ's shift at its centre, to the millimetre.
      expect(Math.abs(out.image.transform.c - (src.transform.c + fe - e))).toBeLessThan(0.001);
      expect(Math.abs(out.image.transform.f - (src.transform.f + fn - n))).toBeLessThan(0.001);
      expect(out.image.transform.a).toBeCloseTo(PX, 6);
      expect(pixelAt(out.image, fe, fn)).toEqual([20, 20, 7, 255]);
      expect(out.note).toMatch(/nearest-neighbour resampling moves each pixel by up to half a pixel/);
      expect(out.note).toMatch(/moved between GDA94 and GDA2020 by EPSG:8048 GDA94 to GDA2020 \(1\), the conformal 7-parameter Helmert with a stated accuracy of 0\.01 m; the distortion model is not applied/);
    }
  });

  it('puts a GDA2020 MGA image on GDA94 MGA where PROJ puts it', async () => {
    for (const [zone, e, n, , , re, rn] of MGA) {
      const src = codedAt(e, n);
      const out = await run(src, 7800 + zone, 28300 + zone);
      expect(Math.abs(out.image.transform.c - (src.transform.c + re - e))).toBeLessThan(0.001);
      expect(Math.abs(out.image.transform.f - (src.transform.f + rn - n))).toBeLessThan(0.001);
      expect(pixelAt(out.image, re, rn)).toEqual([20, 20, 7, 255]);
      expect(out.note).toMatch(/EPSG:8048/);
    }
  });

  it('adds no datum note within one datum', async () => {
    const out = await run(codedAt(334368, 6250948), 28356, 28356);
    expect(out.note).not.toMatch(/EPSG:8048/);
  });
});
