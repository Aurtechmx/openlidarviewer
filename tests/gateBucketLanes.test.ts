/**
 * gateBucketLanes.test.ts: the order scripts/gates.json gives the test buckets.
 *
 * The buckets read the source tree, so they wait only for the static group,
 * and run in two lanes so no more than two share the machine. Terrain, the
 * bucket that times out under load, never runs beside a build. Smoke rebuilds
 * dist/, so it waits for every bucket and every check that reads the build.
 * The scheduler only honours declared dependencies, so each rule is checked
 * with mustPrecede, not with array position.
 */

import { describe, it, expect } from 'vitest';
// @ts-expect-error - plain .mjs script, no types
import { loadGates, mustPrecede } from '../scripts/lib/gates.mjs';

const BUCKETS = ['test:unit', 'test:export', 'test:ui', 'test:terrain', 'test:slow'];
const gates = loadGates();
const steps: Array<{ script: string; group?: string }> = gates.steps;
const before = (a: string, b: string): boolean => mustPrecede(a, b, gates);
const ordered = (a: string, b: string): boolean => before(a, b) || before(b, a);

describe('test bucket lanes in scripts/gates.json', () => {
  it('starts every bucket after the whole static group', () => {
    const statics = steps.filter((s) => s.group === 'static').map((s) => s.script);
    expect(statics.length).toBeGreaterThan(0);
    for (const bucket of BUCKETS) {
      expect(statics.filter((s) => !before(s, bucket)), `${bucket} may start before these`).toEqual([]);
    }
  });

  it('never lets three buckets run at once', () => {
    const triples: string[] = [];
    for (let i = 0; i < BUCKETS.length; i++) {
      for (let j = i + 1; j < BUCKETS.length; j++) {
        for (let k = j + 1; k < BUCKETS.length; k++) {
          const [a, b, c] = [BUCKETS[i]!, BUCKETS[j]!, BUCKETS[k]!];
          if (!ordered(a, b) && !ordered(a, c) && !ordered(b, c)) triples.push(`${a}, ${b}, ${c}`);
        }
      }
    }
    expect(triples).toEqual([]);
  });

  it('keeps terrain off the builds', () => {
    for (const step of ['test:build', 'build:live', 'check:bundle', 'benchmark:archive-portability']) {
      expect(before(step, 'test:terrain'), `${step} before test:terrain`).toBe(true);
    }
  });

  it('runs smoke after every bucket, verifier and build check', () => {
    const smokeAt = steps.findIndex((s) => s.script === 'test:smoke');
    const earlier = steps.slice(0, smokeAt).filter((s) => s.group !== 'static').map((s) => s.script);
    expect(earlier).toEqual(expect.arrayContaining([...BUCKETS, 'check:bundle', 'check:no-test-seam', 'check:no-dev-flags']));
    expect(earlier.filter((s) => !before(s, 'test:smoke'))).toEqual([]);
  });
});
