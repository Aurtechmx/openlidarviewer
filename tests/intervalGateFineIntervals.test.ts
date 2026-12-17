/**
 * intervalGateFineIntervals.test.ts
 *
 * The 0.1 and 0.25 candidates: a low-relief surface with a small measured
 * error gets fine contours, the same surface with a large error gets none,
 * and a surface that an interval of 0.5 or coarser serves is recommended that
 * interval.
 */

import { describe, expect, it } from 'vitest';
import { gateIntervals } from '../src/terrain/contour/intervalGate';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';

const supported = (r: ReturnType<typeof gateIntervals>) =>
  r.options.filter((o) => o.supported).map((o) => o.intervalM);

/** A `size` by `size` plane on a 1 m spacing rising `rise` along x from exactly 100. */
function plane(size: number, rise: number): Float32Array {
  const pts: number[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) pts.push(x, y, 100 + (rise * x) / (size - 1));
  }
  return new Float32Array(pts);
}

describe('gateIntervals: 0.1 and 0.25 candidates', () => {
  it('offers the default candidates 0.1, 0.25, 0.5, 1, 2, 5, 10', () => {
    const r = gateIntervals({ cellSizeM: 1, elevationRangeM: 50, rmseM: 0.01 });
    expect(r.options.map((o) => o.intervalM)).toEqual([0.1, 0.25, 0.5, 1, 2, 5, 10]);
  });

  it('gives a gentle 0.3 m slope with a low RMSE a 0.1 or 0.25 interval', () => {
    const r = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.3, rmseM: 0.02, minZ: 100, maxZ: 100.3 });
    expect(supported(r)).toEqual([0.1, 0.25]);
    expect([0.1, 0.25]).toContain(r.recommendedM);
    expect(r.reliefTooSmall).toBeUndefined();
  });

  it('gives the same slope with a high RMSE no interval', () => {
    const r = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.3, rmseM: 0.2, minZ: 100, maxZ: 100.3 });
    expect(supported(r)).toEqual([]);
    expect(r.recommendedM).toBeNull();
    const byInterval = new Map(r.options.map((o) => [o.intervalM, o]));
    expect(byInterval.get(0.1)!.reason).toMatch(/finer than 2× surface error/);
    expect(byInterval.get(0.25)!.reason).toMatch(/finer than 2× surface error/);
  });

  it('refuses 0.1 at an RMSE just over half of it, by the 2x rule', () => {
    const r = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.3, rmseM: 0.06, minZ: 100, maxZ: 100.3 });
    expect(supported(r)).toEqual([0.25]);
    expect(r.recommendedM).toBe(0.25);
  });

  it('keeps 0.5 on a 2 m surface that 0.25 would also serve', () => {
    const r = gateIntervals({ cellSizeM: 1, elevationRangeM: 2, rmseM: 0.05, minZ: 100, maxZ: 102 });
    expect(supported(r)).toContain(0.25);
    expect(r.recommendedM).toBe(0.5);
  });

  it('keeps 1 on a 1.5 m surface with no RMSE', () => {
    const r = gateIntervals({ cellSizeM: 1, elevationRangeM: 1.5 });
    expect(r.recommendedM).toBe(1);
  });

  it('keeps 2 on a 50 m surface with a 1 m RMSE', () => {
    const r = gateIntervals({ cellSizeM: 1, elevationRangeM: 50, rmseM: 1 });
    expect(r.recommendedM).toBe(2);
  });

  it('names 0.1 as the finest interval when the relief draws no line at any', () => {
    const r = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.05, rmseM: 0.01, minZ: 100.01, maxZ: 100.06, unitLabel: 'm' });
    expect(r.recommendedM).toBeNull();
    expect(r.reliefTooSmall).toBe(
      'The relief (0.05 m) is too small for the finest contour interval offered (0.1 m), so no contours are drawn.',
    );
  });
});

describe('a 0.3 m plane through the terrain pipeline', () => {
  it('draws contour lines at a 0.1 or 0.25 interval', () => {
    const size = 60;
    const result = contoursFromCore(computeTerrainCore(plane(size, 0.3), {
      cellSizeM: 1, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1, horizontalUnitToMetres: 1,
      classification: new Uint8Array(size * size).fill(2),
    }));
    expect([0.1, 0.25]).toContain(result.intervalM);
    expect(result.contours.levels.length).toBeGreaterThan(0);
  });
});

describe('fine intervals without a measured RMSE', () => {
  it('are not offered, and the relief sentence names 0.5', () => {
    const g = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.3, minZ: 100.1, maxZ: 100.4 });
    for (const i of [0.1, 0.25]) {
      const o = g.options.find((x) => x.intervalM === i)!;
      expect(o.supported).toBe(false);
      expect(o.reason).toBe('finer than 0.5 needs a measured surface RMSE');
    }
    expect(g.recommendedM).toBeNull();
    expect(g.reliefTooSmall).toBe('The relief (0.3) is too small for the finest contour interval offered (0.5), so no contours are drawn.');
  });
});
