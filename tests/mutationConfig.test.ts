/**
 * A mutation run keeps its report on disk: no run of Stryker names the
 * dashboard reporter. The mutation workflow uploads the JSON report from a
 * separate job that holds the dashboard key and runs no repository code.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { directTests } from '../config/vitest.stryker.config';

const ROOT = process.cwd();
const conf = JSON.parse(readFileSync(join(ROOT, 'config/stryker.conf.json'), 'utf8'));

describe('the mutation configuration', () => {
  it('uses local reporters only by default', () => {
    expect(conf.reporters).toEqual(['clear-text', 'progress', 'json']);
  });

  it('keeps its score thresholds', () => {
    expect(conf.thresholds).toEqual({ high: 90, low: 80, break: 75 });
  });

  it('runs Stryker without the dashboard reporter and sends the report from a job that runs no npm', () => {
    const wf = readFileSync(join(ROOT, '.github/workflows/mutation.yml'), 'utf8');
    expect(wf).toContain('npm run mutation -- --reporters clear-text,progress,json\n');
    expect(wf).not.toContain('json,dashboard');
    const jobs = wf.split(/^  (?=[a-z-]+:\n)/m);
    const publish = jobs.find((j) => j.startsWith('publish-dashboard:'));
    const mutation = jobs.find((j) => j.startsWith('mutation:'));
    expect(publish).toBeDefined();
    expect(publish).toContain('secrets.STRYKER_DASHBOARD_API_KEY');
    expect(publish).not.toMatch(/\bnpm\b|\bnode\b|actions\/checkout/);
    expect(mutation).not.toContain('STRYKER_DASHBOARD_API_KEY');
    // Only a 2xx answer counts as stored, and the key follows no redirect.
    expect(publish).toContain('!= 2??');
    expect(publish).not.toMatch(/--location|-L\b/);
  });

  it('runs the test files that import a mutated module, each module covered by one at least', () => {
    for (const path of conf.mutate as string[]) {
      const module = path.replace(/^src\//, '').replace(/\.ts$/, '');
      const own = directTests.filter((t) => readFileSync(join(ROOT, t), 'utf8').includes(`/${module}'`));
      expect(own.length, module).toBeGreaterThan(0);
    }
    expect(directTests).toContain('tests/numerics.test.ts');
    expect(directTests).not.toContain('tests/presentationInvariance.test.ts');
  });
});

describe('the pull request the mutation workflow opens for its record', () => {
  const wf = readFileSync(join(ROOT, '.github/workflows/mutation.yml'), 'utf8');
  const step = wf.split('- name: Open a pull request carrying the evidence\n')[1]!.split('run: |\n')[1]!.split(/^ {0,9}\S/m)[0]!.replace(/^ {10}/gm, '');

  /** Run the step with stand-ins for git and gh. `gh` prints `says` and exits with `code`. */
  function run(says: string, code: number, changed = true) {
    const bin = mkdtempSync(join(tmpdir(), 'olv-mutation-step-'));
    try {
      const stub = (name: string, body: string): void => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
      stub('git', `echo "git $*" >> "${join(bin, 'calls')}"\nif [ "$1" = status ]; then echo "${changed ? ' M docs/validation/mutation-evidence.json' : ''}"; fi`);
      stub('gh', `echo "gh $1 $2" >> "${join(bin, 'calls')}"\necho "${says}" >&2\nexit ${code}`);
      writeFileSync(join(bin, 'calls'), '');
      const done = spawnSync('bash', ['-e', '-c', step], {
        cwd: ROOT, encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, GITHUB_RUN_ID: '7', GITHUB_REF_NAME: 'main', GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r' },
      });
      return { status: done.status, out: done.stdout + done.stderr, calls: readFileSync(join(bin, 'calls'), 'utf8') };
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }

  it.skipIf(process.platform === 'win32')('leaves the record on its branch, with a link, where GitHub Actions may not open one', () => {
    const { status, out, calls } = run('pull request create failed: GraphQL: GitHub Actions is not permitted to create or approve pull requests (createPullRequest)', 1);
    expect(status).toBe(0);
    expect(calls).toContain('git push origin HEAD:refs/heads/evidence/mutation-7');
    expect(out).toMatch(/^::warning title=.*evidence\/mutation-7.*https:\/\/github\.com\/o\/r\/pull\/new\/evidence\/mutation-7$/m);
  });

  it.skipIf(process.platform === 'win32')('fails for any other refusal, and is quiet when the pull request is open or nothing changed', () => {
    const refused = run('HTTP 502: Bad Gateway', 1);
    expect(refused.status).toBe(1);
    expect(refused.out).toContain('HTTP 502');
    const open = run('https://github.com/o/r/pull/9', 0);
    expect([open.status, open.out.includes('/pull/9')]).toEqual([0, true]);
    const same = run('', 0, false);
    expect([same.status, same.calls.includes('push'), same.calls.includes('gh ')]).toEqual([0, false, false]);
    for (const r of [refused, open, same]) expect(r.out).not.toContain('::warning');
  });
});
