/**
 * A floor plan is seen from above whichever axis of the scan points up. The
 * room is 6 x 4 m with a short wall from the near side, 1.5 m from the left and
 * 1.6 m long. A mirrored drawing would put its free end 2.4 m up the page.
 */

import { describe, it, expect } from 'vitest';
import { extractFloorPlan, type FloorPlanModel } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';

type Up = 'x' | 'y' | 'z';
/** Right, away and up, stored in a right-handed frame with the named axis up. */
const STORED: Record<Up, (right: number, away: number, up: number) => [number, number, number]> = {
  z: (r, a, u) => [r, a, u],
  y: (r, a, u) => [r, u, -a],
  x: (r, a, u) => [u, r, a],
};

function room(up: Up): Float32Array {
  const out: number[] = [];
  const wall = (x0: number, y0: number, x1: number, y1: number): void => {
    const length = Math.hypot(x1 - x0, y1 - y0);
    for (let a = 0; a <= length; a += 0.03) {
      for (let z = 0; z <= 2.6; z += 0.05) out.push(...STORED[up](x0 + ((x1 - x0) * a) / length, y0 + ((y1 - y0) * a) / length, z));
    }
  };
  wall(0, 0, 6, 0); wall(6, 0, 6, 4); wall(0, 4, 6, 4); wall(0, 0, 0, 4); wall(1.5, 0, 1.5, 1.6);
  for (const z of [0, 2.6]) for (let x = 0; x <= 6; x += 0.05) for (let y = 0; y <= 4; y += 0.05) out.push(...STORED[up](x, y, z));
  return Float32Array.from(out);
}

/** Highest point of the short wall above the near side of the plan. */
function shortWallEnd(m: FloorPlanModel): number {
  const [x0, y0, x1, y1] = m.bbox;
  const inner = m.wallRings.flat().filter(([x, y]) => x > x0 + 0.4 && x < x1 - 0.4 && y > y0 + 0.4 && y < y1 - 0.4);
  expect(inner.length).toBeGreaterThan(0);
  return inner[0][1] - y0;
}

describe('a floor plan of a scan with any axis up', () => {
  const cases = (['z', 'y', 'x'] as const).flatMap((up) => [true, false].map((fittedWalls) => ({ up, fittedWalls })));
  it.each(cases)('is not mirrored: %o', ({ up, fittedWalls }) => {
    const m = extractFloorPlan(room(up), { upAxis: up, unitKnown: true, fittedWalls });
    expect(m.openings !== undefined).toBe(fittedWalls);
    expect(Math.abs(shortWallEnd(m) - 1.6)).toBeLessThan(0.1);
  });

  it.each([['z', '+Y'], ['y', '\u2212Z'], ['x', '+Z']] as const)('names the axis up the page of a %s-up scan', (up, label) => {
    const svg = floorPlanSvg(extractFloorPlan(room(up), { upAxis: up, unitKnown: true }), { title: 'room' });
    expect(svg).toContain(`>${label}</text></g>`);
  });

  it('names the stored axis of a Y-up scan whose points were turned to Z-up', () => {
    const svg = floorPlanSvg(extractFloorPlan(room('z'), { upAxis: 'z', storedUpAxis: 'y', unitKnown: true }), { title: 'room' });
    expect(svg).toContain('>\u2212Z</text></g>');
    expect(svg).not.toContain('+Y');
  });
});
