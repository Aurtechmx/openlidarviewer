/**
 * deploySmokeWiring.test.ts — the deploy smoke must actually reach the archive.
 *
 * The check it performs is worth nothing if the run can be satisfied by
 * something other than the extracted bytes, or if the release can be cut
 * without running it. Three ways that could happen, each covered here:
 *
 *   REUSE. Playwright reuses an already-running server outside CI. A server
 *   left on the port from an earlier `npm run dev` would answer every request,
 *   the specs would pass, and the archive would never be opened.
 *
 *   AN OCCUPIED PORT. If the static server treats a port it cannot bind as
 *   survivable, the same thing happens by another route.
 *
 *   ORDER. Smoking a build and then packaging a second one is exactly the gap
 *   this whole mechanism exists to close, so the workflow step has to sit after
 *   packaging and before anything assembles or uploads the payload.
 */

import { describe, it, expect } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import {
  readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, existsSync, readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Read the config's webServer settings under a given environment. */
function webServerUnder(env: Record<string, string>): Record<string, unknown> {
  // A child process, because the config reads process.env at module scope and
  // vitest cannot un-import it cleanly once evaluated.
  const out = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '-e',
      `import('./playwright.config.ts').then((m) => {
         const w = m.default.webServer;
         console.log(JSON.stringify({ command: w.command, url: w.url, reuse: w.reuseExistingServer }));
       })`],
    // The caller's OLV_NO_SERVER_REUSE would decide reuse ahead of the case under test.
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, OLV_NO_SERVER_REUSE: '', ...env } },
  );
  return JSON.parse(out.trim().split('\n').pop()!);
}

describe('playwright deploy-root mode', () => {
  it('never reuses an existing server, even outside CI', () => {
    const w = webServerUnder({ OLV_DEPLOY_ROOT: '/tmp/whatever', CI: '' });
    expect(w.reuse).toBe(false);
  });

  it('still allows reuse for the ordinary local build loop', () => {
    const w = webServerUnder({ OLV_DEPLOY_ROOT: '', CI: '' });
    expect(w.reuse).toBe(true);
  });

  it('serves the archive rather than building, and passes the path out of band', () => {
    // The directory must NOT appear in the command: `command` is shell text, so
    // a path containing a space would split into two arguments.
    const w = webServerUnder({ OLV_DEPLOY_ROOT: '/tmp/a directory/with spaces' });
    expect(w.command).toBe('node scripts/serve-deploy-bytes.mjs');
    expect(String(w.command)).not.toContain('with spaces');
    expect(String(w.command)).not.toContain('build');
  });

  it('binds the url to the port it was handed', () => {
    const w = webServerUnder({ OLV_DEPLOY_ROOT: '/tmp/x', OLV_DEPLOY_PORT: '4321' });
    // Loopback by address, because the server binds 127.0.0.1 explicitly.
    expect(w.url).toBe('http://127.0.0.1:4321');
  });
});

describe('serve-deploy-bytes on an occupied port', () => {
  it('exits non-zero instead of letting another server answer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'olv-serve-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html>');
    // Occupy a port, then ask the server for the same one.
    const squatter = createServer();
    try {
      // A listen failure (a sandbox that forbids binding, say) rejects with the
      // cause instead of timing out on a callback that never runs.
      const port: number = await new Promise((res, rej) => {
        squatter.once('error', (e) => rej(new Error(`cannot bind a loopback port for this test: ${e.message}`)));
        squatter.listen(0, '127.0.0.1', () => res((squatter.address() as { port: number }).port));
      });
      const code: number = await new Promise((res) => {
        const p = spawn(process.execPath, ['scripts/serve-deploy-bytes.mjs'], {
          cwd: ROOT,
          env: { ...process.env, OLV_DEPLOY_ROOT: dir, OLV_DEPLOY_PORT: String(port) },
          stdio: 'ignore',
        });
        p.on('exit', (c) => res(c ?? -1));
      });
      // A zero here would mean the smoke could run green against whatever was
      // already listening.
      expect(code).not.toBe(0);
    } finally {
      if (squatter.listening) squatter.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a root that does not exist', async () => {
    const code: number = await new Promise((res) => {
      const p = spawn(process.execPath, ['scripts/serve-deploy-bytes.mjs'], {
        cwd: ROOT,
        env: { ...process.env, OLV_DEPLOY_ROOT: join(tmpdir(), 'olv-absent-root'), OLV_DEPLOY_PORT: '0' },
        stdio: 'ignore',
      });
      p.on('exit', (c) => res(c ?? -1));
    });
    expect(code).not.toBe(0);
  });
});

describe('the release workflow', () => {
  const yml = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');
  const at = (needle: string) => yml.indexOf(needle);

  it('smokes the packaged archive after packaging', () => {
    const packaged = at('run: npm run package');
    const smoke = at('npm run test:smoke:deploy');
    expect(packaged).toBeGreaterThan(-1);
    expect(smoke).toBeGreaterThan(-1);
    expect(smoke).toBeGreaterThan(packaged);
  });

  it('smokes before anything assembles or uploads the payload', () => {
    // Packaging after a passing smoke would ship bytes the smoke never saw.
    expect(at('npm run test:smoke:deploy')).toBeLessThan(at('Assemble the flat release payload'));
  });

  it('names the archive explicitly rather than letting the script guess', () => {
    expect(yml).toMatch(/npm run test:smoke:deploy -- "\$ZIP"/);
  });

  it('carries the smoke result into the payload and the staged set', () => {
    expect(yml).toContain('cp "release/smoke-deploy-v${V}.json" release/payload/');
    expect(yml).toContain('cp "incoming/smoke-deploy-v${V}.json" "$STAGE"/');
  });

  it('does not repackage after the smoke has passed', () => {
    const smoke = at('npm run test:smoke:deploy');
    expect(yml.indexOf('npm run package', smoke)).toBe(-1);
  });

  it('puts nothing in the payload that the stage job does not stage', () => {
    // A payload file the stage step never copies is not published, so it only
    // looks like a release asset.
    const copied = (dest: RegExp) => [...yml.matchAll(/^ +cp (.+)$/gm)]
      .map((m) => m[1].trim().split(/\s+/))
      .filter((args) => dest.test(args[args.length - 1]))
      .flatMap((args) => args.slice(0, -1))
      .map((src) => src.replace(/"/g, '').split('/').pop())
      .sort();
    const payload = copied(/^release\/payload\/$/);
    const staged = copied(/^"\$STAGE"\/$/);
    expect(payload.length).toBeGreaterThan(0);
    expect(payload).toEqual(staged);
  });

  it('attests SHA256SUMS beside the archives and the SBOM', () => {
    // SHA256SUMS is the only signed statement that covers the gate log, the
    // test evidence, the smoke result, the notes and the manifest.
    const block = /subject-path: \|\n((?: {12}\S.*\n)+)/.exec(yml);
    expect(block).not.toBeNull();
    const subjects = block![1].split('\n').map((l) => l.trim()).filter(Boolean);
    expect(subjects).toEqual([
      'assets/**/openlidarviewer-*.zip',
      'assets/**/sbom.json',
      'assets/**/SHA256SUMS',
    ]);
  });

  it('writes and checks SHA256SUMS in the stage job before uploading the asset set', () => {
    // The publish job only downloads and attests, so the attested file must be
    // final when the stage job uploads it.
    const stage = at('\n  stage:\n');
    const upload = at('name: release-assets');
    const written = yml.indexOf('> SHA256SUMS\n', stage);
    const checked = yml.indexOf('shasum -a 256 -c SHA256SUMS', stage);
    expect(stage).toBeGreaterThan(-1);
    expect(written).toBeGreaterThan(stage);
    expect(checked).toBeGreaterThan(written);
    expect(upload).toBeGreaterThan(checked);
  });
});

/**
 * The producer must never leave a success behind a failure.
 *
 * Clearing the result only inside `fail()` covered the explicit refusals and
 * nothing else: a throw from unzip, from port allocation or from Playwright
 * skipped that path, the process exited non-zero, and the PREVIOUS run's record
 * stayed on disk still claiming `ok` for an archive this run never validated.
 *
 * Each case stages a stale success first, so a passing assertion means the file
 * was actively removed rather than never written.
 *
 * The script resolves its paths from its own location, so these run in a
 * throwaway tree holding only what it reads. Nothing here can touch release/.
 */
describe('smoke-deploy-zip leaves no stale success', () => {
  const STALE = {
    schemaVersion: 1, project: 'openlidarviewer', version: '0.6.8', tag: 'v0.6.8',
    gitCommit: 'f'.repeat(40), archive: 'previous-run.zip', sha256: 'e'.repeat(64),
    checks: ['smoke.spec.ts'], ok: true,
  };

  /** A sandbox with the script, its contract, a package.json and a release dir. */
  function sandbox(zipBody: Buffer | string): { dir: string; zip: string; result: string } {
    const dir = mkdtempSync(join(tmpdir(), 'olv-producer-'));
    mkdirSync(join(dir, 'scripts/lib'), { recursive: true });
    mkdirSync(join(dir, 'release'), { recursive: true });
    cpSync(join(ROOT, 'scripts/smoke-deploy-zip.mjs'), join(dir, 'scripts/smoke-deploy-zip.mjs'));
    cpSync(
      join(ROOT, 'scripts/lib/deploySmokeContract.mjs'),
      join(dir, 'scripts/lib/deploySmokeContract.mjs'),
    );
    // The checks it runs on the extracted archive, and what they read from the repository.
    for (const f of [
      'check-deploy-output.mjs', 'check-no-test-seam.mjs', 'check-no-dev-flags.mjs', 'check-built-csp.mjs',
      'lib/isCliEntry.mjs', 'lib/cspInline.mjs', 'lib/htmlComments.mjs', 'lib/confineGit.mjs', 'lib/sourceIdentity.mjs',
    ]) {
      cpSync(join(ROOT, 'scripts', f), join(dir, 'scripts', f));
    }
    mkdirSync(join(dir, 'public'), { recursive: true });
    cpSync(join(ROOT, 'index.html'), join(dir, 'index.html'));
    for (const f of ['_headers', '.htaccess']) cpSync(join(ROOT, 'public', f), join(dir, 'public', f));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.6.8' }));

    const zipName = 'openlidarviewer-v0.6.8-deploy-20260101-0000-root.zip';
    const zip = join(dir, 'release', zipName);
    writeFileSync(zip, zipBody);
    const digest = createHash('sha256').update(readFileSync(zip)).digest('hex');
    writeFileSync(join(dir, 'release/SHA256SUMS'), `${digest}  ${zipName}\n`);

    // The stale success from an earlier, real run.
    const result = join(dir, 'release/smoke-deploy-v0.6.8.json');
    writeFileSync(result, JSON.stringify(STALE));
    return { dir, zip, result };
  }

  const run = (dir: string, zip: string, env: Record<string, string> = {}) => {
    try {
      execFileSync(process.execPath, ['scripts/smoke-deploy-zip.mjs', zip], {
        cwd: dir, stdio: 'pipe', env: { ...process.env, ...env },
      });
      return 0;
    } catch (e) {
      return (e as { status?: number }).status ?? -1;
    }
  };

  it('removes it when extraction throws', () => {
    // Hashes correctly and is listed, so it passes every check up to unzip.
    const { dir, zip, result } = sandbox('this is not a zip archive');
    try {
      expect(existsSync(result)).toBe(true);
      expect(run(dir, zip)).not.toBe(0);
      expect(existsSync(result)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('checks an archive packaged to another folder against the list beside it', () => {
    const { dir } = sandbox('this is not a zip archive');
    const stderr = (zip: string): string => {
      try {
        execFileSync(process.execPath, ['scripts/smoke-deploy-zip.mjs', zip], { cwd: dir, stdio: 'pipe' });
        return '';
      } catch (e) {
        return String((e as { stderr?: Buffer }).stderr ?? '');
      }
    };
    try {
      const out = join(dir, 'elsewhere');
      mkdirSync(out);
      const name = 'openlidarviewer-v0.6.8-deploy-20260102-0000-root.zip';
      const zip = join(out, name);
      writeFileSync(zip, 'this is not a zip archive');
      const digest = createHash('sha256').update(readFileSync(zip)).digest('hex');
      // Not in release/SHA256SUMS: only the list beside it names this archive.
      writeFileSync(join(out, 'SHA256SUMS'), `${digest}  ${name}\n`);
      const passed = stderr(zip);
      expect(passed).not.toMatch(/SHA256SUMS/);
      // The digest check still runs against that list.
      writeFileSync(join(out, 'SHA256SUMS'), `${'0'.repeat(64)}  ${name}\n`);
      expect(stderr(zip)).toMatch(/SHA256SUMS says 0{64}/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('removes it when the browser step fails', () => {
    // A real zip, so extraction succeeds and the run reaches Playwright. `npx`
    // is stubbed to fail, which is how a failing spec reaches this script: a
    // non-zero exit from the child, thrown by execFileSync.
    const src = mkdtempSync(join(tmpdir(), 'olv-zipsrc-'));
    // A deploy the build checks accept: the repository's index.html and policies.
    writeFileSync(join(src, 'index.html'), readFileSync(join(ROOT, 'index.html')));
    for (const f of ['_headers', '.htaccess']) writeFileSync(join(src, f), readFileSync(join(ROOT, 'public', f)));
    for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) writeFileSync(join(src, f), 'x');
    const zipPath = join(mkdtempSync(join(tmpdir(), 'olv-zipout-')), 'a.zip');
    execFileSync('zip', ['-rqX', zipPath, '.'], { cwd: src });
    const { dir, zip, result } = sandbox(readFileSync(zipPath));

    const binDir = mkdtempSync(join(tmpdir(), 'olv-bin-'));
    writeFileSync(join(binDir, 'npx'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    try {
      expect(existsSync(result)).toBe(true);
      expect(run(dir, zip, { PATH: `${binDir}:${process.env.PATH}` })).not.toBe(0);
      expect(existsSync(result)).toBe(false);
    } finally {
      for (const d of [dir, src, binDir, dirname(zipPath)]) {
        rmSync(d, { recursive: true, force: true });
      }
    }
  });

  // POSIX-only: it plants a `#!/bin/sh` npx stub and joins PATH with ':'.
  it.skipIf(process.platform === 'win32')('removes it when the extracted archive fails a build check, before anything is served', () => {
    const src = mkdtempSync(join(tmpdir(), 'olv-zipsrc-'));
    writeFileSync(join(src, 'index.html'), readFileSync(join(ROOT, 'index.html')));
    for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) writeFileSync(join(src, f), 'x');
    mkdirSync(join(src, 'assets'));
    writeFileSync(join(src, 'assets/index-abcd1234.js'), 'window.__OLV_TEST_API__ = {};\n');
    const zipPath = join(mkdtempSync(join(tmpdir(), 'olv-zipout-')), 'a.zip');
    execFileSync('zip', ['-rqX', zipPath, '.'], { cwd: src });
    const { dir, zip, result } = sandbox(readFileSync(zipPath));
    // A reachable `npx` that succeeds would let a missing check pass; this one would still not start.
    const binDir = mkdtempSync(join(tmpdir(), 'olv-bin-'));
    writeFileSync(join(binDir, 'npx'), '#!/bin/sh\ntouch "$0.ran"\nexit 0\n', { mode: 0o755 });
    try {
      expect(run(dir, zip, { PATH: `${binDir}:${process.env.PATH}` })).not.toBe(0);
      expect(existsSync(result)).toBe(false);
      expect(existsSync(join(binDir, 'npx.ran'))).toBe(false);
    } finally {
      for (const d of [dir, src, binDir, dirname(zipPath)]) rmSync(d, { recursive: true, force: true });
    }
  });

  it('leaves no partial temp file behind', () => {
    const { dir, zip } = sandbox('not a zip');
    try {
      run(dir, zip);
      expect(readdirSync(join(dir, 'release')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * A refusal must clean up after itself.
 *
 * The missing-index check called `fail()`, which calls process.exit, and that
 * ends the process before the `finally` that removes the extraction directory.
 * The refusal was correct and left no success evidence, but every rejected
 * archive leaked a full copy of itself into the temp directory. Throwing routes
 * the same refusal through the catch and the finally that already exist.
 */
describe('a refused archive leaves nothing behind', () => {
  it('removes its extraction directory when the archive has no index.html', () => {
    const dir = mkdtempSync(join(tmpdir(), 'olv-producer-'));
    const tmpHome = mkdtempSync(join(tmpdir(), 'olv-tmphome-'));
    try {
      mkdirSync(join(dir, 'scripts/lib'), { recursive: true });
      mkdirSync(join(dir, 'release'), { recursive: true });
      cpSync(join(ROOT, 'scripts/smoke-deploy-zip.mjs'), join(dir, 'scripts/smoke-deploy-zip.mjs'));
      cpSync(
        join(ROOT, 'scripts/lib/deploySmokeContract.mjs'),
        join(dir, 'scripts/lib/deploySmokeContract.mjs'),
      );
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.6.8' }));

      // A real zip that simply has no index.html at its root.
      const src = mkdtempSync(join(tmpdir(), 'olv-noindex-'));
      writeFileSync(join(src, 'readme.txt'), 'no entry point here');
      const name = 'openlidarviewer-v0.6.8-deploy-20260101-0000-root.zip';
      const zip = join(dir, 'release', name);
      execFileSync('zip', ['-rqX', zip, '.'], { cwd: src });
      rmSync(src, { recursive: true, force: true });
      const sum = createHash('sha256').update(readFileSync(zip)).digest('hex');
      writeFileSync(join(dir, 'release/SHA256SUMS'), `${sum}  ${name}\n`);

      // TMPDIR points at a directory of our own, so the extraction this run
      // makes is the only thing that can appear in it.
      let code = 0;
      try {
        execFileSync(process.execPath, ['scripts/smoke-deploy-zip.mjs', zip], {
          cwd: dir, stdio: 'pipe', env: { ...process.env, TMPDIR: tmpHome },
        });
      } catch (e) {
        code = (e as { status?: number }).status ?? -1;
      }
      expect(code).not.toBe(0);
      expect(readdirSync(tmpHome).filter((f) => f.startsWith('olv-deploy-smoke-'))).toEqual([]);
      expect(existsSync(join(dir, 'release/smoke-deploy-v0.6.8.json'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});

/**
 * A deploy smoke run from a source archive has no git. The result then names
 * the commit from the archive's own build identity, and a verified source
 * identity that disagrees with it stops the run. The digest stays bound.
 */
describe('smoke-deploy-zip names the commit without git', () => {
  const COMMIT = 'a'.repeat(40);
  const OTHER = 'b'.repeat(40);

  function deployZip(identity: Record<string, unknown> | null): string {
    const src = mkdtempSync(join(tmpdir(), 'olv-zipsrc-'));
    writeFileSync(join(src, 'index.html'), readFileSync(join(ROOT, 'index.html')));
    for (const f of ['_headers', '.htaccess']) writeFileSync(join(src, f), readFileSync(join(ROOT, 'public', f)));
    for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) writeFileSync(join(src, f), 'x');
    if (identity) writeFileSync(join(src, 'build-identity.json'), JSON.stringify(identity));
    const zipPath = join(mkdtempSync(join(tmpdir(), 'olv-zipout-')), 'a.zip');
    execFileSync('zip', ['-rqX', zipPath, '.'], { cwd: src });
    rmSync(src, { recursive: true, force: true });
    return zipPath;
  }

  function producer(zipPath: string): { dir: string; zip: string; digest: string } {
    const dir = mkdtempSync(join(tmpdir(), 'olv-producer-'));
    mkdirSync(join(dir, 'scripts/lib'), { recursive: true });
    mkdirSync(join(dir, 'release'), { recursive: true });
    for (const f of [
      'smoke-deploy-zip.mjs', 'check-deploy-output.mjs', 'check-no-test-seam.mjs', 'check-no-dev-flags.mjs', 'check-built-csp.mjs',
      'lib/deploySmokeContract.mjs', 'lib/isCliEntry.mjs', 'lib/cspInline.mjs', 'lib/htmlComments.mjs', 'lib/confineGit.mjs',
      'lib/sourceIdentity.mjs', 'check-no-embed-origins.mjs', 'lib/viteDefines.mjs',
    ]) cpSync(join(ROOT, 'scripts', f), join(dir, 'scripts', f));
    mkdirSync(join(dir, 'public'), { recursive: true });
    cpSync(join(ROOT, 'index.html'), join(dir, 'index.html'));
    for (const f of ['_headers', '.htaccess']) cpSync(join(ROOT, 'public', f), join(dir, 'public', f));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.6.8' }));
    const name = 'openlidarviewer-v0.6.8-deploy-20260101-0000-root.zip';
    const zip = join(dir, 'release', name);
    cpSync(zipPath, zip);
    const digest = createHash('sha256').update(readFileSync(zip)).digest('hex');
    writeFileSync(join(dir, 'release/SHA256SUMS'), `${digest}  ${name}\n`);
    return { dir, zip, digest };
  }

  /** Run with `npx` stubbed to pass; returns the exit code and the result, if written. */
  function run(dir: string, zip: string): { code: number; result: Record<string, unknown> | null } {
    const binDir = mkdtempSync(join(tmpdir(), 'olv-bin-'));
    writeFileSync(join(binDir, 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    let code = 0;
    try {
      execFileSync(process.execPath, ['scripts/smoke-deploy-zip.mjs', zip], {
        cwd: dir, stdio: 'pipe', env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
      });
    } catch (e) {
      code = (e as { status?: number }).status ?? -1;
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
    const file = join(dir, 'release/smoke-deploy-v0.6.8.json');
    return { code, result: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null };
  }

  it.skipIf(process.platform === 'win32')('names the commit from the deploy build identity, with the digest', () => {
    const zipPath = deployZip({ project: 'openlidarviewer', version: '0.6.8', commitFull: COMMIT, dirty: false });
    const { dir, zip, digest } = producer(zipPath);
    try {
      const { code, result } = run(dir, zip);
      expect(code).toBe(0);
      expect(result?.gitCommit).toBe(COMMIT);
      expect(result?.sha256).toBe(digest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(dirname(zipPath), { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('names no commit from a build that was not clean', () => {
    const zipPath = deployZip({ project: 'openlidarviewer', version: '0.6.8', commitFull: COMMIT, dirty: true });
    const { dir, zip } = producer(zipPath);
    try {
      const { code, result } = run(dir, zip);
      expect(code).toBe(0);
      expect(result?.gitCommit).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(dirname(zipPath), { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('stops when the verified source identity names another commit', async () => {
    const { writeSourceIdentity } = await import('../scripts/lib/sourceIdentity.mjs');
    const zipPath = deployZip({ project: 'openlidarviewer', version: '0.6.8', commitFull: COMMIT, dirty: false });
    const { dir, zip } = producer(zipPath);
    try {
      writeSourceIdentity(dir, { version: '0.6.8', commit: OTHER, shortCommit: OTHER.slice(0, 9), sourceDateEpoch: '0' });
      const { code, result } = run(dir, zip);
      expect(code).not.toBe(0);
      expect(result).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(dirname(zipPath), { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('names the commit when the verified source identity agrees', async () => {
    const { writeSourceIdentity } = await import('../scripts/lib/sourceIdentity.mjs');
    const zipPath = deployZip({ project: 'openlidarviewer', version: '0.6.8', commitFull: COMMIT, dirty: false });
    const { dir, zip } = producer(zipPath);
    try {
      writeSourceIdentity(dir, { version: '0.6.8', commit: COMMIT, shortCommit: COMMIT.slice(0, 9), sourceDateEpoch: '0' });
      const { code, result } = run(dir, zip);
      expect(code).toBe(0);
      expect(result?.gitCommit).toBe(COMMIT);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(dirname(zipPath), { recursive: true, force: true });
    }
  });
});

describe('deploySmokeCommit', () => {
  const C = 'c'.repeat(40);
  const D = 'd'.repeat(40);
  it('prefers the repository commit and cross-checks a clean deploy identity', async () => {
    // @ts-expect-error plain .mjs script, no types
    const { deploySmokeCommit } = await import('../scripts/lib/deploySmokeContract.mjs');
    expect(deploySmokeCommit({ repoCommit: C, deployIdentity: { commitFull: C, dirty: false } })).toEqual({ commit: C, problem: null });
    expect(deploySmokeCommit({ repoCommit: C, deployIdentity: { commitFull: D, dirty: false } }).problem).toMatch(/built from/);
    expect(deploySmokeCommit({ repoCommit: C, deployIdentity: { commitFull: D, dirty: true } })).toEqual({ commit: C, problem: null });
    expect(deploySmokeCommit({ repoCommit: C, deployIdentity: null })).toEqual({ commit: C, problem: null });
  });
  it('falls back to a clean deploy identity with no repository commit', async () => {
    // @ts-expect-error plain .mjs script, no types
    const { deploySmokeCommit } = await import('../scripts/lib/deploySmokeContract.mjs');
    expect(deploySmokeCommit({ repoCommit: null, deployIdentity: { commitFull: D, dirty: false } })).toEqual({ commit: D, problem: null });
    expect(deploySmokeCommit({ repoCommit: null, deployIdentity: { commitFull: 'unknown', dirty: false } }).commit).toBeNull();
    expect(deploySmokeCommit({ repoCommit: null, deployIdentity: { commitFull: D, dirty: null } }).commit).toBeNull();
    expect(deploySmokeCommit({ repoCommit: null, deployIdentity: null }).commit).toBeNull();
  });
});
