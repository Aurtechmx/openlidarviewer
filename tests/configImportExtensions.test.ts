/**
 * configImportExtensions.test.ts — the build configs are loaded by Node's
 * native loader as well as by Vite's bundling loader. The native loader needs
 * an explicit extension on every relative import.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const CONFIGS = ['vite.config.ts', 'vitest.config.ts'];
const RELATIVE_FROM = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g;

describe('relative imports in the build configs', () => {
  for (const file of CONFIGS) {
    it(`${file} names a file extension on every relative import`, () => {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      const specs = [...text.matchAll(RELATIVE_FROM)].map((m) => m[1]);
      expect(specs.length).toBeGreaterThan(0);
      expect(specs.filter((s) => !/\.(?:m?[jt]s|json)$/.test(s))).toEqual([]);
    });
  }
});
