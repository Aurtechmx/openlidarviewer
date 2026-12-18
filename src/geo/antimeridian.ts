/**
 * Lines and rings across the 180° meridian (the antimeridian).
 *
 * Shared by the contour GeoJSON and the measurement GeoJSON and KML writers,
 * so every export splits a line or a ring at ±180° by one rule (RFC 7946
 * section 3.1.9). Pure functions: no I/O, no DOM.
 */

/** A position: longitude and latitude in degrees, and a height. */
export type LonLatZ = [number, number, number];

/**
 * Split a line of continuous longitudes at the antimeridian (RFC 7946 section
 * 3.1.9). Each crossing ends one part at +/-180 and starts the next at the
 * opposite sign, with latitude and height interpolated linearly in degrees.
 * Every part is wrapped into -180 to 180. A line that never crosses comes back
 * as one part, unchanged.
 */
export function splitAtAntimeridian(line: readonly LonLatZ[]): LonLatZ[][] {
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
      for (let k = ka; k !== kb; k += kb > ka ? 1 : -1) {
        const east = kb > ka;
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
 */
export function unwrapLongitudes(line: readonly LonLatZ[]): LonLatZ[] {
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
 * encircles a pole) or the ring spans 360° of longitude or more.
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
