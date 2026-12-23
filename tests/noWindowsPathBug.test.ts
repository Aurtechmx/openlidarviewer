import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { posixPath } from '../scripts/lib/repoPath.mjs';

/**
 * `new URL(..., import.meta.url).pathname` is wrong for a filesystem path, and
 * wrong in a way that only shows up somewhere else.
 *
 * On a POSIX machine it returns exactly what `fileURLToPath` would, so a test
 * using it passes locally and in most of CI. On Windows it returns `/D:/a/...`,
 * and Node resolves that leading slash against the current drive, so a read
 * opens `D:\D:\a\...` and fails with ENOENT. The Windows leg caught one of
 * these; this catches the next one wherever it is written.
 *
 * Covers every TypeScript file under tests/, subfolders included: the benchmark
 * suites, the shared helpers and the end-to-end specs.
 */
const TESTS = fileURLToPath(new URL('.', import.meta.url));

const BAD = /import\.meta\.url\s*\)\s*\.pathname/;

/**
 * True when the code, comments aside, takes a path from URL.pathname. A block
 * comment counts only at the start of a line, so a glob in a string such as
 * 'src/**' does not open one.
 */
function takesPathname(text: string): boolean {
  const code = text.replace(/^[ \t]*\/\*\*[\s\S]*?\*\//gm, '').replace(/\/\/.*$/gm, '');
  return BAD.test(code);
}

describe('no Windows path bug', () => {
  // This file is excluded from its own sweep: the case below holds the bad
  // pattern as a string so the matcher can be checked against it, and stripping
  // comments does not strip a literal.
  const files = readdirSync(TESTS, { recursive: true, encoding: 'utf8' })
    .map((f) => posixPath(f))
    .filter((f) => f.endsWith('.ts'))
    .filter((f) => f !== 'noWindowsPathBug.test.ts');

  it('reads the top level and the subfolders', () => {
    expect(files.filter((f) => !f.includes('/')).length).toBeGreaterThan(50);
    expect(files).toContain('benchmark/reachability.test.ts');
    expect(files).toContain('benchmark/reachability.ts');
    expect(files.some((f) => f.startsWith('e2e/') && f.endsWith('.spec.ts'))).toBe(true);
  });

  it('never derives a filesystem path from URL.pathname', () => {
    const offenders: string[] = [];
    for (const name of files) {
      if (takesPathname(readFileSync(join(TESTS, name), 'utf8'))) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });

  it('matches the pattern it is guarding against', () => {
    const bad = "const SRC = new URL('../src/', import.meta.url).pathname;";
    const good = "const SRC = fileURLToPath(new URL('../src/', import.meta.url));";
    expect(takesPathname(bad)).toBe(true);
    expect(takesPathname(good)).toBe(false);
    expect(takesPathname(`/** ${bad} */\n// ${bad}\n${good}`)).toBe(false);
    expect(takesPathname(`const GLOB = 'src/**';\n${bad}\n/** A note. */`)).toBe(true);
  });
});
