/**
 * imageLayerWgs84Datum.test.ts: an image moves between WGS 84 and a datum with
 * EPSG transformations to WGS 84 by the transformation PROJ selects at each
 * point, lands where PROJ 9.8.1 puts it, names the transformations and their
 * published accuracy in the layer note, and is refused when part of a NAD83
 * image lies outside every area of use. An image on British National Grid is
 * moved by the shift in the grid's own definition, and the note names it.
 *
 * Reference values are the committed PROJ answers in
 * validation/external-oracles/datum-wgs84/references/datum-to-wgs84.json
 * (PROJ 9.8.1, PROJ_NETWORK=OFF, no grids). Each is a WGS 84 longitude and
 * latitude; it is put on the WGS 84 UTM plane with proj4.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import proj4 from 'proj4';
import { planImageReprojection } from '../src/app/imageLayerPlacement';
import { reprojectImage } from '../src/app/imageReproject';
import { epsgToProj4 } from '../src/convert/epsg';
import {
  WGS84_TRANSFORMATIONS,
  applyWgs84Transformation,
  invertWgs84Transformation,
  selectWgs84Transformation,
} from '../src/geo/datumToWgs84';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';
import type { Affine, DecodedImage } from '../src/io/geotiffRead';

interface Fixture {
  geographic: { sourceEpsg: number; lon: number; lat: number; wgs84: { lon: number; lat: number } }[];
  projected: { epsg: number; easting: number; northing: number; operationUsed: string | null; wgs84: { lon: number; lat: number } }[];
}
const FIXTURE: Fixture = JSON.parse(readFileSync(
  resolve(__dirname, '../validation/external-oracles/datum-wgs84/references/datum-to-wgs84.json'), 'utf8',
));
const projected = (epsg: number) => FIXTURE.projected.find((p) => p.epsg === epsg)!;

const R = 6_371_000;
const metres = (lon1: number, lat1: number, lon2: number, lat2: number): number => {
  const dLon = ((((lon2 - lon1) % 360) + 540) % 360) - 180;
  return R * (Math.PI / 180) * Math.hypot(lat2 - lat1, dLon * Math.cos((lat1 * Math.PI) / 180));
};

const info = (epsg: number, isGeographic = false): CrsInfo =>
  ({ source: 'geotiff', name: `EPSG:${epsg}`, epsg, linearUnit: isGeographic ? 'degree' : 'metre', linearUnitToMetres: 1, isGeographic }) as unknown as CrsInfo;
const resolved = (epsg: number) => resolvedFromCrsInfo(info(epsg), 'las-vlr');
const reason = (p: ReturnType<typeof planImageReprojection>) => (p.ok ? null : p.reason);

const PX = 0.25;
const SIDE = 41;
/** A coded image whose centre pixel (20, 20) is centred on (e, n); each pixel carries its column and row. */
function codedAt(e: number, n: number, px = PX, side = SIDE): DecodedImage & { transform: Affine } {
  const half = (side / 2) * px;
  const transform: Affine = { a: px, b: 0, c: e - half, d: 0, e: -px, f: n + half };
  const rgba = new Uint8ClampedArray(side * side * 4);
  for (let r = 0; r < side; r++) for (let c = 0; c < side; c++) rgba.set([c % 256, r % 256, 7, 255], (r * side + c) * 4);
  return { width: side, height: side, rgba, transform };
}

function pixelAt(img: DecodedImage, x: number, y: number): number[] {
  const t = img.transform!;
  const i = (Math.floor((y - t.f) / t.e) * img.width + Math.floor((x - t.c) / t.a)) * 4;
  return Array.from(img.rgba.subarray(i, i + 4));
}

const run = async (img: DecodedImage, from: number, to: number) => {
  const out = await reprojectImage(img, from, to, { yieldToPage: async () => undefined });
  if (!out || !out.ok) throw new Error(out ? out.reason : 'stale');
  return out;
};

const utmWgs84 = (zone: number, south = false) => `+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
/** The oracle's WGS 84 longitude and latitude on a WGS 84 UTM plane. */
const onPlane = (def: string, lon: number, lat: number): [number, number] => proj4(def).forward([lon, lat]) as [number, number];

describe('invertWgs84Transformation', () => {
  it('undoes the geocentric translations to below 1 mm and leaves null transformations alone', () => {
    const points: [number, number][] = [[-157.86, 21.31], [-155.5, 19.6], [-160, 24.5], [178, 52], [-176.6, 51.9]];
    for (const [lon, lat] of points) {
      const t = selectWgs84Transformation(4269, lon, lat)!;
      expect(t.method).toBe('geocentric-translation');
      const [wl, wt] = applyWgs84Transformation(t, lon, lat);
      const [bl, bt] = invertWgs84Transformation(t, wl, wt);
      expect(metres(bl, bt, lon, lat)).toBeLessThan(0.001);
    }
    for (const ops of Object.values(WGS84_TRANSFORMATIONS)) {
      for (const t of ops.filter((o) => o.method === 'null')) expect(invertWgs84Transformation(t, 12.5, -33.25)).toEqual([12.5, -33.25]);
    }
  });

  it('takes the PROJ WGS 84 answer back to the NAD83 point to below 1 mm', () => {
    for (const p of FIXTURE.geographic.filter((g) => g.sourceEpsg === 4269)) {
      const t = selectWgs84Transformation(4269, p.lon, p.lat);
      if (!t) continue;
      const [lon, lat] = invertWgs84Transformation(t, p.wgs84.lon, p.wgs84.lat);
      expect(metres(lon, lat, p.lon, p.lat), `(${p.lon}, ${p.lat})`).toBeLessThan(0.001);
    }
  });
});

describe('planImageReprojection with a transformation to WGS 84', () => {
  it('plans NAD83, NAD83(2011), GDA94 and ETRS89 against WGS 84', () => {
    expect(planImageReprojection(info(26904), resolved(32604))).toEqual({ ok: true, from: 26904, to: 32604 });
    expect(planImageReprojection(info(26912), resolved(32612))).toEqual({ ok: true, from: 26912, to: 32612 });
    expect(planImageReprojection(info(6339), resolved(32610))).toEqual({ ok: true, from: 6339, to: 32610 });
    expect(planImageReprojection(info(32615), resolved(5070))).toEqual({ ok: true, from: 32615, to: 5070 });
    expect(planImageReprojection(info(28355), resolved(32755))).toEqual({ ok: true, from: 28355, to: 32755 });
    expect(planImageReprojection(info(25832), resolved(32632))).toEqual({ ok: true, from: 25832, to: 32632 });
  });

  it('refuses NAD83 against NAD83(2011), Conus Albers included', () => {
    const between = 'This needs a transformation between NAD83 and NAD83(2011) that OLV does not carry, so the image is not reprojected.';
    expect(reason(planImageReprojection(info(26915), resolved(6350)))).toBe(between);
    expect(reason(planImageReprojection(info(5070), resolved(6350)))).toBe(between);
    expect(reason(planImageReprojection(info(6350), resolved(26915)))).toBe('This needs a transformation between NAD83(2011) and NAD83 that OLV does not carry, so the image is not reprojected.');
    expect(planImageReprojection(info(6339), resolved(6350))).toEqual({ ok: true, from: 6339, to: 6350 });
    expect(planImageReprojection(info(26911), resolved(26912))).toEqual({ ok: true, from: 26911, to: 26912 });
  });

  it('refuses NAD83 and GDA94 against a datum other than WGS 84', () => {
    expect(reason(planImageReprojection(info(4269, true), resolved(2154)))).toBe('This needs a datum transformation between NAD83 and RGF93 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(26921), resolved(27700)))).toBe('This needs a datum transformation between NAD83 and OSGB36 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(28356), resolved(25832)))).toBe('This needs a datum transformation between GDA94 and ETRS89 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(25832), resolved(26915)))).toBe('This needs a datum transformation between ETRS89 and NAD83 that OLV does not carry, so the image is not reprojected.');
  });

  it('refuses CGCS2000 against another datum, as the KML and GeoJSON exports do', () => {
    // EPSG gives CGCS2000 only a ballpark offset to WGS 84.
    expect(reason(planImageReprojection(info(4490, true), resolved(32650)))).toBe('This needs a datum transformation between CGCS2000 and WGS84 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(32650), resolved(4490)))).toMatch(/geographic coordinates/);
  });

  it('leaves the other pairs as they were', () => {
    // CH1903+ and S-JTSK have no datum family in OLV.
    expect(reason(planImageReprojection(info(2056), resolved(32632)))).toMatch(/datum of EPSG:2056 is not known/);
    expect(reason(planImageReprojection(info(5514), resolved(32633)))).toMatch(/datum of EPSG:5514 is not known/);
    expect(reason(planImageReprojection(info(26712), resolved(32612)))).toMatch(/between NAD27 and WGS84/);
    expect(planImageReprojection(info(25833), resolved(3794))).toEqual({ ok: true, from: 25833, to: 3794 });
    expect(planImageReprojection(info(27700), resolved(32630))).toEqual({ ok: true, from: 27700, to: 32630 });
  });
});

describe('reprojectImage between a datum and WGS 84, against PROJ', () => {
  it('puts a NAD83 UTM 4N image in Hawaii on WGS 84 UTM 4N where PROJ puts it (EPSG:1252)', async () => {
    for (const [epsg, zone] of [[26904, 4], [26905, 5]] as const) {
      const p = projected(epsg);
      expect(p.operationUsed).toMatch(/NAD83 to WGS 84 \(3\)/);
      const [e, n] = onPlane(utmWgs84(zone), p.wgs84.lon, p.wgs84.lat);
      const src = codedAt(p.easting, p.northing);
      const out = await run(src, epsg, 32600 + zone);
      // The image moves by PROJ's shift, to the millimetre.
      expect(Math.abs(out.image.transform.c - (src.transform.c + e - p.easting)), `EPSG:${epsg}`).toBeLessThan(0.001);
      expect(Math.abs(out.image.transform.f - (src.transform.f + n - p.northing)), `EPSG:${epsg}`).toBeLessThan(0.001);
      expect(pixelAt(out.image, e, n)).toEqual([20, 20, 7, 255]);
      expect(out.note).toBe(`reprojected from EPSG:${epsg} to EPSG:${32600 + zone}; nearest-neighbour resampling moves each pixel by up to half a pixel; `
        + 'datum transformation between NAD83 and WGS 84: NAD83 to WGS 84 (3) (EPSG:1252), a geocentric translation with a published accuracy of 4 m; approximate positions (up to 4 m)');
    }
  });

  it('puts a WGS 84 UTM 4N image on NAD83 UTM 4N by the inverse', async () => {
    const p = projected(26904);
    const [e, n] = onPlane(utmWgs84(4), p.wgs84.lon, p.wgs84.lat);
    const src = codedAt(e, n);
    const out = await run(src, 32604, 26904);
    expect(Math.abs(out.image.transform.c - (src.transform.c + p.easting - e))).toBeLessThan(0.001);
    expect(Math.abs(out.image.transform.f - (src.transform.f + p.northing - n))).toBeLessThan(0.001);
    expect(pixelAt(out.image, p.easting, p.northing)).toEqual([20, 20, 7, 255]);
    expect(out.note).toMatch(/datum transformation between NAD83 and WGS 84: inverse of NAD83 to WGS 84 \(3\) \(EPSG:1252\), a geocentric translation with a published accuracy of 4 m/);
  });

  it('puts null-transformation images where PROJ puts them and names the transformation', async () => {
    const cases = [
      [26915, 32615, utmWgs84(15), 'NAD83 to WGS 84 (1) (EPSG:1188), a null transformation with a published accuracy of 4 m'],
      [6339, 32610, utmWgs84(10), 'NAD83(2011) to WGS 84 (1) (EPSG:9774), a null transformation with a published accuracy of 2 m'],
      [28355, 32755, utmWgs84(55, true), 'GDA94 to WGS 84 (1) (EPSG:1150), a null transformation with a published accuracy of 3 m'],
      [25832, 32632, utmWgs84(32), 'ETRS89 to WGS 84 (1) (EPSG:1149), a null transformation with a published accuracy of 1 m'],
    ] as const;
    for (const [epsg, to, def, clause] of cases) {
      const p = projected(epsg);
      const [e, n] = onPlane(def, p.wgs84.lon, p.wgs84.lat);
      const src = codedAt(p.easting, p.northing);
      const out = await run(src, epsg, to);
      expect(Math.abs(out.image.transform.c - (src.transform.c + e - p.easting)), `EPSG:${epsg}`).toBeLessThan(0.001);
      expect(Math.abs(out.image.transform.f - (src.transform.f + n - p.northing)), `EPSG:${epsg}`).toBeLessThan(0.001);
      expect(pixelAt(out.image, e, n), `EPSG:${epsg}`).toEqual([20, 20, 7, 255]);
      expect(out.note, `EPSG:${epsg}`).toContain(`datum transformation between `);
      expect(out.note, `EPSG:${epsg}`).toContain(`${clause}, so the longitude and latitude are unchanged`);
    }
    const gda = await run(codedAt(320000, 5900000), 28355, 32755);
    expect(gda.note).toMatch(/approximate positions \(about 2 m\): GDA94 is fixed to its tectonic plate, so its difference from WGS 84 grows each year$/);
    const nad = await run(codedAt(500000, 4427757), 26915, 32615);
    expect(nad.note).toMatch(/; NAD83 and WGS 84 differ by about 1 to 2 m \(0\.9 to 1\.6 m for NAD83\(2011\) against WGS 84 in the conterminous United States in 2026\)$/);
  });

  it('names the inverse for a WGS 84 image on a GDA94 scan', async () => {
    const out = await run(codedAt(334368, 6250948), 32756, 28356);
    expect(out.note).toMatch(/datum transformation between GDA94 and WGS 84: inverse of GDA94 to WGS 84 \(1\) \(EPSG:1150\), a null transformation with a published accuracy of 3 m/);
  });
});

/**
 * British National Grid positions on UTM zone 30N, from PROJ 9.8.1 with
 * PROJ_NETWORK=OFF: `cs2cs -f %.4f EPSG:27700 EPSG:32630`. EPSG:25830 gives the
 * same positions to 0.1 mm.
 */
const BNG_TO_UTM30: readonly (readonly [number, number, number, number])[] = [
  [530000, 180000, 699292.6820, 5709783.2103],
  [258000, 665000, 420492.0313, 6190917.5197],
  [170000, 40000, 341242.5156, 5564927.3341],
];
const BNG_SHIFT = 'OSGB36 to WGS 84 (6) (EPSG:1314), a 7-parameter Helmert shift with a published accuracy of 2 m in Great Britain and the Isle of Man';

describe('reprojectImage between British National Grid and WGS 84 or ETRS89', () => {
  const intro = (from: number, to: number) => `reprojected from EPSG:${from} to EPSG:${to}; nearest-neighbour resampling moves each pixel by up to half a pixel; `;

  it('puts the image where PROJ puts it and names the shift, its accuracy and where that holds', async () => {
    for (const [e, n, x, y] of BNG_TO_UTM30) {
      const out = await run(codedAt(e, n), 27700, 32630);
      expect(pixelAt(out.image, x, y), `${e} ${n}`).toEqual([20, 20, 7, 255]);
      expect(out.note).toBe(`${intro(27700, 32630)}datum transformation between OSGB36 and WGS 84: ${BNG_SHIFT}; approximate positions (about 2 m)`);
    }
  });

  it('names the inverse for a WGS 84 image on a British National Grid scan', async () => {
    for (const [e, n, x, y] of BNG_TO_UTM30) {
      const out = await run(codedAt(x, y), 32630, 27700);
      expect(pixelAt(out.image, e, n), `${e} ${n}`).toEqual([20, 20, 7, 255]);
      expect(out.note).toBe(`${intro(32630, 27700)}datum transformation between OSGB36 and WGS 84: inverse of ${BNG_SHIFT}; approximate positions (about 2 m)`);
    }
  });

  it('says that ETRS89 is treated as identical to WGS 84', async () => {
    const [e, n, x, y] = BNG_TO_UTM30[0]!;
    const there = await run(codedAt(e, n), 27700, 25830);
    expect(pixelAt(there.image, x, y)).toEqual([20, 20, 7, 255]);
    expect(there.note).toBe(`${intro(27700, 25830)}datum transformation between OSGB36 and WGS 84: ${BNG_SHIFT}; ETRS89 is treated as identical to WGS 84; approximate positions (about 2 m)`);
    const back = await run(codedAt(x, y), 25830, 27700);
    expect(pixelAt(back.image, e, n)).toEqual([20, 20, 7, 255]);
    expect(back.note).toContain(`inverse of ${BNG_SHIFT}; ETRS89 is treated as identical to WGS 84; approximate positions (about 2 m)`);
  });

  it('gives no size where the image lies outside the area the shift is published for', async () => {
    // Paris, from the same PROJ run: EPSG:27700 (718989.2530, -106433.9718).
    const wholly = await run(codedAt(718989.253, -106433.9718), 27700, 32630);
    expect(wholly.note).toBe(`${intro(27700, 32630)}datum transformation between OSGB36 and WGS 84: ${BNG_SHIFT}; the image lies outside that area, so the accuracy of its positions is not known`);
    // The area ends at 1.92 E: an image across that meridian off Lowestoft.
    const [e, n] = onPlane(epsgToProj4(27700)!, 1.92, 52.5);
    const partly = await run(codedAt(e, n), 27700, 32631);
    expect(partly.note).toBe(`${intro(27700, 32631)}datum transformation between OSGB36 and WGS 84: ${BNG_SHIFT}; approximate positions (about 2 m); part of the image lies outside that area, where the accuracy of its positions is not known`);
  });
});

describe('reprojectImage across the edge of an area of use', () => {
  it('moves each side of an image straddling 25.58 N in UTM 4N by its own transformation', async () => {
    const nad = epsgToProj4(26904)!;
    const [e0, n0] = proj4('+proj=longlat +datum=NAD83 +no_defs', nad).forward([-157.86, 25.58]) as [number, number];
    const src = codedAt(Math.round(e0), Math.round(n0));
    const out = await run(src, 26904, 32604);
    expect(out.note).toContain('datum transformations between NAD83 and WGS 84, each pixel taking the one PROJ selects where it lies: '
      + 'NAD83 to WGS 84 (1) (EPSG:1188), a null transformation with a published accuracy of 4 m, so the longitude and latitude are unchanged; '
      + 'NAD83 to WGS 84 (3) (EPSG:1252), a geocentric translation with a published accuracy of 4 m');
    const toLonLat = proj4(nad, '+proj=longlat +ellps=GRS80 +no_defs');
    // A pixel well south of the edge takes EPSG:1252, one well north takes EPSG:1188.
    for (const [c, r, code] of [[20, 38, 1252], [20, 2, 1188], [3, 35, 1252], [37, 4, 1188]] as const) {
      const sx = src.transform.c + (c + 0.5) * PX;
      const sy = src.transform.f - (r + 0.5) * PX;
      const [lon, lat] = toLonLat.forward([sx, sy]) as [number, number];
      const t = selectWgs84Transformation(26904, lon, lat)!;
      expect(t.epsg).toBe(code);
      const [wl, wt] = applyWgs84Transformation(t, lon, lat);
      const [x, y] = onPlane(utmWgs84(4), wl, wt);
      expect(pixelAt(out.image, x, y), `pixel (${c}, ${r})`).toEqual([c, r, 7, 255]);
    }
  });

  it('refuses a NAD83 image partly or wholly outside every area of use', async () => {
    const zone3 = epsgToProj4(26903)!;
    // West of -163.74 at 20 N no NAD83 to WGS 84 transformation applies.
    const [e, n] = proj4('+proj=longlat +datum=NAD83 +no_defs', zone3).forward([-163.74, 20]) as [number, number];
    const partly = await reprojectImage(codedAt(e, n), 26903, 32603, { yieldToPage: async () => undefined });
    expect(partly && !partly.ok && partly.reason).toBe('Part of the image lies outside the area of use of every EPSG transformation between NAD83 and WGS 84, so it is not reprojected.');
    // Puerto Rico: the oracle records no operation at (-66.1, 18.4).
    const [pe, pn] = proj4('+proj=longlat +datum=NAD83 +no_defs', epsgToProj4(26920)!).forward([-66.1, 18.4]) as [number, number];
    const wholly = await reprojectImage(codedAt(pe, pn), 26920, 32620, { yieldToPage: async () => undefined });
    expect(wholly && !wholly.ok && wholly.reason).toBe('The image lies outside the area of use of every EPSG transformation between NAD83 and WGS 84, so it is not reprojected.');
  });

  it('reprojects an ETRS89 image across the edge of its area of use and says where none applies', async () => {
    const lonlat = '+proj=longlat +ellps=GRS80 +no_defs';
    // Slovenia 1996 west edge at 13.38 E; ETRS89 to WGS 84 (1) west edge at 16.1 W.
    for (const [epsg, to, lon, lat, clause] of [
      [3794, 32633, 13.38, 46, 'Slovenia 1996 to WGS 84 (1) (EPSG:15976)'],
      [25828, 32628, -16.1, 40, 'ETRS89 to WGS 84 (1) (EPSG:1149)'],
    ] as const) {
      const [e, n] = proj4(lonlat, epsgToProj4(epsg)!).forward([lon, lat]) as [number, number];
      const out = await run(codedAt(e, n), epsg, to);
      expect(out.note, `EPSG:${epsg}`).toContain(`datum transformation between ETRS89 and WGS 84: ${clause}, a null transformation with a published accuracy of 1 m`);
      expect(out.note, `EPSG:${epsg}`).toContain('; no EPSG transformation to WGS 84 applies to part of the image, where ETRS89 is treated as identical to WGS 84; approximate positions (about 1 m)');
    }
    // The Canary Islands lie south of 33.26 N, outside ETRS89 to WGS 84 (1).
    const [ce, cn] = proj4(lonlat, epsgToProj4(25828)!).forward([-15.5, 28.1]) as [number, number];
    const canary = await run(codedAt(ce, cn), 25828, 32628);
    expect(canary.note).toContain('; no EPSG transformation between ETRS89 and WGS 84 applies where the image lies, so ETRS89 is treated there as identical to WGS 84; approximate positions (about 1 m)');
    expect(canary.note).not.toMatch(/EPSG:\d{4,5}\)/);
  });
});
