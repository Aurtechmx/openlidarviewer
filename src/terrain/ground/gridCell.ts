/**
 * gridCell.ts
 *
 * The one rule every fixed grid uses to place a point in a cell. A point within
 * {@link GRID_EDGE_EPS_CELLS} of an edge is on the grid: a point on the far edge
 * belongs to the last cell, a point on the near edge to the first. A point
 * further out is outside the grid and is not moved onto its border.
 */

/** Tolerance at the grid's edges, in cells. */
export const GRID_EDGE_EPS_CELLS = 1e-6;

/**
 * True when a position `f`, in cells from the grid origin along one axis, lies
 * on a grid of `n` cells along that axis (edges included, within tolerance).
 */
export function onGridSpan(f: number, n: number): boolean {
  return f >= -GRID_EDGE_EPS_CELLS && f <= n + GRID_EDGE_EPS_CELLS;
}

/**
 * The cell index along one axis for a position `f` in cells from the grid
 * origin, on a grid of `n` cells; -1 when the position is outside the grid.
 */
export function gridCellIndex(f: number, n: number): number {
  if (!onGridSpan(f, n)) return -1;
  const i = Math.floor(f);
  if (i < 0) return 0;
  return i >= n ? n - 1 : i;
}
