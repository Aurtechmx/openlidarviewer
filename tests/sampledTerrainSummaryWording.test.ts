/**
 * sampledTerrainSummaryWording.test.ts
 *
 * The terrain summary of a scan opened as a display sample. The Dataset Story
 * named the bounding box as the point cloud's area, the scope and limiter read
 * as a full read, and the ground-detail line compared a sample-based density
 * with the QL figures. The Scan scope chip names what the run read, a
 * truncated file included.
 */

import { describe, it, expect } from 'vitest';
import { buildScanStory } from '../src/intelligence/scanStory';
import { buildScanFitness, type FitnessInputs } from '../src/terrain/quality/scanFitness';
import { scanScopeOf, scopeForSampledBasis, type SupportingMetric } from '../src/terrain/contour/terrainAssessment';
import type { AnalysedBasis } from '../src/terrain/export/analysedBasis';

describe('Dataset Story area', () => {
  it('names the bounding box as such', () => {
    const s = buildScanStory({ pointCount: 2_271_607, areaM2: 443_900 });
    expect(s.headline).toBe('Point cloud: 44.39 ha bounding box, 2.3M points');
  });

  it('leads with the measured data area when the terrain grid gives one', () => {
    const s = buildScanStory({ pointCount: 2_271_607, areaM2: 443_900, dataAreaM2: 132_300 });
    expect(s.headline).toBe('Point cloud: 13.23 ha data area (44.39 ha bounding box), 2.3M points');
  });
});

describe('Dataset Story on a display sample', () => {
  it('does not report no limiter when the load is a sample', () => {
    const s = buildScanStory({ surfaceTier: 'Good', coverageMode: 'display-sample' });
    expect(s.primaryLimiter).not.toMatch(/^None/);
    expect(s.primaryLimiter).toMatch(/sample/i);
  });
});

describe('Scan scope on a display sample', () => {
  const metrics: SupportingMetric[] = [
    { label: 'Scan scope', value: 'full', rating: 'good' },
    { label: 'DTM quality', value: '80/100', rating: 'good' },
  ];
  it('reads as a sample, not full', () => {
    const out = scopeForSampledBasis(metrics, true);
    expect(out.find((m) => m.label === 'Scan scope')).toEqual({ label: 'Scan scope', value: 'display sample', rating: 'fair' });
    expect(out.find((m) => m.label === 'DTM quality')?.value).toBe('80/100');
  });
  it('is unchanged on a full read', () => {
    expect(scopeForSampledBasis(metrics, false)).toBe(metrics);
  });
});

describe('the Scan scope word for each analysed basis', () => {
  const b = (over: Partial<AnalysedBasis>): AnalysedBasis => ({
    analysedPointCount: 1000, declaredPointCount: 1000, coverage: 'full', loadStride: null, ...over,
  });
  it('keeps the grid\'s word on a full read, a streaming set, or no basis', () => {
    expect(scanScopeOf(null)).toBeNull();
    expect(scanScopeOf(b({}))).toBeNull();
    expect(scanScopeOf(b({ coverage: 'resident-only' }))).toBeNull();
  });
  it('names a display sample, a full load analysed on a sample and a drawn area', () => {
    expect(scanScopeOf(b({ coverage: 'sampled', declaredPointCount: 9000 }))).toBe('display sample');
    expect(scanScopeOf(b({ analysedPointCount: 300, declaredPointCount: 1000 }))).toBe('full load, analysis sample');
    expect(scanScopeOf(b({ coverage: 'sampled', area: {} as AnalysedBasis['area'] }))).toBe('drawn area');
  });
  it('names a truncated file, and the sample when the run analysed part of the points read', () => {
    const cut = b({ coverage: 'partial', declaredPointCount: 1500, readPointCount: 1000 });
    expect(scanScopeOf(cut)).toBe('truncated file');
    expect(scanScopeOf({ ...cut, analysedPointCount: 990, withheldExcludedCount: 10 })).toBe('truncated file');
    expect(scanScopeOf({ ...cut, analysedPointCount: 500, residentPointCount: 1000 })).toBe('truncated file, analysis sample');
    expect(scanScopeOf({ ...cut, clip: { kept: 400, total: 1000, mode: 'keep-inside' } })).toBe('truncated file, analysis sample');
    // With the count read unknown, the chip claims no more than the claim line does: a sample.
    expect(scanScopeOf({ ...cut, readPointCount: undefined })).toBe('truncated file, analysis sample');
  });
});

describe('Ground density chip on a sample', () => {
  const metrics: SupportingMetric[] = [
    { label: 'Scan scope', value: 'full', rating: 'good' },
    { label: 'Ground density', value: '250.0 pts/m²', rating: 'good' },
  ];
  it('is neutral, as the verdict states it from a sample and does not grade it', () => {
    const out = scopeForSampledBasis(metrics, true, 'full load, analysis sample');
    expect(out.find((m) => m.label === 'Ground density')).toEqual({ label: 'Ground density', value: '250.0 pts/m²', rating: 'unknown' });
  });
  it('is neutral on a sampled grid whose scope already reads sampled', () => {
    const out = scopeForSampledBasis(metrics, false, 'display sample', true);
    expect(out.find((m) => m.label === 'Ground density')?.rating).toBe('unknown');
    expect(out.find((m) => m.label === 'Scan scope')?.value).toBe('full');
  });
  it('keeps its grade on a full read', () => {
    expect(scopeForSampledBasis(metrics, false, 'display sample', false)).toBe(metrics);
  });
});

describe('Ground detail on a sample', () => {
  const base = {
    status: 'Good', score: 80, crsKnown: true, datumKnown: true, crsName: 'x', datumName: 'y',
    measuredFraction: 0.9, groundDensityPerM2: 10.9, verticalRmse: 0.05, unit: 'm', unitToMetres: 1,
    unclassifiedFraction: 0.1, hasGroundClass: true, coverageMode: 'full',
  } as FitnessInputs;
  const density = (inp: FitnessInputs): string =>
    buildScanFitness(inp).dimensions.find((d) => d.key === 'density')?.summary ?? '';

  it('is not compared with the QL figures', () => {
    const s = density({ ...base, densityOnSample: true });
    expect(s).toContain('10.9 ground pts/m²');
    expect(s).not.toMatch(/QL1|QL2/);
    expect(s).toMatch(/sample/);
  });
  it('keeps the comparison on a full read', () => {
    expect(density(base)).toMatch(/QL1/);
  });
});
