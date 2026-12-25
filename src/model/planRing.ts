/**
 * planRing.ts: plan-view tests against a drawn polygon's open ring.
 *
 * Coordinates are interleaved and relative to the ring's own origin, so the
 * tests run on small numbers. Pure, and loaded by the decode and terrain workers.
 */

/**
 * Whether a point is selected by the ring. Coordinates are relative to the
 * ring's own origin. See the module note for the edge rule.
 */
export function ringSelects(ring: Float64Array, x: number, y: number, tolerance: number): boolean {
  const n = ring.length >> 1;
  const tol2 = tolerance * tolerance;
  let inside = false;
  let ax = ring[(n - 1) * 2];
  let ay = ring[(n - 1) * 2 + 1];
  for (let i = 0; i < n; i++) {
    const bx = ring[i * 2];
    const by = ring[i * 2 + 1];
    const ex = bx - ax;
    const ey = by - ay;
    const px = x - ax;
    const py = y - ay;
    const len2 = ex * ex + ey * ey;
    let t = len2 > 0 ? (px * ex + py * ey) / len2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = px - t * ex;
    const dy = py - t * ey;
    if (dx * dx + dy * dy <= tol2) return true;
    if (ay > y !== by > y && px < (py * ex) / ey) inside = !inside;
    ax = bx;
    ay = by;
  }
  return inside;
}

/** `[minX, minY, maxX, maxY]` of an interleaved ring. */
export function ringBox(ring: Float64Array): [number, number, number, number] {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < ring.length; i += 2) {
    box[0] = Math.min(box[0], ring[i]);
    box[1] = Math.min(box[1], ring[i + 1]);
    box[2] = Math.max(box[2], ring[i]);
    box[3] = Math.max(box[3], ring[i + 1]);
  }
  return box;
}

/** Whether any part of the segment from a to b lies in the box (Liang-Barsky). */
export function segmentMeetsBox(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0, t1 = 1, hit = true;
  const clip = (p: number, q: number): void => {
    if (p === 0) { if (q < 0) hit = false; return; }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
  };
  clip(ax - bx, ax - x0);
  clip(bx - ax, x1 - ax);
  clip(ay - by, ay - y0);
  clip(by - ay, y1 - ay);
  return hit && t0 <= t1;
}

/** Whether a plan box, relative to the ring's origin, reaches the polygon or its edge band. */
export function boxReachesRing(ring: Float64Array, box: readonly [number, number, number, number], pad: number): boolean {
  const x0 = box[0] - pad, y0 = box[1] - pad, x1 = box[2] + pad, y1 = box[3] + pad;
  // A corner inside covers a box within the polygon; an edge test covers the rest.
  if (ringSelects(ring, x0, y0, pad)) return true;
  let ax = ring[ring.length - 2];
  let ay = ring[ring.length - 1];
  for (let i = 0; i < ring.length; i += 2) {
    const bx = ring[i];
    const by = ring[i + 1];
    if (segmentMeetsBox(ax, ay, bx, by, x0, y0, x1, y1)) return true;
    ax = bx;
    ay = by;
  }
  return false;
}
