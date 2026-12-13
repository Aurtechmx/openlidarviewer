import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * tests/cssCustomPropertiesDefined.test.ts
 *
 * Every `var(--name)` a stylesheet under src/ reads must be declared
 * somewhere: in a stylesheet under src/ (`--name: value` or `@property`), or
 * set from TypeScript through `setProperty`. A property nobody declares makes
 * the whole declaration fall back or drop, and a fallback colour written
 * beside it does not follow the interface palettes, so this fails on the name
 * whether or not the use carries a fallback.
 */
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

function walk(dir: string, ext: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, ext, out);
    else if (name.endsWith(ext)) out.push(path);
  }
  return out;
}

/** Blank out comments, keeping every newline so line numbers stay true. */
const stripComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));

const NAME = '--[A-Za-z0-9_-]+';

/** Properties declared in CSS: `--name:` in a rule, or `@property --name`. */
export function declaredInCss(css: string): Set<string> {
  const out = new Set<string>();
  const text = stripComments(css);
  for (const m of text.matchAll(new RegExp(`(?<![\\w-])(${NAME})\\s*:`, 'g'))) out.add(m[1]);
  for (const m of text.matchAll(new RegExp(`@property\\s+(${NAME})`, 'g'))) out.add(m[1]);
  return out;
}

/**
 * Properties a TypeScript module sets at run time. A module that calls
 * `setProperty` counts for every quoted `--name` it holds, which covers a
 * name kept in a constant and passed to the call.
 */
export function setFromTypeScript(source: string): Set<string> {
  const out = new Set<string>();
  if (!/\bsetProperty\b/.test(source)) return out;
  for (const m of source.matchAll(new RegExp(`['"\`](${NAME})['"\`]`, 'g'))) out.add(m[1]);
  return out;
}

/** Each `var(--name` read in CSS, with its line. */
export function usedInCss(css: string): Array<{ name: string; line: number }> {
  const text = stripComments(css);
  return [...text.matchAll(new RegExp(`var\\(\\s*(${NAME})`, 'g'))].map((m) => ({
    name: m[1],
    line: text.slice(0, m.index).split('\n').length,
  }));
}

describe('CSS custom properties', () => {
  const cssFiles = walk(SRC, '.css');
  const defined = new Set<string>();
  for (const f of cssFiles) for (const n of declaredInCss(readFileSync(f, 'utf8'))) defined.add(n);
  for (const f of walk(SRC, '.ts')) for (const n of setFromTypeScript(readFileSync(f, 'utf8'))) defined.add(n);

  it('finds the stylesheets and the tokens', () => {
    expect(cssFiles.length).toBeGreaterThan(40);
    expect(defined.has('--accent')).toBe(true);
    expect(defined.has('--olv-ws-gutter'), 'a property set from TypeScript').toBe(true);
  });

  it('reads no property that is never declared', () => {
    const missing: string[] = [];
    for (const f of cssFiles) {
      for (const { name, line } of usedInCss(readFileSync(f, 'utf8'))) {
        if (!defined.has(name)) missing.push(`${relative(SRC, f)}:${line} ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('catches an undeclared name, with or without a fallback', () => {
    const css = '/* var(--in-a-comment) */\n.a { --here: 1px; width: var(--here); color: var(--gone, red); border-color: var( --gone-too ); }';
    const local = declaredInCss(css);
    expect([...local]).toEqual(['--here']);
    expect(usedInCss(css).filter((u) => !local.has(u.name))).toEqual([
      { name: '--gone', line: 2 },
      { name: '--gone-too', line: 2 },
    ]);
  });

  it('counts a name passed to setProperty, directly or through a constant', () => {
    expect([...setFromTypeScript("el.style.setProperty('--a', '1px');")]).toEqual(['--a']);
    expect([...setFromTypeScript("const P = '--b';\nel.style.setProperty?.(P, v);")]).toEqual(['--b']);
    expect([...setFromTypeScript("const label = '--c';")]).toEqual([]);
  });
});
