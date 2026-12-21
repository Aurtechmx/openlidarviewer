// Vitest configuration for the mutation stage only.
//
// Stryker instruments every mutated file for per-test coverage, which slows a
// heavy test past the 15 s the normal suite allows. The gather-density case
// runs in about 9.4 s uninstrumented and exceeds the limit under Stryker. 60 s
// also bounds a runaway mutant on a slower runner.
// The environment and pools are inherited from the base configuration.
//
// Only the test files that import a mutated module directly are run. Most of
// the unit suite reaches these modules through other code, and running all of
// it under per-test coverage takes longer than the initial run is allowed. A
// mutant that only an indirect test would catch counts as survived, so the
// score can read lower than the whole suite would give, never higher.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import base from '../vitest.config.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { mutate } = JSON.parse(readFileSync(new URL('./stryker.conf.json', import.meta.url), 'utf8')) as { mutate: string[] };
const modules = mutate.map((path) => path.replace(/^src\//, '').replace(/\.ts$/, ''));

/** The test files with an import whose path ends in a mutated module's path. */
export const directTests = readdirSync(`${ROOT}/tests`)
  .filter((name) => name.endsWith('.test.ts'))
  .filter((name) => {
    const text = readFileSync(`${ROOT}/tests/${name}`, 'utf8');
    return modules.some((module) => text.includes(`/${module}'`));
  })
  .map((name) => `tests/${name}`);

export default {
  ...base,
  // Globs and setup files resolve from the repository root, as they do for ../vitest.config.ts.
  root: ROOT,
  test: {
    ...base.test,
    include: directTests,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
};
