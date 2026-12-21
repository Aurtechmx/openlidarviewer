/**
 * A mutation run keeps its report on disk: no run of Stryker names the
 * dashboard reporter. The mutation workflow uploads the JSON report from a
 * separate job that holds the dashboard key and runs no repository code.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
