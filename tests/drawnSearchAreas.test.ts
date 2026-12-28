/**
 * The areas drawn on the open scan as longitude and latitude, and the reasons
 * there are none. Positions are checked against PROJ 9 (pyproj, EPSG:32613 to
 * EPSG:4326).
 */
import { describe, expect, test } from 'vitest';
import { convertOutline, drawnSearchAreas, MAX_DEVIATION_M, MAX_OUTLINE_VERTICES, type DrawnAreaDeps } from '../src/app/drawnSearchAreas';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Measurement, Vec3 } from '../src/render/measure/types';

const crs = (epsg: number, name: string): ResolvedCrs => ({
  kind: 'projected', name, epsg, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: true,
});
const UTM13 = crs(32613, 'WGS 84 / UTM zone 13N');
const ORIGIN: [number, number, number] = [500_000, 4_400_000, 0];
/** PROJ: easting 500000, 502500 and 505000 at northing 4400000. */
const WEST = [-105, 39.74990751910464], MIDDLE = [-104.97081835668551, 39.74990385110344], EAST = [-104.9416367240538, 39.74989284710383];

const area = (name: string, points: Vec3[], more: Partial<Measurement> = {}): Measurement =>
  ({ id: name, kind: 'area', name, points, closed: true, ...more }) as Measurement;
const SQUARE: Vec3[] = [[0, 0, 0], [200, 0, 0], [200, 200, 0], [0, 200, 0]];

function deps(over: { [K in keyof DrawnAreaDeps]?: DrawnAreaDeps[K] } = {}): DrawnAreaDeps {
  return {
    hasViewer: () => true,
    geo: () => ({ name: 'site.laz', origin: ORIGIN, crsName: null }) as never,
    crsCurrent: () => UTM13,
    measurements: () => [area('Pad', SQUARE)],
    layerCount: () => 1,
    upAxis: () => 'z',
    onDrawnFrame: () => () => {},
    ...over,
  };
}
const refusal = (over: Parameters<typeof deps>[0]): string => {
  const r = drawnSearchAreas(deps(over));
  expect(r.areas).toEqual([]);
  return r.refusals.map((x) => x.refusal).join(' ');
};
const mapOf = () => {
  const r = resolveLocalToLonLat(UTM13, ORIGIN);
  if (!r.ok) throw new Error(r.reason);
  return r.map;
};

describe('convertOutline', () => {
  test('puts the drawn vertices where PROJ puts them', () => {
    const out = convertOutline([[0, 0, 0], [5000, 0, 0], [2500, 3000, 0]], mapOf());
    const near = (want: number[]): boolean => out.some(([lon, lat]) => Math.abs(lon - want[0]!) < 1e-9 && Math.abs(lat - want[1]!) < 1e-9);
    expect(near(WEST)).toBe(true);
    expect(near(EAST)).toBe(true);
    expect(near(MIDDLE)).toBe(true);
  });

  test('keeps every piece within the stated distance of the drawn edge', () => {
    const map = mapOf();
    const out = convertOutline([[0, 0, 0], [5000, 0, 0], [2500, 3000, 0]], map);
    // The edge on the northing 4400000 runs from the first vertex to the second.
    const end = out.findIndex(([lon]) => Math.abs(lon - EAST[0]!) < 1e-9);
    expect(end).toBeGreaterThan(4);
    let worst = 0;
    for (let i = 0; i < end; i++) {
      const [a, b] = [out[i]!, out[i + 1]!];
      for (const t of [0.25, 0.5, 0.75]) {
        const lon = a[0] + t * (b[0] - a[0]);
        // The drawn edge at this longitude: easting grows evenly with it here, to far below the distance checked.
        const x = ((lon - WEST[0]!) / (EAST[0]! - WEST[0]!)) * 5000;
        worst = Math.max(worst, Math.abs(map([x, 0, 0])[1]! - (a[1] + t * (b[1] - a[1]))) * 111_320);
      }
    }
    expect(worst).toBeLessThanOrEqual(MAX_DEVIATION_M * 1.01);
    // A straight line between the ends alone would be off by more.
    expect(Math.abs(MIDDLE[1]! - (WEST[1]! + EAST[1]!) / 2) * 111_320).toBeGreaterThan(10 * MAX_DEVIATION_M);
  });

  test('a small area keeps its own vertices', () => {
    expect(convertOutline(SQUARE, mapOf())).toHaveLength(4);
  });

  test('stops at its vertex limit, and at an edge that bends too far', () => {
    const many = Array.from({ length: MAX_OUTLINE_VERTICES + 1 }, (_, i): Vec3 => [i / 1e6, (i % 2) / 1e6, 0]);
    const plain = (p: readonly number[]): readonly number[] => p;
    expect(convertOutline(many.slice(1), plain)).toHaveLength(MAX_OUTLINE_VERTICES);
    expect(() => convertOutline(many, plain)).toThrow(/more than 4,096 vertices/);
    const bent = (p: readonly number[]): readonly number[] => [p[0]!, Math.sin(p[0]! * 40) / 2];
    expect(() => convertOutline([[0, 0, 0], [170, 0, 0], [80, 60, 0]], bent)).toThrow(/bends too far/);
  });
});

describe('drawnSearchAreas', () => {
  test('offers each closed area of the open scan with its box', () => {
    const { areas, refusals } = drawnSearchAreas(deps({
      measurements: () => [area('Pad', SQUARE), area('Open one', SQUARE, { closed: false }), { ...area('Path', SQUARE), kind: 'distance' }, area('Far pad', SQUARE.map(([x, y, z]): Vec3 => [x + 5000, y, z]))],
    }));
    expect(refusals).toEqual([]);
    expect(areas.map((a) => a.name)).toEqual(['Pad', 'Far pad']);
    expect(areas[0]!.vertices).toBe(4);
    expect(areas[0]!.bbox[0]).toBe(-105);
    expect(areas[0]!.bbox[1]).toBe(39.7499);
    expect(areas[0]!.caveat).toBeNull();
  });

  test('takes a scan placed in the project frame back to its own coordinates', () => {
    const d: Vec3 = [30, -40, 5];
    const moved = area('Pad', SQUARE.map(([x, y, z]): Vec3 => [x + d[0], y + d[1], z + d[2]]));
    const placed = drawnSearchAreas(deps({ sceneOffset: () => d, measurements: () => [moved] })).areas[0]!;
    expect(placed.bbox).toEqual(drawnSearchAreas(deps()).areas[0]!.bbox);
  });

  test('carries the note on a datum it does not transform', () => {
    const a = drawnSearchAreas(deps({ crsCurrent: () => crs(26913, 'NAD83 / UTM zone 13N') })).areas[0]!;
    expect(a.caveat).toMatch(/NAD83/);
  });

  test('gives the reason when there is nothing to offer', () => {
    expect(refusal({ hasViewer: () => false })).toMatch(/No scan is open/);
    expect(refusal({ geo: () => ({ name: null, origin: ORIGIN }) as never })).toMatch(/No scan is open/);
    expect(refusal({ measurements: () => [] })).toMatch(/no closed area/);
    expect(refusal({ layerCount: () => 2 })).toMatch(/Several scans are open/);
    expect(refusal({ upAxis: () => 'unknown' })).toMatch(/height as its third axis/);
    expect(refusal({ crsCurrent: () => null })).not.toBe('');
    expect(refusal({ crsCurrent: () => crs(26712, 'NAD27 / UTM zone 12N') })).toMatch(/NAD27/);
  });

  test('gives the grid range as the reason when the coordinates are not in the declared UTM zone', () => {
    const at = (x: number, y: number): Parameters<typeof deps>[0] => ({ geo: () => ({ name: 'site.laz', origin: [x, y, 0], crsName: null }) as never });
    // A site frame near 0, with EPSG:32613 in the header: no area has a place.
    expect(refusal(at(0, 0))).toMatch(/^Easting 0, northing 0 is outside the UTM grid range/);
    // The scan is in the grid and one corner of the area is past its edge.
    expect(refusal(at(1_499_900, 4_400_000))).toMatch(/^Pad cannot be searched for\. Easting 1500100 is outside the UTM grid range/);
  });

  test('refuses an outline that crosses itself, by name', () => {
    const bow = area('Bow', [[0, 0, 0], [200, 200, 0], [200, 0, 0], [0, 150, 0]]);
    expect(refusal({ measurements: () => [bow] })).toBe('Bow cannot be searched for: an outline crosses or touches itself.');
    const both = drawnSearchAreas(deps({ measurements: () => [bow, area('Pad', SQUARE)] }));
    expect(both.areas.map((a) => a.name)).toEqual(['Pad']);
    expect(both.refusals).toHaveLength(1);
  });

  test('withholds an area drawn on another scan', () => {
    const r = drawnSearchAreas(deps({
      measurements: () => [area('Pad', SQUARE, { owner: { layerId: 'gone', frame: 'source-local' } as never })],
      measurementOwnership: () => ({ layers: [{ viewerId: 'v', stableId: 'here', name: 'site.laz' }], activeViewerId: 'v' }),
    }));
    expect(r.areas).toEqual([]);
    expect(r.refusals).toEqual([{ code: 'source.mismatch', refusal: expect.stringMatching(/1 measurement withheld/) }]);
  });

  test('gives each refusal a code of its own kind', () => {
    const codes = (over: Parameters<typeof deps>[0]): string[] => drawnSearchAreas(deps(over)).refusals.map((r) => r.code);
    expect(codes({ hasViewer: () => false })).toEqual(['source.missing']);
    expect(codes({ measurements: () => [] })).toEqual(['area.missing']);
    expect(codes({ layerCount: () => 2 })).toEqual(['source.ambiguous']);
    expect(codes({ upAxis: () => 'unknown' })).toEqual(['frame.unsupported']);
    expect(codes({ crsCurrent: () => null })).toEqual(['frame.unsupported']);
    expect(codes({ measurements: () => [area('Bow', [[0, 0, 0], [200, 200, 0], [200, 0, 0], [0, 150, 0]])] })).toEqual(['geometry.invalid']);
    const many = Array.from({ length: MAX_OUTLINE_VERTICES + 1 }, (_, i): Vec3 => [Math.cos(i / 700) * 100, Math.sin(i / 700) * 100, 0]);
    expect(codes({ measurements: () => [area('Many', many)] })).toEqual(['budget.exceeded']);
  });
});

describe('whether an offered area still holds', () => {
  /** A scan whose facts the test changes after the areas were read. */
  function scene() {
    const now: { -readonly [K in keyof DrawnAreaDeps]: DrawnAreaDeps[K] } = deps();
    const drawn = [area('Pad', SQUARE.map((p): Vec3 => [...p])), area('Yard', SQUARE.map(([x, y, z]): Vec3 => [x + 500, y, z]))];
    now.measurements = () => drawn;
    const read = drawnSearchAreas({
      hasViewer: () => now.hasViewer(), geo: () => now.geo(), crsCurrent: () => now.crsCurrent(), measurements: () => now.measurements(),
      layerCount: () => now.layerCount!(), upAxis: () => now.upAxis(), onDrawnFrame: now.onDrawnFrame,
      sceneOffset: () => now.sceneOffset?.() ?? null, measurementOwnership: () => now.measurementOwnership?.() ?? { layers: [], activeViewerId: null },
    });
    const [pad, yard] = read.areas;
    return { now, drawn, held: () => [read.current(pad!), read.current(yard!)] };
  }
  const BOTH = [true, true], NONE = [false, false];

  test('it holds while nothing changes, and while another kind of drawing is added or its own is renamed', () => {
    const s = scene();
    expect(s.held()).toEqual(BOTH);
    s.drawn.push({ ...area('Path', SQUARE), kind: 'distance' });
    s.drawn[0] = { ...s.drawn[0]!, name: 'North pad' };
    expect(s.held()).toEqual(BOTH);
  });

  test('moving, reopening or deleting a drawing ends its own area only', () => {
    const s = scene();
    s.drawn[0]!.points[1]![0] += 0.5;
    expect(s.held()).toEqual([false, true]);
    s.drawn[1] = { ...s.drawn[1]!, closed: false };
    expect(s.held()).toEqual(NONE);
    const t = scene();
    t.drawn.splice(0, 1);
    expect(t.held()).toEqual([false, true]);
  });

  test('another coordinate system, scan, placement or axis ends them all', () => {
    const change = (over: Parameters<typeof deps>[0]): boolean[] => { const s = scene(); Object.assign(s.now, over); return s.held(); };
    expect(change({})).toEqual(BOTH);
    expect(change({ crsCurrent: () => crs(32633, 'WGS 84 / UTM zone 33N') })).toEqual(NONE);
    expect(change({ crsCurrent: () => null })).toEqual(NONE);
    expect(change({ geo: () => ({ name: 'site.laz', origin: [500_001, 4_400_000, 0] }) as never })).toEqual(NONE);
    expect(change({ geo: () => ({ name: null, origin: ORIGIN }) as never })).toEqual(NONE);
    expect(change({ sceneOffset: () => [1, 0, 0] })).toEqual(NONE);
    expect(change({ upAxis: () => 'y' })).toEqual(NONE);
    expect(change({ layerCount: () => 2 })).toEqual(NONE);
    expect(change({ hasViewer: () => false })).toEqual(NONE);
    expect(change({ measurementOwnership: () => ({ layers: [{ viewerId: 'v2', stableId: 'other', name: 'site.laz' }], activeViewerId: 'v2' }) })).toEqual(NONE);
  });

  test('is looked at after each drawn frame', () => {
    let frame: (() => void) | null = null;
    const r = drawnSearchAreas(deps({ onDrawnFrame: (look) => { frame = look; return () => { frame = null; }; } }));
    let looks = 0;
    const stop = r.watch(() => { looks++; });
    frame!();
    expect(looks).toBe(1);
    stop();
    expect(frame).toBeNull();
  });
});
