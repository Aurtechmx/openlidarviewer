/**
 * section.ts: proposes a profile line through a group of terrain cells or
 * across a height step.
 *
 * Pure: no DOM, no three.js.
 */
import type { InspectionGroup } from './attentionGroups';
import type { StepRun } from './stepPreview';

/** A [column, row], south row first. */
export type Cell = readonly [number, number];

export interface Section {
  readonly from: Cell;
  readonly to: Cell;
}

interface GridSize {
  readonly cols: number;
  readonly rows: number;
}

/** Cells the section runs past the group on each side. */
const MARGIN_CELLS = 2;

const clip = (v: number, size: number): number => Math.min(size - 1, Math.max(0, v));

export const cellAt = (index: number, cols: number): Cell => [index % cols, Math.floor(index / cols)];

function across(direction: 'east' | 'north', [col, row]: Cell, from: number, to: number, grid: GridSize): Section {
  const size = direction === 'east' ? grid.cols : grid.rows;
  const a = clip(from - MARGIN_CELLS, size);
  const b = clip(to + MARGIN_CELLS, size);
  return direction === 'east' ? { from: [a, row], to: [b, row] } : { from: [col, a], to: [col, b] };
}

/** Through the group's focus cell across the shorter side of its bounds; east to west when the sides are equal. */
export function groupSection(group: Pick<InspectionGroup, 'bounds' | 'focus'>, grid: GridSize): Section {
  const [c0, r0, c1, r1] = group.bounds;
  const focus = cellAt(group.focus, grid.cols);
  return c1 - c0 <= r1 - r0 ? across('east', focus, c0, c1, grid) : across('north', focus, r0, r1, grid);
}

/** The cell on the lower side of the break, at the middle of the run. */
export function stepCell(run: StepRun): Cell {
  const middle = Math.floor((run.from + run.to) / 2);
  return run.axis === 'east' ? [run.at, middle] : [middle, run.at];
}

/** Across the break at the middle of the run, along the height change. */
export const stepSection = (run: StepRun, grid: GridSize): Section => across(run.axis, stepCell(run), run.at, run.at + 1, grid);

/** Why no profile can be drawn between these cells, or null. */
export function sectionProblem({ from, to }: Section, grid: GridSize): string | null {
  const inside = ([col, row]: Cell): boolean => Number.isInteger(col) && Number.isInteger(row) && col >= 0 && row >= 0 && col < grid.cols && row < grid.rows;
  if (!inside(from) || !inside(to)) return `Columns run from 0 to ${grid.cols - 1} and rows from 0 to ${grid.rows - 1}.`;
  return from[0] === to[0] && from[1] === to[1] ? 'The two ends are the same cell.' : null;
}
