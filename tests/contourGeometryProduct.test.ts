/**
 * contourGeometryProduct.test.ts
 *
 * The analytical/cartographic split (spec §15.4): analytical geometry is exact
 * and immutable under cartographic settings, cartographic references the
 * analytical hash and is never labelled exact, separate features (gaps) are not
 * bridged, and the generalization record carries honest displacement stats.
 */

import { describe, it, expect } from 'vitest';
import {
  analyticalProduct,
  cartographicProduct,
  isExactGeometry,
} from '../src/terrain/contourStudio/contourGeometryProduct';
import type { ContourFeature } from '../src/terrain/contour/contourFeatureModel';
import { knownUnit, unknownUnit } from '../src/units/units';

function feature(coords: Array<[number, number]>, over: Partial<ContourFeature> = {}): ContourFeature {
  return {
    value: 10,
    isIndex: false,
    grade: 'solid',
    meanConfidence: 90,
    closed: false,
    coordinates: coords,
    ...over,
  } as ContourFeature;
}

// A jagged line whose interior vertices deviate ~1 unit from the straight chord.
const jagged = feature([
  [0, 0], [1, 1], [2, 0], [3, 1], [4, 0], [5, 1], [6, 0],
]);

describe('analyticalProduct', () => {
  it('is exact, unsmoothed, with no generalization and no source hash', () => {
    const a = analyticalProduct([jagged]);
    expect(a.role).toBe('analytical-isoline');
    expect(isExactGeometry(a)).toBe(true);
    expect(a.generalization).toBeNull();
    expect(a.sourceAnalyticalHash).toBeNull();
    expect(a.features[0].coordinates).toEqual(jagged.coordinates);
  });

  it('hash is stable for equal geometry and differs when geometry changes', () => {
    expect(analyticalProduct([jagged]).contentHash).toBe(analyticalProduct([jagged]).contentHash);
    const moved = feature([[0, 0], [1, 5], [2, 0]]);
    expect(analyticalProduct([moved]).contentHash).not.toBe(analyticalProduct([jagged]).contentHash);
  });
});

describe('cartographicProduct', () => {
  const analytical = analyticalProduct([jagged]);

  it('is a generalization, references the analytical hash, and is not exact', () => {
    const carto = cartographicProduct(analytical, { toleranceSource: 2, horizontalUnit: knownUnit(1) });
    expect(carto.role).toBe('cartographic-generalization');
    expect(isExactGeometry(carto)).toBe(false);
    expect(carto.sourceAnalyticalHash).toBe(analytical.contentHash);
    expect(carto.generalization).not.toBeNull();
  });

  it('does NOT mutate the analytical product', () => {
    const before = analytical.features[0].coordinates.map((p) => [...p]);
    cartographicProduct(analytical, { toleranceSource: 5, horizontalUnit: knownUnit(1) });
    expect(analytical.features[0].coordinates).toEqual(before);
    expect(analytical.role).toBe('analytical-isoline');
  });

  it('actually simplifies at a large tolerance (fewer vertices)', () => {
    const carto = cartographicProduct(analytical, { toleranceSource: 5, horizontalUnit: knownUnit(1) });
    expect(carto.features[0].coordinates.length).toBeLessThan(jagged.coordinates.length);
  });

  it('records displacement within the tolerance and a metre-equivalent when known', () => {
    const carto = cartographicProduct(analytical, { toleranceSource: 2, horizontalUnit: knownUnit(0.3048) });
    const g = carto.generalization!;
    expect(g.maxDisplacementSource).toBeGreaterThanOrEqual(0);
    expect(g.p95DisplacementSource).toBeGreaterThanOrEqual(0);
    expect(g.meanDisplacementSource).toBeLessThanOrEqual(g.maxDisplacementSource);
    expect(g.toleranceMetres).toBeCloseTo(2 * 0.3048, 9);
  });

  it('p95DisplacementSource is the canonical type-7 quantile, not nearest rank', () => {
    // Both feature sets collapse to a straight chord from the first to the last
    // vertex under an oversized tolerance (max interior perpendicular distance
    // is n - 2, well under toleranceSource: 1000), so each original vertex's
    // recorded displacement is exactly its own y-offset from that chord — a
    // fully known, independently-checkable set for every n.
    for (const n of [10, 25]) {
      const coords: Array<[number, number]> = [[0, 0]];
      for (let i = 1; i <= n - 2; i++) coords.push([i, i]);
      coords.push([n - 1, 0]);
      const carto = cartographicProduct(analyticalProduct([feature(coords)]), {
        toleranceSource: 1000,
        horizontalUnit: knownUnit(1),
      });
      const displacements = [0, ...Array.from({ length: n - 2 }, (_, i) => i + 1), 0].sort((a, b) => a - b);
      // Type-7 (linear interpolation between order statistics), computed here
      // independently of src/terrain/quantile.ts, per NumPy/R/Excel PERCENTILE.INC.
      const rank = 0.95 * (displacements.length - 1);
      const lo = Math.floor(rank);
      const hi = Math.ceil(rank);
      const w = rank - lo;
      const type7 = displacements[lo] * (1 - w) + displacements[hi] * w;
      // Nearest rank (the pre-fix local convention), for contrast: at these n
      // the two conventions disagree, so this pins the fix, not a coincidence.
      const nearestRank = displacements[Math.min(displacements.length - 1, Math.ceil(0.95 * displacements.length) - 1)];
      expect(type7).not.toBeCloseTo(nearestRank, 6);

      expect(carto.generalization!.p95DisplacementSource).toBeCloseTo(type7, 9);
    }
  });

  it('reports null metre tolerance when the horizontal unit is unknown', () => {
    const carto = cartographicProduct(analytical, { toleranceSource: 2, horizontalUnit: unknownUnit() });
    expect(carto.generalization!.toleranceMetres).toBeNull();
  });

  it('does not bridge gaps: two separate features stay two features', () => {
    const a = feature([[0, 0], [1, 0], [2, 0]]);
    const b = feature([[10, 0], [11, 0], [12, 0]]); // a gap away from `a`
    const analyticalTwo = analyticalProduct([a, b]);
    const carto = cartographicProduct(analyticalTwo, { toleranceSource: 5, horizontalUnit: knownUnit(1) });
    expect(carto.features).toHaveLength(2);
  });

  it('flags topology change when a closed ring collapses below a triangle', () => {
    const tinyRing = feature([[0, 0], [0.1, 0.1], [0.2, 0], [0.1, -0.1], [0, 0]], { closed: true });
    const carto = cartographicProduct(analyticalProduct([tinyRing]), {
      toleranceSource: 100, // absurd tolerance collapses the ring
      horizontalUnit: knownUnit(1),
    });
    expect(carto.generalization!.topologyPreserved).toBe(false);
  });

  it('does not claim a topology it has not checked', () => {
    // The chord of the first line runs over the second.
    const a = feature([[0, 0], [1, 1], [2, 0]]);
    const b = feature([[1, -0.5], [1, 0.5]], { value: 11 });
    const carto = cartographicProduct(analyticalProduct([a, b]), { toleranceSource: 1.1, horizontalUnit: knownUnit(1) });
    expect(carto.features[0].coordinates).toEqual([[0, 0], [2, 0]]);
    expect(carto.generalization!.topologyPreserved).toBeNull();
  });

  it('rejects a per-feature tolerance that is not finite, and accepts a finite one', () => {
    const withTolerance = (t: number) =>
      cartographicProduct(analytical, { toleranceSource: 2, horizontalUnit: knownUnit(1), toleranceForFeature: () => t });
    for (const bad of [Number.NaN, Infinity, -Infinity]) expect(() => withTolerance(bad)).toThrow();
    expect(withTolerance(0.5).features[0].coordinates).toEqual(jagged.coordinates);
    expect(withTolerance(0).features[0].coordinates).toEqual(jagged.coordinates);
  });

  it('rejects a non-positive or non-finite tolerance', () => {
    expect(() => cartographicProduct(analytical, { toleranceSource: 0, horizontalUnit: knownUnit(1) })).toThrow(/positive/i);
    expect(() => cartographicProduct(analytical, { toleranceSource: Number.NaN, horizontalUnit: knownUnit(1) })).toThrow();
  });
});

describe('method version comes from the registry (fail-closed)', () => {
  const analytical = analyticalProduct([jagged]);

  it('stamps the registered version, not a hardcoded literal', () => {
    // Registry versions are integers; the product carries them as strings.
    expect(analyticalProduct([jagged]).methodVersion).toBe('2'); // olv.contour.analytical@2
    expect(
      cartographicProduct(analytical, { toleranceSource: 2, horizontalUnit: knownUnit(1) }).methodVersion,
    ).toBe('2'); // olv.contour.generalize.dp@2
  });

  it('throws on an unregistered method id rather than stamping a phantom method', () => {
    expect(() => analyticalProduct([jagged], { methodId: 'olv.contour.ghost' })).toThrow(/Unknown method id/);
    expect(() =>
      cartographicProduct(analytical, {
        toleranceSource: 2,
        horizontalUnit: knownUnit(1),
        methodId: 'olv.contour.ghost',
      }),
    ).toThrow(/Unknown method id/);
  });
});

describe('cartographic displacement beyond the ends of a chord', () => {
  for (const x of [2, 1.15, -1, -0.15]) {
    it(`keeps a bend at x = ${x} outside the finite segment tolerance`, () => {
      const points: Array<[number, number]> = [[0, 0], [x, 0.05], [1, 0]];
      const a = analyticalProduct([feature(points)]);
      const result = cartographicProduct(a, { toleranceSource: 0.1, horizontalUnit: knownUnit(1) });
      expect(result.features[0]!.coordinates).toEqual(points);
      expect(result.generalization!.maxDisplacementSource).toBeLessThanOrEqual(0.1);
    });
  }
});
