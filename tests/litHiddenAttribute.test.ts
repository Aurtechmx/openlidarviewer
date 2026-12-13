/**
 * litHiddenAttribute.test.ts
 *
 * An element hidden with the `hidden` attribute must stay hidden. The browser
 * hides it with `display: none` at the lowest priority, so any author rule
 * that sets `display` on the same element shows it again. The stylesheet's
 * answer is a `[hidden] { display: none; }` rule beside the rule that sets
 * the display. This test holds the step track partitions (99y6*.css) to that:
 *
 * 1. Every step track primitive (`.olv-lt-*`) that sets a display is named in
 *    the one guard at the end of 99y6-lit-track.css. That guard is
 *    `!important`, so a panel rule that sets a display on a primitive again
 *    cannot undo it.
 * 2. Every other rule in a 99y6 partition that sets a display on a class the
 *    source hides with `hidden` has a guard with the same selector.
 *
 * The classes the source hides are read from the source: a variable built
 * with `el('tag', { className: '...' })` and later given `.hidden = `, and an
 * element built with `hidden: true`. An element built another way is listed
 * in BUILT_BY_HELPER below.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

const ROOT = join(__dirname, '..');
const BASE = '99y6-lit-track.css';

/** Hidden with `hidden`, but built by a helper the scan below cannot follow. */
const BUILT_BY_HELPER: readonly string[] = [
  // reportSigningControls.ts: "Delete signing key" is made by the local `button` helper.
  'olv-export-product-btn',
];

interface Rule { readonly file: string; readonly selector: string; readonly body: string }

/** Split on commas outside brackets. */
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

/** Every style rule of a sheet, one entry per selector; at-rule wrappers are dropped. */
function rulesOf(path: string): Rule[] {
  const file = basename(path);
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Rule[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const head = m[1].trim();
    if (head.startsWith('@') || /^(from|to|\d+%)/.test(head)) continue;
    for (const selector of splitTop(head)) out.push({ file, selector, body: m[2] });
  }
  return out;
}

/** The last compound of a selector: the element the rule styles. */
function subject(selector: string): string {
  let depth = 0;
  let last = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && ' >+~'.includes(ch)) last = i + 1;
  }
  return selector.slice(last);
}

/** The classes an element must have to be the subject (`:not()` names ones it must lack). */
const subjectClasses = (selector: string): string[] =>
  [...subject(selector).replace(/:not\([^)]*\)/g, '').matchAll(/\.([\w-]+)/g)].map((m) => m[1]);

const setsDisplay = (r: Rule): boolean => {
  const m = /(?:^|[;\s])display\s*:\s*([^;]+)/.exec(r.body);
  return !!m && !m[1].trim().startsWith('none') && !subject(r.selector).includes('::') && !subject(r.selector).includes('[hidden]');
};
const hidesHidden = (r: Rule): boolean => /(?:^|[;\s])display\s*:\s*none/.test(r.body) && subject(r.selector).includes('[hidden]');

function filesUnder(dir: string, ext: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path, ext) : path.endsWith(ext) ? [path] : [];
  });
}

// Every stylesheet in the source counts for a guard: a few panels keep a sheet beside their module.
const allRules = filesUnder(join(ROOT, 'src'), '.css').flatMap(rulesOf);
const litRules = allRules.filter((r) => r.file.startsWith('99y6'));
const guards = allRules.filter(hidesHidden);

/** The primitives named in the base guard, which must be `!important`. */
function baseGuardClasses(): Set<string> {
  const named = new Set<string>();
  for (const g of guards) {
    if (g.file !== BASE || !/display\s*:\s*none\s*!important/.test(g.body)) continue;
    for (const c of subjectClasses(g.selector)) named.add(c);
  }
  return named;
}

/** Classes of elements the source hides with the `hidden` attribute. */
function hiddenClasses(): Set<string> {
  const found = new Set<string>(BUILT_BY_HELPER);
  const add = (className: string): void => {
    for (const c of className.replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) if (c && !c.startsWith('is-')) found.add(c);
  };
  for (const path of filesUnder(join(ROOT, 'src'), '.ts')) {
    const src = readFileSync(path, 'utf8');
    const names = new Set<string>();
    for (const m of src.matchAll(/((?:this\.)?[A-Za-z_$][\w$]*)\.hidden\s*=[^=]/g)) names.add(m[1]);
    for (const m of src.matchAll(/((?:this\.)?[A-Za-z_$][\w$]*)\.(?:toggleAttribute|setAttribute)\(\s*['"]hidden['"]/g)) names.add(m[1]);
    for (const name of names) {
      const made = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?::[^=;]+)?=\\s*el\\(\\s*['"][\\w-]+['"]\\s*,\\s*\\{[^}]*?className:\\s*(['"\`])(.*?)\\1`, 'gs');
      for (const m of src.matchAll(made)) add(m[2]);
    }
    for (const m of src.matchAll(/\{[^{}]*?className:\s*(['"`])(.*?)\1[^{}]*?\bhidden:\s*true[^{}]*\}/gs)) add(m[2]);
    for (const m of src.matchAll(/\{[^{}]*?\bhidden:\s*true[^{}]*?className:\s*(['"`])(.*?)\1[^{}]*\}/gs)) add(m[2]);
  }
  return found;
}

describe('the hidden attribute in the step track partitions', () => {
  it('reads the stylesheets and the source', () => {
    expect(litRules.length).toBeGreaterThan(200);
    expect(litRules.filter(setsDisplay).length).toBeGreaterThan(30);
    const hidden = hiddenClasses();
    // Known cases of each way the source hides an element.
    for (const c of ['olv-data-head', 'olv-sign-body', 'olv-sign-intro', 'olv-export-product-btn']) expect(hidden.has(c), c).toBe(true);
  });

  it('names every primitive that sets a display in the one guard of the base partition', () => {
    const named = baseGuardClasses();
    const missing = new Set<string>();
    for (const r of litRules) {
      if (r.file !== BASE || !setsDisplay(r)) continue;
      const classes = subjectClasses(r.selector).filter((c) => c.startsWith('olv-lt-'));
      if (classes.length > 0 && !classes.some((c) => named.has(c))) missing.add(classes.join('.'));
    }
    expect([...missing].sort()).toEqual([]);
  });

  it('guards every display it sets on a class the source hides', () => {
    const primitives = baseGuardClasses();
    const hidden = hiddenClasses();
    const guardSelectors = new Set(guards.map((g) => g.selector.replace(/\[hidden\]/g, '')));
    const unguarded: string[] = [];
    for (const r of litRules) {
      if (!setsDisplay(r)) continue;
      const classes = subjectClasses(r.selector);
      if (!classes.some((c) => hidden.has(c))) continue;
      if (classes.some((c) => primitives.has(c))) continue;
      if (guardSelectors.has(r.selector)) continue;
      unguarded.push(`${r.file}: ${r.selector}`);
    }
    expect(unguarded).toEqual([]);
  });

  it('keeps the signing rows hidden while their turn has not come', () => {
    const has = (selector: string): boolean => guards.some((g) => g.file === '90-converter-export.css' && g.selector === selector);
    expect(has('.olv-sign-body[hidden]')).toBe(true);
    expect(has('.olv-sign-intro[hidden]')).toBe(true);
  });
});
