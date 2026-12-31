/**
 * indoorPlanePair.ts: fits a parallel floor and ceiling to a single room, so a
 * scan a few degrees off level still gives its height. Input is the sample the
 * space report measures, in metres on each axis.
 *
 * Two inclined parallel surfaces cannot show whether the scan is tilted or the
 * room slopes. The thresholds decide when a fit is used. They do not state an
 * accuracy.
 */
export interface IndoorPlanePair {
  readonly method: 'parallel-planes-v1';
  /** Separation along the selected up axis at a fixed horizontal location. */
  readonly upAxisHeightM: number;
  /** Shortest distance between the fitted parallel planes. */
  readonly separationM: number;
  /** Unsigned angle of the common normal from the scan up axis. */
  readonly tiltDeg: number;
  /** Pooled up-axis RMS residual on the final inliers, not a height uncertainty. */
  readonly residualRmsM: number;
  /** Fraction of occupied grid cells with three or more inliers on each plane. */
  readonly supportFraction: number;
  readonly histogramHeightM: number;
}

interface Sample {
  readonly x: readonly number[];
  readonly y: readonly number[];
  readonly z: readonly number[];
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly width: number;
  readonly depth: number;
}

interface Plane {
  // z - minZ = a (x - minX) + b (y - minY) + c
  a: number;
  b: number;
  c: number;
}

const SIDE = 12;
const CELLS = SIDE * SIDE;
const MAX_SLOPE = Math.tan(10 * Math.PI / 180);
const INLIER_M = 0.018;

function cell(s: Sample, i: number): number {
  const col = Math.min(SIDE - 1, Math.floor(SIDE * (s.x[i] - s.minX) / s.width));
  const row = Math.min(SIDE - 1, Math.floor(SIDE * (s.y[i] - s.minY) / s.depth));
  return row * SIDE + col;
}

function residual(s: Sample, i: number, p: Plane): number {
  return (s.z[i] - s.minZ) - p.a * (s.x[i] - s.minX) - p.b * (s.y[i] - s.minY) - p.c;
}

/** Each cell gets one vote. Many returns on one table cannot win by density. */
function seed(s: Sample, indices: number[]): Plane | null {
  // Fixed sequence of triples over cells in row order. No global RNG state.
  let state = 6314;
  const pick = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return indices[Math.floor((state / 4294967296) * indices.length)];
  };
  let best: Plane | null = null;
  let votes = 0;
  for (let attempt = 0; attempt < 160; attempt++) {
    const i = pick(), j = pick(), k = pick();
    const dx = s.x[j] - s.x[i], dy = s.y[j] - s.y[i], dz = s.z[j] - s.z[i];
    const ex = s.x[k] - s.x[i], ey = s.y[k] - s.y[i], ez = s.z[k] - s.z[i];
    const det = dx * ey - ex * dy;
    if (Math.abs(det) < 0.025 * s.width * s.depth) continue;
    const a = (dz * ey - dy * ez) / det, b = (dx * ez - dz * ex) / det;
    if (Math.hypot(a, b) > MAX_SLOPE) continue;
    const p = { a, b, c: (s.z[i] - s.minZ) - a * (s.x[i] - s.minX) - b * (s.y[i] - s.minY) };
    let count = 0;
    for (const index of indices) if (Math.abs(residual(s, index, p)) < INLIER_M) count++;
    if (count > votes) { votes = count; best = p; }
  }
  return votes >= 0.45 * indices.length ? best : null;
}

/** Refine independently before testing parallelism. Keep the inlier centroids. */
function fit(s: Sample, initial: Plane) {
  let p = initial;
  let mx = 0, my = 0, mz = 0;
  for (const tolerance of [0.03, INLIER_M]) {
    let n = 0, xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
    mx = 0; my = 0; mz = 0;
    for (let i = 0; i < s.z.length; i++) {
      if (Math.abs(residual(s, i, p)) > tolerance) continue;
      const x = s.x[i] - s.minX, y = s.y[i] - s.minY, z = s.z[i] - s.minZ;
      n++;
      mx += x; my += y; mz += z;
      xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z;
    }
    if (n < Math.max(150, 0.05 * s.z.length)) return null;
    mx /= n; my /= n; mz /= n;
    xx -= n * mx * mx; xy -= n * mx * my; yy -= n * my * my;
    xz -= n * mx * mz; yz -= n * my * mz;
    const det = xx * yy - xy * xy;
    if (!(det > 1e-6 * (n * s.width * s.depth) ** 2)) return null;
    const a = (xz * yy - xy * yz) / det, b = (xx * yz - xy * xz) / det;
    if (!(Math.hypot(a, b) <= MAX_SLOPE)) return null;
    p = { a, b, c: mz - a * mx - b * my };
  }
  return { ...p, mx, my, mz };
}

/** Called only after the interior, scale, floor, ceiling and storey gates. */
export function indoorPlanePair(s: Sample, histogramHeightM: number): IndoorPlanePair | null {
  if (s.z.length < 800 || s.width < 1 || s.depth < 1) return null;
  const bottom = new Int32Array(CELLS).fill(-1);
  const top = new Int32Array(CELLS).fill(-1);
  for (let i = 0; i < s.z.length; i++) {
    const j = cell(s, i);
    if (bottom[j] < 0 || s.z[i] < s.z[bottom[j]]) bottom[j] = i;
    if (top[j] < 0 || s.z[i] > s.z[top[j]]) top[j] = i;
  }
  const lower = Array.from(bottom).filter(i => i >= 0);
  if (lower.length < 48) return null;
  const lowSeed = seed(s, lower);
  const highSeed = seed(s, Array.from(top).filter(i => i >= 0));
  if (!lowSeed || !highSeed) return null;
  const low = fit(s, lowSeed), high = fit(s, highSeed);
  if (!low || !high) return null;

  // At most 25 mm of disagreement in predicted separation across the box.
  // A pitched roof above a flat floor must not inherit the floor's tilt.
  if (Math.abs(low.a - high.a) * s.width + Math.abs(low.b - high.b) * s.depth > 0.025) return null;
  const a = (low.a + high.a) / 2, b = (low.b + high.b) / 2;
  const plane = { a, b, c: low.mz - a * low.mx - b * low.my };
  const h = high.mz - a * high.mx - b * high.my - plane.c;
  if (!(h >= 1.8 && h <= 8)) return null;

  const floors = new Uint32Array(CELLS), ceilings = new Uint32Array(CELLS);
  // Search for another broad level in overlapping 10 cm bands. Exclude
  // perimeter cells: in a rotated room, wall returns alone can reach half
  // of the occupied cells at almost every height. One vote per cell per band.
  const interior = new Uint8Array(CELLS);
  let inside = 0;
  for (let j = SIDE; j < CELLS - SIDE; j++) {
    if (j % SIDE === 0 || j % SIDE === SIDE - 1) continue;
    if (bottom[j] < 0 || bottom[j - 1] < 0 || bottom[j + 1] < 0
      || bottom[j - SIDE] < 0 || bottom[j + SIDE] < 0) continue;
    interior[j] = 1;
    inside++;
  }
  if (inside < 20) return null;
  const bands = Math.ceil(h / 0.05) + 1;
  const seen = new Uint8Array(bands * CELLS);
  const counts = new Uint8Array(bands);
  let outside = 0, inliers = 0, sumSq = 0;
  for (let i = 0; i < s.z.length; i++) {
    const z = residual(s, i, plane);
    const j = cell(s, i);
    if (z < -0.05 || z > h + 0.05) outside++;
    const e = z < h / 2 ? z : z - h;
    if (Math.abs(e) <= INLIER_M) {
      if (z < h / 2) floors[j]++;
      else ceilings[j]++;
      sumSq += e * e;
      inliers++;
    } else if (interior[j] && z > 0.06 && z < h - 0.06) {
      const band = Math.floor(z / 0.05);
      for (let k = band - 1; k <= band; k++) {
        const offset = k * CELLS + j;
        if (seen[offset]) continue;
        seen[offset] = 1;
        if (++counts[k] >= 0.45 * inside) return null;
      }
    }
  }
  if (outside > 0.01 * s.z.length || inliers === 0) return null;
  let paired = 0, insidePaired = 0;
  for (let j = 0; j < CELLS; j++) {
    if (floors[j] < 3 || ceilings[j] < 3) continue;
    paired++;
    insidePaired += interior[j];
  }
  const supportFraction = paired / lower.length;
  if (supportFraction < 0.55 || insidePaired < Math.max(20, 0.55 * inside)) return null;
  const residualRmsM = Math.sqrt(sumSq / inliers);
  if (residualRmsM > 0.01) return null;
  return {
    method: 'parallel-planes-v1',
    upAxisHeightM: h,
    separationM: h / Math.hypot(1, a, b),
    tiltDeg: Math.atan(Math.hypot(a, b)) * 180 / Math.PI,
    residualRmsM, supportFraction, histogramHeightM,
  };
}
