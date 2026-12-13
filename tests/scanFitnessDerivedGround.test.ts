/**
 * scanFitnessDerivedGround.test.ts: when the run's ground is not confirmed as
 * the producer's class 2 as delivered, the fitness verdict does not read
 * "Ready for terrain products" under a Review DTM. A run on the producer's
 * class 2 keeps the Ready text.
 */
import { describe, it, expect } from 'vitest';
import { buildScanFitness, GROUND_NOT_PRODUCER, GROUND_FROM_SMRF, type FitnessInputs } from '../src/terrain/quality/scanFitness';

/** A producer tile with class 1 left on 39% of the points, graded Good. */
function good(over: Partial<FitnessInputs> = {}): FitnessInputs {
  return {
    status: 'Good',
    score: 90,
    crsKnown: true,
    datumKnown: true,
    crsName: 'NAD83 / UTM zone 12N',
    datumName: 'NAVD88',
    measuredFraction: 0.95,
    groundDensityPerM2: 4,
    verticalRmse: 0.05,
    notSurveyGrade: true,
    unit: 'm',
    unitToMetres: 1,
    unclassifiedFraction: 0.39,
    hasGroundClass: true,
    coverageMode: 'full',
    ...over,
  };
}

describe('fitness verdict on a run whose ground is not the producer\'s', () => {
  it('a run on the producer\'s class 2 keeps the Ready text', () => {
    const f = buildScanFitness(good({ groundIsDerived: false }));
    expect(f.verdict).toMatch(/^Ready for terrain products/);
    expect(f.dimensions.find((d) => d.key === 'classification')!.tone).not.toBe('review');
  });

  it('derived ground reads usable with caveats and names the ground', () => {
    const f = buildScanFitness(good({ groundIsDerived: true }));
    expect(f.verdict).not.toMatch(/Ready for terrain products/);
    expect(f.verdict).toBe('Usable, with caveats: ground is not confirmed as the producer’s class 2 as delivered.');
    const c = f.dimensions.find((d) => d.key === 'classification')!;
    expect(c.tone).toBe('review');
    expect(c.summary).toBe(`Partly classified: 39% of points are unclassified. ${GROUND_NOT_PRODUCER}`);
  });

  it('the density-from-sample case is held the same way', () => {
    const f = buildScanFitness(good({ groundIsDerived: true, densityOnSample: true }));
    expect(f.verdict).not.toMatch(/Ready for terrain products/);
    expect(f.verdict).toMatch(/ground is not confirmed as the producer’s class 2/);
  });

  it('a scan with no ground class keeps its own wording', () => {
    const f = buildScanFitness(good({ groundIsDerived: true, hasGroundClass: false }));
    expect(f.dimensions.find((d) => d.key === 'classification')!.summary).toBe('No ground classification: ground was derived, not provided.');
    expect(f.verdict).toBe('Usable, with caveats: points aren’t classified to ground.');
  });
});

describe('fitness verdict on a run that drew no contour lines', () => {
  const reason = 'The relief (0.3 m) is too small for the finest contour interval offered (0.5 m), so no contours are drawn.';

  it('names the DEM, not terrain products, and gives the reason', () => {
    const f = buildScanFitness(good({ groundIsDerived: false, noLinesReason: reason, exportReady: true }));
    expect(f.verdict).toBe(`Ready for DEM export, measurement and inspection: coverage, density and hold-out residuals all pass. ${reason}`);
  });

  it('does not name DEM export when density is stated from a sample, as export readiness is then Preview', () => {
    const f = buildScanFitness(good({ groundIsDerived: false, densityOnSample: true, noLinesReason: reason, exportReady: false }));
    expect(f.verdict).toMatch(/^Ready for measurement, inspection and terrain analysis: coverage and hold-out residuals pass\./);
    expect(f.verdict).not.toContain('DEM export');
    expect(f.verdict.endsWith(reason)).toBe(true);
  });

  it('does not name DEM export with a known CRS and datum when export readiness on the basis is not Ready', () => {
    const f = buildScanFitness(good({ groundIsDerived: false, noLinesReason: reason, exportReady: false }));
    expect(f.verdict).toBe(`Ready for measurement, inspection and terrain analysis: coverage, density and hold-out residuals all pass. ${reason}`);
    expect(buildScanFitness(good({ groundIsDerived: false, noLinesReason: reason })).verdict).not.toContain('DEM export');
  });

  it('does not name DEM export without a vertical datum', () => {
    const f = buildScanFitness(good({ groundIsDerived: false, datumKnown: false, datumName: undefined, noLinesReason: reason, exportReady: false }));
    expect(f.dimensions.find((d) => d.key === 'georeferencing')!.tone).not.toBe('review');
    expect(f.verdict).not.toContain('DEM export');
    expect(f.verdict).toBe(`Ready for measurement, inspection and terrain analysis: coverage, density and hold-out residuals all pass. ${reason}`);
  });

  it('does not name DEM export without a CRS', () => {
    const f = buildScanFitness(good({ groundIsDerived: false, crsKnown: false, crsName: undefined, noLinesReason: reason, exportReady: false }));
    expect(f.verdict).not.toContain('DEM export');
  });

  it('a verdict that is not Ready keeps its own wording', () => {
    const f = buildScanFitness(good({ groundIsDerived: true, noLinesReason: reason }));
    expect(f.verdict).toBe('Usable, with caveats: ground is not confirmed as the producer’s class 2 as delivered.');
  });
});

describe('scan fitness names the SMRF filter when the run used it', () => {
  it('says SMRF, as the report and the DEM README do', () => {
    const f = buildScanFitness(good({ groundIsDerived: true, groundSource: 'smrf' }));
    const c = f.dimensions.find((d) => d.key === 'classification')!;
    expect(c.summary).toContain(GROUND_FROM_SMRF);
    expect(c.summary).not.toContain(GROUND_NOT_PRODUCER);
  });
});
