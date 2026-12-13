import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const run = (...args: string[]) =>
  spawnSync(process.execPath, ['scripts/run-gates.mjs', '--list', ...args], { encoding: 'utf8' });

describe('run-gates flag checks', () => {
  it('refuses a group that no step belongs to', () => {
    const r = run('--only-group=nosuch');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('names no group');
  });

  it('refuses a --jobs value that is not a whole number of 1 or more', () => {
    for (const bad of ['abc', '0', '-1', '1.5']) expect(run(`--jobs=${bad}`).status).toBe(2);
  });

  it('refuses flags that leave no step', () => {
    expect(run('--stop-before=typecheck').status).toBe(2);
  });

  it('lists without running a step in serial mode', () => {
    const r = spawnSync(process.execPath, ['scripts/run-gates.mjs', '--serial', '--list'], { encoding: 'utf8', timeout: 10_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('run-gates:');
    expect(r.stdout.split('\n')[0]).toBe('typecheck');
  });

  it('refuses an unknown argument before any step runs', () => {
    for (const bad of ['--only-groups=static', '--seral', 'static', '--list=1']) {
      const r = run(bad);
      expect(r.status, bad).toBe(2);
      expect(r.stderr).toContain(`unknown argument ${bad}`);
      expect(r.stdout).toBe('');
    }
  });

  it('refuses a value flag given without a value', () => {
    for (const bad of ['--only-group', '--only-group=', '--jobs', '--stop-before=']) {
      const r = run(bad);
      expect(r.status, bad).toBe(2);
      expect(r.stderr).toContain('needs a value');
    }
  });

  it('prints its usage for --help and runs nothing', () => {
    const r = spawnSync(process.execPath, ['scripts/run-gates.mjs', '--help'], { encoding: 'utf8', timeout: 10_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Usage: node scripts/run-gates.mjs');
    expect(r.stdout).not.toContain('step(s)');
  });

  it('lists a known group', () => {
    const r = run('--only-group=static', '--jobs=4');
    expect(r.status).toBe(0);
    expect(r.stdout.trim().length).toBeGreaterThan(0);
  });
});
