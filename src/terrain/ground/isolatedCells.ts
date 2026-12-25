/**
 * isolatedCells.ts: single measured cells far above or below their eight
 * measured neighbours, by the spike test of the ground core. It lists the cells
 * and changes no height.
 *
 * Pure: no DOM, no three.js.
 */
import { findSpikes } from './despike';

export interface IsolatedCell {
  readonly cell: number;
  /** Cell height minus the median of its eight neighbours, in metres. */
  readonly offsetM: number;
}

/** Neighbours in a ring of one cell; a cell with fewer measured ones is not judged. */
const FULL_RING = 8;

/** `measured` is 1 on the cells to use. `floorM` is the smallest offset listed, in metres. */
export function isolatedCells(
  z: Float32Array,
  measured: Uint8Array,
  cols: number,
  rows: number,
  { floorM, verticalUnitToMetres }: { readonly floorM: number; readonly verticalUnitToMetres: number },
): IsolatedCell[] {
  const spikes = findSpikes(z, measured, cols, rows, {
    radius: 1, minNeighbours: FULL_RING, madThreshold: 5, minDeviationM: floorM, verticalUnitToMetres,
  });
  const cells: IsolatedCell[] = [];
  for (let i = 0; i < spikes.length; i++) {
    if (spikes[i] !== 1) continue;
    const ring = [i - cols - 1, i - cols, i - cols + 1, i - 1, i + 1, i + cols - 1, i + cols, i + cols + 1].map((j) => z[j]!).sort((p, q) => p - q);
    cells.push({ cell: i, offsetM: (z[i]! - (ring[3]! + ring[4]!) / 2) * verticalUnitToMetres });
  }
  return cells;
}
