/**
 * Lines and rings across the 180° meridian (the antimeridian).
 *
 * Shared by the contour GeoJSON and the measurement GeoJSON and KML writers,
 * so every export splits a line or a ring at ±180° by one rule (RFC 7946
 * section 3.1.9). Pure functions: no I/O, no DOM.
 */

/** A position: longitude and latitude in degrees, and a height. */
export type LonLatZ = [number, number, number];

/** Largest longitude read, in degrees: 1000 turns, more than a line winding round a pole reaches. */
const MAX_LONGITUDE = 360_000;

/** Refuse a longitude the turn-by-turn loops below cannot finish on. */
function checkLongitudes(line: readonly LonLatZ[]): void {
  for (const [lon] of line) {
    if (!(Math.abs(lon) <= MAX_LONGITUDE)) throw new RangeError(`Longitude ${lon} is not a usable number of degrees.`);
  }
}

/**
 * Split a line of continuous longitudes at the antimeridian (RFC 7946 section
 * 3.1.9). Each crossing ends one part at +/-180 and starts the next at the
 * opposite sign, with latitude and height interpolated linearly in degrees.
 * Every part is wrapped into -180 to 180. A line that never crosses comes back
 * as one part, unchanged. Throws a RangeError for a longitude that is not finite
 * or is beyond 360,000 degrees.
 */
export function splitAtAntimeridian(line: readonly LonLatZ[]): LonLatZ[][] {
  checkLongitudes(line);
  // Which 360-degree turn a longitude sits in; +180 belongs to turn 0.
  const turn = (lon: number): number => Math.ceil((lon - 180) / 360);
  const k0 = line.length > 0 ? turn(line[0][0]) : 0;
  if (line.every((q) => turn(q[0]) === k0)) return [line.map((q): LonLatZ => [q[0] - 360 * k0, q[1], q[2]])];
  const parts: LonLatZ[][] = [];
  let cur: LonLatZ[] = [];
  const push = (q: LonLatZ): void => {
    const last = cur[cur.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) cur.push(q);
  };
  for (let i = 0; i < line.length; i++) {
    const b = line[i];
    const kb = turn(b[0]);
    if (i > 0) {
      const a = line[i - 1];
      const ka = turn(a[0]);
      // One boundary per step between turns; a step never spans more.
      const east = kb > ka;
      for (let k = ka; east ? k < kb : k > kb; k += east ? 1 : -1) {
        const edge = 180 + 360 * (east ? k : k - 1);
        const t = (edge - a[0]) / (b[0] - a[0]);
        const lat = a[1] + t * (b[1] - a[1]);
        const z = a[2] + t * (b[2] - a[2]);
        push([east ? 180 : -180, lat, z]);
        if (cur.length >= 2) parts.push(cur);
        cur = [[east ? -180 : 180, lat, z]];
      }
    }
    push([b[0] - 360 * kb, b[1], b[2]]);
  }
  if (cur.length >= 2) parts.push(cur);
  return parts;
}

/**
 * The line with continuous longitudes: each vertex is moved by whole turns of
 * 360° so that every step runs the short way, at most 180° of longitude. The
 * first vertex keeps its longitude. A step of exactly 180° is left as it is.
 * Throws a RangeError as {@link splitAtAntimeridian} does.
 */
export function unwrapLongitudes(line: readonly LonLatZ[]): LonLatZ[] {
  checkLongitudes(line);
  const out: LonLatZ[] = [];
  for (const q of line) {
    const prev = out[out.length - 1];
    let lon = q[0];
    if (prev) {
      while (lon - prev[0] > 180) lon -= 360;
      while (lon - prev[0] < -180) lon += 360;
    }
    out.push([lon, q[1], q[2]]);
  }
  return out;
}

/**
 * A ring's longitudes made continuous (see {@link unwrapLongitudes}), or null
 * when the closing edge does not return to the first longitude (the ring
 * encircles a pole, see {@link splitPolarRing}) or the ring spans 360° of
 * longitude or more.
 */
export function unwrapRing(ring: readonly LonLatZ[]): LonLatZ[] | null {
  const u = unwrapLongitudes(ring);
  if (u.length === 0) return u;
  const [closing] = unwrapLongitudes([u[u.length - 1], u[0]])[1];
  const lons = u.map((q) => q[0]);
  return closing === u[0][0] && Math.max(...lons) - Math.min(...lons) < 360 ? u : null;
}

/**
 * Split a simple counterclockwise ring of continuous longitudes (see
 * {@link unwrapRing}) at the 180° meridian it crosses, into counterclockwise
 * parts wrapped into -180 to 180. Latitude and height of a vertex at the
 * meridian are interpolated linearly along its edge; its longitude is exactly
 * +180 on the west part and -180 on the east part. Parts are open (no closing
 * vertex) and may hold repeated or collinear vertices at the meridian. A ring
 * that does not cross comes back as one part.
 *
 * Each edge that crosses adds a vertex on the meridian. Sorted by latitude,
 * those vertices pair up into the stretches of the meridian inside the ring
 * (1st with 2nd, 3rd with 4th, ...), and a part follows the ring from one
 * such vertex to the next, then along the meridian to its pair. A vertex on
 * the meridian counts as just west of it, which keeps every crossing proper.
 */
export function splitRingAtAntimeridian(ring: readonly LonLatZ[]): LonLatZ[][] {
  const lons = ring.map((q) => q[0]);
  const lo = Math.min(...lons);
  const hi = Math.max(...lons);
  const k = Math.ceil((lo - 180) / 360);
  const m = 180 + 360 * k; // the meridian at or east of the westmost vertex
  const shift = (q: LonLatZ, east: boolean): LonLatZ => [q[0] - 360 * k - (east ? 360 : 0), q[1], q[2]];
  if (!(lo < m && m < hi)) return [ring.map((q) => shift(q, lo === m))];
  type Node = { q: LonLatZ; cross: boolean; tie: number };
  const nodes: Node[] = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    nodes.push({ q: a, cross: false, tie: 0 });
    if (a[0] > m === b[0] > m) return;
    const t = (m - a[0]) / (b[0] - a[0]);
    const [w, e] = a[0] > m ? [b, a] : [a, b];
    // Two crossings at one vertex on the meridian sort as they would with the
    // vertex just west of it: by the slope of the edge to the east.
    nodes.push({ q: [m, a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])], cross: true, tie: (e[1] - w[1]) / (e[0] - w[0]) });
  });
  const crossings = nodes.map((_, i) => i).filter((i) => nodes[i].cross);
  crossings.sort((i, j) => nodes[i].q[1] - nodes[j].q[1] || nodes[i].tie - nodes[j].tie);
  const pair = new Map<number, number>();
  for (let i = 0; i < crossings.length; i += 2) {
    pair.set(crossings[i], crossings[i + 1]);
    pair.set(crossings[i + 1], crossings[i]);
  }
  const started = new Set<number>();
  const parts: LonLatZ[][] = [];
  for (const s of crossings) {
    if (started.has(s)) continue;
    const east = nodes[(s + 1) % nodes.length].q[0] > m;
    const part: LonLatZ[] = [];
    let c = s;
    do {
      started.add(c);
      let i = c;
      do {
        part.push(shift(nodes[i].q, east));
        i = (i + 1) % nodes.length;
      } while (!nodes[i].cross);
      part.push(shift(nodes[i].q, east));
      c = pair.get(i) as number;
    } while (c !== s);
    parts.push(part);
  }
  return parts;
}

/** The North Pole (1) or the South Pole (-1). */
export type Pole = 1 | -1;

/**
 * How many times a ring winds round the Earth's axis: the sum of its steps in
 * longitude, the closing step included, each taken the short way, in whole
 * turns of 360°. 0 for a ring that encircles no pole, 1 for a ring that runs
 * once round eastward, -1 westward.
 */
export function ringTurns(ring: readonly LonLatZ[]): number {
  if (ring.length === 0) return 0;
  const u = unwrapLongitudes([...ring, ring[0]]);
  return Math.round((u[u.length - 1][0] - u[0][0]) / 360);
}

/** True when a position is at a pole: latitude exactly 90° or -90°. */
export function atPole(q: readonly number[]): boolean {
  return Math.abs(q[1]) === 90;
}

/**
 * A ring with one vertex at a pole, in a frame where the pole is one point
 * and that vertex has no longitude, made into a ring that does not wind round
 * the Earth's axis. The edges to the pole run along the meridians of the
 * vertices before and after it, so the pole vertex becomes two vertices at
 * latitude 90° (or -90°) at those longitudes, joined along the pole. The
 * other vertices keep their order, start at the one after the pole and have
 * continuous longitudes (see {@link unwrapLongitudes}); the edge along the
 * pole closes the longitude they cover. Repeats of the pole vertex next to
 * each other count once. Null when more than one vertex is at a pole, or
 * fewer than two are not.
 */
export function openAtPole(ring: readonly LonLatZ[]): { ring: LonLatZ[]; pole: Pole } | null {
  const n = ring.length;
  const kept = ring.filter((q, i) => {
    const prev = ring[(i + n - 1) % n];
    return !(atPole(q) && atPole(prev) && q[1] === prev[1] && i !== 0);
  });
  if (kept.length > 1 && atPole(kept[0]) && kept[0][1] === kept[kept.length - 1][1]) kept.pop();
  const at = kept.flatMap((q, i) => (atPole(q) ? [i] : []));
  if (at.length !== 1 || kept.length < 3) return null;
  const i = at[0];
  const p = kept[i];
  const pole: Pole = p[1] > 0 ? 1 : -1;
  const path = unwrapLongitudes([...kept.slice(i + 1), ...kept.slice(0, i)]);
  const first = path[0];
  const last = path[path.length - 1];
  return { ring: [...path, [last[0], 90 * pole, p[2]], [first[0], 90 * pole, p[2]]], pole };
}

/**
 * True when a ring of continuous longitudes crosses a 180° meridian: one
 * lies strictly between its westmost and eastmost vertices, the test
 * {@link splitRingAtAntimeridian} cuts by.
 */
export function ringCrossesMeridian(ring: readonly LonLatZ[]): boolean {
  const lons = ring.map((q) => q[0]);
  const lo = Math.min(...lons);
  const hi = Math.max(...lons);
  const m = 180 + 360 * Math.ceil((lo - 180) / 360);
  return lo < m && m < hi;
}

/**
 * A ring round `pole` drawn so the pole is on its left: eastward round the
 * North Pole, westward round the South Pole. That is counterclockwise once it
 * is closed along the pole. `reversed` is true when the drawn order was turned.
 */
export function orientPolarRing(ring: readonly LonLatZ[], pole: Pole): { ring: LonLatZ[]; reversed: boolean } {
  const reversed = ringTurns(ring) !== pole;
  return { ring: reversed ? ring.slice().reverse() : ring.slice(), reversed };
}

/**
 * A ring oriented round `pole` (see {@link orientPolarRing}) repeated
 * `periods` times in continuous longitude and closed along the pole: one
 * counterclockwise polygon in the plane, to test the ring for simplicity. It
 * starts and ends at the vertex nearest the pole, so the edges up to the pole
 * meet the ring at that vertex alone. The ring is simple on the sphere when
 * this polygon is simple for three periods.
 */
export function polarRingClosed(ring: readonly LonLatZ[], pole: Pole, periods = 3): LonLatZ[] {
  let s = 0;
  ring.forEach((q, i) => { if (q[1] * pole > ring[s][1] * pole) s = i; });
  const rotated = [...ring.slice(s), ...ring.slice(0, s)];
  const u = unwrapLongitudes([...Array.from({ length: periods }, () => rotated).flat(), rotated[0]]);
  const first = u[0];
  const last = u[u.length - 1];
  return [...u, [last[0], 90 * pole, last[2]], [first[0], 90 * pole, first[2]]];
}

/**
 * Split a simple ring oriented round `pole` (see {@link orientPolarRing}) into
 * counterclockwise polygons wrapped into -180 to 180 that cover the side
 * holding the pole. Where the ring crosses the 180° meridian a vertex is
 * interpolated there, as {@link splitRingAtAntimeridian} does, and a part
 * runs along the meridian between the stretches of the ring. The part that
 * holds the pole is closed along +180°, along latitude 90° (or -90°) and down
 * -180° (or up +180°). Those added edges are not part of the ring. Parts are
 * open and may hold repeated vertices at the meridian. Null when the ring's
 * crossings do not pair up as a simple ring's do.
 *
 * Along +180° a part runs north and along -180° south, as a counterclockwise
 * boundary does at the east and west edges of the -180 to 180 strip. A vertex
 * on the meridian counts as just west of it.
 */
export function splitPolarRing(ring: readonly LonLatZ[], pole: Pole): LonLatZ[][] | null {
  checkLongitudes(ring);
  // Wrapped into (-180, 180]: a vertex on the meridian sits at +180.
  const wrap = (lon: number): number => lon - 360 * Math.ceil((lon - 180) / 360);
  type Node = { q: LonLatZ; side: number; exit: boolean; tie: number };
  const nodes: Node[] = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const ax = wrap(a[0]);
    nodes.push({ q: [ax, a[1], a[2]], side: 0, exit: false, tie: 0 });
    let d = b[0] - a[0];
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    const bx = ax + d;
    if (bx <= 180 && bx > -180) return;
    const edge = bx > 180 ? 180 : -180;
    const t = (edge - ax) / d;
    const lat = a[1] + t * (b[1] - a[1]);
    const z = a[2] + t * (b[2] - a[2]);
    // Crossings at one vertex on the meridian sort as they would with the
    // vertex just west of it: by the slope of the edge, west end to east end.
    const tie = (b[1] - a[1]) / d;
    nodes.push({ q: [edge, lat, z], side: edge, exit: true, tie });
    nodes.push({ q: [-edge, lat, z], side: -edge, exit: false, tie });
  });
  const key = (x: Node, y: Node): number => x.q[1] - y.q[1] || x.tie - y.tie;
  const onSide = (side: number): number[] => nodes.map((_, i) => i).filter((i) => nodes[i].side === side);
  // From an exit, along the meridian to the next node, through the pole if none.
  const walk = (i: number, part: LonLatZ[]): number | null => {
    const e = nodes[i];
    const north = e.side === 180;
    const ahead = onSide(e.side).filter((j) => (north ? key(nodes[j], e) > 0 : key(nodes[j], e) < 0));
    let next: number | undefined;
    if (ahead.length > 0) {
      next = ahead.reduce((a, b) => ((north ? key(nodes[b], nodes[a]) < 0 : key(nodes[b], nodes[a]) > 0) ? b : a), ahead[0]);
    } else {
      if (pole !== (north ? 1 : -1)) return null;
      part.push([e.side, 90 * pole, e.q[2]], [-e.side, 90 * pole, e.q[2]]);
      const other = onSide(-e.side);
      if (other.length === 0) return null;
      next = other.reduce((a, b) => ((north ? key(nodes[b], nodes[a]) > 0 : key(nodes[b], nodes[a]) < 0) ? b : a), other[0]);
    }
    return nodes[next].exit ? null : next;
  };
  const entries = nodes.map((_, i) => i).filter((i) => nodes[i].side !== 0 && !nodes[i].exit);
  if (entries.length === 0) return null;
  const done = new Set<number>();
  const parts: LonLatZ[][] = [];
  for (const s of entries) {
    if (done.has(s)) continue;
    const part: LonLatZ[] = [];
    let c = s;
    do {
      if (done.has(c)) return null;
      done.add(c);
      let i = c;
      while (!nodes[i].exit) {
        part.push(nodes[i].q);
        i = (i + 1) % nodes.length;
      }
      part.push(nodes[i].q);
      const next = walk(i, part);
      if (next === null) return null;
      c = next;
    } while (c !== s);
    parts.push(part);
  }
  return parts;
}
