/**
 * A rectilinear interior drawn from fitted walls, on a building whose sizes are
 * known: two rooms, 4 x 3 m and 3 x 3 m, 0.1 m of wall between them, turned
 * 20 degrees from the scan's axes.
 */

import { describe, it, expect } from 'vitest';
import { extractFloorPlan, type FloorPlanModel } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanConfidence } from '../src/terrain/space/floorplan/floorPlanConfidence';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';

const TURN = (20 * Math.PI) / 180;

/** `head` puts wall over the doorway. `single` leaves the first room alone, with no doorway. `furniture` stands a wardrobe-high block and low clutter in the first room. */
function building(opts: { head?: boolean; furniture?: boolean; window?: boolean; ground?: boolean; upstairs?: boolean; single?: boolean } = {}): Float32Array {
  const out: number[] = [];
  let seed = 1;
  const noise = (): number => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.006; };
  const put = (x: number, y: number, z: number): void => {
    out.push(Math.cos(TURN) * x - Math.sin(TURN) * y + noise(), Math.sin(TURN) * x + Math.cos(TURN) * y + noise(), z + noise());
  };
  const wall = (x0: number, y0: number, x1: number, y1: number, hole?: (a: number, z: number) => boolean): void => {
    const length = Math.hypot(x1 - x0, y1 - y0);
    for (let a = 0; a <= length; a += 0.03) {
      for (let z = 0; z <= 2.5; z += 0.05) if (!hole?.(a, z)) put(x0 + ((x1 - x0) * a) / length, y0 + ((y1 - y0) * a) / length, z);
    }
  };
  const door = (a: number, z: number): boolean => a > 1 && a < 1.9 && (!opts.head || z < 2.05);
  const pane = (a: number, z: number): boolean => opts.window === true && a > 1 && a < 2.2 && z > 0.85 && z < 2.05;
  wall(0, 0, 4, 0, pane); wall(0, 3, 4, 3); wall(0, 0, 0, 3);
  if (opts.single) wall(4, 0, 4, 3);
  else {
    wall(4, 0, 4, 3, door); wall(4.1, 0, 4.1, 3, door);
    wall(4.1, 0, 7.1, 0); wall(4.1, 3, 7.1, 3); wall(7.1, 0, 7.1, 3);
  }
  for (const z of [0, 2.5]) for (let x = 0; x < (opts.single ? 4 : 7.1); x += 0.05) for (let y = 0; y < 3; y += 0.05) put(x, y, z);
  if (opts.furniture) {
    for (let x = 1; x < 2.4; x += 0.02) for (let y = 1; y < 1.8; y += 0.04) for (const z of [0.3, 0.5, 0.75, 1.1]) put(x, y, z);
  }
  // A yard 1.5 m below the floor, denser than the floor itself.
  if (opts.ground) for (let x = -3; x < 10; x += 0.05) for (let y = -3; y < 6; y += 0.05) put(x, y, -1.5);
  // A dense upper storey leaves the ground floor under 4 % of all points.
  if (opts.upstairs) for (let z = 2.8; z < 5.4; z += 0.022) for (let x = 0; x < 7.1; x += 0.04) for (const y of [0, 0.7, 1.5, 2.3, 3]) for (const d of [0, 0.01]) put(x, y + d, z);
  return Float32Array.from(out);
}

/** A 5 x 4 m room with a 0.9 m doorway in one end wall. A closed leaf can stand `leafM` behind that wall's inner face, the only face scanned. */
function roomWithDoor(leafM: number | null, end: 'left' | 'right'): Float32Array {
  const p: number[] = [];
  const put = (x: number, y: number, z: number): void => { p.push(end === 'left' ? x : 5 - x, y, z); };
  const alongX = (y: number, x0: number, x1: number, top = 2.7): void => { for (let x = x0; x <= x1; x += 0.03) for (let z = 0; z <= top; z += 0.05) put(x, y, z); };
  const alongY = (x: number, y0: number, y1: number, z0 = 0, z1 = 2.7): void => { for (let y = y0; y <= y1; y += 0.03) for (let z = z0; z <= z1; z += 0.05) put(x, y, z); };
  for (let x = 0; x <= 5; x += 0.05) for (let y = 0; y <= 4; y += 0.05) { put(x, y, 0); put(x, y, 2.7); }
  alongX(0, 0, 5); alongX(4, 0, 5); alongY(5, 0, 4);
  alongY(0, 0, 1.5); alongY(0, 2.4, 4); alongY(0, 1.5, 2.4, 2.1);
  if (leafM !== null) { alongY(-leafM, 1.5, 2.4, 0, 2.05); alongX(1.5, -leafM, 0, 2.05); alongX(2.4, -leafM, 0, 2.05); }
  return Float32Array.from(p);
}

const plan = (opts?: Parameters<typeof building>[0]): FloorPlanModel => extractFloorPlan(building(opts), { upAxis: 'z' });
const sizes = (m: FloorPlanModel): number[][] => m.rooms.map((r) => [...(r.sizeM ?? [])]);

describe('a floor plan drawn from fitted walls', () => {
  it('is not rated, because the wall evidence is not measured', () => {
    const m = plan();
    expect(m.openings).toBeDefined();
    expect(floorPlanConfidence(m)).toMatchObject({ band: 'unrated', weakWallPct: null });
  });

  it.each([{}, { head: true }, { head: true, furniture: true }, { head: true, ground: true }, { head: true, upstairs: true }])('measures both rooms between their wall faces: %o', (opts) => {
    const m = plan(opts);
    expect(Math.abs((m.turnedRad ?? 0) * (180 / Math.PI) - 20)).toBeLessThan(0.1);
    expect(m.roomSegmentation).toBe('rooms');
    const [a, b] = sizes(m);
    expect(Math.abs(a[0] - 4)).toBeLessThan(0.02);
    expect(Math.abs(a[1] - 3)).toBeLessThan(0.02);
    expect(Math.abs(b[0] - 3)).toBeLessThan(0.02);
    expect(Math.abs(b[1] - 3)).toBeLessThan(0.02);
    expect(Math.abs((m.wallThicknessM ?? 0) - 0.1)).toBeLessThan(0.01);
  });

  it.each([{}, { head: true }])('reads the 0.9 m doorway as one open door: %o', (opts) => {
    const doors = plan(opts).openings ?? [];
    expect(doors.map((o) => [o.kind, o.open])).toEqual([['door', true]]);
    const ys = doors[0].ring.map((p) => p[1]);
    expect(Math.abs(Math.max(...ys) - Math.min(...ys) - 0.9)).toBeLessThan(0.11);
  });

  it.each([
    [0.15, 'left'], [0.3, 'left'], [0.4, 'left'], [0.3, 'right'], [null, 'left'], [null, 'right'],
  ] as const)('reads a doorway as open only when no leaf stands in the depth of its wall (leaf %s m behind the face, %s wall)', (leafM, end) => {
    const doors = (extractFloorPlan(roomWithDoor(leafM, end), { upAxis: 'z' }).openings ?? []).filter((o) => o.kind === 'door');
    expect(doors.map((o) => o.open)).toEqual([leafM === null]);
  });

  it('reads a hole above a sill as a window', () => {
    const kinds = (plan({ head: true, window: true }).openings ?? []).map((o) => o.kind).sort();
    expect(kinds).toEqual(['door', 'window']);
  });

  it('does not draw furniture as wall', () => {
    expect(plan({ head: true, furniture: true }).wallRings).toHaveLength(plan({ head: true }).wallRings.length);
  });

  it('gives an overall size that ends at the scanned faces', () => {
    const m = plan({ head: true });
    expect(Math.abs(m.widthM - 7.1)).toBeLessThan(0.02);
    expect(Math.abs(m.depthM - 3)).toBeLessThan(0.02);
  });

  it('lists a single closed room with its size', () => {
    const m = plan({ single: true });
    expect(m.rooms).toHaveLength(1);
    expect(Math.abs(m.rooms[0].sizeM![0] - 4)).toBeLessThan(0.02);
    expect(Math.abs(m.rooms[0].sizeM![1] - 3)).toBeLessThan(0.02);
    expect(Math.abs(m.widthM - 4)).toBeLessThan(0.02);
  });

  it('says when its floor lies above a lower surface', () => {
    expect(plan({ head: true, ground: true }).reasons.join(' ')).toContain('1.5 m above the lowest surface');
    expect(plan({ head: true }).reasons.join(' ')).not.toContain('lowest surface');
  });

  it('prints the room sizes, the legend and the turn', () => {
    const svg = floorPlanSvg(plan({ head: true }), { dateText: '2026-12-31' });
    expect(svg).toMatch(/[34]\.0\d × [23]\.\d\d m|[34]\.\d\d × [23]\.\d\d m/);
    expect(svg).toContain('plan-legend');
    expect(svg).toMatch(/turned (19\.9|20\.[01])°/);
    expect(svg).toContain('not for construction');
  });

  it('keeps the traced plan when walls are left as traced', () => {
    expect(extractFloorPlan(building({ head: true }), { upAxis: 'z', snapMode: 'off' }).openings).toBeUndefined();
  });
});
