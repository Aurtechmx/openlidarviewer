/**
 * archiveVocabWalk.test.ts: the file walk lint-archive-vocab.mjs uses when there
 * is no git metadata names files with forward slashes on every platform.
 * `path.win32` gives the Windows answers on any platform. The other case uses
 * the path module of the platform the test runs on, because the walk is over
 * real files.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { dirname, join, win32 } from 'node:path';
// @ts-expect-error - plain .mjs script, no types
import { walkExported } from '../scripts/lib/walkExported.mjs';

const READABLE = /\.md$|(^|\/)NOTICE$/;
let root = '';

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'olv-archive-walk-'));
  for (const f of ['CHANGELOG.md', 'docs/releases/v0.1.0.md', 'docs/legal/NOTICE', 'docs/a.png', 'node_modules/x/README.md']) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), 'text');
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('walkExported', () => {
  it.each([['this platform', path], ['Windows', win32]])('answers with forward slashes for the paths of %s', (_name, platformPath) => {
    const found: string[] = walkExported(root, READABLE, platformPath);
    expect([...found].sort()).toEqual(['CHANGELOG.md', 'docs/legal/NOTICE', 'docs/releases/v0.1.0.md']);
  });
});
