/**
 * stableGroundEdges.test.ts: a box whose edges lie on cell centres includes
 * those cells at any projected origin. The centre of cell c is
 * origin + (c + 0.5) * cell, computed forward, as the grid represents it.
 */
import { describe, expect, test } from 'vitest';
import { stableGroundCheck, STABLE_GROUND_MIN_CELLS } from '../src/terrain/change/stableGround';
import type { EpochComparison } from '../src/terrain/change/compareDtms';

function comparison(width: number, height: number, cellSizeM: number, diff: (c: number, r: number) => number): EpochComparison {
  const d = new Float32Array(width * height);
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) d[r * width + c] = diff(c, r);
  return {
    frameIncompatible: false, horizontalUnitUnknown: false, gridMisaligned: false, coregistered: true,
    levelOfDetectionM: 0.1,
    result: { diff: d, width, height, cellSizeM },
  } as unknown as EpochComparison;
}

const centre = (origin: number, c: number, cell: number): number => origin + (c + 0.5) * cell;

describe('stable-ground cells on the box edges', () => {
  const origins: [number, number][] = [[0, 0], [500000, 4000000], [548949.05, 4118075.29], [-71234.5, 6543210.25]];
  const cells = [0.05, 0.2, 0.25, 1 / 3, 2.67];
  for (const [ox, oy] of origins) {
    for (const cell of cells) {
      test(`origin ${ox}, ${oy}, cell ${cell}: every cell whose centre is on an edge is included`, () => {
        const w = 8, h = 8;
        const cmp = comparison(w, h, cell, () => 0);
        const area = { minX: centre(ox, 0, cell), maxX: centre(ox, w - 1, cell), minY: centre(oy, 0, cell), maxY: centre(oy, h - 1, cell) };
        const out = stableGroundCheck(cmp, { originH1: ox, originH2: oy }, area);
        expect(out.status).toBe('figures');
        expect(out.status === 'figures' ? out.cells : -1).toBe(w * h);
      });
    }
  }

  test('translating the easting does not change the median or the level-of-detection verdict', () => {
    // Half the cells at zero change, half at +12.5 cm, split by column.
    const run = (ox: number) => {
      const cmp = comparison(8, 8, 0.05, (c) => (c < 4 ? 0 : 0.125));
      const area = { minX: centre(ox, 0, 0.05), maxX: centre(ox, 7, 0.05), minY: centre(4000000, 0, 0.05), maxY: centre(4000000, 7, 0.05) };
      return stableGroundCheck(cmp, { originH1: ox, originH2: 4000000 }, area);
    };
    const a = run(0), b = run(500000);
    expect(a).toMatchObject({ status: 'figures', cells: 64 });
    expect(b).toMatchObject({ status: 'figures', cells: 64 });
    if (a.status === 'figures' && b.status === 'figures') {
      expect(b.medianM).toBeCloseTo(a.medianM, 9);
      expect(b.beyondLevelOfDetection).toBe(a.beyondLevelOfDetection);
    }
  });

  test('a box one micrometre inside an edge leaves that edge row and column out', () => {
    const cmp = comparison(8, 8, 0.2, () => 0);
    const ox = 500000, oy = 4000000;
    const area = { minX: centre(ox, 0, 0.2) + 1e-6, maxX: centre(ox, 7, 0.2), minY: centre(oy, 0, 0.2), maxY: centre(oy, 7, 0.2) - 1e-6 };
    const out = stableGroundCheck(cmp, { originH1: ox, originH2: oy }, area);
    expect(out.status === 'figures' || out.status === 'too-few' ? out.cells : -1).toBe(7 * 7);
    expect(STABLE_GROUND_MIN_CELLS).toBe(30);
  });
});
