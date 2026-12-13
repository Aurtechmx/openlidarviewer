/**
 * The grid recommendation on a strided (sampled) run reads the same ground
 * density the panel reports: the analysed count scaled back to the scan, over
 * the area the surface covers. Dividing the grid RECTANGLE by the SAMPLED
 * count would read a stride-4 run of an irregular site at about 2.9 times the
 * true point spacing and advise a 5 m grid where a full read gives 1 m.
 *
 * Expected figures recomputed independently in Python (numpy) on the same
 * fixture: 163,878 lattice points at 0.35 m inside the triangle x + y <= 200,
 * every 4th one analysed (40,970), 2 m cells. Footprint 20,200 m² of a
 * 40,000 m² rectangle. Scaled count over footprint: spacing 0.351 m, rule
 * 2.5 x 0.351 = 0.878, ladder 1 m. Sampled count over rectangle: spacing
 * 0.988 m, rule 2.47, ladder 5 m.
 */
import { describe, it, expect } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { recommendGrid } from '../src/terrain/quality/recommendGrid';

function stridedTriangle(): Float32Array {
  const s = 0.35;
  const n = Math.floor(200 / s + 1e-9) + 1;
  const out: number[] = [];
  let i = 0;
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      const x = a * s; const y = b * s;
      if (x + y > 200) continue;
      if (i++ % 4 === 0) out.push(x, y, 0.02 * x + 0.01 * y);
    }
  }
  return new Float32Array(out);
}

describe('grid recommendation on a stride-4 run', () => {
  it('advises the grid a full read of the same ground gives (1 m, not 5 m)', () => {
    const pts = stridedTriangle();
    expect(pts.length / 3).toBe(40_970);
    const r = analyseContours(pts, {
      cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703',
      horizontalUnitToMetres: 1, verticalUnitToMetres: 1, samplePointScale: 4,
    });
    const g = r.gridRecommendation!;
    expect(g).not.toBeNull();
    expect(g.pointSpacingM).toBeGreaterThan(0.33);
    expect(g.pointSpacingM).toBeLessThan(0.37);
    expect(g.cellSizeM).toBe(1);
  });

  it('recommendGrid uses the data area for spacing and the rectangle only for memory', () => {
    const g = recommendGrid({ pointCount: 163_880, dataAreaM2: 20_200, widthM: 200, depthM: 200, reliefM: 4 });
    expect(g.pointSpacingM).toBeCloseTo(Math.sqrt(20_200 / 163_880), 6);
    expect(g.cellSizeM).toBe(1);
  });
});
