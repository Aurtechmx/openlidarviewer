/**
 * Floor plans of rooms that are not made of right angles alone. Every shape has
 * a known outline, scanned from inside at about 3 cm spacing.
 */

import { describe, it, expect } from 'vitest';
import { extractFloorPlan, type FloorPlanModel } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';
import { ringSignedArea } from '../src/terrain/space/floorplan/vectorize';

type Point = readonly [number, number];

/** Walls 2.6 m high, floor and ceiling of each outline, turned about the origin. */
function scan(outlines: readonly (readonly Point[])[], turnDeg: number): Float32Array {
  let seed = 7;
  const random = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const out: number[] = [];
  const c = Math.cos((turnDeg * Math.PI) / 180); const s = Math.sin((turnDeg * Math.PI) / 180);
  const put = (x: number, y: number, z: number): void => {
    out.push(c * x - s * y + (random() - 0.5) * 0.01, s * x + c * y + (random() - 0.5) * 0.01, z + (random() - 0.5) * 0.01);
  };
  for (const outline of outlines) {
    const inside = (x: number, y: number): boolean => {
      let odd = false;
      outline.forEach(([ax, ay], i) => {
        const [bx, by] = outline[(i + 1) % outline.length];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
      });
      return odd;
    };
    outline.forEach(([ax, ay], i) => {
      const [bx, by] = outline[(i + 1) % outline.length];
      for (let n = (Math.hypot(bx - ax, by - ay) * 2.6) / 0.0009; n > 0; n--) {
        const t = random();
        put(ax + (bx - ax) * t, ay + (by - ay) * t, random() * 2.6);
      }
    });
    const xs = outline.map((p) => p[0]); const ys = outline.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    for (let n = ((x1 - x0) * (y1 - y0)) / 0.0009; n > 0; n--) {
      const x = x0 + random() * (x1 - x0); const y = y0 + random() * (y1 - y0);
      if (inside(x, y)) { put(x, y, 0); put(x, y, 2.6); }
    }
  }
  return Float32Array.from(out);
}

const polygon = (sides: number): Point[] =>
  Array.from({ length: sides }, (_, i) => [4 * Math.cos((2 * Math.PI * i) / sides), 4 * Math.sin((2 * Math.PI * i) / sides)]);
const CUT_CORNER: Point[] = [[0, 0], [6, 0], [6, 3], [3, 6], [0, 6]];
const plan = (outlines: readonly (readonly Point[])[], turnDeg: number): FloorPlanModel =>
  extractFloorPlan(scan(outlines, turnDeg), { upAxis: 'z', unitKnown: true });
const areas = (m: FloorPlanModel): number[] => m.rooms.map((r) => r.areaM2);

describe('a floor plan with walls at other angles', () => {
  it('draws the wall across a cut corner and closes the room', () => {
    const m = plan([CUT_CORNER], 20);
    expect(m.wallRings).toHaveLength(5);
    expect(m.rooms).toHaveLength(1);
    expect(Math.abs(areas(m)[0] - 31.5)).toBeLessThan(0.5);
    expect(m.rooms[0].sizeM).toBeUndefined();
    expect(Math.abs(m.widthM - 6)).toBeLessThan(0.02);
    expect(Math.abs(m.depthM - 6)).toBeLessThan(0.02);
    expect(m.notes).toContainEqual({ code: 'line-angled', count: 1 });
    expect(m.wallRings.every((ring) => ringSignedArea(ring) > 0)).toBe(true);
  });

  it.each([[1, 30.22], [10, 32.2], [15, 33.35]])('closes a room with one side %i degrees out of square', (deg, areaM2) => {
    const shift = Math.tan((deg * Math.PI) / 180) * 5;
    const m = plan([[[0, 0], [6, 0], [6 + shift, 5], [0, 5]]], 0);
    expect(m.rooms).toHaveLength(1);
    expect(Math.abs(areas(m)[0] - areaM2)).toBeLessThan(0.5);
    expect(m.notes?.some((n) => n.code === 'line-angled')).toBe(deg > 5);
  });

  it('gives a room with a side 3 degrees out of square an area and no width', () => {
    const m = plan([[[0, 0], [6, 0], [6 + 5 * Math.tan(Math.PI / 60), 5], [0, 5]]], 0);
    for (const r of m.rooms) expect(r.sizeM).toBeUndefined();
  });

  it('draws a bay window as part of the room', () => {
    const m = plan([[[0, 0], [6, 0], [6, 5], [4.5, 5], [3.8, 6], [2.2, 6], [1.5, 5], [0, 5]]], 0);
    expect(m.wallRings).toHaveLength(8);
    expect(Math.abs(areas(m)[0] - 32.3)).toBeLessThan(0.5);
    expect(Math.abs(m.depthM - 6)).toBeLessThan(0.02);
  });

  it('keeps the overall size between the outer walls when an angled wall divides the building', () => {
    const d = 0.15 * Math.SQRT2;
    const m = plan([[[0, 0], [8, 0], [3, 5], [0, 5]], [[8 + d, 0], [12, 0], [12, 5], [3 + d, 5]]], 0);
    expect(m.rooms).toHaveLength(2);
    expect(Math.abs(m.widthM - 12)).toBeLessThan(0.02);
    expect(Math.abs(m.depthM - 5)).toBeLessThan(0.02);
  });

  it('does not draw a turned pillar as walls', () => {
    const c = Math.cos(Math.PI / 6); const s = Math.sin(Math.PI / 6);
    const pillar = ([[-0.5, -0.25], [0.5, -0.25], [0.5, 0.25], [-0.5, 0.25]] as const).map(([a, b]): Point => [3 + c * a - s * b, 2.5 + s * a + c * b]);
    const m = plan([[[0, 0], [6, 0], [6, 5], [0, 5]], pillar], 0);
    expect(m.wallRings).toHaveLength(4);
    expect(m.notes?.some((n) => n.code === 'line-rest')).toBe(true);
  });

  it.each([[6, 41.57], [8, 45.25]])('draws a room with %i sides', (sides, areaM2) => {
    const m = plan([polygon(sides)], 20);
    expect(m.wallRings).toHaveLength(sides);
    expect(m.rooms).toHaveLength(1);
    expect(Math.abs(areas(m)[0] - areaM2)).toBeLessThan(0.6);
  });

  it('draws a second building at 45 degrees and gives neither room a wrong size', () => {
    const k = Math.SQRT1_2;
    const second = ([[0, 0], [5, 0], [5, 4], [0, 4]] as const).map(([a, b]): Point => [9 + k * (a - b), k * (a + b)]);
    const m = plan([[[0, 0], [5, 0], [5, 4], [0, 4]], second], 0);
    expect(m.wallRings).toHaveLength(8);
    expect(m.rooms).toHaveLength(2);
    for (const area of areas(m)) expect(Math.abs(area - 20)).toBeLessThan(0.5);
  });

  it.each([0, 20])('keeps the whole wall of a round room turned %i degrees', (turn) => {
    const m = plan([polygon(72)], turn);
    expect(Math.abs(m.widthM - 8)).toBeLessThan(0.1);
    expect(Math.abs(m.depthM - 8)).toBeLessThan(0.1);
  });

  it('says how much of the wall height it leaves out', () => {
    const post = Array.from({ length: 24 }, (_, i): Point => [2 + 0.5 * Math.cos((Math.PI * i) / 12), 2 + 0.5 * Math.sin((Math.PI * i) / 12)]);
    const m = plan([[[0, 0], [6, 0], [6, 5], [0, 5]], post], 0);
    const note = m.notes?.find((n) => n.code === 'line-rest');
    expect(note).toBeDefined();
    const sheet = floorPlanSvg(m, { title: 'post' }).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    expect(sheet).toContain('of the points at that height lie off the drawn walls');
  });
});
