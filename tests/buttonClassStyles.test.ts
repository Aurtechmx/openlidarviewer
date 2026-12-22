import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const filesUnder = (dir: string, ext: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith(ext)).map((f) => join(dir, f));

/** Shared button classes: `olv-btn`, `olv-modal-btn`, `olv-export-btn`, and their variants. */
const BUTTON_CLASS = /\bolv-(?:[a-z0-9]+-)*btn(?:-[a-z0-9]+)*\b/g;

/** Named for tests and lookups only; the element carries a styled class beside it. */
const HOOKS = new Set(['olv-reclass-result-btn']);

describe('button classes', () => {
  it('each one used in src has a style rule', () => {
    const css = filesUnder('src', '.css').map((f) => readFileSync(f, 'utf8')).join('\n');
    const styled = new Set([...css.matchAll(/\.(olv-[a-z0-9-]+)/g)].map((m) => m[1]));
    const used = new Map<string, string>();
    for (const f of filesUnder('src', '.ts')) {
      for (const [c] of readFileSync(f, 'utf8').matchAll(BUTTON_CLASS)) if (!used.has(c)) used.set(c, f);
    }
    expect(used.size).toBeGreaterThan(5);
    expect([...used].filter(([c]) => !styled.has(c) && !HOOKS.has(c))).toEqual([]);
  });
});
