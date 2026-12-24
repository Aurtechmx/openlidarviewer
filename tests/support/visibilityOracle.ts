/**
 * An exhaustive line-of-sight reference for small grids, in exact integer
 * arithmetic. Every cell of the grid is tested against the segment, so nothing
 * depends on the order or the reach of a traversal. It imports no source file.
 *
 * Plan positions are in quarter cells and heights in eighths of a unit, so a
 * parameter along the segment is a ratio of small integers and every
 * comparison is a cross multiplication.
 */

/** A parameter along the segment, `n / d` with `d > 0`. */
export interface Ratio { readonly n: number; readonly d: number }

export type OracleState = 'clear' | 'grazing' | 'unknown' | 'blocked';

export interface OracleCase {
  readonly cols: number;
  readonly rows: number;
  /** Quarter-cell plan position from the grid's south-west corner. */
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
  /** Ray heights at the two ends, in eighths. */
  readonly startZ8: number;
  readonly endZ8: number;
  /** Obstruction height per cell, in eighths; null where nothing was measured. */
  readonly top8: ReadonlyArray<number | null>;
}

export interface OracleContact {
  readonly cell: number;
  readonly enter: Ratio;
  readonly exit: Ratio;
  readonly state: OracleState;
  /** Clearance in units; null for an unmeasured cell. */
  readonly clearance: number | null;
}

export interface OracleResult {
  readonly status: OracleState;
  readonly contacts: readonly OracleContact[];
  readonly firstBlocker: number | null;
  /** The worst state on each open piece between neighbouring entry and exit parameters. */
  readonly pieces: readonly { readonly mid: number; readonly state: OracleState }[];
}

const RANK: readonly OracleState[] = ['clear', 'grazing', 'unknown', 'blocked'];

function compare(a: Ratio, b: Ratio): number {
  return Math.sign(a.n * b.d - b.n * a.d);
}

function ratio(n: number, d: number): Ratio {
  return d < 0 ? { n: -n, d: -d } : { n, d };
}

/** Closed parameter range where `p + t * delta` lies in `[lo, hi]`; null when never. */
function slab(p: number, delta: number, lo: number, hi: number): readonly [Ratio, Ratio] | null {
  if (delta === 0) return p >= lo && p <= hi ? [ratio(0, 1), ratio(1, 1)] : null;
  const a = ratio(lo - p, delta);
  const b = ratio(hi - p, delta);
  return compare(a, b) <= 0 ? [a, b] : [b, a];
}

export function worstOf(states: readonly OracleState[]): OracleState {
  return RANK[Math.max(...states.map((s) => RANK.indexOf(s)))]!;
}

export function exhaustiveVisibility(c: OracleCase): OracleResult {
  const [x0, y0] = c.start;
  const dx = c.end[0] - x0;
  const dy = c.end[1] - y0;
  const contacts: OracleContact[] = [];
  for (let row = 0; row < c.rows; row++) {
    for (let col = 0; col < c.cols; col++) {
      const sx = slab(x0, dx, col * 4, col * 4 + 4);
      const sy = slab(y0, dy, row * 4, row * 4 + 4);
      if (!sx || !sy) continue;
      let enter: Ratio = { n: 0, d: 1 };
      let exit: Ratio = { n: 1, d: 1 };
      for (const s of [sx, sy]) {
        if (compare(s[0], enter) > 0) enter = s[0];
        if (compare(s[1], exit) < 0) exit = s[1];
      }
      if (compare(enter, exit) > 0) continue;
      const cell = row * c.cols + col;
      const top = c.top8[cell]!;
      if (top === null) {
        contacts.push({ cell, enter, exit, state: 'unknown', clearance: null });
        continue;
      }
      // Height above the top at each end, as an integer over the ratio's denominator.
      const above = (t: Ratio): Ratio => ({ n: c.startZ8 * t.d + t.n * (c.endZ8 - c.startZ8) - top * t.d, d: t.d });
      const a = above(enter);
      const b = above(exit);
      const low = compare(a, b) <= 0 ? a : b;
      const seen = low.n > 0 ? 'clear' : 'grazing';
      contacts.push({
        cell, enter, exit,
        state: low.n < 0 ? 'blocked' : seen,
        clearance: low.n / low.d / 8,
      });
    }
  }
  const blockers = contacts.filter((k) => k.state === 'blocked')
    .sort((p, q) => compare(p.enter, q.enter) || p.clearance! - q.clearance! || p.cell - q.cell);
  const cuts = contacts.flatMap((k) => [k.enter, k.exit]).sort(compare)
    .filter((t, i, all) => i === 0 || compare(t, all[i - 1]!) !== 0);
  const pieces = cuts.slice(1).map((to, i) => {
    const from = cuts[i]!;
    const over = contacts.filter((k) => compare(k.enter, from) <= 0 && compare(k.exit, to) >= 0);
    return { mid: (from.n / from.d + to.n / to.d) / 2, state: worstOf(over.map((k) => k.state)) };
  });
  return {
    status: worstOf(contacts.map((k) => k.state)),
    contacts,
    firstBlocker: blockers[0]?.cell ?? null,
    pieces,
  };
}
