/**
 * A drawn-area run reads every point inside the area, so the Ground detail row
 * names the drawn area, not a sample. The panel's density tip names the cells
 * the figure is divided by: measured and interpolated (the footprint).
 */
import { describe, it, expect } from 'vitest';
import { buildScanFitness, type FitnessInputs } from '../src/terrain/quality/scanFitness';
import { PILL_TIP } from '../src/ui/AnalysePanel';
import { recommendGrid } from '../src/terrain/quality/recommendGrid';

const area: FitnessInputs = {
  status: 'Preview', score: 60, crsKnown: true, datumKnown: true,
  crsName: 'WGS 84 / UTM zone 10N', datumName: 'NAVD88', measuredFraction: 0.9,
  groundDensityPerM2: 5.45, verticalRmse: 0.05, notSurveyGrade: true, unit: 'm', unitToMetres: 1,
  unclassifiedFraction: 0.1, hasGroundClass: true, coverageMode: 'full',
  densityOnSample: true, densityOnArea: true, densityReferenceFloor: 'QL1',
};

describe('ground detail on a drawn-area run', () => {
  it('states the density for the drawn area, not a sample', () => {
    const d = buildScanFitness(area).dimensions.find((x) => x.key === 'density')!;
    expect(d.summary).toBe('5.5 ground pts/m² in the drawn area; not compared with QL figures, as only the drawn area was analysed.');
    expect(d.summary).not.toMatch(/sample/);
  });
  it('the Ready verdict names the drawn area, not a sample', () => {
    const f = buildScanFitness({ ...area, status: 'Good', score: 90 });
    expect(f.verdict).toBe('Ready for terrain products: coverage and hold-out residuals pass. Ground density is stated for the drawn area only and is not graded.');
  });
  it('the Ready verdict on a sampled run still names the sample', () => {
    const f = buildScanFitness({ ...area, status: 'Good', score: 90, densityOnArea: false });
    expect(f.verdict).toBe('Ready for terrain products: coverage and hold-out residuals pass. Ground density is stated from a sample and is not graded.');
  });
  it('the grid reason names ground point spacing', () => {
    // 10,000 ground points over 10,000 m²: spacing sqrt(10000 / 10000) = 1.00 m;
    // 2.5 x spacing = 2.5 m snaps up the ladder to 5 m.
    const g = recommendGrid({ pointCount: 10_000, dataAreaM2: 10_000, widthM: 100, depthM: 100, reliefM: 20 });
    expect(g.reasons[0]).toBe('Recommended grid 5 m: ground point spacing ≈ 1.00 m (a cell holds a few ground returns).');
  });
  it('density tip names measured and interpolated cells', () => {
    expect(PILL_TIP['Ground density']).toBe('Ground returns per m² over measured and interpolated cells, not all points.');
  });
});
