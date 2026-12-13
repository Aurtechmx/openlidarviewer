/**
 * layerBoundariesLint.test.ts: scripts/lint-layer-boundaries.mjs reads whole
 * import and export statements, so one split over several lines is checked
 * like a one-line import.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
// @ts-expect-error plain .mjs script, no type declarations.
import { importViolations, LAYERS } from '../scripts/lint-layer-boundaries.mjs';

describe('importViolations', () => {
  it('flags a multi-line import from a ui/ path, at the line it starts on', () => {
    const src = "const a = 1;\nimport {\n  panel,\n  dialog,\n} from '../ui/panel';\n";
    expect(importViolations(src)).toEqual([{ line: 2, spec: '../ui/panel', why: 'UI layer' }]);
  });

  it('flags a multi-line re-export of three and a split dynamic import', () => {
    const src = "export {\n  Vector3,\n} from 'three';\nconst m = await import(\n  '../../ui/view'\n);\n";
    expect(importViolations(src).map((v: { line: number; spec: string }) => [v.line, v.spec])).toEqual([[1, 'three'], [4, '../../ui/view']]);
  });

  it('passes a multi-line import from a core path', () => {
    const src = "import {\n  fitPlane,\n  type Plane,\n} from '../core/plane';\nexport const x = 1;\nconst s = 'from ../ui/ in a string';\n";
    expect(importViolations(src)).toEqual([]);
  });

  it('scans seven layers and passes the tree', () => {
    expect(LAYERS).toHaveLength(7);
    const run = spawnSync(process.execPath, ['scripts/lint-layer-boundaries.mjs'], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
  });
});
