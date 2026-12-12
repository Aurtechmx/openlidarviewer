/**
 * evidenceFiles.test.ts — an ordinary run of a scientific suite reports a
 * missing or changed evidence file and leaves it as it found it; only the
 * update command writes.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evidenceFiles } from './support/evidenceFiles';

const withDir = (fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'olv-evidence-'));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

describe('evidence files', () => {
  it('reports a missing file and does not create it', () => withDir((dir) => {
    const e = evidenceFiles({ write: false, updateCommand: 'npm run x:update' });
    const path = join(dir, 'olv', 'grid.asc');
    e.writeOrVerify(path, '1 2 3\n', 'olv/grid.asc');
    expect(e.drift).toEqual(['olv/grid.asc is missing. Run `npm run x:update` to generate it, then commit it.']);
    expect(existsSync(path)).toBe(false);
  }));

  it('reports a changed text file by line and keeps the committed bytes', () => withDir((dir) => {
    const path = join(dir, 'labels');
    writeFileSync(path, '0101\n1111\n');
    const e = evidenceFiles({ write: false, updateCommand: 'npm run x:update' });
    e.writeOrVerify(path, '0101\n1110\n', 'labels');
    expect(e.drift).toHaveLength(1);
    expect(e.drift[0]).toMatch(/^labels differs from this run at line 2\. /);
    expect(readFileSync(path, 'utf8')).toBe('0101\n1111\n');
  }));

  it('names each JSON value that moved and keeps the committed record', () => withDir((dir) => {
    const path = join(dir, 'results.json');
    writeFileSync(path, '{"a":0.5,"b":[1,2]}\n');
    const e = evidenceFiles({ write: false, updateCommand: 'npm run x:update' });
    e.writeOrVerify(path, '{"a":0.75,"b":[1,2]}\n', 'results.json');
    expect(e.drift[0]).toBe('results.json.a: 0.5 committed, 0.75 produced');
    expect(readFileSync(path, 'utf8')).toBe('{"a":0.5,"b":[1,2]}\n');
  }));

  it('accepts JSON that differs only in rounding noise', () => withDir((dir) => {
    const path = join(dir, 'results.json');
    writeFileSync(path, '{"a":0.30000000000000004}\n');
    const e = evidenceFiles({ write: false, updateCommand: 'npm run x:update' });
    e.writeOrVerify(path, '{"a":0.3}\n', 'results.json');
    expect(e.drift).toEqual([]);
  }));

  it('writes only in update mode', () => withDir((dir) => {
    const path = join(dir, 'olv', 'grid.asc');
    const e = evidenceFiles({ write: true, updateCommand: 'npm run x:update' });
    e.writeOrVerify(path, '1 2 3\n', 'olv/grid.asc');
    expect(readFileSync(path, 'utf8')).toBe('1 2 3\n');
    expect(e.drift).toEqual([]);
  }));
});
