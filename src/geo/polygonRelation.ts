/**
 * polygonRelation.ts: whether two polygons of the plane overlap, only touch, or
 * lie apart.
 *
 * Every test is exact. A coordinate is a double, which is a whole number over a
 * power of two, so all coordinates of a pair are scaled by one power of two and
 * compared as whole numbers of any size. No tolerance is used and nothing is
 * rounded: two edges written with the same vertices meet exactly, and edges a
 * last digit apart do not.
 *
 * How it decides. A pair of edges that cross inside both proves an overlap.
 * With no such pair, every meeting point is a vertex of one of the outlines, so
 * the edges are split at those vertices and the middle of each piece is placed
 * inside, outside or on the outline of the other polygon. A middle inside the
 * other polygon proves an overlap, and so does one on its outline with both
 * interiors on the same side. When none does, the polygons share boundary
 * points or nothing.
 *
 * Coordinates are longitude and latitude or any other plane pair; an edge is
 * the straight line between its vertices. Longitudes do not wrap.
 *
 * Pure: no DOM, no rendering.
 */

/** Vertices in order. The first may be repeated as the last. */
export type PlaneRing = ReadonlyArray<readonly [number, number]>;

export type PolygonRelation = 'overlap' | 'touch' | 'apart';

/** `[minX, minY, maxX, maxY]`. */
export type PlaneBox = readonly [number, number, number, number];

/** Vertices one polygon may have, holes included. */
export const MAX_POLYGON_VERTICES = 10_000;
/** Largest coordinate, and the finest binary place a coordinate may use. */
const MAX_COORDINATE = 1e9;
const MAX_BITS = 900;

interface Point { readonly x: bigint; readonly y: bigint }
interface Edge {
  readonly ring: number;
  /** Place in its ring, and the ring's edge count. */
  readonly i: number;
  readonly n: number;
  readonly a: Point;
  readonly b: Point;
  readonly box: PlaneBox;
}

/** A polygon that passed the checks of {@link planePolygon}: simple rings, and holes inside the outline. */
export interface PlanePolygon {
  readonly box: PlaneBox;
  /** Binary places its coordinates need. */
  readonly bits: number;
  /** The edges in whole numbers, coordinates times 2 to the power `bits + 1`, so the middle of a piece is whole too. */
  readonly edges: (bits: number) => readonly Edge[];
  /** Per ring, whether the polygon's inside is left of its edges. */
  readonly insideLeft: readonly boolean[];
}

function sign(v: bigint): number {
  if (v > 0n) return 1;
  return v < 0n ? -1 : 0;
}
/** 1 when `c` is left of the line from `a` to `b`, -1 when right, 0 on it. */
const side = (a: Point, b: Point, c: Point): number => sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const between = (v: bigint, a: bigint, b: bigint): boolean => (a <= b ? v >= a && v <= b : v >= b && v <= a);
const inSpan = (e: Edge, p: Point): boolean => between(p.x, e.a.x, e.b.x) && between(p.y, e.a.y, e.b.y);
const same = (p: Point, q: Point): boolean => p.x === q.x && p.y === q.y;
const boxesMeet = (a: PlaneBox, b: PlaneBox): boolean => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

function boxOf(points: PlaneRing): PlaneBox {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function edgesOf(rings: readonly PlaneRing[], bits: number): Edge[] {
  const scale = 2 ** (bits + 1);
  return rings.flatMap((ring, r) => {
    const points = ring.map(([x, y]): Point => ({ x: BigInt(x * scale), y: BigInt(y * scale) }));
    return points.map((a, i): Edge => {
      const j = (i + 1) % points.length;
      return { ring: r, i, n: points.length, a, b: points[j]!, box: boxOf([ring[i]!, ring[j]!]) };
    });
  });
}

/** Call `visit` for each pair of edges whose boxes meet, until it returns true. */
function eachNearPair(edges: readonly Edge[], visit: (e: Edge, f: Edge) => boolean): boolean {
  const sorted = [...edges].sort((e, f) => e.box[0] - f.box[0]);
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i]!;
    for (let j = i + 1; j < sorted.length && sorted[j]!.box[0] <= e.box[2]; j++) {
      const f = sorted[j]!;
      if (e.box[1] <= f.box[3] && f.box[1] <= e.box[3] && visit(e, f)) return true;
    }
  }
  return false;
}

/** Every edge met by an edge of another outline, with the vertices that lie on it. */
type Meetings = Map<Edge, Point[]>;

/** Whether the edges cross inside both, meet at a vertex of one of them (noted in `at`), or do not meet. */
function meet(e: Edge, f: Edge, at: Meetings | null): 'cross' | 'contact' | 'none' {
  const fa = side(e.a, e.b, f.a), fb = side(e.a, e.b, f.b);
  if (fa * fb > 0) return 'none';
  const ea = side(f.a, f.b, e.a), eb = side(f.a, f.b, e.b);
  if (ea * eb > 0) return 'none';
  if (fa * fb < 0 && ea * eb < 0) return 'cross';
  let met = false;
  const note = (edge: Edge, p: Point, on: number): void => {
    if (on !== 0 || !inSpan(edge, p)) return;
    met = true;
    at?.get(edge)!.push(p);
  };
  // Both edges get an entry, since an edge met at its own end has no point inside it to list.
  const fresh = at ? [e, f].filter((edge) => !at.has(edge)) : [];
  for (const edge of fresh) at!.set(edge, []);
  note(e, f.a, fa);
  note(e, f.b, fb);
  note(f, e.a, ea);
  note(f, e.b, eb);
  if (!met) for (const edge of fresh) at!.delete(edge);
  return met ? 'contact' : 'none';
}

/** The middle of every piece of `edge` between the vertices that meet it. */
function pieceMiddles(edge: Edge, met: readonly Point[] = []): Point[] {
  const { a, b } = edge;
  // Distance along the edge, by the axis it runs along.
  const along = a.x === b.x
    ? (p: Point): bigint => (b.y > a.y ? p.y - a.y : a.y - p.y)
    : (p: Point): bigint => (b.x > a.x ? p.x - a.x : a.x - p.x);
  const stops = [a, ...met, b].sort((p, q) => sign(along(p) - along(q)));
  const out: Point[] = [];
  for (let i = 1; i < stops.length; i++) {
    const p = stops[i - 1]!, q = stops[i]!;
    if (!same(p, q)) out.push({ x: (p.x + q.x) / 2n, y: (p.y + q.y) / 2n });
  }
  return out;
}

/** The middles to test for `ring`: every piece when another outline meets it, else one, since the ring then lies on one side. */
function middlesOf(edges: readonly Edge[], ring: number, at: Meetings): Array<readonly [Edge, Point]> {
  const own = edges.filter((e) => e.ring === ring);
  const list = own.some((e) => at.has(e)) ? own : own.slice(0, 1);
  return list.flatMap((e) => pieceMiddles(e, at.get(e)).map((p) => [e, p] as const));
}

/** Where `p` is in the region the edges bound: inside, outside, or on one of them. */
function locate(p: Point, edges: readonly Edge[]): 'in' | 'out' | Edge {
  let inside = false;
  for (const e of edges) {
    const up = e.b.y > p.y;
    if (e.a.y > p.y === up && !between(p.y, e.a.y, e.b.y)) continue;
    const s = side(e.a, e.b, p);
    if (s === 0 && inSpan(e, p)) return e;
    if (e.a.y > p.y !== up && s > 0 === up) inside = !inside;
  }
  return inside ? 'in' : 'out';
}

/** A ring without its closing vertex and without repeated neighbours. */
function openRing(ring: PlaneRing): PlaneRing {
  return ring.filter(([x, y], i) => {
    const [px, py] = ring[(i + ring.length - 1) % ring.length]!;
    return x !== px || y !== py;
  });
}

function twiceArea(edges: readonly Edge[]): bigint {
  let sum = 0n;
  for (const e of edges) sum += e.a.x * e.b.y - e.b.x * e.a.y;
  return sum;
}

/** What makes the rings no valid polygon, or null. */
function ringProblem(edges: readonly Edge[], rings: number): string | null {
  const at: Meetings = new Map();
  let problem: string | null = null;
  eachNearPair(edges, (e, f) => {
    if (e.ring !== f.ring) {
      if (meet(e, f, at) === 'cross') problem = 'two of its rings cross';
    } else if ((e.i + 1) % e.n === f.i || (f.i + 1) % e.n === e.i) {
      const [first, next] = (e.i + 1) % e.n === f.i ? [e, f] : [f, e];
      const back = (first.b.x - first.a.x) * (next.b.x - next.a.x) + (first.b.y - first.a.y) * (next.b.y - next.a.y) < 0n;
      if (back && side(first.a, first.b, next.b) === 0) problem = 'an edge runs back over the one before it';
    } else if (meet(e, f, null) !== 'none') problem = 'an outline crosses or touches itself';
    return problem !== null;
  });
  if (problem) return problem;
  const ring = (r: number): Edge[] => edges.filter((e) => e.ring === r);
  for (let hole = 1; hole < rings; hole++) {
    const middles = middlesOf(edges, hole, at);
    if (middles.some(([, p]) => locate(p, ring(0)) !== 'in')) return 'a hole is not inside the outline';
    for (let other = 1; other < rings; other++) {
      if (other !== hole && middles.some(([, p]) => locate(p, ring(other)) !== 'out')) return 'two holes overlap';
    }
  }
  return null;
}

/** A polygon from its outline and holes, or what keeps it from being compared. */
export function planePolygon(rings: readonly PlaneRing[]): PlanePolygon | { readonly problem: string } {
  const open = rings.map(openRing);
  if (open.length === 0 || open.some((r) => r.length < 3)) return { problem: 'a ring has fewer than three vertices' };
  if (open.reduce((n, r) => n + r.length, 0) > MAX_POLYGON_VERTICES) return { problem: `it has more than ${MAX_POLYGON_VERTICES.toLocaleString('en-US')} vertices` };
  let bits = 0;
  for (const ring of open) {
    for (const v of ring.flat()) {
      if (!Number.isFinite(v) || Math.abs(v) > MAX_COORDINATE) return { problem: 'a coordinate is out of range' };
      while (!Number.isInteger(v * 2 ** bits)) {
        bits += 8;
        if (bits > MAX_BITS) return { problem: 'a coordinate is too close to zero to compare' };
      }
    }
  }
  const made = new Map<number, readonly Edge[]>();
  const edges = (places: number): readonly Edge[] => {
    let list = made.get(places);
    if (!list) {
      list = edgesOf(open, places);
      made.set(places, list);
    }
    return list;
  };
  const own = edges(bits);
  const areas = open.map((_, r) => sign(twiceArea(own.filter((e) => e.ring === r))));
  if (areas.includes(0)) return { problem: 'a ring encloses no area' };
  const problem = ringProblem(own, open.length);
  if (problem) return { problem };
  return { box: boxOf(open[0]!), bits, edges, insideLeft: areas.map((a, r) => (r === 0 ? a > 0 : a < 0)) };
}

/** Whether a piece of `a`'s outline lies inside `b`, or on `b`'s outline with both interiors on one side. */
function reachesInside(a: PlanePolygon, aEdges: readonly Edge[], b: PlanePolygon, bEdges: readonly Edge[], at: Meetings): boolean {
  return a.insideLeft.some((left, ring) => middlesOf(aEdges, ring, at).some(([e, p]) => {
    const where = locate(p, bEdges);
    if (typeof where === 'string') return where === 'in';
    const along = (e.b.x - e.a.x) * (where.b.x - where.a.x) + (e.b.y - e.a.y) * (where.b.y - where.a.y) > 0n;
    return (left === b.insideLeft[where.ring]) === along;
  }));
}

/** `overlap` when the insides share some area, `touch` when only the outlines meet, else `apart`. */
export function relatePolygons(a: PlanePolygon, b: PlanePolygon): PolygonRelation {
  if (!boxesMeet(a.box, b.box)) return 'apart';
  const bits = Math.max(a.bits, b.bits);
  const aEdges = a.edges(bits), bEdges = b.edges(bits);
  const own = new Set(aEdges);
  const near = [...aEdges.filter((e) => boxesMeet(e.box, b.box)), ...bEdges.filter((e) => boxesMeet(e.box, a.box))];
  const at: Meetings = new Map();
  if (eachNearPair(near, (e, f) => own.has(e) !== own.has(f) && meet(e, f, at) === 'cross')) return 'overlap';
  if (reachesInside(a, aEdges, b, bEdges, at) || reachesInside(b, bEdges, a, aEdges, at)) return 'overlap';
  return at.size > 0 ? 'touch' : 'apart';
}
