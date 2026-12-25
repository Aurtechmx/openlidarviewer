/**
 * analysisRecipe.ts: the `.olvrecipe.json` file of a repeat analysis.
 *
 * A recipe names operations and the roles of their inputs. It holds no file
 * name, address, script or action, and the person who opens it chooses the
 * files for its roles. A recipe that breaks any rule is refused whole, before
 * its first step.
 *
 * Pure: no DOM, no I/O.
 */
import { sha256Hex } from '../terrain/export/sha256';
import { isTolerance } from '../validation/checkpointTerrain';
import { readClosedJson, type ClosedSchema } from './closedSchema';
import type { RunStop } from './runRecord';

const ANALYSIS_RECIPE_FORMAT = 'olv.analysis-recipe';
const ANALYSIS_RECIPE_VERSION = 1;
export const ANALYSIS_RECIPE_MAX_BYTES = 64 * 1024;

export interface RepeatAreaStep {
  readonly op: 'repeat-area';
  readonly source: 'active-copc';
  readonly receipt: 'area-receipt';
}

export interface CompareCheckpointsStep {
  readonly op: 'compare-checkpoints';
  readonly table: 'survey';
  /** Metres. */
  readonly tolerance: number;
  readonly unit: 'm';
}

export interface PreviewReviewStep {
  readonly op: 'preview-review';
  /** Offer the checkpoint summary in the preview. A person still ticks it there. */
  readonly includeCheckpointSummary: boolean;
}

export type RecipeStep = RepeatAreaStep | CompareCheckpointsStep | PreviewReviewStep;
export type RecipeOp = RecipeStep['op'];

export interface AnalysisRecipe {
  readonly format: typeof ANALYSIS_RECIPE_FORMAT;
  readonly version: typeof ANALYSIS_RECIPE_VERSION;
  /** The area first, then the comparison and the review where they are wanted. */
  readonly steps: readonly RecipeStep[];
}

/** Every operation, in the only order a recipe may list them. */
export const RECIPE_OPS = ['repeat-area', 'compare-checkpoints', 'preview-review'] as const satisfies readonly RecipeOp[];

const only = (value: string): ClosedSchema => ({ type: 'text', oneOf: [value] });

/** The shape of the steps, shared with the run record that repeats them. */
export const RECIPE_STEPS_SCHEMA: ClosedSchema = {
  type: 'list',
  max: RECIPE_OPS.length,
  of: {
    type: 'variant',
    tag: 'op',
    of: {
      'repeat-area': { type: 'record', fields: { op: only('repeat-area'), source: only('active-copc'), receipt: only('area-receipt') } },
      'compare-checkpoints': { type: 'record', fields: { op: only('compare-checkpoints'), table: only('survey'), tolerance: { type: 'number', above: 0 }, unit: only('m') } },
      'preview-review': { type: 'record', fields: { op: only('preview-review'), includeCheckpointSummary: { type: 'flag' } } },
    } satisfies Record<RecipeOp, ClosedSchema>,
  },
};

const RECIPE_SCHEMA: ClosedSchema = {
  type: 'record',
  fields: {
    format: only(ANALYSIS_RECIPE_FORMAT),
    version: { type: 'number', integer: true, min: ANALYSIS_RECIPE_VERSION, max: ANALYSIS_RECIPE_VERSION },
    steps: RECIPE_STEPS_SCHEMA,
  },
};

/** What steps that fit their schema still get wrong together, or null. */
export function recipeStepsProblem(steps: readonly RecipeStep[]): string | null {
  if (steps[0]?.op !== 'repeat-area') return 'its first step is not repeat-area';
  let at = 0;
  for (const s of steps.slice(1)) {
    const next = RECIPE_OPS.indexOf(s.op);
    if (steps.filter((o) => o.op === s.op).length > 1) return `it lists ${s.op} twice`;
    if (next < at) return `${s.op} is out of order`;
    at = next;
  }
  const compare = compareStep(steps);
  if (compare && !isTolerance(compare.tolerance)) return 'its tolerance is not above zero';
  if (reviewStep(steps)?.includeCheckpointSummary && !compare) return 'it includes a checkpoint summary and has no compare-checkpoints step';
  return null;
}

export const compareStep = (steps: readonly RecipeStep[]): CompareCheckpointsStep | undefined => steps.find((s) => s.op === 'compare-checkpoints');
export const reviewStep = (steps: readonly RecipeStep[]): PreviewReviewStep | undefined => steps.find((s) => s.op === 'preview-review');

const refused = (code: string, detail: string): RunStop => ({ state: 'refused', code, detail });

/** The version a file of this format states, when it is not the one read here. */
function otherVersion(bytes: Uint8Array): string | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes)) as { format?: unknown; version?: unknown } | null;
    return v?.format === ANALYSIS_RECIPE_FORMAT && v.version !== ANALYSIS_RECIPE_VERSION ? String(v.version).slice(0, 20) : null;
  } catch {
    return null;
  }
}

/** Read a recipe file. `sha256` is the digest of its bytes. */
export function readAnalysisRecipe(bytes: Uint8Array): { readonly recipe: AnalysisRecipe; readonly sha256: string } | RunStop {
  if (bytes.byteLength > ANALYSIS_RECIPE_MAX_BYTES) return refused('recipe.too-large', 'This recipe was not used: it is over 64 KiB.');
  const version = otherVersion(bytes);
  if (version !== null) return refused('schema.unsupported', `This recipe was not used: it is version ${version}, and this build reads version ${ANALYSIS_RECIPE_VERSION}.`);
  const read = readClosedJson(bytes, RECIPE_SCHEMA);
  const problem = read.ok ? recipeStepsProblem((read.value as AnalysisRecipe).steps) : read.problem;
  if (!read.ok || problem !== null) return refused('recipe.invalid', `This recipe was not used: ${problem}.`);
  return { recipe: read.value as AnalysisRecipe, sha256: sha256Hex(bytes) };
}

/** A recipe with every step, as a file to edit. */
export const EXAMPLE_RECIPE: AnalysisRecipe = {
  format: ANALYSIS_RECIPE_FORMAT,
  version: ANALYSIS_RECIPE_VERSION,
  steps: [
    { op: 'repeat-area', source: 'active-copc', receipt: 'area-receipt' },
    { op: 'compare-checkpoints', table: 'survey', tolerance: 0.15, unit: 'm' },
    { op: 'preview-review', includeCheckpointSummary: false },
  ],
};

export const analysisRecipeBytes = (recipe: AnalysisRecipe): Uint8Array => new TextEncoder().encode(`${JSON.stringify(recipe, null, 2)}\n`);
