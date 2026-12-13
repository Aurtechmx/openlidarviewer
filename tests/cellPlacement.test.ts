/**
 * cellPlacement.test.ts — one rule places a routed cell for the Lab, the
 * export package and the drainage sheet.
 */
import { describe, expect, it } from 'vitest';
import { cellPlacement } from '../src/simulation/flowPulse/cellPlacement';

describe('cell placement', () => {
  it('adds the world origin and the raster offset to the cell centre', () => {
    const p = cellPlacement({ x: 1000, y: 2000 }, { originH1: 10, originH2: 20, cellSize: 2 }, 9, 9);
    expect(p.placed).toBe(true);
    expect([p.ox, p.oy, p.cellX, p.cellY]).toEqual([1010, 2020, 2, 2]);
    expect(p.place(3, 1)).toEqual([1017, 2023]);
  });

  it('stays in local metres from (0, 0) without both the origin and the frame', () => {
    for (const p of [
      cellPlacement(null, { originH1: 10, originH2: 20, cellSize: 2 }, 1.5, 2.5),
      cellPlacement({ x: 1000, y: 2000 }, null, 1.5, 2.5),
    ]) {
      expect(p.placed).toBe(false);
      expect(p.place(0, 0)).toEqual([0.75, 1.25]);
    }
  });
});
