/**
 * litPartitionScope.test.ts
 *
 * A step track partition restyles a class only where its own panel uses it.
 * `olv-mkind-active` is the pressed state of a measure kind button, and the
 * Classes panel puts the same class on its armed "Draw to reclassify" chip
 * (src/ui/reclassifyUi.ts). The measure bar's ring look removes the fill and
 * the edge of a pressed kind, because its round glyph carries the state; the
 * chip has no glyph, so that rule must not reach it.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const STYLES = join(__dirname, '..', 'src', 'styles');

/** Split a selector list on the commas outside brackets. */
function splitTop(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** Every selector of the step track partitions that names `cls`. */
function selectorsNaming(cls: string): string[] {
  const out: string[] = [];
  for (const file of readdirSync(STYLES).filter((f) => f.startsWith('99y6'))) {
    const css = readFileSync(join(STYLES, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
      for (const selector of splitTop(m[1])) if (selector.includes(`.${cls}`)) out.push(selector);
    }
  }
  return out;
}

describe('step track partitions keep to their own panels', () => {
  it('styles a pressed measure kind only on a measure kind button', () => {
    const selectors = selectorsNaming('olv-mkind-active');
    expect(selectors.length).toBeGreaterThan(0);
    // `.olv-mkind-aux` is only ever set on a `.olv-mkind` button.
    const tied = /(:where\(\.olv-mkind\)|\.olv-mkind|\.olv-mkind-aux)\.olv-mkind-active/g;
    const loose = selectors.filter((s) => (s.match(tied) ?? []).length !== (s.match(/\.olv-mkind-active/g) ?? []).length);
    expect(loose).toEqual([]);
  });
});
