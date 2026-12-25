/**
 * analysisRunRecord.ts: what one repeat analysis ran on and how it ended.
 *
 * The record names inputs by digest and holds no file name, address, outline,
 * checkpoint position or checkpoint ID. The check of the grid's origin states a
 * map position. Its run identity and its times are the only fields that
 * two runs of the same inputs give differently; {@link scientificPart} is the
 * rest, for comparing them.
 *
 * Pure: no DOM, no I/O.
 */
import { BASIS_SCHEMA, basisProblem, type Basis, type InputKey, type MethodVersion, type RunStop } from './runRecord';
import { readClosedJson, schemaProblem, SHA256_HEX, type ClosedSchema } from './closedSchema';
import { RECIPE_OPS, RECIPE_STEPS_SCHEMA, recipeStepsProblem, type RecipeOp, type RecipeStep } from './analysisRecipe';

const FORMAT = 'olv.analysis-run';
const VERSION = 1;

/** `waiting` is a step that needs a person: the review is prepared only when one asks for it. */
export type RunStepState = 'done' | 'waiting' | RunStop['state'] | 'not-run';

export interface RunCheck {
  readonly name: string;
  readonly stated: string;
  readonly repeated: string;
  readonly same: boolean;
}

/** The populations of a checkpoint comparison and whether each figure was given. */
export interface RunComparison {
  readonly comparisonId: string;
  readonly mappingSha256: string;
  readonly counts: {
    readonly total: number;
    readonly rejected: number;
    readonly outside: number;
    readonly declaredInGrid: number;
    readonly returnedDeclared: number;
    readonly missingDeclared: number;
    readonly measured: number;
    readonly interpolated: number;
    readonly withinTolerance: number | null;
  };
  /** A figure that is `refused` or `unavailable` has a reason, and the run gives no accuracy claim for it. */
  readonly accuracy: { readonly state: 'reported' | 'refused' | 'unavailable'; readonly reason: string | null };
  readonly tolerance: { readonly state: 'reported' | 'refused' | 'unavailable'; readonly reason: string | null };
}

export interface AnalysisRunRecord {
  readonly format: typeof FORMAT;
  readonly version: typeof VERSION;
  readonly software: { readonly version: string; readonly commit: string | null };
  readonly run: { readonly jobId: string; readonly generation: number };
  readonly recipe: { readonly sha256: string; readonly steps: readonly RecipeStep[] };
  readonly inputs: readonly InputKey[];
  /** What the checks of the scan's identity cover. */
  readonly identityScope: 'whole-file' | 'head-and-root' | 'not-established';
  readonly basis: Basis | null;
  readonly methods: readonly MethodVersion[];
  readonly steps: ReadonlyArray<{ readonly op: RecipeOp; readonly state: RunStepState }>;
  /** Null for a run that finished its steps. */
  readonly stop: RunStop | null;
  readonly checks: readonly RunCheck[];
  readonly comparison: RunComparison | null;
  readonly warnings: readonly string[];
  readonly artifacts: ReadonlyArray<{ readonly id: string; readonly sha256: string }>;
  readonly times: { readonly startedAt: string; readonly elapsedMs: number };
}

const text = (max: number): ClosedSchema => ({ type: 'text', max });
const record = (fields: Readonly<Record<string, ClosedSchema>>): ClosedSchema => ({ type: 'record', fields });
const nullable = (of: ClosedSchema): ClosedSchema => ({ type: 'nullable', of });
const digest: ClosedSchema = { type: 'text', pattern: SHA256_HEX };
const count: ClosedSchema = { type: 'number', integer: true, min: 0 };
const figure = record({ state: { type: 'text', oneOf: ['reported', 'refused', 'unavailable'] }, reason: nullable(text(60)) });
const STOPS = ['refused', 'failed', 'stale', 'cancelled'] as const satisfies readonly RunStop['state'][];

const RUN_SCHEMA = record({
  format: { type: 'text', oneOf: [FORMAT] },
  version: { type: 'number', integer: true, min: VERSION, max: VERSION },
  software: record({ version: text(100), commit: nullable(text(100)) }),
  run: record({ jobId: text(100), generation: count }),
  recipe: record({ sha256: digest, steps: RECIPE_STEPS_SCHEMA }),
  inputs: {
    type: 'list',
    max: 8,
    of: record({ id: text(100), identity: { type: 'text', oneOf: ['sha256', 'copc-head-root', 'remote-version', 'session-only'] satisfies InputKey['identity'][] }, value: text(1000) }),
  },
  identityScope: { type: 'text', oneOf: ['whole-file', 'head-and-root', 'not-established'] satisfies AnalysisRunRecord['identityScope'][] },
  basis: nullable(BASIS_SCHEMA),
  methods: { type: 'list', max: 8, of: record({ id: text(200), version: { type: 'number', integer: true, min: 1 } }) },
  steps: {
    type: 'list',
    max: RECIPE_OPS.length,
    of: record({ op: { type: 'text', oneOf: RECIPE_OPS }, state: { type: 'text', oneOf: ['done', 'waiting', 'not-run', ...STOPS] satisfies RunStepState[] } }),
  },
  stop: nullable(record({ state: { type: 'text', oneOf: STOPS }, code: text(100), detail: text(2000) })),
  checks: { type: 'list', max: 64, of: record({ name: text(200), stated: text(20_000), repeated: text(20_000), same: { type: 'flag' } }) },
  comparison: nullable(record({
    comparisonId: text(200),
    mappingSha256: digest,
    counts: record({
      total: count, rejected: count, outside: count, declaredInGrid: count, returnedDeclared: count, missingDeclared: count,
      measured: count, interpolated: count, withinTolerance: nullable(count),
    }),
    accuracy: figure,
    tolerance: figure,
  })),
  warnings: { type: 'list', max: 64, of: text(2000) },
  artifacts: { type: 'list', max: 8, of: record({ id: text(100), sha256: digest }) },
  times: record({ startedAt: { type: 'text', pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/ }, elapsedMs: { type: 'number', min: 0 } }),
});

/** What a record that fits its schema still contradicts in itself, or null. */
function runProblem(r: AnalysisRunRecord): string | null {
  const steps = recipeStepsProblem(r.recipe.steps);
  if (steps) return steps;
  if (r.steps.length !== r.recipe.steps.length || r.steps.some((s, i) => s.op !== r.recipe.steps[i]!.op)) return 'its step states are not those of its recipe';
  const basis = r.basis && basisProblem(r.basis);
  if (basis) return basis;
  const stopped = r.steps.findIndex((s) => s.state !== 'done');
  if (stopped >= 0 && r.steps[stopped]!.state !== 'waiting' && r.steps.slice(stopped + 1).some((s) => s.state !== 'not-run')) return 'a step ran after one that stopped';
  const finished = r.steps.every((s) => s.state === 'done' || s.state === 'waiting');
  if (finished === (r.stop !== null)) return 'its step states and its stop disagree';
  if (finished && r.checks.some((c) => !c.same)) return 'it finished with a check that differs';
  return null;
}

/** The record as a file. Throws a RangeError when it does not fit its own format. */
export function analysisRunBytes(r: AnalysisRunRecord): Uint8Array {
  const problem = schemaProblem(RUN_SCHEMA, r, 'record') ?? runProblem(r);
  if (problem) throw new RangeError(`analysis run: ${problem}`);
  return new TextEncoder().encode(`${JSON.stringify(r, null, 2)}\n`);
}

/** Read a record file back. */
export function readAnalysisRun(bytes: Uint8Array): AnalysisRunRecord | { readonly problem: string } {
  const read = readClosedJson(bytes, RUN_SCHEMA);
  if (!read.ok) return { problem: read.problem };
  const problem = runProblem(read.value as AnalysisRunRecord);
  return problem ? { problem } : (read.value as AnalysisRunRecord);
}

/** The record without its run identity and times. Two runs of the same inputs in one build give the same part. */
export function scientificPart(r: AnalysisRunRecord): Omit<AnalysisRunRecord, 'run' | 'times'> {
  const { run: _run, times: _times, ...rest } = r;
  return rest;
}
