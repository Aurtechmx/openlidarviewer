import { describe, it, expect } from 'vitest';
import { analysedBasisLine, analysedBasisOf, assessmentOnBasis, readinessOnBasis, RESIDENT_SET_REASON, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { buildExportHealth, storyCoverageFields, type ScanStoryInputs } from '../src/intelligence/scanStory';
import { TERRAIN_REPORT_TEXT } from '../src/i18n/deliverables/terrainReport';

describe('readinessOnBasis', () => {
  it('does not state Ready on a sampled grid', () => {
    expect(readinessOnBasis('Ready', '', null, 'sampled').tier).toBe('Preview');
  });
  it('keeps Ready on a full read and leaves other tiers alone', () => {
    expect(readinessOnBasis('Ready', '', null, 'full').tier).toBe('Ready');
    expect(readinessOnBasis('Blocked', 'why', null, 'sampled')).toEqual({ tier: 'Blocked', reason: 'why' });
  });
});

describe('a run on a fully loaded stream', () => {
  // Every record resident and read without a stride: N of N points, but the basis is the resident set.
  const basis: AnalysedBasis = { analysedPointCount: 1000, declaredPointCount: 1000, coverage: 'resident-only', loadStride: null };

  it('is held at Preview for the resident set, not called a sample', () => {
    const shown = readinessOnBasis('Ready', '', basis, 'full');
    expect(shown).toEqual({ tier: 'Preview', reason: RESIDENT_SET_REASON });
    expect(shown.reason).not.toMatch(/sample/i);
  });

  it('names the resident set in the deliverable note', () => {
    const a = assessmentOnBasis({ exportReadiness: 'Ready', exportReason: '', bestFor: 'x', deliverableNote: 'y' }, basis, 'full');
    expect(a.deliverableNote).toBe('resident streaming set, whole-dataset support not claimed');
    expect(a.deliverableNote).not.toMatch(/sample/i);
  });

  it('keeps the sample and drawn-area reasons for a static sample and a drawn area', () => {
    const sample: AnalysedBasis = { ...basis, coverage: 'sampled', analysedPointCount: 100 };
    expect(readinessOnBasis('Ready', '', sample, 'sampled').reason).toBe('Only a sample of the scan was analysed, so whole-dataset support is not claimed.');
    expect(assessmentOnBasis({ exportReadiness: 'Ready', exportReason: '', deliverableNote: 'y' }, sample, 'sampled').deliverableNote).toBe('sample only, whole dataset not analysed');
  });

  it('the Export review does not say "Only a sample" under a Full cloud scope', () => {
    const scope = storyCoverageFields('resident-only', null, { residentPointCount: 1000, sourcePointCount: 1000, octree: { isComplete: true } }, 'full');
    expect(scope.coverageMode).toBe('full');
    const shown = readinessOnBasis('Ready', '', basis, 'full');
    const inputs: ScanStoryInputs = {
      surfaceTier: 'Good', coverageMode: scope.coverageMode, crsKnown: true, datumKnown: true,
      terrainExportReadiness: shown.tier, terrainBasisNote: shown.reason,
    };
    const h = buildExportHealth(inputs);
    expect(h.rows.find((r) => r.label === 'Scan scope')?.value).toBe('Full cloud');
    expect(h.blockers.some((b) => /Only a sample/.test(b))).toBe(false);
    expect(h.blockers).toContain(RESIDENT_SET_REASON);
  });

  it('keeps the sample reason for a strided subsample of the resident set', () => {
    // A stream over the analysis budget is gathered with a stride: 300,000 of 1,000,000 resident points.
    const strided: AnalysedBasis = { analysedPointCount: 300000, declaredPointCount: 1000000, coverage: 'resident-only', loadStride: null, residentPointCount: 1000000 };
    const shown = readinessOnBasis('Ready', '', strided, 'full');
    expect(shown.reason).not.toBe(RESIDENT_SET_REASON);
    expect(shown).toEqual({ tier: 'Preview', reason: 'Only a sample of the scan was analysed, so whole-dataset support is not claimed.' });
    expect(assessmentOnBasis({ exportReadiness: 'Ready', exportReason: '', deliverableNote: 'y' }, strided, 'full').deliverableNote).toBe('sample only, whole dataset not analysed');
  });

  it('names the resident set when every resident point but the Withheld ones was read', () => {
    // 1,000 resident, no stride, 40 dropped as Withheld: 960 analysed.
    const b = analysedBasisOf({ coverage: 'resident-only', pointCount: 1000 }, 960, 1000, null, 1000, 40);
    expect(b.residentPointCount).toBeUndefined();
    expect(b.withheldExcludedCount).toBe(40);
    expect(readinessOnBasis('Ready', '', b, 'full')).toEqual({ tier: 'Preview', reason: RESIDENT_SET_REASON });
    expect(assessmentOnBasis({ exportReadiness: 'Ready', exportReason: '', deliverableNote: 'y' }, b, 'full').deliverableNote).toBe('resident streaming set, whole-dataset support not claimed');
    expect(analysedBasisLine(b)).not.toMatch(/subsample/);
  });

  it('still records a strided read with Withheld points as a subsample', () => {
    // Stride 4 over 1,000 resident: 250 candidates, 10 of them Withheld.
    const b = analysedBasisOf({ coverage: 'resident-only', pointCount: 1000 }, 240, 1000, null, 1000, 10);
    expect(b.residentPointCount).toBe(1000);
    expect(readinessOnBasis('Ready', '', b, 'full').reason).toBe('Only a sample of the scan was analysed, so whole-dataset support is not claimed.');
  });

  it('does not call a display sample reduced further when only Withheld points were left out', () => {
    const b = analysedBasisOf({ coverage: 'sampled', pointCount: 1000 }, 960, 4000, null, 1000, 40);
    expect(b.residentPointCount).toBeUndefined();
    expect(analysedBasisLine(b)).not.toMatch(/analysed subsample/);
    // The stride comes from the loaded count (analysed plus Withheld), not the analysed count alone.
    expect(b.loadStride).toBe(4);
    expect(analysedBasisLine(b)).toContain('display sample, stride 4');
  });

  it('does not state a false stride when Withheld points make the analysed count a whole fraction', () => {
    // Loaded 6000 of 12000 (stride 2); 2000 Withheld left out, 4000 analysed.
    const b = analysedBasisOf({ coverage: 'sampled', pointCount: 6000 }, 4000, 12000, null, 6000, 2000);
    expect(b.loadStride).toBe(2);
    expect(analysedBasisLine(b)).toContain('display sample, stride 2');
    expect(analysedBasisLine(b)).not.toContain('stride 3');
  });

  it('keeps the sample reason for a clip box share of the resident set', () => {
    const clipped: AnalysedBasis = { ...basis, analysedPointCount: 400, clip: { kept: 400, total: 1000, mode: 'keep-inside' } };
    expect(readinessOnBasis('Ready', '', clipped, 'full').reason).not.toBe(RESIDENT_SET_REASON);
    expect(assessmentOnBasis({ exportReadiness: 'Ready', exportReason: '', deliverableNote: 'y' }, clipped, 'full').deliverableNote).toBe('sample only, whole dataset not analysed');
  });

  it('has a row in every export language', () => {
    expect(TERRAIN_REPORT_TEXT.residentSetReason[0]).toBe(RESIDENT_SET_REASON);
    expect(TERRAIN_REPORT_TEXT.noteResident[0]).toBe('resident streaming set, whole-dataset support not claimed');
  });
});
