/**
 * The KML export's local → lon/lat mapper.
 *
 * Two behaviours here previously had no unit cover because the mapper lived
 * inline in `main.ts`: declining a CRS the converter cannot handle, and
 * REFUSING a point it cannot convert. The refusal is the load-bearing one —
 * this mapper used to fall back to raw easting/northing, which wrote easting
 * 500000 into a KML `<coordinates>` element as longitude 500000, and the
 * grid-range gate made that branch reachable.
 */

import { describe, it, expect } from 'vitest';
import { lonLatCrsRefusal, makeLocalToLonLat, resolveLocalToLonLat, LonLatConversionError } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { crsFromGeoTiff } from '../src/io/crs';
import { geoKeyPayload, memoryPort } from './helpers/crsTestKit';

const utm12: ResolvedCrs = {
  kind: 'projected',
  name: 'WGS 84 / UTM zone 12N',
  epsg: 32612,
  linearUnit: 'metre',
  linearUnitToMetres: 1,
  source: 'las-vlr',
  confidence: 'high',
  userConfirmed: false,
};

const geographic: ResolvedCrs = {
  ...utm12,
  kind: 'geographic',
  name: 'WGS 84',
  epsg: 4326,
  linearUnit: 'unknown',
};

describe('makeLocalToLonLat', () => {
  it('declines with no CRS at all', () => {
    expect(makeLocalToLonLat(null, [0, 0, 0])).toBeNull();
  });

  it('declines an unknown/local frame rather than inventing degrees', () => {
    expect(makeLocalToLonLat({ ...utm12, kind: 'unknown' } as ResolvedCrs, [0, 0, 0])).toBeNull();
  });

  it('converts NAD83(2011) / UTM through the proj4 path (EPSG 6330–6349)', () => {
    const nad83_2011_utm10: ResolvedCrs = { ...utm12, name: 'NAD83(2011) / UTM zone 10N', epsg: 6339 };
    const to = makeLocalToLonLat(nad83_2011_utm10, [500_000, 4_400_000, 0]);
    expect(to).not.toBeNull();
    const [lon, lat] = to!([0, 0, 0]);
    // Zone 10N central meridian is 123°W; northing 4,400,000 sits near 39.7°N.
    expect(lon).toBeCloseTo(-123, 0);
    expect(lat).toBeGreaterThan(39);
    expect(lat).toBeLessThan(40.5);
  });

  it('declines a projected CRS the converter does not handle', () => {
    // A state-plane code is projected but not UTM; the probe fails and the
    // export button stays honestly disabled instead of approximating.
    expect(
      makeLocalToLonLat({ ...utm12, epsg: 2231, name: 'NAD83 / Colorado Central' }, [500000, 4400000, 0]),
    ).toBeNull();
  });

  it('reprojects a non-UTM projected CRS (Krovák / EPSG:5514) via proj4 instead of declining', () => {
    // The scanner-comparison record (Zenodo 15421291) states EPSG:5514. The UTM probe
    // fails, so the general proj4 path takes over and produces real Czech degrees
    // rather than declining. Origin is a surveyed reference point; [0,0,0] maps to
    // its WGS84 lon/lat (authoritative PROJ: 14.38782, 50.14594).
    const krovak: ResolvedCrs = {
      ...utm12,
      name: 'S-JTSK / Krovák East-North',
      epsg: 5514,
    };
    const map = makeLocalToLonLat(krovak, [-744290.00006112, -1036243.5094764, 307]);
    expect(map).not.toBeNull();
    const [lon, lat, z] = map!([0, 0, 0]);
    expect(lon).toBeCloseTo(14.38782, 4);
    expect(lat).toBeCloseTo(50.14594, 4);
    expect(z).toBe(307); // source Z passes through unconverted
  });

  it('passes a geographic frame through with the origin restored', () => {
    const map = makeLocalToLonLat(geographic, [-111, 40, 1500]);
    expect(map).not.toBeNull();
    expect(map!([0.5, 0.25, 10])).toEqual([-110.5, 40.25, 1510]);
  });

  it('converts a UTM point to real degrees', () => {
    const map = makeLocalToLonLat(utm12, [500_000, 4_400_000, 0]);
    const [lon, lat] = map!([0, 0, 0]);
    // Easting 500000 is the central meridian of zone 12 (111°W).
    expect(lon).toBeCloseTo(-111, 5);
    expect(lat).toBeGreaterThan(39);
    expect(lat).toBeLessThan(41);
  });

  it('REFUSES a point that leaves the grid instead of emitting raw metres', () => {
    // The probe proves only the ORIGIN converts; this point's absolute easting
    // is 1550000, outside the grid, so conversion fails and the mapper must
    // throw, not return [1550000, …] as if that were a longitude.
    const map = makeLocalToLonLat(utm12, [500_000, 4_400_000, 0]);
    expect(() => map!([1_050_000, 0, 0])).toThrow(LonLatConversionError);
  });

  it('carries the converter reason in the refusal', () => {
    const map = makeLocalToLonLat(utm12, [500_000, 4_400_000, 0]);
    expect(() => map!([1_050_000, 0, 0])).toThrow(/easting/i);
  });
});

/**
 * A UTM code over coordinates that cannot be in the zone is a wrong
 * declaration. proj4 converts such coordinates all the same: a site frame near
 * 0,0 under EPSG:32612 lands at 115.49 W on the equator, and US survey foot
 * coordinates from Flagstaff, Arizona land in northern Russia.
 */
describe('a UTM scan whose origin cannot be in its zone', () => {
  const SITE = /^Easting -?\d+, northing -?\d+ is outside the UTM grid range: both are within 20 km of 0/;
  it.each([
    ['a site frame near 0,0', 32612, [0, 0, 0], SITE],
    ['US survey foot coordinates under a metre code', 32612, [1_443_566, 12_775_565, 6_900], /^Northing 12775565 is outside the UTM grid range/],
    ['Florida in feet under a metre code', 32617, [1_378_000, 9_472_000, 0], /converts to longitude -21\.82, latitude 80\.86, too far from the zone/],
    ['a place south of 80 S on the central meridian', 32758, [500_000, 1_116_000, 0], /converts to latitude -80\.0216, and UTM covers 80° S to 84° N/],
    ['a place north of 84 N in an ETRS89 zone', 25833, [500_000, 9_340_000, 0], /converts to latitude 84\.1067, and UTM covers 80° S to 84° N/],
    ['a NAD83 zone', 26912, [12, 40, 0], SITE],
    ['an easting far past the grid', 32612, [5_000_000, 4_500_000, 0], /^Easting 5000000 is outside the UTM grid range/],
    ['an ETRS89 zone', 25833, [0, 0, 0], SITE],
    ['a NAD83(2011) zone', 6341, [0, 0, 0], SITE],
    ['feet under a NAD83(2011) metre code', 6341, [1_443_566, 12_775_565, 0], /^Northing 12775565 is outside/],
    ['an easting far past a NAD83(2011) grid', 6341, [5_000_000, 4_500_000, 0], /^Easting 5000000 is outside/],
    ['a GDA94 zone', 28355, [0, 0, 0], SITE],
    ['a GDA2020 zone', 7855, [0, 0, 0], SITE],
  ] as const)('refuses %s with the reason', (_case, epsg, origin, reason) => {
    const crs: ResolvedCrs = { ...utm12, name: `EPSG:${epsg}`, epsg };
    const r = resolveLocalToLonLat(crs, origin);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toMatch(reason);
    expect(makeLocalToLonLat(crs, origin)).toBeNull();
  });

  it('refuses a point outside the zone of a code the converter does not read', () => {
    const r = resolveLocalToLonLat({ ...utm12, name: 'ETRS89 / UTM zone 33N', epsg: 25833 }, [500_000, 6_600_000, 0]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(() => r.map([-500_000, -6_600_000, 0])).toThrow(LonLatConversionError);
    expect(() => r.map([-500_000, -6_600_000, 0])).toThrow(SITE);
  });
});

/**
 * National data in one zone runs past the zone's edges, whatever the datum of
 * the code. PROJ 9.8.1, cs2cs from each code to its own geographic CRS.
 */
describe('UTM data past the edges of its zone', () => {
  const at = (epsg: number, origin: readonly number[]) => resolveLocalToLonLat({ ...utm12, name: `EPSG:${epsg}`, epsg }, origin);

  it.each([
    ['Otranto, Italy, in zone 32N', 32632, [1_309_760, 4_487_910], 18.499998616, 40.150003259],
    ['Vardo, Norway, in zone 33N', 32633, [1_097_470, 7_886_843], 31.100006665, 70.36999702],
    ['Bergen, Norway, in zone 33N', 32633, [-33_184, 6_735_343], 5.299991416, 60.400000776],
    ['Kisumu, Kenya, in zone 37N', 32637, [27_950, -11_328], 34.761695811, -0.102205803],
    ['Suva, Fiji, in zone 1S', 32701, [17_235, 7_988_335], 178.439998866, -18.140001486],
    ['Lakeba, Fiji, in zone 60S', 32760, [944_390, 7_980_375], -178.800007372, -18.220001065],
    ['Nuevo Rocafuerte, Ecuador, in zone 17S', 32717, [1_124_061, 9_897_821], -75.399996269, -0.920003616],
    ['northern Norway in ETRS89 zone 33N', 25833, [1_100_000, 7_860_000], 30.979376208, 70.132768288],
    ['Lisbon', 25829, [487_829.517, 4_285_714.73], -9.14, 38.72],
    ['Las Palmas, south of the region of ETRS89', 25828, [457_760.187, 3_108_354.621], -15.43, 28.1],
    ['Erzincan, east of the region of ETRS89', 25837, [542_835.188, 4_400_129.779], 39.5, 39.75],
    ['the Barents Sea in zone 37N', 25837, [442_229.272, 8_324_580.857], 37, 75],
    ['Adak, Alaska, west of 174 W', 6330, [524_091.849, 5_747_749.498], -176.65, 51.88],
    ['Flagstaff, Arizona', 6341, [440_830.678, 3_895_416.142], -111.65, 35.2],
    ['Perth', 28350, [392_259.362, 6_464_539.164], 115.86, -31.95],
    ['Melbourne', 7855, [320_422.82, 5_813_305.223], 144.96, -37.81],
  ] as const)('places %s', (_place, epsg, origin, lon, lat) => {
    const r = at(epsg, origin);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const q = r.map([0, 0, 0]);
    expect(q[0]).toBeCloseTo(lon, 7);
    expect(q[1]).toBeCloseTo(lat, 7);
  });

  it('places a scan that crosses easting 900,000 m', () => {
    const r = at(32633, [899_900, 7_700_000]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [west, east] = [r.map([0, 0, 0]), r.map([200, 0, 0])];
    // 200 m of grid at 69.1 N, scale 1.0016, is 0.005 degrees of longitude.
    expect(east[0] - west[0]).toBeGreaterThan(0.0048);
    expect(east[0] - west[0]).toBeLessThan(0.0052);
  });

  it('places EPSG:25838, whose zone lies outside the region of ETRS89, and says no transformation applies', () => {
    const r = at(25838, [500_000, 4_427_757]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.map([0, 0, 0])[0]).toBeCloseTo(45, 7);
    expect(r.datumCaveat).toMatch(/no ETRS89 to WGS 84 transformation was applied/);
  });
});

/**
 * The third ordinate is source Z, not an altitude.
 *
 * A horizontal reprojection proves nothing about the vertical axis, so this
 * mapper must not appear to convert one. The KML writer used to take this
 * value into a geometry tagged `absolute` — metres above mean sea level —
 * for heights that were never placed on that reference.
 */
describe('makeLocalToLonLat — vertical passthrough is explicit', () => {
  it('returns the SOURCE height unchanged when reprojecting horizontally', () => {
    const map = makeLocalToLonLat(utm12, [500_000, 4_400_000, 1_234.5]);
    expect(map!([0, 0, 10])[2]).toBe(1_244.5);
  });

  it('does not convert a foot height into metres', () => {
    const feet: ResolvedCrs = { ...utm12, verticalUnitToMetres: 0.3048 };
    const map = makeLocalToLonLat(feet, [500_000, 4_400_000, 0]);
    expect(map!([0, 0, 100])[2]).toBe(100);
  });
});

/** A place in range of the zone in metres can be another place when the numbers are feet, so the range alone does not catch it. */
describe('a scan in feet under a code in metres', () => {
  // Kauai, 159.5 W 22.05 N in zone 4N: 448407.2 m E, 2438445.8 m N (PROJ 9.8.1), given in US survey feet.
  const FEET: [number, number, number] = [1_471_149.3, 8_000_134.3, 0];
  const nad83: ResolvedCrs = { kind: 'projected', name: 'NAD83 / UTM zone 4N', epsg: 26904, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high' } as ResolvedCrs;
  const ftUs = { linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 } as const;

  it.each([
    ['whose WKT states the unit', { ...nad83, ...ftUs }, 'Assign EPSG:26904'],
    ['whose unit key contradicts the code', { ...nad83, linearUnit: 'unknown', linearUnitToMetres: 1, projLinearUnitsKey: 'us-survey-foot' }, 'Keep as LAS 1.2'],
  ] as [string, ResolvedCrs, string][])('is refused, %s', (_n, crs, way) => {
    const reason = 'EPSG:26904 is defined in metres, but the source gives its coordinates in US survey feet. '
      + `If the code is right, export with ${way} and open that file. If the unit is right, reproject the scan to WGS 84 with PROJ, GDAL or PDAL, then open the result.`;
    expect(resolveLocalToLonLat(crs, FEET)).toEqual({ ok: false, reason });
    expect(lonLatCrsRefusal(crs)).toBe(reason);
    expect(makeLocalToLonLat(crs, FEET)).toBeNull();
  });

  it('is refused in the same words once the code of the file is set in the Inspector, and placed under another code in metres', () => {
    const detected = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 26904], [3076, 9003]]), null, null);
    const service = new CrsService(memoryPort());
    const refusal = lonLatCrsRefusal(service.resolveForScan({ name: 'kauai.las', detected, source: 'las-vlr' }));
    const inspector = (epsg: number): ResolvedCrs => service.setOverride({ override: { epsg, kind: 'projected' }, detected, source: 'las-vlr' })!;
    expect(refusal).toContain('EPSG:26904 is defined in metres');
    expect(lonLatCrsRefusal(inspector(26904))).toBe(refusal);
    expect(resolveLocalToLonLat(inspector(32604), [448_407.216, 2_438_445.787, 0]).ok).toBe(true);
  });

  it('is placed when the unit key of the file cannot be read, as the code gives the unit', () => {
    const unread = { ...nad83, linearUnit: 'unknown', projLinearUnitsKey: 'unknown' } as ResolvedCrs;
    expect(resolveLocalToLonLat(unread, [448_407.216, 2_438_445.787, 0]).ok).toBe(true);
  });
});
