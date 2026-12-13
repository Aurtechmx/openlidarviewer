/**
 * analysePillLabel.test.ts: the Surface model stats chip labels name the base
 * their share is taken over.
 */
import { describe, it, expect } from 'vitest';
import { densityStrideNote, pillLabel } from '../src/ui/AnalysePanel';

describe('pillLabel', () => {
  it('says the empty share is of the survey area on a whole-scan run', () => {
    expect(pillLabel('Empty cells', false)).toBe('Empty cells (of survey area)');
  });
  it('says the empty share is of the selected area on a drawn-area run', () => {
    expect(pillLabel('Empty cells', true)).toBe('Empty cells (of selected area)');
  });
  it('keeps the other labels', () => {
    expect(pillLabel('Ground density', true)).toBe('Ground point density');
    expect(pillLabel('DTM quality', false)).toBe('DTM quality');
  });
});

describe('densityStrideNote', () => {
  const caveat = 'Ground density is scaled from the analysed subsample to all loaded points (uniform-stride assumption), not counted point by point.';
  it('states the same basis as the run caveat', () => {
    const note = densityStrideNote([caveat]);
    expect(note).toBe(' Density is scaled from the analysed subsample to all loaded points (uniform-stride assumption).');
    expect(note).not.toMatch(/display sample/);
  });
  it('is empty when the gather did not stride', () => {
    expect(densityStrideNote(['other warning'])).toBe('');
  });
});
