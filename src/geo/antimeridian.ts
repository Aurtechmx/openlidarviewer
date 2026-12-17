/**
 * Lines across the 180° meridian (the antimeridian).
 *
 * Shared by the contour GeoJSON and the measurement GeoJSON and KML writers,
 * so every export splits a line at ±180° by one rule (RFC 7946 section
 * 3.1.9). Pure functions: no I/O, no DOM.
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
