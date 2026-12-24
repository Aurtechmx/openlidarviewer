/**
 * surfacePolicyRecord.ts: `surface-policy.json`, the record a DEM package
 * holds when its DSM and height above ground leave out returns classed as
 * noise (7, 18).
 *
 * Pure: no DOM, no I/O.
 */
import { BASIS_SCHEMA, basisProblem, type Basis } from '../../process/runRecord';
import { schemaProblem, type ClosedSchema } from '../../process/closedSchema';
import type { ClassOrigin } from '../../model/PointCloud';

/** Which returns the DSM and the height above ground keep. */
export type SurfacePolicy = 'all-returns' | 'exclude-noise-7-18';

export const SURFACE_POLICY_JSON = 'surface-policy.json';
/** Raised when the filtered surfaces are computed another way. */
export const SURFACE_POLICY_METHOD_VERSION = 1;

export interface SurfacePolicyRecord {
  readonly schemaVersion: 1;
  readonly surfacePolicy: 'exclude-noise-7-18';
  readonly methodVersion: number;
  /** `sha256:` and the digest of the source file, or `name:` and the scan's name when no digest is held. */
  readonly sourceId: string;
  /** Null when the analysis did not record what it read. */
  readonly basis: Basis | null;
  /** Null when the analysis did not record where the classes came from. */
  readonly classProvenance: ClassOrigin | null;
  readonly excluded7: number;
  readonly excluded18: number;
  /** DSM cells that keep a height, and another one than with every return. */
  readonly changedFiniteTops: number;
  /** DSM cells that held only noise and are NoData. */
  readonly lostTops: number;
  /** Unit of the heights; null when not known. */
  readonly zUnit: string | null;
  readonly noData: number;
  readonly dsm: readonly string[];
  readonly chm: readonly string[];
}

const count: ClosedSchema = { type: 'number', integer: true, min: 0 };
const members: ClosedSchema = { type: 'list', length: 2, of: { type: 'text', max: 500 } };

const SURFACE_POLICY_SCHEMA: ClosedSchema = {
  type: 'record',
  fields: {
    schemaVersion: { type: 'number', integer: true, min: 1, max: 1 },
    surfacePolicy: { type: 'text', oneOf: ['exclude-noise-7-18'] },
    methodVersion: { type: 'number', integer: true, min: 1 },
    sourceId: { type: 'text', pattern: /^(?:sha256:[0-9a-f]{64}|name:.+)$/su },
    basis: { type: 'nullable', of: BASIS_SCHEMA },
    classProvenance: { type: 'nullable', of: { type: 'text', oneOf: ['source', 'edited', 'derived', 'mixed', 'unknown'] satisfies ClassOrigin[] } },
    excluded7: count,
    excluded18: count,
    changedFiniteTops: count,
    lostTops: count,
    zUnit: { type: 'nullable', of: { type: 'text', max: 40 } },
    noData: { type: 'number' },
    dsm: members,
    chm: members,
  },
};

/** Why a value is not a valid record, or null. */
export function surfacePolicyProblem(value: unknown): string | null {
  const bad = schemaProblem(SURFACE_POLICY_SCHEMA, value, 'surface policy');
  if (bad) return bad;
  const r = value as SurfacePolicyRecord;
  if (r.excluded7 + r.excluded18 === 0 && r.changedFiniteTops + r.lostTops > 0) return 'tops changed with no return left out';
  return r.basis ? basisProblem(r.basis) : null;
}

/** The file's bytes. Throws when the record contradicts itself. */
export function surfacePolicyBytes(record: SurfacePolicyRecord): Uint8Array {
  const problem = surfacePolicyProblem(record);
  if (problem) throw new Error(`The surface policy record is not valid: ${problem}.`);
  return new TextEncoder().encode(`${JSON.stringify(record, null, 2)}\n`);
}
