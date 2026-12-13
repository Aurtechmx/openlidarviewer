/**
 * groundReach.ts
 *
 * How far from a cell the ground filter reads, in cells, so a run over part
 * of a scan can read enough around it to classify that part as a run over
 * the whole scan would. Dependency-free, so the main thread can hold it.
 */

/** The largest opening radius the pipeline runs, in cells, unless a caller overrides it. */
export const DEFAULT_MAX_WINDOW_CELLS = 8;

/**
 * Cells from a cell to the farthest cell that can change its opened height,
 * for the window ladder of radii 1 to `maxWindowCells`, in either opening mode.
 *
 * One opening of radius b (an erosion, then a dilation, by a flat square or
 * diamond of radius b) reads 2b cells out. The cut-surface rule carries one
 * work surface through the ladder, which looks as though the reads add up,
 * radius on radius, to 2 x (1 + 2 + ... + max). They do not. A cell the
 * ladder writes down is set to its opened height, and every other cell keeps a
 * height at or above it. Opening by radius r >= b gives the same result for
 * any surface that lies between a surface and its radius-b opening, because a
 * radius-r opening of the radius-b opening is the radius-r opening itself.
 * So each radius opens the original surface, as far as the opened heights go,
 * and a cell's result depends on the original surface within 2 x max cells
 * of it. The 'object-mask' rule opens the original surface by construction.
 * tests/groundFilterReach.test.ts checks both the bound and that it is reached.
 *
 * Not covered by any reach: the nearest-cell fill of cells that hold no
 * return, before the ladder, and the 'object-mask' refill after it. Both take
 * the nearest cell with data, however far.
 */
export function openingLadderReachCells(maxWindowCells: number): number {
  return 2 * Math.max(1, Math.floor(maxWindowCells));
}

/**
 * Cells the point test reads around a cell: with a slope-scaled tolerance
 * (`scalingFactorM` above 0) it takes the slope from the four neighbours of
 * the opened surface. Without one it reads the cell alone.
 */
export const SLOPE_TOLERANCE_REACH_CELLS = 1;
