/**
 * checkpointFixture.ts: a 21 × 1 grid of 1 m cells at height 99 whose last
 * cell has no height, with one independent checkpoint per cell, v0 to v20, at
 * the height of the grid.
 */
import type { CheckpointGrid } from '../../src/validation/checkpointTerrain';
import type { CheckpointRow } from '../../src/validation/checkpointCsv';

export const FIXTURE_ORIGIN = { x: 0, y: 0, z: 0 };

export function fixtureGrid(): CheckpointGrid {
  const z = new Float32Array(21).fill(99);
  z[20] = NaN;
  const coverage = new Uint8Array(21).fill(2);
  coverage[20] = 0;
  return { z, coverage, cols: 21, rows: 1, cellSizeM: 1, originH1: 0, originH2: 0 };
}

export function checkpointRow(id: string, x: number, z = 99, over: Partial<CheckpointRow> = {}): CheckpointRow {
  return { line: 2, id, x, y: 0.5, z, usage: 'independent', usageText: 'independent', stratum: null, sigma: null, problem: null, ...over };
}

/** v0 to v20 in cell order, on file lines 2 to 22. */
export function fixtureRows(): CheckpointRow[] {
  return Array.from({ length: 21 }, (_, i) => checkpointRow(`v${i}`, i + 0.5, 99, { line: i + 2 }));
}
