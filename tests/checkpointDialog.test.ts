/**
 * checkpointDialog.test.ts: the result lines after a checkpoint comparison.
 */
import { describe, it, expect } from 'vitest';
import { checkpointSummaryLines } from '../src/ui/checkpointDialog';
import { unitSymbol } from '../src/app/checkpointWiring';
import { sampleCheckpoints, summariseCheckpoints, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import type { CheckpointRow } from '../src/validation/checkpointCsv';

const grid: CheckpointGrid = { z: new Float32Array([0, 1, NaN, 3]), coverage: new Uint8Array([2, 1, 0, 2]), cols: 2, rows: 2, cellSizeM: 10, originH1: 0, originH2: 0 };
const row = (id: string, x: number, y: number, z: number, stratum: string | null = null): CheckpointRow =>
  ({ line: 2, id, x, y, z, usage: 'independent', usageText: 'independent', stratum, sigma: null, problem: null });

describe('checkpoint result lines', () => {
  it('states every count, the interpolated share and the tolerance count', () => {
    const rows = [row('a', 5, 5, -0.1), row('b', 15, 5, 1.2), row('gap', 5, 15, 0), row('far', 99, 5, 0)];
    const samples = sampleCheckpoints(grid, { x: 0, y: 0, z: 0 }, rows, 0.15);
    const lines = checkpointSummaryLines(summariseCheckpoints(samples, 0.15, 'unknown'), samples, 0.15, 'm');
    expect(lines).toEqual([
      'Checkpoints in the file: 4. Not read: 0. Outside the terrain: 1. Not independent: 0.',
      'Independent checkpoints on the terrain: 3. With a height: 2. Over a cell with no height: 1.',
      'Of those with a height, 1 is on interpolated cells.',
      'Within ±0.15 m: 1 of 3.',
      'No accuracy figure: 2 independent checkpoints with a height, fewer than 20.',
    ]);
  });

  it('reports pooled figures and strata once there are enough checkpoints', () => {
    const rows: CheckpointRow[] = [];
    for (let k = 0; k < 24; k++) rows.push(row(`p${k}`, 5, 5, k % 2 ? -0.1 : 0.1, k < 12 ? 'open' : 'canopy'));
    const samples = sampleCheckpoints(grid, { x: 0, y: 0, z: 0 }, rows, null);
    const lines = checkpointSummaryLines(summariseCheckpoints(samples, null, 'unknown'), samples, null, 'm');
    expect(lines[2]).toMatch(/^Terrain minus survey over 24 checkpoints: RMSE 0\.100 m, mean 0\.000 m/);
    expect([...lines.slice(3)].sort()).toEqual([
      'canopy (12): fewer than 20 checkpoints, no figure.',
      'open (12): fewer than 20 checkpoints, no figure.',
    ]);
  });

  it('names the nearest-rank convention and flags a zero NMAD when the residuals vary', () => {
    const pooled = (zs: number[]): string => {
      const rows = zs.map((z, k) => row(`q${k}`, 5, 5, z));
      const samples = sampleCheckpoints(grid, { x: 0, y: 0, z: 0 }, rows, null);
      return checkpointSummaryLines(summariseCheckpoints(samples, null, 'unknown'), samples, null, 'm')[2];
    };
    // Terrain minus survey is -z on the zero cell: ten residuals of 1 and ten of 3, then the same negated.
    const split = [...Array(10).fill(-1), ...Array(10).fill(-3)];
    const a = pooled(split);
    expect(a).toContain('median (nearest rank) 1.000 m');
    expect(a).toContain('95th percentile of |difference| 3.000 m (nearest rank).');
    expect(a).toContain('NMAD 0.000 m');
    expect(a).toMatch(/NMAD is zero even though the residuals vary\.$/);
    expect(pooled(split.map((z) => -z))).toMatch(/median \(nearest rank\) -3\.000 m.*NMAD is zero even though the residuals vary\.$/);
    const constant = pooled(Array(20).fill(-0.25));
    expect(constant).toContain('median (nearest rank) 0.250 m');
    expect(constant).not.toContain('NMAD is zero');
  });

  it('names the unit only for metres and the two feet', () => {
    expect([unitSymbol(1), unitSymbol(0.3048), unitSymbol(1200 / 3937), unitSymbol(null), unitSymbol(0.5)]).toEqual(['m', 'ft', 'US ft', null, null]);
  });
});
