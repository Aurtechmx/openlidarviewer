/**
 * profileVisibility.ts
 *
 * Line of sight between two points over one height grid. The ray is a straight
 * line; the obstruction is one constant height per cell. Earth curvature,
 * refraction and any shape smaller than a cell are left out.
 *
 * Every cell the ray enters or touches is read, both sides of a shared edge
 * and every cell at a corner included. A cell's clearance is the lower of the
 * ray heights where it enters and leaves the cell, minus the cell's height.
 * A cell with no measured height is unknown, never clear.
 *
 * Plan positions are in the grid's own units; every distance, height and
 * clearance returned is in metres. Pure: no DOM, no three.js, no I/O.
 */
import { gridCellIndex } from './ground/gridCell';

/** Most cells one trace reads. A longer line returns an incomplete result. */
export const VISIBILITY_CELL_CAP = 1_000_000;
/** Heights and positions this close, in metres, are a tie. */
export const VISIBILITY_TOLERANCE_M = 0.000001;

/** What a cell's height rests on. Only a measured cell has a usable height. */
export const SUPPORT_MISSING = 0;
export const SUPPORT_INTERPOLATED = 1;
export const SUPPORT_MEASURED = 2;
export const SUPPORT_MASKED = 3;

export type VisibilityStatus = 'clear' | 'grazing' | 'unknown' | 'blocked';
export type VisibilityGap = 'missing' | 'interpolated' | 'masked' | 'unread';

/** State codes, from the best result to the one that decides over all others. */
const STATES: readonly VisibilityStatus[] = ['clear', 'grazing', 'unknown', 'blocked'];
const CLEAR = 0;
const GRAZING = 1;
const UNKNOWN = 2;
const BLOCKED = 3;

export function visibilityState(code: number): VisibilityStatus {
  return STATES[code]!;
}

/** Cell `row * cols + col`; the first row and column start at the origin. */
export interface VisibilitySurface {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  readonly originX: number;
  readonly originY: number;
  readonly horizontalToMetres: number;
  readonly verticalToMetres: number;
  readonly heights: Float32Array;
  readonly support: Uint8Array;
}

export interface VisibilityEnd {
  readonly x: number;
  readonly y: number;
  /** Elevation the offset stands on; null when none was measured. */
  readonly baseM: number | null;
  readonly offsetM: number;
}

export interface VisibilityRequest {
  readonly surface: VisibilitySurface;
  readonly start: VisibilityEnd;
  readonly end: VisibilityEnd;
  /** The surface was built from part of the returns, so a height may be too low. */
  readonly surfaceLimited?: boolean;
  /** An end stands on a height that may be too low, so the ray may be too low too. */
  readonly baseMayBeLow?: boolean;
  /** Fewer cells than {@link VISIBILITY_CELL_CAP}; never more. */
  readonly cellCap?: number;
}

/** One entry per cell read, in order of distance from the start. */
export interface VisibilityContacts {
  readonly cell: Uint32Array;
  readonly enterM: Float64Array;
  readonly exitM: Float64Array;
  /** Signed; NaN where the cell has no measured height. */
  readonly clearanceM: Float64Array;
  /** The cell's height; NaN where it was not measured. */
  readonly obstructionM: Float64Array;
  readonly support: Uint8Array;
  readonly state: Uint8Array;
}

export interface VisibilityInterval {
  readonly fromM: number;
  /** Equal to `fromM` where the ray only touches a cell's corner. */
  readonly toM: number;
  readonly state: VisibilityStatus;
  readonly minClearanceM: number | null;
  readonly gaps: readonly VisibilityGap[];
}

export interface VisibilityBlocker {
  readonly cell: number;
  readonly col: number;
  readonly row: number;
  readonly enterM: number;
  readonly exitM: number;
  readonly clearanceM: number;
  readonly obstructionM: number;
}

/** Why a result is unknown. */
export type VisibilityReason = 'start-base' | 'end-base' | 'cap' | 'gap' | 'surface-limited' | 'base-limited';

export interface VisibilityTrace {
  readonly status: VisibilityStatus;
  readonly reason: VisibilityReason | null;
  /** False when part of the line was not read. */
  readonly complete: boolean;
  readonly lengthM: number;
  readonly startZM: number | null;
  readonly endZM: number | null;
  readonly minClearanceM: number | null;
  readonly firstBlocker: VisibilityBlocker | null;
  readonly intervals: readonly VisibilityInterval[];
  readonly contacts: VisibilityContacts;
}

/** A cell coordinate, on the grid line when within the tolerance of one. */
function snapped(value: number, tol: number): number {
  const line = Math.round(value);
  return Math.abs(value - line) <= tol ? line : value;
}

/** The position tolerance in cells. */
function cellTolerance(s: VisibilitySurface): number {
  return VISIBILITY_TOLERANCE_M / (s.cellSize * s.horizontalToMetres);
}

function cellUnder(s: VisibilitySurface, x: number, y: number): number {
  const tol = cellTolerance(s);
  const col = gridCellIndex(snapped((x - s.originX) / s.cellSize, tol), s.cols);
  const row = gridCellIndex(snapped((y - s.originY) / s.cellSize, tol), s.rows);
  return col < 0 || row < 0 ? -1 : row * s.cols + col;
}

/**
 * The measured elevation in metres under a point, or null. A point on a shared
 * edge reads the cell that starts there; the grid's far edge reads the last one.
 */
export function baseElevation(s: VisibilitySurface, x: number, y: number): number | null {
  const i = cellUnder(s, x, y);
  if (i < 0 || s.support[i] !== SUPPORT_MEASURED || !Number.isFinite(s.heights[i]!)) return null;
  return s.heights[i]! * s.verticalToMetres;
}

function validate({ surface: s, start, end }: VisibilityRequest): void {
  const positive = [s.cols, s.rows, s.cellSize, s.horizontalToMetres, s.verticalToMetres];
  if (!positive.every((v) => Number.isFinite(v) && v > 0) || !Number.isInteger(s.cols) || !Number.isInteger(s.rows)) {
    throw new RangeError('The grid size and unit scales must be positive numbers.');
  }
  if (!Number.isFinite(s.originX) || !Number.isFinite(s.originY)) throw new RangeError('The grid origin must be a finite position.');
  if (s.heights.length !== s.cols * s.rows || s.support.length !== s.cols * s.rows) {
    throw new RangeError('The grid needs one height and one support value per cell.');
  }
  for (const p of [start, end]) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || cellUnder(s, p.x, p.y) < 0) throw new RangeError('Both ends must lie inside the grid.');
    if (!Number.isFinite(p.offsetM) || p.offsetM < 0) throw new RangeError('Offsets must be finite and not negative.');
    if (p.baseM !== null && !Number.isFinite(p.baseM)) throw new RangeError('A base elevation must be a finite number.');
  }
  if (start.x === end.x && start.y === end.y) throw new RangeError('The two ends must be different points.');
}

/** Contacts while they are being collected; `enter` and `exit` are fractions of the line. */
interface Collected {
  readonly cell: number[];
  readonly enter: number[];
  readonly exit: number[];
  /** The fraction of the line covered: 1, or where the cap stopped it. */
  readonly reached: number;
}

/** The range of `t` where `p + t * d` lies in `[k, k + 1]`. */
function slab(p: number, d: number, k: number): [number, number] {
  if (d === 0) return p >= k && p <= k + 1 ? [-Infinity, Infinity] : [Infinity, -Infinity];
  const a = (k - p) / d;
  const b = (k + 1 - p) / d;
  return a <= b ? [a, b] : [b, a];
}

/**
 * Walk the grid one column at a time along the axis the ray moves most in, and
 * read each column's cells between the ray's two crossings of it.
 */
function collect(s: VisibilitySurface, u0: number, v0: number, u1: number, v1: number, lengthM: number, tol: number, cap: number): Collected {
  const alongCols = Math.abs(u1 - u0) >= Math.abs(v1 - v0);
  const [p, q, dp, dq] = alongCols ? [u0, v0, u1 - u0, v1 - v0] : [v0, u0, v1 - v0, u1 - u0];
  const [major, minor] = alongCols ? [s.cols, s.rows] : [s.rows, s.cols];
  const first = Math.max(0, Math.ceil(Math.min(p, p + dp) - tol) - 1);
  const last = Math.min(major - 1, Math.floor(Math.max(p, p + dp) + tol));
  const forward = dp > 0;
  const cell: number[] = [];
  const enter: number[] = [];
  const exit: number[] = [];
  const slack = VISIBILITY_TOLERANCE_M / lengthM;
  for (let n = 0; n <= last - first; n++) {
    const k = forward ? first + n : last - n;
    const [a, b] = slab(p, dp, k);
    const t0 = Math.min(1, Math.max(0, a));
    const t1 = Math.min(1, Math.max(0, b));
    const m0 = q + t0 * dq;
    const m1 = q + t1 * dq;
    const lo = Math.max(0, Math.ceil(Math.min(m0, m1) - tol) - 1);
    const hi = Math.min(minor - 1, Math.floor(Math.max(m0, m1) + tol));
    if (cell.length + (hi - lo + 1) > cap) return { cell, enter, exit, reached: t0 };
    for (let j = lo; j <= hi; j++) {
      const [c, d] = slab(q, dq, j);
      let from = Math.max(0, a, c);
      let to = Math.min(1, b, d);
      if (from - to > slack) continue;
      if (from > to) from = to = Math.min(1, Math.max(0, (from + to) / 2));
      cell.push(alongCols ? j * s.cols + k : k * s.cols + j);
      enter.push(from);
      exit.push(to);
    }
  }
  return { cell, enter, exit, reached: 1 };
}

/** The distinct positions among entries and exits; positions within the tolerance are one. */
function breakpoints(values: Float64Array, slack: number): Float64Array {
  values.sort();
  let n = 0;
  for (const v of values) if (n === 0 || v - values[n - 1]! > slack) values[n++] = v;
  return values.slice(0, n);
}

/** The last breakpoint at or before `t`. */
function breakAt(cuts: Float64Array, t: number): number {
  let lo = 0;
  let hi = cuts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cuts[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Gap kinds as bits; an unmeasured cell's kind is the bit of its support code. */
const GAP_BITS: readonly (readonly [VisibilityGap, number])[] = [
  ['missing', 1 << SUPPORT_MISSING], ['interpolated', 1 << SUPPORT_INTERPOLATED], ['masked', 1 << SUPPORT_MASKED], ['unread', 16],
];
const UNREAD = 16;

/** One stretch of the line, or one point on it, while its cells are merged. */
interface Piece { state: number; min: number; gaps: number }

function newPiece(): Piece {
  return { state: -1, min: Infinity, gaps: 0 };
}

/** Merge the cells over each stretch, then neighbouring stretches of one state. */
function mergeIntervals(c: VisibilityContacts, cuts: Float64Array, entry: Uint32Array, leave: Uint32Array, lengthM: number, reached: number): VisibilityInterval[] {
  const spans: Piece[] = Array.from({ length: Math.max(0, cuts.length - 1) }, newPiece);
  const points = new Map<number, Piece>();
  const add = (p: Piece, i: number): void => {
    p.state = Math.max(p.state, c.state[i]!);
    if (c.state[i] === UNKNOWN) p.gaps |= 1 << c.support[i]!;
    else p.min = Math.min(p.min, c.clearanceM[i]!);
  };
  for (let i = 0; i < c.cell.length; i++) {
    if (entry[i] === leave[i]) {
      const at = points.get(entry[i]!) ?? newPiece();
      points.set(entry[i]!, at);
      add(at, i);
    }
    for (let j = entry[i]!; j < leave[i]!; j++) add(spans[j]!, i);
  }
  const out: { fromM: number; toM: number; p: Piece }[] = [];
  for (let j = 0; j < cuts.length; j++) {
    const at = cuts[j]! * lengthM;
    const point = points.get(j);
    // A corner touch is listed on its own only when it decides over both neighbours.
    if (point && point.state > Math.max(spans[j - 1]?.state ?? -1, spans[j]?.state ?? -1)) out.push({ fromM: at, toM: at, p: point });
    const span = spans[j];
    if (!span) continue;
    if (span.state < 0) { span.state = UNKNOWN; span.gaps = UNREAD; }
    const to = cuts[j + 1]! * lengthM;
    const last = out.at(-1);
    if (last?.p.state === span.state && last.toM > last.fromM) {
      last.toM = to;
      last.p.min = Math.min(last.p.min, span.min);
      last.p.gaps |= span.gaps;
    } else out.push({ fromM: at, toM: to, p: span });
  }
  if (reached < 1) out.push({ fromM: reached * lengthM, toM: lengthM, p: { state: UNKNOWN, min: Infinity, gaps: UNREAD } });
  return out.map(({ fromM, toM, p }) => ({
    fromM, toM, state: visibilityState(p.state),
    minClearanceM: Number.isFinite(p.min) ? p.min : null,
    gaps: GAP_BITS.filter(([, bit]) => (p.gaps & bit) !== 0).map(([name]) => name),
  }));
}

const NO_CONTACTS = (): VisibilityContacts => ({
  cell: new Uint32Array(0), enterM: new Float64Array(0), exitM: new Float64Array(0),
  clearanceM: new Float64Array(0), obstructionM: new Float64Array(0), support: new Uint8Array(0), state: new Uint8Array(0),
});

/** NaN is a cell with no measured height. */
function stateAt(clearanceM: number): number {
  if (Number.isNaN(clearanceM)) return UNKNOWN;
  if (clearanceM < -VISIBILITY_TOLERANCE_M) return BLOCKED;
  return clearanceM > VISIBILITY_TOLERANCE_M ? CLEAR : GRAZING;
}

/** Trace the ray. Throws a RangeError on input no result can be given for. */
export function traceVisibility(request: VisibilityRequest): VisibilityTrace {
  validate(request);
  const { surface: s, start, end } = request;
  const cellM = s.cellSize * s.horizontalToMetres;
  const tol = cellTolerance(s);
  const u0 = snapped((start.x - s.originX) / s.cellSize, tol);
  const v0 = snapped((start.y - s.originY) / s.cellSize, tol);
  const u1 = snapped((end.x - s.originX) / s.cellSize, tol);
  const v1 = snapped((end.y - s.originY) / s.cellSize, tol);
  const lengthM = Math.hypot(u1 - u0, v1 - v0) * cellM;
  if (!(lengthM > VISIBILITY_TOLERANCE_M)) throw new RangeError('The two ends must be different points.');
  const startZM = start.baseM === null ? null : start.baseM + start.offsetM;
  const endZM = end.baseM === null ? null : end.baseM + end.offsetM;
  if (startZM === null || endZM === null) {
    return {
      status: 'unknown', reason: startZM === null ? 'start-base' : 'end-base', complete: false, lengthM, startZM, endZM,
      minClearanceM: null, firstBlocker: null,
      intervals: [{ fromM: 0, toM: lengthM, state: 'unknown', minClearanceM: null, gaps: ['unread'] }],
      contacts: NO_CONTACTS(),
    };
  }

  const cap = Math.min(VISIBILITY_CELL_CAP, request.cellCap ?? VISIBILITY_CELL_CAP);
  const found = collect(s, u0, v0, u1, v1, lengthM, tol, cap);
  const n = found.cell.length;
  const slack = VISIBILITY_TOLERANCE_M / lengthM;
  const cuts = breakpoints(Float64Array.from({ length: 2 * n }, (_, i) => (i < n ? found.enter[i]! : found.exit[i - n]!)), slack);
  const entryOf = Uint32Array.from(found.enter, (t) => breakAt(cuts, t));
  const order = Uint32Array.from({ length: n }, (_, i) => i)
    .sort((a, b) => entryOf[a]! - entryOf[b]! || found.cell[a]! - found.cell[b]!);

  const contacts: VisibilityContacts = {
    cell: new Uint32Array(n), enterM: new Float64Array(n), exitM: new Float64Array(n),
    clearanceM: new Float64Array(n), obstructionM: new Float64Array(n), support: new Uint8Array(n), state: new Uint8Array(n),
  };
  const entry = new Uint32Array(n);
  const leave = new Uint32Array(n);
  let worst = CLEAR;
  let min = Infinity;
  let first = -1;
  for (let k = 0; k < n; k++) {
    const i = order[k]!;
    const cell = found.cell[i]!;
    const height = s.heights[cell]! * s.verticalToMetres;
    const support = s.support[cell] === SUPPORT_MEASURED && !Number.isFinite(height) ? SUPPORT_MISSING : s.support[cell]!;
    const obstruction = support === SUPPORT_MEASURED ? height : Number.NaN;
    const ray = Math.min(startZM + found.enter[i]! * (endZM - startZM), startZM + found.exit[i]! * (endZM - startZM));
    const clearance = ray - obstruction;
    const state = stateAt(clearance);
    entry[k] = entryOf[i]!;
    leave[k] = breakAt(cuts, found.exit[i]!);
    contacts.cell[k] = cell;
    contacts.enterM[k] = cuts[entry[k]!]! * lengthM;
    contacts.exitM[k] = cuts[leave[k]!]! * lengthM;
    contacts.clearanceM[k] = clearance;
    contacts.obstructionM[k] = obstruction;
    contacts.support[k] = support;
    contacts.state[k] = state;
    worst = Math.max(worst, state);
    if (!Number.isNaN(clearance)) min = Math.min(min, clearance);
    // Cells entered together are one event: the lowest clearance stands for it.
    if (state === BLOCKED && (first < 0 || (entry[k] === entry[first] && clearance < contacts.clearanceM[first]!))) first = k;
  }

  const complete = found.reached >= 1;
  let status = visibilityState(worst);
  let reason: VisibilityReason | null = status === 'unknown' ? 'gap' : null;
  if (status !== 'blocked' && !complete) { status = 'unknown'; reason = 'cap'; }
  if (status !== 'blocked' && status !== 'unknown' && request.surfaceLimited) { status = 'unknown'; reason = 'surface-limited'; }
  // A higher base only raises the ray: clear stays clear, a blocker or a tie may not stay one.
  if ((status === 'blocked' || status === 'grazing') && request.baseMayBeLow) { status = 'unknown'; reason = 'base-limited'; }
  const at = first < 0 ? -1 : contacts.cell[first]!;
  return {
    status, reason, complete, lengthM, startZM, endZM,
    minClearanceM: Number.isFinite(min) ? min : null,
    firstBlocker: first < 0 ? null : {
      cell: at, col: at % s.cols, row: Math.floor(at / s.cols),
      enterM: contacts.enterM[first]!, exitM: contacts.exitM[first]!, clearanceM: contacts.clearanceM[first]!,
      obstructionM: contacts.obstructionM[first]!,
    },
    intervals: mergeIntervals(contacts, cuts, entry, leave, lengthM, found.reached),
    contacts,
  };
}
