/**
 * analysisRecipeRunner.ts: binds a recipe to the open COPC scan, a receipt and
 * a checkpoint file, then runs its steps.
 *
 * Binding reads the chosen files and what the scan already holds in memory. The
 * scan's points are read by {@link RecipeRunner.run} alone. The repeated terrain
 * stays with the runner until it is accepted, and is zeroed when it differs from
 * its receipt, when the scan changes and when it is dropped. A step that does
 * not finish stops every step after it.
 *
 * No DOM. Loaded on the first use of the action.
 */
import { estimateCopcArea, type AreaReadEstimate, type AreaReadProgress } from '../io/copc/copcAreaReader';
import type { FileDigest } from '../export/exportDigests';
import { compareStep, reviewStep, type AnalysisRecipe, type RecipeOp } from '../process/analysisRecipe';
import type { AnalysisRunRecord, RunCheck, RunComparison, RunStepState } from '../process/analysisRunRecord';
import { basisOf, basisWarnings, inputKey, parametersSha256, RunSequence, type InputKey, type MethodVersion, type RunStop } from '../process/runRecord';
import type { ClosedSchema } from '../process/closedSchema';
import { methodRef } from '../science/methodRegistry';
import { AREA_RECEIPT_KIND, AREA_RECEIPT_VERSION, areaResultDigests, parseAreaReceipt, type AreaReceipt } from '../terrain/export/areaReceipt';
import { receiptPlanProblem } from '../terrain/export/areaReceiptPlan';
import { sha256Hex } from '../terrain/export/sha256';
import type { AnalysedArea, AnalysedBasis } from '../terrain/export/analysedBasis';
import type { TerrainCoreParams } from '../terrain/contour/analyseContours';
import type { DtmGrid } from '../terrain/ground/cellConfidence';
import { gridIdentity } from '../terrain/ground/gridIdentity';
import { executedMethodIds } from '../terrain/ground/terrainExecution';
import type { CheckpointUsage, ReferenceUncertaintyMeaning } from '../validation/checkpointAccuracy';
import { CHECKPOINT_ROLES, mapCheckpointRows, readCheckpointTable, REQUIRED_CHECKPOINT_ROLES, sharedCheckpointColumns, type CheckpointMapping, type CheckpointTable } from '../validation/checkpointCsv';
import { compareCheckpoints, type CheckpointComparison } from '../validation/checkpointTerrain';
import { CHECKPOINT_METHOD, summaryOf } from '../validation/checkpointExport';
import { describeValidity, validatePolygon } from '../render/measure/polygonHygiene';
import { areaEdgePad, areaInputDigests, areaReportOf, readReceiptArea, type AreaReplay } from './areaReceiptReplay';
import { areaCoreParams, areaProgressText, groundEligible, reachesPastSource, recordAreaSource } from './areaAnalysis';
import { isReplayRefusal, MAX_RECEIPT_BYTES, replayReceipt, replayScanOf, type ReplayScan, type ReplayViewer } from './receiptReplayService';
import { changedSettingsNote, foreignSetting, referenceChecks, repeatChecks, sourceChecks } from './repeatChecks';
import { deriveCoreParams, type AreaTerrainRun, type TerrainCrsFacts } from './terrainAnalysisRunner';
import { unitSymbol } from './checkpointWiring';

const refused = (code: string, detail: string): RunStop => ({ state: 'refused', code, detail });
const failed = (code: string, detail: string): RunStop => ({ state: 'failed', code, detail });
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface RecipeHost {
  readonly getViewer: () => ReplayViewer;
  readonly crsService: TerrainCrsFacts;
  /** SHA-256 of a whole file, or null when it could not be read. */
  readonly hashFile: FileDigest;
  /**
   * Put a run on the Analyse panel. Resolves the grid that landed, or null when
   * none did; aborting `signal` stops it and the panel keeps what it had.
   */
  readonly land: (run: (signal: AbortSignal) => AreaTerrainRun, signal: AbortSignal) => Promise<DtmGrid | null>;
  readonly software: AnalysisRunRecord['software'];
}

// Binding.

export interface BoundReceipt {
  readonly receipt: AreaReceipt;
  /** SHA-256 of the receipt file. */
  readonly sha256: string;
  readonly scan: ReplayScan;
  readonly crsRevision: number;
  /** False when the scan declares no height unit, and its heights are taken in the horizontal one. */
  readonly heightUnitDeclared: boolean;
  /** What the repeat reads, from the nodes the scan lists already. */
  readonly cost: AreaReadEstimate;
}

/** The settings the open scan gives for the receipt's outline: its coordinate system and units. Reads nothing. */
function scanReference(receipt: AreaReceipt, crs: TerrainCrsFacts): TerrainCoreParams {
  const [x0, y0, x1, y1] = receipt.area.bounds;
  const [ox, oy] = receipt.frame.renderOrigin;
  return deriveCoreParams(Float32Array.of(x0 - ox, y0 - oy, 0, x1 - ox, y1 - oy, 0), undefined, crs);
}

/** Bind a receipt file to the open scan, or say why it cannot be repeated there. Reads no point. */
export function bindReceipt(bytes: Uint8Array, host: Pick<RecipeHost, 'getViewer' | 'crsService'>): BoundReceipt | RunStop {
  if (bytes.byteLength > MAX_RECEIPT_BYTES) return refused('receipt.invalid', 'The file is too large to be an area receipt.');
  const scan = replayScanOf(host.getViewer(), 'Close it, then repeat the analysis.');
  if ('refusal' in scan) return refused('source.unsupported', scan.refusal);
  let receipt: AreaReceipt;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const head = JSON.parse(text) as { kind?: unknown; version?: unknown } | null;
    if (head?.kind === AREA_RECEIPT_KIND && head.version !== AREA_RECEIPT_VERSION) {
      return refused('schema.unsupported', `Area receipt version ${String(head.version).slice(0, 20)} cannot be read; this build reads version ${AREA_RECEIPT_VERSION}.`);
    }
    receipt = parseAreaReceipt(text);
  } catch (e) {
    return refused('receipt.invalid', e instanceof SyntaxError || e instanceof TypeError ? 'This is not an area receipt: it is not JSON text.' : messageOf(e));
  }
  const problem = receiptPlanProblem(receipt);
  if (problem) return problem;
  const [x0, y0] = receipt.area.ring[0] ?? [0, 0];
  const verdict = validatePolygon(receipt.area.ring.map(([x, y]) => ({ x: x - x0, y: y - y0 }))).validity;
  if (verdict !== 'ok') return refused('receipt.invalid', `The receipt's outline cannot be used: ${describeValidity(verdict)}`);

  const { cloud } = scan;
  if (!receipt.source.headFingerprint) return refused('source.unverified', 'The receipt holds no fingerprint of its scan file, so the open scan cannot be shown to be that file. Analyse the area again and use the receipt of that run.');
  if (!cloud.source.sourceDigest) return refused('source.unverified', 'The open scan has no fingerprint, so it cannot be shown to be the file the receipt names. Open the file again.');
  if (receipt.source.headFingerprint !== cloud.source.sourceDigest) return refused('source.mismatch', 'This file is not the source the receipt was made from.');
  if (receipt.source.sha256 && !cloud.source.localFile) {
    return refused('source.unverified', 'The receipt records the SHA-256 of the whole scan file, and this scan is read from a web address, so that hash cannot be checked. Open the file from this device to repeat the analysis.');
  }
  if (receipt.frame.renderOrigin.some((v, i) => v !== cloud.renderOrigin[i])) {
    return refused('frame.mismatch', 'The receipt places its grid from another origin than this scan does.');
  }
  let different, foreign;
  try {
    const reference = scanReference(receipt, host.crsService);
    different = referenceChecks(receipt, reference).find((c) => !c.same);
    foreign = foreignSetting(receipt, reference);
  } catch (e) {
    return refused('frame.unsupported', messageOf(e));
  }
  if (different) {
    return refused('frame.mismatch', `The receipt and the open scan give different values for the ${different.name}: ${different.stated} in the receipt, ${different.repeated} on the scan. Set the scan's coordinate system as it was for the receipt, then choose the receipt again.`);
  }
  if (foreign) return refused('method.unsupported', `This receipt cannot be repeated: its ${foreign} is not the one an area analysis in this build takes.`);
  const other = sourceChecks(receipt, cloud).find((c) => !c.same);
  if (other) return refused('source.mismatch', `The receipt does not describe this scan. ${other.name.charAt(0).toUpperCase()}${other.name.slice(1)}: ${other.stated} in the receipt, ${other.repeated} on the scan.`);
  const { ring, heightRange } = receipt.area;
  const cost = estimateCopcArea({
    source: cloud.source, ring, margin: receipt.margin.distance, heightRange, nodes: cloud.octree.nodes().map((n) => n.record), smallerHint: 'This area cannot be repeated here.',
  });
  if (cost.refusal) return refused('budget.exceeded', cost.refusal);
  return { receipt, sha256: sha256Hex(bytes), scan, crsRevision: host.crsService.crsRevision(), heightUnitDeclared: host.crsService.context().verticalUnitToMetres !== undefined, cost };
}

export interface CheckpointFile {
  readonly table: CheckpointTable;
  /** SHA-256 of the file. */
  readonly sha256: string;
}

/** Read a checkpoint table. A repeat takes no LandXML file: what is confirmed about one is not part of a recipe. */
export function readCheckpointFile(bytes: Uint8Array): CheckpointFile | RunStop {
  const text = new TextDecoder().decode(bytes);
  if (text.trimStart().startsWith('<')) return refused('checkpoints.invalid', 'This is an XML file. Repeat analysis reads checkpoints from a CSV file. Compare with checkpoints reads the survey points of a LandXML file.');
  const table = readCheckpointTable(text);
  return 'refusal' in table ? refused('checkpoints.invalid', table.refusal) : { table, sha256: sha256Hex(bytes) };
}

export interface CheckpointSettings {
  readonly mapping: CheckpointMapping;
  /** Applies when the file has no usage column; null leaves every checkpoint out of the figures. */
  readonly defaultUsage: CheckpointUsage | null;
  readonly uncertaintyMeaning: ReferenceUncertaintyMeaning;
}

const column: ClosedSchema = { type: 'nullable', of: { type: 'number', integer: true, min: 0 } };
const SETTINGS_SCHEMA: ClosedSchema = {
  type: 'record',
  fields: {
    columns: { type: 'record', fields: Object.fromEntries(CHECKPOINT_ROLES.map((r) => [r, column])) },
    defaultUsage: { type: 'nullable', of: { type: 'text', max: 60 } },
    uncertaintyMeaning: { type: 'text', max: 60 },
  },
};

/** The digest of how a checkpoint file is read: its columns, the usage given to it and what its uncertainties state. */
export function checkpointSettingsSha256(s: CheckpointSettings): string {
  return parametersSha256(SETTINGS_SCHEMA, {
    columns: Object.fromEntries(CHECKPOINT_ROLES.map((r) => [r, s.mapping[r] ?? null])),
    // A setting the columns make idle is not part of the identity.
    defaultUsage: s.mapping.usage === undefined ? s.defaultUsage : null,
    uncertaintyMeaning: s.mapping.sigma === undefined ? 'unknown' : s.uncertaintyMeaning,
  });
}

/** What the comparison takes from the receipt: its unit, and the tolerance in that unit. */
export interface ComparisonTerms {
  readonly crs: string;
  readonly unit: string;
  /** In the terrain's height unit. */
  readonly tolerance: number;
}

/** The recipe's tolerance in the receipt's height unit, or why heights in it cannot be compared. */
export function comparisonTerms(receipt: AreaReceipt, toleranceMetres: number): ComparisonTerms | RunStop {
  const { units, frame } = receipt;
  if (!units.verticalKnown || units.verticalToMetres === null) {
    return refused('vertical.unverified', 'The scan does not state its height unit, so a tolerance in metres cannot be applied to it.');
  }
  const unit = units.horizontalKnown ? unitSymbol(units.horizontalToMetres) : null;
  if (!unit) return refused('frame.unsupported', 'The terrain\'s horizontal unit is not known, so surveyed coordinates cannot be placed on it.');
  if (Math.abs(units.verticalToMetres - units.horizontalToMetres!) > 1e-12) {
    return refused('vertical.unverified', `The terrain's height unit differs from its horizontal unit (${unitSymbol(units.verticalToMetres) ?? 'another unit'} against ${unit}). Checkpoints are compared when both are the same unit.`);
  }
  return { crs: frame.horizontalCrs ?? 'the scan\'s coordinate system', unit, tolerance: toleranceMetres / units.verticalToMetres };
}

/** Everything a run needs, checked. */
export interface RecipePlan {
  readonly recipe: AnalysisRecipe;
  readonly recipeSha256: string;
  readonly bound: BoundReceipt;
  readonly comparison: null | { readonly file: CheckpointFile; readonly settings: CheckpointSettings; readonly terms: ComparisonTerms };
}

/** Put the bindings together, or say which one is missing or cannot be used. */
export function planRecipe(
  read: { readonly recipe: AnalysisRecipe; readonly sha256: string },
  bound: BoundReceipt,
  checkpoints: { readonly file: CheckpointFile; readonly settings: CheckpointSettings } | null,
): RecipePlan | RunStop {
  const base = { recipe: read.recipe, recipeSha256: read.sha256, bound };
  const step = compareStep(read.recipe.steps);
  if (!step) return { ...base, comparison: null };
  const terms = comparisonTerms(bound.receipt, step.tolerance);
  if ('state' in terms) return terms;
  if (!checkpoints) return refused('checkpoints.missing', 'Choose the checkpoint file the recipe compares with.');
  const { mapping } = checkpoints.settings;
  if (REQUIRED_CHECKPOINT_ROLES.some((r) => mapping[r] === undefined)) return refused('checkpoints.mapping', 'Choose the columns that hold X, Y and the surveyed Z.');
  if (sharedCheckpointColumns(mapping).length > 0) return refused('checkpoints.mapping', 'X, Y and the surveyed Z each need a column of their own.');
  return { ...base, comparison: { ...checkpoints, terms } };
}

// Running.

export interface RecipeRunView {
  readonly line: (text: string) => void;
  /** A step ended. */
  readonly step?: (op: RecipeOp, state: RunStepState) => void;
}

export interface HeldComparison {
  readonly comparison: CheckpointComparison;
  readonly terms: ComparisonTerms;
  /** The ID of the repeated grid. */
  readonly terrainId: string;
  /** That the scan states no height unit and which one was taken, when that was so. */
  readonly unitNote?: string;
}

/** A finished run. `held` is null when it stopped, and its terrain is gone. */
export interface RecipeRunEnd {
  readonly record: AnalysisRunRecord;
  /** The reader's or worker's own message of a failure, for the screen. It can name a file or an address, so the record leaves it out. */
  readonly cause: string | null;
  readonly held: { readonly comparison: HeldComparison | null } | null;
}

interface Held {
  readonly plan: RecipePlan;
  readonly replay: AreaReplay;
  readonly basis: AnalysedArea;
  readonly comparison: HeldComparison | null;
}

const SCAN_CHANGED: RunStop = { state: 'stale', code: 'source.changed', detail: 'The scan was closed or replaced, or its coordinate system changed, so the repeat was dropped.' };
const CANCELLED: RunStop = { state: 'cancelled', code: 'run.cancelled', detail: 'The repeat was cancelled. The terrain on the Analyse panel is as it was.' };

/** Zero the arrays of a repeat that is not kept. */
function wipe({ read, dtm }: Pick<AreaReplay, 'read' | 'dtm'>): void {
  for (const a of [read.xyz, read.classification, read.inside, dtm.z, dtm.confidence, dtm.coverage, dtm.counts]) a.fill(0);
}

/** The repeated area as the Analyse panel states it. */
function basisFrom({ receipt, scan: { cloud } }: BoundReceipt, { read }: AreaReplay): AnalysedArea {
  const { area, margin, selection, grid } = receipt;
  return {
    name: area.name,
    polygon: area.ring,
    ...(area.imported ? { imported: area.imported } : {}),
    ...(area.heightRange ? { heightRange: area.heightRange } : {}),
    pointsInside: read.pointsInside,
    pointsUsed: read.insideUsed,
    marginPoints: read.xyz.length / 3 - read.insideUsed,
    marginCells: margin.cells,
    marginDistance: margin.distance,
    source: { name: cloud.name, digest: cloud.source.sourceDigest, pointCount: cloud.sourcePointCount },
    bounds: area.bounds,
    pastSource: reachesPastSource({ cloud, ring: area.ring }),
    withheldExcluded: read.withheldExcluded,
    excludedClasses: selection.classesExcludedBeforeGround,
    edgeTolerance: read.edgeTolerance,
    gridOrigin: grid.origin,
    cellSize: grid.cellSize,
    nodesRequired: read.nodesRequired,
    nodesRead: read.nodesRead,
    complete: read.complete,
    problems: read.problems,
  };
}

/**
 * The repeat as a run the terrain runner takes, with the receipt's own settings.
 * It holds copies: the terrain runner keeps some of them for later exports, and
 * the runner here zeroes its own.
 */
function terrainRunFrom({ plan: { bound }, replay, basis }: Held, signal: AbortSignal): AreaTerrainRun {
  const read = { ...replay.read, xyz: replay.read.xyz.slice(), classification: replay.read.classification.slice(), inside: replay.read.inside.slice() };
  const { receipt, scan: { cloud, decoder }, crsRevision } = bound;
  const { ring } = receipt.area;
  const origin = receipt.frame.renderOrigin;
  const coreParams: TerrainCoreParams = {
    ...receipt.settings,
    classification: read.classification,
    areaReport: areaReportOf(ring, origin, areaEdgePad(read.edgeTolerance, ring, origin), read.inside, receipt.margin.cells),
  };
  const inputs = areaInputDigests(read);
  recordAreaSource(read.xyz, cloud);
  return {
    xyz: read.xyz,
    coreParams,
    basis,
    crsRevision,
    signal,
    receipt: { area: basis, renderOrigin: origin, params: coreParams, groundEligible: groundEligible(read, basis.excludedClasses), inputs },
    reread: async (s) => {
      const changed = new Error('the source gives other points than this area was analysed from; run the analysis again');
      if ((await cloud.source.rereadDigest(s)) !== cloud.source.sourceDigest) throw changed;
      const again = await readReceiptArea(receipt, { source: cloud.source, decoder, hierarchy: cloud.octree, signal: s });
      const got = areaInputDigests(again);
      if (got.xyz !== inputs.xyz || got.classes !== inputs.classes || got.inside !== inputs.inside) throw changed;
      return again.xyz;
    },
  };
}

/** The registered ground and surface methods the terrain core ran; none before it ran. */
function terrainMethods(replay: AreaReplay | null): MethodVersion[] {
  if (!replay?.execution) return [];
  // The core's own validations give figures the run neither states nor checks.
  return executedMethodIds(replay.execution).filter((id) => !id.startsWith('olv.validation.')).map(methodRef);
}

function runComparison({ comparison, terms, terrainId }: HeldComparison, settings: CheckpointSettings): RunComparison {
  const { comparisonId, counts: c, accuracyStatus, toleranceStatus } = summaryOf(comparison, { sourceId: 'scan', terrainId, crs: terms.crs, unit: terms.unit });
  return {
    comparisonId,
    mappingSha256: checkpointSettingsSha256(settings),
    counts: {
      total: c.total, rejected: c.rejected, outside: c.outside, declaredInGrid: c.declaredInGrid, returnedDeclared: c.returnedDeclared,
      missingDeclared: c.missingDeclared, measured: c.measured, interpolated: c.interpolated, withinTolerance: c.withinTolerance,
    },
    accuracy: accuracyStatus,
    tolerance: toleranceStatus,
  };
}

/** Said beside a comparison that gives no accuracy figure. */
export const REFUSAL_SUMMARY = 'The comparison gives no accuracy figure. Its summary is a refusal summary: it states the counts and the reason.';

/** Said of every repeat that built its terrain. */
export const UNCHECKED_NOTE = 'The receipt states no density, accuracy or quality figure, so the checks cover none. The Analyse panel works them out again from the receipt\'s settings.';

/** One run at a time, its private result, and the one way that result reaches the screen. */
export class RecipeRunner {
  private readonly runs = new RunSequence();
  private readonly host: RecipeHost;
  /** Why the current run was stopped from outside. */
  private stop: RunStop = CANCELLED;
  private held: Held | null = null;
  private accepting: AbortController | null = null;

  constructor(host: RecipeHost) {
    this.host = host;
  }

  /** Stop the run in progress, or the accept in progress. A finished run stays held. */
  cancel(): void {
    if (this.accepting) this.accepting.abort();
    else if (!this.held) this.end(CANCELLED);
  }

  /** The scan was switched, closed or replaced, or its coordinate system changed: drop everything. */
  invalidate(): void {
    this.end(SCAN_CHANGED);
  }

  /** Drop the run and its result: another file was chosen, or the dialog closed. */
  drop(): void {
    this.end(CANCELLED);
  }

  private end(why: RunStop): void {
    this.stop = why;
    this.accepting?.abort();
    this.runs.invalidate();
    const { held } = this;
    this.held = null;
    if (held) wipe(held.replay);
  }

  private moved({ scan, crsRevision }: BoundReceipt): boolean {
    const viewer = this.host.getViewer();
    return viewer.streamingCloud !== scan.cloud || viewer.clouds().length > 0 || this.host.crsService.crsRevision() !== crsRevision;
  }

  /** Run every step of the plan in order. Settles once, with a record of how it ended. */
  async run(plan: RecipePlan, view: RecipeRunView): Promise<RecipeRunEnd> {
    this.drop();
    const ticket = this.runs.begin();
    const began = performance.now();
    const startedAt = new Date().toISOString();
    const { bound, recipe } = plan;
    const { receipt, scan } = bound;
    const inputs: InputKey[] = [
      { id: 'scan', identity: 'copc-head-root', value: scan.cloud.source.sourceDigest! },
      inputKey('receipt', bound.sha256),
      ...(plan.comparison ? [inputKey('checkpoints', plan.comparison.file.sha256)] : []),
    ];
    const steps = recipe.steps.map(({ op }) => ({ op, state: 'not-run' as RunStepState }));
    let identityScope: AnalysisRunRecord['identityScope'] = 'not-established';
    let basis: AnalysedBasis | null = null;
    let checks: readonly RunCheck[] = [];
    let comparison: HeldComparison | null = null;
    let replay: AreaReplay | null = null;
    const notes: string[] = [];
    let at = 0;
    const settle = (state: RunStepState): void => {
      steps[at] = { ...steps[at]!, state };
      view.step?.(steps[at]!.op, state);
      at++;
    };
    const finish = (stop: RunStop | null, cause: string | null = null): RecipeRunEnd => {
      if (stop) {
        // Stopped after its last step and before it was held: that step's result is gone too.
        if (at === steps.length) at--;
        settle(stop.state);
        if (replay) wipe(replay);
        comparison = null;
      } else {
        this.held = { plan, replay: replay!, basis: basis!.area!, comparison };
      }
      const compared = comparison && plan.comparison;
      return {
        held: stop ? null : { comparison },
        cause,
        record: {
          format: 'olv.analysis-run',
          version: 1,
          software: this.host.software,
          run: { jobId: ticket.jobId, generation: ticket.generation },
          recipe: { sha256: plan.recipeSha256, steps: recipe.steps },
          inputs,
          identityScope,
          basis: basis && basisOf(basis),
          methods: [...terrainMethods(replay), ...(compared ? [{ ...CHECKPOINT_METHOD }] : [])],
          steps,
          stop,
          checks,
          comparison: compared ? runComparison(comparison!, compared.settings) : null,
          warnings: [...(basis ? basisWarnings(basis) : []), ...notes],
          artifacts: stop ? [] : [{ id: 'support-mask', sha256: receipt.result.supportMask }, { id: 'terrain-heights', sha256: receipt.result.heights }],
          times: { startedAt, elapsedMs: Math.max(0, performance.now() - began) },
        },
      };
    };
    // A stop is answered at once, whatever the work in hand still waits for.
    const aborted = new Promise<null>((resolve) => { ticket.signal.addEventListener('abort', () => resolve(null), { once: true }); });
    /** The awaited value, or null once the run was stopped or its scan changed. */
    const current = async <T>(work: Promise<T>): Promise<{ readonly value: T } | null> => {
      const got = await Promise.race([this.runs.current(ticket, work), aborted]);
      if (got && this.moved(bound)) {
        this.invalidate();
        return null;
      }
      return got;
    };
    // Lets a line paint and a press of Cancel arrive between two steps.
    const pause = (): Promise<{ readonly value: unknown } | null> => current(new Promise((r) => { setTimeout(r, 0); }));

    try {
      const { source } = scan.cloud;
      view.line('Checking that the scan is the file the receipt names.');
      const head = await current(source.rereadDigest(ticket.signal));
      if (!head) return finish(this.stop);
      if (head.value !== receipt.source.headFingerprint) return finish(refused('source.changed', 'The scan file changed since it was opened, so it is not the file the receipt names. Open it again.'));
      identityScope = 'head-and-root';
      if (receipt.source.sha256) {
        view.line('Taking the SHA-256 of the whole scan file.');
        const whole = await current(this.host.hashFile(source.localFile!, ticket.signal));
        if (!whole) return finish(this.stop);
        if (whole.value === null) return finish(failed('source.unverified', 'The scan file could not be read whole, so the SHA-256 the receipt records was not checked.'));
        if (whole.value !== receipt.source.sha256) return finish(refused('source.mismatch', 'This file is not the source the receipt was made from: the SHA-256 of the whole file differs.'));
        inputs.splice(1, 0, inputKey('scan-file', whole.value));
        identityScope = 'whole-file';
      } else {
        notes.push('The receipt records no SHA-256 of the whole scan file. The scan is identified by its header and first node list, not by its points.');
      }

      const work = replayReceipt(receipt, scan, {
        signal: ticket.signal,
        scanChanged: () => this.moved(bound),
        sourceSha256: receipt.source.sha256,
        onProgress: (p: AreaReadProgress) => { if (this.runs.isCurrent(ticket)) view.line(areaProgressText(receipt.area.name, p)); },
      });
      const got = await current(work);
      if (!got) {
        // A repeat that ends after its run was stopped belongs to nobody.
        work.then(wipe, () => {});
        return finish(this.stop);
      }
      replay = got.value;
      const { read, dtm } = replay;
      const fresh = areaCoreParams({ cloud: scan.cloud, ring: receipt.area.ring, metresPerUnit: this.host.crsService.context().linearUnitToMetres }, read, this.host.crsService);
      checks = repeatChecks(receipt, replay, fresh, scan.cloud);
      const area = basisFrom(bound, replay);
      basis = {
        analysedPointCount: read.insideUsed,
        declaredPointCount: scan.cloud.sourcePointCount,
        coverage: 'sampled',
        loadStride: null,
        ...(read.withheldExcluded > 0 ? { withheldExcludedCount: read.withheldExcluded } : {}),
        area,
      };
      const changed = changedSettingsNote(receipt, fresh);
      notes.push(...replay.notes, ...(changed ? [changed] : []), UNCHECKED_NOTE);
      const differ = checks.filter((c) => !c.same).length;
      if (!read.complete) return finish(failed('coverage.incomplete', 'Parts of the scan could not be read, so the result was not repeated.'), read.problems[0]);
      if (differ > 0) return finish(failed('artifact.mismatch', `The repeat does not match the receipt: ${differ} of ${checks.length} checks differ.`));
      settle('done');

      if (plan.comparison) {
        view.line('Comparing the repeated terrain with the checkpoints.');
        if (!(await pause())) return finish(this.stop);
        const { file, settings, terms } = plan.comparison;
        const [x, y, z] = receipt.frame.renderOrigin;
        const { units } = receipt;
        const unitNote = bound.heightUnitDeclared ? null : `The scan states no height unit. Its heights and the tolerance are taken in its horizontal unit, ${terms.unit}.`;
        comparison = {
          terms,
          ...(unitNote ? { unitNote } : {}),
          terrainId: gridIdentity(dtm, { x, y, z }, { crs: terms.crs, horizontalUnitToMetres: units.horizontalToMetres, verticalUnitToMetres: units.verticalToMetres }),
          comparison: compareCheckpoints(dtm, { x, y, z }, mapCheckpointRows(file.table, settings.mapping, settings.defaultUsage), terms.tolerance, settings.uncertaintyMeaning),
        };
        if (unitNote) notes.push(unitNote);
        if (comparison.comparison.summary.accuracy.status !== 'reported') notes.push(REFUSAL_SUMMARY);
        settle('done');
      }
      if (!(await pause())) return finish(this.stop);
      if (reviewStep(recipe.steps)) settle('waiting');
      // A listener of the last step may have stopped the run.
      if (!this.runs.isCurrent(ticket)) return finish(this.stop);
      return finish(null);
    } catch (e) {
      if (this.runs.isCurrent(ticket) && this.moved(bound)) this.invalidate();
      if (!this.runs.isCurrent(ticket)) return finish(this.stop);
      if (isReplayRefusal(e)) return finish(refused('repeat.refused', messageOf(e)));
      console.error('OpenLiDARViewer: repeat analysis failed.', e);
      return finish(failed('repeat.failed', 'The repeat could not be run.'), messageOf(e));
    }
  }

  /** Put the held terrain on the Analyse panel. Null when it landed; the result stays held after a cancel. */
  async accept(): Promise<RunStop | null> {
    const { held } = this;
    if (!held || this.accepting) return { state: 'stale', code: 'run.not-held', detail: 'There is no repeated terrain to use. Run the repeat again.' };
    if (this.moved(held.plan.bound)) {
      this.invalidate();
      return SCAN_CHANGED;
    }
    const mine = new AbortController();
    this.accepting = mine;
    try {
      const dtm = await this.host.land((signal) => terrainRunFrom(held, signal), mine.signal);
      if (this.held !== held) return this.stop;
      if (this.moved(held.plan.bound)) {
        this.invalidate();
        return SCAN_CHANGED;
      }
      if (!dtm) return mine.signal.aborted ? CANCELLED : failed('terrain.not-shown', 'The repeated terrain was not put on the Analyse panel: another analysis or a change of the scan stopped it.');
      const shown = areaResultDigests(dtm);
      const { result } = held.plan.bound.receipt;
      return shown.supportMask === result.supportMask && shown.heights === result.heights
        ? null
        : failed('artifact.mismatch', 'The terrain on the Analyse panel is not the one that was repeated. Run the analysis again before using it.');
    } catch (e) {
      if (this.held !== held) return this.stop;
      return failed('terrain.not-shown', `The repeated terrain was not put on the Analyse panel: ${messageOf(e)}`);
    } finally {
      this.accepting = null;
    }
  }
}
