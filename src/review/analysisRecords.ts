/**
 * analysisRecords.ts: the structured records a version 2 review package holds.
 *
 * Each record is one JSON file at `analysis/<id>.json`. It repeats the
 * identifiers of its manifest entry and holds the basis, method and parameter
 * digest of the run with one closed payload per kind. A record is evidence of
 * a past run: reading one starts nothing and opens nothing.
 *
 * {@link analysisRecordFile} writes a record and {@link readAnalysisRecord}
 * reads one whose bytes were already checked against their recorded SHA-256.
 *
 * Pure: no DOM, no I/O.
 */
import { BASIS_SCHEMA, basisProblem, type Basis, type MethodVersion } from '../process/runRecord';
import { readClosedJson, schemaProblem, SHA256_HEX, type ClosedSchema } from '../process/closedSchema';
import { ATTENTION_REASON_CODE as REASON } from '../terrain/export/demAttention';
import { CHECKPOINT_METHOD, CHECKPOINT_SUMMARY_SCHEMA, checkpointSummaryProblem, type CheckpointSummaryRecord } from '../validation/checkpointExport';
import type { PackageFile } from './buildPackage';
import { ANALYSIS_ID, ANALYSIS_RECORD_MAX_BYTES, type ReviewAnalysisEntry } from './packageManifest';

/** A group of terrain cells flagged for one reason. */
export interface TerrainFindingPayload {
  readonly gridId: string;
  /**
   * Lowest cell index of the group: row × columns + column, south row first.
   * The payload holds neither the grid nor the cells of the group, so a reader
   * checks this and `focusCell` against the bounds and each other, and cannot
   * tell whether either cell belongs to the group.
   */
  readonly componentKey: number;
  /** [column, row], south row first. */
  readonly focusCell: readonly [number, number];
  /** [first column, first row, last column, last row], all included. */
  readonly bounds: readonly [number, number, number, number];
  readonly reasonCode: number;
  /** Cells at attention level 1, 2 and 3. */
  readonly levelCounts: readonly [number, number, number];
  readonly measured: number;
  readonly interpolated: number;
  readonly maxResidual: number | null;
  readonly zUnit: string | null;
  readonly sensitivityIncluded: boolean;
}

export interface ZoneHeights {
  readonly count: number;
  readonly min: number | null;
  readonly max: number | null;
  readonly mean: number | null;
}

/** Heights of the grid cells whose centre lies in a zone. */
export interface ZoneSummaryPayload {
  readonly zoneId: string;
  readonly geometrySha256: string;
  readonly gridId: string;
  readonly rule: 'center-included-v1';
  readonly selected: number;
  readonly measured: number;
  readonly interpolated: number;
  readonly missing: number;
  readonly validFraction: number | null;
  readonly allValid: ZoneHeights;
  readonly measuredOnly: ZoneHeights;
  readonly coverage: Basis['coverage'];
  readonly complete: boolean;
  readonly pastSource: boolean;
  /** Unit of the heights. */
  readonly units: string;
  readonly methodVersion: number;
  /** SHA-256 of the area receipt, which stays with the author. */
  readonly receiptSha256: string;
}

interface RecordBase<K extends string, P> {
  readonly id: string;
  readonly kind: K;
  readonly version: 1;
  readonly sourceId: string;
  readonly viewId?: string;
  readonly findingId?: string;
  readonly basis: Basis;
  readonly method: MethodVersion;
  readonly parametersSha256: string;
  readonly warnings: readonly string[];
  readonly payload: P;
}
export type AnalysisRecord =
  | RecordBase<'terrain-finding', TerrainFindingPayload>
  | RecordBase<'checkpoint-summary', CheckpointSummaryRecord>
  | RecordBase<'zone-summary', ZoneSummaryPayload>;
export type AnalysisKind = AnalysisRecord['kind'];

const count: ClosedSchema = { type: 'number', integer: true, min: 0 };
const id: ClosedSchema = { type: 'text', pattern: ANALYSIS_ID };
const digest: ClosedSchema = { type: 'text', pattern: SHA256_HEX };
const text = (max: number): ClosedSchema => ({ type: 'text', pattern: /^[^\p{Cc}]+$/u, max });
const nullable = (of: ClosedSchema): ClosedSchema => ({ type: 'nullable', of });
const positiveVersion: ClosedSchema = { type: 'number', integer: true, min: 1 };
const REASONS: readonly number[] = [REASON.LONG_INTERPOLATION, REASON.LOW_SUPPORT, REASON.EDGE_AFFECTED, REASON.MODEL_SENSITIVITY, REASON.RECONSTRUCTION_RESIDUAL];

const heights: ClosedSchema = { type: 'record', fields: { count, min: nullable({ type: 'number' }), max: nullable({ type: 'number' }), mean: nullable({ type: 'number' }) } };

function findingProblem(p: TerrainFindingPayload): string | null {
  const [c0, r0, c1, r1] = p.bounds;
  const [col, row] = p.focusCell;
  const cells = p.measured + p.interpolated;
  if (cells === 0) return 'the finding has no cells';
  if (p.levelCounts[0] + p.levelCounts[1] + p.levelCounts[2] !== cells) return 'the level counts and the cell counts do not add up to one size';
  if (c1 < c0 || r1 < r0) return 'the bounds are not in order';
  if (!Number.isSafeInteger((c1 + 1) * (r1 + 1))) return 'the bounds are past the largest grid';
  const w = c1 - c0 + 1;
  const h = r1 - r0 + 1;
  // Cells joined by their edges need at least this many to reach every side of their bounds.
  if (cells > w * h || cells < w + h - 1) return 'the bounds do not fit the number of cells';
  if (col < c0 || col > c1 || row < r0 || row > r1) return 'the focus cell lies outside the bounds';
  if (!keyFits(p.componentKey, p.bounds, p.focusCell)) return 'componentKey is not a cell on the first row of the bounds, at or before the focus cell';
  if (!REASONS.includes(p.reasonCode)) return `reasonCode ${p.reasonCode} is not one a finding can have`;
  if (p.reasonCode === REASON.MODEL_SENSITIVITY && !p.sensitivityIncluded) return 'the reason is model sensitivity, and none was included';
  if (p.reasonCode === REASON.RECONSTRUCTION_RESIDUAL && p.maxResidual === null) return 'the reason is a reconstruction residual, and none is given';
  return p.maxResidual !== null && p.zUnit === null ? 'a residual is given with no unit' : null;
}

/**
 * Whether `key`, the lowest cell index of a group, can lie on the first row of
 * its bounds. The record does not hold the number of grid columns, so any
 * number that covers the bounds is allowed: key = row × columns + column.
 */
function keyFits(key: number, [c0, r0, c1]: TerrainFindingPayload['bounds'], [focusCol, focusRow]: TerrainFindingPayload['focusCell']): boolean {
  // The key is the first cell of the group in row order, so it is not after a focus cell on its row.
  const last = Math.min(focusRow === r0 ? focusCol : c1, key - r0 * (c1 + 1));
  if (r0 === 0) return key >= c0 && key <= last;
  // The largest column up to `last` that leaves a whole number of columns for each row.
  return last - ((((last - key) % r0) + r0) % r0) >= c0;
}

/** Slack for a mean summed in double precision, relative to the heights. */
const MEAN_SLACK = 1e-9;

function heightsProblem(h: ZoneHeights, cells: number, what: string): string | null {
  if (h.count !== cells) return `the ${what} count and the cells with a height disagree`;
  if (cells === 0) return h.min === null && h.max === null && h.mean === null ? null : `${what} figures are given for no cells`;
  if (h.min === null || h.max === null || h.mean === null) return `${what} figures are missing`;
  const range = h.min > h.max ? null : sumRange(cells, h.min, h.max, true, true);
  return range === null || !within(h.mean, range[0] / cells, range[1] / cells, heightSlack(h)) ? `the ${what} mean is outside its range` : null;
}

const heightSlack = (h: ZoneHeights): number => MEAN_SLACK * Math.max(1, Math.abs(h.min!), Math.abs(h.max!));
const within = (v: number, low: number, high: number, slack: number): boolean => v >= low - slack && v <= high + slack;

/** Lowest and highest sum of `n` heights from `min` to `max`, when one of them must be `min`, `max` or both. Null when `n` is too few. */
function sumRange(n: number, min: number, max: number, hasMin: boolean, hasMax: boolean): readonly [number, number] | null {
  const free = n - (min === max ? Number(hasMin || hasMax) : Number(hasMin) + Number(hasMax));
  if (free < 0) return null;
  return [min * (hasMax ? n - 1 : n) + (hasMax ? max : 0), max * (hasMin ? n - 1 : n) + (hasMin ? min : 0)];
}

/** What the figures over all heights and over the measured ones contradict in each other, or null. Both hold at least one height. */
function splitProblem(all: ZoneHeights, measured: ZoneHeights): string | null {
  const interpolated = all.count - measured.count;
  const slack = heightSlack(all);
  if (interpolated === 0) {
    return all.min === measured.min && all.max === measured.max && Math.abs(all.mean! - measured.mean!) <= slack ? null : 'every height is measured, and the two sets of figures differ';
  }
  if (measured.min! < all.min! || measured.max! > all.max!) return 'the measured heights go past the range of all heights';
  // A lowest or highest height that no measured cell has is on an interpolated one.
  const rest = sumRange(interpolated, all.min!, all.max!, all.min! < measured.min!, all.max! > measured.max!);
  if (rest === null) return 'the interpolated cells are too few to give the range of all heights';
  const sum = measured.mean! * measured.count;
  return within(all.mean!, (sum + rest[0]) / all.count, (sum + rest[1]) / all.count, slack) ? null : 'the mean of all heights does not follow from the measured mean and the range';
}

function zoneProblem(p: ZoneSummaryPayload, basis: Basis): string | null {
  const valid = p.measured + p.interpolated;
  if (p.selected !== valid + p.missing) return 'the cells do not add up to the selected count';
  if (p.selected === 0 ? p.validFraction !== null : p.validFraction === null || Math.abs(p.validFraction - valid / p.selected) > 1e-12) return 'the valid fraction does not follow from the cells';
  const bad = heightsProblem(p.allValid, valid, 'all-height') ?? heightsProblem(p.measuredOnly, p.measured, 'measured-height');
  if (bad) return bad;
  const split = p.measured > 0 ? splitProblem(p.allValid, p.measuredOnly) : null;
  if (split) return split;
  if (basis.area === null || basis.coverage !== p.coverage || basis.area.complete !== p.complete || basis.area.pastSource !== p.pastSource) return 'the zone and its basis disagree';
  return null;
}

interface KindSpec {
  readonly payload: ClosedSchema;
  /** What the payload still contradicts, once it fits its schema. */
  readonly problem: (r: AnalysisRecord) => string | null;
}

const KINDS: Readonly<Record<AnalysisKind, KindSpec>> = {
  'terrain-finding': {
    payload: {
      type: 'record',
      fields: {
        gridId: text(200),
        componentKey: count,
        focusCell: { type: 'list', length: 2, of: count },
        bounds: { type: 'list', length: 4, of: count },
        reasonCode: count,
        levelCounts: { type: 'list', length: 3, of: count },
        measured: count,
        interpolated: count,
        maxResidual: nullable({ type: 'number', min: 0 }),
        zUnit: nullable(text(40)),
        sensitivityIncluded: { type: 'flag' },
      },
    },
    problem: (r) => (r.kind === 'terrain-finding' ? findingProblem(r.payload) : null),
  },
  'checkpoint-summary': {
    payload: CHECKPOINT_SUMMARY_SCHEMA,
    problem: (r) => {
      if (r.kind !== 'checkpoint-summary') return null;
      if (r.method.id !== CHECKPOINT_METHOD.id) return 'the record names another method than the checkpoint comparison';
      if (r.payload.sourceId !== r.sourceId) return 'the summary names another scan than its record';
      if (r.payload.methodVersion !== r.method.version) return 'the summary and its record name different method versions';
      return checkpointSummaryProblem(r.payload);
    },
  },
  'zone-summary': {
    payload: {
      type: 'record',
      fields: {
        zoneId: id,
        geometrySha256: digest,
        gridId: text(200),
        rule: { type: 'text', oneOf: ['center-included-v1'] },
        selected: count,
        measured: count,
        interpolated: count,
        missing: count,
        validFraction: nullable({ type: 'number', min: 0, max: 1 }),
        allValid: heights,
        measuredOnly: heights,
        coverage: { type: 'text', oneOf: ['full', 'sampled', 'resident-only', 'partial'] },
        complete: { type: 'flag' },
        pastSource: { type: 'flag' },
        units: text(40),
        methodVersion: positiveVersion,
        receiptSha256: digest,
      },
    },
    problem: (r) => {
      if (r.kind !== 'zone-summary') return null;
      if (r.payload.methodVersion !== r.method.version) return 'the zone and its record name different method versions';
      return zoneProblem(r.payload, r.basis);
    },
  },
};

const RECORD_VERSION = 1;
const isKind = (k: string): k is AnalysisKind => Object.hasOwn(KINDS, k);

const recordSchema = (kind: AnalysisKind): ClosedSchema => ({
  type: 'record',
  optional: ['viewId', 'findingId'],
  fields: {
    id,
    kind: { type: 'text', oneOf: [kind] },
    version: { type: 'number', integer: true, min: RECORD_VERSION, max: RECORD_VERSION },
    sourceId: text(100),
    viewId: text(100),
    findingId: text(100),
    basis: BASIS_SCHEMA,
    method: { type: 'record', fields: { id: { type: 'text', pattern: /^[a-z0-9][a-z0-9.-]{0,99}$/ }, version: positiveVersion } },
    parametersSha256: digest,
    warnings: { type: 'list', max: 20, of: text(500) },
    payload: KINDS[kind].payload,
  },
});

/** What a record that fits its schema still contradicts, or null. */
const recordProblem = (r: AnalysisRecord): string | null => basisProblem(r.basis) ?? KINDS[r.kind].problem(r);

/** A local or network path, or a web address that carries a query or a sign-in. */
const PRIVATE_TEXT = /file:\/\/|(?:^|[\s"'(])[A-Za-z]:\\|\\\\[^\\\s]+\\|(?:^|[\s"'(])\/(?:Users|home|private|var|tmp|mnt|Volumes)\/|\bhttps?:\/\/[^\s"]*[?@]/;

function holdsPrivateText(v: unknown): boolean {
  if (typeof v === 'string') return PRIVATE_TEXT.test(v);
  return typeof v === 'object' && v !== null && Object.values(v).some(holdsPrivateText);
}

/** The bytes of a record's file, or why a reader would refuse them. `tooLarge` marks a record refused for its size alone. */
export function encodeAnalysisRecord(record: AnalysisRecord): { readonly bytes: Uint8Array } | { readonly problem: string; readonly tooLarge: boolean } {
  const problem = schemaProblem(recordSchema(record.kind), record, 'record') ?? recordProblem(record);
  if (problem) return { problem, tooLarge: false };
  if (holdsPrivateText(record)) return { problem: 'it holds a local path or a private web address', tooLarge: false };
  const bytes = new TextEncoder().encode(`${JSON.stringify(record, null, 2)}\n`);
  return bytes.length > ANALYSIS_RECORD_MAX_BYTES ? { problem: 'it is over 1 MiB, the most one record holds', tooLarge: true } : { bytes };
}

/** The file and manifest entry of a record. Throws when a reader would refuse it. */
export function analysisRecordFile(record: AnalysisRecord): { readonly entry: ReviewAnalysisEntry; readonly file: PackageFile } {
  const made = encodeAnalysisRecord(record);
  if ('problem' in made) throw new Error(`The ${record.kind} record cannot be packaged: ${made.problem}.`);
  const { bytes } = made;
  const path = `analysis/${record.id}.json`;
  return {
    entry: {
      id: record.id,
      kind: record.kind,
      version: record.version,
      sourceId: record.sourceId,
      ...(record.viewId !== undefined ? { viewId: record.viewId } : {}),
      ...(record.findingId !== undefined ? { findingId: record.findingId } : {}),
      path,
    },
    file: { path, type: 'analysis', mediaType: 'application/json', bytes },
  };
}

export type AnalysisRead =
  | { readonly ok: true; readonly record: AnalysisRecord }
  | { readonly ok: false; readonly code: 'schema.unsupported' | 'artifact.invalid' | 'artifact.mismatch'; readonly message: string };

/** Read the record of a manifest entry from bytes that match their recorded SHA-256. */
export function readAnalysisRecord(entry: ReviewAnalysisEntry, bytes: Uint8Array): AnalysisRead {
  if (!isKind(entry.kind) || entry.version !== RECORD_VERSION) {
    return { ok: false, code: 'schema.unsupported', message: `This version of OLV does not read “${entry.kind}” records of version ${entry.version}.` };
  }
  const read = readClosedJson(bytes, recordSchema(entry.kind));
  if (!read.ok) return { ok: false, code: 'artifact.invalid', message: `The record is not valid: ${read.problem}.` };
  const record = read.value as AnalysisRecord;
  for (const k of ['id', 'sourceId', 'viewId', 'findingId'] as const) {
    if (record[k] !== entry[k]) return { ok: false, code: 'artifact.mismatch', message: `The record and the package list give different values for ${k}.` };
  }
  const problem = recordProblem(record);
  return problem ? { ok: false, code: 'artifact.invalid', message: `The record is not valid: ${problem}.` } : { ok: true, record };
}
