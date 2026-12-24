/**
 * planEdgeIndex.ts: the tests of planRing.ts over a few of the ring's edges.
 *
 * `ringSelects` reads every edge for every point. For a ring of many vertices
 * and many points that passes {@link EDGE_TEST_CEILING}, so the plan is cut into
 * cells and each cell keeps the edges that can change the answer inside it, or
 * the answer itself where no edge can. The arithmetic for an edge is the one
 * `ringSelects` uses, so the answer is the same for every point.
 *
 * An edge is left out only when it lies farther from the cell than the
 * tolerance and does not cross the level of any point in it on its right. The
 * margin kept for rounding is `SLACK` of the ring's extent, thousands of times
 * the rounding of the arithmetic.
 *
 * Pure: plain data, so an index built once can be sent to a worker.
 */
import { ringBox, ringSelects, segmentMeetsBox } from './planRing';

/** Edge tests one pass over a set of points may take: points times edges when every edge is read. */
export const EDGE_TEST_CEILING = 50_000_000;
const CELLS = 64;
const SLACK = 2 ** -40;

/** What a cell's points share. */
const OUTSIDE = 0;
const INSIDE = 1;
/** Outside the ring; selected when within the tolerance of a listed edge. */
const NEAR = 2;
/** An edge crosses the cell, so the listed edges also settle which side a point is on. */
const CROSSED = 3;

export interface PlanEdgeIndex {
  readonly ring: Float64Array;
  readonly tolerance: number;
  /** Lower left corner of the cells and their size. */
  readonly x0: number;
  readonly y0: number;
  readonly dx: number;
  readonly dy: number;
  readonly state: Uint8Array;
  /** Cell `c` lists `edges[start[c]]` up to `edges[start[c + 1]]`. Edge `i` ends at vertex `i`. */
  readonly start: Uint32Array;
  readonly edges: Uint16Array;
}

/** Edge tests made; the caller owns it and compares it with the ceiling. */
export interface EdgeTally { tests: number }

/** Where the listed edges put a point: within the tolerance of one, or on one side or the other of them. */
const ON_EDGE = 1;
const ODD_SIDE = 2;

/** `ringSelects` over the edges `edges[from]` up to `edges[to]`. */
function placeAmong(ring: Float64Array, x: number, y: number, tolerance: number, edges: Uint16Array, from: number, to: number, tally: EdgeTally): number {
  const n = ring.length >> 1;
  const tol2 = tolerance * tolerance;
  let side = 0;
  for (let k = from; k < to; k++) {
    tally.tests++;
    const i = edges[k];
    const j = i === 0 ? n - 1 : i - 1;
    const ax = ring[j * 2];
    const ay = ring[j * 2 + 1];
    const by = ring[i * 2 + 1];
    const ex = ring[i * 2] - ax;
    const ey = by - ay;
    const px = x - ax;
    const py = y - ay;
    const len2 = ex * ex + ey * ey;
    let t = len2 > 0 ? (px * ex + py * ey) / len2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = px - t * ex;
    const dy = py - t * ey;
    if (dx * dx + dy * dy <= tol2) return ON_EDGE;
    if (ay > y !== by > y && px < (py * ex) / ey) side = ODD_SIDE - side;
  }
  return side;
}

/** Distance squared from a point to the segment from a to b. */
function distance2(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const ex = bx - ax;
  const ey = by - ay;
  const len2 = ex * ex + ey * ey;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey) / len2)) : 0;
  return (x - ax - t * ex) ** 2 + (y - ay - t * ey) ** 2;
}

/** Cut the plan round `ring` into cells for points tested at `tolerance`. */
export function buildPlanEdgeIndex(ring: Float64Array, tolerance: number): PlanEdgeIndex {
  const n = ring.length >> 1;
  if (n > 0xffff) throw new RangeError(`An edge index holds at most 65,535 edges; the ring has ${n}.`);
  const [minX, minY, maxX, maxY] = ringBox(ring);
  const extent = Math.max(maxX - minX, maxY - minY) + 2 * tolerance;
  const slack = extent * SLACK;
  const reach = tolerance + slack;
  const x0 = minX - reach;
  const y0 = minY - reach;
  const dx = (maxX + reach - x0) / CELLS;
  const dy = (maxY + reach - y0) / CELLS;
  const state = new Uint8Array(CELLS * CELLS);
  const start = new Uint32Array(CELLS * CELLS + 1);
  const edges: number[] = [];
  // A cell wholly within the tolerance of one edge is selected whatever the others do.
  const covered = Math.max(0, tolerance - slack) ** 2;
  for (let c = 0; c < state.length; c++) {
    // The slack also covers a point rounded into the cell beside its own.
    const cx0 = x0 + (c % CELLS) * dx - slack;
    const cy0 = y0 + Math.floor(c / CELLS) * dy - slack;
    const cx1 = cx0 + dx + 2 * slack;
    const cy1 = cy0 + dy + 2 * slack;
    const near: number[] = [];
    const listed: number[] = [];
    let crossed = false;
    let whole = false;
    for (let i = 0; i < n && !whole; i++) {
      const j = i === 0 ? n - 1 : i - 1;
      const ax = ring[j * 2], ay = ring[j * 2 + 1], bx = ring[i * 2], by = ring[i * 2 + 1];
      const close = segmentMeetsBox(ax, ay, bx, by, cx0 - reach, cy0 - reach, cx1 + reach, cy1 + reach);
      if (close) {
        near.push(i);
        crossed ||= segmentMeetsBox(ax, ay, bx, by, cx0, cy0, cx1, cy1);
        whole = covered > 0 && distance2(cx0, cy0, ax, ay, bx, by) <= covered && distance2(cx1, cy0, ax, ay, bx, by) <= covered
          && distance2(cx0, cy1, ax, ay, bx, by) <= covered && distance2(cx1, cy1, ax, ay, bx, by) <= covered;
      }
      if (close || (Math.max(ax, bx) >= cx0 && Math.min(ay, by) <= cy1 && Math.max(ay, by) >= cy0)) listed.push(i);
    }
    if (whole) state[c] = INSIDE;
    else if (crossed) {
      state[c] = CROSSED;
      for (const i of listed) edges.push(i);
    } else if (ringSelects(ring, (cx0 + cx1) / 2, (cy0 + cy1) / 2, 0)) state[c] = INSIDE;
    else if (near.length > 0) {
      state[c] = NEAR;
      for (const i of near) edges.push(i);
    } else state[c] = OUTSIDE;
    start[c + 1] = edges.length;
  }
  return { ring, tolerance, x0, y0, dx, dy, state, start, edges: Uint16Array.from(edges) };
}

/** The answer `ringSelects(index.ring, x, y, index.tolerance)` gives. */
export function indexedRingSelects(index: PlanEdgeIndex, x: number, y: number, tally: EdgeTally): boolean {
  const col = Math.floor((x - index.x0) / index.dx);
  const row = Math.floor((y - index.y0) / index.dy);
  if (!(col >= 0 && col < CELLS && row >= 0 && row < CELLS)) return false;
  const c = row * CELLS + col;
  const s = index.state[c];
  if (s <= INSIDE) return s === INSIDE;
  const at = placeAmong(index.ring, x, y, index.tolerance, index.edges, index.start[c], index.start[c + 1], tally);
  // Beside the ring no edge crosses the cell, so only the distance to one can select the point.
  return s === CROSSED ? at !== 0 : at === ON_EDGE;
}

/** The edges that reach between two levels of a ring, for a row of boxes there. */
export function edgesAcross(ring: Float64Array, y0: number, y1: number): Uint16Array {
  const n = ring.length >> 1;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[(i === 0 ? n - 1 : i - 1) * 2 + 1];
    const b = ring[i * 2 + 1];
    if (Math.min(a, b) <= y1 && Math.max(a, b) >= y0) out.push(i);
  }
  return Uint16Array.from(out);
}

/**
 * `boxReachesRing` over the edges `across`, which must hold every edge that
 * reaches the box's levels grown by twice `pad`.
 */
export function boxReachesRingAmong(ring: Float64Array, box: readonly [number, number, number, number], pad: number, across: Uint16Array): boolean {
  const x0 = box[0] - pad, y0 = box[1] - pad, x1 = box[2] + pad, y1 = box[3] + pad;
  if (placeAmong(ring, x0, y0, pad, across, 0, across.length, { tests: 0 }) !== 0) return true;
  const n = ring.length >> 1;
  return across.some((i) => {
    const j = i === 0 ? n - 1 : i - 1;
    return segmentMeetsBox(ring[j * 2], ring[j * 2 + 1], ring[i * 2], ring[i * 2 + 1], x0, y0, x1, y1);
  });
}
