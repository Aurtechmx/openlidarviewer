/**
 * checkpointTerrain.ts: surveyed checkpoints against the terrain on screen.
 *
 * Each checkpoint is placed on the displayed terrain grid by the cell that
 * contains it, the same placement the exported DEM uses: the grid's lower-left
 * corner is the world origin plus `originH1, originH2`, rows run north, and a
 * point on a cell edge belongs to the cell above or to the right of it. A
 * position whose cell quotient lies within its own rounding error of a whole
 * number is on that edge (see `cellIndex`). The cell's height is read as it
 * is, with no interpolation between cells.
 *
 * Status per checkpoint:
 * - `returned`: the cell has a height;
 * - `nodata`: the cell is inside the grid but has no height. It stays in the
 *   eligible count and never enters a figure as zero;
 * - `outside`: the position is outside the grid;
 * - `rejected`: the line could not be read.
 *
 * Only checkpoints whose usage is `independent` enter the accuracy figures.
 * Control, registration, tuning and hand-corrected points are listed with their
 * differences but kept out, and a point with no readable usage is kept out too.
 * An independent checkpoint whose ID appears on any other line of the file
 * gives no accuracy figure: listed with another usage it is not independent,
 * and listed twice it may be counted twice.
 * The same rule, applied to every independent checkpoint inside the grid with
 * or without a height, decides whether a share within the tolerance is given.
 *
 * When the pooled figure is reported and some of its checkpoints sit on
 * interpolated cells, the same figures are also computed over the checkpoints
 * on measured cells, with the same minimum count. Cells are interpolated where
 * the scan has no ground returns, so the two sets cover different ground and
 * the gap between the figures is not an interpolation error.
 */

import { checkpointAccuracy, independenceRefusal, referenceUncertaintyFromValue, type CheckpointRefusal, type CheckpointResult, type CheckpointUsage, type ReferenceUncertaintyMeaning } from './checkpointAccuracy';
import type { CheckpointRow } from './checkpointCsv';
import { csvTextCell } from '../io/delimitedText';
import { LIVE_SUPPORT } from '../terrain/ground/supportMasks';

/** The parts of a displayed terrain grid the sampler reads. */
export interface CheckpointGrid {
  readonly z: ArrayLike<number>;
  readonly coverage: ArrayLike<number>;
  readonly selection?: ArrayLike<number>;
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  readonly originH1: number;
  readonly originH2: number;
}

export type CheckpointStatus = 'returned' | 'nodata' | 'outside' | 'rejected';

export interface CheckpointSample {
  readonly row: CheckpointRow;
  readonly status: CheckpointStatus;
  readonly col: number | null;
  readonly gridRow: number | null;
  /** Terrain height at the checkpoint in the scan's vertical frame, or null. */
  readonly terrainZ: number | null;
  /** Terrain minus survey, or null. */
  readonly difference: number | null;
  readonly provenance: 'measured' | 'interpolated' | null;
  /** True when the checkpoint counts toward the accuracy figures. */
  readonly eligible: boolean;
  /** Whether |difference| is within the tolerance; null with no tolerance or no height. */
  readonly withinTolerance: boolean | null;
}

/** Fewest returned independent checkpoints for an accuracy figure, pooled and per stratum. */
export const CHECKPOINT_MIN_SAMPLE = 20;

/** Units in the last place allowed for the rounding of one subtraction and one division. */
const ULPS = 4;

/**
 * The cell index of `coord` along one axis: floor((coord - origin - offset) / cell).
 *
 * A position written on a cell edge, such as 500000.3 on a 0.1 m grid, gives
 * a quotient a few units in the last place away from the whole number, on
 * either side. A quotient within that rounding error of a whole number is
 * taken as that number, so the edge belongs to the next cell. The bound comes
 * from the magnitudes of the operands, which set the rounding of the
 * subtraction, and of the quotient, which sets the rounding of the division;
 * at 500000 on a 0.1 m grid it is about 4e-9 of a cell, far below 1 mm.
 */
export function cellIndex(coord: number, origin: number, offset: number, cell: number): number {
  const q = (coord - origin - offset) / cell;
  const k = Math.round(q);
  const bound = ULPS * Number.EPSILON * ((Math.abs(coord) + Math.abs(origin) + Math.abs(offset)) / cell + Math.abs(q));
  return Math.abs(q - k) <= bound ? k : Math.floor(q);
}

/**
 * Whether |difference| is at or under the tolerance. The difference is allowed
 * the rounding of the sums that produced it, from the magnitudes of the
 * heights, so 100.00 - 99.85 is within 0.15 while 0.1501 is not.
 */
export function withinTolerance(difference: number, tolerance: number, ...heights: readonly number[]): boolean {
  let scale = Math.abs(tolerance);
  for (const h of heights) scale += Math.abs(h);
  return Math.abs(difference) <= tolerance + ULPS * Number.EPSILON * scale;
}

/** Whether `v` can be a tolerance: finite and above zero. */
export const isTolerance = (v: number): boolean => Number.isFinite(v) && v > 0;

/** Place each checkpoint on the grid and read the terrain height under it. */
export function sampleCheckpoints(
  grid: CheckpointGrid,
  worldOrigin: { readonly x: number; readonly y: number; readonly z: number },
  rows: readonly CheckpointRow[],
  tolerance: number | null,
): CheckpointSample[] {
  const { cols, rows: nRows, cellSizeM, originH1, originH2 } = grid;
  return rows.map((row) => {
    const base = { row, col: null, gridRow: null, terrainZ: null, difference: null, provenance: null, withinTolerance: null };
    if (row.problem !== null) return { ...base, status: 'rejected' as const, eligible: false };
    const independent = row.usage === 'independent';
    const col = cellIndex(row.x, worldOrigin.x, originH1, cellSizeM);
    const r = cellIndex(row.y, worldOrigin.y, originH2, cellSizeM);
    if (col < 0 || r < 0 || col >= cols || r >= nRows) return { ...base, status: 'outside' as const, eligible: false };
    const i = r * cols + col;
    const cov = grid.coverage[i];
    const zLocal = grid.z[i];
    const inSelection = !grid.selection || grid.selection[i] !== 0;
    if (!cov || !inSelection || !Number.isFinite(zLocal)) {
      return { ...base, col, gridRow: r, status: 'nodata' as const, eligible: independent };
    }
    const terrainZ = zLocal + worldOrigin.z;
    const difference = terrainZ - row.z;
    return {
      row,
      col,
      gridRow: r,
      status: 'returned' as const,
      terrainZ,
      difference,
      provenance: cov === LIVE_SUPPORT.measured ? ('measured' as const) : ('interpolated' as const),
      eligible: independent,
      withinTolerance: tolerance === null ? null : withinTolerance(difference, tolerance, terrainZ, row.z, zLocal, worldOrigin.z),
    };
  });
}

export interface CheckpointSummary {
  /** The tolerance the samples were compared with, or null. */
  readonly tolerance: number | null;
  readonly total: number;
  readonly rejected: number;
  readonly outside: number;
  /** Inside the grid, by usage. */
  readonly notIndependent: number;
  /** Independent checkpoints inside the grid: the denominator. */
  readonly eligible: number;
  readonly returned: number;
  readonly nodata: number;
  /** Eligible checkpoints within the tolerance, out of `eligible`, or null with no tolerance. */
  readonly withinTolerance: number | null;
  /** Of `withinTolerance`, those past the tolerance by no more than the rounding of their sums. */
  readonly withinByRounding: number;
  /** Why the IDs of the eligible checkpoints leave no share within the tolerance, or null. */
  readonly toleranceDispute: CheckpointRefusal | null;
  /** Pooled and per-stratum figures over the returned eligible checkpoints. */
  readonly accuracy: CheckpointResult;
  /** Returned eligible checkpoints on measured cells. */
  readonly measured: number;
  /** Returned eligible checkpoints on interpolated cells. */
  readonly interpolated: number;
  /**
   * The same figures over the returned eligible checkpoints on measured cells.
   * Null when the pooled figure is refused or no returned eligible checkpoint
   * is on an interpolated cell.
   */
  readonly measuredOnly: CheckpointResult | null;
  /**
   * Checkpoints on measured cells within the tolerance, out of `measured`.
   * Null with no tolerance or when `measuredOnly` is null.
   */
  readonly withinToleranceMeasured: number | null;
}

/** The usage a line states. An unreadable one goes in as written, so it is refused as unknown. */
const statedUsage = (s: CheckpointSample): CheckpointUsage => (s.row.usage ?? s.row.usageText) as CheckpointUsage;

/** Counts and accuracy figures for a set of samples. */
export function summariseCheckpoints(
  samples: readonly CheckpointSample[],
  tolerance: number | null,
  sigmaMeaning: ReferenceUncertaintyMeaning,
): CheckpointSummary {
  const inside = samples.filter((s) => s.status === 'returned' || s.status === 'nodata');
  const eligible = inside.filter((s) => s.eligible);
  const returned = eligible.filter((s) => s.status === 'returned');
  // Every other line of the file that names a returned checkpoint's ID goes in
  // with the usage it states, whatever its status, so the leakage, usage and
  // duplicate-ID rules of checkpointAccuracy see the whole file. These lines
  // carry no height; those rules refuse before any height is read.
  const returnedIds = new Set(returned.map((s) => s.row.id));
  const inFigure = new Set<CheckpointSample>(returned);
  const sameId = samples.filter((s) => !inFigure.has(s) && returnedIds.has(s.row.id));
  const asInput = (s: CheckpointSample) => ({
    id: s.row.id,
    measured: s.terrainZ!,
    reference: s.row.z,
    usage: 'independent' as const,
    ...(s.row.stratum ? { stratum: s.row.stratum } : {}),
    referenceUncertainty: s.row.sigma === null ? null : referenceUncertaintyFromValue(s.row.sigma, sigmaMeaning, 'checkpoint file'),
  });
  const minimums = { minSample: CHECKPOINT_MIN_SAMPLE, minStratumSample: CHECKPOINT_MIN_SAMPLE };
  const accuracy = checkpointAccuracy(
    [
      ...returned.map(asInput),
      ...sameId.map((s) => ({
        id: s.row.id,
        measured: NaN,
        reference: s.row.z,
        usage: statedUsage(s),
        referenceUncertainty: null,
      })),
    ],
    minimums,
  );
  const eligibleIds = new Set(eligible.map((s) => s.row.id));
  const toleranceDispute = independenceRefusal(
    samples.filter((s) => eligibleIds.has(s.row.id)).map((s) => ({ id: s.row.id, usage: statedUsage(s) })),
  );
  const onMeasured = returned.filter((s) => s.provenance === 'measured');
  const interpolated = returned.length - onMeasured.length;
  // Computed only after the pooled figure passed every rule. A subset of its
  // checkpoints repeats no ID and states no other usage, so the measured-only
  // figure can be refused only for its count.
  const measuredOnly = accuracy.status === 'reported' && interpolated > 0
    ? checkpointAccuracy(onMeasured.map(asInput), minimums)
    : null;
  return {
    tolerance,
    total: samples.length,
    rejected: samples.filter((s) => s.status === 'rejected').length,
    outside: samples.filter((s) => s.status === 'outside').length,
    notIndependent: inside.length - eligible.length,
    eligible: eligible.length,
    returned: returned.length,
    nodata: eligible.length - returned.length,
    withinTolerance: tolerance === null ? null : returned.filter((s) => s.withinTolerance).length,
    withinByRounding: tolerance === null ? 0 : returned.filter((s) => s.withinTolerance && Math.abs(s.difference!) > tolerance).length,
    toleranceDispute,
    accuracy,
    measured: onMeasured.length,
    interpolated,
    measuredOnly,
    withinToleranceMeasured: tolerance === null || measuredOnly === null ? null : onMeasured.filter((s) => s.withinTolerance).length,
  };
}

/** Row sets of one comparison, each a list of places in `samples` in file order. */
export interface CheckpointRowSets {
  /** Declared independent and inside the grid, with or without a height: the denominator of the tolerance share. */
  readonly declaredInGrid: readonly number[];
  /** Of those, the ones with a height: the accuracy sample, and `eligible` in the results CSV. */
  readonly returnedDeclared: readonly number[];
  /** Of those, the ones within the tolerance; null with no tolerance. */
  readonly withinTolerance: readonly number[] | null;
  /** Rows in a reported pooled figure; empty when it is refused. */
  readonly reported: readonly number[];
}

export interface CheckpointComparison {
  readonly samples: readonly CheckpointSample[];
  readonly summary: CheckpointSummary;
  readonly tolerance: number | null;
  readonly sigmaMeaning: ReferenceUncertaintyMeaning;
  readonly rowSets: CheckpointRowSets;
}

/** Freeze a plain value and everything in it. */
function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    Object.values(v).forEach(deepFreeze);
  }
  return v;
}

/**
 * Compare a checkpoint file with a terrain grid. The dialog, the saves and any
 * later review read this one frozen object, so their counts cannot differ.
 * Membership records what each line declares; a disputed ID changes which
 * figures are given, not which rows are in a set.
 */
export function compareCheckpoints(
  grid: CheckpointGrid,
  worldOrigin: { readonly x: number; readonly y: number; readonly z: number },
  rows: readonly CheckpointRow[],
  tolerance: number | null,
  sigmaMeaning: ReferenceUncertaintyMeaning,
): CheckpointComparison {
  const own = rows.map((r) => Object.freeze({ ...r }));
  const samples = Object.freeze(sampleCheckpoints(grid, worldOrigin, own, tolerance).map((s) => Object.freeze(s)));
  const summary = deepFreeze(summariseCheckpoints(samples, tolerance, sigmaMeaning));
  const places = (test: (s: CheckpointSample) => boolean): readonly number[] =>
    Object.freeze(samples.flatMap((s, i) => (test(s) ? [i] : [])));
  const returned = (s: CheckpointSample): boolean => s.eligible && s.status === 'returned';
  const a = summary.accuracy;
  // A reported figure holds each ID once, so an ID names one row here.
  const inFigure = new Set(a.status === 'reported' ? a.residuals.map((r) => r.id) : []);
  return Object.freeze({
    samples,
    summary,
    tolerance,
    sigmaMeaning,
    rowSets: Object.freeze({
      declaredInGrid: places((s) => s.eligible),
      returnedDeclared: places(returned),
      withinTolerance: tolerance === null ? null : places((s) => returned(s) && s.withinTolerance === true),
      reported: places((s) => returned(s) && inFigure.has(s.row.id)),
    }),
  });
}

/** `v` to `d` decimals; a value that rounds to zero has no sign. */
export function fixedText(v: number, d: number): string {
  const text = v.toFixed(d);
  return Number(text) === 0 ? text.replace('-', '') : text;
}

const fixed = (v: number | null, d: number): string => (v === null ? '' : fixedText(v, d));

/**
 * Decimals for heights and differences in the results: three, or one more
 * than the tolerance is written with, so a difference shows on which side of
 * the tolerance it falls.
 */
export function resultsCsvDecimals(tolerance: number | null): number {
  if (tolerance === null || !Number.isFinite(tolerance)) return 3;
  const [mantissa, exp] = String(tolerance).split('e');
  const frac = (mantissa!.split('.')[1] ?? '').length - Number(exp ?? 0);
  return Math.min(Math.max(3, frac + 1), 12);
}

/**
 * A sample's difference as written in the results: `decimals` places, or, for
 * one outside the tolerance, as many more as it takes for the digits to lie
 * outside it. -0.1501 against 0.15 is written -0.1501, since -0.150 reads as
 * within.
 */
export function differenceText(s: Pick<CheckpointSample, 'difference' | 'withinTolerance'>, tolerance: number | null, decimals: number): string {
  if (s.difference === null) return '';
  let text = fixedText(s.difference, decimals);
  if (tolerance === null || s.withinTolerance !== false) return text;
  for (let d = decimals + 1; d <= 100 && Math.abs(Number(text)) <= tolerance; d++) text = s.difference.toFixed(d);
  return text;
}

/** Columns of the results CSV, in order. */
export const CHECKPOINT_RESULTS_HEADER = 'line,id,x,y,surveyed_z,usage,stratum,status,terrain_z,terrain_minus_survey,cell_height,eligible,in_accuracy,accuracy_status,within_tolerance,problem';

/** Writes one sample as the cells of {@link CHECKPOINT_RESULTS_HEADER}, joined by commas. */
export function checkpointResultsRow(summary: CheckpointSummary, decimals: number): (s: CheckpointSample) => string {
  const a = summary.accuracy;
  const inFigure = new Set(a.status === 'reported' ? a.residuals.map((r) => r.id) : []);
  const accuracyStatus = a.status === 'reported' ? 'reported' : a.reason;
  return (s) => {
    const r = s.row;
    const eligible = s.eligible && s.status === 'returned';
    return [
      String(r.line),
      csvTextCell(r.id),
      Number.isFinite(r.x) ? String(r.x) : '',
      Number.isFinite(r.y) ? String(r.y) : '',
      Number.isFinite(r.z) ? String(r.z) : '',
      csvTextCell(r.usage ?? `not read: ${r.usageText}`),
      csvTextCell(r.stratum ?? ''),
      s.status,
      fixed(s.terrainZ, decimals),
      differenceText(s, summary.tolerance, decimals),
      s.provenance ?? '',
      eligible ? 'yes' : 'no',
      eligible && inFigure.has(r.id) ? 'yes' : 'no',
      eligible ? accuracyStatus : '',
      s.withinTolerance === null ? '' : s.withinTolerance ? 'yes' : 'no',
      csvTextCell(r.problem ?? ''),
    ].join(',');
  };
}

/**
 * One row per checkpoint, in file order, as UTF-8 CSV text.
 *
 * - `eligible`: independent and with a height;
 * - `in_accuracy`: the row entered an accuracy figure that was reported;
 * - `accuracy_status`: on eligible rows, `reported` or the reason the figure
 *   was refused; empty on other rows;
 * - `problem`: why a row was not read; empty on other rows.
 */
export function checkpointResultsCsv(samples: readonly CheckpointSample[], summary: CheckpointSummary, decimals: number): string {
  return [CHECKPOINT_RESULTS_HEADER, ...samples.map(checkpointResultsRow(summary, decimals))].join('\n') + '\n';
}
