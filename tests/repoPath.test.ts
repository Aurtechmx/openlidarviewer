/**
 * repoPath.test.ts: the path comparisons in scripts/ and tests/ hold on Windows.
 * `path.win32` gives the Windows answers on any platform.
 */

import { describe, it, expect } from 'vitest';
import { posix, win32 } from 'node:path';
import { isOutside, posixPath } from '../scripts/lib/repoPath.mjs';

const ROOT = 'D:\\a\\repo';

describe('posixPath', () => {
  it.each([
    ['src/render/Viewer.ts'],
    ['docs/project/CLAIMS_AND_LIMITATIONS.md'],
    ['src/registration/generalIcp.ts'],
  ])('turns the Windows relative path of %s into the form the registers use', (rel) => {
    const windows = win32.relative(ROOT, win32.join(ROOT, ...rel.split('/')));
    expect(windows).not.toBe(rel);
    expect(posixPath(windows, win32)).toBe(rel);
  });

  it('leaves a POSIX path as it is, a backslash in a name included', () => {
    expect(posixPath('src/a.ts', posix)).toBe('src/a.ts');
    expect(posixPath('src/a\\b.ts', posix)).toBe('src/a\\b.ts');
  });
});

describe('isOutside', () => {
  it('counts another Windows drive as outside', () => {
    expect(win32.relative(ROOT, 'C:\\Temp\\snapshot').startsWith('..')).toBe(false);
    expect(isOutside(ROOT, 'C:\\Temp\\snapshot', win32)).toBe(true);
  });

  it.each([
    ['D:\\a\\repo', false],
    ['D:\\a\\repo\\validation', false],
    ['D:\\a', true],
    ['D:\\a\\other', true],
  ])('answers for %s on the same drive', (target, outside) => {
    expect(isOutside(ROOT, target, win32)).toBe(outside);
  });

  it('answers on POSIX', () => {
    expect(isOutside('/a/repo', '/a/repo', posix)).toBe(false);
    expect(isOutside('/a/repo', '/a/repo/x', posix)).toBe(false);
    expect(isOutside('/a/repo', '/tmp/x', posix)).toBe(true);
  });
});
