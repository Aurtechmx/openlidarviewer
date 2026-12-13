/**
 * The classes a hand edit can assign, from the same tables the legend names
 * classes with, so the picker never offers a code the legend then calls
 * reserved, and both name a class the same way.
 */

import { describe, it, expect } from 'vitest';
import { assignableClasses, classificationName } from '../src/lasSemantics';

describe('assignableClasses', () => {
  it('offers the extended table for point formats 6 to 10, without 0, 8 and 12', () => {
    const codes = assignableClasses(6).map((c) => c.code);
    expect(codes).toEqual([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
  });

  it('offers only the defined classes of formats 0 to 5', () => {
    expect(assignableClasses(1).map((c) => c.code)).toEqual([1, 2, 3, 4, 5, 6, 7, 9]);
  });

  it('offers the codes both tables agree on when the format is not known', () => {
    expect(assignableClasses(undefined).map((c) => c.code)).toEqual([1, 2, 3, 4, 5, 6, 7, 9]);
  });

  it('names each class as the legend does for that format', () => {
    for (const pdrf of [1, 6]) for (const c of assignableClasses(pdrf)) expect(c.name).toBe(classificationName(c.code, pdrf));
    expect(assignableClasses(undefined).find((c) => c.code === 7)!.name).toBe('Low Point (Noise)');
  });
});
