/**
 * Printed sheet values and user-facing refusals use plain wording: no
 * judgement words and no em dash as prose punctuation.
 */
import { describe, expect, it } from 'vitest';
import { upAxisIndex } from '../src/render/measure/geometry';
import { MAP_SHEET_TEXT } from '../src/i18n/deliverables/mapSheet';
import { PROFILE_SHEET_TEXT } from '../src/i18n/deliverables/profileSheet';
import { TERRAIN_REPORT_TEXT } from '../src/i18n/deliverables/terrainReport';

describe('printed sheet wording', () => {
  it('no sheet row starts a value with an em dash before words', () => {
    for (const table of [MAP_SHEET_TEXT, PROFILE_SHEET_TEXT]) {
      for (const [key, row] of Object.entries(table)) {
        for (const text of row as readonly string[]) expect(text, key).not.toMatch(/^— ?\(?\p{L}/u);
      }
    }
  });

  it('the little-ground reason speaks of reliable contours in every language', () => {
    expect(TERRAIN_REPORT_TEXT.gateLittle[0]).toBe('Only {n}% of the surface is measured ground: too little for reliable contours.');
    for (const text of TERRAIN_REPORT_TEXT.gateLittle) expect(text).not.toMatch(/honest|honnêt|redlich/i);
  });

  it('a tilted up vector is refused with a plain reason', () => {
    expect(() => upAxisIndex([0, 1, 1])).toThrow(/no defined height/);
  });
});
