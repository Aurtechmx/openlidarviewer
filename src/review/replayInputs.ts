/**
 * replayInputs.ts: the point files a review package carries so its area
 * terrain can be computed again without the scan.
 *
 * Positions are little-endian float32 x, y and height, relative to the
 * receipt's origin; classes and inside flags are one byte each, in the same
 * order. The order matters: the receipt's digests are over these bytes.
 *
 * Pure: no DOM, no I/O.
 */
import { DEFAULT_SOFT_MAX_CPU_BYTES } from '../terrain/quality/gridBudget';
import { REPLAY_ROW_BYTES } from './replayEntry';

/** An area's points: positions, classes, and 1 for a point inside the area or 0 for one in the margin. */
export interface ReplayPoints {
  readonly xyz: Float32Array;
  readonly classification: Uint8Array;
  readonly inside: Uint8Array;
}

/** Bytes of the three point files together. */
export const replayBytes = (rows: number): number => rows * (REPLAY_ROW_BYTES.xyz + REPLAY_ROW_BYTES.classes + REPLAY_ROW_BYTES.inside);

export function encodeReplayXyz(xyz: Float32Array): Uint8Array {
  const out = new Uint8Array(xyz.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < xyz.length; i++) view.setFloat32(i * 4, xyz[i]!, true);
  return out;
}

/** The points of three checked files, or what is wrong with them. */
export function decodeReplayPoints(rows: number, files: { readonly xyz: Uint8Array; readonly classes: Uint8Array; readonly inside: Uint8Array }): ReplayPoints | { readonly problem: string } {
  const sizes = [['positions', files.xyz, REPLAY_ROW_BYTES.xyz], ['classes', files.classes, REPLAY_ROW_BYTES.classes], ['inside flags', files.inside, REPLAY_ROW_BYTES.inside]] as const;
  for (const [what, bytes, each] of sizes) if (bytes.length !== rows * each) return { problem: `the ${what} are not those of ${rows} points` };
  const view = new DataView(files.xyz.buffer, files.xyz.byteOffset, files.xyz.byteLength);
  const xyz = new Float32Array(rows * 3);
  for (let i = 0; i < xyz.length; i++) {
    const v = view.getFloat32(i * 4, true);
    if (!Number.isFinite(v)) return { problem: `point ${Math.floor(i / 3) + 1} has a coordinate that is not a finite number` };
    xyz[i] = v;
  }
  const bad = files.inside.findIndex((v) => v > 1);
  if (bad >= 0) return { problem: `point ${bad + 1} has an inside flag that is neither 0 nor 1` };
  return { xyz, classification: files.classes, inside: files.inside };
}

/** The reported grid, and the margin cells laid round it while the terrain is built. */
export interface ReplayGrid {
  readonly cols: number;
  readonly rows: number;
  readonly margin: number;
}

/** Working memory per point and per cell of the working grid, bytes: an estimate, over the process memory measured on runs of 0.5 and 2 million points. */
const POINT_WORK_BYTES = 700;
const CELL_WORK_BYTES = 200;

/** Most working memory a recompute may ask for. */
export const REPLAY_MEMORY_LIMIT = 3 * DEFAULT_SOFT_MAX_CPU_BYTES;

/** About how much memory computing the terrain again takes, bytes. */
export function replayMemoryBytes(points: number, grid: ReplayGrid): number {
  return points * POINT_WORK_BYTES + (grid.cols + 2 * grid.margin) * (grid.rows + 2 * grid.margin) * CELL_WORK_BYTES;
}
