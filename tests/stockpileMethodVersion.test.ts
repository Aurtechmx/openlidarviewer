/**
 * stockpileMethodVersion.test.ts: pins the area-grid stockpile method at @6.
 *
 * The area-grid estimator changed its reported figure (concave-footprint
 * exclusion; tilted bases evaluated at the clipped-polygon centroid), so the id
 * must not keep producing @1 numbers under the same version. v3 reads the
 * lasso input with Withheld points left out, which moves the figure on any
 * file holding them. v4 interpolates gaps inside the covered extent and
 * grades the figure by the interpolated share. v5 changes the surface term:
 * the variance of each cell median, single-return and interpolated cells
 * included. v6 adds the curvature term, which moves the volume on any curved
 * surface. This asserts the
 * registered version and that the method still names its supporting test, so a
 * silent revert of the version stamp fails here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { METHOD_REGISTRY, methodTag, methodRef } from '../src/science/methodRegistry';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ID = 'olv.volume.stockpile-area-grid';

describe('stockpile area-grid method version', () => {
  it('is registered at version 6', () => {
    expect(METHOD_REGISTRY[ID].version).toBe(6);
    expect(methodTag(methodRef(ID))).toBe(`${ID}@6`);
  });

  it('documents the v1 semantics as historical in its summary', () => {
    expect(METHOD_REGISTRY[ID].summary).toMatch(/v1/);
    expect(METHOD_REGISTRY[ID].summary).toMatch(/v2/);
    expect(METHOD_REGISTRY[ID].summary).toMatch(/v3 .*Withheld/);
    expect(METHOD_REGISTRY[ID].summary).toMatch(/v4 .*interpolates/);
    expect(METHOD_REGISTRY[ID].summary).toMatch(/v5 changes the surface term/);
    expect(METHOD_REGISTRY[ID].summary).toMatch(/v6 adds a curvature term/);
  });

  it('the doc catalogue row carries the same version', () => {
    const doc = readFileSync(resolve(ROOT, 'docs/science/METHOD_REGISTRY.md'), 'utf8');
    const row = doc.split('\n').find((l) => l.includes(`\`${ID}\``));
    expect(row, 'METHOD_REGISTRY.md is missing the area-grid row').toBeDefined();
    expect(row).toMatch(/\|\s*6\s*\|/);
  });

  it('the supporting-test binding still names its area-grid test', () => {
    // Guards that the version bump did not orphan the method→test hop.
    const bindingSrc = readFileSync(resolve(ROOT, 'tests/methodSupportingTests.test.ts'), 'utf8');
    expect(bindingSrc).toMatch(/'olv\.volume\.stockpile-area-grid':\s*\['tests\/stockpileAreaGrid\.test\.ts'\]/);
  });
});
