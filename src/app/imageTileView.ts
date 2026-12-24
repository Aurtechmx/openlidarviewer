/**
 * imageTileView.ts: which windows of an image the camera sees, and at which
 * resolution.
 *
 * The image is a parallelogram on a horizontal plane. Its corners carry their
 * pixel position, and clipping the parallelogram to the view keeps that
 * position, so rotation, shear and perspective need no separate inverse. All
 * arithmetic is in float64. No DOM and no three.js.
 */
import type { TileLevel } from '../io/imageTileProtocol';

/** The camera as the last drawn frame used it. */
export interface TileCamera {
  /** Projection times view, column-major. */
  readonly viewProjection: ArrayLike<number>;
  /** Drawing size in device pixels. */
  readonly width: number;
  readonly height: number;
}

/** Scene XY of the image corners: top-left, top-right, bottom-right, bottom-left. */
export type ImageCorners = readonly (readonly [number, number])[];

export interface VisiblePatch {
  /** The part of the image in view, as full-resolution pixel positions (column, row). Convex. */
  readonly outline: readonly (readonly [number, number])[];
  /** Pixel position nearest the middle of the screen; the windows there are read first. */
  readonly centre: readonly [number, number];
  /** Longest a full-resolution pixel's column and row step appears, in device pixels. */
  readonly columnStep: number;
  readonly rowStep: number;
}

interface ClipVertex {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly col: number;
  readonly row: number;
}

const between = (a: ClipVertex, b: ClipVertex, t: number): ClipVertex => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  w: a.w + (b.w - a.w) * t,
  col: a.col + (b.col - a.col) * t,
  row: a.row + (b.row - a.row) * t,
});

/** Keep the part of a polygon where `side` is not negative. */
function clip(polygon: readonly ClipVertex[], side: (v: ClipVertex) => number): ClipVertex[] {
  const out: ClipVertex[] = [];
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const da = side(a);
    const db = side(b);
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) out.push(between(a, b, da / (da - db)));
  });
  return out;
}

/** Points checked along each side of the patch. */
const RIM_PARTS = 16;

/** The part of a `width` x `height` image in view, or null when none of it is. */
export function visiblePatch(corners: ImageCorners, z: number, width: number, height: number, camera: TileCamera): VisiblePatch | null {
  const m = camera.viewProjection;
  if (!(camera.width > 0 && camera.height > 0)) return null;
  const at = ([x, y]: readonly [number, number], col: number, row: number): ClipVertex => ({
    x: m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    y: m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    w: m[3]! * x + m[7]! * y + m[11]! * z + m[15]!,
    col,
    row,
  });
  const quad = [at(corners[0]!, 0, 0), at(corners[1]!, width, 0), at(corners[2]!, width, height), at(corners[3]!, 0, height)];
  const nearest = 1e-9 * Math.max(...quad.map((v) => Math.abs(v.w)));
  let polygon: ClipVertex[] = clip(quad, (v) => v.w - nearest);
  for (const side of [(v: ClipVertex) => v.w - v.x, (v: ClipVertex) => v.w + v.x, (v: ClipVertex) => v.w - v.y, (v: ClipVertex) => v.w + v.y]) {
    if (polygon.length === 0) return null;
    polygon = clip(polygon, side);
  }
  if (polygon.length < 3 || !polygon.every((v) => Number.isFinite(v.x + v.y + v.w))) return null;

  // Clip coordinates change by a constant amount per column and per row.
  const [o, right, , down] = quad as [ClipVertex, ClipVertex, ClipVertex, ClipVertex];
  const step = (v: ClipVertex, to: ClipVertex, n: number): number => {
    const dw = (to.w - o.w) / n;
    const dx = ((to.x - o.x) / n * v.w - v.x * dw) / (v.w * v.w);
    const dy = ((to.y - o.y) / n * v.w - v.y * dw) / (v.w * v.w);
    return Math.hypot(dx * camera.width, dy * camera.height) / 2;
  };
  // In a tilted view the longest step can lie between two corners of the patch, always on its outline.
  const rim = polygon.flatMap((a, i) => Array.from({ length: RIM_PARTS }, (_, k) => between(a, polygon[(i + 1) % polygon.length]!, k / RIM_PARTS)));
  const columnStep = Math.max(...rim.map((v) => step(v, right, width)));
  const rowStep = Math.max(...rim.map((v) => step(v, down, height)));
  const middle = polygon.reduce((best, v) => (Math.hypot(v.x / v.w, v.y / v.w) < Math.hypot(best.x / best.w, best.y / best.w) ? v : best), polygon[0]!);
  const hit = screenCentre(quad);
  const inside = hit !== null && hit[0] >= 0 && hit[1] >= 0 && hit[0] <= width && hit[1] <= height;
  return {
    outline: polygon.map((v) => [v.col, v.row] as const),
    centre: inside ? hit : [middle.col, middle.row],
    columnStep,
    rowStep,
  };
}

/** The pixel position under the middle of the screen, where clip x and y are both zero; null when the plane is seen edge on. */
function screenCentre([o, right, across, down]: readonly ClipVertex[]): [number, number] | null {
  const ax = right!.x - o!.x;
  const ay = right!.y - o!.y;
  const bx = down!.x - o!.x;
  const by = down!.y - o!.y;
  const det = ax * by - ay * bx;
  if (det === 0) return null;
  const u = (-o!.x * by + o!.y * bx) / det;
  const v = (-ax * o!.y + ay * o!.x) / det;
  return [u * across!.col, v * across!.row];
}

/**
 * The coarsest level whose pixels appear at most one device pixel across
 * everywhere in view, else the finest one. `levels` runs from fine to coarse.
 */
export function levelFor(levels: readonly TileLevel[], patch: VisiblePatch, width: number, height: number): number {
  for (let i = levels.length - 1; i > 0; i--) {
    const l = levels[i]!;
    // Each axis has its own ratio: an overview's sides are rounded separately.
    if (Math.max(patch.columnStep * (width / l.width), patch.rowStep * (height / l.height)) <= 1 + 1e-9) return i;
  }
  return 0;
}

/** One window of a level, in that level's pixels. */
export interface TileRect {
  readonly level: number;
  readonly tx: number;
  readonly ty: number;
  readonly col: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export function tileRect(l: TileLevel, level: number, tx: number, ty: number): TileRect {
  const col = tx * l.tileWidth;
  const row = ty * l.tileHeight;
  return { level, tx, ty, col, row, width: Math.min(l.tileWidth, l.width - col), height: Math.min(l.tileHeight, l.height - row) };
}

/** The outline in a level's pixels, with the whole pixels that hold it. */
export function patchBounds(patch: VisiblePatch, l: TileLevel, width: number, height: number): { points: [number, number][]; col0: number; row0: number; col1: number; row1: number } {
  const points = patch.outline.map(([c, r]): [number, number] => [c * (l.width / width), r * (l.height / height)]);
  // An edge that lands on a whole pixel but for rounding stays on it.
  const down = (v: number): number => Math.floor(v + 1e-6);
  const up = (v: number): number => Math.ceil(v - 1e-6);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    points,
    col0: Math.max(0, down(Math.min(...xs))),
    row0: Math.max(0, down(Math.min(...ys))),
    col1: Math.min(l.width, up(Math.max(...xs))),
    row1: Math.min(l.height, up(Math.max(...ys))),
  };
}

/** True when an edge of the convex outline has the whole rectangle on its outer side. */
function outside(points: readonly [number, number][], r: TileRect): boolean {
  const area = points.reduce((s, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length]!;
    return s + x * ny - nx * y;
  }, 0);
  const turn = Math.sign(area);
  if (turn === 0) return false;
  const corners = [[r.col, r.row], [r.col + r.width, r.row], [r.col + r.width, r.row + r.height], [r.col, r.row + r.height]] as const;
  return points.some(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length]!;
    const length = Math.hypot(nx - x, ny - y);
    if (length < 1e-9) return false;
    return corners.every(([cx, cy]) => (turn * ((nx - x) * (cy - y) - (ny - y) * (cx - x))) / length <= 1e-6);
  });
}

/**
 * The windows of a level that the patch meets, the ones nearest its centre
 * first; null when there are more than `most`.
 */
export function tilesIn(patch: VisiblePatch, levels: readonly TileLevel[], level: number, width: number, height: number, most: number): TileRect[] | null {
  const l = levels[level]!;
  const { points, col0, row0, col1, row1 } = patchBounds(patch, l, width, height);
  if (col1 <= col0 || row1 <= row0) return [];
  const tx0 = Math.floor(col0 / l.tileWidth);
  const ty0 = Math.floor(row0 / l.tileHeight);
  const tx1 = Math.ceil(col1 / l.tileWidth);
  const ty1 = Math.ceil(row1 / l.tileHeight);
  const out: TileRect[] = [];
  // Walking the bounding box costs no more than this many steps.
  if ((tx1 - tx0) * (ty1 - ty0) > most * 16) return null;
  for (let ty = ty0; ty < ty1; ty++) {
    for (let tx = tx0; tx < tx1; tx++) {
      const r = tileRect(l, level, tx, ty);
      if (outside(points, r)) continue;
      if (out.length === most) return null;
      out.push(r);
    }
  }
  const cx = patch.centre[0] * (l.width / width);
  const cy = patch.centre[1] * (l.height / height);
  const far = (r: TileRect): number => Math.hypot((r.col + r.width / 2 - cx) / l.tileWidth, (r.row + r.height / 2 - cy) / l.tileHeight);
  return out.sort((a, b) => far(a) - far(b));
}
