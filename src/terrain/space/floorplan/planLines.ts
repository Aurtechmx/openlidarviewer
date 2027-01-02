/**
 * planLines.ts: straight walls of a rectilinear interior, from the scan.
 *
 * Furniture hides walls at sitting height, so walls are read from a band just
 * under the lowest ceiling. Every wall face is fitted as one line along one of
 * the building's two directions, and facing lines are paired into a wall with
 * its measured thickness. The heights below the band find the openings. Walls at
 * other angles are then looked for in the points left over.
 *
 * All lengths are metres. Coordinates are in the building frame: `u` and `v`
 * run along the two wall directions, turned by `thetaRad` from the scan's axes.
 */

/** A wall along `u` (axis 0) or `v` (axis 1), between two offsets on the other axis. */
export interface PlanWall {
  readonly axis: 0 | 1;
  readonly from: number;
  readonly to: number;
  readonly low: number;
  readonly high: number;
  /** False when only one face was scanned: the thickness is then unknown. */
  readonly bothFaces: boolean;
  /** The scanned face of a one-face wall. */
  readonly face: number;
}

export interface PlanOpening {
  readonly axis: 0 | 1;
  readonly from: number;
  readonly to: number;
  readonly low: number;
  readonly high: number;
  readonly kind: 'door' | 'window';
  /** The scan sees through it: an open door or a bare opening. */
  readonly open: boolean;
}

/** A straight wall at another angle than the two main directions. */
export interface AngledWall {
  /** The corners of the drawn strip, convex and counter-clockwise. */
  readonly ring: readonly (readonly [number, number])[];
  /** The two ends of its scanned face. */
  readonly face: readonly [readonly [number, number], readonly [number, number]];
  readonly bothFaces: boolean;
}

export interface PlanLines {
  readonly thetaRad: number;
  readonly walls: readonly PlanWall[];
  readonly angled: readonly AngledWall[];
  readonly openings: readonly PlanOpening[];
  /** The band the walls were read from, above the floor. */
  readonly bandLowM: number;
  readonly bandHighM: number;
  /** Median distance of the wall points from their fitted lines. */
  readonly residualM: number;
  /** Share of the band's points that lie on a drawn wall. */
  readonly explained: number;
}

/** Drawn thickness of a wall with one scanned face. */
export const ONE_FACE_M = 0.04;

const LINE_BIN_M = 0.02;
/** Half the width of the strip a line collects its points from. */
const STRIP_M = 0.03;
const MIN_LINE_M = 0.4;
/** The count grid of a building about 245 m square. A larger one is traced. */
const MAX_LINE_CELLS = 6e7;
/** A line runs on across a break up to this long. */
const MAX_BREAK_M = 0.3;
/** Point density on a wall face over the density on its emptier side. */
const STANDS_OUT = 4;
const MIN_WALL_M = 0.05;
const MAX_WALL_M = 0.45;
/** Ends this near a crossing wall are taken to it. */
const JOIN_M = 0.35;
/** An end this far past a crossing wall is cut back to it. */
const OVERSHOOT_M = 0.2;
/** Walls that touch are kept when they add up to this much. */
const MIN_GROUP_M = 3;

interface Line { offset: number; from: number; to: number; cells: number; residual: number }

/** Height bins, in metres. */
const HEIGHT_BIN_M = 0.05;

/** How many heights fall in each of `size` bins from `base` up. */
function heightCounts(h: Iterable<number>, base: number, size: number): Float64Array {
  const hist = new Float64Array(size);
  for (const value of h) {
    const b = Math.floor((value - base) / HEIGHT_BIN_M);
    if (b >= 0 && b < size) hist[b]++;
  }
  return hist;
}

/** The band under the lowest ceiling, from heights above the floor. */
export function highBand(h: Iterable<number>): { low: number; high: number } {
  const hist = heightCounts(h, 0, 80);
  const walls = hist.slice(24, 40).sort()[8];
  let ceiling = 2.45;
  for (let b = 40; b < 79; b++) {
    if (hist[b] >= 2.5 * Math.max(walls, 1) && hist[b] >= hist[b + 1]) { ceiling = b * HEIGHT_BIN_M; break; }
  }
  const high = Math.min(ceiling - 0.1, 2.6);
  return { low: high - 0.4, high };
}

/**
 * The broad surface within 0.5 m of height 0, or null when there is none. The
 * ground floor of a tall building can hold too small a share of all points to
 * stand out in the whole scan, and still be a clear surface at its own height.
 */
export function surfaceNearZero(h: Iterable<number>): number | null {
  const base = -0.5;
  const hist = heightCounts(h, base, 44);
  const middle = hist.slice().sort()[22];
  let top = 0;
  for (let b = 1; b < 20; b++) if (hist[b] > hist[top]) top = b;
  return middle > 0 && hist[top] >= 2 * middle ? base + (top + 0.5) * HEIGHT_BIN_M : null;
}

/** A floor above outside ground, or above a lower half level, is looked for this far up. */
const UPPER_FLOOR_M = [1, 2.2] as const;
/** A surface with another one this close above it is a ceiling with its slab. */
const SLAB_M = 0.6;

/** Heights a floor may lie at: the lowest surface, then other broad surfaces a short way above it. */
export function floorCandidates(h: Iterable<number>): number[] {
  const hist = heightCounts(h, 0, 80);
  const middle = hist.slice().sort()[40];
  const out = [0];
  const surface = (b: number): boolean => hist[b] >= 2 * Math.max(middle, 1) && hist[b] >= hist[b - 1] && hist[b] > hist[b + 1];
  const slab = Math.round(SLAB_M / HEIGHT_BIN_M);
  for (let b = Math.round(UPPER_FLOOR_M[0] / HEIGHT_BIN_M); b < UPPER_FLOOR_M[1] / HEIGHT_BIN_M; b++) {
    const ceiling = Array.from({ length: slab - 1 }, (_, k) => b + 2 + k).some(surface);
    if (surface(b) && !ceiling) out.push((b + 0.5) * HEIGHT_BIN_M);
  }
  return out;
}

/**
 * The angle in [0, 90°) that lines the points up best with two perpendicular
 * axes, or null when no angle stands out. With `offAxisDeg`, the best angle at
 * least that far from the axes the points are given in.
 */
export function wallDirection(x: ArrayLike<number>, y: ArrayLike<number>, offAxisDeg = 0): number | null {
  const n = x.length;
  const step = Math.max(1, Math.floor(n / 20000));
  const score = (deg: number, bin: number): number => {
    if (offAxisDeg > 0 && (deg < offAxisDeg || deg > 90 - offAxisDeg)) return 0;
    const c = Math.cos((deg * Math.PI) / 180);
    const s = Math.sin((deg * Math.PI) / 180);
    let sum = 0;
    for (const [a, b] of [[c, s], [-s, c]]) {
      const hist = new Map<number, number>();
      for (let i = 0; i < n; i += step) {
        const k = Math.floor((a * x[i] + b * y[i]) / bin);
        hist.set(k, (hist.get(k) ?? 0) + 1);
      }
      for (const v of hist.values()) sum += v * v;
    }
    return sum;
  };
  const coarse = Array.from({ length: 90 }, (_, d) => score(d, 0.04));
  let best = coarse.indexOf(Math.max(...coarse));
  let top = coarse[best];
  const middle = [...coarse].sort((a, b) => a - b)[45];
  // Finer steps need finer bins: a 4 cm bin cannot tell a quarter of a degree on a short wall.
  for (const [pass, [width, bin]] of ([[0.5, 0.04], [0.1, 0.02], [0.02, 0.01]] as const).entries()) {
    const centre = best;
    let peak = -1;
    for (let k = -8; k <= 8; k++) {
      const s = score(centre + k * width, bin);
      if (s > peak) { peak = s; best = centre + k * width; }
    }
    // Only the first pass counts in the coarse pass's bins.
    if (pass === 0) top = Math.max(top, peak);
  }
  return offAxisDeg > 0 || top >= 2 * middle ? (((best % 90) + 90) % 90) * (Math.PI / 180) : null;
}

/** Straight lines at constant `across`, strongest first. */
function findLines(along: Float64Array, across: Float64Array, cell: number): Line[] {
  let a0 = Infinity; let a1 = -Infinity; let c0 = Infinity; let c1 = -Infinity;
  for (let i = 0; i < along.length; i++) {
    a0 = Math.min(a0, along[i]); a1 = Math.max(a1, along[i]);
    c0 = Math.min(c0, across[i]); c1 = Math.max(c1, across[i]);
  }
  const cols = Math.ceil((a1 - a0) / cell) + 1;
  const rows = Math.ceil((c1 - c0) / LINE_BIN_M) + 1;
  if (!Number.isFinite(cols * rows) || cols * rows > MAX_LINE_CELLS) return [];
  const count = new Uint16Array(cols * rows);
  const at = (i: number): number => Math.floor((across[i] - c0) / LINE_BIN_M) * cols + Math.floor((along[i] - a0) / cell);
  for (let i = 0; i < along.length; i++) if (count[at(i)] < 65535) count[at(i)]++;

  const gap = Math.round(MAX_BREAK_M / cell);
  /** The strongest run in the strip of three rows around `r`. */
  const bestRun = (r: number): { r: number; c0: number; c1: number; cells: number; mass: number } | null => {
    let best: { r: number; c0: number; c1: number; cells: number; mass: number } | null = null;
    let start = -1; let last = -1; let cells = 0; let mass = 0;
    const close = (): void => {
      const length = last - start + 1;
      if (start >= 0 && length * cell >= MIN_LINE_M && cells >= 0.55 * length && (!best || mass > best.mass)) {
        best = { r, c0: start, c1: last, cells, mass };
      }
      start = -1; cells = 0; mass = 0;
    };
    for (let c = 0; c < cols; c++) {
      let k = count[r * cols + c];
      if (r > 0) k += count[(r - 1) * cols + c];
      if (r < rows - 1) k += count[(r + 1) * cols + c];
      if (k > 0) {
        if (start >= 0 && c - last > gap) close();
        if (start < 0) start = c;
        last = c; cells++; mass += Math.min(k, 12);
      }
    }
    close();
    return best;
  };

  const runs = Array.from({ length: rows }, (_, r) => bestRun(r));
  const lines: Line[] = [];
  const order = Array.from(along.keys()).sort((p, q) => across[p] - across[q]);
  const sorted = order.map((i) => across[i]);
  const lowerBound = (v: number): number => {
    let lo = 0; let hi = sorted.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; }
    return lo;
  };
  for (let guard = 0; guard < 400; guard++) {
    let top = -1;
    for (let r = 0; r < rows; r++) if (runs[r] && (top < 0 || runs[r]!.mass > runs[top]!.mass)) top = r;
    if (top < 0) break;
    const run = runs[top]!;
    const from = a0 + run.c0 * cell;
    const to = a0 + (run.c1 + 1) * cell;
    const centre = c0 + (run.r + 0.5) * LINE_BIN_M;
    const near: number[] = [];
    for (let k = lowerBound(centre - STRIP_M); k < sorted.length && sorted[k] <= centre + STRIP_M; k++) {
      const u = along[order[k]];
      if (u >= from && u <= to) near.push(sorted[k]);
    }
    const offset = near[near.length >> 1] ?? centre;
    const off = near.map((v) => Math.abs(v - offset)).sort((p, q) => p - q);
    // A wall face stands out from both sides or from the open side. Clutter is as dense beside the line as on it.
    const within = (lo: number, hi: number): number => {
      let k = 0;
      for (let i = lowerBound(lo); i < sorted.length && sorted[i] <= hi; i++) if (along[order[i]] >= from && along[order[i]] <= to) k++;
      return k / (hi - lo);
    };
    const on = within(offset - 0.025, offset + 0.025);
    const beside = Math.min(within(offset - 0.1, offset - 0.04), within(offset + 0.04, offset + 0.1));
    if (on >= STANDS_OUT * beside) lines.push({ offset, from, to, cells: run.cells, residual: off[off.length >> 1] ?? 0 });
    // Take the line's points out, with the ones just beside it.
    const r0 = Math.max(0, Math.floor((offset - 0.05 - c0) / LINE_BIN_M));
    const r1 = Math.min(rows - 1, Math.floor((offset + 0.05 - c0) / LINE_BIN_M));
    for (let r = r0; r <= r1; r++) count.fill(0, r * cols + run.c0, r * cols + run.c1 + 1);
    for (let r = Math.max(0, r0 - 1); r <= Math.min(rows - 1, r1 + 1); r++) runs[r] = bestRun(r);
  }
  return lines;
}

const overlap = (a: { from: number; to: number }, b: { from: number; to: number }): number =>
  Math.min(a.to, b.to) - Math.max(a.from, b.from);

/** Facing lines become a wall with both faces. The rest keep one face. */
function pairLines(lines: readonly Line[], axis: 0 | 1): PlanWall[] {
  const pairs: { a: Line; b: Line; t: number }[] = [];
  for (const a of lines) for (const b of lines) {
    const t = b.offset - a.offset;
    if (t >= MIN_WALL_M && t <= MAX_WALL_M && overlap(a, b) >= 0.5 * Math.min(a.to - a.from, b.to - b.from)) pairs.push({ a, b, t });
  }
  pairs.sort((p, q) => p.t - q.t);
  const free = new Map(lines.map((l) => [l, [{ from: l.from, to: l.to }]]));
  const walls: PlanWall[] = [];
  const cut = (l: Line, from: number, to: number): void => {
    free.set(l, free.get(l)!.flatMap((s) => [{ from: s.from, to: Math.min(s.to, from) }, { from: Math.max(s.from, to), to: s.to }]
      .filter((p) => p.to - p.from > 0.02)));
  };
  for (const { a, b } of pairs) {
    for (const s of free.get(a)!) for (const q of free.get(b)!) {
      if (overlap(s, q) < 0.2) continue;
      // One face runs longer than the other round a corner.
      const near = (p: number, o: number): boolean => Math.abs(p - o) <= MAX_WALL_M + 0.15;
      const from = near(s.from, q.from) ? Math.min(s.from, q.from) : Math.max(s.from, q.from);
      const to = near(s.to, q.to) ? Math.max(s.to, q.to) : Math.min(s.to, q.to);
      walls.push({ axis, from, to, low: a.offset, high: b.offset, bothFaces: true, face: a.offset });
      cut(a, from, to);
      cut(b, from, to);
    }
  }
  for (const [l, parts] of free) for (const s of parts) {
    if (s.to - s.from < MIN_LINE_M) continue;
    walls.push({ axis, from: s.from, to: s.to, low: l.offset - ONE_FACE_M / 2, high: l.offset + ONE_FACE_M / 2, bothFaces: false, face: l.offset });
  }
  return walls;
}

/** Whether two walls meet, cross, or run on from each other. */
function touch(a: PlanWall, b: PlanWall): boolean {
  if (a.axis === b.axis) return overlap(a, b) > -JOIN_M && Math.max(a.low - b.high, b.low - a.high) <= 0.05;
  return a.from - JOIN_M <= b.high && a.to + JOIN_M >= b.low && b.from - JOIN_M <= a.high && b.to + JOIN_M >= a.low;
}

/** Drop groups of touching pieces that add up to little: a lamp, a sign, a curtain rail. */
function dropLoose(walls: readonly (PlanWall | AngledRun)[]): { main: PlanWall[]; angled: AngledRun[] } {
  const left = new Set(walls);
  const main: PlanWall[] = [];
  const angled: AngledRun[] = [];
  const meet = (a: PlanWall | AngledRun, b: PlanWall | AngledRun): boolean => {
    if ('dir' in a) return touchAngled(a, b);
    return 'dir' in b ? touchAngled(b, a) : touch(a, b);
  };
  for (const first of walls) {
    if (!left.delete(first)) continue;
    const group = [first];
    for (const piece of group) for (const w of left) if (meet(piece, w)) { left.delete(w); group.push(w); }
    if (group.reduce((sum, w) => sum + w.to - w.from, 0) < MIN_GROUP_M) continue;
    for (const w of group) if ('dir' in w) angled.push(w); else main.push(w);
  }
  return { main, angled };
}

/** Bring wall ends to the walls they meet, so corners close and do not overshoot. */
function joinEnds(walls: readonly PlanWall[]): PlanWall[] {
  return walls.map((w) => {
    let { from, to } = w;
    let nearFrom = JOIN_M; let nearTo = JOIN_M;
    for (const c of walls) {
      if (c.axis === w.axis || c.from - JOIN_M > w.high || c.to + JOIN_M < w.low) continue;
      const atFrom = Math.max(c.low - w.from, w.from - c.high, 0);
      const atTo = Math.max(c.low - w.to, w.to - c.high, 0);
      if (atFrom < nearFrom && w.from >= c.low - OVERSHOOT_M) { nearFrom = atFrom; from = c.low; }
      if (atTo < nearTo && w.to <= c.high + OVERSHOOT_M) { nearTo = atTo; to = c.high; }
    }
    return to > from ? { ...w, from, to } : w;
  });
}

/** A return this near the floor's height is on it. */
const FLOOR_M = 0.12;
/** A room's own floor may lie this far above or below the main floor: a step or two. */
export const FLOOR_STEP_M = 0.4;

/** Height bands above the floor: under a sill, two at eye height, and over a door head. */
const BANDS = [[0.25, 0.8], [0.9, 1.3], [1.35, 1.8], [2.12, 2.6]] as const;
const [SILL, MID, UPPER, HEAD] = [0, 1, 2, 3];
const STEP_M = 0.05;
const FINE_M = 0.02;
const MIN_OPENING_M = 0.55;
const MAX_OPENING_M = 3.5;
/** The widest gap in a wall that is taken for a doorway with no wall over it. */
const MAX_DOORWAY_M = 1.5;

/** Which cells hold returns, by height band, looked up along and across a wall axis. */
class Seen {
  private readonly sets = BANDS.map(() => [new Set<number>(), new Set<number>()]);
  /** Returns on the floor, then returns up to a step above or below it. */
  private readonly floor = [0, 1].map(() => [new Set<number>(), new Set<number>()]);
  private static key(along: number, across: number): number {
    return Math.floor(along / STEP_M) * 1000003 + Math.floor(across / FINE_M);
  }
  add(u: number, v: number, h: number): void {
    if (Math.abs(h) <= FLOOR_STEP_M) {
      const [alongU, alongV] = this.floor[Math.abs(h) < FLOOR_M ? 0 : 1];
      alongU.add(Seen.key(u, v)); alongV.add(Seen.key(v, u));
      if (Math.abs(h) < FLOOR_M) return;
    }
    const z = BANDS.findIndex(([lo, hi]) => h >= lo && h <= hi);
    if (z >= 0) { this.sets[z][0].add(Seen.key(u, v)); this.sets[z][1].add(Seen.key(v, u)); }
  }
  private static any(set: Set<number>, along: number, from: number, to: number): boolean {
    for (let c = from; c <= to + 1e-9; c += FINE_M) if (set.has(Seen.key(along, c))) return true;
    return false;
  }
  hit(axis: 0 | 1, band: number, along: number, from: number, to: number): boolean {
    return Seen.any(this.sets[band][axis], along, from, to);
  }
  floorAt(axis: 0 | 1, along: number, from: number, to: number, step = false): boolean {
    return Seen.any(this.floor[step ? 1 : 0][axis], along, from, to);
  }
}

const FACE_M = 0.035;

/** The side of a face the room is on: +1 above it, -1 below it. */
function roomSide(seen: Seen, axis: 0 | 1, face: number, from: number, to: number): 1 | -1 {
  const sides = (step: boolean): [number, number] => {
    let above = 0; let below = 0;
    for (let a = from + STEP_M / 2; a < to; a += STEP_M) {
      if (seen.floorAt(axis, a, face + 0.06, face + 0.5, step)) above++;
      if (seen.floorAt(axis, a, face - 0.5, face - 0.06, step)) below++;
    }
    return [above, below];
  };
  let [above, below] = sides(false);
  // The room's own floor can lie a step off the main floor.
  if (above === below) [above, below] = sides(true);
  return above >= below ? 1 : -1;
}

/** Doors and windows in one face: wall over the head, none at eye height, nothing standing in front. */
function faceOpenings(seen: Seen, w: PlanWall, face: number, side: 1 | -1): PlanOpening[] {
  const steps: { a: number; gap: boolean; sill: boolean; head: boolean; front: boolean; through: boolean }[] = [];
  for (let a = w.from + STEP_M / 2; a < w.to; a += STEP_M) {
    const on = (z: number): boolean => seen.hit(w.axis, z, a, face - FACE_M, face + FACE_M);
    const near = side > 0 ? [face + 0.08, face + 0.5] : [face - 0.5, face - 0.08];
    // A wall with one scanned face can be this thick behind it, and a closed leaf can stand anywhere in that depth.
    let inside = [w.low - FACE_M, w.high + FACE_M];
    if (!w.bothFaces) inside = side > 0 ? [face - MAX_WALL_M - FACE_M, face + FACE_M] : [face - FACE_M, face + MAX_WALL_M + FACE_M];
    steps.push({
      a, gap: !on(UPPER), sill: on(SILL), head: on(HEAD),
      front: seen.hit(w.axis, UPPER, a, near[0], near[1]) || seen.hit(w.axis, MID, a, near[0], near[1]),
      through: !seen.hit(w.axis, MID, a, inside[0], inside[1]) && !seen.hit(w.axis, UPPER, a, inside[0], inside[1]),
    });
  }
  const out: PlanOpening[] = [];
  let i = 0;
  while (i < steps.length) {
    if (!steps[i].gap) { i++; continue; }
    let j = i;
    for (let k = i + 1; k < steps.length && k - j <= 2; k++) if (steps[k].gap) j = k;
    const run = steps.slice(i, j + 1);
    const share = (f: (t: (typeof run)[number]) => boolean): number => run.filter(f).length / run.length;
    const from = run[0].a - STEP_M / 2; const to = run.at(-1)!.a + STEP_M / 2;
    const wide = to - from >= MIN_OPENING_M && to - from <= MAX_OPENING_M;
    if (wide && share((t) => t.head) >= 0.6 && share((t) => t.front) <= 0.3) {
      const sill = share((t) => t.sill);
      let kind: PlanOpening['kind'] | null = null;
      if (sill >= 0.6) kind = 'window';
      else if (sill <= 0.35) kind = 'door';
      if (kind) out.push({ axis: w.axis, from, to, low: w.low, high: w.high, kind, open: share((t) => t.through) >= 0.7 });
    }
    i = j + 1;
  }
  return out;
}

/** Two runs of one wall with a door's width between them are one wall with a doorway, or a window over a sill, that reaches the ceiling. */
function bridgeDoorways(walls: readonly PlanWall[], seen: Seen, openings: PlanOpening[]): PlanWall[] {
  const out = [...walls];
  for (let i = 0; i < out.length; i++) for (let j = 0; j < out.length; j++) {
    const a = out[i]; const b = out[j];
    if (i === j || a.axis !== b.axis || a.bothFaces !== b.bothFaces) continue;
    if (Math.abs(a.low - b.low) > 0.05 || Math.abs(a.high - b.high) > 0.05) continue;
    const gap = b.from - a.to;
    if (gap < MIN_OPENING_M || gap > MAX_DOORWAY_M) continue;
    if (out.some((w) => w.axis !== a.axis && w.low < b.from && w.high > a.to && w.from - 0.1 < a.high && w.to + 0.1 > a.low)) continue;
    let blocked = 0; let sill = 0; let n = 0;
    for (let k = a.to + STEP_M; k < b.from - STEP_M; k += STEP_M) {
      n++;
      if (seen.hit(a.axis, SILL, k, a.low - FACE_M, a.high + FACE_M)) sill++;
      if (seen.hit(a.axis, MID, k, a.low - FACE_M, a.high + FACE_M) || seen.hit(a.axis, UPPER, k, a.low - FACE_M, a.high + FACE_M)) blocked++;
    }
    if (blocked > 2) continue;
    openings.push({ axis: a.axis, from: a.to, to: b.from, low: a.low, high: a.high, kind: sill >= 0.6 * n ? 'window' : 'door', open: true });
    out[i] = { ...a, to: b.to };
    out.splice(j, 1);
    return bridgeDoorways(out, seen, openings);
  }
  return out;
}

/** One opening per place, the widest reading of its two faces. */
function mergeOpenings(all: readonly PlanOpening[]): PlanOpening[] {
  const kept: PlanOpening[] = [];
  for (const o of [...all].sort((a, b) => (b.to - b.from) - (a.to - a.from))) {
    if (!kept.some((k) => k.axis === o.axis && overlap(k, o) > 0 && k.low - 0.3 < o.high && k.high + 0.3 > o.low)) kept.push(o);
  }
  return kept;
}

/** A wall at another angle is at least this long. An open door leaf is shorter. */
const MIN_ANGLED_M = 1;
/** From one end to the other it moves at least this far off each main direction. A line grazing furniture moves less. */
const MIN_SHIFT_M = 0.45;
const OFF_AXIS_DEG = 5;
/** A main line shorter than this can be a step of a slanted wall. */
const SHORT_LINE_M = 1;
const MAX_ANGLES = 8;

interface PlanPoints { readonly u: Float64Array; readonly v: Float64Array; readonly h: ArrayLike<number> }

/** An angled wall in its own frame: `dir` runs along it and `side` across it. */
interface AngledRun {
  readonly dir: Pair;
  readonly side: Pair;
  readonly from: number;
  readonly to: number;
  readonly low: number;
  readonly high: number;
  readonly face: number;
  readonly bothFaces: boolean;
}
type Pair = readonly [number, number];

const onRun = (w: AngledRun, x: number, y: number): boolean => {
  const r = x * w.dir[0] + y * w.dir[1];
  const o = x * w.side[0] + y * w.side[1];
  return r >= w.from - 0.05 && r <= w.to + 0.05 && o >= w.low - 0.05 && o <= w.high + 0.05;
};

/** Straight walls at other angles among the band points `pool`. Each must stand below the band too. */
function findAngled(pool: number[], all: PlanPoints): AngledRun[] {
  const out: AngledRun[] = [];
  let rest = pool;
  for (let pass = 0; pass < MAX_ANGLES && rest.length >= 100; pass++) {
    const t = wallDirection(rest.map((i) => all.u[i]), rest.map((i) => all.v[i]), OFF_AXIS_DEG);
    if (t === null) break;
    const c = Math.cos(t); const s = Math.sin(t);
    const a = Float64Array.from(rest, (i) => c * all.u[i] + s * all.v[i]);
    const b = Float64Array.from(rest, (i) => -s * all.u[i] + c * all.v[i]);
    const long = (l: Line): boolean => l.to - l.from >= MIN_ANGLED_M;
    const runs = [...pairLines(findLines(a, b, STEP_M).filter(long), 0), ...pairLines(findLines(b, a, STEP_M).filter(long), 1)]
      .filter((w) => w.to - w.from >= MIN_ANGLED_M)
      .map((w): AngledRun => ({ ...w, dir: w.axis === 0 ? [c, s] : [-s, c], side: w.axis === 0 ? [-s, c] : [c, s] }));
    if (runs.length === 0) break;
    for (const w of runs) {
      const standing = new Set<number>();
      let above = 0; let below = 0;
      for (let i = 0; i < all.h.length; i++) {
        const r = all.u[i] * w.dir[0] + all.v[i] * w.dir[1];
        if (r < w.from || r > w.to) continue;
        const o = all.u[i] * w.side[0] + all.v[i] * w.side[1];
        if (all.h[i] >= BANDS[MID][0] && all.h[i] <= BANDS[UPPER][1] && o >= w.low - FACE_M && o <= w.high + FACE_M) standing.add(Math.floor((r - w.from) / STEP_M));
        if (Math.abs(all.h[i]) >= FLOOR_M) continue;
        if (o > w.face + 0.06 && o < w.face + 0.5) above++;
        if (o < w.face - 0.06 && o > w.face - 0.5) below++;
      }
      if (standing.size * STEP_M < 0.5 * (w.to - w.from)) continue;
      if ((w.to - w.from) * Math.min(Math.abs(w.dir[0]), Math.abs(w.dir[1])) < MIN_SHIFT_M) continue;
      if (w.bothFaces) out.push(w);
      else if (above >= below) out.push({ ...w, low: w.face - ONE_FACE_M, high: w.face });
      else out.push({ ...w, low: w.face, high: w.face + ONE_FACE_M });
    }
    rest = rest.filter((i) => !runs.some((w) => onRun(w, all.u[i], all.v[i])));
  }
  return out;
}

interface Meeting { readonly face: number; readonly far: number; readonly wall: PlanWall | null }

/** The part of a convex ring on the near side of a wall's far face, for a strip that runs along `d` into it. */
function clipAt(ring: readonly Pair[], { wall }: Meeting, d: Pair): Pair[] {
  if (!wall) return [...ring];
  const across = wall.axis === 0 ? 1 : 0;
  const sign = Math.sign(d[across]);
  const past = (p: Pair): number => sign * (p[across] - (sign > 0 ? wall.high : wall.low));
  return ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const [a, b] = [past(p), past(q)];
    const cut: Pair[] = a < 0 !== b < 0 && a !== b ? [[p[0] + ((q[0] - p[0]) * a) / (a - b), p[1] + ((q[1] - p[1]) * a) / (a - b)]] : [];
    return a <= 0 ? [p, ...cut] : cut;
  });
}

/** Where the line through `p` along `d` meets a wall, in metres along `d`: its face and its far side. */
function meets(p: Pair, d: Pair, w: PlanWall): Meeting | null {
  const across = w.axis === 0 ? 1 : 0;
  const at = (offset: number): number => (offset - p[across]) / d[across];
  const [low, high] = [at(w.low), at(w.high)];
  const along = p[w.axis] + (d[w.axis] * (low + high)) / 2;
  if (!Number.isFinite(along) || along < w.from - JOIN_M || along > w.to + JOIN_M) return null;
  const nearer = Math.abs(low) < Math.abs(high) ? low : high;
  return { face: w.bothFaces ? nearer : at(w.face), far: Math.max(low, high), wall: w };
}

/** The drawn strip of a run, with its ends taken to the main walls they meet. */
function drawAngled(w: AngledRun, main: readonly PlanWall[]): AngledWall {
  const point = (r: number, o: number): Pair => [r * w.dir[0] + o * w.side[0], r * w.dir[1] + o * w.side[1]];
  const reach = (end: Pair, d: Pair): Meeting => {
    let best: Meeting = { face: Infinity, far: 0, wall: null };
    for (const m of main) {
      const hit = meets(end, d, m);
      if (hit && Math.abs(hit.face) <= JOIN_M && Math.abs(hit.face) < Math.abs(best.face)) best = hit;
    }
    return Number.isFinite(best.face) ? best : { face: 0, far: 0, wall: null };
  };
  const back: Pair = [-w.dir[0], -w.dir[1]];
  const before = reach(point(w.from, w.face), back);
  const after = reach(point(w.to, w.face), w.dir);
  // The strip runs on to the far side of the wall it meets. The face ends at that wall's face.
  const from = w.from - Math.max(before.far, 0); const to = w.to + Math.max(after.far, 0);
  const ring = clipAt(clipAt([point(from, w.low), point(to, w.low), point(to, w.high), point(from, w.high)], before, back), after, w.dir);
  // Every strip runs counter-clockwise, so overlaps at a corner stay filled.
  if (w.dir[0] * w.side[1] - w.dir[1] * w.side[0] < 0) ring.reverse();
  return { ring, face: [point(w.from - before.face, w.face), point(w.to + after.face, w.face)], bothFaces: w.bothFaces };
}

/** The two ends of a wall's face. */
const faceEnds = (w: PlanWall | AngledRun): readonly [Pair, Pair] => {
  if ('dir' in w) {
    const end = (r: number): Pair => [r * w.dir[0] + w.face * w.side[0], r * w.dir[1] + w.face * w.side[1]];
    return [end(w.from), end(w.to)];
  }
  return w.axis === 0 ? [[w.from, w.face], [w.to, w.face]] : [[w.face, w.from], [w.face, w.to]];
};

/** Whether an angled run and another wall meet: an end of one lies near the other. */
function touchAngled(a: AngledRun, b: PlanWall | AngledRun): boolean {
  const toSegment = ([x, y]: Pair, [[ax, ay], [bx, by]]: readonly [Pair, Pair]): number => {
    const t = ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2);
    const k = Math.max(0, Math.min(1, t));
    return Math.hypot(ax + k * (bx - ax) - x, ay + k * (by - ay) - y);
  };
  const [p, q] = [faceEnds(a), faceEnds(b)];
  return p.some((e) => toSegment(e, q) <= JOIN_M) || q.some((e) => toSegment(e, p) <= JOIN_M);
}

/** Bring the ends of the main walls to the angled walls they meet. */
function joinAngled(walls: readonly PlanWall[], angled: readonly AngledWall[]): PlanWall[] {
  return walls.map((w) => {
    let { from, to } = w;
    const across = w.axis === 0 ? 1 : 0;
    for (const { face: [p, q] } of angled) {
      const t = (w.face - p[across]) / (q[across] - p[across]);
      const slack = JOIN_M / Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (!Number.isFinite(t) || t < -slack || t > 1 + slack) continue;
      const at = p[w.axis] + t * (q[w.axis] - p[w.axis]);
      if (at > to && at - to <= JOIN_M) to = at;
      if (at < from && from - at <= JOIN_M) from = at;
    }
    return { ...w, from, to };
  });
}

/**
 * The walls and openings, or null when the points show no main wall direction. `h` is the height above the floor.
 */
export function planLines(x: ArrayLike<number>, y: ArrayLike<number>, h: ArrayLike<number> & Iterable<number>): PlanLines | null {
  const band = highBand(h);
  const pick: number[] = [];
  for (let i = 0; i < h.length; i++) if (h[i] >= band.low && h[i] <= band.high) pick.push(i);
  if (pick.length < 200) return null;
  const found = wallDirection(pick.map((i) => x[i]), pick.map((i) => y[i]));
  if (found === null) return null;
  // The smaller turn of the two that square the plan to the page.
  const theta = found > Math.PI / 4 ? found - Math.PI / 2 : found;
  const c = Math.cos(theta); const s = Math.sin(theta);
  const all: PlanPoints = {
    u: Float64Array.from(h, (_, i) => c * x[i] + s * y[i]),
    v: Float64Array.from(h, (_, i) => -s * x[i] + c * y[i]),
    h,
  };
  const u = Float64Array.from(pick, (i) => all.u[i]);
  const v = Float64Array.from(pick, (i) => all.v[i]);
  const seen = new Seen();
  for (let i = 0; i < h.length; i++) seen.add(all.u[i], all.v[i], h[i]);

  // A wall carries returns lower down too. A beam, a lamp or a duct does not.
  const standing = (axis: 0 | 1) => (l: Line): boolean => {
    let on = 0; let n = 0;
    for (let a = l.from + STEP_M / 2; a < l.to; a += STEP_M) {
      n++;
      if (seen.hit(axis, MID, a, l.offset - FACE_M, l.offset + FACE_M) || seen.hit(axis, UPPER, a, l.offset - FACE_M, l.offset + FACE_M)) on++;
    }
    return on >= 0.25 * n;
  };
  let alongU = findLines(u, v, STEP_M).filter(standing(0));
  let alongV = findLines(v, u, STEP_M).filter(standing(1));
  // A slightly slanted wall also shows as a stair of short lines, so the points
  // of short lines count for the other angles too.
  const onLine = (a: number, b: number) => (l: Line): boolean =>
    l.to - l.from >= SHORT_LINE_M && a >= l.from - 0.05 && a <= l.to + 0.05 && Math.abs(b - l.offset) <= 0.05;
  const runs = findAngled(pick.filter((i) => !alongU.some(onLine(all.u[i], all.v[i])) && !alongV.some(onLine(all.v[i], all.u[i]))), all);
  const keep = (at: (along: number, offset: number) => Pair) => (l: Line): boolean => {
    if (l.to - l.from >= SHORT_LINE_M) return true;
    let n = 0; let on = 0;
    for (let a = l.from + STEP_M / 2; a < l.to; a += STEP_M) {
      n++;
      if (runs.some((w) => onRun(w, ...at(a, l.offset)))) on++;
    }
    return on < 0.6 * n;
  };
  alongU = alongU.filter(keep((a, o) => [a, o]));
  alongV = alongV.filter(keep((a, o) => [o, a]));
  if (alongU.length + alongV.length === 0) return null;
  // The strip of a one-face wall lies behind the scanned face, so rooms keep their measured size.
  const standingWalls = dropLoose([...pairLines(alongU, 0), ...pairLines(alongV, 1), ...runs]);
  const placed = standingWalls.main.map((w): PlanWall => {
    if (w.bothFaces) return w;
    return roomSide(seen, w.axis, w.face, w.from, w.to) > 0
      ? { ...w, low: w.face - ONE_FACE_M, high: w.face }
      : { ...w, low: w.face, high: w.face + ONE_FACE_M };
  });
  const openings: PlanOpening[] = [];
  const main = bridgeDoorways(joinEnds(placed), seen, openings);
  openings.push(...main.flatMap((w) => {
    if (w.bothFaces) return [...faceOpenings(seen, w, w.low, -1), ...faceOpenings(seen, w, w.high, 1)];
    return faceOpenings(seen, w, w.face, w.high === w.face ? 1 : -1);
  }));
  const left = pick.filter((i) => !main.some((w) => {
    const [a, b] = w.axis === 0 ? [all.u[i], all.v[i]] : [all.v[i], all.u[i]];
    return a >= w.from - 0.05 && a <= w.to + 0.05 && b >= w.low - 0.05 && b <= w.high + 0.05;
  }));
  const angled = standingWalls.angled.map((w) => drawAngled(w, main));
  const walls = joinAngled(main, angled);
  const off = left.filter((i) => !standingWalls.angled.some((w) => onRun(w, all.u[i], all.v[i]))).length;
  const residuals = [...alongU, ...alongV].map((l) => l.residual).sort((a, b) => a - b);
  return {
    thetaRad: theta, walls, angled, openings: mergeOpenings(openings), bandLowM: band.low, bandHighM: band.high,
    residualM: residuals[residuals.length >> 1], explained: 1 - off / u.length,
  };
}
