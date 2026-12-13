// Vitest configuration for `npm run dem:package` only.
//
// The package builders are TypeScript, so scripts/dem-package.mjs runs them
// through Vitest. The base configuration pins a fixed test build identity
// (commit "testtest") so provenance assertions stay deterministic; a package
// written for use must instead name the source it was built from. This file
// resolves that identity from the same source record the Vite build uses
// (scripts/lib/buildSource.mjs: git for a checkout, the verified archive record
// otherwise, "unknown" when neither is available) and changes nothing else.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import base from '../vitest.config.ts';
import { resolveBuildSource } from '../scripts/lib/buildSource.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const source = resolveBuildSource(ROOT, { version: pkg.version });
const epoch = process.env.SOURCE_DATE_EPOCH;
const builtAt = epoch && /^\d+$/.test(epoch) ? new Date(Number(epoch) * 1000).toISOString() : new Date().toISOString();

export default {
  ...base,
  // Globs and setup files resolve from the repository root, as they do for ../vitest.config.ts.
  root: ROOT,
  define: {
    ...base.define,
    __BUILD_IDENTITY__: JSON.stringify({
      version: pkg.version,
      commit: source.commit,
      dirty: source.dirty,
      builtAt,
      node: process.version,
      channel: 'plain',
    }),
  },
};
