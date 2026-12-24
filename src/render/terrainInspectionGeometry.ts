/**
 * terrainInspectionGeometry.ts: the scene buffers of one inspected group of
 * terrain cells or one height step.
 *
 * A cell (col, row) is centred at `[originH1 + (col + 0.5) × cellSizeM,
 * originH2 + (row + 0.5) × cellSizeM, z]` in the Z-up frame the terrain was
 * gathered in, row 0 to the south. {@link inspectionFrame} takes that into the
 * scene with the same axis pair and object position as the contours, so both lie
 * on one surface. Heights are the grid's own; nothing is lifted.
 *
 * Pure: no DOM, no three.js.
 */
import { LEVEL_COLOR } from '../terrain/inspection/levelMap';
import type { StepRun } from '../terrain/inspection/stepPreview';
import type { OverlayVerticalAxis } from '../terrain/contour/contourOverlayGeometry';
import { overlayBufferParamsFor, overlayScenePosition } from './contourOverlayPlacement';

export interface InspectedGrid {
  readonly z: ArrayLike<number>;
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  readonly originH1: number;
  readonly originH2: number;
}

type ScenePoint = readonly [number, number, number];
/** Scene position of a place on the grid; whole numbers are cell centres. */
export type InspectionFrame = (col: number, row: number, height: number) => ScenePoint;

/** `renderOrigin` is the offset the contours are drawn with; the terrain of the project frame has none. */
export function inspectionFrame(
  grid: InspectedGrid,
  upAxis: OverlayVerticalAxis,
  renderOrigin: ScenePoint | null = null,
): InspectionFrame {
  const { verticalAxis, negateNorthing } = overlayBufferParamsFor(upAxis);
  const [x, y, z] = overlayScenePosition(renderOrigin);
  return (col, row, height) => {
    const east = grid.originH1 + (col + 0.5) * grid.cellSizeM;
    const north = (grid.originH2 + (row + 0.5) * grid.cellSizeM) * (negateNorthing ? -1 : 1);
    return verticalAxis === 'y' ? [x + east, y + height, z + north] : [x + east, y + north, z + height];
  };
}

/** Fill colour of level 1, 2 and 3 as in the panel's map, 0 to 1. */
const LEVEL_FILL = LEVEL_COLOR.map((c) => c.map((v) => v / 255));

/**
 * Survey position of a scene point, in the axes the scan was stored in, as a
 * picked annotation records it. `origin` is the Z-up world origin of the
 * terrain, added once.
 */
export function surveyPosition([x, y, z]: ScenePoint, origin: { readonly x: number; readonly y: number; readonly z: number }, upAxis: OverlayVerticalAxis): ScenePoint {
  const { verticalAxis, negateNorthing } = overlayBufferParamsFor(upAxis);
  const north = negateNorthing ? -origin.y : origin.y;
  return verticalAxis === 'y' ? [x + origin.x, y + origin.z, z + north] : [x + origin.x, y + north, z + origin.z];
}

/** Cells filled at most. A larger group is drawn as the rectangle around it. */
export const FILLED_CELLS_MAX = 250_000;

export interface InspectionBuffers {
  /** Two triangles per cell. */
  readonly fill: { readonly verts: Float32Array; readonly colors: Float32Array };
  /** Two ends per line. */
  readonly lines: Float32Array;
}

const CORNERS = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const;
/** The neighbour across each side of a cell, and the two ends of that side. */
const SIDES = [
  [0, -1, -0.5, -0.5, 0.5, -0.5],
  [1, 0, 0.5, -0.5, 0.5, 0.5],
  [0, 1, 0.5, 0.5, -0.5, 0.5],
  [-1, 0, -0.5, 0.5, -0.5, -0.5],
] as const;

const NO_FILL = { verts: new Float32Array(0), colors: new Float32Array(0) };

/** A cross over one cell. */
function crossOver(at: InspectionFrame, col: number, row: number, height: number): number[] {
  return [...at(col - 0.5, row - 0.5, height), ...at(col + 0.5, row + 0.5, height), ...at(col - 0.5, row + 0.5, height), ...at(col + 0.5, row - 0.5, height)];
}

export interface DrawnGroup {
  /** Its value in `labels`. */
  readonly label: number;
  readonly bounds: readonly [number, number, number, number];
  readonly cells: number;
  /** Index of the cell the cross marks. */
  readonly focus: number;
}

/** The group's cells coloured by level, its outline, and a cross on its selected cell. */
export function groupBuffers(grid: InspectedGrid, labels: ArrayLike<number>, level: ArrayLike<number>, group: DrawnGroup, at: InspectionFrame): InspectionBuffers {
  const { cols, rows, z } = grid;
  const [c0, r0, c1, r1] = group.bounds;
  const focusCol = group.focus % cols;
  const cross = crossOver(at, focusCol, (group.focus - focusCol) / cols, z[group.focus]!);
  if (group.cells > FILLED_CELLS_MAX) {
    const h = z[group.focus]!;
    const corners = [at(c0 - 0.5, r0 - 0.5, h), at(c1 + 0.5, r0 - 0.5, h), at(c1 + 0.5, r1 + 0.5, h), at(c0 - 0.5, r1 + 0.5, h)];
    return { fill: NO_FILL, lines: Float32Array.from([...corners.flatMap((p, k) => [...p, ...corners[(k + 1) % 4]!]), ...cross]) };
  }
  const verts = new Float32Array(group.cells * CORNERS.length * 3);
  const colors = new Float32Array(verts.length);
  const lines: number[] = [];
  let o = 0;
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const i = row * cols + col;
      if (labels[i] !== group.label) continue;
      const color = LEVEL_FILL[level[i]! - 1]!;
      for (const [dc, dr] of CORNERS) {
        verts.set(at(col + dc, row + dr, z[i]!), o);
        colors.set(color, o);
        o += 3;
      }
      for (const [dc, dr, ac, ar, bc, br] of SIDES) {
        const c = col + dc;
        const r = row + dr;
        if (c >= 0 && r >= 0 && c < cols && r < rows && labels[r * cols + c] === group.label) continue;
        lines.push(...at(col + ac, row + ar, z[i]!), ...at(col + bc, row + br, z[i]!));
      }
    }
  }
  for (const v of cross) lines.push(v);
  return { fill: { verts, colors }, lines: Float32Array.from(lines) };
}

/** Both sides of the break along the run, at the height of the cells on each side. */
export function stepBuffers(grid: InspectedGrid, run: StepRun, at: InspectionFrame): InspectionBuffers {
  const lines: number[] = [];
  for (let k = run.from; k <= run.to; k++) {
    const [col, row, up] = run.axis === 'east' ? [run.at, k, 1] : [k, run.at, grid.cols];
    const near = row * grid.cols + col;
    const ends = run.axis === 'east' ? [[run.at + 0.5, k - 0.5], [run.at + 0.5, k + 0.5]] : [[k - 0.5, run.at + 0.5], [k + 0.5, run.at + 0.5]];
    for (const i of [near, near + up]) lines.push(...ends.flatMap(([c, r]) => at(c!, r!, grid.z[i]!)));
  }
  return { fill: NO_FILL, lines: Float32Array.from(lines) };
}

/** A cross over a single high or low cell. */
export function cellBuffers(grid: InspectedGrid, cell: number, at: InspectionFrame): InspectionBuffers {
  const col = cell % grid.cols;
  return { fill: NO_FILL, lines: Float32Array.from(crossOver(at, col, (cell - col) / grid.cols, grid.z[cell]!)) };
}

/** Scene box around the cells of `bounds` that hold a height, for framing the view. */
export function cellsBox(grid: InspectedGrid, bounds: readonly [number, number, number, number], at: InspectionFrame): { readonly min: ScenePoint; readonly max: ScenePoint } | null {
  const [c0, r0, c1, r1] = bounds;
  let low = Infinity;
  let high = -Infinity;
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const h = grid.z[row * grid.cols + col]!;
      if (!Number.isFinite(h)) continue;
      if (h < low) low = h;
      if (h > high) high = h;
    }
  }
  if (low > high) return null;
  const a = at(c0 - 0.5, r0 - 0.5, low);
  const b = at(c1 + 0.5, r1 + 0.5, high);
  const pick = (f: (p: number, q: number) => number): ScenePoint => [f(a[0], b[0]), f(a[1], b[1]), f(a[2], b[2])];
  return { min: pick(Math.min), max: pick(Math.max) };
}
