/**
 * depressionStorage.test.ts: terrain storage to spill per depression.
 *
 * Storage is the sum over a depression's cells of (spill level minus original
 * height), times the cell area, with the vertical unit in metres. The spill
 * level is the epsilon-free one Priority-Flood records, so the tiny rise that
 * gives a filled flat a direction never counts as water.
 *
 *   a 100 m2 flat floor under a 1 m rim holds 100 m3
 *   two separate hollows get their own totals, and the order is unchanged
 *   rectangular cells and vertical feet convert
 *   the totals add up to the grid-wide fill-depth sum
 *   raw mode and unresolved units leave it empty, with the reason
 */
import { describe, expect, it } from 'vitest';

import { depressionInventory } from '../src/simulation/flowPulse/depressionInventory';
import { filledCells, priorityFlood } from '../src/simulation/flowPulse/priorityFlood';
import type { FlowGrid } from '../src/simulation/flowPulse/flowTypes';

const FT = 0.3048;

function gridOf(rows: readonly (readonly number[])[], sx = 1, sy = 1): FlowGrid {
  const h = rows.length;
  const w = rows[0]!.length;
  const z = new Float32Array(w * h);
  const valid = new Uint8Array(w * h).fill(1);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) z[r * w + c] = rows[r]![c]!;
  return { z, valid, cols: w, rows: h, cellMetresX: sx, cellMetresY: sy };
}

/** A 12 x 12 grid: a 10 x 10 floor at 0 inside a rim at 1, one rim cell notched to 1 as the spill. */
function basin(): FlowGrid {
  const rows: number[][] = [];
  for (let r = 0; r < 12; r++) {
    const row: number[] = [];
    for (let c = 0; c < 12; c++) row.push(r === 0 || c === 0 || r === 11 || c === 11 ? 1 : 0);
    rows.push(row);
  }
  return gridOf(rows);
}

function run(grid: FlowGrid, areaResolved = true, verticalToMetres: number | null = 1) {
  const conditioned = priorityFlood(grid);
  const filled = filledCells(grid, conditioned);
  return { conditioned, inv: depressionInventory(grid, conditioned, filled, areaResolved, verticalToMetres) };
}

describe('terrain storage to spill', () => {
  it('holds 100 m3 in a 100 m2 flat floor under a 1 m rim', () => {
    const { inv } = run(basin());
    expect(inv.depressions).toHaveLength(1);
    const [d] = inv.depressions;
    expect(d!.cells).toBe(100);
    expect(d!.storageM3).toBeCloseTo(100, 9);
    expect(d!.storageWithheld).toBeNull();
  });

  it('gives two separate hollows their own totals and keeps the size order', () => {
    // Left hollow: 2 x 2 floor 1 m deep. Right hollow: 1 x 1 floor 3 m deep.
    // The rim is at 4: the left floor at 3 holds 1 m, the right pit at 1 holds 3 m.
    const grid = gridOf([
      [4, 4, 4, 4, 4, 4, 4],
      [4, 3, 3, 4, 4, 4, 4],
      [4, 3, 3, 4, 4, 1, 4],
      [4, 4, 4, 4, 4, 4, 4],
    ]);
    const { inv } = run(grid);
    expect(inv.depressions.map((d) => d.cells)).toEqual([4, 1]);
    expect(inv.depressions[0]!.storageM3).toBeCloseTo(4, 9);
    expect(inv.depressions[1]!.storageM3).toBeCloseTo(3, 9);
  });

  it('converts rectangular cells and vertical feet to cubic metres', () => {
    const rows = [
      [2, 2, 2],
      [2, 0, 2],
      [2, 2, 2],
    ];
    const { inv } = run(gridOf(rows, 2, 0.5), true, FT);
    // One cell of 2 m x 0.5 m, 2 ft deep.
    expect(inv.depressions[0]!.storageM3).toBeCloseTo(1 * 2 * FT, 12);
  });

  it('adds up to the grid-wide fill-depth sum times the cell area', () => {
    const grid = gridOf([
      [5, 5, 5, 5, 5, 5, 5, 5],
      [5, 2, 3, 5, 5, 1, 5, 5],
      [5, 3, 2, 5, 5, 5, 4, 5],
      [5, 5, 5, 5, 5, 5, 5, 5],
    ], 1.5, 2);
    const { conditioned, inv } = run(grid);
    const total = inv.depressions.reduce((a, d) => a + (d.storageM3 ?? 0), 0);
    expect(total).toBeCloseTo(conditioned.fillDepthSum * 1.5 * 2, 9);
  });

  it('is empty in raw mode, with the reason', () => {
    const grid = basin();
    const inv = depressionInventory(grid, null, null, true, 1);
    for (const d of inv.depressions) {
      expect(d.storageM3).toBeNull();
      expect(d.storageWithheld).toBe('raw');
    }
  });

  it('is empty when the vertical unit is not known in metres', () => {
    const { inv } = run(basin(), true, null);
    expect(inv.depressions[0]!.storageM3).toBeNull();
    expect(inv.depressions[0]!.storageWithheld).toBe('vertical-unresolved');
  });

  it('is empty when the horizontal scale is not resolved', () => {
    const { inv } = run(basin(), false, 1);
    expect(inv.depressions[0]!.storageM3).toBeNull();
    expect(inv.depressions[0]!.storageWithheld).toBe('horizontal-unresolved');
  });

  it('defaults to an unknown vertical unit when the caller passes none', () => {
    const grid = basin();
    const conditioned = priorityFlood(grid);
    const inv = depressionInventory(grid, conditioned, filledCells(grid, conditioned), true);
    expect(inv.depressions[0]!.storageM3).toBeNull();
    expect(inv.depressions[0]!.storageWithheld).toBe('vertical-unresolved');
  });
});
