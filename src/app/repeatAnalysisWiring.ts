/**
 * repeatAnalysisWiring.ts: "Repeat analysis", from its chosen files to the
 * Analyse panel.
 *
 * Choosing a file reads that file alone. The scan is read on Run. The repeated
 * terrain reaches the panel on "Use this terrain" and in no other way. Loaded
 * on the first use of the action.
 */
import type { Viewer } from '../render/Viewer';
import type { AnalysePanel } from '../ui/AnalysePanel';
import { downloadBytes, downloadText } from '../io/download';
import { BUILD_IDENTITY } from '../build/buildIdentity';
import { onDigestProgress, wholeFileSha256 } from '../export/exportDigests';
import { ANALYSIS_RECIPE_MAX_BYTES, analysisRecipeBytes, compareStep, EXAMPLE_RECIPE, readAnalysisRecipe, reviewStep, type AnalysisRecipe, type RecipeStep } from '../process/analysisRecipe';
import { analysisRunBytes, type AnalysisRunRecord } from '../process/analysisRunRecord';
import type { RunStop } from '../process/runRecord';
import { checkpointSummaryLines } from '../ui/checkpointDialog';
import { openRepeatAnalysisDialog, type RepeatDialogDeps, type RepeatFile, type RepeatPlanView, type RepeatSettings } from '../ui/repeatAnalysisDialog';
import { bindReceipt, checkpointSettingsSha256, planRecipe, readCheckpointFile, RecipeRunner, REFUSAL_SUMMARY, type BoundReceipt, type CheckpointFile, type HeldComparison, type RecipeHost, type RecipePlan } from './analysisRecipeRunner';
import { checkpointInputOf, unitSymbol, type TerrainResultPanel } from './checkpointWiring';
import { holdCheckpointComparison } from './heldCheckpointComparison';
import { MAX_RECEIPT_BYTES } from './receiptReplayService';
import { repeatAnalysisRefusal } from './processStudioMount';
import type { TerrainAnalysisRunner, TerrainCrsFacts } from './terrainAnalysisRunner';

export interface RepeatShell {
  readonly getViewer: () => Pick<Viewer, 'streamingCloud' | 'streamingDecoder' | 'clouds' | 'onDrawnFrame'>;
  readonly crsService: TerrainCrsFacts;
  readonly runner: () => Pick<TerrainAnalysisRunner, 'runArea' | 'ticket' | 'beginArea'>;
  /** Bring the Analyse panel forward and return it. */
  readonly showPanel: () => Promise<Pick<AnalysePanel, keyof TerrainResultPanel>>;
  readonly createReviewPackage: () => Promise<void>;
  readonly toast: (message: string) => void;
}

const fmt = (n: number): string => n.toLocaleString('en-US');
/** A converted tolerance as shown, to six digits. The comparison uses the unrounded one. */
const shownTolerance = (v: number): number => Number(v.toPrecision(6));

export function stepText(step: RecipeStep): string {
  switch (step.op) {
    case 'repeat-area': return 'Repeat the area of the receipt on the open COPC scan';
    case 'compare-checkpoints': return `Compare the repeated terrain with checkpoints, within ±${step.tolerance} m`;
    case 'preview-review': return step.includeCheckpointSummary
      ? 'Prepare a review package. The checkpoint summary is offered in its choices and left out unless you tick it'
      : 'Prepare a review package without the checkpoint summary';
  }
}

const SCOPE: Record<AnalysisRunRecord['identityScope'], string> = {
  'whole-file': 'Scan identity: the SHA-256 of the whole file and its header and first node list match the receipt.',
  'head-and-root': 'Scan identity: the header and first node list match the receipt. The receipt records no hash of the whole file, so the points themselves are covered only by the checks below.',
  'not-established': 'Scan identity was not established.',
};

/** What a run established about the scan. One that ends at the whole-file hash says so of a receipt that records it. */
const scopeText = (scope: AnalysisRunRecord['identityScope'], hashRecorded: boolean): string => (scope === 'head-and-root' && hashRecorded
  ? 'Scan identity: the header and first node list match the receipt. The SHA-256 of the whole file, which the receipt records, was not confirmed.'
  : SCOPE[scope]);

/** What the receipt states, what the read costs and what a match would cover. */
export function receiptFacts({ receipt, sha256, scan: { cloud }, cost, heightUnitDeclared }: BoundReceipt): RepeatPlanView['facts'] {
  const { area, grid, margin, counts, frame, units, source } = receipt;
  const unit = (factor: number | null, known: boolean): string => {
    const name = unitSymbol(factor) ?? (factor === null ? 'unknown' : `${factor} m per unit`);
    return known ? name : `${name}, taken as such: the scan does not state it`;
  };
  const epsg = `EPSG:${frame.horizontalEpsg}`;
  const crs = frame.horizontalCrs ?? 'Not named';
  const code = frame.horizontalEpsg === null || crs.includes(epsg) ? '' : ` (${epsg})`;
  const kib = (bytes: number): string => fmt(Math.max(1, Math.round(bytes / 1024)));
  const wholeFile = source.sha256 ? `, and the whole file once for its hash (${kib(cloud.source.localFile?.size ?? 0)} KiB)` : '';
  return [
    ['Scan', `${cloud.name}. Fingerprint ${cloud.source.sourceDigest}, the same as the receipt's.`],
    ['Whole-file hash', source.sha256
      ? `The receipt records SHA-256 ${source.sha256}. The file is hashed on Run and has to match.`
      : 'The receipt records none, so the scan is identified by its header and first node list.'],
    ['Receipt', `${area.name}${area.imported ? ', from a boundary file' : ''}. SHA-256 ${sha256}. Made with ${receipt.software}.`],
    ['Grid', `${fmt(grid.cols)} by ${fmt(grid.rows)} cells of ${Number(grid.cellSize.toPrecision(6))} ${unitSymbol(units.horizontalToMetres) ?? 'units'}, with a margin of ${margin.cells} cells round the area.`],
    ['Points', `${fmt(counts.selected)} inside the area, ${fmt(counts.sentToEstimator)} of them used. Points marked Withheld are left out, as in the receipt.`],
    ['Coordinate system', `${crs}${code}. Vertical reference: ${frame.verticalDatum ?? 'not stated'}.`],
    ['Units', `Horizontal: ${unit(units.horizontalToMetres, units.horizontalKnown)}. Heights: ${unit(units.verticalToMetres, units.verticalKnown)}${units.verticalKnown && !heightUnitDeclared ? ', taken from the horizontal unit because the scan states no height unit' : ''}.`],
    ['Estimated read', `${cloud.octree.isComplete ? '' : 'At least '}${fmt(cost.nodes)} ${cost.nodes === 1 ? 'node' : 'nodes'}, ${fmt(cost.points)} points, ${kib(cost.bytes)} KiB${wholeFile}.`],
  ];
}

const USAGE: Readonly<Record<string, string>> = { independent: 'every checkpoint is taken as independent' };

function usageText({ mapping, defaultUsage }: RepeatSettings): string {
  if (mapping.usage !== undefined) return 'The usage of each line is its own';
  if (defaultUsage === null) return 'The file states no usage, so no checkpoint enters the accuracy figures';
  return USAGE[defaultUsage] ? `The file states no usage and ${USAGE[defaultUsage]}` : `Usage: ${defaultUsage}`;
}

export function checkpointFacts(file: CheckpointFile, settings: RepeatSettings, toleranceMetres: number, plan: RecipePlan | null): RepeatPlanView['facts'] {
  const terms = plan?.comparison?.terms;
  return [
    ['Checkpoints', `${fmt(file.table.rows.length)} lines. SHA-256 ${file.sha256}.`],
    ['How they are read', `${usageText(settings)}. Settings SHA-256 ${checkpointSettingsSha256(settings)}.`],
    ['Tolerance', terms && terms.unit !== 'm' ? `±${toleranceMetres} m, which is ${shownTolerance(terms.tolerance)} ${terms.unit} in the terrain's height unit.` : `±${toleranceMetres} m.`],
    ['Reference', 'The coordinate system and vertical reference of the checkpoint file are not read, so they are not checked. An offset between two vertical references shows in every difference.'],
  ];
}

function comparisonView({ comparison, terms }: HeldComparison): { heading: string; lines: string[] } {
  const refused = comparison.summary.accuracy.status !== 'reported';
  return {
    heading: refused ? 'Checkpoint comparison: refusal summary' : 'Checkpoint comparison',
    lines: checkpointSummaryLines(comparison.summary, shownTolerance(terms.tolerance), terms.unit),
  };
}

type ReadRecipe = { readonly recipe: AnalysisRecipe; readonly sha256: string };

/** The files chosen in one dialog and the runs made from them. */
export function createRepeatSession(shell: RepeatShell, hashFile: RecipeHost['hashFile'] = wholeFileSha256): Omit<RepeatDialogDeps, 'scanLabel' | 'onScanChange'> {
  let line: (text: string) => void = () => {};
  const host: RecipeHost = {
    getViewer: shell.getViewer,
    crsService: shell.crsService,
    software: { version: BUILD_IDENTITY.version, commit: /^[0-9a-f]{7,40}$/.test(BUILD_IDENTITY.commit) ? BUILD_IDENTITY.commit : null },
    hashFile: async (file, signal) => {
      const stop = onDigestProgress(file, (f) => line(`Taking the SHA-256 of the whole scan file: ${Math.floor(100 * f)} %.`));
      try {
        return await hashFile(file, signal);
      } finally {
        stop();
      }
    },
    land: async (make, signal) => {
      const runner = shell.runner();
      const request = runner.beginArea(runner.ticket());
      if (!request) return null;
      signal.addEventListener('abort', () => request.cancel(), { once: true });
      if (signal.aborted) request.cancel();
      const panel = await shell.showPanel();
      if (request.signal.aborted || !(await runner.runArea({ ...make(request.signal), request }))) return null;
      return panel.currentResultForProvenance()?.dtm ?? null;
    },
  };
  const runner = new RecipeRunner(host);
  const seq: Record<RepeatFile, number> = { recipe: 0, receipt: 0, checkpoints: 0 };
  let recipe: ReadRecipe | null = null;
  let bound: BoundReceipt | null = null;
  let file: CheckpointFile | null = null;
  let last: { readonly record: AnalysisRunRecord; readonly comparison: HeldComparison | null } | null = null;

  const planOf = (settings: RepeatSettings): RecipePlan | RunStop | null => {
    if (!recipe || !bound) return null;
    return planRecipe(recipe, bound, file && { file, settings });
  };

  /** Why the run cannot start, or null when it can. */
  const refusalOf = (plan: RecipePlan | RunStop | null): string | null => {
    if (!recipe) return 'Choose a recipe first.';
    if (!bound) return 'Choose the area receipt to repeat.';
    return plan && 'state' in plan ? plan.detail : null;
  };

  // One byte past the limit is enough to know a file is too large.
  const readUpTo = (kind: RepeatFile, f: File): number => {
    if (kind === 'recipe') return ANALYSIS_RECIPE_MAX_BYTES + 1;
    return kind === 'receipt' ? MAX_RECEIPT_BYTES + 1 : f.size;
  };

  const parse = (kind: RepeatFile, bytes: Uint8Array): ReadRecipe | BoundReceipt | CheckpointFile | RunStop => {
    if (kind === 'recipe') return readAnalysisRecipe(bytes);
    return kind === 'receipt' ? bindReceipt(bytes, host) : readCheckpointFile(bytes);
  };

  return {
    saveExample: () => downloadText('example.olvrecipe.json', new TextDecoder().decode(analysisRecipeBytes(EXAMPLE_RECIPE)), 'application/json'),
    choose: async (kind, f) => {
      const mine = ++seq[kind];
      if (kind === 'recipe') recipe = null;
      else if (kind === 'receipt') bound = null;
      else file = null;
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await f.slice(0, readUpTo(kind, f)).arrayBuffer());
      } catch {
        return mine === seq[kind] ? 'The file could not be read.' : undefined;
      }
      if (mine !== seq[kind]) return undefined;
      const got = parse(kind, bytes);
      if ('state' in got) return got.detail;
      if ('recipe' in got) recipe = got;
      else if ('receipt' in got) bound = got;
      else file = got;
      return null;
    },
    checkpointTable: () => file?.table ?? null,
    plan: (settings) => {
      const plan = planOf(settings);
      const ready = plan && !('state' in plan) ? plan : null;
      const compare = recipe && compareStep(recipe.recipe.steps);
      return {
        facts: [
          ...(recipe ? [['Recipe', `${fmt(recipe.recipe.steps.length)} ${recipe.recipe.steps.length === 1 ? 'step' : 'steps'}. SHA-256 ${recipe.sha256}.`] as const] : []),
          ...(bound ? receiptFacts(bound) : []),
          ...(compare && file ? checkpointFacts(file, settings, compare.tolerance, ready) : []),
          ...(ready ? [['Result', 'Kept in this dialog until you use it or close it. The run record is saved only when you press its button.'] as const] : []),
        ],
        steps: recipe ? recipe.recipe.steps.map((s) => ({ op: s.op, text: stepText(s) })) : [],
        refusal: refusalOf(plan),
      };
    },
    run: async (settings, on) => {
      const plan = planOf(settings);
      if (!plan || 'state' in plan) throw new Error('The run was started without its files.');
      line = on.line;
      last = null;
      const { record, held, cause } = await runner.run(plan, on);
      const comparison = held?.comparison ?? null;
      last = { record, comparison };
      const causeText = cause ? ` The cause: ${cause.replace(/\.$/, '')}.` : '';
      return {
        finished: record.stop === null,
        steps: record.steps,
        message: record.stop ? `${record.stop.detail}${causeText}` : `The repeat matches the receipt: ${record.checks.length} of ${record.checks.length} checks are the same. Use this terrain puts it on the Analyse panel.`,
        checks: record.checks,
        scope: scopeText(record.identityScope, plan.bound.receipt.source.sha256 !== null),
        comparison: comparison && comparisonView(comparison),
        // The heading above the comparison says the same.
        notes: record.warnings.filter((w) => w !== REFUSAL_SUMMARY),
      };
    },
    cancel: () => runner.cancel(),
    drop: () => {
      last = null;
      runner.drop();
    },
    accept: async () => {
      const mine = last;
      const stop = await runner.accept();
      if (stop) return { done: false, message: stop.detail };
      const { comparison, record } = mine!;
      if (comparison && reviewStep(record.recipe.steps)?.includeCheckpointSummary) {
        const shown = checkpointInputOf(await shell.showPanel());
        if (shown) {
          holdCheckpointComparison({
            comparison: comparison.comparison, layerId: shown.layerId ?? null, analysedBasis: shown.analysedBasis ?? null,
            crs: comparison.terms.crs, unit: comparison.terms.unit, terrainId: () => comparison.terrainId, isStale: shown.isStale,
            ...(comparison.unitNote ? { unitNote: comparison.unitNote } : {}),
          }, shown.onResultChange);
        }
      }
      return { done: true, message: 'The repeated terrain is on the Analyse panel.' };
    },
    saveRecord: () => {
      if (!last) return;
      try {
        downloadBytes('analysis-run.json', analysisRunBytes(last.record), 'application/json');
      } catch (e) {
        shell.toast(`The run record was not saved: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    review: () => {
      shell.createReviewPackage().catch((e: unknown) => shell.toast(`The review package could not be opened: ${e instanceof Error ? e.message : String(e)}`));
    },
  };
}

/** Open the dialog, or say why the open scan takes no receipt. */
export function openRepeatAnalysis(shell: RepeatShell): void {
  const viewer = shell.getViewer();
  const refusal = repeatAnalysisRefusal(viewer);
  if (refusal !== null) {
    shell.toast(refusal);
    return;
  }
  const cloud = viewer.streamingCloud!;
  const revision = shell.crsService.crsRevision();
  openRepeatAnalysisDialog({
    ...createRepeatSession(shell),
    scanLabel: cloud.name,
    // Every change to what is open draws a frame, so it is looked at after each one.
    onScanChange: (changed) => viewer.onDrawnFrame(() => {
      if (viewer.streamingCloud !== cloud || viewer.clouds().length > 0 || shell.crsService.crsRevision() !== revision) changed();
    }),
  });
}
