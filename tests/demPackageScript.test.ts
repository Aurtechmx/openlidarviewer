/**
 * demPackageScript.test.ts: `npm run dem:package` refuses an <outdir> outside
 * the repository before it writes anything there.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('dem-package.mjs', () => {
  it('rejects an outdir outside the repository without creating it', () => {
    const base = mkdtempSync(join(tmpdir(), 'olv-dem-package-'));
    const out = join(base, 'new', 'sl-field');
    try {
      const run = spawnSync(process.execPath, ['scripts/dem-package.mjs', 'sl-field', out], { encoding: 'utf8' });
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('<outdir> must be inside the repository');
      expect(existsSync(join(base, 'new'))).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
