/**
 * groundGrid.ts: select one ground return per grid cell, reproducibly.
 *
 * Works on LAS integer record coordinates, so cell membership, distances and
 * ties are exact integer arithmetic and every reader that follows the same
 * rules selects the same records:
 *
 *   - The grid origin and spacing are whole numbers of record units on each
 *     horizontal axis. The default origin is the minimum eligible X and Y,
 *     rounded down to a multiple of the spacing.
 *   - Cell (i, j) holds X with origin + i·s <= X < origin + (i+1)·s, and the
 *     same for Y: lower edge inclusive, upper edge exclusive.
 *   - Each occupied cell keeps the return nearest its centre in X and Y. Equal
 *     distances keep the lower record index (position in the file).
 *   - Rows are written by cell row (j) then cell column (i), both ascending.
 *
 * Coordinates are written as stored: integer × scale + offset, evaluated in
 * decimal from the header's scale and offset, so no value is rounded.
 *
 * The result does not depend on the order or chunking of the records added.
 * Pure: no DOM, no I/O.
 */

/** A decimal number as integer × 10^-scale. */
export interface Decimal {
  readonly digits: bigint;
  readonly scale: number;
}

/** The exact decimal a JavaScript number prints as (its shortest round-trip form). */
export function decimalOf(n: number): Decimal {
  if (!Number.isFinite(n)) throw new Error('A coordinate scale, offset or spacing is not a finite number.');
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(n));
  if (!m) throw new Error(`Cannot read ${n} as a decimal.`);
  const frac = m[3] ?? '';
  let digits = BigInt(m[2]! + frac);
  let scale = frac.length - Number(m[4] ?? 0);
  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { digits: m[1] ? -digits : digits, scale };
}

function align(a: Decimal, scale: number): bigint {
  return a.digits * 10n ** BigInt(scale - a.scale);
}

/** `a / b` when it is a whole number, else null. */
export function wholeQuotient(a: Decimal, b: Decimal): bigint | null {
  const s = Math.max(a.scale, b.scale);
  const x = align(a, s);
  const y = align(b, s);
  if (y === 0n || x % y !== 0n) return null;
  return x / y;
}

/** Print integer × 10^-scale with exactly `scale` decimals. */
export function formatDecimal(digits: bigint, scale: number): string {
  const neg = digits < 0n;
  const s = (neg ? -digits : digits).toString().padStart(scale + 1, '0');
  const out = scale === 0 ? s : `${s.slice(0, s.length - scale)}.${s.slice(s.length - scale)}`;
  return neg ? `-${out}` : out;
}

/** One axis of the LAS quantisation: value = record × scale + offset. */
export interface AxisQuantisation {
  readonly scale: number;
  readonly offset: number;
}

/** Writes record integers on one axis as exact decimals, survey or translated. */
export class AxisWriter {
  readonly decimals: number;
  private readonly scaleD: bigint;
  private readonly offsetD: bigint;
  private readonly shift: bigint;
  constructor(q: AxisQuantisation, originRecord: number | null = null) {
    const sc = decimalOf(q.scale);
    const off = decimalOf(q.offset);
    if (sc.digits <= 0n) throw new Error('The LAS scale must be positive.');
    this.decimals = Math.max(sc.scale, off.scale);
    this.scaleD = align(sc, this.decimals);
    this.offsetD = align(off, this.decimals);
    this.shift = originRecord === null ? 0n : BigInt(originRecord) * this.scaleD + this.offsetD;
  }
  /** The survey value of a record integer, or the value less the origin when one was given. */
  format(record: number): string {
    return formatDecimal(BigInt(record) * this.scaleD + this.offsetD - this.shift, this.decimals);
  }
  /** The survey value of a record integer, ignoring any origin. */
  survey(record: number): string {
    return formatDecimal(BigInt(record) * this.scaleD + this.offsetD, this.decimals);
  }
}

/** `floor(a / b)` for integers, exact for |a|, |b| < 2^53. */
export function floorDiv(a: number, b: number): number {
  let q = Math.floor(a / b);
  if (q * b > a) q -= 1;
  else if ((q + 1) * b <= a) q += 1;
  return q;
}

/** Spacing in record units on X and Y, or the reason it cannot be used. */
export function spacingInRecordUnits(
  spacing: number,
  x: AxisQuantisation,
  y: AxisQuantisation,
): { readonly ok: true; readonly sx: number; readonly sy: number } | { readonly ok: false; readonly reason: string } {
  if (!(spacing > 0)) return { ok: false, reason: 'The grid spacing must be greater than zero.' };
  const s = decimalOf(spacing);
  const sx = wholeQuotient(s, decimalOf(x.scale));
  const sy = wholeQuotient(s, decimalOf(y.scale));
  if (sx === null || sy === null) {
    return { ok: false, reason: `A spacing of ${spacing} is not a whole number of the file's coordinate steps (${x.scale}, ${y.scale}).` };
  }
  // A squared distance reaches 2·s², which must stay below 2^53.
  if (sx > 2n ** 25n || sy > 2n ** 25n) return { ok: false, reason: 'The grid spacing is too large for this file.' };
  return { ok: true, sx: Number(sx), sy: Number(sy) };
}

export interface GridSpec {
  /** Spacing in record units. */
  readonly sx: number;
  readonly sy: number;
  /** Origin in record units, a multiple of the spacing from the minimum by default. */
  readonly ox: number;
  readonly oy: number;
}

/** The default origin: the minimum record X and Y rounded down to a multiple of the spacing. */
export function defaultOrigin(minX: number, minY: number, sx: number, sy: number): { ox: number; oy: number } {
  return { ox: floorDiv(minX, sx) * sx, oy: floorDiv(minY, sy) * sy };
}

/** Cells per axis allowed, so a cell key stays an exact number. */
const MAX_CELLS_PER_AXIS = 2 ** 26;

export interface SelectedReturn {
  readonly index: number;
  readonly X: number;
  readonly Y: number;
  readonly Z: number;
  readonly i: number;
  readonly j: number;
}

/** The most rows one export keeps; above it the browser's cell map cannot grow. */
export const MAX_SELECTED_CELLS = 10_000_000;

/** Keeps, for each occupied cell, the return nearest the cell centre. */
export class GroundGridSelector {
  private readonly cells = new Map<number, { index: number; X: number; Y: number; Z: number; d: number }>();
  private added = 0;
  private readonly grid: GridSpec;
  constructor(grid: GridSpec) {
    this.grid = grid;
    const bad = (s: number) => !Number.isInteger(s) || s <= 0 || s > 2 ** 25;
    if (bad(grid.sx) || bad(grid.sy)) {
      throw new Error('The grid spacing must be a positive whole number of record units.');
    }
  }

  /** Add one eligible return. `index` is its position in the file. */
  add(index: number, X: number, Y: number, Z: number): void {
    const { sx, sy, ox, oy } = this.grid;
    const i = floorDiv(X - ox, sx);
    const j = floorDiv(Y - oy, sy);
    if (i < 0 || j < 0 || i >= MAX_CELLS_PER_AXIS || j >= MAX_CELLS_PER_AXIS) {
      throw new Error('A return lies outside the grid; the origin must be at or below every selected return.');
    }
    // Twice the offset from the centre keeps the distance an integer.
    const dx = 2 * (X - ox) - (2 * i + 1) * sx;
    const dy = 2 * (Y - oy) - (2 * j + 1) * sy;
    const d = dx * dx + dy * dy;
    const key = j * MAX_CELLS_PER_AXIS + i;
    const cur = this.cells.get(key);
    this.added++;
    if (!cur && this.cells.size >= MAX_SELECTED_CELLS) {
      throw new GroundCellLimitError(`This spacing keeps more than ${MAX_SELECTED_CELLS.toLocaleString('en-US')} points. Choose a wider spacing or a smaller footprint.`);
    }
    if (!cur || d < cur.d || (d === cur.d && index < cur.index)) this.cells.set(key, { index, X, Y, Z, d });
  }

  get eligibleCount(): number {
    return this.added;
  }

  get selectedCount(): number {
    return this.cells.size;
  }

  /** The selected returns in row order: cell row, then cell column. */
  rows(): SelectedReturn[] {
    const keys = [...this.cells.keys()].sort((a, b) => a - b);
    return keys.map((key) => {
      const c = this.cells.get(key)!;
      return { index: c.index, X: c.X, Y: c.Y, Z: c.Z, i: key % MAX_CELLS_PER_AXIS, j: Math.floor(key / MAX_CELLS_PER_AXIS) };
    });
  }
}

/** The spacings offered, in the file's horizontal linear unit. */
export const SPACING_LADDER: readonly number[] = [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100];

/**
 * Counts occupied cells for several spacings in one pass, so a point budget
 * can pick the smallest spacing on the ladder whose count fits it. Each
 * spacing has its own default origin from the same minimum.
 */
export class OccupiedCellCounter {
  private readonly sets: Array<Set<number> | null>;
  private readonly grids: readonly GridSpec[];
  private readonly cap: number;
  /** `cap`: a spacing stops being counted once it passes this many cells; its count then reads `cap + 1`. */
  constructor(grids: readonly GridSpec[], cap = MAX_SELECTED_CELLS) {
    this.grids = grids;
    this.cap = cap;
    this.sets = grids.map(() => new Set<number>());
  }
  add(X: number, Y: number): void {
    for (let k = 0; k < this.grids.length; k++) {
      const set = this.sets[k];
      if (!set) continue;
      const g = this.grids[k]!;
      const i = floorDiv(X - g.ox, g.sx);
      const j = floorDiv(Y - g.oy, g.sy);
      set.add(j * MAX_CELLS_PER_AXIS + i);
      if (set.size > this.cap) this.sets[k] = null;
    }
  }
  /** Cells per spacing; a spacing past the cap reads `cap + 1`. */
  counts(): number[] {
    return this.sets.map((s) => (s ? s.size : this.cap + 1));
  }
}

/** A selection that would keep more cells than one export holds. */
export class GroundCellLimitError extends Error {}

/** The smallest ladder spacing whose count is within `budget`, or null when none is. */
export function spacingForBudget(ladder: readonly number[], counts: readonly number[], budget: number): number | null {
  for (let k = 0; k < ladder.length; k++) if (counts[k]! <= budget) return ladder[k]!;
  return null;
}
