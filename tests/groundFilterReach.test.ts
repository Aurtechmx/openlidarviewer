/** How far the ground filter reads, and the margins sized from it. */
import { describe, expect, it } from 'vitest';
import { classifyGroundSmrf, DEFAULT_MAX_WINDOW_CELLS, type GroundFilterParams } from '../src/terrain/ground/groundFilter';
import { openingLadderReachCells, SLOPE_TOLERANCE_REACH_CELLS } from '../src/terrain/ground/groundReach';
import {
  AREA_MARGIN_CELLS, areaMarginCells, areaReachCells, VOID_FILL_REACH_CELLS,
} from '../src/terrain/ground/areaReport';
import { COMPARISON_MARGIN_CELLS, COMPARISON_WINDOW_CELLS } from '../src/terrain/ground/groundComparisonGrid';
import { comparisonFilterParams } from '../src/terrain/ground/groundMethodComparison';
import { resolveGroundFilterParams } from '../src/terrain/contour/analyseContours';
import { GEODESIC_FILL_RADIUS_CELLS } from '../src/terrain/ground/geodesicFill';
import { IDW_FILL_RADIUS_CELLS } from '../src/terrain/ground/idwFill';
import { DESPIKE_RADIUS_CELLS } from '../src/terrain/ground/despike';
import { LIVE_COVERAGE_RADIUS_CELLS, LIVE_DESPIKE } from '../src/terrain/ground/surfaceFromRaster';

const SIZE = 81;
const PIPELINE: GroundFilterParams = {
  cellSizeM: 1, maxWindowCells: DEFAULT_MAX_WINDOW_CELLS, slope: 0.2, elevationThresholdM: 0.5, maxElevationThresholdM: 2.5,
  gridExtent: { minH1: 0, minH2: 0, maxH1: SIZE - 0.5, maxH2: SIZE - 0.5 },
};

/** One return at each cell centre of a SIZE x SIZE grid. */
function run(height: (c: number, r: number) => number, over: Partial<GroundFilterParams> = {}) {
  const points = [];
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) points.push({ x: c + 0.5, y: r + 0.5, z: height(c, r) });
  return classifyGroundSmrf(points, { ...PIPELINE, ...over });
}

function lcg(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Rolling ground with buildings, walls and pits laid at random. */
function scene(seed: number): (c: number, r: number) => number {
  const rand = lcg(seed);
  const a = rand() * 0.3, b = rand() * 0.3, k = 0.05 + rand() * 0.2;
  const blocks = Array.from({ length: 40 }, () => {
    const c0 = Math.floor(rand() * SIZE), r0 = Math.floor(rand() * SIZE);
    const w = 1 + Math.floor(rand() * 30), h = 1 + Math.floor(rand() * 30);
    const dz = rand() < 0.35 ? -(1 + rand() * 15) : rand() * 25;
    return { c0, r0, c1: c0 + w, r1: r0 + h, dz };
  });
  return (c, r) => {
    // Noise from the cell alone, so a height does not depend on which cells were asked for first.
    const noise = lcg(1 + ((c * 7919 + r * 104729 + seed * 31) % 2147483646))();
    let z = 3 * Math.sin(k * c) * Math.cos(k * r) + a * c + b * r + (noise - 0.5) * 0.3;
    for (const q of blocks) if (c >= q.c0 && c < q.c1 && r >= q.r0 && r < q.r1) z += q.dz;
    return z;
  };
}

/** Cells of the centre block whose results are compared. */
const LO = 32, HI = 48;
const beyond = (c: number, r: number, cells: number): boolean =>
  Math.max(LO - c, c - HI, 0) > cells || Math.max(LO - r, r - HI, 0) > cells;

/**
 * What the ladder decides in the block. Under 'object-mask' that is the object
 * mask: its refill takes the nearest unmarked cell, however far, so its
 * heights and labels are not bounded by the ladder.
 */
function block(res: ReturnType<typeof run>, mode: 'cut-surface' | 'object-mask'): number[][] {
  const surface: number[] = [];
  const ground: number[] = [];
  const objects: number[] = [];
  for (let r = LO; r <= HI; r++) for (let c = LO; c <= HI; c++) {
    surface.push(res.groundSurface[r * SIZE + c]!);
    ground.push(res.isGround[r * SIZE + c]!);
    objects.push(res.objectCells[r * SIZE + c]!);
  }
  return mode === 'cut-surface' ? [surface, ground, objects] : [objects];
}

describe('the window ladder reads 2 x the largest window and no further', () => {
  const reach = openingLadderReachCells(DEFAULT_MAX_WINDOW_CELLS);

  it('is 16 cells at the pipeline window', () => {
    expect(reach).toBe(16);
  });

  it.each([
    ['cut-surface', 'square'], ['cut-surface', 'diamond'], ['object-mask', 'square'], ['object-mask', 'diamond'],
  ] as const)('%s with a %s element: buildings and pits past the reach change nothing the ladder decides inside it', (openingMode, structuringElement) => {
    for (let seed = 1; seed <= 6; seed++) {
      const near = scene(seed);
      const far = scene(seed + 1000);
      const base = run(near, { openingMode, structuringElement });
      const swapped = run((c, r) => (beyond(c, r, reach) ? far(c, r) : near(c, r)), { openingMode, structuringElement });
      // Every return still has a cell, so no empty-cell fill takes part.
      expect(block(swapped, openingMode)).toEqual(block(base, openingMode));
    }
  });

  it('a change exactly at the reach can change a cell', () => {
    // Rows alike, so the square windows act along the row. A 3 m bank exactly
    // one opening (17 cells) wide survives every radius; take its far cell
    // away and the cell 16 columns back is cut at radius 8.
    const bank = (far: boolean) => (c: number): number => (c >= 40 && c <= (far ? 56 : 55) ? 3 : 0);
    const wide = run((c) => bank(true)(c));
    const narrow = run((c) => bank(false)(c));
    const at = 40 * SIZE + 40;
    expect(wide.isGround[at]).toBe(1);
    expect(narrow.isGround[at]).toBe(0);
    expect(56 - 40).toBe(reach);
  });
});

describe('margins sized from the reach', () => {
  it('the area margin covers the ladder, the slope, the despike and the void fill, round a square', () => {
    expect(VOID_FILL_REACH_CELLS).toBe(Math.max(2 * GEODESIC_FILL_RADIUS_CELLS, IDW_FILL_RADIUS_CELLS));
    expect(VOID_FILL_REACH_CELLS).toBeGreaterThanOrEqual(2 * LIVE_COVERAGE_RADIUS_CELLS);
    expect(areaReachCells(DEFAULT_MAX_WINDOW_CELLS)).toBe(
      openingLadderReachCells(DEFAULT_MAX_WINDOW_CELLS) + SLOPE_TOLERANCE_REACH_CELLS + DESPIKE_RADIUS_CELLS + VOID_FILL_REACH_CELLS,
    );
    expect(AREA_MARGIN_CELLS).toBe(areaMarginCells(DEFAULT_MAX_WINDOW_CELLS));
    expect(AREA_MARGIN_CELLS).toBeGreaterThanOrEqual(Math.SQRT2 * (areaReachCells(DEFAULT_MAX_WINDOW_CELLS) + 1));
    expect(AREA_MARGIN_CELLS).toBe(97);
    // A wider window is a wider margin.
    expect(areaMarginCells(12)).toBeGreaterThan(AREA_MARGIN_CELLS);
  });

  it('the live despike keeps the default neighbourhood the reach counts', () => {
    expect((LIVE_DESPIKE as { radius?: number }).radius ?? DESPIKE_RADIUS_CELLS).toBe(DESPIKE_RADIUS_CELLS);
  });

  it('an area run filters at the pipeline window with the cut-surface rule', () => {
    const p = resolveGroundFilterParams({ cellSizeM: 0.25, horizontalUnitToMetres: 1, verticalUnitToMetres: 1 }, 'z');
    expect(p.maxWindowCells).toBe(DEFAULT_MAX_WINDOW_CELLS);
    expect(p.openingMode).toBeUndefined();
  });

  it('the comparison margin covers the ladder and one cell for binning, with no slope-scaled tolerance to read further', () => {
    expect(COMPARISON_WINDOW_CELLS).toBe(DEFAULT_MAX_WINDOW_CELLS);
    expect(COMPARISON_MARGIN_CELLS).toBeGreaterThanOrEqual(openingLadderReachCells(COMPARISON_WINDOW_CELLS) + 1);
    // Kept at the value the comparison has always read, so its grid and results do not move.
    expect(COMPARISON_MARGIN_CELLS).toBe(73);
    const p = comparisonFilterParams({ cellSize: 0.5, horizontalUnitToMetres: 1, verticalUnitToMetres: 1 });
    expect(p.scalingFactorM ?? 0).toBe(0);
  });
});
