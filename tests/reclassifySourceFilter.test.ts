/**
 * reclassifySourceFilter.test.ts
 *
 * "Only change" limits a lasso class edit to points that carry one source
 * class, so "make the unclassified points in this area Building" leaves the
 * ground and trees inside the shape alone. The outcome sentence then has to
 * count the points the filter kept, or a lasso holding only other classes
 * would be reported as "already class N".
 *
 * Also pins the undo and redo summary: a step says how many points moved, or
 * that it was a whole-scan change, in one wording for the panel and the keys.
 */

import { describe, it, expect } from 'vitest';
import { applyIndexReclassify } from '../src/render/measure/classificationEditor';
import { reclassifyOutcome } from '../src/ui/reclassifyOutcome';
import { classStepMessage, classStepSummary } from '../src/render/measure/classEditHistory';

describe('applyIndexReclassify with a source class', () => {
  it('changes only points of the source class and counts the rest', () => {
    const cls = new Uint8Array([1, 2, 1, 5, 1]);
    const r = applyIndexReclassify(cls, [0, 1, 2, 3], 6, 1);
    expect(Array.from(cls)).toEqual([6, 2, 6, 5, 1]);
    expect(r.changedCount).toBe(2);
    expect(r.skippedBySource).toBe(2);
  });

  it('leaves the old behaviour when no source class is given', () => {
    const cls = new Uint8Array([1, 2, 1]);
    const r = applyIndexReclassify(cls, [0, 1, 2], 6);
    expect(r.changedCount).toBe(3);
    expect(r.skippedBySource).toBeUndefined();
  });
});

describe('reclassify outcome with a source class', () => {
  it('says the shape held no points of the source class', () => {
    const msg = reclassifyOutcome(
      { changedCount: 0, pointCount: 100, selectedCount: 40, hiddenByFilters: 0, skippedBySource: 40 },
      6, false, undefined, 1,
    );
    expect(msg).toMatch(/class 1/);
    expect(msg).not.toMatch(/already class 6/);
  });

  it('counts the points the filter kept beside a real edit', () => {
    const msg = reclassifyOutcome(
      { changedCount: 10, pointCount: 100, selectedCount: 40, hiddenByFilters: 0, skippedBySource: 30 },
      6, false, undefined, 1,
    );
    expect(msg).toContain('Reclassified 10 points');
    expect(msg).toContain('30 points');
    expect(msg).toMatch(/not class 1/);
  });
});

describe('class undo and redo summary', () => {
  it('counts the points one step moved', () => {
    const s = classStepSummary({ indices: new Uint32Array(1234), prev: new Uint8Array(1234), next: new Uint8Array(1234) });
    expect(s).toEqual({ points: 1234 });
    expect(classStepMessage('undo', s)).toBe('Undid: 1,234 points back to their earlier classes.');
    expect(classStepMessage('redo', s)).toBe('Redid: 1,234 points set again.');
  });

  it('names a whole-scan step', () => {
    const s = classStepSummary({ indices: new Uint32Array(0), prev: new Uint8Array(0), next: new Uint8Array(0), prov: ['producer', 'cleared'] as never });
    expect(s).toEqual({ points: 'whole scan' });
    expect(classStepMessage('undo', s)).toBe('Undid a whole-scan class change.');
    expect(classStepMessage('redo', s)).toBe('Redid a whole-scan class change.');
  });

  it('falls back to a plain line without a summary', () => {
    expect(classStepMessage('undo', null)).toBe('Undid class edit.');
    expect(classStepMessage('redo', undefined)).toBe('Redid class edit.');
  });
});
