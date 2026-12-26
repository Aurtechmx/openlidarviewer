/**
 * copcBoxEstimate.ts: how many points of a COPC file a box keeps, judged from
 * the node list alone. No point is read.
 *
 * A node inside the box keeps all of its points, so their sum is a certain
 * lower bound. A node the box cuts counts by the share of its ground area, and
 * of its height when the box cuts that too, that lies in the box, as if its
 * points were spread evenly. A header can state a wrong data range, so a box
 * is called empty by the octree cells alone, and a range that leaves the box
 * empty is not used for the share.
 */
import type { StreamingNodeRecord } from './copcTypes';

/** A box in the coordinates of the file: minimum then maximum. */
export interface WorldBox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface BoxPointEstimate {
  /** Points of every node the box reaches: the most the box can keep. */
  readonly candidates: number;
  /** Points of the nodes wholly inside the box: the fewest it keeps. */
  readonly certain: number;
  /** Points kept when each node's points are spread evenly over it. */
  readonly expected: number;
}

/** `extent` is the file's own data range, which can be far smaller than the octree cells. */
export function estimateBoxPoints(nodes: Iterable<StreamingNodeRecord>, box: WorldBox, extent: WorldBox): BoxPointEstimate {
  let candidates = 0;
  let certain = 0;
  let expected = 0;
  let byCell = 0;
  for (const node of nodes) {
    // A node whose cell only touches the box may still hold a point on its face.
    if (node.pointCount <= 0 || !touches(node, box)) continue;
    candidates += node.pointCount;
    const share = shareInside(node, box, extent);
    if (share >= 1) certain += node.pointCount;
    expected += node.pointCount * share;
    byCell += node.pointCount * shareInside(node, box, null);
  }
  return { candidates, certain, expected: Math.round(expected > 0 ? expected : byCell) };
}

/** The share of a node that lies in the box: of its cell cut to `extent`, or of the whole cell. */
function shareInside(node: StreamingNodeRecord, box: WorldBox, extent: WorldBox | null): number {
  let share = 1;
  for (let a = 0; a < 3; a++) {
    const lo = Math.max(node.bounds[a]!, extent?.min[a] ?? -Infinity);
    const hi = Math.min(node.bounds[a + 3]!, extent?.max[a] ?? Infinity);
    const from = Math.max(lo, box.min[a]!);
    const to = Math.min(hi, box.max[a]!);
    if (to < from) return 0;
    if (hi > lo) share *= (to - from) / (hi - lo);
  }
  return share;
}

function touches(node: StreamingNodeRecord, box: WorldBox): boolean {
  return [0, 1, 2].every((a) => Math.max(node.bounds[a]!, box.min[a]!) <= Math.min(node.bounds[a + 3]!, box.max[a]!));
}
