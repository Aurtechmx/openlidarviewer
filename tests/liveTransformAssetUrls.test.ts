/**
 * liveTransformAssetUrls.test.ts: a module that references an asset with
 * `new URL('./file', import.meta.url)` stays out of the live build's string
 * array transform.
 *
 * Vite replaces each such reference with an asset placeholder before the
 * transform runs, and the placeholder ids vary from build to build. The seeded
 * transform then lays the module out differently every time, so two live
 * builds of the same source shipped different chunk names (the sheet font
 * loader changed 31 file names). Worker clients are excluded through the
 * worker registry; any other module with an asset URL must be named in the
 * exclusion list in vite.config.ts.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { workerExcludePatterns } from '../src/workers/workerRegistry';

const ROOT = process.cwd();

function listSrcTs(dir = join(ROOT, 'src')): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) out.push(...listSrcTs(abs));
    else if (entry.endsWith('.ts')) out.push(relative(ROOT, abs).split('\\').join('/'));
  }
  return out;
}

/** The regex literals in the live transform's `exclude` list in vite.config.ts. */
function configExcludes(): RegExp[] {
  const cfg = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8');
  const start = cfg.indexOf('exclude: [', cfg.indexOf('function liveSourceTransformPlugin'));
  expect(start, 'no exclude list in liveSourceTransformPlugin').toBeGreaterThan(-1);
  const block = cfg.slice(start, cfg.indexOf('\n    ],', start));
  return [...block.matchAll(/^\s*\/(.+)\/,\s*$/gm)].map((m) => new RegExp(m[1]!));
}

describe('the live transform and asset URLs', () => {
  it('leaves every module with a literal asset URL out of the transform', () => {
    const patterns = [...workerExcludePatterns(), ...configExcludes()];
    const assetUrl = /\bnew\s+URL\s*\(\s*(['"`])[^'"`]+\1\s*,\s*import\.meta\.url/;
    const modules = listSrcTs().filter((p) => assetUrl.test(readFileSync(join(ROOT, p), 'utf8')));
    expect(modules).toContain('src/export/sheetKit/fonts.ts');
    const transformed = modules.filter((p) => !patterns.some((re) => re.test(`${ROOT}/${p}`)));
    expect(transformed, `asset URLs inside the transform: ${transformed.join(', ')}`).toEqual([]);
  });
});
