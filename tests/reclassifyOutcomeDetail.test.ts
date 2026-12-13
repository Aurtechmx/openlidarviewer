/**
 * reclassifyOutcomeDetail.test.ts
 *
 * The sentence after a lasso reclassify that did change points:
 *  - one point reads "1 point", not "1 points";
 *  - points a filter or the clip box held back are reported, not only when
 *    nothing changed;
 *  - when the scan is not coloured by class the change is invisible, so the
 *    sentence says how to see it.
 */
import { describe, it, expect } from 'vitest';
import { reclassifyOutcome } from '../src/ui/reclassifyOutcome';

describe('reclassify outcome after a change', () => {
  it('uses the singular for one point', () => {
    expect(reclassifyOutcome({ changedCount: 1, pointCount: 10 }, 7)).toBe('Reclassified 1 point → class 7.');
    expect(reclassifyOutcome({ changedCount: 0, pointCount: 10, selectedCount: 1, hiddenByFilters: 1 }, 7))
      .toContain('1 point inside the lasso is hidden right now');
  });

  it('reports the points held back by a filter when some did change', () => {
    const msg = reclassifyOutcome({ changedCount: 800, pointCount: 10_000, selectedCount: 4_800, hiddenByFilters: 4_000 }, 2);
    expect(msg).toContain('Reclassified 800 points → class 2.');
    expect(msg).toContain('4,000 points inside the lasso were hidden by a filter or the clip box and kept their class.');
  });

  it('says how to see the change when colour is not by class', () => {
    const msg = reclassifyOutcome({ changedCount: 5, pointCount: 10 }, 6, false, 'rgb');
    expect(msg).toContain('Set Colour by to Class to see the change.');
    expect(reclassifyOutcome({ changedCount: 5, pointCount: 10 }, 6, false, 'classification')).toBe('Reclassified 5 points → class 6.');
  });
});
