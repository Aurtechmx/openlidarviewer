/**
 * gridConvergence.test.ts: the angle between grid north and true north at the
 * scan centre, the sentence it is stated in, and the true bearing beside a
 * grid bearing.
 *
 * Reference: PROJ 9.8.1 `proj -V`, which prints the meridian convergence of a
 * point given in longitude and latitude, e.g.
 *
 *   echo "-108 49" | proj -V +proj=utm +zone=12 +datum=WGS84
 *
 * gives Easting 719413.70, Northing 5431792.86 and Convergence 2.26502720.
 * PROJ's convergence is the angle of grid north east of true north, so OLV's
 * angle of true north from grid north (clockwise positive) is its negative.
 * The national grids are given to PROJ as the bare projection on their own
 * ellipsoid (no datum shift), as the angle is a property of the projection:
 *
 *   BNG:        +proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy
 *   Lambert-93: +proj=lcc +lat_1=49 +lat_2=44 +lat_0=46.5 +lon_0=3 +x_0=700000 +y_0=6600000 +ellps=GRS80
 *   NZTM:       +proj=tmerc +lat_0=0 +lon_0=173 +k=0.9996 +x_0=1600000 +y_0=10000000 +ellps=GRS80
 *   Conus Albers: +proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=23 +lon_0=-96 +x_0=0 +y_0=0 +ellps=GRS80
 */
import { describe, it, expect } from 'vitest';
import { convergenceSentence, gridConvergenceAt, type GridConvergence } from '../src/geo/gridConvergence';
import { formatFramedBearing, trueBearingFromGrid } from '../src/render/measure/format';
import { reliefNorthNote } from '../src/ui/analyseSurfaceTiles';
import { scanConvergence, scanConvergenceNote, type ScanConvergenceSource } from '../src/app/scanConvergence';

/** id, EPSG, lon, lat, PROJ easting, northing, PROJ convergence (grid north east of true north). */
const PROJ_POINTS: readonly [string, number, number, number, number, number, number][] = [
  ['UTM 12N central meridian, 40N', 32612, -111, 40, 500000.00, 4427757.22, 0],
  ['UTM 12N east edge, 49N', 32612, -108, 49, 719413.70, 5431792.86, 2.26502720],
  ['UTM 12N west edge, 70N', 32612, -114, 70, 385526.29, 7768690.11, -2.81937983],
  ['UTM 12S east edge, 45S', 32712, -108, -45, 736446.03, 5012670.50, -2.12229972],
  ['UTM 12S west edge, 60S', 32712, -114, -60, 332705.18, 3344794.52, 2.59867269],
  ['UTM 32 in widened zone 32V, 3E 61N', 32632, 3, 61, 175799.85, 6777654.09, -5.25224531],
  ['UTM 33 in widened zone 33X, 9E 79N', 32633, 9, 79, 372410.07, 8776538.30, -5.89054599],
  ['UTM 33 in widened zone 33X, 21E 79N', 32633, 21, 79, 627589.93, 8776538.30, 5.89054599],
  ['British National Grid, 1.5E 52.5N', 27700, 1.5, 52.5, 637529.70, 294921.53, 2.77802633],
  ['Lambert-93, Strasbourg', 2154, 7.75, 48.58, 1050163.94, 6841622.72, 3.44663688],
  ['Lambert-93, Brest', 2154, -4.49, 48.39, 146341.35, 6836245.40, -5.43480216],
  ['NZTM, Gisborne', 2193, 178.02, -38.66, 2036886.85, 5708979.23, -3.14094200],
  ['NAD83(2011) / Conus Albers, Flagstaff', 6350, -111.6, 35.2, -1402077.55, 1464516.95, -9.40528320],
  ['NAD83(2011) / Conus Albers, Miami', 6350, -80, 26, 1608853.96, 463489.41, 9.64644431],
  ['NAD83 / CONUS Albers, Seattle', 5070, -122.4, 47.6, -1973122.56, 3009860.57, -15.91663310],
];

function stated(c: GridConvergence): number {
  if (c.kind !== 'stated') throw new Error(`no figure: ${c.reason}`);
  return c.trueNorthFromGridDeg;
}

describe('gridConvergenceAt agrees with PROJ', () => {
  it.each(PROJ_POINTS)('%s (EPSG:%i) within 0.001°', (_id, epsg, _lon, _lat, e, n, projConvergence) => {
    const c = gridConvergenceAt({ kind: 'projected', epsg, upIsZ: true, centre: { x: e, y: n } });
    expect(Math.abs(stated(c) - -projConvergence)).toBeLessThan(0.001);
  });
});

describe('convergenceSentence', () => {
  it('states the side in words and two decimals', () => {
    expect(convergenceSentence({ kind: 'stated', trueNorthFromGridDeg: -2.26502720 }))
      .toBe('True north is 2.27° west of grid north at the scan centre.');
    expect(convergenceSentence({ kind: 'stated', trueNorthFromGridDeg: 5.89054599 }))
      .toBe('True north is 5.89° east of grid north at the scan centre.');
    expect(convergenceSentence({ kind: 'stated', trueNorthFromGridDeg: 0.001 }))
      .toBe('True north is 0.00° from grid north at the scan centre.');
  });

  it('gives no figure for a geographic, local or unknown CRS, and says why', () => {
    const geo = gridConvergenceAt({ kind: 'geographic', epsg: 4326, upIsZ: true, centre: { x: -108, y: 49 } });
    expect(geo).toEqual({ kind: 'none', reason: 'geographic' });
    expect(convergenceSentence(geo)).toBe('No grid convergence figure: the coordinate system is geographic (longitude and latitude), so north is along the meridian.');
    const local = gridConvergenceAt({ kind: 'local', upIsZ: true, centre: { x: 0, y: 0 } });
    expect(convergenceSentence(local)).toBe('No grid convergence figure: the coordinates are a local frame, so north is the scan’s +Y axis.');
    const unknown = gridConvergenceAt({ kind: 'unknown', upIsZ: true, centre: { x: 0, y: 0 } });
    expect(convergenceSentence(unknown)).toBe('No grid convergence figure: the coordinate system is unknown, so north is the scan’s +Y axis.');
  });

  it('gives no figure for a Y-up scan, a CRS with no definition, or no position', () => {
    const yUp = gridConvergenceAt({ kind: 'projected', epsg: 32612, upIsZ: false, centre: { x: 719413.70, y: 5431792.86 } });
    expect(convergenceSentence(yUp)).toBe('No grid convergence figure: this scan is Y-up, so its horizontal axes are not a map grid.');
    const noDef = gridConvergenceAt({ kind: 'projected', epsg: 99999999, upIsZ: true, centre: { x: 500000, y: 4000000 } });
    expect(convergenceSentence(noDef)).toBe('No grid convergence figure: OLV has no projection definition for EPSG:99999999, and the coordinate system has no WKT to read one from.');
    const noEpsg = gridConvergenceAt({ kind: 'projected', epsg: null, upIsZ: true, centre: { x: 500000, y: 4000000 } });
    expect(convergenceSentence(noEpsg)).toBe('No grid convergence figure: the coordinate system has no EPSG code or WKT OLV can project with.');
    const noPos = gridConvergenceAt({ kind: 'projected', epsg: 32612, upIsZ: true, centre: null });
    expect(convergenceSentence(noPos)).toBe('No grid convergence figure: the scan’s position in its coordinate system is not known.');
  });
});

describe('true bearing beside a grid bearing', () => {
  it('subtracts the angle of true north from grid north', () => {
    // True north 2.27° west of grid: a grid bearing of 42° is 44.27° from true north.
    expect(trueBearingFromGrid(42, -2.26502720)).toBeCloseTo(44.26502720, 8);
    expect(trueBearingFromGrid(1, 2.5)).toBeCloseTo(358.5, 8);
    expect(trueBearingFromGrid(359, -2)).toBeCloseTo(1, 8);
    expect(trueBearingFromGrid(Number.NaN, 1)).toBeNaN();
  });

  it('the readout keeps the grid bearing and adds the true one', () => {
    expect(formatFramedBearing(42, 'grid', -2.26502720)).toBe('042° grid · 044° true · true N 2.27° W of grid');
    expect(formatFramedBearing(42, 'grid', null)).toBe('042° grid');
    expect(formatFramedBearing(42, 'local', -2.26502720)).toBe('042° (local axes)');
    expect(formatFramedBearing(42, 'none', -2.26502720)).toBeNull();
  });
});

describe('relief (hillshade) north note', () => {
  // A 100 x 50 grid of 2 m cells whose centre is (719413.70, 5431792.86) in EPSG:32612.
  const dtm = { cols: 100, rows: 50, cellSizeM: 2, originH1: -100, originH2: -50, horizontalEpsg: 32612 };
  const origin = { x: 719413.70, y: 5431792.86 };

  it('states the convergence at the grid centre', () => {
    expect(reliefNorthNote(dtm, { worldOrigin: origin, sceneUpAxis: 'z' }))
      .toBe('True north is 2.27° west of grid north at the scan centre.');
  });

  it('says why there is no figure', () => {
    expect(reliefNorthNote(dtm, { worldOrigin: origin, isGeographic: true })).toMatch(/^No grid convergence figure: the coordinate system is geographic/);
    expect(reliefNorthNote(dtm, { worldOrigin: origin, sceneUpAxis: 'y' })).toMatch(/Y-up/);
    expect(reliefNorthNote(dtm, { worldOrigin: null })).toMatch(/position in its coordinate system is not known/);
    expect(reliefNorthNote({ ...dtm, horizontalEpsg: null }, { worldOrigin: origin, crs: { kind: 'local' } })).toMatch(/local frame/);
    expect(reliefNorthNote({ ...dtm, horizontalEpsg: null }, null)).toMatch(/unknown/);
  });
});

describe('scan-centre convergence', () => {
  function source(patch: Partial<{ kind: 'projected' | 'geographic' | 'unknown'; epsg: number | null; origin: number[] | null; bounds: number[] | null; upIsZ: boolean }> = {}) {
    const s = { kind: 'projected' as const, epsg: 32612 as number | null, origin: [719413.70, 5431792.86, 0] as number[] | null, bounds: [-10, -20, 0, 10, 20, 5] as number[] | null, upIsZ: true, ...patch };
    let crsReads = 0;
    const src: ScanConvergenceSource = {
      crs: () => { crsReads++; return { kind: s.kind, epsg: s.epsg }; },
      sceneOrigin: () => s.origin,
      sceneBounds: () => s.bounds,
      upIsZ: () => s.upIsZ,
    };
    return { s, src, reads: () => crsReads };
  }

  it('reads the centre of the scene bounds plus the scene origin', () => {
    const { src } = source();
    expect(Math.abs(stated(scanConvergence(src)) - -2.26502720)).toBeLessThan(0.001);
  });

  it('has no position without a scene origin or bounds', () => {
    expect(scanConvergence(source({ origin: null }).src)).toEqual({ kind: 'none', reason: 'no-position', epsg: 32612 });
    expect(scanConvergence(source({ bounds: null }).src)).toEqual({ kind: 'none', reason: 'no-position', epsg: 32612 });
  });

  it('the note follows a CRS change', () => {
    const t = source();
    const note = scanConvergenceNote(t.src);
    expect(note()).toBe('True north is 2.27° west of grid north at the scan centre.');
    t.s.kind = 'geographic';
    expect(note()).toMatch(/^No grid convergence figure: the coordinate system is geographic/);
  });
});
