/**
 * checkpointExport.ts: version 2 of the checkpoint results, a ZIP of
 * `checkpoint-v2.csv` and `summary.json`.
 *
 * The CSV holds the results columns, then the row's place in the file, its
 * membership of the tolerance denominator, whether it has a height, and the
 * height and difference at full precision. The summary holds the counts, the
 * state of each figure with a reason when it is not given, and the figures as
 * computed, with no residuals and no IDs. Both are checked against each other
 * before the ZIP is made. Neither has a byte-order mark.
 *
 * Pure: no DOM.
 */
import { buildZip, type ZipEntry } from '../convert/zipStore';
import { splitCsv } from '../io/delimitedText';
import { methodRef } from '../science/methodRegistry';
import { canonicalJson } from '../canonicalHash';
import { IncrementalSha256 } from '../io/heavy/incrementalSha256';
import { runSteps, type Steps } from '../simulation/simulationSteps';
import { schemaProblem, type ClosedSchema } from '../process/closedSchema';
import { CI_ASSUMPTION, UNSTRATIFIED, REFERENCE_UNCERTAINTY_MEANINGS, type AccuracyStats, type CheckpointRefusalReason, type CheckpointResult, type StratumAccuracy } from './checkpointAccuracy';
import { CHECKPOINT_MIN_SAMPLE, CHECKPOINT_RESULTS_HEADER, checkpointResultsRow, resultsCsvDecimals, type CheckpointComparison, type CheckpointSample } from './checkpointTerrain';

export const CHECKPOINT_METHOD = methodRef('olv.validation.checkpoint-comparison');
const SCHEMA_VERSION = 2;
export const CHECKPOINT_V2_CSV = 'checkpoint-v2.csv';
export const CHECKPOINT_SUMMARY_JSON = 'summary.json';
const V2_HEADER = `${CHECKPOINT_RESULTS_HEADER},schema_version,row_index,eligible_for_tolerance,has_height,terrain_z_raw,terrain_minus_survey_raw`;

/** Refusals about independence: the IDs of the set leave it open whether the rows are independent. */
const DISPUTES = ['unknown-usage', 'leakage', 'duplicate-id'] as const satisfies readonly CheckpointRefusalReason[];
/** The place of a dispute in the order the rules are applied, or -1 for any other reason. */
const disputeRank = (reason: string | null): number => (DISPUTES as readonly (string | null)[]).indexOf(reason);
const isDispute = (reason: string | null): boolean => disputeRank(reason) >= 0;

type State = 'reported' | 'refused' | 'unavailable';
interface FigureStatus {
  readonly state: State;
  /** A reason code; null when the figure is reported. */
  readonly reason: string | null;
}

export interface CheckpointSummaryRecord {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly comparisonId: string;
  readonly sourceId: string;
  readonly terrainId: string;
  readonly methodVersion: number;
  readonly crs: string;
  readonly unit: string;
  readonly tolerance: number | null;
  readonly counts: {
    readonly total: number;
    readonly rejected: number;
    readonly outside: number;
    /** Inside the grid and not declared independent. */
    readonly otherInGrid: number;
    readonly declaredInGrid: number;
    readonly returnedDeclared: number;
    readonly missingDeclared: number;
    readonly measured: number;
    readonly interpolated: number;
    /** Null unless `toleranceStatus` is reported. */
    readonly withinTolerance: number | null;
    readonly reportedRows: number;
  };
  readonly toleranceStatus: FigureStatus;
  readonly accuracyStatus: FigureStatus;
  readonly accuracy: null | {
    readonly pooled: AccuracyStats;
    readonly strata: readonly StratumAccuracy[];
    readonly measuredOnly: FigureStatus & { readonly pooled: AccuracyStats | null; readonly strata: readonly StratumAccuracy[] };
    readonly ciZ: number;
    readonly ciAssumption: typeof CI_ASSUMPTION;
  };
}

/** The scan, terrain and frame a comparison was made in. */
export interface ComparisonFrame {
  readonly sourceId: string;
  readonly terrainId: string;
  readonly crs: string;
  readonly unit: string;
}

// Schema.

const count: ClosedSchema = { type: 'number', integer: true, min: 0 };
const figure: ClosedSchema = { type: 'nullable', of: { type: 'number' } };
const size: ClosedSchema = { type: 'nullable', of: { type: 'number', min: 0 } };
const label = (max: number): ClosedSchema => ({ type: 'text', pattern: /^[^\p{Cc}]+$/u, max });
const status = (extra: Readonly<Record<string, ClosedSchema>> = {}): ClosedSchema => ({
  type: 'record',
  fields: {
    state: { type: 'text', oneOf: ['reported', 'refused', 'unavailable'] satisfies State[] },
    reason: { type: 'nullable', of: { type: 'text', pattern: /^[a-z][a-z-]{0,59}$/ } },
    ...extra,
  },
});
const STATS_FIELDS: { readonly [K in keyof AccuracyStats]: ClosedSchema } = {
  n: count,
  bias: figure,
  rmse: size,
  medianResidual: figure,
  nmad: size,
  p90AbsResidual: size,
  p95AbsResidual: size,
  quantileConvention: { type: 'text', oneOf: ['nearest-rank'] },
  maxAbsResidual: size,
  biasCiLower: figure,
  biasCiUpper: figure,
  standardError: size,
  combinedRmse: size,
  uncertaintyCombinationId: { type: 'nullable', of: label(200) },
  referenceRmse: size,
  referenceUncertaintyCount: count,
  referenceUncertaintyCoverage: { type: 'nullable', of: { type: 'number', min: 0, max: 1 } },
  referenceUncertaintyState: { type: 'text', oneOf: ['none-stated', 'established', 'partial', 'not-established'] satisfies AccuracyStats['referenceUncertaintyState'][] },
};
const stats: ClosedSchema = { type: 'record', fields: STATS_FIELDS };
const strata: ClosedSchema = {
  type: 'list',
  of: { type: 'record', fields: { stratum: { type: 'text', max: 1000 }, status: { type: 'text', oneOf: ['reported', 'insufficient'] }, stats } },
};

export const CHECKPOINT_SUMMARY_SCHEMA: ClosedSchema = {
  type: 'record',
  fields: {
    schemaVersion: { type: 'number', integer: true, min: SCHEMA_VERSION, max: SCHEMA_VERSION },
    comparisonId: label(200),
    sourceId: label(200),
    terrainId: label(200),
    methodVersion: { type: 'number', integer: true, min: 1 },
    crs: label(500),
    unit: label(40),
    tolerance: { type: 'nullable', of: { type: 'number', above: 0 } },
    counts: {
      type: 'record',
      fields: {
        total: count, rejected: count, outside: count, otherInGrid: count, declaredInGrid: count, returnedDeclared: count, missingDeclared: count,
        measured: count, interpolated: count, withinTolerance: { type: 'nullable', of: count }, reportedRows: count,
      },
    },
    toleranceStatus: status(),
    accuracyStatus: status(),
    accuracy: {
      type: 'nullable',
      of: {
        type: 'record',
        fields: {
          pooled: stats,
          strata,
          measuredOnly: status({ pooled: { type: 'nullable', of: stats }, strata }),
          ciZ: { type: 'number', above: 0 },
          ciAssumption: { type: 'text', oneOf: [CI_ASSUMPTION] },
        },
      },
    },
  },
};

/** Slack for figures summed in double precision, relative to the largest difference. */
const FIGURE_SLACK = 1e-9;
/** Slack between the largest difference and the tolerance: the rounding of heights up to 1e11 stays under it. */
const TOLERANCE_SLACK = 1e-3;

const is = (s: FigureStatus, state: State, reason: string | null): boolean => s.state === state && s.reason === reason;

/** Whether `total` lines, `others` of them not in the set, can hold an ID disputed for `reason`. */
const canDispute = (reason: string | null, total: number, others: number): boolean => (reason === 'duplicate-id' ? total >= 2 : others > 0);

function toleranceStatusFits({ counts: c, tolerance, toleranceStatus: t }: CheckpointSummaryRecord): boolean {
  if (isDispute(t.reason)) return t.state === 'refused' && c.declaredInGrid > 0 && canDispute(t.reason, c.total, c.total - c.declaredInGrid);
  if (tolerance === null) return is(t, 'unavailable', 'tolerance-not-set');
  return c.declaredInGrid === 0 ? is(t, 'unavailable', 'no-checkpoints') : is(t, 'reported', null);
}

function accuracyStatusFits({ counts: c, toleranceStatus: t, accuracyStatus: a }: CheckpointSummaryRecord): boolean {
  if (c.returnedDeclared === 0) return is(a, 'unavailable', 'no-valid-residuals');
  // The checkpoints with a height are some of those the share counts, so a dispute among them is one there too.
  if (isDispute(a.reason)) return a.state === 'refused' && isDispute(t.reason) && disputeRank(t.reason) <= disputeRank(a.reason);
  if (a.reason === 'invalid-reference-sigma') return a.state === 'refused';
  return c.returnedDeclared < CHECKPOINT_MIN_SAMPLE ? is(a, 'refused', 'insufficient') : is(a, 'reported', null);
}

function measuredStatusFits(c: CheckpointSummaryRecord['counts'], m: FigureStatus): boolean {
  if (c.interpolated === 0) return is(m, 'unavailable', 'every-height-measured');
  if (c.measured === 0) return is(m, 'unavailable', 'no-valid-residuals');
  return c.measured < CHECKPOINT_MIN_SAMPLE ? is(m, 'refused', 'insufficient') : is(m, 'reported', null);
}

const FIGURE_NAMES = {
  bias: 'mean', rmse: 'RMSE', medianResidual: 'median', nmad: 'NMAD', p90AbsResidual: '90th percentile', p95AbsResidual: '95th percentile',
  maxAbsResidual: 'largest difference', biasCiLower: 'lower end of the interval', biasCiUpper: 'upper end of the interval', standardError: 'standard error',
} as const;
const FIGURES = Object.keys(FIGURE_NAMES) as Array<keyof typeof FIGURE_NAMES>;

/** What the reference uncertainty of a figure contradicts, or null. */
function referenceProblem(s: AccuracyStats): string | null {
  const { n, referenceUncertaintyCount: k, referenceUncertaintyState: state } = s;
  const counts = { 'none-stated': k === 0, established: k === n && n > 0, partial: k > 0 && k < n, 'not-established': k < n }[state];
  const share = s.referenceUncertaintyCoverage;
  if (!counts || share === null || Math.abs(share - k / n) > 1e-12 || (state === 'established') !== (s.referenceRmse !== null)) return 'the reference uncertainty and its counts disagree';
  const combined = s.combinedRmse;
  if ((combined === null) !== (s.uncertaintyCombinationId === null) || (combined !== null && (s.referenceRmse === null || combined < s.rmse! * (1 - FIGURE_SLACK)))) {
    return 'the combined RMSE does not follow from the RMSE and the reference uncertainty';
  }
  return null;
}

/** What a reported figure contradicts in itself, or null. */
function statsProblem(s: AccuracyStats, ciZ: number): string | null {
  const missing = FIGURES.find((f) => s[f] === null);
  if (missing) return `a reported figure has no value for its ${FIGURE_NAMES[missing]}`;
  const [mean, rmse, median, nmad, p90, p95, max, low, high, se] = FIGURES.map((f) => s[f]!) as [number, number, number, number, number, number, number, number, number, number];
  // The added constants keep differences whose squares underflow from reading as a contradiction.
  const slack = FIGURE_SLACK * max + 1e-150;
  const squareSlack = FIGURE_SLACK * max * max + 1e-300;
  if (Math.abs(mean) > rmse + slack || rmse > max + slack) return 'the RMSE does not lie between the mean and the largest difference';
  if (p90 > p95 || p95 > max) return 'the percentiles and the largest difference are out of order';
  if (Math.abs(median) > max) return 'the median is over the largest difference';
  if (nmad > 1.4826 * (Math.abs(median) + max) + slack) return 'the NMAD is over what the median and the largest difference allow';
  if (Math.abs(se * se * (s.n - 1) - (rmse * rmse - mean * mean)) > squareSlack) return 'the standard error does not follow from the RMSE and the mean';
  const half = ciZ * se;
  if (Math.abs(low - (mean - half)) > slack + FIGURE_SLACK * half || Math.abs(high - (mean + half)) > slack + FIGURE_SLACK * half) return 'the interval does not follow from the mean and the standard error';
  return referenceProblem(s);
}

/** A stratum under the minimum holds its count and nothing else. */
const isCountOnly = (s: AccuracyStats): boolean =>
  FIGURES.every((f) => s[f] === null) && s.combinedRmse === null && s.uncertaintyCombinationId === null && s.referenceRmse === null
  && s.referenceUncertaintyCount === 0 && s.referenceUncertaintyCoverage === null && s.referenceUncertaintyState === 'none-stated';

function strataProblem(pooled: AccuracyStats, list: readonly StratumAccuracy[], ciZ: number): string | null {
  if (new Set(list.map((s) => s.stratum)).size !== list.length) return 'a stratum of the figure is listed twice';
  const max = pooled.maxAbsResidual!;
  for (const { status: given, stats: s } of list) {
    const enough = s.n >= CHECKPOINT_MIN_SAMPLE;
    if (s.n === 0) return 'a stratum has no checkpoints';
    if ((given === 'reported') !== enough || (!enough && !isCountOnly(s))) return 'a stratum status and its checkpoints disagree';
    const bad = enough ? statsProblem(s, ciZ) : null;
    if (bad) return bad;
    if (enough && s.maxAbsResidual! > max) return 'a stratum has a larger difference than the largest of all';
  }
  const sum = (of: (s: AccuracyStats) => number): number => list.reduce((t, s) => t + of(s.stats), 0);
  if (sum((s) => s.n) !== pooled.n) return 'the strata of the figure do not add up to its checkpoints';
  if (!list.every((s) => s.status === 'reported')) return null;
  const off = (of: (s: AccuracyStats) => number, scale: number): boolean => Math.abs(sum((s) => s.n * of(s)) / pooled.n - of(pooled)) > FIGURE_SLACK * scale + 1e-150;
  return off((s) => s.bias!, max) || off((s) => s.rmse! * s.rmse!, max * max) || !list.some((s) => s.stats.maxAbsResidual === max)
    || sum((s) => s.referenceUncertaintyCount) !== pooled.referenceUncertaintyCount
    ? 'the strata do not give the pooled figure'
    : null;
}

/** What a value that fits the schema still contradicts in itself, or null. */
function summaryContradiction(s: CheckpointSummaryRecord): string | null {
  const c = s.counts;
  const t = s.toleranceStatus;
  const a = s.accuracyStatus;
  if (s.methodVersion > CHECKPOINT_METHOD.version) return `it was made with version ${s.methodVersion} of the checkpoint method, and this OLV reads up to version ${CHECKPOINT_METHOD.version}`;
  if (c.total !== c.rejected + c.outside + c.otherInGrid + c.declaredInGrid) return 'the counts do not add up to the total';
  if (c.declaredInGrid !== c.returnedDeclared + c.missingDeclared) return 'the checkpoints with and without a height do not add up';
  if (c.returnedDeclared !== c.measured + c.interpolated) return 'the checkpoints on measured and interpolated cells do not add up';
  if (c.withinTolerance !== null && c.withinTolerance > c.returnedDeclared) return 'more checkpoints are within the tolerance than have a height';
  if (!toleranceStatusFits(s)) return 'the tolerance status does not follow from the tolerance and the counts';
  if ((t.state === 'reported') !== (c.withinTolerance !== null)) return 'the tolerance status and its count disagree';
  if (!accuracyStatusFits(s)) return 'the accuracy status does not follow from the counts and the tolerance status';
  if ((a.state === 'reported') !== (s.accuracy !== null)) return 'the accuracy status and its figure disagree';
  if (c.reportedRows !== (a.state === 'reported' ? c.returnedDeclared : 0)) return 'the reported rows and the accuracy status disagree';
  if (s.accuracy === null) return null;
  const { pooled, measuredOnly: m, ciZ } = s.accuracy;
  if (pooled.n !== c.reportedRows) return 'the figure and the reported rows disagree';
  const bad = statsProblem(pooled, ciZ) ?? strataProblem(pooled, s.accuracy.strata, ciZ);
  if (bad) return bad;
  const max = pooled.maxAbsResidual!;
  if (c.withinTolerance !== null) {
    const all = c.withinTolerance === c.returnedDeclared;
    if (all ? max > s.tolerance! + TOLERANCE_SLACK : max <= s.tolerance!) return 'the count within the tolerance and the largest difference disagree';
  }
  if (!measuredStatusFits(c, m)) return 'the measured-cell status does not follow from the counts';
  if ((m.state === 'reported') !== (m.pooled !== null)) return 'the measured-cell status and its figure disagree';
  if (m.pooled === null) return m.strata.length === 0 ? null : 'strata are given with no measured-cell figure';
  if (m.pooled.n !== c.measured) return 'the measured-cell figure and the counts disagree';
  if (m.pooled.maxAbsResidual !== null && m.pooled.maxAbsResidual > max) return 'the measured-cell figure has a larger difference than the largest of all';
  return statsProblem(m.pooled, ciZ) ?? strataProblem(m.pooled, m.strata, ciZ);
}

/** Why a value is not a valid summary, or null. */
export function checkpointSummaryProblem(value: unknown): string | null {
  return schemaProblem(CHECKPOINT_SUMMARY_SCHEMA, value, 'summary') ?? summaryContradiction(value as CheckpointSummaryRecord);
}

// Identity.

const nullableNumber: ClosedSchema = { type: 'nullable', of: { type: 'number' } };
const COMPARISON_ROW: ClosedSchema = {
  type: 'record',
  fields: {
    line: { type: 'number', integer: true }, id: { type: 'text' }, x: nullableNumber, y: nullableNumber, z: nullableNumber,
    usage: { type: 'text' }, stratum: { type: 'nullable', of: { type: 'text' } }, sigma: { type: 'nullable', of: { type: 'text' } }, problem: { type: 'nullable', of: { type: 'text' } },
  },
};
const COMPARISON_PARAMETERS: ClosedSchema = {
  type: 'record',
  fields: {
    method: { type: 'record', fields: { id: { type: 'text' }, version: { type: 'number', integer: true, min: 1 } } },
    terrainId: { type: 'text' },
    crs: { type: 'text' },
    unit: { type: 'text' },
    tolerance: nullableNumber,
    uncertaintyMeaning: { type: 'text', oneOf: REFERENCE_UNCERTAINTY_MEANINGS },
    minimumSample: { type: 'number', integer: true, min: 1 },
    rows: { type: 'list', of: COMPARISON_ROW },
  },
};

const finiteOrNull = (v: number | null): number | null => (v !== null && Number.isFinite(v) ? v : null);

export interface ComparisonIdentity {
  readonly comparisonId: string;
  readonly parametersSha256: string;
}

/** Rows checked and digested between two pauses. */
const ROWS_PER_STEP = 1024;

/** Rows `from` to `to` as canonical JSON, with a comma before every row but the first of all. */
function rowsText(c: CheckpointComparison, from: number, to: number): string {
  let text = '';
  for (let i = from; i < to; i++) {
    const r = c.samples[i]!.row;
    const value = {
      line: r.line, id: r.id, x: finiteOrNull(r.x), y: finiteOrNull(r.y), z: finiteOrNull(r.z),
      usage: r.usage ?? `not read: ${r.usageText}`, stratum: r.stratum, sigma: r.sigma === null ? null : String(r.sigma), problem: r.problem,
    };
    const problem = schemaProblem(COMPARISON_ROW, value, `parameters.rows[${i}]`);
    if (problem) throw new RangeError(problem);
    text += (i === 0 ? '' : ',') + canonicalJson(value);
  }
  return text;
}

/**
 * The digest of everything the comparison was computed from, and the ID made
 * from it. The same rows on the same terrain with the same settings give the
 * same ID. The scan's own ID is not part of it.
 */
export function comparisonIdentity(c: CheckpointComparison, f: ComparisonFrame): ComparisonIdentity {
  return runSteps(comparisonIdentitySteps(c, f));
}

/** {@link comparisonIdentity} in bounded steps: a pause after every {@link ROWS_PER_STEP} rows. */
export function* comparisonIdentitySteps(c: CheckpointComparison, f: ComparisonFrame): Steps<ComparisonIdentity> {
  const settings = {
    method: { ...CHECKPOINT_METHOD },
    terrainId: f.terrainId,
    crs: f.crs,
    unit: f.unit,
    tolerance: c.tolerance,
    uncertaintyMeaning: c.sigmaMeaning,
    minimumSample: CHECKPOINT_MIN_SAMPLE,
    rows: [],
  };
  const problem = schemaProblem(COMPARISON_PARAMETERS, settings, 'parameters');
  if (problem) throw new RangeError(problem);
  // The digest is of the canonical JSON of the settings with every row in the
  // list. A quote inside a text value is escaped, so this splits at the list.
  const [head, tail] = canonicalJson(settings).split('"rows":[]') as [string, string];
  const hasher = new IncrementalSha256();
  const encoder = new TextEncoder();
  const add = (text: string): void => { hasher.update(encoder.encode(text)); };
  add(`${head}"rows":[`);
  for (let from = 0; from < c.samples.length; from += ROWS_PER_STEP) {
    add(rowsText(c, from, Math.min(from + ROWS_PER_STEP, c.samples.length)));
    yield;
  }
  add(`]${tail}`);
  const sha = hasher.digestHex();
  return { comparisonId: `checkpoints-${sha.slice(0, 40)}`, parametersSha256: sha };
}

// Building.

function measuredOnlyOf(m: CheckpointResult | null): NonNullable<CheckpointSummaryRecord['accuracy']>['measuredOnly'] {
  if (m?.status === 'reported') return { state: 'reported', reason: null, pooled: m.pooled, strata: m.strata };
  const reason = m === null ? 'every-height-measured' : m.reason;
  return { state: m === null || reason === 'no-valid-residuals' ? 'unavailable' : 'refused', reason, pooled: null, strata: [] };
}

function toleranceStatusOf(c: CheckpointComparison): FigureStatus {
  const { toleranceDispute, eligible } = c.summary;
  if (toleranceDispute) return { state: 'refused', reason: toleranceDispute.reason };
  if (c.tolerance === null) return { state: 'unavailable', reason: 'tolerance-not-set' };
  if (eligible === 0) return { state: 'unavailable', reason: 'no-checkpoints' };
  return { state: 'reported', reason: null };
}

/** The summary of a comparison, from its own counts and figures. `identity` is its {@link comparisonIdentity} in `f`, when the caller has it. */
export function summaryOf(c: CheckpointComparison, f: ComparisonFrame, identity: ComparisonIdentity = comparisonIdentity(c, f)): CheckpointSummaryRecord {
  const s = c.summary;
  const a = s.accuracy;
  const toleranceStatus = toleranceStatusOf(c);
  return {
    schemaVersion: SCHEMA_VERSION,
    comparisonId: identity.comparisonId,
    sourceId: f.sourceId,
    terrainId: f.terrainId,
    methodVersion: CHECKPOINT_METHOD.version,
    crs: f.crs,
    unit: f.unit,
    tolerance: c.tolerance,
    counts: {
      total: s.total,
      rejected: s.rejected,
      outside: s.outside,
      otherInGrid: s.notIndependent,
      declaredInGrid: c.rowSets.declaredInGrid.length,
      returnedDeclared: c.rowSets.returnedDeclared.length,
      missingDeclared: s.nodata,
      measured: s.measured,
      interpolated: s.interpolated,
      withinTolerance: toleranceStatus.state === 'reported' ? c.rowSets.withinTolerance!.length : null,
      reportedRows: c.rowSets.reported.length,
    },
    toleranceStatus,
    accuracyStatus: a.status === 'reported'
      ? { state: 'reported', reason: null }
      : { state: a.reason === 'no-valid-residuals' ? 'unavailable' : 'refused', reason: a.reason },
    accuracy: a.status === 'reported'
      ? { pooled: a.pooled, strata: a.strata, measuredOnly: measuredOnlyOf(s.measuredOnly), ciZ: a.ciZ, ciAssumption: a.ciAssumption }
      : null,
  };
}

/** The stratum names in a list of figures that came from the checkpoint file. */
export function namedStrata(strata: readonly StratumAccuracy[]): string[] {
  return [...new Set(strata.map((x) => x.stratum))].filter((n) => n !== UNSTRATIFIED);
}

/** The summary with each stratum name from the file written as stratum-1, stratum-2 and so on. */
export function neutralStrata(s: CheckpointSummaryRecord): CheckpointSummaryRecord {
  if (!s.accuracy) return s;
  const { strata: all, measuredOnly: m } = s.accuracy;
  const neutral = new Map(namedStrata([...all, ...m.strata]).map((n, i) => [n, `stratum-${i + 1}`]));
  const rename = (list: readonly StratumAccuracy[]): StratumAccuracy[] => list.map((x) => ({ ...x, stratum: neutral.get(x.stratum) ?? x.stratum }));
  return { ...s, accuracy: { ...s.accuracy, strata: rename(all), measuredOnly: { ...m, strata: rename(m.strata) } } };
}

/** The shortest decimal text that reads back to `v`, with no exponent. */
function rawDecimal(v: number): string {
  const text = String(v);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!m) return text;
  const digits = m[2]! + (m[3] ?? '');
  const point = 1 + Number(m[4]);
  if (point <= 0) return `${m[1]}0.${'0'.repeat(-point)}${digits}`;
  return m[1] + digits.slice(0, point).padEnd(point, '0') + (digits.length > point ? `.${digits.slice(point)}` : '');
}

const yes = (v: boolean): string => (v ? 'yes' : 'no');

/** One row per checkpoint in file order: the results columns, then the version 2 columns. */
export function checkpointV2Csv(c: CheckpointComparison): string {
  const results = checkpointResultsRow(c.summary, resultsCsvDecimals(c.tolerance));
  const line = (s: CheckpointSample, i: number): string => [
    results(s),
    SCHEMA_VERSION,
    i,
    yes(s.eligible),
    yes(s.terrainZ !== null),
    s.terrainZ === null ? '' : rawDecimal(s.terrainZ),
    s.difference === null ? '' : rawDecimal(s.difference),
  ].join(',');
  return [V2_HEADER, ...c.samples.map((s, i) => line(s, i))].join('\n') + '\n';
}

/** The records of a CSV text, each as its fields. A quoted field may hold a line break. */
function csvRecords(text: string): string[][] {
  const out: string[][] = [];
  let open = '';
  for (const line of text.replace(/\n$/, '').split('\n')) {
    open = open === '' ? line : `${open}\n${line}`;
    if ((open.split('"').length - 1) % 2 === 0) {
      out.push(splitCsv(open));
      open = '';
    }
  }
  return out;
}

/** Where a version 2 CSV and its summary disagree, or null. The counts are taken again from the CSV text. */
export function checkpointPairProblem(csv: string, summary: CheckpointSummaryRecord): string | null {
  const invalid = checkpointSummaryProblem(summary);
  if (invalid) return invalid;
  const [header, ...rows] = csvRecords(csv);
  if (header?.join(',') !== V2_HEADER) return 'the CSV does not have the version 2 columns';
  const c = summary.counts;
  if (rows.length !== c.total) return `the CSV has ${rows.length} rows and the summary counts ${c.total}`;
  const at = Object.fromEntries(header.map((h, i) => [h, i]));
  const got = { rejected: 0, outside: 0, otherInGrid: 0, declaredInGrid: 0, returnedDeclared: 0, missingDeclared: 0, measured: 0, interpolated: 0, withinTolerance: 0, reportedRows: 0 };
  const used: { d: number; measured: boolean }[] = [];
  for (const [i, r] of rows.entries()) {
    const cell = (name: string): string => r[at[name]!]!;
    if (r.length !== header.length || cell('schema_version') !== String(SCHEMA_VERSION)) return `row ${i} of the CSV does not have the version 2 cells`;
    if (cell('row_index') !== String(i)) return `row_index is ${cell('row_index')} on row ${i} of the CSV`;
    const state = cell('status');
    if (state === 'rejected' || state === 'outside') { got[state]++; continue; }
    if (cell('eligible_for_tolerance') !== 'yes') { got.otherInGrid++; continue; }
    got.declaredInGrid++;
    if (cell('has_height') !== 'yes') { got.missingDeclared++; continue; }
    got.returnedDeclared++;
    if (cell('cell_height') === 'measured') got.measured++;
    else got.interpolated++;
    if (cell('within_tolerance') === 'yes') got.withinTolerance++;
    if (cell('in_accuracy') === 'yes') {
      got.reportedRows++;
      used.push({ d: Number(cell('terrain_minus_survey_raw')), measured: cell('cell_height') === 'measured' });
    }
  }
  for (const [name, n] of Object.entries(got) as Array<[keyof typeof got, number]>) {
    if (c[name] !== null && c[name] !== n) return `${name} is ${n} in the CSV and ${c[name]} in the summary`;
  }
  const a = summary.accuracy;
  if (!a) return null;
  return figureProblem(a.pooled, used.map((u) => u.d))
    ?? (a.measuredOnly.pooled ? figureProblem(a.measuredOnly.pooled, used.filter((u) => u.measured).map((u) => u.d)) : null);
}

/** Where the pooled figures are not those of the differences `d` in the CSV, or null. */
function figureProblem(stats: AccuracyStats, d: readonly number[]): string | null {
  const largest = d.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const own = {
    n: d.length,
    bias: d.reduce((s, v) => s + v, 0) / d.length,
    rmse: Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length),
    maxAbsResidual: largest,
  };
  for (const [name, v] of Object.entries(own) as Array<[keyof typeof own, number]>) {
    const said = stats[name];
    if (said !== null && !(Math.abs(said - v) <= 1e-9 * Math.max(1, largest))) return `${name} is ${v} from the rows of the CSV and ${said} in the summary`;
  }
  return null;
}

/** The ZIP of both files, then of `also`. Throws, with the disagreement, when they do not describe one comparison. */
export function checkpointResultsZip(c: CheckpointComparison, summary: CheckpointSummaryRecord, also: readonly ZipEntry[] = []): Uint8Array {
  const csv = checkpointV2Csv(c);
  const problem = checkpointPairProblem(csv, summary);
  if (problem) throw new Error(problem);
  const enc = new TextEncoder();
  return buildZip([
    { name: CHECKPOINT_V2_CSV, bytes: enc.encode(csv) },
    { name: CHECKPOINT_SUMMARY_JSON, bytes: enc.encode(`${JSON.stringify(summary, null, 2)}\n`) },
    ...also,
  ]);
}
