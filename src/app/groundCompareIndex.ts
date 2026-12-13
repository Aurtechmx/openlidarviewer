/**
 * groundCompareIndex.ts: the project-frame bounds of each run of consecutive
 * points in an open scan, so a ground comparison reads the runs that can reach
 * its corridor instead of the whole scan.
 *
 * Built on the first comparison of a scan and kept while the scan is open. It
 * is rebuilt when the point count or the placed position of a probe point
 * changes, so a scan moved to another place is never read through old bounds.
 */
import { boundsMayIntersectCorridor } from '../render/measure/profileSectionExtract';

import type { ProfileFrame } from '../render/measure/profileGeometry';

/** Points per block. */
export const INDEX_BLOCK_POINTS = 2048;

type Read = (index: number, out: Float64Array) => boolean;

interface BlockIndex {
  readonly placement: string;
  /** min x, y, z then max x, y, z per block; min above max for a block with no finite point. */
  readonly boxes: Float64Array;
}

const held = new WeakMap<object, BlockIndex>();

/** Positions that move with the scan's placement. */
function placementOf(read: Read, n: number): string {
  const p = new Float64Array(3);
  return [n, ...[0, n >> 1, n - 1].flatMap((i) => (n > 0 && read(i, p) ? Array.from(p) : []))].join(',');
}

/** The scan's block bounds, built if needed; null when `pause` answers false. */
async function indexOf(scan: object, n: number, read: Read, pause: () => Promise<boolean>): Promise<BlockIndex | null> {
  const placement = placementOf(read, n);
  const known = held.get(scan);
  if (known?.placement === placement) return known;
  const boxes = new Float64Array(Math.ceil(n / INDEX_BLOCK_POINTS) * 6);
  const p = new Float64Array(3);
  for (let b = 0; b * 6 < boxes.length; b++) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    const end = Math.min(n, (b + 1) * INDEX_BLOCK_POINTS);
    for (let i = b * INDEX_BLOCK_POINTS; i < end; i++) {
      if (!read(i, p)) continue;
      const x = p[0]!, y = p[1]!, z = p[2]!;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    boxes.set([x0, y0, z0, x1, y1, z1], b * 6);
    if (!(await pause())) return null;
  }
  const index = { placement, boxes };
  held.set(scan, index);
  return index;
}

interface BlockQuery {
  /** What the bounds are kept under. */
  readonly scan: object;
  readonly pointCount: number;
  readonly read: Read;
  /** Yield when due; false stops. Called once per block. */
  readonly pause: () => Promise<boolean>;
}

/** The blocks that can hold a point within `reach` of the line, in file order; null when stopped. */
export async function corridorBlocks(
  q: BlockQuery, frame: ProfileFrame, reach: number,
): Promise<Array<{ readonly start: number; readonly end: number }> | null> {
  const index = await indexOf(q.scan, q.pointCount, q.read, q.pause);
  if (!index) return null;
  const { boxes } = index;
  const out: Array<{ start: number; end: number }> = [];
  // Room for the corner arithmetic, which rounds apart from the per-point test.
  const band = reach * (1 + 1e-9) + 1e-6;
  for (let b = 0; b * 6 < boxes.length; b++) {
    const k = b * 6;
    if (boxes[k]! > boxes[k + 3]!) continue;
    const min = [boxes[k]!, boxes[k + 1]!, boxes[k + 2]!] as const;
    const max = [boxes[k + 3]!, boxes[k + 4]!, boxes[k + 5]!] as const;
    if (!boundsMayIntersectCorridor(frame, band, { min, max })) continue;
    out.push({ start: b * INDEX_BLOCK_POINTS, end: Math.min(q.pointCount, (b + 1) * INDEX_BLOCK_POINTS) });
  }
  return out;
}
