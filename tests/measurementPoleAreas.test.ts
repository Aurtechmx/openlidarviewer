/**
 * Areas and volumes whose boundary encircles a pole, has a vertex at one, or
 * has an edge through one.
 *
 * A ring that winds once round the Earth's axis is written cut at the 180°
 * meridian and closed along ±180° and the latitude of the pole on the side
 * that holds the measured area (90° or -90°), in the GeoJSON as a Polygon (a
 * MultiPolygon when the ring crosses 180° more than once) and in the KML as
 * Polygons. That side is the one bounded in the source plan, so a ring that
 * reaches or crosses the equator is written too. A vertex at a pole that the
 * source frame holds as one point is written as two vertices at the pole, on
 * the meridians of the edges that meet there. An edge through a pole, in a
 * frame that holds the pole as one point, gets a vertex at the pole that is
 * written the same way, on the meridians of the edge ends. Every ring is closed and
 * counterclockwise, inside -180 to 180 and -90 to 90, and carries a note that
 * the edges along 180° and the pole are added. The measured values are the
 * ones written for the same ring away from the pole. A ring whose side is not
 * decided, that winds round a pole more than once, or that passes through
 * both poles keeps null geometry and its reason. In a frame that holds the
 * pole as a line, edges 180° apart are written as drawn.
 */

import { describe, it, expect } from 'vitest';
import {
  antimeridianRingParts,
  measurementsToGeoJSON,
  POLE_RING_WITHHELD,
  POLE_VERTEX_WITHHELD,
  POLE_WINDING_WITHHELD,
  type MeasurementExportContext,
} from '../src/export/measurementExport';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';

type Feature = { geometry: { type: string; coordinates: unknown } | null; properties: Record<string, unknown> };
type Map3 = (p: readonly [number, number, number]) => [number, number, number];

const identity: Map3 = (p) => [p[0], p[1], p[2]];
const deg = (r: number): number => (r * 180) / Math.PI;
/** Local x/y round the North Pole, longitude by bearing. */
const north: Map3 = (p) => [deg(Math.atan2(p[1], p[0])), 90 - Math.hypot(p[0], p[1]), p[2]];
/** Local x/y round the South Pole, longitude by bearing. */
const south: Map3 = (p) => [deg(Math.atan2(p[1], p[0])), -90 + Math.hypot(p[0], p[1]), p[2]];
/** The local point that {@link north} places at a longitude and latitude. */
const at = (lon: number, lat: number, z = 0): Vec3 => [(90 - lat) * Math.cos((lon * Math.PI) / 180), (90 - lat) * Math.sin((lon * Math.PI) / 180), z];
/** Local points as degree offsets from (20°E, 10°N). */
const away: Map3 = (p) => [20 + p[0], 10 + p[1], p[2]];

function features(ms: Measurement[], map: Map3, withAltitude = false, sourceHeights = false): Feature[] {
  const ctx: MeasurementExportContext = {
    toOutput: (p) => [p[0], p[1], p[2]], up: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
    lonLat: { map, withAltitude, altitudeNote: '', datumCaveat: null, ...(sourceHeights ? { sourceHeights: { verticalDatum: null, unit: 'metre' } } : {}) },
  };
  return (JSON.parse(measurementsToGeoJSON(ms, ctx)) as { features: Feature[] }).features;
}

const kml = (ms: Measurement[], over: Partial<KmlExportInput> = {}): string => buildKml({
  annotations: [], measurements: ms, viewpoints: [], crsName: 'WGS 84', unitLabel: 'm', up: [0, 0, 1], unitToMetres: 1,
  verticalUnitToMetres: 1, verticalDatum: null, toLonLat: identity, notSurveyGradeNote: 'Estimates only.', ...over,
});
const kmlRings = (text: string): number[][][] =>
  [...text.matchAll(/<LinearRing>[\s\S]*?<coordinates>([^<]+)<\/coordinates>/g)].map((m) =>
    m[1].trim().split(/\s+/).map((t) => t.split(',').map(Number)));
const ring = (id: string, points: Vec3[], kind: Measurement['kind'] = 'area'): Measurement => ({ id, kind, name: id, closed: true, points });

/** The exterior rings of a Polygon or MultiPolygon. */
function rings(f: Feature): number[][][] {
  const g = f.geometry!;
  return g.type === 'Polygon' ? [(g.coordinates as number[][][])[0]] : (g.coordinates as number[][][][]).map((p) => p[0]);
}

/** Signed planar area of a closed ring in longitude/latitude. */
function shoelace(r: number[][]): number {
  let a = 0;
  for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
  return a / 2;
}

/** Each ring closed, counterclockwise, no repeated vertex, inside the lon/lat range; returns the sorted areas. */
function validAreas(rs: number[][][]): number[] {
  for (const r of rs) {
    expect(r.length).toBeGreaterThanOrEqual(4);
    expect(r[0]).toEqual(r[r.length - 1]);
    const open = r.slice(0, -1).map((q) => `${q[0]},${q[1]}`);
    expect(new Set(open).size).toBe(open.length);
    for (const q of r) {
      expect(Math.abs(q[0])).toBeLessThanOrEqual(180);
      expect(Math.abs(q[1])).toBeLessThanOrEqual(90);
    }
    expect(shoelace(r)).toBeGreaterThan(0);
  }
  return rs.map(shoelace).sort((a, b) => a - b);
}

// A square of side 2 round the pole: every vertex 2^0.5 degrees from it.
const SQUARE: Vec3[] = [[1, 1, 0], [-1, 1, 0], [-1, -1, 0], [1, -1, 0]];
// A diamond with one vertex on the 180° meridian, 1 degree from the pole.
const DIAMOND: Vec3[] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
// Round the North Pole near 80°N, crossing 180° three times: east at 80°N,
// back west at 82°N, east again at 84°N. 3300 square degrees lie between it
// and the pole: 3280 in one part and a 10 by 2 degree part east of 180°.
const WIGGLE: Vec3[] = [
  at(150, 80), at(-170, 80), at(-170, 82), at(170, 82), at(170, 84), at(-150, 84), at(-60, 80), at(60, 80),
];
// Round the North Pole with vertices at 10°S and 10°N. 360 by 90 square
// degrees lie between it and the pole.
const EQUATOR: Vec3[] = [at(45, -10), at(135, 10), at(-135, -10), at(-45, 10)];
// Round the North Pole of the source frame with every vertex at 10°S: the
// bounded side holds the North Pole, 360 by 100 square degrees.
const SOUTHERN: Vec3[] = [at(45, -10), at(135, -10), at(-135, -10), at(-45, -10)];
// A vertex at the pole, its edges along the meridians 0° and 90°: 90 square degrees.
const TRIANGLE: Vec3[] = [[0, 0, 7], at(0, 89, 3), at(90, 89, 5)];
// A vertex at the pole with 300° of longitude inside the ring there, from
// 30° east round to 30° west, at 85°N: 750 square degrees each side of 180°.
const PACMAN: Vec3[] = [[0, 0, 0], at(30, 85), at(150, 85), at(-150, 85), at(-30, 85)];
// A vertex at the pole, its edges along 170°E and 170°W: 50 square degrees each side of 180°.
const WEDGE: Vec3[] = [[0, 0, 0], at(170, 85), at(-170, 85)];
// A pentagram round the pole: it winds round it twice.
const STAR: Vec3[] = [0, 144, 288, 72, 216].map((lon) => at(lon, 80));
/** Polar x/y where the conversion turns orientation between radius 1 and 2. */
const folded: Map3 = (p) => {
  const r = Math.hypot(p[0], p[1]);
  return [deg(Math.atan2(p[1], p[0])), 80 + 5 * (r - 1.5) ** 2, p[2]];
};
const FOLDED: Vec3[] = [[1, 0, 0], [0, 2, 0], [-1, 0, 0], [0, -2, 0]];
/**
 * Local x/y as longitude and latitude in degrees on a sphere turned so that
 * the North Pole is at (0, 0) and the South Pole at (180, 0).
 */
const turned: Map3 = (p) => {
  const [l, f] = [(p[0] * Math.PI) / 180, (p[1] * Math.PI) / 180];
  const v = [Math.cos(f) * Math.cos(l), Math.cos(f) * Math.sin(l), Math.sin(f)];
  const [x, y, z] = [-v[2], v[1], v[0]];
  return [deg(Math.atan2(y, x)), Math.abs(z) >= 1 - 1e-15 ? 90 * Math.sign(z) : deg(Math.asin(z)), p[2]];
};
const BOTH_POLES: Vec3[] = [[0, 0, 0], [90, 10, 0], [180, 0, 0], [90, -10, 0]];
// An edge from 180° to 0° through the pole, with no vertex there. The part of
// the cap between 0° and 180° east and the pole is inside: 270 square degrees.
const THROUGH: Vec3[] = [at(0, 89, 4), at(90, 88, 5), at(180, 89, 6)];
/** Polar x/y where latitude falls from the pole, rises between radius 0.59 and 1.41, then falls again. */
const kinked: Map3 = (p) => {
  const r = Math.hypot(p[0], p[1]);
  return [deg(Math.atan2(p[1], p[0])), 90 - (r - 1.2 * r * r + 0.4 * r ** 3), p[2]];
};
// An edge through the pole of {@link kinked} from radius 1 at 180° to radius 1 at 0°.
const KINKED: Vec3[] = [[1, 0, 0], [0, 2, 0], [-1, 0, 0]];
// An edge from 180° at 88°N to 0° at 89°N that passes through the pole two
// thirds of the way along, with no vertex there: 315 square degrees.
const OFFSET: Vec3[] = [at(0, 89, 4), at(90, 88, 5), at(180, 88, 7)];
/** Local x/y in metres round the North Pole, 100 km to a degree of latitude, longitude by bearing. */
const northMetres: Map3 = (p) => [deg(Math.atan2(p[1], p[0])), 90 - Math.hypot(p[0], p[1]) / 1e5, p[2]];
/** The local point in metres at a bearing and a distance from the pole. */
const atMetres = (lon: number, r: number): Vec3 => [r * Math.cos((lon * Math.PI) / 180), r * Math.sin((lon * Math.PI) / 180), 0];

describe('measurement GeoJSON: an area round a pole', () => {
  it.each([['counterclockwise', SQUARE], ['clockwise', SQUARE.slice().reverse()]])('a square round the North Pole drawn %s is one polygon closed along 180° and 90°N', (_k, points) => {
    const [f] = features([ring('sq', points)], north);
    expect(f.geometry!.type).toBe('Polygon');
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(360 * Math.SQRT2, 5)]);
    expect(r).toContainEqual([180, 90]);
    expect(r).toContainEqual([-180, 90]);
    expect(r.slice(0, -1).filter((q) => Math.abs(q[0]) === 180 && q[1] < 90).map((q) => q[0]).sort()).toEqual([-180, 180]);
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(f.properties.geometry_note).toMatch(/encircles the North Pole.*latitude 90°.*not a measured boundary.*measured values are unchanged/s);
  });

  it('a square round the South Pole is one polygon closed along 180° and 90°S', () => {
    const [f] = features([ring('sq', SQUARE)], south);
    expect(f.geometry!.type).toBe('Polygon');
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(360 * Math.SQRT2, 5)]);
    expect(r).toContainEqual([180, -90]);
    expect(r).toContainEqual([-180, -90]);
    expect(Math.max(...r.map((q) => q[1]))).toBeCloseTo(-90 + Math.SQRT2, 7);
    expect(f.properties.geometry_note).toMatch(/encircles the South Pole.*latitude -90°/s);
  });

  it('a vertex on the 180° meridian is kept at 180° and the ring stays one polygon', () => {
    for (const [map, lat] of [[north, 90], [south, -90]] as const) {
      const [f] = features([ring('d', DIAMOND)], map);
      expect(f.geometry!.type).toBe('Polygon');
      const [r] = rings(f);
      expect(validAreas([r])).toEqual([expect.closeTo(360, 6)]);
      expect(r).toContainEqual([180, lat - Math.sign(lat)]);
      expect(r).toContainEqual([-180, lat - Math.sign(lat)]);
    }
  });

  it('a ring that crosses 180° three times is a MultiPolygon of the cap and the part east of 180°', () => {
    const [f] = features([ring('w', WIGGLE)], north);
    expect(f.geometry!.type).toBe('MultiPolygon');
    expect(validAreas(rings(f))).toEqual([20, 3280].map((a) => expect.closeTo(a, 6)));
    expect(rings(f)[0].length < rings(f)[1].length ? rings(f)[0] : rings(f)[1]).toHaveLength(5);
    expect(f.properties.geometry_note).toMatch(/North Pole/);
  });

  it('the measured values are the ones written for the same ring away from the pole', () => {
    const local: Vec3[] = [[1, 1, 5], [-1, 1, 6], [-1, -1, 7], [1, -1, 8]];
    for (const kind of ['area', 'volume'] as const) {
      const [pole] = features([ring('v', local, kind)], north, false, true);
      const [off] = features([ring('v', local, kind)], away, false, true);
      expect([pole.geometry!.type, off.geometry!.type]).toEqual(['Polygon', 'Polygon']);
      const { geometry_note: note, ...rest } = pole.properties;
      expect(note).toMatch(/elevations_source lists the measured vertices only/);
      expect(rest).toEqual(off.properties);
    }
  });

  it('with heights written, the vertices at 180° and at the pole carry heights from the boundary', () => {
    const sloped: Vec3[] = [[1, 1, 100], [-1, 1, 200], [-1, -1, 200], [1, -1, 100]];
    const [r] = rings(features([ring('h', sloped)], north, true)[0]);
    expect(r.every((q) => q.length === 3 && Number.isFinite(q[2]))).toBe(true);
    expect(r.slice(0, -1).filter((q) => Math.abs(q[0]) === 180).map((q) => q[2])).toEqual([200, 200, 200, 200]);
  });

  it('a ring round the North Pole with vertices on both sides of the equator is closed along 180° and 90°N', () => {
    const [f] = features([ring('eq', EQUATOR)], north);
    expect(f.geometry!.type).toBe('Polygon');
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(360 * 90, 6)]);
    expect(r).toContainEqual([180, 90]);
    expect(r).toContainEqual([-180, 90]);
    expect(f.properties.geometry_note).toMatch(/encircles the North Pole/);
  });

  it('the same ring in a frame round the South Pole is closed along 180° and 90°S', () => {
    const [f] = features([ring('eq', EQUATOR.slice().reverse())], south);
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(360 * 90, 6)]);
    expect(r).toContainEqual([-180, -90]);
    expect(f.properties.geometry_note).toMatch(/encircles the South Pole/);
  });

  it('a ring south of the equator round the North Pole of the source frame covers the North Pole', () => {
    const [f] = features([ring('s', SOUTHERN)], north);
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(360 * 100, 6)]);
    expect(r).toContainEqual([180, 90]);
    expect(Math.max(...r.filter((q) => q[1] < 90).map((q) => q[1]))).toBeCloseTo(-10, 7);
    expect(f.properties.geometry_note).toMatch(/encircles the North Pole/);
  });

  it('a ring whose conversion turns orientation along it keeps null geometry and says why', () => {
    const [f] = features([ring('f', FOLDED)], folded);
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toBe(POLE_RING_WITHHELD);
  });

  it('a ring that winds twice round the pole keeps null geometry because it crosses itself', () => {
    const [f] = features([ring('star', STAR)], north);
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toMatch(/crosses itself/);
    const lonLat = STAR.map((p) => north([p[0], p[1], p[2]]));
    expect(antimeridianRingParts(lonLat, (q) => [q[0], q[1]], () => ({ side: 1, poleIsPoint: lonLat.map(() => false) })))
      .toEqual({ withheld: POLE_WINDING_WITHHELD });
  });
});

describe('measurement GeoJSON: an area with a vertex at a pole', () => {
  it.each([['counterclockwise', TRIANGLE], ['clockwise', TRIANGLE.slice().reverse()]])('drawn %s, the vertex is two vertices at 90°N on the meridians of its edges', (_k, points) => {
    const [f] = features([ring('t', points)], north);
    expect(f.geometry!.type).toBe('Polygon');
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(90, 6)]);
    expect(r.slice(0, -1).map((q) => `${q[0]},${q[1]}`).sort()).toEqual(['0,89', '0,90', '90,89', '90,90']);
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(f.properties.geometry_note).toMatch(/vertex at the North Pole, where longitude is undefined.*two vertices at latitude 90°.*not a measured boundary.*measured values are unchanged/s);
    expect(f.properties.geometry_note).not.toMatch(/180°/);
  });

  it('a vertex at the South Pole is two vertices at 90°S', () => {
    const [f] = features([ring('t', TRIANGLE)], south);
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(90, 6)]);
    expect(r.slice(0, -1).map((q) => `${q[0]},${q[1]}`).sort()).toEqual(['0,-89', '0,-90', '90,-89', '90,-90']);
    expect(f.properties.geometry_note).toMatch(/vertex at the South Pole.*latitude -90°/s);
  });

  it('300° of longitude inside the ring at the pole, across 180°, is two polygons cut there', () => {
    for (const points of [PACMAN, PACMAN.slice().reverse()]) {
      const [f] = features([ring('p', points)], north);
      expect(f.geometry!.type).toBe('MultiPolygon');
      const rs = rings(f);
      expect(validAreas(rs)).toEqual([750, 750].map((a) => expect.closeTo(a, 6)));
      expect(rs.flat()).toEqual(expect.arrayContaining([[180, 90], [-180, 90], [180, 85], [-180, 85], [30, 90], [-30, 90]]));
      expect(f.properties.geometry_note).toMatch(/North Pole.*cut at the 180° meridian/s);
    }
  });

  it('a narrow wedge from the pole across 180° is two polygons cut there', () => {
    const [f] = features([ring('w', WEDGE)], north);
    expect(validAreas(rings(f))).toEqual([50, 50].map((a) => expect.closeTo(a, 6)));
  });

  it('the vertices at the pole carry its height, and the source elevations list it once', () => {
    const [f] = features([ring('t', TRIANGLE)], north, true, true);
    const [r] = rings(f);
    expect(r.filter((q) => q[1] === 90).map((q) => q[2])).toEqual([7, 7]);
    expect(f.properties.elevations_source).toHaveLength(3);
    expect(f.properties.geometry_note).toMatch(/one entry for the vertex at the pole\.$/);
  });

  it('the measured values are the ones written for the same ring away from the pole', () => {
    for (const kind of ['area', 'volume'] as const) {
      const [pole] = features([ring('v', TRIANGLE, kind)], north, false, true);
      const [off] = features([ring('v', TRIANGLE, kind)], away, false, true);
      expect([pole.geometry!.type, off.geometry!.type]).toEqual(['Polygon', 'Polygon']);
      const { geometry_note: note, ...rest } = pole.properties;
      expect(note).toMatch(/North Pole/);
      expect(rest).toEqual(off.properties);
    }
  });

  it('a vertex at 90° in a frame that keeps its longitude stays one vertex', () => {
    const [f] = features([ring('g', [[0, 90, 0], [0, 89, 0], [90, 89, 0]])], identity);
    expect(rings(f)[0].slice(0, -1).map((q) => `${q[0]},${q[1]}`).sort()).toEqual(['0,89', '0,90', '90,89']);
    expect(f.properties.geometry_note).toBeUndefined();
  });

  it('a ring through both poles keeps null geometry and says why', () => {
    const [f] = features([ring('b', BOTH_POLES)], turned);
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toBe(POLE_VERTEX_WITHHELD);
  });
});

describe('measurement GeoJSON: an area with an edge through a pole', () => {
  it.each([['counterclockwise', THROUGH], ['clockwise', THROUGH.slice().reverse()]])('drawn %s, the pole is two vertices at 90°N on the meridians of the edge ends', (_k, points) => {
    const [f] = features([ring('e', points)], north);
    expect(f.geometry!.type).toBe('Polygon');
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(270, 6)]);
    expect(r.slice(0, -1).map((q) => `${q[0]},${q[1]}`).sort()).toEqual(['0,89', '0,90', '180,89', '180,90', '90,88']);
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(f.properties.geometry_note).toMatch(/edge of the boundary passes through the North Pole, where longitude is undefined.*two vertices at latitude 90°.*not a measured boundary.*measured values are unchanged/s);
  });

  it('the same ring west of 0°, and turned across 180°, holds the same 270 square degrees of the cap', () => {
    const west: Vec3[] = [at(0, 89), at(-90, 88), at(180, 89)];
    const across: Vec3[] = [at(10, 89), at(100, 88), at(-170, 89)];
    for (const [points, corners] of [[west, [[0, 90], [-180, 90]]], [across, [[10, 90], [180, 90], [-180, 90], [-170, 90]]]] as const) {
      const [f] = features([ring('e', points)], north);
      const rs = rings(f);
      const areas = validAreas(rs);
      expect(areas.reduce((a, b) => a + b, 0)).toBeCloseTo(270, 6);
      expect(rs.flat()).toEqual(expect.arrayContaining(corners.map((c) => [...c])));
      expect(f.properties.geometry_note).toMatch(/passes through the North Pole/);
    }
  });

  it('in a polar frame with its central meridian at 45°W, the edge is found through the rounding of its longitudes', () => {
    const wrap = (lon: number): number => lon - 360 * Math.ceil((lon - 180) / 360);
    const north45: Map3 = (p) => [wrap(deg(Math.atan2(p[1], p[0])) - 45), 90 - Math.hypot(p[0], p[1]), p[2]];
    const points: Vec3[] = [at(45 + 30, 89), at(45 + 120, 88), at(45 - 150, 89)];
    const [f] = features([ring('e', points)], north45);
    const rs = rings(f);
    expect(validAreas(rs).reduce((a, b) => a + b, 0)).toBeCloseTo(270, 6);
    expect(rs.flat()).toEqual(expect.arrayContaining([[30, 90], [180, 90], [-180, 90], [-150, 90]]));
    expect(f.properties.geometry_note).toMatch(/passes through the North Pole.*cut at the 180° meridian/s);
  });

  it('an edge through the South Pole is closed along 90°S', () => {
    const [f] = features([ring('e', THROUGH)], south);
    const [r] = rings(f);
    expect(validAreas([r])).toEqual([expect.closeTo(270, 6)]);
    expect(r).toContainEqual([0, -90]);
    expect(r).toContainEqual([180, -90]);
    expect(f.properties.geometry_note).toMatch(/passes through the South Pole.*latitude -90°/s);
  });

  it('the vertices at the pole carry the height along the edge, and the source elevations list the measured vertices only', () => {
    const [f] = features([ring('e', THROUGH)], north, true, true);
    const [r] = rings(f);
    expect(r.filter((q) => q[1] === 90).map((q) => q[2])).toEqual([5, 5]);
    expect(f.properties.elevations_source).toHaveLength(3);
    expect(f.properties.geometry_note).toMatch(/elevations_source lists the measured vertices only, not the vertices at the pole\.$/);
  });

  it('the measured values are the ones written for the same ring away from the pole', () => {
    for (const kind of ['area', 'volume'] as const) {
      const [pole] = features([ring('v', THROUGH, kind)], north, false, true);
      const [off] = features([ring('v', THROUGH, kind)], away, false, true);
      expect([pole.geometry!.type, off.geometry!.type]).toEqual(['Polygon', 'Polygon']);
      const { geometry_note: note, ...rest } = pole.properties;
      expect(note).toMatch(/North Pole/);
      expect(rest).toEqual(off.properties);
    }
  });

  it('an edge that passes through the pole away from its middle gets the vertex at the pole', () => {
    const cases: [Vec3[], Map3, number][] = [
      [OFFSET, north, 315],
      [OFFSET.slice().reverse(), north, 315],
      [[at(30, 89), at(120, 88), at(-150, 88)], north, 315],
      [[atMetres(0, 50e3), atMetres(90, 80e3), atMetres(180, 70e3)], northMetres, 126],
      [[atMetres(25, 50e3), atMetres(115, 80e3), atMetres(-155, 70e3)], northMetres, 126],
    ];
    for (const [points, map, area] of cases) {
      const [f] = features([ring('e', points)], map);
      const rs = rings(f);
      expect(validAreas(rs).reduce((a, b) => a + b, 0)).toBeCloseTo(area, 6);
      expect(rs.flat().filter((q) => q[1] === 90).length).toBeGreaterThanOrEqual(2);
      expect(f.properties.geometry_note).toMatch(/edge of the boundary passes through the North Pole/);
    }
  });

  it('the vertices at the pole carry the height interpolated where the edge meets the pole', () => {
    const [f] = features([ring('e', OFFSET)], north, true);
    const [r] = rings(f);
    expect(r.filter((q) => q[1] === 90).map((q) => q[2])).toEqual([5, 5].map((z) => expect.closeTo(z, 9)));
  });

  it('an edge through one pole and a vertex at the other keep null geometry and say why', () => {
    const [f] = features([ring('b', [[-1, 0, 0], [2, 0, 0], [90, 10, 0], [180, 0, 0], [90, -10, 0]])], turned);
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toBe(POLE_VERTEX_WITHHELD);
  });

  it('an edge through a pole where the conversion turns orientation along the ring keeps null geometry and says why', () => {
    const [f] = features([ring('k', KINKED)], kinked);
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toBe(POLE_RING_WITHHELD);
  });

  it('in a frame that holds the pole as a line, edges 180° apart and along 90° are written as drawn', () => {
    const cases: Vec3[][] = [[[-90, 80, 0], [90, 80, 0], [0, 85, 0]], [[0, 80, 0], [180, 80, 0], [180, 90, 0], [0, 90, 0]]];
    for (const points of cases) {
      const [f] = features([ring('l', points)], identity);
      expect(f.geometry!.type).toBe('Polygon');
      expect(rings(f)[0].slice(0, -1).map((q) => `${q[0]},${q[1]}`).sort()).toEqual(points.map((q) => `${q[0]},${q[1]}`).sort());
      expect(f.properties.geometry_note).toBeUndefined();
      expect(f.properties.geometry_withheld).toBeUndefined();
    }
  });
});

describe('measurement KML: an area round a pole', () => {
  it('clamped, a square round each pole is the Polygon the GeoJSON writes, with the note', () => {
    for (const map of [north, south]) {
      const text = kml([ring('sq', SQUARE)], { toLonLat: map });
      expect(text).not.toContain('<MultiGeometry>');
      expect(kmlRings(text)).toEqual(rings(features([ring('sq', SQUARE)], map)[0]));
      expect(validAreas(kmlRings(text))).toEqual([expect.closeTo(360 * Math.SQRT2, 5)]);
      expect(text).toMatch(/encircles the (North|South) Pole.*not a measured boundary/s);
    }
  });

  it('with absolute altitude, the vertices at 180° and at the pole carry altitudes', () => {
    const sloped: Vec3[] = [[1, 1, 100], [-1, 1, 200], [-1, -1, 200], [1, -1, 100]];
    const [r] = kmlRings(kml([ring('h', sloped, 'volume')], { toLonLat: north, verticalDatum: 'EPSG:5773' }));
    expect(r.slice(0, -1).filter((q) => Math.abs(q[0]) === 180).map((q) => q[2])).toEqual([200, 200, 200, 200]);
  });

  it('a ring that crosses 180° three times is a MultiGeometry of two Polygons', () => {
    const text = kml([ring('w', WIGGLE)], { toLonLat: north });
    expect(text).toContain('<MultiGeometry>');
    expect(validAreas(kmlRings(text))).toEqual([20, 3280].map((a) => expect.closeTo(a, 6)));
  });

  it('a ring round the North Pole across the equator is the Polygon the GeoJSON writes', () => {
    const text = kml([ring('eq', EQUATOR)], { toLonLat: north });
    expect(text).not.toContain('<MultiGeometry>');
    expect(kmlRings(text)).toEqual(rings(features([ring('eq', EQUATOR)], north)[0]));
    expect(text).toMatch(/encircles the North Pole/);
  });

  it('a vertex at the pole is the Polygon or MultiGeometry the GeoJSON writes, with the note', () => {
    const text = kml([ring('t', TRIANGLE)], { toLonLat: north });
    expect(kmlRings(text)).toEqual(rings(features([ring('t', TRIANGLE)], north)[0]));
    expect(text).toMatch(/vertex at the North Pole, where longitude is undefined/);
    const pac = kml([ring('p', PACMAN)], { toLonLat: north });
    expect(pac).toContain('<MultiGeometry>');
    expect(validAreas(kmlRings(pac))).toEqual([750, 750].map((a) => expect.closeTo(a, 6)));
    expect(pac).toMatch(/cut at the 180° meridian/);
  });

  it('an edge through a pole is the Polygon or MultiGeometry the GeoJSON writes, with the note', () => {
    for (const points of [THROUGH, [at(10, 89), at(100, 88), at(-170, 89)]]) {
      const text = kml([ring('e', points)], { toLonLat: north });
      expect(kmlRings(text)).toEqual(rings(features([ring('e', points)], north)[0]));
      expect(validAreas(kmlRings(text)).reduce((a, b) => a + b, 0)).toBeCloseTo(270, 6);
      expect(text).toMatch(/edge of the boundary passes through the North Pole/);
    }
  });

  it('an area or volume with an edge through the pole away from its middle is the shape the GeoJSON writes, with the note', () => {
    const cases: [Vec3[], Map3][] = [
      [OFFSET, north],
      [[at(30, 89), at(120, 88), at(-150, 88)], north],
      [[atMetres(0, 50e3), atMetres(90, 80e3), atMetres(180, 70e3)], northMetres],
    ];
    for (const [points, map] of cases) {
      for (const kind of ['area', 'volume'] as const) {
        const text = kml([ring('e', points, kind)], { toLonLat: map });
        expect(kmlRings(text)).toEqual(rings(features([ring('e', points, kind)], map)[0]));
        expect(kmlRings(text).flat().filter((q) => q[1] === 90).length).toBeGreaterThanOrEqual(2);
        expect(text).toMatch(/edge of the boundary passes through the North Pole/);
      }
    }
  });

  it('in a frame that holds the pole as a line, an area with edges 180° apart is drawn as written', () => {
    const points: Vec3[] = [[0, 80, 0], [180, 80, 0], [180, 90, 0], [0, 90, 0]];
    const text = kml([ring('l', points)]);
    expect(text).not.toContain('<MultiGeometry>');
    expect(kmlRings(text)[0].slice(0, -1).map((q) => `${q[0]},${q[1]}`).sort()).toEqual(points.map((q) => `${q[0]},${q[1]}`).sort());
    expect(text).not.toMatch(/Pole/);
  });

  it('a ring whose side is not decided, with or without an edge through a pole, or through both poles, draws no shape and says why', () => {
    for (const [points, map, reason] of [[FOLDED, folded, POLE_RING_WITHHELD], [KINKED, kinked, POLE_RING_WITHHELD], [BOTH_POLES, turned, POLE_VERTEX_WITHHELD]] as const) {
      const text = kml([ring('x', points)], { toLonLat: map });
      expect(text).not.toMatch(/<(Polygon|LineString|MultiGeometry)>/);
      expect(text).toContain(reason);
    }
  });
});
