/**
 * contourCrossings.ts
 *
 * Finds where the lines of a contour layer cross or touch each other or
 * themselves, with a uniform grid hash over their segments. A contour layer is
 * valid when its lines are disjoint and simple, so the shape styler uses this
 * to check what simplification did to a layer.
 *
 * Coordinates are read as they are, in any unit. Repeated points are skipped,
 * and a segment with a non-finite coordinate is ignored.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic.
 */

import type { ContourPolyline } from './stitchContours';

/** How two lines of a layer meet, or how one line meets itself. */
export interface ContourContact {
  /** Indices into the layer, `a <= b`; equal for a line that meets itself. */
  readonly a: number;
  readonly b: number;
  /** Segment pairs that cross at a point inside both segments. */
  readonly crossings: number;
  /** Distinct points where a vertex of one lies on the other, or on itself. */
  readonly touches: number;
}

/** Twice the signed area of the triangle p, q, r. */
function turn(px: number, py: number, qx: number, qy: number, rx: number, ry: number): number {
  return (qx - px) * (ry - py) - (qy - py) * (rx - px);
}

/** Whether p lies in the bounding box of the segment q, r. */
function within(px: number, py: number, qx: number, qy: number, rx: number, ry: number): boolean {
  return px >= Math.min(qx, rx) && px <= Math.max(qx, rx) && py >= Math.min(qy, ry) && py <= Math.max(qy, ry);
}

/**
 * Every contact between the lines of a layer, keyed by
 * `a * lines.length + b`, so two versions of one layer can be compared. Two
 * consecutive segments of a line share a point by construction; they count as a
 * touch only when the second runs back over the first.
 *
 * With `changed`, only contacts that involve a flagged line are reported.
 */
export function findContourContacts(
  lines: ReadonlyArray<ContourPolyline>,
  changed?: Uint8Array,
): Map<number, ContourContact> {
  let capacity = 0;
  for (const l of lines) capacity += l.vertices.length;
  // Segment endpoints (x1, y1, x2, y2), owning line, and position in that line.
  const seg = new Float64Array(capacity * 4);
  const lineOf = new Int32Array(capacity);
  const posOf = new Int32Array(capacity);
  const segCount = new Int32Array(lines.length);

  let n = 0;
  let length = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let li = 0; li < lines.length; li++) {
    const { vertices, closed } = lines[li];
    const start = n;
    const ends = closed ? vertices.length : vertices.length - 1;
    for (let i = 0; i < ends; i++) {
      const p = vertices[i];
      const q = vertices[i + 1 === vertices.length ? 0 : i + 1];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (!(len > 0) || len === Infinity) continue;
      seg[n * 4] = p.x;
      seg[n * 4 + 1] = p.y;
      seg[n * 4 + 2] = q.x;
      seg[n * 4 + 3] = q.y;
      lineOf[n] = li;
      posOf[n] = n - start;
      length += len;
      minX = Math.min(minX, p.x, q.x);
      minY = Math.min(minY, p.y, q.y);
      maxX = Math.max(maxX, p.x, q.x);
      maxY = Math.max(maxY, p.y, q.y);
      n++;
    }
    segCount[li] = n - start;
  }

  const found = new Map<number, { a: number; b: number; crossings: number; touches: number }>();
  if (n < 2) return found;
  const contact = (a: number, b: number) => {
    const key = a * lines.length + b;
    let c = found.get(key);
    if (!c) {
      c = { a, b, crossings: 0, touches: 0 };
      found.set(key, c);
    }
    return c;
  };
  // Segments that share a vertex meet there several times over: one touch.
  const touchPoints = new Map<object, Set<string>>();
  const touch = (a: number, b: number, x: number, y: number): void => {
    const c = contact(a, b);
    let points = touchPoints.get(c);
    if (!points) touchPoints.set(c, (points = new Set()));
    points.add(`${x},${y}`);
    c.touches = points.size;
  };

  // About one mean segment per cell side, and at most a few cells per segment.
  const cell = Math.max(length / n, Math.max(maxX - minX, maxY - minY) / (2 * Math.sqrt(n)));
  const pad = cell * 1e-6;
  const cols = Math.floor((maxX - minX) / cell) + 1;
  const rows = Math.floor((maxY - minY) / cell) + 1;
  const clampRow = (r: number): number => Math.max(0, Math.min(rows - 1, r));

  /** Visit the cells segment `s` passes through, column by column. */
  const visitCells = (s: number, visit: (c: number) => void): void => {
    let x1 = seg[s * 4] - minX;
    let y1 = seg[s * 4 + 1] - minY;
    let x2 = seg[s * 4 + 2] - minX;
    let y2 = seg[s * 4 + 3] - minY;
    if (x1 > x2) {
      [x1, x2] = [x2, x1];
      [y1, y2] = [y2, y1];
    }
    const c0 = Math.max(0, Math.floor((x1 - pad) / cell));
    const c1 = Math.min(cols - 1, Math.floor((x2 + pad) / cell));
    const slope = x2 > x1 ? (y2 - y1) / (x2 - x1) : 0;
    for (let c = c0; c <= c1; c++) {
      // The part of the segment inside this column.
      let ya = y1;
      let yb = y2;
      if (c1 > c0 && slope !== 0) {
        ya = y1 + slope * (Math.max(x1, Math.min(x2, c * cell)) - x1);
        yb = y1 + slope * (Math.max(x1, Math.min(x2, (c + 1) * cell)) - x1);
        // A near-vertical segment on a column edge has its whole height in
        // both columns: the division above cannot place it any finer.
        if (x2 - x1 <= pad) {
          ya = y1;
          yb = y2;
        }
      }
      const r0 = clampRow(Math.floor((Math.min(ya, yb) - pad) / cell));
      const r1 = clampRow(Math.floor((Math.max(ya, yb) + pad) / cell));
      for (let r = r0; r <= r1; r++) visit(r * cols + c);
    }
  };

  // Counting sort of segments into cells.
  const startOf = new Int32Array(cols * rows + 1);
  for (let s = 0; s < n; s++) visitCells(s, (c) => { startOf[c + 1]++; });
  for (let c = 0; c < cols * rows; c++) startOf[c + 1] += startOf[c];
  const next = startOf.slice(0, cols * rows);
  const members = new Int32Array(startOf[cols * rows]);
  for (let s = 0; s < n; s++) visitCells(s, (c) => { members[next[c]++] = s; });

  // A pair that shares several cells is recorded once.
  const seen = new Set<number>();
  const test = (s: number, t: number): void => {
    const ax = seg[s * 4], ay = seg[s * 4 + 1], bx = seg[s * 4 + 2], by = seg[s * 4 + 3];
    const cx = seg[t * 4], cy = seg[t * 4 + 1], dx = seg[t * 4 + 2], dy = seg[t * 4 + 3];
    if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx)) return;
    if (Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) return;
    const c = turn(ax, ay, bx, by, cx, cy);
    const d = turn(ax, ay, bx, by, dx, dy);
    if ((c > 0 && d > 0) || (c < 0 && d < 0)) return;
    const a = turn(cx, cy, dx, dy, ax, ay);
    const b = turn(cx, cy, dx, dy, bx, by);
    if ((a > 0 && b > 0) || (a < 0 && b < 0)) return;
    const key = s * n + t;
    if (seen.has(key)) return;
    seen.add(key);
    if (a !== 0 && b !== 0 && c !== 0 && d !== 0) contact(lineOf[s], lineOf[t]).crossings++;
    else if (a === 0 && (b !== 0 || within(ax, ay, cx, cy, dx, dy))) touch(lineOf[s], lineOf[t], ax, ay);
    else if (b === 0 && (a !== 0 || within(bx, by, cx, cy, dx, dy))) touch(lineOf[s], lineOf[t], bx, by);
    else if (c === 0) touch(lineOf[s], lineOf[t], cx, cy);
    else touch(lineOf[s], lineOf[t], dx, dy);
  };

  for (let c = 0; c < cols * rows; c++) {
    for (let i = startOf[c]; i < startOf[c + 1]; i++) {
      const s = members[i];
      const ls = lineOf[s];
      // Members are in ascending segment order, so the later one is `t`.
      for (let j = i + 1; j < startOf[c + 1]; j++) {
        const t = members[j];
        const lt = lineOf[t];
        if (changed && !changed[ls] && !changed[lt]) continue;
        if (ls === lt) {
          const gap = posOf[t] - posOf[s];
          if (gap === 1 || (lines[ls].closed && gap === segCount[ls] - 1)) continue;
        }
        test(s, t);
      }
    }
  }

  // Consecutive segments: a touch when the line doubles back on itself.
  let first = 0;
  for (let li = 0; li < lines.length; li++) {
    const count = segCount[li];
    const pairs = changed && !changed[li] ? 0 : lines[li].closed ? count : count - 1;
    for (let i = 0; i < pairs; i++) {
      const s = (first + i) * 4;
      const t = (first + ((i + 1) % count)) * 4;
      const ux = seg[s + 2] - seg[s], uy = seg[s + 3] - seg[s + 1];
      const vx = seg[t + 2] - seg[t], vy = seg[t + 3] - seg[t + 1];
      if (ux * vy - uy * vx === 0 && ux * vx + uy * vy < 0) touch(li, li, seg[t], seg[t + 1]);
    }
    first += count;
  }
  return found;
}
