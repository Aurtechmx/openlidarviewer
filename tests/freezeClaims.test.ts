/**
 * The freeze auditor reads git history, so its unit is a repository, not a
 * function. These build throwaway repositories and assert the two outcomes it
 * exists to separate: a gate committed before the result, and a gate committed
 * with it.
 *
 * Written after two records in one day claimed a tolerance was frozen before
 * the run that produced the result it judged. Both claims were about when a
 * decision was made, not about a number, and nothing checked them.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(__dirname, '../scripts/verify-freeze-claims.mjs');
const HELPER = resolve(__dirname, '../scripts/lib/binaryOnPath.mjs');

function git(cwd: string, ...argv: string[]): void {
  execFileSync('git', argv, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  });
}

function study(status: string, digest: string) {
  return JSON.stringify({ studyId: 'S1', status, protocolDigest: digest }, null, 2);
}

/** A repository with the script, a studies directory, and git configured. */
function newRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'olv-freeze-'));
  git(dir, 'init', '-q');
  mkdirSync(join(dir, 'scripts/lib'), { recursive: true });
  mkdirSync(join(dir, 'validation/cross-implementation/studies'), { recursive: true });
  copyFileSync(SCRIPT, join(dir, 'scripts/verify-freeze-claims.mjs'));
  // The verifier resolves git through the shared helper so it reads PATH with
  // the platform's separator rather than assuming ':'. The throwaway repo needs
  // that sibling too, or the import fails before any assertion runs.
  copyFileSync(HELPER, join(dir, 'scripts/lib/binaryOnPath.mjs'));
  copyFileSync(resolve(__dirname, '../scripts/lib/commitField.mjs'), join(dir, 'scripts/lib/commitField.mjs'));
  copyFileSync(resolve(__dirname, '../scripts/lib/confineGit.mjs'), join(dir, 'scripts/lib/confineGit.mjs'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'scaffold');
  return dir;
}

function run(dir: string): number {
  try {
    execFileSync('node', ['scripts/verify-freeze-claims.mjs'], { cwd: dir, encoding: 'utf8' });
    return 0;
  } catch (e) {
    return (e as { status?: number }).status ?? -1;
  }
}

/** Exit code with stdout and stderr together. */
function report(dir: string): { code: number | null; out: string } {
  const r = spawnSync(process.execPath, ['scripts/verify-freeze-claims.mjs'], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

const PATH = 'validation/cross-implementation/studies/S1.study.json';
const DIGEST = 'sha256:aaaa';

describe('verify-freeze-claims', () => {
  let dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs = [];
  });

  it('accepts a gate committed before the result', () => {
    const dir = newRepo();
    dirs.push(dir);
    writeFileSync(join(dir, PATH), study('pending', DIGEST));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'preregister');
    writeFileSync(join(dir, PATH), study('agree', DIGEST));
    git(dir, 'commit', '-aqm', 'result');
    expect(run(dir)).toBe(0);
  });

  it('refuses a gate that arrives with its own result', () => {
    const dir = newRepo();
    dirs.push(dir);
    writeFileSync(join(dir, PATH), study('agree', DIGEST));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'gate and result together');
    expect(run(dir)).toBe(1);
  });

  it('refuses a tolerance that moved between preregistration and result', () => {
    const dir = newRepo();
    dirs.push(dir);
    writeFileSync(join(dir, PATH), study('pending', DIGEST));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'preregister');
    writeFileSync(join(dir, PATH), study('agree', 'sha256:bbbb'));
    git(dir, 'commit', '-aqm', 'result under a different gate');
    expect(run(dir)).toBe(1);
  });

  it('refuses a measured record carrying no digest at all', () => {
    const dir = newRepo();
    dirs.push(dir);
    writeFileSync(
      join(dir, PATH),
      JSON.stringify({ studyId: 'S1', status: 'agree' }, null, 2),
    );
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'no gate');
    expect(run(dir)).toBe(1);
  });

  it('leaves an unmeasured record alone', () => {
    const dir = newRepo();
    dirs.push(dir);
    writeFileSync(join(dir, PATH), study('pending', DIGEST));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'preregister only');
    expect(run(dir)).toBe(0);
  });

  describe('commits a measured record names', () => {
    const ZEROS = '0'.repeat(40);
    const named = (status: string, extra: Record<string, unknown>) =>
      JSON.stringify({ studyId: 'S1', status, protocolDigest: DIGEST, ...extra }, null, 2);

    /** Preregister in one commit and land the result in the next. */
    function measured(extra: Record<string, unknown>): string {
      const dir = newRepo();
      dirs.push(dir);
      writeFileSync(join(dir, PATH), study('pending', DIGEST));
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', 'preregister');
      writeFileSync(join(dir, PATH), named('agree', extra));
      git(dir, 'commit', '-aqm', 'result');
      return dir;
    }

    it.each([
      ['all zeros', ZEROS, 'is all zeros, which is a placeholder and not a commit'],
      ['a ref name', 'HEAD~1', 'is not a commit hash'],
      ['too short', 'abc12', 'is not a commit hash'],
      ['not text', 12345678, 'is not a commit hash'],
    ])('refuses a witness that is %s, with and without git history', (_name, witnessCommit, message) => {
      const dir = measured({ freeze: { witnessCommit } });
      const inRepo = report(dir);
      expect(inRepo.out).toContain(`freeze.witnessCommit ${message}`);
      expect(inRepo.code).toBe(1);

      rmSync(join(dir, '.git'), { recursive: true, force: true });
      const archive = report(dir);
      expect(archive.out).toContain(`freeze.witnessCommit ${message}`);
      expect(archive.code).toBe(1);
    });

    it('refuses an all-zero commit in the protocol a measured record cites', () => {
      const dir = newRepo();
      dirs.push(dir);
      mkdirSync(join(dir, 'validation/protocols'), { recursive: true });
      writeFileSync(join(dir, 'validation/protocols/P1.protocol.json'), JSON.stringify({
        protocolId: 'P1',
        claims: [{ claimId: 'C1', freeze: { status: 'preregistered', witnessCommit: ZEROS, resultCommit: ZEROS } }],
      }));
      writeFileSync(join(dir, PATH), named('agree', { claimId: 'C1', protocolRef: { protocolId: 'P1' } }));
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', 'gate and result together');
      const r = report(dir);
      expect(r.out).toContain('protocol P1 witnessCommit is all zeros');
      expect(r.out).toContain('protocol P1 resultCommit is all zeros');
      expect(r.code).toBe(1);
    });

    it('accepts a full witness hash, and reports the archive case as unsupported', () => {
      const dir = measured({ freeze: { witnessCommit: 'a'.repeat(40) } });
      expect(report(dir).code).toBe(0);
      rmSync(join(dir, '.git'), { recursive: true, force: true });
      const archive = report(dir);
      expect(archive.out).toContain('"status":"unsupported"');
      expect(archive.code).toBe(0);
    });

    it('accepts an all-zero witness while the record is pending', () => {
      const dir = newRepo();
      dirs.push(dir);
      writeFileSync(join(dir, PATH), named('pending', { freeze: { witnessCommit: ZEROS } }));
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', 'preregister only');
      expect(report(dir).code).toBe(0);
      rmSync(join(dir, '.git'), { recursive: true, force: true });
      expect(report(dir).code).toBe(0);
    });
  });
});
