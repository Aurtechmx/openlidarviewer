/**
 * runRecord.ts: the plain records that name a run, its inputs, what it read
 * and how it ended, plus the ticket that tells a current run from an older one.
 *
 * Everything here can be written as JSON. Buffers, file handles, credentials
 * and scene objects stay outside.
 */
import type { Coverage } from './ProcessPlan';
import { canonicalJson } from '../canonicalHash';
import { sha256Hex } from '../terrain/export/sha256';
import type { AnalysedBasis } from '../terrain/export/analysedBasis';
import { schemaProblem, SHA256_HEX, type ClosedSchema } from './closedSchema';

/** What an input's `value` proves: a whole-file hash, a header fingerprint, a remote version, or this session only. */
type InputIdentity = 'sha256' | 'copc-head-root' | 'remote-version' | 'session-only';

export interface InputKey {
  readonly id: string;
  readonly identity: InputIdentity;
  readonly value: string;
}

export interface MethodVersion {
  readonly id: string;
  readonly version: number;
}

export interface RunKey {
  readonly jobId: string;
  readonly generation: number;
  readonly inputs: readonly InputKey[];
  readonly parametersSha256: string;
  readonly method: MethodVersion;
}

export interface Basis {
  readonly coverage: Coverage;
  readonly scope: 'source' | 'area';
  /** Points analysed. */
  readonly analysed: number;
  /** Points the source declares, or null when it states no total. */
  readonly declared: number | null;
  readonly area: null | {
    readonly selectionSha256: string;
    readonly requiredNodes: number;
    readonly readNodes: number;
    readonly complete: boolean;
    readonly pastSource: boolean;
  };
}

export type RunStop = { readonly state: 'refused' | 'failed' | 'stale' | 'cancelled'; readonly code: string; readonly detail: string };
export type Outcome<T> =
  | { readonly state: 'ready'; readonly key: RunKey; readonly basis: Basis | null; readonly value: T; readonly warnings: readonly string[] }
  | RunStop;

const count: ClosedSchema = { type: 'number', integer: true, min: 0 };

export const BASIS_SCHEMA: ClosedSchema = {
  type: 'record',
  fields: {
    coverage: { type: 'text', oneOf: ['full', 'sampled', 'resident-only', 'partial'] satisfies Coverage[] },
    scope: { type: 'text', oneOf: ['source', 'area'] },
    analysed: count,
    declared: { type: 'nullable', of: count },
    area: {
      type: 'nullable',
      of: {
        type: 'record',
        fields: {
          selectionSha256: { type: 'text', pattern: SHA256_HEX },
          requiredNodes: count,
          readNodes: count,
          complete: { type: 'flag' },
          pastSource: { type: 'flag' },
        },
      },
    },
  },
};

/** What a basis that fits {@link BASIS_SCHEMA} still contradicts in itself, or null. */
export function basisProblem(b: Basis): string | null {
  if ((b.scope === 'area') !== (b.area !== null)) return 'the basis scope and its area disagree';
  if (b.declared !== null && b.analysed > b.declared) return 'the basis analysed more points than the scan declares';
  if (b.area && b.area.readNodes > b.area.requiredNodes) return 'the basis read more nodes than it required';
  if (b.area?.complete && b.area.readNodes !== b.area.requiredNodes) return 'the basis is marked complete with nodes unread';
  return null;
}

/**
 * SHA-256 of a set of parameters, as lowercase hex.
 *
 * The value must fit its closed schema. Keys are then sorted in UTF-16 order
 * at every level, lists keep their order, and the compact JSON is hashed as
 * UTF-8. Negative zero is written as 0. `canonicalJson` gives that text for a
 * checked value; on its own it writes NaN and infinities as null and accepts
 * unpaired surrogates, and `canonicalHash` is a 32-bit hash. Quantities carry
 * their unit factor as a field of their own.
 *
 * Throws a RangeError that names the first field that does not fit.
 */
export function parametersSha256(schema: ClosedSchema, value: unknown): string {
  const problem = schemaProblem(schema, value, 'parameters');
  if (problem) throw new RangeError(problem);
  return sha256Hex(new TextEncoder().encode(canonicalJson(value)));
}

const AREA_SELECTION: ClosedSchema = {
  type: 'record',
  fields: {
    polygon: { type: 'list', of: { type: 'list', length: 2, of: { type: 'number' } } },
    heightRange: { type: 'nullable', of: { type: 'list', length: 2, of: { type: 'number' } } },
    edgeTolerance: { type: 'number', min: 0 },
  },
};

/** The basis of a run from the counts and area its analysis recorded. */
export function basisOf(b: AnalysedBasis): Basis {
  const a = b.area;
  return {
    coverage: b.coverage,
    scope: a ? 'area' : 'source',
    analysed: b.analysedPointCount,
    declared: b.declaredPointCount,
    area: a
      ? {
          selectionSha256: parametersSha256(AREA_SELECTION, {
            polygon: a.polygon.map(([x, y]) => [x, y]),
            heightRange: a.heightRange ? [...a.heightRange] : null,
            edgeTolerance: a.edgeTolerance,
          }),
          requiredNodes: a.nodesRequired,
          readNodes: a.nodesRead,
          complete: a.complete,
          pastSource: a.pastSource,
        }
      : null,
  };
}

/** What a reader of the basis must also know: a clip box, several scans, an incomplete or overreaching area. */
export function basisWarnings(b: AnalysedBasis): string[] {
  const out: string[] = [];
  if (b.clip) out.push('The analysis was limited to loaded points inside a clip box.');
  if ((b.scanCount ?? 1) > 1) out.push(`The analysis read ${b.scanCount} scans together.`);
  if (b.area && !b.area.complete) out.push('Some points of the selected area could not be read.');
  if (b.area?.pastSource) out.push('The selected area reaches past the scan, and nothing was read there.');
  return out;
}

/** A random version 4 UUID. `crypto.randomUUID` does not exist on a page served over plain HTTP; `getRandomValues` does. */
function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/** This page load. A key of another load holds another value, so the two never match. */
const SESSION = newId();

/** The key of an input: its whole-file SHA-256, or one that is valid in this session only. */
export function inputKey(id: string, sha256: string | null): InputKey {
  return sha256 !== null && SHA256_HEX.test(sha256)
    ? { id, identity: 'sha256', value: sha256 }
    : { id, identity: 'session-only', value: `${SESSION}:${id}` };
}

/** The key of one run. Refuses an input listed twice. */
export function runKey(ticket: RunTicket, inputs: readonly InputKey[], parameters: string, method: MethodVersion): RunKey {
  const seen = new Set<string>();
  for (const i of inputs) {
    if (seen.has(i.id)) throw new RangeError(`the input "${i.id}" is listed twice`);
    seen.add(i.id);
  }
  return { jobId: ticket.jobId, generation: ticket.generation, inputs, parametersSha256: parameters, method };
}

export interface RunTicket {
  readonly jobId: string;
  readonly generation: number;
  /** Aborts when the run is superseded or cancelled. */
  readonly signal: AbortSignal;
}

/**
 * Hands out one current ticket at a time. Starting a run, or invalidating,
 * aborts the one before it, and a ticket that is not current stops being
 * accepted.
 */
export class RunSequence {
  private generation = 0;
  private active: AbortController | null = null;

  begin(): RunTicket {
    this.invalidate();
    this.active = new AbortController();
    return { jobId: newId(), generation: this.generation, signal: this.active.signal };
  }

  /** Drop the current ticket: its inputs changed or its owner closed. */
  invalidate(): void {
    this.generation++;
    this.active?.abort();
    this.active = null;
  }

  isCurrent(ticket: RunTicket): boolean {
    return ticket.generation === this.generation && !ticket.signal.aborted;
  }

  /** The awaited value, or null when the ticket stopped being current while it was awaited. A rejection of a dropped run is dropped with it. */
  async current<T>(ticket: RunTicket, work: Promise<T>): Promise<{ readonly value: T } | null> {
    try {
      const value = await work;
      return this.isCurrent(ticket) ? { value } : null;
    } catch (e) {
      if (!this.isCurrent(ticket)) return null;
      throw e;
    }
  }
}
