/**
 * lassoSelfCrossing.test.ts
 *
 * A hand-drawn lasso often overshoots its start or loops at the end, so the
 * stroke crosses itself. That ring is not a usable footprint: the volume
 * integration rejects it and every figure came back zero. The drawn ring is
 * used only when it is a simple polygon; otherwise the selection's convex hull
 * is the footprint, labelled as such.
 */
import { describe, it, expect } from 'vitest';
import { volumeFromLassoWithFootprint } from '../src/render/measure/lassoVolume';
import type { Vec3 } from '../src/render/navMath';

function pile() {
  const pts: number[] = [];
  for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
    const x = i * 0.5, y = j * 0.5;
    const r = Math.hypot(x - 5, y - 5);
    pts.push(x, y, Math.max(0, 3 - r));
  }
  const positions = new Float32Array(pts);
  return { positions, selected: Array.from({ length: positions.length / 3 }, (_, i) => i) };
}

describe('a self-crossing lasso', () => {
  it('falls back to the convex hull and still gives a volume', () => {
    const { positions, selected } = pile();
    // A square whose stroke overshoots the start: the edge back down from
    // (0,10) crosses the first edge before the ring closes.
    const overshoot = (z: number): Vec3[] => [[0, 0, z], [10, 0, z], [10, 10, z], [0, 10, z], [1, -1, z]];
    const out = volumeFromLassoWithFootprint({ positions, selected, footprint: overshoot });
    expect(out.result.validity).toBe('ok');
    expect(out.footprintBasis).toBe('convex-hull');
    expect(out.result.fill).toBeGreaterThan(0);
    expect(out.result.pointsInPolygon).toBeGreaterThan(0);
  });

  it('keeps a simple drawn ring as the footprint', () => {
    const { positions, selected } = pile();
    const square = (z: number): Vec3[] => [[0, 0, z], [10, 0, z], [10, 10, z], [0, 10, z]];
    const out = volumeFromLassoWithFootprint({ positions, selected, footprint: square });
    expect(out.footprintBasis).toBe('drawn-lasso');
    expect(out.result.validity).toBe('ok');
  });
});
