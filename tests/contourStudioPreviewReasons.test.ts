/**
 * contourStudioPreviewReasons.test.ts
 *
 * The one line under Contour Studio's Claim that says why the exports are
 * previews. It replaced a long "Preliminary DEM" box, so every fact that box
 * carried (the analysed scope and the readiness reason) is pinned here.
 */

import { describe, it, expect } from 'vitest';
import { previewReasons, type AnalysedBasis } from '../src/terrain/export/analysedBasis';

const SAMPLE = { coverage: 'full', analysedPointCount: 258_495, declaredPointCount: 1_033_979 } as AnalysedBasis;
const AREA = { coverage: 'full', analysedPointCount: 289, declaredPointCount: 289, area: { name: 'Area 1' } } as unknown as AnalysedBasis;
const FULL = { coverage: 'full', analysedPointCount: 100, declaredPointCount: 100 } as AnalysedBasis;
const SAMPLE_REASON = 'Only a sample of the scan was analysed, so whole-dataset support is not claimed.';

describe('previewReasons', () => {
  it('a Ready run held back by its sample gives the sample reason alone', () => {
    expect(previewReasons('Ready', { exportReadiness: 'Preview', exportReason: SAMPLE_REASON }, 'full', SAMPLE)).toEqual([SAMPLE_REASON]);
  });

  it('a sample with a georeferencing gap names both, scope first', () => {
    expect(previewReasons('Preview', { exportReadiness: 'Preview', exportReason: 'vertical datum unknown' }, 'full', SAMPLE))
      .toEqual(['Only a sample of the scan was analysed.', 'Vertical datum unknown.']);
  });

  it('a drawn area is named as one', () => {
    expect(previewReasons('Preview', { exportReadiness: 'Preview', exportReason: 'CRS unknown' }, 'full', AREA)[0])
      .toBe('Only the drawn area was analysed.');
  });

  it('a partial grid names its scope', () => {
    expect(previewReasons('Ready', { exportReadiness: 'Ready', exportReason: '' }, 'resident-only', FULL)).toEqual(['Only the loaded points were analysed.']);
    expect(previewReasons('Ready', { exportReadiness: 'Ready', exportReason: '' }, 'sampled', FULL)).toEqual(['Only a sample of the scan was analysed.']);
  });

  it('a full read held back by its surface gives the surface reason as a sentence', () => {
    expect(previewReasons('Preview', { exportReadiness: 'Preview', exportReason: 'surface quality is below export grade' }, 'full', FULL))
      .toEqual(['Surface quality is below export grade.']);
  });

  it('a Ready full read has nothing to say', () => {
    expect(previewReasons('Ready', { exportReadiness: 'Ready', exportReason: '' }, 'full', FULL)).toEqual([]);
  });
});

describe('previewReasons on a streaming set', () => {
  const RESIDENT = { coverage: 'resident-only', analysedPointCount: 2_500, declaredPointCount: 10_000 } as AnalysedBasis;
  it('names the loaded points, not a sample, when the basis alone holds the run back', () => {
    expect(previewReasons('Ready', { exportReadiness: 'Preview', exportReason: SAMPLE_REASON }, 'full', RESIDENT))
      .toEqual(['Only the loaded points were analysed, so whole-dataset support is not claimed.']);
  });
  it('names the loaded points with a surface reason after them', () => {
    expect(previewReasons('Blocked', { exportReadiness: 'Blocked', exportReason: 'too little measured ground' }, 'resident-only', RESIDENT))
      .toEqual(['Only the loaded points were analysed.', 'Too little measured ground.']);
  });
});
