/**
 * The grid recommendation reads the ground density the panel prints, not the
 * density of every analysed return. Fixture: 101 x 101 ground points (class 2)
 * on a 1 m lattice, plus two unclassified returns 8 m and 15 m above each one,
 * so ground is a third of the analysed points. Ground spacing is 1.0 m
 * (10,201 points over about 10,000 m²); all returns would read 0.58 m.
 */
import { describe, it, expect } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';

describe('grid recommendation on a scan where ground is a third of the returns', () => {
  it('uses the ground count for point spacing', () => {
    const xyz: number[] = [];
    const cls: number[] = [];
    for (let a = 0; a <= 100; a++) {
      for (let b = 0; b <= 100; b++) {
        const z = 0.02 * a + 0.01 * b;
        xyz.push(a, b, z); cls.push(2);
        xyz.push(a + 0.3, b + 0.3, z + 8); cls.push(1);
        xyz.push(a + 0.6, b + 0.6, z + 15); cls.push(1);
      }
    }
    const r = analyseContours(new Float32Array(xyz), {
      cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703',
      horizontalUnitToMetres: 1, verticalUnitToMetres: 1, classification: Uint8Array.from(cls),
    });
    const g = r.gridRecommendation!;
    expect(g).not.toBeNull();
    expect(g.pointSpacingM).toBeGreaterThan(0.9);
    expect(g.pointSpacingM).toBeLessThan(1.1);
  });
});
