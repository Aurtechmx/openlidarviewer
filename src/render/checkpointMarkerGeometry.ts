/**
 * checkpointMarkerGeometry.ts: pure buffers for checkpoints drawn over the
 * terrain they were compared with, and the pick that finds one under a screen
 * position.
 *
 * Coordinates are moved to the scene in double precision (world minus the
 * terrain's world origin) before they are stored as floats. The terrain grid
 * is already in the scene's frame, so a cell is drawn from the column and row
 * the comparison returned, without placing the checkpoint again.
 *
 * - Height returned: a marker at the survey point, a square at the terrain
 *   height on the same X and Y, the segment between the two, and the outline
 *   of the cell at the terrain height.
 * - No height: a ring at the survey point and nothing else.
 * - Outside or not read: nothing.
 *
 * Pure: no DOM, no three.js.
 */
import { sideOf } from '../validation/checkpointReview';
import type { CheckpointSample } from '../validation/checkpointTerrain';

/** Where the terrain grid lies in the scene. */
export interface CheckpointMarkerFrame {
  readonly worldOrigin: { readonly x: number; readonly y: number; readonly z: number };
  readonly originH1: number;
  readonly originH2: number;
  readonly cellSizeM: number;
}

/** Marker shapes, so the sign of a difference is not shown by colour alone. */
export const MARKER_SHAPE = { level: 0, above: 1, below: 2, missing: 3, terrain: 4, selected: 5 } as const;

type Rgb = readonly [number, number, number];
/** Linear RGB: orange above, blue below, white level, grey for no height, pale yellow for the terrain. */
export const MARKER_COLOUR: Readonly<Record<keyof typeof MARKER_SHAPE, Rgb>> = {
  level: [1, 1, 1],
  above: [0.79, 0.35, 0],
  below: [0.09, 0.46, 0.81],
  missing: [0.6, 0.6, 0.6],
  terrain: [0.95, 0.88, 0.5],
  selected: [0.96, 0.9, 0.05],
};

export interface CheckpointMarkerBuffers {
  /** Checkpoints drawn. */
  readonly checkpoints: number;
  /** x, y, z of each marker in the scene. */
  readonly points: Float32Array;
  /** r, g, b and shape of each marker. */
  readonly styles: Float32Array;
  /** The row index each marker stands for: its picking ID. */
  readonly pickIds: Uint32Array;
  /** Per checkpoint with a height: four cell corners, the survey point, the terrain point. */
  readonly lineVerts: Float32Array;
  /** Pairs into `lineVerts`: the four cell sides, then the vertical segment. */
  readonly lineIndex: Uint32Array;
}

const SEGMENTS = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5] as const;

/** Buffers for `rows` of `samples`, at most 176 bytes a checkpoint. The terrain squares come first, so survey markers draw over them. */
export function buildCheckpointMarkers(samples: readonly CheckpointSample[], rows: ArrayLike<number>, frame: CheckpointMarkerFrame): CheckpointMarkerBuffers {
  const { worldOrigin: o, originH1, originH2, cellSizeM: cell } = frame;
  let returned = 0;
  let missing = 0;
  for (let k = 0; k < rows.length; k++) {
    const { status } = samples[rows[k]!]!;
    if (status === 'returned') returned++;
    else if (status === 'nodata') missing++;
  }
  const markers = 2 * returned + missing;
  const points = new Float32Array(markers * 3);
  const styles = new Float32Array(markers * 4);
  const pickIds = new Uint32Array(markers);
  const lineVerts = new Float32Array(returned * 18);
  const lineIndex = new Uint32Array(returned * SEGMENTS.length);
  const mark = (at: number, row: number, x: number, y: number, z: number, kind: keyof typeof MARKER_SHAPE): void => {
    points.set([x, y, z], at * 3);
    styles.set([...MARKER_COLOUR[kind], MARKER_SHAPE[kind]], at * 4);
    pickIds[at] = row;
  };
  let h = 0;
  let survey = returned;
  for (let k = 0; k < rows.length; k++) {
    const row = rows[k]!;
    const s = samples[row]!;
    if (s.status !== 'returned' && s.status !== 'nodata') continue;
    const x = s.row.x - o.x;
    const y = s.row.y - o.y;
    const z = s.row.z - o.z;
    if (s.status === 'nodata') {
      mark(survey++, row, x, y, z, 'missing');
      continue;
    }
    const top = s.terrainZ! - o.z;
    mark(h, row, x, y, top, 'terrain');
    mark(survey++, row, x, y, z, sideOf(s, o.z));
    const x0 = originH1 + s.col! * cell;
    const y0 = originH2 + s.gridRow! * cell;
    const x1 = originH1 + (s.col! + 1) * cell;
    const y1 = originH2 + (s.gridRow! + 1) * cell;
    lineVerts.set([x0, y0, top, x1, y0, top, x1, y1, top, x0, y1, top, x, y, z, x, y, top], h * 18);
    for (let j = 0; j < SEGMENTS.length; j++) lineIndex[h * SEGMENTS.length + j] = h * 6 + SEGMENTS[j]!;
    h++;
  }
  return { checkpoints: returned + missing, points, styles, pickIds, lineVerts, lineIndex };
}

/** Markers this close to the nearest one, in CSS pixels, are offered with it. */
const TOGETHER_PX = 3;

export interface CheckpointPickView {
  /** Projection times view, column major. */
  readonly matrix: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}

/** a × b for column-major 4 × 4 matrices. */
export function multiplyMatrices(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}

/** Where a scene point is drawn, in CSS pixels from the canvas corner, or null when it is behind the camera. */
export function projectPoint(v: CheckpointPickView, x: number, y: number, z: number): [number, number] | null {
  const m = v.matrix;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  if (!(w > 0)) return null;
  return [
    ((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w * 0.5 + 0.5) * v.width,
    (0.5 - (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w * 0.5) * v.height,
  ];
}

/**
 * The rows whose markers lie under (x, y): the nearest marker in view within
 * `radius`, and every one within a few pixels of the same distance, in file
 * order. Empty when none is that near.
 */
export function pickCheckpoints(b: Pick<CheckpointMarkerBuffers, 'points' | 'pickIds'>, v: CheckpointPickView, x: number, y: number, radius: number): number[] {
  const near: Array<[row: number, distance: number]> = [];
  let best = radius;
  for (let i = 0; i < b.pickIds.length; i++) {
    const p = projectPoint(v, b.points[i * 3]!, b.points[i * 3 + 1]!, b.points[i * 3 + 2]!);
    if (!p || p[0] < 0 || p[1] < 0 || p[0] > v.width || p[1] > v.height) continue;
    const d = Math.hypot(p[0] - x, p[1] - y);
    if (d > radius || d > best + TOGETHER_PX) continue;
    if (d < best) best = d;
    near.push([b.pickIds[i]!, d]);
  }
  return [...new Set(near.filter(([, d]) => d <= best + TOGETHER_PX).map(([row]) => row))].sort((p, q) => p - q);
}
