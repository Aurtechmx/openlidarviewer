/**
 * terrainAccessAStar.test.ts: §12.8 — deterministic search that never crosses
 * a blocked cell, plus TA-1 (flat plane), TA-4 (step barrier) and TA-5 (a
 * point-like path exists, a width-aware one does not).
 */
import { describe, expect, it } from 'vitest';

import { aStarTerrain } from '../src/simulation/terrainAccess/aStarTerrain';
import {
  DEFAULT_COST_WEIGHTS, applyWidthClearance, nodeEligibility, prepareTerrainAccessFeatures,
} from '../src/simulation/terrainAccess/traversabilityCost';
import type { TerrainAccessGrid, TerrainAccessProfile } from '../src/simulation/terrainAccess/terrainAccessTypes';
import { gridOf, PERMISSIVE } from './helpers/terrainAccessFixtures';

/** Build eligibility + features for a grid/profile in one call, for brevity. */
function setup(grid: TerrainAccessGrid, profile: TerrainAccessProfile) {
  const features = prepareTerrainAccessFeatures(grid, profile);
  const eligibility = applyWidthClearance(grid, nodeEligibility(grid, features, profile), profile);
  return { features, eligibility };
}

describe('TA-1: flat plane', () => {
  it('finds a near-straight route with a reasonable cost close to the Euclidean distance', () => {
    const rowsData: number[][] = Array.from({ length: 9 }, () => Array(9).fill(0));
    const grid = gridOf(rowsData);
    const { features, eligibility } = setup(grid, PERMISSIVE);
    const start = 0;
    const end = 8 * 9 + 8;
    const result = aStarTerrain(grid, features, eligibility, PERMISSIVE, start, end, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('FOUND');
    const euclidean = Math.hypot(8, 8);
    expect(result.cost as number).toBeCloseTo(euclidean, 1);
    // A near-straight route uses close to the minimum number of 8-connected
    // steps (8 diagonal steps between opposite corners of a 9×9 grid).
    expect(result.path.length).toBeLessThanOrEqual(9);
  });
});

describe('refusal-adjacent outcomes', () => {
  it('START_BLOCKED when the start cell has no elevation', () => {
    const grid = gridOf([[null, 0, 0]]);
    const { features, eligibility } = setup(grid, PERMISSIVE);
    const result = aStarTerrain(grid, features, eligibility, PERMISSIVE, 0, 2, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('START_BLOCKED');
    expect(result.path).toEqual([]);
  });

  it('END_BLOCKED when the end cell has no elevation', () => {
    const grid = gridOf([[0, 0, null]]);
    const { features, eligibility } = setup(grid, PERMISSIVE);
    const result = aStarTerrain(grid, features, eligibility, PERMISSIVE, 0, 2, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('END_BLOCKED');
  });

  it('NO_ROUTE when start and end are geometrically disconnected', () => {
    const grid = gridOf([
      [0, null, 0],
      [null, null, null],
      [0, null, 0],
    ]);
    const { features, eligibility } = setup(grid, PERMISSIVE);
    const result = aStarTerrain(grid, features, eligibility, PERMISSIVE, 0, 8, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('NO_ROUTE');
  });
});

describe('TA-4: step barrier', () => {
  it('a one-cell discontinuity above the declared max step blocks passage', () => {
    // A 1×3 corridor with a 1 m step between cells 1 and 2.
    const grid = gridOf([[0, 0, 1]]);
    const profile = { ...PERMISSIVE, maxStepHeight: 0.2 };
    const { features, eligibility } = setup(grid, profile);
    const result = aStarTerrain(grid, features, eligibility, profile, 0, 2, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('NO_ROUTE');
  });

  it('the same corridor is passable once the step is within the limit', () => {
    const grid = gridOf([[0, 0, 0.1]]);
    const profile = { ...PERMISSIVE, maxStepHeight: 0.2 };
    const { features, eligibility } = setup(grid, profile);
    const result = aStarTerrain(grid, features, eligibility, profile, 0, 2, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('FOUND');
  });
});

describe('TA-5: gap narrower than vehicle width', () => {
  // Two wall segments at column 1, rows 0 and 2, leaving exactly one open
  // cell between them: (row 1, col 1) — the pinch point a wide vehicle
  // cannot clear.
  //   . X . .
  //   . . . .   (row 1, col 1 is the only way through column 1)
  //   . X . .
  const allowed = new Uint8Array([
    1, 0, 1, 1,
    1, 1, 1, 1,
    1, 0, 1, 1,
  ]);
  const pinch = 1 * 4 + 1;

  it('a point-like (zero-width) path exists through the gap', () => {
    const grid = gridOf(Array.from({ length: 3 }, () => Array(4).fill(0)), { allowed });
    const profile = { ...PERMISSIVE, vehicleWidth: 0 };
    const { features, eligibility } = setup(grid, profile);
    const result = aStarTerrain(grid, features, eligibility, profile, 0, 3, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('FOUND');
    expect(result.path).toContain(pinch); // the route has to cross column 1 through the one open cell
  });

  it('a width-aware path does not exist once the vehicle cannot clear the gap', () => {
    const grid = gridOf(Array.from({ length: 3 }, () => Array(4).fill(0)), { allowed });
    const profile = { ...PERMISSIVE, vehicleWidth: 2.5 }; // half-width 1.25 m > the 1 m clearance
    const { features, eligibility } = setup(grid, profile);
    const result = aStarTerrain(grid, features, eligibility, profile, 0, 3, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).not.toBe('FOUND');
  });
});

describe('never crosses a blocked cell', () => {
  it('no cell in a FOUND path is a cell nodeEligibility blocked', () => {
    const grid = gridOf([
      [0, 0, 0, 0, 0],
      [0, null, null, null, 0],
      [0, 0, 0, 0, 0],
    ]);
    const { features, eligibility } = setup(grid, PERMISSIVE);
    const result = aStarTerrain(grid, features, eligibility, PERMISSIVE, 0, 4, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('FOUND');
    for (const cell of result.path) expect(eligibility.blocked[cell]).toBe(0);
  });

  it('adversarial: forcing a straight line through a blocked cell finds no route rather than tunnelling', () => {
    // A wall spans the entire width except it is IMPASSABLE (no gap at all).
    const grid = gridOf([
      [0, 0, 0],
      [null, null, null],
      [0, 0, 0],
    ]);
    const { features, eligibility } = setup(grid, PERMISSIVE);
    const result = aStarTerrain(grid, features, eligibility, PERMISSIVE, 1, 7, DEFAULT_COST_WEIGHTS);
    expect(result.outcome).toBe('NO_ROUTE');
    expect(result.path).toEqual([]);
  });
});

describe('determinism', () => {
  it('repeated searches over the same inputs return byte-identical paths', () => {
    const rowsData: number[][] = Array.from({ length: 6 }, (_, r) => Array.from({ length: 6 }, (_, c) => (r + c) % 3));
    const grid = gridOf(rowsData);
    const { features, eligibility } = setup(grid, PERMISSIVE);
    const a = aStarTerrain(grid, features, eligibility, PERMISSIVE, 0, 35, DEFAULT_COST_WEIGHTS);
    const b = aStarTerrain(grid, features, eligibility, PERMISSIVE, 0, 35, DEFAULT_COST_WEIGHTS);
    expect(a.path).toEqual(b.path);
    expect(a.cost).toEqual(b.cost);
  });

  it('a fully symmetric cost surface still yields one reproducible route via the documented tie-break', () => {
    const grid = gridOf(Array.from({ length: 5 }, () => Array(5).fill(0))); // perfectly flat: every route costs the same
    const { features, eligibility } = setup(grid, PERMISSIVE);
    const paths = Array.from({ length: 5 }, () =>
      aStarTerrain(grid, features, eligibility, PERMISSIVE, 0, 24, DEFAULT_COST_WEIGHTS).path);
    for (const p of paths) expect(p).toEqual(paths[0]);
  });
});

describe('flat grids with random obstacles', () => {
  const COLS = 13;
  const ROWS = 9;

  /**
   * Least cost from the first cell to the last by Dijkstra over an unsorted
   * list. On flat ground a move costs its length, and a diagonal needs both of
   * its corner cells open. Null when the last cell cannot be reached.
   */
  function dijkstra(open: readonly boolean[], dx: number, dy: number): number | null {
    const cost = open.map((_, i) => (i === 0 ? 0 : Infinity));
    const done = open.map(() => false);
    for (;;) {
      let at = -1;
      for (let i = 0; i < cost.length; i++) if (!done[i] && cost[i] < (at < 0 ? Infinity : cost[at])) at = i;
      if (at < 0) return null;
      if (at === cost.length - 1) return cost[at];
      done[at] = true;
      const c = at % COLS;
      const r = (at - c) / COLS;
      for (let y = Math.max(0, r - 1); y <= Math.min(ROWS - 1, r + 1); y++) {
        for (let x = Math.max(0, c - 1); x <= Math.min(COLS - 1, c + 1); x++) {
          if (!open[y * COLS + x] || !open[y * COLS + c] || !open[r * COLS + x]) continue;
          const via = cost[at] + Math.hypot((x - c) * dx, (y - r) * dy);
          if (via < cost[y * COLS + x]) cost[y * COLS + x] = via;
        }
      }
    }
  }

  it('finds the least cost, or no route, on 48 grids with square and oblong cells', () => {
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let reached = 0;
    let closed = 0;
    for (let k = 0; k < 48; k++) {
      const [dx, dy] = ([[1, 1], [0.5, 2], [3, 1.25]] as const)[k % 3];
      const open = Array.from({ length: COLS * ROWS }, (_, i) => i === 0 || i === COLS * ROWS - 1 || random() > 0.3);
      const grid = gridOf(Array.from({ length: ROWS }, () => Array<number>(COLS).fill(0)), {
        allowed: Uint8Array.from(open, Number), cellMetresX: dx, cellMetresY: dy,
      });
      const { features, eligibility } = setup(grid, PERMISSIVE);
      const got = aStarTerrain(grid, features, eligibility, PERMISSIVE, 0, COLS * ROWS - 1, DEFAULT_COST_WEIGHTS);
      const want = dijkstra(open, dx, dy);
      if (want === null) {
        closed++;
        expect(got.outcome, `grid ${k}`).toBe('NO_ROUTE');
      } else {
        reached++;
        expect(got.outcome, `grid ${k}`).toBe('FOUND');
        expect(got.cost as number, `grid ${k}`).toBeCloseTo(want, 9);
      }
    }
    // Both answers have to occur for the comparison to say anything.
    expect(reached).toBeGreaterThan(8);
    expect(closed).toBeGreaterThan(8);
  });
});
