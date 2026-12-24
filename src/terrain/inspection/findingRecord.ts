/**
 * findingRecord.ts: a saved group of flagged terrain cells, as a session note
 * keeps it and as a review package carries it.
 *
 * Reading one opens no grid and starts nothing. Pure: no DOM, no I/O.
 */
import { schemaProblem, SHA256_HEX, type ClosedSchema } from '../../process/closedSchema';
import { BASIS_SCHEMA, basisProblem, type Basis, type MethodVersion } from '../../process/runRecord';
import { ATTENTION_REASON_CODE as REASON } from '../export/attentionCodes';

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

/** A finding with the run it came from. */
export interface TerrainFinding {
  readonly payload: TerrainFindingPayload;
  /** What the analysis read, or null when it did not record it. */
  readonly basis: Basis | null;
  readonly method: MethodVersion;
  readonly parametersSha256: string;
  /** Scans the analysis read together. */
  readonly scans: number;
  readonly warnings: readonly string[];
}

const count: ClosedSchema = { type: 'number', integer: true, min: 0 };
const text = (max: number): ClosedSchema => ({ type: 'text', pattern: /^[^\p{Cc}]+$/u, max });
const nullable = (of: ClosedSchema): ClosedSchema => ({ type: 'nullable', of });
const REASONS: ReadonlySet<number> = new Set([REASON.LONG_INTERPOLATION, REASON.LOW_SUPPORT, REASON.EDGE_AFFECTED, REASON.MODEL_SENSITIVITY, REASON.RECONSTRUCTION_RESIDUAL]);

/** Name of each reason a finding can have. */
export const FINDING_REASON: Readonly<Record<number, string>> = {
  [REASON.LONG_INTERPOLATION]: 'long interpolation',
  [REASON.LOW_SUPPORT]: 'low support',
  [REASON.EDGE_AFFECTED]: 'edge affected',
  [REASON.MODEL_SENSITIVITY]: 'model sensitivity',
  [REASON.RECONSTRUCTION_RESIDUAL]: 'reconstruction residual',
};

export const TERRAIN_FINDING_SCHEMA: ClosedSchema = {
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
};

export const RECORD_METHOD: ClosedSchema = {
  type: 'record',
  fields: { id: { type: 'text', pattern: /^[a-z0-9][a-z0-9.-]{0,99}$/ }, version: { type: 'number', integer: true, min: 1 } },
};
export const RECORD_WARNINGS: ClosedSchema = { type: 'list', max: 20, of: text(500) };

const FINDING_SCHEMA: ClosedSchema = {
  type: 'record',
  fields: {
    payload: TERRAIN_FINDING_SCHEMA,
    basis: nullable(BASIS_SCHEMA),
    method: RECORD_METHOD,
    parametersSha256: { type: 'text', pattern: SHA256_HEX },
    scans: { type: 'number', integer: true, min: 1 },
    warnings: RECORD_WARNINGS,
  },
};

/** What a payload that fits its schema still contradicts, or null. */
export function terrainFindingProblem(p: TerrainFindingPayload): string | null {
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
  if (!REASONS.has(p.reasonCode)) return `reasonCode ${p.reasonCode} is not one a finding can have`;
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

/** The finding data of a session note. Null when it is absent or not valid; the note itself is kept either way. */
export function parseTerrainFinding(v: unknown): TerrainFinding | null {
  if (v === undefined || schemaProblem(FINDING_SCHEMA, v) !== null) return null;
  const f = v as TerrainFinding;
  return terrainFindingProblem(f.payload) === null && (f.basis === null || basisProblem(f.basis) === null) ? structuredClone(f) : null;
}
