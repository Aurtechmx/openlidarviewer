/**
 * levels.ts: where one storey of a scanned interior ends and the next begins.
 *
 * `spaceMetrics` finds the floors from the height histogram. This module finds
 * the height to cut at between two of them, so a clip box can hold one level.
 */

/** One detected level. Heights are along the up axis, in metres, or in file units when the unit is unknown. */
export interface SpaceLevel {
  readonly floorM: number;
  /** Lower and upper limits; null at the bottom and the top of the scan. */
  readonly lowM: number | null;
  readonly highM: number | null;
}

/** Half the height searched around a detected floor, so slabs and ceiling voids up to a metre fit. */
const REACH_M = 1;
const BIN_M = 0.02;
/** Two surfaces closer than this are read as one. */
const MIN_GAP_M = 0.08;
/** Kept on each side of a surface that both levels share. */
const SHARED_M = 0.1;

interface Boundary { readonly floor: number; readonly lowerTop: number; readonly upperBottom: number }

/**
 * The boundary near `level`. With the ceiling below and the floor above both
 * scanned, the cut lies between them. With one surface, both levels keep it.
 */
function boundaryAt(heights: ArrayLike<number>, level: number): Boundary {
  const from = level - REACH_M;
  const bins = Math.round((2 * REACH_M) / BIN_M);
  const raw = new Float64Array(bins);
  for (let i = 0; i < heights.length; i++) {
    const b = Math.floor((heights[i] - from) / BIN_M);
    if (b >= 0 && b < bins) raw[b]++;
  }
  const count = raw.map((c, i) => (raw[i - 1] ?? 0) + c + (raw[i + 1] ?? 0));
  const at = (bin: number): number => from + (bin + 0.5) * BIN_M;
  let main = 0;
  for (let i = 1; i < bins; i++) if (count[i] > count[main]) main = i;

  const gap = Math.round(MIN_GAP_M / BIN_M);
  let other = -1;
  let valley = 0;
  for (let i = 0; i < bins; i++) {
    if (Math.abs(i - main) < gap || count[i] < 0.25 * count[main]) continue;
    if (other >= 0 && count[i] <= count[other]) continue;
    const lo = Math.min(i, main);
    const hi = Math.max(i, main);
    let least = Infinity;
    for (let j = lo + 1; j < hi; j++) least = Math.min(least, count[j]);
    if (least > 0.5 * count[i]) continue;
    // The middle of the emptiest bins, so a cut stays clear of both surfaces.
    let sum = 0;
    let n = 0;
    for (let j = lo + 1; j < hi; j++) if (count[j] === least) { sum += j; n++; }
    other = i;
    valley = at(sum / n);
  }
  if (other < 0) return { floor: at(main), lowerTop: at(main) + SHARED_M, upperBottom: at(main) - SHARED_M };
  return { floor: at(Math.max(main, other)), lowerTop: valley, upperBottom: valley };
}

/** The levels over `floors` (ascending, in metres), or an empty list for fewer than two. */
export function levelRanges(heights: ArrayLike<number>, floors: readonly number[]): SpaceLevel[] {
  if (floors.length < 2) return [];
  const cuts = floors.slice(1).map((f) => boundaryAt(heights, f));
  return floors.map((f, i) => ({
    floorM: i === 0 ? f : cuts[i - 1].floor,
    lowM: i === 0 ? null : cuts[i - 1].upperBottom,
    highM: cuts[i]?.lowerTop ?? null,
  }));
}
