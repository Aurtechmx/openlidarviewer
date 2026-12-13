/**
 * measureRowParts.test.ts
 *
 * A measured value is cut into parts so a narrow panel can wrap it between
 * figures and never inside one: "256.00 m²" is one part, and so is each
 * figure of "5.46 m × 11.53 m". The parts always join back to the text.
 */

import { describe, it, expect } from 'vitest';
import { readingParts } from '../src/ui/measureRowParts';

const kept = (text: string): string[] => readingParts(text).filter((p) => p.keep).map((p) => p.text);
const joined = (text: string): string => readingParts(text).map((p) => p.text).join('');

describe('readingParts', () => {
  it('keeps a number and its unit together', () => {
    expect(readingParts('256.00 m²')).toEqual([{ text: '256.00 m²', keep: true }]);
    expect(kept('12.40 m')).toEqual(['12.40 m']);
    expect(kept('1,284.5 ft²')).toEqual(['1,284.5 ft²']);
    expect(kept('-3.18 m')).toEqual(['-3.18 m']);
    expect(kept('12.5°')).toEqual(['12.5°']);
    expect(kept('8.3 %')).toEqual(['8.3 %']);
  });

  it('cuts a compound reading between its figures only', () => {
    expect(kept('5.46 m × 11.53 m × 14.13 m · 889.54 m³')).toEqual(['5.46 m', '11.53 m', '14.13 m', '889.54 m³']);
    expect(readingParts('5.46 m × 11.53 m')).toEqual([
      { text: '5.46 m', keep: true },
      { text: ' × ', keep: false },
      { text: '11.53 m', keep: true },
    ]);
  });

  it('leaves prose free to wrap and does not glue a number to a following word', () => {
    const prose = 'not combined: the points sit on layers with different up axes';
    expect(readingParts(prose)).toEqual([{ text: prose, keep: false }]);
    expect(kept('5 measurements on 2 layers')).toEqual(['5', '2']);
  });

  it('always joins back to the text it was given', () => {
    for (const text of ['', '256.00 m²', '5.46 m × 11.53 m × 14.13 m · 889.54 m³', 'no area: the ring crosses itself', '1.0000 m (source units)', '+2.5 m / 8.20 ft']) {
      expect(joined(text)).toBe(text);
    }
  });
});
