/**
 * The archive portability check run from a Git-free source tree, as a reader
 * of the release ZIP runs it.
 *
 * A tree whose files match its verified inventory is checked as that
 * inventory, copied out to a temp directory. A tree that does not match it
 * fails; the check never reports success having examined no file.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeSourceIdentity } from '../../scripts/lib/sourceIdentity.mjs';

const ROOT = resolve(__dirname, '../..');
const COMMIT = 'cd34ab12'.repeat(5);
let tree: string;

beforeEach(() => {
  tree = mkdtempSync(join(tmpdir(), 'olv-portab-nogit-'));
  cpSync(join(ROOT, 'scripts'), join(tree, 'scripts'), { recursive: true });
  cpSync(join(ROOT, 'package.json'), join(tree, 'package.json'));
});
afterEach(() => rmSync(tree, { recursive: true, force: true }));

function run(): { code: number | null; out: string; result: Record<string, unknown> } {
  const json = join(tree, 'out.json');
  const r = spawnSync(process.execPath, ['scripts/verify-archive-portability.mjs', '--only', 'scripts-present', '--json', json], {
    cwd: tree,
    encoding: 'utf8',
    env: { ...process.env, OLV_ARCHIVE_DIR: '' },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, result: JSON.parse(readFileSync(json, 'utf8')) };
}

describe('archive portability in a Git-free tree', () => {
  it('checks exactly the inventory files when the tree matches it', () => {
    const id = writeSourceIdentity(tree, { version: '9.9.9', commit: COMMIT, shortCommit: COMMIT.slice(0, 7), sourceDateEpoch: '1700000000' });
    mkdirSync(join(tree, 'reports/scientific'), { recursive: true });
    writeFileSync(join(tree, 'reports/scientific/scientific-records.json'), '{}\n');
    const { out, result } = run();
    expect(out).toMatch(/staged from the verified source inventory/);
    expect(result.skipped).toBeUndefined();
    expect(result.repositoryPresent).toBe(false);
    expect(result.fileCount).toBe(id.files + 2);
    expect((result.results as unknown[]).length).toBe(1);
  });

  it('fails, rather than passing with no file examined, when the tree no longer matches', () => {
    writeSourceIdentity(tree, { version: '9.9.9', commit: COMMIT, shortCommit: COMMIT.slice(0, 7), sourceDateEpoch: '1700000000' });
    writeFileSync(join(tree, 'scripts', 'added.mjs'), '\n');
    const { code, result } = run();
    expect(code).toBe(1);
    expect(result.skipped).toBe(true);
    expect(result.reason).toMatch(/modified/);
  });

  it('fails when the tree has no inventory at all', () => {
    const { code, result } = run();
    expect(code).toBe(1);
    expect(result.skipped).toBe(true);
  });
});

describe('the archive self-verification', () => {
  it('does not run the release scheduler as one of its checks', () => {
    const src = readFileSync(join(ROOT, 'scripts/verify-archive-portability.mjs'), 'utf8');
    const block = src.slice(src.indexOf('const NEEDS_ARGS_OR_GENERATES'), src.indexOf(']);', src.indexOf('const NEEDS_ARGS_OR_GENERATES')));
    expect(block).toContain("'scripts/run-gates.mjs'");
  });
});
