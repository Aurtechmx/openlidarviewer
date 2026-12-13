/**
 * groundComparisonGrid.ts: the grid of the ground comparison, settled before
 * the returns are gathered. It imports only groundReach, which imports nothing,
 * so the main thread can hold it.
 */
import { DEFAULT_MAX_WINDOW_CELLS } from './groundReach';

/** SMRF maximum window, cells. The pipeline's own default, pinned by a test. */
export const COMPARISON_WINDOW_CELLS = DEFAULT_MAX_WINDOW_CELLS;

/**
 * How far beyond the line the comparison reads returns, in cells: 8 x 9 + 1.
 * The filter at the line reads no further than the window ladder (see
 * `openingLadderReachCells`, 16 cells here) and one more cell, because the
 * grid is laid from the returns and the line can fall anywhere in its cell.
 * The comparison sets no slope-scaled tolerance and fills no voids. The wider
 * box is kept because the grid's origin comes from the returns gathered, so a
 * narrower box would move the cells and change the comparison for a line.
 */
export const COMPARISON_MARGIN_CELLS = COMPARISON_WINDOW_CELLS * (COMPARISON_WINDOW_CELLS + 1) + 1;

/** Cell sizes tried, metres, finest first. */
const COMPARISON_CELLS_M: readonly number[] = [0.5, 1, 2, 5];

/** Returns per cell the chosen cell should hold on average. */
const COMPARISON_RETURNS_PER_CELL = 4;

/** The finest cell holding enough returns on average at this density. Reads no labels. */
export function comparisonCellMetres(returnsPerSquareMetre: number): number {
  const d = Number.isFinite(returnsPerSquareMetre) && returnsPerSquareMetre > 0 ? returnsPerSquareMetre : 0;
  return COMPARISON_CELLS_M.find((c) => d * c * c >= COMPARISON_RETURNS_PER_CELL) ?? COMPARISON_CELLS_M.at(-1)!;
}
