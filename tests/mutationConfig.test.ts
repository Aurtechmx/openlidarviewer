/**
 * A local mutation run keeps its report on disk. The dashboard reporter sent
 * it to an outside service from any run made with a key in the environment,
 * so it is named only in the mutation workflow.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const conf = JSON.parse(readFileSync(join(ROOT, 'config/stryker.conf.json'), 'utf8'));

describe('the mutation configuration', () => {
  it('uses local reporters only by default', () => {
    expect(conf.reporters).toEqual(['clear-text', 'progress', 'json']);
  });

  it('keeps its score thresholds', () => {
    expect(conf.thresholds).toEqual({ high: 90, low: 80, break: 75 });
  });

  it('adds the dashboard reporter in the mutation workflow only', () => {
    const wf = readFileSync(join(ROOT, '.github/workflows/mutation.yml'), 'utf8');
    expect(wf).toContain('npm run mutation -- --reporters clear-text,progress,json,dashboard');
  });
});
