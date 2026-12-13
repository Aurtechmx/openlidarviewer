/**
 * sourceIdentity.test.ts: a source archive names its commit, and a changed copy
 * of it does not pass as that commit.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSourceIdentity, writeSourceIdentity } from '../scripts/lib/sourceIdentity.mjs';
import { resolveBuildSource } from '../scripts/lib/buildSource.mjs';

const COMMIT = 'a1b2c3d4'.repeat(5);
const ID = { version: '1.0.0', commit: COMMIT, shortCommit: COMMIT.slice(0, 9), sourceDateEpoch: '1700000000' };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'olv-srcid-'));
  for (const [p, t] of Object.entries({ 'index.html': 'i', 'package.json': '{}', 'src/main.ts': 'm', 'docs/a b.md': 'd' })) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const build = () => resolveBuildSource(dir, { version: '1.0.0', git: null });

describe('the identity in a source archive', () => {
  it('is absent in an ordinary tree, which is then unknown and not clean', () => {
    expect(readSourceIdentity(dir).status).toBe('absent');
    expect(build()).toMatchObject({ commit: 'unknown', commitFull: null, dirty: null, sourceKind: 'unknown' });
  });
  it('names the commit and a clean tree while every file matches', () => {
    writeSourceIdentity(dir, ID);
    expect(readSourceIdentity(dir).status).toBe('verified');
    expect(build()).toMatchObject({ commit: ID.shortCommit, commitFull: COMMIT, dirty: false, sourceKind: 'source-archive' });
  });
  it('is written the same way twice', () => {
    writeSourceIdentity(dir, ID);
    const first = readFileSync(join(dir, 'SOURCE_FILES.sha256'), 'utf8') + readFileSync(join(dir, 'source-identity.json'), 'utf8');
    writeSourceIdentity(dir, ID);
    expect(readFileSync(join(dir, 'SOURCE_FILES.sha256'), 'utf8') + readFileSync(join(dir, 'source-identity.json'), 'utf8')).toBe(first);
  });
  it.each([
    ['a changed file', () => writeFileSync(join(dir, 'src/main.ts'), 'edited')],
    ['a removed file', () => rmSync(join(dir, 'docs/a b.md'))],
    ['a new source file', () => writeFileSync(join(dir, 'src/new.ts'), 'n')],
    ['a new root file such as .env', () => writeFileSync(join(dir, '.env'), 'X=1')],
  ])('marks %s as changed', (_what, edit) => {
    writeSourceIdentity(dir, ID);
    edit();
    expect(readSourceIdentity(dir).status).toBe('modified');
    expect(build()).toMatchObject({ commit: ID.shortCommit, dirty: true });
  });
  it('ignores what installing, building and testing leave behind', () => {
    writeSourceIdentity(dir, ID);
    for (const d of ['node_modules/x', 'dist', 'test-results', 'release']) {
      mkdirSync(join(dir, d), { recursive: true });
      writeFileSync(join(dir, d, 'f'), 'f');
    }
    writeFileSync(join(dir, 'tsconfig.tsbuildinfo'), 't');
    expect(readSourceIdentity(dir).status).toBe('verified');
  });
  it('is not relied on when its list was edited to match, or it is for another version', () => {
    writeSourceIdentity(dir, ID);
    writeFileSync(join(dir, 'src/main.ts'), 'edited');
    const list = join(dir, 'SOURCE_FILES.sha256');
    writeFileSync(list, readFileSync(list, 'utf8').replace(/^.*src\/main\.ts\n/m, ''));
    expect(readSourceIdentity(dir).status).toBe('invalid');
    expect(build()).toMatchObject({ commit: 'unknown', dirty: null });
    writeSourceIdentity(dir, ID);
    expect(readSourceIdentity(dir, { version: '2.0.0' }).status).toBe('invalid');
  });
  it('is not written for something that is not a commit', () => {
    expect(() => writeSourceIdentity(dir, { ...ID, commit: 'HEAD' })).toThrow(/not a commit/);
  });
});
