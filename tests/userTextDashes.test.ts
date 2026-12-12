/**
 * userTextDashes.test.ts: the text the app shows, prints or writes uses plain
 * punctuation. A spaced em dash (" — ") in a string literal or template in
 * src/ fails, whatever the language row. A lone "—" that stands for a missing
 * value (a table cell, a readout, "Scale: —", "Vertical accuracy: — (...)")
 * stays.
 * Console messages and the WGSL shader source are developer text, not
 * user text, and are left out. Code comments are not strings and are not read.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');
/** Files whose template strings are shader code, not text. */
const SHADER_FILES = new Set(['terrain/engine/gpuBackend.ts']);
/** A spaced dash, except a lone dash standing for a value after a label ("Vertical accuracy: — (...)"). */
const SPACED_DASH = /(?<!:) \u2014 /;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(name) && !name.endsWith('.d.ts') ? [p] : [];
  });

type Node = { type?: string; [k: string]: unknown };

const isConsoleCall = (n: Node): boolean => {
  if (n.type !== 'CallExpression') return false;
  const callee = n.callee as Node | undefined;
  if (callee?.type !== 'MemberExpression' && callee?.type !== 'StaticMemberExpression') return false;
  const obj = callee.object as Node | undefined;
  return obj?.type === 'Identifier' && obj.name === 'console';
};

const dashedTexts = (src: string, file: string): string[] => {
  const { program } = parseSync(file, src, { lang: file.endsWith('x') ? 'tsx' : 'ts' });
  const hits: string[] = [];
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(visit); return; }
    if (n === null || typeof n !== 'object') return;
    const node = n as Node;
    if (isConsoleCall(node)) return;
    if (node.type === 'Literal' && typeof node.value === 'string' && SPACED_DASH.test(node.value)) hits.push(node.value);
    if (node.type === 'TemplateElement') {
      const raw = (node.value as { raw: string }).raw;
      if (SPACED_DASH.test(raw)) hits.push(raw);
    }
    if (node.type === 'JSXText' && typeof node.value === 'string' && SPACED_DASH.test(node.value)) hits.push(node.value);
    for (const [k, v] of Object.entries(node)) if (k !== 'type' && typeof v === 'object') visit(v);
  };
  visit(program);
  return hits;
};

describe('user text punctuation', () => {
  it('uses no spaced em dash in any string or template in src', () => {
    const found: string[] = [];
    let scanned = 0;
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).split('\\').join('/');
      if (SHADER_FILES.has(rel)) continue;
      const src = readFileSync(file, 'utf8');
      scanned++;
      if (!src.includes('\u2014')) continue;
      for (const t of dashedTexts(src, file)) found.push(`${rel}: ${t.slice(0, 120)}`);
    }
    expect(scanned).toBeGreaterThan(500);
    expect(found).toEqual([]);
  });
});
