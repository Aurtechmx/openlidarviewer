import { describe, expect, it } from 'vitest';
import { ANALYSIS_RECIPE_MAX_BYTES, analysisRecipeBytes, EXAMPLE_RECIPE, readAnalysisRecipe, type AnalysisRecipe } from '../src/process/analysisRecipe';
import { sha256Hex } from '../src/terrain/export/sha256';

const AREA = { op: 'repeat-area', source: 'active-copc', receipt: 'area-receipt' };
const COMPARE = { op: 'compare-checkpoints', table: 'survey', tolerance: 0.15, unit: 'm' };
const REVIEW = { op: 'preview-review', includeCheckpointSummary: false };
const enc = (v: unknown): Uint8Array => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));
const recipe = (steps: unknown, extra: object = {}): unknown => ({ format: 'olv.analysis-recipe', version: 1, steps, ...extra });
const refusal = (v: unknown): { code: string; detail: string } => {
  const r = readAnalysisRecipe(v instanceof Uint8Array ? v : enc(v));
  if (!('state' in r)) throw new Error('accepted');
  expect(r.state).toBe('refused');
  return r;
};

describe('an analysis recipe', () => {
  it('is read with its three steps and named by the SHA-256 of its bytes', () => {
    const bytes = enc(recipe([AREA, COMPARE, REVIEW]));
    expect(readAnalysisRecipe(bytes)).toEqual({ recipe: recipe([AREA, COMPARE, REVIEW]), sha256: sha256Hex(bytes) });
  });

  it('takes the area alone, and either later step without the other', () => {
    for (const steps of [[AREA], [AREA, COMPARE], [AREA, REVIEW]]) expect(readAnalysisRecipe(enc(recipe(steps)))).toMatchObject({ recipe: { steps } });
    expect(readAnalysisRecipe(enc(recipe([AREA, COMPARE, { ...REVIEW, includeCheckpointSummary: true }])))).toHaveProperty('recipe');
  });

  it('is written as bytes that read back the same', () => {
    const back = readAnalysisRecipe(analysisRecipeBytes(EXAMPLE_RECIPE)) as { recipe: AnalysisRecipe };
    expect(back.recipe).toEqual(EXAMPLE_RECIPE);
    expect(back.recipe).toEqual(recipe([AREA, COMPARE, REVIEW]));
  });

  it('refuses another version by name, whatever its steps are', () => {
    expect(refusal(recipe([AREA], { version: 2 }))).toMatchObject({ code: 'schema.unsupported', detail: expect.stringContaining('version 2') });
    expect(refusal(recipe([{ op: 'later' }], { version: 3 }))).toMatchObject({ code: 'schema.unsupported' });
    expect(refusal(recipe([AREA], { version: '1' }))).toMatchObject({ code: 'schema.unsupported' });
  });

  it('refuses a file over 64 KiB before reading it, and takes one of exactly 64 KiB', () => {
    const text = JSON.stringify(recipe([AREA]));
    const padded = (n: number): Uint8Array => enc(text + ' '.repeat(n - text.length));
    expect(ANALYSIS_RECIPE_MAX_BYTES).toBe(65_536);
    expect(readAnalysisRecipe(padded(65_536))).toHaveProperty('recipe');
    expect(refusal(padded(65_537))).toMatchObject({ code: 'recipe.too-large' });
  });

  it.each([
    ['no steps', recipe([])],
    ['steps that are not a list', recipe({ 0: AREA })],
    ['no area first', recipe([COMPARE])],
    ['the area second', recipe([REVIEW, AREA])],
    ['the area twice', recipe([AREA, AREA])],
    ['the comparison twice', recipe([AREA, COMPARE, COMPARE])],
    ['the review twice', recipe([AREA, REVIEW, REVIEW])],
    ['the review before the comparison', recipe([AREA, REVIEW, COMPARE])],
    ['an unknown operation', recipe([AREA, { op: 'run-script', source: 'x' }])],
    ['an operation named like an object member', recipe([AREA, { op: 'constructor' }])],
    ['no operation', recipe([AREA, { table: 'survey' }])],
    ['another source role', recipe([{ ...AREA, source: 'https://example.test/a.copc.laz' }])],
    ['another receipt role', recipe([{ ...AREA, receipt: '../receipt.json' }])],
    ['another table role', recipe([AREA, { ...COMPARE, table: 'survey.csv' }])],
    ['an added key in a step', recipe([{ ...AREA, download: true }])],
    ['a missing key in a step', recipe([{ op: 'repeat-area', source: 'active-copc' }])],
    ['an added key at the top', recipe([AREA], { include: 'other.json' })],
    ['another format', { format: 'olv.workflow', version: 1, steps: [AREA] }],
    ['a zero tolerance', recipe([AREA, { ...COMPARE, tolerance: 0 }])],
    ['a negative tolerance', recipe([AREA, { ...COMPARE, tolerance: -0.1 }])],
    ['a tolerance as text', recipe([AREA, { ...COMPARE, tolerance: '0.15' }])],
    ['no tolerance', recipe([AREA, { ...COMPARE, tolerance: null }])],
    ['another tolerance unit', recipe([AREA, { ...COMPARE, unit: 'ft' }])],
    ['an inclusion that is not a flag', recipe([AREA, COMPARE, { ...REVIEW, includeCheckpointSummary: 1 }])],
    ['no inclusion', recipe([AREA, COMPARE, { op: 'preview-review' }])],
    ['the summary with no comparison', recipe([AREA, { ...REVIEW, includeCheckpointSummary: true }])],
    ['a list', [AREA]],
    ['null', 'null'],
    ['text that is not JSON', '{'],
    ['a repeated key', '{"format":"olv.analysis-recipe","version":1,"version":1,"steps":[]}'],
    ['a tolerance past the number range', JSON.stringify(recipe([AREA, COMPARE])).replace('0.15', '1e999')],
    ['bytes that are not UTF-8', new Uint8Array([0x7b, 0xff, 0x7d])],
  ])('refuses %s', (_what, value) => {
    expect(refusal(value)).toMatchObject({ code: 'recipe.invalid', detail: expect.stringMatching(/^This recipe was not used: .+\.$/) });
  });
});
