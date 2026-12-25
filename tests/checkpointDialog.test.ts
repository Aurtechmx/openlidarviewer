/**
 * checkpointDialog.test.ts: the result lines after a checkpoint comparison.
 */
import { describe, it, expect } from 'vitest';
import { checkpointSummaryLines } from '../src/ui/checkpointDialog';
import { unitSymbol } from '../src/app/checkpointWiring';
import { sampleCheckpoints, summariseCheckpoints, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import type { CheckpointRow } from '../src/validation/checkpointCsv';
import type { CheckpointRefusalReason } from '../src/validation/checkpointAccuracy';

const grid: CheckpointGrid = { z: new Float32Array([0, 1, NaN, 3]), coverage: new Uint8Array([2, 1, 0, 2]), cols: 2, rows: 2, cellSizeM: 10, originH1: 0, originH2: 0 };
const row = (id: string, x: number, y: number, z: number, stratum: string | null = null): CheckpointRow =>
  ({ line: 2, id, x, y, z, usage: 'independent', usageText: 'independent', stratum, sigma: null, problem: null });

describe('checkpoint result lines', () => {
  it('states every count, the interpolated share and the tolerance count', () => {
    const rows = [row('a', 5, 5, -0.1), row('b', 15, 5, 1.2), row('gap', 5, 15, 0), row('far', 99, 5, 0)];
    const samples = sampleCheckpoints(grid, { x: 0, y: 0, z: 0 }, rows, 0.15);
    const lines = checkpointSummaryLines(summariseCheckpoints(samples, 0.15, 'unknown'), 0.15, 'm');
    expect(lines).toEqual([
      'Checkpoints in the file: 4. Not read: 0. Outside the terrain: 1. Not independent: 0.',
      'Independent checkpoints on the terrain: 3. With a height: 2. Over a cell with no height: 1.',
      'Of those with a height, 1 is on interpolated cells.',
      'Within ±0.15 m: 1 of the 3 independent checkpoints on the terrain.',
      'No accuracy figure: 2 independent checkpoints with a height, fewer than 20.',
    ]);
  });

  it('reports pooled figures and strata once there are enough checkpoints', () => {
    const rows: CheckpointRow[] = [];
    for (let k = 0; k < 24; k++) rows.push(row(`p${k}`, 5, 5, k % 2 ? -0.1 : 0.1, k < 12 ? 'open' : 'canopy'));
    const samples = sampleCheckpoints(grid, { x: 0, y: 0, z: 0 }, rows, null);
    const lines = checkpointSummaryLines(summariseCheckpoints(samples, null, 'unknown'), null, 'm');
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
      return checkpointSummaryLines(summariseCheckpoints(samples, null, 'unknown'), null, 'm')[2];
    };
    // Terrain minus survey is -z on the zero cell: ten residuals of 1 and ten of 3, then the same negated.
    const split = [...Array(10).fill(-1), ...Array(10).fill(-3)];
    const a = pooled(split);
    expect(a).toContain('median (nearest rank) 1.000 m');
    expect(a).toContain('95th percentile of |difference| 3.000 m (nearest rank).');
    expect(a).toContain('NMAD (about the nearest-rank median) 0.000 m');
    expect(a).toMatch(/NMAD is zero even though the residuals vary\.$/);
    expect(pooled(split.map((z) => -z))).toMatch(/median \(nearest rank\) -3\.000 m.*NMAD is zero even though the residuals vary\.$/);
    expect(pooled(Array(20).fill(0.0004))).toContain('mean 0.000 m (95 % interval 0.000 to 0.000), median (nearest rank) 0.000 m,');
    const constant = pooled(Array(20).fill(-0.25));
    expect(constant).toContain('median (nearest rank) 0.250 m');
    expect(constant).not.toContain('NMAD is zero');
  });

  it('names the unit only for metres and the two feet', () => {
    expect([unitSymbol(1), unitSymbol(0.3048), unitSymbol(1200 / 3937), unitSymbol(null), unitSymbol(0.5)]).toEqual(['m', 'ft', 'US ft', null, null]);
  });
});

/** Cell (5, 5) is measured at 0 m and cell (15, 5) interpolated at 1 m. */
const mixed: CheckpointGrid = { z: new Float32Array([0, 1, 2, 3]), coverage: new Uint8Array([2, 1, 2, 2]), cols: 2, rows: 2, cellSizeM: 10, originH1: 0, originH2: 0 };
/** `onMeasured` checkpoints at ±0.1 m on the measured cell and `onInterpolated` at +2 m on the interpolated one. */
function mixedRows(onMeasured: number, onInterpolated: number): CheckpointRow[] {
  const rows: CheckpointRow[] = [];
  for (let k = 0; k < onMeasured; k++) rows.push(row(`m${k}`, 5, 5, k % 2 ? 0.1 : -0.1));
  for (let k = 0; k < onInterpolated; k++) rows.push(row(`i${k}`, 15, 5, -1));
  return rows;
}
const linesFor = (rows: CheckpointRow[], tolerance: number | null): string[] => {
  const samples = sampleCheckpoints(mixed, { x: 0, y: 0, z: 0 }, rows, tolerance);
  return checkpointSummaryLines(summariseCheckpoints(samples, tolerance, 'unknown'), tolerance, 'm');
};
const CAVEAT = 'Cells are interpolated where the scan has no ground returns, so checkpoints on measured cells and on interpolated cells sit on different ground. The gap between the two figures is not a measure of interpolation error.';

describe('checkpoint result lines over measured cells only', () => {
  it('adds the measured-cell figure and its own within-tolerance count beside the pooled figure', () => {
    const lines = linesFor(mixedRows(24, 4), 0.15);
    expect(lines.slice(2, 4)).toEqual([
      'Of those with a height, 4 are on interpolated cells.',
      'Within ±0.15 m: 24 of the 28 independent checkpoints on the terrain.',
    ]);
    expect(lines[4]).toMatch(/^Terrain minus survey over 28 checkpoints: RMSE 0\.762 m, mean 0\.286 m/);
    expect(lines[5]).toMatch(/^Terrain minus survey over the 24 checkpoints on measured cells only: RMSE 0\.100 m, mean 0\.000 m/);
    expect(lines[5]).toContain('median (nearest rank)');
    expect(lines[5]).toContain('95th percentile of |difference| 0.100 m (nearest rank).');
    expect(lines.slice(6)).toEqual([
      'Within ±0.15 m on measured cells: 24 of the 24 independent checkpoints with a height on measured cells.',
      CAVEAT,
    ]);
  });

  it('gives no measured-cell figure under the minimum count while the pooled figure stands', () => {
    const lines = linesFor(mixedRows(18, 4), null);
    expect(lines[3]).toMatch(/^Terrain minus survey over 22 checkpoints: RMSE/);
    expect(lines.slice(4)).toEqual([
      'No figure over measured cells only: 18 independent checkpoints with a height on measured cells, fewer than 20.',
      CAVEAT,
    ]);
  });

  it('gives no measured-cell figure when no checkpoint is on a measured cell', () => {
    const rows: CheckpointRow[] = [];
    for (let k = 0; k < 20; k++) rows.push(row(`i${k}`, 15, 5, k % 2 ? 0.9 : 1.1));
    expect(linesFor(rows, null).slice(4)).toEqual([
      'No figure over measured cells only: there are no independent checkpoints with a height on measured cells.',
      CAVEAT,
    ]);
  });

  it('shows no measured-cell line when every checkpoint is on a measured cell', () => {
    const lines = linesFor(mixedRows(24, 0), 0.15);
    expect(lines.some((l) => l.includes('measured cells'))).toBe(false);
    expect(lines).not.toContain(CAVEAT);
  });

  it.each([
    ['repeats on interpolated cells only', [row('x', 15, 5, 0), row('x', 15, 5, 0)], 'No accuracy figure: checkpoint IDs repeat (x).'],
    ['is also listed as control on an interpolated cell', [row('x', 15, 5, 0), { ...row('x', 15, 5, 0), usage: 'control', usageText: 'control' }],
      'No accuracy figure: an independent checkpoint ID is also listed as control, registration, parameter tuning or manual correction (x).'],
  ] as Array<[string, CheckpointRow[], string]>)('shows only the pooled refusal when an independent ID %s', (_case, extra, refusal) => {
    const lines = linesFor([...mixedRows(22, 0), ...extra], null);
    expect(lines.at(-1)).toBe(refusal);
    expect(lines.some((l) => l.includes('measured cells only'))).toBe(false);
  });
});

describe('the tolerance share when independence is in doubt', () => {
  const LEAD = 'No accuracy figure and no share within the tolerance: ';
  const x = row('x', 5, 5, 0);
  it.each([
    ['repeats', [x, x], `${LEAD}checkpoint IDs repeat (x).`],
    ['is also control', [x, { ...x, usage: 'control', usageText: 'control' }],
      `${LEAD}an independent checkpoint ID is also listed as control, registration, parameter tuning or manual correction (x).`],
    ['is also on a line with an unreadable usage', [x, { ...x, usage: null, usageText: 'mystery' }],
      `${LEAD}a line with an independent checkpoint ID states a usage that cannot be read (x).`],
  ] as Array<[string, CheckpointRow[], string]>)('gives the reason and no share when an ID %s', (_case, extra, last) => {
    const lines = linesFor([...mixedRows(22, 0), ...extra], 0.15);
    expect(lines.at(-1)).toBe(last);
    expect(lines.some((l) => l.startsWith('Within'))).toBe(false);
  });

  it('keeps the share when the figure is refused for its count', () => {
    expect(linesFor(mixedRows(3, 0), 0.15).slice(-2)).toEqual([
      'Within ±0.15 m: 3 of the 3 independent checkpoints on the terrain.',
      'No accuracy figure: 3 independent checkpoints with a height, fewer than 20.',
    ]);
  });
});

describe('checkpoint refusal lines', () => {
  const REASONS: CheckpointRefusalReason[] = [
    'leakage', 'unknown-usage', 'insufficient', 'no-valid-residuals', 'invalid-min-sample',
    'invalid-ci-z', 'invalid-reference-sigma', 'invalid-uncertainty-combination', 'duplicate-id',
  ];
  it('gives each refusal reason its own text', () => {
    const base = summariseCheckpoints([], null, 'unknown');
    const texts = REASONS.map((reason) =>
      checkpointSummaryLines({ ...base, returned: 3, accuracy: { status: 'refused', reason, detail: 'DETAIL', offendingIds: ['x'] } }, null, 'm').at(-1)!);
    expect(new Set(texts).size).toBe(REASONS.length);
    for (const t of texts) {
      expect(t).toMatch(/^No accuracy figure: /);
      expect(t).not.toContain('DETAIL');
    }
    expect(texts[REASONS.indexOf('insufficient')]).toBe('No accuracy figure: 3 independent checkpoints with a height, fewer than 20.');
    expect(texts[REASONS.indexOf('no-valid-residuals')]).toBe('No accuracy figure: there are no independent checkpoints with a height.');
    expect(texts[REASONS.indexOf('unknown-usage')]).toBe('No accuracy figure: a line with an independent checkpoint ID states a usage that cannot be read (x).');
  });
});

describe('the declared count and the share', () => {
  const gap: CheckpointGrid = { ...mixed, z: new Float32Array([0, 1, NaN, 3]), coverage: new Uint8Array([2, 1, 0, 2]) };
  const over = (rows: CheckpointRow[], tolerance: number | null): string[] => {
    const samples = sampleCheckpoints(gap, { x: 0, y: 0, z: 0 }, rows, tolerance);
    return checkpointSummaryLines(summariseCheckpoints(samples, tolerance, 'unknown'), tolerance, 'm');
  };
  const missing = row('gap', 5, 15, 0);

  it('gives the figure and no share when only a checkpoint with no height is disputed', () => {
    const lines = over([...mixedRows(20, 0), missing, { ...missing, usage: 'control', usageText: 'control' }], 0.15);
    expect(lines[1]).toBe('Checkpoints declared independent on the terrain: 21. With a height: 20. Over a cell with no height: 1.');
    expect(lines[2]).toBe('No share within the tolerance: an independent checkpoint ID is also listed as control, registration, parameter tuning or manual correction (gap).');
    expect(lines[3]).toMatch(/^Terrain minus survey over 20 checkpoints: RMSE 0\.100 m/);
    expect(lines.some((l) => l.startsWith('Within'))).toBe(false);
  });

  it('leaves out the measured-cell share with it', () => {
    const lines = over([...mixedRows(24, 2), missing, missing], 0.15);
    expect(lines.some((l) => l.startsWith('Terrain minus survey over the 24 checkpoints on measured cells only'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Within'))).toBe(false);
  });

  it('gives both reasons when the two differ', () => {
    const x = row('x', 5, 5, 0);
    const lines = over([...mixedRows(20, 0), x, x, missing, { ...missing, usage: null, usageText: 'mystery' }], 0.15);
    expect(lines.slice(2)).toEqual([
      'No share within the tolerance: a line with an independent checkpoint ID states a usage that cannot be read (gap).',
      'No accuracy figure: checkpoint IDs repeat (x).',
    ]);
  });

  it('gives no share of zero checkpoints', () => {
    expect(over([], 0.15).some((l) => l.startsWith('Within'))).toBe(false);
  });

  it('says how many count as within only through the rounding of the heights', () => {
    const rows = [row('p', 5, 5, 99.85)];
    const samples = sampleCheckpoints(mixed, { x: 0, y: 0, z: 100 }, rows, 0.15);
    expect(checkpointSummaryLines(summariseCheckpoints(samples, 0.15, 'unknown'), 0.15, 'm')[2])
      .toBe('Within ±0.15 m: 1 of the 1 independent checkpoints on the terrain. 1 of these is past the tolerance only by the rounding of the heights and counts as within it.');
  });
});
