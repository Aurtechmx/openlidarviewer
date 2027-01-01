/**
 * Floor plans of buildings whose walls and sizes are known: split floors, low
 * storeys, windows that reach the ceiling, many rooms, bent walls and large halls.
 */

import { describe, it, expect } from 'vitest';
import { extractFloorPlan, type FloorPlanModel } from '../src/terrain/space/floorplan/extractFloorPlan';
import { planFromLines, roomCellM } from '../src/terrain/space/floorplan/planFromLines';
import { floorCandidates } from '../src/terrain/space/floorplan/planLines';
import { wallSlice } from '../src/terrain/space/floorplan/wallSlice';
import { spaceMetrics } from '../src/terrain/spaceMetrics';

type Hole = (along: number, z: number) => boolean;

/** Collects the points of a made-up building, with 6 mm of noise. */
function site() {
  const out: number[] = [];
  let seed = 7;
  const noise = (): number => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.006; };
  const put = (x: number, y: number, z: number): void => { out.push(x + noise(), y + noise(), z + noise()); };
  return {
    put,
    wall(x0: number, y0: number, x1: number, y1: number, { from = 0, to = 2.5, step = 0.03, hole }: { from?: number; to?: number; step?: number; hole?: Hole } = {}): void {
      const length = Math.hypot(x1 - x0, y1 - y0);
      for (let a = 0; a <= length; a += step) for (let z = from; z <= to; z += 0.05) if (!hole?.(a, z)) put(x0 + ((x1 - x0) * a) / length, y0 + ((y1 - y0) * a) / length, z);
    },
    flat(x0: number, y0: number, x1: number, y1: number, z: number, step = 0.05): void {
      for (let x = x0; x < x1; x += step) for (let y = y0; y < y1; y += step) put(x, y, z);
    },
    points: (): Float32Array => Float32Array.from(out),
  };
}
const plan = (points: Float32Array, more: object = {}): FloorPlanModel => extractFloorPlan(points, { upAxis: 'z', ...more });
const areaOf = (ring: readonly (readonly [number, number])[]): number =>
  Math.abs(ring.reduce((sum, [x, y], i) => { const [a, b] = ring[(i + 1) % ring.length]; return sum + x * b - a * y; }, 0)) / 2;

describe('the floor a plan is read from', () => {
  it('finds an upper floor when the lowest surface lies off the anchor', () => {
    const s = site();
    s.flat(-3, -3, 10, 6, 0);
    for (const [a, b, c, d] of [[0, 0, 6, 0], [6, 0, 6, 4], [6, 4, 0, 4], [0, 4, 0, 0]]) s.wall(a, b, c, d, { to: 3.7 });
    s.flat(0, 0, 6, 4, 1.2, 0.035); s.flat(0, 0, 6, 4, 3.7);
    const slice = wallSlice(s.points(), { upAxis: 'z' });
    const shifted = { ...slice, floorBasis: 'percentile' as const, allHeights: slice.allHeights.map((h) => h + 0.3) };
    const made = planFromLines(shifted, () => null, { suitability: '' });
    expect(made?.rooms.map((r) => r.sizeM?.map((v) => v.toFixed(1)))).toEqual([['6.0', '4.0']]);
  });

  const basement = (): Float32Array => {
    const s = site();
    for (const [base, top] of [[0, 2.1], [2.4, 4.9]]) {
      for (const [a, b, c, d] of [[0, 0, 6, 0], [6, 0, 6, 4], [6, 4, 0, 4], [0, 4, 0, 0]]) s.wall(a, b, c, d, { from: base, to: top });
      s.flat(0, 0, 6, 4, base); s.flat(0, 0, 6, 4, top);
    }
    return s.points();
  };

  it('does not take the ceiling of a low storey for a floor or for raised ground', () => {
    const points = basement();
    expect(floorCandidates(wallSlice(points, { upAxis: 'z' }).allHeights)).toEqual([0]);
    const space = spaceMetrics(points, { upAxis: 'z', spaceKind: 'interior', unitToMetres: 1, unitKnown: true });
    expect(space.notes?.map((n) => n.code)).not.toContain('close-surface');
  });

  it.each([-0.2, 0.2])('keeps a closed room whose floor lies %s m from the main floor', (step) => {
    const s = site();
    for (const x of [0, 4, 4.1, 7.1]) s.wall(x, 0, x, 3, { from: x > 4 ? step : 0 });
    s.wall(0, 0, 4, 0); s.wall(0, 3, 4, 3); s.wall(4.1, 0, 7.1, 0, { from: step }); s.wall(4.1, 3, 7.1, 3, { from: step });
    s.flat(0, 0, 4, 3, 0); s.flat(4.1, 0, 7.1, 3, step); s.flat(0, 0, 7.1, 3, 2.5);
    expect(plan(s.points()).rooms.map((r) => r.areaM2.toFixed(1)).sort()).toEqual(['12.0', '9.0']);
  });

  it('leaves out a closed room with next to no floor returns', () => {
    const s = site();
    for (const [a, b, c, d] of [[0, 0, 6, 0], [6, 0, 6, 4], [6, 4, 0, 4], [0, 4, 0, 0]]) s.wall(a, b, c, d, { from: 0.45 });
    s.flat(0, 0, 6, 4, 2.5);
    for (let k = 0; k < 20; k++) s.put(0.5 + (k % 5) * 1.2, 0.5 + Math.floor(k / 5), 0);
    const slice = wallSlice(s.points(), { upAxis: 'z' });
    const low = [...slice.allHeights].reduce((a, h) => Math.min(a, h), Infinity);
    const made = planFromLines({ ...slice, floorBasis: 'histogram', allHeights: slice.allHeights.map((h) => h - low) }, () => null, { suitability: '' });
    expect(made?.wallRings.length).toBe(4);
    expect(made?.rooms).toEqual([]);
    const note = made?.notes?.find((n) => n.code === 'line-bare');
    expect(Math.round(note?.code === 'line-bare' ? note.area : 0)).toBe(24);
    expect(made?.notes?.map((n) => n.code)).not.toContain('line-no-rooms');
  });
});

describe('walls and openings', () => {
  it.each([['window', 0.9], ['door', 0]] as const)('reads an opening up to the ceiling as a %s', (kind, sill) => {
    const s = site();
    s.wall(0, 0, 5, 0, { to: 2.45, hole: (a, z) => a > 1.5 && a < 2.7 && z > sill && z < 2.42 });
    s.wall(5, 0, 5, 4, { to: 2.45 }); s.wall(5, 4, 0, 4, { to: 2.45 }); s.wall(0, 4, 0, 0, { to: 2.45 });
    s.flat(0, 0, 5, 4, 0); s.flat(0, 0, 5, 4, 2.45);
    expect(plan(s.points()).openings?.map((o) => o.kind)).toEqual([kind]);
  });

  it.each([6, 8, 10, 15])('ends a wall that bends by %s degrees inside the wall it runs from', (deg) => {
    const s = site(); const t = (deg * Math.PI) / 180;
    // The upper wall, 0.2 m thick and scanned from both sides, bends down at x = 6.
    const [dx, dy] = [6 * Math.cos(t), -6 * Math.sin(t)];
    s.wall(0, 5, 6, 5); s.wall(6, 5, 6 + dx, 5 + dy); s.wall(0, 5.2, 6, 5.2); s.wall(6, 5.2, 6 + dx, 5.2 + dy);
    s.wall(0, 0, 0, 5); s.wall(0, 0, 6 + dx, 0); s.wall(6 + dx, 0, 6 + dx, 5 + dy);
    for (let x = 0; x < 6 + dx; x += 0.05) for (let y = 0; y < (x < 6 ? 5 : 5 - (x - 6) * Math.tan(t)); y += 0.05) { s.put(x, y, 0); s.put(x, y, 2.5); }
    const m = plan(s.points());
    const over = m.wallRings.flat().filter(([x, y]) => x > 0.3 && x < 5.9 && (y > 5.23 || (y > 1 && y < 4.97)));
    expect(over).toEqual([]);
    const trueM2 = 6 * 5 + 5 * dx + (dx * dy) / 2;
    expect(Math.abs(m.rooms[0].areaM2 - trueM2)).toBeLessThan(0.02 * trueM2);
  });

  it('says the walls are left as traced when the snapped outline lost them', () => {
    const s = site();
    for (let a = 0; a < 2 * Math.PI; a += 0.01) for (let z = 0; z <= 2.5; z += 0.05) s.put(3 * Math.cos(a), 3 * Math.sin(a), z);
    for (let x = -3; x < 3; x += 0.05) for (let y = -3; y < 3; y += 0.05) if (x * x + y * y < 9) { s.put(x, y, 0); s.put(x, y, 2.5); }
    const m = plan(s.points(), { snapMode: 'strong' });
    const edges = m.wallRings.flatMap((ring) => ring.map((p, i) => { const q = ring[(i + 1) % ring.length]; return [q[0] - p[0], q[1] - p[1]]; }));
    const turned = edges.filter(([x, y]) => Math.min(Math.abs(x), Math.abs(y)) > 0.1).length;
    expect({ snapped: m.snappedToAxes, forced: m.notes?.some((n) => n.code === 'snap-forced') }).toEqual(turned > edges.length / 4 ? { snapped: false, forced: false } : { snapped: true, forced: true });
  });
});

describe('large buildings', () => {
  it.each([[3, 2], [6, 4]])('says nothing about the rest when one room of %s by %s m is the whole floor', (w, d) => {
    const s = site();
    s.wall(0, 0, w, 0); s.wall(w, 0, w, d); s.wall(w, d, 0, d); s.wall(0, d, 0, 0);
    s.flat(0, 0, w, d, 0); s.flat(0, 0, w, d, 2.5);
    const m = plan(s.points());
    expect(m.rooms).toHaveLength(1);
    expect(m.notes?.map((n) => n.code)).not.toContain('line-coverage');
  });

  it('says what share of the scanned floor the listed rooms hold', () => {
    const s = site();
    for (const x of [0, 4]) s.wall(x, 0, x, 3);
    s.wall(0, 0, 4, 0); s.wall(0, 3, 4, 3); s.wall(4, 3, 10, 3); s.wall(4, 0, 10, 0);
    s.flat(0, 0, 10, 3, 0); s.flat(0, 0, 10, 3, 2.5);
    const m = plan(s.points());
    expect(m.rooms.map((r) => r.areaM2.toFixed(0))).toEqual(['12']);
    const note = m.notes?.find((n) => n.code === 'line-coverage');
    expect(Math.abs((note?.code === 'line-coverage' ? note.pct : 0) - 40)).toBeLessThanOrEqual(5);
  });

  it('lists every room of a storey with 30 rooms', () => {
    const s = site();
    for (let i = 0; i <= 10; i++) s.wall(i * 4, 0, i * 4, 12, { step: 0.08 });
    for (let j = 0; j <= 3; j++) s.wall(0, j * 4, 40, j * 4, { step: 0.08 });
    s.flat(0, 0, 40, 12, 0, 0.09); s.flat(0, 0, 40, 12, 2.5, 0.09);
    const m = plan(s.points());
    expect(m.rooms).toHaveLength(30);
    expect(m.rooms.reduce((sum, r) => sum + r.areaM2, 0)).toBeGreaterThan(470);
  });

  it('measures rooms in cells of 2.5 cm, and larger ones once a building needs over 9 million', () => {
    expect(roomCellM(40, 12)).toBe(0.025);
    const cell = roomCellM(150, 120);
    expect((150 / cell) * (120 / cell)).toBeLessThanOrEqual(9.001e6);
  });

  it('measures the six rooms of a hall of 150 by 120 m', () => {
    const s = site();
    for (const x of [0, 50, 100, 150]) s.wall(x, 0, x, 120, { step: 0.04 });
    for (const y of [0, 60, 120]) s.wall(0, y, 150, y, { step: 0.04 });
    s.flat(0, 0, 150, 120, 0, 0.4); s.flat(0, 0, 150, 120, 2.5, 0.4);
    const m = plan(s.points());
    expect(m.rooms).toHaveLength(6);
    for (const r of m.rooms) expect(Math.abs(r.areaM2 - 3000)).toBeLessThan(15);
    expect(m.wallRings.every((ring) => areaOf(ring) > 0)).toBe(true);
  }, 120_000);
});
